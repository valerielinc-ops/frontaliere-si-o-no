/**
 * Approval flow of the automated assisted application (owner decision
 * 2026-09-30):
 *
 *   draft ready ──► candidate_review ──(candidate approves, or 12 h pass)──► submitting ──► submitted
 *                   (an owner flag keeps it in owner_review until Valerie acts)
 *   paper route: candidate_review ──(candidate approves, or 12 h pass)──► candidate_handoff
 *               ──(candidate confirms mailing)──► submitted
 *   candidate_review ──(candidate rejects with feedback)──► regenerating ──► candidate_review …
 *     (a regenerated draft with an owner flag enters owner_review instead)
 *   after the 3rd rejection ──► owner_takeover (Valerie gets every feedback);
 *     the three are the drafts the candidate was shown (roundsShown), never
 *     one Valerie had written again before it reached them
 *   a submit of unknown outcome (submitting, or held for Valerie) ──(the
 *     employer's acknowledgement or reply on the alias)──► submitted
 *
 * Red flags stop the clocks, they never skip a step:
 *   - owner flags (invented facts in the texts, no posting text, unknown
 *     channel, a suspicious posting, or a paper-only application without a postal package)
 *     hold `owner_review` until Valerie acts;
 *     a profile that is not a full match is no flag: the candidate is told
 *     (assistedApplicationFitNotice.js);
 *   - candidate flags (a required answer only the candidate can give: work
 *     permit, salary expectation, availability, a portal screening question)
 *     hold `candidate_review` until the candidate answers, or until the platform answers them (a rule,
 *     the CV, the decision engine): the tick drops each hold the platform now answers (owner directive
 *     2026-11-10; scripts/assisted-application/reconcile-review-questions.mjs re-evaluates older orders).
 *
 * This module is pure: `transition(flow, event, context)` returns the next
 * flow and the side effects (e-mails, workflow dispatches) the caller runs.
 * Keeping it free of I/O is what makes every edge of the diagram testable.
 */

import { operationalDefaultAnswer, withOperationalQuestionAnswers } from './assistedApplicationOperationalAnswers.js';
import { portalCodeVersion } from './assistedApplicationPortalRecoveryPolicy.js';
import { isCaptchaQuestion } from './lib/captchaQuestion.js';
import { currentDocumentHolds, holdsTouchedByGrouping, openRequiredDocuments, requiredDocumentById, requiredDocumentsFor } from './assistedApplicationExtraDocuments.js';
import { sendOutcomeUnconfirmed } from './lib/applicationExistsReconciliation.js';
import { autoRetryDelaysForFlow, isAutoRetryablePortalHold, isCaptchaHandoffReason, isCaptchaPortalHold, isInfrastructureRetryHold, isRateLimitRetryHold, rateLimitRetryCountValue, RATE_LIMIT_RETRY_AFTER_CAP_MS, portalAutoRetryCountValue, portalExhaustedRecoveryPending, portalFinalReviewAmbiguousRecoveryPending, portalRetryDueAt, PORTAL_AUTO_RETRY_DELAYS_MS as PORTAL_RETRY_DELAYS, PORTAL_FINAL_REVIEW_AMBIGUOUS_RECOVERY_VERSION, SWISS_EGRESS_NETWORK_RECOVERY_VERSION, TRANSPORT_AUTO_RETRY_DELAYS_MS } from './assistedApplicationPortalRetryPolicy.js';
import { DRAFT_AUTO_RETRY_MAX_ATTEMPTS, draftAutoRetryAttemptsRemaining, draftAutoRetryCountValue, draftRetryDelayMs, draftRetryDueAt, draftRetryMaxAttempts, isCodexUsageLimitError } from './assistedApplicationDraftRetryPolicy.js';
import { codexBrokerInfrastructureFailure } from './assistedApplicationTransportRetryPolicy.js';
import { dispatchRecoveryCountValue, dispatchRecoveryDueAt } from './assistedApplicationDispatchRetryPolicy.js';
import { EMPLOYER_WITHDRAWAL_EMAIL_KIND, EMPLOYER_WITHDRAWAL_REASON, nativeClosureOf, recordedNativeClosure } from './assistedApplicationEmployerWithdrawal.js';
import { refundEndsAtStart } from './assistedApplicationConstants.js';
import {
  CANDIDATE_REQUIREMENTS_EXPIRED_EMAIL_KIND,
  CANDIDATE_REQUIREMENTS_EXPIRED_REASON,
  CANDIDATE_REQUIREMENTS_EXPIRED_REFUNDED_EMAIL_KIND,
  CANDIDATE_WAIT_EXPIRY_AFTER_MS,
  nextWeeklyReminderAt,
} from './assistedApplicationCandidateWaitExpiry.js';
import { isMatcherExperienceQuestion } from './assistedApplicationCvAnswers.js';
import {
  REGION_UNSUPPORTED_HOLD,
  REGION_UNSUPPORTED_REASON,
  SWISS_EGRESS,
  SWISS_RUNNER_OFFLINE_REASON,
  SWISS_RUNNER_OFFLINE_REASONS,
  sanitizeRunnerDoctor,
  requiresSwissEgress,
  swissEgressMark,
} from './assistedApplicationSwissRunner.js';
import { chromeErrorPageFailure, navigationInfrastructureFailure } from './assistedApplicationTransportRetryPolicy.js';
export { PORTAL_AUTO_RETRY_DELAYS_MS } from './assistedApplicationPortalRetryPolicy.js';
import {
  candidateAnswerProjectionDiagnostics,
  candidateAnswersForQuestions,
  validatedCandidateAnswerForQuestion,
  candidateAnswerHistoryState,
  candidateQuestionAnswerKey,
  candidateWithEdits,
  ORDER_QUESTION_ANSWER_EVIDENCE_VERSION,
  requiredPortalConsentAffirmed,
  questionsForCandidate,
} from './assistedApplicationCandidateEdits.js';

export const OWNER_REVIEW_MS = 60 * 60 * 1000;
export const CANDIDATE_REVIEW_MS = 12 * 60 * 60 * 1000;
export const CANDIDATE_REMINDER_BEFORE_MS = 3 * 60 * 60 * 1000;
export const HANDOFF_REMINDER_MS = 24 * 60 * 60 * 1000;
// Waiting for answers only the candidate can give has no clock (nothing leaves
// without them): the candidate is reminded 24 h and 72 h after the wait began,
// and after 5 days Valerie hears that the order is stuck (owner question
// 2026-10-01: «cosa succede se l'utente non risponde alle domande?»).
export const HELD_REMINDERS_AFTER_MS = Object.freeze([24 * 60 * 60 * 1000, 72 * 60 * 60 * 1000]);
export const HELD_OWNER_NOTICE_AFTER_MS = 5 * 24 * 60 * 60 * 1000;
// Owner decision 2026-11-27: the wait ends at 30 days (assistedApplicationCandidateWaitExpiry.js); weekly reminders until then.
export const CANDIDATE_STALE_ARCHIVE_AFTER_MS = CANDIDATE_WAIT_EXPIRY_AFTER_MS;
// Expedited dispatch for unpredicted ATS screening questions: 4 hours operator escalation
// instead of 5 days of silent wait, preventing job posting expiration in Switzerland.
export const URGENT_FIELD_DISPATCH_TIMEOUT_MS = 4 * 60 * 60 * 1000;

/**
 * Holds unexpected ATS fields for bounded operator review before owner escalation.
 * The four-hour deadline uses epoch milliseconds so the normal automation sweep can deliver it.
 * @param {object} flow
 * @param {object} event
 * @param {number} [nowMs]
 * @returns {object}
 */
export function handleUnresolvedAtsQuestions(flow, event, nowMs = Date.now()) {
  return {
    ...flow,
    state: 'operator_expedited_review',
    heldReason: 'unpredicted_ats_field',
    heldBy: ['unpredicted_ats_field'],
    pendingFields: Array.isArray(event?.missingFields) ? event.missingFields.slice(0, 20) : [],
    portalAutoRetryAt: null,
    deadlineAt: nowMs + URGENT_FIELD_DISPATCH_TIMEOUT_MS,
  };
}
// Retry clocks live in assistedApplicationPortalRetryPolicy.js. Unsupported
// portal pages have a bounded repair window; definite infrastructure outages
// stay in the normal queue with a capped delay until the posting closes.
export const MAX_REVIEW_ROUNDS = 3;
// Transient draft/broker run failures are dispatched up to this many times.
// Infrastructure send failures use their independent queue policy instead.
export const MAX_RUN_ATTEMPTS = 3;
const TRANSIENT_RUN_ERROR_RE = /runner_infrastructure_unavailable|portal_question_localization_unavailable|broker|timed[ _]?out|timeout|rate[ _]?limit|(?:^|[^0-9])(?:429|5\d\d)(?![0-9])|econnreset|econnrefused|etimedout|enetunreach|ehostunreach|eai_again|socket|(?:service|temporarily)[ _]?unavailable|overloaded/i;

/** Codex broker refusals, timeouts, rate limits, 5xx: worth another run. */
// runner_timeout is the watchdog's own verdict after its re-dispatches: not retried again.
// Codex quota/usage limits won't clear within minutes and use delayed draft/transport backoff instead.
// `requirement_context_changed[:<reason>]` (agent.mjs, lib/portal/merge-live-requirements.mjs): the bare
// code and the reasons below clear by themselves (a concurrent edit, a superseded run). Any other reason
// is deterministic (e.g. ambiguous_identity: the same run would fail again) and goes straight to the owner.
const CONTEXT_CHANGED_RE = /^requirement_context_changed(?::([a-z_]+))?$/;
const TRANSIENT_CONTEXT_REASONS = new Set(['execution_superseded', 'order_changed', 'flow_changed', 'draft_changed', 'prepared_photo_not_persisted']);
export function isTransientRunError(error) {
  const text = String(error || '');
  const context = CONTEXT_CHANGED_RE.exec(text);
  if (context) return !context[1] || TRANSIENT_CONTEXT_REASONS.has(context[1]);
  return text !== 'runner_timeout' && !isCodexUsageLimitError(text) && TRANSIENT_RUN_ERROR_RE.test(text);
}

/** Another run for a transient failure, or null once the attempts are used up. */
function transientRetry(flow, event, mode) {
  const attempts = Number(flow?.dispatch?.attempts) || 1;
  if (!isTransientRunError(event.error) || attempts >= MAX_RUN_ATTEMPTS) return null;
  return [{ type: 'dispatch', mode, reason: 'transient_retry', attempts: attempts + 1 }];
}

/** The owner's e-mail says which step stopped and after how many runs. */
function takeoverEmail(flow, event, stage) {
  return {
    type: 'email',
    kind: 'owner_takeover',
    reason: event.error || `${stage}_failed`,
    stage,
    attempts: Number(flow?.dispatch?.attempts) || 1,
  };
}

/*
 * `candidate_handoff` is career-ops' candidate-completed step. For a portal or
 * WhatsApp handoff, the candidate completes the last step in their browser or
 * phone. For a paper application, the signed page provides the prepared
 * materials and mailing instructions; the candidate mails the envelope and
 * confirms it there. CAPTCHA stops stay with Valerie, who can finish them
 * with the owner fill extension.
 */
export const FLOW_STATES = Object.freeze([
  'drafting',
  'owner_review',
  'candidate_review',
  'regenerating',
  'submitting',
  'operator_expedited_review',
  'needs_candidate_action',
  'candidate_handoff',
  'submitted',
  'owner_takeover',
  'failed',
  'withdrawn',
]);

export const TERMINAL_STATES = new Set(['submitted', 'owner_takeover', 'failed', 'withdrawn']);
// The states an order Valerie sent herself can leave: held by her or the robot, not waiting for the candidate.
export const OWNER_SUBMITTED_STATES = new Set(['submitting', 'owner_review', 'operator_expedited_review', 'owner_takeover', 'candidate_handoff', 'failed']);
// What Valerie can do on an order that stopped (each event still checks the state it accepts).
const OWNER_EXITS = new Set(['owner_resume', 'owner_regenerate', 'owner_retry_submit', 'owner_handoff', 'owner_submitted', 'portal_auto_retry', 'draft_auto_retry']);
// ...and what settles one without her: the employer's e-mail proving a held submit arrived.
// The recorded closure of an order held for a closed ad (posting_closure_recorded) settles it too.
const STOPPED_EXITS = new Set([...OWNER_EXITS, 'submit_acknowledged', 'repair_facts', 'posting_closure_recorded']);
// The submit_failed errors of a send that may have reached the employer (never retried).
// portal_antibot_ambiguous: the same unknown outcome, on a portal with an invisible reCAPTCHA.
const AMBIGUOUS_SUBMIT_HOLDS = new Set(['portal_ambiguous', 'portal_antibot_ambiguous', 'email_ambiguous', 'submission_receipt_invalid']);

