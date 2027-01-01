import { AssistedApplicationEmployerResponse } from '@/components/community/AssistedApplicationEmployerResponse';
import { getHouseAdAttribution, trackHouseAdLanding } from '@/services/houseAdAttribution';
import { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react';
import type { ReactNode } from 'react';
import { ArrowRight, BriefcaseBusiness, CheckCircle2, ChevronDown, Clock3, FileText, Loader2, Plus, ShieldCheck, Sparkles, Target, UploadCloud, X, XCircle } from 'lucide-react';
import { useLocale, useTranslation } from '@/services/i18n';
import { useApplicationContactsPromise } from '@/services/applicationContactsPromise';
import { conciergeServiceHref, conciergeProposalJobHref } from '@/services/applicationConciergeNavigation';
import { Analytics } from '@/services/analyticsProxy';
import { REPLAY_PRIVATE_ATTRS, REPLAY_PRIVATE_CLASS } from '@/services/replayPrivacy';
import { getAuthEmail, signInWithCustomAuthToken } from '@/services/authService';
import { loadEnrichmentProfileFields } from '@/services/profileFirestore';
import { residenceApplicationFields, residenceLocationForEditor, residenceProfilePrefill } from '@/services/residenceLocalities';
import { createApplicationConciergeCheckout } from '@/services/applicationConciergeCheckout';
import { captureMetaAdsAttribution, trackMetaPixelEvent } from '@/services/metaPixel';
import SumUpPaymentWidget from '@/components/community/SumUpPaymentWidget';
import SignupPromptModal, { requestConciergeAccessLink } from '@/components/community/SignupPromptModal';
import ResidenceLocationInput from '@/components/community/ResidenceLocationInput';
import { AssistedApplicationLegalLinks } from '@/components/community/AssistedApplicationLegalLinks';
import PasteLinkCallout from '@/components/community/PasteLinkCallout';
import { AssistedApplicationCandidateFacts, candidateFactsComplete, cleanCandidateFacts, type CandidateFacts } from '@/components/community/AssistedApplicationCandidateFacts';
import TextLimitHint from '@/components/shared/TextLimitHint';
import { useTextDraft } from '@/hooks/useTextDraft';
import { textDraftScope } from '@/services/textDrafts';
import { asksForSensitiveData } from '@/functions/src/lib/sensitiveQuestion.js';
import {
  openApplicationConciergeChildReview,
  acceptApplicationConciergeProposal,
  declineApplicationConciergeProposal,
  submitApplicationConciergeProposalInterest,
  recordApplicationConciergeConsent,
  fetchApplicationConciergeService,
  recoverApplicationConciergePaymentSession,
  getCandidateVisibleApplicationConciergeProposals,
  conciergeProposalDisplayStatus,
  groupApplicationConciergeProposals,
  saveApplicationConciergeProfile,
  saveApplicationConciergeCandidateLanguageFacts,
  type ApplicationConciergeProposal,
  type ApplicationConciergeService,
  getCandidateVisibleConciergeClarificationTasks,
} from '@/services/applicationConciergeService';
import UploadProblemNotice, { type FailedUpload } from '@/components/shared/UploadProblemNotice';
import { MAX_UPLOAD_BYTES, prepareUpload, safeUploadName, sendToStorage } from '@/services/uploadedFile';

const ChildApplicationReview = lazy(() => import('@/components/community/AssistedApplicationReview'));

const APPLICATION_CONCIERGE_PRICE_EUR_CENTS = 3999;
const POLL_MS = 3500;
// Completed services can receive new proposals or employer updates later.
// Keep the visible page fresh enough for an employer reply, and refresh
// immediately when the user returns. The request is read-only and bounded by
// the existing in-flight guard.
const SETTLED_REFRESH_MS = 15_000;
const FOREGROUND_REFRESH_COOLDOWN_MS = 5_000;
// The current Google tag batches custom hits for 5s after processing.
// Leave a small scheduling margin and bound an unavailable SDK after the API.
const CHECKOUT_TELEMETRY_BATCH_WINDOW_MS = 5250;
const CANDIDATE_LANGUAGE_OPTIONS = [
  ['ar', 'Arabic'], ['sq', 'Albanian'], ['bs', 'Bosnian'], ['bg', 'Bulgarian'], ['zh', 'Chinese'],
  ['hr', 'Croatian'], ['cs', 'Czech'], ['da', 'Danish'], ['nl', 'Dutch'], ['en', 'English'],
  ['fi', 'Finnish'], ['fr', 'French'], ['de', 'German'], ['el', 'Greek'], ['he', 'Hebrew'], ['hi', 'Hindi'],
  ['hu', 'Hungarian'], ['id', 'Indonesian'], ['it', 'Italian'], ['ja', 'Japanese'], ['ko', 'Korean'],
  ['no', 'Norwegian'], ['fa', 'Persian'], ['pl', 'Polish'], ['pt', 'Portuguese'], ['ro', 'Romanian'],
  ['rm', 'Romansh'], ['ru', 'Russian'], ['sr', 'Serbian'], ['sk', 'Slovak'], ['es', 'Spanish'],
  ['sv', 'Swedish'], ['sw', 'Swahili'], ['th', 'Thai'], ['tr', 'Turkish'], ['uk', 'Ukrainian'], ['ur', 'Urdu'],
  ['vi', 'Vietnamese'],
] as const;
const CANDIDATE_LANGUAGE_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'native', 'unknown'] as const;
const MAX_CANDIDATE_LANGUAGES = 20;
type CandidateLanguageCode = (typeof CANDIDATE_LANGUAGE_OPTIONS)[number][0];
type CandidateLanguageLevel = (typeof CANDIDATE_LANGUAGE_LEVELS)[number];
const MATCHING_STATES = new Set(['queued', 'processing', 'running']);
const ACTIVATION_INTENT_KEY = 'application-concierge-activation-intent';
const ACTIVATION_INTENT_TTL_MS = 60 * 60 * 1000;

export interface ApplicationConciergePortalProps {
  serviceId?: string | null;
  /** Owner-only admin snapshot; never authenticates or mutates a candidate session. */
  previewService?: ApplicationConciergeService;
  locationSearch?: string;
  entry?: boolean;
  authUser?: any | null;
  authLoading?: boolean;
  onRequireAuth?: () => void;
}

function randomToken(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {
    // Fall back below.
  }
  return Math.random().toString(36).slice(2, 14);
}

function requestKeyForUser(userId: string): string {
  const storageKey = `application-concierge-checkout:${userId}`;
  try {
    const stored = window.sessionStorage.getItem(storageKey);
    if (stored && /^concierge-[A-Za-z0-9_-]{8,128}$/.test(stored)) return stored;
    const created = `concierge-${randomToken()}`;
    window.sessionStorage.setItem(storageKey, created);
    return created;
  } catch {
    return `concierge-${randomToken()}`;
  }
}

function clearRequestKeyForUser(userId: string): void {
  try {
    window.sessionStorage.removeItem(`application-concierge-checkout:${userId}`);
  } catch {
    // The request key is only a resume convenience; payment handling is server-side.
  }
}

/**
 * Survives the LinkedIn redirect and the email link, which opens a new tab, so
 * the click on "activate" resumes after sign-in. Bounded: an old click must
 * never open a payment form on a later visit.
 */
function saveActivationIntent(): void {
  try {
    window.localStorage.setItem(ACTIVATION_INTENT_KEY, String(Date.now()));
  } catch {
    // Without storage the visitor just clicks the button again after sign-in.
  }
}

function readActivationIntent(): boolean {
  try {
    const savedAt = Number(window.localStorage.getItem(ACTIVATION_INTENT_KEY));
    return savedAt > 0 && Date.now() - savedAt < ACTIVATION_INTENT_TTL_MS;
  } catch {
    return false;
  }
}

function clearActivationIntent(): void {
  try {
    window.localStorage.removeItem(ACTIVATION_INTENT_KEY);
  } catch {
    // Best effort; the TTL bounds a stale intent.
  }
}

function errorKey(error: unknown): string {
  const value = error instanceof Error ? error.message : '';
  return /^[a-z][a-z0-9_.:/-]{0,63}$/.test(value) ? value : 'generic';
}

function isPending(service: ApplicationConciergeService | null): boolean {
  return service?.paymentStatus === 'pending' || service?.serviceStatus === 'awaiting_payment';
}

function isRetryablePayment(service: ApplicationConciergeService | null): boolean {
  return service?.paymentStatus === 'failed' && (service.checkoutSessionStatus === 'expired'
    || (service.paymentProvider === 'sumup' && service.checkoutSessionStatus === 'failed'));
}

