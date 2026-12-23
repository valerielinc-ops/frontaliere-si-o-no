/**
 * «Paga dopo»: the charge, once, after the application was sent.
 *
 * This is the code that takes real money, so the rule is: when in doubt, nothing is charged.
 *
 *  - An order is charged only if it is `on_submission` + `authorized` + `submissionStatus: 'submitted'` (so it
 *    holds for the robot, the e-mail, the extension and the panel), and nothing says the sending is not proven:
 *    `submittedVia: 'whatsapp'` or `'postal'` (the candidate sends it, we have no proof), an ambiguous send, a receipt that
 *    needs review, an unconfirmed submission. Those are `held` with the reason, visible to the panel.
 *  - Withdrawn, refunded, closed, archived or purged orders are never charged: `not_due`, card switched off.
 *  - One attempt = one SumUp checkout with its own reference (`<order>~charge~N`). SumUp answers HTTP 200 with
 *    `FAILED` for a declined card, and repeating the PUT on that checkout starts ANOTHER charge, so a PUT is
 *    only ever sent (a) after the checkout was read and found PENDING without transactions, (b) once, right
 *    after the durable marker `phase: 'putting'` was written, (c) under a lease taken in a transaction.
 *  - If the outcome of a PUT is not known (timeout, 5xx, a crash), no new attempt starts until the checkout
 *    shows PAID or FAILED. A PENDING that stays PENDING for a day is `held` for the owner: never retried blindly.
 *  - Three attempts in seven days (now, +2 days, +6 days), then `charge_failed`. The first decline opens
 *    a normal checkout and starts the fixed payment deadline used by the notification schedule.
 *
 * The card token, the SumUp customer id and the charge checkout ids live only in
 * `assisted_application_payment_secrets/{orderId}` (rules: `allow read, write: if false`) and in no log.
 */

import { FieldValue } from 'firebase-admin/firestore';
import { randomUUID } from 'node:crypto';
import {
  ASSISTED_APPLICATIONS_COLLECTION,
  ASSISTED_APPLICATION_PAYMENT_OPTIONS,
  ASSISTED_APPLICATION_PAYMENT_SECRETS_COLLECTION,
  hasUnpaidSubmissionDecline,
  unpaidWithdrawalBlocksPayment,
  PAY_LATER_DUNNING_DEADLINE_MS,
  DAILY_DUNNING_SCHEDULE,
  DAILY_DUNNING_OFFSETS_MS,
  startDailyDunning,
} from './assistedApplicationConstants.js';
import { buildAssistedApplicationEvent } from './assistedApplicationAudit.js';
import { isUnconfirmedSubmission, submissionRefFor } from './assistedApplicationSubmissionGuard.js';
import { sumUpChargeCheckoutReference } from './sumupCheckoutReference.js';
import * as sumupCore from './sumupAssistedApplicationCore.js';

import { expireUnpaidWithdrawalSend, markUnpaidWithdrawalDue, coordinateUnpaidWithdrawalPayment } from './assistedApplicationUnpaidWithdrawal.js';

export { PAY_LATER_DUNNING_DEADLINE_MS };

const DAY_MS = 24 * 60 * 60 * 1000;
/** Attempt N starts at `firstAttemptAt + offset[N-1]`: now, +2 days, +6 days. */
export const CHARGE_ATTEMPT_OFFSETS_MS = Object.freeze([0, 2 * DAY_MS, 6 * DAY_MS]);
export const CHARGE_MAX_ATTEMPTS = CHARGE_ATTEMPT_OFFSETS_MS.length;
export const CHARGE_LEASE_MS = 5 * 60 * 1000;
/** A charge whose outcome stays unknown this long goes to the owner. */
export const CHARGE_UNKNOWN_HOLD_AFTER_MS = DAY_MS;
const TRANSIENT_RETRY_BASE_MS = 15 * 60 * 1000;
const TRANSIENT_RETRY_MAX_MS = 6 * 60 * 60 * 1000;
export const CHARGE_TRANSIENT_MAX = 8;
const CARD_DEACTIVATION_MAX_ATTEMPTS = 5;
const FLOW_SETTLE_MS = 60 * 60 * 1000;
/** Orders read per query: generous, so orders that are only waiting (retry pause, receipt on its way) never hide the rest. */
const CYCLE_READ_LIMIT = 200;
/** The cap is on the CHARGES started in one cycle, not on the reads. */
export const CYCLE_MAX_CHARGES = 25;
const CYCLE_BUDGET_MS = 45_000;
const CURRENCY = 'EUR';

const { ON_SUBMISSION } = ASSISTED_APPLICATION_PAYMENT_OPTIONS;
const FINAL_CHARGE_STATUSES = new Set(['succeeded', 'failed', 'held', 'not_due']);

/** The SumUp calls, as one object so a test (and the setup module) can swap them. Resolved lazily on purpose. */
export const defaultSumUpClient = Object.freeze({
  createCustomer: (...args) => sumupCore.createSumUpCustomer(...args),
  createSetupCheckout: (...args) => sumupCore.createSumUpCardSetupCheckout(...args),
  createChargeCheckout: (...args) => sumupCore.createSumUpSavedCardChargeCheckout(...args),
  createPaymentCheckout: (...args) => sumupCore.createSumUpAssistedApplicationCheckout(...args),
  retrieveCheckout: (...args) => sumupCore.retrieveSumUpCheckout(...args),
  chargeWithSavedCard: (...args) => sumupCore.chargeSumUpCheckoutWithSavedCard(...args),
  deactivateCard: (...args) => sumupCore.deactivateSumUpPaymentInstrument(...args),
});

const orderRefFor = (db, orderId) => db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(String(orderId));
export const paymentSecretsRefFor = (db, orderId) => db.collection(ASSISTED_APPLICATION_PAYMENT_SECRETS_COLLECTION).doc(String(orderId));
const flowRefFor = (db, orderId) => orderRefFor(db, orderId).collection('automation').doc('flow');

function boundedCode(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 80) || 'unknown';
}

function millis(value) {
  if (!value) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.toDate === 'function') return value.toDate().getTime();
  if (typeof value._seconds === 'number') return value._seconds * 1000;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * What the candidate accepted: `paymentAuthorization.amountCents` in euro, as a positive integer. Never the
 * current price: whoever authorized 5.99 € pays 5.99 €, whatever the price is later. `null` when the consent
 * is missing or unusable (the order is then held, never charged).
 */
export function authorizedAmountCents(order) {
  const authorization = order?.paymentAuthorization;
  const amount = authorization?.amountCents;
  if (!Number.isSafeInteger(amount) || amount <= 0) return null;
  if (String(authorization?.currency || '').toUpperCase() !== CURRENCY) return null;
  return amount;
}

function amountCentsOf(checkout) {
  const amount = Number(checkout?.amount);
  return Number.isFinite(amount) ? Math.round(amount * 100) : null;
}

