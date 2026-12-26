import { useEffect, useRef } from 'react';

import {
  ADS_CONSENT_GRANTED,
  getAdsConsent,
  getAdsConsentDecisionAt,
  isAdsConsentGranted,
  onAdsConsentChange,
  type AdsConsentValue,
} from '@/services/adsConsent';
import {
  retryPendingApplicationConciergeMetaConsent,
  syncApplicationConciergeMetaConsent,
  type ApplicationConciergeAuthUser,
} from '@/services/applicationConciergeCheckout';
import {
  clearMetaAttributionCookies,
  canTrackMetaPixelForCurrentDocument,
  isMetaPixelTargetPage,
  META_PIXEL_ID,
  trackMetaPixelEvent,
  type MetaPixelFunction,
} from '@/services/metaPixel';
import { SEO_TRACKING_PUSH_EVENT, SEO_TRACKING_REPLACE_EVENT } from './useSeoPageTracking';

const ROUTE_EVENTS = ['popstate', SEO_TRACKING_PUSH_EVENT, SEO_TRACKING_REPLACE_EVENT] as const;

type MetaPixelWindow = Window & {
  fbq?: MetaPixelFunction;
  _fbq?: MetaPixelFunction;
  __ftMetaPixelInitialized?: boolean;
  __ftMetaPixelLastTrackedPath?: string | null;
  __ftMetaPixelLastViewContentPath?: string | null;
  __FT_META_PIXEL_DISABLED__?: boolean;
};

function isMetaPixelSite(): boolean {
  return window.location.hostname === 'frontaliereticino.ch';
}

function trackTargetViewContent(): void {
  const pixelWindow = window as MetaPixelWindow;
  const currentPath = window.location.pathname.replace(/\/+$/, '') || '/';
  if (pixelWindow.__ftMetaPixelLastViewContentPath === currentPath) return;
  if (trackMetaPixelEvent('ViewContent', {
    content_type: 'product',
    content_ids: ['application-concierge-30d-10'],
    content_name: 'Servizio candidature assistite',
    value: 39.99,
    currency: 'EUR',
  })) {
    pixelWindow.__ftMetaPixelLastViewContentPath = currentPath;
  }
}

function initializeAndTrackPageView(): void {
  const pixelWindow = window as MetaPixelWindow;
  let fbq = pixelWindow.fbq;

  if (!fbq) {
    // A static noscript beacon cannot read adsConsent and would bypass the
    // site's fail-closed advertising-consent gate.
    const stub = ((...args: unknown[]) => {
      if (stub.callMethod) stub.callMethod.apply(stub, args);
      else stub.queue.push(args);
    }) as MetaPixelFunction;
    stub.queue = [];
    stub.push = stub;
    stub.loaded = true;
    stub.version = '2.0';
    pixelWindow.fbq = stub;
    if (!pixelWindow._fbq) pixelWindow._fbq = stub;

    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://connect.facebook.net/en_US/fbevents.js';
    script.dataset.ftMetaPixel = '1';
    const firstScript = document.getElementsByTagName('script')[0];
    if (firstScript?.parentNode) firstScript.parentNode.insertBefore(script, firstScript);
    else document.head.appendChild(script);
    fbq = stub;
  }

  if (!pixelWindow.__ftMetaPixelInitialized) {
    // No automatic click or metadata events (they cost 66-164 ms per tap): must precede `init`,
    // as in META_PIXEL_LOADER_CONTENT.
    fbq('set', 'autoConfig', false, META_PIXEL_ID);
    fbq('init', META_PIXEL_ID);
    pixelWindow.__ftMetaPixelInitialized = true;
  }
  fbq('consent', 'grant');
  fbq('track', 'PageView');
  if (isMetaPixelTargetPage()) {
    trackTargetViewContent();
  }
}

function revokeMetaPixelConsent(): void {
  const pixelWindow = window as MetaPixelWindow;
  pixelWindow.__ftMetaPixelLastTrackedPath = null;
  pixelWindow.__ftMetaPixelLastViewContentPath = null;
  if (pixelWindow.__ftMetaPixelInitialized && pixelWindow.fbq) {
    if (Array.isArray(pixelWindow.fbq.queue)) {
      pixelWindow.fbq.queue = pixelWindow.fbq.queue.filter((call) => call[0] !== 'track');
    }
    pixelWindow.fbq('consent', 'revoke');
  }
  clearMetaAttributionCookies();
}

/** Load Meta Pixel across the canonical site after explicit advertising
 * consent, track service funnel views on the concierge landing routes, and sync
 * consent for verified purchases when an authenticated user is present. */
export function useMetaPixelPageView(
  authUser?: ApplicationConciergeAuthUser | null,
): void {
  const lastTrackedPath = useRef<string | null>(null);

  useEffect(() => {
    const syncServerConsent = (decision: AdsConsentValue | null): void => {
      if (!decision) {
        void retryPendingApplicationConciergeMetaConsent(authUser).catch(() => {});
        return;
      }
      const decisionAtMs = getAdsConsentDecisionAt();
      if (!decisionAtMs) return;
      void syncApplicationConciergeMetaConsent(authUser, decision, decisionAtMs).catch(() => {
        // The pending decision stays in local storage for retry on focus, reconnect or sign-in.
      });
    };
    const syncCurrentConsent = (): void => syncServerConsent(getAdsConsent());
    const retryPendingConsent = (): void => {
      void retryPendingApplicationConciergeMetaConsent(authUser).catch(() => {});
    };
    const unsubscribe = onAdsConsentChange(syncServerConsent);
    window.addEventListener('online', retryPendingConsent);
    window.addEventListener('focus', retryPendingConsent);
    syncCurrentConsent();
    return () => {
      unsubscribe();
      window.removeEventListener('online', retryPendingConsent);
      window.removeEventListener('focus', retryPendingConsent);
    };
  }, [authUser]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const syncRoute = (): void => {
      if (!isMetaPixelSite() || !isAdsConsentGranted()) return;
      if (!canTrackMetaPixelForCurrentDocument()) return;

      const pixelWindow = window as MetaPixelWindow;
      const currentPath = window.location.pathname.replace(/\/+$/, '') || '/';
      const isTargetPage = isMetaPixelTargetPage();
      if (!isTargetPage) pixelWindow.__ftMetaPixelLastViewContentPath = null;

      if (lastTrackedPath.current === currentPath) {
        if (isTargetPage) trackTargetViewContent();
        return;
      }
      if (pixelWindow.__ftMetaPixelLastTrackedPath === currentPath) {
        lastTrackedPath.current = currentPath;
        if (isTargetPage) trackTargetViewContent();
        return;
      }

      try {
        initializeAndTrackPageView();
        lastTrackedPath.current = currentPath;
        pixelWindow.__ftMetaPixelLastTrackedPath = currentPath;
      } catch {
        // Pixel failures must not affect page rendering or navigation.
      }
    };

    const onConsentChange = (decision: AdsConsentValue | null): void => {
      if (decision !== ADS_CONSENT_GRANTED) {
        lastTrackedPath.current = null;
        try {
          revokeMetaPixelConsent();
        } catch {
          // A consent revocation must not affect page rendering or navigation.
        }
        return;
      }
      syncRoute();
    };

    const unsubscribe = onAdsConsentChange(onConsentChange);
    for (const eventName of ROUTE_EVENTS) window.addEventListener(eventName, syncRoute);
    syncRoute();

    return () => {
      unsubscribe();
      for (const eventName of ROUTE_EVENTS) window.removeEventListener(eventName, syncRoute);
    };
  }, []);
}
