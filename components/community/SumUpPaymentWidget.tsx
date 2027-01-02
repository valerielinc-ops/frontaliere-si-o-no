import { useEffect, useId, useRef, useState, type MouseEvent, type MutableRefObject, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CreditCard, Loader2, ShieldCheck, X } from 'lucide-react';
import { useTranslation, type Locale } from '@/services/i18n';
import { ASSISTED_APPLICATION_PRICE_EUR_CENTS } from '@/services/assistedApplicationExperiment';
import { isSumUpPaymentRefused } from '@/services/sumUpPaymentResponse';
import { loadSumUpPaymentWidgetResources } from '@/services/sumUpPaymentWidgetResources';
const SUMUP_LOCALE: Record<Locale, string> = {
  it: 'it-CH',
  en: 'en-GB',
  de: 'de-CH',
  fr: 'fr-CH',
};

interface SumUpMountOptions {
  id: string;
  checkoutId: string;
  amount: string;
  currency: 'EUR';
  locale: string;
  country: 'CH';
  showFooter: boolean;
  /** The page has its own pay button: SumUp's is hidden and the instance gets `submit()`. */
  showSubmitButton?: boolean;
  /** Present in the library, not documented: registers the card without SumUp's «save for future payments» switch. */
  implicitCardConsent?: boolean;
  googlePay?: {
    merchantId: string;
    merchantName: string;
  };
  onResponse: (type: string, body: unknown) => void;
  onLoad?: () => void;
}

interface SumUpCardInstance {
  unmount?: () => void;
  submit?: () => void;
}

interface SumUpCardApi {
  mount: (options: SumUpMountOptions) => SumUpCardInstance;
}

declare global {
  interface Window {
    SumUpCard?: SumUpCardApi;
  }
}

export interface SumUpPaymentWidgetProps {
  checkoutId: string;
  locale: Locale;
  onResponse: (type: string, body: unknown) => void;
  onError: (error: unknown) => void;
  onClose: () => void;
  amountCents?: number;
  title?: string;
  error?: string | null;
  busy?: boolean;
  embedded?: boolean;
  onRetry?: () => void;
  /** The card form is on screen (SumUp `onLoad`). */
  onReady?: () => void;
  /**
   * `register`: a 0 € checkout that only saves the card (no Google Pay, no «save for future payments» switch).
   * Default `pay`.
   */
  mode?: 'pay' | 'register';
  /**
   * The caller draws its own pay button: SumUp's button and footer are hidden and `submit` here calls the
   * form's `submit()`. Used by the two-option offer; the error, retry and loading lines are then the caller's.
   */
  submitRef?: MutableRefObject<(() => void) | null>;
  /** Title of the embedded frame; default «Choose a payment method». */
  heading?: string;
  /** Rendered under the card form of an embedded form with its own pay button (button, notes, errors). */
  footer?: ReactNode;
  /**
   * Shortens SumUp's card form (one row for expiry and security code, no second title) with the `.sumup-compact`
   * rules in index.css. If SumUp renames its markers the rules match nothing and the form stays as SumUp draws it.
   */
  compact?: boolean;
}

// Heights SumUp's form took on a phone when measured (17-12-2026): the skeleton holds the same height so the
// page does not jump when the form appears (594 px up to 389 px of width, 496 px above; 300 px compact, 208 px compact from `lg`).
const OWN_SUBMIT_FORM_HEIGHT_CLASS = 'min-h-[594px] min-[390px]:min-h-[496px]';
const COMPACT_FORM_HEIGHT_CLASS = 'min-h-[300px] lg:min-h-[208px]';

