import { hasUnpaidSubmissionDecline, unpaidWithdrawalBlocksPayment } from './assistedApplicationConstants.js';
/**
 * Automated recovery of assisted-application checkouts left in `pending`.
 *
 * This is an operational workflow, not a newsletter campaign. It reads the
 * pending ledger server-side, groups eligible orders by Firebase user, checks
 * the payment provider and the public job before every send, renews an
 * explicitly expired checkout, then sends one idempotent digest per user.
 */

import { matchesSumUpCheckoutReference, parseSumUpCheckoutReference, SUMUP_REFERENCE_KINDS } from './sumupCheckoutReference.js';
import { FieldValue } from 'firebase-admin/firestore';
import { createHash } from 'node:crypto';
import { db as defaultDb, getStripe, verifyCaller } from './stripePublisherCore.js';
import {
  ASSISTED_APPLICATIONS_COLLECTION,
  ASSISTED_APPLICATION_PAYMENT_RECOVERY_COLLECTION,
  ASSISTED_APPLICATION_CHECKOUT_INITIATIONS,
  assistedApplicationExpectedAmountCents,
  assistedApplicationQuotedAmountCents,
} from './assistedApplicationConstants.js';
import {
  ASSISTED_APPLICATION_CURRENCY,
  ASSISTED_APPLICATION_PRODUCT,
  handleAssistedApplicationWebhookEvent,
} from './assistedApplicationCheckout.js';
import {
  createSumUpAssistedApplicationCheckout,
  retrieveSumUpCheckout,
  SUMUP_PAYMENT_PROVIDER,
} from './sumupAssistedApplicationCore.js';
import { applyAssistedApplicationSumUpCheckout } from './assistedApplicationSumupWebhook.js';
import { postingClosedForOrder } from './assistedApplicationAutomation.js';
import { postingClosedForSale } from './assistedApplicationSaleCheck.js';
import { isCrossChannelStop } from './lib/emailSuppression.js';
import {
  buildOrderPageUrl,
  customerEmailFor,
  paymentRecoveryDigestId,
  sendPendingPaymentDigest,
} from './assistedApplicationNotifications.js';

export const PAYMENT_RECOVERY_INITIAL_DELAY_MS = 2 * 60 * 60 * 1000;
export const PAYMENT_RECOVERY_FOLLOWUP_DELAY_MS = 48 * 60 * 60 * 1000;
export const PAYMENT_RECOVERY_CLAIM_TTL_MS = 10 * 60 * 1000;
/**
 * Looks at SumUp, per order, for a payment attempt nothing has recorded: at the initial delay, then once a day for
 * a week. SumUp calls back only when the checkout changes status, so an attempt left halfway is found only here.
 */
export const PAYMENT_RECOVERY_ATTEMPT_CHECKS = 7;
export const PAYMENT_RECOVERY_ATTEMPT_RECHECK_MS = 24 * 60 * 60 * 1000;
const PAYMENT_RECOVERY_MAX_CONCURRENCY = 4;
const CHECKOUT_CREATING_TTL_MS = PAYMENT_RECOVERY_CLAIM_TTL_MS;
/** A bank or PayPal step left half way never reports an outcome: past this, no payment is still under way. */
export const SUMUP_ATTEMPT_ABANDONED_MS = 15 * 60 * 1000;
const SUMUP_ENDED_ATTEMPTS = new Set(['FAILED', 'CANCELLED']);
const VALID_PAYMENT_FAILURES = new Set([
  'checkout_session_expired',
  'payment_not_confirmed',
  'checkout_session_regeneration_failed',
]);

