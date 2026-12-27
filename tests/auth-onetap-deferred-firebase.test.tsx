/**
 * On phones Firebase Auth loads for One Tap only where there may be a user to
 * find, and it lets the first interaction be served before useAuth starts it;
 * where sign-in opens a popup nothing is put off. Run through the real
 * authService: every trace of a session or of a sign-in on its way still waits
 * for Auth and never prompts a signed-in reader, and a reader who picks an
 * account sees that it arrived while Auth loads.
 *
 * Each `loadPage()` re-imports the modules, as a new page load would.
 */
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@/services/authService');

vi.mock('@/services/analytics', () => ({
  Analytics: {
    trackJobAuthGate: vi.fn(),
    trackJobAuthFunnel: vi.fn(),
    trackUIInteraction: vi.fn(),
    trackExperimentUIInteraction: vi.fn(),
    trackNewsletter: vi.fn(),
    trackEvent: vi.fn(),
  },
}));

const reader = {
  uid: 'uid-reader',
  email: 'reader@example.test',
  emailVerified: true,
  displayName: 'Reader Test',
  photoURL: null,
  providerData: [{ providerId: 'google.com' }],
};

const firebaseAuth = vi.hoisted(() => ({
  currentUser: null as unknown,
  redirectResult: null as unknown,
  ready: Promise.resolve() as Promise<void>,
  listeners: [] as Array<(user: unknown) => void>,
}));

vi.mock('firebase/auth', () => {
  const signIn = async () => {
    firebaseAuth.currentUser = reader;
    for (const listener of firebaseAuth.listeners) listener(reader);
    return { user: reader };
  };
  return {
    getAuth: vi.fn(() => ({
      get currentUser() { return firebaseAuth.currentUser; },
      authStateReady: () => firebaseAuth.ready,
      config: { apiKey: 'k' },
    })),
    setPersistence: vi.fn(async () => undefined),
    browserLocalPersistence: {},
    GoogleAuthProvider: { credential: vi.fn(() => ({})) },
    signInWithCredential: vi.fn(signIn),
    signInWithCustomToken: vi.fn(signIn),
    getRedirectResult: vi.fn(async () => firebaseAuth.redirectResult),
    onAuthStateChanged: vi.fn((_auth: unknown, next: (user: unknown) => void) => {
      firebaseAuth.listeners.push(next);
      next(firebaseAuth.currentUser);
      return () => {};
    }),
  };
});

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

type GisConfig = { callback: (response: { credential: string; select_by?: string }) => Promise<void> };

const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
const JOB_PATH = '/cerca-lavoro-ticino/magazziniere-esempio-chiasso/';

async function loadPage(url: string = JOB_PATH) {
  vi.resetModules();
  window.history.replaceState({}, '', url);
  let config: GisConfig | null = null;
  const prompt = vi.fn();
  const renderButton = vi.fn();
  (window as unknown as { google: unknown }).google = {
    accounts: {
      id: {
        initialize: (c: GisConfig) => { config = c; },
        prompt,
        cancel: vi.fn(),
        disableAutoSelect: vi.fn(),
        renderButton,
      },
    },
  };
  const firebase = await import('@/services/firebase');
  vi.mocked(firebase.getConfigValue).mockResolvedValue('google-client-id');
  const auth = await import('@/services/authService');
  const signal = await import('@/services/newsletterAutologinSignal');
  const sdk = await import('firebase/auth');
  return { auth, signal, sdk, prompt, renderButton, config: () => config };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  firebaseAuth.currentUser = null;
  firebaseAuth.redirectResult = null;
  firebaseAuth.ready = Promise.resolve();
  firebaseAuth.listeners = [];
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(PHONE_UA);
  document.head.querySelectorAll('script[src*="accounts.google.com/gsi/client"]').forEach((s) => s.remove());
  const script = document.createElement('script');
  script.src = 'https://accounts.google.com/gsi/client';
  document.head.appendChild(script);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(async () => {
  vi.useRealTimers();
  // Start any observer still waiting, so its window listeners do not survive.
  window.dispatchEvent(new Event('auth:eager'));
  await settle();
  delete (window as unknown as { requestIdleCallback?: unknown }).requestIdleCallback;
  vi.restoreAllMocks();
});

describe('One Tap with no trace of a user, on a phone', () => {
  it('prompts without loading Firebase Auth', async () => {
    const page = await loadPage();
    await page.auth.promptOneTap({ surface: 'job_gate_inline' });
    expect(page.prompt).toHaveBeenCalledTimes(1);
    expect(page.sdk.getAuth).not.toHaveBeenCalled();
  });

  it('publishes the signed-in reader from the credential alone, with no page event', async () => {
    const page = await loadPage();
    const { result } = renderHook(() => page.auth.useAuth());
    await page.auth.promptOneTap({ surface: 'job_gate_inline' });
    await settle();
    expect(page.sdk.getAuth).not.toHaveBeenCalled();
    expect(result.current.user).toBeNull();

    await page.config()!.callback({ credential: 'token', select_by: 'user' });

    await vi.waitFor(() => expect(result.current.user).toMatchObject({ uid: reader.uid }));
    expect(page.sdk.onAuthStateChanged).toHaveBeenCalledTimes(1);
  });
});

describe('where sign-in opens a popup', () => {
  it('still loads Auth before the prompt, ready for a later click', async () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(DESKTOP_UA);
    const page = await loadPage();
    await page.auth.promptOneTap({ surface: 'job_gate_inline' });
    expect(page.sdk.getAuth).toHaveBeenCalledTimes(1);
    expect(page.prompt).toHaveBeenCalledTimes(1);
  });
});

