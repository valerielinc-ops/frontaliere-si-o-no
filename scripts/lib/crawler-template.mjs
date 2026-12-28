/**
 * Standard Crawler Template — runStandardCrawlerPipeline()
 *
 * THE ONLY SANCTIONED WAY to build a new job crawler.
 * All new crawlers MUST use this template. Do not copy-paste Rapelli or other old crawlers.
 *
 * ═══════════════════════════════════════════════════════════════════════════════
 * ARCHITECTURE — 7-step pipeline
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 *   Step 0: Init          — Timer, summary guard, banner
 *   Step 1: Snapshot      — Read existing jobs from per-crawler slice
 *   Step 2: Fetch         — Call parser's fetchJobs() to get source-locale jobs
 *   Step 3: Merge         — mergePreserveLocaleData() preserves translations + slug stability
 *   Step 4: Diff          — Report new/updated/removed/unchanged counts
 *   Step 5: AI Localize   — Translate titles+descriptions to 4 locales via AI
 *   Step 6: Validate      — Check locale coverage, trusted domains, slug quality
 *   Step 7: Slice+Assemble — Write per-crawler slice → assemble global dataset
 *
 * ═══════════════════════════════════════════════════════════════════════════════
 * SLUG STABILITY — Critical invariants (lessons learned from production bugs)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * 1. The parser sets ONLY source-locale slug: `slugByLocale: { [sourceLang]: slug }`
 *    Other locale slugs are derived by the AI localization step or translate-pending.
 *
 * 2. mergePreserveLocaleData preserves slugByLocale from previous runs.
 *    Never regenerate slugs unconditionally — use isSlugStable() for comparison.
 *
 * 3. writeJobsCrawlerSlice (in assemble-jobs-dataset.mjs) has a FINAL safety net
 *    that strips any previousSlug that matches an active slug. This prevents
 *    self-redirecting bridge pages.
 *
 * 4. The housekeeping step (cleanup-jobs.mjs) auto-skips locale hardening when
 *    JOBS_HOUSEKEEPING_SCOPE is set — avoids double-hardening in separate processes.
 *
 * 5. regenerate-slugs-by-locale.mjs (Phase 3 of translate-pending) also has
 *    a safety net. ALL code paths that write to slice files MUST sanitize
 *    previousSlugs before writing.
 *
 * ═══════════════════════════════════════════════════════════════════════════════
 * CREATING A NEW CRAWLER — 3 files + 1 manifest entry
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * 1. PARSER — scripts/lib/{company-key}-job-parser.mjs
 *    Must export: COMPANY_KEY, COMPANY_NAME, fetchAll{PascalKey}Jobs(),
 *    is{PascalKey}Job(), isTrustedDomain(). Optional: COMPANY_DOMAIN, matchKey().
 *    Import slugify, stripHtml, normalizeSpace from this template — don't duplicate.
 *    See scripts/lib/hopital-du-valais-job-parser.mjs as reference (first template user).
 *
 * 2. RUNNER — scripts/update-{company-key}-jobs.mjs
 *    ~30 lines: imports parser + this template, calls runStandardCrawlerPipeline().
 *
 * 3. WORKFLOW STEPS — data/crawler-manifest.json entry (NOT a standalone
 *    workflow file — consolidation, 2026-07). scaffold-crawler.mjs upserts an
 *    entry describing the dispatch, node setup, crawler run, housekeeping,
 *    commit+push steps into the shared manifest; run
 *    `node scripts/generate-crawler-group-workflows.mjs` afterwards to fold
 *    the new crawler into one of the 24 `.github/workflows/crawler-group-*.yml`
 *    workflows (each bundles ~25 crawlers as concurrent background steps in
 *    ONE job — see that script's header for why).
 *
 * 4. TEST — tests/{company-key}-crawler.test.ts
 *    Parser unit tests: validates job shape, slug format, isCompanyJob(), etc.
 *
 * Use `node scripts/scaffold-crawler.mjs {company-key}` to generate the
 * parser/runner/test + upsert the manifest entry, then run
 * `node scripts/generate-crawler-group-workflows.mjs` to regenerate the
 * group workflows.
 *
 * IMPORTANT: After building the parser, always verify generated URLs by opening
 * them in a browser. SPA career portals (ServiceNow, Workday, SuccessFactors)
 * often require extra path segments or tokens beyond the job ID — without them
 * the URL may silently redirect to the homepage instead of showing the job.
 *
 * ═══════════════════════════════════════════════════════════════════════════════
 * ParsedJob CONTRACT — What fetchJobs() must return
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Each job from fetchJobs() must have these fields (source locale only):
 *
 *   REQUIRED:
 *     id             — Unique stable ID: '{companyKey}-{hash}' (hash from URL or unique field)
 *     slug           — Source-locale slug: slugify(title + company + location)
 *     slugByLocale   — { [sourceLang]: slug } — ONLY source locale, others filled by pipeline
 *     company        — Company display name (e.g. 'Lonza')
 *     companyKey     — Kebab-case key matching COMPANY_KEY (e.g. 'lonza')
 *     title          — Job title in source language
 *     titleByLocale  — { [sourceLang]: title }
 *     description    — Job description text (HTML stripped)
 *     descriptionByLocale — { [sourceLang]: description }
 *     location       — City name (e.g. 'Visp', 'Lugano')
 *     canton         — Swiss canton code ('TI', 'VS', 'GR', etc.)
 *     url            — Canonical job URL on the company's career site.
 *                      MUST be a URL that actually resolves to the job page when
 *                      opened in a browser. Always verify by navigating to it —
 *                      SPA portals (e.g. ServiceNow UXF) may require extra path
 *                      segments or parameters beyond the job ID.
 *     source         — Parser attribution string
 *     sourceLang     — ISO 639-1 code: 'it', 'en', 'de', 'fr'
 *     crawledAt      — ISO 8601 timestamp
 *
 *   RECOMMENDED:
 *     companyDomain  — Company domain (e.g. 'lonza.com')
 *     addressLocality — Same as location
 *     postalCode     — Swiss postal code (e.g. '6900'). Fallback: '6900' (Lugano)
 *     addressRegion  — Canton code (same as canton, e.g. 'TI')
 *     addressCountry — 'CH'
 *     country        — 'CH'
 *     category       — Job category (e.g. 'Ingegneria', 'Amministrazione')
 *     contract       — 'full-time' or 'part-time'
 *     employmentType — Schema.org type: 'FULL_TIME', 'PART_TIME', 'OTHER'
 *     experienceLevel — 'junior', 'mid', 'senior', 'intern'
 *     sector         — Industry sector
 *     currency       — 'CHF'
 *     postedDate     — ISO date string (YYYY-MM-DD)
 *     applyUrl       — Direct application URL
 *     featured       — Boolean (default false)
 *     slugDisambiguator — Stable suffix for companies with duplicate title+company+location
 *                         jobs. Use stableSlugHash(job) from dedicated-crawler-common.mjs
 *                         or a deterministic ID prefix (e.g. first 8 chars of a UUID from
 *                         the job URL). The pipeline (hardenJobLocaleFields, regenerate-
 *                         slugs-by-locale) re-appends this suffix whenever it rebuilds
 *                         slugs, preventing churn. Only needed when the same company posts
 *                         identical-title roles in the same city.
 *
 *   NEVER SET BY PARSER (filled by pipeline):
 *     titleByLocale.{otherLocale}
 *     descriptionByLocale.{otherLocale}
 *     slugByLocale.{otherLocale}
 *     previousSlugs / previousSlugsByLocale
 *     needsRetranslation
 *     qualityScore
 */
