/**
 * 2026-12-21: the router announces the site's own agent search endpoint
 * (infra/cloudflare-agent-search) with the `agent:*` tags Cloudflare's paid
 * "Search for Agents" would inject, plus an OpenSearch link, at the end of
 * <head> of every apex GET 200 HTML page, in the same HTMLRewriter pass that
 * already drops stale SRI. HTMLRewriter does not exist in node, so it is
 * faked: the test pins which responses get the tags, what is emitted, that it
 * leaves validators alone, and that every advertised URL is one the endpoint
 * Worker answers and robots.txt lets agents fetch.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import * as router from '../infra/cloudflare-worker/locale-router.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import * as agentSearch from '../infra/cloudflare-agent-search/agent-search.js';
import { useArticlesApiBaseInjectionOff } from './helpers/articlesApiBaseInjectionOff';

const {
  AGENT_SEARCH_ENDPOINT_TEMPLATE,
  AGENT_SEARCH_HEAD_HTML,
  AGENT_SEARCH_META_ENABLED,
  createAgentSearchHeadHandler,
  isAgentSearchMetaActive,
  setAgentSearchMetaForTests,
  stripStaleAssetIntegrity,
} = router;

useArticlesApiBaseInjectionOff();

const calls: Array<{ selector: string; handler: { element(e: unknown): void } }> = [];
class FakeRewriter {
  on(selector: string, handler: { element(e: unknown): void }) {
    calls.push({ selector, handler });
    return this;
  }
  transform(response: Response) {
    return new Response(response.body, { status: response.status, headers: response.headers });
  }
}
const g = globalThis as { HTMLRewriter?: unknown };
const html = (init: ResponseInit = {}) =>
  new Response('<!doctype html><head></head>', {
    headers: { 'Content-Type': 'text/html; charset=utf-8', ETag: '"abc"' },
    ...init,
  });
const selectors = () => calls.map((c) => c.selector);

afterEach(() => {
  calls.length = 0;
  delete g.HTMLRewriter;
  setAgentSearchMetaForTests();
});

describe('switch', () => {
  it('ships on; the seam restores the production value', () => {
    expect(AGENT_SEARCH_META_ENABLED).toBe(true);
    setAgentSearchMetaForTests(false);
    expect(isAgentSearchMetaActive()).toBe(false);
    setAgentSearchMetaForTests();
    expect(isAgentSearchMetaActive()).toBe(true);
  });

  it('off: the rewriter is exactly the previous one', () => {
    setAgentSearchMetaForTests(false);
    g.HTMLRewriter = FakeRewriter;
    stripStaleAssetIntegrity(new Request('https://frontaliereticino.ch/'), html());
    expect(selectors()).toEqual(['script[integrity], link[integrity]']);
  });
});

describe('which responses get the tags', () => {
  it.each(['/', '/en/', '/articoli-frontaliere/x/', '/de/schweiz-artikel/y/', '/calcolatore-frontaliere/'])(
    'apex GET 200 HTML %s: one more `head` selector on the same rewriter, validators kept',
    (path) => {
      g.HTMLRewriter = FakeRewriter;
      const out = stripStaleAssetIntegrity(new Request(`https://frontaliereticino.ch${path}`), html());
      expect(selectors()).toEqual(['script[integrity], link[integrity]', 'head']);
      expect(out.headers.get('ETag')).toBe('"abc"');
    },
  );

  it.each([
    ['HEAD', new Request('https://frontaliereticino.ch/', { method: 'HEAD' }), html()],
    ['404', new Request('https://frontaliereticino.ch/x'), html({ status: 404 })],
    ['another host', new Request('https://cdn.frontaliereticino.ch/x.html'), html()],
    ['not HTML', new Request('https://frontaliereticino.ch/a.json'), new Response('{}', { headers: { 'Content-Type': 'application/json' } })],
  ])('%s: no tags', (_name, request, response) => {
    g.HTMLRewriter = FakeRewriter;
    stripStaleAssetIntegrity(request, response);
    expect(selectors()).not.toContain('head');
  });

  it('with the articles-API script on too: both `head` handlers, the script first', () => {
    router.setArticlesApiBaseInjectionForTests(true);
    g.HTMLRewriter = FakeRewriter;
    stripStaleAssetIntegrity(new Request('https://frontaliereticino.ch/'), html());
    expect(selectors()).toEqual(['script[integrity], link[integrity]', 'head', 'head']);
    // The script handler prepends, the agent handler appends: the script stays first in <head>.
    const seen: string[] = [];
    for (const c of calls.slice(1)) c.handler.element({ prepend: () => seen.push('prepend'), append: () => seen.push('append') });
    expect(seen).toEqual(['prepend', 'append']);
  });
});

describe('what is emitted', () => {
  it('appends the tags once, as HTML, even if the rewriter meets a second <head>', () => {
    const handler = createAgentSearchHeadHandler();
    const appended: Array<[string, unknown]> = [];
    const el = { append: (content: string, opts: unknown) => appended.push([content, opts]) };
    handler.element(el);
    handler.element(el);
    expect(appended).toEqual([[AGENT_SEARCH_HEAD_HTML, { html: true }]]);
  });

  it('carries the four agent:* tags and the OpenSearch link, with no quote that breaks an attribute', () => {
    const names = [...AGENT_SEARCH_HEAD_HTML.matchAll(/<meta name="([^"]+)" content="([^"<>]+)">/g)].map((m) => m[1]);
    expect(names).toEqual(['agent:instructions', 'agent:endpoint', 'agent:method', 'agent:documentation']);
    expect(AGENT_SEARCH_HEAD_HTML).toContain(`<meta name="agent:endpoint" content="${AGENT_SEARCH_ENDPOINT_TEMPLATE}">`);
    expect(AGENT_SEARCH_HEAD_HTML).toContain('<meta name="agent:method" content="GET">');
    expect(AGENT_SEARCH_HEAD_HTML).toMatch(/<link rel="search" type="application\/opensearchdescription\+xml" title="[^"]+" href="https:\/\/frontaliereticino\.ch\/opensearch\.xml">$/);
    expect(AGENT_SEARCH_HEAD_HTML).not.toContain('&');
  });
});

describe('every advertised URL is served and fetchable', () => {
  it('the endpoint and the OpenSearch path are the ones the agent search Worker answers', () => {
    expect(AGENT_SEARCH_ENDPOINT_TEMPLATE).toBe(`${agentSearch.SITE_ORIGIN}${agentSearch.SEARCH_PATH}?q={query}`);
    expect(AGENT_SEARCH_HEAD_HTML).toContain(`href="${agentSearch.SITE_ORIGIN}${agentSearch.OPENSEARCH_PATH}"`);
  });

  it('robots.txt allows the endpoint and does not block the OpenSearch file or llms.txt', () => {
    const robots = readFileSync(new URL('../public/robots.txt', import.meta.url), 'utf8');
    expect(robots).toMatch(/^Allow: \/\.well-known\/search$/m);
    expect(robots).not.toMatch(/^Disallow: \/(opensearch|llms)/m);
  });

  it('llms.txt documents the endpoint the tags point to', () => {
    const llms = readFileSync(new URL('../public/llms.txt', import.meta.url), 'utf8');
    expect(llms).toContain(`${agentSearch.SITE_ORIGIN}${agentSearch.SEARCH_PATH}?q=`);
  });
});
