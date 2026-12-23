import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/firebase', () => ({ getPublicConfigValue: vi.fn() }));

// The retry has its own tests (assisted-application-transient-retry.test.ts): here every call is a single attempt.
vi.mock('../services/assistedApplicationTransientRetry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/assistedApplicationTransientRetry')>()),
  retryTransientPaymentCall: <T,>(run: (attempt: number) => Promise<T>) => run(0),
}));

import {
  createAssistedApplicationCardSetup,
} from '../services/assistedApplicationPayOnSubmission';
import {
  ASSISTED_APPLICATION_PAY_ON_SUBMISSION_TEXT_VERSION,
  getAssistedApplicationCardSetupErrorCode,
  payOnSubmissionBlockFor,
} from '../services/assistedApplicationPaymentOptions';
import { CREATE_ASSISTED_APPLICATION_CARD_SETUP_URL } from '../services/functionsBase';

const user = { getIdToken: vi.fn(async () => 'token-test') };
const fetchMock = vi.fn();

function reply(status: number, body: unknown) {
  fetchMock.mockResolvedValueOnce({ ok: status >= 200 && status < 300, status, json: async () => body });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

describe('createAssistedApplicationCardSetup', () => {
  it('posts the order, the locale and the versioned consent text with the Firebase token', async () => {
    reply(200, { ok: true, paymentProvider: 'sumup', checkoutId: 'chk-1', orderId: 'order_TEST01', status: 'pending' });

    const result = await createAssistedApplicationCardSetup({ orderId: 'order_TEST01', locale: 'it' }, user);

    expect(result).toEqual({ orderId: 'order_TEST01', checkoutId: 'chk-1', status: 'pending' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(CREATE_ASSISTED_APPLICATION_CARD_SETUP_URL);
    expect(url).toMatch(/\/createAssistedApplicationCardSetup$/);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token-test');
    expect(JSON.parse(String(init.body))).toEqual({
      orderId: 'order_TEST01',
      acceptedTextVersion: ASSISTED_APPLICATION_PAY_ON_SUBMISSION_TEXT_VERSION,
      locale: 'it',
      quotedPriceEurCents: 799,
    });
    // The server accepts only this shape of version.
    expect(ASSISTED_APPLICATION_PAY_ON_SUBMISSION_TEXT_VERSION).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{1,79}$/);
  });

  it('keeps the amount the server says the card will be charged', async () => {
    reply(200, { ok: true, orderId: 'order_TEST01', status: 'authorized', amountCents: 599 });

    await expect(createAssistedApplicationCardSetup({ orderId: 'order_TEST01', locale: 'it' }, user))
      .resolves.toMatchObject({ amountCents: 599 });
  });

  it('understands a card that is already registered (no checkout to mount)', async () => {
    reply(200, { ok: true, orderId: 'order_TEST01', status: 'authorized' });

    await expect(createAssistedApplicationCardSetup({ orderId: 'order_TEST01', locale: 'de' }, user))
      .resolves.toEqual({ orderId: 'order_TEST01', checkoutId: null, status: 'authorized' });
  });

  it.each([
    [409, 'pay_on_submission_limit', 'pay_on_submission_limit', 'limit'],
    [409, 'pay_on_submission_unavailable', 'pay_on_submission_unavailable', 'unavailable'],
    [502, 'card_setup_unavailable', 'card_setup_unavailable', null],
  ] as const)('keeps the server refusal %s %s as a code', async (status, error, code, block) => {
    reply(status, { ok: false, error });

    const failure = await createAssistedApplicationCardSetup({ orderId: 'order_TEST01', locale: 'fr' }, user)
      .catch((caught: unknown) => caught);

    expect(getAssistedApplicationCardSetupErrorCode(failure)).toBe(code);
    expect(payOnSubmissionBlockFor(code)).toBe(block);
  });

  it('does not trust a 200 without a checkout, and names an unknown refusal by its HTTP status', async () => {
    reply(200, { ok: true, orderId: 'order_TEST01', status: 'pending' });
    const malformed = await createAssistedApplicationCardSetup({ orderId: 'order_TEST01', locale: 'en' }, user)
      .catch((caught: unknown) => caught);
    expect(getAssistedApplicationCardSetupErrorCode(malformed)).toBe('http_200');

    reply(500, { ok: false, error: 'something with an email@example.test' });
    const unknown = await createAssistedApplicationCardSetup({ orderId: 'order_TEST01', locale: 'en' }, user)
      .catch((caught: unknown) => caught);
    expect(getAssistedApplicationCardSetupErrorCode(unknown)).toBe('http_500');
  });

  it('reports a network failure without leaking anything', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));

    const failure = await createAssistedApplicationCardSetup({ orderId: 'order_TEST01', locale: 'en' }, user)
      .catch((caught: unknown) => caught);

    expect((failure as { code?: string }).code).toBe('network_error');
  });
});
