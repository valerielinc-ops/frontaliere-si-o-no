/**
 * Candidate review page API of the automated assisted application.
 *
 * Reached with the signed link of the review e-mails (no login,
 * assistedApplicationReviewToken.js). GET returns what the candidate needs to
 * decide — the letter, the e-mail or portal answers that will leave in their
 * name, the open questions and, after a portal handoff, the kit to finish on
 * the portal. The operator's analysis (verdict, summary, fact warnings) is
 * never part of it; the posting's decisive requirements the CV does not show
 * are, since a profile that is not a full match goes on to the candidate
 * (assistedApplicationFitNotice.js). After the sending, GET also lists what
 * the candidate keeps (the files that left), and `file=letter.docx|cv.docx`
 * answers an editable Word copy built on the spot (assistedApplicationDocx.js).
 * POST performs one action, only for the round the link belongs
 * to: approve, reject with feedback, answer the questions, confirm a portal
 * submission.
 */

import { DocumentRecheckError, recheckStoredDocument } from './assistedApplicationDocumentRecheck.js';
import {
  employerResponseTimelineView,
  employerResponseView,
  loadEmployerResponse,
  loadEmployerResponseTimeline,
} from './assistedApplicationEmployerResponse.js';
import { operationalEmailBody, platformAnswerProvenance, withOperationalQuestionAnswers } from './assistedApplicationOperationalAnswers.js';
import { isCvAnswerDefault } from './assistedApplicationCvAnswers.js';
import { isDecisionAnswerDefault } from './assistedApplicationDecisionAnswers.js';
import { MAX_REVIEW_ROUNDS, roundsShown, transition } from './assistedApplicationFlow.js';
import { canWithdrawApplication, withdrawAssistedApplication, WithdrawalError } from './assistedApplicationWithdrawal.js';
import { submissionGuard, submissionRefFor } from './assistedApplicationSubmissionGuard.js';
import { applyAutomationEvent, draftRefFor, flowRefFor, orderRefFor } from './assistedApplicationAutomation.js';
import { applicationFileName, checkDraftTexts, clean, cleanBlock } from './assistedApplicationAiDraftCore.js';
import { getRemoteConfigValue } from './remoteConfigSecrets.js';
import {
  applicationConciergeOfferAvailable,
  assistedApplicationAfterSendIsEnabled,
} from './assistedApplicationAfterSend.js';
import { letterBlocksFor, rebuildLetterPdf } from './assistedApplicationLetterPdf.js';
import {
  MAX_PHOTO_BYTES, PHOTO_TYPES, jpegIsWhole, photoAdvice, rebuildInPlaceDocx, rebuildTailoredCvPdf, supersededPhotoPdf, tailoredCvCarriesPhoto, tailoredCvChanges,
  tailoredCvDocumentFor,
} from './assistedApplicationTailoredCvPdf.js';
import { reviewQuestionGroup } from './assistedApplicationReviewGroups.js';
import { CvCommitError, commitRebuild, deleteStored, rebuildCvToCommit, retentionWriteAllowed, saveAnswersWithCv } from './assistedApplicationCvCommit.js';
import { keptAnswerEntries, keptAnswersView, nextKeptAnswers } from './assistedApplicationKeptAnswers.js';
import { asksForSensitiveData } from './lib/sensitiveQuestion.js';
import { DOCX_CONTENT_TYPE, cvChoiceOf, cvToSend, inPlaceReady } from './assistedApplicationDocxInPlace.js';
import { renderCvDocx, renderLetterDocx } from './assistedApplicationDocx.js';
import { isAssistedApplicationCvKey } from './assistedApplicationCvCheck.js';
import { applyCvLineChoices, checkTailoredCvFacts, cvChoicesOf, ownChoiceTexts } from './assistedApplicationTailoredCv.js';
import { buildAssistedApplicationEvent } from './assistedApplicationAudit.js';
import { candidateWithEdits, factSourcesNow, fieldView, formAnswersWithEdits, planCandidateEdits, questionsForCandidate, requiredPortalConsentAffirmed, TEXT_LIMITS } from './assistedApplicationCandidateEdits.js';
import { withRegisteredCandidateEmail } from './assistedApplicationDocumentIdentity.js';
import { getReviewTokenSecret, verifyReviewToken } from './assistedApplicationReviewToken.js';
import { talentPoolConsentActive } from './assistedApplicationRetention.js';
import { answerConfirmationSnapshotsFor, answerOriginsForQuestions, candidateAnswerScope, loadRunnerAnswerContext, orderQuestionAnswerContext, resolveAnswerCommunicationLocale } from './assistedApplicationAnswerEvidence.js';
import { answerContractRequiredDetails, normalizeAnswerCommunicationLocale } from './assistedApplicationAnswerConfirmation.js';
import { answerMemoryProposals, loadAnswerMemory, rememberFreeAnswers } from './assistedApplicationAnswerMemory.js';
import { answerRevision, answerRevisionsFor, answerRevisionText, candidateEditFlow, candidateEditSnapshot, candidateReviewFlow, candidateVisibleAnswers, sameCandidateEditSnapshot } from './assistedApplicationEditSnapshot.js';
import { ORDER_QUESTION_ANSWER_EVIDENCE_VERSION } from './assistedApplicationCandidateEdits.js';
import { followupRefFor } from './assistedApplicationFollowup.js';
import { changeReceivedFile, RECEIVED_FILE_ACTIONS, receivedFilesForCandidate } from './assistedApplicationReceivedFiles.js';
import { fitNoticeOf } from './assistedApplicationFitNotice.js';
import { companyContactsFor } from './applicationContactsStore.js';
import { readAssistedPublicJob } from './assistedApplicationJobCard.js';
import { fitPhoto } from './lib/fitPhoto.js';
import { normalizeUploadedCvBuffer } from './lib/imageCvToPdf.js';
import { MAX_UPLOAD_BASE64_CHARS, classifyUploadedFile, detectRasterImage, refusedUpload, uploadMetadata } from './lib/uploadedFileType.js';
import { resolveAssistedCantonCode } from './applicationConciergeGeography.js';
import { answerMessage, validateAnswer } from './lib/answerRules.js';
import { permitOmitted, permitStatusOf } from './lib/permitStatus.js';
import { portalQuestionText, readablePortalQuestionText } from './lib/portalQuestionText.js';
import { defaultStartDate, minDateFor, zurichToday } from './lib/assistedApplicationQuestionConstraints.js';
import {
  buildPostalApplicationPacket,
  POSTAL_PACKET_CONTENT_TYPE,
  POSTAL_PACKET_FILE_NAME,
  POSTAL_PACKET_MAX_SOURCE_BYTES,
  postalPacketChecklistStatus,
  postalPacketExemptionLabel,
  postalPacketReadiness,
  postalPacketSources,
  PostalPacketError,
} from './assistedApplicationPostalPacket.js';
import { decideFollowup, followupReviewPayload } from './assistedApplicationFollowupSweep.js';
import { randomUUID } from 'node:crypto';
import {
  MAX_DOCUMENT_BYTES,
  MAX_FILES_PER_DOCUMENT,
  MAX_REQUIRED_DOCUMENTS,
  MAX_PORTAL_PHOTO_BYTES,
  documentFileId,
  documentsView,
  documentFilePatch,
  documentFilesOf,
  openRequiredDocuments,
  photoFileAccepted,
  photoFilesOf,
  requiredDocumentById,
  requiredDocumentsFor,
  sanitizeClientCheck,
} from './assistedApplicationExtraDocuments.js';

const ACTIONS = new Set(['approve', 'reject', 'withdraw', 'answers', 'confirm_submitted', 'cv_choice', 'edit', 'document_upload', 'document_remove', 'document_recheck', 'document_set_prepared', 'document_set_exemption', 'photo_upload', 'photo_remove', 'cv_lines']);
const PHOTO_ACTIONS = new Set(['photo_upload', 'photo_remove']);
const DOCUMENT_ACTIONS = new Set(['document_upload', 'document_remove', 'document_set_prepared', 'document_set_exemption']);
// Where the candidate can still give a document: their review, or a portal waiting for them.
const DOCUMENT_STATES = new Set(['candidate_review', 'needs_candidate_action']);
// What the candidate wrote vouches for itself in the fact check (bounded).
const MAX_CANDIDATE_SOURCE = 20000;
// inplace: the candidate's own Word file with the adapted lines (phase 5), when the runner made one.
const CV_CHOICES = new Set(['tailored', 'original', 'inplace']);
const FOLLOWUP_ACTIONS = new Set(['followup_send', 'followup_skip']);
// Read whole: an answer longer than its rule allows (answerRules.js) is refused as too long, never cut to fit.
const ANSWER_READ_CHARS = Infinity;
const MAX_FEEDBACK_CHARS = 5000;
const MIN_FEEDBACK_CHARS = 5;
// Saves of two tabs that overlap: read again and saved on top, at most this many times.
const ANSWER_SAVE_ATTEMPTS = 3;
// The candidate's editable Word copies (owner decision 2026-10-03): built at each request, never stored, never sent.
const WORD_FILES = new Set(['letter.docx', 'cv.docx']);
const POSTAL_PACKET_FILE = 'postal-packet.pdf';
// What the runner records as sent (draft.sent.files).
const KEPT_KINDS = new Set(['letter', 'cv', 'dossier', 'documents', 'document']);
// The letter, the CV and every file of every requested document, at most.
const MAX_KEPT_FILES = 2 + MAX_REQUIRED_DOCUMENTS * MAX_FILES_PER_DOCUMENT;
const CV_KEPT_KIND = { tailored: 'cvTailored', inplace: 'cvInplace', original: 'cvOriginal' };
const CV_KEPT_KINDS = new Set(Object.values(CV_KEPT_KIND));

function safeHttpsUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.toString().slice(0, 2048);
  } catch {
    return null;
  }
}

function normalizedPublicPlace(value) {
  return String(value || '').split(/[,(]/)[0].trim()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\./g, '').replace(/\([a-z]+\)/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120);
}

/**
 * Read a verified public listing only when the sent order lacks match metadata.
 * `readAssistedPublicJob` checks that the listing id and canonical apply URL
 * agree, so metadata from a different public posting is never used here.
 */
export async function relatedPublicMetadataFor(order, {
  enabled = false,
  channelType = '',
  readPublicJob = readAssistedPublicJob,
} = {}) {
  if (enabled !== true || channelType === 'whatsapp' || order?.submissionChannel === 'whatsapp') return null;
  if ((order?.addressLocality || order?.location) && order?.canton) return null;
  const listingId = clean(order?.jobId, 200);
  const jobUrl = safeHttpsUrl(order?.jobUrl);
  if (!listingId || !jobUrl) return null;
  try {
    return await readPublicJob({ jobId: listingId, jobUrl, allowPublicListingUrlMatch: true });
  } catch {
    return null;
  }
}

/** Minimal public listing fields used for related jobs; never expose them before submission. */
function relatedJobMatchSourceOf(order, publicJob = null) {
  const listingId = clean(order?.jobId, 200);
  const location = normalizedPublicPlace(order?.addressLocality || order?.location
    || publicJob?.addressLocality || publicJob?.location);
  const savedCanton = String(order?.canton || '').trim();
  const canton = resolveAssistedCantonCode(savedCanton
    ? order.canton : publicJob?.addressRegion || publicJob?.canton);
  if (!listingId) return null;
  return {
    listingId,
    ...(location ? { location } : {}),
    ...(canton ? { canton } : {}),
  };
}

