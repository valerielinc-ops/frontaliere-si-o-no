import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import worker, { videoSectionCdnKey } from '../infra/cloudflare-worker/locale-router.js';

const APEX = 'https://frontaliereticino.ch';
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;

beforeEach(() => {
  const cache = { match: vi.fn(async () => undefined), put: vi.fn(async () => {}) };
  (globalThis as unknown as { caches: { default: typeof cache } }).caches = { default: cache };
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as unknown as { caches?: unknown }).caches;
});

function mockEdge(status: number, body = '<html>video page</html>') {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(status === 200 ? body : 'x', { status }));
}

const get = (pathname: string, method = 'GET') =>
  worker.fetch(new Request(`${APEX}${pathname}`, { method }), {}, ctx) as Promise<Response>;

const requested = (spy: ReturnType<typeof mockEdge>) => spy.mock.calls.map(([input]) => String(input));

describe('locale-router video section', () => {
  it.each([
    ['/video/', 'https://cdn.frontaliereticino.ch/edge/video/index.html'],
    ['/video/permesso-g-x/', 'https://cdn.frontaliereticino.ch/edge/video/permesso-g-x/index.html'],
  ])('serves %s from R2', async (pathname, key) => {
    const spy = mockEdge(200);
    const response = await get(pathname);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toContain('video page');
    expect(requested(spy)).toEqual([key]);
  });

  it('reads the key the publisher writes', () => {
    expect(videoSectionCdnKey('/video/a/')).toBe('/edge/video/a/index.html');
  });

  it.each([
    ['/video', '/video/'],
    ['/video.html', '/video/'],
    ['/video/permesso-g-x', '/video/permesso-g-x/'],
    ['/video/permesso-g-x/index.html', '/video/permesso-g-x/'],
  ])('redirects %s to %s without reading R2', async (from, to) => {
    const spy = mockEdge(200);
    const response = await get(from);

    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe(to);
    expect(spy).not.toHaveBeenCalled();
  });

  it('answers a missing object with a noindex 404 and no other content', async () => {
    const spy = mockEdge(404);
    const response = await get('/video/non-esiste/');

    expect(response.status).toBe(404);
    expect(response.headers.get('x-robots-tag')).toBe('noindex');
    expect(await response.text()).toContain('href="/video/"');
    expect(requested(spy)).toHaveLength(1);
  });

  it.each(['/video/a/b/', '/video/Con%20spazio/', '/video/a.json'])('answers %s with 404', async (pathname) => {
    const spy = mockEdge(200);
    expect((await get(pathname)).status).toBe(404);
    expect(spy).not.toHaveBeenCalled();
  });

  it('answers 503, not 404, when R2 fails and there is no last good copy', async () => {
    mockEdge(500);
    const response = await get('/video/');

    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('leaves look-alike paths to the rest of the Worker', async () => {
    const spy = mockEdge(200, 'origin');
    await get('/videogiochi/');
    expect(requested(spy).some((url) => url.includes('/edge/video'))).toBe(false);
  });

  it('serves the video sitemap from the pushed copy', async () => {
    const spy = mockEdge(200, '<urlset></urlset>');
    const response = await get('/sitemap-video.xml');

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/xml');
    expect(requested(spy)).toEqual(['https://cdn.frontaliereticino.ch/edge/sitemap-video.xml']);
  });
});
