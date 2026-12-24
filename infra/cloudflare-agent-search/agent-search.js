/**
 * frontaliere-agent-search — the site's own "Search for Agents" endpoint.
 *
 * Cloudflare's managed Search for Agents (AI Search) bills ingestion past
 * 5M tokens/month and every query past 1,000/month with no cap, and the Free
 * zone has no spare rate-limiting or firewall slot to bound it. The owner's
 * rule (2026-12-21) is "no additional spend", so the same convention — the
 * `agent:*` meta tags pointing at `/.well-known/search?q={query}` — is served
 * here instead, from data the site already publishes:
 *
 *   - sitemap-blog.xml / sitemap-blog-ch.xml (CDN edge copies): the articles
 *     the site lists, with their live URL in every language (hreflang);
 *   - articles-api slugs.json: Italian slug -> article id;
 *   - articles-api meta-<locale>.json / meta-ch-<locale>.json: title and
 *     excerpt per article per language;
 *   - articles-api articles.json / swiss-articles.json: publication dates;
 *   - the canton articles: one sitemap per canton section
 *     (articles-api sitemap-articles-canton-<code>.xml, sections read from
 *     slugs.json `cantons`), canton-articles.json and meta-canton-<locale>.json;
 *   - glossary and guides: sitemap-glossario.xml and sitemap-guides.xml list
 *     the pages and their language versions; title and meta description are
 *     read from each page's own <head>, the text visitors and crawlers get;
 *   - the pages that DO something (calculators, border crossings, comparators,
 *     premiums, FAQ, job hubs): site-pages.js, read from the live site once per
 *     deploy by scripts/agent-search-site-pages.mjs, so a build fetches none.
 *
 * The index is BM25 over title + excerpt, built in this isolate at most once
 * per INDEX_MAX_AGE_MS and shared through the Cache API, so a cold isolate
 * parses a serialized copy instead of rebuilding. No paid product is called
 * (no AI Search, Workers AI or Vectorize): the marginal cost is the Worker
 * request and a fraction of a millisecond of CPU per query.
 *
 * Its own Worker (routes `/.well-known/search*` and `/opensearch.xml`, more
 * specific than the router's `/*`) keeps the index out of the router isolate
 * and gives clean per-script usage numbers for the cost monitor
 * (scripts/agent-search-usage-check.mjs).
 */

import { SITE_PAGES } from './site-pages.js';

export const SITE_ORIGIN = 'https://frontaliereticino.ch';
export const SEARCH_PATH = '/.well-known/search';
export const OPENSEARCH_PATH = '/opensearch.xml';
export const CDN_EDGE = 'https://cdn.frontaliereticino.ch/edge';
export const LOCALES = Object.freeze(['it', 'en', 'de', 'fr']);
export const SECTIONS = Object.freeze([
  Object.freeze({
    key: 'blog',
    label: 'cross-border workers',
    sitemap: `${CDN_EDGE}/sitemap-blog.xml`,
    articles: `${CDN_EDGE}/articles-api/articles.json`,
    reverse: 'blogReverse',
    meta: (locale) => `${CDN_EDGE}/articles-api/meta-${locale}.json`,
  }),
  Object.freeze({
    key: 'swiss',
    label: 'Switzerland',
    sitemap: `${CDN_EDGE}/sitemap-blog-ch.xml`,
    articles: `${CDN_EDGE}/articles-api/swiss-articles.json`,
    reverse: 'swissReverse',
    meta: (locale) => `${CDN_EDGE}/articles-api/meta-ch-${locale}.json`,
  }),
]);
export const SLUGS_URL = `${CDN_EDGE}/articles-api/slugs.json`;

/** Canton articles: one sitemap per section listed in slugs.json `cantons`, one meta file per language for all. */
export const CANTON_ARTICLES_URL = `${CDN_EDGE}/articles-api/canton-articles.json`;
export const cantonSitemapUrl = (section) => `${CDN_EDGE}/articles-api/sitemap-articles-${section}.xml`;
export const cantonMetaUrl = (locale) => `${CDN_EDGE}/articles-api/meta-canton-${locale}.json`;
const CANTON_SECTION_RX = /^canton-[a-z]{2,20}$/;

/** Site pages indexed from their own <head>: the sitemap lists them, the page gives title and description. */
export const PAGE_SOURCES = Object.freeze([
  Object.freeze({ key: 'glossary', label: 'glossary term', sitemap: `${SITE_ORIGIN}/sitemap-glossario.xml` }),
  Object.freeze({ key: 'guides', label: 'guide', sitemap: `${SITE_ORIGIN}/sitemap-guides.xml` }),
]);
/**
 * Kinds of page in site-pages.js. `boost`: on equal words the page that does
 * the thing comes before the article that talks about it.
 */
export const SITE_PAGE_KINDS = Object.freeze({
  tool: Object.freeze({ label: 'calculator or tool', boost: 1.35 }),
  border: Object.freeze({ label: 'live border wait times', boost: 1.35 }),
  premiums: Object.freeze({ label: 'health insurance premiums', boost: 1.2 }),
  faq: Object.freeze({ label: 'answer', boost: 1 }),
  jobs: Object.freeze({ label: 'job listings', boost: 1.35 }),
  // "lavoro ticino" asks for the listings of the canton, not for one trade or for last April's report.
  jobHub: Object.freeze({ label: 'job listings of the canton', boost: 1.6 }),
  jobMarket: Object.freeze({ label: 'job market report', boost: 1.1 }),
});
/** Page fetches run alone (no other download open), so they may use all six connections of an invocation. */
export const PAGE_FETCH_CONCURRENCY = 6;
export const PAGE_HEAD_MAX_BYTES = 64 * 1024;
/** Below this share of readable pages the build is treated as truncated, like a missing source. */
export const PAGE_MIN_SUCCESS_SHARE = 0.5;
export const AGENT_SEARCH_USER_AGENT = 'frontaliere-agent-search/1.0 (+https://frontaliereticino.ch/.well-known/search)';

