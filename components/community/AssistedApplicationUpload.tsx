import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { CheckCircle2, CreditCard, Eye, FileText, Loader2, LockKeyhole, UploadCloud } from 'lucide-react';
import { useLocale, useTranslation } from '@/services/i18n';
import { AssistedApplicationLegalLinks } from '@/components/community/AssistedApplicationLegalLinks';
import { AssistedApplicationEmployerResponse } from '@/components/community/AssistedApplicationEmployerResponse';
import { parseEmployerResponse, parseEmployerResponseTimeline } from '@/services/assistedApplicationEmployerResponse';
import { buildPath } from '@/services/router';
import { SumUpPaymentSheet } from '@/components/community/SumUpPaymentWidget';
import AssistedApplicationCardPanel from '@/components/community/AssistedApplicationCardPanel';
import { preloadSumUpPaymentWidget } from '@/components/community/preloadSumUpPaymentWidget';
import { AssistedPostingClosedLink, POSTING_CLOSED_CODE, POSTING_CLOSED_MESSAGE_KEY } from '@/components/community/AssistedPostingClosedLink';
import { trackAssistedApplicationCompletionOnce } from '@/services/assistedApplicationCompletionTracking';
import { trackAssistedApplicationOrderConfirmedOnce } from '@/services/assistedApplicationOrderConfirmationTracking';
import { hasAssistedApplicationConsent, isAssistedApplicationOrderActive } from '@/functions/src/assistedApplicationConstants.js';
import { AssistedApplicationCandidateLinks, candidateLinkRows, cleanCandidateLinks, type CandidateLinkRow } from '@/components/community/AssistedApplicationCandidateLinks';
import { AssistedApplicationCandidateFacts, candidateFactsComplete as factsComplete, candidateFactsTooLong, cleanCandidateFacts, type CandidateFacts } from '@/components/community/AssistedApplicationCandidateFacts';
import { REPLAY_PRIVATE_ATTRS, REPLAY_PRIVATE_CLASS } from '@/services/replayPrivacy';
import { getAssistedPaymentResponseShape } from '@/services/assistedApplicationResponseShape';
import { loadUserCvProfile } from '@/services/profileFirestore';
import { reuseCandidateProfileCvForAssistedApplication } from '@/services/candidateJobProfile';
import {
  clearLocalAssistedApplicationPaymentAttempt,
  markAssistedApplicationPaymentAttempt,
  getAssistedApplicationPaymentRecoveryErrorCode,
  resumeAssistedApplicationPayment,
} from '@/services/assistedApplicationPaymentRecovery';
import {
  ASSISTED_APPLICATION_CONSENT_VERSION,
  ASSISTED_APPLICATION_PRICE_EUR_CENTS,
  normalizeAssistedApplicationCopyVariant,
  normalizeAssistedApplicationLayoutVariant,
  normalizeAssistedApplicationPriceVariant,
  trackAssistedApplicationEvent,
  type AssistedApplicationCopyVariant,
  type AssistedApplicationLayoutVariant,
  type AssistedApplicationPriceVariant,
  type AssistedApplicationVariant,
} from '@/services/assistedApplicationExperiment';
import { ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS } from '@/services/assistedApplicationPaymentOptions';
import UploadProblemNotice, { type FailedUpload } from '@/components/shared/UploadProblemNotice';
import { MAX_UPLOAD_BYTES, prepareUpload, problemOfError, safeUploadName, sendToStorage } from '@/services/uploadedFile';

const POLL_INTERVAL_MS = 2000;
const MAX_PAYMENT_POLL_INTERVAL_MS = 15000;

interface AssistedApplicationOrder {
  orderId?: string;
  userId?: string;
  jobId?: string;
  companyId?: string;
  companyName?: string;
  jobTitle?: string;
  experimentVariant?: AssistedApplicationVariant | 'offerwall_fallback';
  jobSource?: string;
  copyVariant?: AssistedApplicationCopyVariant;
  layoutVariant?: AssistedApplicationLayoutVariant;
  priceVariant?: AssistedApplicationPriceVariant;
  paymentStatus?: 'pending' | 'paid' | 'authorized' | 'charge_failed' | 'failed' | 'refunded' | string;
  paymentOption?: 'now' | 'on_submission' | string;
  /** «Paga dopo»: the card registration; `pending` until the server has seen SumUp confirm it. */
  paymentAuthorization?: { amountCents?: number };
  unpaidWithdrawal?: { status?: string; heldPayment?: object };
  submissionCharge?: { fallbackCheckoutAt?: number; dunning?: { closedAt?: number; closeReason?: string } };
  cardSetup?: { status?: string } | null;
  submissionStatus?: string;
  automationState?: string;
  retentionPurgingAt?: unknown;
  retentionPurgedAt?: unknown;
  jobUrl?: string;
  employerResponse?: unknown;
  employerResponseTimeline?: unknown;
  paymentFailureReason?: string | null;
  paymentProvider?: string;
  sumupCheckoutId?: string;
  consentVersion?: string | null;
  consentedAt?: unknown;
  cvStorageKey?: string | null;
  cvFileName?: string | null;
  cvUploadedAt?: unknown;
  /** The automation could read nothing in the CV: the file stays, another version may be given. */
  automationNeedsCv?: boolean | null;
  applicantName?: string | null;
  applicantEmail?: string | null;
  amountTotal?: number | string | null;
  /** The amount the order was opened at; a checkout of the order asks this. */
  expectedAmountCents?: number;
  candidateFacts?: CandidateFacts | null;
  candidateLinks?: Array<{ url: string; type: string }> | null;
}


type PageStatus = 'loading' | 'pending' | 'paid' | 'submitted' | 'tracking' | 'auth_required' | 'error';

export interface AssistedApplicationUploadProps {
  orderId: string;
  authUser?: any | null;
  onRequireAuth?: () => void;
}

function fileNameFromStorageKey(storageKey: string | null, orderId: string): string | null {
  const prefix = `assisted-application-uploads/${orderId}/`;
  if (!storageKey?.startsWith(prefix)) return null;
  const file = storageKey.slice(prefix.length);
  const match = file.match(/^\d+-(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[a-z0-9]{1,16})-(.+)$/i);
  return match?.[1] || null;
}

function randomFileToken(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {
    // Fall through for older browsers.
  }
  return Math.random().toString(36).slice(2, 14);
}

/** Open synchronously from the click so hosted Stripe Checkout is not blocked. */
function openPaymentWindow(): Window | null {
  if (typeof window === 'undefined' || typeof window.open !== 'function') return null;
  try {
    const checkoutWindow = window.open(
      'about:blank',
      '_blank',
      'popup,width=480,height=760,resizable=yes,scrollbars=yes',
    );
    if (checkoutWindow) {
      try { checkoutWindow.opener = null; } catch { /* browser may expose a read-only opener */ }
    }
    return checkoutWindow;
  } catch {
    return null;
  }
}

function closePaymentWindow(checkoutWindow: Window | null): void {
  try {
    if (!checkoutWindow || checkoutWindow.closed) return;
    checkoutWindow.close();
  } catch {
    // A browser can revoke the WindowProxy while a cross-origin checkout is opening.
  }
}

function canCompleteIntake(order: AssistedApplicationOrder): boolean {
  // A workflow starts at drafting and can retain awaiting_upload in the
  // order mirror. Its presence means intake has already completed.
  return order.submissionStatus === 'awaiting_upload' && !order.automationState
    && order.retentionPurgingAt == null && order.retentionPurgedAt == null;
}

function safeJobUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/** Orders opened as the Offerwall fallback belong to the rewarded arm. */
function variantForOrder(order: AssistedApplicationOrder | null): AssistedApplicationVariant {
  const variant = String(order?.experimentVariant || '');
  if (variant === 'assisted_application') return 'assisted_application';
  if (variant === 'offerwall_fallback') return 'rewarded_ad';
  return 'control';
}

