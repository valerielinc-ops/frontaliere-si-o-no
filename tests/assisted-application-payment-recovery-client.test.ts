import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearLocalAssistedApplicationPaymentAttempt,
  getAssistedApplicationPaymentRecoveryQuotedPriceEurCents,
  hasLocalAssistedApplicationPaymentAttempt,
  markAssistedApplicationPaymentAttempt,
  resumeAssistedApplicationPayment,
} from '@/services/assistedApplicationPaymentRecovery';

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
  clearLocalAssistedApplicationPaymentAttempt('order-safe', 'now');
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('resumeAssistedApplicationPayment', () => {
  it.each([
    ['current pay-now order', 299, 299],
    ['previously quoted pay-now order', 399, 399],
    ['legacy order without an allowed stored quote', undefined, 299],
    ['pay-later authorization is not a pay-now quote', 799, 299],
  ] as const)('sends the accepted pay-now quote for %s', async (_label, expectedAmountCents, expectedQuote) => {
    const fetchMock = stubResponse({
      ok: true, status: 'open', paymentProvider: 'sumup', orderId: 'order-safe', checkoutId: 'sumup-same',
    });
    await expect(resumeAssistedApplicationPayment('order-safe', user, {
      quotedPriceEurCents: getAssistedApplicationPaymentRecoveryQuotedPriceEurCents(expectedAmountCents),
    })).resolves.toMatchObject({ status: 'open', orderId: 'order-safe' });
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toMatchObject({
      orderId: 'order-safe', quotedPriceEurCents: expectedQuote,
    });
  });

  it('sends a read-only check for the exact checkout and accepts its retryable proof', async () => {
    const fetchMock = stubResponse({
      ok: true, status: 'open', paymentProvider: 'sumup', orderId: 'order-safe',
      checkoutId: 'sumup-same', amountCents: 399, recoveryState: 'retryable',
    });

    await expect(resumeAssistedApplicationPayment('order-safe', user, {
      verifyPaymentStatus: true, expectedCheckoutId: 'sumup-same',
    })).resolves.toMatchObject({
      status: 'open', paymentProvider: 'sumup', orderId: 'order-safe', checkoutId: 'sumup-same', recoveryState: 'retryable',
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toMatchObject({
      orderId: 'order-safe', verifyPaymentStatus: true, expectedCheckoutId: 'sumup-same',
    });
  });

  it('preserves an uncertain pending result without returning a checkout ID', async () => {
    stubResponse({
      ok: true, status: 'pending', paymentProvider: 'sumup', orderId: 'order-safe', recoveryState: 'pending',
    });

    await expect(resumeAssistedApplicationPayment('order-safe', user, {
      verifyPaymentStatus: true, expectedCheckoutId: 'sumup-same',
    })).resolves.toMatchObject({ status: 'pending', recoveryState: 'pending' });
  });

  it.each(['FAILED', 'EXPIRED'] as const)('returns a same-checkout terminal %s without creating a replacement', async (terminalStatus) => {
    const fetchMock = stubResponse({
      ok: true, status: 'terminal', paymentProvider: 'sumup', orderId: 'order-safe',
      checkoutId: 'sumup-same', recoveryState: 'terminal', terminalStatus,
    });

    await expect(resumeAssistedApplicationPayment('order-safe', user, {
      verifyPaymentStatus: true, expectedCheckoutId: 'sumup-same',
    })).resolves.toMatchObject({ status: 'terminal', checkoutId: 'sumup-same', terminalStatus });
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).not.toHaveProperty('retryTerminalCheckout');
  });

  it('rejects mismatched or legacy unproven checkout identities', async () => {
    stubResponse({
      ok: true, status: 'open', paymentProvider: 'sumup', orderId: 'order-safe',
      checkoutId: 'other-checkout', recoveryState: 'retryable',
    });
    await expect(resumeAssistedApplicationPayment('order-safe', user, {
      verifyPaymentStatus: true, expectedCheckoutId: 'sumup-same',
    })).rejects.toMatchObject({ code: 'invalid_response' });

    stubResponse({ ok: true, status: 'open', paymentProvider: 'sumup', orderId: 'order-safe', checkoutId: 'sumup-same' });
    await expect(resumeAssistedApplicationPayment('order-safe', user, {
      verifyPaymentStatus: true, expectedCheckoutId: 'sumup-same',
    })).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('does not accept a different provider checkout during a SumUp status check', async () => {
    stubResponse({
      ok: true, status: 'open', paymentProvider: 'stripe', orderId: 'order-safe',
      url: 'https://checkout.stripe.com/unrelated',
    });

    await expect(resumeAssistedApplicationPayment('order-safe', user, {
      verifyPaymentStatus: true, expectedCheckoutId: 'sumup-same',
    })).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('allows an explicit expired-checkout retry only when the provider returns a different retryable checkout', async () => {
    const fetchMock = stubResponse({
      ok: true, status: 'open', paymentProvider: 'sumup', orderId: 'order-safe',
      checkoutId: 'sumup-new', amountCents: 399, recoveryState: 'retryable',
    });

    await expect(resumeAssistedApplicationPayment('order-safe', user, {
      verifyPaymentStatus: true, retryTerminalCheckout: true, expectedCheckoutId: 'sumup-expired',
    })).resolves.toMatchObject({ status: 'open', checkoutId: 'sumup-new', recoveryState: 'retryable' });
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toMatchObject({
      verifyPaymentStatus: true, retryTerminalCheckout: true, expectedCheckoutId: 'sumup-expired',
    });
  });

  it('keeps paid reconciliation tied to the same order', async () => {
    stubResponse({ ok: true, status: 'paid', orderId: 'order-safe' });
    await expect(resumeAssistedApplicationPayment('order-safe', user, {
      verifyPaymentStatus: true, expectedCheckoutId: 'sumup-same',
    })).resolves.toMatchObject({ status: 'paid', orderId: 'order-safe' });
  });

  it('keeps the existing two-argument caller contract unchanged', async () => {
    const fetchMock = stubResponse({
      ok: true, status: 'open', paymentProvider: 'sumup', orderId: 'order-safe', checkoutId: 'sumup-same',
    });
    await expect(resumeAssistedApplicationPayment('order-safe', user)).resolves.toMatchObject({ status: 'open' });
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).not.toHaveProperty('verifyPaymentStatus');
  });

  it('does not submit when the transactional marker is missing, mismatched, or served by an older backend', async () => {
    stubResponse({ ok: true, status: 'open', paymentProvider: 'sumup', orderId: 'order-safe', checkoutId: 'sumup-same' });
    await expect(markAssistedApplicationPaymentAttempt('order-safe', 'sumup-same', 'now', 'it', user))
      .rejects.toMatchObject({ code: 'payment_processing' });
    expect(hasLocalAssistedApplicationPaymentAttempt('order-safe', 'sumup-same', 'now')).toBe(false);

    stubResponse({ ok: true, orderId: 'order-safe', checkoutId: 'other-checkout', attemptRecorded: true });
    await expect(markAssistedApplicationPaymentAttempt('order-safe', 'sumup-same', 'now', 'it', user))
      .rejects.toMatchObject({ code: 'payment_processing' });
    expect(hasLocalAssistedApplicationPaymentAttempt('order-safe', 'sumup-same', 'now')).toBe(false);
  });

  it('records the local guard only after the exact server marker succeeds', async () => {
    const fetchMock = stubResponse({ ok: true, orderId: 'order-safe', checkoutId: 'sumup-same', attemptRecorded: true });
    await expect(markAssistedApplicationPaymentAttempt('order-safe', 'sumup-same', 'now', 'it', user)).resolves.toBe(true);
    expect(hasLocalAssistedApplicationPaymentAttempt('order-safe', 'sumup-same', 'now')).toBe(true);
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toMatchObject({
      orderId: 'order-safe', expectedCheckoutId: 'sumup-same', markPaymentAttemptStarted: true,
    });
  });
});
