import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildConfig,
  egressFallbackActive,
  main,
  parseMeasures,
  runSwissFallback,
  splitByCooldown,
  taskEnv,
} from '../infra/crawler-runner/vm/run-wave.mjs';
import { runGroup } from '../scripts/ci/crawler-group-launcher.mjs';
import { egressStateObject, egressSuspects, egressSuspectsLine, parseMilanCounts, recordSwissOutcomes, snapshotBaselines } from '../scripts/lib/crawler-egress-suspects.mjs';

const IMAGE = `europe-west6-docker.pkg.dev/frontaliere-ticino/crawler/crawler-runner@sha256:${'a'.repeat(64)}`;
const milan = buildConfig({ image: IMAGE, zone: 'europe-west8-c' });

const SHA = 'b'.repeat(40);

type Member = {
  status: string;
  log?: string;
  /** annunci pubblicati nella slice prima del giro */
  jobs: number;
  /** conteggio letto dall'ultimo giro accettato; assente = uguale agli annunci pubblicati */
  before?: number;
  priorAbortKind?: string;
  /** riepilogo riscritto in questo giro; `null` = il membro non lo ha scritto */
  after: { parsed?: number; total?: number; outcome?: string; abortKind?: string } | null;
};

const run = (members: Record<string, Member>) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-egress-'));
  const memberStateDir = path.join(root, 'state');
  const workDir = path.join(root, 'site');
  for (const dir of [memberStateDir, path.join(workDir, 'data/jobs/by-crawler'), path.join(workDir, 'data/jobs-crawler-summaries/by-crawler')]) fs.mkdirSync(dir, { recursive: true });
  const summaryFile = (slug: string) => path.join(workDir, `data/jobs-crawler-summaries/by-crawler/${slug}-id.json`);
  const list = Object.keys(members).map((slug) => ({ slug, crawlerId: `${slug}-id` }));
  for (const [slug, m] of Object.entries(members)) {
    // slice e riepilogo portano il crawlerId, stato e log lo slug
    fs.writeFileSync(path.join(workDir, `data/jobs/by-crawler/${slug}-id.json`), JSON.stringify({ jobs: Array.from({ length: m.jobs }, () => ({})) }));
    fs.writeFileSync(summaryFile(slug), JSON.stringify({ generatedAt: 'prima', parsed: m.before ?? m.jobs, abortKind: m.priorAbortKind }));
  }
  const baselines = snapshotBaselines(list, workDir);
  for (const [slug, m] of Object.entries(members)) {
    fs.writeFileSync(path.join(memberStateDir, `${slug}.status`), `${m.status}\n`);
    fs.writeFileSync(path.join(memberStateDir, `${slug}.log`), m.log ?? '');
    if (m.after) fs.writeFileSync(summaryFile(slug), JSON.stringify({ generatedAt: 'dopo', parsed: m.after.parsed, total: m.after.total, lastFetchOutcome: m.after.outcome ?? null, abortKind: m.after.abortKind }));
  }
  return { members: list, memberStateDir, workDir, baselines };
};

const flagged = (members: Record<string, Member>) => egressSuspects(run(members));
const slugs = (members: Record<string, Member>) => flagged(members).map((s) => s.slug);

