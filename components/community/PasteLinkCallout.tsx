import { ArrowUpRight, Link2 } from 'lucide-react';
import { useLocale, useTranslation } from '@/services/i18n';
import { formatAssistedApplicationPrice } from '@/services/assistedApplicationPrice';
import { usePasteLinkApplicationEnabled, usePasteLinkEntry } from '@/services/pasteLinkApplication';

/**
 * A short box that points to «Incolla link» from the concierge page and from the job list. It shows nothing
 * until PASTE_LINK_APPLICATION is `on`, so with the switch off no page links to the product.
 */
export default function PasteLinkCallout({ surface }: { surface: 'concierge' | 'job_list' }) {
  return usePasteLinkApplicationEnabled() ? <PasteLinkCalloutBox surface={surface} /> : null;
}

function PasteLinkCalloutBox({ surface }: { surface: 'concierge' | 'job_list' }) {
  const { href, onClick } = usePasteLinkEntry(surface === 'concierge' ? 'concierge_page' : 'job_list');
  const { t } = useTranslation();
  const [locale] = useLocale();
  return (
    <a
      href={href}
      onClick={onClick}
      aria-label={t('jobBoard.pasteLink.callout.title')}
      className="flex min-h-[44px] items-center gap-3 rounded-stripe border border-accent/20 bg-accent-subtle/35 px-3 py-2.5 text-left transition-colors hover:bg-accent-subtle/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
      data-testid={`paste-link-callout-${surface}`}
    >
      <Link2 className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-heading">{t('jobBoard.pasteLink.callout.title')}</span>
        <span className="block text-xs leading-snug text-subtle">{t('jobBoard.pasteLink.callout.body', { price: formatAssistedApplicationPrice(locale) })}</span>
      </span>
      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-accent">
        {t('jobBoard.pasteLink.callout.cta')}
        <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
      </span>
    </a>
  );
}