import { decode as decodeHTML } from 'html-entities';
import { readJsonFile } from './read-large-json.mjs';
import fs from 'node:fs';
import { writeJsonAtomic } from './atomic-write-json.mjs';
import path from 'node:path';
import { crawlerScratchPathFor } from './crawler-scratch-path.mjs';
import {
  snapshotJobSlugs,
  computeCrawlDiff,
  printCrawlChangeSummary,
  writeCrawlChangeSummaryToGH,
  printPublishedJobUrls,
  writeJobsSummary,
  setCrawlerStartTime,
  getCrawlerElapsedMs,
} from '../jobs-url-helper.mjs';
import {
  CRAWLER_ABORT_KINDS,
  WORKDAY_COOLDOWN_ABORT_KIND,
  isWorkdayCooldownError,
  CRAWLER_FETCH_OUTCOMES,
  fetchOutcomeAllowsStampedEmpty,
  isSuccessfulFilteredEmptyOutcome,
} from './crawler-fetch-outcome.mjs';
import { isAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { normalizeDetailDrop, detailDropSummaryFields } from './crawler-detail-drop.mjs';
import { normalizeCrawlerFetchReceipt } from './crawler-fetch-receipt.mjs';
import { normalizeCrawlerFailureDiagnostic } from './crawler-failure-diagnostic.mjs';
import { buildSpontaneousHousekeepingProof, divertSpontaneousJobs } from './spontaneous-channels.mjs';
import {
  writeJobsCrawlerSlice,
  writeJobsCrawlerSliceVerified,
  writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard,
  markCrawlerSummaryAbortKind,
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from '../assemble-jobs-dataset.mjs';
import { rewritePreparedStoredJobs } from './stored-jobs-soft-exit.mjs';
import {
  runDedicatedBaseCrawler,
  validateDedicatedLocaleCoverage,
  mergePreserveLocaleData,
  detectLang,
  deriveLocalizedSlug,
} from './dedicated-crawler-common.mjs';
import { mergeJobIdentity } from './job-match-key.mjs';
import { listedUnpublishedWarning, splitListedUnpublished } from './listed-vacancy-retention.mjs';
import { keepSlugsUnique } from './unique-slug-guard.mjs';
import { restoreDeferredDetailBodies } from './deferred-detail-body.mjs';
import { stepTiming } from './step-timing.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { selectRetiredSourceProof } from './retired-source-proof.mjs';
import { closureCheckEnabled, closureCheckSummary, keepUnlistedStillOpen } from './unlisted-closure-check.mjs';
import {
  buildThinSourceHousekeepingProof,
  buildSourceBodyFailureHousekeepingProof,
  collectThinSourceJobsForQuarantine,
  dropFailedSourceJobsWithoutValidBody,
  keepStoredSourceBodiesByKey,
  sourceBodyForJob,
} from './stored-source-body.mjs';
import { hasSourceBodyFailure, sourceBodyFailureRecord } from './source-body-failure.mjs';
import { archiveRemovedJobsToSlice, readExpiredSlice } from './expired-jobs-archive.mjs';
import { countResurrectedJobs, flapSummaryFields } from './crawler-flap.mjs';
import { isEmployerAttributionHeld, publishedOnNextDeploy } from './translation-publication-hold.mjs';
import {
  RETRYABLE_STATUS,
  WAF_IP_BLOCK_STATUS,
  isTransientFetchError,
  isConnectionLevelFetchError,
  fetchWithRetry,
  isRetryBudgetExhausted as isRetryBudgetExhaustedError,
} from './transient-fetch.mjs';
import { fetchHtmlViaJinaWithRetry, rescueHtmlIfChallenged } from './jina-proxy.mjs';
import {
  fetchFollowingValidatedRedirects,
  resolveProspectorFetch,
} from './prospector/public-fetch-policy.mjs';
import { assertFeedEndpointHost } from './feed-endpoint-guard.mjs';

// Re-export the shared transient-fetch primitives so existing importers of
// crawler-template keep working and the ATS clients share one classifier.
export { RETRYABLE_STATUS, WAF_IP_BLOCK_STATUS, isTransientFetchError, isConnectionLevelFetchError, fetchWithRetry };
export { fetchFollowingValidatedRedirects } from './prospector/public-fetch-policy.mjs';
export { assertFeedEndpointHost };

/* ── Shared Utilities (re-exported for parser convenience) ──────────── */

/**
 * Standard slugify function. Parsers should use this to build slugs
 * consistently (lowercase, diacritics stripped, alphanumeric+dash only).
 * Trims at word boundary when the cap would split a token.
 *
 * The implementation lives in the dependency-free `./slugify.mjs` so a pure
 * consumer can import it without dragging in this module's fetch stack
 * (`./prospector/public-fetch-policy.mjs` -> npm `undici`). Re-exported here so
 * every existing `import { slugify } from './crawler-template.mjs'` is
 * unchanged.
 */
import { slugify } from './slugify.mjs';
import { restoreExistingSlugIdentity } from './slug-history-journal.mjs';

export { slugify };

/**
 * Environment switch used by the strict validation gate for one crawler.
 * Kebab-case company keys must map to shell-safe underscore names.
 */
export function crawlerStrictEnvVar(companyKey = '') {
  return `JOBS_${String(companyKey).toUpperCase().replace(/-/g, '_')}_STRICT`;
}

/**
 * Build a standard job slug: title-company-location.
 * The result is a clean kebab-case string — no mandatory suffix convention.
 */
export function buildJobSlug(title, companySuffix, maxLength = 90) {
  return slugify(`${title} ${companySuffix}`, maxLength);
}

/**
 * Collapse whitespace runs into single spaces and trim.
 * 87 parsers duplicate this — import from here instead.
 */
export function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/**
 * Build a regex fragment matching a `class` attribute that carries `token`
 * (a regex alternation like `tasks` or `tasks|profile`) as a whole class name,
 * tolerant of quote style and multi-class lists. Matches `class="tasks"`,
 * `class='tasks'`, `class=tasks`, `class="tasks col-6"`, `class="col-6 tasks"`.
 *
 * Shared selector helper for dedicated crawler parsers (Solique, Dualoo
 * tenants, jobalino, …): a vendor markup tweak (extra utility class, single
 * quotes, attr reorder) must NOT silently match nothing → '' → thin-source
 * fail → degraded/de-indexed JobPosting. Centralized here so the four+ parsers
 * that share this construct cannot drift (issue #2118 / PR #2149).
 *
 * @param {string} token regex alternation of whole class names
 * @returns {string} a regex fragment (no anchors; embed inside a larger pattern)
 */
export function classAttrRx(token) {
  return `class=["']?[^"'>]*\\b(?:${token})\\b`;
}

/**
 * Bullet-preserving normalizer for descriptions.
 *
 * Collapses runs of spaces/tabs to a single space but PRESERVES newline
 * structure, so `\n• item` lines extracted from `<li>` tags by `stripHtml`
 * survive into the final output. Use this instead of `normalizeSpace` when
 * normalizing multi-line content (descriptions, detail-page bodies).
 *
 * @param {string} value
 * @returns {string}
 */
export function normalizeDescriptionSpace(value = '') {
  return String(value || '')
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// The two write-time description clean-up steps live in a zero-dependency
// module so the retranslation baseline can hash through them without an
// import cycle (lib/crawler-retranslation-baseline.mjs).
export { normalizeDescriptionBullets, cleanCrawlerArtifacts } from './description-artifacts.mjs';

// Shared with build-plugins and tests — the implementation lives in a
// zero-dependency module so the vite config graph doesn't inherit crawler deps.
export { stripScriptsAndStyles } from './strip-scripts-styles.mjs';

/**
 * Strip HTML tags and decode HTML entities once. Use for description fields.
 */
export function stripHtml(html = '') {
  const stripped = decodeHTML(String(html || '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' '), { scope: 'strict' })
    .replaceAll('\u00a0', ' ')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/ {2,}/g, ' ')
    .trim();
  // Truncate at first inline JS widget signature — SAP SF / Freeform widgets
  // embed `function NAME(...)` blocks at the end that aren't wrapped in
  // <script> tags and survive the strip.
  const fnMatch = stripped.match(/(?:\n|^)\s*(?:\/\/\s*<!\[CDATA\[|\$\(|jQuery\(|function\s+\w*\s*\(|\(function\s*\()/);
  if (fnMatch && fnMatch.index > 0) return stripped.slice(0, fnMatch.index).trimEnd();
  const varMatch = stripped.match(/(?:\n|^)\s*var\s+\w+\s*=\s*(?:window|document|new\s+Object|\{)/);
  if (varMatch && varMatch.index > 0) return stripped.slice(0, varMatch.index).trimEnd();
  return stripped;
}

const DEFAULT_UA = process.env.JOBS_CRAWLER_USER_AGENT ||
  'Mozilla/5.0 (compatible; FrontaliereTicinoBot/2.0; +https://frontaliereticino.ch/)';

// RETRYABLE_STATUS / isTransientFetchError / fetchWithRetry now live in
// ./transient-fetch.mjs (imported + re-exported above) so the ATS clients share
// the SAME classifier. `sleep` stays local — used by the polite-delay paths.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetch JSON with timeout and error handling.
 * When `body` is a plain object/array, it is auto-serialised and Content-Type
 * is set to application/json — no need to stringify or set headers manually.
 *
 * A 200 response whose body is NOT valid JSON (the signature of a WAF/CDN
 * "challenge" page served on an otherwise-OK status, e.g. a WordPress REST
 * listing intermittently returning `<html>…` — #4247 Bucher + Suter) is
 * tagged retryable and re-attempted through the SAME backoff loop as a
 * transient HTTP status, instead of failing the whole crawler on one blip.
 * This does NOT proxy through Jina Reader (unlike fetchHtml() below) —
 * Jina always returns HTML, which would corrupt every retry of a JSON
 * response too, so a plain same-URL retry is the only safe rescue here.
 * @param {string} url
 * @param {Object} [options] — { method, headers, body, timeoutMs, returnResponse, fetchImpl }
 *   When `returnResponse` is true, resolve with `{ data, response }` so a
 *   caller can inspect response headers without changing the default JSON-only
 *   contract. If JSON parsing fails, the thrown error carries the same
 *   `response` and the consumed `responseBody` for a caller that must classify
 *   an HTTP 200 challenge separately from an invalid source payload.
 */
export async function fetchJson(url, options = {}) {
  const timeoutMs = options.timeoutMs || Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const headers = { 'User-Agent': DEFAULT_UA, Accept: 'application/json', ...options.headers };
  const fetchImpl = options.fetchImpl || fetch;
  let { body } = options;
  if (body != null && typeof body === 'object' && !(body instanceof ArrayBuffer) && !(body instanceof ReadableStream)) {
    body = JSON.stringify(body);
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
  }

  return fetchWithRetry(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: options.method || (body ? 'POST' : 'GET'),
        headers,
        body,
        signal: controller.signal,
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} from ${url}`);
        err.status = res.status;
        err.retryable = RETRYABLE_STATUS.has(res.status);
        throw err;
      }
      const text = await res.text();
      try {
        if (options.returnResponse) {
          return { data: JSON.parse(text), response: res };
        }
        return JSON.parse(text);
      } catch (parseErr) {
        const err = new Error(`Invalid JSON from ${url}: ${parseErr?.message || parseErr}`);
        err.retryable = true;
        err.cause = parseErr;
        if (options.returnResponse) {
          err.status = res.status;
          err.response = res;
          err.responseBody = text;
        }
        throw err;
      }
    } finally {
      clearTimeout(timer);
    }
  }, options);
}

export async function fetchHtml(url, options = {}) {
  const timeoutMs = options.timeoutMs || Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const redirectValidator = typeof options.validateRedirectUrl === 'function'
    ? options.validateRedirectUrl
    : null;
  try {
    const html = await fetchWithRetry(async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const requestOptions = {
          method: 'GET',
          headers: { 'User-Agent': DEFAULT_UA, ...options.headers },
          signal: controller.signal,
          ...(options.dispatcher ? { dispatcher: options.dispatcher } : {}),
        };
        const res = redirectValidator
          ? await fetchFollowingValidatedRedirects(url, {
              fetchImpl: options.fetchImpl || (options.dispatcher ? resolveProspectorFetch() : fetch),
              validateUrl: redirectValidator,
              requestOptions,
              maxRedirects: options.maxRedirects ?? 5,
            })
          : await (options.fetchImpl || (options.dispatcher ? resolveProspectorFetch() : fetch))(url, requestOptions);
        if (!res.ok) {
          const err = new Error(`HTTP ${res.status} from ${url}`);
          err.status = res.status;
          err.retryable = RETRYABLE_STATUS.has(res.status);
          throw err;
        }
        return await res.text();
      } finally {
        clearTimeout(timer);
      }
    }, options);
    // 200-but-challenge: the IP-reputation WAF (SiteGround sgcaptcha / Cloudflare,
    // the cambiavalute class #1363) served a challenge page on a 200 to the
    // datacenter egress IP. The fetch "succeeded" HTTP-wise so the connection
    // rescue below never fires — re-fetch the real page through Jina's clean IP.
    // Genuine pages pass through unchanged (zero cost).
    // A proxy would hide its redirect chain and effective destination from the
    // caller's URL policy. Restricted fetches therefore stay fail-closed.
    if (redirectValidator) return html;
    return await rescueHtmlIfChallenged(html, url, { timeoutMs });
  } catch (err) {
    // Route to the Jina Reader proxy (reliable egress + real browser → raw HTML)
    // so the data IS collected rather than failing. Two distinct cases qualify:
    //
    //  1. Connection-level failure (no HTTP response ever received): the runner's
    //     datacenter egress can't reach an otherwise-healthy site (~1-3% of
    //     fetches/wave; sites return 200 from a clean IP).
    //
    //  2. IP-reputation WAF hard status (403/406/415/451): the server DID respond,
    //     but with an anti-bot fence keyed on the DATACENTER egress IP, not on the
    //     content — the same source returns a normal 200/301 to a residential/Jina
    //     IP (observed: air-zermatt.ch/jobs → HTTP 415 from CI, 301→200 from a
    //     clean IP, #2025). The earlier "a 4xx means egress works, Jina can't
    //     help" reasoning does NOT hold for this class: Jina's clean IP clears the
    //     fence. Genuine 4xx (404/410 gone, 401 auth) are NOT in the set — Jina
    //     can't help there, so they propagate unchanged. If Jina also fails it
    //     returns null and the ORIGINAL error re-throws, so behaviour for a real
    //     break is unchanged (just one extra proxy attempt).
    //
    // (fetchJson is intentionally NOT proxied — Jina returns HTML, which would
    // corrupt a JSON response.)
    if (!redirectValidator && (isConnectionLevelFetchError(err) || WAF_IP_BLOCK_STATUS.has(err?.status))) {
      // Retry the proxy itself: Jina's egress IP can be transiently 429'd or
      // WAF-blocked (200 challenge/empty body) — a retry lands on a different
      // Jina IP and usually succeeds. Returns null on exhaustion → safe-fail by
      // re-throwing the original error (dataset preserved). Body validation +
      // original-error preservation live in the shared helper.
      const html = await fetchHtmlViaJinaWithRetry(url, { timeoutMs });
      if (html != null) return html;
    }
    throw err;
  }
}

/**
 * Fetch HTML while persisting cookies across the redirect chain.
 *
 * Native `fetch` follows redirects automatically but DROPS Set-Cookie between
 * hops (it has no cookie jar), so it cannot clear cookie-challenge WAFs. The
 * Airlock Gateway "AL_CHK" cookie-check fronting Swiss defense/gov sites such as
 * www.ruag.ch sets a cookie and 307-redirects to /cookie-check; without the
 * cookie resent on the follow-up hop the chain dead-ends at HTTP 400 (so the
 * facet listing yields zero links). This helper follows redirects MANUALLY with
 * a per-attempt cookie jar, resending accumulated cookies on each hop exactly as
 * a browser would, so the challenge completes and the real page is returned.
 *
 * Use it for listing/index fetches behind such a challenge. fetchHtml() stays
 * the default for plain pages — it also carries the Jina IP-block fallback this
 * helper deliberately omits (a cookie wall is not an IP-reputation block).
 *
 * By default the cookie jar is fresh per call (and per retry attempt within a
 * call) — right for a challenge that completes within one redirect chain.
 * Callers that need the session to survive ACROSS several SEPARATE calls
 * (e.g. a paginated listing where page 2 must resend the cookie page 1 set —
 * Umantis/KSA, issue #4057) can pass their own `Map` via `options.cookieJar`;
 * it is read AND mutated in place, so it carries forward to the next call
 * instead of being discarded.
 *
 * @param {string} url
 * @param {Object} [options] — { timeoutMs, headers, maxRedirects, cookieJar }
 */
export async function fetchHtmlWithCookies(url, options = {}) {
  const timeoutMs = options.timeoutMs || Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const maxRedirects = options.maxRedirects ?? 8;
  return fetchWithRetry(async () => {
    const jar = options.cookieJar instanceof Map ? options.cookieJar : new Map();
    let currentUrl = url;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res;
      try {
        const cookieHeader = jar.size
          ? [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
          : undefined;
        res = await fetch(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          headers: {
            'User-Agent': DEFAULT_UA,
            Accept: 'text/html,application/xhtml+xml',
            ...options.headers,
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      // Absorb every Set-Cookie into the jar so the next hop resends them.
      for (const cookie of res.headers.getSetCookie?.() ?? []) {
        const nameValue = cookie.split(';')[0];
        const eqIdx = nameValue.indexOf('=');
        if (eqIdx > 0) jar.set(nameValue.slice(0, eqIdx).trim(), nameValue.slice(eqIdx + 1).trim());
      }
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.arrayBuffer().catch(() => {}); // drain body to free the socket
        if (!location) break;
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} from ${currentUrl}`);
        err.status = res.status;
        err.retryable = RETRYABLE_STATUS.has(res.status);
        throw err;
      }
      return await res.text();
    }
    throw new Error(`Too many redirects (>${maxRedirects}) fetching ${url}`);
  }, options);
}

/**
 * Terminal `.catch` handler for crawlers that run a CUSTOM main() instead of
 * runStandardCrawlerPipeline (which has its own connection-level guard).
 *
 * A connection-level fetch failure (egress could not reach an otherwise-healthy
 * source; no HTTP response received) is INFRA, not a source change. Exiting 1
 * here opens a "Crawler Failure" issue every run and risks de-indexing a live
 * employer. We instead exit 0 and preserve valid stored rows, quarantining
 * only thin-source rows through the shared soft-exit path — the same outcome
 * as an empty fetch. A *persistent* outage is still surfaced by the
 * crawler-health monitor (3 consecutive 0-job runs → broken issue), so nothing
 * is silently buried. A thrown HTTP status (403/404/5xx) means the server DID
 * respond → genuine break → exit 1 so it surfaces immediately.
 *
 * Usage: `main().catch((err) => exitCrawlerOnError(err, 'Company Label'));`
 */
/**
 * Warn when a single-shot listing fetch (fixed page-size/limit query param,
 * no offset pagination) comes back with exactly `cap` results — the
 * canonical signal that the real listing count may have exceeded the
 * hardcoded cap and been silently truncated (issue #3436). If the API
 * response carries its own `total`/`count` metadata, pass it as `total` for
 * a precise check instead of the `count === cap` heuristic.
 *
 * Pure logging — never throws, never changes control flow.
 */
export function warnIfListingAtCap({ label, count, cap, total }) {
  if (typeof total === 'number' && total > count) {
    console.warn(
      `⚠️  ${label}: API reports ${total} total listings but only ${count} were fetched (cap=${cap}). Listing is truncated — add pagination.`,
    );
    return true;
  }
  if (typeof total !== 'number' && count === cap) {
    console.warn(
      `⚠️  ${label}: fetched exactly the cap (${cap}) with no total/count field to verify completeness. If the real listing count ever exceeds ${cap}, jobs will be silently dropped — verify live count or add pagination.`,
    );
    return true;
  }
  return false;
}

export function exitCrawlerOnError(err, label = 'crawler') {
  if (isWorkdayCooldownError(err)) {
    markCrawlerSummaryAbortKind(WORKDAY_COOLDOWN_ABORT_KIND);
    console.log(`\n⚠️ ${label}: ${err.message}. Keeping existing jobs.`);
    process.exit(0);
  }
  if (isConnectionLevelFetchError(err)) {
    markCrawlerSummaryAbortKind('connection-level-fetch');
    console.log(
      `\n⚠️ ${label}: connection-level fetch failure after retries + proxy fallback (${err?.message || err}). Keeping existing jobs (no de-index).`,
    );
    process.exit(0);
  }
  if (isRetryBudgetExhaustedError(err)) {
    // Custom-main crawlers have no mutable `counts` object, so preserve the
    // response-vs-connection distinction in the guard summary itself.
    markCrawlerSummaryAbortKind('retryable-http-response');
    console.log(
      `\n⚠️ ${label}: retryable HTTP response exhausted its retry budget (${err?.message || err}). Keeping existing jobs (no de-index).`,
    );
    process.exit(0);
  }
  if (err?.feedEndpointUnavailable) {
    markCrawlerSummaryAbortKind('connection-level-fetch');
    console.log(
      `\n⚠️ ${label}: ${err?.message || err}. Keeping existing jobs (no de-index).`,
    );
    process.exit(0);
  }
  console.error(`❌ ${label} crawler failed: ${err?.message || err}`);
  process.exit(1);
}

/**
 * Verify that a URL resolves without redirecting to a different path.
 * Useful for validating SPA job detail URLs that may silently redirect
 * to the homepage when a required path segment is missing.
 * Returns true if the URL stays on the same path; false if it redirects.
 */
export async function verifyUrlNoRedirect(url, options = {}) {
  const timeoutMs = options.timeoutMs || 10000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { 'User-Agent': DEFAULT_UA, ...options.headers },
      redirect: 'follow',
      signal: controller.signal,
    });
    const finalUrl = res.url || url;
    const samePath = new URL(finalUrl).pathname === new URL(url).pathname;
    return { ok: res.ok, redirected: !samePath, finalUrl };
  } catch {
    return { ok: false, redirected: false, finalUrl: url };
  } finally {
    clearTimeout(timer);
  }
}

/* ── Config Types ───────────────────────────────────────────────────── */

/**
 * @typedef {Object} CrawlerConfig
 * @property {string}   companyKey          — Unique kebab-case key (e.g. 'lonza')
 * @property {string}   companyLabel        — Display name for logs (e.g. 'Lonza')
 * @property {Function} fetchJobs           — async ({ existingJobs }) => ParsedJob[] or
 *                                             { jobs: ParsedJob[], ...metadata }.
 *                                             Source-locale only. The argument
 *                                             is optional for legacy parsers.
 * @property {Function} isCompanyJob        — (job) => boolean. Matches this company's jobs.
 * @property {string}   [root]              — Project root (default: cwd)
 * @property {string}   [defaultSourceLang] — Fallback source language (default: 'it')
 * @property {Function} [isTrustedDomain]   — (url) => boolean. For URL validation.
 * @property {boolean}  [closureCheck]       — A closed vacancy can be told on its page: an ad
 *                                             gone from the listing gets an extension while open.
 * @property {Function} [matchKey]          — Custom URL matching for merge dedup
 * @property {boolean}  [preserveExistingSlugs] — Keep every existing active slug for matched stable IDs
 * @property {boolean}  [preserveExistingOnIncompleteDetail] — An explicit partial detail result may upsert only
 * @property {(jobs: object[]|undefined|null) => boolean} [validateAuthoritativeSnapshot] — Throws unless the fresh batch proves a complete source snapshot
 * @property {boolean}  [allowAuthoritativeEmptySnapshot] — With a validator: `true` publishes the
 *   validated zero instead of keeping stale rows. Without a validator: leave it unset and an empty
 *   batch stamped by `markAuthoritativeEmptySnapshot` is honoured by default; `false` opts out.
 * @property {'all'|'empty-only'} [authoritativeSnapshotScope] — Limit source authority to proven empty snapshots; non-empty partial batches keep miss grace
 * @property {Object}   [baseCrawlerOpts]   — Extra options for runDedicatedBaseCrawler
 * @property {(jobs: object[]) => (object[]|void)} [prepareExistingJobs] — Called with this
 *   company's stored jobs right before the merge, and on a run that parses no job
 *   (`rewritePreparedStoredJobs` in stored-jobs-soft-exit.mjs). It may repair them
 *   in place or return a replacement array. Used to remove text the crawler itself
 *   once wrote into stored jobs, which the merge would otherwise keep.
 */

/**
 * Validator verdict: accounting proven, coverage NOT complete. See
 * `evaluateAuthoritativeSnapshot`. A string, not a boolean, so a validator that
 * returns `false` on failure keeps failing closed.
 */
export const SNAPSHOT_VALIDATED_PARTIAL = 'validated-partial-snapshot';

/**
 * Evaluate the authoritative-snapshot contract. A zero may be published on
 * exactly two kinds of evidence:
 *
 *   1. Runner-wired: a source-specific validator proves the batch AND the
 *      caller passes `allowAuthoritativeEmptySnapshot: true`. An opt-in without
 *      a validator still has no effect on an unstamped batch.
 *   2. Parser-stamped (default, no runner wiring): the caller passes NO
 *      validator, has not set `allowAuthoritativeEmptySnapshot: false`, and
 *      the empty batch carries the `markAuthoritativeEmptySnapshot` stamp. The
 *      stamp is the proof — the parser only applies it after reading the
 *      source's own "no open positions" state — so requiring the runner to
 *      repeat it in three lines of wiring added nothing but one PR per company.
 *      Authority is `empty-only` by construction: a non-empty batch is never
 *      stamped, so it keeps the ordinary miss-grace path.
 *
 * The stamp is non-enumerable and lives on the array instance: a batch that was
 * filtered, spread or rebuilt after stamping is a bare `[]` again and stays
 * fail-closed (`no-jobs-parsed`). A run whose own fetch verdict is a failure
 * (`anti_bot_block`, `selector_miss`, …) is never default-proof either: the two
 * claims contradict each other, and the failure is the safe one to believe.
 *
 * A validator may also return `SNAPSHOT_VALIDATED_PARTIAL`: its accounting
 * checks held (it still throws when they do not), but the batch is by its own
 * admission not the whole source — e.g. fachkraft's `max-observed` listing,
 * whose pagination repeats and therefore skips cards. Such a batch is
 * published, and every stored job it does not contain keeps the ordinary miss
 * grace (277-538 live jobs retired per run, back 1-2 runs later).
 *
 * @param {object[]|undefined|null} parsedJobs
 * @param {{
 *   validateAuthoritativeSnapshot?: (jobs: object[]|undefined|null) => boolean|typeof SNAPSHOT_VALIDATED_PARTIAL,
 *   allowAuthoritativeEmptySnapshot?: boolean,
 *   authoritativeSnapshotScope?: 'all'|'empty-only',
 *   companyLabel?: string,
 *   fetchOutcome?: string|null,
 * }} [options]
 * @returns {{ authoritativeSnapshotVerified: boolean, authoritativeEmptySnapshot: boolean, partialSnapshotValidated?: true }}
 */
export function evaluateAuthoritativeSnapshot(parsedJobs, options = {}) {
  const {
    validateAuthoritativeSnapshot,
    allowAuthoritativeEmptySnapshot,
    authoritativeSnapshotScope = 'all',
    companyLabel = 'Crawler',
    fetchOutcome = null,
  } = options;
  if (!['all', 'empty-only'].includes(authoritativeSnapshotScope)) {
    throw new Error(`${companyLabel}: invalid authoritative snapshot scope`);
  }
  let authoritativeSnapshotVerified = false;
  let partialSnapshotValidated = false;
  const snapshotIsWithinAuthorityScope = authoritativeSnapshotScope === 'all'
    || (Array.isArray(parsedJobs) && parsedJobs.length === 0);
  if (validateAuthoritativeSnapshot && snapshotIsWithinAuthorityScope) {
    const verdict = validateAuthoritativeSnapshot(parsedJobs);
    if (verdict === SNAPSHOT_VALIDATED_PARTIAL) {
      partialSnapshotValidated = true;
    } else if (verdict !== true) {
      throw new Error(`${companyLabel}: authoritative snapshot validator did not return true`);
    } else {
      authoritativeSnapshotVerified = true;
    }
  }
  const stampedProofHonoured = !validateAuthoritativeSnapshot
    && allowAuthoritativeEmptySnapshot !== false
    && fetchOutcomeAllowsStampedEmpty(fetchOutcome)
    && isAuthoritativeEmptySnapshot(parsedJobs);
  if (stampedProofHonoured) authoritativeSnapshotVerified = true;
  return {
    authoritativeSnapshotVerified,
    // Only present when the validator said so: the two-field shape stays the
    // contract for every validator that never returns the partial verdict.
    ...(partialSnapshotValidated ? { partialSnapshotValidated: true } : {}),
    authoritativeEmptySnapshot: Boolean(
      authoritativeSnapshotVerified
      && (stampedProofHonoured || allowAuthoritativeEmptySnapshot)
      && Array.isArray(parsedJobs)
      && parsedJobs.length === 0
    ),
  };
}

/**
 * Normalize the fetch result while keeping parser metadata outside the jobs
 * array. Arrays with attached fields remain supported for legacy crawlers, but
 * new parsers can return `{ jobs, fetchOutcome }` so an intermediate
 * `.filter()`/`.map()` cannot discard the verdict (issue #8069).
 *
 * @param {unknown} fetchResult
 * @returns {{ jobs: object[]|undefined, metadata: object }}
 */
export function normalizeCrawlerFetchResult(fetchResult) {
  if (Array.isArray(fetchResult)) {
    return { jobs: fetchResult, metadata: fetchResult };
  }
  if (fetchResult && typeof fetchResult === 'object') {
    return {
      jobs: Array.isArray(fetchResult.jobs) ? fetchResult.jobs : undefined,
      metadata: fetchResult,
    };
  }
  return { jobs: undefined, metadata: {} };
}

/**
 * Build the typed failure consumed by the standard pipeline when a custom
 * parser cannot prove a complete detail snapshot. Keeping the error contract
 * here prevents custom runners from exiting before the summary guard records
 * the fail-closed observation.
 *
 * @param {string} message
 * @param {number} candidates
 * @param {number} rejected
 * @returns {Error & {specDetailDrop: {candidates: number, gone: number, rejected: number}, specDiscoveredCount: number}}
 */
export function createCrawlerDetailSnapshotFailure(message, candidates, rejected) {
  const candidateCount = Number.isInteger(candidates) && candidates >= 0 ? candidates : 0;
  const rejectedCount = Number.isInteger(rejected) && rejected >= 0
    ? Math.min(candidateCount, rejected)
    : 0;
  const error = new Error(message);
  error.specDetailDrop = {
    candidates: candidateCount,
    gone: 0,
    rejected: rejectedCount,
  };
  error.specDiscoveredCount = candidateCount;
  return error;
}

function normalizeWeisseArenaJobNumber(value) {
  const jobNumber = String(value ?? '').trim().toUpperCase();
  return /^WAG\d+$/.test(jobNumber) ? jobNumber : '';
}

/**
 * Validate the partial listing receipt and bind each corroborated omission
 * to its stored job. Null rejects the receipt. An empty array means that
 * there are no omissions. Offset pagination itself authorizes no removals.
 */
export function verifiedWeisseArenaOmissionProof({ companyKey, fetchMetadata, parsedJobs, existingJobs }) {
  if (companyKey !== 'weisse-arena' || !Array.isArray(parsedJobs)) return null;

  const snapshot = fetchMetadata?.sourceListingSnapshot;
  const listingIdentities = snapshot?.listingIdentities;
  const processedIdentities = snapshot?.processedIdentities;
  const listingJobNumbers = snapshot?.listingJobNumbers;
  const processedJobNumbers = snapshot?.processedJobNumbers;
  const listingCount = snapshot?.listingCount;
  const minimumExpectedCount = snapshot?.minimumExpectedCount;
  const terminalJobsCount = snapshot?.terminalJobsCount;
  const baselineJobIds = snapshot?.baselineJobIds;
  const currentJobIds = snapshot?.currentJobIds;
  const absenceVerifiedJobIds = snapshot?.absenceVerifiedJobIds;

  if (
    snapshot?.source !== companyKey
    || snapshot.coverage !== 'observed'
    || !Number.isSafeInteger(snapshot.pageCount)
    || snapshot.pageCount < 1
    || !Number.isSafeInteger(listingCount)
    || listingCount < 0
    || !Number.isSafeInteger(minimumExpectedCount)
    || minimumExpectedCount < 0
    || listingCount < minimumExpectedCount
    || !Number.isSafeInteger(snapshot.terminalOffset)
    || snapshot.terminalOffset !== listingCount
    || !Number.isSafeInteger(terminalJobsCount)
    || terminalJobsCount < 0
    || typeof snapshot.terminalJobsOmitted !== 'boolean'
    || (snapshot.terminalJobsOmitted && terminalJobsCount !== 0)
    || !Array.isArray(existingJobs)
    || !Array.isArray(baselineJobIds)
    || !Array.isArray(currentJobIds)
    || !Array.isArray(absenceVerifiedJobIds)
    || !Array.isArray(listingIdentities)
    || !Array.isArray(processedIdentities)
    || !Array.isArray(listingJobNumbers)
    || !Array.isArray(processedJobNumbers)
    || snapshot.processedCount !== listingCount
    || fetchMetadata.discoveredCount !== listingCount
    || parsedJobs.length !== listingCount
    || listingIdentities.length !== listingCount
    || processedIdentities.length !== listingCount
    || listingJobNumbers.length !== listingCount
    || processedJobNumbers.length !== listingCount
  ) return null;

  // Tie the receipt to the slice passed to the parser and to the parsed
  // URLs. Each omitted ID needs its own detail evidence from both sides of
  // the scan. This does not assert consistency across listing responses.
  const jobIdFromUrl = (job) => {
    try {
      const url = new URL(job?.url || '');
      const ids = url.searchParams.getAll('jobId');
      const raw = ids.length === 1 ? ids[0] : '';
      const number = /^\d+$/.test(raw) ? Number(raw) : NaN;
      if (url.protocol !== 'https:'
        || !['weissearena.com', 'www.weissearena.com'].includes(url.hostname.toLowerCase())
        || url.pathname !== '/jobs/details.html'
        || !Number.isSafeInteger(number) || number <= 0) return '';
      return String(number);
    } catch { return ''; }
  };
  const validIds = (ids) => ids.every((id) => typeof id === 'string'
    && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)))
    && new Set(ids).size === ids.length;
  const actualBaseline = existingJobs.map(jobIdFromUrl);
  const actualCurrent = parsedJobs.map(jobIdFromUrl);
  const baselineSet = new Set(baselineJobIds);
  const currentSet = new Set(currentJobIds);
  const absentSet = new Set(absenceVerifiedJobIds);
  const omittedIds = actualBaseline.filter((id) => !currentSet.has(id));
  if (
    !validIds(actualBaseline) || !validIds(actualCurrent)
    || !validIds(baselineJobIds) || !validIds(currentJobIds) || !validIds(absenceVerifiedJobIds)
    || actualBaseline.length !== baselineJobIds.length
    || actualBaseline.some((id) => !baselineSet.has(id))
    || actualCurrent.length !== currentJobIds.length
    || actualCurrent.some((id) => !currentSet.has(id))
    || (omittedIds.length > 0 && (snapshot.terminalJobsOmitted !== true || terminalJobsCount !== 0))
    || omittedIds.length !== absentSet.size
    || omittedIds.some((id) => !absentSet.has(id))
  ) return null;

  const normalizedListingNumbers = listingJobNumbers.map(normalizeWeisseArenaJobNumber);
  const normalizedProcessedNumbers = processedJobNumbers.map(normalizeWeisseArenaJobNumber);
  const normalizedListingIdentities = listingIdentities.map(normalizeWeisseArenaJobNumber);
  const normalizedProcessedIdentities = processedIdentities.map(normalizeWeisseArenaJobNumber);
  const normalizedParsedNumbers = parsedJobs.map((job) => normalizeWeisseArenaJobNumber(job?.jobNumber));
  const listingRowsVerified = normalizedListingIdentities.every((identity, index) => identity && identity === normalizedListingNumbers[index])
    && new Set(normalizedListingIdentities).size === listingCount
    && normalizedProcessedIdentities.every((identity, index) => identity === normalizedListingIdentities[index])
    && normalizedProcessedNumbers.every((jobNumber, index) => jobNumber === normalizedListingNumbers[index])
    && normalizedParsedNumbers.every((jobNumber, index) => jobNumber === normalizedListingNumbers[index]);
  if (!listingRowsVerified) return null;

  return existingJobs.flatMap((job, index) => absentSet.has(actualBaseline[index])
    ? [{ job, reason: 'talentlink-detail-confirmed-absence', definitive: true }]
    : []);
}

// A source-specific parser may report how many otherwise-valid listings it
// discarded because it could not derive a per-vacancy detail URL. Once that
// loss exceeds 40% of the existing slice, keep the old slice: the ordinary
// anti-shrink guard only reacts to the resulting job count and deliberately
// allows a 40%-retained large slice through, which would make this failure
// mode silently archive live pages.
export const MISSING_DETAIL_URL_MAX_RATIO = 0.4;

/**
 * Restore the active slug identity of jobs already present in a crawler slice.
 *
 * The implementation lives in `scripts/lib/slug-history-journal.mjs` (issue
 * #6908): it is the one operation that writes the slug fields backwards, from
 * the previous on-disk version onto the fresh one, so it belongs with the
 * other journal primitives and not here. This re-export exists so the five
 * existing call sites (this module, `assemble-jobs-dataset.mjs`,
 * `update-ibsa-jobs.mjs` and the crawler tests) keep their import path — and,
 * more to the point, so there is no second copy for them to reach instead.
 *
 * Do not reinline it. `tests/slug-write-encapsulation.test.ts` no longer pins
 * a direct-write budget for this module, so a reinlined copy fails the ratchet
 * as a brand-new unjournaled slug writer.
 */
export { restoreExistingSlugIdentity };

/* ── Pipeline ───────────────────────────────────────────────────────── */

/**
 * Run the standard 7-step crawler pipeline.
 *
 * This is the ONLY function crawlers need to call. All complexity
 * (merging, slug stability, AI localization, validation, assembly)
 * is handled internally.
 *
 * @param {CrawlerConfig} config
 */
export async function runStandardCrawlerPipeline(config) {
  const {
    companyKey,
    companyLabel,
    root = path.resolve(process.cwd()),
    fetchJobs,
    isCompanyJob,
    defaultSourceLang = 'it',
    isTrustedDomain,
    matchKey,
    preserveExistingSlugs = false,
    preserveExistingOnIncompleteDetail = false,
    validateAuthoritativeSnapshot,
    // No default on purpose: `undefined` (stamped proof honoured) and `false`
    // (explicit opt-out) are different answers — see evaluateAuthoritativeSnapshot.
    allowAuthoritativeEmptySnapshot,
    authoritativeSnapshotScope = 'all',
    baseCrawlerOpts = {},
    prepareExistingJobs,
    closureCheck,
  } = config;

  if (!companyKey || !companyLabel || !fetchJobs || !isCompanyJob) {
    throw new Error('CrawlerConfig missing required fields: companyKey, companyLabel, fetchJobs, isCompanyJob');
  }

  const DATA_JOBS = crawlerScratchPathFor(companyKey);

  // ─── Step 0: Init ───────────────────────────────────────────
  stepTiming('step0-init-start');
  setCrawlerStartTime();
  // `counts.discovered` (issue #5945, mirrors update-baronie-jobs.mjs) lets a
  // fetchJobs() that returns either a legacy array with an optional
  // `.discoveredCount` property or a structured `{ jobs, discoveredCount }`
  // result report the pre-filter candidate count — even on the
  // "0 jobs after filtering" early return below — so check-crawler-health can
  // classify "found candidates, filtered to 0" as healthy instead of broken,
  // without a human adding the slug to EMPTY_OK_CRAWLERS. Parsers that don't
  // set `.discoveredCount` leave counts.discovered null — unchanged behaviour.
  // `counts.parsed` (issue #7707) is the complementary post-parser count: how
  // many jobs the parser emitted AFTER its own geographic filter and BEFORE
  // this pipeline's merge/expiry/localization/validation/slice stages. Without
  // it, a run that the pipeline empties for a NON-geographic reason is
  // indistinguishable from a geographic filter-empty (`discovered > 0`,
  // `written === 0`) and check-crawler-health calls a broken crawler healthy.
  // `counts.lastFetchOutcome` (issue #7897) is the run's own verdict on WHY it
  // ended up empty, when its parser can tell: `ok`, `anti_bot_block`,
  // `selector_miss`, `source_extraction_failed`, `filtered_empty`,
  // `connection_error`, `exhausted_retry`, `robots_disallowed` or
  // `feed_endpoint_unavailable`. `discovered`/`parsed`
  // let the monitor INFER a cause by comparing counts; this reports one observed
  // at the fetch/parse boundary, which is the only place an anti-bot block and a dead
  // selector are distinguishable at all. It rides the same `counts` object so
  // the exit-guard slice carries it too — the zero-match boundary is precisely
  // the run whose cause matters most. Parsers that don't set `.fetchOutcome`
  // leave it null: unchanged behaviour.
  const counts = {
    discovered: null,
    parsed: null,
    lastFetchOutcome: null,
    abortKind: null,
    detailDrop: null,
    fetchReceipt: null,
    sourceBodyFailures: [],
  };
  registerCrawlerSummaryGuard(companyKey, companyLabel, counts);
  console.log('═══════════════════════════════════════════════');
  console.log(`  ${companyLabel} — Standard Crawler Pipeline`);
  console.log('═══════════════════════════════════════════════\n');

  // ─── Step 1: Snapshot ───────────────────────────────────────
  stepTiming('step1-snapshot-start');
  // Read from per-crawler slice (preferred) or monolithic jobs.json (fallback).
  const existingJobs = readExistingCrawlerJobs(companyKey, DATA_JOBS);
  const companyExisting = existingJobs.filter(isCompanyJob);
  const beforeSnapshot = snapshotJobSlugs(companyExisting);
  const rewriteStoredJobsOnSoftExit = () => rewritePreparedStoredJobs({
    prepare: prepareExistingJobs,
    storedJobs: companyExisting,
    companyKey,
    companyLabel,
    write: (jobs, options) => writeJobsCrawlerSliceVerified(companyKey, jobs, {
      isTargetJob: isCompanyJob,
      preserveExistingSlugs,
      ...options,
    }),
    assemble: () => assembleJobsDataset(),
  });
  // The exit for a run that ends without publishing after the fetch returned
  // and cannot prove a source-level zero. Such a run leaves the same
  // exit-guard receipt (`total: 0, earlyExit: true`), so the cause has to
  // travel in `counts.abortKind` or the monitor can only say "cause not
  // reported". A parser-proven `filtered_empty` result is handled separately
  // below: it writes a non-abort summary because the source was observed and
  // the parser proved that its own geographic filter removed every candidate.
  // `rewriteStoredJobs` is the branch's own stored-slice housekeeping
  // (thin-source quarantine lives there) and is passed in, not decided here,
  // so each abort branch keeps exactly its own call.
  const finishWithoutPublish = async ({ kind, rewriteStoredJobs = null }) => {
    if (!CRAWLER_ABORT_KINDS.has(kind)) {
      // The exit guard drops an unknown name to `null`: fail loudly instead.
      throw new Error(`${companyLabel}: unknown crawler abort kind "${kind}"`);
    }
    counts.abortKind = kind;
    if (rewriteStoredJobs) await rewriteStoredJobs();
  };

  // ─── Step 2: Fetch ──────────────────────────────────────────
  stepTiming('step2-fetch-start');
  // Parser returns source-locale jobs only. DO NOT set non-source locale fields.
  let parsedJobs;
  let fetchMetadata;
  try {
    const fetchResult = await fetchJobs({ existingJobs: companyExisting });
    ({ jobs: parsedJobs, metadata: fetchMetadata } = normalizeCrawlerFetchResult(fetchResult));
  } catch (err) {
    if (isWorkdayCooldownError(err)) {
      console.log(`\n⚠️ ${companyLabel}: ${err.message}. Keeping existing jobs.`);
      return finishWithoutPublish({ kind: WORKDAY_COOLDOWN_ABORT_KIND });
    }
    counts.fetchReceipt = normalizeCrawlerFetchReceipt(err?.specFetchReceipt);
    // A robots-disallowed source is a deterministic source-policy boundary,
    // not a transient transport failure. The producer has already checked
    // source policy without requesting the path; preserve the slice and carry
    // the typed outcome so crawler-health can point to the required source
    // contract instead of interpreting this as an empty feed.
    if (err?.fetchOutcome === 'robots_disallowed') {
      counts.discovered = 0;
      counts.parsed = 0;
      counts.lastFetchOutcome = 'robots_disallowed';
      counts.abortKind = 'robots-disallowed';
      console.warn(
        `\n⚠️ ${companyLabel}: configured listing path is disallowed by robots; no request made. `
        + 'Keeping the existing slice until an authorized source contract is available.',
      );
      return finishWithoutPublish({ kind: 'robots-disallowed' });
    }
    // Connection-level fetch failure = the runner's datacenter egress could not
    // reach an otherwise-healthy source (transient IP-reputation / egress block,
    // ~1-3% of fetches per wave; sites return 200 from a clean IP). This is
    // INFRA, not a source change: hard-failing here would open a "Crawler
    // Failure" issue every run AND risk de-indexing a live employer's TI/GR
    // pages. Preserve valid stored rows, quarantining only thin-source rows
    // through the shared soft-exit path — exactly the same outcome as an empty
    // fetch. A *persistent* outage is still caught by
    // the crawler-health monitor (3 consecutive 0-job runs → broken issue).
    //
    // Connection-level ONLY (no HTTP response ever received): a thrown HTTP
    // status (403 anti-bot, 404 source-gone, persistent 5xx) means the server
    // DID respond — that is a genuine break and MUST still surface, so it
    // propagates. The fetchHtml layer has already exhausted its Jina clean-IP
    // fallback before re-throwing a connection-level error here, so this is the
    // last-resort guard after the proxy could not help either.
    if (isConnectionLevelFetchError(err)) {
      counts.lastFetchOutcome = 'connection_error';
      counts.abortKind = 'connection-level-fetch';
      console.log(
        `\n⚠️ ${companyLabel}: connection-level fetch failure after retries + proxy fallback (${err.message}). Keeping existing jobs.`,
      );
      await rewriteStoredJobsOnSoftExit();
      return;
    }
    if (isRetryBudgetExhaustedError(err)) {
      counts.lastFetchOutcome = 'exhausted_retry';
      counts.abortKind = 'retryable-http-response';
      console.log(
        `\n⚠️ ${companyLabel}: retryable HTTP response exhausted its retry budget (${err?.message || err}). Keeping existing jobs.`,
      );
      await rewriteStoredJobsOnSoftExit();
      return;
    }
    if (err?.feedEndpointUnavailable) {
      counts.lastFetchOutcome = 'feed_endpoint_unavailable';
      counts.abortKind = 'connection-level-fetch';
      console.log(
        `\n⚠️ ${companyLabel}: ${err.message}. Keeping existing jobs.`,
      );
      await rewriteStoredJobsOnSoftExit();
      return;
    }
    // Anti-bot fence exhausted across realistic-UA + Jina clean IP + Playwright
    // (err.antiBotExhausted, set by the jobup feed client). The clean Jina IP
    // being blocked too makes this an IP-reputation/WAF transient, not a source
    // change — same soft-exit semantics as a connection-level failure: keep the
    // existing slice, no de-index, no "Crawler Failure" issue every run. A
    // persistent outage is still caught by the crawler-health monitor.
    if (err?.antiBotExhausted) {
      counts.lastFetchOutcome = 'connection_error';
      counts.abortKind = 'connection-level-fetch';
      console.log(
        `\n⚠️ ${companyLabel}: anti-bot fence exhausted (UA + Jina + Playwright) for ${err.message}. Keeping existing jobs.`,
      );
      await rewriteStoredJobsOnSoftExit();
      return;
    }
    // A prospector spec can observe listing links but lose too many detail
    // pages to prove a complete snapshot. Treat that as a parser/source
    // extraction failure and keep the previous slice untouched; publishing
    // the surviving rows would turn a transient detail outage into live-job
    // expiry and later resurrection (the Stellenpartner health incident).
    if (err?.specDetailDrop && Number.isInteger(err?.specDiscoveredCount)) {
      counts.discovered = err.specDiscoveredCount;
      counts.parsed = 0;
      counts.lastFetchOutcome = 'source_extraction_failed';
      counts.detailDrop = normalizeDetailDrop(err.specDetailDrop);
      console.warn(
        `\n⚠️ ${companyLabel}: spec detail snapshot incomplete; keeping existing jobs `
        + `(${counts.detailDrop?.dropped ?? 'unknown'}/${counts.detailDrop?.candidates ?? 'unknown'} dropped).`,
      );
      return finishWithoutPublish({ kind: 'source-extraction-failed' });
    }
    // A prospector listing can fail closed before detail enrichment proves a
    // complete snapshot (missing declared total, pagination hole, or a source
    // response while walking the listing). The runtime marks that stage so the
    // worker records the same receipt as any other source-extraction failure;
    // otherwise the runner exits non-zero and the group commit withholds the
    // crawler summary, making a live previous slice look like a missing run.
    if (err?.specListingFailure === true) {
      if (Number.isInteger(err?.specDiscoveredCount)) {
        counts.discovered = err.specDiscoveredCount;
      }
      Object.assign(
        counts,
        { failureStage: 'unknown', failureKind: 'unknown' },
        normalizeCrawlerFailureDiagnostic(err),
      );
      counts.parsed = 0;
      counts.lastFetchOutcome = 'source_extraction_failed';
      console.warn(
        `\n⚠️ ${companyLabel}: spec listing snapshot incomplete; keeping existing jobs `
        + `(${err?.message || 'listing extraction failed'}).`,
      );
      return finishWithoutPublish({ kind: 'source-extraction-failed' });
    }
    throw err;
  }

  const weisseArenaOmissionProof = verifiedWeisseArenaOmissionProof({
    companyKey,
    fetchMetadata,
    parsedJobs,
    existingJobs: companyExisting,
  });

  if (Number.isFinite(fetchMetadata?.discoveredCount)) {
    counts.discovered = fetchMetadata.discoveredCount;
  }
  counts.fetchReceipt = normalizeCrawlerFetchReceipt(fetchMetadata?.fetchReceipt);
  if (CRAWLER_FETCH_OUTCOMES.has(fetchMetadata?.fetchOutcome)) {
    counts.lastFetchOutcome = fetchMetadata.fetchOutcome;
  }
  // The outcome exactly as the parser reported it. The summary keeps only the
  // recognised vocabulary (above), but the stamped-zero decision below must see
  // an unrecognised value too: read as "nothing reported", it would let a
  // parser that names an unknown failure retire every stored job.
  const reportedFetchOutcome = fetchMetadata?.fetchOutcome ?? counts.lastFetchOutcome;
  const incompleteDetailUpsert = preserveExistingOnIncompleteDetail
    && fetchMetadata?.incompleteDetailSnapshot === true
    && reportedFetchOutcome === 'source_extraction_failed';
  if (reportedFetchOutcome != null && !CRAWLER_FETCH_OUTCOMES.has(reportedFetchOutcome)) {
    console.warn(
      `\n⚠️ ${companyLabel}: unrecognised fetchOutcome ${JSON.stringify(String(reportedFetchOutcome).slice(0, 80))} — a stamped empty snapshot will not be honoured on this run.`,
    );
  }
  // Set before every early return below, so a soft-exit slice written by the
  // exit guard carries the same evidence a published one would.
  const projectArchiveRow = fetchMetadata?.projectArchiveRow;
  const sourceProof = fetchMetadata?.retiredSourceProof;
  const projectsAttribution = Array.isArray(parsedJobs) && typeof projectArchiveRow === 'function';
  const attributionHolds = projectsAttribution ? parsedJobs.filter(isEmployerAttributionHeld) : [];
  const visibleCandidates = projectsAttribution
    ? parsedJobs.filter((job) => !isEmployerAttributionHeld(job))
    : parsedJobs;
  const attributionOnly = projectsAttribution && visibleCandidates.length === 0;
  counts.parsed = projectsAttribution && Array.isArray(fetchMetadata.observedJobs)
    ? fetchMetadata.observedJobs.length
    : Array.isArray(parsedJobs) ? parsedJobs.length : 0;
  counts.sourceBodyFailures = (
    Array.isArray(fetchMetadata?.sourceBodyFailures)
      ? fetchMetadata.sourceBodyFailures
      : (Array.isArray(parsedJobs)
        ? parsedJobs.map(sourceBodyFailureRecord).filter(Boolean)
        : [])
  ).slice(0, 100);
  if (counts.sourceBodyFailures.length > 0) {
    console.warn(
      `  ⚠️ ${companyLabel}: ${counts.sourceBodyFailures.length} source-body extraction failure(s) `
      + `(${counts.sourceBodyFailures.map((failure) => failure.reason).filter(Boolean).join(', ')}) — `
      + 'valid stored source bodies will be retained and failed rows will not be thin-source quarantined.',
    );
  }
  // Coop-family enrichers attach the non-fatal drop observation to the array.
  // Keep it in the mutable guard counters so early exits preserve the signal.
  counts.detailDrop = normalizeDetailDrop(parsedJobs?.detailDrop);

  const missingDetailUrlCount = Number(fetchMetadata?.missingDetailUrlCount);
  const missingDetailUrlRatio = companyExisting.length > 0 && Number.isFinite(missingDetailUrlCount)
    ? missingDetailUrlCount / companyExisting.length
    : 0;
  if (
    companyExisting.length > 0
    && Number.isFinite(missingDetailUrlCount)
    && missingDetailUrlCount > 0
    && missingDetailUrlRatio > MISSING_DETAIL_URL_MAX_RATIO
  ) {
    console.warn(
      `\n⚠️ ${companyLabel}: ${missingDetailUrlCount}/${companyExisting.length} valid listings `
      + `(${Math.round(missingDetailUrlRatio * 100)}%) lost their detail URL `
      + `(limit ${MISSING_DETAIL_URL_MAX_RATIO * 100}%). Keeping existing jobs.`,
    );
    return finishWithoutPublish({ kind: 'missing-detail-url' });
  }

  const weisseArenaSourceZero = companyKey === 'weisse-arena'
    && isAuthoritativeEmptySnapshot(parsedJobs)
    && Boolean(weisseArenaOmissionProof);
  // Only a run with an explicit proof may retire every unmatched record
  // immediately: a source-specific validator wired by the runner
  // or an empty batch the parser stamped as a source-proven zero. Validation
  // runs before the zero-job soft exit and before any scratch/archive write, so
  // a partial or degraded crawl fails closed with the existing slice untouched.
  const {
    authoritativeSnapshotVerified,
    authoritativeEmptySnapshot,
    partialSnapshotValidated = false,
  } = evaluateAuthoritativeSnapshot(
    parsedJobs,
    {
      // Offset pagination stays partial. A stamped zero additionally
      // requires the unfiltered public board and the full omission proof.
      validateAuthoritativeSnapshot: companyKey === 'weisse-arena' && !weisseArenaSourceZero
        ? (jobs) => {
          if (jobs !== parsedJobs || !weisseArenaOmissionProof) return false;
          if (validateAuthoritativeSnapshot && validateAuthoritativeSnapshot(jobs) !== true) return false;
          return SNAPSHOT_VALIDATED_PARTIAL;
        }
        : validateAuthoritativeSnapshot,
      allowAuthoritativeEmptySnapshot,
      authoritativeSnapshotScope: companyKey === 'weisse-arena' ? 'all' : authoritativeSnapshotScope,
      companyLabel,
      fetchOutcome: reportedFetchOutcome,
    },
  );

  // A parser may prove that it saw candidates and that its own geographic (or
  // ownership) filter discarded every one. This is a successful observation,
  // not the unobserved `no-jobs-parsed` abort: keep the existing slice under
  // the normal miss-grace policy and write the parser's evidence as a
  // non-abort summary. Require a positive discovered count so a malformed or
  // empty source cannot opt into this path with only the outcome label.
  const filteredEmptySnapshot = Array.isArray(parsedJobs)
    && parsedJobs.length === 0
    && !authoritativeEmptySnapshot
    && !projectsAttribution
    && Number.isFinite(counts.discovered)
    && counts.discovered > 0
    && isSuccessfulFilteredEmptyOutcome(
      reportedFetchOutcome,
      counts.discovered,
      parsedJobs.length,
    );
  if (filteredEmptySnapshot) {
    const durationMs = getCrawlerElapsedMs();
    console.log(
      `\n🧭 ${companyLabel}: ${counts.discovered} source candidates were observed but all were filtered; `
      + 'keeping existing jobs and recording a filtered-empty run.\n',
    );
    writeSummaryCrawlerSlice({
      key: companyKey,
      label: companyLabel,
      generatedAt: new Date().toISOString(),
      total: 0,
      discovered: counts.discovered,
      parsed: counts.parsed,
      lastFetchOutcome: 'filtered_empty',
      fetchReceipt: counts.fetchReceipt,
      ...normalizeCrawlerFailureDiagnostic(counts),
      authoritativeEmptySnapshot: false,
      sourceBodyFailureCount: counts.sourceBodyFailures.length,
      sourceBodyFailures: counts.sourceBodyFailures,
      written: 0,
      newCount: 0,
      updatedCount: 0,
      removedCount: 0,
      unchangedCount: 0,
      durationMs,
      avgDurationMs: durationMs,
      durationHistory: [durationMs],
      newJobs: [],
      updatedJobs: [],
      removedJobs: [],
      unchangedJobs: [],
      earlyExit: false,
      exitCode: 0,
    });
    return;
  }

  if (!parsedJobs || (parsedJobs.length === 0 && !authoritativeEmptySnapshot && !attributionOnly)) {
    console.log(`\n⚠️ No ${companyLabel} jobs discovered. Keeping existing jobs.`);
    return finishWithoutPublish({
      kind: 'no-jobs-parsed',
      rewriteStoredJobs: rewriteStoredJobsOnSoftExit,
    });
  }

  if (authoritativeEmptySnapshot) {
    console.log(`\n🧩 ${companyLabel}: authoritative empty snapshot verified. Retiring stale jobs...\n`);
  } else if (attributionOnly) {
    console.log(`\n🧩 ${companyLabel}: applying employer evidence to the stored slice.`);
  } else if (partialSnapshotValidated) {
    console.log(
      `\n🧩 ${companyLabel}: ${parsedJobs.length} jobs parsed from a validated PARTIAL snapshot; `
      + 'unmatched stored jobs keep the miss grace unless separately proven absent.\n',
    );
  } else {
    console.log(`\n🧩 ${companyLabel}: ${parsedJobs.length} jobs parsed, preparing source bodies.\n`);
  }

  // A source listing can still yield a job-shaped row when its detail/PDF body
  // was unreadable. Keep the body from the same stored source when it clears
  // the floor; otherwise leave that row out of this run. The final filter below
  // also removes older thin rows that miss grace would otherwise retain.
  const mergeExisting = typeof prepareExistingJobs === 'function'
    ? (prepareExistingJobs(companyExisting) || companyExisting)
    : companyExisting;
  const sourceBodyMatchKey = matchKey || mergeJobIdentity;
  const deferredBodies = restoreDeferredDetailBodies(visibleCandidates, mergeExisting, sourceBodyMatchKey);
  if (deferredBodies > 0) {
    console.log(`  🕒 ${companyLabel}: ${deferredBodies} job(s) keep their stored description (vacancy page temporarily unreadable).`);
  }
  const sourceBodyJobs = keepStoredSourceBodiesByKey(
    visibleCandidates,
    mergeExisting,
    sourceBodyMatchKey,
  );
  const mergeExistingForSourceBodies = dropFailedSourceJobsWithoutValidBody(
    mergeExisting,
    parsedJobs,
    sourceBodyMatchKey,
  );
  if (!authoritativeEmptySnapshot && !attributionOnly && sourceBodyJobs.length === 0) {
    const allRowsFailedExtraction = Array.isArray(parsedJobs)
      && parsedJobs.length > 0
      && parsedJobs.every(hasSourceBodyFailure);
    if (allRowsFailedExtraction) {
      console.warn(
        `\n⚠️ ${companyLabel}: PDF/source extraction failed for every parsed job; `
        + 'no row is published without a valid stored source body. Reason: pdf-extraction-failed.\n',
      );
    } else {
      console.warn(
        `\n⚠️ ${companyLabel}: no parsed job has a source body of at least 50 words; `
        + 'quarantining only genuine thin-source rows and keeping valid stored bodies.\n',
      );
    }
    return finishWithoutPublish({
      kind: allRowsFailedExtraction ? 'source-extraction-failed' : 'thin-source-all',
      // A quality failure supplies no employer evidence. Do not send
      // attribution-held rows through a thin-body retirement path.
      rewriteStoredJobs: projectsAttribution ? null : () => rewritePreparedStoredJobs({
        // The hook has already run above; reuse its prepared array so a
        // no-publishable run does not invoke a mutating hook twice.
        prepare: () => mergeExisting,
        storedJobs: companyExisting,
        companyKey,
        companyLabel,
        sourceBodyFailureJobs: Array.isArray(parsedJobs)
          ? parsedJobs.filter(hasSourceBodyFailure)
          : [],
        sourceBodyFailureKeyOf: sourceBodyMatchKey,
        write: (jobs, options) => writeJobsCrawlerSliceVerified(companyKey, jobs, {
          isTargetJob: isCompanyJob,
          preserveExistingSlugs,
          ...options,
        }),
        assemble: () => assembleJobsDataset(),
      }),
    });
  }

  if (!authoritativeEmptySnapshot && !attributionOnly) {
    console.log(
      `  ✅ ${companyLabel}: ${sourceBodyJobs.length}/${visibleCandidates.length} parsed job(s) have `
      + 'a publishable source body (stored source bodies may replace thin reads).\n',
    );
  }

  // ─── Step 3: Merge with slug stability ──────────────────────
  stepTiming('step3-merge-start');
  // mergePreserveLocaleData preserves translations, slugByLocale, and previousSlugs
  // from previous crawl runs. This is the KEY to slug stability — without it,
  // every crawl would regenerate slugs and orphan indexed URLs.
  const mergeOpts = {
    ...(matchKey ? { matchKey } : {}),
    ...(authoritativeSnapshotVerified ? { retainMissingJobs: false } : {}),
    ...(incompleteDetailUpsert ? { retainMissingJobs: true, preserveUnobservedOnIncompleteDetail: true } : {}),
    // A partial listing that reports a failed fetch (anti-bot block, selector
    // drift, exhausted retries, ...) did not observe the whole source: its
    // unmatched stored jobs keep their miss streak instead of being charged.
    ...(reportedFetchOutcome != null ? { fetchOutcome: reportedFetchOutcome } : {}),
  };
  const confirmedOmissions = new Set([
    ...(weisseArenaOmissionProof || []),
    ...(projectsAttribution ? selectRetiredSourceProof(companyExisting, sourceProof).proof : []),
  ].map(({ job }) => job.url));
  const heldUrls = new Set(attributionHolds.map((job) => job.url));
  // A detail explicitly rejected in this crawl must not survive as a
  // missing vacancy under the ordinary miss grace.
  const rejectedVacancyKeys = new Set((fetchMetadata.excludedVacancyUrls || [])
    .map((url) => sourceBodyMatchKey({ url })).filter(Boolean));
  const mergeBaseline = mergeExistingForSourceBodies.filter(
    (job) => !confirmedOmissions.has(job.url) && !heldUrls.has(job.url)
      && !rejectedVacancyKeys.has(sourceBodyMatchKey(job)),
  );
  // Listed by the source but not published by this run is not closed: those
  // stored records skip the miss grace (listed-vacancy-retention.mjs).
  const listing = splitListedUnpublished({
    stored: mergeBaseline,
    fresh: sourceBodyJobs,
    listedUrls: (fetchMetadata.listedVacancyUrls || [])
      .filter((url) => !rejectedVacancyKeys.has(sourceBodyMatchKey({ url }))),
    keyOf: sourceBodyMatchKey,
  });
  const unpublishedWarning = listedUnpublishedWarning(companyLabel, listing);
  if (unpublishedWarning) console.warn(`  ⚠️ ${unpublishedWarning}`);
  const merged = [
    ...mergePreserveLocaleData(listing.mergeable, sourceBodyJobs, mergeOpts),
    ...listing.retained,
  ];
  // A job the merge is about to drop only because the listing no longer has it
  // is read on its own page first (unlisted-closure-check.mjs). A crawler that
  // proved its snapshot complete needs no second opinion.
  if (!incompleteDetailUpsert && !authoritativeSnapshotVerified && !projectsAttribution && closureCheckEnabled(companyKey, { declared: closureCheck })) {
    const unlisted = await keepUnlistedStillOpen({
      stored: listing.mergeable,
      fresh: sourceBodyJobs,
      merged,
      keyOf: sourceBodyMatchKey,
    });
    merged.push(...unlisted.retained);
    const summary = closureCheckSummary(companyLabel, unlisted);
    if (summary) console.log(`  🔎 ${summary}`);
  }
  const slugsKeptApart = keepSlugsUnique({ stored: mergeBaseline, merged, keyOf: sourceBodyMatchKey });
  if (slugsKeptApart > 0) {
    console.log(`  🔒 ${companyLabel}: ${slugsKeptApart} slug(s) kept apart, the merge had given them another job's.`);
  }
  const slugStableMergeWithSpontaneous = preserveExistingSlugs
    ? restoreExistingSlugIdentity(companyExisting, merged).jobs
    : merged;
  // «Candidatura spontanea» is an application container, not an opening: it
  // leaves the vacancies here, AFTER the merge and before anything is written,
  // and goes to the separate spontaneous-channels data (same function as
  // mergeAndDeduplicate). Counts, snapshots and completeness proofs above saw
  // the feed as it is. An attribution repair keeps its own projected archive.
  const feedUrls = new Set(parsedJobs.map((job) => job?.url).filter(Boolean));
  const feedKeys = new Set(parsedJobs.map((job) => sourceBodyMatchKey(job)).filter(Boolean));
  const spontaneous = projectsAttribution || incompleteDetailUpsert
    ? { kept: slugStableMergeWithSpontaneous, diverted: [], channels: 0 }
    : divertSpontaneousJobs(slugStableMergeWithSpontaneous, {
      sourceCrawler: companyKey,
      // true only for entries the feed of THIS run carried, not for stored rows kept by the miss grace
      isSeenInFeed: (job) => feedUrls.has(job?.url) || feedKeys.has(sourceBodyMatchKey(job)),
    });
  const slugStableMerge = spontaneous.kept;
  if (spontaneous.diverted.length > 0) {
    console.log(
      `  📨 ${companyLabel}: ${spontaneous.diverted.length} spontaneous-application entr${spontaneous.diverted.length === 1 ? 'y' : 'ies'} `
      + `left the vacancies for the channel data (${spontaneous.channels} employer(s)).`,
    );
  }
  const thinSourceJobs = collectThinSourceJobsForQuarantine(
    parsedJobs,
    slugStableMerge,
    sourceBodyMatchKey,
  );
  const thinSourceCount = thinSourceJobs.length;
  if (thinSourceCount > 0) {
    console.warn(
      `  ⚠️ ${companyLabel}: quarantining ${thinSourceCount} merged job(s) without `
      + 'a source body of at least 50 words (thin-source path).',
    );
  }
  const clean = slugStableMerge
    .filter((job) => meetsSourceBodyFloor(sourceBodyForJob(job)))
    .sort((a, b) => String(b.postedDate || '').localeCompare(String(a.postedDate || '')));

  // Write merged dataset (intermediate — Steps 5-6 modify in-place). DATA_JOBS
  // is a scratch path scoped to THIS crawler's own companyKey (see derivation
  // above), so it never holds another company's jobs — no lock or
  // merge-with-others read-back needed, unlike the shared data/jobs.json this
  // replaced.
  writeJsonAtomic(DATA_JOBS, clean);

  // ─── Step 4: Diff reporting ─────────────────────────────────
  stepTiming('step4-diff-start');
  const afterMergeSnapshot = snapshotJobSlugs([...clean, ...attributionHolds]);
  const diff = computeCrawlDiff(beforeSnapshot, afterMergeSnapshot);
  printCrawlChangeSummary(diff, companyLabel);
  writeCrawlChangeSummaryToGH(diff, companyLabel);
  // An agency job held out of publication until its titles are translated is
  // not a published offer (scripts/lib/translation-publication-hold.mjs).
  const publishedNow = publishedOnNextDeploy(clean);
  printPublishedJobUrls(publishedNow, companyLabel);
  writeJobsSummary(publishedNow, companyLabel);

  // ─── Step 4b: Archive removed jobs to per-crawler expired slice ──
  stepTiming('step4b-archive-start');
  // mergePreserveLocaleData drops entries not present in the fresh fetch
  // (it iterates only freshJobs). Without this archival those drops leave
  // indexed Google URLs returning 404 instead of JobExpiredView. Captures
  // `diff.removedJobs` (full job objects, with slug + locale data) into
  // `data/jobs/expired/by-crawler/<companyKey>.json` so the build plugin
  // can emit the soft-landing page.
  // Oscillation observer: jobs that are new in this run but were
  // retired into the expired slice within the last few days. Read BEFORE this
  // run archives, so only earlier retirements count.
  const flap = countResurrectedJobs(diff.newJobs, readExpiredSlice(companyKey));
  if (flap.resurrected > 0) {
    console.warn(
      `  🔁 ${companyLabel}: ${flap.resurrected} new job(s) were expired within the last `
      + `${flap.windowDays} day(s) — the source still had them (crawler flap). `
      + `Sample: ${flap.sample.slice(0, 3).join(' ')}`,
    );
  }

  // Invoke the helper even when no job disappeared: it also persists repairs
  // to legacy entries already present in the expired slice.
  const retainedLive = [];
  // An attribution repair must never publish an archive from an unverified
  // candidate. The verified writer handles routes and projection together.
  const archived = typeof projectArchiveRow === 'function' || incompleteDetailUpsert ? 0
    : archiveRemovedJobsToSlice(diff.removedJobs, companyKey, {
      activeJobs: clean,
      retainedLive,
    });
  if (archived > 0) {
    console.log(
      `📦 Archived ${archived} removed jobs → data/jobs/expired/by-crawler/${companyKey}.json`,
    );
  }
  if (retainedLive.length > 0) {
    // A removed record whose posting is still active under another slug did not
    // expire: its routes now sit in that active record's history, which has to
    // reach the scratch file the next steps read.
    writeJsonAtomic(DATA_JOBS, clean);
    console.log(
      `↪️ ${companyLabel}: ${retainedLive.length} removed job(s) still active under another slug `
      + 'were not archived as expired; their routes moved to the active record.',
    );
  }

  // ─── Step 5: AI Localization ────────────────────────────────
  // Translates titles + descriptions to all 4 locales via AI.
  // Uses translation cache (SHA256-based) for ~90% hit rate on re-runs.
  // Sets needsRetranslation=true for jobs that couldn't be translated.
  // A feed made only of spontaneous entries leaves no vacancy: a healthy run with
  // zero published jobs, not a broken crawler.
  const onlySpontaneousLeft = clean.length === 0 && spontaneous.diverted.length > 0;
  if (authoritativeEmptySnapshot || attributionOnly || onlySpontaneousLeft) {
    console.log(`\n🌐 ${companyLabel}: no active jobs to localize.`);
  } else {
    // Il passo non si salta: provato su slice reali di main non e' un no-op nemmeno con SKIP_AI_TRANSLATION=1 (rimette in
    // ordine, migra companyKey, deduplica, aggiorna previousSlugs; vedi la PR). Qui se ne misura il tempo.
    stepTiming('step5-localize-start', { jobs: clean.length });
    console.log(`\n🌐 Running AI localization for ${companyLabel} jobs...`);
    await runDedicatedBaseCrawler({
      root,
      companyKeys: companyKey,
      disableWorkdayForce: true,
      localizeExistingOnly: true,
      forceLocalizationWhenAiEnabledOnly: true,
      dataJobsPath: DATA_JOBS,
      ...baseCrawlerOpts,
    });
    stepTiming('step5-localize-end');
  }

  // ─── Step 6: Validation ─────────────────────────────────────
  stepTiming('step6-validation-start');
  // Checks: locale coverage, URL domains, slug format, description quality.
  // Strict mode (default) fails the crawler if validation finds issues.
  const validateOpts = {
    strictEnvVar: crawlerStrictEnvVar(companyKey),
    label: companyLabel,
    dataJobsPath: DATA_JOBS,
    isTargetJob: isCompanyJob,
    failOnMissingJobsFile: true,
    failWhenNoJobs: !authoritativeEmptySnapshot && !attributionOnly && !onlySpontaneousLeft,
    noJobsMessage: `No ${companyLabel} jobs found after crawl.`,
    detectSourceLang: (text) => detectLang(text, defaultSourceLang),
    deriveSlug: deriveLocalizedSlug,
  };
  if (isTrustedDomain) {
    validateOpts.isTrustedDomain = isTrustedDomain;
    validateOpts.untrustedDomainReason = `url_not_${companyKey}_domain`;
  }
  validateDedicatedLocaleCoverage(validateOpts);

  // Validation performs its own locale hardening and can re-derive slugs from
  // corrected metadata. Restore the published identity once more at the
  // definitive boundary, immediately before slice publication.
  if (preserveExistingSlugs && fs.existsSync(DATA_JOBS)) {
    const validatedRaw = readJsonFile(DATA_JOBS);
    const validatedJobs = Array.isArray(validatedRaw)
      ? validatedRaw
      : (Array.isArray(validatedRaw?.jobs) ? validatedRaw.jobs : []);
    const restored = restoreExistingSlugIdentity(companyExisting, validatedJobs);
    const restoredPayload = Array.isArray(validatedRaw)
      ? restored.jobs
      : { ...validatedRaw, jobs: restored.jobs };
    writeJsonAtomic(DATA_JOBS, restoredPayload);
    if (restored.restored > 0) {
      console.log(`  Re-pinned ${restored.restored} existing slug slot(s) after validation.`);
    }
  }

  // ─── Step 7: Slice + Assemble ───────────────────────────────
  stepTiming('step7-slice-start');
  // writeJobsCrawlerSlice has a FINAL safety net that strips any
  // previousSlug matching an active slug — defense against all upstream bugs.
  const durationMs = getCrawlerElapsedMs();
  const sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const sliceJobs = [...(Array.isArray(sliceRaw) ? sliceRaw.filter(isCompanyJob) : []), ...attributionHolds];
  const independentlyProvenOmissions = new Set((weisseArenaOmissionProof || []).map(({ job }) => job.url));
  // Removed rows that left only because they are spontaneous entries registered in the
  // channel: their own proof (spontaneous title + registered). A real drop in the same
  // run is not covered and stays under the source check, as before.
  const spontaneousProof = buildSpontaneousHousekeepingProof(
    diff.removedJobs.filter((job) => !independentlyProvenOmissions.has(job.url)),
    spontaneous.diverted,
    sourceBodyMatchKey,
  );
  const spontaneousProofUrls = new Set(spontaneousProof.map(({ job }) => job.url));
  const removedWithoutDetailProof = diff.removedJobs.filter(
    (job) => !independentlyProvenOmissions.has(job.url) && !spontaneousProofUrls.has(job.url),
  );
  const thinHousekeepingProof = buildThinSourceHousekeepingProof(
    removedWithoutDetailProof,
    thinSourceJobs,
    sourceBodyMatchKey,
  );
  const sourceFailureHousekeepingProof = buildSourceBodyFailureHousekeepingProof(
    removedWithoutDetailProof,
    Array.isArray(parsedJobs) ? parsedJobs.filter(hasSourceBodyFailure) : [],
    sourceBodyMatchKey,
  );
  // Evidence the parser gathered on the surface it now reads, for stored jobs
  // whose own URLs live on a surface it stopped reading (see
  // retired-source-proof.mjs). Skipped when another proof already covers every
  // removal, so a job is never named twice.
  const retiredSource = selectRetiredSourceProof(
    removedWithoutDetailProof,
    sourceProof,
  );
  const alreadyProvenUrls = new Set([
    ...(weisseArenaOmissionProof || []),
    ...(thinHousekeepingProof || []),
    ...(sourceFailureHousekeepingProof || []),
  ].map(({ job }) => job?.url));
  const retiredSourceProof = retiredSource.proof.filter(({ job }) => !alreadyProvenUrls.has(job.url));
  const housekeepingProof = projectsAttribution ? retiredSource.proof : [
    ...(weisseArenaOmissionProof || []),
    ...(thinHousekeepingProof || []),
    ...(sourceFailureHousekeepingProof || []),
    ...retiredSourceProof,
    ...spontaneousProof,
  ];
  if (retiredSourceProof.length > 0) {
    console.log(
      `  🧾 ${companyLabel}: the parser proved ${retiredSourceProof.length} stored job(s) `
      + `gone from the source it reads (${[...new Set(retiredSourceProof.map(({ reason }) => reason))].join(', ')}).`,
    );
  }

  // Evidence-gated write (#5016/#5017). Identical to writeJobsCrawlerSlice
  // until the anti-shrink guard trips; then every disappearing job needs
  // definitive evidence. A degraded/blocked source still fails here.
  const writeSlice = incompleteDetailUpsert ? writeJobsCrawlerSlice : writeJobsCrawlerSliceVerified;
  await writeSlice(companyKey, sliceJobs, {
    isTargetJob: isCompanyJob,
    preserveExistingSlugs,
    ...(incompleteDetailUpsert ? {
      forbidRetirement: true,
      skipRetiredArchive: true,
      observedJobs: sourceBodyJobs,
      divertSpontaneous: false,
    } : {}),
    ...(typeof projectArchiveRow === 'function'
      ? { projectArchiveRow, observedJobs: fetchMetadata.observedJobs }
      : {}),
    ...(housekeepingProof.length > 0 ? { housekeepingProof } : {}),
    ...(sourceFailureHousekeepingProof || spontaneousProof.length > 0
      || (retiredSourceProof.length > 0 && !retiredSource.coversAll)
      ? { verifyUnprovenHousekeeping: true }
      : {}),
    // The source-specific validator has already proven that every attempted
    // detail became one rich, unique published row. If the central guard trips,
    // URL probes remain weaker for WordPress archives that keep retired detail
    // pages reachable with HTTP 200, but the validator is still useful evidence
    // for the guarded decision below.
    //
    // Keep the central anti-shrink guard active for every non-empty snapshot.
    // Only an explicit authoritative zero may bypass it directly. This still
    // catches source or parser regressions such as a complete board collapsing
    // to a handful of rows (#9398).
    skipShrinkGuard: !projectsAttribution && authoritativeEmptySnapshot && authoritativeSnapshotVerified,
  });
  writeSummaryCrawlerSlice({
    key: companyKey,
    label: companyLabel,
    generatedAt: new Date().toISOString(),
    total: sliceJobs.length,
    discovered: counts.discovered,
    parsed: counts.parsed,
    lastFetchOutcome: counts.lastFetchOutcome,
    fetchReceipt: counts.fetchReceipt,
    ...normalizeCrawlerFailureDiagnostic(counts),
    sourceBodyFailureCount: counts.sourceBodyFailures.length,
    sourceBodyFailures: counts.sourceBodyFailures,
    written: sliceJobs.length,
    ...(fetchMetadata.locationExclusions?.count > 0 ? { locationExclusions: fetchMetadata.locationExclusions } : {}),
    ...detailDropSummaryFields(counts.detailDrop),
    ...(listing.unpublished > 0
      ? { listedUnpublishedCount: listing.unpublished, listedRetainedCount: listing.retained.length }
      : {}),
    ...flapSummaryFields(flap),
    ...(partialSnapshotValidated || incompleteDetailUpsert ? { snapshotCoverage: 'partial' } : {}),
    ...(spontaneous.diverted.length > 0 ? { spontaneousChannels: spontaneous.channels } : {}),
    // Per-run proof, not a per-slug guess: true only when this run's parser
    // returned zero jobs AND the proof held — the runner's own
    // `validateAuthoritativeSnapshot`, or the parser's
    // `markAuthoritativeEmptySnapshot` stamp — i.e. the source explicitly
    // says so (e.g. an "attualmente non ci sono posizioni aperte" marker
    // inside the crawler's article boundary). The
    // crawler-health monitor consumes it to tell "source is genuinely empty"
    // apart from "selector died", exactly like the `discovered > 0 &&
    // written === 0` filtered-empty signal (#5945) — without an
    // `EMPTY_OK_CRAWLERS` allowlist entry that would keep masking the source
    // long after it actually dies. A crawler whose proof stops holding throws
    // before reaching here, so the field can never go stale as `true`.
    authoritativeEmptySnapshot,
    newCount: diff.newJobs.length,
    updatedCount: diff.updatedJobs.length,
    removedCount: diff.removedJobs.length,
    unchangedCount: diff.unchangedCount,
    durationMs,
    avgDurationMs: durationMs,
    durationHistory: [durationMs],
    newJobs: diff.newJobs.slice(0, 30),
    updatedJobs: diff.updatedJobs.slice(0, 30),
    removedJobs: diff.removedJobs.slice(0, 30),
    unchangedJobs: (diff.unchangedJobs || []).slice(0, 30),
  });
  await assembleJobsDataset();

  // ─── Done ───────────────────────────────────────────────────
  console.log(`\n✅ ${companyLabel} crawler complete. ${sliceJobs.length} jobs.`);
  stepTiming('pipeline-end', { jobs: sliceJobs.length });
}
