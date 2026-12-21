/**
 * Recovery 2026-11-29: the browser client reads window.__ARTICLES_API_BASE__.
 * Behind ARTICLES_API_BASE_INJECTION_ENABLED the Worker prepends one inline
 * script to <head> of apex GET 200 HTML, in the SAME HTMLRewriter pass that
 * drops stale SRI. HTMLRewriter does not exist in node, so it is faked: the
 * test pins which responses get the extra selector, what the handler emits,
 * and that with the switch off the pipeline is exactly the previous one.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ARTICLES_API_BASE } from '../scripts/lib/articles-api-default-base.mjs';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import * as router from '../infra/cloudflare-worker/locale-router.js';
import { useAgentSearchMetaOff } from './helpers/agentSearchMetaOff';

const {
  ARTICLES_API_BASE_INJECTION_ENABLED,
  createArticlesApiBaseHeadHandler,
  articlesApiBaseScriptTag,
  isArticlesApiBaseInjectionActive,
  setArticlesApiBaseInjectionForTests,
  staleAssetIntegrityHandler,
  stripStaleAssetIntegrity,
  withoutConditionalHeaders,
} = router;

const calls: Array<{ selector: string; handler: unknown }> = [];
class FakeRewriter {
  on(selector: string, handler: unknown) {
    calls.push({ selector, handler });
    return this;
  }
  transform(response: Response) {
    const headers = new Headers(response.headers);
    headers.set('x-test-rewritten', '1');
    return new Response(response.body, { status: response.status, headers });
  }
}
const g = globalThis as { HTMLRewriter?: unknown };
const html = (init: ResponseInit = {}) =>
  new Response('<!doctype html><head></head>', {
    headers: { 'Content-Type': 'text/html; charset=utf-8', ETag: '"abc"', 'Last-Modified': 'Mon, 01 Jan 2026 00:00:00 GMT' },
    ...init,
  });
const APEX = 'https://frontaliereticino.ch/articoli-ticino/x/';

useAgentSearchMetaOff();

afterEach(() => {
  calls.length = 0;
  delete g.HTMLRewriter;
  setArticlesApiBaseInjectionForTests();
});

describe('switch off', () => {
  beforeEach(() => setArticlesApiBaseInjectionForTests(false));
  it('ships enabled; the seam restores the production value', () => {
    expect(ARTICLES_API_BASE_INJECTION_ENABLED).toBe(true);
    setArticlesApiBaseInjectionForTests(false);
    setArticlesApiBaseInjectionForTests();
    expect(isArticlesApiBaseInjectionActive()).toBe(true);
  });

  it('is the previous pipeline: one selector, same response headers, validators kept, request untouched', () => {
    g.HTMLRewriter = FakeRewriter;
    const out = stripStaleAssetIntegrity(new Request(APEX), html());
    expect(calls.map((c) => c.selector)).toEqual(['script[integrity], link[integrity]']);
    expect(calls[0].handler).toBe(staleAssetIntegrityHandler);
    expect(out.headers.get('ETag')).toBe('"abc"');
    expect(out.headers.get('Last-Modified')).not.toBeNull();
    const cond = new Request(APEX, { headers: { 'If-None-Match': '"abc"' } });
    expect(withoutConditionalHeaders(cond)).toBe(cond);
  });

  it('the entrypoint output is the rewriter output untouched: same body bytes, no extra header work', async () => {
    g.HTMLRewriter = FakeRewriter;
    const original = globalThis.fetch;
    globalThis.fetch = async () => html();
    try {
      const res = await router.default.fetch(new Request('https://frontaliereticino.ch/'), {}, { waitUntil() {} });
      expect(await res.text()).toBe('<!doctype html><head></head>');
      expect(calls.map((c) => c.selector)).toEqual(['script[integrity], link[integrity]']);
      expect(res.headers.get('ETag')).toBe('"abc"');
    } finally {
      globalThis.fetch = original;
    }
  });
});

const KEEP = ['/', '/cerca-lavoro-ticino/', '/en/', '/de/', '/calcolatore-frontaliere/'];
const DROP = [
  '/articoli-ticino/x/', '/articoli-ticino/', '/en/ticino-articles/', '/de/zurich-artikel/y/',
  '/articoli-frontaliere/x/', '/articoli-frontaliere/', '/en/cross-border-articles/', '/fr/articles-frontalier/z/',
  '/articoli-svizzera/', '/de/schweiz-artikel/x/', '/articoli-frontaliere.html',
];
const CONDITIONAL = { 'If-None-Match': '"abc"', 'If-Modified-Since': 'Mon, 01 Jan 2026 00:00:00 GMT' };

describe('validators: only the article sections lose them', () => {
  it.each(KEEP)('switch ON, %s: script injected, validators kept both ways', (path) => {
    setArticlesApiBaseInjectionForTests(true);
    g.HTMLRewriter = FakeRewriter;
    const out = stripStaleAssetIntegrity(new Request(`https://frontaliereticino.ch${path}`), html());
    expect(calls.map((c) => c.selector)).toContain('head');
    expect(out.headers.get('ETag')).toBe('"abc"');
    expect(out.headers.get('Last-Modified')).not.toBeNull();
    const req = new Request(`https://frontaliereticino.ch${path}`, { headers: CONDITIONAL });
    expect(withoutConditionalHeaders(req)).toBe(req);
  });

  it.each(DROP)('switch ON, %s: script injected, validators dropped both ways', (path) => {
    setArticlesApiBaseInjectionForTests(true);
    g.HTMLRewriter = FakeRewriter;
    const out = stripStaleAssetIntegrity(new Request(`https://frontaliereticino.ch${path}`), html());
    expect(calls.map((c) => c.selector)).toContain('head');
    expect(out.headers.get('ETag')).toBeNull();
    expect(out.headers.get('Last-Modified')).toBeNull();
    const req = withoutConditionalHeaders(new Request(`https://frontaliereticino.ch${path}`, { headers: CONDITIONAL }));
    expect(req.headers.has('If-None-Match')).toBe(false);
    expect(req.headers.has('If-Modified-Since')).toBe(false);
  });

  it.each([...KEEP, ...DROP])('switch OFF, %s: nothing changes', (path) => {
    setArticlesApiBaseInjectionForTests(false);
    g.HTMLRewriter = FakeRewriter;
    const out = stripStaleAssetIntegrity(new Request(`https://frontaliereticino.ch${path}`), html());
    expect(calls.map((c) => c.selector)).toEqual(['script[integrity], link[integrity]']);
    expect(out.headers.get('ETag')).toBe('"abc"');
    const req = new Request(`https://frontaliereticino.ch${path}`, { headers: CONDITIONAL });
    expect(withoutConditionalHeaders(req)).toBe(req);
  });
});

describe('switch on', () => {
  it('adds head as a second selector of the SAME rewriter (one pass) and drops validators', () => {
    setArticlesApiBaseInjectionForTests(true);
    g.HTMLRewriter = FakeRewriter;
    const out = stripStaleAssetIntegrity(new Request(APEX), html());
    expect(calls.map((c) => c.selector)).toEqual(['script[integrity], link[integrity]', 'head']);
    expect(typeof (calls[1].handler as { element: unknown }).element).toBe('function');
    expect(out.headers.get('x-test-rewritten')).toBe('1');
    expect(out.headers.get('ETag')).toBeNull();
    expect(out.headers.get('Last-Modified')).toBeNull();
    expect(out.headers.get('Content-Type')).toMatch(/^text\/html/);
    expect(out.status).toBe(200);
  });

  it('the handler prepends the guarded inline script as raw HTML', () => {
    const seen: Array<[string, unknown]> = [];
    const handler = createArticlesApiBaseHeadHandler();
    const el = { prepend: (c: string, o: unknown) => seen.push([c, o]) };
    handler.element(el);
    // A second `head` match (<head> inside <svg>/<template>) adds nothing.
    handler.element(el);
    handler.element(el);
    expect(seen).toEqual([[
      `<script>window.__ARTICLES_API_BASE__=window.__ARTICLES_API_BASE__||${JSON.stringify(DEFAULT_ARTICLES_API_BASE)}</script>`,
      { html: true },
    ]]);
    // The tag executes: defined values win, undefined gets the CDN base.
    const run = (pre?: string) => {
      const w: { __ARTICLES_API_BASE__?: string } = pre ? { __ARTICLES_API_BASE__: pre } : {};
      new Function('window', articlesApiBaseScriptTag().replace(/^<script>|<\/script>$/g, ''))(w);
      return w.__ARTICLES_API_BASE__;
    };
    expect(run()).toBe(DEFAULT_ARTICLES_API_BASE);
    expect(run('http://127.0.0.1:1')).toBe('http://127.0.0.1:1');
  });

  it.each([
    ['206', html({ status: 206 }), 'https://frontaliereticino.ch/a/', 'GET'],
    ['Content-Range', html({ headers: { 'Content-Type': 'text/html', 'Content-Range': 'bytes 0-9/99' } }), APEX, 'GET'],
    ['404', html({ status: 404 }), APEX, 'GET'],
    ['503', html({ status: 503 }), APEX, 'GET'],
    ['301', new Response(null, { status: 301, headers: { Location: '/x/', 'Content-Type': 'text/html' } }), APEX, 'GET'],
    ['304', new Response(null, { status: 304, headers: { 'Content-Type': 'text/html' } }), APEX, 'GET'],
    ['HEAD', html(), APEX, 'HEAD'],
    ['other host', html(), 'https://cdn.frontaliereticino.ch/x/', 'GET'],
    ['subdomain', html(), 'https://www.frontaliereticino.ch/x/', 'GET'],
  ])('NEGATIVE CASE — %s gets no script selector', (_name, response, url, method) => {
    setArticlesApiBaseInjectionForTests(true);
    g.HTMLRewriter = FakeRewriter;
    stripStaleAssetIntegrity(new Request(url as string, { method: method as string }), response as Response);
    expect(calls.map((c) => c.selector)).not.toContain('head');
  });

  it('non-HTML 200 passes through untouched', () => {
    setArticlesApiBaseInjectionForTests(true);
    g.HTMLRewriter = FakeRewriter;
    const json = new Response('{}', { headers: { 'Content-Type': 'application/json' } });
    expect(stripStaleAssetIntegrity(new Request(APEX), json)).toBe(json);
    expect(calls).toHaveLength(0);
  });

  it('fails open: no HTMLRewriter or a throwing one returns the router response', () => {
    setArticlesApiBaseInjectionForTests(true);
    const plain = html();
    expect(stripStaleAssetIntegrity(new Request(APEX), plain)).toBe(plain);
    g.HTMLRewriter = class { on() { throw new Error('boom'); } };
    const again = html();
    expect(stripStaleAssetIntegrity(new Request(APEX), again)).toBe(again);
  });

  it('strips conditional headers only from apex GET document requests', () => {
    setArticlesApiBaseInjectionForTests(true);
    const h = { 'If-None-Match': '"abc"', 'If-Modified-Since': 'Mon, 01 Jan 2026 00:00:00 GMT' };
    const out = withoutConditionalHeaders(new Request(APEX, { headers: h }));
    expect(out.headers.has('If-None-Match')).toBe(false);
    expect(out.headers.has('If-Modified-Since')).toBe(false);
    const asset = new Request('https://frontaliereticino.ch/file.pdf', { headers: h });
    expect(withoutConditionalHeaders(asset)).toBe(asset);
    const other = new Request('https://cdn.frontaliereticino.ch/x/', { headers: h });
    expect(withoutConditionalHeaders(other)).toBe(other);
  });

  it('entrypoint: a generated 200 page (R2 canton section, via fake fetch) gets the head selector; the 410 page does not', async () => {
    setArticlesApiBaseInjectionForTests(true);
    g.HTMLRewriter = FakeRewriter;
    const gone = await router.default.fetch(new Request('https://frontaliereticino.ch/calcolatore-5x1000'), {}, { waitUntil() {} });
    expect(gone.status).toBe(410);
    expect(calls.map((c) => c.selector)).not.toContain('head');
    calls.length = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => html();
    try {
      const res = await router.default.fetch(new Request('https://frontaliereticino.ch/'), {}, { waitUntil() {} });
      expect(res.status).toBe(200);
      expect(calls.map((c) => c.selector)).toEqual(['script[integrity], link[integrity]', 'head']);
    } finally {
      globalThis.fetch = original;
    }
  });
});
