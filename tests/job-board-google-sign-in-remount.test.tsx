/**
 * The whole path of a Google sign-in on the job gate as App runs it: the board
 * saves the gate's context, GIS hands the credential to the real authService,
 * App remounts the board on the new uid. One `auth_success`, with the arm the
 * gate was shown with.
 */
import React from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@/services/authService');

const analytics = vi.hoisted(() => {
  const spies = new Map<string, ReturnType<typeof vi.fn>>();
  const Analytics = new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
    get: (_target, name: string) => {
      if (!spies.has(name)) spies.set(name, vi.fn());
      return spies.get(name);
    },
  });
  return { Analytics };
});
vi.mock('@/services/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/analytics')>()),
  Analytics: analytics.Analytics,
}));

const reader = vi.hoisted(() => ({
  uid: 'uid-google',
  email: 'reader@example.test',
  emailVerified: true,
  displayName: 'Reader Test',
  photoURL: null,
  providerData: [{ providerId: 'google.com' }],
}));

vi.mock('firebase/auth', () => ({
  getAuth: vi.fn(() => ({ currentUser: null, authStateReady: async () => undefined, config: { apiKey: 'k' } })),
  setPersistence: vi.fn(async () => undefined),
  browserLocalPersistence: {},
  GoogleAuthProvider: class {
    static credential() { return {}; }
  },
  signInWithCredential: vi.fn(async () => ({ user: reader })),
}));

vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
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

vi.mock('@/components/shared/AdSenseBanner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/AdSenseBanner')>()),
  default: () => null,
}));

const pool = vi.hoisted(() => ({
  jobs: [{
    id: 'job-fixture-1',
    slug: 'addetto-logistica-esempio-mendrisio',
    slugByLocale: { it: 'addetto-logistica-esempio-mendrisio' },
    title: 'Addetto logistica',
    titleByLocale: { it: 'Addetto logistica' },
    company: 'Esempio Logistica SA',
    companyKey: 'esempio-logistica',
    location: 'Mendrisio',
    addressLocality: 'Mendrisio',
    canton: 'TI',
    url: 'https://jobs.example.ch/addetto',
    description: 'Preparazione degli ordini in magazzino e controllo delle consegne in uscita.',
    descriptionByLocale: { it: 'Preparazione degli ordini in magazzino e controllo delle consegne in uscita.' },
    category: 'logistics',
    postedDate: new Date().toISOString().slice(0, 10),
    crawledAt: new Date().toISOString(),
  }],
}));

vi.mock('@/services/jobsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/jobsService')>()),
  fetchJobsForCanton: vi.fn(async () => pool.jobs.map((job) => ({ ...job }))),
  fetchAllJobs: vi.fn(async () => pool.jobs.map((job) => ({ ...job }))),
  fetchJobDetailData: vi.fn(async () => ({})),
}));

import JobBoard from '@/components/community/JobBoard';
import { NavigationContext } from '@/services/NavigationContext';
import { getConfigValue } from '@/services/firebase';
import { muteLateActWarnings } from './helpers/muteLateActWarnings';

muteLateActWarnings();

const navigation = new Proxy({}, { get: () => vi.fn() }) as never;
const slug = pool.jobs[0].slug;
let gisCallback: ((response: { credential: string; select_by?: string }) => Promise<void>) | null = null;

/** As App renders it: keyed on the uid. */
const board = (user: typeof reader | null) => (
  <NavigationContext.Provider value={navigation}>
    <JobBoard
      key={user?.uid ?? 'anonymous'}
      initialJobSlug={slug}
      initialFilterCanton="TI"
      authLoading={false}
      isLoggedIn={Boolean(user)}
      authUser={user}
    />
  </NavigationContext.Provider>
);

const calls = (name: string) => vi.mocked(analytics.Analytics[name]).mock.calls;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.mocked(getConfigValue).mockResolvedValue('google-client-id');
  // The second, unmocked import described below fetches the public config itself.
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ GOOGLE_OAUTH_CLIENT_ID: 'google-client-id' }))));
  window.history.replaceState({}, '', `/cerca-lavoro-ticino/${slug}/`);
  const script = document.createElement('script');
  script.src = 'https://accounts.google.com/gsi/client';
  document.head.appendChild(script);
  (window as unknown as { google: unknown }).google = {
    accounts: {
      id: {
        initialize: (config: { callback: typeof gisCallback }) => { gisCallback = config.callback; },
        prompt: vi.fn(),
        cancel: vi.fn(),
        disableAutoSelect: vi.fn(),
        renderButton: vi.fn(),
      },
    },
  };
  // The gate counts itself once it is on screen.
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe() {
      this.callback([{ isIntersecting: true, intersectionRatio: 1 } as IntersectionObserverEntry], this as never);
    }
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Google sign-in on the job gate, with the board remounted on the uid', () => {
  it('emits one auth_success with the arm of the gate', async () => {
    const view = render(board(null));
    await waitFor(() => expect(sessionStorage.getItem('auth_job_context')).not.toBeNull(), { timeout: 8000 });
    await waitFor(() => expect(gisCallback).not.toBeNull());
    const shown = calls('trackJobAuthFunnel').find(([action]) => action === 'gate_view')![1];
    // Let the prompt's telemetry import settle: two concurrent imports of a
    // mocked module can hand Vitest's second caller the real one.
    await new Promise((resolve) => setTimeout(resolve, 100));

    await gisCallback!({ credential: 'token', select_by: 'btn' });
    view.rerender(board(reader));
    await waitFor(() => expect(view.container.querySelector('#job-auth-gate')).toBeNull(), { timeout: 8000 });
    await new Promise((resolve) => setTimeout(resolve, 100));

    const successes = calls('trackJobAuthFunnel').filter(([action]) => action === 'auth_success');
    expect(successes).toHaveLength(1);
    expect(successes[0][1]).toMatchObject({
      method: 'google',
      surface: 'inline',
      variant: shown.variant,
      experimentId: shown.experimentId,
      jobSlug: slug,
    });
    expect(shown.experimentId).toBeTruthy();
  });
});
