/**
 * Owner-queue side of the automated assisted application: what Valerie sees
 * (state, clocks, why the flow is held, the full draft with the operator
 * analysis) and what she can do (start, approve — acknowledging warnings —,
 * take over, resume, regenerate, edit the texts, answer on the candidate's
 * behalf). Called by assistedApplicationAdminCore.js behind the verified
 * owner gate.
 */

import { actOnUnpaidWithdrawal } from './assistedApplicationUnpaidWithdrawal.js';
import {
  checkDraftTexts,
  clean,
  cleanBlock,
  letterText,
  parseLetterText,
} from './assistedApplicationAiDraftCore.js';
import { randomUUID } from 'node:crypto';
import { portalRetryDueAt } from './assistedApplicationPortalRetryPolicy.js';
import { draftAutoRetryCountValue, draftRetryDueAt } from './assistedApplicationDraftRetryPolicy.js';
import { rebuildLetterPdf } from './assistedApplicationLetterPdf.js';
import { isPlausibleEmail } from './assistedApplicationAiJob.js';
import { candidateWithEdits, factSourcesNow, formAnswersWithEdits, questionsForCandidate } from './assistedApplicationCandidateEdits.js';
import { withRegisteredCandidateEmail } from './assistedApplicationDocumentIdentity.js';
import { CvCommitError, saveAnswersWithCv } from './assistedApplicationCvCommit.js';
import { keptAnswersForOwner, keptAnswersSettledBy } from './assistedApplicationKeptAnswers.js';
import { MAX_ANSWER_CHARS } from './lib/answerRules.js';
import { answerContractRequiredDetails } from './assistedApplicationAnswerConfirmation.js';
import { answerConfirmationSnapshotsFor, loadRunnerAnswerContext, orderQuestionAnswerContext, resolveAnswerCommunicationLocale } from './assistedApplicationAnswerEvidence.js';
import { isAssistedApplicationCvKey } from './assistedApplicationCvCheck.js';
import { platformAnswerProvenance, withOperationalQuestionAnswers } from './assistedApplicationOperationalAnswers.js';
import { cvChoiceOf, cvToSend } from './assistedApplicationDocxInPlace.js';
import { buildAssistedApplicationEvent } from './assistedApplicationAudit.js';
import { sendOutcomeUnconfirmedFor } from './lib/applicationExistsReconciliation.js';
import { readAmbiguousSendOpen } from './assistedApplicationAmbiguousSend.js';
import { portalAccountsRefFor, portalAccountsSnapshotFor } from './assistedApplicationPortalDeposit.js';
import {
  AUTOMATION_SUBCOLLECTION,
  applyAutomationEvent,
  confirmSentAttempt,
  isAutomationEnabledFor,
  draftRefFor,
  flowRefFor,
  orderRefFor,
  startAutomation,
} from './assistedApplicationAutomation.js';
import { ensureOrderAlias } from './assistedApplicationAlias.js';
import { factCheckTokens, roundWasSent, transition } from './assistedApplicationFlow.js';
import { buildFillKit } from './assistedApplicationFillKit.js';
import { ExtensionAccountError, accountVerificationFor, markExtensionAccountVerified, prepareExtensionAccount } from './assistedApplicationExtensionAccount.js';
import { MAX_FILES_PER_DOCUMENT, MAX_REQUIRED_DOCUMENTS, documentFilesOf, documentIdsOf, extraDocumentsToSend, requiredDocumentsFor, requiredDocumentsOf } from './assistedApplicationExtraDocuments.js';
import { submissionGuard, submissionRefFor } from './assistedApplicationSubmissionGuard.js';
import { decryptJson, runKeyFrom } from './lib/evidenceCrypto.js';
import { followupRefFor } from './assistedApplicationFollowup.js';
import { portalApplicationContractView } from './lib/portalApplicationContract.js';
import { forwardAssistedApplicationInboundByOwner } from './assistedApplicationInbound.js';
import { assignUnmatchedMessage, unmatchedForAdmin } from './assistedApplicationUnmatchedInbox.js';
import { sanitizeRunnerDoctor } from './assistedApplicationSwissRunner.js';
import { recordManualSend } from './assistedApplicationSendLimits.js';
import { sendWaitDueAt } from './assistedApplicationSendWait.js';
import { receivedFilesForOwner } from './assistedApplicationReceivedFiles.js';

export const AUTOMATION_ADMIN_ACTIONS = new Set([
  'automationStart',
  'automationApprove',
  'automationTakeover',
  'automationResume',
  'automationRegenerate',
  'automationRetrySubmit',
  'automationHandoff',
  'automationEditDraft',
  'automationSetAnswers',
  'automationSetRequiredDocuments',
  'automationSetPostalSubmission',
  'automationConfigurePostalPackage',
  'automationRevealAccount',
  'automationFillKit',
  'automationMarkClicked',
  'automationMarkSubmitted',
  'automationSendUnpaidWithdrawal',
  'automationConfirmUnpaidWithdrawalSent',
  'automationConfirmUnpaidWithdrawalNotSent',
  'automationMarkUnpaidWithdrawal',
  'automationKeepUnpaidWithdrawal',
  'automationVerificationLink',
  'automationPortalAccount',
  'automationAccountVerification',
  'automationPortalAccountVerified',
  'automationForwardInbound',
  'automationAssignInbound',
]);

const OWNER_FLAGS = new Set(['fact_check', 'no_posting', 'channel_unknown', 'legitimacy', 'paper_only']);

