import { parseRetryAfterMs, RETRYABLE_STATUS } from './transient-fetch.mjs';

/**
 * Cross-run cooldowns for Workday tenants after retryable HTTP responses (#20279).
 *
 * Workday throttles at the TENANT level: alcon, bossard, ferring and huntsman
 * answer 429 to the very first request of a run, from a GitHub runner and from
 * the Google Cloud relay egress alike. Every scheduled run used to hit those
 * tenants again, which can only prolong the throttling and leaves a red
 * crawler-health entry for each run. The in-run circuit
 * (`createWorkdayRequestContext`) and the runner egress state (#20086) live and
 * die with one run; this module is the memory BETWEEN runs.
 *
 * Where the memory lives: in the crawler's own summary slice
 * (jobs-crawler-summaries/by-crawler/<key>.json under the data directory), in
 * `workdayRateLimit` for 429 and `workdayRetryableHttpCooldown` for other
 * retryable HTTP statuses. That file is already written by every crawler on
 * every run, the exit guard included, committed with the group, present in the
 * next run's checkout, and read by the crawler-health monitor. The health
 * state file is derived and the quarantine registry is group membership, so
 * neither can carry per-run, per-tenant observations.
 *
 * Contract, per tenant:
 *   - a run that CLOSES in 429 (the last outcome of the tenant in that process
 *     was a terminal 429, direct and via relay) records
 *     `{ tenant, firstRateLimitedAt, lastRateLimitedAt, consecutiveRuns,
 *        nextAttemptAfter }`;
 *   - the local fallback delay doubles with the series: 6 h, 12 h, 24 h, 48 h,
 *     96 h, then 7 days; an upstream `Retry-After` may extend a shorter step
 *     up to its separate 24 h cap;
 *   - until `nextAttemptAfter` the next runs do NOT contact the tenant at all:
 *     the client waits when the deadline fits its short retry budget. Otherwise
 *     it soft-exits before any request, preserving the slice and recording
 *     the same cooldown with outcome `rate-limited-cooldown`;
 *   - the first request that succeeds clears it: a summary without the field.
 *
 * Retryable non-429 response contract:
 *   - after the response retry budget and the browser fallback both fail on a
 *     retryable HTTP status, record the last status and a separate cooldown;
 *   - local waits grow 1 h, 2 h, 4 h, 8 h, then 24 h. A valid `Retry-After`
 *     may extend a shorter wait, capped at 24 h;
 *   - an active cooldown skips requests and preserves the previous live slice;
 *     the first successful response clears it.
 *
 * Fail-open by construction: a missing, unparseable or inconsistent record
 * means "no cooldown" (the tenant is contacted as before), and a record can
 * never block a tenant for more than 7 days after its last contact.
 */

const HOUR_MS = 60 * 60 * 1000;

/** Local fallback backoff per consecutive rate-limited run; the last step is the cap. */
export const WORKDAY_COOLDOWN_STEPS_MS = Object.freeze([
  6 * HOUR_MS,
  12 * HOUR_MS,
  24 * HOUR_MS,
  48 * HOUR_MS,
  96 * HOUR_MS,
  168 * HOUR_MS,
]);
export const WORKDAY_COOLDOWN_CAP_MS = WORKDAY_COOLDOWN_STEPS_MS[WORKDAY_COOLDOWN_STEPS_MS.length - 1];
/** Cross-run vendor hints retain the previous 24 h maximum, independently of local backoff. */
export const WORKDAY_RETRY_AFTER_CAP_MS = 24 * HOUR_MS;

/** Retryable non-429 responses may recover quickly; cap their deferral at one day. */
export const WORKDAY_RETRYABLE_HTTP_COOLDOWN_STEPS_MS = Object.freeze([
  1 * HOUR_MS,
  2 * HOUR_MS,
  4 * HOUR_MS,
  8 * HOUR_MS,
  24 * HOUR_MS,
]);
export const WORKDAY_RETRYABLE_HTTP_COOLDOWN_CAP_MS =
  WORKDAY_RETRYABLE_HTTP_COOLDOWN_STEPS_MS[WORKDAY_RETRYABLE_HTTP_COOLDOWN_STEPS_MS.length - 1];

/** HTTP responses eligible for this cooldown (429 retains its separate policy). */
export function isWorkdayRetryableHttpStatus(statusCode) {
  return Number.isInteger(statusCode)
    && statusCode !== 429
    && (RETRYABLE_STATUS.has(statusCode) || (statusCode >= 200 && statusCode < 300));
}

