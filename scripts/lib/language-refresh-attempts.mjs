/**
 * How often the language refresh of the local mop-up may ask for the same slot.
 *
 * A slot whose translation never comes back would otherwise be asked again on
 * every pass and, ordered by traffic, hold the refresh budget for good. Each
 * failure of that one text is counted under its negative-cache key, which holds
 * the source and the stored value: when either changes the key changes and the
 * count starts again. After REFRESH_MAX_ATTEMPTS the slot stays as it is.
 *
 * A failure of the service (worker not run or failed, nothing translated at all,
 * nothing translated in that direction, semantic judge unavailable) costs no
 * attempt.
 */

export const REFRESH_MAX_ATTEMPTS = 3;
/** Wait after the first and after the second failed attempt. */
export const REFRESH_RETRY_AFTER_MS = [12, 48].map((hours) => hours * 60 * 60 * 1000);

/** Semantic verdicts about this candidate, as opposed to a judge that could not judge. */
export const REFRESH_TEXT_REJECTIONS = new Set([
  'skip:semantic-mismatch',
  'skip:semantic-reject',
  'skip:semantic-unclear',
]);

/** The counts of a stored cache file, to carry into the object the run rewrites. */
export function storedRefreshAttempts(file) {
  return file?.attempts && typeof file.attempts === 'object' ? { attempts: file.attempts } : {};
}

/** @returns {'ready'|'waiting'|'exhausted'} */
export function refreshAttemptState(cache, key, now = Date.now()) {
  const entry = cache?.attempts?.[key];
  if (!entry) return 'ready';
  if (entry.count >= REFRESH_MAX_ATTEMPTS) return 'exhausted';
  return now < Date.parse(entry.retryAt) ? 'waiting' : 'ready';
}

export function recordRefreshAttempt(cache, key, reason, now = Date.now()) {
  cache.attempts ||= {};
  const count = (cache.attempts[key]?.count || 0) + 1;
  const wait = REFRESH_RETRY_AFTER_MS[Math.min(count, REFRESH_RETRY_AFTER_MS.length) - 1];
  cache.attempts[key] = { count, reason, retryAt: new Date(now + wait).toISOString() };
  return count;
}

/** @returns {boolean} true when a count was dropped */
export function clearRefreshAttempt(cache, key) {
  if (!cache?.attempts?.[key]) return false;
  delete cache.attempts[key];
  return true;
}

/**
 * Drop the counts no current slot can read: the ad is gone, or its source or
 * stored text changed. `liveKeys` must cover every slot of the whole corpus.
 *
 * @returns {number} how many counts were dropped
 */
export function pruneRefreshAttempts(cache, liveKeys) {
  let dropped = 0;
  for (const key of Object.keys(cache?.attempts || {})) {
    if (liveKeys.has(key)) continue;
    delete cache.attempts[key];
    dropped += 1;
  }
  return dropped;
}

/**
 * The refresh requests of one worker run that failed on their own text.
 *
 * @param {object} run
 * @param {Array<{id: string, from: string, to: string}>} run.requests in the order the worker got them
 * @param {Set<string>} run.answered ids with any response line
 * @param {Set<string>} run.translated ids with a non-empty translation
 * @param {boolean} run.timedOut the worker was killed by the time budget
 * @param {(id: string) => boolean} run.isRefresh
 * @returns {Array<{id: string, reason: 'empty'|'timeout'|'unanswered'}>}
 */
export function refreshWorkerFailures({ requests, answered, translated, timedOut, isRefresh }) {
  if (translated.size === 0) return [];
  const direction = (request) => `${request.from}>${request.to}`;
  const served = new Set(requests.filter((r) => translated.has(r.id)).map(direction));
  // Requests are answered as they complete, in queue order: on a timeout only
  // the first silent one was being worked on, the later ones were never reached.
  const stuck = timedOut ? requests.find((r) => !answered.has(r.id))?.id : null;
  const failures = [];
  for (const request of requests) {
    const { id } = request;
    if (!isRefresh(id) || translated.has(id)) continue;
    if (!answered.has(id) && timedOut) {
      if (id === stuck) failures.push({ id, reason: 'timeout' });
    } else if (served.has(direction(request))) {
      failures.push({ id, reason: answered.has(id) ? 'empty' : 'unanswered' });
    }
  }
  return failures;
}
