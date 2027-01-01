/**
 * Side effects of the automated assisted-application flow.
 *
 * `runAutomationEffect` is the `runEffect` callback that
 * assistedApplicationAutomation.js calls after each committed transition:
 *   - email          one keyed message (sent at most once per key and round);
 *   - dispatch       the GitHub Actions agent (draft or submit), or, for an
 *                    order whose portal refuses GitHub's network, a request
 *                    queued for the Swiss runner (assistedApplicationSwissRunner.js);
 *   - mark_submitted the order moves to `submitted` (the existing concierge
 *                    trigger then sends the customer's "inviata" e-mail);
 *   - refund         the ad closed before sending (the one refund the welcome
 *                    e-mail promised when automation was on), only for an
 *                    order under the Terms before 2026-11-11: once the
 *                    process started nothing is refunded by itself under the
 *                    Terms of 2026-11-11 (refundEndsAtStart).
 */

import { FieldValue } from 'firebase-admin/firestore';
import {
  assistedApplicationOrderAmountCents,
  hasNoRefundAfterStartConsent,
  refundEndsAtStart,
} from './assistedApplicationConstants.js';
import { buildAssistedApplicationEvent } from './assistedApplicationAudit.js';
import { dispatchAgentWorkflow, draftRefFor, orderRefFor } from './assistedApplicationAutomation.js';
import { gateSubmitDispatch } from './assistedApplicationSendLimits.js';
import { SWISS_EGRESS, enqueueLocalDispatch, requiresSwissEgress, swissRunnerOnline } from './assistedApplicationSwissRunner.js';
import { buildCandidateAutomationEmail, buildOwnerAutomationEmail } from './assistedApplicationAutomationEmails.js';
import {
  buildReviewPageUrl,
  customerEmailFor,
  isPayLater,
  resolveOrderLocale,
  sendOrderNotification,
} from './assistedApplicationNotifications.js';
import { getReviewTokenSecret, mintReviewToken } from './assistedApplicationReviewToken.js';
import { currentDocumentHolds, openRequiredDocuments } from './assistedApplicationExtraDocuments.js';
import { fitNoticeOf, fitNoticeWording } from './assistedApplicationFitNotice.js';
import { candidateWithEdits, questionsForCandidate, requiredPortalConsentAffirmed } from './assistedApplicationCandidateEdits.js';
import { withOperationalQuestionAnswers } from './assistedApplicationOperationalAnswers.js';
import { isPortalNeedsCandidateHold } from './lib/portalStopCodes.js';

import {
  CANDIDATE_REQUIREMENTS_EXPIRED_EMAIL_KIND,
  CANDIDATE_REQUIREMENTS_EXPIRED_REFUNDED_EMAIL_KIND,
} from './assistedApplicationCandidateWaitExpiry.js';

const SUBMITTABLE_STATUSES = new Set(['awaiting_upload', 'ready_for_manual_submission', 'in_progress']);
const VERDICT_LABELS = { strong: 'forte', good: 'buono', weak: 'debole', poor: 'scarso' };
// The wait for the candidate ran out (owner decision 2026-11-27): the order is closed, nothing left to open.
const WAIT_EXPIRED_EMAILS = new Set([CANDIDATE_REQUIREMENTS_EXPIRED_EMAIL_KIND, CANDIDATE_REQUIREMENTS_EXPIRED_REFUNDED_EMAIL_KIND]);
const CANDIDATE_REQUIREMENT_EMAILS = new Set(['candidate_action_needed', 'candidate_questions_reminder', 'owner_candidate_silent']);

