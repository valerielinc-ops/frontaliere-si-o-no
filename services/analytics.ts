/**
 * Analytics Service - Firebase Analytics (GA4)
 *
 * Usa SOLO Firebase Analytics SDK (che invia a GA4 tramite measurementId).
 * NON serve react-ga4 separato: Firebase Analytics già invia a Google Analytics 4.
 *
 * PERFORMANCE: Firebase SDK viene caricato LAZILY al primo uso,
 * non al caricamento del modulo. Questo evita di includere ~700KB
 * di Firebase nel bundle critico iniziale.
 *
 * ════════════════════════════════════════════════════════════════
 * EVENT CATALOG — Quick reference for all tracked events
 * ════════════════════════════════════════════════════════════════
 *
 * ┌─────────────────────────────────────────────────────────────┐
 * │ GA4 RECOMMENDED (auto-reported in GA4 standard reports) │
 * ├──────────────────────┬──────────────────────────────────────┤
 * │ page_view │ Page/route navigation │
 * │ select_content │ Standalone content selection │
 * │ share │ Social share (WhatsApp, copy, etc.) │
 * │ search │ Site search query │
 * │ generate_lead │ Simulation completed (core KPI) │
 * │ login │ Successful job-gate login │
 * │ exception │ Error/exception (fatal or non-fatal) │
 * │ file_download │ PDF/report download │
 * ├──────────────────────┼──────────────────────────────────────┤
 * │ ENGAGEMENT │
 * ├──────────────────────┼──────────────────────────────────────┤
 * │ scroll │ Scroll depth milestones (25/50/75%) │
 * │ session_end │ Session end with engagement time │
 * │ cta_click │ Click on button/link (throttled) │
 * │ form_submit │ Form submission │
 * │ traffic_attribution │ UTM/referrer session attribution │
 * ├──────────────────────┼──────────────────────────────────────┤
 * │ APP-SPECIFIC — Core user journeys │
 * ├──────────────────────┼──────────────────────────────────────┤
 * │ simulation_complete │ Tax calculation completed │
 * │ tab_navigation │ Tab/section switch │
 * │ input_change │ Form input changed (debounced 2s) │
 * │ ui_interaction │ Structured UI interaction │
 * │ funnel_step │ Conversion funnel progression │
 * │ decision_moment_completed │ Explicit decision-surface task completion │
 * │ decision_moment_next_action │ Explicit next useful action after completion │
 * │ job_qualified_session │ One qualified job-detail session │
 * │ job_apply_handoff │ External application destination hand-off │
 * │ newsletter_subscribe │ Newsletter subscription action │
 * │ l2_useful_action │ One measurable main-conversion action per session │
 * ├──────────────────────┼──────────────────────────────────────┤
 * │ APP-SPECIFIC — Feature usage │
 * ├──────────────────────┼──────────────────────────────────────┤
 * │ currency_exchange │ CHF/EUR converter actions │
 * │ health_insurance │ LAMal comparator actions │
 * │ bank_comparison │ Bank comparator actions │
 * │ mobile_operator │ Mobile plan comparator │
 * │ job_comparison │ Job offer comparator │
 * │ transport_calc │ Commute cost calculator │
 * │ pension_planner │ Pension projection actions │
 * │ pillar3_simulator │ 3rd pillar simulator │
 * │ tax_calendar │ Tax deadline calendar │
 * │ work_permits │ Permit guide interactions │
 * │ whatif_simulator │ What-if scenario simulator │
 * │ guide_interaction │ Guide section navigation │
 * │ municipality_view │ Municipality detail view │
 * │ chart_interaction │ Chart/graph interaction │
 * │ map_interaction │ Map click/pan/zoom │
 * │ border_filter │ Border crossing filter │
 * │ border_time_select │ Traffic time slot selection │
 * │ traffic_alerts │ Border traffic monitoring │
 * │ outbound_click │ External link clicked │
 * ├──────────────────────┼──────────────────────────────────────┤
 * │ APP-SPECIFIC — Meta/settings │
 * ├──────────────────────┼──────────────────────────────────────┤
 * │ settings_change │ User preference change │
 * │ toggle_focus_mode │ Focus mode on/off │
 * │ expense_action │ Expense add/edit/delete │
 * │ newsletter │ Newsletter subscribe/unsubscribe │
 * │ feedback │ User feedback submit │
 * │ consent_update │ Cookie consent change │
 * │ chatbot_funnel │ AI chatbot auth/conversion steps │
 * │ chatbot_usage │ AI chatbot usage telemetry │
 * │ chatbot_question │ AI question shape — NO text (#5196) │
 * │ api_diagnostics │ API health check │
 * │ app_error │ App error with rich context │
 * │ error_page_view │ Error page shown (health metric) │
 * ├──────────────────────┼──────────────────────────────────────┤
 * │ RESOURCE & RELOAD HEALTH │
 * ├──────────────────────┼──────────────────────────────────────┤
 * │ force_reload │ Forced page reload (with source) │
 * │ resource_load_error │ JS/CSS resource failed to load │
 * │ css_fallback │ CSS fallback timer activated media │
 * │ chunk_retry │ Lazy chunk import retried │
 * └──────────────────────┴──────────────────────────────────────┘
 *
 * DESIGN PRINCIPLES:
 * 1. Each user action fires ONE primary event (no double-fires)
 * 2. generate_lead is reserved for simulation_complete ONLY (core KPI)
 * 3. input_change is debounced (2s) to prevent event flooding
 * 4. cta_click (global) is throttled (500ms) to reduce noise
 * 5. Composite methods (trackTabNavigation, etc.) do NOT re-fire page_view
 * — App.tsx handles page_view on navigation centrally
 * 6. Attribution is captured once per session, not on every page_view
 */

import { jobJourneyFields, recordJobJourneyStep, type JobJourneyStep, type JobJourneyIdentity } from './jobApplicationJourney';
import { deriveAnalyticsPageContext } from './analyticsPageContext';
import { runAfterNextPaint } from './afterNextPaint';
import { sanitizeTelemetryProperties } from './analyticsUrlPrivacy.js';
import { buildResourceErrorDetails, buildResourceErrorLabel } from './resourceErrorLabel';
import { redactPersonalData } from './privacy/redactPii';
import { classifyQuestionTopic } from './privacy/questionTopic';
import { captureEvent as posthogCapture } from './posthog';
import { createAnalyticsEmissionId as createAnalyticsEmissionIdSource } from './analyticsEmissionId';
import {
 isBenignErrorMessage,
 isIndexedDbError,
 isOriginRedactedThirdPartyStack,
 isFirefoxDeadObjectFromRedactedSource,
 isGoogleVignetteInjectedOpaqueError,
 isGoogleIosAppInjectedStackOverflow,
 readErrorDetailsSafely,
 readErrorEventDetailsSafely,
 BROWSER_EXTENSION_ORIGIN_PATTERN,
} from './benignErrorPatterns';
import { safeAffiliateToken, buildAffiliatePubref, sanitizeAffiliatePubref } from '../functions/src/lib/affiliateLinks.js';
import { APPLICATION_CONCIERGE_PATH } from '../functions/src/lib/newsletterUrlPaths.js';
import { readBuildIdForTelemetry } from './buildInfo';
import { jobGateNewsletterTags } from './jobGateExperiment';
import { GA4_ERROR_EVENTS, isNonProductionTelemetryHost } from './nonProductionHost';
import { isThirdPartyOnlyStack } from './thirdPartyStackOrigins';
import { isStalePassiveGa4Event, neutralizeGa4TrafficParams } from './ga4TrafficParams';

// Keep this named export on the analytics chunk for compatibility with
// AdSenseBanner assets cached by browsers before the bot gate moved to the
// shared-services chunk. Stable asset names let those old modules coexist with
// a newer mx.js during the CDN revalidation window.
export { isLikelyBot } from './botPatterns';

export interface AffiliateTelemetry {
 surface?: string;
 position?: string;
 campaign?: string;
 variant?: string;
 attributionId?: string;
 commercialActive?: boolean;
}

function affiliateTelemetry(partnerId: string, context: string, attribution: AffiliateTelemetry) {
 const partner_id = safeAffiliateToken(partnerId, 'unknown');
 const surface = safeAffiliateToken(attribution.surface, 'web');
 const position = safeAffiliateToken(attribution.position, safeAffiliateToken(context, 'unknown'));
 const campaign = safeAffiliateToken(attribution.campaign, 'affiliate');
 const variant = safeAffiliateToken(attribution.variant, 'control');
 const attribution_id = sanitizeAffiliatePubref(attribution.attributionId || buildAffiliatePubref({ partnerId: partner_id, surface, position, campaign, variant }));
 return { partner_id, context: safeAffiliateToken(context, 'unknown'), surface, position, campaign, variant,
  attribution_id, commercial_active: attribution.commercialActive === true, content_type: 'affiliate', item_id: attribution_id };
}

export interface AnalyticsPageViewIdentity {
 jobSlug?: string;
 employerKey?: string;
}

export type AnalyticsJobIdentitySource = {
 slug?: string | null;
 slugByLocale?: Partial<Record<string, string | null>> | null;
 previousSlugs?: readonly string[] | null;
 previousSlugsByLocale?: Partial<Record<string, readonly string[]>> | null;
 companyKey?: string | null;
};

export type AnalyticsJobApplySource = AnalyticsJobIdentitySource & {
 featured?: boolean | null;
};

export const JOB_QUALIFIED_SESSION_EVENT = 'job_qualified_session';
export const JOB_APPLY_HANDOFF_EVENT = 'job_apply_handoff';
export const DECISION_MOMENT_COMPLETED_EVENT = 'decision_moment_completed';
export const DECISION_MOMENT_NEXT_ACTION_EVENT = 'decision_moment_next_action';
export const L2_USEFUL_ACTION_EVENT = 'l2_useful_action';

export type JobAuthGateSurface = 'inline' | 'modal' | 'expired' | 'orphan' | 'bridge' | 'unknown';
export type JobAuthGateState = 'anonymous' | 'pending_email' | 'registered' | 'unknown';

export interface JobAuthGateTelemetry {
 surface?: JobAuthGateSurface;
 method?: 'google' | 'linkedin' | 'email' | 'facebook' | 'unknown' | string;
 authState?: JobAuthGateState;
 variant?: string;
 experimentId?: string;
 jobSlug?: string | null;
}

export interface NewsletterTelemetryContext {
 sourceChannel?: string;
 sourceCta?: string;
 sourcePage?: string;
 jobSlug?: string | null;
 registrationMethod?: 'email' | 'authenticated' | string;
}

/**
 * Resolve the identity carried by job analytics from the canonical job fields.
 * The caller must already have resolved route aliases/locales to the current
 * job record; this helper deliberately accepts only the Italian canonical slug
 * and never derives an employer key from its display name. A locale-flattened
 * `slug` is not an attribution fallback: returning null keeps the page_view
 * observable without assigning it to an uncertain job.
 */
export function resolveAnalyticsJobIdentity(
 job: AnalyticsJobIdentitySource,
): AnalyticsPageViewIdentity | null {
 const jobSlug = String(job.slugByLocale?.it || '').trim();
 const employerKey = String(job.companyKey || '').trim();
 if (!jobSlug || !employerKey) return null;
 return { jobSlug, employerKey };
}

/**
 * Build the stable attribution fields for a job_apply event. The employer key
 * is safe to retain independently because it is the dataset companyKey; the
 * job slug is emitted only when the canonical Italian slug is present.
 */
export function buildJobApplyAttributionParams(
 job: AnalyticsJobIdentitySource,
): Record<string, string> {
 const identity = resolveAnalyticsJobIdentity(job);
 const employerKey = identity?.employerKey || String(job.companyKey || '').trim();
 return {
  employer_key: employerKey || 'unknown',
  job_slug: identity?.jobSlug || '',
 };
}

/** Keep destination URLs out of analytics while retaining the external host. */
function resolveExternalDestinationHost(destination: string): string | null {
 try {
  const base = typeof window !== 'undefined' ? window.location.origin : undefined;
  const url = new URL(destination, base);
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  if (typeof window !== 'undefined' && url.origin === window.location.origin) return null;
  return url.host || null;
 } catch {
  return null;
 }
}

/**
 * A company hub is attributable only when all matching records agree on the
 * canonical companyKey. Refuse collisions instead of guessing from a route
 * slug that was built from a display name.
 */
export function resolveAnalyticsCompanyHubKey(
 employerKeys: readonly (string | null | undefined)[],
): string | null {
 const normalizedKeys = employerKeys.map((key) => String(key || '').trim());
 if (normalizedKeys.length === 0 || normalizedKeys.some((key) => !key)) return null;
 const uniqueKeys = new Set(normalizedKeys);
 return uniqueKeys.size === 1 ? [...uniqueKeys][0] : null;
}

/** Build only the employer/job attribution fields for a GA4 page_view. */
export function buildPageViewAttributionParams(
 path: string,
 identity?: AnalyticsPageViewIdentity | null,
): Record<string, string> {
 const pageContext = deriveAnalyticsPageContext(path);
 const employerKey = identity?.employerKey?.trim();
 if (!employerKey) return {};

 if (pageContext.pageTemplate === 'job_detail') {
  const jobSlug = identity?.jobSlug?.trim();
  return jobSlug ? { job_slug: jobSlug, employer_key: employerKey } : {};
 }

 if (pageContext.pageTemplate === 'jobs_company') {
  return { employer_key: employerKey };
 }

 return {};
}

// Re-exported here because this name is part of the analytics module's public
// surface and existing callers use it for non-page-view emission ids.
export { createAnalyticsEmissionId } from './analyticsEmissionId';

// ─── Clarity Bridge ────────────────────────────────────────────
// Tag Clarity sessions with custom events for cross-tool analysis.
// Clarity's JS API: clarity('set', key, value) and clarity('event', name).
// These are no-ops if Clarity hasn't loaded (consent denied, dev, ad-blocked).

function tagClarity(key: string, value: string): void {
 try {
 const c = (window as any).clarity;
 if (typeof c === 'function') {
 c('set', key, value);
 }
 } catch { /* Clarity not available — silent */ }
}

function emitClarityEvent(name: string): void {
 try {
  const c = (window as any).clarity;
  if (typeof c === 'function') c('event', name);
 } catch { /* Clarity not available — silent */ }
}

// ─── Lazy Firebase Loading ─────────────────────────────────────

let _analytics: any = null;
let _logEvent: any = null;
let _setUserProperties: any = null;
let _firebaseLoading: Promise<void> | null = null;
const ANALYTICS_DEBUG_LOG = import.meta.env.DEV && import.meta.env.MODE !== 'test';

async function ensureFirebase(): Promise<void> {
 if (_analytics) return;
 if (_firebaseLoading) return _firebaseLoading;
 _firebaseLoading = (async () => {
 try {
 const [firebaseModule, analyticsModule] = await Promise.all([
 import('./firebase'),
 import('firebase/analytics'),
 ]);
 // Use the async getter to ensure the real analytics instance is ready
 // (the sync proxy can race and cause 'options' is undefined errors)
 const realAnalytics = await firebaseModule.getAnalytics();
 if (realAnalytics) {
 _analytics = realAnalytics;
 _logEvent = analyticsModule.logEvent;
 _setUserProperties = analyticsModule.setUserProperties;
 }
 } catch (error) {
 if (ANALYTICS_DEBUG_LOG) {
 console.warn('[Analytics] Failed to load Firebase', error);
 }
 }
 })();
 return _firebaseLoading;
}

// ─── iOS Safari IndexedDB Recovery ─────────────────────────────
// Firebase Analytics internally uses IndexedDB for event persistence.
// On iOS Safari, the WebKit networking process can crash when the page
// is suspended/resumed, leaving the IDB connection dead. This recovery
// mechanism re-creates the Analytics instance so events continue flowing.

let _idbRecoveryAttempts = 0;
const MAX_IDB_RECOVERY_ATTEMPTS = 3;

async function recoverFromIndexedDbLoss(): Promise<void> {
 if (_idbRecoveryAttempts >= MAX_IDB_RECOVERY_ATTEMPTS) {
 if (ANALYTICS_DEBUG_LOG) {
 console.warn('[Analytics] IndexedDB recovery exhausted — analytics offline for this session');
 }
 return;
 }
 _idbRecoveryAttempts++;

 try {
 const { resetAnalytics } = await import('./firebase');
 // Also reset Firestore's cached connection — the same IDB loss affects it
 const { resetFirestoreConnection } = await import('./firestoreService');
 resetFirestoreConnection();
 const newInstance = await resetAnalytics();
 if (newInstance) {
 _analytics = newInstance;
 // Re-import logEvent/setUserProperties to bind to the fresh instance
 const analyticsModule = await import('firebase/analytics');
 _logEvent = analyticsModule.logEvent;
 _setUserProperties = analyticsModule.setUserProperties;
 _firebaseReady = true;
 // Flush any events that were queued during the outage
 flushQueue();
 if (ANALYTICS_DEBUG_LOG) {
 console.info(`[Analytics] IndexedDB recovery succeeded (attempt ${_idbRecoveryAttempts})`);
 }
 }
 } catch {
 if (ANALYTICS_DEBUG_LOG) {
 console.warn(`[Analytics] IndexedDB recovery attempt ${_idbRecoveryAttempts} failed`);
 }
 }
}

// ─── Core Helper ───────────────────────────────────────────────

