/**
 * Admin-only operational queue for one-off assisted applications.
 *
 * GET lists paid orders in the manual-submission lifecycle. POST performs a
 * server-validated submission-status transition, issues a full provider refund,
 * or returns a read-only candidate-facing order snapshot. Candidate PII stays
 * behind the same verified owner-email gate used by the other AdminPanel
 * endpoints; CVs are returned only as short-lived signed URLs.
 */

import { createHash, randomUUID } from 'node:crypto';
import { getStorage } from 'firebase-admin/storage';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { assertSiteAdmin } from './adminAuth.js';
import { writeAdminAuditLog } from './adminAudit.js';
import { getAdminDb } from './newsletterResendWebhookCore.js';
import { resolveCvLink } from './publisherApplicationsCore.js';
import { getStripe } from './stripePublisherCore.js';
import { getRemoteConfigValue } from './remoteConfigSecrets.js';
import { sendEmailCascade } from './emailCascade.js';
import { answerContractRequired } from './assistedApplicationAnswerConfirmation.js';
import {
  refundSumUpTransaction,
  retrieveSumUpCheckout,
  SumUpApiError,
} from './sumupAssistedApplicationCore.js';
import { buildAssistedApplicationEvent } from './assistedApplicationAudit.js';
import {
  AUTOMATION_ADMIN_ACTIONS,
  AutomationAdminError,
  handleAutomationAdminAction,
  loadAutomationForAdmin,
  recordOwnerSubmission,
} from './assistedApplicationAutomationAdmin.js';
import { deleteStored } from './assistedApplicationCvCommit.js';
import { draftRefFor, flowRefFor } from './assistedApplicationAutomation.js';
import { isUnconfirmedSubmission, submissionRefFor } from './assistedApplicationSubmissionGuard.js';
import { runAutomationEffect } from './assistedApplicationAutomationEffects.js';
import { CHARGE_ATTEMPT_OFFSETS_MS, chargeReleasable, closeUnsentCharge, declineHeldCharge, releaseHeldCharge } from './assistedApplicationSubmissionCharge.js';
import { readRendererCheck } from './assistedApplicationRendererCheck.js';
import { handleFieldMemoryView } from './assistedApplicationFieldMemoryView.js';
import { buildSendStats, SEND_STATS_MAX_AGE_DAYS, SEND_STATS_WINDOWS_DAYS } from './assistedApplicationSendStats.js';
import { handleDecisionStats } from './assistedApplicationDecisionStats.js';
import { ASSISTED_APPLICATION_STORAGE_BUCKET } from './assistedApplicationCvCheck.js';
import { readAssistedSiteJobUrl } from './assistedApplicationJobCard.js';
import { MAX_CV_IMAGE_INPUT_BYTES, normalizeUploadedCvBuffer } from './lib/imageCvToPdf.js';
import {
  ASSISTED_APPLICATIONS_COLLECTION,
  ASSISTED_APPLICATION_ADMIN_STATUSES,
  ASSISTED_APPLICATION_ADMIN_STATUS_SET,
  ASSISTED_APPLICATION_ORDER_ID_RE,
  hasAssistedApplicationConsent,
  isAssistedApplicationOrderActive,
  canStartAssistedApplicationWork,
  hasUnpaidSubmissionDecline,
  DAILY_DUNNING_SCHEDULE,
  DAILY_DUNNING_DAY_MS,
  DAILY_DUNNING_NOTICE_KEYS,
  DAILY_DUNNING_OFFSETS_MS,
} from './assistedApplicationConstants.js';

export { ASSISTED_APPLICATION_ADMIN_STATUSES };

const ALL_SUBMISSION_STATUSES = new Set([
  'awaiting_payment',
  'awaiting_upload',
  ...ASSISTED_APPLICATION_ADMIN_STATUS_SET,
  'cancelled',
]);

// Refund is deliberately not a generic transition: it must call the payment
// provider first and only then mark the order refunded.
const ALLOWED_TRANSITIONS = Object.freeze({
  awaiting_payment: new Set(),
  // Materials that arrive by email (reply to Valerie) move the order on
  // directly; the upload page keeps its own awaiting_upload → ready path.
  awaiting_upload: new Set(['ready_for_manual_submission', 'in_progress', 'submitted', 'blocked']),
  ready_for_manual_submission: new Set(['in_progress', 'blocked', 'submitted']),
  in_progress: new Set(['submitted', 'blocked']),
  blocked: new Set(['in_progress']),
  submitted: new Set(),
  refunded: new Set(),
  cancelled: new Set(),
});

const EVENT_FOR_STATUS = Object.freeze({
  ready_for_manual_submission: 'manual_submission_queued',
  submitted: 'manual_submission_completed',
  blocked: 'manual_submission_blocked',
});

// A crashed process can leave a reservation behind after the provider has
// accepted the refund request. Stripe retries through its idempotency key;
// SumUp retries reconcile the transaction status before issuing another call.
const REFUND_RESERVATION_TTL_MS = 15 * 60 * 1000;

