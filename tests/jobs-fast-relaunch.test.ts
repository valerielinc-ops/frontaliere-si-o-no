// @vitest-environment node
/** Every stop condition of the fast lane relaunch: no chain of runs that publish nothing. */
import { describe, expect, it } from "vitest";
import {
  countHoldsMakingRoom,
  countQueuedOffers,
  decideFastLaneRelaunch,
  MAX_CONSECUTIVE_RELAUNCHES,
} from "../scripts/lib/jobs-fast-relaunch.mjs";

const on = { JOBS_FAST_RELAUNCH_ENABLED: "true", JOBS_FAST_RELAUNCH_DEPTH: "0" };
const good = { outcome: "published", offers: 12, blockedRemovals: 0, queuedRemaining: 40 };

describe("decideFastLaneRelaunch", () => {
  it("relaunches after a run that published and left offers queued", () => {
    expect(decideFastLaneRelaunch(good, on)).toMatchObject({ relaunch: true, depth: 1 });
  });

  it.each([
    ["all its offers went on hold", { outcome: "offers-deferred", offers: 0, heldOffers: 57, queuedRemaining: 40 }],
    ["all its offers lack an asset", { outcome: "assets-deferred", offers: 0, heldOffers: 3, queuedRemaining: 40 }],
    ["it published only hubs and held every offer", { ...good, offers: 0, heldOffers: 57 }],
  ])("relaunches when %s and others are queued", (_name, result) => {
    expect(decideFastLaneRelaunch(result, on)).toMatchObject({ relaunch: true, depth: 1 });
  });

  it("does not count as queued what was published, what went on hold and a deadline refresh", () => {
    const ready = [{ id: "published" }, { id: "held" }, { id: "refresh", deadlineRefresh: true }, { id: "next" }];
    expect(countQueuedOffers(ready, new Set(["published"]), new Set(["held"]))).toBe(1);
  });

  it("a run that only held its daily retries again does not start another", () => {
    const ready = [{ id: "retry", dailyRetry: true }, { id: "other-retry", dailyRetry: true }, { id: "next" }];
    const held = new Set(["retry"]);
    expect(countHoldsMakingRoom(ready, held)).toBe(0);
    // "next" counts whether its hold is new or the bounded renewal of an expired one.
    expect(countHoldsMakingRoom(ready, new Set(["retry", "next"]))).toBe(1);
    expect(countQueuedOffers(ready, new Set(), held)).toBe(1);
    expect(decideFastLaneRelaunch({
      outcome: "offers-deferred", offers: 0, heldOffers: countHoldsMakingRoom(ready, held), queuedRemaining: 1,
    }, on)).toEqual({ relaunch: false, depth: 0, reason: "no-offer-published" });
  });

  it.each([
    ["the flag is missing", good, {}, "flag-off"],
    ["the flag is false", good, { ...on, JOBS_FAST_RELAUNCH_ENABLED: "false" }, "flag-off"],
    ["the run failed", undefined, on, "outcome-failed"],
    ["the writers were busy", { ...good, outcome: "writer-busy" }, on, "outcome-writer-busy"],
    ["it was a dry run", { ...good, outcome: "dry-run-clean" }, on, "outcome-dry-run-clean"],
    ["no offer was published", { ...good, offers: 0 }, on, "no-offer-published"],
    ["the holds of a deferred run were not saved", { outcome: "offers-deferred", offers: 0, heldOffers: 0, queuedRemaining: 40 }, on, "no-offer-published"],
    ["only held offers are left", { outcome: "offers-deferred", offers: 0, heldOffers: 57, queuedRemaining: 0 }, on, "queue-empty"],
    ["sitemap removals were blocked", { ...good, blockedRemovals: 1200 }, on, "sitemap-removals-blocked"],
    ["the removals are unknown", { ...good, blockedRemovals: undefined }, on, "sitemap-removals-blocked"],
    ["the queue is empty", { ...good, queuedRemaining: 0 }, on, "queue-empty"],
    ["the queue is unknown", { ...good, queuedRemaining: undefined }, on, "queue-empty"],
    ["the depth is not a number", good, { ...on, JOBS_FAST_RELAUNCH_DEPTH: "x" }, "unknown-depth"],
    ["the chain reached its limit", good, { ...on, JOBS_FAST_RELAUNCH_DEPTH: String(MAX_CONSECUTIVE_RELAUNCHES) }, "max-consecutive"],
  ])("stops when %s", (_name, result, env, reason) => {
    expect(decideFastLaneRelaunch(result, env)).toEqual({ relaunch: false, depth: 0, reason });
  });

  it("a chain ends after the maximum number of runs", () => {
    let depth = 0;
    let runs = 0;
    for (;;) {
      const next = decideFastLaneRelaunch(good, { ...on, JOBS_FAST_RELAUNCH_DEPTH: String(depth) });
      if (!next.relaunch) break;
      depth = next.depth;
      runs += 1;
    }
    expect(runs).toBe(MAX_CONSECUTIVE_RELAUNCHES);
  });
});