function boundedString(value, max) {
  const result = String(value ?? '').trim();
  return result && result.length <= max ? result : '';
}
function timestampMillis(value) {
  if (!value) return null;
  if (typeof value.toMillis === 'function') return Number(value.toMillis()) || null;
  if (typeof value.toDate === 'function') return Number(value.toDate().getTime()) || null;
  if (value instanceof Date) return Number(value.getTime()) || null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

function orderAgeMs(order, nowMs) {
  const createdAt = timestampMillis(order?.createdAt);
  return createdAt === null ? Number.POSITIVE_INFINITY : Math.max(0, nowMs - createdAt);
}

function paymentProviderFor(order) {
  if (order?.paymentProvider === SUMUP_PAYMENT_PROVIDER) return SUMUP_PAYMENT_PROVIDER;
  if (order?.paymentProvider === 'stripe') return 'stripe';
  if (order?.sumupCheckoutId) return SUMUP_PAYMENT_PROVIDER;
  if (order?.stripeCheckoutSessionId || order?.stripeSessionId) return 'stripe';
  return '';
}

/**
 * «Paga dopo»: the fee of a `charge_failed` order is paid with a normal checkout from the order page, for the authorized amount.
 * It uses the submission charge notification schedule and remains resumable.
 */
function isFailedChargeOrder(order) {
  return (hasUnpaidSubmissionDecline(order) || (order?.unpaidWithdrawal?.status === 'kept'
    && ['authorized', 'charge_failed'].includes(order.paymentStatus))) && (order.paymentStatus === 'charge_failed' || Boolean(order.submissionCharge?.fallbackCheckoutAt));
}

/**
 * The offer opens its own SumUp checkout, so a pending order alone does not say the candidate chose to pay.
 * Unproven: not an explicit choice, and no payment attempt recorded on the order. A failed charge is owed.
 */
function isIntentUnrecorded(order) {
  return order?.checkoutInitiation !== ASSISTED_APPLICATION_CHECKOUT_INITIATIONS.EXPLICIT
    && !order?.paymentAttemptSeenAt
    && !isFailedChargeOrder(order);
}

function needsAttemptCheck(order) {
  return paymentProviderFor(order) === SUMUP_PAYMENT_PROVIDER
    && isIntentUnrecorded(order)
    && !order.sumupTransactionId;
}

/**
 * What the attempts on an unpaid SumUp checkout say about offering the same checkout to the next card. SumUp lists
 * every attempt and takes another one on the same checkout, which it lets be paid once: a refused card or a step
 * left half way must not close the order. An attempt with no known outcome does, until it is surely abandoned.
 */
function sumUpAttempts(checkout, order, checkoutId, nowMs) {
  const abandoned = (at) => at !== null && nowMs - at >= SUMUP_ATTEMPT_ABANDONED_MS;
  const listed = (Array.isArray(checkout?.transactions) ? checkout.transactions : []).map((transaction) => ({
    id: boundedString(transaction?.id, 200),
    status: String(transaction?.status || '').toUpperCase(),
    at: timestampMillis(transaction?.timestamp),
  }));
  const marked = order.paymentAttemptStartedCheckoutId === checkoutId && Boolean(order.paymentAttemptStartedAt);
  const markedAt = marked ? timestampMillis(order.paymentAttemptStartedAt) : null;
  // The press recorded before the submit has its outcome once SumUp lists an attempt made after it.
  const markUnderWay = marked && !abandoned(markedAt)
    && !(markedAt !== null && listed.some(({ at }) => at !== null && at >= markedAt));
  const recordedId = boundedString(order.sumupTransactionId, 200);
  return {
    ended: listed.some(({ status }) => SUMUP_ENDED_ATTEMPTS.has(status)),
    underWay: markUnderWay
      || (Boolean(recordedId) && !listed.some(({ id }) => id === recordedId))
      || listed.some(({ status, at }) => !SUMUP_ENDED_ATTEMPTS.has(status) && !(status === 'PENDING' && abandoned(at))),
  };
}

/** Whether this run may ask SumUp about an order that is only remindable once an attempt is found. */
function attemptCheckDue(order, nowMs) {
  const checks = Number(order.paymentAttemptChecks) || 0;
  if (checks >= PAYMENT_RECOVERY_ATTEMPT_CHECKS) return false;
  if (checks === 0) return orderAgeMs(order, nowMs) >= PAYMENT_RECOVERY_INITIAL_DELAY_MS;
  const checkedAt = timestampMillis(order.paymentAttemptCheckedAt);
  return checkedAt === null || nowMs - checkedAt >= PAYMENT_RECOVERY_ATTEMPT_RECHECK_MS;
}

function isPendingPaymentOrder(order) {
  if (!order || order.billingMode === 'application_concierge') return false;
  // A card registered for a later charge, or a failed charge, is not an abandoned cart.
  if (order.paymentStatus === 'authorized' || order.paymentStatus === 'charge_failed') return false;
  const paymentFailureReason = String(order.paymentFailureReason || '');
  const recoverablePaymentState = order.paymentStatus === 'pending'
    || VALID_PAYMENT_FAILURES.has(paymentFailureReason);
  if (!recoverablePaymentState) return false;
  return !order.submissionStatus || order.submissionStatus === 'awaiting_payment';
}

function recoveryStateIdFor(userId) {
  return createHash('sha256').update(String(userId || '')).digest('hex').slice(0, 40);
}

export function paymentRecoveryStateRefFor(db, userId) {
  return db.collection(ASSISTED_APPLICATION_PAYMENT_RECOVERY_COLLECTION).doc(recoveryStateIdFor(userId));
}

function recoveryOrderState(state, orderId) {
  const value = state?.orders?.[String(orderId)] || {};
  return {
    reminderCount: Math.max(0, Math.min(2, Number(value.reminderCount) || 0)),
    lastSentAt: timestampMillis(value.lastSentAt),
  };
}

function recoveryOrdersEligibleForDigest(state, orders) {
  const ambiguousOrderIds = state?.status === 'ambiguous'
    ? new Set((Array.isArray(state.orderIds) ? state.orderIds : []).map(String))
    : new Set();
  return (Array.isArray(orders) ? orders : []).filter((order) => {
    const orderId = String(order?.orderId || '');
    const entry = recoveryOrderState(state, orderId);
    return orderId
      && entry.reminderCount < 2
      && !ambiguousOrderIds.has(orderId);
  });
}

/**
 * Decide whether a user group is due for its first message or its one follow-up.
 * A count is per order even though the send is per user, which prevents a new
 * order from causing an old order to receive unlimited reminders.
 */
export function pendingPaymentRecoveryDueStage(
  state,
  orders,
  {
    nowMs = Date.now(),
    initialDelayMs = PAYMENT_RECOVERY_INITIAL_DELAY_MS,
    followupDelayMs = PAYMENT_RECOVERY_FOLLOWUP_DELAY_MS,
  } = {},
) {
  if (!Array.isArray(orders) || orders.length === 0) return 0;
  const claimedAt = timestampMillis(state?.claimedAt);
  if (state?.status === 'sending' && claimedAt !== null && nowMs - claimedAt < PAYMENT_RECOVERY_CLAIM_TTL_MS) return 0;

  const initialDue = orders.some((order) => {
    const entry = recoveryOrderState(state, order.orderId);
    return entry.reminderCount === 0 && orderAgeMs(order, nowMs) >= initialDelayMs;
  });
  if (initialDue) return 1;

  const followupDue = orders.some((order) => {
    const entry = recoveryOrderState(state, order.orderId);
    return entry.reminderCount === 1
      && entry.lastSentAt !== null
      && nowMs - entry.lastSentAt >= followupDelayMs;
  });
  return followupDue ? 2 : 0;
}

/** Group pending orders by account, retaining one recipient per user. */
export function groupPendingPaymentOrders(orders) {
  const groups = new Map();
  for (const rawOrder of Array.isArray(orders) ? orders : []) {
    const orderId = boundedString(rawOrder?.orderId, 200);
    const userId = boundedString(rawOrder?.userId, 200);
    const email = customerEmailFor(rawOrder);
    if (!orderId || !userId || !email || !isPendingPaymentOrder(rawOrder)) continue;
    const order = { ...rawOrder, orderId };
    const existing = groups.get(userId);
    if (!existing) {
      groups.set(userId, { userId, to: email, orders: [order], latestCreatedAt: timestampMillis(order.createdAt) || 0 });
      continue;
    }
    existing.orders.push(order);
    const createdAt = timestampMillis(order.createdAt) || 0;
    if (createdAt >= existing.latestCreatedAt) {
      existing.latestCreatedAt = createdAt;
      existing.to = email;
    }
  }
  return [...groups.values()].map((group) => ({
    ...group,
    orders: group.orders.sort((left, right) => (
      (timestampMillis(right.createdAt) || 0) - (timestampMillis(left.createdAt) || 0)
    )),
  }));
}

function validJobForRecovery(order) {
  try {
    return Boolean(
      boundedString(order?.jobId, 200)
      && new URL(String(order?.jobUrl || '')).protocol === 'https:',
    );
  } catch {
    return false;
  }
}

function checkoutIdFor(order) {
  return paymentProviderFor(order) === SUMUP_PAYMENT_PROVIDER
    ? boundedString(order?.sumupCheckoutId, 200)
    : boundedString(order?.stripeCheckoutSessionId || order?.stripeSessionId, 200);
}

function stripeSessionHasPaidAmount(session, orderId, order) {
  const metadataProduct = boundedString(session?.metadata?.product, 100);
  const metadataOrderId = boundedString(session?.metadata?.orderId, 200);
  const clientReference = boundedString(session?.client_reference_id, 200);
  const currency = String(session?.currency || '').toLowerCase();
  return session?.payment_status === 'paid'
    // Stripe exposes Checkout Session `amount_total` already in minor units.
    && Number(session?.amount_total) === assistedApplicationExpectedAmountCents(order)
    && currency === ASSISTED_APPLICATION_CURRENCY
    && (!metadataProduct || metadataProduct === ASSISTED_APPLICATION_PRODUCT)
    && (!metadataOrderId || metadataOrderId === orderId)
    && (!clientReference || clientReference === orderId);
}

function stripeEventObject(session, orderId, order) {
  return {
    ...session,
    client_reference_id: session?.client_reference_id || orderId,
    metadata: {
      ...(session?.metadata || {}),
      product: ASSISTED_APPLICATION_PRODUCT,
      paymentProvider: 'stripe',
      orderId,
      userId: order?.userId || '',
    },
  };
}

async function reconcileStripePaid({ db, orderId, order, session, applyStripe = handleAssistedApplicationWebhookEvent }) {
  const handled = await applyStripe({
    type: 'checkout.session.completed',
    data: { object: stripeEventObject(session, orderId, order) },
  }, { db: () => db, ts: FieldValue.serverTimestamp(), fromPaymentRecovery: true });
  return { status: handled === false ? 'withdrawal_in_progress' : 'paid' };
}

async function reserveCheckoutRenewal({ db, orderId, order, nowMs }) {
  const ref = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) return { status: 'missing' };
    const current = snapshot.data() || {};
    if (current.paymentStatus === 'paid') return { status: 'paid' };
    if (unpaidWithdrawalBlocksPayment(current)) return { status: 'waiting_provider', reason: 'unpaid_withdrawal' };
    if (current.paymentStatus === 'refunded') return { status: 'waiting_provider', reason: 'payment_refunded' };
    // The provider response described the captured checkout, not a newer one
    // another request may already have published while we were awaiting it.
    if (paymentProviderFor(current) !== paymentProviderFor(order)
      || checkoutIdFor(current) !== checkoutIdFor(order)) return { status: 'in_progress' };
    const updatedAt = timestampMillis(current.updatedAt);
    if (current.checkoutSessionStatus === 'creating' && updatedAt !== null && nowMs - updatedAt < CHECKOUT_CREATING_TTL_MS) {
      return { status: 'in_progress' };
    }
    const currentAttempt = Math.max(1, Number(current.checkoutAttempt) || 1);
    const reuseAttempt = current.checkoutSessionStatus === 'creating'
      && (updatedAt === null || nowMs - updatedAt >= CHECKOUT_CREATING_TTL_MS);
    const checkoutAttempt = reuseAttempt ? currentAttempt : currentAttempt + 1;
    // A normal renewal must never reuse the original checkout's idempotency
    // key: Stripe would return the expired session instead of creating the
    // replacement. Only a stale `creating` claim reuses its key, so a crashed
    // creator remains idempotent.
    const stripeRequestKey = current.checkoutSessionStatus === 'creating'
      ? boundedString(current.stripeRequestKey, 200) || `assisted-application:recovery:${orderId}:${checkoutAttempt}`
      : `assisted-application:recovery:${orderId}:${checkoutAttempt}`;
    transaction.set(ref, {
      checkoutAttempt,
      stripeRequestKey,
      checkoutSessionStatus: 'creating',
      updatedAt: new Date(nowMs),
    }, { merge: true });
    return { status: 'reserved', checkoutAttempt, stripeRequestKey };
  });
}

