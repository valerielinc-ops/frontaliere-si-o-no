// Kept as the compatibility import for existing crawler guards. The policy
// itself lives in one module so jobs and event crawlers cannot drift apart.
import {
  DETAIL_FAILURE_MAX_RATIO,
  isDetailFailureWithinGrace,
} from './detail-failure-reuse-policy.mjs';

/**
 * Shared miss-grace policy for crawler merge and retirement paths.
 *
 * Keeping this value in one module prevents a writer-side integrity proof from
 * drifting away from the merge policy that decides when a missing job may be
 * retired.
 *
 * A "miss" is one successful, plausible crawl that did not list the job (see
 * `runMayCountMisses` in crawler-fetch-outcome.mjs): a failed transport, a
 * timeout, a block or an empty parse never counts, so this ceiling is a count
 * of observations, not of scheduled runs. Two misses are never charged closer
 * than CRAWLER_MISS_MIN_INTERVAL_HOURS (crawler-miss-accounting.mjs), so with
 * waves 12 h apart or one wave a day (owner decision 2026-12-05, deployed after
 * this code) a job is retired about 24 h after the first successful crawl that
 * no longer lists it.
 */
export const CRAWLER_GRACE_PERIOD_MAX_MISSES = 1;

export { isDetailFailureWithinGrace };
export const CRAWLER_DETAIL_FAILURE_MAX_RATIO = DETAIL_FAILURE_MAX_RATIO;
