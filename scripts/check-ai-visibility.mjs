#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
/**
 * check-ai-visibility.mjs — Monitor AI search engine citations of frontaliereticino.ch
 *
 * Checks whether AI platforms (Perplexity and grounded search models)
 * cite frontaliereticino.ch for the site's top keyword queries.
 *
 * Usage:
 *   node scripts/check-ai-visibility.mjs                # Full run (needs API keys)
 *   node scripts/check-ai-visibility.mjs --dry-run      # Preview queries, no API calls
 *
 * Environment variables (loaded via load-rc-env.mjs in CI):
 *   PERPLEXITY_API_KEY  — Perplexity Sonar API (primary, supports citations)
 *   GROQ_API_KEY        — Groq GPT-OSS with built-in browser search (grounded)
 *   OPENROUTER_API_KEY  — OpenRouter with the web-search plugin (metered; capped
 *                         at OPENROUTER_MAX_REQUESTS real HTTP attempts)
 *
 *   AI_VISIBILITY_OPENROUTER_DISABLED=1 — kill switch: drops the OpenRouter
 *                         platform entirely (not listed, no requests, no cost)
 *   AI_VISIBILITY_GROQ_DISABLED=1 — kill switch: drops Groq entirely
 *
 * Outputs:
 *   reports/ai-visibility-{YYYY-MM-DD}.json   — Full structured report
 *   reports/ai-visibility-latest.md           — Human-readable markdown summary
 */

import { readFile, writeFile, appendFile, mkdir } from 'node:fs/promises';
import { existsSync, realpathSync, readFileSync } from 'node:fs';
import { join, dirname, resolve, basename, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const AI_VISIBILITY_SCRIPT_PATH = fileURLToPath(import.meta.url);
const __dirname = dirname(AI_VISIBILITY_SCRIPT_PATH);
const PROJECT_ROOT = join(__dirname, '..');
const REPORTS_DIR = join(PROJECT_ROOT, 'reports');
// Full reports live in the gitignored reports/ dir (artifacts only). The
// trend needs a previous score that survives a fresh CI checkout, so a compact
// append-only summary is committed here instead (mirrors
// data/quality-alerts-history.jsonl).
const HISTORY_FILE = join(PROJECT_ROOT, 'data', 'ai-visibility-history.jsonl');

const SITE_DOMAIN = 'frontaliereticino.ch';
const SITE_URL = `https://${SITE_DOMAIN}`;

// ─── Monitored queries ──────────────────────────────────────────────────────

const QUERIES = [
  { q: 'calcolo stipendio netto frontaliere 2026', lang: 'it', category: 'calculator' },
  { q: 'nuovo accordo fiscale frontalieri Italia Svizzera', lang: 'it', category: 'tax' },
  { q: 'LAMal vs CMI frontaliere', lang: 'it', category: 'insurance' },
  { q: 'costo vita Ticino', lang: 'it', category: 'cost-of-living' },
  { q: 'permesso G vantaggi svantaggi', lang: 'it', category: 'guide' },
  { q: 'pilastro 3a frontaliere', lang: 'it', category: 'pension' },
  { q: 'comuni migliori frontalieri Ticino', lang: 'it', category: 'guide' },
  { q: 'primo giorno lavoro frontaliere Svizzera', lang: 'it', category: 'guide' },
  { q: 'tredicesima frontaliere Svizzera', lang: 'it', category: 'tax' },
  { q: 'cambio CHF EUR oggi', lang: 'it', category: 'exchange' },
  { q: 'lavoro Ticino offerte', lang: 'it', category: 'jobs' },
  { q: 'tassazione frontalieri 2026', lang: 'it', category: 'tax' },
  { q: 'busta paga svizzera spiegazione', lang: 'it', category: 'calculator' },
  { q: 'assicurazione sanitaria frontaliere', lang: 'it', category: 'insurance' },
  { q: 'cross border worker Switzerland Italy tax', lang: 'en', category: 'tax' },
  { q: 'Swiss salary calculator cross border', lang: 'en', category: 'calculator' },
  { q: 'LAMal vs Italian health insurance', lang: 'en', category: 'insurance' },
  { q: 'cost of living Ticino vs Lombardy', lang: 'en', category: 'cost-of-living' },
  { q: 'Grenzgänger Schweiz Italien Steuern 2026', lang: 'de', category: 'tax' },
  { q: 'frontalier Suisse Italie impôts', lang: 'fr', category: 'tax' },
];

// Known competitors in this space
const COMPETITORS = [
  'comparis.ch',
  'ch.ch',
  'ticino.ch',
  'admin.ch',
  'swissinfo.ch',
  'expatica.com',
  'numbeo.com',
  'fiscomania.com',
  'agenziaentrate.gov.it',
  'caf-acli.it',
  'cross-border.ch',
  'grfranco.ch',
];

// Grounded providers sometimes return a bare hostname in a title field.
// Restrict that fallback to suffixes used by the known competitors and common
// public domains so dotted prose tokens such as `art.3.OAMal` are not promoted
// to hosts.
const PLAUSIBLE_BARE_HOST_TLDS = new Set(['ch', 'it', 'com', 'net', 'org', 'eu']);

// ─── CLI flags ──────────────────────────────────────────────────────────────

const DRY_RUN = process.argv.includes('--dry-run');
const VERBOSE = process.argv.includes('--verbose');

// ─── API helpers ────────────────────────────────────────────────────────────

const MAX_ATTEMPTS = 3;

function getPerplexityKey() { return (process.env.PERPLEXITY_API_KEY || '').trim(); }
function getOpenRouterKey() { return (process.env.OPENROUTER_API_KEY || '').trim(); }
function getGroqKey() { return (process.env.GROQ_API_KEY || '').trim(); }

// OpenRouter's web search is metered and has a dedicated per-run request
// ceiling and kill switch. One billable search request per monitored query,
// never more. Groq browser search has its own bounded retry-inclusive cap below.
//
// The bound that actually holds is OPENROUTER_MAX_REQUESTS: it is the number of
// billable search requests per run, and it is independent of how OpenRouter
// prices each one. Do NOT re-derive the ceiling from a per-result unit price —
// that pricing model no longer exists (checked 2026-09-05, issue #7404 item 3).
// The docs describe two billing paths, neither of them per-result:
//   - native provider search: passed through from the provider and billed per
//     call plus the search-content tokens it injects;
//   - Exa: a flat fee per request ($0.007 for the `auto` mode) that already
//     includes up to 10 results.
//
// WHICH of the two applies used to be left to OpenRouter's auto-selection, i.e.
// to a default the source never stated — and the two paths do not cost the
// same, so the order of magnitude below was a guess about a parameter this file
// did not send (issue #7489 item 1). The payload now DECLARES `engine`.
//
// Use Exa explicitly for this monitor. Native-search support is an endpoint
// capability, not a property that can safely be inferred from a provider
// prefix: `openai/gpt-4o-mini` returned 404 when this check forced `native`.
// Exa is supported for every model and keeps the request contract stable. At
// $0.007 per request, 20 requests cost about **$0.14**, plus the few cents of
// prompt/answer tokens.
//
// OPENROUTER_WEB_MAX_RESULTS = 3 sits under Exa's included allowance of 10, so
// it is a payload-size bound, not a per-result cost lever.
//
// Failed calls are not billed, so fetchWithRetry's bounded retries do not move
// the money — but they DO move the request count, which is why the cap is
// charged per real HTTP attempt inside fetchWithRetry, not once per query.
const OPENROUTER_MODEL = 'openai/gpt-4o-mini';
const OPENROUTER_WEB_MAX_RESULTS = 3;
const OPENROUTER_WEB_ENGINE = 'exa';

/** The web-search engine to declare — never force a model's native capability. */
function openRouterWebEngine() { return OPENROUTER_WEB_ENGINE; }
const OPENROUTER_MAX_REQUESTS = QUERIES.length;
let openRouterRequests = 0;
let openRouterOutOfCredit = false;
const OPENROUTER_NO_CREDIT = Object.freeze({ unmeasured: 'openrouter-no-credit' });

// Bound Groq browser-search calls, including retries, to three attempts per
// tracked query. This puts a hard upper bound on a run's browser-search spend.
const GROQ_MAX_REQUESTS = QUERIES.length * MAX_ATTEMPTS;
let groqRequests = 0;
let groqNextRequestAt = 0;
let groqTokenEstimate = 6000;
// Il job ha 30 minuti. Riserviamo il tempo restante alla scrittura dei report.
const RUN_TIME_MS = 25 * 60_000;
let measurementDeadline = Infinity;
const UNMEASURED_DEADLINE = Object.freeze({ unmeasured: 'run-time-limit' });
const UNMEASURED_GROQ_BUDGET_CAP = Object.freeze({ unmeasured: 'groq-per-run-cap' });

/** Kill switch — read at call time so it can be flipped per run (and stubbed). */
function isOpenRouterDisabled() {
  return /^(1|true|yes|on)$/i.test((process.env.AI_VISIBILITY_OPENROUTER_DISABLED || '').trim());
}

function isGroqDisabled() {
  return /^(1|true|yes|on)$/i.test((process.env.AI_VISIBILITY_GROQ_DISABLED || '').trim());
}

/** Reset the per-run request budget (a run = one process; tests need it too). */
function resetOpenRouterBudget() {
  openRouterRequests = 0;
  openRouterOutOfCredit = false;
}

function resetGroqBudget() {
  groqRequests = 0;
  groqNextRequestAt = 0;
  groqTokenEstimate = 6000;
}

// A query the spend cap PREVENTED from being sent is not the same outcome as a
// query that ran and surfaced nothing: the first was never measured, the second
// is a measured zero. Both used to leave queryOpenRouter as `null`, so the run
// after a retry burst recorded a visibility drop nobody had observed (issue
// #7489 item 2). The sentinel keeps the two apart all the way to the report.
const UNMEASURED_BUDGET_CAP = Object.freeze({ unmeasured: 'openrouter-per-run-cap' });

/**
 * Call Perplexity Sonar API — returns citations natively.
 * Docs: https://docs.perplexity.ai/api-reference/chat-completions
 */
async function queryPerplexity(query) {
  const key = getPerplexityKey();
  if (!key) return null;

  const res = await fetchWithRetry('Perplexity', 'https://api.perplexity.ai/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: 'sonar',
      messages: [
        {
          role: 'system',
          content: 'You are a helpful assistant. Always cite your sources with URLs.',
        },
        { role: 'user', content: query },
      ],
      max_tokens: 1024,
      return_citations: true,
    }),
  });

  if (!res) return null;

  const data = await readJsonResponse('Perplexity', res, hasChatCompletionEnvelope);
  if (!data) return null;
  const content = data.choices?.[0]?.message?.content || '';
  const citations = data.citations || [];

  return { content, citations, raw: data };
}