// Queue events that fire before Firebase is loaded
const _eventQueue: Array<{ type: 'log' | 'props'; args: any[] }> = [];
let _firebaseReady = false;

function flushQueue() {
 if (!_firebaseReady) return;
 while (_eventQueue.length > 0) {
 const event = _eventQueue.shift()!;
 if (event.type === 'log') {
   _doLog(event.args[0], event.args[1], event.args[2]);
 } else {
 _doSetProps(event.args[0]);
 }
 }
}

let configuredTelemetryLocation: string | null = null;

function _doLog(eventName: string, params?: Record<string, any>, onSent?: () => void) {
 try {
 if (_analytics && _logEvent) {
 // Keep SDK-generated engagement events on the current SPA route as well.
 // The initialization default protects the first event before autologin settles.
 const gtag = typeof window === 'undefined' ? undefined : (window as unknown as { gtag?: (...args: unknown[]) => void }).gtag;
 const context = typeof window === 'undefined' ? {} : sanitizeTelemetryProperties({ page_location: window.location.href, page_referrer: typeof document === 'undefined' ? '' : document.referrer });
 const locationKey = JSON.stringify(context);
 if (gtag && locationKey !== configuredTelemetryLocation) {
  try {
   gtag('config', GA4_MEASUREMENT_ID, { ...context, send_page_view: false });
   configuredTelemetryLocation = locationKey;
  } catch { /* A default-context update must not discard the explicit event. */ }
 }
 // Keep the acknowledgement out of the application event object, then add
 // it only at the Firebase→Google tag boundary where the SDK relays the
 // documented processing callback. `logEvent` itself returns void and must
 // not resolve the handoff synchronously.
 const sdkParams = onSent ? { ...(params || {}), event_callback: onSent } : params;
 _logEvent(_analytics, eventName as any, sdkParams);
 }
 } catch (error) {
 // If logEvent failed due to IndexedDB loss, re-queue the event and attempt recovery
 if (isIndexedDbError(error)) {
 _eventQueue.push({ type: 'log', args: [eventName, params, onSent] });
 recoverFromIndexedDbLoss();
 return;
 }
 if (ANALYTICS_DEBUG_LOG) {
 console.warn(`[Analytics] ${eventName}`, params, error);
 }
 }
}

function _doSetProps(properties: Record<string, string | null>) {
 try {
 if (_analytics && _setUserProperties) {
 _setUserProperties(_analytics, properties);
 }
 } catch (error) {
 if (isIndexedDbError(error)) {
 _eventQueue.push({ type: 'props', args: [properties] });
 recoverFromIndexedDbLoss();
 }
 }
}

let lastGa4EventAt: number | null = null;

const logFirebaseOnly = (eventName: string, params?: Record<string, any>) => {
 const onSent = typeof params?.event_callback === 'function' ? params.event_callback as () => void : undefined;
 if (params && 'event_callback' in params) {
  const { event_callback: _eventCallback, ...eventParams } = params;
  params = eventParams;
 }
 // Override GA4's automatic document URL before the asynchronous auth exchange.
 params = sanitizeTelemetryProperties({
  ...(typeof window === 'undefined' ? {} : { page_location: window.location.href, page_referrer: typeof document === 'undefined' ? '' : document.referrer }),
  ...params,
 });
 // Error events from the dev server or the Firebase service domains are not
 // production errors: keep them out of the GA4 property the backlog feeder
 // reads (see ./nonProductionHost).
 if (GA4_ERROR_EVENTS.has(eventName) && isNonProductionTelemetryHost()) return;
 const now = Date.now();
 if (isStalePassiveGa4Event(eventName, lastGa4EventAt, now)) return;
 lastGa4EventAt = now;
 params = neutralizeGa4TrafficParams(params);
 if (_firebaseReady) {
  _doLog(eventName, params, onSent);
 } else {
  _eventQueue.push({ type: 'log', args: [eventName, params, onSent] });
  ensureFirebase().then(() => {
   if (_analytics && _logEvent) {
    _firebaseReady = true;
    flushQueue();
   } else {
    _eventQueue.length = 0;
   }
  });
 }
};

// Keep the historical PostHog stream alive for existing dashboards while new
// measurement contracts can be GA4-only. PostHog is deliberately not used as
// the source of truth for the experiments or revenue analysis.
const logPostHogOnly = (eventName: string, params?: Record<string, any>) => {
 posthogCapture(eventName, params);
};

const L2_USEFUL_ACTION_SESSION_KEY = 'fr_l2_useful_action_v1';
const L2_USEFUL_ACTION_STEPS = new Set(['calculate', 'compare', 'cta_click']);
let l2UsefulActionEmitted = false;
const GA4_MEASUREMENT_ID = import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || 'G-LGJ9LE360F';
const L5_COMPLETED_GA_SESSION_KEY = 'fr_l5_completed_ga_session_v1';

/**
 * Read the current GA4 session instead of treating a browser tab as a GA4
 * session. GA4 can roll a session while a tab remains open, so a tab-scoped
 * flag alone is not safe for an exact per-session outcome.
 */
function readGa4SessionId(): Promise<string | null> {
 if (typeof window === 'undefined') return Promise.resolve(null);
 const gtag = (window as unknown as { gtag?: (...args: unknown[]) => void }).gtag;
 if (typeof gtag !== 'function') return Promise.resolve(null);

 return new Promise((resolve) => {
  let settled = false;
  const finish = (value: unknown) => {
   if (settled) return;
   settled = true;
   resolve(typeof value === 'string' && value.trim() ? value.trim() : null);
  };
  const timeout = window.setTimeout(() => finish(null), 250);
  try {
   gtag('get', GA4_MEASUREMENT_ID, 'session_id', (value: unknown) => {
    window.clearTimeout(timeout);
    finish(value);
   });
  } catch {
   window.clearTimeout(timeout);
   finish(null);
  }
 });
}

function claimL2UsefulAction(): boolean {
 if (l2UsefulActionEmitted) return false;
 try {
  if (sessionStorage.getItem(L2_USEFUL_ACTION_SESSION_KEY) === '1') return false;
  sessionStorage.setItem(L2_USEFUL_ACTION_SESSION_KEY, '1');
 } catch {
  // Private browsing or blocked storage: the module guard still deduplicates
  // repeated events during the current page lifetime.
 }
 l2UsefulActionEmitted = true;
 return true;
}

function isL2UsefulAction(eventName: string, params: Record<string, any>): boolean {
 if (eventName === 'simulation_complete' || eventName === 'generate_lead') return true;
 return eventName === 'funnel_step'
  && params.funnel === 'main_conversion'
  && typeof params.step === 'string'
  && L2_USEFUL_ACTION_STEPS.has(params.step);
}

/**
 * Emit one low-cardinality Firebase/GA4 event for the L2 useful-action
 * denominator. It is deliberately Firebase-only: the PostHog quota policy
 * samples ordinary page/funnel events and cannot be an L2 source of truth.
 */
function maybeEmitL2UsefulAction(eventName: string, params: Record<string, any>): void {
 if (isL2UsefulAction(eventName, params) && claimL2UsefulAction()) {
  logFirebaseOnly(L2_USEFUL_ACTION_EVENT);
 }
}

/** V11, similar offers right after the description: the trial is per page, not per visitor. */
export const JOB_SIMILAR_TOP_EXPERIMENT_ID = 'job_similar_top_v1';
let jobSimilarTopVariant: 'test' | 'control' | null = null;
const JOB_SIMILAR_TOP_EVENTS: ReadonlySet<string> = new Set([
 'job_alert_cta_shown', 'job_alert_cta_click', 'job_alert_cta_skipped', 'job_alert_created',
 'job_match_similar_click', JOB_APPLY_HANDOFF_EVENT,
]);

/** The half of the page on screen, on the GA4 copy only: PostHog takes no part in experiments. */
function withJobSimilarTopVariant(eventName: string, params: Record<string, any>): Record<string, any> {
 return jobSimilarTopVariant && JOB_SIMILAR_TOP_EVENTS.has(eventName)
  ? { ...params, experiment_id: JOB_SIMILAR_TOP_EXPERIMENT_ID, variant: jobSimilarTopVariant }
  : params;
}

const log = (eventName: string, params?: Record<string, any>) => {
 const enrichedParams = enrichEventParams(eventName, params);
 // Mirror to PostHog (fire-and-forget, independent of Firebase)
 if (eventName === 'page_view') {
 const pagePath = enrichedParams.page_path || window.location.pathname;
 posthogCapture('$pageview', {
  ...enrichedParams,
  $current_url: enrichedParams.page_location || window.location.origin + pagePath,
  title: enrichedParams.page_title || document.title,
  emission_id: enrichedParams.emission_id ?? null,
 });
 } else {
 posthogCapture(eventName, enrichedParams);
 }

 logFirebaseOnly(eventName, withJobSimilarTopVariant(eventName, enrichedParams));
 maybeEmitL2UsefulAction(eventName, enrichedParams);
};

/** L5 subset rule: a next action reaches GA4 only inside a session that completed. */
export function shouldSendDecisionMomentToGa4(
 eventName: string,
 gaSessionId: string | null,
 completedGaSessionId: string | null,
): boolean {
 if (eventName !== DECISION_MOMENT_NEXT_ACTION_EVENT) return true;
 return Boolean(gaSessionId) && completedGaSessionId === gaSessionId;
}

export interface DecisionMomentEmitterDeps {
 readGaSessionId: () => Promise<string | null>;
 sendGa4: (eventName: string, params: Record<string, any>) => void;
 sendPostHog: (eventName: string, params: Record<string, any>) => void;
 /** Tab storage for the completed GA4 session; may throw or be missing. */
 storage: () => Pick<Storage, 'getItem' | 'setItem'> | null | undefined;
}

/**
 * Single emission point of the two L5 events. GA4 receives a next action only
 * when the same GA4 session already holds a completion, so the sessions with a
 * next action are by construction a subset of the sessions with a completion:
 * the outcome exporter reads GA4's native per-event `sessions` metric and
 * needs neither a join nor a custom dimension. An unknown GA4 session is
 * fail-closed. PostHog keeps the ungated historical stream. Calls are
 * serialised so a next action clicked right after a completion sees it.
 *
 * The completed session is remembered in memory and in tab storage, so it
 * survives a full-page navigation in the same tab. A completion in one tab
 * followed by a next action in another tab of the same GA4 session is dropped:
 * an undercount, in the fail-closed direction.
 */
export function createDecisionMomentEmitter(deps: DecisionMomentEmitterDeps) {
 let completedGaSessionId: string | null = null;
 let queue: Promise<void> = Promise.resolve();

 const remember = (gaSessionId: string): void => {
  completedGaSessionId = gaSessionId;
  try {
   deps.storage()?.setItem(L5_COMPLETED_GA_SESSION_KEY, gaSessionId);
  } catch {
   // Private browsing or blocked storage: the closure value still covers the
   // current page lifetime.
  }
 };
 const readCompleted = (): string | null => {
  if (completedGaSessionId) return completedGaSessionId;
  try {
   return deps.storage()?.getItem(L5_COMPLETED_GA_SESSION_KEY) ?? null;
  } catch {
   return null;
  }
 };

 return (eventName: string, params: Record<string, any>): Promise<void> => {
  const emit = async () => {
   deps.sendPostHog(eventName, params);
   const gaSessionId = await deps.readGaSessionId();
   if (eventName === DECISION_MOMENT_COMPLETED_EVENT && gaSessionId) remember(gaSessionId);
   if (!shouldSendDecisionMomentToGa4(eventName, gaSessionId, readCompleted())) return;
   deps.sendGa4(eventName, params);
  };
  queue = queue.then(emit).catch(() => undefined);
  return queue;
 };
}

const sendGatedDecisionMoment = createDecisionMomentEmitter({
 readGaSessionId: readGa4SessionId,
 sendGa4: (eventName, params) => logFirebaseOnly(eventName, params),
 sendPostHog: (eventName, params) => posthogCapture(eventName, params),
 storage: () => (typeof sessionStorage === 'undefined' ? null : sessionStorage),
});

const logDecisionMoment = (eventName: string, params: Record<string, any>): Promise<void> =>
 sendGatedDecisionMoment(eventName, enrichEventParams(eventName, params));

const setProps = (properties: Record<string, string | null>) => {
 if (_firebaseReady) {
 _doSetProps(properties);
 } else {
 _eventQueue.push({ type: 'props', args: [properties] });
 ensureFirebase().then(() => {
 if (_analytics && _logEvent) {
 _firebaseReady = true;
 flushQueue();
 } else {
 _eventQueue.length = 0;
 }
 });
 }
};

// ─── Engagement Tracking ────────────────────────────────────────

let sessionStartTime = Date.now();
let currentScreen = '/';
let previousScreen = '';
let lastTrackedPageAt = 0;
let _maxScrollDepth = 0;
let sessionLandingPath = '';
const ATTRIBUTION_KEY = 'ft_attribution_v1';
const ATTRIBUTION_LOGGED_KEY = 'ft_attribution_logged_v1';
const QUALIFIED_JOB_SESSION_KEY = 'ft_job_qualified_session_v1';
let qualifiedJobSessionEmitted = false;

function claimQualifiedJobSession(): 'session_storage' | 'memory_only' | null {
 if (qualifiedJobSessionEmitted) return null;
 let deduplication: 'session_storage' | 'memory_only' = 'memory_only';
 try {
  if (sessionStorage.getItem(QUALIFIED_JOB_SESSION_KEY) === '1') return null;
  sessionStorage.setItem(QUALIFIED_JOB_SESSION_KEY, '1');
  deduplication = 'session_storage';
 } catch {
  // Private browsing or blocked storage: the module-level guard still avoids
  // duplicate route emissions during the current page lifetime.
 }
 qualifiedJobSessionEmitted = true;
 return deduplication;
}

const getEngagementTime = () => Math.round((Date.now() - sessionStartTime) / 1000);

type AttributionContext = {
 source: string;
 medium: string;
 campaign: string;
 term: string;
 content: string;
 referrer_host: string;
 landing_path: string;
 click_id: string;
};

const truncate = (v: string, max = 120): string => v.slice(0, max);

