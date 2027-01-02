import { AssistedApplicationExitQuestion } from '@/components/community/AssistedApplicationExitQuestion';
import { Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUpRight, Ban, Check, Loader2, Play } from 'lucide-react';
import { useLocale, useTranslation } from '@/services/i18n';
import { getPublicConfigValue } from '@/services/firebase';
import { lazyRetry } from '@/services/lazyRetry';
import { AssistedApplicationLegalLinks } from '@/components/community/AssistedApplicationLegalLinks';
import { AssistedApplicationActionSlotContext } from '@/components/community/assistedApplicationActionSlot';
import { AssistedPostingClosedLink, POSTING_CLOSED_CODE, POSTING_CLOSED_MESSAGE_KEY } from '@/components/community/AssistedPostingClosedLink';
import { PASTE_LINK_EXPLAINER_VIDEOS } from '@/services/pasteLinkExplainerVideo';
import { formatAssistedApplicationPrice } from '@/services/assistedApplicationPrice';
import { preloadSumUpPaymentWidget } from '@/components/community/preloadSumUpPaymentWidget';
import {
  createAssistedApplicationCheckout,
  getAssistedApplicationCheckoutErrorCode,
  isAssistedPaymentStartedResponse,
  type AssistedApplicationCheckoutError,
} from '@/services/assistedApplicationCheckout';
import {
  ASSISTED_APPLICATION_PRICE_EUR_CENTS,
  trackAssistedApplicationEvent,
} from '@/services/assistedApplicationExperiment';
import { isSumUpPaymentRefused } from '@/services/sumUpPaymentResponse';
import { getAssistedApplicationPaymentRecoveryErrorCode, resumeAssistedApplicationPayment } from '@/services/assistedApplicationPaymentRecovery';
import {
  previewExternalPosting,
  type ExternalPostingPreview,
} from '@/services/externalPostingPreview';
import {
  PASTE_LINK_APPLICATION_RC_KEY,
  clearPendingPasteLink,
  readPasteLinkOrderId,
  readPendingPasteLink,
  savePendingPasteLink,
} from '@/services/pasteLinkApplication';

const AssistedApplicationCardPanel = lazyRetry(() => import('@/components/community/AssistedApplicationCardPanel'));
const AssistedApplicationUpload = lazyRetry(() => import('@/components/community/AssistedApplicationUpload'));

export interface PasteLinkApplicationPageProps {
  authUser?: any | null;
  authLoading?: boolean;
  onRequireAuth?: () => void;
  locationSearch?: string;
}

interface PendingPayment {
  jobId: string;
  checkoutId: string;
  orderId: string;
  /** What the order asks, as the server answered. */
  amountCents: number;
}

const eventContext = (jobId: string, extra: Record<string, unknown> = {}) => ({
  variant: 'control' as const, jobId, companyId: 'paste_link', source: 'paste_link', ...extra,
});

/**
 * «Incolla link»: the candidate pastes the address of a posting that is not in the catalogue, sees what we read
 * from it (role, employer, place, status), pays the one-off price at once and goes on as with any order. Title, employer and
 * address of the order come from the server's own reading, never from this page.
 */