class AssistedApplicationAdminError extends Error {
  constructor(code, status = 400, details = null) {
    super(code);
    this.name = 'AssistedApplicationAdminError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function boundedString(value, max) {
  const result = String(value ?? '').trim();
  return result && result.length <= max ? result : '';
}

function optionalString(value, max) {
  if (value === undefined || value === null) return '';
  return boundedString(value, max);
}

function timestampToIso(value) {
  if (!value) return null;
  try {
    if (typeof value.toDate === 'function') return value.toDate().toISOString();
    if (typeof value.toMillis === 'function') return new Date(value.toMillis()).toISOString();
    const date = value instanceof Date ? value : new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  } catch {
    return null;
  }
}

function timestampMillis(value) {
  const iso = timestampToIso(value);
  return iso ? Date.parse(iso) : 0;
}

function refundReservationIsStale(value) {
  const pendingAt = timestampMillis(value);
  return pendingAt > 0 && Date.now() - pendingAt >= REFUND_RESERVATION_TTL_MS;
}

/**
 * CV visibility policy (owner decision 2026-09-29): a paid order is never
 * hidden from the queue, whatever its CV state. The CV link is withheld only
 * when a scanner reported a problem or is still running; a file no scanner
 * has seen is shown with an explicit `unscanned` badge — the same exposure as
 * the CV attachments customers send by email. Uploads are type-checked by
 * magic bytes server-side (assistedApplicationUpload.js) before they land.
 */
const CV_LINK_WITHHELD_SCAN_STATUSES = new Set(['pending', 'infected', 'rejected', 'error']);

function cvScanStatusFor(data) {
  if (!data?.cvStorageKey) return null;
  return boundedString(data.cvScanStatus, 40).toLowerCase() || 'unscanned';
}

/** Server-side magic-byte verdict for the current CV (assistedApplicationCvCheck.js). */
function cvFileCheckFor(data) {
  const check = data?.cvFileCheck;
  if (!data?.cvStorageKey || !check || check.key !== data.cvStorageKey) return null;
  return boundedString(check.verdict, 40) || null;
}

function notificationStatus(data, key) {
  return boundedString(data?.notifications?.[key]?.status, 40) || null;
}

function eventCount(value) {
  const count = Number(value);
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

/**
 * Every e-mail the candidate received, with what the providers reported back
 * (assistedApplicationEmailEvents.js): delivery, opens, clicks, bounces.
 */
function candidateEmailsFor(data) {
  const engagement = data?.emailEngagement && typeof data.emailEngagement === 'object' ? data.emailEngagement : {};
  const notifications = data?.notifications && typeof data.notifications === 'object' ? data.notifications : {};
  const keys = new Set([
    ...Object.keys(notifications).filter((key) => /^(customer_|auto_candidate_)/.test(key)),
    ...Object.keys(engagement),
  ]);
  return [...keys]
    .filter((key) => /^[a-z0-9_]{1,80}$/.test(key))
    .map((key) => {
      const events = engagement[key] || {};
      const sent = notifications[key] || {};
      return {
        key,
        status: boundedString(sent.status, 40) || null,
        sentAt: timestampToIso(sent.sentAt),
        delivered: eventCount(events.delivered),
        opens: eventCount(events.opens),
        clicks: eventCount(events.clicks),
        bounces: eventCount(events.bounces),
        complaints: eventCount(events.complaints),
        firstOpenAt: timestampToIso(events.firstOpenAt),
        lastOpenAt: timestampToIso(events.lastOpenAt),
        lastClickAt: timestampToIso(events.lastClickAt),
        lastClickUrl: optionalString(events.lastClickUrl, 300) || null,
      };
    })
    .sort((a, b) => String(a.sentAt || a.firstOpenAt || '').localeCompare(String(b.sentAt || b.firstOpenAt || '')))
    .slice(0, 40);
}

function isAssistedApplicationStorageKey(orderId, value) {
  const key = boundedString(value, 600);
  const prefix = `assisted-application-uploads/${orderId}/`;
  if (!key.startsWith(prefix)) return false;
  const fileName = key.slice(prefix.length);
  return /^[A-Za-z0-9._-]+$/.test(fileName) && !fileName.includes('..');
}

function statusFor(order) {
  const status = boundedString(order?.submissionStatus, 80);
  return ALL_SUBMISSION_STATUSES.has(status) ? status : 'awaiting_payment';
}

function amountFor(order) {
  const amount = Number(order?.amountTotal);
  return Number.isFinite(amount) ? amount : null;
}

function dunningForAdmin(order, nowMs = Date.now()) {
  const charge = order.submissionCharge;
  const dunning = charge?.dunning;
  if (!dunning) return {};

  const daily = dunning.schedule === DAILY_DUNNING_SCHEDULE;
  const startedAt = Number(dunning.startedAt);
  const deadlineAt = Number(dunning.deadlineAt);
  const firstAttemptAt = Number(charge.firstAttemptAt) || startedAt;
  const notices = daily
    ? DAILY_DUNNING_NOTICE_KEYS.map((key, index) => [key, startedAt + DAILY_DUNNING_OFFSETS_MS[index]])
    : [
      [DAILY_DUNNING_NOTICE_KEYS[0], startedAt],
      [DAILY_DUNNING_NOTICE_KEYS[1], firstAttemptAt + CHARGE_ATTEMPT_OFFSETS_MS[1]],
      ['customer_charge_failed', Number(charge.failedAt) || firstAttemptAt + CHARGE_ATTEMPT_OFFSETS_MS[2]],
      [DAILY_DUNNING_NOTICE_KEYS[2], deadlineAt - 2 * DAILY_DUNNING_DAY_MS],
    ];
  const sentNotices = notices.filter(([key]) => order.notifications?.[key]?.status === 'sent').length;
  const next = hasUnpaidSubmissionDecline(order) && !order.unpaidWithdrawal && nowMs < deadlineAt
    ? notices.find(([key, at], index) => at > 0 && at < deadlineAt
      && !['sent', 'ambiguous'].includes(order.notifications?.[key]?.status)
      && (daily ? nowMs < at + DAILY_DUNNING_DAY_MS : index >= Math.min(3, charge.attempt - 1)))
    : null;
  return { dunningSchedule: daily ? DAILY_DUNNING_SCHEDULE : 'legacy', sentNotices, nextNoticeAt: next?.[1] ?? null };
}

const OWN_SITE_HOSTS = new Set(['frontaliereticino.ch', 'www.frontaliereticino.ch']);
const OWN_SITE_JOB_DETAIL_PATH_RE = /^\/(?:cerca-lavoro-ticino|en\/find-jobs-ticino|de\/jobs-tessin|fr\/trouver-emploi-tessin|it\/lavoro)\/[^/]+\/?$/i;

function isHttpUrl(value) {
  try {
    const protocol = new URL(String(value || '').trim()).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function isOwnSiteUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    return url.protocol === 'https:' && OWN_SITE_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function cleanOwnSiteJobDetailUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'https:' || !OWN_SITE_HOSTS.has(url.hostname.toLowerCase())) return '';
    if (!OWN_SITE_JOB_DETAIL_PATH_RE.test(url.pathname)) return '';
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return '';
  }
}

function orderLinksFrom(data, draft = null) {
  const externalCandidates = [data?.jobUrl, draft?.job?.postingUrl, draft?.channel?.applyUrl, draft?.job?.applyUrl];
  const publicJobUrl = externalCandidates
    .map((candidate) => boundedString(candidate, 500))
    .find((candidate) => candidate && isHttpUrl(candidate) && !isOwnSiteUrl(candidate)) || '';
  const siteCandidates = [draft?.job?.publishedPostingUrl, data?.jobUrl, data?.orderPageUrl];
  const publishedJobUrl = siteCandidates
    .map((candidate) => cleanOwnSiteJobDetailUrl(candidate))
    .find(Boolean) || '';
  return { publicJobUrl, publishedJobUrl };
}

function serializeOrder(doc, cvUrl) {
  const data = doc.data() || {};
  const links = orderLinksFrom(data);
  return {
    orderId: doc.id,
    jobId: boundedString(data.jobId, 200),
    jobUrl: boundedString(data.jobUrl, 500),
    publicJobUrl: links.publicJobUrl,
    publishedJobUrl: links.publishedJobUrl,
    companyId: boundedString(data.companyId || data.companyName, 200),
    companyName: boundedString(data.companyName, 200),
    jobTitle: boundedString(data.jobTitle, 300),
    billingMode: boundedString(data.billingMode, 80) || null,
    parentServiceId: boundedString(data.parentServiceId, 200) || null,
    experimentVariant: boundedString(data.experimentVariant, 80),
    copyVariant: boundedString(data.copyVariant, 80) || 'control',
    layoutVariant: boundedString(data.layoutVariant, 80) || 'control',
    ...(boundedString(data.priceVariant, 80) ? { priceVariant: boundedString(data.priceVariant, 80) } : {}),
    paymentStatus: boundedString(data.paymentStatus, 40),
    paymentOption: boundedString(data.paymentOption, 40) || null,
    unpaidWithdrawal: data.unpaidWithdrawal ? {
      status: data.unpaidWithdrawal.status,
      channel: data.unpaidWithdrawal.channel,
      paymentBeforeWithdrawalConfirmedAt: data.unpaidWithdrawal.paymentBeforeWithdrawalConfirmedAt || null,
      paymentInVerification: Boolean(data.unpaidWithdrawal.heldPayment),
      paidAfterIntentAt: data.unpaidWithdrawal.paidAfterIntentAt || null,
      paymentAfterWithdrawalAt: data.unpaidWithdrawal.paymentAfterWithdrawalAt || null,
      preview: data.unpaidWithdrawal.preview || '',
    } : null,
    amountTotal: amountFor(data),
    currency: boundedString(data.currency || 'eur', 12).toUpperCase(),
    paymentProvider: boundedString(data.paymentProvider || 'stripe', 40) || 'stripe',
    paidAt: timestampToIso(data.paidAt),
    // «Paga dopo»: the panel sees why an order is waiting for, held from, or past its charge.
    ...(data.paymentOption ? {
      authorizedAt: timestampToIso(data.authorizedAt),
      submissionCharge: {
        status: boundedString(data.submissionCharge?.status, 40) || null,
        attempt: Number(data.submissionCharge?.attempt) || 0,
        reason: boundedString(data.submissionCharge?.reason, 80) || null,
        lastError: boundedString(data.submissionCharge?.lastError, 80) || null,
        dueAt: Number(data.submissionCharge?.dueAt) || null,
        chargedAt: Number(data.submissionCharge?.chargedAt) || null,
        deadlineAt: Number(data.submissionCharge?.dunning?.deadlineAt) || null,
        dunningClosedAt: Number(data.submissionCharge?.dunning?.closedAt) || null,
        ...dunningForAdmin(data),
      },
      // What the candidate accepted (the amount of the single charge) and what the owner may do about the charge.
      authorizedAmountCents: Number.isSafeInteger(data.paymentAuthorization?.amountCents) ? data.paymentAuthorization.amountCents : null,
      chargeReleasable: chargeReleasable(data),
      // A payment taken twice: the owner refunds the second one (`refundDuplicate`), once.
      duplicatePayment: data.duplicatePayment ? {
        source: boundedString(data.duplicatePayment.source, 40) || null,
        amountCents: Number.isSafeInteger(data.duplicatePayment.amountCents) ? data.duplicatePayment.amountCents : null,
        refundable: Boolean(data.duplicatePayment.transactionId) && !data.duplicatePayment.refund,
        refundStatus: boundedString(data.duplicatePayment.refund?.status, 20) || null,
      } : null,
    } : {}),
    applicantName: optionalString(data.applicantName, 200) || null,
    applicantEmail: optionalString(data.applicantEmail, 320) || null,
    applicantPhone: optionalString(data.applicantPhone, 80) || null,
    customerEmail: optionalString(data.customerEmail, 320) || null,
    locale: boundedString(data.locale, 8) || null,
    hasCv: Boolean(data.cvStorageKey),
    cvUrl: cvUrl || null,
    cvScanStatus: cvScanStatusFor(data),
    cvFileCheck: cvFileCheckFor(data),
    emails: {
      intro: notificationStatus(data, 'customer_intro'),
      reminder: notificationStatus(data, 'customer_materials_reminder'),
      submitted: notificationStatus(data, 'customer_submitted'),
    },
    candidateEmails: candidateEmailsFor(data),
    cvUploadedAt: timestampToIso(data.cvUploadedAt),
    consentVersion: optionalString(data.consentVersion, 120) || null,
    consentedAt: timestampToIso(data.consentedAt),
    submissionStatus: statusFor(data),
    automationState: boundedString(data.automationState, 40) || null,
    candidateStaleArchivedAt: timestampToIso(data.candidateStaleArchivedAt),
    submissionNotes: optionalString(data.submissionNotes, 2000) || null,
    submittedAt: timestampToIso(data.submittedAt),
    blockedAt: timestampToIso(data.blockedAt),
    refundedAt: timestampToIso(data.refundedAt),
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

const CANDIDATE_SUBMITTED_STATUSES = new Set([
  'ready_for_manual_submission',
  'in_progress',
  'submitted',
  'blocked',
]);

/**
 * The state shown by AssistedApplicationUpload for this order. Keep the
 * precedence identical to the candidate page: a submission already taken in
 * charge wins over payment, then a confirmed payment wins over waiting/error.
 */
function candidatePageStateFor(order) {
  const submissionStatus = statusFor(order);
  if (CANDIDATE_SUBMITTED_STATUSES.has(submissionStatus)) return 'submitted';
  if (isAssistedApplicationOrderActive(order)) return 'paid';
  if (order?.paymentStatus === 'failed' || order?.paymentStatus === 'refunded') return 'error';
  return 'pending';
}

function serializeCandidateView(doc) {
  const data = doc.data() || {};
  return {
    orderId: doc.id,
    jobTitle: boundedString(data.jobTitle, 300),
    companyName: boundedString(data.companyName, 200),
    pageState: candidatePageStateFor(data),
    paymentStatus: boundedString(data.paymentStatus, 40),
    submissionStatus: statusFor(data),
    hasCv: Boolean(data.cvStorageKey),
    hasConsent: hasAssistedApplicationConsent(data),
    updatedAt: timestampToIso(data.updatedAt || data.statusChangedAt || data.createdAt),
  };
}

/**
 * The admin endpoint is the only path that turns a private Storage key into a
 * client-visible signed URL; the browser can never self-attest a scan verdict
 * (`cvScanStatus` is outside the candidate's writable keys in firestore.rules).
 */
async function cvUrlForOrder(orderId, data) {
  const key = data?.cvStorageKey;
  if (!isAssistedApplicationStorageKey(orderId, key)) return null;
  if (CV_LINK_WITHHELD_SCAN_STATUSES.has(cvScanStatusFor(data))) return null;
  const fileCheck = cvFileCheckFor(data);
  if (fileCheck && fileCheck !== 'ok') return null;
  return resolveCvLink(key);
}

function requestedStatus(req) {
  const raw = req.query?.status;
  const status = Array.isArray(raw) ? raw[0] : raw;
  if (status === undefined || status === null || String(status).trim() === '') return null;
  const normalized = boundedString(status, 80);
  if (!ASSISTED_APPLICATION_ADMIN_STATUSES.includes(normalized)) {
    throw new AssistedApplicationAdminError('invalid_status', 400);
  }
  return normalized;
}

function requestedBillingMode(req) {
  const raw = req.query?.billingMode;
  const billingMode = Array.isArray(raw) ? raw[0] : raw;
  if (billingMode === undefined || billingMode === null || String(billingMode).trim() === '') return null;
  const normalized = boundedString(billingMode, 80);
  if (normalized !== 'application_concierge') {
    throw new AssistedApplicationAdminError('invalid_billing_mode', 400);
  }
  return normalized;
}

/** GET → the operational queue, optionally narrowed by status and billing mode. */
export async function handleListAssistedApplications(db, status = null, billingMode = null) {
  const snapshot = await db.collection(ASSISTED_APPLICATIONS_COLLECTION).get();
  const docs = (snapshot.docs || []).filter((doc) => {
    const data = doc.data() || {};
    if (billingMode === 'application_concierge') {
      if (data.billingMode !== billingMode) return false;
    } else if (data.billingMode === 'application_concierge') return false;
    const submissionStatus = statusFor(data);
    const isPaidOrder = isAssistedApplicationOrderActive(data);
    const isRefundedOrder = submissionStatus === 'refunded' && data.paymentStatus === 'refunded';
    return (status ? submissionStatus === status : ASSISTED_APPLICATION_ADMIN_STATUSES.includes(submissionStatus))
      && (isPaidOrder || isRefundedOrder);
  });

  const orders = await Promise.all(docs.map(async (doc) => {
    const data = doc.data() || {};
    const order = serializeOrder(doc, await cvUrlForOrder(doc.id, data));
    order.automation = await loadAutomationForAdmin(db, doc.id, { signUrl: resolveCvLink }).catch((error) => {
      console.error('[manageAssistedApplicationAdmin] automation view failed', doc.id, error instanceof Error ? error.message : String(error));
      return null;
    });
    const links = orderLinksFrom(data, order.automation?.draft);
    order.publicJobUrl = links.publicJobUrl;
    order.publishedJobUrl = links.publishedJobUrl || cleanOwnSiteJobDetailUrl(
      await readAssistedSiteJobUrl({ jobId: order.jobId, locale: data.locale || 'it' }),
    );
    return order;
  }));
  orders.sort((left, right) => Date.parse(right.createdAt || '') - Date.parse(left.createdAt || ''));
  // The last self-check of the PDF renderer (assistedApplicationRendererCheck.js):
  // only read here, never rendered, and the queue does not fail on it.
  let pdfRenderer = null;
  try {
    pdfRenderer = await readRendererCheck(db);
  } catch (error) {
    console.error('[manageAssistedApplicationAdmin] renderer check not read', error instanceof Error ? error.message : String(error));
  }
  return { status: 200, body: { ok: true, orders, pdfRenderer } };
}

// The send statistics are the same for a few minutes: opening the panel must not read the orders again each time.
const SEND_STATS_CACHE_MS = 5 * 60 * 1000;
const SEND_STATS_MAX_ORDERS = 1000;
const SEND_STATS_READ_CHUNK = 20;
let sendStatsCache = null;

/** For the tests: forget the cached statistics. */
export function resetSendStatsCache() {
  sendStatsCache = null;
}

/**
 * GET ?view=sendStats → «Invii per portale»: sums over the active orders of the last 90 days
 * (assistedApplicationSendStats.js), computed here and not in the browser. An order paid at checkout carries `paidAt`;
 * a send-then-pay order only gets it when charged, so it is found by `authorizedAt` (card registered) with a second
 * query and the two are joined by id. Only the orders that can count in the 30-day window have their flow and draft
 * read. If either query hits the cap the result says `partial`; it is kept for a few minutes.
 */
export async function handleSendStats(db, { refresh = false, nowMs = Date.now() } = {}) {
  if (!refresh && sendStatsCache && nowMs - sendStatsCache.at < SEND_STATS_CACHE_MS) {
    return { status: 200, body: { ok: true, stats: sendStatsCache.stats, cached: true } };
  }
  const day = 24 * 60 * 60 * 1000;
  const since = Timestamp.fromMillis(nowMs - SEND_STATS_MAX_AGE_DAYS * day);
  const readSince = (field) => db.collection(ASSISTED_APPLICATIONS_COLLECTION)
    .where(field, '>=', since).limit(SEND_STATS_MAX_ORDERS).get();
  const [paidSnapshot, authorizedSnapshot] = await Promise.all([readSince('paidAt'), readSince('authorizedAt')]);
  const partial = (paidSnapshot.docs || []).length >= SEND_STATS_MAX_ORDERS
    || (authorizedSnapshot.docs || []).length >= SEND_STATS_MAX_ORDERS;
  const byId = new Map();
  for (const doc of [...(paidSnapshot.docs || []), ...(authorizedSnapshot.docs || [])]) byId.set(doc.id, doc);
  const monthStart = nowMs - SEND_STATS_WINDOWS_DAYS.month * day;
  const docs = [...byId.values()].filter((doc) => {
    const data = doc.data() || {};
    if (data.billingMode === 'application_concierge') return false;
    if (!isAssistedApplicationOrderActive(data) && data.paymentStatus !== 'refunded') return false;
    return Math.max(timestampMillis(data.paidAt), timestampMillis(data.authorizedAt), timestampMillis(data.submittedAt)) >= monthStart;
  });
  const orders = [];
  for (let index = 0; index < docs.length; index += SEND_STATS_READ_CHUNK) {
    const chunk = docs.slice(index, index + SEND_STATS_READ_CHUNK);
    orders.push(...await Promise.all(chunk.map(async (doc) => {
      const [flowSnapshot, draftSnapshot] = await Promise.all([flowRefFor(db, doc.id).get(), draftRefFor(db, doc.id).get()]);
      return { order: doc.data() || {}, flow: flowSnapshot.exists ? flowSnapshot.data() || {} : null, draft: draftSnapshot.exists ? draftSnapshot.data() || {} : null };
    })));
  }
  const stats = buildSendStats({ orders, nowMs, partial });
  sendStatsCache = { at: nowMs, stats };
  return { status: 200, body: { ok: true, stats, cached: false } };
}

/** Read only the candidate-facing order state for the owner preview. */
async function handleCandidateView(db, raw) {
  const orderId = boundedString(raw.orderId, 200);
  if (!orderId || !/^[A-Za-z0-9_-]+$/.test(orderId)) {
    throw new AssistedApplicationAdminError('invalid_input', 400);
  }
  const doc = await db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId).get();
  if (!doc.exists) throw new AssistedApplicationAdminError('order_not_found', 404);
  return {
    status: 200,
    body: { ok: true, candidateView: serializeCandidateView(doc) },
  };
}

function transitionErrorResponse(error) {
  if (error instanceof AssistedApplicationAdminError) {
    return { status: error.status, body: { ok: false, error: error.code, ...(error.details || {}) } };
  }
  throw error;
}

function transitionEventType(fromStatus, toStatus) {
  if (fromStatus === 'awaiting_upload' && toStatus === 'in_progress') return 'materials_received_by_email';
  const eventType = EVENT_FOR_STATUS[toStatus];
  if (!eventType || fromStatus === toStatus) return null;
  return eventType;
}

function transitionPayload(fromStatus, toStatus, notes, adminEmail) {
  const timestamp = FieldValue.serverTimestamp();
  const payload = {
    submissionStatus: toStatus,
    statusChangedAt: timestamp,
    updatedAt: timestamp,
  };
  if (notes) payload.submissionNotes = notes;
  if (toStatus === 'submitted') payload.submittedAt = timestamp;
  if (toStatus === 'blocked') payload.blockedAt = timestamp;
  const eventType = transitionEventType(fromStatus, toStatus);
  return {
    payload,
    eventType,
    event: eventType
      ? buildAssistedApplicationEvent(eventType, {
        actorEmail: adminEmail,
        fromStatus,
        toStatus,
        ...(notes ? { submissionNotes: notes } : {}),
      })
      : null,
  };
}

async function handleTransition(db, raw, adminEmail) {
  const orderId = boundedString(raw.orderId, 200);
  const toStatus = boundedString(raw.submissionStatus || raw.status, 80);
  const notes = optionalString(raw.submissionNotes ?? raw.notes, 2000);
  if (!orderId || !ALL_SUBMISSION_STATUSES.has(toStatus)) {
    throw new AssistedApplicationAdminError('invalid_input', 400);
  }
  if (toStatus === 'blocked' && !notes) {
    throw new AssistedApplicationAdminError('blocked_reason_required', 400);
  }

  const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  let automated = false;
  try {
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(orderRef);
      if (!snapshot.exists) throw new AssistedApplicationAdminError('order_not_found', 404);
      const current = snapshot.data() || {};
      automated = Boolean(current.automationState);
      const fromStatus = statusFor(current);
      if (!isAssistedApplicationOrderActive(current)) {
        throw new AssistedApplicationAdminError('payment_not_confirmed', 409);
      }
      if (current.refundStatus === 'pending') {
        throw new AssistedApplicationAdminError('refund_in_progress', 409);
      }
      if (!ALLOWED_TRANSITIONS[fromStatus]?.has(toStatus)) {
        throw new AssistedApplicationAdminError('invalid_transition', 409);
      }
      const { payload, event } = transitionPayload(fromStatus, toStatus, notes, adminEmail);
      transaction.set(orderRef, payload, { merge: true });
      if (event) {
        transaction.set(orderRef.collection('events').doc(), event);
      }
    });
  } catch (error) {
    return transitionErrorResponse(error);
  }
  // An automated order Valerie marks sent from the queue closes its flow too
  // (owner_submitted), so the automation box agrees with the queue. Only a
  // flow the robot left to her moves; anything else is ignored.
  if (toStatus === 'submitted' && automated) {
    await recordOwnerSubmission({ db, orderId, adminEmail, via: 'owner', fromQueue: true, runEffect: runAutomationEffect }).catch((error) => console.error('[manageAssistedApplicationAdmin] flow not closed', orderId, error instanceof Error ? error.message : String(error)));
  }
  return { status: 200, body: { ok: true, orderId, submissionStatus: toStatus } };
}