export const MAX_QUERY_CHARS = 200;
export const MAX_BODY_BYTES = 2048;
export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 10;
export const INDEX_MAX_AGE_MS = 6 * 60 * 60 * 1000;
/** An index built without the glossary and guides pages is rebuilt sooner. */
export const PARTIAL_INDEX_MAX_AGE_MS = 30 * 60 * 1000;
export const RESULT_CACHE_SECONDS = 3600;
export const SOURCE_CACHE_SECONDS = 1800;
export const SOURCE_TIMEOUT_MS = 15_000;
/** A rebuilt index below this many articles is a truncated source set, not the corpus. */
export const MIN_INDEXED_ARTICLES = 1000;
export const RATE_LIMIT_WINDOW_MS = 60_000;
export const RATE_LIMIT_MAX = 60;
export const INDEX_FORMAT_VERSION = 3;
/** Cache API key of the serialized index. Under the search path, so only this Worker ever sees it. */
export const INDEX_CACHE_KEY = `${SITE_ORIGIN}${SEARCH_PATH}/__index-v${INDEX_FORMAT_VERSION}`;

const BM25_K1 = 1.2;
const BM25_B = 0.75;

// Function words of the four site languages, after normalization (no accents).
// Single letters that carry meaning here (permit G, B, L, C) are kept.
const STOPWORDS = new Set([
  // it
  'a', 'e', 'ed', 'i', 'o', 'il', 'lo', 'la', 'gli', 'le', 'un', 'uno', 'una', 'di', 'da', 'in', 'con', 'su',
  'per', 'tra', 'fra', 'del', 'dello', 'della', 'dei', 'degli', 'delle', 'al', 'allo', 'alla', 'ai', 'agli',
  'alle', 'dal', 'dalla', 'dai', 'nel', 'nella', 'nei', 'nelle', 'sul', 'sulla', 'che', 'non', 'come', 'cosa',
  'chi', 'dove', 'quando', 'sono', 'si', 'ci', 'mi', 'ti',
  // en
  'the', 'an', 'of', 'to', 'for', 'and', 'or', 'on', 'with', 'by', 'is', 'are', 'what', 'how', 'do', 'does',
  'at', 'from', 'it', 'my', 'can',
  // de
  'der', 'die', 'das', 'den', 'dem', 'des', 'und', 'oder', 'ein', 'eine', 'einen', 'im', 'zu', 'zum', 'zur',
  'mit', 'von', 'fur', 'auf', 'ist', 'sind', 'wie', 'was', 'bei',
  // fr
  'les', 'une', 'du', 'de', 'et', 'ou', 'en', 'au', 'aux', 'pour', 'sur', 'avec', 'est', 'sont', 'comment',
  'quel', 'quelle', 'que', 'qui', 'dans', 'par',
]);

const COMMON_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'X-Content-Type-Options': 'nosniff',
  // Result pages are generated per query: never index them (thin content).
  'X-Robots-Tag': 'noindex',
});

// ── Text ────────────────────────────────────────────────────────────────────

export function normalizeText(value) {
  return String(value ?? '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
}

/** Cheap language-agnostic folding: plural `s`, then a final vowel, on words of 5+ letters. */
export function stem(token) {
  let t = token;
  if (t.length >= 5 && t.endsWith('s') && !t.endsWith('ss')) t = t.slice(0, -1);
  if (t.length >= 5 && /[aeiou]$/.test(t)) t = t.slice(0, -1);
  return t;
}

export function tokenize(value) {
  const words = normalizeText(value).match(/[\p{L}\p{N}]+/gu) || [];
  const out = [];
  for (const word of words) {
    if (STOPWORDS.has(word)) continue;
    out.push(stem(word));
  }
  return out;
}

// ── Queries that name one page ──────────────────────────────────────────────

/**
 * «calcola stipendio netto frontaliere» asks for the calculator, but the title and description of that page
 * say little in three languages («Salary Calculator», «Gehaltsrechner»), and a guide or an article repeating
 * the query word for word outranks it on BM25. A query made only of these words, naming both a salary and the
 * act of computing it, puts the page first. One word outside the list (an amount, the thirteenth salary,
 * unemployment) means the question is narrower, and the ranking is left alone.
 */
const wordSet = (words) => new Set(tokenize(words));
export const INTENT_PAGES = Object.freeze([
  Object.freeze({
    url: `${SITE_ORIGIN}/calcola-stipendio/`,
    languages: Object.freeze({
      it: Object.freeze({
        salary: wordSet('stipendio salario retribuzione'),
        compute: wordSet('calcola calcolare calcolo calcolatore calcolatrice simula simulare simulatore simulazione'),
        context: wordSet('netto netta lordo frontaliere frontalieri svizzera svizzero ticino mio tuo online gratis 2026 2027'),
      }),
      en: Object.freeze({
        salary: wordSet('salary salaries wage wages pay'),
        compute: wordSet('calculate calculator calculation simulate simulator'),
        context: wordSet('net gross take home cross border worker workers frontier commuter switzerland swiss ticino your online free 2026 2027'),
      }),
      de: Object.freeze({
        salary: wordSet('gehalt lohn nettogehalt nettolohn gehaltsrechner lohnrechner nettolohnrechner nettogehaltsrechner'),
        compute: wordSet('berechnen berechnung rechner gehaltsrechner lohnrechner nettolohnrechner nettogehaltsrechner simulator'),
        context: wordSet('netto brutto grenzgänger grenzgaenger grenzgängerin schweiz schweizer tessin mein online kostenlos 2026 2027'),
      }),
      fr: Object.freeze({
        salary: wordSet('salaire salaires paie'),
        compute: wordSet('calculer calcul calculateur calculatrice simuler simulateur simulation'),
        context: wordSet('net brut frontalier frontaliers frontalière suisse tessin votre mon ligne gratuit 2026 2027'),
      }),
    }),
  }),
]);

/** The page a query names, with the language it is written in, or null. */
export function intentPage(query) {
  const terms = tokenize(query);
  if (!terms.length) return null;
  for (const { url, languages } of INTENT_PAGES) {
    for (const [language, { salary, compute, context }] of Object.entries(languages)) {
      const known = terms.every((term) => salary.has(term) || compute.has(term) || context.has(term));
      if (known && terms.some((term) => salary.has(term)) && terms.some((term) => compute.has(term))) return { url, language };
    }
  }
  return null;
}

// ── Sources ─────────────────────────────────────────────────────────────────

/**
 * A copy of `value` that owns its characters. A regex capture is a slice
 * pointing into its parent: a URL kept in the index would otherwise keep the
 * whole sitemap (a few MB) or page <head> it came from alive. Measured on the
 * real sources: 57 MB retained after a build without this, against 33 MB for
 * the same index re-read from JSON. The bytes go outside the heap and back,
 * which is the round-trip V8 cannot optimise into another slice.
 */
const ownEncoder = new TextEncoder();
const ownDecoder = new TextDecoder();
const own = (value) => (typeof value === 'string' && value.length >= 13 ? ownDecoder.decode(ownEncoder.encode(value)) : value);

const XML_ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
const decodeXml = (value) => value.replace(/&(?:amp|lt|gt|quot|apos);/g, (m) => XML_ENTITIES[m]);

/**
 * `<url>` entries of a sitemap: the live URL of the page in every language.
 * The Italian URL is the `hreflang="it"` alternate when there is one, else
 * the `<loc>`: the blog sitemaps list the Italian URL as `<loc>`, the canton
 * sitemaps list every language version as its own `<url>` with the same
 * alternates (the builder keeps one entry per article).
 */
export function parseArticleSitemap(xml) {
  const entries = [];
  for (const block of String(xml || '').matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = /<loc>\s*([^<\s]+)\s*<\/loc>/.exec(block[1])?.[1];
    if (!loc) continue;
    const urls = { it: decodeXml(loc) };
    for (const link of block[1].matchAll(/<xhtml:link\b[^>]*>/g)) {
      const lang = /\bhreflang="([^"]+)"/.exec(link[0])?.[1];
      const href = /\bhref="([^"]+)"/.exec(link[0])?.[1];
      if (href && LOCALES.includes(lang)) urls[lang] = decodeXml(href);
    }
    for (const lang of Object.keys(urls)) urls[lang] = own(urls[lang]);
    entries.push(urls);
  }
  return entries;
}

