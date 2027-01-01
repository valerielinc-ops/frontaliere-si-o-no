import { useState } from 'react';
import { AlertTriangle, ExternalLink, FileText, Mail, Trash2 } from 'lucide-react';
import { useTranslation } from '@/services/i18n';
import { MAX_UPLOAD_BYTES } from '@/services/uploadedFile';
import type { MissedFile, ReceivedFile, ReviewReceivedFiles } from '@/services/assistedApplicationReceivedFiles';

/**
 * The files the candidate sent by e-mail and that nobody gave a purpose yet (owner rule of 2027-01-01: a document
 * is never lost, and none leaves unless the candidate has seen it here). For each one: which requested document it
 * is, or that it is not needed. Below, the files that did not arrive and why.
 */
export function AssistedApplicationReceivedFiles({ received, disabled, onUse, onRemove }: {
  received: ReviewReceivedFiles;
  disabled: boolean;
  onUse: (fileId: string, documentId: string) => Promise<boolean>;
  onRemove: (fileId: string) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [choice, setChoice] = useState<Record<string, string>>({});
  const nameOf = (file: ReceivedFile | MissedFile) => file.name || t('jobBoard.assisted.review.received.unnamed');
  const missing = received.documents.filter((document) => document.missing);
  // One document missing: proposed, still for the candidate to confirm.
  const proposed = missing.length === 1 ? missing[0].id : '';
  const canChoose = received.canUse && received.documents.length > 0;

  return (
    <section aria-labelledby="assisted-received-files-title" className="space-y-4 rounded-xl border border-edge bg-surface-alt p-4">
      {received.files.length > 0 && (
        <div>
          <h2 id="assisted-received-files-title" className="flex items-center gap-2 text-base font-bold text-heading">
            <Mail className="h-4 w-4 shrink-0" aria-hidden="true" /> {t('jobBoard.assisted.review.received.title')}
          </h2>
          <p className="mt-1 text-sm text-body">{t('jobBoard.assisted.review.received.intro')}</p>
          {!canChoose && (
            <p className="mt-1 text-sm text-subtle">
              {t(received.canUse ? 'jobBoard.assisted.review.received.noDocuments' : 'jobBoard.assisted.review.received.later')}
            </p>
          )}
          <ul className="mt-3 space-y-2">
            {received.files.map((file) => {
              const name = nameOf(file);
              const selected = choice[file.id] ?? (file.looksLikeCv ? '' : proposed);
              return (
                <li key={file.id} className="space-y-2 rounded-lg border border-edge bg-surface p-3">
                  {file.url ? (
                    <a
                      href={file.url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={t('jobBoard.assisted.review.received.open', { name })}
                      className="inline-flex min-h-[40px] max-w-full items-center gap-2 text-sm font-semibold text-link hover:underline"
                    >
                      <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 break-all">{name}</span>
                      <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    </a>
                  ) : (
                    <p className="flex items-center gap-2 text-sm font-semibold text-heading">
                      <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 break-all">{name}</span>
                    </p>
                  )}
                  {file.looksLikeCv && <p className="text-sm text-body">{t('jobBoard.assisted.review.received.looksLikeCv')}</p>}
                  {file.tooLarge && (
                    <p className="text-sm text-body">{t('jobBoard.assisted.review.received.tooLarge', { mb: MAX_UPLOAD_BYTES / (1024 * 1024) })}</p>
                  )}
                  {canChoose && !file.tooLarge && (
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                      <label className="block min-w-0 flex-1 text-xs font-medium text-body">
                        {t('jobBoard.assisted.review.received.useFor', { name })}
                        <select
                          value={selected}
                          disabled={disabled}
                          onChange={(event) => setChoice((current) => ({ ...current, [file.id]: event.target.value }))}
                          className="mt-1 block min-h-[44px] w-full rounded-lg border border-edge bg-surface px-2.5 py-2 text-sm text-heading"
                        >
                          <option value="">{t('jobBoard.assisted.review.received.choose')}</option>
                          {received.documents.map((document) => (
                            <option key={document.id} value={document.id}>
                              {document.missing ? document.label : t('jobBoard.assisted.review.received.documentGiven', { label: document.label })}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        type="button"
                        disabled={disabled || !selected}
                        onClick={() => { void onUse(file.id, selected); }}
                        aria-label={t('jobBoard.assisted.review.received.useNamed', { name })}
                        className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-accent px-4 text-sm font-semibold text-accent hover:bg-accent-subtle disabled:opacity-60"
                      >
                        {t('jobBoard.assisted.review.received.use')}
                      </button>
                    </div>
                  )}
                  {received.canUse && (
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => { void onRemove(file.id); }}
                      aria-label={t('jobBoard.assisted.review.received.removeNamed', { name })}
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2 text-xs font-semibold text-subtle hover:text-heading disabled:opacity-60"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" /> {t('jobBoard.assisted.review.received.remove')}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {received.missed.length > 0 && (
        <div className="rounded-lg border border-warning-border bg-warning-subtle/40 p-3 text-sm text-body" role="status">
          <h2 id={received.files.length ? undefined : 'assisted-received-files-title'} className="flex items-center gap-2 font-semibold text-heading">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" /> {t('jobBoard.assisted.review.received.missedTitle')}
          </h2>
          <ul className="mt-2 space-y-1">
            {received.missed.map((file) => (
              <li key={file.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words">{t(`jobBoard.assisted.review.received.missed.${file.reason}`, { name: nameOf(file) })}</span>
                {received.canUse && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => { void onRemove(file.id); }}
                    className="inline-flex min-h-[44px] items-center rounded-lg px-2 text-xs font-semibold text-subtle hover:text-heading disabled:opacity-60"
                  >
                    {t('jobBoard.assisted.review.received.dismiss')}
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-2">{t('jobBoard.assisted.review.received.missedAction')}</p>
        </div>
      )}
    </section>
  );
}