async function renewStripeCheckout({ db, orderId, order, stripe, nowMs }) {
  const reservation = await reserveCheckoutRenewal({ db, orderId, order, nowMs });
  if (reservation.status !== 'reserved') return reservation;
  const pageUrl = buildOrderPageUrl(order, orderId);
  const email = customerEmailFor(order);
  const metadata = {
    product: ASSISTED_APPLICATION_PRODUCT,
    paymentProvider: 'stripe',
    orderId,
    jobId: boundedString(order.jobId, 200),
    jobUrl: boundedString(order.jobUrl, 500),
    companyName: boundedString(order.companyName, 200),
    jobTitle: boundedString(order.jobTitle, 300),
    experimentVariant: boundedString(order.experimentVariant, 80) || 'control',
    copyVariant: boundedString(order.copyVariant, 80) || 'control',
    layoutVariant: boundedString(order.layoutVariant, 80) || 'control',
    priceVariant: boundedString(order.priceVariant, 80) || 'control',
    userId: boundedString(order.userId, 200),
    locale: boundedString(order.locale, 10) || 'it',
  };
  try {
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{
        price_data: {
          currency: ASSISTED_APPLICATION_CURRENCY,
          unit_amount: assistedApplicationExpectedAmountCents(order),
          product_data: { name: 'Candidatura assistita' },
        },
        quantity: 1,
      }],
      success_url: pageUrl,
      cancel_url: pageUrl,
      client_reference_id: orderId,
      customer_email: email || undefined,
      metadata,
      payment_intent_data: { metadata },
    }, { idempotencyKey: reservation.stripeRequestKey });
    const sessionId = boundedString(session?.id, 200);
    if (!sessionId) throw new Error('stripe_recovery_session_missing');
    const ref = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
    return await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const current = snapshot.exists ? snapshot.data() || {} : {};
      if (current.paymentStatus === 'paid') return { status: 'paid' };
      if (current.paymentStatus === 'refunded') return { status: 'waiting_provider', reason: 'payment_refunded' };
      if (paymentProviderFor(current) !== 'stripe' || current.checkoutSessionStatus !== 'creating'
        || current.checkoutAttempt !== reservation.checkoutAttempt
        || checkoutIdFor(current) !== checkoutIdFor(order)) return { status: 'in_progress' };
      transaction.set(ref, {
        paymentProvider: 'stripe',
        paymentStatus: 'pending',
        submissionStatus: 'awaiting_payment',
        stripeCheckoutSessionId: sessionId,
        stripeRequestKey: reservation.stripeRequestKey,
        checkoutAttempt: reservation.checkoutAttempt,
        checkoutExpiresAt: Number.isSafeInteger(Number(session.expires_at)) ? Number(session.expires_at) : null,
        checkoutSessionStatus: 'open',
        paymentFailureReason: null,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return { status: 'renewed', session };
    });
  } catch (error) {
    console.error('[assistedApplicationPaymentRecovery] Stripe renewal failed', orderId, error instanceof Error ? error.message : String(error));
    return { status: 'error', reason: 'stripe_session_creation_failed' };
  }
}

