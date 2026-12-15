import { describe, expect, it } from 'vitest';
import {
  GROUP_IDS,
  WAVE_ID_RE,
  buildConfig,
  classifyExit,
  containerSpec,
  decideWave,
  demuxDockerLogs,
  isComplete,
  markInterrupted,
  memoryBytes,
  newWaveState,
  normalizeGroups,
  parseMeasures,
  pendingGroups,
  taskEnv,
  waveIdFor,
} from '../infra/crawler-runner/vm/run-wave.mjs';
import { waveNumericId } from '../infra/crawler-runner/wave-state.mjs';

const IMAGE = `europe-west6-docker.pkg.dev/frontaliere-ticino/crawler/crawler-runner@sha256:${'a'.repeat(64)}`;
const config = buildConfig({ image: IMAGE });
const at = (iso: string) => new Date(iso);

describe('configurazione della VM crawler', () => {
  it('accetta solo un digest, un modo noto e una concorrenza ragionevole', () => {
    expect(config.groups).toEqual(GROUP_IDS);
    expect(config.groupConcurrency).toBe(3);
    expect(() => buildConfig({ image: 'europe-west6-docker.pkg.dev/p/r/i:latest' })).toThrow(/digest/);
    expect(() => buildConfig({ image: IMAGE, mode: 'prod' })).toThrow(/mode/);
    expect(() => buildConfig({ image: IMAGE, groupConcurrency: 0 })).toThrow(/groupConcurrency/);
    expect(() => buildConfig({ image: IMAGE }, { siteCodeCommit: 'abc' })).toThrow(/SHA/);
    expect(() => buildConfig({ image: IMAGE }, { memory: '5' })).toThrow(/memory/);
  });

  it("l'override di istanza vince sul file e fonde l'env", () => {
    const merged = buildConfig({ image: IMAGE, env: { A: '1' } }, { mode: 'commit', groups: '25,7', env: { B: '2' } });
    expect(merged.mode).toBe('commit');
    expect(merged.groups).toEqual(['25', '07']);
    expect(merged.env).toMatchObject({ CRAWLER_RUNNER_MAX_PARALLEL_CAP: '4', A: '1', B: '2' });
  });

  it('normalizza i gruppi e rifiuta quelli fuori 01..25', () => {
    expect(normalizeGroups(['1', '01', 25])).toEqual(['01', '25']);
    expect(() => normalizeGroups(['26'])).toThrow();
    expect(() => normalizeGroups([])).toThrow();
    expect(memoryBytes('5g')).toBe(5 * 1024 ** 3);
  });
});

describe("identita' dell'ondata", () => {
  it("ha il formato di un'esecuzione Cloud Run, quindi 18 cifre nel token di generazione", () => {
    const id = waveIdFor(at('2026-12-15T21:00:07Z'));
    expect(id).toMatch(WAVE_ID_RE);
    expect(waveNumericId(at('2026-12-15T21:00:09Z'), id)).toMatch(/^[1-9][0-9]{17}$/u);
  });

  it('e` univoca per minuto e stabile nello stesso minuto', () => {
    expect(waveIdFor(at('2026-12-15T21:00:01Z'))).toBe(waveIdFor(at('2026-12-15T21:00:59Z')));
    expect(waveIdFor(at('2026-12-15T21:00:59Z'))).not.toBe(waveIdFor(at('2026-12-15T21:01:00Z')));
  });
});

