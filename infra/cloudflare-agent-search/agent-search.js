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
 *   - articles-api articles.json / swiss-articles.json: publication dates.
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

export const MAX_QUERY_CHARS = 200;
export const MAX_BODY_BYTES = 2048;
export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 10;
export const INDEX_MAX_AGE_MS = 6 * 60 * 60 * 1000;
export const RESULT_CACHE_SECONDS = 3600;
export const SOURCE_CACHE_SECONDS = 1800;
export const SOURCE_TIMEOUT_MS = 15_000;
/** A rebuilt index below this many articles is a truncated source set, not the corpus. */
export const MIN_INDEXED_ARTICLES = 1000;
export const RATE_LIMIT_WINDOW_MS = 60_000;
export const RATE_LIMIT_MAX = 60;
export const INDEX_FORMAT_VERSION = 1;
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

// ── Sources ─────────────────────────────────────────────────────────────────

const XML_ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
const decodeXml = (value) => value.replace(/&(?:amp|lt|gt|quot|apos);/g, (m) => XML_ENTITIES[m]);

/**
 * `<url>` entries of an article sitemap: the Italian `<loc>` plus the
 * hreflang alternates, i.e. the live URL of the article in every language.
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
      if (href && LOCALES.includes(lang) && lang !== 'it') urls[lang] = decodeXml(href);
    }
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
 * Incremental builder, fed one source at a time so that only one parsed
 * meta file (a few MB of objects) is alive at once: an isolate has 128 MB and
 * the finished index alone holds ~45 MB.
 *
 *   addSection(key, sitemapXml, slugs, articles) -> handle   (the articles the sitemap lists)
 *   addLocale(handle, locale, meta)                          (their title + excerpt in one language)
 *   finish({ builtAt, minArticles })                         -> serializable index
 */
