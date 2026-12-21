/**
 * The site's own agent search endpoint (infra/cloudflare-agent-search): a free
 * stand-in for Cloudflare's paid "Search for Agents". The fixtures mimic the
 * real sources (article sitemaps with hreflang alternates, slugs.json reverse
 * maps, meta-<locale>.json, articles.json, the per-language canton sitemaps,
 * the glossary and guides pages' <head>) at a size a reader can check by eye.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import * as worker from '../infra/cloudflare-agent-search/agent-search.js';

const {
  AGENT_SEARCH_USER_AGENT,
  CANTON_ARTICLES_URL,
  CDN_EDGE,
  INDEX_CACHE_KEY,
  INDEX_MAX_AGE_MS,
  MAX_OPEN_SOURCES,
  PARTIAL_INDEX_MAX_AGE_MS,
  MAX_QUERY_CHARS,
  OPENSEARCH_PATH,
  RATE_LIMIT_MAX,
  REFRESH_RETRY_MS,
  SEARCH_PATH,
  SITE_ORIGIN,
  PAGE_SOURCES,
  buildIndex,
  cantonMetaUrl,
  cantonSectionsOf,
  cantonSitemapUrl,
  fetchSourcesAndBuild,
  handleRequest,
  hydrateIndex,
  indexCacheResponse,
  indexJsonChunks,
  parseArticleSitemap,
  parsePageHead,
  resetAgentSearchStateForTests,
  reverseSlugs,
  searchIndex,
  sectionLabel,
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
  cantons: {
    'canton-ti': {
      'ticino-carburanti-dicembre': {
        it: 'carburanti-dicembre', en: 'fuel-december', de: 'treibstoff-dezember', fr: 'carburants-decembre',
      },
    },
    // Not a canton section name: never fetched.
    'Canton TI!': { x: { it: 'x' } },
  },
};

// The canton sitemaps list every language version as its own <url>, each with
// the same alternates; the canton hub pages are listed too and have no slug.
const TI_ARTICLE = {
  it: `${S}/articoli-ticino/carburanti-dicembre/`,
  en: `${S}/en/ticino-articles/fuel-december/`,
  de: `${S}/de/tessin-artikel/treibstoff-dezember/`,
  fr: `${S}/fr/articles-tessin/carburants-decembre/`,
};
const TI_HUB = { it: `${S}/articoli-ticino/carburanti/`, en: `${S}/en/ticino-articles/fuel/` };
const CANTON_TI_SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${[TI_ARTICLE, TI_HUB].flatMap((page) => Object.values(page).map((loc) => `  <url>
    <loc>${loc}</loc>
${Object.entries(page).map(([l, href]) => `    <xhtml:link rel="alternate" hreflang="${l}" href="${href}" />`).join('\n')}
    <xhtml:link rel="alternate" hreflang="x-default" href="${page.it}" />
  </url>`)).join('\n')}
</urlset>
`;
const CANTON_ARTICLES = [
  { id: 'ticino-carburanti-dicembre', section: 'canton-ti', date: '2026-12-10T07:00:00.000Z', updatedAt: '2026-12-12' },
  { id: 'altrove', section: 'canton-zh', date: '2026-12-01' },
];

// Glossary and guides: the sitemap lists the pages, each page's <head> gives title and description.
const GLOSSARY_SITEMAP = sitemap([
  { it: `${S}/glossario-frontaliere/tredicesima/`, en: `${S}/en/cross-border-glossary/tredicesima/` },
  { it: `${S}/glossario-frontaliere/termine-nascosto/` },
  { it: `${S}/glossario-frontaliere/ponte/` },
]);
const GUIDES_SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${S}/guides/permesso-g-vantaggi-svantaggi/</loc></url>
  <url><loc>${S}/guides/permesso-g-vantaggi-svantaggi.pdf</loc></url>
</urlset>
`;
const page = (head: string) => `<!doctype html><html lang="it"><head><meta charset="utf-8">${head}</head><body>${'<p>corpo</p>'.repeat(2000)}</body></html>`;
const PAGES: Record<string, string> = {
  [`${S}/glossario-frontaliere/tredicesima/`]: page(
    `<title>Tredicesima (Glossario) | Frontaliere Ticino</title>` +
    `<meta name="description" content="Mensilit&agrave; aggiuntiva &amp; obbligatoria se prevista dal CCL: 1/12 dello stipendio">` +
    `<link rel="canonical" href="${S}/glossario-frontaliere/tredicesima/">`,
  ),
  [`${S}/en/cross-border-glossary/tredicesima/`]: page(
    `<title>13th month salary (Glossary) | Frontaliere Ticino</title>` +
    `<meta content='Additional monthly salary paid in December.' name='description'>` +
    `<link href="${S}/en/cross-border-glossary/tredicesima" rel="canonical">`,
  ),
  [`${S}/glossario-frontaliere/termine-nascosto/`]: page(
    `<title>Nascosto | Frontaliere Ticino</title><meta name="robots" content="noindex, follow">`,
  ),
  [`${S}/glossario-frontaliere/ponte/`]: page(
    `<title>Ponte | Frontaliere Ticino</title><link rel="canonical" href="${S}/glossario-frontaliere/tredicesima/">`,
  ),
  [`${S}/guides/permesso-g-vantaggi-svantaggi/`]: page(
    `<title>Permesso G: vantaggi e svantaggi | Frontaliere Ticino</title>` +
    `<meta name="description" content="Guida al permesso G per frontalieri: diritti, tasse, limiti.">`,
  ),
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

const CANTON_META = {
  it: meta({ 'ticino-carburanti-dicembre': ['Carburanti in Ticino a dicembre', 'Benzina e diesel alla pompa nel Mendrisiotto.'] }),
  en: meta({ 'ticino-carburanti-dicembre': ['Fuel in Ticino in December', 'Petrol and diesel prices at the pump.'] }),
  de: meta({ 'ticino-carburanti-dicembre': ['Treibstoff im Tessin im Dezember', 'Benzin- und Dieselpreise.'] }),
  // No French title: the French URL is listed, but that language is not indexed.
  fr: {},
};

const SOURCES: Record<string, unknown> = {
  [`${CDN_EDGE}/articles-api/slugs.json`]: SLUGS,
  [`${CDN_EDGE}/sitemap-blog.xml`]: BLOG_SITEMAP,
  [`${CDN_EDGE}/sitemap-blog-ch.xml`]: SWISS_SITEMAP,
  [`${CDN_EDGE}/articles-api/articles.json`]: BLOG_ARTICLES,
  [`${CDN_EDGE}/articles-api/swiss-articles.json`]: SWISS_ARTICLES,
  ...Object.fromEntries(Object.entries(BLOG_META).map(([l, m]) => [`${CDN_EDGE}/articles-api/meta-${l}.json`, m])),
  ...Object.fromEntries(Object.entries(SWISS_META).map(([l, m]) => [`${CDN_EDGE}/articles-api/meta-ch-${l}.json`, m])),
  [`${CDN_EDGE}/articles-api/canton-articles.json`]: CANTON_ARTICLES,
  [`${CDN_EDGE}/articles-api/sitemap-articles-canton-ti.xml`]: CANTON_TI_SITEMAP,
  ...Object.fromEntries(Object.entries(CANTON_META).map(([l, m]) => [`${CDN_EDGE}/articles-api/meta-canton-${l}.json`, m])),
  [`${S}/sitemap-glossario.xml`]: GLOSSARY_SITEMAP,
  [`${S}/sitemap-guides.xml`]: GUIDES_SITEMAP,
  ...PAGES,
};

// Like the site's router (live, 2026-12-21): no User-Agent, 403. The CDN lets
// it through, but every source download sends the Worker's own anyway.
const withoutUserAgent = (init?: RequestInit) => !new Headers(init?.headers).get('User-Agent');

function fakeFetch(overrides: Record<string, number> = {}) {
  const seen: string[] = [];
  const fn = async (input: string, init?: RequestInit) => {
    const url = String(input);
    seen.push(url);
    if (withoutUserAgent(init)) return new Response('forbidden', { status: 403 });
    if (overrides[url]) return new Response('nope', { status: overrides[url] });
    if (!(url in SOURCES)) return new Response('missing', { status: 404 });
    const body = SOURCES[url];
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 });
  };
  return Object.assign(fn, { seen });
}

/**
 * Like fakeFetch, but counts the downloads started and not yet consumed: a
 * body counts as consumed once its stream is read to the end or cancelled
 * (the page heads are cancelled after </head>). `extra` adds or replaces
 * sources, `missing` removes some (they answer 404).
 */
