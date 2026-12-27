/** Only fresh, uniquely observed native contracts may retire a legacy portal hold. */
import { createHash } from 'node:crypto';
import { hasAssistedApplicationConsent, canStartAssistedApplicationWork } from '../../../../functions/src/assistedApplicationConstants.js';
import { retentionPurgeDueAt, talentPoolConsentActive } from '../../../../functions/src/assistedApplicationRetention.js';
import { candidateAnswerHistoryRecordForQuestionId, candidateAnswerProjectionDiagnostics, candidateAnswersForQuestions, candidateWithEdits, ORDER_QUESTION_ANSWER_EVIDENCE_VERSION } from '../../../../functions/src/assistedApplicationCandidateEdits.js';
import { roundWasSent, transition } from '../../../../functions/src/assistedApplicationFlow.js';
import { validateAnswer } from '../../../../functions/src/lib/answerRules.js';
import { isUnknownAnswer } from '../../../../functions/src/lib/unknownAnswer.js';
import { isFetchablePublicUrl } from '../../../../functions/src/assistedApplicationAiJob.js';
import { portalAnswerForApplication } from './question-key.mjs';
import { portalRequirementsFromMissingRequired, preferredCvFields } from './portal.mjs';
import { operationalAnswerForOption, operationalQuestionTopic } from '../../../../functions/src/assistedApplicationOperationalAnswers.js';
import { hasNativeApplicantIdentity } from './native-control-contract.mjs';
import { PORTAL_NATIVE_CONTRACT_VERSION } from '../../../../functions/src/lib/portalNativeContract.js';
import { isUnconfirmedSubmission } from '../../../../functions/src/assistedApplicationSubmissionGuard.js';
import { isPortalNeedsCandidateHold } from '../../../../functions/src/lib/portalStopCodes.js';

// Receipt version follows the answer provenance contract independently of
// the native proof version stored on questions.
export const PORTAL_CONTRACT_RECONCILIATION_VERSION = `${PORTAL_NATIVE_CONTRACT_VERSION}:answer-evidence-v2`;
const text = value => ['string', 'number'].includes(typeof value) ? String(value).normalize('NFC').replace(/\s+/g, ' ').trim() : '';
const hasAnswer = value => text(value).length > 0;
const routingLabels = [
  /^(?:come (?:sono|sei|e|siamo|siete) venut[oaie] a conoscenza (?:di|del|della|dell|di questa|di questo|della nostra|del nostro) (?:lavoro|annuncio(?: di lavoro)?|offerta(?: di lavoro)?|posizione|azienda)|come (?:hai|ha|avete) (?:saputo di|scoperto|trovato|conosciuto) (?:questo |questa |il |la |l |la nostra )?(?:lavoro|annuncio(?: di lavoro)?|offerta(?: di lavoro)?|posizione|azienda)|fonte dell annuncio)$/,
  /^(?:how (?:did|do) (?:you|i) (?:hear|learn|find out) about (?:(?:this|the|our) (?:job|vacancy|position|role|company)|us)|(?:where|how) did you find (?:this|the|our) (?:job|vacancy|position|role)|recruitment source|referral source)$/,
  /^(?:wie (?:haben sie|hast du|bist du|sind sie) (?:von|uber|auf) (?:uns|diese stelle|die stelle|dieses stellenangebot|unser unternehmen|diese position) (?:erfahren|gehort|aufmerksam geworden)|wie (?:haben sie|hast du) (?:diese stelle|diese position|das stellenangebot|dieses stellenangebot) gefunden)$/,
  /^(?:comment (?:avez vous|as tu|ai je) (?:entendu parler de|pris connaissance de|eu connaissance de|decouvert|connu) (?:cette offre(?: d emploi)?|ce poste|cet emploi|notre entreprise|nous)|source de recrutement)$/,
];