/** Why an order that never went out is closed for good (nothing will be charged), or '' while it is still open. */
export function unsentClosureReason(order) {
  if (order?.submissionStatus === 'withdrawn' || order?.withdrawnAt) return 'withdrawn';
  if (order?.submissionStatus === 'refunded') return 'refunded';
  if (order?.candidateStaleArchivedAt) return 'stale_archived';
  if (order?.retentionPurgedAt || order?.purgedAt || order?.purgingAt) return 'purged';
  if (['pending', 'succeeded', 'refunded'].includes(order?.refundStatus)) return 'refund';
  return '';
}

function latestSubmissionRecord(submission, flow) {
  const rounds = Object.keys(submission || {}).filter((key) => /^r\d+$/.test(key))
    .map((key) => Number(key.slice(1))).sort((a, b) => b - a);
  const round = Number(flow?.round) || rounds[0];
  return round ? submission?.[`r${round}`] || null : null;
}

/** Why the sending of a `submitted` order is not proven enough to charge for it, or ''. */
export function chargeHoldReason(order, flow, submission) {
  if (flow?.submittedVia === 'whatsapp') return 'submitted_via_whatsapp';
  // The candidate posts it themselves: we have no proof it left. The promise is «you pay once it is sent», so the panel decides.
  if (flow?.submittedVia === 'postal') return 'submitted_via_postal';
  if (flow?.ambiguousSubmit) return 'ambiguous_submit';
  if (order?.submissionReceiptStatus === 'needs_review') return 'receipt_needs_review';
  if (flow?.state && flow.state !== 'submitted') return 'flow_not_submitted';
  if (isUnconfirmedSubmission(latestSubmissionRecord(submission, flow))) return 'submission_unconfirmed';
  return '';
}

/**
 * The single decision about charging an order, pure. `charge` carries the attempt to run; `resolve` means an
 * attempt is already in flight (or its outcome is unknown) and must be read, never repeated.
 */
export function decideSubmissionCharge({ order, flow = null, submission = null, secrets = null, nowMs }) {
  if (!order || order.paymentOption !== ON_SUBMISSION) return { action: 'skip', reason: 'not_on_submission' };
  if (order.paymentStatus !== 'authorized' || order.chargePending !== true) return { action: 'skip', reason: 'not_pending' };
  if (unpaidWithdrawalBlocksPayment(order)) return { action: 'skip', reason: 'unpaid_withdrawal' };
  const closure = unsentClosureReason(order);
  if (closure && order.submissionStatus !== 'submitted') return { action: 'close', reason: closure };
  if (order.submissionStatus !== 'submitted') return { action: 'skip', reason: 'not_submitted' };
  // Sent and closed at once is a contradiction: the owner looks at it, nothing is charged.
  if (closure) return { action: 'hold', reason: `closed_${closure}` };
  // The owner's «Addebita» (releaseHeldCharge) answers exactly the holds about the PROOF of the sending: those she
  // read herself. The amount, the card, the checkout and the attempt count are checked below all the same.
  const hold = order.submissionCharge?.ownerApproved === true ? '' : chargeHoldReason(order, flow, submission);
  if (hold === 'flow_not_submitted') {
    // The order is marked sent first and its flow a moment later (owner marks it from the queue). The wait is
    // timed from the first cycle that saw it, never from `submittedAt`: that field is also written when the
    // candidate finishes uploading the CV, so it proves nothing about the sending.
    const since = Number(order.submissionCharge?.flowWaitSince) || 0;
    if (!since) return { action: 'wait', reason: 'flow_settling', startWait: true };
    if (nowMs - since < FLOW_SETTLE_MS) return { action: 'wait', reason: 'flow_settling' };
  }
  if (hold) return { action: 'hold', reason: hold };
  if (order.submissionReceiptStatus === 'pending') return { action: 'wait', reason: 'receipt_pending' };
  const charge = order.submissionCharge || {};
  if (FINAL_CHARGE_STATUSES.has(charge.status)) return { action: 'skip', reason: charge.status };
  // The amount is the one the candidate accepted; without it nothing is charged and nothing is read as paid.
  if (authorizedAmountCents(order) === null) return { action: 'hold', reason: 'authorization_missing' };
  if (charge.status === 'charging') {
    return Number(secrets?.charge?.leaseUntil) > nowMs
      ? { action: 'wait', reason: 'charge_in_progress' }
      : { action: 'resolve', reason: 'lease_expired' };
  }
  if (charge.status === 'unknown') return { action: 'resolve', reason: 'outcome_unknown' };
  if (Number(charge.dunning?.deadlineAt) <= nowMs || order.unpaidWithdrawal) return { action: 'skip', reason: 'unpaid_withdrawal' };
  const attempt = Number(charge.nextAttempt) || (Number(charge.attempt) || 0) + 1;
  if (attempt > CHARGE_MAX_ATTEMPTS) return { action: 'hold', reason: 'attempts_exhausted' };
  if (charge.status === 'retry_wait' && Number(charge.dueAt) > nowMs) return { action: 'wait', reason: 'retry_not_due' };
  return { action: 'charge', attempt };
}

function eventWrite(transaction, orderRef, eventId, eventType, details) {
  transaction.set(orderRef.collection('events').doc(eventId), buildAssistedApplicationEvent(eventType, details));
}

/** Pure: the order patch that makes a decision `held` (visible to the panel, never charged until the owner acts). */
function holdPatch(reason, nowMs, extra = {}) {
  return {
    chargePending: false,
    submissionCharge: { status: 'held', reason, heldAt: nowMs, dueAt: null, ...extra },
    updatedAt: FieldValue.serverTimestamp(),
  };
}

async function holdCharge({ db, orderId, reason, nowMs, attempt = null }) {
  const orderRef = orderRefFor(db, orderId);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(orderRef);
    const order = snapshot.exists ? snapshot.data() || {} : null;
    if (!order || order.chargePending !== true || FINAL_CHARGE_STATUSES.has(order.submissionCharge?.status)) return false;
    transaction.set(orderRef, holdPatch(reason, nowMs), { merge: true });
    eventWrite(transaction, orderRef, `charge-held-${Number(attempt) || Number(order.submissionCharge?.attempt) || 0}-${boundedCode(reason)}`, 'charge_held', {
      actorEmail: 'automation', reason, attempt: Number(attempt) || Number(order.submissionCharge?.attempt) || 0,
    });
    return true;
  });
}

/**
 * Close an order that went out of the funnel without ever being sent (or whose fee was paid at checkout after
 * all): nothing will be charged, the card is switched off. Idempotent, and never while a charge may be running.
 */
export async function closeUnsentCharge({ db, orderId, reason, nowMs = Date.now(), sumup = defaultSumUpClient }) {
  const orderRef = orderRefFor(db, orderId);
  const closed = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(orderRef);
    const order = snapshot.exists ? snapshot.data() || {} : null;
    if (!order || order.paymentOption !== ON_SUBMISSION || order.chargePending !== true) return false;
    const status = order.submissionCharge?.status;
    if (status === 'charging' || status === 'unknown') return false;
    // A sent order that is still authorized is a charge to make, never a closure (only an order paid some
    // other way, or one that never went out, closes here).
    if (order.paymentStatus === 'authorized' && order.submissionStatus === 'submitted') return false;
    transaction.set(orderRef, {
      chargePending: false,
      cardToDeactivate: true,
      submissionCharge: { status: 'not_due', reason, closedAt: nowMs, dueAt: null },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    eventWrite(transaction, orderRef, `charge-not-due-${boundedCode(reason)}`, 'charge_not_due', { actorEmail: 'automation', reason });
    return true;
  });
  if (closed) await deactivateSavedCard({ db, orderId, sumup, nowMs });
  return closed;
}

