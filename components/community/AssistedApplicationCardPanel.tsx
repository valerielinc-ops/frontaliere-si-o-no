import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CreditCard, Loader2 } from 'lucide-react';
import { useTranslation, type Locale } from '@/services/i18n';
import SumUpPaymentWidget from '@/components/community/SumUpPaymentWidget';
import { ASSISTED_APPLICATION_PRICE_EUR_CENTS } from '@/services/assistedApplicationExperiment';
import {
  ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
  type AssistedApplicationPaymentOption,
} from '@/services/assistedApplicationPaymentOptions';

export interface AssistedApplicationCardPanelProps {
  option: AssistedApplicationPaymentOption;
  /** Checkout of the chosen option; null while the card registration is still being prepared. */
  checkoutId: string | null;
  locale: Locale;
  onResponse: (type: string, body: unknown) => void;
  onError: (error: unknown) => void;
  onReady?: () => void;
  onSubmitStart?: () => void;
  onClose: () => void;
  onRetry?: () => void;
  /** An order-level message (checkout refused, payment failed). */
  error?: string | null;
  /** The payment went through or a redirect is under way: the button stays off. */
  busy?: boolean;
  /** The form of this option could not be prepared. */
  prepareFailed?: boolean;
}

const OPTION_HEIGHT_CLASS = 'min-h-[594px] min-[390px]:min-h-[496px]';

/**
 * One card form at a time, with our own pay button under it: «Paga 2,99 €» for the immediate payment,
 * «Ordina con obbligo di pagare» for the registration of a card charged only after the application is sent.
 */
export default function AssistedApplicationCardPanel({
  option,
  checkoutId,
  locale,
  onResponse,
  onError,
  onReady,
  onSubmitStart,
  onClose,
  onRetry,
  error = null,
  busy = false,
  prepareFailed = false,
}: AssistedApplicationCardPanelProps) {
  const { t } = useTranslation();
  const submitRef = useRef<(() => void) | null>(null);
  const submittingRef = useRef(false);
  const [loaded, setLoaded] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const registering = option === 'on_submission';
  const formatAmount = (cents: number) => new Intl.NumberFormat(({ it: 'it-IT', en: 'en-IE', de: 'de-DE', fr: 'fr-FR' } as Record<string, string>)[locale] || locale, {
    style: 'currency',
    currency: 'EUR',
  }).format(cents / 100);
  const payAmount = formatAmount(ASSISTED_APPLICATION_PRICE_EUR_CENTS);
  const laterAmount = formatAmount(ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS);

  // A form of another option or checkout starts clean.
  useEffect(() => {
    submittingRef.current = false;
    setSubmitting(false);
    setLoaded(false);
    setLocalError(null);
  }, [checkoutId, option]);

  const handleResponse = useCallback((type: string, body: unknown) => {
    if (type === 'invalid') {
      submittingRef.current = false;
      setSubmitting(false);
      setLocalError(t(registering ? 'jobBoard.assisted.card.errorInvalidRegister' : 'jobBoard.assisted.card.errorInvalidPay'));
    } else if (type === 'fail' || type === 'error') {
      submittingRef.current = false;
      setSubmitting(false);
    }
    onResponse(type, body);
  }, [onResponse, registering, t]);

  const handleReady = useCallback(() => {
    setLoaded(true);
    onReady?.();
  }, [onReady]);

  const submit = () => {
    // One press at a time: the ref answers before React re-renders the disabled button.
    if (submittingRef.current || busy || !loaded || !submitRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setLocalError(null);
    onSubmitStart?.();
    submitRef.current();
  };

  const message = localError || error;
  const waiting = submitting || busy;
  const heading = t(registering ? 'jobBoard.assisted.card.registerTitle' : 'jobBoard.assisted.card.payTitle');

  if (!checkoutId) {
    return (
      <div
        className={`w-full min-w-0 rounded-stripe border border-edge bg-surface-alt p-2 sm:p-3 ${OPTION_HEIGHT_CLASS}`}
        data-testid="assisted-application-card-panel"
        data-option={option}
      >
        <div className="mb-2 flex min-w-0 items-center gap-2">
          <CreditCard className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <h3 className="font-display text-sm font-semibold text-heading">{heading}</h3>
          <span className="ml-auto text-xs font-medium text-subtle">SumUp</span>
        </div>
        {prepareFailed ? (
          <div className="space-y-2 rounded-stripe border border-danger/20 bg-danger-subtle px-3 py-3">
            <p role="alert" aria-live="assertive" className="text-sm leading-relaxed text-danger">{t('jobBoard.assisted.checkoutError')}</p>
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-stripe bg-accent px-4 py-2 text-sm font-semibold text-on-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
              >
                {t('jobBoard.assisted.checkoutRetry')}
              </button>
            )}
          </div>
        ) : (
          <div role="status" aria-live="polite" className="space-y-3 rounded-stripe bg-surface p-3" aria-busy="true">
            <span className="sr-only">{t('jobBoard.assisted.paidLoading')}</span>
            <div className="h-4 w-32 animate-pulse rounded bg-surface-raised motion-reduce:animate-none" aria-hidden="true" />
            <div className="h-11 w-full animate-pulse rounded-stripe bg-surface-raised motion-reduce:animate-none" aria-hidden="true" />
            <div className="h-11 w-full animate-pulse rounded-stripe bg-surface-raised motion-reduce:animate-none" aria-hidden="true" />
          </div>
        )}
      </div>
    );
  }

  return (
    <div data-testid="assisted-application-card-panel" data-option={option}>
      <SumUpPaymentWidget
        key={`${option}:${checkoutId}`}
        checkoutId={checkoutId}
        locale={locale}
        mode={registering ? 'register' : 'pay'}
        embedded
        submitRef={submitRef}
        heading={heading}
        onResponse={handleResponse}
        onError={onError}
        onReady={handleReady}
        onClose={onClose}
        busy={waiting}
        footer={(
          <div className="mt-3">
            {message && (
              <div
                role="alert"
                aria-live="assertive"
                className="mb-3 flex items-start gap-2 rounded-stripe border border-danger/20 bg-danger-subtle px-3 py-2.5 text-sm leading-relaxed text-danger"
                data-testid="assisted-application-card-error"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <p>{message}</p>
              </div>
            )}
            <button
              type="button"
              onClick={submit}
              disabled={!loaded || waiting}
              aria-busy={waiting}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-stripe bg-accent px-4 py-2 text-sm font-semibold text-on-accent shadow-stripe-sm transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
              data-testid="assisted-application-card-submit"
            >
              {waiting && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
              {waiting
                ? t('jobBoard.assisted.card.processing')
                : registering
                  ? t('jobBoard.assisted.card.registerCta')
                  : t('jobBoard.assisted.card.payCta', { amount: payAmount })}
            </button>
            <p className="mt-2 text-xs leading-snug text-subtle">
              {registering
                ? t('jobBoard.assisted.card.registerNote', { amount: laterAmount })
                : t('jobBoard.assisted.card.payNote')}
            </p>
          </div>
        )}
      />
    </div>
  );
}
