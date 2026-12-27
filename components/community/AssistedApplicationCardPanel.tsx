import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CreditCard, Loader2 } from 'lucide-react';
import { useTranslation, type Locale } from '@/services/i18n';
import SumUpPaymentWidget from '@/components/community/SumUpPaymentWidget';
import { AssistedApplicationActionSlotContext } from '@/components/community/assistedApplicationActionSlot';
import {
  ASSISTED_APPLICATION_PRICE_EUR_CENTS,
  getAssistedApplicationSumUpResponseReason,
} from '@/services/assistedApplicationExperiment';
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
  /** The selected card form is ready (SumUp `onLoad`). */
  onReady?: (option: AssistedApplicationPaymentOption) => void;
  onSubmitStart?: () => void;
  onClose: () => void;
  onRetry?: () => void;
  /** An order-level message (checkout refused, payment failed). */
  error?: string | null;
  /** The payment went through or a redirect is under way: the button stays off. */
  busy?: boolean;
  /** The form of this option could not be prepared. */
  prepareFailed?: boolean;
  /** What the immediate-payment checkout on screen asks; today's price until the server says. */
  amountCents?: number;
  /** What the card registration on screen authorizes; today's price until the server says. */
  laterAmountCents?: number;
}

// Height of the compact SumUp form (~297 px plus the frame): the page does not jump when it appears.
const OPTION_HEIGHT_CLASS = 'min-h-[340px]';

