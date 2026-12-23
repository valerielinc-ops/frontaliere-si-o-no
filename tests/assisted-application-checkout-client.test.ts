import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSISTED_CHECKOUT_WARM_INTERVAL_MS,
  checkAssistedApplicationFit,
  createAssistedApplicationCheckout,
  restoreAssistedApplicationSession,
  getAssistedApplicationCheckoutErrorCode,
  isAssistedPaymentStartedResponse,
  preloadAssistedApplicationAuth,
  shouldReplacePaymentWithFitVerdict,
  warmAssistedApplicationCheckout,
} from '../services/assistedApplicationCheckout';

const firebaseAuth = vi.hoisted(() => ({
  getAuth: vi.fn(),
  signInAnonymously: vi.fn(),
}));
vi.mock('firebase/auth', () => firebaseAuth);
vi.mock('@/services/firebase', () => ({ getApp: vi.fn(async () => ({})) }));

// The retry has its own tests (assisted-application-transient-retry.test.ts): here every call is a single attempt.
vi.mock('../services/assistedApplicationTransientRetry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/assistedApplicationTransientRetry')>()),
  retryTransientPaymentCall: <T,>(run: (attempt: number) => Promise<T>) => run(0),
}));

const fetchMock = vi.fn(async () => ({
  ok: true,
  json: async () => ({
    ok: true,
    url: 'https://checkout.stripe.com/cs_assisted_client',
    orderId: 'order-client-1',
  }),
}));

const input = {
  jobId: 'job-client-1',
  companyId: 'company-client',
  jobUrl: 'https://jobs.example.test/jobs/job-client-1',
  companyName: 'ACME SA',
  jobTitle: 'Software Developer',
  experimentVariant: 'assisted_application' as const,
  successUrl: 'https://frontaliereticino.ch/lavoro/job-client-1',
  cancelUrl: 'https://frontaliereticino.ch/lavoro/job-client-1',
};

function requestBodyAt(index: number) {
  const init = fetchMock.mock.calls[index]?.[1] as RequestInit;
  return JSON.parse(String(init?.body || '{}')) as { requestKey?: string; checkoutInitiation?: string };
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
});