function paymentReferenceFromOrder(order) {
  const paymentIntent = boundedString(order?.stripePaymentIntentId || order?.paymentIntentId, 200);
  if (paymentIntent) return { type: 'payment_intent', id: paymentIntent };
  const charge = boundedString(order?.stripeChargeId || order?.chargeId, 200);
  return charge ? { type: 'charge', id: charge } : null;
}

async function resolvePaymentReference(order, stripe) {
  const direct = paymentReferenceFromOrder(order);
  if (direct) return direct;
  const sessionId = boundedString(order?.stripeCheckoutSessionId || order?.stripeSessionId, 200);
  if (!sessionId || !stripe.checkout?.sessions?.retrieve) return null;
  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    const paymentIntent = typeof session?.payment_intent === 'string'
      ? session.payment_intent
      : session?.payment_intent?.id;
    return paymentIntent ? { type: 'payment_intent', id: paymentIntent } : null;
  } catch (error) {
    console.error('[manageAssistedApplicationAdmin] payment reference lookup failed', error instanceof Error ? error.message : String(error));
    return null;
  }
}

async function resolveSumUpPaymentReference(order) {
  const direct = boundedString(order?.sumupTransactionId, 200);
  if (direct) return { type: 'sumup_transaction', id: direct };
  const checkoutId = boundedString(order?.sumupCheckoutId, 200);
  if (!checkoutId) return null;
  try {
    const checkout = await retrieveSumUpCheckout(checkoutId);
    const transaction = Array.isArray(checkout?.transactions)
      ? checkout.transactions[checkout.transactions.length - 1]
      : null;
    const transactionId = boundedString(transaction?.id || checkout?.transaction_id, 200);
    return transactionId ? { type: 'sumup_transaction', id: transactionId } : null;
  } catch (error) {
    console.error('[manageAssistedApplicationAdmin] SumUp payment reference lookup failed', error instanceof Error ? error.message : String(error));
    return null;
  }
}

