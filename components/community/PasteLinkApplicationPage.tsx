import { Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUpRight, Check, Link2, Loader2 } from 'lucide-react';
import { useLocale, useTranslation } from '@/services/i18n';
import { getPublicConfigValue } from '@/services/firebase';
import { lazyRetry } from '@/services/lazyRetry';
import { AssistedApplicationLegalLinks } from '@/components/community/AssistedApplicationLegalLinks';
import { AssistedApplicationActionSlotContext } from '@/components/community/assistedApplicationActionSlot';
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
}

const eventContext = (jobId: string, extra: Record<string, unknown> = {}) => ({
  variant: 'control' as const, jobId, companyId: 'paste_link', source: 'paste_link', ...extra,
});

/**
 * «Incolla link»: the candidate pastes the address of a posting that is not in the catalogue, sees what we read
 * from it (role, employer, place, status), pays 2,99 € at once and goes on as with any order. Title, employer and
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
  const [redirectUrl, setRedirectUrl] = useState<string | null>(null);
  const [actionSlot, setActionSlot] = useState<HTMLElement | null>(null);
  const checkoutRunRef = useRef(0);
  // Each check has a number and remembers its link: an answer for another link, or for a check that is over, is dropped.
  const previewRunRef = useRef(0);
  const linkRef = useRef(link);
  linkRef.current = link;
  const inputRef = useRef<HTMLInputElement>(null);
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
    setRedirectUrl(null);
  }, []);

  /** Forget the preview, the order under way, the checkout and the card form: whatever was payable is no longer. */
  const dropPreview = useCallback(() => {
    previewRunRef.current += 1;
    setChecking(false);
    resetPayment();
    setPosting(null);
    setMessage(null);
  }, [resetPayment]);

  // «Not this one?»: the field comes back with the old link selected, the focus in it, and nothing payable left.
  const changeLink = () => {
    focusInputRef.current = true;
    dropPreview();
  };
  useEffect(() => {
    if (posting || !focusInputRef.current || !inputRef.current) return;
    focusInputRef.current = false;
    inputRef.current.focus();
    inputRef.current.select();
  }, [posting, switchState]);

  const startCheckout = useCallback(async (found: ExternalPostingPreview) => {
    if (!authUser?.getIdToken) return;
    const run = ++checkoutRunRef.current;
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
        successUrl: currentPath,
        cancelUrl: currentPath,
      }, authUser);
      if (run !== checkoutRunRef.current) return;
      trackAssistedApplicationEvent('checkout_started', eventContext(found.jobId, { price_eur_cents: ASSISTED_APPLICATION_PRICE_EUR_CENTS }));
      if ('resumePaidOrder' in result && result.resumePaidOrder === true) {
        window.location.assign(result.url);
        return;
      }
      if (result.paymentProvider === 'sumup') {
        setPayment({ jobId: found.jobId, checkoutId: result.checkoutId, orderId: result.orderId });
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
      trackAssistedApplicationEvent('checkout_failed', eventContext(found.jobId, { reason: 'session_creation_failed', error_code: code }));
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

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = link.trim();
    if (!value || checking) return;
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

  const handlePaymentResponse = useCallback((type: string) => {
    if (!payment) return;
    if (type === 'success') {
      setPaying(true);
      trackAssistedApplicationEvent('assisted_application_order_confirmed', eventContext(payment.jobId, {
        payment_provider: 'sumup', payment_option: 'now', price_eur_cents: ASSISTED_APPLICATION_PRICE_EUR_CENTS,
      }));
      const returnUrl = new URL(window.location.pathname, window.location.origin);
      returnUrl.searchParams.set('assisted_application_order_id', payment.orderId);
      window.location.assign(returnUrl.toString());
      return;
    }
    if (isAssistedPaymentStartedResponse(type)) return;
    if (type === 'fail' || type === 'error') {
      setPayError(t('jobBoard.assisted.checkoutError'));
      trackAssistedApplicationEvent('checkout_failed', eventContext(payment.jobId, { reason: type === 'fail' ? 'payment_failed' : 'payment_error' }));
    }
  }, [payment, t]);

  // The order is paid: the rest is the order page, as for any other application.
  if (orderId) {
    return (
      <Suspense fallback={<div className="mx-auto max-w-2xl px-4 py-12 text-center text-sm text-subtle">{t('jobBoard.assisted.loading')}</div>}>
        <AssistedApplicationUpload orderId={orderId} authUser={authUser} onRequireAuth={onRequireAuth} />
      </Suspense>
    );
  }

  if (switchState === 'loading') {
    return <div className="mx-auto max-w-xl px-4 py-12" role="status" aria-busy="true"><span className="sr-only">{t('jobBoard.assisted.loading')}</span></div>;
  }
  if (switchState === 'off') {
    return (
      <div className="mx-auto max-w-xl px-4 py-12 text-center">
        <h1 className="font-display text-2xl font-bold text-heading">{t('jobBoard.pasteLink.title')}</h1>
        <p className="mt-3 text-sm text-subtle" role="status">{t('jobBoard.pasteLink.unavailable')}</p>
      </div>
    );
  }

  const priceLabel = new Intl.NumberFormat(({ it: 'it-IT', en: 'en-IE', de: 'de-DE', fr: 'fr-FR' } as Record<string, string>)[locale] || locale, {
    style: 'currency', currency: 'EUR',
  }).format(ASSISTED_APPLICATION_PRICE_EUR_CENTS / 100);
  const showPayment = Boolean(posting);

  return (
    <div className="mx-auto w-full max-w-xl px-4 pt-6 sm:pt-10" data-testid="paste-link-page">
      <header className="space-y-3 text-center">
        <div className="inline-flex items-center gap-2 rounded-full bg-accent-subtle px-3 py-1.5 text-xs font-medium text-accent">
          <Link2 className="h-4 w-4" aria-hidden="true" />
          {t('jobBoard.pasteLink.badge')}
        </div>
        <h1 className="font-display text-2xl font-bold text-heading sm:text-3xl">{t('jobBoard.pasteLink.title')}</h1>
        <p className="text-sm text-subtle sm:text-base">{t('jobBoard.pasteLink.subtitle')}</p>
      </header>

      {!posting && (
      <form onSubmit={submit} className="mt-6 space-y-2" noValidate>
        <label htmlFor="paste-link-input" className="block text-sm font-semibold text-heading">{t('jobBoard.pasteLink.linkLabel')}</label>
        <input
          id="paste-link-input"
          type="url"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          ref={inputRef}
          value={link}
          onChange={(event) => {
            // Any edit makes the preview shown (and what is payable with it) stale.
            if (posting || payment || checking) dropPreview();
            setLink(event.target.value);
          }}
          placeholder={t('jobBoard.pasteLink.linkPlaceholder')}
          aria-describedby="paste-link-help"
          className="min-h-[44px] w-full rounded-stripe border border-edge bg-surface px-3 py-2 text-base text-heading placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          data-testid="paste-link-input"
        />
        <p id="paste-link-help" className="text-xs leading-snug text-subtle">{t('jobBoard.pasteLink.linkHelp')}</p>
        <button
          type="submit"
          disabled={checking || authLoading || !link.trim()}
          className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-stripe bg-accent px-4 py-2 text-sm font-semibold text-on-accent shadow-stripe-sm transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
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
        <p role="alert" aria-live="assertive" className="mt-4 rounded-stripe border border-danger/20 bg-danger-subtle px-3 py-2.5 text-sm leading-relaxed text-danger" data-testid="paste-link-message">
          {message}
        </p>
      )}

      {posting && (
        <section className="mt-6 space-y-4" aria-labelledby="paste-link-result-title" data-testid="paste-link-result">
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
                className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-stripe bg-accent px-4 py-3 text-center text-sm font-semibold text-on-accent shadow-stripe-sm hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
                data-testid="paste-link-continue"
              >
                {t('jobBoard.assisted.checkoutContinue')}
                <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
              </a>
            ) : (
              <AssistedApplicationActionSlotContext.Provider value={actionSlot}>
                <Suspense fallback={<div className="min-h-[340px] rounded-stripe border border-edge bg-surface-alt" aria-busy="true" />}>
                  <AssistedApplicationCardPanel
                    option="now"
                    checkoutId={payment?.checkoutId ?? null}
                    locale={locale}
                    onResponse={handlePaymentResponse}
                    onError={() => setPayError(t('jobBoard.assisted.checkoutError'))}
                    onSubmitStart={() => setPayError(null)}
                    onClose={resetPayment}
                    onRetry={() => { if (posting) void startCheckout(posting); }}
                    error={payError}
                    busy={paying}
                    prepareFailed={Boolean(payError) && !payment}
                  />
                </Suspense>
              </AssistedApplicationActionSlotContext.Provider>
            )}
          </div>

          <p className="border-t border-edge pt-2 text-xs leading-snug text-muted">
            {t('jobBoard.pasteLink.termsSummary')} <AssistedApplicationLegalLinks />
          </p>
        </section>
      )}

      {/* The amount and the button stay on screen, as in the offer; the pay button is drawn in the slot below. */}
      {showPayment && !redirectUrl && (
        <div
          className="sticky bottom-0 z-10 -mx-4 mt-6 border-t border-edge bg-surface px-4 pb-[calc(env(safe-area-inset-bottom,0px)+0.375rem)] pt-2 sm:mx-0 sm:px-0 [@media(max-height:480px)]:static"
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
