/**
 * One defective offer (missing logo, moved route, failing render) must not stop
 * the fast lane for the others: it is deferred alone and retried with backoff.
 * Failures that touch many employers in the same run stay fail-closed.
 */

/**
 * Declared systemic threshold: a run with defective offers from more employers
 * than this publishes nothing. Employers, not offers: one missing logo hits every
 * offer of that employer, and a single employer can fill half a batch.
 */
export const MAX_DEFECTIVE_EMPLOYERS_PER_RUN = 3;
/** After this many failed attempts the offer waits for its content to change. */
export const MAX_OFFER_ATTEMPTS = 6;
export const OFFER_RETRY_BASE_MS = 3_600_000;
/** Extra renders one run may spend to find defective offers (log2(50) + retries). */
export const MAX_DEFECT_RENDERS = 8;

/** Next durable hold for an offer that just failed: 1h, 2h, 4h, 8h, 16h, then none. */
export function nextOfferHold(previous, { id, hash, reason }, now) {
  const attempts = previous?.hash === hash ? previous.attempts + 1 : 1;
  return {
    id,
    hash,
    reason: String(reason).slice(0, 300),
    attempts,
    nextAttemptAtMs:
      attempts >= MAX_OFFER_ATTEMPTS ? null : now + OFFER_RETRY_BASE_MS * 2 ** (attempts - 1),
  };
}

/** Holds apply only to the exact content that failed: a changed offer is retried at once. */
export function splitHeldOffers(candidates, holds, now) {
  const byId = new Map(holds.map((hold) => [hold.id, hold]));
  const ready = [];
  const waiting = [];
  const exhausted = [];
  for (const candidate of candidates) {
    const hold = byId.get(candidate.id);
    if (!hold || hold.hash !== candidate.hash) ready.push(candidate);
    else if (hold.nextAttemptAtMs === null) exhausted.push(hold);
    else if (hold.nextAttemptAtMs > now) waiting.push(hold);
    else ready.push(candidate);
  }
  return { ready, waiting, exhausted };
}

/** Collects the defects of one run. `save` runs only while the run is not systemic. */
export function createOfferDefects({ employerForId, save }) {
  const reasons = new Map();
  let unsaved = [];
  return {
    defer(defects, stage, errorProps = {}) {
      for (const [id, detail] of defects) {
        if (reasons.has(id)) continue;
        reasons.set(id, detail);
        unsaved.push({ id, reason: `${stage}: ${detail}` });
        console.warn(`[jobs-fast] deferred defective offer id=${id} reason=${stage} detail=${detail}`);
      }
      const employers = new Set([...reasons.keys()].map((id) => employerForId(id)));
      if (employers.size > MAX_DEFECTIVE_EMPLOYERS_PER_RUN)
        throw Object.assign(new Error(
          `[jobs-fast] systemic failure: ${reasons.size} defective offers from ${employers.size} employers (limit ${MAX_DEFECTIVE_EMPLOYERS_PER_RUN}): ${[...reasons.values()].slice(0, 8).join("; ")}`,
        ), errorProps);
    },
    async flush() {
      const entries = unsaved;
      unsaved = [];
      if (entries.length > 0) await save(entries);
    },
  };
}

function mentions(message, token) {
  for (let at = message.indexOf(token); at >= 0; at = message.indexOf(token, at + 1)) {
    const after = message[at + token.length] ?? "";
    if (token.endsWith("/") || !/[\w-]/u.test((message[at - 1] ?? "") + after)) return true;
  }
  return false;
}

function namedCulprits(error, batch, routesForId) {
  if (error?.offerId) return batch.filter(({ id }) => id === error.offerId);
  const message = String(error?.message || error);
  // Short IDs could match an unrelated number in the message.
  return batch.filter(({ id }) =>
    (id.length >= 8 && mentions(message, id)) ||
    routesForId(id).some((route) => mentions(message, route)));
}

/**
 * Render `batch`; when the render fails because of one offer, drop that offer and
 * render the rest. The culprit is the offer the error names or, failing that, the
 * one found by bisection. The original error is rethrown when it is marked
 * `failClosed`, when no healthy offer is left, or when the render budget is spent.
 */
export async function renderWithoutDefects(batch, render, {
  routesForId = () => [],
  protectedId,
  budget = { renders: MAX_DEFECT_RENDERS },
  onDefect = () => {},
} = {}) {
  let failure = null;
  const spendRender = () => {
    if (budget.renders <= 0) throw failure;
    budget.renders--;
  };
  for (;;) {
    if (failure) spendRender();
    try {
      return { batch, receipt: await render(batch) };
    } catch (error) {
      if (error?.failClosed || batch.length <= 1) throw error;
      failure = error;
    }
    let culprits = namedCulprits(failure, batch, routesForId);
    if (culprits.length === 0) {
      let passing = 0;
      let failing = batch.length;
      while (failing - passing > 1) {
        const size = Math.floor((passing + failing) / 2);
        spendRender();
        try {
          await render(batch.slice(0, size));
          passing = size;
        } catch (error) {
          if (error?.failClosed) throw error;
          failing = size;
        }
      }
      culprits = [batch[failing - 1]];
    }
    if (culprits.length >= batch.length || culprits.some(({ id }) => id === protectedId))
      throw failure;
    const detail = String(failure?.message || failure).slice(0, 200);
    onDefect(new Map(culprits.map(({ id }) => [id, detail])));
    batch = batch.filter((offer) => !culprits.includes(offer));
  }
}
