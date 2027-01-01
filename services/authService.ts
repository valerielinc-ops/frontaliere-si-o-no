/**
 * Firebase Authentication Service
 * Google + Facebook Sign-In per Dashboard e Forum
 * Includes Google One Tap for seamless sign-in
 * Account linking: same email across providers merges automatically
 * 
 * PERFORMANCE: Firebase Auth SDK viene caricato LAZILY al primo uso,
 * simile ad analytics.ts. Questo evita di includere firebase/auth
 * nel bundle critico iniziale.
 */

import { useState, useEffect, useCallback } from 'react';
import { hasActiveSlot } from '@/services/popupQueue';
import { reportCaughtError } from '@/services/errorReporter';
import { t } from '@/services/i18n';
import { clearAllTextDrafts } from '@/services/textDrafts';
import { isNewsletterAutologinInFlight, parseNewsletterAutologin } from './newsletterAutologinSignal';
import { resilientImport } from '@/services/resilientImport';
import { isJobBoardSectionPathname } from '../scripts/lib/jobBoardSections.mjs';
import {
 clearOneTapCooldown,
 isFedCmPromptContext,
 isOneTapCoolingDown,
 recordOneTapRefusal,
} from '@/services/oneTapCooldown';
import {
 hasFirebaseAuthPersistence,
 hasStoredFirebaseAuthUser,
 setFirebaseAuthSessionMarker,
} from '@/services/firebaseAuthPersistence';
import {
 AUTH_PROVIDER_SURFACES,
 CONSENT_SURFACE_BY_COMPONENT,
 CONSENT_TEXTS,
 consentDisplayText,
 consentLocale,
} from '@/services/consentTexts';
import {
 JOBGATE_EXPERIMENT_ID,
 jobGateSubscriberVariant,
 normalizeJobGateArm,
} from '@/services/jobGateExperimentCore.mjs';

const LEGACY_JOBGATE_V4_EXPERIMENT_ID = 'jobgate-v4';
const LEGACY_JOBGATE_V4_ARMS: ReadonlySet<string> = new Set([
 'control',
 'navy_panel',
 'spotlight',
 'actions_first',
]);
// ─── Lazy Firebase Auth Loading ────────────────────────────────

let _auth: any = null;
let _authModule: any = null;
let _firebaseAuthLoading: Promise<void> | null = null;
let _eagerAuthRequested = false;

function logAuthDebug(event: string, details?: Record<string, unknown>): void {
 if (typeof window === 'undefined') return;
 try {
 const payload = {
 event,
 path: window.location.pathname + window.location.search,
 ts: new Date().toISOString(),
 ...details,
 };
 console.log('[AuthDebug]', payload);
 } catch (error) {
 console.log('[AuthDebug]', event, details, error);
 }
}

/** Keep synchronous static gates in step with Firebase's confirmed state. */
function mirrorAuthSessionMarker(user: unknown | null): void {
 if (typeof window === 'undefined') return;
 setFirebaseAuthSessionMarker(window.localStorage, Boolean(user));
}

/** Resolve Firebase's confirmed guest/registered audience for the static ad shell. */
export function resolveAdsAuthState(user: unknown | null): 'anonymous' | 'authenticated' {
 if (user === null || user === undefined) return 'anonymous';
 if (typeof user === 'object' && user !== null
     && (user as { isAnonymous?: unknown }).isAnonymous === true) return 'anonymous';
 return 'authenticated';
}

function publishAdsAuthState(user: unknown | null): void {
 if (typeof window === 'undefined') return;
 const state = resolveAdsAuthState(user);
 const authWindow = window as Window & { __ftAdsAuthState?: 'unknown' | 'anonymous' | 'authenticated' };
 if (authWindow.__ftAdsAuthState === state) return;
 authWindow.__ftAdsAuthState = state;
 window.dispatchEvent(new CustomEvent('frontaliere:auth-state', { detail: state }));
}

/** Lightweight synchronous check for an existing Firebase Auth session in localStorage. */
export function hasPersistedAuthSession(): boolean {
 if (typeof window === 'undefined') return false;
 return hasFirebaseAuthPersistence(window.localStorage);
}

function shouldStartAuthImmediately(): boolean {
 if (_eagerAuthRequested) return true;
 if (typeof window === 'undefined') return false;
 if ((window as Window & { __ftAdsAuthStateRequested?: boolean }).__ftAdsAuthStateRequested) return true;
 // If there's already a persisted session, start auth immediately so the user
 // appears logged in right away — no interaction required.
 if (hasPersistedAuthSession()) return true;
 const params = new URLSearchParams(window.location.search);
 // Credential subset (ac/at/authToken) derives from the shared parser so the
 // param names can't drift from the in-flight signal. The `ne`-only check and
 // the broader newsletter/oobCode/confirm triggers stay local by design.
 const autologin = parseNewsletterAutologin(params);
 return (
 window.location.pathname.includes('/gestione-contenuti-xk9mp2q')
 || (params.get('mode') === 'signIn' && Boolean(params.get('oobCode')))
 || params.get('newsletter_autologin') === '1'
 || Boolean(autologin.code || autologin.legacyToken)
 || Boolean(params.get('ne'))
 || params.get('action') === 'confirm_newsletter'
 );
}

async function ensureFirebaseAuth(): Promise<void> {
 if (_auth) return;
 if (_firebaseAuthLoading) return _firebaseAuthLoading;
 _firebaseAuthLoading = (async () => {
 try {
 logAuthDebug('ensureFirebaseAuth:start');
 const [firebaseModule, authModule] = await Promise.all([
 resilientImport(() => import('@/services/firebase'), (m) => typeof m.getApp === 'function'),
 resilientImport(() => import('firebase/auth'), (m) => typeof m.getAuth === 'function'),
 ]);
 _authModule = authModule;
 const appInstance = await firebaseModule.getApp();
 // Use a local variable until fully initialized — assigning to _auth early
 // creates a race condition where concurrent callers hit `if (_auth) return`
 // and call SDK methods (e.g. isSignInWithEmailLink) on a partially-initialized
 // instance, causing Firebase to call extractQuerystring(authDomain) before
 // authDomain is populated, throwing TypeError: Cannot read properties of
 // undefined (reading 'indexOf').
 const authInstance = authModule.getAuth(appInstance);
 // Ensure session survives even if IndexedDB is unavailable
 await authModule.setPersistence(authInstance, authModule.browserLocalPersistence);
 // Wait for Firebase Auth internal initialization to complete.
 // getAuth() returns synchronously but internal config (apiKey, authDomain)
 // may not be ready yet — calling SDK methods before this resolves causes
 // TypeError on internal property access (e.g. indexOf on undefined).
 if (typeof authInstance.authStateReady === 'function') {
 await authInstance.authStateReady();
 }
 // Only expose _auth after full initialization is confirmed.
 _auth = authInstance;
 mirrorAuthSessionMarker(authInstance.currentUser);
 logAuthDebug('ensureFirebaseAuth:ready', {
 authDomain: appInstance?.options?.authDomain || null,
 hasCurrentUser: Boolean(_auth?.currentUser),
 configReady: Boolean(_auth?.config?.apiKey),
 });
 } catch (error) {
 console.warn('[Auth] Failed to load Firebase Auth', error);
 logAuthDebug('ensureFirebaseAuth:error', {
 message: error instanceof Error ? error.message : String(error),
 });
 reportCaughtError(error, 'auth.loadFirebaseAuth');
 }
 })();
 return _firebaseAuthLoading;
}

function getAuthInstance(): any {
 return _auth;
}

/**
 * Whether this page has, or may be about to have, a Firebase user: Auth loaded
 * or loading, a session on disk, a link or a redirect return that signs in.
 * Unknown counts as yes.
 */
function mayHaveAuthUser(): boolean {
 if (getAuthInstance() || _firebaseAuthLoading) return true;
 // Reading a blocked storage throws, here and in shouldStartAuthImmediately().
 try {
  return shouldStartAuthImmediately()
   || Boolean(window.sessionStorage.getItem('auth_redirect_provider'))
   || hasStoredFirebaseAuthUser(window.localStorage);
 } catch {
  return true;
 }
}

/** Phones sign in with a redirect (popups are often blocked there), the others with a popup. */
function signsInByRedirect(): boolean {
 return /Android|iPhone|iPad|iPod|Opera Mini|IEMobile|WPDesktop/i.test(navigator.userAgent);
}

/** The session Firebase restored in this browser (after authStateReady), or null. */
export async function getRestoredAuthUser(): Promise<any | null> {
 await ensureFirebaseAuth();
 return getAuthInstance()?.currentUser ?? null;
}

// ─── User Profile Persistence ────────────────────────────────

function authProviderSourceChannel(provider: string): string {
 const normalized = String(provider || '').toLowerCase();
 if (normalized.includes('facebook')) return 'auth_facebook';
 if (normalized.includes('linkedin')) return 'auth_linkedin';
 if (normalized.includes('email')) return 'auth_email';
 return 'auth_google';
}

function authProviderFromUser(user: any): 'google' | 'facebook' | 'linkedin' | 'email' {
 const ids = Array.isArray(user?.providerData)
  ? user.providerData.map((item: any) => String(item?.providerId || '').toLowerCase())
  : [];
 if (ids.some((id: string) => id.includes('facebook'))) return 'facebook';
 if (ids.some((id: string) => id.includes('linkedin'))) return 'linkedin';
 if (ids.some((id: string) => id.includes('google'))) return 'google';
 return 'email';
}

/**
 * Upsert fields for the attribution of an authentication-driven write.
 *
 * With a surface context (a box that started the login, One Tap, the
 * LinkedIn callback) the write is a real touch and overwrites the last-touch
 * fields. Without one it is a reconciliation (session restore, generic login)
 * and only fills what the row lacks, so it cannot erase the box that actually
 * produced the signup. First-touch `source`/`source_channel` never change here.
 */
export function buildAuthAttributionUpsertFields(
 attribution: AuthAttributionContext | null,
 currentPath: string | null,
): {
 sourcePage: string | null;
 sourceCta: string | null;
 sourceComponent: string;
 sourceRouteFamily: string | null;
 attributionMode: 'overwrite' | 'fill';
} {
 const normalized = normalizeAuthAttribution(attribution);
 if (normalized && (normalized.cta || normalized.component)) {
  return {
   sourcePage: normalized.page || currentPath,
   sourceCta: normalized.cta || null,
   sourceComponent: normalized.component || 'authService',
   sourceRouteFamily: normalized.routeFamily || null,
   attributionMode: 'overwrite',
  };
 }
 // A page-only context (generic LinkedIn button) still knows the origin page,
 // which the callback URL does not; the route family is derived from it.
 return {
  sourcePage: normalized?.page || currentPath,
  sourceCta: null,
  sourceComponent: 'authService',
  sourceRouteFamily: normalized?.page ? null : 'authentication',
  attributionMode: 'fill',
 };
}

// Auth writes for one tab run one at a time: the auth-state listener and the
// foreground sign-in handler both reconcile the same row, and two concurrent
// read-modify-write cycles would let the background one clobber the box
// attribution written by the foreground one.
let authProfileWriteQueue: Promise<void> = Promise.resolve();

/**
 * What started a profile write, which decides whether it may register.
 *
 *  - `sign_in` (default): a login the person just performed — the act the
 *    #8754 policy counts as registration under the terms.
 *  - `session_restore`: the auth-state listener re-reading a persisted
 *    session on page load. Nobody did anything; it is not an act.
 *  - `custom_token`: a session minted from a link — the `ac` autologin of a
 *    newsletter email, the DOI confirmation, the unsubscribe/resubscribe
 *    actions. Opening a link is not consent either: a document without a
 *    relationship keeps none, and the communications banner asks instead.
 */