function orderEventContext(order: AssistedApplicationOrder | null) {
  const copyVariant = normalizeAssistedApplicationCopyVariant(order?.copyVariant);
  const layoutVariant = normalizeAssistedApplicationLayoutVariant(order?.layoutVariant);
  const priceVariant = normalizeAssistedApplicationPriceVariant(order?.priceVariant);
  return {
    variant: variantForOrder(order),
    ...(copyVariant ? { copy_variant: copyVariant } : {}),
    ...(layoutVariant ? { layout_variant: layoutVariant } : {}),
    ...(priceVariant ? { price_variant: priceVariant } : {}),
    ...(order?.jobSource === 'external_link' ? { source: 'paste_link' } : {}),
    jobId: order?.jobId || 'unknown',
    companyId: order?.companyId || order?.companyName || 'unknown',
  };
}

/** Post-payment CV + mandate form; clients never receive a download URL. */
export default function AssistedApplicationUpload({
  orderId,
  authUser,
  onRequireAuth,
}: AssistedApplicationUploadProps) {
  const { t } = useTranslation();
  const [locale] = useLocale();
  const [status, setStatus] = useState<PageStatus>('loading');
  const [order, setOrder] = useState<AssistedApplicationOrder | null>(null);
  // «Paga dopo»: the charge after sending was refused; the fee is paid here with a normal checkout.
  const paymentBlocked = ['claimed', 'sending', 'sent', 'unknown'].includes(order?.unpaidWithdrawal?.status || '');
  const chargeFailed = !paymentBlocked && order?.paymentOption === 'on_submission' && !['withdrawn', 'refunded', 'closed'].includes(order.submissionStatus || '')
    && (!order.submissionCharge?.dunning?.closedAt || order.submissionCharge.dunning.closeReason === 'owner_kept')
    && (order.paymentStatus === 'charge_failed' || (order.paymentStatus === 'authorized'
      && Boolean(order.submissionCharge?.fallbackCheckoutAt)));
  const onSubmissionAmountCents = order?.paymentAuthorization?.amountCents || ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS;
  const onSubmissionPrice = new Intl.NumberFormat(({ it: 'it-IT', en: 'en-IE', de: 'de-DE', fr: 'fr-FR' } as Record<string, string>)[locale] || locale, {
    style: 'currency',
    currency: 'EUR',
  }).format(onSubmissionAmountCents / 100);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [facts, setFacts] = useState<CandidateFacts>({});
  const [links, setLinks] = useState<CandidateLinkRow[]>([]);
  const [linksPrefilled, setLinksPrefilled] = useState(false);
  const orderHasLinks = useRef(false);
  const [consent, setConsent] = useState(false);
  const [consentPersisted, setConsentPersisted] = useState(false);
  const [consentSaving, setConsentSaving] = useState(false);
  const [detailsSaved, setDetailsSaved] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [profileCvFileName, setProfileCvFileName] = useState<string | null>(null);
  const [profileCvLoading, setProfileCvLoading] = useState(false);
  const [reusingProfileCv, setReusingProfileCv] = useState(false);
  const [openingCv, setOpeningCv] = useState(false);
  const [cvStorageKey, setCvStorageKey] = useState<string | null>(null);
  const [cvProblem, setCvProblem] = useState<FailedUpload | null>(null);
  const [cvReplaced, setCvReplaced] = useState(false);
  const [cvFileName, setCvFileName] = useState<string | null>(null);
  const [submitBusy, setSubmitBusy] = useState(false);
  const [paymentResumeBusy, setPaymentResumeBusy] = useState(false);
  const [sumUpPayment, setSumUpPayment] = useState<{
    checkoutId: string;
    orderId: string;
    amountCents?: number;
    user: { uid?: string; getIdToken: () => Promise<string> };
  } | null>(null);
  const [sumUpPaymentBusy, setSumUpPaymentBusy] = useState(false);
  const [sumUpPaymentRecoveryStatus, setSumUpPaymentRecoveryStatus] = useState<'idle' | 'checking' | 'pending'>('idle');
  const [sumUpPaymentWidgetResetKey, setSumUpPaymentWidgetResetKey] = useState(0);
  const sumUpPaymentSubmissionLockRef = useRef(false);
  const [sumUpPaymentError, setSumUpPaymentError] = useState<string | null>(null);
  const cvInputRef = useRef<HTMLInputElement>(null);
  const paymentCompletionTracked = useRef(false);
  const autoResumedOrder = useRef<string | null>(null);
  const paymentResumeInFlight = useRef(false);
  const sumUpPaymentRecoveryCheckInFlight = useRef(false);
  const mounted = useRef(true);
  const pendingCheckoutWindow = useRef<Window | null>(null);
  const sumUpResponseIsActive = useRef<((payment: unknown) => boolean) | null>(null);
  const paymentContext = useRef({ orderId, authUid: authUser?.uid || null });
  paymentContext.current = { orderId, authUid: authUser?.uid || null };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      closePaymentWindow(pendingCheckoutWindow.current);
      pendingCheckoutWindow.current = null;
    };
  }, []);

  const readOrder = useCallback(async (): Promise<{ data: AssistedApplicationOrder; backendVerified: boolean } | null> => {
    const [{ getApp }, authModule, firestoreModule] = await Promise.all([
      import('@/services/firebase'),
      import('firebase/auth'),
      import('firebase/firestore'),
    ]);
    const auth = authModule.getAuth(await getApp());
    if (typeof auth.authStateReady === 'function') await auth.authStateReady();
    const currentUser = auth.currentUser || authUser;
    if (!currentUser) {
      setStatus('auth_required');
      return null;
    }
    const firestore = firestoreModule.getFirestore(await getApp());
    const orderRef = firestoreModule.doc(firestore, 'assisted_applications', orderId);
    try {
      const serverSnapshot = await firestoreModule.getDocFromServer(orderRef);
      if (!serverSnapshot.exists()) throw new Error('assisted_application_order_not_found');
      return { data: serverSnapshot.data() as AssistedApplicationOrder, backendVerified: true };
    } catch (error) {
      if ((error as { message?: string } | null)?.message === 'assisted_application_order_not_found') throw error;
      // Keep the order UI available from cache when the server cannot be reached. Cached state never confirms analytics.
      const cachedSnapshot = await firestoreModule.getDoc(orderRef);
      if (!cachedSnapshot.exists()) throw error;
      return { data: cachedSnapshot.data() as AssistedApplicationOrder, backendVerified: false };
    }
  }, [authUser, orderId]);

  const refreshOrder = useCallback(async () => {
    try {
      setError(null);
      const read = await readOrder();
      if (!read) return false;
      const { data, backendVerified } = read;
      if (backendVerified) {
        trackAssistedApplicationOrderConfirmedOnce(orderId, data, orderEventContext(data));
      }
      setOrder(data);
      setName((value) => value || data.applicantName || '');
      setFacts((value) => (factsComplete(value) ? value : { ...(data.candidateFacts || {}), ...value }));
      orderHasLinks.current = candidateLinkRows(data.candidateLinks).length > 0;
      setLinks((value) => (value.length ? value : candidateLinkRows(data.candidateLinks)));
      setEmail((value) => value || data.applicantEmail || '');
      setCvStorageKey(data.cvStorageKey || null);
      setCvFileName(data.cvFileName || null);
      // A mandate given under v1 still counts: the rules keep the stored version immutable.
      const hasPersistedConsent = hasAssistedApplicationConsent(data);
      setConsent(hasPersistedConsent);
      setConsentPersisted(hasPersistedConsent);
      // Only the initial intake may write awaiting_upload → ready. All later
      // states belong to the server workflow, including orders opened from email.
      if (isAssistedApplicationOrderActive(data) && !canCompleteIntake(data)) {
        setStatus('tracking');
        return true;
      }
      if (isAssistedApplicationOrderActive(data)) {
        setStatus('paid');
        // A registered card is not revenue: the purchase is counted when the fee is charged, not before.
        if (backendVerified && data.paymentStatus === 'paid' && !paymentCompletionTracked.current) {
          paymentCompletionTracked.current = true;
          trackAssistedApplicationCompletionOnce(orderId, {
            ...orderEventContext(data),
            price_eur_cents: Number(data.amountTotal ?? data.expectedAmountCents ?? ASSISTED_APPLICATION_PRICE_EUR_CENTS),
          });
        }
        return true;
      }
      const retryableSumUp = (data.paymentProvider === 'sumup'
        || (!data.paymentProvider && Boolean(data.sumupCheckoutId)))
        && data.paymentFailureReason === 'payment_not_confirmed';
      if (data.paymentStatus === 'failed'
        && (data.paymentFailureReason === 'checkout_session_expired' || retryableSumUp)) {
        setStatus('pending');
        return false;
      }
      if (data.paymentStatus === 'failed' || data.paymentStatus === 'refunded') {
        setStatus('error');
        setError(t('jobBoard.assisted.paymentFailed'));
        return true;
      }
      setStatus('pending');
      return false;
    } catch (error) {
      setStatus('error');
      // Signed in, but not with the account that paid: the rules refuse the
      // read. Say so, instead of a read error the buyer cannot act on.
      const denied = (error as { code?: string } | null)?.code === 'permission-denied';
      setError(t(denied ? 'jobBoard.assisted.wrongAccount' : 'jobBoard.assisted.loadError'));
      return false;
    }
  }, [readOrder, t]);

  useEffect(() => {
    let cancelled = false;
    let pollDelayMs = POLL_INTERVAL_MS;
    let timer: number | null = null;

    const poll = async () => {
      const settled = await refreshOrder();
      if (cancelled || settled) return;
      timer = window.setTimeout(poll, pollDelayMs);
      pollDelayMs = Math.min(pollDelayMs * 2, MAX_PAYMENT_POLL_INTERVAL_MS);
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [refreshOrder]);

  useEffect(() => {
    const userEmail = String(authUser?.email || '').trim();
    const displayName = String(authUser?.displayName || '').trim();
    if (userEmail) setEmail((value) => value || userEmail);
    if (displayName) setName((value) => value || displayName);
  }, [authUser]);

  const profileCvOrderReady = status === 'paid'
    && Boolean(order && canCompleteIntake(order) && !cvStorageKey);

  useEffect(() => {
    const uid = String(authUser?.uid || '').trim();
    if (!uid || !profileCvOrderReady) {
      setProfileCvFileName(null);
      setProfileCvLoading(false);
      return;
    }

    let cancelled = false;
    setProfileCvFileName(null);
    setProfileCvLoading(true);
    void loadUserCvProfile(uid)
      .then((profile) => {
        if (cancelled || profile?.userId !== uid) return;
        // The links of an earlier order, filled in for this one: the candidate checks and changes them.
        const savedLinks = candidateLinkRows(profile.candidateLinks);
        if (savedLinks.length && !orderHasLinks.current) {
          setLinks((value) => (value.length ? value : savedLinks));
          setLinksPrefilled(true);
        }
        if (profile.savedCv) {
          if (!profile.savedCv.deleting) setProfileCvFileName(profile.savedCv.fileName);
          return;
        }
        if ((profile.savedCv === null && profile.cvDocument?.sourceType !== 'candidate_profile')
          || !['ready', 'needs_review'].includes(profile.status)
          || !['candidate_profile', 'assisted_application', 'application_concierge'].includes(String(profile.cvDocument?.sourceType || ''))
          || !profile.cvDocument?.fileName) return;
        setProfileCvFileName(profile.cvDocument.fileName);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setProfileCvLoading(false);
      });

    return () => { cancelled = true; };
  }, [authUser?.uid, orderId, profileCvOrderReady]);

  const updateOrder = useCallback(async (data: Record<string, unknown>) => {
    const [{ getApp }, firestoreModule] = await Promise.all([
      import('@/services/firebase'),
      import('firebase/firestore'),
    ]);
    const firestore = firestoreModule.getFirestore(await getApp());
    await firestoreModule.updateDoc(
      firestoreModule.doc(firestore, 'assisted_applications', orderId),
      data,
    );
    // What is stored now decides whether an empty list must still be written (to take links back).
    if (Array.isArray(data.candidateLinks)) orderHasLinks.current = data.candidateLinks.length > 0;
  }, [orderId]);

  const handleResumePayment = useCallback(async (source: 'automatic' | 'manual' = 'manual') => {
    if (paymentResumeInFlight.current) return;
    if (order?.paymentProvider === 'sumup' || order?.sumupCheckoutId) {
      preloadSumUpPaymentWidget('sumup');
    }
    paymentResumeInFlight.current = true;
    const expectedAuthUid = authUser?.uid || null;
    const path = window.location.pathname;
    const linkedOrder = new URLSearchParams(window.location.search).get('assisted_application_order_id');
    const isActive = () => mounted.current && paymentContext.current.orderId === orderId
      && paymentContext.current.authUid === expectedAuthUid
      && window.location.pathname === path
      && new URLSearchParams(window.location.search).get('assisted_application_order_id') === linkedOrder;
    // Only legacy Stripe orders need a separate browser window. SumUp mounts
    // in the application, including when recovery starts without a click.
    const checkoutWindow = order?.paymentProvider === 'stripe' ? openPaymentWindow() : null;
    pendingCheckoutWindow.current = checkoutWindow;
    setPaymentResumeBusy(true);
    setError(null);
    trackAssistedApplicationEvent('checkout_resumed', {
      ...orderEventContext(order),
      resume_source: source,
    });
    try {
      const [{ getApp }, authModule] = await Promise.all([
        import('@/services/firebase'),
        import('firebase/auth'),
      ]);
      const auth = authModule.getAuth(await getApp());
      if (typeof auth.authStateReady === 'function') await auth.authStateReady();
      const currentUser = auth.currentUser || authUser;
      if (!isActive()) { closePaymentWindow(checkoutWindow); return; }
      if (!currentUser?.getIdToken) {
        closePaymentWindow(checkoutWindow);
        setStatus('auth_required');
        onRequireAuth?.();
        return;
      }
      if (paymentContext.current.authUid && paymentContext.current.authUid !== currentUser.uid) {
        closePaymentWindow(checkoutWindow);
        return;
      }
      const isSumUpOrder = order?.paymentProvider === 'sumup' || Boolean(order?.sumupCheckoutId);
      if (isSumUpOrder) {
        if (!order?.sumupCheckoutId) throw new Error('payment_processing');
        sumUpPaymentSubmissionLockRef.current = true;
        setSumUpPaymentRecoveryStatus('checking');
      }
      let result = await resumeAssistedApplicationPayment(orderId, currentUser, isSumUpOrder ? {
        verifyPaymentStatus: true,
        expectedCheckoutId: order?.sumupCheckoutId,
      } : {});
      // The existing order CTA is the explicit retry action. Only a server-confirmed EXPIRED checkout
      // may open its replacement; FAILED and unknown states stay blocked.
      if (source === 'manual' && result.status === 'terminal' && result.terminalStatus === 'EXPIRED'
        && result.paymentProvider === 'sumup' && result.checkoutId === order?.sumupCheckoutId) {
        result = await resumeAssistedApplicationPayment(orderId, currentUser, {
          verifyPaymentStatus: true,
          retryTerminalCheckout: true,
          expectedCheckoutId: result.checkoutId,
        });
      }
      if (!isActive() || auth.currentUser?.uid !== currentUser.uid) { closePaymentWindow(checkoutWindow); return; }
      pendingCheckoutWindow.current = null;
      if (result.status === 'paid') {
        if (order?.paymentProvider === 'sumup' || order?.sumupCheckoutId) {
          clearLocalAssistedApplicationPaymentAttempt(orderId, 'now');
        }
        closePaymentWindow(checkoutWindow);
        sumUpPaymentSubmissionLockRef.current = true;
        setSumUpPaymentRecoveryStatus('idle');
        setSumUpPaymentBusy(true);
        setSumUpPayment(null);
        await refreshOrder();
        return;
      }
      if (result.status === 'pending') {
        closePaymentWindow(checkoutWindow);
        sumUpResponseIsActive.current = null;
        sumUpPaymentSubmissionLockRef.current = true;
        setSumUpPaymentRecoveryStatus('pending');
        setSumUpPayment(null);
        setSumUpPaymentBusy(false);
        setSumUpPaymentError(null);
        setError(t('jobBoard.assisted.paymentProcessing'));
        return;
      }

      if (result.status === 'terminal') {
        closePaymentWindow(checkoutWindow);
        sumUpResponseIsActive.current = null;
        sumUpPaymentSubmissionLockRef.current = true;
        setSumUpPaymentRecoveryStatus('pending');
        setSumUpPayment(null);
        setSumUpPaymentBusy(false);
        setSumUpPaymentError(null);
        setError(t('jobBoard.assisted.paymentProcessing'));
        return;
      }

      if (result.paymentProvider === 'sumup' && result.checkoutId) {
        closePaymentWindow(checkoutWindow);
        clearLocalAssistedApplicationPaymentAttempt(orderId, 'now');
        const payment = { checkoutId: result.checkoutId, orderId, amountCents: result.amountCents, user: currentUser };
        sumUpResponseIsActive.current = (candidate) => candidate === payment && isActive()
          && auth.currentUser?.uid === currentUser.uid;
        sumUpPaymentSubmissionLockRef.current = false;
        setSumUpPaymentRecoveryStatus('idle');
        setSumUpPaymentBusy(false);
        setSumUpPaymentWidgetResetKey((key) => key + 1);
        setSumUpPayment(payment);
        setSumUpPaymentError(result.attemptEnded ? t('jobBoard.assisted.card.errorRefused') : null);
        return;
      }
      if (result.url) {
        let popupOpened = false;
        try {
          if (checkoutWindow && !checkoutWindow.closed) {
            checkoutWindow.location.replace(result.url);
            popupOpened = true;
          }
        } catch {
          // Fall through to the same-tab redirect if the WindowProxy was revoked.
        }
        if (!popupOpened) {
          closePaymentWindow(checkoutWindow);
          window.location.assign(result.url);
        }
        return;
      }
      throw new Error('payment_session_unavailable');
    } catch (resumeError) {
      closePaymentWindow(checkoutWindow);
      if (!isActive()) return;
      if (order?.paymentProvider === 'sumup' || order?.sumupCheckoutId) {
        sumUpPaymentSubmissionLockRef.current = true;
        setSumUpPaymentRecoveryStatus('pending');
        sumUpResponseIsActive.current = null;
        setSumUpPayment(null);
        setSumUpPaymentBusy(false);
      }
      const code = getAssistedApplicationPaymentRecoveryErrorCode(resumeError);
      const messageKey = code === 'job_unavailable'
        ? 'jobBoard.assisted.paymentJobUnavailable'
        : code === 'payment_processing'
          ? 'jobBoard.assisted.paymentProcessing'
          : 'jobBoard.assisted.paymentResumeError';
      setError(t(messageKey));
      trackAssistedApplicationEvent('checkout_failed', {
        ...orderEventContext(order),
        reason: code,
        resume_source: source,
        details: getAssistedPaymentResponseShape(resumeError),
      });
    } finally {
      if (pendingCheckoutWindow.current === checkoutWindow) pendingCheckoutWindow.current = null;
      if (isActive()) {
        paymentResumeInFlight.current = false;
        setPaymentResumeBusy(false);
      }
    }
  }, [order, orderId, authUser, onRequireAuth, refreshOrder, t]);

  useEffect(() => {
    const isSumUp = order?.paymentProvider === 'sumup'
      || (!order?.paymentProvider && Boolean(order?.sumupCheckoutId));
    if (status !== 'pending' || !isSumUp || autoResumedOrder.current === orderId) return;
    // Back from registering a card (the redirect carries the order id): the immediate-payment form must not open while
    // the server is still confirming the registration; the poll shows the new state as soon as it lands.
    const justRegistered = order?.cardSetup?.status === 'pending'
      && new URLSearchParams(window.location.search).get('assisted_application_order_id') === orderId;
    if (justRegistered) return;
    // One attempt per order: polling and closing the widget must not reopen it.
    // A failed attempt leaves the manual retry button available.
    autoResumedOrder.current = orderId;
    void handleResumePayment('automatic');
  }, [status, order, orderId, handleResumePayment]);

  const handleSumUpResponse = (type: string, body: unknown, widgetContext?: { checkoutId: string; noPaymentAttempt?: boolean }) => {
    if (!sumUpPayment || widgetContext?.checkoutId !== sumUpPayment.checkoutId
      || !sumUpResponseIsActive.current?.(sumUpPayment)) return;
    if (type === 'success') {
      sumUpResponseIsActive.current = null;
      sumUpPaymentSubmissionLockRef.current = true;
      setSumUpPaymentRecoveryStatus('idle');
      setSumUpPaymentBusy(true);
      setSumUpPaymentError(null);
      // The widget callback is not the source of truth: the webhook updates
      // Firestore, then the existing order poll renders the paid state.
      setSumUpPayment(null);
      setSumUpPaymentBusy(false);
      void refreshOrder();
      return;
    }
    if (type === 'sent' || type === 'auth-screen') {
      // A wallet pays without our button, so without `onSubmitStart`: the order is locked at its first answer.
      if (!sumUpPaymentSubmissionLockRef.current) {
        sumUpPaymentSubmissionLockRef.current = true;
        setSumUpPaymentRecoveryStatus('checking');
        setSumUpPaymentBusy(true);
        setSumUpPaymentError(null);
      }
      // The bank's step has no time limit: the read-only status check is the way out if it is abandoned.
      if (type === 'auth-screen') setSumUpPaymentRecoveryStatus('pending');
      return;
    }
    if (type === 'invalid') {
      // Nothing ever left the form (a wallet sheet closed, no method chosen): the panel says why and the
      // candidate pays again at once.
      if (widgetContext?.noPaymentAttempt && !sumUpPaymentSubmissionLockRef.current
        && sumUpPaymentRecoveryStatus === 'idle') return;
      // The current panel may correct native validation using its acknowledged marker; keep the order
      // pending here so another panel instance or a reload cannot inherit that local exception.
      sumUpPaymentSubmissionLockRef.current = true;
      setSumUpPaymentRecoveryStatus('pending');
      setSumUpPaymentBusy(false);
      setSumUpPaymentError(t('jobBoard.assisted.paymentProcessing'));
      return;
    }
    if (type === 'timeout' || type === 'fail' || type === 'error') {
      // SumUp's callback is not the order's settlement result. Unmount this
      // checkout submit stays locked until the order status check confirms retryability.
      sumUpPaymentSubmissionLockRef.current = true;
      setSumUpPaymentRecoveryStatus('pending');
      setSumUpPaymentBusy(false);
      setError(t('jobBoard.assisted.paymentProcessing'));
    }
  };

  /** The ad closed before anything was charged: the form leaves, the message and its link stay. */
  const showPostingClosed = useCallback(() => {
    sumUpResponseIsActive.current = null;
    setSumUpPayment(null);
    setSumUpPaymentBusy(false);
    setSumUpPaymentRecoveryStatus('pending');
    setError(t(POSTING_CLOSED_MESSAGE_KEY));
    trackAssistedApplicationEvent('checkout_failed', { ...orderEventContext(order), reason: POSTING_CLOSED_CODE });
  }, [order, t]);

  const checkSumUpPaymentStatus = useCallback(async () => {
    const payment = sumUpPayment;
    const responseIsActive = sumUpResponseIsActive.current;
    if (!payment || !sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryCheckInFlight.current
      || !responseIsActive?.(payment)) return;
    sumUpPaymentRecoveryCheckInFlight.current = true;
    setSumUpPaymentRecoveryStatus('checking');
    setSumUpPaymentError(null);
    try {
      const result = await resumeAssistedApplicationPayment(payment.orderId, payment.user, {
        verifyPaymentStatus: true,
        expectedCheckoutId: payment.checkoutId,
      });
      // As when the payment was opened: `authUser` may be missing while Firebase already has the session. Leaving
      // here for that would keep the check spinning forever; a change of account is caught by the last condition.
      const authUid = paymentContext.current.authUid;
      if (paymentContext.current.orderId !== payment.orderId
        || (authUid && payment.user.uid && authUid !== payment.user.uid)
        || !sumUpResponseIsActive.current?.(payment)) return;
      if (result.status === 'paid') {
        clearLocalAssistedApplicationPaymentAttempt(payment.orderId, 'now');
        sumUpResponseIsActive.current = null;
        setSumUpPayment(null);
        setSumUpPaymentBusy(true);
        setSumUpPaymentRecoveryStatus('idle');
        await refreshOrder();
        return;
      }
      if (result.status === 'pending') {
        setSumUpPaymentRecoveryStatus('pending');
        setSumUpPaymentBusy(false);
        setError(t('jobBoard.assisted.paymentProcessing'));
        return;
      }
      if (result.status === 'terminal') {
        sumUpResponseIsActive.current = null;
        setSumUpPayment(null);
        setSumUpPaymentBusy(false);
        setSumUpPaymentRecoveryStatus('pending');
        setError(t('jobBoard.assisted.paymentProcessing'));
        return;
      }
      if (result.paymentProvider === 'sumup' && result.status === 'open'
        && result.recoveryState === 'retryable' && result.checkoutId) {
        clearLocalAssistedApplicationPaymentAttempt(payment.orderId, 'now');
        // The retry is a payment of its own: it is heard as the first one was (same page, order and account),
        // while an answer still addressed to the previous attempt no longer matches.
        const retry = { ...payment, checkoutId: result.checkoutId, amountCents: result.amountCents ?? payment.amountCents };
        sumUpResponseIsActive.current = (candidate) => candidate === retry && responseIsActive(payment);
        setSumUpPayment(retry);
        sumUpPaymentSubmissionLockRef.current = false;
        setSumUpPaymentRecoveryStatus('idle');
        setSumUpPaymentBusy(false);
        setSumUpPaymentWidgetResetKey((key) => key + 1);
        setError(null);
        return;
      }
      setSumUpPaymentRecoveryStatus('pending');
      setSumUpPaymentBusy(false);
    } catch (checkError) {
      // The server says it only once SumUp confirmed that no payment is under way.
      if (getAssistedApplicationPaymentRecoveryErrorCode(checkError) === POSTING_CLOSED_CODE
        && sumUpResponseIsActive.current?.(payment)) {
        clearLocalAssistedApplicationPaymentAttempt(payment.orderId, 'now');
        showPostingClosed();
        return;
      }
      setSumUpPaymentRecoveryStatus('pending');
      setSumUpPaymentBusy(false);
      setError(t('jobBoard.assisted.paymentProcessing'));
    } finally {
      sumUpPaymentRecoveryCheckInFlight.current = false;
    }
  }, [refreshOrder, showPostingClosed, sumUpPayment, sumUpPaymentRecoveryStatus, t]);

  const closeSumUpPayment = () => {
    if (sumUpPaymentBusy) return;
    if (sumUpPaymentSubmissionLockRef.current && sumUpPaymentRecoveryStatus !== 'idle') {
      sumUpResponseIsActive.current = null;
      setSumUpPayment(null);
      setSumUpPaymentBusy(false);
      return;
    }
    sumUpResponseIsActive.current = null;
    setSumUpPayment(null);
    setSumUpPaymentError(null);
  };

  const handleConsentChange = (checked: boolean) => {
    if (!checked) {
      if (consentPersisted) {
        setConsent(true);
        return;
      }
      setConsent(false);
      return;
    }
    if (consentPersisted) {
      setConsent(true);
      return;
    }
    setConsent(true);
  };

  const handleConfirmConsent = async () => {
    if (!consent || consentPersisted || !isAssistedApplicationOrderActive(order)) return;
    setConsentSaving(true);
    setError(null);
    try {
      const firestoreModule = await import('firebase/firestore');
      await updateOrder({
        consentVersion: ASSISTED_APPLICATION_CONSENT_VERSION,
        consentedAt: firestoreModule.serverTimestamp(),
        updatedAt: firestoreModule.serverTimestamp(),
      });
      setConsent(true);
      setConsentPersisted(true);
      setOrder((current) => current ? {
        ...current,
        consentVersion: ASSISTED_APPLICATION_CONSENT_VERSION,
        consentedAt: new Date().toISOString(),
      } : current);
      trackAssistedApplicationEvent('consent_confirmed', {
        ...orderEventContext(order),
        consent_type: 'assisted_application_mandate',
        consent_version: ASSISTED_APPLICATION_CONSENT_VERSION,
      });
    } catch {
      setConsent(false);
      setError(t('jobBoard.assisted.consentError'));
    } finally {
      setConsentSaving(false);
    }
  };

  const candidateFactsComplete = factsComplete(facts);
  // What holds the CV back, in the candidate's words: a text past its limit is not «missing».
  const factsProblem = candidateFactsTooLong(facts) ? 'jobBoard.assisted.candidateFactsTooLong'
    : candidateFactsComplete ? null : 'jobBoard.assisted.candidateFactsRequired';
  const candidateFacts = () => cleanCandidateFacts(facts);
  // Only when there is something to say (or to take back): an order without links is written as before.
  const candidateLinksPatch = () => {
    const clean = cleanCandidateLinks(links);
    return clean.length || orderHasLinks.current ? { candidateLinks: clean } : {};
  };

  const handleSaveDetails = async () => {
    if (!order || !isAssistedApplicationOrderActive(order) || !consentPersisted) return;
    if (!name.trim() || !isValidEmail(email)) {
      setError(t('jobBoard.assisted.formError'));
      return;
    }
    setConsentSaving(true);
    setError(null);
    try {
      const currentRead = await readOrder();
      const current = currentRead?.data;
      if (!current || !isAssistedApplicationOrderActive(current) || !canCompleteIntake(current)) {
        await refreshOrder();
        return;
      }
      const firestoreModule = await import('firebase/firestore');
      await updateOrder({
        applicantName: name.trim(),
        applicantEmail: email.trim().toLowerCase(),
        applicantPhone: phone.trim() || null,
        ...(candidateFactsComplete ? { candidateFacts: candidateFacts() } : {}),
        ...candidateLinksPatch(),
        updatedAt: firestoreModule.serverTimestamp(),
      });
      setOrder((current) => current ? { ...current, applicantName: name.trim(), applicantEmail: email.trim().toLowerCase(), applicantPhone: phone.trim() || null } : current);
      // The permit, the nationality and the statements are saved together or not at all: «saved» must not cover them.
      const factsLeft = !candidateFactsComplete && Object.values(facts).some((value) => String(value || '').trim());
      setDetailsSaved(!factsLeft);
      if (factsLeft) setError(t(candidateFactsTooLong(facts) ? 'jobBoard.assisted.candidateFactsTooLong' : 'jobBoard.concierge.errors.candidate_facts_incomplete'));
    } catch {
      setError(t('jobBoard.assisted.dataSaveError'));
    } finally {
      setConsentSaving(false);
    }
  };

  // Nothing could be read in the CV: the file is saved, and the candidate may give another version of it.
  const needsAnotherCv = order?.automationNeedsCv === true;

  const handleFileChange = async (chosen: File | undefined) => {
    if (!chosen || !consentPersisted || !isAssistedApplicationOrderActive(order)
      || (cvStorageKey && !needsAnotherCv) || uploading || reusingProfileCv) return;

    if (!needsAnotherCv && factsProblem) {
      setError(t(factsProblem));
      // The file is kept here while the candidate fills them in.
      setCvProblem({ file: chosen, problem: 'notReady' });
      return;
    }

    setUploading(true);
    setError(null);
    setCvProblem(null);
    trackAssistedApplicationEvent('cv_upload_started', orderEventContext(order));
    try {
      // Any format is taken: what we cannot read is kept, and asked again in words if it is really needed.
      const { file, problem } = await prepareUpload(chosen);
      if (problem) {
        setCvProblem({ file: chosen, problem });
        trackAssistedApplicationEvent('cv_upload_failed', orderEventContext(order));
        return;
      }
      const firestoreModule = await import('firebase/firestore');
      const fileName = safeUploadName(file.name, 'cv');
      const fullPath = await sendToStorage(
        `assisted-application-uploads/${orderId}/${Date.now()}-${randomFileToken()}-${fileName}`,
        file,
      );
      await updateOrder({
        cvStorageKey: fullPath,
        cvFileName: fileName,
        cvUploadedAt: firestoreModule.serverTimestamp(),
        ...(needsAnotherCv ? {} : {
          ...(candidateFactsComplete ? { candidateFacts: candidateFacts() } : {}),
          ...candidateLinksPatch(),
        }),
        updatedAt: firestoreModule.serverTimestamp(),
      });
      setCvStorageKey(fullPath);
      setCvFileName(fileName);
      if (needsAnotherCv) {
        setOrder((current) => current ? { ...current, cvStorageKey: fullPath, cvFileName: fileName, automationNeedsCv: false } : current);
        setCvReplaced(true);
      }
      trackAssistedApplicationEvent('cv_upload_completed', orderEventContext(order));
    } catch (uploadError) {
      setCvProblem({ file: chosen, problem: problemOfError(uploadError) });
      trackAssistedApplicationEvent('cv_upload_failed', orderEventContext(order));
    } finally {
      setUploading(false);
    }
  };

  const handleReuseProfileCv = async () => {
    if (!profileCvFileName || !consentPersisted || !isAssistedApplicationOrderActive(order)
      || !order || !canCompleteIntake(order) || cvStorageKey || reusingProfileCv || uploading) return;
    if (factsProblem) {
      setError(t(factsProblem));
      return;
    }
    const uid = String(authUser?.uid || '').trim();
    if (!uid) {
      onRequireAuth?.();
      setError(t('jobBoard.assisted.profileCvReuseError'));
      return;
    }

    setReusingProfileCv(true);
    setError(null);
    try {
      const firestoreModule = await import('firebase/firestore');
      await updateOrder({
        candidateFacts: candidateFacts(),
        ...candidateLinksPatch(),
        updatedAt: firestoreModule.serverTimestamp(),
      });
      const result = await reuseCandidateProfileCvForAssistedApplication(uid, orderId);
      if (!result.cvStorageKey || !result.cvFileName) throw new Error('assisted_application_cv_reuse_unavailable');
      setCvStorageKey(result.cvStorageKey);
      setCvFileName(result.cvFileName);
      setOrder((current) => current ? {
        ...current,
        candidateFacts: candidateFacts(),
        cvStorageKey: result.cvStorageKey,
        cvFileName: result.cvFileName,
        cvUploadedAt: new Date().toISOString(),
      } : current);
      setProfileCvFileName(null);
    } catch {
      setError(t('jobBoard.assisted.profileCvReuseError'));
    } finally {
      setReusingProfileCv(false);
    }
  };

  const handleOpenCv = async () => {
    if (!cvStorageKey || openingCv) return;
    const previewWindow = window.open('about:blank', '_blank');
    if (!previewWindow) {
      setError(t('jobBoard.assisted.openCvError'));
      return;
    }
    previewWindow.opener = null;
    setOpeningCv(true);
    setError(null);
    try {
      const [{ getApp }, authModule] = await Promise.all([
        import('@/services/firebase'),
        import('firebase/auth'),
      ]);
      const auth = authModule.getAuth(await getApp());
      if (typeof auth.authStateReady === 'function') await auth.authStateReady();
      const currentUser = auth.currentUser || authUser;
      if (!currentUser?.getIdToken) throw new Error('assisted_application_auth_required');
      const { getAssistedApplicationCvUrl } = await import('@/services/assistedApplicationCvUrl');
      const url = await getAssistedApplicationCvUrl(orderId, currentUser);
      previewWindow.location.replace(url);
    } catch {
      previewWindow.close();
      setError(t('jobBoard.assisted.openCvError'));
    } finally {
      setOpeningCv(false);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!order || !isAssistedApplicationOrderActive(order) || !canCompleteIntake(order)
      || submitBusy || reusingProfileCv || !consentPersisted || !cvStorageKey) return;
    if (!name.trim() || !isValidEmail(email)) {
      setError(t('jobBoard.assisted.formError'));
      return;
    }
    if (candidateFactsTooLong(facts)) {
      setError(t('jobBoard.assisted.candidateFactsTooLong'));
      return;
    }

    setSubmitBusy(true);
    setError(null);
    try {
      const currentRead = await readOrder();
      const current = currentRead?.data;
      if (!current || !isAssistedApplicationOrderActive(current) || !canCompleteIntake(current)) {
        await refreshOrder();
        return;
      }
      const firestoreModule = await import('firebase/firestore');
      await updateOrder({
        applicantName: name.trim(),
        applicantEmail: email.trim().toLowerCase(),
        applicantPhone: phone.trim() || null,
        // Changed after the CV was given and not saved on its own: it leaves with the application too.
        ...(candidateFactsComplete ? { candidateFacts: candidateFacts() } : {}),
        ...candidateLinksPatch(),
        cvStorageKey,
        submissionStatus: 'ready_for_manual_submission',
        submittedAt: firestoreModule.serverTimestamp(),
        updatedAt: firestoreModule.serverTimestamp(),
      });
      setStatus('submitted');
      trackAssistedApplicationEvent('manual_submission_queued', orderEventContext(order));
    } catch {
      // A server transition can win after our read. The rules reject the stale
      // write; show the current state without retrying or queueing another send.
      const currentRead = await readOrder().catch(() => null);
      const current = currentRead?.data;
      if (current && !canCompleteIntake(current)) {
        await refreshOrder();
        return;
      }
      setError(t('jobBoard.assisted.submitError'));
    } finally {
      setSubmitBusy(false);
    }
  };

  const jobUrl = safeJobUrl(order?.jobUrl);
  const jobTitle = order?.jobTitle || t('jobBoard.assisted.jobFallback');
  const displayedCvFileName = cvFileName || fileNameFromStorageKey(cvStorageKey, orderId);
  const uploadedCvCard = cvStorageKey ? (
    <div className="rounded-xl border border-success-border bg-success-subtle p-4">
      <div role="status" className="flex items-start gap-3">
        <FileText className="mt-0.5 h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-heading">{t('jobBoard.assisted.fileSelected')}</p>
          <p className="mt-1 break-all text-sm font-semibold text-heading">{displayedCvFileName || t('jobBoard.assisted.fileNameUnavailable')}</p>
          <p className="mt-2 flex items-center gap-1.5 text-xs leading-5 text-subtle">
            <LockKeyhole className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t('jobBoard.assisted.fileHint')}
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={() => { void handleOpenCv(); }}
        disabled={openingCv}
        className="mt-3 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-edge bg-surface px-4 py-2 text-sm font-semibold text-body hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-wait disabled:opacity-60"
      >
        {openingCv ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
        {t(openingCv ? 'jobBoard.assisted.openingCv' : 'jobBoard.assisted.openCv')}
      </button>
    </div>
  ) : null;

  const cvPickerDisabled = !consentPersisted || (Boolean(cvStorageKey) && !needsAnotherCv) || consentSaving || uploading || reusingProfileCv || submitBusy;
  const cvPicker = (
    <>
      <button
        type="button"
        onClick={() => cvInputRef.current?.click()}
        disabled={cvPickerDisabled}
        aria-controls="assisted-application-cv-input"
        aria-describedby="assisted-application-cv-hint"
        className="flex min-h-[44px] w-full items-center gap-3 text-left text-sm font-semibold text-accent disabled:cursor-not-allowed disabled:text-muted"
      >
        <UploadCloud className="h-5 w-5 shrink-0" aria-hidden="true" />
        <span>{t(needsAnotherCv ? 'jobBoard.assisted.cvUnreadable.cta' : 'jobBoard.assisted.fileCta')}</span>
      </button>
      <input
        ref={cvInputRef}
        id="assisted-application-cv-input"
        type="file"
        disabled={cvPickerDisabled}
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          void handleFileChange(file);
        }}
        className="sr-only"
      />
      <div id="assisted-application-cv-hint" className="mt-2 space-y-1 text-xs text-muted">
        <p>{t('upload.anyFormat', { mb: MAX_UPLOAD_BYTES / (1024 * 1024) })}</p>
        <p className="flex items-center gap-1.5">
          <LockKeyhole className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t('jobBoard.assisted.fileHint')}
        </p>
      </div>
      {uploading && <p role="status" className="mt-2 text-xs text-accent">{t('jobBoard.assisted.uploading')}</p>}
      <UploadProblemNotice failed={cvProblem} onRetry={(file) => { void handleFileChange(file); }} disabled={cvPickerDisabled} />
    </>
  );

  // The order and the candidate's CV: never in a session replay.
  return (
    <main className={`${REPLAY_PRIVATE_CLASS} mx-auto max-w-2xl px-4 py-8 sm:py-12`} {...REPLAY_PRIVATE_ATTRS}>
      <section className="rounded-2xl border border-edge bg-surface p-5 sm:p-7 space-y-6">
        <div className="flex items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-subtle text-accent">
            <FileText className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-accent">{t('jobBoard.assisted.pageEyebrow')}</p>
            <h1 className="mt-1 text-2xl font-bold font-display text-heading">{t(status === 'tracking' ? 'jobBoard.assisted.trackingTitle' : 'jobBoard.assisted.pageTitle')}</h1>
            <p className="mt-1 text-sm text-subtle">{jobTitle}</p>
          </div>
        </div>

        {status === 'loading' && (
          <div className="flex items-center gap-2 text-sm text-subtle" role="status">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {t('jobBoard.assisted.loading')}
          </div>
        )}

        {status === 'auth_required' && (
          <div className="space-y-3 rounded-xl border border-info-border bg-info-subtle/60 p-4">
            <p className="text-sm text-body">{t('jobBoard.assisted.authRequired')}</p>
            <button type="button" onClick={onRequireAuth} className="min-h-[44px] rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent">
              {t('jobBoard.assisted.authCta')}
            </button>
          </div>
        )}

        {status === 'pending' && (
          <div className="flex flex-col gap-4 rounded-xl border border-warning-border bg-warning-subtle/60 p-4 sm:flex-row sm:items-start" role="status">
            <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-warning" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-3">
              <p className="text-sm leading-relaxed text-body">{t('jobBoard.assisted.pending')}</p>
              <button
                type="button"
                onClick={() => { void handleResumePayment(); }}
                disabled={paymentResumeBusy}
                aria-busy={paymentResumeBusy}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-wait disabled:opacity-60"
              >
                {paymentResumeBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CreditCard className="h-4 w-4" aria-hidden="true" />}
                {t(paymentResumeBusy ? 'jobBoard.assisted.pendingStarting' : 'jobBoard.assisted.pendingCta')}
              </button>
            </div>
          </div>
        )}

        {order?.unpaidWithdrawal?.heldPayment && <p role="status">{t('jobBoard.assisted.paymentProcessing')}</p>}
        {chargeFailed && (status === 'paid' || status === 'tracking') && (
          <div className="space-y-3 rounded-xl border border-warning-border bg-warning-subtle/60 p-4" role="status" data-testid="assisted-application-charge-failed">
            <p className="text-sm leading-relaxed text-body">{t('jobBoard.assisted.chargeFailed.body', { amount: onSubmissionPrice })}</p>
            <button
              type="button"
              onClick={() => { void handleResumePayment(); }}
              disabled={paymentResumeBusy}
              aria-busy={paymentResumeBusy}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-wait disabled:opacity-60"
            >
              {paymentResumeBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CreditCard className="h-4 w-4" aria-hidden="true" />}
              {t('jobBoard.assisted.chargeFailed.cta', { amount: onSubmissionPrice })}
            </button>
          </div>
        )}

        {status === 'tracking' && order && (
          <div className="space-y-4">
            <p className="text-sm leading-relaxed text-body" role="status">
              {t(order.submissionStatus === 'submitted' || order.automationState === 'submitted'
                ? 'jobBoard.assisted.review.submitted'
                : order.submissionStatus === 'withdrawn' || order.automationState === 'withdrawn'
                  ? 'jobBoard.assisted.review.withdrawn'
                  : 'jobBoard.assisted.trackingBody')}
            </p>
            <AssistedApplicationEmployerResponse
              response={parseEmployerResponse(order.employerResponse)}
              timeline={parseEmployerResponseTimeline(order.employerResponseTimeline) || []}
            />
            {needsAnotherCv && (
              <div className="space-y-3 rounded-xl border border-warning-border bg-warning-subtle/60 p-4" data-testid="assisted-application-cv-unreadable">
                <div role="status" className="space-y-1 text-sm leading-relaxed text-body">
                  <p className="font-semibold text-heading">{t('jobBoard.assisted.cvUnreadable.title')}</p>
                  <p>{t('jobBoard.assisted.cvUnreadable.body')}</p>
                </div>
                {cvPicker}
              </div>
            )}
            {cvReplaced && !needsAnotherCv && (
              <p role="status" className="rounded-xl border border-success-border bg-success-subtle p-4 text-sm leading-relaxed text-body">{t('jobBoard.assisted.cvUnreadable.replaced')}</p>
            )}
            {uploadedCvCard}
            <a
              href={`${buildPath({ activeTab: 'profile' }, locale)}?profile_view=applications`}
              className="inline-flex min-h-[44px] items-center rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent"
            >
              {t('jobBoard.assisted.trackingCta')}
            </a>
            {jobUrl && (
              <a
                href={jobUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-[44px] items-center text-sm font-semibold text-link hover:underline"
              >
                {t('jobBoard.concierge.openJob')}
              </a>
            )}
          </div>
        )}

        {(status === 'paid' || status === 'submitted') && order && (
          <>
            <div className="flex items-start gap-3 rounded-xl border border-success-border bg-success-subtle p-4">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
              <p className="text-sm leading-relaxed text-body">
                {order.paymentStatus === 'authorized' && order.paymentOption === 'on_submission'
                  ? t('jobBoard.assisted.paidConfirmedAuthorized', { amount: onSubmissionPrice })
                  : t('jobBoard.assisted.paidConfirmed')}
              </p>
            </div>

            {status === 'submitted' ? (
              <>
                <div className="space-y-3" role="status">
                  <h2 className="text-lg font-bold text-heading">{t('jobBoard.assisted.submittedTitle')}</h2>
                  <p className="text-sm leading-relaxed text-subtle">{t('jobBoard.assisted.submittedBody')}</p>
                </div>
                {uploadedCvCard}
              </>
            ) : (
              <form className="space-y-5" onSubmit={handleSubmit}>
                <details className="rounded-xl border border-info-border bg-info-subtle/60 text-sm leading-relaxed text-body">
                  <summary className="cursor-pointer rounded-xl p-4 font-semibold text-heading focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                    {t('jobBoard.assisted.privacyNoticeSummary')}
                  </summary>
                  <p className="px-4 pb-4">{t('jobBoard.assisted.privacyNotice')}</p>
                </details>

                {consentPersisted ? (
                  <>
                    <div role="status" className="rounded-xl border border-success-border bg-success-subtle p-4 text-sm text-body">
                      <div className="flex items-start gap-3">
                        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
                        <div>
                          <p className="font-semibold text-heading">{t('jobBoard.assisted.consentRecorded')}</p>
                        </div>
                      </div>
                      <AssistedApplicationLegalLinks className="mt-3 block pl-8 text-xs text-muted" />
                    </div>

                    <section className="space-y-4" aria-labelledby="assisted-application-upload-heading">
                      <h2 id="assisted-application-upload-heading" className="text-lg font-semibold text-heading">
                        {t('jobBoard.assisted.uploadStepTitle')}
                      </h2>
                      <div className="grid gap-4 sm:grid-cols-2">
                        <label className="text-sm font-medium text-body">
                          {t('jobBoard.assisted.name')}
                          <input value={name} onChange={(event) => { setName(event.target.value); setDetailsSaved(false); }} className="mt-1 w-full rounded-lg border border-edge bg-surface px-3 py-2.5 text-sm text-heading" autoComplete="name" required />
                        </label>
                        <label className="text-sm font-medium text-body">
                          {t('jobBoard.assisted.email')}
                          <input type="email" value={email} onChange={(event) => { setEmail(event.target.value); setDetailsSaved(false); }} className="mt-1 w-full rounded-lg border border-edge bg-surface px-3 py-2.5 text-sm text-heading" autoComplete="email" required />
                        </label>
                      </div>
                      <label className="block text-sm font-medium text-body">
                        {t('jobBoard.assisted.phone')}
                        <input value={phone} onChange={(event) => { setPhone(event.target.value); setDetailsSaved(false); }} className="mt-1 w-full rounded-lg border border-edge bg-surface px-3 py-2.5 text-sm text-heading" autoComplete="tel" />
                      </label>
                      <AssistedApplicationCandidateFacts value={facts} onChange={(value) => { setFacts(value); setDetailsSaved(false); }} locale={locale} />
                      <AssistedApplicationCandidateLinks value={links} onChange={(value) => { setLinks(value); setDetailsSaved(false); }} prefilled={linksPrefilled} disabled={consentSaving || uploading || reusingProfileCv || submitBusy} />

                      <div className="flex flex-wrap items-center gap-3">
                        <button type="button" onClick={() => { void handleSaveDetails(); }} disabled={!consentPersisted || consentSaving || uploading || reusingProfileCv || submitBusy} className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg border border-edge px-4 py-2 text-sm font-semibold text-body hover:border-accent disabled:cursor-not-allowed disabled:opacity-50">
                          {consentSaving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                          {t('jobBoard.assisted.saveData')}
                        </button>
                        {detailsSaved && <span className="inline-flex items-center gap-1 text-xs font-medium text-success"><CheckCircle2 size={14} aria-hidden="true" />{t('jobBoard.assisted.dataSaved')}</span>}
                      </div>

                      {cvStorageKey ? uploadedCvCard : (
                        <div className="rounded-xl border border-dashed border-accent-border p-4">
                          <>
                            {profileCvFileName && (
                              <div className="mb-3 rounded-lg border border-edge bg-surface-raised p-3">
                                <p className="break-all text-sm font-medium text-body">
                                  {t('jobBoard.assisted.profileCvAvailable', { fileName: profileCvFileName })}
                                </p>
                                <button
                                  type="button"
                                  onClick={() => { void handleReuseProfileCv(); }}
                                  disabled={!consentPersisted || Boolean(factsProblem) || consentSaving || uploading || reusingProfileCv || submitBusy}
                                  aria-describedby={factsProblem ? 'assisted-profile-cv-blocked' : undefined}
                                  className="mt-2 inline-flex min-h-[42px] items-center gap-2 rounded-lg border border-edge bg-surface px-3 py-2 text-sm font-semibold text-accent hover:border-accent disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  {reusingProfileCv
                                    ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                    : <FileText className="h-4 w-4" aria-hidden="true" />}
                                  {t(reusingProfileCv ? 'jobBoard.assisted.profileCvReusing' : 'jobBoard.assisted.useProfileCv')}
                                </button>
                                {factsProblem && (
                                  <p id="assisted-profile-cv-blocked" className="mt-2 text-sm leading-relaxed text-warning">{t(factsProblem)}</p>
                                )}
                                <p className="mt-2 text-xs leading-relaxed text-subtle">
                                  {t('jobBoard.assisted.profileCvNewHint')}
                                </p>
                              </div>
                            )}
                            {profileCvLoading && (
                              <p role="status" className="mb-2 text-xs text-subtle">
                                {t('jobBoard.assisted.profileCvLoading')}
                              </p>
                            )}
                            {cvPicker}
                          </>
                        </div>
                      )}
                      <p className="text-xs leading-relaxed text-subtle" data-testid="assisted-application-email-alternative">
                        {t('jobBoard.assisted.emailAlternative')}
                      </p>

                      <button
                        type="submit"
                        disabled={!consentPersisted || !cvStorageKey || consentSaving || uploading || reusingProfileCv || submitBusy}
                        className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-lg bg-accent px-4 py-3 text-sm font-semibold text-on-accent hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {submitBusy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                        {t('jobBoard.assisted.submit')}
                      </button>
                    </section>
                  </>
                ) : (
                  <>
                    <label className="flex items-start gap-3 rounded-xl border border-edge bg-surface-alt p-4 text-sm text-body">
                      <input
                        type="checkbox"
                        checked={consent}
                        onChange={(event) => handleConsentChange(event.target.checked)}
                        disabled={consentSaving || uploading || submitBusy}
                        className="mt-1 h-4 w-4 shrink-0"
                      />
                      <span>{t('jobBoard.assisted.consent', { jobTitle, companyName: order.companyName || '' })}</span>
                    </label>
                    <AssistedApplicationLegalLinks className="-mt-3 block px-4 text-xs text-muted" />
                    <button
                      type="button"
                      onClick={() => { void handleConfirmConsent(); }}
                      disabled={!consent || consentSaving || uploading || submitBusy}
                      className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {consentSaving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      {t('jobBoard.assisted.confirmConsent')}
                    </button>
                  </>
                )}
              </form>
            )}
          </>
        )}

        {error && (
          <div role="alert" className="rounded-xl border border-danger-border bg-danger-subtle p-3 text-sm text-danger">
            {error}
            <AssistedPostingClosedLink message={error} />
            {status === 'error' && <button type="button" onClick={() => { setStatus('loading'); void refreshOrder(); }} className="ml-2 font-semibold underline">{t('jobBoard.assisted.retry')}</button>}
          </div>
        )}
      </section>
      {sumUpPayment && !paymentBlocked && order?.submissionStatus !== 'withdrawn' && (
        <SumUpPaymentSheet onClose={closeSumUpPayment} busy={sumUpPaymentBusy || sumUpPaymentSubmissionLockRef.current}>
          <AssistedApplicationCardPanel
            option="now"
            checkoutId={sumUpPayment.checkoutId}
            locale={locale}
            amountCents={sumUpPayment.amountCents ?? (chargeFailed ? onSubmissionAmountCents : order?.expectedAmountCents)}
            onResponse={handleSumUpResponse}
            onError={() => {
              if (sumUpPaymentSubmissionLockRef.current) {
                setSumUpPaymentRecoveryStatus('pending');
                setSumUpPaymentBusy(false);
              }
              setSumUpPaymentError(t('jobBoard.assisted.paymentResumeError'));
              setError(t('jobBoard.assisted.paymentResumeError'));
            }}
            onCheckPayment={checkSumUpPaymentStatus}
            paymentCheckStatus={sumUpPaymentRecoveryStatus}
            widgetResetKey={sumUpPaymentWidgetResetKey}
            onSubmitStart={async (widgetContext) => {
              if (!widgetContext || widgetContext.checkoutId !== sumUpPayment.checkoutId
                || sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryStatus !== 'idle') return false;
              sumUpPaymentSubmissionLockRef.current = true;
              setSumUpPaymentRecoveryStatus('checking');
              setSumUpPaymentBusy(true);
              setSumUpPaymentError(null);
              try {
                await markAssistedApplicationPaymentAttempt(
                  sumUpPayment.orderId, sumUpPayment.checkoutId, 'now', locale, sumUpPayment.user,
                );
                return true;
              } catch (markerError) {
                sumUpPaymentSubmissionLockRef.current = true;
                setSumUpPaymentRecoveryStatus('pending');
                setSumUpPaymentBusy(false);
                if (getAssistedApplicationPaymentRecoveryErrorCode(markerError) === POSTING_CLOSED_CODE) {
                  showPostingClosed();
                  return false;
                }
                setSumUpPaymentError(t('jobBoard.assisted.paymentProcessing'));
                setError(t('jobBoard.assisted.paymentProcessing'));
                return false;
              }
            }}
            onClose={closeSumUpPayment}
            error={sumUpPaymentError}
            busy={sumUpPaymentBusy || sumUpPaymentSubmissionLockRef.current}
          />
        </SumUpPaymentSheet>
      )}
    </main>
  );
}