async function sumUpRefundState(order, transactionId) {
  const checkoutId = boundedString(order?.sumupCheckoutId, 200);
  if (!checkoutId) return { available: false, status: null };
  try {
    const checkout = await retrieveSumUpCheckout(checkoutId);
    const transactions = Array.isArray(checkout?.transactions) ? checkout.transactions : [];
    const transaction = transactions.find((candidate) => candidate?.id === transactionId)
      || (transactions.length === 1 ? transactions[0] : null);
    return {
      available: true,
      status: boundedString(transaction?.status, 40).toUpperCase() || null,
    };
  } catch (error) {
    console.error('[manageAssistedApplicationAdmin] SumUp refund status lookup failed', error instanceof Error ? error.message : String(error));
    return { available: false, status: null };
  }
}

async function reserveRefund(db, orderRef, { sumUpTransactionId = null } = {}) {
  const reservationId = randomUUID();
  let alreadyRefunded = false;
  let sumUpRefundRequestAlreadyRecorded = false;
  let sumUpRefundRequestStatus = null;
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(orderRef);
    if (!snapshot.exists) throw new AssistedApplicationAdminError('order_not_found', 404);
    const order = snapshot.data() || {};
    if (order.paymentStatus === 'refunded' || order.submissionStatus === 'refunded') {
      alreadyRefunded = true;
      return;
    }
    if (order.paymentStatus !== 'paid') {
      throw new AssistedApplicationAdminError('payment_not_refundable', 409);
    }
    if (order.submissionStatus === 'submitted') {
      throw new AssistedApplicationAdminError('already_submitted', 409);
    }
    const existingSumUpRequestId = boundedString(order.sumupRefundRequestId, 200);
    const existingSumUpRequestStatus = boundedString(order.sumupRefundRequestStatus, 40) || 'requested';
    const canReconcileAcceptedSumUpRequest = Boolean(
      sumUpTransactionId
      && existingSumUpRequestId === sumUpTransactionId
      && existingSumUpRequestStatus === 'accepted',
    );
    if (
      order.refundStatus === 'pending'
      && !refundReservationIsStale(order.refundPendingAt)
      && !canReconcileAcceptedSumUpRequest
    ) {
      throw new AssistedApplicationAdminError('refund_in_progress', 409);
    }
    if (sumUpTransactionId) {
      if (existingSumUpRequestId && existingSumUpRequestId !== sumUpTransactionId) {
        throw new AssistedApplicationAdminError('payment_reference_changed', 409);
      }
      sumUpRefundRequestAlreadyRecorded = Boolean(existingSumUpRequestId);
      sumUpRefundRequestStatus = existingSumUpRequestId
        ? existingSumUpRequestStatus
        : 'requested';
    }
    const update = {
      refundStatus: 'pending',
      refundReservationId: reservationId,
      refundPendingAt: new Date(),
      updatedAt: FieldValue.serverTimestamp(),
      // SumUp's refund endpoint has no idempotency key. Persist the
      // transaction reference before calling it: a later retry can fence off
      // a second provider request even while SumUp's status is still stale.
      ...(sumUpTransactionId ? {
        sumupRefundRequestId: sumUpTransactionId,
        sumupRefundRequestStatus: sumUpRefundRequestStatus,
        sumupRefundRequestedAt: order.sumupRefundRequestedAt || new Date(),
      } : {}),
    };
    transaction.set(orderRef, update, { merge: true });
  });
  return {
    reservationId,
    alreadyRefunded,
    sumUpRefundRequestAlreadyRecorded,
    sumUpRefundRequestStatus,
  };
}