async function renewSumUpCheckout({
  db,
  orderId,
  order,
  nowMs,
  createSumUp = createSumUpAssistedApplicationCheckout,
  retrieveSumUp = retrieveSumUpCheckout,
}) {
  const reservation = await reserveCheckoutRenewal({ db, orderId, order, nowMs });
  if (reservation.status !== 'reserved') return reservation;
  try {
    const checkout = await createSumUp({
      orderId,
      redirectUrl: buildOrderPageUrl(order, orderId),
      checkoutAttempt: reservation.checkoutAttempt,
      amountCents: assistedApplicationExpectedAmountCents(order),
    });
    const checkoutId = boundedString(checkout?.id, 200);
    if (!checkoutId) throw new Error('sumup_recovery_checkout_missing');
    const verifiedCheckout = await retrieveSumUp(checkoutId);
    const verifiedReference = parseSumUpCheckoutReference(verifiedCheckout?.checkout_reference);
    const expectedAmount = assistedApplicationExpectedAmountCents(order);
    if (verifiedCheckout?.id !== checkoutId || verifiedReference?.kind !== SUMUP_REFERENCE_KINDS.PAYMENT
      || verifiedReference.entityId !== orderId || verifiedReference.attempt !== reservation.checkoutAttempt
      || typeof verifiedCheckout?.amount !== 'number' || !Number.isFinite(verifiedCheckout.amount)
      || Math.round(verifiedCheckout.amount * 100) !== expectedAmount
      || String(verifiedCheckout?.currency || '').toLowerCase() !== ASSISTED_APPLICATION_CURRENCY
      || String(verifiedCheckout?.status || '').toUpperCase() !== 'PENDING') {
      throw new Error('sumup_recovery_checkout_mismatch');
    }
    const ref = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
    return await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const current = snapshot.exists ? snapshot.data() || {} : {};
      if (current.paymentStatus === 'paid') return { status: 'paid' };
      if (unpaidWithdrawalBlocksPayment(current)) return { status: 'waiting_provider', reason: 'unpaid_withdrawal' };
      if (current.paymentStatus === 'refunded') return { status: 'waiting_provider', reason: 'payment_refunded' };
      if (current.checkoutSessionStatus !== 'creating' || current.checkoutAttempt !== reservation.checkoutAttempt
        || checkoutIdFor(current) !== checkoutIdFor(order)) return { status: 'in_progress' };
      transaction.set(ref, {
        paymentProvider: SUMUP_PAYMENT_PROVIDER,
        // A failed charge stays `charge_failed` (and sent): only its checkout is replaced.
        ...(isFailedChargeOrder(current) ? {} : { paymentStatus: 'pending', submissionStatus: 'awaiting_payment' }),
        sumupCheckoutId: checkoutId,
        checkoutAttempt: reservation.checkoutAttempt,
        checkoutExpiresAt: null,
        checkoutSessionStatus: 'open',
        paymentFailureReason: null,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return { status: 'renewed', checkoutId };
    });
  } catch (error) {
    console.error('[assistedApplicationPaymentRecovery] SumUp renewal failed', orderId, error instanceof Error ? error.message : String(error));
    return { status: 'error', reason: 'sumup_session_creation_failed' };
  }
}

/** The order as it waits for the next card on the same checkout: only a refused payment goes back to pending. */
function sumUpRetryUpdate(order) {
  return {
    paymentAttemptStartedAt: null,
    paymentAttemptStartedCheckoutId: null,
    ...(order.paymentStatus === 'failed' ? {
      paymentStatus: 'pending', submissionStatus: 'awaiting_payment', checkoutSessionStatus: 'open', paymentFailureReason: null,
    } : {}),
    updatedAt: FieldValue.serverTimestamp(),
  };
}

/**
 * Verify the provider; only an explicitly expired SumUp checkout is renewed. With `remindableOnly` (the sweep),
 * an unproven SumUp order whose checkout shows no attempt is reconciled if paid and otherwise left untouched.
 */
