import { useState } from 'react';
import { CheckCircle2, Copy, ExternalLink, Loader2, Users } from 'lucide-react';
import { useTranslation } from '@/services/i18n';
import { PUBLIC_CONTACT_EMAIL } from '@/services/publicContact';
import { REPLAY_PRIVATE_ATTRS, REPLAY_PRIVATE_CLASS } from '@/services/replayPrivacy';
import type { ReviewCompanyContacts } from '@/services/assistedApplicationReviewService';

function CopyMessageButton({ value }: { value: string }) {
  const { t } = useTranslation();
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
      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-edge px-3 text-sm font-semibold text-subtle hover:border-accent hover:text-link focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      {copied ? <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
      <span aria-live="polite">{copied ? t('jobBoard.assisted.review.contacts.copied') : t('jobBoard.assisted.review.contacts.copy')}</span>
    </button>
  );
}

/**
 * After the sending: the people the server found named on public pages of the employer (no address, no phone),
 * each with the page that names them and a message to copy. Nothing is sent from here.
 */
export function AssistedApplicationCompanyContacts({ contacts }: { contacts: ReviewCompanyContacts | null | undefined }) {
  const { t } = useTranslation();
  if (!contacts) return null;
  return (
    <section aria-labelledby="assisted-company-contacts-title" className="space-y-3 rounded-xl border border-edge p-4 text-sm">
      <h2 id="assisted-company-contacts-title" className="flex items-center gap-2 text-base font-bold text-heading">
        <Users className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" /> {t('jobBoard.assisted.review.contacts.title')}
      </h2>
      {contacts.status === 'searching' ? (
        <p role="status" className="flex items-start gap-2 leading-relaxed text-body">
          <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-info" aria-hidden="true" />
          {t('jobBoard.assisted.review.contacts.searching')}
        </p>
      ) : contacts.contacts.length === 0 ? (
        <p className="leading-relaxed text-body">{t('jobBoard.assisted.review.contacts.none')}</p>
      ) : (
        <>
          <p className="leading-relaxed text-body">{t('jobBoard.assisted.review.contacts.intro')}</p>
          <ul className="space-y-3">
            {contacts.contacts.map((person) => (
              <li key={`${person.name}|${person.sourceUrl}`} {...REPLAY_PRIVATE_ATTRS} className={`${REPLAY_PRIVATE_CLASS} min-w-0 space-y-2 rounded-lg border border-edge bg-surface-raised p-3`}>
                <p className="break-words font-semibold text-heading">{person.name}</p>
                <p className="break-words text-body">{person.role}</p>
                <a
                  href={person.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="inline-flex min-h-[44px] max-w-full items-center gap-1.5 break-all text-sm font-semibold text-link hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0">{t('jobBoard.assisted.review.contacts.source')}: {person.sourceTitle}</span>
                </a>
                {person.message && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-subtle">{t('jobBoard.assisted.review.contacts.message')}</p>
                    <p className="whitespace-pre-line break-words rounded-lg bg-surface-alt p-3 leading-relaxed text-body">{person.message}</p>
                    <CopyMessageButton value={person.message} />
                  </div>
                )}
              </li>
            ))}
          </ul>
          <p className="text-xs leading-relaxed text-subtle">{t('jobBoard.assisted.review.contacts.optOut', { email: PUBLIC_CONTACT_EMAIL })}</p>
        </>
      )}
    </section>
  );
}
