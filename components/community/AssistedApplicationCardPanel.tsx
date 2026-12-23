import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CreditCard, Loader2 } from 'lucide-react';
import { useTranslation, type Locale } from '@/services/i18n';
import SumUpPaymentWidget from '@/components/community/SumUpPaymentWidget';
import { AssistedApplicationActionSlotContext } from '@/components/community/assistedApplicationActionSlot';
import { ASSISTED_APPLICATION_PRICE_EUR_CENTS } from '@/services/assistedApplicationExperiment';
import {
  ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
  type AssistedApplicationPaymentOption,
} from '@/services/assistedApplicationPaymentOptions';

export interface AssistedApplicationCardPanelProps {
  option: AssistedApplicationPaymentOption;
  /** Checkout of the chosen option; null while the card registration is still being prepared. */
  checkoutId: string | null;
  /**
   * Checkout of the other option, when it is ready. Its form is mounted once, kept out of sight and shown when
   * its option is chosen: switching the radio never creates a checkout and never mounts a form again.
   */
  standbyCheckoutId?: string | null;
  locale: Locale;
  onResponse: (type: string, body: unknown) => void;
  onError: (error: unknown) => void;
  /** A card form is on screen (SumUp `onLoad`); `option` says which one, a standby form reports too. */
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
  standbyCheckoutId = null,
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
  const actionSlot = useContext(AssistedApplicationActionSlotContext);
  const [loadedForms, setLoadedForms] = useState<Record<AssistedApplicationPaymentOption, string | null>>({ now: null, on_submission: null });
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const other: AssistedApplicationPaymentOption = option === 'now' ? 'on_submission' : 'now';
  // One checkout per option; a form is mounted for every checkout that exists, whichever option is chosen.
  const checkouts: Record<AssistedApplicationPaymentOption, string | null> = {
    [option]: checkoutId,
    [other]: standbyCheckoutId,
  } as Record<AssistedApplicationPaymentOption, string | null>;
  const loaded = Boolean(checkoutId) && loadedForms[option] === checkoutId;
  const registering = option === 'on_submission';
  const formatAmount = (cents: number) => new Intl.NumberFormat(({ it: 'it-IT', en: 'en-IE', de: 'de-DE', fr: 'fr-FR' } as Record<string, string>)[locale] || locale, {
    style: 'currency',
    currency: 'EUR',
  }).format(cents / 100);
  const payAmount = formatAmount(amountCents);
  const laterAmount = formatAmount(laterAmountCents);

  // A form of another option or checkout starts clean (the standby form keeps what it has loaded).
  useEffect(() => {
    submittingRef.current = false;
    setSubmitting(false);
    setLocalError(null);
  }, [checkoutId, option]);

  // The fields SumUp marks in red are brought into view (the button sits in the bar, away from them).
  const showForm = () => {
    rootRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  };

  const handleResponse = useCallback((type: string, body: unknown) => {
    if (type === 'invalid') {
      submittingRef.current = false;
      setSubmitting(false);
      setLocalError(t(registering ? 'jobBoard.assisted.card.errorInvalidRegister' : 'jobBoard.assisted.card.errorInvalidPay'));
      showForm();
    } else if (type === 'auth-screen') {
      // The bank's 3-D Secure step opens inside the form: show it (the bar would otherwise hide its button).
      showForm();
    } else if (type === 'fail' || type === 'error') {
      submittingRef.current = false;
      setSubmitting(false);
    }
    onResponse(type, body);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onResponse, registering, t]);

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

  const optionRef = useRef(option);
  optionRef.current = option;
  const pendingErrorRef = useRef<Partial<Record<AssistedApplicationPaymentOption, unknown>>>({});
  // A failure of the form that is out of sight is kept until its option is chosen: it must not break the
  // form on screen, and it must not be lost either.
  const slotErrorHandler = (formOption: AssistedApplicationPaymentOption) => (error: unknown) => {
    if (optionRef.current === formOption) onError(error);
    else pendingErrorRef.current[formOption] = error;
  };
  useEffect(() => {
    if (pendingErrorRef.current[option] === undefined) return;
    const pending = pendingErrorRef.current[option];
    delete pendingErrorRef.current[option];
    onError(pending);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [option]);

  // The second form is mounted once the first is on screen (or when it is the chosen one): the two never
  // compete for the SumUp iframe and the network while the form the candidate waits for is still loading.
  const mountable = (formOption: AssistedApplicationPaymentOption) => {
    const id = checkouts[formOption];
    if (!id) return false;
    if (formOption === option) return true;
    return !checkoutId || loadedForms[option] === checkoutId;
  };

  const form = (formOption: AssistedApplicationPaymentOption) => {
    const id = checkouts[formOption];
    if (!id || !mountable(formOption)) return null;
    const visible = formOption === option;
    const formRegistering = formOption === 'on_submission';
    const formHeading = t(formRegistering ? 'jobBoard.assisted.card.registerTitle' : 'jobBoard.assisted.card.payTitle');
    return (
      <div
        key={formOption}
        data-testid={`assisted-application-card-form-${formOption}`}
        data-visible={visible ? 'true' : 'false'}
        // Out of sight, not out of the layout width: SumUp sizes its form from the width it finds.
        className={visible ? undefined : 'invisible h-0 overflow-hidden'}
        aria-hidden={visible ? undefined : true}
        inert={visible ? undefined : true}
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
          onError={slotErrorHandler(formOption)}
          onReady={() => markLoaded(formOption, id)}
          onClose={onClose}
          busy={visible && waiting}
          footer={visible ? (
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
              {actionSlot ? null : payButton}
              {note}
            </div>
          ) : null}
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

  // One root for both states, the forms in a fixed slot after the skeleton: a form that is already mounted
  // keeps its place (and its iframe) when the other option goes from «preparing» to ready and back.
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
