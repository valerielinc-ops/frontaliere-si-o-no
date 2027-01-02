import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CreditCard, Loader2 } from 'lucide-react';
import { useTranslation, type Locale } from '@/services/i18n';
import SumUpPaymentWidget from '@/components/community/SumUpPaymentWidget';
import { AssistedApplicationActionSlotContext } from '@/components/community/assistedApplicationActionSlot';
import {
  ASSISTED_APPLICATION_PRICE_EUR_CENTS,
  getAssistedApplicationSumUpResponseReason,
} from '@/services/assistedApplicationExperiment';
import { isSumUpPaymentRefused } from '@/services/sumUpPaymentResponse';
import {
  ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
  type AssistedApplicationPaymentOption,
} from '@/services/assistedApplicationPaymentOptions';

export interface AssistedApplicationCardPanelProps {
  option: AssistedApplicationPaymentOption;
  /** Checkout of the chosen option; null while the card registration is still being prepared. */
  checkoutId: string | null;
  locale: Locale;
  onResponse: (type: string, body: unknown, context?: AssistedApplicationCardWidgetContext) => void;
  onError: (error: unknown, context?: AssistedApplicationCardWidgetContext) => void;
  /** The selected card form is ready (SumUp `onLoad`). */
  onReady?: (option: AssistedApplicationPaymentOption) => void;
  /** Check the existing order after a widget response is missing; never submits a new payment. */
  onCheckPayment?: () => void;
  paymentCheckStatus?: 'idle' | 'checking' | 'pending';
  /** Remount the same checkout only after the backend confirms that it is retryable. */
  widgetResetKey?: number;
  onSubmitStart?: (context?: AssistedApplicationCardWidgetContext) => boolean | void | Promise<boolean | void>;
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

export interface AssistedApplicationCardWidgetContext {
  option: AssistedApplicationPaymentOption;
  checkoutId: string;
  widgetResetKey: number;
  /** Native validation for a submit whose exact server marker was acknowledged. */
  markedAttemptInvalid?: boolean;
  /**
   * An `invalid` while no payment ever left this form (a wallet sheet closed, no method chosen): no press of our
   * button is waiting for its outcome, no marker was recorded, and SumUp never answered `sent`, `auth-screen`,
   * `fail` or `error`. Nothing to verify on the server.
   */
  noPaymentAttempt?: boolean;
  /** Direct SumUp widgets use the order's immediate-payment checkout regardless of the optional later-payment choice. */
  directPayment?: boolean;
}

// Height of the compact SumUp form with its frame: the page does not jump when it appears. From `lg` the form is
// a row shorter (see `.sumup-compact` in index.css).
const OPTION_HEIGHT_CLASS = 'min-h-[340px] lg:min-h-[260px]';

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
  onCheckPayment,
  paymentCheckStatus = 'idle',
  widgetResetKey = 0,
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
  const mountedRef = useRef(true);
  const previousWidgetResetKeyRef = useRef(widgetResetKey);
  const widgetContextKey = `${option}:${checkoutId || ''}:${widgetResetKey}`;
  const activeWidgetContextKeyRef = useRef(widgetContextKey);
  const confirmedMarkerContextKeyRef = useRef<string | null>(null);
  const invalidRetryContextKeyRef = useRef<string | null>(null);
  const nativeSubmitPendingContextKeyRef = useRef<string | null>(null);
  const authChallengeContextKeyRef = useRef<string | null>(null);
  // A payment may be on its way from this form: our button was pressed, or SumUp answered for a wallet (Apple Pay,
  // Google Pay), whose button never passes through ours. Only a definitive `invalid` clears it.
  const paymentAttemptContextKeyRef = useRef<string | null>(null);
  // The last payment was refused: once the order is free again the new form says so, until the next attempt.
  const refusedRef = useRef(false);
  const [refusedContextKey, setRefusedContextKey] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (activeWidgetContextKeyRef.current !== widgetContextKey) {
      // The acknowledgement belongs to this mounted option/checkout/widget context only.
      confirmedMarkerContextKeyRef.current = null;
      invalidRetryContextKeyRef.current = null;
      nativeSubmitPendingContextKeyRef.current = null;
      authChallengeContextKeyRef.current = null;
      paymentAttemptContextKeyRef.current = null;
    }
    activeWidgetContextKeyRef.current = widgetContextKey;
  }, [widgetContextKey]);
  const actionSlot = useContext(AssistedApplicationActionSlotContext);
  const [loadedForms, setLoadedForms] = useState<Record<AssistedApplicationPaymentOption, string | null>>({ now: null, on_submission: null });
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [paymentCheckRequired, setPaymentCheckRequired] = useState(false);
  const [paymentCheckAvailable, setPaymentCheckAvailable] = useState(false);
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

  // No answer within a minute: the outcome is unknown and the button stays locked until the order is checked.
  const startResponseTimeout = useCallback(() => {
    clearResponseTimeout();
    responseTimeoutRef.current = window.setTimeout(() => {
      responseTimeoutRef.current = null;
      if (!submittingRef.current) return;
      nativeSubmitPendingContextKeyRef.current = null;
      invalidRetryContextKeyRef.current = null;
      setPaymentCheckRequired(true);
      setPaymentCheckAvailable(true);
      onResponse('timeout', { reason: 'no_response' }, { option, checkoutId: checkoutId || '', widgetResetKey });
    }, 60_000);
  }, [checkoutId, clearResponseTimeout, onResponse, option, widgetResetKey]);

  // A confirmed recovery reset remounts the widget. An option change or remount during an uncertain
  // submission keeps the lock until the backend confirms a retryable checkout.
  useEffect(() => {
    const confirmedReset = previousWidgetResetKeyRef.current !== widgetResetKey;
    previousWidgetResetKeyRef.current = widgetResetKey;
    if (paymentCheckStatus === 'pending' && invalidRetryContextKeyRef.current !== widgetContextKey) {
      setPaymentCheckAvailable(true);
    }
    if (!confirmedReset && (paymentCheckStatus !== 'idle' || submittingRef.current || paymentCheckRequired)) return;
    if (confirmedReset) {
      setRefusedContextKey(refusedRef.current ? widgetContextKey : null);
      refusedRef.current = false;
    }
    clearResponseTimeout();
    submittingRef.current = false;
    setSubmitting(false);
    setLocalError(null);
    setPaymentCheckRequired(false);
    setPaymentCheckAvailable(false);
  }, [checkoutId, clearResponseTimeout, option, paymentCheckRequired, paymentCheckStatus, widgetContextKey, widgetResetKey]);

  useEffect(() => {
    setLoadedForms({ now: null, on_submission: null });
  }, [checkoutId, option, widgetResetKey]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearResponseTimeout();
    };
  }, [clearResponseTimeout]);

  // The fields SumUp marks in red are brought into view (the button sits in the bar, away from them).
  const showForm = () => {
    rootRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  };

  const handleResponse = useCallback((type: string, body: unknown) => {
    if (activeWidgetContextKeyRef.current !== widgetContextKey) return;
    let markedAttemptInvalid = false;
    let noPaymentAttempt = false;
    if (type === 'sent' || type === 'auth-screen' || type === 'success') {
      // A wallet pays without our button: its first answer starts the lock that a press starts on its own, and
      // ends the retry a previous invalid had allowed.
      const startedByWallet = paymentAttemptContextKeyRef.current !== widgetContextKey;
      paymentAttemptContextKeyRef.current = widgetContextKey;
      invalidRetryContextKeyRef.current = null;
      submittingRef.current = true;
      setSubmitting(true);
      setLocalError(null);
      setRefusedContextKey(null);
      if (startedByWallet && type === 'sent') startResponseTimeout();
    }
    if (type === 'invalid') {
      clearResponseTimeout();
      const marked = confirmedMarkerContextKeyRef.current === widgetContextKey;
      const submitRefused = nativeSubmitPendingContextKeyRef.current === widgetContextKey
        && authChallengeContextKeyRef.current !== widgetContextKey;
      // Nothing left this form since it was mounted, or since SumUp last refused its data.
      const nothingSent = paymentAttemptContextKeyRef.current !== widgetContextKey;
      markedAttemptInvalid = marked && (submitRefused || nothingSent);
      noPaymentAttempt = !marked && nothingSent && paymentCheckStatus === 'idle';
      nativeSubmitPendingContextKeyRef.current = null;
      if (markedAttemptInvalid || noPaymentAttempt || (!marked && submitRefused)) {
        // A definitive validation result means no provider payment was sent. The mounted form may
        // correct the card and reuse only the marker acknowledged for this exact context; without
        // a marker (wallet sheet closed, or a caller that records none) the next press starts afresh.
        paymentAttemptContextKeyRef.current = null;
        invalidRetryContextKeyRef.current = markedAttemptInvalid ? widgetContextKey : null;
        submittingRef.current = false;
        setSubmitting(false);
        setPaymentCheckRequired(false);
        setPaymentCheckAvailable(false);
      } else {
        // A late invalid after a wallet's `sent`, auth-screen, fail, or timeout, or on a panel mounted while
        // the order is already locked, must not clear the uncertain lock.
        invalidRetryContextKeyRef.current = null;
        setPaymentCheckRequired(true);
        setPaymentCheckAvailable(true);
      }
      const reason = getAssistedApplicationSumUpResponseReason(body);
      setLocalError(t(reason === 'payment_cancelled'
        ? 'jobBoard.assisted.card.errorCancelled'
        : reason === 'no_payment_method'
          ? 'jobBoard.assisted.card.errorChooseMethod'
          : registering ? 'jobBoard.assisted.card.errorInvalidRegister' : 'jobBoard.assisted.card.errorInvalidPay'));
      showForm();
    } else if (type === 'auth-screen') {
      // The bank's 3-D Secure step opens inside the form: show it (the bar would otherwise hide its button).
      // A client timeout cannot prove the challenge ended; keep submit locked and offer a read-only status check.
      authChallengeContextKeyRef.current = widgetContextKey;
      clearResponseTimeout();
      setPaymentCheckAvailable(true);
      showForm();
    } else if (type === 'fail' || type === 'error') {
      clearResponseTimeout();
      paymentAttemptContextKeyRef.current = widgetContextKey;
      nativeSubmitPendingContextKeyRef.current = null;
      invalidRetryContextKeyRef.current = null;
      // A widget failure callback is not the backend's final checkout status.
      // Keep submit locked until recovery verifies this order and checkout.
      setPaymentCheckRequired(true);
      setPaymentCheckAvailable(true);
      if (getAssistedApplicationSumUpResponseReason(body) === 'payment_cancelled') {
        setLocalError(t('jobBoard.assisted.card.errorCancelled'));
      }
    } else if (type === 'success') {
      clearResponseTimeout();
      nativeSubmitPendingContextKeyRef.current = null;
      setPaymentCheckRequired(false);
      setPaymentCheckAvailable(false);
    }
    onResponse(type, body, {
      option,
      checkoutId: checkoutId || '',
      widgetResetKey,
      ...(markedAttemptInvalid ? { markedAttemptInvalid: true } : {}),
      ...(noPaymentAttempt ? { noPaymentAttempt: true } : {}),
    });
    // SumUp itself says that the payment ended: the order is checked at once, without waiting for a press.
    if (!registering && isSumUpPaymentRefused(type, body)) {
      refusedRef.current = true;
      onCheckPayment?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkoutId, clearResponseTimeout, onCheckPayment, onResponse, option, paymentCheckStatus, registering, startResponseTimeout, t, widgetContextKey, widgetResetKey]);

  const markLoaded = useCallback((formOption: AssistedApplicationPaymentOption, formCheckoutId: string) => {
    if (activeWidgetContextKeyRef.current !== widgetContextKey || formOption !== option || formCheckoutId !== checkoutId) return;
    setLoadedForms((previous) => (previous[formOption] === formCheckoutId ? previous : { ...previous, [formOption]: formCheckoutId }));
    onReady?.(formOption);
  }, [checkoutId, onReady, option, widgetContextKey]);

  const widgetContext: AssistedApplicationCardWidgetContext = {
    option,
    checkoutId: checkoutId || '',
    widgetResetKey,
  };

  const submit = async () => {
    // One press at a time: the ref answers before React re-renders the disabled button.
    const submitForm = (registering ? submitRegisterRef : submitNowRef).current;
    const reusingConfirmedInvalidMarker = confirmedMarkerContextKeyRef.current === widgetContextKey
      && invalidRetryContextKeyRef.current === widgetContextKey;
    if (activeWidgetContextKeyRef.current !== widgetContextKey || submittingRef.current
      || ((busy || paymentCheckRequired || paymentCheckStatus !== 'idle') && !reusingConfirmedInvalidMarker)
      || !loaded || !submitForm) return;
    submittingRef.current = true;
    paymentAttemptContextKeyRef.current = widgetContextKey;
    setSubmitting(true);
    setLocalError(null);
    setRefusedContextKey(null);
    try {
      if (!reusingConfirmedInvalidMarker) {
        // Record the exact order/checkout before SumUp receives submit().
        const allowed = await onSubmitStart?.(widgetContext);
        if (allowed === false || !mountedRef.current || activeWidgetContextKeyRef.current !== widgetContextKey) {
          submittingRef.current = false;
          setSubmitting(false);
          return;
        }
        if (allowed === true) confirmedMarkerContextKeyRef.current = widgetContextKey;
      }
      if (!mountedRef.current || activeWidgetContextKeyRef.current !== widgetContextKey) {
        submittingRef.current = false;
        setSubmitting(false);
        return;
      }
      // Consume the one-use local exception; another retry requires another native invalid result.
      invalidRetryContextKeyRef.current = null;
      nativeSubmitPendingContextKeyRef.current = widgetContextKey;
      authChallengeContextKeyRef.current = null;
      startResponseTimeout();
      submitForm();
      showForm();
    } catch {
      submittingRef.current = false;
      setSubmitting(false);
      setLocalError(t('jobBoard.assisted.checkoutError'));
    }
  };

  const message = localError || error
    || (paymentCheckRequired ? t('jobBoard.assisted.card.errorNoResponse') : null)
    || (refusedContextKey === widgetContextKey ? t('jobBoard.assisted.card.errorRefused') : null);
  const reusingConfirmedInvalidMarker = confirmedMarkerContextKeyRef.current === widgetContextKey
    && invalidRetryContextKeyRef.current === widgetContextKey;
  const waiting = submitting || (!reusingConfirmedInvalidMarker && (busy || paymentCheckRequired || paymentCheckStatus !== 'idle'));
  const heading = t(registering ? 'jobBoard.assisted.card.registerTitle' : 'jobBoard.assisted.paymentMethods');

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
  const checkPaymentButton = paymentCheckAvailable && onCheckPayment ? (
    <button
      type="button"
      onClick={onCheckPayment}
      disabled={paymentCheckStatus === 'checking'}
      aria-busy={paymentCheckStatus === 'checking'}
      className="mb-2 inline-flex min-h-10 w-full items-center justify-center rounded-stripe border border-edge bg-surface px-3 py-2 text-sm font-semibold text-accent hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-wait disabled:opacity-60"
      data-testid="assisted-application-card-check-payment"
    >
      {paymentCheckStatus === 'checking'
        ? t('jobBoard.assisted.card.processing')
        : t('jobBoard.assisted.card.checkPaymentStatus')}
    </button>
  ) : null;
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
        {checkPaymentButton}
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
    const formHeading = t(formRegistering ? 'jobBoard.assisted.card.registerTitle' : 'jobBoard.assisted.paymentMethods');
    return (
      <div
        key={formOption}
        data-testid={`assisted-application-card-form-${formOption}`}
        data-visible="true"
      >
        <SumUpPaymentWidget
          key={`${formOption}:${id}:${widgetResetKey}`}
          checkoutId={id}
          locale={locale}
          mode={formRegistering ? 'register' : 'pay'}
          embedded
          compact
          submitRef={formRegistering ? submitRegisterRef : submitNowRef}
          heading={formHeading}
          amountCents={formRegistering ? undefined : amountCents}
          onResponse={handleResponse}
          onError={(error) => {
            if (activeWidgetContextKeyRef.current === widgetContextKey) onError(error, widgetContext);
          }}
          onReady={() => markLoaded(formOption, id)}
          onClose={onClose}
          busy={waiting}
          footer={(
            <div className={'mt-3' + (actionSlot ? ' md:mt-0' : '')}>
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
              {!actionSlot && checkPaymentButton}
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
              disabled={paymentCheckStatus === 'checking'}
              aria-busy={paymentCheckStatus === 'checking'}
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