export default function PasteLinkApplicationPage({
  authUser = null,
  authLoading = false,
  onRequireAuth,
  locationSearch = '',
}: PasteLinkApplicationPageProps) {
  const { t } = useTranslation();
  const [locale] = useLocale();
  const [switchState, setSwitchState] = useState<'loading' | 'on' | 'off'>('loading');
  // A link pasted before signing in is kept (sessionStorage, the sign-in may go through a redirect) until its preview succeeds.
  const [link, setLink] = useState(() => readPendingPasteLink());
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [posting, setPosting] = useState<ExternalPostingPreview | null>(null);
  const [payment, setPayment] = useState<PendingPayment | null>(null);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  // `pending`: SumUp gave no certain outcome; only the server's answer to the status check frees the pay button.
  const [paymentCheckStatus, setPaymentCheckStatus] = useState<'idle' | 'checking' | 'pending'>('idle');
  const [widgetResetKey, setWidgetResetKey] = useState(0);
  const [redirectUrl, setRedirectUrl] = useState<string | null>(null);
  const [actionSlot, setActionSlot] = useState<HTMLElement | null>(null);
  const checkoutRunRef = useRef(0);
  // An answer that arrives after the page is gone changes nothing and navigates nowhere.
  useEffect(() => () => { checkoutRunRef.current += 1; }, []);
  const [exitQuestionRequested, setExitQuestionRequested] = useState(false);
  const paymentSubmittedRef = useRef(false);
  const paymentUncertainRef = useRef(false);
  const paymentRefusedRef = useRef(false);
  // Counts SumUp's answers, so that a status check started before the last one cannot free the pay button.
  const paymentAnswersRef = useRef(0);
  // Each check has a number and remembers its link: an answer for another link, or for a check that is over, is dropped.
  const previewRunRef = useRef(0);
  const linkRef = useRef(link);
  linkRef.current = link;
  const inputRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [videoStarted, setVideoStarted] = useState(false);
  const [missingLink, setMissingLink] = useState(false);
  const focusInputRef = useRef(false);
  const awaitingSignInRef = useRef(Boolean(readPendingPasteLink()));
  const orderId = readPasteLinkOrderId(locationSearch);

  useEffect(() => {
    let cancelled = false;
    getPublicConfigValue(PASTE_LINK_APPLICATION_RC_KEY)
      .then((value) => { if (!cancelled) setSwitchState(String(value ?? '').trim().toLowerCase() === 'on' ? 'on' : 'off'); })
      .catch(() => { if (!cancelled) setSwitchState('off'); });
    return () => { cancelled = true; };
  }, []);

  const signedIn = Boolean(authUser?.getIdToken) && authUser?.isAnonymous !== true;

  const resetPayment = useCallback(() => {
    checkoutRunRef.current += 1;
    setPayment(null);
    setPaying(false);
    setPayError(null);
    setPaymentCheckStatus('idle');
    setRedirectUrl(null);
  }, []);

  const offerExitQuestion = () => {
    if (posting && !paymentSubmittedRef.current && !paymentUncertainRef.current) setExitQuestionRequested(true);
  };

  /** Forget the preview, the order under way, the checkout and the card form: whatever was payable is no longer. */
  const dropPreview = useCallback(() => {
    previewRunRef.current += 1;
    setChecking(false);
    resetPayment();
    setPosting(null);
    setMessage(null);
    setMissingLink(false);
  }, [resetPayment]);

  // «Not this one?»: the field comes back with the old link selected, the focus in it, and nothing payable left.
  const changeLink = () => {
    offerExitQuestion();
    focusInputRef.current = true;
    dropPreview();
  };
  useEffect(() => {
    if (posting || !focusInputRef.current || !inputRef.current) return;
    focusInputRef.current = false;
    inputRef.current.focus();
    inputRef.current.select();
  }, [posting, switchState]);

  useEffect(() => {
    const result = resultRef.current;
    if (!posting || !result) return;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    result.scrollIntoView?.({ block: 'start', behavior: reducedMotion ? 'instant' : 'smooth' });
    if (!reducedMotion) {
      result.animate?.(
        [{ opacity: 0.65, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 200, easing: 'ease-out' },
      );
    }
  }, [posting]);

  const startCheckout = useCallback(async (found: ExternalPostingPreview) => {
    if (!authUser?.getIdToken) return;
    const run = ++checkoutRunRef.current;
    setExitQuestionRequested(false);
    setPayError(null);
    void preloadSumUpPaymentWidget('sumup');
    try {
      const currentPath = `${window.location.origin}${window.location.pathname}`;
      const result = await createAssistedApplicationCheckout({
        jobId: found.jobId,
        companyId: found.company,
        jobUrl: found.jobUrl,
        companyName: found.company,
        jobTitle: found.title,
        location: found.location || null,
        experimentVariant: 'control',
        // The candidate pasted the link to have this application sent.
        checkoutInitiation: 'explicit',
        successUrl: currentPath,
        cancelUrl: currentPath,
      }, authUser);
      if (run !== checkoutRunRef.current) return;
      const amountCents = result.amountCents ?? ASSISTED_APPLICATION_PRICE_EUR_CENTS;
      trackAssistedApplicationEvent('checkout_started', eventContext(found.jobId, { price_eur_cents: amountCents, details: 'tap' }));
      if ('resumePaidOrder' in result && result.resumePaidOrder === true) {
        paymentUncertainRef.current = true;
        window.location.assign(result.url);
        return;
      }
      if (result.paymentProvider === 'sumup') {
        setPayment({ jobId: found.jobId, checkoutId: result.checkoutId, orderId: result.orderId, amountCents });
        return;
      }
      setRedirectUrl(result.url);
    } catch (error) {
      if (run !== checkoutRunRef.current) return;
      const code = getAssistedApplicationCheckoutErrorCode(error);
      const detail = (error as AssistedApplicationCheckoutError).details;
      if (code === 'external_posting_expired') {
        setPosting(null);
        setMessage(t('jobBoard.pasteLink.expired'));
      } else if (code === POSTING_CLOSED_CODE) {
        setPosting(null);
        setMessage(t(POSTING_CLOSED_MESSAGE_KEY));
      } else if (code === 'application_concierge_proposal_already_accepted') {
        setPosting(null);
        setMessage(t('jobBoard.pasteLink.reason.already_applied'));
      } else if (code === 'paste_link_unavailable') {
        setSwitchState('off');
      } else if (code === 'assisted_application_incompatible') {
        const gap = detail?.gaps?.[0]?.requirement || detail?.gaps?.[0]?.quote;
        setPayError(gap ? `${t('jobBoard.assisted.fitBlocked')} ${gap}` : t('jobBoard.assisted.checkoutError'));
      } else {
        setPayError(t('jobBoard.assisted.checkoutError'));
      }
      trackAssistedApplicationEvent('checkout_failed', eventContext(found.jobId, { reason: code === POSTING_CLOSED_CODE ? code : 'session_creation_failed', error_code: code }));
    }
  }, [authUser, t]);

  const checkLink = useCallback(async (value: string) => {
    dropPreview();
    if (!signedIn) {
      savePendingPasteLink(value);
      awaitingSignInRef.current = true;
      setNeedsSignIn(true);
      return;
    }
    awaitingSignInRef.current = false;
    setNeedsSignIn(false);
    setChecking(true);
    const run = previewRunRef.current;
    const result = await previewExternalPosting(value, authUser);
    // The link was changed (or the check dropped) while the server was reading: that answer is for another link.
    if (run !== previewRunRef.current || value !== linkRef.current.trim()) return;
    setChecking(false);
    if (result.status === 'accepted') {
      clearPendingPasteLink();
      trackAssistedApplicationEvent('paste_link_preview_accepted', eventContext(result.posting.jobId, { posting_source: result.posting.source }));
      if (videoRef.current && !videoRef.current.paused) videoRef.current.pause();
      setVideoStarted(false);
      setPosting(result.posting);
      void startCheckout(result.posting);
      return;
    }
    if (result.status === 'rejected') {
      clearPendingPasteLink();
      trackAssistedApplicationEvent('paste_link_preview_rejected', eventContext('paste_link', { reason: result.reason }));
      setMessage(t(`jobBoard.pasteLink.reason.${result.reason}`));
      return;
    }
    trackAssistedApplicationEvent('paste_link_preview_rejected', eventContext('paste_link', { reason: result.code }));
    if (result.code === 'sign_in_required') {
      // The server does not take this account (expired or anonymous): the link waits for a new sign-in, which
      // brings a new account object; asking again with the same one would loop.
      savePendingPasteLink(value);
      setNeedsSignIn(true);
    }
    setMessage(t(`jobBoard.pasteLink.error.${result.code}`));
  }, [authUser, dropPreview, signedIn, startCheckout, t]);

  const updateLink = (value: string) => {
    dropPreview();
    setLink(value);
  };

  const pasteFromClipboard = async () => {
    const input = inputRef.current;
    const previousLink = linkRef.current;
    try {
      const value = (await navigator.clipboard?.readText())?.trim();
      if (value && inputRef.current === input && linkRef.current === previousLink) updateLink(value);
    } catch {
      // The candidate can still paste into the field manually.
    }
    if (inputRef.current === input) input?.focus();
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = link.trim();
    if (checking || authLoading) return;
    if (!value) {
      setMessage(null);
      setMissingLink(true);
      inputRef.current?.focus();
      return;
    }
    trackAssistedApplicationEvent('paste_link_submitted', eventContext('paste_link'));
    void checkLink(value);
  };

  // Signed in with a request waiting (the link pasted before the sign-in): the check restarts by itself, once.
  useEffect(() => {
    if (!signedIn || authLoading || switchState !== 'on' || !awaitingSignInRef.current || checking) return;
    const waiting = link.trim() || readPendingPasteLink();
    awaitingSignInRef.current = false;
    if (waiting) void checkLink(waiting);
  }, [signedIn, authLoading, switchState, checking, link, checkLink]);

  const handlePaymentResponse = useCallback((type: string, body?: unknown) => {
    if (!payment) return;
    paymentRefusedRef.current = isSumUpPaymentRefused(type, body);
    if (type === 'invalid' && !paymentUncertainRef.current) paymentSubmittedRef.current = false;
    if (type === 'success' || isAssistedPaymentStartedResponse(type) || type === 'fail' || type === 'error' || type === 'timeout') {
      paymentUncertainRef.current = true;
      paymentAnswersRef.current += 1;
    }
    if (type === 'success') {
      setPaying(true);
      const returnUrl = new URL(window.location.pathname, window.location.origin);
      returnUrl.searchParams.set('assisted_application_order_id', payment.orderId);
      window.location.assign(returnUrl.toString());
      return;
    }
    if (isAssistedPaymentStartedResponse(type)) return;
    if (type === 'fail' || type === 'error' || type === 'timeout') setPaymentCheckStatus('pending');
    if (type === 'fail' || type === 'error') {
      setPayError(t('jobBoard.assisted.checkoutError'));
      trackAssistedApplicationEvent('checkout_failed', eventContext(payment.jobId, { reason: type === 'fail' ? 'payment_failed' : 'payment_error' }));
    }
  }, [payment, t]);

  /** Ask the server what became of the payment, after an uncertain answer. It never sends a payment. */
  const checkPayment = async () => {
    if (!payment || !authUser?.getIdToken || paymentCheckStatus === 'checking') return;
    const run = checkoutRunRef.current;
    const answers = paymentAnswersRef.current;
    setPaymentCheckStatus('checking');
    try {
      const result = await resumeAssistedApplicationPayment(payment.orderId, authUser, {
        verifyPaymentStatus: true,
        expectedCheckoutId: payment.checkoutId,
      });
      if (run !== checkoutRunRef.current) return;
      if (result.status === 'paid') {
        handlePaymentResponse('success');
        return;
      }
      const freeForm = (next: PendingPayment | null, message: string | null) => {
        paymentSubmittedRef.current = false;
        paymentUncertainRef.current = false;
        setPayment(next);
        setPayError(message);
        setWidgetResetKey((key) => key + 1);
        setPaymentCheckStatus('idle');
      };
      if (result.status === 'terminal' && result.terminalStatus === 'EXPIRED') {
        // An expired checkout can no longer be paid: the retry button asks the server for its replacement.
        freeForm(null, t('jobBoard.assisted.checkoutError'));
        return;
      }
      // This page records no attempt on the server before our button submits, so after a press `retryable` only
      // says that the server knows of none: it frees the form when nothing but a wallet has answered, or when
      // SumUp refused that press and the server finds it ended.
      if (result.paymentProvider === 'sumup' && result.status === 'open' && result.recoveryState === 'retryable'
        && result.checkoutId && answers === paymentAnswersRef.current
        && (!paymentSubmittedRef.current || (paymentRefusedRef.current && result.attemptEnded))) {
        freeForm({ ...payment, checkoutId: result.checkoutId, amountCents: result.amountCents ?? payment.amountCents }, null);
        return;
      }
    } catch (error) {
      // No answer from the server is no confirmation either.
      if (run !== checkoutRunRef.current) return;
      // The posting closed: said only where `retryable` would have freed the form, for the same reason.
      if (getAssistedApplicationPaymentRecoveryErrorCode(error) === POSTING_CLOSED_CODE
        && !paymentSubmittedRef.current && answers === paymentAnswersRef.current) {
        paymentUncertainRef.current = false;
        resetPayment();
        setPosting(null);
        setMessage(t(POSTING_CLOSED_MESSAGE_KEY));
        trackAssistedApplicationEvent('checkout_failed', eventContext(payment.jobId, { reason: POSTING_CLOSED_CODE }));
        return;
      }
    }
    setPayError(t('jobBoard.assisted.paymentProcessing'));
    setPaymentCheckStatus('pending');
  };

  // The order is paid: the rest is the order page, as for any other application.
  if (orderId) {
    return (
      <Suspense fallback={<div className="mx-auto max-w-2xl px-4 py-12 text-center text-sm text-subtle">{t('jobBoard.assisted.loading')}</div>}>
        <AssistedApplicationUpload orderId={orderId} authUser={authUser} onRequireAuth={onRequireAuth} />
      </Suspense>
    );
  }

  if (switchState === 'loading') {
    // Same column as the page, one screen tall: a narrower box would be widened in place (CLS 0.49 on desktop)
    // and whatever follows it would be on screen, then pushed away.
    return <div className="mx-auto min-h-dvh w-full max-w-[1120px] px-4 py-12" role="status" aria-busy="true"><span className="sr-only">{t('jobBoard.assisted.loading')}</span></div>;
  }
  if (switchState === 'off') {
    return (
      <div className="mx-auto max-w-xl px-4 py-12 text-center">
        <h1 className="font-display text-2xl font-bold text-heading">{t('jobBoard.pasteLink.title')}</h1>
        <p className="mt-3 text-sm text-subtle" role="status">{t('jobBoard.pasteLink.unavailable')}</p>
      </div>
    );
  }

  // An open order keeps its own amount.
  const priceLabel = formatAssistedApplicationPrice(locale, payment?.amountCents ?? ASSISTED_APPLICATION_PRICE_EUR_CENTS);
  const showPayment = Boolean(posting);

  // The video says a price aloud: it is shown only while that is the price.
  const recordedVideo = PASTE_LINK_EXPLAINER_VIDEOS[locale];
  const video = recordedVideo?.priceEurCents === ASSISTED_APPLICATION_PRICE_EUR_CENTS ? recordedVideo : undefined;

  return (
    <div className={`mx-auto w-full px-4 ${posting ? 'paste-link-payment-clearance max-w-xl pt-3' : 'max-w-[1120px] pt-6 sm:pt-10'}`} data-bottom-overlay={showPayment ? 'paste-link-payment' : undefined} data-testid="paste-link-page">
      {exitQuestionRequested && <AssistedApplicationExitQuestion />}
      <div className={!posting && video ? 'grid items-start gap-8 lg:grid-cols-2 lg:gap-12' : undefined}>
        <div className={posting ? 'min-w-0' : 'min-w-0 max-w-2xl'}>
          <header>
            <h1 className={`text-balance font-display font-bold text-heading ${posting ? 'text-xl' : 'text-3xl leading-tight sm:text-4xl'}`}>{t('jobBoard.pasteLink.title')}</h1>
            {!posting && (
              <div className="mt-3 max-w-[60ch] space-y-1 text-base leading-relaxed text-subtle">
                <p>{t('jobBoard.pasteLink.flow')}</p>
                <p>{t('jobBoard.pasteLink.currentPrice', { price: priceLabel })}</p>
                <p>{t('jobBoard.pasteLink.retention')}</p>
              </div>
            )}
          </header>

          {!posting && (
            <form onSubmit={submit} className="mt-6" noValidate>
              {!signedIn && !needsSignIn && (
                <div className="mb-4 text-sm text-body">
                  <p>{t('jobBoard.pasteLink.signInBeforePaste')}</p>
                  <button
                    type="button"
                    disabled={authLoading}
                    className="min-h-11 font-semibold text-accent underline"
                    onClick={() => {
                      if (link.trim()) {
                        savePendingPasteLink(link.trim());
                        awaitingSignInRef.current = true;
                      }
                      onRequireAuth?.();
                    }}
                  >
                    {t('jobBoard.pasteLink.signInCta')}
                  </button>
                </div>
              )}
              <label htmlFor="paste-link-input" className="block text-sm font-semibold text-heading">{t('jobBoard.pasteLink.linkLabel')}</label>
              <div className="mt-2 flex min-h-[52px] min-w-0 items-center gap-1 rounded-stripe border border-edge bg-surface p-1 has-[input:focus]:ring-2 has-[input:focus]:ring-accent">
                <input
                  id="paste-link-input"
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  ref={inputRef}
                  value={link}
                  onChange={(event) => updateLink(event.target.value)}
                  placeholder={t('jobBoard.pasteLink.linkPlaceholder')}
                  aria-invalid={missingLink || undefined}
                  aria-describedby={missingLink ? 'paste-link-empty paste-link-help' : 'paste-link-help'}
                  className="min-h-11 min-w-0 flex-1 bg-transparent px-2 text-base text-heading placeholder:text-muted focus:outline-none!"
                  data-testid="paste-link-input"
                />
                <button
                  type="button"
                  onClick={() => void pasteFromClipboard()}
                  className="min-h-11 shrink-0 rounded-stripe bg-accent-subtle px-3 text-sm font-semibold text-accent hover:bg-surface-alt focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {t('jobBoard.pasteLink.paste')}
                </button>
              </div>
              {missingLink && <p id="paste-link-empty" role="alert" className="mt-2 text-sm font-semibold text-heading" data-testid="paste-link-message">{t('jobBoard.pasteLink.emptyLink')}</p>}
              <p id="paste-link-help" className="mt-2 text-sm leading-snug text-subtle">{t('jobBoard.pasteLink.linkHelp')}</p>
              <button
                type="submit"
                disabled={checking || authLoading}
                className="mt-4 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-stripe bg-accent px-4 py-2 text-base font-semibold text-on-accent shadow-stripe-sm enabled:hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-wait disabled:bg-surface-alt disabled:text-heading dark:enabled:hover:bg-[color-mix(in_srgb,var(--color-accent)_85%,black)]"
                data-testid="paste-link-check"
              >
                {checking && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                {checking ? t('jobBoard.pasteLink.checking') : t('jobBoard.pasteLink.check')}
              </button>
            </form>
          )}

          {needsSignIn && (
            <div className="mt-4 space-y-2 rounded-stripe border border-edge bg-surface-alt px-3 py-3" role="status" data-testid="paste-link-sign-in">
              <p className="text-sm text-body">{t('jobBoard.pasteLink.signInPrompt')}</p>
              <button
                type="button"
                onClick={() => onRequireAuth?.()}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-stripe border border-accent px-4 py-2 text-sm font-semibold text-accent hover:bg-accent-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
              >
                {t('jobBoard.pasteLink.signInCta')}
              </button>
            </div>
          )}

          {message && (
            <p role="alert" aria-live="assertive" className="mt-4 rounded-stripe border border-danger/20 bg-danger-subtle px-3 py-2.5 text-sm leading-relaxed text-heading" data-testid="paste-link-message">
              {message}
              <AssistedPostingClosedLink message={message} />
            </p>
          )}

        </div>

        {!posting && video && (
          <figure key={video.src} className="min-w-0">
            <div className="relative aspect-video rounded-stripe border border-edge bg-surface-alt">
              <video
                ref={videoRef}
                crossOrigin="anonymous"
                src={video.src}
                poster={video.poster}
                controls
                playsInline
                preload="none"
                aria-labelledby="paste-link-video-caption"
                onPlay={() => setVideoStarted(true)}
                className="block h-full w-full rounded-stripe object-contain"
              >
                <track kind="captions" srcLang={locale} src={video.captions} />
              </video>
              {!videoStarted && (
                <button
                  type="button"
                  aria-label={t('jobBoard.pasteLink.playVideo')}
                  onClick={() => {
                    videoRef.current?.focus();
                    void videoRef.current?.play().catch(() => {});
                  }}
                  className="absolute left-1/2 top-1/2 grid size-14 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-edge bg-surface text-heading shadow-stripe-sm hover:bg-surface-alt focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
                >
                  <Play className="size-6" aria-hidden="true" />
                </button>
              )}
            </div>
            <figcaption id="paste-link-video-caption" className="mt-2 text-sm text-subtle">{t('jobBoard.pasteLink.videoCaption')}</figcaption>
          </figure>
        )}
      </div>

      {!posting && (
        <div className="mt-9 space-y-8 border-t border-edge pt-7 sm:mt-12 sm:space-y-10 sm:pt-9">
          <section aria-labelledby="paste-link-steps-title">
            <h2 id="paste-link-steps-title" className="font-display text-xl font-bold text-heading">{t('jobBoard.pasteLink.stepsTitle')}</h2>
            <ol role="list" className="mt-4 grid gap-4 lg:grid-cols-3 lg:gap-6">
              {['paste', 'check', 'pay'].map((step, index) => (
                <li key={step} className="grid min-w-0 grid-cols-[auto_1fr] items-start gap-x-3 lg:block">
                  <div className="flex items-center gap-3">
                    <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full border border-edge bg-accent-subtle text-sm font-semibold tabular-nums text-accent">{index + 1}</span>
                    {index < 2 && <span aria-hidden="true" className="hidden h-px flex-1 bg-edge lg:block" />}
                  </div>
                  <p className="pt-1 text-base leading-relaxed text-body lg:mt-3 lg:pt-0">{t(`jobBoard.pasteLink.step.${step}`, { price: priceLabel })}</p>
                </li>
              ))}
            </ol>
          </section>

          <section aria-labelledby="paste-link-sources-title" className="border-t border-edge pt-7">
            <h2 id="paste-link-sources-title" className="font-display text-xl font-bold text-heading">{t('jobBoard.pasteLink.sourcesTitle')}</h2>
            <div className="mt-4 grid gap-5 lg:grid-cols-2 lg:gap-12">
              <div>
                <h3 className="flex items-center gap-2 font-semibold text-heading"><Check className="size-5 shrink-0 text-success" aria-hidden="true" />{t('jobBoard.pasteLink.sourcesYes')}</h3>
                <ul className="mt-2 list-disc space-y-1 pl-5 leading-relaxed text-body">
                  <li>{t('jobBoard.pasteLink.source.single')}</li>
                </ul>
              </div>
              <div>
                <h3 className="flex items-center gap-2 font-semibold text-heading"><Ban className="size-5 shrink-0 text-danger" aria-hidden="true" />{t('jobBoard.pasteLink.sourcesNo')}</h3>
                <ul className="mt-2 list-disc space-y-1 pl-5 leading-relaxed text-body">
                  {['signIn', 'listing', 'profile', 'closed'].map((source) => <li key={source}>{t(`jobBoard.pasteLink.source.${source}`)}</li>)}
                </ul>
              </div>
            </div>
          </section>

          <section aria-labelledby="paste-link-cost-title" className="border-t border-edge pt-7">
            <h2 id="paste-link-cost-title" className="font-display text-xl font-bold text-heading">{t('jobBoard.pasteLink.costTitle')}</h2>
            <div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-2">
              <strong className="whitespace-nowrap font-display text-3xl font-bold tabular-nums text-heading">{priceLabel}</strong>
              <p className="max-w-[70ch] text-sm leading-relaxed text-subtle">{t('jobBoard.pasteLink.termsSummary', { price: priceLabel })} <AssistedApplicationLegalLinks /></p>
            </div>
          </section>
        </div>
      )}

      {posting && (
        <section ref={resultRef} className="mt-4 scroll-mt-24 space-y-4" aria-labelledby="paste-link-result-title" data-testid="paste-link-result">
          <div className="rounded-stripe border border-edge bg-surface p-4">
            <h2 id="paste-link-result-title" className="flex items-center gap-2 font-display text-base font-semibold text-heading">
              <Check className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              {t('jobBoard.pasteLink.resultTitle')}
            </h2>
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
              <dt className="text-subtle">{t('jobBoard.pasteLink.role')}</dt>
              <dd className="min-w-0 break-words font-semibold text-heading" data-testid="paste-link-title">{posting.title}</dd>
              <dt className="text-subtle">{t('jobBoard.pasteLink.company')}</dt>
              <dd className="min-w-0 break-words text-body" data-testid="paste-link-company">{posting.company}</dd>
              {posting.location && (
                <>
                  <dt className="text-subtle">{t('jobBoard.pasteLink.place')}</dt>
                  <dd className="min-w-0 break-words text-body">{posting.location}</dd>
                </>
              )}
              <dt className="text-subtle">{t('jobBoard.pasteLink.status')}</dt>
              <dd className="text-body" data-testid="paste-link-state">{t(`jobBoard.pasteLink.status.${posting.state}`)}</dd>
            </dl>
            <p className="mt-3 text-xs leading-snug text-subtle">
              {posting.source === 'catalog' ? t('jobBoard.pasteLink.fromCatalog') : t('jobBoard.pasteLink.readFrom', { host: posting.host || '' })}
            </p>
            <button
              type="button"
              onClick={changeLink}
              className="mt-2 inline-flex min-h-[44px] items-center text-sm font-semibold text-link underline decoration-link/40 underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
              data-testid="paste-link-change"
            >
              {t('jobBoard.pasteLink.changeLink')}
            </button>
          </div>

          <div role="region" aria-label={t('jobBoard.assisted.paymentMethods')} className="min-w-0" data-testid="paste-link-payment">
            {redirectUrl ? (
              <a
                href={redirectUrl}
                onClick={() => { paymentUncertainRef.current = true; }}
                className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-stripe bg-accent px-4 py-3 text-center text-sm font-semibold text-on-accent shadow-stripe-sm hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
                data-testid="paste-link-continue"
              >
                {t('jobBoard.assisted.checkoutContinue')}
                <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
              </a>
            ) : (
              <AssistedApplicationActionSlotContext.Provider value={actionSlot}>
                <Suspense fallback={<div className="min-h-[340px] rounded-stripe border border-edge bg-surface-alt lg:min-h-[260px]" aria-busy="true" />}>
                  <AssistedApplicationCardPanel
                    option="now"
                    checkoutId={payment?.checkoutId ?? null}
                    locale={locale}
                    onResponse={handlePaymentResponse}
                    onError={() => setPayError(t('jobBoard.assisted.checkoutError'))}
                    onSubmitStart={() => {
                      paymentSubmittedRef.current = true;
                      setExitQuestionRequested(false);
                      setPayError(null);
                    }}
                    onClose={() => {
                      offerExitQuestion();
                      resetPayment();
                    }}
                    onRetry={() => { if (posting) void startCheckout(posting); }}
                    onCheckPayment={() => { void checkPayment(); }}
                    paymentCheckStatus={paymentCheckStatus}
                    widgetResetKey={widgetResetKey}
                    error={payError}
                    busy={paying}
                    prepareFailed={Boolean(payError) && !payment}
                    amountCents={payment?.amountCents}
                  />
                </Suspense>
              </AssistedApplicationActionSlotContext.Provider>
            )}
          </div>

          <p className="border-t border-edge pt-2 text-xs leading-snug text-muted">
            {t('jobBoard.pasteLink.termsSummary', { price: priceLabel })} <AssistedApplicationLegalLinks />
          </p>
        </section>
      )}

      {/* The amount and the button stay on screen, as in the offer; the pay button is drawn in the slot below. */}
      {showPayment && !redirectUrl && (
        <div
          className="paste-link-sticky-action sticky bottom-0 z-10 -mx-4 mt-6 border-t border-edge bg-surface px-4 pb-1.5 md:pb-[calc(env(safe-area-inset-bottom,0px)+0.375rem)] pt-2 sm:mx-0 sm:px-0 [@media(max-height:480px)]:static"
          data-testid="paste-link-actions"
        >
          <p className="text-center text-[13px] leading-tight text-body sm:text-sm" data-testid="paste-link-today">
            {t('jobBoard.assisted.bar.today')} <strong className="font-semibold text-heading">{priceLabel}</strong>
          </p>
          <div ref={setActionSlot} className="mt-1.5 empty:hidden" data-testid="paste-link-pay-slot" />
        </div>
      )}
    </div>
  );
}