export function SumUpPaymentSheet({
  title,
  formattedAmount,
  onClose,
  busy = false,
  loading = false,
  children,
}: {
  title?: string;
  formattedAmount?: string;
  onClose: () => void;
  busy?: boolean;
  loading?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId();
  const titleId = `${id}-title`;
  const descriptionId = `${id}-description`;

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [busy, onClose]);

  const handleBackdropMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (!busy && event.target === event.currentTarget) onClose();
  };

  const sheet = (
    <div
      className="fixed inset-0 z-[1000] flex min-h-[100dvh] items-end justify-center overflow-y-auto bg-black/55 px-0 py-0 backdrop-blur-sm sm:items-center sm:px-4 sm:py-6"
      onMouseDown={handleBackdropMouseDown}
      data-testid={formattedAmount ? 'sumup-payment-widget' : 'sumup-payment-sheet'}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={formattedAmount ? descriptionId : undefined}
        aria-busy={loading || busy}
        className="relative flex max-h-[min(760px,calc(100dvh-1rem))] w-full max-w-lg flex-col overflow-hidden rounded-t-xl border border-edge bg-surface shadow-stripe-lg sm:max-h-[calc(100dvh-3rem)] sm:rounded-stripe"
      >
        <header className="shrink-0 border-b border-edge bg-surface px-4 pb-4 pt-4 sm:px-6 sm:pb-5 sm:pt-5">
          <div className="flex items-start justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-stripe bg-accent-subtle text-accent">
                <CreditCard className="h-5 w-5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h2 id={titleId} className="font-display text-lg font-semibold text-heading sm:text-xl">
                  {title || t('jobBoard.assisted.title')}
                </h2>
                <p className="mt-1 text-sm text-subtle">SumUp</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-stripe text-muted transition-colors hover:bg-surface-raised hover:text-heading focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
              aria-label={t('common.close')}
              data-testid="sumup-payment-widget-close"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          {formattedAmount && (
            <div
              id={descriptionId}
              className="mt-4 flex items-center justify-between gap-4 rounded-stripe border border-accent/20 bg-accent-subtle/50 px-3 py-3"
            >
              <span className="text-sm font-medium text-subtle">{t('jobBoard.assisted.priceNote')}</span>
              <span className="shrink-0 text-lg font-semibold tabular-nums text-heading">{formattedAmount}</span>
            </div>
          )}
        </header>
        <div className={'min-h-0 flex-1 overflow-y-auto px-4 pb-5 pt-4 sm:px-6 sm:pb-6'
          + (formattedAmount ? '' : ' min-w-0 space-y-3 overscroll-contain')}>
          {children}
        </div>
      </div>
    </div>
  );

  return typeof document === 'undefined' ? sheet : createPortal(sheet, document.body);
}

/**
 * Embedded SumUp payment form shared by assisted applications and concierge.
 *
 * The checkout status is still confirmed by the SumUp webhook on the server;
 * the widget callback only controls the client's return to the order page.
 */
