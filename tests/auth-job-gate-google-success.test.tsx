/**
 * `job_auth_funnel:auth_success` for Google, through the real authService.
 * App remounts JobBoard on the new uid (8dbb2e9926c), so the board never sees
 * the sign-in: the GIS credential (button, One Tap) and the redirect return
 * count it, once, with the arm of the gate that asked. A reload with a session
 * already open counts nothing; the popup is counted by the surface that awaits
 * it, as LinkedIn and email are by theirs.
 */
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@/services/authService');

// Own spies: they survive the module reset each new page load does here.
const analytics = vi.hoisted(() => ({
  trackJobAuthGate: vi.fn(),
  trackJobAuthFunnel: vi.fn(),
  trackUIInteraction: vi.fn(),
  trackExperimentUIInteraction: vi.fn(),
  trackNewsletter: vi.fn(),
  trackEvent: vi.fn(),
}));
vi.mock('@/services/analytics', () => ({ Analytics: analytics }));

const firebaseAuth = vi.hoisted(() => ({
  redirectResult: null as unknown,
  sessionUser: null as unknown,
  redirectError: null as unknown,
  credentialError: null as unknown,
}));

const reader = {
  uid: 'uid-google',
  email: 'reader@example.test',
  emailVerified: true,
  displayName: 'Reader Test',
  photoURL: null,
  providerData: [{ providerId: 'google.com' }],
};

