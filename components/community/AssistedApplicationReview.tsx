import { AssistedApplicationEmployerResponse } from '@/components/community/AssistedApplicationEmployerResponse';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock3, Copy, Download, ExternalLink, FileText, Loader2, MessageSquare, Pencil, Send, UserCheck, X } from 'lucide-react';
import { useTranslation, type Locale } from '@/services/i18n';
import { Analytics } from '@/services/analytics';
import { getConfigValue } from '@/services/firebase';
import { fetchJobsForCanton } from '@/services/jobsService';
import { APPLICATION_CONCIERGE_PATHS, buildPath } from '@/services/router';
import {
  computeSimilarJobs,
  findAfterSendRelatedJobs,
  toSimilarJobCandidate,
  type SimilarJobCandidate,
} from '@/services/similarJobs';
import {
  APPLICATION_CONCIERGE_CURRENCY,
  APPLICATION_CONCIERGE_DURATION_DAYS,
  APPLICATION_CONCIERGE_MAX_POSITIONS,
  APPLICATION_CONCIERGE_PRICE_EUR_CENTS,
} from '@/functions/src/applicationConciergeConstants.js';
import { AssistedApplicationLegalLinks } from '@/components/community/AssistedApplicationLegalLinks';
import ResidenceLocationInput from '@/components/community/ResidenceLocationInput';
import { normalizeExternalJobDetailUrl } from '@/services/jobApplicationDestination';
import { AssistedApplicationDocuments } from '@/components/community/AssistedApplicationDocuments';
import { AssistedApplicationReceivedFiles } from '@/components/community/AssistedApplicationReceivedFiles';
import { AssistedApplicationFitNotice } from '@/components/community/AssistedApplicationFitNotice';
import { AssistedApplicationCvChanges } from '@/components/community/AssistedApplicationCvChanges';
import { AssistedApplicationKeptDocuments, WordCopyLink } from '@/components/community/AssistedApplicationKeptDocuments';
import { AssistedApplicationFormPreview, AssistedApplicationGroupHeading, AssistedApplicationQuestionGroups } from '@/components/community/AssistedApplicationQuestionGroups';
import { AssistedApplicationCompanyContacts } from '@/components/community/AssistedApplicationCompanyContacts';
import type { DocumentCheck } from '@/services/assistedApplicationDocumentCheck';
import { localizedQuestionWarning } from '@/services/assistedApplicationQuestionLocalization';
import { useAssistedApplicationDocumentRechecks } from '@/services/useAssistedApplicationDocumentRechecks';
import { REPLAY_PRIVATE_ATTRS, REPLAY_PRIVATE_CLASS } from '@/services/replayPrivacy';
import { answerMaxLength, answerMessage, validateAnswer } from '@/functions/src/lib/answerRules.js';
import TextLimitHint from '@/components/shared/TextLimitHint';
import UploadProblemNotice, { type FailedUpload } from '@/components/shared/UploadProblemNotice';
import { MAX_UPLOAD_BYTES, preparePhoto } from '@/services/uploadedFile';
import { UnsavedTexts } from '@/components/community/UnsavedTexts';
import { useTextDraft } from '@/hooks/useTextDraft';
import {
  answersAfterLoad, editedKeys, editLeftovers, editValuesOf, keptAnswerFor, rebaseEdits, restoreReviewDraft, reviewDraftFields,
  reviewDraftScope, splitCvLines, unsavedAnswerIds, writtenAnswer, type CvLineDraft, type LeftoverText, type ReviewEdits, type WrittenAnswers,
} from '@/services/assistedApplicationReviewDrafts';
import {
  fetchReview,
  downloadPostalPacket,
  ReviewRequestError,
  sendReviewAction,
  type FollowupPayload,
  type ReviewAction,
  type ReviewFormField,
  type ReviewPayload,
  type ReviewQuestion,
} from '@/services/assistedApplicationReviewService';

// The three CVs the candidate can send (phase 5 adds their own Word file with the adapted lines).
const CV_CHOICE_LABELS = {
  tailored: 'jobBoard.assisted.review.cvChooseTailored',
  inplace: 'jobBoard.assisted.review.cvChooseInplace',
  original: 'jobBoard.assisted.review.cvChooseOriginal',
} as const;

/**
 * Candidate review page of the automated assisted application, opened from
 * the signed link of the review e-mails (`?assisted_application_review=`).
 * The candidate approves, asks for changes, answers what only they know, or —
 * when a portal needs a human step — finishes on the portal with the kit and
 * confirms (career-ops "browser handoff").
 */

const WAITING_STATES = new Set(['drafting', 'regenerating', 'owner_review', 'submitting']);
// Actions whose outcome is the page's new state, shown at the top.
const STATE_ACTIONS = new Set<ReviewAction>(['approve', 'reject', 'withdraw', 'confirm_submitted', 'followup_send', 'followup_skip']);
// As the server accepts it (functions/src/assistedApplicationWithdrawal.js, withdrawal_reason_too_long).
const MAX_WITHDRAWAL_REASON = 1000;
// Before the page says its own limits: MAX_PHOTO_BYTES in functions/src/assistedApplicationTailoredCvPdf.js and
// MAX_FILES_PER_DOCUMENT in functions/src/assistedApplicationExtraDocuments.js.
const MAX_CV_PHOTO_BYTES = 2 * 1024 * 1024;
const MAX_FILES_PER_DOCUMENT = 15;
const INTL: Record<string, string> = { it: 'it-CH', de: 'de-CH', fr: 'fr-CH', en: 'en-GB' };

function localeForAfterSend(value: string): Locale {
  return value === 'en' || value === 'de' || value === 'fr' ? value : 'it';
}

function conciergePriceFor(locale: Locale): string {
  try {
    return new Intl.NumberFormat(INTL[locale], {
      style: 'currency', currency: APPLICATION_CONCIERGE_CURRENCY.toUpperCase(),
    }).format(APPLICATION_CONCIERGE_PRICE_EUR_CENTS / 100);
  } catch {
    return `${(APPLICATION_CONCIERGE_PRICE_EUR_CENTS / 100).toFixed(2)} ${APPLICATION_CONCIERGE_CURRENCY.toUpperCase()}`;
  }
}