describe('membri da rilanciare', () => {
  it('rifiuto di rete: guasto, riga di rete nel log e annunci pubblicati', () => {
    expect(slugs({
      // conteggio invariato: scatta solo il primo innesco
      'esito-403': { status: '0', log: 'robots.txt HTTP 403', jobs: 4, after: { parsed: 4, outcome: 'source_extraction_failed' } },
      riuscito: { status: '0', log: 'HTTP 403 su una scheda, poi ok', jobs: 9, after: { parsed: 9 } },
      'guasto-di-parser': { status: '1', log: 'feed does not cover the official board', jobs: 9, after: { parsed: 9 } },
      'limite-di-ritmo': { status: '0', log: 'HTTP 429', jobs: 9, after: { parsed: 9, outcome: 'exhausted_retry' } },
      'mai-partito': { status: '0', log: 'fetch failed', jobs: 0, after: { total: 0, outcome: 'connection_error' } },
    })).toEqual(['esito-403']);
  });

  it('calo del conteggio: le forme della shadow del 23-12, senza righe di rete nel log', () => {
    expect(slugs({
      equans: { status: '124', log: 'watchdog timeout 1800s', jobs: 145, before: 142, after: null },
      'brack-alltron': { status: '1', log: 'Recruitee feed does not cover the official board', jobs: 33, before: 31, after: null },
      'clinique-generale-ste-anne': { status: '0', jobs: 1, after: { parsed: 0, total: 0, outcome: 'ok' } },
      'kanton-aargau': { status: '0', log: 'HTTP 429 on detail page', jobs: 98, before: 84, after: { parsed: 0, outcome: 'exhausted_retry' } },
      'giorgio-armani': { status: '0', jobs: 1, after: { total: 0, outcome: 'filtered_empty' } },
      'srg-ssr': { status: '0', jobs: 50, before: 46, after: { parsed: 16 } },
      // il giro precedente non aveva letto niente: vale quello che e' pubblicato
      'gia-a-zero': { status: '0', jobs: 5, before: 0, after: { parsed: 0, outcome: 'selector_miss' } },
    })).toEqual(['equans', 'brack-alltron', 'clinique-generale-ste-anne', 'giorgio-armani', 'srg-ssr', 'gia-a-zero']);
  });

  it('suppresses alternate egress only for the current member that received HTTP 429', () => {
    const suspects = flagged({
      fust: {
        status: '1', jobs: 79, after: null,
        log: '❌ Fust crawler failed: Fust HTTP 429: requests to jobs.fust.ch stopped for this run',
      },
      'mixed-errors': {
        status: '1', jobs: 79, after: null,
        log: 'fetch failed\nHTTP 429',
      },
      'count-drop': { status: '0', jobs: 79, after: { parsed: 0 }, log: '0 jobs after 4290 ms' },
      sibling: { status: '1', jobs: 79, after: null, log: 'ECONNREFUSED' },
    });
    expect(suspects).toEqual([
      { slug: 'count-drop', count: 0, refused: false },
      { slug: 'sibling', count: 0, refused: true },
    ]);
  });

  it('honors a current provider cooldown without relying on stale summary data', () => {
    const abortKind = 'workday-rate-limit-cooldown';
    expect(slugs({
      'current-cooldown': { status: '1', jobs: 79, after: { parsed: 0, abortKind } },
      'stale-summary': { status: '1', jobs: 79, after: null, priorAbortKind: abortKind },
    })).toEqual(['stale-summary']);
  });

  it('calo del conteggio: non scatta sopra la meta, senza riepilogo nuovo o senza storia', () => {
    expect(slugs({
      stabile: { status: '0', jobs: 40, after: { parsed: 40 } },
      // medimeo: 13 -> 8 non e' un dimezzamento
      medimeo: { status: '0', jobs: 16, before: 13, after: { parsed: 8 } },
      // letto come al giro prima, anche se la slice ne conserva di piu'
      'slice-piu-ricca': { status: '0', jobs: 12, before: 6, after: { parsed: 6 } },
      'senza-riepilogo': { status: '0', jobs: 7, after: null },
      nuovo: { status: '1', jobs: 0, after: null },
    })).toEqual([]);
  });

  it('porta il conteggio di questo giro e quale innesco e scattato, e torna nelle misure del gruppo', () => {
    const suspects = flagged({
      'stadt-zuerich': { status: '124', log: 'page.goto: Timeout 60000ms', jobs: 340, after: null },
      'srg-ssr': { status: '0', jobs: 50, before: 46, after: { parsed: 16 } },
    });
    expect(suspects).toEqual([{ slug: 'stadt-zuerich', count: 0, refused: true }, { slug: 'srg-ssr', count: 16, refused: false }]);
    const line = egressSuspectsLine('22', suspects);
    expect(line).toBe('EGRESS_SOSPETTI gruppo=22 membri=stadt-zuerich:0:rete,srg-ssr:16:calo');
    expect(parseMeasures(`prima\n${line}\ndopo`).egressSuspects).toEqual(suspects);
    expect(parseMeasures(`testo di un annuncio: ${line}`).egressSuspects).toBeUndefined();
  });
});

