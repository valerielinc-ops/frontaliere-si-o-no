import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAssistedApplicationCardSetup, verifyAssistedApplicationCardSetup } from '@/services/assistedApplicationPayOnSubmission';
import { CREATE_ASSISTED_APPLICATION_CARD_SETUP_URL, VERIFY_ASSISTED_APPLICATION_CARD_SETUP_URL } from '@/services/functionsBase';

const user = { getIdToken: vi.fn(async () => 'test-token') };

function response(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

function stubResponse(body: unknown, status = 200) {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => response(body, status));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('verifyAssistedApplicationCardSetup', () => {
  it('checks the exact setup checkout and returns a still-pending uncertain result', async () => {
    const fetchMock = stubResponse({
      ok: true, orderId: 'order-safe', checkoutId: 'setup-same', status: 'pending', recoveryState: 'pending', amountCents: 599,
    });
    await expect(verifyAssistedApplicationCardSetup({ orderId: 'order-safe', locale: 'it', checkoutId: 'setup-same' }, user))
      .resolves.toMatchObject({ orderId: 'order-safe', checkoutId: 'setup-same', status: 'pending', recoveryState: 'pending' });
    expect(fetchMock.mock.calls[0][0]).toBe(VERIFY_ASSISTED_APPLICATION_CARD_SETUP_URL);
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toMatchObject({
      orderId: 'order-safe', verifyPaymentStatus: true, expectedCheckoutId: 'setup-same',
    });
  });

  it.each(['FAILED', 'EXPIRED'] as const)('returns terminal %s for the same setup checkout, without a replacement ID', async (terminalStatus) => {
    stubResponse({
      ok: true, orderId: 'order-safe', checkoutId: 'setup-same', status: 'terminal', recoveryState: 'terminal', terminalStatus,
    });
    await expect(verifyAssistedApplicationCardSetup({ orderId: 'order-safe', locale: 'it', checkoutId: 'setup-same' }, user))
      .resolves.toMatchObject({ checkoutId: 'setup-same', status: 'terminal', terminalStatus });
  });

  it('rejects another checkout, old backends, and a missing status-check endpoint', async () => {
    stubResponse({ ok: true, orderId: 'order-safe', checkoutId: 'setup-other', status: 'pending', recoveryState: 'pending' });
    await expect(verifyAssistedApplicationCardSetup({ orderId: 'order-safe', locale: 'it', checkoutId: 'setup-same' }, user))
      .rejects.toMatchObject({ code: 'payment_processing' });

    stubResponse({ ok: true, orderId: 'order-safe', checkoutId: 'setup-same', status: 'pending' });
    await expect(verifyAssistedApplicationCardSetup({ orderId: 'order-safe', locale: 'it', checkoutId: 'setup-same' }, user))
      .rejects.toMatchObject({ code: 'payment_processing' });

    const missing = stubResponse({ ok: false, error: 'not_found' }, 404);
    await expect(verifyAssistedApplicationCardSetup({ orderId: 'order-safe', locale: 'it', checkoutId: 'setup-same' }, user))
      .rejects.toMatchObject({ code: 'payment_processing' });
    expect(missing.mock.calls[0][0]).toBe(VERIFY_ASSISTED_APPLICATION_CARD_SETUP_URL);
  });

  it('keeps an authorized zero-euro registration distinct from a charged payment', async () => {
    stubResponse({ ok: true, orderId: 'order-safe', status: 'authorized', amountCents: 599 });
    await expect(verifyAssistedApplicationCardSetup({ orderId: 'order-safe', locale: 'it', checkoutId: 'setup-same' }, user))
      .resolves.toMatchObject({ status: 'authorized', checkoutId: null, amountCents: 599 });
  });
});

describe('createAssistedApplicationCardSetup explicit retry', () => {
  it('sends the old checkout identity and accepts only a different provider-retryable checkout', async () => {
    const fetchMock = stubResponse({
      ok: true, orderId: 'order-safe', checkoutId: 'setup-new', status: 'pending', recoveryState: 'retryable', amountCents: 599,
    });
    await expect(createAssistedApplicationCardSetup({
      orderId: 'order-safe', locale: 'it', retryTerminalCheckout: true, expectedCheckoutId: 'setup-expired',
    }, user)).resolves.toMatchObject({ status: 'pending', checkoutId: 'setup-new', recoveryState: 'retryable' });
    expect(fetchMock.mock.calls[0][0]).toBe(CREATE_ASSISTED_APPLICATION_CARD_SETUP_URL);
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toMatchObject({
      retryTerminalCheckout: true, expectedCheckoutId: 'setup-expired',
    });
  });

  it('does not accept the old checkout or FAILED as a replacement after an explicit retry', async () => {
    stubResponse({
      ok: true, orderId: 'order-safe', checkoutId: 'setup-expired', status: 'pending', recoveryState: 'retryable',
    });
    await expect(createAssistedApplicationCardSetup({
      orderId: 'order-safe', locale: 'it', retryTerminalCheckout: true, expectedCheckoutId: 'setup-expired',
    }, user)).rejects.toMatchObject({ code: 'payment_processing' });

    stubResponse({
      ok: true, orderId: 'order-safe', checkoutId: 'setup-expired', status: 'terminal', recoveryState: 'terminal', terminalStatus: 'FAILED',
    });
    await expect(createAssistedApplicationCardSetup({
      orderId: 'order-safe', locale: 'it', retryTerminalCheckout: true, expectedCheckoutId: 'setup-expired',
    }, user)).resolves.toMatchObject({ status: 'terminal', terminalStatus: 'FAILED' });
  });
});
