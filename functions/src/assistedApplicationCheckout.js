import { coordinateUnpaidWithdrawalPayment } from './assistedApplicationUnpaidWithdrawal.js';
import { resolveCandidateProposalCheckout } from './candidateApplicationProposals.js';
/**
 * One-off payment checkout for the assisted-application funnel (#6405).
 *
 * The browser may request a session, but it never writes payment state. The
 * only transition to `paymentStatus: 'paid'` lives in
 * handleAssistedApplicationWebhookEvent, dispatched by the signed Stripe
 * webhook or the verified SumUp callback.
 */

import { FieldValue } from 'firebase-admin/firestore';
import { createHash } from 'node:crypto';
import { db, getStripe, verifyCaller } from './stripePublisherCore.js';
import {
  ASSISTED_APPLICATIONS_COLLECTION,
  unpaidWithdrawalBlocksPayment,
  assistedApplicationExpectedAmountCents,
  assistedApplicationQuotedAmountCents,
  ASSISTED_APPLICATION_CHECKOUT_INITIATIONS,
} from './assistedApplicationConstants.js';
import { APPLICATION_CONCIERGE_SERVICES_COLLECTION } from './applicationConciergeConstants.js';
import { preflightExistingCvEligibility } from './applicationConciergeEligibility.js';
import { publicFitGaps, readCachedFitVerdict, storeFitVerdict, takeFitAnalysis } from './assistedApplicationFitVerdict.js';
import {
  createSumUpAssistedApplicationCheckout,
  retrieveSumUpCheckout,
  getAssistedApplicationPaymentProvider,
  SUMUP_PAYMENT_PROVIDER,
} from './sumupAssistedApplicationCore.js';
import { matchesSumUpCheckoutReference } from './sumupCheckoutReference.js';
import { isAutomationAgent, isCrawlerVisitorAgent } from './lib/returnVisit.js';
import { localeFromSiteUrl } from './assistedApplicationNotifications.js';
import {
  EXTERNAL_JOB_SOURCE, externalCheckoutFields, isExternalPostingId, isPasteLinkEnabled, readExternalPosting,
} from './assistedApplicationExternalPosting.js';
import {
  isSpontaneousApplicationsEnabled, readSpontaneousChannel, spontaneousAlreadyApplied, spontaneousCheckoutFields,
} from './assistedApplicationSpontaneous.js';
import { SPONTANEOUS_APPLICATION_KIND, isSpontaneousJobId } from './lib/spontaneousApplication.js';
import { postingClosedForSale } from './assistedApplicationSaleCheck.js';

export const ASSISTED_APPLICATION_PRODUCT = 'assisted_application';
export const ASSISTED_APPLICATION_CURRENCY = 'eur';
// v2 (2026-09-30): the mandate names the employer's terms accepted on the candidate's behalf.
// The version an application of the automated search records (applicationConciergeCore.js): its candidate gave
// the concierge's own consent, never the page's mandate v3 (services/assistedApplicationExperiment.ts), so it
// stays v2; Terms 6.5 of 2026-11-11 hold for it through its billing mode (refundEndsAtStart).
export const ASSISTED_APPLICATION_CONSENT_VERSION = 'assisted-application-v2';

const ASSISTED_APPLICATION_CHECKOUT_REQUESTS_COLLECTION = 'assisted_application_checkout_requests';
// `offerwall_fallback`: the paid offer opened because the job-board Offerwall
// could not load (JobBoard handleRewardedApplicationUnavailable).
const VALID_VARIANTS = new Set(['control', 'assisted_application', 'offerwall_fallback']);
const VALID_COPY_VARIANTS = new Set(['control', 'time_saved', 'portal_relief', 'handled_for_you']);
const VALID_LAYOUT_VARIANTS = new Set(['control', 'variant_7', 'proposal_5', 'proposal_b']);
const VALID_PRICE_VARIANTS = new Set(['control', 'discount_reference', 'discount_percent', 'discount_savings']);
const VALID_LOCALES = new Set(['it', 'en', 'de', 'fr']);
const VALID_SALARY_SOURCES = new Set(['reported', 'existing', 'estimated']);
const VALID_CHECKOUT_INITIATIONS = new Set(Object.values(ASSISTED_APPLICATION_CHECKOUT_INITIATIONS));
const REQUEST_KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;

/** The open order asks more than this page showed: no payment form for it, and the order stays as it is. */
class AssistedApplicationPriceChangedError extends Error {}

class AssistedApplicationRequestConflictError extends Error {
  constructor() {
    super('assisted_application_request_conflict');
    this.name = 'AssistedApplicationRequestConflictError';
  }
}

function boundedString(value, max) {
  const result = String(value ?? '').trim();
  return result && result.length <= max ? result : '';
}

function positivePresentationNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 && number <= 1_000_000_000 ? number : null;
}

function presentationBaseSalary(value) {
  if (!value || typeof value !== 'object') return null;
  const rawValue = value.value && typeof value.value === 'object' ? value.value : value;
  const minValue = positivePresentationNumber(rawValue.minValue);
  const maxValue = positivePresentationNumber(rawValue.maxValue);
  if (!minValue && !maxValue) return null;
  const result = { value: {} };
  if (minValue) result.value.minValue = minValue;
  if (maxValue) result.value.maxValue = maxValue;
  const unitText = boundedString(rawValue.unitText, 20);
  const currency = boundedString(value.currency || rawValue.currency, 5).toUpperCase();
  if (unitText) result.value.unitText = unitText;
  if (/^[A-Z]{3}$/.test(currency)) result.currency = currency;
  return result;
}

function appendOrderId(url, orderId) {
  const parsed = new URL(url);
  parsed.searchParams.set('assisted_application_order_id', orderId);
  return parsed.toString();
}