/**
 * The warnings of a fact-check result as the owner confirms them: field, kind and token, sorted. The field
 * belongs to the warning: «SAP» confirmed in the letter is not «SAP» in the e-mail the owner never read.
 */
export function factCheckTokens(factCheck) {
  return [...new Set((factCheck?.unsupported || []).map((item) => `${item.field}:${item.kind}:${item.token}`))].sort();
}

/**
 * Whether the owner confirmed the fact gate's warnings of a result: with the
 * queue's own tick, or by name among the acknowledged flags, and only for the
 * warnings they saw. The tick stores them (factCheckAcknowledgedTokens); an
 * older tick, stored without them, covers the result the draft held when it
 * was given. The gate at submit runs with the code of the day and may find a
 * warning the owner never saw: that result is not confirmed. One reader for
 * the flow and for the runner's gate at submit
 * (scripts/assisted-application/lib/submit.mjs).
 * @param {object} draft the AI draft (ai_drafts/current)
 * @param {object} [factCheck] the result to confirm; the draft's own by default
 */
export function factCheckAcknowledged(draft, factCheck = draft?.factCheck) {
  if (!draft?.factCheckAcknowledgedAt && !draft?.acknowledgedFlags?.fact_check) return false;
  const confirmed = new Set(Array.isArray(draft.factCheckAcknowledgedTokens) ? draft.factCheckAcknowledgedTokens : factCheckTokens(draft.factCheck));
  return factCheckTokens(factCheck).every((token) => confirmed.has(token));
}

export function paperOnlyWithoutPostal(draft, flow) {
  return ['postal', 'in_person'].includes(draft?.submissionMethod?.method)
    && flow?.postalSubmission?.enabled !== true
    && !draft?.acknowledgedFlags?.paper_only;
}

/**
 * @param {object} draft the AI draft (ai_drafts/current)
 * @param {Record<string,string>} answers candidate answers by question id
 * @param {object|null} flow current automation flow
 * @param {object} order candidate identity and automation eligibility state
 */
export function evaluateRedFlags(draft, answers = {}, documents = {}, questionAnswers = {}, flow = null, order = {}) {
  const owner = [];
  // A flag the owner explicitly acknowledged in the queue no longer holds.
  const acknowledged = (flag) => Boolean(draft?.acknowledgedFlags?.[flag]);
  const unsupported = draft?.factCheck?.unsupported || [];
  if (unsupported.length > 0 && !factCheckAcknowledged(draft)) owner.push('fact_check');
  // A profile that is not a full match no longer stops here (owner decision
  // 2026-10-03, was `knock_out`): the draft goes on and the candidate reads,
  // above the questions, which requirements the CV does not show
  // (assistedApplicationFitNotice.js).
  if (draft?.job?.source === 'none' && !acknowledged('no_posting')) owner.push('no_posting');
  const unreadEmployerPosting = draft?.portalPreRead?.readerError === 'download'
    && draft?.channel?.type === 'employer_site' && flow?.postalSubmission?.enabled !== true;
  if ((!draft?.channel || draft.channel.type === 'unknown' || unreadEmployerPosting)
    && !acknowledged('channel_unknown')) owner.push('channel_unknown');
  // career-ops Block G "Suspicious": the owner looks at the posting first.
  if (draft?.legitimacy?.tier === 'suspicious' && !acknowledged('legitimacy')) owner.push('legitimacy');
  if (paperOnlyWithoutPostal(draft, flow)
    || (flow?.postalSubmission?.enabled !== true && requiredDocumentsFor(draft, flow).some((document) => document.delivery === 'offline'))) {
    owner.push('postal_submission_missing');
  }
  const candidateFlow = { ...(flow && typeof flow === 'object' ? flow : {}), answers, questionAnswers };
  const { profile, answers: candidateAnswers, platformFacts, candidateAnswerDefaultSuppressionIds,
    candidateAnswerSuppressedQuestionContracts } = candidateWithEdits({ order, draft, flow: candidateFlow });
  const questions = questionsForCandidate(draft?.questions, profile, candidateAnswers, questionAnswers, draft);
  const projected = withOperationalQuestionAnswers(questions, candidateAnswers, {
    locale: platformFacts?.locale, facts: platformFacts, suppressDefaultQuestionIds: candidateAnswerDefaultSuppressionIds,
    candidateAnswerSuppressedQuestionContracts,
  }).answers;
  const candidate = [...new Set(questions
    .filter((question) => question.required
      && (!String(projected?.[question.id] ?? '').trim() || !requiredPortalConsentAffirmed(question, projected?.[question.id])))
    .map((question) => question.id))];
  // A required document (school reports, a test result…) the candidate has not given yet.
  return { owner, candidate, documents: openRequiredDocuments(draft, documents, flow) };
}

/**
 * The rounds whose draft the candidate was shown, in order. Their MAX_REVIEW_ROUNDS count these and never the
 * round's number (owner decision 2026-10-08, on an order at «round 3 of 3» whose candidate had seen one
 * draft: the other two were regenerations Valerie asked for before any reached them). The number still grows
 * with every regeneration: it names the draft, so that a link of an older one can no longer approve.
 * A flow written before the record counts every round up to its own, as it did then.
 * @returns {number[]}
 */
export function roundsShown(flow) {
  if (Array.isArray(flow?.shownRounds)) {
    return [...new Set(flow.shownRounds.map(Number).filter((round) => Number.isInteger(round) && round > 0))].sort((left, right) => left - right);
  }
  return Array.from({ length: Number(flow?.round) || 1 }, (_, index) => index + 1);
}

/** Why the portal stopped ("whatsapp" from "portal:whatsapp"), or null. */
function portalStopOf(heldBy = []) {
  const hold = (Array.isArray(heldBy) ? heldBy : []).find((item) => String(item).startsWith('portal:'));
  return hold ? String(hold).slice('portal:'.length) : null;
}

/** What only the candidate can give, as holds: the open questions, then the missing documents. */
function candidateHolds(flags) {
  return [...flags.candidate.map((id) => `question:${id}`), ...(flags.documents || []).map((id) => `document:${id}`)];
}

/** A persisted candidate hold must still be backed by the current draft. */
function candidateHoldBelongsToDraft(hold, draft, flow) {
  const value = String(hold || '');
  const separator = value.indexOf(':');
  if (separator < 1) return false;
  const kind = value.slice(0, separator);
  const id = value.slice(separator + 1);
  if (!id) return false;
  if (kind === 'question') return (Array.isArray(draft?.questions) ? draft.questions : [])
    .some((question) => String(question?.id || '') === id);
  if (kind === 'document') return Boolean(requiredDocumentById(draft, flow, id));
  return false;
}

function candidateHoldsBelongToDraft(holds, draft, flow) {
  return (Array.isArray(holds) ? holds : [])
    .filter((hold) => /^(question|document):/.test(String(hold)))
    .every((hold) => candidateHoldBelongsToDraft(hold, draft, flow));
}

/** Do not ask the candidate about a runner requirement the review page cannot show. */
function candidateRequestMatchesDraft(flags, unresolvedQuestions, eventDocuments, draft, flow) {
  const visibleQuestions = new Set((flags.candidate || []).map(String));
  const visibleDocuments = new Set((flags.documents || []).map((id) => `document:${id}`));
  return unresolvedQuestions.every((id) => visibleQuestions.has(id))
    && currentDocumentHolds(eventDocuments.map((id) => `document:${id}`), draft, flow).every((hold) => visibleDocuments.has(hold));
}

function portalRecoveryMatchAnswerIds(flow) {
  if (!Array.isArray(flow?.portalRecoveryMatchAnswerIds)) return [];
  return [...new Set(flow.portalRecoveryMatchAnswerIds
    .filter(id => typeof id === 'string' && id.length > 0 && id.length <= 160))].slice(0, 80);
}

const SWISS_NETWORK_FAILURE_KINDS = new Set(['access_blocked', 'chrome_error', 'connection_failure', 'navigation_unavailable']);

