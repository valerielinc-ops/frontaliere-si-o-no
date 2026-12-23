/** SumUp references are unique per merchant; expired checkouts need a new one.
 * First attempts keep their historical entity id. A reserved renewal attempt
 * is deterministic so retrying a crashed creator still finds the same checkout.
 *
 * «Paga dopo» adds two more kinds on the same order id: `~setup~N` (the 0 € card registration) and `~charge~N`
 * (the «paga dopo» charge on the saved card), each numbered per attempt. A reference tells both the order and the
 * kind, so a setup or charge checkout can never be read as the order's own payment checkout.
 */
const RENEWAL_MARKER = '~sumup~';
const SETUP_MARKER = '~setup~';
const CHARGE_MARKER = '~charge~';
const ALL_MARKERS = [RENEWAL_MARKER, SETUP_MARKER, CHARGE_MARKER];

export const SUMUP_REFERENCE_KINDS = Object.freeze({ PAYMENT: 'payment', SETUP: 'setup', CHARGE: 'charge' });

function validAttempt(value) {
  const attempt = Number(value);
  return Number.isSafeInteger(attempt) && attempt >= 1 ? attempt : 0;
}

function bounded(reference) {
  if (!(reference.length <= 64)) throw new Error('sumup_checkout_reference_invalid');
  return reference;
}

function validEntityId(entityId) {
  const id = String(entityId ?? '').trim();
  if (!id || ALL_MARKERS.some((marker) => id.includes(marker))) throw new Error('sumup_checkout_reference_invalid');
  return id;
}

export function sumUpCheckoutReference(entityId, checkoutAttempt = 1) {
  const id = validEntityId(entityId);
  const attempt = validAttempt(checkoutAttempt);
  if (!attempt) throw new Error('sumup_checkout_reference_invalid');
  return bounded(attempt === 1 ? id : `${id}${RENEWAL_MARKER}${attempt}`);
}

/** Reference of the 0 € card registration of an order, numbered from 1. */
export function sumUpSetupCheckoutReference(orderId, setupAttempt = 1) {
  const id = validEntityId(orderId);
  const attempt = validAttempt(setupAttempt);
  if (!attempt) throw new Error('sumup_checkout_reference_invalid');
  return bounded(`${id}${SETUP_MARKER}${attempt}`);
}

/** Reference of one charge attempt on the saved card of an order, numbered from 1. */
export function sumUpChargeCheckoutReference(orderId, chargeAttempt = 1) {
  const id = validEntityId(orderId);
  const attempt = validAttempt(chargeAttempt);
  if (!attempt) throw new Error('sumup_checkout_reference_invalid');
  return bounded(`${id}${CHARGE_MARKER}${attempt}`);
}

/**
 * The order (entity) and the kind a reference belongs to, or null for anything that is not one of ours.
 * `attempt` is the attempt number of the kind (1 for an unmarked payment reference).
 */
export function parseSumUpCheckoutReference(reference) {
  if (typeof reference !== 'string' || !reference || reference.length > 64 || reference.trim() !== reference) return null;
  const found = ALL_MARKERS.filter((marker) => reference.includes(marker));
  if (found.length === 0) return { entityId: reference, kind: SUMUP_REFERENCE_KINDS.PAYMENT, attempt: 1 };
  if (found.length > 1) return null;
  const marker = found[0];
  const markerAt = reference.indexOf(marker);
  const entityId = reference.slice(0, markerAt);
  const rawAttempt = reference.slice(markerAt + marker.length);
  const attempt = Number(rawAttempt);
  const minimum = marker === RENEWAL_MARKER ? 2 : 1;
  if (!entityId || !Number.isSafeInteger(attempt) || attempt < minimum || String(attempt) !== rawAttempt) return null;
  const kind = marker === SETUP_MARKER
    ? SUMUP_REFERENCE_KINDS.SETUP
    : marker === CHARGE_MARKER ? SUMUP_REFERENCE_KINDS.CHARGE : SUMUP_REFERENCE_KINDS.PAYMENT;
  return { entityId, kind, attempt };
}

/** The order a reference belongs to, whatever its kind (the kind is `parseSumUpCheckoutReference(...).kind`). */
export function sumUpCheckoutEntityId(reference) {
  return parseSumUpCheckoutReference(reference)?.entityId || '';
}

/** True only for the order's own payment checkout (first attempt or renewal), never for a setup or a charge. */
export function matchesSumUpCheckoutReference(reference, entityId) {
  const parsed = parseSumUpCheckoutReference(reference);
  return Boolean(entityId) && parsed?.kind === SUMUP_REFERENCE_KINDS.PAYMENT && parsed.entityId === entityId;
}

/** True when the reference is the given kind of checkout of exactly this order. */
export function matchesSumUpCheckoutReferenceKind(reference, entityId, kind) {
  const parsed = parseSumUpCheckoutReference(reference);
  return Boolean(entityId) && parsed?.kind === kind && parsed.entityId === entityId;
}