function formatPrice(order, locale) {
  const cents = assistedApplicationOrderAmountCents(order);
  try {
    return new Intl.NumberFormat({ it: 'it-IT', de: 'de-DE', fr: 'fr-FR', en: 'en-IE' }[locale] || 'it-IT', {
      style: 'currency',
      currency: String(order?.currency || 'eur').toUpperCase(),
    }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2).replace('.', ',')} €`;
  }
}

async function reviewUrlFor(order, orderId, round, locale, deps) {
  const secret = await (deps.getSecret || getReviewTokenSecret)();
  return buildReviewPageUrl(order, mintReviewToken({ secret, orderId, round }), locale);
}

/** Notification key: one message per kind, round and cause; portal retries also key by dispatch. */
export function automationEmailKey(effect, flow) {
  const round = Number(flow?.round) || 1;
  if (effect.kind === 'owner_review') return `auto_owner_review_r${round}${effect.held ? '_held' : ''}`;
  if (effect.kind === 'owner_takeover') {
    // A known code names the message; a raw runner error only its step.
    const reason = String(effect.reason || 'x');
    const retryablePortalStop = isPortalNeedsCandidateHold(reason);
    const code = retryablePortalStop
      ? 'portal_needs_candidate'
      : (/^[a-z_]{1,40}$/.test(reason) ? reason : `${effect.stage || 'run'}_error`);
    // This portal stop may recur after an automatic or owner-requested retry.
    // Key that notice to the dispatch so later stops are not hidden by deduplication.
    const dispatchAt = retryablePortalStop ? Number(flow?.dispatch?.requestedAt) || 0 : 0;
    return `auto_owner_takeover_${code}_r${round}${retryablePortalStop ? `_d${dispatchAt}` : ''}`;
  }
  if (effect.kind === 'candidate_action_needed') return `auto_candidate_action_${(flow?.history || []).length}`;
  // One per wait for the candidate's answers (a wait may come back in the same round, at the portal).
  if (effect.kind === 'candidate_questions_reminder') return `auto_candidate_questions_reminder_${effect.since}_n${effect.nudge}`;
  // One per rejected version: the round it is about, not the next one the flow has already moved to.
  if (effect.kind === 'owner_candidate_feedback') return `auto_owner_candidate_feedback_r${Number(effect.feedbackRound) || round}`;
  if (effect.kind === 'owner_candidate_silent') return `auto_owner_candidate_silent_${effect.since}`;
  // One per flow: the ad closed while the candidate was awaited.
  if (effect.kind === 'owner_posting_expired') return `auto_owner_posting_expired_${effect.since}`;
  // One per order: the ad closed and was refunded, or the employer withdrew it (assistedApplicationEmployerWithdrawal.js).
  if (effect.kind === 'candidate_handoff' || effect.kind === 'candidate_handoff_reminder' || effect.kind === 'candidate_posting_closed'
    || effect.kind === 'candidate_posting_withdrawn' || WAIT_EXPIRED_EMAILS.has(effect.kind)) {
    return `auto_${effect.kind}`;
  }
  // `mail`: the review can start because of a file the candidate e-mailed, also in a round announced before.
  return `auto_${effect.kind}_r${round}${effect.held ? '_held' : ''}${effect.mail ? `_mail${effect.mail}` : ''}`;
}

/** What the candidate wrote when they sent back the version of `round`. */
function candidateFeedbackOf(flow, round) {
  const items = (Array.isArray(flow?.feedback) ? flow.feedback : []).filter((item) => Number(item?.round) === Number(round));
  return String(items.at(-1)?.text || '');
}

async function sendAutomationEmail({ db, orderId, effect, flow, nowMs, deps }) {
  const draftSnapshot = await draftRefFor(db, orderId).get();
  const draft = draftSnapshot.exists ? draftSnapshot.data() || {} : {};
  const orderSnapshot = await orderRefFor(db, orderId).get();
  const order = orderSnapshot.data() || {};
  const { profile, answers, platformFacts, candidateAnswerDefaultSuppressionIds,
    candidateAnswerSuppressedQuestionContracts } = candidateWithEdits({ order, draft, flow });
  const candidateQuestions = questionsForCandidate(draft.questions, profile, answers, flow?.questionAnswers, draft);
  const formAnswers = withOperationalQuestionAnswers(candidateQuestions, answers, {
    locale: platformFacts?.locale, facts: platformFacts, suppressDefaultQuestionIds: candidateAnswerDefaultSuppressionIds,
    candidateAnswerSuppressedQuestionContracts,
  }).answers;
  const key = automationEmailKey(effect, flow);
  const isOwner = effect.kind.startsWith('owner_');
  // Open questions and the required documents still missing (school reports, test results…).
  const openQuestionIds = candidateQuestions.filter((question) => question.required
    && (!String(formAnswers?.[question.id] ?? '').trim()
      || !requiredPortalConsentAffirmed(question, formAnswers?.[question.id]))).map((question) => String(question.id));
  const openDocumentIds = openRequiredDocuments(draft, flow.documents || {}, flow).map((id) => String(id));
  const openQuestions = openQuestionIds.length + openDocumentIds.length;
  const visibleHolds = new Set([
    ...openQuestionIds.map((id) => `question:${id}`),
    ...openDocumentIds.map((id) => `document:${id}`),
  ]);
  const waitingForCandidateRequirements = CANDIDATE_REQUIREMENT_EMAILS.has(effect.kind)
    || (effect.kind === 'candidate_review' && effect.held === true);
  const heldRequirements = currentDocumentHolds(flow?.heldBy, draft, flow)
    .filter((held) => /^(question|document):/.test(held));
  // A notification is actionable only when the current draft can render the
  // exact hold that caused it. This is the last line of defence for legacy or
  // truncated flows: no blank candidate link, no reminder for a stale hold.
  if (waitingForCandidateRequirements && (openQuestions === 0
    || heldRequirements.length === 0
    || heldRequirements.some((held) => !visibleHolds.has(held)))) {
    return { ok: true, skipped: 'no_candidate_requirements' };
  }
  // Build inside sendOrderNotification's claim (it hands us the fresh order).
  let reviewUrl = '';
  if (!isOwner && effect.kind !== 'candidate_posting_closed' && effect.kind !== 'candidate_posting_withdrawn'
    && !WAIT_EXPIRED_EMAILS.has(effect.kind)) {
    reviewUrl = await reviewUrlFor(order, orderId, flow.round || 1, resolveOrderLocale(order), deps);
  }
  // The profile is not a full match: said in the review e-mail too, worded as the page words it
  // (no list without gaps, no answers without questions).
  const fit = effect.kind === 'candidate_review' ? fitNoticeWording(fitNoticeOf(draft), { questions: candidateQuestions.length > 0 }) : null;
  const build = (order, { autologin = null } = {}) => {
    const locale = resolveOrderLocale(order);
    const common = {
      job: draft.job?.title || order.jobTitle,
      company: order.companyName,
      orderId: String(orderId),
    };
    if (isOwner) {
      return buildOwnerAutomationEmail(effect.kind, {
        ...common,
        deadlineAt: flow.deadlineAt,
        flags: effect.flags || [],
        reason: effect.reason,
        stage: effect.stage,
        attempts: effect.attempts,
        portalAutoRetryAt: flow.portalAutoRetryAt,
        portalAutoRetryCount: flow.portalAutoRetryCount,
        verdict: VERDICT_LABELS[draft.verdict] || draft.verdict,
        summary: draft.summaryIt,
        channel: draft.channel?.label,
        candidateEmail: customerEmailFor(order),
        days: effect.days,
        nudges: effect.nudges,
        count: effect.count,
        // The candidate's own words, read here so that no effect or log carries them.
        ...(effect.kind === 'owner_candidate_feedback' ? {
          feedback: candidateFeedbackOf(flow, effect.feedbackRound), feedbackRound: effect.feedbackRound,
          regenerating: flow.state === 'regenerating',
        } : {}),
        // The owner copy follows the accepted terms; concierge child refunds still go through the parent service.
        noRefundAfterStartConsent: hasNoRefundAfterStartConsent(order),
        conciergeChild: order?.billingMode === 'application_concierge',
      });
    }
    return buildCandidateAutomationEmail(effect.kind, {
      ...common,
      locale,
      name: order.applicantName,
      jobUrl: order.jobUrl,
      orderPageUrl: order.orderPageUrl,
      autologin,
      reviewUrl,
      deadlineAt: flow.deadlineAt,
      held: Boolean(effect.held),
      fit: fit?.kind || null,
      fitVia: fit?.via || null,
      openQuestions,
      postalSubmission: flow.postalSubmission?.enabled === true,
      reason: effect.reason || flow.heldBy?.[0],
      price: formatPrice(order, locale),
      // «Paga dopo»: nothing charged, so nothing «not refunded» or «refunded» in the words.
      payLater: isPayLater(order),
      // Which Terms 6.5 the candidate accepted: the withdrawn posting's e-mail cites that one.
      noRefundAfterStartConsent: hasNoRefundAfterStartConsent(order),
    });
  };
  return (deps.sendNotification || sendOrderNotification)({
    db,
    orderId,
    key,
    build,
    audience: isOwner ? 'owner' : 'customer',
    meta: { round: flow.round || 1 },
    nowMs,
  });
}

async function markSubmitted({ db, orderId, effect, flow }) {
  const orderRef = orderRefFor(db, orderId);
  const via = effect.by === 'candidate' ? 'il candidato dal portale (handoff)'
    : effect.by === 'owner' ? 'Valerie sul portale, dopo lo stop del robot'
      : `automazione (${flow.submittedVia || 'invio'})`;
  const notes = flow.submittedVia === 'whatsapp'
    ? 'Candidatura via WhatsApp: link e istruzioni inviati al candidato, che la completa dal proprio telefono.'
    : flow.submittedVia === 'postal'
      ? 'Candidatura cartacea: materiali e istruzioni resi disponibili nella pagina protetta; il candidato ha confermato la spedizione della busta.'
    : `Candidatura inviata da ${via}.`;
  let changed = false;
  await db.runTransaction(async (transaction) => {
    changed = false; // reset on every retry of the transaction
    const snapshot = await transaction.get(orderRef);
    const order = snapshot.data() || {};
    if (!SUBMITTABLE_STATUSES.has(order.submissionStatus)) return;
    const timestamp = FieldValue.serverTimestamp();
    transaction.set(orderRef, {
      submissionStatus: 'submitted',
      submittedAt: timestamp,
      statusChangedAt: timestamp,
      updatedAt: timestamp,
      submissionNotes: notes,
    }, { merge: true });
    transaction.set(orderRef.collection('events').doc(), buildAssistedApplicationEvent('manual_submission_completed', {
      actorEmail: 'automation',
      fromStatus: order.submissionStatus,
      toStatus: 'submitted',
      submissionNotes: notes,
      channel: flow.submittedVia || (effect.by === 'candidate' ? 'handoff' : effect.by === 'owner' ? 'owner' : 'automation'),
    }));
    changed = true;
  });
  return { ok: true, changed };
}

export const REFUND_MAX_ATTEMPTS = 5;
const REFUND_RETRY_MS = 15 * 60 * 1000;
// A refusal that no retry can change: Valerie is told at once.
const REFUND_PERMANENT_ERRORS = new Set(['payment_not_refundable', 'already_submitted', 'payment_reference_missing', 'order_not_found']);

/**
 * The automatic refund of a closed ad. The candidate's "we refunded you"
 * e-mail (effect.notify) leaves only after the refund went through; a failed
 * refund is retried by the sweep (order.automationRefundDueAt), and after the
 * last attempt, or at once for a permanent refusal, Valerie is alerted.
 */
async function refund({ db, orderId, effect, flow, nowMs, deps }) {
  const orderRef = orderRefFor(db, orderId);
  const order = (await orderRef.get()).data() || {};
  const previous = order.automationRefund || {};
  // Owner decision 2026-11-11 (Terms 6.5): an order whose process started under the Terms that say so is never
  // refunded by itself, whatever asked for it (the flow emits no such effect for it; a retry written before, or
  // any other caller, stops here). The owner's manual refund from the queue is another path, unchanged.
  if (refundEndsAtStart(order)) {
    if (order.automationRefundDueAt != null) await orderRef.set({ automationRefundDueAt: null }, { merge: true });
    return { ok: false, skipped: 'no_refund_after_start' };
  }
  const issue = deps.issueRefund || (await import('./assistedApplicationAdminCore.js')).issueAssistedApplicationRefund;
  try {
    const result = await issue(db, {
      orderId,
      submissionNotes: `Rimborso automatico: ${effect.reason || 'annuncio chiuso'} prima dell'invio.`,
      // Read only by a «paga dopo» order, whose closure e-mail says why (assistedApplicationNotifications.js).
      closureReason: effect.reason || 'posting_closed',
    }, 'automation');
    // «Paga dopo»: the card was never charged. Nothing is refunded and nothing is announced as refunded: the
    // order closes (the charge was cancelled by the refund call) and the order trigger sends the one «non ti è
    // stato addebitato nulla» e-mail, with the reason recorded on the order.
    if (result?.body?.nothingToRefund) {
      await orderRef.set({ automationRefund: { ...previous, status: 'not_charged', closedAt: nowMs }, automationRefundDueAt: null }, { merge: true });
      return { ok: true, skipped: 'nothing_to_refund' };
    }
    await orderRef.set({ automationRefund: { ...previous, status: 'refunded', refundedAt: nowMs }, automationRefundDueAt: null }, { merge: true });
    const notified = effect.notify
      ? await sendAutomationEmail({ db, orderId, effect: { type: 'email', kind: effect.notify }, flow, nowMs, deps })
      : null;
    return { ok: true, refund: result?.body || result || null, notified };
  } catch (error) {
    const code = error?.code || (error instanceof Error ? error.message : String(error));
    const attempts = Number(previous.attempts || 0) + 1;
    const final = attempts >= REFUND_MAX_ATTEMPTS || REFUND_PERMANENT_ERRORS.has(code);
    const dueAt = final ? null : nowMs + REFUND_RETRY_MS * attempts;
    await orderRef.set({
      automationRefund: { reason: effect.reason || 'posting_closed', notify: effect.notify || null, attempts, lastError: String(code).slice(0, 120), status: final ? 'failed' : 'retrying', dueAt },
      automationRefundDueAt: dueAt,
    }, { merge: true });
    if (final) {
      await sendAutomationEmail({ db, orderId, effect: { type: 'email', kind: 'owner_takeover', reason: 'refund_failed' }, flow, nowMs, deps });
    }
    return { ok: false, error: String(code).slice(0, 120), attempts, retryAt: dueAt };
  }
}