function lastPathSegment(url) {
  try {
    return new URL(url).pathname.split('/').filter(Boolean).pop() || null;
  } catch {
    return null;
  }
}

/**
 * Italian slug -> article id for one section: `blogReverse` / `swissReverse`
 * for the two article sections, the inverted `cantons[<section>]` map
 * (id -> slug per language) for a canton section.
 */
export function reverseSlugs(slugs, key) {
  const def = SECTIONS.find((s) => s.key === key);
  if (def) return slugs?.[def.reverse]?.it || {};
  const canton = slugs?.cantons?.[key];
  const reverse = {};
  if (!canton || typeof canton !== 'object') return reverse;
  for (const [id, bySlug] of Object.entries(canton)) {
    if (typeof bySlug?.it === 'string' && bySlug.it) reverse[bySlug.it] = id;
  }
  return reverse;
}

/** The canton sections slugs.json knows, in a stable order. */
export function cantonSectionsOf(slugs) {
  const cantons = slugs?.cantons;
  if (!cantons || typeof cantons !== 'object') return [];
  return Object.keys(cantons).filter((key) => CANTON_SECTION_RX.test(key)).sort();
}

/**
 * Incremental builder, fed one source at a time so that only one parsed
 * meta file (a few MB of objects) is alive at once: an isolate has 128 MB and
 * the finished index alone holds ~50 MB.
 *
 *   addSection(key, sitemapXml, reverse, articles) -> handle  (the articles the sitemap lists, once each)
 *   addLocale(handle, locale, meta)                           (their title + excerpt in one language)
 *   addPage(key, id, urls, texts)                             (a site page: title + description per language)
 *   finish({ builtAt, minArticles })                          -> serializable index
 */
export function createIndexBuilder() {
  const articles = [];
  const docs = [];
  const postings = new Map();
  let totalLength = 0;

  const addDoc = (articleIdx, localeIdx, title, excerpt) => {
    const tokens = tokenize(`${title} ${title} ${excerpt}`);
    const tf = new Map();
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
    const docIdx = docs.length;
    for (const [term, count] of tf) {
      let list = postings.get(term);
      if (!list) postings.set(term, (list = []));
      list.push(docIdx, count);
    }
    docs.push([articleIdx, localeIdx, title, excerpt, tokens.length]);
    totalLength += tokens.length;
  };

  return {
    addSection(key, sitemapXml, reverse, sectionArticles) {
      const dates = new Map((sectionArticles || []).map((a) => [a.id, a]));
      const handle = [];
      const seen = new Set();
      for (const urls of parseArticleSitemap(sitemapXml)) {
        const id = reverse?.[lastPathSegment(urls.it)];
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const dated = dates.get(id) || {};
        handle.push(articles.length);
        articles.push([key, id, dated.date || '', dated.updatedAt || '', ...LOCALES.map((l) => urls[l] || '')]);
      }
      return handle;
    },
    addLocale(handle, locale, meta) {
      const localeIdx = LOCALES.indexOf(locale);
      if (localeIdx < 0 || !meta) return;
      for (const articleIdx of handle) {
        const article = articles[articleIdx];
        const id = article[1];
        const title = meta[`blog.article.${id}.title`];
        if (!article[4 + localeIdx] || !title) continue;
        addDoc(articleIdx, localeIdx, title, meta[`blog.article.${id}.excerpt`] || '');
      }
    },
    addPage(key, id, urls, texts) {
      const present = LOCALES.map((l, i) => [l, i]).filter(([l]) => urls?.[l] && texts?.[l]?.title);
      if (!present.length) return;
      const articleIdx = articles.length;
      articles.push([key, id, '', '', ...LOCALES.map((l) => (texts?.[l]?.title && urls?.[l]) || '')]);
      for (const [l, i] of present) addDoc(articleIdx, i, texts[l].title, texts[l].excerpt || '');
    },
    /** Rows of site-pages.js: kind, then URL, title and description per language. */
    addSitePages(rows) {
      for (const [kind, urls, titles, excerpts] of rows) {
        const byLocale = (values) => Object.fromEntries(LOCALES.map((l, i) => [l, values[i]]).filter(([, value]) => value));
        const texts = Object.fromEntries(LOCALES.map((l, i) => [l, { title: titles[i], excerpt: excerpts[i] }]));
        this.addPage(kind, lastPathSegment(urls.find(Boolean)) || 'home', byLocale(urls), texts);
      }
    },
    finish({ builtAt, minArticles = MIN_INDEXED_ARTICLES, partial = false }) {
      const indexed = new Set(docs.map((d) => d[0])).size;
      if (indexed < minArticles) {
        throw new Error(`agent-search: ${indexed} articles indexed, below the ${minArticles} floor (truncated sources?)`);
      }
      return {
        v: INDEX_FORMAT_VERSION,
        builtAt,
        ...(partial ? { partial: true } : {}),
        indexedArticles: indexed,
        avgLen: docs.length ? totalLength / docs.length : 0,
        articles,
        docs,
        postings: [...postings],
      };
    },
  };
}

