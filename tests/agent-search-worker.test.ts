/**
 * The site's own agent search endpoint (infra/cloudflare-agent-search): a free
 * stand-in for Cloudflare's paid "Search for Agents". The fixtures mimic the
 * real sources (article sitemaps with hreflang alternates, slugs.json reverse
 * maps, meta-<locale>.json, articles.json) at a size a reader can check by eye.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import * as worker from '../infra/cloudflare-agent-search/agent-search.js';

const {
  CDN_EDGE,
  INDEX_CACHE_KEY,
  INDEX_MAX_AGE_MS,
  MAX_QUERY_CHARS,
  OPENSEARCH_PATH,
  RATE_LIMIT_MAX,
  REFRESH_RETRY_MS,
  SEARCH_PATH,
  SITE_ORIGIN,
  buildIndex,
  handleRequest,
  hydrateIndex,
  parseArticleSitemap,
  resetAgentSearchStateForTests,
  searchIndex,
  tokenize,
} = worker;

const ON = { AGENT_SEARCH_ENABLED: 'on' };
const S = SITE_ORIGIN;

function sitemap(entries: Array<Record<string, string>>) {
  const urls = entries.map((e) => `  <url>
    <loc>${e.it}</loc>
    <image:image><image:loc>${S}/images/x.webp</image:loc></image:image>
${['it', 'en', 'de', 'fr'].filter((l) => e[l]).map((l) => `    <xhtml:link rel="alternate" hreflang="${l}" href="${e[l]}" />`).join('\n')}
    <xhtml:link rel="alternate" hreflang="x-default" href="${e.it}" />
    <lastmod>2026-06-02</lastmod>
  </url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join('\n')}\n</urlset>\n`;
}

const BLOG_SITEMAP = sitemap([
  {
    it: `${S}/articoli-frontaliere/permesso-g-guida/`,
    en: `${S}/en/cross-border-articles/g-permit-guide/`,
    de: `${S}/de/grenzgaenger-artikel/g-bewilligung/`,
    fr: `${S}/fr/articles-frontalier/permis-g-guide/`,
  },
  {
    it: `${S}/articoli-frontaliere/imposta-fonte-ticino/`,
    en: `${S}/en/cross-border-articles/withholding-tax-ticino/`,
    de: `${S}/de/grenzgaenger-artikel/quellensteuer-tessin/`,
    fr: `${S}/fr/articles-frontalier/impot-source-tessin/`,
  },
  // Listed, but its slug is unknown to slugs.json: not indexable.
  { it: `${S}/articoli-frontaliere/slug-sconosciuto/` },
]);
const SWISS_SITEMAP = sitemap([
  { it: `${S}/articoli-svizzera/cassa-malati-vaud/`, en: `${S}/en/swiss-articles/health-insurance-vaud/` },
]);
const SLUGS = {
  blogReverse: {
    it: { 'permesso-g-guida': 'permesso-g', 'imposta-fonte-ticino': 'imposta-fonte', 'fuori-sitemap': 'nascosto' },
  },
  swissReverse: { it: { 'cassa-malati-vaud': 'lamal-vaud' } },
};
const meta = (rows: Record<string, [string, string]>) =>
  Object.fromEntries(Object.entries(rows).flatMap(([id, [title, excerpt]]) => [
    [`blog.article.${id}.title`, title],
    [`blog.article.${id}.excerpt`, excerpt],
    [`blog.article.${id}.imageAlt`, 'ignored'],
  ]));
const BLOG_META = {
  it: meta({
    'permesso-g': ['Permesso G: la guida per il frontaliere', 'Come si ottiene il permesso G e quanto dura.'],
    'imposta-fonte': ['Imposta alla fonte in Ticino', 'Aliquote 2026 per i frontalieri con permesso G e tredicesima.'],
    nascosto: ['Permesso G segreto', 'Articolo fuori dalla sitemap.'],
  }),
  en: meta({
    'permesso-g': ['G permit: the cross-border worker guide', 'How to get a G permit and how long it lasts.'],
    'imposta-fonte': ['Withholding tax in Ticino', '2026 rates for cross-border workers.'],
  }),
  de: meta({
    'permesso-g': ['G-Bewilligung für Grenzgänger', 'Wie man die Bewilligung bekommt.'],
    'imposta-fonte': ['Quellensteuer im Tessin', 'Steuersätze 2026 für Grenzgänger.'],
  }),
  // No French title for imposta-fonte: that language is simply not indexed.
  fr: meta({ 'permesso-g': ['Permis G : le guide du frontalier', 'Comment obtenir le permis G.'] }),
};
const SWISS_META = {
  it: meta({ 'lamal-vaud': ['Premi cassa malati LAMal nel canton Vaud', 'Franchigie e premi 2026.'] }),
  en: meta({ 'lamal-vaud': ['Health insurance premiums in Vaud', 'Deductibles and premiums 2026.'] }),
  de: {},
  fr: {},
};
const BLOG_ARTICLES = [
  { id: 'permesso-g', date: '2026-03-01T08:00:00.000Z', updatedAt: '2026-11-02' },
  { id: 'imposta-fonte', date: '2026-01-15' },
];
const SWISS_ARTICLES = [{ id: 'lamal-vaud', date: '2026-10-02' }];

const SOURCES: Record<string, unknown> = {
  [`${CDN_EDGE}/articles-api/slugs.json`]: SLUGS,
  [`${CDN_EDGE}/sitemap-blog.xml`]: BLOG_SITEMAP,
  [`${CDN_EDGE}/sitemap-blog-ch.xml`]: SWISS_SITEMAP,
  [`${CDN_EDGE}/articles-api/articles.json`]: BLOG_ARTICLES,
  [`${CDN_EDGE}/articles-api/swiss-articles.json`]: SWISS_ARTICLES,
  ...Object.fromEntries(Object.entries(BLOG_META).map(([l, m]) => [`${CDN_EDGE}/articles-api/meta-${l}.json`, m])),
  ...Object.fromEntries(Object.entries(SWISS_META).map(([l, m]) => [`${CDN_EDGE}/articles-api/meta-ch-${l}.json`, m])),
};

function fakeFetch(overrides: Record<string, number> = {}) {
  const seen: string[] = [];
  const fn = async (input: string) => {
    const url = String(input);
    seen.push(url);
    if (overrides[url]) return new Response('nope', { status: overrides[url] });
    if (!(url in SOURCES)) return new Response('missing', { status: 404 });
    const body = SOURCES[url];
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 });
  };
  return Object.assign(fn, { seen });
}

function fakeCache() {
  const store = new Map<string, Response>();
  return {
    store,
    match: async (key: string) => store.get(String(key))?.clone() ?? null,
    put: async (key: string, value: Response) => { store.set(String(key), value.clone()); },
  };
}

const fixtureIndex = () => buildIndex({
  builtAt: Date.UTC(2026, 11, 21),
  slugs: SLUGS,
  minArticles: 1,
  sections: [
    { key: 'blog', sitemapXml: BLOG_SITEMAP, articles: BLOG_ARTICLES, meta: BLOG_META },
    { key: 'swiss', sitemapXml: SWISS_SITEMAP, articles: SWISS_ARTICLES, meta: SWISS_META },
  ],
});

function call(
  path: string,
  init: RequestInit & { ip?: string } = {},
  deps: { fetchImpl?: ReturnType<typeof fakeFetch>; cache?: ReturnType<typeof fakeCache> | null; now?: () => number } = {},
) {
  const headers = new Headers(init.headers);
  headers.set('CF-Connecting-IP', init.ip || '203.0.113.7');
  const waits: Promise<unknown>[] = [];
  const response = handleRequest(new Request(`${S}${path}`, { ...init, headers }), ON, { waitUntil: (p: Promise<unknown>) => waits.push(p) }, {
    fetchImpl: deps.fetchImpl || fakeFetch(),
    cache: deps.cache === undefined ? null : deps.cache,
    now: deps.now,
    minArticles: 1,
  });
  return { response, waits };
}

beforeEach(() => resetAgentSearchStateForTests());
afterEach(() => resetAgentSearchStateForTests());

describe('text', () => {
  it('keeps the single letters that name permits, folds accents, drops function words', () => {
    expect(tokenize('Permesso G per i frontalieri')).toEqual(['permess', 'g', 'frontalier']);
    expect(tokenize('Impôt à la source')).toEqual(tokenize('impot a la source'));
    expect(tokenize('Grenzgänger')).toEqual(tokenize('grenzganger'));
  });
});

describe('sources', () => {
  it('reads the Italian <loc> and the en/de/fr alternates of each article, never x-default or image:loc', () => {
    const entries = parseArticleSitemap(BLOG_SITEMAP);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toEqual({
      it: `${S}/articoli-frontaliere/permesso-g-guida/`,
      en: `${S}/en/cross-border-articles/g-permit-guide/`,
      de: `${S}/de/grenzgaenger-artikel/g-bewilligung/`,
      fr: `${S}/fr/articles-frontalier/permis-g-guide/`,
    });
    expect(parseArticleSitemap('<url><loc>https://x.ch/a?b=1&amp;c=2</loc></url>')[0].it).toBe('https://x.ch/a?b=1&c=2');
  });

  it('indexes only what the sitemaps list, in the languages that have a title', () => {
    const index = fixtureIndex();
    expect(index.indexedArticles).toBe(3);
    expect(index.articles.map((a: unknown[]) => a[1])).toEqual(['permesso-g', 'imposta-fonte', 'lamal-vaud']);
    // permesso-g in 4 languages, imposta-fonte in 3 (no fr title), lamal-vaud in 2 (no de/fr URL or title).
    expect(index.docs).toHaveLength(9);
    expect(JSON.stringify(index)).not.toContain('segreto');
  });

  it('refuses a truncated source set instead of serving it', () => {
    expect(() => buildIndex({ builtAt: 0, slugs: SLUGS, sections: [], minArticles: 1 })).toThrow(/below the 1 floor/);
  });

  it('survives its own serialization (the Cache API copy)', () => {
    const index = fixtureIndex();
    const again = hydrateIndex(JSON.parse(JSON.stringify(index)));
    expect(searchIndex(again, 'permesso G')).toEqual(searchIndex(hydrateIndex(index), 'permesso G'));
    expect(hydrateIndex({ ...index, v: 999 })).toBeNull();
  });
});

describe('ranking', () => {
  const index = hydrateIndex(fixtureIndex());

  it('ranks the article about the query first, one result per article in its best language', () => {
    const results = searchIndex(index, 'permesso G');
    expect(results[0]).toMatchObject({ id: 'permesso-g', language: 'it', url: `${S}/articoli-frontaliere/permesso-g-guida/`, section: 'blog' });
    expect(new Set(results.map((r: { id: string }) => r.id)).size).toBe(results.length);
    expect(results[0].alternates).toEqual({
      en: `${S}/en/cross-border-articles/g-permit-guide/`,
      de: `${S}/de/grenzgaenger-artikel/g-bewilligung/`,
      fr: `${S}/fr/articles-frontalier/permis-g-guide/`,
    });
  });

  it('answers in the language of the query, and the lang filter keeps only that language', () => {
    expect(searchIndex(index, 'Quellensteuer Tessin')[0]).toMatchObject({ id: 'imposta-fonte', language: 'de' });
    expect(searchIndex(index, 'health insurance Vaud')[0]).toMatchObject({ id: 'lamal-vaud', language: 'en', section: 'swiss' });
    const fr = searchIndex(index, 'permis G frontalier', { lang: 'fr' });
    expect(fr.map((r: { language: string }) => r.language)).toEqual(['fr']);
  });

  it('returns nothing for words the corpus does not contain or a query of function words only', () => {
    expect(searchIndex(index, 'xylofono')).toEqual([]);
    expect(searchIndex(index, 'il la di')).toEqual([]);
  });
});

describe('HTTP', () => {
  it('answers 404 everywhere when the kill switch is not "on"', async () => {
    const response = await handleRequest(new Request(`${S}${SEARCH_PATH}?q=permesso`), {}, {}, { cache: null, fetchImpl: fakeFetch() });
    expect(response.status).toBe(404);
  });

  it('GET ?q= returns Markdown results, never indexable, open to any origin', async () => {
    const { response } = call(`${SEARCH_PATH}?q=permesso+G`);
    const res = await response;
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    const body = await res.text();
    expect(body).toMatch(/^# Search results: permesso G\n/);
    expect(body).toContain('## 1. Permesso G: la guida per il frontaliere');
    expect(body).toContain(`- URL: ${S}/articoli-frontaliere/permesso-g-guida/`);
    expect(body).toContain('Published: 2026-03-01 · Updated: 2026-11-02');
  });

  it('QUERY takes the query as text/plain or as JSON, with the same options as GET', async () => {
    const text = await (await call(SEARCH_PATH, { method: 'QUERY', headers: { 'Content-Type': 'text/plain' }, body: 'Quellensteuer' }).response).text();
    expect(text).toContain('## 1. Quellensteuer im Tessin');
    const res = await call(SEARCH_PATH, {
      method: 'QUERY',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: 'permis G', lang: 'fr', format: 'json' }),
    }).response;
    expect(res.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    const json = await res.json();
    expect(json).toMatchObject({ query: 'permis G', lang: 'fr', count: 1 });
    expect(json.results[0]).toMatchObject({ rank: 1, id: 'permesso-g', language: 'fr' });
  });

  it('serves JSON on Accept: application/json and usage on a bare GET', async () => {
    const res = await call(`${SEARCH_PATH}?q=tax`, { headers: { Accept: 'application/json' } }).response;
    expect((await res.json()).results[0].id).toBe('imposta-fonte');
    const usage = await call(SEARCH_PATH).response;
    expect(usage.status).toBe(200);
    expect(await usage.text()).toContain(`GET ${S}${SEARCH_PATH}?q={query}`);
  });

  it.each([
    ['empty query', `${SEARCH_PATH}?q=%20`, {}, 400],
    ['query too long', `${SEARCH_PATH}?q=${'a'.repeat(MAX_QUERY_CHARS + 1)}`, {}, 400],
    ['unknown lang', `${SEARCH_PATH}?q=tax&lang=es`, {}, 400],
    ['QUERY without a query', SEARCH_PATH, { method: 'QUERY', headers: { 'Content-Type': 'application/json' }, body: '{}' }, 400],
    ['QUERY with broken JSON', SEARCH_PATH, { method: 'QUERY', headers: { 'Content-Type': 'application/json' }, body: '{q' }, 400],
    ['QUERY body over 2 KB', SEARCH_PATH, { method: 'QUERY', body: 'x'.repeat(4096) }, 400],
    ['POST', SEARCH_PATH, { method: 'POST', body: 'q' }, 405],
    ['another path', '/.well-known/search-else', {}, 404],
  ])('%s → %i', async (_name, path, init, status) => {
    const res = await call(path, init as RequestInit).response;
    expect(res.status).toBe(status);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('answers the CORS preflight and serves the OpenSearch description', async () => {
    const pre = await call(SEARCH_PATH, { method: 'OPTIONS' }).response;
    expect(pre.status).toBe(204);
    expect(pre.headers.get('Access-Control-Allow-Methods')).toContain('QUERY');
    const os = await call(OPENSEARCH_PATH).response;
    expect(os.headers.get('Content-Type')).toBe('application/opensearchdescription+xml; charset=utf-8');
    expect(await os.text()).toContain(`template="${S}${SEARCH_PATH}?q={searchTerms}"`);
  });

  it('throttles one client looping on the endpoint, not the others', async () => {
    const fetchImpl = fakeFetch();
    for (let i = 0; i < RATE_LIMIT_MAX; i++) expect((await call(`${SEARCH_PATH}?q=g`, {}, { fetchImpl }).response).status).toBe(200);
    const blocked = await call(`${SEARCH_PATH}?q=g`, {}, { fetchImpl }).response;
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBe('60');
    expect((await call(`${SEARCH_PATH}?q=g`, { ip: '198.51.100.9' }, { fetchImpl }).response).status).toBe(200);
  });
});

describe('index lifecycle', () => {
  it('a source down means 503 with Retry-After, and no new download for REFRESH_RETRY_MS', async () => {
    let now = 1_000_000;
    const fetchImpl = fakeFetch({ [`${CDN_EDGE}/articles-api/meta-de.json`]: 503 });
    const first = await call(`${SEARCH_PATH}?q=g`, {}, { fetchImpl, now: () => now }).response;
    expect(first.status).toBe(503);
    expect(first.headers.get('Retry-After')).toBe('120');
    const downloads = fetchImpl.seen.length;
    now += REFRESH_RETRY_MS - 1;
    expect((await call(`${SEARCH_PATH}?q=g`, {}, { fetchImpl, now: () => now }).response).status).toBe(503);
    expect(fetchImpl.seen.length).toBe(downloads);
  });

  it('a cold isolate reads the shared Cache API copy instead of downloading the sources', async () => {
    const cache = fakeCache();
    const now = () => 5_000_000;
    await call(`${SEARCH_PATH}?q=g`, {}, { fetchImpl: fakeFetch(), cache, now }).response;
    expect(cache.store.has(INDEX_CACHE_KEY)).toBe(true);
    resetAgentSearchStateForTests();
    const fetchImpl = fakeFetch();
    const res = await call(`${SEARCH_PATH}?q=tredicesima`, {}, { fetchImpl, cache, now }).response;
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Imposta alla fonte in Ticino');
    expect(fetchImpl.seen).toEqual([]);
  });

  it('a stale index keeps answering while one background refresh runs', async () => {
    let now = 10_000_000;
    const fetchImpl = fakeFetch();
    await call(`${SEARCH_PATH}?q=g`, {}, { fetchImpl, now: () => now }).response;
    const builds = fetchImpl.seen.length;
    now += INDEX_MAX_AGE_MS + 1;
    const { response, waits } = call(`${SEARCH_PATH}?q=vaud`, {}, { fetchImpl, now: () => now });
    expect((await response).status).toBe(200);
    expect(waits).toHaveLength(1);
    await Promise.all(waits);
    expect(fetchImpl.seen.length).toBe(builds * 2);
    // The refreshed index is fresh again: no further background work.
    const after = call(`${SEARCH_PATH}?q=vaud`, {}, { fetchImpl, now: () => now });
    expect((await after.response).status).toBe(200);
    expect(after.waits).toHaveLength(0);
    expect(fetchImpl.seen.length).toBe(builds * 2);
  });
});

describe('deploy contract', () => {
  const toml = readFileSync(new URL('../infra/cloudflare-agent-search/wrangler.toml', import.meta.url), 'utf8');

  it('routes exactly the paths the Worker answers, and ships switched on', () => {
    expect(toml).toContain(`pattern = "frontaliereticino.ch${SEARCH_PATH}*"`);
    expect(toml).toContain(`pattern = "frontaliereticino.ch${OPENSEARCH_PATH}*"`);
    expect(toml).toMatch(/^AGENT_SEARCH_ENABLED = "on"$/m);
  });

  it('binds no paid product: no AI, Vectorize, KV, D1 or R2 binding', () => {
    expect(toml).not.toMatch(/^\s*\[+\s*(ai|vectorize|kv_namespaces|d1_databases|r2_buckets|browser)\b/m);
  });
});
