/**
 * Firebase Configuration Service
 * Gestisce inizializzazione Firebase, Remote Config e App Check
 * Tutte le API keys sono protette tramite Firebase Remote Config e App Check con reCAPTCHA
 *
 * PERFORMANCE: All firebase/* imports are DYNAMIC (import()) so that the 570KB
 * vendor-firebase chunk is never downloaded until actually needed. Type-only
 * imports below are erased at compile time and have zero runtime cost.
 */

import type { FirebaseApp } from "firebase/app";
import type { Analytics as FirebaseAnalytics } from "firebase/analytics";
import type { FirebasePerformance, PerformanceTrace } from "firebase/performance";
import type { AppCheck } from "firebase/app-check";
import { sanitizeTelemetryProperties } from './analyticsUrlPrivacy.js';
import { reportCaughtError } from './errorReporter';
import { DIRECT_EMPLOYER_CHANNEL_FLAG } from './directEmployerFeature';
import { isIndexedDbError } from './benignErrorPatterns';
import { ensureRecaptchaLoaded } from './recaptchaLoader';
import { setFirebaseApiKey } from './firebaseAuthPersistence';
import { openIndexedDbWithSchema } from './indexedDbSchema';
import { isAutomatedAnalyticsVisitor } from './analyticsBotGate';
import { fetchPublicConfigResponse, getPublicConfigEndpoint } from './publicConfigEndpoint';
import { PUBLIC_CONFIG_CACHE_TTL_SECONDS } from './publicConfigConstants.mjs';
import { isAnalyticsGranted, onConsentChange } from './consentService';
import {
 ARTICLE_DETAIL_LAYOUT_ENABLED,
 ARTICLE_LAYOUT_ARM_ATTRIBUTE,
 ARTICLE_LAYOUT_ARM_KEY,
 ARTICLE_LAYOUT_LEGACY_CACHE_KEY,
 ARTICLE_LAYOUT_PREVIEW_CACHE_KEY,
 assignArticleLayoutVariant,
 resolveArticleLayoutPreviewExpiry,
} from '@/packages/articles/engine/shared/articleLayoutExperiment';

const firebaseConfig = {
 // Use the default Firebase auth domain (frontaliere-ticino.firebaseapp.com), NOT the
 // custom auth.frontaliereticino.ch domain. The custom domain requires
 // Custom auth domain — auth.frontaliereticino.ch is registered as an authorized
 // redirect URI in the Google Cloud Console OAuth client and does not set COOP:same-origin.
 authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'auth.frontaliereticino.ch',
 projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'frontaliere-ticino',
 storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'frontaliere-ticino.firebasestorage.app',
 messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '957502085858',
 appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:957502085858:web:4941e8997ebf75b0145cbb',
 measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || 'G-LGJ9LE360F'
};