export type AuthProfileTrigger = 'sign_in' | 'session_restore' | 'custom_token';

export interface SaveUserProfileOptions {
 trigger?: AuthProfileTrigger;
 /** A surface the caller knows better than the attribution (email link). */
 consentSurface?: string | null;
 /** GIS `select_by` of a One Tap credential, kept in the audit event. */
 oneTapSelectBy?: string | null;
}

/**
 * Register the account that just signed in in the base communications
 * relationship, then enrich its profile. The registration terms describe the
 * newsletter + job-alert relationship; feature-specific alerts are added by
 * the source channel (or by the backfill trigger when context arrives later).
 * This is intentionally best-effort so a Firestore outage never prevents
 * Firebase Authentication from completing.
 *
 * The consent record says what really happened: the surface the login came
 * from and whether a notice was on screen, measured at the act. A reconciling
 * trigger (session restore, link autologin) only refreshes the profile of a
 * document that already carries a relationship; it never creates one.
 *
 * `jobContext`/`attribution` left `undefined` mean "foreground sign-in":
 * the pending contexts saved before the login are consumed synchronously,
 * at call time, so they bind to this login and not to a later one. Passing
 * `null` consumes nothing.
 */
export async function saveUserProfileToFirestore(
 user: any,
 provider: 'google' | 'facebook' | 'linkedin' | 'email',
 jobContext?: AuthJobContext | null,
 attribution?: AuthAttributionContext | null,
 options: SaveUserProfileOptions = {},
): Promise<void> {
 const trigger: AuthProfileTrigger = options.trigger || 'sign_in';
 const foreground = trigger === 'sign_in';
 const context = foreground && jobContext === undefined ? consumeAuthJobContext() : (jobContext ?? null);
 const attributionContext = attribution !== undefined
  ? attribution
  : (foreground && jobContext === undefined ? consumeAuthAttributionContext() : null);
 const run = authProfileWriteQueue.then(() => writeUserProfileToFirestore(
  user,
  provider,
  context,
  attributionContext,
  { ...options, trigger },
 ));
 authProfileWriteQueue = run.catch(() => {});
 return run;
}

async function writeUserProfileToFirestore(
 user: any,
 provider: 'google' | 'facebook' | 'linkedin' | 'email',
 context: AuthJobContext | null,
 attribution: AuthAttributionContext | null,
 options: SaveUserProfileOptions & { trigger: AuthProfileTrigger },
): Promise<void> {
 try {
 const email = getAuthEmail(user)?.trim().toLowerCase();
 if (!email) return;

 const [{ getApp }, fsModule] = await Promise.all([
 resilientImport(() => import('@/services/firebase'), (m) => typeof m.getApp === 'function'),
 resilientImport(() => import('firebase/firestore'), (m) => typeof m.getFirestore === 'function'),
 ]);

 const db = fsModule.getFirestore(await getApp());
 const subRef = fsModule.doc(db, 'newsletter_subscribers', email);

 const displayName = user.displayName || null;
 const nameParts = displayName ? displayName.split(' ') : [];

 const profileData: Record<string, unknown> = {
 auth_uid: user.uid,
 auth_provider: provider,
 name: displayName,
 firstName: nameParts[0] || null,
 lastName: nameParts.length > 1 ? nameParts.slice(1).join(' ') : null,
 photoURL: user.photoURL || null,
 lastLoginAt: fsModule.serverTimestamp(),
 updatedAt: fsModule.serverTimestamp(),
 };

 if (options.trigger !== 'sign_in') {
  // Reconciliation: a restored session or a link autologin is not an act.
  // Only a document that already carries a relationship gets its login
  // fields refreshed; a missing one stays missing (no profile-only rows)
  // and one without a relationship stays without — the communications
  // banner is where that person is asked.
  const existing = await fsModule.getDoc(subRef);
  if (!existing.exists()) return;
  const { hasSubscriptionBasis } = await import('./subscriberConsent.mjs');
  if (!hasSubscriptionBasis(existing.data())) return;
  await fsModule.setDoc(subRef, profileData, { merge: true });
  return;
 }

 const { upsertNewsletterSubscriber } = await import('./newsletterSubscribers');
 const sourceChannel = authProviderSourceChannel(provider);
 const consentSurface = resolveAuthConsentSurface({
  provider,
  attribution,
  jobContext: context,
  oneTapPromptSurface: lastOneTapPromptSurface,
  explicitSurface: options.consentSurface ?? null,
 });
 const jobGateVariant = jobGateSubscriberVariantFor(context, consentSurface);
 await upsertNewsletterSubscriber(db, {
  email,
  userId: user.uid || null,
  name: user.displayName || null,
  source: sourceChannel,
  sourceChannel,
  ...buildAuthAttributionUpsertFields(
   attribution,
   typeof window !== 'undefined' ? window.location.pathname : null,
  ),
  locale: typeof navigator !== 'undefined' ? navigator.language : 'it',
  jobContext: context
   ? {
    slug: context.slug || null,
    company: context.company || null,
    title: context.title || null,
    location: context.location || null,
    category: context.category || null,
    searchQuery: context.searchQuery || null,
   }
   : null,
  registrationTermsAccepted: true,
  registrationMethod: provider === 'email' ? 'email' : 'authenticated',
  skipConfirmationEmail: provider !== 'email',
  ...(jobGateVariant ? { variant: jobGateVariant } : {}),
  // The consent record of this login. Owner decision of 2026-09-25: a sign-in
  // is the registration act under the terms, so it is recorded with the
  // current registration formula as displayed, on every surface; the surface
  // the login came from is kept as `consentOrigin`.
  consentOrigin: consentSurface,
  consentTextDisplayed: true,
  confirmationMethod: user?.emailVerified === false ? 'none' : 'provider_verified_email',
  confirmedViaSurface: consentSurface,
  consentAudit: {
   trigger: options.trigger,
   provider,
   ...(options.oneTapSelectBy ? { one_tap_select_by: options.oneTapSelectBy } : {}),
  },
 }, {
  // An idempotent login write, not a new interactive newsletter/alert
  // subscription attempt: the per-device subscription limit does not apply.
  skipRateLimit: true,
 });

 await fsModule.setDoc(subRef, profileData, { merge: true });
 } catch (err) {
 // Best-effort: don't break login if Firestore write fails. When the
 // registration itself was refused, no profile row is written either: a
 // document with login fields and no relationship is exactly the
 // profile-only shape the senders had to learn to skip.
 console.warn('[Auth] Failed to register/enrich subscriber profile:', err);
 }
}

// ─── Auth Functions ──────────────────────────────────────────

function setAuthRedirectState(provider: 'google' | 'facebook'): void {
 if (typeof window === 'undefined') return;
 const redirectPath = window.location.pathname + window.location.search;
 sessionStorage.setItem('auth_redirect_path', redirectPath);
 sessionStorage.setItem('auth_redirect_provider', provider);
 logAuthDebug('redirect-state:set', { provider, redirectPath });
}

/**
 * Google Sign-In.
 *
 * authDomain: auth.frontaliereticino.ch (custom domain, registered as authorized
 * redirect URI in Google Cloud Console OAuth client, no COOP:same-origin header).
 *
 * Strategy:
 * - Desktop: signInWithPopup (fast, no page reload, no navigation state loss)
 * - Mobile: signInWithRedirect (popups are often blocked on mobile browsers)
 * - Popup fallback: if popup is blocked or closed, silently fall back to redirect
 */
export async function signInWithGoogle(
 attribution?: AuthAttributionContext | null,
 /** Google could not sign in or refused to (not the candidate closing it): the caller may offer another way. */
 onError?: () => void,
): Promise<any | null> {
 try {
 // Saved before any await: the redirect branch leaves the page, and the
 // popup branch consumes it in saveUserProfileToFirestore on success.
 const surface = explicitAuthAttribution(attribution);
 if (surface) setAuthAttributionContext(surface);
 await ensureFirebaseAuth();
 const authInstance = getAuthInstance();
 if (!authInstance || !_authModule) {
  onError?.();
  return null;
 }

 cancelOneTap();

 const { Analytics } = await import('@/services/analytics');
 const googleProvider = new _authModule.GoogleAuthProvider();
 googleProvider.setCustomParameters({ prompt: 'select_account' });

 // Mobile: redirect is more reliable (popups often blocked by browser)
 const isMobile = signsInByRedirect();
 if (isMobile) {
 setAuthRedirectState('google');
 logAuthDebug('google:redirect:start', {
 isMobile,
 authDomain: authInstance?.app?.options?.authDomain || null,
 });
 Analytics.trackUIInteraction('auth', 'google', 'login', 'redirect-start');
 await _authModule.signInWithRedirect(authInstance, googleProvider);
 return null; // page navigates away; result handled by getRedirectResult in useAuth
 }

 // Desktop: popup (instant, no page reload)
 try {
 Analytics.trackUIInteraction('auth', 'google', 'login', 'popup-start');
 const result = await _authModule.signInWithPopup(authInstance, googleProvider);
 mirrorAuthSessionMarker(result.user);
 Analytics.trackUIInteraction('auth', 'google', 'login', 'success');
 // Best-effort: save user profile to Firestore for personalization
 saveUserProfileToFirestore(result.user, 'google').catch(() => {});
 return result.user;
 } catch (popupError: any) {
 // User closed the popup intentionally — treat as cancellation, no error
 if (popupError?.code === 'auth/popup-closed-by-user') {
  clearAuthAttributionContext();
  return null;
 }

 // Popup blocked by browser or COOP prevented communication → redirect fallback
 if (
 popupError?.code === 'auth/popup-blocked' ||
 popupError?.code === 'auth/cancelled-popup-request' ||
 popupError?.message?.includes('Cross-Origin-Opener-Policy')
 ) {
 setAuthRedirectState('google');
 logAuthDebug('google:redirect:fallback', {
 code: popupError?.code || null,
 message: popupError?.message || null,
 });
 Analytics.trackUIInteraction('auth', 'google', 'login', 'redirect-fallback');
 await _authModule.signInWithRedirect(authInstance, googleProvider);
 return null;
 }

 throw popupError;
 }
 } catch (error: any) {
 if (error?.code !== 'auth/popup-closed-by-user') {
 onError?.();
 console.warn('Google sign-in error:', error);
 logAuthDebug('google:error', {
 code: error?.code || null,
 message: error?.message || null,
 });
 reportCaughtError(error, 'auth.googleSignIn');
 const { Analytics } = await import('@/services/analytics');
 Analytics.trackUIInteraction('auth', 'google', 'login', 'error');
 }
 return null;
 }
}

export async function signOut(): Promise<void> {
 try {
 await ensureFirebaseAuth();
 const authInstance = getAuthInstance();
 if (!authInstance || !_authModule) return;
 await _authModule.signOut(authInstance);
 mirrorAuthSessionMarker(null);
 // What was being written in a form of this account must not wait for the next person on this browser.
 clearAllTextDrafts();
 const { Analytics } = await import('@/services/analytics');
 Analytics.trackUIInteraction('auth', 'general', 'logout', 'success');
 if (typeof window !== 'undefined') {
 // An explicit logout must opt out of GIS auto-select, otherwise One Tap can
 // immediately restore the same account and make the logout look broken.
  window.google?.accounts?.id?.disableAutoSelect?.();
 }
 } catch (error) {
 reportCaughtError(error, 'auth.signOut');
 }
}

