/**
 * Shared vocabulary for a crawler run's self-reported fetch outcome (#7897).
 *
 * A summary slice may carry `lastFetchOutcome`: the run's own answer to WHY it
 * produced the jobs it did — and, when it produced none, which layer failed.
 * `total: 0` is the same number whether the source refused the fetch, the
 * parser's selectors stopped matching, or the board is genuinely empty, so the
 * crawler-health monitor could only wait three consecutive empty runs and then
 * report "N consecutive runs returned 0 jobs" — a symptom, never a cause.
 *
 * The set lives here rather than in the producer or the consumer because BOTH
 * validate against it (`crawler-template.mjs` before writing the field,
 * `check-crawler-health.mjs` before trusting it). Two literal copies would
 * drift the moment a value is added on one side only, and the failure mode is
 * silent: an unrecognised outcome is simply ignored, so the crawler quietly
 * falls back to the three-day streak it was supposed to escape.
 *
 * The field is OPTIONAL by construction. Absent — every slice written before
 * this existed, and every crawler not yet instrumented — reads as `null`, which
 * every consumer treats as the pre-#7897 behaviour. Nothing needs backfilling.
 */

/** Every value a run may legitimately report. */
export const CRAWLER_FETCH_OUTCOMES = new Set([
  // The fetch and the parse both worked. Says nothing about the job count: a
  // legitimately empty board is `ok`, and so is a run that published 40 jobs.
  'ok',
  // The source refused to serve the run (WAF, anti-bot fence, IP reputation).
  // The selectors were never exercised, so the parser is not the place to look.
  'anti_bot_block',
  // The fetch succeeded and the parser matched nothing it used to match:
  // selector / label / markup drift. The source is reachable.
  'selector_miss',
  // The crawler could not prove a complete listing/detail census. This names
  // an observed extraction boundary, not selector drift; the failure diagnostic
  // carries the stage, kind, and available HTTP status.
  'source_extraction_failed',
  // Candidates were found and the crawler's own filter (geographic, ownership,
  // …) dropped all of them. Not a failure — the same evidence as a
  // `discovered > 0, written === 0` slice (#5945), stated directly.
  'filtered_empty',
  // The crawler exhausted transport retries without observing the source.
  // This is distinct from selector drift: the parser never received a page.
  'connection_error',
  // The source answered with retryable HTTP statuses until the response retry
  // budget was exhausted. Unlike a connection error, the server was observed.
  'exhausted_retry',
  // The source's robots policy disallows this listing path. The crawler did
  // not request the page, so the result is neither an empty source nor a
  // transport failure; it needs a permitted source contract before recovery.
  'robots_disallowed',
  // The expected feed host answered with a redirect/HTML maintenance page.
  // This is an upstream endpoint outage, not malformed XML or selector drift.
  'feed_endpoint_unavailable',
]);

/**
 * The outcomes that are evidence of breakage on the run's own report, and
 * therefore need no corroborating streak. Kept apart from the full set because
 * `ok` and `filtered_empty` are the opposite claim: they assert the zero is
 * legitimate.
 */
export const CRAWLER_FETCH_FAILURE_OUTCOMES = new Set([
  'anti_bot_block',
  'selector_miss',
  'source_extraction_failed',
  'connection_error',
  'exhausted_retry',
  'robots_disallowed',
  'feed_endpoint_unavailable',
]);

/**
 * Failure outcomes where the runner could not publish source content. An
 * exhausted HTTP retry is a response-level failure and receives its own
 * abort kind; connection errors and anti-bot fences retain their existing
 * `connection-level-fetch` kind.
 */
export const CRAWLER_TRANSPORT_FAILURE_OUTCOMES = new Set([
  'anti_bot_block',
  'connection_error',
  'exhausted_retry',
]);

export const WORKDAY_COOLDOWN_ABORT_KIND = 'workday-rate-limit-cooldown';

/** Read the typed pre-request exit across all Workday crawler boundaries.
 * @param {unknown} error
 */
export function isWorkdayCooldownError(error) {
  return error !== null && typeof error === 'object'
    && 'code' in error && error.code === WORKDAY_COOLDOWN_ABORT_KIND;
}

/**
 * Causes recorded by the process-exit summary guard for an early run.
 *
 * Every value is an ABORT: the run ended without publishing and the source was
 * not observed empty. A name only says which bail-out it was — it never makes
 * the run healthy.
 */
export const CRAWLER_ABORT_KINDS = new Set([
  // A persisted tenant cooldown deferred the request before any HTTP attempt.
  WORKDAY_COOLDOWN_ABORT_KIND,
  // The parser returned nothing and offered no proof of an empty source.
  'no-jobs-parsed',
  'connection-level-fetch',
  // The source answered with retryable HTTP statuses until its response retry
  // budget was exhausted. Keep this separate from failures with no response.
  'retryable-http-response',
  // The source's robots policy disallowed the configured listing path; no
  // request was sent and no source-level zero was observed.
  'robots-disallowed',
  'crash',
  // More than MISSING_DETAIL_URL_MAX_RATIO of the stored slice lost its
  // per-vacancy detail URL in this read; the old slice is kept untouched.
  'missing-detail-url',
  // The parser emitted jobs, none with a source body of at least 50 words
  // (fresh or stored): nothing is publishable, thin stored rows are quarantined.
  'thin-source-all',
  // Same outcome, but the source extractor cannot prove a complete snapshot
  // (e.g. every detail body is unreadable or too many detail pages are lost).
  'source-extraction-failed',
]);

