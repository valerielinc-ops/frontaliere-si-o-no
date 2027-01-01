import { hasUnpaidSubmissionDecline } from './assistedApplicationConstants.js';
/**
 * «Paga dopo»: the candidate registers a card instead of paying now; the fee is charged once, after the
 * application was sent (assistedApplicationSubmissionCharge.js). Its amount is fixed here, in
 * `paymentAuthorization.amountCents`, from the price the page showed, and never raised for that registration.
 *
 * `createAssistedApplicationCardSetup` (this file) opens a 0 € SumUp checkout (`SETUP_RECURRING_PAYMENT`) that
 * the payment widget completes with 3DS. Only a checkout that SumUp itself reports `PAID`, with an `active`
 * mandate and a card token, authorizes the order: a PENDING checkout already carries a token, with an
 * `inactive` mandate, and proves nothing. The webhook and the periodic reconciliation both end in
 * `applyCardSetupCheckout`, which is idempotent.
 *
 * The order keeps its immediate-payment checkout as it is; if that one is paid after all, the order is `paid` and nothing
 * else is charged.
 */

import { FieldValue } from 'firebase-admin/firestore';
import { createHash, randomUUID } from 'node:crypto';
import { db as defaultDb, verifyCaller } from './stripePublisherCore.js';
import { getRemoteConfigValue } from './remoteConfigSecrets.js';
import {
  ASSISTED_APPLICATIONS_COLLECTION,
  ASSISTED_APPLICATION_ON_SUBMISSION_MAX_OPEN,
  ASSISTED_APPLICATION_ORDER_ID_RE,
  ASSISTED_APPLICATION_PAYMENT_OPTIONS,
  ASSISTED_APPLICATION_PAYMENT_SECRETS_COLLECTION,
  ASSISTED_APPLICATION_PAY_ON_SUBMISSION_RC_KEY,
  assistedApplicationQuotedOnSubmissionAmountCents,
} from './assistedApplicationConstants.js';
import { buildAssistedApplicationEvent } from './assistedApplicationAudit.js';
import {
  SUMUP_REFERENCE_KINDS,
  parseSumUpCheckoutReference,
  sumUpSetupCheckoutReference,
} from './sumupCheckoutReference.js';
import { isAutomationAgent, isCrawlerVisitorAgent } from './lib/returnVisit.js';
import * as sumupCore from './sumupAssistedApplicationCore.js';
import { isSpontaneousJobId } from './lib/spontaneousApplication.js';
import { postingClosedForSale } from './assistedApplicationSaleCheck.js';
import { authorizedAmountCents, defaultSumUpClient } from './assistedApplicationSubmissionCharge.js';

const { ON_SUBMISSION } = ASSISTED_APPLICATION_PAYMENT_OPTIONS;
const VALID_LOCALES = new Set(['it', 'en', 'de', 'fr']);
const TEXT_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,79}$/;
// An immediate-payment checkout that expired or was never confirmed leaves the order retryable; anything else (an amount
// mismatch, a refund) does not become a card registration.
const RETRYABLE_FAILURES = new Set(['checkout_session_expired', 'payment_not_confirmed']);
/** Orders of the same candidate that count against the cap: authorized and not yet sent, withdrawn or closed. */
const ENDED_SUBMISSION_STATUSES = new Set(['submitted', 'withdrawn', 'refunded', 'closed']);

/** `on` switches new registrations on; anything else (or a read that fails) leaves them off. */
export async function isPayOnSubmissionEnabled(read = getRemoteConfigValue) {
  try {
    return String(await read(ASSISTED_APPLICATION_PAY_ON_SUBMISSION_RC_KEY) ?? '').trim().toLowerCase() === 'on';
  } catch {
    return false;
  }
}

/** One line per failed step: name and HTTP status only, never a response body, token, e-mail or customer reference. */
function logSetupFailure(step, error) {
  console.error(`[assistedApplicationCardSetup] ${step} failed`, error?.name, error?.status ?? '');
}