export async function signInWithEmailPassword(email: string, password: string): Promise<any | null> {
 try {
 await ensureFirebaseAuth();
 const authInstance = getAuthInstance();
 if (!authInstance || !_authModule) return null;
 const result = await _authModule.signInWithEmailAndPassword(authInstance, email.trim(), password);
 mirrorAuthSessionMarker(result.user);
 saveUserProfileToFirestore(result.user, 'email').catch(() => {});
 const { Analytics } = await import('@/services/analytics');
 Analytics.trackUIInteraction('auth', 'email', 'login', 'success');
 return result.user;
 } catch (error: any) {
 console.warn('Email sign-in error:', error);
 reportCaughtError(error, 'auth.emailSignIn');
 const { Analytics } = await import('@/services/analytics');
 Analytics.trackUIInteraction('auth', 'email', 'login', 'error');
 return null;
 }
}

export async function isEmailLinkSignIn(url?: string): Promise<boolean> {
 try {
 if (typeof window === 'undefined') return false;
 const href = url || window.location.href;
 if (!href || typeof href !== 'string' || !href.includes('oobCode')) return false;
 await ensureFirebaseAuth();
 if (!_authModule || !_auth) return false;
 if (typeof _authModule.isSignInWithEmailLink !== 'function') return false;
 // Verify Auth is fully initialized — config.apiKey must be present,
 // otherwise Firebase internals throw TypeError on property access.
 if (!_auth.config?.apiKey) {
 logAuthDebug('isEmailLinkSignIn:config-not-ready', {
 hasConfig: Boolean(_auth.config),
 });
 return false;
 }
 return Boolean(_authModule.isSignInWithEmailLink(_auth, String(href)));
 } catch (error) {
 reportCaughtError(error, 'auth.isEmailLinkSignIn');
 return false;
 }
}

export async function signInWithNewsletterEmailLink(email: string, href?: string): Promise<any | null> {
 try {
 const link = href || (typeof window !== 'undefined' ? window.location.href : '');
 if (!link || typeof link !== 'string') return null;

 await ensureFirebaseAuth();
 const authInstance = getAuthInstance();
 if (!authInstance || !_authModule) return null;

 const normalizedEmail = String(email || '').trim().toLowerCase();
 if (!normalizedEmail || !normalizedEmail.includes('@')) return null;

 const currentUserEmail = getAuthEmail(authInstance.currentUser);
 if (currentUserEmail && currentUserEmail.toLowerCase() === normalizedEmail) {
  mirrorAuthSessionMarker(authInstance.currentUser);
  return authInstance.currentUser;
 }

 const result = await _authModule.signInWithEmailLink(authInstance, normalizedEmail, link);
 mirrorAuthSessionMarker(result?.user);
 // Landing from an emailed sign-in link: the surface is the link itself.
 if (result?.user) {
  saveUserProfileToFirestore(result.user, 'email', null, null, {
   consentSurface: 'auth_email_link',
  }).catch(() => {});
 }
 const { Analytics } = await import('@/services/analytics');
 Analytics.trackUIInteraction('auth', 'newsletter', 'login', 'email-link-success');
 return result?.user || null;
 } catch (error) {
 reportCaughtError(error, 'auth.newsletterEmailLinkSignIn');
 const { Analytics } = await import('@/services/analytics');
 Analytics.trackUIInteraction('auth', 'newsletter', 'login', 'email-link-error');
 return null;
 }
}

export async function signInWithCustomAuthToken(token: string): Promise<any | null> {
 try {
 // Not always the outcome of a tap or of a link that starts Auth (a checkout
 // return, the LinkedIn callback): start useAuth's listener now, or the
 // interface stays signed out until it starts by itself.
 eagerAuth();
 await ensureFirebaseAuth();
 const authInstance = getAuthInstance();
 if (!authInstance || !_authModule) return null;
 const result = await _authModule.signInWithCustomToken(authInstance, token);
 mirrorAuthSessionMarker(result?.user);
 // Reconciliation only. A custom token is minted from a link (newsletter
 // `ac` autologin, DOI confirmation, unsubscribe/resubscribe actions) or by
 // the LinkedIn callback, whose caller in App.tsx writes the attributed
 // sign-in itself. Following a link is not a registration act: a document
 // without a relationship must not gain one here — the banner asks instead.
 if (result?.user) {
  saveUserProfileToFirestore(result.user, authProviderFromUser(result.user), null, null, {
   trigger: 'custom_token',
  }).catch(() => {});
 }
 return result?.user || null;
 } catch (error) {
 reportCaughtError(error, 'auth.signInWithCustomToken');
 return null;
 }
}


// ─── Facebook Sign-In ────────────────────────────────────────

/**
 * Handle account-exists-with-different-credential error.
 * When a user signs in with Facebook but the email is already linked to Google,
 * Firebase throws this error. We link the new credential to the existing account.
 */
async function handleAccountLinking(error: any): Promise<any | null> {
 try {
 const email = error?.customData?.email;
 if (!email || !_authModule) return null;

 const authInstance = getAuthInstance();
 if (!authInstance) return null;

 // Get the pending Facebook credential from the error
 const pendingCredential = _authModule.OAuthProvider.credentialFromError(error);
 if (!pendingCredential) return null;

 // Find which sign-in methods exist for this email
 const methods = await _authModule.fetchSignInMethodsForEmail(authInstance, email);
 
 if (methods.includes('google.com')) {
 // User must sign in with Google first, then we link the Facebook credential
 const googleProvider = new _authModule.GoogleAuthProvider();
 googleProvider.setCustomParameters({ login_hint: email });
 
 const result = await _authModule.signInWithPopup(authInstance, googleProvider);
 // Link Facebook credential to the Google account
 await _authModule.linkWithCredential(result.user, pendingCredential);
 
 const { Analytics } = await import('@/services/analytics');
 Analytics.trackUIInteraction('auth', 'facebook', 'link_to_google', 'success');
 return result.user;
 }
 
 return null;
 } catch (linkError) {
 reportCaughtError(linkError, 'auth.accountLinking');
 return null;
 }
}

const FACEBOOK_APP_ID = '891036063797338';

// ─── Facebook Data Helpers ───────────────────────────────────

/**
 * Extract Facebook OAuth access token from sign-in result.
 * Tries the official SDK method first, then falls back to the undocumented
 * _tokenResponse.oauthAccessToken which works on subsequent logins too
 * (credentialFromResult returns null after the first login).
 */
function getFacebookAccessToken(result: any): string | null {
 try {
 const credential = _authModule?.FacebookAuthProvider?.credentialFromResult?.(result);
 if (credential?.accessToken) return credential.accessToken;
 } catch (e) {
 console.warn('[Auth] credentialFromResult failed:', e);
 reportCaughtError(e, 'auth.credentialFromResult');
 }
 // Fallback: _tokenResponse is undocumented but widely used and reliable
 if (result?._tokenResponse?.oauthAccessToken) {
 return result._tokenResponse.oauthAccessToken;
 }
 return null;
}

const FB_DATA_CACHE_KEY = 'frontaliere_fb_auth_cache';

/**
 * Detect placeholder Facebook photo URLs that show a silhouette.
 * Firebase stores graph.facebook.com/{id}/picture which requires an access token
 * to return the real photo — without it, you get the default silhouette.
 * CDN URLs (platform-lookaside.fbsbx.com, scontent.xx.fbcdn.net, etc.) are real.
 */
function isPlaceholderPhotoURL(url: string | null | undefined): boolean {
 if (!url) return true;
 // graph.facebook.com/{id}/picture URLs are broken without access token
 return /graph\.facebook\.com\/\d+\/picture/i.test(url);
}

/**
 * Cache Facebook auth data (email, photo, displayName) in localStorage
 * so subsequent logins (where Graph API token may be unavailable) still show them.
 */
function cacheFacebookAuthData(uid: string, data: { email?: string; photoURL?: string; displayName?: string }): void {
 try {
 const payload = { uid, ts: Date.now(), ...data };
 localStorage.setItem(FB_DATA_CACHE_KEY, JSON.stringify(payload));
 } catch { /* localStorage unavailable */ }
}

/**
 * Read cached Facebook auth data for a given uid.
 * Returns null if cache is missing, expired (>30 days), or for a different user.
 */
function getCachedFacebookAuthData(uid: string): { email?: string; photoURL?: string; displayName?: string } | null {
 try {
 const raw = localStorage.getItem(FB_DATA_CACHE_KEY);
 if (!raw) return null;
 const data = JSON.parse(raw);
 if (data.uid !== uid) return null;
 if (Date.now() - (data.ts || 0) > 30 * 24 * 60 * 60 * 1000) return null;
 return { email: data.email, photoURL: data.photoURL, displayName: data.displayName };
 } catch { return null; }
}

/**
 * Extract best available email from a Firebase user, checking providerData too.
 * Facebook sign-in may not populate user.email, but providerData often has it.
 */
export function getAuthEmail(user: any): string | null {
 if (user?.email) return user.email;
 if (user?.providerData?.length) {
 for (const p of user.providerData) {
 if (p.email) return p.email;
 }
 }
 return null;
}

/**
 * Calculate age bracket from Facebook birthday string (MM/DD/YYYY).
 * Returns our profile age bracket string, or '' if parsing fails.
 */
function calculateAgeBracketFromBirthday(birthday: string | undefined): string {
 if (!birthday) return '';
 const parts = birthday.split('/');
 if (parts.length !== 3) return '';
 const [mm, dd, yyyy] = parts.map(Number);
 if (!yyyy || !mm || !dd) return '';
 const today = new Date();
 let age = today.getFullYear() - yyyy;
 const monthDiff = today.getMonth() + 1 - mm;
 if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < dd)) age--;
 if (age < 18) return '18-25';
 if (age <= 25) return '18-25';
 if (age <= 35) return '26-35';
 if (age <= 45) return '36-45';
 if (age <= 55) return '46-55';
 if (age <= 65) return '56-65';
 return '65+';
}

const FB_PROFILE_PREFILL_KEY = 'frontaliere_fb_profile_data';

/**
 * Prefill user profile from Facebook Graph API data.
 * Saves age bracket (from birthday) to localStorage so UserProfile can merge it.
 * Only sets fields that the user hasn't already filled in.
 */
function prefillProfileFromFacebook(fbData: any): void {
 try {
 if (!fbData) return;

 const fbProfile: Record<string, string> = {};

 // Map birthday → age bracket
 if (fbData.birthday) {
 const bracket = calculateAgeBracketFromBirthday(fbData.birthday);
 if (bracket) fbProfile.age = bracket;
 }

 if (Object.keys(fbProfile).length === 0) return;

 // Save FB profile data separately — UserProfile component will merge on mount
 localStorage.setItem(FB_PROFILE_PREFILL_KEY, JSON.stringify(fbProfile));
 } catch (e) {
 console.warn('[Auth] prefillProfileFromFacebook failed:', e);
 reportCaughtError(e, 'auth.prefillProfileFromFacebook');
 }
}

/** 
 * Read and consume Facebook profile prefill data.
 * Called by UserProfile component on mount to merge FB data into profile.
 * Returns null if no data available. Clears the data after reading.
 */
export function consumeFacebookProfilePrefill(): { age?: string } | null {
 try {
 const raw = localStorage.getItem(FB_PROFILE_PREFILL_KEY);
 if (!raw) return null;
 localStorage.removeItem(FB_PROFILE_PREFILL_KEY);
 return JSON.parse(raw);
 } catch {
 return null;
 }
}

/**
 * Patch all Facebook user data in one pass — email, displayName, photoURL.
 * Tries multiple sources with fallbacks, caches successful results in localStorage,
 * and falls back to cached data when Facebook Graph API token is unavailable
 * (common on subsequent logins where credentialFromResult returns null).
 */
