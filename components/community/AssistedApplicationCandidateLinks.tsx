import { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { useTranslation } from '@/services/i18n';
import {
  CANDIDATE_LINK_TYPES,
  MAX_CANDIDATE_LINKS,
  normalizeCandidateLinkUrl,
  sanitizeCandidateLinks,
} from '@/functions/src/lib/candidateLinks.js';

/**
 * Optional links asked with the CV: LinkedIn, GitHub, a site, publications. Closed by default, up to five rows,
 * the https:// added when missing and the type read from the address (the candidate can change it). A wrong link
 * is flagged on its row and never blocks the upload: the server drops it (lib/candidateLinks.js).
 */
export type CandidateLinkType = 'linkedin' | 'github' | 'publication' | 'site';
export interface CandidateLinkRow {
  url: string;
  /** Set only when the candidate chose it: until then the type follows the address. */
  type?: CandidateLinkType;
}
export interface CandidateLink { url: string; type: CandidateLinkType }

/** What goes to the order: the valid rows only, at most five. */
export function cleanCandidateLinks(rows: CandidateLinkRow[]): CandidateLink[] {
  return sanitizeCandidateLinks(rows.map((row) => ({ url: row.url, type: row.type }))) as CandidateLink[];
}

/** Rows of an earlier order's saved links. */
export function candidateLinkRows(links: unknown): CandidateLinkRow[] {
  return (sanitizeCandidateLinks(links) as CandidateLink[]).map((link) => ({ url: link.url, type: link.type }));
}

type LinkError = 'invalid' | 'not_https' | 'not_public' | 'too_long' | 'duplicate';

function rowIssue(rows: CandidateLinkRow[], index: number): LinkError | null {
  const result = normalizeCandidateLinkUrl(rows[index].url);
  if ('error' in result) return result.error === 'empty' ? null : result.error as LinkError;
  const seenBefore = rows.slice(0, index).some((row) => {
    const other = normalizeCandidateLinkUrl(row.url);
    return 'url' in other && other.url.toLowerCase() === result.url.toLowerCase();
  });
  return seenBefore ? 'duplicate' : null;
}

export function AssistedApplicationCandidateLinks({ value, onChange, prefilled = false, disabled = false }: {
  value: CandidateLinkRow[];
  onChange: (value: CandidateLinkRow[]) => void;
  prefilled?: boolean;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // Links saved from an earlier order are shown, not hidden behind a closed section.
  useEffect(() => { if (prefilled) setOpen(true); }, [prefilled]);
  const fieldClass = 'mt-1 w-full rounded-lg border border-edge bg-surface px-3 py-2.5 text-sm text-heading';
  const rows = value;
  const update = (index: number, patch: Partial<CandidateLinkRow>) => onChange(rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  const typeOf = (row: CandidateLinkRow): CandidateLinkType => {
    if (row.type) return row.type;
    const result = normalizeCandidateLinkUrl(row.url);
    return 'url' in result ? result.type as CandidateLinkType : 'site';
  };

  return (
    <details
      className="rounded-lg border border-edge bg-surface-raised p-3"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex min-h-[44px] cursor-pointer items-center text-sm font-medium text-body focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
        {t('jobBoard.assisted.links.title')}
      </summary>
      <fieldset className="mt-2 space-y-3" disabled={disabled}>
        <legend className="sr-only">{t('jobBoard.assisted.links.title')}</legend>
        <p className="text-xs text-subtle">{t('jobBoard.assisted.links.hint')}</p>
        {prefilled && rows.length > 0 && <p role="status" className="text-xs text-subtle">{t('jobBoard.assisted.links.prefilled')}</p>}
        {rows.map((row, index) => {
          const issue = rowIssue(rows, index);
          const errorId = `assisted-application-link-error-${index}`;
          return (
            <div key={index} className="space-y-1">
              <div className="flex flex-wrap items-end gap-2 sm:flex-nowrap">
                <label className="min-w-0 flex-1 basis-full text-sm font-medium text-body sm:basis-auto">
                  <span className="sr-only">{t('jobBoard.assisted.links.urlLabel', { n: String(index + 1) })}</span>
                  <input
                    value={row.url}
                    onChange={(event) => update(index, { url: event.target.value })}
                    placeholder={t('jobBoard.assisted.links.placeholder')}
                    className={fieldClass}
                    inputMode="url"
                    autoComplete="off"
                    maxLength={300}
                    aria-invalid={issue ? true : undefined}
                    aria-describedby={issue ? errorId : undefined}
                  />
                </label>
                <label className="min-w-0 flex-1 text-sm font-medium text-body sm:w-44 sm:flex-none">
                  <span className="sr-only">{t('jobBoard.assisted.links.typeLabel')}</span>
                  <select value={typeOf(row)} onChange={(event) => update(index, { type: event.target.value as CandidateLinkType })} className={fieldClass}>
                    {CANDIDATE_LINK_TYPES.map((type: string) => <option key={type} value={type}>{t(`jobBoard.assisted.links.type.${type}`)}</option>)}
                  </select>
                </label>
                <button
                  type="button"
                  onClick={() => onChange(rows.filter((_, at) => at !== index))}
                  aria-label={t('jobBoard.assisted.links.remove', { n: String(index + 1) })}
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-edge text-body hover:border-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              {issue && <p id={errorId} className="text-xs text-warning">{t(`jobBoard.assisted.links.error.${issue}`)}</p>}
            </div>
          );
        })}
        {rows.length < MAX_CANDIDATE_LINKS ? (
          <button
            type="button"
            onClick={() => onChange([...rows, { url: '' }])}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-edge px-3 py-2 text-sm font-semibold text-accent hover:border-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('jobBoard.assisted.links.add')}
          </button>
        ) : <p className="text-xs text-subtle">{t('jobBoard.assisted.links.max')}</p>}
      </fieldset>
    </details>
  );
}
