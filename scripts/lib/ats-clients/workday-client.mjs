#!/usr/bin/env node
/**
 * Workday ATS client — shared abstraction for the Workday Career Site (CXS) API.
 *
 *   tenant.wd3.myworkdayjobs.com → buildWorkdayApiBase → POST /wday/cxs/{tenant}/{site}/jobs
 *                                                              ↓
 *   {jobPostings: [...], total: N} ← paginate ← fetchWorkdayJobs (yield each)
 *                                              ↓
 *   extractWorkdayJobIdentity → normalized job
 *
 * Extracted from the Lonza parser (`scripts/lib/lonza-job-parser.mjs`) so any
 * marquee Workday-hosted employer (Roche, Novartis, ABB, Sika, …) can reuse
 * the same listing/pagination logic without copy-pasting.
 *
 * The existing `lonza-job-parser.mjs` is intentionally NOT migrated — that's a
 * follow-up task. New crawlers should import from this module.
 *
 * Source format references:
 *   - Listing endpoint: POST {apiBase}/jobs   body: { appliedFacets, limit, offset, searchText }
 *   - Detail endpoint:  GET  {apiBase}{externalPath}
 *   - Tenant URL:       https://{tenant}.{datacenter}.myworkdayjobs.com/{lang}/{site}
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sourcePostingDateFields } from '../source-posting-date.mjs';
import { isSwissLocationText } from '../target-swiss-locations.mjs';
import {
  fetchWithRetry,
  MAX_RETRY_AFTER_MS,
  parseRetryAfterMs,
  RETRYABLE_STATUS,
  isConnectionLevelFetchError,
  isRetryBudgetExhausted as isRetryBudgetExhaustedError,
  isTransientFetchError,
} from '../transient-fetch.mjs';
import { assertJsonListShape, requireJsonListShape } from '../assert-json-list-shape.mjs';
import { normalizeDescriptionBullets } from '../crawler-template.mjs';
import { chromeUserAgent, isStealthBrowser, launchStealthOrChromium } from '../stealth-browser.mjs';
import {
  FOREIGN_COUNTRY_NAME_LABELS,
  ISO_ALPHA2_COUNTRY_CODES,
  ISO_ALPHA3_COUNTRY_CODES,
  SWISS_COUNTRY_LABELS,
} from '../prospector/country-inventory.mjs';
import { KNOWN_CANTON_CODES } from '../job-location-display.mjs';
import { truncateSlugAtWordBoundary } from '../slug-truncate.mjs';
import { withSingleFlightLockAsync } from '../single-flight-lock.mjs';
import { fetchSourceViaRelay } from '../source-relay-fetch.mjs';
import { WORKDAY_COOLDOWN_ABORT_KIND } from '../crawler-fetch-outcome.mjs';
import { createHostRefusalHold } from '../host-refusal-hold.mjs';
import {
  WORKDAY_RETRY_AFTER_CAP_MS,
  checkWorkdayCooldown,
  noteWorkdayCooldownSkipped,
  workdayCooldownDeadlineMs,
  noteWorkdayRateLimited,
  noteWorkdayRequestSucceeded,
} from '../workday-rate-limit-cooldown.mjs';
import { getWorkdayStoreGate } from '../workday-residential-store.mjs';

/* ── Errors ────────────────────────────────────────────────────────────── */

/**
 * Thrown when the Workday API returns 4xx/5xx after the configured retry budget.
 */
export class WorkdayApiError extends Error {
  /**
   * @param {string} message
   * @param {number} statusCode HTTP status that triggered the failure
   * @param {string} [url] Endpoint that failed
   */
  constructor(message, statusCode, url) {
    super(message);
    this.name = 'WorkdayApiError';
    this.statusCode = statusCode;
    this.url = url;
  }
}

/**
 * Thrown when Workday returns 401/403 — usually means anti-bot block or IP
 * fencing on the tenant. Caller should back off and retry from a different
 * runner / with a different User-Agent.
 */
export class WorkdayAuthError extends WorkdayApiError {
  /**
   * @param {string} message
   * @param {number} statusCode
   * @param {string} [url]
   */
  constructor(message, statusCode, url) {
    super(message, statusCode, url);
    this.name = 'WorkdayAuthError';
  }
}

/**
 * Run-level stop signal for a tenant that keeps returning HTTP 429. Continuing
 * through more URLs on the same runner cannot change its egress and would only
 * turn a controlled rate limit into a watchdog kill.
 */
export class WorkdayRateLimitError extends WorkdayApiError {
  /**
   * @param {string} url
   * @param {{ consecutiveFailures: number, retryAfterMs: number, retryAfterHintMs?: number|null, circuitOpen: boolean, retryExhausted?: boolean }} metadata
   */
  constructor(url, metadata) {
    const retryAfterMs = Math.max(0, Number(metadata?.retryAfterMs) || 0);
    const consecutiveFailures = Math.max(1, Number(metadata?.consecutiveFailures) || 1);
    const waitLabel = retryAfterMs > 0 ? `; cooldown ${retryAfterMs}ms` : '';
    super(
      `Workday rate limit (HTTP 429) for ${url} after ${consecutiveFailures} consecutive response(s)${waitLabel}`,
      429,
      url,
    );
    this.name = 'WorkdayRateLimitError';
    this.status = 429;
    this.retryable = false;
    this.retryAfterMs = retryAfterMs;
    const retryAfterHintMs = metadata?.retryAfterHintMs;
    this.retryAfterHintMs = typeof retryAfterHintMs === 'number' && Number.isFinite(retryAfterHintMs) && retryAfterHintMs > 0
      ? Math.min(WORKDAY_RETRY_AFTER_CAP_MS, retryAfterHintMs)
      : null;
    this.consecutiveFailures = consecutiveFailures;
    this.circuitOpen = Boolean(metadata?.circuitOpen);
    // Opening the bounded circuit is the terminal outcome of the same retry
    // policy. Preserve that fact so crawler boundaries can soft-exit with a
    // health summary instead of treating the typed 429 as an uncaught crash.
    this.retryExhausted = Boolean(metadata?.retryExhausted || metadata?.circuitOpen);
  }
}

/**
 * A tenant still inside its cross-run cooldown (#20279): thrown BEFORE any
 * request, so the tenant is not contacted. It is a WorkdayRateLimitError so
 * every existing crawler boundary soft-exits with the previous slice live.
 */
export class WorkdayRateLimitCooldownError extends WorkdayRateLimitError {
  /**
   * @param {string} url
   * @param {{ tenant: string, consecutiveRuns: number, nextAttemptAfter: string }} cooldown
   */
  constructor(url, cooldown) {
    super(url, { consecutiveFailures: cooldown.consecutiveRuns, retryAfterMs: 0, circuitOpen: false });
    this.name = 'WorkdayRateLimitCooldownError';
    this.code = WORKDAY_COOLDOWN_ABORT_KIND;
    this.status = null;
    this.statusCode = null;
    this.message = `Workday tenant ${cooldown.tenant} is in rate-limit cooldown until ${cooldown.nextAttemptAfter} (${cooldown.consecutiveRuns} consecutive rate-limited run(s)); no request sent for ${url}`;
    this.cooldown = cooldown;
  }
}

/**
 * Preserve the shared listing policy across the dedicated Workday callers.
 * Rate limits always propagate; `throwOnError` makes all request failures
 * fail closed, including the statusCode 0 transport-failure marker.
 */
export function shouldPropagateWorkdayFetchError(error, throwOnError = false) {
  return error instanceof WorkdayRateLimitError
    || throwOnError;
}

/* ── Constants ─────────────────────────────────────────────────────────── */

const DEFAULT_USER_AGENT = 'FrontaliereTicino-Bot/1.0 (+https://frontaliereticino.ch/)';
const DEFAULT_PAGE_SIZE = 20;
const DEFAULT_MAX_PAGES = 100000; // safety cap for feeds without a proven ending
const DEFAULT_MIN_DELAY_MS = 2000;
const DEFAULT_TIMEOUT_MS = 20000;
// `ST` is both an ISO country code and the common compact prefix in
// `ST-MAURICE`; `LUXEMBOURG` is both a country label and a city component in
// `Luxembourg-Ville`. Only the explicitly spaced form is unambiguous there.
const AMBIGUOUS_COMPACT_LOCATION_MARKERS = new Set(['st', 'luxembourg']);

/**
 * Derive the public Workday career page from a CXS API base. The browser
 * fallback needs a same-origin page so its `fetch()` keeps the browser's
 * cookies, TLS stack and user-agent while posting to the JSON API.
 *
 * @param {string} apiBase
 * @returns {string}
 */
function workdayPublicUrlFromApiBase(apiBase) {
  const parsed = new URL(apiBase);
  const segments = parsed.pathname.split('/').filter(Boolean);
  const cxsIndex = segments.indexOf('cxs');
  const cxsPath = cxsIndex >= 0 ? segments.slice(cxsIndex + 1) : [];
  // Most tenants expose /cxs/<tenant>/<site>; a few use /cxs/<site>.
  const isWorkdaySiteHost = /(?:^|\.)myworkdaysite\.com$/i.test(parsed.hostname);
  const sitePath = cxsPath.length > 1 ? cxsPath.slice(1).join('/') : cxsPath.join('/');
  if (!sitePath) throw new Error(`Workday API base has no career-site path: ${apiBase}`);
  if (isWorkdaySiteHost) return `${parsed.origin}/recruiting/${cxsPath.join('/')}`;
  return `${parsed.origin}/en-US/${sitePath}`;
}

/**
 * Build a lazy browser transport for a Workday tenant. It is intentionally
 * opened only after the direct JSON fetch exhausts its connection-level retry;
 * healthy crawls keep the cheap direct path. The caller owns the session and
 * closes it after the Workday operation that uses it.
 *
 * @param {string} apiBase
 * @param {{ publicUrl?: string }} [options] Optional public career-page URL
 *   used to establish the same-origin browser session. The derived `en-US`
 *   URL remains the default for tenants that use the standard locale path.
 * @returns {{request: (args: {url: string, method: string, body?: string, userAgent: string, timeoutMs: number}) => Promise<any>, close: () => Promise<void>}}
 */
