/**
 * Client for the owner-only assisted-application operations endpoint.
 *
 * The browser never lists this Firestore collection directly: its `list` rule
 * is closed and the Cloud Function re-checks the verified owner email. CV access
 * is returned as a short-lived signed URL, never as a raw Storage object path.
 */

import { MAX_ANSWER_CHARS } from '@/functions/src/lib/answerRules.js';
import { FUNCTIONS_BASE } from './functionsBase';
import { MAX_UPLOAD_BYTES } from './uploadedFile';
import type { AssistedApplicationVariant } from './assistedApplicationExperiment';
import type { OwnerReceivedFiles } from './assistedApplicationReceivedFiles';
import { ASSISTED_APPLICATION_ADMIN_STATUSES as SHARED_ASSISTED_APPLICATION_ADMIN_STATUSES } from '@/functions/src/assistedApplicationConstants.js';

export const ASSISTED_APPLICATION_ADMIN_ENDPOINT =
  `${FUNCTIONS_BASE}/manageAssistedApplicationAdmin`;

export type AssistedApplicationAdminStatus =
  | 'awaiting_upload'
  | 'ready_for_manual_submission'
  | 'in_progress'
  | 'submitted'
  | 'blocked'
  | 'refunded';

export const ASSISTED_APPLICATION_ADMIN_STATUSES =
  SHARED_ASSISTED_APPLICATION_ADMIN_STATUSES as readonly AssistedApplicationAdminStatus[];

export interface AutomationRequirementView {
  requirement: string;
  importance: 'critical' | 'high' | 'meaningful' | 'preferred';
  basis: 'stated' | 'inferred';
  quote: string;
}

/** Written by the candidate and not saved as an answer (functions/src/assistedApplicationKeptAnswers.js): as written. */
export interface AutomationKeptAnswerView {
  id: string;
  text: string;
  question: string;
  reason: 'invalid' | 'waiting' | 'unmatched' | '';
  /** Why it was refused, in the candidate's language. */
  message: string;
  round: number;
  at: number | null;
}

export interface AutomationQuestionView {
  id: string;
  question: string;
  why: string;
  type: string;
  options: string[];
  required: boolean;
}

export interface AutomationRequestedDocumentView {
  id: string;
  label: string;
  kind: string;
  keywords: string[];
  required: boolean;
  quote: string;
  instructions: string;
  delivery: 'upload' | 'offline' | 'service';
  /** Keep the candidate's file in browser memory and append it to the postal packet locally. */
  localOnly?: boolean;
  exemptions: Array<'municipal_resident' | 'municipal_employee'>;
}

export interface PostalSubmissionView {
  enabled: boolean;
  recipient: string;
  address: string;
  deadline: string;
  envelopeMarking: string;
  instructions: string;
  officialFormUrl: string;
}

export interface AutomationPortalContractView {
  version: number;
  phase: string;
  channel: string;
  status: string;
  postingMatch: string;
  observedAt: number | null;
  handoff?: string;
  form?: {
    observed: boolean;
    stable: boolean;
    fieldCount: number;
    requiredFieldCount: number;
    requiredFileCount: number;
  };
  missing?: {
    questionCount: number;
    documentCount: number;
    requiredQuestionCount: number;
    requiredDocumentCount: number;
  };
  background?: {
    status: string;
    readOnly: boolean;
    requestCount: number;
    mutatingRequestCount: number;
    requests?: Array<{
      method: string;
      endpoint: { origin: string; path: string };
      resourceType: string;
      protocol?: string;
      status?: number;
      count?: number;
    }>;
  };
  submit?: {
    capability: 'native_form' | 'server_action' | 'xhr_fetch' | 'candidate_handoff' | 'unknown';
    status: string;
    outcome?: string;
  };
}

/** Automated flow + AI draft, as functions/src/assistedApplicationAutomationAdmin.js returns them. */
export interface AtsReportView {
  structural: { score: number; grade: string; pass: boolean; issues: Array<{ code: string; severity: 'critical' | 'warning' | 'info' }>; notChecked: string[] };
  keywords: { coverage: number | null; present: string[]; thin: string[]; missing: string[]; roleTitle: string; roleTitleFound: boolean | null; ceiling?: number | null; overCeiling?: string[] };
}