export default function ApplicationConciergePortal({
  serviceId = null,
  locationSearch = typeof window === 'undefined' ? '' : window.location.search,
  entry = false,
  authUser = null,
  authLoading = false,
  onRequireAuth,
  previewService,
}: ApplicationConciergePortalProps) {
  const { t, revision: translationRevision } = useTranslation();
  const [locale] = useLocale();
  const contactsPromise = useApplicationContactsPromise();
  const formattedPrice = useMemo(
    () => new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(APPLICATION_CONCIERGE_PRICE_EUR_CENTS / 100),
    [locale],
  );
  const [service, setService] = useState<ApplicationConciergeService | null>(previewService || null);
  const [childReview, setChildReview] = useState<{ childId: string; token: string } | null>(null);
  const [childReviewError, setChildReviewError] = useState(false);
  const requestedChildId = new URLSearchParams(locationSearch).get('application_concierge_application_id');
  const childReviewToken = childReview?.childId === requestedChildId ? childReview.token : null;
  const childProposalId = service?.proposals.find(proposal => (proposal.status === 'accepted' || proposal.withdrawnAt) && proposal.childApplicationId === requestedChildId)?.proposalId || null;
  const [currentUser, setCurrentUser] = useState<any | null>(authUser);
  const [loading, setLoading] = useState(Boolean(serviceId) && !previewService);
  const [busy, setBusy] = useState<string | null>(null);
  const [sumUpPayment, setSumUpPayment] = useState<{
    checkoutId: string;
    amountTotal: number;
    serviceId: string;
    userId: string;
    successUrl: string;
  } | null>(null);
  const [sumUpPaymentOpen, setSumUpPaymentOpen] = useState(false);
  const [sumUpPaymentBusy, setSumUpPaymentBusy] = useState(false);
  const [sumUpPaymentError, setSumUpPaymentError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [cvProblem, setCvProblem] = useState<FailedUpload | null>(null);
  const [candidateLanguageRows, setCandidateLanguageRows] = useState<Array<{ languageCode: string; level: CandidateLanguageLevel }>>(
    () => (previewService?.candidateLanguageFacts?.languages || []).map(item => ({ languageCode: item.languageCode, level: item.level })),
  );
  const [candidateLanguageListComplete, setCandidateLanguageListComplete] = useState(previewService?.candidateLanguageFacts?.listComplete === true);
  const [candidateLanguageDraft, setCandidateLanguageDraft] = useState<CandidateLanguageCode | ''>('');
  const [candidateLanguageDraftLevel, setCandidateLanguageDraftLevel] = useState<CandidateLanguageLevel>('unknown');
  const [candidateLanguageDeferred, setCandidateLanguageDeferred] = useState(false);
  const [name, setName] = useState(previewService?.applicantName || '');
  const [email, setEmail] = useState(previewService?.applicantEmail || previewService?.customerEmail || '');
  const [phone, setPhone] = useState(previewService?.applicantPhone || '');
  const [facts, setFacts] = useState<CandidateFacts>(previewService?.candidateFacts || {});
  const initialResidence = residenceLocationForEditor(previewService?.applicantLocation || '', previewService?.applicantLocationCountry || '');
  const [location, setLocation] = useState(initialResidence.location);
  const [locationCountryCode, setLocationCountryCode] = useState(initialResidence.countryCode);
  const locationEditedByUser = useRef(false);
  const serviceLocationLoaded = useRef(Boolean(previewService?.applicantLocation));
  const [consent, setConsent] = useState(previewService?.hasConsent || false);
  const [renewalConsent, setRenewalConsent] = useState(false);
  useEffect(() => { setRenewalConsent(false); }, [serviceId]);
  useEffect(() => {
    locationEditedByUser.current = false;
    serviceLocationLoaded.current = Boolean(previewService?.applicantLocation);
  }, [previewService?.applicantLocation, serviceId]);
  const [authPromptOpen, setAuthPromptOpen] = useState(false);
  const [activationPending, setActivationPending] = useState(() => entry && !serviceId && !previewService && readActivationIntent());
  const [confirmEmailStatus, setConfirmEmailStatus] = useState<'idle' | 'sending' | 'sent'>('idle');
  const signedIn = Boolean(currentUser) && currentUser.isAnonymous !== true;
  const emailVerified = signedIn && currentUser.emailVerified === true;
  const accountEmail = signedIn ? getAuthEmail(currentUser) : null;
  const conciergeViewTracked = useRef(false);
  const autoResumedService = useRef<string | null>(null);
  const checkoutInFlight = useRef(false);
  const mounted = useRef(true);
  const cancelTelemetryHandoff = useRef<(() => void) | null>(null);
  const sumUpResponseIsActive = useRef<((payment: unknown) => boolean) | null>(null);
  const currentOwnerUid = useRef<string | null>(authUser?.uid || null);
  const lastAuthUid = useRef<string | null>(authUser?.uid || null);
  const lastAuthAnonymous = useRef(authUser?.isAnonymous === true);
  const lastForegroundServiceRefreshAt = useRef(0);
  const checkoutContext = useRef({ serviceId, authUid: authUser?.uid || null, version: 0 });
  const nextAuthUid = authUser?.uid || null;
  if (checkoutContext.current.serviceId !== serviceId
    || (checkoutContext.current.authUid && checkoutContext.current.authUid !== nextAuthUid)
    || (nextAuthUid && currentOwnerUid.current && nextAuthUid !== currentOwnerUid.current)) {
    checkoutContext.current.version += 1;
  }
  checkoutContext.current.serviceId = serviceId;
  checkoutContext.current.authUid = nextAuthUid;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => () => { cancelTelemetryHandoff.current?.(); }, [serviceId]);

  useEffect(() => { if (entry && !previewService) trackHouseAdLanding(); }, [entry, previewService]);

  useEffect(() => {
    if (previewService || (!entry && !serviceId) || authLoading || (serviceId && (loading || !service)) || conciergeViewTracked.current) return;
    conciergeViewTracked.current = true;
    Analytics.trackApplicationConciergeView();
  }, [entry, serviceId, authLoading, loading, service, previewService]);

  useEffect(() => {
    if (previewService) return;
    const nextUid = authUser?.uid || null;
    const previousUid = lastAuthUid.current || currentOwnerUid.current;
    lastAuthUid.current = nextUid;
    const previousWasAnonymous = lastAuthAnonymous.current;
    lastAuthAnonymous.current = authUser?.isAnonymous === true;
    // Clear the previous owner's form on logout/switch.
    if (previousUid && previousUid !== nextUid) {
      cancelTelemetryHandoff.current?.();
      checkoutInFlight.current = false;
      setBusy(null);
      setSumUpPayment(null);
      sumUpResponseIsActive.current = null;
      setSumUpPaymentOpen(false);
      setSumUpPaymentBusy(false);
      setSumUpPaymentError(null);
      setError(null);
      setRenewalConsent(false);
      setConfirmEmailStatus('idle');
      // Signing up from a leftover anonymous session is the prompt succeeding.
      if (!previousWasAnonymous) {
        setAuthPromptOpen(false);
        setActivationPending(false);
        clearActivationIntent();
      }
      setName(String(authUser?.displayName || ''));
      setEmail(String(authUser?.email || ''));
    }
    if (authUser || lastAuthUid.current !== previousUid) {
      currentOwnerUid.current = nextUid;
      setCurrentUser(authUser);
    }
    if (!authUser) return;
    setName((value) => value || String(authUser.displayName || ''));
    setEmail((value) => value || String(authUser.email || ''));
  }, [authUser, previewService]);

  useEffect(() => {
    if (!previewService && service?.paymentStatus === 'paid' && currentUser?.uid) {
      clearRequestKeyForUser(String(currentUser.uid));
    }
  }, [currentUser?.uid, service?.paymentStatus, previewService]);

  const ensureUser = useCallback(async () => {
    if (previewService) return null;
    return currentUser?.getIdToken ? currentUser : null;
  }, [currentUser, previewService]);

  const loadService = useCallback(async () => {
    if (!serviceId) return null;
    const user = await ensureUser();
    if (!user) return null;
    let loaded: ApplicationConciergeService;
    try {
      loaded = await fetchApplicationConciergeService(user, serviceId);
    } catch (loadError) {
      if (errorKey(loadError) !== 'service_not_found' || user.emailVerified !== true) throw loadError;
      const token = await recoverApplicationConciergePaymentSession(user, serviceId);
      const owner = await signInWithCustomAuthToken(token);
      if (!owner) throw new Error('auth_required');
      setCurrentUser(owner);
      loaded = await fetchApplicationConciergeService(owner, serviceId);
    }
    setService(loaded);
    setName((value) => value || loaded.applicantName || user.displayName || '');
    setEmail((value) => value || loaded.applicantEmail || loaded.customerEmail || user.email || '');
    setPhone((value) => value || loaded.applicantPhone || '');
    setFacts((value) => (candidateFactsComplete(value) ? value : { ...(loaded.candidateFacts || {}), ...value }));
    const serviceResidence = residenceLocationForEditor(loaded.applicantLocation || '', loaded.applicantLocationCountry || '');
    if (serviceResidence.location) {
      serviceLocationLoaded.current = true;
      if (!locationEditedByUser.current) {
        // The service is authoritative over a profile prefill regardless of
        // which request resolves first; keep edits the candidate made meanwhile.
        setLocation(serviceResidence.location);
        setLocationCountryCode(serviceResidence.countryCode);
      }
    }
    setConsent(loaded.hasConsent);
    return loaded;
  }, [ensureUser, serviceId]);

  useEffect(() => {
    if (previewService || !serviceId || authLoading) return undefined;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      const loaded = await loadService();
      if (cancelled || !loaded || loaded.applicantLocation) return;
      const profileEmail = String(authUser?.email || loaded.applicantEmail || loaded.customerEmail || '').trim();
      if (!profileEmail) return;
      const profile = await loadEnrichmentProfileFields(profileEmail);
      const residence = residenceProfilePrefill(profile.residenceLocation, profile.residenceCountry, profile.municipality);
      if (!cancelled && residence.location && !locationEditedByUser.current && !serviceLocationLoaded.current) {
        setLocation(residence.location.trim());
        setLocationCountryCode(residence.countryCode);
      }
    })().catch((loadError) => {
      if (!cancelled) setError(errorKey(loadError));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [authLoading, authUser, loadService, serviceId, requestedChildId, previewService]);

  useEffect(() => {
    const facts = service?.candidateLanguageFacts;
    setCandidateLanguageRows((facts?.languages || []).map(item => ({ languageCode: item.languageCode, level: item.level })));
    setCandidateLanguageListComplete(facts?.listComplete === true);
    setCandidateLanguageDeferred(Boolean(facts?.confirmedAt));
    setCandidateLanguageDraft('');
    setCandidateLanguageDraftLevel('unknown');
  }, [serviceId, service?.candidateLanguageFacts?.confirmedAt]);

  useEffect(() => {
    if (previewService || !serviceId || !service || (!isPending(service) && !isRetryablePayment(service) && !MATCHING_STATES.has(String(service.matchingStatus || '')))) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(async function poll() {
      if (cancelled) return;
      try {
        const loaded = await loadService();
        if (!cancelled && loaded && (isPending(loaded) || isRetryablePayment(loaded) || MATCHING_STATES.has(String(loaded.matchingStatus || '')))) window.setTimeout(poll, POLL_MS);
      } catch (pollError) {
        if (!cancelled) setError(errorKey(pollError));
      }
    }, POLL_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [loadService, service, serviceId, previewService]);

  useEffect(() => {
    if (previewService || !serviceId || !service || loading || busy !== null
      || isPending(service) || isRetryablePayment(service)
      || MATCHING_STATES.has(String(service.matchingStatus || ''))) return undefined;

    const effectContextVersion = checkoutContext.current.version;
    const effectServiceId = serviceId;
    let cancelled = false;
    let inFlight = false;
    let timer: number | undefined;
    const contextIsCurrent = () => !cancelled
      && checkoutContext.current.version === effectContextVersion
      && checkoutContext.current.serviceId === effectServiceId;
    const clearTimer = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };
    function scheduleNext() {
      clearTimer();
      if (!contextIsCurrent() || document.visibilityState !== 'visible') return;
      timer = window.setTimeout(() => { void refresh(); }, SETTLED_REFRESH_MS);
    }
    async function refresh(foreground = false) {
      if (!contextIsCurrent() || inFlight || document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (foreground && now - lastForegroundServiceRefreshAt.current < FOREGROUND_REFRESH_COOLDOWN_MS) {
        scheduleNext();
        return;
      }
      if (foreground) lastForegroundServiceRefreshAt.current = now;
      inFlight = true;
      try {
        const user = await ensureUser();
        if (!user || !contextIsCurrent()) return;
        const loaded = await fetchApplicationConciergeService(user, effectServiceId);
        if (!contextIsCurrent()) return;
        setService(loaded);
      } catch (refreshError) {
        if (contextIsCurrent()) setError(errorKey(refreshError));
      } finally {
        inFlight = false;
        scheduleNext();
      }
    }
    const refreshOnForeground = () => {
      if (!contextIsCurrent()) return;
      if (document.visibilityState !== 'visible') {
        clearTimer();
        return;
      }
      clearTimer();
      void refresh(true);
    };

    document.addEventListener('visibilitychange', refreshOnForeground);
    window.addEventListener('focus', refreshOnForeground);
    scheduleNext();
    return () => {
      cancelled = true;
      clearTimer();
      document.removeEventListener('visibilitychange', refreshOnForeground);
      window.removeEventListener('focus', refreshOnForeground);
    };
  }, [busy, ensureUser, loading, previewService, service?.checkoutSessionStatus, service?.matchingStatus, service?.paymentProvider, service?.paymentStatus, service?.serviceStatus, serviceId]);

  const displayError = useMemo(() => {
    if (!error) return null;
    const key = `jobBoard.concierge.errors.${error}`;
    const translated = t(key);
    return translated === key ? t('jobBoard.concierge.errors.generic') : translated;
  }, [error, t, translationRevision]);

  useEffect(() => {
    let cancelled = false;
    setChildReview(null);
    setChildReviewError(false);
    if (previewService || !requestedChildId || !childProposalId || !serviceId || !currentUser?.getIdToken || authLoading) return;
    void openApplicationConciergeChildReview(currentUser, serviceId, childProposalId).then(token => {
      if (!cancelled) setChildReview({ childId: requestedChildId, token });
    }).catch(() => { if (!cancelled) setChildReviewError(true); });
    return () => { cancelled = true; };
  }, [requestedChildId, childProposalId, serviceId, currentUser, authLoading, previewService]);

  const sendConfirmationLink = useCallback(async () => {
    if (!accountEmail) return;
    setConfirmEmailStatus('sending');
    setError(null);
    try {
      const [{ getApp }, { getAuth, sendEmailVerification }] = await Promise.all([import('@/services/firebase'), import('firebase/auth')]);
      const live = getAuth(await getApp()).currentUser;
      // The site's link never verifies a password account (see
      // shouldVerifyEmailOnLinkClick): only Firebase's own check can prove that one.
      if (live?.providerData?.some((provider) => provider?.providerId === 'password')) {
        await sendEmailVerification(live, { url: window.location.href });
      } else {
        await requestConciergeAccessLink(accountEmail, locale);
      }
      setConfirmEmailStatus('sent');
    } catch {
      setConfirmEmailStatus('idle');
      setError('generic');
    }
  }, [accountEmail, locale]);

  /** The confirmation link may have been opened elsewhere: ask Firebase, not the cached prop. */
  const refreshEmailVerified = useCallback(async () => {
    const [{ getApp }, { getAuth }] = await Promise.all([import('@/services/firebase'), import('firebase/auth')]);
    const live = getAuth(await getApp()).currentUser;
    if (!live?.reload) return false;
    await live.reload();
    if (live.emailVerified !== true) return false;
    await live.getIdToken(true);
    return true;
  }, []);

  const startCheckout = useCallback(async (resumeServiceId: string | null = null, automatic = false, renewal = false) => {
    if (previewService || checkoutInFlight.current || (renewal && (!renewalConsent || !service?.renewalOffer))) return;
    // Paying a pending order or renewing keeps its owner; only a new activation needs the gate.
    const newActivation = !resumeServiceId && !renewal && !sumUpPayment;
    if (newActivation && !signedIn) {
      saveActivationIntent();
      setActivationPending(true);
      setAuthPromptOpen(true);
      return;
    }
    if (newActivation && !emailVerified) {
      let verified = false;
      try {
        verified = await refreshEmailVerified();
      } catch {
        // Offline or a revoked session: the notice below keeps the gate closed.
      }
      if (!verified) {
        saveActivationIntent();
        setActivationPending(true);
        // Without an address the notice has nothing to confirm: say so.
        if (!accountEmail) setError('application_concierge_email_not_verified');
        return;
      }
    }
    clearActivationIntent();
    setActivationPending(false);
    const contextVersion = checkoutContext.current.version;
    const path = window.location.pathname;
    const linkedService = new URLSearchParams(window.location.search).get('application_concierge_service_id');
    const isActive = (ownerUid?: string) => mounted.current
      && checkoutContext.current.version === contextVersion
      && checkoutContext.current.serviceId === serviceId
      && window.location.pathname === path
      && new URLSearchParams(window.location.search).get('application_concierge_service_id') === linkedService
      && (!ownerUid || currentOwnerUid.current === ownerUid);
    const telemetryAcknowledgement = automatic
      ? Analytics.trackApplicationConciergeCheckoutResume()
      : Analytics.trackApplicationConciergeCheckoutClick();
    checkoutInFlight.current = true;
    setBusy('checkout');
    setError(null);
    try {
      const user = await ensureUser();
      if (!isActive()) return;
      if (!user?.getIdToken) {
        onRequireAuth?.();
        throw new Error('auth_required');
      }
      const [{ getApp }, { getAuth }] = await Promise.all([import('@/services/firebase'), import('firebase/auth')]);
      const auth = getAuth(await getApp());
      if (!isActive() || auth.currentUser?.uid !== user.uid
        || (checkoutContext.current.authUid && checkoutContext.current.authUid !== user.uid)) return;
      currentOwnerUid.current = String(user.uid);
      setCurrentUser(user);
      const isCurrentOwner = () => isActive(String(user.uid)) && auth.currentUser?.uid === user.uid;
      if (!isCurrentOwner()) return;
      // Cached widget state is presentation only; every reopen must verify
      // the provider session before exposing another payment form.
      const effectiveServiceId = renewal ? null : resumeServiceId
        || (sumUpPayment?.userId === user.uid ? sumUpPayment.serviceId : null);
      const pageParams = new URLSearchParams(window.location.search);
      const reminderServiceId = pageParams.get('application_concierge_service_id');
      const useSumUpForPaymentReminder = Boolean(effectiveServiceId
        && reminderServiceId === effectiveServiceId
        && pageParams.get('utm_source') === 'email'
        && pageParams.get('utm_medium') === 'payment_reminder'
        && pageParams.get('utm_campaign') === 'application_concierge');

      const base = new URL(window.location.href);
      base.searchParams.delete('application_concierge');
      base.searchParams.delete('application_concierge_service_id');
      base.searchParams.delete('application_concierge_payment_return');
      base.searchParams.delete('application_concierge_renewal');
      const success = new URL(base.toString());
      success.searchParams.set('application_concierge_payment_return', '1');
      const result = await createApplicationConciergeCheckout({
        successUrl: success.toString(),
        cancelUrl: base.toString(),
        locale,
        requestKey: requestKeyForUser(String(user.uid)),
        houseAdAttribution: getHouseAdAttribution(),
        ...(useSumUpForPaymentReminder ? { useSumUpForPaymentReminder: true } : {}),
        metaAttribution: captureMetaAdsAttribution(),
        ...(effectiveServiceId ? { serviceId: effectiveServiceId, expectedAmountTotal: service?.amountTotal || APPLICATION_CONCIERGE_PRICE_EUR_CENTS } : {}),
        ...(renewal ? { renewalOfServiceId: serviceId!, acceptRenewalTerms: true, expectedAmountTotal: service!.renewalOffer!.amountTotal } : {}),
      }, user);
      if (!isCurrentOwner()) return;
      if (renewal && !result.paymentComplete && result.amountTotal !== service?.renewalOffer?.amountTotal) {
        throw new Error('application_concierge_renewal_price_changed');
      }
      if (!result.paymentComplete) {
        trackMetaPixelEvent('InitiateCheckout', {
          content_type: 'product',
          content_ids: ['application-concierge-30d-10'],
          content_name: 'Servizio candidature assistite',
          value: (result.amountTotal || service?.amountTotal || APPLICATION_CONCIERGE_PRICE_EUR_CENTS) / 100,
          currency: 'EUR',
        }, `initiate-checkout-${result.serviceId}`);
      }
      if (result.paymentProvider === 'sumup') {
        const returnUrl = new URL(base.toString());
        returnUrl.searchParams.set('application_concierge_service_id', result.serviceId);
        returnUrl.searchParams.set('application_concierge_payment_return', '1');
        const payment = {
          checkoutId: result.checkoutId, serviceId: result.serviceId,
          amountTotal: result.amountTotal || APPLICATION_CONCIERGE_PRICE_EUR_CENTS,
          userId: String(user.uid), successUrl: returnUrl.toString(),
        };
        sumUpResponseIsActive.current = (candidate) => candidate === payment && isCurrentOwner();
        setSumUpPayment(payment);
        setSumUpPaymentError(null);
        setSumUpPaymentOpen(true);
        return;
      }
      // Processing acknowledges queue acceptance, before Google tag's batch send.
      // Its timestamp lets the batch window overlap auth/API work; this is still
      // bounded best effort, not a network or ingestion receipt.
      await new Promise<void>((resolve) => {
        let finished = false;
        let batchTimer: number | undefined;
        const finish = () => {
          if (finished) return;
          finished = true;
          window.clearTimeout(timer);
          if (batchTimer !== undefined) window.clearTimeout(batchTimer);
          if (cancelTelemetryHandoff.current === finish) cancelTelemetryHandoff.current = null;
          resolve();
        };
        const timer = window.setTimeout(finish, CHECKOUT_TELEMETRY_BATCH_WINDOW_MS);
        cancelTelemetryHandoff.current = finish;
        void Promise.resolve(telemetryAcknowledgement).then((acknowledgement) => {
          if (finished) return;
          if (!isCurrentOwner()) { finish(); return; }
          const processedAtMs = acknowledgement && typeof acknowledgement === 'object'
            && 'processedAtMs' in acknowledgement ? acknowledgement.processedAtMs : null;
          if (typeof processedAtMs !== 'number' || !Number.isFinite(processedAtMs)) { finish(); return; }
          const remaining = Math.max(0, Math.min(CHECKOUT_TELEMETRY_BATCH_WINDOW_MS,
            processedAtMs + CHECKOUT_TELEMETRY_BATCH_WINDOW_MS - Date.now()));
          batchTimer = window.setTimeout(finish, remaining);
        }, finish);
      });
      if (!isCurrentOwner()) return;
      window.location.assign(result.url);
    } catch (checkoutError) {
      if (isActive()) {
        setError(errorKey(checkoutError));
        if (errorKey(checkoutError) === 'application_concierge_renewal_price_changed') {
          setRenewalConsent(false);
          await loadService();
        }
      }
    } finally {
      if (isActive()) {
        checkoutInFlight.current = false;
        setBusy(null);
      }
    }
  }, [service, serviceId, ensureUser, onRequireAuth, sumUpPayment, locale, renewalConsent, loadService, previewService, signedIn, emailVerified, accountEmail, refreshEmailVerified]);

  // Resume the click once sign-in (popup, LinkedIn redirect or email link) lands here.
  useEffect(() => {
    if (!entry || serviceId || previewService || authLoading || !activationPending || !signedIn) return;
    setAuthPromptOpen(false);
    if (emailVerified) void startCheckout(null, true);
  }, [entry, serviceId, previewService, authLoading, activationPending, signedIn, emailVerified, startCheckout]);

  useEffect(() => {
    const recoverable = service && (isPending(service) || isRetryablePayment(service));
    if (previewService || !serviceId || !recoverable || loading || authLoading || autoResumedService.current === serviceId) return;
    if (['pending', 'completed'].includes(String(service.checkoutSessionStatus || '').toLowerCase())) return;
    autoResumedService.current = serviceId;
    if (new URLSearchParams(window.location.search).get('application_concierge_payment_return') === '1') return;
    void startCheckout(serviceId, true);
  }, [serviceId, service, loading, authLoading, startCheckout, previewService]);

  const handleSumUpResponse = (type: string) => {
    if (!sumUpPayment || !sumUpResponseIsActive.current?.(sumUpPayment)) return;
    if (type === 'success') {
      sumUpResponseIsActive.current = null;
      setSumUpPaymentBusy(true);
      // This callback only signals navigation; the verified webhook activates the service.
      if (serviceId === sumUpPayment.serviceId) {
        setSumUpPaymentOpen(false);
        setSumUpPaymentBusy(false);
        void loadService().catch((loadError) => setError(errorKey(loadError)));
      } else window.location.assign(sumUpPayment.successUrl);
      return;
    }
    if (type === 'fail' || type === 'error') {
      setSumUpPaymentBusy(false);
      setSumUpPaymentError(t('jobBoard.concierge.paymentError'));
    }
  };

  const closeSumUpPayment = () => {
    if (sumUpPaymentBusy) return;
    sumUpResponseIsActive.current = null;
    setSumUpPaymentOpen(false);
  };

  const handleLocationChange = (value: string, countryCode = '') => {
    locationEditedByUser.current = true;
    setLocation(value);
    setLocationCountryCode(countryCode);
  };

  const saveProfile = async (options: { cvStorageKey?: string; cvFileName?: string } = {}) => {
    if (!serviceId) return null;
    const user = await ensureUser();
    if (!user) {
      onRequireAuth?.();
      throw new Error('auth_required');
    }
    const updated = await saveApplicationConciergeProfile(user, serviceId, {
      applicantName: name.trim(),
      applicantEmail: email.trim().toLowerCase(),
      applicantPhone: phone.trim(),
      ...residenceApplicationFields(location, locationCountryCode),
      ...(candidateFactsComplete(facts) ? { candidateFacts: cleanCandidateFacts(facts) } : {}),
      ...(options.cvStorageKey ? { cvStorageKey: options.cvStorageKey } : {}),
      ...(options.cvFileName ? { cvFileName: options.cvFileName } : {}),
    });
    setService(updated);
    setConsent(updated.hasConsent);
    return updated;
  };

  const handleRecordConsent = async () => {
    if (!serviceId || !consent || busy) return;
    setBusy('consent');
    setError(null);
    setMessage(null);
    try {
      const user = await ensureUser();
      if (!user) {
        onRequireAuth?.();
        throw new Error('auth_required');
      }
      const updated = await recordApplicationConciergeConsent(user, serviceId, {
        applicantName: name.trim(),
        applicantEmail: email.trim().toLowerCase(),
        applicantPhone: phone.trim(),
        ...residenceApplicationFields(location, locationCountryCode),
      });
      setService(updated);
      setConsent(updated.hasConsent);
      setMessage(t('jobBoard.concierge.consentRecorded'));
    } catch (consentError) {
      setError(errorKey(consentError));
    } finally {
      setBusy(null);
    }
  };

  const handleSaveProfile = async () => {
    setBusy('profile');
    setError(null);
    setMessage(null);
    try {
      await saveProfile();
      // The permit, the nationality and the statements are saved together or not at all: «saved» must not cover them.
      const factsLeft = Object.values(facts).some((value) => String(value || '').trim()) && !candidateFactsComplete(facts);
      setMessage(factsLeft ? null : t('jobBoard.concierge.profileSaved'));
      if (factsLeft) setError('candidate_facts_incomplete');
    } catch (saveError) {
      setError(errorKey(saveError));
    } finally {
      setBusy(null);
    }
  };

  const handleCvChange = async (chosen: File | undefined) => {
    if (!chosen || !serviceId || busy) return;
    if (!candidateFactsComplete(facts)) {
      setError('candidate_facts_required');
      // The file is kept here while the candidate fills them in.
      setCvProblem({ file: chosen, problem: 'notReady' });
      return;
    }
    setBusy('cv');
    setError(null);
    setMessage(null);
    setCvProblem(null);
    try {
      const { file, problem } = await prepareUpload(chosen);
      if (problem) {
        setCvProblem({ file: chosen, problem });
        return;
      }
      const user = await ensureUser();
      if (!user) throw new Error('auth_required');
      await saveProfile();
      const fileName = safeUploadName(file.name, 'cv');
      const fullPath = await sendToStorage(`application-concierge-uploads/${serviceId}/${Date.now()}-${randomToken()}-${fileName}`, file)
        .catch(() => null);
      if (!fullPath) {
        setCvProblem({ file: chosen, problem: 'failed' });
        return;
      }
      await saveProfile({ cvStorageKey: fullPath, cvFileName: fileName });
      setMessage(t('jobBoard.concierge.cvUploaded'));
    } catch (uploadError) {
      // The file is still here: once the reason below is solved, one tap sends it again.
      setCvProblem({ file: chosen, problem: 'failed' });
      setError(errorKey(uploadError));
    } finally {
      setBusy(null);
    }
  };

  const saveCandidateLanguages = async () => {
    if (!serviceId || busy || !service?.hasConsent || !service.hasCv) return;
    setBusy('languages');
    setError(null);
    setMessage(null);
    try {
      const user = await ensureUser();
      if (!user) {
        onRequireAuth?.();
        throw new Error('auth_required');
      }
      const updated = await saveApplicationConciergeCandidateLanguageFacts(user, serviceId, {
        listComplete: candidateLanguageListComplete,
        languages: candidateLanguageRows,
      });
      setService(updated);
      setCandidateLanguageDeferred(true);
      setMessage(t('jobBoard.concierge.candidateLanguagesSaved'));
    } catch (saveError) {
      setError(errorKey(saveError));
    } finally {
      setBusy(null);
    }
  };

  const recordInterest = async (
    proposal: ApplicationConciergeProposal,
    answers: Array<{ questionId: string; answer: string }>,
  ): Promise<boolean> => {
    if (!serviceId || busy || previewService) return false;
    const user = await ensureUser();
    if (!user) {
      // The session ended while they were writing: say so, the answers stay in their fields.
      onRequireAuth?.();
      setError('auth_required');
      return false;
    }
    setBusy(`interest:${proposal.proposalId}`);
    setError(null);
    setMessage(null);
    try {
      const updated = await submitApplicationConciergeProposalInterest(user, serviceId, proposal.proposalId, answers);
      setService(updated);
      setMessage(t('jobBoard.concierge.interestRecorded'));
      return true;
    } catch (interestError) {
      setError(errorKey(interestError));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const decide = async (proposal: ApplicationConciergeProposal, decision: 'accept' | 'decline', declineReason?: string) => {
    if (!serviceId || busy) return;
    const user = await ensureUser();
    if (!user) return;
    setBusy(`${decision}:${proposal.proposalId}`);
    setError(null);
    setMessage(null);
    try {
      const result = decision === 'accept'
        ? await acceptApplicationConciergeProposal(user, serviceId, proposal.proposalId)
        : { service: await declineApplicationConciergeProposal(user, serviceId, proposal.proposalId, declineReason || '') };
      setService(result.service);
      setMessage(t(decision === 'accept' ? 'jobBoard.concierge.proposalAccepted' : 'jobBoard.concierge.proposalDeclined'));
    } catch (decisionError) {
      setError(errorKey(decisionError));
    } finally {
      setBusy(null);
    }
  };

  const paymentWidget = (sumUpPayment && sumUpPaymentOpen && (
        <SumUpPaymentWidget
          checkoutId={sumUpPayment.checkoutId}
          locale={locale}
          amountCents={sumUpPayment.amountTotal}
          title={t('jobBoard.concierge.paymentTitle')}
          onResponse={handleSumUpResponse}
          onError={() => setSumUpPaymentError(t('jobBoard.concierge.paymentError'))}
          onClose={closeSumUpPayment}
          error={sumUpPaymentError}
          busy={sumUpPaymentBusy}
        />
      ));

  if (requestedChildId && service && currentUser && !authLoading) {
    return <div className={`mx-auto max-w-5xl space-y-5 px-4 py-8 ${REPLAY_PRIVATE_CLASS}`} {...REPLAY_PRIVATE_ATTRS}>
      <a href={conciergeServiceHref(service.serviceId, locale)} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-accent hover:underline">← {t('jobBoard.concierge.backToService')}</a>
      {!childProposalId || childReviewError ? <p role="alert" className="rounded-xl border border-danger-border bg-danger-subtle p-4 text-danger">{t('jobBoard.concierge.errors.generic')}</p>
        : childReviewToken ? <Suspense fallback={<p role="status">{t('jobBoard.concierge.loading')}</p>}><ChildApplicationReview key={requestedChildId} token={childReviewToken} /></Suspense>
        : <p role="status" className="flex items-center gap-2 text-subtle"><Loader2 size={18} className="animate-spin" aria-hidden="true" />{t('jobBoard.concierge.loading')}</p>}
    </div>;
  }

  if (entry && !serviceId) {
    return (
      <main className={`${REPLAY_PRIVATE_CLASS} mx-auto max-w-5xl px-4 py-6 sm:py-10`} {...REPLAY_PRIVATE_ATTRS}>
        <div className="space-y-10">
          <section className="overflow-hidden rounded-3xl border border-edge bg-surface shadow-stripe-sm">
            <div className="grid lg:grid-cols-[1.08fr_.92fr]">
              <div className="bg-accent-subtle/60 p-6 sm:p-10">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent text-on-accent shadow-stripe-sm">
                  <BriefcaseBusiness aria-hidden="true" />
                </div>
                <h1 className="mt-6 max-w-2xl text-3xl font-bold leading-tight tracking-[-0.025em] font-display text-heading sm:text-5xl">
                  {t('jobBoard.concierge.title')}
                </h1>
                <p className="mt-5 max-w-2xl text-base leading-7 text-body sm:text-lg">
                  {t('jobBoard.concierge.description')}
                </p>
                <div className="mt-5 inline-flex items-center gap-2 rounded-full border border-accent/30 bg-surface px-3 py-2 text-sm font-semibold text-accent">
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  {t('jobBoard.concierge.landingBadge')}
                </div>
                <div className="mt-8 grid gap-3 sm:grid-cols-3">
                  <Info icon={<Clock3 size={17} />} label={t('jobBoard.concierge.duration')} />
                  <Info icon={<BriefcaseBusiness size={17} />} label={t('jobBoard.concierge.quota')} />
                  <Info icon={<ShieldCheck size={17} />} label={t('jobBoard.concierge.noRenewal')} />
                </div>
                <p className="mt-8 max-w-md text-sm leading-6 text-body" data-testid="application-concierge-account-hint">
                  {accountEmail && signedIn ? t('jobBoard.concierge.accountEmailHint', { email: accountEmail }) : t('jobBoard.concierge.signInHint')}
                </p>
                {signedIn && accountEmail && !emailVerified && activationPending && (
                  <div className="mt-4 max-w-md rounded-xl border border-warning-border bg-warning-subtle/40 p-4" role="status">
                    <p className="text-sm font-semibold text-heading">{t('jobBoard.concierge.confirmEmailTitle')}</p>
                    <p className="mt-1 text-sm leading-6 text-body">
                      {t(confirmEmailStatus === 'sent' ? 'jobBoard.concierge.confirmEmailSent' : 'jobBoard.concierge.confirmEmailBody', { email: accountEmail })}
                    </p>
                    {confirmEmailStatus !== 'sent' && (
                      <button
                        type="button"
                        onClick={() => { void sendConfirmationLink(); }}
                        disabled={confirmEmailStatus === 'sending'}
                        aria-busy={confirmEmailStatus === 'sending'}
                        className="mt-3 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-edge bg-surface px-4 py-2 text-sm font-semibold text-body transition-colors hover:border-accent hover:text-accent disabled:cursor-wait disabled:opacity-60"
                      >
                        {confirmEmailStatus === 'sending' && <Loader2 size={15} className="animate-spin" aria-hidden="true" />}
                        {t('jobBoard.concierge.confirmEmailCta')}
                      </button>
                    )}
                  </div>
                )}
                <div className="mt-8 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center">
                  <button
                    type="button"
                    onClick={() => { void startCheckout(); }}
                    disabled={busy === 'checkout' || authLoading}
                    aria-busy={busy === 'checkout' || authLoading}
                    className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-xl bg-accent px-5 py-3 text-sm font-bold text-on-accent shadow-stripe-sm transition-colors hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
                    data-testid="application-concierge-start"
                  >
                    {busy === 'checkout' && <Loader2 size={17} className="animate-spin" aria-hidden="true" />}
                    {t(sumUpPayment ? 'jobBoard.concierge.resumePayment' : 'jobBoard.concierge.start')}
                    <ArrowRight size={17} aria-hidden="true" />
                  </button>
                  <span className="text-sm font-semibold text-body">{formattedPrice} · {t('jobBoard.concierge.priceNote')}</span>
                </div>
                {displayError && <p role="alert" className="mt-4 text-sm font-medium text-danger">{displayError}</p>}
                <p className="mt-5 max-w-2xl text-xs leading-5 text-subtle">{t('jobBoard.concierge.disclosure')}</p>
                <div className="mt-5 max-w-2xl empty:hidden"><PasteLinkCallout surface="concierge" /></div>
              </div>
              <div className="border-t border-edge bg-surface p-6 sm:p-10 lg:border-l lg:border-t-0">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="text-2xl font-bold tracking-[-0.02em] font-display text-heading">
                      {t('jobBoard.concierge.howItWorksTitle')}
                    </h2>
                    <p className="mt-2 text-sm leading-6 text-subtle">{t('jobBoard.concierge.howItWorksIntro')}</p>
                  </div>
                  <Target className="mt-1 h-6 w-6 shrink-0 text-accent" aria-hidden="true" />
                </div>
                <ol className="mt-7 space-y-6">
                  <Step number="1" title={t('jobBoard.concierge.step1Title')} text={t('jobBoard.concierge.step1Text')} />
                  <Step number="2" title={t('jobBoard.concierge.step2Title')} text={t('jobBoard.concierge.step2Text')} />
                  <Step number="3" title={t('jobBoard.concierge.step3Title')} text={t('jobBoard.concierge.step3Text')} />
                  <Step number="4" title={t('jobBoard.concierge.step4Title')} text={t('jobBoard.concierge.step4Text')} />
                </ol>
              </div>
            </div>
          </section>

          <section aria-labelledby="concierge-benefits-title">
            <div className="max-w-2xl">
              <h2 id="concierge-benefits-title" className="text-2xl font-bold tracking-[-0.02em] font-display text-heading sm:text-3xl">
                {t('jobBoard.concierge.benefitsTitle')}
              </h2>
              <p className="mt-3 text-base leading-7 text-subtle">{t('jobBoard.concierge.benefitsIntro')}</p>
            </div>
            <ul className="mt-7 grid gap-x-8 gap-y-7 md:grid-cols-3">
              <Benefit icon={<Target size={20} />} title={t('jobBoard.concierge.benefitMatchingTitle')} text={t('jobBoard.concierge.benefitMatchingText')} />
              <Benefit icon={<FileText size={20} />} title={t('jobBoard.concierge.benefitTailoredTitle')} text={t('jobBoard.concierge.benefitTailoredText')} />
              <Benefit icon={<ShieldCheck size={20} />} title={t('jobBoard.concierge.benefitApprovalTitle')} text={t('jobBoard.concierge.benefitApprovalText')} />
            </ul>
            {contactsPromise ? (
              <p className="mt-6 text-sm leading-6 text-subtle" data-testid="concierge-contacts-promise">{t('jobBoard.assisted.benefit.contacts')}</p>
            ) : null}
          </section>

          <section className="rounded-3xl border border-edge bg-surface p-6 sm:p-9" aria-labelledby="concierge-included-title">
            <div className="max-w-2xl">
              <h2 id="concierge-included-title" className="text-2xl font-bold tracking-[-0.02em] font-display text-heading sm:text-3xl">
                {t('jobBoard.concierge.includedTitle')}
              </h2>
              <p className="mt-3 text-base leading-7 text-subtle">{t('jobBoard.concierge.includedIntro')}</p>
            </div>
            <div className="mt-8 grid gap-6 sm:grid-cols-3">
              <IncludedValue value="30" label={t('jobBoard.concierge.included30')} />
              <IncludedValue value="10" label={t('jobBoard.concierge.included10')} />
              <IncludedValue value="€39,99" label={t('jobBoard.concierge.includedPrice')} />
            </div>
          </section>

          <section className="rounded-3xl border border-info-border bg-info-subtle/60 p-6 sm:p-9" aria-labelledby="concierge-clarity-title">
            <div className="grid gap-7 lg:grid-cols-[.85fr_1.15fr] lg:items-start">
              <div>
                <h2 id="concierge-clarity-title" className="text-2xl font-bold tracking-[-0.02em] font-display text-heading sm:text-3xl">
                  {t('jobBoard.concierge.clarityTitle')}
                </h2>
                <p className="mt-3 text-base leading-7 text-body">{t('jobBoard.concierge.clarityText')}</p>
              </div>
              <div className="space-y-3 text-sm leading-6 text-body">
                <p className="flex items-start gap-3"><CheckCircle2 className="mt-1 h-5 w-5 shrink-0 text-success" aria-hidden="true" />{t('jobBoard.concierge.clarityApproval')}</p>
                <p className="flex items-start gap-3"><CheckCircle2 className="mt-1 h-5 w-5 shrink-0 text-success" aria-hidden="true" />{t('jobBoard.concierge.clarityNoRenewal')}</p>
                <p className="flex items-start gap-3"><CheckCircle2 className="mt-1 h-5 w-5 shrink-0 text-success" aria-hidden="true" />{t('jobBoard.concierge.noGuarantee')}</p>
              </div>
            </div>
          </section>

          <section className="rounded-3xl bg-accent p-6 text-on-accent shadow-stripe-sm sm:p-9" aria-labelledby="concierge-final-title">
            <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
              <div className="max-w-2xl">
                <h2 id="concierge-final-title" className="text-2xl font-bold tracking-[-0.02em] font-display sm:text-3xl">
                  {t('jobBoard.concierge.finalTitle')}
                </h2>
                <p className="mt-3 text-sm leading-6 text-on-accent/85">{t('jobBoard.concierge.finalText')}</p>
              </div>
              <button
                type="button"
                onClick={() => { void startCheckout(); }}
                disabled={busy === 'checkout' || authLoading}
                aria-busy={busy === 'checkout' || authLoading}
                className="inline-flex min-h-[52px] shrink-0 items-center justify-center gap-2 rounded-xl bg-surface px-5 py-3 text-sm font-bold text-accent transition-colors hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-surface focus-visible:ring-offset-2 focus-visible:ring-offset-accent disabled:cursor-wait disabled:opacity-60"
              >
                {busy === 'checkout' && <Loader2 size={17} className="animate-spin" aria-hidden="true" />}
                {t(sumUpPayment ? 'jobBoard.concierge.resumePayment' : 'jobBoard.concierge.start')} · {formattedPrice}
                <ArrowRight size={17} aria-hidden="true" />
              </button>
            </div>
          </section>
        </div>
      {paymentWidget}
      {authPromptOpen && !signedIn && (
        <SignupPromptModal
          locale={locale}
          intent="concierge"
          onDismiss={() => { setAuthPromptOpen(false); setActivationPending(false); clearActivationIntent(); }}
        />
      )}
      </main>
    );
  }

  if (loading || authLoading) return <PortalShell><div className="flex items-center gap-2 text-sm text-subtle" role="status"><Loader2 size={17} className="animate-spin" aria-hidden="true" />{t('jobBoard.concierge.loading')}</div></PortalShell>;
  if (!service && (!currentUser || currentUser.isAnonymous || error === 'service_not_found')) return <PortalShell><p className="text-sm text-body">{t('jobBoard.concierge.errors.auth_required')}</p><button type="button" className="mt-4 rounded-xl bg-accent px-4 py-3 font-semibold text-on-accent" onClick={onRequireAuth}>{t('jobBoard.authRequiredCta')}</button></PortalShell>;
  if (!service) return <PortalShell><p role="alert" className="text-sm text-danger">{displayError || t('jobBoard.concierge.errors.service_not_found')}</p></PortalShell>;

  const pending = isPending(service);
  const retryablePayment = isRetryablePayment(service);
  const canResumePayment = retryablePayment
    || (pending && !['pending', 'completed'].includes(String(service.checkoutSessionStatus || '').toLowerCase()));
  const expired = service.serviceStatus === 'expired' || (service.expiresAt ? new Date(service.expiresAt).getTime() <= Date.now() : false);
  const visibleProposals = getCandidateVisibleApplicationConciergeProposals(service.proposals);
  const clarificationTasks = getCandidateVisibleConciergeClarificationTasks(service.preProposalChecks || service.proposals);
  const proposalGroups = groupApplicationConciergeProposals(visibleProposals);

  const matchingStatus = String(service.matchingStatus || '');
  const matchingActive = MATCHING_STATES.has(matchingStatus);
  const matchingNeedsReview = matchingStatus === 'needs_review';
  const matchingFailed = matchingStatus === 'failed';
  const canVerifyMore = !expired && service.remainingPositions > 0 && matchingStatus === 'complete';
  const verificationPending = canVerifyMore && Number(service.matchingUnverifiedCount) > 0;
  const qualificationNeedsDetails = canVerifyMore && Number(service.matchingClarificationCount) > 0 && clarificationTasks.length === 0;

  const PortalTitle = previewService ? 'h3' : 'h1';
  const SectionTitle = previewService ? 'h4' : 'h2';
  return (
    <PortalShell wide embedded={Boolean(previewService)}>
      <div className="space-y-6">
        <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <PortalTitle className="text-3xl font-bold tracking-[-0.025em] font-display text-heading">{t('jobBoard.concierge.portalTitle')}</PortalTitle>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-subtle">{t('jobBoard.concierge.portalIntro')}</p>
          </div>
          <div className="flex items-center gap-3 rounded-2xl border border-accent-border bg-accent-subtle/60 px-4 py-3">
            <Target className="h-5 w-5 text-accent" aria-hidden="true" />
            <div><p className="text-xs font-semibold uppercase tracking-wide text-accent">{t('jobBoard.concierge.remaining')}</p><p className="text-xl font-bold tabular-nums text-heading">{service.remainingPositions}<span className="text-sm font-medium text-subtle">/{service.maxPositions}</span></p></div>
          </div>
        </header>
        {canResumePayment && (
          <div
            role={retryablePayment ? 'alert' : 'status'}
            className="flex flex-col gap-3 rounded-xl border border-info-border bg-info-subtle p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-start gap-2 text-sm leading-6 text-info">
              {pending ? <Clock3 size={17} className="mt-1 shrink-0" aria-hidden="true" /> : <XCircle size={17} className="mt-1 shrink-0" aria-hidden="true" />}
              <span>{pending ? t('jobBoard.concierge.paymentPending') : t('jobBoard.concierge.paymentFailed')}</span>
            </div>
            <button
              type="button"
              onClick={() => { void startCheckout(serviceId); }}
              disabled={busy === 'checkout'}
              aria-busy={busy === 'checkout'}
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2 text-sm font-bold text-on-accent transition-colors hover:bg-accent-strong disabled:cursor-wait disabled:opacity-60"
            >
              {busy === 'checkout' && <Loader2 size={15} className="animate-spin" aria-hidden="true" />}
              {t('jobBoard.concierge.resumePayment')} · {new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format((service.amountTotal || APPLICATION_CONCIERGE_PRICE_EUR_CENTS) / 100)}
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        {pending && !canResumePayment && <Notice icon={<Clock3 size={17} />} text={t('jobBoard.concierge.paymentPending')} />}
        {service.paymentStatus === 'failed' && !retryablePayment && <Notice icon={<XCircle size={17} />} tone="danger" text={t('jobBoard.concierge.paymentFailed')} />}
        {expired && <Notice icon={<Clock3 size={17} />} tone="warning" text={t('jobBoard.concierge.expired')} />}
        {expired && service.renewalOffer && (
          <section className="rounded-2xl border border-accent bg-accent-subtle p-5" aria-labelledby="concierge-renewal-title">
            <p className="text-xs font-bold uppercase tracking-wider text-accent">{t('jobBoard.concierge.renewalEyebrow')}</p>
            <SectionTitle id="concierge-renewal-title" className="mt-2 text-2xl font-bold font-display text-heading">{t('jobBoard.concierge.renewalTitle')}</SectionTitle>
            <p className="mt-2 text-sm leading-6 text-subtle">{t('jobBoard.concierge.renewalBody')}</p>
            <p className="mt-4 text-3xl font-extrabold text-heading">
              {new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(service.renewalOffer.amountTotal / 100)}
              {service.renewalOffer.discounted && <s className="ml-3 text-base font-normal text-subtle">{formattedPrice}</s>}
            </p>
            {service.renewalOffer.discounted && <p className="mt-2 text-sm font-semibold text-accent">{t('jobBoard.concierge.renewalDeadline', { date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Zurich' }).format(new Date(service.renewalOffer.discountExpiresAt)) })}</p>}
            <label className="mt-4 flex cursor-pointer items-start gap-3 text-sm leading-6 text-body">
              <input type="checkbox" checked={renewalConsent} onChange={(event) => setRenewalConsent(event.target.checked)} className="mt-1 h-5 w-5 shrink-0 accent-accent" />
              <span>{t('jobBoard.concierge.renewalConsent')}</span>
            </label>
            <button type="button" disabled={!renewalConsent || busy === 'checkout'} onClick={() => { void startCheckout(null, false, true); }} className="mt-4 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-accent px-5 py-3 text-sm font-bold text-on-accent transition-colors hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-60">
              {busy === 'checkout' ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <ArrowRight size={16} aria-hidden="true" />}
              {t('jobBoard.concierge.renewalCta')}
            </button>
          </section>
        )}
        {message && <Notice icon={<CheckCircle2 size={17} />} tone="success" text={message} />}
        {displayError && <p role="alert" className="rounded-xl border border-danger-border bg-danger-subtle p-3 text-sm text-danger">{displayError}</p>}
        {!pending && service.paymentStatus === 'paid' && (
          <>
            {clarificationTasks.length > 0 && <section aria-labelledby="concierge-clarification-tasks-title" className="mb-5 rounded-2xl border border-info-border bg-info-subtle/40 p-5 shadow-stripe-sm">
              <SectionTitle id="concierge-clarification-tasks-title" className="font-bold text-heading">{t('jobBoard.concierge.clarificationTasksTitle')}</SectionTitle>
              <p className="mt-1 text-sm leading-6 text-subtle">{t('jobBoard.concierge.clarificationTasksIntro')}</p>
              <div className="mt-3 space-y-3">
                {clarificationTasks.map(proposal => <ProposalCard key={proposal.proposalId} serviceId={service.serviceId} locale={locale} proposal={proposal} disabled={expired || busy !== null} canAccept={service.hasCv && service.hasConsent} busy={busy} onDecision={decide} onInterest={recordInterest} t={t} />)}
              </div>
            </section>}
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,.9fr)]">
              <section className="min-w-0 rounded-2xl border border-edge bg-surface p-5 shadow-stripe-sm" aria-labelledby="concierge-proposals-title">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <SectionTitle id="concierge-proposals-title" className="text-lg font-bold font-display text-heading">{t('jobBoard.concierge.proposalsTitle')}</SectionTitle>
                    <p className="mt-1 text-sm leading-6 text-subtle">{t('jobBoard.concierge.proposalsIntro')}</p>
                  </div>
                  <div className="shrink-0 space-y-1 text-right">
                    <p className="rounded-full bg-surface-raised px-3 py-1 text-xs font-semibold text-muted">
                      {t('jobBoard.concierge.openProposalCount')}: {service.openProposalsCount ?? visibleProposals.filter(proposal => proposal.status === 'proposed' && proposal.eligibilityStatus === 'compatible').length}/{service.maxOpenProposals ?? 3}
                    </p>
                    <div>
                      <p className="text-xs font-medium text-subtle">{t('jobBoard.concierge.acceptedProposalCount')}</p>
                      <p aria-label={`${t('jobBoard.concierge.acceptedProposalCount')}: ${service.acceptedPositionsCount}/${service.maxPositions}`} className="text-xs font-semibold text-heading">
                        {service.acceptedPositionsCount}/{service.maxPositions}
                      </p>
                    </div>
                  </div>
                </div>
                {matchingActive && <div className="mt-5 rounded-xl border border-info-border bg-info-subtle/60 p-4" role="status"><div className="flex items-center gap-2 text-sm font-semibold text-info"><Loader2 size={16} className="animate-spin" aria-hidden="true" />{t('jobBoard.concierge.matchingRunning')}</div><p className="mt-1 text-xs leading-5 text-body">{t('jobBoard.concierge.matchingRunningHint')}</p><div className="mt-4 space-y-2" aria-hidden="true"><div className="h-16 animate-pulse rounded-lg bg-surface" /><div className="h-16 animate-pulse rounded-lg bg-surface" /></div></div>}
                {matchingNeedsReview && <div className="mt-5"><Notice icon={<FileText size={17} />} tone="warning" text={t('jobBoard.concierge.matchingNeedsReview')} /></div>}
                {matchingFailed && <div className="mt-5"><Notice icon={<XCircle size={17} />} tone="danger" text={t('jobBoard.concierge.matchingFailed')} /></div>}
                {verificationPending && <div className="mt-5"><Notice icon={<Clock3 size={17} />} text={t('jobBoard.concierge.verificationPending')} /></div>}
                {qualificationNeedsDetails && <div className="mt-5"><Notice icon={<FileText size={17} />} tone="warning" text={t('jobBoard.concierge.qualificationNeedsDetails')} /></div>}
                <div className="mt-5">
                  {visibleProposals.length === 0 && !matchingActive && !matchingNeedsReview && !matchingFailed && !verificationPending && !qualificationNeedsDetails && <p className="rounded-xl bg-surface-raised p-4 text-sm leading-6 text-subtle">{t('jobBoard.concierge.noProposals')}</p>}
                  {proposalGroups.length > 0 && <div className="space-y-3">
                    {proposalGroups.map(({ category, proposals: groupProposals }, index) => {
                      const labelStatus = category === 'reviewing' ? 'technical_review' : category;
                      return (
                        <details key={category} open={index === 0} className="group overflow-hidden rounded-xl border border-edge bg-surface open:border-accent-border">
                          <summary className="flex min-h-[52px] cursor-pointer list-none items-center gap-3 px-4 py-3 text-sm font-semibold text-body focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent marker:content-none [&::-webkit-details-marker]:hidden">
                            <span className="min-w-0 flex-1">{t('jobBoard.concierge.proposalStatus.' + labelStatus)}</span>
                            <span className="shrink-0 rounded-full bg-surface-raised px-2.5 py-1 text-xs tabular-nums text-muted">{groupProposals.length}</span>
                            <ChevronDown size={17} className="shrink-0 text-muted transition-transform group-open:rotate-180" aria-hidden="true" />
                          </summary>
                          <div className="space-y-3 border-t border-edge p-3">
                            {groupProposals.map((proposal) => <ProposalCard key={proposal.proposalId} serviceId={service.serviceId} locale={locale} proposal={proposal} disabled={expired || busy !== null} canAccept={service.hasCv && service.hasConsent} busy={busy} onDecision={decide} onInterest={recordInterest} t={t} />)}
                          </div>
                        </details>
                      );
                    })}
                  </div>}
                </div>
              </section>

              <section className="min-w-0 rounded-2xl border border-edge bg-surface p-5 shadow-stripe-sm" aria-labelledby="concierge-profile-title">
                <div className="flex items-start gap-3">
                  <div className="rounded-xl bg-accent-subtle p-2.5 text-accent"><ShieldCheck size={20} aria-hidden="true" /></div>
                  <div><SectionTitle id="concierge-profile-title" className="text-lg font-bold font-display text-heading">{t('jobBoard.concierge.profileTitle')}</SectionTitle><p className="mt-1 text-sm leading-6 text-subtle">{t('jobBoard.concierge.profileIntro')}</p></div>
                </div>
                <form className="mt-5 space-y-4" onSubmit={(event) => { event.preventDefault(); void handleSaveProfile(); }}>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="text-sm font-medium text-body">{t('jobBoard.concierge.name')}<input value={name} onChange={(event) => setName(event.target.value)} className="mt-1 w-full rounded-xl border border-edge bg-surface px-3 py-2.5 text-sm text-heading" autoComplete="name" /></label>
                    <label className="text-sm font-medium text-body">{t('jobBoard.concierge.email')}<input value={email} onChange={(event) => setEmail(event.target.value)} className="mt-1 w-full rounded-xl border border-edge bg-surface px-3 py-2.5 text-sm text-heading" type="email" autoComplete="email" /></label>
                  </div>
                  <label className="block text-sm font-medium text-body">{t('jobBoard.concierge.phone')}<input value={phone} onChange={(event) => setPhone(event.target.value)} className="mt-1 w-full rounded-xl border border-edge bg-surface px-3 py-2.5 text-sm text-heading" autoComplete="tel" /></label>
                  <ResidenceLocationInput key={`${serviceId || previewService?.serviceId || "new"}:${authUser?.uid || "anonymous"}`} value={location} countryCode={locationCountryCode} onChange={handleLocationChange} />
                  <p className="-mt-2 text-xs leading-5 text-subtle">{t('jobBoard.concierge.locationHint')}</p>
                  <AssistedApplicationCandidateFacts value={facts} onChange={setFacts} locale={locale} disabled={busy !== null || expired} />
                  <button type="submit" disabled={busy !== null || expired} className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-edge px-4 py-2 text-sm font-semibold text-body transition-colors hover:border-accent hover:text-accent disabled:opacity-60">{busy === 'profile' && <Loader2 size={15} className="animate-spin" aria-hidden="true" />}{t('jobBoard.concierge.saveData')}</button>
                </form>

                <div className="mt-6 border-t border-edge pt-5">
                  {service.hasConsent ? (
                    <div className="rounded-xl border border-success-border bg-success-subtle/70 p-4">
                      <div className="flex items-start gap-3"><CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" /><div><p className="text-sm font-semibold text-heading">{t('jobBoard.concierge.consentRecorded')}</p><p className="mt-1 text-xs leading-5 text-body">{t('jobBoard.concierge.consentStored')}</p><p className="mt-3 flex items-center gap-2 text-xs font-medium text-body"><FileText size={14} className="text-accent" aria-hidden="true" />{service.cvFileName || t('jobBoard.concierge.cvPending')}</p></div></div>
                      <AssistedApplicationLegalLinks className="mt-3 block text-xs text-muted" />
                    </div>
                  ) : (
                    <div className="rounded-xl border border-warning-border bg-warning-subtle/40 p-4">
                      <p className="text-sm font-semibold text-heading">{t('jobBoard.concierge.consentTitle')}</p>
                      <label className="mt-3 flex items-start gap-3 text-sm leading-6 text-body"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-accent" /><span>{t('jobBoard.concierge.consent')}</span></label>
                      <AssistedApplicationLegalLinks className="mt-2 block pl-7 text-xs text-muted" />
                      <button type="button" onClick={() => { void handleRecordConsent(); }} disabled={!consent || busy !== null || expired} className="mt-4 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2 text-sm font-bold text-on-accent transition-colors hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-50">{busy === 'consent' && <Loader2 size={15} className="animate-spin" aria-hidden="true" />}{t('jobBoard.concierge.recordConsent')}</button>
                    </div>
                  )}
                </div>

                <div className="mt-5 rounded-xl border border-dashed border-edge p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div><p className="text-sm font-semibold text-body">{service.hasCv ? <span className="inline-flex items-center gap-2 text-success"><CheckCircle2 size={16} aria-hidden="true" />{t('jobBoard.concierge.cvReady')}</span> : t('jobBoard.concierge.cvTitle')}</p>{service.cvFileName && <p className="mt-1 text-xs text-muted">{service.cvFileName}</p>}</div>
                    <label className={`inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold ${service.hasConsent ? 'bg-accent text-on-accent hover:bg-accent-strong' : 'bg-surface-raised text-muted'}`}><UploadCloud size={16} aria-hidden="true" />{busy === 'cv' ? t('jobBoard.concierge.uploading') : t('jobBoard.concierge.upload')}<input type="file" className="sr-only" disabled={!service.hasConsent || busy !== null || expired} onChange={(event) => { void handleCvChange(event.target.files?.[0]); event.currentTarget.value = ''; }} /></label>
                  </div>
                  <p className="mt-2 text-xs leading-5 text-subtle">{t(service.hasConsent ? 'upload.anyFormat' : 'jobBoard.concierge.consentUploadHint', { mb: MAX_UPLOAD_BYTES / (1024 * 1024) })}</p>
                  <UploadProblemNotice failed={cvProblem} onRetry={(file) => { void handleCvChange(file); }} disabled={busy !== null || expired} />
                  {service.cvProfileStatus === 'needs_review' && <p className="mt-2 text-xs leading-5 text-warning">{t('jobBoard.concierge.cvNeedsReview')}</p>}
                </div>

                <section className="mt-4 rounded-xl border border-edge bg-surface-raised/50 p-4" aria-labelledby="concierge-languages-title">
                  <div className="flex items-start gap-3">
                    <div className="rounded-lg bg-accent-subtle p-2 text-accent"><Plus size={17} aria-hidden="true" /></div>
                    <div className="min-w-0 flex-1">
                      <h3 id="concierge-languages-title" className="text-sm font-bold text-heading">{t('jobBoard.concierge.candidateLanguagesTitle')}</h3>
                      <p className="mt-1 text-xs leading-5 text-subtle">{t('jobBoard.concierge.candidateLanguagesIntro')}</p>
                    </div>
                  </div>
                  {service.candidateLanguageFacts?.confirmedAt && <p className="mt-3 text-xs leading-5 text-success">
                    {t('jobBoard.concierge.candidateLanguagesSavedAt', { date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(service.candidateLanguageFacts.confirmedAt)) })}
                  </p>}
                  {candidateLanguageDeferred ? (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                      {service.candidateLanguageFacts && <p className="text-xs leading-5 text-body">{service.candidateLanguageFacts.listComplete
                        ? t('jobBoard.concierge.candidateLanguagesComplete')
                        : t('jobBoard.concierge.candidateLanguagesIncomplete')}</p>}
                      <button type="button" onClick={() => setCandidateLanguageDeferred(false)} disabled={busy !== null || expired}
                        className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-edge px-3 py-2 text-xs font-semibold text-body hover:border-accent hover:text-accent disabled:opacity-50">
                        {t('jobBoard.concierge.candidateLanguagesEdit')}
                      </button>
                    </div>
                  ) : <form className="mt-4 space-y-3" onSubmit={(event) => { event.preventDefault(); void saveCandidateLanguages(); }}>
                    {candidateLanguageRows.length > 0 && <ul className="space-y-2" aria-label={t('jobBoard.concierge.candidateLanguagesTitle')}>
                      {candidateLanguageRows.map((item) => {
                        const languageLabel = new Intl.DisplayNames([locale], { type: 'language' }).of(item.languageCode) || item.languageCode.toUpperCase();
                        return <li key={item.languageCode} className="flex items-center justify-between gap-3 rounded-lg border border-edge bg-surface px-3 py-2">
                          <span className="min-w-0 text-sm font-medium text-body">{languageLabel}<span className="ml-2 text-xs text-subtle">{t(`jobBoard.concierge.languageLevel.${item.level}`)}</span></span>
                          <button type="button" onClick={() => setCandidateLanguageRows(rows => rows.filter(row => row.languageCode !== item.languageCode))}
                            disabled={busy !== null || expired} aria-label={t('jobBoard.concierge.removeLanguage', { language: languageLabel })}
                            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-muted hover:bg-danger-subtle hover:text-danger disabled:opacity-50">
                            <X size={16} aria-hidden="true" />
                          </button>
                        </li>;
                      })}
                    </ul>}
                    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
                      <label className="text-xs font-semibold text-body">{t('jobBoard.concierge.language')}
                        <select value={candidateLanguageDraft} onChange={(event) => setCandidateLanguageDraft(event.target.value as CandidateLanguageCode | '')}
                          className="mt-1 min-h-[42px] w-full rounded-lg border border-edge bg-surface px-3 text-sm text-heading" disabled={busy !== null || expired}>
                          <option value="">{t('jobBoard.concierge.selectLanguage')}</option>
                          {CANDIDATE_LANGUAGE_OPTIONS.filter(([code]) => !candidateLanguageRows.some(row => row.languageCode === code)).map(([code]) => (
                            <option key={code} value={code}>{new Intl.DisplayNames([locale], { type: 'language' }).of(code) || code.toUpperCase()}</option>
                          ))}
                        </select>
                      </label>
                      <label className="text-xs font-semibold text-body">{t('jobBoard.concierge.languageLevel')}
                        <select value={candidateLanguageDraftLevel} onChange={(event) => setCandidateLanguageDraftLevel(event.target.value as CandidateLanguageLevel)}
                          className="mt-1 min-h-[42px] w-full rounded-lg border border-edge bg-surface px-3 text-sm text-heading" disabled={busy !== null || expired}>
                          {CANDIDATE_LANGUAGE_LEVELS.map(level => <option key={level} value={level}>{t(`jobBoard.concierge.languageLevel.${level}`)}</option>)}
                        </select>
                      </label>
                      <button type="button" disabled={!candidateLanguageDraft || candidateLanguageRows.length >= MAX_CANDIDATE_LANGUAGES || busy !== null || expired}
                        onClick={() => {
                          if (!candidateLanguageDraft) return;
                          setCandidateLanguageRows(rows => [...rows, { languageCode: candidateLanguageDraft, level: candidateLanguageDraftLevel }]);
                          setCandidateLanguageDraft('');
                          setCandidateLanguageDraftLevel('unknown');
                        }}
                        className="mt-4 inline-flex min-h-[42px] items-center justify-center gap-2 self-end rounded-lg border border-edge px-3 py-2 text-xs font-semibold text-body hover:border-accent hover:text-accent disabled:opacity-50">
                        <Plus size={14} aria-hidden="true" />{t('jobBoard.concierge.addLanguage')}
                      </button>
                    </div>
                    <p className="text-xs leading-5 text-subtle">{t('jobBoard.concierge.candidateLanguagesLimit', { count: String(MAX_CANDIDATE_LANGUAGES) })}</p>
                    <label className="flex items-start gap-2 rounded-lg bg-surface p-3 text-xs leading-5 text-body">
                      <input type="checkbox" checked={candidateLanguageListComplete} onChange={event => setCandidateLanguageListComplete(event.target.checked)}
                        disabled={busy !== null || expired} className="mt-0.5 h-4 w-4 shrink-0 accent-accent" />
                      <span>{t('jobBoard.concierge.candidateLanguagesCompleteCheck')}</span>
                    </label>
                    <p className="text-xs leading-5 text-subtle">{t('jobBoard.concierge.candidateLanguagesUnknownLevel')}</p>
                    <div className="flex flex-wrap gap-2">
                      <button type="submit" disabled={busy !== null || expired || !service.hasConsent || !service.hasCv}
                        className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2 text-xs font-bold text-on-accent hover:bg-accent-strong disabled:opacity-50">
                        {busy === 'languages' && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}{t('jobBoard.concierge.saveCandidateLanguages')}
                      </button>
                      <button type="button" disabled={busy !== null} onClick={() => setCandidateLanguageDeferred(true)}
                        className="inline-flex min-h-[42px] items-center rounded-lg border border-edge px-4 py-2 text-xs font-semibold text-subtle hover:text-body disabled:opacity-50">
                        {t('jobBoard.concierge.candidateLanguagesLater')}
                      </button>
                    </div>
                    {(!service.hasConsent || !service.hasCv) && <p className="text-xs leading-5 text-subtle">{t('jobBoard.concierge.candidateLanguagesPrerequisite')}</p>}
                  </form>}
                </section>
              </section>
            </div>
            <p className="text-xs leading-5 text-muted">{t('jobBoard.concierge.noGuarantee')}</p>
          </>
        )}
      </div>
      {paymentWidget}
    </PortalShell>
  );
}

function PortalShell({ children, wide = false, embedded = false }: { children: ReactNode; wide?: boolean; embedded?: boolean }) {
  if (embedded) return <div className={`${REPLAY_PRIVATE_CLASS} min-w-0`} {...REPLAY_PRIVATE_ATTRS}>{children}</div>;
  return <main className={`${REPLAY_PRIVATE_CLASS} mx-auto ${wide ? 'max-w-5xl' : 'max-w-3xl'} px-4 py-8 sm:py-12`} {...REPLAY_PRIVATE_ATTRS}><section className="rounded-3xl border border-edge bg-surface p-5 shadow-sm sm:p-8">{children}</section></main>;
}

function Info({ icon, label }: { icon: ReactNode; label: string }) {
  return <div className="flex items-start gap-2 rounded-xl border border-edge bg-surface p-3 text-sm font-semibold leading-5 text-body">{icon}<span>{label}</span></div>;
}

function Step({ number, title, text }: { number: string; title: string; text: string }) {
  return (
    <li className="flex gap-3">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-bold text-on-accent" aria-hidden="true">{number}</span>
      <div>
        <h3 className="font-bold text-heading">{title}</h3>
        <p className="mt-1 text-sm leading-6 text-subtle">{text}</p>
      </div>
    </li>
  );
}

function Benefit({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <li className="border-t border-edge pt-4">
      <div className="flex items-center gap-2 text-accent">{icon}<h3 className="font-bold text-heading">{title}</h3></div>
      <p className="mt-2 text-sm leading-6 text-subtle">{text}</p>
    </li>
  );
}

function IncludedValue({ value, label }: { value: string; label: string }) {
  return (
    <div className="border-t-2 border-accent pt-3">
      <p className="text-3xl font-bold tracking-[-0.02em] font-display text-heading">{value}</p>
      <p className="mt-1 text-sm leading-6 text-subtle">{label}</p>
    </div>
  );
}

function Notice({ icon, text, tone = 'info' }: { icon: ReactNode; text: string; tone?: 'info' | 'danger' | 'warning' | 'success' }) {
  const styles = { info: 'border-info-border bg-info-subtle text-info', danger: 'border-danger-border bg-danger-subtle text-danger', warning: 'border-warning-border bg-warning-subtle text-warning', success: 'border-success-border bg-success-subtle text-success' };
  return <div role="status" className={`flex items-start gap-2 rounded-xl border p-3 text-sm ${styles[tone]}`}>{icon}<span>{text}</span></div>;
}

/** As the server accepts it (functions/src/applicationConciergeCore.js, candidateAnswerInput). */
const MAX_PROPOSAL_ANSWER = 500;

function ProposalCard({ proposal, serviceId, locale, disabled, canAccept, busy, onDecision, onInterest, t }: {
  proposal: ApplicationConciergeProposal; serviceId: string; locale: 'it' | 'en' | 'de' | 'fr'; disabled: boolean; canAccept: boolean; busy: string | null;
  onDecision: (proposal: ApplicationConciergeProposal, decision: 'accept' | 'decline', declineReason?: string) => void;
  /** Resolves to true once the answers are saved. */
  onInterest: (proposal: ApplicationConciergeProposal, answers: Array<{ questionId: string; answer: string }>) => Promise<boolean>;
  t: (key: string, params?: Record<string, string>) => string;
}) {
  const proposed = proposal.status === 'proposed';
  const preProposalCheck = proposal.status === 'preproposal_check';
  const accepted = proposal.status === 'accepted';
  const requiredQuestions = (proposal.clarificationQuestions || []).filter(question => question.required);
  const needsCandidateFacts = (proposed || preProposalCheck) && proposal.eligibilityStatus === 'clarification_required' && requiredQuestions.length > 0;
  const eligibilityConfirmed = proposal.eligibilityStatus === 'compatible';
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // What is being answered stays in this browser until it is saved, except where the question asks for sensitive data.
  const answerDraft = useTextDraft(needsCandidateFacts ? textDraftScope('proposal', serviceId, proposal.proposalId) : null,
    Object.fromEntries(requiredQuestions.filter(question => !asksForSensitiveData(question)).map(question => [question.id, answers[question.id] || ''])),
    stored => setAnswers(current => ({ ...Object.fromEntries(Object.entries(stored).filter(([id, text]) => typeof text === 'string'
      && requiredQuestions.some(question => question.id === id))) as Record<string, string>, ...current })));
  const answerTooLong = requiredQuestions.some(question => String(answers[question.id] || '').trim().length > MAX_PROPOSAL_ANSWER);
  const [declineReason, setDeclineReason] = useState('');
  const [jobHref, setJobHref] = useState<string | null>(null);
  const [jobLinkError, setJobLinkError] = useState(false);
  const [linkAttempt, setLinkAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setJobHref(null); setJobLinkError(false);
    const timer = window.setTimeout(() => { controller.abort(); if (!cancelled) setJobLinkError(true); }, 10_000);
    void conciergeProposalJobHref(proposal, serviceId, locale, controller.signal).then(href => {
      if (!controller.signal.aborted) setJobHref(href);
    }).catch(() => { if (!cancelled) setJobLinkError(true); }).finally(() => window.clearTimeout(timer));
    return () => { cancelled = true; controller.abort(); window.clearTimeout(timer); };
  }, [proposal.jobId, proposal.proposalId, serviceId, locale, linkAttempt]);
  const displayStatus = conciergeProposalDisplayStatus(proposal);
  // Owner decision 2026-11-11: an undecided proposal the candidate could accept is accepted by the platform at
  // autoAcceptAt. A proposal still being verified waits on the platform, not on that clock.
  const autoAcceptMs = proposed && canAccept && proposal.eligibilityStatus === 'compatible' && displayStatus === 'proposed' && proposal.autoAcceptAt
    ? Date.parse(proposal.autoAcceptAt) : Number.NaN;
  const autoAcceptDate = Number.isFinite(autoAcceptMs) ? new Date(autoAcceptMs) : null;
  const statusTone = displayStatus === 'submitted' || displayStatus === 'employer_auto_acknowledgement' ? 'bg-success-subtle text-success'
    : displayStatus === 'failed' ? 'bg-danger-subtle text-danger'
    : ['proposed', 'needs_clarification', 'needs_verification', 'needs_review', 'needs_answers'].includes(displayStatus) ? 'bg-warning-subtle text-warning'
    : ['queued', 'sending', 'retry_scheduled', 'technical_review', 'unknown'].includes(displayStatus) ? 'bg-info-subtle text-info'
    : 'bg-surface-raised text-muted';
  const childKey = displayStatus === 'needs_answers' ? 'childNeedsAnswers'
    : displayStatus === 'needs_review' ? 'childNeedsReview'
    : displayStatus === 'submitted' || displayStatus.startsWith('employer_') ? 'childSubmitted'
    : displayStatus === 'failed' ? 'childFailed'
    : displayStatus === 'unknown' ? 'childUnknown'
    : displayStatus === 'technical_review' || displayStatus === 'retry_scheduled' ? 'childProcessing'
    : 'childPreparing';
  return <article className="rounded-xl border border-edge p-4 transition-colors hover:border-accent-border">
    <div className="flex flex-wrap items-start gap-3">
      <div className="flex min-w-0 flex-1 basis-48 items-start gap-3">
      <div className="mt-0.5 rounded-lg bg-accent-subtle p-2 text-accent"><FileText size={17} aria-hidden="true" /></div>
      <div className="min-w-0 flex-1"><h3 className="break-words font-bold text-heading">{proposal.jobTitle}</h3><p className="text-sm text-subtle">{proposal.companyName}{proposal.location ? ` · ${proposal.location}` : ''}</p>
        {eligibilityConfirmed && typeof proposal.matchScore === 'number' && <p className="mt-2 text-xs font-semibold text-accent">{t('jobBoard.concierge.matchScore')}: {Math.round(proposal.matchScore)}</p>}</div>
      </div>
      <span className={`max-w-[45%] shrink-0 rounded-full px-2 py-1 text-center text-xs font-bold ${statusTone}`}>{t(displayStatus.startsWith('employer_') ? `jobBoard.assisted.employerResponse.${displayStatus.slice(9)}` : `jobBoard.concierge.proposalStatus.${displayStatus}`)}</span>
    </div>
    {eligibilityConfirmed && proposal.matchReasons?.length ? <ul className="mt-3 space-y-1 text-xs leading-5 text-subtle">{proposal.matchReasons.slice(0, 3).map(reason => <li key={reason} className="flex gap-2"><CheckCircle2 size={13} className="mt-0.5 shrink-0 text-success" aria-hidden="true" />{reason}</li>)}</ul> : null}
    {accepted && proposal.childApplicationId && <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-surface-raised p-3">
      <div className="min-w-0"><p className="text-sm font-semibold text-heading">{t(displayStatus === 'withdrawn' ? 'jobBoard.concierge.proposalStatus.withdrawn' : `jobBoard.concierge.${childKey}`)}</p><AssistedApplicationEmployerResponse response={proposal.childEmployerResponse} timeline={proposal.childEmployerResponseTimeline} compact /></div>
      <a href={conciergeServiceHref(serviceId, locale, proposal.childApplicationId)} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-bold text-on-accent hover:bg-accent-strong">{t(`jobBoard.concierge.${displayStatus === 'needs_answers' ? 'answerChild' : displayStatus === 'needs_review' ? 'reviewChild' : 'openChild'}`)}<ArrowRight size={16} aria-hidden="true" /></a>
    </div>}
    <div className="mt-4 flex flex-wrap items-center gap-2">
      {jobHref ? <a href={jobHref} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-accent hover:underline">{t('jobBoard.concierge.openJob')}</a> : jobLinkError ? <button type="button" onClick={() => setLinkAttempt(value => value + 1)} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-accent hover:underline">{t('jobBoard.concierge.retryJob')}</button> : <span className="text-xs text-subtle">{t('jobBoard.concierge.loading')}</span>}
    </div>
    {needsCandidateFacts && <form className="mt-4 space-y-3 rounded-lg border border-info-border bg-info-subtle/50 p-3" onSubmit={(event) => {
      event.preventDefault();
      void onInterest(proposal, requiredQuestions.map(question => ({ questionId: question.id, answer: answers[question.id] || '' })))
        .then(saved => { if (saved) answerDraft.clear(); });
    }}>
      <div><p className="text-sm font-semibold text-heading">{t('jobBoard.concierge.clarificationTitle')}</p><p className="mt-1 text-xs leading-5 text-body">{t('jobBoard.concierge.interestOnly')}</p></div>
      {requiredQuestions.map(question => <label key={question.id} className="block text-xs font-semibold text-body">
        {question.question}
        {question.why && <span className="mt-1 block font-normal leading-5 text-subtle">{question.why}</span>}
        <textarea value={answers[question.id] || ''} onChange={event => setAnswers(current => ({ ...current, [question.id]: event.target.value }))}
          required rows={2} disabled={disabled} className="mt-1 w-full rounded-lg border border-edge bg-surface px-3 py-2 text-sm font-normal text-heading" />
        <TextLimitHint length={String(answers[question.id] || '').trim().length} max={MAX_PROPOSAL_ANSWER} />
      </label>)}
      <button type="submit" disabled={disabled || answerTooLong || requiredQuestions.some(question => !String(answers[question.id] || '').trim())}
        className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-accent px-3 py-2 text-xs font-bold text-on-accent disabled:cursor-not-allowed disabled:opacity-50">
        {busy === `interest:${proposal.proposalId}` && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
        {t(proposal.candidateInterestRecorded ? 'jobBoard.concierge.updateInterestAnswers' : 'jobBoard.concierge.recordInterest')}
      </button>
      {proposal.candidateInterestRecorded && <p className="text-xs leading-5 text-success">{t('jobBoard.concierge.interestRecorded')}</p>}
    </form>}
    {proposed && eligibilityConfirmed && <div className="mt-4 flex flex-wrap items-end gap-2">
      <button type="button" disabled={disabled || !canAccept || displayStatus === 'needs_verification'} onClick={() => onDecision(proposal, 'accept')} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-accent px-3 py-2 text-xs font-bold text-on-accent disabled:cursor-not-allowed disabled:opacity-50">{busy === `accept:${proposal.proposalId}` && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}{t('jobBoard.concierge.accept')}</button>
      <label className="text-xs font-medium text-subtle">{t('jobBoard.concierge.declineReasonLabel')}
        <select value={declineReason} onChange={event => setDeclineReason(event.target.value)} disabled={disabled}
          className="mt-1 min-h-[40px] rounded-lg border border-edge bg-surface px-2 text-xs text-body">
          <option value="">{t('jobBoard.concierge.declineReasonOptional')}</option>
          {(['role', 'location', 'contract', 'schedule', 'sector', 'seniority'] as const).map(reason => <option key={reason} value={reason}>{t(`jobBoard.concierge.declineReason.${reason}`)}</option>)}
        </select>
      </label>
      <button type="button" disabled={disabled} onClick={() => onDecision(proposal, 'decline', declineReason || undefined)} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-edge px-3 py-2 text-xs font-semibold text-subtle hover:text-body disabled:opacity-50">{t('jobBoard.concierge.decline')}</button>
    </div>}
    {proposal.status === 'retracted' && proposal.eligibilityUnresolved && <p className="mt-2 text-xs text-subtle">{t('jobBoard.concierge.eligibilityUnresolved')}</p>}
    {proposed && proposal.eligibilityStatus === 'compatible' && !canAccept && <p className="mt-2 text-xs text-subtle">{t('jobBoard.concierge.acceptHint')}</p>}
    {autoAcceptDate && <p className="mt-2 text-xs text-subtle">{autoAcceptDate.getTime() > Date.now()
      ? t('jobBoard.concierge.autoAcceptAt', {
        time: new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(autoAcceptDate),
        date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(autoAcceptDate),
      })
      : t('jobBoard.concierge.autoAcceptDue')}</p>}
    {accepted && proposal.decidedBy === 'platform_timeout' && <p className="mt-2 text-xs text-subtle">{t('jobBoard.concierge.autoAccepted')}</p>}
  </article>;
}
