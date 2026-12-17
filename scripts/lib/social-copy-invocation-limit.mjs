export const SOCIAL_COPY_CODEX_INVOCATION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const SOCIAL_COPY_CODEX_INVOCATION_LIMIT = 2;
export const SOCIAL_COPY_CODEX_INVOCATION_COLLECTION = 'socialAutomationLimits';
export const SOCIAL_COPY_CODEX_INVOCATION_DOCUMENT = 'social-copy-pack';
export const SOCIAL_COPY_FREE_FALLBACK_INVOCATION_LIMIT = 1;
export const SOCIAL_COPY_FREE_FALLBACK_INVOCATION_DOCUMENT = 'social-copy-free-fallback';

function asValidDate(value, label) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(`${label} must be a valid timestamp`);
  return date;
}

function normalizeReservations(value) {
  if (!Array.isArray(value)) throw new Error('social copy invocation limit state is malformed');
  return value.map((item) => {
    if (!item || typeof item.id !== 'string' || !item.id.trim()) {
      throw new Error('social copy invocation limit state is malformed');
    }
    const reservedAt = asValidDate(item.reservedAt, 'reservedAt');
    return { id: item.id, reservedAt: reservedAt.toISOString(), reservedAtMs: reservedAt.getTime() };
  });
}

/** Atomically reserve a social-copy generation slot in its rolling seven-day ledger. */
async function reserveSocialCopyInvocation({
  db,
  invocationId,
  now = new Date(),
  limit,
  document,
} = {}) {
  if (!db || typeof db.collection !== 'function' || typeof db.runTransaction !== 'function') {
    throw new Error('Firestore is required to enforce the social-copy Codex invocation limit');
  }
  const id = String(invocationId || '').trim();
  if (!id || id.length > 240) throw new Error('invocationId must be a non-empty value of at most 240 characters');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10) {
    throw new Error('limit must be an integer from 1 to 10');
  }

  const current = asValidDate(now, 'now');
  const currentMs = current.getTime();
  const cutoffMs = currentMs - SOCIAL_COPY_CODEX_INVOCATION_WINDOW_MS;
  const reference = db.collection(SOCIAL_COPY_CODEX_INVOCATION_COLLECTION)
    .doc(document);

  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(reference);
    const state = snapshot.exists ? snapshot.data() : null;
    if (state && Number(state.schemaVersion) !== 1) {
      throw new Error('social copy invocation limit state has an unsupported schema');
    }
    if (state && !Array.isArray(state.reservations)) {
      throw new Error('social copy invocation limit state is malformed');
    }
    const previous = normalizeReservations(state ? state.reservations : []);
    const active = previous
      .filter((reservation) => reservation.reservedAtMs >= cutoffMs)
      .map(({ id: reservationId, reservedAt }) => ({ id: reservationId, reservedAt }));

    const existing = active.find((reservation) => reservation.id === id);
    if (existing) {
      return {
        allowed: true,
        alreadyReserved: true,
        count: active.length,
        limit,
        windowEndsAt: new Date(new Date(existing.reservedAt).getTime() + SOCIAL_COPY_CODEX_INVOCATION_WINDOW_MS).toISOString(),
      };
    }

    if (active.length >= limit) {
      const windowEndsAt = new Date(
        Math.min(...active.map((reservation) => new Date(reservation.reservedAt).getTime()))
          + SOCIAL_COPY_CODEX_INVOCATION_WINDOW_MS,
      ).toISOString();
      if (active.length !== previous.length) {
        transaction.set(reference, {
          schemaVersion: 1,
          reservations: active,
          updatedAt: current.toISOString(),
        });
      }
      return { allowed: false, alreadyReserved: false, count: active.length, limit, windowEndsAt };
    }

    active.push({ id, reservedAt: current.toISOString() });
    transaction.set(reference, {
      schemaVersion: 1,
      reservations: active,
      updatedAt: current.toISOString(),
    });
    return {
      allowed: true,
      alreadyReserved: false,
      count: active.length,
      limit,
      windowEndsAt: new Date(currentMs + SOCIAL_COPY_CODEX_INVOCATION_WINDOW_MS).toISOString(),
    };
  });
}

/** Codex remains capped at two pack generations per rolling seven days. */
export function reserveSocialCopyCodexInvocation(options = {}) {
  return reserveSocialCopyInvocation({
    ...options,
    limit: options.limit ?? SOCIAL_COPY_CODEX_INVOCATION_LIMIT,
    document: SOCIAL_COPY_CODEX_INVOCATION_DOCUMENT,
  });
}

/** Free-provider recovery is capped at one generation per rolling seven days. */
export function reserveSocialCopyFreeFallbackInvocation(options = {}) {
  return reserveSocialCopyInvocation({
    ...options,
    limit: options.limit ?? SOCIAL_COPY_FREE_FALLBACK_INVOCATION_LIMIT,
    document: SOCIAL_COPY_FREE_FALLBACK_INVOCATION_DOCUMENT,
  });
}

export const SOCIAL_EXPLAINER_CODEX_INVOCATION_DOCUMENT = 'social-explainer-script';
/**
 * One reservation per ARTICLE explainer script (one a day, seven a week) plus
 * a small margin for the days a recovery run writes a second one. A retry or
 * the recovery pass of the same day reuses its reservation: the id is the day,
 * not the run. The pack's own two-per-week budget is a separate document.
 * The meaning reviewer's calls share that day's reservation (one model closure)
 * and are counted with the writer's against MAX_MODEL_CALLS of the article
 * script, so a day never costs more than that ceiling.
 */
export const SOCIAL_EXPLAINER_CODEX_INVOCATION_LIMIT = 10;

/** Codex budget of the explainer article scripts (rolling seven days, idempotent per id). */
export function reserveSocialExplainerCodexInvocation(options = {}) {
  return reserveSocialCopyInvocation({
    ...options,
    limit: options.limit ?? SOCIAL_EXPLAINER_CODEX_INVOCATION_LIMIT,
    document: SOCIAL_EXPLAINER_CODEX_INVOCATION_DOCUMENT,
  });
}