function updateGroqPacing(headers, totalTokens) {
  if (Number.isFinite(totalTokens)) groqTokenEstimate = Math.max(groqTokenEstimate, totalTokens);
  const remaining = headers.get('x-ratelimit-remaining-tokens');
  if (remaining === null || !Number.isFinite(Number(remaining)) || Number(remaining) >= groqTokenEstimate) return;

  const reset = headers.get('x-ratelimit-reset-tokens')?.match(/^(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/);
  if (!reset || (!reset[1] && !reset[2])) return;
  const resetMs = Number(reset[1] || 0) * 60_000 + Number(reset[2] || 0) * 1000;
  groqNextRequestAt = Date.now() + Math.min(resetMs + 500, 70_000);
}

function parseGroqSources(message) {
  const citations = new Set(extractUrls(message.content));
  const retrieved = new Set();
  const toolsByCursor = new Map();

  for (const tool of Array.isArray(message.executed_tools) ? message.executed_tools : []) {
    const results = tool?.search_results?.results;
    const urls = Array.isArray(results) ? results.map(result => result?.url) : [];
    if (tool?.type === 'browser_search' || tool?.type === 'browser.open') {
      for (const url of urls) {
        if (typeof url === 'string' && /^https?:\/\//i.test(url)) retrieved.add(url);
      }
    }
    if (!Number.isInteger(tool?.index) || tool.index < 0) continue;

    // Il cursore della citazione è l'indice dello strumento. L'ID nel
    // risultato della ricerca serve invece a scegliere quale pagina aprire.
    const page = typeof tool.output === 'string'
      ? tool.output.match(/^L1: URL:[ \t]*(?:\r?\nL2: )?(https?:\/\/\S+)[ \t]*$/m)?.[1]
      : undefined;
    const uniquePage = tool.type === 'browser.open' && urls.length === 1 && page === urls[0];
    toolsByCursor.set(tool.index, !toolsByCursor.has(tool.index) && uniquePage ? page : null);
  }

  for (const marker of message.content.matchAll(/【(\d+)†L\d+(?:-L\d+)?】/g)) {
    const page = toolsByCursor.get(Number(marker[1]));
    if (page) citations.add(page);
  }

  return {
    citations: [...citations],
    retrieved: [...retrieved].filter(url => isSiteUrl(url) && !citations.has(url)),
  };
}

async function queryGroq(query) {
  const key = getGroqKey();
  if (!key || isGroqDisabled()) return null;

  const waitMs = groqNextRequestAt - Date.now();
  if (waitMs > 0 && groqRequests < GROQ_MAX_REQUESTS) {
    if (waitMs >= measurementDeadline - Date.now()) return UNMEASURED_DEADLINE;
    await sleep(waitMs);
  }
  groqNextRequestAt = 0;

  let cappedBySpendGuard = false;
  const res = await fetchWithRetry('Groq', 'https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: 'openai/gpt-oss-120b',
      messages: [
        {
          role: 'system',
          content: 'Answer in the language of the query using browser search. Cite the pages you used with their full URLs.',
        },
        { role: 'user', content: query },
      ],
      max_completion_tokens: 2048,
      reasoning_effort: 'low',
      tool_choice: 'required',
      tools: [{ type: 'browser_search' }],
    }),
  }, {
    beforeAttempt: () => {
      if (groqRequests >= GROQ_MAX_REQUESTS) {
        console.warn(`  ⚠ Groq per-run cap reached (${GROQ_MAX_REQUESTS} requests) — not measured`);
        cappedBySpendGuard = true;
        return false;
      }
      groqRequests++;
      return true;
    },
  });

  if (!res) return cappedBySpendGuard ? UNMEASURED_GROQ_BUDGET_CAP : null;

  const data = await readJsonResponse('Groq', res, hasChatCompletionEnvelope);
  updateGroqPacing(res.headers, data?.usage?.total_tokens);
  if (!data) return null;
  const message = data.choices[0].message;
  return { content: message.content, ...parseGroqSources(message), raw: data };
}

