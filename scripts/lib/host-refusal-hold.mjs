/**
 * A hold per host that coalesces the refusals of one burst.
 *
 * When a source refuses requests because they came too fast, every request in
 * flight draws its refusal at the same moment. Counting each as a new offence
 * would send the first hold straight to its ceiling and release every worker
 * together when it ran out. So:
 *
 *  - `wait(host)` blocks until the host is no longer held;
 *  - `refused(host, hintMs)` starts a hold of `base << streak` (never above
 *    `max`), or the source's own `Retry-After` when that is longer. A refusal
 *    that lands while a hold is still running is part of the SAME burst: it does
 *    not escalate, it can only lengthen the hold with its own hint;
 *  - `served(host)` resets the escalation. It does not shorten a hold other
 *    requests are already waiting out.
 *
 * This is a polite rate limit, nothing more: it only ever makes this process
 * wait longer before it asks again. The design follows the per-host hold that
 * the freehire crawler uses for 429s (`hostbackoff.go`), written from its
 * documented behaviour.
 */

export const HOLD_DEFAULT_BASE_MS = 1_000;
export const HOLD_DEFAULT_MAX_MS = 60_000;

/**
 * @param {{ baseMs?: number, maxMs?: number, now?: () => number, sleep?: (ms: number) => Promise<void> }} [options]
 */
export function createHostRefusalHold({
  baseMs = HOLD_DEFAULT_BASE_MS,
  maxMs = HOLD_DEFAULT_MAX_MS,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const until = new Map();
  const streak = new Map();

  return {
    /** Resolve once `host` is no longer held; another refusal can extend the wait. */
    async wait(host) {
      for (;;) {
        const remaining = (until.get(host) ?? 0) - now();
        if (remaining <= 0) {
          // Forget an expired hold: a long-lived process meets many hosts.
          until.delete(host);
          return;
        }
        await sleep(remaining);
      }
    },

    /**
     * @param {string} host
     * @param {number|null} [hintMs] the source's Retry-After, when it sent one
     * @returns {number} the end of the hold, in the clock of `now`
     */
    refused(host, hintMs = null) {
      const hint = Number.isFinite(hintMs) && hintMs > 0 ? hintMs : 0;
      const at = now();
      const current = until.get(host) ?? 0;
      if (current > at) {
        // The same burst: never escalate, only lengthen with this hint.
        if (at + hint > current) until.set(host, at + hint);
        return until.get(host);
      }
      const n = streak.get(host) ?? 0;
      let hold = baseMs * 2 ** Math.min(n, 30);
      if (!(hold > 0) || hold > maxMs) hold = maxMs;
      else streak.set(host, n + 1);
      until.set(host, at + Math.max(hold, hint));
      return until.get(host);
    },

    /** A served response ends the escalation; a hold already set keeps running. */
    served(host) {
      streak.delete(host);
    },

    /** Milliseconds `host` is still held for (0 when free). */
    remainingMs(host) {
      return Math.max(0, (until.get(host) ?? 0) - now());
    },
  };
}