export function createWorkdayBrowserJsonFallback(apiBase, options = {}) {
  // WORKDAY_BROWSER_FALLBACK=0: no browser egress at all (the residential recorder
  // must send only the requests it records, paced and counted).
  if (String(process.env.WORKDAY_BROWSER_FALLBACK ?? '') === '0') {
    return {
      async request() {
        const error = new Error('Workday browser transport disabled (WORKDAY_BROWSER_FALLBACK=0)');
        error.code = 'ERR_PUBLIC_FETCH_POLICY';
        throw error;
      },
      async close() {},
    };
  }
  const publicUrl = typeof options.publicUrl === 'string' && options.publicUrl.trim()
    ? options.publicUrl.trim()
    : workdayPublicUrlFromApiBase(apiBase);
  let sessionPromise;
  let closed = false;

  const open = async () => {
    const browser = await launchStealthOrChromium({
      purpose: 'crawler',
      headless: true,
      locale: 'en-US',
      timezone: 'Europe/Zurich',
      fallbackOptions: { headless: true },
    });
    let context;
    let page;
    try {
      const stealth = isStealthBrowser(browser);
      context = await browser.newContext(stealth
        ? { viewport: null }
        : {
            userAgent: chromeUserAgent(typeof browser.version === 'function' ? browser.version() : ''),
            viewport: { width: 1280, height: 720 },
            locale: 'en-US',
            timezoneId: 'Europe/Zurich',
          });
      page = await context.newPage();
      await page.goto(publicUrl, {
        waitUntil: 'domcontentloaded',
        timeout: Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS,
      });
      return { browser, context, page };
    } catch (err) {
      await page?.close().catch(() => {});
      await context?.close().catch(() => {});
      await browser.close().catch(() => {});
      throw err;
    }
  };

  const request = async ({ url, method, body, timeoutMs }) => {
    if (closed) throw new Error('Workday browser transport is already closed');
    sessionPromise ||= open();
    const { page } = await sessionPromise;
    const result = await page.evaluate(async ({ requestUrl, requestMethod, requestBody, requestTimeoutMs }) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(1, Number(requestTimeoutMs) || 20000));
      try {
        const response = await fetch(requestUrl, {
          method: requestMethod,
          body: requestBody,
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'Accept-Language': 'en,de-CH;q=0.9,it-CH;q=0.8,fr-CH;q=0.7',
          },
        });
        return {
          status: response.status,
          retryAfter: response.headers?.get?.('retry-after') ?? null,
          body: await response.text(),
        };
      } finally {
        clearTimeout(timer);
      }
    }, {
      requestUrl: url,
      requestMethod: method,
      requestBody: body,
      requestTimeoutMs: timeoutMs,
    });

    if (result.status === 401 || result.status === 403) {
      throw new WorkdayAuthError(
        `Workday browser auth/anti-bot block (HTTP ${result.status}) for ${url}`,
        result.status,
        url,
      );
    }
    if (result.status < 200 || result.status >= 300) {
      const err = new WorkdayApiError(
        `Workday browser API error HTTP ${result.status} for ${url}`,
        result.status,
        url,
      );
      err.status = result.status;
      err.retryable = RETRYABLE_STATUS.has(result.status);
      err.retryAfter = result.retryAfter ?? null;
      throw err;
    }
    try {
      return JSON.parse(result.body);
    } catch (parseErr) {
      const err = new WorkdayApiError(
        `Workday browser API returned non-JSON body for ${url}: ${parseErr?.message || parseErr}`,
        result.status,
        url,
      );
      err.retryable = true;
      throw err;
    }
  };

  const close = async () => {
    closed = true;
    if (!sessionPromise) return;
    let session;
    try {
      session = await sessionPromise;
    } catch {
      return;
    }
    await session.page?.close().catch(() => {});
    await session.context?.close().catch(() => {});
    await session.browser?.close().catch(() => {});
  };

  return { request, close };
}

/* ── URL building ──────────────────────────────────────────────────────── */

/**
 * Build the Workday CXS API base URL for a tenant + career site.
 *
 * @param {string} tenantHost Hostname of the tenant. Examples:
 *   - `lonza.wd3.myworkdayjobs.com`
 *   - `roche.wd3.myworkdayjobs.com`
 *   - `novartis.wd5.myworkdayjobs.com`
 *   The leading `https://` is tolerated and stripped.
 * @param {string} sitePath Career site path. Examples:
 *   - `Lonza_Careers`
 *   - `roche` (Roche's external site name)
 *   - `External` (generic Workday default)
 * @returns {string} API base URL — append `/jobs` for listings or
 *   `{externalPath}` (returned by listings) for detail.
 *
 * @example
 *   buildWorkdayApiBase('lonza.wd3.myworkdayjobs.com', 'Lonza_Careers')
 *   // → 'https://lonza.wd3.myworkdayjobs.com/wday/cxs/lonza/Lonza_Careers'
 */
export function buildWorkdayApiBase(tenantHost, sitePath) {
  if (!tenantHost) throw new TypeError('buildWorkdayApiBase: tenantHost is required');
  if (!sitePath) throw new TypeError('buildWorkdayApiBase: sitePath is required');

  const host = String(tenantHost)
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();

  // Tenant slug is everything before the first `.wd` segment.
  // `lonza.wd3.myworkdayjobs.com` → `lonza`
  // Fallback: first DNS label.
  const wdMatch = host.match(/^([^.]+)\.wd\d+\./);
  const tenant = wdMatch ? wdMatch[1] : host.split('.')[0];

  const cleanSite = String(sitePath).trim().replace(/^\/+|\/+$/g, '');

  return `https://${host}/wday/cxs/${tenant}/${cleanSite}`;
}

/* ── 403 from a burst of requests vs. a 403 that denies us ─────────────── */

/**
 * Some Workday tenants answer a burst of requests with HTTP 403 instead of 429.
 * That is a rate limit and is worth a polite retry; a 403 that denies access
 * (an IP fence, a WAF block, a challenge) is not, and retrying it only repeats
 * the refusal. Only POSITIVE evidence of throttling reclassifies a 403, because
 * a 403 with none of it is indistinguishable from an access block (a facet the
 * tenant refuses, a fenced IP) and retrying that would only delay the answer:
 *
 *  - the source sent `Retry-After` or a rate-limit header that says the budget
 *    is spent (`RateLimit-Remaining: 0`, `X-RateLimit-Remaining: 0`); or
 *  - the body says so in words (too many requests, rate limit, throttled,
 *    slow down).
 *
 * A body that names a denial or a challenge (access denied, a Cloudflare/Akamai
 * block page, a captcha) or a Cloudflare mitigation header overrides all of it:
 * that is the access-control answer. A 401 and a bare 403 stay what they have
 * always been. [inferito: Workday's own burst-403 shape is not documented; the
 * first release logs the verdict so the rule can be tightened from real runs.]
 */
// Explicit denials and challenges. The generic word `blocked` is NOT here: it
// also appears in throttle texts ("Request blocked: too many requests"), so it
// only counts when nothing says the request was throttled.
const WORKDAY_DENIAL_BODY_RE = /access denied|not authori[sz]ed|permission|forbidden by|captcha|just a moment|attention required|challenge|cf-ray|reference #|sign.?in|log.?in required/i;
const WORKDAY_GENERIC_BLOCK_BODY_RE = /blocked/i;
const WORKDAY_THROTTLE_BODY_RE = /too many requests|rate.?limit|throttl|slow down|try again (?:later|in)/i;

/**
 * @param {{ status: number, retryAfter?: string|null, body?: string, headers?: { get?: (name: string) => string|null } }} input
 * @returns {'burst'|'denied'}
 */
export function classifyWorkdayForbidden({ status, retryAfter = null, body = '', headers = null }) {
  if (Number(status) !== 403) return 'denied';
  const text = String(body || '').slice(0, 4096);
  // A specific denial or challenge, or a Cloudflare mitigation header, is the
  // access-control answer whatever else the response says.
  if (WORKDAY_DENIAL_BODY_RE.test(text) || headers?.get?.('cf-mitigated')) return 'denied';
  // Words that say "too many requests" prevail over the generic `blocked`.
  if (WORKDAY_THROTTLE_BODY_RE.test(text)) return 'burst';
  if (WORKDAY_GENERIC_BLOCK_BODY_RE.test(text)) return 'denied';
  if (parseRetryAfterMs(retryAfter, { capMs: MAX_RETRY_AFTER_MS }) !== null) return 'burst';
  for (const name of ['ratelimit-remaining', 'x-ratelimit-remaining']) {
    if (String(headers?.get?.(name) ?? '').trim() === '0') return 'burst';
  }
  return 'denied';
}

// One hold per tenant host for the whole process, shared by every request
// context: the refusals of one burst count once.
let workdayBurstHold = createHostRefusalHold();

function workdayHostOf(url) {
  try { return new URL(url).host.toLowerCase(); } catch { return ''; }
}

/** Test isolation for the process-wide burst state. */
export function resetWorkdayBurstStateForTests(holdOptions) {
  workdayBurstHold = createHostRefusalHold(holdOptions);
}

/* ── Internal HTTP helper ──────────────────────────────────────────────── */

/**
 * @param {string} url
 * @param {object} options
 * @returns {Promise<any>}
 */