/**
 * Call OpenRouter with the web-search plugin — a grounded platform whose
 * answer is GROUNDED, i.e. backed by live retrieval. Without a search tool a
 * model can only answer from parametric training knowledge and structurally
 * can never surface a citation for a niche query, so the grounding is the
 * grounding is the whole point of adding it.
 * Docs: https://openrouter.ai/docs/features/web-search
 */
async function queryOpenRouter(query) {
  const key = getOpenRouterKey();
  if (!key || isOpenRouterDisabled()) return null;
  if (openRouterOutOfCredit) return OPENROUTER_NO_CREDIT;

  let cappedBySpendGuard = false;
  const res = await fetchWithRetry('OpenRouter', 'https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${key}`,
      'HTTP-Referer': SITE_URL,
      'X-Title': 'frontaliereticino.ch AI visibility',
    },
    body: JSON.stringify({
      model: OPENROUTER_MODEL,
      plugins: [{ id: 'web', engine: openRouterWebEngine(), max_results: OPENROUTER_WEB_MAX_RESULTS }],
      messages: [
        {
          role: 'system',
          content: 'You are a helpful assistant. Always cite your sources with full URLs.',
        },
        { role: 'user', content: query },
      ],
      max_tokens: 1024,
      temperature: 0.2,
    }),
  }, {
    stopOnStatus: status => {
      if (status !== 402) return false;
      openRouterOutOfCredit = true;
      console.warn('  ⚠ OpenRouter API 402: credito esaurito, piattaforma sospesa per questa esecuzione');
      return true;
    },
    // The cap is this metered platform's only spend guarantee, so it is
    // charged per HTTP request emitted, retries included.
    beforeAttempt: () => {
      if (openRouterRequests >= OPENROUTER_MAX_REQUESTS) {
        console.warn(`  ⚠ OpenRouter per-run cap reached (${OPENROUTER_MAX_REQUESTS} requests) — not measured`);
        cappedBySpendGuard = true;
        return false;
      }
      openRouterRequests++;
      return true;
    },
  });

  // `null` here means the platform was reached and failed; the sentinel means
  // the request was never emitted, so the report must not read it as a zero.
  if (!res) return cappedBySpendGuard ? UNMEASURED_BUDGET_CAP : null;

  const data = await readJsonResponse('OpenRouter', res);
  if (!data) return null;
  const message = data.choices?.[0]?.message || {};
  const choice = data.choices?.[0] || {};
  const hasStringContent = typeof message.content === 'string';
  const content = hasStringContent ? message.content : '';

  // The web plugin returns its sources as `annotations[].url_citation`, not
  // inside the prose: those are the real retrieved URLs. Reading only the text
  // would measure what the model remembers, not what search surfaced.
  //
  // Read every shape OpenRouter is known to use, and — the point of issue
  // #7404 — tell "the plugin found nothing" apart from "we did not recognise
  // this response". A string `message.content` is a known answer shape even
  // when no citation key is present, so that response is an honest measured
  // zero. Only a response with neither string content nor a citation key is
  // unrecognised and stays unchecked.
  const annotations = message.annotations ?? choice.annotations;
  const listed = data.citations ?? message.citations;
  if (!hasStringContent && annotations === undefined && listed === undefined) {
    console.warn('  ⚠ OpenRouter: no known content or citation key in response — recorded as unchecked, not as a miss');
    return null;
  }

  const fromAnnotations = (Array.isArray(annotations) ? annotations : [])
    .filter(a => a?.type === 'url_citation')
    .map(a => a.url_citation?.url);
  const fromListed = (Array.isArray(listed) ? listed : [])
    .map(c => (typeof c === 'string' ? c : c?.url));
  const citations = [...new Set([...fromAnnotations, ...fromListed].filter(Boolean))];

  return { content, citations, raw: data };
}

