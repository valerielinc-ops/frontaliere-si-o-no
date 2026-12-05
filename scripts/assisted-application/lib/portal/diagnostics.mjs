/** Bounded browser diagnostics, stored only inside the order's encrypted evidence. */
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { DIAGNOSTIC_BODY_LIMIT, DIAGNOSTIC_BODY_READ_LIMIT, diagnosticLocation, diagnosticText, hasBoundedBodyLength, responseErrors, settleDiagnostics } from './diagnostic-values.mjs';
import { isRateLimitStatus, parseRetryAfterMs } from '../../../../functions/src/lib/retryAfter.js';
import { FETCH_DIAGNOSTIC_BINDING, FETCH_DIAGNOSTIC_CONTROL } from './diagnostic-fetch.mjs';
export { diagnosticLocation, diagnosticText, responseErrors } from './diagnostic-values.mjs';

let browserScript;
function fetchDiagnosticScript() {
  // Bundle the same byte-limited stream reader and redaction code used in Node.
  browserScript ||= build({
    stdin: { contents: "import { installFetchDiagnostics } from './diagnostic-fetch.mjs'; installFetchDiagnostics(window);", resolveDir: fileURLToPath(new URL('.', import.meta.url)) },
    bundle: true, write: false, platform: 'browser', format: 'iife', target: 'es2022',
  }).then((result) => result.outputFiles[0].text);
  return browserScript;
}

/** Start the trusted esbuild service before the replay runner's Node fence. */
export async function warmPortalDiagnostics() {
  await fetchDiagnosticScript();
}

const LIMIT = 40;

/**
 * A human challenge served to the browser: hCaptcha's `getcaptcha`, reCAPTCHA's
 * image `payload`. Lever, TSMG 2026-10-01: SUBMIT APPLICATION opened an hCaptcha
 * challenge that nobody passed and that was gone by the end of the wait.
 */
export function isChallengeRequest(url) {
  const location = diagnosticLocation(url);
  if (!location) return false;
  return (/(^|\.)hcaptcha\.com$/.test(location.host) && /^\/getcaptcha(\/|$)/.test(location.path))
    || (/(^|\.)(google\.com|recaptcha\.net)$/.test(location.host) && /^\/recaptcha\/(api2|enterprise)\/payload(\/|$)/.test(location.path));
}

const UPLOAD_RATE_LIMITED_STOPS = new Set(['upload_failed', 'cv_upload_failed']);
const XHR_RATE_LIMITED_STOPS = new Set([
  'upload_failed', 'cv_upload_failed', 'portal_validation', 'refused', 'portal_needs_candidate',
  'next_disabled', 'registration_incomplete', 'sign_in_incomplete', 'posting_mismatch',
  'application_stage_unknown', 'posting_unbound', 'portal_reader_failed',
  'portal_control_click_unresolved', 'cookie_preferences_unresolved', 'unclear_fields',
]);

function normalizeHostName(value) {
  return String(value || '').trim().toLowerCase().replace(/:\d+$/u, '');
}

function sameSiteHost(hostA, hostB) {
  const a = normalizeHostName(hostA);
  const b = normalizeHostName(hostB);
  if (!a || !b) return false;
  if (a === b) return true;
  const partsA = a.split('.').filter(Boolean);
  const partsB = b.split('.').filter(Boolean);
  if (partsA.length < 2 || partsB.length < 2) return false;
  const sld = partsA.at(-2) || '';
  if (sld.length <= 2 || /^(?:com?|org|net|gov|edu)$/iu.test(sld)) return false;
  return `${partsA.at(-2)}.${partsA.at(-1)}` === `${partsB.at(-2)}.${partsB.at(-1)}`;
}

