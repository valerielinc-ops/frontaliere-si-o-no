import { parse } from 'parse5';
import { setTimeout as delay } from 'node:timers/promises';
import { gscCalendarDay, shiftGscDay } from './gsc-final-window.mjs';
import { GSC_SITE_PROPERTY, GSC_SITE_URL } from './gsc-property.mjs';
import { GSC_QUERY_ROW_LIMIT, fetchGscSearchAnalyticsRows, selectGscRecoveryWindows } from './gsc-recovery-source.mjs';

const thresholds = { minPosition: 4, maxPosition: 20, minImpressions: 50 };
// Match the stable-page population and retrieval ceiling in the plan's baseline export.
const jobDetailFilter = { dimension: 'page', operator: 'excludingRegex', expression: '/[a-z0-9-]+-[0-9a-f]{8}/?$' };
const gscMaxPages = 16;
const limits = { gscRows: gscMaxPages * GSC_QUERY_ROW_LIMIT, minSpacingMs: 1_000, fetchTimeoutMs: 12_000, htmlBytes: 4 * 1024 * 1024, crawlBudgetMs: 17 * 60_000 };
const ignoredTags = new Set(['aside', 'footer', 'form', 'nav', 'noscript', 'script', 'style', 'svg', 'template']);
const navigationRoles = new Set(['banner', 'complementary', 'contentinfo', 'navigation', 'search']);
const normalize = text => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/g, 'ss')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function canonicalSiteUrl(value, base) {
  let url;
  try { url = new URL(value, base); } catch { return null; }
  return url.protocol === 'https:' && url.origin === GSC_SITE_URL && !url.username && !url.password ? url : null;
}

const language = pathname => pathname.match(/^\/(en|de|fr)(?:\/|$)/)?.[1] ?? 'it';
const byRelevance = (a, b) => b.impressions - a.impressions || a.position - b.position || a.query.localeCompare(b.query, 'it');

export function groupQueryRows(rows) {
  const pages = new Map();
  let thresholdRows = 0;
  let malformedRows = 0;
  for (const row of rows) {
    const [url, query] = Array.isArray(row?.keys) ? row.keys : [];
    const { impressions, position } = row ?? {};
    if (typeof url !== 'string' || typeof query !== 'string' ||
        !Number.isFinite(impressions) || !Number.isFinite(position)) {
      malformedRows += 1;
      continue;
    }
    if (position < thresholds.minPosition || position > thresholds.maxPosition || impressions < thresholds.minImpressions) continue;
    thresholdRows += 1;
    if (!pages.has(url)) pages.set(url, new Map());
    const queries = pages.get(url);
    const intent = normalize(query);
    const candidate = { query, impressions, position };
    if (!queries.has(intent) || byRelevance(candidate, queries.get(intent)) < 0) queries.set(intent, candidate);
  }
  const ordered = [...pages].map(([url, queries]) => ({ url, queries: [...queries.values()].sort(byRelevance) }));
  ordered.sort((a, b) => b.queries[0].impressions - a.queries[0].impressions || a.url.localeCompare(b.url, 'it'));
  return { thresholdRows, malformedRows, ordered };
}

function walk(element, visit) {
  visit(element);
  for (const child of element.childNodes ?? []) walk(child, visit);
}

const attr = (element, name) => element.attrs?.find(item => item.name === name)?.value;

function visibleText(element, parts) {
  if (ignoredTags.has(element.tagName) || navigationRoles.has(attr(element, 'role')) ||
      attr(element, 'hidden') !== undefined || attr(element, 'aria-hidden') === 'true' ||
      /(?:^|\s)(?:hidden|sr-only)(?:\s|$)/.test(attr(element, 'class') ?? '') ||
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(attr(element, 'style') ?? '')) return;
  if (element.nodeName === '#text') parts.push(element.value);
  for (const child of element.childNodes ?? []) visibleText(child, parts);
}

