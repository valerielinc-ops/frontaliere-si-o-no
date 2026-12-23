/**
 * Runtime-safe constants shared by the Cloud Functions and the owner queue
 * client. Keeping the lifecycle vocabulary in one module prevents the API and
 * its UI from silently drifting apart.
 */

import { APPLICATION_CONCIERGE_CONSENT_VERSIONS } from './applicationConciergeConstants.js';

export const ASSISTED_APPLICATIONS_COLLECTION = 'assisted_applications';
// Owner-private fit verdicts of the one-off checkout (assistedApplicationFitVerdict.js); erased with the account.
export const ASSISTED_FIT_CHECKS_COLLECTION = 'assisted_application_fit_checks';
export const ASSISTED_FIT_VERDICTS_SUBCOLLECTION = 'verdicts';
// «Incolla link»: the postings of other sites a candidate pasted, kept for the checkout under the same owner-private
// parent (`{uid}/external_postings/{ext-…}`), with the preview counters on the parent itself.
export const ASSISTED_EXTERNAL_POSTINGS_SUBCOLLECTION = 'external_postings';
export const ASSISTED_APPLICATION_ORDER_ID_RE = /^[A-Za-z0-9_-]{6,128}$/;
/** Keep runner question/document arrays within the backend's candidate-review contract. */
export const ASSISTED_APPLICATION_RUNNER_EVENT_ARRAY_LIMIT = 20;
/** Server-only state and engagement records for pending-payment recovery digests. */
export const ASSISTED_APPLICATION_PAYMENT_RECOVERY_COLLECTION = 'assisted_application_payment_recovery';
/** Portal accounts the runner creates on an order's alias: `{order}/automation/accounts` (scripts/assisted-application/lib/portal/account.mjs). */
export const PORTAL_ACCOUNTS_DOC_ID = 'accounts';
/** Admin-only lifecycle audit: `{order}/events/{eventId}`. */
export const ASSISTED_APPLICATION_AUDIT_SUBCOLLECTION = 'events';

// The kinds of documents a posting may require besides the CV and the cover
// letter (assistedApplicationExtraDocuments.js, the requirements schema).
export const DOCUMENT_KINDS = Object.freeze([
  'school_report', 'aptitude_test', 'diploma', 'certificate', 'reference', 'work_permit', 'identity', 'portfolio', 'photo', 'other',
]);
/** Bounded recovery for a required portrait when the original CV may contain one. */
export const CV_PORTRAIT_RECOVERY_VERSION = 1;
export const CV_PORTRAIT_RECOVERY_MAX_ATTEMPTS = 3;
export const CV_PORTRAIT_RECOVERY_BACKOFF_MS = Object.freeze([5 * 60 * 1000, 30 * 60 * 1000]);
/** Follow-ups of an application sent by e-mail: `{order}/automation/followup` (assistedApplicationFollowup.js). */
export const FOLLOWUP_DOC_ID = 'followup';

/** One-off price in EUR cents, shared by checkout validation and analytics. */
export const ASSISTED_APPLICATION_PRICE_EUR_CENTS = 399;
/** A request without `quotedPriceEurCents` comes from a page built before 2026-12-23, which shows 2,99 €. */
export const ASSISTED_APPLICATION_UNQUOTED_PRICE_EUR_CENTS = 299;
/**
 * The prices a browser may say it showed. 299 is transitional: 30 days after this goes live, once no request
 * without `quotedPriceEurCents` arrives any more, drop it here and answer 400 to a request without the field
 * (never charge it the current price: that page showed a lower one).
 */
export const ASSISTED_APPLICATION_QUOTED_PRICES_EUR_CENTS = Object.freeze([299, ASSISTED_APPLICATION_PRICE_EUR_CENTS]);
/** Price already quoted to checkouts created before the 2026-12-08 increase. */
export const ASSISTED_APPLICATION_LEGACY_PRICE_EUR_CENTS = 199;

/**
 * How an order's checkout was started: opened by the offer itself or chosen by the candidate. The browser says
 * it (`checkoutInitiation`); absent on older orders and on clients that do not send it, never guessed.
 */
export const ASSISTED_APPLICATION_CHECKOUT_INITIATIONS = Object.freeze({ AUTO: 'auto', EXPLICIT: 'explicit' });

/** How the fee is collected: at checkout (default, absent on today's orders) or when the application is sent. */
export const ASSISTED_APPLICATION_PAYMENT_OPTIONS = Object.freeze({ NOW: 'now', ON_SUBMISSION: 'on_submission' });