// Global non-secret defaults used when Remote Config is unavailable.
// Secrets intentionally default to empty strings.
const REMOTE_CONFIG_DEFAULTS: Record<string, string> = {
 // Chiasso FEDRO road notices stay hidden until the coordinator verifies the
 // public feed and explicitly enables this browser-only panel.
 CHIASSO_ROAD_EVENTS_ENABLED: 'false',
 // The Gotthard and San Bernardino page has its own rollout; the Chiasso
 // switch does not activate traffic notices for this separate route.
 GOTTARDO_ROAD_EVENTS_ENABLED: 'false',
 // Direct employer submissions remain fail-closed until the owner activates
 // the allowlisted Remote Config parameter. The page explicitly calls
 // fetchAndActivate() before rendering any submission controls.
 [DIRECT_EMPLOYER_CHANNEL_FLAG]: 'false',
 [ARTICLE_DETAIL_LAYOUT_ENABLED]: 'false',
 // Experiment controls. These are public, non-secret values delivered by the
 // allowlisted getPublicConfig endpoint. `auto` preserves the deterministic
 // assisted-application split when no global arm is forced.
 ASSISTED_APPLICATION_EXPERIMENT_VARIANT: 'auto',
 ASSISTED_APPLICATION_EXIT_QUESTION: 'off',
 // Keep the approved "Delega completa" message fixed while the layout test
 // runs. The copy is also pinned in Remote Config for already-open clients.
 ASSISTED_APPLICATION_COPY_VARIANT: 'handled_for_you',
 // Variant 7 is the promoted offer layout. Pricing tests default to the no-discount arm.
 ASSISTED_APPLICATION_LAYOUT_VARIANT: 'variant_7',
 // The server uses the same safe default when its provider switch is absent.
 ASSISTED_APPLICATION_PAYMENT_PROVIDER: 'stripe',
 // «Paga dopo»: off until the owner switches it on in Remote Config; the server reads the same key.
 ASSISTED_APPLICATION_PAY_ON_SUBMISSION: 'off',
 // After-send related jobs and concierge offer stay hidden until enabled in Remote Config.
 ASSISTED_APPLICATION_AFTER_SEND: 'off',
 ASSISTED_APPLICATION_PRICE_VARIANT: 'control',
 // «Incolla link» (pay for a posting of another site): off until the owner switches it on; the server reads the same key.
 PASTE_LINK_APPLICATION: 'off',
 ASSISTED_APPLICATION_BOARD_SINGLE_SCREEN: 'off',
 // Google's consent message shown again after a refusal (services/adsConsentReprompt.ts): off until switched on.
 ADS_CONSENT_REPROMPT: 'off',
 ADS_CONSENT_REPROMPT_FIRST_HOURS: '0',
 ADS_CONSENT_REPROMPT_REPEAT_HOURS: '168',
 // Candidate answer AI check: disabled locally and until the Remote Config
 // rollout is explicitly activated. The server applies the same fail-closed
 // gate; this value only describes the allowlisted client activation state.
 ASSISTED_APPLICATION_ANSWER_AI_ENABLED: 'false',
 // Paid assisted-application offer shown when the job-board Offerwall and
 // its GPT fallback fail to load (services/assistedApplicationExperiment.ts).
 // Default 'false' keeps today's direct redirect; flip to 'true' in Remote
 // Config (the key is allowlisted in functions/src/publicConfigKeys.js).
 ASSISTED_APPLICATION_OFFERWALL_FALLBACK: 'false',
 // «Chi contattare in azienda»: the offers name it only when this is 'on' (public key, off by default).
 APPLICATION_CONTACTS_PROMISE: 'off',
 AUTHGATE_HEADLINE_VARIANT: 'control',
 // Near-first-content article ad test. The safe default keeps the existing
 // article layout until the owner explicitly enables the treatment.
 ARTICLE_DETAIL_ATF_AD_TEST_VARIANT: 'control',
 // Admin shell v2 stays off unless Remote Config explicitly activates it.
 admin_shell_v2: 'false',
 // Legacy v4 keys remain available for cached clients, which Remote Config
 // pins to the promoted Spotlight treatment while they age out.
 JOBGATE_EXPERIMENT_ENABLED: 'false',
 JOBGATE_EXPERIMENT_ARMS: '{"control":100}',
 JOBGATE_EXPERIMENT_FORCE: '',
 // The promoted tinted treatment is the safe visual default even when v7 is
 // disabled or public config fails. Enrollment stays off until explicitly enabled.
 JOBGATE_V5_EXPERIMENT_ENABLED: 'false',
 JOBGATE_V5_EXPERIMENT_ARMS: '{"spotlight":100}',
 JOBGATE_V5_EXPERIMENT_FORCE: '',
 // v6 starts disabled; control maps to the promoted tinted treatment.
 JOBGATE_V6_EXPERIMENT_ENABLED: 'false',
 JOBGATE_V6_EXPERIMENT_ARMS: '{"control":100}',
 JOBGATE_V6_EXPERIMENT_FORCE: '',
 // v7 varies only the viewers activity popup; control keeps it visible.
 JOBGATE_V7_EXPERIMENT_ENABLED: 'false',
 JOBGATE_V7_EXPERIMENT_ARMS: '{"control":100}',
 JOBGATE_V7_EXPERIMENT_FORCE: '',
 // nav-v1 (services/navExperiment.ts): off until Remote Config says `true`.
 ADS_NAV_EXPERIMENT_ENABLED: 'false',
 ADS_NAV_EXPERIMENT_ARMS: '{"control":100}',
 ADS_NAV_EXPERIMENT_FORCE: '',
 // listend-v1 (services/jobListEndExperiment.ts): off until Remote Config says `true`.
 ADS_JOBLIST_END_EXPERIMENT_ENABLED: 'false',
 ADS_JOBLIST_END_EXPERIMENT_ARMS: '{"control":100}',
 ADS_JOBLIST_END_EXPERIMENT_FORCE: '',
 // The custom promotional overlay is retired. Retain its legacy Remote Config
 // key as a disabled compatibility default; inline house ads and Google's
 // native Funding Choices recovery remain active.
 ADBLOCK_GATE_EXPERIMENT_ENABLED: 'false',
 ADBLOCK_GATE_TEST_SHARE: '0.30',
 GOOGLE_MAPS_API_KEY: '',
 GA_MEASUREMENT_ID: '',
 RECAPTCHA_SITE_KEY: '',
 GOOGLE_OAUTH_CLIENT_ID: '',
 // Public Google Pay merchant identifier used by the SumUp card widget.
 // Keep it configurable in Remote Config so test and production merchant
 // registrations never require a source change.
 SUMUP_GOOGLE_PAY_MERCHANT_ID: '',
 RESEND_API_KEY: '',
 NEWSLETTER_SECRET: '',
 // SEO SERP experiment: enabled by default as safe fallback when
 // Firebase Remote Config is unavailable.
 //
 // The variant must track whatever scripts/seo-serp-autopilot.mjs has
 // promoted, NOT the arm this file happened to ship with. It is the
 // fallback for a failed public-config fetch, and a crawler that hits
 // that path renders titles from the losing arm — so a stale value here
 // quietly serves the worse variant to exactly the client whose opinion
 // counts most. The promoted arm is recorded in
 // data/seo-serp-autopilot-last-run.json (`decision.nextVariant`); the
 // autopilot warns when this constant drifts away from it.
 SEO_SERP_EXPERIMENT_ENABLED: 'true',
 SEO_SERP_EXPERIMENT_VARIANT: 'intent_simulation',
 SEO_SERP_EXPERIMENT_TARGETS: '*',
 SEO_SERP_EXPERIMENT_YEAR: '2026',
 CLARITY_PROJECT_ID: 'vqi1r9wejc',
 // FRO-353: Feature flag for Job Alerts (default off until testing complete)
 ENABLE_JOB_ALERTS: 'false',
 // Workload, languages and experience next to the job data; off until the jobgate-v7 readout.
 JOB_GATE_FACTS: 'false',
 // Personalization: personalized job sorting based on behavior + profile data
 ENABLE_JOB_PERSONALIZATION: 'false',
 // Candidatura spontanea: off until the owner switches it on in Remote Config; the server reads the same key.
 SPONTANEOUS_APPLICATIONS: 'off',
 // Exact-job application-intent ranking; off on missing RC and fetch failure.
 APPLICATION_INTENT_RANKING_ENABLED: 'false',
 // E2: Calculator paywall modal (soft paywall — PDF report capture after
 // 3+ simulations or 2+ visits). Default off for gradual rollout.
 ENABLE_CALCULATOR_PAYWALL: 'false',
 // «Quanto mettere da parte» nei risultati del calcolatore: spento finche' non si scrive 'true' in Remote Config.
 CALCULATOR_SET_ASIDE_ENABLED: 'false',
 // `on` limits our own invites to one per visit (services/popupQueue.ts).
 PROMPT_ONE_PER_VISIT: 'off',
 // `on` puts the newsletter window back in front of the mobile full analysis.
 CALC_ANALYSIS_GATE: 'off',
 // FRO-323: LinkedIn Sign-In client ID (empty = feature disabled)
 LINKEDIN_SIGNIN_CLIENT_ID: '',
 // A1: Runtime kill-switches for the 5 SEO feature plugin link surfaces.
 // When any of these is 'true' (toggled in Firebase Remote Config console),
 // the SPA hides every internal link to the corresponding feature within
 // ~1 minute (RC cache). Static HTML pages in dist/ remain indexed — only
 // the SPA link graph closes. Default 'false' = links SHOWN (safer on RC
 // failure than hiding everything).
 KILL_FUEL_DAILY_LINKS: 'false',
 KILL_HEALTH_PREMIUMS_LINKS: 'false',
 KILL_JOB_MARKET_LINKS: 'false',
 KILL_WEEKLY_EMPLOYERS_LINKS: 'false',
 KILL_ORPHAN_LANDINGS_LINKS: 'false',
 // GPT PoC display slot on blog articles (issue #2273). Default 'false' = slot
 // SHOWN. Flip to 'true' in the Remote Config console to kill the GPT slot
 // within ~1 min (no redeploy) if it regresses AdSense Auto Ads / RPM / CWV.
 KILL_GPT_POC_SLOT: 'false',
 // Desktop article side-rail GPT half-page ad units (left + right). Default
 // 'false' = rails SHOWN. Flip to 'true' in the Remote Config console to kill
 // both rail ads within ~1 min (no redeploy) if they regress Auto Ads / RPM / CWV.
 KILL_ARTICLE_RAIL_ADS: 'false',
 // Desktop top banner (dedicated GPT/GAM leaderboard above the H1). Default
 // 'false' = shown. Flip to 'true' to kill it within ~1 min (no redeploy);
 // Auto Ads keep serving untouched.
 KILL_DESKTOP_TOP_BANNER: 'false',
 // Calculator form box (dedicated GPT/GAM 300x250 at the bottom of the
 // calculator input column). Default 'false' = shown; collapses when unsold.
 KILL_CALCULATOR_FORM_BOX: 'false',
 // Header-bidding (Prebid) pre-auction on the explicit GPT slots. Default
 // 'false' = auction allowed (still gated by PREBID_ENABLED in
 // services/headerBidding.ts). Flip to 'true' to disable Prebid within ~1 min
 // (no redeploy); slots keep serving via GPT/AdSense.
 KILL_HEADER_BIDDING: 'false',
 // G5: treatment-only rollback for the URL-surface in-feed experiment.
 // Default 'false' keeps the experiment active; flipping it to 'true'
 // restores manual in-feed slots on the treatment pages. Auto Ads remain
 // operational in both states.
 KILL_JOBLIST_INFEED_EXPERIMENT: 'false',
 // Assisted-application rewarded ad. Default 'false' keeps the rewarded
 // treatment live; flip to 'true' to fall back to the direct destination
 // without redeploying if GAM inventory or policy review requires a pause.
 KILL_ASSISTED_APPLICATION_REWARDED_AD: 'false',
 // E3: Inline consulting CTA on calculator results view.
 // Default 'true' so the CTA is visible until explicitly disabled via Firebase
 // Remote Config console. Flip to 'false' to hide the CTA without a redeploy.
 ENABLE_CALCULATOR_CONSULTING_CTA: 'true',
};