/**
 * Switch the saved card off at SumUp and forget its token. A failure here never matters for the money: the
 * order keeps `cardToDeactivate` and the cycle retries a few times.
 */
export async function deactivateSavedCard({ db, orderId, sumup = defaultSumUpClient, nowMs = Date.now() }) {
  const orderRef = orderRefFor(db, orderId);
  const secretsRef = paymentSecretsRefFor(db, orderId);
  const [orderSnapshot, secretsSnapshot] = await Promise.all([orderRef.get(), secretsRef.get()]);
  const order = orderSnapshot.exists ? orderSnapshot.data() || {} : null;
  if (!order || order.cardToDeactivate !== true) return { done: false, skipped: true };
  // The card stays while a charge may still use it.
  if (order.paymentStatus === 'authorized' && order.chargePending === true) return { done: false, skipped: true };
  const secrets = secretsSnapshot.exists ? secretsSnapshot.data() || {} : {};
  let off = !secrets.token;
  if (!off) {
    try {
      await sumup.deactivateCard({ customerId: secrets.customerId, token: secrets.token });
      off = true;
    } catch (error) {
      // 404: SumUp no longer has that card, which is what was asked.
      off = Number(error?.status) === 404;
    }
  }
  const attempts = (Number(secrets.cardDeactivationAttempts) || 0) + (off ? 0 : 1);
  if (off) {
    await secretsRef.set({ token: null, cardDeactivatedAt: nowMs, cardDeactivationAttempts: attempts }, { merge: true });
    await orderRef.set({ cardToDeactivate: false }, { merge: true });
    return { done: true };
  }
  await secretsRef.set({ cardDeactivationAttempts: attempts, cardDeactivationFailedAt: nowMs }, { merge: true });
  // After a few failures the token is left to expire with the mandate; the order stops asking.
  if (attempts >= CARD_DEACTIVATION_MAX_ATTEMPTS) await orderRef.set({ cardToDeactivate: false }, { merge: true });
  return { done: false, failed: true };
}

/** A charge that is due, running or whose outcome is unknown: the card and its token must stay. */
export function chargeIsOpen(order) {
  return order?.chargePending === true || ['charging', 'unknown'].includes(order?.submissionCharge?.status);
}

/**
 * Erase the card token, the SumUp customer and the charge ids of an order (`assisted_application_payment_secrets`):
 * with the order's retention purge and when the account is deleted. Never while a charge is due, running or
 * uncertain, and never before the card is switched off at SumUp (a failure there keeps the secrets for the next run).
 */
export async function purgePaymentSecrets({ db, orderId, sumup = defaultSumUpClient, nowMs = Date.now() }) {
  const orderRef = orderRefFor(db, orderId);
  const secretsRef = paymentSecretsRefFor(db, orderId);
  const [orderSnapshot, secretsSnapshot] = await Promise.all([orderRef.get(), secretsRef.get()]);
  if (!secretsSnapshot.exists) return { deleted: false, reason: 'none' };
  const order = orderSnapshot.exists ? orderSnapshot.data() || {} : null;
  const secrets = secretsSnapshot.data() || {};
  if ((order && chargeIsOpen(order)) || Number(secrets.charge?.leaseUntil) > nowMs) return { deleted: false, reason: 'charge_open' };
  if (secrets.token) {
    try {
      await sumup.deactivateCard({ customerId: secrets.customerId, token: secrets.token });
    } catch (error) {
      // 404: SumUp no longer has that card, which is what was asked.
      if (Number(error?.status) !== 404) return { deleted: false, reason: 'card_still_on' };
    }
  }
  await secretsRef.delete();
  if (order) await orderRef.set({ cardToDeactivate: false }, { merge: true });
  return { deleted: true };
}

/** A payment taken twice for one order (the immediate-payment checkout paid next to the card charge): flagged, never hidden. */
export async function flagDuplicatePayment({ db, orderId, source, checkoutId = '', transactionId = '', amountCents = null, nowMs = Date.now() }) {
  const orderRef = orderRefFor(db, orderId);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(orderRef);
    const order = snapshot.exists ? snapshot.data() || {} : null;
    if (!order) return false;
    const key = boundedCode(`${source}-${checkoutId || transactionId}`);
    if (order.duplicatePayment?.key === key) return false;
    transaction.set(orderRef, {
      duplicatePayment: {
        key, source, checkoutId: String(checkoutId || '').slice(0, 200) || null,
        transactionId: String(transactionId || '').slice(0, 200) || null, amountCents, detectedAt: nowMs,
      },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    eventWrite(transaction, orderRef, `duplicate-payment-${key}`.slice(0, 120), 'duplicate_payment_detected', {
      actorEmail: 'automation', source, amountCents,
    });
    return true;
  });
}

// ---------------------------------------------------------------------------------------------------------
// The owner's two decisions on a held charge (the panel: «Addebita» / «Non addebitare»)
// ---------------------------------------------------------------------------------------------------------

/**
 * Held for want of PROOF of the sending: the owner reads the evidence and may release the charge. Never a hold
 * about the amount, the card, the checkout or an outcome that may already have moved money: those are looked at on
 * the provider, not answered with a button.
 */
const OWNER_RELEASABLE_HOLD_REASONS = new Set([
  'submitted_via_whatsapp', 'submitted_via_postal', 'ambiguous_submit', 'receipt_needs_review',
  'flow_not_submitted', 'submission_unconfirmed', 'provider_unavailable',
]);

/** Whether the panel may offer «Addebita» (and the server accept it): sent, card registered, held for proof only. */
export function chargeReleasable(order) {
  return order?.paymentOption === ON_SUBMISSION && order.paymentStatus === 'authorized'
    && !order.unpaidWithdrawal && order.submissionStatus === 'submitted' && order.submissionCharge?.status === 'held'
    && OWNER_RELEASABLE_HOLD_REASONS.has(String(order.submissionCharge.reason || ''));
}

/**
 * «Addebita»: the owner releases a held charge of an application that went out. The order goes back to the charge
 * cycle (never charged here): same attempts, same lease, same checks, only the proof-of-sending holds are waived.
 * Idempotent: a charge that is no longer held is reported, not repeated. Never for an order that was not sent.
 */