export function extractCentralText(html, url) {
  const main = [];
  const articles = [];
  const canonical = new Set();
  let noindex = false;
  let refresh = false;
  walk(parse(html), node => {
    if (node.tagName === 'main' || attr(node, 'role') === 'main') main.push(node);
    if (node.tagName === 'article') articles.push(node);
    if (node.tagName === 'link' && /(?:^|\s)canonical(?:\s|$)/i.test(attr(node, 'rel') ?? '')) {
      canonical.add(attr(node, 'href') ?? '');
    }
    if (node.tagName === 'meta') {
      noindex ||= /^(?:robots|googlebot)$/i.test(attr(node, 'name') ?? '') &&
        /\b(?:noindex|none)\b/i.test(attr(node, 'content') ?? '');
      refresh ||= /^refresh$/i.test(attr(node, 'http-equiv') ?? '');
    }
  });
  if (refresh) return { reason: 'html_redirect' };
  if (noindex) return { reason: 'noindex' };
  if (canonical.size !== 1 || canonical.has('')) return { reason: 'canonical_missing_or_ambiguous' };
  const primary = canonicalSiteUrl([...canonical][0], url);
  if (!primary) return { reason: 'canonical_external_or_invalid' };
  if (primary.href !== url) return { reason: 'canonical_different' };
  const parts = [];
  for (const element of (main.length ? main : articles)) visibleText(element, parts);
  const text = normalize(parts.join(' '));
  if (text.length < 120 || text.split(' ').length < 20) return { reason: 'central_text_insufficient' };
  return { text };
}

const synonyms = [
  ['stipendio', 'salario', 'retribuzione', 'paga', 'salary', 'wage', 'gehalt', 'lohn', 'salaire'],
  ['lavoro', 'impiego', 'offerte', 'jobs', 'emploi', 'stellenangebote', 'arbeit'],
  ['vacanze', 'ferie', 'festivi', 'holidays', 'ferien', 'vacances'],
  ['premio', 'premi', 'premium', 'pramien', 'primes'],
  ['frontalieri', 'frontaliere', 'frontalier', 'frontaliers', 'commuters', 'grenzganger'],
];
const stopWords = new Set('a al da de del di e en for il in la le les of per the to un und von'.split(' '));

function assessQuery(query, text, words, context) {
  const phrase = normalize(query.query);
  if (!phrase) return { ...query, status: 'inconcludente', reason: 'query_without_words' };
  if (text.includes(` ${phrase} `)) return { ...query, status: 'presente', reason: 'exact_phrase' };
  const terms = [...new Set(phrase.split(' ').filter(word => !stopWords.has(word)))];
  const observed = terms.filter(word => words.has(word));
  const equivalent = terms.some(word => synonyms.some(group => group.includes(word) && group.some(alias => alias !== word && words.has(alias))));
  // Terms spread through the page or likely equivalents warrant review before adding copy.
  if (equivalent || (terms.length > 1 && observed.length >= Math.ceil(terms.length / 2))) {
    return { ...query, status: 'inconcludente', reason: 'possible_variant', evidence: { observedTerms: observed.length, queryTerms: terms.length } };
  }
  return {
    ...query,
    status: 'candidato_assente',
    reason: 'phrase_not_observed',
    evidence: { observedTerms: observed.length, queryTerms: terms.length, centralWords: context },
    nextStep: 'Verificare intento e fonti. Se manca una risposta utile, proporre il passaggio pertinente e individuare il publisher con bin/where-to-fix.',
  };
}