// An empty force key means "do not override deterministic assignment". The
// public-config function intentionally omits empty Remote Config values, so
// these two optional controls legitimately arrive through the local empty
// fallback and must not produce a missing-config warning.
const OPTIONAL_EMPTY_CONFIG_KEYS = new Set([
 'JOBGATE_EXPERIMENT_FORCE',
 'JOBGATE_V5_EXPERIMENT_FORCE',
 'JOBGATE_V6_EXPERIMENT_FORCE',
 'JOBGATE_V7_EXPERIMENT_FORCE',
 'ADS_NAV_EXPERIMENT_FORCE',
 'ADS_JOBLIST_END_EXPERIMENT_FORCE',
]);

const FIREBASE_RUNTIME_LOGS = import.meta.env.MODE !== 'test';
const firebaseWarn = (...args: unknown[]) => {
 if (FIREBASE_RUNTIME_LOGS) console.warn(...args);
};
const firebaseError = (...args: unknown[]) => {
 if (FIREBASE_RUNTIME_LOGS) console.error(...args);
};

// ─── Lazy Firebase Init ─────────────────────────────────────
// PERFORMANCE: initializeApp() + getAnalytics() are deferred AND dynamically
// imported. The vendor-firebase chunk is only downloaded when these functions
// are first called, not when this module is evaluated.
let _app: FirebaseApp | null = null;
let _appLoading: Promise<FirebaseApp> | null = null;
let _analytics: FirebaseAnalytics | null = null;
let _analyticsLoading: Promise<FirebaseAnalytics | null> | null = null;
let _analyticsBlocked = false;