/**
 * Compact, serializable index from already-fetched sources (all at once:
 * tests and offline checks; the Worker feeds createIndexBuilder piecewise).
 * A section key is `blog`, `swiss` or a canton section (`canton-ti`, ...).
 * @param {{ builtAt: number, slugs: object, sections: Array<{ key: string, sitemapXml: string,
 *   articles: Array<{id: string, date?: string, updatedAt?: string}>, meta: Record<string, object> }>,
 *   pages?: Array<{ key: string, id: string, urls: Record<string, string>,
 *   texts: Record<string, { title: string, excerpt?: string }> }>, minArticles?: number }} input
 */
export function buildIndex({ builtAt, slugs, sections, pages = [], minArticles = MIN_INDEXED_ARTICLES }) {
  const builder = createIndexBuilder();
  for (const section of sections) {
    const handle = builder.addSection(section.key, section.sitemapXml, reverseSlugs(slugs, section.key), section.articles);
    for (const locale of LOCALES) builder.addLocale(handle, locale, section.meta?.[locale]);
  }
  for (const page of pages) builder.addPage(page.key, page.id, page.urls, page.texts);
  return builder.finish({ builtAt, minArticles });
}

// ── Pages read from their own <head> ────────────────────────────────────────

// The named entities a title or description can carry: markup, typography and
// the accented Latin letters of it/de/fr (&agrave;, &Eacute;, &uuml;, &ccedil;…),
// built by Unicode composition so `&Agrave;` and `&agrave;` stay distinct.
const HTML_ACCENTS = { grave: '\u0300', acute: '\u0301', circ: '\u0302', tilde: '\u0303', uml: '\u0308', cedil: '\u0327' };
const HTML_NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', szlig: '\u00df',
  lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', laquo: '\u00ab', raquo: '\u00bb',
  ndash: '\u2013', mdash: '\u2014', hellip: '\u2026', euro: '\u20ac', deg: '\u00b0',
  ...Object.fromEntries(Object.entries(HTML_ACCENTS).flatMap(([name, mark]) => [...'aeiouycnAEIOUYCN']
    .map((letter) => [letter + name, (letter + mark).normalize('NFC')])
    .filter(([, char]) => char.length === 1))),
};
const decodeHtml = (value) => String(value ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code) => {
  if (code[0] === '#') {
    const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  }
  return HTML_NAMED[code] ?? HTML_NAMED[code.toLowerCase()] ?? m;
});

const SITE_TITLE_SUFFIX_RX = /\s*[|·–—-]\s*Frontaliere Ticino\s*$/i;
const sameUrl = (a, b) => String(a || '').replace(/\/+$/, '') === String(b || '').replace(/\/+$/, '');

/**
 * An attribute of a tag, quoted or not: the job pages are minified and write
 * `<meta name=robots content="noindex">`. Null when the tag does not carry it.
 */
export function tagAttribute(tag, name) {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
  return match ? decodeHtml(match[1] ?? match[2] ?? match[3]) : null;
}

function metaContent(head, attr, value) {
  for (const [tag] of head.matchAll(/<meta\b[^>]*>/gi)) {
    if (tagAttribute(tag, attr)?.toLowerCase() !== value) continue;
    const content = tagAttribute(tag, 'content');
    if (content !== null) return content.trim();
  }
  return '';
}

/**
 * Title and description of a page from its <head>, or null when the page is
 * not one to point an agent at: noindex, or canonical to another URL (a
 * bridge or a redirect target), or untitled.
 */
export function parsePageHead(head, url) {
  const html = String(head || '');
  const robots = metaContent(html, 'name', 'robots');
  if (/\bnoindex\b/i.test(robots)) return null;
  for (const [link] of html.matchAll(/<link\b[^>]*>/gi)) {
    if (tagAttribute(link, 'rel')?.toLowerCase() !== 'canonical') continue;
    const href = tagAttribute(link, 'href');
    if (href && !sameUrl(href, url)) return null;
  }
  const rawTitle = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const title = decodeHtml(rawTitle || '').replace(/\s+/g, ' ').trim().replace(SITE_TITLE_SUFFIX_RX, '');
  if (!title) return null;
  return { title: own(title), excerpt: own(metaContent(html, 'name', 'description')) };
}

/** Reads the body up to `</head>` (or PAGE_HEAD_MAX_BYTES) and lets the rest go. */
async function readHead(response) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    while (bytes < PAGE_HEAD_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      text += decoder.decode(value, { stream: true });
      const end = text.search(/<\/head>/i);
      if (end >= 0) return text.slice(0, end);
    }
    return text;
  } finally {
    reader.cancel().catch(() => {});
  }
}

/**
 * One page's head: `{ answered: false }` when the site did not answer (error,
 * timeout, non-2xx), `{ answered: true, head }` otherwise; `head` is null for a
 * page that answered but is not to be indexed (noindex, canonical elsewhere).
 */