describe('assisted application checkout client idempotency', () => {
  it('sends who started the checkout without making it part of its identity', async () => {
    const user = { uid: 'user-client-initiation', getIdToken: vi.fn(async () => 'good-token') };

    await createAssistedApplicationCheckout({ ...input, checkoutInitiation: 'auto' }, user);
    await createAssistedApplicationCheckout({ ...input, checkoutInitiation: 'explicit' }, user);

    expect(requestBodyAt(0)).toMatchObject({ checkoutInitiation: 'auto' });
    expect(requestBodyAt(1)).toMatchObject({ checkoutInitiation: 'explicit' });
    expect(requestBodyAt(1).requestKey).toBe(requestBodyAt(0).requestKey);
  });

  it('tells the server the price the page showed', async () => {
    await createAssistedApplicationCheckout(input, { uid: 'user-client-price', getIdToken: vi.fn(async () => 'good-token') });

    expect(requestBodyAt(0)).toMatchObject({ quotedPriceEurCents: 399 });
  });

  it('persists one request key per user and job across retries', async () => {
    const user = { uid: 'user-client-1', getIdToken: vi.fn(async () => 'good-token') };

    await createAssistedApplicationCheckout(input, user);
    await createAssistedApplicationCheckout(input, user);

    const firstKey = requestBodyAt(0).requestKey;
    expect(firstKey).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(requestBodyAt(1).requestKey).toBe(firstKey);
  });

  it('keeps request keys distinct for different authenticated users', async () => {
    await createAssistedApplicationCheckout(input, {
      uid: 'user-client-2',
      getIdToken: vi.fn(async () => 'good-token'),
    });
    await createAssistedApplicationCheckout(input, {
      uid: 'user-client-3',
      getIdToken: vi.fn(async () => 'good-token'),
    });

    expect(requestBodyAt(0).requestKey).not.toBe(requestBodyAt(1).requestKey);
  });

  it('accepts an embedded SumUp widget checkout response', async () => {
    fetchMock.mockImplementationOnce(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        paymentProvider: 'sumup',
        checkoutId: 'sumup_checkout_client',
        orderId: 'order-client-sumup',
      }),
    }));

    await expect(createAssistedApplicationCheckout(input, {
      uid: 'user-client-sumup',
      getIdToken: vi.fn(async () => 'good-token'),
    })).resolves.toEqual(expect.objectContaining({
      paymentProvider: 'sumup',
      checkoutId: 'sumup_checkout_client',
      orderId: 'order-client-sumup',
    }));
  });

  it('keeps the request key stable when locale and return path change', async () => {
    const user = { uid: 'user-client-locale', getIdToken: vi.fn(async () => 'good-token') };

    await createAssistedApplicationCheckout(input, user);
    await createAssistedApplicationCheckout({
      ...input,
      jobTitle: 'Sviluppatore software',
      successUrl: 'https://frontaliereticino.ch/it/lavoro/job-client-1',
      cancelUrl: 'https://frontaliereticino.ch/it/lavoro/job-client-1',
    }, user);

    expect(requestBodyAt(1).requestKey).toBe(requestBodyAt(0).requestKey);
  });

  it('keeps the request key stable when only the copy arm changes', async () => {
    const user = { uid: 'user-client-copy', getIdToken: vi.fn(async () => 'good-token') };

    await createAssistedApplicationCheckout({ ...input, copyVariant: 'control' }, user);
    await createAssistedApplicationCheckout({ ...input, copyVariant: 'time_saved' }, user);

    expect(requestBodyAt(1).requestKey).toBe(requestBodyAt(0).requestKey);
  });

  it('keeps function and HTTP diagnostics bounded without exposing response text', async () => {
    fetchMock.mockImplementationOnce(async () => ({
      ok: false,
      status: 409,
      json: async () => ({
        ok: false,
        error: 'assisted_application_request_conflict',
        message: 'free text with sensitive content should never be tracked',
      }),
    }));

    const pending = createAssistedApplicationCheckout(input, {
      uid: 'user-client-error',
      getIdToken: vi.fn(async () => 'good-token'),
    });
    await expect(pending).rejects.toMatchObject({
      code: 'assisted_application_request_conflict',
      status: 409,
    });
    await expect(pending).rejects.not.toHaveProperty('message', expect.stringContaining('sensitive content'));
    expect(getAssistedApplicationCheckoutErrorCode({ message: 'free text with sensitive content' })).toBe('unknown');
    expect(getAssistedApplicationCheckoutErrorCode({ code: 'auth/network-request-failed' })).toBe('auth/network-request-failed');
    expect(getAssistedApplicationCheckoutErrorCode({ status: 503 })).toBe('http_503');
  });

  it('preserves only bounded public fit gaps and concierge navigation ids', async () => {
    fetchMock.mockImplementationOnce(async () => ({
      ok: false,
      status: 409,
      json: async () => ({
        ok: false,
        error: 'assisted_application_incompatible',
        gaps: [{ requirement: 'German B2', quote: 'German B2 required', status: 'missing', private: 'drop me' }],
        serviceId: 'service-42',
        proposalId: 'proposal-42',
        childApplicationId: 'child-42',
        privateProfile: 'drop me',
      }),
    }));
    await expect(createAssistedApplicationCheckout(input, {
      uid: 'user-client-fit',
      getIdToken: vi.fn(async () => 'good-token'),
    })).rejects.toMatchObject({
      code: 'assisted_application_incompatible',
      details: {
        gaps: [{ requirement: 'German B2', quote: 'German B2 required', status: 'missing' }],
        serviceId: 'service-42',
        proposalId: 'proposal-42',
        childApplicationId: 'child-42',
      },
    });
    await expect(createAssistedApplicationCheckout(input, {
      uid: 'user-client-fit-second',
      getIdToken: vi.fn(async () => 'good-token'),
    })).resolves.toBeDefined();
  });
});

