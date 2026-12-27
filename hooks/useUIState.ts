/**
 * useUIState — Manages visual/UI state extracted from App.tsx
 *
 * Handles:
 * - Dark mode (isDarkMode, toggleTheme)
 * - Focus mode
 * - Deferred home widgets (load on first interaction or fallback timer)
 * - Translations readiness gate
 * - Analytics initialization (consent-aware, interaction-deferred)
 * - SPA pageview tracking (pushState/popstate/hashchange)
 */
import { useState, useEffect, useCallback, startTransition } from 'react';
import { initLocale, isTranslationsReady, itReady, loadTabTranslations } from '@/services/i18n';
import { onConsentChange, isAnalyticsGranted } from '@/services/consentService';
import type { ActiveTab } from '@/services/router';
import { enableRuntimeSeo } from '@/hooks/seoHelpers';

import { Analytics, unlockAchievement, fireCalcEntryIfNeeded } from '@/services/analyticsProxy';
import { initPostHog } from '@/services/posthog';
import { invalidateHeaderBiddingOnNavigation } from '@/services/headerBidding';
import { callNativeHistory } from '@/services/nativeHistoryCall';
import { runAfterNextPaint } from '@/services/afterNextPaint';
import { deriveAnalyticsPageContext } from '@/services/analyticsPageContext';
import {
 DECISION_MOMENT_COMPLETED_ATTRIBUTE,
 DECISION_MOMENT_ID_ATTRIBUTE,
 DECISION_MOMENT_BRIDGE_EVENT,
 DECISION_MOMENT_NEXT_ACTION_ATTRIBUTE,
 DECISION_MOMENT_SURFACE_ATTRIBUTE,
 drainDecisionMomentBridgeQueue,
 emitDecisionMomentBridge,
 isDecisionMomentBridgePayload,
 removeDecisionMomentBridgePayload,
} from '@/services/decisionMomentTelemetry';

export interface UIState {
 isDarkMode: boolean;
 isFocusMode: boolean;
 showDeferredHomeWidgets: boolean;
 translationsReady: boolean;
 toggleTheme: () => void;
 setIsFocusMode: (v: boolean) => void;
}

function deferAttributionPageView(path: string): boolean {
 const pageTemplate = deriveAnalyticsPageContext(path).pageTemplate;
 return pageTemplate === 'job_detail' || pageTemplate === 'jobs_company';
}

function readDocumentTitle(): string | undefined {
 const title = typeof document !== 'undefined' ? document.title.trim() : '';
 return title || undefined;
}

/** Route changes update the shell title asynchronously. Wait for a title
 * mutation (or a short bounded fallback) so GA4 does not attach the previous
 * page's title to the new path. */
function trackPageViewAfterNavigation(path: string, options?: { immediate?: boolean }): void {
 if (options?.immediate) {
  Analytics.trackPageView(path, readDocumentTitle());
  return;
 }

 if (typeof document === 'undefined') {
  Analytics.trackPageView(path);
  return;
 }

 const previousTitle = document.title;
 let settled = false;
 let observer: MutationObserver | undefined;
 let timeoutId: number | undefined;
 const finish = () => {
  if (settled) return;
  settled = true;
  observer?.disconnect();
  if (timeoutId !== undefined) window.clearTimeout(timeoutId);
  Analytics.trackPageView(path, readDocumentTitle());
 };

 const titleNode = document.querySelector('title');
 if (typeof MutationObserver !== 'undefined') {
  observer = new MutationObserver(() => {
   if (document.title && document.title !== previousTitle) finish();
  });
  observer.observe(titleNode || document.head, { childList: true, characterData: true, subtree: true });
 }

 // Covers synchronous title changes and environments without MutationObserver.
 const raf = window.requestAnimationFrame;
 if (typeof raf === 'function') {
  raf(() => raf(finish));
 } else {
  window.setTimeout(finish, 0);
 }
 timeoutId = window.setTimeout(finish, 400);
}