async function fetchPageHead(fetchImpl, url) {
  try {
    const response = await fetchImpl(url, {
      headers: { 'User-Agent': AGENT_SEARCH_USER_AGENT, Accept: 'text/html' },
      cf: { cacheTtl: SOURCE_CACHE_SECONDS, cacheEverything: true },
      signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
    });
    if (!response.ok) {
      response.body?.cancel?.().catch?.(() => {});
      return { answered: false, head: null };
    }
    return { answered: true, head: parsePageHead(await readHead(response), url) };
  } catch {
    return { answered: false, head: null };
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(lanes);
  return out;
}

/**
 * The pages of PAGE_SOURCES with title + description per language, read from
 * each page's <head>. Non-HTML entries (the guides' PDFs) are skipped. Fewer
 * than PAGE_MIN_SUCCESS_SHARE pages answering means the site did not answer:
 * the build fails like for a missing source instead of caching a gap. A page
 * that answers with noindex or a canonical elsewhere counts as answered: it is
 * left out on purpose, not lost. The pages are read six at a time, each to
 * its </head> and then closed, after every other source of the build has been
 * read: the six-connection limit holds by construction.
 */
export async function fetchPages(fetchImpl, sitemaps) {
  const pages = [];
  for (const { def, xml } of sitemaps) {
    const seen = new Set();
    const before = pages.length;
    for (const urls of parseArticleSitemap(xml)) {
      if (!urls.it || seen.has(urls.it) || /\.(?:pdf|xml|txt|json)(?:[?#]|$)/i.test(urls.it)) continue;
      seen.add(urls.it);
      const id = lastPathSegment(urls.it);
      if (id) pages.push({ key: def.key, id, urls });
    }
    // A sitemap that answers but lists no page is a broken source, not an
    // empty section: fail like for a missing one instead of caching the gap.
    if (pages.length === before) throw new Error(`agent-search: ${def.sitemap} lists no ${def.label} page`);
  }
  const jobs = pages.flatMap((page, pageIdx) => LOCALES.filter((l) => page.urls[l]).map((locale) => ({ pageIdx, locale })));
  const heads = await mapLimit(jobs, PAGE_FETCH_CONCURRENCY, ({ pageIdx, locale }) => fetchPageHead(fetchImpl, pages[pageIdx].urls[locale]));
  const answered = heads.filter((h) => h.answered).length;
  if (jobs.length && answered < jobs.length * PAGE_MIN_SUCCESS_SHARE) {
    throw new Error(`agent-search: only ${answered} of ${jobs.length} glossary/guide pages answered`);
  }
  for (const page of pages) page.texts = {};
  jobs.forEach(({ pageIdx, locale }, i) => { if (heads[i].head) pages[pageIdx].texts[locale] = heads[i].head; });
  return pages;
}

/** Serialized index -> searchable form (the postings become a Map again). */
export function hydrateIndex(data) {
  if (!data || data.v !== INDEX_FORMAT_VERSION || !Array.isArray(data.docs) || !Array.isArray(data.postings)) return null;
  return { ...data, postings: new Map(data.postings) };
}

// ── Search ──────────────────────────────────────────────────────────────────

/** The page the query names goes first, in the language asked for, else in the language of the query. */
function putIntentPageFirst(index, ranked, query, lang) {
  const intent = intentPage(query);
  if (!intent) return ranked;
  const articleIdx = index.articles.findIndex((row) => row[4] === intent.url);
  if (articleIdx < 0) return ranked;
  const localeIdx = LOCALES.indexOf(lang || intent.language);
  const docIdx = index.docs.findIndex((doc) => doc[0] === articleIdx && doc[1] === localeIdx);
  if (docIdx < 0) return ranked;
  const score = (ranked[0]?.score ?? 0) + 0.01;
  return [{ docIdx, score }, ...ranked.filter((hit) => index.docs[hit.docIdx][0] !== articleIdx)];
}

/**
 * BM25 over title (counted twice) + excerpt, scaled by the share of query
 * terms a document contains, one result per article (its best language).
 */
export function searchIndex(index, query, { lang = '', limit = DEFAULT_LIMIT } = {}) {
  const terms = [...new Set(tokenize(query))];
  if (!terms.length || !index) return [];
  const N = index.docs.length;
  const scores = new Map();
  const matched = new Map();
  const langIdx = lang ? LOCALES.indexOf(lang) : -1;
  for (const term of terms) {
    const list = index.postings.get(term);
    if (!list) continue;
    const df = list.length / 2;
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    for (let j = 0; j < list.length; j += 2) {
      const docIdx = list[j];
      const doc = index.docs[docIdx];
      if (langIdx >= 0 && doc[1] !== langIdx) continue;
      const tf = list[j + 1];
      const norm = BM25_K1 * (1 - BM25_B + BM25_B * (doc[4] / (index.avgLen || 1)));
      scores.set(docIdx, (scores.get(docIdx) || 0) + idf * ((tf * (BM25_K1 + 1)) / (tf + norm)));
      matched.set(docIdx, (matched.get(docIdx) || 0) + 1);
    }
  }
  const bestByArticle = new Map();
  for (const [docIdx, raw] of scores) {
    const articleIdx = index.docs[docIdx][0];
    const boost = SITE_PAGE_KINDS[index.articles[articleIdx][0]]?.boost ?? 1;
    const score = raw * boost * (0.5 + 0.5 * (matched.get(docIdx) / terms.length));
    const best = bestByArticle.get(articleIdx);
    if (!best || score > best.score) bestByArticle.set(articleIdx, { docIdx, score });
  }
  const ranked = [...bestByArticle.values()].sort((a, b) => b.score - a.score || a.docIdx - b.docIdx);
  return putIntentPageFirst(index, ranked, query, lang)
    .slice(0, Math.max(1, Math.min(MAX_LIMIT, limit)))
    .map(({ docIdx, score }) => {
      const [articleIdx, localeIdx, title, excerpt] = index.docs[docIdx];
      const [section, id, published, updated, ...urls] = index.articles[articleIdx];
      const language = LOCALES[localeIdx];
      const alternates = {};
      LOCALES.forEach((l, i) => { if (urls[i] && l !== language) alternates[l] = urls[i]; });
      return { title, url: urls[localeIdx], language, section, id, published, updated, excerpt, score: Math.round(score * 100) / 100, alternates };
    });
}

// ── Rendering ───────────────────────────────────────────────────────────────

const oneLine = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

/** What a result is, for the reader: the article's section, or the kind of page. */
export function sectionLabel(section) {
  const page = PAGE_SOURCES.find((def) => def.key === section) ?? SITE_PAGE_KINDS[section];
  if (page) return page.label;
  const def = SECTIONS.find((s) => s.key === section);
  if (def) return `article (${def.label})`;
  if (CANTON_SECTION_RX.test(String(section || ''))) return `article (canton ${String(section).slice('canton-'.length).toUpperCase()})`;
  return 'article';
}

export function renderMarkdown({ query, lang, results, builtAt }) {
  const lines = [
    `# Search results: ${oneLine(query)}`,
    '',
    `Source: Frontaliere Ticino (${SITE_ORIGIN}), calculators, live border waits, health premiums, job listings, articles, canton news, glossary and guides for Swiss-Italian cross-border workers in Italian, English, German and French.` +
      `${lang ? ` Language filter: ${lang}.` : ''} ${results.length} result${results.length === 1 ? '' : 's'}` +
      `${builtAt ? `, index built ${new Date(builtAt).toISOString()}` : ''}.`,
  ];
  if (!results.length) {
    lines.push('', 'Nothing matched. Try other keywords, another language, or browse the sitemap: ' + `${SITE_ORIGIN}/sitemap.xml`);
  }
  results.forEach((r, i) => {
    lines.push('', `## ${i + 1}. ${oneLine(r.title)}`, '', `- URL: ${r.url}`);
    const facts = [`Language: ${r.language}`, `Type: ${sectionLabel(r.section)}`];
    const published = String(r.published || '').slice(0, 10);
    const updated = String(r.updated || '').slice(0, 10);
    if (published) facts.push(`Published: ${published}`);
    if (updated && updated !== published) facts.push(`Updated: ${updated}`);
    facts.push(`Score: ${r.score}`);
    lines.push(`- ${facts.join(' · ')}`);
    const other = Object.entries(r.alternates);
    if (other.length) lines.push(`- Other languages: ${other.map(([l, u]) => `[${l}](${u})`).join(' · ')}`);
    if (r.excerpt) lines.push('', oneLine(r.excerpt));
  });
  return `${lines.join('\n')}\n`;
}

export function renderJson({ query, lang, results, builtAt }) {
  return `${JSON.stringify({
    query,
    lang: lang || null,
    source: SITE_ORIGIN,
    indexBuiltAt: builtAt ? new Date(builtAt).toISOString() : null,
    count: results.length,
    results: results.map((r, i) => ({ rank: i + 1, ...r })),
  })}\n`;
}

export const USAGE_MARKDOWN = `# Frontaliere Ticino — search for agents

Keyword or natural-language search over the site for Swiss-Italian cross-border
workers: calculators and comparators, live border waits, health insurance
premiums, job listings by canton, sector and city, and the articles on taxes,
pensions, permits, work and life in Switzerland, with the canton news, the
glossary and the guides, in Italian, English, German and French.

- \`GET ${SITE_ORIGIN}${SEARCH_PATH}?q={query}\`
- \`QUERY ${SITE_ORIGIN}${SEARCH_PATH}\` with a \`text/plain\` body (the query) or a JSON body \`{"q": "..."}\`
- Optional: \`lang=it|en|de|fr\` (filter), \`limit=1..${MAX_LIMIT}\` (default ${DEFAULT_LIMIT}), \`format=json\` (or \`Accept: application/json\`)

Results are Markdown: title, URL, language, type (${Object.values(SITE_PAGE_KINDS).map((kind) => kind.label).join(', ')},
article, glossary term, guide), dates, relevance score, the page in the other languages and its
excerpt. Open the URL for the full text.
Example: ${SITE_ORIGIN}${SEARCH_PATH}?q=permesso+G+imposta+alla+fonte
`;

export const OPENSEARCH_XML = `<?xml version="1.0" encoding="UTF-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <ShortName>Frontaliere Ticino</ShortName>
  <Description>Calculators, border waits, jobs, articles and guides for Swiss-Italian cross-border workers (IT, EN, DE, FR)</Description>
  <InputEncoding>UTF-8</InputEncoding>
  <Url type="text/markdown" template="${SITE_ORIGIN}${SEARCH_PATH}?q={searchTerms}"/>
  <Url type="application/json" template="${SITE_ORIGIN}${SEARCH_PATH}?q={searchTerms}&amp;format=json"/>
</OpenSearchDescription>
`;

// ── Index lifecycle ─────────────────────────────────────────────────────────

/** After a failed load, wait this long before fetching the sources again. */
export const REFRESH_RETRY_MS = 10 * 60 * 1000;

const indexState = { index: null, pending: null, failedAt: 0, refreshAttemptAt: 0 };

/** Test seam: forget the isolate's index and rate-limit window. */
export function resetAgentSearchStateForTests() {
  indexState.index = null;
  indexState.pending = null;
  indexState.failedAt = 0;
  indexState.refreshAttemptAt = 0;
  rateWindows.clear();
}

/** Connections an invocation keeps open at once (Workers limit). */
export const MAX_OPEN_SOURCES = 6;

/**
 * The downloads of one build. `start(url, as)` queues a download and returns
 * `read()`; at most MAX_OPEN_SOURCES are started and not yet read, and the
 * next queued one starts only when a body has been read to the end (or its
 * download failed). The queue is FIFO and every caller reads in the order it
 * started, so the oldest open download is always the one being read: the
 * runtime never sees connections waiting on unread bodies, which is when it
 * cancels the least recently used one.
 */
export function createSourceFetcher(fetchImpl, limit = MAX_OPEN_SOURCES) {
  let open = 0;
  const queue = [];
  const acquire = () => {
    if (open < limit) {
      open += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => queue.push(resolve));
  };
  const release = () => {
    const next = queue.shift();
    if (next) next();
    else open -= 1;
  };
  return {
    start(url, as) {
      let held = true;
      const done = () => {
        if (held) {
          held = false;
          release();
        }
      };
      const pending = acquire()
        .then(() => fetchImpl(url, {
          // The site's router answers 403 to a request without User-Agent
          // (the CDN does not): the glossary and guides sitemaps need it.
          headers: { 'User-Agent': AGENT_SEARCH_USER_AGENT },
          cf: { cacheTtl: SOURCE_CACHE_SECONDS, cacheEverything: true },
          signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
        }))
        .then((response) => {
          if (!response.ok) {
            response.body?.cancel?.().catch?.(() => {});
            throw new Error(`agent-search: ${url} answered ${response.status}`);
          }
          return response;
        });
      pending.catch(done); // a failed download frees its slot; read() surfaces the error
      return {
        read: async () => {
          try {
            const response = await pending;
            return as === 'json' ? await response.json() : await response.text();
          } finally {
            done();
          }
        },
      };
    },
  };
}

/**
 * Downloads in phases through one createSourceFetcher (at most six started
 * and unread at once), each phase read in the order it was started. Within a
 * phase the downloads overlap; bodies are parsed and dropped one at a time.
 *
 *   1. slugs.json, the two article sitemaps and date files, canton-articles.json
 *   2. one sitemap per canton section (the sections come from slugs.json)
 *   3. the title/excerpt files: 4 blog, 4 swiss, 4 canton
 *   4. the glossary and guides sitemaps, then each listed page's <head>
 */
export async function fetchSourcesAndBuild({ fetchImpl = fetch, now = Date.now(), minArticles, sitePages = SITE_PAGES } = {}) {
  const builder = createIndexBuilder();
  const sources = createSourceFetcher(fetchImpl);

  const slugsSource = sources.start(SLUGS_URL, 'json');
  const sectionSources = SECTIONS.map((def) => ({
    def,
    sitemap: sources.start(def.sitemap, 'text'),
    articles: sources.start(def.articles, 'json'),
  }));
  const cantonArticlesSource = sources.start(CANTON_ARTICLES_URL, 'json');
  let slugs = await slugsSource.read();
  const handles = [];
  for (const source of sectionSources) {
    handles.push(builder.addSection(source.def.key, await source.sitemap.read(), reverseSlugs(slugs, source.def.key), await source.articles.read()));
  }
  const cantons = cantonSectionsOf(slugs).map((key) => ({ key, reverse: reverseSlugs(slugs, key) }));
  slugs = null;
  const cantonArticles = new Map();
  for (const article of (await cantonArticlesSource.read()) || []) {
    if (!cantonArticles.has(article?.section)) cantonArticles.set(article?.section, []);
    cantonArticles.get(article?.section).push(article);
  }

  const cantonSitemaps = cantons.map((canton) => sources.start(cantonSitemapUrl(canton.key), 'text'));
  const cantonHandle = [];
  for (const [i, canton] of cantons.entries()) {
    cantonHandle.push(...builder.addSection(canton.key, await cantonSitemaps[i].read(), canton.reverse, cantonArticles.get(canton.key)));
  }
  cantonArticles.clear();

  const metaSources = [
    ...SECTIONS.map((def, i) => ({ handle: handles[i], url: def.meta })),
    { handle: cantonHandle, url: cantonMetaUrl },
  ].flatMap(({ handle, url }) => LOCALES.map((locale) => ({ handle, locale, meta: sources.start(url(locale), 'json') })));
  for (const source of metaSources) builder.addLocale(source.handle, source.locale, await source.meta.read());

  // Glossary and guides are a few dozen pages next to thousands of articles:
  // when they cannot be read the articles are indexed anyway, the index is
  // marked partial (rebuilt after PARTIAL_INDEX_MAX_AGE_MS) and the cause is
  // logged, instead of the whole search going down with them.
  let pages = [];
  let partial = false;
  try {
    const pageSitemaps = PAGE_SOURCES.map((def) => ({ def, sitemap: sources.start(def.sitemap, 'text') }));
    const sitemaps = [];
    let failure = null;
    for (const { def, sitemap } of pageSitemaps) {
      try {
        sitemaps.push({ def, xml: await sitemap.read() });
      } catch (error) {
        failure ??= error; // keep reading the others: an unread body would hold a connection
      }
    }
    if (failure) throw failure;
    pages = await fetchPages(fetchImpl, sitemaps);
  } catch (error) {
    partial = true;
    console.warn(`agent-search: glossary and guides left out of this build: ${error?.message || error}`);
  }
  for (const page of pages) builder.addPage(page.key, page.id, page.urls, page.texts);
  builder.addSitePages(sitePages);

  return builder.finish({ builtAt: now, minArticles, partial });
}

const toAsciiJson = (value) => JSON.stringify(value)
  .replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * The index as JSON text in small pieces, ASCII only (\uXXXX escapes).
 * One `JSON.stringify(index)` is a 16-million-character string, held as two
 * bytes per character as soon as one title has a typographic quote: ~32 MB
 * alive next to the index itself. Measured with the real sources, that string
 * was the build's peak (the build fits in a 56 MB heap, build + stringify
 * needed 96 MB); in pieces it never exists. The text is the same JSON, so
 * `hydrateIndex(await response.json())` reads it back unchanged.
 */
export function* indexJsonChunks(data, rowsPerChunk = 2000) {
  let first = true;
  for (const [key, value] of Object.entries(data)) {
    const prefix = `${first ? '{' : ','}${JSON.stringify(key)}:`;
    first = false;
    if (!Array.isArray(value)) {
      yield prefix + toAsciiJson(value);
      continue;
    }
    yield `${prefix}[`;
    for (let i = 0; i < value.length; i += rowsPerChunk) {
      yield (i ? ',' : '') + value.slice(i, i + rowsPerChunk).map(toAsciiJson).join(',');
    }
    yield ']';
  }
  yield first ? '{}' : '}';
}

/** The Cache API copy of the index: a streamed body, encoded one piece at a time. */
export function indexCacheResponse(data) {
  const pieces = indexJsonChunks(data);
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    pull(controller) {
      const next = pieces.next();
      if (next.done) controller.close();
      else controller.enqueue(encoder.encode(next.value));
    },
  });
  return new Response(body, {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': `public, max-age=${(data?.partial ? PARTIAL_INDEX_MAX_AGE_MS : INDEX_MAX_AGE_MS) / 1000}`,
    },
  });
}

