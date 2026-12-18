/**
 * F16: per-request memo of the locale-router 404 recovery chain.
 *
 * The pre-F16 Worker (frozen under tests/fixtures/locale-router-baseline-pre-f16)
 * and the live module run against the same fake network. For a fixed set of
 * requests the client-visible answer must be identical: status, every header and
 * the body hash, errors included, and the structured logs of the failure paths.
 * A second table pins the number of `fetch` subrequests per scenario with a
 * ceiling, before (frozen) and after. The shared harness is
 * tests/helpers/locale-router-equivalence.mjs.
 *
 * LIFETIME OF THE OLD-VERSUS-NEW COMPARISON. The snapshot proves ONCE that the F16
 * refactor changed no response. It is not a standing contract. When a future PR
 * changes a response of the 404 chain ON PURPOSE (a status, a header, a redirect
 * target, the body), the first describe block below and the whole snapshot
 * directory are expected to fail: DELETE them (this describe block, the
 * `baseline` import, the directory tests/fixtures/locale-router-baseline-pre-f16
 * and the old-Worker assertions of the budget table), do not update the snapshot
 * to match the new behaviour. What stays in force afterwards is the `fetch`
 * ceilings of the budget table (against the live Worker alone) and the memo and
 * request-profile tests at the bottom of this file, which do not depend on the
 * snapshot.
 */
