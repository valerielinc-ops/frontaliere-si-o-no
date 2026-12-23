/**
 * R2 mirror of the editorial sections (pointers served by a fake CDN), their
 * only source. Contract under test: no request ever to an origin-* or a
 * *.github.io host, R2 404 stays a real 404, errors and a unit without a live
 * release are stale-or-503, the pointer is strict and read once per request, the
 * CDN cannot add headers to the apex, the visitor's cookie never reaches the CDN.
 * The fake network answers 200 on every *.github.io host, so a request to one
 * would show in the page and not only in the call list.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ARTICLES_API_BASE } from '../scripts/lib/articles-api-default-base.mjs';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import worker, * as router from '../infra/cloudflare-worker/locale-router.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS helper.
import { shardOriginForApexUrl } from '../scripts/lib/cf-worker-routes.mjs';

const APEX = 'https://frontaliereticino.ch';
const NOW = new Date('2026-11-30T12:00:00Z');
const ARTICLE_REGISTRY_URL = `${DEFAULT_ARTICLES_API_BASE}/slugs.json`;
const REL = '20261129T1200-run1';
const ROOT = '/edge/shard-mirror';
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
const SHA = 'a'.repeat(64);
const PAGES_BODY = '<html>GitHub Pages</html>';

const livePointer = (unit: string, extra: Record<string, unknown> = {}) => ({
  version: 1, unit, status: 'live', release: REL, base: `edge/shard-mirror/_releases/${unit}/${REL}/`,
  objects: 10, bytes: 1000, manifestSha256: SHA, activatedAt: '2026-11-29T12:00:00+00:00', previous: null, ...extra,
});
const marker = (unit: string) => ({ unit, release: REL, manifestSha256: SHA, objects: 10 });
const treePath = (unit: string, key: string) => `${ROOT}/_releases/${unit}/${REL}/tree/${key.split('/').map(encodeURIComponent).join('/')}`;

type Handler = (url: URL, init: any) => Response | Promise<Response> | undefined;
let fetchCalls: { url: URL; init: any }[];
let pointers: Record<string, () => Response>;
let markers: Record<string, () => Response>;
let objects: Map<string, () => Response>;
let extraHandler: Handler | null;
let errorLog: ReturnType<typeof vi.spyOn>;
let stale: Response | null;
let buildIdAvailable: boolean;

const originCalls = () => fetchCalls.filter((call) => call.url.hostname.startsWith('origin-'));
const githubCalls = () => fetchCalls.filter((call) => call.url.hostname.endsWith('.github.io'));
const markerCalls = () => fetchCalls.filter((call) => call.url.pathname.endsWith('_COMPLETE.json'));
const pointerCalls = (unit?: string) => fetchCalls.filter((call) => call.url.pathname.startsWith(`${ROOT}/_pointers/${unit ?? ''}`));

function goLive(unit: string, extra: Record<string, unknown> = {}) {
  pointers[unit] = () => Response.json(livePointer(unit, extra));
  markers[unit] = () => Response.json(marker(unit));
}
const put = (unit: string, key: string, body: BodyInit | null = '<html>ok</html>', init: ResponseInit = { status: 200 }) => {
  objects.set(treePath(unit, key), () => new Response(body, init));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  router.resetSectionTreeLayoutCacheForTests();
  router.__resetCorpusRegistryForTests();
  router.resetShardMirrorForTests();
  fetchCalls = [];
  pointers = {};
  markers = {};
  objects = new Map();
  extraHandler = null;
  stale = null;
  buildIdAvailable = true;
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('caches', {
    default: {
      match: async () => stale ?? undefined,
      put: async () => {},
    },
  });
  vi.stubGlobal('fetch', vi.fn(async (input: Request | string, init?: any) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    fetchCalls.push({ url, init: typeof input === 'string' ? init : { ...init, headers: input.headers, redirect: input.redirect } });
    if (url.hostname.endsWith('.github.io')) return new Response(PAGES_BODY);
    if (url.hostname.startsWith('origin-')) {
      return extraHandler?.(url, init) ?? new Response('not found', { status: 404 });
    }
    if (url.hostname === 'cdn.frontaliereticino.ch') {
      const custom = extraHandler?.(url, init);
      if (custom) return custom;
      if (url.pathname === '/cdn-build-id.txt') return new Response(buildIdAvailable ? '1001' : 'no', { status: buildIdAvailable ? 200 : 503 });
      const pointer = url.pathname.match(/^\/edge\/shard-mirror\/_pointers\/(.+)\.json$/);
      if (pointer) return (pointers[pointer[1]] ?? (() => new Response('nope', { status: 404 })))();
      const mark = url.pathname.match(/^\/edge\/shard-mirror\/_releases\/([^/]+)\/[^/]+\/_COMPLETE\.json$/);
      if (mark) return (markers[mark[1]] ?? (() => new Response('nope', { status: 404 })))();
      const object = objects.get(url.pathname);
      if (object) return object();
    }
    return new Response('absent', { status: 404 });
  }));
});

afterEach(() => {
  expect(githubCalls().map((call) => call.url.href)).toEqual([]);
  router.resetShardMirrorForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  errorLog.mockRestore();
});

const get = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`${APEX}${path}`, init), {}, ctx);

it('uses Pages for all twelve canton routes', async () => {
  const routes = router.SECTION_ROUTES.filter((route: { section: string }) => ['uri', 'vaud', 'vallese'].includes(route.section));
  expect(routes).toHaveLength(12);
  extraHandler = (url) => url.hostname.startsWith('origin-') ? new Response('<html>Pages</html>') : undefined;
  for (const route of routes) {
    fetchCalls.length = 0;
    const response = await get(`${route.prefix}/`);
    expect(response.status).toBe(200);
    expect(response.headers.get(router.SHARD_MIRROR_HEADER)).toBeNull();
    const originCall = fetchCalls.find(({ url }) => url.hostname === `origin-${route.section}-${route.locale}.frontaliereticino.ch`);
    expect(originCall?.init.cache).toBeUndefined();
    expect(originCall?.init.cf).toMatchObject({
      cacheEverything: true,
      cacheTtlByStatus: { '200-299': 7200, '500-599': -1 },
    });
    expect(fetchCalls.some(({ url }) => url.pathname.startsWith('/edge/shard-mirror/'))).toBe(false);
  }
});

it('serves the eight editorial routes from R2 and asks nothing else, GET and HEAD', async () => {
  const routes = router.SECTION_ROUTES.filter((route: { section: string }) =>
    ['articolifrontaliere', 'articolisvizzera'].includes(route.section));
  expect(routes).toHaveLength(8);
  for (const route of routes) {
    const unit = `${route.section}-${route.locale}`;
    goLive(unit);
    put(unit, `${route.prefix.slice(1)}/index.html`, `<html>${unit}</html>`);
    fetchCalls.length = 0;
    const response = await get(`${route.prefix}/`);
    expect(response.status, unit).toBe(200);
    expect(await response.text()).toBe(`<html>${unit}</html>`);
    expect(response.headers.get(router.SHARD_MIRROR_HEADER)).toBe(`${unit}@${REL}`);
    // Pointer, marker, page: no layout registry and no GitHub Pages.
    expect(fetchCalls.map(({ url }) => url.pathname)).toEqual([
      `${ROOT}/_pointers/${unit}.json`,
      `${ROOT}/_releases/${unit}/${REL}/_COMPLETE.json`,
      treePath(unit, `${route.prefix.slice(1)}/index.html`),
    ]);
    fetchCalls.length = 0;
    expect((await get(`${route.prefix}/`, { method: 'HEAD' })).status, unit).toBe(200);
    expect(fetchCalls, unit).toHaveLength(1);
  }
});

describe('parseShardMirrorPointer (strict schema)', () => {
  const parse = (value: unknown, unit = 'articolifrontaliere-it') => router.parseShardMirrorPointer(
    typeof value === 'string' ? value : JSON.stringify(value), unit,
  );
  const valid = livePointer('articolifrontaliere-it');

  it('accepts a live pointer and recomputes the base itself', () => {
    const result = parse({ ...valid, shrinkAccepted: false, rolledBack: true, dataAsOf: '2026-11-28T23:40:00Z' });
    expect(result).toMatchObject({ kind: 'live', unit: 'articolifrontaliere-it', release: REL, base: valid.base, dataAsOf: '2026-11-28T23:40:00Z' });
    expect(parse(valid).dataAsOf).toBeNull();
  });

  it('accepts a previous release and the tool timestamp with an offset', () => {
    const previous = { release: '20261128T1000-old', base: 'edge/shard-mirror/_releases/articolifrontaliere-it/20261128T1000-old/' };
    expect(parse({ ...valid, previous }).kind).toBe('live');
  });

  it('trusts nothing but the status of an off pointer', () => {
    expect(parse({ version: 1, unit: 'articolifrontaliere-it', status: 'off', release: '../..', objects: -3 })).toEqual({ kind: 'off' });
  });

  it.each([
    ['version 2', { version: 2 }],
    ['version as text', { version: '1' }],
    ['another unit', { unit: 'articolifrontaliere-en' }],
    ['unknown status', { status: 'paused' }],
    ['base not derived', { base: 'edge/shard-mirror/_releases/articolifrontaliere-it/other/' }],
    ['base from another unit', { base: `edge/shard-mirror/_releases/articolisvizzera-it/${REL}/` }],
    ['release with dot dot', { release: '20261129T1200-a..b', base: 'edge/shard-mirror/_releases/articolifrontaliere-it/20261129T1200-a..b/' }],
    ['release without timestamp', { release: 'run1', base: 'edge/shard-mirror/_releases/articolifrontaliere-it/run1/' }],
    ['zero objects', { objects: 0 }],
    ['fractional objects', { objects: 1.5 }],
    ['zero bytes', { bytes: 0 }],
    ['short sha', { manifestSha256: 'abc' }],
    ['upper case sha', { manifestSha256: 'A'.repeat(64) }],
    ['bad activatedAt', { activatedAt: 'yesterday' }],
    ['activatedAt a week ahead', { activatedAt: '2026-12-07T12:00:00Z' }],
    ['previous as text', { previous: 'x' }],
    ['previous without base', { previous: { release: REL } }],
    ['previous with a foreign base', { previous: { release: REL, base: 'edge/shard-mirror/_releases/articolisvizzera-it/x/' } }],
    ['previous missing', { previous: undefined }],
    ['dataAsOf not a date', { dataAsOf: 'soon' }],
    ['dataAsOf in the future', { dataAsOf: '2026-12-30T00:00:00Z' }],
  ])('refuses %s', (_name, patch) => {
    expect(parse({ ...valid, ...patch })).toBeNull();
  });

  it('refuses a body above 16 KB, invalid JSON, a BOM, an array and a unit it does not know', () => {
    expect(parse({ ...valid, padding: 'x'.repeat(17 * 1024) })).toBeNull();
    expect(parse('{not json')).toBeNull();
    expect(parse(`﻿${JSON.stringify(valid)}`)).toBeNull();
    expect(parse('[]')).toBeNull();
    expect(parse('null')).toBeNull();
    expect(parse(valid, 'ticino-it')).toBeNull();
  });
});

describe('pointer loading and memory', () => {
  const unit = 'articolifrontaliere-it';
  const load = (now: number) => router.loadShardMirrorPointer(unit, now);

  it('reads a live pointer once a minute and verifies the completion marker', async () => {
    goLive(unit);
    expect((await load(1000)).kind).toBe('live');
    expect((await load(1000 + 59_000)).kind).toBe('live');
    expect(pointerCalls(unit)).toHaveLength(1);
    expect(markerCalls()).toHaveLength(1);
    await load(1000 + 61_000);
    expect(pointerCalls(unit)).toHaveLength(2);
  });

  it('verifies the marker once per release, and again for another release or manifest', async () => {
    goLive(unit);
    await load(1000);
    for (const minute of [1, 2, 3]) expect((await load(1000 + minute * 61_000)).kind).toBe('live');
    expect(pointerCalls(unit)).toHaveLength(4);
    expect(markerCalls()).toHaveLength(1);

    // Same release name, another manifest: not the release that was verified.
    pointers[unit] = () => Response.json(livePointer(unit, { manifestSha256: 'b'.repeat(64) }));
    expect((await load(1000 + 4 * 61_000)).pointer.manifestSha256).toBe(SHA);
    expect(markerCalls()).toHaveLength(2);

    // A new release that is not complete is still refused, one that is complete is taken.
    const next = '20261130T0900-run2';
    const base = `edge/shard-mirror/_releases/${unit}/${next}/`;
    pointers[unit] = () => Response.json(livePointer(unit, { release: next, base }));
    markers[unit] = () => new Response('no', { status: 404 });
    expect((await load(1000 + 5 * 61_000)).pointer.release).toBe(REL);
    markers[unit] = () => Response.json({ unit, release: next, manifestSha256: SHA });
    expect((await load(1000 + 6 * 61_000)).pointer.release).toBe(next);
    expect(markerCalls()).toHaveLength(4);
  });

  it('asks the CDN with a manual redirect, no cookie and edge caching limited to 200 and 404', async () => {
    goLive(unit);
    await load(1000);
    const call = pointerCalls(unit)[0];
    expect(call.init.redirect).toBe('manual');
    expect(call.init.headers).toBeUndefined();
    const status = call.init.cf.cacheTtlByStatus;
    expect(status['200-299']).toBe(30);
    expect(status['404']).toBe(30);
    expect(status['300-403']).toBe(-1);
    expect(status['405-599']).toBe(-1);
  });

  it('treats an absent pointer as off', async () => {
    expect(await load(1000)).toMatchObject({ kind: 'off' });
  });

  it('returns error without a valid value, retrying no sooner than 15 seconds', async () => {
    pointers[unit] = () => new Response('boom', { status: 500 });
    expect((await load(1000)).kind).toBe('error');
    expect((await load(1000 + 14_000)).kind).toBe('error');
    expect(pointerCalls(unit)).toHaveLength(1);
    goLive(unit);
    expect((await load(1000 + 15_000)).kind).toBe('live');
  });

  it.each([
    ['5xx', () => new Response('x', { status: 503 })],
    ['403', () => new Response('x', { status: 403 })],
    ['redirect', () => new Response(null, { status: 301, headers: { Location: '/x' } })],
    ['garbage', () => new Response('{', { status: 200 })],
    ['throw', () => { throw new TypeError('network'); }],
  ])('keeps the last valid value when a refresh fails: %s', async (_name, failure) => {
    goLive(unit);
    expect((await load(1000)).kind).toBe('live');
    pointers[unit] = failure as () => Response;
    expect((await load(1000 + 61_000)).kind).toBe('live');
    expect((await load(1000 + 200_000)).kind).toBe('live');
  });

  it('a 404 after live does not turn the unit off', async () => {
    goLive(unit);
    await load(1000);
    delete pointers[unit];
    expect((await load(1000 + 61_000)).kind).toBe('live');
    expect((await load(1000 + 400_000)).kind).toBe('live');
  });

  it('only an explicit off switches a live unit off', async () => {
    goLive(unit);
    await load(1000);
    pointers[unit] = () => Response.json({ version: 1, unit, status: 'off' });
    expect((await load(1000 + 61_000)).kind).toBe('off');
  });

  it.each([
    ['marker missing', () => new Response('no', { status: 404 })],
    ['marker of another release', () => Response.json({ unit, release: '20261101T0000-x', manifestSha256: SHA })],
    ['marker of another manifest', () => Response.json({ unit, release: REL, manifestSha256: 'b'.repeat(64) })],
    ['marker of another unit', () => Response.json({ unit: 'articolifrontaliere-en', release: REL, manifestSha256: SHA })],
    ['marker not JSON', () => new Response('{', { status: 200 })],
  ])('does not trust a pointer to an incomplete release: %s', async (_name, response) => {
    pointers[unit] = () => Response.json(livePointer(unit));
    markers[unit] = response;
    expect((await load(1000)).kind).toBe('error');
  });

  it('two cold isolates each read the CDN; a request awaits only its own fetch', async () => {
    goLive(unit);
    await load(1000);
    router.resetShardMirrorForTests();
    await load(1000);
    expect(pointerCalls(unit)).toHaveLength(2);
    // Two concurrent cold reads are two fetches: nothing is shared between requests.
    router.resetShardMirrorForTests();
    await Promise.all([load(5000), load(5000)]);
    expect(pointerCalls(unit)).toHaveLength(4);
  });
});

describe('serving from a live unit', () => {
  beforeEach(() => {
    goLive('articolifrontaliere-it');
    put('articolifrontaliere-it', 'articoli-frontaliere/index.html', '<!doctype html><title>Articoli</title>', {
      status: 200, headers: { ETag: '"abc"', 'Content-Length': '33', 'X-Robots-Tag': 'noindex, nofollow',
        Link: '<https://x>; rel="canonical"', 'Set-Cookie': 'a=b', 'Cache-Control': 'private', 'CF-Cache-Status': 'HIT',
        'Content-Type': 'application/octet-stream' },
    });
  });

  it('answers 200 from the release tree and never asks an origin', async () => {
    const response = await get('/articoli-frontaliere/');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<title>Articoli</title>');
    expect(response.headers.get(router.SHARD_MIRROR_HEADER)).toBe(`articolifrontaliere-it@${REL}`);
    expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=600, s-maxage=600');
    expect(originCalls()).toHaveLength(0);
  });

  it('copies only allow-listed headers: no X-Robots-Tag, Link, cookie or CDN cache header reaches the apex', async () => {
    const response = await get('/articoli-frontaliere/');
    expect(response.headers.get('x-robots-tag')).toBeNull();
    expect(response.headers.get('link')).toBeNull();
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('cf-cache-status')).toBeNull();
    expect(response.headers.get('etag')).toBe('"abc"');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('does not forward the visitor cookie, authorization or any other header to the CDN', async () => {
    // An asset path: article documents drop the conditional headers at the
    // Worker entry (withoutConditionalHeaders), assets keep them.
    put('articolifrontaliere-it', 'articoli-frontaliere/cover.png', 'PNG');
    await get('/articoli-frontaliere/cover.png', {
      headers: { Cookie: 'session=secret', Authorization: 'Bearer x', 'X-Custom': '1', Referer: 'https://a.example/', 'If-None-Match': '"zzz"' },
    });
    const call = fetchCalls.find((entry) => entry.url.pathname === treePath('articolifrontaliere-it', 'articoli-frontaliere/cover.png'))!;
    const names = [...new Headers(call.init.headers).keys()].sort();
    expect(names).toEqual(['accept-encoding', 'if-none-match']);
    expect(call.init.redirect).toBe('manual');
    expect(new Headers(call.init.headers).get('accept-encoding')).toBe('identity');
  });

  it('answers HEAD without a body, with Content-Length', async () => {
    const response = await get('/articoli-frontaliere/', { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
    expect(response.headers.get('Content-Length')).toBe('33');
    expect(originCalls()).toHaveLength(0);
  });

  it('passes a 304 on to the visitor', async () => {
    objects.set(treePath('articolifrontaliere-it', 'articoli-frontaliere/cover.png'), () => new Response(null, { status: 304, headers: { ETag: '"abc"' } }));
    const response = await get('/articoli-frontaliere/cover.png', { headers: { 'If-None-Match': '"abc"' } });
    expect(response.status).toBe(304);
    expect(response.headers.get('ETag')).toBe('"abc"');
    expect(await response.text()).toBe('');
  });

  it('forwards Range for a PDF and drops it for a document', async () => {
    put('articolifrontaliere-it', 'articoli-frontaliere/guida.pdf', 'PDFBYTES', { status: 206, headers: { 'Content-Range': 'bytes 0-3/8', 'Accept-Ranges': 'bytes' } });
    const pdf = await get('/articoli-frontaliere/guida.pdf', { headers: { Range: 'bytes=0-3' } });
    expect(pdf.status).toBe(206);
    expect(pdf.headers.get('Content-Range')).toBe('bytes 0-3/8');
    expect(pdf.headers.get('Content-Type')).toBe('application/pdf');
    await get('/articoli-frontaliere/', { headers: { Range: 'bytes=0-3' } });
    const cdnCalls = fetchCalls.filter((entry) => entry.url.hostname === 'cdn.frontaliereticino.ch');
    const pdfCall = cdnCalls.find((entry) => entry.url.pathname.endsWith('guida.pdf'))!;
    const pageCall = cdnCalls.find((entry) => entry.url.pathname.endsWith('articoli-frontaliere/index.html'))!;
    expect(new Headers(pdfCall.init.headers).get('range')).toBe('bytes=0-3');
    expect(new Headers(pageCall.init.headers).get('range')).toBeNull();
  });

  it('chooses Content-Type from the extension, not from the CDN', async () => {
    put('articolifrontaliere-it', 'articoli-frontaliere/sitemap.xml', '<x/>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    put('articolifrontaliere-it', 'articoli-frontaliere/blob.bin', 'x');
    expect((await get('/articoli-frontaliere/sitemap.xml')).headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
    expect((await get('/articoli-frontaliere/blob.bin')).headers.get('Content-Type')).toBe('application/octet-stream');
    expect((await get('/articoli-frontaliere/blob.bin')).headers.get('Cache-Control')).toBe('public, max-age=21600, s-maxage=21600');
  });

  it('serves x.html on /x, and 301s a directory without the slash', async () => {
    put('articolifrontaliere-it', 'articoli-frontaliere/pagina.html', 'flat');
    put('articolifrontaliere-it', 'articoli-frontaliere/cartella/index.html', 'dir');
    expect(await (await get('/articoli-frontaliere/pagina')).text()).toBe('flat');
    const redirect = await get('/articoli-frontaliere/cartella?x=1');
    expect(redirect.status).toBe(301);
    expect(redirect.headers.get('Location')).toBe(`${APEX}/articoli-frontaliere/cartella/?x=1`);
    expect(originCalls()).toHaveLength(0);
    const bare = await get('/articoli-frontaliere');
    expect(bare.status).toBe(301);
    expect(bare.headers.get('Location')).toBe(`${APEX}/articoli-frontaliere/`);
  });

  it('does not use the mirror for another method', async () => {
    const response = await get('/articoli-frontaliere/', { method: 'POST' });
    expect(response.status).toBe(404);
    expect(fetchCalls.some((entry) => entry.url.pathname.includes('/tree/'))).toBe(false);
    expect(originCalls()).toHaveLength(0);
  });

  it('serves a non-ASCII article path from the decoded key, re-encoded per segment', async () => {
    goLive('articolifrontaliere-fr');
    put('articolifrontaliere-fr', 'fr/articles-frontalier/ristournes-gelées-tessin-italie/index.html', 'fr-ok');
    for (const path of [
      '/fr/articles-frontalier/ristournes-gel%C3%A9es-tessin-italie/',
      '/fr/articles-frontalier/ristournes-gelées-tessin-italie/',
    ]) {
      const response = await get(path);
      expect(response.status, path).toBe(200);
      expect(await response.text()).toBe('fr-ok');
    }
    const call = fetchCalls.find((entry) => entry.url.pathname.includes('/tree/'))!;
    expect(call.url.pathname).toContain('gel%C3%A9es');
  });

  it('refuses traversal and _tree without a subrequest to the tree', async () => {
    for (const path of ['/articoli-frontaliere/a%2Fb/', '/articoli-frontaliere/a%5Cb/', '/articoli-frontaliere/%2e%2e/vaud/',
      '/articoli-frontaliere/_tree/ab/x/', '/articoli-frontaliere//x/', '/articoli-frontaliere/a%00b/']) {
      const response = await get(path);
      expect(response.status, path).toBe(404);
    }
    expect(fetchCalls.some((entry) => entry.url.pathname.includes('/tree/'))).toBe(false);
    expect(originCalls()).toHaveLength(0);
  });
});

describe('non-ASCII article URLs from the rendered corpus', () => {
  // The 85 directory URLs with non-ASCII characters of the rendered article
  // sections (all NFC), as a client sends them (percent-encoded) and raw.
  const paths: string[] = JSON.parse(readFileSync(new URL('./fixtures/shard-mirror-non-ascii-article-paths.json', import.meta.url), 'utf8'));

  it('has the 85 URLs', () => {
    expect(paths).toHaveLength(85);
  });

  it('every one answers 200 with the object present, GET, HEAD, encoded and raw, with no origin request', async () => {
    const wanted = new Set<string>();
    for (const path of paths) {
      const unit = router.shardMirrorUnitForPath(path) as string;
      expect(unit, path).toBeTruthy();
      goLive(unit);
      put(unit, `${path.slice(1)}index.html`, `page:${path}`);
      wanted.add(unit);
    }
    for (const path of paths) {
      for (const variant of [encodeURI(path), path]) {
        const response = await get(variant);
        expect(response.status, variant).toBe(200);
        expect(await response.text(), variant).toBe(`page:${path}`);
      }
      expect((await get(encodeURI(path), { method: 'HEAD' })).status, `HEAD ${path}`).toBe(200);
    }
    expect(originCalls()).toHaveLength(0);
  }, 120_000);
});


describe('absence and errors', () => {
  const unit = 'articolifrontaliere-it';
  const hub = '/articoli-frontaliere/';
  const hubKey = 'articoli-frontaliere/index.html';
  beforeEach(() => goLive(unit));

  it('an R2 404 is a real 404: unmarked as an outage, never a 503', async () => {
    const response = await get('/articoli-frontaliere/non-esiste/');
    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe(router.CORPUS_NOT_FOUND_CACHE_CONTROL);
    expect(response.headers.get(router.SHARD_MIRROR_HEADER)).toBe(`${unit}@${REL}`);
    const head = await get('/articoli-frontaliere/non-esiste/', { method: 'HEAD' });
    expect(head.status).toBe(404);
    expect(originCalls()).toHaveLength(0);
  });

  it('renders the localized 404 page of the existing renderer, never the GitHub text', async () => {
    goLive('articolisvizzera-it');
    const article = await (await get('/articoli-svizzera/non-esiste/')).text();
    expect(article).toContain('Pagina non trovata');
    expect(article).not.toMatch(/Site not found|GitHub Pages/);
    const asset = await get('/articoli-frontaliere/x/y.png');
    expect(asset.status).toBe(404);
    expect(await asset.text()).toBe('Not found\n');
  });

  it.each([
    ['absent', () => new Response('nope', { status: 404 })],
    ['off', () => Response.json({ version: 1, unit, status: 'off' })],
  ])('a unit whose pointer is %s has no source: last good copy or 503, never a 404', async (_name, pointer) => {
    pointers[unit] = pointer as () => Response;
    router.resetShardMirrorForTests();
    for (const method of ['GET', 'HEAD']) {
      const response = await get(hub, { method });
      expect(response.status, method).toBe(503);
      expect(response.headers.get('Retry-After'), method).toBe('30');
      expect(response.headers.get('Cache-Control'), method).toBe('no-store');
    }
    stale = new Response('<html>copy</html>', { status: 200 });
    const served = await get(hub);
    expect(served.status).toBe(200);
    expect(served.headers.get('X-Served-Stale')).toBe('shard-mirror-off');
    expect(originCalls()).toHaveLength(0);
  });

  it.each([
    ['403', () => new Response('x', { status: 403 })],
    ['429', () => new Response('x', { status: 429 })],
    ['500', () => new Response('x', { status: 500 })],
    ['503', () => new Response('x', { status: 503 })],
    ['301', () => new Response(null, { status: 301, headers: { Location: 'https://x.example/' } })],
    ['302', () => new Response(null, { status: 302, headers: { Location: '/y' } })],
    ['timeout', () => { throw new DOMException('aborted', 'AbortError'); }],
  ])('%s from R2 is an error, never an absence: a plain 503', async (_name, failure) => {
    objects.set(treePath(unit, hubKey), failure as () => Response);
    const response = await get(hub);
    expect(response.status).toBe(503);
    expect(response.headers.get('Retry-After')).toBe('30');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(originCalls()).toHaveLength(0);
    expect(errorLog.mock.calls.map(([entry]: any[]) => entry.reason).some((reason: string) => reason.startsWith('shard-mirror-'))).toBe(true);
  });

  it('serves the last good copy on an error', async () => {
    objects.set(treePath(unit, hubKey), () => new Response('x', { status: 500 }));
    stale = new Response('<html>copy</html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    const response = await get(hub);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('copy');
    expect(response.headers.get('X-Served-Stale')).toBe('shard-mirror-status-500');
    expect(originCalls()).toHaveLength(0);
  });

  it('a body that fails halfway is stale or 503, with no origin request', async () => {
    const broken = () => {
      const response = new Response('x', { status: 200 });
      Object.defineProperty(response, 'arrayBuffer', { value: async () => { throw new TypeError('gzip ended'); } });
      return response;
    };
    objects.set(treePath(unit, hubKey), broken);
    const failed = await get(hub);
    expect(failed.status).toBe(503);
    stale = new Response('<html>copy</html>', { status: 200 });
    expect((await get(hub)).status).toBe(200);
    expect(originCalls()).toHaveLength(0);
  });

  it('an unreadable pointer with no valid value answers 503, not 404', async () => {
    router.resetShardMirrorForTests();
    pointers[unit] = () => new Response('x', { status: 500 });
    const response = await get(hub);
    expect(response.status).toBe(503);
    expect(response.headers.get('Retry-After')).toBe('30');
    const head = await get(hub, { method: 'HEAD' });
    expect(head.status).toBe(503);
    expect(originCalls()).toHaveLength(0);
  });

  it('does not let a failing marker turn a request into a 404', async () => {
    router.resetShardMirrorForTests();
    markers[unit] = () => new Response('gone', { status: 404 });
    const response = await get(hub);
    expect(response.status).toBe(503);
  });
});

describe('recovery chain on an R2 miss', () => {
  it('keeps an explicit Worker redirect ahead of the mirror', async () => {
    goLive('articolifrontaliere-fr');
    const response = await get('/fr/articles-frontalier/naspi-disoccupazione-frontalieri/');
    expect(response.status).toBe(301);
    expect(originCalls()).toHaveLength(0);
  });

  it('301s a corpus article alias whose target is in R2', async () => {
    goLive('articolifrontaliere-de');
    put('articolifrontaliere-de', 'de/grenzgaenger-artikel/artikel/index.html');
    extraHandler = (url) => (url.href === ARTICLE_REGISTRY_URL
      ? Response.json({ blog: { 'article-id': { it: 'articolo', de: 'artikel' } }, blogReverse: { it: { articolo: 'article-id' } } })
      : undefined);
    const response = await get('/de/grenzgaenger-artikel/articolo/');
    expect(response.status).toBe(301);
    expect(response.headers.get('Location')).toBe('/de/grenzgaenger-artikel/artikel/');
    expect(fetchCalls.some((call) => call.url.href === ARTICLE_REGISTRY_URL)).toBe(true);
    expect(fetchCalls.some((call) => call.url.pathname === treePath('articolifrontaliere-de', 'de/grenzgaenger-artikel/artikel/index.html'))).toBe(true);
    expect(originCalls()).toHaveLength(0);
  });

  it('a 404 registry is "no alias": a real 404, not a 503', async () => {
    goLive('articolifrontaliere-de');
    const response = await get('/de/grenzgaenger-artikel/articolo/');
    expect(response.status).toBe(404);
    expect(fetchCalls.some((call) => call.url.href === ARTICLE_REGISTRY_URL)).toBe(true);
  });
});

describe('no origin-* or github.io request, in any combination', () => {
  const units = router.shardMirrorUnits() as string[];
  const routeOf = (unit: string) => router.SECTION_ROUTES.find((r: any) => `${r.section}-${r.locale}` === unit);
  const paths = (unit: string) => {
    const p = routeOf(unit).prefix;
    return [`${p}/`, p, `${p}.html`, `${p}/a/b/`, `${p}/%C3%A9/`, `${p}/x/1150`, `${p}/unternehmen-globex/`];
  };

  type Pointer = 'absent' | 'off' | 'live' | 'error';
  const setPointer = (unit: string, state: Pointer) => {
    if (state === 'live') goLive(unit);
    else if (state === 'off') pointers[unit] = () => Response.json({ version: 1, unit, status: 'off' });
    else if (state === 'error') pointers[unit] = () => new Response('x', { status: 500 });
    else delete pointers[unit];
  };

  for (const state of ['absent', 'off', 'live', 'error'] as Pointer[]) {
    it(`pointer ${state}: 8 units, GET HEAD POST, only the CDN and the apex are asked`, async () => {
      for (const unit of units) setPointer(unit, state);
      for (const unit of units) {
        for (const path of paths(unit)) {
          for (const method of ['GET', 'HEAD', 'POST']) {
            const response = await get(path, { method });
            expect(await response.text(), `${method} ${path}`).not.toBe(PAGES_BODY);
          }
        }
      }
      const foreign = fetchCalls.map((call) => call.url.hostname)
        .filter((host) => host !== 'cdn.frontaliereticino.ch' && host !== 'frontaliereticino.ch');
      expect(foreign).toEqual([]);
    }, 60_000);
  }

  it('the hit branch never goes through the origin retry helpers, even when the body read fails', async () => {
    goLive('articolifrontaliere-it');
    const broken = new Response('x', { status: 200 });
    Object.defineProperty(broken, 'arrayBuffer', { value: async () => { throw new TypeError('x'); } });
    objects.set(treePath('articolifrontaliere-it', 'articoli-frontaliere/index.html'), () => broken);
    const response = await get('/articoli-frontaliere/');
    expect(response.status).toBe(503);
    expect(originCalls()).toHaveLength(0);
  });
});

describe('cost and latency of the pointer read (pointers absent)', () => {
  const units = router.shardMirrorUnits() as string[];
  const rootOf = (unit: string) => router.SECTION_ROUTES.find((r: any) => `${r.section}-${r.locale}` === unit).prefix as string;

  it('40 requests on the 8 units in one isolate read each pointer once; a new read only after 60 s', async () => {
    expect(units).toHaveLength(8);
    for (let round = 0; round < 5; round += 1) {
      for (const unit of units) await (await get(`${rootOf(unit)}/`)).arrayBuffer();
    }
    expect(pointerCalls()).toHaveLength(8);
    expect(fetchCalls.filter((call) => call.url.pathname.includes('_releases'))).toHaveLength(0);
    expect(originCalls()).toHaveLength(0);
    vi.setSystemTime(new Date(NOW.getTime() + 59_000));
    for (const unit of units) await (await get(`${rootOf(unit)}/`)).arrayBuffer();
    expect(pointerCalls()).toHaveLength(8);
    vi.setSystemTime(new Date(NOW.getTime() + 61_000));
    for (const unit of units) await (await get(`${rootOf(unit)}/`)).arrayBuffer();
    expect(pointerCalls()).toHaveLength(16);
  });

  it('100 requests on one unit are one pointer read, with the 30 s edge cache asked for 404', async () => {
    for (let i = 0; i < 100; i += 1) await (await get(`${rootOf('articolifrontaliere-it')}/`)).arrayBuffer();
    expect(pointerCalls('articolifrontaliere-it')).toHaveLength(1);
    expect(pointerCalls()).toHaveLength(1);
    expect(pointerCalls('articolifrontaliere-it')[0].init.cf.cacheTtlByStatus['404']).toBe(30);
  });

  it('a request that is not on one of the 8 units never reads a pointer', async () => {
    for (const path of ['/', '/cerca-lavoro-ticino/', '/en/find-jobs-ticino/', '/cerca-lavoro-uri/']) {
      await (await get(path)).arrayBuffer().catch(() => {});
    }
    expect(pointerCalls().map((call) => call.url.pathname)).toEqual([]);
  });

  it('a slow pointer (timeout 2 s) delays only its own unit, never another section', async () => {
    let aborted = false;
    extraHandler = (url, init) => {
      if (url.pathname !== `${ROOT}/_pointers/articolifrontaliere-it.json`) return undefined;
      return new Promise<Response>((_resolve, reject) => {
        init.signal.addEventListener('abort', () => { aborted = true; reject(new TypeError('aborted')); });
      });
    };
    const startedAt = Date.now();
    const slow = get(`${rootOf('articolifrontaliere-it')}/`);
    let slowDone = false;
    void slow.then(() => { slowDone = true; });
    // The other sections answer while the slow pointer is still pending.
    for (const other of ['articolisvizzera-it', 'articolifrontaliere-de', 'articolisvizzera-fr']) {
      const response = await get(`${rootOf(other)}/`);
      await response.arrayBuffer();
      expect(response.status, other).not.toBe(0);
    }
    const ticino = await get('/cerca-lavoro-ticino/');
    await ticino.arrayBuffer().catch(() => {});
    expect(slowDone).toBe(false);
    expect(aborted).toBe(false);
    const response = await slow;
    expect(aborted).toBe(true);
    // No last value for the unit: the unreadable pointer is a plain 503.
    expect(response.status).toBe(503);
    expect(Date.now() - startedAt).toBeLessThan(10_000);
    // Only Ticino (not an editorial unit) reached its own origin.
    expect(originCalls().map((call) => call.url.hostname)).toEqual(['origin-ticino-it.frontaliereticino.ch']);
  }, 15_000);
});

describe('pointer exactly as the upload tool writes it', () => {
  // r2_shard_mirror.py activate: `now()` is isoformat(timespec='seconds') in UTC
  // ("+00:00"); `entry()` keeps release, base, objects, bytes, manifestSha256;
  // shrinkAccepted is always written, rolledBack only by rollback.
  const unit = 'articolifrontaliere-it';
  const prev = { release: '20261128T1000-old', base: 'edge/shard-mirror/_releases/articolifrontaliere-it/20261128T1000-old/', objects: 4, bytes: 400, manifestSha256: 'c'.repeat(64) };
  const tool = (extra: Record<string, unknown>) => JSON.stringify({ ...livePointer(unit), shrinkAccepted: false, ...extra });

  it.each([
    ['first release: previous null', {}],
    ['with a previous entry', { previous: prev }],
    ['after a rollback', { previous: prev, rolledBack: true }],
    ['with the optional dataAsOf', { dataAsOf: '2026-11-28T23:40:00+00:00' }],
  ])('is accepted: %s', (_name, extra) => {
    const parsed = router.parseShardMirrorPointer(tool(extra), unit);
    expect(parsed).toMatchObject({ kind: 'live', unit, release: REL, activatedAt: '2026-11-29T12:00:00+00:00' });
  });

  it('is loaded and served end to end', async () => {
    pointers[unit] = () => new Response(tool({ previous: prev, rolledBack: true }), { status: 200 });
    markers[unit] = () => Response.json({ ...marker(unit), acceptedProblems: false, olderAccepted: false, problems: [] });
    put(unit, 'articoli-frontaliere/index.html', '<html>tool</html>');
    const response = await get('/articoli-frontaliere/');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<html>tool</html>');
    expect(originCalls()).toHaveLength(0);
  });
});

describe('identity recoveries on a 200 served from R2', () => {
  // Both recoveries are keyed on paths outside every unit prefix, so no 200 of
  // a unit can reach them, and a catalog that cannot be read never breaks a
  // healthy 200.
  const probes = ['/ricerca/infermiere/', '/aziende/denner-sa/', '/en/aziende/denner-sa/'];
  it('no unit prefix is shaped like a recovery path', () => {
    for (const prefix of (router.shardMirrorUnits() as string[]).map((u) => router.SECTION_ROUTES.find((r: any) => `${r.section}-${r.locale}` === u).prefix)) {
      for (const path of probes) expect(path.startsWith(prefix), `${prefix} ${path}`).toBe(false);
    }
  });

  it.each(['/articoli-frontaliere/', '/en/cross-border-articles/x/'])('a healthy 200 at %s is unchanged by an unreadable catalog, GET and HEAD', async (path) => {
    goLive('articolifrontaliere-it');
    goLive('articolifrontaliere-en');
    put('articolifrontaliere-it', 'articoli-frontaliere/index.html');
    put('articolifrontaliere-en', 'en/cross-border-articles/x/index.html');
    extraHandler = (url) => (url.pathname.endsWith('orphan-query-aliases.json') ? new Response('x', { status: 500 }) : undefined);
    for (const method of ['GET', 'HEAD']) {
      const response = await get(path, { method });
      expect(response.status, `${method} ${path}`).toBe(200);
      expect(response.headers.get('Location')).toBeNull();
    }
    expect(originCalls()).toHaveLength(0);
  });
});

describe('purge and watchdog consumers', () => {
  it('reads the 8 public pointers; a failed read is unreadable', async () => {
    goLive('articolifrontaliere-it');
    pointers['articolisvizzera-fr'] = () => new Response('x', { status: 500 });
    pointers['articolisvizzera-it'] = () => Response.json({ version: 1, unit: 'articolisvizzera-it', status: 'off' });
    const states = await router.readShardMirrorPublicPointers((href: string) => fetch(href));
    expect(states.size).toBe(8);
    expect(states.get('articolifrontaliere-it')).toBe('live');
    expect(states.get('articolisvizzera-fr')).toBe('unreadable');
    expect(states.get('articolisvizzera-it')).toBe('off');
    expect(states.get('articolifrontaliere-en')).toBe('off');
  });

  it('no cache entry is keyed on an origin host for an editorial path; the canton shards keep theirs', () => {
    expect(shardOriginForApexUrl(new URL(`${APEX}/fr/articles-suisse/`))).toBeNull();
    expect(shardOriginForApexUrl(new URL(`${APEX}/articoli-frontaliere/x/`))).toBeNull();
    expect(shardOriginForApexUrl(new URL(`${APEX}/cerca-lavoro-ticino/`))).toBe('origin-ticino-it.frontaliereticino.ch');
    expect(shardOriginForApexUrl(new URL(`${APEX}/cerca-lavoro-uri/x/`))).toBe('origin-uri-it.frontaliereticino.ch');
  });
});