// The ONE options object for every Firebase Analytics initialization. The
// SDK's `gtag('config', …)` sends an automatic page_view — with no
// `emission_id` — unless `send_page_view` is false, and `getAnalytics(app)` on
// a not-yet-initialized app initializes with the DEFAULT config. Reusing the
// same object also keeps `initializeAnalytics` idempotent: the SDK mutates
// `config` in place and compares options with `deepEqual`, which is true by
// identity. Guarded by tests/page-view-producer-inventory.test.ts.
const FIREBASE_ANALYTICS_SETTINGS = { config: {
 send_page_view: false,
 ...(typeof window === 'undefined' ? {} : sanitizeTelemetryProperties({ page_location: window.location.href, page_referrer: typeof document === 'undefined' ? '' : document.referrer })),
} };

// Firebase Installations is a dependency of Analytics. Its SDK opens this
// database at version 1 and only creates the store during oldVersion === 0;
// an existing version-1 database with a lost store otherwise rejects later
// from `transaction('firebase-installations-store')`.
const FIREBASE_INSTALLATIONS_SCHEMA = {
 name: 'firebase-installations-database',
 version: 1,
 stores: [{ name: 'firebase-installations-store' }],
} as const;

/**
 * Repair only Firebase's anonymous-installation cache before Analytics starts.
 * `unavailable` is allowed through because Firebase's own isSupported path
 * intentionally runs without a FID when IndexedDB is restricted; blocked,
 * unsupported, and invalid schemas must not reach the SDK's unhandled promise.
 */
async function prepareFirebaseInstallationsStore(): Promise<boolean> {
 if (typeof indexedDB === 'undefined' || indexedDB === null) return true;
 try {
  const result = await openIndexedDbWithSchema(FIREBASE_INSTALLATIONS_SCHEMA);
  if (result.db) {
   result.db.close();
   return true;
  }
  return result.status === 'unavailable';
 } catch {
  // Disable optional Analytics if the schema preflight itself is inconclusive.
  return false;
 }
}

type FirebaseInstallationsError = {
 code?: unknown;
 customData?: { serverCode?: unknown };
 message?: unknown;
};

/**
 * Firebase Analytics and Performance both start asynchronous Installations
 * work during their otherwise synchronous factory call. A permanent client
 * configuration error from the Installations API therefore rejects an
 * SDK-internal promise after the caller's try/catch has already completed.
 */