export async function inspectPendingAssistedApplicationPayment({
  db = defaultDb(),
  orderId,
  order,
  nowMs = Date.now(),
  stripe = null,
  getStripeClient = getStripe,
  retrieveStripe = (client, id) => client.checkout.sessions.retrieve(id),
  retrieveSumUp = retrieveSumUpCheckout,
  createSumUp = createSumUpAssistedApplicationCheckout,
  applySumUp = applyAssistedApplicationSumUpCheckout,
  applyStripe = handleAssistedApplicationWebhookEvent,
  remindableOnly = false,
  verifyPaymentStatus = false,
  retryTerminalCheckout = false,
} = {}) {
  const current = (await db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId).get()).data();
  if (unpaidWithdrawalBlocksPayment(current || order)) return { status: 'withdrawal_in_progress' };
  const provider = paymentProviderFor(order);
  if (!provider) return { status: 'error', reason: 'payment_provider_missing' };
  const checkoutId = checkoutIdFor(order);
  if (!checkoutId) return { status: 'error', reason: 'checkout_id_missing' };

  if (provider === SUMUP_PAYMENT_PROVIDER) {
    const checkout = await retrieveSumUp(checkoutId);
    if (boundedString(checkout?.id, 200) !== checkoutId || !matchesSumUpCheckoutReference(checkout?.checkout_reference, orderId)) {
      return { status: 'error', reason: 'sumup_checkout_mismatch' };
    }
    if (verifyPaymentStatus && (typeof checkout?.amount !== 'number' || !Number.isFinite(checkout.amount)
      || Math.round(checkout.amount * 100) !== assistedApplicationExpectedAmountCents(order)
      || String(checkout?.currency || '').toLowerCase() !== ASSISTED_APPLICATION_CURRENCY)) {
      return { status: 'error', reason: 'sumup_checkout_mismatch' };
    }
    const status = String(checkout?.status || '').toUpperCase();
    if (status === 'PAID') {
      const result = await applySumUp(checkout, { db: () => db, ts: FieldValue.serverTimestamp(), fromPaymentRecovery: true });
      if (result?.reason === 'withdrawal_in_progress') return { status: 'withdrawal_in_progress' };
      return result?.paymentStatus === 'paid' ? { status: 'paid' } : { status: 'error', reason: 'sumup_paid_amount_mismatch' };
    }
    // SumUp lists every attempt in `transactions`, whatever its status; FAILED is itself a processed attempt.
    // `sumupTransactionId` is an attempt a callback already recorded, possibly on an earlier checkout.
    const attempted = status === 'FAILED'
      || (Array.isArray(checkout?.transactions) && checkout.transactions.length > 0)
      || Boolean(order.sumupTransactionId)
      || (order.paymentAttemptStartedCheckoutId === checkoutId && Boolean(order.paymentAttemptStartedAt));
    // A renewed checkout starts with no transactions: keep the proof on the order before that can happen.
    if (attempted && isIntentUnrecorded(order)) {
      await db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId)
        .set({ paymentAttemptSeenAt: new Date(nowMs) }, { merge: true });
    }
    if (remindableOnly && !attempted && needsAttemptCheck(order)) return { status: 'no_attempt' };
    if (status === 'PENDING') {
      // A never-submitted checkout is safe to show, and so is one whose attempts all ended or were abandoned.
      // Once the client persisted a pre-submit marker, PENDING may mean a live challenge even if SumUp has not
      // returned a transaction yet. The provider request may have overlapped the marker write, so make the
      // retryable decision from the latest order snapshot in a transaction; Firestore retries the read if a
      // marker commits concurrently.
      if (verifyPaymentStatus) {
        const ref = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
        return db.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(ref);
          const latest = snapshot.exists ? snapshot.data() || {} : {};
          if (latest.paymentStatus === 'paid') return { status: 'paid' };
          if (unpaidWithdrawalBlocksPayment(latest)) return { status: 'withdrawal_in_progress' };
          if (latest.paymentStatus === 'refunded' || latest.checkoutSessionStatus === 'creating'
            || paymentProviderFor(latest) !== SUMUP_PAYMENT_PROVIDER || checkoutIdFor(latest) !== checkoutId) {
            return { status: 'in_progress' };
          }
          const latestAttempted = (Array.isArray(checkout?.transactions) && checkout.transactions.length > 0)
            || Boolean(latest.sumupTransactionId)
            || (latest.paymentAttemptStartedCheckoutId === checkoutId && Boolean(latest.paymentAttemptStartedAt));
          if (latestAttempted && isIntentUnrecorded(latest)) {
            transaction.set(ref, { paymentAttemptSeenAt: new Date(nowMs) }, { merge: true });
          }
          if (!latestAttempted) return { status: 'retryable', checkoutId };
          const attempts = sumUpAttempts(checkout, latest, checkoutId, nowMs);
          if (attempts.underWay) return { status: 'pending' };
          transaction.set(ref, sumUpRetryUpdate(latest), { merge: true });
          return { status: 'retryable', checkoutId, ...(attempts.ended ? { attemptEnded: true } : {}) };
        });
      }
      return { status: 'open' };
    }
    if (status === 'OPEN') {
      // `OPEN` is not a documented SumUp checkout state. Older callers keep their
      // historical behavior; the safety path treats it as unconfirmed.
      return verifyPaymentStatus
        ? { status: 'waiting_provider', reason: 'sumup_status_unrecognized' }
        : { status: 'open' };
    }
    if (status === 'FAILED') {
      const ref = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
      if (verifyPaymentStatus) {
        // FAILED reports the latest failed attempt, not a provider guarantee that the checkout
        // cannot still accept processing. Never create a replacement from this state: once every listed
        // attempt has ended, the same checkout goes to the candidate's next card.
        return db.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(ref);
          const latest = snapshot.exists ? snapshot.data() || {} : {};
          if (latest.paymentStatus === 'paid') return { status: 'paid' };
          if (unpaidWithdrawalBlocksPayment(latest)) return { status: 'withdrawal_in_progress' };
          if (latest.paymentStatus === 'refunded' || latest.checkoutSessionStatus === 'creating'
            || paymentProviderFor(latest) !== SUMUP_PAYMENT_PROVIDER || checkoutIdFor(latest) !== checkoutId) {
            return { status: 'in_progress' };
          }
          const attempts = sumUpAttempts(checkout, latest, checkoutId, nowMs);
          if (!attempts.ended || attempts.underWay) return { status: 'terminal', checkoutId, terminalStatus: status };
          transaction.set(ref, sumUpRetryUpdate(latest), { merge: true });
          return { status: 'retryable', checkoutId, attemptEnded: true };
        });
      }
      // FAILED is the latest processing attempt, not an expired checkout.
      // Reuse it, restoring the ledger only if it is still the verified one.
      const retryableResult = { status: 'open' };
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.exists ? snapshot.data() || {} : {};
        if (unpaidWithdrawalBlocksPayment(current)) return { status: 'withdrawal_in_progress' };
        if (current.paymentStatus === 'paid') return { status: 'paid' };
        if (current.paymentProvider !== SUMUP_PAYMENT_PROVIDER || current.sumupCheckoutId !== checkoutId
          || current.paymentStatus === 'refunded' || current.checkoutSessionStatus === 'creating') return { status: 'in_progress' };
        // A failed charge keeps its state: the same checkout is offered again for the candidate's next card.
        if (isFailedChargeOrder(current)) return retryableResult;
        transaction.set(ref, { paymentStatus: 'pending', submissionStatus: 'awaiting_payment',
          checkoutSessionStatus: 'open', paymentFailureReason: null, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        return retryableResult;
      });
    }
    if (status === 'EXPIRED') {
      if (verifyPaymentStatus) {
        if (retryTerminalCheckout) {
          return renewSumUpCheckout({ db, orderId, order, nowMs, createSumUp, retrieveSumUp });
        }
        return { status: 'terminal', checkoutId, terminalStatus: status };
      }
      return renewSumUpCheckout({ db, orderId, order, nowMs, createSumUp, retrieveSumUp });
    }
    return { status: 'waiting_provider', reason: `sumup_status_${status.toLowerCase() || 'unknown'}` };
  }

  const stripeClient = stripe || await getStripeClient();
  const session = await retrieveStripe(stripeClient, checkoutId);
  if (boundedString(session?.id, 200) !== checkoutId) return { status: 'error', reason: 'stripe_checkout_mismatch' };
  if (stripeSessionHasPaidAmount(session, orderId, order)) {
    return reconcileStripePaid({ db, orderId, order, session, applyStripe });
  }
  if (session?.payment_status === 'paid') {
    return { status: 'waiting_provider', reason: 'stripe_paid_checkout_mismatch' };
  }
  // A closed asynchronous checkout can outlive its original pay-by date.
  // Wait for the bank outcome unless its failure has already been confirmed.
  const confirmedFailure = order.paymentStatus === 'failed'
    && order.paymentFailureReason === 'payment_not_confirmed';
  if ((session?.status === 'complete' && !confirmedFailure) || session?.payment_status === 'processing') {
    return { status: 'waiting_provider', reason: 'stripe_payment_processing' };
  }
  const expiresAt = Number(session?.expires_at);
  const expired = session?.status === 'expired'
    || (Number.isSafeInteger(expiresAt) && expiresAt * 1000 <= nowMs);
  if (session?.status === 'open' && !expired && session?.payment_status !== 'paid') return { status: 'open', session };
  if (expired) return renewStripeCheckout({ db, orderId, order, stripe: stripeClient, nowMs });
  return { status: 'waiting_provider', reason: 'stripe_payment_not_confirmed' };
}