function portalHost(value) {
  const raw = typeof value === 'string'
    ? value.trim()
    : value && typeof value === 'object' && typeof value.origin === 'string'
      ? `${value.origin}${typeof value.path === 'string' ? value.path : '/'}`
      : '';
  if (!raw) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    return /^[a-z\d.-]{1,253}$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

function verifiedPortalHost(draft) {
  const contract = draft?.portalContract;
  if (contract?.postingMatch !== 'match') return null;
  const observedFormHost = contract.form?.observed === true ? portalHost(contract.currentUrl) : null;
  return observedFormHost || portalHost(contract.applyUrl) || portalHost(contract.currentUrl);
}

function portalNetworkFailureKind(event) {
  const explicit = String(event?.portalNetworkFailure?.kind || '');
  if (SWISS_NETWORK_FAILURE_KINDS.has(explicit)) return explicit;
  const reason = String(event?.reason || '');
  const diagnostic = [reason, event?.error?.message, event?.error?.code, event?.error, event?.code]
    .filter(Boolean).map(String).join(' ');
  if (reason === 'access_blocked') return 'access_blocked';
  if (chromeErrorPageFailure(diagnostic)) return 'chrome_error';
  if (reason === 'navigation_unavailable') return 'navigation_unavailable';
  return navigationInfrastructureFailure(diagnostic) ? 'connection_failure' : null;
}

function swissEgressNetworkFailures(flow) {
  if (!Array.isArray(flow?.swissEgressNetworkFailures)) return [];
  const seen = new Set();
  const records = [];
  for (const record of flow.swissEgressNetworkFailures) {
    const host = portalHost(record?.host);
    const round = Number(record?.round);
    const requestedAt = Number(record?.requestedAt);
    const at = Number(record?.at);
    const kind = String(record?.kind || '');
    if (!record || typeof record !== 'object' || !host
      || !Number.isSafeInteger(round) || round <= 0
      || !Number.isSafeInteger(requestedAt) || requestedAt <= 0
      || !Number.isSafeInteger(at) || at <= 0
      || !SWISS_NETWORK_FAILURE_KINDS.has(kind)) continue;
    const dispatchKey = `${round}:${requestedAt}`;
    if (seen.has(dispatchKey)) continue;
    seen.add(dispatchKey);
    records.push({ host, round, requestedAt, kind, at });
  }
  return records.slice(-8);
}

function verifiedNetworkFailureObservation(flow, event, draft, nowMs) {
  const round = Number(flow?.round) || 1;
  const dispatch = flow?.dispatch;
  const eventRound = Number(event?.round);
  const dispatchRound = dispatch?.round == null ? round : Number(dispatch.round);
  if (flow?.state !== 'submitting' || !roundWasSent(flow, round) || dispatch?.mode !== 'submit'
    || !Number.isSafeInteger(eventRound) || eventRound !== round || dispatchRound !== round
    || Number(draft?.round) !== round || draft?.status !== 'ready') return null;
  const kind = portalNetworkFailureKind(event);
  const verifiedHost = verifiedPortalHost(draft);
  if (!kind || !verifiedHost) return null;
  const rawHost = event?.portalNetworkFailure?.host;
  const eventHost = rawHost == null || !String(rawHost).trim() ? verifiedHost : portalHost(rawHost);
  if (!eventHost || eventHost !== verifiedHost) return null;
  const requestedAt = Number(dispatch.requestedAt);
  if (!Number.isSafeInteger(requestedAt) || requestedAt <= 0) return null;
  return { host: verifiedHost, round, requestedAt, kind, at: nowMs };
}

function transportAutoRetryCountValue(flow) {
  const raw = flow?.transportAutoRetryCount;
  if (raw === undefined) return 0;
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return null;
  const attempts = Number(text);
  return Number.isSafeInteger(attempts) ? attempts : null;
}

function scheduleSwissNetworkRetry(next, flow, nowMs) {
  const infrastructureHold = isInfrastructureRetryHold(next);
  const delays = infrastructureHold ? TRANSPORT_AUTO_RETRY_DELAYS_MS : PORTAL_RETRY_DELAYS;
  const attempts = infrastructureHold ? transportAutoRetryCountValue(flow) : portalAutoRetryCountValue(flow);
  if (attempts === null) return;
  const retryLimit = delays.length;
  const oneShotRetryLimit = retryLimit + (infrastructureHold ? 0 : 1);
  if (attempts < retryLimit) {
    if (Number(next.portalAutoRetryAt) > 0) return;
    const delay = delays[attempts];
    if (delay) next.portalAutoRetryAt = nowMs + delay;
    return;
  }
  // Use the counter for the active retry lane. Older portal flows may include
  // the original submit in their count; transport counters count retries only.
  if (attempts > oneShotRetryLimit
    || flow?.portalRecoveryVersion === SWISS_EGRESS_NETWORK_RECOVERY_VERSION
    || flow?.portalExhaustedRecoveryVersion === SWISS_EGRESS_NETWORK_RECOVERY_VERSION) return;
  next.portalRecoveryVersion = SWISS_EGRESS_NETWORK_RECOVERY_VERSION;
  next.portalExhaustedRecoveryVersion = SWISS_EGRESS_NETWORK_RECOVERY_VERSION;
  next.portalAutoRetryAt = nowMs;
}

/** Current flow with every field present; transitions overwrite only what changes. */
function base(flow) {
  const networkFailures = swissEgressNetworkFailures(flow);
  return {
    state: flow?.state || 'drafting',
    round: Number(flow?.round) || 1,
    deadlineAt: Number(flow?.deadlineAt) || null,
    reminderAt: Number(flow?.reminderAt) || null,
    reminderSentAt: Number(flow?.reminderSentAt) || null,
    heldBy: Array.isArray(flow?.heldBy) ? flow.heldBy : [],
    heldSince: Number(flow?.heldSince) || null,
    heldNudges: Number(flow?.heldNudges) || 0,
    ...(flow?.ambiguousSubmit && typeof flow.ambiguousSubmit === 'object' && !Array.isArray(flow.ambiguousSubmit)
      ? { ambiguousSubmit: flow.ambiguousSubmit } : {}),
    candidateStaleArchivedAt: Number(flow?.candidateStaleArchivedAt) || null,
    ...(typeof flow?.heldReason === 'string' ? { heldReason: flow.heldReason } : {}),
    ...(Array.isArray(flow?.pendingFields) ? { pendingFields: flow.pendingFields.slice(0, 20) } : {}),
    feedback: Array.isArray(flow?.feedback) ? flow.feedback : [],
    history: Array.isArray(flow?.history) ? flow.history.slice(-40) : [],
    ...(flow?.answers && typeof flow.answers === 'object' && !Array.isArray(flow.answers)
      ? { answers: { ...flow.answers } }
      : {}),
    ...(Array.isArray(flow?.candidateAnswerHistory)
      ? { candidateAnswerHistory: candidateAnswerHistoryState(flow.candidateAnswerHistory) }
      : {}),
    shownRounds: roundsShown(flow),
    // The Swiss-egress mark is permanent (assistedApplicationSwissRunner.js): every later run of the order
    // leaves from the Swiss runner.
    ...(requiresSwissEgress(flow) ? { egress: { ...flow.egress } } : {}),
    ...(flow?.orderQuestionAnswersEvidenceVersion === ORDER_QUESTION_ANSWER_EVIDENCE_VERSION
      ? { orderQuestionAnswersEvidenceVersion: ORDER_QUESTION_ANSWER_EVIDENCE_VERSION }
      : {}),
    ...(flow?.orderQuestionAnswersEvidenceVersion === ORDER_QUESTION_ANSWER_EVIDENCE_VERSION
      && flow?.questionAnswerSnapshots && typeof flow.questionAnswerSnapshots === 'object' && !Array.isArray(flow.questionAnswerSnapshots)
      ? { questionAnswerSnapshots: { ...flow.questionAnswerSnapshots } }
      : {}),
    ...(flow?.orderQuestionAnswersEvidenceVersion === ORDER_QUESTION_ANSWER_EVIDENCE_VERSION
      && flow?.questionAnswerSnapshotIds && typeof flow.questionAnswerSnapshotIds === 'object' && !Array.isArray(flow.questionAnswerSnapshotIds)
      ? { questionAnswerSnapshotIds: { ...flow.questionAnswerSnapshotIds } }
      : {}),
    ...(flow?.orderQuestionAnswersEvidenceVersion === ORDER_QUESTION_ANSWER_EVIDENCE_VERSION
      && flow?.questionAnswerCompatibility && typeof flow.questionAnswerCompatibility === 'object' && !Array.isArray(flow.questionAnswerCompatibility)
      ? { questionAnswerCompatibility: { ...flow.questionAnswerCompatibility } }
      : {}),
    ...(flow?.orderQuestionAnswersEvidenceVersion === ORDER_QUESTION_ANSWER_EVIDENCE_VERSION
      && flow?.questionAnswerConfirmationHashes && typeof flow.questionAnswerConfirmationHashes === 'object' && !Array.isArray(flow.questionAnswerConfirmationHashes)
      ? { questionAnswerConfirmationHashes: { ...flow.questionAnswerConfirmationHashes } }
      : {}),
    ...(flow?.orderQuestionAnswersEvidenceVersion === ORDER_QUESTION_ANSWER_EVIDENCE_VERSION
      && flow?.questionAnswerSources && typeof flow.questionAnswerSources === 'object' && !Array.isArray(flow.questionAnswerSources)
      ? { questionAnswerSources: { ...flow.questionAnswerSources } }
      : {}),
    // Keep the semantic answer ledger across every transition.  Older flows
    // may not have the field yet; a plain object is the only shape accepted by
    // the candidate-answer projection and avoids leaking malformed data into
    // the next persisted state.
    questionAnswers: flow?.questionAnswers && typeof flow.questionAnswers === 'object' && !Array.isArray(flow.questionAnswers)
      ? { ...flow.questionAnswers }
      : {},
    ...(candidateRequestTelemetryState(flow?.candidateRequestTelemetry)
      ? { candidateRequestTelemetry: candidateRequestTelemetryState(flow.candidateRequestTelemetry) }
      : {}),
    answerSuggestionDismissals: flow?.answerSuggestionDismissals
      && Number.isInteger(Number(flow.answerSuggestionDismissals.round))
      && Number(flow.answerSuggestionDismissals.round) > 0
      && Array.isArray(flow.answerSuggestionDismissals.ids)
      ? {
        round: Number(flow.answerSuggestionDismissals.round),
        ids: [...new Set(flow.answerSuggestionDismissals.ids
          .filter(id => typeof id === 'string' && id.length > 0 && id.length <= 160))].slice(0, 80),
      }
      : null,
    // The last wait for the candidate that ended (round, since, until), and when the ad was found closed
    // during one: see the end of transition, and the tick.
    lastWait: Number(flow?.lastWait?.until) ? { round: Number(flow.lastWait.round) || 1, since: Number(flow.lastWait.since) || null, until: Number(flow.lastWait.until) } : null,
    postingExpiredAt: Number(flow?.postingExpiredAt) || null,
    // The posting's own word that it closed (assistedApplicationEmployerWithdrawal.js), when one was read.
    postingClosure: recordedNativeClosure(flow),
    portalAutoRetryAt: Number(flow?.portalAutoRetryAt) || null,
    // An explicitly malformed persisted count must not be normalized to zero:
    // that would silently mint a fresh automatic retry budget.
    portalAutoRetryCount: portalAutoRetryCountValue(flow) ?? -1,
    draftAutoRetryAt: Number(flow?.draftAutoRetryAt) || null,
    // An explicitly malformed persisted count must fail closed instead of
    // creating another automatic draft run.
    draftAutoRetryCount: draftAutoRetryCountValue(flow) ?? -1,
    ...(typeof flow?.draftFailureKind === 'string' && flow.draftFailureKind
      ? { draftFailureKind: flow.draftFailureKind } : {}),
    dispatchRecoveryAt: Number(flow?.dispatchRecoveryAt) || null,
    // An explicitly malformed count must fail closed instead of minting a
    // second retry after a pre-dispatch failure.
    dispatchRecoveryCount: dispatchRecoveryCountValue(flow) ?? -1,
    portalCodeVersion: portalCodeVersion(flow?.portalCodeVersion),
    portalRecoveryVersion: portalCodeVersion(flow?.portalRecoveryVersion),
    ...(flow?.portalFinalReviewAmbiguousRecoveryVersion === PORTAL_FINAL_REVIEW_AMBIGUOUS_RECOVERY_VERSION
      ? { portalFinalReviewAmbiguousRecoveryVersion: PORTAL_FINAL_REVIEW_AMBIGUOUS_RECOVERY_VERSION } : {}),
    ...(portalRecoveryMatchAnswerIds(flow).length && Number.isSafeInteger(Number(flow?.portalRecoveryMatchAnswerRound))
      && Number(flow.portalRecoveryMatchAnswerRound) > 0
      ? { portalRecoveryMatchAnswerIds: portalRecoveryMatchAnswerIds(flow),
        portalRecoveryMatchAnswerRound: Number(flow.portalRecoveryMatchAnswerRound) } : {}),
    ...(portalCodeVersion(flow?.portalExhaustedRecoveryVersion)
      ? { portalExhaustedRecoveryVersion: portalCodeVersion(flow.portalExhaustedRecoveryVersion) } : {}),
    transportAutoRetryCount: Number(flow?.transportAutoRetryCount) || 0,
    portalRateLimitRetryCount: Number(flow?.portalRateLimitRetryCount) || 0,
    ...(networkFailures.length ? { swissEgressNetworkFailures: networkFailures } : {}),
    factRepairAttempts: Number(flow?.factRepairAttempts) || 0,
  };
}

/** The flow waits for answers only the candidate can give (the review's questions, or the portal's). */
function waitsForCandidate(flow) {
  return ['candidate_review', 'needs_candidate_action'].includes(flow.state)
    && flow.heldBy.some((held) => /^(question|document):/.test(String(held)));
}

/** This round waited, or waits, for what only the candidate can give. */
function waitedForCandidate(flow) {
  return waitsForCandidate(flow) || Number(flow.lastWait?.round) === Number(flow.round);
}

/**
 * The employer withdrew or closed the posting where Terms 6.5 refund nothing (assistedApplicationEmployerWithdrawal.js):
 * an order whose process started under the Terms of 2026-11-11 (refundEndsAtStart), or, under the older ones,
 * a round that waited for the candidate. The round waited, or the order's Terms no longer refund once started.
 */
function closesWithoutRefund(flow, order) {
  return refundEndsAtStart(order) || waitedForCandidate(flow);
}

/**
 * Owner decisions 2026-11-11 (assistedApplicationEmployerWithdrawal.js): the employer withdrew the posting
 * while this round waited for the candidate, or after the process started under the Terms that refund nothing
 * once it started (Terms 6.5). The application is withdrawn and archived, every clock and retry stops, and the
 * candidate is told once why. Nothing is refunded.
 * `closure`: the native proof ({ code, source, at }); never a reading of ours.
 */
function withdrawForEmployer(next, closure, nowMs) {
  next.state = 'withdrawn';
  next.withdrawnAt = nowMs;
  next.withdrawnReason = EMPLOYER_WITHDRAWAL_REASON;
  next.withdrawalEvidence = { kind: closure.code, source: closure.source, at: closure.at };
  next.postingClosure = closure;
  next.deadlineAt = null;
  next.reminderAt = null;
  next.heldBy = [];
  next.portalAutoRetryAt = null;
  next.draftAutoRetryAt = null;
  next.dispatchRecoveryAt = null;
  return [{ type: 'email', kind: EMPLOYER_WITHDRAWAL_EMAIL_KIND }];
}

/**
 * The posting's native proof of closure is on record and this round waited for the candidate (or `order`'s
 * Terms refund nothing once the process started, refundEndsAtStart), on an order stopped for that closure:
 * held for Valerie (owner_takeover, posting_closed), or waiting in silence for the candidate since the sweep
 * found the ad closed (postingExpiredAt). The employer's withdrawal closes it: the sweep applies
 * `posting_closure_recorded`; scripts/assisted-application/reconcile-posting-withdrawals.mjs records the proof
 * of the orders stopped before this rule. A send that may have left is checked by the caller
 * (sendMayHaveLeft), in the same transaction. Without `order`, the older Terms' condition (a round that waited).
 */
export function employerWithdrawalPending(flow, order = null) {
  const current = base(flow);
  if (!current.postingClosure || !closesWithoutRefund(current, order)) return false;
  if (current.state === 'owner_takeover') return current.heldBy.length === 1 && current.heldBy[0] === 'posting_closed';
  return ['candidate_review', 'needs_candidate_action'].includes(current.state) && Boolean(current.postingExpiredAt);
}

// Where a reminder that is due is one to the candidate: their review, a portal waiting for them, a portal step
// handed to them. One list for the flow and for the sweep, which looks at the ad before such a reminder
// (assistedApplicationAutomation.js runAutomationSweep; review of #12366).
export const CANDIDATE_REMINDER_STATES = new Set(['candidate_review', 'needs_candidate_action', 'candidate_handoff']);

/** When a held candidate wait began (explicit heldSince, else when the current waiting state was entered). */
export function candidateWaitSince(flow) {
  const current = base(flow);
  if (!CANDIDATE_REMINDER_STATES.has(current.state)) return 0;
  // A review waiting only for the 12 h auto-approval clock dispatches itself and is not stale-held.
  if (current.state === 'candidate_review' && current.deadlineAt && current.heldBy.length === 0) return 0;
  if (Number(current.heldSince) > 0) return Number(current.heldSince);
  const history = Array.isArray(current.history) ? current.history : [];
  for (let index = history.length - 1; index >= 0; index -= 1) {
    if (history[index]?.state !== current.state) return Number(history[index + 1]?.at) || 0;
  }
  return Number(history[0]?.at) || 0;
}

/**
 * The tick that is due would write to the candidate: a reminder of the questions and documents still open, of
 * the 12 hours running out, or of the portal step handed to them. (The notice to Valerie after the reminders
 * of a wait counts too: with the ad closed she hears that instead.)
 */
function remindsCandidate(flow, nowMs) {
  return Boolean(flow.reminderAt) && nowMs >= flow.reminderAt && CANDIDATE_REMINDER_STATES.has(flow.state);
}

/** The wait for the candidate's answers starts its reminders, or keeps the ones of a wait already running. */
function waitForCandidate(next, nowMs) {
  if (next.heldSince) return;
  next.heldSince = nowMs;
  next.heldNudges = 0;
  next.reminderAt = nowMs + HELD_REMINDERS_AFTER_MS[0];
  // The 12 h clock that starts after the last answer is a new one, with its own reminder (review of #10803).
  next.reminderSentAt = null;
}

function withHistory(next, event, nowMs) {
  next.history = [...next.history, { at: nowMs, event, state: next.state }].slice(-40);
  return next;
}

/**
 * The round's draft never came out (its run failed, timed out, or Valerie
 * took over while it was being written): the runner stores a draft only when
 * it succeeds, so the stored one belongs to an earlier round, or there is none.
 * The candidate has seen nothing of this round.
 */
function roundDraftMissing(current, draft) {
  return Number(draft?.round) !== Number(current.round);
}

/**
 * The round reached its sending: the candidate approved it, or let its 12 hours
 * pass, and the last run asked for it was the sending (`dispatch`, written
 * with every dispatch by assistedApplicationAutomation.js). A round stopped
 * before that (Valerie took it over while it was in review, its draft failed,
 * the candidate rejected it for the third time) was never approved: its draft
 * exists, and is no application to send. A dispatch without its round (written
 * before the round was recorded) is read as the current one's.
 */
export function roundWasSent(flow, round = Number(flow?.round) || 1) {
  const dispatch = flow?.dispatch;
  return dispatch?.mode === 'submit' && (dispatch.round === undefined || dispatch.round === null || Number(dispatch.round) === Number(round));
}

/** The round's draft is written again, in the same round. */
/** Only generated-text fact holds can be recovered without an operator's judgement. */
export function needsFactRepair(flow) {
  return ['owner_review', 'owner_takeover'].includes(flow?.state)
    && (flow.heldBy || []).some((held) => ['fact_check', 'fact_check_not_acknowledged'].includes(held));
}

function enterFactRepair(next, current) {
  if (current.factRepairAttempts >= MAX_RUN_ATTEMPTS) {
    next.state = 'owner_takeover';
    next.heldBy = ['fact_repair_failed'];
    next.deadlineAt = null;
    next.reminderAt = null;
    return [{ type: 'email', kind: 'owner_takeover', reason: 'fact_repair_failed', stage: 'draft', attempts: current.factRepairAttempts }];
  }
  next.factRepairAttempts = current.factRepairAttempts + 1;
  // Changed documents must be shown again; an approval of an old draft never
  // authorises the repaired one. Unseen drafts keep their current round.
  if (current.shownRounds.includes(current.round)) next.round = current.round + 1;
  return redraftSameRound(next, 'fact_repair');
}

function redraftSameRound(next, reason) {
  next.state = 'regenerating';
  next.deadlineAt = null;
  next.reminderAt = null;
  next.heldBy = [];
  next.portalAutoRetryAt = null;
  next.draftAutoRetryAt = null;
  next.dispatchRecoveryAt = null;
  next.dispatchRecoveryCount = 0;
  return [{ type: 'dispatch', mode: 'draft', reason }];
}

function enterOwnerReview(next, flags, nowMs) {
  next.state = 'owner_review';
  next.heldBy = flags.owner;
  next.deadlineAt = flags.owner.length ? null : nowMs + OWNER_REVIEW_MS;
  next.reminderAt = null;
  next.reminderSentAt = null;
  return [{ type: 'email', kind: 'owner_review', held: flags.owner.length > 0, flags: flags.owner }];
}

function enterCandidateReview(next, flags, nowMs, { resend = true, keepDeadline = null } = {}) {
  next.state = 'candidate_review';
  next.candidateStaleArchivedAt = null;
  // The candidate is shown this round's draft: it counts among theirs (roundsShown).
  if (!next.shownRounds.includes(next.round)) next.shownRounds = [...next.shownRounds, next.round];
  next.heldBy = candidateHolds(flags);
  if (next.heldBy.length) {
    next.deadlineAt = null;
    waitForCandidate(next, nowMs);
  } else {
    // Answering the last open question starts the 12 h clock (or keeps the
    // one already running), it never shortens it.
    next.deadlineAt = keepDeadline && keepDeadline > nowMs ? keepDeadline : nowMs + CANDIDATE_REVIEW_MS;
    next.reminderAt = next.reminderSentAt ? null : next.deadlineAt - CANDIDATE_REMINDER_BEFORE_MS;
  }
  return resend ? [{ type: 'email', kind: 'candidate_review', held: next.heldBy.length > 0, round: next.round }] : [];
}

function enterSubmitting(next, reason) {
  next.state = 'submitting';
  next.deadlineAt = null;
  next.reminderAt = null;
  next.heldBy = [];
  return [{ type: 'dispatch', mode: 'submit', reason }];
}

function enterPostalHandoff(next, nowMs) {
  next.state = 'candidate_handoff';
  next.deadlineAt = null;
  next.reminderAt = nowMs + HANDOFF_REMINDER_MS;
  next.reminderSentAt = null;
  next.heldBy = ['postal_application'];
  next.submittedVia = 'postal';
  return [{ type: 'email', kind: 'candidate_handoff', reason: 'postal_application' }];
}

const isPostalSubmission = (flow) => flow?.postalSubmission?.enabled === true;

function hasAnswer(value) {
  return typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value))
    || (typeof value === 'string' && value.trim().length > 0)
    || (Array.isArray(value) && value.some((item) => String(item ?? '').trim().length > 0));
}