/**
 * One card form at a time, with our own pay button: «Paga 3,99 €» for the immediate payment,
 * «Ordina con obbligo di pagare» for the registration of a card charged only after the application is sent.
 * The button is drawn in the offer's fixed bottom bar (always on screen) when there is one, else under the form.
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
  amountCents = ASSISTED_APPLICATION_PRICE_EUR_CENTS,
  laterAmountCents = ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
}: AssistedApplicationCardPanelProps) {
  const { t } = useTranslation();
  const submitNowRef = useRef<(() => void) | null>(null);
  const submitRegisterRef = useRef<(() => void) | null>(null);
  const submittingRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const responseTimeoutRef = useRef<number | null>(null);
  const actionSlot = useContext(AssistedApplicationActionSlotContext);
  const [loadedForms, setLoadedForms] = useState<Record<AssistedApplicationPaymentOption, string | null>>({ now: null, on_submission: null });
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const loaded = Boolean(checkoutId) && loadedForms[option] === checkoutId;
  const registering = option === 'on_submission';
  const formatAmount = (cents: number) => new Intl.NumberFormat(({ it: 'it-IT', en: 'en-IE', de: 'de-DE', fr: 'fr-FR' } as Record<string, string>)[locale] || locale, {
    style: 'currency',
    currency: 'EUR',
  }).format(cents / 100);
  const payAmount = formatAmount(amountCents);
  const laterAmount = formatAmount(laterAmountCents);

  const clearResponseTimeout = useCallback(() => {
    if (responseTimeoutRef.current === null) return;
    window.clearTimeout(responseTimeoutRef.current);
    responseTimeoutRef.current = null;
  }, []);

  const startResponseTimeout = useCallback(() => {
    clearResponseTimeout();
    responseTimeoutRef.current = window.setTimeout(() => {
      responseTimeoutRef.current = null;
      if (!submittingRef.current) return;
      submittingRef.current = false;
      setSubmitting(false);
      setLocalError(t('jobBoard.assisted.card.errorNoResponse'));
      onResponse('timeout', { reason: 'no_response' });
    }, 60_000);
  }, [clearResponseTimeout, onResponse, t]);

  // Switching payment options remounts SumUp; its old onLoad cannot make the new form ready.
  useEffect(() => {
    clearResponseTimeout();
    submittingRef.current = false;
    setSubmitting(false);
    setLocalError(null);
    setLoadedForms({ now: null, on_submission: null });
  }, [checkoutId, clearResponseTimeout, option]);

  useEffect(() => () => clearResponseTimeout(), [clearResponseTimeout]);

  // The fields SumUp marks in red are brought into view (the button sits in the bar, away from them).
  const showForm = () => {
    rootRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  };

  const handleResponse = useCallback((type: string, body: unknown) => {
    if (type === 'invalid') {
      clearResponseTimeout();
      submittingRef.current = false;
      setSubmitting(false);
      const reason = getAssistedApplicationSumUpResponseReason(body);
      setLocalError(t(reason === 'payment_cancelled'
        ? 'jobBoard.assisted.card.errorCancelled'
        : reason === 'no_payment_method'
          ? 'jobBoard.assisted.card.errorChooseMethod'
          : registering ? 'jobBoard.assisted.card.errorInvalidRegister' : 'jobBoard.assisted.card.errorInvalidPay'));
      showForm();
    } else if (type === 'auth-screen') {
      // The bank's 3-D Secure step opens inside the form: show it (the bar would otherwise hide its button).
      // Give the challenge its own full response window; a silent provider must still release the button.
      startResponseTimeout();
      showForm();
    } else if (type === 'fail' || type === 'error') {
      clearResponseTimeout();
      submittingRef.current = false;
      setSubmitting(false);
      if (getAssistedApplicationSumUpResponseReason(body) === 'payment_cancelled') {
        setLocalError(t('jobBoard.assisted.card.errorCancelled'));
      }
    } else if (type === 'success') {
      clearResponseTimeout();
    }
    onResponse(type, body);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearResponseTimeout, onResponse, registering, startResponseTimeout, t]);

  const markLoaded = useCallback((formOption: AssistedApplicationPaymentOption, formCheckoutId: string) => {
    setLoadedForms((previous) => (previous[formOption] === formCheckoutId ? previous : { ...previous, [formOption]: formCheckoutId }));
    onReady?.(formOption);
  }, [onReady]);

  const submit = () => {
    // One press at a time: the ref answers before React re-renders the disabled button.
    const submitForm = (registering ? submitRegisterRef : submitNowRef).current;
    if (submittingRef.current || busy || !loaded || !submitForm) return;
    submittingRef.current = true;
    setSubmitting(true);
    setLocalError(null);
    onSubmitStart?.();
    startResponseTimeout();
    submitForm();
    showForm();
  };

  const message = localError || error;
  const waiting = submitting || busy;
  const heading = t(registering ? 'jobBoard.assisted.card.registerTitle' : 'jobBoard.assisted.card.payTitle');

  const ctaLabel = registering
    ? t('jobBoard.assisted.card.registerCta')
    : t('jobBoard.assisted.card.payCta', { amount: payAmount });
  const payButton = (
    <button
      type="button"
      onClick={submit}
      disabled={!checkoutId || !loaded || waiting}
      aria-busy={waiting || (Boolean(checkoutId) && !loaded)}
      className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-stripe bg-accent px-4 py-2 text-base font-semibold text-on-accent shadow-stripe-sm transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
      data-testid="assisted-application-card-submit"
    >
      {(waiting || !loaded) && !prepareFailed && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
      {waiting
        ? t('jobBoard.assisted.card.processing')
        : !loaded && !prepareFailed
          ? t('jobBoard.assisted.card.preparing')
          : ctaLabel}
    </button>
  );
  // In the bar when the offer has one; otherwise right under the form.
  const noteText = registering
    ? t('jobBoard.assisted.card.registerNote', { amount: laterAmount })
    : t('jobBoard.assisted.card.payNote');
  // On a desktop the note under the form can fall below the fold; there it also sits above the button in the bar.
  const placedButton = actionSlot
    ? createPortal(
      <>
        {message && (
          <div
            role="alert"
            aria-live="assertive"
            className="mb-2 flex items-start gap-2 rounded-stripe border border-danger/20 bg-danger-subtle px-3 py-2 text-sm leading-snug text-danger"
            data-testid="assisted-application-card-error"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <p>{message}</p>
          </div>
        )}
        <p className="mb-1.5 hidden text-center text-xs leading-snug text-subtle md:block" data-testid="assisted-application-card-note-bar">{noteText}</p>
        {payButton}
      </>,
      actionSlot,
    )
    : null;

  const note = (
    <p className={'mt-2 text-xs leading-snug text-subtle' + (actionSlot ? ' md:hidden' : '')} data-testid="assisted-application-card-note">
      {noteText}
    </p>
  );

  const form = (formOption: AssistedApplicationPaymentOption) => {
    if (formOption !== option || !checkoutId) return null;
    const id = checkoutId;
    const formRegistering = formOption === 'on_submission';
    const formHeading = t(formRegistering ? 'jobBoard.assisted.card.registerTitle' : 'jobBoard.assisted.card.payTitle');
    return (
      <div
        key={formOption}
        data-testid={`assisted-application-card-form-${formOption}`}
        data-visible="true"
      >
        <SumUpPaymentWidget
          key={`${formOption}:${id}`}
          checkoutId={id}
          locale={locale}
          mode={formRegistering ? 'register' : 'pay'}
          embedded
          compact
          submitRef={formRegistering ? submitRegisterRef : submitNowRef}
          heading={formHeading}
          amountCents={formRegistering ? undefined : amountCents}
          onResponse={handleResponse}
          onError={onError}
          onReady={() => markLoaded(formOption, id)}
          onClose={onClose}
          busy={waiting}
          footer={(
            <div className="mt-3">
              {message && !actionSlot && (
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
              {actionSlot ? null : payButton}
              {note}
            </div>
          )}
        />
      </div>
    );
  };

  const skeleton = !checkoutId ? (
    <>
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
    </>
  ) : null;

  // Only the selected form is mounted, so SumUp's fixed card-field selectors cannot land on a hidden checkout.
  return (
    <div
      ref={rootRef}
      className={checkoutId ? undefined : `w-full min-w-0 rounded-stripe border border-edge bg-surface-alt p-2 sm:p-3 ${OPTION_HEIGHT_CLASS}`}
      data-testid="assisted-application-card-panel"
      data-option={option}
    >
      {skeleton}
      {form('now')}
      {form('on_submission')}
      {placedButton}
    </div>
  );
}