function countingFetch(extra: Record<string, unknown> = {}, missing: string[] = []) {
  const state = { open: 0, maxOpen: 0, calls: 0 };
  const all: Record<string, unknown> = { ...SOURCES, ...extra };
  for (const url of missing) delete all[url];
  const fn = async (input: string, init?: RequestInit) => {
    const url = String(input);
    state.calls += 1;
    state.open += 1;
    state.maxOpen = Math.max(state.maxOpen, state.open);
    const found = url in all;
    const raw = found ? (typeof all[url] === 'string' ? (all[url] as string) : JSON.stringify(all[url])) : 'missing';
    let closed = false;
    const close = () => {
      if (!closed) {
        closed = true;
        state.open -= 1;
      }
    };
    let sent = false;
    const body = new ReadableStream({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(new TextEncoder().encode(raw));
        } else {
          controller.close();
          close();
        }
      },
      cancel() {
        close();
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return new Response(body, { status: withoutUserAgent(init) ? 403 : found ? 200 : 404 });
  };
  return Object.assign(fn, { state });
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

describe('canton articles, glossary and guides', () => {
  const build = (fetchImpl = fakeFetch()) => fetchSourcesAndBuild({ fetchImpl, now: Date.UTC(2026, 11, 21), minArticles: 1 });

  it('takes the Italian URL from the hreflang="it" alternate, so every per-language <url> names the same article', () => {
    const entries = parseArticleSitemap(CANTON_TI_SITEMAP);
    expect(entries).toHaveLength(6);
    expect(entries.slice(0, 4).every((e: Record<string, string>) => e.it === TI_ARTICLE.it && e.fr === TI_ARTICLE.fr)).toBe(true);
  });

  it('reads the canton sections and their Italian slugs from slugs.json, and nothing else', () => {
    expect(cantonSectionsOf(SLUGS)).toEqual(['canton-ti']);
    expect(cantonSectionsOf({})).toEqual([]);
    expect(reverseSlugs(SLUGS, 'canton-ti')).toEqual({ 'carburanti-dicembre': 'ticino-carburanti-dicembre' });
    expect(reverseSlugs(SLUGS, 'blog')).toBe(SLUGS.blogReverse.it);
    expect(reverseSlugs(SLUGS, 'canton-zz')).toEqual({});
  });

  it('indexes a canton article once, with its dates and its URL in every language that has a title', async () => {
    const index = await build();
    const rows = index.articles.filter((a: unknown[]) => a[0] === 'canton-ti');
    expect(rows).toEqual([['canton-ti', 'ticino-carburanti-dicembre', '2026-12-10T07:00:00.000Z', '2026-12-12', TI_ARTICLE.it, TI_ARTICLE.en, TI_ARTICLE.de, TI_ARTICLE.fr]]);
    const articleIdx = index.articles.indexOf(rows[0]);
    expect(index.docs.filter((d: unknown[]) => d[0] === articleIdx).map((d: unknown[]) => d[1])).toEqual([0, 1, 2]);
    const hit = searchIndex(hydrateIndex(index), 'Treibstoff Tessin Dezember')[0];
    expect(hit).toMatchObject({ section: 'canton-ti', language: 'de', url: TI_ARTICLE.de, published: '2026-12-10T07:00:00.000Z' });
  });

  it('indexes glossary and guide pages from their <head>, and skips noindex, non-canonical and non-HTML entries', async () => {
    const fetchImpl = fakeFetch();
    const index = hydrateIndex(await build(fetchImpl));
    const term = searchIndex(index, 'tredicesima mensilità')[0];
    expect(term).toMatchObject({
      section: 'glossary',
      id: 'tredicesima',
      language: 'it',
      title: 'Tredicesima (Glossario)',
      excerpt: 'Mensilità aggiuntiva & obbligatoria se prevista dal CCL: 1/12 dello stipendio',
      published: '',
      alternates: { en: `${S}/en/cross-border-glossary/tredicesima/` },
    });
    expect(searchIndex(index, 'additional monthly salary December')[0]).toMatchObject({ section: 'glossary', language: 'en', title: '13th month salary (Glossary)' });
    expect(searchIndex(index, 'permesso G diritti limiti')[0]).toMatchObject({ section: 'guides', url: `${S}/guides/permesso-g-vantaggi-svantaggi/` });
    expect(searchIndex(index, 'nascosto')).toEqual([]);
    expect(searchIndex(index, 'ponte')).toEqual([]);
    expect(fetchImpl.seen.some((url: string) => url.endsWith('.pdf'))).toBe(false);
  });

  it('labels each result with what it is', async () => {
    expect(sectionLabel('blog')).toBe('article (cross-border workers)');
    expect(sectionLabel('canton-ti')).toBe('article (canton TI)');
    expect(sectionLabel('glossary')).toBe('glossary term');
    expect(sectionLabel('guides')).toBe('guide');
    const body = await (await call(`${SEARCH_PATH}?q=tredicesima`).response).text();
    expect(body).toContain('- Language: it · Type: glossary term · Score:');
  });

  it('tolerates a page that does not answer; when most pages fail it indexes the articles alone, as a partial index', async () => {
    const one = fakeFetch({ [`${S}/guides/permesso-g-vantaggi-svantaggi/`]: 500 });
    const index = hydrateIndex(await build(one));
    expect(index.partial).toBeUndefined();
    expect(searchIndex(index, 'tredicesima')[0].section).toBe('glossary');
    // 1 of 5 lost, 2 left out on purpose (noindex, canonical elsewhere): 4 answered, the build stands.
    expect(searchIndex(index, 'vantaggi svantaggi')).toEqual([]);
    const all = fakeFetch(Object.fromEntries(Object.keys(PAGES).map((url) => [url, 503])));
    const partial = await build(all);
    expect(partial.partial).toBe(true);
    expect(partial.articles.some((a: unknown[]) => a[0] === 'glossary' || a[0] === 'guides')).toBe(false);
    expect(searchIndex(hydrateIndex(partial), 'permesso G')[0]).toMatchObject({ id: 'permesso-g', section: 'blog' });
    expect(indexCacheResponse(partial).headers.get('Cache-Control')).toBe(`public, max-age=${PARTIAL_INDEX_MAX_AGE_MS / 1000}`);
    expect(indexCacheResponse(await build()).headers.get('Cache-Control')).toBe(`public, max-age=${INDEX_MAX_AGE_MS / 1000}`);
  });

  it('sends its User-Agent on every download: the site answers 403 without one (deploy 50816351127)', async () => {
    const agents: Array<string | null> = [];
    const base = fakeFetch();
    const fetchImpl = Object.assign(async (input: string, init?: RequestInit) => {
      agents.push(new Headers(init?.headers).get('User-Agent'));
      return base(input, init);
    }, { seen: base.seen });
    const index = await build(fetchImpl);
    expect(index.partial).toBeUndefined();
    expect(agents.length).toBe(base.seen.length);
    expect(new Set(agents)).toEqual(new Set([AGENT_SEARCH_USER_AGENT]));
  });

  it('downloads in phases, each read in the order it started (an invocation keeps six connections open)', async () => {
    const fetchImpl = fakeFetch();
    await build(fetchImpl);
    const at = (url: string) => fetchImpl.seen.indexOf(url);
    expect(at(CANTON_ARTICLES_URL)).toBeLessThan(at(cantonSitemapUrl('canton-ti')));
    expect(at(cantonSitemapUrl('canton-ti'))).toBeLessThan(at(`${CDN_EDGE}/articles-api/meta-it.json`));
    expect(at(cantonMetaUrl('fr'))).toBeLessThan(at(PAGE_SOURCES[0].sitemap));
    expect(at(PAGE_SOURCES[1].sitemap)).toBeLessThan(at(`${S}/glossario-frontaliere/tredicesima/`));
    expect(fetchImpl.seen.filter((url: string) => url.includes('sitemap-articles-'))).toEqual([cantonSitemapUrl('canton-ti')]);
  });

  it('never has more than six downloads started and unread, with 24 canton sitemaps and 12 meta files', async () => {
    const codes = ['ag', 'ai', 'ar', 'be', 'bl', 'bs', 'fr', 'ge', 'gl', 'gr', 'ju', 'lu', 'ne', 'nw', 'ow', 'sg', 'sh', 'so', 'sz', 'tg', 'ur', 'vd', 'vs'];
    const cantons: Record<string, unknown> = { ...SLUGS.cantons };
    const extra: Record<string, unknown> = {};
    for (const code of codes) {
      cantons[`canton-${code}`] = {};
      extra[cantonSitemapUrl(`canton-${code}`)] = '<?xml version="1.0"?><urlset></urlset>';
    }
    extra[`${CDN_EDGE}/articles-api/slugs.json`] = { ...SLUGS, cantons };
    const fetchImpl = countingFetch(extra);
    const index = await fetchSourcesAndBuild({ fetchImpl, now: 1, minArticles: 1 });
    expect(index.articles.some((a: unknown[]) => a[0] === 'canton-ti')).toBe(true);
    // 6 + 24 canton sitemaps + 12 meta + 2 page sitemaps + 5 page heads
    expect(fetchImpl.state.calls).toBe(49);
    expect(fetchImpl.state.maxOpen).toBe(MAX_OPEN_SOURCES);
    expect(fetchImpl.state.open).toBe(0);
  });

  it('treats a page sitemap that answers but lists no page as a broken source: partial index, no connection left open', async () => {
    const fetchImpl = countingFetch({ [PAGE_SOURCES[0].sitemap]: '<?xml version="1.0"?><urlset></urlset>' });
    const index = await fetchSourcesAndBuild({ fetchImpl, now: 1, minArticles: 1 });
    expect(index.partial).toBe(true);
    expect(fetchImpl.state.open).toBe(0);
    const failing = countingFetch({}, [PAGE_SOURCES[0].sitemap]);
    expect((await fetchSourcesAndBuild({ fetchImpl: failing, now: 1, minArticles: 1 })).partial).toBe(true);
    // The guides sitemap was started next to the failed one: it is read anyway, never left holding a connection.
    expect(failing.state.open).toBe(0);
  });

  it('reads title and description whatever the attribute order and quoting, and drops the site suffix', () => {
    const url = `${S}/x/`;
    expect(parsePageHead(`<title> A &amp; B &#8211; c | Frontaliere Ticino </title><meta content="D &quot;e&quot;" name="description">`, url))
      .toEqual({ title: 'A & B – c', excerpt: 'D "e"' });
    expect(parsePageHead('<title>&Agrave; &agrave; &Eacute;t&eacute; &uuml;ber &ccedil;a &szlig; &rsquo;</title>', url)?.title).toBe('À à Été über ça ß ’');
    expect(parsePageHead('<title></title>', url)).toBeNull();
    expect(parsePageHead(`<title>T</title><meta name='robots' content='NOINDEX'>`, url)).toBeNull();
    expect(parsePageHead(`<title>T</title><link rel="canonical" href="${S}/x">`, url)).toEqual({ title: 'T', excerpt: '' });
  });
});

describe('Cache API copy', () => {
  it('is ASCII-only JSON in pieces, and reads back to the very same index', async () => {
    const data = { v: 2, builtAt: 1, name: 'Grenzgänger — “à” 😀', rows: Array.from({ length: 4500 }, (_, i) => [i, `Titolo ${i} — l’articolo`]), empty: [] };
    const pieces = [...indexJsonChunks(data, 1000)];
    expect(pieces.length).toBeGreaterThan(6);
    const text = pieces.join('');
    expect(/^[\x00-\x7f]*$/.test(text)).toBe(true);
    expect(JSON.parse(text)).toEqual(data);
    const response = indexCacheResponse(data);
    expect(response.headers.get('Content-Type')).toBe('application/json');
    expect(await response.json()).toEqual(data);
  });

  it('round-trips a real index through the streamed response', async () => {
    const index = await fetchSourcesAndBuild({ fetchImpl: fakeFetch(), now: 7, minArticles: 1 });
    const again = hydrateIndex(await indexCacheResponse(index).json());
    expect(searchIndex(again, 'carburanti dicembre')).toEqual(searchIndex(hydrateIndex(index), 'carburanti dicembre'));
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