async function readSubscriber(db, email) {
  const snapshot = await db.collection('newsletter_subscribers').doc(email).get();
  return snapshot.exists ? snapshot.data() || {} : null;
}

async function claimPaymentRecoveryDigest({ db, group, nowMs }) {
  const stateRef = paymentRecoveryStateRefFor(db, group.userId);
  const claimId = createHash('sha256')
    .update(`${group.userId}|${nowMs}|${Math.random()}`)
    .digest('hex')
    .slice(0, 40);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(stateRef);
    const state = snapshot.exists ? snapshot.data() || {} : {};
    const eligibleOrders = recoveryOrdersEligibleForDigest(state, group.orders);
    const stage = pendingPaymentRecoveryDueStage(state, eligibleOrders, { nowMs });
    if (!stage) return { ok: false, reason: state.status === 'ambiguous' ? 'ambiguous' : 'not_due' };
    transaction.set(stateRef, {
      userId: group.userId,
      email: group.to,
      orderIds: eligibleOrders.map((order) => order.orderId),
      status: 'sending',
      claimedAt: new Date(nowMs),
      claimId,
      claimedStage: stage,
      attempts: (Number(state.attempts) || 0) + 1,
      updatedAt: new Date(nowMs),
    }, { merge: true });
    return { ok: true, state, stage, stateRef, claimId, orders: eligibleOrders };
  });
}

async function finishPaymentRecoveryDigest({ db, group, claim, result, nowMs }) {
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(claim.stateRef);
    const state = snapshot.exists ? snapshot.data() || {} : {};
    if (state.claimId !== claim.claimId || state.status !== 'sending') return { ok: false, reason: 'claim_lost' };
    const ambiguous = Boolean(result?.ambiguous);
    if (!result?.ok || ambiguous) {
      transaction.set(claim.stateRef, {
        status: ambiguous ? 'ambiguous' : 'failed',
        lastError: String(result?.reason || 'send_failed').slice(0, 300),
        lastFailedAt: new Date(nowMs),
        updatedAt: new Date(nowMs),
      }, { merge: true });
      return { ok: true, status: ambiguous ? 'ambiguous' : 'failed' };
    }

    const orderStates = { ...(state.orders || {}) };
    for (const order of group.orders) {
      const previous = recoveryOrderState(state, order.orderId);
      if (previous.reminderCount >= 2) continue;
      orderStates[order.orderId] = {
        reminderCount: previous.reminderCount + 1,
        lastSentAt: new Date(nowMs),
      };
    }
    const nextReminderAt = Object.values(orderStates)
      .map((entry) => {
        const count = Number(entry?.reminderCount) || 0;
        const sentAt = timestampMillis(entry?.lastSentAt);
        return count === 1 && sentAt !== null ? sentAt + PAYMENT_RECOVERY_FOLLOWUP_DELAY_MS : null;
      })
      .filter((value) => value !== null)
      .sort((left, right) => left - right)[0] || null;
    transaction.set(claim.stateRef, {
      status: 'sent',
      orders: orderStates,
      lastSentAt: new Date(nowMs),
      lastOrderIds: group.orders.map((order) => order.orderId),
      lastReminderStage: claim.stage,
      nextReminderAt: nextReminderAt === null ? null : new Date(nextReminderAt),
      provider: result.provider || null,
      messageId: result.messageId || null,
      lastError: null,
      updatedAt: new Date(nowMs),
    }, { merge: true });
    return { ok: true, status: 'sent', ambiguous: false };
  });
}

async function sendClaimedPaymentRecoveryDigest({ db, group, nowMs }) {
  const claim = await claimPaymentRecoveryDigest({ db, group, nowMs });
  if (!claim.ok) return { ok: true, skipped: claim.reason };
  const orders = claim.orders || group.orders;
  const digestId = paymentRecoveryDigestId(
    group.userId,
    orders.map((order) => order.orderId),
    claim.stage,
  );
  const result = await sendPendingPaymentDigest({
    db,
    orders,
    to: group.to,
    userId: group.userId,
    digestId,
    reminderStage: claim.stage,
    nowMs,
  });
  const finished = await finishPaymentRecoveryDigest({ db, group: { ...group, orders }, claim, result, nowMs });
  return { ...result, ...finished, stage: claim.stage };
}

async function mapWithConcurrency(items, concurrency, worker) {
  const results = [];
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        results[index] = { ok: false, error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => run()));
  return results;
}

/**
 * Hourly workflow. It is deliberately conservative: one uncertain provider
 * result suppresses the digest for that user, while a closed posting is simply
 * removed from that user's current email.
 */
