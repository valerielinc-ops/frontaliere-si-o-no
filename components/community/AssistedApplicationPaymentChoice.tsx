import type { ReactNode } from 'react';
import { useLocale, useTranslation } from '@/services/i18n';
import { ASSISTED_APPLICATION_PRICE_EUR_CENTS, type AssistedApplicationPriceVariant } from '@/services/assistedApplicationExperiment';
import { useAssistedApplicationPriceDisclosure } from '@/services/assistedApplicationPriceDisclosure';
import {
  ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
  type AssistedApplicationPaymentOption,
} from '@/services/assistedApplicationPaymentOptions';

/** The choice «when do you want to pay?»; absent (or `enabled: false`) leaves the offer as it was. */
export interface AssistedApplicationPaymentOptionsProps {
  enabled: boolean;
  disabled?: boolean;
  selected: AssistedApplicationPaymentOption;
  onSelect: (option: AssistedApplicationPaymentOption) => void;
  /** Pointer or focus on the second option: the card registration can be prepared before it is chosen. */
  onPrepare?: () => void;
  /** The second option cannot be taken now (two orders already wait to be sent): one line says why. */
  laterBlocked?: 'limit' | null;
}

export function useAssistedApplicationPaymentPrices(
  priceVariant: AssistedApplicationPriceVariant,
  priceExperimentActive: boolean,
  {
    payLaterShown = false,
    orderAmountCents,
    orderLaterAmountCents,
  }: {
    /** «Pay once it is sent» can be taken on this screen: without it there is no price to compare with. */
    payLaterShown?: boolean;
    /** The amounts of the order already open, when there is one: they win over today's prices. */
    orderAmountCents?: number;
    orderLaterAmountCents?: number;
  } = {},
) {
  const { t } = useTranslation();
  const [locale] = useLocale();
  const disclosed = useAssistedApplicationPriceDisclosure();
  const laterAmountCents = orderLaterAmountCents ?? ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS;
  // The crossed-out price is only ever the one the second option asks, on screen next to the first.
  const priceDisclosure = payLaterShown && disclosed?.referencePriceEurCents === laterAmountCents ? disclosed : null;
  const experimentOnScreen = priceExperimentActive && priceDisclosure !== null;
  const displayedPriceVariant = priceDisclosure && priceExperimentActive ? priceVariant : 'control';
  const priceLocale = ({ it: 'it-IT', en: 'en-IE', de: 'de-DE', fr: 'fr-FR' } as Record<string, string>)[locale]
    || locale;
  const formatPrice = (cents: number) => new Intl.NumberFormat(priceLocale, {
    style: 'currency',
    currency: 'EUR',
  }).format(cents / 100);
  const amountCents = orderAmountCents ?? ASSISTED_APPLICATION_PRICE_EUR_CENTS;
  const currentPrice = formatPrice(amountCents);
  const laterPrice = formatPrice(laterAmountCents);
  // «oggi 0 €», not «0,00 €»: zero has no cents to show.
  const todayZero = new Intl.NumberFormat(priceLocale, {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(0);
  const promotion = displayedPriceVariant !== 'control' ? priceDisclosure : null;
  let discountMessage: string | null = null;
  if (promotion && displayedPriceVariant === 'discount_percent') {
    const savingsRatio = 1 - amountCents / promotion.referencePriceEurCents;
    const amount = new Intl.NumberFormat(priceLocale, {
      style: 'percent',
      maximumFractionDigits: 0,
    }).format(savingsRatio);
    discountMessage = t('jobBoard.assisted.discount.percent', { amount });
  } else if (promotion && displayedPriceVariant === 'discount_savings') {
    const savingsAmount = formatPrice(promotion.referencePriceEurCents - amountCents);
    discountMessage = t('jobBoard.assisted.discount.savings', { amount: savingsAmount });
  }
  return { priceLocale, displayedPriceVariant, experimentOnScreen, amountCents, laterAmountCents, formatPrice, currentPrice, laterPrice, todayZero, promotion, discountMessage };
}

export default function AssistedApplicationPaymentChoice({
  selected: selectedOption,
  onSelect,
  onPrepare,
  laterBlocked,
  disabled,
  prices,
}: Omit<AssistedApplicationPaymentOptionsProps, 'enabled'> & {
  prices: ReturnType<typeof useAssistedApplicationPaymentPrices>;
}) {
  const { t } = useTranslation();
  const { displayedPriceVariant, formatPrice, currentPrice, laterPrice, todayZero, promotion, discountMessage } = prices;

  const optionCard = (
    option: AssistedApplicationPaymentOption,
    title: string,
    hint: string,
    right: ReactNode,
    optionDisabled = false,
  ) => {
    const checked = selectedOption === option;
    return (
      <label
        className={'flex min-h-[44px] items-start gap-3 rounded-stripe border px-3 py-3 transition-colors md:py-2.5 focus-within:ring-2 focus-within:ring-accent focus-within:ring-offset-2 '
          + (optionDisabled
            ? 'cursor-not-allowed border-edge bg-surface-alt opacity-70'
            : checked
              ? 'cursor-pointer border-accent bg-accent-subtle/40'
              : 'cursor-pointer border-edge bg-surface hover:border-accent/40')}
        onPointerEnter={option === 'on_submission' && !optionDisabled && !disabled ? onPrepare : undefined}
        onFocus={option === 'on_submission' && !optionDisabled && !disabled ? onPrepare : undefined}
        data-testid={`assisted-application-option-${option}`}
      >
        <input
          type="radio"
          name="assisted-application-payment-option"
          value={option}
          checked={checked}
          disabled={optionDisabled}
          onChange={() => onSelect(option)}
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

  return (
    <fieldset disabled={disabled} className="order-2 min-w-0 space-y-2 border-0 p-0" data-testid="assisted-application-payment-options">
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
      ), laterBlocked === 'limit')}
      {laterBlocked && (
        <p className="text-xs leading-snug text-subtle" data-testid="assisted-application-option-limit">
          {t('jobBoard.assisted.payLater.limit')}
        </p>
      )}
    </fieldset>
  );
}