describe('a reader who picks a Google account while Auth is still loading', () => {
  const pending = () => document.querySelector('[role="status"]');

  function slowAuth() {
    let ready!: () => void;
    let fail!: (error: Error) => void;
    firebaseAuth.ready = new Promise<void>((resolve, reject) => { ready = resolve; fail = reject; });
    return { ready: () => ready(), fail: () => fail(new Error('offline')) };
  }

  it('sees it on screen until the sign-in is done', async () => {
    const auth = slowAuth();
    const page = await loadPage();
    await page.auth.promptOneTap({ surface: 'job_gate_inline' });
    expect(pending()).toBeNull();

    const signingIn = page.config()!.callback({ credential: 'token', select_by: 'user' });
    // The live region comes first and its text after: that is what gets announced.
    expect(pending()?.textContent).toBe('');
    await vi.waitFor(() => expect(pending()?.textContent).toBeTruthy());

    auth.ready();
    await signingIn;
    expect(pending()).toBeNull();
    expect(page.sdk.signInWithCredential).toHaveBeenCalledTimes(1);
  });

  it('is not left waiting when Auth cannot load', async () => {
    const auth = slowAuth();
    const page = await loadPage();
    await page.auth.promptOneTap({ surface: 'job_gate_inline' });

    const signingIn = page.config()!.callback({ credential: 'token', select_by: 'btn' });
    auth.fail();
    await signingIn;
    expect(pending()).toBeNull();
    expect(page.sdk.signInWithCredential).not.toHaveBeenCalled();
  });

  it('has Auth loading from the click on the rendered button', async () => {
    const page = await loadPage();
    const onClick = vi.fn();
    renderHook(() => page.auth.useAuth());
    await page.auth.renderGoogleButton(document.body.appendChild(document.createElement('div')), {
      click_listener: onClick,
    });
    await settle();
    expect(page.sdk.getAuth).not.toHaveBeenCalled();

    page.renderButton.mock.calls[0][1].click_listener();

    await vi.waitFor(() => expect(page.sdk.getAuth).toHaveBeenCalledTimes(1));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('a custom token that no tap and no link announced', () => {
  it('publishes the signed-in reader with no page event', async () => {
    // The return from a guest checkout: nothing here starts Auth on its own.
    const page = await loadPage('/iscrizione/?session_id=cs_test_example');
    const { result } = renderHook(() => page.auth.useAuth());
    await settle();
    expect(page.sdk.getAuth).not.toHaveBeenCalled();

    await page.auth.signInWithCustomAuthToken('token');

    await vi.waitFor(() => expect(result.current.user).toMatchObject({ uid: reader.uid }));
    expect(page.sdk.onAuthStateChanged).toHaveBeenCalledTimes(1);
  });
});

describe('One Tap waits for Auth and leaves a signed-in reader alone', () => {
  it.each([
    ['the session marker', JOB_PATH, () => window.localStorage.setItem('frontaliere:auth-session', 'true')],
    ['a stored Firebase user without the marker', JOB_PATH,
      () => window.localStorage.setItem('firebase:authUser:k:[DEFAULT]', '{}')],
    ['a pending redirect', JOB_PATH, () => window.sessionStorage.setItem('auth_redirect_provider', 'google')],
    ['an email sign-in link', `${JOB_PATH}?mode=signIn&oobCode=code`, () => {}],
    ['a newsletter confirmation link', `${JOB_PATH}?action=confirm_newsletter&token=t`, () => {}],
    ['a recipient link from an email', `${JOB_PATH}?ne=reader%40example.test`, () => {}],
  ])('with %s', async (_label, url, leaveTrace) => {
    leaveTrace();
    const page = await loadPage(url);
    firebaseAuth.currentUser = reader;
    await page.auth.promptOneTap({ surface: 'job_gate_inline' });
    expect(page.sdk.getAuth).toHaveBeenCalledTimes(1);
    expect(page.prompt).not.toHaveBeenCalled();
  });

  it('when storage cannot be read', async () => {
    const page = await loadPage();
    firebaseAuth.currentUser = reader;
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    await expect(page.auth.promptOneTap({ surface: 'job_gate_inline' })).resolves.toBeUndefined();
    expect(page.sdk.getAuth).toHaveBeenCalledTimes(1);
    expect(page.prompt).not.toHaveBeenCalled();
  });

  it('when Auth was asked for', async () => {
    const page = await loadPage();
    firebaseAuth.currentUser = reader;
    page.auth.eagerAuth();
    await page.auth.promptOneTap();
    expect(page.sdk.getAuth).toHaveBeenCalledTimes(1);
    expect(page.prompt).not.toHaveBeenCalled();
  });

  it('when Auth is still restoring', async () => {
    let restore!: () => void;
    firebaseAuth.ready = new Promise((resolve) => { restore = resolve; });
    const page = await loadPage();
    renderHook(() => page.auth.useAuth());
    window.dispatchEvent(new Event('auth:eager'));
    await vi.waitFor(() => expect(page.sdk.getAuth).toHaveBeenCalledTimes(1));

    const prompted = page.auth.promptOneTap();
    await settle();
    expect(page.prompt).not.toHaveBeenCalled();
    firebaseAuth.currentUser = reader;
    restore();
    await prompted;
    expect(page.prompt).not.toHaveBeenCalled();
  });

  it('on the return from a redirect, with the listener started at once', async () => {
    window.sessionStorage.setItem('auth_redirect_provider', 'google');
    window.sessionStorage.setItem('auth_redirect_path', JOB_PATH);
    const page = await loadPage();
    firebaseAuth.currentUser = reader;
    firebaseAuth.redirectResult = { user: reader };
    const { result } = renderHook(() => page.auth.useAuth());
    await vi.waitFor(() => expect(result.current.user).toMatchObject({ uid: reader.uid }));
    await page.auth.promptOneTap();
    expect(page.prompt).not.toHaveBeenCalled();
  });

  it('through the automatic sign-in from an email link', async () => {
    const page = await loadPage(`${JOB_PATH}?ac=code&ne=reader%40example.test`);
    const { result } = renderHook(() => page.auth.useAuth());
    await page.auth.promptOneTap();
    expect(page.prompt).not.toHaveBeenCalled();

    // What App does: exchange the code, drop the link params, settle.
    await page.auth.signInWithCustomAuthToken('token');
    window.history.replaceState({}, '', JOB_PATH);
    page.signal.settleNewsletterAutologin();
    await vi.waitFor(() => expect(result.current.user).toMatchObject({ uid: reader.uid }));
    await page.auth.promptOneTap();
    expect(page.prompt).not.toHaveBeenCalled();
  });
});

describe('when useAuth starts Auth after the first interaction', () => {
  const starts = () => vi.mocked(console.log).mock.calls
    .filter(([, payload]) => (payload as { event?: string } | undefined)?.event === 'useAuth:startAuth')
    .length;

  async function firstTap(userAgent: string) {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
    const page = await loadPage();
    vi.useFakeTimers();
    renderHook(() => page.auth.useAuth());
    window.dispatchEvent(new Event('pointerdown'));
    return page;
  }

  // Installed after the page has loaded, so that it holds only useAuth's callback.
  function stubIdleCallback() {
    const queued: Array<() => void> = [];
    (window as unknown as { requestIdleCallback: unknown }).requestIdleCallback = (cb: () => void) => queued.push(cb);
    return queued;
  }

  it('stays at 100 ms where sign-in opens a popup', async () => {
    await firstTap(DESKTOP_UA);
    vi.advanceTimersByTime(100);
    expect(starts()).toBe(1);
  });

  it('waits a second and an idle slot on a phone', async () => {
    await firstTap(PHONE_UA);
    const idle = stubIdleCallback();
    vi.advanceTimersByTime(999);
    expect(idle).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(starts()).toBe(0);
    idle[0]();
    expect(starts()).toBe(1);
  });

  it('starts after that second on a phone without requestIdleCallback', async () => {
    await firstTap(PHONE_UA);
    vi.advanceTimersByTime(1000);
    expect(starts()).toBe(1);
  });

  it('starts once when auth:eager arrives before the idle slot', async () => {
    await firstTap(PHONE_UA);
    const idle = stubIdleCallback();
    vi.advanceTimersByTime(1000);
    window.dispatchEvent(new Event('auth:eager'));
    expect(starts()).toBe(1);
    idle[0]();
    vi.advanceTimersByTime(20000);
    expect(starts()).toBe(1);
  });

  it('still starts Auth on a phone when storage cannot be read at the first tap', async () => {
    const page = await loadPage();
    vi.useFakeTimers();
    renderHook(() => page.auth.useAuth());
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    window.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(100);
    vi.useRealTimers();
    await vi.waitFor(() => expect(page.sdk.getAuth).toHaveBeenCalledTimes(1));
  });

  it('does not wait on a phone with a stored user and no marker', async () => {
    window.localStorage.setItem('firebase:authUser:k:[DEFAULT]', '{}');
    await firstTap(PHONE_UA);
    vi.advanceTimersByTime(100);
    expect(starts()).toBe(1);
  });
});