export async function runAssistedApplicationPaymentRecoverySweep({
  db = defaultDb(),
  nowMs = Date.now(),
  getStripeClient = getStripe,
  postingClosed = postingClosedForOrder,
  inspectPayment = inspectPendingAssistedApplicationPayment,
} = {}) {
  const [pendingSnapshot, expiredSnapshot] = await Promise.all([
    db.collection(ASSISTED_APPLICATIONS_COLLECTION)
      .where('paymentStatus', '==', 'pending')
      .get(),
    db.collection(ASSISTED_APPLICATIONS_COLLECTION)
      .where('paymentFailureReason', '==', 'checkout_session_expired')
      .get(),
  ]);
  const orderDocs = new Map();
  for (const doc of [...(pendingSnapshot.docs || []), ...(expiredSnapshot.docs || [])]) orderDocs.set(doc.id, doc);
  const groups = groupPendingPaymentOrders([...orderDocs.values()].map((doc) => ({
    ...(doc.data() || {}),
    orderId: doc.id,
  })));
  const summary = {
    candidates: groups.reduce((total, group) => total + group.orders.length, 0),
    groups: groups.length,
    dueGroups: 0,
    inspected: 0,
    regenerated: 0,
    promoted: 0,
    sent: 0,
    followups: 0,
    suppressed: 0,
    closed: 0,
    skipped: 0,
    errors: 0,
    noAttempt: 0,
  };

  const dueGroups = [];
  await mapWithConcurrency(groups, PAYMENT_RECOVERY_MAX_CONCURRENCY, async (group) => {
    const subscriber = await readSubscriber(db, group.to);
    if (subscriber && isCrossChannelStop(subscriber)) {
      summary.suppressed += 1;
      return null;
    }
    const stateSnapshot = await paymentRecoveryStateRefFor(db, group.userId).get();
    const state = stateSnapshot.exists ? stateSnapshot.data() || {} : {};
    const eligibleOrders = recoveryOrdersEligibleForDigest(state, group.orders)
      .filter((order) => !needsAttemptCheck(order) || attemptCheckDue(order, nowMs));
    const stage = pendingPaymentRecoveryDueStage(state, eligibleOrders, { nowMs });
    if (!stage) {
      summary.skipped += 1;
      return null;
    }
    dueGroups.push({ ...group, orders: eligibleOrders, state, stage });
    return null;
  });
  summary.dueGroups = dueGroups.length;

  const results = await mapWithConcurrency(dueGroups, PAYMENT_RECOVERY_MAX_CONCURRENCY, async (group) => {
    const verifiedOrders = [];
    let unsafe = false;
    let stripe = null;
    for (const order of group.orders) {
      // An order still to be proven never holds back the user's other orders.
      const unproven = needsAttemptCheck(order);
      if (!validJobForRecovery(order)) {
        if (unproven) continue;
        unsafe = true;
        break;
      }
      if (await postingClosed({ db, orderId: order.orderId, order })) {
        summary.closed += 1;
        continue;
      }
      const provider = paymentProviderFor(order);
      if (provider === 'stripe' && !stripe) stripe = await getStripeClient();
      if (unproven) {
        // Counted before the call, so a checkout SumUp cannot read is not asked about every hour either.
        await db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(order.orderId).set({
          paymentAttemptChecks: (Number(order.paymentAttemptChecks) || 0) + 1,
          paymentAttemptCheckedAt: new Date(nowMs),
        }, { merge: true });
      }
      let result;
      try {
        result = await inspectPayment({
          db,
          orderId: order.orderId,
          order,
          nowMs,
          stripe,
          getStripeClient,
          remindableOnly: true,
        });
      } catch (error) {
        if (!unproven) throw error;
        console.error('[assistedApplicationPaymentRecovery] attempt check failed', order.orderId, error instanceof Error ? error.message : String(error));
        summary.errors += 1;
        continue;
      }
      summary.inspected += 1;
      if (result.status === 'paid') {
        summary.promoted += 1;
        continue;
      }
      if (result.status === 'no_attempt') {
        summary.noAttempt += 1;
        continue;
      }
      if (result.status === 'renewed') {
        summary.regenerated += 1;
        verifiedOrders.push({ ...order, paymentRecoverySessionRefreshed: true });
        continue;
      }
      if (result.status === 'open') {
        verifiedOrders.push(order);
        continue;
      }
      if (unproven) continue;
      unsafe = true;
      break;
    }
    if (unsafe || verifiedOrders.length === 0) {
      summary.skipped += 1;
      return { ok: false, skipped: unsafe ? 'provider_not_verified' : 'no_active_orders' };
    }

    const send = await sendClaimedPaymentRecoveryDigest({
      db,
      group: { ...group, orders: verifiedOrders },
      nowMs,
    });
    if (send.ok && send.status === 'sent') {
      summary.sent += 1;
      if (send.stage >= 2) summary.followups += 1;
    } else if (!send.skipped) {
      summary.errors += 1;
    } else {
      summary.skipped += 1;
    }
    return send;
  });
  for (const result of results) {
    if (result?.error) summary.errors += 1;
  }
  return summary;
}