async function patchFacebookData(result: any): Promise<void> {
 try {
 if (!result?.user || !_authModule) return;

 const user = result.user;
 const needsEmail = !user.email;
 const needsDisplayName = !user.displayName;
 // Treat graph.facebook.com placeholder URLs as "needs photo" — they show silhouette
 const needsPhoto = !user.photoURL || isPlaceholderPhotoURL(user.photoURL);

 if (!needsEmail && !needsDisplayName && !needsPhoto) return;

 let fbEmail: string | undefined;
 let fbDisplayName: string | undefined;
 let fbPhotoURL: string | undefined;

 // Source 1: providerData (Facebook provider entry)
 if (user.providerData?.length) {
 const fbProvider = user.providerData.find(
 (p: any) => p.providerId === 'facebook.com'
 );
 if (fbProvider) {
 if (needsEmail && fbProvider.email) fbEmail = fbProvider.email;
 if (needsDisplayName && fbProvider.displayName) fbDisplayName = fbProvider.displayName;
 // Only use providerData photo if it's a real CDN URL, not a placeholder
 if (needsPhoto && fbProvider.photoURL && !isPlaceholderPhotoURL(fbProvider.photoURL)) {
 fbPhotoURL = fbProvider.photoURL;
 }
 }
 }

 // Source 2: additionalUserInfo (available on first login, null on subsequent)
 if (!fbEmail || !fbDisplayName || !fbPhotoURL) {
 try {
 const info = _authModule.getAdditionalUserInfo(result);
 if (info?.profile) {
 if (!fbEmail && needsEmail && info.profile.email) fbEmail = info.profile.email;
 if (!fbDisplayName && needsDisplayName && info.profile.name) fbDisplayName = info.profile.name;
 if (!fbPhotoURL && needsPhoto && info.profile.picture?.data?.url) {
 fbPhotoURL = info.profile.picture.data.url;
 }
 }
 } catch (e) {
 console.warn('[Auth] getAdditionalUserInfo failed:', e);
 reportCaughtError(e, 'auth.getAdditionalUserInfo');
 }
 }

 // Source 3: Facebook Graph API (single merged request for all data)
 if (!fbEmail || !fbDisplayName || !fbPhotoURL) {
 const accessToken = getFacebookAccessToken(result);
 if (accessToken) {
 try {
 const resp = await fetch(
 `https://graph.facebook.com/me?fields=email,name,picture.width(200).height(200),birthday&access_token=${encodeURIComponent(accessToken)}`
 );
 if (resp.ok) {
 const data = await resp.json();
 console.log('[Auth] Graph API response fields:', {
 hasEmail: !!data.email,
 hasName: !!data.name,
 hasPicture: !!data.picture?.data?.url,
 isSilhouette: data.picture?.data?.is_silhouette,
 });
 if (!fbEmail && needsEmail && data.email) fbEmail = data.email;
 if (!fbDisplayName && needsDisplayName && data.name) fbDisplayName = data.name;
 // Always prefer Graph API CDN photo over placeholder
 if (needsPhoto && data.picture?.data?.url && !data.picture.data.is_silhouette) {
 fbPhotoURL = data.picture.data.url;
 }
 // Extended profile prefill (age, gender, hometown → UserProfile)
 prefillProfileFromFacebook(data);
 } else {
 console.warn('[Auth] Graph API returned status', resp.status);
 }
 } catch (e) {
 reportCaughtError(e, 'auth.graphApiFetch', { apiEndpoint: 'graph.facebook.com' });
 }
 } else {
 console.warn('[Auth] No Facebook access token available (subsequent login?)');
 }
 }

 // Source 4: localStorage cache (fallback for subsequent logins without token)
 if ((!fbEmail && needsEmail) || (!fbPhotoURL && needsPhoto) || (!fbDisplayName && needsDisplayName)) {
 const cached = getCachedFacebookAuthData(user.uid);
 if (cached) {
 if (!fbEmail && needsEmail && cached.email) fbEmail = cached.email;
 // Only use cached photo if it's a real CDN URL
 if (!fbPhotoURL && needsPhoto && cached.photoURL && !isPlaceholderPhotoURL(cached.photoURL)) {
 fbPhotoURL = cached.photoURL;
 }
 if (!fbDisplayName && needsDisplayName && cached.displayName) fbDisplayName = cached.displayName;
 console.log('[Auth] Using cached Facebook data for uid', user.uid);
 }
 }

 // Cache whatever we found for future logins — prefer CDN URLs over placeholders
 const dataToCache: { email?: string; photoURL?: string; displayName?: string } = {};
 if (fbEmail || user.email) dataToCache.email = fbEmail || user.email;
 // Prefer the fetched CDN URL over the broken graph.facebook.com placeholder
 if (fbPhotoURL) {
 dataToCache.photoURL = fbPhotoURL;
 } else if (user.photoURL && !isPlaceholderPhotoURL(user.photoURL)) {
 dataToCache.photoURL = user.photoURL;
 }
 if (fbDisplayName || user.displayName) dataToCache.displayName = fbDisplayName || user.displayName;
 if (Object.keys(dataToCache).length > 0) {
 cacheFacebookAuthData(user.uid, dataToCache);
 }

 let updated = false;

 // Update email on Firebase user
 if (fbEmail && needsEmail) {
 try {
 await _authModule.updateEmail(user, fbEmail);
 updated = true;
 } catch (updateErr: any) {
 console.warn('[Auth] updateEmail failed:', updateErr?.code || updateErr);
 reportCaughtError(updateErr, 'auth.updateEmail');
 try {
 if (typeof _authModule.verifyBeforeUpdateEmail === 'function') {
 await _authModule.verifyBeforeUpdateEmail(user, fbEmail);
 }
 } catch (e) {
 reportCaughtError(e, 'auth.verifyBeforeUpdateEmail');
 }
 }
 }

 // Update profile (displayName + photoURL)
 const profileUpdate: { displayName?: string; photoURL?: string } = {};
 if (fbDisplayName && needsDisplayName) profileUpdate.displayName = fbDisplayName;
 if (fbPhotoURL && needsPhoto) profileUpdate.photoURL = fbPhotoURL;
 if (Object.keys(profileUpdate).length > 0) {
 await _authModule.updateProfile(user, profileUpdate);
 updated = true;
 }

 // Reload user once to persist all changes
 if (updated) {
 await user.reload();
 }
 } catch (e) {
 reportCaughtError(e, 'auth.patchFacebookData');
 }
}

export async function signInWithFacebook(attribution?: AuthAttributionContext | null): Promise<any | null> {
 try {
 const surface = explicitAuthAttribution(attribution);
 if (surface) setAuthAttributionContext(surface);
 await ensureFirebaseAuth();
 const authInstance = getAuthInstance();
 if (!authInstance || !_authModule) return null;

 const { Analytics } = await import('@/services/analytics');
 const facebookProvider = new _authModule.FacebookAuthProvider();
 facebookProvider.addScope('email');
 facebookProvider.addScope('public_profile');
 facebookProvider.addScope('user_birthday');
 facebookProvider.setCustomParameters({ display: 'popup' });

 // Mobile browsers: use redirect
 const isMobile = signsInByRedirect();
 
 if (isMobile) {
 sessionStorage.setItem('auth_redirect_path', window.location.pathname + window.location.search);
 sessionStorage.setItem('auth_redirect_provider', 'facebook');
 await _authModule.signInWithRedirect(authInstance, facebookProvider);
 return null;
 }

 // Desktop: try popup
 try {
 const result = await _authModule.signInWithPopup(authInstance, facebookProvider);
  mirrorAuthSessionMarker(result.user);
 await patchFacebookData(result);
 Analytics.trackUIInteraction('auth', 'facebook', 'login', 'success');
 // Best-effort: save user profile to Firestore for personalization
 saveUserProfileToFirestore(result.user, 'facebook').catch(() => {});
 return result.user;
 } catch (popupError: any) {
 // Account exists with different credential — link accounts
 if (popupError?.code === 'auth/account-exists-with-different-credential') {
 const user = await handleAccountLinking(popupError);
 if (user) {
  mirrorAuthSessionMarker(user);
  saveUserProfileToFirestore(user, 'facebook').catch(() => {});
  return user;
 }
 // If linking failed, inform the user
 console.warn('[Auth] Please sign in with Google instead (same email).');
 return null;
 }
 if (
 popupError?.code === 'auth/popup-blocked' ||
 popupError?.code === 'auth/popup-closed-by-user' ||
 popupError?.message?.includes('Cross-Origin-Opener-Policy')
 ) {
 sessionStorage.setItem('auth_redirect_path', window.location.pathname + window.location.search);
 sessionStorage.setItem('auth_redirect_provider', 'facebook');
 await _authModule.signInWithRedirect(authInstance, facebookProvider);
 return null;
 }
 throw popupError;
 }
 } catch (error: any) {
 if (error?.code !== 'auth/popup-closed-by-user') {
 console.warn('Facebook sign-in error:', error);
 reportCaughtError(error, 'auth.facebookSignIn');
 const { Analytics } = await import('@/services/analytics');
 Analytics.trackUIInteraction('auth', 'facebook', 'login', 'error');
 }
 return null;
 }
}

/**
 * Re-authenticate with Facebook, requesting email permission again.
 * Uses `auth_type: 'rerequest'` to force Facebook to show the consent dialog,
 * even if the user previously declined the email scope.
 */
export async function reAuthFacebook(): Promise<any | null> {
 try {
 await ensureFirebaseAuth();
 const authInstance = getAuthInstance();
 if (!authInstance || !_authModule) return null;

 const facebookProvider = new _authModule.FacebookAuthProvider();
 facebookProvider.addScope('email');
 facebookProvider.addScope('public_profile');
 facebookProvider.addScope('user_birthday');
 facebookProvider.setCustomParameters({ display: 'popup', auth_type: 'rerequest' });

 const isMobile = signsInByRedirect();

 if (isMobile) {
 sessionStorage.setItem('auth_redirect_path', window.location.pathname + window.location.search);
 sessionStorage.setItem('auth_redirect_provider', 'facebook');
 await _authModule.signInWithRedirect(authInstance, facebookProvider);
 return null;
 }

 try {
 const result = await _authModule.signInWithPopup(authInstance, facebookProvider);
  mirrorAuthSessionMarker(result.user);
 await patchFacebookData(result);
 const { Analytics } = await import('@/services/analytics');
 Analytics.trackUIInteraction('auth', 'facebook', 'reauth', 'success');
 return result.user;
 } catch (popupError: any) {
 if (
 popupError?.code === 'auth/popup-blocked' ||
 popupError?.code === 'auth/popup-closed-by-user' ||
 popupError?.message?.includes('Cross-Origin-Opener-Policy')
 ) {
 sessionStorage.setItem('auth_redirect_path', window.location.pathname + window.location.search);
 sessionStorage.setItem('auth_redirect_provider', 'facebook');
 await _authModule.signInWithRedirect(authInstance, facebookProvider);
 return null;
 }
 throw popupError;
 }
 } catch (error: any) {
 if (error?.code !== 'auth/popup-closed-by-user') {
 console.warn('Facebook re-auth error:', error);
 reportCaughtError(error, 'auth.facebookReAuth');
 }
 return null;
 }
}

/**
 * Get the provider IDs linked to the current user's account
 */
export function getLinkedProviders(user: any): string[] {
 if (!user?.providerData) return [];
 return user.providerData.map((p: any) => p.providerId);
}

// ─── LinkedIn Sign-In ─────────────────────────────────────────────────────

const LINKEDIN_CF_BASE = 'https://europe-west6-frontaliere-ticino.cloudfunctions.net';

/**
 * Returns true when LINKEDIN_SIGNIN_CLIENT_ID is configured in Remote Config.
 * Use to conditionally render the LinkedIn Sign-In button — no button if empty.
 */