import { afterEach, describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain JS Worker snapshot, no type declarations.
import * as baseline from './fixtures/locale-router-baseline-pre-f16/locale-router.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain JS Worker module, no type declarations.
import * as live from '../infra/cloudflare-worker/locale-router.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain ESM test harness.
import { SCENARIOS, openSession, runScenario } from './helpers/locale-router-equivalence.mjs';

const WARMUP_PATH = '/en/find-jobs-zurich/warmup-engineer/';
const MANIFEST_RE = /\/edge\/expired-jobs\/v1\/[a-z]{2}\/manifest\.json$/u;
const sessions: Array<{ close: () => void }> = [];

afterEach(() => {
  while (sessions.length) sessions.pop()?.close();
});

describe('F16 equivalence: pre-F16 Worker vs live Worker', () => {
  // Public config has its own response contract in public-config-edge-cache.test.ts.
  const equivalentScenarios = SCENARIOS.filter(([name]: [string]) => name !== 'public config');
  it.each(equivalentScenarios.map((scenario: [string]) => [scenario[0], scenario]))(
    '%s: same status, headers, body and failure logs (cold, repeated, warm isolate)',
    async (_name: string, scenario: unknown) => {
      const before = await runScenario(baseline, scenario, { repeat: 2 });
      const after = await runScenario(live, scenario, { repeat: 2 });
      for (const attempt of [0, 1]) {
        expect(after.results[attempt].observed).toEqual(before.results[attempt].observed);
        expect(after.results[attempt].logs).toEqual(before.results[attempt].logs);
      }
      const beforeWarm = await runScenario(baseline, scenario, { warmupPath: WARMUP_PATH });
      const afterWarm = await runScenario(live, scenario, { warmupPath: WARMUP_PATH });
      expect(afterWarm.results[0].observed).toEqual(beforeWarm.results[0].observed);
      expect(afterWarm.results[0].logs).toEqual(beforeWarm.results[0].logs);
    },
  );
});

// [scenario, before cold, ceiling cold, before warm, ceiling warm]. "Before"
// counts are what the frozen Worker does today (asserted exactly, so the table
// cannot drift from the snapshot); the ceilings are the budget of the live
// Worker. "Warm" = the same isolate has already served another URL of the
// same 404 chain.
const FETCH_BUDGET: Array<[string, number, number, number, number]> = [
  ['active job, Zurich en', 2, 2, 1, 1],
  ['active job, Ticino it', 2, 2, 1, 1],
  ['active job HEAD', 2, 2, 1, 1],
  ['active job with query', 2, 2, 1, 1],
  ['expired job still in shard', 2, 2, 1, 1],
  ['expired job removed -> section root 301', 8, 7, 7, 5],
  ['expired job removed HEAD', 8, 7, 7, 5],
  ['canton drift 301', 7, 7, 6, 5],
  ['numeric suffix alias 301', 7, 7, 6, 5],
  ['numeric suffix alias with query', 7, 7, 6, 5],
  ['registry alias 301', 7, 7, 6, 5],
  ['unknown slug 404', 7, 6, 6, 4],
  ['unknown slug 404, map 404', 7, 6, 6, 4],
  ['unknown slug HEAD', 7, 6, 6, 4],
  ['unknown slug Ticino it', 8, 7, 7, 6],
  ['map unavailable (503)', 6, 6, 5, 4],
  ['map fetch throws', 6, 6, 5, 4],
  ['marker unavailable', 5, 5, 4, 3],
  ['marker fetch throws', 5, 5, 4, 3],
  ['registry 404', 7, 7, 6, 5],
  ['registry 503', 7, 7, 6, 5],
  ['registry fetch throws', 7, 7, 6, 5],
  ['soft landing active, hit', 5, 5, 4, 3],
  ['soft landing active, miss', 7, 6, 6, 4],
  ['soft landing manifest missing (404)', 8, 7, 7, 5],
  ['soft landing manifest 503', 4, 4, 3, 3],
  ['soft landing manifest bad json', 4, 4, 3, 3],
  ['soft landing manifest wrong locale', 4, 4, 3, 3],
  ['soft landing manifest fetch throws', 4, 4, 3, 3],
  ['soft landing verification header', 3, 3, 2, 2],
  ['soft landing verification header, inactive manifest', 2, 2, 1, 1],
  ['hub, location', 2, 2, 1, 1],
  ['section root', 2, 2, 1, 1],
  ['home it', 1, 1, 1, 1],
  ['home en', 1, 1, 1, 1],
  ['robots.txt', 1, 1, 1, 1],
  ['public config', 1, 1, 1, 1],
  ['article-ish page (altro)', 1, 1, 1, 1],
];

describe('F16 subrequest budget per scenario', () => {
  it('covers every harness scenario exactly once', () => {
    expect(FETCH_BUDGET.map(([name]) => name).sort()).toEqual(
      SCENARIOS.map((scenario: [string]) => scenario[0]).sort(),
    );
  });

  it.each(FETCH_BUDGET)('%s: before %i/%i, live at most %i cold and %i warm', async (
    name: string,
    beforeCold: number,
    ceilingCold: number,
    beforeWarm: number,
    ceilingWarm: number,
  ) => {
    const scenario = SCENARIOS.find((candidate: [string]) => candidate[0] === name);
    const frozenCold = (await runScenario(baseline, scenario)).results[0].fetches.length;
    const frozenWarm = (await runScenario(baseline, scenario, { warmupPath: WARMUP_PATH })).results[0].fetches.length;
    expect([frozenCold, frozenWarm]).toEqual([beforeCold, beforeWarm]);

    const liveCold = (await runScenario(live, scenario)).results[0].fetches.length;
    const liveWarm = (await runScenario(live, scenario, { warmupPath: WARMUP_PATH })).results[0].fetches.length;
    expect(liveCold).toBeLessThanOrEqual(ceilingCold);
    expect(liveWarm).toBeLessThanOrEqual(ceilingWarm);
    expect(liveCold).toBeLessThanOrEqual(beforeCold);
    expect(liveWarm).toBeLessThanOrEqual(beforeWarm);
  });

  it('M3: an unknown slug reads the job-canon map once per request, not twice', async () => {
    const mapReads = async (bundle: unknown) => {
      const session = openSession(bundle, {});
      sessions.push(session);
      const { fetches } = await session.send('/en/find-jobs-zurich/never-existed-engineer/');
      session.close();
      sessions.pop();
      return fetches.filter((call: string) => call.includes('/job-canon/releases/')).length;
    };
    expect(await mapReads(baseline)).toBe(2);
    expect(await mapReads(live)).toBe(1);
  });

  it('M3: a failed map read is attempted again, not reused', async () => {
    const session = openSession(live, { map: '503' });
    sessions.push(session);
    const { fetches, observed } = await session.send('/en/find-jobs-zurich/expired-engineer/');
    expect(observed.status).toBe(503);
    // The failed read answers the request; nothing is remembered from it.
    expect(fetches.filter((call: string) => call.includes('/job-canon/releases/'))).toHaveLength(1);
    session.network.state.map = 'entries';
    const retry = await session.send('/en/find-jobs-zurich/expired-engineer/');
    expect(retry.observed.status).toBe(301);
    expect(retry.fetches.some((call: string) => call.includes('/job-canon/releases/'))).toBe(true);
  });
});

describe('F16 manifest memo (M1)', () => {
  it('does not read the manifest again for a second 404 on the same isolate', async () => {
    const session = openSession(live, { manifest: 'inactive' });
    sessions.push(session);
    const first = await session.send('/en/find-jobs-zurich/never-existed-engineer/');
    const second = await session.send('/en/find-jobs-zurich/another-missing-engineer/');
    expect(first.fetches.filter((call: string) => MANIFEST_RE.test(call.split(' ')[1]))).toHaveLength(1);
    expect(second.fetches.filter((call: string) => MANIFEST_RE.test(call.split(' ')[1]))).toHaveLength(0);
    expect(second.observed.status).toBe(404);
  });

  it('keeps one memo entry per locale', async () => {
    const session = openSession(live, { manifest: 'inactive' });
    sessions.push(session);
    await session.send('/en/find-jobs-zurich/never-existed-engineer/');
    const german = await session.send('/de/jobs-in-zurich/never-existed-engineer/');
    expect(german.fetches.filter((call: string) => MANIFEST_RE.test(call.split(' ')[1]))).toHaveLength(1);
  });

  it('expires the memo after at most a minute', async () => {
    const session = openSession(live, { manifest: 'inactive' });
    sessions.push(session);
    const realNow = Date.now;
    try {
      const start = realNow();
      Date.now = () => start;
      await session.send('/en/find-jobs-zurich/never-existed-engineer/');
      Date.now = () => start + 59_000;
      const inside = await session.send('/en/find-jobs-zurich/second-missing-engineer/');
      Date.now = () => start + 61_000;
      const outside = await session.send('/en/find-jobs-zurich/third-missing-engineer/');
      expect(inside.fetches.some((call: string) => MANIFEST_RE.test(call.split(' ')[1]))).toBe(false);
      expect(outside.fetches.some((call: string) => MANIFEST_RE.test(call.split(' ')[1]))).toBe(true);
    } finally {
      Date.now = realNow;
    }
  });

  it('remembers an HTTP 404 manifest for at most 15 seconds', async () => {
    const session = openSession(live, { manifest: 'missing' });
    sessions.push(session);
    const realNow = Date.now;
    try {
      const start = realNow();
      Date.now = () => start;
      await session.send('/en/find-jobs-zurich/never-existed-engineer/');
      Date.now = () => start + 14_000;
      const inside = await session.send('/en/find-jobs-zurich/second-missing-engineer/');
      Date.now = () => start + 16_000;
      const outside = await session.send('/en/find-jobs-zurich/third-missing-engineer/');
      expect(inside.fetches.some((call: string) => MANIFEST_RE.test(call.split(' ')[1]))).toBe(false);
      expect(outside.fetches.some((call: string) => MANIFEST_RE.test(call.split(' ')[1]))).toBe(true);
    } finally {
      Date.now = realNow;
    }
  });

  it.each(['unavailable', 'bad-json', 'wrong-locale', 'throw'])(
    'never remembers a failed manifest read (%s): the next request reads it again and sees the recovery',
    async (failure: string) => {
      const session = openSession(live, { manifest: failure });
      sessions.push(session);
      const failed = await session.send('/en/find-jobs-zurich/never-existed-engineer/');
      expect(failed.observed.status).toBe(404);
      session.network.state.manifest = 'active';
      const recovered = await session.send('/en/find-jobs-zurich/soft-landing-engineer/');
      expect(recovered.observed.status).toBe(200);
      expect(recovered.fetches.some((call: string) => MANIFEST_RE.test(call.split(' ')[1]))).toBe(true);
    },
  );

  it('the verification header reads the live manifest while a stale one is memoized', async () => {
    const session = openSession(live, { manifest: 'inactive' });
    sessions.push(session);
    // A request without the header memoizes the inactive manifest...
    await session.send('/en/find-jobs-zurich/never-existed-engineer/');
    session.network.state.manifest = 'active';
    // ...yet the verification request reads the live manifest, every time.
    const headers = { 'x-frontaliere-expired-job-edge-verify': '1' };
    const verified = await session.send('/en/find-jobs-zurich/soft-landing-engineer/', { headers });
    expect(verified.observed.status).toBe(200);
    expect(verified.fetches.some((call: string) => MANIFEST_RE.test(call.split(' ')[1]))).toBe(true);
    const again = await session.send('/en/find-jobs-zurich/soft-landing-engineer/', { headers });
    expect(again.fetches.some((call: string) => MANIFEST_RE.test(call.split(' ')[1]))).toBe(true);
  });

  it('does not let the verification header write the memo either', async () => {
    const session = openSession(live, { manifest: 'active' });
    sessions.push(session);
    await session.send('/en/find-jobs-zurich/soft-landing-engineer/', {
      headers: { 'x-frontaliere-expired-job-edge-verify': '1' },
    });
    const plain = await session.send('/en/find-jobs-zurich/soft-landing-engineer/');
    expect(plain.fetches.some((call: string) => MANIFEST_RE.test(call.split(' ')[1]))).toBe(true);
  });
});

describe('F16 request profile log (phase 0)', () => {
  it('logs one request_profile line per request with the class and the exact fetch count', async () => {
    const session = openSession(live, {});
    sessions.push(session);
    const unknown = await session.send('/en/find-jobs-zurich/never-existed-engineer/');
    const home = await session.send('/');
    const active = await session.send('/en/find-jobs-zurich/active-engineer/');
    expect(session.profileLines).toHaveLength(3);
    expect(session.profileLines[0]).toEqual({
      event: 'request_profile', class: 'scaduto', subrequests: unknown.fetches.length, overlapped: false, status: 404,
    });
    expect(session.profileLines[1]).toMatchObject({ class: 'home', subrequests: home.fetches.length });
    expect(session.profileLines[2]).toMatchObject({ class: 'annuncio', subrequests: active.fetches.length });
  });

  it('never logs a path or a query string', async () => {
    const session = openSession(live, {});
    sessions.push(session);
    await session.send('/en/find-jobs-zurich/active-engineer/?token=secret-value');
    const serialized = JSON.stringify(session.profileLines);
    expect(serialized).not.toContain('secret-value');
    expect(serialized).not.toContain('active-engineer');
  });

  it('reports no count when requests overlapped in the isolate, instead of a wrong one', async () => {
    const session = openSession(live, {});
    sessions.push(session);
    await session.send('/en/find-jobs-zurich/never-existed-engineer/', {
      concurrentWith: ['/en/find-jobs-zurich/another-missing-engineer/'],
    });
    expect(session.profileLines).toHaveLength(2);
    for (const line of session.profileLines) {
      expect(line).toMatchObject({ overlapped: true, subrequests: null });
    }
  });

  it.each([
    ['/api/public-config/', 200, 'public-config'],
    ['/sitemap-jobs-zurigo-de.xml', 200, 'sitemap'],
    ['/sitemap-articles-ticino.xml', 200, 'sitemap'],
    ['/', 200, 'home'],
    ['/en/', 200, 'home'],
    ['/robots.txt', 200, 'asset'],
    ['/en/find-jobs-zurich/', 200, 'hub'],
    ['/en/find-jobs-zurich/some-job/', 200, 'annuncio'],
    ['/en/find-jobs-zurich/some-job/', 404, 'scaduto'],
    ['/en/find-jobs-zurich/some-job/', 410, 'scaduto'],
    ['/en/some-article/', 200, 'altro'],
  ])('classifies %s (%i) as %s', (path: string, status: number, expected: string) => {
    expect(live.requestProfileClass(new URL(`https://frontaliereticino.ch${path}`), new Response(null, { status })))
      .toBe(expected);
  });

  it('tells an alias from an expired job by where the redirect points', () => {
    const url = new URL('https://frontaliereticino.ch/en/find-jobs-ticino/some-job/');
    const to = (location: string) => new Response(null, { status: 301, headers: { Location: location } });
    expect(live.requestProfileClass(url, to('/en/find-jobs-zurich/some-job/'))).toBe('alias');
    expect(live.requestProfileClass(url, to('/en/find-jobs-ticino/'))).toBe('scaduto');
    expect(live.requestProfileClass(
      url,
      new Response('x', { status: 200, headers: { 'X-Robots-Tag': 'noindex, follow' } }),
    )).toBe('scaduto');
  });
});