async function fetchJsonWithRetry(url, options = {}) {
  const {
    method = 'GET',
    body,
    userAgent = DEFAULT_USER_AGENT,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    storeVariant,
    retries,
    retryBaseMs,
    fallbackCooldownMs = DEFAULT_RATE_LIMIT_COOLDOWN_MS,
    retryAfterCapMs = MAX_RETRY_AFTER_MS,
    browserFallback = null,
    beforeDirectAttempt,
    beforeBrowserFallback,
    onTransientFailure,
    withEgressRequest,
  } = options;

  // Route through the shared transient-fetch retry/backoff. Only TRANSIENT
  // failures retry: network blips/timeouts (shared classifier) and 5xx/429
  // (tagged `retryable`). Persistent failures fail fast — 401/403 anti-bot
  // (WorkdayAuthError) and 4xx WorkdayApiError (404 = moved). The previous
  // hand-rolled loop retried EVERY WorkdayApiError including 404s; this no
  // longer hammers a genuinely-gone endpoint.
  try {
    return await fetchWithRetry(
      async () => {
        const directRequest = async () => {
          if (typeof beforeDirectAttempt === 'function') await beforeDirectAttempt();
          const host = workdayHostOf(url);
          if (host) await workdayBurstHold.wait(host);
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs);
          try {
            const res = await fetch(url, {
              method,
              body,
              signal: controller.signal,
              ...(storeVariant ? { storeVariant } : {}),
              headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'Accept-Language': 'en,de-CH;q=0.9,it-CH;q=0.8,fr-CH;q=0.7',
                'User-Agent': userAgent,
              },
            });

            if (res.status === 401 || res.status === 403) {
              const denial = new WorkdayAuthError(
                `Workday auth/anti-bot block (HTTP ${res.status}) for ${url}`,
                res.status,
                url,
              );
              if (res.status !== 403) throw denial;
              let forbiddenBody = '';
              try { forbiddenBody = (await res.text()).slice(0, 4096); } catch { /* an unreadable body proves nothing */ }
              const retryAfterHeader = res.headers?.get?.('retry-after') ?? null;
              const verdict = classifyWorkdayForbidden({
                status: res.status,
                retryAfter: retryAfterHeader,
                body: forbiddenBody,
                headers: res.headers,
              });
              if (verdict !== 'burst') throw denial;
              console.warn(`⚠️ Workday 403 read as a throttle (Retry-After/rate-limit evidence), holding ${host}: ${url}`);
              // A burst: hold the whole host (refusals of one burst count once)
              // and let the shared retry loop back off. If the retries run out
              // the caller sees the same WorkdayAuthError as before.
              const holdUntil = workdayBurstHold.refused(
                host,
                parseRetryAfterMs(retryAfterHeader, { capMs: retryAfterCapMs }),
              );
              const burst = new WorkdayApiError(
                `Workday throttled the request with HTTP 403 for ${url}`,
                403,
                url,
              );
              burst.status = 403;
              burst.retryable = true;
              burst.burstForbidden = denial;
              burst.retryAfter = retryAfterHeader;
              burst.holdUntil = holdUntil;
              throw burst;
            }
            if (!res.ok) {
              const err = new WorkdayApiError(
                `Workday API error HTTP ${res.status} for ${url}`,
                res.status,
                url,
              );
              err.status = res.status;
              err.retryable = RETRYABLE_STATUS.has(res.status);
              err.retryAfter = res.headers?.get?.('retry-after') ?? null;
              throw err;
            }
            const text = await res.text();
            if (host) workdayBurstHold.served(host);
            try {
              return JSON.parse(text);
            } catch (parseErr) {
              // A 2xx status with a non-JSON body is the signature of a WAF/CDN
              // "challenge" page served on an otherwise-OK status (#4247 Bucher +
              // Suter — same class, different ATS). isTransientFetchError()
              // checks `err.retryable` first, so tag it explicitly to route
              // through the same backoff loop as a 5xx instead of failing fast
              // on one blip (a bare SyntaxError from res.json() has no such
              // signal and would otherwise fail immediately).
              const err = new WorkdayApiError(
                `Workday API returned non-JSON body for ${url}: ${parseErr?.message || parseErr}`,
                res.status,
                url,
              );
              err.retryable = true;
              throw err;
            }
          } finally {
            clearTimeout(timer);
          }
        };
        return typeof withEgressRequest === 'function'
          ? withEgressRequest(directRequest)
          : directRequest();
      },
      {
        retries,
        retryBaseMs,
        label: `workday ${url}`,
        // WorkdayAuthError (401/403) is a persistent anti-bot block, never
        // retry. Otherwise defer to the shared transient classifier (which
        // honours the `retryable` flag set above + network/timeout signals).
        isTransient: (err) =>
          !(err instanceof WorkdayAuthError)
          && !(err instanceof WorkdayRateLimitError)
          && isTransientFetchError(err),
        onTransientFailure,
      },
    );
  } catch (caught) {
    // The retries for a 403 that was a burst ran out: the answer is the access
    // block it always was, with no browser replay of a throttled request.
    if (caught?.burstForbidden) throw caught.burstForbidden;
    const err = caught;
    const connectionLevelFailure = err instanceof WorkdayApiError
      ? err.statusCode === 0 && isTransientFetchError(err)
      : isConnectionLevelFetchError(err);
    // A retryable HTTP response can still be an edge/WAF failure for the
    // datacenter request. Workday's same-origin browser transport is the
    // available alternate egress/request stack for JSON POSTs; use it once
    // after the direct retry budget is exhausted, just like the connection
    // failure path. Jina Reader is intentionally not used here because it
    // cannot preserve Workday's POST JSON contract.
    const retryBudgetExhausted = err instanceof WorkdayApiError
      && isRetryBudgetExhaustedError(err);
    // An exhausted 429 stays on the direct transport: the tenant circuit in
    // createWorkdayRequestContext surfaces it without replaying through the
    // same-egress browser fallback (#19723). The only path left for a 429 is
    // the source relay, a DIFFERENT egress, reached from the request context
    // once the circuit is open (see rescueThroughRelay). Connection failures
    // and other retryable HTTP responses can still use the browser fallback.
    const rateLimited = Number(err?.statusCode ?? err?.status) === 429;
    if (browserFallback && !rateLimited && (connectionLevelFailure || retryBudgetExhausted)) {
      try {
        if (typeof beforeBrowserFallback === 'function') await beforeBrowserFallback();
        const browserRequest = () => browserFallback({ url, method, body, userAgent, timeoutMs });
        return await (typeof withEgressRequest === 'function'
          ? withEgressRequest(browserRequest)
          : browserRequest());
      } catch (fallbackErr) {
        const fallbackStatus = Number(fallbackErr?.statusCode ?? fallbackErr?.status);
        if (fallbackStatus === 429) {
          const retryAfterMs = typeof fallbackErr?.retryAfterMs === 'number'
            && Number.isFinite(fallbackErr.retryAfterMs)
            ? Math.min(Math.max(0, fallbackErr.retryAfterMs), retryAfterCapMs)
            : parseRetryAfterMs(
              fallbackErr?.retryAfter ?? fallbackErr?.response?.headers?.get?.('retry-after'),
              { capMs: retryAfterCapMs },
            );
          const retryAfterHintMs = fallbackErr instanceof WorkdayRateLimitError
            ? fallbackErr.retryAfterHintMs
            : parseRetryAfterMs(
              fallbackErr?.retryAfter ?? fallbackErr?.response?.headers?.get?.('retry-after'),
              { capMs: WORKDAY_RETRY_AFTER_CAP_MS },
            );
          throw new WorkdayRateLimitError(url, {
            consecutiveFailures: Math.max(
              DEFAULT_RATE_LIMIT_CIRCUIT_THRESHOLD,
              Number(fallbackErr?.consecutiveFailures) || 0,
            ),
            retryAfterMs: retryAfterMs ?? Math.max(0, Number(fallbackCooldownMs) || 0),
            retryAfterHintMs,
            circuitOpen: true,
            retryExhausted: true,
          });
        }
        // A browser response is stronger evidence than the original socket
        // failure: preserve an observed HTTP/auth failure. If the browser
        // transport also cannot connect, keep the original connection-level
        // error so the crawler's soft-exit and health receipt remain intact.
        if (fallbackErr instanceof WorkdayApiError && fallbackErr.statusCode !== 0) {
          const fallbackWasRetryable = fallbackErr.retryable === true
            || RETRYABLE_STATUS.has(fallbackErr.statusCode);
          if (retryBudgetExhausted && fallbackWasRetryable) {
            // Keep the direct terminal error's retryExhausted marker while
            // letting a retryable browser response supply its HTTP metadata.
            err.statusCode = fallbackErr.statusCode;
            if (fallbackErr.status !== undefined) err.status = fallbackErr.status;
            err.retryable = fallbackErr.retryable;
            err.retryAfter = fallbackErr.retryAfter ?? null;
            throw err;
          }
          throw fallbackErr;
        }
        console.warn(`⚠️ Workday browser transport fallback failed for ${url}: ${fallbackErr?.message || fallbackErr}`);
      }
    }
    if (err instanceof WorkdayApiError) throw err; // includes WorkdayAuthError
    throw new WorkdayApiError(
      `Workday fetch failed for ${url}: ${err?.message || err}`,
      0,
      url,
    );
  }
}

const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;
// Workday crawler groups run several detached workers on one runner. A shared
// start interval keeps their aggregate request rate below the existing
// per-worker default while preventing bursts at the tenant/egress boundary.
const DEFAULT_EGRESS_MIN_DELAY_MS = 500;
const EGRESS_LOCK_RETRY_MS = 50;

function defaultWorkdayEgressStateDir() {
  const runnerTemp = String(process.env.RUNNER_TEMP || '').trim();
  // Unit tests and one-off local crawls do not share an egress with detached
  // crawler workers. Restrict the implicit path to the generated crawler job;
  // callers can still opt in explicitly with WORKDAY_EGRESS_STATE_DIR.
  if (!runnerTemp || (!process.env.CRAWLER_GROUP_MAX_PARALLEL && !process.env.JOBS_SLICE_FILE)) {
    return null;
  }
  return path.join(runnerTemp, 'crawler-generation', 'workday-egress');
}

function readWorkdayEgressState(statePath) {
  try {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return {
      blockedUntil: Number.isFinite(state?.blockedUntil) ? Math.max(0, state.blockedUntil) : 0,
      nextRequestAt: Number.isFinite(state?.nextRequestAt) ? Math.max(0, state.nextRequestAt) : 0,
    };
  } catch {
    // A missing or damaged advisory state file must not leave the runner stuck.
    // The lock itself is published atomically and has crash-safe takeover.
    return { blockedUntil: 0, nextRequestAt: 0 };
  }
}