/** Freshness is the BUILD time: a copy read from the cache is as old as its build, not as its read. */
const isFresh = (index, now) => !!index && now - index.builtAt < (index.partial ? PARTIAL_INDEX_MAX_AGE_MS : INDEX_MAX_AGE_MS);

async function loadIndex(deps) {
  const now = deps.now();
  const cache = deps.cache;
  if (cache) {
    try {
      const hit = await cache.match(INDEX_CACHE_KEY);
      const index = hit ? hydrateIndex(await hit.json()) : null;
      if (isFresh(index, now)) return index;
    } catch {
      // A broken cached copy is rebuilt below.
    }
  }
  const data = await fetchSourcesAndBuild({ fetchImpl: deps.fetchImpl, now, minArticles: deps.minArticles });
  if (cache) {
    await cache.put(INDEX_CACHE_KEY, indexCacheResponse(data)).catch(() => {});
  }
  return hydrateIndex(data);
}

function startLoad(deps) {
  if (!indexState.pending) {
    indexState.pending = loadIndex(deps)
      .then((index) => {
        indexState.index = index;
        indexState.failedAt = 0;
        return index;
      })
      .catch((error) => {
        indexState.failedAt = deps.now();
        throw error;
      })
      .finally(() => { indexState.pending = null; });
  }
  return indexState.pending;
}