function formatDeadline(ms: number | null, locale: string): string {
  if (!ms) return '';
  try {
    return new Intl.DateTimeFormat(INTL[locale] || 'it-CH', {
      weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Zurich',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

function formatSavedDate(ms: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(INTL[locale] || 'it-CH', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Zurich' }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }).catch(() => {});
      }}
      className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-edge px-2.5 text-xs font-semibold text-subtle hover:border-accent hover:text-link"
    >
      {copied ? <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
      {label}
    </button>
  );
}

/** Why an earlier save refused this text, as long as the field still holds it. */
function keptMessage(review: ReviewPayload, id: string, value: string | undefined): string {
  const kept = keptAnswerFor(review, id);
  return kept && kept.text.trim() === String(value || '').trim() ? kept.message : '';
}

/** The label of where a prefilled answer comes from: the CV, a rule of the platform, or the engine's principle. */
function answerProvenanceKey(question: ReviewQuestion): string | null {
  if (question.answerProvenance === 'platform_decision') return question.answerDecisionPrinciple ? `decision.${question.answerDecisionPrinciple}` : 'platform_rule';
  return question.answerProvenance || null;
}

/** What the server counts: the answer with its spaces collapsed (answerRules.js), the other texts trimmed. */
const answerLength = (value: string) => value.replace(/\s+/g, ' ').trim().length;

function QuestionField({ question, value, onChange, disabled, error, locale, savedAnswer, savedElsewhere }: {
  question: ReviewQuestion;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  locale: string;
  savedAnswer?: boolean;
  /** Saved meanwhile from another tab or device, with another text than the one being written here. */
  savedElsewhere?: string;
  error?: string;
}) {
  const { t } = useTranslation();
  const localizationWarning = question.localizationStatus === 'fallback'
    ? localizedQuestionWarning(locale, question.applicationQuestionLocale)
    : null;
  const showingSuggestion = Boolean(question.suggestedAnswer)
    && value.trim() === String(question.suggestedAnswer || '').trim();
  const originalPortalQuestion = question.localizationStatus !== 'fallback'
    && question.applicationQuestion
    && question.applicationQuestion.trim() !== question.question.trim()
    ? question.applicationQuestion
    : '';
  // min-w-0 / max-w-full: iOS Safari gives date inputs an intrinsic width that
  // ignores w-full and pushes them out of the card (giro di prova 2026-10-01).
  const inputClass = 'mt-1 block w-full min-w-0 max-w-full rounded-lg border border-edge bg-surface px-3 py-2.5 text-sm text-heading';
  // Without the native appearance a date input keeps the width it is given; the
  // height stays that of the other fields even while it is empty.
  const dateClass = `${inputClass} appearance-none min-h-[2.75rem] text-left`;
  return (
    <label className="block text-sm font-medium text-body">
      {question.localizationStatus === 'fallback' ? (
        <span role="note" className="mt-1 block rounded-lg border border-edge bg-surface p-3 text-xs font-normal text-body">
          <span className="block font-semibold text-danger">
            {localizationWarning?.message}
          </span>
          <span className="mt-1 block">
            <span className="font-semibold">{localizationWarning?.originalTextLabel}: </span>
            {question.applicationQuestion || question.question}
          </span>
        </span>
      ) : question.question}
      {originalPortalQuestion && (
        <span role="note" className="mt-1 block rounded-lg border border-edge bg-surface p-3 text-xs font-normal text-body">
          <span className="font-semibold">{t('jobBoard.assisted.review.originalPortalQuestion')}: </span>
          {originalPortalQuestion}
        </span>
      )}
      {question.required && <span className="text-danger"> *</span>}
      {question.why && <span className="mt-0.5 block text-xs font-normal text-subtle">{question.why}</span>}
      {question.answeredByPlatform && <span className="mt-0.5 block text-xs font-normal text-subtle">{t('jobBoard.assisted.review.answeredByPlatform')}</span>}
      {question.answeredByPlatform && answerProvenanceKey(question) && (
        <span className="mt-0.5 block text-xs font-normal text-subtle" data-answer-provenance={answerProvenanceKey(question)}>
          <span className="font-semibold">{t('jobBoard.assisted.review.answerProvenanceLabel')}: </span>
          {t(`jobBoard.assisted.review.answerFrom.${answerProvenanceKey(question)}`)}
        </span>
      )}
      {question.type === 'yes_no' ? (
        <select value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled} className={inputClass}>
          <option value="">—</option>
          <option value={t('jobBoard.assisted.review.yes')}>{t('jobBoard.assisted.review.yes')}</option>
          <option value={t('jobBoard.assisted.review.no')}>{t('jobBoard.assisted.review.no')}</option>
        </select>
      ) : question.type === 'choice' && question.options.length ? (
        <select value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled} className={inputClass}>
          <option value="">—</option>
          {question.options.map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
      ) : question.type === 'text' && (question.suggestedAnswer || question.answerMissingDetail) ? (
        <textarea
          rows={4}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          className={`${inputClass} resize-y`}
          aria-invalid={error ? true : undefined}
        />
      ) : (
        <input
          // Numbers as text: "80'000" is a valid Swiss amount the number input would refuse.
          type={question.type === 'date' ? 'date' : 'text'}
          inputMode={question.type === 'number' ? 'decimal' : undefined}
          min={question.type === 'date' ? question.minDate || undefined : undefined}
          placeholder={question.validation?.example || undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          className={question.type === 'date' ? dateClass : inputClass}
          aria-invalid={error ? true : undefined}
        />
      )}
      {(question.type === 'text' || question.type === 'number') && <TextLimitHint length={answerLength(value)} max={answerMaxLength(question)} />}
      {savedElsewhere && <span role="status" className="mt-1 block text-xs font-normal text-warning">{t('jobBoard.assisted.review.savedElsewhere', { answer: savedElsewhere })}</span>}
      {question.answerFromMemory && showingSuggestion && (
        <span role="note" className="mt-1 block text-xs font-normal text-subtle" data-answer-provenance="memory">
          {t('jobBoard.assisted.review.answerFromMemory', { date: formatSavedDate(question.answerFromMemory.savedAt, locale) })}
        </span>
      )}
      {question.suggestedAnswer && !savedAnswer && showingSuggestion && !question.answeredByPlatform && !question.answerFromMemory && (
        <span className="mt-1 block text-xs font-normal text-subtle">{t('jobBoard.assisted.review.answerDraftNotice')}</span>
      )}
      {question.answerEvidence?.length && showingSuggestion ? (
        <span role="note" className="mt-1 block text-xs font-normal text-subtle">
          <span className="font-semibold">{t('jobBoard.assisted.review.answerDraftEvidence')}: </span>
          {question.answerEvidence.map((excerpt) => `“${excerpt}”`).join(' · ')}
        </span>
      ) : null}
      {question.answerMissingDetail && showingSuggestion && (
        <span role="note" className="mt-1 block text-xs font-normal text-subtle">
          <span className="font-semibold">{t('jobBoard.assisted.review.answerDraftMissing')}: </span>
          {question.answerMissingDetail}
        </span>
      )}
      {/* Only facts: the status held today, never a permit to come (the server's options say it). */}
      {question.id === 'work_permit' && <span className="mt-1 block text-xs font-normal text-subtle">{t('jobBoard.assisted.review.permitRule')}</span>}
      {/* The profile save the page already does: the group «valid for all» says it once for all its questions, here only for the others. */}
      {question.savesToProfile && question.group !== 'all' && <span className="mt-1 block text-xs font-normal text-subtle">{t('jobBoard.assisted.review.groups.savesToProfile')}</span>}
      {error && <span className="mt-1 block text-xs font-normal text-danger" role="alert">{error}</span>}
    </label>
  );
}

const TEXT_FIELDS = new Set(['motivationShort', 'whyCompany']);

/** Fields shown to the candidate: an e-mail application uses the letter header and what the tailored CV prints. */
const shownFieldsOf = (review: ReviewPayload): ReviewFormField[] => (
  (review.formAnswers || []).filter((field) => (review.job.channel === 'email' ? field.inLetter || field.inCv : true))
);

function EditField({ field, value, onChange, disabled, error }: {
  field: ReviewFormField;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  error?: string;
}) {
  const { t } = useTranslation();
  const label = t(`jobBoard.assisted.review.field.${field.key}`, field.label);
  const inputClass = 'mt-1 block w-full min-w-0 max-w-full rounded-lg border border-edge bg-surface px-3 py-2 text-sm text-heading disabled:bg-surface-alt disabled:text-subtle';
  if (!field.editable) {
    return (
      <div className="text-sm">
        <p className="font-medium text-body">{label}</p>
        <p className="mt-1 break-words rounded-lg border border-edge bg-surface-alt px-3 py-2 text-subtle">{field.value || '—'}</p>
        {field.locked && (
          <p className="mt-1 text-xs text-subtle">
            {t(field.locked === 'alias' ? 'jobBoard.assisted.review.lockedAlias' : 'jobBoard.assisted.review.lockedQuestion')}
          </p>
        )}
      </div>
    );
  }
  if (field.key === 'location') return <ResidenceLocationInput value={value} onChange={onChange} disabled={disabled} error={error} label={label} />;
  const common = {
    value,
    onChange: (event: { target: { value: string } }) => onChange(event.target.value),
    disabled,
    placeholder: field.validation?.example || undefined,
    className: inputClass,
    'aria-invalid': error ? true : undefined,
  };
  return (
    <label className="block text-sm font-medium text-body">
      {label}{field.required && <span className="text-danger"> *</span>}
      {field.options?.length ? (
        // A closed list (the permit status), as the server words it in the candidate's language.
        <select value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled} className={inputClass} aria-invalid={error ? true : undefined}>
          <option value="">—</option>
          {field.options.map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
      ) : TEXT_FIELDS.has(field.key) ? <textarea rows={3} {...common} /> : <input type={field.key === 'phone' ? 'tel' : 'text'} {...common} />}
      {!field.options?.length && <TextLimitHint length={value.trim().length} max={field.validation?.maxLength || 200} />}
      {field.key === 'workPermit' && <span className="mt-1 block text-xs font-normal text-subtle">{t('jobBoard.assisted.review.permitRule')}</span>}
      {error && <span className="mt-1 block text-xs font-normal text-danger" role="alert">{error}</span>}
    </label>
  );
}

/** Another link is another application: nothing of what was written for the first one is carried over. */
export default function AssistedApplicationReview({ token }: { token: string }) {
  return <ReviewPage key={token} token={token} />;
}

function ReviewPage({ token }: { token: string }) {
  const { t, locale, revision: translationRevision } = useTranslation();
  const [data, setData] = useState<ReviewPayload | null>(null);
  const [afterSendEnabled, setAfterSendEnabled] = useState(false);
  const [relatedJobs, setRelatedJobs] = useState<SimilarJobCandidate[]>([]);
  const relatedSeenKey = useRef('');
  const [error, setError] = useState<string | null>(null);
  // What the server refused on save, per question id.
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [cvLineErrors, setCvLineErrors] = useState<Record<string, string>>({});
  // Fields the candidate touched: their rule is checked as they type.
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  // The photo that is not with us yet, and why the last action failed.
  const [photoFailed, setPhotoFailed] = useState<FailedUpload | null>(null);
  const failureCode = useRef('');
  const [packetDownloadError, setPacketDownloadError] = useState<string | null>(null);
  // Sensitive scans for a paper application remain File objects in this page's memory.
  const [postalLocalFiles, setPostalLocalFiles] = useState<Record<string, File[]>>({});
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // The answers the candidate typed in and has not saved: a new payload never replaces them.
  const [written, setWritten] = useState<WrittenAnswers>({});
  const [cvLines, setCvLines] = useState<Record<string, CvLineDraft>>({});
  // Texts whose field is gone or holds a newer saved version: listed to copy, never dropped.
  const [leftovers, setLeftovers] = useState<LeftoverText[]>([]);
  const [feedback, setFeedback] = useState('');
  const [showFeedback, setShowFeedback] = useState(false);
  const [confirmWithdrawal, setConfirmWithdrawal] = useState(false);
  const [withdrawalReason, setWithdrawalReason] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const [followup, setFollowup] = useState<FollowupPayload | null>(null);
  // The candidate's own changes to the letter, the e-mail and the fields.
  const [editing, setEditing] = useState(false);
  // Kept when the form is closed with unsaved changes: «Modifica» opens it where they were.
  const [edits, setEdits] = useState<ReviewEdits | null>(null);
  const [editTouched, setEditTouched] = useState<Record<string, boolean>>({});
  const [editServerErrors, setEditServerErrors] = useState<Record<string, string>>({});

  const currentToken = useRef(token);
  currentToken.current = token;
  const loadedToken = useRef<string | null>(null);
  // The first answer of the server, whatever it is: only then is it known where an interrupted visit's texts go.
  const [firstReading, setFirstReading] = useState(false);
  // What is being written, for a reading that ends after the last key.
  const writing = useRef({ answers, written, edits });
  writing.current = { answers, written, edits };
  const addLeftovers = useCallback((items: LeftoverText[]) => {
    if (items.length) setLeftovers((current) => [...current.filter((item) => !items.some((added) => added.key === item.key)), ...items]);
  }, []);
  const load = useCallback(async (): Promise<ReviewPayload | null> => {
    try {
      const payload = await fetchReview(token);
      if (currentToken.current !== token) return null;
      if ('kind' in payload && payload.kind === 'followup') {
        setFollowup(payload);
        setError(null);
        return null;
      }
      const review = payload as ReviewPayload;
      loadedToken.current = token;
      setData(review);
      // Drafted values stay local to the form; only an explicit save writes them as answers.
      const next = answersAfterLoad({ review, answers: writing.current.answers, written: writing.current.written });
      setAnswers(next.answers);
      setWritten(next.written);
      addLeftovers(next.leftovers);
      if (writing.current.edits) {
        const rebased = rebaseEdits(writing.current.edits, review, shownFieldsOf(review));
        setEdits(rebased.edits);
        addLeftovers(rebased.leftovers);
      }
      setError(null);
      return review;
    } catch (reason) {
      if (currentToken.current === token) setError(reason instanceof ReviewRequestError ? reason.code : 'network');
      return null;
    } finally {
      if (currentToken.current === token) setFirstReading(true);
    }
  }, [token, addLeftovers]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    let active = true;
    void getConfigValue('ASSISTED_APPLICATION_AFTER_SEND')
      .then((value) => { if (active) setAfterSendEnabled(String(value).trim().toLowerCase() === 'on'); })
      .catch(() => { if (active) setAfterSendEnabled(false); });
    return () => { active = false; };
  }, []);

  const relatedMatch = data?.job.relatedMatch;
  const relatedListingId = relatedMatch?.listingId || '';
  const relatedLocation = relatedMatch?.location || '';
  const relatedCanton = relatedMatch?.canton || '';
  const relatedSourceTitle = data?.job.title || '';
  const relatedSourceCompany = data?.job.company || '';
  useEffect(() => {
    let active = true;
    setRelatedJobs([]);
    if (!afterSendEnabled || data?.state !== 'submitted' || data.whatsappUrl || data.job.channel === 'whatsapp'
      || !relatedListingId || !relatedLocation || !relatedCanton || !relatedSourceTitle) return () => { active = false; };

    const source: SimilarJobCandidate = {
      id: relatedListingId,
      title: relatedSourceTitle,
      company: relatedSourceCompany,
      location: relatedLocation,
      canton: relatedCanton,
    };
    const requestLocale = localeForAfterSend(data.locale || locale);
    void fetchJobsForCanton(relatedCanton, requestLocale)
      .then((pool) => {
        if (!active) return;
        const publicJobs = pool.map(toSimilarJobCandidate).filter((job): job is SimilarJobCandidate => Boolean(job));
        setRelatedJobs(findAfterSendRelatedJobs(data.state, source, publicJobs, computeSimilarJobs));
      })
      .catch(() => { if (active) setRelatedJobs([]); });
    return () => { active = false; };
  }, [afterSendEnabled, data?.state, data?.locale, data?.whatsappUrl, data?.job.channel, relatedListingId,
    relatedLocation, relatedCanton, relatedSourceTitle, relatedSourceCompany, locale]);

  useEffect(() => {
    if (!afterSendEnabled || data?.state !== 'submitted' || data.whatsappUrl || relatedJobs.length === 0 || !relatedListingId) return;
    const key = `${relatedListingId}:${relatedJobs.map((job) => job.id).join(',')}`;
    if (relatedSeenKey.current === key) return;
    relatedSeenKey.current = key;
    Analytics.trackEvent('assisted_application_after_send_related_seen', {
      source_listing_id: relatedListingId,
      related_count: relatedJobs.length,
    });
  }, [afterSendEnabled, data?.state, data?.whatsappUrl, relatedJobs, relatedListingId]);

  useEffect(() => { setPostalLocalFiles({}); }, [token]);

  useEffect(() => {
    const eligibleIds = new Set((data?.documents || []).filter((document) => document.localOnly && !document.exemption).map((document) => document.id));
    setPostalLocalFiles((current) => Object.fromEntries(Object.entries(current).filter(([id, files]) => eligibleIds.has(id) && Array.isArray(files) && files.length > 0)));
  }, [data?.documents]);

  useAssistedApplicationDocumentRechecks(token, loadedToken.current === token ? data : null, setData);

  // While the agent works (drafting, sending) the page refreshes itself.
  useEffect(() => {
    if (!data || !WAITING_STATES.has(data.state)) return undefined;
    const timer = window.setInterval(() => { void load(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [data, load]);

  useEffect(() => {
    if (!confirmWithdrawal) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        // The reason stays as written: Escape closes the question, it does not answer it.
        setConfirmWithdrawal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmWithdrawal, busy]);

  const top = useRef<HTMLElement | null>(null);
  const run = async (action: ReviewAction, extra = {}): Promise<boolean> => {
    if (busy) return false;
    setBusy(action);
    setError(null);
    setFieldErrors({});
    setCvLineErrors({});
    setEditServerErrors({});
    try {
      await sendReviewAction(token, action, extra);
      setDone(action);
      // Saved: what this action carried is no longer a draft. The reading below shows it as the server holds it.
      if (action === 'answers') { writing.current.written = {}; setWritten({}); }
      if (action === 'edit') { writing.current.edits = null; setEdits(null); setEditing(false); }
      if (action === 'cv_lines') setCvLines({});
      if (action === 'reject') { setFeedback(''); setShowFeedback(false); }
      if (action === 'withdraw') {
        setConfirmWithdrawal(false);
        setWithdrawalReason('');
      }
      await load();
      // The buttons are at the bottom of a long page and the new state (sending,
      // a new version on its way, the follow-up decided) is shown at the top:
      // bring it into view. Saved answers and edits confirm next to their form.
      if (STATE_ACTIONS.has(action)) top.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return true;
    } catch (reason) {
      const code = reason instanceof ReviewRequestError ? reason.code : 'network';
      failureCode.current = code;
      // Saved from another tab meanwhile and nothing of this action was kept: show what is there now, then say
      // why (load clears the error it finds). What the candidate was writing stays: answers and edits are put
      // back on top of the new payload, and a text both sides changed is listed apart (UnsavedTexts).
      if (code === 'changed_meanwhile' || code === 'withdrawal_unavailable' || code === 'no_valid_answers') await load();
      setError(code);
      if (reason instanceof ReviewRequestError) {
        // An edit's field keys or a CV line may share a name with a question id (availability).
        if (action === 'edit') setEditServerErrors(reason.fields || {});
        else if (action === 'cv_lines') setCvLineErrors(reason.fields || {});
        else setFieldErrors(reason.fields || {});
      }
      return false;
    } finally {
      setBusy(null);
    }
  };

  const downloadPacket = async () => {
    if (busy) return;
    setBusy('postal_packet');
    setPacketDownloadError(null);
    try {
      const localDocuments = (data?.documents || [])
        .filter((document) => document.localOnly && !document.exemption)
        .map((document) => ({ id: document.id, label: document.label, files: postalLocalFiles[document.id] || [] }));
      await downloadPostalPacket(token, localDocuments, data?.postalPacket?.sourceBytes || 0, data?.postalPacket?.maxBytes || 0, pageLocale);
    } catch (reason) {
      setPacketDownloadError(reason instanceof ReviewRequestError ? reason.code : 'postal_packet_download_failed');
    } finally {
      setBusy(null);
    }
  };

  // The same rules the server applies on save (functions/src/lib/answerRules.js).
  const clientErrors = useMemo(() => {
    const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const errors: Record<string, string> = {};
    for (const question of data?.questions || []) {
      const view = { ...question, required: false };
      const result = validateAnswer(answers[question.id] || '', view, { todayIso });
      if (!result.ok) errors[question.id] = answerMessage(result, view, locale || 'it');
    }
    return errors;
  }, [data, answers, locale]);

  const saveAnswers = () => {
    if (Object.keys(clientErrors).length) setTouched(Object.fromEntries(Object.keys(clientErrors).map((id) => [id, true])));
    // Sent even with an answer this page already sees as wrong: the server refuses the save with the same words
    // and keeps what was written, so it is there on another device and for whoever helps the candidate.
    // The stored answers this page loaded: an answer saved meanwhile from another tab that this page
    // did not touch stays as it is, one both changed is the conflict the page reloads for.
    void run('answers', { answers, answerQuestionSnapshots: data?.answerQuestionSnapshots || {},
      answerRevisions: data?.answerRevisions || {}, answersWritten: Object.keys(written),
      keptAnswersShown: (data?.keptAnswers || []).filter((kept) => kept.matched).map((kept) => kept.id) });
  };

  // The documents the posting requires besides the CV and the letter: the file
  // travels as base64 with the browser's verdict on it (assistedApplicationDocumentCheck.ts).
  const fileToBase64 = (file: File) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const uploadDocument = async (document: { id: string }, file: File, check: DocumentCheck) => {
    const contentBase64 = await fileToBase64(file);
    return run('document_upload', { documentId: document.id, fileName: file.name, contentBase64, clientCheck: check });
  };
  // The optional photo of the tailored CV, whatever its format and size: made a small JPG here, or by the server
  // when this browser cannot read it. The server rebuilds the PDF with it.
  const uploadPhoto = async (chosen: File) => {
    if (busy) return;
    // Reading a large photo takes a while: nothing else starts meanwhile (run still sees the page as free).
    setBusy('photo_upload');
    setError(null);
    setPhotoFailed(null);
    const { file, problem } = await preparePhoto(chosen, data?.tailoredCv?.photoMaxBytes || MAX_CV_PHOTO_BYTES);
    const contentBase64 = problem ? '' : await fileToBase64(file).catch(() => '');
    if (!contentBase64) {
      setBusy(null);
      setPhotoFailed({ file: chosen, problem: problem || 'notOpened' });
      return;
    }
    // `photo_…`: the server looked at the picture and says what is wrong with it. Anything else can be tried again.
    if (!await run('photo_upload', { fileName: file.name, contentBase64 }) && !failureCode.current.startsWith('photo_')) {
      setPhotoFailed({ file: chosen, problem: 'failed' });
    }
  };
  const removeDocument = (document: { id: string }, fileId: string) => run('document_remove', { documentId: document.id, fileId });
  const setDocumentPrepared = (document: { id: string }, prepared: boolean) => run('document_set_prepared', { documentId: document.id, prepared });
  const setDocumentExemption = (document: { id: string }, exemption: string) => {
    if (exemption) setPostalLocalFiles((current) => ({ ...current, [document.id]: [] }));
    return run('document_set_exemption', { documentId: document.id, exemption });
  };
  const setLocalDocumentFiles = (document: { id: string }, files: File[]) => {
    setPostalLocalFiles((current) => ({ ...current, [document.id]: files }));
    setPacketDownloadError(null);
  };

  const shownFields = useMemo(() => (data ? shownFieldsOf(data) : []), [data]);

  const startEditing = () => {
    if (!data) return;
    const values = editValuesOf(data, shownFields);
    setEdits((current) => current || { values, base: values, snapshot: data.editSnapshot || '' });
    setEditTouched({});
    setEditServerErrors({});
    setDone(null);
    setEditing(true);
  };
  const discardEdits = () => {
    setEdits(null);
    setEditing(false);
    setEditServerErrors({});
  };

  // The same checks the server runs (assistedApplicationCandidateEdits.js).
  const editErrors = useMemo(() => {
    const errors: Record<string, string> = {};
    if (!editing || !data || !edits) return errors;
    const limits = data.editLimits;
    const checkText = (key: 'coverLetterText' | 'emailSubject' | 'emailBody', value: string) => {
      const limit = limits?.[key];
      const length = value.trim().length;
      if (limit && length < limit.min) errors[key] = t('jobBoard.assisted.review.textTooShort');
      else if (limit && length > limit.max) errors[key] = t('jobBoard.assisted.review.textTooLong');
    };
    checkText('coverLetterText', edits.values.coverLetterText || '');
    if (data.applicationEmail) {
      checkText('emailSubject', edits.values.emailSubject || '');
      checkText('emailBody', edits.values.emailBody || '');
    }
    for (const field of shownFields) {
      if (!field.editable || !(field.key in edits.values)) continue;
      const value = edits.values[field.key].trim();
      if (!value) {
        if (field.required) errors[field.key] = t('jobBoard.assisted.review.fieldRequired');
        continue;
      }
      // The server checks only what changed: a CV birth date «14. März 2010» or an older permit text never blocks a save.
      if (value === String(field.value || '').trim()) continue;
      if (field.validation && value.length > field.validation.maxLength) {
        errors[field.key] = t('jobBoard.assisted.review.textTooLong');
        continue;
      }
      const view = { type: 'text' as const, required: false, validation: field.validation };
      const result = validateAnswer(value, view);
      if (!result.ok) errors[field.key] = answerMessage(result, view, locale || 'it');
    }
    return errors;
  }, [editing, data, edits, shownFields, t, locale, translationRevision]);

  const editError = (key: string) => editServerErrors[key] || (editTouched[key] ? editErrors[key] : '');

  const saveEdits = async () => {
    if (Object.keys(editErrors).length) {
      setEditTouched(Object.fromEntries(Object.keys(editErrors).map((key) => [key, true])));
      return;
    }
    if (!edits) return;
    const { coverLetterText, emailSubject, emailBody, ...fields } = edits.values;
    await run('edit', {
      coverLetterText,
      ...(data?.applicationEmail ? { emailSubject, emailBody } : {}),
      fields,
      // The version these edits were made on, not the one read since: a change saved elsewhere is never undone.
      editSnapshot: edits.snapshot,
    });
  };

  const changeEdit = (key: string, value: string) => {
    setEdits((current) => (current ? { ...current, values: { ...current.values, [key]: value } } : current));
    setEditTouched((current) => ({ ...current, [key]: true }));
    setEditServerErrors((current) => ({ ...current, [key]: '' }));
  };

  // What an interrupted visit left in this browser (services/textDrafts.ts), put back where it belongs.
  const draftScope = useMemo(() => reviewDraftScope(token), [token]);
  useTextDraft(firstReading && !followup ? draftScope : null,
    reviewDraftFields({ answers, written, edits, cvLines, feedback, withdrawalReason, leftovers }),
    (stored) => {
      const restored = restoreReviewDraft(stored, data, shownFields, { answers, written });
      setAnswers(restored.answers);
      setWritten(restored.written);
      setEdits(restored.edits);
      setCvLines(restored.cvLines);
      addLeftovers(restored.leftovers);
      setWithdrawalReason(restored.withdrawalReason);
      setFeedback(restored.feedback);
      if (restored.feedback) setShowFeedback(true);
    });

  const answering = Boolean(data && data.can.answer && data.questions.length);
  const reviewing = Boolean(data && data.state === 'candidate_review' && !data.stale);
  const editable = Boolean(data?.can.edit && data.ready && data.coverLetter);
  const unsavedAnswers = unsavedAnswerIds(data, answers, written);
  const unsavedEdits = editedKeys(edits);
  const { current: cvLineDrafts, leftovers: cvLineLeftovers } = useMemo(() => splitCvLines(data, cvLines), [data, cvLines]);
  // Everything written here that no form on the page shows now.
  const unsavedTexts: LeftoverText[] = [
    ...(answering ? [] : unsavedAnswers.filter((id) => (answers[id] || '').trim())
      .map((id) => ({ key: `answer:${id}`, label: written[id].question, text: answers[id] }))),
    ...(editable ? [] : editLeftovers(edits)),
    ...cvLineLeftovers,
    ...(feedback.trim() && !(reviewing && data?.can.reject) ? [{ key: 'feedback', labelKey: 'jobBoard.assisted.review.feedbackLabel', text: feedback }] : []),
    ...(withdrawalReason.trim() && !(data?.can.withdraw && !data.stale) ? [{ key: 'withdrawalReason', labelKey: 'jobBoard.assisted.review.withdrawReasonLabel', text: withdrawalReason }] : []),
    ...leftovers,
    // Held by the server: refused or left behind by an earlier save, for a question no longer asked.
    ...(data?.keptAnswers || []).filter((kept) => !kept.matched).map((kept) => ({ key: `kept:${kept.id}`, label: kept.question, text: kept.text, fixed: true })),
  ];
  const dismissUnsaved = (key: string) => {
    if (key === 'feedback') setFeedback('');
    else if (key === 'withdrawalReason') setWithdrawalReason('');
    else if (key.startsWith('answer:')) setWritten(({ [key.slice('answer:'.length)]: _gone, ...rest }) => rest);
    else if (key.startsWith('cv:')) setCvLines(({ [key.slice('cv:'.length)]: _gone, ...rest }) => rest);
    else {
      setLeftovers((current) => current.filter((item) => item.key !== key));
      if (editLeftovers(edits).some((item) => item.key === key)) setEdits(null);
    }
  };
  // An approval sends what is saved: with a text still to save it waits for the candidate to decide.
  const unsavedForApproval = reviewing && !editing
    && Boolean((answering && unsavedAnswers.length) || (editable && unsavedEdits.length) || Object.keys(cvLineDrafts).length);
  const feedbackMax = data?.feedbackMaxChars || 2000;

  const openRequired = useMemo(
    () => (data?.questions || []).filter((question) => question.required && !String(answers[question.id] || '').trim()),
    [data, answers],
  );
  // Required documents not uploaded yet: they hold the send like an open question.
  const pageLocale = data?.locale || locale || 'it';
  const missingLocalDocuments = (data?.postalPacket?.localDocuments || [])
    .filter((document) => document.required && !(postalLocalFiles[document.id] || []).length)
    .map((document) => document.label);
  // However large the local files are: one that does not fit is named on the packet's index as «print it apart»
  // (services/assistedApplicationPostalPacket.ts) and holds back neither the packet nor the approval.
  const postalPacketReady = Boolean(data?.postalPacket?.ready && !missingLocalDocuments.length);
  const openDocuments = useMemo(() => (data?.documents || []).filter((document) => {
    if (!document.required || document.exemption) return false;
    if (data?.postalSubmission && document.localOnly) return !(postalLocalFiles[document.id] || []).length;
    if (document.delivery === 'service') return false;
    if (document.delivery === 'offline' && !data?.postalSubmission) return !document.preparedAt;
    return !document.files.length;
  }), [data, postalLocalFiles]);

  // What is wrong with the photo is said next to it, not at the end of a long page.
  const photoError = Boolean(error?.startsWith('photo_')) && Boolean(data?.can.uploadPhoto);
  const errorText = error ? t(`jobBoard.assisted.review.error.${error}`, t('jobBoard.assisted.review.error.generic')) : null;
  const afterSendLocale = localeForAfterSend(pageLocale);
  const conciergeOfferVisible = afterSendEnabled && data?.state === 'submitted' && !data.whatsappUrl
    && data.conciergeOfferAvailable === true;
  const conciergeLandingHref = `${APPLICATION_CONCIERGE_PATHS[afterSendLocale]}/`;
  const conciergePrice = conciergePriceFor(afterSendLocale);

  // A follow-up to the employer (af1 link): send it now, or stop it.
  if (followup) {
    const followupLocale = followup.locale || locale || 'it';
    return (
      <main className={`${REPLAY_PRIVATE_CLASS} mx-auto max-w-2xl px-4 py-8 sm:py-12`} {...REPLAY_PRIVATE_ATTRS}>
        <section ref={top} className="scroll-mt-4 space-y-5 rounded-2xl border border-edge bg-surface p-5 sm:p-7">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-accent">{t('jobBoard.assisted.pageEyebrow')}</p>
            <h1 className="mt-1 text-2xl font-bold font-display text-heading">{t('jobBoard.assisted.followup.title')}</h1>
            <p className="mt-1 text-sm text-subtle">{followup.job.title} — {followup.job.company}</p>
          </div>
          <p className="text-sm leading-relaxed text-body">{t('jobBoard.assisted.followup.intro', { company: followup.job.company })}</p>
          <div className="whitespace-pre-line rounded-xl border border-edge bg-surface-alt p-4 text-sm leading-relaxed text-body">{followup.body}</div>
          {followup.state === 'awaiting_candidate' && (
            <p className="flex items-start gap-2 text-sm text-body">
              <Clock3 className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              {t('jobBoard.assisted.followup.autoAt', { deadline: formatDeadline(followup.deadlineAt, followupLocale) })}
            </p>
          )}
          {followup.state === 'sent' && <p className="text-sm text-success" role="status">{t('jobBoard.assisted.followup.sent')}</p>}
          {followup.state === 'stopped' && <p className="text-sm text-subtle" role="status">{t('jobBoard.assisted.followup.stopped')}</p>}
          {!['awaiting_candidate', 'sent', 'stopped'].includes(followup.state) && <p className="text-sm text-subtle" role="status">{t('jobBoard.assisted.followup.gone')}</p>}
          {errorText && <p className="text-sm text-danger" role="alert">{errorText}</p>}
          {followup.can.send && (
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={Boolean(busy)} onClick={() => { void run('followup_send'); }} className="inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent hover:bg-accent-hover disabled:opacity-60">
                {busy === 'followup_send' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />} {t('jobBoard.assisted.followup.send')}
              </button>
              <button type="button" disabled={Boolean(busy)} onClick={() => { void run('followup_skip'); }} className="inline-flex items-center gap-2 rounded-xl border border-edge px-4 py-2.5 text-sm font-semibold text-body hover:bg-surface-alt disabled:opacity-60">
                {t('jobBoard.assisted.followup.skip')}
              </button>
            </div>
          )}
        </section>
      </main>
    );
  }

  // The candidate's letter, CV lines, personal data and photo: never in a session replay.
  return (
    <main className={`${REPLAY_PRIVATE_CLASS} mx-auto max-w-2xl px-4 py-8 sm:py-12`} {...REPLAY_PRIVATE_ATTRS}>
      <section ref={top} className="scroll-mt-4 space-y-6 rounded-2xl border border-edge bg-surface p-5 sm:p-7">
        <div className="flex items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-subtle text-accent">
            <FileText className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-accent">{t('jobBoard.assisted.pageEyebrow')}</p>
            <h1 className="mt-1 text-2xl font-bold font-display text-heading">{t('jobBoard.assisted.review.title')}</h1>
            {data && <p className="mt-1 text-sm text-subtle">{data.job.title} — {data.job.company}</p>}
          </div>
        </div>

        {!data && !error && (
          <div className="flex items-center gap-2 text-sm text-subtle" role="status">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> {t('jobBoard.assisted.loading')}
          </div>
        )}

        {data?.stale && !data.preparingNext && (
          <div className="rounded-xl border border-warning-border bg-warning-subtle/60 p-4 text-sm text-body" role="status">
            {t('jobBoard.assisted.review.stale')}
          </div>
        )}

        {firstReading && <UnsavedTexts items={unsavedTexts} onDismiss={dismissUnsaved} />}

        {data && (!data.stale || data.preparingNext) && WAITING_STATES.has(data.state) && (
          // A waiting state is saved work in a queue, not a request in flight:
          // the candidate can close the page, the e-mail tells them what happened.
          data.state === 'submitting' ? (
            <div className="flex items-start gap-3 rounded-xl border border-success-border bg-success-subtle p-4" role="status">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
              <p className="text-sm leading-relaxed text-body">{t('jobBoard.assisted.review.waiting.submitting')}</p>
            </div>
          ) : (
            <div className="flex items-start gap-3 rounded-xl border border-info-border bg-info-subtle/60 p-4" role="status">
              <Clock3 className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden="true" />
              <p className="text-sm leading-relaxed text-body">{t(`jobBoard.assisted.review.waiting.${data.state}`)}</p>
            </div>
          )
        )}

        {data?.state === 'withdrawn' && <p role="status" className="rounded-xl border border-edge bg-surface-raised p-4 text-sm leading-relaxed text-body">{t('jobBoard.assisted.review.withdrawn')}</p>}

        {data && data.state === 'submitted' && (data.whatsappUrl ? (
          // A WhatsApp application: the last step is the candidate's chat from the phone.
          <div className="space-y-3 rounded-xl border border-success-border bg-success-subtle p-4" role="status">
            <div className="flex items-start gap-3">
              <MessageSquare className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
              <p className="text-sm leading-relaxed text-body">{t('jobBoard.assisted.review.submittedWhatsapp')}</p>
            </div>
            <a href={data.whatsappUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-hover">
              <ExternalLink className="h-4 w-4" aria-hidden="true" /> {t('jobBoard.assisted.review.openWhatsapp')}
            </a>
          </div>
        ) : (
          <div className="flex items-start gap-3 rounded-xl border border-success-border bg-success-subtle p-4" role="status">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
            <p className="text-sm leading-relaxed text-body">{t(data.postalSubmission ? 'jobBoard.assisted.review.postal.submitted' : 'jobBoard.assisted.review.submitted')}</p>
          </div>
        ))}

        {Boolean(data?.employerResponse || data?.employerResponseTimeline?.length) && <AssistedApplicationEmployerResponse response={data.employerResponse} timeline={data.employerResponseTimeline} />}

        {/* After the sending: the documents that left, to keep, with the editable Word copies beside them. */}
        {data && data.state === 'submitted' && data.keptDocuments && (
          <AssistedApplicationKeptDocuments kept={data.keptDocuments} token={token} cvPhotoPrinted={Boolean(data.tailoredCv?.photoPrinted)} />
        )}

        {/* After the sending: people named on public pages of the employer, when the server found any (or none). */}
        {data && data.state === 'submitted' && <AssistedApplicationCompanyContacts contacts={data.companyContacts} />}

        {data && data.state === 'submitted' && !data.whatsappUrl && relatedJobs.length > 0 && (
          <section className="space-y-3 rounded-xl border border-edge bg-surface-alt p-4" aria-labelledby="assisted-after-send-related-title">
            <div>
              <h2 id="assisted-after-send-related-title" className="text-base font-bold text-heading">
                {t('jobBoard.assisted.review.afterSend.relatedTitle')}
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-subtle">{t('jobBoard.assisted.review.afterSend.relatedIntro')}</p>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {relatedJobs.slice(0, 3).map((job, index) => {
                const href = job.slug
                  ? buildPath({ activeTab: 'job-board', jobBoardCanton: job.canton.toUpperCase(), jobSlug: job.slug }, afterSendLocale)
                  : '';
                if (!href) return null;
                return (
                  <a
                    key={job.id}
                    href={href}
                    onClick={() => Analytics.trackEvent('assisted_application_after_send_job_open', {
                      listing_id: job.id,
                      position: index + 1,
                    })}
                    className="flex min-h-[72px] flex-col justify-center rounded-lg border border-edge bg-surface px-3 py-2 text-body hover:border-accent-border hover:bg-surface-raised/50"
                  >
                    <span className="text-sm font-semibold text-heading">{job.title}</span>
                    <span className="mt-0.5 text-xs text-subtle">{job.company || job.location}</span>
                    <span className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-link">
                      {t('jobBoard.assisted.review.afterSend.relatedOpen')} <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </span>
                  </a>
                );
              })}
            </div>
          </section>
        )}

        {conciergeOfferVisible && (
          <section className="space-y-3 rounded-xl border border-accent-border bg-accent-subtle/50 p-4" aria-labelledby="assisted-after-send-concierge-title">
            <div>
              <h2 id="assisted-after-send-concierge-title" className="text-base font-bold text-heading">
                {t('jobBoard.assisted.review.afterSend.conciergeTitle')}
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-body">
                {t('jobBoard.assisted.review.afterSend.conciergeBody', {
                  positions: APPLICATION_CONCIERGE_MAX_POSITIONS,
                  days: APPLICATION_CONCIERGE_DURATION_DAYS,
                  price: conciergePrice,
                })}
              </p>
            </div>
            <a
              href={conciergeLandingHref}
              onClick={() => Analytics.trackEvent('assisted_application_after_send_service_open')}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-hover"
            >
              {t('jobBoard.assisted.review.afterSend.conciergeOpen')} <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </a>
          </section>
        )}

        {data && data.state === 'owner_takeover' && (
          <div className="flex items-start gap-3 rounded-xl border border-info-border bg-info-subtle/60 p-4" role="status">
            <UserCheck className="mt-0.5 h-5 w-5 shrink-0 text-info" aria-hidden="true" />
            <p className="text-sm leading-relaxed text-body">{t('jobBoard.assisted.review.takeover')}</p>
          </div>
        )}

        {data && !data.stale && data.state === 'candidate_review' && (
          <div className="flex items-start gap-3 rounded-xl border border-warning-border bg-warning-subtle/60 p-4">
            <Clock3 className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
            <p className="text-sm leading-relaxed text-body">
              {openRequired.length
                ? t('jobBoard.assisted.review.heldByQuestions')
                : openDocuments.length
                  ? t('jobBoard.assisted.review.heldByDocuments')
                  : t(data.postalSubmission ? 'jobBoard.assisted.review.autoPostalAt' : 'jobBoard.assisted.review.autoApproveAt', { deadline: formatDeadline(data.deadlineAt, pageLocale) })}
            </p>
          </div>
        )}

        {/* A profile that is not a full match goes on: said here, above the questions, before the candidate decides. */}
        {data && data.fit && data.can.answer && (
          <AssistedApplicationFitNotice fit={data.fit} locale={pageLocale} hasQuestions={data.questions.length > 0} canEdit={Boolean(data.can.edit)} />
        )}

        {data && data.can.answer && data.questions.length > 0 && (
          <form
            className="space-y-4 rounded-xl border border-edge bg-surface-alt p-4"
            onSubmit={(event) => { event.preventDefault(); saveAnswers(); }}
          >
            <h2 className="text-base font-bold text-heading">{t('jobBoard.assisted.review.questionsTitle')}</h2>
            <AssistedApplicationQuestionGroups
              questions={data.questions}
              renderQuestion={(question) => (
                <QuestionField
                  question={question}
                  locale={pageLocale}
                  value={answers[question.id] || ''}
                  savedAnswer={Boolean(String(data.answers?.[question.id] || '').trim())}
                  savedElsewhere={written[question.id]?.savedElsewhere}
                  onChange={(value) => {
                    setWritten((current) => (current[question.id] ? current : { ...current, [question.id]: writtenAnswer(question, data) }));
                    setAnswers((current) => ({ ...current, [question.id]: value }));
                    setTouched((current) => ({ ...current, [question.id]: true }));
                    setFieldErrors((current) => ({ ...current, [question.id]: '' }));
                  }}
                  disabled={Boolean(busy)}
                  error={fieldErrors[question.id] || (touched[question.id] ? clientErrors[question.id] : '') || keptMessage(data, question.id, answers[question.id])}
                />
              )}
            />
            <button type="submit" disabled={Boolean(busy)} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-accent px-4 text-sm font-semibold text-accent hover:bg-accent-subtle disabled:opacity-60">
              {busy === 'answers' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {busy === 'answers' ? t('jobBoard.assisted.review.checkingAnswers') : t('jobBoard.assisted.review.saveAnswers')}
            </button>
            {unsavedAnswers.length > 0 && !busy && <p className="text-xs text-warning" role="status">{t('jobBoard.assisted.review.answersUnsaved')}</p>}
            {done === 'answers' && !unsavedAnswers.length && (openRequired.length
              ? <p className="text-xs text-warning" role="status">{t('jobBoard.assisted.review.answersStillOpen')}</p>
              : <p className="text-xs text-success" role="status">{t('jobBoard.assisted.review.answersSaved')}</p>)}
          </form>
        )}

        {/* A portal form: the fields and answers as they stand, to check before approving (no screenshot of the portal exists). */}
        {data && data.state === 'candidate_review' && !data.stale && data.ready && data.job.channel !== 'email' && (
          <AssistedApplicationFormPreview fields={data.formAnswers || []} questions={data.questions || []} answers={answers} />
        )}

        {data?.receivedFiles && (
          <AssistedApplicationReceivedFiles
            received={data.receivedFiles}
            disabled={Boolean(busy)}
            onUse={(fileId, documentId) => run('received_file_use', { fileId, documentId })}
            onRemove={(fileId) => run('received_file_remove', { fileId })}
          />
        )}

        {data && (data.can.uploadDocuments && data.state !== 'candidate_handoff'
          || (data.postalSubmission && data.state === 'candidate_handoff' && data.documents?.some((document) => document.localOnly))) && (data.documents?.length ?? 0) > 0 && (
          <AssistedApplicationDocuments
            documents={data.state === 'candidate_handoff' ? (data.documents || []).filter((document) => document.localOnly) : data.documents || []}
            limits={data.documentLimits || { maxBytes: MAX_UPLOAD_BYTES, maxFiles: MAX_FILES_PER_DOCUMENT }}
            disabled={Boolean(busy)}
            onUpload={uploadDocument}
            onRemove={removeDocument}
            onSetPrepared={setDocumentPrepared}
            onSetExemption={setDocumentExemption}
            postalSubmission={Boolean(data.postalSubmission)}
            localFiles={postalLocalFiles}
            onLocalFilesChange={setLocalDocumentFiles}
            localDocumentsOnly={data.state === 'candidate_handoff'}
          />
        )}

        {data?.postalSubmission && data.state === 'candidate_review' && data.postalPacket && !postalPacketReady && (
          <div className="rounded-lg border border-warning-border bg-warning-subtle/40 p-3 text-sm text-body" role="status">
            {data.postalPacket.tooLarge
              ? t('jobBoard.assisted.review.postal.packetTooLarge', { mb: Math.round(data.postalPacket.maxBytes / (1024 * 1024)) })
              : data.postalPacket.unsupportedFiles.length > 0
                ? t('jobBoard.assisted.review.postal.packetUnsupported', { files: data.postalPacket.unsupportedFiles.join(', ') })
                : data.postalPacket.missingDocuments.length > 0 || missingLocalDocuments.length > 0
                  ? t('jobBoard.assisted.review.postal.packetMissing', { documents: [...data.postalPacket.missingDocuments, ...missingLocalDocuments].join(', ') })
                  : t('jobBoard.assisted.review.postal.packetSizeUnavailable')}
          </div>
        )}

        {data && data.ready && (data.state === 'candidate_review' || data.state === 'candidate_handoff') && data.coverLetter && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold text-heading">{t('jobBoard.assisted.review.letterTitle')}</h2>
              <div className="flex flex-wrap items-center gap-3">
                {data.coverLetterUrl && !data.postalSubmission && (
                  <a href={data.coverLetterUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm font-semibold text-link hover:underline">
                    <FileText className="h-4 w-4" aria-hidden="true" /> {t('jobBoard.assisted.review.letterPdf')}
                  </a>
                )}
                {/* The saved letter, not the edits in progress. */}
                {data.word?.letter && !editing && !data.postalSubmission && <WordCopyLink token={token} file="letter.docx" />}
                {data.can.edit && !editing && (
                  <button type="button" onClick={startEditing} disabled={Boolean(busy)} className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-edge px-3 text-sm font-semibold text-body hover:border-accent hover:text-link disabled:opacity-60">
                    <Pencil className="h-4 w-4" aria-hidden="true" /> {t('jobBoard.assisted.review.edit')}
                  </button>
                )}
              </div>
            </div>
            {(data.word?.letter || data.word?.cv) && !editing && <p className="text-xs text-subtle">{t('jobBoard.assisted.review.wordCopyNote')}</p>}
            {done === 'edit' && !editing && !unsavedEdits.length && <p className="text-xs text-success" role="status">{t('jobBoard.assisted.review.editsSaved')}</p>}
            {!editing && editable && unsavedEdits.length > 0 && (
              <div className="space-y-2 rounded-xl border border-warning-border bg-warning-subtle/60 p-4 text-sm text-body" role="status">
                <p>{t('jobBoard.assisted.review.editsParked')}</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={startEditing} disabled={Boolean(busy)} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-accent px-4 text-sm font-semibold text-accent hover:bg-accent-subtle disabled:opacity-60">
                    {t('jobBoard.assisted.review.editsResume')}
                  </button>
                  <button type="button" onClick={discardEdits} disabled={Boolean(busy)} className="inline-flex min-h-[44px] items-center rounded-lg px-4 text-sm font-semibold text-subtle hover:text-link disabled:opacity-60">
                    {t('jobBoard.assisted.review.editsDiscard')}
                  </button>
                </div>
              </div>
            )}
            {editing && edits ? (
              <form className="space-y-4 rounded-xl border border-accent-border bg-accent-subtle/30 p-4" onSubmit={(event) => { event.preventDefault(); void saveEdits(); }}>
                <p className="text-sm text-body">{t(data.applicationEmail ? 'jobBoard.assisted.review.editIntroEmail' : 'jobBoard.assisted.review.editIntro')}</p>
                <label className="block text-sm font-medium text-body">
                  {t('jobBoard.assisted.review.letterLabel')}
                  <textarea
                    value={edits.values.coverLetterText || ''}
                    onChange={(event) => changeEdit('coverLetterText', event.target.value)}
                    rows={14}
                    disabled={Boolean(busy)}
                    className="mt-1 block w-full min-w-0 max-w-full rounded-lg border border-edge bg-surface px-3 py-2 text-sm leading-relaxed text-heading"
                    aria-invalid={editError('coverLetterText') ? true : undefined}
                  />
                  <TextLimitHint length={(edits.values.coverLetterText || '').trim().length} max={data.editLimits?.coverLetterText.max || 8000} />
                  {editError('coverLetterText') && <span className="mt-1 block text-xs font-normal text-danger" role="alert">{editError('coverLetterText')}</span>}
                </label>
                {data.applicationEmail && (
                  <div className="space-y-3">
                    <label className="block text-sm font-medium text-body">
                      {t('jobBoard.assisted.review.emailSubjectLabel')}
                      <input
                        type="text"
                        value={edits.values.emailSubject || ''}
                        onChange={(event) => changeEdit('emailSubject', event.target.value)}
                        disabled={Boolean(busy)}
                        className="mt-1 block w-full min-w-0 max-w-full rounded-lg border border-edge bg-surface px-3 py-2 text-sm text-heading"
                        aria-invalid={editError('emailSubject') ? true : undefined}
                      />
                      <TextLimitHint length={(edits.values.emailSubject || '').trim().length} max={data.editLimits?.emailSubject.max || 250} />
                      {editError('emailSubject') && <span className="mt-1 block text-xs font-normal text-danger" role="alert">{editError('emailSubject')}</span>}
                    </label>
                    <label className="block text-sm font-medium text-body">
                      {t('jobBoard.assisted.review.emailBodyLabel')}
                      <textarea
                        value={edits.values.emailBody || ''}
                        onChange={(event) => changeEdit('emailBody', event.target.value)}
                        rows={10}
                        disabled={Boolean(busy)}
                        className="mt-1 block w-full min-w-0 max-w-full rounded-lg border border-edge bg-surface px-3 py-2 text-sm leading-relaxed text-heading"
                        aria-invalid={editError('emailBody') ? true : undefined}
                      />
                      <TextLimitHint length={(edits.values.emailBody || '').trim().length} max={data.editLimits?.emailBody.max || 4000} />
                      {editError('emailBody') && <span className="mt-1 block text-xs font-normal text-danger" role="alert">{editError('emailBody')}</span>}
                    </label>
                  </div>
                )}
                {shownFields.length > 0 && (
                  <fieldset className="space-y-3">
                    <legend className="text-sm font-semibold text-heading">{t('jobBoard.assisted.review.fieldsTitle')}</legend>
                    {shownFields.map((field) => (
                      <EditField
                        key={field.key}
                        field={field}
                        value={edits.values[field.key] ?? field.value}
                        onChange={(value) => changeEdit(field.key, value)}
                        disabled={Boolean(busy)}
                        error={editError(field.key)}
                      />
                    ))}
                  </fieldset>
                )}
                <div className="flex flex-wrap gap-2">
                  <button type="submit" disabled={Boolean(busy)} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-hover disabled:opacity-60">
                    {busy === 'edit' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                    {t('jobBoard.assisted.review.saveEdits')}
                  </button>
                  <button type="button" onClick={() => { if (unsavedEdits.length) { setEditing(false); setEditServerErrors({}); } else discardEdits(); }} disabled={Boolean(busy)} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-edge px-4 text-sm font-semibold text-subtle hover:border-accent hover:text-link disabled:opacity-60">
                    {t('jobBoard.assisted.review.cancelEdits')}
                  </button>
                </div>
              </form>
            ) : (
              <>
                {data.postalSubmission && !data.documents?.some((document) => document.id === 'handwritten_letter' && document.exemption) && <p className="rounded-lg border border-info-border bg-info-subtle/40 px-3 py-2 text-xs text-body">{t('jobBoard.assisted.review.postal.handwriteLetter')}</p>}
                <div className="max-h-96 overflow-y-auto whitespace-pre-line rounded-xl border border-edge bg-surface-alt p-4 text-sm leading-relaxed text-body">
                  {data.coverLetter.text}
                </div>
                {data.applicationEmail && (
                  <details className="rounded-xl border border-edge p-4 text-sm">
                    <summary className="cursor-pointer font-semibold text-heading">{t('jobBoard.assisted.review.emailTitle', { to: data.applicationEmail.to })}</summary>
                    <p className="mt-2 font-medium text-body">{data.applicationEmail.subject}</p>
                    <p className="mt-2 whitespace-pre-line text-subtle">{data.applicationEmail.body}</p>
                  </details>
                )}
                {data.state === 'candidate_review' && shownFields.some((field) => field.value) && (
                  <details className="rounded-xl border border-edge p-4 text-sm">
                    <summary className="cursor-pointer font-semibold text-heading">{t('jobBoard.assisted.review.fieldsTitle')}</summary>
                    <dl className="mt-2 space-y-2">
                      {shownFields.filter((field) => field.value).map((field) => (
                        <div key={field.key}>
                          <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{t(`jobBoard.assisted.review.field.${field.key}`, field.label)}</dt>
                          <dd className="mt-0.5 break-words text-body">{field.value}</dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                )}
              </>
            )}
            {data.tailoredCv && (
              <div className="space-y-2 rounded-xl border border-edge p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold text-heading">{t('jobBoard.assisted.review.cvTitle')}</h3>
                  <div className="flex flex-wrap items-center gap-3">
                    {data.tailoredCv.url && (
                      <a href={data.tailoredCv.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-link hover:underline">
                        <FileText className="h-4 w-4" aria-hidden="true" /> {t('jobBoard.assisted.review.cvPdf')}
                      </a>
                    )}
                    {data.word?.cv && <WordCopyLink token={token} file="cv.docx" />}
                  </div>
                </div>
                <p className="text-subtle">{t('jobBoard.assisted.review.cvIntro')}</p>
                {/* The PDF carries the photo (photoPrinted); the Word copy never does. */}
                {data.word?.cv && data.tailoredCv.photoPrinted && <p className="text-xs text-subtle">{t('jobBoard.assisted.review.wordCopyNoPhoto')}</p>}
                {data.tailoredCv.permitOmitted && <p className="text-xs text-subtle">{t('jobBoard.assisted.review.cvPermitOmitted')}</p>}
                {data.ats?.original && (
                  <p className="text-xs text-subtle">
                    {t('jobBoard.assisted.review.cvAts', {
                      before: data.ats.original.keywordCoverage ?? '—',
                      after: data.ats.tailored?.keywordCoverage ?? '—',
                    })}
                  </p>
                )}
                <fieldset className="space-y-1" disabled={!data.can.chooseCv || Boolean(busy)}>
                  {((data.tailoredCv.inplace ? ['tailored', 'inplace', 'original'] : ['tailored', 'original']) as Array<keyof typeof CV_CHOICE_LABELS>).map((choice) => (
                    <label key={choice} className="flex items-center gap-2">
                      <input type="radio" name="cv-choice" checked={data.tailoredCv?.choice === choice} onChange={() => { void run('cv_choice', { cvChoice: choice }); }} />
                      {t(CV_CHOICE_LABELS[choice])}
                    </label>
                  ))}
                </fieldset>
                {/* The personal data of this page are printed by the tailored CV only: the candidate's own file keeps its own. */}
                <p className="text-xs text-subtle">{t(data.tailoredCv.inplace ? 'jobBoard.assisted.review.cvPersonalDataNoteInplace' : 'jobBoard.assisted.review.cvPersonalDataNote')}</p>
                {data.tailoredCv.inplaceNeedsPageCheck && (
                  <p className="text-xs text-subtle">{t('jobBoard.assisted.review.cvInplaceNeedsCheck')}</p>
                )}
                {data.tailoredCv.inplace && (
                  <div className="space-y-1 text-xs text-subtle">
                    <p>{t('jobBoard.assisted.review.cvInplaceNote', { patched: data.tailoredCv.inplace.patched, kept: data.tailoredCv.inplace.kept })}</p>
                    {data.tailoredCv.inplace.url && (
                      <a href={data.tailoredCv.inplace.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-link hover:underline">
                        <FileText className="h-4 w-4" aria-hidden="true" /> {t('jobBoard.assisted.review.cvInplaceDocx')}
                      </a>
                    )}
                  </div>
                )}
                {data.can.reviewCvLines && data.tailoredCv.changes && (
                  <AssistedApplicationCvChanges
                    changes={data.tailoredCv.changes}
                    drafts={cvLineDrafts}
                    errors={cvLineErrors}
                    disabled={Boolean(busy) || data.tailoredCv.choice === 'original'}
                    onDraft={(id, draft) => {
                      setCvLines((current) => ({ ...current, [id]: draft }));
                      setCvLineErrors((current) => ({ ...current, [id]: '' }));
                    }}
                    onSave={(choices) => run('cv_lines', { choices })}
                  />
                )}
                {data.can.uploadPhoto && (
                  <div className="space-y-2 border-t border-edge pt-3">
                    <p className="font-medium text-heading">{t('jobBoard.assisted.review.photoTitle')}</p>
                    <p className="text-xs text-subtle">
                      {t(data.tailoredCv.photoAdvice === 'recommended' ? 'jobBoard.assisted.review.photoAdviceRecommended' : 'jobBoard.assisted.review.photoAdviceOptional')}
                    </p>
                    {data.tailoredCv.photo ? (
                      <div className="flex flex-wrap items-center gap-3">
                        {/* Given is not printed: with the standard-font writer the PDF has no photo. */}
                        <span className="text-body">{t(data.tailoredCv.photoPrinted === false ? 'jobBoard.assisted.review.photoNotPrinted' : 'jobBoard.assisted.review.photoIncluded')}</span>
                        <button
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() => { void run('photo_remove'); }}
                          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-edge px-4 text-sm font-semibold text-subtle hover:border-accent hover:text-link disabled:opacity-60"
                        >
                          {t('jobBoard.assisted.review.photoRemove')}
                        </button>
                      </div>
                    ) : (
                      <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-edge px-4 text-sm font-semibold text-subtle hover:border-accent hover:text-link">
                        <input
                          type="file"
                          accept="image/*"
                          className="sr-only"
                          disabled={Boolean(busy)}
                          onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = '';
                            if (file) void uploadPhoto(file);
                          }}
                        />
                        {busy === 'photo_upload' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                        {t('jobBoard.assisted.review.photoAdd')}
                      </label>
                    )}
                    {photoError && <p className="text-sm text-danger" role="alert">{errorText}</p>}
                    <UploadProblemNotice failed={photoFailed} onRetry={(file) => { void uploadPhoto(file); }} disabled={Boolean(busy)} />
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {data && data.state === 'candidate_handoff' && data.postalSubmission && (
          <section className="space-y-4 rounded-xl border border-accent-border bg-accent-subtle/40 p-4" aria-labelledby="postal-submission-title">
            <div>
              <h2 id="postal-submission-title" className="text-base font-bold text-heading">{t('jobBoard.assisted.review.postal.title')}</h2>
              <p className="mt-1 text-sm leading-relaxed text-body">{t('jobBoard.assisted.review.postal.body')}</p>
            </div>
            {postalPacketReady ? (
              <button type="button" onClick={() => { void downloadPacket(); }} disabled={Boolean(busy)} aria-busy={busy === 'postal_packet'} className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-hover disabled:opacity-60">
                {busy === 'postal_packet' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
                {t('jobBoard.assisted.review.postal.downloadPacket')}
              </button>
            ) : (
              <p className="rounded-lg border border-warning-border bg-warning-subtle/40 p-3 text-sm text-body" role="status">
                {data.postalPacket?.tooLarge
                  ? t('jobBoard.assisted.review.postal.packetTooLarge', { mb: Math.round((data.postalPacket?.maxBytes || 0) / (1024 * 1024)) })
                  : (data.postalPacket?.unsupportedFiles.length || 0) > 0
                    ? t('jobBoard.assisted.review.postal.packetUnsupported', { files: data.postalPacket?.unsupportedFiles.join(', ') })
                    : (data.postalPacket?.missingDocuments.length || 0) > 0 || missingLocalDocuments.length > 0
                      ? t('jobBoard.assisted.review.postal.packetMissing', { documents: [...(data.postalPacket?.missingDocuments || []), ...missingLocalDocuments].join(', ') })
                      : t('jobBoard.assisted.review.postal.packetSizeUnavailable')}
              </p>
            )}
            {postalPacketReady && (data.postalPacket?.separateFiles?.length || 0) > 0 && (
              <p className="break-words rounded-lg border border-warning-border bg-warning-subtle/40 p-3 text-sm text-body" role="status">
                {t('jobBoard.assisted.review.postal.packetSeparate', { files: data.postalPacket?.separateFiles?.join(', ') || '' })}
              </p>
            )}
            {packetDownloadError && <p className="text-sm text-danger" role="alert">{t(`jobBoard.assisted.review.postal.${packetDownloadError}`, t('jobBoard.assisted.review.postal.packetDownloadError'))}</p>}
            <dl className="grid gap-3 rounded-lg border border-edge bg-surface p-3 text-sm sm:grid-cols-2">
              <div><dt className="text-xs font-semibold uppercase tracking-wide text-muted">{t('jobBoard.assisted.review.postal.recipient')}</dt><dd className="mt-1 break-words text-body">{data.postalSubmission.recipient}</dd></div>
              <div><dt className="text-xs font-semibold uppercase tracking-wide text-muted">{t('jobBoard.assisted.review.postal.deadline')}</dt><dd className="mt-1 break-words text-body">{data.postalSubmission.deadline}</dd></div>
              <div className="sm:col-span-2"><dt className="text-xs font-semibold uppercase tracking-wide text-muted">{t('jobBoard.assisted.review.postal.address')}</dt><dd className="mt-1 whitespace-pre-wrap text-body">{data.postalSubmission.address}</dd></div>
              <div className="sm:col-span-2"><dt className="text-xs font-semibold uppercase tracking-wide text-muted">{t('jobBoard.assisted.review.postal.envelopeMarking')}</dt><dd className="mt-1 break-words font-medium text-body">{data.postalSubmission.envelopeMarking}</dd></div>
              <div className="sm:col-span-2"><dt className="text-xs font-semibold uppercase tracking-wide text-muted">{t('jobBoard.assisted.review.postal.instructions')}</dt><dd className="mt-1 whitespace-pre-wrap text-body">{data.postalSubmission.instructions}</dd></div>
            </dl>
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-heading">{t('jobBoard.assisted.review.postal.materials')}</h3>
              <ul className="space-y-2 rounded-lg border border-edge bg-surface p-3 text-sm">
                {data.coverLetter?.text && !data.documents?.some((document) => document.id === 'handwritten_letter' && document.exemption) && <li><span className="inline-flex min-h-[40px] items-center gap-2 font-medium text-body"><FileText className="h-4 w-4" aria-hidden="true" />{t('jobBoard.assisted.review.postal.coverLetter')}</span><p className="text-xs text-subtle">{t('jobBoard.assisted.review.postal.handwriteLetter')}</p></li>}
                {!data.documents?.some((document) => document.id === 'curriculum_vitae' && document.exemption) && data.tailoredCv?.url && data.tailoredCv.choice !== 'original' && <li><a href={data.tailoredCv.url} target="_blank" rel="noreferrer" className="inline-flex min-h-[40px] items-center gap-2 text-link hover:underline"><FileText className="h-4 w-4" aria-hidden="true" />{t('jobBoard.assisted.review.postal.tailoredCv')}</a></li>}
                {!data.documents?.some((document) => document.id === 'curriculum_vitae' && document.exemption) && data.originalCvUrl && (!data.tailoredCv?.url || data.tailoredCv.choice === 'original') && <li><a href={data.originalCvUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-[40px] items-center gap-2 text-link hover:underline"><FileText className="h-4 w-4" aria-hidden="true" />{t('jobBoard.assisted.review.postal.selectedOriginalCv')}</a></li>}
                {(data.documents || []).filter((document) => !document.exemption).flatMap((document) => document.files.filter((file) => file.url).map((file) => ({ document, file }))).map(({ document, file }) => (
                  <li key={file.id}><a href={file.url || undefined} target="_blank" rel="noreferrer" className="inline-flex min-h-[40px] items-center gap-2 text-link hover:underline"><FileText className="h-4 w-4" aria-hidden="true" />{t('jobBoard.assisted.review.postal.documentFile', { document: document.label, name: file.name })}</a></li>
                ))}
                {(data.documents || []).filter((document) => document.delivery === 'offline'
                  && !document.files.length && !(postalLocalFiles[document.id] || []).length).map((document) => (
                  <li key={`offline-${document.id}`} className="flex flex-wrap items-start justify-between gap-2">
                    <span className="font-medium text-body">{document.label}</span>
                    <span className="text-xs text-subtle">{document.exemption
                      ? t('jobBoard.assisted.review.postal.exemptDocument', { reason: t(`jobBoard.assisted.review.documents.exemptions.${document.exemption}`) })
                      : document.preparedAt ? t('jobBoard.assisted.review.postal.offlinePrepared') : t('jobBoard.assisted.review.postal.offlineNotPrepared')}</span>
                  </li>
                ))}
                {(data.documents || []).filter((document) => document.delivery === 'service').map((document) => (
                  <li key={`service-${document.id}`} className="flex flex-wrap items-start justify-between gap-2">
                    <span className="font-medium text-body">{document.label}</span>
                    <span className="text-xs text-subtle">{document.exemption
                      ? t('jobBoard.assisted.review.postal.exemptDocument', { reason: t(`jobBoard.assisted.review.documents.exemptions.${document.exemption}`) })
                      : t('jobBoard.assisted.review.documents.servicePreparedNote')}</span>
                  </li>
                ))}
              </ul>
              {data.postalSubmission.officialFormUrl && <a href={data.postalSubmission.officialFormUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-[40px] items-center gap-2 text-link hover:underline"><ExternalLink className="h-4 w-4" aria-hidden="true" />{t('jobBoard.assisted.review.postal.officialForm')}</a>}
              {data.coverLetter?.text && <details className="rounded-lg border border-edge bg-surface p-3"><summary className="cursor-pointer text-sm font-semibold text-heading">{t('jobBoard.assisted.review.postal.letterText')}</summary><p className="mt-2 whitespace-pre-wrap text-sm text-body">{data.coverLetter.text}</p></details>}
            </div>
            <button
              type="button"
              onClick={() => { void run('confirm_submitted'); }}
              disabled={Boolean(busy) || !data.can.confirmSubmitted || !postalPacketReady}
              className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-hover disabled:opacity-60"
            >
              {busy === 'confirm_submitted' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
              {t('jobBoard.assisted.review.postal.confirmMailed')}
            </button>
          </section>
        )}

        {data && data.state === 'candidate_handoff' && !data.postalSubmission && (
          <div className="space-y-4 rounded-xl border border-accent-border bg-accent-subtle/40 p-4">
            <h2 className="text-base font-bold text-heading">{t('jobBoard.assisted.review.handoffTitle')}</h2>
            <p className="text-sm leading-relaxed text-body">{t('jobBoard.assisted.review.handoffBody')}</p>
            {data.job.applyUrl && (
              <a href={normalizeExternalJobDetailUrl(data.job.applyUrl)} target="_blank" rel="noreferrer" className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-hover">
                <ExternalLink className="h-4 w-4" aria-hidden="true" /> {t('jobBoard.assisted.review.openPortal')}
              </a>
            )}
            {data.formAnswers.some((field) => field.value) && (
              <AssistedApplicationGroupHeading id="assisted-review-group-portal" title={t('jobBoard.assisted.review.groups.portalTitle')} count={data.formAnswers.filter((field) => field.value).length} />
            )}
            <ol className="space-y-2">
              {data.formAnswers.filter((field) => field.value).map((field, index) => (
                <li key={field.key} className="rounded-lg border border-edge bg-surface p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted">{index + 1}. {t(`jobBoard.assisted.review.field.${field.key}`, field.label)}</p>
                      <p className="mt-1 break-words text-sm text-body">{field.value}</p>
                    </div>
                    <CopyButton value={field.value} label={t('jobBoard.assisted.review.copy')} />
                  </div>
                </li>
              ))}
            </ol>
            <button
              type="button"
              onClick={() => { void run('confirm_submitted'); }}
              disabled={Boolean(busy) || !data.can.confirmSubmitted}
              className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-hover disabled:opacity-60"
            >
              {busy === 'confirm_submitted' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
              {t('jobBoard.assisted.review.confirmSubmitted')}
            </button>
          </div>
        )}

        {data && data.state === 'candidate_review' && !data.stale && (
          <div className="space-y-3 border-t border-edge pt-4">
            <p className="text-xs leading-relaxed text-muted">
              {t('jobBoard.assisted.review.approveLegal')} <AssistedApplicationLegalLinks />
            </p>
            <button
              type="button"
              onClick={() => { void run('approve'); }}
              disabled={Boolean(busy) || !data.can.approve || (Boolean(data.postalSubmission) && !postalPacketReady) || editing || unsavedForApproval}
              className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === 'approve' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
              {t(data.postalSubmission ? 'jobBoard.assisted.review.approvePostal' : 'jobBoard.assisted.review.approve')}
            </button>
            {editing && <p className="text-xs text-subtle">{t('jobBoard.assisted.review.finishEditing')}</p>}
            {unsavedForApproval && <p className="text-xs text-warning" role="status">{t('jobBoard.assisted.review.unsavedBeforeApproval')}</p>}
            {!showFeedback ? (
              <button type="button" onClick={() => setShowFeedback(true)} disabled={!data.can.reject} className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-edge px-4 text-sm font-semibold text-subtle hover:border-accent hover:text-link">
                <MessageSquare className="h-4 w-4" aria-hidden="true" /> {t('jobBoard.assisted.review.requestChanges')}
              </button>
            ) : (
              <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void run('reject', { feedback }); }}>
                <label className="block text-sm font-medium text-body">
                  {t('jobBoard.assisted.review.feedbackLabel')}
                  <textarea value={feedback} onChange={(event) => setFeedback(event.target.value)} rows={4} className="mt-1 block w-full min-w-0 max-w-full rounded-lg border border-edge bg-surface px-3 py-2 text-sm text-heading" />
                </label>
                <TextLimitHint length={feedback.trim().length} max={feedbackMax} />
                <p className="text-xs text-subtle">{t('jobBoard.assisted.review.feedbackHelp')}</p>
                <p className="text-xs text-subtle">{t('jobBoard.assisted.review.roundsLeft', { count: String(data.roundsLeft) })}</p>
                <button type="submit" disabled={Boolean(busy) || feedback.trim().length < 5 || feedback.trim().length > feedbackMax} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-accent px-4 text-sm font-semibold text-accent disabled:opacity-60">
                  {busy === 'reject' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  {t('jobBoard.assisted.review.sendFeedback')}
                </button>
              </form>
            )}
          </div>
        )}

        {data?.can.withdraw && !data.stale && <div className="space-y-3 border-t border-edge pt-4">
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => {
              setError(null);
              setConfirmWithdrawal(true);
            }}
            className="inline-flex min-h-[44px] items-center rounded-lg px-2 text-sm font-semibold text-danger hover:bg-danger-subtle disabled:opacity-60"
          >
            {t('jobBoard.assisted.review.withdraw')}
          </button>
          {confirmWithdrawal && (
            <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/55 px-4 py-6 backdrop-blur-sm">
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="assisted-withdrawal-title"
                aria-describedby="assisted-withdrawal-description"
                className="relative max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-edge bg-surface p-5 text-body shadow-2xl sm:p-6"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-danger" aria-hidden="true" />
                    <div>
                      <h2 id="assisted-withdrawal-title" className="text-lg font-bold text-heading">
                        {t('jobBoard.assisted.review.withdrawModalTitle')}
                      </h2>
                      <p id="assisted-withdrawal-description" className="mt-2 text-sm leading-relaxed text-body">
                        {t('jobBoard.assisted.review.withdrawConfirm')}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => setConfirmWithdrawal(false)}
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-surface-alt hover:text-heading disabled:opacity-60"
                    aria-label={t('jobBoard.assisted.review.withdrawCancel')}
                  >
                    <X className="h-5 w-5" aria-hidden="true" />
                  </button>
                </div>
                <form
                  className="mt-5 space-y-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const reason = withdrawalReason.trim();
                    if (reason.length < 3 || reason.length > MAX_WITHDRAWAL_REASON) return;
                    void run('withdraw', { withdrawalReason: reason });
                  }}
                >
                  <label htmlFor="assisted-withdrawal-reason" className="block text-sm font-semibold text-heading">
                    {t('jobBoard.assisted.review.withdrawReasonLabel')}
                    <textarea
                      id="assisted-withdrawal-reason"
                      value={withdrawalReason}
                      onChange={(event) => setWithdrawalReason(event.target.value)}
                      placeholder={t('jobBoard.assisted.review.withdrawReasonPlaceholder')}
                      rows={4}
                      minLength={3}
                      required
                      autoFocus
                      className="mt-2 block w-full min-w-0 rounded-lg border border-edge bg-surface px-3 py-2.5 text-sm font-normal text-heading outline-none focus:border-accent focus:ring-2 focus:ring-accent/30"
                    />
                  </label>
                  <TextLimitHint length={withdrawalReason.trim().length} max={MAX_WITHDRAWAL_REASON} />
                  <p className="text-xs leading-relaxed text-subtle">{t('jobBoard.assisted.review.withdrawReasonHelp')}</p>
                  {errorText && <p className="text-sm text-danger" role="alert">{errorText}</p>}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="submit"
                      disabled={Boolean(busy) || withdrawalReason.trim().length < 3 || withdrawalReason.trim().length > MAX_WITHDRAWAL_REASON}
                      className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-danger-border bg-danger-subtle px-4 text-sm font-semibold text-danger disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {busy === 'withdraw' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      {t('jobBoard.assisted.review.withdrawSubmit')}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => setConfirmWithdrawal(false)}
                      className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-edge px-4 text-sm font-semibold text-body disabled:opacity-60"
                    >
                      {t('jobBoard.assisted.review.withdrawCancel')}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </div>}

        {errorText && !photoError && (
          <div role="alert" className="rounded-xl border border-danger-border bg-danger-subtle p-3 text-sm text-danger">{errorText}</div>
        )}
      </section>
    </main>
  );
}
