import { ArrowUpRight, Link2 } from 'lucide-react';
import { useLocale, useTranslation } from '@/services/i18n';
import { formatAssistedApplicationPrice } from '@/services/assistedApplicationPrice';
import { usePasteLinkApplicationSwitch, usePasteLinkEntry } from '@/services/pasteLinkApplication';

const BOX_CLASS = 'flex min-h-[44px] items-center gap-3 rounded-stripe border border-accent/20 bg-accent-subtle/35 px-3 py-2.5 text-left';

/**
 * A short box that points to «Incolla link» from the concierge page and from the job list. It shows nothing
 * until PASTE_LINK_APPLICATION is `on`, so with the switch off no page links to the product.
 */
export default function PasteLinkCallout({ surface }: { surface: 'concierge' | 'job_list' }) {
  const state = usePasteLinkApplicationSwitch();
  if (state === 'on') return <PasteLinkCalloutBox surface={surface} />;
  // On the job list the box sits above the search and pushed it down when it arrived: keep its room while
  // Remote Config answers. Same content, so the height follows the screen width and the language.
  return state === 'loading' && surface === 'job_list' ? <PasteLinkCalloutReserve /> : null;
}

function PasteLinkCalloutReserve() {
  return (
    <div aria-hidden="true" className={`${BOX_CLASS} invisible`} data-testid="paste-link-callout-reserve">
      {/* Italian price format: the reserve reads no locale, and every format takes the same room. */}
      <CalloutContent price={formatAssistedApplicationPrice('it')} />
    </div>
  );
}

function PasteLinkCalloutBox({ surface }: { surface: 'concierge' | 'job_list' }) {
  const { href, onClick } = usePasteLinkEntry(surface === 'concierge' ? 'concierge_page' : 'job_list');
  const [locale] = useLocale();
  return (
    <a
      href={href}
      onClick={onClick}
      className={`${BOX_CLASS} transition-colors hover:bg-accent-subtle/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2`}
      data-testid={`paste-link-callout-${surface}`}
    >
      <CalloutContent price={formatAssistedApplicationPrice(locale)} />
    </a>
  );
}

function CalloutContent({ price }: { price: string }) {
  const { t } = useTranslation();
  return (
    <>
      <Link2 className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-heading">{t('jobBoard.pasteLink.callout.title')}</span>
        <span className="block text-xs leading-snug text-subtle">{t('jobBoard.pasteLink.callout.body', { price })}</span>
      </span>
      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-accent">
        {t('jobBoard.pasteLink.callout.cta')}
        <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
      </span>
    </>
  );
}