/**
 * @param {{db, orderId:string, effect:object, flow:object, nowMs:number}} context
 * @param {object} [deps] test seams: dispatch, sendNotification, getSecret, issueRefund
 */
export async function runAutomationEffect(context, deps = {}) {
  const { db, orderId, effect, flow } = context;
  switch (effect.type) {
    case 'dispatch':
      // A send over a daily limit does not leave: the flow waits (assistedApplicationSendLimits.js), no attempt used.
      if (effect.mode === 'submit') {
        const gate = await (deps.sendLimitGate || gateSubmitDispatch)({ db, orderId, flow, nowMs: context.nowMs || Date.now() });
        if (gate.wait) return { ok: true, deferred: 'send_limit', ...(gate.cause ? { cause: gate.cause, until: gate.until } : {}) };
      }
      // A Swiss-egress order never goes back to GitHub's network: the portal refuses it there.
      if (requiresSwissEgress(flow)) {
        return (deps.enqueueLocal || enqueueLocalDispatch)({
          db, orderId, flow, mode: effect.mode, reason: effect.reason || null, nowMs: context.nowMs || Date.now(),
        });
      }
      // A retry that PREFERS Switzerland (the portal rate limited GitHub's exit): queued for the Swiss runner while
      // one is alive and fresh, otherwise (or when its heartbeat cannot be read) on GitHub as before.
      if (effect.preferEgress === SWISS_EGRESS && effect.forceGithub !== true) {
        let online = false;
        try {
          online = (await (deps.swissOnline || swissRunnerOnline)({ db, nowMs: context.nowMs || Date.now() }))?.online === true;
        } catch {
          online = false;
        }
        if (online) {
          return (deps.enqueueLocal || enqueueLocalDispatch)({
            db, orderId, flow, mode: effect.mode, reason: effect.reason || null, preferred: true, nowMs: context.nowMs || Date.now(),
          });
        }
      }
      return (deps.dispatch || dispatchAgentWorkflow)({ orderId, mode: effect.mode, round: flow.round || 1 });
    case 'email':
      return sendAutomationEmail({ ...context, deps });
    case 'mark_submitted':
      return markSubmitted({ db, orderId, effect, flow });
    case 'refund':
      return refund({ db, orderId, effect, flow, nowMs: context.nowMs || Date.now(), deps });
    default:
      throw new Error(`unknown_effect:${effect.type}`);
  }
}