/**
 * Payment states of an order that can be worked on (upload, draft, review, runner, notifications...).
 * `paid`: charged at checkout. `authorized`: card registered, charged only once the application is sent
 * (`on_submission` orders). `charge_failed`: the charge after sending failed; it only counts as active for an
 * `on_submission` order whose application was already sent, so follow-up and tracking go on, but nothing new
 * is started. `pending`, `failed`, `refunded` and a missing status never are. Use this list for Firestore
 * `in` queries and re-apply isAssistedApplicationOrderActive() to the documents read.
 */
export const ASSISTED_APPLICATION_ACTIVE_PAYMENT_STATUSES = Object.freeze(['paid', 'authorized', 'charge_failed']);

/** Whether the application was already sent (the order moved to `submitted`, or carries its sending time). */
function assistedApplicationWasSubmitted(order) {
  return order?.submissionStatus === 'submitted' || order?.submittedAt != null;
}

/**
 * The single answer to «must this order still be handled?» (status, answers, notifications, withdrawal, the
 * checks after sending). Replaces `paymentStatus === 'paid'` wherever it decides
 * whether to work an order; the payment collection code (checkout, webhooks, recovery, refunds, revenue) keeps
 * reading `paymentStatus` itself. storage.rules and firestore.rules repeat the same rule.
 */
export function isAssistedApplicationOrderActive(order) {
  const status = order?.paymentStatus;
  if (status === 'paid') return true;
  if (order?.paymentOption !== ASSISTED_APPLICATION_PAYMENT_OPTIONS.ON_SUBMISSION) return false;
  if (status === 'authorized') return true;
  return status === 'charge_failed' && assistedApplicationWasSubmitted(order);
}

/**
 * «May new work start or resume on this order?» (automation, draft, runner, CV upload, reopening). Narrower than
 * isAssistedApplicationOrderActive(): an order whose charge failed after sending is still followed, but nothing
 * is started or resumed on it, so only `paid` and `authorized` (card registered, charge not cancelled) qualify.
 */
export function canStartAssistedApplicationWork(order) {
  if (!isAssistedApplicationOrderActive(order) || order.paymentStatus === 'charge_failed') return false;
  // «Paga dopo»: an authorized order whose charge was cancelled (withdrawn, refunded from the panel, closed,
  // archived) is `not_due` and its card is off: nothing may start or resume on it, or the application would go
  // out for free.
  return !(order.paymentStatus === 'authorized' && order.submissionCharge?.status === 'not_due');
}

/**
 * «Paga dopo» (pay when the application is sent). The fee is charged once, on the saved card, after the
 * application went out, at the amount the order's authorization recorded when the card was registered. Remote Config `ASSISTED_APPLICATION_PAY_ON_SUBMISSION` (`on`,
 * anything else is off) only gates NEW card registrations: orders already authorized are charged either way.
 */
export const ASSISTED_APPLICATION_PAY_ON_SUBMISSION_RC_KEY = 'ASSISTED_APPLICATION_PAY_ON_SUBMISSION';
export const ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS = 799;
/** A card registration without `quotedPriceEurCents` comes from a page built before 2026-12-23, which shows 5,99 €. */
export const ASSISTED_APPLICATION_UNQUOTED_ON_SUBMISSION_PRICE_EUR_CENTS = 599;
/** 599 is transitional, with the same end as 299 (ASSISTED_APPLICATION_QUOTED_PRICES_EUR_CENTS). */
export const ASSISTED_APPLICATION_QUOTED_ON_SUBMISSION_PRICES_EUR_CENTS = Object.freeze([599, ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS]);
/** Orders a candidate may hold authorized and not yet sent at the same time. */
export const ASSISTED_APPLICATION_ON_SUBMISSION_MAX_OPEN = 2;
/** Card token and SumUp customer of an authorized order: Admin SDK only (`allow read, write: if false`). */
export const ASSISTED_APPLICATION_PAYMENT_SECRETS_COLLECTION = 'assisted_application_payment_secrets';

/** Keep each pending order bound to the amount its checkout originally quoted. */
export function assistedApplicationExpectedAmountCents(order) {
  const expected = Number(order?.expectedAmountCents);
  return Number.isSafeInteger(expected) && expected > 0
    ? expected
    : ASSISTED_APPLICATION_LEGACY_PRICE_EUR_CENTS;
}

