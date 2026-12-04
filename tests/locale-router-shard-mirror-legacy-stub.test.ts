// @vitest-environment node
/**
 * The legacy-stub -> 301 recovery runs on the router's 200 answer, so a bridge
 * page served from R2 must be upgraded exactly as one served by a live origin:
 * GET and HEAD, the slashless and /index.html forms, a live page at the same
 * path stays 200, and the GET re-read made for HEAD never reaches an origin-*
 * host. Run for every legacy-stub entry that lives under one of the 20 units,
 * with every unit live.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REDIRECT_STUB_MARKER } from '../build-plugins/shared/redirectStubMarker.mjs';
// @ts-expect-error — plain JS Worker module, no type declarations.
import worker, * as router from '../infra/cloudflare-worker/locale-router.js';
// @ts-expect-error — plain JS generated module.
import { EDGE_LEGACY_STUB_REDIRECTS } from '../infra/cloudflare-worker/legacy-stub-redirects.generated.mjs';

const APEX = 'https://frontaliereticino.ch';
const REL = '20261129T1200-run1';
const SHA = 'a'.repeat(64);
const ROOT = '/edge/shard-mirror';
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
const TABLE = EDGE_LEGACY_STUB_REDIRECTS as Record<string, string>;
const stubHtml = `<!DOCTYPE html><html lang="it"><head>${REDIRECT_STUB_MARKER}<meta name="robots" content="noindex,follow"><title>Pagina spostata</title></head><body></body></html>`;
const LIVE_HTML = '<!DOCTYPE html><html lang="it"><head><title>Live</title></head><body>live page</body></html>';

let served: Map<string, string>;
let fetchCalls: URL[];
let errorLog: ReturnType<typeof vi.spyOn>;
let units: string[];
// Same filter as tests/edge-legacy-stub-redirects.test.ts: another edge table
// (EDGE_LEGACY_REDIRECTS, retired paths) answers these before any page is read,
// with a live origin as well.
let inUnits: string[];

beforeEach(() => {
  router.setRestoredPagesSectionsForTests([]);
  units = router.shardMirrorUnits();
  inUnits = Object.keys(TABLE).filter((from) => router.isOfflineSectionPath(from) && from.endsWith('/')
    && router.apexLegacyResponse(new URL(`${APEX}${from}`)) === null && router.lookupRetired(from) === undefined);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-30T12:00:00Z'));
  router.resetSectionTreeLayoutCacheForTests();
  router.__resetCorpusRegistryForTests();
  router.resetShardMirrorForTests();
  router.setShardMirrorEnabledForTests(true);
  served = new Map();
  fetchCalls = [];
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {} } });
  vi.stubGlobal('fetch', vi.fn(async (input: Request | string) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    fetchCalls.push(url);
    if (url.hostname !== 'cdn.frontaliereticino.ch') return new Response('x', { status: 404 });
    const pointer = url.pathname.match(/^\/edge\/shard-mirror\/_pointers\/(.+)\.json$/);
    if (pointer) {
      const unit = pointer[1];
      return Response.json({
        version: 1, unit, status: 'live', release: REL, base: `edge/shard-mirror/_releases/${unit}/${REL}/`,
        objects: 5, bytes: 50, manifestSha256: SHA, activatedAt: '2026-11-29T12:00:00+00:00', previous: null,
      });
    }
    if (url.pathname.endsWith('/_COMPLETE.json')) {
      return Response.json({ unit: url.pathname.split('/')[4], release: REL, manifestSha256: SHA });
    }
    const tree = url.pathname.match(/^\/edge\/shard-mirror\/_releases\/[^/]+\/[^/]+\/tree\/(.+)$/);
    const html = tree ? served.get(decodeURIComponent(tree[1])) : undefined;
    return html === undefined ? new Response('absent', { status: 404 }) : new Response(html, { status: 200 });
  }));
});

afterEach(() => {
  router.setRestoredPagesSectionsForTests();
  router.setShardMirrorEnabledForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  errorLog.mockRestore();
});

const get = (path: string, method = 'GET') => worker.fetch(new Request(`${APEX}${path}`, { method }), {}, ctx);
const noOrigin = () => expect(fetchCalls.filter((url) => url.hostname.startsWith('origin-'))).toEqual([]);

describe('legacy stub recovery on pages served from R2', () => {
  it('has entries under the article units to exercise', () => {
    expect(units).toHaveLength(20);
    expect(inUnits.length).toBeGreaterThanOrEqual(15);
  });

  it('every bridge page in a live unit answers 301 to its target in one hop (GET), keeping the query', async () => {
    for (const from of inUnits) served.set(from.slice(1) + 'index.html', stubHtml);
    for (const from of inUnits) {
      const response = await get(`${from}?utm_source=gsc`);
      expect(response.status, from).toBe(301);
      expect(response.headers.get('Location'), from).toBe(`${TABLE[from]}?utm_source=gsc`);
    }
    noOrigin();
  }, 120_000);

  it('HEAD gets the same 301 without a body, the re-read is a GET on R2 and never an origin', async () => {
    for (const from of inUnits) served.set(from.slice(1) + 'index.html', stubHtml);
    for (const from of inUnits) {
      const response = await get(from, 'HEAD');
      expect(response.status, from).toBe(301);
      expect(response.headers.get('Location'), from).toBe(TABLE[from]);
      expect(await response.text()).toBe('');
    }
    noOrigin();
  }, 120_000);

  it('answers the slashless form (x.html) and the /index.html form the same way, GET and HEAD', async () => {
    for (const from of inUnits.filter((_, index) => index % 5 === 0)) {
      const flat = from.slice(1, -1);
      served.set(`${flat}.html`, stubHtml);
      served.set(`${flat}/index.html`, stubHtml);
      for (const method of ['GET', 'HEAD']) {
        for (const variant of [from.slice(0, -1), `${from}index.html`]) {
          const response = await get(variant, method);
          expect(response.status, `${method} ${variant}`).toBe(301);
          expect(response.headers.get('Location'), `${method} ${variant}`).toBe(TABLE[from]);
        }
      }
    }
    noOrigin();
  });

  it('a live page at a listed path stays 200, GET and HEAD', async () => {
    for (const from of inUnits.filter((_, index) => index % 4 === 0)) {
      served.set(from.slice(1) + 'index.html', LIVE_HTML);
      const getResponse = await get(from);
      expect(getResponse.status, from).toBe(200);
      expect(getResponse.headers.get('Location')).toBeNull();
      expect(await getResponse.text()).toBe(LIVE_HTML);
      const head = await get(from, 'HEAD');
      expect(head.status, `HEAD ${from}`).toBe(200);
      expect(head.headers.get('Location')).toBeNull();
    }
    noOrigin();
  });

  it('a missing page at a listed path stays an R2 404, not a redirect', async () => {
    const from = inUnits[0];
    const response = await get(from);
    expect(response.status).toBe(404);
    noOrigin();
  });

  it('with the switch off nothing is read from /edge/shard-mirror/', async () => {
    router.setShardMirrorEnabledForTests(false);
    await get(inUnits[0]);
    await get(inUnits[0], 'HEAD');
    expect(fetchCalls.some((url) => url.pathname.startsWith(ROOT))).toBe(false);
    noOrigin();
  });
});
