// @vitest-environment jsdom

/**
 * Google One Tap under FedCM, run through the real authService.
 *
 * GIS logs `FedCM get() rejects with NetworkError` when the browser refuses
 * the credential request and `... AbortError` when GIS aborts it on a page
 * click (tap-outside). The page must keep tap-outside off under FedCM, react
 * to the refusal (skipped moment) by leaving the browser alone across page
 * loads, and keep the legacy iframe prompt free of a moment listener.
 *
 * Each `loadPage()` re-imports the modules, as a new page load would: module
 * state starts over and only localStorage carries the cooldown across.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@/services/authService');

vi.mock('firebase/auth', () => ({
  getAuth: vi.fn(() => ({ currentUser: null, authStateReady: async () => undefined, config: { apiKey: 'k' } })),
  setPersistence: vi.fn(async () => undefined),
  browserLocalPersistence: {},
  GoogleAuthProvider: { credential: vi.fn(() => ({})) },
  signInWithCredential: vi.fn(async () => ({
    user: {
      uid: 'uid-onetap',
      email: 'reader@example.test',
      emailVerified: true,
      displayName: 'Reader Test',
      photoURL: null,
      providerData: [{ providerId: 'google.com' }],
    },
  })),
}));

vi.mock('firebase/firestore', () => ({
  getFirestore: vi.fn(() => ({})),
  collection: vi.fn(() => ({})),
  doc: vi.fn(() => ({})),
  getDoc: vi.fn(async () => ({ exists: () => false, data: () => undefined })),
  setDoc: vi.fn(async () => undefined),
  addDoc: vi.fn(async () => ({ id: 'evt' })),
  increment: vi.fn(() => ({})),
  serverTimestamp: vi.fn(() => '__ts__'),
  deleteField: vi.fn(() => '__delete__'),
}));

type Moment = { isSkippedMoment: () => boolean; isDismissedMoment: () => boolean };
type GisConfig = { callback: (response: { credential: string; select_by?: string }) => Promise<void>; cancel_on_tap_outside?: boolean };

const SKIPPED: Moment = { isSkippedMoment: () => true, isDismissedMoment: () => false };
const DISMISSED: Moment = { isSkippedMoment: () => false, isDismissedMoment: () => true };

async function loadPage({ fedcm }: { fedcm: boolean }) {
  vi.resetModules();
  const win = window as unknown as Record<string, unknown>;
  if (fedcm) win.IdentityCredential = function IdentityCredential() {};
  else delete win.IdentityCredential;

  let config: GisConfig | null = null;
  const prompt = vi.fn();
  win.google = {
    accounts: {
      id: {
        initialize: (c: GisConfig) => { config = c; },
        prompt,
        cancel: vi.fn(),
        disableAutoSelect: vi.fn(),
        renderButton: vi.fn(),
      },
    },
  };
  const firebase = await import('@/services/firebase');
  vi.mocked(firebase.getConfigValue).mockResolvedValue('google-client-id');
  const auth = await import('@/services/authService');
  return { auth, prompt, config: () => config };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  document.head.querySelectorAll('script[src*="accounts.google.com/gsi/client"]').forEach((s) => s.remove());
  const script = document.createElement('script');
  script.src = 'https://accounts.google.com/gsi/client';
  document.head.appendChild(script);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('One Tap under FedCM', () => {
  it('keeps tap-outside off, so a page click does not abort the browser request', async () => {
    const page = await loadPage({ fedcm: true });
    await page.auth.promptOneTap();
    expect(page.prompt).toHaveBeenCalledTimes(1);
    expect(page.config()?.cancel_on_tap_outside).toBe(false);
  });

  it('a refused prompt is not asked again on the next page load', async () => {
    const first = await loadPage({ fedcm: true });
    await first.auth.promptOneTap();
    const listener = first.prompt.mock.calls[0][0] as (m: Moment) => void;
    expect(typeof listener).toBe('function');
    listener(SKIPPED);

    const next = await loadPage({ fedcm: true });
    await next.auth.promptOneTap({ surface: 'job_gate_modal' });
    expect(next.prompt).not.toHaveBeenCalled();
  });

  it('a dismissal releases the prompt without a cooldown', async () => {
    const page = await loadPage({ fedcm: true });
    await page.auth.promptOneTap();
    (page.prompt.mock.calls[0][0] as (m: Moment) => void)(DISMISSED);

    await page.auth.promptOneTap({ surface: 'job_gate_inline' });
    expect(page.prompt).toHaveBeenCalledTimes(2);
  });

  it('a Google sign-in after a refusal lets One Tap ask again', async () => {
    const first = await loadPage({ fedcm: true });
    await first.auth.promptOneTap();
    (first.prompt.mock.calls[0][0] as (m: Moment) => void)(SKIPPED);
    // The user signs in with the rendered Google button instead.
    await first.config()!.callback({ credential: 'jwt', select_by: 'btn' });

    const next = await loadPage({ fedcm: true });
    await next.auth.promptOneTap();
    expect(next.prompt).toHaveBeenCalledTimes(1);
  });
});

describe('One Tap with the legacy iframe prompt', () => {
  it('keeps tap-outside on and passes no moment listener', async () => {
    const page = await loadPage({ fedcm: false });
    await page.auth.promptOneTap();
    expect(page.config()?.cancel_on_tap_outside).toBe(true);
    expect(page.prompt).toHaveBeenCalledTimes(1);
    expect(page.prompt.mock.calls[0][0]).toBeUndefined();
  });
});