/** What left with the application (scripts/assisted-application/lib/submit.mjs `sent`), each file with a signed link. */
export interface AutomationSentView {
  at: number | null;
  channel: string;
  packaging: 'separate' | 'single' | 'portal' | 'whatsapp' | null;
  reason: string | null;
  ad: '' | 'single' | 'separate';
  adCue: string;
  documentsGrouped: boolean;
  documentsReason: string | null;
  pages: number | null;
  bytes: number | null;
  letterRenderer: 'typst' | 'legacy' | null;
  /** A send whose outcome was uncertain, confirmed afterwards by the owner or by the employer's e-mail. */
  confirmedBy?: 'owner' | 'acknowledgement' | null;
  letterUrl: string | null;
  files: Array<{ kind: 'letter' | 'cv' | 'dossier' | 'documents' | 'document'; name: string; url: string | null }>;
  /** The candidate's files the portal had no field for. */
  notSent?: Array<{ name: string; url: string | null }>;
}

export interface AssistedApplicationAutomationView {
  candidateAlias?: string | null;
  /** Files the candidate sent by e-mail: what became of each, and those that did not arrive. */
  receivedFiles?: OwnerReceivedFiles | null;
  /** Newest ten employer messages plus pending owner reviews. */
  inbox?: Array<{ messageId: string; receivedAt: number | null; from: string; subject: string; category: string; summaryIt: string; interviewWhen: string; forwarded: string | null; forwardedReason?: string | null; ownerReviewRequired?: boolean; ownerReviewStatus?: string | null }>;
  /** Mail on the candidate's own address that two or more of their orders could own: waits for the owner to assign it. */
  unmatchedInbox?: Array<{ messageId: string; receivedAt: number | null; from: string; subject: string; forwarded: string | null; reason: string | null; orders: Array<{ orderId: string; companyName: string; jobTitle: string; suggested?: boolean }> }>;
  /** Follow-ups of an e-mail application (day 7 and 14). */
  followup?: {
    state: 'scheduled' | 'awaiting_candidate' | 'sending' | 'done' | 'stopped' | null;
    sent: number;
    dueAt: number | null;
    stopReason: string | null;
    pending: { n: number; body: string; deadlineAt: number | null } | null;
  } | null;
  /** Interview prep pack sent on an interview invitation. */
  interviewPrep?: { status: string; sentAt: number | null; questions: number; stories: number } | null;
  /** Portal accounts the runner created on the order's alias (no password: automationRevealAccount). */
  accounts?: Array<{ host: string; email: string; createdAt: number | null; verifiedAt: number | null; lastSignInAt: number | null; revealedAt: number | null }>;
  flow: {
    state: string | null;
    round: number;
    deadlineAt: number | null;
    reminderAt: number | null;
    portalAutoRetryAt?: number | null;
    draftAutoRetryAt?: number | null;
    draftAutoRetryCount?: number | null;
    draftFailureKind?: string | null;
    heldBy: string[];
    heldSince?: number | null;
    /** Waiting for a daily send limit of the portal or the employer: nothing sent yet, it restarts by itself at `until`. */
    sendWait?: { cause: 'portal_daily_limit' | 'employer_daily_limit' | 'portal_pause' | null; until: number | null; since: number | null } | null;
    /** Why the Swiss runner did not take the run, with the last summary of its doctor (checks on the runner's Mac). */
    swissRunnerOffline?: {
      at: number | null;
      reason: string | null;
      doctor: { ok: boolean; firstBlock: { id: string; summary: string } | null; checkedAt: number } | null;
    } | null;
    candidateStaleArchivedAt?: number | null;
    /** `posting_withdrawn_by_employer` when the employer withdrew the posting (no refund, Terms 6.5). */
    withdrawnReason?: string | null;
    /** The posting's own proof of that withdrawal: liveness code, where it was read, when. */
    withdrawalEvidence?: { kind: string; source: string; at: number } | null;
    feedback: Array<{ round: number; at: number; text: string }>;
    answers: Record<string, string>;
    keptAnswers?: AutomationKeptAnswerView[];
    /** The platform's answers the review page proposes (a rule, the CV, the decision engine): not the owner's. */
    platformAnswers?: Record<string, { value: string; provenance: 'cv_evidence' | 'cv_plausible' | 'platform_decision' | 'platform_rule' | null; principle?: string }>;
    requestedDocumentsOverride?: boolean;
    requestedDocuments?: AutomationRequestedDocumentView[];
    postalSubmission?: PostalSubmissionView | null;
    /** The fields the candidate corrected on the review page. */
    formOverrides?: Record<string, string>;
    dispatch: { mode: string; round: number; requestedAt: number; attempts: number; reason: string | null } | null;
    /** The round reached its sending: the candidate approved it, so the robot may be asked to send it again. */
    roundSent?: boolean;
    /** A send of unknown outcome stands on the round: the retry needs the owner's explicit «not sent». */
    sendOutcomeUnconfirmed?: boolean;
    history: Array<{ at: number; event: string; state: string }>;
  } | null;
  draft: {
    status: string | null;
    round: number | null;
    language: string | null;
    job: { source: string; title: string; applyUrl: string } | null;
    liveness: { result: string | null; code: string | null; datasetGone: boolean } | null;
    channel: { type: string; label: string; email: string; applyUrl: string; requiresAccount: boolean } | null;
    submissionMethod?: {
      method: 'online' | 'email' | 'postal' | 'in_person' | 'unknown';
      quote: string;
      emailExcludedQuote: string;
      recipient: string;
      address: string;
      deadline: string;
      envelopeMarking: string;
      photoQuote: string;
    } | null;
    postalSubmissionProposal?: Pick<PostalSubmissionView, 'recipient' | 'address' | 'deadline' | 'envelopeMarking' | 'instructions'> & {
      photoRequested: boolean;
    } | null;
    uploadedDocumentIds?: string[];
    portalContract?: AutomationPortalContractView | null;
    verdict: 'strong' | 'good' | 'weak' | 'poor' | null;
    summaryIt: string;
    checksIt: string[];
    requirements: AutomationRequirementView[];
    matches: Array<{ index: number; status: 'met' | 'partial' | 'missing'; evidence: string }>;
    questions: AutomationQuestionView[];
    requiredDocuments: AutomationRequestedDocumentView[];
    questionSnapshots?: Record<string, string>;
    coverLetter: { text: string; subject: string } | null;
    applicationEmail: { to: string; subject: string; body: string } | null;
    formAnswers: Array<{ key: string; label: string; value: string; needsConfirmation: boolean; note: string }>;
    factCheck: { ok: boolean; unsupported: Array<{ field: string; kind: string; token: string; context: string }>; advisories?: Array<{ field: string; kind: string; token: string; context: string }>; basis: string | null } | null;
    factCheckAcknowledgedAt: number | null;
    editedAt: number | null;
    /** When the candidate last saved their own changes on the review page. */
    candidateEditedAt?: number | null;
    cvTextMethod: string | null;
    coverLetterUrl: string | null;
    /** Which renderer made the letter PDF: `legacy` is the standard-font fallback (null on a draft from before it was recorded). */
    coverLetterRenderer?: 'typst' | 'legacy' | null;
    /** career-ops ATS check: structural grade and keyword coverage, of the candidate's CV and of the tailored one. */
    ats: { original: AtsReportView; tailored?: AtsReportView } | null;
    /** career-ops Block G. */
    legitimacy: {
      tier: 'high_confidence' | 'caution' | 'suspicious';
      ageDays: number | null;
      signals: Array<{ key: string; weight: 'positive' | 'neutral' | 'concerning'; reliability: string; detail: string }>;
      notes: Array<{ key: string; quote?: string; detail?: string }>;
    } | null;
    tailoredCv: {
      status: 'ready' | 'fact_check_failed' | 'failed' | 'skipped'; dropped: string[]; unsupported: Array<{ token: string; context: string }>; url: string | null;
      /** Which renderer made the tailored CV's PDF, as `coverLetterRenderer`. */
      renderer?: 'typst' | 'legacy' | null;
      /** Phase 5: the candidate's own DOCX with the adapted lines (null when the switch was off or the CV is a PDF). */
      inplace?: { status: 'ready' | 'fallback' | 'failed'; reason: string | null; patched: number; kept: string[]; pageCheck: 'libreoffice' | null; url: string | null } | null;
    } | null;
    /** The choice that holds: `inplace` only while that file is ready to be sent. */
    cvChoice: 'tailored' | 'original' | 'inplace';
    /** What the candidate chose on the review page (null before a choice): `inplace` while `cvChoice` is not, when that file fell back. */
    candidateCvChoice?: 'tailored' | 'original' | 'inplace' | null;
    /** What the portal received, question by question (career-ops application-answers). */
    portalAnswers: { status: string; at: number; answers: Array<{ question: string; answer: string; source: string }> } | null;
    /** What left with the application, with signed links (null before it left or on an older order). */
    sent?: AutomationSentView | null;
  } | null;
}