/**
 * A portal question is reported by id for backwards compatibility and by a
 * descriptor when the runner knows its label. The descriptor lets the flow
 * use the semantic answer ledger after an ATS regenerates the field id.
 */
function questionDescriptor(question) {
  if (!question || typeof question !== 'object') return null;
  const id = typeof question.id === 'string' || typeof question.id === 'number' ? String(question.id).trim() : '';
  if (!id) return null;
  return { ...question, id };
}

const MAX_CANDIDATE_REQUEST_ROUND = 1000;
const MAX_CANDIDATE_REQUEST_QUESTIONS = 20;

/** Safe, answer-free metadata emitted with a portal candidate-request round. */
export function candidateRequestTelemetryOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const round = Number(value.round);
  const questionCount = Number(value.questionCount);
  if (!Number.isInteger(round) || round < 1 || round > MAX_CANDIDATE_REQUEST_ROUND
    || !Number.isInteger(questionCount) || questionCount < 0 || questionCount > MAX_CANDIDATE_REQUEST_QUESTIONS
    || typeof value.afterNewlyRevealedPortalFields !== 'boolean') return null;
  return { round, questionCount, afterNewlyRevealedPortalFields: value.afterNewlyRevealedPortalFields };
}

function candidateRequestTelemetryState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const rounds = Number(value.rounds);
  const newlyRevealedRounds = Number(value.newlyRevealedRounds);
  const lastRound = Number(value.lastRound);
  const lastQuestionCount = Number(value.lastQuestionCount);
  if (!Number.isInteger(rounds) || rounds < 0 || rounds > MAX_CANDIDATE_REQUEST_ROUND
    || !Number.isInteger(newlyRevealedRounds) || newlyRevealedRounds < 0 || newlyRevealedRounds > rounds
    || !Number.isInteger(lastRound) || lastRound < 0 || lastRound > MAX_CANDIDATE_REQUEST_ROUND
    || !Number.isInteger(lastQuestionCount) || lastQuestionCount < 0 || lastQuestionCount > MAX_CANDIDATE_REQUEST_QUESTIONS
    || (lastRound > 0 && typeof value.lastAfterNewlyRevealedPortalFields !== 'boolean')) return null;
  return {
    rounds,
    newlyRevealedRounds,
    lastRound,
    lastQuestionCount,
    ...(lastRound > 0 ? { lastAfterNewlyRevealedPortalFields: value.lastAfterNewlyRevealedPortalFields } : {}),
  };
}

function recordCandidateRequestTelemetry(next, value) {
  const report = candidateRequestTelemetryOf(value);
  if (!report) return;
  const previous = candidateRequestTelemetryState(next.candidateRequestTelemetry) || {
    rounds: 0, newlyRevealedRounds: 0, lastRound: 0, lastQuestionCount: 0,
  };
  const isNewRound = report.round > previous.rounds;
  next.candidateRequestTelemetry = {
    rounds: Math.max(previous.rounds, report.round),
    newlyRevealedRounds: Math.min(MAX_CANDIDATE_REQUEST_ROUND,
      previous.newlyRevealedRounds + (isNewRound && report.afterNewlyRevealedPortalFields ? 1 : 0)),
    lastRound: isNewRound || report.round >= previous.lastRound ? report.round : previous.lastRound,
    lastQuestionCount: isNewRound || report.round >= previous.lastRound ? report.questionCount : previous.lastQuestionCount,
    lastAfterNewlyRevealedPortalFields: isNewRound || report.round >= previous.lastRound
      ? report.afterNewlyRevealedPortalFields : previous.lastAfterNewlyRevealedPortalFields,
  };
}