export async function isLinkedInSignInAvailable(): Promise<boolean> {
 try {
 const { getConfigValue } = await resilientImport(() => import('@/services/firebase'), (m) => typeof m.getConfigValue === 'function');
 const clientId = await getConfigValue('LINKEDIN_SIGNIN_CLIENT_ID');
 return Boolean(clientId && clientId.trim().length > 0);
 } catch {
 return false;
 }
}

// ─── Auth Job Context (persists job metadata across OAuth redirects) ──────

const AUTH_JOB_CONTEXT_KEY = 'auth_job_context';

export interface AuthJobContext {
 slug?: string | null;
 company?: string | null;
 title?: string | null;
 location?: string | null;
 category?: string | null;
 searchQuery?: string | null;
 surface?: 'inline' | 'modal' | 'expired' | 'orphan' | 'bridge' | 'unknown';
 variant?: string;
 experimentId?: string;
 /** The visitor closed the gate that saved this: a later sign-in is not its own. */
 gateDismissed?: boolean;
}

/** Save job context before an OAuth redirect so the callback can enrich the newsletter subscription. */
export function saveAuthJobContext(ctx: AuthJobContext): void {
 try {
 sessionStorage.setItem(AUTH_JOB_CONTEXT_KEY, JSON.stringify(ctx));
 } catch { /* quota or private browsing */ }
}

/**
 * The saved job context, left in place: read it before
 * saveUserProfileToFirestore, which consumes it.
 */
function peekAuthJobContext(): AuthJobContext | null {
 try {
 const raw = sessionStorage.getItem(AUTH_JOB_CONTEXT_KEY);
 return raw ? (JSON.parse(raw) as AuthJobContext) : null;
 } catch {
 return null;
 }
}

/**
 * The visitor closed the gate. The context stays, for the profile of a later
 * sign-in, but no longer counts that sign-in as the gate's.
 */
export function markAuthJobGateDismissed(): void {
 const context = peekAuthJobContext();
 if (context) saveAuthJobContext({ ...context, gateDismissed: true });
}

/**
 * Count a Google sign-in started from a job gate in the job_auth funnel, like
 * the LinkedIn callback in App.tsx. Only the two ways in that nothing awaits
 * come here: the GIS credential (rendered button, One Tap) and the redirect
 * return; the popup is counted by the surface that awaits it. JobBoard cannot
 * count these: App remounts it on the new uid, so it never sees the change.
 * Once per sign-in: the context is consumed with it, and a restored session
 * never reaches this.
 */
function trackGoogleJobGateSignIn(
 Analytics: typeof import('@/services/analytics').Analytics,
 context: AuthJobContext | null,
 user: any,
 pathname: string,
): void {
 // A context left in the tab by a gate does not make a sign-in elsewhere its own.
 if (!context || context.gateDismissed || !isJobBoardSectionPathname(pathname)) return;
 const email = getAuthEmail(user);
 const surface: NonNullable<AuthJobContext['surface']> = context.surface || 'unknown';
 const funnel = {
  surface,
  authState: 'registered' as const,
  variant: context.variant,
  experimentId: context.experimentId,
  jobSlug: context.slug,
 };
 Analytics.trackJobAuthGate('success', { ...funnel, method: 'google' });
 Analytics.trackJobAuthFunnel('auth_success', {
  ...funnel,
  method: 'google',
  emailDomain: email && email.includes('@') ? email.split('@')[1] : undefined,
  company: context.company || undefined,
  location: context.location || undefined,
  category: context.category || undefined,
 });
}

/** The candidate closed or dropped Google's window: a choice, not a failed sign-in. */
const VOLUNTARY_GOOGLE_AUTH_CODES = new Set([
 'auth/popup-closed-by-user',
 'auth/cancelled-popup-request',
 'auth/redirect-cancelled-by-user',
 'auth/user-cancelled',
]);

/**
 * The failures of the same two ways in that nothing awaits (see
 * trackGoogleJobGateSignIn), counted as the board counts its own `auth_fail`.
 * Only the provider's code leaves, never a message or an address.
 */
function trackGoogleJobGateFailure(
 Analytics: typeof import('@/services/analytics').Analytics,
 context: AuthJobContext | null,
 error: unknown,
 pathname: string,
): void {
 if (!context || context.gateDismissed || !isJobBoardSectionPathname(pathname)) return;
 const code = String((error as { code?: unknown } | null)?.code ?? '');
 if (VOLUNTARY_GOOGLE_AUTH_CODES.has(code)) return;
 const funnel = {
  surface: context.surface || ('unknown' as const),
  authState: 'anonymous' as const,
  variant: context.variant,
  experimentId: context.experimentId,
  jobSlug: context.slug,
 };
 Analytics.trackJobAuthGate('fail', { ...funnel, method: 'google' });
 Analytics.trackJobAuthFunnel('auth_fail', {
  ...funnel,
  method: 'google',
  errorCode: /^auth\/[a-z0-9-]+$/.test(code) ? code : 'unknown',
 });
}

/** Read and clear the saved job context (one-shot). Returns null if none was saved. */
export function consumeAuthJobContext(): AuthJobContext | null {
 try {
 const raw = sessionStorage.getItem(AUTH_JOB_CONTEXT_KEY);
 sessionStorage.removeItem(AUTH_JOB_CONTEXT_KEY);
 if (!raw) return null;
 return JSON.parse(raw) as AuthJobContext;
 } catch {
 return null;
 }
}

// ─── Auth Attribution Context (which surface started the login) ──────────

const AUTH_ATTRIBUTION_CONTEXT_KEY = 'auth_attribution_context';
const AUTH_ATTRIBUTION_TTL_MS = 30 * 60 * 1000;
const ATTRIBUTION_TOKEN_RE = /^[A-Za-z0-9_.:-]{1,80}$/;

/**
 * The surface that started a login: the box's CTA id, its component name and
 * the page it was on. Written as the last-touch `source_cta` /
 * `source_component` / `source_page` of the subscriber row.
 */
export interface AuthAttributionContext {
 cta?: string | null;
 component?: string | null;
 page?: string | null;
 routeFamily?: string | null;
}

interface StoredAuthAttributionContext extends AuthAttributionContext {
 savedAt: number;
 linkedinState?: string;
}

/**
 * A same-origin path, or null. Rejects protocol-relative (`//host`),
 * backslash tricks (`/\host`), control characters and absolute URLs, so the
 * value is safe both as a redirect target and as a stored `source_page`.
 */
export function sanitizeAuthReturnPath(raw: unknown): string | null {
 if (typeof raw !== 'string') return null;
 const value = raw.trim();
 if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return null;
 if (value.length > 512 || /[\u0000-\u001f\u007f\\]/.test(value)) return null;
 return value;
}

function sanitizeAttributionToken(raw: unknown): string | null {
 if (typeof raw !== 'string') return null;
 const value = raw.trim();
 return ATTRIBUTION_TOKEN_RE.test(value) ? value : null;
}