/** The SumUp customer of a candidate: derived from the uid, never the uid itself. */
export function sumUpCustomerIdFor(userId) {
  return `fc_${createHash('sha256').update(`assisted-application-customer:${String(userId)}`).digest('hex').slice(0, 40)}`;
}

function heldSlot(order) {
  return order?.paymentOption === ON_SUBMISSION && order.paymentStatus === 'authorized'
    && !ENDED_SUBMISSION_STATUSES.has(order.submissionStatus)
    && !order.candidateStaleArchivedAt && order.submissionCharge?.status !== 'not_due';
}

/** What the candidate's other «paga dopo» orders say: how many hold a slot, and whether one is still unpaid. */
export async function payOnSubmissionStanding(firestore, userId, exceptOrderId) {
  const snapshot = await firestore.collection(ASSISTED_APPLICATIONS_COLLECTION)
    .where('userId', '==', userId)
    .where('paymentOption', '==', ON_SUBMISSION)
    .limit(100)
    .get();
  let open = 0;
  let unpaidFailure = false;
  for (const doc of snapshot.docs || []) {
    if (doc.id === exceptOrderId) continue;
    const order = doc.data() || {};
    if (heldSlot(order)) open += 1;
    if (hasUnpaidSubmissionDecline(order) || order.unpaidWithdrawal?.status === 'sent') unpaidFailure = true;
  }
  return { open, unpaidFailure };
}

function requestUserAgent(req) {
  const value = typeof req?.get === 'function' ? req.get('user-agent') : req?.headers?.['user-agent'];
  return Array.isArray(value) ? String(value[0] || '') : String(value || '');
}

function reply(status, body) {
  return { status, body };
}

function providerAmountCents(checkout) {
  const amount = checkout?.amount;
  return typeof amount === 'number' && Number.isFinite(amount) ? Math.round(amount * 100) : null;
}

function authorizationFor(amountCents, textVersion, locale) {
  return { amountCents, currency: 'EUR', textVersion, locale, acceptedAt: FieldValue.serverTimestamp() };
}

/**
 * The amount the open registration authorizes, lowered first to what this page shows: the 0 € checkout carries
 * no amount, so the authorization is what the card will be charged, whichever tab completes the form.
 */