/**
 * The fresh index; a stale one while it refreshes in the background (at most
 * one attempt per REFRESH_RETRY_MS); or null when none could be loaded, in
 * which case the sources are not fetched again before REFRESH_RETRY_MS.
 */
export async function getIndex(ctx, deps) {
  const now = deps.now();
  const current = indexState.index;
  if (isFresh(current, now)) return current;
  if (current) {
    if (!indexState.pending && now - indexState.refreshAttemptAt >= REFRESH_RETRY_MS) {
      indexState.refreshAttemptAt = now;
      ctx?.waitUntil?.(startLoad(deps).catch((error) => console.warn(`agent-search refresh failed: ${error?.message || error}`)));
    }
    return current;
  }
  if (!indexState.pending && indexState.failedAt && now - indexState.failedAt < REFRESH_RETRY_MS) return null;
  try {
    return await startLoad(deps);
  } catch (error) {
    console.warn(`agent-search index unavailable: ${error?.message || error}`);
    return null;
  }
}

// ── Rate limit (per isolate: a guard against one client looping, not a quota) ─

const rateWindows = new Map();

export function isRateLimited(key, now) {
  if (rateWindows.size > 5000) {
    for (const [k, w] of rateWindows) if (now - w.start >= RATE_LIMIT_WINDOW_MS) rateWindows.delete(k);
  }
  const w = rateWindows.get(key);
  if (!w || now - w.start >= RATE_LIMIT_WINDOW_MS) {
    rateWindows.set(key, { start: now, count: 1 });
    return false;
  }
  w.count += 1;
  return w.count > RATE_LIMIT_MAX;
}

