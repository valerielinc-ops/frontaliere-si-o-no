/**
 * Editorial alias recovery: the redirect target of an article alias is probed
 * in the R2 mirror (the source the page is rendered from), and no request of any
 * kind leaves the CDN: neither an origin-articoli* host nor a *.github.io one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ARTICLES_API_BASE } from '../scripts/lib/articles-api-default-base.mjs';
// @ts-expect-error — standalone JavaScript Worker.
import worker, { __resetCorpusRegistryForTests, resetShardMirrorForTests } from '../infra/cloudflare-worker/locale-router.js';
import { mirrorControlResponse, mirroredPublicPath } from './helpers/shardMirrorFixture';

const APEX = 'https://frontaliereticino.ch';
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
const registry = {
  blog: { 'article-id': { it: 'articolo', en: 'article', de: 'artikel', fr: 'article-fr' } },
  blogReverse: { it: { articolo: 'article-id' }, en: { article: 'article-id' } },
  swiss: { 'swiss-id': { it: 'svizzero', en: 'swiss', de: 'schweizer', fr: 'suisse' } },
  swissReverse: { it: { svizzero: 'swiss-id' } },
};

let calls: URL[];

function mockWorld(mirrorStatus: (publicPath: string) => number) {
  calls = [];
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    calls.push(url);
    if (url.href === `${DEFAULT_ARTICLES_API_BASE}/slugs.json`) return Response.json(registry);
    const control = mirrorControlResponse(url);
    if (control) return control;
    const publicPath = mirroredPublicPath(url);
    if (publicPath !== null) return new Response('page', { status: mirrorStatus(publicPath) });
    // Anything else (markers, catalogs): absent.
    return new Response('absent', { status: 404 });
  });
}

beforeEach(() => {
  __resetCorpusRegistryForTests();
  resetShardMirrorForTests();
  vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {} } });
});
afterEach(() => { __resetCorpusRegistryForTests(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const foreignHosts = () => calls.map((url) => url.hostname).filter((host) => host !== 'cdn.frontaliereticino.ch');

describe('editorial alias whose destination is live in the R2 mirror', () => {
  it.each([
    ['/de/grenzgaenger-artikel/articolo/', '/de/grenzgaenger-artikel/artikel/', 'articolifrontaliere-de'],
    ['/en/cross-border-articles/article-id/', '/en/cross-border-articles/article/', 'articolifrontaliere-en'],
    ['/fr/articles-frontalier/article/', '/fr/articles-frontalier/article-fr/', 'articolifrontaliere-fr'],
    ['/en/swiss-articles/svizzero/', '/en/swiss-articles/swiss/', 'articolisvizzera-en'],
    ['/articoli-svizzera/swiss-id/', '/articoli-svizzera/svizzero/', 'articolisvizzera-it'],
  ])('%s answers 301 to %s and only the CDN is contacted', async (from, target, unit) => {
    mockWorld((pathname) => (pathname === target ? 200 : 404));
    for (const method of ['GET', 'HEAD']) {
      calls.length = 0;
      const response = await worker.fetch(new Request(`${APEX}${from}?utm_source=gsc`, { method }), {}, ctx);
      expect(response.status, method).toBe(301);
      expect(response.headers.get('Location'), method).toBe(`${target}?utm_source=gsc`);
      expect(foreignHosts(), method).toEqual([]);
      // The target is verified on the same source the page is rendered from.
      expect(calls.some((url) => mirroredPublicPath(url) === target && url.pathname.includes(`/_releases/${unit}/`)), method).toBe(true);
    }
  });

  it('a destination the mirror does not have stays a real 404', async () => {
    mockWorld(() => 404);
    const response = await worker.fetch(new Request(`${APEX}/de/grenzgaenger-artikel/articolo/`), {}, ctx);
    expect(response.status).toBe(404);
    expect(response.headers.get('Location')).toBeNull();
    expect(foreignHosts()).toEqual([]);
  });

  it('an unverifiable destination (R2 503) is temporary, never a missing article', async () => {
    mockWorld((pathname) => (pathname.endsWith('/artikel/') ? 503 : 404));
    const response = await worker.fetch(new Request(`${APEX}/de/grenzgaenger-artikel/articolo/`), {}, ctx);
    expect(response.status).toBe(503);
    expect(response.headers.get('Location')).toBeNull();
    expect(foreignHosts()).toEqual([]);
  });
});