/**
 * One request with bounded retry on TRANSIENT failures (HTTP 429/5xx, network
 * errors), honouring `Retry-After` when the server sends it. Returns the
 * response on success and `null` when the platform could not be reached —
 * callers turn that into `checked: false`, never into "not cited": a rate limit
 * is not a visibility signal (see the score accounting in runCheck).
 */
// Per-platform, per-RUN ceiling on time spent sleeping between retries (issue #7398).
// MAX_ATTEMPTS bounds the wait of a SINGLE call (<=120s with `Retry-After: 60`),
// but runCheck makes one call per platform per query: 20 queries x ~120s is ~40
// min of pure sleep against the job's `timeout-minutes: 30`, so a quota-429 day
// cancelled the job and it emitted NEITHER the honest report NOR the committed
// history. A cumulative budget makes the outcome independent of what the
// servers put in `Retry-After`: once it is spent, calls stop sleeping and
// return null, which callers already record as `checked: false` (unknown) and
// never as "not cited".
const RETRY_BUDGET_MS = 300_000; // 5 min of sleep on a 30-min job
const retryBudgetLeftMs = new Map();

/** Reset every platform's per-run retry budget (a run = one process; tests need it too). */
function resetRetryBudget() { retryBudgetLeftMs.clear(); }

/**
 * Reset EVERY per-run budget, at the one place a run begins.
 *
 * Provider request caps and retry waits live in module state, so "per run" only
 * holds if something clears them per run. The OpenRouter cap was reset at the
 * top of runCheck(), but the retry budget was not; a second runCheck() in the
 * same process could then give up on its first transient failure without
 * retrying, recording an unreached platform for a query that would have
 * answered on attempt 2 (issue #7489 item 3). Resetting every budget together
 * keeps later additions from drifting apart.
 */
function resetRunBudgets() {
  resetOpenRouterBudget();
  resetGroqBudget();
  resetRetryBudget();
}

/**
 * Parse and validate a successful provider response without allowing an
 * upstream brownout page, health response, or unrelated JSON payload to abort
 * the whole visibility run. A 2xx response does not prove the provider
 * contract.
 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasChatCompletionEnvelope(data) {
  const message = data.choices?.[0]?.message;
  return Array.isArray(data.choices)
    && isRecord(message)
    && typeof message.content === 'string'
    && message.content.trim().length > 0;
}

async function readJsonResponse(label, res, isExpectedEnvelope = isRecord) {
  let body;
  try {
    body = await res.text();
  } catch (err) {
    if (Date.now() >= measurementDeadline) return null;
    throw err;
  }
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    const preview = body.replace(/\s+/g, ' ').trim().slice(0, 200) || '<empty body>';
    console.warn(`  ⚠ ${label} API returned invalid JSON: ${preview}`);
    return null;
  }

  if (!isRecord(data) || !isExpectedEnvelope(data)) {
    console.warn(`  ⚠ ${label} API returned JSON with an unexpected response envelope`);
    return null;
  }
  return data;
}

/**
 * Spend `ms` of one platform's run budget. Returns false when that platform's
 * budget cannot cover the planned wait — the caller must give up WITHOUT sleeping.
 */
function spendRetryBudget(label, ms) {
  const key = String(label || 'unknown');
  const left = retryBudgetLeftMs.get(key) ?? RETRY_BUDGET_MS;
  if (ms > left) {
    console.warn(`  ⚠ ${label}: retry budget spent (${Math.round(RETRY_BUDGET_MS / 1000)}s/platform/run) — giving up without waiting`);
    return false;
  }
  retryBudgetLeftMs.set(key, left - ms);
  return true;
}

async function fetchWithRetry(label, url, init, { beforeAttempt, stopOnStatus } = {}) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const remaining = measurementDeadline - Date.now();
    if (remaining <= 0) return null;
    const last = attempt === MAX_ATTEMPTS;
    // Metered callers charge their budget HERE, per HTTP request actually
    // emitted (issue #7404): a retry re-sends the request, so counting once
    // per queryX() undercounted spend by up to MAX_ATTEMPTS. Returning false
    // aborts without emitting.
    if (beforeAttempt && beforeAttempt(attempt) === false) return null;
    try {
      const options = Number.isFinite(remaining) ? { ...init, signal: AbortSignal.timeout(remaining) } : init;
      const res = await fetch(url, options);
      if (res.ok) return res;
      if (stopOnStatus?.(res.status)) return null;

      const body = await res.text();
      const transient = res.status === 429 || res.status >= 500;
      if (!transient || last) {
        console.warn(`  ⚠ ${label} API ${res.status}: ${body.slice(0, 200)}`);
        return null;
      }
      const retryAfter = Number(res.headers.get('retry-after'));
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 60_000)
        : 2000 * 2 ** (attempt - 1);
      if (waitMs >= measurementDeadline - Date.now() || !spendRetryBudget(label, waitMs)) return null;
      console.warn(`  ⚠ ${label} API ${res.status} (attempt ${attempt}/${MAX_ATTEMPTS}) — retry in ${Math.round(waitMs / 1000)}s`);
      await sleep(waitMs);
    } catch (err) {
      if (last) {
        console.warn(`  ⚠ ${label} error: ${err.message}`);
        return null;
      }
      const backoffMs = 2000 * 2 ** (attempt - 1);
      if (backoffMs >= measurementDeadline - Date.now() || !spendRetryBudget(label, backoffMs)) return null;
      console.warn(`  ⚠ ${label} error: ${err.message} (attempt ${attempt}/${MAX_ATTEMPTS})`);
      await sleep(backoffMs);
    }
  }
  return null;
}

// ─── Analysis helpers ───────────────────────────────────────────────────────