// ── HTTP ────────────────────────────────────────────────────────────────────

const ALLOWED_METHODS = 'GET, HEAD, QUERY, OPTIONS';

function respond(body, status, headers, method) {
  return new Response(method === 'HEAD' ? null : body, { status, headers: { ...COMMON_HEADERS, ...headers } });
}

function textError(message, status, method, extra = {}) {
  return respond(`${message}\n\n${USAGE_MARKDOWN}`, status, {
    'Content-Type': 'text/markdown; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extra,
  }, method);
}

async function readQueryBody(request) {
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return { error: 'Request body too large.' };
  const type = request.headers.get('Content-Type') || '';
  if (/application\/json/i.test(type)) {
    try {
      const json = JSON.parse(raw || '{}');
      return { q: typeof json.q === 'string' ? json.q : (typeof json.query === 'string' ? json.query : null), lang: json.lang, limit: json.limit, format: json.format };
    } catch {
      return { error: 'Invalid JSON body.' };
    }
  }
  return { q: raw };
}

/**
 * @param {Request} request
 * @param {{ AGENT_SEARCH_ENABLED?: string }} env
 * @param {{ waitUntil?: (p: Promise<unknown>) => void }} ctx
 * @param {{ fetchImpl?: typeof fetch, cache?: Cache|null, now?: () => number, minArticles?: number }} [overrides]
 */
export async function handleRequest(request, env, ctx, overrides = {}) {
  const deps = {
    fetchImpl: overrides.fetchImpl || fetch,
    cache: overrides.cache !== undefined ? overrides.cache : (globalThis.caches?.default ?? null),
    now: overrides.now || Date.now,
    minArticles: overrides.minArticles,
  };
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  if (env?.AGENT_SEARCH_ENABLED !== 'on') {
    return new Response('Not found\n', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }

  if (url.pathname === OPENSEARCH_PATH) {
    if (method !== 'GET' && method !== 'HEAD') return textError('Method not allowed.', 405, method, { Allow: 'GET, HEAD' });
    return respond(OPENSEARCH_XML, 200, {
      'Content-Type': 'application/opensearchdescription+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
    }, method);
  }
  if (url.pathname !== SEARCH_PATH && url.pathname !== `${SEARCH_PATH}/`) {
    return new Response('Not found\n', { status: 404, headers: { ...COMMON_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...COMMON_HEADERS,
        Allow: ALLOWED_METHODS,
        'Access-Control-Allow-Methods': ALLOWED_METHODS,
        'Access-Control-Allow-Headers': 'Content-Type, Accept',
        'Access-Control-Max-Age': '86400',
      },
    });
  }
  if (!['GET', 'HEAD', 'QUERY'].includes(method)) return textError('Method not allowed.', 405, method, { Allow: ALLOWED_METHODS });

  const client = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (isRateLimited(client, deps.now())) {
    return textError('Too many requests from this client: retry in a minute.', 429, method, { 'Retry-After': '60' });
  }

  let params = {
    q: url.searchParams.get('q'),
    lang: url.searchParams.get('lang') || '',
    limit: url.searchParams.get('limit'),
    format: url.searchParams.get('format') || '',
  };
  if (method === 'QUERY') {
    const body = await readQueryBody(request);
    if (body.error) return textError(body.error, 400, method);
    params = {
      q: body.q ?? params.q,
      lang: body.lang ?? params.lang,
      limit: body.limit ?? params.limit,
      format: body.format ?? params.format,
    };
  }

  if (params.q === null || params.q === undefined) {
    if (method === 'QUERY') return textError('Missing query.', 400, method);
    return respond(USAGE_MARKDOWN, 200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'public, max-age=86400' }, method);
  }
  const query = oneLine(params.q);
  if (!query) return textError('Empty query.', 400, method);
  if (query.length > MAX_QUERY_CHARS) return textError(`Query longer than ${MAX_QUERY_CHARS} characters.`, 400, method);
  const lang = String(params.lang || '').toLowerCase();
  if (lang && !LOCALES.includes(lang)) return textError(`Unknown lang "${oneLine(lang).slice(0, 10)}": use it, en, de or fr.`, 400, method);
  const parsedLimit = Number.parseInt(String(params.limit ?? ''), 10);
  const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(MAX_LIMIT, parsedLimit)) : DEFAULT_LIMIT;
  const accept = request.headers.get('Accept') || '';
  const json = String(params.format).toLowerCase() === 'json'
    || (/application\/json/i.test(accept) && !/text\/markdown/i.test(accept));

  const cacheKey = `${SITE_ORIGIN}${SEARCH_PATH}?q=${encodeURIComponent(query)}&lang=${lang}&limit=${limit}&format=${json ? 'json' : 'md'}`;
  if (deps.cache) {
    const cached = await deps.cache.match(cacheKey).catch(() => null);
    if (cached) return method === 'HEAD' ? new Response(null, { status: cached.status, headers: cached.headers }) : cached;
  }

  const index = await getIndex(ctx, deps);
  if (!index) return textError('Search index temporarily unavailable.', 503, method, { 'Retry-After': '120' });

  const results = searchIndex(index, query, { lang, limit });
  const payload = { query, lang, results, builtAt: index.builtAt };
  const response = new Response(json ? renderJson(payload) : renderMarkdown(payload), {
    status: 200,
    headers: {
      ...COMMON_HEADERS,
      'Content-Type': json ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8',
      'Cache-Control': `public, max-age=${RESULT_CACHE_SECONDS}`,
      Vary: 'Accept',
    },
  });
  if (deps.cache) ctx?.waitUntil?.(deps.cache.put(cacheKey, response.clone()).catch(() => {}));
  return method === 'HEAD' ? new Response(null, { status: 200, headers: response.headers }) : response;
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handleRequest(request, env, ctx);
    } catch (error) {
      console.warn(`agent-search error: ${error?.message || error}`);
      return new Response('Search temporarily unavailable\n', {
        status: 503,
        headers: { ...COMMON_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '60' },
      });
    }
  },
};