async function releaseRefundReservation(db, orderRef, reservationId, { clearSumUpRefundRequest = false } = {}) {
  try {
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(orderRef);
      const order = snapshot.exists ? snapshot.data() || {} : null;
      if (!order || order.refundStatus !== 'pending' || order.refundReservationId !== reservationId) return;
      const update = {
        refundStatus: null,
        refundReservationId: null,
        refundPendingAt: null,
        updatedAt: FieldValue.serverTimestamp(),
        ...(clearSumUpRefundRequest ? {
          sumupRefundRequestId: null,
          sumupRefundRequestStatus: null,
          sumupRefundRequestedAt: null,
          sumupRefundAcceptedAt: null,
        } : {}),
      };
      transaction.set(orderRef, update, { merge: true });
    });
  } catch (error) {
    console.error('[manageAssistedApplicationAdmin] refund reservation release failed', error instanceof Error ? error.message : String(error));
  }
}

async function markSumUpRefundRequestAccepted(orderRef, reservationId, transactionId) {
  const snapshot = await orderRef.get();
  const order = snapshot.exists ? snapshot.data() || {} : null;
  if (
    !order
    || order.refundStatus !== 'pending'
    || order.refundReservationId !== reservationId
  ) {
    throw new AssistedApplicationAdminError('refund_state_changed', 409);
  }
  // The reservation serializes owner actions. This journal write is kept
  // separate from the final state transaction so an unknown final commit does
  // not erase the fact that SumUp already accepted the request.
  await orderRef.set({
    sumupRefundRequestId: transactionId,
    sumupRefundRequestStatus: 'accepted',
    sumupRefundAcceptedAt: new Date(),
    sumupRefundId: transactionId,
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
}

/**
 * Full payment refund of one order, used by the owner queue and by the
 * automated flow when the ad closes before sending (actor 'automation').
 */
/**
 * «Paga dopo»: the panel «refund» of an order whose card is registered and whose application has not gone out.
 * Nothing was charged, so no money moves and nothing is written as refunded money (`paymentStatus` stays
 * `authorized`, no refund id); the order closes the way a refunded one does (same status, same event), the
 * charge is cancelled (`not_due`, card off) and the work cannot restart on it (`canStartAssistedApplicationWork`).
 */
async function closeAuthorizedOrderWithoutRefund(db, orderRef, orderId, order, raw, adminEmail) {
  const notes = optionalString(raw.submissionNotes ?? raw.notes, 2000);
  // The charge is cancelled first; one that may be running (or whose outcome is unknown) is never closed over.
  const status = order.submissionCharge?.status;
  if (status !== 'not_due') {
    const closed = await closeUnsentCharge({ db, orderId, reason: 'refund_requested' });
    if (!closed) throw new AssistedApplicationAdminError('charge_in_progress', 409);
  }
  const timestamp = FieldValue.serverTimestamp();
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(orderRef);
    const current = snapshot.exists ? snapshot.data() || {} : null;
    if (!current) throw new AssistedApplicationAdminError('order_not_found', 404);
    if (current.submissionStatus === 'refunded') return;
    if (current.submissionStatus === 'submitted' || current.paymentStatus !== 'authorized'
      || current.submissionCharge?.status !== 'not_due') {
      throw new AssistedApplicationAdminError('refund_state_changed', 409);
    }
    transaction.set(orderRef, {
      submissionStatus: 'refunded',
      refundStatus: 'completed',
      refundedAt: timestamp,
      statusChangedAt: timestamp,
      updatedAt: timestamp,
      // Why it closed, for the «non ti è stato addebitato nulla» e-mail (the order trigger sends it, once).
      notChargedReason: boundedString(raw.closureReason, 60) || null,
      ...(notes ? { submissionNotes: notes } : {}),
    }, { merge: true });
    transaction.set(orderRef.collection('events').doc(), buildAssistedApplicationEvent('refund_issued', {
      actorEmail: adminEmail,
      refundId: null,
      moneyMoved: false,
      fromStatus: statusFor(current),
      toStatus: 'refunded',
      ...(notes ? { submissionNotes: notes } : {}),
    }));
  });
  return { status: 200, body: { ok: true, orderId, submissionStatus: 'refunded', nothingToRefund: true, paymentStatus: 'authorized' } };
}

export async function issueAssistedApplicationRefund(db, raw, adminEmail) {
  return handleRefund(db, raw, adminEmail);
}

