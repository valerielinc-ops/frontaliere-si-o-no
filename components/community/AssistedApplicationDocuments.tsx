import { useState } from 'react';
import { AlertTriangle, CheckCircle2, ExternalLink, FileText, Loader2, RotateCcw, Trash2, Upload } from 'lucide-react';
import { useTranslation } from '@/services/i18n';
import { checkDocumentFile, DOCUMENT_CHECK_VERSION, type DocumentCheck } from '@/services/assistedApplicationDocumentCheck';
import type { ReviewDocument } from '@/services/assistedApplicationReviewService';
import { RETRYABLE_PROBLEMS, preparePhoto, prepareUpload, uploadProblemText, type UploadProblem } from '@/services/uploadedFile';

// The portals' photo fields: MAX_PORTAL_PHOTO_BYTES in functions/src/assistedApplicationExtraDocuments.js.
const MAX_PORTAL_PHOTO_BYTES = 2 * 1024 * 1024;
// The formats that become pages of the paper packet (joinsPostalPacket in functions/src/assistedApplicationPostalPacket.js).
const PACKET_TYPES = new Set(['pdf', 'jpg', 'png', 'webp', 'gif', 'tiff', 'avif']);

let nextPendingId = 0;

/** A chosen file that is not saved yet: it stays here, with its reason, until it is sent or the person drops it. */
interface PendingFile {
  id: string;
  file: File;
  problem: UploadProblem;
}

/**
 * The documents the posting requires besides the CV and the letter (Rolex,
 * 2026-10-02: school reports, the EVA and GRI test results), on the
 * candidate's review page. Electronic documents are checked in the browser
 * first; paper-application scans are not text-checked, and local-only files
 * stay in the page for on-device packet assembly. A required document cannot
 * be skipped (owner decision 2026-10-08).
 *
 * Every format is taken, and no chosen file goes missing (owner rule of
 * 2027-01-01): each one ends up saved, or named here with the reason and what
 * to do, and one that fails never stops the others.
 */