/** Only complete operational labels may retire an anonymous-form legacy hold. */
export function relaxablePortalQuestionTopic(question) {
  const variants = [...new Set([question?.applicationQuestion, question?.question].map(text).filter(Boolean))];
  const topics = variants.map(label => {
    const normalized = label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (routingLabels.some(pattern => pattern.test(normalized))) return 'recruitment_source';
    return operationalQuestionTopic({ ...question, question: label, applicationQuestion: '' });
  });
  return topics.length && topics[0] && topics.every(topic => topic === topics[0]) ? topics[0] : null;
}
export const portalContractContextHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const portalContractSourceUrl = draft => { try { return new URL(String(draft?.channel?.applyUrl || draft?.job?.applyUrl || '').trim()).href; } catch { return ''; } };
export const portalContractQuestionKey = question => text(question?.applicationQuestion).toLowerCase();

function ownerPortalQuestionHold(flow) {
  return flow?.state === 'owner_takeover' && flow.heldBy?.length === 1
    && isPortalNeedsCandidateHold(flow.heldBy[0]);
}
function contractWorkerIdle({ flow, execution = {} }, nowMs) {
  if (!flow?.executionId && !Object.keys(execution).length) return true;
  return Boolean(flow?.executionId && execution.id === flow.executionId && execution.state === 'finished'
    && !(Number(execution.lease?.expiresAt) > nowMs) && !(Number(execution.controller?.expiresAt) > nowMs));
}

export function legacyPortalContractEligible({ order, flow, draft, submission = {}, execution = {} }, nowMs) {
  const purgeAt = retentionPurgeDueAt(order);
  const round = Number(flow?.round) || 1;
  const send = submission[`r${round}`];
  const eligibilityFlow = flow?.__answerContextLoaded
    && flow?.orderQuestionAnswersEvidenceVersion !== ORDER_QUESTION_ANSWER_EVIDENCE_VERSION
    ? { ...flow, answers: {}, questionAnswers: flow.questionAnswers || {} } : flow;
  return canStartAssistedApplicationWork(order) && hasAssistedApplicationConsent(order)
    && !order.withdrawnAt && !order.retentionPurgingAt && !order.retentionPurgedAt && !order.retentionPayloadPurgedAt
    && (talentPoolConsentActive(order) || (purgeAt != null && purgeAt > nowMs))
    && !['pending', 'succeeded', 'refunded'].includes(order.refundStatus)
    && !['submitted', 'withdrawn', 'refunded'].includes(order.submissionStatus)
    && ((order.automationState === 'needs_candidate_action' && flow?.state === 'needs_candidate_action')
      || (order.automationState === 'owner_takeover' && ownerPortalQuestionHold(flow)))
    && contractWorkerIdle({ flow, execution }, nowMs)
    && !flow.postingExpiredAt && roundWasSent(flow, round)
    && Number(flow.dispatch?.round) === round
    && Number(draft?.completedAt) > 0 && Number(flow.dispatch?.requestedAt) >= Number(draft.completedAt)
    && draft?.status === 'ready' && Number(draft.round) === round && !draft.sent && !draft.sentAttempt
    && send?.state === 'failed' && send.channel === 'portal' && !isUnconfirmedSubmission(send) && Number(send.releasedAt) > 0
    && !Object.values(submission).some(record => record?.state === 'sent' || record?.state === 'sending'
      || isUnconfirmedSubmission(record))
    && isFetchablePublicUrl(portalContractSourceUrl(draft))
    && (draft.questions || []).some(question => question.source === 'portal' && question.required === true
      && (ownerPortalQuestionHold(flow) || (flow.heldBy || []).includes(`question:${question.id}`)) && relaxablePortalQuestionTopic(question)
      && !hasAnswer(candidateWithEdits({ order, draft, flow: eligibilityFlow }).answers[question.id]));
}

/** Receipt identity changes with a review episode, never with each engine source hash. */
export function portalContractEpisode({ flow, draft }) {
  return portalContractContextHash([PORTAL_CONTRACT_RECONCILIATION_VERSION, flow?.round, portalContractSourceUrl(draft)]);
}