/** One e-mail to the candidate and what the providers reported (opens are indicative). */
export interface AssistedApplicationCandidateEmail {
  key: string;
  status: string | null;
  sentAt: string | null;
  delivered: number;
  opens: number;
  clicks: number;
  bounces: number;
  complaints: number;
  firstOpenAt: string | null;
  lastOpenAt: string | null;
  lastClickAt: string | null;
  /** Without the query: review links carry a signed token. */
  lastClickUrl: string | null;
}

export interface AssistedApplicationAdminOrder {
  orderId: string;
  jobId: string;
  jobUrl: string;
  publicJobUrl?: string;
  publishedJobUrl?: string;
  companyId: string;
  companyName: string;
  jobTitle: string;
  billingMode?: string | null;
  parentServiceId?: string | null;
  experimentVariant: AssistedApplicationVariant | string;
  copyVariant?: string;
  layoutVariant?: string;
  paymentStatus: string;
  unpaidWithdrawal?: { status: string; channel: string; preview: string; paymentAfterWithdrawalAt: number | null; paidAfterIntentAt: number | null; paymentInVerification: boolean; paymentBeforeWithdrawalConfirmedAt: number | null } | null;
  /** `on_submission` = card registered, charged after the send; absent = paid at checkout. */
  paymentOption?: string | null;
  /** The charge of a send-then-pay order: `status` `held`, `unknown` and `failed` need the owner; `reason` says why it is held. */
  submissionCharge?: {
    status: string | null;
    attempt: number;
    reason: string | null;
    lastError: string | null;
    dueAt: number | null;
    chargedAt: number | null;
    deadlineAt?: number | null;
    dunningClosedAt?: number | null;
    dunningSchedule?: 'daily3' | 'legacy';
    sentNotices?: number;
    nextNoticeAt?: number | null;
  } | null;
  authorizedAt?: string | null;
  /** What the candidate accepted (`paymentAuthorization.amountCents`), the amount of the single charge. */
  authorizedAmountCents?: number | null;
  /** The panel may offer «Addebita»: a held charge of a sent application, held for want of proof only. */
  chargeReleasable?: boolean;
  /** A payment taken twice: the owner refunds the second one. */
  duplicatePayment?: {
    source: string | null;
    amountCents: number | null;
    refundable: boolean;
    refundStatus: string | null;
  } | null;
  amountTotal: number | null;
  currency: string;
  paidAt: string | null;
  applicantName: string | null;
  applicantEmail: string | null;
  applicantPhone: string | null;
  /** Payment-provider checkout email: the only contact before the customer sends materials. */
  customerEmail: string | null;
  paymentProvider?: 'stripe' | 'sumup' | string;
  locale: string | null;
  hasCv: boolean;
  cvUrl: string | null;
  /** `unscanned` until a scanner writes a verdict; the link is withheld for bad verdicts. */
  cvScanStatus: string | null;
  /** Server-side magic-byte check of the stored CV (`ok`, `type_mismatch`, `missing`…). */
  cvFileCheck: string | null;
  /** Status of the automatic customer emails (`sent`, `failed`, `ambiguous`, `sending`). */
  emails: { intro: string | null; reminder: string | null; submitted: string | null };
  /** Every e-mail the candidate received, with the delivery, opens and clicks the providers reported. */
  candidateEmails?: AssistedApplicationCandidateEmail[];
  cvUploadedAt: string | null;
  consentVersion: string | null;
  consentedAt: string | null;
  submissionStatus: AssistedApplicationAdminStatus;
  /** Mirror of the automated flow state (null when the flow never started). */
  automationState?: string | null;
  candidateStaleArchivedAt?: string | null;
  automation?: AssistedApplicationAutomationView | null;
  submissionNotes: string | null;
  submittedAt: string | null;
  blockedAt: string | null;
  refundedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/**
 * Last self-check of the PDF renderer inside the Cloud Functions
 * (functions/src/assistedApplicationRendererCheck.js): one invented letter and
 * one invented CV rendered with Typst and read back. Not personal.
 */
export interface AssistedApplicationPdfRendererCheck {
  status: 'ok' | 'failed';
  /** What the Remote Config switch said at the check, apart from the status: on `legacy` no document uses Typst. */
  switch: 'typst' | 'legacy';
  /** First line of the synthetic render's error. */
  error: string | null;
  node: string | null;
  /** The function and the revision that ran the check. */
  service: string | null;
  revision: string | null;
  rssMb: number | null;
  /** Epoch milliseconds. */
  checkedAt: number | null;
  failingSince: number | null;
}

export interface AssistedApplicationAdminData {
  orders: AssistedApplicationAdminOrder[];
  /** Null before the first check, or when the stored result could not be read. */
  pdfRenderer: AssistedApplicationPdfRendererCheck | null;
}

export type AssistedApplicationCandidatePageState = 'pending' | 'paid' | 'submitted' | 'error';

/** Read-only snapshot of what the order page currently shows to its candidate. */
export interface AssistedApplicationCandidateView {
  orderId: string;
  jobTitle: string;
  companyName: string;
  pageState: AssistedApplicationCandidatePageState;
  paymentStatus: string;
  submissionStatus: string;
  hasCv: boolean;
  hasConsent: boolean;
  updatedAt: string | null;
}

/** Minimal Firebase user shape — only getIdToken is needed. */
interface AuthLike {
  getIdToken: () => Promise<string>;
}

interface AdminRequestInit extends Omit<RequestInit, 'headers'> {
  url?: string;
  headers?: Record<string, string>;
}

function errorMessage(error: unknown, status: number, details: Record<string, unknown> = {}): string {
  const code = typeof error === 'string' ? error : '';
  const messages: Record<string, string> = {
    not_admin: 'Accesso negato: questo account non è autorizzato alla coda candidature.',
    invalid_input: 'Dati non validi.',
    invalid_status: 'Stato non valido.',
    invalid_billing_mode: 'Tipo di ordine non valido.',
    order_not_found: 'Ordine candidatura non trovato.',
    invalid_transition: 'Transizione di stato non consentita.',
    blocked_reason_required: 'Inserisci una motivazione per bloccare la candidatura.',
    payment_not_confirmed: 'Il pagamento non è confermato.',
    payment_not_refundable: 'Questo ordine non può essere rimborsato.',
    refund_in_progress: 'Per questo ordine è già in corso un rimborso.',
    refund_state_changed: 'L’ordine è cambiato durante il rimborso; verifica lo stato prima di riprovare.',
    payment_reference_missing: 'Riferimento del pagamento mancante: rimborso non eseguito.',
    already_submitted: 'La candidatura è già stata inviata e non è rimborsabile da questa coda.',
    payment_refund_failed: 'Il provider di pagamento non ha completato il rimborso; nessun dato è stato marcato come rimborsato.',
    charge_in_progress: 'Un addebito è in corso o con esito incerto: non si chiude da qui. Controlla sul provider di pagamento.',
    not_pay_later: 'Questo ordine non è un «paga dopo».',
    not_submitted: 'La candidatura non risulta inviata: non si addebita nulla.',
    charge_not_held: 'L’addebito non è più trattenuto: ricarica la coda.',
    charge_not_releasable: 'Questo trattenimento non si risolve con «Addebita»: controlla l’ordine e il provider.',
    no_duplicate_payment: 'Per questo ordine non risulta un pagamento doppio.',
    invalid_cv_file: 'Il file è vuoto oppure è un programma: scegli il CV del candidato.',
    cv_file_too_large: 'Il file supera i 20 MB che si possono caricare in una volta: salvalo in qualità più bassa e riprova.',
    reopen_request_conflict: 'La richiesta di riapertura usa un CV diverso da quello già registrato; verifica il file prima di riprovare.',
    reopen_in_progress: 'La sostituzione del CV è già in corso; attendi il controllo del file prima di riprovare.',
    reopen_unavailable: 'Questa candidatura non può essere riaperta in sicurezza.',
    concierge_reopen_not_supported: 'Le candidature del servizio concierge seguono un percorso diverso e non possono essere riaperte qui.',
    draft_not_ready: 'La bozza AI non è ancora pronta.',
    answer_too_long: `Una risposta supera i ${Number(details.maxChars) || MAX_ANSWER_CHARS} caratteri accettati: nessuna risposta è stata salvata o tagliata. Accorcia quella con il contatore in rosso e salva di nuovo.`,
    changed_meanwhile: 'Il candidato ha cambiato la bozza nel frattempo: ricarica e ripeti la modifica.',
    draft_submitted: 'La candidatura è già stata inviata: la bozza non si può più modificare.',
    not_owner_review: 'L’automazione non è in attesa della tua revisione.',
    not_regenerable: 'In questo stato non si può rigenerare la bozza.',
    not_taken_over: 'L’automazione non è sospesa.',
    not_approved: 'Il candidato non ha ancora approvato questa bozza: il robot non la invia. Premi «Riprendi automazione» per rimetterla in revisione.',
    not_retryable: 'In questo stato l’invio automatico non si può rilanciare.',
    no_approved_draft: 'Non c’è una bozza approvata per questo giro.',
    already_started_or_ineligible: 'Automazione già avviata, oppure ordine senza CV verificato.',
    no_flow: 'L’automazione non è stata avviata per questo ordine.',
    invalid_documents: 'Controlla i documenti richiesti e completa ogni riga prima di salvarla.',
    invalid_postal_form_url: 'Il link al modulo deve essere un indirizzo HTTPS valido.',
    postal_submission_incomplete: 'Inserisci destinatario, indirizzo, scadenza, dicitura sulla busta e istruzioni.',
    postal_submission_documents_missing: 'Salva prima la checklist dei documenti richiesta alla candidata.',
    postal_submission_requires_candidate: 'Per questo bando cartaceo, il candidato deve completare la spedizione dalla propria pagina.',
    invalid_email: 'Indirizzo email non valido.',
    already_sent: 'Questa candidatura risulta già inviata.',
    submission_unconfirmed: 'Il pulsante d’invio è già stato premuto senza conferma del portale.',
  };
  return messages[code] || `Operazione non riuscita (${code || status}).`;
}

async function requestAdmin(
  user: AuthLike | null | undefined,
  input: AdminRequestInit = {},
): Promise<Record<string, unknown>> {
  if (!user) throw new Error('Devi essere autenticato come admin per gestire le candidature.');
  const idToken = await user.getIdToken();
  const { url = ASSISTED_APPLICATION_ADMIN_ENDPOINT, ...init } = input;
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${idToken}`,
      ...(init.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  // The code travels with the message: the queue reacts to some (submission_unconfirmed).
  if (!response.ok || !data.ok) throw Object.assign(new Error(errorMessage(data.error, response.status, data)), { code: String(data.error || '') });
  return data as Record<string, unknown>;
}

export interface AssistedApplicationFieldFailure {
  host: string;
  control: string;
  label: string;
  cause: string;
  count: number;
  lastAt: number;
}

export interface AssistedApplicationFieldMethodNote {
  host: string;
  control: string;
  method: string;
  ok: number;
  fail: number;
}

export interface AssistedApplicationFieldMemory {
  failures: AssistedApplicationFieldFailure[];
  notes: AssistedApplicationFieldMethodNote[];
  partial: boolean;
}

/** The runner's notes on the portals' controls: the failing-field queue (most frequent first) and which method kept the value. */
export async function fetchAssistedApplicationFieldMemory(
  user: AuthLike | null | undefined,
): Promise<AssistedApplicationFieldMemory> {
  const url = new URL(ASSISTED_APPLICATION_ADMIN_ENDPOINT);
  url.searchParams.set('view', 'fieldMemory');
  const data = await requestAdmin(user, { method: 'GET', url: url.toString() });
  return {
    failures: Array.isArray(data.failures) ? data.failures as AssistedApplicationFieldFailure[] : [],
    notes: Array.isArray(data.notes) ? data.notes as AssistedApplicationFieldMethodNote[] : [],
    partial: data.partial === true,
  };
}

/** Everything the admin section renders: the queue (newest orders first) and the renderer's last self-check. */
export async function fetchAssistedApplicationAdminData(
  user: AuthLike | null | undefined,
  status?: AssistedApplicationAdminStatus,
): Promise<AssistedApplicationAdminData> {
  const url = new URL(ASSISTED_APPLICATION_ADMIN_ENDPOINT);
  if (status) url.searchParams.set('status', status);
  const data = await requestAdmin(user, { method: 'GET', url: url.toString() });
  return {
    orders: Array.isArray(data.orders) ? data.orders as AssistedApplicationAdminOrder[] : [],
    pdfRenderer: data.pdfRenderer && typeof data.pdfRenderer === 'object' ? data.pdfRenderer as AssistedApplicationPdfRendererCheck : null,
  };
}

/** Reads paid concierge orders through the owner endpoint, separate from the one-off queue. */
export async function fetchApplicationConciergeAssistedOrders(
  user: AuthLike | null | undefined,
): Promise<AssistedApplicationAdminOrder[]> {
  const url = new URL(ASSISTED_APPLICATION_ADMIN_ENDPOINT);
  url.searchParams.set('billingMode', 'application_concierge');
  const data = await requestAdmin(user, { method: 'GET', url: url.toString() });
  return Array.isArray(data.orders) ? data.orders as AssistedApplicationAdminOrder[] : [];
}

/** Fetches all visible queue statuses, newest orders first. */
export async function fetchAssistedApplicationOrders(
  user: AuthLike | null | undefined,
  status?: AssistedApplicationAdminStatus,
): Promise<AssistedApplicationAdminOrder[]> {
  return (await fetchAssistedApplicationAdminData(user, status)).orders;
}

/** Reads the candidate-facing order state without granting candidate actions. */
export async function fetchAssistedApplicationCandidateView(
  user: AuthLike | null | undefined,
  orderId: string,
): Promise<AssistedApplicationCandidateView> {
  const data = await requestAdmin(user, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'candidateView', orderId }),
  });
  if (!data.candidateView || typeof data.candidateView !== 'object') {
    throw new Error('Stato candidato non disponibile.');
  }
  return data.candidateView as AssistedApplicationCandidateView;
}

/** Requests a server-validated submission-status transition and audit entry. */
export async function updateAssistedApplicationStatus(
  user: AuthLike | null | undefined,
  orderId: string,
  submissionStatus: AssistedApplicationAdminStatus,
  submissionNotes = '',
): Promise<void> {
  await requestAdmin(user, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'transitionStatus', orderId, submissionStatus, submissionNotes }),
  });
}

export const transitionAssistedApplicationStatus = updateAssistedApplicationStatus;

/** Issues a full Stripe refund, then records the refunded status and audit event. */
export async function refundAssistedApplication(
  user: AuthLike | null | undefined,
  orderId: string,
  submissionNotes = '',
): Promise<void> {
  await requestAdmin(user, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'refund', orderId, submissionNotes }),
  });
}

/** «Paga dopo», «Addebita»: releases a held charge of an application that went out (idempotent). */
export async function releaseAssistedApplicationCharge(user: AuthLike | null | undefined, orderId: string): Promise<void> {
  await requestAdmin(user, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'chargeRelease', orderId }),
  });
}

/** «Paga dopo», «Non addebitare»: closes a held charge for good and switches the saved card off (idempotent). */
export async function declineAssistedApplicationCharge(user: AuthLike | null | undefined, orderId: string): Promise<void> {
  await requestAdmin(user, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'chargeDecline', orderId }),
  });
}

/** Refunds the second payment of an order paid twice (once: the request is recorded before it is sent). */
export async function refundAssistedApplicationDuplicate(user: AuthLike | null | undefined, orderId: string): Promise<void> {
  await requestAdmin(user, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'refundDuplicate', orderId }),
  });
}

export type AutomationAdminAction =
  | 'automationStart'
  | 'automationApprove'
  | 'automationTakeover'
  | 'automationResume'
  | 'automationRegenerate'
  | 'automationRetrySubmit'
  | 'automationHandoff'
  | 'automationEditDraft'
  | 'automationSetAnswers'
  | 'automationSetRequiredDocuments'
  | 'automationSetPostalSubmission'
  | 'automationConfigurePostalPackage'
  | 'automationRevealAccount'
  | 'automationFillKit'
  | 'automationMarkClicked'
  | 'automationSendUnpaidWithdrawal'
  | 'automationConfirmUnpaidWithdrawalSent'
  | 'automationConfirmUnpaidWithdrawalNotSent'
  | 'automationMarkUnpaidWithdrawal'
  | 'automationKeepUnpaidWithdrawal'
  | 'automationMarkSubmitted'
  | 'automationVerificationLink'
  | 'automationPortalAccount'
  | 'automationAccountVerification'
  | 'automationPortalAccountVerified'
  | 'automationForwardInbound'
  | 'automationAssignInbound';

/** One action of the automated flow (functions/src/assistedApplicationAutomationAdmin.js). */
export async function runAutomationAdminAction(
  user: AuthLike | null | undefined,
  orderId: string,
  action: AutomationAdminAction,
  extra: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  return requestAdmin(user, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, orderId, ...extra }),
  });
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.onerror = () => reject(reader.error || new Error('file_read_failed'));
    reader.readAsDataURL(file);
  });
}

/** The CV arrived by e-mail: upload it for the customer (type-checked server-side). */
export async function uploadAssistedApplicationCv(
  user: AuthLike | null | undefined,
  orderId: string,
  file: File,
): Promise<void> {
  if (!file.size) throw new Error(errorMessage('invalid_cv_file', 400));
  if (file.size > MAX_UPLOAD_BYTES) throw new Error(errorMessage('cv_file_too_large', 413));
  await requestAdmin(user, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'uploadCv', orderId, fileName: file.name, contentBase64: await fileToBase64(file) }),
  });
}

export interface AssistedApplicationSendStatsRow {
  family: string;
  label: string;
  sent: number;
  /** Sent by the robot (portal or e-mail) with no `owner_takeover` in the flow's history. */
  automatic: number;
  /** Sent by the robot through the employer's portal (`submittedVia: 'portal'`); manual + extension + email + portal + other = sent. */
  portal: number;
  manual: number;
  extension: number;
  email: number;
  other: number;
  medianPayToSendMs: number | null;
  medianRunMs: number | null;
  inputTokens: number;
  outputTokens: number;
  tokenOrders: number;
  topCauses: Array<{ key: string; label: string; count: number }>;
}

export interface AssistedApplicationSendStatsWindow {
  days: number;
  totals: AssistedApplicationSendStatsRow;
  families: AssistedApplicationSendStatsRow[];
  byPaymentOption: Array<{ option: string; orders: number; sent: number; stuck: number }>;
  chargeFailed: number;
  chargeHeld: number;
  chargeUnknown: number;
}

export interface AssistedApplicationSendStats {
  generatedAt: number;
  maxAgeDays: number;
  /** The read hit its cap: the sums do not cover every order. */
  partial: boolean;
  windows: { week: AssistedApplicationSendStatsWindow; month: AssistedApplicationSendStatsWindow };
}

/** «Invii per portale»: sums computed by the server over the last 90 days and kept for a few minutes. */
export async function fetchAssistedApplicationSendStats(
  user: AuthLike | null | undefined,
  { refresh = false }: { refresh?: boolean } = {},
): Promise<AssistedApplicationSendStats> {
  const url = new URL(ASSISTED_APPLICATION_ADMIN_ENDPOINT);
  url.searchParams.set('view', 'sendStats');
  if (refresh) url.searchParams.set('refresh', '1');
  const data = await requestAdmin(user, { method: 'GET', url: url.toString() });
  return data.stats as AssistedApplicationSendStats;
}

export interface AssistedApplicationDecisionStatsRow {
  use: string;
  label: string;
  /** The Remote Config switch of the use: off, shadow or on. */
  mode: 'off' | 'shadow' | 'on';
  threshold: number;
  cases: number;
  answered: number;
  failed: number;
  agreement: { compared: number; agree: number };
  /** Portal only: «already sent» readings judged against the order a day later or more. */
  falseSent: { checked: number; wrong: number } | null;
  byLocale: Record<string, number>;
  languagesReady: number;
  providers: Array<{ provider: string; count: number }>;
  medianMs: number | null;
}

export interface AssistedApplicationDecisionStats {
  generatedAt: number;
  windowDays: number;
  partial: boolean;
  minCasesPerLanguage: number;
  uses: AssistedApplicationDecisionStatsRow[];
}

/** «Modello di decisione»: one row per use, from the shadow records of the last 30 days. */
export async function fetchAssistedApplicationDecisionStats(
  user: AuthLike | null | undefined,
): Promise<AssistedApplicationDecisionStats> {
  const url = new URL(ASSISTED_APPLICATION_ADMIN_ENDPOINT);
  url.searchParams.set('view', 'decisionStats');
  const data = await requestAdmin(user, { method: 'GET', url: url.toString() });
  return data.stats as AssistedApplicationDecisionStats;
}