/** Authenticated order-page endpoint used by the email CTA and the UI. */
export async function handleResumeAssistedApplicationPayment(
  req,
  {
    db = defaultDb(),
    nowMs = Date.now(),
    postingClosed = ({ order }) => postingClosedForSale(order, { entry: 'resume' }),
    inspectPayment = inspectPendingAssistedApplicationPayment,
  } = {},
) {
  if (req.method !== 'POST') return { status: 405, body: { ok: false, error: 'method_not_allowed' } };
  const decoded = await verifyCaller(req);
  if (!decoded) return { status: 401, body: { ok: false, error: 'unauthenticated' } };
  const orderId = boundedString(req.body?.orderId, 200);
  if (!orderId) return { status: 400, body: { ok: false, error: 'order_id_missing' } };
  const quotedAmountCents = assistedApplicationQuotedAmountCents(req.body);
  if (quotedAmountCents === null) return { status: 400, body: { ok: false, error: 'invalid_quoted_price' } };
  const ref = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  const snapshot = await ref.get();
  if (!snapshot.exists) return { status: 404, body: { ok: false, error: 'order_not_found' } };
  const order = snapshot.data() || {};
  if (String(order.userId || '') !== String(decoded.uid || '')) {
    return { status: 403, body: { ok: false, error: 'forbidden' } };
  }
  if (order.paymentStatus === 'paid') {
    return { status: 200, body: { ok: true, status: 'paid', orderId, url: buildOrderPageUrl(order, orderId) } };
  }
  if (unpaidWithdrawalBlocksPayment(order)) {
    return { status: 409, body: { ok: false, error: 'withdrawal_in_progress' } };
  }
  const failedCharge = isFailedChargeOrder(order) && Boolean(order.sumupCheckoutId);
  if (!failedCharge && !isPendingPaymentOrder(order) && !VALID_PAYMENT_FAILURES.has(String(order.paymentFailureReason || ''))) {
    return { status: 409, body: { ok: false, error: 'payment_not_resumable' } };
  }
  if (!validJobForRecovery(order)) return { status: 409, body: { ok: false, error: 'invalid_job' } };
  const markPaymentAttemptStarted = req.body?.markPaymentAttemptStarted === true;
  const verifyPaymentStatus = req.body?.verifyPaymentStatus === true;
  const retryTerminalCheckout = req.body?.retryTerminalCheckout === true;
  const jobUnavailable = { status: 409, body: { ok: false, error: 'job_unavailable' } };
  // The application is already sent: a posting that closed since changes nothing about the fee owed.
  const postingLook = failedCharge ? false : postingClosed({ db, orderId, order });
  // SumUp opens nothing for a status check or for the marker, so they ask it first: a payment already made is
  // recognized whatever the ad says now. Anything else can open a checkout, and the ad comes first.
  const providerFirst = paymentProviderFor(order) === SUMUP_PAYMENT_PROVIDER
    && (markPaymentAttemptStarted || (verifyPaymentStatus && !retryTerminalCheckout));
  if (!providerFirst && await postingLook) return jobUnavailable;

  if (markPaymentAttemptStarted) {
    const expectedCheckoutId = boundedString(req.body?.expectedCheckoutId, 200);
    if (!expectedCheckoutId || paymentProviderFor(order) !== SUMUP_PAYMENT_PROVIDER
      || checkoutIdFor(order) !== expectedCheckoutId) {
      return { status: 409, body: { ok: false, error: 'payment_processing' } };
    }
    const providerCheck = await inspectPayment({ db, orderId, order, nowMs, verifyPaymentStatus: true });
    if (providerCheck.status !== 'retryable' || providerCheck.checkoutId !== expectedCheckoutId) {
      return { status: 409, body: { ok: false, error: 'payment_processing' } };
    }
    if (await postingLook) return jobUnavailable;
    const marked = await db.runTransaction(async (transaction) => {
      const latestSnapshot = await transaction.get(ref);
      const latest = latestSnapshot.exists ? latestSnapshot.data() || {} : {};
      const latestFailedCharge = isFailedChargeOrder(latest) && Boolean(latest.sumupCheckoutId);
      if (latest.paymentProvider !== SUMUP_PAYMENT_PROVIDER || latest.sumupCheckoutId !== expectedCheckoutId
        || latest.checkoutSessionStatus === 'creating' || (!isPendingPaymentOrder(latest) && !latestFailedCharge)
        || (latest.paymentAttemptStartedCheckoutId === expectedCheckoutId && latest.paymentAttemptStartedAt)) return false;
      transaction.set(ref, {
        paymentAttemptStartedAt: FieldValue.serverTimestamp(),
        paymentAttemptStartedCheckoutId: expectedCheckoutId,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return true;
    });
    return marked
      ? { status: 200, body: { ok: true, orderId, checkoutId: expectedCheckoutId, attemptRecorded: true } }
      : { status: 409, body: { ok: false, error: 'payment_processing' } };
  }

  if (retryTerminalCheckout && (!verifyPaymentStatus || paymentProviderFor(order) !== SUMUP_PAYMENT_PROVIDER
    || boundedString(req.body?.expectedCheckoutId, 200) !== checkoutIdFor(order))) {
    return { status: 409, body: { ok: false, error: 'payment_processing' } };
  }
  const result = await inspectPayment({ db, orderId, order, nowMs, verifyPaymentStatus, retryTerminalCheckout });
  if (result.status === 'paid') {
    return { status: 200, body: { ok: true, status: 'paid', orderId, url: buildOrderPageUrl(order, orderId) } };
  }
  if (verifyPaymentStatus && paymentProviderFor(order) === SUMUP_PAYMENT_PROVIDER) {
    // An older inspector or a mock may still label a side-effecting replacement as a status result.
    // Refuse to present it as verified until the client used the explicit retry action.
    if (result.status === 'renewed' && !retryTerminalCheckout) {
      return { status: 409, body: { ok: false, error: 'payment_processing' } };
    }
    if (result.status === 'pending') {
      return { status: 200, body: {
        ok: true, status: 'pending', paymentProvider: SUMUP_PAYMENT_PROVIDER, orderId, recoveryState: 'pending',
      } };
    }
    if (result.status === 'retryable' && result.checkoutId) {
      // The answer puts the payment form back on screen.
      if (await postingLook) return jobUnavailable;
      return { status: 200, body: {
        ok: true, status: 'open', paymentProvider: SUMUP_PAYMENT_PROVIDER, orderId,
        checkoutId: result.checkoutId, amountCents: assistedApplicationExpectedAmountCents(order), recoveryState: 'retryable',
        ...(result.attemptEnded ? { attemptEnded: true } : {}),
      } };
    }
    if (result.status === 'terminal' && result.checkoutId === checkoutIdFor(order)
      && ['FAILED', 'EXPIRED'].includes(result.terminalStatus)) {
      return { status: 200, body: {
        ok: true, status: 'terminal', paymentProvider: SUMUP_PAYMENT_PROVIDER, orderId,
        checkoutId: result.checkoutId, recoveryState: 'terminal', terminalStatus: result.terminalStatus,
      } };
    }
    // A mock, older backend, unknown provider state, or any result that cannot
    // prove the existing checkout is safe must not hand its ID back for submit.
    if (result.status === 'open') {
      return { status: 409, body: { ok: false, error: 'payment_processing' } };
    }
  }
  // The amount of this order, shown by the order page. A page built before the price change shows its own lower
  // figure instead, so it gets no payment form for a dearer order. A failed charge is named by the order itself.
  const amountCents = assistedApplicationExpectedAmountCents(order);
  if (!failedCharge && amountCents > quotedAmountCents && (result.status === 'open' || result.status === 'renewed')) {
    return { status: 409, body: { ok: false, error: 'assisted_application_price_changed' } };
  }
  if (result.status === 'open') {
    const provider = paymentProviderFor(order);
    if (provider === SUMUP_PAYMENT_PROVIDER) {
      return { status: 200, body: { ok: true, status: 'open', paymentProvider: SUMUP_PAYMENT_PROVIDER, checkoutId: checkoutIdFor(order), orderId, amountCents } };
    }
    if (result.session?.url) return { status: 200, body: { ok: true, status: 'open', paymentProvider: 'stripe', url: result.session.url, orderId, amountCents } };
  }
  if (result.status === 'renewed') {
    if (paymentProviderFor(order) === SUMUP_PAYMENT_PROVIDER) {
      return { status: 200, body: {
        ok: true, status: 'open', paymentProvider: SUMUP_PAYMENT_PROVIDER, checkoutId: result.checkoutId, orderId, amountCents,
        ...(verifyPaymentStatus && retryTerminalCheckout ? { recoveryState: 'retryable' } : {}),
      } };
    }
    if (result.session?.url) return { status: 200, body: { ok: true, status: 'open', paymentProvider: 'stripe', url: result.session.url, orderId, amountCents } };
  }
  if (result.status === 'withdrawal_in_progress') return { status: 409, body: { ok: false, error: 'withdrawal_in_progress' } };
  if (result.status === 'in_progress') return { status: 409, body: { ok: false, error: 'payment_session_in_progress' } };
  if (result.status === 'waiting_provider') return { status: 409, body: { ok: false, error: 'payment_processing' } };
  return { status: 502, body: { ok: false, error: result.reason || 'payment_session_unavailable' } };
}