export async function releaseHeldCharge({ db, orderId, actorEmail, nowMs = Date.now() }) {
  const orderRef = orderRefFor(db, orderId);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(orderRef);
    const order = snapshot.exists ? snapshot.data() || {} : null;
    if (!order) return { ok: false, error: 'order_not_found' };
    if (order.paymentOption !== ON_SUBMISSION) return { ok: false, error: 'not_pay_later' };
    if (order.submissionStatus !== 'submitted') return { ok: false, error: 'not_submitted' };
    if (order.submissionCharge?.status !== 'held') {
      return ['scheduled', 'charging', 'retry_wait', 'unknown', 'succeeded'].includes(order.submissionCharge?.status)
        ? { ok: true, already: true, status: order.submissionCharge.status }
        : { ok: false, error: 'charge_not_held' };
    }
    if (!chargeReleasable(order)) return { ok: false, error: 'charge_not_releasable' };
    transaction.set(orderRef, {
      chargePending: true,
      submissionCharge: {
        status: 'scheduled', reason: null, heldAt: null, dueAt: null, ownerApproved: true, ownerApprovedAt: nowMs,
        transientFailures: 0,
      },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    eventWrite(transaction, orderRef, `charge-released-${Number(order.submissionCharge.heldAt) || nowMs}`, 'charge_released', {
      actorEmail, reason: boundedCode(order.submissionCharge.reason),
    });
    return { ok: true, released: true };
  });
}

/**
 * «Non addebitare»: the owner closes a held charge for good. The order stays `authorized` with the charge `not_due`
 * (nothing will be taken, `canStartAssistedApplicationWork` refuses it) and the saved card is switched off.
 * Idempotent. Only a HELD charge: one that is running, waiting for a retry or of unknown outcome is not hers to close.
 */
export async function declineHeldCharge({ db, orderId, actorEmail, nowMs = Date.now(), sumup = defaultSumUpClient }) {
  const orderRef = orderRefFor(db, orderId);
  const result = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(orderRef);
    const order = snapshot.exists ? snapshot.data() || {} : null;
    if (!order) return { ok: false, error: 'order_not_found' };
    if (order.paymentOption !== ON_SUBMISSION) return { ok: false, error: 'not_pay_later' };
    if (order.paymentStatus !== 'authorized') return { ok: false, error: 'charge_not_held' };
    if (order.submissionCharge?.status === 'not_due') return { ok: true, already: true };
    if (order.submissionCharge?.status !== 'held') return { ok: false, error: 'charge_not_held' };
    transaction.set(orderRef, {
      chargePending: false,
      cardToDeactivate: true,
      submissionCharge: { status: 'not_due', reason: 'owner_declined', closedAt: nowMs, dueAt: null },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    eventWrite(transaction, orderRef, 'charge-not-due-owner_declined', 'charge_not_due', { actorEmail, reason: 'owner_declined' });
    return { ok: true, declined: true };
  });
  if (result.declined) await deactivateSavedCard({ db, orderId, sumup, nowMs });
  return result;
}

// ---------------------------------------------------------------------------------------------------------
// One attempt
// ---------------------------------------------------------------------------------------------------------

