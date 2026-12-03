/**
 * R2 mirror of the unavailable shard origins (switch on, pointers served by a
 * fake CDN). Contract under test: no origin-* request while the cutoff is active, R2
 * 404 stays a real 404, errors are stale-or-503 without the offline header,
 * the pointer is strict and read once per request, the CDN cannot add headers
 * to the apex, the visitor's cookie never reaches the CDN.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import worker, * as router from '../infra/cloudflare-worker/locale-router.js';
import {
  isPlannedOfflineSection503,
  partitionOverThreshold,
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-expect-error — plain JS script.
} from '../scripts/cf-5xx-issue-sync.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS helper.
import { shardOriginForApexUrl } from '../scripts/lib/cf-worker-routes.mjs';

const APEX = 'https://frontaliereticino.ch';
const DURING = new Date('2026-11-30T12:00:00Z');
const AFTER = new Date('2026-12-07T00:00:00Z');
const REL = '20261129T1200-run1';
const ROOT = '/edge/shard-mirror';
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
const SHA = 'a'.repeat(64);
const SITE_NOT_FOUND = '<html><head><title>Site not found &middot; GitHub Pages</title></head>'
  + "<body><p><strong>There isn't a GitHub Pages site here.</strong></p></body></html>";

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
const pointerCalls = (unit?: string) => fetchCalls.filter((call) => call.url.pathname.startsWith(`${ROOT}/_pointers/${unit ?? ''}`));

function goLive(unit: string, extra: Record<string, unknown> = {}) {
  pointers[unit] = () => Response.json(livePointer(unit, extra));
  markers[unit] = () => Response.json(marker(unit));
}
const put = (unit: string, key: string, body: BodyInit | null = '<html>ok</html>', init: ResponseInit = { status: 200 }) => {
  objects.set(treePath(unit, key), () => new Response(body, init));
};

beforeEach(() => {
  router.setRestoredPagesSectionsForTests([]);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(DURING);
  router.resetSectionTreeLayoutCacheForTests();
  router.__resetCorpusRegistryForTests();
  router.resetShardMirrorForTests();
  router.setShardMirrorEnabledForTests(true);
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
    if (url.hostname.startsWith('origin-') || url.hostname === 'consolatoliechtenstein-art.github.io') {
      return extraHandler?.(url, init) ?? new Response(SITE_NOT_FOUND, { status: 404 });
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
  router.setRestoredPagesSectionsForTests();
  router.setShardMirrorEnabledForTests();
  router.setOfflineSectionOriginCutoffForTests();
  router.resetShardMirrorForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  errorLog.mockRestore();
});

const get = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`${APEX}${path}`, init), {}, ctx);

it('uses Pages for all twelve restored canton routes', async () => {
  router.setRestoredPagesSectionsForTests();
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

it('uses the Consolato Project Pages origin for all eight editorial routes by default', async () => {
  router.setRestoredPagesSectionsForTests();
  const routes = router.SECTION_ROUTES.filter((route: { section: string }) =>
    ['articolifrontaliere', 'articolisvizzera'].includes(route.section));
  expect(routes).toHaveLength(8);
  extraHandler = (url) => url.hostname === 'consolatoliechtenstein-art.github.io'
    ? new Response('<html>Pages editorial</html>')
    : undefined;

  for (const route of routes) {
    fetchCalls.length = 0;
    const path = `${route.prefix}/`;
    const response = await get(path);
    const [call] = fetchCalls.filter(({ url }) => url.hostname === 'consolatoliechtenstein-art.github.io');
    expect(response.status).toBe(200);
    expect(response.headers.get(router.SHARD_MIRROR_HEADER)).toBeNull();
    expect(call?.url.pathname).toBe(`/frontaliere-${route.section}-${route.locale}${path}`);
    expect(fetchCalls.some(({ url }) => url.pathname.startsWith('/edge/shard-mirror/'))).toBe(false);
  }
});

describe('editorial Pages cutover with an R2 fallback', () => {
  const unit = 'articolifrontaliere-it';
  const path = '/articoli-frontaliere/';
  const host = 'consolatoliechtenstein-art.github.io';
  const pagesCalls = () => fetchCalls.filter(({ url }) => url.hostname === host);

  beforeEach(() => {
    router.setRestoredPagesSectionsForTests(['articolifrontaliere']);
    goLive(unit);
    put(unit, 'articoli-frontaliere/index.html', '<html>R2 editorial</html>');
  });

  it('serves Pages without consulting the mirror', async () => {
    extraHandler = (url) => url.hostname === host ? new Response('<html>Pages editorial</html>') : undefined;
    const response = await get(`${path}?ignored=1`, {
      headers: { Authorization: 'Bearer fixture', Cookie: 'private=fixture' },
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Pages editorial');
    const [call] = pagesCalls();
    expect(call.url.pathname).toBe(`/frontaliere-${unit}${path}`);
    expect(call.url.search).toBe('');
    expect(call.init.redirect).toBe('manual');
    expect(call.init.cache).toBe('no-store');
    expect(call.init.cf).toBeUndefined();
    expect(call.init.headers.get('Accept-Encoding')).toBe('identity');
    expect(call.init.headers.has('Authorization')).toBe(false);
    expect(call.init.headers.has('Cookie')).toBe(false);
    expect(pointerCalls(unit)).toHaveLength(0);
  });

  it.each([302, 404, 503])('serves the existing mirror when Pages returns %i', async (status) => {
    extraHandler = (url) => url.hostname === host ? new Response('Pages unavailable', { status }) : undefined;
    const response = await get(path);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('R2 editorial');
    expect(response.headers.get(router.SHARD_MIRROR_HEADER)).toBe(`${unit}@${REL}`);
    const calls = pagesCalls();
    expect(calls).not.toHaveLength(0);
    for (const call of calls) {
      expect(call.init.cache).toBe('no-store');
      expect(call.init.cf).toBeUndefined();
    }
    expect(pointerCalls(unit)).toHaveLength(1);
  });

  it('also bypasses the cache on the retry after an unreadable Pages body', async () => {
    let attempts = 0;
    extraHandler = (url) => {
      if (url.hostname !== host) return undefined;
      if (++attempts === 1) {
        return new Response(new ReadableStream({
          start(controller) { controller.error(new Error('truncated Pages body')); },
        }));
      }
      return new Response('<html>Recovered Pages body</html>');
    };

    const response = await get(path);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Recovered Pages body');
    const calls = pagesCalls();
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.init.cache).toBe('no-store');
      expect(call.init.cf).toBeUndefined();
      expect(call.init.redirect).toBe('manual');
    }
    expect(pointerCalls(unit)).toHaveLength(0);
  });
});

describe('parseShardMirrorPointer (strict schema)', () => {
  const parse = (value: unknown, unit = 'uri-it') => router.parseShardMirrorPointer(
    typeof value === 'string' ? value : JSON.stringify(value), unit,
  );
  const valid = livePointer('uri-it');

  it('accepts a live pointer and recomputes the base itself', () => {
    const result = parse({ ...valid, shrinkAccepted: false, rolledBack: true, dataAsOf: '2026-11-28T23:40:00Z' });
    expect(result).toMatchObject({ kind: 'live', unit: 'uri-it', release: REL, base: valid.base, dataAsOf: '2026-11-28T23:40:00Z' });
    expect(parse(valid).dataAsOf).toBeNull();
  });

  it('accepts a previous release and the tool timestamp with an offset', () => {
    const previous = { release: '20261128T1000-old', base: 'edge/shard-mirror/_releases/uri-it/20261128T1000-old/' };
    expect(parse({ ...valid, previous }).kind).toBe('live');
  });

  it('trusts nothing but the status of an off pointer', () => {
    expect(parse({ version: 1, unit: 'uri-it', status: 'off', release: '../..', objects: -3 })).toEqual({ kind: 'off' });
  });

  it.each([
    ['version 2', { version: 2 }],
    ['version as text', { version: '1' }],
    ['another unit', { unit: 'uri-en' }],
    ['unknown status', { status: 'paused' }],
    ['base not derived', { base: 'edge/shard-mirror/_releases/uri-it/other/' }],
    ['base from another unit', { base: `edge/shard-mirror/_releases/vaud-it/${REL}/` }],
    ['release with dot dot', { release: '20261129T1200-a..b', base: 'edge/shard-mirror/_releases/uri-it/20261129T1200-a..b/' }],
    ['release without timestamp', { release: 'run1', base: 'edge/shard-mirror/_releases/uri-it/run1/' }],
    ['zero objects', { objects: 0 }],
    ['fractional objects', { objects: 1.5 }],
    ['zero bytes', { bytes: 0 }],
    ['short sha', { manifestSha256: 'abc' }],
    ['upper case sha', { manifestSha256: 'A'.repeat(64) }],
    ['bad activatedAt', { activatedAt: 'yesterday' }],
    ['activatedAt a week ahead', { activatedAt: '2026-12-07T12:00:00Z' }],
    ['previous as text', { previous: 'x' }],
    ['previous without base', { previous: { release: REL } }],
    ['previous with a foreign base', { previous: { release: REL, base: 'edge/shard-mirror/_releases/vaud-it/x/' } }],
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
  const unit = 'uri-it';
  const load = (now: number) => router.loadShardMirrorPointer(unit, now);

  it('reads a live pointer once a minute and verifies the completion marker', async () => {
    goLive(unit);
    expect((await load(1000)).kind).toBe('live');
    expect((await load(1000 + 59_000)).kind).toBe('live');
    expect(pointerCalls(unit)).toHaveLength(1);
    expect(fetchCalls.filter((call) => call.url.pathname.endsWith('_COMPLETE.json'))).toHaveLength(1);
    await load(1000 + 61_000);
    expect(pointerCalls(unit)).toHaveLength(2);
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
    ['marker of another unit', () => Response.json({ unit: 'uri-en', release: REL, manifestSha256: SHA })],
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
    goLive('uri-it');
    put('uri-it', 'cerca-lavoro-uri/index.html', '<!doctype html><title>Uri</title>', {
      status: 200, headers: { ETag: '"abc"', 'Content-Length': '33', 'X-Robots-Tag': 'noindex, nofollow',
        Link: '<https://x>; rel="canonical"', 'Set-Cookie': 'a=b', 'Cache-Control': 'private', 'CF-Cache-Status': 'HIT',
        'Content-Type': 'application/octet-stream' },
    });
  });

  it('answers 200 from the release tree and never asks an origin', async () => {
    const response = await get('/cerca-lavoro-uri/');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<title>Uri</title>');
    expect(response.headers.get(router.SHARD_MIRROR_HEADER)).toBe(`uri-it@${REL}`);
    expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=600, s-maxage=600');
    expect(originCalls()).toHaveLength(0);
  });

  it('copies only allow-listed headers: no X-Robots-Tag, Link, cookie or CDN cache header reaches the apex', async () => {
    const response = await get('/cerca-lavoro-uri/');
    expect(response.headers.get('x-robots-tag')).toBeNull();
    expect(response.headers.get('link')).toBeNull();
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('cf-cache-status')).toBeNull();
    expect(response.headers.get('etag')).toBe('"abc"');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('does not forward the visitor cookie, authorization or any other header to the CDN', async () => {
    await get('/cerca-lavoro-uri/', {
      headers: { Cookie: 'session=secret', Authorization: 'Bearer x', 'X-Custom': '1', Referer: 'https://a.example/', 'If-None-Match': '"zzz"' },
    });
    const call = fetchCalls.find((entry) => entry.url.pathname === treePath('uri-it', 'cerca-lavoro-uri/index.html'))!;
    const names = [...new Headers(call.init.headers).keys()].sort();
    expect(names).toEqual(['accept-encoding', 'if-none-match']);
    expect(call.init.redirect).toBe('manual');
    expect(new Headers(call.init.headers).get('accept-encoding')).toBe('identity');
  });

  it('answers HEAD without a body, with Content-Length', async () => {
    const response = await get('/cerca-lavoro-uri/', { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
    expect(response.headers.get('Content-Length')).toBe('33');
    expect(originCalls()).toHaveLength(0);
  });

  it('passes a 304 on to the visitor', async () => {
    objects.set(treePath('uri-it', 'cerca-lavoro-uri/index.html'), () => new Response(null, { status: 304, headers: { ETag: '"abc"' } }));
    const response = await get('/cerca-lavoro-uri/', { headers: { 'If-None-Match': '"abc"' } });
    expect(response.status).toBe(304);
    expect(response.headers.get('ETag')).toBe('"abc"');
    expect(await response.text()).toBe('');
  });

  it('forwards Range for a PDF and drops it for a document', async () => {
    put('uri-it', 'cerca-lavoro-uri/guida.pdf', 'PDFBYTES', { status: 206, headers: { 'Content-Range': 'bytes 0-3/8', 'Accept-Ranges': 'bytes' } });
    const pdf = await get('/cerca-lavoro-uri/guida.pdf', { headers: { Range: 'bytes=0-3' } });
    expect(pdf.status).toBe(206);
    expect(pdf.headers.get('Content-Range')).toBe('bytes 0-3/8');
    expect(pdf.headers.get('Content-Type')).toBe('application/pdf');
    await get('/cerca-lavoro-uri/', { headers: { Range: 'bytes=0-3' } });
    const pdfCall = fetchCalls.find((entry) => entry.url.pathname.endsWith('guida.pdf'))!;
    const pageCall = fetchCalls.find((entry) => entry.url.pathname.endsWith('cerca-lavoro-uri/index.html'))!;
    expect(new Headers(pdfCall.init.headers).get('range')).toBe('bytes=0-3');
    expect(new Headers(pageCall.init.headers).get('range')).toBeNull();
  });

  it('chooses Content-Type from the extension, not from the CDN', async () => {
    put('uri-it', 'cerca-lavoro-uri/sitemap.xml', '<x/>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    put('uri-it', 'cerca-lavoro-uri/blob.bin', 'x');
    expect((await get('/cerca-lavoro-uri/sitemap.xml')).headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
    expect((await get('/cerca-lavoro-uri/blob.bin')).headers.get('Content-Type')).toBe('application/octet-stream');
    expect((await get('/cerca-lavoro-uri/blob.bin')).headers.get('Cache-Control')).toBe('public, max-age=21600, s-maxage=21600');
  });

  it('serves x.html on /x, and 301s a directory without the slash', async () => {
    put('uri-it', 'cerca-lavoro-uri/pagina.html', 'flat');
    put('uri-it', 'cerca-lavoro-uri/cartella/index.html', 'dir');
    expect(await (await get('/cerca-lavoro-uri/pagina')).text()).toBe('flat');
    const redirect = await get('/cerca-lavoro-uri/cartella?x=1');
    expect(redirect.status).toBe(301);
    expect(redirect.headers.get('Location')).toBe(`${APEX}/cerca-lavoro-uri/cartella/?x=1`);
    expect(originCalls()).toHaveLength(0);
    const bare = await get('/cerca-lavoro-uri');
    expect(bare.status).toBe(301);
    expect(bare.headers.get('Location')).toBe(`${APEX}/cerca-lavoro-uri/`);
  });

  it('does not use the mirror for another method', async () => {
    const response = await get('/cerca-lavoro-uri/', { method: 'POST' });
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
    for (const path of ['/cerca-lavoro-uri/a%2Fb/', '/cerca-lavoro-uri/a%5Cb/', '/cerca-lavoro-uri/%2e%2e/vaud/',
      '/cerca-lavoro-uri/_tree/ab/x/', '/cerca-lavoro-uri//x/', '/cerca-lavoro-uri/a%00b/']) {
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
  beforeEach(() => goLive('uri-it'));

  it('an R2 404 is a real 404 before and after the 503 deadline: unmarked, no offline header, never a 503', async () => {
    for (const when of [DURING, AFTER]) {
      vi.setSystemTime(when);
      const response = await get('/cerca-lavoro-uri/non-esiste/');
      expect(response.status, when.toISOString()).toBe(404);
      expect(response.headers.get(router.OFFLINE_SECTION_HEADER)).toBeNull();
      expect(response.headers.get('Cache-Control')).toBe('public, max-age=300, s-maxage=7200');
      expect(response.headers.get(router.SHARD_MIRROR_HEADER)).toBe(`uri-it@${REL}`);
    }
    const head = await get('/cerca-lavoro-uri/non-esiste/', { method: 'HEAD' });
    expect(head.status).toBe(404);
    expect(originCalls()).toHaveLength(0);
  });

  it('without a readable job-canon marker the same 404 is uncacheable (no-store), never a 503', async () => {
    // Production: event job_canon_marker_unavailable; the 404 itself stays a 404.
    buildIdAvailable = false;
    const response = await get('/cerca-lavoro-uri/non-esiste/');
    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get(router.OFFLINE_SECTION_HEADER)).toBeNull();
    expect(originCalls()).toHaveLength(0);
  });

  it('renders the localized 404 page of the existing renderer for IT too, never the GitHub text', async () => {
    // IT job path: the renderer's job title; IT article path: its generic title.
    const job = await (await get('/cerca-lavoro-uri/non-esiste/')).text();
    expect(job).toContain('Offerta non trovata');
    goLive('articolisvizzera-it');
    const article = await (await get('/articoli-svizzera/non-esiste/')).text();
    expect(article).toContain('Pagina non trovata');
    for (const html of [job, article]) expect(html).not.toMatch(/Site not found|GitHub Pages/);
    goLive('uri-fr');
    const fr = await get('/fr/trouver-emploi-uri/inconnue/');
    expect(fr.status).toBe(404);
    expect(await fr.text()).toContain('Offre introuvable');
    const asset = await get('/cerca-lavoro-uri/x/y.png');
    expect(asset.status).toBe(404);
    expect(await asset.text()).toBe('Not found\n');
  });

  it('a unit that is not live stays the planned 503 with the offline header, and no origin is asked', async () => {
    const response = await get('/fr/trouver-emploi-uri/inconnue/');
    expect(response.status).toBe(503);
    expect(response.headers.get(router.OFFLINE_SECTION_HEADER)).toBe('1');
    expect(await response.text()).toContain('Section temporairement indisponible');
    expect(originCalls()).toHaveLength(0);
  });

  it('with the switch on and the pointer off, the cutoff 404 also drops the GitHub text after the deadline', async () => {
    delete pointers['uri-it'];
    router.resetShardMirrorForTests();
    vi.setSystemTime(AFTER);
    const response = await get('/cerca-lavoro-uri/non-esiste/');
    expect(response.status).toBe(404);
    expect(await response.text()).not.toMatch(/Site not found/);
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
  ])('%s from R2 is an error, never an absence: 503 without the offline header', async (_name, failure) => {
    objects.set(treePath('uri-it', 'cerca-lavoro-uri/index.html'), failure as () => Response);
    for (const when of [DURING, AFTER]) {
      vi.setSystemTime(when);
      const response = await get('/cerca-lavoro-uri/');
      expect(response.status).toBe(503);
      expect(response.headers.get('Retry-After')).toBe('30');
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.get(router.OFFLINE_SECTION_HEADER)).toBeNull();
    }
    expect(originCalls()).toHaveLength(0);
    expect(errorLog.mock.calls.map(([entry]: any[]) => entry.reason).some((reason: string) => reason.startsWith('shard-mirror-'))).toBe(true);
  });

  it('serves the last good copy on an error, then marks nothing', async () => {
    objects.set(treePath('uri-it', 'cerca-lavoro-uri/index.html'), () => new Response('x', { status: 500 }));
    stale = new Response('<html>copy</html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    const response = await get('/cerca-lavoro-uri/');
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
    objects.set(treePath('uri-it', 'cerca-lavoro-uri/index.html'), broken);
    const failed = await get('/cerca-lavoro-uri/');
    expect(failed.status).toBe(503);
    expect(failed.headers.get(router.OFFLINE_SECTION_HEADER)).toBeNull();
    stale = new Response('<html>copy</html>', { status: 200 });
    expect((await get('/cerca-lavoro-uri/')).status).toBe(200);
    expect(originCalls()).toHaveLength(0);
  });

  it('an unreadable pointer with no valid value answers 503, not 404, not marked, no offline header', async () => {
    router.resetShardMirrorForTests();
    pointers['uri-it'] = () => new Response('x', { status: 500 });
    for (const when of [DURING, AFTER]) {
      vi.setSystemTime(when);
      router.resetShardMirrorForTests();
      const response = await get('/cerca-lavoro-uri/');
      expect(response.status).toBe(503);
      expect(response.headers.get(router.OFFLINE_SECTION_HEADER)).toBeNull();
      expect(response.headers.get('Retry-After')).toBe('30');
    }
    const head = await get('/cerca-lavoro-uri/', { method: 'HEAD' });
    expect(head.status).toBe(503);
    expect(originCalls()).toHaveLength(0);
  });

  it('does not let a failing marker turn a request into a 404', async () => {
    router.resetShardMirrorForTests();
    markers['uri-it'] = () => new Response('gone', { status: 404 });
    const response = await get('/cerca-lavoro-uri/');
    expect(response.status).toBe(503);
  });
});

describe('recovery chain on an R2 miss', () => {
  const jobCanon = (map: Record<string, unknown>) => {
    extraHandler = (url) => {
      if (url.pathname === '/cdn-build-id.txt') return new Response('1001', { status: 200 });
      if (url.pathname.includes('/job-canon/')) return Response.json(map);
      return undefined;
    };
  };

  it('keeps an explicit Worker redirect ahead of the mirror', async () => {
    goLive('articolifrontaliere-fr');
    const response = await get('/fr/articles-frontalier/naspi-disoccupazione-frontalieri/');
    expect(response.status).toBe(301);
    expect(originCalls()).toHaveLength(0);
  });

  it.each([false, true])('301s a corpus article alias when its target exists in R2 (Pages restored: %s)', async (pagesRestored) => {
    if (pagesRestored) router.setRestoredPagesSectionsForTests(['articolifrontaliere']);
    goLive('articolifrontaliere-de');
    put('articolifrontaliere-de', 'de/grenzgaenger-artikel/artikel/index.html');
    extraHandler = (url) => (url.pathname === '/frontaliere-articles/slugs.json'
      ? Response.json({ blog: { 'article-id': { it: 'articolo', de: 'artikel' } }, blogReverse: { it: { articolo: 'article-id' } } })
      : undefined);
    const response = await get('/de/grenzgaenger-artikel/articolo/');
    expect(response.status).toBe(301);
    expect(response.headers.get('Location')).toBe('/de/grenzgaenger-artikel/artikel/');
    expect(fetchCalls.some((call) => call.url.pathname === '/frontaliere-articles/slugs.json')).toBe(true);
    expect(fetchCalls.some((call) => call.url.hostname === 'consolatoliechtenstein-art.github.io' && call.url.pathname !== '/frontaliere-articles/slugs.json')).toBe(pagesRestored);
    expect(fetchCalls.some((call) => call.url.hostname === 'nanakokyobashi-rgb.github.io')).toBe(false);
    expect(originCalls()).toHaveLength(0);
  });

  it('a 404 registry is "no alias": a real 404, not a 503', async () => {
    goLive('articolifrontaliere-de');
    const response = await get('/de/grenzgaenger-artikel/articolo/');
    expect(response.status).toBe(404);
    expect(fetchCalls.some((call) => call.url.pathname === '/frontaliere-articles/slugs.json')).toBe(true);
    expect(fetchCalls.some((call) => call.url.hostname.includes('github.io') && call.url.pathname !== '/frontaliere-articles/slugs.json')).toBe(false);
  });

  it('does not read the registry for an article unit that is not live, or with the switch off', async () => {
    const off = await get('/de/grenzgaenger-artikel/articolo/');
    expect(off.status).toBe(503);
    expect(fetchCalls.some((call) => call.url.pathname.endsWith('/slugs.json'))).toBe(false);
    router.setShardMirrorEnabledForTests(false);
    goLive('articolifrontaliere-de');
    fetchCalls.length = 0;
    expect((await get('/de/grenzgaenger-artikel/articolo/')).status).toBe(503);
    expect(fetchCalls.some((call) => call.url.pathname.includes('/edge/shard-mirror/'))).toBe(false);
    expect(fetchCalls.some((call) => call.url.pathname.endsWith('/slugs.json'))).toBe(false);
  });

  it('a unit that is off still behaves like the cutoff (503 before, plain 404 after the deadline)', async () => {
    expect((await get('/cerca-lavoro-vaud/')).status).toBe(503);
    vi.setSystemTime(AFTER);
    router.resetShardMirrorForTests();
    expect((await get('/cerca-lavoro-vaud/')).status).toBe(404);
    expect(originCalls()).toHaveLength(0);
  });

  describe('every probe of a live unit, with the pointer read once', () => {
    beforeEach(() => {
      goLive('vallese-de');
    });

    const expectQuiet = () => {
      expect(originCalls()).toHaveLength(0);
      expect(pointerCalls('vallese-de')).toHaveLength(1);
    };

    it('canton-drift destination probe is answered from R2', async () => {
      jobCanon({ 'known-job': { de: '/de/jobs-im-wallis' } });
      put('vallese-de', 'de/jobs-im-wallis/known-job/index.html');
      const response = await get('/de/jobs-im-wallis/known-job/1150');
      expect(response.status).toBe(301);
      expect(response.headers.get('Location')).toBe('/de/jobs-im-wallis/known-job/');
      expectQuiet();
    });

    it('a canton-drift destination missing in R2 is a 404, not a 301 and not a 503', async () => {
      jobCanon({ 'known-job': { de: '/de/jobs-im-wallis' } });
      const response = await get('/de/jobs-im-wallis/known-job/1150');
      expect(response.status).toBe(404);
      expectQuiet();
    });

    it('a pruned company hub goes to the section root only if the root exists in R2', async () => {
      jobCanon({});
      const missing = await get('/de/jobs-im-wallis/unternehmen-globex-pruned/');
      expect(missing.status).toBe(404);
      put('vallese-de', 'de/jobs-im-wallis/index.html');
      const redirect = await get('/de/jobs-im-wallis/unternehmen-globex-pruned/');
      expect(redirect.status).toBe(301);
      expect(redirect.headers.get('Location')).toBe('/de/jobs-im-wallis/');
      expect(originCalls()).toHaveLength(0);
    });

    it('a known expired job goes to the section root only if the root exists in R2', async () => {
      jobCanon({ 'gone-job': { de: '/de/jobs-im-wallis' } });
      put('vallese-de', 'de/jobs-im-wallis/index.html');
      const response = await get('/de/jobs-im-wallis/gone-job/');
      expect(response.status).toBe(301);
      expect(response.headers.get('Location')).toBe('/de/jobs-im-wallis/');
      expectQuiet();
    });

    it('a probe in a pointer error state is unavailable, never an absence', async () => {
      router.resetShardMirrorForTests();
      goLive('vaud-de');
      pointers['vallese-de'] = () => new Response('x', { status: 500 });
      router.resetShardMirrorForTests();
      jobCanon({ 'known-job': { de: '/de/jobs-im-wallis' } });
      const response = await get('/de/jobs-im-wallis/known-job/1150');
      expect(response.status).toBe(503);
      expect(response.headers.get(router.OFFLINE_SECTION_HEADER)).toBeNull();
      expect(originCalls()).toHaveLength(0);
    });

    it('a cross-unit probe reads the other pointer once and stays off the origins', async () => {
      goLive('vaud-de');
      jobCanon({ 'known-job': { de: '/de/jobs-in-der-waadt' } });
      put('vaud-de', 'de/jobs-in-der-waadt/known-job/index.html');
      const response = await get('/de/jobs-im-wallis/known-job/1150');
      expect(response.status).toBe(301);
      expect(response.headers.get('Location')).toBe('/de/jobs-in-der-waadt/known-job/');
      expect(originCalls()).toHaveLength(0);
      expect(pointerCalls('vaud-de')).toHaveLength(1);
      expect(pointerCalls('vallese-de')).toHaveLength(1);
    });
  });
});

describe('no origin-* request, in any combination', () => {
  const units = router.SECTION_ROUTES
    .filter((route: { section: string }) => Object.hasOwn(router.OFFLINE_SECTION_PREFIXES, route.section))
    .map((route: { section: string; locale: string }) => `${route.section}-${route.locale}`) as string[];
  const paths = (unit: string) => {
    const route = router.SECTION_ROUTES.find((r: any) => `${r.section}-${r.locale}` === unit);
    const p = route.prefix;
    return [`${p}/`, p, `${p}.html`, `${p}/a/b/`, `${p}/%C3%A9/`, `${p}/x/1150`, `${p}/unternehmen-globex/`];
  };

  type Pointer = 'absent' | 'off' | 'live' | 'error';
  const setPointer = (unit: string, state: Pointer) => {
    if (state === 'live') goLive(unit);
    else if (state === 'off') pointers[unit] = () => Response.json({ version: 1, unit, status: 'off' });
    else if (state === 'error') pointers[unit] = () => new Response('x', { status: 500 });
    else delete pointers[unit];
  };

  for (const switchOn of [true, false]) {
    for (const state of ['absent', 'off', 'live', 'error'] as Pointer[]) {
      it(`switch ${switchOn ? 'on' : 'off'}, pointer ${state}, cutoff on: 20 units, GET HEAD POST, before and after the deadline`, async () => {
        router.setShardMirrorEnabledForTests(switchOn);
        for (const unit of units) setPointer(unit, state);
        const mapped = { 'known-job': { it: '/cerca-lavoro-uri', en: '/en/find-jobs-uri', de: '/de/jobs-im-wallis', fr: '/fr/trouver-emploi-vaud' } };
        extraHandler = (url) => {
          if (url.pathname === '/cdn-build-id.txt') return new Response('1001', { status: 200 });
          if (url.pathname.includes('/job-canon/')) return Response.json(mapped);
          return undefined;
        };
        for (const when of [DURING, AFTER]) {
          vi.setSystemTime(when);
          for (const unit of units) {
            for (const path of paths(unit)) {
              for (const method of ['GET', 'HEAD', 'POST']) {
                const response = await get(path, { method });
                await response.arrayBuffer().catch(() => {});
              }
            }
          }
        }
        expect(originCalls().map((call) => call.url.href)).toEqual([]);
        if (!switchOn) expect(fetchCalls.some((call) => call.url.pathname.startsWith(ROOT))).toBe(false);
      }, 60_000);
    }
  }

  for (const state of ['live', 'off', 'absent'] as Pointer[]) {
    it(`cutoff off with pointer ${state}: only editorial live units try Pages first`, async () => {
      router.setOfflineSectionOriginCutoffForTests(false);
      for (const unit of units) setPointer(unit, state);
      extraHandler = (url) => {
        if (url.pathname === '/cdn-build-id.txt') return new Response('1001', { status: 200 });
        if (url.pathname.includes('/job-canon/')) {
          return Response.json({ 'known-job': { de: '/de/jobs-im-wallis' }, 'gone-job': { de: '/de/jobs-im-wallis' } });
        }
        return undefined;
      };
      for (const unit of units) {
        for (const path of [...paths(unit), '/de/jobs-im-wallis/known-job/1150', '/de/jobs-im-wallis/gone-job/']) {
          for (const method of ['GET', 'HEAD', 'POST']) await (await get(path, { method })).arrayBuffer().catch(() => {});
        }
      }
      if (state === 'live') {
        const origins = new Set(originCalls().map(({ url }) => url.hostname));
        const editorialOrigins = units.filter((unit) => unit.startsWith('articoli'))
          .map((unit) => `origin-${unit}.frontaliereticino.ch`);
        expect(origins).toEqual(new Set(editorialOrigins));
      }
    }, 60_000);
  }

  it('the hit branch never goes through the origin retry helpers, even when the body read fails', async () => {
    goLive('uri-it');
    const broken = new Response('x', { status: 200 });
    Object.defineProperty(broken, 'arrayBuffer', { value: async () => { throw new TypeError('x'); } });
    objects.set(treePath('uri-it', 'cerca-lavoro-uri/index.html'), () => broken);
    router.setOfflineSectionOriginCutoffForTests(false);
    const response = await get('/cerca-lavoro-uri/');
    expect(response.status).toBe(503);
    expect(originCalls()).toHaveLength(0);
  });
});

describe('cost and latency of the pointer read (mirror on, pointers absent)', () => {
  const units = router.SECTION_ROUTES
    .filter((route: { section: string }) => Object.hasOwn(router.OFFLINE_SECTION_PREFIXES, route.section))
    .map((route: { section: string; locale: string }) => `${route.section}-${route.locale}`) as string[];
  const rootOf = (unit: string) => router.SECTION_ROUTES.find((r: any) => `${r.section}-${r.locale}` === unit).prefix as string;

  it('100 requests on the 20 units in one isolate read each pointer once; a new read only after 60 s', async () => {
    expect(units).toHaveLength(20);
    for (let round = 0; round < 5; round += 1) {
      for (const unit of units) await (await get(`${rootOf(unit)}/`)).arrayBuffer();
    }
    expect(pointerCalls()).toHaveLength(20);
    expect(fetchCalls.filter((call) => call.url.pathname.includes('_releases'))).toHaveLength(0);
    expect(originCalls()).toHaveLength(0);
    vi.setSystemTime(new Date(DURING.getTime() + 59_000));
    for (const unit of units) await (await get(`${rootOf(unit)}/`)).arrayBuffer();
    expect(pointerCalls()).toHaveLength(20);
    vi.setSystemTime(new Date(DURING.getTime() + 61_000));
    for (const unit of units) await (await get(`${rootOf(unit)}/`)).arrayBuffer();
    expect(pointerCalls()).toHaveLength(40);
  });

  it('100 requests on one unit are one pointer read, with the 30 s edge cache asked for 404', async () => {
    for (let i = 0; i < 100; i += 1) await (await get(`${rootOf('uri-it')}/`)).arrayBuffer();
    expect(pointerCalls('uri-it')).toHaveLength(1);
    expect(pointerCalls()).toHaveLength(1);
    expect(pointerCalls('uri-it')[0].init.cf.cacheTtlByStatus['404']).toBe(30);
  });

  it('a request that is not on one of the 20 units never reads a pointer', async () => {
    for (const path of ['/', '/cerca-lavoro-ticino/', '/en/find-jobs-ticino/']) {
      await (await get(path)).arrayBuffer().catch(() => {});
    }
    expect(pointerCalls().map((call) => call.url.pathname)).toEqual([]);
  });

  it('a slow pointer (timeout 2 s) delays only its own unit, never another section', async () => {
    let aborted = false;
    extraHandler = (url, init) => {
      if (url.pathname !== `${ROOT}/_pointers/uri-it.json`) return undefined;
      return new Promise<Response>((_resolve, reject) => {
        init.signal.addEventListener('abort', () => { aborted = true; reject(new TypeError('aborted')); });
      });
    };
    const startedAt = Date.now();
    const slow = get(`${rootOf('uri-it')}/`);
    let slowDone = false;
    void slow.then(() => { slowDone = true; });
    // The other sections answer while the slow pointer is still pending.
    for (const other of ['vaud-it', 'vallese-de', 'articolisvizzera-fr']) {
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
    // No last value for the unit: the unreadable pointer is a 503 without the offline header.
    expect(response.status).toBe(503);
    expect(response.headers.get(router.OFFLINE_SECTION_HEADER)).toBeNull();
    expect(Date.now() - startedAt).toBeLessThan(10_000);
    // Only Ticino (not one of the 20 units) reached its own origin.
    expect(originCalls().map((call) => call.url.hostname)).toEqual(['origin-ticino-it.frontaliereticino.ch']);
  }, 15_000);
});

describe('switch off parity pieces', () => {
  it('is on in the shipped code; at false (the seam) it sends nothing to /edge/shard-mirror/', async () => {
    router.setShardMirrorEnabledForTests();
    expect(router.SHARD_MIRROR_ENABLED).toBe(true);
    expect(router.isShardMirrorEnabled()).toBe(true);
    router.setShardMirrorEnabledForTests(false);
    goLive('uri-it');
    put('uri-it', 'cerca-lavoro-uri/index.html');
    const response = await get('/cerca-lavoro-uri/');
    expect(response.status).toBe(503);
    expect(response.headers.get(router.OFFLINE_SECTION_HEADER)).toBe('1');
    expect(fetchCalls.some((call) => call.url.pathname.startsWith(ROOT))).toBe(false);
  });

  it('keeps the unmarked 404 apart from the bridge: bridgeOfflineSection leaves a mirror 404 alone', () => {
    const url = new URL(`${APEX}/cerca-lavoro-uri/x/`);
    const mirror404 = new Response('Not found\n', { status: 404 });
    expect(router.bridgeOfflineSection(new Request(url), url, mirror404)).toBe(mirror404);
  });
});

describe('pointer exactly as the upload tool writes it', () => {
  // r2_shard_mirror.py activate: `now()` is isoformat(timespec='seconds') in UTC
  // ("+00:00"); `entry()` keeps release, base, objects, bytes, manifestSha256;
  // shrinkAccepted is always written, rolledBack only by rollback.
  const unit = 'uri-it';
  const prev = { release: '20261128T1000-old', base: 'edge/shard-mirror/_releases/uri-it/20261128T1000-old/', objects: 4, bytes: 400, manifestSha256: 'c'.repeat(64) };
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
    put(unit, 'cerca-lavoro-uri/index.html', '<html>tool</html>');
    const response = await get('/cerca-lavoro-uri/');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<html>tool</html>');
    expect(originCalls()).toHaveLength(0);
  });
});

describe('identity recoveries on a 200 served from R2', () => {
  // Both recoveries are keyed on paths outside every unit prefix, so no 200 of
  // a unit can reach them: the same request answers the same with the origin
  // alive (cutoff and mirror off) and with the mirror live, and a catalog that
  // cannot be read never breaks a healthy 200.
  const probes = ['/ricerca/infermiere/', '/aziende/denner-sa/', '/en/aziende/denner-sa/'];
  it('no unit prefix is shaped like a recovery path', () => {
    for (const prefix of (router.shardMirrorUnits() as string[]).map((u) => router.SECTION_ROUTES.find((r: any) => `${r.section}-${r.locale}` === u).prefix)) {
      for (const path of probes) expect(path.startsWith(prefix), `${prefix} ${path}`).toBe(false);
    }
  });

  it.each(['/cerca-lavoro-uri/', '/en/find-jobs-uri/x/'])('a healthy 200 at %s is unchanged by an unreadable catalog, GET and HEAD', async (path) => {
    goLive('uri-it');
    goLive('uri-en');
    put('uri-it', 'cerca-lavoro-uri/index.html');
    put('uri-en', 'en/find-jobs-uri/x/index.html');
    extraHandler = (url) => (url.pathname.endsWith('orphan-query-aliases.json') ? new Response('x', { status: 500 }) : undefined);
    for (const method of ['GET', 'HEAD']) {
      const response = await get(path, { method });
      expect(response.status, `${method} ${path}`).toBe(200);
      expect(response.headers.get('Location')).toBeNull();
    }
    expect(originCalls()).toHaveLength(0);
  });

  it('the origin-alive and mirror-live answers for the same path agree (status, Location)', async () => {
    const answer = async (path: string) => {
      const response = await get(path);
      return [response.status, response.headers.get('Location')];
    };
    router.setShardMirrorEnabledForTests(false);
    router.setOfflineSectionOriginCutoffForTests(false);
    const alive = await Promise.all(probes.map(answer));
    router.setOfflineSectionOriginCutoffForTests(true);
    router.setShardMirrorEnabledForTests(true);
    goLive('uri-it');
    const mirrored = await Promise.all(probes.map(answer));
    expect(mirrored).toEqual(alive);
  });
});

describe('watchdog and purge consumers', () => {
  it('mirror on with every pointer absent: the status-0 503 stays planned, as before the switch', async () => {
    router.setShardMirrorEnabledForTests(true);
    const states = await router.readShardMirrorPublicPointers((href: string) => fetch(href));
    expect([...states.values()].every((state: string) => state === 'off')).toBe(true);
    expect(isPlannedOfflineSection503({ url: `${APEX}/cerca-lavoro-uri/`, status: 503, originResponseStatus: 0 }, DURING.getTime(), states)).toBe(true);
    const total = { url: 'frontaliereticino.ch/cerca-lavoro-uri/', status: 503, count: 40 };
    const hourly = [{ ...total, count: 20, originResponseStatus: 0 }];
    expect(partitionOverThreshold([total], hourly, true, DURING.getTime(), states).plannedOffline).toEqual([total]);
  });

  const row = (extra: Record<string, unknown> = {}) => ({
    url: `${APEX}/cerca-lavoro-uri/`, status: 503, originResponseStatus: 0, ...extra,
  });
  const now = DURING.getTime();

  it('mirror off: a status-0 503 is planned, exactly as before', () => {
    router.setShardMirrorEnabledForTests(false);
    expect(isPlannedOfflineSection503(row(), now)).toBe(true);
  });

  it('mirror on: planned only for a unit whose public pointer was read as off', () => {
    router.setShardMirrorEnabledForTests(true);
    const states = (unit: string, state: string) => new Map([[unit, state]]);
    expect(isPlannedOfflineSection503(row(), now, states('uri-it', 'off'))).toBe(true);
    expect(isPlannedOfflineSection503(row(), now, states('uri-it', 'live'))).toBe(false);
    expect(isPlannedOfflineSection503(row(), now, states('uri-it', 'unreadable'))).toBe(false);
    expect(isPlannedOfflineSection503(row(), now, states('vaud-it', 'off'))).toBe(false);
    expect(isPlannedOfflineSection503(row(), now, new Map())).toBe(false);
    expect(isPlannedOfflineSection503(row(), now)).toBe(false);
    expect(isPlannedOfflineSection503(row(), now, null)).toBe(false);
    // The 404 evidence of a real GitHub answer is not touched.
    expect(isPlannedOfflineSection503(row({ originResponseStatus: 404 }), now, states('uri-it', 'live'))).toBe(true);
  });

  it('the live 503 stays reportable through the partition', () => {
    router.setShardMirrorEnabledForTests(true);
    const total = { url: 'frontaliereticino.ch/cerca-lavoro-uri/', status: 503, count: 40 };
    const hourly = [{ ...total, count: 20, originResponseStatus: 0 }];
    const live = partitionOverThreshold([total], hourly, true, now, new Map([['uri-it', 'live']]));
    expect(live.overThreshold).toEqual([total]);
    const off = partitionOverThreshold([total], hourly, true, now, new Map([['uri-it', 'off']]));
    expect(off.plannedOffline).toEqual([total]);
  });

  it('reads the 20 public pointers; a failed read is unreadable', async () => {
    goLive('uri-it');
    pointers['vaud-fr'] = () => new Response('x', { status: 500 });
    pointers['vallese-it'] = () => Response.json({ version: 1, unit: 'vallese-it', status: 'off' });
    const states = await router.readShardMirrorPublicPointers((href: string) => fetch(href));
    expect(states.size).toBe(20);
    expect(states.get('uri-it')).toBe('live');
    expect(states.get('vaud-fr')).toBe('unreadable');
    expect(states.get('vallese-it')).toBe('off');
    expect(states.get('uri-en')).toBe('off');
  });

  it('no cache entry is keyed on an unavailable shard origin while the cutoff holds', () => {
    expect(shardOriginForApexUrl(new URL(`${APEX}/cerca-lavoro-uri/x/`))).toBeNull();
    expect(shardOriginForApexUrl(new URL(`${APEX}/fr/articles-suisse/`))).toBeNull();
    expect(shardOriginForApexUrl(new URL(`${APEX}/cerca-lavoro-ticino/`))).toBe('origin-ticino-it.frontaliereticino.ch');
    router.setOfflineSectionOriginCutoffForTests(false);
    expect(shardOriginForApexUrl(new URL(`${APEX}/cerca-lavoro-uri/x/`))).toBe('origin-uri-it.frontaliereticino.ch');
  });
});