class ReviewError extends Error {
  constructor(code, status = 400, details = null) {
    super(code);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

async function authorize(token, deps) {
  const secret = await (deps.getSecret || getReviewTokenSecret)();
  const verified = verifyReviewToken({ secret, token, nowMs: deps.nowMs });
  if (!verified.ok) throw new ReviewError(verified.error === 'expired' ? 'link_expired' : 'invalid_link', 403);
  if (verified.consentBound) await requireConsentStillGiven(deps.db, verified);
  // Kept server-side for opaque edit snapshots; never returned in an API body.
  return { ...verified, reviewSecret: secret };
}

/**
 * The «inviata» link of a talent-pool order lasts as long as the consent (owner decision 2026-10-05,
 * «Fino a fine consenso»), read at every access: once the consent is withdrawn, the purge has run, or the
 * order and its sent flow are no longer there, it answers as an expired link.
 */
async function requireConsentStillGiven(db, { orderId, kind }) {
  if (kind !== 'review') throw new ReviewError('invalid_link', 403);
  const [orderSnapshot, flowSnapshot] = await Promise.all([orderRefFor(db, orderId).get(), flowRefFor(db, orderId).get()]);
  const kept = orderSnapshot.exists && talentPoolConsentActive(orderSnapshot.data())
    && flowSnapshot.exists && flowSnapshot.data()?.state === 'submitted';
  if (!kept) throw new ReviewError('link_expired', 403);
}

export { defaultStartDate, minDateFor, zurichToday };

function questionView(question, nowMs = Date.now(), cvText = '') {
  const localizationFallback = question.localizationStatus === 'fallback';
  const candidateQuestion = portalQuestionText(question) || String(question.question || '').trim();
  const applicationQuestion = readablePortalQuestionText(question.applicationQuestion);
  const showApplicationQuestion = localizationFallback || Boolean(applicationQuestion && applicationQuestion !== candidateQuestion);
  const suggestedAnswer = clean(question.suggestedAnswer, 1200);
  const answerEvidence = (Array.isArray(question.answerEvidence) ? question.answerEvidence : [])
    .map((item) => clean(item, 360)).filter(Boolean).slice(0, 3);
  const normalizeEvidence = (value) => String(value || '').normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase();
  const cvEvidence = normalizeEvidence(cvText);
  const answerHasVerifiedEvidence = Boolean(suggestedAnswer && answerEvidence.length
    && answerEvidence.every((item) => cvEvidence.includes(normalizeEvidence(item))));
  return {
    id: question.id,
    question: candidateQuestion,
    ...(showApplicationQuestion ? {
      ...(localizationFallback ? { localizationStatus: 'fallback' } : {}),
      applicationQuestion: applicationQuestion || candidateQuestion,
      applicationQuestionLocale: question.applicationQuestionLocale || null,
    } : {}),
    why: question.why || '',
    type: question.type,
    options: question.options || [],
    required: Boolean(question.required),
    ...(question.requiresAffirmativeConsent === true ? { requiresAffirmativeConsent: true } : {}),
    // Written here but not saved yet: the page keeps it in this browser for a few days, never for these questions.
    ...(asksForSensitiveData(question) ? { sensitive: true } : {}),
    minDate: minDateFor(question, nowMs),
    // The rule the page checks while the candidate types (answerRules.js).
    validation: question.validation || null,
    // A proposal shown in the field, never an answer until the candidate saves it.
    suggested: minDateFor(question, nowMs) ? defaultStartDate(nowMs) : null,
    ...(answerHasVerifiedEvidence ? { suggestedAnswer, answerEvidence } : {}),
    ...(clean(question.answerMissingDetail, 240) ? { answerMissingDetail: clean(question.answerMissingDetail, 240) } : {}),
  };
}

/**
 * The permit question as the page shows it (decision 10): a stored answer
 * among the options as it is; one that names the status of an option (a
 * legacy «G» under the new labels) selects that option; any other stored
 * text (the owner's own words, «Permesso B in rinnovo») stays, as the last
 * option, so the select keeps it and a save passes it back unchanged.
 */
function permitQuestionView(options, stored) {
  const text = String(stored ?? '').trim();
  if (!text || options.includes(text)) return { options, value: text };
  const code = permitStatusOf(text);
  const same = code ? options.find((option) => permitStatusOf(option) === code) : null;
  return same ? { options, value: same } : { options: [...options, text], value: text };
}

/** What the candidate sees. Built from the draft, never the operator fields. */
/** The ATS check the candidate sees: grade and keyword coverage, before and after tailoring. */
function atsView(report) {
  return report ? { grade: report.structural?.grade || null, keywordCoverage: report.keywords?.coverage ?? null, missing: (report.keywords?.missing || []).slice(0, 8) } : null;
}

/** The WhatsApp link of an application sent that way (PastaHR), over https only. */
function whatsappUrlOf(order, state) {
  if (state !== 'submitted' || order?.submissionChannel !== 'whatsapp') return null;
  try {
    const url = new URL(String(order.whatsappApplyUrl || ''));
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/** The Word copies the server builds for this draft (the page links only these): the round's ready draft, a letter with a body, a tailored CV kept on the draft. */
export function wordCopiesOf({ flow, draft }) {
  const ready = Boolean(draft && draft.status === 'ready' && Number(draft.round) === (Number(flow?.round) || 1));
  return {
    letter: ready && Array.isArray(draft.coverLetter?.paragraphs) && draft.coverLetter.paragraphs.some((text) => String(text ?? '').trim() !== ''),
    cv: ready && draft.tailoredCv?.status === 'ready' && Boolean(draft.tailoredCv.cv),
  };
}

/** The Word letter's date: the day of the download before the sending, the day the application left afterwards (owner decision 2026-10-03). */
export function letterDayMs({ order, flow, draft, nowMs }) {
  if (flow?.state !== 'submitted') return nowMs;
  const submittedAt = typeof order?.submittedAt?.toMillis === 'function' ? order.submittedAt.toMillis() : Number(order?.submittedAt);
  // The runner's record (when the letter that left was built), else the order's mark, the date the «inviata» e-mail gives.
  return [Number(draft?.sent?.at), submittedAt].find((value) => Number.isFinite(value) && value > 0) ?? nowMs;
}

/**
 * An editable Word copy, built at each request from the document the PDF is built from: nothing is
 * stored, nothing reaches chooseCv or the fill kit.
 * @returns {{buffer:Buffer, contentType:string, fileName:string}|null} null: nothing to build from
 */
export function buildWordCopy(file, { order, orderId, flow, draft, nowMs }) {
  const copies = wordCopiesOf({ flow, draft });
  const language = draft?.language || 'it';
  if (file === 'letter.docx' && copies.letter) {
    const blocks = letterBlocksFor({ order, orderId, draft, flow, nowMs: letterDayMs({ order, flow, draft, nowMs }) });
    return { buffer: renderLetterDocx(blocks), contentType: DOCX_CONTENT_TYPE, fileName: applicationFileName('letter', { name: blocks.signature, language, extension: 'docx' }) };
  }
  if (file === 'cv.docx' && copies.cv) {
    const document = tailoredCvDocumentFor({ order, draft, flow });
    if (!document) return null;
    return { buffer: renderCvDocx(document), contentType: DOCX_CONTENT_TYPE, fileName: applicationFileName('cv', { name: document.name, language, extension: 'docx' }) };
  }
  return null;
}

function postalPacketChecklist({ draft, flow, orderId, locale }) {
  return requiredDocumentsFor(draft, flow).map((document) => {
    const given = flow?.documents?.[document.id] || {};
    const exemption = (document.exemptions || []).includes(given.exemption) ? given.exemption : '';
    const files = document.kind === 'photo'
      ? photoFilesOf(flow, orderId, document) : documentFilesOf(flow, orderId, document);
    const status = exemption ? 'exempt'
      : document.localOnly ? 'local'
        : document.delivery === 'service' || files.length ? 'included' : 'missing';
    const reason = exemption ? ` (${postalPacketExemptionLabel(locale, exemption)})` : '';
    return {
      documentId: document.id,
      label: `${document.label}${reason}`,
      status: postalPacketChecklistStatus(locale, status),
      instructions: document.instructions || '',
    };
  });
}

async function postalPacketFile({ bucket, order, orderId, flow, draft }) {
  if (!bucket) throw new PostalPacketError('storage_unavailable', 503);
  const readiness = postalPacketReadiness({ order, orderId, flow, draft });
  if (!readiness.ready) throw new PostalPacketError('postal_packet_not_ready', 409, readiness);
  const { cv, documents, includeHandwrittenLetter } = postalPacketSources({ order, orderId, flow, draft });
  const sources = [
    ...(cv ? [{ key: cv.key, type: String(cv.type || '').toLowerCase(), name: cv.name, label: 'Curriculum vitae', purpose: 'document', documentId: 'curriculum_vitae', separate: cv.separate }] : []),
    ...documents.map((file) => ({ key: file.key, type: String(file.detectedType || '').toLowerCase(), name: file.name, label: file.label, purpose: file.purpose, documentId: file.documentId, separate: file.separate })),
  ];
  const metadata = [];
  let totalBytes = 0;
  for (const source of sources) {
    if (!isAssistedApplicationCvKey(orderId, source.key)) throw new PostalPacketError('postal_packet_file_unavailable', 409);
    let details;
    try {
      [details] = await bucket.file(source.key).getMetadata();
    } catch {
      throw new PostalPacketError('postal_packet_file_unavailable', 409, { fileName: source.name });
    }
    const size = Number(details?.size);
    if (!Number.isSafeInteger(size) || size <= 0) throw new PostalPacketError('postal_packet_file_unavailable', 409, { fileName: source.name });
    if (!source.separate) totalBytes += size;
    if (totalBytes > POSTAL_PACKET_MAX_SOURCE_BYTES) throw new PostalPacketError('postal_packet_too_large', 413, { maxBytes: POSTAL_PACKET_MAX_SOURCE_BYTES });
    metadata.push({ ...source, size });
  }

  const files = [];
  for (const source of metadata) {
    // Printed apart by the candidate: named in the packet, not read.
    if (source.separate) {
      files.push(source);
      continue;
    }
    let buffer;
    try {
      [buffer] = await bucket.file(source.key).download();
    } catch {
      throw new PostalPacketError('postal_packet_file_unavailable', 409, { fileName: source.name });
    }
    if (!Buffer.isBuffer(buffer) || buffer.length !== source.size || classifyUploadedFile(buffer, source.name) !== source.type) {
      throw new PostalPacketError('postal_packet_file_invalid', 422, { fileName: source.name });
    }
    // WEBP, GIF, TIFF and AVIF become a page; one that cannot be read is printed apart as the others are.
    if (!['pdf', 'jpg', 'png'].includes(source.type)) {
      const converted = await normalizeUploadedCvBuffer(buffer, { maxImageInputBytes: MAX_DOCUMENT_BYTES });
      files.push(converted ? { ...source, type: 'pdf', buffer: converted.buffer } : { ...source, separate: true });
      continue;
    }
    files.push({ ...source, buffer });
  }

  const buffer = await buildPostalApplicationPacket({
    locale: draft?.language || order?.locale || 'it',
    jobTitle: draft?.job?.title || order?.jobTitle || '',
    companyName: order?.companyName || '',
    postalSubmission: flow.postalSubmission,
    coverLetterText: includeHandwrittenLetter ? draft?.coverLetter?.text || '' : '',
    includeHandwrittenLetter,
    checklist: postalPacketChecklist({ draft, flow, orderId, locale: draft?.language || order?.locale || 'it' }),
    files,
  });
  return { buffer, contentType: POSTAL_PACKET_CONTENT_TYPE, fileName: POSTAL_PACKET_FILE_NAME };
}

/**
 * What the candidate keeps once the application left (owner decision 2026-10-03): the files the runner
 * recorded as sent or, for an older order and a record of which nothing can be signed, the stored letter
 * PDF and the CV that leaves (cvToSend). A WhatsApp application leaves from the candidate's phone and the
 * candidate chooses the CV they send in the chat (owner decision 2026-10-03): the letter, the tailored CV,
 * highlighted when there is one (`suggested`, never stored as a choice), and their own CV. Only keys in
 * the order's folder; the Word copies go beside the letter and the tailored CV.
 * @returns {{source:'sent'|'prepared', whatsapp:boolean, files:Array<{kind:string, name:string, key:string, word:string[], suggested:boolean}>}|null}
 */
export function keptDocumentsOf({ order, orderId, flow, draft }) {
  if (flow?.state !== 'submitted' || !draft) return null;
  const whatsapp = order?.submissionChannel === 'whatsapp';
  const copies = wordCopiesOf({ flow, draft });
  const cv = cvToSend(draft, flow, order);
  const wordFor = (kind) => [
    ...((kind === 'letter' || kind === 'dossier') && copies.letter ? ['letter.docx'] : []),
    ...((kind === 'cvTailored' || (kind === 'dossier' && cv.cv === 'tailored')) && copies.cv ? ['cv.docx'] : []),
  ];
  // A key outside the order's folder is never signed (resolveCvLink hands an https:// value back as it is).
  const inFolder = (file) => isAssistedApplicationCvKey(orderId, file.key);
  const cvKindOf = (key) => (key === draft.tailoredCv?.pdfKey ? 'cvTailored' : key === draft.tailoredCv?.inplace?.docxKey ? 'cvInplace' : 'cvOriginal');
  const recorded = (whatsapp ? [] : Array.isArray(draft.sent?.files) ? draft.sent.files : [])
    .filter((file) => KEPT_KINDS.has(file?.kind))
    .map((file) => {
      const key = String(file.key || '');
      return { kind: file.kind === 'cv' ? cvKindOf(key) : file.kind, name: clean(file.name, 160) || key.split('/').pop(), key };
    })
    .filter(inFolder);
  let files = recorded;
  if (!files.length) {
    const { name } = candidateWithEdits({ order, draft, flow }).identity;
    const language = draft.language || 'it';
    // WhatsApp: the tailored CV first (the same as the original when there is none), then the candidate's own.
    const cvs = whatsapp
      ? [cvToSend(draft, { ...flow, cvChoice: 'tailored' }, order), cvToSend(draft, { ...flow, cvChoice: 'original' }, order)]
      : [cv];
    files = [
      { kind: 'letter', name: applicationFileName('letter', { name, language, extension: 'pdf' }), key: String(draft.coverLetterPdfKey || '') },
      ...cvs.filter((item, index) => cvs.findIndex((other) => other.key === item.key) === index)
        .map((item) => ({ kind: CV_KEPT_KIND[item.cv], name: applicationFileName('cv', { name, language, extension: item.extension }), key: item.key })),
    ].filter(inFolder);
  }
  return {
    source: recorded.length ? 'sent' : 'prepared',
    whatsapp,
    files: withSuggestion(files.slice(0, MAX_KEPT_FILES).map((file) => ({ ...file, word: wordFor(file.kind) })), whatsapp),
  };
}

/** WhatsApp: the tailored CV is highlighted only while the candidate has another CV listed to choose instead. */
function withSuggestion(files, whatsapp) {
  const choosing = whatsapp && files.filter((file) => CV_KEPT_KINDS.has(file.kind)).length > 1;
  return files.map((file) => ({ ...file, suggested: choosing && file.kind === 'cvTailored' }));
}

/**
 * The HTTP answer (functions/index.js): a Word copy as a download no cache keeps, everything else as JSON.
 * @param {{set:Function, status:Function}} res
 * @param {{status:number, body?:object, file?:{buffer:Buffer, contentType:string, fileName:string}}} answer handleAssistedApplicationReview's result
 */
export function sendReviewResponse(res, { status, body, file, noStore }) {
  if (noStore) res.set({ 'Cache-Control': 'private, no-store' });
  if (file) {
    res.set({
      'Content-Type': file.contentType,
      'Content-Disposition': `attachment; filename="${file.fileName}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.status(status).send(file.buffer);
  }
  return res.status(status).json(body);
}

export function buildReviewPayload({ order, orderId = '', flow, draft, round, coverLetterUrl, tailoredCvUrl = null, inPlaceCvUrl = null, originalCvUrl = null, documentUrls = {}, keptDocuments = null, submission = {}, answerEvidence = [],
  communicationLocale = order?.locale || 'it', editSnapshotSecret = '', nowMs = Date.now(), visibleAnswers = null, answerMemory = null,
  afterSendEnabled = false, conciergeOfferAvailable = false, relatedPublicJob = null }) {
  const locale = normalizeAnswerCommunicationLocale(communicationLocale)
    || normalizeAnswerCommunicationLocale(order?.locale) || 'it';
  const current = Number(flow?.round) || 1;
  const state = flow?.state || 'drafting';
  // The answers shown are candidateVisibleAnswers' (the handler passes the ones its revisions hash).
  const candidateFlow = { ...candidateEditFlow({ orderId, order, flow, draft, nowMs }),
    answers: visibleAnswers || candidateVisibleAnswers({ orderId, order, flow, draft, nowMs }) };
  const { profile, answers: candidateAnswers, platformFacts, candidateAnswerDefaultSuppressionIds,
    candidateAnswerSuppressedQuestionContracts } = candidateWithEdits({ order, draft, flow: candidateFlow, locale });
  const answerProjectionOptions = { locale, facts: platformFacts, suppressDefaultQuestionIds: candidateAnswerDefaultSuppressionIds,
    candidateAnswerSuppressedQuestionContracts };
  const { answers, defaults } = withOperationalQuestionAnswers(draft?.questions, candidateAnswers, answerProjectionOptions);
  const askedQuestions = questionsForCandidate(draft?.questions, profile, candidateAnswers, candidateFlow.questionAnswers, draft);
  // Owner directive 2026-11-10 (DECISIONS.md: «modificabili, non bloccanti»): every answer the platform gives
  // (a rule, the CV, a decision of the engine) is shown, already filled in and editable, with where it comes
  // from. It never counts as open: only a question nobody answered holds the approval (openRequired below).
  const visibleQuestions = askedQuestions;
  const answerOrigins = answerOriginsForQuestions({ questions: askedQuestions, answers, answerEvidence, flow: candidateFlow });
  const confirmationFlow = { ...candidateFlow, answerOrigins };
  // The candidate's own earlier answer to the same general question (assistedApplicationAnswerMemory.js): a proposal
  // already filled in and editable, with its origin; never for a question that has an answer, a CV proposal or a platform one.
  const remembered = answerMemory
    ? answerMemoryProposals({ memory: answerMemory, userId: order?.userId, questions: visibleQuestions, locale, order, draft, answers, nowMs })
    : {};
  const questions = visibleQuestions.map((question) => {
    const view = { ...questionView(question, nowMs, draft?.factSources?.text || ''),
      ...(remembered[question.id] && !defaults[question.id] && !String(question.suggestedAnswer ?? '').trim()
        ? { suggestedAnswer: remembered[question.id].answer, answerFromMemory: { savedAt: remembered[question.id].savedAt } } : {}),
      ...(defaults[question.id] ? { answeredByPlatform: true, answerProvenance: platformAnswerProvenance(defaults[question.id]) } : {}),
      // An answer the CV gives (owner decisions 2026-11-10) is shown as the proposal it is, with the CV
      // passages it rests on; a plausible description has none of its own.
      ...(isCvAnswerDefault(defaults[question.id]) ? {
        suggestedAnswer: defaults[question.id].value,
        answerEvidence: defaults[question.id].evidence,
        answerFromCv: defaults[question.id].origin,
      } : {}),
      // A choice of the decision engine (2026-11-10): its value is the proposal shown in the field, with the
      // owner's principle it rests on.
      ...(isDecisionAnswerDefault(defaults[question.id]) ? {
        suggestedAnswer: defaults[question.id].value,
        answerDecisionPrinciple: defaults[question.id].principle,
      } : {}),
      // A platform rule (relocation, other sites, the residence region, the start date…) fills the field on the
      // first read too, without waiting for the draft mirror the recovery writes.
      ...(defaults[question.id] && !isCvAnswerDefault(defaults[question.id]) && !isDecisionAnswerDefault(defaults[question.id])
        && String(defaults[question.id].value ?? '').trim() && !String(question.suggestedAnswer ?? '').trim()
        ? { suggestedAnswer: defaults[question.id].value } : {}) };
    // The group of the review page (assistedApplicationReviewGroups.js): from what the server holds, not from what the candidate types.
    const hasShown = (value) => Array.isArray(value) ? value.length > 0 : String(value ?? '').trim() !== '';
    const shown = String(answers[question.id] ?? '').trim() ? answers[question.id] : view.suggestedAnswer || view.suggested || '';
    // An empty field is classified by the kind of question (no answer yet to read the rule on).
    const portable = candidateAnswerScope(question, hasShown(shown) ? shown : undefined, nowMs) === 'candidate';
    const grouped = { ...view, group: reviewQuestionGroup({ value: shown, portable,
      byPlatform: Boolean(defaults[question.id] || view.suggestedAnswer || view.suggested) && !view.answerFromMemory,
      remembered: Boolean(view.answerFromMemory) }),
      ...(portable ? { savesToProfile: true } : {}) };
    if (question.id !== 'work_permit') return grouped;
    const { options, value } = permitQuestionView(view.options, answers.work_permit);
    answers.work_permit = value;
    return { ...grouped, options };
  });
  const openRequired = questions.filter((question) => question.required
    && (!String(answers[question.id] ?? '').trim() || !requiredPortalConsentAffirmed(question, answers[question.id])));
  const suggestedAnswerIds = new Set(questions.filter((question) => question.suggestedAnswer).map((question) => question.id));
  const answerSuggestionDismissals = flow?.answerSuggestionDismissals;
  const dismissedAnswerSuggestionIds = Number(answerSuggestionDismissals?.round) === current
    && Array.isArray(answerSuggestionDismissals?.ids)
    ? [...new Set(answerSuggestionDismissals.ids.filter(id => typeof id === 'string' && suggestedAnswerIds.has(id)))].slice(0, 80)
    : [];
  // School reports, test results… the posting requires besides the CV and the letter.
  const documents = documentsView(draft, flow, documentUrls);
  const openDocuments = openRequiredDocuments(draft, flow?.documents || {}, flow);
  const postalPacket = flow?.postalSubmission?.enabled === true
    ? postalPacketReadiness({ order, orderId, flow, draft })
    : null;
  const channel = draft?.channel || {};
  // With what the candidate changed on this page (assistedApplicationCandidateEdits.js).
  const formAnswers = formAnswersWithEdits({ order, draft, flow: candidateFlow, locale });
  const applicationEmail = channel.type === 'email' && draft?.applicationEmail
    ? { to: draft.applicationEmail.to, subject: draft.applicationEmail.subject,
      body: operationalEmailBody(draft, candidateAnswers, { facts: platformFacts, suppressDefaultQuestionIds: candidateAnswerDefaultSuppressionIds,
        candidateAnswerSuppressedQuestionContracts }) }
    : null;
  const editSnapshot = candidateEditSnapshot({ secret: editSnapshotSecret, orderId, order, flow, draft,
    communicationLocale: locale, nowMs });
  const stale = round !== current;
  const ready = Boolean(draft && draft.status === 'ready' && Number(draft.round) === current);
  return {
    ok: true,
    stale,
    // The link of the round the candidate just sent back: the next version is
    // being prepared, which is what the page says (not "an older version").
    preparingNext: stale && current === Number(round) + 1 && ['regenerating', 'drafting', 'owner_review'].includes(state),
    state,
    round: current,
    // Of the drafts the candidate was shown, not of the round's number: one Valerie regenerated before it
    // reached them cost them nothing (assistedApplicationFlow.js roundsShown).
    roundsLeft: Math.max(0, MAX_REVIEW_ROUNDS - roundsShown(flow).length),
    deadlineAt: state === 'candidate_review' ? flow?.deadlineAt || null : null,
    locale,
    job: {
      title: draft?.job?.title || order?.jobTitle || '',
      company: order?.companyName || '',
      jobUrl: order?.jobUrl || '',
      applyUrl: channel.applyUrl || draft?.job?.applyUrl || '',
      channel: channel.type || null,
      channelLabel: channel.label || null,
      ...(state === 'submitted' && afterSendEnabled && channel.type !== 'whatsapp' && order?.submissionChannel !== 'whatsapp'
        ? { relatedMatch: relatedJobMatchSourceOf(order, relatedPublicJob) } : {}),
    },
    ...(state === 'submitted' && afterSendEnabled && channel.type !== 'whatsapp' && order?.submissionChannel !== 'whatsapp'
      ? { conciergeOfferAvailable: conciergeOfferAvailable === true } : {}),
    postalSubmission: flow?.postalSubmission?.enabled === true ? {
      recipient: clean(flow.postalSubmission.recipient, 200),
      address: cleanBlock(flow.postalSubmission.address, 1000),
      deadline: clean(flow.postalSubmission.deadline, 160),
      envelopeMarking: clean(flow.postalSubmission.envelopeMarking, 200),
      instructions: cleanBlock(flow.postalSubmission.instructions, 2000),
      officialFormUrl: safeHttpsUrl(flow.postalSubmission.officialFormUrl),
    } : null,
    postalPacket,
    // A WhatsApp application: done once the candidate has its link and steps
    // (the «inviata» e-mail); the page repeats the link.
    whatsappUrl: whatsappUrlOf(order, state),
    ready,
    coverLetter: draft ? { subject: draft.coverLetter?.subject || '', text: draft.coverLetter?.text || '' } : null,
    coverLetterUrl: coverLetterUrl || null,
    originalCvUrl: originalCvUrl || null,
    applicationEmail,
    formAnswers: formAnswers.map((field) => fieldView(field, { draft, flow: candidateFlow, locale })),
    editSnapshot,
    editLimits: TEXT_LIMITS,
    editedAt: draft?.candidateEditedAt || null,
    questions,
    // The posting's decisive requirements the CV does not show, said above the questions (null: a full match).
    fit: ready ? fitNoticeOf(draft) : null,
    answers: Object.fromEntries(questions.map((question) => [question.id, String(answers[question.id] ?? '')])),
    dismissedAnswerSuggestionIds,
    // What the candidate wrote and a save could not take: back in its field, or listed when its question is gone.
    keptAnswers: keptAnswersView(flow, { questions, answers, round: current }),
    answerQuestionSnapshots: answerConfirmationSnapshotsFor({ userId: order?.userId, orderId, order, flow: confirmationFlow,
      questions: askedQuestions, draft, communicationLocale: locale, nowMs }),
    documents,
    documentLimits: { maxBytes: MAX_DOCUMENT_BYTES, maxFiles: MAX_FILES_PER_DOCUMENT },
    feedback: (flow?.feedback || []).map((item) => ({ round: item.round, text: item.text })),
    feedbackMaxChars: MAX_FEEDBACK_CHARS,
    // The tailored ATS CV (sent unless the candidate chooses their original).
    tailoredCv: draft?.tailoredCv?.status === 'ready' ? {
      url: tailoredCvUrl,
      choice: cvChoiceOf(draft, flow),
      // The candidate's own Word file with the adapted lines: how many went in, how many kept the CV's line.
      inplace: inPlaceReady(draft) ? {
        url: inPlaceCvUrl,
        patched: (draft.tailoredCv.inplace.patched || []).length,
        kept: (draft.tailoredCv.inplace.skipped || []).length,
      } : null,
      // The file is back once the choices match the layout LibreOffice checked.
      inplaceNeedsPageCheck: draft.tailoredCv.inplace?.status === 'fallback' && draft.tailoredCv.inplace.reason === 'needs_page_check',
      // The optional photo: customary in German-speaking Switzerland, optional elsewhere.
      photo: Boolean(flow?.photo?.key),
      // Given is not printed: the page says "included" only when the PDF it links carries the photo.
      photoPrinted: Boolean(flow?.photo?.key) && tailoredCvCarriesPhoto(draft),
      photoAdvice: photoAdvice(draft.language),
      photoMaxBytes: MAX_PHOTO_BYTES,
      // What the tailored CV changed, line by line, with the candidate's choices.
      changes: cvChangesView(draft, flow),
      // The permit G left out: the nationality given is not one of the EU or EFTA (decision 3), the page says why.
      permitOmitted: permitOmitted(profile.permitStatus, profile.nationality),
    } : null,
    // The editable Word copies the server builds on request: never stored, never a CV choice.
    word: wordCopiesOf({ flow, draft }),
    // After the sending: what the candidate keeps (keptDocumentsOf), with signed links.
    keptDocuments: state === 'submitted' && keptDocuments?.files?.length ? keptDocuments : null,
    ats: draft?.ats ? { original: atsView(draft.ats.original), tailored: atsView(draft.ats.tailored) } : null,
    can: {
      approve: !stale && state === 'candidate_review' && openRequired.length === 0 && openDocuments.length === 0
        && (flow?.postalSubmission?.enabled !== true || postalPacket?.ready === true),
      reject: !stale && state === 'candidate_review',
      withdraw: !stale && canWithdrawApplication({ order, flow, draft, submission }),
      answer: !stale && (state === 'candidate_review' || state === 'needs_candidate_action'),
      uploadDocuments: !stale && DOCUMENT_STATES.has(state) && documents.length > 0,
      confirmSubmitted: !stale && state === 'candidate_handoff'
        && (flow?.postalSubmission?.enabled !== true || postalPacket?.ready === true),
      chooseCv: !stale && state === 'candidate_review' && draft?.tailoredCv?.status === 'ready',
      // A tailored CV kept on the draft can be rebuilt with a photo (drafts from before it was kept cannot).
      uploadPhoto: !stale && state === 'candidate_review' && draft?.tailoredCv?.status === 'ready' && Boolean(draft.tailoredCv.cv),
      reviewCvLines: !stale && state === 'candidate_review' && draft?.tailoredCv?.status === 'ready' && Boolean(draft.tailoredCv.cv),
      edit: !stale && state === 'candidate_review' && ready,
    },
  };
}

async function loadAll(db, orderId, { documentEmail = false } = {}) {
  const [orderSnapshot, flowSnapshot, draftSnapshot, submissionSnapshot] = await Promise.all([
    orderRefFor(db, orderId).get(),
    flowRefFor(db, orderId).get(),
    draftRefFor(db, orderId).get(),
    submissionRefFor(db, orderId).get(),
  ]);
  if (!orderSnapshot.exists || !flowSnapshot.exists) throw new ReviewError('not_found', 404);
  const storedOrder = orderSnapshot.data() || {};
  return {
    order: documentEmail ? await withRegisteredCandidateEmail(storedOrder) : storedOrder,
    flow: flowSnapshot.data() || {},
    draft: draftSnapshot.exists ? draftSnapshot.data() || null : null,
    submission: submissionSnapshot.data() || {},
  };
}

/**
 * The answers kept, each checked with its question's rule, the same check the
 * page runs while the candidate types (functions/src/lib/answerRules.js). Any
 * failure refuses the whole save with a message per field; what was written is kept apart
 * (assistedApplicationKeptAnswers.js), and a text longer than the rule allows is refused, never cut.
 * @param {object} [stored] the answers as stored: one kept unchanged is not checked again
 */
export function sanitizeAnswers(raw, draft, nowMs = Date.now(), locale = 'it', stored = {}, questionAnswers = {}, order = {}) {
  const { profile, answers } = candidateWithEdits({ order, draft, flow: { answers: stored, questionAnswers } });
  const allowed = new Map(questionsForCandidate(draft?.questions, profile, answers, questionAnswers, draft).map((question) => [question.id, question]));
  const todayIso = zurichToday(nowMs);
  const out = {};
  const fields = {};
  for (const [id, value] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
    const question = allowed.get(id);
    if (!question) continue;
    const text = clean(value, ANSWER_READ_CHARS);
    // An answer kept as stored never blocks the save (a legacy permit, the owner's free text: decision 10).
    if (text === clean(stored?.[id], ANSWER_READ_CHARS)) {
      out[id] = text;
      continue;
    }
    // Clearing an answer is always allowed; an open required one is caught on approval.
    const view = { ...question, required: false, minDate: minDateFor(question, nowMs) };
    const result = validateAnswer(text, view, { todayIso });
    if (!result.ok) {
      fields[id] = answerMessage(result, view, locale);
      continue;
    }
    out[id] = text;
  }
  if (Object.keys(fields).length) throw new ReviewError('invalid_answers', 400, { fields });
  return out;
}

/**
 * The candidate's changes to the letter, the e-mail and the fields, before
 * approving (no flow event: the submission reads them). The letter PDF is
 * rebuilt when its text or the header (name, phone, place) changes, and the
 * tailored CV when a value it prints changes (decision 7); the candidate's
 * own words become a fact source, and the texts are judged with the status
 * the candidate has now.
 */
async function saveCandidateEdits({ db, bucket, orderId, order, flow, draft, body, nowMs, communicationLocale, editSnapshotGuard }) {
  const locale = normalizeAnswerCommunicationLocale(communicationLocale)
    || normalizeAnswerCommunicationLocale(order?.locale) || 'it';
  const editFlow = candidateEditFlow({ orderId, order, flow, draft, nowMs });
  const plan = planCandidateEdits(body, { order, draft, flow: editFlow, locale, nowMs });
  if (Object.keys(plan.errors).length) throw new ReviewError('invalid_edits', 400, { fields: plan.errors });
  if (!plan.changed.length) return [];
  const nextFlow = { ...flow, formOverrides: { ...(flow.formOverrides || {}), ...plan.overrides } };
  const next = { ...draft, ...plan.draftPatch };
  const factSources = factSourcesNow({ order, draft: next, flow: nextFlow }, {
    ...(draft.factSources || {}),
    candidate: [draft.factSources?.candidate || '', plan.candidateText].filter(Boolean).join('\n').slice(-MAX_CANDIDATE_SOURCE),
  });
  const motivation = Object.fromEntries((next.formAnswers || []).map((field) => [field.key, field.value]));
  const factCheck = checkDraftTexts({
    coverLetter: next.coverLetter?.text,
    emailSubject: next.applicationEmail?.subject,
    emailBody: next.applicationEmail?.body,
    motivationShort: motivation.motivationShort,
    whyCompany: motivation.whyCompany,
  }, factSources, { language: draft.language });

  // Rebuilt PDFs get a key of their own (a refused request deletes only its own); null: the letter PDF stays.
  let coverLetterPdfKey = null;
  let coverLetterRenderer = null;
  if ((plan.draftPatch.coverLetter || plan.identityChanged) && bucket) {
    const rebuilt = await rebuildLetterPdf({ order, orderId, draft: next, flow: nextFlow, letter: next.coverLetter, nowMs });
    coverLetterPdfKey = `assisted-application-uploads/${orderId}/ai-cover-letter-r${draft.round || 1}-candidate-${nowMs}-${randomUUID().slice(0, 8)}.pdf`;
    coverLetterRenderer = rebuilt.renderer;
    await bucket.file(coverLetterPdfKey).save(rebuilt.pdf, { contentType: 'application/pdf', resumable: false });
  }
  // The tailored CV is rebuilt when a value it prints changed: the header, the personal data, LinkedIn, languages.
  const tailored = tailoredCvChanges({ order, draft, flow, nextDraft: next, nextFlow })
    ? await rebuildCvToCommit({ bucket, order, orderId, draft: next, flow: nextFlow, nowMs, created: [coverLetterPdfKey] })
    : null;
  await commitRebuild({
    db, bucket, orderId, flow, draft, nowMs,
    // Every edit builds on the letter and the texts on the draft (fact-checked again), rebuilt or not.
    edits: true,
    editSnapshotGuard,
    created: [coverLetterPdfKey, tailored?.pdfKey],
    // Only the fields this request changed: the merge leaves the others as another request wrote them.
    flowPatch: Object.keys(plan.overrides).length ? { formOverrides: plan.overrides } : null,
    draftPatch: {
      ...plan.draftPatch,
      factSources,
      factCheck: { ...factCheck, basis: draft.factCheck?.basis || null },
      // With the writer that produced the letter now on the draft.
      ...(coverLetterPdfKey ? { coverLetterPdfKey, coverLetterRenderer } : {}),
      ...(tailored ? { tailoredCv: { pdfKey: tailored.pdfKey, renderer: tailored.renderer, photo: tailored.photo, size: tailored.size } } : {}),
      candidateEditedAt: nowMs,
    },
  });
  if (tailored) await deleteStored(bucket, orderId, [supersededPhotoPdf(draft)]);
  await orderRefFor(db, orderId).collection('events').doc().set(buildAssistedApplicationEvent('automation_candidate_edited', {
    actor: 'candidate',
    changed: plan.changed,
    fields: Object.keys(plan.overrides),
  }));
  return plan.changed;
}

const CV_CHOICE_USES = new Set(['adapted', 'original', 'own']);
const MAX_OWN_CV_LINE = 300;

/** The tailored CV's changes as the review page shows them: the summary and each rewritten line, original beside adapted. */
export function cvChangesView(draft, flow) {
  const cv = draft?.tailoredCv?.cv;
  if (!cv) return null;
  const choices = cvChoicesOf(draft, flow);
  const view = (id, adapted, original) => ({ id, adapted, original, use: choices[id]?.use || 'adapted', text: choices[id]?.text || '' });
  return {
    summary: cv.summary ? view('summary', cv.summary, String(draft.profile?.summary || '')) : null,
    roles: (cv.experience || [])
      .map((role, index) => ({ role, index }))
      .filter(({ role }) => role.rewritten && role.lines?.length)
      .map(({ role, index }) => ({
        title: cv.localized?.experience?.find((item) => Number(item?.index) === index)?.role || role.role,
        employer: role.employer,
        lines: role.lines.map((line) => view(line.id, line.text, line.original)),
      })),
  };
}

/**
 * The candidate's line-by-line choices on the tailored CV (idea of
 * Resume-Matcher, per line instead of all or nothing): the adapted text, the
 * CV's own line or the candidate's own words. The fact gate runs again on the
 * result (the candidate's own words vouch for themselves, as letter edits do)
 * and the PDF is rebuilt.
 */
async function saveCvLineChoices({ db, bucket, orderId, order, flow, draft, body, nowMs }) {
  const cv = draft.tailoredCv.cv;
  const known = new Map([
    ...(cv.summary ? [['summary', { original: String(draft.profile?.summary || '') }]] : []),
    ...(cv.experience || []).flatMap((role) => (role.lines || []).map((line) => [line.id, line])),
  ]);
  const choices = {};
  const fields = {};
  for (const [id, raw] of Object.entries(body.choices && typeof body.choices === 'object' ? body.choices : {})) {
    const line = known.get(id);
    if (!line || !raw || !CV_CHOICE_USES.has(raw.use)) continue;
    if (raw.use === 'original' && !line.original) { fields[id] = 'no_original'; continue; }
    const text = raw.use === 'own' ? clean(raw.text, MAX_OWN_CV_LINE + 1) : '';
    if (raw.use === 'own' && (!text || text.length > MAX_OWN_CV_LINE)) { fields[id] = text ? 'too_long' : 'empty'; continue; }
    choices[id] = raw.use === 'own' ? { use: 'own', text } : { use: raw.use };
  }
  if (Object.keys(fields).length) throw new ReviewError('invalid_cv_choices', 400, { fields });
  const applied = applyCvLineChoices(cv, choices, { profile: draft.profile });
  const facts = checkTailoredCvFacts(applied, {
    cvText: draft.factSources?.text || '',
    profile: draft.profile,
    answers: { ...(flow.answers || {}), own: ownChoiceTexts(choices).join('\n'), candidate: draft.factSources?.candidate || '' },
  });
  if (!facts.ok) throw new ReviewError('cv_fact_check_failed', 409, { unsupported: facts.unsupported.map((item) => item.token).slice(0, 5) });
  const cvChoicesRound = Number(draft.round) || 1;
  const nextFlow = { ...flow, cvChoices: choices, cvChoicesRound };
  const rebuilt = await rebuildCvToCommit({ bucket, order, orderId, draft, flow: nextFlow, nowMs });
  if (!rebuilt) throw new ReviewError('not_allowed', 409);
  // The same choices in the candidate's own Word file, when there is one.
  const inplace = await rebuildInPlaceDocx({ bucket, order, draft, flow: nextFlow });
  await commitRebuild({
    db, bucket, orderId, flow, draft, nowMs,
    created: [rebuilt.pdfKey],
    flowPatch: { cvChoices: choices, cvChoicesRound },
    draftPatch: { tailoredCv: { pdfKey: rebuilt.pdfKey, renderer: rebuilt.renderer, photo: rebuilt.photo, size: rebuilt.size, ...(inplace ? { inplace } : {}) } },
  });
  await deleteStored(bucket, orderId, [supersededPhotoPdf(draft)]);
  await orderRefFor(db, orderId).collection('events').doc().set(buildAssistedApplicationEvent('automation_candidate_cv_reviewed', {
    actor: 'candidate',
    kept: Object.values(choices).filter((choice) => choice.use === 'adapted').length,
    original: Object.values(choices).filter((choice) => choice.use === 'original').length,
    own: Object.values(choices).filter((choice) => choice.use === 'own').length,
  }));
  return choices;
}

/**
 * The candidate's photo for the tailored CV: given (a JPG or PNG by its bytes,
 * at most 2 MB; another image, or a larger one, is converted and reduced) or taken back. The tailored CV is rebuilt with or without it;
 * the photo lives in the order's folder, so the retention deletes it with the
 * order. A photo taken back or replaced is deleted at once, with the PDF that
 * carried it.
 */
async function savePhotoChange({ db, bucket, orderId, order, flow, draft, action, body, nowMs }) {
  if (!bucket) throw new ReviewError('storage_unavailable', 503);
  let photo = null;
  if (action === 'photo_upload') {
    let buffer = uploadedBytes(body, 'photo_too_large');
    let type = classifyUploadedFile(buffer, body.fileName);
    if (!PHOTO_TYPES.has(type) || buffer.length > MAX_PHOTO_BYTES) {
      if (!detectRasterImage(buffer)) throw new ReviewError('photo_type_not_allowed');
      const fitted = await fitPhoto(buffer, { maxBytes: MAX_PHOTO_BYTES });
      if (!fitted) throw new ReviewError('photo_unreadable');
      ({ buffer, type } = fitted);
    }
    // A JPG cut on the way passes the first-bytes check and Typst prints what arrived, half grey: refused here.
    if (type === 'jpg' && !jpegIsWhole(buffer)) throw new ReviewError('photo_unreadable');
    const key = `assisted-application-uploads/${orderId}/photo-${nowMs}-${randomUUID().slice(0, 8)}.${type}`;
    await bucket.file(key).save(buffer, { ...uploadMetadata(type), resumable: false });
    photo = { key, detectedType: type, size: buffer.length, uploadedAt: nowMs };
  }
  let rebuilt;
  try {
    rebuilt = await rebuildTailoredCvPdf({ bucket, order, orderId, draft, flow: { ...flow, photo }, nowMs });
  } catch (error) {
    // Nothing names the new photo yet: it does not stay behind a failed request.
    await deleteStored(bucket, orderId, [photo?.key]);
    throw error;
  }
  const created = [photo?.key, rebuilt?.pdfKey];
  // Typst wrote the CV, but without the photo: it cannot read the image (a truncated PNG passes the
  // first-bytes check). The file is refused, nothing of it is kept, the state stays. With the
  // standard-font writer (the switch, or Typst failing on every document) the photo is kept, and the
  // page says it is not printed.
  const unreadable = Boolean(photo && rebuilt && !rebuilt.photo && rebuilt.renderer === 'typst');
  if (!rebuilt || unreadable) {
    await deleteStored(bucket, orderId, created);
    throw unreadable ? new ReviewError('photo_unreadable') : new ReviewError('not_allowed', 409);
  }
  await commitRebuild({
    db, bucket, orderId, flow, draft, nowMs, created,
    flowPatch: { photo },
    // `photo`: what the PDF carries, not what was given (the standard-font writer prints none).
    draftPatch: { tailoredCv: { pdfKey: rebuilt.pdfKey, renderer: rebuilt.renderer, photo: rebuilt.photo, size: rebuilt.size } },
  });
  // Only now, with the commit in, does no document name the photo it replaces.
  await deleteStored(bucket, orderId, [flow.photo?.key !== photo?.key ? flow.photo?.key : null, supersededPhotoPdf(draft)]);
  return Boolean(photo);
}

// The id the page gives an upload, the same when it sends the file again.
const UPLOAD_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** The bytes of an uploaded file. Refused: nothing in it, a program, or more than one request can carry. */
function uploadedBytes(body, tooLarge) {
  const base64 = String(body.contentBase64 || '');
  if (base64.length > MAX_UPLOAD_BASE64_CHARS) throw new ReviewError(tooLarge, 413, { maxBytes: MAX_DOCUMENT_BYTES });
  const buffer = Buffer.from(base64, 'base64');
  const refused = refusedUpload(buffer);
  if (refused) throw new ReviewError(refused === 'empty' ? 'file_empty' : 'file_is_program');
  if (buffer.length > MAX_DOCUMENT_BYTES) throw new ReviewError(tooLarge, 413, { maxBytes: MAX_DOCUMENT_BYTES });
  return buffer;
}

/**
 * One change to a requested document: a file uploaded, whatever its format
 * (owner rule of 2027-01-01: kept as it is, with a notice at most; its real
 * type from its bytes, the browser's verdict recorded as given), or a file removed. Nothing
 * else: a required document is given, or the application waits
 * (assistedApplicationExtraDocuments.js). A requirement that stands for several
 * entries of the posting keeps each file under the id it was given for.
 */
export async function saveDocumentChange({ db, bucket, orderId, flow, requested, action, body, nowMs }) {
  const flowRef = flowRefFor(db, orderId);
  const filesOf = (current) => documentFilesOf(current, orderId, requested);
  const canStoreFile = !requested.localOnly
    && requested.delivery !== 'service'
    && (requested.delivery !== 'offline' || flow?.postalSubmission?.enabled === true);
  if (action === 'document_upload') {
    if (!canStoreFile) throw new ReviewError('not_allowed', 409);
    const uploadId = UPLOAD_ID_RE.test(String(body.uploadId || '')) ? String(body.uploadId) : '';
    const alreadyGiven = (current) => Boolean(uploadId) && filesOf(current).some((file) => file.uploadId === uploadId);
    // The page sends the same file again when the answer was lost on the way: it is stored once.
    if (alreadyGiven(flow)) return;
    let buffer = uploadedBytes(body, 'file_too_large');
    let type = classifyUploadedFile(buffer, body.fileName);
    if (requested.kind === 'photo'
      && !photoFileAccepted(requested, { detectedType: type, size: buffer.length })) {
      // Within the portal's own limits when the image can be read; otherwise kept as given, and the page
      // says that another version is needed (documentsView `portalReady`).
      const fitted = await fitPhoto(buffer, {
        maxBytes: Math.min(MAX_PORTAL_PHOTO_BYTES, requested.maxBytes || MAX_PORTAL_PHOTO_BYTES),
        types: ['jpg', 'png'].filter((candidate) => photoFileAccepted(requested, { detectedType: candidate, size: 1 })),
      });
      if (fitted) ({ buffer, type } = fitted);
    }
    if (filesOf(flow).length >= MAX_FILES_PER_DOCUMENT) throw new ReviewError('too_many_files', 409);
    const key = `assisted-application-uploads/${orderId}/doc-${requested.id.slice(0, 30)}-${nowMs}-${randomUUID().slice(0, 8)}.${type}`;
    if (!bucket) throw new ReviewError('storage_unavailable', 503);
    await bucket.file(key).save(buffer, { ...uploadMetadata(type), resumable: false });
    // A JPG cut on the way opens half grey: kept, and never vouched for. Inside the grouped PDF of the
    // documents it is set apart (scripts/assisted-application/lib/dossier.mjs).
    const clientCheck = flow?.postalSubmission?.enabled === true || (type === 'jpg' && !jpegIsWhole(buffer))
      ? sanitizeClientCheck({ verdict: 'unreadable', version: body.clientCheck?.version })
      : sanitizeClientCheck(body.clientCheck);
    const file = { key, name: clean(body.fileName, 120) || `${requested.id}.${type}`, size: buffer.length, detectedType: type, uploadedAt: nowMs, clientCheck, ...(uploadId ? { uploadId } : {}) };
    let repeated = false;
    const added = await db.runTransaction(async (transaction) => {
      repeated = alreadyGiven((await transaction.get(flowRef)).data() || {});
      if (repeated) return false;
      const current = (await transaction.get(flowRef)).data() || {};
      if (filesOf(current).length >= MAX_FILES_PER_DOCUMENT) return false;
      const files = documentFilesOf(current, orderId, requested.id);
      transaction.set(flowRef, { documents: { [requested.id]: { files: [...files, file], exemption: null } }, updatedAt: nowMs }, { merge: true });
      return true;
    });
    if (!added) {
      await bucket.file(key).delete().catch(() => {});
      if (repeated) return;
      throw new ReviewError('too_many_files', 409);
    }
    return;
  }
  if (action === 'document_remove') {
    if (!canStoreFile) throw new ReviewError('not_allowed', 409);
    const fileId = String(body.fileId || '');
    let removed = null;
    await db.runTransaction(async (transaction) => {
      const current = (await transaction.get(flowRef)).data() || {};
      removed = filesOf(current).find((file) => documentFileId(file.key) === fileId) || null;
      if (!removed) return;
      transaction.set(flowRef, { documents: documentFilePatch(current, orderId, requested, removed.key), updatedAt: nowMs }, { merge: true });
    });
    if (!removed) throw new ReviewError('invalid_file');
    if (bucket) await bucket.file(removed.key).delete().catch(() => {});
    return;
  }
  if (action === 'document_set_prepared') {
    if (requested.delivery !== 'offline' || flow?.postalSubmission?.enabled === true) throw new ReviewError('not_allowed', 409);
    const prepared = body.prepared === true;
    await db.runTransaction(async (transaction) => {
      await transaction.get(flowRef);
      transaction.set(flowRef, {
        documents: { [requested.id]: { preparedAt: prepared ? nowMs : null, ...(prepared ? { exemption: null } : {}) } },
        updatedAt: nowMs,
      }, { merge: true });
    });
    return;
  }
  if (action === 'document_set_exemption') {
    const exemption = String(body.exemption || '');
    if (exemption && !(requested.exemptions || []).includes(exemption)) throw new ReviewError('invalid_exemption');
    let removed = [];
    await db.runTransaction(async (transaction) => {
      const current = (await transaction.get(flowRef)).data() || {};
      removed = exemption ? filesOf(current) : [];
      transaction.set(flowRef, {
        documents: { [requested.id]: { exemption: exemption || null, ...(exemption ? { files: [], preparedAt: null } : {}) } },
        updatedAt: nowMs,
      }, { merge: true });
    });
    if (bucket) await Promise.all(removed.map((file) => bucket.file(file.key).delete().catch(() => {})));
  }
}

/**
 * What a refused save could not take, written beside the answers (`flow.keptAnswers`), in its own transaction:
 * the round and the retention are read again. A failure here never hides why the save was refused.
 * @returns {Promise<string[]>} the ids really kept: the page keeps its own copy of every other one
 */
async function keepUnsavedAnswers({ db, orderId, round, entries, nowMs }) {
  if (!Object.keys(entries).length) return [];
  try {
    return await db.runTransaction(async (transaction) => {
      const [orderSnapshot, flowSnapshot] = await Promise.all([
        transaction.get(orderRefFor(db, orderId)), transaction.get(flowRefFor(db, orderId)),
      ]);
      const flow = flowSnapshot.data() || {};
      if (!orderSnapshot.exists || !flowSnapshot.exists || !retentionWriteAllowed(orderSnapshot.data(), Date.now())
        || (Number(flow.round) || 1) !== round) return [];
      const { map, kept } = nextKeptAnswers(flow.keptAnswers, { add: entries });
      transaction.set(flowRefFor(db, orderId), { keptAnswers: map, updatedAt: nowMs }, { mergeFields: ['keptAnswers', 'updatedAt'] });
      return kept;
    });
  } catch (error) {
    console.warn('[assistedApplicationReview] unsaved answers not kept', orderId, String(error?.code || error?.name || 'error').slice(0, 60));
    return [];
  }
}

/**
 * One save of answers from the order, flow and draft in `loaded`.
 * @returns {Promise<{response?:object, unmatched?:string[]}>} response: nothing left to save, answered as is;
 *   unmatched: the ids no question takes any more, kept as written
 */
async function saveReviewAnswers({ deps, claims, body, orderId, loaded: { order, flow, draft }, nowMs, checks }) {
  const orderContext = orderQuestionAnswerContext({ orderId, order, flow, draft, nowMs });
  const runnerContext = await loadRunnerAnswerContext({ db: deps.db, orderId, order, flow, draft, nowMs });
  const communicationLocale = normalizeAnswerCommunicationLocale(runnerContext.communicationLocale)
    || normalizeAnswerCommunicationLocale(order?.locale) || 'it';
  const displayLegacyAnswers = runnerContext.retained
    && flow?.orderQuestionAnswersEvidenceVersion !== ORDER_QUESTION_ANSWER_EVIDENCE_VERSION;
  const questionAnswers = runnerContext.retained
    ? { ...(displayLegacyAnswers ? flow?.questionAnswers || {} : {}), ...(runnerContext.flow.questionAnswers || {}), ...orderContext.orderAnswers }
    : { ...runnerContext.flow.questionAnswers, ...orderContext.orderAnswers };
  // The values the page showed: the one projection its revisions were made from.
  const storedAnswers = candidateVisibleAnswers({ orderId, order, flow, draft, runnerContext, nowMs });
  const reviewFlow = { ...runnerContext.flow, answers: storedAnswers, questionAnswers };
  const candidate = candidateWithEdits({ order, draft, flow: reviewFlow, locale: communicationLocale });
  const visibleQuestions = questionsForCandidate(draft?.questions, candidate.profile, candidate.answers, questionAnswers, draft);
  // What this request cannot save as an answer stays as written beside the answers, never dropped.
  const currentFlowRound = Number(flow?.round) || 1;
  const unsaved = (options) => keptAnswerEntries({ raw: body.answers, visible: visibleQuestions, all: draft?.questions,
    stored: storedAnswers, written: body.answersWritten, round: currentFlowRound, nowMs, ...options });
  const refuse = async (fields) => {
    const kept = await keepUnsavedAnswers({ db: deps.db, orderId, round: currentFlowRound, entries: unsaved({ fields }), nowMs });
    throw new ReviewError('invalid_answers', 400, { fields, kept });
  };
  let answers;
  try {
    answers = sanitizeAnswers(body.answers, draft, nowMs, communicationLocale, storedAnswers, questionAnswers, order);
  } catch (error) {
    if (error instanceof ReviewError && error.code === 'invalid_answers') await refuse(error.details?.fields || {});
    throw error;
  }
  const unmatched = unsaved({ onlyUnmatched: true });
  if (!Object.keys(answers).length) {
    const kept = await keepUnsavedAnswers({ db: deps.db, orderId, round: currentFlowRound, entries: unmatched, nowMs });
    throw new ReviewError('no_valid_answers', 400, kept.length ? { kept, unmatched: kept } : null);
  }
  // The kept texts this save settles: the questions it changes and those whose kept text the page showed.
  const shownKept = new Set((Array.isArray(body.keptAnswersShown) ? body.keptAnswersShown : []).map(String));
  const settled = Object.keys(answers).filter((id) => shownKept.has(id) || answerRevisionText(storedAnswers[id]) !== answerRevisionText(answers[id]));
  // Each answer against the stored value the page loaded (answerRevisions): one another save changed
  // meanwhile is either left alone (this page did not touch it: the newer answer stays) or a conflict
  // (both changed it). The same save sent twice finds its own value and goes through.
  const loadedRevisions = body.answerRevisions && typeof body.answerRevisions === 'object' && !Array.isArray(body.answerRevisions)
    ? body.answerRevisions : null;
  if (loadedRevisions) {
    const flowRound = Number(flow?.round) || 1;
    for (const id of Object.keys(answers)) {
      const loaded = loadedRevisions[id];
      if (typeof loaded !== 'string') continue;
      const revisionOf = (value) => answerRevision({ secret: claims.reviewSecret, orderId, round: flowRound, id, value });
      if (revisionOf(storedAnswers[id]) === loaded) continue;
      if (revisionOf(answers[id]) === loaded) {
        delete answers[id];
        continue;
      }
      if (answerRevisionText(storedAnswers[id]) === answerRevisionText(answers[id])) continue;
      throw new ReviewError('changed_meanwhile', 409);
    }
    if (!Object.keys(answers).length) {
      const kept = await keepUnsavedAnswers({ db: deps.db, orderId, round: currentFlowRound, entries: unmatched, nowMs });
      return { response: { status: 200, body: { ok: true, state: flow.state, ...(kept.length ? { unmatched: kept } : {}) } } };
    }
  }
  const currentRound = Number(runnerContext.flow?.round || flow?.round) || 1;
  const previousDismissals = runnerContext.flow?.answerSuggestionDismissals || flow?.answerSuggestionDismissals;
  const dismissedAnswerSuggestionIds = new Set(
    Number(previousDismissals?.round) === currentRound && Array.isArray(previousDismissals?.ids)
      ? previousDismissals.ids.filter(id => typeof id === 'string')
      : [],
  );
  for (const question of visibleQuestions) {
    const hasVerifiedSuggestion = Boolean(questionView(question, nowMs, draft?.factSources?.text || '').suggestedAnswer);
    if (!hasVerifiedSuggestion || !Object.hasOwn(answers, question.id)) continue;
    if (String(answers[question.id] ?? '').trim()) dismissedAnswerSuggestionIds.delete(question.id);
    else dismissedAnswerSuggestionIds.add(question.id);
  }
  const answerSuggestionDismissals = {
    round: currentRound,
    ids: [...dismissedAnswerSuggestionIds].slice(0, 80),
  };
  const displayedOrigins = answerOriginsForQuestions({ questions: visibleQuestions, answers: candidate.answers,
    answerEvidence: runnerContext.answerEvidence, flow: reviewFlow });
  const confirmationFlow = { ...reviewFlow, answerOrigins: displayedOrigins };
  const currentSnapshots = answerConfirmationSnapshotsFor({ userId: order?.userId, orderId, order, flow: confirmationFlow,
    questions: visibleQuestions, draft, communicationLocale, nowMs });
  const suppliedSnapshots = body.answerQuestionSnapshots && typeof body.answerQuestionSnapshots === 'object' && !Array.isArray(body.answerQuestionSnapshots)
    ? body.answerQuestionSnapshots : {};
  if (Object.keys(answers).some(id => !currentSnapshots[id] || suppliedSnapshots[id] !== currentSnapshots[id])) {
    const strict = deps.requireAnswerContracts === true;
    throw new ReviewError(strict ? 'answer_contract_required' : 'changed_meanwhile', 409,
      strict ? answerContractRequiredDetails : null);
  }
  // The questions are dynamic (one set per posting), so the fixed rules
  // above cannot catch placeholders or answers of the wrong kind. The
  // dependency is injected by functions/index.js so unit tests never call
  // a real provider and older callers remain fail-open when it is absent.
  if (deps.checkAnswers) {
    // One check per set of answers: a save read again after another tab's does not ask twice.
    const checkedKey = JSON.stringify(answers);
    if (!checks.has(checkedKey)) {
      checks.set(checkedKey, await deps.checkAnswers({
        questions: (draft?.questions || []).filter((question) => Object.hasOwn(answers, question.id)),
        answers,
        locale: communicationLocale,
        job: { title: draft?.job?.title || order?.jobTitle || '', company: order?.companyName || '' },
        todayIso: zurichToday(nowMs),
      }));
    }
    const check = checks.get(checkedKey);
    if (!check.ok) await refuse(check.fields || {});
  }
  // A status or an availability the tailored CV prints: rebuilt and committed with the answers, before the
  // event can dispatch the submission (decision 7).
  const confirmedOrigins = answerOriginsForQuestions({ questions: visibleQuestions, answers, answerEvidence: runnerContext.answerEvidence, flow: reviewFlow });
  await saveAnswersWithCv({ db: deps.db, bucket: deps.bucket, orderId, order, flow: confirmationFlow, draft, answers,
    answerQuestionSnapshots: suppliedSnapshots, answerSnapshotQuestions: visibleQuestions, confirmedAnswerOrigins: confirmedOrigins,
    answerSuggestionDismissals, nowMs, answerActor: 'candidate', communicationLocale, requireAnswerContracts: deps.requireAnswerContracts === true,
    readAnswers: storedAnswers, storedFlow: flow,
    keptAnswers: settled.length || Object.keys(unmatched).length ? { drop: settled, add: unmatched } : null });
  // A convenience, never a condition of the save: a failure here leaves the answers saved.
  if (deps.answerMemory === true) {
    try {
      await rememberFreeAnswers({ db: deps.db, orderId, order, questions: visibleQuestions, answers, locale: communicationLocale, draft, nowMs });
    } catch (error) {
      console.warn('[assistedApplicationReview] answer memory not saved', orderId, String(error?.message || error).slice(0, 120));
    }
  }
  return { unmatched: Object.keys(unmatched) };
}

/**
 * The save of the answers, tried again on top of another save that landed between its read and its commit
 * (two tabs, a slow check, a double click): read again, compared again answer by answer (`answerRevisions`),
 * so a real conflict still answers 409 and an answer of the other save is never written over. A page that
 * sends no revision for an answer cannot be compared: its conflict stays a 409, as before.
 */
async function saveAnswersOnTop({ deps, claims, body, orderId, round, loaded, nowMs }) {
  const revisions = body.answerRevisions && typeof body.answerRevisions === 'object' ? body.answerRevisions : {};
  const comparable = Object.keys(body.answers && typeof body.answers === 'object' ? body.answers : {})
    .every((id) => typeof revisions[id] === 'string' || !(loaded.draft?.questions || []).some((question) => question.id === id));
  const checks = new Map();
  let current = loaded;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await saveReviewAnswers({ deps, claims, body, orderId, loaded: current, nowMs, checks });
    } catch (error) {
      const overlapped = error instanceof CvCommitError && error.code === 'changed_meanwhile';
      if (!overlapped || !comparable || attempt >= ANSWER_SAVE_ATTEMPTS) throw error;
      current = await loadAll(deps.db, orderId, { documentEmail: true });
      if (Number(current.flow.round || 1) !== round) throw new ReviewError('stale_link', 409);
    }
  }
}

/**
 * @param {{method:string, query?:object, body?:object}} req
 * @param {{db, runEffect, bucket?, sendCascade?, getSecret?, signUrl?, nowMs?}} deps bucket: the order's Storage, for
 *   the files a request stores and the PDFs a change rebuilds
 * @returns {Promise<{status:number, body?:object, file?:{buffer:Buffer, contentType:string, fileName:string}}>} file: a Word
 *   copy (GET `file=letter.docx|cv.docx`), answered by sendReviewResponse
 */
export async function handleAssistedApplicationReview(req, deps) {
  const nowMs = deps.nowMs || Date.now();
  const method = String(req.method || 'GET').toUpperCase();
  try {
    if (method === 'GET') {
      const token = String(req.query?.t || '');
      const authorization = await authorize(token, { ...deps, nowMs });
      const { orderId, round, kind } = authorization;
      // Editable Word copies and the protected paper packet are built only for this signed page.
      if (req.query?.file !== undefined) {
        if (kind !== 'review') throw new ReviewError('not_found', 404);
        const { order, flow, draft } = await loadAll(deps.db, orderId, { documentEmail: true });
        const requestedFile = String(req.query.file);
        if (requestedFile === POSTAL_PACKET_FILE) {
          if (Number(flow.round || 1) !== round) throw new ReviewError('stale_link', 409);
          if (flow.state !== 'candidate_handoff' || flow?.postalSubmission?.enabled !== true || draft?.status !== 'ready') {
            throw new ReviewError('not_allowed', 409);
          }
          return { status: 200, file: await postalPacketFile({ bucket: deps.bucket, order, orderId, flow, draft }) };
        }
        if (!WORD_FILES.has(requestedFile)) throw new ReviewError('not_found', 404);
        const file = buildWordCopy(requestedFile, { order, orderId, flow, draft, nowMs });
        if (!file) throw new ReviewError('not_found', 404);
        return { status: 200, file };
      }
      if (kind === 'followup') {
        const [orderSnapshot, draftSnapshot, followupSnapshot] = await Promise.all([
          orderRefFor(deps.db, orderId).get(), draftRefFor(deps.db, orderId).get(), followupRefFor(deps.db, orderId).get(),
        ]);
        if (!orderSnapshot.exists || !followupSnapshot.exists) throw new ReviewError('not_found', 404);
        return { status: 200, body: followupReviewPayload({ order: orderSnapshot.data(), draft: draftSnapshot.data() || {}, followup: followupSnapshot.data(), n: round }) };
      }
      const { order, flow, draft, submission } = await loadAll(deps.db, orderId);
      const runnerContext = draft?.questions?.length
        ? await loadRunnerAnswerContext({ db: deps.db, orderId, order, flow, draft, nowMs })
        : { retained: true, flow };
      // The candidate may inspect and confirm a legacy answer on this page.
      // Keep that display-only projection here, but never pass it to the
      // runner/fill-kit path (loadRunnerAnswerContext remains fail-closed).
      const reviewFlow = {
        ...candidateReviewFlow(flow, runnerContext),
        ...(flow?.requestedDocumentsOverride === true ? {
          requestedDocumentsOverride: true,
          requestedDocuments: flow.requestedDocuments,
        } : {}),
        ...(flow?.postalSubmission ? { postalSubmission: flow.postalSubmission } : {}),
        ...(flow?.documents ? { documents: flow.documents } : {}),
      };
      // One signature per key and request: the letter can be both the review's and a kept file.
      const signed = new Map();
      const sign = (key) => {
        if (!key || !deps.signUrl) return null;
        if (!signed.has(key)) signed.set(key, deps.signUrl(key).catch(() => null));
        return signed.get(key);
      };
      const kept = keptDocumentsOf({ order, orderId, flow, draft });
      const documentFiles = flow?.postalSubmission?.enabled === true
        ? requiredDocumentsFor(draft, reviewFlow).filter((document) => !document.localOnly)
          .flatMap((document) => document.kind === 'photo'
            ? photoFilesOf(flow, orderId, document) : documentFilesOf(flow, orderId, document))
        : [];
      const [coverLetterUrl, tailoredCvUrl, inPlaceCvUrl, originalCvUrl, ...documentAndKeptUrls] = await Promise.all([
        sign(draft?.coverLetterPdfKey),
        sign(draft?.tailoredCv?.status === 'ready' ? draft.tailoredCv.pdfKey : null),
        sign(inPlaceReady(draft) ? draft.tailoredCv.inplace.docxKey : null),
        sign(isAssistedApplicationCvKey(orderId, order?.cvStorageKey) ? order.cvStorageKey : null),
        ...documentFiles.map((file) => sign(file.key)),
        ...(kept?.files || []).map((file) => sign(file.key)),
      ]);
      const documentUrls = Object.fromEntries(documentFiles.map((file, index) => [
        documentFileId(file.key), documentAndKeptUrls[index] || null,
      ]));
      const keptUrls = documentAndKeptUrls.slice(documentFiles.length);
      // Signed links only: the storage keys never reach the page. A file without a link is not offered.
      const keptDocuments = kept && {
        source: kept.source,
        whatsapp: kept.whatsapp,
        files: withSuggestion(kept.files
          .map((file, index) => ({ kind: file.kind, name: file.name, word: file.word, url: keptUrls[index] }))
          .filter((file) => file.url), kept.whatsapp),
      };
      const orderRef = orderRefFor(deps.db, orderId);
      const [employerResponse, employerResponseTimeline] = await Promise.all([
        loadEmployerResponse(orderRef, order),
        loadEmployerResponseTimeline(orderRef, order),
      ]);
      const afterSendEnabled = flow?.state === 'submitted'
        && await assistedApplicationAfterSendIsEnabled(deps.readConfig || getRemoteConfigValue);
      const relatedPublicJob = await relatedPublicMetadataFor(order, {
        enabled: afterSendEnabled,
        channelType: draft?.channel?.type || '',
        ...(deps.readAssistedPublicJob ? { readPublicJob: deps.readAssistedPublicJob } : {}),
      });
      const conciergeOfferCanShow = Boolean(afterSendEnabled
        && order?.submissionChannel !== 'whatsapp'
        && await applicationConciergeOfferAvailable({ db: deps.db, order, nowMs }));
      // One projection for what the page shows and for the revisions its save is compared with.
      const visibleAnswers = candidateVisibleAnswers({ orderId, order, flow, draft, runnerContext, nowMs });
      const answerMemory = deps.answerMemory === true && draft?.questions?.length
        ? await loadAnswerMemory({ db: deps.db, userId: order?.userId }) : null;
      const payload = buildReviewPayload({ order, orderId, flow: reviewFlow, draft, round, coverLetterUrl, tailoredCvUrl, inPlaceCvUrl, originalCvUrl, documentUrls, keptDocuments, submission,
        answerEvidence: runnerContext.answerEvidence,
        communicationLocale: normalizeAnswerCommunicationLocale(runnerContext.communicationLocale)
          || normalizeAnswerCommunicationLocale(order?.locale) || 'it', editSnapshotSecret: authorization.reviewSecret, nowMs, visibleAnswers, answerMemory,
        afterSendEnabled, conciergeOfferAvailable: conciergeOfferCanShow, relatedPublicJob });
      return { status: 200, body: { ...payload,
        // What each shown answer is stored as now: the save tells a newer answer from another tab
        // apart from a technical write, which never touches these values.
        answerRevisions: answerRevisionsFor({ secret: authorization.reviewSecret, orderId, round: Number(flow?.round) || 1,
          ids: (payload.questions || []).map((question) => question.id), answers: visibleAnswers }),
        // The files sent by e-mail that nobody gave a purpose yet, and those that did not arrive.
        receivedFiles: await receivedFilesForCandidate({ db: deps.db, orderId, order, draft, flow: reviewFlow, signUrl: sign }),
        employerResponse: employerResponseView(employerResponse),
        employerResponseTimeline: employerResponseTimelineView(employerResponseTimeline),
        // «Chi contattare in azienda»: people named on public pages, once the application is confirmed sent.
        companyContacts: await companyContactsFor({ db: deps.db, orderId, order, state: flow?.state, readConfig: deps.readConfig }),
      } };
    }
    if (method !== 'POST') return { status: 405, body: { ok: false, error: 'method_not_allowed' } };

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '');
    if (!ACTIONS.has(action) && !FOLLOWUP_ACTIONS.has(action) && !RECEIVED_FILE_ACTIONS.has(action)) throw new ReviewError('invalid_action');
    const claims = await authorize(String(body.t || ''), { ...deps, nowMs });
    const { orderId, round, kind } = claims;
    // A follow-up link acts only on its follow-up, a review link only on the review.
    if ((kind === 'followup') !== FOLLOWUP_ACTIONS.has(action)) throw new ReviewError('invalid_action');
    if (kind === 'followup') {
      const result = await decideFollowup({
        db: deps.db, orderId, n: round, decision: action === 'followup_send' ? 'send' : 'skip', nowMs, sendCascade: deps.sendCascade,
      });
      if (!result.ok && result.error === 'not_pending') throw new ReviewError('not_allowed', 409);
      return { status: 200, body: { ok: true, sent: Boolean(result.sent), stopped: Boolean(result.stopped) } };
    }
    if (action === 'document_recheck') {
      const currentFlow = (await flowRefFor(deps.db, orderId).get()).data() || {};
      if (currentFlow.postalSubmission?.enabled === true) throw new ReviewError('not_allowed', 409);
      const check = await recheckStoredDocument({ db: deps.db, bucket: deps.bucket, claims,
        documentId: String(body.documentId || ''), fileId: String(body.fileId || ''),
        now: () => deps.nowMs ?? Date.now(), secret: await (deps.getSecret || getReviewTokenSecret)(), body,
      });
      return { status: 200, noStore: true, body: { ok: true, ...check } };
    }
    const { order, flow, draft } = await loadAll(deps.db, orderId, { documentEmail: true });
    if (Number(flow.round || 1) !== round) throw new ReviewError('stale_link', 409);

    if (action === 'withdraw') {
      return {
        status: 200,
        body: await withdrawAssistedApplication({
          db: deps.db, orderId, round, withdrawalReason: body.withdrawalReason, nowMs,
        }),
      };
    }

    if (action === 'cv_choice') {
      // Which CV leaves: no flow event, the next submission reads it.
      const choice = String(body.cvChoice || '');
      if (!CV_CHOICES.has(choice) || draft?.tailoredCv?.status !== 'ready' || (choice === 'inplace' && !inPlaceReady(draft))) throw new ReviewError('invalid_cv_choice');
      if (flow.state !== 'candidate_review') throw new ReviewError('not_allowed', 409);
      await flowRefFor(deps.db, orderId).set({ cvChoice: choice, updatedAt: nowMs }, { merge: true });
      return { status: 200, body: { ok: true, state: flow.state, cvChoice: choice } };
    }
    if (action === 'edit') {
      if (flow.state !== 'candidate_review' || !draft || draft.status !== 'ready' || Number(draft.round) !== round) {
        throw new ReviewError('not_allowed', 409);
      }
      const runnerContext = draft?.questions?.length
        ? await loadRunnerAnswerContext({ db: deps.db, orderId, order, flow, draft, nowMs })
        : { retained: true, flow };
      const reviewFlow = candidateReviewFlow(flow, runnerContext);
      const communicationLocale = normalizeAnswerCommunicationLocale(runnerContext.communicationLocale)
        || await resolveAnswerCommunicationLocale({ db: deps.db, order })
        || normalizeAnswerCommunicationLocale(order?.locale) || 'it';
      const currentSnapshot = candidateEditSnapshot({ secret: claims.reviewSecret, orderId, order, flow: reviewFlow, draft,
        communicationLocale, nowMs });
      if (!sameCandidateEditSnapshot(body.editSnapshot, currentSnapshot)) throw new ReviewError('changed_meanwhile', 409);
      const changed = await saveCandidateEdits({ db: deps.db, bucket: deps.bucket, orderId, order, flow: reviewFlow, draft, body, nowMs,
        communicationLocale, editSnapshotGuard: { snapshot: currentSnapshot, reviewSecret: claims.reviewSecret, communicationLocale, userId: order.userId, nowMs } });
      return { status: 200, body: { ok: true, state: flow.state, changed } };
    }
    if (action === 'cv_lines') {
      if (flow.state !== 'candidate_review' || draft?.tailoredCv?.status !== 'ready' || !draft.tailoredCv.cv) throw new ReviewError('not_allowed', 409);
      const choices = await saveCvLineChoices({ db: deps.db, bucket: deps.bucket, orderId, order, flow, draft, body, nowMs });
      return { status: 200, body: { ok: true, state: flow.state, choices } };
    }
    if (PHOTO_ACTIONS.has(action)) {
      if (flow.state !== 'candidate_review' || draft?.tailoredCv?.status !== 'ready' || !draft.tailoredCv.cv) throw new ReviewError('not_allowed', 409);
      const photo = await savePhotoChange({ db: deps.db, bucket: deps.bucket, orderId, order, flow, draft, action, body, nowMs });
      return { status: 200, body: { ok: true, state: flow.state, photo } };
    }
    if (RECEIVED_FILE_ACTIONS.has(action)) {
      if (!DOCUMENT_STATES.has(flow.state)) throw new ReviewError('not_allowed', 409);
      // A file the candidate sent by e-mail: given to a document through the same upload as below, or not needed.
      const refused = await changeReceivedFile({ db: deps.db, bucket: deps.bucket, orderId, flow, draft, action, body, saveDocument: saveDocumentChange, nowMs });
      if (refused) throw new ReviewError(refused, 409);
      if (action === 'received_file_remove') return { status: 200, body: { ok: true, state: flow.state } };
      const given = await applyAutomationEvent({
        db: deps.db, orderId, event: { type: 'candidate_answers' }, actor: 'candidate', runEffect: deps.runEffect, nowMs,
      });
      return { status: 200, body: { ok: true, state: given.flow?.state || flow.state } };
    }
    if (DOCUMENT_ACTIONS.has(action)) {
      if (!DOCUMENT_STATES.has(flow.state)) throw new ReviewError('not_allowed', 409);
      const requested = requiredDocumentById(draft, flow, body.documentId);
      if (!requested) throw new ReviewError('invalid_document');
      await saveDocumentChange({ db: deps.db, bucket: deps.bucket, orderId, flow, requested, action, body, nowMs });
      // The holds are evaluated again: the last document given starts the 12 h clock,
      // or (a portal waiting) sends the application again.
      const result = await applyAutomationEvent({
        db: deps.db, orderId, event: { type: 'candidate_answers' }, actor: 'candidate', runEffect: deps.runEffect, nowMs,
      });
      return { status: 200, body: { ok: true, state: result.flow?.state || flow.state } };
    }
    let answersSaved = null;
    if (action === 'answers') {
      const saved = await saveAnswersOnTop({ deps, claims, body, orderId, round, loaded: { order, flow, draft }, nowMs });
      if (saved.response) return saved.response;
      answersSaved = saved;
    }
    const postalPacket = flow?.postalSubmission?.enabled === true
      ? postalPacketReadiness({ order, orderId, flow, draft })
      : null;
    if (['approve', 'confirm_submitted'].includes(action) && postalPacket && !postalPacket.ready) {
      throw new ReviewError('postal_packet_not_ready', 409, postalPacket);
    }
    const event = {
      approve: { type: 'candidate_approve' },
      reject: { type: 'candidate_reject', feedback: cleanBlock(body.feedback, MAX_FEEDBACK_CHARS + 1) },
      answers: { type: 'candidate_answers' },
      confirm_submitted: { type: 'candidate_confirmed_submitted' },
    }[action];
    let writeSubmissionReceipt = null;
    if (action === 'confirm_submitted') {
      const allowed = transition(flow, event, { nowMs, postalPacketReady: postalPacket?.ready !== false });
      if (allowed.ignored) throw new ReviewError(allowed.ignored, 409);
      const guard = submissionGuard(deps.db, orderId, round);
      const existing = await guard.read();
      const actor = String(order.userId || order.applicantEmail || 'candidate').slice(0, 320);
      const attemptId = existing?.confirmationReceipts?.candidate?.attemptId || `candidate-${randomUUID()}`;
      writeSubmissionReceipt = ({ transaction }) => guard.markSent({
        channel: 'candidate', confirmedBy: 'candidate', confirmedAt: nowMs,
        sent: draft?.sentAttempt || draft?.sent || existing?.sent || {},
      }, nowMs, {
        kind: 'candidate_confirmation',
        attemptId,
        submissionAttemptId: existing?.attemptId || null,
        observedAt: nowMs, evidence: { actor, confirmedAt: nowMs },
      }, { transaction });
    }
    if (action === 'reject' && event.feedback.length < MIN_FEEDBACK_CHARS) throw new ReviewError('feedback_required');
    // Said, not cut: the page counts against the same limit (feedbackMaxChars).
    if (action === 'reject' && event.feedback.length > MAX_FEEDBACK_CHARS) {
      throw new ReviewError('feedback_too_long', 400, { maxChars: MAX_FEEDBACK_CHARS });
    }
    const result = await applyAutomationEvent({
      db: deps.db, orderId, event, actor: 'candidate', runEffect: deps.runEffect, nowMs,
      expectedRound: action === 'confirm_submitted' ? round : null, writeSubmissionReceipt,
    });
    if (!result.ok && action !== 'answers') throw new ReviewError(result.ignored || 'not_allowed', 409);
    return { status: 200, body: { ok: true, state: result.flow?.state || flow.state,
      // Texts for questions no longer asked: kept as written, and the page says so.
      ...(answersSaved?.unmatched?.length ? { unmatched: answersSaved.unmatched } : {}) } };
  } catch (error) {
    if (error instanceof ReviewError || error instanceof WithdrawalError || error instanceof DocumentRecheckError || error instanceof PostalPacketError) return { status: error.status, body: { ok: false, error: error.code, ...(error.details || {}) } };
    // A guarded commit refused (another request saved first) or no Storage for the rebuild.
    if (error instanceof CvCommitError) return { status: error.status, body: { ok: false, error: error.code, ...(error.details || {}) } };
    throw error;
  }
}