describe('decisione al boot (avvio, retry, prove a mano)', () => {
  const state = (createdAt: string, complete: boolean) => ({ createdAt, complete });
  const current = { waveId: 'crawler-wave-aaaaa' };

  it('alle 21:00 senza ondata recente apre una nuova ondata', () => {
    expect(decideWave({ now: at('2026-12-15T21:00:30Z'), current: null, currentState: null, config }).action).toBe('new');
    expect(decideWave({ now: at('2026-12-16T21:00:30Z'), current, currentState: state('2026-12-15T21:00:00Z', true), config }).action).toBe('new');
  });

  it("il retry alle 01:00 riprende un'ondata incompleta", () => {
    const decision = decideWave({ now: at('2026-12-16T01:00:30Z'), current, currentState: state('2026-12-15T21:00:00Z', false), config });
    expect(decision).toMatchObject({ action: 'resume', waveId: 'crawler-wave-aaaaa' });
  });

  it('il retry a ondata completa non fa niente (la VM si spegne)', () => {
    expect(decideWave({ now: at('2026-12-16T01:00:30Z'), current, currentState: state('2026-12-15T21:00:00Z', true), config }).action).toBe('idle');
  });

  it('un doppio avvio nella finestra non apre una seconda ondata', () => {
    expect(decideWave({ now: at('2026-12-15T21:20:00Z'), current, currentState: state('2026-12-15T21:00:00Z', true), config }).action).toBe('idle');
  });

  it("un'ondata incompleta troppo vecchia non si riprende fuori finestra", () => {
    expect(decideWave({ now: at('2026-12-16T09:00:00Z'), current, currentState: state('2026-12-15T21:00:00Z', false), config }).action).toBe('idle');
  });

  it("gli override manuali aprono un'ondata manuale o riprendono un id esplicito", () => {
    expect(decideWave({ now: at('2026-12-15T09:00:00Z'), overrides: { groups: ['25'] }, config })).toMatchObject({ action: 'new', manual: true });
    expect(decideWave({ now: at('2026-12-15T09:00:00Z'), overrides: { resumeWaveId: 'crawler-wave-bbbbb' }, config })).toMatchObject({ action: 'resume', waveId: 'crawler-wave-bbbbb' });
    expect(() => decideWave({ now: new Date(), overrides: { resumeWaveId: 'x' }, config })).toThrow();
  });
});

describe("stato dell'ondata e ripresa dopo uno spot", () => {
  const fresh = () => newWaveState({ waveId: 'crawler-wave-aaaaa', config: buildConfig({ image: IMAGE }, { groups: ['25', '24', '07'] }), now: at('2026-12-15T21:00:00Z') });

  it('un gruppo done non si rilancia; running diventa interrupted e si rilancia con lo stesso id', () => {
    const state = fresh();
    state.groups['25'].status = 'done';
    state.groups['24'].status = 'running';
    state.groups['24'].attempts = 1;
    expect(markInterrupted(state, { maxAttempts: 2 })).toEqual(['24']);
    expect(state.groups['24'].status).toBe('interrupted');
    expect(pendingGroups(state)).toEqual(['07', '24']);
    expect(pendingGroups(state)).not.toContain('25');
    expect(isComplete(state)).toBe(false);
  });

  it("dopo troppe interruzioni il gruppo e` abbandonato (failed), non rilanciato all'infinito", () => {
    const state = fresh();
    state.groups['24'].status = 'running';
    state.groups['24'].attempts = 2;
    markInterrupted(state, { maxAttempts: 2 });
    expect(state.groups['24']).toMatchObject({ status: 'failed', failure: 'abandoned-after-interruptions' });
    expect(pendingGroups(state)).not.toContain('24');
  });

  it("un gruppo failed non si rilancia di default, e l'ondata e` completa quando tutti sono terminali", () => {
    const state = fresh();
    for (const group of Object.values(state.groups)) group.status = 'done';
    state.groups['07'].status = 'failed';
    expect(isComplete(state)).toBe(true);
    expect(pendingGroups(state)).toEqual([]);
  });

  it("ordina i gruppi dal piu' lungo (durata dell'ultima ondata)", () => {
    expect(pendingGroups(fresh(), { stats: { '07': { seconds: 5000 }, '25': { seconds: 90 } } })).toEqual(['07', '25', '24']);
  });
});