/** Normalize an attribution context: pathname-only page, strict id charset. */
export function normalizeAuthAttribution(ctx: AuthAttributionContext | null | undefined): AuthAttributionContext | null {
 if (!ctx || typeof ctx !== 'object') return null;
 const path = sanitizeAuthReturnPath(ctx.page);
 // Pathname only: query strings can carry personal data (email, tokens).
 const page = path ? path.split(/[?#]/)[0] || null : null;
 const cta = sanitizeAttributionToken(ctx.cta);
 const component = sanitizeAttributionToken(ctx.component);
 const routeFamily = sanitizeAttributionToken(ctx.routeFamily);
 if (!cta && !component && !page) return null;
 return { cta, component, page, routeFamily };
}

/**
 * A context that names a surface (cta or component), or null. Guards the
 * sign-in entry points against callers that pass a click event as argument.
 */
export function explicitAuthAttribution(ctx: unknown): AuthAttributionContext | null {
 const normalized = normalizeAuthAttribution(ctx as AuthAttributionContext);
 return normalized && (normalized.cta || normalized.component) ? normalized : null;
}

/**
 * Remember which surface is starting a login, for flows that leave the page
 * (OAuth redirect, LinkedIn) or complete in a callback (Google rendered
 * button). The next foreground profile write consumes it once.
 */
export function setAuthAttributionContext(
 ctx: AuthAttributionContext | null | undefined,
 options: { linkedinState?: string } = {},
): void {
 if (typeof window === 'undefined') return;
 const normalized = normalizeAuthAttribution({
  ...ctx,
  page: ctx?.page || window.location.pathname,
 });
 try {
  if (!normalized) {
   window.sessionStorage.removeItem(AUTH_ATTRIBUTION_CONTEXT_KEY);
   return;
  }
  const stored: StoredAuthAttributionContext = {
   ...normalized,
   savedAt: Date.now(),
   ...(options.linkedinState ? { linkedinState: options.linkedinState } : {}),
  };
  window.sessionStorage.setItem(AUTH_ATTRIBUTION_CONTEXT_KEY, JSON.stringify(stored));
 } catch { /* quota or private browsing */ }
}

/** Drop a pending context (e.g. the user closed the provider popup). */
export function clearAuthAttributionContext(): void {
 try {
  if (typeof window !== 'undefined') window.sessionStorage.removeItem(AUTH_ATTRIBUTION_CONTEXT_KEY);
 } catch { /* ignore */ }
}

/**
 * Read and clear the pending context (one-shot). Expired contexts are
 * dropped. A context saved for a LinkedIn redirect is returned only to the
 * callback that presents the same OAuth `state` it was saved with.
 */
export function consumeAuthAttributionContext(
 options: { linkedinState?: string; now?: number } = {},
): AuthAttributionContext | null {
 if (typeof window === 'undefined') return null;
 try {
  const raw = window.sessionStorage.getItem(AUTH_ATTRIBUTION_CONTEXT_KEY);
  window.sessionStorage.removeItem(AUTH_ATTRIBUTION_CONTEXT_KEY);
  if (!raw) return null;
  const stored = JSON.parse(raw) as StoredAuthAttributionContext;
  const now = options.now ?? Date.now();
  if (!stored || typeof stored.savedAt !== 'number' || now - stored.savedAt > AUTH_ATTRIBUTION_TTL_MS) return null;
  if ((stored.linkedinState || options.linkedinState) && stored.linkedinState !== options.linkedinState) return null;
  return normalizeAuthAttribution(stored);
 } catch {
  return null;
 }
}

/** Attribution recorded for a Google One Tap prompt (not a rendered button). */
export const ONE_TAP_ATTRIBUTION: Readonly<AuthAttributionContext> = Object.freeze({
 cta: 'one_tap',
 component: 'auth_one_tap',
});

/**
 * `newsletter_subscribers.variant` for a login that started from the JobBoard
 * gate. Current v7 clients use the same `jobgate-v7:<arm>` tag the gate's
 * email unlock writes; cached v4 clients keep their `jobgate-v4:<arm>` tag so
 * their consent/OAuth round trip remains attributable after the rollout.
 * This is the readout's join key. The arm travels in the job context JobBoard
 * parks at the gate (`variant` + `experimentId`, re-parked when the
 * assignment resolves)
 * and, for LinkedIn, through the OAuth round trip. Null for any other login:
 * not enrolled (kill switch, Remote Config timeout, bot bypass — the context
 * then carries the headline experiment's id), a job view outside the
 * experiment (no experiment id), or a One Tap prompt of another page that
 * merely found a stale context.
 */
export function jobGateSubscriberVariantFor(
 context: AuthJobContext | null | undefined,
 consentSurface: string,
): string | null {
 if (consentSurface !== 'job_gate' || !context) return null;
 const arm = String(context.variant ?? '').trim().toLowerCase();
 if (context.experimentId === JOBGATE_EXPERIMENT_ID) {
  const normalizedArm = normalizeJobGateArm(arm);
  return normalizedArm ? jobGateSubscriberVariant(normalizedArm) : null;
 }
 if (
  context.experimentId === LEGACY_JOBGATE_V4_EXPERIMENT_ID
  && LEGACY_JOBGATE_V4_ARMS.has(arm)
 ) {
  return `${LEGACY_JOBGATE_V4_EXPERIMENT_ID}:${arm}`;
 }
 return null;
}

/** The surface a One Tap prompt was last shown for (`promptOneTap({ surface })`). */
let lastOneTapPromptSurface: string | null = null;

/**
 * The consent surface (`consentOrigin`) of a sign-in: the box that started
 * it, the job gate whose context was parked, the job gate that prompted One
 * Tap, or — when nothing named a surface — the provider itself.
 */
export function resolveAuthConsentSurface(opts: {
 provider: 'google' | 'facebook' | 'linkedin' | 'email';
 attribution?: AuthAttributionContext | null;
 jobContext?: AuthJobContext | null;
 oneTapPromptSurface?: string | null;
 explicitSurface?: string | null;
}): string {
 if (opts.explicitSurface) return opts.explicitSurface;
 const component = normalizeAuthAttribution(opts.attribution ?? null)?.component || null;
 if (component === ONE_TAP_ATTRIBUTION.component) {
  return String(opts.oneTapPromptSurface || '').startsWith('job_gate') ? 'job_gate' : 'auth_one_tap';
 }
 if (component && CONSENT_SURFACE_BY_COMPONENT[component]) return CONSENT_SURFACE_BY_COMPONENT[component];
 if (opts.jobContext) return 'job_gate';
 return AUTH_PROVIDER_SURFACES[opts.provider] || 'auth_google_button';
}

/**
 * GIS calls the same credential callback for the One Tap prompt and for the
 * rendered "Sign in with Google" button; `select_by` tells them apart
 * (`btn*` = button, everything else = the prompt / auto sign-in).
 */
export function isGoogleButtonSelection(selectBy: unknown): boolean {
 return typeof selectBy === 'string' && selectBy.startsWith('btn');
}

/**
 * Redirect the user to LinkedIn's OAuth2 authorization endpoint.
 * After authorization LinkedIn redirects to /auth/linkedin/callback.
 * The original path is preserved via the `state` query parameter (a
 * same-origin path only). The surface attribution is parked in
 * sessionStorage bound to that exact `state`; the callback forwards it to the
 * Cloud Function, which writes it on the subscriber row.
 */
export async function signInWithLinkedIn(
 redirectPath?: string,
 attribution?: AuthAttributionContext | null,
): Promise<void> {
 try {
 const { getConfigValue } = await resilientImport(() => import('@/services/firebase'), (m) => typeof m.getConfigValue === 'function');
 const { Analytics } = await resilientImport(() => import('@/services/analytics'));

 const clientId = await getConfigValue('LINKEDIN_SIGNIN_CLIENT_ID');
 if (!clientId) {
 console.warn('[Auth] LinkedIn Sign-In not configured — client ID empty');
 return;
 }

 const origin = typeof window !== 'undefined' ? window.location.origin : 'https://frontaliereticino.ch';
 const callbackUri = `${origin}/auth/linkedin/callback`;
 const currentPath = typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/';
 const returnPath = sanitizeAuthReturnPath(redirectPath) || sanitizeAuthReturnPath(currentPath) || '/';
 const state = encodeURIComponent(returnPath);
 // Always parked (page-only for a generic button): the callback runs on
 // /auth/linkedin/callback or `/`, so the origin page exists only here.
 setAuthAttributionContext(explicitAuthAttribution(attribution) || {}, { linkedinState: state });

 Analytics.trackUIInteraction('auth', 'linkedin', 'login', 'button');

 const params = new URLSearchParams({
 response_type: 'code',
 client_id: clientId,
 redirect_uri: callbackUri,
 scope: 'openid profile email r_basicprofile',
 state,
 });

 Analytics.trackUIInteraction('auth', 'linkedin', 'login', 'redirect-start', 'source=job_auth_or_cta', 'auth.linkedin.redirect_start');
 window.location.href = `https://www.linkedin.com/oauth/v2/authorization?${params.toString()}`;
 } catch (error) {
 reportCaughtError(error, 'auth.signInWithLinkedIn');
 }
}

/**
 * Exchange a LinkedIn authorization code for a Firebase custom token.
 * Called by the /auth/linkedin/callback SPA page.
 */
export async function exchangeLinkedInCode(
 code: string,
 attribution?: AuthAttributionContext | null,
 consent?: { surface: string; variant?: string | null } | null,
): Promise<string | null> {
 try {
 const origin = typeof window !== 'undefined' ? window.location.origin : 'https://frontaliereticino.ch';
 const redirectUri = `${origin}/auth/linkedin/callback`;
 const normalizedAttribution = normalizeAuthAttribution(attribution);
 // The Cloud Function writes the LinkedIn registration with the Admin SDK,
 // so it needs the consent record: the surface the login came from and the
 // current registration sentence/version in the visitor's locale.
 const consentRecord = consent ? await buildLinkedInConsentRecord(consent) : null;
 const attributionPayload = normalizedAttribution || consentRecord
  ? { ...(normalizedAttribution || {}), ...(consentRecord ? { consent: consentRecord } : {}) }
  : null;

 const res = await fetch(`${LINKEDIN_CF_BASE}/linkedinAuthCallback`, {
 method: 'POST',
 headers: { 'Content-Type': 'application/json' },
 body: JSON.stringify({ code, redirectUri, ...(attributionPayload ? { attribution: attributionPayload } : {}) }),
 });

 if (!res.ok) {
 const body = await res.json().catch(() => ({}));
 console.warn('[Auth] LinkedIn CF error:', res.status, body?.error);
 return null;
 }

 const data = await res.json();
 return data?.customToken || null;
 } catch (error) {
 reportCaughtError(error, 'auth.exchangeLinkedInCode');
 return null;
 }
}

/**
 * The consent block the LinkedIn Cloud Function stores: the current
 * registration sentence in the site locale, its version, the surface, and —
 * by the owner decision of 2026-09-25, as for every sign-in — displayed.
 */
async function buildLinkedInConsentRecord(consent: {
 surface: string;
 variant?: string | null;
}): Promise<{
 surface: string;
 displayed: boolean;
 key: string;
 locale: string;
 text: string;
 version: string;
 variant?: string;
}> {
 let siteLocale: string | null = null;
 try {
  siteLocale = (await import('@/services/i18n')).getLocale();
 } catch { /* the register falls back to Italian */ }
 const locale = consentLocale(siteLocale);
 return {
  surface: consent.surface,
  displayed: true,
  key: 'communicationsOptIn',
  locale,
  text: consentDisplayText('communicationsOptIn', locale),
  version: CONSENT_TEXTS.communicationsOptIn.version,
  ...(consent.variant ? { variant: consent.variant } : {}),
 };
}

// ─── Auth Hook ───────────────────────────────────────────────

export interface AuthState {
 user: any | null;
 loading: boolean;
}

// Firebase Auth and redirect consumption belong to the document, even when
// individual auth surfaces mount and unmount during SPA navigation.
let authObserverScheduled = false;
let authState: AuthState = { user: null, loading: true };
const authSubscribers = new Set<(state: AuthState) => void>();

function publishAuthState(user: AuthState['user'], loading: boolean) {
 authState = { user, loading };
 for (const subscriber of authSubscribers) subscriber(authState);
}

function scheduleAuthObserver() {
 if (authObserverScheduled) return;
 authObserverScheduled = true;
 const events = ['pointerdown', 'keydown', 'scroll', 'touchstart'] as const;
 let timer: ReturnType<typeof setTimeout> | undefined;
 let started = false;
 const stopWaiting = () => {
  clearTimeout(timer);
  window.removeEventListener('auth:eager', startAuth);
  for (const event of events) window.removeEventListener(event, onInteraction, true);
 };
 const onInteraction = () => {
  clearTimeout(timer);
  for (const event of events) window.removeEventListener(event, onInteraction, true);
  // With a popup Auth has to be ready by the click, or the browser blocks the
  // window; a stored session is restored as soon as before. Otherwise Auth
  // lets the interaction be served first.
  // Storage that cannot be read may hold a session: Auth is not put off.
  let canWait = false;
  try {
   canWait = signsInByRedirect() && !hasStoredFirebaseAuthUser(window.localStorage);
  } catch { /* blocked storage */ }
  timer = canWait ? setTimeout(startWhenIdle, 1000) : setTimeout(startAuth, 100);
 };
 const startWhenIdle = () => {
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(() => startAuth(), { timeout: 3000 });
  else startAuth();
 };

 const startAuth = () => {
 // An idle callback already queued can fire after 'auth:eager' started Auth.
 if (started) return;
 started = true;
 stopWaiting();
 // The diagnostics read storage too: they must not keep Auth from starting.
 try {
  logAuthDebug('useAuth:startAuth', {
  redirectProvider: sessionStorage.getItem('auth_redirect_provider'),
  redirectPath: sessionStorage.getItem('auth_redirect_path'),
  shouldStartImmediately: shouldStartAuthImmediately(),
  });
 } catch { /* blocked storage */ }
 ensureFirebaseAuth().then(async () => {
 const authInstance = getAuthInstance();
 if (!authInstance || !_authModule) {
 logAuthDebug('useAuth:no-auth-instance');
 publishAuthState(authState.user, false);
 return;
 }
 
 // Handle redirect result (from signInWithRedirect on mobile / fallback)
 // Whether the provider answered: what throws after that is not a failed sign-in.
 let providerAnswered = false;
 _authModule.getRedirectResult(authInstance).then(async (result: any) => {
 providerAnswered = true;
 logAuthDebug('useAuth:getRedirectResult:resolved', {
 hasResult: Boolean(result),
 hasUser: Boolean(result?.user),
 providerId: result?.providerId || null,
 operationType: result?.operationType || null,
 currentUserUid: authInstance?.currentUser?.uid || null,
 });
 if (result?.user) {
 const provider = sessionStorage.getItem('auth_redirect_provider') || authProviderFromUser(result.user);
 const providerName: 'google' | 'facebook' | 'linkedin' | 'email' =
  provider === 'facebook' || provider === 'linkedin' || provider === 'email' ? provider : 'google';
 mirrorAuthSessionMarker(result.user);
 publishAdsAuthState(result.user);
 sessionStorage.removeItem('auth_redirect_provider');
 // Mirror the redirect result into local hook state immediately.
 // On some mobile Google redirect returns, Firebase restores the session
 // but onAuthStateChanged does not emit a second event after the initial
 // null snapshot, leaving pages that rely on App-level auth stuck logged out.
 publishAuthState(Object.create(result.user), false);
 // Patch Facebook email and profile on redirect flow too
 if (provider === 'facebook') {
 await patchFacebookData(result);
 // Force UI refresh again after profile patching mutates the user object.
 publishAuthState(Object.create(result.user), false);
 }
 // Read now: the profile write below consumes the job context, and the
 // saved path is cleared further down.
 const jobGateContext = providerName === 'google' ? peekAuthJobContext() : null;
 const returnPath = (sessionStorage.getItem('auth_redirect_path') || window.location.pathname).split('?')[0];
 import('@/services/analytics').then(({ Analytics }) => {
 Analytics.trackUIInteraction('auth', providerName, 'login', 'success-redirect');
 trackGoogleJobGateSignIn(Analytics, jobGateContext, result.user, returnPath);
 }).catch(error => reportCaughtError(error, 'auth.redirectAnalytics'));
 // Best-effort: save user profile to Firestore for personalization
 saveUserProfileToFirestore(result.user, providerName).catch(() => {});
 // Restore the path the user was on before the redirect
 const savedPath = sessionStorage.getItem('auth_redirect_path');
 logAuthDebug('useAuth:redirect-success', {
 provider,
 savedPath,
 resultUid: result?.user?.uid || null,
 resultEmail: result?.user?.email || null,
 });
 if (savedPath && savedPath !== '/' && window.location.pathname !== savedPath) {
 sessionStorage.removeItem('auth_redirect_path');
 window.history.replaceState(null, '', savedPath);
 // Trigger route parsing so the SPA shows the correct tab
 window.dispatchEvent(new PopStateEvent('popstate'));
 } else {
 sessionStorage.removeItem('auth_redirect_path');
 }
 }
 }).catch((error: any) => {
 logAuthDebug('useAuth:getRedirectResult:error', {
 code: error?.code || null,
 message: error?.message || null,
 });
 // Only the provider's own refusal of a pending Google redirect.
 if (providerAnswered || sessionStorage.getItem('auth_redirect_provider') !== 'google') return;
 const jobGateContext = peekAuthJobContext();
 const returnPath = (sessionStorage.getItem('auth_redirect_path') || window.location.pathname).split('?')[0];
 import('@/services/analytics').then(({ Analytics }) => {
 trackGoogleJobGateFailure(Analytics, jobGateContext, error, returnPath);
 }).catch(failure => reportCaughtError(failure, 'auth.redirectAnalytics'));
 });

 _authModule.onAuthStateChanged(authInstance, (u: any) => {
 logAuthDebug('useAuth:onAuthStateChanged', {
 hasUser: Boolean(u),
 uid: u?.uid || null,
 email: u?.email || null,
 providerIds: Array.isArray(u?.providerData)
 ? u.providerData.map((p: any) => p?.providerId).filter(Boolean)
 : [],
 });
 mirrorAuthSessionMarker(u);
 publishAdsAuthState(u);
 publishAuthState(u, false);
 // A restored session is not a login act: it refreshes the profile of a
 // registered document and registers nobody. The foreground handlers own
 // the registration; null contexts leave their parked context untouched.
 if (u) {
  saveUserProfileToFirestore(u, authProviderFromUser(u), null, null, {
   trigger: 'session_restore',
  }).catch(() => {});
 }
 });
 }).catch((e) => {
 logAuthDebug('useAuth:startAuth:error', {
 message: e instanceof Error ? e.message : String(e),
 });
 reportCaughtError(e, 'auth.initAuthListener');
 publishAuthState(authState.user, false);
 });
 };

 if (sessionStorage.getItem('auth_redirect_provider') || shouldStartAuthImmediately()) {
  startAuth();
 } else {
  for (const event of events) window.addEventListener(event, onInteraction, { capture: true, passive: true });
  window.addEventListener('auth:eager', startAuth);
  timer = setTimeout(startAuth, 20000);
 }
}

export function useAuth(): AuthState & {
 signIn: (attribution?: AuthAttributionContext | null, onError?: () => void) => Promise<any | null>;
 signInFacebook: () => Promise<any | null>;
 signInEmail: (email: string, password: string) => Promise<any | null>;
 logout: () => Promise<void>;
} {
 const [user, setUser] = useState<any | null>(() => authState.user);
 const [loading, setLoading] = useState(() => {
 if (!authState.loading) return false;
 // Only block UI rendering for flows that REQUIRE auth before showing content.
 // All other cases (authToken, confirm_newsletter) run auth in background.
 // A persisted Firebase session is also auth-dependent: until the listener
 // resolves, rendering the anonymous UI causes a visible gate/login flash.
 if (hasPersistedAuthSession()) return true;
 if (typeof window !== 'undefined') {
 if (window.sessionStorage.getItem('auth_redirect_provider')) return true;
 if (window.location.pathname.includes('/gestione-contenuti-xk9mp2q')) return true;
 const p = new URLSearchParams(window.location.search);
 if (p.get('mode') === 'signIn' && p.get('oobCode')) return true;
 }
 return false;
 });

 useEffect(() => {
 const update = (state: AuthState) => {
  setUser(state.user);
  if (!state.loading) setLoading(false);
 };
 authSubscribers.add(update);
 update(authState);
 scheduleAuthObserver();
 return () => { authSubscribers.delete(update); };
 }, []);

 const signIn = useCallback(async (attribution?: AuthAttributionContext | null, onError?: () => void) => {
 // Desktop: signInWithGoogle uses popup — returns user immediately.
 // Mobile/fallback: uses redirect — returns null (page navigates away),
 // user is set by getRedirectResult + onAuthStateChanged on return.
 const googleUser = await signInWithGoogle(attribution, onError);
 if (googleUser) publishAuthState(Object.create(googleUser), false);
 return googleUser;
 }, []);

 const signInFb = useCallback(async () => {
 const fbUser = await signInWithFacebook();
 // Force UI refresh to pick up patched Facebook data (email, photo, displayName)
 if (fbUser) publishAuthState(Object.create(fbUser), false);
 return fbUser;
 }, []);

 const signInEmail = useCallback(async (email: string, password: string) => {
 const emailUser = await signInWithEmailPassword(email, password);
 if (emailUser) publishAuthState(Object.create(emailUser), false);
 return emailUser;
 }, []);

 const logout = useCallback(async () => {
 return signOut();
 }, []);

 return { user, loading, signIn, signInFacebook: signInFb, signInEmail, logout };
}

/**
 * Get current user display info — checks providerData for Facebook users
 * whose displayName may only be in their provider entry.
 */
export function getUserDisplayName(user: any | null): string {
 if (!user) return '';
 if (user.displayName) return user.displayName;
 // Fallback: check providerData (Facebook may not populate top-level displayName)
 if (user.providerData?.length) {
 for (const p of user.providerData) {
 if (p.displayName) return p.displayName;
 }
 }
 const email = getAuthEmail(user);
 return email?.split('@')[0] || 'Utente';
}

/**
 * Get user photo URL — checks providerData for Facebook users
 * whose photoURL may only be in their provider entry.
 * For Facebook photos, appends a larger size parameter.
 */
export function getUserPhotoURL(user: any | null, uid?: string): string | null {
 // For Facebook users, check localStorage cache first — it has the real CDN URL
 // while Firebase reverts to the broken graph.facebook.com placeholder after reload
 if (uid) {
 const cached = getCachedFacebookAuthData(uid);
 if (cached?.photoURL && !isPlaceholderPhotoURL(cached.photoURL)) {
 return cached.photoURL;
 }
 }
 // Check user.photoURL but skip Facebook placeholder URLs
 if (user?.photoURL && !isPlaceholderPhotoURL(user.photoURL)) return user.photoURL;
 if (user?.providerData?.length) {
 for (const p of user.providerData) {
 if (p.photoURL && !isPlaceholderPhotoURL(p.photoURL)) {
 return p.photoURL;
 }
 }
 }
 return null;
}

// ─── Google One Tap ──────────────────────────────────────────

declare global {
 interface Window {
 google?: {
 accounts: {
 id: {
 initialize: (config: OneTapConfig) => void;
 prompt: (listener?: (notification: OneTapPromptMoment) => void) => void | Promise<void>;
 cancel: () => void;
 disableAutoSelect?: () => void;
 renderButton: (parent: HTMLElement, options: OneTapButtonOptions) => void;
 };
 };
 };
 }
}

/**
 * The prompt moments GIS still reports when FedCM serves One Tap. Google's
 * FedCM migration guide removes the display-moment methods and the skipped
 * reason, and keeps `isSkippedMoment()` and `isDismissedMoment()`.
 */
interface OneTapPromptMoment {
 isDismissedMoment: () => boolean;
 isSkippedMoment: () => boolean;
}

interface OneTapConfig {
 client_id: string;
 callback: (response: OneTapResponse) => void;
 auto_select?: boolean;
 use_fedcm_for_prompt?: boolean;
 cancel_on_tap_outside?: boolean;
 context?: 'signin' | 'signup' | 'use';
 itp_support?: boolean;
 intermediate_iframe_close_callback?: () => void;
}

interface OneTapResponse {
 credential: string;
 select_by?: string;
 clientId?: string;
}

interface OneTapButtonOptions {
 type?: 'standard' | 'icon';
 theme?: 'outline' | 'filled_blue' | 'filled_black';
 size?: 'large' | 'medium' | 'small';
 text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
 shape?: 'rectangular' | 'pill' | 'circle' | 'square';
 logo_alignment?: 'left' | 'center';
 width?: number;
 locale?: string;
 click_listener?: () => void;
}

let oneTapInitialized = false;
let oneTapInitPromise: Promise<boolean> | null = null;
let clientId: string | null = null;

function trackOneTapMetric(action: string, details: string): void {
 void import('@/services/analytics')
  .then(({ Analytics }) => {
   Analytics.trackExperimentUIInteraction(
    'auth',
    'google',
    'onetap',
    action,
    details,
    `auth.google.onetap.${action}`,
   );
  })
  .catch(() => { /* Analytics is best-effort during auth bootstrap. */ });
}

function isMobileBrowserContext(): boolean {
 if (typeof window === 'undefined') return false;

 try {
 if (window.matchMedia?.('(max-width: 768px)').matches) return true;
 } catch {
 // Ignore matchMedia errors and fall back to user agent detection.
 }

 const ua = window.navigator?.userAgent || '';
 return /Android|iPhone|iPad|iPod|Mobile|Opera Mini|IEMobile/i.test(ua);
}

/**
 * Load Google Identity Services script
 */
async function loadGISScript(): Promise<void> {
 if (typeof window === 'undefined') return;
 if (document.querySelector('script[src*="accounts.google.com/gsi/client"]')) return;
 
 return new Promise((resolve, reject) => {
 const script = document.createElement('script');
 script.src = 'https://accounts.google.com/gsi/client';
 script.async = true;
 script.defer = true;
 // NOTE: do NOT set crossOrigin — Google's GSI endpoint does not send
 // Access-Control-Allow-Origin, so requesting CORS mode causes the browser
 // to block the script and One Tap silently fails to initialize.
 script.onload = () => resolve();
 script.onerror = () => reject(new Error('Failed to load Google Identity Services'));
 document.head.appendChild(script);
 });
}

/**
 * Initialize Google One Tap
 * Must be called once before prompting or rendering buttons
 */
export async function initOneTap(): Promise<boolean> {
 if (oneTapInitialized) return true;
 if (oneTapInitPromise) return oneTapInitPromise;

 oneTapInitPromise = (async () => {
 try {
 // Get client ID from Remote Config
 if (!clientId) {
 const { getConfigValue } = await resilientImport(() => import('@/services/firebase'), (m) => typeof m.getConfigValue === 'function');
 clientId = await getConfigValue('GOOGLE_OAUTH_CLIENT_ID');
 if (!clientId) {
 console.warn('⚠️ GOOGLE_OAUTH_CLIENT_ID not found in Remote Config');
 return false;
 }
 }

 // Load GIS script
 await loadGISScript();

 if (!window.google?.accounts?.id) {
 console.warn('⚠️ Google Identity Services not available');
 return false;
 }

 window.google.accounts.id.initialize({
 client_id: clientId,
 callback: handleOneTapResponse,
 auto_select: true,
 use_fedcm_for_prompt: true,
 // Tap-outside belongs to the legacy iframe card. Under FedCM the prompt is
 // the browser's own dialog with its own close button, and GIS can only
 // emulate tap-outside by aborting the credential request on the next page
 // click: the dialog vanished within 5 s of the prompt in 81% of cases, the
 // browser never recorded a dismissal (so the next session asked again), and
 // every abort logged "FedCM get() rejects with AbortError".
 cancel_on_tap_outside: !isFedCmPromptContext(),
 context: 'signin',
 itp_support: true,
 intermediate_iframe_close_callback: () => {
 // Safari ITP: intermediate iframe closed after user authenticated.
 // One Tap will call the main callback with the credential.
 },
 });

 oneTapInitialized = true;
 console.log('✅ Google One Tap initialized');
 return true;
 } catch (error) {
 console.warn('⚠️ Failed to initialize One Tap:', error);
 reportCaughtError(error, 'auth.initOneTap');
 return false;
 } finally {
 if (!oneTapInitialized) oneTapInitPromise = null;
 }
 })();

 return oneTapInitPromise;
}

/**
 * The account is picked in Google's window, which closes before Auth has loaded
 * and signed in: meanwhile say the choice arrived. Returns the removal.
 */
function showSignInPending(): () => void {
 const note = document.createElement('div');
 note.setAttribute('role', 'status');
 note.className = 'fixed top-4 left-1/2 -translate-x-1/2 z-[1000] bg-surface border border-edge rounded-xl shadow-xl px-6 py-4 text-sm text-body';
 document.body.appendChild(note);
 // Screen readers may not announce a live region that arrives already filled.
 setTimeout(() => { note.textContent = t('common.loading'); }, 100);
 return () => note.remove();
}

/** Handle One Tap credential response and register the base terms relationship. */
async function handleOneTapResponse(response: OneTapResponse): Promise<void> {
 oneTapPromptActive = false;
 let signedIn = false;
 const clearPending = showSignInPending();
 try {
 // The prompt may not have loaded Auth, and a tap on Google's dialog never
 // reaches the page: start useAuth's listener now, or the interface stays
 // signed out until the next interaction.
 eagerAuth();
 await ensureFirebaseAuth();
 const authInstance = getAuthInstance();
 if (!authInstance || !_authModule) return;
 const credential = _authModule.GoogleAuthProvider.credential(response.credential);
 const result = await _authModule.signInWithCredential(authInstance, credential);
 signedIn = true;
 clearPending();
 mirrorAuthSessionMarker(result.user);
 clearOneTapCooldown();
 const { Analytics } = await import('@/services/analytics');
 // Before the profile writes below, which consume the context.
 trackGoogleJobGateSignIn(Analytics, peekAuthJobContext(), result.user, window.location.pathname);
 Analytics.trackExperimentUIInteraction(
  'auth',
  'google',
  'onetap',
  'success',
  `select_by=${String(response.select_by || 'unknown').slice(0, 40)}`,
  'auth.google.onetap.success',
 );
 Analytics.trackUIInteraction('auth', 'google', 'login', 'onetap');

 // Authentication is a registration channel under the site terms. The central
 // writer records the same newsletter + job-alert relationship as every other
 // signup source; the feature context, when present, is passed separately.
 // A rendered button (`select_by=btn*`) carries the box context its click
 // listener parked; the One Tap prompt is attributed to One Tap itself.
 if (isGoogleButtonSelection(response.select_by)) {
  saveUserProfileToFirestore(result.user, 'google').catch(() => { /* best-effort */ });
 } else {
  const oneTapContext: AuthAttributionContext = {
   ...ONE_TAP_ATTRIBUTION,
   page: typeof window !== 'undefined' ? window.location.pathname : null,
  };
  // A parked box context belongs to a click that did not complete; drop it.
  clearAuthAttributionContext();
  saveUserProfileToFirestore(result.user, 'google', undefined, oneTapContext, {
   oneTapSelectBy: String(response.select_by || 'unknown').slice(0, 40),
  }).catch(() => { /* best-effort */ });
 }

 // Redirect to saved path if present (e.g., expired/bridge job → listing)
 const savedPath = sessionStorage.getItem('auth_redirect_path');
 sessionStorage.removeItem('auth_redirect_path');
 if (savedPath && savedPath !== '/' && window.location.pathname !== savedPath) {
 window.history.replaceState(null, '', savedPath);
 window.dispatchEvent(new PopStateEvent('popstate'));
 }
 } catch (error) {
 reportCaughtError(error, 'auth.oneTapCredential');
 const { Analytics } = await import('@/services/analytics');
 Analytics.trackExperimentUIInteraction('auth', 'google', 'onetap', 'error', 'stage=credential', 'auth.google.onetap.error');
 Analytics.trackUIInteraction('auth', 'google', 'login', 'onetap-error');
 // Not after the sign-in itself succeeded: what failed then is what came next.
 if (!signedIn) trackGoogleJobGateFailure(Analytics, peekAuthJobContext(), error, window.location.pathname);
 } finally {
 clearPending();
 }
}

/**
 * Show Google One Tap prompt
 * Call this when the user arrives at a sign-in page
 */
let oneTapPromptActive = false;
let oneTapGeneration = 0;

export async function promptOneTap(options: { surface?: string } = {}): Promise<void> {
 const generation = oneTapGeneration;
 const surface = String(options.surface || 'unknown').replace(/[^a-z0-9_-]/gi, '_').slice(0, 40);
 // Suppress while a newsletter autologin is exchanging — the user is about to
 // be signed in, so prompting now is redundant and delays the linked content.
 if (isNewsletterAutologinInFlight()) {
  trackOneTapMetric('blocked', `surface=${surface}|reason=autologin`);
  return;
 }
 // Here Auth is only needed to find a user who is already there. On a phone with
 // no trace of one the SDK and its iframe wait for the credential. Where sign-in
 // opens a popup they load now, so a later click still finds them ready.
 if (!signsInByRedirect() || mayHaveAuthUser()) await ensureFirebaseAuth();
 const authInstance = getAuthInstance();
 if (authInstance?.currentUser) {
  trackOneTapMetric('blocked', `surface=${surface}|reason=authenticated`);
  return;
 }
 // Keep UX clean: never stack browser One Tap over an existing in-app popup/banner.
 if (hasActiveSlot()) {
  trackOneTapMetric('blocked', `surface=${surface}|reason=active_slot`);
  return;
 }
 // This browser refused a FedCM prompt recently (no Google session, dialog
 // closed, browser cooldown): asking again only repeats the refusal. Checked
 // before init so the GIS script is not even loaded for it.
 if (isOneTapCoolingDown()) {
  trackOneTapMetric('blocked', `surface=${surface}|reason=cooldown`);
  return;
 }

 if (!oneTapInitialized) {
 const initialized = await initOneTap();
 if (!initialized) {
  trackOneTapMetric('init_failed', `surface=${surface}`);
  return;
 }
 }

 if (generation !== oneTapGeneration || oneTapPromptActive || isOneTapCoolingDown() ||
     getAuthInstance()?.currentUser || isNewsletterAutologinInFlight() || hasActiveSlot()) return;
 const identity = window.google?.accounts?.id;
 if (!identity) return;
 oneTapPromptActive = true;
 trackOneTapMetric('prompted', `surface=${surface}`);
 // Names the consent surface of a credential from this prompt (`job_gate`
 // when the job gate asked). FedCM does not provide a display-moment
 // callback, so the credential callback remains the success signal.
 lastOneTapPromptSurface = surface;
 // Under FedCM a refused browser request reaches the listener as a skipped
 // moment: release the prompt and start the cooldown. Dismissal (credential,
 // cancel, restarted flow) only releases it. The legacy iframe prompt gets no
 // listener: there it carries no refusal to act on, and any listener makes GIS
 // print its FedCM migration warning once per page.
 const onMoment = isFedCmPromptContext()
  ? (notification: OneTapPromptMoment) => {
     if (generation !== oneTapGeneration) return;
     if (notification.isSkippedMoment()) {
      oneTapPromptActive = false;
      recordOneTapRefusal();
      trackOneTapMetric('skipped', `surface=${surface}`);
     } else if (notification.isDismissedMoment()) {
      oneTapPromptActive = false;
     }
    }
  : undefined;
 try {
  await identity.prompt(onMoment);
 } catch (error) {
  if (generation === oneTapGeneration) oneTapPromptActive = false;
  if (!(error instanceof DOMException && error.name === 'AbortError' && generation !== oneTapGeneration)) {
   reportCaughtError(error, 'auth.oneTapPrompt');
  }
 }
}

/**
 * Render a Google Sign-In button in a container
 */
export type GoogleButtonRenderOptions = Partial<OneTapButtonOptions> & {
 /** Surface attribution parked when the user clicks this button. */
 attribution?: AuthAttributionContext | null;
};

const googleButtons = new WeakMap<HTMLElement, { key: string; onClick: () => void }>();

export async function renderGoogleButton(
 container: HTMLElement,
 options?: GoogleButtonRenderOptions
): Promise<void> {
 if (!oneTapInitialized) {
 const initialized = await initOneTap();
 if (!initialized) return;
 }

 if (!container.isConnected) return;
 const identity = window.google?.accounts?.id;
 if (!identity) return;
 const { attribution, click_listener: clickListener, ...gisOptions } = options || {};
 const key = JSON.stringify(gisOptions);
 const onClick = () => {
  // The click happens in Google's frame, so no page event starts Auth: load it
  // while the account is being picked.
  eagerAuth();
  if (attribution) setAuthAttributionContext(attribution);
  clickListener?.();
 };
 const existing = googleButtons.get(container);
 if (existing?.key === key && container.children.length > 0) {
  existing.onClick = onClick;
  return;
 }
 const record = { key, onClick };
 container.replaceChildren();
 identity.renderButton(container, {
  type: 'standard',
  theme: 'outline',
  size: 'large',
  text: 'signin_with',
  shape: 'rectangular',
  logo_alignment: 'left',
  ...gisOptions,
  click_listener: () => record.onClick(),
 });
 googleButtons.set(container, record);
}

export async function renderGoogleButtonWithReadiness(
 container: HTMLElement | null,
 options?: GoogleButtonRenderOptions,
 readinessDelayMs = 450,
): Promise<boolean> {
 if (!container) return false;
 await renderGoogleButton(container, options);
 if (container.children.length > 0) return true;
 await new Promise((resolve) => window.setTimeout(resolve, readinessDelayMs));
 return container.children.length > 0;
}

/**
 * Cancel One Tap prompt
 */
/** Trigger immediate Firebase Auth initialization (skips interaction deferral). */
export function eagerAuth(): void {
 _eagerAuthRequested = true;
 window.dispatchEvent(new Event('auth:eager'));
}

export function cancelOneTap(): void {
 oneTapGeneration += 1;
 if (!oneTapPromptActive) return;
 oneTapPromptActive = false;
 window.google?.accounts?.id.cancel();
}

/**
 * Delete the current user's account from Firebase Auth.
 * Caller is responsible for cleaning up Firestore data before calling this.
 * Re-authenticates via the appropriate provider (Google or Facebook) if a recent login is required.
 */
export async function deleteCurrentUser(): Promise<boolean> {
 try {
 await ensureFirebaseAuth();
 const authInstance = getAuthInstance();
 if (!authInstance?.currentUser || !_authModule) return false;
 try {
 await _authModule.deleteUser(authInstance.currentUser);
 } catch (err: any) {
 if (err?.code === 'auth/requires-recent-login') {
 // Determine which provider to use for re-auth
 const providers = getLinkedProviders(authInstance.currentUser);
 let provider;
 if (providers.includes('facebook.com')) {
 provider = new _authModule.FacebookAuthProvider();
 } else {
 provider = new _authModule.GoogleAuthProvider();
 }
 await _authModule.reauthenticateWithPopup(authInstance.currentUser, provider);
 await _authModule.deleteUser(authInstance.currentUser);
 } else {
 throw err;
 }
 }
 const { Analytics } = await import('@/services/analytics');
 Analytics.trackUIInteraction('auth', 'account', 'delete', 'success');
 mirrorAuthSessionMarker(null);
 return true;
 } catch (error) {
 console.warn('Account deletion error:', error);
 reportCaughtError(error, 'auth.deleteUser');
 return false;
 }
}