function writeWorkdayEgressState(statePath, state) {
  const tempPath = `${statePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(state), { flag: 'wx' });
    fs.renameSync(tempPath, statePath);
  } finally {
    try {
      fs.unlinkSync(tempPath);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
}

async function withRunnerWorkdayEgress(operation, {
  stateDir,
  minDelayMs = DEFAULT_EGRESS_MIN_DELAY_MS,
  fallbackCooldownMs = DEFAULT_RATE_LIMIT_COOLDOWN_MS,
  retryAfterCapMs = MAX_RETRY_AFTER_MS,
} = {}) {
  if (!stateDir) return operation();

  const resolvedStateDir = path.resolve(stateDir);
  fs.mkdirSync(resolvedStateDir, { recursive: true });
  const lockPath = path.join(resolvedStateDir, 'workday-egress.lock');
  const statePath = path.join(resolvedStateDir, 'workday-egress-state.json');
  const minimumDelayMs = Number.isFinite(Number(minDelayMs))
    ? Math.max(0, Number(minDelayMs))
    : DEFAULT_EGRESS_MIN_DELAY_MS;

  while (true) {
    const gate = await withSingleFlightLockAsync(lockPath, async () => {
      const state = readWorkdayEgressState(statePath);
      const waitMs = Math.max(state.blockedUntil, state.nextRequestAt) - Date.now();
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));

      state.nextRequestAt = Date.now() + minimumDelayMs;
      writeWorkdayEgressState(statePath, state);
      try {
        return await operation();
      } catch (error) {
        const status = Number(error?.statusCode ?? error?.status);
        if (status === 429) {
          // Persist both source 429s and terminal circuit errors. The latter
          // carry the remaining in-process Retry-After window, which keeps
          // another worker from immediately recreating the same burst.
          const retryAfterMs = Number.isFinite(Number(error?.retryAfterMs))
            ? Math.min(retryAfterCapMs, Math.max(0, Number(error.retryAfterMs)))
            : parseRetryAfterMs(
              error?.retryAfter ?? error?.response?.headers?.get?.('retry-after'),
              { capMs: retryAfterCapMs },
            );
          const cooldownMs = retryAfterMs === null
            ? Math.max(0, Number(fallbackCooldownMs) || 0)
            : retryAfterMs;
          state.blockedUntil = Math.max(state.blockedUntil, Date.now() + cooldownMs);
          writeWorkdayEgressState(statePath, state);
        }
        throw error;
      }
    });

    if (gate.acquired) return gate.value;
    await new Promise((resolve) => setTimeout(resolve, EGRESS_LOCK_RETRY_MS));
  }
}

// Contract of #19723, unchanged: no browser (or any other) replay of an
// exhausted 429 on the SAME egress. A request that reached the source relay
// leaves from another egress (Cloud Run europe-west6, not a GitHub runner), so
// it does not repeat the 429 on the same egress and does not amend #19723. The
// relay stays admitted only with the direct circuit open, strictly sequential
// per tenant, within the finite budgets below, and halted at the first 429
// (relay-own or tenant) or any relay failure. Empirical basis for the choice of
// egress: #20279 (the same tenants answer 200 from non-runner IPs).
// Two consecutive 429s prove that changing only the Workday URL cannot clear
// a tenant/egress limit. With the existing two-minute Retry-After cap, this
// keeps the worst bounded exit below five minutes (2 x 120s).
const DEFAULT_RATE_LIMIT_CIRCUIT_THRESHOLD = 2;
const implicitRateLimitStates = new Map();

// Source-relay budgets (see rescueThroughRelay), counted per tenant for the
// whole process and across request contexts, so several crawlers or parsers of
// one tenant cannot each spend a fresh allowance. Calibration: the Swiss
// listings of the affected tenants are 1 page and <= ~10 postings (group-22
// proof run 45924044578); 25 listing pages and 40 details leave a wide margin.
const DEFAULT_LISTING_RELAY_BUDGET = 25;
const DEFAULT_DETAIL_RELAY_BUDGET = 40;
const MAX_RELAY_BUDGET = 100;
// The relay enforces 1 request/s per tenant host; stay above it.
const DEFAULT_RELAY_BACKOFF_MS = 1_500;
const MAX_RELAY_BACKOFF_MS = 30_000;
// Aggregate wall-clock of the whole relay fallback per tenant and process. The
// check runs before each request: worst case is the budget plus one backoff
// and one relay request timeout.
const DEFAULT_RELAY_WALL_BUDGET_MS = 600_000;
const MAX_RELAY_WALL_BUDGET_MS = 900_000;
const relayLedgers = new Map();

function sanitizeRelayBudget(name, value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`createWorkdayRequestContext: ${name} must be a finite number >= 0 (got ${String(value)})`);
  }
  return Math.min(Math.floor(value), MAX_RELAY_BUDGET);
}

function sanitizeRelayDuration(name, value, fallback, max) {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) {
    throw new TypeError(`createWorkdayRequestContext: ${name} must be a finite number between 0 and ${max} (got ${String(value)})`);
  }
  return value;
}

function relayLedger(apiBase) {
  const key = tenantKey(apiBase);
  if (!relayLedgers.has(key)) {
    relayLedgers.set(key, {
      listing: 0, detail: 0, halted: false, lastRequestAt: 0, wallSpentMs: 0, queue: Promise.resolve(),
    });
  }
  return relayLedgers.get(key);
}

// Default relay transport: on only when the workflow wired the relay for this
// member (JOBS_SOURCE_RELAY_URL), so local runs and tests keep the direct-only
// behavior. One attempt: this module owns the retry/stop policy.
function defaultRelayFallback() {
  if (!String(process.env.JOBS_SOURCE_RELAY_URL || '').trim()) return null;
  return ({ url, method, body, timeoutMs }) => fetchSourceViaRelay(url, {
    method,
    body,
    maxAttempts: 1,
    timeoutMs,
  });
}

// URL-equivalent spellings of one tenant (host case, default port, trailing
// slash, fragment) must share one budget ledger and one implicit 429 state.
function tenantKey(apiBase) {
  const raw = String(apiBase).trim();
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return raw.replace(/\/+$/, '');
  }
}

function newRateLimitState(apiBase) {
  return {
    blockedUntil: 0,
    consecutiveRateLimits: 0,
    lastRateLimitUrl: apiBase,
    retryAfterHintMs: null,
    queue: Promise.resolve(),
    observedRateLimits: new WeakSet(),
    // True once the source relay answered a request after the direct circuit
    // opened (log-once marker; the circuit itself keeps routing to the relay).
    relayEngaged: false,
  };
}

function implicitRateLimitState(apiBase) {
  const key = tenantKey(apiBase);
  if (!implicitRateLimitStates.has(key)) {
    implicitRateLimitStates.set(key, newRateLimitState(key));
  }
  return implicitRateLimitStates.get(key);
}

/** Test isolation for the process-wide policy used by legacy no-context callers. */
export function resetWorkdayImplicitRateLimitStateForTests() {
  implicitRateLimitStates.clear();
  relayLedgers.clear();
  resetWorkdayBurstStateForTests();
}

/**
 * Own the transport for one Workday tenant during a crawler run.
 *
 * Workday rate-limits at the tenant/egress boundary, not at an individual
 * detail URL. A caller that fetches a listing followed by many details must
 * therefore share the 429 cooldown. The queue also makes the policy explicit:
 * no second request can start while a previous request is waiting out the
 * tenant's Retry-After window.
 *
 * @param {string} apiBase
 * @param {{ browserFallback?: Function|null, retryAfterCapMs?: number, fallbackCooldownMs?: number, rateLimitCircuitThreshold?: number, rateLimitState?: object, egressStateDir?: string|null, egressMinDelayMs?: number }} [options]
 * @param {{ browserFallback?: Function|null, publicUrl?: string, retryAfterCapMs?: number, fallbackCooldownMs?: number, rateLimitCircuitThreshold?: number, rateLimitState?: object, relayFallback?: Function|null, listingRelayBudget?: number, detailRelayBudget?: number, relayBackoffMs?: number, relayWallBudgetMs?: number, relayNow?: () => number, relaySleep?: (ms: number) => Promise<void>, cooldownNow?: () => number, cooldownSleep?: (ms: number) => Promise<void> }} [options]
 *   Source-relay fallback (different egress, #19723-compatible): after the direct 429 circuit opens, requests go
 *   through `relayFallback({ url, method, body, timeoutMs })` (default: the jobs source relay when
 *   JOBS_SOURCE_RELAY_URL is set; `null` disables it), sequential per tenant, within per-tenant/per-process budgets
 *   (listing pages / details / wall clock), spaced by `relayBackoffMs`, halted at the first 429 or relay failure.
 * @returns {{ request: (url: string, options?: object) => Promise<any>, close: () => Promise<void> }}
 */
export function createWorkdayRequestContext(apiBase, options = {}) {
  if (!apiBase) throw new TypeError('createWorkdayRequestContext: apiBase is required');

  const {
    browserFallback: configuredBrowserFallback,
    publicUrl,
    retryAfterCapMs = MAX_RETRY_AFTER_MS,
    fallbackCooldownMs = DEFAULT_RATE_LIMIT_COOLDOWN_MS,
    rateLimitCircuitThreshold = DEFAULT_RATE_LIMIT_CIRCUIT_THRESHOLD,
    egressStateDir = process.env.WORKDAY_EGRESS_STATE_DIR || defaultWorkdayEgressStateDir(),
    egressMinDelayMs = DEFAULT_EGRESS_MIN_DELAY_MS,
  } = options;
  const relayFallback = options.relayFallback === undefined
    ? defaultRelayFallback()
    : options.relayFallback;
  const listingRelayBudget = sanitizeRelayBudget('listingRelayBudget', options.listingRelayBudget, DEFAULT_LISTING_RELAY_BUDGET);
  const detailRelayBudget = sanitizeRelayBudget('detailRelayBudget', options.detailRelayBudget, DEFAULT_DETAIL_RELAY_BUDGET);
  const relayBackoffMs = sanitizeRelayDuration('relayBackoffMs', options.relayBackoffMs, DEFAULT_RELAY_BACKOFF_MS, MAX_RELAY_BACKOFF_MS);
  const relayWallBudgetMs = sanitizeRelayDuration('relayWallBudgetMs', options.relayWallBudgetMs, DEFAULT_RELAY_WALL_BUDGET_MS, MAX_RELAY_WALL_BUDGET_MS);
  // Injectable clocks and timers for relay backoff and cross-run cooldown.
  const relayNow = typeof options.relayNow === 'function' ? options.relayNow : Date.now;
  const cooldownNow = typeof options.cooldownNow === 'function' ? options.cooldownNow : Date.now;
  const cooldownSleep = options.cooldownSleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const cooldownWaitBudgetMs = Math.min(retryAfterCapMs, MAX_RETRY_AFTER_MS);
  const relaySleep = typeof options.relaySleep === 'function'
    ? options.relaySleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const ledger = relayLedger(apiBase);
  let browserSession = null;
  let closed = false;
  const rateLimitState = options.rateLimitState ?? newRateLimitState(apiBase);
  const circuitThreshold = Math.max(
    1,
    Number(rateLimitCircuitThreshold) || DEFAULT_RATE_LIMIT_CIRCUIT_THRESHOLD,
  );

  const browserFallback = configuredBrowserFallback === undefined
    ? async (args) => {
        browserSession ||= createWorkdayBrowserJsonFallback(apiBase, { publicUrl });
        return browserSession.request(args);
      }
    : configuredBrowserFallback;

  const observeRateLimit = (err) => {
    const status = Number(err?.statusCode ?? err?.status);
    if (status !== 429) return false;
    const retryAfterMs = typeof err?.retryAfterMs === 'number' && Number.isFinite(err.retryAfterMs)
      ? Math.min(Math.max(0, err.retryAfterMs), retryAfterCapMs)
      : parseRetryAfterMs(
        err?.retryAfter ?? err?.response?.headers?.get?.('retry-after'),
        { capMs: retryAfterCapMs },
      );
    const cooldownMs = retryAfterMs === null
      ? Math.max(0, Number(fallbackCooldownMs) || 0)
      : retryAfterMs;
    rateLimitState.blockedUntil = Math.max(rateLimitState.blockedUntil, Date.now() + cooldownMs);
    // The in-run wait is capped at two minutes; the cross-run cooldown honours
    // the vendor's full Retry-After (capped separately at 24 h).
    let rawHint = null;
    if (typeof err?.retryAfterHintMs === 'number' && Number.isFinite(err.retryAfterHintMs)) {
      rawHint = Math.min(WORKDAY_RETRY_AFTER_CAP_MS, Math.max(0, err.retryAfterHintMs));
    } else if (!(err instanceof WorkdayRateLimitError)) {
      rawHint = parseRetryAfterMs(
        err?.retryAfter ?? err?.response?.headers?.get?.('retry-after'),
        { capMs: WORKDAY_RETRY_AFTER_CAP_MS },
      );
    }
    if (rawHint !== null) rateLimitState.retryAfterHintMs = Math.max(rateLimitState.retryAfterHintMs ?? 0, rawHint);
    rateLimitState.lastRateLimitUrl = err?.url || rateLimitState.lastRateLimitUrl;
    if (!err || typeof err !== 'object' || !rateLimitState.observedRateLimits.has(err)) {
      rateLimitState.consecutiveRateLimits += 1;
      if (err && typeof err === 'object') rateLimitState.observedRateLimits.add(err);
    }
    return true;
  };

  const waitForRateLimit = async () => {
    const waitMs = rateLimitState.blockedUntil - Date.now();
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
  };

  const rateLimitError = (url, sourceError = null) => {
    const error = new WorkdayRateLimitError(url || rateLimitState.lastRateLimitUrl, {
      consecutiveFailures: rateLimitState.consecutiveRateLimits,
      retryAfterMs: Math.max(0, rateLimitState.blockedUntil - Date.now()),
      retryAfterHintMs: rateLimitState.retryAfterHintMs,
      circuitOpen: rateLimitState.consecutiveRateLimits >= circuitThreshold,
      retryExhausted: Boolean(sourceError?.retryExhausted || sourceError?.retryBudgetExhausted),
    });
    // This error reports a 429 already counted in the shared state (or the
    // circuit already open); catching it again must not extend the circuit.
    rateLimitState.observedRateLimits.add(error);
    return error;
  };

  const beforeDirectAttempt = async () => {
    if (rateLimitState.consecutiveRateLimits >= circuitThreshold) {
      throw rateLimitError(rateLimitState.lastRateLimitUrl);
    }
    await waitForRateLimit();
  };

  const onTransientFailure = async (err, retry) => {
    if (!observeRateLimit(err)) return;
    // fetchWithRetry invokes this hook before its exponential delay. Waiting
    // here makes the no-header tenant cooldown govern this retry too. A valid
    // Retry-After is already applied (with the same shared cap) by that loop;
    // waiting here as well would double the vendor-requested cooldown.
    const retryAfterMs = parseRetryAfterMs(
      err?.retryAfter ?? err?.response?.headers?.get?.('retry-after'),
      { capMs: retryAfterCapMs },
    );
    if (retryAfterMs === null
      && rateLimitState.consecutiveRateLimits < circuitThreshold
      && retry.attempt < retry.maxRetries) {
      await waitForRateLimit();
    }
  };

  const enqueue = (url, requestOptions = {}) => {
    if (closed) return Promise.reject(new Error('Workday request context is already closed'));

    // The direct stack is rate limited for this tenant (circuit open), so the
    // rest of the crawl is lost with it. The relay leaves from another egress
    // and is admitted only inside the bounds in the contract comment above:
    // circuit open, strictly sequential (the tenant ledger queue), finite
    // budgets and wall clock, a backoff between requests, and a stop at the
    // first 429 or relay failure, always surfaced as the typed error.
    const rescueThroughRelay = async (terminalError) => {
      const method = String(requestOptions.method || 'GET').toUpperCase();
      const kind = method === 'POST' ? 'listing' : 'detail';
      const budget = kind === 'listing' ? listingRelayBudget : detailRelayBudget;
      // A single terminal 429 (retry budget 0, short Retry-After) never qualifies.
      if (
        !relayFallback
        || ledger.halted
        || ledger[kind] >= budget
        || rateLimitState.consecutiveRateLimits < circuitThreshold
      ) {
        throw terminalError || rateLimitError(url);
      }
      const serial = ledger.queue.then(() => runRelayRequest(), () => runRelayRequest());
      ledger.queue = serial.catch(() => {});
      return serial;

      async function runRelayRequest() {
        if (ledger.halted || ledger[kind] >= budget || ledger.wallSpentMs >= relayWallBudgetMs) {
          throw terminalError || rateLimitError(url);
        }
        ledger[kind] += 1;
        const startedAt = relayNow();
        const stopTenant = (reason) => {
          ledger.halted = true;
          console.warn(`⚠️ Workday source relay stopped for ${tenantKey(apiBase)} (${reason}): ${url}`);
        };
        try {
          const backoffWait = ledger.lastRequestAt + relayBackoffMs - relayNow();
          if (backoffWait > 0) await relaySleep(backoffWait);
          ledger.lastRequestAt = relayNow();
          let result;
          try {
            result = await relayFallback({
              url,
              method,
              body: requestOptions.body,
              timeoutMs: requestOptions.timeoutMs || DEFAULT_TIMEOUT_MS,
            });
          } catch (relayErr) {
            result = null;
            console.warn(`⚠️ Workday source relay request failed: ${relayErr?.message || relayErr}`);
          }
          ledger.lastRequestAt = relayNow();
          // Not configured, unauthenticated, capped, timed out: no other path.
          if (!result || !Number.isFinite(Number(result.status))) {
            stopTenant('relay unavailable');
            throw terminalError || rateLimitError(url);
          }
          const status = Number(result.status);
          if (status === 429) {
            // The relay (or the tenant behind it) is throttled too: the limit is
            // not the runner egress alone, so no further relay request of this
            // tenant. Surface the typed error and keep the direct circuit open.
            if (result.upstream && typeof result.retryAfter === 'string') {
              observeRateLimit({ status, retryAfter: result.retryAfter, url });
            }
            stopTenant('HTTP 429');
            rateLimitState.consecutiveRateLimits = Math.max(rateLimitState.consecutiveRateLimits, circuitThreshold);
            throw rateLimitError(url, { retryExhausted: true });
          }
          if (!result.upstream) {
            stopTenant(`relay error HTTP ${status}`);
            throw terminalError || rateLimitError(url);
          }
          if (status === 401 || status === 403) {
            throw new WorkdayAuthError(`Workday auth/anti-bot block (HTTP ${status}) via relay for ${url}`, status, url);
          }
          if (status < 200 || status >= 300) {
            const err = new WorkdayApiError(`Workday API error HTTP ${status} via relay for ${url}`, status, url);
            err.status = status;
            err.retryable = RETRYABLE_STATUS.has(status);
            throw err;
          }
          let data;
          try {
            data = JSON.parse(result.text);
          } catch (parseErr) {
            const err = new WorkdayApiError(
              `Workday API returned non-JSON body via relay for ${url}: ${parseErr?.message || parseErr}`,
              status,
              url,
            );
            err.retryable = true;
            throw err;
          }
          if (!rateLimitState.relayEngaged) {
            console.warn(`⚠️ Workday ${kind} recovered through the source relay after direct HTTP 429: ${url}`);
          }
          rateLimitState.relayEngaged = true;
          return data;
        } finally {
          ledger.wallSpentMs += Math.max(0, relayNow() - startedAt);
        }
      }
    };

    const run = async () => {
      // The fleet recurs daily. A launch seconds before the 24-hour deadline
      // can otherwise skip a full day. Use the existing request wait budget,
      // then recheck the deadline before any direct or relay request.
      const tenant = tenantKey(apiBase);
      const nowMs = cooldownNow();
      let cooldown = checkWorkdayCooldown(tenant, nowMs);
      if (cooldown) {
        const waitMs = workdayCooldownDeadlineMs(cooldown) - nowMs;
        if (waitMs <= cooldownWaitBudgetMs) {
          await cooldownSleep(waitMs);
          cooldown = checkWorkdayCooldown(tenant, cooldownNow());
        }
        if (cooldown) {
          noteWorkdayCooldownSkipped(tenant);
          throw new WorkdayRateLimitCooldownError(url, cooldown);
        }
      }

      // The relay already answered while the direct circuit is open: do not
      // send more direct requests that are known to be 429.
      if (relayFallback && !ledger.halted
          && rateLimitState.consecutiveRateLimits >= circuitThreshold) {
        return rescueThroughRelay(null);
      }
      try {
        const data = await fetchJsonWithRetry(url, {
          ...requestOptions,
          fallbackCooldownMs,
          retryAfterCapMs,
          browserFallback,
          beforeDirectAttempt,
          beforeBrowserFallback: waitForRateLimit,
          onTransientFailure,
          withEgressRequest: (operation) => withRunnerWorkdayEgress(operation, {
            stateDir: egressStateDir,
            minDelayMs: egressMinDelayMs,
            fallbackCooldownMs,
            retryAfterCapMs,
          }),
        });
        rateLimitState.consecutiveRateLimits = 0;
        rateLimitState.relayEngaged = false;
        return data;
      } catch (err) {
        if (err instanceof WorkdayRateLimitError) {
          if (!rateLimitState.observedRateLimits.has(err)) {
            observeRateLimit(err);
            // A browser transport 429 is evidence that this tenant/egress is
            // throttled too; no later request in this context may go direct.
            rateLimitState.consecutiveRateLimits = Math.max(
              rateLimitState.consecutiveRateLimits,
              circuitThreshold,
              Number(err.consecutiveFailures) || 0,
            );
            return rescueThroughRelay(rateLimitError(url, err));
          }
          return rescueThroughRelay(err);
        }
        if (observeRateLimit(err)) return rescueThroughRelay(rateLimitError(url, err));
        rateLimitState.consecutiveRateLimits = 0;
        throw err;
      }
    };

    const pending = rateLimitState.queue.then(run, run).then(
      (data) => {
        rateLimitState.retryAfterHintMs = null;
        noteWorkdayRequestSucceeded(tenantKey(apiBase));
        return data;
      },
      (err) => {
        if (err instanceof WorkdayRateLimitError && !(err instanceof WorkdayRateLimitCooldownError)) {
          noteWorkdayRateLimited(tenantKey(apiBase), { retryAfterMs: rateLimitState.retryAfterHintMs ?? null });
        }
        throw err;
      },
    );
    rateLimitState.queue = pending.catch(() => {});
    return pending;
  };

  // Residential page-store tier (before the cooldown and the network): a Mac with a
  // residential IP already made this request; a hit never reaches Workday. With a
  // COMPLETE store the gate also forgets the inherited 429 cooldown; a miss takes the
  // normal path below, one request, with its cooldown and circuit as today.
  const request = (url, requestOptions = {}) => {
    if (closed) return Promise.reject(new Error('Workday request context is already closed'));
    const gate = getWorkdayStoreGate();
    if (!gate.enabled()) return enqueue(url, requestOptions);
    const tenant = tenantKey(apiBase);
    return gate.lookup({
      tenant,
      method: requestOptions.method || 'GET',
      url,
      body: requestOptions.body,
      storeVariant: requestOptions.storeVariant,
    })
      .then((served) => {
        if (!served.hit) return enqueue(url, requestOptions);
        if (served.complete) noteWorkdayRequestSucceeded(tenant);
        return served.data;
      });
  };

  const close = async () => {
    closed = true;
    await rateLimitState.queue;
    await browserSession?.close();
  };

  return { request, close };
}

/**
 * Fetch one Workday JSON request with the direct transport first and a lazy
 * same-origin browser transport for connection failures and retryable
 * non-429 responses after the direct retry budget is exhausted.
 * The browser session is owned by this call, so callers that need to recover
 * multiple requests should pass a shared `browserFallback` function instead.
 *
 * @param {string} apiBase Workday CXS base used to derive the public career URL.
 * @param {string} url Request URL under the same Workday tenant.
 * @param {object} [options]
 * @returns {Promise<any>}
 */
export async function fetchWorkdayJsonWithRetry(apiBase, url, options = {}) {
  if (options.requestContext) {
    const { requestContext, ...requestOptions } = options;
    return requestContext.request(url, requestOptions);
  }

  // A caller without a tenant-wide context still needs the same policy inside
  // this request. Otherwise its retry loop bypasses the no-header cooldown and
  // returns an untyped 429 that higher-level listing/detail helpers can degrade
  // into partial output.
  const {
    browserFallback,
    publicUrl,
    retryAfterCapMs,
    fallbackCooldownMs,
    rateLimitCircuitThreshold,
    egressStateDir,
    egressMinDelayMs,
    relayFallback,
    listingRelayBudget,
    detailRelayBudget,
    relayBackoffMs,
    relayWallBudgetMs,
    relayNow,
    relaySleep,
    cooldownNow,
    cooldownSleep,
    ...requestOptions
  } = options;
  const requestContext = createWorkdayRequestContext(apiBase, {
    browserFallback,
    publicUrl,
    retryAfterCapMs,
    fallbackCooldownMs,
    rateLimitCircuitThreshold,
    egressStateDir,
    egressMinDelayMs,
    relayFallback,
    listingRelayBudget,
    detailRelayBudget,
    relayBackoffMs,
    relayWallBudgetMs,
    relayNow,
    relaySleep,
    cooldownNow,
    cooldownSleep,
    rateLimitState: implicitRateLimitState(apiBase),
  });

  try {
    return await requestContext.request(url, requestOptions);
  } finally {
    await requestContext.close();
  }
}

/* ── Listing iterator ──────────────────────────────────────────────────── */

/**
 * @typedef {object} WorkdayJobPosting
 * @property {string} [title]
 * @property {string} [externalPath]
 * @property {string} [locationsText]
 * @property {string} [postedOn]
 * @property {string[]} [bulletFields]
 */

/**
 * @typedef {object} WorkdayFetchOptions
 * @property {string[]} [locationFilters] Workday `locationCountry` facet values
 *   (Switzerland is `187134fccb084a0ea9b4b95f23890dbe` on most tenants but
 *   varies — caller must supply the correct ID for the target tenant).
 * @property {Record<string, string[]>} [appliedFacets] Raw facet override; if
 *   provided, takes precedence over `locationFilters`.
 * @property {string} [searchText] Optional keyword filter (default `''`).
 * @property {number} [pageSize] Postings per page (Workday accepts ≤20 reliably; default 20).
 * @property {number} [maxPages] Hard cap on pagination (default 10 → 200 jobs).
 * @property {string} [userAgent] Override User-Agent header.
 * @property {number} [minDelayMs] Polite delay between paginated calls (default 2000ms).
 * @property {number} [timeoutMs] Per-request timeout (default 20000ms).
 * @property {number} [fallbackCooldownMs] Cooldown for a 429 without Retry-After.
 * @property {number} [rateLimitCircuitThreshold] Consecutive 429 responses before opening the circuit.
 * @property {{ request: (url: string, options?: object) => Promise<any> }} [requestContext]
 *   Shared tenant transport. When present, listing pages use its serialized
 *   browser session and Retry-After cooldown instead of owning a new session.
 * @property {(args: {url: string, method: string, body?: string, userAgent: string, timeoutMs: number}) => Promise<any>|null} [browserFallback] Test or caller-supplied browser transport for connection-level failures and retryable non-429 HTTP responses. `null` disables the default browser transport.
 * @property {WorkdayFetchStats} [stats] Optional mutable object the iterator
 *   fills with how pagination ended. Read-only signal: passing it never changes
 *   what is fetched or yielded.
 */

/**
 * @typedef {Object} WorkdayFetchStats
 * @property {number|null} firstPageTotal `total` reported by page 0, or null
 *   when page 0 did not carry a nonnegative safe integer.
 * @property {number} yielded Postings yielded so far.
 * @property {'empty-page'|'total-reached'|'short-page'|'max-pages'|'page-error'|null} endReason
 *   Why pagination stopped. Errors reject the iteration even after rows were yielded.
 */

/**
 * Read a declared total without coercion. Zero does not bound pagination.
 * @param {unknown} value
 * @returns {number | null}
 */
export function normalizeWorkdayTotal(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Determine whether the page proves the listing has ended.
 * @param {{ source: string, count: number, pageSize: number, fetched: number, total: unknown }} page
 * @returns {'total-reached' | 'empty-page' | 'short-page' | null}
 * @throws {Error} If a short page ends below the declared total.
 */
export function workdayPageEnd({ source, count, pageSize, fetched, total }) {
  const declaredTotal = normalizeWorkdayTotal(total);
  const hasDeclaredTotal = declaredTotal !== null && declaredTotal > 0;
  if (hasDeclaredTotal && fetched >= declaredTotal) return 'total-reached';
  if (count >= pageSize) return null;
  if (hasDeclaredTotal) {
    throw new Error(`${source} Workday listing ended after ${fetched} of ${declaredTotal} declared postings.`);
  }
  return count === 0 ? 'empty-page' : 'short-page';
}

/**
 * Iterate over Workday job postings for a given tenant, paginating politely.
 *
 * Yields one `jobPosting` at a time. The listing ends when the declared
 * positive total is reached or a short or empty page arrives without a
 * declared positive total.
 *
 * A malformed response, a short page below the declared total, or exhausting
 * `maxPages` without a proven end throws. Transport errors also propagate.
 * Callers that publish a complete listing must consume the iterator to the end
 * before using its rows.
 *
 * @param {string} apiBase Output of `buildWorkdayApiBase`.
 * @param {WorkdayFetchOptions} [options]
 * @returns {AsyncGenerator<WorkdayJobPosting>}
 *
 * @example
 *   const apiBase = buildWorkdayApiBase('lonza.wd3.myworkdayjobs.com', 'Lonza_Careers');
 *   for await (const posting of fetchWorkdayJobs(apiBase, {
 *     locationFilters: ['187134fccb084a0ea9b4b95f23890dbe'],
 *     maxPages: 10,
 *   })) {
 *     const id = extractWorkdayJobIdentity(posting, { apiBase, company: 'Lonza' });
 *     console.log(id.title, id.location);
 *   }
 */
export async function* fetchWorkdayJobs(apiBase, options = {}) {
  if (!apiBase) throw new TypeError('fetchWorkdayJobs: apiBase is required');

  const {
    locationFilters,
    appliedFacets,
    searchText = '',
    pageSize = DEFAULT_PAGE_SIZE,
    maxPages = DEFAULT_MAX_PAGES,
    userAgent = DEFAULT_USER_AGENT,
    minDelayMs = DEFAULT_MIN_DELAY_MS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    publicUrl,
  } = options;

  const facets = appliedFacets
    ? appliedFacets
    : Array.isArray(locationFilters) && locationFilters.length > 0
    ? { locationCountry: locationFilters }
    : {};

  const endpoint = `${apiBase.replace(/\/+$/, '')}/jobs`;
  const requestContext = options.requestContext ?? null;
  const browserSession = !requestContext && options.browserFallback === undefined
    ? createWorkdayBrowserJsonFallback(apiBase, { publicUrl })
    : null;
  const browserFallback = !requestContext && options.browserFallback === undefined
    ? browserSession.request
    : options.browserFallback;
  const transport = requestContext ? { requestContext } : { browserFallback };

  let offset = 0;
  let yielded = 0;
  let total = 0;
  const stats = options.stats && typeof options.stats === 'object' ? options.stats : null;
  if (stats) {
    stats.firstPageTotal = null;
    stats.yielded = 0;
    stats.endReason = null;
  }
  const end = (reason) => {
    if (stats) stats.endReason = reason;
  };

  try {
    for (let page = 0; page < maxPages; page += 1) {
      const body = JSON.stringify({
        appliedFacets: facets,
        limit: pageSize,
        offset,
        searchText,
      });

      let data;
      try {
        data = await fetchWorkdayJsonWithRetry(apiBase, endpoint, {
          method: 'POST',
          body,
          userAgent,
          timeoutMs,
          retries: 1,
          retryAfterCapMs: options.retryAfterCapMs,
          fallbackCooldownMs: options.fallbackCooldownMs,
          rateLimitCircuitThreshold: options.rateLimitCircuitThreshold,
          ...transport,
        });
      } catch (err) {
        end('page-error');
        throw err;
      }

      const postings = requireJsonListShape(data, { key: 'jobPostings', source: `workday:${apiBase} offset ${offset}` });
      // A continuation page can echo total:0 even when it contains rows.
      // Preserve the first page's total and treat zero as unknown.
      if (page === 0) {
        total = normalizeWorkdayTotal(data.total);
        if (stats) stats.firstPageTotal = total;
      }

      const reason = workdayPageEnd({
        source: apiBase, count: postings.length, pageSize, fetched: yielded + postings.length, total,
      });

      for (const posting of postings) {
        yield posting;
        yielded += 1;
        if (stats) stats.yielded = yielded;
      }

      if (reason) {
        end(reason);
        return;
      }

      offset += pageSize;

      // Polite delay before the next paginated call.
      if (page < maxPages - 1 && minDelayMs > 0) {
        await new Promise((r) => setTimeout(r, minDelayMs));
      }
    }
    end('max-pages');
    throw new Error(`${apiBase} Workday pagination safety cap reached after ${maxPages} pages without a verified end.`);
  } finally {
    await browserSession?.close();
  }
}

/* ── Board summary (total + facets) ───────────────────────────────────── */

/**
 * @typedef {Object} WorkdayBoardSummary
 * @property {number|null} total `total` stated by page 0, or null when absent
 *   or not a finite number.
 * @property {number} postingCount postings shipped on page 0.
 * @property {Array<{ facetParameter?: string, values?: unknown[] }>} facets the
 *   `facets` array of page 0 (`[]` when absent).
 */

/**
 * Read page 0 of a career site for what it says about the WHOLE board: its
 * `total` and its `facets` (the tenant's own per-value counts, e.g. postings by
 * country). The listing iterator never exposes the facets, and they are the
 * only place a tenant states which countries it currently posts in.
 *
 * Fails loudly like the iterator: 401/403 → `WorkdayAuthError`, other HTTP
 * errors (404 for a renamed or retired site) → `WorkdayApiError`.
 *
 * @param {string} apiBase Output of `buildWorkdayApiBase`.
 * @param {{ appliedFacets?: Record<string, string[]>, storeVariant?: string, userAgent?: string, timeoutMs?: number, requestContext?: { request: Function }, browserFallback?: Function|null, retryAfterCapMs?: number, fallbackCooldownMs?: number, rateLimitCircuitThreshold?: number }} [options]
 * @returns {Promise<WorkdayBoardSummary>}
 */
export async function fetchWorkdayBoardSummary(apiBase, options = {}) {
  if (!apiBase) throw new TypeError('fetchWorkdayBoardSummary: apiBase is required');
  const {
    appliedFacets = {},
    storeVariant,
    userAgent = DEFAULT_USER_AGENT,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    publicUrl,
  } = options;
  const endpoint = `${apiBase.replace(/\/+$/, '')}/jobs`;
  const requestContext = options.requestContext ?? null;
  const browserSession = !requestContext && options.browserFallback === undefined
    ? createWorkdayBrowserJsonFallback(apiBase, { publicUrl })
    : null;
  const browserFallback = !requestContext && options.browserFallback === undefined
    ? browserSession.request
    : options.browserFallback;
  const transport = requestContext ? { requestContext } : { browserFallback };
  try {
    const data = await fetchWorkdayJsonWithRetry(apiBase, endpoint, {
      method: 'POST',
      storeVariant,
      body: JSON.stringify({ appliedFacets, limit: DEFAULT_PAGE_SIZE, offset: 0, searchText: '' }),
      userAgent,
      timeoutMs,
      retries: 1,
      retryAfterCapMs: options.retryAfterCapMs,
      fallbackCooldownMs: options.fallbackCooldownMs,
      rateLimitCircuitThreshold: options.rateLimitCircuitThreshold,
      ...transport,
    });
    const postings = assertJsonListShape(data, { key: 'jobPostings', source: `workday:${apiBase}` });
    return {
      total: typeof data?.total === 'number' && Number.isFinite(data.total) ? data.total : null,
      postingCount: postings.length,
      facets: Array.isArray(data?.facets) ? data.facets : [],
    };
  } finally {
    await browserSession?.close();
  }
}

/**
 * The leaf values of one facet, flattened: `[{ id, descriptor, count }]`.
 * Workday nests some facets (`locationMainGroup` → `Locations` → sites), so
 * groups are walked and only leaves are returned. `null` when the facet is not
 * on the page at all — which is not the same statement as "no values".
 *
 * @param {WorkdayBoardSummary['facets']} facets
 * @param {string} facetParameter e.g. `Country`, `locationCountry`
 * @returns {Array<{ id: string, descriptor: string, count: number|null }>|null}
 */
export function workdayFacetLeafValues(facets, facetParameter) {
  const facet = (Array.isArray(facets) ? facets : []).find((f) => f?.facetParameter === facetParameter);
  if (!facet || !Array.isArray(facet.values)) return null;
  const leaves = [];
  const walk = (values) => {
    for (const value of values) {
      if (!value || typeof value !== 'object') continue;
      if (Array.isArray(value.values)) {
        walk(value.values);
        continue;
      }
      leaves.push({
        id: String(value.id ?? ''),
        descriptor: String(value.descriptor ?? ''),
        count: typeof value.count === 'number' && Number.isFinite(value.count) ? value.count : null,
      });
    }
  };
  walk(facet.values);
  return leaves;
}

/* ── Detail fetch ──────────────────────────────────────────────────────── */

/**
 * Fetch a single Workday job's detail payload (`jobPostingInfo`) from the CXS
 * API.
 *
 * The listing endpoint (`POST /jobs`) returns only summary fields
 * (`title`, `externalPath`, `locationsText`, `postedOn`, `bulletFields`) —
 * it never carries the job body. The body lives at
 * `GET {apiBase}{externalPath}` under `jobPostingInfo.jobDescription` (HTML).
 *
 * Returns the parsed JSON on success. Returns `null` on any failure (4xx, 5xx,
 * timeout, abort, network error) so the caller can fall back to a structured
 * stub built from listing metadata without aborting the whole crawler run.
 *
 * NOTE: this helper deliberately swallows errors. Workday occasionally serves
 * 403 on individual listings (anti-bot heuristics) or 404 when a posting was
 * pulled between the listing and detail fetch. Either case should not poison
 * the rest of the run — the caller's thin-source guard catches widespread
 * failures.
 *
 * @param {string} apiBase Output of `buildWorkdayApiBase`.
 * @param {string} externalPath The `externalPath` field returned for each
 *   posting by the listing endpoint (already starts with `/job/...`).
 * @param {Object} [options]
 * @param {number} [options.timeoutMs] Per-request timeout. Default 15000ms.
 * @param {string} [options.userAgent] Override User-Agent header.
 * @param {number} [options.retries] Override the shared transient retry count.
 * @param {number} [options.retryAfterCapMs] Maximum accepted Retry-After cooldown.
 * @param {number} [options.fallbackCooldownMs] Cooldown for a 429 without Retry-After.
 * @param {number} [options.rateLimitCircuitThreshold] Consecutive 429 responses before opening the circuit.
 * @param {{ request: (url: string, options?: object) => Promise<any> }} [options.requestContext]
 *   Shared tenant transport for listing, detail and summary requests.
 * @param {(args: {url: string, method: string, body?: string, userAgent: string, timeoutMs: number}) => Promise<any>|null} [options.browserFallback] Alternate browser transport after direct retries are exhausted. Omit to use the lazy default browser transport; pass `null` to disable it.
 * @returns {Promise<any|null>} The detail JSON, or `null` on failure.
 *
 * @example
 *   const apiBase = buildWorkdayApiBase('roche.wd3.myworkdayjobs.com', 'roche-ext');
 *   const detail = await fetchWorkdayJobDetail(apiBase, posting.externalPath);
 *   const html = detail?.jobPostingInfo?.jobDescription || '';
 */
export async function fetchWorkdayJobDetail(apiBase, externalPath, options = {}) {
  if (!apiBase || !externalPath) return null;
  const {
    timeoutMs = 15_000,
    userAgent = DEFAULT_USER_AGENT,
    retries,
    publicUrl,
  } = options;
  const requestContext = options.requestContext ?? null;
  const browserSession = !requestContext && options.browserFallback === undefined
    ? createWorkdayBrowserJsonFallback(apiBase, { publicUrl })
    : null;
  const browserFallback = !requestContext && options.browserFallback === undefined
    ? browserSession.request
    : options.browserFallback;
  const transport = requestContext ? { requestContext } : { browserFallback };

  const url = `${String(apiBase).replace(/\/+$/, '')}${externalPath}`;

  // Per-job detail: degrade to null on persistent failure (the job is still
  // kept without enriched detail) but retry TRANSIENT blips so a network
  // hiccup doesn't silently drop the description on a single attempt.
  try {
    return await fetchWorkdayJsonWithRetry(apiBase, url, {
      method: 'GET',
      userAgent,
      timeoutMs,
      retries,
      retryAfterCapMs: options.retryAfterCapMs,
      fallbackCooldownMs: options.fallbackCooldownMs,
      rateLimitCircuitThreshold: options.rateLimitCircuitThreshold,
      ...transport,
    });
  } catch (err) {
    if (err instanceof WorkdayRateLimitError) throw err;
    return null;
  } finally {
    await browserSession?.close();
  }
}

/**
 * Convenience: fetch the job detail and return the description body as
 * bullet-preserving plain text. Returns '' on any failure.
 *
 * Pipeline:
 *   GET {apiBase}{externalPath} → jobPostingInfo.jobDescription (HTML)
 *   → stripHtml (caller-supplied) → newline-preserving compaction
 *
 * The caller passes `stripHtml` (typically from `crawler-template.mjs`) so this
 * client module has no dependency on the project's stripper.
 *
 * No default length cap: the body is the vacancy, and a cut one is an
 * incomplete one. The former 4000-character default chopped the tail
 * (profile, benefits, application notes) of every long Workday posting — the
 * parser-quality audit reads that as a published description shorter than its
 * source (issue 5253). A caller that really needs a bound passes `maxChars`.
 *
 * @param {string} apiBase
 * @param {string} externalPath
 * @param {(html: string) => string} stripHtml HTML→text stripper.
 * @param {Object} [options]
 * @param {number} [options.timeoutMs]
 * @param {string} [options.userAgent]
 * @param {number} [options.maxChars] Optional hard cap on returned text (no cap by default).
 * @returns {Promise<string>} Plain-text description, or '' on failure.
 */
export async function fetchWorkdayJobDescriptionText(
  apiBase,
  externalPath,
  stripHtml,
  options = {},
) {
  if (typeof stripHtml !== 'function') {
    throw new TypeError('fetchWorkdayJobDescriptionText: stripHtml function is required');
  }
  return (await fetchWorkdayJobDetailParts(apiBase, externalPath, stripHtml, options)).text;
}

/**
 * One detail request, both halves a dedicated parser needs: the body as
 * plain text (exactly what `fetchWorkdayJobDescriptionText` returns) and the
 * `jobPostingInfo` itself — the structured primary location, country and
 * `timeType`, none of which the CXS listing row carries (a listing-row
 * `timeType` is always empty, so every part-time req was typed from its title
 * alone).
 *
 * @param {string} apiBase
 * @param {string} externalPath
 * @param {(html: string) => string} stripHtml
 * @param {Object} [options] same as `fetchWorkdayJobDescriptionText`
 * @returns {Promise<{ text: string, info: Record<string, any> }>} `info` is
 *   `{}` when the detail could not be read.
 */
export async function fetchWorkdayJobDetailParts(apiBase, externalPath, stripHtml, options = {}) {
  if (typeof stripHtml !== 'function') {
    throw new TypeError('fetchWorkdayJobDetailParts: stripHtml function is required');
  }
  const { maxChars = Infinity, ...fetchOptions } = options;

  const detail = await fetchWorkdayJobDetail(apiBase, externalPath, fetchOptions);
  const info = detail?.jobPostingInfo && typeof detail.jobPostingInfo === 'object' ? detail.jobPostingInfo : {};
  const html = String(info.jobDescription || '').trim();
  if (!html) return { text: '', info };

  const text = stripHtml(html);
  const normalized = normalizeDescriptionBullets(String(text || '')
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim());
  return { text: Number.isFinite(maxChars) ? normalized.slice(0, maxChars) : normalized, info };
}

const workdaySidebarCache = new Map();

/**
 * Fetch the career site's sidebar text blocks (`GET {apiBase}/sidebar`), e.g.
 * KSB's "About us" panel. Workday renders them next to every posting on the
 * site and folds them into each posting's JSON-LD `description`, so they are
 * part of what the source publishes for a vacancy — but the CXS job payload
 * (`jobPostingInfo.jobDescription`) never carries them.
 *
 * Returned as plain text, one "Title\n\nbody" block per TEXT/IMAGE sidebar
 * entry with a non-empty body (video captions are skipped); '' on any failure
 * (the posting body alone is still valid).
 * Cached per `apiBase` for the process lifetime: the sidebar is site-level,
 * one request per run is enough.
 *
 * @param {string} apiBase Output of `buildWorkdayApiBase`.
 * @param {(html: string) => string} stripHtml HTML→text stripper.
 * @param {Object} [options] Same fetch options as `fetchWorkdayJobDetail`.
 * @returns {Promise<string>}
 */
export function fetchWorkdaySidebarText(apiBase, stripHtml, options = {}) {
  if (!apiBase || typeof stripHtml !== 'function') return Promise.resolve('');
  const key = String(apiBase).replace(/\/+$/, '');
  if (!workdaySidebarCache.has(key)) {
    const pending = fetchWorkdayJobDetail(key, '/sidebar', options)
      .then((entries) => formatWorkdaySidebarText(entries, stripHtml))
      .catch((err) => {
        if (err instanceof WorkdayRateLimitError) {
          if (workdaySidebarCache.get(key) === pending) workdaySidebarCache.delete(key);
          throw err;
        }
        return '';
      });
    workdaySidebarCache.set(key, pending);
  }
  return workdaySidebarCache.get(key);
}

/**
 * Pure formatter for the `/sidebar` payload (exported for tests).
 *
 * @param {unknown} entries
 * @param {(html: string) => string} stripHtml
 * @returns {string}
 */
export function formatWorkdaySidebarText(entries, stripHtml) {
  if (!Array.isArray(entries)) return '';
  const blocks = [];
  for (const entry of entries) {
    // A VIDEO entry's text is the caption of a player we cannot carry
    // ("Willkommen auf der Karriereseite …"), not employer content.
    if (String(entry?.type || '').toUpperCase() === 'VIDEO') continue;
    const body = String(stripHtml(String(entry?.text || '')) || '')
      .replace(/[ \t]+/g, ' ')
      .replace(/[ \t]*\n[ \t]*/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!body) continue;
    const title = normalizeSpace(entry?.title || '');
    blocks.push(title ? `${title}\n\n${body}` : body);
  }
  return blocks.join('\n\n');
}

/* ── Date parsing ──────────────────────────────────────────────────────── */

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function normalizeWorkdayLocationField(value) {
  if (typeof value === 'string' || typeof value === 'number') {
    return normalizeSpace(value);
  }
  if (!value || typeof value !== 'object') return '';
  return normalizeSpace(value.descriptor || value.name || '');
}

/**
 * Convert the string/object shapes used by Workday location fields to text.
 * Detail payloads commonly put the country in a nested object and use
 * `descriptor` for the human-readable location; String(object) loses both.
 * The flattened contract is explicit: descriptor, location, city, cityName,
 * region, country descriptor/name, country.alpha2Code, and country.code.
 */
export function normalizeWorkdayLocationCandidate(candidate) {
  if (typeof candidate === 'string' || typeof candidate === 'number') {
    return normalizeSpace(candidate);
  }
  if (!candidate || typeof candidate !== 'object') return '';

  const parts = [
    candidate.descriptor,
    candidate.location,
    candidate.city,
    candidate.cityName,
    candidate.region,
    candidate.country,
    candidate.country?.descriptor,
    candidate.country?.name,
    candidate.country?.alpha2Code,
    candidate.country?.code,
  ].map(normalizeWorkdayLocationField).filter(Boolean);

  return [...new Set(parts)].join(', ');
}

/**
 * Whether a Workday location candidate names Switzerland.
 *
 * Shared because the alternative is a literal-substring test per tenant, and a
 * substring test is fail-CLOSED on the representations Workday actually sends:
 * `CH`, `CHE`, `756`, a `country.alpha2Code` of `CH` that
 * `normalizeWorkdayLocationCandidate` above folds into the flattened string,
 * and the localised country names. `huntsman-job-parser.mjs` shipped exactly
 * that bug for one commit — it accepted a primary only if the normalised text
 * contained the English word `switzerland`, which drops legitimate Swiss reqs.
 *
 * The hyphenated branch is narrow on purpose: `CH-ZH` and `CHE-8002` are the
 * observed country+canton / country+postcode shapes, while an arbitrary
 * internal code such as `CH-WID` is NOT a country signal.
 */
export function isSwissWorkdayLocationCandidate(locationText) {
  const text = String(locationText || '');
  const tokens = text.split(/[\s,;|/-]+/);
  const hasStandaloneSwissCountryCode = tokens.some((token) =>
    /^(?:ch|che|756)$/i.test(token)
    && new RegExp(`(?:^|[\\s,;|/])${token}(?=$|[\\s,;|/])`, 'i').test(text),
  );
  const hasHyphenatedSwissCountryCode = /\b(?:ch-[a-z]{2}|che-\d{4})\b/i.test(text);
  return /\b(?:switzerland|schweiz|suisse|svizzera)\b/i.test(text)
    || hasStandaloneSwissCountryCode
    || hasHyphenatedSwissCountryCode
    || isSwissLocationText(text);
}

/**
 * The state of a req's OWN primary location: is the field there at all, and
 * what does it say.
 *
 * `present` and `text` are separate answers because a resolver that returns
 * `''` conflates «the field is absent» with «the field is there and I did not
 * recognise it», and every caller that then writes
 * `resolved || listing.locationRaw` turns the second case into the first. That
 * is fail-OPEN: a Swiss listing row can publish an unknown — or foreign —
 * primary under a Swiss city and canton. It is the same semantic error as a
 * canton resolver that never fails, one layer up: here the resolver fails
 * correctly and the CALLER misreads the empty answer.
 *
 * A listing fallback is legitimate only when `present` is false.
 */
export function workdayPrimaryLocationState(info = {}) {
  const raw = info?.location;
  const hasField = raw !== undefined && raw !== null && raw !== '';
  const text = normalizeWorkdayLocationCandidate(raw);
  return {
    // A primary that is present but unreadable still counts as PRESENT: that is
    // precisely the case the listing fallback must not paper over.
    present: Boolean(hasField),
    text,
    isSwiss: Boolean(text) && isSwissWorkdayLocationCandidate(text),
  };
}

/**
 * Return all location candidates from a Workday detail plus its listing.
 * Keep the source order: primary detail, additional detail locations,
 * requisition location, then listing summary.
 */
export function getWorkdayLocationCandidates(info = {}, listingLocation = '') {
  // Keep the source order explicit: primary detail, extra detail locations,
  // requisition location, then the listing summary. Every object in this
  // list is flattened by normalizeWorkdayLocationCandidate above, including
  // country.alpha2Code and country.code when Workday supplies them.
  const rawCandidates = [
    info?.location,
    ...(Array.isArray(info?.additionalLocations) ? info.additionalLocations : []),
    info?.jobRequisitionLocation,
    listingLocation,
  ];
  return rawCandidates.map(normalizeWorkdayLocationCandidate).filter(Boolean);
}

/** Only explicit source dates are precise enough to persist as publication dates.
 * Relative listing labels (including today and 30+ days) carry no source timezone
 * or exact instant, so they remain unknown until the detail supplies a date.
 */
export function parseWorkdayPostedDate(postedOnRaw, now = new Date()) {
  return sourcePostingDateFields(normalizeSpace(postedOnRaw), now).postedDate || null;
}

/** CXS detail startDate is the publication date exposed as datePosted by Workday's
 * public JobPosting JSON-LD; it is distinct from an arbitrary top-level startDate.
 * Prefer detail evidence over lossy relative listing labels.
 */
export function workdayPostingDateFields(posting, now = new Date()) {
  const info = posting?.jobPostingInfo || {};
  for (const value of [info.datePosted, info.startDate, posting?.datePosted, info.postedOn, posting?.postedOn]) {
    const fields = sourcePostingDateFields(value, now);
    if (fields.postingDateSource === 'reported') return fields;
  }
  return sourcePostingDateFields('', now);
}

/* ── Job identity normalization ────────────────────────────────────────── */

/**
 * @typedef {object} WorkdayJobIdentity
 * @property {string} jobReqId Workday `jobReqId` or first bullet field
 * @property {string} slug URL-safe lowercase slug derived from the title
 * @property {string} title Cleaned job title
 * @property {string} location First location segment (e.g. "Visp" from "Visp - VS, Switzerland")
 * @property {string} company Resolved company display name (from options.company)
 * @property {string|null} postedAt Explicit ISO source publication date or null
 * @property {string} postingDateSource reported or unknown
 * @property {string} datePosted Validated publication date or empty
 * @property {string} postedDate Validated publication date or empty
 * @property {string} applyUrl Public-facing URL (Workday `en/{site}{externalPath}` format)
 * @property {string} externalPath Raw Workday externalPath (use to fetch detail)
 */

function slugifyTitle(text = '', suffix = '') {
  let s = String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (suffix) s = `${s}-${suffix}`.replace(/--+/g, '-');
  return truncateSlugAtWordBoundary(s, 200);
}

const normalizeLocationMarker = (value) => String(value || '')
  .toLowerCase()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

function isAdministrativeLocationCode(value) {
  const token = String(value || '').trim();
  if (!token) return false;
  const upper = token.toUpperCase();
  return /^[A-Z]{2,3}$/.test(upper)
    && (ISO_ALPHA2_COUNTRY_CODES.has(upper)
      || ISO_ALPHA3_COUNTRY_CODES.has(upper)
      || KNOWN_CANTON_CODES.has(upper));
}

function isAdministrativeLocationMarker(value) {
  if (isAdministrativeLocationCode(value)) return true;
  const token = String(value || '').trim();
  if (!token) return false;
  const folded = normalizeLocationMarker(token);
  return SWISS_COUNTRY_LABELS.has(folded) || FOREIGN_COUNTRY_NAME_LABELS.has(folded);
}

function stripTrailingAdministrativeMarker(value) {
  const commaHead = String(value || '').split(/\s*,\s*/)[0].trim();
  const suffix = commaHead.match(/^(.+?)\s*[-–—]\s*([^,]+)$/);
  const suffixToken = suffix?.[2]?.trim() || '';
  const cityPrefix = suffix?.[1]?.trim() || '';
  // An all-uppercase suffix can be part of an all-uppercase hyphenated city
  // (`ST-MAURICE`). Country names in Workday are title-cased; codes remain
  // unambiguous and are still stripped by the branch below.
  const suffixIsUppercaseCityToken = /^[A-Z][A-Z\s]*$/.test(suffixToken)
    && !isAdministrativeLocationCode(suffixToken);
  const saintCity = /^(?:st\.?|saint)$/i.test(cityPrefix);
  if (suffix && !saintCity && !suffixIsUppercaseCityToken && isAdministrativeLocationMarker(suffixToken)) {
    return suffix[1].trim();
  }
  return String(value || '').trim();
}

export function firstLocationSegment(locText = '') {
  const cleaned = String(locText || '').trim();
  if (/\d+\s+location/i.test(cleaned)) return '';

  // Workday emits both spaced (`CH - Visp`) and compact (`CH-Visp`) country
  // prefixes. Country-name prefixes occur in the same compact form
  // (`Switzerland-Visp`), so accept any recognized administrative marker while
  // keeping compact markers that are also city components (`ST-MAURICE` and
  // `Luxembourg-Ville`) intact.
  const administrativePrefixMatch = cleaned.match(/^(.+?)(\s*[-–—]\s*)(.+)$/);
  const administrativePrefix = administrativePrefixMatch?.[1]?.trim() || '';
  const administrativeSeparator = administrativePrefixMatch?.[2] || '';
  const prefixIsExplicitlySpaced = /^\s+[-–—]\s+$/.test(administrativeSeparator);
  const compactPrefixIsUnambiguous = isAdministrativeLocationMarker(administrativePrefix)
    && (!AMBIGUOUS_COMPACT_LOCATION_MARKERS.has(normalizeLocationMarker(administrativePrefix))
      || prefixIsExplicitlySpaced);
  const prefixMatch = administrativePrefixMatch && compactPrefixIsUnambiguous
    ? [administrativePrefixMatch[0], administrativePrefix, administrativePrefixMatch[3]]
    : cleaned.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  const countryPrefix = prefixMatch && isAdministrativeLocationMarker(prefixMatch[1])
    ? prefixMatch
    : null;
  const locationText = countryPrefix?.[2]?.trim() || cleaned;

  // Split only on a spaced dash: an unspaced dash belongs to a hyphenated city
  // such as "Plan-les-Ouates" or "St-Maurice". A trailing canton/country
  // marker without spaces (`Sion-VS`, `Visp-Switzerland`) is stripped below.
  const parts = locationText.split(/\s+[-–—]\s+/).map((part) => part.trim()).filter(Boolean);
  // Bare country/canton codes are not cities; country *names* are kept for
  // the existing region-only fallback (`Switzerland` remains honest data).
  const first = parts.find((part) => !isAdministrativeLocationCode(part));
  if (!first) return '';
  return stripTrailingAdministrativeMarker(first);
}

/**
 * @typedef {object} WorkdayIdentityOptions
 * @property {string} [apiBase] If provided, used to derive a public apply URL
 *   in the form `{tenantOrigin}/en/{site}{externalPath}`.
 * @property {string} [publicBase] Override for the public URL base (e.g.
 *   `https://lonza.wd3.myworkdayjobs.com/en/Lonza_Careers`). Wins over `apiBase`.
 * @property {string} [company] Display name to attach to the identity.
 * @property {string} [slugSuffix] Extra suffix appended to the slug (e.g. `lonza-ch`).
 */

/**
 * Normalize a raw Workday `jobPosting` (from listing or detail) into a flat
 * identity object. Tolerant of the small shape differences between tenants —
 * any missing field becomes `''` or `null`.
 *
 * @param {WorkdayJobPosting} posting
 * @param {WorkdayIdentityOptions} [options]
 * @returns {WorkdayJobIdentity}
 */
export function extractWorkdayJobIdentity(posting, options = {}) {
  const safe = posting || {};
  const { apiBase, publicBase, company = '', slugSuffix = '' } = options;

  const title = normalizeSpace(safe.title || safe?.jobPostingInfo?.title || '');
  const externalPath = safe.externalPath || safe?.jobPostingInfo?.externalPath || '';
  const locationRaw =
    safe.locationsText ||
    safe?.jobPostingInfo?.location ||
    safe.location ||
    '';
  const location = firstLocationSegment(locationRaw);

  const jobReqId =
    safe?.jobPostingInfo?.jobReqId ||
    safe.jobReqId ||
    (Array.isArray(safe.bulletFields) ? safe.bulletFields[0] : '') ||
    '';

  const publication = workdayPostingDateFields(safe);
  const postedAt = publication.postedDate || null;

  // Build the public apply URL.
  // CXS API base: https://{host}/wday/cxs/{tenant}/{site}
  // Public form:  https://{host}/en/{site}{externalPath}
  let applyUrl = '';
  if (publicBase && externalPath) {
    applyUrl = `${publicBase.replace(/\/+$/, '')}${externalPath}`;
  } else if (apiBase && externalPath) {
    try {
      const u = new URL(apiBase);
      const cxsParts = u.pathname.split('/').filter(Boolean); // ['wday','cxs','{tenant}','{site}']
      const site = cxsParts[3] || '';
      if (site) applyUrl = `${u.origin}/en/${site}${externalPath}`;
    } catch {
      /* ignore — applyUrl stays empty */
    }
  }

  return {
    jobReqId,
    slug: slugifyTitle(title, slugSuffix),
    title,
    location,
    company,
    postedAt,
    ...publication,
    applyUrl,
    externalPath,
  };
}