describe('uscite dei container', () => {
  it("OOM e timeout li segnala l'orchestratore; le uscite del launcher le ha gia' segnalate lui", () => {
    expect(classifyExit({ exitCode: 0 })).toMatchObject({ status: 'done', report: false });
    expect(classifyExit({ exitCode: 137, oomKilled: true })).toMatchObject({ status: 'failed', code: 'vm-oom', report: true });
    expect(classifyExit({ exitCode: 143, timedOut: true })).toMatchObject({ code: 'vm-timeout', report: true });
    expect(classifyExit({ exitCode: 3 })).toMatchObject({ code: 'vm-task-exit', report: true });
    expect(classifyExit({ exitCode: 6 })).toMatchObject({ status: 'failed', code: 'launcher-exit', report: false });
    expect(classifyExit({ exitCode: 44 })).toMatchObject({ report: false });
  });

  it("legge durata, picco di memoria e 429 dalle righe MISURE dell'entry", () => {
    const log = [
      '[crawler-entry 19:03:33Z] MISURE-CHECKOUT gruppo=25 durata_clone_s=57 giri_chiusura=13 membri=1 file_codice=733 picco_memoria_checkout_mib=730 memoria_corrente_mib=617',
      '[crawler-entry 19:03:40Z] membri dovuti: 3 su 5 (forzato: no)',
      "[crawler-entry 19:05:09Z] MISURE gruppo=25 durata=94s uscita=0 maxrss_kb(processo piu' grande)=299528 cgroup_peak_bytes=2125352960",
      '[crawler-entry 19:05:09Z] 429 nei log dei membri: 2',
    ].join('\n');
    expect(parseMeasures(log)).toEqual({
      entrySeconds: 94, entryExit: 0, maxRssKb: 299528, cgroupPeakBytes: 2125352960, cloneSeconds: 57, checkoutPeakMib: 730, membersDue: '3/5', http429: 2,
    });
    expect(parseMeasures('niente')).toEqual({});
  });
});

describe('contratto con crawler-entry.sh', () => {
  it('emula le variabili di Cloud Run: indice del task, esecuzione, job (ramo ADC) e modo', () => {
    const lines = taskEnv({ group: '25', waveId: 'crawler-wave-aaaaa', config: buildConfig({ image: IMAGE }, { siteCodeCommit: 'b'.repeat(40) }) });
    const env = Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
    expect(env).toMatchObject({
      CLOUD_RUN_JOB: 'crawler-wave',
      CLOUD_RUN_EXECUTION: 'crawler-wave-aaaaa',
      CLOUD_RUN_TASK_INDEX: '24',
      CLOUD_RUN_TASK_COUNT: '25',
      WAVE_MODE: 'shadow',
      SITE_CODE_COMMIT: 'b'.repeat(40),
      CRAWLER_RUNNER_MAX_PARALLEL_CAP: '4',
    });
    expect(Object.keys(env)).not.toContain('GROUP_OVERRIDE');
  });

  it("non porta nessuna variabile del relay ne' segreti", () => {
    const lines = taskEnv({ group: '01', waveId: 'crawler-wave-aaaaa', config });
    expect(lines.join('\n')).not.toMatch(/RELAY|PAT|TOKEN|SECRET/u);
  });

  it('limita la memoria senza swap e monta un lavoro per gruppo', () => {
    const spec = containerSpec({ group: '07', waveId: 'crawler-wave-aaaaa', config, hostWorkDir: '/var/lib/docker/crawler-work/07' });
    expect(spec.HostConfig).toMatchObject({ Binds: ['/var/lib/docker/crawler-work/07:/work'], Memory: 5 * 1024 ** 3, MemorySwap: 5 * 1024 ** 3, Init: true });
    expect(spec.Image).toBe(IMAGE);
  });
});

describe('log di docker', () => {
  it('demultiplexa i frame stdout/stderr', () => {
    const frame = (stream: number, text: string) => {
      const body = Buffer.from(text);
      const header = Buffer.alloc(8);
      header[0] = stream;
      header.writeUInt32BE(body.length, 4);
      return Buffer.concat([header, body]);
    };
    expect(demuxDockerLogs(Buffer.concat([frame(1, 'uno\n'), frame(2, 'due\n')]))).toBe('uno\ndue\n');
  });
});
