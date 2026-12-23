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
/** Waits after each failure: 1h, 2h, 4h, 8h, 16h, then one retry a day. */
export const OFFER_RETRY_BASE_MS = 3_600_000;
export const OFFER_BACKOFF_STEPS = 5;
export const OFFER_DAILY_RETRY_MS = 86_400_000;
/** A logo or a route can be fixed any day, so no offer is dropped; this caps the cost. */
export const MAX_DAILY_RETRIES_PER_RUN = 2;
/**
 * Time one run may spend rendering again to find defective offers. Each one costs
 * at most log2(batch) + 1 renders, about 2 minutes each for a full batch.
 */
export const MAX_DEFECT_RENDER_MS = 45 * 60_000;

/** Durable hold for an offer that just failed. */
export function nextOfferHold(previous, { id, hash, reason }, now) {
  const attempts = previous?.hash === hash ? previous.attempts + 1 : 1;
  return {
    id,
    hash,
    reason: String(reason).slice(0, 300),
    attempts,
    nextAttemptAtMs: now +
      (attempts > OFFER_BACKOFF_STEPS ? OFFER_DAILY_RETRY_MS : OFFER_RETRY_BASE_MS * 2 ** (attempts - 1)),
  };
}

/**
 * Holds apply only to the content that failed: a changed offer is retried at once.
 * `dailyRetry` marks the offers that selectBatch admits at most
 * MAX_DAILY_RETRIES_PER_RUN at a time.
 */
export function splitHeldOffers(candidates, holds, now, hashFor) {
  const byId = new Map(holds.map((hold) => [hold.id, hold]));
  const ready = [];
  const waiting = [];
  for (const candidate of candidates) {
    const hold = byId.get(candidate.id);
    if (!hold || hold.hash !== hashFor(candidate)) ready.push(candidate);
    else if (hold.nextAttemptAtMs > now) waiting.push(hold);
    else ready.push(hold.attempts > OFFER_BACKOFF_STEPS ? { ...candidate, dailyRetry: true } : candidate);
  }
  return { ready, waiting };
}

/**
 * Collects the defects of one run. Each one is saved as soon as it is found, also
 * when the run then fails: otherwise the next run would pick the same batch and
 * fail the same way.
 */
export function createOfferDefects({ employerForId, save }) {
  const reasons = new Map();
  return {
    async defer(defects, stage, errorProps = {}) {
      const entries = [];
      for (const [id, detail] of defects) {
        if (reasons.has(id)) continue;
        reasons.set(id, detail);
        entries.push({ id, reason: `${stage}: ${detail}` });
        console.warn(`[jobs-fast] deferred defective offer id=${id} reason=${stage} detail=${detail}`);
      }
      if (entries.length === 0) return;
      try {
        await save(entries);
      } catch (error) {
        console.error(`[jobs-fast] defective offers NOT held, the next run retries them: ${error?.message || error}`);
      }
      const employers = new Set([...reasons.keys()].map((id) => employerForId(id)));
      if (employers.size > MAX_DEFECTIVE_EMPLOYERS_PER_RUN)
        throw Object.assign(new Error(
          `[jobs-fast] systemic failure: ${reasons.size} defective offers from ${employers.size} employers (limit ${MAX_DEFECTIVE_EMPLOYERS_PER_RUN}): ${[...reasons.values()].slice(0, 8).join("; ")}`,
        ), errorProps);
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
 * one found by bisection. Any number of culprits can be found one after another:
 * `onDefect` stops the search when the failure is systemic, `deadline` when it
 * takes too long. The original error is rethrown when it is marked `failClosed`,
 * when no healthy offer is left, or after the deadline.
 */
export async function renderWithoutDefects(batch, render, {
  routesForId = () => [],
  protectedId,
  now = Date.now,
  deadline = now() + MAX_DEFECT_RENDER_MS,
  onDefect = async () => {},
} = {}) {
  let failure = null;
  const renderAgain = (offers) => {
    if (now() >= deadline) throw Object.assign(failure, { failClosed: true });
    return render(offers);
  };
  for (;;) {
    try {
      return { batch, receipt: failure ? await renderAgain(batch) : await render(batch) };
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
        try {
          await renderAgain(batch.slice(0, size));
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
    await onDefect(new Map(culprits.map(({ id }) => [id, detail])));
    batch = batch.filter((offer) => !culprits.includes(offer));
  }
}