export function createIndexBuilder() {
  const articles = [];
  const docs = [];
  const postings = new Map();
  let totalLength = 0;

  return {
    addSection(key, sitemapXml, slugs, sectionArticles) {
      const def = SECTIONS.find((s) => s.key === key);
      const reverse = slugs?.[def?.reverse]?.it || {};
      const dates = new Map((sectionArticles || []).map((a) => [a.id, a]));
      const handle = [];
      for (const urls of parseArticleSitemap(sitemapXml)) {
        const id = reverse[lastPathSegment(urls.it)];
        if (!id) continue;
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
        const excerpt = meta[`blog.article.${id}.excerpt`] || '';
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
      }
    },
    finish({ builtAt, minArticles = MIN_INDEXED_ARTICLES }) {
      const indexed = new Set(docs.map((d) => d[0])).size;
      if (indexed < minArticles) {
        throw new Error(`agent-search: ${indexed} articles indexed, below the ${minArticles} floor (truncated sources?)`);
      }
      return {
        v: INDEX_FORMAT_VERSION,
        builtAt,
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
 * @param {{ builtAt: number, slugs: object, sections: Array<{ key: string, sitemapXml: string,
 *   articles: Array<{id: string, date?: string, updatedAt?: string}>, meta: Record<string, object> }>,
 *   minArticles?: number }} input
 */
export function buildIndex({ builtAt, slugs, sections, minArticles = MIN_INDEXED_ARTICLES }) {
  const builder = createIndexBuilder();
  for (const section of sections) {
    const handle = builder.addSection(section.key, section.sitemapXml, slugs, section.articles);
    for (const locale of LOCALES) builder.addLocale(handle, locale, section.meta?.[locale]);
  }
  return builder.finish({ builtAt, minArticles });
}

/** Serialized index -> searchable form (the postings become a Map again). */
export function hydrateIndex(data) {
  if (!data || data.v !== INDEX_FORMAT_VERSION || !Array.isArray(data.docs) || !Array.isArray(data.postings)) return null;
  return { ...data, postings: new Map(data.postings) };
}

// ── Search ──────────────────────────────────────────────────────────────────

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
    const score = raw * (0.5 + 0.5 * (matched.get(docIdx) / terms.length));
    const articleIdx = index.docs[docIdx][0];
    const best = bestByArticle.get(articleIdx);
    if (!best || score > best.score) bestByArticle.set(articleIdx, { docIdx, score });
  }
  return [...bestByArticle.values()]
    .sort((a, b) => b.score - a.score || a.docIdx - b.docIdx)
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

export function renderMarkdown({ query, lang, results, builtAt }) {
  const lines = [
    `# Search results: ${oneLine(query)}`,
    '',
    `Source: Frontaliere Ticino (${SITE_ORIGIN}), articles for Swiss-Italian cross-border workers in Italian, English, German and French.` +
      `${lang ? ` Language filter: ${lang}.` : ''} ${results.length} result${results.length === 1 ? '' : 's'}` +
      `${builtAt ? `, index built ${new Date(builtAt).toISOString()}` : ''}.`,
  ];
  if (!results.length) {
    lines.push('', 'No article matched. Try other keywords, another language, or browse the sitemap: ' + `${SITE_ORIGIN}/sitemap.xml`);
  }
  results.forEach((r, i) => {
    lines.push('', `## ${i + 1}. ${oneLine(r.title)}`, '', `- URL: ${r.url}`);
    const facts = [`Language: ${r.language}`];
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

Keyword or natural-language search over the site's articles for Swiss-Italian
cross-border workers (taxes, pensions, health insurance, permits, work and
life in Switzerland), in Italian, English, German and French.

- \`GET ${SITE_ORIGIN}${SEARCH_PATH}?q={query}\`
- \`QUERY ${SITE_ORIGIN}${SEARCH_PATH}\` with a \`text/plain\` body (the query) or a JSON body \`{"q": "..."}\`
- Optional: \`lang=it|en|de|fr\` (filter), \`limit=1..${MAX_LIMIT}\` (default ${DEFAULT_LIMIT}), \`format=json\` (or \`Accept: application/json\`)

Results are Markdown: title, URL, language, dates, relevance score, the
article in the other languages and its excerpt. Open the URL for the full text.
Example: ${SITE_ORIGIN}${SEARCH_PATH}?q=permesso+G+imposta+alla+fonte
`;

export const OPENSEARCH_XML = `<?xml version="1.0" encoding="UTF-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <ShortName>Frontaliere Ticino</ShortName>
  <Description>Articles for Swiss-Italian cross-border workers (IT, EN, DE, FR)</Description>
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

/** Starts the download now; the body is parsed only when `read()` is awaited. */
function startFetch(fetchImpl, url, as) {
  const pending = fetchImpl(url, {
    cf: { cacheTtl: SOURCE_CACHE_SECONDS, cacheEverything: true },
    signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
  }).then((response) => {
    if (!response.ok) throw new Error(`agent-search: ${url} answered ${response.status}`);
    return response;
  });
  pending.catch(() => {}); // surfaced by read(); avoids an unhandled rejection meanwhile
  return { read: async () => { const response = await pending; return as === 'json' ? response.json() : response.text(); } };
}

/** All 11 downloads run in parallel; their bodies are parsed and dropped one at a time. */
export async function fetchSourcesAndBuild({ fetchImpl = fetch, now = Date.now(), minArticles } = {}) {
  const slugsSource = startFetch(fetchImpl, SLUGS_URL, 'json');
  const sources = SECTIONS.map((def) => ({
    def,
    sitemap: startFetch(fetchImpl, def.sitemap, 'text'),
    articles: startFetch(fetchImpl, def.articles, 'json'),
    meta: LOCALES.map((locale) => startFetch(fetchImpl, def.meta(locale), 'json')),
  }));
  const builder = createIndexBuilder();
  let slugs = await slugsSource.read();
  const handles = [];
  for (const source of sources) {
    handles.push(builder.addSection(source.def.key, await source.sitemap.read(), slugs, await source.articles.read()));
  }
  slugs = null;
  for (const [i, source] of sources.entries()) {
    for (const [localeIdx, locale] of LOCALES.entries()) {
      builder.addLocale(handles[i], locale, await source.meta[localeIdx].read());
    }
  }
  return builder.finish({ builtAt: now, minArticles });
}

/** Freshness is the BUILD time: a copy read from the cache is as old as its build, not as its read. */
const isFresh = (index, now) => !!index && now - index.builtAt < INDEX_MAX_AGE_MS;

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
    await cache.put(INDEX_CACHE_KEY, new Response(JSON.stringify(data), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${INDEX_MAX_AGE_MS / 1000}` },
    })).catch(() => {});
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
