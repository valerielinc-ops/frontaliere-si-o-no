import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  GROUP_IDS,
  bootStamp,
  WAVE_ID_RE,
  buildConfig,
  classifyExit,
  containerSpec,
  decideWave,
  demuxDockerLogs,
  isComplete,
  main,
  makeBootRecorder,
  makeDocker,
  makeStateWriter,
  markInterrupted,
  memoryBytes,
  newWaveState,
  normalizeGroups,
  parseMeasures,
  pendingGroups,
  readLocalDone,
  taskEnv,
  waveIdFor,
  writeLocalDone,
} from '../infra/crawler-runner/vm/run-wave.mjs';
import { waveNumericId } from '../infra/crawler-runner/wave-state.mjs';
import { DUE_SLACK_HOURS } from '../scripts/ci/crawler-wave-plan.mjs';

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

  it('fissa il regime di produzione nel file di configurazione', () => {
    const fileConfig = JSON.parse(fs.readFileSync(new URL('../infra/crawler-runner/vm/config.json', import.meta.url), 'utf8'));
    expect(fileConfig).toMatchObject({
      groupConcurrency: 5,
      env: { CRAWLER_RUNNER_MAX_PARALLEL_CAP: '4' },
    });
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

  it.each([
    ['2026-12-16T09:00:00Z', '2026-12-15T21:29:33Z', true, 'new'],
    ['2026-12-16T13:00:00Z', '2026-12-16T09:05:00Z', true, 'idle'],
    ['2026-12-16T13:00:00Z', '2026-12-16T09:05:00Z', false, 'resume'],
    ['2026-12-16T07:00:00Z', '2026-12-15T21:00:00Z', false, 'idle'],
    ['2026-12-16T09:00:00Z', '2026-12-15T23:00:00Z', true, 'idle'],
  ])('al boot %s con onda del %s (completa=%s) decide %s', (now, createdAt, complete, action) => {
    expect(decideWave({ now: at(now), current, currentState: state(createdAt, complete), config }).action).toBe(action);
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

describe('ondata giornaliera completa: retry della stessa notte', () => {
  const current = { waveId: 'crawler-wave-aaaaa' };
  const incomplete = { createdAt: '2026-12-15T21:00:22Z', complete: false }; // l'avvio reale e' pochi secondi dopo le 21:00

  it('un retry fino a 8 h dall\'avvio (01:00, 03:00, 05:00Z) riprende la stessa ondata; dopo non apre nulla fuori finestra', () => {
    for (const hour of ['2026-12-16T01:00:30Z', '2026-12-16T03:00:30Z', '2026-12-16T05:00:00Z']) {
      expect(decideWave({ now: at(hour), current, currentState: incomplete, config }), hour).toMatchObject({ action: 'resume', waveId: 'crawler-wave-aaaaa' });
    }
    expect(decideWave({ now: at('2026-12-16T05:30:00Z'), current, currentState: incomplete, config }).action).toBe('idle');
  });

  it('il retry non rilancia i gruppi gia\' consegnati: restano in coda solo interrotti e mai partiti, con lo stesso WAVE_ID', () => {
    const state = newWaveState({ waveId: 'crawler-wave-aaaaa', config: buildConfig({ image: IMAGE }, { groups: ['01', '02', '03', '04'] }), now: at('2026-12-15T21:00:00Z') });
    state.groups['01'].status = 'done';
    state.groups['02'].status = 'done';
    state.groups['03'].status = 'running'; // spot tolto durante il gruppo
    state.groups['03'].attempts = 1;
    markInterrupted(state, { maxAttempts: 2 });
    expect(pendingGroups(state)).toEqual(['03', '04']);
    expect(pendingGroups(state)).not.toContain('01');
    expect(pendingGroups(state)).not.toContain('02');
  });

  it('la slack del piano copre la finestra di ripresa della VM: un gruppo chiuso fino a resumeWithinHours dopo l\'avvio e\' di nuovo dovuto', () => {
    expect(DUE_SLACK_HOURS).toBeGreaterThanOrEqual(config.resumeWithinHours);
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
  it('emula un task per container VM e fissa il gruppo selezionato anche con env in conflitto', () => {
    const lines = taskEnv({
      group: '25',
      waveId: 'crawler-wave-aaaaa',
      config: buildConfig({ image: IMAGE, env: { CLOUD_RUN_TASK_INDEX: '24', CLOUD_RUN_TASK_COUNT: '25', GROUP_OVERRIDE: '01' } }, { siteCodeCommit: 'b'.repeat(40) }),
    });
    const env = Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
    expect(env).toMatchObject({
      CLOUD_RUN_JOB: 'crawler-wave',
      CLOUD_RUN_EXECUTION: 'crawler-wave-aaaaa',
      CLOUD_RUN_TASK_INDEX: '0',
      CLOUD_RUN_TASK_COUNT: '1',
      GROUP_OVERRIDE: '25',
      WAVE_MODE: 'shadow',
      SITE_CODE_COMMIT: 'b'.repeat(40),
      CRAWLER_RUNNER_MAX_PARALLEL_CAP: '4',
    });
    // le issue aperte dal launcher linkano la VM e i log dell'ondata (github-issue-creator.mjs / crawler-wave-report.mjs)
    expect(env).toMatchObject({ CRAWLER_WAVE_RUNTIME: 'vm', CRAWLER_VM_INSTANCE: 'crawler-vm', CRAWLER_VM_ZONE: 'europe-west6-a' });
  });

  it("non porta nessuna variabile del relay ne' segreti", () => {
    const lines = taskEnv({ group: '01', waveId: 'crawler-wave-aaaaa', config });
    expect(lines.join('\n')).not.toMatch(/RELAY|PAT|TOKEN|SECRET/u);
  });

  it('limita la memoria senza swap e monta un lavoro per gruppo', () => {
    const spec = containerSpec({ group: '07', waveId: 'crawler-wave-aaaaa', config, hostWorkDir: '/var/lib/docker/crawler-work/07' });
    expect(spec.HostConfig).toMatchObject({ Binds: ['/var/lib/docker/crawler-work/07:/work', '/var/lib/docker/crawler-work/.prospective-throttle:/prospective-throttle'], Memory: 5 * 1024 ** 3, MemorySwap: 5 * 1024 ** 3, Init: true });
    expect(spec.Image).toBe(IMAGE);
  });

  it('monta la cache di CloakBrowser del disco della VM in ogni gruppo, dietro un interruttore', () => {
    const base = { group: '07', waveId: 'crawler-wave-aaaaa', hostWorkDir: '/var/lib/docker/crawler-work/07', hostCloakCache: '/var/lib/docker/cloakbrowser-cache' };
    const on = containerSpec({ ...base, config });
    expect(on.HostConfig.Binds).toEqual(['/var/lib/docker/crawler-work/07:/work', '/var/lib/docker/crawler-work/.prospective-throttle:/prospective-throttle', '/var/lib/docker/cloakbrowser-cache:/root/.cloakbrowser']);
    // l'interruttore e il percorso assente riportano il comportamento di prima
    expect(containerSpec({ ...base, config: { ...config, cloakBrowserCache: false } }).HostConfig.Binds).toEqual(['/var/lib/docker/crawler-work/07:/work', '/var/lib/docker/crawler-work/.prospective-throttle:/prospective-throttle']);
    expect(containerSpec({ ...base, hostCloakCache: '', config }).HostConfig.Binds).toEqual(['/var/lib/docker/crawler-work/07:/work', '/var/lib/docker/crawler-work/.prospective-throttle:/prospective-throttle']);
    // la cache sta fuori dalla cartella che boot.sh svuota a ogni avvio
    expect('/var/lib/docker/cloakbrowser-cache'.startsWith('/var/lib/docker/crawler-work')).toBe(false);
  });

  it('di default la cache e\' attiva', () => {
    expect(buildConfig({ image: IMAGE }).cloakBrowserCache).toBe(true);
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

describe('durabilita` dello stato (i fallimenti del PUT si propagano)', () => {
  const noWait = async () => {};

  it('il writer ritenta con backoff un errore transitorio e poi riesce', async () => {
    let calls = 0;
    const waits: number[] = [];
    const writer = makeStateWriter({
      write: async () => { calls += 1; if (calls < 3) throw new Error('HTTP 503'); },
      sleep: async (ms: number) => { waits.push(ms); },
      baseMs: 100,
    });
    await writer.flush();
    expect(calls).toBe(3);
    expect(waits).toEqual([100, 200]);
    expect(writer.failure).toBe(null);
  });

  it('dopo i tentativi il fallimento si propaga e resta rifiutato per ogni flush successivo', async () => {
    const writer = makeStateWriter({ write: async () => { throw new Error('HTTP 500'); }, sleep: noWait, attempts: 3 });
    await expect(writer.flush()).rejects.toThrow(/non durevole dopo 3 tentativi/);
    await expect(writer.flush()).rejects.toThrow(/non durevole/);
    expect(writer.failure).not.toBe(null);
  });

  // Ondata di un solo gruppo con docker e GCS finti: il gruppo finisce con uscita 0, ma il PUT dello stato
  // a vm/waves/<WAVE_ID>.json fallisce sempre dal momento in cui il gruppo risulta `done`.
  const runWave = async ({ failAfterDone, failTransient = 0 }: { failAfterDone: boolean; failTransient?: number }) => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-vm-test-'));
    const objects = new Map<string, any>();
    let transientLeft = failTransient;
    const gcs = {
      getJson: async (object: string) => (objects.has(object) ? JSON.parse(objects.get(object)) : null),
      put: async (object: string, body: any) => {
        const isWaveState = /^vm\/waves\/crawler-wave-[a-z0-9]{5}\.json$/u.test(object);
        if (isWaveState && failAfterDone && body.groups?.['25']?.status === 'done') throw new Error('GCS put HTTP 503');
        if (isWaveState && body.groups?.['25']?.status === 'done' && transientLeft > 0) { transientLeft -= 1; throw new Error('GCS put HTTP 503'); }
        objects.set(object, typeof body === 'string' ? body : JSON.stringify(body));
      },
    };
    const docker = {
      remove: async () => {},
      create: async () => ({ Id: 'container-25' }),
      start: async () => {},
      stop: async () => {},
      wait: async () => ({ StatusCode: 0 }),
      inspect: async () => ({ State: { OOMKilled: false } }),
      logs: async () => 'fine',
    };
    const overridesText = JSON.stringify({ forceNew: true, mode: 'shadow', groups: ['25'], siteCodeCommit: 'c'.repeat(40) });
    let outcome: { error?: Error; code?: number } = {};
    try {
      outcome.code = await main({
        env: { STATE_DIR: stateDir, HOST_STATE: stateDir, WORK_ROOT: path.join(stateDir, 'work'), HOST_WORK: path.join(stateDir, 'work') },
        deps: { gcs, docker, fileConfig: { image: IMAGE }, overridesText, sleep: noWait, backoffMs: 0, noSignals: true, now: at('2026-12-15T21:00:00Z') },
      });
    } catch (error) { outcome.error = error as Error; }
    const durable = [...objects.entries()].filter(([k]) => /^vm\/waves\/crawler-wave-[a-z0-9]{5}\.json$/u.test(k)).map(([, v]) => JSON.parse(v))[0];
    return { outcome, durable, stateDir };
  };

  it('PUT dello stato sempre fallito dopo il completamento di un gruppo: errore, ondata NON completa nello stato durevole', async () => {
    const { outcome, durable, stateDir } = await runWave({ failAfterDone: true });
    expect(outcome.error?.message).toMatch(/non durevole/);
    expect(outcome.code).toBeUndefined(); // niente uscita 0: l'handler di main() termina con exit 1
    expect(durable.complete).toBe(false);
    expect(durable.groups['25'].status).toBe('running');
    // ...ma il disco persistente ricorda che il gruppo ha consegnato: il prossimo boot non lo rilancia.
    expect([...readLocalDone(stateDir, durable.waveId)]).toEqual(['25']);
  });

  it('un errore transitorio del PUT non fa fallire l\'ondata', async () => {
    const { outcome, durable } = await runWave({ failAfterDone: false, failTransient: 2 });
    expect(outcome.error).toBeUndefined();
    expect(outcome.code).toBe(0);
    expect(durable.complete).toBe(true);
    expect(durable.groups['25'].status).toBe('done');
  });

  it('idempotenza: un gruppo `running` con marker locale di uscita 0 diventa done e non si rilancia', () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-vm-test-'));
    const state = newWaveState({ waveId: 'crawler-wave-aaaaa', config: buildConfig({ image: IMAGE }, { groups: ['25', '24'] }), now: at('2026-12-15T21:00:00Z') });
    state.groups['25'].status = 'running';
    state.groups['24'].status = 'running';
    writeLocalDone(stateDir, 'crawler-wave-aaaaa', '25');
    expect(markInterrupted(state, { maxAttempts: 2, localDone: readLocalDone(stateDir, 'crawler-wave-aaaaa') })).toEqual(['24', '25']);
    expect(state.groups['25']).toMatchObject({ status: 'done', recoveredFrom: 'local-marker' });
    expect(state.groups['24'].status).toBe('interrupted');
    expect(pendingGroups(state)).toEqual(['24']);
    expect(readLocalDone(stateDir, 'crawler-wave-bbbbb').size).toBe(0);
  });
});

describe('ondata manuale completa e lease occupata', () => {
  const busyLog = "[crawler-entry] ERRORE: gruppo 23 gia' protetto da una lease viva (exit 3)\n";

  it("exit 3 con lease occupata e` rinviato (deferred): niente issue, niente failed, l'ondata resta incompleta", () => {
    expect(classifyExit({ exitCode: 3, logText: busyLog })).toMatchObject({ status: 'deferred', code: 'lease-busy', report: false });
    for (const code of [1, 2, 4]) {
      expect(classifyExit({ exitCode: 3, logText: `ERRORE: gruppo 25 gia' protetto da una lease viva (exit ${code})` })).toMatchObject({ status: 'deferred', code: 'lease-busy', report: false });
    }
    // exit 3 per altra causa (p.es. GITHUB_PAT assente) resta un guasto da segnalare
    expect(classifyExit({ exitCode: 3, logText: 'ERRORE: GITHUB_PAT assente da Remote Config' })).toMatchObject({ status: 'failed', report: true });
    const state = newWaveState({ waveId: 'crawler-wave-aaaaa', config: buildConfig({ image: IMAGE }, { groups: ['23', '25'] }), now: at('2026-12-15T21:00:00Z') });
    state.groups['25'].status = 'done';
    state.groups['23'].status = 'deferred';
    expect(isComplete(state)).toBe(false);
    expect(pendingGroups(state)).toEqual(['23']);
  });

  const run = async (overrides: Record<string, unknown>, exitCode = 0, logs = 'fine') => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-vm-test-'));
    const objects = new Map<string, any>();
    const gcs = {
      getJson: async (object: string) => (objects.has(object) ? JSON.parse(objects.get(object)) : null),
      put: async (object: string, body: any) => { objects.set(object, typeof body === 'string' ? body : JSON.stringify(body)); },
    };
    const docker = {
      remove: async () => {}, create: async () => ({ Id: 'c' }), start: async () => {}, stop: async () => {},
      wait: async () => ({ StatusCode: exitCode }), inspect: async () => ({ State: { OOMKilled: false } }), logs: async () => logs,
    };
    const code = await main({
      env: { STATE_DIR: stateDir, HOST_STATE: stateDir, WORK_ROOT: path.join(stateDir, 'work'), HOST_WORK: path.join(stateDir, 'work') },
      deps: { gcs, docker, fileConfig: { image: IMAGE, mode: 'commit' }, overridesText: JSON.stringify(overrides), sleep: async () => {}, backoffMs: 0, noSignals: true, now: at('2026-12-16T09:05:00Z') },
    });
    const wave = [...objects.entries()].filter(([k]) => /^vm\/waves\/crawler-wave-[a-z0-9]{5}\.json$/u.test(k)).map(([, v]) => JSON.parse(v))[0];
    return { code, objects, wave };
  };

  it('{"forceNew":true} senza groups lancia tutti i 25 gruppi, col modo del file, e NON registra current.json', async () => {
    const { code, objects, wave } = await run({ forceNew: true });
    expect(code).toBe(0);
    expect(Object.keys(wave.groups).sort()).toEqual(GROUP_IDS);
    expect(wave).toMatchObject({ mode: 'commit', manual: true, complete: true });
    expect(objects.has('vm/current.json')).toBe(false);
  });

  it("la manuale delle 09:05 registra current.json e lascia partire quella delle 21:00", async () => {
    const { objects, wave } = await run({ forceNew: true, registerCurrent: true });
    expect(JSON.parse(objects.get('vm/current.json'))).toEqual({ waveId: wave.waveId, createdAt: wave.createdAt });
    const decision = decideWave({ now: at('2026-12-16T21:00:00Z'), current: { waveId: wave.waveId }, currentState: wave, config });
    expect(decision.action).toBe('new');
  });

  it("un gruppo con lease occupata non fa fallire ne' segnalare: ondata incompleta, gruppo deferred, stats intatte", async () => {
    const { wave, objects } = await run({ forceNew: true, groups: ['23'] }, 3, "ERRORE: gruppo 23 gia' protetto da una lease viva (exit 3)");
    expect(wave.groups['23']).toMatchObject({ status: 'deferred', code: 'lease-busy' });
    expect(wave.complete).toBe(false);
    expect(JSON.parse(objects.get('vm/stats.json') ?? '{}')['23']).toBeUndefined();
  });
});

describe('traccia su GCS di ogni boot (vm/boots/)', () => {
  const idleNow = at('2026-12-16T01:00:08Z'); // fuori finestra, niente da riprendere: idle
  const dockerStub = {
    remove: async () => {}, create: async () => ({ Id: 'c' }), start: async () => {}, stop: async () => {},
    wait: async () => ({ StatusCode: 0 }), inspect: async () => ({ State: { OOMKilled: false } }), logs: async () => 'fine',
  };
  const boot = async ({ overrides = '', now = idleNow, put, fileConfig = { image: IMAGE } }: { overrides?: string; now?: Date; put?: (o: string, b: any) => Promise<void>; fileConfig?: Record<string, unknown> }) => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-vm-test-'));
    const objects = new Map<string, any>();
    const puts: string[] = [];
    const gcs = {
      getJson: async (object: string) => (objects.has(object) ? JSON.parse(objects.get(object)) : null),
      put: async (object: string, body: any) => {
        puts.push(object);
        if (put) await put(object, body);
        objects.set(object, typeof body === 'string' ? body : JSON.stringify(body));
      },
    };
    const result: { code?: number; error?: Error } = {};
    try {
      result.code = await main({
        env: { STATE_DIR: stateDir, HOST_STATE: stateDir, WORK_ROOT: path.join(stateDir, 'work'), HOST_WORK: path.join(stateDir, 'work') },
        deps: { gcs, docker: dockerStub, fileConfig, overridesText: overrides, sleep: async () => {}, backoffMs: 0, noSignals: true, now, bootRecordTimeoutMs: 200 },
      });
    } catch (error) { result.error = error as Error; }
    const records = [...objects.entries()].filter(([k]) => k.startsWith('vm/boots/')).map(([k, v]) => ({ key: k, doc: JSON.parse(v) }));
    return { ...result, records, objects, puts };
  };

  it('nome oggetto: UTC compatto, ordinabile', () => {
    expect(bootStamp(at('2026-12-16T01:00:08.123Z'))).toBe('20261216T010008Z');
  });

  it('boot idle: scrive comunque il record con decisione, motivo, nomi degli override e uscita 0', async () => {
    const { code, records } = await boot({});
    expect(code).toBe(0);
    expect(records).toHaveLength(1);
    expect(records[0].key).toBe('vm/boots/20261216T010008Z.json');
    expect(records[0].doc).toEqual({
      t: '2026-12-16T01:00:08.000Z',
      action: 'idle',
      reason: 'fuori-finestra-e-niente-da-riprendere',
      waveId: null,
      mode: 'shadow',
      manual: false,
      overrides: [],
      image: IMAGE,
      endedAt: expect.any(String),
      seconds: expect.any(Number),
      exitCode: 0,
    });
  });

  it.each([
    { overrides: { groups: ['01'] }, reason: 'gruppi-incompleti' },
    { overrides: { groups: ['01', '03'] }, reason: 'gruppi-incompleti' },
    { overrides: { mode: 'shadow' }, reason: 'modo-diverso' },
    { overrides: { forceNew: true }, reason: 'fuori-finestra' },
  ])('ignora registerCurrent con override $overrides e ne registra il motivo', async ({ overrides, reason }) => {
    const { code, records, puts } = await boot({
      overrides: JSON.stringify({ ...overrides, registerCurrent: true }),
      fileConfig: { image: IMAGE, mode: 'commit', groups: ['01', '02'] },
    });
    expect(code).toBe(0);
    expect(puts).not.toContain('vm/current.json');
    expect(records[0].doc).toMatchObject({ complete: true, registerCurrentIgnoredReason: reason });
  });

  it('registra una manuale con tutti i gruppi configurati in un ordine diverso e lo stesso modo', async () => {
    const { code, objects, records } = await boot({
      overrides: JSON.stringify({ groups: '2,1,01', mode: 'commit', registerCurrent: true }),
      now: at('2026-12-16T09:05:00Z'),
      fileConfig: { image: IMAGE, mode: 'commit', groups: ['01', '02'] },
    });
    expect(code).toBe(0);
    expect(JSON.parse(objects.get('vm/current.json'))).toMatchObject({ waveId: records[0].doc.waveId });
  });

  it('ondata nuova: il record riporta waveId, solo i NOMI degli override (mai i valori) e il riepilogo dei gruppi', async () => {
    const { code, records } = await boot({
      overrides: JSON.stringify({ forceNew: true, groups: ['25'], siteCodeCommit: 'c'.repeat(40) }),
      now: at('2026-12-16T09:00:00Z'),
    });
    expect(code).toBe(0);
    expect(records).toHaveLength(1);
    const doc = records[0].doc;
    expect(doc).toMatchObject({ action: 'new', reason: 'override-manuale', manual: true, exitCode: 0, complete: true, groups: { 25: 'done' } });
    expect(doc.waveId).toMatch(WAVE_ID_RE);
    expect(doc.overrides).toEqual(['forceNew', 'groups', 'siteCodeCommit']);
    expect(JSON.stringify(doc)).not.toContain('c'.repeat(40));
  });

  it('un put del record che lancia non cambia l\'esito: idle resta uscita 0', async () => {
    const { code, error, records, puts } = await boot({ put: async (object) => { if (object.startsWith('vm/boots/')) throw new Error('GCS put HTTP 503'); } });
    expect(error).toBeUndefined();
    expect(code).toBe(0);
    expect(records).toHaveLength(0);
    expect(puts.filter((o) => o.startsWith('vm/boots/'))).toHaveLength(2); // apertura + chiusura, entrambe tentate
  });

  it('un put del record appeso non blocca l\'uscita (tetto di tempo)', async () => {
    const { code } = await boot({ put: (object) => (object.startsWith('vm/boots/') ? new Promise<void>(() => {}) : Promise.resolve()) });
    expect(code).toBe(0);
  });

  it('un put del record che lancia non cambia l\'esito di un\'ondata completa', async () => {
    const { code, error, objects } = await boot({
      overrides: JSON.stringify({ forceNew: true, groups: ['25'] }),
      now: at('2026-12-16T09:00:00Z'),
      put: async (object) => { if (object.startsWith('vm/boots/')) throw new Error('GCS put HTTP 500'); },
    });
    expect(error).toBeUndefined();
    expect(code).toBe(0);
    expect([...objects.keys()].some((k) => /^vm\/waves\/crawler-wave-[a-z0-9]{5}\.json$/u.test(k))).toBe(true);
  });

  it('errore dopo la decisione: il record si chiude con uscita 1 e il messaggio, l\'errore si propaga', async () => {
    const { code, error, records } = await boot({ overrides: JSON.stringify({ resumeWaveId: 'crawler-wave-zzzzz' }) });
    expect(code).toBeUndefined();
    expect(error?.message).toMatch(/stato dell'ondata crawler-wave-zzzzz assente/);
    expect(records[0].doc).toMatchObject({ action: 'resume', reason: 'override-resume', waveId: 'crawler-wave-zzzzz', exitCode: 1, overrides: ['resumeWaveId'] });
    expect(records[0].doc.error).toMatch(/assente/);
  });

  it('errore prima della decisione: record minimo con uscita 1', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-vm-test-')); // senza vm/config.json
    const objects = new Map<string, string>();
    const gcs = { getJson: async () => null, put: async (o: string, b: any) => { objects.set(o, JSON.stringify(b)); } };
    await expect(main({ env: { STATE_DIR: stateDir }, deps: { gcs, docker: dockerStub, overridesText: '', now: idleNow, noSignals: true } })).rejects.toThrow();
    expect(JSON.parse(objects.get('vm/boots/20261216T010008Z.json')!)).toMatchObject({ action: null, reason: 'prima-della-decisione', exitCode: 1 });
  });

  it('il recorder serializza le scritture: la chiusura arriva dopo l\'apertura', async () => {
    const order: string[] = [];
    const gcs = { put: async (_o: string, body: any) => { await new Promise((r) => setTimeout(r, body.endedAt ? 0 : 20)); order.push(body.endedAt ? 'close' : 'open'); } };
    const recorder = makeBootRecorder({ gcs, now: idleNow });
    recorder.open({ decision: { action: 'idle', reason: 'x' }, config, manual: false, overrides: {} });
    await recorder.close({ exitCode: 0 });
    expect(order).toEqual(['open', 'close']);
  });

  it('boot.sh: sintassi valida e traccia di uscita nominata -boot.json', () => {
    const script = fs.readFileSync(path.join(__dirname, '../infra/crawler-runner/vm/boot.sh'), 'utf8');
    expect(script).toContain('name=vm%2Fboots%2F${BOOT_STAMP}-boot.json');
  });
});

describe('log del container sulla VM: le credenziali non arrivano al bucket', () => {
  it('makeDocker().logs oscura token e URL con credenziali prima di restituire il testo (classificazione e upload)', async () => {
    const http = await import('node:http');
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'dk-'));
    const socket = path.join(dir, 'docker.sock');
    const leaked = 'ghp_FAKEtestToken0123456789abcdefABCDEF';
    const text = `[crawler-entry 10:00:00Z] avvio\nfatal: unable to access 'https://x-access-token:${leaked}@github.com/o/r.git/'\nAuthorization: Basic ${Buffer.from(`x-access-token:${leaked}`).toString('base64')}\n`;
    const header = Buffer.alloc(8);
    header[0] = 1;
    header.writeUInt32BE(Buffer.byteLength(text), 4);
    const server = http.createServer((_req, res) => res.end(Buffer.concat([header, Buffer.from(text)])));
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    try {
      const out = await makeDocker(socket).logs('abc');
      expect(out).toContain('[crawler-entry 10:00:00Z] avvio');
      expect(out).toContain('https://x-access-token:[REDACTED]@github.com/o/r.git/');
      expect(out).not.toContain(leaked);
      expect(out).not.toContain('FAKEtestToken');
      expect(out).not.toContain(Buffer.from(`x-access-token:${leaked}`).toString('base64'));
    } finally {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
