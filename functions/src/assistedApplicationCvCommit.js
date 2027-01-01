/**
 * A rebuilt tailored CV published with the change that prints it, in one
 * guarded commit. The review page's writers (the photo, the line choices, the
 * candidate's edits and answers: assistedApplicationReview.js) and the
 * owner's answers (assistedApplicationAutomationAdmin.js) share it: every
 * correction of a value the CV prints rebuilds the CV before anything else
 * happens, the submission included (decision 7 of 2026-10-03), because the
 * submission sends the PDF the draft names (scripts/assisted-application/lib/submit.mjs).
 */

import { draftRefFor, flowRefFor } from './assistedApplicationAutomation.js';
import { candidateQuestionAnswerKey, candidateWithEdits, mergeCandidateAnswerHistory, ORDER_QUESTION_ANSWER_EVIDENCE_VERSION, questionsForCandidate, rememberCandidateAnswerHistory, rememberCandidateQuestionAnswers } from './assistedApplicationCandidateEdits.js';
import { answerConfirmationSnapshotsFor, answerOriginsForQuestions, answerQuestionSnapshotQuestion, answerQuestionSnapshotsFor, loadRunnerAnswerContext, orderQuestionAnswerContext, planCandidateAnswerEvidence, rememberOrderQuestionAnswerSnapshots, resolveAnswerCommunicationLocale } from './assistedApplicationAnswerEvidence.js';
import { answerContractRequiredDetails, normalizeAnswerCommunicationLocale } from './assistedApplicationAnswerConfirmation.js';
import { answerRevisionText, candidateEditSnapshot, candidateReviewFlow, candidateVisibleAnswers, sameCandidateEditSnapshot } from './assistedApplicationEditSnapshot.js';
import { ASSISTED_APPLICATIONS_COLLECTION } from './assistedApplicationConstants.js';
import { retentionPurgeDueAt, talentPoolConsentActive } from './assistedApplicationRetention.js';
import { documentFileId } from './assistedApplicationExtraDocuments.js';
import { nextKeptAnswers } from './assistedApplicationKeptAnswers.js';
import { rebuildTailoredCvPdf, supersededPhotoPdf, tailoredCvChanges } from './assistedApplicationTailoredCvPdf.js';

