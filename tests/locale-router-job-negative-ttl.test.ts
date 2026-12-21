/**
 * Job ads asked BEFORE their page exists must not stay "not found" for hours.
 *
 * On 2026-12-19 seven Ticino ads were requested between 14:14Z and 14:24Z, before
 * GitHub Pages served them (14:26Z). With `cacheEverything` the Worker kept the
 * origin 404 for 7200 s in the colo (ATL, where Googlebot always lands), and the
 * 301 to the hub that recoverMissingJobToCantonRoot derives from a "known slug +
 * origin 404" lived as long: Googlebot saw 404/301 until 16:12Z while other
 * colos served 200 from 14:30Z.
 *
 * Contract pinned here: no layer the Worker controls holds an origin 404 of a
 * job URL, or the redirect derived from it, longer than JOB_SHARD_NEGATIVE_TTL
 * (<= 300 s); 2xx/3xx keep the 2 h origin TTL and 5xx are never stored.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import worker, { JOB_NOT_FOUND_CACHE_CONTROL, JOB_SHARD_NEGATIVE_TTL, resetJobRecoveryMemosForTests } from '../infra/cloudflare-worker/locale-router.js';

const APEX = 'https://frontaliereticino.ch';
const MAX_NEGATIVE_TTL_SECONDS = 300;
const SLUG = 'tecnico-impianti-a-fune-monte-tamaro-test';
const JOB_PATH = `/cerca-lavoro-ticino/${SLUG}/`;
const SECTION_ROOT = '/cerca-lavoro-ticino/';

type CfInit = { cf?: { cacheEverything?: boolean; cacheTtl?: number; cacheTtlByStatus?: Record<string, number> } };
type Seen = { url: URL; cf: CfInit['cf'] };

const cacheEntries = new Map<string, Response>();
const cachePuts: Array<{ key: string; cacheControl: string | null }> = [];
const pending: Promise<unknown>[] = [];
const ctx = { waitUntil: (promise: Promise<unknown>) => pending.push(promise) } as unknown as ExecutionContext;

function urlOf(input: RequestInfo | URL): URL {
  return new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
}

/** TTL the cf option applies to `status`, or undefined when the status is not stored. */
function ttlFor(cf: Seen['cf'], status: number): number | undefined {
  const rules = cf?.cacheTtlByStatus ?? {};
  const hits = Object.entries(rules).filter(([range]) => {
    const [first, last = first] = range.split('-').map(Number);
    return status >= first && status <= last;
  });
  expect(hits.length).toBeLessThanOrEqual(1);
  return hits[0]?.[1];
}

function sMaxAge(cacheControl: string | null): number {
  const match = /s-maxage=(\d+)/.exec(cacheControl ?? '');
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
}

/**
 * Pages answers 404 for the job page (not published yet); the section root is
 * live; the job-canon map already knows the slug (the CDN push runs first).
 */
function mockNetwork(opts: { jobStatus?: number; known?: boolean; active?: boolean } = {}) {
  const seen: Seen[] = [];
  const jobStatus = opts.jobStatus ?? 404;
  const known = opts.known ?? true;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    seen.push({ url, cf: (init as CfInit | undefined)?.cf });
    if (url.pathname === '/cdn-build-id.txt') return new Response('1001');
    if (url.pathname.includes('/job-canon/')) {
      const entry = opts.active === false
        ? { it: '/cerca-lavoro-ticino' }
        : { activeCantonRoots: { it: SECTION_ROOT } };
      return Response.json(known ? { [SLUG]: entry } : {});
    }
    if (url.hostname.startsWith('origin-')) {
      if (url.pathname === SECTION_ROOT) return new Response('<html>root</html>', { status: 200 });
      if (url.pathname.endsWith(`/${SLUG}/`)) {
        return new Response(jobStatus === 200 ? '<html>job</html>' : 'gh-pages-404', { status: jobStatus });
      }
    }
    return new Response('gh-pages-404', { status: 404 });
  });
  return seen;
}