describe('sosta di 7 giorni', () => {
  const now = new Date('2026-12-24T09:00:00Z');
  const IN_SEVEN_DAYS = '2026-12-31T09:00:00.000Z';

  const record = async (members: Record<string, Member>, counts: string, previous: Record<string, any> = {}) => {
    const written = new Map<string, any>();
    await recordSwissOutcomes({
      ...run(members), now, milanCounts: parseMilanCounts(counts)!,
      read: async (object: string) => previous[object] ?? null,
      write: async (object: string, body: any) => { written.set(object, body); },
    });
    return written;
  };

  it('lettura svizzera pulita pari o sotto Milano: sosta di 7 giorni', async () => {
    const written = await record({
      pari: { status: '0', jobs: 4, before: 0, after: { parsed: 0 } },
      sotto: { status: '0', jobs: 9, after: { parsed: 1, outcome: 'ok' } },
      'non-rilanciato': { status: '0', jobs: 5, after: { parsed: 0 } },
    }, 'pari:0,sotto:2');
    expect([...written.keys()]).toEqual(['vm/egress/pari.json', 'vm/egress/sotto.json']);
    expect(written.get(egressStateObject('pari'))).toMatchObject({ milan: 0, swiss: 0, until: IN_SEVEN_DAYS });
    expect(written.get(egressStateObject('sotto'))).toMatchObject({ milan: 2, swiss: 1, until: IN_SEVEN_DAYS });
  });

  it('lancio svizzero guasto: conta come inutile, ma da solo non mette in sosta; chi legge di piu non viene scritto', async () => {
    const written = await record({
      timeout: { status: '124', jobs: 340, after: null },
      crash: { status: '1', jobs: 5, after: { parsed: 0 } },
      'limite-429': { status: '0', jobs: 84, after: { parsed: 0, outcome: 'exhausted_retry' } },
      'senza-riepilogo': { status: '0', jobs: 7, after: null },
      'senza-conteggio': { status: '0', jobs: 7, after: {} },
      'zero-dopo-429': { status: '0', log: 'HTTP 429 on detail page', jobs: 7, after: { parsed: 0 } },
      'zero-dopo-timeout': { status: '0', log: 'page.goto: Timeout 60000ms', jobs: 7, after: { parsed: 0 } },
      'parziale-dopo-429': { status: '0', log: 'HTTP 429 on page 2', jobs: 40, after: { parsed: 16 } },
      'parziale-dopo-503': { status: '0', log: 'HTTP 503', jobs: 40, after: { parsed: 16, outcome: 'ok' } },
      'kanton-aargau': { status: '0', jobs: 98, before: 0, after: { parsed: 83 } },
    }, 'timeout:0,crash:0,limite-429:0,senza-riepilogo:0,senza-conteggio:0,zero-dopo-429:0,zero-dopo-timeout:0,parziale-dopo-429:20,parziale-dopo-503:16,kanton-aargau:0');
    expect(written.has(egressStateObject('kanton-aargau'))).toBe(false);
    expect(written.size).toBe(9);
    for (const state of written.values()) expect(state).toMatchObject({ useless: 1, until: null, blockedUntil: null });
  });

  it('secondo lancio inutile di fila: sosta totale di 3 giorni, poi di 7; un lancio utile azzera', async () => {
    const at = (useless: number) => ({ [egressStateObject('rotto')]: { useless } });
    const broken = { rotto: { status: '124', jobs: 340, after: null } };
    expect((await record(broken, 'rotto:0', at(1))).get(egressStateObject('rotto'))).toMatchObject({ useless: 2, blockedUntil: '2026-12-27T09:00:00.000Z' });
    expect((await record(broken, 'rotto:0', at(2))).get(egressStateObject('rotto'))).toMatchObject({ useless: 3, blockedUntil: IN_SEVEN_DAYS });
    const recovered = { rotto: { status: '0', jobs: 98, before: 0, after: { parsed: 83 } } };
    expect((await record(recovered, 'rotto:0', at(3))).get(egressStateObject('rotto'))).toMatchObject({ useless: 0, until: null, blockedUntil: null });
  });

  it('un lancio interrotto a meta che ha letto piu di Milano e utile', async () => {
    const written = await record({ parziale: { status: '0', log: 'HTTP 429 on page 9', jobs: 300, before: 0, after: { parsed: 120 } } }, 'parziale:10', { [egressStateObject('parziale')]: { useless: 1 } });
    expect(written.get(egressStateObject('parziale'))).toMatchObject({ useless: 0, blockedUntil: null });
  });

  it('uno stato che non si scrive non fa fallire il gruppo', async () => {
    const input = run({ pari: { status: '0', jobs: 4, before: 0, after: { parsed: 0 } } });
    await expect(recordSwissOutcomes({ ...input, now, milanCounts: parseMilanCounts('pari:0')!, read: async () => null, write: async () => { throw new Error('HTTP 503'); } })).resolves.toBeUndefined();
  });

  it('la VM salta il calo di un membro in sosta, e anche il rifiuto di rete se la sosta e totale', async () => {
    const objects: Record<string, any> = {
      'vm/egress/cronico.json': { until: IN_SEVEN_DAYS },
      'vm/egress/bloccato.json': { until: IN_SEVEN_DAYS },
      'vm/egress/scaduto.json': { until: '2026-12-23T00:00:00Z' },
      'vm/egress/utile.json': { until: null },
      'vm/egress/rotto.json': { until: null, blockedUntil: IN_SEVEN_DAYS },
    };
    const gcs = { getJson: async (object: string) => { if (object === 'vm/egress/illeggibile.json') throw new Error('HTTP 500'); return objects[object] ?? null; } };
    const s = (slug: string, refused = false) => ({ slug, count: 0, refused });
    const { due, cooling } = await splitByCooldown(
      [s('cronico'), s('rotto', true), s('bloccato', true), s('scaduto'), s('utile'), s('mai-visto'), s('illeggibile')], { gcs, now },
    );
    expect(cooling).toEqual(['cronico', 'rotto']);
    expect(due.map((m) => m.slug)).toEqual(['bloccato', 'scaduto', 'utile', 'mai-visto', 'illeggibile']);
  });

  it('il launcher segnala in Milano e, nel lancio di ripiego, scrive l\'esito', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-egress-launcher-'));
    const summary = 'data/jobs-crawler-summaries/by-crawler/uno.json';
    for (const rel of [summary, 'data/jobs/by-crawler/uno.json']) fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'data/jobs/by-crawler/uno.json'), '[{},{},{},{}]');
    const step = (script: string) => ({ run: script });
    const member = `mkdir -p "$RUNNER_TEMP/crawler-generation/group-07"
echo '{"generatedAt":"dopo","parsed":1}' > ${summary}
echo 0 > "$RUNNER_TEMP/crawler-generation/group-07/uno.status"
printf '%s\n' "$EGRESS_FIXTURE_MEMBER_LOG" > "$RUNNER_TEMP/crawler-generation/group-07/uno.log"`;
    const plan = {
      group: '07', jobEnv: {},
      members: [{ slug: 'uno', crawlerId: 'uno', minutes: 5, relayInYaml: false, command: 'true', launch: step(member), result: step('true') }],
      sharedLauncher: step('true'), aggregate: step('echo wait_outcome=success >> "$GITHUB_OUTPUT"'),
      commit: step('true'), finalizer: { run: 'true', env: { CRAWLER_GENERATION_EXPECTED_CRAWLERS: '[]' } }, ledger: step('true'), failGate: step('true'),
    };
    const launch = async (extra: Record<string, string>, hooks: Record<string, unknown> = {}) => {
      fs.writeFileSync(path.join(dir, summary), '{"generatedAt":"prima","parsed":4}');
      const lines: string[] = [];
      const written: any[] = [];
      await runGroup({
        group: '07', mode: 'commit', waveId: '1', token: '1-1', stateDir: fs.mkdtempSync(path.join(dir, 'state-')), workDir: dir,
        plan: plan as never, env: { ...(process.env as Record<string, string>), ...extra }, log: (line: string) => { lines.push(line); },
        hooks: { writeEgressState: async (_object: string, body: any) => { written.push(body); }, ...hooks },
      });
      tail = lines.at(-1);
      return { line: lines.find((l) => l.startsWith('EGRESS_SOSPETTI')), written };
    };
    let tail: string | undefined;
    const suspect = 'EGRESS_SOSPETTI gruppo=07 membri=uno:1:calo';
    expect(await launch({ CRAWLER_EGRESS_FALLBACK: '1' })).toEqual({ line: suspect, written: [] });
    // L'ultima riga del launcher: la VM legge solo la coda del log e la consegna di un gruppo grande la riempie.
    expect(tail).toBe(suspect);
    const consegna = Array.from({ length: 5_000 }, (_, i) => `riga di consegna ${i}`);
    expect(parseMeasures([suspect, ...consegna, tail].slice(-4_000).join('\n')).egressSuspects).toEqual([{ slug: 'uno', count: 1, refused: false }]);
    // In un gruppo piccolo entrambe le righe restano nella coda: ogni membro si conta una volta sola.
    expect(parseMeasures([suspect, 'consegna', tail].join('\n')).egressSuspects).toEqual([{ slug: 'uno', count: 1, refused: false }]);
    // Anche quando la consegna si ferma al controllo delle lacune.
    await launch({ CRAWLER_EGRESS_FALLBACK: '1' }, { gapCheck: async () => 1 });
    expect(tail).toBe(suspect);
    expect(await launch({ CRAWLER_EGRESS_FALLBACK: '1', EGRESS_FIXTURE_MEMBER_LOG: 'HTTP 429' }))
      .toEqual({ line: undefined, written: [] });
    const swiss = await launch({ CRAWLER_EGRESS_MILAN_COUNTS: 'uno:1' });
    expect(swiss.line).toBeUndefined();
    expect(swiss.written).toMatchObject([{ slug: 'uno', milan: 1, swiss: 1 }]);
    expect(swiss.written[0].until).toMatch(/^\d{4}-/);
    expect(await launch({})).toEqual({ line: undefined, written: [] });
  });
});