/** The run contacted the tenant and it closed in 429: a cooldown starts or grows. */
export const WORKDAY_RATE_LIMITED_OUTCOME = 'rate-limited';
/** The run did not contact the tenant because its cooldown had not expired. */
export const WORKDAY_COOLDOWN_OUTCOME = 'rate-limited-cooldown';
/** A run closed after exhausting retries on a retryable non-429 HTTP status. */
export const WORKDAY_RETRYABLE_HTTP_OUTCOME = 'retryable-http-response';
/** A later run skipped the tenant while that response cooldown was active. */
export const WORKDAY_RETRYABLE_HTTP_COOLDOWN_OUTCOME = 'retryable-http-cooldown';

const CLOCK_SKEW_MS = 5 * 60 * 1000;

const OUTCOMES = new Set([WORKDAY_RATE_LIMITED_OUTCOME, WORKDAY_COOLDOWN_OUTCOME]);
const RETRYABLE_HTTP_OUTCOMES = new Set([
  WORKDAY_RETRYABLE_HTTP_OUTCOME,
  WORKDAY_RETRYABLE_HTTP_COOLDOWN_OUTCOME,
]);

function parseIso(value) {
  if (typeof value !== 'string') return NaN;
  return Date.parse(value);
}

/**
 * Backoff for the Nth consecutive rate-limited run.
 *
 * @param {number} consecutiveRuns 1-based
 * @param {number|null} [retryAfterMs] vendor `Retry-After`, honoured when longer
 * @returns {number}
 */
export function workdayCooldownDelayMs(consecutiveRuns, retryAfterMs = null) {
  const index = Math.min(Math.max(1, Math.floor(Number(consecutiveRuns) || 1)), WORKDAY_COOLDOWN_STEPS_MS.length) - 1;
  const step = WORKDAY_COOLDOWN_STEPS_MS[index];
  const hint = Number.isFinite(retryAfterMs) && retryAfterMs > 0
    ? Math.min(WORKDAY_RETRY_AFTER_CAP_MS, retryAfterMs)
    : 0;
  return Math.min(WORKDAY_COOLDOWN_CAP_MS, Math.max(step, hint));
}

/** Backoff for the Nth consecutive retryable non-429 HTTP response run. */
export function workdayRetryableHttpCooldownDelayMs(consecutiveRuns, retryAfterMs = null) {
  const index = Math.min(
    Math.max(1, Math.floor(Number(consecutiveRuns) || 1)),
    WORKDAY_RETRYABLE_HTTP_COOLDOWN_STEPS_MS.length,
  ) - 1;
  const step = WORKDAY_RETRYABLE_HTTP_COOLDOWN_STEPS_MS[index];
  const hint = Number.isFinite(retryAfterMs) && retryAfterMs > 0
    ? Math.min(WORKDAY_RETRY_AFTER_CAP_MS, retryAfterMs)
    : 0;
  return Math.min(WORKDAY_RETRYABLE_HTTP_COOLDOWN_CAP_MS, Math.max(step, hint));
}

/**
 * Validate a record read from a summary. Returns a clean copy or `null`.
 *
 * A record whose `lastRateLimitedAt` lies in the future (beyond clock skew) is
 * rejected: it would anchor the 7-day cap far ahead and silence the tenant.
 *
 * @param {unknown} raw
 * @param {number} [nowMs]
 */
export function normalizeWorkdayCooldownRecord(raw, nowMs = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { tenant, firstRateLimitedAt, lastRateLimitedAt, consecutiveRuns, nextAttemptAfter, outcome } = raw;
  if (typeof tenant !== 'string' || tenant.trim() === '') return null;
  if (!Number.isSafeInteger(consecutiveRuns) || consecutiveRuns < 1) return null;
  if (![firstRateLimitedAt, lastRateLimitedAt, nextAttemptAfter].every((value) => Number.isFinite(parseIso(value)))) {
    return null;
  }
  if (parseIso(lastRateLimitedAt) > nowMs + CLOCK_SKEW_MS) return null;
  if (parseIso(firstRateLimitedAt) > parseIso(lastRateLimitedAt)) return null;
  if (!OUTCOMES.has(outcome)) return null;
  return {
    tenant,
    firstRateLimitedAt,
    lastRateLimitedAt,
    consecutiveRuns,
    nextAttemptAfter,
    outcome,
  };
}

/** Validate a persisted cooldown after a retryable non-429 HTTP response. */
export function normalizeWorkdayRetryableHttpCooldownRecord(raw, nowMs = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { tenant, firstFailedAt, lastFailedAt, consecutiveRuns, nextAttemptAfter, statusCode, outcome } = raw;
  if (typeof tenant !== 'string' || tenant.trim() === '') return null;
  if (!Number.isSafeInteger(consecutiveRuns) || consecutiveRuns < 1) return null;
  if (!isWorkdayRetryableHttpStatus(statusCode)) return null;
  if (![firstFailedAt, lastFailedAt, nextAttemptAfter].every((value) => Number.isFinite(parseIso(value)))) {
    return null;
  }
  if (parseIso(lastFailedAt) > nowMs + CLOCK_SKEW_MS) return null;
  if (parseIso(firstFailedAt) > parseIso(lastFailedAt)) return null;
  if (!RETRYABLE_HTTP_OUTCOMES.has(outcome)) return null;
  return { tenant, firstFailedAt, lastFailedAt, consecutiveRuns, nextAttemptAfter, statusCode, outcome };
}