async function capOpenAuthorization(firestore, orderRef, checkoutId, quoted, textVersion, locale) {
  return firestore.runTransaction(async (transaction) => {
    const current = await transaction.get(orderRef);
    const data = current.exists ? current.data() || {} : {};
    const amount = authorizedAmountCents(data);
    if (data.cardSetup?.checkoutId !== checkoutId || data.cardSetup?.status !== 'pending') return amount;
    if (amount !== null && amount <= quoted) return amount;
    transaction.set(orderRef, {
      paymentAuthorization: authorizationFor(quoted, textVersion, locale),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return quoted;
  });
}

/**
 * Open (or resume) the card registration of an order. POST `{ orderId, acceptedTextVersion, locale,
 * quotedPriceEurCents }` with the candidate's Firebase token. Replies `{ ok, checkoutId, orderId, status:
 * 'pending', amountCents }`, or `status: 'authorized'` when the card is already registered. `amountCents` is
 * what the card will be charged.
 */
export async function handleCreateAssistedApplicationCardSetup(req, deps = {}, bodyOverrides = {}) {
  const {
    db = defaultDb,
    verify = verifyCaller,
    readFlag = isPayOnSubmissionEnabled,
    getProvider = (...args) => sumupCore.getAssistedApplicationPaymentProvider(...args),
    sumup = defaultSumUpClient,
    postingClosed = ({ order }) => postingClosedForSale(order, { entry: 'pay_later' }),
  } = deps;
  if (req.method !== 'POST') return reply(405, { ok: false, error: 'method_not_allowed' });
  const userAgent = requestUserAgent(req);
  if (isCrawlerVisitorAgent(userAgent) || isAutomationAgent(userAgent)) {
    return reply(403, { ok: false, error: 'automation_not_allowed' });
  }
  const decoded = await verify(req);
  if (!decoded) return reply(401, { ok: false, error: 'unauthenticated' });
  const userId = String(decoded.uid || '');
  const body = { ...(req.body || {}), ...bodyOverrides };
  const orderId = String(body.orderId ?? '').trim();
  const textVersion = String(body.acceptedTextVersion ?? '').trim();
  const locale = String(body.locale ?? '').trim();
  if (!userId || !ASSISTED_APPLICATION_ORDER_ID_RE.test(orderId) || !TEXT_VERSION_RE.test(textVersion) || !VALID_LOCALES.has(locale)) {
    return reply(400, { ok: false, error: 'invalid_request' });
  }

  const firestore = db();
  const orderRef = firestore.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  const quoted = assistedApplicationQuotedOnSubmissionAmountCents(body);
  if (quoted === null) return reply(400, { ok: false, error: 'invalid_quoted_price' });
  const snapshot = await orderRef.get();
  if (!snapshot.exists) return reply(404, { ok: false, error: 'order_not_found' });
  const order = snapshot.data() || {};
  if (String(order.userId || '') !== userId) return reply(403, { ok: false, error: 'forbidden' });
  const retryTerminalCheckout = body.retryTerminalCheckout === true;
  const verifyPaymentStatus = body.verifyPaymentStatus === true || retryTerminalCheckout;
  const markPaymentAttemptStarted = body.markPaymentAttemptStarted === true;
  const expectedCheckoutId = typeof body.expectedCheckoutId === 'string' ? body.expectedCheckoutId.trim() : '';
  // A repeat after the card was registered is not a new registration: it answers whatever the switch says.
  if (order.paymentOption === ON_SUBMISSION && order.cardSetup?.status === 'authorized') {
    if (verifyPaymentStatus && (!expectedCheckoutId || expectedCheckoutId !== order.cardSetup.checkoutId)) {
      return reply(409, { ok: false, error: 'payment_processing' });
    }
    return reply(200, { ok: true, orderId, status: 'authorized', amountCents: authorizedAmountCents(order) });
  }
  const unavailable = reply(409, { ok: false, error: 'pay_on_submission_unavailable' });
  const enabled = await readFlag();
  if (!enabled && (!verifyPaymentStatus || retryTerminalCheckout)) return unavailable;
  let provider = '';
  try { provider = await getProvider(); } catch { provider = ''; }
  if (provider !== sumupCore.SUMUP_PAYMENT_PROVIDER || order.paymentProvider !== sumupCore.SUMUP_PAYMENT_PROVIDER) return unavailable;
  if (order.billingMode === 'application_concierge') return unavailable;
  // A posting pasted as a link is paid at once, the single way of that product.
  if (order.jobSource === 'external_link') return unavailable;
  const retryable = order.paymentStatus === 'pending'
    || (order.paymentStatus === 'failed' && RETRYABLE_FAILURES.has(String(order.paymentFailureReason || '')));
  if (!retryable) return unavailable;

  // A closed ad takes no card either. A pure status check opens nothing, and a card already registered at SumUp
  // is recognized below whatever the ad says now. The checkout of a spontaneous order already read its channel.
  const postingLook = (verifyPaymentStatus && !retryTerminalCheckout) || isSpontaneousJobId(order.jobId)
    ? false
    : postingClosed({ order });
  const jobUnavailable = reply(409, { ok: false, error: 'job_unavailable' });

  const customerId = sumUpCustomerIdFor(userId);
  let attempt = Number(order.cardSetup?.attempt) || 1;
  const existing = order.cardSetup || null;
  if (markPaymentAttemptStarted && (!existing?.checkoutId || existing.status !== 'pending'
    || expectedCheckoutId !== existing.checkoutId)) {
    return reply(409, { ok: false, error: 'payment_processing' });
  }
  if (existing?.checkoutId && (existing.status === 'pending' || verifyPaymentStatus)) {
    if (verifyPaymentStatus && (!expectedCheckoutId || expectedCheckoutId.length > 200
      || expectedCheckoutId !== existing.checkoutId)) {
      return reply(409, { ok: false, error: 'payment_processing' });
    }
    // Reuse the open checkout; a settled one decides what happens next.
    let checkout;
    try {
      checkout = await sumup.retrieveCheckout(existing.checkoutId);
    } catch (error) {
      logSetupFailure('retrieve checkout', error);
      return reply(502, { ok: false, error: 'card_setup_unavailable' });
    }
    const status = String(checkout?.status || '').toUpperCase();
    const parsed = parseSumUpCheckoutReference(checkout?.checkout_reference);
    if (checkout?.id !== existing.checkoutId || parsed?.kind !== SUMUP_REFERENCE_KINDS.SETUP
      || parsed.entityId !== orderId || parsed.attempt !== Number(existing.attempt)
      || providerAmountCents(checkout) !== 0 || String(checkout?.currency || '').toUpperCase() !== 'EUR'
      || checkout?.customer_id !== customerId) {
      logSetupFailure('checkout reference check', { name: 'ReferenceMismatch' });
      return verifyPaymentStatus
        ? reply(409, { ok: false, error: 'payment_processing' })
        : reply(502, { ok: false, error: 'card_setup_unavailable' });
    }
    if (status === 'PENDING') {
      if (await postingLook) return jobUnavailable;
      const amountCents = await capOpenAuthorization(firestore, orderRef, existing.checkoutId, quoted, textVersion, locale);
      if (markPaymentAttemptStarted) {
        const marked = await firestore.runTransaction(async (transaction) => {
          const current = await transaction.get(orderRef);
          const data = current.exists ? current.data() || {} : {};
          const currentSetup = data.cardSetup || {};
          if (data.userId !== userId || currentSetup.checkoutId !== existing.checkoutId
            || Number(currentSetup.attempt) !== Number(existing.attempt) || currentSetup.status !== 'pending'
            || (currentSetup.submissionStartedCheckoutId === existing.checkoutId && currentSetup.submissionStartedAt)) return false;
          transaction.set(orderRef, { cardSetup: {
            submissionStartedCheckoutId: existing.checkoutId,
            submissionStartedAt: FieldValue.serverTimestamp(),
          }, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
          return true;
        });
        return marked
          ? reply(200, { ok: true, orderId, checkoutId: existing.checkoutId, status: 'pending', attemptRecorded: true })
          : reply(409, { ok: false, error: 'payment_processing' });
      }
      // The provider lookup may take long enough for another request to persist its
      // pre-submit marker. Decide retryable vs pending from the latest document in a
      // transaction so a stale snapshot cannot reopen a live 3DS challenge.
      const recoveryState = await firestore.runTransaction(async (transaction) => {
        const current = await transaction.get(orderRef);
        const data = current.exists ? current.data() || {} : {};
        const currentSetup = data.cardSetup || {};
        if (data.userId !== userId || currentSetup.checkoutId !== existing.checkoutId
          || Number(currentSetup.attempt) !== Number(existing.attempt)) return { kind: 'changed' };
        if (currentSetup.status === 'authorized' || data.paymentStatus === 'authorized') {
          return { kind: 'authorized', amountCents: authorizedAmountCents(data) };
        }
        if (currentSetup.status !== 'pending') return { kind: 'changed' };
        const attemptStarted = currentSetup.submissionStartedCheckoutId === existing.checkoutId
          && Boolean(currentSetup.submissionStartedAt);
        return { kind: attemptStarted ? 'pending' : 'retryable', amountCents: authorizedAmountCents(data) };
      });
      if (recoveryState.kind === 'changed') return reply(409, { ok: false, error: 'payment_processing' });
      if (recoveryState.kind === 'authorized') {
        return reply(200, { ok: true, orderId, status: 'authorized', amountCents: recoveryState.amountCents });
      }
      const attemptStarted = recoveryState.kind === 'pending';
      if (attemptStarted && !verifyPaymentStatus) {
        return reply(200, {
          ok: true, paymentProvider: sumupCore.SUMUP_PAYMENT_PROVIDER, checkoutId: existing.checkoutId, orderId,
          status: 'pending', amountCents, recoveryState: 'pending',
        });
      }
      return reply(200, {
        ok: true, paymentProvider: sumupCore.SUMUP_PAYMENT_PROVIDER, checkoutId: existing.checkoutId, orderId,
        status: 'pending', amountCents: recoveryState.amountCents ?? amountCents,
        ...(verifyPaymentStatus ? { recoveryState: recoveryState.kind } : {}),
      });
    }
    if (status === 'PAID') {
      await applyCardSetupCheckout(checkout, { db: () => firestore, sumup });
      const fresh = (await orderRef.get()).data() || {};
      return fresh.cardSetup?.status === 'authorized'
        ? reply(200, { ok: true, orderId, status: 'authorized', amountCents: authorizedAmountCents(fresh) })
        : verifyPaymentStatus ? reply(409, { ok: false, error: 'payment_processing' }) : unavailable;
    }
    if (verifyPaymentStatus) {
      if (!['FAILED', 'EXPIRED'].includes(status)) {
        return reply(409, { ok: false, error: 'payment_processing' });
      }
      const latest = await firestore.runTransaction(async (transaction) => {
        const current = await transaction.get(orderRef);
        const data = current.exists ? current.data() || {} : {};
        const currentSetup = data.cardSetup || {};
        if (data.userId !== userId || currentSetup.checkoutId !== existing.checkoutId
          || Number(currentSetup.attempt) !== Number(existing.attempt) || currentSetup.status === 'creating') {
          return { kind: 'changed' };
        }
        if (currentSetup.status === 'authorized' || data.paymentStatus === 'authorized') {
          return { kind: 'authorized', amountCents: authorizedAmountCents(data) };
        }
        return { kind: 'terminal' };
      });
      if (latest.kind === 'changed') return reply(409, { ok: false, error: 'payment_processing' });
      if (latest.kind === 'authorized') {
        return reply(200, { ok: true, orderId, status: 'authorized', amountCents: latest.amountCents });
      }
      // A status check only confirms the checkout already on screen. A separate, explicit create request may
      // open the next attempt only after SumUp says the checkout expired. FAILED describes an attempt and
      // does not fence provider processing, so it must never authorize a replacement checkout.
      if (!retryTerminalCheckout || status === 'FAILED') {
        return reply(200, {
          ok: true, orderId, checkoutId: existing.checkoutId, status: 'terminal', recoveryState: 'terminal', terminalStatus: status,
        });
      }
      attempt = Number(existing.attempt) + 1;
    }
    attempt = Number(existing.attempt) + 1;
  } else if (existing && existing.status !== 'creating') {
    if (verifyPaymentStatus) return reply(409, { ok: false, error: 'payment_processing' });
    attempt = (Number(existing.attempt) || 0) + 1;
  } else if (verifyPaymentStatus) {
    // A response to the replacement create may have been lost while its unique
    // reservation remained in Firestore. An explicit retry tied to the prior
    // checkout can reuse that same attempt/reference and publish only after the
    // provider checkout is re-read and the reservation is atomically matched.
    const recoveringReservation = retryTerminalCheckout && existing?.status === 'creating'
      && Boolean(existing.reservationId) && expectedCheckoutId
      && existing.previousCheckoutId === expectedCheckoutId;
    if (!recoveringReservation) return reply(409, { ok: false, error: 'payment_processing' });
    attempt = Number(existing.attempt);
  }

  if (await postingLook) return jobUnavailable;
  const standing = await payOnSubmissionStanding(firestore, userId, orderId);
  if (standing.unpaidFailure) return unavailable;
  if (standing.open >= ASSISTED_APPLICATION_ON_SUBMISSION_MAX_OPEN) {
    return reply(409, { ok: false, error: 'pay_on_submission_limit' });
  }

  // A unique owner prevents concurrent clicks or network retries from creating two checkouts for one attempt.
  // Ambiguous provider failures leave this reservation locked: later requests cannot guess whether SumUp made it.
  let reservationId = randomUUID();
  const reserved = await firestore.runTransaction(async (transaction) => {
    const current = await transaction.get(orderRef);
    const data = current.exists ? current.data() || {} : null;
    if (!data || data.userId !== userId) return false;
    const stillRetryable = data.paymentStatus === 'pending'
      || (data.paymentStatus === 'failed' && RETRYABLE_FAILURES.has(String(data.paymentFailureReason || '')));
    const currentAttempt = Number(data.cardSetup?.attempt) || 0;
    if (!stillRetryable || currentAttempt > attempt) return false;
    if (currentAttempt === attempt && data.cardSetup?.status === 'pending') return false;
    // A previous provider request may have succeeded while its response was lost. Reuse its exact
    // reservation and checkout reference: SumUp's duplicate-reference recovery returns the same ID.
    // This lets an explicit retry recover the unknown create without permitting a second checkout.
    if (currentAttempt === attempt && data.cardSetup?.status === 'creating') {
      if (typeof data.cardSetup?.reservationId !== 'string' || !data.cardSetup.reservationId) return false;
      if (retryTerminalCheckout && data.cardSetup.previousCheckoutId !== expectedCheckoutId) return false;
      reservationId = data.cardSetup.reservationId;
    }
    // A concurrent request of the same attempt may have promised less: that promise stands.
    const promised = Number(data.cardSetup?.attempt) === attempt ? authorizedAmountCents(data) : null;
    transaction.set(orderRef, {
      cardSetup: {
        checkoutId: null,
        attempt,
        status: 'creating',
        reservationId,
        previousCheckoutId: currentAttempt === attempt && data.cardSetup?.status === 'creating'
          ? data.cardSetup.previousCheckoutId || null
          : (typeof data.cardSetup?.checkoutId === 'string' ? data.cardSetup.checkoutId : null),
        startedAt: currentAttempt === attempt && data.cardSetup?.status === 'creating'
          ? data.cardSetup.startedAt : Date.now(),
      },
      ...(promised !== null && promised < quoted ? {} : { paymentAuthorization: authorizationFor(quoted, textVersion, locale) }),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return true;
  });
  if (!reserved) return reply(409, { ok: false, error: 'pay_on_submission_unavailable' });

  let checkoutId;
  let step = 'create customer';
  try {
    await sumup.createCustomer({ customerId });
    step = 'create setup checkout';
    const created = await sumup.createSetupCheckout({
      checkoutReference: sumUpSetupCheckoutReference(orderId, attempt),
      customerId,
      redirectUrl: typeof order.orderPageUrl === 'string' && order.orderPageUrl.startsWith('https://') ? order.orderPageUrl : undefined,
    });
    checkoutId = String(created?.id || '');
  } catch (error) {
    logSetupFailure(step, error);
    return reply(502, { ok: false, error: 'card_setup_unavailable' });
  }
  if (!checkoutId) {
    logSetupFailure('create setup checkout (no id)', { name: 'MissingCheckoutId' });
    return reply(502, { ok: false, error: 'card_setup_unavailable' });
  }

  let verifiedCheckout;
  try {
    verifiedCheckout = await sumup.retrieveCheckout(checkoutId);
  } catch (error) {
    logSetupFailure('verify created checkout', error);
    return reply(502, { ok: false, error: 'card_setup_unavailable' });
  }
  const verifiedReference = parseSumUpCheckoutReference(verifiedCheckout?.checkout_reference);
  if (verifiedCheckout?.id !== checkoutId || verifiedReference?.kind !== SUMUP_REFERENCE_KINDS.SETUP
    || verifiedReference.entityId !== orderId || verifiedReference.attempt !== attempt
    || providerAmountCents(verifiedCheckout) !== 0
    || String(verifiedCheckout?.currency || '').toUpperCase() !== 'EUR'
    || verifiedCheckout?.customer_id !== customerId
    || String(verifiedCheckout?.status || '').toUpperCase() !== 'PENDING') {
    logSetupFailure('created checkout check', { name: 'ReferenceMismatch' });
    return reply(502, { ok: false, error: 'card_setup_unavailable' });
  }

  let amountCents = null;
  const published = await firestore.runTransaction(async (transaction) => {
    const current = await transaction.get(orderRef);
    const data = current.exists ? current.data() || {} : null;
    if (!data || data.userId !== userId || Number(data.cardSetup?.attempt) !== attempt
      || data.cardSetup?.status !== 'creating' || data.cardSetup?.reservationId !== reservationId) return false;
    amountCents = authorizedAmountCents(data);
    transaction.set(orderRef, {
      cardSetup: { checkoutId, attempt, status: 'pending', reservationId: null },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return true;
  });
  if (!published) return reply(409, { ok: false, error: 'pay_on_submission_unavailable' });
  return reply(200, {
    ok: true, paymentProvider: sumupCore.SUMUP_PAYMENT_PROVIDER, checkoutId, orderId, status: 'pending', amountCents,
    ...(retryTerminalCheckout ? { recoveryState: 'retryable' } : {}),
  });
}

/**
 * A separate deployment boundary for an ambiguous widget response. Keeping this path distinct from checkout
 * creation means an older backend answers 404 to a new client's status check instead of silently running the
 * legacy branch that may create a replacement for an unrecognized provider state.
 */
export async function handleVerifyAssistedApplicationCardSetup(req, deps = {}) {
  if (req.method !== 'POST') return reply(405, { ok: false, error: 'method_not_allowed' });
  const body = req.body || {};
  if (typeof body.expectedCheckoutId !== 'string' || !body.expectedCheckoutId.trim()) {
    return reply(400, { ok: false, error: 'invalid_request' });
  }
  // Keep the Express request object intact: authentication and headers use
  // methods inherited from express.request. Only normalized internal mode
  // overrides are passed separately, and this endpoint cannot create retries.
  return handleCreateAssistedApplicationCardSetup(req, deps, {
    verifyPaymentStatus: true,
    retryTerminalCheckout: false,
  });
}

/** The verdict on a card-registration checkout: only a PAID one with an active mandate and a token authorizes. */
function setupVerdict(checkout, { customerId }) {
  const status = String(checkout?.status || '').toUpperCase();
  const token = typeof checkout?.payment_instrument?.token === 'string' ? checkout.payment_instrument.token : '';
  const mandate = String(checkout?.mandate?.status || '').toLowerCase();
  if (providerAmountCents(checkout) !== 0 || String(checkout?.currency || '').toUpperCase() !== 'EUR') return { kind: 'mismatch' };
  if (checkout?.customer_id !== customerId) return { kind: 'mismatch' };
  if (status === 'PAID') return token && mandate === 'active' ? { kind: 'authorized', token } : { kind: 'unusable' };
  if (['FAILED', 'EXPIRED'].includes(status)) return { kind: 'failed', status: status === 'EXPIRED' ? 'expired' : 'failed' };
  return { kind: 'pending' };
}

/**
 * Apply one provider-verified card-registration checkout (webhook and reconciliation). Idempotent: a second
 * delivery, or the immediate payment arriving first, changes nothing.
 */
export async function applyCardSetupCheckout(checkout, { db: dbOption = defaultDb, ts = FieldValue.serverTimestamp(), sumup = defaultSumUpClient } = {}) {
  const parsed = parseSumUpCheckoutReference(checkout?.checkout_reference);
  const checkoutId = String(checkout?.id || '');
  if (!checkoutId || parsed?.kind !== SUMUP_REFERENCE_KINDS.SETUP) return { handled: false, reason: 'not_a_card_setup' };
  const firestore = typeof dbOption === 'function' ? dbOption() : dbOption;
  const orderId = parsed.entityId;
  const orderRef = firestore.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  const secretsRef = firestore.collection(ASSISTED_APPLICATION_PAYMENT_SECRETS_COLLECTION).doc(orderId);
  const preview = await orderRef.get();
  const previewOrder = preview.exists ? preview.data() || {} : null;
  if (!previewOrder || previewOrder.paymentProvider !== sumupCore.SUMUP_PAYMENT_PROVIDER) {
    return { handled: false, reason: 'order_reference_mismatch' };
  }
  const customerId = sumUpCustomerIdFor(previewOrder.userId);
  const verdict = setupVerdict(checkout, { customerId });
  if (verdict.kind === 'mismatch') return { handled: false, reason: 'setup_checkout_mismatch' };
  // The cap is checked again here: several registrations may have been opened before the first was completed.
  const standing = verdict.kind === 'authorized'
    ? await payOnSubmissionStanding(firestore, previewOrder.userId, orderId)
    : { open: 0, unpaidFailure: false };

  let outcome = 'ignored';
  await firestore.runTransaction(async (transaction) => {
    outcome = 'ignored';
    const snapshot = await transaction.get(orderRef);
    const order = snapshot.exists ? snapshot.data() || {} : null;
    const setup = order?.cardSetup;
    if (!order || !setup || setup.checkoutId !== checkoutId || Number(setup.attempt) !== parsed.attempt) {
      outcome = 'reference_mismatch';
      return;
    }
    if (setup.status === 'authorized') { outcome = 'already_authorized'; return; }
    if (verdict.kind === 'pending') return;
    const payable = order.paymentStatus === 'pending'
      || (order.paymentStatus === 'failed' && RETRYABLE_FAILURES.has(String(order.paymentFailureReason || '')));
    if (verdict.kind === 'failed' || verdict.kind === 'unusable') {
      if (setup.status === 'pending') {
        transaction.set(orderRef, { cardSetup: { status: verdict.kind === 'failed' ? verdict.status : 'failed' }, updatedAt: ts }, { merge: true });
        outcome = 'setup_failed';
      }
      return;
    }
    // verdict: authorized
    if (!payable) { outcome = 'order_not_payable'; return; }
    if (standing.unpaidFailure || standing.open >= ASSISTED_APPLICATION_ON_SUBMISSION_MAX_OPEN) {
      transaction.set(orderRef, { cardSetup: { status: 'limit_reached' }, updatedAt: ts }, { merge: true });
      outcome = 'limit_reached';
      return;
    }
    transaction.set(secretsRef, {
      orderId, userId: order.userId, customerId, token: verdict.token, setupCheckoutId: checkoutId,
      setupAttempt: parsed.attempt, createdAt: ts,
    });
    transaction.set(orderRef, {
      paymentStatus: 'authorized',
      paymentOption: ON_SUBMISSION,
      submissionStatus: 'awaiting_upload',
      authorizedAt: ts,
      paymentFailureReason: null,
      chargePending: true,
      cardToDeactivate: false,
      cardSetup: { status: 'authorized' },
      submissionCharge: { status: 'scheduled', attempt: 0, nextAttempt: 1, dueAt: null, lastError: null, chargedAt: null },
      updatedAt: ts,
    }, { merge: true });
    transaction.set(orderRef.collection('events').doc(`payment-authorized-${parsed.attempt}`), buildAssistedApplicationEvent('payment_authorized', {
      actorEmail: 'sumup_webhook',
      amountCents: authorizedAmountCents(order),
      textVersion: order.paymentAuthorization?.textVersion || null,
    }));
    outcome = 'authorized';
  });

  if (verdict.kind === 'authorized' && ['order_not_payable', 'limit_reached'].includes(outcome)) {
    // A card registered for nothing: switch it off right away (best effort).
    try { await sumup.deactivateCard({ customerId, token: verdict.token }); } catch (error) { logSetupFailure('deactivate unrecorded card', error); }
  }
  return { handled: true, target: 'card_setup', outcome, paymentStatus: 'unpaid' };
}