export function AssistedApplicationDocuments({ documents, limits, disabled, onUpload, onRemove, onSetPrepared, onSetExemption, postalSubmission = false, localFiles = {}, onLocalFilesChange, localDocumentsOnly = false }: {
  documents: ReviewDocument[];
  limits: { maxBytes: number; maxFiles: number };
  disabled: boolean;
  onUpload: (document: ReviewDocument, file: File, check: DocumentCheck) => Promise<boolean>;
  onRemove: (document: ReviewDocument, fileId: string) => Promise<boolean>;
  onSetPrepared: (document: ReviewDocument, prepared: boolean) => Promise<boolean>;
  onSetExemption: (document: ReviewDocument, exemption: string) => Promise<boolean>;
  postalSubmission?: boolean;
  localFiles?: Record<string, File[]>;
  onLocalFilesChange?: (document: ReviewDocument, files: File[]) => void;
  localDocumentsOnly?: boolean;
}) {
  const { t } = useTranslation();
  // The document whose file is being selected or uploaded, and the chosen files that are not saved yet.
  const [working, setWorking] = useState<string | null>(null);
  const [pending, setPending] = useState<Record<string, PendingFile[]>>({});
  const [exemptionChoice, setExemptionChoice] = useState<Record<string, string>>({});
  const maxMb = Math.round(limits.maxBytes / (1024 * 1024));

  const pick = async (document: ReviewDocument, files: File[], localOnly: boolean) => {
    if (!files.length) return;
    const existingLocalFiles = localFiles[document.id] || [];
    let room = Math.max(0, limits.maxFiles - (localOnly ? existingLocalFiles.length : document.files.length));
    // A new choice clears the notes that only asked for another file; the files that can be tried again stay.
    setPending((current) => ({
      ...current,
      [document.id]: (current[document.id] || []).filter((item) => RETRYABLE_PROBLEMS.includes(item.problem) && !files.includes(item.file)),
    }));
    const keep = (file: File, problem: UploadProblem) => setPending((current) => ({
      ...current,
      [document.id]: [...(current[document.id] || []), { id: `pending-${nextPendingId += 1}`, file, problem }],
    }));
    setWorking(document.id);
    try {
      const acceptedLocal: File[] = [];
      for (const file of files) {
        if (!room) {
          keep(file, 'noRoom');
          continue;
        }
        const prepared = document.kind === 'photo' && !localOnly
          ? await preparePhoto(file, Math.min(MAX_PORTAL_PHOTO_BYTES, limits.maxBytes))
          : await prepareUpload(file, limits.maxBytes);
        if (prepared.problem) {
          keep(file, prepared.problem);
          continue;
        }
        if (localOnly) {
          acceptedLocal.push(prepared.file);
          room -= 1;
          continue;
        }
        const unread: DocumentCheck = { verdict: 'unreadable', matched: '', version: DOCUMENT_CHECK_VERSION };
        const check = postalSubmission ? unread : await checkDocumentFile(prepared.file, document).catch(() => unread);
        if (await onUpload(document, prepared.file, check).catch(() => false)) room -= 1;
        else keep(file, 'failed');
      }
      if (localOnly && acceptedLocal.length) onLocalFilesChange?.(document, [...existingLocalFiles, ...acceptedLocal]);
    } finally {
      setWorking(null);
    }
  };
  const drop = (document: ReviewDocument, id: string) => setPending((current) => ({
    ...current, [document.id]: (current[document.id] || []).filter((item) => item.id !== id),
  }));

  const checkMessage = (document: ReviewDocument, verdict: string) => ({
    match: t('jobBoard.assisted.review.documents.check.match'),
    mismatch: t('jobBoard.assisted.review.documents.check.mismatch', { label: document.label }),
    looks_like_cv: t('jobBoard.assisted.review.documents.check.looksLikeCv', { label: document.label }),
    unreadable: t('jobBoard.assisted.review.documents.check.unreadable', { label: document.label }),
    unknown: t('jobBoard.assisted.review.documents.check.unknown', { label: document.label }),
  } as Record<string, string>)[verdict] || '';
  const adviceFor = (document: ReviewDocument, file: ReviewDocument['files'][number], legacy: boolean) => {
    if (postalSubmission) return t(`jobBoard.assisted.review.documents.${PACKET_TYPES.has(file.detectedType || '') ? 'postalUploadSaved' : 'postalSeparate'}`);
    if (file.portalReady === false) return t('jobBoard.assisted.review.documents.photoNotReady');
    return legacy ? t('jobBoard.assisted.review.documents.check.legacy') : checkMessage(document, file.clientCheck.verdict);
  };

  return (
    <section className="space-y-4 rounded-xl border border-edge bg-surface-alt p-4" aria-labelledby="assisted-documents-title">
      <div>
        <h2 id="assisted-documents-title" className="text-base font-bold text-heading">{t('jobBoard.assisted.review.documents.title')}</h2>
        <p className="mt-1 text-sm text-body">{t('jobBoard.assisted.review.documents.intro')}</p>
        {documents.some((document) => (document.delivery || 'upload') === 'upload' || (postalSubmission && document.delivery === 'offline' && !document.localOnly)) && (
          <p className="mt-1 text-xs text-subtle">{t(postalSubmission ? 'jobBoard.assisted.review.documents.postalFormats' : 'jobBoard.assisted.review.documents.formats', { mb: maxMb, max: limits.maxFiles })}</p>
        )}
      </div>
      {documents.filter((document) => !localDocumentsOnly || (postalSubmission && document.localOnly)).map((document) => {
        const inputId = `assisted-document-${document.id}`;
        const localOnly = postalSubmission && Boolean(document.localOnly);
        const selectedLocalFiles = localFiles[document.id] || [];
        const existingCount = localOnly ? selectedLocalFiles.length : document.files.length;
        const full = existingCount >= limits.maxFiles;
        const selectedExemption = exemptionChoice[document.id] || '';
        const delivery = document.delivery || 'upload';
        const exemptions = document.exemptions || [];
        const hasExemption = Boolean(document.exemption && exemptions.includes(document.exemption));
        const canUpload = !localOnly && (delivery === 'upload' || (postalSubmission && delivery === 'offline'));
        const isReady = delivery === 'service' || (localOnly ? selectedLocalFiles.length > 0 : document.files.length > 0)
          || (!postalSubmission && delivery === 'offline' && Boolean(document.preparedAt));
        return (
          <div key={document.id} className="space-y-2 rounded-lg border border-edge bg-surface p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-heading">
                {document.label}
                {document.required ? <span className="text-warning"> *</span> : null}
              </h3>
              <span className="text-xs text-subtle">
                {document.required ? t('jobBoard.assisted.review.documents.required') : t('jobBoard.assisted.review.documents.optional')}
              </span>
            </div>
            {document.quote && <p className="text-xs italic text-subtle">{t('jobBoard.assisted.review.documents.askedBy', { quote: document.quote })}</p>}
            {document.instructions && <p className="rounded-md border border-info-border bg-info-subtle/40 px-3 py-2 text-sm text-body">{document.instructions}</p>}

            {delivery === 'offline' && !postalSubmission && (
              <p className="text-xs text-subtle">{t('jobBoard.assisted.review.documents.offlineNote')}</p>
            )}
            {localOnly && <p className="rounded-md border border-info-border bg-info-subtle/40 px-3 py-2 text-xs text-body">{t('jobBoard.assisted.review.documents.localOnlyNote')}</p>}
            {postalSubmission && delivery === 'offline' && !localOnly && <p className="rounded-md border border-info-border bg-info-subtle/40 px-3 py-2 text-xs text-body">{t('jobBoard.assisted.review.documents.postalScanNote')}</p>}
            {delivery === 'service' && !hasExemption && (
              <p className="inline-flex items-center gap-2 text-xs text-success" role="status"><CheckCircle2 className="h-4 w-4" aria-hidden="true" />{t('jobBoard.assisted.review.documents.servicePreparedNote')}</p>
            )}

            {hasExemption ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-success-border bg-success-subtle/40 p-2 text-sm text-body" role="status">
                <span className="inline-flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />{t('jobBoard.assisted.review.documents.exemptionSaved', { reason: t(`jobBoard.assisted.review.documents.exemptions.${document.exemption}`) })}</span>
                <button type="button" disabled={disabled} onClick={() => { void onSetExemption(document, ''); }} className="inline-flex min-h-[44px] items-center rounded px-2 text-xs font-semibold text-subtle hover:text-heading disabled:opacity-60">{t('jobBoard.assisted.review.documents.exemptionRemove')}</button>
              </div>
            ) : exemptions.length > 0 ? (
              <div className="flex flex-col gap-2 rounded-md border border-edge p-3 sm:flex-row sm:items-end">
                <label className="block min-w-0 flex-1 text-xs font-medium text-body">
                  {t('jobBoard.assisted.review.documents.exemptionLabel')}
                  <select value={selectedExemption} onChange={(event) => setExemptionChoice((current) => ({ ...current, [document.id]: event.target.value }))} disabled={disabled} className="mt-1 block min-h-[44px] w-full rounded-lg border border-edge bg-surface px-2.5 py-2 text-sm text-heading">
                    <option value="">{t('jobBoard.assisted.review.documents.exemptionChoose')}</option>
                    {exemptions.map((reason) => <option key={reason} value={reason}>{t(`jobBoard.assisted.review.documents.exemptions.${reason}`)}</option>)}
                  </select>
                </label>
                <button type="button" disabled={disabled || !selectedExemption} onClick={() => { void onSetExemption(document, selectedExemption); }} className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-edge px-3 text-xs font-semibold text-subtle hover:border-accent hover:text-link disabled:opacity-60">{t('jobBoard.assisted.review.documents.exemptionConfirm')}</button>
              </div>
            ) : null}

            {(delivery === 'upload' || (postalSubmission && delivery === 'offline')) && document.files.length > 0 && (
              <ul className="space-y-2">
                {document.files.map((file) => {
                  const ok = file.clientCheck.verdict === 'match';
                  const legacy = !ok && (file.clientCheck.version || 1) < DOCUMENT_CHECK_VERSION;
                  // Only what may cost the candidate the application is an advice to act on; an unread file is not.
                  const advised = postalSubmission
                    ? !PACKET_TYPES.has(file.detectedType || '')
                    : file.portalReady === false || (!legacy && ['mismatch', 'looks_like_cv'].includes(file.clientCheck.verdict));
                  return (
                    <li key={file.id} className="rounded-md border border-edge p-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex min-w-0 items-center gap-2 text-sm text-body">
                          <FileText className="h-4 w-4 shrink-0 text-subtle" aria-hidden="true" />
                          <span className="truncate">{file.name}</span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                        {file.url && <a href={file.url} target="_blank" rel="noreferrer" className="inline-flex min-h-[44px] items-center gap-1 rounded px-2 text-xs font-semibold text-link hover:bg-accent-subtle" aria-label={t('jobBoard.assisted.review.documents.download', { name: file.name })}><ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />{t('jobBoard.assisted.review.documents.downloadShort')}</a>}
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => { void onRemove(document, file.id); }}
                          className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2 text-xs font-semibold text-subtle hover:text-heading disabled:opacity-60"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                          {t('jobBoard.assisted.review.documents.remove')}
                        </button>
                        </span>
                      </div>
                      <div className={`mt-1 space-y-0.5 text-xs ${advised ? 'text-warning' : 'text-subtle'}`} role="status">
                        <p className="flex items-start gap-1.5 font-semibold text-success">
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>{t(postalSubmission || file.portalReady === false ? 'jobBoard.assisted.review.documents.savedOnly' : 'jobBoard.assisted.review.documents.saved')}</span>
                        </p>
                        <p className="flex items-start gap-1.5">
                          {advised
                            ? <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            : <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                          <span>{adviceFor(document, file, legacy)}</span>
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {canUpload && !hasExemption && !full && (
              <div>
                <label
                  htmlFor={inputId}
                  className={`inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-accent px-4 text-sm font-semibold text-accent hover:bg-accent-subtle ${disabled || working ? 'pointer-events-none opacity-60' : ''}`}
                >
                  {working === document.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Upload className="h-4 w-4" aria-hidden="true" />}
                  {working === document.id ? t(postalSubmission ? 'jobBoard.assisted.review.documents.uploading' : 'jobBoard.assisted.review.documents.checking') : t('jobBoard.assisted.review.documents.upload')}
                </label>
                <input
                  id={inputId}
                  type="file"
                  multiple
                  className="sr-only"
                  disabled={disabled || Boolean(working)}
                  onChange={(event) => { const files = [...(event.target.files || [])]; event.target.value = ''; void pick(document, files, false); }}
                />
              </div>
            )}
            {localOnly && !hasExemption && (
              <div className="space-y-2">
                {selectedLocalFiles.length > 0 && <ul className="space-y-2">{selectedLocalFiles.map((file, index) => (
                  <li key={`${file.name}-${file.size}-${index}`} className="flex items-center justify-between gap-2 rounded-md border border-edge p-2 text-sm text-body">
                    <span className="min-w-0 truncate">{file.name}</span>
                    <button type="button" disabled={disabled} onClick={() => onLocalFilesChange?.(document, selectedLocalFiles.filter((_, selectedIndex) => selectedIndex !== index))} className="inline-flex min-h-[44px] items-center gap-1 rounded px-2 text-xs font-semibold text-subtle hover:text-heading disabled:opacity-60">
                      <Trash2 className="h-4 w-4" aria-hidden="true" />{t('jobBoard.assisted.review.documents.remove')}
                    </button>
                  </li>
                ))}</ul>}
                {!full && <div>
                  <label htmlFor={inputId} className={`inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-accent px-4 text-sm font-semibold text-accent hover:bg-accent-subtle ${disabled || working ? 'pointer-events-none opacity-60' : ''}`}>
                    {working === document.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Upload className="h-4 w-4" aria-hidden="true" />}
                    {t('jobBoard.assisted.review.documents.selectLocal')}
                  </label>
                  <input id={inputId} type="file" multiple className="sr-only" disabled={disabled || Boolean(working)} onChange={(event) => { const files = [...(event.target.files || [])]; event.target.value = ''; void pick(document, files, true); }} />
                </div>}
              </div>
            )}
            {delivery === 'offline' && !hasExemption && (
              !postalSubmission && <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-edge p-2">
                <span className={`inline-flex items-center gap-2 text-sm ${document.preparedAt ? 'text-success' : 'text-subtle'}`} role="status">
                  {document.preparedAt ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : <FileText className="h-4 w-4" aria-hidden="true" />}
                  {document.preparedAt ? t('jobBoard.assisted.review.documents.prepared') : t('jobBoard.assisted.review.documents.notPrepared')}
                </span>
                <button type="button" disabled={disabled} onClick={() => { void onSetPrepared(document, !document.preparedAt); }} className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-edge px-3 text-xs font-semibold text-subtle hover:border-accent hover:text-link disabled:opacity-60">
                  {document.preparedAt ? t('jobBoard.assisted.review.documents.undoPrepared') : t('jobBoard.assisted.review.documents.markPrepared')}
                </button>
              </div>
            )}
            {(pending[document.id] || []).length > 0 && (
              <ul className="space-y-2" role="alert">
                {(pending[document.id] || []).map((item) => (
                  <li key={item.id} className="space-y-1 rounded-md border border-danger-border bg-danger-subtle/40 p-2 text-sm text-body">
                    <p className="break-words">{uploadProblemText(t, item.problem, item.file.name, limits)}</p>
                    <div className="flex flex-wrap gap-2">
                      {RETRYABLE_PROBLEMS.includes(item.problem) && (
                        <button type="button" disabled={disabled || Boolean(working) || (item.problem === 'noRoom' && full)} onClick={() => { void pick(document, [item.file], localOnly); }} aria-label={t('upload.retryFile', { name: item.file.name })} className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-accent px-3 text-sm font-semibold text-accent hover:bg-accent-subtle disabled:opacity-60">
                          <RotateCcw className="h-4 w-4" aria-hidden="true" />{t('upload.retry')}
                        </button>
                      )}
                      <button type="button" onClick={() => drop(document, item.id)} className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-3 text-sm font-semibold text-subtle hover:text-heading">
                        <Trash2 className="h-4 w-4" aria-hidden="true" />{t('jobBoard.assisted.review.documents.remove')}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {document.required && !hasExemption && !isReady && (
              <p className="text-xs text-subtle">{t('jobBoard.assisted.review.documents.requiredNote', { label: document.label })}</p>
            )}
          </div>
        );
      })}
    </section>
  );
}