function isFirebaseInstallationsPermanentFailure(error: unknown): boolean {
 const candidate = (error && typeof error === 'object')
  ? error as FirebaseInstallationsError
  : null;
 const serverCode = candidate?.customData?.serverCode;
 if (candidate?.code === 'installations/request-failed'
  && [400, 403].includes(Number(serverCode))) {
  return true;
 }

 const message = typeof candidate?.message === 'string'
  ? candidate.message
  : String(error ?? '');
 return /Installations:\s*Create Installation request failed with error ["']?(?:400\s+INVALID_ARGUMENT|403\s+PERMISSION_DENIED)\b/i.test(message);
}

let _telemetryInstallationsBlocked = false;
let _telemetryInstallationsCheck: Promise<boolean> | null = null;

/**
 * Complete the Installation registration before starting optional telemetry.
 * `getId()` deliberately returns a FID before registration finishes, so it
 * cannot be used as a readiness check. `getToken()` waits for registration and
 * lets us stop Analytics/Performance before their SDK-internal promises can
 * surface the same permanent permission error as an unhandled rejection.
 * Transient/offline failures remain eligible for the SDK's normal retry path.
 */
async function ensureTelemetryInstallationsReady(app: FirebaseApp): Promise<boolean> {
 if (typeof window === 'undefined') return true;
 if (_telemetryInstallationsBlocked) return false;
 if (_telemetryInstallationsCheck) return _telemetryInstallationsCheck;

 _telemetryInstallationsCheck = (async () => {
  try {
   const { getInstallations, getToken } = await import('firebase/installations');
   await getToken(getInstallations(app));
   return true;
  } catch (error) {
   if (isFirebaseInstallationsPermanentFailure(error)) {
    _telemetryInstallationsBlocked = true;
    firebaseWarn('[Firebase] Installations rejected the client configuration; optional telemetry disabled for this page');
    return false;
   }
   return true;
  }
 })();

 try {
  return await _telemetryInstallationsCheck;
 } finally {
  _telemetryInstallationsCheck = null;
 }
}

function getEnvironmentFirebaseApiKey(): string {
 if (typeof process === 'undefined') return '';
 return String(process.env.FIREBASE_API_KEY || process.env.VITE_FIREBASE_API_KEY || '').trim();
}

async function resolveFirebaseApiKey(): Promise<string> {
 const environmentKey = getEnvironmentFirebaseApiKey();
 if (environmentKey) {
 setFirebaseApiKey(environmentKey);
 return environmentKey;
 }

 // In the browser the key is public runtime configuration, delivered by the
 // allowlisted endpoint instead of being inlined into source or static HTML.
 await initRemoteConfig();
 let remoteKey = publicConfig?.FIREBASE_API_KEY?.trim() || '';
 if (!remoteKey && typeof window !== 'undefined') {
 // `initRemoteConfig()` memoizes the first attempt, including a transient
 // failure. Retry directly before making Firebase initialization terminal for
 // the entire page view.
 await refreshRemoteConfig();
 remoteKey = publicConfig?.FIREBASE_API_KEY?.trim() || '';
 }
 if (remoteKey) setFirebaseApiKey(remoteKey);
 return remoteKey;
}

async function getAppInstance(): Promise<FirebaseApp> {
 if (_app) return _app;
 if (_appLoading) return _appLoading;

 _appLoading = (async () => {
 const apiKey = await resolveFirebaseApiKey();
 if (!apiKey) {
 throw new Error('Firebase Web API key unavailable from runtime public config');
 }
 const { initializeApp } = await import("firebase/app");
 _app = initializeApp({ ...firebaseConfig, apiKey });
 return _app;
 })();

 try {
 return await _appLoading;
 } finally {
 _appLoading = null;
 }
}

let _firestoreDb: unknown = null;

// Shared lazy Firestore singleton for one-off writes (newsletter/lead-magnet
// gates). Callers pass their own errorContext tag for reportCaughtError.
export async function getFirestoreLazy(errorContext: string): Promise<unknown> {
 if (_firestoreDb) return _firestoreDb;
 try {
 const { getFirestore } = await import("firebase/firestore");
 _firestoreDb = getFirestore(await getAppInstance());
 return _firestoreDb;
 } catch (e) {
 reportCaughtError(e, errorContext);
 return null;
 }
}

async function getAnalyticsInstance(): Promise<FirebaseAnalytics | null> {
 if (_analytics) return _analytics;
 // If a previous attempt failed (ad blocker), don't retry — avoid infinite loops.
 if (_analyticsBlocked) return null;
 // Singleton guard: only one attempt at a time (like ensureFirebaseAuth pattern).
 if (_analyticsLoading) return _analyticsLoading;
 _analyticsLoading = (async () => {
 try {
 // Bot gate shared with AdSense/PostHog/static gtag-init.js: an automated
 // visitor never initialises GA4, so none of its events reach the property.
 // Permanent for the session, like an ad blocker.
 if (await isAutomatedAnalyticsVisitor()) {
  _analyticsBlocked = true;
  _analytics = null;
  _analyticsLoading = null;
  return null;
 }
 const installationsStoreReady = await prepareFirebaseInstallationsStore();
 if (!installationsStoreReady) {
  // Analytics is non-critical; leave the app usable when a different tab
  // holds the broken database open or a newer SDK owns its schema.
  _analyticsBlocked = true;
  _analytics = null;
 } else {
  const app = await getAppInstance();
  if (!await ensureTelemetryInstallationsReady(app)) {
   _analyticsBlocked = true;
   _analytics = null;
  } else {
   const { initializeAnalytics } = await import("firebase/analytics");
   // Use initializeAnalytics instead of getAnalytics to pass config:
   // - send_page_view: false — App.tsx tracks SPA page views manually
   // to avoid duplicate page_view events that inflate pagesPerSession.
   _analytics = initializeAnalytics(app, FIREBASE_ANALYTICS_SETTINGS);
  }
 }
 } catch (error) {
 // An IndexedDB lifecycle failure is recoverable: leave the retry gate open
 // so the next Analytics event can run the schema preflight again. Permanent
 // failures (ad blocker, privacy extension, or an unavailable SDK chunk) stay
 // blocked for the session and do not create an init loop.
 _analyticsBlocked = !isIndexedDbError(error);
 _analytics = null;
 }
 _analyticsLoading = null;
 return _analytics;
 })();
 return _analyticsLoading;
}

/** True when analytics has been permanently disabled (ad blocker, etc.) */
export function isAnalyticsBlocked(): boolean {
 return _analyticsBlocked;
}

/**
 * Re-create the Analytics instance after an IndexedDB connection loss on iOS Safari.
 * Firebase Analytics internally uses IndexedDB for event persistence; when iOS suspends
 * the page the WebKit networking process may crash, leaving the IDB connection dead
 * (WebKit bug 273827 / 277615). This re-acquires the Analytics instance through
 * initializeAnalytics() with the shared settings (formerly a bare getAnalytics()).
 *
 * Returns the new Analytics instance, or null if recovery fails (in which case we
 * mark analytics as blocked to stop infinite retry loops).
 */
let _recoveryInFlight: Promise<FirebaseAnalytics | null> | null = null;

export async function resetAnalytics(): Promise<FirebaseAnalytics | null> {
 if (_analyticsBlocked) return null;
 if (_recoveryInFlight) return _recoveryInFlight;
 _recoveryInFlight = (async () => {
 try {
 const installationsStoreReady = await prepareFirebaseInstallationsStore();
 if (!installationsStoreReady) {
  _analyticsBlocked = true;
  _analytics = null;
  return null;
 }
 const app = await getAppInstance();
 if (!await ensureTelemetryInstallationsReady(app)) {
  _analyticsBlocked = true;
  _analytics = null;
  return null;
 }
 const { initializeAnalytics } = await import("firebase/analytics");
 // Discard the stale instance so Firebase creates a fresh one. Same settings
 // object as the first init: an initialized app gets its instance back, an
 // uninitialized one is configured without the automatic page_view.
 _analytics = null;
 _analytics = initializeAnalytics(app, FIREBASE_ANALYTICS_SETTINGS);
 firebaseWarn('[Firebase] Analytics recovered after IndexedDB loss');
 } catch (error) {
 firebaseWarn('[Firebase] Analytics recovery failed');
 if (!isIndexedDbError(error)) _analyticsBlocked = true;
 _analytics = null;
 }
 _recoveryInFlight = null;
 return _analytics;
 })();
 return _recoveryInFlight;
}

// ─── Public async getters ───────────────────────────────────
// Callers that need the FirebaseApp or Analytics instance use these.
export { getAppInstance as getApp };
export { getAnalyticsInstance as getAnalytics };

// Legacy Proxy objects: callers that imported { app } / { analytics } keep working.
// The Proxy forwards property access to the lazily-initialised real instance.
// NOTE: First property access triggers a *synchronous* init only if the instance
// has already been loaded via getApp()/getAnalyticsInstance(). For new code,
// prefer the async getApp() instead.
const app: FirebaseApp = new Proxy({} as FirebaseApp, {
 get(_target, prop, receiver) {
 if (!_app) {
 // If someone accesses `app` before async init completed, trigger it.
 // This is a fallback — callers should prefer `await getApp()`.
 void getAppInstance().catch((error) => {
 reportCaughtError(error, 'firebase.legacyAppProxy');
 });
 if (!_app) return undefined;
 }
 return Reflect.get(_app, prop, receiver);
 },
 has(_target, prop) {
 if (!_app) return false;
 return Reflect.has(_app, prop);
 },
});

const analytics: FirebaseAnalytics = new Proxy({} as FirebaseAnalytics, {
 get(_target, prop, receiver) {
 if (!_analytics) {
 // Only trigger init if we haven't already failed and aren't already loading.
 // This prevents the Proxy from spawning endless async calls when analytics
 // is blocked by an ad blocker (fixes Safari infinite-loop with content blockers).
 if (!_analyticsBlocked && !_analyticsLoading) {
 getAnalyticsInstance().catch(() => {});
 }
 if (!_analytics) return undefined;
 }
 return Reflect.get(_analytics, prop, receiver);
 },
 has(_target, prop) {
 if (!_analytics) return false;
 return Reflect.has(_analytics, prop);
 },
});

// ─── Lazy Firebase Performance Monitoring ───────────────────
// Loaded AFTER first interaction (same trigger as Analytics) to avoid
// penalizing Lighthouse. The ~80KB vendor-firebase-performance chunk
// downloads only when initPerformance() is called.
let _perf: FirebasePerformance | null = null;

async function initPerformance(): Promise<FirebasePerformance | null> {
 if (_perf) return _perf;
 if (import.meta.env.MODE === 'test') return null;
 if (_telemetryInstallationsBlocked) return null;
 try {
 const app = await getAppInstance();
 if (!await ensureTelemetryInstallationsReady(app)) return null;
 const { getPerformance } = await import("firebase/performance");
 _perf = getPerformance(app);
 } catch (e) {
 // Ad blocker or environment where perf monitoring is unsupported
 firebaseWarn('[Firebase] Performance Monitoring unavailable:', e);
 }
 return _perf;
}

/**
 * Create a custom performance trace for measuring critical operations.
 * Returns start/stop helpers. Silently no-ops if Performance is unavailable.
 *
 * Usage:
 * const t = await createTrace('calculate_simulation');
 * t.start();
 * // ... do work ...
 * t.putAttribute('scenario', 'child');
 * t.putMetric('input_count', 15);
 * t.stop();
 */
export async function createTrace(name: string): Promise<PerformanceTrace | null> {
 try {
 const perf = _perf || await initPerformance();
 if (!perf) return null;
 const { trace } = await import("firebase/performance");
 return trace(perf, name);
 } catch {
 return null;
 }
}

/**
 * Convenience: measure an async operation as a Firebase Performance trace.
 * Automatically starts the trace, awaits the function, records duration, and stops.
 *
 * Usage:
 * const rate = await measureTrace('fetch_exchange_rate', () => fetchTwelveData());
 */
export async function measureTrace<T>(
 name: string,
 fn: () => Promise<T>,
 attributes?: Record<string, string>,
): Promise<T> {
 const t = await createTrace(name);
 if (t) {
 if (attributes) {
 for (const [k, v] of Object.entries(attributes)) {
 try { t.putAttribute(k, v.slice(0, 100)); } catch { /* attribute limit */ }
 }
 }
 t.start();
 }
 try {
 const result = await fn();
 if (t) t.stop();
 return result;
 } catch (e) {
 if (t) {
 try { t.putAttribute('error', 'true'); } catch { /* ignore */ }
 t.stop();
 }
 throw e;
 }
}

let appCheck: AppCheck | null = null;

async function initAppCheck(): Promise<void> {
 if (typeof window === 'undefined' || appCheck !== null) {
 return;
 }

 try {
 const configuredKey = await getConfigValue('RECAPTCHA_SITE_KEY');
 const devKey = import.meta.env.MODE !== 'production'
 ? (import.meta.env.VITE_RECAPTCHA_SITE_KEY as string | undefined)?.trim()
 : undefined;
 const siteKey = configuredKey || devKey;
 if (!siteKey) {
 firebaseWarn('⚠️ RECAPTCHA_SITE_KEY non trovata (Remote Config/env fallback)');
 return;
 }

 await ensureRecaptchaLoaded(siteKey);

 const { initializeAppCheck, ReCaptchaEnterpriseProvider } = await import('firebase/app-check');
 const provider = new ReCaptchaEnterpriseProvider(siteKey);

 // Acquire a token when a Firebase service needs it.
 appCheck = initializeAppCheck(await getAppInstance(), {
 provider,
 isTokenAutoRefreshEnabled: false,
 });
 } catch (error) {
 firebaseWarn('⚠️ App Check non disponibile:', error);
 reportCaughtError(error, 'firebase.initAppCheck');
 }
}

// Inizializza Remote Config
// Browser-safe Remote Config: the client fetches only an allowlisted subset of
// params from the `getPublicConfig` Cloud Function (functions/src/publicConfig.js)
// instead of Firebase Remote Config's `fetchAndActivate`, which downloaded the
// ENTIRE template — every server secret included — into the browser. Production
// site hosts use the Worker route so the edge can honor the response cache TTL.
const PUBLIC_CONFIG_ENDPOINT =
 getPublicConfigEndpoint();
const PUBLIC_CONFIG_CACHE_KEY = 'frontaliere.public-config.v1';
const PUBLIC_CONFIG_CACHE_TTL_MS = PUBLIC_CONFIG_CACHE_TTL_SECONDS * 1000;

let publicConfig: Record<string, string> | null = null;
let publicConfigFetchedAt = 0;
let publicConfigFetchPromise: Promise<boolean> | null = null;
let rcInitPromise: Promise<void> | null = null;

interface CachedPublicConfig {
 config: Record<string, string>;
 fetchedAt: number;
}

function asPublicConfig(value: unknown): Record<string, string> | null {
 if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
 return Object.fromEntries(
  Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
 );
}

function readSessionPublicConfig(): CachedPublicConfig | null {
 if (typeof window === 'undefined') return null;
 try {
  const raw = window.sessionStorage.getItem(PUBLIC_CONFIG_CACHE_KEY);
  if (!raw) return null;
  const cached = JSON.parse(raw) as Partial<CachedPublicConfig>;
  const config = asPublicConfig(cached.config);
  const fetchedAt = cached.fetchedAt;
  const age = Date.now() - Number(fetchedAt);
  if (
   !config
   || !Number.isFinite(fetchedAt)
   || age < 0
   || age >= PUBLIC_CONFIG_CACHE_TTL_MS
   || Object.keys(config).length === 0
  ) {
   window.sessionStorage.removeItem(PUBLIC_CONFIG_CACHE_KEY);
   return null;
  }
  return { config, fetchedAt: Number(fetchedAt) };
 } catch {
  return null;
 }
}

function useFreshPublicConfigCache(): boolean {
 const age = Date.now() - publicConfigFetchedAt;
 if (publicConfig && publicConfigFetchedAt > 0 && age >= 0 && age < PUBLIC_CONFIG_CACHE_TTL_MS) return true;

 const cached = readSessionPublicConfig();
 if (!cached) return false;
 publicConfig = cached.config;
 publicConfigFetchedAt = cached.fetchedAt;
 return true;
}

function writeSessionPublicConfig(config: Record<string, string>, fetchedAt: number): void {
 if (typeof window === 'undefined' || Object.keys(config).length === 0) return;
 try {
  window.sessionStorage.setItem(PUBLIC_CONFIG_CACHE_KEY, JSON.stringify({ config, fetchedAt } satisfies CachedPublicConfig));
 } catch {
  // Storage can be disabled or full; the in-memory and HTTP caches still work.
 }
}

/**
 * Carica la configurazione pubblica (allowlist) dalla Cloud Function.
 * Singleton promise: callers concorrenti condividono un solo fetch.
 */
function initRemoteConfig(): Promise<void> {
 if (rcInitPromise) return rcInitPromise;
 if (typeof window === 'undefined') return Promise.resolve();
 rcInitPromise = doInitRemoteConfig();
 return rcInitPromise;
}

async function doInitRemoteConfig(): Promise<void> {
 await refreshRemoteConfig();
}

/**
 * Ottiene un valore di configurazione dall'allowlist pubblica (o dai default).
 * @param key Nome del parametro da recuperare
 * @returns Valore string del parametro
 */
export async function getConfigValue(key: string): Promise<string> {
 await initRemoteConfig();

 if (publicConfig && Object.prototype.hasOwnProperty.call(publicConfig, key)) {
 return publicConfig[key];
 }

 if (Object.prototype.hasOwnProperty.call(REMOTE_CONFIG_DEFAULTS, key)) {
 const fallback = REMOTE_CONFIG_DEFAULTS[key];
 if (fallback !== '') {
 return fallback;
 }
 if (OPTIONAL_EMPTY_CONFIG_KEYS.has(key)) return '';
 firebaseWarn(`⚠️ Config key "${key}" not available from public config (using empty fallback)`);
 return '';
 }

 firebaseWarn(`⚠️ Unknown config key "${key}" requested`);
 return '';
}

/** Return a public Remote Config value only when the allowlist delivered it. */
export async function getPublicConfigValue(key: string): Promise<string | null> {
 await initRemoteConfig();
 if (publicConfig && Object.prototype.hasOwnProperty.call(publicConfig, key)) {
 return publicConfig[key];
 }
 return null;
}

/**
 * Deletes article-layout state that must not outlive its reason: the decision
 * written before the 50/50 split, always, and the arm with its decision when
 * the visitor has no analytics consent. The open page keeps its layout but
 * stops counting in either arm.
 */
function dropStaleArticleLayoutState(): void {
 if (typeof window === 'undefined') return;
 if (!isAnalyticsGranted()) document.documentElement.removeAttribute(ARTICLE_LAYOUT_ARM_ATTRIBUTE);
 try {
  window.sessionStorage.removeItem(ARTICLE_LAYOUT_LEGACY_CACHE_KEY);
  if (isAnalyticsGranted()) return;
  window.sessionStorage.removeItem(ARTICLE_LAYOUT_PREVIEW_CACHE_KEY);
  window.localStorage.removeItem(ARTICLE_LAYOUT_ARM_KEY);
 } catch {
  // Without storage there is no arm and no decision to delete.
 }
}
onConsentChange(dropStaleArticleLayoutState);

/**
 * Aggiorna la configurazione pubblica quando la cache di cinque minuti è
 * scaduta. La stessa richiesta in volo viene condivisa dai chiamanti.
 */
export async function refreshRemoteConfig(): Promise<boolean> {
 if (typeof window === 'undefined') return false;
 dropStaleArticleLayoutState();
 if (useFreshPublicConfigCache()) return true;
 if (publicConfigFetchPromise) return publicConfigFetchPromise;

 const request = (async () => {
  let previewExpiry: number | null = null;
  try {
   const res = await fetchPublicConfigResponse(PUBLIC_CONFIG_ENDPOINT);
   if (!res.ok) {
    firebaseWarn(`⚠️ getPublicConfig HTTP ${res.status} — uso default locali`);
    return false;
   }

   const config = asPublicConfig(await res.json());
   if (!config) {
    firebaseWarn('⚠️ getPublicConfig ha restituito una risposta non valida — uso default locali');
    return false;
   }

   publicConfig = config;
   const fetchedAt = Date.now();
   previewExpiry = resolveArticleLayoutPreviewExpiry(
    config[ARTICLE_DETAIL_LAYOUT_ENABLED], res.headers, fetchedAt, PUBLIC_CONFIG_CACHE_TTL_MS,
   );
   if (Object.keys(config).length > 0) {
    publicConfigFetchedAt = fetchedAt;
    writeSessionPublicConfig(config, publicConfigFetchedAt);
   } else {
    publicConfigFetchedAt = 0;
   }
   console.log('✅ Public config aggiornata');
   return true;
  } catch (error) {
   firebaseError('❌ Errore refresh public config:', error);
   reportCaughtError(error, 'firebase.refreshRemoteConfig');
   return false;
  } finally {
   try {
    // Never renew this candidate from the generic in-memory or session cache.
    // The arm is drawn only with the flag on and analytics consent: otherwise nothing is stored.
    const variant = previewExpiry === null || !isAnalyticsGranted() ? null : assignArticleLayoutVariant(() => window.localStorage);
    if (variant === null) window.sessionStorage.removeItem(ARTICLE_LAYOUT_PREVIEW_CACHE_KEY);
    else window.sessionStorage.setItem(ARTICLE_LAYOUT_PREVIEW_CACHE_KEY, JSON.stringify({
     enabled: true,
     variant,
     fetchedAt: Date.now(),
     expiresAt: previewExpiry,
    }));
   } catch {
    // Storage access is optional. It never changes the active document marker.
   }
  }
 })();

 publicConfigFetchPromise = request;
 try {
  return await request;
 } finally {
  if (publicConfigFetchPromise === request) publicConfigFetchPromise = null;
 }
}

/**
 * Explicit public-config fetch/activation for feature surfaces.
 *
 * This is intentionally the browser-safe equivalent of Firebase Remote
 * Config's SDK `fetchAndActivate`: the full template must never enter a
 * visitor's IndexedDB because it contains server credentials. The allowlisted
 * `getPublicConfig` response is fetched and replaces the active public map.
 */
export async function fetchAndActivate(): Promise<boolean> {
 return refreshRemoteConfig();
}
/**
 * Verifica se App Check è attivo e funzionante
 */
export function isAppCheckActive(): boolean {
 return appCheck !== null;
}

/**
 * Ensure App Check is initialized before calling Cloud Functions.
 * Safe to call multiple times — no-ops if already initialized.
 */
let appCheckInitPromise: Promise<void> | undefined;

export async function ensureAppCheck(): Promise<void> {
 if (appCheck !== null) return;
 appCheckInitPromise ??= initAppCheck().finally(() => {
  appCheckInitPromise = undefined;
 });
 await appCheckInitPromise;
}

// Esporta istanze Firebase
export { app, analytics, appCheck };

// Auto-inizializza Remote Config al caricamento del modulo
// Defer to avoid blocking main thread during page load
if (typeof window !== 'undefined') {
 const deferInit = async () => {
 // Warm up analytics (triggers gtag.js download) during idle time
 // instead of blocking initial page load
 try { await getAnalyticsInstance(); } catch { /* ignore */ }
 // Initialize Performance Monitoring after analytics (separate chunk, ~80KB)
 initPerformance().catch(() => { /* perf monitoring is non-critical */ });
 await initRemoteConfig()
 .catch(err => {
 firebaseError('Errore auto-inizializzazione Firebase:', err);
 reportCaughtError(err, 'firebase.autoInit');
 });
 };
 
 // Interaction-triggered firebase init: real users interact within 1-2s so
 // firebase loads quickly. Lighthouse has no interactions, so firebase never
 // loads during the audit — eliminates ~100KB unused JS penalty.
 let firebaseInitQueued = false;
 const triggerFirebaseInit = () => {
 if (firebaseInitQueued) return;
 firebaseInitQueued = true;
 for (const evt of ['pointerdown', 'keydown', 'scroll', 'touchstart'] as const) {
 window.removeEventListener(evt, triggerFirebaseInit, { capture: true });
 }
 // Small delay after interaction to not compete with the user's action
 setTimeout(() => deferInit(), 200);
 };
 for (const evt of ['pointerdown', 'keydown', 'scroll', 'touchstart'] as const) {
 window.addEventListener(evt, triggerFirebaseInit, { capture: true, passive: true, once: true } as AddEventListenerOptions);
 }
 // Fallback: init firebase after 25s even without interaction (e.g., bot visitors)
 setTimeout(() => {
 if (!firebaseInitQueued) {
 firebaseInitQueued = true;
 deferInit();
 }
 }, 25000);

 // reCAPTCHA is NOT auto-loaded globally. It's only loaded on demand by
 // the protected forms (Contact, Feedback) via `recaptchaService`. App Check
 // can still be initialized explicitly via `ensureAppCheck()` when a caller
 // genuinely needs it — but we don't trigger it on every user interaction,
 // which previously generated thousands of unverified tokens.
}