beforeEach(() => {
  resetJobRecoveryMemosForTests();
  cacheEntries.clear();
  cachePuts.length = 0;
  pending.length = 0;
  vi.stubGlobal('caches', {
    default: {
      match: vi.fn(async (input: RequestInfo | URL) => cacheEntries.get(urlOf(input).href)?.clone()),
      put: vi.fn(async (input: RequestInfo | URL, response: Response) => {
        cachePuts.push({ key: urlOf(input).href, cacheControl: response.headers.get('Cache-Control') });
        cacheEntries.set(urlOf(input).href, response);
      }),
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('job shard negative TTL', () => {
  it('is at most 300 seconds', () => {
    expect(JOB_SHARD_NEGATIVE_TTL).toBeGreaterThan(0);
    expect(JOB_SHARD_NEGATIVE_TTL).toBeLessThanOrEqual(MAX_NEGATIVE_TTL_SECONDS);
    expect(sMaxAge(JOB_NOT_FOUND_CACHE_CONTROL)).toBeLessThanOrEqual(MAX_NEGATIVE_TTL_SECONDS);
    expect(JOB_NOT_FOUND_CACHE_CONTROL).toContain(`max-age=${JOB_SHARD_NEGATIVE_TTL}`);
  });

  it('applies to every origin fetch of a job page: 4xx short, 2xx/3xx 2 h, 5xx never stored', async () => {
    const seen = mockNetwork();
    await worker.fetch(new Request(`${APEX}${JOB_PATH}`), {}, ctx);

    const jobFetches = seen.filter(({ url }) => url.hostname.startsWith('origin-') && url.pathname.endsWith(`/${SLUG}/`));
    expect(jobFetches.length).toBeGreaterThan(0);
    for (const { cf } of jobFetches) {
      expect(cf?.cacheEverything).toBe(true);
      for (const status of [400, 404, 410, 427, 430, 432, 499]) {
        expect(ttlFor(cf, status)).toBeLessThanOrEqual(MAX_NEGATIVE_TTL_SECONDS);
        expect(ttlFor(cf, status)).toBeGreaterThan(0);
      }
      for (const status of [200, 204, 299, 301, 308]) expect(ttlFor(cf, status)).toBe(7200);
      for (const status of [428, 429, 431, 500, 502, 503, 599]) expect(ttlFor(cf, status)).toBe(-1);
    }
  });

  it('holds no origin fetch of the job chain (page, hub probe) with a longer 404 TTL', async () => {
    const seen = mockNetwork();
    const res = await worker.fetch(new Request(`${APEX}${JOB_PATH}`), {}, ctx);
    expect(res.status).toBe(302);

    const cached = seen.filter(({ url, cf }) => url.hostname.startsWith('origin-') && cf?.cacheEverything);
    // The root memo requires fresh evidence when its own TTL expires.
    const rootProbe = seen.find(({ url }) => url.pathname === SECTION_ROOT);
    expect(rootProbe?.cf).toEqual({ cacheEverything: false, cacheTtl: 0 });
    for (const { cf, url } of cached) {
      expect(ttlFor(cf, 404), `${url.href} 404 TTL`).toBeLessThanOrEqual(MAX_NEGATIVE_TTL_SECONDS);
    }
  });

  it('a 404 for a not-yet-published ad carries a Cache-Control of at most 300 s', async () => {
    mockNetwork({ known: false });
    const res = await worker.fetch(new Request(`${APEX}${JOB_PATH}`), {}, ctx);
    expect(res.status).toBe(404);
    expect(sMaxAge(res.headers.get('Cache-Control'))).toBeLessThanOrEqual(MAX_NEGATIVE_TTL_SECONDS);
    expect(res.headers.get('Cache-Control')).toBe(JOB_NOT_FOUND_CACHE_CONTROL);

    const head = await worker.fetch(new Request(`${APEX}${JOB_PATH}`, { method: 'HEAD' }), {}, ctx);
    expect(head.status).toBe(404);
    expect(sMaxAge(head.headers.get('Cache-Control'))).toBeLessThanOrEqual(MAX_NEGATIVE_TTL_SECONDS);
  });

  it.each([
    { active: true, status: 302 },
    { active: false, status: 301 },
  ])('returns $status for a missing page when active=$active', async ({ active, status }) => {
    mockNetwork({ active });
    const res = await worker.fetch(new Request(`${APEX}${JOB_PATH}`), {}, ctx);
    expect(res.status).toBe(status);
    expect(res.headers.get('Location')).toBe(SECTION_ROOT);
    expect(sMaxAge(res.headers.get('Cache-Control'))).toBeLessThanOrEqual(MAX_NEGATIVE_TTL_SECONDS);
  });

  it('the Cache API never keeps a negative job-alias entry longer than 300 s', async () => {
    mockNetwork({ known: false });
    const res = await worker.fetch(new Request(`${APEX}${JOB_PATH}`), {}, ctx);
    expect(res.status).toBe(404);
    await Promise.all(pending.splice(0));

    const negative = cachePuts.filter(({ key }) => key.includes('/__worker-cache/job-alias-v2/'));
    expect(negative.length).toBeGreaterThan(0);
    for (const { cacheControl } of negative) {
      expect(sMaxAge(cacheControl)).toBeLessThanOrEqual(MAX_NEGATIVE_TTL_SECONDS);
    }
  });

  it('serves 200 as soon as the origin does: no layer replays the earlier 404 or the hub redirect', async () => {
    mockNetwork();
    const before = await worker.fetch(new Request(`${APEX}${JOB_PATH}`), {}, ctx);
    expect(before.status).toBe(302);
    await Promise.all(pending.splice(0));

    vi.restoreAllMocks();
    mockNetwork({ jobStatus: 200 });
    const after = await worker.fetch(new Request(`${APEX}${JOB_PATH}`), {}, ctx);
    expect(after.status).toBe(200);
    expect(after.headers.get('Location')).toBeNull();
  });
});

describe('source guard', () => {
  const source = readFileSync(resolve(process.cwd(), 'infra/cloudflare-worker/locale-router.js'), 'utf8');

  it('never builds an origin cache policy with the 2 h TTL also on 4xx', () => {
    // publicOriginCacheOptions(ORIGIN_CACHE_TTL) with one argument stores a 404
    // for 2 h under the same cache key the real page is later fetched from.
    const bare = [...source.matchAll(/publicOriginCacheOptions\(\s*ORIGIN_CACHE_TTL\s*\)/g)];
    expect(bare).toHaveLength(0);
  });

  it('keeps the shard origin policy on the job negative TTL', () => {
    expect(source).toMatch(
      /const SHARD_ORIGIN_FETCH_CF = publicOriginCacheOptions\(ORIGIN_CACHE_TTL, JOB_SHARD_NEGATIVE_TTL\);/,
    );
    expect(source).toMatch(/const JOB_ALIAS_NEGATIVE_CACHE_TTL = JOB_SHARD_NEGATIVE_TTL;/);
  });
});