describe('boot della VM', () => {
  it('si ferma se la zona non si legge, invece di comportarsi da Zurigo', () => {
    const boot = fs.readFileSync(new URL('../infra/crawler-runner/vm/boot.sh', import.meta.url), 'utf8');
    expect(boot).toMatch(/\[ -n "\$VM_ZONE" \] \|\| \{ [^\n]*exit 14; \}[\s\S]*-e VM_ZONE="\$VM_ZONE"/);
  });
});

describe('ripiego svizzero', () => {
  const envOf = (zone: string) => Object.fromEntries(
    taskEnv({ group: '22', waveId: 'crawler-wave-aaaaa', config: buildConfig({ image: IMAGE, zone }) }).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );

  it('si accende solo fuori dalla regione del job, e le issue linkano la zona vera', () => {
    expect(egressFallbackActive(milan)).toBe(true);
    expect(envOf('europe-west8-c')).toMatchObject({ CRAWLER_EGRESS_FALLBACK: '1', CRAWLER_VM_ZONE: 'europe-west8-c' });
    expect(envOf('europe-west6-a').CRAWLER_EGRESS_FALLBACK).toBeUndefined();
    expect(egressFallbackActive(buildConfig({ image: IMAGE, zone: 'europe-west8-c', egressFallback: false }))).toBe(false);
    expect(() => buildConfig({ image: IMAGE, zone: 'milano' })).toThrow(/zone/);
  });

  it('lancia il job con un solo task e solo quei membri, in commit', async () => {
    let request: { url: string; body: any } | undefined;
    const fetchImpl = async (url: string, init: any) => {
      request = { url, body: JSON.parse(init.body) };
      return { ok: true, json: async () => ({ metadata: { name: 'projects/p/locations/europe-west6/jobs/crawler-wave/executions/crawler-wave-abcde' } }) };
    };
    const members = [{ slug: 'stadt-zuerich', count: 0, refused: true }, { slug: 'srg-ssr', count: 16, refused: false }];
    const result = await runSwissFallback({ group: '22', members, config: milan, siteCommit: SHA, fetchImpl, token: async () => 't' });
    expect(result).toEqual({ launched: true, members: ['stadt-zuerich', 'srg-ssr'], execution: 'crawler-wave-abcde' });
    expect(request?.url).toBe('https://run.googleapis.com/v2/projects/frontaliere-ticino/locations/europe-west6/jobs/crawler-wave:run');
    expect(request?.body.overrides.taskCount).toBe(1);
    expect(request?.body.overrides.containerOverrides[0].env).toEqual(expect.arrayContaining([
      { name: 'GROUP_OVERRIDE', value: '22' },
      { name: 'CRAWLER_RUNNER_ONLY_MEMBERS', value: 'stadt-zuerich,srg-ssr' },
      { name: 'CRAWLER_EGRESS_MILAN_COUNTS', value: 'stadt-zuerich:0,srg-ssr:16' },
      { name: 'CRAWLER_BUCKET', value: 'frontaliere-ticino-crawler' },
      { name: 'WAVE_MODE', value: 'commit' },
      { name: 'SITE_CODE_COMMIT', value: SHA },
    ]));
    await expect(runSwissFallback({ group: '22', members: [], config: milan, siteCommit: null, fetchImpl, token: async () => 't' })).rejects.toThrow(/sconosciuto/);
  });

  const wave = async ({ zone, mode, fail = false, trigger = 'rete', pause = false }: { zone: string; mode: string; fail?: boolean; trigger?: 'rete' | 'calo'; pause?: boolean }) => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-egress-wave-'));
    const objects = new Map<string, any>();
    if (pause) objects.set('vm/egress/stadt-zuerich.json', JSON.stringify({ until: '2026-12-30T00:00:00Z' }));
    const gcs = {
      getJson: async (object: string) => (objects.has(object) ? JSON.parse(objects.get(object)) : null),
      put: async (object: string, body: any) => { objects.set(object, typeof body === 'string' ? body : JSON.stringify(body)); },
    };
    const docker = {
      remove: async () => {}, create: async () => ({ Id: 'c' }), start: async () => {}, stop: async () => {},
      wait: async () => ({ StatusCode: 0 }), inspect: async () => ({ State: { OOMKilled: false } }),
      logs: async () => egressSuspectsLine('22', [{ slug: 'stadt-zuerich', count: 0, refused: trigger === 'rete' }]),
    };
    const calls: any[] = [];
    await main({
      env: { STATE_DIR: stateDir, HOST_STATE: stateDir, WORK_ROOT: path.join(stateDir, 'work'), HOST_WORK: path.join(stateDir, 'work'), VM_ZONE: zone },
      deps: {
        gcs, docker, fileConfig: { image: IMAGE, mode }, overridesText: JSON.stringify({ forceNew: true, groups: ['22'] }),
        sleep: async () => {}, backoffMs: 0, noSignals: true, now: new Date('2026-12-24T09:05:00Z'),
        readWaveDoc: async () => ({ siteCodeCommit: SHA, numericId: '1' }),
        runSwissFallback: async (input: any) => { calls.push(input); if (fail) throw new Error('jobs.run crawler-wave HTTP 403'); return { launched: true, members: input.members.map((m: any) => m.slug), execution: 'e' }; },
      },
    });
    const state = [...objects.entries()].filter(([k]) => /^vm\/waves\/crawler-wave-[a-z0-9]{5}\.json$/u.test(k)).map(([, v]) => JSON.parse(v))[0];
    return { calls, entry: state.groups['22'] };
  };

  it('parte una volta dal gruppo con sospetti, solo da Milano e solo in commit', async () => {
    const run = await wave({ zone: 'europe-west8-c', mode: 'commit' });
    expect(run.calls.map((c) => [c.group, c.members.map((m: any) => m.slug)])).toEqual([['22', ['stadt-zuerich']]]);
    expect(run.calls[0].siteCommit).toBe(SHA);
    expect(run.entry.egressFallback).toMatchObject({ launched: true });
    expect((await wave({ zone: 'europe-west6-a', mode: 'commit' })).calls).toEqual([]);
    expect((await wave({ zone: 'europe-west8-c', mode: 'shadow' })).calls).toEqual([]);
  });

  it('un membro in sosta col solo calo non fa partire nessun lancio', async () => {
    const paused = await wave({ zone: 'europe-west8-c', mode: 'commit', trigger: 'calo', pause: true });
    expect(paused.calls).toEqual([]);
    expect(paused.entry.egressFallback).toEqual({ launched: false, members: [], cooling: ['stadt-zuerich'] });
    expect((await wave({ zone: 'europe-west8-c', mode: 'commit', trigger: 'rete', pause: true })).calls).toHaveLength(1);
  });

  it('un lancio rifiutato resta scritto nello stato e non ferma l’ondata', async () => {
    const { entry } = await wave({ zone: 'europe-west8-c', mode: 'commit', fail: true });
    expect(entry.status).toBe('done');
    expect(entry.egressFallback).toEqual({ launched: false, members: ['stadt-zuerich'], error: 'jobs.run crawler-wave HTTP 403' });
  });
});