describe('assisted application fit verdict on the client', () => {
  const user = { getIdToken: vi.fn(async () => 'good-token') };
  const fitInput = { jobId: 'job-client-1', jobUrl: input.jobUrl, jobTitle: input.jobTitle, companyName: input.companyName };

  it('returns the bounded public gaps of an incompatible verdict', async () => {
    fetchMock.mockImplementationOnce(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        status: 'incompatible',
        gaps: [{ requirement: 'German B2', quote: 'German B2 required', status: 'missing', private: 'drop me' }],
      }),
    }));
    await expect(checkAssistedApplicationFit(fitInput, user)).resolves.toEqual({
      status: 'incompatible',
      gaps: [{ requirement: 'German B2', quote: 'German B2 required', status: 'missing' }],
    });
    const init = fetchMock.mock.calls.at(-1)?.[1] as RequestInit;
    expect(String(fetchMock.mock.calls.at(-1)?.[0])).toMatch(/\/checkAssistedApplicationFit$/);
    expect(init.headers).toMatchObject({ Authorization: 'Bearer good-token' });
  });

  it('never throws and never blocks: errors, rate limits and doubt are unverified', async () => {
    fetchMock.mockImplementationOnce(async () => { throw new Error('offline'); });
    await expect(checkAssistedApplicationFit(fitInput, user)).resolves.toEqual({ status: 'unverified', gaps: [] });
    fetchMock.mockImplementationOnce(async () => ({ ok: false, status: 429, json: async () => ({ ok: false, error: 'too_many_requests' }) }));
    await expect(checkAssistedApplicationFit(fitInput, user)).resolves.toEqual({ status: 'unverified', gaps: [] });
    fetchMock.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ ok: true, status: 'unverified', gaps: [] }) }));
    await expect(checkAssistedApplicationFit(fitInput, user)).resolves.toEqual({ status: 'unverified', gaps: [] });
    await expect(checkAssistedApplicationFit(fitInput, { getIdToken: async () => { throw new Error('auth'); } }))
      .resolves.toEqual({ status: 'unverified', gaps: [] });
  });

  it('replaces the payment form only while the payment has not started', () => {
    expect(shouldReplacePaymentWithFitVerdict('incompatible', false)).toBe(true);
    expect(shouldReplacePaymentWithFitVerdict('incompatible', true)).toBe(false);
    expect(shouldReplacePaymentWithFitVerdict('compatible', false)).toBe(false);
    expect(shouldReplacePaymentWithFitVerdict('unverified', false)).toBe(false);
    for (const type of ['sent', 'auth-screen', 'success']) expect(isAssistedPaymentStartedResponse(type)).toBe(true);
    for (const type of ['invalid', 'fail', 'error']) expect(isAssistedPaymentStartedResponse(type)).toBe(false);
  });
});

describe('assisted application checkout warm-up', () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    vi.stubGlobal('window', {
      sessionStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); } },
    });
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', webdriver: false });
  });

  it('pings the function with a no-cors GET, at most once every 10 minutes', () => {
    const start = 4_000_000_000_000;
    expect(warmAssistedApplicationCheckout(start)).toBe(true);
    expect(warmAssistedApplicationCheckout(start + 1000)).toBe(false);
    expect(warmAssistedApplicationCheckout(start + ASSISTED_CHECKOUT_WARM_INTERVAL_MS - 1)).toBe(false);
    expect(warmAssistedApplicationCheckout(start + ASSISTED_CHECKOUT_WARM_INTERVAL_MS)).toBe(true);
    const pings = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/createAssistedApplicationCheckout'));
    expect(pings).toHaveLength(2);
    expect(pings[0][1]).toMatchObject({ method: 'GET', mode: 'no-cors', credentials: 'omit' });
  });

  it('stays quiet for bots', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', webdriver: false });
    fetchMock.mockClear();
    expect(warmAssistedApplicationCheckout(4_100_000_000_000)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('assisted application auth warm-up', () => {
  it('restores the existing session and never signs in anonymously', async () => {
    vi.stubGlobal('window', {});
    const auth: { currentUser: unknown; authStateReady: () => Promise<void> } = { currentUser: null, authStateReady: vi.fn(async () => undefined) };
    firebaseAuth.getAuth.mockReturnValue(auth);

    await preloadAssistedApplicationAuth();
    expect(auth.authStateReady).toHaveBeenCalledOnce();
    await expect(restoreAssistedApplicationSession()).resolves.toBeNull();

    // A session still loading is waited for; an anonymous one is not an account.
    const account = { uid: 'account-fixture' };
    auth.authStateReady = vi.fn(async () => { auth.currentUser = account; });
    await expect(restoreAssistedApplicationSession()).resolves.toBe(account);
    auth.currentUser = { uid: 'anonymous-fixture', isAnonymous: true };
    await expect(restoreAssistedApplicationSession()).resolves.toBeNull();

    expect(firebaseAuth.signInAnonymously).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