async function handleRefund(db, raw, adminEmail) {
  const orderId = boundedString(raw.orderId, 200);
  const notes = optionalString(raw.submissionNotes ?? raw.notes, 2000);
  if (!orderId) throw new AssistedApplicationAdminError('invalid_input', 400);

  const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  const snapshot = await orderRef.get();
  if (!snapshot.exists) throw new AssistedApplicationAdminError('order_not_found', 404);
  const order = snapshot.data() || {};
  if (order.billingMode === 'application_concierge') {
    throw new AssistedApplicationAdminError('parent_service_refund_required', 409);
  }
  if (order.paymentStatus === 'refunded' || order.submissionStatus === 'refunded') {
    return { status: 200, body: { ok: true, orderId, submissionStatus: 'refunded', alreadyRefunded: true } };
  }
  // «Paga dopo»: before the charge nothing was taken, so there is nothing to refund. The pending charge is
  // cancelled (nothing will be charged, the card is switched off) and the caller is told in so many words.
  if (order.paymentOption === 'on_submission' && order.paymentStatus === 'authorized' && order.submissionStatus !== 'submitted') {
    return closeAuthorizedOrderWithoutRefund(db, orderRef, orderId, order, raw, adminEmail);
  }
  if (order.paymentStatus !== 'paid') {
    throw new AssistedApplicationAdminError('payment_not_refundable', 409);
  }
  if (order.submissionStatus === 'submitted') {
    throw new AssistedApplicationAdminError('already_submitted', 409);
  }

  const sumUpOrder = order.paymentProvider === 'sumup';
  const staleRefundReservation = order.refundStatus === 'pending'
    && refundReservationIsStale(order.refundPendingAt);
  const stripe = sumUpOrder ? null : await getStripe();
  const reference = sumUpOrder
    ? await resolveSumUpPaymentReference(order)
    : await resolvePaymentReference(order, stripe);
  if (!reference) throw new AssistedApplicationAdminError('payment_reference_missing', 409);

  const reservation = await reserveRefund(
    db,
    orderRef,
    sumUpOrder ? { sumUpTransactionId: reference.id } : undefined,
  );
  if (reservation.alreadyRefunded) {
    return { status: 200, body: { ok: true, orderId, submissionStatus: 'refunded', alreadyRefunded: true } };
  }

  let providerRefundConfirmed = false;
  if (sumUpOrder) {
    const providerState = await sumUpRefundState(order, reference.id);
    if (providerState.status === 'REFUNDED') {
      providerRefundConfirmed = true;
    } else if (
      reservation.sumUpRefundRequestAlreadyRecorded
      && reservation.sumUpRefundRequestStatus === 'accepted'
    ) {
      // The previous request already received a successful response. The
      // provider status can lag behind that response, so never POST again.
      providerRefundConfirmed = true;
    } else if (reservation.sumUpRefundRequestAlreadyRecorded) {
      // A prior process recorded the request but did not receive a durable
      // success marker. Keep the reservation for reconciliation; a second
      // POST would be unsafe because SumUp has no refund idempotency key.
      console.error('[manageAssistedApplicationAdmin] SumUp refund request outcome unresolved; retry postponed', orderId);
      return { status: 502, body: { ok: false, error: 'payment_refund_failed' } };
    } else if (staleRefundReservation && !providerState.available) {
      // The previous attempt may already have reached SumUp. Do not issue a
      // second refund while the provider status is unavailable; keep this
      // reservation so a later retry can reconcile it safely.
      console.error('[manageAssistedApplicationAdmin] SumUp refund status unavailable; retry postponed', orderId);
      return { status: 502, body: { ok: false, error: 'payment_refund_failed' } };
    }
  }

  let refund;
  try {
    refund = providerRefundConfirmed
      ? { status: 204 }
      : sumUpOrder
      ? await refundSumUpTransaction(reference.id)
      : await stripe.refunds.create(
        reference.type === 'charge' ? { charge: reference.id } : { payment_intent: reference.id },
        { idempotencyKey: `assisted-application-refund:${orderId}` },
      );
  } catch (error) {
    if (sumUpOrder) {
      const providerState = await sumUpRefundState(order, reference.id);
      if (providerState.status === 'REFUNDED') {
        refund = { status: 204 };
      } else {
        // Retain the durable request fence. The owner can reconcile the
        // provider status later, but this attempt must never POST a second
        // refund after an ambiguous provider response.
        if (
          error instanceof SumUpApiError
          && error.status >= 400
          && error.status < 500
          && ![409, 429].includes(error.status)
        ) {
          await releaseRefundReservation(db, orderRef, reservation.reservationId, {
            clearSumUpRefundRequest: true,
          });
        }
        console.error('[manageAssistedApplicationAdmin] SumUp refund outcome uncertain; retry postponed', orderId);
        return { status: 502, body: { ok: false, error: 'payment_refund_failed' } };
      }
    } else {
      await releaseRefundReservation(db, orderRef, reservation.reservationId);
      console.error('[manageAssistedApplicationAdmin] payment refund failed', error instanceof Error ? error.message : String(error));
      return { status: 502, body: { ok: false, error: 'payment_refund_failed' } };
    }
  }

  const refundSucceeded = sumUpOrder
    ? Boolean(refund && (
      refund.status === 204
      || refund.status === 'REFUNDED'
      || refund.simple_status === 'REFUNDED'
    ))
    : refund?.status === 'succeeded';
  if (!refundSucceeded) {
    await releaseRefundReservation(db, orderRef, reservation.reservationId, {
      clearSumUpRefundRequest: sumUpOrder,
    });
    console.error('[manageAssistedApplicationAdmin] payment refund did not succeed', refund?.status || 'missing_status');
    return { status: 502, body: { ok: false, error: 'payment_refund_failed' } };
  }

  if (sumUpOrder && reservation.sumUpRefundRequestStatus !== 'accepted') {
    try {
      await markSumUpRefundRequestAccepted(orderRef, reservation.reservationId, reference.id);
    } catch (error) {
      console.error('[manageAssistedApplicationAdmin] SumUp refund journal write failed', error instanceof Error ? error.message : String(error));
      return { status: 502, body: { ok: false, error: 'payment_refund_failed' } };
    }
  }

  const timestamp = FieldValue.serverTimestamp();
  const refundId = boundedString(refund?.id || refund?.transaction_id, 200)
    || (sumUpOrder ? reference.id : null);

  const commitRefundState = async () => {
    let alreadyRefunded = false;
    await db.runTransaction(async (transaction) => {
      const currentSnapshot = await transaction.get(orderRef);
      if (!currentSnapshot.exists) throw new AssistedApplicationAdminError('order_not_found', 404);
      const current = currentSnapshot.data() || {};
      if (current.paymentStatus === 'refunded' || current.submissionStatus === 'refunded') {
        alreadyRefunded = true;
        return;
      }
      // The reservation blocks ordinary admin transitions. Keep this check in
      // the final transaction too: an Admin-SDK writer outside this endpoint
      // must never be overwritten after the provider has returned.
      if (current.refundStatus !== 'pending' || current.refundReservationId !== reservation.reservationId) {
        throw new AssistedApplicationAdminError('refund_state_changed', 409);
      }
      if (current.submissionStatus === 'submitted') {
        throw new AssistedApplicationAdminError('already_submitted', 409);
      }
      const update = {
        paymentStatus: 'refunded',
        submissionStatus: 'refunded',
        refundStatus: 'completed',
        ...(sumUpOrder ? { sumupRefundId: refundId } : { stripeRefundId: refundId }),
        refundedAt: timestamp,
        statusChangedAt: timestamp,
        updatedAt: timestamp,
        ...(notes ? { submissionNotes: notes } : {}),
      };
      const event = buildAssistedApplicationEvent('refund_issued', {
        actorEmail: adminEmail,
        refundId,
        fromStatus: statusFor(current),
        toStatus: 'refunded',
        ...(notes ? { submissionNotes: notes } : {}),
      });
      transaction.set(orderRef, update, { merge: true });
      transaction.set(orderRef.collection('events').doc(), event);
    });
    return alreadyRefunded;
  };

  let alreadyRefunded = false;
  try {
    alreadyRefunded = await commitRefundState();
  } catch (error) {
    if (sumUpOrder && (await sumUpRefundState(order, reference.id)).status === 'REFUNDED') {
      try {
        alreadyRefunded = await commitRefundState();
      } catch (retryError) {
        return transitionErrorResponse(retryError);
      }
    } else {
      return transitionErrorResponse(error);
    }
  }
  if (alreadyRefunded) {
    return { status: 200, body: { ok: true, orderId, submissionStatus: 'refunded', alreadyRefunded: true } };
  }
  return {
    status: 200,
    body: {
      ok: true,
      orderId,
      submissionStatus: 'refunded',
      refundId,
    },
  };
}

const STORAGE_BUCKET = ASSISTED_APPLICATION_STORAGE_BUCKET;
const MAX_CV_BYTES = 5 * 1024 * 1024;
const CV_CONTENT_TYPES = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const OWNER_UPLOAD_STATUSES = new Set(['awaiting_upload', 'ready_for_manual_submission', 'in_progress', 'blocked']);
const REOPEN_REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,100}$/;
const MAX_REOPEN_REASON_CHARS = 500;

function normalizeReopenReason(value) {
  return String(value ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim();
}

// Local recursive walker: the reopen transaction may need to remove every
// previous upload referenced by the order or draft, while keeping arbitrary
// strings and external URLs untouched.
function collectStorageKeys(orderId, value, keys = new Set()) {
  if (typeof value === 'string') {
    if (isAssistedApplicationStorageKey(orderId, value)) keys.add(value);
    return keys;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectStorageKeys(orderId, item, keys));
    return keys;
  }
  if (value && typeof value === 'object') {
    Object.values(value).forEach((item) => collectStorageKeys(orderId, item, keys));
  }
  return keys;
}

async function cvContentFrom(raw) {
  const content = String(raw.contentBase64 || '').trim();
  const maxEncodedChars = Math.ceil(MAX_CV_IMAGE_INPUT_BYTES / 3) * 4 + 8;
  if (!content || content.length > maxEncodedChars
    || !/^[A-Za-z0-9+/]+={0,2}$/u.test(content) || content.length % 4 === 1) {
    throw new AssistedApplicationAdminError('invalid_input', 400);
  }
  const decoded = Buffer.from(content, 'base64');
  const normalized = await normalizeUploadedCvBuffer(decoded, {
    maxDocumentBytes: MAX_CV_BYTES,
    maxImageInputBytes: MAX_CV_IMAGE_INPUT_BYTES,
  });
  if (!normalized) {
    throw new AssistedApplicationAdminError('invalid_cv_file', 400);
  }
  return {
    buffer: normalized.buffer,
    type: normalized.type,
    convertedFrom: normalized.convertedFrom || null,
    sha256: createHash('sha256').update(decoded).digest('hex'),
  };
}

function reopenMarkerFor(raw, sha256) {
  const requestId = boundedString(raw.reopenRequestId, 100);
  const authorizedOrderId = boundedString(raw.authorizedOrderId, 200);
  const reason = normalizeReopenReason(raw.reopenReason);
  if (!requestId || !REOPEN_REQUEST_ID_RE.test(requestId)
    || !ASSISTED_APPLICATION_ORDER_ID_RE.test(authorizedOrderId)
    || reason.length < 3 || reason.length > MAX_REOPEN_REASON_CHARS) {
    throw new AssistedApplicationAdminError('invalid_input', 400);
  }
  return { requestId, authorizedOrderId, reason, sha256 };
}

