import { useState } from 'react';
import TextLimitHint from '@/components/shared/TextLimitHint';
import { useTranslation } from '@/services/i18n';
import type { CvLineDraft } from '@/services/assistedApplicationReviewDrafts';
import type { ReviewCvChanges, ReviewCvLine, ReviewCvLineChoice } from '@/services/assistedApplicationReviewService';

type Use = ReviewCvLineChoice['use'];
type Choices = Record<string, ReviewCvLineChoice>;

const MAX_OWN_LINE = 300;

/**
 * What the tailored CV changed, line by line (study 2026-10-02, report-cv-lettera §6, phase 4):
 * each rewritten line beside the CV's own line it rewrites, and the candidate chooses which one
 * leaves, or writes it in their own words. The server checks the facts again and rebuilds the PDF.
 * What the candidate changed (`drafts`) is held by the page: a new payload does not touch it, and
 * their words stay when they look at another version of the line.
 */
export function AssistedApplicationCvChanges({ changes, drafts, errors = {}, disabled, onDraft, onSave }: {
  changes: ReviewCvChanges;
  drafts: Record<string, CvLineDraft>;
  /** What the server refused, per line id. */
  errors?: Record<string, string>;
  disabled: boolean;
  onDraft: (id: string, draft: CvLineDraft) => void;
  onSave: (choices: Choices) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [saved, setSaved] = useState(false);
  const lines = [...(changes.summary ? [changes.summary] : []), ...changes.roles.flatMap((role) => role.lines)];
  if (!lines.length) return null;

  const draftOf = (line: ReviewCvLine): CvLineDraft => drafts[line.id] || { use: line.use, text: line.text, adapted: line.adapted };
  const choices: Choices = Object.fromEntries(lines.map((line) => {
    const { use, text } = draftOf(line);
    return [line.id, { use, ...(use === 'own' ? { text } : {}) }];
  }));
  const set = (line: ReviewCvLine, patch: { use: Use; text?: string }) => {
    setSaved(false);
    onDraft(line.id, { ...draftOf(line), ...patch });
  };
  const invalid = Object.values(choices).some((choice) => choice.use === 'own' && (!String(choice.text || '').trim() || String(choice.text).trim().length > MAX_OWN_LINE));
  const unsaved = Object.keys(drafts).length > 0;
  const errorText = (code: string) => t(code === 'too_long' ? 'jobBoard.assisted.review.textTooLong'
    : code === 'empty' ? 'jobBoard.assisted.review.fieldRequired' : 'jobBoard.assisted.review.error.invalid_cv_choices');

  const lineEditor = (line: ReviewCvChanges['roles'][number]['lines'][number], label?: string) => {
    const choice = draftOf(line);
    return (
      <li key={line.id} className="space-y-1 rounded-lg border border-edge p-3">
        {label && <p className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</p>}
        {line.original
          ? <p className="text-xs text-subtle"><span className="font-semibold">{t('jobBoard.assisted.review.cvLineOriginal')}:</span> {line.original}</p>
          : <p className="text-xs text-subtle">{t('jobBoard.assisted.review.cvLineNoOriginal')}</p>}
        <p className="text-body"><span className="font-semibold">{t('jobBoard.assisted.review.cvLineAdapted')}:</span> {line.adapted}</p>
        <fieldset className="flex flex-wrap gap-x-4 gap-y-1 text-xs" disabled={disabled}>
          <legend className="sr-only">{t('jobBoard.assisted.review.cvLineChoice')}</legend>
          {(['adapted', 'original', 'own'] as const).map((use) => (
            <label key={use} className="flex items-center gap-1">
              <input
                type="radio"
                name={`cv-line-${line.id}`}
                checked={choice.use === use}
                disabled={use === 'original' && !line.original}
                onChange={() => set(line, { use })}
              />
              {t(`jobBoard.assisted.review.cvLineUse.${use}`)}
            </label>
          ))}
        </fieldset>
        {choice.use === 'own' && (
          <>
            <textarea
              aria-label={t('jobBoard.assisted.review.cvLineUse.own')}
              className="w-full rounded-lg border border-edge bg-surface p-2 text-sm text-body"
              rows={2}
              value={choice.text}
              disabled={disabled}
              aria-invalid={errors[line.id] || choice.text.trim().length > MAX_OWN_LINE ? true : undefined}
              onChange={(event) => set(line, { use: 'own', text: event.target.value })}
            />
            <TextLimitHint length={choice.text.trim().length} max={MAX_OWN_LINE} />
          </>
        )}
        {errors[line.id] && <p className="text-xs text-danger" role="alert">{errorText(errors[line.id])}</p>}
      </li>
    );
  };

  return (
    <details className="rounded-xl border border-edge p-3 text-sm">
      <summary className="cursor-pointer font-semibold text-heading">{t('jobBoard.assisted.review.cvChangesTitle')}</summary>
      <p className="mt-2 text-xs text-subtle">{t('jobBoard.assisted.review.cvChangesIntro')}</p>
      <ul className="mt-2 space-y-2">
        {changes.summary && lineEditor(changes.summary, t('jobBoard.assisted.review.cvSummary'))}
        {changes.roles.map((role) => (
          <li key={`${role.title}-${role.employer}`} className="space-y-2">
            <p className="font-medium text-heading">{[role.title, role.employer].filter(Boolean).join(' — ')}</p>
            <ul className="space-y-2">{role.lines.map((line) => lineEditor(line))}</ul>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={disabled || invalid}
          onClick={() => { void onSave(choices).then(setSaved); }}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-accent px-4 text-sm font-semibold text-accent hover:bg-accent-subtle disabled:opacity-60"
        >
          {t('jobBoard.assisted.review.cvChangesSave')}
        </button>
        {invalid && <span className="text-xs text-danger" role="status">{t('jobBoard.assisted.review.error.invalid_cv_choices')}</span>}
        {!invalid && unsaved && <span className="text-xs text-warning" role="status">{t('jobBoard.assisted.review.cvChangesUnsaved')}</span>}
        {saved && !unsaved && <span className="text-xs text-success" role="status">{t('jobBoard.assisted.review.cvChangesSaved')}</span>}
      </div>
    </details>
  );
}