function quotedAmountCents(body, unquoted, offered) {
  const quoted = body?.quotedPriceEurCents;
  if (quoted === undefined) return unquoted;
  return offered.includes(quoted) ? quoted : null;
}

/** The price the browser says it showed before this request; `null` when it is not one we ever offered. */
export function assistedApplicationQuotedAmountCents(body) {
  return quotedAmountCents(body, ASSISTED_APPLICATION_UNQUOTED_PRICE_EUR_CENTS, ASSISTED_APPLICATION_QUOTED_PRICES_EUR_CENTS);
}

/** The same for the «paga dopo» price, declared when the card is registered. */
export function assistedApplicationQuotedOnSubmissionAmountCents(body) {
  return quotedAmountCents(body, ASSISTED_APPLICATION_UNQUOTED_ON_SUBMISSION_PRICE_EUR_CENTS,
    ASSISTED_APPLICATION_QUOTED_ON_SUBMISSION_PRICES_EUR_CENTS);
}

/** The amount to name for an order: what was collected, else what its checkout quoted (never today's price). */
export function assistedApplicationOrderAmountCents(order) {
  return order?.amountTotal != null && Number.isFinite(Number(order.amountTotal))
    ? Number(order.amountTotal)
    : assistedApplicationExpectedAmountCents(order);
}

// `awaiting_upload` is a paid order whose materials have not arrived yet: it
// must stay visible, because the email-first concierge (see
// assistedApplicationNotifications.js) lets the customer send the CV by
// replying to Valerie instead of using the upload page.
export const ASSISTED_APPLICATION_ADMIN_STATUSES = Object.freeze([
  'awaiting_upload',
  'ready_for_manual_submission',
  'in_progress',
  'submitted',
  'blocked',
  'refunded',
]);

export const ASSISTED_APPLICATION_ADMIN_STATUS_SET = new Set(
  ASSISTED_APPLICATION_ADMIN_STATUSES,
);

export const ASSISTED_APPLICATION_EVENT_TYPES = Object.freeze([
  'manual_submission_queued',
  'materials_received_by_email',
  'manual_submission_completed',
  'manual_submission_blocked',
  'refund_issued',
  // «Paga dopo» (assistedApplicationSubmissionCharge.js): card registered, the charge after sending, and why not.
  'payment_authorized',
  'charge_succeeded',
  'charge_attempt_failed',
  'charge_failed',
  'charge_held',
  'charge_not_due',
  'duplicate_payment_detected',
  'unpaid_withdrawal_due',
  'payment_after_unpaid_withdrawal',
  'payment_after_withdrawal_intent',
  'held_withdrawal_payment_applied',
  'unpaid_withdrawal_deactivation_failed',
  'payment_before_withdrawal_confirmed',
  // The owner's two decisions on a held charge and her refund of a double payment (the panel).
  'charge_released',
  'duplicate_payment_refunded',
  // Automated flow (assistedApplicationAutomation.js): one entry per transition,
  // plus the owner's edits of the AI draft and a CV she uploads for the customer.
  'automation_transition',
  'automation_dispatch_recovery_scheduled',
  'automation_draft_edited',
  'automation_candidate_edited',
  'automation_reopened_after_withdrawal',
  // The candidate's line-by-line choices on the tailored CV (review page).
  'automation_candidate_cv_reviewed',
  'cv_uploaded_by_owner',
  // Facts the candidate stated in their reply to valerie@, applied to the order (assistedApplicationCandidateReply.js).
  'candidate_reply_applied',
  // A portal's reminder of an application started there and not sent (assistedApplicationInbound.js): kept
  // from the candidate, recorded with its time and the portal host only.
  'portal_application_reminder',
]);

// The mandate texts candidates agreed to, oldest first; the last is the one
// shown now. v2 (2026-09-30) names the employer's terms accepted on the
// candidate's behalf. v3 (2026-11-11) adds the candidate's express request
// that the service start at once, and their acknowledgement that once the
// process started nothing is refunded (Terms 6.5). firestore.rules and
// storage.rules accept exactly these.
export const ASSISTED_APPLICATION_CONSENT_VERSIONS = Object.freeze(['assisted-application-v1', 'assisted-application-v2', 'assisted-application-v3']);

/** The first mandate under which the Terms 6.5 of 2026-11-11 hold: no refund once the process started. */
export const NO_REFUND_AFTER_START_CONSENT_VERSION = 'assisted-application-v3';

