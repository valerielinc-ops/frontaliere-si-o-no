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
  taskEnv,
} from '../infra/crawler-runner/vm/run-wave.mjs';
import { egressSuspects, egressSuspectsLine, snapshotBaselines } from '../scripts/lib/crawler-egress-suspects.mjs';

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
  /** riepilogo riscritto in questo giro; `null` = il membro non lo ha scritto */
  after: { parsed?: number; total?: number; outcome?: string } | null;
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
    fs.writeFileSync(summaryFile(slug), JSON.stringify({ generatedAt: 'prima', parsed: m.before ?? m.jobs }));
  }
  const baselines = snapshotBaselines(list, workDir);
  for (const [slug, m] of Object.entries(members)) {
    fs.writeFileSync(path.join(memberStateDir, `${slug}.status`), `${m.status}\n`);
    fs.writeFileSync(path.join(memberStateDir, `${slug}.log`), m.log ?? '');
    if (m.after) fs.writeFileSync(summaryFile(slug), JSON.stringify({ generatedAt: 'dopo', parsed: m.after.parsed, total: m.after.total, lastFetchOutcome: m.after.outcome ?? null }));
  }
  return egressSuspects({ members: list, memberStateDir, workDir, baselines });
};

describe('membri da rilanciare', () => {
  it('rifiuto di rete: guasto, riga di rete nel log e annunci pubblicati', () => {
    expect(run({
      // conteggio invariato: scatta solo il primo innesco
      'esito-403': { status: '0', log: 'robots.txt HTTP 403', jobs: 4, after: { parsed: 4, outcome: 'source_extraction_failed' } },
      riuscito: { status: '0', log: 'HTTP 403 su una scheda, poi ok', jobs: 9, after: { parsed: 9 } },
      'guasto-di-parser': { status: '1', log: 'feed does not cover the official board', jobs: 9, after: { parsed: 9 } },
      'limite-di-ritmo': { status: '0', log: 'HTTP 429', jobs: 9, after: { parsed: 9, outcome: 'exhausted_retry' } },
      'mai-partito': { status: '0', log: 'fetch failed', jobs: 0, after: { total: 0, outcome: 'connection_error' } },
    })).toEqual(['esito-403']);
  });

  it('calo del conteggio: le forme della shadow del 23-12, senza righe di rete nel log', () => {
    expect(run({
      equans: { status: '124', log: 'watchdog timeout 1800s', jobs: 145, before: 142, after: null },
      'brack-alltron': { status: '1', log: 'Recruitee feed does not cover the official board', jobs: 33, before: 31, after: null },
      'clinique-generale-ste-anne': { status: '0', jobs: 1, after: { parsed: 0, total: 0, outcome: 'ok' } },
      'kanton-aargau': { status: '0', log: 'HTTP 429 on detail page', jobs: 98, before: 84, after: { parsed: 0, outcome: 'exhausted_retry' } },
      'giorgio-armani': { status: '0', jobs: 1, after: { total: 0, outcome: 'filtered_empty' } },
      'srg-ssr': { status: '0', jobs: 50, before: 46, after: { parsed: 16 } },
      // il giro precedente non aveva letto niente: vale quello che e' pubblicato
      'gia-a-zero': { status: '0', jobs: 5, before: 0, after: { parsed: 0, outcome: 'selector_miss' } },
    })).toEqual(['equans', 'brack-alltron', 'clinique-generale-ste-anne', 'kanton-aargau', 'giorgio-armani', 'srg-ssr', 'gia-a-zero']);
  });

  it('calo del conteggio: non scatta sopra la meta, senza riepilogo nuovo o senza storia', () => {
    expect(run({
      stabile: { status: '0', jobs: 40, after: { parsed: 40 } },
      // medimeo: 13 -> 8 non e' un dimezzamento
      medimeo: { status: '0', jobs: 16, before: 13, after: { parsed: 8 } },
      // letto come al giro prima, anche se la slice ne conserva di piu'
      'slice-piu-ricca': { status: '0', jobs: 12, before: 6, after: { parsed: 6 } },
      'senza-riepilogo': { status: '0', jobs: 7, after: null },
      nuovo: { status: '1', jobs: 0, after: null },
    })).toEqual([]);
  });

  it('la riga del launcher torna nelle misure del gruppo', () => {
    const line = egressSuspectsLine('22', ['stadt-zuerich', 'altro-1']);
    expect(parseMeasures(`prima\n${line}\ndopo`).egressSuspects).toEqual(['stadt-zuerich', 'altro-1']);
    expect(parseMeasures(`testo di un annuncio: ${line}`).egressSuspects).toBeUndefined();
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
    const result = await runSwissFallback({ group: '22', members: ['stadt-zuerich'], config: milan, siteCommit: SHA, fetchImpl, token: async () => 't' });
    expect(result).toEqual({ launched: true, members: ['stadt-zuerich'], execution: 'crawler-wave-abcde' });
    expect(request?.url).toBe('https://run.googleapis.com/v2/projects/frontaliere-ticino/locations/europe-west6/jobs/crawler-wave:run');
    expect(request?.body.overrides.taskCount).toBe(1);
    expect(request?.body.overrides.containerOverrides[0].env).toEqual(expect.arrayContaining([
      { name: 'GROUP_OVERRIDE', value: '22' },
      { name: 'CRAWLER_RUNNER_ONLY_MEMBERS', value: 'stadt-zuerich' },
      { name: 'WAVE_MODE', value: 'commit' },
      { name: 'SITE_CODE_COMMIT', value: SHA },
    ]));
    await expect(runSwissFallback({ group: '22', members: ['x'], config: milan, siteCommit: null, fetchImpl, token: async () => 't' })).rejects.toThrow(/sconosciuto/);
  });

  const wave = async ({ zone, mode, fail = false }: { zone: string; mode: string; fail?: boolean }) => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-egress-wave-'));
    const objects = new Map<string, any>();
    const gcs = {
      getJson: async (object: string) => (objects.has(object) ? JSON.parse(objects.get(object)) : null),
      put: async (object: string, body: any) => { objects.set(object, typeof body === 'string' ? body : JSON.stringify(body)); },
    };
    const docker = {
      remove: async () => {}, create: async () => ({ Id: 'c' }), start: async () => {}, stop: async () => {},
      wait: async () => ({ StatusCode: 0 }), inspect: async () => ({ State: { OOMKilled: false } }),
      logs: async () => egressSuspectsLine('22', ['stadt-zuerich']),
    };
    const calls: any[] = [];
    await main({
      env: { STATE_DIR: stateDir, HOST_STATE: stateDir, WORK_ROOT: path.join(stateDir, 'work'), HOST_WORK: path.join(stateDir, 'work'), VM_ZONE: zone },
      deps: {
        gcs, docker, fileConfig: { image: IMAGE, mode }, overridesText: JSON.stringify({ forceNew: true, groups: ['22'] }),
        sleep: async () => {}, backoffMs: 0, noSignals: true, now: new Date('2026-12-24T09:05:00Z'),
        readWaveDoc: async () => ({ siteCodeCommit: SHA, numericId: '1' }),
        runSwissFallback: async (input: any) => { calls.push(input); if (fail) throw new Error('jobs.run crawler-wave HTTP 403'); return { launched: true, members: input.members, execution: 'e' }; },
      },
    });
    const state = [...objects.entries()].filter(([k]) => /^vm\/waves\/crawler-wave-[a-z0-9]{5}\.json$/u.test(k)).map(([, v]) => JSON.parse(v))[0];
    return { calls, entry: state.groups['22'] };
  };

  it('parte una volta dal gruppo con sospetti, solo da Milano e solo in commit', async () => {
    const run = await wave({ zone: 'europe-west8-c', mode: 'commit' });
    expect(run.calls.map((c) => [c.group, c.members])).toEqual([['22', ['stadt-zuerich']]]);
    expect(run.calls[0].siteCommit).toBe(SHA);
    expect(run.entry.egressFallback).toMatchObject({ launched: true });
    expect((await wave({ zone: 'europe-west6-a', mode: 'commit' })).calls).toEqual([]);
    expect((await wave({ zone: 'europe-west8-c', mode: 'shadow' })).calls).toEqual([]);
  });

  it('un lancio rifiutato resta scritto nello stato e non ferma l’ondata', async () => {
    const { entry } = await wave({ zone: 'europe-west8-c', mode: 'commit', fail: true });
    expect(entry.status).toBe('done');
    expect(entry.egressFallback).toEqual({ launched: false, members: ['stadt-zuerich'], error: 'jobs.run crawler-wave HTTP 403' });
  });
});