async function readHtml(response) {
  if (!response.body) return { reason: 'empty_response' };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let html = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return { html: html + decoder.decode() };
      size += value.byteLength;
      if (size > limits.htmlBytes) return { reason: 'html_size_limit' };
      html += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function inspectPage(url, fetchImpl, timeout) {
  const signal = AbortSignal.timeout(timeout);
  let response;
  try {
    response = await fetchImpl(url, {
      redirect: 'manual',
      signal,
      headers: { 'User-Agent': 'FrontaliereSEO-M4/1.0 (monthly public-page audit)' },
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      return { reason: !location ? 'redirect_without_location' :
        canonicalSiteUrl(location, url) ? 'redirect_internal' : 'redirect_external_or_invalid' };
    }
    if (!response.ok) return { reason: 'http_error', httpStatus: response.status };
    if (!/^text\/html\b/i.test(response.headers.get('content-type') ?? '')) return { reason: 'non_html_response' };
    if (/\bnoindex\b/i.test(response.headers.get('x-robots-tag') ?? '')) return { reason: 'noindex' };
    const result = await readHtml(response);
    return result.reason ? result : extractCentralText(result.html, url);
  } catch {
    return { reason: signal.aborted ? 'fetch_timeout' : 'fetch_error' };
  } finally {
    if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
  }
}

export async function auditQueryRows(rows, {
  fetchImpl = fetch, now = () => performance.now(), pause = delay, budgetMs = limits.crawlBudgetMs,
} = {}) {
  const grouped = groupQueryRows(rows);
  const deadline = now() + budgetMs;
  let lastStart = -Infinity;
  let attemptedPages = 0;
  let failedReads = 0;
  let budgetExhaustedPages = 0;
  const pages = [];
  for (const page of grouped.ordered) {
    const url = canonicalSiteUrl(page.url);
    let result = { reason: url ? 'non_canonical_input_url' : 'out_of_scope_url' };
    if (url && !url.search && !url.hash && url.href === page.url && url.pathname.endsWith('/')) {
      const wait = Math.max(0, lastStart + limits.minSpacingMs - now());
      let remaining = deadline - now();
      result = { reason: 'crawl_budget_exhausted' };
      if (remaining > wait) {
        if (wait) await pause(wait);
        remaining = deadline - now();
        if (remaining > 0) {
          lastStart = now();
          attemptedPages += 1;
          result = await inspectPage(page.url, fetchImpl, Math.ceil(Math.min(remaining, limits.fetchTimeoutMs)));
          if (result.reason === 'fetch_error' || result.reason === 'fetch_timeout' ||
              (result.reason === 'http_error' &&
                (result.httpStatus === 408 || result.httpStatus === 429 || result.httpStatus >= 500))) failedReads += 1;
        }
      }
    }
    if (result.reason === 'crawl_budget_exhausted') budgetExhaustedPages += 1;
    const words = result.text ? new Set(result.text.split(' ')) : null;
    pages.push({
      url: page.url,
      locale: url ? language(url.pathname) : null,
      owner: 'da verificare con bin/where-to-fix',
      queries: page.queries.map(query => words
        ? assessQuery(query, ` ${result.text} `, words, result.text.split(' ').length)
        : { ...query, status: 'inconcludente', ...result }),
    });
  }
  const outcomes = { presente: 0, candidato_assente: 0, inconcludente: 0 };
  const reasons = {};
  for (const page of pages) {
    for (const query of page.queries) {
      outcomes[query.status] += 1;
      reasons[query.reason] = (reasons[query.reason] ?? 0) + 1;
    }
  }
  return { thresholdRows: grouped.thresholdRows, malformedRows: grouped.malformedRows,
    thresholdPages: pages.length, attemptedPages, failedReads, budgetExhaustedPages, outcomes, reasons, pages };
}

export async function collectMonthlyQueryGaps({ token, createdAt, gscFetch, siteOptions, frozenWindow, saveWindow }) {
  const timestamp = new Date(createdAt).toISOString();
  const base = {
    schemaVersion: 1,
    runCreatedAt: timestamp,
    month: timestamp.slice(0, 7),
    coverage: 'Righe esposte da Search Analytics. Query anonimizzate e righe omesse da Google non sono osservabili.',
    source: { property: GSC_SITE_PROPERTY, type: 'web', dataState: 'final', dimensions: ['page', 'query'],
      timezone: 'America/Los_Angeles', pageFilter: jobDetailFilter },
    limits, thresholds,
  };
  const unavailable = (reason, window = null) => ({ ...base, window, status: 'inconcludente', reason });
  if (!token) return unavailable('gsc_auth_unavailable');
  const fetchImpl = gscFetch ?? ((url, options) => fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(30_000) }));
  let window = frozenWindow;
  if (!window) {
    let selection;
    try {
      selection = await selectGscRecoveryWindows(token, {
        today: gscCalendarDay(new Date(timestamp)), days: 28, lookbackDays: 56, fetchImpl,
      });
    } catch {
      return unavailable('gsc_window_request_error');
    }
    if (selection.status !== 'measurable' || !selection.complete || !selection.window) {
      return unavailable('gsc_final_window_incomplete');
    }
    window = selection.window;
    if (saveWindow) await saveWindow(window);
  }
  if (![window.start, window.end].every(day => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)) ||
      window.start !== shiftGscDay(window.end, -27)) {
    throw new Error('Finestra mensile non valida.');
  }
  let result;
  try {
    result = await fetchGscSearchAnalyticsRows(token, {
      startDate: window.start, endDate: window.end,
      type: 'web', dimensions: base.source.dimensions, dataState: 'final',
      dimensionFilterGroups: [{ filters: [jobDetailFilter] }],
    }, { fetchImpl, maxPages: gscMaxPages });
  } catch (error) {
    return unavailable(error.message?.startsWith('GSC response incomplete:') ? 'gsc_pagination_saturated' : 'gsc_query_request_error', window);
  }
  if (!result.complete) return unavailable('gsc_query_rows_incomplete', window);
  const audit = await auditQueryRows(result.rows, siteOptions);
  let reason = null;
  if (audit.malformedRows) reason = 'gsc_query_rows_malformed';
  else if (audit.attemptedPages > 0 && audit.failedReads === audit.attemptedPages) reason = 'site_reads_unavailable';
  else if (!audit.attemptedPages && audit.budgetExhaustedPages) reason = 'site_reads_budget_exhausted';
  return { ...base, window, status: reason ? 'inconcludente' : 'ok', reason,
    returnedRows: result.returnedRows, ...audit };
}
