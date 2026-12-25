/**
 * A fast lane run starts on a crawler push or on a schedule, so it stops with a
 * full queue when neither comes. Behind JOBS_FAST_RELAUNCH_ENABLED (default
 * off) a run that published, or put offers on hold, and left others queued asks
 * for the next one.
 */

/** Longest chain of runs started by one another: about seven hours of 40-minute runs. */
export const MAX_CONSECUTIVE_RELAUNCHES = 10;

const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);

/** Runs that publish nothing because the whole batch went on hold. */
const ALL_HELD_OUTCOMES = new Set(["offers-deferred", "assets-deferred"]);

/** Offers the next run could take. A deadline refresh or a daily retry alone is no reason to start one. */
export function countQueuedOffers(ready, publishedIds, heldIds) {
  return ready.filter(({ id, deadlineRefresh, dailyRetry }) =>
    !deadlineRefresh && !dailyRetry && !publishedIds.has(id) && !heldIds.has(id)).length;
}

/**
 * Holds that let the next run pick other offers: new ones and renewals of an
 * expired one, whose attempts are bounded. A daily retry held again is neither.
 */
export function countHoldsMakingRoom(ready, heldIds) {
  return ready.filter(({ id, dailyRetry }) => !dailyRetry && heldIds.has(id)).length;
}

/**
 * Every doubt stops the chain: it starts again with the next push or schedule.
 *
 * @param {{ outcome?: string, offers?: number, heldOffers?: number, blockedRemovals?: number, queuedRemaining?: number }} result of the run that is ending; a failed run has none
 * @param {Record<string, string | undefined>} env
 * @returns {{ relaunch: boolean, depth: number, reason: string }} `depth` is the number of the run to start.
 */
export function decideFastLaneRelaunch(result, env) {
  const depth = Number(env.JOBS_FAST_RELAUNCH_DEPTH || 0);
  const stop = (reason) => ({ relaunch: false, depth: 0, reason });
  if (String(env.JOBS_FAST_RELAUNCH_ENABLED ?? "").trim().toLowerCase() !== "true") return stop("flag-off");
  if (count(depth) === null) return stop("unknown-depth");
  const allHeld = ALL_HELD_OUTCOMES.has(result?.outcome);
  if (result?.outcome !== "published" && !allHeld) return stop(`outcome-${result?.outcome || "failed"}`);
  // A hold is progress too: the next run picks other offers.
  if (!(count(result.offers) > 0) && !(count(result.heldOffers) > 0)) return stop("no-offer-published");
  // Such a run ends before the sitemaps, so it has no removals to report.
  if (!allHeld && result.blockedRemovals !== 0) return stop("sitemap-removals-blocked");
  if (!(count(result.queuedRemaining) > 0)) return stop("queue-empty");
  if (depth >= MAX_CONSECUTIVE_RELAUNCHES) return stop("max-consecutive");
  return { relaunch: true, depth: depth + 1, reason: "queue-not-empty" };
}
