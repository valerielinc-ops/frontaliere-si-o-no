import { useTranslation } from '@/services/i18n';
import { usePasteLinkApplicationEnabled, usePasteLinkEntry } from '@/services/pasteLinkApplication';

const LINK_CLASS = 'inline-flex min-h-[44px] items-center justify-center rounded-stripe px-2 text-center text-xs font-medium leading-snug text-link underline decoration-link/40 underline-offset-4 transition-colors hover:decoration-link focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2';

/**
 * One discreet line under the assisted-application offer: «Hai trovato un annuncio altrove? Incolla il link».
 * Shows nothing until PASTE_LINK_APPLICATION is `on`; the host also keeps it off while a payment is under way.
 */
export function PasteLinkOfferLine(props: { price: string; className?: string }) {
  return usePasteLinkApplicationEnabled() ? <PasteLinkOfferLink {...props} /> : null;
}

function PasteLinkOfferLink({ price, className = '' }: { price: string; className?: string }) {
  const { href, onClick } = usePasteLinkEntry('offer_card');
  const { t } = useTranslation();
  return (
    <p className={`text-center ${className}`.trim()}>
      <a href={href} onClick={onClick} className={LINK_CLASS} data-testid="paste-link-offer-line">
        {t('jobBoard.pasteLink.offerLine', { price })}
      </a>
    </p>
  );
}

/**
 * A footer entry («Servizi e opportunità»). Rendered as a link plus its separator, direct children of the footer
 * group, so the group's target-size rule applies; nothing renders while the switch is off.
 */
export function PasteLinkFooterLink() {
  return usePasteLinkApplicationEnabled() ? <PasteLinkFooterEntry /> : null;
}

function PasteLinkFooterEntry() {
  const { href, onClick } = usePasteLinkEntry('footer_menu');
  const { t } = useTranslation();
  return (
    <>
      <a
        href={href}
        onClick={onClick}
        className="inline-flex items-center gap-1 py-3.5 text-xs text-subtle hover:text-accent transition-colors no-underline"
        data-testid="paste-link-footer-link"
      >
        {t('jobBoard.pasteLink.badge')}
      </a>
      <span className="text-edge">·</span>
    </>
  );
}
