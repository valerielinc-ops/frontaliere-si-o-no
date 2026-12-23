// @vitest-environment jsdom
/**
 * hooks/useAdsConsentReprompt.ts: the re-ask code is loaded only for a visitor
 * who refused.
 */
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runner = vi.hoisted(() => ({ loaded: 0, start: vi.fn(), enterPage: vi.fn(), stop: vi.fn() }));

vi.mock('@/services/adsConsentRepromptRunner', () => {
  runner.loaded += 1;
  return {
    startAdsConsentReprompt: (landing: string) => {
      runner.start(landing);
      return { enterPage: runner.enterPage, stop: runner.stop };
    },
  };
});
vi.mock('@/hooks/useSeoPageTracking', () => ({ SEO_TRACKING_PUSH_EVENT: 'test:push', SEO_TRACKING_REPLACE_EVENT: 'test:replace' }));

import { useAdsConsentReprompt } from '@/hooks/useAdsConsentReprompt';
import { denyAdsConsent, grantAdsConsent } from '@/services/adsConsent';

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe('useAdsConsentReprompt', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete (window as { __ftAdsConsentDecision?: unknown }).__ftAdsConsentDecision;
    delete (window as { __ftAdsConsentDecisionAt?: unknown }).__ftAdsConsentDecisionAt;
    runner.start.mockClear();
    runner.enterPage.mockClear();
    runner.stop.mockClear();
  });
  afterEach(cleanup);

  // Order matters: a module, once loaded, stays loaded for the whole file.
  it.each([['has not answered', null], ['accepted', 'granted']])('loads nothing for who %s', async (_name, consent) => {
    if (consent) window.localStorage.setItem('frontaliere_ads_consent', consent);
    renderHook(() => useAdsConsentReprompt(false));
    window.dispatchEvent(new Event('popstate'));
    grantAdsConsent();
    await settle();
    expect(runner.loaded).toBe(0);
    expect(runner.start).not.toHaveBeenCalled();
  });

  it('loads it when the visitor refuses, so the visit in progress is recorded', async () => {
    renderHook(() => useAdsConsentReprompt(false));
    denyAdsConsent();
    await vi.waitFor(() => expect(runner.enterPage).toHaveBeenCalledTimes(1));
    denyAdsConsent();
    await settle();
    expect(runner.start).toHaveBeenCalledTimes(1);
  });

  it('loads it at once for a stored refusal, and stops it on unmount', async () => {
    window.localStorage.setItem('frontaliere_ads_consent', 'denied');
    const { unmount } = renderHook(() => useAdsConsentReprompt(false));
    await vi.waitFor(() => expect(runner.enterPage).toHaveBeenCalledTimes(1));
    unmount();
    expect(runner.stop).toHaveBeenCalledTimes(1);
  });

  it('waits while a sign-in is running', async () => {
    window.localStorage.setItem('frontaliere_ads_consent', 'denied');
    renderHook(() => useAdsConsentReprompt(true));
    await settle();
    expect(runner.start).not.toHaveBeenCalled();
  });
});
