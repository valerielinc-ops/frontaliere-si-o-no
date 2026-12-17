import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, Check, FileText, Loader2, Shield, X } from 'lucide-react';
import { useLocale, useTranslation } from '@/services/i18n';
import { getApplicationConciergePath } from '@/services/router';
import { useApplicationContactsPromise } from '@/services/applicationContactsPromise';
import { AssistedApplicationLegalLinks } from '@/components/community/AssistedApplicationLegalLinks';
import { PasteLinkOfferLine } from '@/components/community/PasteLinkLine';
import { AssistedApplicationActionSlotContext } from '@/components/community/assistedApplicationActionSlot';
import { useApplicationOfferAdClearance } from '@/components/community/useApplicationOfferAdClearance';
import { useApplicationOfferBackdropDismiss } from '@/components/community/useApplicationOfferBackdropDismiss';
import {
  ASSISTED_APPLICATION_PRICE_EUR_CENTS,
  trackAssistedApplicationEvent,
  type AssistedApplicationJobDetails,
  type AssistedApplicationCopyVariant,
  type AssistedApplicationLayoutVariant,
  type AssistedApplicationPriceVariant,
  type AssistedApplicationVariant,
} from '@/services/assistedApplicationExperiment';
import { useAssistedApplicationPriceDisclosure } from '@/services/assistedApplicationPriceDisclosure';
import {
  ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
  type AssistedApplicationPaymentOption,
} from '@/services/assistedApplicationPaymentOptions';

/** The choice «when do you want to pay?»; absent (or `enabled: false`) leaves the offer as it was. */
export interface AssistedApplicationPaymentOptionsProps {
  enabled: boolean;
  selected: AssistedApplicationPaymentOption;
  onSelect: (option: AssistedApplicationPaymentOption) => void;
  /** Pointer or focus on the second option: the card registration can be prepared before it is chosen. */
  onPrepare?: () => void;
  /** The second option cannot be taken now (two orders already wait to be sent): one line says why. */
  laterBlocked?: 'limit' | null;
}

export interface AssistedApplicationOfferProps {
  jobId: string;
  companyId: string;
  companyName: string;
  jobTitle: string;
  /** `rewarded_ad` when the offer is the fallback of an Offerwall that could not load. */
  variant: AssistedApplicationVariant;
  /** Fixed-copy attribution kept on the order while only the layout varies. */
  copyVariant?: AssistedApplicationCopyVariant;
  /** Layout arm; safe default preserves the current offer structure. */
  layoutVariant?: AssistedApplicationLayoutVariant;
  /** False until the public Remote Config allowlist assigns the layout test. */
  layoutExperimentActive?: boolean;
  /** Price message arm; the charged amount stays fixed across all four arms. */
  priceVariant?: AssistedApplicationPriceVariant;
  priceExperimentActive?: boolean;
  /** Put the payment form on the promoted offer surface. */
  unifiedCheckout?: boolean;
  paymentWidget?: ReactNode;
  /** Two ways to pay (needs `unifiedCheckout`); the payment widget then shows the form of the chosen one. */
  paymentOptions?: AssistedApplicationPaymentOptionsProps;
  /** Real, localized job facts from the selected listing. */
  jobDetails?: AssistedApplicationJobDetails;
  onChooseExternal: () => void;
  onChoosePaid: () => void | Promise<void>;
  onClose: () => void;
  paidLoading?: boolean;
  error?: string | null;
  /**
   * Shown by a host overlay (RewardedApplicationOffer's paid choice) that
   * already locks the body scroll and handles Escape: two locks would
   * restore each other's saved value out of order.
   */
  embedded?: boolean;
  /** `trigger` of `assisted_application_offer_viewed` (who opened the offer). */
  trigger?: string;
  /** Label of the free button, when the free path is not a direct hand-off. */
  externalLabel?: string;
}