vi.mock('firebase/auth', () => ({
  getAuth: vi.fn(() => ({ currentUser: null, authStateReady: async () => undefined, config: { apiKey: 'k' } })),
  setPersistence: vi.fn(async () => undefined),
  browserLocalPersistence: {},
  GoogleAuthProvider: class {
    static credential() { return {}; }
    setCustomParameters() {}
  },
  signInWithCredential: vi.fn(async () => {
    if (firebaseAuth.credentialError) throw firebaseAuth.credentialError;
    return { user: reader };
  }),
  signInWithPopup: vi.fn(async () => ({ user: reader })),
  getRedirectResult: vi.fn(async () => {
    if (firebaseAuth.redirectError) throw firebaseAuth.redirectError;
    return firebaseAuth.redirectResult;
  }),
  onAuthStateChanged: vi.fn((_auth: unknown, next: (user: unknown) => void) => {
    next(firebaseAuth.sessionUser);
    return () => {};
  }),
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

const JOB_PATH = '/cerca-lavoro-ticino/magazziniere-esempio-chiasso/';
const gate = {
  slug: 'magazziniere-esempio-chiasso',
  company: 'Esempio SA',
  location: 'Chiasso',
  category: 'logistics',
  surface: 'inline' as const,
  variant: 'arm-b',
  experimentId: 'jobgate-v7',
};

type GisConfig = { callback: (response: { credential: string; select_by?: string }) => Promise<void> };

/** A new page load: module state starts over, storage carries across. */
async function loadPage() {
  vi.resetModules();
  let config: GisConfig | null = null;
  (window as unknown as { google: unknown }).google = {
    accounts: {
      id: {
        initialize: (c: GisConfig) => { config = c; },
        prompt: vi.fn(),
        cancel: vi.fn(),
        disableAutoSelect: vi.fn(),
        renderButton: vi.fn(),
      },
    },
  };
  const firebase = await import('@/services/firebase');
  vi.mocked(firebase.getConfigValue).mockResolvedValue('google-client-id');
  const auth = await import('@/services/authService');
  return { auth, config: () => config };
}

type Page = Awaited<ReturnType<typeof loadPage>>;

const successes = () => analytics.trackJobAuthFunnel.mock.calls
  .filter(([action]) => action === 'auth_success')
  .map(([, details]) => details);

/** Lets the dynamic analytics import and the event behind it run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

async function gisCredential(page: Page, selectBy: string) {
  await page.auth.promptOneTap({ surface: 'job_gate_inline' });
  // The prompt's own telemetry import first: two concurrent imports of a mocked
  // module can hand Vitest's second caller the real one.
  await settle();
  await page.config()!.callback({ credential: 'token', select_by: selectBy });
  // The handler ends with its `onetap` UI event: everything before it has run.
  await vi.waitFor(() => expect(analytics.trackUIInteraction.mock.calls
    .some(([, provider, , outcome]) => provider === 'google' && outcome === 'onetap')).toBe(true));
}

const expected = {
  method: 'google',
  surface: 'inline',
  authState: 'registered',
  variant: 'arm-b',
  experimentId: 'jobgate-v7',
  jobSlug: 'magazziniere-esempio-chiasso',
  emailDomain: 'example.test',
  company: 'Esempio SA',
};

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  firebaseAuth.redirectResult = null;
  firebaseAuth.sessionUser = null;
  firebaseAuth.redirectError = null;
  firebaseAuth.credentialError = null;
  window.history.replaceState({}, '', JOB_PATH);
  document.head.querySelectorAll('script[src*="accounts.google.com/gsi/client"]').forEach((s) => s.remove());
  const script = document.createElement('script');
  script.src = 'https://accounts.google.com/gsi/client';
  document.head.appendChild(script);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('a Google sign-in from a job gate is counted once', () => {
  it.each([
    ['the rendered button', 'btn'],
    ['One Tap', 'user'],
  ])('through %s, however many times the board remounts', async (_label, selectBy) => {
    const page = await loadPage();
    page.auth.saveAuthJobContext(gate);
    await gisCredential(page, selectBy);
    expect(successes()).toEqual([expect.objectContaining(expected)]);
    expect(analytics.trackJobAuthGate).toHaveBeenCalledTimes(1);

    await page.config()!.callback({ credential: 'token', select_by: selectBy });
    await settle();
    expect(successes()).toHaveLength(1);
  });

  it('on the return from the redirect', async () => {
    const page = await loadPage();
    page.auth.saveAuthJobContext(gate);
    window.sessionStorage.setItem('auth_redirect_provider', 'google');
    window.sessionStorage.setItem('auth_redirect_path', JOB_PATH);
    firebaseAuth.redirectResult = { user: reader };
    firebaseAuth.sessionUser = reader;
    renderHook(() => page.auth.useAuth());
    await vi.waitFor(() => expect(successes()).toHaveLength(1));
    expect(successes()[0]).toMatchObject(expected);
  });

  it('not on a reload with the session already open', async () => {
    const page = await loadPage();
    page.auth.saveAuthJobContext(gate);
    // A persisted session: auth starts at once and no redirect is pending.
    window.localStorage.setItem('firebase:authUser:k:[DEFAULT]', '{}');
    firebaseAuth.sessionUser = reader;
    const firebaseSdk = await import('firebase/auth');
    renderHook(() => page.auth.useAuth());
    window.dispatchEvent(new Event('auth:eager'));
    await vi.waitFor(() => expect(firebaseSdk.onAuthStateChanged).toHaveBeenCalled());
    await settle();
    expect(successes()).toEqual([]);
  });

  it('not for the popup, which the board that awaits it counts itself', async () => {
    const page = await loadPage();
    page.auth.saveAuthJobContext(gate);
    await page.auth.signInWithGoogle();
    await settle();
    expect(successes()).toEqual([]);
  });

  it('not after the visitor closed the gate', async () => {
    const page = await loadPage();
    page.auth.saveAuthJobContext(gate);
    page.auth.markAuthJobGateDismissed();
    // The job stays with the visitor: the profile of a later sign-in reads it.
    expect(JSON.parse(window.sessionStorage.getItem('auth_job_context')!)).toMatchObject(gate);
    await gisCredential(page, 'user');
    expect(successes()).toEqual([]);
  });

  it('but from a gate opened after a closed one', async () => {
    const page = await loadPage();
    page.auth.saveAuthJobContext(gate);
    page.auth.markAuthJobGateDismissed();
    page.auth.saveAuthJobContext(gate);
    await gisCredential(page, 'btn');
    expect(successes()).toEqual([expect.objectContaining(expected)]);
  });

  it('not away from the job board, and not without a gate', async () => {
    const page = await loadPage();
    page.auth.saveAuthJobContext(gate);
    window.history.replaceState({}, '', '/calcola-stipendio/');
    await gisCredential(page, 'btn');
    expect(successes()).toEqual([]);

    const other = await loadPage();
    window.history.replaceState({}, '', JOB_PATH);
    window.sessionStorage.clear();
    await gisCredential(other, 'btn');
    expect(successes()).toEqual([]);
  });
});

describe('a failed Google sign-in from a job gate reaches auth_fail', () => {
  const failures = () => analytics.trackJobAuthFunnel.mock.calls
    .filter(([action]) => action === 'auth_fail')
    .map(([, details]) => details);
  const authError = (code: string) => Object.assign(new Error(`Firebase: ${reader.email} (${code}).`), { code });
  const failed = {
    method: 'google',
    surface: 'inline',
    authState: 'anonymous',
    variant: 'arm-b',
    experimentId: 'jobgate-v7',
    jobSlug: 'magazziniere-esempio-chiasso',
  };

  /** The GIS callback with a credential Firebase refuses (button, One Tap). */
  async function refusedCredential(page: Page) {
    await page.auth.promptOneTap({ surface: 'job_gate_inline' });
    await settle();
    await page.config()!.callback({ credential: 'token', select_by: 'user' });
    await settle();
  }

  async function redirectReturn(page: Page, provider: string) {
    window.sessionStorage.setItem('auth_redirect_provider', provider);
    window.sessionStorage.setItem('auth_redirect_path', JOB_PATH);
    const firebaseSdk = await import('firebase/auth');
    renderHook(() => page.auth.useAuth());
    await vi.waitFor(() => expect(firebaseSdk.getRedirectResult).toHaveBeenCalled());
    await settle();
  }

  it('from the GIS credential, with the provider code and nothing personal', async () => {
    const page = await loadPage();
    page.auth.saveAuthJobContext(gate);
    firebaseAuth.credentialError = authError('auth/network-request-failed');
    await refusedCredential(page);

    expect(failures()).toEqual([{ ...failed, errorCode: 'auth/network-request-failed' }]);
    expect(analytics.trackJobAuthGate).toHaveBeenCalledExactlyOnceWith('fail', expect.objectContaining({ method: 'google' }));
    expect(JSON.stringify(failures())).not.toContain('@');
  });

  it('from the return from the redirect', async () => {
    const page = await loadPage();
    page.auth.saveAuthJobContext(gate);
    firebaseAuth.redirectError = authError('auth/account-exists-with-different-credential');
    await redirectReturn(page, 'google');

    expect(failures()).toEqual([{ ...failed, errorCode: 'auth/account-exists-with-different-credential' }]);
  });

  it('not for an exception after Google already answered', async () => {
    const page = await loadPage();
    page.auth.saveAuthJobContext(gate);
    // Throws inside the success branch, before the redirect marker is removed.
    firebaseAuth.redirectResult = {
      user: reader,
      get operationType(): string { throw new Error('after the answer'); },
    };
    await redirectReturn(page, 'google');

    expect(window.sessionStorage.getItem('auth_redirect_provider')).toBe('google');
    expect(failures()).toEqual([]);
  });

  it.each(['auth/popup-closed-by-user', 'auth/redirect-cancelled-by-user', 'auth/user-cancelled'])(
    'not when the visitor closed it (%s)',
    async (code) => {
      const page = await loadPage();
      page.auth.saveAuthJobContext(gate);
      firebaseAuth.redirectError = authError(code);
      await redirectReturn(page, 'google');

      expect(failures()).toEqual([]);
    },
  );

  it('not for another provider, and not without a gate', async () => {
    const page = await loadPage();
    page.auth.saveAuthJobContext(gate);
    firebaseAuth.redirectError = authError('auth/internal-error');
    await redirectReturn(page, 'facebook');
    expect(failures()).toEqual([]);

    const other = await loadPage();
    window.sessionStorage.clear();
    firebaseAuth.credentialError = authError('auth/internal-error');
    await refusedCredential(other);
    expect(failures()).toEqual([]);
  });
});
