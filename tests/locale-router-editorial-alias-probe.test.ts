/**
 * Editorial alias recovery after the corpus moved to its own account: the
 * redirect target of an article alias is probed on the corpus project pages
 * (the source the page is rendered from), and no request of any kind reaches an
 * origin-articoli* host, which no longer exists.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ARTICLES_API_BASE } from '../scripts/lib/articles-api-default-base.mjs';
// @ts-expect-error — standalone JavaScript Worker.
import worker, { CORPUS_PAGES_OWNER, __resetCorpusRegistryForTests } from '../infra/cloudflare-worker/locale-router.js';

const APEX = 'https://frontaliereticino.ch';
const PAGES_HOST = `${CORPUS_PAGES_OWNER}.github.io`;
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
const registry = {
  blog: { 'article-id': { it: 'articolo', en: 'article', de: 'artikel', fr: 'article-fr' } },
  blogReverse: { it: { articolo: 'article-id' }, en: { article: 'article-id' } },
  swiss: { 'swiss-id': { it: 'svizzero', en: 'swiss', de: 'schweizer', fr: 'suisse' } },
  swissReverse: { it: { svizzero: 'swiss-id' } },
};

let calls: URL[];

function mockWorld(pagesLive: (pathname: string) => number) {
  calls = [];
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    calls.push(url);
    if (url.href === `${DEFAULT_ARTICLES_API_BASE}/slugs.json`) return Response.json(registry);
    if (url.hostname === PAGES_HOST) return new Response('page', { status: pagesLive(url.pathname) });
    // Anything else (CDN pointers, markers, catalogs): absent.
    return new Response('absent', { status: 404 });
  });
}

beforeEach(() => {
  __resetCorpusRegistryForTests();
  vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {} } });
});
afterEach(() => { __resetCorpusRegistryForTests(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const originHosts = () => calls.filter((url) => url.hostname.startsWith('origin-'));

describe('editorial alias whose destination is live on the corpus project pages', () => {
  it.each([
    ['/de/grenzgaenger-artikel/articolo/', '/de/grenzgaenger-artikel/artikel/', 'articolifrontaliere-de'],
    ['/en/cross-border-articles/article-id/', '/en/cross-border-articles/article/', 'articolifrontaliere-en'],
    ['/fr/articles-frontalier/article/', '/fr/articles-frontalier/article-fr/', 'articolifrontaliere-fr'],
    ['/en/swiss-articles/svizzero/', '/en/swiss-articles/swiss/', 'articolisvizzera-en'],
    ['/articoli-svizzera/swiss-id/', '/articoli-svizzera/svizzero/', 'articolisvizzera-it'],
  ])('%s answers 301 to %s and no origin-* host is contacted', async (from, target, unit) => {
    mockWorld((pathname) => (pathname === `/frontaliere-${unit}${target}` ? 200 : 404));
    for (const method of ['GET', 'HEAD']) {
      calls.length = 0;
      const response = await worker.fetch(new Request(`${APEX}${from}?utm_source=gsc`, { method }), {}, ctx);
      expect(response.status, method).toBe(301);
      expect(response.headers.get('Location'), method).toBe(`${target}?utm_source=gsc`);
      expect(originHosts().map((url) => url.href), method).toEqual([]);
      // The target is verified on the same source the page is rendered from.
      expect(calls.some((url) => url.hostname === PAGES_HOST && url.pathname === `/frontaliere-${unit}${target}`), method).toBe(true);
    }
  });

  it('a destination Pages does not have stays a real 404, still without any origin-* request', async () => {
    mockWorld(() => 404);
    const response = await worker.fetch(new Request(`${APEX}/de/grenzgaenger-artikel/articolo/`), {}, ctx);
    expect(response.status).toBe(404);
    expect(response.headers.get('Location')).toBeNull();
    expect(originHosts().map((url) => url.href)).toEqual([]);
  });

  it('an unverifiable destination (Pages 503) is temporary, never a missing article', async () => {
    mockWorld((pathname) => (pathname.endsWith('/artikel/') ? 503 : 404));
    const response = await worker.fetch(new Request(`${APEX}/de/grenzgaenger-artikel/articolo/`), {}, ctx);
    expect(response.status).toBe(503);
    expect(response.headers.get('Location')).toBeNull();
    expect(originHosts().map((url) => url.href)).toEqual([]);
  });

  it('every request the Worker makes for an editorial path targets an allowed host', async () => {
    mockWorld((pathname) => (pathname.endsWith('/artikel/') ? 200 : 404));
    await worker.fetch(new Request(`${APEX}/de/grenzgaenger-artikel/articolo/`), {}, ctx);
    for (const url of calls) {
      expect(['cdn.frontaliereticino.ch', PAGES_HOST], url.href).toContain(url.hostname);
    }
  });
});
