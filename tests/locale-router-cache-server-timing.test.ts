/**
 * `Server-Timing: fte-cache` — the cache state of a page, readable from
 * JavaScript, which `cf-cache-status` is not. The browser telemetry reads the
 * entry by this name, so the name and the values are a contract.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import worker, { SHARD_MIRROR_HEADER, withCacheServerTiming } from '../infra/cloudflare-worker/locale-router.js';

const page = 'https://frontaliereticino.ch/calcola-stipendio/';
const HTML = { 'Content-Type': 'text/html; charset=utf-8' };

function response(headers: Record<string, string>, status = 200) {
  return new Response('<html>page</html>', { status, headers });
}

describe('withCacheServerTiming', () => {
  it.each([
    ['hit', { 'cf-cache-status': 'HIT' }],
    ['updating', { 'cf-cache-status': 'UPDATING' }],
    ['r2', { [SHARD_MIRROR_HEADER]: 'articolifrontaliere-it@release' }],
    ['none', {}],
    ['stale', { 'cf-cache-status': 'HIT', 'X-Served-Stale': 'origin-503' }],
  ])('reports %s', async (state, headers) => {
    const out = withCacheServerTiming(new Request(page), response({ ...HTML, ETag: '"a"', ...headers }));

    expect(out.headers.get('Server-Timing')).toBe(`fte-cache;desc="${state}"`);
    expect(out.status).toBe(200);
    expect(out.headers.get('ETag')).toBe('"a"');
    expect(await out.text()).toBe('<html>page</html>');
  });

  it('keeps an entry the origin already sent', () => {
    const out = withCacheServerTiming(new Request(page), response({ ...HTML, 'cf-cache-status': 'MISS', 'Server-Timing': 'app;dur=1' }));
    expect(out.headers.get('Server-Timing')).toBe('app;dur=1, fte-cache;desc="miss"');
  });

  it('reports the state of a revalidated page, which has no Content-Type', () => {
    const notModified = new Response(null, { status: 304, headers: { ETag: '"a"', 'cf-cache-status': 'HIT' } });
    const out = withCacheServerTiming(new Request(page), notModified);

    expect(out.status).toBe(304);
    expect(out.headers.get('ETag')).toBe('"a"');
    expect(out.headers.get('Server-Timing')).toBe('fte-cache;desc="hit"');
  });

  it.each(['/assets/app.js', '/sitemap.xml'])('leaves the 304 of %s untouched', (path) => {
    const original = new Response(null, { status: 304, headers: { 'cf-cache-status': 'HIT' } });
    expect(withCacheServerTiming(new Request(new URL(path, page)), original)).toBe(original);
    expect(original.headers.has('Server-Timing')).toBe(false);
  });

  it.each([
    ['a partial page', 'GET', response(HTML, 206)],
    ['a missing page', 'GET', response(HTML, 404)],
    ['a HEAD', 'HEAD', response(HTML)],
    ['a revalidating HEAD', 'HEAD', new Response(null, { status: 304 })],
    ['a feed', 'GET', response({ 'Content-Type': 'application/xml' })],
    ['a data file', 'GET', response({ 'Content-Type': 'application/json' })],
  ])('returns %s untouched', (_label, method, original) => {
    expect(withCacheServerTiming(new Request(page, { method }), original)).toBe(original);
    expect(original.headers.has('Server-Timing')).toBe(false);
  });
});

describe('locale-router — cache state on the served page', () => {
  let cacheStore: Map<string, Response>;

  beforeEach(() => {
    cacheStore = new Map();
    vi.stubGlobal('caches', {
      default: {
        match: async (req: Request) => cacheStore.get(req.url)?.clone(),
        put: async (req: Request, res: Response) => {
          cacheStore.set(req.url, res.clone());
        },
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(['/calcola-stipendio/', '/cerca-lavoro-ticino/'])('says hit on the 304 of %s', async (path) => {
    vi.stubGlobal('fetch', async (input: Request | string | URL) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname === 'cdn.frontaliereticino.ch') return new Response('absent', { status: 404 });
      return new Response(null, { status: 304, headers: { ETag: '"a"', 'cf-cache-status': 'HIT' } });
    });

    const out = await worker.fetch(
      new Request(new URL(path, page), { headers: { 'If-None-Match': '"a"' } }),
      {},
      { waitUntil: () => {} },
    );

    expect(out.status).toBe(304);
    expect(out.headers.get('Server-Timing')).toBe('fte-cache;desc="hit"');
    expect(cacheStore.size).toBe(0);
  });

  it('says hit for a live page and stale for its last-good copy', async () => {
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p) };
    vi.stubGlobal('fetch', async () => response({ ...HTML, 'cf-cache-status': 'HIT' }));
    const live = await worker.fetch(new Request(page), {}, ctx);
    expect(live.headers.get('Server-Timing')).toBe('fte-cache;desc="hit"');
    await Promise.all(pending);
    // The copy is stored before the header is added.
    expect([...cacheStore.values()].map((copy) => copy.headers.has('Server-Timing'))).toEqual([false]);

    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', async () => {
      throw new Error('network down');
    });
    const stale = await worker.fetch(new Request(page), {}, ctx);
    expect(stale.headers.get('X-Served-Stale')).toBe('apex-timeout');
    expect(stale.headers.get('Server-Timing')).toBe('fte-cache;desc="stale"');
  });
});
