// @vitest-environment jsdom
/**
 * The pieces of «Accedi e paga»: the marker that carries the choice across the Google sign-in, how a sign-in
 * ends, the button, and authService telling a refusal apart from a closed popup.
 */
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AssistedApplicationSignInButton from '@/components/community/AssistedApplicationSignInButton';
import {
  ASSISTED_CHECKOUT_AUTH_RESUME_TTL_MS,
  consumeAssistedCheckoutAuthResume,
  readAssistedCheckoutAuthResume,
  saveAssistedCheckoutAuthResume,
  signInWithGoogleInPlace,
} from '@/services/assistedApplicationAuthResume';

vi.unmock('@/services/authService');
vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({ t: (key: string, params?: Record<string, string>) => (params?.price ? `${key} ${params.price}` : key) }),
  useLocale: () => ['it', () => {}],
}));
const popup = vi.hoisted(() => vi.fn());
vi.mock('firebase/auth', () => ({
  getAuth: vi.fn(() => ({ currentUser: null, authStateReady: async () => undefined, config: { apiKey: 'k' } })),
  setPersistence: vi.fn(async () => undefined),
  browserLocalPersistence: {},
  GoogleAuthProvider: class { setCustomParameters() {} },
  signInWithPopup: popup,
}));

beforeEach(() => {
  sessionStorage.clear();
  popup.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the resume marker', () => {
  it('is used once, only for its own job, and keeps what was chosen', () => {
    saveAssistedCheckoutAuthResume('job-1', { source: 'offerwall_fallback', paymentOption: 'on_submission' });
    expect(consumeAssistedCheckoutAuthResume('job-2')).toBe(false);
    expect(readAssistedCheckoutAuthResume()).toMatchObject({ jobId: 'job-1', source: 'offerwall_fallback', paymentOption: 'on_submission' });
    expect(consumeAssistedCheckoutAuthResume('job-1')).toBe(true);
    expect(consumeAssistedCheckoutAuthResume('job-1')).toBe(false);
  });

  it('expires', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    saveAssistedCheckoutAuthResume('job-1', { source: 'rewarded' });
    now.mockReturnValue(1_000_000 + ASSISTED_CHECKOUT_AUTH_RESUME_TTL_MS + 1);
    expect(readAssistedCheckoutAuthResume()).toBeNull();
    now.mockReturnValue(1_000_000);
    expect(consumeAssistedCheckoutAuthResume('job-1')).toBe(false);
  });
});

describe('how the sign-in in place ends', () => {
  it('tells apart a sign-in, a refusal, a closed popup and a redirect', async () => {
    await expect(signInWithGoogleInPlace(async () => ({ uid: 'u' }))).resolves.toBe('signed_in');
    await expect(signInWithGoogleInPlace(async (_a, onError) => { onError?.(); return null; })).resolves.toBe('failed');
    await expect(signInWithGoogleInPlace(async () => { throw new Error('popup'); })).resolves.toBe('failed');
    await expect(signInWithGoogleInPlace(undefined)).resolves.toBe('failed');
    await expect(signInWithGoogleInPlace(async () => null)).resolves.toBe('cancelled');
    await expect(signInWithGoogleInPlace(async () => {
      sessionStorage.setItem('auth_redirect_provider', 'google');
      return null;
    })).resolves.toBe('redirecting');
    // The mark of an earlier redirect that never came back is not this sign-in's.
    await expect(signInWithGoogleInPlace(async () => null)).resolves.toBe('cancelled');
  });
});

describe('the button in place of the form', () => {
  it('names the price for the immediate payment only', () => {
    const onClick = vi.fn();
    const view = render(<AssistedApplicationSignInButton option="now" price="2,99 €" busy={false} onClick={onClick} />);
    fireEvent.click(screen.getByTestId('assisted-application-sign-in'));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByTestId('assisted-application-sign-in').textContent).toContain('jobBoard.assisted.signInAndPay 2,99 €');
    view.rerender(<AssistedApplicationSignInButton option="on_submission" price="2,99 €" busy={false} onClick={onClick} />);
    expect(screen.getByTestId('assisted-application-sign-in').textContent).toBe('jobBoard.assisted.signInAndContinue');
  });
});

describe('signInWithGoogle', () => {
  it('reports a refusal to its caller, not a popup the candidate closed', async () => {
    const { signInWithGoogle } = await import('@/services/authService');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const onError = vi.fn();

    popup.mockRejectedValueOnce(Object.assign(new Error('closed'), { code: 'auth/popup-closed-by-user' }));
    await expect(signInWithGoogle(undefined, onError)).resolves.toBeNull();
    expect(popup).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();

    popup.mockRejectedValueOnce(Object.assign(new Error('blocked'), { code: 'auth/popup-blocked' }));
    await signInWithGoogle(undefined, onError);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
