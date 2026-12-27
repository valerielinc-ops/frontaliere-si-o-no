import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

/** GIS draws its button when its script arrives, long after it was asked for. */
const gis = vi.hoisted(() => ({ delayMs: 3000, draws: true }));
const drawLate = vi.hoisted(() => (container: HTMLElement) => new Promise<boolean>((resolve) => {
  setTimeout(() => {
    if (gis.draws) container.append(Object.assign(document.createElement('span'), { id: 'gis-button' }));
    resolve(gis.draws);
  }, gis.delayMs);
}));

vi.mock('@/services/authService', () => ({
  useAuth: () => ({ user: null, loading: false, signIn: vi.fn() }),
  renderGoogleButtonWithReadiness: vi.fn(drawLate),
  renderGoogleButton: vi.fn(async (container: HTMLElement) => { await drawLate(container); }),
  promptOneTap: vi.fn(async () => {}),
  cancelOneTap: vi.fn(),
  eagerAuth: vi.fn(),
  consumeFacebookProfilePrefill: vi.fn(() => null),
  getUserDisplayName: () => '',
  getUserPhotoURL: () => null,
  getAuthEmail: () => null,
  getLinkedProviders: () => [],
  isLinkedInSignInAvailable: vi.fn(async () => false),
  signInWithLinkedIn: vi.fn(),
  signInWithFacebook: vi.fn(),
  reAuthFacebook: vi.fn(),
  deleteCurrentUser: vi.fn(),
}));

import UserProfile from '@/components/pages/UserProfile';

describe('/profilo/ keeps the Google fallback until the GIS button is there', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // The profile also asks for the job slug map: it never needs to answer here.
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    gis.draws = true;
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const mount = () => {
    const { container } = render(<UserProfile />);
    return container.querySelector('[data-google-signin-slot]')!;
  };

  it('drops the fallback when the late button is drawn, not on a timer of its own', async () => {
    const slot = mount();

    await advance(2000);
    expect(slot.querySelector('#gis-button')).toBeNull();
    expect(slot.querySelector('button')).not.toBeNull();

    await advance(1500);
    expect(slot.querySelector('#gis-button')).not.toBeNull();
    // The fallback overlays the container: left there, it would cover the GIS button.
    expect(slot.querySelector('button')).toBeNull();
  });

  it('keeps the fallback when GIS draws nothing', async () => {
    gis.draws = false;
    const slot = mount();

    await advance(5000);
    expect(slot.querySelector('button')).not.toBeNull();
  });
});