/** Epoch ms until which the tenant must not be contacted (never beyond the cap). */
export function workdayCooldownDeadlineMs(record) {
  const next = parseIso(record.nextAttemptAfter);
  const last = parseIso(record.lastRateLimitedAt);
  return Math.min(next, last + WORKDAY_COOLDOWN_CAP_MS);
}

/** Epoch ms until which a retryable-response tenant must not be contacted. */
export function workdayRetryableHttpCooldownDeadlineMs(record) {
  const next = parseIso(record.nextAttemptAfter);
  const last = parseIso(record.lastFailedAt);
  return Math.min(next, last + WORKDAY_RETRYABLE_HTTP_COOLDOWN_CAP_MS);
}

/** Whether a (normalized) record still forbids contacting its tenant at `nowMs`. */
export function isWorkdayCooldownActive(record, nowMs) {
  return Boolean(record) && nowMs < workdayCooldownDeadlineMs(record);
}

export function isWorkdayRetryableHttpCooldownActive(record, nowMs) {
  return Boolean(record) && nowMs < workdayRetryableHttpCooldownDeadlineMs(record);
}

/**
 * The record after a run that contacted the tenant and closed in 429.
 *
 * @param {unknown} previous the record the run started with (any tenant)
 * @param {{ tenant: string, nowMs: number, retryAfterMs?: number|null }} event
 */
export function nextWorkdayCooldownRecord(previous, { tenant, nowMs, retryAfterMs = null }) {
  const prior = normalizeWorkdayCooldownRecord(previous, nowMs);
  const sameTenant = prior && prior.tenant === tenant ? prior : null;
  const consecutiveRuns = sameTenant ? sameTenant.consecutiveRuns + 1 : 1;
  const nowIso = new Date(nowMs).toISOString();
  return {
    tenant,
    firstRateLimitedAt: sameTenant ? sameTenant.firstRateLimitedAt : nowIso,
    lastRateLimitedAt: nowIso,
    consecutiveRuns,
    nextAttemptAfter: new Date(nowMs + workdayCooldownDelayMs(consecutiveRuns, retryAfterMs)).toISOString(),
    outcome: WORKDAY_RATE_LIMITED_OUTCOME,
  };
}

/** Record after a run closes in a retryable non-429 HTTP status. */
export function nextWorkdayRetryableHttpCooldownRecord(
  previous,
  { tenant, nowMs, statusCode, retryAfterMs = null },
) {
  const prior = normalizeWorkdayRetryableHttpCooldownRecord(previous, nowMs);
  const sameTenant = prior && prior.tenant === tenant ? prior : null;
  const consecutiveRuns = sameTenant ? sameTenant.consecutiveRuns + 1 : 1;
  const nowIso = new Date(nowMs).toISOString();
  return {
    tenant,
    firstFailedAt: sameTenant ? sameTenant.firstFailedAt : nowIso,
    lastFailedAt: nowIso,
    consecutiveRuns,
    statusCode,
    nextAttemptAfter: new Date(nowMs + workdayRetryableHttpCooldownDelayMs(consecutiveRuns, retryAfterMs)).toISOString(),
    outcome: WORKDAY_RETRYABLE_HTTP_OUTCOME,
  };
}

/* ── Process-level registry ──────────────────────────────────────────────
 * One crawler is one node process, so the registry is the run's memory of
 * what the tenant(s) answered. The summary writer reads it at the end. */

/** @type {Map<string, { previous: object|null, skipped: boolean, rateLimited: { retryAfterMs: number|null }|null, succeeded: boolean }>} */
const registry = new Map();
const retryableHttpRegistry = new Map();

function entryFor(tenant) {
  if (!registry.has(tenant)) {
    registry.set(tenant, { previous: null, skipped: false, rateLimited: null, succeeded: false });
  }
  return registry.get(tenant);
}

function retryableHttpEntryFor(tenant) {
  if (!retryableHttpRegistry.has(tenant)) {
    retryableHttpRegistry.set(tenant, {
      previous: null,
      skipped: false,
      response: null,
      succeeded: false,
    });
  }
  return retryableHttpRegistry.get(tenant);
}

/** Load the record of the previous run's summary (called when the crawler registers). */
export function hydrateWorkdayCooldown(raw, nowMs = Date.now()) {
  const record = normalizeWorkdayCooldownRecord(raw, nowMs);
  if (record) entryFor(record.tenant).previous = record;
  return record;
}

