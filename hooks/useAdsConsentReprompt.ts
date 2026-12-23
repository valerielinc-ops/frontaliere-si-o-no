/**
 * useAdsConsentReprompt — tells services/adsConsentRepromptRunner.ts about the
 * landing page and every SPA navigation to another path. The runner is loaded
 * only for a visitor who refused, at once or when the refusal is given, off the
 * first-render path; `suspended` holds it while a sign-in is running.
 */
import { useEffect } from 'react';

import { ADS_CONSENT_DENIED, getAdsConsent, onAdsConsentChange } from '@/services/adsConsent';
import { SEO_TRACKING_PUSH_EVENT, SEO_TRACKING_REPLACE_EVENT } from './useSeoPageTracking';

const ROUTE_EVENTS = ['popstate', SEO_TRACKING_PUSH_EVENT, SEO_TRACKING_REPLACE_EVENT] as const;

// The navigation entry keeps the address the document was loaded with, even
// after App has removed email-link or payment parameters from the bar.
const LANDING_HREF = typeof window === 'undefined'
  ? ''
  : (window.performance?.getEntriesByType?.('navigation')[0]?.name || window.location.href);

export function useAdsConsentReprompt(suspended: boolean): void {
  useEffect(() => {
    if (suspended || typeof window === 'undefined') return undefined;
    let cancelled = false;
    let loading = false;
    let runner: { enterPage(): void; stop(): void } | null = null;
    let path = '';
    const onRoute = () => {
      if (!runner || window.location.pathname === path) return;
      path = window.location.pathname;
      runner.enterPage();
    };
    const load = () => {
      if (loading) return;
      loading = true;
      for (const name of ROUTE_EVENTS) window.addEventListener(name, onRoute);
      import('@/services/adsConsentRepromptRunner')
        .then((mod) => {
          if (cancelled) return;
          runner = mod.startAdsConsentReprompt(LANDING_HREF);
          onRoute();
        })
        .catch(() => { /* without the module nobody is asked again */ });
    };
    let unsubscribe = () => {};
    if (getAdsConsent() === ADS_CONSENT_DENIED) load();
    else unsubscribe = onAdsConsentChange((value) => { if (value === ADS_CONSENT_DENIED) load(); });
    return () => {
      cancelled = true;
      unsubscribe();
      runner?.stop();
      for (const name of ROUTE_EVENTS) window.removeEventListener(name, onRoute);
    };
  }, [suspended]);
}