function normalizedQuestionPart(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Read an answer the portal already recorded, including answers derived from the CV. */
function portalAnswerForQuestion(question, draft) {
  const records = Array.isArray(draft?.portalAnswers?.answers) ? draft.portalAnswers.answers : [];
  if (!records.length) return undefined;
  const semanticKey = String(question?.semanticKey || question?.portalKey || '').trim();
  const label = normalizedQuestionPart(question?.question);
  if (!semanticKey && !label) return undefined;
  const context = normalizedQuestionPart(question?.context);
  const section = normalizedQuestionPart(question?.section);
  const autocomplete = normalizedQuestionPart(question?.autocomplete);
  let fallback;
  for (const record of records) {
    if (!record || typeof record !== 'object' || !hasAnswer(record.answer)) continue;
    const recordKey = String(record.semanticKey || record.portalKey || '').trim();
    if (semanticKey && recordKey === semanticKey) return record.answer;
    if (!label || normalizedQuestionPart(record.question) !== label) continue;
    if (context && normalizedQuestionPart(record.context) !== context) continue;
    if (section && normalizedQuestionPart(record.section) !== section) continue;
    if (autocomplete && normalizedQuestionPart(record.autocomplete) !== autocomplete) continue;
    fallback = record.answer;
  }
  return fallback;
}

function knownAnswerForQuestion(question, { draft, answers, questionAnswers, candidateAnswerHistory = [], facts = null }) {
  const draftQuestions = Array.isArray(draft?.questions) ? draft.questions : [];
  const currentQuestions = draftQuestions.some(current => current?.id === question?.id)
    ? draftQuestions.map(current => current?.id === question?.id ? question : current)
    : [...draftQuestions, question];
  const projected = candidateAnswersForQuestions(currentQuestions, answers, questionAnswers, candidateAnswerHistory);
  const key = candidateQuestionAnswerKey(question);
  const invalidDirectInGroup = currentQuestions.some(current => {
    const sameGroup = key ? candidateQuestionAnswerKey(current) === key : current?.id === question?.id;
    if (!sameGroup || !Object.hasOwn(answers || {}, current?.id)) return false;
    return !Object.hasOwn(projected, current.id)
      || validatedCandidateAnswerForQuestion(projected[current.id], current) === undefined;
  });
  if (invalidDirectInGroup) return undefined;
  if (hasAnswer(projected?.[question.id])
    && validatedCandidateAnswerForQuestion(projected[question.id], question) !== undefined) return projected[question.id];
  const answerState = candidateAnswerProjectionDiagnostics([question], { answers, memory: questionAnswers, history: candidateAnswerHistory });
  if (answerState.suppressDefaultQuestionIds.includes(question.id)) return undefined;
  const portalAnswer = portalAnswerForQuestion(question, draft);
  if (hasAnswer(portalAnswer)) {
    const portalProjection = candidateAnswersForQuestions([question], { [question.id]: portalAnswer }, {}, candidateAnswerHistory);
    if (!hasAnswer(portalProjection[question.id])
      || validatedCandidateAnswerForQuestion(portalProjection[question.id], question) === undefined) return undefined;
    return portalProjection[question.id];
  }
  if (!key) return operationalDefaultAnswer(question, { facts })?.value;
  const remembered = candidateAnswersForQuestions([question], {}, questionAnswers, candidateAnswerHistory);
  if (hasAnswer(remembered?.[question.id])) return remembered[question.id];
  for (const current of Array.isArray(draft?.questions) ? draft.questions : []) {
    if (candidateQuestionAnswerKey(current) !== key) continue;
    if (hasAnswer(projected?.[current.id])
      && validatedCandidateAnswerForQuestion(projected[current.id], current) !== undefined) return projected[current.id];
  }
  return operationalDefaultAnswer(question, { facts })?.value;
}

function portalTakeover(next, current, event, nowMs, attemptsOverride = null) {
  next.state = 'owner_takeover';
  next.deadlineAt = null;
  next.reminderAt = null;
  const reason = String(event.reason || 'portal_needs_candidate');
  next.portalCodeVersion = portalCodeVersion(event.portalCodeVersion) || current.portalCodeVersion;
  const prefix = reason === 'email_provider_unavailable' || reason.startsWith('codex_') ? 'transport' : 'portal';
  next.heldBy = [`${prefix}:${reason.slice(0, 60)}`];
  const infrastructure = isInfrastructureRetryHold(next);
  // A site that answered HTTP 429 has its own slow ladder (30 min, 2 h, 6 h) with its own consecutive count: the
  // fourth 429 in a row has no step left and is the owner's. Any other stop starts that count again.
  const rateLimited = isRateLimitRetryHold(next);
  const rateLimitAttempts = rateLimited ? (rateLimitRetryCountValue(current) ?? Number.MAX_SAFE_INTEGER) : 0;
  if (!rateLimited) next.portalRateLimitRetryCount = 0;
  const attempts = rateLimited ? rateLimitAttempts
    : Number(infrastructure ? current.transportAutoRetryCount : current.portalAutoRetryCount) || 0;
  const delays = autoRetryDelaysForFlow(next);
  let delay = delays[infrastructure ? Math.min(attempts, delays.length - 1) : attempts];
  // The site said when to come back: wait at least that long, never less than the ladder step.
  if (rateLimited && delay) {
    const retryAfterMs = Math.min(Math.max(Number(event.retryAfterMs) || 0, 0), RATE_LIMIT_RETRY_AFTER_CAP_MS);
    delay = Math.max(delay, retryAfterMs);
  }
  next.portalAutoRetryAt = isAutoRetryablePortalHold(next) && delay
    ? nowMs + delay
    : null;
  // Infrastructure retries continue after the short backoff ladder. Notify
  // operations once, without handing every affected application to a human.
  if (next.portalAutoRetryAt && (infrastructure || rateLimited) && attempts !== delays.length) return null;
  return {
    type: 'email',
    kind: 'owner_takeover',
    reason: next.heldBy[0],
    stage: 'submit',
    attempts: Number(attemptsOverride) || Number(current?.dispatch?.attempts) || 1,
  };
}

export function canOwnerHandoffToCandidate(flow, reason = '') {
  return flow?.state === 'owner_takeover' && !isCaptchaPortalHold(flow) && !isCaptchaHandoffReason(reason);
}

/**
 * @param {object|null} flow current flow (order.automation)
 * @param {{type:string, feedback?:string, questions?:Array, error?:string}} event
 * @param {{order?:object, draft?:object, answers?:object, documents?:object, postalPacketReady?:boolean, sendMayHaveLeft?:boolean, ambiguousSendOpen?:boolean, nowMs?:number}} context
 *   `sendMayHaveLeft`: the caller read a send on record, or a final click nothing proved failed
 *   (assistedApplicationEmployerWithdrawal.js sendMayHaveLeft): the employer's withdrawal then closes nothing.
 * @returns {{flow:object, effects:Array<object>, ignored?:string}}
 */
export function transition(flow, event, { order = {}, draft = null, answers = {}, documents = {}, postalPacketReady = true, sendMayHaveLeft = false, ambiguousSendOpen = false, nowMs = Date.now() } = {}) {
  const current = base(flow);
  const state = current.state;
  const next = { ...current };
  const flags = evaluateRedFlags(draft, answers, documents, flow?.questionAnswers, flow, order);
  const ignore = (why) => ({ flow: current, effects: [], ignored: why });
  const enterReadyPostalHandoff = () => {
    if (postalPacketReady !== false) return enterPostalHandoff(next, nowMs);
    next.state = 'candidate_review';
    next.deadlineAt = null;
    next.reminderAt = null;
    next.heldBy = ['postal_packet_not_ready'];
    delete next.submittedVia;
    return [];
  };
  if (state === 'withdrawn') return ignore('withdrawn');
  if (TERMINAL_STATES.has(state) && !STOPPED_EXITS.has(event.type)) return ignore('terminal');

  let effects = [];
  switch (event.type) {
    case 'alias_propagating':
      if (!['drafting', 'regenerating', 'submitting'].includes(state)) return ignore('runner_not_expected');
      if (event.mode !== (state === 'submitting' ? 'submit' : 'draft')
        || event.dispatchRequestedAt !== (Number(flow?.dispatch?.requestedAt) || 0)) return ignore('stale_dispatch');
      if (!Number.isSafeInteger(event.readyAt) || event.readyAt <= 0) return ignore('invalid_ready_at');
      if (flow?.aliasReadyAt === event.readyAt) return ignore('already_waiting');
      next.aliasReadyAt = event.readyAt;
      break;
    case 'alias_ready':
      if (!['drafting', 'regenerating', 'submitting'].includes(state)
        || !flow?.aliasReadyAt || flow.aliasReadyAt > nowMs) return ignore('alias_not_due');
      next.aliasReadyAt = null;
      effects = [{ type: 'dispatch', mode: state === 'submitting' ? 'submit' : 'draft',
        reason: 'alias_ready', attempts: Number(flow.dispatch?.attempts) || 1 }];
      break;
    case 'draft_ready':
      if (state !== 'drafting' && state !== 'regenerating') return ignore('not_drafting');
      next.draftFailureKind = null;
      // A clean draft is safe to show to the candidate immediately. The owner
      // review remains a hard gate for fact, channel, legitimacy and posting
      // flags, but a normal CV must not wait for an owner acknowledgement just
      // to start the candidate's own review clock (ownerless automation).
      if (flags.owner.includes('fact_check')) {
        effects = enterFactRepair(next, current);
        break;
      }
      effects = flags.owner.length ? enterOwnerReview(next, flags, nowMs) : enterCandidateReview(next, flags, nowMs);
      break;
    case 'draft_failed': {
      if (state !== 'drafting' && state !== 'regenerating') return ignore('not_drafting');
      if (isCodexUsageLimitError(event.error)) {
        next.state = 'owner_takeover';
        next.heldBy = ['draft_failed'];
        next.draftFailureKind = 'codex_usage_limit';
        if (draftAutoRetryAttemptsRemaining(next)) {
          next.draftAutoRetryAt = nowMs + draftRetryDelayMs(next);
          effects = [];
        } else {
          next.draftAutoRetryAt = null;
          effects = [takeoverEmail(flow, event, 'draft')];
        }
        break;
      }
      // The candidate is asked for another version of the CV (assistedApplicationNotifications.js).
      next.draftFailureKind = /^cv_unreadable(?::|$)/.test(String(event.error || '')) ? 'cv_unreadable' : null;
      // A transient failure gets another run first; the owner takes over only
      // after the last attempt, or for an error another run will not fix.
      const retry = transientRetry(flow, event, 'draft');
      if (retry) {
        effects = retry;
        break;
      }
      next.state = 'owner_takeover';
      next.heldBy = ['draft_failed'];
      effects = [takeoverEmail(flow, event, 'draft')];
      break;
    }
    case 'repair_facts':
      if (!needsFactRepair(current) || roundDraftMissing(current, draft)) return ignore('not_fact_held');
      effects = enterFactRepair(next, current);
      break;
    case 'owner_approve':
      if (state !== 'owner_review') return ignore('not_owner_review');
      // Every owner flag needs its explicit acknowledgement (written to the
      // draft by the queue before this event): approving is not enough.
      if (flags.owner.length) return ignore('owner_flags_open');
      effects = enterCandidateReview(next, flags, nowMs);
      break;
    case 'owner_takeover':
      next.state = 'owner_takeover';
      next.deadlineAt = null;
      next.reminderAt = null;
      next.heldBy = ['owner'];
      effects = [];
      break;
    case 'owner_regenerate':
      // Valerie asks for a new draft (e.g. after editing the answers): a new
      // round, so links of the previous round can no longer approve. A round
      // whose draft never came out is written again as the same round. Neither
      // costs the candidate one of their rounds: those are the drafts they
      // were shown (roundsShown), and this one reaches them only when the
      // flow enters their review.
      if (!['owner_review', 'owner_takeover', 'candidate_review'].includes(state)) return ignore('not_regenerable');
      if (state !== 'owner_takeover' || !roundDraftMissing(current, draft)) next.round = current.round + 1;
      effects = redraftSameRound(next, 'owner_regenerate');
      break;
    case 'owner_resume':
      if (state !== 'owner_takeover' && state !== 'failed') return ignore('not_taken_over');
      // Nothing to review when the round's draft never came out: it is
      // written again. A closed ad stays stopped: resuming it is Valerie's call
      // on the draft she has.
      if (roundDraftMissing(current, draft) && !current.heldBy.includes('posting_closed')) {
        effects = redraftSameRound(next, 'owner_resume');
        break;
      }
      effects = enterOwnerReview(next, { owner: [], candidate: flags.candidate, documents: flags.documents }, nowMs);
      break;
    case 'draft_auto_retry': {
      if (state !== 'owner_takeover') return ignore('not_taken_over');
      if (!Array.isArray(current.heldBy) || current.heldBy.length !== 1 || current.heldBy[0] !== 'draft_failed') {
        return ignore('not_draft_retryable');
      }
      if (current.postingExpiredAt) return ignore('posting_expired');
      const retryAt = draftRetryDueAt(current);
      if (!retryAt || retryAt > nowMs) return ignore('draft_retry_not_due');
      if (!roundDraftMissing(current, draft)) return ignore('draft_available');
      const attempts = draftAutoRetryCountValue(current);
      if (attempts === null || attempts >= draftRetryMaxAttempts(current)) return ignore('draft_retry_limit');
      next.draftAutoRetryCount = attempts + 1;
      effects = redraftSameRound(next, 'draft_auto_retry');
      break;
    }
    case 'tick': {
      if (needsFactRepair(current)) {
        effects = enterFactRepair(next, current);
        break;
      }
      const deadline = current.deadlineAt || 0;
      const reminder = current.reminderAt || 0;
      if (state === 'operator_expedited_review' && deadline && nowMs >= deadline) {
        next.state = 'owner_takeover';
        next.heldBy = ['unpredicted_ats_field'];
        next.heldSince = current.heldSince || nowMs;
        next.deadlineAt = null;
        next.reminderAt = null;
        effects = [{ type: 'email', kind: 'owner_takeover', reason: 'portal:portal_needs_candidate', stage: 'submit' }];
        break;
      }
      // The ad closed while the candidate is awaited (the caller looks before it reminds them:
      // assistedApplicationAutomation.js runAutomationSweep). No reminder for an application that can no
      // longer leave (owner decision 2026-10-08): the order keeps waiting, silent, and Valerie hears of it
      // once and decides how to close it. Nothing is refunded here: that is her call, or the runner's when
      // it finds the ad closed (posting_closed). The 12 hours stop with the reminders: an application is not
      // sent by itself to an ad known closed, behind the notice that says the order waits (review of #12366).
      // The candidate's own approval still sends it, and the runner then looks at the ad itself.
      // Owner decision 2026-11-11: when the look read the posting's own word (a native closure) and the round
      // waits for the candidate's documents or answers, the employer withdrew it (Terms 6.5): the application
      // is withdrawn, the candidate told, nothing refunded. The same for any round of an order under the Terms
      // that refund nothing once the process started (owner decision 2026-11-11, refundEndsAtStart): the wait
      // for the candidate no longer decides anything there. Any other look keeps the silent wait below.
      const tickClosure = event.postingExpired ? nativeClosureOf(event.postingClosure, nowMs) : null;
      if (tickClosure && tickClosure.source !== 'employer_mail' && remindsCandidate(current, nowMs)
        && current.state !== 'candidate_handoff' && closesWithoutRefund(current, order) && !sendMayHaveLeft) {
        effects = withdrawForEmployer(next, tickClosure, nowMs);
        break;
      }
      if (event.postingExpired && remindsCandidate(current, nowMs)) {
        next.reminderAt = null;
        next.deadlineAt = null;
        if (!current.postingExpiredAt) {
          next.postingExpiredAt = nowMs;
          effects = [{ type: 'email', kind: 'owner_posting_expired', since: current.heldSince || nowMs }];
        }
        break;
      }
      // A legacy question can become answerable from a complete CV list after
      // the draft was shown. Release that review on its next scheduled tick;
      // the original review link remains valid and no duplicate email is sent.
      // An order held for one word of a general list (groupGenericDocuments) is
      // different: its candidate had given the document and been told it was not
      // enough. They get the review e-mail, once (one key per round), which says
      // that the application is ready and when it leaves.
      if (
        state === 'candidate_review'
        && current.heldBy.length > 0
        && current.heldBy.every((held) => /^(question|document):/.test(String(held)))
        && candidateHoldsBelongToDraft(current.heldBy, draft, flow)
        && candidateHolds(flags).length === 0
      ) {
        effects = enterCandidateReview(next, flags, nowMs, { resend: holdsTouchedByGrouping(current.heldBy, draft, flow) });
        break;
      }
      // Some of those holds are answered now (a platform rule, the CV, the decision engine: owner directive
      // 2026-11-10, also for the orders written before it) while the rest, a document for example, is still
      // the candidate's: the answered ones drop and the wait goes on for the rest, with its own clock and no
      // e-mail. Only holds of this draft, and never one that was not held before. The same for a portal step
      // waiting for the candidate (needs_candidate_action): its answered questions drop, and with none left the
      // release below resumes the submission.
      if (
        (state === 'candidate_review' || state === 'needs_candidate_action')
        && current.heldBy.length > 0
        && current.heldBy.every((held) => /^(question|document):/.test(String(held)))
        && candidateHoldsBelongToDraft(current.heldBy, draft, flow)
      ) {
        const open = new Set(candidateHolds(flags));
        // Named as the draft names them now: two entries of one group are one hold.
        const remaining = currentDocumentHolds(current.heldBy, draft, flow).filter((held) => open.has(held));
        if (remaining.length > 0 && remaining.length === open.size
          && (remaining.length !== current.heldBy.length || remaining.some((held, index) => held !== current.heldBy[index]))) {
          next.heldBy = remaining;
          effects = [];
          break;
        }
      }
      const heldCaptchaQuestion = state === 'needs_candidate_action' && (current.heldBy || []).some((held) => {
        const raw = String(held || '');
        if (!raw.startsWith('question:')) return false;
        const qId = raw.slice('question:'.length);
        const draftQuestion = (Array.isArray(draft?.questions) ? draft.questions : []).find((q) => String(q?.id || '') === qId);
        return isCaptchaQuestion(draftQuestion || qId.replace(/^portal_/, '').replace(/_[a-z0-9]+$/i, '').replace(/_/g, ' '));
      });
      if (heldCaptchaQuestion && candidateHolds(flags).length === 0) {
        effects = [portalTakeover(next, current, { reason: 'captcha' }, nowMs)];
        break;
      }
      // An already approved round resumes when the platform now has every
      // held answer or document (including a portrait recovered from the CV).
      // Never release unknown holds, owner flags or a known closed posting.
      if (state === 'needs_candidate_action' && !event.postingExpired && !current.postingExpiredAt
        && current.heldBy.length > 0
        && current.heldBy.every((held) => /^(question|document):/.test(String(held)))
        && candidateHoldsBelongToDraft(current.heldBy, draft, flow)
        && flags.owner.length === 0 && candidateHolds(flags).length === 0
        && roundWasSent(flow, current.round)) {
        const reason = current.heldBy.some((held) => String(held).startsWith('document:'))
          ? 'resolved_candidate_requirements' : 'resolved_candidate_answers';
        effects = isPostalSubmission(flow)
          ? enterReadyPostalHandoff()
          : enterSubmitting(next, reason);
        break;
      }
      if (waitsForCandidate(current) && reminder && nowMs >= reminder) {
        const since = current.heldSince || nowMs;
        const nudge = current.heldNudges + 1;
        next.heldNudges = nudge;
        if (nudge <= HELD_REMINDERS_AFTER_MS.length) {
          next.reminderAt = since + (HELD_REMINDERS_AFTER_MS[nudge] ?? HELD_OWNER_NOTICE_AFTER_MS);
          effects = [{ type: 'email', kind: 'candidate_questions_reminder', nudge, since }];
        } else {
          // Nothing leaves without the answers. Valerie hears of the silence once (nudge 3); from then on the
          // candidate is reminded weekly, until the wait turns 30 days old and the sweep closes the order
          // (candidate_stale_archive, owner decision 2026-11-27). The last reminder is the one before that day.
          next.reminderAt = nextWeeklyReminderAt(since, nowMs);
          effects = nudge === HELD_REMINDERS_AFTER_MS.length + 1
            ? [{ type: 'email', kind: 'owner_candidate_silent', since, days: Math.max(1, Math.round((nowMs - since) / (24 * 60 * 60 * 1000))), nudges: HELD_REMINDERS_AFTER_MS.length }]
            : [{ type: 'email', kind: 'candidate_questions_reminder', nudge, since }];
        }
        break;
      }
      if (state === 'owner_review' && deadline && nowMs >= deadline) {
        // A flag can appear after the clock started (e.g. an edit that
        // reintroduced an unverified number): hold instead of passing it on.
        if (flags.owner.length) {
          next.heldBy = flags.owner;
          next.deadlineAt = null;
          effects = [{ type: 'email', kind: 'owner_review', held: true, flags: flags.owner }];
          break;
        }
        effects = enterCandidateReview(next, flags, nowMs);
        break;
      }
      if (state === 'candidate_review' && deadline && nowMs >= deadline) {
        if (flags.owner.includes('postal_submission_missing')) {
          effects = enterOwnerReview(next, flags, nowMs);
          break;
        }
        if (candidateHolds(flags).length) {
          next.heldBy = candidateHolds(flags);
          next.deadlineAt = null;
          waitForCandidate(next, nowMs);
          effects = [];
          break;
        }
        effects = isPostalSubmission(flow)
          ? enterReadyPostalHandoff()
          : enterSubmitting(next, 'auto_approved_12h');
        break;
      }
      if (state === 'candidate_review' && reminder && nowMs >= reminder && !current.reminderSentAt) {
        next.reminderAt = null;
        next.reminderSentAt = nowMs;
        effects = [{ type: 'email', kind: 'candidate_reminder', deadlineAt: current.deadlineAt }];
        break;
      }
      if (state === 'candidate_handoff' && reminder && nowMs >= reminder && !current.reminderSentAt) {
        next.reminderAt = null;
        next.reminderSentAt = nowMs;
        effects = [{ type: 'email', kind: 'candidate_handoff_reminder' }];
        break;
      }
      return ignore('nothing_due');
    }
    case 'submit_handoff':
      // CAPTCHA, account verification and candidate-only steps stay with
      // Valerie. A generic unsupported page gets two delayed retries so the
      // portal-stop fixer can teach the runner before the order stays held.
      // A CAPTCHA provider outage is also an owner takeover; the robot does not
      // retry CAPTCHA challenges.
      if (state !== 'submitting') return ignore('not_submitting');
      effects = [portalTakeover(next, current, event, nowMs)].filter(Boolean);
      const networkFailure = verifiedNetworkFailureObservation(flow, event, draft, nowMs);
      if (networkFailure && !requiresSwissEgress(current)) {
        const prior = swissEgressNetworkFailures(flow);
        const duplicateDispatch = prior.some(record => record.round === networkFailure.round
          && record.requestedAt === networkFailure.requestedAt);
        if (!duplicateDispatch) {
          const recorded = [...prior, networkFailure].slice(-8);
          next.swissEgressNetworkFailures = recorded;
          const sameVerifiedHost = recorded.filter(record => record.host === networkFailure.host);
          if (sameVerifiedHost.length >= 2) {
            next.egress = swissEgressMark({ round: current.round, nowMs, source: 'repeated_network_failure', reason: 'repeated_network_failure' });
            scheduleSwissNetworkRetry(next, flow, nowMs);
          }
        }
      }
      // The portal geolocates the runner's IP: from now on this order leaves from the Swiss runner
      // (owner decision 2026-11-11), and its retries never go back to GitHub's network.
      if (event.reason === REGION_UNSUPPORTED_REASON && !requiresSwissEgress(current)) {
        next.egress = swissEgressMark({ round: current.round, nowMs, source: 'portal_handoff' });
      }
      break;
    case SWISS_RUNNER_OFFLINE_REASON: {
      // A run queued for the Swiss runner that no live runner with a Swiss exit took
      // (assistedApplicationSwissRunner.js holdUnservedLocalDispatches). The order stays held, with the
      // reason, for the owner: no fallback to GitHub, whose network the portal refuses.
      if (!['drafting', 'regenerating', 'submitting'].includes(state)) return ignore('not_running');
      if (!requiresSwissEgress(current)) return ignore('egress_not_required');
      if (Number(event.requestedAt) && Number(event.requestedAt) !== Number(flow?.dispatch?.requestedAt || 0)) return ignore('superseded');
      const mode = flow?.dispatch?.mode || (state === 'submitting' ? 'submit' : 'draft');
      const offlineReason = SWISS_RUNNER_OFFLINE_REASONS.includes(event.reason) ? event.reason : 'heartbeat_missing';
      if (mode === 'submit') {
        // Same retry ladder as the other connection stops: each retry queues the run for the Swiss
        // runner again, so the order resumes by itself once the runner is back.
        portalTakeover(next, current, { reason: SWISS_RUNNER_OFFLINE_REASON }, nowMs);
      } else {
        next.state = 'owner_takeover';
        next.deadlineAt = null;
        next.reminderAt = null;
        next.heldBy = [`portal:${SWISS_RUNNER_OFFLINE_REASON}`];
        next.portalAutoRetryAt = null;
      }
      // What the runner's doctor last saw (assistedApplicationSwissRunner.js sanitizeRunnerDoctor): shown to the owner.
      const doctor = sanitizeRunnerDoctor(event.doctor);
      next.swissRunnerOffline = { at: nowMs, reason: offlineReason, mode, round: current.round, ...(doctor ? { doctor } : {}) };
      // The owner hears it at once (one message per round): only they can bring the runner back.
      effects = [{
        type: 'email', kind: 'owner_takeover', reason: SWISS_RUNNER_OFFLINE_REASON, stage: mode,
        attempts: Number(flow?.dispatch?.attempts) || 1,
      }];
      break;
    }
    case 'owner_retry_submit':
      // The approved application is sent again by the robot (after a runner
      // fix, or a portal that was briefly unavailable): only for the round's
      // own draft, which the candidate approved.
      if (!['owner_takeover', 'candidate_handoff'].includes(state)) return ignore('not_retryable');
      if (isPostalSubmission(flow)) return ignore('postal_submission_requires_candidate');
      if (paperOnlyWithoutPostal(draft, flow)) return ignore('postal_submission_missing');
      if (roundDraftMissing(current, draft)) return ignore('no_approved_draft');
      if (isCaptchaPortalHold(current)) return ignore('captcha_requires_owner');
      // The robot sends only what the candidate approved. A real order of 2026-10-07 was taken over while
      // in the owner's review, and «retry» sent its draft to the portal, never seen by the candidate.
      if (!roundWasSent(flow, current.round)) return ignore('not_approved');
      // A send of unknown outcome is never sent again on a guess: only the owner's explicit «it did not leave».
      if ((sendMayHaveLeft || ambiguousSendOpen || sendOutcomeUnconfirmed(current)) && event.confirmedNotSent !== true) return ignore('send_outcome_unconfirmed');
      next.ambiguousSubmit = null;
      next.portalAutoRetryAt = null;
      next.portalRateLimitRetryCount = 0; // the owner's retry starts the rate-limit ladder again
      effects = enterSubmitting(next, 'owner_retry');
      // A hold the portal's HTTP 429 put on GitHub's exit is not lifted by sending the same run from the same exit:
      // the owner's retry prefers the Swiss runner like the automatic one (GitHub when none is alive; same claim and lease).
      if (isRateLimitRetryHold(current)) effects = effects.map(effect => (effect.type === 'dispatch' ? { ...effect, preferEgress: SWISS_EGRESS } : effect));
      break;
    case 'portal_auto_retry': {
      if (state !== 'owner_takeover') return ignore('not_taken_over');
      if (isPostalSubmission(flow)) return ignore('postal_submission_requires_candidate');
      if (paperOnlyWithoutPostal(draft, flow)) return ignore('postal_submission_missing');
      if (!isAutoRetryablePortalHold(current)) return ignore('not_auto_retryable');
      const retryAt = portalRetryDueAt(current);
      if (!retryAt || retryAt > nowMs) return ignore('portal_retry_not_due');
      if (roundDraftMissing(current, draft)) return ignore('no_approved_draft');
      if (!roundWasSent(flow, current.round)) return ignore('not_approved');
      // Only the final-review recovery proved from evidence that its click did not leave; nothing else retries
      // by itself while the outcome of a send is unconfirmed.
      if ((sendMayHaveLeft || ambiguousSendOpen || sendOutcomeUnconfirmed(current)) && !portalFinalReviewAmbiguousRecoveryPending(current)) return ignore('send_outcome_unconfirmed');
      const infrastructure = isInfrastructureRetryHold(current);
      const rateLimited = isRateLimitRetryHold(current);
      const counterField = rateLimited ? 'portalRateLimitRetryCount' : infrastructure ? 'transportAutoRetryCount' : 'portalAutoRetryCount';
      const attempts = Number(current[counterField]) || 0;
      if (rateLimited && attempts >= autoRetryDelaysForFlow(current).length) return ignore('portal_retry_limit');
      if (!infrastructure && !rateLimited && attempts >= autoRetryDelaysForFlow(current).length
        && !portalExhaustedRecoveryPending(current) && !portalFinalReviewAmbiguousRecoveryPending(current)) return ignore('portal_retry_limit');
      if (!Number.isSafeInteger(attempts) || attempts < 0) return ignore('invalid_retry_count');
      next[counterField] = attempts + 1;
      next.portalAutoRetryAt = null;
      effects = enterSubmitting(next, 'portal_auto_retry');
      // A site that rate limited us did so for the runner's exit (GitHub's shared datacentre pool answered 429 three
      // times in a row while the same page loaded from another exit): the retry prefers the Swiss runner when one
      // is alive, and stays on GitHub when none is (assistedApplicationAutomationEffects.js). Nothing was sent
      // before this run, and the dispatch, claim and lease are the same as ever.
      if (rateLimited) effects = effects.map(effect => (effect.type === 'dispatch' ? { ...effect, preferEgress: SWISS_EGRESS } : effect));
      break;
    }
    case 'owner_handoff':
      // Valerie's choice, for a step only the candidate can do (an SMS to their phone).
      if (state !== 'owner_takeover') return ignore('not_taken_over');
      if (isPostalSubmission(flow)) {
        if (roundDraftMissing(current, draft) || flow.submittedVia !== 'postal') return ignore('not_approved');
        if (postalPacketReady === false) return ignore('postal_packet_not_ready');
        effects = enterPostalHandoff(next, nowMs);
        break;
      }
      if (!canOwnerHandoffToCandidate(current, event.reason)) return ignore('captcha_requires_owner');
      if (roundDraftMissing(current, draft)) return ignore('no_approved_draft');
      next.state = 'candidate_handoff';
      next.deadlineAt = null;
      next.reminderAt = nowMs + HANDOFF_REMINDER_MS;
      next.reminderSentAt = null;
      // The candidate is told why: the portal's own candidate-only step (for example, WhatsApp).
      effects = [{ type: 'email', kind: 'candidate_handoff', reason: event.reason || portalStopOf(current.heldBy) }];
      next.heldBy = ['owner_handoff'];
      break;
    case 'owner_submitted':
      // Valerie sent it herself on the portal (the fill extension, or by
      // hand), after the robot stopped: the candidate paid for the sending,
      // so it is never handed to them (owner decision 2026-10-01). The same
      // fact closes the flow wherever the robot or the owner holds it, also a
      // run still `submitting` (the robot relaunched while she sent by hand):
      // leaving the flow open let that run report a handoff later and reopen
      // an order already sent. Closing it also fences the run: its claim and
      // its final-click mark need `submitting` (assistedApplicationSubmissionGuard.js).
      if (!OWNER_SUBMITTED_STATES.has(state) && !(event.fromQueue === true && !TERMINAL_STATES.has(state))) {
        return ignore('not_taken_over');
      }
      if (isPostalSubmission(flow)) return ignore('postal_submission_requires_candidate');
      next.state = 'submitted';
      next.deadlineAt = null;
      next.reminderAt = null;
      next.heldBy = [];
      effects = [{ type: 'mark_submitted', by: 'owner' }];
      break;
    case 'candidate_confirmed_submitted':
      if (state !== 'candidate_handoff') return ignore('not_handoff');
      if (isPostalSubmission(flow) && postalPacketReady === false) return ignore('postal_packet_not_ready');
      next.state = 'submitted';
      next.reminderAt = null;
      next.heldBy = [];
      effects = [{ type: 'mark_submitted', by: 'candidate' }];
      break;
    case 'candidate_stale_archive': {
      // Owner decision 2026-11-27 («Scadenza con chiusura»): a wait for documents or answers only the candidate
      // can give that reached 30 days closes the order, for every such wait. An order already marked
      // `candidateStaleArchivedAt` by the earlier archive-only rule closes the same way. A review waiting only
      // for its 12 h clock, or a portal step handed over (candidate_handoff), is not such a wait.
      if (!waitsForCandidate(current)) return ignore('not_waiting_for_candidate');
      // Held before the general entries of a posting's list were read as one document: the next tick drops that
      // hold or renames it, and the sweep that asks this gives the tick at once instead of at the next reminder.
      // Only when the tick really changes the holds, so an order is ticked for this once. An ad known closed keeps
      // its silent wait.
      if (!current.postingExpiredAt && holdsTouchedByGrouping(current.heldBy, draft, flow)) {
        const ticked = transition(flow, { type: 'tick' }, { order, draft, answers, documents, postalPacketReady, sendMayHaveLeft, ambiguousSendOpen, nowMs });
        if (!ticked.ignored && JSON.stringify(ticked.flow.heldBy) !== JSON.stringify(current.heldBy)) return ignore('holds_regrouped');
      }
      const since = candidateWaitSince(current);
      if (!since || nowMs - since < CANDIDATE_WAIT_EXPIRY_AFTER_MS) return ignore('not_stale');
      // The posting's own closure on record closes it as the employer's withdrawal (the sweep applies that).
      if (employerWithdrawalPending(current, order)) return ignore('employer_withdrawal_pending');
      // Never close over a send that may have left, nor over holds the candidate has in fact resolved (the
      // next tick releases those and the flow resumes as today).
      if (sendMayHaveLeft) return ignore('send_may_have_left');
      if (candidateHolds(flags).length === 0) return ignore('holds_resolved');
      next.candidateStaleArchivedAt = nowMs;
      next.state = 'withdrawn';
      next.withdrawnAt = nowMs;
      next.withdrawnReason = CANDIDATE_REQUIREMENTS_EXPIRED_REASON;
      next.withdrawalEvidence = { kind: CANDIDATE_REQUIREMENTS_EXPIRED_REASON, source: 'candidate_wait', at: since, heldBy: current.heldBy.slice(0, 20) };
      next.deadlineAt = null;
      next.reminderAt = null;
      next.heldBy = [];
      next.portalAutoRetryAt = null;
      next.draftAutoRetryAt = null;
      next.dispatchRecoveryAt = null;
      // Refund only where the Terms the candidate accepted promise it (v1/v2); the existing refund effect
      // sends the "refunded" e-mail once the refund went through. v3 and concierge children: e-mail only.
      effects = refundEndsAtStart(order)
        ? [{ type: 'email', kind: CANDIDATE_REQUIREMENTS_EXPIRED_EMAIL_KIND }]
        : [{ type: 'refund', reason: CANDIDATE_REQUIREMENTS_EXPIRED_REASON, notify: CANDIDATE_REQUIREMENTS_EXPIRED_REFUNDED_EMAIL_KIND }];
      break;
    }
    case 'posting_closed': {
      if (!['drafting', 'regenerating', 'owner_review', 'candidate_review', 'submitting'].includes(state)) {
        return ignore('not_open');
      }
      // The posting's own word (its page, its ATS, the employer's e-mail), or null for a reading of ours.
      const closure = nativeClosureOf(event, nowMs);
      // Owner decisions 2026-11-11 (Terms 6.5): withdrawn by the employer while this round waited for the
      // candidate's documents or answers, or, for an order under the Terms that refund nothing once the process
      // started (refundEndsAtStart: «il rimborso non è mai consentito una volta che il processo è stato
      // avviato»), whenever it closed: every state this event accepts comes after the start. Withdrawn and
      // archived, the candidate told, nothing refunded.
      const noRefund = refundEndsAtStart(order);
      if (closure && closesWithoutRefund(current, order) && !sendMayHaveLeft) {
        effects = withdrawForEmployer(next, closure, nowMs);
        break;
      }
      // The employer's e-mail alone settles nothing else: the runner reads the posting itself before a send.
      if (closure?.source === 'employer_mail') return ignore('mail_closure_not_waited');
      if (closure) next.postingClosure = closure;
      next.state = 'owner_takeover';
      next.deadlineAt = null;
      next.reminderAt = null;
      next.heldBy = ['posting_closed'];
      // Owner decision 2026-11-11: after the start nothing is refunded by itself. Only a reading of ours (no
      // native proof) or a send that may have left gets here: nothing to withdraw on that, so Valerie decides.
      if (noRefund) {
        effects = [{ type: 'email', kind: 'owner_takeover', reason: 'posting_closed_after_start' }];
        break;
      }
      // Terms 6.5 (owner decision 2026-10-08): an ad that closes while the application waits for documents
      // or answers only the candidate can give is not refunded. The robot cannot tell when the ad closed,
      // only that this round waited for the candidate: it refunds nothing by itself, and Valerie decides
      // and writes to them. For every order, with no day from which it holds (the owner's second word that
      // day: the Terms name none); she can still refund from the queue an ad that was closed before the wait.
      if (waitedForCandidate(current)) {
        effects = [{ type: 'email', kind: 'owner_takeover', reason: 'posting_closed_waited' }];
        break;
      }
      // An order under the Terms before 2026-11-11 (a mandate v1/v2, or none). Owner decision 2026-09-30: the
      // refund the welcome e-mail promised then is "the ad closed before we could send it" — so it is automatic.
      // The candidate's "we refunded you" e-mail is sent by the refund effect
      // itself, only once the refund went through (retried if it fails).
      effects = [
        { type: 'refund', reason: 'posting_closed', notify: 'candidate_posting_closed' },
        { type: 'email', kind: 'owner_takeover', reason: 'posting_closed' },
      ];
      break;
    }
    case 'posting_closure_recorded':
      // An order stopped for a closed ad before the owner decision of 2026-11-11, with the posting's proof
      // recorded since (employerWithdrawalPending): closed now as posting_closed would close it today.
      if (!employerWithdrawalPending(current, order)) return ignore('no_recorded_withdrawal');
      if (sendMayHaveLeft) return ignore('send_may_have_left');
      effects = withdrawForEmployer(next, current.postingClosure, nowMs);
      break;
    case 'candidate_approve':
      if (state !== 'candidate_review') return ignore('not_candidate_review');
      if (flags.owner.includes('postal_submission_missing')) {
        effects = enterOwnerReview(next, flags, nowMs);
        break;
      }
      if (candidateHolds(flags).length) return { flow: current, effects: [], ignored: 'questions_open' };
      effects = isPostalSubmission(flow)
        ? enterReadyPostalHandoff()
        : enterSubmitting(next, 'candidate_approved');
      break;
    case 'candidate_answers':
      if (state !== 'candidate_review' && state !== 'needs_candidate_action') return ignore('not_waiting_for_candidate');
      if (state === 'needs_candidate_action') {
        if (flags.owner.includes('postal_submission_missing')) {
          effects = enterOwnerReview(next, flags, nowMs);
          break;
        }
        if (candidateHolds(flags).length) return { flow: { ...current }, effects: [], ignored: 'questions_open' };
        effects = isPostalSubmission(flow)
          ? enterReadyPostalHandoff()
          : enterSubmitting(next, 'candidate_answered');
        break;
      }
      effects = enterCandidateReview(next, flags, nowMs, { resend: false, keepDeadline: Number(flow?.deadlineAt) || null });
      break;
    case 'owner_update_candidate_requests':
      if (state !== 'candidate_review') return ignore('not_candidate_review');
      // The owner has changed the protected page's document checklist or
      // postal instructions while the candidate was already reviewing it.
      // Recompute holds from the new configuration and send the same review
      // link again; keep any live deadline instead of extending it.
      effects = enterCandidateReview(next, flags, nowMs, { resend: true, keepDeadline: Number(flow?.deadlineAt) || null });
      break;
    case 'candidate_reject': {
      if (state !== 'candidate_review') return ignore('not_candidate_review');
      // Whole: the endpoint refuses a text over its limit and says so (assistedApplicationReview.js), nothing is cut here.
      const feedback = String(event.feedback || '').trim();
      next.feedback = [...current.feedback, { round: current.round, at: nowMs, text: feedback }];
      // The owner reads it too (1 January 2027): candidates use this field to say they are stuck (a file that does
      // not upload), and a new draft alone does not answer them. The words are read from the flow when the e-mail is built.
      const ownerNotice = { type: 'email', kind: 'owner_candidate_feedback', feedbackRound: current.round };
      // The third draft the candidate was shown, whatever its number (roundsShown).
      if (current.shownRounds.length >= MAX_REVIEW_ROUNDS) {
        next.state = 'owner_takeover';
        next.heldBy = ['max_rounds'];
        effects = [{ type: 'email', kind: 'owner_takeover', reason: 'max_rounds' }, ownerNotice];
        break;
      }
      next.state = 'regenerating';
      next.round = current.round + 1;
      next.deadlineAt = null;
      next.reminderAt = null;
      next.heldBy = [];
      effects = [{ type: 'dispatch', mode: 'draft', reason: 'candidate_feedback' }, ownerNotice];
      break;
    }
    case 'submit_succeeded':
      if (state !== 'submitting') return ignore('not_submitting');
      next.factRepairAttempts = 0;
      next.state = 'submitted';
      // Sent, but the form had no place for a file the candidate gave: the owner sends it, it is never left unsaid.
      effects = [{ type: 'mark_submitted' }, ...(event.documentsLeft > 0 ? [{ type: 'email', kind: 'owner_documents_left', count: event.documentsLeft }] : [])];
      break;
    case 'submit_acknowledged':
      // career-ops apply.md: an application is sent on the success page OR
      // the confirmation e-mail. The employer's acknowledgement (or reply) on
      // the alias settles a send of unknown outcome, while the run is still
      // out or once Valerie holds it; the caller checked the submission guard.
      // An unconfirmed hold also covers the portal's «history uncertain» / «already applied» stops and a standing ambiguity marker.
      if (state !== 'submitting' && !(state === 'owner_takeover' && (current.heldBy.some((held) => AMBIGUOUS_SUBMIT_HOLDS.has(held)) || sendOutcomeUnconfirmed(current)))) {
        return ignore('not_ambiguous_submit');
      }
      next.state = 'submitted';
      next.deadlineAt = null;
      next.reminderAt = null;
      next.heldBy = [];
      effects = [{ type: 'mark_submitted' }];
      break;
    case 'submit_needs_candidate': {
      if (state !== 'submitting') return ignore('not_submitting');
      if (paperOnlyWithoutPostal(draft, flow)) return ignore('postal_submission_missing');
      // Portal adapters return question IDs as strings; submit.mjs returns
      // objects with an `id`. Normalize both shapes before persisting the hold.
      const rawQuestions = Array.isArray(event.questions) ? event.questions : [];
      const rawDetails = Array.isArray(event.questionDetails) ? event.questionDetails : [];
      const eventQuestionsById = new Map([...rawQuestions, ...rawDetails].map(questionDescriptor).filter(Boolean).map((question) => [question.id, question]));
      const draftQuestionsById = new Map((draft?.questions || []).filter((question) => question?.id).map((question) => [String(question.id), question]));
      const questionForEventId = (id) => {
        const persisted = draftQuestionsById.get(id);
        const reported = eventQuestionsById.get(id);
        if (!persisted) return reported || { id };
        if (!reported) return persisted;
        return {
          ...persisted,
          ...reported,
          source: persisted.source === 'portal' || reported.source === 'portal'
            ? 'portal'
            : reported.source || persisted.source,
        };
      };
      const reportedQuestionIds = [...new Set([...rawQuestions, ...rawDetails].map((question) => {
        const id = typeof question === 'string' ? question : question?.id;
        return typeof id === 'string' || typeof id === 'number' ? String(id).trim() : '';
      }).filter(Boolean))];
      const captchaQuestionIds = reportedQuestionIds.filter((id) => isCaptchaQuestion(questionForEventId(id)));
      const questionIds = reportedQuestionIds.filter((id) => {
        // A matcher prompt is a job-fit proposal, not proof that the portal asked for that field.
        // A native portal descriptor always wins, including when its generated id collides.
        // A CAPTCHA challenge is never a candidate-answered question.
        const question = questionForEventId(id);
        return !isCaptchaQuestion(question) && !isMatcherExperienceQuestion(question);
      });
      const eventDocuments = Array.isArray(event.documents) ? event.documents : [];
      recordCandidateRequestTelemetry(next, event.candidateRequestTelemetry);
      const attempts = Number(flow?.dispatch?.attempts) || 1;
      if (captchaQuestionIds.length > 0 && questionIds.length === 0 && eventDocuments.length === 0) {
        effects = [portalTakeover(next, current, { reason: 'captcha' }, nowMs, attempts)];
        break;
      }
      // An unidentifiable question gives the candidate nothing they can act
      // on. Treat it as an unsupported portal stop so the owner can retry
      // after the runner or portal changes, instead of sending a blank request.
      if (questionIds.length === 0 && eventDocuments.length === 0) {
        const onlyMatcherQuestions = reportedQuestionIds.length > 0 && reportedQuestionIds.every((id) => {
          return isMatcherExperienceQuestion(questionForEventId(id));
        });
        if (onlyMatcherQuestions && candidateHolds(flags).length === 0 && roundWasSent(flow, current.round)) {
          if (attempts < 2) {
            effects = enterSubmitting(next, 'non_portal_match_question');
            effects[0].attempts = attempts + 1;
          } else {
            effects = [portalTakeover(next, current, { reason: 'portal_needs_candidate' }, nowMs, attempts)];
          }
          break;
        }
        // Keep the stop visible to the owner, but schedule the same bounded
        // recovery used by an unsupported portal page. In particular, a
        // portal that only exposes a generic form (without the employer or
        // role in its visible fields) must not remain suspended forever.
        effects = [portalTakeover(next, current, { reason: 'portal_needs_candidate' }, nowMs, attempts)];
        break;
      }
      const { platformFacts } = candidateWithEdits({ order, draft, flow: { ...(flow || {}), answers } });
      const unresolvedQuestions = questionIds.filter((id) => {
        const question = questionForEventId(id);
        return !hasAnswer(knownAnswerForQuestion(question, {
          draft,
          answers,
          questionAnswers: flow?.questionAnswers || {},
          candidateAnswerHistory: flow?.candidateAnswerHistory || [],
          facts: platformFacts,
        }));
      });
      // The review page is generated from the draft, not from the runner
      // event. If a live requirement was not persisted into that draft, a
      // candidate-action e-mail would open a page with nothing to answer.
      // Unpredicted fields wait for bounded operator escalation; a candidate
      // is never asked to approve a field the review page cannot show.
      if (!candidateRequestMatchesDraft(flags, unresolvedQuestions, eventDocuments, draft, flow)) {
        const visibleQuestions = new Set((flags.candidate || []).map(String));
        const unpredictedFields = unresolvedQuestions
          .filter((id) => !visibleQuestions.has(id))
          .map((id) => questionForEventId(id));
        if (unpredictedFields.length) {
          Object.assign(next, handleUnresolvedAtsQuestions(next, { missingFields: unpredictedFields }, nowMs));
        } else {
          effects = [portalTakeover(next, current, { reason: 'portal_needs_candidate' }, nowMs, attempts)];
        }
        break;
      }
      const answersAlreadyExist = questionIds.length > 0 && unresolvedQuestions.length === 0;
      if (captchaQuestionIds.length > 0 && answersAlreadyExist && eventDocuments.length === 0) {
        effects = [portalTakeover(next, current, { reason: 'captcha' }, nowMs, attempts)];
        break;
      }
      // A portal can report a validation step as a candidate question even
      // after the runner filled it from an answer already saved in the flow.
      // Retry once without sending an unnecessary candidate-action notice;
      // if the portal still asks, use the delayed portal recovery path below.
      if (
        answersAlreadyExist
        && eventDocuments.length === 0
        && candidateHolds(flags).length === 0
        && roundWasSent(flow, current.round)
        && attempts < 2
      ) {
        effects = enterSubmitting(next, 'existing_candidate_answers');
        effects[0].attempts = attempts + 1;
        break;
      }
      // The answer is known, but the portal still reports the field after the
      // bounded immediate retry. This is a portal automation stop, not a
      // candidate wait: schedule the same delayed recovery used for an
      // unsupported page and never send a request for information we already
      // have from the CV or the answer ledger.
      if (answersAlreadyExist
        && eventDocuments.length === 0
        && candidateHolds(flags).length === 0
        && roundWasSent(flow, current.round)) {
        effects = [portalTakeover(next, current, { reason: 'portal_needs_candidate' }, nowMs, attempts)];
        break;
      }
      next.state = 'needs_candidate_action';
      // Red flags are the authoritative projection used by the review API.
      // Persist all visible open requirements so a legacy event cannot create
      // an empty hold even when it only reported an already-known field.
      next.heldBy = candidateHolds(flags);
      next.heldSince = null;
      waitForCandidate(next, nowMs);
      effects = [{ type: 'email', kind: 'candidate_action_needed' }];
      break;
    }
    case 'submit_failed': {
      if (state !== 'submitting') return ignore('not_submitting');
      if (event.error === 'email_provider_unavailable') {
        effects = [portalTakeover(next, current, { reason: 'email_provider_unavailable' }, nowMs)].filter(Boolean);
        break;
      }
      if (event.error === 'fact_check_not_acknowledged') {
        effects = enterFactRepair(next, current);
        break;
      }
      // Safe to run again: the submission guard (scripts/assisted-application/
      // lib/submit.mjs) replays an application already sent, and one that may
      // have left (after the final click, or an e-mail of unknown outcome)
      // comes back as *_ambiguous, which is never retried.
      const codexReason = codexBrokerInfrastructureFailure(event.error);
      if (codexReason === 'codex_usage_limit') {
        effects = [portalTakeover(next, current, { reason: codexReason }, nowMs)].filter(Boolean);
        break;
      }
      const retry = transientRetry(flow, event, 'submit');
      if (retry) {
        effects = retry;
        break;
      }
      if (codexReason) {
        effects = [portalTakeover(next, current, { reason: codexReason }, nowMs)].filter(Boolean);
        break;
      }
      next.state = 'owner_takeover';
      next.heldBy = [String(event.error || 'submit_failed').slice(0, 80)];
      // The hold changes with the next stop, the doubt does not: kept on the flow until someone confirms the
      // round was NOT sent (owner_retry_submit with confirmedNotSent), so a later account stop cannot hide it.
      if (AMBIGUOUS_SUBMIT_HOLDS.has(String(event.error || ''))) {
        next.ambiguousSubmit = { round: current.round, at: nowMs, error: String(event.error).slice(0, 60) };
      }
      effects = [takeoverEmail(flow, event, 'submit')];
      break;
    }
    default:
      return ignore('unknown_event');
  }
  // A flow held on the regional notice before the mark existed learns it as it moves on: its next run
  // (an automatic or owner retry) already leaves from the Swiss runner.
  if (!requiresSwissEgress(current) && !next.egress && current.heldBy.includes(REGION_UNSUPPORTED_HOLD)) {
    next.egress = swissEgressMark({ round: current.round, nowMs, source: 'region_hold' });
  }
  if (!CANDIDATE_REMINDER_STATES.has(next.state)) {
    next.candidateStaleArchivedAt = null;
  }
  // Every way out of the wait (answers given, a new round, Valerie, a closed ad) ends its reminders, and
  // leaves its mark: an ad found closed later in the round is judged knowing the candidate was awaited.
  if (!waitsForCandidate(next)) {
    if (waitsForCandidate(current) && current.heldSince) next.lastWait = { round: current.round, since: current.heldSince, until: nowMs };
    next.heldSince = null;
    next.heldNudges = 0;
  }
  // Also cover redispatches that bypass enterSubmitting (alias and transient recovery).
  if (effects.some((effect) => effect.type === 'dispatch' && effect.mode === 'submit')
    && paperOnlyWithoutPostal(draft, flow)) return ignore('postal_submission_missing');
  return { flow: withHistory(next, event.type, nowMs), effects };
}
