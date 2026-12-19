import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/firebase', () => ({ getApp: vi.fn(async () => ({})), getPublicConfigValue: vi.fn() }));

import {
  fetchWithAttemptTimeout,
  isTransientPaymentFailure,
  PAYMENT_RETRY_DELAYS_MS,
  retryTransientPaymentCall,
} from '../services/assistedApplicationTransientRetry';
import { createAssistedApplicationCheckout } from '../services/assistedApplicationCheckout';
import { createAssistedApplicationCardSetup } from '../services/assistedApplicationPayOnSubmission';

const noSleep = async () => undefined;
const failure = (code: string, status?: number) => Object.assign(new Error(code), { code, ...(status ? { status } : {}) });

describe('retryTransientPaymentCall', () => {
  it('repeats only a failure that says nothing about the request, at most three attempts', async () => {
    expect(PAYMENT_RETRY_DELAYS_MS).toHaveLength(2);
    expect(isTransientPaymentFailure(failure('network_error'))).toBe(true);
    expect(isTransientPaymentFailure(failure('request_timeout'))).toBe(true);
    for (const status of [500, 502, 503, 504]) expect(isTransientPaymentFailure(failure(`http_${status}`, status))).toBe(true);
    for (const status of [400, 401, 403, 404, 409, 429]) expect(isTransientPaymentFailure(failure(`http_${status}`, status))).toBe(false);

    const run = vi.fn(async () => { throw failure('network_error'); });
    await expect(retryTransientPaymentCall(run, { sleep: noSleep })).rejects.toMatchObject({ code: 'network_error' });
    expect(run).toHaveBeenCalledTimes(3);

    const refused = vi.fn(async () => { throw failure('pay_on_submission_limit', 409); });
    await expect(retryTransientPaymentCall(refused, { sleep: noSleep })).rejects.toMatchObject({ code: 'pay_on_submission_limit' });
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('waits longer before each new attempt and stops as soon as one succeeds', async () => {
    const waits: number[] = [];
    const run = vi.fn()
      .mockRejectedValueOnce(failure('card_setup_unavailable', 502))
      .mockResolvedValueOnce('ok');
    await expect(retryTransientPaymentCall(run, { sleep: async (ms) => { waits.push(ms); } })).resolves.toBe('ok');
    expect(run).toHaveBeenCalledTimes(2);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThanOrEqual(PAYMENT_RETRY_DELAYS_MS[0]);
    expect(waits[0]).toBeLessThan(PAYMENT_RETRY_DELAYS_MS[0] * 2);
  });

  it('repeats an in-flight conflict only after an earlier attempt of the same call failed without an answer', async () => {
    const conflict = new Set(['assisted_application_request_conflict']);
    const permanent = vi.fn(async () => { throw failure('assisted_application_request_conflict', 409); });
    await expect(retryTransientPaymentCall(permanent, { sleep: noSleep, retryAfterTransient: conflict })).rejects.toBeTruthy();
    expect(permanent).toHaveBeenCalledTimes(1);

    const inFlight = vi.fn()
      .mockRejectedValueOnce(failure('request_timeout'))
      .mockRejectedValueOnce(failure('assisted_application_request_conflict', 409))
      .mockResolvedValueOnce('same-order');
    await expect(retryTransientPaymentCall(inFlight, { sleep: noSleep, retryAfterTransient: conflict })).resolves.toBe('same-order');
    expect(inFlight).toHaveBeenCalledTimes(3);
  });
});

describe('fetchWithAttemptTimeout', () => {
  afterEach(() => vi.useRealTimers());

  it('gives up with request_timeout instead of waiting for ever', async () => {
    vi.useFakeTimers();
    const hang = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })) as unknown as typeof fetch;
    const pending = fetchWithAttemptTimeout('https://example.test/x', { method: 'POST' }, 1000, hang);
    const assertion = expect(pending).rejects.toMatchObject({ code: 'request_timeout' });
    await vi.advanceTimersByTimeAsync(1001);
    await assertion;
  });

  it('passes the answer through, and never times out when asked not to', async () => {
    const ok = vi.fn(async () => ({ ok: true }) as Response);
    await expect(fetchWithAttemptTimeout('https://example.test/x', {}, 0, ok as unknown as typeof fetch)).resolves.toMatchObject({ ok: true });
    expect((ok.mock.calls[0] as unknown[])[1]).not.toHaveProperty('signal');
  });
});

describe('the two payment calls repeat a transient failure with the same request', () => {
  const fetchMock = vi.fn();
  const reply = (status: number, body: unknown) => fetchMock.mockResolvedValueOnce({ ok: status < 300, status, json: async () => body });

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const checkoutInput = {
    jobId: 'job-retry-1',
    companyId: 'company-retry',
    jobUrl: 'https://jobs.example.test/jobs/job-retry-1',
    companyName: 'ACME SA',
    jobTitle: 'Software Developer',
    experimentVariant: 'assisted_application' as const,
    successUrl: 'https://frontaliereticino.ch/lavoro/job-retry-1',
    cancelUrl: 'https://frontaliereticino.ch/lavoro/job-retry-1',
  };

  it('checkout: a network failure and a 503 end in the same order, with one request key for every attempt', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    reply(503, { ok: false, error: 'internal_error' });
    reply(200, { ok: true, paymentProvider: 'sumup', checkoutId: 'chk-1', orderId: 'order-retry-1' });

    const pending = createAssistedApplicationCheckout(checkoutInput, { uid: 'user-retry-1', getIdToken: async () => 'token' });
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toMatchObject({ orderId: 'order-retry-1', checkoutId: 'chk-1' });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const keys = fetchMock.mock.calls.map((call) => JSON.parse(String((call[1] as RequestInit).body)).requestKey);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
  });

  it('checkout: a refusal (4xx) is final, the error stays', async () => {
    reply(409, { ok: false, error: 'assisted_application_incompatible' });
    const pending = createAssistedApplicationCheckout({ ...checkoutInput, jobId: 'job-retry-2' }, { uid: 'user-retry-2', getIdToken: async () => 'token' });
    const assertion = expect(pending).rejects.toMatchObject({ code: 'assisted_application_incompatible' });
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('checkout: when every attempt fails the original error reaches the caller (the message stays)', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    const pending = createAssistedApplicationCheckout({ ...checkoutInput, jobId: 'job-retry-3' }, { uid: 'user-retry-3', getIdToken: async () => 'token' });
    const assertion = expect(pending).rejects.toMatchObject({ code: 'network_error' });
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('card setup: a 502 from SumUp behind the function is repeated for the same order and ends in the open checkout', async () => {
    reply(502, { ok: false, error: 'card_setup_unavailable' });
    reply(200, { ok: true, paymentProvider: 'sumup', checkoutId: 'chk-setup-1', orderId: 'order_TEST01', status: 'pending' });

    const pending = createAssistedApplicationCardSetup({ orderId: 'order_TEST01', locale: 'it' }, { getIdToken: async () => 'token' });
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual({ orderId: 'order_TEST01', checkoutId: 'chk-setup-1', status: 'pending' });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const bodies = fetchMock.mock.calls.map((call) => String((call[1] as RequestInit).body));
    expect(bodies[0]).toBe(bodies[1]);
  });

  it('card setup: «unavailable» and «limit» are answers, never repeated', async () => {
    reply(409, { ok: false, error: 'pay_on_submission_limit' });
    const pending = createAssistedApplicationCardSetup({ orderId: 'order_TEST01', locale: 'it' }, { getIdToken: async () => 'token' });
    const assertion = expect(pending).rejects.toMatchObject({ code: 'pay_on_submission_limit' });
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