/** The candidate already gave the mandate, in a version still honoured: never asked (nor rewritten) again. */
export function hasAssistedApplicationConsent(order) {
  return ASSISTED_APPLICATION_CONSENT_VERSIONS.includes(String(order?.consentVersion || '')) && order?.consentedAt != null;
}

/**
 * Owner decision 2026-11-11 («il rimborso non è mai consentito una volta che il processo è stato avviato»),
 * Terms 6.5: once the process started, the order is never refunded by itself, whatever closes it (the ad closed
 * or withdrawn by the employer, the candidate's own withdrawal, no answer from the employer). The process starts
 * when the automated flow is created (assistedApplicationAutomation.js startAutomation: `flow.startedAt`, the
 * first draft's dispatch, `order.automationState`), after the payment and the verified CV.
 *
 * It holds for the orders whose candidate gave the mandate that says so (v3 or later: the express request to
 * start at once and the acknowledgement), and for every application of the automated search (a concierge
 * child: its payment is the parent service's, never refunded per application, assistedApplicationAdminCore.js
 * `parent_service_refund_required`). An order with an older mandate, or none (a CV sent by e-mail), keeps the
 * refund its Terms promised: the candidate never accepted the new rule. The owner's manual refund is unchanged.
 */
export function refundEndsAtStart(order) {
  if (order?.billingMode === 'application_concierge') return true;
  const version = ASSISTED_APPLICATION_CONSENT_VERSIONS.indexOf(String(order?.consentVersion || ''));
  return version >= ASSISTED_APPLICATION_CONSENT_VERSIONS.indexOf(NO_REFUND_AFTER_START_CONSENT_VERSION)
    && order?.consentedAt != null;
}

/** Whether the consent recorded for this application says no refund once preparation starts. */
export function hasNoRefundAfterStartConsent(order) {
  if (order?.billingMode === 'application_concierge') {
    const conciergeVersion = APPLICATION_CONCIERGE_CONSENT_VERSIONS.indexOf(
      String(order?.parentServiceConsentVersion || ''),
    );
    const noRefundVersion = APPLICATION_CONCIERGE_CONSENT_VERSIONS.indexOf('application-concierge-v3');
    return noRefundVersion >= 0 && conciergeVersion >= noRefundVersion && order?.consentedAt != null;
  }
  const assistedVersion = ASSISTED_APPLICATION_CONSENT_VERSIONS.indexOf(String(order?.consentVersion || ''));
  const noRefundVersion = ASSISTED_APPLICATION_CONSENT_VERSIONS.indexOf(NO_REFUND_AFTER_START_CONSENT_VERSION);
  return noRefundVersion >= 0 && assistedVersion >= noRefundVersion && order?.consentedAt != null;
}

export const PAY_LATER_DUNNING_DEADLINE_MS = 14 * 24 * 60 * 60 * 1000;

export const DAILY_DUNNING_SCHEDULE = 'daily3';
export const DAILY_DUNNING_DAY_MS = 24 * 60 * 60 * 1000;
export const DAILY_DUNNING_OFFSETS_MS = Object.freeze([0, DAILY_DUNNING_DAY_MS, 2 * DAILY_DUNNING_DAY_MS]);
export const DAILY_DUNNING_NOTICE_KEYS = Object.freeze([
  'customer_charge_declined_1', 'customer_charge_declined_2', 'customer_charge_final_notice',
]);

export function startDailyDunning(startedAt) {
  return { schedule: DAILY_DUNNING_SCHEDULE, startedAt, deadlineAt: startedAt + 3 * DAILY_DUNNING_DAY_MS };
}

export function unpaidWithdrawalBlocksPayment(order) {
  return ['claimed', 'sending', 'sent', 'unknown'].includes(order?.unpaidWithdrawal?.status);
}

export function hasUnpaidSubmissionDecline(order) {
  if (order?.paymentOption !== 'on_submission'
    || ['withdrawn', 'refunded', 'closed'].includes(order.submissionStatus)
    || order.candidateStaleArchivedAt || order.submissionCharge?.dunning?.closedAt
    || order.submissionCharge?.status === 'not_due') return false;
  const charge = order.submissionCharge;
  return order.paymentStatus === 'charge_failed' || (order.paymentStatus === 'authorized'
    && (Boolean(charge?.dunning) || (charge?.status === 'retry_wait'
      && /^provider_(failed|expired|cancelled)$/.test(charge.lastError))));
}