export default function SumUpPaymentWidget({
  checkoutId,
  locale,
  onResponse,
  onError,
  onClose,
  amountCents = ASSISTED_APPLICATION_PRICE_EUR_CENTS,
  title,
  error = null,
  busy = false,
  embedded = false,
  onRetry,
  onReady,
  mode = 'pay',
  submitRef,
  heading,
  footer,
  compact = false,
}: SumUpPaymentWidgetProps) {
  const ownSubmit = Boolean(embedded && submitRef);
  const { t } = useTranslation();
  const generatedId = useId();
  const containerId = `sumup-card-${generatedId.replace(/:/g, '')}`;
  const responseRef = useRef(onResponse);
  const errorRef = useRef(onError);
  const readyRef = useRef(onReady);
  const [sdkLoading, setSdkLoading] = useState(true);
  const formattedAmount = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2,
  }).format(amountCents / 100);

  useEffect(() => {
    responseRef.current = onResponse;
  }, [onResponse]);

  useEffect(() => {
    errorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    readyRef.current = onReady;
  }, [onReady]);

  useEffect(() => {
    let cancelled = false;
    let card: SumUpCardInstance | null = null;
    setSdkLoading(true);
    if (submitRef) submitRef.current = null;

    void loadSumUpPaymentWidgetResources()
      .then(({ googlePay }) => {
        if (cancelled) return;
        const sumUpCard = window.SumUpCard;
        if (!sumUpCard) throw new Error('sumup_sdk_unavailable');
        card = sumUpCard.mount({
          id: containerId,
          checkoutId,
          amount: (mode === 'register' ? 0 : amountCents / 100).toFixed(2),
          currency: 'EUR',
          locale: SUMUP_LOCALE[locale],
          country: 'CH',
          showFooter: !ownSubmit,
          ...(ownSubmit ? { showSubmitButton: false } : {}),
          ...(mode === 'register' ? { implicitCardConsent: true } : {}),
          // Saving a card is not a payment: no Google Pay on the registration.
          // With the page's own pay button it is offered too: like Apple Pay, SumUp draws it inside the form and it
          // pays without passing through that button, so the caller locks its button on the wallet's first answer.
          ...(googlePay && mode === 'pay' ? { googlePay } : {}),
          onResponse: (type, body) => {
            if (!cancelled) responseRef.current(isSumUpPaymentRefused(type, body) ? 'fail' : type, body);
          },
          onLoad: () => {
            if (cancelled) return;
            setSdkLoading(false);
            readyRef.current?.();
          },
        });
        if (submitRef) submitRef.current = () => { card?.submit?.(); };
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setSdkLoading(false);
          errorRef.current(error);
        }
      });

    return () => {
      cancelled = true;
      if (submitRef) submitRef.current = null;
      card?.unmount?.();
    };
  }, [amountCents, checkoutId, containerId, locale, mode, ownSubmit, submitRef]);

  const form = (
    <>
    <div className={ownSubmit
      ? 'overflow-hidden rounded-stripe bg-surface'
      : embedded ? 'rounded-stripe border border-edge bg-surface p-2.5 sm:p-3' : 'rounded-stripe border border-edge bg-surface-alt p-3 sm:p-4'}
    >
      <div className={ownSubmit ? `relative ${sdkLoading ? (compact ? COMPACT_FORM_HEIGHT_CLASS : OWN_SUBMIT_FORM_HEIGHT_CLASS) : ''}` : 'relative min-h-[240px]'} aria-busy={sdkLoading}>
        {sdkLoading && (
          <div
            className="absolute inset-0 space-y-3 rounded-stripe bg-surface-alt p-3"
            aria-hidden="true"
          >
            <div className="h-4 w-32 animate-pulse rounded bg-surface-raised motion-reduce:animate-none" />
            <div className="h-11 w-full animate-pulse rounded-stripe bg-surface-raised motion-reduce:animate-none" />
            <div className="h-11 w-full animate-pulse rounded-stripe bg-surface-raised motion-reduce:animate-none" />
            <div className="ml-auto h-11 w-28 animate-pulse rounded-stripe bg-surface-raised motion-reduce:animate-none" />
          </div>
        )}
        <div
          id={containerId}
          className={(compact ? 'sumup-compact ' : '') + (ownSubmit
            ? (sdkLoading ? 'opacity-0' : 'opacity-100 transition-opacity duration-200')
            : sdkLoading ? 'min-h-[240px] opacity-0' : 'min-h-[240px] opacity-100 transition-opacity duration-200')}
        />
      </div>
    </div>

    {ownSubmit && footer}

    {!ownSubmit && error && (
      <div
        role="alert"
        aria-live="assertive"
        className="mt-4 flex items-start gap-3 rounded-stripe border border-danger/20 bg-danger-subtle px-3 py-3 text-sm leading-relaxed text-danger"
      >
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p>{error}</p>
      </div>
    )}

    {!ownSubmit && error && onRetry && (
      <button
        type="button"
        onClick={onRetry}
        disabled={busy}
        className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-stripe bg-accent px-4 py-2 text-sm font-semibold text-on-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {t('jobBoard.assisted.checkoutRetry')}
      </button>
    )}

    {!ownSubmit && (sdkLoading || busy) && (
      <p role="status" aria-live="polite" className="mt-4 flex items-center justify-center gap-2 rounded-stripe bg-accent-subtle/40 px-3 py-2.5 text-sm text-subtle">
        <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {t('jobBoard.assisted.paidLoading')}
      </p>
    )}

    {!ownSubmit && <div className="mt-3 flex items-start gap-2 border-t border-edge pt-3 text-xs leading-relaxed text-muted">
      <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
      <p>
        <span className="font-semibold text-subtle">SumUp</span>
        {' · '}
        {t('jobBoard.assisted.priceNote')}
      </p>
    </div>}
    </>
  );

  if (!embedded) {
    return (
      <SumUpPaymentSheet title={title} formattedAmount={formattedAmount} onClose={onClose} busy={busy} loading={sdkLoading}>
        {form}
      </SumUpPaymentSheet>
    );
  }

  return (
    <div className="w-full min-w-0" data-testid="sumup-payment-widget">
      <div aria-busy={sdkLoading || busy} className="w-full min-w-0 rounded-stripe border border-edge bg-surface-alt p-2 sm:p-3">
        <header className="mb-2 flex min-w-0 items-center gap-2">
          <CreditCard className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <h3 className="font-display text-sm font-semibold text-heading">{heading || t('jobBoard.assisted.paymentMethods')}</h3>
          <span className="ml-auto text-xs font-medium text-subtle">SumUp</span>
        </header>
        <div className="min-h-0">{form}</div>
      </div>
    </div>
  );
}
