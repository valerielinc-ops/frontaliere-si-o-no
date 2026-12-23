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
import { egressSuspects, egressSuspectsLine } from '../scripts/lib/crawler-egress-suspects.mjs';

const IMAGE = `europe-west6-docker.pkg.dev/frontaliere-ticino/crawler/crawler-runner@sha256:${'a'.repeat(64)}`;
const milan = buildConfig({ image: IMAGE, zone: 'europe-west8-c' });

type Member = { status: string; log: string; jobs: number; outcome?: string };

const fixture = (members: Record<string, Member>) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-egress-'));
  const memberStateDir = path.join(root, 'state');
  const workDir = path.join(root, 'site');
  for (const dir of [memberStateDir, path.join(workDir, 'data/jobs/by-crawler'), path.join(workDir, 'data/jobs-crawler-summaries/by-crawler')]) fs.mkdirSync(dir, { recursive: true });
  for (const [slug, m] of Object.entries(members)) {
    fs.writeFileSync(path.join(memberStateDir, `${slug}.status`), `${m.status}\n`);
    fs.writeFileSync(path.join(memberStateDir, `${slug}.log`), m.log);
    // slice e riepilogo portano il crawlerId, stato e log lo slug
    fs.writeFileSync(path.join(workDir, `data/jobs/by-crawler/${slug}-id.json`), JSON.stringify({ jobs: Array.from({ length: m.jobs }, () => ({})) }));
    fs.writeFileSync(path.join(workDir, `data/jobs-crawler-summaries/by-crawler/${slug}-id.json`), JSON.stringify({ lastFetchOutcome: m.outcome ?? null }));
  }
  return { members: Object.keys(members).map((slug) => ({ slug, crawlerId: `${slug}-id` })), memberStateDir, workDir };
};

describe('membri respinti dalla rete', () => {
  it('servono insieme guasto, rifiuto di rete nel log e annunci pubblicati', () => {
    const input = fixture({
      watchdog: { status: '124', log: 'page.goto: net::ERR_CONNECTION_TIMED_OUT at https://example.test', jobs: 3 },
      'esito-403': { status: '0', log: 'robots.txt HTTP 403', jobs: 2, outcome: 'source_extraction_failed' },
      'fetch-caduto': { status: '1', log: 'Listing fetch failed: fetch failed', jobs: 1 },
      riuscito: { status: '0', log: 'HTTP 403 su una scheda, poi ok', jobs: 9 },
      'guasto-di-parser': { status: '1', log: 'feed does not cover the official board', jobs: 9 },
      'limite-di-ritmo': { status: '0', log: 'HTTP 429', jobs: 9, outcome: 'exhausted_retry' },
      'senza-annunci': { status: '0', log: 'fetch failed', jobs: 0, outcome: 'connection_error' },
    });
    expect(egressSuspects(input)).toEqual(['watchdog', 'esito-403', 'fetch-caduto']);
  });

  it('la riga del launcher torna nelle misure del gruppo', () => {
    const line = egressSuspectsLine('22', ['stadt-zuerich', 'altro-1']);
    expect(parseMeasures(`prima\n${line}\ndopo`).egressSuspects).toEqual(['stadt-zuerich', 'altro-1']);
    expect(parseMeasures(`testo di un annuncio: ${line}`).egressSuspects).toBeUndefined();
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
    const result = await runSwissFallback({ group: '22', members: ['stadt-zuerich'], config: milan, fetchImpl, token: async () => 't' });
    expect(result).toEqual({ launched: true, members: ['stadt-zuerich'], execution: 'crawler-wave-abcde' });
    expect(request?.url).toBe('https://run.googleapis.com/v2/projects/frontaliere-ticino/locations/europe-west6/jobs/crawler-wave:run');
    expect(request?.body.overrides.taskCount).toBe(1);
    expect(request?.body.overrides.containerOverrides[0].env).toEqual(expect.arrayContaining([
      { name: 'GROUP_OVERRIDE', value: '22' },
      { name: 'CRAWLER_RUNNER_ONLY_MEMBERS', value: 'stadt-zuerich' },
      { name: 'WAVE_MODE', value: 'commit' },
    ]));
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
        runSwissFallback: async (input: any) => { calls.push(input); if (fail) throw new Error('jobs.run crawler-wave HTTP 403'); return { launched: true, members: input.members, execution: 'e' }; },
      },
    });
    const state = [...objects.entries()].filter(([k]) => /^vm\/waves\/crawler-wave-[a-z0-9]{5}\.json$/u.test(k)).map(([, v]) => JSON.parse(v))[0];
    return { calls, entry: state.groups['22'] };
  };

  it('parte una volta dal gruppo con sospetti, solo da Milano e solo in commit', async () => {
    const run = await wave({ zone: 'europe-west8-c', mode: 'commit' });
    expect(run.calls.map((c) => [c.group, c.members])).toEqual([['22', ['stadt-zuerich']]]);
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
