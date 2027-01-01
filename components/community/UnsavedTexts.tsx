import { useState } from 'react';
import { CheckCircle2, Copy } from 'lucide-react';
import { useTranslation } from '@/services/i18n';
import type { LeftoverText } from '@/services/assistedApplicationReviewDrafts';

/**
 * Texts the person wrote that no field of the page can take any more: the question changed, a newer version is on its
 * way, the application has left. Shown as written, to copy; nothing here is part of the application.
 */
export function UnsavedTexts({ items, onDismiss }: { items: LeftoverText[]; onDismiss: (key: string) => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState('');
  if (!items.length) return null;
  const copy = (item: LeftoverText) => {
    void navigator.clipboard?.writeText(item.text).then(() => {
      setCopied(item.key);
      window.setTimeout(() => setCopied(''), 1500);
    }).catch(() => {});
  };
  return (
    <section className="space-y-3 rounded-xl border border-warning-border bg-warning-subtle/60 p-4" aria-labelledby="unsaved-texts-title">
      <div>
        <h2 id="unsaved-texts-title" className="text-base font-bold text-heading">{t('jobBoard.assisted.review.unsaved.title')}</h2>
        <p className="mt-1 text-sm leading-relaxed text-body">{t('jobBoard.assisted.review.unsaved.body')}</p>
      </div>
      <ul className="space-y-2">
        {items.map((item) => (
          <li key={item.key} className="rounded-lg border border-edge bg-surface p-3">
            {(item.label || item.labelKey) && <p className="text-xs font-semibold text-subtle">{item.label || t(item.labelKey || '')}</p>}
            <p className="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap break-words text-sm text-body">{item.text}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={() => copy(item)} className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-edge px-3 text-sm font-semibold text-body hover:border-accent hover:text-link">
                {copied === item.key ? <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
                {t('jobBoard.assisted.review.copy')}
              </button>
              {!item.fixed && (
                <button type="button" onClick={() => onDismiss(item.key)} className="inline-flex min-h-[44px] items-center rounded-lg px-3 text-sm font-semibold text-subtle hover:text-link">
                  {t('jobBoard.assisted.review.unsaved.dismiss')}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