/** Build a metadata-only patch. Any incompatible preserved answer leaves the whole draft unchanged. */
export function revalidatedPortalQuestions(context, proof, nowMs, { previouslyRelaxed = [] } = {}) {
  const { order, flow, draft } = context;
  if (!proof?.complete || !proof.readOnly || !proof.stable || proof.sourceUrl !== portalContractSourceUrl(draft)
    || proof.url !== proof.sourceUrl || !Array.isArray(proof.fields)) return { changed: false, reason: 'proof_unknown' };
  const fields = proof.fields;
  const forms = [...new Set(preferredCvFields(fields).filter(field => field.nativeControlOwned === true && field.nativeLabelOwned === true && field.nativeReferencesComplete === true && field.frame === 0
    && Number.isInteger(field.form) && field.form >= 0).map(field => field.form))];
  if (forms.length !== 1 || !hasNativeApplicantIdentity(fields, forms[0], draft.job?.title || order.jobTitle || '')) {
    return { changed: false, reason: 'application_form_owner_unknown' };
  }
  const trusted = flow?.orderQuestionAnswersEvidenceVersion === ORDER_QUESTION_ANSWER_EVIDENCE_VERSION;
  const ignoreUnattestedAnswers = flow?.__answerContextLoaded && !trusted;
  // The maintenance read marks an untrusted legacy projection so it cannot
  // suppress the question being revalidated. Direct callers still retain the
  // old local answer for compatibility checks and audit-only behavior.
  const recoveryFlow = ignoreUnattestedAnswers
    ? { ...flow, answers: {}, questionAnswers: flow.questionAnswers || {} } : flow;
  const answers = candidateWithEdits({ order, draft, flow: recoveryFlow }).answers;
  // Compatibility checks may inspect an order's old local answers, but the
  // strict execution projection above excludes those raw values while keeping
  // any independently verified candidate evidence.
  const preservedFlow = ignoreUnattestedAnswers
    ? { ...flow, answers: flow.__legacyAnswers || {}, questionAnswers: flow.questionAnswers || {} }
    : flow;
  const preservedAnswers = candidateWithEdits({ order, draft, flow: preservedFlow }).answers;
  const held = new Set(ownerPortalQuestionHold(flow)
    ? (draft.questions || []).filter(question => question.required === true).map(question => question.id)
    : (flow.heldBy || []).map(value => String(value).replace(/^question:/, '')));
  const updated = [];
  const protectedIds = new Set(previouslyRelaxed);
  const questions = (draft.questions || []).map(question => {
    if (question?.source !== 'portal' || !held.has(question.id) || !text(question.applicationQuestion)
      || hasAnswer(answers[question.id]) || protectedIds.has(portalContractQuestionKey(question)) || !relaxablePortalQuestionTopic(question)) return question;
    const matching = fields.filter(field => text(field.label) === text(question.applicationQuestion));
    if (matching.length !== 1) return question;
    const field = matching[0];
    if (field.nativeControlOwned !== true || field.nativeLabelOwned !== true || field.nativeReferencesComplete !== true || fields.filter(other => other.id === field.id).length !== 1 || field.frame !== 0
      || field.form !== forms[0] || ['context', 'section', 'autocomplete'].some(key => text(question[key])
        && text(question[key]) !== text(field[key]))
      || !['text', 'textarea', 'select', 'radio', 'checkbox', 'date'].includes(field.kind)
      || typeof field.required !== 'boolean' || field.invalid
      || (field.required === false && field.explicitlyOptional !== true)) return question;
    // Reuse the normal reduction's type, catalogue and mapping rules. The real
    // required flag is restored below; this clone only reads an optional control.
    // Rebuild the live field contract independently of candidate-derived
    // defaults. A rule-supplied answer such as "Website" must not suppress
    // this metadata update for a previously held native question.
    const result = portalRequirementsFromMissingRequired([{ ...field, required: true }], [{ ...question, fieldId: field.id }], {
      candidateLocale: order?.locale || 'it',
    });
    if (result.unreadableFields?.length || result.questions.length !== 1 || result.documents.length) return question;
    const contract = result.questions[0];
    const next = {
      ...question,
      type: contract.type, options: contract.options, applicationOptions: contract.applicationOptions || [],
      optionMap: contract.optionMap || [], validation: contract.validation, required: field.required,
      portalNativeContract: {
        version: PORTAL_NATIVE_CONTRACT_VERSION, round: Number(draft.round), observedAt: proof.observedAt, url: proof.url,
        fieldId: field.id, nativeControlId: text(field.nativeControlId).slice(0, 200),
        nativeSelectId: text(field.nativeSelectId).slice(0, 200), frame: field.frame, label: field.label, kind: field.kind,
        controlId: text(field.controlId).slice(0, 200), semanticId: text(field.semanticId).slice(0, 200),
        form: field.form, topic: relaxablePortalQuestionTopic(question), requiredEvidence: field.explicitlyOptional ? 'aria-required:false' : 'required',
        context: text(field.context).slice(0, 240), section: text(field.section).slice(0, 240), required: field.required,
      },
    };
    updated.push(question.id);
    return next;
  });
  if (!updated.length) return { changed: false, reason: 'no_unique_unanswered_native_contract' };
  const proposed = { ...draft, questions };
  if (Buffer.byteLength(JSON.stringify(proposed)) > 750_000) return { changed: false, reason: 'native_contract_too_large' };
  const resolverAnswers = (flow?.__answerContextLoaded || trusted) ? flow.questionAnswers || {} : {};
  const storedAnswers = ignoreUnattestedAnswers ? flow.__legacyAnswers || {} : flow.answers || {};
  const answerDiagnostics = candidateAnswerProjectionDiagnostics(questions, {
    answers: storedAnswers, memory: resolverAnswers, history: flow?.candidateAnswerHistory || [], nowMs,
    canExpressAnswer: (question, value) => Boolean(operationalAnswerForOption(question, value)),
  });
  if (answerDiagnostics.incompatibleQuestionIds.length) return { changed: false, reason: 'preserved_answer_incompatible' };
  const projected = candidateAnswersForQuestions(questions, preservedAnswers, resolverAnswers, flow?.candidateAnswerHistory || [], nowMs);
  const rawAnswerSource = ignoreUnattestedAnswers ? flow.__legacyAnswers : flow.answers;
  const rawDirectAnswers = rawAnswerSource && typeof rawAnswerSource === 'object' && !Array.isArray(rawAnswerSource)
    ? rawAnswerSource : {};
  for (const question of questions) {
    if (!Object.hasOwn(rawDirectAnswers, question.id) || !hasAnswer(rawDirectAnswers[question.id])
      || isUnknownAnswer(rawDirectAnswers[question.id])) continue;
    const historyRecord = candidateAnswerHistoryRecordForQuestionId(question, flow?.candidateAnswerHistory || []);
    if (historyRecord === null || historyRecord && historyRecord.status !== 'answered') continue;
    if (!Object.hasOwn(projected, question.id)) return { changed: false, reason: 'preserved_answer_incompatible' };
  }
  const todayIso = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich' }).format(new Date(nowMs));
  for (const question of questions) {
    if (!updated.includes(question.id)) continue;
    const preserved = projected[question.id];
    if (!hasAnswer(preserved)) continue;
    // Judge what the live control would receive; the saved answer stays literal.
    const answer = operationalAnswerForOption(question, preserved) || preserved;
    if (!validateAnswer(String(answer), question, { todayIso }).ok
      || (question.source === 'portal' && !portalAnswerForApplication(question, String(answer)))) {
      return { changed: false, reason: 'preserved_answer_incompatible' };
    }
  }
  const tick = transition(recoveryFlow, { type: 'tick' }, { order, draft: proposed, answers,
    documents: flow.documents || {}, nowMs });
  return { changed: true, questions, updated, queue: tick.effects.some(effect => effect.type === 'dispatch'
    && effect.reason === 'resolved_candidate_answers') };
}