/** Find a same-attempt XHR or upload HTTP rate-limit response explaining a pre-click stop. */
export function portalXhrRateLimit(reason, {
  diagnostics,
  attempt,
  finalClickAttempt = null,
  finalClickAttempted = false,
  portalUrl = '',
} = {}) {
  const clickWasAttempted = Number.isSafeInteger(finalClickAttempt)
    && Number.isSafeInteger(attempt)
    && finalClickAttempt === attempt;
  if (clickWasAttempted || finalClickAttempted || !XHR_RATE_LIMITED_STOPS.has(reason)) return null;
  let portalHost = '';
  try { portalHost = portalUrl ? new URL(String(portalUrl)).hostname : ''; } catch { portalHost = ''; }
  const uploadStop = UPLOAD_RATE_LIMITED_STOPS.has(reason);
  const responses = Array.isArray(diagnostics?.responses) ? diagnostics.responses : [];
  return responses.find((entry) => {
    if (entry?.attempt !== attempt) return false;
    const host = normalizeHostName(entry?.host);
    if (!host || /^api\.nopecha\.com$/iu.test(host)) return false;
    const status = Number(entry?.status);
    const rateLimited = entry?.rateLimited === true || status === 429 || isRateLimitStatus(status, entry?.retryAfter);
    if (!rateLimited) return false;
    if (uploadStop && /^(?:POST|PUT|PATCH)$/iu.test(String(entry?.method || ''))) return true;
    return portalHost ? sameSiteHost(host, portalHost) : false;
  }) || null;
}

/** A provider outage or portal XHR rate limit before the final click is technical, not a broken form. */
export function portalHandoffReason(reason, {
  diagnostics,
  attempt,
  finalClickAttempt = null,
  finalClickAttempted = false,
  portalUrl = '',
} = {}) {
  // The click fence belongs to this portal attempt. A validation response can
  // start a fresh attempt in the same runner invocation; carrying a boolean
  // from the previous click would hide a new pre-click provider outage.
  const clickWasAttempted = Number.isSafeInteger(finalClickAttempt)
    && Number.isSafeInteger(attempt)
    && finalClickAttempt === attempt;
  if (clickWasAttempted || finalClickAttempted) return reason;
  if (['captcha', 'portal_needs_candidate'].includes(reason)) {
    const unavailable = (Array.isArray(diagnostics?.responses) ? diagnostics.responses : []).some(entry => {
      if (entry?.attempt !== attempt) return false;
      const host = String(entry?.host || '').toLowerCase();
      const path = String(entry?.path || '');
      const status = Number(entry?.status);
      if (!/^api\.nopecha\.com(?::443)?$/.test(host)) return false;
      // The free provider can reject a shared runner IP before a solve starts.
      // This is not a candidate question, even without a later 5xx response.
      if (path === '/v1/status' && status === 403 && Array.isArray(entry.errors)
        && entry.errors.some(error => /^banned\s+ip$/i.test(String(error?.message || '').trim()))) return true;
      return /^\/v1\/(?:recognition|token)\/(?:turnstile|recaptcha|hcaptcha)(?:\/|$)/.test(path)
        && (status === 429 || (status >= 500 && status < 600));
    });
    if (unavailable) return 'captcha_provider_unavailable';
  }
  return portalXhrRateLimit(reason, { diagnostics, attempt, finalClickAttempt, finalClickAttempted, portalUrl })
    ? 'portal_rate_limited'
    : reason;
}

/** Read validity without checkValidity/reportValidity, which would change the page. */
export async function validationDiagnostics(page) {
  const frames = typeof page.frames === 'function' ? page.frames() : [page];
  const results = [];
  for (const frame of frames.slice(0, 8)) {
    const data = await frame.evaluate(() => {
      const rendered = (node) => getComputedStyle(node).display !== 'none' && getComputedStyle(node).visibility !== 'hidden';
      const messages = [...document.querySelectorAll('[role="alert"], [role="status"], [aria-live], .error, .invalid-feedback, [class*="error-message" i], [class*="errorMessage"]')]
        .filter((node) => rendered(node) && !node.closest('#__next-route-announcer__, next-route-announcer, #gatsby-announcer'))
        .map((node) => (node.innerText || node.textContent || '').trim().slice(0, 800)).filter(Boolean).slice(0, 20);
      const invalid = [...document.querySelectorAll('input, select, textarea, [aria-invalid="true"]')]
        .filter((node) => node.getAttribute('aria-invalid') === 'true' || (node.willValidate && !node.validity.valid))
        .slice(0, 20).map((node) => ({
          label: node.getAttribute('aria-label') || node.labels?.[0]?.textContent || node.name || '',
          type: node.type || node.getAttribute('role') || node.tagName.toLowerCase(),
          message: node.validationMessage || '',
          required: Boolean(node.required) || String(node.getAttribute('aria-required') || '').trim().toLowerCase() === 'true',
          filled: Boolean(String(node.value || '').trim()),
        }));
      return { messages: [...new Set(messages)], invalid };
    }).catch(() => null);
    if (data) results.push({
      location: diagnosticLocation(frame.url()),
      messages: data.messages.map(diagnosticText),
      invalid: data.invalid.map((field) => ({ ...field, label: diagnosticText(field.label), message: diagnosticText(field.message) })),
    });
  }
  return results;
}