function validHttpsUrl(value) {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function validRequestKey(value) {
  const result = boundedString(value, 128);
  return REQUEST_KEY_RE.test(result) ? result : '';
}

function requestUserAgent(req) {
  const value = typeof req?.get === 'function'
    ? req.get('user-agent')
    : req?.headers?.['user-agent'];
  return Array.isArray(value) ? String(value[0] || '') : String(value || '');
}

function isAutomatedCheckoutRequest(req) {
  const userAgent = requestUserAgent(req);
  return isCrawlerVisitorAgent(userAgent) || isAutomationAgent(userAgent);
}

function isFullChargeRefund(charge) {
  if (charge?.refunded === true) return true;
  const amount = Number(charge?.amount);
  const amountRefunded = Number(charge?.amount_refunded);
  return Number.isFinite(amount)
    && amount > 0
    && Number.isFinite(amountRefunded)
    && amountRefunded >= amount;
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalCheckoutOrder(order) {
  // Experiment attribution is presentation metadata, not checkout identity.
  // Keeping it out of this shape lets pre-experiment request keys resume safely.
  return {
    jobId: order.jobId,
    companyId: order.companyId,
    jobUrl: order.jobUrl,
    companyName: order.companyName,
    experimentVariant: order.experimentVariant,
    // A spontaneous application is a different purchase for each desired role; an ordinary order keeps its shape.
    ...(order.applicationKind === SPONTANEOUS_APPLICATION_KIND
      ? { applicationKind: order.applicationKind, desiredRole: order.desiredRole, desiredArea: order.desiredArea || '' }
      : {}),
  };
}

function payloadHashFor(order) {
  return sha256(JSON.stringify({
    version: 2,
    order: canonicalCheckoutOrder(order),
  }));
}

function sameCanonicalCheckoutOrder(left, right) {
  return JSON.stringify(canonicalCheckoutOrder(left))
    === JSON.stringify(canonicalCheckoutOrder(right));
}

function validOwnedId(value) {
  return /^[A-Za-z0-9_-]{1,200}$/.test(String(value || ''));
}

export async function acceptedConciergeApplicationFor({ firestore, userId, jobId, jobUrl }) {
  const services = firestore.collection(APPLICATION_CONCIERGE_SERVICES_COLLECTION);
  if (typeof services.where !== 'function') return null;
  const snapshot = await services.where('userId', '==', userId).get();
  for (const serviceDoc of snapshot.docs || []) {
    const service = serviceDoc.data() || {};
    if (service.userId !== userId) continue;
    const proposalsRef = serviceDoc.ref?.collection?.('proposals') || services.doc(serviceDoc.id).collection('proposals');
    const proposals = await proposalsRef.get();
    for (const proposalDoc of proposals.docs || []) {
      const proposal = proposalDoc.data() || {};
      if (proposal.status !== 'accepted' || !validOwnedId(proposal.childApplicationId)) continue;
      if (String(proposal.jobId || '') !== String(jobId || '') && String(proposal.jobUrl || '') !== String(jobUrl || '')) continue;
      return {
        serviceId: String(serviceDoc.id || ''),
        proposalId: String(proposalDoc.id || ''),
        childApplicationId: String(proposal.childApplicationId),
      };
    }
  }
  return null;
}

function shouldIgnoreAssistedApplicationWebhook(currentOrder, sessionId, paymentProvider = 'stripe') {
  if (!currentOrder) return false;
  const currentProvider = currentOrder.paymentProvider || 'stripe';
  if (currentProvider !== paymentProvider) return true;
  const currentSessionId = boundedString(
    paymentProvider === SUMUP_PAYMENT_PROVIDER
      ? currentOrder.sumupCheckoutId
      : currentOrder.stripeCheckoutSessionId || currentOrder.stripeSessionId,
    200,
  );
  if (currentSessionId && sessionId && currentSessionId !== sessionId) return true;
  if (currentOrder.submissionStatus === 'ready_for_manual_submission' && !payOnSubmissionOpen(currentOrder)) return true;
  // A hosted checkout can contain multiple payment attempts. A failed
  // attempt must remain upgradeable when a later callback for the same
  // checkout confirms payment.
  return ['paid', 'refunded'].includes(currentOrder.paymentStatus);
}

/**
 * «Paga dopo»: a card is registered (`authorized`) or its charge failed (`charge_failed`) and the fee is not paid
 * yet. Such an order is still worked on and must never be sent back to `awaiting_payment` / `failed` by a late
 * or negative callback of its immediate-payment checkout; a confirmed payment, though, always wins (the fee is paid).
 */
function payOnSubmissionOpen(order) {
  return order?.paymentOption === 'on_submission' && ['authorized', 'charge_failed'].includes(order?.paymentStatus);
}

function metadataForOrder(order, userId) {
  return {
    product: ASSISTED_APPLICATION_PRODUCT,
    paymentProvider: order.paymentProvider || 'stripe',
    orderId: order.orderId,
    jobId: order.jobId,
    jobUrl: order.jobUrl,
    companyName: order.companyName,
    jobTitle: order.jobTitle,
    experimentVariant: order.experimentVariant,
    copyVariant: order.copyVariant || 'control',
    layoutVariant: order.layoutVariant || 'control',
    priceVariant: order.priceVariant || 'control',
    userId,
    locale: order.locale || 'it',
  };
}

function checkoutAttemptFor(value) {
  const result = Number(value);
  return Number.isSafeInteger(result) && result > 0 ? result : 1;
}

function checkoutExpirySeconds(value) {
  const result = Number(value);
  return Number.isSafeInteger(result) && result > 0 ? result : null;
}

function checkoutHasExpired(record) {
  const expiresAt = checkoutExpirySeconds(record?.checkoutExpiresAt);
  return expiresAt !== null && expiresAt * 1000 <= Date.now();
}

function checkoutIdForRecord(record) {
  return record?.paymentProvider === SUMUP_PAYMENT_PROVIDER
    ? boundedString(record?.sumupCheckoutId, 200)
    : boundedString(record?.stripeCheckoutSessionId, 200);
}


function isTerminalCheckoutOrder(order) {
  if (order?.paymentStatus === 'paid') return false;
  if (checkoutHasExpired(order)) return true;
  return order?.checkoutSessionStatus === 'expired'
    || order?.checkoutSessionStatus === 'failed'
    || order?.paymentStatus === 'failed'
    || order?.paymentFailureReason === 'checkout_session_expired'
    || order?.paymentFailureReason === 'payment_not_confirmed'
    || order?.paymentFailureReason === 'amount_or_currency_missing_or_mismatch';
}

function stripeRequestKeyFor(requestRecord, requestKeyHash, checkoutAttempt) {
  const stored = boundedString(requestRecord?.stripeRequestKey, 128);
  if (stored) return stored;
  // Keep the pre-rotation key for ledgers written by the previous version.
  return checkoutAttempt === 1 ? requestKeyHash : requestKeyHash + ':' + checkoutAttempt;
}

function pendingOrderData(order, orderId, userId, requestKeyHash, checkoutAttempt, presentation, paymentProvider, amountCents) {
  return {
    orderId,
    userId,
    paymentProvider,
    // Presentation only (not part of the checkout identity): the concierge
    // emails are written in this locale and link back to this page.
    locale: presentation.locale,
    orderPageUrl: appendOrderId(presentation.successUrl, orderId),
    checkoutRequestKeyHash: requestKeyHash,
    checkoutAttempt,
    checkoutSessionStatus: 'creating',
    ...order,
    expectedAmountCents: amountCents,
    paymentStatus: 'pending',
    candidateProposalEmailDefault: true,
    submissionStatus: 'awaiting_payment',
    customerEmail: presentation.customerEmail || null,
    applicantName: null,
    applicantEmail: null,
    applicantPhone: null,
    cvStorageKey: null,
    cvUploadedAt: null,
    cvFileName: null,
    coverLetterStorageKey: null,
    consentVersion: null,
    consentedAt: null,
    submittedAt: null,
    refundedAt: null,
    stripePaymentIntentId: null,
    stripeChargeId: null,
    stripeRefundId: null,
    sumupCheckoutId: null,
    sumupTransactionId: null,
    sumupTransactionCode: null,
    checkoutExpiresAt: null,
    sumupRefundRequestId: null,
    sumupRefundRequestStatus: null,
    sumupRefundRequestedAt: null,
    sumupRefundAcceptedAt: null,
    sumupRefundId: null,
    retentionPurgedAt: null,
    ...(presentation.checkoutInitiation ? { checkoutInitiation: presentation.checkoutInitiation } : {}),
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
}

/** Presentation fields may be refreshed on an idempotent retry without changing checkout identity. */
function presentationFieldsFor(order) {
  const fields = {
    ...(order?.companyLogo ? { companyLogo: order.companyLogo } : {}),
    ...(order?.companyKey ? { companyKey: boundedString(order.companyKey, 200) } : {}),
    ...(order?.location ? { location: order.location } : {}),
    ...(order?.canton ? { canton: order.canton } : {}),
    ...(order?.contract ? { contract: boundedString(order.contract, 80) } : {}),
    ...(positivePresentationNumber(order?.salaryMin) ? { salaryMin: positivePresentationNumber(order.salaryMin) } : {}),
    ...(positivePresentationNumber(order?.salaryMax) ? { salaryMax: positivePresentationNumber(order.salaryMax) } : {}),
    ...(VALID_SALARY_SOURCES.has(order?.salarySource) ? { salarySource: order.salarySource } : {}),
    ...(order?.salaryCurrency && /^[A-Z]{3}$/.test(String(order.salaryCurrency).toUpperCase())
      ? { salaryCurrency: String(order.salaryCurrency).toUpperCase() } : {}),
    ...(presentationBaseSalary(order?.baseSalary) ? { baseSalary: presentationBaseSalary(order.baseSalary) } : {}),
    ...(order?.postedDate ? { postedDate: boundedString(order.postedDate, 40) } : {}),
    ...(order?.firstSeenAt ? { firstSeenAt: boundedString(order.firstSeenAt, 40) } : {}),
    ...(order?.sector ? { sector: boundedString(order.sector, 100) } : {}),
    ...(order?.category ? { category: boundedString(order.category, 100) } : {}),
  };
  return fields;
}

/** Create a pending order and a fixed-price, one-time payment checkout. */
export async function handleCreateAssistedApplicationCheckout(req) {
  if (req.method !== 'POST') {
    return { status: 405, body: { ok: false, error: 'method_not_allowed' } };
  }
  if (isAutomatedCheckoutRequest(req)) {
    return { status: 403, body: { ok: false, error: 'automation_not_allowed' } };
  }

  // Remote Config does not depend on the caller: read it while the token is verified.
  const providerRead = getAssistedApplicationPaymentProvider();
  providerRead.catch(() => {});
  const decoded = await verifyCaller(req);
  if (!decoded) return { status: 401, body: { ok: false, error: 'unauthenticated' } };

  let body = req.body || {};
  const userId = String(decoded.uid || '');
  // Read before the proposal, external-posting and spontaneous branches rebuild `body`. Not checkout identity.
  const checkoutInitiation = VALID_CHECKOUT_INITIATIONS.has(body.checkoutInitiation) ? body.checkoutInitiation : null;
  // What the page showed: it prices a new order and caps the order this request may be handed.
  const quotedAmountCents = assistedApplicationQuotedAmountCents(body);
  if (quotedAmountCents === null) return { status: 400, body: { ok: false, error: 'invalid_quoted_price' } };
  const proposalCheckout = Object.hasOwn(body, 'proposalId');
  const requestKey = validRequestKey(proposalCheckout ? body.proposalId : body.requestKey);
  if (!userId || !requestKey) {
    return { status: 400, body: { ok: false, error: 'invalid_request_key' } };
  }
  // Spontaneous application: the channel comes from the published file, never from the browser's word. The switch
  // is read here, so with it off (or the file unreadable) nothing below differs from an ordinary checkout.
  let spontaneousFields = null;
  if (!proposalCheckout && (body.applicationKind === SPONTANEOUS_APPLICATION_KIND || isSpontaneousJobId(body.jobId))) {
    if (!(await isSpontaneousApplicationsEnabled())) return { status: 404, body: { ok: false, error: 'spontaneous_unavailable' } };
    const lookup = await readSpontaneousChannel(body.jobId);
    if (lookup.status !== 'open') return { status: 409, body: { ok: false, error: 'spontaneous_channel_unavailable' } };
    const guessedLocale = VALID_LOCALES.has(body.locale) ? body.locale : (localeFromSiteUrl(boundedString(body.successUrl, 1000)) || 'it');
    const resolved = spontaneousCheckoutFields(lookup.channel, body, guessedLocale);
    if (!resolved.ok) return { status: resolved.status, body: { ok: false, error: resolved.error } };
    body = resolved.body;
    spontaneousFields = resolved.fields;
  }
  if (proposalCheckout) {
    const siteOrigin = 'https://frontaliereticino.ch';
    const siteRedirect = value => {
      try {
        const url = new URL(value);
        return url.origin === siteOrigin && url.pathname.endsWith('/') && !url.username && !url.password;
      } catch { return false; }
    };
    if (!siteRedirect(body.successUrl) || !siteRedirect(body.cancelUrl)) {
      return { status: 400, body: { ok: false, error: 'invalid_redirect_urls' } };
    }
    let job;
    try {
      job = await resolveCandidateProposalCheckout({ db: db(), userId, proposalId: body.proposalId });
    } catch {
      return { status: 503, body: { ok: false, error: 'candidate_proposal_unavailable' } };
    }
    if (!job) return { status: 409, body: { ok: false, error: 'candidate_proposal_unavailable' } };
    body = {
      jobId: job.id, jobUrl: job.url, jobTitle: job.title, companyId: job.companyKey || job.company,
      companyName: job.company, location: job.location, locale: body.locale,
      successUrl: body.successUrl, cancelUrl: body.cancelUrl,
    };
  }
  // «Incolla link»: a posting of another site is known only by what the preview kept for this candidate. Its title,
  // employer and address come from that record, never from the browser; without the record there is no order.
  let externalJob = false;
  if (!proposalCheckout && isExternalPostingId(body.jobId)) {
    if (!(await isPasteLinkEnabled())) return { status: 404, body: { ok: false, error: 'paste_link_unavailable' } };
    const record = await readExternalPosting({ db: db(), userId, jobId: body.jobId });
    if (!record) return { status: 409, body: { ok: false, error: 'external_posting_expired' } };
    externalJob = true;
    body = {
      ...externalCheckoutFields(record),
      experimentVariant: 'control', locale: body.locale, successUrl: body.successUrl, cancelUrl: body.cancelUrl,
    };
  }
  const order = {
    ...(externalJob ? { jobSource: EXTERNAL_JOB_SOURCE } : {}),
    jobId: boundedString(body.jobId, 200),
    companyId: boundedString(body.companyId || body.companyName, 200),
    jobUrl: boundedString(body.jobUrl, 500),
    companyName: boundedString(body.companyName, 200),
    jobTitle: boundedString(body.jobTitle, 300),
    ...presentationFieldsFor({
      companyLogo: validHttpsUrl(body.companyLogo) ? boundedString(body.companyLogo, 1000) : '',
      companyKey: boundedString(body.companyKey, 200),
      location: boundedString(body.location, 200),
      canton: boundedString(body.canton, 80),
      contract: boundedString(body.contract, 80),
      salaryMin: positivePresentationNumber(body.salaryMin),
      salaryMax: positivePresentationNumber(body.salaryMax),
      salarySource: body.salarySource,
      salaryCurrency: boundedString(body.salaryCurrency, 5),
      baseSalary: body.baseSalary,
      postedDate: boundedString(body.postedDate, 40),
      firstSeenAt: boundedString(body.firstSeenAt, 40),
      sector: boundedString(body.sector, 100),
      category: boundedString(body.category, 100),
    }),
    experimentVariant: VALID_VARIANTS.has(body.experimentVariant) ? body.experimentVariant : 'control',
    copyVariant: VALID_COPY_VARIANTS.has(body.copyVariant) ? body.copyVariant : 'control',
    layoutVariant: VALID_LAYOUT_VARIANTS.has(body.layoutVariant) ? body.layoutVariant : 'control',
    ...(VALID_PRICE_VARIANTS.has(body.priceVariant) ? { priceVariant: body.priceVariant } : {}),
  };
  if (spontaneousFields) Object.assign(order, spontaneousFields);
  const successUrl = boundedString(body.successUrl, 1000);
  const cancelUrl = boundedString(body.cancelUrl, 1000);
  const locale = VALID_LOCALES.has(body.locale) ? body.locale : (localeFromSiteUrl(successUrl) || 'it');

  if (!order.jobId || !validHttpsUrl(order.jobUrl) || !order.companyId || !order.companyName || !order.jobTitle) {
    return { status: 400, body: { ok: false, error: 'invalid_job' } };
  }
  if (!validHttpsUrl(successUrl) || !validHttpsUrl(cancelUrl)) {
    return { status: 400, body: { ok: false, error: 'invalid_redirect_urls' } };
  }

  const payloadHash = payloadHashFor(order);
  const requestKeyHash = sha256(`${userId}:${requestKey}`);
  const customerEmail = boundedString(decoded.email, 320) || null;
  const firestore = db();
  const requestRef = firestore
    .collection(ASSISTED_APPLICATION_CHECKOUT_REQUESTS_COLLECTION)
    .doc(requestKeyHash);
  const orderCollection = firestore.collection(ASSISTED_APPLICATIONS_COLLECTION);
  let requestRecord = null;
  let orderRef = null;
  let checkoutAttempt = 1;
  let stripeRequestKey = requestKeyHash;
  let paidOrderResumeId = null;
  let paidOrderAlreadyExists = false;
  // The amount of the order this request ends up on: the provider and the page get this one.
  let orderAmountCents = quotedAmountCents;
  let staleCheckout = null;
  let verifiedSumUpCheckout = null;
  let verifiedStripeCheckout = null;

  // The independent reads start together; the ad's page, the concierge lookup and the cached verdict are only
  // awaited where they are consulted, so an early return keeps its precedence.
  // The spontaneous channel was read above, from its published file.
  const postingLook = spontaneousFields ? null : postingClosedForSale(order, {
    entry: proposalCheckout ? 'proposal' : externalJob ? 'pasted_link' : 'board',
  });
  const conciergeLookup = acceptedConciergeApplicationFor({
    firestore,
    userId,
    jobId: order.jobId,
    jobUrl: order.jobUrl,
  }).then((value) => ({ value }), (error) => ({ error }));
  const cachedVerdictLookup = proposalCheckout ? null : readCachedFitVerdict({
    db: firestore,
    userId,
    job: { id: order.jobId, url: order.jobUrl },
  }).then((value) => ({ value }), (error) => ({ error }));
  const [configuredPaymentProvider, existingRequestSnapshot] = await Promise.all([providerRead, requestRef.get()]);
  if (existingRequestSnapshot.exists) {
    const existingRecord = existingRequestSnapshot.data() || {};
    if (
      existingRecord.userId === userId
      && existingRecord.requestKeyHash === requestKeyHash
      && existingRecord.orderId
    ) {
      const existingOrderSnapshot = await orderCollection.doc(existingRecord.orderId).get();
      const existingOrder = existingOrderSnapshot.exists ? existingOrderSnapshot.data() || {} : null;
      if (existingOrder
        && existingOrder.userId === userId
        && sameCanonicalCheckoutOrder(existingOrder, order)
        && existingOrder.paymentStatus === 'paid') {
        paidOrderAlreadyExists = true;
      }
      if (
        existingOrder
        && existingOrder.userId === userId
        && sameCanonicalCheckoutOrder(existingOrder, order)
        && existingOrder.paymentStatus !== 'paid'
      ) {
        const checkoutRecord = { ...existingRecord, ...existingOrder };
        if (checkoutIdForRecord(existingRecord) && !checkoutIdForRecord(existingOrder)) {
          return { status: 409, body: { ok: false, error: 'assisted_application_request_conflict' } };
        }
        if (unpaidWithdrawalBlocksPayment(existingOrder)) {
          return { status: 409, body: { ok: false, error: 'assisted_application_request_conflict' } };
        }
        if (existingOrder.paymentStatus === 'refunded') {
          return { status: 409, body: { ok: false, error: 'assisted_application_payment_refunded' } };
        }
        if (checkoutRecord.paymentProvider === SUMUP_PAYMENT_PROVIDER && checkoutRecord.sumupCheckoutId) {
          let checkout;
          try { checkout = await retrieveSumUpCheckout(checkoutRecord.sumupCheckoutId); }
          catch { return { status: 502, body: { ok: false, error: 'assisted_application_checkout_unavailable' } }; }
          if (checkout?.id !== checkoutRecord.sumupCheckoutId
            || !matchesSumUpCheckoutReference(checkout.checkout_reference, existingRecord.orderId)
            || Math.round(Number(checkout.amount) * 100) !== assistedApplicationExpectedAmountCents(existingOrder)
            || String(checkout.currency || '').toLowerCase() !== ASSISTED_APPLICATION_CURRENCY) {
            return { status: 502, body: { ok: false, error: 'assisted_application_checkout_unavailable' } };
          }
          const providerStatus = String(checkout.status || '').toUpperCase();
          if (providerStatus === 'PAID') {
            // Runtime import: the verified callback adapter delegates back to
            // this module's ledger handler, after both modules are initialized.
            const { applyAssistedApplicationSumUpCheckout } = await import('./assistedApplicationSumupWebhook.js');
            await applyAssistedApplicationSumUpCheckout(checkout, { db: () => firestore, ts: FieldValue.serverTimestamp() });
            const fresh = (await orderCollection.doc(existingRecord.orderId).get()).data() || {};
            if (fresh.userId !== userId) return { status: 409, body: { ok: false, error: 'assisted_application_request_conflict' } };
            if (fresh.paymentStatus === 'paid') return { status: 200, body: {
              ok: true, orderId: existingRecord.orderId, url: appendOrderId(successUrl, existingRecord.orderId),
              resumePaidOrder: true,
            } };
            return { status: 409, body: { ok: false, error: fresh.paymentStatus === 'refunded'
              ? 'assisted_application_payment_refunded' : 'assisted_application_request_conflict' } };
          }
          if (!['PENDING', 'FAILED', 'EXPIRED'].includes(providerStatus)) {
            return { status: 409, body: { ok: false, error: 'assisted_application_request_conflict' } };
          }
          verifiedSumUpCheckout = { id: checkout.id, orderId: existingRecord.orderId, status: providerStatus };
          if (providerStatus === 'EXPIRED') staleCheckout = { orderId: existingRecord.orderId, checkoutId: checkout.id };
        }
        if ((checkoutRecord.paymentProvider === 'stripe' || (!checkoutRecord.paymentProvider && checkoutRecord.stripeCheckoutSessionId))
          && checkoutRecord.stripeCheckoutSessionId) {
          let session;
          try { session = await (await getStripe()).checkout.sessions.retrieve(checkoutRecord.stripeCheckoutSessionId); }
          catch { return { status: 502, body: { ok: false, error: 'assisted_application_checkout_unavailable' } }; }
          if (session?.id !== checkoutRecord.stripeCheckoutSessionId
            || (session.metadata?.orderId && session.metadata.orderId !== existingRecord.orderId)
            || (session.metadata?.product && session.metadata.product !== ASSISTED_APPLICATION_PRODUCT)) {
            return { status: 502, body: { ok: false, error: 'assisted_application_checkout_unavailable' } };
          }
          const providerStatus = String(session.status || '').toLowerCase();
          const providerExpiresAt = checkoutExpirySeconds(session.expires_at);
          const status = providerStatus === 'open' && session.payment_status !== 'paid'
            && providerExpiresAt !== null && providerExpiresAt * 1000 <= Date.now() ? 'expired' : providerStatus;
          if (status !== 'expired' && (Number(session.amount_total) !== assistedApplicationExpectedAmountCents(existingOrder)
            || String(session.currency || '').toLowerCase() !== ASSISTED_APPLICATION_CURRENCY)) {
            return { status: 502, body: { ok: false, error: 'assisted_application_checkout_unavailable' } };
          }
          if (session.payment_status === 'paid' || (status === 'complete' && existingOrder.paymentStatus !== 'failed')) {
            await handleAssistedApplicationWebhookEvent({ type: 'checkout.session.completed', data: { object: {
              ...session, metadata: { ...session.metadata, product: ASSISTED_APPLICATION_PRODUCT,
                paymentProvider: 'stripe', orderId: existingRecord.orderId },
            } } }, { db: () => firestore, ts: FieldValue.serverTimestamp() });
            const fresh = (await orderCollection.doc(existingRecord.orderId).get()).data() || {};
            if (fresh.userId === userId && (fresh.paymentStatus === 'paid'
              || (fresh.paymentStatus === 'pending' && fresh.checkoutSessionStatus === 'pending'))) {
              return { status: 200, body: { ok: true, orderId: existingRecord.orderId,
                url: appendOrderId(successUrl, existingRecord.orderId),
                ...(fresh.paymentStatus === 'paid' ? { resumePaidOrder: true } : {}) } };
            }
            return { status: 409, body: { ok: false, error: 'assisted_application_request_conflict' } };
          }
          if (status === 'expired') {
            staleCheckout = { orderId: existingRecord.orderId, checkoutId: session.id };
          } else if (status === 'open' && session.url && existingOrder.paymentStatus === 'pending') {
            // An open Stripe checkout is reusable, but a known failed Stripe
            // payment remains terminal and must never get the SumUp exception.
          } else if (!(status === 'complete' && existingOrder.paymentStatus === 'failed'
            && existingOrder.paymentFailureReason === 'payment_not_confirmed')) {
            return { status: 409, body: { ok: false, error: 'assisted_application_request_conflict' } };
          }
          verifiedStripeCheckout = { id: session.id, orderId: existingRecord.orderId,
            status: status === 'complete' ? 'failed' : status, url: session.url,
            expiresAt: providerExpiresAt };
        }
        const checkoutExpired = verifiedSumUpCheckout?.orderId === existingRecord.orderId
          ? verifiedSumUpCheckout.status === 'EXPIRED'
          : verifiedStripeCheckout?.orderId === existingRecord.orderId
            ? verifiedStripeCheckout.status === 'expired' : checkoutHasExpired(checkoutRecord);
        if (checkoutExpired) {
          staleCheckout = {
            orderId: existingRecord.orderId,
            checkoutId: checkoutIdForRecord(checkoutRecord),
          };
        }
      }
    }
  }

  // An accepted concierge proposal is already a paid application handoff. Do
  // not let a stale job-board CTA create a second one-off purchase for it.
  const concierge = await conciergeLookup;
  if (concierge.error) {
    console.warn('[assistedApplicationCheckout] concierge lookup unavailable', concierge.error instanceof Error ? concierge.error.message : String(concierge.error));
    return { status: 503, body: { ok: false, error: 'application_concierge_lookup_unavailable' } };
  }
  const acceptedConcierge = concierge.value;
  if (acceptedConcierge) {
    return { status: 409, body: { ok: false, error: 'application_concierge_proposal_already_accepted', ...acceptedConcierge } };
  }

  // «Già candidato»: the same employer's spontaneous channel, in the last six months, with the fee paid or the card kept.
  if (spontaneousFields && !paidOrderAlreadyExists) {
    let already = null;
    try {
      already = await spontaneousAlreadyApplied({
        firestore, collectionName: ASSISTED_APPLICATIONS_COLLECTION, userId, jobId: order.jobId, requestKeyHash,
      });
    } catch (error) {
      console.warn('[assistedApplicationCheckout] spontaneous history unavailable', error instanceof Error ? error.message : String(error));
      return { status: 503, body: { ok: false, error: 'spontaneous_history_unavailable' } };
    }
    if (already) return { status: 409, body: { ok: false, error: 'spontaneous_already_applied' } };
  }

  if (!paidOrderAlreadyExists && proposalCheckout) {
    // A proposal must still be `compatible`: the one case that waits for the AI.
    let preflight;
    try {
      preflight = await preflightExistingCvEligibility({
        db: firestore,
        userId,
        usePrivateCv: true,
        job: {
          id: order.jobId,
          url: order.jobUrl,
          title: order.jobTitle,
          company: order.companyName,
        },
      });
    } catch (error) {
      // A missing provider/posting is unknown evidence: not compatible, so the proposal is unavailable.
      console.warn('[assistedApplicationCheckout] CV preflight unavailable', error instanceof Error ? error.message : String(error));
      preflight = { status: 'unverified', reason: 'analysis_unavailable' };
    }
    if (preflight?.status !== 'compatible') {
      return { status: 409, body: { ok: false, error: 'candidate_proposal_unavailable' } };
    }
  } else if (!paidOrderAlreadyExists) {
    // The checkout never waits for the AI: checkAssistedApplicationFit stores the verdict while the
    // offer is open, and only a recent `incompatible` one for this user, posting and CV blocks here.
    const cached = await cachedVerdictLookup;
    if (cached.error) {
      console.warn('[assistedApplicationCheckout] fit verdict unavailable', cached.error instanceof Error ? cached.error.message : String(cached.error));
    } else if (cached.value.verdict?.status === 'incompatible') {
      const gaps = publicFitGaps(cached.value.verdict.gaps);
      return {
        status: 409,
        body: {
          ok: false,
          error: 'assisted_application_incompatible',
          ...(gaps.length ? { gaps } : {}),
        },
      };
    }
  }

  // A closed ad is not sold: nothing is written yet, so no order and no checkout exists for it, and an open order
  // of the candidate stays as it is.
  if (!paidOrderAlreadyExists && await postingLook) {
    return { status: 409, body: { ok: false, error: 'job_unavailable' } };
  }

  try {
    await firestore.runTransaction(async (transaction) => {
      const existing = await transaction.get(requestRef);
      if (existing.exists) {
        const existingRecord = existing.data() || {};
        if (
          existingRecord.userId !== userId
          || existingRecord.requestKeyHash !== requestKeyHash
          || !existingRecord.orderId
        ) {
          throw new AssistedApplicationRequestConflictError();
        }
        const existingOrderRef = orderCollection.doc(existingRecord.orderId);
        const existingOrderSnapshot = await transaction.get(existingOrderRef);
        const existingOrder = existingOrderSnapshot.exists ? existingOrderSnapshot.data() || {} : null;
        if (
          !existingOrderSnapshot.exists
          || existingOrder.userId !== userId
          || !sameCanonicalCheckoutOrder(existingOrder, order)
        ) {
          throw new AssistedApplicationRequestConflictError();
        }
        if (existingOrder.paymentStatus === 'refunded' || unpaidWithdrawalBlocksPayment(existingOrder)) throw new AssistedApplicationRequestConflictError();
        if (existingOrder.paymentStatus !== 'paid' && existingOrder.checkoutSessionStatus === 'creating'
          && checkoutIdForRecord(existingOrder)) throw new AssistedApplicationRequestConflictError();
        const verifiedCheckout = verifiedSumUpCheckout || verifiedStripeCheckout;
        if (verifiedCheckout && existingOrder.paymentStatus !== 'paid'
          && (existingRecord.orderId !== verifiedCheckout.orderId
            || (existingOrder.paymentProvider || 'stripe') !== (verifiedSumUpCheckout ? SUMUP_PAYMENT_PROVIDER : 'stripe')
            || checkoutIdForRecord(existingOrder) !== verifiedCheckout.id)) throw new AssistedApplicationRequestConflictError();
        const verifiedSumUpReusable = verifiedSumUpCheckout
          && ['PENDING', 'FAILED'].includes(verifiedSumUpCheckout.status)
          && existingOrder.paymentProvider === SUMUP_PAYMENT_PROVIDER
          && existingOrder.sumupCheckoutId === verifiedSumUpCheckout.id
          && (existingOrder.paymentStatus === 'pending' || (existingOrder.paymentStatus === 'failed'
            && existingOrder.paymentFailureReason === 'payment_not_confirmed'));
        if (verifiedSumUpCheckout && verifiedSumUpCheckout.status !== 'EXPIRED'
          && existingOrder.paymentStatus !== 'paid' && !verifiedSumUpReusable) throw new AssistedApplicationRequestConflictError();
        const verifiedStripeReusable = verifiedStripeCheckout?.status === 'open' && existingOrder.paymentStatus === 'pending';
        if (verifiedStripeCheckout?.status === 'failed' && !['failed', 'paid'].includes(existingOrder.paymentStatus)) {
          throw new AssistedApplicationRequestConflictError();
        }
        const stalePersistedCheckout = existingOrderSnapshot.exists
          && existingOrder.paymentStatus !== 'paid'
          && staleCheckout?.orderId === existingRecord.orderId
          && staleCheckout.checkoutId === checkoutIdForRecord(existingOrder);
        if (existingOrderSnapshot.exists && (!isTerminalCheckoutOrder(existingOrder) || verifiedSumUpReusable || verifiedStripeReusable) && !stalePersistedCheckout) {
          orderAmountCents = assistedApplicationExpectedAmountCents(existingOrder);
          if (existingOrder.paymentStatus !== 'paid' && orderAmountCents > quotedAmountCents) {
            throw new AssistedApplicationPriceChangedError();
          }
          requestRecord = { ...existingRecord, payloadHash };
          if (verifiedSumUpReusable) {
            // Recovery can replace the provider ID without changing the order
            // or this landing-page request key. Refresh that cache atomically.
            const cache = { paymentProvider: SUMUP_PAYMENT_PROVIDER, sumupCheckoutId: verifiedSumUpCheckout.id,
              checkoutSessionStatus: 'open', checkoutAttempt: checkoutAttemptFor(existingOrder.checkoutAttempt ?? existingRecord.checkoutAttempt),
              checkoutExpiresAt: null, checkoutUrl: null, updatedAt: FieldValue.serverTimestamp() };
            requestRecord = { ...requestRecord, ...cache };
            transaction.set(requestRef, cache, { merge: true });
            if (existingOrder.paymentStatus === 'failed') transaction.set(existingOrderRef, {
              paymentStatus: 'pending', submissionStatus: 'awaiting_payment', checkoutSessionStatus: 'open',
              paymentFailureReason: null, updatedAt: FieldValue.serverTimestamp(),
            }, { merge: true });
          }
          if (verifiedStripeReusable) {
            const cache = { paymentProvider: 'stripe', stripeCheckoutSessionId: verifiedStripeCheckout.id,
              checkoutUrl: verifiedStripeCheckout.url, checkoutExpiresAt: verifiedStripeCheckout.expiresAt,
              checkoutSessionStatus: 'open', checkoutAttempt: checkoutAttemptFor(existingOrder.checkoutAttempt ?? existingRecord.checkoutAttempt),
              stripeRequestKey: stripeRequestKeyFor({ stripeRequestKey: existingOrder.stripeRequestKey || existingRecord.stripeRequestKey },
                requestKeyHash, checkoutAttemptFor(existingOrder.checkoutAttempt ?? existingRecord.checkoutAttempt)),
              updatedAt: FieldValue.serverTimestamp() };
            requestRecord = { ...requestRecord, ...cache };
            transaction.set(requestRef, cache, { merge: true });
            transaction.set(existingOrderRef, { checkoutSessionStatus: 'open', checkoutExpiresAt: verifiedStripeCheckout.expiresAt,
              updatedAt: FieldValue.serverTimestamp() }, { merge: true });
          }
          orderRef = existingOrderRef;
          checkoutAttempt = checkoutAttemptFor(requestRecord.checkoutAttempt);
          stripeRequestKey = stripeRequestKeyFor(requestRecord, requestKeyHash, checkoutAttempt);
          paidOrderResumeId = existingOrder.paymentStatus === 'paid' ? existingRecord.orderId : null;
          if (existingRecord.payloadHash !== payloadHash) {
            transaction.set(requestRef, {
              payloadHash,
              updatedAt: FieldValue.serverTimestamp(),
            }, { merge: true });
          }
          const presentation = presentationFieldsFor(order);
          if (customerEmail && !existingOrder.customerEmail) {
            presentation.customerEmail = customerEmail;
          }
          // A later explicit choice promotes the reused order; nothing ever turns it back to `auto`.
          if (checkoutInitiation === ASSISTED_APPLICATION_CHECKOUT_INITIATIONS.EXPLICIT
            && existingOrder.checkoutInitiation !== checkoutInitiation) {
            presentation.checkoutInitiation = checkoutInitiation;
          }
          if (Object.keys(presentation).length > 0) {
            transaction.set(existingOrderRef, {
              ...presentation,
              updatedAt: FieldValue.serverTimestamp(),
            }, { merge: true });
          }
          return;
        }

        if (stalePersistedCheckout) {
          transaction.set(existingOrderRef, {
            paymentStatus: 'failed',
            submissionStatus: 'awaiting_payment',
            checkoutSessionStatus: 'expired',
            paymentFailureReason: 'checkout_session_expired',
            updatedAt: FieldValue.serverTimestamp(),
          }, { merge: true });
        }

        checkoutAttempt = checkoutAttemptFor(existingRecord.checkoutAttempt) + 1;
        orderAmountCents = quotedAmountCents;
        orderRef = orderCollection.doc();
        stripeRequestKey = stripeRequestKeyFor(null, requestKeyHash, checkoutAttempt);
        requestRecord = {
          ...existingRecord,
          payloadHash,
          orderId: orderRef.id,
          checkoutAttempt,
          paymentProvider: configuredPaymentProvider,
          stripeRequestKey,
          checkoutSessionStatus: 'creating',
          stripeCheckoutSessionId: null,
          sumupCheckoutId: null,
          checkoutExpiresAt: null,
          checkoutUrl: null,
          updatedAt: FieldValue.serverTimestamp(),
        };
        transaction.set(requestRef, requestRecord, { merge: true });
        transaction.set(
          orderRef,
          pendingOrderData(
            order,
            orderRef.id,
            userId,
            requestKeyHash,
            checkoutAttempt,
            { locale, successUrl, customerEmail, checkoutInitiation },
            configuredPaymentProvider,
            orderAmountCents,
          ),
        );
        return;
      }

      orderRef = orderCollection.doc();
      orderAmountCents = quotedAmountCents;
      checkoutAttempt = 1;
      stripeRequestKey = requestKeyHash;
      requestRecord = {
        requestKeyHash,
        payloadHash,
        userId,
        paymentProvider: configuredPaymentProvider,
        orderId: orderRef.id,
        checkoutAttempt,
        stripeRequestKey,
        checkoutSessionStatus: 'creating',
        checkoutExpiresAt: null,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      };
      transaction.set(requestRef, requestRecord);
      transaction.set(
        orderRef,
        pendingOrderData(
          order,
          orderRef.id,
          userId,
          requestKeyHash,
          checkoutAttempt,
          { locale, successUrl, customerEmail, checkoutInitiation },
          configuredPaymentProvider,
          orderAmountCents,
        ),
      );
    });
  } catch (error) {
    if (error instanceof AssistedApplicationPriceChangedError) {
      return { status: 409, body: { ok: false, error: 'assisted_application_price_changed' } };
    }
    if (error instanceof AssistedApplicationRequestConflictError) {
      return { status: 409, body: { ok: false, error: 'assisted_application_request_conflict' } };
    }
    throw error;
  }

  if (paidOrderResumeId) {
    return {
      status: 200,
      body: {
        ok: true,
        url: appendOrderId(successUrl, paidOrderResumeId),
        orderId: paidOrderResumeId,
        resumePaidOrder: true,
      },
    };
  }

  const savedCheckoutId = requestRecord?.paymentProvider === SUMUP_PAYMENT_PROVIDER
    ? requestRecord.sumupCheckoutId
    : requestRecord?.stripeCheckoutSessionId;
  if (savedCheckoutId && ![verifiedSumUpCheckout?.id, verifiedStripeCheckout?.id].includes(savedCheckoutId)) {
    return { status: 409, body: { ok: false, error: 'assisted_application_request_conflict' } };
  }
  const savedCheckoutCanBeReused = savedCheckoutId
    && requestRecord.checkoutSessionStatus !== 'expired'
    && (requestRecord.paymentProvider === SUMUP_PAYMENT_PROVIDER || requestRecord.checkoutUrl);
  if (savedCheckoutCanBeReused) {
    if (requestRecord.paymentProvider === SUMUP_PAYMENT_PROVIDER) {
      return {
        status: 200,
        body: {
          ok: true,
          paymentProvider: SUMUP_PAYMENT_PROVIDER,
          checkoutId: savedCheckoutId,
          orderId: requestRecord.orderId,
          amountCents: orderAmountCents,
        },
      };
    }
    return {
      status: 200,
      body: { ok: true, url: requestRecord.checkoutUrl, orderId: requestRecord.orderId, amountCents: orderAmountCents },
    };
  }

  const orderId = orderRef.id;
  const checkoutProvider = requestRecord?.paymentProvider || configuredPaymentProvider;
  const metadata = metadataForOrder({ ...order, orderId, locale, paymentProvider: checkoutProvider }, userId);

  // The provider call may finish after a webhook or another creator. Publish
  // its identity and the request cache together, only for this reserved order.
  const publishCheckout = async (orderUpdate, requestUpdate) => firestore.runTransaction(async (transaction) => {
    const [orderSnapshot, requestSnapshot] = await Promise.all([
      transaction.get(orderRef), transaction.get(requestRef),
    ]);
    const current = orderSnapshot.exists ? orderSnapshot.data() || {} : null;
    const currentRequest = requestSnapshot.exists ? requestSnapshot.data() || {} : null;
    if (!current || current.userId !== userId || !currentRequest || currentRequest.userId !== userId
      || currentRequest.requestKeyHash !== requestKeyHash || currentRequest.orderId !== orderId) return 'conflict';
    if (current.paymentStatus === 'paid') return 'paid';
    if (current.paymentStatus === 'refunded') return 'refunded';
    if (unpaidWithdrawalBlocksPayment(current)) return 'conflict';
    const resultId = checkoutIdForRecord(orderUpdate);
    if (!resultId) return 'conflict';
    const orderIdNow = checkoutIdForRecord(current);
    const requestIdNow = checkoutIdForRecord(currentRequest);
    if (current.paymentStatus !== 'pending'
      || current.paymentProvider !== checkoutProvider || currentRequest.paymentProvider !== checkoutProvider
      || Number(current.checkoutAttempt) !== checkoutAttempt || Number(currentRequest.checkoutAttempt) !== checkoutAttempt
      || (checkoutProvider === 'stripe' && (currentRequest.stripeRequestKey !== stripeRequestKey
        || (current.stripeRequestKey && current.stripeRequestKey !== stripeRequestKey)))
      || !['creating', 'open'].includes(current.checkoutSessionStatus)
      || !['creating', 'open'].includes(currentRequest.checkoutSessionStatus)
      || (orderIdNow && orderIdNow !== resultId) || (requestIdNow && requestIdNow !== resultId)
      || (current.checkoutSessionStatus === 'open' && !orderIdNow)
      || (currentRequest.checkoutSessionStatus === 'open' && !requestIdNow)) return 'conflict';
    transaction.set(orderRef, { ...orderUpdate, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    transaction.set(requestRef, { ...requestUpdate, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return 'published';
  });
  let publication;
  let checkoutUrl;
  let checkoutId;
  if (checkoutProvider === SUMUP_PAYMENT_PROVIDER) {
    const checkout = await createSumUpAssistedApplicationCheckout({
      orderId,
      redirectUrl: appendOrderId(successUrl, orderId),
      amountCents: orderAmountCents,
    });
    checkoutId = checkout.id;
    publication = await publishCheckout({
      paymentProvider: SUMUP_PAYMENT_PROVIDER,
      sumupCheckoutId: checkout.id,
      checkoutExpiresAt: null,
      checkoutAttempt,
      checkoutSessionStatus: 'open',
      updatedAt: FieldValue.serverTimestamp(),
    }, {
      checkoutAttempt,
      paymentProvider: SUMUP_PAYMENT_PROVIDER,
      sumupCheckoutId: checkout.id,
      checkoutExpiresAt: null,
      // The assisted flow uses the embedded Payment Widget. Keep the legacy
      // URL empty so a retry cannot send the customer back to Hosted Checkout.
      checkoutUrl: null,
      checkoutSessionStatus: 'open',
      updatedAt: FieldValue.serverTimestamp(),
    });
  } else {
    const stripe = await getStripe();
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{
        price_data: {
          currency: ASSISTED_APPLICATION_CURRENCY,
          unit_amount: orderAmountCents,
          product_data: { name: 'Candidatura assistita' },
        },
        quantity: 1,
      }],
      success_url: appendOrderId(successUrl, orderId),
      cancel_url: cancelUrl,
      client_reference_id: orderId,
      customer_email: typeof decoded.email === 'string' && decoded.email ? decoded.email : undefined,
      metadata,
      payment_intent_data: { metadata },
    }, {
      idempotencyKey: 'assisted-application:' + stripeRequestKey,
    });
    checkoutUrl = session.url;
    publication = await publishCheckout({
      paymentProvider: 'stripe',
      stripeCheckoutSessionId: session.id,
      checkoutExpiresAt: checkoutExpirySeconds(session.expires_at),
      checkoutAttempt,
      stripeRequestKey,
      checkoutSessionStatus: 'open',
      updatedAt: FieldValue.serverTimestamp(),
    }, {
      checkoutAttempt,
      paymentProvider: 'stripe',
      stripeRequestKey,
      stripeCheckoutSessionId: session.id,
      checkoutExpiresAt: checkoutExpirySeconds(session.expires_at),
      checkoutUrl: session.url,
      checkoutSessionStatus: 'open',
      updatedAt: FieldValue.serverTimestamp(),
    });
  }

  if (publication === 'paid') {
    return { status: 200, body: {
      ok: true, url: appendOrderId(successUrl, orderId), orderId, resumePaidOrder: true,
    } };
  }
  if (publication !== 'published') {
    return { status: 409, body: { ok: false, error: publication === 'refunded'
      ? 'assisted_application_payment_refunded' : 'assisted_application_request_conflict' } };
  }
  return {
    status: 200,
    body: checkoutProvider === SUMUP_PAYMENT_PROVIDER
      ? {
        ok: true,
        paymentProvider: SUMUP_PAYMENT_PROVIDER,
        checkoutId,
        orderId,
        amountCents: orderAmountCents,
      }
      : { ok: true, url: checkoutUrl, orderId, amountCents: orderAmountCents },
  };
}

/**
 * Fit of the candidate's ready CV to a posting, computed while the paid offer is open so that the
 * checkout never waits for the AI. Same authentication as the checkout. Any error or doubt is
 * `unverified`, never a block: the post-payment review stays the safety net.
 */
export async function handleCheckAssistedApplicationFit(req, { preflight = preflightExistingCvEligibility } = {}) {
  if (req.method !== 'POST') {
    return { status: 405, body: { ok: false, error: 'method_not_allowed' } };
  }
  if (isAutomatedCheckoutRequest(req)) {
    return { status: 403, body: { ok: false, error: 'automation_not_allowed' } };
  }
  const decoded = await verifyCaller(req);
  const userId = String(decoded?.uid || '');
  if (!userId) return { status: 401, body: { ok: false, error: 'unauthenticated' } };

  const body = req.body || {};
  const firestore = db();
  let source = body;
  const orderId = boundedString(body.orderId, 200);
  if (Object.hasOwn(body, 'orderId') && body.orderId != null && body.orderId !== '') {
    if (!validOwnedId(orderId)) return { status: 400, body: { ok: false, error: 'invalid_order' } };
    const snapshot = await firestore.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId).get();
    const order = snapshot.exists ? snapshot.data() || {} : null;
    // A missing and a foreign order answer alike: no way to probe other users' orders.
    if (!order || order.userId !== userId) return { status: 403, body: { ok: false, error: 'forbidden' } };
    source = order;
  }
  const job = {
    id: boundedString(source.jobId, 200),
    url: boundedString(source.jobUrl, 500),
    title: boundedString(source.jobTitle, 300),
    company: boundedString(source.companyName, 200),
  };
  if (isExternalPostingId(job.id) && source === body) {
    // A pasted posting is read from what the preview kept, not from the browser's word.
    const record = await readExternalPosting({ db: firestore, userId, jobId: job.id });
    if (!record) return { status: 409, body: { ok: false, error: 'external_posting_expired' } };
    Object.assign(job, { url: record.jobUrl, title: record.jobTitle, company: record.companyName });
  }
  if (!job.id || !validHttpsUrl(job.url) || !job.title || !job.company) {
    return { status: 400, body: { ok: false, error: 'invalid_job' } };
  }

  const unverified = (reason) => ({ status: 200, body: { ok: true, status: 'unverified', reason, gaps: [] } });
  // A spontaneous application has no posting to compare the CV with.
  if (isSpontaneousJobId(job.id)) return unverified('spontaneous_application');
  try {
    const { verdict, cvHash } = await readCachedFitVerdict({ db: firestore, userId, job });
    if (verdict) return { status: 200, body: { ok: true, ...verdict, cached: true } };
    if (!cvHash) return unverified('profile_not_ready');
    if (!(await takeFitAnalysis({ db: firestore, userId }))) {
      return { status: 429, body: { ok: false, error: 'too_many_requests' } };
    }
    const result = await preflight({ db: firestore, userId, usePrivateCv: false, job });
    const status = ['compatible', 'incompatible'].includes(result?.status) ? result.status : 'unverified';
    const gaps = status === 'incompatible' ? publicFitGaps(result.gaps) : [];
    if (status === 'unverified') return unverified(boundedString(result?.reason, 60) || 'analysis_unavailable');
    try {
      await storeFitVerdict({ db: firestore, userId, job, cvHash, status, gaps });
    } catch (error) {
      console.warn('[checkAssistedApplicationFit] verdict not stored', error instanceof Error ? error.message : String(error));
    }
    return { status: 200, body: { ok: true, status, gaps } };
  } catch (error) {
    console.warn('[checkAssistedApplicationFit] unavailable', error instanceof Error ? error.message : String(error));
    return unverified('analysis_unavailable');
  }
}

/**
 * Dispatch target for the signed, project-wide Stripe webhook. Returns true
 * only for this product's payment/refund events, so publisher/reader handlers
 * never see or reinterpret the event.
 */
export async function handleAssistedApplicationWebhookEvent(event, { db: dbFn, ts, fromPaymentRecovery = false }) {
  const obj = event.data?.object || {};
  const isCompleted = event.type === 'checkout.session.completed';
  const isAsyncSucceeded = event.type === 'checkout.session.async_payment_succeeded';
  const isAsyncFailed = event.type === 'checkout.session.async_payment_failed';
  const isExpired = event.type === 'checkout.session.expired';
  const isChargeRefunded = event.type === 'charge.refunded';
  if (!isCompleted && !isAsyncSucceeded && !isAsyncFailed && !isExpired && !isChargeRefunded) return false;

  const firestore = dbFn();

  // A one-off assisted payment can also be refunded from the Stripe dashboard.
  // Stripe normally carries the PaymentIntent metadata onto the charge; the
  // lookup fallback keeps older orders reachable when only payment_intent is
  // present on the charge payload.
  if (isChargeRefunded) {
    const hasAssistedMetadata = obj.metadata?.product === ASSISTED_APPLICATION_PRODUCT;
    let orderId = hasAssistedMetadata ? boundedString(obj.metadata?.orderId, 200) : '';
    let orderRef = orderId
      ? firestore.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId)
      : null;
    if (!orderRef) {
      const paymentIntentId = boundedString(obj.payment_intent, 200);
      const collection = firestore.collection(ASSISTED_APPLICATIONS_COLLECTION);
      if (!paymentIntentId || typeof collection.where !== 'function') return false;
      const matches = await collection.where('stripePaymentIntentId', '==', paymentIntentId).limit(1).get();
      const match = matches.docs?.[0];
      if (!match) return false;
      orderId = match.id;
      orderRef = match.ref;
    }
    if (!orderRef) return true;
    if (!isFullChargeRefund(obj)) {
      console.warn('[assistedApplicationWebhook] partial charge refund left in queue', orderId);
      return true;
    }

    await firestore.runTransaction(async (transaction) => {
      const currentSnapshot = await transaction.get(orderRef);
      const currentOrder = currentSnapshot.exists ? currentSnapshot.data() || {} : null;
      if (!currentSnapshot.exists || currentOrder.submissionStatus === 'refunded') return;
      const refundId = boundedString(obj.refunds?.data?.[0]?.id, 200);
      transaction.set(orderRef, {
        paymentStatus: 'refunded',
        submissionStatus: 'refunded',
        stripePaymentIntentId: boundedString(obj.payment_intent, 200) || null,
        stripeChargeId: boundedString(obj.id, 200) || null,
        stripeRefundId: refundId || null,
        refundedAt: ts,
        statusChangedAt: ts,
        updatedAt: ts,
      }, { merge: true });
      transaction.set(orderRef.collection('events').doc(`refund-${refundId || obj.id || orderId}`), {
        eventType: 'refund_issued',
        actor: 'stripe_webhook',
        refundId: refundId || null,
        fromStatus: boundedString(currentOrder.submissionStatus, 80) || null,
        toStatus: 'refunded',
        createdAt: ts,
      });
    });
    return true;
  }

  if (obj.metadata?.product !== ASSISTED_APPLICATION_PRODUCT) return false;

  const paymentProvider = obj.metadata?.paymentProvider === SUMUP_PAYMENT_PROVIDER
    ? SUMUP_PAYMENT_PROVIDER
    : 'stripe';

  const orderId = boundedString(obj.metadata?.orderId || obj.client_reference_id, 200);
  if (!orderId) return true;

  const currencyValid = typeof obj.currency === 'string'
    && obj.currency.toLowerCase() === ASSISTED_APPLICATION_CURRENCY;
  const providerUpdate = paymentProvider === SUMUP_PAYMENT_PROVIDER
    ? {
      paymentProvider: SUMUP_PAYMENT_PROVIDER,
      sumupCheckoutId: obj.id || null,
      sumupTransactionId: boundedString(obj.sumupTransactionId, 200) || null,
      sumupTransactionCode: boundedString(obj.sumupTransactionCode, 200) || null,
    }
    : {
      paymentProvider: 'stripe',
      stripeSessionId: obj.id || null,
      stripePaymentIntentId: typeof obj.payment_intent === 'string'
        ? obj.payment_intent
        : obj.payment_intent?.id || null,
    };
  const checkoutCustomerEmail = boundedString(obj.customer_details?.email || obj.customer_email, 320);
  const orderRef = firestore.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  const recoveryBlocked = await firestore.runTransaction(async (transaction) => {
    const currentSnapshot = await transaction.get(orderRef);
    const currentOrder = currentSnapshot.exists ? currentSnapshot.data() || {} : null;
    if (fromPaymentRecovery && unpaidWithdrawalBlocksPayment(currentOrder)) return true;
    const amountValid = obj.amount_total === assistedApplicationExpectedAmountCents(currentOrder);
    const amountMismatch = !amountValid;
    const currencyMismatch = !currencyValid;
    const paymentConfirmed = (isAsyncSucceeded || obj.payment_status === 'paid')
      && amountValid
      && currencyValid;
    let paymentStatus = 'pending';
    if (isExpired || isAsyncFailed || amountMismatch || currencyMismatch) {
      paymentStatus = 'failed';
    } else if (paymentConfirmed) {
      paymentStatus = 'paid';
    }
    const paymentFailureReason = isExpired
      ? 'checkout_session_expired'
      : isAsyncFailed
        ? 'payment_not_confirmed'
        : amountMismatch || currencyMismatch
          ? 'amount_or_currency_missing_or_mismatch'
          : null;
    const checkoutSessionStatus = isExpired
      ? 'expired'
      : isAsyncFailed || amountMismatch || currencyMismatch
        ? 'failed'
        : paymentConfirmed
          ? 'completed'
          : 'pending';
    const openOnSubmission = payOnSubmissionOpen(currentOrder);
    // Not confirmed as paid, whichever way (expired, failed, mismatch, still pending): the order is left alone.
    const notPaid = isExpired || isAsyncFailed || amountMismatch || currencyMismatch || !paymentConfirmed;
    if (openOnSubmission && notPaid) return;
    // A late negative callback must not cancel a replacement lease acquired
    // after the callback's initial read. Confirmed payments still win.
    if (currentOrder?.checkoutSessionStatus === 'creating' && paymentStatus !== 'paid') return;
    if (shouldIgnoreAssistedApplicationWebhook(currentOrder, obj.id, paymentProvider)) return;
    const update = {
      paymentStatus,
      // An order already worked on (card registered, charge failed) keeps its stage when its fee is paid.
      submissionStatus: paymentStatus === 'paid'
        ? (openOnSubmission ? currentOrder.submissionStatus || 'awaiting_upload' : 'awaiting_upload')
        : 'awaiting_payment',
      checkoutSessionStatus,
      ...providerUpdate,
      amountTotal: typeof obj.amount_total === 'number' ? obj.amount_total : null,
      currency: obj.currency || ASSISTED_APPLICATION_CURRENCY,
      ...(checkoutCustomerEmail ? { customerEmail: checkoutCustomerEmail } : {}),
      updatedAt: ts,
      ...(paymentStatus === 'paid'
        ? { paidAt: ts, paymentFailureReason: null }
        : paymentFailureReason ? { paymentFailureReason } : {}),
      // The checkout of a failed «paga dopo» charge was paid: the charge story is over (an `authorized` order keeps
      // `chargePending` so the charge cycle closes it and switches the card off).
      ...(!notPaid && openOnSubmission ? { submissionCharge: {
        ...(currentOrder.paymentStatus === 'charge_failed'
          ? { status: 'paid_after_failure', paidAfterFailureAt: Date.now() } : {}),
        ...(currentOrder.submissionCharge?.dunning
          ? { dunning: { closedAt: Date.now(), closeReason: 'checkout_payment' } } : {}),
      } } : {}),
    };
    if (!notPaid) {
      if (currentOrder?.unpaidWithdrawal?.status === 'sent') delete update.submissionCharge;
      if (coordinateUnpaidWithdrawalPayment(transaction, orderRef, currentOrder, Date.now(), update).held) return;
    }
    transaction.set(orderRef, update, { merge: true });
  });
  return !recoveryBlocked;
}