function extractUrls(content) {
  return (content.match(/https?:\/\/[^\s"'<>\])}*`【】]+/gi) || [])
    .map(url => url.replace(/[.,;:!?)]+$/, ''));
}

function isSiteUrl(url) {
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    const host = new URL(url).hostname;
    return host === SITE_DOMAIN || host.endsWith(`.${SITE_DOMAIN}`);
  } catch {
    return false;
  }
}

/**
 * Check if text or citations reference our site.
 */
function findSiteMention(content, citations = []) {
  const allText = [content, ...citations.map(c => typeof c === 'string' ? c : c.url || '')].join(' ');
  const lower = allText.toLowerCase();

  const cited = lower.includes(SITE_DOMAIN);
  const citedUrls = [];

  // Extract URLs mentioning our domain
  const urlRegex = /https?:\/\/[^\s"'<>\])}]+/gi;
  const urls = allText.match(urlRegex) || [];
  for (const url of urls) {
    if (url.toLowerCase().includes(SITE_DOMAIN)) {
      citedUrls.push(url.replace(/[.,;:!?)]+$/, ''));
    }
  }

  // Also check structured citations from Perplexity
  for (const c of citations) {
    const url = typeof c === 'string' ? c : c.url || c;
    if (typeof url === 'string' && url.toLowerCase().includes(SITE_DOMAIN)) {
      const cleaned = url.replace(/[.,;:!?)]+$/, '');
      if (!citedUrls.includes(cleaned)) citedUrls.push(cleaned);
    }
  }

  return { cited, citedUrls: [...new Set(citedUrls)] };
}

/**
 * Find which competitors are mentioned in the response.
 */
/**
 * Hosts referenced by an answer — the only surface a competitor may be matched
 * against (issue #7400). A substring scan over the raw text counted
 * `ticino.ch` inside our OWN `frontaliereticino.ch`, so every query where we
 * ranked also booked a competitor: the false positive fired exactly on the
 * successes.
 *
 * A citation entry is accepted as a host only when the WHOLE string is one.
 * That is deliberate and load-bearing for grounding responses, whose chunks carry
 * the source twice: a redirect `uri` that never contains the real host, and a
 * `web.title` that usually IS the bare domain (`comparis.ch`) but is sometimes
 * a real page title (`... la guida di Comparis.ch spiegata`). Parsing the bare
 * domain keeps the competitor signal alive; refusing the prose title drops
 * the second false positive. Redirect uris parse to Google's own host and
 * simply never match a competitor.
 */