/**
 * May a parser-stamped empty snapshot be honoured after this self-reported
 * fetch outcome?
 *
 * Only when the run reported nothing at all (parsers that predate the field),
 * or reported an outcome that itself asserts the zero is legitimate (`ok`,
 * `filtered_empty`). Every other non-null value fails closed: a recognised
 * failure contradicts the stamp, and a value outside the vocabulary is a
 * producer bug. `normalizeFetchOutcome` reads an unknown string as `null` so a
 * typo cannot flip a health verdict; here the same reading would let that typo
 * retire every stored job, so this predicate takes the RAW value.
 *
 * @param {unknown} value the outcome exactly as the parser reported it
 * @returns {boolean}
 */
export function fetchOutcomeAllowsStampedEmpty(value) {
  if (value === null || value === undefined) return true;
  return typeof value === 'string'
    && CRAWLER_FETCH_OUTCOMES.has(value)
    && !CRAWLER_FETCH_FAILURE_OUTCOMES.has(value);
}

/**
 * May a run charge a miss (`crawlerMissStreak + 1`) to the stored jobs it did
 * not list?
 *
 * Only a successful, plausible observation of the source may: it listed at
 * at least one job or the caller supplied source-specific proof of a complete
 * zero-job census, reported no failed fetch (transport error, timeout, block,
 * retry budget exhausted, feed outage, selector drift, or `robots_disallowed`)
 * and counted no failed request (`fetchFailureCount` absent means none was
 * reported). Anything else says nothing about whether the missing jobs are
 * still on the source, so the merge keeps them with their streak UNCHANGED
 * (neither advanced nor cleared). The reading is fail-closed: an outcome
 * outside the vocabulary is a producer bug and does not count either.
 *
 * @param {{ observedCount?: unknown, sourceProvenEmptySnapshot?: unknown, fetchOutcome?: unknown, fetchFailureCount?: unknown }} [run]
 * @returns {boolean}
 */
export function runMayCountMisses({ observedCount, sourceProvenEmptySnapshot = false, fetchOutcome = null, fetchFailureCount = 0 } = {}) {
  const validCount = Number.isSafeInteger(observedCount);
  const observedJobs = validCount && observedCount > 0;
  const observedSourceZero = sourceProvenEmptySnapshot === true && validCount && observedCount === 0;
  return (observedJobs || observedSourceZero)
    && (fetchFailureCount ?? 0) === 0
    && fetchOutcomeAllowsStampedEmpty(fetchOutcome);
}

/**
 * Whether a run explicitly proves that it observed candidates and filtered
 * every one of them before returning an empty job slice.
 *
 * This is distinct from an authoritative source-level zero: the source was
 * observed, but the normal merge must retain the previous slice under its
 * miss-grace policy. Keeping the predicate here makes the shared crawler
 * merge and Prospector's adapter validation agree on the same contract.
 *
 * @param {unknown} value
 * @param {unknown} discoveredCount
 * @param {unknown} outputCount
 * @returns {boolean}
 */
export function isSuccessfulFilteredEmptyOutcome(value, discoveredCount, outputCount = 0) {
  return value === 'filtered_empty'
    && Number.isSafeInteger(discoveredCount)
    && discoveredCount > 0
    && outputCount === 0;
}

/**
 * Read a slice's (or parser's) self-reported outcome, or `null` when it is
 * absent or not a recognised value. An unknown string is a producer bug, and
 * reading it as evidence would let a typo (`selector-miss`) flip a verdict.
 *
 * @param {unknown} value
 * @returns {'ok'|'anti_bot_block'|'selector_miss'|'source_extraction_failed'|'filtered_empty'|'connection_error'|'exhausted_retry'|'robots_disallowed'|'feed_endpoint_unavailable'|null}
 */
export function normalizeFetchOutcome(value) {
  return typeof value === 'string' && CRAWLER_FETCH_OUTCOMES.has(value) ? value : null;
}

/**
 * Read an early-exit cause, or `null` when the producer did not report one.
 *
 * @param {unknown} value
 * @param {unknown} [fetchOutcome]
 * @returns {'no-jobs-parsed'|'connection-level-fetch'|'retryable-http-response'|'robots-disallowed'|'workday-rate-limit-cooldown'|'crash'|'missing-detail-url'|'thin-source-all'|'source-extraction-failed'|null}
 */
export function normalizeAbortKind(value, fetchOutcome = null) {
  const normalized = typeof value === 'string' && CRAWLER_ABORT_KINDS.has(value)
    ? value
    : null;
  // The outcome itself proves a retryable HTTP response exhausted its budget.
  // Older summaries either omitted abortKind or mislabeled it as a connection
  // failure; read both shapes as the precise cause without changing recovery.
  if (
    fetchOutcome === 'exhausted_retry' &&
    (normalized === null || normalized === 'connection-level-fetch')
  ) {
    return 'retryable-http-response';
  }
  return normalized;
}

/**
 * Map a fetch outcome to its early-exit cause, when it has one.
 *
 * @param {unknown} value
 * @returns {'retryable-http-response'|'connection-level-fetch'|'robots-disallowed'|null}
 */
export function abortKindForFetchOutcome(value) {
  if (value === 'exhausted_retry') return 'retryable-http-response';
  if (value === 'robots_disallowed') return 'robots-disallowed';
  return CRAWLER_TRANSPORT_FAILURE_OUTCOMES.has(value)
    ? 'connection-level-fetch'
    : null;
}

/**
 * These typed kinds are early exits at the fetch boundary despite different
 * evidence. `robots-disallowed` means policy blocked the request before HTTP.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isFetchBoundaryAbortKind(value) {
  return value === 'connection-level-fetch'
    || value === 'retryable-http-response'
    || value === 'robots-disallowed';
}