async function claimAttempt({ db, orderId, nowMs }) {
  const orderRef = orderRefFor(db, orderId);
  const secretsRef = paymentSecretsRefFor(db, orderId);
  const flowRef = flowRefFor(db, orderId);
  const submissionRef = submissionRefFor(db, orderId);
  return db.runTransaction(async (transaction) => {
    const [orderSnapshot, secretsSnapshot, flowSnapshot, submissionSnapshot] = await Promise.all([
      transaction.get(orderRef), transaction.get(secretsRef), transaction.get(flowRef), transaction.get(submissionRef),
    ]);
    const order = orderSnapshot.exists ? orderSnapshot.data() || {} : null;
    const secrets = secretsSnapshot.exists ? secretsSnapshot.data() || {} : null;
    const flow = flowSnapshot.exists ? flowSnapshot.data() || {} : null;
    const submission = submissionSnapshot.exists ? submissionSnapshot.data() || {} : null;
    const decision = decideSubmissionCharge({ order, flow, submission, secrets, nowMs });
    if (decision.startWait) {
      transaction.set(orderRef, { submissionCharge: { flowWaitSince: nowMs }, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
    if (decision.action !== 'charge') return decision;
    // The card must be the one this candidate registered for this order.
    if (!secrets?.token || !secrets.customerId || secrets.userId !== order.userId) {
      transaction.set(orderRef, holdPatch('card_missing', nowMs), { merge: true });
      eventWrite(transaction, orderRef, 'charge-held-0-card_missing', 'charge_held', { actorEmail: 'automation', reason: 'card_missing', attempt: 0 });
      return { action: 'hold', reason: 'card_missing', written: true };
    }
    const attempt = decision.attempt;
    const charge = order.submissionCharge || {};
    const leaseId = randomUUID();
    const reference = sumUpChargeCheckoutReference(orderId, attempt);
    transaction.set(orderRef, {
      submissionCharge: {
        status: 'charging', attempt, nextAttempt: null, dueAt: null, startedAt: nowMs, chargeInFlightAt: nowMs,
        firstAttemptAt: Number(charge.firstAttemptAt) || nowMs,
      },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    transaction.set(secretsRef, {
      charge: { attempt, reference, checkoutId: null, phase: 'creating', leaseId, leaseUntil: nowMs + CHARGE_LEASE_MS, startedAt: nowMs },
    }, { merge: true });
    return {
      action: 'charge', attempt, leaseId, reference, customerId: secrets.customerId, token: secrets.token,
      amountCents: authorizedAmountCents(order),
    };
  });
}

/** The durable marker «a PUT may now be on its way», written under the lease and before the PUT. */
async function armPut({ db, orderId, attempt, leaseId, checkoutId, nowMs }) {
  const orderRef = orderRefFor(db, orderId);
  const secretsRef = paymentSecretsRefFor(db, orderId);
  return db.runTransaction(async (transaction) => {
    const [orderSnapshot, secretsSnapshot] = await Promise.all([transaction.get(orderRef), transaction.get(secretsRef)]);
    const order = orderSnapshot.exists ? orderSnapshot.data() || {} : null;
    const charge = secretsSnapshot.exists ? secretsSnapshot.data()?.charge || {} : {};
    const mine = order && order.paymentOption === ON_SUBMISSION && order.paymentStatus === 'authorized'
      && order.chargePending === true && order.submissionStatus === 'submitted'
      && order.submissionCharge?.status === 'charging' && Number(order.submissionCharge?.attempt) === attempt
      && charge.leaseId === leaseId && Number(charge.attempt) === attempt && Number(charge.leaseUntil) > nowMs
      && charge.phase === 'creating' && !unsentClosureReason(order) && !order.unpaidWithdrawal;
    if (!mine) return false;
    transaction.set(secretsRef, { charge: { checkoutId, phase: 'putting', leaseUntil: nowMs + CHARGE_LEASE_MS } }, { merge: true });
    return true;
  });
}

/**
 * What a SumUp checkout says about one charge attempt:
 * `captured` (PAID, verified), `declined`, `pending` (not settled yet), `mismatch` (not ours or not the authorized amount).
 */
export function classifyChargeCheckout(checkout, { reference, checkoutId, amountCents }) {
  const status = String(checkout?.status || '').toUpperCase();
  if (checkoutId && checkout?.id && checkout.id !== checkoutId) return { kind: 'mismatch', code: 'checkout_id' };
  if (checkout?.checkout_reference && reference && checkout.checkout_reference !== reference) return { kind: 'mismatch', code: 'reference' };
  const amount = amountCentsOf(checkout);
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return { kind: 'mismatch', code: 'amount_unauthorized' };
  if (amount !== null && amount !== amountCents) return { kind: 'mismatch', code: 'amount' };
  if (checkout?.currency && String(checkout.currency).toUpperCase() !== CURRENCY) return { kind: 'mismatch', code: 'currency' };
  if (status === 'PAID') {
    const transaction = sumupCore.latestSumUpTransaction(checkout);
    return {
      kind: 'captured',
      transactionId: String(transaction?.id || checkout?.transaction_id || '').slice(0, 200) || null,
      transactionCode: String(transaction?.transaction_code || checkout?.transaction_code || '').slice(0, 200) || null,
    };
  }
  if (['FAILED', 'EXPIRED', 'CANCELLED'].includes(status)) return { kind: 'declined', code: `provider_${status.toLowerCase()}` };
  return { kind: 'pending', hasTransactions: Array.isArray(checkout?.transactions) && checkout.transactions.length > 0 };
}

/** Record one attempt's result (and only that attempt's). */
async function recordOutcome({ db, orderId, attempt, outcome, nowMs }) {
  const orderRef = orderRefFor(db, orderId);
  const secretsRef = paymentSecretsRefFor(db, orderId);
  return db.runTransaction(async (transaction) => {
    const [orderSnapshot, secretsSnapshot] = await Promise.all([transaction.get(orderRef), transaction.get(secretsRef)]);
    const order = orderSnapshot.exists ? orderSnapshot.data() || {} : null;
    const secrets = secretsSnapshot.exists ? secretsSnapshot.data() || {} : {};
    if (!order || order.paymentOption !== ON_SUBMISSION) return { recorded: false, reason: 'not_on_submission' };
    const charge = order.submissionCharge || {};
    const sameAttempt = Number(charge.attempt) === attempt && Number(secrets.charge?.attempt) === attempt;
    const ts = FieldValue.serverTimestamp();
    const clearLease = { charge: { leaseUntil: 0 } };

    if (outcome.kind === 'succeeded') {
      // The money moved. If the order is no longer `authorized` (the immediate-payment checkout was paid meanwhile) the
      // order is left as it is and the double payment is flagged for the owner instead.
      if (order.paymentStatus !== 'authorized' && order.unpaidWithdrawal?.status !== 'sending') {
        coordinateUnpaidWithdrawalPayment(transaction, orderRef, order, nowMs, null);
        transaction.set(orderRef, {
          sumupChargeCheckoutId: outcome.checkoutId || null,
          chargePending: false,
          cardToDeactivate: true,
          submissionCharge: { status: 'succeeded', attempt, chargedAt: nowMs, dueAt: null, nextAttempt: null, duplicate: true },
          duplicatePayment: {
            key: `charge_after_payment-${outcome.checkoutId || ''}`.slice(0, 120), source: 'charge_after_payment',
            checkoutId: outcome.checkoutId || null, transactionId: outcome.transactionId || null,
            amountCents: outcome.amountCents, detectedAt: nowMs,
          },
          updatedAt: ts,
        }, { merge: true });
        transaction.set(secretsRef, { charge: { phase: 'done', leaseUntil: 0 } }, { merge: true });
        eventWrite(transaction, orderRef, `duplicate-payment-charge-${attempt}`, 'duplicate_payment_detected', {
          actorEmail: 'automation', source: 'charge_after_payment', amountCents: outcome.amountCents,
        });
        return { recorded: true, status: 'succeeded', duplicate: true };
      }
      const payment = {
        paymentStatus: 'paid',
        paidAt: ts,
        amountTotal: outcome.amountCents,
        expectedAmountCents: outcome.amountCents,
        currency: 'eur',
        paymentFailureReason: null,
        sumupTransactionId: outcome.transactionId || null,
        sumupTransactionCode: outcome.transactionCode || null,
        sumupChargeCheckoutId: outcome.checkoutId || null,
        chargePending: false,
        cardToDeactivate: true,
        submissionCharge: { status: 'succeeded', attempt, chargedAt: nowMs, dueAt: null, nextAttempt: null, lastError: null,
          ...(charge.dunning && order.unpaidWithdrawal?.status !== 'sent' ? { dunning: { closedAt: nowMs, closeReason: 'automatic_payment' } } : {}) },
        updatedAt: ts,
      };
      const { held } = coordinateUnpaidWithdrawalPayment(transaction, orderRef, order, nowMs, payment);
      if (!held) transaction.set(orderRef, payment, { merge: true });
      transaction.set(secretsRef, { charge: { phase: 'done', leaseUntil: 0 } }, { merge: true });
      eventWrite(transaction, orderRef, `charge-succeeded-${attempt}`, 'charge_succeeded', {
        actorEmail: 'automation', attempt, amountCents: outcome.amountCents,
      });
      return { recorded: true, status: held ? 'held' : 'succeeded' };
    }

    if (order.paymentStatus !== 'authorized' && order.chargePending === true && sameAttempt) {
      // The fee was paid some other way while this attempt ran, and the attempt did not take money.
      transaction.set(orderRef, {
        chargePending: false,
        cardToDeactivate: true,
        submissionCharge: { status: 'not_due', reason: 'payment_settled_otherwise', closedAt: nowMs, dueAt: null },
        updatedAt: ts,
      }, { merge: true });
      transaction.set(secretsRef, { charge: clearLease.charge }, { merge: true });
      return { recorded: true, status: 'not_due' };
    }
    if (!sameAttempt || order.paymentStatus !== 'authorized' || order.chargePending !== true) {
      return { recorded: false, reason: 'stale_attempt' };
    }

    if (outcome.kind === 'declined') {
      const dunning = charge.dunning || startDailyDunning(nowMs);
      const lastError = boundedCode(outcome.code);
      if (attempt >= CHARGE_MAX_ATTEMPTS) {
        // chargePending stays true until the checkout of the order page exists (ensureFallbackPaymentCheckout).
        transaction.set(orderRef, {
          paymentStatus: 'charge_failed',
          chargePending: !charge.fallbackCheckoutAt,
          cardToDeactivate: true,
          submissionCharge: { status: 'failed', dunning, attempt, lastError, dueAt: null, nextAttempt: null, failedAt: nowMs },
          updatedAt: ts,
        }, { merge: true });
        transaction.set(secretsRef, { charge: { phase: 'failed', ...clearLease.charge } }, { merge: true });
        eventWrite(transaction, orderRef, 'charge-failed', 'charge_failed', { actorEmail: 'automation', attempt, lastError });
        return { recorded: true, status: 'failed' };
      }
      const daily = dunning.schedule === DAILY_DUNNING_SCHEDULE;
      const offsets = daily ? DAILY_DUNNING_OFFSETS_MS : CHARGE_ATTEMPT_OFFSETS_MS;
      const firstAttemptAt = daily ? dunning.startedAt : Number(charge.firstAttemptAt) || nowMs;
      const dueAt = Math.max(nowMs, firstAttemptAt + offsets[attempt]);
      transaction.set(orderRef, {
        submissionCharge: { status: 'retry_wait', dunning, attempt, nextAttempt: attempt + 1, dueAt, lastError, unknownSince: null },
        updatedAt: ts,
      }, { merge: true });
      transaction.set(secretsRef, { charge: { phase: 'failed', ...clearLease.charge } }, { merge: true });
      eventWrite(transaction, orderRef, `charge-attempt-failed-${attempt}`, 'charge_attempt_failed', { actorEmail: 'automation', attempt, lastError });
      return { recorded: true, status: 'retry_wait' };
    }

    if (outcome.kind === 'unknown') {
      const since = Number(charge.unknownSince) || nowMs;
      if (nowMs - since >= CHARGE_UNKNOWN_HOLD_AFTER_MS) {
        transaction.set(orderRef, holdPatch('charge_outcome_unknown', nowMs, { attempt, lastError: boundedCode(outcome.code) }), { merge: true });
        transaction.set(secretsRef, { charge: clearLease.charge }, { merge: true });
        eventWrite(transaction, orderRef, `charge-held-${attempt}-charge_outcome_unknown`, 'charge_held', {
          actorEmail: 'automation', reason: 'charge_outcome_unknown', attempt,
        });
        return { recorded: true, status: 'held' };
      }
      transaction.set(orderRef, {
        submissionCharge: { status: 'unknown', attempt, lastError: boundedCode(outcome.code), unknownSince: since },
        updatedAt: ts,
      }, { merge: true });
      transaction.set(secretsRef, { charge: clearLease.charge }, { merge: true });
      return { recorded: true, status: 'unknown' };
    }

    if (outcome.kind === 'transient') {
      // Certain that nothing was charged (the PUT was never sent, or SumUp refused it before processing):
      // the same attempt number and checkout reference come back later, with a growing pause.
      const failures = (Number(charge.transientFailures) || 0) + 1;
      if (failures > CHARGE_TRANSIENT_MAX) {
        transaction.set(orderRef, holdPatch('provider_unavailable', nowMs, { attempt, lastError: boundedCode(outcome.code) }), { merge: true });
        transaction.set(secretsRef, { charge: { phase: 'creating', ...clearLease.charge } }, { merge: true });
        eventWrite(transaction, orderRef, `charge-held-${attempt}-provider_unavailable`, 'charge_held', {
          actorEmail: 'automation', reason: 'provider_unavailable', attempt,
        });
        return { recorded: true, status: 'held' };
      }
      const pause = Math.min(TRANSIENT_RETRY_MAX_MS, TRANSIENT_RETRY_BASE_MS * 2 ** (failures - 1));
      transaction.set(orderRef, {
        submissionCharge: {
          status: 'retry_wait', attempt: attempt - 1, nextAttempt: attempt, dueAt: nowMs + pause,
          lastError: boundedCode(outcome.code), transientFailures: failures,
        },
        updatedAt: ts,
      }, { merge: true });
      transaction.set(secretsRef, { charge: { phase: 'creating', ...clearLease.charge } }, { merge: true });
      return { recorded: true, status: 'retry_wait' };
    }

    // hold: something does not add up (amount, reference, state): the owner looks at it, nothing is repeated.
    transaction.set(orderRef, holdPatch(outcome.reason || 'charge_check_failed', nowMs, { attempt, lastError: boundedCode(outcome.code) }), { merge: true });
    transaction.set(secretsRef, { charge: clearLease.charge }, { merge: true });
    eventWrite(transaction, orderRef, `charge-held-${attempt}-${boundedCode(outcome.reason)}`, 'charge_held', {
      actorEmail: 'automation', reason: outcome.reason || 'charge_check_failed', attempt,
    });
    return { recorded: true, status: 'held' };
  });
}

async function readCheckoutQuietly(sumup, checkoutId) {
  try {
    return await sumup.retrieveCheckout(checkoutId);
  } catch {
    return null;
  }
}

/** The success outcome from a verified `paid` classification. */
function succeededOutcome(classified, checkoutId) {
  return { kind: 'succeeded', transactionId: classified.transactionId, transactionCode: classified.transactionCode, checkoutId };
}

/** Run one attempt: claim, create the checkout, read it, arm, PUT once, record. Returns the recorded status. */
async function runAttempt({ db, orderId, claim, sumup, nowMs }) {
  const { attempt, reference, leaseId, customerId, token, amountCents } = claim;
  const record = (outcome) => recordOutcome({ db, orderId, attempt, outcome: { ...outcome, amountCents }, nowMs: Date.now() });

  let checkoutId;
  try {
    const created = await sumup.createChargeCheckout({
      checkoutReference: reference, customerId, amountCents,
    });
    checkoutId = String(created?.id || '');
  } catch (error) {
    // Nothing was ever sent to charge: a pause, the same attempt later.
    return record({ kind: 'transient', code: `create_${boundedCode(error?.status ?? error?.name)}` });
  }
  if (!checkoutId) return record({ kind: 'transient', code: 'create_no_id' });

  // Read before charging: only a PENDING checkout without transactions may be charged.
  const before = await readCheckoutQuietly(sumup, checkoutId);
  if (!before) return record({ kind: 'transient', code: 'read_failed' });
  const seen = classifyChargeCheckout(before, { reference, checkoutId, amountCents });
  if (seen.kind === 'captured') return record(succeededOutcome(seen, checkoutId));
  if (seen.kind === 'mismatch') return record({ kind: 'hold', reason: 'checkout_mismatch', code: seen.code });
  if (seen.kind !== 'pending' || seen.hasTransactions) {
    // A checkout we just made is not supposed to have a history: do not touch it.
    return record({ kind: 'hold', reason: 'unexpected_checkout_state', code: seen.kind });
  }

  const armed = await armPut({ db, orderId, attempt, leaseId, checkoutId, nowMs: Date.now() });
  if (!armed) return { recorded: false, status: 'lease_lost' };

  let response;
  try {
    response = await sumup.chargeWithSavedCard({ checkoutId, token, customerId });
  } catch (error) {
    const status = Number(error?.status);
    if (status === 409) {
      // «already processed»: the checkout is the truth.
      return settleFromCheckout({ checkoutId, reference, amountCents, sumup, record });
    }
    if (status === 429) return record({ kind: 'transient', code: 'rate_limited' });
    if (status >= 400 && status < 500 && status !== 408) {
      // SumUp refused the request itself (a card that is simply declined comes back as HTTP 200 + FAILED), so
      // no charge was made and the candidate's card is not at fault: the owner looks, nothing is repeated.
      return record({ kind: 'hold', reason: `provider_rejected_${status}`, code: `http_${status}` });
    }
    // Timeout, 5xx, network: the charge may or may not have gone through.
    return settleFromCheckout({ checkoutId, reference, amountCents, sumup, record });
  }

  const result = classifyChargeCheckout(response, { reference, checkoutId, amountCents });
  if (result.kind === 'captured') {
    // Prefer the authoritative checkout (reference, amount, transactions) when it can be read.
    const confirmed = await readCheckoutQuietly(sumup, checkoutId);
    const verified = confirmed ? classifyChargeCheckout(confirmed, { reference, checkoutId, amountCents }) : result;
    if (verified.kind === 'captured') return record(succeededOutcome(verified.transactionId ? verified : result, checkoutId));
    if (verified.kind === 'mismatch') return record({ kind: 'hold', reason: 'charge_amount_mismatch', code: verified.code });
    return record({ kind: 'unknown', code: 'paid_not_confirmed' });
  }
  if (result.kind === 'declined') return record({ kind: 'declined', code: result.code });
  if (result.kind === 'mismatch') return record({ kind: 'hold', reason: 'charge_amount_mismatch', code: result.code });
  return record({ kind: 'unknown', code: 'charge_pending' });
}

async function settleFromCheckout({ checkoutId, reference, amountCents, sumup, record }) {
  const checkout = await readCheckoutQuietly(sumup, checkoutId);
  if (!checkout) return record({ kind: 'unknown', code: 'outcome_unreadable' });
  const classified = classifyChargeCheckout(checkout, { reference, checkoutId, amountCents });
  if (classified.kind === 'captured') return record(succeededOutcome(classified, checkoutId));
  if (classified.kind === 'declined') return record({ kind: 'declined', code: classified.code });
  if (classified.kind === 'mismatch') return record({ kind: 'hold', reason: 'charge_amount_mismatch', code: classified.code });
  return record({ kind: 'unknown', code: 'charge_pending' });
}

/** An attempt that was in flight (lease expired) or whose outcome is unknown: read it, never repeat it. */
async function resolveInFlight({ db, orderId, sumup, nowMs }) {
  const orderRef = orderRefFor(db, orderId);
  const [orderSnapshot, secretsSnapshot] = await Promise.all([orderRef.get(), paymentSecretsRefFor(db, orderId).get()]);
  const order = orderSnapshot.exists ? orderSnapshot.data() || {} : null;
  const charge = secretsSnapshot.exists ? secretsSnapshot.data()?.charge || null : null;
  const attempt = Number(order?.submissionCharge?.attempt) || 0;
  if (!order || !charge || Number(charge.attempt) !== attempt || !attempt) {
    await holdCharge({ db, orderId, reason: 'charge_state_inconsistent', nowMs, attempt });
    return { status: 'held' };
  }
  const amountCents = authorizedAmountCents(order);
  if (amountCents === null) {
    await holdCharge({ db, orderId, reason: 'authorization_missing', nowMs, attempt });
    return { status: 'held' };
  }
  const record = (outcome) => recordOutcome({ db, orderId, attempt, outcome: { ...outcome, amountCents }, nowMs });
  if (charge.phase === 'creating') {
    // No PUT was ever armed: nothing can have been charged. Same attempt, again.
    return record({ kind: 'transient', code: 'lease_expired_before_put' });
  }
  if (charge.phase !== 'putting' || !charge.checkoutId) {
    await holdCharge({ db, orderId, reason: 'charge_state_inconsistent', nowMs, attempt });
    return { status: 'held' };
  }
  return settleFromCheckout({ checkoutId: charge.checkoutId, reference: charge.reference, amountCents, sumup, record });
}

// ---------------------------------------------------------------------------------------------------------
// After a final failure: the normal payment
// ---------------------------------------------------------------------------------------------------------

/**
 * A declined charge exposes a normal checkout for the authorized amount, payable from the order page. The reference is deterministic (`checkoutAttempt + 1`), so a crash between creating and publishing
 * finds the same checkout again.
 */
export async function ensureFallbackPaymentCheckout({ db, orderId, sumup = defaultSumUpClient, nowMs = Date.now() }) {
  const orderRef = orderRefFor(db, orderId);
  const snapshot = await orderRef.get();
  const order = snapshot.exists ? snapshot.data() || {} : null;
  if (!hasUnpaidSubmissionDecline(order)) {
    return { created: false, skipped: true };
  }
  if (!order.submissionCharge?.dunning) {
    await db.runTransaction(async (transaction) => {
      const current = (await transaction.get(orderRef)).data();
      if (!hasUnpaidSubmissionDecline(current) || current.submissionCharge?.dunning) return;
      const charge = current.submissionCharge;
      const offset = DAILY_DUNNING_OFFSETS_MS[charge?.attempt];
      transaction.set(orderRef, {
        submissionCharge: {
          dunning: startDailyDunning(nowMs),
          ...(charge?.status === 'retry_wait' && offset > 0 ? { dueAt: nowMs + offset } : {}),
        },
      }, { merge: true });
    });
  }
  if (order.submissionCharge?.fallbackCheckoutAt || order.chargePending !== true) {
    return { created: false, skipped: true };
  }
  const amountCents = authorizedAmountCents(order);
  if (amountCents === null) return { created: false, error: 'authorization_missing' };
  const attempt = Math.max(1, Number(order.checkoutAttempt) || 1) + 1;
  let checkout;
  try {
    checkout = await sumup.createPaymentCheckout({
      orderId,
      redirectUrl: typeof order.orderPageUrl === 'string' && order.orderPageUrl.startsWith('https://') ? order.orderPageUrl : undefined,
      checkoutAttempt: attempt,
      amountCents,
    });
  } catch {
    return { created: false, error: 'fallback_checkout_failed' };
  }
  const checkoutId = String(checkout?.id || '');
  if (!checkoutId) return { created: false, error: 'fallback_checkout_failed' };
  const published = await db.runTransaction(async (transaction) => {
    const current = await transaction.get(orderRef);
    const data = current.exists ? current.data() || {} : null;
    if (!hasUnpaidSubmissionDecline(data) || unpaidWithdrawalBlocksPayment(data) || data.chargePending !== true
      || (Number(data.checkoutAttempt) || 1) + 1 !== attempt) return false;
    transaction.set(orderRef, {
      paymentProvider: 'sumup',
      sumupCheckoutId: checkoutId,
      checkoutAttempt: attempt,
      checkoutSessionStatus: 'open',
      checkoutExpiresAt: null,
      expectedAmountCents: amountCents,
      chargePending: data.paymentStatus !== 'charge_failed',
      submissionCharge: { fallbackCheckoutAt: nowMs },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return true;
  });
  return { created: published };
}

// ---------------------------------------------------------------------------------------------------------
// The cycle
// ---------------------------------------------------------------------------------------------------------

async function chargeOne({ db, orderId, sumup, nowMs, summary }) {
  const claim = await claimAttempt({ db, orderId, nowMs });
  switch (claim.action) {
    case 'charge': {
      summary.attempted += 1;
      const result = await runAttempt({ db, orderId, claim, sumup, nowMs });
      if (result?.status === 'succeeded') summary.charged += 1;
      else if (result?.status === 'failed') summary.failedFinal += 1;
      else if (result?.status === 'retry_wait') summary.retryScheduled += 1;
      else if (result?.status === 'held') summary.held += 1;
      else if (result?.status === 'unknown') summary.unknown += 1;
      return result;
    }
    case 'resolve': {
      summary.resolved += 1;
      const result = await resolveInFlight({ db, orderId, sumup, nowMs });
      if (result?.status === 'succeeded') summary.charged += 1;
      else if (result?.status === 'failed') summary.failedFinal += 1;
      else if (result?.status === 'held') summary.held += 1;
      return result;
    }
    case 'hold':
      if (!claim.written) await holdCharge({ db, orderId, reason: claim.reason, nowMs });
      summary.held += 1;
      return { status: 'held' };
    case 'close':
      if (await closeUnsentCharge({ db, orderId, reason: claim.reason, nowMs, sumup })) summary.closed += 1;
      return { status: 'closed' };
    default:
      summary.waiting += 1;
      return { status: claim.action };
  }
}

async function followUp({ db, orderId, sumup, nowMs, summary }) {
  const fallback = await ensureFallbackPaymentCheckout({ db, orderId, sumup, nowMs });
  if (fallback.created) summary.fallbackCheckouts += 1;
  const settled = await deactivateSavedCard({ db, orderId, sumup, nowMs });
  if (settled.done) summary.cardsOff += 1;
}

/**
 * The periodic effect (assistedApplicationAutomation.js, next to the refunds): charge the orders that went out,
 * close the ones that never will, switch off cards, give a failed charge its normal checkout. Idempotent, each
 * order under its own lease; one failing order never stops the rest. The Remote Config switch is NOT read here:
 * switching it off stops new card registrations only, orders already authorized are charged all the same.
 */
export async function runSubmissionChargeCycle({ db, sumup = defaultSumUpClient, nowMs = Date.now(), budgetMs = CYCLE_BUDGET_MS, clock = Date.now, maxCharges = CYCLE_MAX_CHARGES } = {}) {
  const summary = {
    attempted: 0, charged: 0, failedFinal: 0, retryScheduled: 0, unknown: 0, held: 0, closed: 0, resolved: 0,
    waiting: 0, cardsOff: 0, fallbackCheckouts: 0, errors: 0,
  };
  const startedAt = clock();
  const collection = db.collection(ASSISTED_APPLICATIONS_COLLECTION);
  const read = async (query) => (await query.limit(CYCLE_READ_LIMIT).get()).docs || [];
  let candidates;
  try {
    const [sent, ended, settledOtherwise, failed] = await Promise.all([
      read(collection.where('chargePending', '==', true).where('submissionStatus', '==', 'submitted')),
      read(collection.where('chargePending', '==', true).where('submissionStatus', 'in', ['withdrawn', 'refunded'])),
      read(collection.where('chargePending', '==', true).where('paymentStatus', 'in', ['paid', 'refunded', 'failed'])),
      read(collection.where('chargePending', '==', true).where('paymentStatus', '==', 'charge_failed')),
    ]);
    const expired = [];
    const deadlines = collection.where('submissionCharge.dunning.deadlineAt', '<=', nowMs);
    let page = await read(deadlines);
    while (page.length) {
      expired.push(...page.filter(doc => {
        const order = doc.data();
        return ['claimed', 'sending'].includes(order.unpaidWithdrawal?.status) || (!order.unpaidWithdrawal && hasUnpaidSubmissionDecline(order));
      }));
      if (page.length < CYCLE_READ_LIMIT || expired.length >= CYCLE_READ_LIMIT) break;
      page = await read(deadlines.startAfter(page.at(-1)));
    }
    candidates = [...new Map([...expired, ...sent, ...ended, ...settledOtherwise, ...failed].map(doc => [doc.id, doc])).values()];
  } catch (error) {
    summary.errors += 1;
    console.error('[assistedApplicationSubmissionCharge] query failed', error instanceof Error ? error.message : String(error));
    return summary;
  }
  const toSwitchOff = [];
  try {
    toSwitchOff.push(...await read(collection.where('cardToDeactivate', '==', true)));
  } catch (error) {
    summary.errors += 1;
    console.error('[assistedApplicationSubmissionCharge] card query failed', error instanceof Error ? error.message : String(error));
  }

  for (const doc of candidates) {
    if (clock() - startedAt > budgetMs || summary.attempted >= maxCharges) break;
    try {
      const order = doc.data() || {};
      if (['claimed', 'sending'].includes(order.unpaidWithdrawal?.status)) {
        await expireUnpaidWithdrawalSend({ db, orderId: doc.id, nowMs });
        continue;
      }
      if (!order.unpaidWithdrawal && Number(order.submissionCharge?.dunning?.deadlineAt) <= nowMs && hasUnpaidSubmissionDecline(order)) {
        if (['charging', 'unknown'].includes(order.submissionCharge?.status)) {
          const leased = Number((await paymentSecretsRefFor(db, doc.id).get()).data()?.charge?.leaseUntil) > nowMs;
          if (leased) continue;
          await resolveInFlight({ db, orderId: doc.id, sumup, nowMs });
        }
        await markUnpaidWithdrawalDue({ db, orderId: doc.id, nowMs });
        continue;
      }
      if (order.unpaidWithdrawal && order.paymentStatus !== 'paid') continue;
      if (order.paymentStatus === 'charge_failed') {
        await followUp({ db, orderId: doc.id, sumup, nowMs, summary });
      } else if (['paid', 'refunded', 'failed'].includes(order.paymentStatus)) {
        // The fee was paid some other way (or the order ended otherwise): nothing is due, the card goes off.
        // An attempt still in flight is read first: if it took money, that is a double payment to flag.
        const inFlight = ['charging', 'unknown'].includes(order.submissionCharge?.status);
        const leased = inFlight && Number((await paymentSecretsRefFor(db, doc.id).get()).data()?.charge?.leaseUntil) > nowMs;
        if (inFlight && !leased) await resolveInFlight({ db, orderId: doc.id, sumup, nowMs });
        if (await closeUnsentCharge({ db, orderId: doc.id, reason: 'payment_settled_otherwise', nowMs, sumup })) summary.closed += 1;
      } else {
        if (hasUnpaidSubmissionDecline(order)) {
          await followUp({ db, orderId: doc.id, sumup, nowMs, summary });
          // Refresh the retry time after starting dunning for a pre-existing decline.
          if (order.submissionCharge?.status === 'retry_wait' && !order.submissionCharge.dunning) continue;
        }
        const result = await chargeOne({ db, orderId: doc.id, sumup, nowMs, summary });
        if (['succeeded', 'failed', 'retry_wait'].includes(result?.status)) await followUp({ db, orderId: doc.id, sumup, nowMs, summary });
      }
    } catch (error) {
      summary.errors += 1;
      console.error('[assistedApplicationSubmissionCharge] order failed', doc.id, error instanceof Error ? error.name : 'error');
    }
  }
  for (const doc of toSwitchOff) {
    if (clock() - startedAt > budgetMs) break;
    try {
      const result = await deactivateSavedCard({ db, orderId: doc.id, sumup, nowMs });
      if (result.done) summary.cardsOff += 1;
    } catch (error) {
      summary.errors += 1;
      console.error('[assistedApplicationSubmissionCharge] card switch-off failed', doc.id, error instanceof Error ? error.name : 'error');
    }
  }
  if (summary.attempted || summary.charged || summary.failedFinal || summary.held || summary.closed || summary.resolved
    || summary.cardsOff || summary.fallbackCheckouts || summary.errors) {
    console.log('[assistedApplicationSubmissionCharge]', JSON.stringify(summary));
  }
  return summary;
}

export { millis as chargeTimestampMillis };