export class AutomationAdminError extends Error {
  constructor(code, status = 400, details = null) {
    super(code);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

// The record of what left (scripts/assisted-application/lib/submit.mjs `sent`): the letter, the CV and every
// file of every requested document, at most.
const SENT_KINDS = new Set(['letter', 'cv', 'dossier', 'documents', 'document']);
const MAX_SENT_FILES = 2 + MAX_REQUIRED_DOCUMENTS * MAX_FILES_PER_DOCUMENT;

/** The record of what left, each file with a signed link in place of its key. */
async function sentView(sent, sign) {
  if (!sent || typeof sent !== 'object') return null;
  const files = (Array.isArray(sent.files) ? sent.files : []).filter((file) => SENT_KINDS.has(file?.kind)).slice(0, MAX_SENT_FILES);
  const notSent = (Array.isArray(sent.notSent) ? sent.notSent : []).filter((file) => file?.kind === 'document').slice(0, MAX_SENT_FILES);
  const [letterUrl, ...urls] = await Promise.all([sign(sent.letterKey), ...[...files, ...notSent].map((file) => sign(file.key))]);
  return {
    at: Number(sent.at) || null,
    channel: String(sent.channel || ''),
    packaging: ['separate', 'single', 'portal', 'whatsapp'].includes(sent.packaging) ? sent.packaging : null,
    reason: sent.reason ? String(sent.reason) : null,
    ad: sent.ad === 'single' || sent.ad === 'separate' ? sent.ad : '',
    adCue: String(sent.adCue || ''),
    documentsGrouped: Boolean(sent.documentsGrouped),
    documentsReason: sent.documentsReason ? String(sent.documentsReason) : null,
    pages: Number(sent.pages) || null,
    bytes: Number(sent.bytes) || null,
    letterRenderer: sent.letterRenderer === 'typst' || sent.letterRenderer === 'legacy' ? sent.letterRenderer : null,
    // A send whose outcome was uncertain, confirmed afterwards (assistedApplicationAutomation.js confirmSentAttempt).
    confirmedBy: sent.confirmedBy === 'owner' || sent.confirmedBy === 'acknowledgement' ? sent.confirmedBy : null,
    letterUrl: letterUrl || null,
    files: files.map((file, index) => ({ kind: file.kind, name: String(file.name || ''), url: urls[index] || null })),
    // Given by the candidate, and the portal had no field for them.
    notSent: notSent.map((file, index) => ({ name: String(file.name || ''), url: urls[files.length + index] || null })),
  };
}

/** Flow + draft as the owner queue shows them (no raw CV text). */
export async function loadAutomationForAdmin(db, orderId, { signUrl } = {}) {
  const [flowSnapshot, draftSnapshot, inboxSnapshot, pendingReviewSnapshot, accountsSnapshot, followupSnapshot, orderSnapshot, submissionSnapshot] = await Promise.all([
    flowRefFor(db, orderId).get(),
    draftRefFor(db, orderId).get(),
    // Only the latest ten, from the database: an order may collect many messages.
    orderRefFor(db, orderId).collection('inbox').orderBy('receivedAt', 'desc').limit(10).get(),
    // Pending owner reviews stay visible even after newer messages arrive.
    orderRefFor(db, orderId).collection('inbox').where('ownerReviewStatus', '==', 'pending').limit(100).get(),
    portalAccountsSnapshotFor({ db, orderId, view: 'all' }),
    followupRefFor(db, orderId).get(),
    orderRefFor(db, orderId).get(),
    submissionRefFor(db, orderId).get(),
  ]);
  // Extras: the follow-ups of an e-mail application and the interview prep pack.
  const followupDoc = followupSnapshot.exists ? followupSnapshot.data() || {} : null;
  const followup = followupDoc ? {
    state: followupDoc.state || null,
    sent: Number(followupDoc.sent) || 0,
    dueAt: followupDoc.dueAt || null,
    stopReason: followupDoc.stopReason || null,
    pending: followupDoc.pending ? { n: followupDoc.pending.n, body: followupDoc.pending.body || '', deadlineAt: followupDoc.pending.deadlineAt || null } : null,
  } : null;
  const interviewPrep = orderSnapshot.data()?.interviewPrep || null;
  const flow = flowSnapshot.exists ? flowSnapshot.data() || {} : null;
  const draft = draftSnapshot.exists ? draftSnapshot.data() || {} : null;
  // Portal accounts the runner created on the alias: never the password here.
  // A registration the portal refused left no account (`discarded`, no password).
  const accounts = Object.values(accountsSnapshot.exists ? accountsSnapshot.data() || {} : {})
    .filter((entry) => entry && typeof entry === 'object' && entry.host && entry.passwordEnc)
    .map((entry) => ({
      host: entry.host,
      email: entry.email || '',
      createdAt: entry.createdAt || null,
      verifiedAt: entry.verifiedAt || null,
      lastSignInAt: entry.lastSignInAt || null,
      revealedAt: entry.revealedAt || null,
    }));
  const inboxDocs = new Map();
  for (const doc of [...(pendingReviewSnapshot.docs || []), ...(inboxSnapshot.docs || [])]) inboxDocs.set(doc.id, doc);
  const inbox = [...inboxDocs.values()].map((doc) => ({ id: doc.id, ...(doc.data() || {}) }))
    .sort((left, right) => Number(right.receivedAt || 0) - Number(left.receivedAt || 0))
    .slice(0, 110)
    .map((item) => ({
      messageId: item.id,
      receivedAt: item.receivedAt || null,
      from: item.from || '',
      subject: item.subject || '',
      category: item.category || (item.status && item.status !== 'processed' ? 'processing' : 'other'),
      summaryIt: item.summaryIt || '',
      interviewWhen: item.interviewWhen || '',
      forwarded: item.forwarded?.status || null,
      forwardedReason: item.forwarded?.reason || null,
      ownerReviewRequired: item.ownerReviewRequired === true,
      ownerReviewStatus: item.ownerReviewStatus || null,
    }));
  if (!flow && !draft && !inbox.length && !accounts.length && !followup && !orderSnapshot.data()?.candidateAlias?.address
    && !orderSnapshot.data()?.emailFilesReceivedAt) return null;
  // One signature per key and load: the CV that left is usually the tailored CV signed here already.
  const signatures = new Map();
  const signed = (key) => {
    if (!key || !signUrl || !isAssistedApplicationCvKey(orderId, key)) return null;
    if (!signatures.has(key)) signatures.set(key, signUrl(key).catch(() => null));
    return signatures.get(key);
  };
  const inPlaceKey = draft?.tailoredCv?.inplace?.status === 'ready' ? draft.tailoredCv.inplace.docxKey : null;
  const [letterUrl, tailoredCvUrl, inPlaceUrl, sent] = await Promise.all([signed(draft?.coverLetterPdfKey), signed(draft?.tailoredCv?.pdfKey), signed(inPlaceKey), sentView(draft?.sent, signed)]);
  const order = orderSnapshot.data() || {};
  const unmatchedInbox = order.candidateAlias?.scope === 'candidate'
    ? await unmatchedForAdmin(db, order.userId, order.candidateAlias.address).catch(() => [])
    : [];
  const communicationLocale = await resolveAnswerCommunicationLocale({ db, order }) || 'it';
  const nowMs = Date.now();
  const orderAnswerContext = orderQuestionAnswerContext({ orderId, order, flow, draft, nowMs });
  const reviewFlow = { ...flow, answers: orderAnswerContext.answers, questionAnswers: orderAnswerContext.orderAnswers };
  const candidateState = draft ? candidateWithEdits({ order, draft, flow: reviewFlow, locale: communicationLocale }) : { profile: {}, answers: {} };
  const visibleQuestions = draft ? questionsForCandidate(draft.questions, candidateState.profile, candidateState.answers, orderAnswerContext.orderAnswers, draft) : [];
  // What the platform answers (a rule, the CV, the decision engine: owner directive 2026-11-10), as the review page
  // proposes it to the candidate: shown next to the owner's field, never saved as the owner's answer.
  const { defaults: platformDefaults } = draft
    ? withOperationalQuestionAnswers(visibleQuestions, candidateState.answers, {
      locale: communicationLocale, facts: candidateState.platformFacts,
      suppressDefaultQuestionIds: candidateState.candidateAnswerDefaultSuppressionIds,
      candidateAnswerSuppressedQuestionContracts: candidateState.candidateAnswerSuppressedQuestionContracts,
    })
    : { defaults: {} };
  const platformAnswers = Object.fromEntries(Object.entries(platformDefaults)
    .map(([id, answer]) => [id, { value: String(answer.value ?? ''), provenance: platformAnswerProvenance(answer), ...(answer.principle ? { principle: answer.principle } : {}) }]));
  return {
    inbox,
    unmatchedInbox,
    candidateAlias: orderSnapshot.data()?.candidateAlias?.address || null,
    accounts,
    followup,
    // Every file the candidate sent by e-mail and what became of it, and those that did not arrive.
    receivedFiles: await receivedFilesForOwner({ db, orderId, order, draft, flow, signUrl: signed }),
    interviewPrep: interviewPrep ? { status: interviewPrep.status || 'preparing', sentAt: interviewPrep.sentAt || null, questions: interviewPrep.questions || 0, stories: interviewPrep.stories || 0 } : null,
    flow: flow ? {
      state: flow.state || null,
      round: Number(flow.round) || 1,
      deadlineAt: flow.deadlineAt || null,
      reminderAt: flow.reminderAt || null,
      portalAutoRetryAt: portalRetryDueAt(flow),
      draftAutoRetryAt: draftRetryDueAt(flow),
      draftAutoRetryCount: draftAutoRetryCountValue(flow),
      draftFailureKind: flow.draftFailureKind || null,
      heldBy: flow.heldBy || [],
      heldSince: flow.heldSince || null,
      // Waiting for a daily send limit: nothing was sent, it restarts by itself (assistedApplicationSendLimits.js).
      sendWait: flow.sendWait && sendWaitDueAt(flow) ? { cause: flow.sendWait.cause || null, until: Number(flow.sendWait.until) || null, since: Number(flow.sendWait.since) || null } : null,
      // Why the Swiss runner did not take the run, and what its doctor reported (assistedApplicationFlow.js).
      swissRunnerOffline: flow.swissRunnerOffline ? {
        at: Number(flow.swissRunnerOffline.at) || null,
        reason: flow.swissRunnerOffline.reason || null,
        doctor: sanitizeRunnerDoctor(flow.swissRunnerOffline.doctor),
      } : null,
      candidateStaleArchivedAt: flow.candidateStaleArchivedAt || null,
      // Why a withdrawn order was withdrawn (assistedApplicationEmployerWithdrawal.js), and the posting's proof.
      withdrawnReason: flow.withdrawnReason || null,
      withdrawalEvidence: flow.withdrawalEvidence || null,
      feedback: flow.feedback || [],
      // What the candidate wrote and the page could not save as an answer, as written (assistedApplicationKeptAnswers.js).
      keptAnswers: keptAnswersForOwner(flow),
      answers: candidateState.answers,
      platformAnswers,
      requestedDocumentsOverride: flow.requestedDocumentsOverride === true,
      requestedDocuments: flow.requestedDocumentsOverride === true ? requiredDocumentsFor(draft, flow) : [],
      postalSubmission: flow.postalSubmission || null,
      // The fields the candidate corrected on the review page.
      formOverrides: flow.formOverrides || {},
      dispatch: flow.dispatch || null,
      // For electronic routes, a submit dispatch means the candidate approved the round. A paper handoff records
      // that approval as `submittedVia: postal` because it never dispatches the electronic submit runner.
      roundSent: roundWasSent(flow) || flow.submittedVia === 'postal',
      // A send of unknown outcome: the retry needs the owner's explicit «it was NOT sent» (automationRetrySubmit.confirmedNotSent).
      sendOutcomeUnconfirmed: sendOutcomeUnconfirmedFor({ flow, draft, submission: submissionSnapshot.data() || {}, ambiguousSendOpen: await readAmbiguousSendOpen(db, orderId, flow.round) }),
      history: (flow.history || []).slice(-12),
    } : null,
    draft: draft ? {
      status: draft.status || null,
      round: Number(draft.round) || null,
      language: draft.language || null,
      job: draft.job || null,
      liveness: draft.liveness || null,
      channel: draft.channel || null,
      submissionMethod: draft.submissionMethod || null,
      postalSubmissionProposal: draft.postalSubmissionProposal || null,
      uploadedDocumentIds: [...new Set([
        ...Object.keys(flow?.documents || {}).filter((id) => documentFilesOf(flow, orderId, id).length > 0),
        ...requiredDocumentsFor(draft, flow).filter((document) => documentFilesOf(flow, orderId, document).length > 0).map(({ id }) => id),
      ])],
      portalContract: portalApplicationContractView(draft.portalContract, { includeEndpoints: true }),
      verdict: draft.verdict || null,
      summaryIt: draft.summaryIt || '',
      checksIt: draft.checksIt || [],
      requirements: draft.requirements || [],
      matches: draft.matches || [],
      questions: visibleQuestions,
      requiredDocuments: requiredDocumentsFor(draft, flow),
      questionSnapshots: answerConfirmationSnapshotsFor({ userId: order.userId, orderId, order, flow,
        questions: visibleQuestions, draft, sourceKind: 'owner_attested', communicationLocale, nowMs }),
      coverLetter: draft.coverLetter || null,
      applicationEmail: draft.applicationEmail || null,
      formAnswers: formAnswersWithEdits({ order, draft, flow, locale: communicationLocale }),
      factCheck: draft.factCheck || null,
      factCheckAcknowledgedAt: draft.factCheckAcknowledgedAt || null,
      editedAt: draft.editedAt || null,
      candidateEditedAt: draft.candidateEditedAt || null,
      cvTextMethod: draft.cvTextMethod || null,
      coverLetterUrl: letterUrl,
      // Which renderer made each PDF: `legacy` is the standard-font fallback (assistedApplicationPdfRenderer.js).
      coverLetterRenderer: draft.coverLetterRenderer || null,
      ats: draft.ats || null,
      legitimacy: draft.legitimacy || null,
      tailoredCv: draft.tailoredCv ? {
        status: draft.tailoredCv.status, dropped: draft.tailoredCv.dropped || [], unsupported: draft.tailoredCv.unsupported || [], url: tailoredCvUrl,
        renderer: draft.tailoredCv.renderer || null,
        // Phase 5: the candidate's own Word file with the adapted lines, or why it fell back to the template.
        inplace: draft.tailoredCv.inplace ? {
          status: draft.tailoredCv.inplace.status,
          reason: draft.tailoredCv.inplace.reason || null,
          patched: (draft.tailoredCv.inplace.patched || []).length,
          kept: (draft.tailoredCv.inplace.skipped || []).map((item) => item.reason),
          pageCheck: draft.tailoredCv.inplace.pageCheck || null,
          url: inPlaceUrl || null,
        } : null,
      } : null,
      // The choice that holds: an in-place file no longer offered reads as the tailored CV, as it is sent.
      cvChoice: cvChoiceOf(draft, flow),
      // What the candidate chose on the review page: when it differs from the line above, their own
      // Word file fell back after they chose it, and the panel says so.
      candidateCvChoice: flow?.cvChoice || null,
      // What the portal already received, for Valerie when she finishes by hand.
      portalAnswers: draft.portalAnswers || null,
      // What left with the application (submit.mjs), each file with a signed link.
      sent,
    } : null,
  };
}

function normalizedRequestedDocuments(raw) {
  if (!Array.isArray(raw) || raw.length > MAX_REQUIRED_DOCUMENTS) throw new AutomationAdminError('invalid_documents', 400);
  const used = new Set();
  const usedLabels = new Set();
  const documents = [];
  for (const [index, item] of raw.entries()) {
    const label = clean(item?.label, 160);
    if (!label) throw new AutomationAdminError('invalid_documents', 400);
    const labelKey = label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (!labelKey || usedLabels.has(labelKey)) throw new AutomationAdminError('invalid_documents', 400);
    usedLabels.add(labelKey);
    const proposed = String(item?.id || label).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || `requested_${index + 1}`;
    if (item?.localOnly === true && item?.delivery === 'service') throw new AutomationAdminError('invalid_documents', 400);
    let id = proposed;
    let suffix = 2;
    while (used.has(id)) {
      const tail = `_${suffix++}`;
      id = `${proposed.slice(0, 40 - tail.length)}${tail}`;
    }
    used.add(id);
    documents.push({
      id,
      label,
      kind: 'other',
      keywords: [],
      required: item?.required !== false,
      quote: clean(item?.quote, 300),
      instructions: clean(item?.instructions, 500),
      ...(item?.localOnly === true ? { localOnly: true } : {}),
      delivery: item?.delivery === 'offline' ? 'offline'
        : item?.delivery === 'service' && proposed === 'curriculum_vitae' ? 'service' : 'upload',
      exemptions: [...new Set((Array.isArray(item?.exemptions) ? item.exemptions : [])
        .filter((reason) => ['municipal_resident', 'municipal_employee'].includes(reason)))].slice(0, 2),
    });
  }
  return requiredDocumentsOf({ requiredDocuments: documents });
}

function normalizedPostalSubmission(raw) {
  const recipient = clean(raw?.recipient, 200);
  const address = cleanBlock(raw?.address, 1000);
  const deadline = clean(raw?.deadline, 160);
  const envelopeMarking = clean(raw?.envelopeMarking, 200);
  const instructions = cleanBlock(raw?.instructions, 2000);
  let officialFormUrl = '';
  const candidateUrl = clean(raw?.officialFormUrl, 2048);
  if (candidateUrl) {
    try {
      const url = new URL(candidateUrl);
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('invalid');
      officialFormUrl = url.toString();
    } catch {
      if (raw?.enabled === true) throw new AutomationAdminError('invalid_postal_form_url', 400);
    }
  }
  if (raw?.enabled !== true) return { enabled: false, recipient, address, deadline, envelopeMarking, instructions, officialFormUrl };
  if (!recipient || !address || !deadline || !envelopeMarking || !instructions) {
    throw new AutomationAdminError('postal_submission_incomplete', 400);
  }
  return { enabled: true, recipient, address, deadline, envelopeMarking, instructions, officialFormUrl };
}

/**
 * The owner saves a list shown with its general entries grouped (groupGenericDocuments): an entry that stood for
 * several of the posting's keeps standing for them, so the files given under their ids stay with it. Entries the
 * owner listed on their own answer for themselves (requiredDocumentsOf).
 */
function keepingGroups(requestedDocuments, previous) {
  const absorbed = new Map(previous.map((document) => [document.id, document.absorbedIds || []]));
  return requiredDocumentsOf({ requiredDocuments: requestedDocuments.map((document) => (absorbed.get(document.id)?.length
    ? { ...document, absorbedIds: absorbed.get(document.id) } : document)) });
}

function postalPackageTransitionPatch({ requestedDocuments, postalSubmission }) {
  return ({ flow, draft }) => {
    if (!draft || draft.status !== 'ready') throw new AutomationAdminError('draft_not_ready', 409);
    if (flow.state !== 'candidate_review') throw new AutomationAdminError('postal_submission_closed', 409);
    const previous = requiredDocumentsFor(draft, flow);
    const retainedDocuments = keepingGroups(requestedDocuments, previous);
    const indexedById = (documents) => documents.flatMap((document, index) => documentIdsOf(document).map((id) => [id, index]));
    const requestedIndexes = new Map(indexedById(retainedDocuments));
    const previousById = new Map(indexedById(previous).map(([id, index]) => [id, previous[index]]));
    // An active candidate may already have uploaded files. The paper packet
    // setup must keep every such slot and its delivery mode so the files stay
    // visible in the protected page and available to the PDF builder.
    for (const [id, given] of Object.entries(flow.documents || {})) {
      if (!Array.isArray(given?.files) || given.files.length === 0) continue;
      const index = requestedIndexes.get(id);
      if (index === undefined) throw new AutomationAdminError('postal_uploaded_document_must_be_preserved', 409, { documentId: id });
      const next = retainedDocuments[index];
      const prior = previousById.get(id);
      retainedDocuments[index] = {
        ...next,
        delivery: prior?.delivery ?? 'upload',
        ...(prior?.localOnly === true ? { localOnly: true } : { localOnly: false }),
      };
    }
    return {
      requestedDocumentsOverride: true,
      requestedDocuments: retainedDocuments,
      postalSubmission,
    };
  };
}

async function ensurePostalSourceSizes(db, orderId, bucket) {
  if (!bucket) throw new AutomationAdminError('storage_unavailable', 503);
  const [orderSnapshot, draftSnapshot] = await Promise.all([
    orderRefFor(db, orderId).get(),
    draftRefFor(db, orderId).get(),
  ]);
  const order = orderSnapshot.data() || {};
  const draft = draftSnapshot.data() || {};
  const sourceSizes = [];
  if (isAssistedApplicationCvKey(orderId, order.cvStorageKey) && order.cvFileCheck?.key === order.cvStorageKey
    && (!Number.isSafeInteger(Number(order.cvFileCheck.size)) || Number(order.cvFileCheck.size) <= 0)) {
    sourceSizes.push({ key: order.cvStorageKey, target: 'order', data: order });
  }
  if (isAssistedApplicationCvKey(orderId, draft.tailoredCv?.pdfKey)
    && (!Number.isSafeInteger(Number(draft.tailoredCv.size)) || Number(draft.tailoredCv.size) <= 0)) {
    sourceSizes.push({ key: draft.tailoredCv.pdfKey, target: 'draft', data: draft });
  }
  for (const source of sourceSizes) {
    let metadata;
    try {
      [metadata] = await bucket.file(source.key).getMetadata();
    } catch {
      throw new AutomationAdminError('postal_packet_file_unavailable', 409);
    }
    const size = Number(metadata?.size);
    if (!Number.isSafeInteger(size) || size <= 0) throw new AutomationAdminError('postal_packet_file_unavailable', 409);
    if (source.target === 'order') {
      await orderRefFor(db, orderId).set({ cvFileCheck: { ...source.data.cvFileCheck, size } }, { merge: true });
    } else {
      await draftRefFor(db, orderId).set({ tailoredCv: { ...source.data.tailoredCv, size } }, { merge: true });
    }
  }
}

async function saveCandidateRequests(db, orderId, raw, { nowMs }) {
  const [draftSnapshot, flowSnapshot] = await Promise.all([
    draftRefFor(db, orderId).get(),
    flowRefFor(db, orderId).get(),
  ]);
  const draft = draftSnapshot.data() || {};
  const flow = flowSnapshot.data() || {};
  if (!draftSnapshot.exists || draft.status !== 'ready') throw new AutomationAdminError('draft_not_ready', 409);
  // Requests are configured before the candidate review email is released.
  if (flow.state !== 'owner_review') throw new AutomationAdminError('document_requests_closed', 409);
  const previous = requiredDocumentsFor(draft, flow);
  const requestedDocuments = keepingGroups(normalizedRequestedDocuments(raw.documents), previous);
  const nextById = new Map(requestedDocuments.map((item) => [item.id, item]));
  const removedIds = previous
    .filter((item) => {
      const replacement = nextById.get(item.id);
      return !replacement || (replacement.delivery ?? 'upload') !== (item.delivery ?? 'upload')
        || Boolean(replacement.localOnly) !== Boolean(item.localOnly);
    })
    .flatMap((item) => documentIdsOf(item))
    // An entry of a group the owner now lists on its own keeps its files.
    .filter((id) => !nextById.has(id) || previous.some((item) => item.id === id));
  const removedKeys = removedIds.flatMap((id) => documentFilesOf(flow, orderId, id).map((file) => file.key));
  const removedDocumentState = Object.fromEntries(removedIds.map((id) => [id, null]));
  await flowRefFor(db, orderId).set({
    requestedDocumentsOverride: true,
    requestedDocuments,
    ...(removedIds.length ? { documents: removedDocumentState } : {}),
    updatedAt: nowMs,
  }, { merge: true });
  return { ok: true, state: flow.state, count: requestedDocuments.length, removedKeys };
}

async function savePostalSubmission(db, orderId, raw, { bucket, nowMs }) {
  const [draftSnapshot, flowSnapshot] = await Promise.all([
    draftRefFor(db, orderId).get(),
    flowRefFor(db, orderId).get(),
  ]);
  if (!draftSnapshot.exists || draftSnapshot.data()?.status !== 'ready') throw new AutomationAdminError('draft_not_ready', 409);
  const draft = draftSnapshot.data() || {};
  const flow = flowSnapshot.data() || {};
  if (flow.state !== 'owner_review') throw new AutomationAdminError('postal_submission_closed', 409);
  const postalSubmission = normalizedPostalSubmission(raw);
  if (postalSubmission.enabled && (!flow.requestedDocumentsOverride || !requiredDocumentsFor(draft, flow).length)) {
    throw new AutomationAdminError('postal_submission_documents_missing', 409);
  }
  if (postalSubmission.enabled) await ensurePostalSourceSizes(db, orderId, bucket);
  await flowRefFor(db, orderId).set({ postalSubmission, updatedAt: nowMs }, { merge: true });
  return { ok: true, state: flow.state, enabled: postalSubmission.enabled };
}

async function editDraft(db, orderId, raw, adminEmail, { bucket, nowMs }) {
  const orderRef = orderRefFor(db, orderId);
  const draftRef = draftRefFor(db, orderId);
  const [orderSnapshot, draftSnapshot, flowSnapshot] = await Promise.all([orderRef.get(), draftRef.get(), flowRefFor(db, orderId).get()]);
  const draft = draftSnapshot.exists ? draftSnapshot.data() || {} : null;
  if (!draft || draft.status !== 'ready') throw new AutomationAdminError('draft_not_ready', 409);
  // Sent: the letter that left is the candidate's to keep, a later edit would only change their Word copy (P8).
  if (flowSnapshot.data()?.state === 'submitted') throw new AutomationAdminError('draft_submitted', 409);
  const order = await withRegisteredCandidateEmail(orderSnapshot.data() || {});
  const letterRaw = cleanBlock(raw.coverLetterText, 8000);
  const emailSubject = clean(raw.emailSubject, 300);
  const emailBody = cleanBlock(raw.emailBody, 8000);
  const emailTo = clean(raw.emailTo, 320).toLowerCase();
  if (emailTo && !isPlausibleEmail(emailTo)) throw new AutomationAdminError('invalid_email', 400);

  const coverLetter = letterRaw ? parseLetterText(letterRaw) : draft.coverLetter;
  const text = letterText(coverLetter);
  const applicationEmail = {
    to: emailTo || draft.applicationEmail?.to || '',
    subject: emailSubject || draft.applicationEmail?.subject || '',
    body: emailBody || draft.applicationEmail?.body || '',
  };
  // An address the owner adds turns a portal application into an e-mail one.
  const channel = emailTo && draft.channel?.type !== 'email'
    ? { ...draft.channel, type: 'email', label: 'E-mail', email: emailTo, setBy: 'owner' }
    : draft.channel;
  // With the candidate's permit status of now (decision 8).
  const factCheck = checkDraftTexts({ coverLetter: text, emailSubject: applicationEmail.subject, emailBody: applicationEmail.body },
    factSourcesNow({ order, draft, flow: flowSnapshot.data() || {} }), { language: draft.language });

  let coverLetterPdfKey = draft.coverLetterPdfKey;
  let coverLetterRenderer = null;
  if (letterRaw && bucket) {
    // The header as the candidate corrected it (name, phone, place).
    const rebuilt = await rebuildLetterPdf({ order, orderId, draft, flow: flowSnapshot.data() || {}, letter: coverLetter, nowMs });
    // A name of its own per edit: two edits in the same millisecond never share a file, so the one
    // refused below deletes only its own PDF, never the one the committed draft points to.
    coverLetterPdfKey = `assisted-application-uploads/${orderId}/ai-cover-letter-r${draft.round || 1}-edit-${nowMs}-${randomUUID().slice(0, 8)}.pdf`;
    coverLetterRenderer = rebuilt.renderer;
    await bucket.file(coverLetterPdfKey).save(rebuilt.pdf, { contentType: 'application/pdf', resumable: false });
  }
  // Written only on the draft it was built from, as the candidate's own writes are
  // (assistedApplicationReview.js commitRebuild): a candidate edit, a line choice or
  // a photo saved meanwhile changes one of these, and the owner reloads instead of
  // overwriting it unseen.
  const unchanged = (current) => current
    && current.round === draft.round
    && (current.coverLetterPdfKey || null) === (draft.coverLetterPdfKey || null)
    && (current.candidateEditedAt || null) === (draft.candidateEditedAt || null)
    && (current.editedAt || null) === (draft.editedAt || null);
  const committed = await db.runTransaction(async (transaction) => {
    const current = await transaction.get(draftRef);
    if (!current.exists || !unchanged(current.data())) return false;
    transaction.set(draftRef, {
      coverLetter: { ...coverLetter, text, subject: draft.coverLetter?.subject || '' },
      applicationEmail,
      channel,
      factCheck: { ...factCheck, basis: draft.factCheck?.basis || null },
      // An edit is a new text: a previous acknowledgement does not cover it, whichever way it was
      // given (the gate at submit reads both, as the flow does: factCheckAcknowledged).
      factCheckAcknowledgedAt: factCheck.ok ? draft.factCheckAcknowledgedAt || null : null,
      ...(factCheck.ok ? {} : { acknowledgedFlags: { fact_check: null }, factCheckAcknowledgedTokens: null }),
      coverLetterPdfKey,
      ...(coverLetterRenderer ? { coverLetterRenderer } : {}),
      editedAt: nowMs,
      editedBy: adminEmail,
    }, { merge: true });
    return true;
  });
  if (!committed) {
    if (coverLetterPdfKey !== draft.coverLetterPdfKey) {
      await bucket.file(coverLetterPdfKey).delete().catch((error) => console.warn('[assisted-application] owner letter not deleted:', coverLetterPdfKey.split('/').pop(), error?.code || error?.message));
    }
    throw new AutomationAdminError('changed_meanwhile', 409);
  }
  await orderRef.collection('events').doc().set(buildAssistedApplicationEvent('automation_draft_edited', {
    actorEmail: adminEmail,
    factWarnings: factCheck.unsupported.length,
  }));
  return { ok: true, factCheck };
}

/**
 * @param {FirebaseFirestore.Firestore} db
 * @param {object} raw request body (action + fields)
 * @param {string} adminEmail
 * @param {{runEffect:Function, bucket?:object, sendCascade?:Function, runKey?:Function, nowMs?:number}} deps
 */
export async function handleAutomationAdminAction(db, raw, adminEmail, deps) {
  const nowMs = deps.nowMs || Date.now();
  const orderId = clean(raw.orderId, 200);
  if (!orderId) throw new AutomationAdminError('invalid_input');
  const actor = `owner:${adminEmail}`;
  const apply = async (event, patchFlow = null) => {
    const result = await applyAutomationEvent({ db, orderId, event, actor, runEffect: deps.runEffect, nowMs, patchFlow });
    if (!result.ok) throw new AutomationAdminError(result.ignored || 'not_allowed', 409);
    return { ok: true, state: result.flow.state };
  };

  switch (raw.action) {
    case 'automationStart': {
      // The Remote Config flag gates every start, the owner's included: while
      // it is off no flow is created and no runner is dispatched.
      if (!(await (deps.isEnabled || isAutomationEnabledFor)(orderId))) throw new AutomationAdminError('automation_disabled', 409);
      // The order's alias first, as the Firestore trigger does after a verified
      // CV (functions/index.js): an order Valerie starts herself (one paid
      // before the automation was on) gets the same candidature address, its
      // portal accounts, verification links and acknowledgements.
      const result = await startAutomation({
        db,
        orderId,
        runEffect: deps.runEffect,
        nowMs,
        reason: 'owner_request',
        ensureAlias: deps.ensureAlias || ((args) => ensureOrderAlias(args)),
      });
      if (!result.started) throw new AutomationAdminError(result.skipped || 'not_startable', 409);
      return { ok: true, state: 'drafting' };
    }
    case 'automationApprove': {
      const [approvalFlowSnapshot, approvalDraftSnapshot] = await Promise.all([
        flowRefFor(db, orderId).get(), draftRefFor(db, orderId).get(),
      ]);
      if (requiredDocumentsFor(approvalDraftSnapshot.data() || {}, approvalFlowSnapshot.data() || {}).some((document) => document.delivery === 'offline' || document.localOnly)
        && approvalFlowSnapshot.data()?.postalSubmission?.enabled !== true) {
        throw new AutomationAdminError('postal_submission_incomplete', 409);
      }
      const acknowledgements = {};
      if (raw.acknowledgeFactWarnings === true) acknowledgements.factCheckAcknowledgedAt = nowMs;
      // Any other owner flag (no posting text, unknown channel, a suspicious posting) is acknowledged by name.
      const flags = (Array.isArray(raw.acknowledgeFlags) ? raw.acknowledgeFlags : []).filter((flag) => OWNER_FLAGS.has(flag));
      if (flags.length) acknowledgements.acknowledgedFlags = Object.fromEntries(flags.map((flag) => [flag, nowMs]));
      // The fact warnings are confirmed as the owner saw them: a warning found later is not covered.
      if (raw.acknowledgeFactWarnings === true || flags.includes('fact_check')) {
        acknowledgements.factCheckAcknowledgedTokens = factCheckTokens((await draftRefFor(db, orderId).get()).data()?.factCheck);
      }
      if (Object.keys(acknowledgements).length) {
        await draftRefFor(db, orderId).set({ ...acknowledgements, acknowledgedBy: adminEmail }, { merge: true });
      }
      // Refused (409 owner_flags_open) while a flag is still open.
      return apply({ type: 'owner_approve' });
    }
    case 'automationTakeover':
      return apply({ type: 'owner_takeover' });
    case 'automationResume':
      return apply({ type: 'owner_resume' });
    case 'automationRegenerate':
      return apply({ type: 'owner_regenerate' });
    case 'automationRetrySubmit':
      // A submit the fact gate stopped (fact_check_not_acknowledged) leaves again only with the
      // owner's confirmation of the warnings, written to the draft as on approval.
      if (raw.acknowledgeFactWarnings === true) {
        const draftRef = draftRefFor(db, orderId);
        const factCheckAcknowledgedTokens = factCheckTokens((await draftRef.get()).data()?.factCheck);
        await draftRef.set({ factCheckAcknowledgedAt: nowMs, factCheckAcknowledgedTokens, acknowledgedBy: adminEmail }, { merge: true });
      }
      // After a send of unknown outcome the robot leaves again only when the owner confirms, by name, that
      // the application did NOT reach the employer (checked on the portal's own account page).
      return apply({ type: 'owner_retry_submit', ...(raw.confirmedNotSent === true ? { confirmedNotSent: true } : {}) });
    case 'automationHandoff':
      return apply({ type: 'owner_handoff' });
    case 'automationEditDraft':
      return editDraft(db, orderId, raw, adminEmail, { bucket: deps.bucket, nowMs });
    case 'automationSetAnswers': {
      const [orderSnapshot, flowSnapshot, draftSnapshot] = await Promise.all([
        orderRefFor(db, orderId).get(), flowRefFor(db, orderId).get(), draftRefFor(db, orderId).get(),
      ]);
      if (!flowSnapshot.exists) throw new AutomationAdminError('no_flow', 404);
      const draft = draftSnapshot.exists ? draftSnapshot.data() || null : null;
      const answers = {};
      for (const [id, value] of Object.entries(raw.answers && typeof raw.answers === 'object' ? raw.answers : {})) {
        if (!/^[a-z0-9_]{1,60}$/.test(id)) continue;
        answers[id] = clean(value, Infinity);
        // Often the candidate's own words copied from a message: refused when too long, never cut without a word.
        if (answers[id].length > MAX_ANSWER_CHARS && !(draft?.questions || []).some((question) => question?.id === id && question.options?.includes(answers[id]))) {
          throw new AutomationAdminError('answer_too_long', 400, { questionId: id, maxChars: MAX_ANSWER_CHARS });
        }
      }
      const order = await withRegisteredCandidateEmail(orderSnapshot.data() || {});
      const communicationLocale = await resolveAnswerCommunicationLocale({ db, order }) || 'it';
      const flow = flowSnapshot.data() || {};
      const orderAnswerContext = orderQuestionAnswerContext({ orderId, order, flow, draft, nowMs });
      const candidateFlow = { ...flow, answers: orderAnswerContext.answers, questionAnswers: orderAnswerContext.orderAnswers };
      const candidate = candidateWithEdits({ order, draft, flow: candidateFlow, locale: communicationLocale });
      const visibleQuestions = questionsForCandidate(draft?.questions, candidate.profile, candidate.answers, orderAnswerContext.orderAnswers, draft);
      const visibleIds = new Set(visibleQuestions.map(question => question.id));
      const currentSnapshots = answerConfirmationSnapshotsFor({ userId: order.userId, orderId, order, flow,
        questions: visibleQuestions, draft, sourceKind: 'owner_attested', communicationLocale, nowMs });
      const suppliedSnapshots = raw.answerQuestionSnapshots && typeof raw.answerQuestionSnapshots === 'object' && !Array.isArray(raw.answerQuestionSnapshots)
        ? raw.answerQuestionSnapshots : {};
      if (Object.keys(answers).some(id => !visibleIds.has(id) || !currentSnapshots[id] || suppliedSnapshots[id] !== currentSnapshots[id])) {
        const strict = deps.requireAnswerContracts === true;
        throw new AutomationAdminError(strict ? 'answer_contract_required' : 'changed_meanwhile', 409,
          strict ? answerContractRequiredDetails : null);
      }
      // An answer the tailored CV prints (the permit status, the availability): rebuilt and committed with the
      // answers, before the event can dispatch the submission (decision 7), as the candidate's answers are.
      try {
        await saveAnswersWithCv({
          db, bucket: deps.bucket, orderId, order, flow, draft, answers, answerQuestionSnapshots: suppliedSnapshots,
          answerSnapshotQuestions: visibleQuestions, nowMs, answerActor: 'owner', communicationLocale, requireAnswerContracts: deps.requireAnswerContracts === true,
          keptAnswers: { drop: keptAnswersSettledBy(flow, answers) },
        });
      } catch (error) {
        if (error instanceof CvCommitError) throw new AutomationAdminError(error.code, error.status, error.details);
        throw error;
      }
      const result = await applyAutomationEvent({ db, orderId, event: { type: 'candidate_answers' }, actor, runEffect: deps.runEffect, nowMs });
      return { ok: true, state: result.flow?.state || flowSnapshot.data()?.state };
    }
    case 'automationSetRequiredDocuments': {
      const result = await saveCandidateRequests(db, orderId, raw, { nowMs });
      for (const key of result.removedKeys) {
        if (deps.bucket && isAssistedApplicationCvKey(orderId, key)) await deps.bucket.file(key).delete().catch(() => {});
      }
      return { ok: true, state: result.state, count: result.count };
    }
    case 'automationSetPostalSubmission':
      return savePostalSubmission(db, orderId, raw, { bucket: deps.bucket, nowMs });
    case 'automationConfigurePostalPackage': {
      const requestedDocuments = normalizedRequestedDocuments(raw.documents);
      if (!requestedDocuments.length) throw new AutomationAdminError('invalid_documents', 400);
      const postalSubmission = normalizedPostalSubmission(raw.postalSubmission);
      if (!postalSubmission.enabled) throw new AutomationAdminError('postal_submission_incomplete', 400);
      await ensurePostalSourceSizes(db, orderId, deps.bucket);
      const result = await applyAutomationEvent({
        db,
        orderId,
        event: { type: 'owner_update_candidate_requests' },
        actor,
        runEffect: deps.runEffect,
        nowMs,
        transitionFlowPatch: postalPackageTransitionPatch({ requestedDocuments, postalSubmission }),
      });
      if (!result.ok) throw new AutomationAdminError(result.ignored || 'not_allowed', 409);
      return {
        ok: true,
        state: result.flow.state,
        count: requestedDocuments.length,
        notificationSent: result.effectResults?.[0]?.ok === true,
      };
    }
    case 'automationRevealAccount': {
      // Owner takeover of a portal application: the account the runner
      // created on the alias. Who looked and when is recorded; the password
      // itself is only returned, never stored in clear or logged.
      const host = clean(raw.host, 200).toLowerCase();
      const ref = await portalAccountsRefFor({ db, orderId });
      const [key, entry] = Object.entries((await ref.get()).data() || {}).find(([, value]) => value?.host === host) || [];
      if (!entry?.passwordEnc) throw new AutomationAdminError('no_account', 404);
      const rawKey = deps.runKey ? await deps.runKey() : '';
      if (!rawKey) throw new AutomationAdminError('run_key_missing', 500);
      const { password } = decryptJson(entry.passwordEnc, runKeyFrom(rawKey));
      await ref.set({ [key]: { ...entry, revealedAt: nowMs, revealedBy: adminEmail } }, { merge: true });
      return { ok: true, host, email: entry.email || '', password };
    }
    case 'automationFillKit':
      return { ok: true, kit: await fillKitFor(db, orderId, deps, { confirmNotReceived: raw.confirmNotReceived === true, nowMs }) };
    case 'automationMarkClicked': {
      // Valerie pressed the highlighted send button: the extension reports it
      // on the press, before the portal answers. From here the round may have
      // left; no new kit is handed out until the portal confirms or she says
      // it is not there (review of #10759).
      const flow = (await flowRefFor(db, orderId).get()).data() || {};
      if (!FILL_KIT_STATES.has(flow.state)) throw new AutomationAdminError('not_taken_over', 409);
      const guard = submissionGuard(db, orderId, flow.round || 1);
      const claim = await guard.claim('owner_extension', nowMs, { resumable: true });
      if (claim.status === 'claimed') {
        await guard.markClicked(nowMs);
        await countManualSend(db, orderId, nowMs);
      }
      if (claim.status === 'superseded' || claim.status === 'withdrawn') throw new AutomationAdminError('flow_changed', 409);
      return { ok: true, state: flow.state, guard: claim.status === 'already_sent' ? 'sent' : 'sending' };
    }
    case 'automationVerificationLink':
      return { ok: true, ...(await verificationLinkFor(db, orderId, { sinceMs: Number(raw.since) || 0 })) };
    case 'automationPortalAccount':
    case 'automationAccountVerification':
    case 'automationPortalAccountVerified': {
      // The fill extension meets an account page (SuccessFactors: Hirslanden, Coop): the order's alias and a
      // stored random password for it, then the link or code the portal mails to the alias, then «verified».
      // Only while the order is Valerie's (the robot may still be working the same host otherwise).
      const flow = (await flowRefFor(db, orderId).get()).data() || {};
      if (!['owner_takeover', 'submitted'].includes(flow.state) || (raw.action === 'automationPortalAccount' && flow.state !== 'owner_takeover')) {
        throw new AutomationAdminError('not_taken_over', 409);
      }
      try {
        if (raw.action === 'automationPortalAccount') {
          return { ok: true, ...(await prepareExtensionAccount({ db, orderId, host: raw.host, runKey: deps.runKey, nowMs })) };
        }
        if (raw.action === 'automationAccountVerification') return { ok: true, ...(await accountVerificationFor({ db, orderId, host: raw.host })) };
        return { ok: true, ...(await markExtensionAccountVerified({ db, orderId, host: raw.host, nowMs })) };
      } catch (error) {
        if (error instanceof ExtensionAccountError) throw new AutomationAdminError(error.code, error.status);
        throw error;
      }
    }
    case 'automationForwardInbound': {
      const messageId = clean(raw.messageId, 200);
      if (!messageId) throw new AutomationAdminError('invalid_input');
      const runKey = deps.runKey ? await deps.runKey() : '';
      if (!deps.bucket || !deps.sendCascade || !runKey) throw new AutomationAdminError('forward_unavailable', 503);
      try {
        const result = await forwardAssistedApplicationInboundByOwner({
          db, bucket: deps.bucket, orderId, messageId, runKey,
          sendCascade: deps.sendCascade, nowMs,
        });
        return { ok: true, ...result };
      } catch (error) {
        const code = error instanceof Error ? error.message : 'forward_failed';
        if (code === 'inbound_message_not_found') throw new AutomationAdminError(code, 404);
        if (code === 'owner_review_not_pending') throw new AutomationAdminError(code, 409);
        throw error;
      }
    }
    case 'automationAssignInbound': {
      // A message of the candidate's own address that could belong to several orders: this one.
      const messageId = clean(raw.messageId, 200);
      if (!messageId) throw new AutomationAdminError('invalid_input');
      if (!deps.bucket) throw new AutomationAdminError('assign_unavailable', 503);
      const result = await assignUnmatchedMessage({ db, bucket: deps.bucket, messageId, orderId, adminEmail, nowMs });
      if (!result.ok) throw new AutomationAdminError(result.error || 'assign_failed', result.error === 'unmatched_message_not_found' ? 404 : 409);
      return result;
    }
    case 'automationSendUnpaidWithdrawal':
    case 'automationConfirmUnpaidWithdrawalSent':
    case 'automationConfirmUnpaidWithdrawalNotSent':
    case 'automationMarkUnpaidWithdrawal':
    case 'automationKeepUnpaidWithdrawal': {
      const action = { automationSendUnpaidWithdrawal: 'email', automationMarkUnpaidWithdrawal: 'manual',
        automationConfirmUnpaidWithdrawalSent: 'confirm_sent', automationConfirmUnpaidWithdrawalNotSent: 'confirm_not_sent',
        automationKeepUnpaidWithdrawal: 'keep' }[raw.action];
      return { ok: true, ...await actOnUnpaidWithdrawal({ db, orderId, action, actor, sendCascade: deps.sendCascade, nowMs }) };
    }
    case 'automationMarkSubmitted': {
      // The fill extension saw the portal's confirmation, or Valerie says so.
      const via = raw.via === 'extension' ? 'owner_extension' : 'owner';
      const result = await recordOwnerSubmission({ db, orderId, adminEmail, via, runEffect: deps.runEffect, nowMs });
      if (!result.ok) throw new AutomationAdminError(result.ignored, 409);
      await countManualSend(db, orderId, nowMs);
      return result;
    }
    default:
      throw new AutomationAdminError('invalid_input');
  }
}

/** The owner's own send counts for the daily limits (assistedApplicationSendLimits.js) and is never blocked by them. */
async function countManualSend(db, orderId, nowMs) {
  try {
    await recordManualSend({ db, orderId, nowMs });
  } catch (error) {
    console.warn('[assisted-application] manual send not counted', orderId, error instanceof Error ? error.message : String(error));
  }
}

/**
 * Valerie sent the application herself (the fill extension, or «Segna come
 * inviata» in either part of the queue): the flow the robot left her closes
 * (owner_submitted) and the round is on record as sent, so no later run or
 * retry presses it again. A flow in any other state is left as it is. When
 * she confirms a robot's send of uncertain outcome, the runner's record of
 * that attempt becomes the record of what left.
 * @returns {Promise<{ok:boolean, state?:string, ignored?:string}>}
 */
export async function recordOwnerSubmission({ db, orderId, adminEmail, via = 'owner', fromQueue = false, runEffect, nowMs = Date.now() }) {
  const flow = (await flowRefFor(db, orderId).get()).data() || {};
  // The extension retries until the owner queue acknowledges the write. If
  // the first response was lost after commit, acknowledge the same fact
  // without emitting a second submission effect or customer email.
  if (flow.state === 'submitted') {
    await confirmSentAttempt({ db, orderId, round: flow.round || 1, confirmedBy: 'owner', nowMs })
      .catch((error) => console.warn('[assisted-application] sent record not confirmed', orderId, error instanceof Error ? error.message : String(error)));
    return { ok: true, state: 'submitted', duplicate: true };
  }
  const ownerSubmittedEvent = { type: 'owner_submitted', ...(fromQueue === true ? { fromQueue: true } : {}) };
  const allowed = transition(flow, ownerSubmittedEvent, { nowMs });
  if (allowed.ignored) return { ok: false, ignored: allowed.ignored };
  const guard = submissionGuard(db, orderId, flow.round || 1);
  const existing = await guard.read();
  const draft = (await draftRefFor(db, orderId).get()).data() || {};
  const attemptId = existing?.attemptId || `owner-${randomUUID()}`;
  const result = await applyAutomationEvent({
    db, orderId, event: ownerSubmittedEvent, actor: `owner:${adminEmail}`, runEffect, nowMs,
    expectedRound: Number(flow.round) || 1, patchFlow: () => ({ submittedVia: via }),
    writeSubmissionReceipt: ({ transaction }) => guard.markSent({
      channel: via, by: adminEmail, sent: draft.sentAttempt || draft.sent || existing?.sent || {},
    }, nowMs, {
      kind: 'owner_confirmation', attemptId,
      observedAt: nowMs, evidence: { via, actor: adminEmail },
    }, { transaction }),
  });
  if (!result.ok) return { ok: false, ignored: result.ignored || 'not_allowed' };
  // Best effort: the flow is closed; without a record the candidate's page shows the prepared files.
  await confirmSentAttempt({ db, orderId, round: flow.round || 1, confirmedBy: 'owner', nowMs })
    .catch((error) => console.warn('[assisted-application] sent record not confirmed', orderId, error instanceof Error ? error.message : String(error)));
  return { ok: true, state: result.flow.state };
}

const millis = (value) => (typeof value?.toMillis === 'function' ? value.toMillis() : Number(value) || 0);

/**
 * The newest link a portal sent to the order's alias to verify the address
 * (JOIN, giro di prova 2026-10-01: «Verificare l'indirizzo e-mail» after the
 * send click), received since `sinceMs`. assistedApplicationInbound.js keeps
 * only an https link copied verbatim from the e-mail. The fill extension
 * opens it in Valerie's browser, as she would from the e-mail: the alias is
 * ours. Only on an order she sends herself.
 * The lower bound is Valerie's press as the server recorded it
 * (automationMarkClicked, the round guard's clickedAt), never earlier: an
 * older verification e-mail is not this send's (review of #10771). The
 * caller's `sinceMs` counts only when the press was not recorded.
 * @returns {Promise<{url:string, receivedAt:number|null}>}
 */
async function verificationLinkFor(db, orderId, { sinceMs = 0 } = {}) {
  const flow = (await flowRefFor(db, orderId).get()).data() || {};
  if (!['owner_takeover', 'submitted'].includes(flow.state)) throw new AutomationAdminError('not_taken_over', 409);
  const clickedAt = Number((await submissionGuard(db, orderId, flow.round || 1).read())?.clickedAt) || 0;
  if (clickedAt) sinceMs = clickedAt;
  const inbox = await orderRefFor(db, orderId).collection('inbox').get();
  const newest = inbox.docs.map((doc) => doc.data() || {})
    .filter((item) => item.category === 'verification' && /^https:\/\//i.test(String(item.verificationUrl || '')) && millis(item.receivedAt) >= sinceMs)
    .sort((a, b) => millis(b.receivedAt) - millis(a.receivedAt))[0];
  return newest ? { url: String(newest.verificationUrl), receivedAt: millis(newest.receivedAt) } : { url: '', receivedAt: null };
}

// The orders Valerie completes herself: the robot stopped (owner_takeover).
const FILL_KIT_STATES = new Set(['owner_takeover']);

/**
 * The fill kit of one order (assistedApplicationFillKit.js), with signed
 * links to the CV that leaves and to the cover letter. The CV is the file the
 * robot would send (submit.mjs chooseCv): the candidate's own Word file with
 * the adapted lines when they chose it and it is ready, otherwise the
 * tailored one unless they chose their original.
 */
async function fillKitFor(db, orderId, deps, { confirmNotReceived = false, nowMs = Date.now() } = {}) {
  const [orderSnapshot, draftSnapshot, flowSnapshot] = await Promise.all([
    orderRefFor(db, orderId).get(),
    draftRefFor(db, orderId).get(),
    flowRefFor(db, orderId).get(),
  ]);
  const flow = flowSnapshot.data() || {};
  const draft = draftSnapshot.data() || {};
  const order = orderSnapshot.data() || {};
  if (!flowSnapshot.exists || !draftSnapshot.exists) throw new AutomationAdminError('no_flow', 404);
  if (!FILL_KIT_STATES.has(flow.state)) throw new AutomationAdminError('not_taken_over', 409);
  const { flow: fillKitFlow } = await loadRunnerAnswerContext({ db, orderId, order, flow, draft, nowMs });
  const guard = submissionGuard(db, orderId, flow.round || 1);
  const record = await guard.read();
  if (record?.state === 'sent') throw new AutomationAdminError('already_sent', 409);
  // A send button already pressed (by the robot, or by Valerie through the
  // extension) with no confirmation: the application may be at the employer.
  // A kit only once she checked the portal and says it is not there.
  if (record?.state === 'sending' && record.clickedAt) {
    if (!confirmNotReceived) throw new AutomationAdminError('submission_unconfirmed', 409);
    await guard.release('owner: checked on the portal, not received', nowMs);
    // The robot's attempt did not arrive: it is no record of what leaves (submit.mjs `sentAttempt`).
    await draftRefFor(db, orderId).set({ sentAttempt: null }, { merge: true });
  }
  const sign = (key) => (key && deps.signUrl && isAssistedApplicationCvKey(orderId, key) ? deps.signUrl(key).catch(() => null) : null);
  // The CV the runner would send (cvToSend, as chooseCv): the original named by the type of its bytes.
  const cv = cvToSend(draft, flow, order);
  const [cvUrl, letterUrl] = await Promise.all([
    cv.cv === 'original' ? (deps.originalCvUrl ? deps.originalCvUrl(orderId, order) : null) : sign(cv.key),
    sign(draft.coverLetterPdfKey),
  ]);
  // The requested documents the candidate gave, each file a signed link too.
  const extra = await Promise.all(extraDocumentsToSend(draft, flow, orderId).map(async (document) => ({
    ...document,
    files: (await Promise.all(document.files.map(async (file) => ({ url: await sign(file.key), detectedType: file.detectedType, name: file.name })))).filter((file) => file.url),
  })));
  return buildFillKit({
    orderId,
    order,
    draft,
    flow: fillKitFlow,
    documents: { cv: cvUrl ? { url: cvUrl, extension: cv.extension } : null, coverLetter: letterUrl ? { url: letterUrl } : null, extra },
  });
}