export function useUIState(activeTab: ActiveTab): UIState {
 const [translationsReady, setTranslationsReady] = useState(isTranslationsReady);
 const [isDarkMode, setIsDarkMode] = useState(() => document.documentElement.classList.contains('dark'));
 const [isFocusMode, setIsFocusMode] = useState(false);
 const [showDeferredHomeWidgets, setShowDeferredHomeWidgets] = useState(false);

 // Load per-page IT translations: initial tab + on tab switch
 useEffect(() => {
 if (!translationsReady) {
 itReady.then(async () => {
 const tabChunkMap: Record<string, string> = {
 confronti: 'comparatori', fisco: 'fisco', guida: 'guide',
 vita: 'vita', stats: 'stats', blog: 'stats',
 };
 const chunk = tabChunkMap[activeTab];
 if (chunk) await loadTabTranslations(chunk);
 setTranslationsReady(true);
 }).catch(() => {});
 }
 }, [translationsReady]);

 useEffect(() => {
 const tabChunkMap: Record<string, string> = {
 confronti: 'comparatori', fisco: 'fisco', guida: 'guide',
 vita: 'vita', stats: 'stats', blog: 'stats',
 };
 const chunk = tabChunkMap[activeTab];
 if (chunk) loadTabTranslations(chunk).catch(() => {});
 }, [activeTab]);

 // Initialize theme and Analytics
 useEffect(() => {
 // Before the idle, consent-gated web-vitals init: an earlier tap would report as an `unknown` INP target.
 import('@/services/webVitalsAttribution').then(m => m.installInteractionRecorder()).catch(() => {});

 // i18n Init
 initLocale();

 // Theme Init
 if (localStorage.theme === 'dark') {
 setIsDarkMode(true);
 document.documentElement.classList.add('dark');
 } else {
 setIsDarkMode(false);
 document.documentElement.classList.remove('dark');
 }

 // Analytics Init:
 // - immediate if analytics consent already granted
 // - on consent update when user accepts from banner
 // - fallback on first real interaction
 let analyticsReady = false;
 const analyticsEvents: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'scroll', 'touchstart'];
 const listenerOptions: AddEventListenerOptions = { passive: true };
 const cleanupAnalyticsListeners = () => {
 analyticsEvents.forEach((eventName) => {
 window.removeEventListener(eventName, initAnalytics, listenerOptions);
 });
 };
 const initAnalytics = () => {
 if (analyticsReady || !isAnalyticsGranted()) return;
 analyticsReady = true;
 enableRuntimeSeo();
 cleanupAnalyticsListeners();
 // FRO-329: defer heavy analytics/tracking init to idle callback
 // so it doesn't block the main thread during page interaction.
 const run = () => {
 Analytics.init();
 const initialPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
 if (!deferAttributionPageView(initialPath)) Analytics.trackPageView(initialPath, readDocumentTitle());
 // Generic session-init marker (kept for session-level dashboards). The
 // calculator funnel uses `funnel: 'calculator'` instead, emitted via
 // fireCalcEntryIfNeeded — see Phase 4 of the May 18 recovery plan.
 Analytics.trackFunnelStep('entry', { funnel: 'session', source: document.referrer ? 'referral' : 'direct' });
 // Emit `funnel_step:entry` (funnel=calculator) once per session when the
 // initial URL is any calc route — locale root homepage, calc slugs OR SEO
 // variants (e.g. nuovi-frontalieri-oltre-20-km, stipendio-netto-80000-chf)
 // OR sibling calc tools (verifica-congedo-parentale, calcola-previdenza,
 // simula-busta-paga) — see CALC_ROUTE_REGEX in services/analytics.ts.
 // Idempotent via sessionStorage so it never double-fires.
 fireCalcEntryIfNeeded(`${window.location.pathname}${window.location.search}${window.location.hash}`);
 Analytics.initGlobalErrorTracking();
 // PostHog (analytics + sampled session replay) moved here from App.tsx
 // module-eval: eager init loaded posthog-js + the recorder onto the main
 // thread during the React boot, competing with the LCP/TBT critical window
 // on the heaviest SPA route (/cerca-lavoro-ticino/, Lighthouse #2350).
 // Deferring it to this consent-gated idle path keeps it off the boot path;
 // queued captures still flush via ensurePostHog() so no events are lost.
 initPostHog();
 import('@/services/webVitals').then(m => m.initWebVitals()).catch(() => {});
 import('@/services/clarity').then(m => m.initClarity()).catch(() => {});
 };
 const idleWindow = window as Window & {
 requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
 };
 if (typeof idleWindow.requestIdleCallback === 'function') {
 idleWindow.requestIdleCallback(run, { timeout: 3000 });
 } else {
 run();
 }
 };
 analyticsEvents.forEach((eventName) => {
 window.addEventListener(eventName, initAnalytics, listenerOptions);
 });

 if (isAnalyticsGranted()) {
 initAnalytics();
 }

 const unsubscribeConsent = onConsentChange((state) => {
 if (state.analytics) initAnalytics();
 });

 return () => {
 unsubscribeConsent();
 cleanupAnalyticsListeners();
 };
 }, []);

 // Decision-moment telemetry is shared by static SEO pages and the SPA. Static
 // pages can emit before this hook mounts, so drain the bounded queue as well
 // as listening for live events. Explicit data attributes keep click tracking
 // scoped to reviewed decision bridges; no DOM route inference is involved.
 useEffect(() => {
  const seen = new Set<string>();
  const consume = (value: unknown) => {
   if (!isDecisionMomentBridgePayload(value)) return;
   removeDecisionMomentBridgePayload(value);
   const key = `${value.kind}:${value.surface}:${value.id}`;
   if (seen.has(key)) return;
   seen.add(key);
   if (value.kind === 'completed') Analytics.trackDecisionMomentCompleted(value.surface, value.id);
   else Analytics.trackDecisionMomentNextAction(value.surface, value.id);
  };
  const onBridge = (event: Event) => consume((event as CustomEvent<unknown>).detail);
  window.addEventListener(DECISION_MOMENT_BRIDGE_EVENT, onBridge);

  drainDecisionMomentBridgeQueue().forEach(consume);
  document.querySelectorAll<HTMLElement>(`[${DECISION_MOMENT_COMPLETED_ATTRIBUTE}="true"]`).forEach((element) => {
   consume({
    kind: 'completed',
    surface: element.getAttribute(DECISION_MOMENT_SURFACE_ATTRIBUTE),
    id: element.getAttribute(DECISION_MOMENT_ID_ATTRIBUTE),
   });
  });

  const onDecisionMomentClick = (event: MouseEvent) => {
   const target = event.target;
   if (!(target instanceof Element)) return;
   const element = target.closest<HTMLElement>(`[${DECISION_MOMENT_NEXT_ACTION_ATTRIBUTE}]`);
   if (!element) return;
   const payload: unknown = {
    kind: 'next_action',
    surface: element.getAttribute(DECISION_MOMENT_SURFACE_ATTRIBUTE),
    id: element.getAttribute(DECISION_MOMENT_NEXT_ACTION_ATTRIBUTE),
   };
   if (isDecisionMomentBridgePayload(payload)) emitDecisionMomentBridge(payload);
  };
  document.addEventListener('click', onDecisionMomentClick, true);

  return () => {
   window.removeEventListener(DECISION_MOMENT_BRIDGE_EVENT, onBridge);
   document.removeEventListener('click', onDecisionMomentClick, true);
  };
 }, []);

 // Centralized SPA pageview tracking for all route changes
 useEffect(() => {
 const trackCurrentLocation = () => {
  const path = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (!deferAttributionPageView(path)) {
   trackPageViewAfterNavigation(path, { immediate: trackImmediately });
  }
 // Also emit calc-funnel entry if the new route is any calc URL and we
 // haven't fired it yet this session (deduped via sessionStorage). This
 // covers in-SPA navigation into the calculator from any other tab.
 fireCalcEntryIfNeeded(`${window.location.pathname}${window.location.search}${window.location.hash}`);
 // Header bidding (services/headerBidding.ts) keys its Prebid ad-unit
 // codes off each GPT slot's div id, which is NOT scoped to a route —
 // this is a hand-rolled-router SPA with no full page reload between
 // routes. Purge any ad-unit codes an auction has already run for on
 // every real navigation so a stale cached bid can never outlive the
 // route it was requested for (issue #2860 item 3). No-op when
 // header bidding is disabled or no auction has run yet.
 invalidateHeaderBiddingOnNavigation();
 };

 const originalPushState = history.pushState;
 const trackImmediately = typeof originalPushState !== 'function';

 history.pushState = function (...args) {
 // Defensive guard (issue #4304, hardened #5606): a live PostHog cluster
 // showed "Cannot read properties of undefined (reading 'apply')" here.
 // history.pushState/replaceState is also independently patched by
 // useSeoPageTracking on the same App tree — under React StrictMode
 // double-invocation or an interleaved mount/unmount ordering, the
 // captured `originalPushState` reference can go stale. callNativeHistory
 // falls back to History.prototype.pushState and never throws even if
 // that is unavailable too (#5606: the fallback itself was not
 // crash-proof) — a no-op here would silently freeze the SPA URL for the
 // whole session (broken back/refresh/share, pageviews tracked with a
 // stale pathname), but a thrown TypeError is strictly worse.
 const ret = callNativeHistory('pushState', originalPushState, this ?? window.history, args);
 trackCurrentLocation();
 return ret;
 } as History['pushState'];

 // NOTE: replaceState is NOT monkey-patched. App.tsx calls replaceState
 // for URL cleanup (newsletter params, OAuth redirects, legacy paths) —
 // those are not real navigations and should not fire pageview events.

 window.addEventListener('popstate', trackCurrentLocation);
 window.addEventListener('hashchange', trackCurrentLocation);

 return () => {
 history.pushState = originalPushState;
 window.removeEventListener('popstate', trackCurrentLocation);
 window.removeEventListener('hashchange', trackCurrentLocation);
 };
 }, []);

 // Defer non-essential widgets to improve first paint on mobile
 useEffect(() => {
 let done = false;
 const complete = () => {
 if (done) return;
 done = true;
 events.forEach((eventName) => window.removeEventListener(eventName, complete, listenerOptions));
 clearTimeout(timer);
 // The first tap on a page still loading must not pay for a re-render of the
 // whole App: the tap is painted first, then the widgets arrive in a
 // transition.
 runAfterNextPaint(() => startTransition(() => setShowDeferredHomeWidgets(true)));
 };
 const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'touchstart'];
 const listenerOptions: AddEventListenerOptions = { passive: true };
 events.forEach((eventName) => window.addEventListener(eventName, complete, listenerOptions));
 const timer = window.setTimeout(complete, 7000);
 if (typeof requestIdleCallback === 'function') {
 requestIdleCallback(complete, { timeout: 7000 });
 }
 return () => {
 events.forEach((eventName) => window.removeEventListener(eventName, complete, listenerOptions));
 clearTimeout(timer);
 };
 }, []);

 // toggleTheme uses functional setter to avoid stale closure
 const toggleTheme = useCallback(() => {
 setIsDarkMode(prev => {
 const newMode = !prev;
 Analytics.trackSettingsChange('theme', newMode ? 'dark' : 'light');
 if (newMode) unlockAchievement('dark_mode_fan');
 if (newMode) {
 document.documentElement.classList.add('dark');
 localStorage.theme = 'dark';
 } else {
 document.documentElement.classList.remove('dark');
 localStorage.theme = 'light';
 }
 return newMode;
 });
 }, []);

 return {
 isDarkMode,
 isFocusMode,
 showDeferredHomeWidgets,
 translationsReady,
 toggleTheme,
 setIsFocusMode,
 };
}
