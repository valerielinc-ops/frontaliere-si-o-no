/**
 * Charging a missed observation to a stored job, independent of how many crawl
 * waves run per day.
 *
 * `CRAWLER_GRACE_PERIOD_MAX_MISSES` (crawler-grace-policy.mjs) counts misses,
 * but a miss is only worth something if the interval between two of them is a
 * real stretch of time. The crawler code reaches production at merge, the Cloud
 * Scheduler cadence only after the Functions deploy, and the cadence has
 * changed before (two waves a day, then one): a bare ceiling that is right for
 * one cadence retires jobs too early or too late under the other.
 *
 * So the first miss is charged by the first successful crawl that does not list
 * the job, and every further miss only when at least
 * `CRAWLER_MISS_MIN_INTERVAL_HOURS` have passed since the previous charged one
 * (`crawlerMissAt`, stamped here). With waves 12 h apart or 24 h apart a
 * vanished job is therefore retired about 24 h after its first miss: 20 h is
 * under the 24 h spacing (a wave that starts a few minutes early or late is
 * still counted) and over the 12 h one (the second wave of the day never is).
 *
 * The reference for the first miss is deliberately not `crawledAt`: the slice
 * writer re-stamps `crawledAt` on every active row it carries, listed or not,
 * as long as the row has no `crawlerMissStreak`, so a job not yet charged would
 * look observed at every write. The first miss gives the row its streak, which
 * is what keeps the writer from stamping it, and from then on `crawlerMissAt`
 * is the reference.
 *
 * Kept dependency-free and apart from crawler-grace-policy.mjs, whose imports
 * are part of the corpus runtime closure.
 */

export const CRAWLER_MISS_MIN_INTERVAL_HOURS = 20;

const HOUR_MS = 60 * 60 * 1000;

function timestampMs(value) {
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Decide whether the current successful crawl may charge a miss to `job`, and
 * return the fields to store. The caller has already established that the run
 * observed the source (`runMayCountMisses`) and did not list the job.
 *
 * - No streak yet: the miss is charged and `crawlerMissAt` stamped.
 * - A streak with `crawlerMissAt` at least `CRAWLER_MISS_MIN_INTERVAL_HOURS`
 *   old (or in the future, which no clock explains): the miss is charged and
 *   `crawlerMissAt` moves to this run.
 * - A streak whose last miss is more recent: nothing is charged, the row keeps
 *   its streak and `crawlerMissAt`.
 * - A streak with no `crawlerMissAt` (written before this field existed): its
 *   last miss time is unknown, so nothing is charged and the interval starts
 *   now instead of retiring the job early.
 *
 * @param {Record<string, unknown>} job the stored job
 * @param {number} nowMs the run's clock
 * @returns {{ counted: boolean, streak: number, missAt: string|undefined }}
 */
export function chargeMiss(job, nowMs) {
  const streak = Number(job?.crawlerMissStreak) || 0;
  const nowIso = new Date(nowMs).toISOString();
  if (streak <= 0) return { counted: true, streak: 1, missAt: nowIso };
  const lastMissMs = timestampMs(job?.crawlerMissAt);
  if (lastMissMs === null) return { counted: false, streak, missAt: nowIso };
  const elapsedMs = nowMs - lastMissMs;
  if (elapsedMs >= 0 && elapsedMs < CRAWLER_MISS_MIN_INTERVAL_HOURS * HOUR_MS) {
    return { counted: false, streak, missAt: job.crawlerMissAt };
  }
  return { counted: true, streak: streak + 1, missAt: nowIso };
}