function assertReopenEligibility({ order, flow, draft, submission, orderId, marker }) {
  if (!order) throw new AssistedApplicationAdminError('order_not_found', 404);
  if (marker.authorizedOrderId !== orderId || !ASSISTED_APPLICATION_ORDER_ID_RE.test(orderId)) {
    throw new AssistedApplicationAdminError('invalid_input', 400);
  }
  const previous = order.reopenAfterWithdrawal;
  if (previous?.requestId === marker.requestId) {
    if (previous.cvSha256 !== marker.sha256) throw new AssistedApplicationAdminError('reopen_request_conflict', 409);
    return { idempotent: true };
  }
  if (previous?.status === 'pending') throw new AssistedApplicationAdminError('reopen_in_progress', 409);
  if (order.billingMode === 'application_concierge') throw new AssistedApplicationAdminError('concierge_reopen_not_supported', 409);
  if (!canStartAssistedApplicationWork(order)) throw new AssistedApplicationAdminError('payment_not_confirmed', 409);
  if (order.submissionStatus !== 'withdrawn' || !order.withdrawnAt || flow?.state !== 'withdrawn') {
    throw new AssistedApplicationAdminError('reopen_unavailable', 409);
  }
  if (order.retentionPurgingAt || order.retentionPurgedAt || order.retentionPayloadPurgedAt) {
    throw new AssistedApplicationAdminError('reopen_unavailable', 409);
  }
  if (['pending', 'succeeded', 'refunded'].includes(order.refundStatus)
    || order.paymentStatus === 'refunded' || order.submissionStatus === 'submitted') {
    throw new AssistedApplicationAdminError('reopen_unavailable', 409);
  }
  if (draft?.sent || draft?.sentAttempt) throw new AssistedApplicationAdminError('already_submitted', 409);
  if (Object.values(submission || {}).some((record) => record?.state === 'sent' || isUnconfirmedSubmission(record))) {
    throw new AssistedApplicationAdminError('submission_unconfirmed', 409);
  }
  return { idempotent: false };
}

/**
 * Reopens one withdrawn standalone order after the owner has received a
 * clarification that only the CV should change. The request names the order
 * twice, carries an idempotency key and replaces the current draft before the
 * normal CV check/automation trigger is allowed to run.
 */
async function handleOwnerCvReplacementAfterWithdrawal(db, raw, adminEmail) {
  const orderId = boundedString(raw.orderId, 200);
  const nowMs = Date.now();
  const content = await cvContentFrom(raw);
  const marker = reopenMarkerFor(raw, content.sha256);
  if (marker.authorizedOrderId !== orderId) throw new AssistedApplicationAdminError('invalid_input', 400);

  const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  const initial = await Promise.all([
    orderRef.get(), flowRefFor(db, orderId).get(), draftRefFor(db, orderId).get(), submissionRefFor(db, orderId).get(),
  ]);
  const initialOrder = initial[0].data() || null;
  const initialCheck = assertReopenEligibility({
    order: initialOrder,
    flow: initial[1].data() || null,
    draft: initial[2].data() || null,
    submission: initial[3].data() || {},
    orderId,
    marker,
  });
  if (initialCheck.idempotent) {
    return {
      status: 200,
      body: {
        ok: true,
        orderId,
        alreadyReopened: true,
        reopenState: initialOrder.reopenAfterWithdrawal.status || 'started',
        submissionStatus: initialOrder.submissionStatus,
      },
    };
  }

  const fileName = boundedString(raw.fileName, 120);
  const stem = fileName.replace(/\.[A-Za-z0-9]{1,5}$/u, '').replace(/[^A-Za-z0-9_-]+/gu, '-').slice(0, 60) || 'cv';
  const key = `assisted-application-uploads/${orderId}/reopen-${marker.requestId}-${content.sha256.slice(0, 16)}-${stem}.${content.type}`;
  const bucket = getStorage().bucket(STORAGE_BUCKET);
  await bucket.file(key).save(content.buffer, { contentType: CV_CONTENT_TYPES[content.type], resumable: false });

  let committed = false;
  let idempotent = false;
  let idempotentState = 'started';
  let previousKeys = new Set();
  try {
    await db.runTransaction(async (transaction) => {
      const [orderSnapshot, flowSnapshot, draftSnapshot, submissionSnapshot] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(flowRefFor(db, orderId)),
        transaction.get(draftRefFor(db, orderId)),
        transaction.get(submissionRefFor(db, orderId)),
      ]);
      const order = orderSnapshot.data() || null;
      const flow = flowSnapshot.data() || null;
      const draft = draftSnapshot.data() || null;
      const submission = submissionSnapshot.data() || {};
      const check = assertReopenEligibility({ order, flow, draft, submission, orderId, marker });
      if (check.idempotent) {
        idempotent = true;
        idempotentState = order.reopenAfterWithdrawal?.status || 'started';
        return;
      }
      previousKeys = collectStorageKeys(orderId, { order, draft });
      const timestamp = FieldValue.serverTimestamp();
      transaction.set(orderRef, {
        submissionStatus: 'in_progress',
        statusChangedAt: timestamp,
        updatedAt: timestamp,
        automationState: FieldValue.delete(),
        automationDueAt: null,
        withdrawnAt: FieldValue.delete(),
        candidateWithdrawalRequestedAt: FieldValue.delete(),
        withdrawalReason: FieldValue.delete(),
        cvStorageKey: key,
        cvUploadedAt: Timestamp.fromMillis(nowMs),
        cvUploadedBy: 'owner',
        cvFileCheck: FieldValue.delete(),
        reopenAfterWithdrawal: {
          status: 'pending',
          requestId: marker.requestId,
          cvSha256: marker.sha256,
          requestedAt: nowMs,
        },
      }, { merge: true });
      if (submissionSnapshot.exists) transaction.set(submissionRefFor(db, orderId), { withdrawnAt: FieldValue.delete() }, { merge: true });
      transaction.delete(draftRefFor(db, orderId));
      transaction.set(orderRef.collection('events').doc(), buildAssistedApplicationEvent('automation_reopened_after_withdrawal', {
        actorEmail: adminEmail,
        requestId: marker.requestId,
        detectedType: content.type,
        cvSha256: marker.sha256,
        reopenReason: marker.reason,
        fromStatus: 'withdrawn',
        toStatus: 'in_progress',
      }));
      committed = true;
    });
  } catch (error) {
    await bucket.file(key).delete({ ignoreNotFound: true }).catch(() => {});
    throw error;
  }

  if (idempotent) {
    return {
      status: 200,
      body: {
        ok: true,
        orderId,
        alreadyReopened: true,
        reopenState: idempotentState,
        submissionStatus: initialOrder.submissionStatus,
      },
    };
  }
  if (!committed) throw new AssistedApplicationAdminError('reopen_unavailable', 409);
  await deleteStored(bucket, orderId, [...previousKeys].filter((oldKey) => oldKey !== key));
  return {
    status: 200,
    body: { ok: true, orderId, alreadyReopened: false, reopenState: 'pending', submissionStatus: 'in_progress' },
  };
}

/**
 * The CV arrived as an e-mail attachment: the owner uploads it for the
 * customer. Same folder, same magic-byte types and size cap as the customer
 * upload (storage.rules); the order-trigger then runs the usual type check,
 * which is what starts the automated flow.
 */