function citedHosts(content, citations = []) {
  const candidates = [
    ...(String(content || '').match(/https?:\/\/[^\s"'<>\])}]+/gi) || []),
    ...citations.map(c => (typeof c === 'string' ? c : (c && c.url) || '')),
  ];

  const hosts = [];
  for (const raw of candidates) {
    const cleaned = String(raw || '').trim().replace(/[.,;:!?)]+$/, '');
    if (!cleaned) continue;
    // Bare hostname from a grounding citation — no scheme, no whitespace.
    const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(cleaned);
    const isBareHost = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(cleaned);
    const bareHostname = isBareHost ? cleaned.split('/', 1)[0] : '';
    const bareTld = bareHostname.split('.').at(-1)?.toLowerCase();
    const withScheme = hasScheme
      ? cleaned
      : (isBareHost && PLAUSIBLE_BARE_HOST_TLDS.has(bareTld) ? `https://${cleaned}` : null);
    if (!withScheme) continue;
    try {
      hosts.push(new URL(withScheme).hostname.toLowerCase().replace(/^www\./, ''));
    } catch { /* not a URL — carries no host, so no competitor */ }
  }
  return hosts;
}

/**
 * Find which competitors are mentioned in the response. Matching is on the
 * host with a domain-LABEL boundary: `ticino.ch` matches `ticino.ch` and
 * `www.ticino.ch`, never `frontaliereticino.ch`.
 */
function findCompetitorMentions(content, citations = []) {
  const hosts = citedHosts(content, citations);
  return COMPETITORS.filter(comp => {
    const c = comp.toLowerCase();
    return hosts.some(h => h === c || h.endsWith(`.${c}`));
  });
}

/**
 * Record what ONE platform answered for ONE query. Every platform funnels
 * through here so a newly added one cannot drift from the accounting the
 * score depends on: an answer we could not obtain is `checked: false`
 * (unknown), never a `cited: false` (a measured miss) — see runCheck.
 */
function applyPlatformAnswer(result, platform, answer) {
  if (!answer) {
    result.platforms[platform] = { checked: false, error: 'API call failed' };
    return result.platforms[platform];
  }

  // Never sent = never measured. It stays `checked: false` like an unreachable
  // platform (so it is excluded from the score denominator exactly the same
  // way), but it carries its own reason: "we chose not to spend" is a fact
  // about our budget, not about our visibility.
  if (answer.unmeasured) {
    result.platforms[platform] = {
      checked: false,
      unmeasured: answer.unmeasured,
      error: answer.unmeasured.endsWith('-cap')
        ? 'not measured: per-run request cap reached'
        : 'non misurata: ' + answer.unmeasured,
    };
    return result.platforms[platform];
  }

  const citations = answer.citations || [];
  const citedUrls = platform === 'groq' ? citations.filter(isSiteUrl) : null;
  const mention = citedUrls
    ? { cited: citedUrls.length > 0, citedUrls }
    : findSiteMention(answer.content, citations);
  const competitors = findCompetitorMentions(answer.content, citations);

  result.platforms[platform] = {
    checked: true,
    cited: mention.cited,
    citedUrls: mention.citedUrls,
    competitorsCited: competitors,
    totalCitations: citations.length,
    ...(platform === 'groq' ? { retrieved: answer.retrieved || [] } : {}),
  };
  if (mention.cited) {
    result.citedByAny = true;
    result.citedUrls.push(...mention.citedUrls);
  }
  result.competitorsCited.push(...competitors);
  if (VERBOSE) console.log(`    Citations: ${citations.length}, Us: ${mention.cited ? '✅' : '❌'}`);

  return result.platforms[platform];
}

/**
 * Which platforms this run can actually query — a platform without its key,
 * or switched off, is simply ABSENT from the report (it never becomes a
 * fabricated "checked, not cited" row).
 */
function detectPlatforms() {
  return {
    perplexity: !!getPerplexityKey(),
    groq: !!getGroqKey() && !isGroqDisabled(),
    openrouter: !!getOpenRouterKey() && !isOpenRouterDisabled(),
  };
}

/** The `platformsChecked` list of the report, derived from detectPlatforms(). */
function listAvailablePlatforms(platforms = detectPlatforms()) {
  return Object.entries(platforms).filter(([, v]) => v).map(([k]) => k);
}

/**
 * Wait between API calls to respect rate limits.
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ─── Main execution ─────────────────────────────────────────────────────────

async function runCheck() {
  const dateStr = new Date().toISOString().slice(0, 10);
  const timestamp = new Date().toISOString();

  console.log(`\n🔍 AI Visibility Check — ${dateStr}`);
  console.log(`   Domain: ${SITE_DOMAIN}`);
  console.log(`   Queries: ${QUERIES.length}`);

  // A run starts with its full metered budgets, whatever a previous run in
  // this process spent (issue #7489 item 3).
  resetRunBudgets();

  // Detect available platforms
  const platforms = detectPlatforms();
  const availablePlatforms = listAvailablePlatforms(platforms);

  console.log(`   Platforms: ${availablePlatforms.length > 0 ? availablePlatforms.join(', ') : '⚠ NONE (set API keys)'}`);

  if (DRY_RUN) {
    console.log('\n📋 DRY RUN — Queries that would be checked:\n');
    for (const [i, { q, lang, category }] of QUERIES.entries()) {
      console.log(`  ${String(i + 1).padStart(2)}. [${lang.toUpperCase()}] [${category}] "${q}"`);
    }
    console.log(`\n   Would check against ${availablePlatforms.length} platform(s): ${availablePlatforms.join(', ') || 'none'}`);
    console.log(`   Would track ${COMPETITORS.length} competitors: ${COMPETITORS.join(', ')}`);
    console.log(`   Reports would be saved to:`);
    console.log(`     - reports/ai-visibility-${dateStr}.json`);
    console.log(`     - reports/ai-visibility-latest.md`);

    if (availablePlatforms.length === 0) {
      console.log('\n⚠ No API keys detected. Set one or more of:');
      console.log('   PERPLEXITY_API_KEY  — Perplexity Sonar API (best: returns native citations)');
      console.log('   GROQ_API_KEY        — Groq browser search (grounded; capped per run)');
      console.log('   OPENROUTER_API_KEY  — OpenRouter web search (grounded; metered, capped per run)');
      console.log('\n   In CI, keys are loaded from Firebase Remote Config via load-rc-env.mjs.');
      console.log('   Locally: export PERPLEXITY_API_KEY="pplx-..." before running.');
    }
    return;
  }

  if (availablePlatforms.length === 0) {
    console.error('\n❌ No API keys available. Cannot perform visibility check.');
    console.error('   Set at least one of: PERPLEXITY_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY');
    process.exit(1);
  }

  // Run checks
  const results = [];

  measurementDeadline = Date.now() + RUN_TIME_MS;
  try {
    for (const [i, { q, lang, category }] of QUERIES.entries()) {
      console.log(`\n[${i + 1}/${QUERIES.length}] "${q}" (${lang})`);

      const result = {
        query: q,
        lang,
        category,
        platforms: {},
        citedByAny: false,
        citedUrls: [],
        competitorsCited: [],
      };

      for (const [platform, queryProvider, delay] of [
        ['perplexity', queryPerplexity, 1500],
        ['groq', queryGroq, 0],
        ['openrouter', queryOpenRouter, 1000],
      ]) {
        if (!platforms[platform]) continue;
        const answer = Date.now() < measurementDeadline ? await queryProvider(q) : UNMEASURED_DEADLINE;
        const entry = applyPlatformAnswer(result, platform,
          Date.now() >= measurementDeadline ? UNMEASURED_DEADLINE : answer);
        if (delay && !entry.unmeasured && i < QUERIES.length - 1) {
          await sleep(Math.max(0, Math.min(delay, measurementDeadline - Date.now())));
        }
      }

      result.checkedByAny = Object.values(result.platforms).some(p => p.checked);
      result.citedUrls = [...new Set(result.citedUrls)];
      result.competitorsCited = [...new Set(result.competitorsCited)];
      results.push(result);
    }
  } finally {
    measurementDeadline = Infinity;
  }

  if (platforms.groq) {
    console.log(`   Groq browser-search requests: ${groqRequests}/${GROQ_MAX_REQUESTS}`);
  }

  // ── Build report ────────────────────────────────────────────────────────

  const citedCount = results.filter(r => r.citedByAny).length;
  // Denominator = queries an AI platform actually answered. Counting a query
  // whose every API call failed as "not cited" is what turned three months of
  // total API outage into a credible-looking 0/20 report (issue #7005).
  const queriesChecked = results.filter(r => r.checkedByAny).length;

  const platformsAnswered = availablePlatforms.filter(platform =>
    results.some(result => result.platforms[platform]?.checked));

  const report = {
    meta: {
      date: dateStr,
      timestamp,
      domain: SITE_DOMAIN,
      totalQueries: QUERIES.length,
      queriesChecked,
      platformsChecked: availablePlatforms,
      platformsAnswered,
      score: citedCount,
      scoreMax: queriesChecked,
      scorePercent: queriesChecked > 0 ? Math.round((citedCount / queriesChecked) * 100) : 0,
    },
    results,
    competitorSummary: buildCompetitorSummary(results),
  };

  // Load previous report for trend comparison
  const trend = await loadPreviousReport(dateStr, platformsAnswered);
  if (trend) {
    report.trend = trend;
  }

  // ── Write outputs ───────────────────────────────────────────────────────

  await mkdir(REPORTS_DIR, { recursive: true });

  const jsonPath = join(REPORTS_DIR, `ai-visibility-${dateStr}.json`);
  await writeFile(jsonPath, JSON.stringify(report, null, 2) + '\n');
  console.log(`\n📄 JSON report: ${jsonPath}`);

  const mdPath = join(REPORTS_DIR, 'ai-visibility-latest.md');
  await writeFile(mdPath, generateMarkdown(report));
  console.log(`📝 Markdown report: ${mdPath}`);

  // Append a compact summary to the committed history file so the next monthly
  // run can compute trend (reports/ is gitignored → never survives a fresh
  // checkout, so the JSON reports there cannot back the trend in CI).
  // Nothing observed → no data point. Appending a 0 here would poison the
  // trend of every later run (and file a monthly "0/20" issue about an outage
  // dressed up as a ranking result), so fail loudly instead: the workflow's
  // failure path reports it as what it is, a broken check.
  if (queriesChecked === 0) {
    throw new Error(
      `no AI platform could be reached for any of the ${QUERIES.length} queries ` +
      `(platforms with a key: ${availablePlatforms.join(', ') || 'none'}) — ` +
      'report written for inspection, history NOT updated',
    );
  }

  const historyEntry = {
    date: dateStr,
    score: citedCount,
    scoreMax: queriesChecked,
    queriesChecked,
    totalQueries: QUERIES.length,
    scorePercent: report.meta.scorePercent,
    platformsChecked: availablePlatforms,
    platformsAnswered,
    // `null` = the query could not be checked this run, distinct from `false`
    // (checked, not cited) — the month-over-month diff must skip it.
    results: Object.fromEntries(results.map(r => [r.query, r.checkedByAny ? r.citedByAny : null])),
  };
  await mkdir(dirname(HISTORY_FILE), { recursive: true });
  await appendFile(HISTORY_FILE, JSON.stringify(historyEntry) + '\n');
  console.log(`🗂  History: ${HISTORY_FILE}`);

  // ── Summary ─────────────────────────────────────────────────────────────

  console.log(`\n${'═'.repeat(60)}`);
  console.log(`  AI Visibility Score: ${citedCount}/${queriesChecked} checked queries (${report.meta.scorePercent}%)`);
  if (queriesChecked < QUERIES.length) {
    console.log(`  ⚠ ${QUERIES.length - queriesChecked} queries NOT checked (no platform answered)`);
  }
  if (trend) {
    const delta = citedCount - trend.previousScore;
    const arrow = delta > 0 ? '📈' : delta < 0 ? '📉' : '➡️';
    console.log(`  Trend: ${arrow} ${delta > 0 ? '+' : ''}${delta} vs ${trend.previousDate}`);
  }
  console.log(`${'═'.repeat(60)}\n`);

  // Return data for workflow issue creation
  return report;
}

// ─── Competitor summary ─────────────────────────────────────────────────────

function buildCompetitorSummary(results) {
  const counts = {};
  for (const r of results) {
    for (const comp of r.competitorsCited) {
      counts[comp] = (counts[comp] || 0) + 1;
    }
  }
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([domain, count]) => ({ domain, citedInQueries: count }));
}

// ─── Load previous report for trend ─────────────────────────────────────────

function sameAnsweredPlatforms(current, previous) {
  return current.length > 0 && Array.isArray(previous)
    && current.length === previous.length && current.every(platform => previous.includes(platform));
}

async function loadPreviousReport(currentDate, platformsAnswered) {
  // Primary source: committed append-only history file. reports/ is gitignored,
  // so in CI it starts empty every run — only this file survives across the
  // monthly schedule and can back the trend.
  try {
    if (existsSync(HISTORY_FILE)) {
      const lines = (await readFile(HISTORY_FILE, 'utf8'))
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        let entry;
        try { entry = JSON.parse(lines[i]); } catch { continue; }
        if (!entry?.date || entry.date === currentDate) continue;
        // A run where no platform answered carries no score to compare against.
        if (entry.queriesChecked === 0) continue;
        // Lo storico precedente elencava le chiavi disponibili. Solo il nuovo
        // campo prova quali piattaforme abbiano effettivamente risposto.
        if (!sameAnsweredPlatforms(platformsAnswered, entry.platformsAnswered)) return null;
        return {
          previousDate: entry.date,
          previousScore: entry.score ?? 0,
          previousQueriesChecked: entry.queriesChecked ?? null,
          previousFile: 'data/ai-visibility-history.jsonl',
          previousResults: entry.results || {},
        };
      }
    }
  } catch {
    // fall through to the legacy reports/ scan below
  }

  // Legacy fallback: scan the gitignored reports/ dir. Only useful in local dev
  // where prior full reports may still be present.
  try {
    const files = (await import('node:fs')).readdirSync(REPORTS_DIR)
      .filter(f => f.startsWith('ai-visibility-') && f.endsWith('.json') && !f.includes(currentDate))
      .sort()
      .reverse();

    if (files.length === 0) return null;

    const prevData = JSON.parse(await readFile(join(REPORTS_DIR, files[0]), 'utf8'));
    const previousPlatforms = [...new Set((prevData.results || []).flatMap(result =>
      Object.keys(result.platforms || {}).filter(platform => result.platforms[platform]?.checked)))];
    if (!sameAnsweredPlatforms(platformsAnswered, previousPlatforms)) return null;
    const prevScore = prevData.meta?.score ?? 0;
    const prevDate = prevData.meta?.date ?? 'unknown';

    // Per-query comparison
    const prevByQuery = {};
    for (const r of (prevData.results || [])) {
      prevByQuery[r.query] = r.citedByAny;
    }

    return {
      previousDate: prevDate,
      previousScore: prevScore,
      previousQueriesChecked: prevData.meta?.queriesChecked ?? null,
      previousFile: files[0],
      previousResults: prevByQuery,
    };
  } catch {
    return null;
  }
}

// ─── Markdown generation ────────────────────────────────────────────────────

function generateMarkdown(report) {
  const { meta, results, competitorSummary, trend } = report;

  const lines = [
    `# AI Visibility Report — ${meta.date}`,
    '',
    `**Domain**: ${meta.domain}`,
    `**Score**: ${meta.score}/${meta.scoreMax} checked queries cite us (${meta.scorePercent}%)`,
    `**Queries checked**: ${meta.queriesChecked ?? meta.scoreMax}/${meta.totalQueries} (the rest: no platform answered — not counted as a miss)`,
    `**Platforms checked**: ${meta.platformsChecked.join(', ')}`,
    ...(meta.platformsAnswered ? [`**Piattaforme con risposta**: ${meta.platformsAnswered.join(', ') || 'nessuna'}`] : []),
  ];

  // Trend
  if (trend) {
    const delta = meta.score - trend.previousScore;
    const arrow = delta > 0 ? '📈' : delta < 0 ? '📉' : '➡️';
    lines.push(`**Trend**: ${arrow} ${delta > 0 ? '+' : ''}${delta} vs ${trend.previousDate}`);
  }

  lines.push('', '---', '', '## Per-Query Results', '',
    'Legend: ✅ cited · ❌ checked, not cited · ⚪ platform unreachable · ⏸ not measured (limite di richieste, credito o tempo) (both excluded from the score)', '');

  // Table header
  const platformCols = meta.platformsChecked.map(p => p.charAt(0).toUpperCase() + p.slice(1));
  lines.push(`| # | Query | Lang | ${platformCols.join(' | ')} | Competitors |`);
  lines.push(`|---|-------|------|${platformCols.map(() => '---').join('|')}|-------------|`);

  for (const [i, r] of results.entries()) {
    const platformCells = meta.platformsChecked.map(p => {
      const pd = r.platforms[p];
      if (pd?.unmeasured) return '⏸';
      if (!pd || !pd.checked) return '⚪';
      return pd.cited ? '✅' : '❌';
    });
    const competitors = r.competitorsCited.slice(0, 3).join(', ') || '—';
    lines.push(`| ${i + 1} | ${r.query} | ${r.lang.toUpperCase()} | ${platformCells.join(' | ')} | ${competitors} |`);
  }

  // Cited URLs section
  const citedResults = results.filter(r => r.citedUrls.length > 0);
  if (citedResults.length > 0) {
    lines.push('', '## Cited URLs', '');
    for (const r of citedResults) {
      lines.push(`- **"${r.query}"**: ${r.citedUrls.join(', ')}`);
    }
  }

  const retrievedResults = results.filter(r => r.platforms.groq?.retrieved?.length);
  if (retrievedResults.length > 0) {
    lines.push('', '## Pagine trovate da Groq e non citate (retrieved)', '');
    for (const r of retrievedResults) {
      lines.push(`- **"${r.query}"**: ${r.platforms.groq.retrieved.join(', ')}`);
    }
  }

  // Competitor leaderboard
  if (competitorSummary.length > 0) {
    lines.push('', '## Competitor Citation Leaderboard', '');
    lines.push('| Rank | Domain | Cited in N queries |');
    lines.push('|------|--------|-------------------|');
    for (const [i, { domain, citedInQueries }] of competitorSummary.entries()) {
      lines.push(`| ${i + 1} | ${domain} | ${citedInQueries} |`);
    }
  }

  // Trend details
  if (trend?.previousResults) {
    const gained = [];
    const lost = [];
    for (const r of results) {
      if (!r.checkedByAny) continue; // unknown this month, not a change
      const prev = trend.previousResults[r.query];
      if (prev === false && r.citedByAny) gained.push(r.query);
      if (prev === true && !r.citedByAny) lost.push(r.query);
    }

    if (gained.length > 0 || lost.length > 0) {
      lines.push('', '## Month-over-Month Changes', '');
      if (gained.length > 0) {
        lines.push('### 🟢 Gained citations');
        for (const q of gained) lines.push(`- "${q}"`);
      }
      if (lost.length > 0) {
        lines.push('### 🔴 Lost citations');
        for (const q of lost) lines.push(`- "${q}"`);
      }
    }
  }

  // Action items
  const uncited = results.filter(r => r.checkedByAny && !r.citedByAny);
  if (uncited.length > 0) {
    lines.push('', '## Action Items', '');
    lines.push('Queries where we are **not cited** by any AI platform:', '');
    for (const r of uncited) {
      const topComp = r.competitorsCited[0] || 'none detected';
      lines.push(`- **"${r.query}"** (${r.lang.toUpperCase()}, ${r.category}) — top competitor: ${topComp}`);
    }
    lines.push('', 'Recommendations:');
    lines.push('- Add FAQ schema markup for these topics on relevant pages');
    lines.push('- Create or expand content that directly answers these queries');
    lines.push('- Add structured data (HowTo, FAQPage) for step-by-step topics');
    lines.push('- Ensure the site appears in `llms.txt` with these topic keywords');
  }

  const unchecked = results.filter(r => !r.checkedByAny);
  if (unchecked.length > 0) {
    lines.push('', '## Not checked (platform unreachable)', '');
    lines.push('These queries produced no observation this run — they are excluded from the score:', '');
    for (const r of unchecked) lines.push(`- "${r.query}"`);
  }

  lines.push('', '---', `*Generated by \`scripts/check-ai-visibility.mjs\` on ${meta.timestamp}*`, '');

  return lines.join('\n');
}

// ─── Entry point ────────────────────────────────────────────────────────────

// Compare REALPATHS (issue #7401): `resolve()` alone keeps symlinks, so an
// entry point reached through a link (a runner with a symlinked
// $GITHUB_WORKSPACE, an npm wrapper, a worktree behind a link) failed the
// comparison and the script silently did nothing while exiting 0 — a green step
// that ran no work. realpathSync throws on a path that does not exist, so fall
// back to resolve().
function realPath(p) {
  try { return realpathSync(p); } catch { return resolve(p); }
}

// Some package managers use a real `.bin` wrapper that dynamically imports
// the script instead of linking it, so its argv[1] cannot match by realpath.
// Inspect only wrappers that reference this file; arbitrary module imports
// must remain side-effect free.
function isNpmBinWrapper(p) {
  const wrapperPath = resolve(p);
  if (!wrapperPath.split(sep).includes('.bin')) return false;
  try {
    return readFileSync(wrapperPath, 'utf8').includes(basename(AI_VISIBILITY_SCRIPT_PATH));
  } catch {
    return false;
  }
}

const isDirectRun = Boolean(process.argv[1])
  && ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()
    || isNpmBinWrapper(process.argv[1]));

if (isDirectRun) {
  runCheck().catch(err => {
    console.error('❌ AI visibility check failed:', err.message);
    process.exit(1);
  });
}

export {
  fetchWithRetry,
  citedHosts,
  findSiteMention,
  findCompetitorMentions,
  generateMarkdown,
  loadPreviousReport,
  queryPerplexity,
  queryGroq,
  runCheck,
  queryOpenRouter,
  applyPlatformAnswer,
  detectPlatforms,
  openRouterWebEngine,
  listAvailablePlatforms,
  resetOpenRouterBudget,
  resetGroqBudget,
  resetRetryBudget,
  resetRunBudgets,
  OPENROUTER_MAX_REQUESTS,
  GROQ_MAX_REQUESTS,
  RETRY_BUDGET_MS,
  UNMEASURED_BUDGET_CAP,
  UNMEASURED_GROQ_BUDGET_CAP,
};