export function startPortalDiagnostics(context, httpFailures = []) {
  const data = { console: [], pageErrors: [], requests: [], responses: [], requestFailures: [], validation: [] };
  const listeners = [];
  const pending = new Set();
  let phase = 'navigation';
  let attempt = 0;
  let stopped = false;
  // Outside the capped lists: a challenge's own image fetches can fill them.
  // Armed by finalClick() at each attempt's own click, never earlier (review of #10810).
  let clickArmed = false;
  let challengeAfterClick = false;
  let bodyReads = 0;
  let fetchInstalled = false;
  const push = (list, entry) => { if (!stopped && list.length < LIMIT) list.push({ phase, ...entry }); };
  const controlFetch = async (method, value) => {
    if (!fetchInstalled) return;
    const frames = context.pages().flatMap((page) => page.frames());
    await settleDiagnostics(frames.map((frame) => frame.evaluate(({ key, method, value }) => window[key]?.[method](value), { key: FETCH_DIAGNOSTIC_CONTROL, method, value })));
  };
  const listen = (target, event, handler) => { target.on(event, handler); listeners.push(() => target.off(event, handler)); };
  const tracked = (request) => ['xhr', 'fetch'].includes(request.resourceType()) || /^(POST|PUT|PATCH)$/.test(request.method());
  const metadata = (request) => ({
    ...diagnosticLocation(request.url()),
    method: request.method(),
    resourceType: request.resourceType(),
  });
  const pages = new WeakSet();
  const requestAttempts = new WeakMap();
  const attach = (page) => {
    if (pages.has(page)) return;
    pages.add(page);
    listen(page, 'console', (message) => {
      if (['error', 'warning'].includes(message.type())) push(data.console, { type: message.type(), text: diagnosticText(message.text()), location: diagnosticLocation(message.location().url) });
    });
    listen(page, 'pageerror', (error) => push(data.pageErrors, { name: diagnosticText(error.name), message: diagnosticText(error.message), stack: diagnosticText(error.stack) }));
  };
  listen(context, 'page', attach);
  for (const page of context.pages()) attach(page);
  listen(context, 'request', (request) => {
    if (clickArmed && !stopped && isChallengeRequest(request.url())) challengeAfterClick = true;
    if (tracked(request)) {
      requestAttempts.set(request, attempt);
      push(data.requests, { ...metadata(request), attempt });
    }
  });
  // The site limiting the rate of its main document (HTTP 429, or 503 with Retry-After): kept until a later
  // main document loads, so the runner can tell «the page never loaded because of a limit» from any other stop.
  listen(context, 'response', (response) => {
    if (stopped) return;
    try {
      const request = response.request();
      if (request.resourceType() !== 'document' || (typeof request.isNavigationRequest === 'function' && !request.isNavigationRequest())) return;
      const parent = typeof request.frame === 'function' ? request.frame()?.parentFrame?.() : null;
      if (parent) return;
      const status = response.status();
      const retryAfter = response.headers?.()?.['retry-after'];
      const retryAfterMs = parseRetryAfterMs(retryAfter);
      // Every main-document response replaces the last one: the marker stands only while the page in front of
      // the runner is the one that was rate limited (a later 404 or 5xx is another matter).
      delete data.rateLimit;
      if (isRateLimitStatus(status, String(retryAfter ?? ''))) {
        data.rateLimit = { ...diagnosticLocation(response.url()), status, ...(retryAfterMs ? { retryAfterMs } : {}), at: Date.now() };
      }
    } catch { /* diagnostics never break the run */ }
  });
  listen(context, 'requestfailed', (request) => push(data.requestFailures, { ...metadata(request), error: diagnosticText(request.failure()?.errorText) }));
  listen(context, 'response', (response) => {
    const request = response.request();
    if (!tracked(request) || data.responses.length >= LIMIT || stopped) return;
    const status = response.status();
    const retryAfter = response.headers?.()?.['retry-after'];
    const rateLimited = isRateLimitStatus(status, String(retryAfter ?? ''));
    const retryAfterMs = rateLimited ? parseRetryAfterMs(retryAfter) : 0;
    const entry = {
      phase, ...metadata(request), status, attempt: requestAttempts.get(request),
      ...(rateLimited ? { rateLimited: true } : {}),
      ...(retryAfterMs ? { retryAfterMs } : {}),
    };
    data.responses.push(entry);
    if (phase === 'submit' && response.status() >= 400 && /^(POST|PUT|PATCH)$/.test(request.method()) && httpFailures.length < 10) {
      httpFailures.push({ ...diagnosticLocation(response.url()), method: request.method(), status: response.status() });
    }
    if (bodyReads >= DIAGNOSTIC_BODY_READ_LIMIT) return;
    bodyReads += 1;
    const task = (async () => {
      const type = await response.headerValue('content-type');
      if (!/json/i.test(type || '')) return;
      const rawSize = await response.headerValue('content-length');
      // Playwright exposes a buffered body, not a bounded stream. Unknown or
      // chunked sizes stay metadata-only instead of buffering an arbitrary payload.
      if (!hasBoundedBodyLength(rawSize)) {
        if (!stopped) entry.bodySkipped = 'size_not_bounded';
        return;
      }
      const bytes = await response.body();
      if (stopped || bytes.length > DIAGNOSTIC_BODY_LIMIT) return;
      const errors = responseErrors(JSON.parse(bytes.toString('utf8')), response.status() >= 400);
      if (errors.length) entry.errors = errors;
    })().catch(() => {});
    pending.add(task);
    task.finally(() => pending.delete(task));
  });
  return {
    data,
    async beginAttempt() {
      attempt += 1;
      await controlFetch('setAttempt', attempt);
      return attempt;
    },
    currentAttempt: () => attempt,
    /** Right before the final click of this attempt: only what follows it counts. */
    finalClick() {
      clickArmed = true;
      challengeAfterClick = false;
    },
    /** The portal served a human challenge after this attempt's final click. */
    challengeAfterClick: () => challengeAfterClick,
    async installFetchObserver() {
      await context.exposeBinding(FETCH_DIAGNOSTIC_BINDING, (_source, entry) => {
        if (stopped || !entry || !Array.isArray(entry.errors)) return;
        const location = diagnosticLocation(`https://${String(entry.location?.host || '').slice(0, 253)}${String(entry.location?.path || '').slice(0, 300)}`);
        if (!location) return;
        const errors = responseErrors({ errors: entry.errors });
        if (!errors.length) return;
        push(data.responses, {
          ...location, method: /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(entry.method) ? entry.method : 'OTHER',
          resourceType: 'fetch', source: 'browser_stream',
          status: Number.isInteger(entry.status) && entry.status >= 100 && entry.status <= 599 ? entry.status : 0,
          attempt: Number.isInteger(entry.attempt) && entry.attempt >= 0 ? entry.attempt : null,
          errors,
        });
      });
      await context.addInitScript({ content: await fetchDiagnosticScript() });
      fetchInstalled = true;
    },
    /**
     * A click whose answer decides the run before the final one (a registration, a sign-in): the lists make
     * room for it, as they do for the final click, and what follows carries its own phase. A page
     * application loads forty requests by itself: on a real order of 2026-10-07 (Workday) the lists were
     * full before the registration was sent, and the evidence could not say whether it had left.
     */
    beforeClick(name) {
      phase = name;
      bodyReads = 0;
      for (const list of [data.console, data.pageErrors, data.requests, data.responses, data.requestFailures]) {
        if (list.length > 10) list.splice(0, list.length - 10);
      }
    },
    /** The decisive click was answered: what follows is the way to the next page again. */
    afterClick() {
      phase = 'navigation';
    },
    async beforeSubmit(page) {
      phase = 'submit';
      // Reserve the bounded network/error budget for the decisive click.
      bodyReads = 0;
      await controlFetch('reset');
      for (const list of [data.console, data.pageErrors, data.requests, data.responses, data.requestFailures]) {
        if (list.length > 10) list.splice(0, list.length - 10);
      }
      data.validation.push({ phase: 'before_submit', frames: await validationDiagnostics(page) });
    },
    async afterSubmit(page, outcome) {
      data.validation.push({ phase: 'after_submit', outcome, frames: await validationDiagnostics(page) });
    },
    async finish() {
      listeners.forEach((stop) => stop());
      await controlFetch('finish');
      await settleDiagnostics(pending);
      stopped = true;
    },
  };
}