async function handleOwnerCvUpload(db, raw, adminEmail) {
  const orderId = boundedString(raw.orderId, 200);
  if (!orderId) throw new AssistedApplicationAdminError('invalid_input', 400);
  const content = String(raw.contentBase64 || '');
  const normalized = await cvContentFrom({ contentBase64: content });
  const { buffer, type } = normalized;
  const stem = boundedString(raw.fileName, 120).replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 60) || 'cv';
  const key = `assisted-application-uploads/${orderId}/${Date.now()}-${randomUUID()}-${stem}.${type}`;
  const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  const snapshot = await orderRef.get();
  if (!snapshot.exists) throw new AssistedApplicationAdminError('order_not_found', 404);
  const current = snapshot.data() || {};
  if (!canStartAssistedApplicationWork(current)) throw new AssistedApplicationAdminError('payment_not_confirmed', 409);
  if (!OWNER_UPLOAD_STATUSES.has(statusFor(current))) throw new AssistedApplicationAdminError('invalid_transition', 409);
  const bucket = getStorage().bucket(STORAGE_BUCKET);
  await bucket.file(key).save(buffer, { contentType: CV_CONTENT_TYPES[type], resumable: false });
  const fromStatus = statusFor(current);
  const timestamp = FieldValue.serverTimestamp();
  await db.runTransaction(async (transaction) => {
    transaction.set(orderRef, {
      cvStorageKey: key,
      cvUploadedAt: Timestamp.now(),
      cvUploadedBy: 'owner',
      updatedAt: timestamp,
      ...(fromStatus === 'awaiting_upload' ? { submissionStatus: 'in_progress', statusChangedAt: timestamp } : {}),
    }, { merge: true });
    transaction.set(orderRef.collection('events').doc(), buildAssistedApplicationEvent('cv_uploaded_by_owner', {
      actorEmail: adminEmail,
      detectedType: type,
    }));
    if (fromStatus === 'awaiting_upload') {
      transaction.set(orderRef.collection('events').doc(), buildAssistedApplicationEvent('materials_received_by_email', {
        actorEmail: adminEmail,
        fromStatus,
        toStatus: 'in_progress',
      }));
    }
  });
  const previous = current.cvStorageKey;
  if (previous && previous !== key && isAssistedApplicationStorageKey(orderId, previous)) {
    await bucket.file(previous).delete({ ignoreNotFound: true }).catch(() => {});
  }
  return { status: 200, body: { ok: true, orderId, detectedType: type } };
}

const PAY_LATER_ERRORS = Object.freeze({
  order_not_found: 404, not_pay_later: 409, not_submitted: 409, charge_not_held: 409, charge_not_releasable: 409,
});

/** «Addebita» / «Non addebitare»: the owner's answer on a held charge, idempotent, recorded in the order's events. */
async function handleChargeDecision(db, raw, adminEmail, decision) {
  const orderId = boundedString(raw.orderId, 200);
  if (!orderId) throw new AssistedApplicationAdminError('invalid_input', 400);
  const result = await (decision === 'release' ? releaseHeldCharge : declineHeldCharge)({ db, orderId, actorEmail: adminEmail });
  if (!result.ok) throw new AssistedApplicationAdminError(result.error, PAY_LATER_ERRORS[result.error] || 409);
  return { status: 200, body: { ok: true, orderId, ...(result.already ? { alreadyDecided: true } : {}), chargeDecision: decision } };
}

/**
 * «Rimborsa»: the second payment of an order that was paid twice (the checkout next to the card charge). SumUp's
 * refund has no idempotency key, so the request is written BEFORE it is sent and a request whose outcome is not
 * known is never sent again from here: the owner looks at the provider.
 */
async function handleRefundDuplicate(db, raw, adminEmail) {
  const orderId = boundedString(raw.orderId, 200);
  if (!orderId) throw new AssistedApplicationAdminError('invalid_input', 400);
  const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  const reserved = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(orderRef);
    if (!snapshot.exists) throw new AssistedApplicationAdminError('order_not_found', 404);
    const duplicate = (snapshot.data() || {}).duplicatePayment;
    if (!duplicate) throw new AssistedApplicationAdminError('no_duplicate_payment', 409);
    if (duplicate.refund?.status === 'refunded') return { already: true };
    if (duplicate.refund) throw new AssistedApplicationAdminError('refund_in_progress', 409);
    const transactionId = boundedString(duplicate.transactionId, 200);
    if (!transactionId) throw new AssistedApplicationAdminError('payment_reference_missing', 409);
    transaction.set(orderRef, {
      duplicatePayment: { refund: { status: 'requested', requestedAt: Date.now() } },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return { transactionId, amountCents: duplicate.amountCents ?? null };
  });
  if (reserved.already) return { status: 200, body: { ok: true, orderId, alreadyRefunded: true } };
  try {
    await refundSumUpTransaction(reserved.transactionId);
  } catch (error) {
    // A refusal that is certain (4xx but 409/429) frees the request; anything else may have reached SumUp.
    if (error instanceof SumUpApiError && error.status >= 400 && error.status < 500 && ![409, 429].includes(error.status)) {
      await orderRef.set({ duplicatePayment: { refund: null } }, { merge: true });
    }
    console.error('[manageAssistedApplicationAdmin] duplicate payment refund failed', orderId);
    return { status: 502, body: { ok: false, error: 'payment_refund_failed' } };
  }
  await db.runTransaction(async (transaction) => {
    transaction.set(orderRef, {
      duplicatePayment: { refund: { status: 'refunded', refundedAt: Date.now() } },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    transaction.set(orderRef.collection('events').doc(`duplicate-payment-refunded-${boundedString(reserved.transactionId, 60)}`.slice(0, 120)),
      buildAssistedApplicationEvent('duplicate_payment_refunded', { actorEmail: adminEmail, amountCents: reserved.amountCents }));
  });
  return { status: 200, body: { ok: true, orderId, refundedDuplicate: true } };
}

async function handleMutate(db, req, adminEmail) {
  const raw = req.body && typeof req.body === 'object' ? req.body : {};
  const action = boundedString(raw.action, 80);
  if (action === 'candidateView') return handleCandidateView(db, raw);
  if (action === 'refund') return handleRefund(db, raw, adminEmail);
  if (action === 'chargeRelease') return handleChargeDecision(db, raw, adminEmail, 'release');
  if (action === 'chargeDecline') return handleChargeDecision(db, raw, adminEmail, 'decline');
  if (action === 'refundDuplicate') return handleRefundDuplicate(db, raw, adminEmail);
  if (action === 'uploadCv') return handleOwnerCvUpload(db, raw, adminEmail);
  if (action === 'reopenAfterWithdrawal') return handleOwnerCvReplacementAfterWithdrawal(db, raw, adminEmail);
  if (AUTOMATION_ADMIN_ACTIONS.has(action)) {
    try {
      const body = await handleAutomationAdminAction(db, raw, adminEmail, {
        runEffect: runAutomationEffect,
        sendCascade: sendEmailCascade,
        bucket: getStorage().bucket(STORAGE_BUCKET),
        requireAnswerContracts: action === 'automationSetAnswers' ? await answerContractRequired(getRemoteConfigValue) : false,
        // Read only by automationRevealAccount (portal accounts on the alias).
        runKey: () => getRemoteConfigValue('ASSISTED_APPLICATION_RUN_KEY'),
        // Read only by automationFillKit: the documents the fill extension attaches.
        signUrl: resolveCvLink,
        originalCvUrl: cvUrlForOrder,
      });
      return { status: 200, body };
    } catch (error) {
      if (error instanceof AutomationAdminError) throw new AssistedApplicationAdminError(error.code, error.status, error.details);
      throw error;
    }
  }
  if (action === 'transitionStatus' || action === 'updateStatus' || action === 'transition') {
    return handleTransition(db, raw, adminEmail);
  }
  throw new AssistedApplicationAdminError('invalid_input', 400);
}

/** Entry point. Both GET and POST require the verified owner admin. */
export async function handleAssistedApplicationAdmin(req) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    return { status: 405, body: { ok: false, error: 'method_not_allowed' } };
  }

  const auth = await assertSiteAdmin(req);
  if (!auth.ok) return { status: auth.status, body: { ok: false, error: auth.error } };

  const db = getAdminDb();
  // The runner's notes on the portals' controls (the failing-field queue): the panel and the fill extension read them here.
  if (method === 'GET' && boundedString(Array.isArray(req.query?.view) ? req.query.view[0] : req.query?.view, 40) === 'fieldMemory') {
    return await handleFieldMemoryView(db).catch((error) => transitionErrorResponse(error));
  }
  try {
    if (method === 'GET' && boundedString(Array.isArray(req.query?.view) ? req.query.view[0] : req.query?.view, 40) === 'sendStats') {
      const refresh = String(Array.isArray(req.query?.refresh) ? req.query.refresh[0] : req.query?.refresh || '') === '1';
      return await handleSendStats(db, { refresh });
    }
    if (method === 'GET' && boundedString(Array.isArray(req.query?.view) ? req.query.view[0] : req.query?.view, 40) === 'decisionStats') {
      return await handleDecisionStats(db, { readSetting: getRemoteConfigValue });
    }
    if (method === 'GET') return await handleListAssistedApplications(db, requestedStatus(req), requestedBillingMode(req));
    const result = await handleMutate(db, req, auth.email);
    if (result.status >= 200 && result.status < 300 && boundedString(req.body?.action, 80) !== 'candidateView') {
      await writeAdminAuditLog({
        db,
        auth,
        action: `assisted_application_${boundedString(req.body?.action, 80)}`,
        target: boundedString(req.body?.orderId, 200) || 'queue',
        status: result.status,
        details: { submissionStatus: result.body?.submissionStatus || null },
      });
    }
    return result;
  } catch (error) {
    return transitionErrorResponse(error);
  }
}