/** A refused commit or rebuild, answered with its status and code (409 changed_meanwhile, 503 storage_unavailable). */
export class CvCommitError extends Error {
  constructor(code, status, details = null) {
    super(code);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/**
 * Objects no document names (a refused request's own, a replaced photo, a
 * superseded PDF), deleted at once. Best effort: a failed delete is logged and
 * never fails the request; the purge of the order's folder is the backstop.
 */
export async function deleteStored(bucket, orderId, keys) {
  if (!bucket) return;
  await Promise.all(keys.filter(Boolean).map(async (key) => {
    try {
      await bucket.file(key).delete({ ignoreNotFound: true });
    } catch (error) {
      console.warn('[assistedApplicationCvCommit] delete failed', orderId, documentFileId(key), String(error?.message || error).slice(0, 120));
    }
  }));
}

export function retentionWriteAllowed(order, nowMs) {
  if (!order || order.retentionPurgingAt != null || order.retentionPurgedAt != null || order.retentionPayloadPurgedAt != null) return false;
  const purgeDueAt = retentionPurgeDueAt(order);
  return talentPoolConsentActive(order) || purgeDueAt == null || nowMs < purgeDueAt;
}

async function candidateAnswerLedgerPatch({ db, getDocument, profileSnapshot, currentOrder, ledger }) {
  const userId = String(ledger?.userId || '').trim();
  // A missing profile may represent account deletion; preserve the order-local answer without recreating it.
  if (!profileSnapshot?.exists || !userId || currentOrder?.userId !== userId
    || !retentionWriteAllowed(currentOrder, Date.now())) return null;
  const communicationLocale = await resolveAnswerCommunicationLocale({ db, order: currentOrder, getDocument });
  if (!communicationLocale || communicationLocale !== ledger.communicationLocale) return null;

  const profile = profileSnapshot.data() || {};
  if (profile.profileDeletedAt != null) return null;
  const update = planCandidateAnswerEvidence({
    questions: ledger.questions,
    changed: ledger.changed,
    confirmedQuestionSnapshots: ledger.confirmedQuestionSnapshots,
    previous: profile.applicationQuestionAnswerEvidence,
    latestWriteAt: Number(profile.applicationQuestionAnswersUpdatedAt) || 0,
    orderId: ledger.orderId,
    order: currentOrder,
    flow: ledger.flow,
    draft: ledger.draft,
    actor: ledger.actor,
    nowMs: ledger.nowMs,
    communicationLocale,
  });
  if (!update.accepted.size) return null;

  const previous = profile.applicationQuestionAnswers;
  const merged = { ...(previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {}) };
  const changedKeys = new Set(ledger.questions
    .filter(question => Object.hasOwn(ledger.changed, question.id))
    .map(candidateQuestionAnswerKey));
  for (const [key, value] of Object.entries(ledger.questionAnswers)) {
    if (!changedKeys.has(key) || !update.accepted.has(key)) continue;
    delete merged[key];
    merged[key] = update.records[key]?.cleared ? '' : value;
  }

  return {
    applicationQuestionAnswers: Object.fromEntries(Object.entries(merged).slice(-80)),
    applicationQuestionAnswerEvidence: update.records,
    applicationQuestionAnswersUpdatedAt: Math.max(Number(profile.applicationQuestionAnswersUpdatedAt) || 0, Date.now()),
  };
}

async function writeCandidateAnswerLedger(transaction, db, profileRef, profileSnapshot, currentOrder, ledger) {
  if (!profileRef || !ledger) return;
  const patch = await candidateAnswerLedgerPatch({ db, getDocument: ref => transaction.get(ref), profileSnapshot, currentOrder, ledger });
  if (patch) transaction.set(profileRef, patch, {
    mergeFields: ['applicationQuestionAnswers', 'applicationQuestionAnswerEvidence', 'applicationQuestionAnswersUpdatedAt'],
  });
}

/**
 * The maps a save of answers writes WHOLE, computed from the flow it read: the answer by question, its proof
 * and its origin. Two saves that overlap (two tabs, a slow check, a double click) would each write the maps
 * without the other's answer, and the first answer, still in `answers`, would lose the proof that releases
 * its hold. The commit is refused when they changed since the read; the review endpoint then reads again
 * and saves on top (assistedApplicationReview.js).
 */
const WHOLE_ANSWER_MAPS = ['questionAnswers', 'questionAnswerSnapshots', 'questionAnswerSnapshotIds', 'questionAnswerCompatibility',
  'questionAnswerConfirmationHashes', 'questionAnswerSources', 'orderQuestionAnswersEvidenceVersion', 'answerSuggestionDismissals'];

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value ?? null;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}

function sameAnswerMaps(left, right) {
  const maps = (flow) => JSON.stringify(WHOLE_ANSWER_MAPS.map((field) => stableValue(flow?.[field])));
  return maps(left) === maps(right);
}

/**
 * The commit of the writers that publish a rebuilt PDF (the photo, the line
 * choices, the candidate's edits and answers, the owner's answers): the flow
 * fields and the draft fields in one transaction, and only while what the
 * request built from is still there: the flow still in the state the request
 * read, this round, the same photo, the same PDFs and, for an edit, no other
 * edit saved meanwhile (an edit writes the e-mail, the letter and the
 * per-round texts whole: as it loaded them, plus its change).
 * Written as two merges built from the request's own snapshot, two
 * overlapping requests (two tabs, a request still running after a reload) or
 * a failure between the writes could leave `flow.photo` null beside a `pdfKey`
 * whose PDF carries the photo, the PDF chooseCv then sends.
 *
 * Refused: the objects the request stored (`created`) are deleted and the
 * page gets a 409 it answers by reloading. A transaction that throws may still
 * have committed: its objects are left to the purge, never deleted under a key
 * a document may name.
 * @param {object} input flow, draft: what the request loaded and built from;
 *   state: the flow state the request read (the review page's writers: candidate_review);
 *   edits: a candidate edit, built also on the letter PDF and the texts of the draft
 */
async function answerSnapshotGuardMatches({ db, transaction, orderId, order, flow, draft, profileRecord, guard }) {
  if (!guard) return true;
  if (Number(guard.draftRound) > 0 && Number(draft?.round) !== Number(guard.draftRound)) return false;
  // An answer another save changed since this request read it is never overwritten: the stored value
  // must still be the one read, or already the one this request writes (the same save retried).
  const storedAnswers = guard.storedAnswers && typeof guard.storedAnswers === 'object' && !Array.isArray(guard.storedAnswers)
    ? guard.storedAnswers : {};
  // The candidate's runner context, read inside this transaction: the projection the page and the
  // save compared (candidateVisibleAnswers) is rebuilt from it, and so is the candidate's contract below.
  const runner = guard.actor === 'candidate' || Object.keys(storedAnswers).length
    ? await loadRunnerAnswerContext({ db, orderId, order, flow, draft, nowMs: guard.nowMs, profileRecord,
      getDocument: ref => transaction.get(ref) })
    : null;
  const storedNow = Object.keys(storedAnswers).length
    ? candidateVisibleAnswers({ orderId, order, flow, draft, runnerContext: runner, nowMs: guard.nowMs }) : {};
  for (const [id, expected] of Object.entries(storedAnswers)) {
    const now = answerRevisionText(storedNow[id]);
    if (now !== expected?.before && now !== expected?.after) return false;
  }
  const answerIds = Array.isArray(guard.answerIds) ? guard.answerIds : [];
  const guardOrigins = guard.answerOrigins && typeof guard.answerOrigins === 'object' && !Array.isArray(guard.answerOrigins)
    ? guard.answerOrigins : {};
  const resolvedLocale = await resolveAnswerCommunicationLocale({ db, order, getDocument: ref => transaction.get(ref) });
  const communicationLocale = resolvedLocale || normalizeAnswerCommunicationLocale(order?.locale) || 'it';
  const guardedLocale = normalizeAnswerCommunicationLocale(guard.communicationLocale);
  if (guardedLocale && communicationLocale !== guardedLocale) return false;
  let currentFlow;
  if (guard.actor === 'candidate') {
    const displayLegacyAnswers = runner.retained
      && flow?.orderQuestionAnswersEvidenceVersion !== ORDER_QUESTION_ANSWER_EVIDENCE_VERSION;
    currentFlow = runner.retained ? { ...runner.flow,
      answers: { ...(displayLegacyAnswers ? flow?.answers || {} : {}), ...(runner.flow?.answers || {}) },
      questionAnswers: { ...(displayLegacyAnswers ? flow?.questionAnswers || {} : {}), ...(runner.flow?.questionAnswers || {}) },
    } : runner.flow;
    if (runner.retained) currentFlow.answerOrigins = {
      ...answerOriginsForQuestions({
        questions: Array.isArray(draft?.questions) ? draft.questions : [], answers: candidateWithEdits({ order, draft, flow: currentFlow }).answers,
        answerEvidence: runner.answerEvidence, flow: currentFlow,
      }),
      ...guardOrigins,
    };
  } else {
    const local = orderQuestionAnswerContext({ orderId, order, flow, draft, nowMs: guard.nowMs });
    currentFlow = { ...flow, answers: local.answers, questionAnswers: local.orderAnswers,
      answerOrigins: { ...(flow?.answerOrigins && typeof flow.answerOrigins === 'object' && !Array.isArray(flow.answerOrigins) ? flow.answerOrigins : {}), ...guardOrigins } };
  }
  const candidate = candidateWithEdits({ order, draft, flow: currentFlow });
  const questions = questionsForCandidate(draft?.questions, candidate.profile, candidate.answers, currentFlow.questionAnswers, draft)
    .filter(question => answerIds.includes(question?.id));
  const current = answerConfirmationSnapshotsFor({ userId: order?.userId, orderId, order, flow: currentFlow, questions, draft,
    sourceKind: guard.actor === 'candidate' ? 'direct_user' : 'owner_attested', communicationLocale, nowMs: guard.nowMs });
  return answerIds.every(id => current[id] && guard.snapshots?.[id] === current[id]);
}

async function editSnapshotGuardMatches({ db, transaction, orderId, order, flow, draft, profileRecord, guard }) {
  if (!guard) return true;
  if (!order?.userId || order.userId !== guard.userId) return false;
  const resolvedLocale = await resolveAnswerCommunicationLocale({ db, order, getDocument: ref => transaction.get(ref) });
  const communicationLocale = resolvedLocale || normalizeAnswerCommunicationLocale(order?.locale) || 'it';
  if (communicationLocale !== normalizeAnswerCommunicationLocale(guard.communicationLocale)) return false;

  const runnerContext = draft?.questions?.length
    ? await loadRunnerAnswerContext({ db, orderId, order, flow, draft, nowMs: guard.nowMs, profileRecord,
      getDocument: ref => transaction.get(ref) })
    : { retained: true, flow };
  const reviewFlow = candidateReviewFlow(flow, runnerContext);
  const currentSnapshot = candidateEditSnapshot({ secret: guard.reviewSecret, orderId, order, flow: reviewFlow, draft,
    communicationLocale, nowMs: guard.nowMs });
  return sameCandidateEditSnapshot(currentSnapshot, guard.snapshot);
}

export async function commitRebuild({ db, bucket, orderId, flow, draft, state = 'candidate_review', edits = false, created = [], flowPatch = null, draftPatch, answerSnapshotGuard = null, editSnapshotGuard = null, replaceAnswerMaps = false, storedFlow = null, keptAnswers = null, candidateAnswerLedger = null, nowMs }) {
  const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  const flowRef = flowRefFor(db, orderId);
  const draftRef = draftRefFor(db, orderId);
  const profileRef = candidateAnswerLedger?.userId
    ? db.collection('user_cv_profiles').doc(candidateAnswerLedger.userId) : null;
  const editProfileRef = editSnapshotGuard?.userId
    ? db.collection('user_cv_profiles').doc(editSnapshotGuard.userId) : null;
  const transactionProfileRef = profileRef || editProfileRef;
  const same = (left, right) => (left || null) === (right || null);
  const committed = await db.runTransaction(async (transaction) => {
    const [orderSnapshot, flowSnapshot, draftSnapshot, profileSnapshot] = await Promise.all([
      transaction.get(orderRef), transaction.get(flowRef), transaction.get(draftRef),
      transactionProfileRef ? transaction.get(transactionProfileRef) : Promise.resolve(null),
    ]);
    if (!orderSnapshot.exists || !retentionWriteAllowed(orderSnapshot.data(), Date.now())) return false;
    const current = { flow: flowSnapshot.data() || {}, draft: draftSnapshot.data() || {} };
    const unchanged = current.flow.state === state
      && Number(current.flow.round || 1) === Number(flow.round || 1)
      && (!replaceAnswerMaps || sameAnswerMaps(current.flow, storedFlow || flow))
      && await answerSnapshotGuardMatches({ db, transaction, orderId, order: orderSnapshot.data() || {}, flow: current.flow, draft: current.draft,
        profileRecord: profileSnapshot?.data() || {}, guard: answerSnapshotGuard })
      && await editSnapshotGuardMatches({ db, transaction, orderId, order: orderSnapshot.data() || {}, flow: current.flow, draft: current.draft,
        profileRecord: profileSnapshot?.data() || {}, guard: editSnapshotGuard })
      && same(current.flow.photo?.key, flow.photo?.key)
      && same(current.draft.tailoredCv?.pdfKey, draft.tailoredCv?.pdfKey)
      && (!edits || (same(current.draft.coverLetterPdfKey, draft.coverLetterPdfKey) && same(current.draft.candidateEditedAt, draft.candidateEditedAt)));
    if (!unchanged) return false;
    await writeCandidateAnswerLedger(transaction, db, profileRef, profileSnapshot, orderSnapshot.data(), candidateAnswerLedger);
    const committedFlowPatch = flowPatch && Array.isArray(flowPatch.candidateAnswerHistory)
      ? { ...flowPatch, candidateAnswerHistory: mergeCandidateAnswerHistory(current.flow.candidateAnswerHistory, flowPatch.candidateAnswerHistory) }
      : flowPatch;
    if (committedFlowPatch && replaceAnswerMaps) {
      const { answers, ...answerMaps } = committedFlowPatch;
      if (answers !== undefined) transaction.set(flowRef, { answers, updatedAt: nowMs }, { merge: true });
      if (Object.keys(answerMaps).length) transaction.set(flowRef, answerMaps, { mergeFields: Object.keys(answerMaps) });
    } else if (committedFlowPatch) transaction.set(flowRef, { ...committedFlowPatch, updatedAt: nowMs }, { merge: true });
    if (keptAnswers) {
      transaction.set(flowRef, { keptAnswers: nextKeptAnswers(current.flow.keptAnswers, keptAnswers).map }, { mergeFields: ['keptAnswers'] });
    }
    transaction.set(draftRef, draftPatch, { merge: true });
    return true;
  });
  if (committed) return true;
  await deleteStored(bucket, orderId, created);
  throw new CvCommitError('changed_meanwhile', 409);
}

/**
 * The tailored CV rebuilt for a writer that commits with commitRebuild. The
 * photo the request loaded can be gone before the rebuild reads it: taken back
 * or replaced by another request, which deletes it after its own commit. That
 * is the commit's refusal met earlier (what the request stored so far,
 * `created`, deleted; the 409 the page answers by reloading), not a 500.
 * The photo upload needs none: it reads only the photo it has just stored, a
 * key no other request knows, or no photo at all.
 */
export async function rebuildCvToCommit({ created = [], ...input }) {
  try {
    return await rebuildTailoredCvPdf(input);
  } catch (error) {
    // Storage answers 404 for the photo that is no longer there.
    if (error?.code !== 404 || !input.flow?.photo?.key) throw error;
    await deleteStored(input.bucket, input.orderId, created);
    throw new CvCommitError('changed_meanwhile', 409);
  }
}

/**
 * Answers (the candidate's or the owner's) saved with the tailored CV they
 * print: rebuilt and committed together, before any flow event can dispatch
 * the submission (decision 7). Only the request's own keys are written. A
 * submitted or failed flow keeps its PDF (the record of what left); a
 * renderer or a Storage that fails saves nothing; no bucket, no answers.
 * @param {object} input storedFlow: the flow as read from Firestore when `flow` is a projection of it;
 *   keptAnswers: what the save could not take and which kept texts it settles (assistedApplicationKeptAnswers.js)
 * @returns {Promise<{rebuilt:boolean}>}
 */
export async function saveAnswersWithCv({ db, bucket, orderId, order, flow, draft, answers, answerQuestionSnapshots = {}, answerSnapshotQuestions = null,
  answerSuggestionDismissals = null, confirmedAnswerOrigins = {}, nowMs, answerActor = null, communicationLocale: requestedCommunicationLocale = null, requireAnswerContracts = false,
  readAnswers = null, storedFlow = flow, keptAnswers = null }) {
  const communicationLocale = normalizeAnswerCommunicationLocale(requestedCommunicationLocale)
    || normalizeAnswerCommunicationLocale(order?.locale)
    || await resolveAnswerCommunicationLocale({ db, order }) || 'it';
  const mergedAnswers = { ...(flow.answers || {}), ...answers };
  const orderContext = orderQuestionAnswerContext({ orderId, order, flow, draft, nowMs });
  const localQuestionDescriptors = Array.isArray(answerSnapshotQuestions) ? answerSnapshotQuestions
    : (draft?.questions || []).map(question => answerQuestionSnapshotQuestion({ question, draft }));
  const candidateAnswerHistory = rememberCandidateAnswerHistory({ previous: flow?.candidateAnswerHistory,
    questions: localQuestionDescriptors, changed: answers, round: Number(flow?.round) || 1, confirmedAt: nowMs, actor: answerActor });
  const currentQuestionSnapshots = answerQuestionSnapshotsFor({ orderId, questions: localQuestionDescriptors, draft, nowMs });
  const answerSourceKind = answerActor === 'candidate' ? 'direct_user' : answerActor === 'owner' ? 'owner_attested' : 'unknown';
  const currentConfirmationSnapshots = answerConfirmationSnapshotsFor({ userId: order?.userId, orderId, order, flow,
    questions: localQuestionDescriptors, draft, sourceKind: answerSourceKind, communicationLocale, nowMs });
  if (Object.keys(answers || {}).some(id => !currentConfirmationSnapshots[id] || answerQuestionSnapshots[id] !== currentConfirmationSnapshots[id])) {
    throw new CvCommitError(requireAnswerContracts ? 'answer_contract_required' : 'changed_meanwhile', 409,
      requireAnswerContracts ? answerContractRequiredDetails : null);
  }
  const confirmedQuestionSnapshots = Object.fromEntries(Object.entries(answers || {}).flatMap(([id]) =>
    answerQuestionSnapshots[id] && answerQuestionSnapshots[id] === currentConfirmationSnapshots[id] && currentQuestionSnapshots[id]
      ? [[id, currentQuestionSnapshots[id]]] : []));
  const evidenceQuestionSnapshots = currentConfirmationSnapshots;
  // The stored values this request read (the review page's), rechecked inside the commit transaction.
  const storedAnswerGuard = readAnswers && typeof readAnswers === 'object' && !Array.isArray(readAnswers)
    ? Object.fromEntries(Object.keys(answers || {}).map(id => [id, { before: answerRevisionText(readAnswers[id]), after: answerRevisionText(answers[id]) }]))
    : null;
  const sourceQuestionSnapshotGuard = evidenceQuestionSnapshots;
  const previousOrderAnswers = orderContext.orderAnswers;
  const orderAnswerValues = { ...orderContext.answers, ...answers };
  const questionAnswers = rememberCandidateQuestionAnswers({
    questions: localQuestionDescriptors,
    answers: orderAnswerValues,
    previous: previousOrderAnswers,
    changed: answers,
  });
  const answerProvenanceFlow = { ...flow, answerOrigins: confirmedAnswerOrigins };
  const questionAnswerSnapshots = rememberOrderQuestionAnswerSnapshots({ orderId, order, flow: answerProvenanceFlow, questions: localQuestionDescriptors, draft,
    answers: orderAnswerValues, changed: answers, questionAnswers, previous: orderContext.questionAnswerSnapshots,
    previousAnswers: orderContext.orderAnswers, previousAnswerValues: orderContext.answers,
    previousQuestionIds: orderContext.questionAnswerSnapshotIds, previousCompatibility: orderContext.questionAnswerCompatibility,
    previousConfirmations: orderContext.questionAnswerConfirmationHashes, previousSources: orderContext.questionAnswerSources,
    confirmed: confirmedQuestionSnapshots, sourceKind: answerSourceKind, nowMs });
  // A legacy/v2 flow becomes trusted only after this write produced at least one
  // new, confirmation-guarded snapshot. Existing legacy maps remain ignored.
  const orderQuestionAnswersEvidenceVersion = ['candidate', 'owner'].includes(answerActor)
    && Object.keys(questionAnswerSnapshots.snapshots).length > 0
      ? ORDER_QUESTION_ANSWER_EVIDENCE_VERSION : null;
  const nextFlow = { ...flow, answers: mergedAnswers, candidateAnswerHistory, questionAnswers, questionAnswerSnapshots: questionAnswerSnapshots.snapshots,
    questionAnswerSnapshotIds: questionAnswerSnapshots.questionIds, questionAnswerCompatibility: questionAnswerSnapshots.compatibility,
    questionAnswerConfirmationHashes: questionAnswerSnapshots.confirmations,
    questionAnswerSources: questionAnswerSnapshots.sources,
    orderQuestionAnswersEvidenceVersion };
  const ledgerFlow = { ...answerProvenanceFlow, questionAnswerSources: questionAnswerSnapshots.sources };
  const ledgerConfirmationSnapshots = answerConfirmationSnapshotsFor({ userId: order?.userId, orderId, order,
    flow: ledgerFlow, questions: localQuestionDescriptors, draft, sourceKind: answerSourceKind, communicationLocale, nowMs });
  const answerUserId = String(order?.userId || '').trim();
  const candidateAnswerLedger = answerUserId && Object.keys(questionAnswers).length
    && Number(draft?.round) === Number(flow.round || 1)
      ? { userId: answerUserId, orderId, questions: localQuestionDescriptors, changed: answers,
      confirmedQuestionSnapshots: ledgerConfirmationSnapshots, questionAnswers,
      flow: ledgerFlow, draft: draft || {}, communicationLocale,
      actor: answerActor, nowMs }
    : null;
  const live = Boolean(draft) && Number(draft.round) === Number(flow.round || 1) && !['submitted', 'failed'].includes(flow.state);
  if (!live || !tailoredCvChanges({ order, draft, flow, nextFlow })) {
    const flowRef = flowRefFor(db, orderId);
    const draftRef = draftRefFor(db, orderId);
    const profileRef = candidateAnswerLedger
      ? db.collection('user_cv_profiles').doc(candidateAnswerLedger.userId) : null;
    const committed = await db.runTransaction(async transaction => {
      const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
      const [currentOrder, currentFlow, currentDraft, profileSnapshot] = await Promise.all([
        transaction.get(orderRef), transaction.get(flowRef), transaction.get(draftRef),
        profileRef ? transaction.get(profileRef) : Promise.resolve(null),
      ]);
      if (!currentOrder.exists || !retentionWriteAllowed(currentOrder.data(), Date.now())
        || !currentFlow.exists || currentFlow.data()?.state !== flow.state
        || Number(currentFlow.data()?.round || 1) !== Number(flow.round || 1)
        || !sameAnswerMaps(currentFlow.data(), storedFlow)
        || !await answerSnapshotGuardMatches({ db, transaction, orderId, order: currentOrder.data() || {}, flow: currentFlow.data() || {}, draft: currentDraft.data() || {},
          profileRecord: profileSnapshot?.data() || {},
          guard: { answerIds: Object.keys(sourceQuestionSnapshotGuard), snapshots: sourceQuestionSnapshotGuard, storedAnswers: storedAnswerGuard,
            answerOrigins: confirmedAnswerOrigins, draftRound: Number(draft?.round) || 1, actor: answerActor, nowMs, communicationLocale } })) return false;
      await writeCandidateAnswerLedger(transaction, db, profileRef, profileSnapshot, currentOrder.data(), candidateAnswerLedger);
      const committedCandidateAnswerHistory = rememberCandidateAnswerHistory({ previous: currentFlow.data()?.candidateAnswerHistory,
        questions: localQuestionDescriptors, changed: answers, round: Number(currentFlow.data()?.round) || 1,
        confirmedAt: nowMs, actor: answerActor });
      transaction.set(flowRef, {
        answers,
        candidateAnswerHistory: committedCandidateAnswerHistory,
        ...(answerSuggestionDismissals ? { answerSuggestionDismissals } : {}),
        updatedAt: nowMs,
      }, { merge: true });
      transaction.set(flowRef, { questionAnswers, questionAnswerSnapshots: questionAnswerSnapshots.snapshots,
        questionAnswerSnapshotIds: questionAnswerSnapshots.questionIds, questionAnswerCompatibility: questionAnswerSnapshots.compatibility,
        questionAnswerConfirmationHashes: questionAnswerSnapshots.confirmations,
        questionAnswerSources: questionAnswerSnapshots.sources,
        orderQuestionAnswersEvidenceVersion }, { mergeFields: ['questionAnswers', 'questionAnswerSnapshots', 'questionAnswerSnapshotIds',
        'questionAnswerCompatibility', 'questionAnswerConfirmationHashes', 'questionAnswerSources', 'orderQuestionAnswersEvidenceVersion'] });
      if (keptAnswers) {
        transaction.set(flowRef, { keptAnswers: nextKeptAnswers(currentFlow.data()?.keptAnswers, keptAnswers).map }, { mergeFields: ['keptAnswers'] });
      }
      return true;
    });
    if (!committed) throw new CvCommitError('changed_meanwhile', 409);
    return { rebuilt: false };
  }
  if (!bucket) throw new CvCommitError('storage_unavailable', 503);
  const rebuilt = await rebuildCvToCommit({ bucket, order, orderId, draft, flow: nextFlow, nowMs });
  const rebuildCommitted = await commitRebuild({
    db, bucket, orderId, flow, draft, state: flow.state, nowMs, created: [rebuilt.pdfKey],
    flowPatch: { answers, candidateAnswerHistory, questionAnswers, questionAnswerSnapshots: questionAnswerSnapshots.snapshots,
      questionAnswerSnapshotIds: questionAnswerSnapshots.questionIds, questionAnswerCompatibility: questionAnswerSnapshots.compatibility,
      questionAnswerConfirmationHashes: questionAnswerSnapshots.confirmations,
      questionAnswerSources: questionAnswerSnapshots.sources,
      orderQuestionAnswersEvidenceVersion,
      ...(answerSuggestionDismissals ? { answerSuggestionDismissals } : {}) },
    replaceAnswerMaps: true, storedFlow, keptAnswers,
    answerSnapshotGuard: { answerIds: Object.keys(sourceQuestionSnapshotGuard), snapshots: sourceQuestionSnapshotGuard, storedAnswers: storedAnswerGuard,
      answerOrigins: confirmedAnswerOrigins, draftRound: Number(draft?.round) || 1, actor: answerActor, nowMs, communicationLocale },
    candidateAnswerLedger,
    draftPatch: { tailoredCv: { pdfKey: rebuilt.pdfKey, renderer: rebuilt.renderer, photo: rebuilt.photo, size: rebuilt.size } },
  });
  if (rebuildCommitted === false) {
    await deleteStored(bucket, orderId, [rebuilt.pdfKey]);
    throw new CvCommitError('changed_meanwhile', 409);
  }
  await deleteStored(bucket, orderId, [supersededPhotoPdf(draft)]);
  return { rebuilt: true };
}