export function hydrateWorkdayRetryableHttpCooldown(raw, nowMs = Date.now()) {
  const record = normalizeWorkdayRetryableHttpCooldownRecord(raw, nowMs);
  if (record) retryableHttpEntryFor(record.tenant).previous = record;
  return record;
}

/** Read the active cooldown without recording a skip while the client can still wait. */
export function checkWorkdayCooldown(tenant, nowMs = Date.now()) {
  const record = registry.get(tenant)?.previous;
  return isWorkdayCooldownActive(record, nowMs) ? record : null;
}

export function checkWorkdayRetryableHttpCooldown(tenant, nowMs = Date.now()) {
  const record = retryableHttpRegistry.get(tenant)?.previous;
  return isWorkdayRetryableHttpCooldownActive(record, nowMs) ? record : null;
}

/** Record a deliberate soft exit before an upstream request. */
export function noteWorkdayCooldownSkipped(tenant) {
  entryFor(tenant).skipped = true;
}

export function noteWorkdayRetryableHttpCooldownSkipped(tenant) {
  retryableHttpEntryFor(tenant).skipped = true;
}

/** A request of this process ended in a terminal 429 (direct and relay both exhausted). */
export function noteWorkdayRateLimited(tenant, { retryAfterMs = null } = {}) {
  const entry = entryFor(tenant);
  entry.rateLimited = { retryAfterMs: Number.isFinite(retryAfterMs) ? retryAfterMs : null };
  entry.succeeded = false;
}

/** A retryable HTTP response closed this process after its retry budget. */
export function noteWorkdayRetryableHttpResponse(tenant, { statusCode, retryAfter = null } = {}) {
  if (!isWorkdayRetryableHttpStatus(statusCode)) return;
  const entry = retryableHttpEntryFor(tenant);
  entry.response = {
    statusCode,
    retryAfterMs: parseRetryAfterMs(retryAfter, { capMs: WORKDAY_RETRY_AFTER_CAP_MS }),
  };
  entry.succeeded = false;
}

/** A request of this process got a real answer: the tenant is serving this run. */
export function noteWorkdayRequestSucceeded(tenant) {
  const entry = entryFor(tenant);
  entry.rateLimited = null;
  entry.succeeded = true;
  const retryableHttpEntry = retryableHttpEntryFor(tenant);
  retryableHttpEntry.response = null;
  retryableHttpEntry.succeeded = true;
}

/**
 * The `workdayRateLimit` field for this run's summary, or `null` (absent).
 * Idempotent: it derives from the run's start record and its events, so a
 * second summary write in the same process yields the same value.
 */
export function workdayCooldownSummaryField(nowMs = Date.now()) {
  let chosen = null;
  for (const [tenant, entry] of registry) {
    let record = null;
    if (entry.succeeded) {
      record = null;
    } else if (entry.rateLimited) {
      record = nextWorkdayCooldownRecord(entry.previous, { tenant, nowMs, retryAfterMs: entry.rateLimited.retryAfterMs });
    } else if (entry.previous && entry.skipped) {
      record = { ...entry.previous, outcome: WORKDAY_COOLDOWN_OUTCOME };
    } else if (entry.previous && isWorkdayCooldownActive(entry.previous, nowMs)) {
      // Not contacted and not proven healthy (e.g. an early crash): keep the
      // memory rather than letting an unrelated failure reset the backoff.
      record = entry.previous;
    }
    if (record && (!chosen || parseIso(record.nextAttemptAfter) > parseIso(chosen.nextAttemptAfter))) chosen = record;
  }
  return chosen;
}

/** The `workdayRetryableHttpCooldown` summary field, or `null` (absent). */
export function workdayRetryableHttpCooldownSummaryField(nowMs = Date.now()) {
  let chosen = null;
  for (const [tenant, entry] of retryableHttpRegistry) {
    let record = null;
    if (entry.succeeded) {
      record = null;
    } else if (entry.response) {
      record = nextWorkdayRetryableHttpCooldownRecord(entry.previous, {
        tenant,
        nowMs,
        statusCode: entry.response.statusCode,
        retryAfterMs: entry.response.retryAfterMs,
      });
    } else if (entry.previous && entry.skipped) {
      record = { ...entry.previous, outcome: WORKDAY_RETRYABLE_HTTP_COOLDOWN_OUTCOME };
    } else if (entry.previous && isWorkdayRetryableHttpCooldownActive(entry.previous, nowMs)) {
      // Preserve the record through unrelated early exits while its deadline is active.
      record = entry.previous;
    }
    if (record && (!chosen || parseIso(record.nextAttemptAfter) > parseIso(chosen.nextAttemptAfter))) chosen = record;
  }
  return chosen;
}

/** Test isolation for the process-wide registry. */
export function resetWorkdayCooldownRegistryForTests() {
  registry.clear();
  retryableHttpRegistry.clear();
}