/** Transparent choice surface for the assisted-application treatment arm. */
export default function AssistedApplicationOffer({
  jobId,
  companyId,
  companyName,
  jobTitle,
  variant,
  copyVariant = 'handled_for_you',
  layoutVariant = 'control',
  layoutExperimentActive = false,
  priceVariant = 'control',
  priceExperimentActive = false,
  unifiedCheckout = false,
  paymentWidget = null,
  paymentOptions,
  jobDetails,
  onChooseExternal,
  onChoosePaid,
  onClose,
  paidLoading = false,
  error = null,
  embedded = false,
  trigger,
  externalLabel,
}: AssistedApplicationOfferProps) {
  const viewedOfferJobsRef = useRef(new Set<string>());
  const shownOptionsJobsRef = useRef(new Set<string>());
  const paymentRegionRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [actionSlot, setActionSlot] = useState<HTMLElement | null>(null);
  const { t } = useTranslation();
  const [locale] = useLocale();
  const priceDisclosure = useAssistedApplicationPriceDisclosure();
  const displayedPriceVariant = priceDisclosure && priceExperimentActive ? priceVariant : 'control';
  const attributedPriceVariant = displayedPriceVariant !== 'control' ? displayedPriceVariant : null;
  const handleBackdropClick = useApplicationOfferBackdropDismiss(onClose);
  const copyKey = (part: 'title' | 'body') => `jobBoard.assisted.copy.handled_for_you.${part}`;
  const hiringText = t('jobBoard.assisted.benefit.hiringText');
  const zeroSpamText = t('jobBoard.assisted.benefit.zeroSpam');
  const contactsPromise = useApplicationContactsPromise();
  const priceLocale = ({ it: 'it-IT', en: 'en-IE', de: 'de-DE', fr: 'fr-FR' } as Record<string, string>)[locale]
    || locale;
  const formatPrice = (cents: number) => new Intl.NumberFormat(priceLocale, {
    style: 'currency',
    currency: 'EUR',
  }).format(cents / 100);
  const currentPrice = formatPrice(ASSISTED_APPLICATION_PRICE_EUR_CENTS);
  const laterPrice = formatPrice(ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS);
  // «oggi 0 €», not «0,00 €»: zero has no cents to show.
  const todayZero = new Intl.NumberFormat(priceLocale, {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(0);
  const twoOptions = unifiedCheckout && Boolean(paymentOptions?.enabled);
  const selectedOption: AssistedApplicationPaymentOption = twoOptions ? paymentOptions?.selected ?? 'now' : 'now';
  const laterBlocked = twoOptions && paymentOptions?.laterBlocked === 'limit';
  const promotion = displayedPriceVariant !== 'control' ? priceDisclosure : null;
  let discountMessage: string | null = null;
  if (promotion && displayedPriceVariant === 'discount_percent') {
    const savingsRatio = 1 - ASSISTED_APPLICATION_PRICE_EUR_CENTS / promotion.referencePriceEurCents;
    const amount = new Intl.NumberFormat(priceLocale, {
      style: 'percent',
      maximumFractionDigits: 0,
    }).format(savingsRatio);
    discountMessage = t('jobBoard.assisted.discount.percent', { amount });
  } else if (promotion && displayedPriceVariant === 'discount_savings') {
    const savingsAmount = formatPrice(promotion.referencePriceEurCents - ASSISTED_APPLICATION_PRICE_EUR_CENTS);
    discountMessage = t('jobBoard.assisted.discount.savings', { amount: savingsAmount });
  }
  const jobPanelClass = layoutVariant === 'proposal_b'
    ? 'border border-accent/20 bg-accent-subtle/70'
    : layoutVariant === 'proposal_5'
      ? 'border border-edge bg-surface-raised'
      : layoutVariant === 'variant_7'
        ? 'border border-edge bg-surface'
        : 'border border-edge bg-surface-raised';
  const isProposalB = layoutVariant === 'proposal_b';
  // The free and paid buttons sit at the card's bottom, where Google's anchor
  // ad lands: the card stays above it.
  const adClearance = useApplicationOfferAdClearance();
  // The canonical landing is a public page; authentication is only needed
  // when the visitor starts checkout or opens a paid service.
  const conciergeHref = getApplicationConciergePath(locale);

  useEffect(() => {
    if (viewedOfferJobsRef.current.has(jobId)) return;
    viewedOfferJobsRef.current.add(jobId);
    trackAssistedApplicationEvent('assisted_application_offer_viewed', {
      variant,
      copy_variant: copyVariant,
      ...(layoutExperimentActive ? { layout_variant: layoutVariant } : {}),
      ...(attributedPriceVariant ? { price_variant: attributedPriceVariant } : {}),
      jobId,
      companyId,
      price_eur_cents: ASSISTED_APPLICATION_PRICE_EUR_CENTS,
      // Present only when the choice is on screen: a missing value means «the only way to pay is now».
      ...(twoOptions ? { payment_option: selectedOption } : {}),
      ...(trigger ? { trigger } : {}),
    });
    // Viewed once per job; the trigger is the one it opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attributedPriceVariant, companyId, copyVariant, jobId, layoutExperimentActive, layoutVariant, variant]);

  const optionEventContext = (option: AssistedApplicationPaymentOption) => ({
    variant,
    copy_variant: copyVariant,
    ...(layoutExperimentActive ? { layout_variant: layoutVariant } : {}),
    ...(attributedPriceVariant ? { price_variant: attributedPriceVariant } : {}),
    jobId,
    companyId,
    payment_option: option,
    price_eur_cents: option === 'now' ? ASSISTED_APPLICATION_PRICE_EUR_CENTS : ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
  });

  // The choice on screen: once per job, with the option that is preselected.
  useEffect(() => {
    if (!twoOptions || shownOptionsJobsRef.current.has(jobId)) return;
    shownOptionsJobsRef.current.add(jobId);
    trackAssistedApplicationEvent('assisted_application_payment_options_shown', optionEventContext(selectedOption));
    // Shown once per job with the option it opened on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [twoOptions, jobId]);

  const handleSelectOption = (option: AssistedApplicationPaymentOption) => {
    if (!paymentOptions || option === selectedOption) return;
    trackAssistedApplicationEvent('assisted_application_payment_option_selected', optionEventContext(option));
    paymentOptions.onSelect(option);
  };

  useEffect(() => {
    if (embedded) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [embedded, onClose]);

  // The two-option window opens with the focus on its title (not on the close button, which would draw a ring on it).
  useEffect(() => {
    if (twoOptions) titleRef.current?.focus({ preventScroll: true });
    // Only when the window opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasPaymentWidget = Boolean(paymentWidget);
  useEffect(() => {
    // The two-option layout keeps the title and the choice in view: moving focus to the form would scroll
    // the card past them.
    if (!unifiedCheckout || !hasPaymentWidget || twoOptions) return;
    if (document.activeElement !== closeButtonRef.current) return;
    const paymentRegion = paymentRegionRef.current;
    const checkoutLink = paymentRegion?.querySelector<HTMLAnchorElement>('a[href]');
    (checkoutLink || paymentRegion)?.focus();
  }, [hasPaymentWidget, twoOptions, unifiedCheckout]);

  const closeButton = (
    <button
      ref={closeButtonRef}
      type="button"
      onClick={onClose}
      autoFocus={!twoOptions}
      className="absolute right-0 top-[-0.375rem] inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-stripe text-muted transition-colors hover:bg-surface-raised hover:text-heading focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
      aria-label={t('common.close')}
      data-testid="assisted-application-offer-close"
    >
      <X className="h-5 w-5" aria-hidden="true" />
    </button>
  );

  const benefitsBase = layoutVariant === 'proposal_5' ? (
    <div className="grid grid-cols-2 divide-x divide-edge rounded-xl border border-edge bg-surface-raised py-2.5" data-testid="assisted-application-benefits">
      <div className="flex min-w-0 items-center gap-2 px-2.5 sm:px-3">
        <span className="font-display text-2xl font-semibold leading-none tracking-tight text-accent">3×</span>
        <p className="text-xs font-semibold leading-snug text-body">{hiringText}</p>
      </div>
      <div className="flex min-w-0 items-center gap-2 px-2.5 sm:px-3">
        <Shield className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
        <p className="text-xs font-semibold leading-snug text-body">{zeroSpamText}</p>
      </div>
    </div>
  ) : layoutVariant === 'variant_7' ? (
    <div className="flex items-center gap-3 rounded-stripe border border-edge bg-surface-raised px-3 py-3" data-testid="assisted-application-benefits">
      <span className="font-display text-3xl font-semibold leading-none tracking-tight text-accent">3×</span>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold leading-snug text-heading">{hiringText}</p>
        <p className="mt-1.5 border-t border-edge pt-1.5 text-xs leading-snug text-subtle">{zeroSpamText}</p>
      </div>
    </div>
  ) : isProposalB ? (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2" data-testid="assisted-application-benefits">
      <p className="flex items-baseline gap-2">
        <span className="font-display text-3xl font-semibold leading-none tracking-tight text-accent">3×</span>
        <span className="text-xs font-semibold leading-snug text-body">{hiringText}</span>
      </p>
      <p className="flex items-center gap-1.5 text-xs font-semibold text-body">
        <Shield className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
        {zeroSpamText}
      </p>
    </div>
  ) : (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs font-semibold text-body" data-testid="assisted-application-benefits">
      <p className="inline-flex items-center gap-1.5">
        <span className="font-display text-2xl font-bold leading-none text-accent">3×</span>
        <span>{hiringText}</span>
      </p>
      <p className="inline-flex items-center gap-1.5">
        <Shield className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
        <span>{zeroSpamText}</span>
      </p>
    </div>
  );

  // One line, the same in the four arms and for both options; off leaves the benefits as they were.
  const benefitsPanel = contactsPromise ? (
    <>
      {benefitsBase}
      <p className="mt-2 text-xs leading-snug text-subtle" data-testid="assisted-application-contacts-promise">
        {t('jobBoard.assisted.benefit.contacts')}
      </p>
    </>
  ) : benefitsBase;

  const pricePresentation = unifiedCheckout || promotion ? (
    <p
      className="flex flex-wrap items-baseline justify-center gap-x-2 gap-y-1 text-center leading-tight"
      data-testid="assisted-application-price-presentation"
      data-price-variant={displayedPriceVariant}
    >
      {promotion && <del className="text-sm tabular-nums text-muted">{formatPrice(promotion.referencePriceEurCents)}</del>}
      <span className="font-display text-xl font-semibold tabular-nums text-heading">{currentPrice}</span>
      {promotion && displayedPriceVariant === 'discount_reference' && (
        <span className="rounded-full bg-accent-subtle px-2 py-1 text-xs font-semibold text-accent">
          {t('jobBoard.assisted.discount.reference')}
        </span>
      )}
      {promotion && discountMessage && (
        <span className="rounded-full bg-accent-subtle px-2 py-1 text-xs font-semibold text-accent">
          {discountMessage}
        </span>
      )}
    </p>
  ) : null;

  // Shared by the classic grid and the two-option layout. On a phone the two-option layout keeps to the place
  // and the pay (the contract and the description come back from `md`).
  const jobDetailsContent = jobDetails ? (
    <>
              <h3 className="font-display text-base font-semibold leading-tight text-heading sm:text-lg">{jobTitle}</h3>
              <p className={'mt-1 text-xs font-medium text-subtle sm:text-sm' + (twoOptions ? ' hidden md:block' : '')}>{companyName}</p>
              {twoOptions && (
                // On a phone: title, company and place on two lines, the prices stay in view.
                <p className="mt-0.5 break-words text-xs font-medium text-subtle md:hidden" data-testid="assisted-application-job-summary">
                  {[companyName, jobDetails.location].filter(Boolean).join(' · ')}
                </p>
              )}
              <dl className={'mt-3 grid grid-cols-2 gap-x-3 gap-y-2' + (twoOptions ? ' hidden md:grid' : '')}>
                {([
                  ['jobBoard.assisted.jobLocation', jobDetails.location],
                  ['jobBoard.assisted.jobSalary', jobDetails.salary],
                  ['jobBoard.assisted.jobContract', jobDetails.contract],
                ] as const).map(([labelKey, value]) => (
                  <div key={labelKey} className={'min-w-0' + (twoOptions && labelKey === 'jobBoard.assisted.jobContract' ? ' hidden md:block' : '')}>
                    <dt className="text-xs font-medium text-subtle">{t(labelKey)}</dt>
                    <dd className="mt-0.5 break-words text-xs font-semibold leading-snug text-body">{value || t('jobBoard.assisted.jobNotListed')}</dd>
                  </div>
                ))}
              </dl>
              {jobDetails.description && (
                <p className={'mt-3 line-clamp-3 text-xs leading-relaxed text-body' + (twoOptions ? ' hidden md:block' : '')}>{jobDetails.description}</p>
              )}
    </>
  ) : null;

  const optionCard = (
    option: AssistedApplicationPaymentOption,
    title: string,
    hint: string,
    right: ReactNode,
    disabled = false,
  ) => {
    const checked = selectedOption === option;
    return (
      <label
        className={'flex min-h-[44px] items-start gap-3 rounded-stripe border px-3 py-3 transition-colors focus-within:ring-2 focus-within:ring-accent focus-within:ring-offset-2 '
          + (disabled
            ? 'cursor-not-allowed border-edge bg-surface-alt opacity-70'
            : checked
              ? 'cursor-pointer border-accent bg-accent-subtle/40'
              : 'cursor-pointer border-edge bg-surface hover:border-accent/40')}
        onPointerEnter={option === 'on_submission' && !disabled ? paymentOptions?.onPrepare : undefined}
        onFocus={option === 'on_submission' && !disabled ? paymentOptions?.onPrepare : undefined}
        data-testid={`assisted-application-option-${option}`}
      >
        <input
          type="radio"
          name="assisted-application-payment-option"
          value={option}
          checked={checked}
          disabled={disabled}
          onChange={() => handleSelectOption(option)}
          className="mt-0.5 h-5 w-5 shrink-0 accent-accent focus-visible:outline-none"
        />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold leading-snug text-heading">{title}</span>
          <span className="mt-0.5 block text-xs leading-snug text-subtle">{hint}</span>
        </span>
        <span className="shrink-0 text-right">{right}</span>
      </label>
    );
  };

  const paymentChoice = twoOptions ? (
    <fieldset className="order-2 min-w-0 space-y-2 border-0 p-0" data-testid="assisted-application-payment-options">
      <legend className="mb-2 font-display text-sm font-semibold text-heading">{t('jobBoard.assisted.payWhen')}</legend>
      {optionCard('now', t('jobBoard.assisted.payNow.title'), t('jobBoard.assisted.payNow.hint'), (
        <div data-testid="assisted-application-price-presentation" data-price-variant={displayedPriceVariant}>
          <span className="flex items-baseline justify-end gap-1.5">
            {promotion && <del className="text-sm tabular-nums text-muted">{formatPrice(promotion.referencePriceEurCents)}</del>}
            <span className="font-display text-xl font-semibold leading-tight tabular-nums text-heading">{currentPrice}</span>
          </span>
          {promotion && displayedPriceVariant === 'discount_reference' && (
            <span className="mt-1 inline-block rounded-full bg-accent-subtle px-2 py-1 text-xs font-semibold text-accent">
              {t('jobBoard.assisted.discount.reference')}
            </span>
          )}
          {promotion && discountMessage && (
            <span className="mt-1 inline-block rounded-full bg-accent-subtle px-2 py-1 text-xs font-semibold text-accent">
              {discountMessage}
            </span>
          )}
        </div>
      ))}
      {optionCard('on_submission', t('jobBoard.assisted.payLater.title'), t('jobBoard.assisted.payLater.hint'), (
        <>
          <span className="block font-display text-xl font-semibold leading-tight tabular-nums text-heading">{laterPrice}</span>
          <span className="mt-0.5 block text-xs font-medium text-subtle">{t('jobBoard.assisted.payLater.today', { amount: todayZero })}</span>
        </>
      ), laterBlocked)}
      {laterBlocked && (
        <p className="text-xs leading-snug text-subtle" data-testid="assisted-application-option-limit">
          {t('jobBoard.assisted.payLater.limit')}
        </p>
      )}
    </fieldset>
  ) : null;

  // «Incolla link»: out of the way of the payment, so never while a payment form is on screen or a checkout is starting.
  const showPasteLinkLine = !paymentWidget && !paidLoading;

  const twoOptionsBody = (
    <div className="flex min-w-0 flex-col gap-3 pb-2 md:grid md:grid-cols-[minmax(0,0.94fr)_minmax(0,1.06fr)] md:items-stretch md:gap-6" data-testid="assisted-application-two-options">
      {/* On a phone both columns dissolve into one stack, ordered with `order`; from `md` they are two columns. */}
      <div className="contents md:flex md:min-w-0 md:flex-col md:gap-3">
        {jobDetails && (
          <section
            className={'order-1 min-w-0 rounded-stripe border border-edge bg-surface p-3 sm:p-4'}
            aria-label={t('jobBoard.assisted.jobDetails')}
            data-testid="assisted-application-job-details"
            data-job-panel-style={layoutVariant}
          >
            {jobDetailsContent}
          </section>
        )}
        <div className="order-4 min-w-0" data-testid="assisted-application-supporting-benefits">{benefitsPanel}</div>
        <p id="assisted-application-offer-description" className="order-5 text-sm leading-relaxed text-body">
          {t(copyKey('body'))}
        </p>
        <a
          href={conciergeHref}
          className="order-6 flex min-h-[44px] items-center justify-center gap-2 rounded-stripe border border-accent/20 bg-accent-subtle/35 px-3 py-1.5 text-center text-xs font-semibold leading-snug text-accent transition-colors hover:bg-accent-subtle/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 md:order-8"
        >
          {t('jobBoard.concierge.offerLink')}
          <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        </a>
        <p className="order-7 text-xs leading-snug text-subtle md:mt-auto">{t('jobBoard.assisted.noResponseGuarantee')}</p>
      </div>
      <div className="contents md:flex md:min-w-0 md:flex-col md:gap-3">
        <header className="relative min-w-0 pr-11">
          <h2
            id="assisted-application-offer-title"
            ref={titleRef}
            tabIndex={-1}
            className="font-display text-xl font-semibold leading-tight text-heading focus:outline-none sm:text-2xl"
          >
            {t(copyKey('title'))}
          </h2>
          {closeButton}
        </header>
        {paymentChoice}
        <div
          ref={paymentRegionRef}
          role="region"
          aria-label={t('jobBoard.assisted.paymentMethods')}
          tabIndex={-1}
          className="order-3 min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
          data-testid="assisted-application-unified-payment"
        >
          {paymentWidget ? (
            <AssistedApplicationActionSlotContext.Provider value={actionSlot}>{paymentWidget}</AssistedApplicationActionSlotContext.Provider>
          ) : (error ? (
            <div className="space-y-2 rounded-stripe border border-danger/20 bg-danger-subtle px-3 py-3">
              <p role="alert" aria-live="assertive" className="text-sm leading-relaxed text-danger">{error}</p>
              <button
                type="button"
                onClick={() => { void onChoosePaid(); }}
                disabled={paidLoading}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-stripe bg-accent px-4 py-2 text-sm font-semibold text-on-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {paidLoading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {t('jobBoard.assisted.checkoutRetry')}
              </button>
            </div>
          ) : (
            <p role="status" aria-live="polite" className="flex min-h-12 items-center justify-center gap-2 rounded-stripe border border-edge bg-surface-alt px-3 py-3 text-sm text-subtle">
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {t('jobBoard.assisted.paidLoading')}
            </p>
          ))}
        </div>
        <div
          className="sticky bottom-0 z-10 order-8 -mx-4 border-t border-edge bg-surface px-4 pb-[calc(env(safe-area-inset-bottom,0px)+0.375rem)] pt-2 sm:-mx-5 sm:px-5 md:mx-0 md:mt-auto md:px-0 md:pb-1.5 [@media(max-height:480px)]:static"
          data-testid="assisted-application-offer-actions"
        >
          <p className="text-center text-[13px] leading-tight text-body sm:text-sm" data-testid="assisted-application-today">
            {t('jobBoard.assisted.bar.today')}{' '}
            <strong className="font-semibold text-heading">{selectedOption === 'now' ? currentPrice : todayZero}</strong>
            {selectedOption === 'on_submission' && t('jobBoard.assisted.bar.later', { amount: laterPrice })}
          </p>
          <div ref={setActionSlot} className="mt-1.5 empty:hidden" data-testid="assisted-application-pay-slot" />
          <button
            type="button"
            onClick={onChooseExternal}
            disabled={paidLoading && Boolean(paymentWidget)}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-stripe px-3 py-1.5 text-sm font-semibold text-link underline decoration-link/40 underline-offset-4 transition-colors hover:bg-surface-raised hover:decoration-link focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
            data-testid="assisted-application-offer-external"
          >
            <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
            {externalLabel ?? t('jobBoard.assisted.externalCta')}
          </button>
        </div>
      </div>
      <details className="order-9 border-t border-edge pt-2 text-xs leading-snug text-muted md:col-span-2">
        <summary className="cursor-pointer font-medium">{t('common.disclaimer')}</summary>
        <p className="mt-1">
          {t('jobBoard.assisted.disclaimer')} <AssistedApplicationLegalLinks />
        </p>
      </details>
      {showPasteLinkLine && <PasteLinkOfferLine price={currentPrice} className="order-10 md:col-span-2" />}
    </div>
  );

  const modal = (
    <div
      className="fixed inset-0 z-[1000] isolate flex min-h-[100dvh] items-end justify-center overflow-y-auto bg-black/55 px-3 py-3 pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] pt-[calc(env(safe-area-inset-top,0px)+0.75rem)] backdrop-blur-sm sm:items-center sm:px-4 sm:py-3 lg:px-8"
      onClick={handleBackdropClick}
      style={adClearance.overlayStyle}
      data-testid="assisted-application-offer"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="assisted-application-offer-title"
        aria-describedby="assisted-application-offer-description"
        className={`relative my-auto max-h-[calc(100dvh_-_1.5rem_-_var(--offer-ad-inset,0px))] w-full scroll-pb-32 max-w-md overflow-y-auto overscroll-contain rounded-stripe border border-edge bg-surface px-4 pt-4 shadow-stripe-lg${twoOptions ? '' : ' sm:max-h-[min(90dvh,40rem,calc(100dvh_-_1.5rem_-_var(--offer-ad-inset,0px)))]'} sm:max-w-2xl sm:px-5 sm:pt-5 md:max-w-5xl md:px-6 md:pt-4${twoOptions ? '' : ' lg:max-h-[min(90dvh,42rem,calc(100dvh_-_1.5rem_-_var(--offer-ad-inset,0px)))]'} lg:max-w-6xl`}
        style={adClearance.cardStyle}
        data-layout-variant={layoutVariant}
      >
        {twoOptions ? twoOptionsBody : (
        <div className="grid gap-3 pb-2 sm:pb-3 md:grid-cols-[minmax(0,0.94fr)_minmax(0,1.06fr)] md:items-stretch md:gap-3 lg:gap-6">
          {jobDetails && (
            <section
              className={'min-w-0 rounded-stripe p-3 sm:p-4 '
                + (unifiedCheckout ? 'order-1 md:col-start-1 md:row-start-1 ' : 'order-3 md:order-2 md:col-start-1 md:row-start-2 ')
                + jobPanelClass}
              aria-label={t('jobBoard.assisted.jobDetails')}
              data-testid="assisted-application-job-details"
              data-job-panel-style={isProposalB ? 'proposal_c' : layoutVariant}
            >
              {jobDetailsContent}
            </section>
          )}

          <section
            className={'min-w-0 space-y-2.5 md:flex md:flex-col md:space-y-0 md:gap-y-2.5 '
              + (unifiedCheckout
                ? 'order-2 ' + (jobDetails ? 'md:col-start-2 ' : 'md:col-span-2 ') + 'md:row-start-1'
                : 'order-1 md:col-start-2 md:row-start-1 ' + (jobDetails ? 'md:row-span-2' : 'md:col-span-1'))}
          >
            <header className="relative min-w-0 pr-11">
              <h2 id="assisted-application-offer-title" className="font-display text-xl font-semibold leading-tight text-heading sm:text-2xl">
                {t(copyKey('title'))}
              </h2>
              {closeButton}
            </header>

            {unifiedCheckout && (
              <div data-testid="assisted-application-supporting-benefits">
                {benefitsPanel}
              </div>
            )}

            {isProposalB && (
              <section className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-2 rounded-xl border border-accent/15 bg-accent-subtle/60 p-2">
                <div
                  className="relative mx-auto h-12 w-10"
                  role="img"
                  aria-label={t('jobBoard.assisted.benefit.tailoredCv')}
                >
                  <div className="absolute inset-1 rotate-6 rounded-lg border border-accent/15 bg-surface" aria-hidden="true" />
                  <div className="absolute inset-1 flex flex-col items-center justify-center gap-1 rounded-lg border border-edge bg-surface shadow-stripe-sm">
                    <FileText className="h-4 w-4 text-accent" aria-hidden="true" />
                    <span className="rounded bg-accent-subtle px-1 text-[9px] font-bold leading-4 text-accent">CV</span>
                    <span className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-edge bg-surface text-success shadow-stripe-sm">
                      <Check className="h-3 w-3" aria-hidden="true" />
                    </span>
                  </div>
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-accent">{t('jobBoard.assisted.dossierTitle')}</p>
                  <p className="mt-1 inline-flex items-center gap-1.5 text-xs font-medium text-body">
                    <Check className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
                    {t('jobBoard.assisted.dossierReady')}
                  </p>
                </div>
              </section>
            )}

            <p id="assisted-application-offer-description" className="border-t border-edge pt-3 text-sm leading-relaxed text-body">
              {t(copyKey('body'))}
            </p>

            {unifiedCheckout && (
              <p className="text-xs leading-relaxed text-subtle">
                {t('jobBoard.assisted.afterPayment')}
              </p>
            )}

            {unifiedCheckout && (
              <div
                ref={paymentRegionRef}
                role="region"
                aria-label={t('jobBoard.assisted.paymentMethods')}
                tabIndex={-1}
                className="min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
                data-testid="assisted-application-unified-payment"
              >
                {paymentWidget || (error ? (
                  <div className="space-y-2 rounded-stripe border border-danger/20 bg-danger-subtle px-3 py-3">
                    <p role="alert" aria-live="assertive" className="text-sm leading-relaxed text-danger">{error}</p>
                    <button
                      type="button"
                      onClick={() => { void onChoosePaid(); }}
                      disabled={paidLoading}
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-stripe bg-accent px-4 py-2 text-sm font-semibold text-on-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {paidLoading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      {t('jobBoard.assisted.checkoutRetry')}
                    </button>
                  </div>
                ) : (
                  <p role="status" aria-live="polite" className="flex min-h-12 items-center justify-center gap-2 rounded-stripe border border-edge bg-surface-alt px-3 py-3 text-sm text-subtle">
                    <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                    {t('jobBoard.assisted.paidLoading')}
                  </p>
                ))}
              </div>
            )}

            <div
              className="sticky bottom-0 z-10 -mx-4 space-y-1.5 border-t border-edge bg-surface px-4 pb-1.5 pt-1.5 sm:-mx-5 sm:px-5 md:-mx-6 md:px-6"
              data-testid="assisted-application-offer-actions"
            >
              {!unifiedCheckout && error && <p role="alert" aria-live="assertive" className="text-sm leading-relaxed text-danger">{error}</p>}
              {pricePresentation}
              <p className="text-center text-xs font-medium leading-tight text-subtle">{t('jobBoard.assisted.priceNote')}</p>
              {unifiedCheckout && (
                <p className="text-center text-xs leading-snug text-subtle">
                  {t('jobBoard.assisted.noResponseGuarantee')}
                </p>
              )}
              {!unifiedCheckout && (
                <button
                  type="button"
                  onClick={() => { void onChoosePaid(); }}
                  disabled={paidLoading}
                  aria-busy={paidLoading}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-stripe bg-accent px-4 py-2 text-sm font-semibold text-on-accent shadow-stripe-sm transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
                  data-testid="assisted-application-offer-paid"
                >
                  {paidLoading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  {paidLoading ? t('jobBoard.assisted.paidLoading') : displayedPriceVariant === 'control'
                    ? t('jobBoard.assisted.paidCtaWithPrice', { price: currentPrice })
                    : t('jobBoard.assisted.paidCta')}
                </button>
              )}
              {!unifiedCheckout && promotion?.expiresAt && (
                <time
                  dateTime={promotion.expiresAt}
                  className="block text-center text-xs leading-snug text-subtle"
                  data-testid="assisted-application-countdown-disclosure"
                >
                  {new Intl.DateTimeFormat(priceLocale, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }).format(new Date(promotion.expiresAt))}
                </time>
              )}
              <a
                href={conciergeHref}
                className="flex min-h-[44px] items-center justify-center gap-2 rounded-stripe border border-accent/20 bg-accent-subtle/35 px-3 py-1.5 text-center text-xs font-semibold leading-snug text-accent transition-colors hover:bg-accent-subtle/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
              >
                {t('jobBoard.concierge.offerLink')}
                <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden="true" />
              </a>
              <button
                type="button"
                onClick={onChooseExternal}
                disabled={paidLoading && (!unifiedCheckout || Boolean(paymentWidget))}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-stripe px-3 py-1.5 text-sm font-semibold text-link underline decoration-link/40 underline-offset-4 transition-colors hover:bg-surface-raised hover:decoration-link focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
                data-testid="assisted-application-offer-external"
              >
                <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                {externalLabel ?? t('jobBoard.assisted.externalCta')}
              </button>
            </div>
          </section>

          {!unifiedCheckout && (
            <div
              className="order-2 min-w-0 space-y-2.5 md:col-start-1 md:row-start-1"
              data-testid="assisted-application-supporting-benefits"
            >
              {benefitsPanel}
            </div>
          )}

          <details className="order-4 border-t border-edge pt-2 text-xs leading-snug text-muted md:col-span-2">
            <summary className="cursor-pointer font-medium">{t('common.disclaimer')}</summary>
            <p className="mt-1">
              {t('jobBoard.assisted.disclaimer')} <AssistedApplicationLegalLinks />
            </p>
          </details>
          {showPasteLinkLine && <PasteLinkOfferLine price={currentPrice} className="order-5 md:col-span-2" />}
        </div>
        )}
      </div>
    </div>
  );

  return typeof document === 'undefined' ? modal : createPortal(modal, document.body);
}
