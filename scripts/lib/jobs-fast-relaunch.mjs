/**
 * A fast lane run starts on a crawler push or on a schedule, so it stops with a
 * full queue when neither comes. Behind JOBS_FAST_RELAUNCH_ENABLED (default
 * off) a run that published and left offers queued asks for the next one.
 */

/** Longest chain of runs started by one another: about seven hours of 40-minute runs. */
export const MAX_CONSECUTIVE_RELAUNCHES = 10;

const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);

/**
 * Every doubt stops the chain: it starts again with the next push or schedule.
 *
 * @param {{ outcome?: string, offers?: number, blockedRemovals?: number, queuedRemaining?: number }} result of the run that is ending; a failed run has none
 * @param {Record<string, string | undefined>} env
 * @returns {{ relaunch: boolean, depth: number, reason: string }} `depth` is the number of the run to start.
 */
export function decideFastLaneRelaunch(result, env) {
  const depth = Number(env.JOBS_FAST_RELAUNCH_DEPTH || 0);
  const stop = (reason) => ({ relaunch: false, depth: 0, reason });
  if (String(env.JOBS_FAST_RELAUNCH_ENABLED ?? "").trim().toLowerCase() !== "true") return stop("flag-off");
  if (count(depth) === null) return stop("unknown-depth");
  if (result?.outcome !== "published") return stop(`outcome-${result?.outcome || "failed"}`);
  if (!(count(result.offers) > 0)) return stop("no-offer-published");
  if (result.blockedRemovals !== 0) return stop("sitemap-removals-blocked");
  if (!(count(result.queuedRemaining) > 0)) return stop("queue-empty");
  if (depth >= MAX_CONSECUTIVE_RELAUNCHES) return stop("max-consecutive");
  return { relaunch: true, depth: depth + 1, reason: "queue-not-empty" };
}