/** Keep session attribution useful for joins without retaining query strings. */
function normalizeAnalyticsPath(input: string): string {
 try {
  const base = typeof window !== 'undefined' ? window.location.origin : 'https://frontaliereticino.ch';
  return new URL(input || '/', base).pathname || '/';
 } catch {
  return String(input || '/').split(/[?#]/, 1)[0] || '/';
 }
}

/** Low-cardinality event-section fields used to compare SEO templates and ad
 * placements in GA4. The static event shell exposes the exact lifecycle
 * (`active`, `past`, `overflow`) so a past-event bridge can never be confused
 * with a live detail page. The fallback keeps SPA/SSR transitions observable
 * even before the static shell has been swapped into the DOM. */
function eventPageTelemetry(path: string, pageContext: ReturnType<typeof deriveAnalyticsPageContext>): Record<string, string> {
 if (pageContext.contentGroup !== 'events') return {};

 let pageType = pageContext.pageTemplate;
 let lifecycle = pageContext.pageTemplate === 'events_overflow'
  ? 'overflow'
  : pageContext.pageTemplate === 'event_detail'
   ? 'unknown'
   : 'active';

 if (typeof document !== 'undefined') {
  const targetPath = normalizeAnalyticsPath(path);
  const markers = document.querySelectorAll<HTMLElement>('[data-events-page][data-events-path]');
  for (const marker of markers) {
   if (normalizeAnalyticsPath(marker.dataset.eventsPath || '') !== targetPath) continue;
   pageType = marker.dataset.eventsPage || pageType;
   lifecycle = marker.dataset.eventsLifecycle || lifecycle;
   break;
  }
 }

 return { event_page_type: pageType, event_lifecycle: lifecycle };
}

function readStoredAttribution(): AttributionContext | null {
 try {
  const raw = sessionStorage.getItem(ATTRIBUTION_KEY);
  if (!raw) return null;
  const parsed = JSON.parse(raw) as AttributionContext;
  return {
   ...parsed,
   landing_path: normalizeAnalyticsPath(parsed.landing_path),
  };
 } catch {
  return null;
 }
}

/**
 * Attach the stable page/landing context to every event. This makes weekly
 * reports joinable even when the event itself is emitted by a nested widget.
 * The explicit event fields still win, so existing callers keep their intent.
 */
function enrichEventParams(eventName: string, params?: Record<string, any>): Record<string, any> {
 const eventPath = typeof params?.page_path === 'string' && params.page_path
  ? params.page_path
  : currentScreen !== '/' || typeof window === 'undefined' || window.location.pathname === '/'
   ? currentScreen
   : window.location.pathname;
 const pageContext = deriveAnalyticsPageContext(eventPath);
 const storedAttribution = readStoredAttribution();
 const landingPath = sessionLandingPath
  || storedAttribution?.landing_path
  || normalizeAnalyticsPath(typeof window !== 'undefined' ? window.location.pathname : '/');
 // `chatbot_question` has an explicit privacy contract: its payload is only
 // the closed question schema plus numeric measurements. Do not add the
 // otherwise-global opaque event identity to that contract.
 const { emission_id: explicitEmissionId, ...eventParams } = params || {};
 const emissionId = eventName === 'chatbot_question'
  ? undefined
  : explicitEmissionId === undefined
   ? createAnalyticsEmissionIdSource()
   : explicitEmissionId;

 return sanitizeTelemetryProperties({
  page_path: eventPath,
  page_template: pageContext.pageTemplate,
  content_group: pageContext.contentGroup,
  site_section: pageContext.siteSection,
  content_locale: pageContext.contentLocale,
  route_family: pageContext.routeFamily,
  ...eventPageTelemetry(eventPath, pageContext),
  landing_path: landingPath,
  ...eventParams,
  ...(emissionId === undefined ? {} : { emission_id: emissionId }),
 });
}

/**
 * The static gtag bootstrap fires before React hydrates so a fast bounce still
 * has a page_view. Consume its identity exactly once when the matching SPA
 * page_view arrives; a route mismatch is discarded instead of joining two
 * different pages by accident.
 */
function consumeStaticGtagPageViewEmissionId(path: string): string | undefined {
 if (typeof window === 'undefined') return undefined;
 const w = window as unknown as Record<string, unknown>;
 const emissionId = typeof w.__GTAG_PAGE_VIEW_EMISSION_ID__ === 'string'
  ? w.__GTAG_PAGE_VIEW_EMISSION_ID__
  : undefined;
 const staticPath = typeof w.__GTAG_PAGE_VIEW_PATH__ === 'string'
  ? w.__GTAG_PAGE_VIEW_PATH__
  : undefined;
 delete w.__GTAG_PAGE_VIEW_EMISSION_ID__;
 delete w.__GTAG_PAGE_VIEW_PATH__;
 if (!emissionId || !staticPath) return undefined;
 return normalizeAnalyticsPath(staticPath) === normalizeAnalyticsPath(path) ? emissionId : undefined;
}

// ─── Error Tracking Helpers ────────────────────────────────────

/** Session-level error counter for detecting cascading failures */
let sessionErrorCount = 0;

/**
 * Decode React production "Minified React error" messages into human-readable form.
 * React 18/19 production builds replace error messages with codes like:
 * "Minified React error #31; visit https://react.dev/errors/31 for the full message..."
 * This map covers the most common production errors.
 */
const REACT_ERROR_CODES: Record<number, string> = {
 31: 'Objects are not valid as a React child',
 130: 'Element type is invalid: expected a string or class/function but got undefined/null',
 152: 'Nothing was returned from render',
 185: 'Maximum update depth exceeded (infinite re-render loop)',
 286: 'Component suspended while the fallback boundary was already showing',
 310: 'Rendered more hooks than during the previous render',
 321: 'useContext requires a valid React context (got undefined)',
 362: 'Hooks can only be called inside the body of a function component',
 394: 'Cannot call a class as a function',
 418: 'Hydration failed because the server-rendered HTML didn\'t match the client',
 421: 'This Suspense boundary received an update before it finished hydrating',
 422: 'Server-rendered HTML was replaced by client rendering',
 423: 'Text content mismatch between server and client',
 425: 'Entire root switched to client rendering (hydration bail-out)',
 426: 'Switched to client rendering because the server-rendered HTML was replaced',
};

/**
 * Decode a React minified error message into a human-readable version.
 * Input: "Minified React error #310; visit https://react.dev/errors/310 for the full message..."
 * Output: "React#310: Cannot update a component from inside the function body of a different component"
 * If not a React error, returns the original message unchanged.
 */
export function decodeReactError(message: string): string {
 if (!message) return message;
 const match = message.match(/Minified React error #(\d+)/);
 if (!match) return message;
 const code = parseInt(match[1], 10);
 const decoded = REACT_ERROR_CODES[code];
 return decoded
 ? `React#${code}: ${decoded}`
 : `React#${code}: (unknown — see https://react.dev/errors/${code})`;
}

/**
 * Extract meaningful app frames from a (potentially minified) stack trace.
 * Filters out node_modules, browser internals, webpack, and chunk loader frames.
 * Returns the first 3 relevant frames as "file:line:col → ..." (max 200 chars).
 */
export function extractAppFrames(stack: string): string {
 if (!stack) return '';
 const lines = stack.split('\n');
 const appFrames: string[] = [];

 // Patterns that identify our source code in the stack
 const appPatterns = [/src\//, /components\//, /services\//, /\/assets\//, /frontaliereticino\.ch/];
 // Patterns to exclude (third-party, browser internals)
 const excludePatterns = [/node_modules/, /webpack/, /chunk-[A-Za-z0-9]+\.js/, /<anonymous>/, /^Error/, /native code/];

 for (const line of lines) {
 const trimmed = line.trim();
 if (!trimmed.startsWith('at ') && !trimmed.match(/^\w+@/)) continue;
 if (excludePatterns.some(p => p.test(trimmed))) continue;
 if (!appPatterns.some(p => p.test(trimmed))) continue;

 // Extract file:line:col from formats like:
 // at functionName (file.ts:10:5)
 // at file.ts:10:5
 // functionName@file.ts:10:5
 const match = trimmed.match(/(?:at\s+)?(?:.*?\s+\()?([^()]+?):(\d+):(\d+)\)?$/);
 if (match) {
 const file = match[1].replace(/^.*\//, ''); // basename only
 appFrames.push(`${file}:${match[2]}:${match[3]}`);
 }
 if (appFrames.length >= 3) break;
 }

 return appFrames.join(' → ').slice(0, 200);
}

/**
 * Lightweight browser name + version extraction from user agent string.
 * Returns e.g. "Chrome/125", "Safari/17.5", "Firefox/126", "Edge/125".
 * No external dependency — just regex matching on the most common browsers.
 */
export function parseBrowserInfo(ua: string): string {
 if (!ua) return 'unknown';
 // Order matters: check specific browsers before generic ones
 const patterns: [RegExp, string][] = [
 [/EdgA?\/(\d+[\d.]*)/, 'Edge'],
 [/OPR\/(\d+[\d.]*)/, 'Opera'],
 [/SamsungBrowser\/(\d+[\d.]*)/, 'Samsung'],
 [/UCBrowser\/(\d+[\d.]*)/, 'UCBrowser'],
 [/CriOS\/(\d+[\d.]*)/, 'Chrome-iOS'],
 [/FxiOS\/(\d+[\d.]*)/, 'Firefox-iOS'],
 [/Chrome\/(\d+[\d.]*)/, 'Chrome'],
 [/Firefox\/(\d+[\d.]*)/, 'Firefox'],
 [/Version\/(\d+[\d.]*).*Safari/, 'Safari'],
 [/MSIE\s(\d+[\d.]*)/, 'IE'],
 [/Trident.*rv:(\d+[\d.]*)/, 'IE'],
 ];
 for (const [re, name] of patterns) {
 const m = ua.match(re);
 if (m) return `${name}/${m[1]}`;
 }
 return 'other';
}

// ── Calculator funnel entry detection ────────────────────────────────────────
//
// Phase 1 diagnosis (data/recovery-2026-05-18/calc-funnel.md) showed the
// "entry → input_start" funnel was tracking-broken: 51 entries vs 6 input_start
// vs 183 calculate (more calcs than entries — impossible). Root cause: the
// generic session-init `entry` emitter fired once per session regardless of
// landing page, while users landing on SEO calc variants
// (e.g. /calcola-stipendio/nuovi-frontalieri-oltre-20-km, /verifica-congedo-parentale,
// /calcola-stipendio/stipendio-netto-80000-chf) emitted input_start/calculate
// but never the calculator-scoped `entry`.
//
// `CALC_ROUTE_REGEX` matches every slug family that mounts the calculator.
// Locale roots (/, /en/, /de/, /fr/) are handled separately because the
// router canonicalizes the default calculator tab to those homepage URLs.
// `fireCalcEntryIfNeeded` emits `funnel_step:entry` with `funnel: 'calculator'`
// once per session when the user first reaches any calc URL.
export const CALC_ROUTE_REGEX =
 /^\/(?:[a-z]{2}\/)?(?:calcola-stipendio|calculate-salary|gehalt-berechnen|calculer-salaire|verifica-congedo-parentale|estimate-parental-leave|elternzeit-simulieren|simuler-conge-parental|calcola-previdenza|calculate-retirement|rente-berechnen|calculer-pension|simula-busta-paga|estimate-payslip|lohnabrechnung-simulieren|simuler-fiche-de-paie)(?:\/|$)/;

const CALC_ENTRY_SESSION_KEY = 'fr_calc_entry_fired';
const CALC_HOME_PATH_REGEX = /^\/(?:en|de|fr)\/?$/;

function isCalculatorEntryPath(pathOnly: string): boolean {
 return pathOnly === '/' || CALC_HOME_PATH_REGEX.test(pathOnly) || CALC_ROUTE_REGEX.test(pathOnly);
}

/**
 * Emit `funnel_step:entry` with `funnel: 'calculator'` once per session when
 * the user first lands on (or navigates to) any calculator URL — including
 * SEO variants and static-overlay landings.
 *
 * Idempotent via `sessionStorage`. Safe to call on every route change.
 */
export function fireCalcEntryIfNeeded(path: string): void {
 if (typeof path !== 'string' || !path) return;
 // Strip query + hash so /calcola-stipendio/?tipo=NEW matches the regex.
 const pathOnly = path.split('#')[0].split('?')[0] || '/';
 if (!isCalculatorEntryPath(pathOnly)) return;
 try {
 if (sessionStorage.getItem(CALC_ENTRY_SESSION_KEY) === '1') return;
 sessionStorage.setItem(CALC_ENTRY_SESSION_KEY, '1');
 } catch {
 // Private mode / storage disabled — fire anyway, dedup gives best-effort.
 }
 Analytics.trackFunnelStep('entry', {
 funnel: 'calculator',
 landing_path: pathOnly,
 source: typeof document !== 'undefined' && document.referrer ? 'referral' : 'direct',
 });
}

/**
 * Get Microsoft Clarity session ID for cross-referencing with session replays.
 * Returns null if Clarity isn't loaded or the API isn't available.
 */
function getClaritySessionId(): string | null {
 try {
 const c = (window as any).clarity;
 if (typeof c !== 'function') return null;
 // Clarity v0.7+ exposes session ID via the 'get' command
 const result = c('get', 'id');
 if (typeof result === 'string' && result.length > 0) return result;
 } catch { /* Clarity not available */ }
 return null;
}

/**
 * Derive the active section/tab from the current URL path.
 * Returns a human-readable section name (e.g. "calculator", "job-board", "guide/permits").
 */
function deriveActiveSection(): string {
 try {
 const path = window.location.pathname;
 // Remove locale prefix (e.g. /en/, /de/, /fr/)
 const stripped = path.replace(/^\/(en|de|fr)\//, '/');
 // Take first 2 meaningful path segments
 const segments = stripped.split('/').filter(Boolean).slice(0, 2);
 return segments.join('/') || 'home';
 } catch {
 return 'unknown';
 }
}

/**
 * Redact personal data out of a chatbot question before it leaves the browser.
 *
 * This used to strip only email, URL and phone — so a question carrying a real
 * name, date of birth and street address went to GA4 and PostHog in clear
 * (#5196). The rules now live in `services/privacy/redactPii.ts`, in their own
 * module, because they are not analytics logic: any other sink that ever
 * handles user-authored text needs the same treatment, and a copy-paste of
 * three regexes is how this class of bug spreads.
 *
 * Truncation happens AFTER redaction, never before: truncating first can cut a
 * street address in half and ship the half that is still identifying.
 */
function sanitizeChatbotQuestion(raw: string): { text: string; kinds: string[] } {
 const { text, kinds } = redactPersonalData(raw);
 return { text: truncate(text, 180), kinds };
}

function detectOrganicMedium(host: string): string {
 if (!host) return 'direct';
 const h = host.toLowerCase();
 // Filter self-referrals: treat our own domain and localhost as direct traffic
 if (h.includes('frontaliereticino.ch') || h === 'localhost' || h.startsWith('127.0.0.') || h.startsWith('192.168.')) return 'direct';
 if (h.includes('google.') || h.includes('bing.') || h.includes('duckduckgo.') || h.includes('yahoo.')) return 'organic';
 if (h.includes('facebook.') || h.includes('instagram.') || h.includes('t.co') || h.includes('twitter.') || h.includes('linkedin.')) return 'social';
 if (h.includes('reddit.') || h.includes('threads.')) return 'social';
 if (h.includes('chat.openai.') || h.includes('chatgpt.')) return 'ai';
 return 'referral';
}

function captureAttribution(): AttributionContext {
 const params = new URLSearchParams(window.location.search);
 const clickId = params.get('gclid')
 || params.get('fbclid')
 || params.get('msclkid')
 || params.get('ttclid')
 || params.get('wbraid')
 || params.get('gbraid')
 || '';

 const refHost = (() => {
 try {
 if (!document.referrer) return '';
 const host = new URL(document.referrer).hostname;
 // Filter self-referrals
 if (host.includes('frontaliereticino.ch') || host === 'localhost' || host.startsWith('127.0.0.') || host.startsWith('192.168.')) return '';
 return host;
 } catch { return ''; }
 })();

 const incoming: AttributionContext = {
 source: truncate(params.get('utm_source') || (refHost || 'direct'), 60),
 medium: truncate(params.get('utm_medium') || detectOrganicMedium(refHost), 40),
 campaign: truncate(params.get('utm_campaign') || '(none)', 80),
 term: truncate(params.get('utm_term') || '(none)', 80),
 content: truncate(params.get('utm_content') || '(none)', 80),
 referrer_host: truncate(refHost || 'direct', 80),
 landing_path: normalizeAnalyticsPath(window.location.pathname),
 click_id: truncate(clickId || '(none)', 120),
 };

 try {
 const hasUtm = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']
 .some((k) => params.has(k));
 const hasClickId = Boolean(clickId);
 if (hasUtm || hasClickId) {
 sessionStorage.setItem(ATTRIBUTION_KEY, JSON.stringify(incoming));
 return incoming;
 }
 const raw = sessionStorage.getItem(ATTRIBUTION_KEY);
 if (raw) return JSON.parse(raw) as AttributionContext;
 } catch {
 // ignore storage issues
 }
 return incoming;
}

function getElementLabel(el: Element): string {
 const explicit = el.getAttribute('data-analytics-label');
 if (explicit) return truncate(explicit, 100);
 const aria = el.getAttribute('aria-label');
 if (aria) return truncate(aria, 100);
 const title = el.getAttribute('title');
 if (title) return truncate(title, 100);
 const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
 return truncate(text || 'unknown', 100);
}

function bindGlobalInteractionTracking() {
 // Throttle cta_click to max 1 event per 500ms to prevent event flooding
 let lastCtaAt = 0;
 const CTA_THROTTLE_MS = 500;

 const onClick = (event: Event) => {
 const now = Date.now();
 if (now - lastCtaAt < CTA_THROTTLE_MS) return;
 const target = event.target as HTMLElement | null;
 if (!target) return;
 // Includes native form controls (select/input/textarea) and the <summary>
 // disclosure element — all fully interactive without needing role="button".
 // Widened per issue #4304: a live PostHog query showed these were the
 // single largest source of custom dead_click false positives (a marital-
 // status <select> alone accounted for ~474 of ~2,747 events/30d — opening
 // a native dropdown is never a dead click).
 const actionable = target.closest(
 'a,button,[role="button"],input[type="submit"],select,input,textarea,summary'
 ) as HTMLElement | null;

 // Dead-click detection: user clicked on a non-interactive element
 // that visually looks clickable (has pointer cursor, card-like styling, etc.)
 if (!actionable) {
 // getComputedStyle + a GA4/PostHog event: after the tap is painted.
 runAfterNextPaint(() => detectDeadClick(target));
 return;
 }

 const tag = actionable.tagName.toLowerCase();
 // Native form controls are interactive (never dead clicks) but are NOT
 // CTAs: logging them would flood cta_click with form-field noise and the
 // 500ms throttle would then swallow genuine CTA clicks right after a
 // field interaction (review PR #4324). Early-return, no event either way.
 if (
 tag === 'select' ||
 tag === 'textarea' ||
 tag === 'summary' ||
 (tag === 'input' && (actionable as HTMLInputElement).type !== 'submit')
 ) {
 return;
 }
 lastCtaAt = now;
 // What the visitor clicked is read NOW (the element's label and the URL can
 // change with the re-render this click causes); sending it waits until the
 // tap has been painted — see services/afterNextPaint.ts for the INP cost.
 const href = actionable instanceof HTMLAnchorElement ? actionable.href : '';
 const internal = href ? href.startsWith(window.location.origin) : false;
 const label = getElementLabel(actionable);
 const pathname = window.location.pathname;
 const pagePath = `${pathname}${window.location.search}`;
 const elementId = actionable.id || '(none)';
 runAfterNextPaint(() => {
 const pageCtx = deriveAnalyticsPageContext(pathname);
 log('cta_click', {
 page_path: truncate(pagePath, 180),
 page_template: pageCtx.pageTemplate,
 content_group: pageCtx.contentGroup,
 element_tag: tag,
 element_id: truncate(elementId, 80),
 element_label: label,
 target_type: href ? (internal ? 'internal_link' : 'external_link') : 'ui_action',
 link_host: href ? truncate((() => { try { return new URL(href).hostname; } catch { return ''; } })() || '(none)', 80) : '(none)',
 });
 // Bridge to Clarity
 tagClarity('cta', `${tag}_${truncate(label, 30)}`);
 });
 };

 const onSubmit = (event: Event) => {
 const form = event.target as HTMLFormElement | null;
 if (!form || form.tagName.toLowerCase() !== 'form') return;
 log('form_submit', {
 page_path: truncate(`${window.location.pathname}${window.location.search}`, 180),
 form_id: truncate(form.id || '(none)', 80),
 form_name: truncate(form.getAttribute('name') || '(none)', 80),
 input_count: form.querySelectorAll('input,select,textarea').length,
 });
 };

 document.addEventListener('click', onClick, true);
 document.addEventListener('submit', onSubmit, true);
}

// ─── Employer acquisition funnel (issue #4448) ──────────────────
// Static SSG pages emit anchors with `data-employer-cta="<surface>"` (see
// build-plugins/shared/employerCtaBlock.ts); the SPA footer CTA carries the
// same attribute. One document-level hook covers both worlds (the static
// content and the hydrated SPA share the document): a click fires
// `employer_cta_click`, the first 50%-viewport entry fires `employer_cta_view`
// once per surface per pageload. Properties are surface + locale only — no PII.
function employerCtaLocale(): string {
 const m = window.location.pathname.match(/^\/(en|de|fr)(\/|$)/);
 return m ? m[1] : 'it';
}

function bindEmployerCtaFunnelTracking(): void {
 const observed = new WeakSet<Element>();
 const viewedSurfaces = new Set<string>();

 const io = typeof IntersectionObserver !== 'undefined'
 ? new IntersectionObserver((entries) => {
 for (const entry of entries) {
 if (!entry.isIntersecting) continue;
 io?.unobserve(entry.target);
 const surface = entry.target.getAttribute('data-employer-cta') || 'unknown';
 if (viewedSurfaces.has(surface)) continue;
 viewedSurfaces.add(surface);
 log('employer_cta_view', { surface, locale: employerCtaLocale() });
 }
 }, { threshold: 0.5 })
 : null;

 const scan = () => {
 document.querySelectorAll('[data-employer-cta]').forEach((el) => {
 if (observed.has(el)) return;
 observed.add(el);
 io?.observe(el);
 });
 };
 scan();

 // The SPA mounts/unmounts the footer CTA on route changes; debounce the
 // re-scan so the childList observer stays cheap on render-heavy pages.
 if (typeof MutationObserver !== 'undefined' && document.body) {
 let scanScheduled = false;
 new MutationObserver(() => {
 if (scanScheduled) return;
 scanScheduled = true;
 window.setTimeout(() => { scanScheduled = false; scan(); }, 500);
 }).observe(document.body, { childList: true, subtree: true });
 }

 document.addEventListener('click', (event) => {
 const target = event.target as HTMLElement | null;
 const el = target?.closest?.('[data-employer-cta]');
 if (!el) return;
 log('employer_cta_click', {
 surface: el.getAttribute('data-employer-cta') || 'unknown',
 locale: employerCtaLocale(),
 });
 }, true);
}

// Dead-click detection: clicks on elements that look interactive but aren't.
// Throttled to max 3 per page to avoid noise.
let _deadClickCount = 0;
function detectDeadClick(target: HTMLElement): void {
 if (_deadClickCount >= 3) return;
 // Exclude clicks inside known third-party-injected UI we don't own the
 // markup or interactivity of: Google Funding Choices' consent-CMP widget
 // (`fc-*` class namespace) and Google Translate's automatic-translation
 // wrapper spans (`google-anno-*`, injected around already-instrumented
 // first-party elements when a user enables page translation — sometimes
 // breaking the DOM ancestor chain the click handler above relies on).
 // Confirmed via live PostHog query (#4304): span.fc-slider-el alone
 // accounted for ~110 of ~2,747 custom dead_click events/30d.
 if (target.closest('[class*="fc-"]') || target.closest('[class^="google-anno"],[class*=" google-anno"]')) return;
 // Check if the element has pointer cursor or card-like appearance
 const style = window.getComputedStyle(target);
 const looksClickable = style.cursor === 'pointer'
 || target.classList.contains('cursor-pointer')
 || target.closest('[class*="card"]') !== null
 || target.closest('[class*="banner"]') !== null;
 if (!looksClickable) return;
 _deadClickCount++;
 const pageCtx = deriveAnalyticsPageContext(window.location.pathname);
 log('dead_click', {
 page_path: truncate(`${window.location.pathname}`, 180),
 page_template: pageCtx.pageTemplate,
 element_tag: target.tagName.toLowerCase(),
 element_text: truncate((target.textContent || '').trim(), 50),
 element_classes: truncate(typeof target.className === 'string' ? target.className : '', 80),
 cursor_style: style.cursor,
 });
 tagClarity('dead_click', `${target.tagName.toLowerCase()}_${pageCtx.pageTemplate}`);
}

// ─── Main Analytics Object ──────────────────────────────────────

export const Analytics = {
 isInitialized: false,

 /**
 * Inizializza Analytics e imposta user properties base
 */
 init: () => {
 if (Analytics.isInitialized) return;
 
 Analytics.isInitialized = true;
 sessionStartTime = Date.now();
 
 // User properties automatiche
 setProps({
 app_version: '2.0',
 platform: 'web',
 locale: navigator.language || 'it-IT',
 });
 const attribution = captureAttribution();
 sessionLandingPath = normalizeAnalyticsPath(attribution.landing_path);
 setProps({
 traffic_source: attribution.source || 'direct',
 traffic_medium: attribution.medium || 'direct',
 traffic_campaign: attribution.campaign || '(none)',
 });
 try {
 if (!sessionStorage.getItem(ATTRIBUTION_LOGGED_KEY)) {
 log('traffic_attribution', attribution);
 sessionStorage.setItem(ATTRIBUTION_LOGGED_KEY, '1');
 }
 } catch {
 log('traffic_attribution', attribution);
 }
 bindGlobalInteractionTracking();
 bindEmployerCtaFunnelTracking();

 // Scroll depth tracking — uses module-level _maxScrollDepth
 // which is reset on each trackPageView() call for correct per-page tracking
 const onScroll = () => {
 const docHeight = document.documentElement.scrollHeight - window.innerHeight;
 if (docHeight <= 0) return;
 const scrollPercent = Math.round((window.scrollY / docHeight) * 100);
 // Quarters, once each per page: a scroll event rarely lands on the exact
 // value, and one jump can cross several of them.
 for (const threshold of [25, 50, 75, 100]) {
 if (scrollPercent >= threshold && threshold > _maxScrollDepth) {
 _maxScrollDepth = threshold;
 const pageCtx = deriveAnalyticsPageContext(currentScreen);
 const isMobile = (window.innerWidth || screen.width) < 768 && ('ontouchstart' in window || navigator.maxTouchPoints > 0);
 log('scroll_depth', {
 percent_scrolled: _maxScrollDepth,
 page_path: currentScreen,
 page_template: pageCtx.pageTemplate,
 content_group: pageCtx.contentGroup,
 device_type: isMobile ? 'mobile' : 'desktop',
 screen_width: window.innerWidth || 0,
 doc_height: document.documentElement.scrollHeight,
 });
 // Bridge to Clarity — tag session with scroll milestone
 tagClarity('scroll', `${_maxScrollDepth}pct_${pageCtx.pageTemplate}`);
 }
 }
 };
 window.addEventListener('scroll', onScroll, { passive: true });

 // Session end tracking (pagehide keeps bfcache eligible)
 window.addEventListener('pagehide', () => {
 log('session_end', {
 engagement_time_sec: getEngagementTime(),
 page_path: currentScreen,
 });
 });

 console.log('✅ Firebase Analytics initialized');
 },

 // ─── GA4 Recommended Events ─────────────────────────────────

 /**
 * page_view — GA4 recommended event for web page navigation.
 * Fires ONLY page_view (not screen_view — that's for mobile apps).
 * Attribution is captured once per session via traffic_attribution,
 * not repeated on every page_view to keep events clean.
 *
 * BOUNCE CAPTURE: Static HTML pages include a lightweight gtag.js snippet
 * that fires page_view immediately on load (to capture sessions that bounce
 * before React hydrates). Firebase also fires page_view unconditionally so
 * that sessions where gtag.js is blocked (ad blockers, ~30-40% of users)
 * still have a page_view with correct page_location in GA4.
 * When both producers run, they carry one shared emission identity and the
 * D18 builder can collapse them without suppressing the fallback producer.
 */
 trackPageView: (
 path: string,
 title?: string,
 identity?: AnalyticsPageViewIdentity | null,
 // Omitted (`undefined`) means this call is a new act and must coin its own
 // id. `string` is an explicit id for a retry of the same act. `null` means
 // the caller could not determine an id, so this boundary coins a fresh one;
 // a runtime page_view must never be emitted without an identity.
 emissionId?: string | null,
 ) => {
 const staticPageViewEmissionId = consumeStaticGtagPageViewEmissionId(path);
 // Both fallback branches below must resolve to one identity for this act.
 // The local memo keeps the generated fallback stable, while the static
 // bootstrap identity remains authoritative when it is available.
 let generatedPageViewEmissionId: string | undefined;
 const createAnalyticsEmissionId = (): string => {
  if (staticPageViewEmissionId) return staticPageViewEmissionId;
  generatedPageViewEmissionId ??= createAnalyticsEmissionIdSource();
  return generatedPageViewEmissionId;
 };
 const pageViewEmissionId = emissionId === undefined ? createAnalyticsEmissionId() : emissionId;
 const requestedPageViewEmissionId = typeof pageViewEmissionId === 'string' && pageViewEmissionId.trim().length > 0
  ? pageViewEmissionId
  : undefined;
 const resolvedPageViewEmissionId = emissionId === undefined
  ? staticPageViewEmissionId || pageViewEmissionId
  : requestedPageViewEmissionId || createAnalyticsEmissionId();
 const now = Date.now();
 // Calculate time spent on previous page (for pagesPerSession accuracy)
 const timeOnPrevPage = previousScreen ? now - lastTrackedPageAt : 0;
 lastTrackedPageAt = now;
 previousScreen = currentScreen;
 currentScreen = path;
 _maxScrollDepth = 0; // Reset scroll tracking for new page
 const pageContext = deriveAnalyticsPageContext(path);
 log('page_view', {
  page_path: path,
  page_title: title || document.title || path,
  page_location: window.location.origin + path,
 previous_page: previousScreen || '(none)',
 page_template: pageContext.pageTemplate,
 content_group: pageContext.contentGroup,
 site_section: pageContext.siteSection,
  content_locale: pageContext.contentLocale,
  route_family: pageContext.routeFamily,
  ...eventPageTelemetry(path, pageContext),
  engagement_time_msec: timeOnPrevPage > 0 ? Math.min(timeOnPrevPage, 3600000) : undefined,
 emission_id: resolvedPageViewEmissionId,
 ...buildPageViewAttributionParams(path, identity),
 });
 if (pageContext.pageTemplate === 'job_detail') {
  Analytics.trackQualifiedJobSession(identity);
 }
 // Bridge: tag Clarity session with page template for filtering
 tagClarity('page_template', pageContext.pageTemplate);
 tagClarity('content_group', pageContext.contentGroup);
 // Reset dead-click counter for new page
 _deadClickCount = 0;
 return resolvedPageViewEmissionId;
 },

 /** GA4-only view event for the assisted-application service landing page. */
 trackApplicationConciergeView: () => {
  const pagePath = typeof window !== 'undefined'
   ? (() => {
     const params = new URLSearchParams(window.location.search);
     for (const key of ['ac', 'ne', 'at', 'authToken', 'auth_token', 'newsletter_email', 'newsletter_autologin', 'subscriber_key', 'email', 'token']) params.delete(key);
     const query = params.toString();
     return `${window.location.pathname}${query ? `?${query}` : ''}`;
    })()
   : APPLICATION_CONCIERGE_PATH;
  logFirebaseOnly('application_concierge_view', {
   page_path: pagePath,
   page_template: 'application_concierge',
   content_group: 'jobs',
   service_duration_days: 30,
   position_limit: 10,
   price_eur: 39.99,
   price_eur_cents: 3999,
  });
 },

 /**
  * GA4-only click event for every attempt to open the checkout.
  * Firebase relays event_callback unchanged to gtag, which invokes it after
  * event processing. The returned timestamp stays local and is not a network
  * receipt. logEvent returning void is not that acknowledgement.
  * Control parameter reference: https://developers.google.com/tag-platform/gtagjs/reference/parameters
  */
 trackApplicationConciergeCheckoutClick: () => {
  const pagePath = typeof window !== 'undefined'
   ? (() => {
     const params = new URLSearchParams(window.location.search);
     for (const key of ['ac', 'ne', 'at', 'authToken', 'auth_token', 'newsletter_email', 'newsletter_autologin', 'subscriber_key', 'email', 'token']) params.delete(key);
     const query = params.toString();
     return `${window.location.pathname}${query ? `?${query}` : ''}`;
    })()
   : APPLICATION_CONCIERGE_PATH;
  return new Promise<{ processedAtMs: number }>((resolve) => logFirebaseOnly('application_concierge_checkout_click', {
   page_path: pagePath,
   page_template: 'application_concierge',
   content_group: 'jobs',
   cta_id: 'application_concierge.start_checkout',
   service_duration_days: 30,
   position_limit: 10,
   price_eur: 39.99,
   price_eur_cents: 3999,
   event_callback: () => resolve({ processedAtMs: Date.now() }),
  }));
 },

 /** Automatic recovery uses the same gtag processing acknowledgement as clicks. */
 trackApplicationConciergeCheckoutResume: () => {
  const pagePath = typeof window !== 'undefined'
   ? (() => {
     const params = new URLSearchParams(window.location.search);
     for (const key of ['ac', 'ne', 'at', 'authToken', 'auth_token', 'newsletter_email', 'newsletter_autologin', 'subscriber_key', 'email', 'token']) params.delete(key);
     const query = params.toString();
     return `${window.location.pathname}${query ? `?${query}` : ''}`;
    })()
   : APPLICATION_CONCIERGE_PATH;
  return new Promise<{ processedAtMs: number }>((resolve) => logFirebaseOnly('application_concierge_checkout_resume', {
   page_path: pagePath,
   page_template: 'application_concierge',
   content_group: 'jobs',
   cta_id: 'application_concierge.resume_payment',
   service_duration_days: 30,
   position_limit: 10,
   price_eur: 39.99,
   price_eur_cents: 3999,
   event_callback: () => resolve({ processedAtMs: Date.now() }),
  }));
 },

 /** A visible referral CTA; Firebase is the unsampled source of truth. */
 trackAffiliateImpression: (partnerId: string, context: string, attribution: AffiliateTelemetry = {}) => {
  logFirebaseOnly('affiliate_impression', affiliateTelemetry(partnerId, context, attribution));
 },

 /** Consent message shown again after a refusal, and how it ended. GA4 only. */
 trackAdsConsentReprompt: (outcome: 'shown' | 'accepted' | 'refused' | 'dismissed', consentState: 'granted' | 'denied') => {
  logFirebaseOnly('ads_consent_reprompt', { action: outcome, consent_state: consentState });
 },

 /** Affiliate click retains the historical stream and the canonical network reference. */
 trackAffiliateClick: (partnerId: string, context: string, attribution: AffiliateTelemetry = {}) => {
  log('affiliate_click', affiliateTelemetry(partnerId, context, attribution));
 },

 /** Bounded G4 affiliate experiment exposure; contains only categorical ids. */
 trackAffiliateExperimentExposure: (
  context: string,
  attribution: {
   surface?: string;
   campaign?: string;
   variant?: string;
  } = {},
 ) => {
  log('affiliate_experiment_exposure', {
   context: safeAffiliateToken(context, 'unknown'),
   surface: safeAffiliateToken(attribution.surface, 'web'),
   campaign: safeAffiliateToken(attribution.campaign, 'affiliate'),
   variant: safeAffiliateToken(attribution.variant, 'control'),
  });
 },

 /**
 * select_content — evento raccomandato GA4
 */
 trackSelectContent: (contentType: string, itemId: string) => {
 log('select_content', {
 content_type: contentType,
 item_id: itemId,
 });
 },

 /**
 * share — evento raccomandato GA4
 */
 trackShare: (method: string, contentType: string, itemId?: string) => {
 log('share', {
 method,
 content_type: contentType,
 item_id: itemId,
 });
 },

 /**
 * search — evento raccomandato GA4
 */
 trackSearch: (
 searchTerm: string,
 options: {
 resultsCount?: number;
 searchSource?: string;
 } = {}
 ) => {
 const pageContext = deriveAnalyticsPageContext(`${window.location.pathname}${window.location.search}`);
 // Same class as the chatbot question (#5196): user-authored free text on its
 // way to two third-party analytics products. The capitalised-name heuristic is
 // OFF here — measured against 800 distinct real search terms, it would have
 // touched 1.1% and every one was signal, not PII (`Project Manager`,
 // `Ente Ospedaliero Cantonale`). With it off, 0 of 800 change, and email,
 // phone, IBAN, AVS, codice fiscale, dates and addresses are still stripped.
 log('search', {
 search_term: redactPersonalData(searchTerm, { inferNamesFromCapitalisation: false }).text,
 search_results_count: options.resultsCount,
 search_origin: options.searchSource || pageContext.pageTemplate,
 page_template: pageContext.pageTemplate,
 content_group: pageContext.contentGroup,
 site_section: pageContext.siteSection,
 content_locale: pageContext.contentLocale,
 route_family: pageContext.routeFamily,
 });
 },

 /**
 * generate_lead — evento raccomandato GA4 (utente completa una simulazione)
 */
 trackGenerateLead: (value?: number, currency: string = 'CHF') => {
 log('generate_lead', { value, currency });
 },

 /**
 * @deprecated Use reportCaughtError() from '@/services/errorReporter' instead.
 * Kept as safety net: delegates to trackAppError so stray callers still get rich data.
 */
 trackError: (description: string, fatal: boolean = false) => {
 log('exception', { description, fatal });
 Analytics.trackAppError('api_error', {
 message: description,
 fatal,
 pagePath: typeof window !== 'undefined' ? window.location.pathname : undefined,
 });
 },

 /**
 * Comprehensive error tracking — sends to GA4 with rich context.
 * Visible in Firebase Console → Analytics → Events → app_error
 *
 * @param type Category of error (used as event param for filtering/grouping)
 * @param info Structured error details
 */
 trackAppError: (
 type:
 | 'error_boundary'
 | 'chunk_load'
 | 'unhandled_error'
 | 'unhandled_rejection'
 | 'page_404'
 | 'api_error'
 | 'resource_load'
 | 'sw_cache_stale'
 | 'cross_origin_script',
 info: {
 message?: string;
 stack?: string;
 componentStack?: string;
 pagePath?: string;
 pageTitle?: string;
 fatal?: boolean;
 resourceUrl?: string;
 statusCode?: number;
 apiEndpoint?: string;
 apiMethod?: string;
 errorFingerprint?: string;
 referrer?: string;
 sessionRedirect?: string;
 } = {}
 ) => {
 const pagePath = info.pagePath || (typeof window !== 'undefined'
 ? `${window.location.pathname}${window.location.search}`
 : '/');

 // Decode React minified errors (e.g., "Minified React error #310" → human-readable)
 const decodedMessage = decodeReactError(info.message || 'unknown');

 // ErrorBoundary/SilentErrorBoundary call this sink directly, bypassing both
 // errorReporter and the global window handlers. Keep the shared app-error
 // deny-list at the final emission boundary too, so a browser-extension error
 // such as Firefox's dead-object wrapper cannot leak into GA4 through a
 // boundary path even when its stack is only `at :0:1`.
 if (isBenignErrorMessage(decodedMessage)) return;
 
 // Stack-origin parity with the PostHog `before_send` filter: when EVERY
 // ownership-bearing frame lives in a known third-party script (e.g. the
 // gstatic reCAPTCHA client throwing NS_ERROR_NOT_INITIALIZED on Firefox,
 // #20435/#20436) no first-party fix exists. This must be decided here, before
 // emission: GA4 truncates `error_stack` to 100 chars, so the downstream
 // monitor can no longer see the origin. Fail-open: an empty/redacted stack or
 // any first-party frame keeps the event. Covers the window `error`,
 // `unhandledrejection` and errorReporter paths, which all end in this sink.
 if (isThirdPartyOnlyStack(info.stack)) return;

 // GA4 hard-truncates every custom event parameter VALUE to ~100 chars at
 // ingestion (platform limit, independent of the `truncate()` length args
 // below). Callers prefix `message` with a `[Component:Name] ` diagnostic
 // annotation (ErrorBoundary.tsx, errorReporter.ts) for dashboard
 // readability — on a long prefix (e.g. "[ErrorBoundary:Lazy] version_skew
 // SyntaxError: ") that annotation alone can eat ~47 of those 100 chars,
 // pushing the classification-relevant substring of the raw browser error
 // text (e.g. "does not provide an export named") past GA4's cutoff. The
 // truncated value then silently misses
 // scripts/lib/error-issue-sync.mjs's ISSUE_DENY_PATTERNS — which are
 // matched against the FULL, untruncated wording — so an already
 // self-healed version-skew error slips past the deny-list and files a
 // spurious backlog issue (#4589). Strip the leading bracket annotation
 // before it's used as error_message so the raw text gets priority within
 // GA4's window.
 const classifiableMessage = decodedMessage.replace(/^\[[^\]]*\]\s*/, '');

 // React #185 is thrown by whichever setState runs next and decodeReactError
 // drops the `[context]` prefix, so the catching point is the only lead on the
 // looping component. Ahead of the text, so GA4's ~100-char cap keeps it.
 const loopPoint = info.apiEndpoint && classifiableMessage.startsWith('React#185:')
  ? `@${truncate(info.apiEndpoint, 60)} `
  : '';

 // GA4 recommended exception event — include error_type and error_message
 // so the Data API can query them regardless of which event name is used.
 log('exception', {
 // `description` used to carry the FULL annotated string (`[type]
 // [Component:Name] message`), which reproduced the exact #4589 class of
 // bug one level up: scripts/analytics-report.mjs falls back to this
 // `exception`/`description` custom dimension (customEvent:description)
 // when the `app_error`/`error_message` dimension isn't registered/
 // available, and app-error-issue-sync.mjs runs ISSUE_DENY_PATTERNS
 // against whatever that fallback yields. With both bracket annotations
 // ahead of it, GA4's ~100-char ingestion cap sliced the deny-relevant
 // substring off before app-error-issue-sync.mjs ever saw it, so an
 // already self-healed version-skew SyntaxError filed a spurious backlog
 // issue (#5061). `description` keeps only the (short, stable) `[type]`
 // prefix and drops the variable-length `[Component:Name]` annotation so
 // the classification-relevant text has the same truncation headroom
 // `error_message` already gets.
 description: truncate(`[${type}] ${loopPoint}${classifiableMessage}`, 150),
 fatal: info.fatal ?? false,
 error_type: type,
 error_message: truncate(classifiableMessage, 100),
 });

 // Increment session error counter for cascade detection
 sessionErrorCount++;

 // Custom event with rich context for Firebase Console dashboards
 log('app_error', {
 error_type: type || 'uncategorized',
 error_message: truncate(classifiableMessage, 200),
 error_stack: truncate(info.stack || '', 500),
 error_source: extractAppFrames(info.stack || ''),
 page_path: truncate(pagePath, 180),
 page_title: truncate(info.pageTitle || document.title || '', 80),
 is_fatal: info.fatal ?? false,
 resource_url: truncate(info.resourceUrl || '', 200),
 // PostHog canonical keys for api_error dashboards — MUST be non-null
 // even when the underlying info fields are absent. Callers that know
 // the endpoint/status/method should always populate info.apiEndpoint,
 // info.statusCode, and info.apiMethod — see errorReporter.reportCaughtError().
 endpoint: truncate(info.apiEndpoint || info.resourceUrl || '(unknown)', 100),
 status: info.statusCode ?? 0,
 method: truncate(info.apiMethod || '(unknown)', 20),
 // Legacy GA4 aliases (kept for backwards-compat with existing reports)
 status_code: info.statusCode ?? 0,
 api_endpoint: truncate(info.apiEndpoint || '', 100),
 api_method: truncate(info.apiMethod || '', 20),
 component_stack: truncate(info.componentStack || '', 200),
 active_section: deriveActiveSection(),
 locale: document.documentElement.lang || navigator.language || 'unknown',
 browser_info: parseBrowserInfo(navigator.userAgent || ''),
 build_id: truncate(readBuildIdForTelemetry() || '(unknown)', 40),
 clarity_session_id: getClaritySessionId() || '',
 session_error_sequence: sessionErrorCount,
 user_agent: truncate(navigator.userAgent || '', 150),
 connection_type: truncate(
 (navigator as any).connection?.effectiveType || 'unknown',
 20
 ),
 screen_width: window.innerWidth || 0,
 screen_height: window.innerHeight || 0,
 error_fingerprint: info.errorFingerprint || '',
 referrer: truncate(info.referrer || '', 200),
 session_redirect: truncate(info.sessionRedirect || '', 200),
 timestamp: new Date().toISOString(),
 });
 },

 /**
 * Track when the error boundary page is DISPLAYED to the user.
 * This is the key health metric: if error_page_view events increase,
 * the site is becoming unhealthier.
 *
 * - GA4 event: error_page_view (filterable by page_path, session count)
 * - User property: error_session_count (enables GA4 audience segmentation
 * e.g. "users who saw 2+ errors" → cohort analysis)
 * - Session counter stored in sessionStorage to track error rate per visit
 *
 * Use in GA4:
 * Explore → Free form → Metric: error_page_view event count
 * Real-time → filter event = error_page_view
 * Custom report: error_page_view trend over time = site health score
 */
 trackErrorPageView: (errorDigest?: string) => {
 const key = 'ft_error_page_count';
 let count = 0;
 try { count = parseInt(sessionStorage.getItem(key) || '0', 10) || 0; } catch {}
 count++;
 try { sessionStorage.setItem(key, String(count)); } catch {}

 log('error_page_view', {
 page_path: truncate(`${window.location.pathname}${window.location.search}`, 180),
 page_title: truncate(document.title || '', 80),
 session_error_count: count,
 error_fingerprint: errorDigest || '',
 referrer_path: truncate(previousScreen || '/', 180),
 user_agent: truncate(navigator.userAgent || '', 150),
 build_id: truncate(readBuildIdForTelemetry() || '(unknown)', 40),
 connection_type: truncate(
 (navigator as any).connection?.effectiveType || 'unknown',
 20
 ),
 timestamp: new Date().toISOString(),
 });

 // User property for GA4 audience segmentation & health dashboards
 setProps({ error_session_count: String(count) });
 },

 /**
 * Set up global error listeners (window error + unhandled rejections).
 * Call once from App.tsx after Analytics.init().
 */
 initGlobalErrorTracking: () => {
 // Uncaught JS errors
 window.addEventListener('error', (event) => {
 // Skip resource load errors (handled separately by chunk-load recovery)
 if (event.target && (event.target as any).tagName) return;
 const msg = event.message || '';
 // iOS Safari IndexedDB errors can also surface as plain errors (not just
 // rejections) — special-cased BEFORE the benign drop because they trigger an
 // Analytics re-init, not a silent drop.
 if (isIndexedDbError(msg)) {
 recoverFromIndexedDbLoss();
 return;
 }
 // Drop empty + all confirmed-benign environmental noise (cross-origin
 // "Script error", ResizeObserver loops, browser-extension globals, etc.)
 // via the shared deny-list in services/benignErrorPatterns.ts.
 if (!msg || isBenignErrorMessage(msg)) return;
 // Drop errors from browser extension scripts — they run in page context
 // but are third-party; no fix is possible on our end.
 if (event.filename && BROWSER_EXTENSION_ORIGIN_PATTERN.test(event.filename)) return;
 // `event.error` itself can be a Firefox dead wrapper. Reading `.stack`
 // directly would throw from this telemetry handler and create a second
 // exception with the same signature.
 const errorStack = readErrorEventDetailsSafely(event).stack;
 // Same for the scripts Chrome for iOS / the Google app inject into the
 // page: WebKit gives their frames the document URL, so they would read as
 // a first-party crash (issue #8773 — see isGoogleIosAppInjectedStackOverflow).
 if (isGoogleIosAppInjectedStackOverflow(msg, `${errorStack}\n${event.filename || ''}`, navigator.userAgent || '')) return;
 // Google vignette-injected code can surface the opaque `Na` exception with
 // every frame attributed to the document URL (#18592). Keep this narrow and
 // fail-open so a real first-party error on an ad page remains observable.
 if (isGoogleVignetteInjectedOpaqueError(msg, `${errorStack}\n${event.filename || ''}`, window.location.href)) return;
 // Re-classify errors whose ENTIRE stack had its source URLs redacted by the
 // engine: a cross-origin script we do not control, never our own modules
 // (issue #4173 — see isOriginRedactedThirdPartyStack). Reported as
 // `cross_origin_script`/non-fatal rather than dropped, so the signal stays
 // observable without being triaged as a first-party crash.
 const redactedThirdParty = isOriginRedactedThirdPartyStack(errorStack)
  || isFirefoxDeadObjectFromRedactedSource({
   message: msg,
   userAgent: navigator.userAgent || '',
   hasSource: Boolean(errorStack.trim() || (event.filename || '').trim() || event.lineno > 0),
  });
 Analytics.trackAppError(redactedThirdParty ? 'cross_origin_script' : 'unhandled_error', {
 message: msg || 'Unknown error',
 stack: errorStack || `at ${event.filename}:${event.lineno}:${event.colno}`,
 pagePath: window.location.pathname + window.location.search,
 fatal: !redactedThirdParty,
 });
 });

 // Unhandled promise rejections
 window.addEventListener('unhandledrejection', (event) => {
 const reason = event.reason;
 const reasonDetails = readErrorDetailsSafely(reason);
 let rejectionFallback = 'Unknown rejection';
 try { rejectionFallback = String(reason || rejectionFallback); } catch { /* dead wrapper */ }
 const message = reasonDetails.isError
 ? `${reasonDetails.name}: ${reasonDetails.message}`
 : rejectionFallback;
 // iOS Safari IndexedDB connection loss (WebKit bug 273827 / 277615):
 // Firebase Analytics uses IndexedDB internally for event persistence.
 // When iOS suspends/resumes the page, the IDB connection can die.
 // Instead of silently dropping events, attempt to re-initialize Analytics.
 if (isIndexedDbError(message)) {
 event.preventDefault();
 recoverFromIndexedDbLoss();
 return;
 }
 // Drop all confirmed-benign environmental noise via the shared deny-list in
 // services/benignErrorPatterns.ts (same source the reporter uses). Covers
 // module-script preload failures, ResizeObserver loops, "Script error",
 // bare transport failures (Failed to fetch / Load failed / NetworkError),
 // user-cancelled AbortError, and browser-extension globals (wallet/Firefox
 // reader). This is the bucket that was leaking thousands of events/3d before
 // the global handlers shared the reporter's list (2026-06-22 triage).
 if (isBenignErrorMessage(message)) return;
 const stack = reasonDetails.stack;
 // Drop errors from browser extensions — they run in page context but are
 // third-party; no fix is possible on our end.
 if (stack && BROWSER_EXTENSION_ORIGIN_PATTERN.test(stack)) return;
 // …and from the scripts Chrome for iOS / the Google app inject (#8773).
 if (isGoogleIosAppInjectedStackOverflow(message, stack, navigator.userAgent || '')) return;
 // The same document-attributed Google vignette signature can arrive as a
 // rejection instead of a window error (#18592).
 if (isGoogleVignetteInjectedOpaqueError(message, stack, window.location.href)) return;
 // Same origin-redaction re-classification as the `error` handler above
 // (issue #4173): a stack with zero resolvable sources cannot come from our
 // own modules, so it is third-party rather than an app rejection.
 Analytics.trackAppError(
 isOriginRedactedThirdPartyStack(stack) ? 'cross_origin_script' : 'unhandled_rejection',
 {
 message,
 stack,
 pagePath: window.location.pathname + window.location.search,
 fatal: false,
 },
 );
 });

 // Check if we're recovering from a stale SW cache reload (set by index.html)
 try {
 const pending = sessionStorage.getItem('_swErrorInfo');
 if (pending) {
 sessionStorage.removeItem('_swErrorInfo');
 const info = JSON.parse(pending);
 Analytics.trackAppError('sw_cache_stale', {
 message: `Stale chunk: ${info.resource || 'unknown'}`,
 resourceUrl: info.resource,
 pagePath: info.pagePath || '/',
 fatal: true,
 });
 }
 } catch { /* ignore */ }

 // Report stored force_reload events (queued by index.html before React boots)
 try {
 const reloadInfo = sessionStorage.getItem('_forceReloadInfo');
 if (reloadInfo) {
 sessionStorage.removeItem('_forceReloadInfo');
 const info = JSON.parse(reloadInfo);
 Analytics.trackForceReload({
 source: info.source || 'index_html',
 reason: info.reason || 'unknown',
 resourceUrl: info.resource || '',
 reloadCount: info.reloadCount || 1,
 pagePath: info.pagePath || '/',
 blocked: false,
 });
 }
 } catch { /* ignore */ }

 // Report stored resource_load_error events (queued by index.html)
 try {
 const resErrors = sessionStorage.getItem('_resourceErrors');
 if (resErrors) {
 sessionStorage.removeItem('_resourceErrors');
 const errors: any[] = JSON.parse(resErrors);
 const adBlockSeen = sessionStorage.getItem('_adBlockSeen') === '1';
 for (const err of errors.slice(0, 10)) {
 Analytics.trackResourceLoadError({
 resourceType: err.type || 'unknown',
 resourceUrl: err.url || '',
 details: buildResourceErrorDetails({ ...err, adBlockSeen }),
 pagePath: err.pagePath || '/',
 triggeredReload: err.triggeredReload || false,
 blockedByAdBlocker: err.adBlocked || false,
 });
 }
 }
 } catch { /* ignore */ }

 // Report stored CSS fallback activation (queued by inline script)
 try {
 const cssFallback = sessionStorage.getItem('_cssFallbackInfo');
 if (cssFallback) {
 sessionStorage.removeItem('_cssFallbackInfo');
 const info = JSON.parse(cssFallback);
 Analytics.trackCssFallback({
 cssUrl: info.href || '',
 delayMs: info.delayMs || 3000,
 pagePath: info.pagePath || '/',
 visibilityState: info.visibilityState || 'unknown',
 });
 }
 } catch { /* ignore */ }
 },

 // ─── Resource & Reload Health Tracking ─────────────────────

 /**
 * Track a forced page reload event.
 * GA4 event: force_reload
 *
 * Captures WHO triggered the reload (index.html error handler, ErrorBoundary,
 * lazyRetry), WHY (stale chunk, CSS fail, etc.), and whether the max-reload
 * guard blocked it (indicating potential infinite loop).
 *
 * KEY METRICS:
 * - High force_reload count → deployment issues or SW cache problems
 * - blocked=true events → per-signature/total reload budget exhausted
 * - A handful of reloads per session is expected when a client hits several
 *   DISTINCT stale chunks (each has its own budget); many reloads for the
 *   SAME reason in one session would indicate a guard failure
 */
 trackForceReload: (info: {
 source: 'index_html_script' | 'index_html_import' | 'error_boundary' | 'user_click' | 'lazyRetry';
 reason: string;
 resourceUrl?: string;
 reloadCount?: number;
 pagePath?: string;
 blocked?: boolean;
 }) => {
 log('force_reload', {
 reload_source: info.source,
 reload_reason: truncate(info.reason, 100),
 resource_url: truncate(info.resourceUrl || '', 200),
 reload_count: info.reloadCount ?? 1,
 page_path: truncate(info.pagePath || window.location.pathname, 180),
 was_blocked: info.blocked ?? false,
 user_agent: truncate(navigator.userAgent || '', 150),
 connection_type: truncate((navigator as any).connection?.effectiveType || 'unknown', 20),
 screen_width: window.innerWidth || 0,
 screen_height: window.innerHeight || 0,
 timestamp: new Date().toISOString(),
 build_id: truncate(readBuildIdForTelemetry() || '(unknown)', 40),
 });
 },

 /**
 * Track a resource (JS/CSS) load failure.
 * GA4 event: resource_load_error
 *
 * Fires for EVERY resource that fails to load, even when the reload guard
 * prevents a page refresh. Captures whether the failure was caused by an
 * ad blocker (pattern-matched URL) vs a genuine stale chunk.
 *
 * KEY METRICS:
 * - blockedByAdBlocker=true → user has content blocker (informational, not actionable)
 * - blockedByAdBlocker=false → genuine stale chunk or network error (actionable)
 * - triggeredReload=true → the failure caused a page reload
 */
 trackResourceLoadError: (info: {
 resourceType: 'script' | 'link' | 'css' | 'unknown';
 resourceUrl: string;
 details?: string;
 pagePath?: string;
 triggeredReload?: boolean;
 blockedByAdBlocker?: boolean;
 }) => {
 log('resource_load_error', {
 // error_type/error_message are what GA4 can query: see resourceErrorLabel.ts.
 error_type: `resource_${info.resourceType}`,
 error_message: buildResourceErrorLabel(info.resourceUrl),
 details: info.details,
 resource_type: info.resourceType,
 resource_url: truncate(info.resourceUrl, 200),
 page_path: truncate(info.pagePath || window.location.pathname, 180),
 triggered_reload: info.triggeredReload ?? false,
 ad_blocker: info.blockedByAdBlocker ?? false,
 user_agent: truncate(navigator.userAgent || '', 150),
 connection_type: truncate((navigator as any).connection?.effectiveType || 'unknown', 20),
 screen_width: window.innerWidth || 0,
 timestamp: new Date().toISOString(),
 build_id: truncate(readBuildIdForTelemetry() || '(unknown)', 40),
 });
 },

 /**
 * Track CSS fallback timer activation.
 * GA4 event: css_fallback
 *
 * Fires when the 3-second setTimeout had to force CSS media='all' because
 * the `onload` handler never fired within the window (content blocker
 * stripping the handler is ONE possible cause, not the only one — see
 * issue #4304 triage below). This means the user saw unstyled content
 * (behind the render-blocking critical CSS, so not a blank page) for up
 * to 3 seconds.
 *
 * Issue #4304 triage (956 events/30d, ~1% of sessions): live breakdown showed
 * NO single-browser-engine concentration (Chrome/Android and Mobile
 * Safari/iOS both contribute roughly proportional to their overall mobile
 * traffic share) and 93% of events report `connection_type` `'4g'` — against
 * both a single-engine onload bug and a simple slow-network read of this
 * event, since `effectiveType` is a soft heuristic that defaults to `'4g'`
 * absent contrary evidence. `visibility_state` (added this triage) lets a
 * background-tab-throttling root cause be confirmed/ruled out from the next
 * data pull — a `hidden` skew would explain a cross-engine, "network looked
 * fine" pattern that a single-onload-bug theory does not.
 *
 * If this count is HIGH → consider inlining more critical CSS or using
 * a different async loading strategy.
 */
 trackCssFallback: (info: {
 cssUrl?: string;
 delayMs?: number;
 pagePath?: string;
 visibilityState?: string;
 }) => {
 log('css_fallback', {
 css_url: truncate(info.cssUrl || '', 200),
 delay_ms: info.delayMs ?? 3000,
 page_path: truncate(info.pagePath || window.location.pathname, 180),
 visibility_state: truncate(info.visibilityState || 'unknown', 20),
 user_agent: truncate(navigator.userAgent || '', 150),
 connection_type: truncate((navigator as any).connection?.effectiveType || 'unknown', 20),
 screen_width: window.innerWidth || 0,
 timestamp: new Date().toISOString(),
 build_id: truncate(readBuildIdForTelemetry() || '(unknown)', 40),
 });
 },

 /**
 * Track lazy chunk import retry.
 * GA4 event: chunk_retry
 *
 * Fires when lazyRetry() attempts to reload a chunk after clearing caches.
 * Outcome is either 'success' (retry worked) or 'failure' (retry also failed,
 * error propagated to ErrorBoundary).
 */
 trackChunkRetry: (info: {
 outcome: 'success' | 'failure';
 errorMessage?: string;
 pagePath?: string;
 }) => {
 log('chunk_retry', {
 retry_outcome: info.outcome,
 error_message: truncate(info.errorMessage || '', 100),
 page_path: truncate(info.pagePath || window.location.pathname, 180),
 user_agent: truncate(navigator.userAgent || '', 150),
 connection_type: truncate((navigator as any).connection?.effectiveType || 'unknown', 20),
 timestamp: new Date().toISOString(),
 build_id: truncate(readBuildIdForTelemetry() || '(unknown)', 40),
 });
 },

 // ─── User Properties ────────────────────────────────────────

 /**
 * Imposta il tipo di lavoratore per segmentazione report
 */
 setWorkerType: (type: 'old' | 'new') => {
 setProps({ worker_type: type });
 },

 /**
 * Imposta preferenze utente come user properties
 */
 setUserPreferences: (prefs: { theme?: string; focusMode?: boolean; currency?: string }) => {
 const props: Record<string, string> = {};
 if (prefs.theme) props.preferred_theme = prefs.theme;
 if (prefs.focusMode !== undefined) props.focus_mode = String(prefs.focusMode);
 if (prefs.currency) props.preferred_currency = prefs.currency;
 setProps(props);
 },

 /**
 * GA4 user-scoped custom dimensions per segmentazione revenue-per-user
 * (Stage 1 — registrazione/newsletter/job-alert). Booleani SOLO — mai
 * email/nome/altro PII come user property (ToS GA4 + GDPR). Nomi param
 * fissi: `is_registered` / `is_newsletter_subscriber` / `is_job_alert_subscriber`
 * (contratto condiviso con GA4 Admin custom-dimension registration + report script).
 */
 setUserSegmentFlags: (flags: {
 isRegistered?: boolean;
 isNewsletterSubscriber?: boolean;
 isJobAlertSubscriber?: boolean;
 }) => {
 const props: Record<string, string> = {};
 if (flags.isRegistered !== undefined) props.is_registered = String(flags.isRegistered);
 if (flags.isNewsletterSubscriber !== undefined) props.is_newsletter_subscriber = String(flags.isNewsletterSubscriber);
 if (flags.isJobAlertSubscriber !== undefined) props.is_job_alert_subscriber = String(flags.isJobAlertSubscriber);
 setProps(props);
 },

 // ─── App-Specific Events (snake_case, max 40 char) ──────────

 /**
 * Simulazione fiscale completata — evento principale dell'app
 */
 trackCalculation: (workerType: 'old' | 'new', salary: number, hasChildren: boolean) => {
 Analytics.setWorkerType(workerType);
 log('simulation_complete', {
 worker_type: workerType,
 gross_salary: salary,
 has_children: hasChildren,
 engagement_time_sec: getEngagementTime(),
 });
 // Anche come generate_lead (l'utente ha completato il "funnel")
 Analytics.trackGenerateLead(salary, 'CHF');
 },

 /**
 * Cambio di un campo input — debounced a 2s per evitare event flooding
 * da slider e input numerici che inviano molti eventi rapidi.
 */
 trackInputChange: (() => {
 let debounceTimer: ReturnType<typeof setTimeout> | null = null;
 let lastField = '';
 let lastValue: string | number | boolean = '';
 return (field: string, value: string | number | boolean) => {
 lastField = field;
 lastValue = value;
 if (debounceTimer) clearTimeout(debounceTimer);
 debounceTimer = setTimeout(() => {
 log('input_change', {
 field_name: lastField,
 field_value: String(lastValue).substring(0, 100),
 });
 debounceTimer = null;
 }, 2000);
 };
 })(),

 /**
 * Interazione UI generica — formato strutturato:
 * page: pagina principale (es. 'simulatore', 'comparatori', 'guida')
 * section: sezione della pagina (es. 'cambio_valuta', 'spesa', 'calendario')
 * component: componente specifico (es. 'filtro', 'bottone', 'toggle')
 * action: azione eseguita (es. 'click', 'cambio_valore', 'espandi')
 * details: dettagli aggiuntivi opzionali
 * ctaId: stable id of the CTA for funnel joins (preferred over free-text details)
 *
 * PostHog requires `action`, `component`, and `cta_id` to be non-null for
 * ui_interaction dashboards — callers MUST pass meaningful values (not '').
 */
 trackUIInteraction: (
 page: string,
 section: string,
 component: string,
 action: string,
 details?: string,
 ctaId?: string,
 ) => {
 log('ui_interaction', {
 page,
 section,
 component,
 action,
 cta_id: ctaId || `${page}.${section}.${component}.${action}`,
 details: details?.substring(0, 100),
 });
 },

 /** `ad_exp` user property of the ad tests (services/navExperiment.ts, services/jobListEndExperiment.ts). */
 setAdExperiment: (value: string) => setProps({ ad_exp: value }),

 /** False while events still wait in memory for Firebase: a page load now would drop them. */
 canLeaveDocument: (): boolean => _firebaseReady,

 /** Experiment telemetry routed only to Firebase Analytics/GA4. */
 trackExperimentEvent: (eventName: string, params?: Record<string, any>) => {
  logFirebaseOnly(eventName, params);
 },

 /** Half of the served job page on screen (V11); null once the reader is on another page. */
 setJobSimilarTopVariant: (variant: 'test' | 'control' | null) => {
  jobSimilarTopVariant = variant;
 },

 /** One per served page of the trial, in both halves. Firebase Analytics/GA4 only. */
 trackJobSimilarTopExposure: (variant: 'test' | 'control', jobSlug: string) => {
  logFirebaseOnly('experiment_assigned', { experiment_id: JOB_SIMILAR_TOP_EXPERIMENT_ID, variant, job_slug: jobSlug });
 },

 /** Tap on one of the three offers after the description. Firebase Analytics/GA4 only. */
 trackJobSimilarTopClick: (sourceJobSlug: string, href: string, position: number) => {
  logFirebaseOnly('job_similar_top_click', {
   experiment_id: JOB_SIMILAR_TOP_EXPERIMENT_ID,
   variant: 'test',
   source_job_slug: sourceJobSlug,
   matched_job_slug: href.split('/').filter(Boolean).pop() ?? '',
   position,
   // The link loads the next page: the request has to outlive this one.
   transport_type: 'beacon',
  });
 },

 /** Structured experiment interaction routed only to Firebase Analytics/GA4. */
 trackExperimentUIInteraction: (
  page: string,
  section: string,
  component: string,
  action: string,
  details?: string,
  ctaId?: string,
 ) => {
  logFirebaseOnly('ui_interaction', {
   page,
   section,
   component,
   action,
   cta_id: ctaId || `${page}.${section}.${component}.${action}`,
   details: details?.substring(0, 100),
  });
 },

 /**
 * L5 decision-surface outcome contract. These fields are categorical only:
 * no user-entered answers, labels or destination URLs are sent. The outcome
 * exporter counts GA4 sessions per event; `logDecisionMoment` keeps the
 * next-action sessions inside the completion sessions.
  */
 trackDecisionMomentCompleted: (surface: string, task: string) => {
  void logDecisionMoment(DECISION_MOMENT_COMPLETED_EVENT, {
   decision_surface: truncate(surface, 60),
   task_id: truncate(task, 80),
  });
 },

 trackDecisionMomentNextAction: (surface: string, action: string) => {
  void logDecisionMoment(DECISION_MOMENT_NEXT_ACTION_EVENT, {
   decision_surface: truncate(surface, 60),
   action_id: truncate(action, 80),
  });
 },

 /**
 * Toggle focus mode
 */
 trackFocusMode: (enabled: boolean) => {
 Analytics.setUserPreferences({ focusMode: enabled });
 log('toggle_focus_mode', { enabled });
 },

 /**
 * Generic custom event — use for one-off events that don't fit
 * a specific track* method.
 */
 trackEvent: (eventName: string, params?: Record<string, any>) => {
 log(eventName, params);
 },

 /**
 * Filtro valichi
 */
 trackBorderFilter: (filterType: string, resultCount: number) => {
 log('border_filter', { filter_type: filterType, result_count: resultCount });
 },

 /**
 * Vista dettaglio comune — single event, no double-fire with select_content
 */
 trackMunicipalityView: (name: string) => {
 log('municipality_view', { municipality_name: name });
 },

 /**
 * Gestione spese
 */
 trackExpense: (action: 'add' | 'edit' | 'delete', category: string, amount?: number) => {
 log('expense_action', { action, expense_category: category, amount });
 },

 /**
 * Pianificatore pensione
 */
 trackPensionPlanner: (action: string, years?: number, amount?: number) => {
 log('pension_planner', { action, retirement_years: years, amount });
 },

 /**
 * Link esterno cliccato — uses outbound_click (not 'click' which is GA4 reserved)
 */
 trackExternalLink: (url: string, label?: string) => {
 const emissionId = createAnalyticsEmissionIdSource();
 log('outbound_click', {
  link_url: url,
  link_text: label || url,
  outbound: true,
  emission_id: emissionId,
 });
 },

 /** Tab-scoped, deduplicated journey stages, emitted to Firebase only. */
 /** `transport`: `beacon` for a step logged right before the document is left. */
 trackJobApplicationStep: (identity: JobJourneyIdentity, step: JobJourneyStep, transport?: { transport_type: 'beacon' }) => {
  const event = recordJobJourneyStep(identity, step);
  if (event) logFirebaseOnly('job_application_journey', transport ? { ...event, ...transport } : event);
 },

 /**
 * Candidatura su un annuncio — emette `job_apply` con attribuzione per-azienda
 * pulita. `employer_key` è la chiave canonica `companyKey` del dataset e
 * `is_sponsored` distingue annunci sponsorizzati (featured) da quelli crawlati.
 * Entrambi i parametri sono custom dimension GA4 registrate, così il report
 * "candidati inviati per azienda" è interrogabile via Data API. Affianca (non
 * sostituisce) lo `select_content('job_board_apply', …)` esistente.
 */
 trackJobApply: (employerKey: string, isSponsored: boolean, jobSlug?: string) => {
 log('job_apply', {
 employer_key: employerKey || 'unknown',
 is_sponsored: isSponsored ? 'sponsored' : 'free',
 job_slug: jobSlug || '',
 });
 },

 /** Emit the denominator once per browser session after a job detail is viewed. */
 trackQualifiedJobSession: (identity?: AnalyticsPageViewIdentity | null) => {
  const deduplication = claimQualifiedJobSession();
  if (!deduplication) return false;
  log(JOB_QUALIFIED_SESSION_EVENT, {
   page_template: 'job_detail',
   qualification: 'job_detail_view',
   deduplication,
   job_slug: identity?.jobSlug || '',
   employer_key: identity?.employerKey || '',
  });
  return true;
 },

 /**
  * Record an external application hand-off without claiming that an
  * application was submitted. Only the destination host is retained.
  */
 trackJobApplyHandoff: (
  job: AnalyticsJobApplySource,
  destination: string,
  details: { surface?: string; emissionId?: string } = {},
 ) => {
  const destinationHost = resolveExternalDestinationHost(destination);
  if (!destinationHost) return false;
  const identity = { jobSlug: job.slugByLocale?.it || job.slug || '', employerKey: job.companyKey || undefined };
  Analytics.trackJobApplicationStep(identity, 'handoff');
  log(JOB_APPLY_HANDOFF_EVENT, {
   ...buildJobApplyAttributionParams(job),
   is_sponsored: job.featured ? 'sponsored' : 'free',
   destination_host: destinationHost,
   handoff_surface: details.surface || 'job_board_apply',
   application_status: 'redirect_only',
   emission_id: details.emissionId || createAnalyticsEmissionIdSource(),
  });
  return true;
 },

 /**
 * Click su una card del blocco "offerte simili" nel JobDetail (#3649). Il
 * blocco riusa il clustering settore/cantone già calcolato per la lista
 * (categoria/località/azienda); `match_reason` riporta quale segnale ha
 * prodotto il match e `position` l'indice nella lista mostrata (0-based).
 */
 trackJobMatchSimilarClick: (sourceJobSlug: string, matchedJobSlug: string, matchReason: string, position: number) => {
 log('job_match_similar_click', {
 source_job_slug: sourceJobSlug || '',
 matched_job_slug: matchedJobSlug || '',
 match_reason: matchReason || 'other',
 position,
 });
 },

 /**
 * Interazione grafico — single event, no double-fire with select_content
 */
 trackChartInteraction: (chartType: string, action: string) => {
 log('chart_interaction', { chart_type: chartType, action });
 },

 /**
 * Cambio impostazioni
 */
 trackSettingsChange: (setting: string, value: string | boolean) => {
 log('settings_change', { setting_name: setting, setting_value: String(value) });
 if (setting === 'theme') {
 Analytics.setUserPreferences({ theme: String(value) });
 }
 },

 /**
 * Navigazione tra tab — fires tab_navigation only.
 * page_view is handled centrally by App.tsx on route change.
 */
 trackTabNavigation: (from: string, to: string) => {
 log('tab_navigation', { from_tab: from, to_tab: to });
 },

 /**
 * Selezione orario traffico
 */
 trackBorderTimeSelection: (timeSlot: string, recommendedCount: number) => {
 log('border_time_select', { time_slot: timeSlot, recommended_count: recommendedCount });
 },

 /**
 * Interazione mappa
 */
 trackMapInteraction: (mapType: string, action: string, location?: string) => {
 log('map_interaction', { map_type: mapType, action, location });
 },

 /**
 * Vista strumento comparatore — fires select_content only.
 * page_view is handled centrally by App.tsx on route change.
 */
 trackComparatorView: (tool: 'exchange' | 'mobile' | 'transport' | 'health' | 'banks' | 'traffic' | 'morning') => {
 log('select_content', { content_type: 'comparator_tool', item_id: tool });
 },

 /**
 * Cambio valuta
 */
 trackCurrencyExchange: (action: 'convert' | 'swap' | 'provider_view', provider?: string, amount?: number) => {
 log('currency_exchange', { action, provider, amount });
 },

 /**
 * Operatori mobili
 */
 trackMobileOperator: (action: 'view' | 'filter' | 'sort' | 'link_click', operator?: string, filter?: string) => {
 log('mobile_operator', { action, operator_name: operator, filter_type: filter });
 },

 /**
 * Calcolatore trasporti
 */
 trackTransportCalculator: (action: 'calculate' | 'change_type' | 'change_param', transportType?: string, value?: number) => {
 log('transport_calc', { action, transport_type: transportType, value });
 },

 /**
 * Assicurazione sanitaria
 */
 trackHealthInsurance: (action: 'view_provider' | 'filter' | 'compare' | 'lamal_ssn_pdf_request', provider?: string) => {
 log('health_insurance', { action, provider_name: provider });
 },

 /**
 * Confronto banche
 */
 trackBankComparison: (action: 'view_bank' | 'filter' | 'link_click', bank?: string, country?: string) => {
 log('bank_comparison', { action, bank_name: bank, country });
 },

 /**
 * Traffico ai valichi
 */
 trackTrafficAlerts: (action: 'view' | 'refresh' | 'filter', crossing?: string, waitTime?: number) => {
 log('traffic_alerts', { action, crossing_name: crossing, wait_time_min: waitTime });
 },

 /**
 * Diagnostica API
 */
 trackApiDiagnostics: (action: 'view' | 'refresh' | 'test_api', apiName?: string) => {
 log('api_diagnostics', { action, api_name: apiName });
 },

 /**
 * Guida frontaliere — single event, no double-fire with select_content
 */
 trackGuideSection: (section: string, action: 'view' | 'expand' | 'link_click') => {
 log('guide_interaction', { section, action });
 },

 /**
 * What-if simulator
 */
 trackWhatIf: (scenario: string, action: 'select' | 'change_param' | 'view_result', details?: string) => {
 log('whatif_simulator', { scenario, action, details });
 },

 /**
  * Canonical GA4/Clarity signal for the job auth gate.
  *
  * The fields deliberately reuse custom dimensions already registered in GA4:
  * page, section, component, action, cta_id, details and job_slug. This keeps
  * the new measurement queryable without adding another permanent dimension.
  * Details are categorical only; no email, title, company or search text is
  * sent to this stream.
  */
 trackJobAuthGate: (action: 'view' | 'method_click' | 'success' | 'fail' | 'dismiss', details: JobAuthGateTelemetry = {}) => {
  if (details.jobSlug) {
   const steps = { view: 'gate_view', method_click: 'auth_start', success: 'auth_success', fail: 'auth_error', dismiss: 'gate_dismiss' } as const;
   Analytics.trackJobApplicationStep({ jobSlug: details.jobSlug }, steps[action]);
  }
  const surface = details.surface || 'unknown';
  const method = details.method || 'unknown';
  const state = details.authState || 'unknown';
  const variant = truncate(details.variant || 'control', 40);
  const experimentId = truncate(details.experimentId || '', 60);
  const jobSlug = truncate(details.jobSlug || '', 180);
  const ctaId = `job_auth_gate.${surface}.${method}.${action}`;
  const detailValue = [
   `state=${state}`,
   `variant=${variant}`,
   ...(experimentId ? [`experiment=${experimentId}`] : []),
  ].join('|');

  logFirebaseOnly('ui_interaction', {
   ...(details.jobSlug ? jobJourneyFields({ jobSlug: details.jobSlug }) : {}),
   page: 'job_auth_gate',
   section: surface,
   component: method,
   action,
   cta_id: ctaId,
   details: detailValue,
   ...(jobSlug ? { job_slug: jobSlug } : {}),
   ...(experimentId ? { experiment_id: experimentId } : {}),
   variant,
  });

  tagClarity('job_auth_surface', surface);
  tagClarity('job_auth_method', method);
  tagClarity('job_auth_action', action);
  emitClarityEvent('job_auth_gate');
 },

 /**
  * Backward-compatible job auth funnel event.
  *
  * The legacy PostHog payload keeps its historical context, but GA4 now
  * receives only categorical fields. The previous implementation forwarded
  * titles, search text and email domains to GA4, where they were both noisy
  * and not queryable as registered dimensions.
  */
 trackJobAuthFunnel: (
 action: 'gate_view' | 'auth_method_click' | 'auth_success' | 'auth_fail' | 'gate_dismiss',
 details?: {
 method?: string;
 company?: string;
 jobTitle?: string;
 emailDomain?: string;
 category?: string;
 location?: string;
 searchQuery?: string;
 keywords?: string;
 surface?: JobAuthGateSurface;
 authState?: JobAuthGateState;
 variant?: string;
 experimentId?: string;
 jobSlug?: string | null;
 /** A provider's error code on `auth_fail` (never a message or an address). */
 errorCode?: string;
 }
 ) => {
  const errorCode = truncate(details?.errorCode || '', 60) || undefined;
  const safeDetails = {
   method: details?.method,
   category: truncate(details?.category || '', 60) || undefined,
   location: truncate(details?.location || '', 80) || undefined,
   surface: details?.surface,
   auth_state: details?.authState,
   variant: truncate(details?.variant || '', 40) || undefined,
   experiment_id: truncate(details?.experimentId || '', 60) || undefined,
   job_slug: truncate(details?.jobSlug || '', 180) || undefined,
   // `details` is the registered GA4 dimension: `error_code` alone is not queryable.
   ...(errorCode ? { error_code: errorCode, details: errorCode } : {}),
  };
  const { errorCode: _errorCode, ...legacyDetails } = details || {};

  // Preserve the historical PostHog stream without making it the GA4 source.
  logPostHogOnly('job_auth_funnel', {
   action,
   step: action,
   funnel: 'job_auth',
   ...legacyDetails,
  });
  logPostHogOnly('funnel_step', {
   step: action,
   funnel: 'job_auth',
   funnel_name: 'job_auth',
   step_name: action,
   step_index: 0,
   ...legacyDetails,
  });

  // Keep the existing GA4 event names so historical reports remain useful,
  // while excluding free-text/PII fields from new GA4 collection.
  logFirebaseOnly('job_auth_funnel', {
   action,
   step: action,
   funnel: 'job_auth',
   ...safeDetails,
  });
  // The historical funnel event is intentionally kept for existing reports,
  // but the GA4 key-event contract needs the recommended `login` name. Keep
  // its payload categorical: the event name is the conversion signal and the
  // provider is the only useful parameter here.
  if (action === 'auth_success') {
   logFirebaseOnly('login', {
    method: truncate(details?.method || 'unknown', 40),
   });
  }
  logFirebaseOnly('funnel_step', {
   step: action,
   funnel: 'job_auth',
   funnel_name: 'job_auth',
   step_name: action,
   step_index: 0,
   ...safeDetails,
  });
 },

 /**
 * Job comparator
 */
 trackJobComparison: (action: 'add_job' | 'remove_job' | 'compare' | 'view_result', jobCount?: number, bestCompany?: string) => {
 log('job_comparison', { action, job_count: jobCount, best_company: bestCompany });
 },

 /**
 * Tax calendar
 */
 trackCalendarEvent: (action: 'view' | 'filter' | 'expand_deadline', deadline?: string, daysUntil?: number) => {
 log('tax_calendar', { action, deadline_title: deadline, days_until: daysUntil });
 },

 /**
 * Work permits guide
 */
 trackPermitView: (permitType: string, action: 'select' | 'expand_section' | 'view_comparison') => {
 log('work_permits', { permit_type: permitType, action });
 },

 /**
 * 3rd pillar simulator
 */
 trackPillar3: (action: 'change_type' | 'change_param' | 'view_projection', pillarType?: string, amount?: number) => {
 log('pillar3_simulator', { action, pillar_type: pillarType, amount });
 },

 /**
 * Newsletter — subscribe is NOT a generate_lead (reserved for simulation_complete)
 */
 trackNewsletter: (
  action: 'view_form' | 'subscribe_attempt' | 'subscribe' | 'unsubscribe' | 'error' | 'confirm',
  emailDomain?: string,
  contextOrSourceCta: NewsletterTelemetryContext | string = {},
 ) => {
  const context: NewsletterTelemetryContext = typeof contextOrSourceCta === 'string'
   ? { sourceCta: contextOrSourceCta }
   : contextOrSourceCta;
  log('newsletter', {
   action,
   email_domain: emailDomain,
   source_cta: context.sourceCta,
   // jobgate: every auth-gate subscribe carries the visitor's arm
   // (empty object for every other CTA or when the experiment is off).
   ...jobGateNewsletterTags(context.sourceCta),
  });

  // Preserve the historical multi-action `newsletter` event while emitting
  // the dedicated GA4 key-event name for the actual subscribe action. The
  // alias deliberately carries no email or free-form source fields: those
  // already live on the historical event and are not needed by GA4's key
  // event contract.
  if (action === 'subscribe') logFirebaseOnly('newsletter_subscribe');

  // `source_channel`/`source_cta` were historically emitted as free-form
  // params, but they are not registered GA4 dimensions. Mirror the source
  // through the already-registered structural fields so a subscription can be
  // joined to the gate without adding another permanent custom dimension.
  if (context.sourceChannel || context.sourceCta || context.sourcePage || context.jobSlug) {
   const sourceChannel = truncate(context.sourceChannel || 'newsletter', 60);
   const sourceCta = truncate(context.sourceCta || 'newsletter', 80);
   const registrationMethod = truncate(context.registrationMethod || 'unknown', 40);
   const sourcePage = truncate(context.sourcePage || '', 180);
   logFirebaseOnly('ui_interaction', {
    page: 'newsletter',
    section: sourceChannel,
    component: sourceCta,
    action,
    cta_id: `newsletter.${sourceChannel}.${sourceCta}.${action}`,
    details: `registration_method=${registrationMethod}`,
    ...(sourcePage ? { page_path: sourcePage } : {}),
    ...(context.jobSlug ? { job_slug: truncate(context.jobSlug, 180) } : {}),
   });
  }
 },

 trackNewsletterEvent: (
 action: 'send' | 'delivered' | 'open' | 'click' | 'unsubscribe',
 details: {
 campaignId?: string;
 messageId?: string;
 variant?: string;
 sectionId?: string;
 linkLabel?: string;
 targetUrl?: string;
 subscriberLocale?: string;
 sourceChannel?: string;
 sourcePage?: string;
 jobSlug?: string;
 locationInterest?: string;
 sectorInterest?: string;
 } = {},
 ) => {
 log('newsletter', {
 action,
 campaign_id: details.campaignId,
 message_id: details.messageId,
 variant: details.variant,
 section_id: details.sectionId,
 link_label: truncate(details.linkLabel || '', 100),
 target_url: truncate(details.targetUrl || '', 180),
 subscriber_locale: details.subscriberLocale,
 source_channel: details.sourceChannel,
 source_page: truncate(details.sourcePage || '', 180),
 job_slug: details.jobSlug,
 location_interest: details.locationInterest,
 sector_interest: details.sectorInterest,
 });
 },

 /**
 * Feedback — submit is NOT a generate_lead (reserved for simulation_complete)
 */
 trackFeedback: (action: 'open' | 'submit' | 'cancel', type?: 'bug' | 'feature' | 'question') => {
 log('feedback', { action, feedback_type: type });
 },

 /**
 * Download PDF report
 */
 trackDownload: (fileType: string, fileName?: string) => {
 log('file_download', { file_extension: fileType, file_name: fileName });
 },

 /**
 * Explicit CTA click — emits `cta_click` with stable `cta_id`, target,
 * and session attribution (utm_source/medium/campaign/content/term).
 *
 * Use this for in-code CTA instrumentation when you want reliable funnel
 * joins by `cta_id`. The global click listener also emits `cta_click`
 * events from generic DOM clicks; in-code calls here win because they
 * carry the authoritative `cta_id` the product team uses in dashboards.
 */
 trackCtaClick: (
 ctaId: string,
 details: {
 targetUrl?: string;
 component?: string;
 section?: string;
 label?: string;
 utm_source?: string;
 utm_medium?: string;
 utm_campaign?: string;
 utm_content?: string;
 utm_term?: string;
 } = {},
 ) => {
 let attribution: AttributionContext | null = null;
 try {
 const raw = sessionStorage.getItem(ATTRIBUTION_KEY);
 if (raw) attribution = JSON.parse(raw) as AttributionContext;
 } catch { /* storage unavailable */ }

 log('cta_click', {
 // REQUIRED: canonical keys PostHog dashboards key off
 cta_id: ctaId,
 target_url: truncate(details.targetUrl || '', 180),
 utm_source: truncate(details.utm_source || attribution?.source || '(none)', 60),
 utm_medium: truncate(details.utm_medium || attribution?.medium || '(none)', 40),
 utm_campaign: truncate(details.utm_campaign || attribution?.campaign || '(none)', 80),
 utm_content: truncate(details.utm_content || attribution?.content || '(none)', 80),
 utm_term: truncate(details.utm_term || attribution?.term || '(none)', 80),
 // Legacy compatibility with global cta_click listener
 page_path: typeof window !== 'undefined' ? truncate(`${window.location.pathname}${window.location.search}`, 180) : '',
 element_label: truncate(details.label || ctaId, 100),
 component: truncate(details.component || '(none)', 80),
 section: truncate(details.section || '(none)', 80),
 });
 },

 // ─── Funnel Tracking (multi-step conversion pipeline) ─────

 /**
 * Track explicit funnel steps for drop-off analysis.
 *
 * Canonical main-conversion steps: entry → input_start → calculate → compare → cta_click.
 * Any string step is accepted so feature-specific funnels (e.g., job_auth, chatbot,
 * newsletter_paywall) can flow through the same event with `funnel` set to their funnel id.
 *
 * IMPORTANT: the payload MUST always carry a non-null `step` property — PostHog
 * dashboards key off `step` directly (not `step_name`). Keeping both aliases
 * protects legacy GA4 reports that query `step_name`.
 */
 trackFunnelStep: (
 step: string,
 details?: Record<string, string | number | boolean | undefined> & { funnel?: string },
 ) => {
 const mainStepIndex: Record<string, number> = { entry: 1, input_start: 2, calculate: 3, compare: 4, cta_click: 5 };
 const paywallStepIndex: Record<string, number> = { paywall_shown: 1, paywall_email_submitted: 2, paywall_email_confirmed: 3 };
 const { funnel: funnelOverride, ...rest } = details || {};
 const funnel = funnelOverride || 'main_conversion';
 const stepIndex = funnel === 'newsletter_paywall'
 ? paywallStepIndex[step] ?? 0
 : mainStepIndex[step] ?? 0;
 log('funnel_step', {
 // Canonical keys (what PostHog dashboards read) — always present
 step,
 funnel,
 // Legacy aliases for GA4 reports that still query step_name/funnel_name
 funnel_name: funnel,
 step_name: step,
 step_index: stepIndex,
 ...rest,
 });
 },

 /**
 * Track consent change events for compliance analytics
 */
 trackConsentChange: (analytics: boolean, advertising: boolean) => {
 log('consent_update', {
 consent_analytics: analytics,
 consent_advertising: advertising,
 });
 },

 /**
 * Track SERP title/meta experiment exposure (for weekly SEO monitoring)
 */
 trackSerpExperimentExposure: (variant: string, section: string, pagePath: string, fromSearchReferrer: boolean, referrerHost?: string) => {
 log('seo_serp_variant_exposure', {
 variant,
 section,
 page_path: pagePath,
 from_search_referrer: fromSearchReferrer,
 referrer_host: referrerHost || 'direct',
 });
 },

 /**
 * Chatbot auth/conversion funnel tracking
 */
 trackChatbotFunnel: (
 step: 'open_chat' | 'question_started' | 'gate_opened' | 'method_selected' | 'auth_success' | 'response_generated',
 method?: 'google' | 'facebook' | 'email' | 'none',
 status?: 'ok' | 'error'
 ) => {
 log('chatbot_funnel', {
 step,
 method: method || 'none',
 status: status || 'ok',
 });
 },

 /**
 * Chatbot product usage telemetry (adoption/engagement diagnostics)
 */
 trackChatbotUsage: (
 event:
 | 'panel_open'
 | 'panel_close'
 | 'question_sent'
 | 'auth_gate_open'
 | 'api_error'
 | 'rate_limited'
 | 'inference_local_fallback'
 | 'tool_invoked',
 details?: Record<string, string | number | boolean>
 ) => {
 log('chatbot_usage', {
 event,
 ...(details || {}),
 });
 },

 /**
 * Report the SHAPE of a chatbot question for topic analytics. Never its text.
 * Tracks even for guest users (before login).
 *
 * ── WHY `question_text` IS GONE (#5196) ──
 *
 * It used to ship the question, redacted. Redaction is a deny-list over free
 * text, and a deny-list over free text has no upper bound: the first version
 * stripped email/URL/phone and let a name, a date of birth and a street address
 * through; the rewrite that replaced it let French number-first addresses,
 * vehicle plates and passport numbers through. Each gap was found only after
 * the data had already reached two third-party vendors, and at least one shape
 * — an all-lowercase "sono mario rossi", the ordinary mobile input — is not
 * reachable by any pattern, because nothing in the string marks it as a name.
 *
 * So the question was never whether more PII would escape, only when. Every
 * field below is now drawn from a finite set or is a count: `question_topic` is
 * an element of `QUESTION_TOPICS`, `redacted_kinds` a join of the closed
 * `RedactionKind` union, the rest integers. No input can push user text through
 * any of them. That is a property of construction rather than of coverage, and
 * it is what stops the tests from being a chase after the next gap.
 *
 * `redactPersonalData` still runs, for `redacted_kinds`: knowing whether users
 * keep pasting addresses is exactly the signal needed to judge this decision,
 * and it is obtainable without holding a single address.
 *
 * The cost, stated rather than hidden: nobody can read the questions any more.
 * Topic counts replace it. Nothing in this repo consumed `question_text`, and
 * GA4 could not even query it — it was never registered as a custom dimension
 * in `scripts/analytics-report.mjs` — but ad-hoc PostHog exploration could, and
 * that is now gone.
 */
 trackChatbotQuestion: (
 question: string,
 details?: {
 auth_state?: 'authed' | 'guest';
 trigger?: 'send' | 'send_attempt' | 'quick_question' | 'pending_autosend';
 }
 ) => {
 const { text: clean, kinds } = sanitizeChatbotQuestion(question);
 if (!clean) return;
 log('chatbot_question', {
 // Classified from the RAW question, which classifies better than the
 // redacted one. Safe because the return type is closed: the classifier
 // selects among fixed constants and has no path from the characters of its
 // input to the characters of its output.
 question_topic: classifyQuestionTopic(question),
 // Measured on the redacted text, so the numbers do not describe how much
 // personal data the original carried.
 question_length: clean.length,
 question_word_count: clean.split(/\s+/).filter(Boolean).length,
 // WHICH kinds of personal data were stripped, never the data itself. This
 // is what makes it possible to answer "are users still pasting addresses?"
 // without holding a single address (#5196).
 redacted_kinds: kinds.join(',') || 'none',
 redacted_count: kinds.length,
 ...(details || {}),
 });
 },

 // ── FRO-334: Job Alert analytics ──────────────────────────────

 trackJobAlertCreated: (details: {
 keywords?: string;
 location?: string;
 frequency?: string;
 // 'post_auth_auto' survives only for a pending intent written before the
 // replay carried its CTA origin (issue 9576): it is outside the
 // alert_funnel_conversion allowlist on purpose, because nothing emits a
 // `job_alert_cta_shown` for it.
 surface?: 'inline_card' | 'job_detail_prompt' | 'job_detail_button' | 'job_detail_anonymous' | 'sticky_banner' | 'end_card' | 'preferences' | 'post_auth_auto' | 'job_match_pill' | 'job_board_filters' | 'saved_jobs_nudge' | 'calculator_results' | 'company_follow_button';
 /**
  * HOW the alert was written, kept apart from the surface (issue 9576):
  * `post_auth_replay` = a guest submit replayed after the sign-in round-trip,
  * `direct` = an authenticated user created it on the spot. Diagnostic only —
  * the funnel attributes on `cta_surface`, never on this field.
  */
 authPath?: 'direct' | 'post_auth_replay';
 } = {}) => {
 // Defensive: collapse undefined/empty to clear sentinels rather than null
 // so PostHog HogQL queries never see mixed null/empty values for the same
 // column. Pre-2026-05-19 we saw "null null null" rows that came from
 // an older payload shape — fix the schema, not the workaround.
 // Free text the user typed — redacted for the same reason as `search_term`
 // above, with the same measured exception for capitalised job titles.
 const keywords = redactPersonalData((details.keywords || '').trim(), { inferNamesFromCapitalisation: false }).text;
 const location = redactPersonalData((details.location || '').trim(), { inferNamesFromCapitalisation: false }).text;
 const frequency = (details.frequency || 'daily').trim();
 const surface = details.surface || 'inline_card';
 log('job_alert_created', {
 alert_keywords: keywords || '(none)',
 alert_location: location || '(none)',
 alert_frequency: frequency || 'daily',
 alert_surface: surface,
 // Same value under the name the OTHER two funnel events use
 // (`job_alert_cta_shown`/`job_alert_cta_click`). `alert_surface` is not a
 // registered GA4 custom dimension, so on the GA4 fallback path — the only
 // path there is since PostHog went dark on 2026-07-23 — every creation
 // reported `(not set)` and the alert_funnel_conversion goal (#4298/#7311)
 // could not be attributed to the surface that produced it. `cta_surface`
 // IS registered; `alert_surface` stays for the PostHog queries that read it.
 cta_surface: surface,
 alert_auth_path: details.authPath || 'direct',
 });
 },

 trackJobAlertDeleted: () => {
 log('job_alert_deleted', {});
 },

 /** Issue #4298 follow-up fix: alert management pause/resume toggle in
  * /profilo/ and /preferenze-newsletter/. `nextPaused: true` = paused,
  * `false` = resumed. */
 trackJobAlertPauseToggled: (nextPaused: boolean) => {
 log('job_alert_pause_toggled', { alert_paused: nextPaused });
 },

 /**
  * User-intent interaction on a Job Alert conversion surface. Only fire for
  * actions the USER took (click, dismiss, accept, success, error).
  * Rendering / auto-expand / impressions belong in `trackJobAlertCtaShown`
  * — keeping the two separate stops `auto_expand` from inflating "open"
  * counts during funnel analysis.
  */
 trackJobAlertCtaClick: (
 // The CompanyAlert (#5012) surfaces report apart because the question each
 // one answers differs: 'company_follow_button' is the unlocked job detail,
 // 'company_follow_gate' the auth-gated one (there the CTA competes with the
 // sign-in for a single click — cannibalisation is invisible if they share a
 // name), 'company_follow_expired' and 'company_follow_orphan' the two dead-ad
 // views where following is the only conversion left, 'company_follow_profile'
 // the SSG employer page, 'company_follow_below_floor' its thin
 // under-MIN_ACTIVE_JOBS variant and 'company_follow_city' the per-employer
 // «aziende che assumono» city hub and 'company_follow_hub' the static
 // company-employer hub. The union is mirrored by CompanyFollowSurface
 // in components/community/CompanyFollowCta.tsx.
 //
 // 'company_follow_suggestion' (fase 3) is the «altre aziende da seguire» block
 // at the bottom of /aziende-seguite/, and it is the only surface where the SITE
 // picked the employer rather than the reader arriving on one. Its click-through
 // is the only feedback there is on the ranking in
 // services/employerSuggestions.ts, whose entire input is how many ads an
 // employer has open and whether you already follow it — folding it into
 // 'company_follow_button' would leave that criterion unmeasurable.
 surface: 'sticky_banner' | 'end_card' | 'inline_card' | 'job_detail_prompt' | 'job_detail_button' | 'job_detail_anonymous' | 'job_match_pill' | 'job_board_filters' | 'saved_jobs_nudge' | 'company_follow_button' | 'company_follow_gate' | 'company_follow_profile' | 'company_follow_below_floor' | 'company_follow_orphan' | 'company_follow_expired' | 'company_follow_city' | 'company_follow_hub' | 'company_follow_suggestion',
 action: 'open' | 'dismiss' | 'accept' | 'success' | 'error',
 keyword?: string,
 ) => {
 log('job_alert_cta_click', {
 cta_surface: surface,
 cta_action: action,
 // Same class as `alert_keywords` below: this can be the reader's own typed
 // job-search keyword, and it was going to both vendors with nothing but a
 // length cap (#5196). Redacted with the capitalised-name heuristic OFF, for
 // the measured reason given on `search_term` — capitalised job titles are
 // the content here, not people. Redaction before truncation, never after:
 // truncating first can cut an identifier in half and ship the identifying
 // half.
 cta_keyword: redactPersonalData(keyword || '', { inferNamesFromCapitalisation: false }).text.slice(0, 80),
 });
 },

 /**
  * Auth-handoff diagnostics for a parked alert intent. These stages stay out
  * of the shown→created goal denominator; they explain where an anonymous
  * conversion stops without pretending that opening a sign-in prompt created
  * an alert.
  */
 trackJobAlertAuthHandoff: (
  surface: 'inline_card' | 'job_detail_button' | 'job_detail_anonymous' | 'job_board_filters' | 'end_card' | 'sticky_banner' | 'saved_jobs_nudge' | 'post_auth_auto',
  stage: 'pending_saved' | 'prompt_shown' | 'email_requested' | 'dismissed' | 'replay_started' | 'replay_succeeded' | 'replay_failed',
  keyword?: string,
 ) => {
  // This diagnostic is new measurement, so keep it Firebase/GA4-only. The
  // generic `log` helper mirrors new events to the historical PostHog stream.
  logFirebaseOnly('job_alert_auth_handoff', {
   cta_surface: surface,
   auth_stage: stage,
   cta_keyword: redactPersonalData(keyword || '', { inferNamesFromCapitalisation: false }).text.slice(0, 80),
  });
 },

 /**
  * Impression event: the surface became visible to the user without any
  * explicit action. Was previously folded into `job_alert_cta_click` with
  * `action='shown'` / `'auto_expand'`; split out so the click event stays
  * intent-only.
  */
 trackJobAlertCtaShown: (
 surface: 'sticky_banner' | 'end_card' | 'inline_card' | 'job_detail_prompt' | 'job_match_pill' | 'job_board_filters' | 'job_detail_button' | 'job_detail_anonymous' | 'saved_jobs_nudge' | 'calculator_results' | 'company_follow_button',
 keyword?: string,
 ) => {
 log('job_alert_cta_shown', {
 cta_surface: surface,
 // Redacted for the same reason as in `trackJobAlertCtaClick` above.
 cta_keyword: redactPersonalData(keyword || '', { inferNamesFromCapitalisation: false }).text.slice(0, 80),
 });
 },

 /**
  * Passive visibility of the inline alert card. The board keeps this utility
  * available after the first results even when no search intent exists, but
  * that view must stay outside `alert_funnel_conversion`'s CTA denominator.
  * It is deliberately a different event from `job_alert_cta_shown`; the
  * campaign goal allowlist only includes the latter.
  */
 trackJobAlertPassiveView: (
 surface: 'inline_card',
 keyword?: string,
 ) => {
 log('job_alert_card_passive_view', {
 cta_surface: surface,
 cta_keyword: redactPersonalData(keyword || '', { inferNamesFromCapitalisation: false }).text.slice(0, 80),
 });
 },

  /**
   * Diagnostic: the job-detail alert prompt was eligible to evaluate but was
  * suppressed before becoming visible, with the reason. Lets us see in GA4
  * exactly which guard drops the prompt (e.g. `no_auth` from a failed
  * newsletter autologin, `get_alerts_failed` from a degraded Firestore read)
  * instead of inferring it from a zero impression count.
  */
 trackJobAlertCtaSkipped: (
 surface: 'job_detail_prompt' | 'job_board_filters' | 'sticky_banner' | 'end_card' | 'job_detail_button' | 'inline_card',
 reason:
 | 'no_auth'
 | 'no_category'
 | 'gating_capped'
 | 'get_alerts_failed'
 | 'already_subscribed'
 | 'quota_full',
 ) => {
 log('job_alert_cta_skipped', {
 cta_surface: surface,
 skip_reason: reason,
 });
 },

 /**
 * Job-match ranking block (job board, profile-derived sector/canton/
 * experience signals) became visible with at least one matched job.
 */
 trackJobMatchImpression: (matchedCount: number) => {
 log('job_match_impression', { matched_count: matchedCount });
 },

 /** User opened a job whose personal score included a job-match signal. */
 trackJobMatchClick: (topSignal: string, score: number) => {
 log('job_match_click', {
 match_top_signal: topSignal || '(none)',
 match_score: score,
 });
 },

 /**
 * The one-tap "Avvisami per ruoli come questo" CTA (job-match personalization
 * pill, profile from `services/jobMatchProfile.ts`) successfully created a
 * job alert — issue #3650. Fired only on success, alongside the generic
 * `trackJobAlertCreated({ surface: 'job_match_pill' })` call (kept separate
 * so this specific funnel's conversion can be queried in isolation from the
 * aggregate alert-creation event).
 */
 trackJobMatchAlertSignup: (category: string, cantonCode: string | null) => {
 log('job_match_alert_signup', {
 match_category: (category || '(none)').slice(0, 80),
 match_canton: cantonCode || '(none)',
 });
 },

 /** Calculator↔job-board bridge (issue #4307): "netto stimato" widget became visible on a job detail. */
 trackJobNetWidgetImpression: (jobId: string) => {
 log('job_net_widget_impression', { job_id: jobId });
 },

 /** Calculator↔job-board bridge (issue #4307): user tapped a "netto stimato" widget row/CTA. */
 trackJobNetWidgetClick: (jobId: string, variant: 'frontaliere' | 'resident' | 'cta') => {
 log('job_net_widget_click', { job_id: jobId, widget_variant: variant });
 },

 /** Calculator↔job-board bridge (issue #4307): calculator landed pre-filled via a deep-link (?reddito=&cantone=). */
 trackCalculatorDeepLinkArrival: (source: string) => {
 log('calculator_deep_link_arrival', { arrival_source: source });
 },

 /** Calculator↔job-board bridge (issue #4307): user clicked the reverse-bridge "Offerte nella tua fascia" block. */
 trackReverseBridgeClick: (canton: string, matchedCount: number) => {
 log('calculator_reverse_bridge_click', { bridge_canton: canton, bridge_matched_count: matchedCount });
 },

 /**
  * Escape hatch for telemetry modules that emit their own event name and
  * payload rather than going through a named `track*` wrapper — currently
  * `services/webVitals.ts` (Core Web Vitals) and `services/mobileUxMonitor.ts`.
  *
  * It exists because both of those modules already called `Analytics.log(...)`
  * and this object never exposed it. They wrote `(Analytics as any).log?.(…)`,
  * so the optional call resolved to `undefined` and silently did nothing:
  * measured 2026-08-07, GA4 had received ZERO `web_vitals` and ZERO
  * `mobile_ux` events in 90 days, while `dead_click` — which calls the
  * module-private `log()` directly — had 8,477. The CWV telemetry looked
  * implemented, shipped in the bundle, cost users the `web-vitals` download,
  * and reported nothing.
  *
  * Prefer a named `track*` wrapper for new events; use this only when the
  * event name is genuinely dynamic.
  */
 log: (eventName: string, params?: Record<string, any>) => {
 log(eventName, params);
 },
};

// ─── Protect Analytics methods from external modification ──────
// Some browser extensions and ad blockers iterate over window/module objects
// and delete or overwrite properties that look analytics-related (e.g.,
// "trackEvent", "trackPageView"). This causes "x.trackEvent is not a function"
// errors in production (~24 errors/month from ~18 users).
// By making all function properties non-configurable and non-writable, we
// prevent external code from stripping them while still allowing
// `isInitialized` (a boolean) to be mutated by `init()`.
for (const key of Object.keys(Analytics)) {
 if (typeof (Analytics as any)[key] === 'function') {
 Object.defineProperty(Analytics, key, {
 writable: false,
 configurable: false,
 });
 }
}
