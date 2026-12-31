import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import express from 'express';

vi.mock('firebase-admin/firestore', () => {
  class DeleteTransform {}
  return {
    FieldValue: {
      delete: () => new DeleteTransform(),
      serverTimestamp: () => '__server_timestamp__',
      increment: (value: number) => ({ __increment: value }),
    },
    Timestamp: { now: () => new Date(), fromMillis: (value: number) => new Date(value) },
  };
});
vi.mock('../functions/src/stripePublisherCore.js', () => ({
  db: () => { throw new Error('db_must_be_injected'); },
  verifyCaller: vi.fn(),
}));
vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async () => ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

import { createMemoryFirestore } from './helpers/memoryFirestore';
import { directRules, matchBlock } from './helpers/firestoreRulesBlock';
import {
  applyCardSetupCheckout,
  handleCreateAssistedApplicationCardSetup,
  handleVerifyAssistedApplicationCardSetup,
  isPayOnSubmissionEnabled,
  sumUpCustomerIdFor,
} from '../functions/src/assistedApplicationCardSetup.js';
import { sumUpSetupCheckoutReference } from '../functions/src/sumupCheckoutReference.js';
import { spontaneousJobId } from '../functions/src/lib/spontaneousChannelId.js';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const firestoreRules = readFileSync(resolve(repoRoot, 'firestore.rules'), 'utf8');

const ORDER = 'order-1';
const USER = 'user-1';

function pendingOrder(overrides: Record<string, any> = {}) {
  return {
    userId: USER, paymentProvider: 'sumup', paymentStatus: 'pending', submissionStatus: 'awaiting_payment',
    sumupCheckoutId: 'pay-checkout', checkoutAttempt: 1, expectedAmountCents: 299,
    orderPageUrl: 'https://frontaliereticino.ch/ordine/order-1/', customerEmail: 'candidate@example.com',
    ...overrides,
  };
}

function authorizedOther(id: string, overrides: Record<string, any> = {}) {
  return [`assisted_applications/${id}`, {
    userId: USER, paymentProvider: 'sumup', paymentOption: 'on_submission', paymentStatus: 'authorized',
    submissionStatus: 'awaiting_upload', chargePending: true, ...overrides,
  }] as const;
}

function fakeSumUp() {
  const created: string[] = [];
  const checkouts = new Map<string, any>();
  const client: any = {
    createCustomer: vi.fn(async () => ({ created: true })),
    createSetupCheckout: vi.fn(async ({ checkoutReference, customerId }: any) => {
      const existing = [...checkouts.values()].find((checkout) => checkout.checkout_reference === checkoutReference);
      if (existing) return { id: existing.id };
      created.push(checkoutReference);
      const id = `setup-${created.length}`;
      checkouts.set(id, { id, checkout_reference: checkoutReference, amount: 0, currency: 'EUR', customer_id: customerId, status: 'PENDING', payment_instrument: { token: 'tok_pending' }, mandate: { status: 'inactive' } });
      return { id };
    }),
    retrieveCheckout: vi.fn(async (id: string) => structuredClone(checkouts.get(id))),
    deactivateCard: vi.fn(async () => ({})),
  };
  return { client, created, checkouts };
}

function setup(orders: Record<string, any> = {}, { flag = true, user = USER }: { flag?: boolean; user?: string } = {}) {
  const memory = createMemoryFirestore({ [`assisted_applications/${ORDER}`]: pendingOrder(), ...orders });
  const sumup = fakeSumUp();
  const postingClosed = vi.fn(async (_input: any) => false);
  const deps = {
    postingClosed,
    db: () => memory.db,
    verify: async () => ({ uid: user, email: 'candidate@example.com' }),
    readFlag: async () => flag,
    getProvider: async () => 'sumup',
    sumup: sumup.client,
  };
  const call = (body: Record<string, any> = {}, method = 'POST') => handleCreateAssistedApplicationCardSetup({
    method,
    get: () => 'Mozilla/5.0 (Macintosh)',
    body: { orderId: ORDER, acceptedTextVersion: 'v1', locale: 'it', ...body },
  }, deps);
  return { memory, sumup, deps, call, postingClosed };
}

function expressRequest(body: Record<string, unknown>) {
  return Object.assign(Object.create(express.request), {
    method: 'POST',
    headers: { 'user-agent': 'Mozilla/5.0' },
    body,
  });
}

const customerId = sumUpCustomerIdFor(USER);

/** What SumUp reports for the card-registration checkout once the candidate went through 3DS. */
function paidSetup(sumup: ReturnType<typeof fakeSumUp>, id: string, overrides: Record<string, any> = {}) {
  const checkout = sumup.checkouts.get(id);
  Object.assign(checkout, { status: 'PAID', mandate: { status: 'active' }, payment_instrument: { token: 'tok_real_1' }, ...overrides });
  return structuredClone(checkout);
}

describe('createAssistedApplicationCardSetup', () => {
  it('opens a 0 € registration checkout and records the consent, without a token anywhere on the order', async () => {
    const { call, memory, sumup } = setup();
    const response = await call();
    expect(response).toMatchObject({ status: 200, body: { ok: true, checkoutId: 'setup-1', orderId: ORDER, status: 'pending', paymentProvider: 'sumup' } });
    expect(sumup.created).toEqual([sumUpSetupCheckoutReference(ORDER, 1)]);
    // Only the pseudonymous id goes to SumUp: no e-mail, no name.
    expect(sumup.client.createCustomer).toHaveBeenCalledWith({ customerId });
    const order = memory.read(`assisted_applications/${ORDER}`)!;
    expect(order.cardSetup).toMatchObject({ checkoutId: 'setup-1', attempt: 1, status: 'pending' });
    expect(order.paymentAuthorization).toMatchObject({ amountCents: 599, currency: 'EUR', textVersion: 'v1', locale: 'it' });
    expect(order.paymentStatus).toBe('pending');
    expect(JSON.stringify(order)).not.toMatch(/tok_|customerId|fc_/);
  });

  describe('an ad the employer closed takes no card', () => {
    const closedAnswer = { status: 409, body: { ok: false, error: 'job_unavailable' } };

    it('opens no registration and leaves the order as it is', async () => {
      const { call, memory, sumup, postingClosed } = setup();
      postingClosed.mockResolvedValue(true);
      const before = structuredClone(memory.read(`assisted_applications/${ORDER}`));
      expect(await call()).toEqual(closedAnswer);
      expect(postingClosed).toHaveBeenCalledExactlyOnceWith({ order: expect.objectContaining({ userId: USER }) });
      expect(memory.read(`assisted_applications/${ORDER}`)).toEqual(before);
      expect(sumup.client.createCustomer).not.toHaveBeenCalled();
      expect(sumup.created).toHaveLength(0);
    });

    it('hands back neither the open form nor the go-ahead to submit it', async () => {
      const { call, memory, postingClosed, sumup } = setup();
      await call();
      const before = structuredClone(memory.read(`assisted_applications/${ORDER}`));
      postingClosed.mockResolvedValue(true);
      expect(await call()).toEqual(closedAnswer);
      expect(await call({ markPaymentAttemptStarted: true, expectedCheckoutId: 'setup-1' })).toEqual(closedAnswer);
      expect(memory.read(`assisted_applications/${ORDER}`)).toEqual(before);
      expect(sumup.created).toHaveLength(1);
    });

    it('still recognizes a card already registered, and answers a status check without looking at the ad', async () => {
      const { call, postingClosed, sumup } = setup();
      await call();
      postingClosed.mockClear().mockResolvedValue(true);
      expect((await call({ verifyPaymentStatus: true, expectedCheckoutId: 'setup-1' })).body).toMatchObject({ recoveryState: 'retryable' });
      expect(postingClosed).not.toHaveBeenCalled();
      paidSetup(sumup, 'setup-1');
      expect((await call()).body).toMatchObject({ ok: true, status: 'authorized' });
      postingClosed.mockClear();
      expect((await call()).body).toMatchObject({ ok: true, status: 'authorized' });
      expect(postingClosed).not.toHaveBeenCalled();
    });
  });

  it('does not look a second time at a spontaneous channel, which its checkout read', async () => {
    const { call, postingClosed } = setup({
      [`assisted_applications/${ORDER}`]: pendingOrder({ jobId: spontaneousJobId('datore-esempio'), applicationKind: 'spontaneous' }),
    });
    postingClosed.mockResolvedValue(true);
    expect((await call()).body).toMatchObject({ ok: true, checkoutId: 'setup-1' });
    expect(postingClosed).not.toHaveBeenCalled();
  });

  it('reuses the open checkout when the call is repeated', async () => {
    const { call, sumup } = setup();
    await call();
    const again = await call();
    expect(again.body).toMatchObject({ ok: true, checkoutId: 'setup-1', status: 'pending' });
    expect(again.body).not.toHaveProperty('recoveryState');
    expect(sumup.created).toHaveLength(1);
  });

  it('checks the same pending registration checkout without creating a substitute', async () => {
    const { call, sumup } = setup();
    await call();

    const result = await call({ verifyPaymentStatus: true, expectedCheckoutId: 'setup-1' });

    expect(result.body).toMatchObject({
      ok: true, checkoutId: 'setup-1', orderId: ORDER, status: 'pending', recoveryState: 'retryable',
    });
    expect(sumup.client.retrieveCheckout).toHaveBeenCalledWith('setup-1');
    expect(sumup.created).toHaveLength(1);
  });

  it('keeps a PENDING setup locked after the browser marks its exact checkout as submitted', async () => {
    const { call, sumup } = setup();
    await call();
    expect((await call({ markPaymentAttemptStarted: true, expectedCheckoutId: 'setup-1' })).body)
      .toMatchObject({ attemptRecorded: true, checkoutId: 'setup-1' });

    const result = await call({ verifyPaymentStatus: true, expectedCheckoutId: 'setup-1' });

    expect(result.body).toMatchObject({
      ok: true, checkoutId: 'setup-1', orderId: ORDER, status: 'pending', recoveryState: 'pending',
    });
    expect(sumup.client.createSetupCheckout).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['provider ID', { id: 'setup-other' }],
    ['order reference', { checkout_reference: 'another-order~setup~1' }],
    ['amount', { amount: 0.01 }],
    ['null amount', { amount: null }],
    ['currency', { currency: 'CHF' }],
    ['customer', { customer_id: 'another-customer' }],
  ])('does not return a PENDING setup for a %s mismatch', async (_label, patch) => {
    const { call, sumup } = setup();
    await call();
    Object.assign(sumup.checkouts.get('setup-1'), patch);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const result = await call({ verifyPaymentStatus: true, expectedCheckoutId: 'setup-1' });

      expect(result).toEqual({ status: 409, body: { ok: false, error: 'payment_processing' } });
      expect(sumup.created).toHaveLength(1);
      const logText = JSON.stringify(logged.mock.calls);
      for (const secret of [ORDER, 'setup-1', 'another-order~setup~1', 'another-customer']) {
        expect(logText).not.toContain(secret);
      }
    } finally {
      logged.mockRestore();
    }
  });

  it('does not return a newly created setup ID before provider fields and customer match', async () => {
    const { call, sumup, memory } = setup();
    sumup.client.retrieveCheckout.mockResolvedValueOnce({
      id: 'setup-1', checkout_reference: sumUpSetupCheckoutReference(ORDER, 1), amount: 0,
      currency: 'EUR', customer_id: 'wrong-customer', status: 'PENDING',
    });
    const result = await call();

    expect(result).toMatchObject({ status: 502, body: { error: 'card_setup_unavailable' } });
    expect(result.body).not.toHaveProperty('checkoutId');
    expect(memory.read(`assisted_applications/${ORDER}`)!.cardSetup).toMatchObject({ status: 'creating' });
  });

  it('refuses to inspect a different checkout ID and keeps the setup locked', async () => {
    const { call, sumup } = setup();
    await call();

    const result = await call({ verifyPaymentStatus: true, expectedCheckoutId: 'pay-checkout' });

    expect(result).toEqual({ status: 409, body: { ok: false, error: 'payment_processing' } });
    expect(sumup.client.retrieveCheckout).toHaveBeenCalledTimes(1);
    expect(sumup.created).toHaveLength(1);
  });

  it.each(['OPEN', 'UNKNOWN', 'CANCELLED'])('does not replace a registration with unrecognized checkout state %s', async (status) => {
    const { call, sumup } = setup();
    await call();
    sumup.checkouts.get('setup-1').status = status;

    const result = await call({ verifyPaymentStatus: true, expectedCheckoutId: 'setup-1' });

    expect(result).toEqual({ status: 409, body: { ok: false, error: 'payment_processing' } });
    expect(sumup.created).toHaveLength(1);
  });

  it('exposes the status-check path only through its separate endpoint and exact setup ID', async () => {
    const { deps, sumup } = setup();
    await handleCreateAssistedApplicationCardSetup({
      method: 'POST', get: () => 'Mozilla/5.0',
      body: { orderId: ORDER, acceptedTextVersion: 'v1', locale: 'it' },
    }, deps);
    sumup.checkouts.get('setup-1').status = 'OPEN';

    const result = await handleVerifyAssistedApplicationCardSetup({
      method: 'POST', get: () => 'Mozilla/5.0',
      body: { orderId: ORDER, acceptedTextVersion: 'v1', locale: 'it', expectedCheckoutId: 'setup-1' },
    }, deps);

    expect(result).toEqual({ status: 409, body: { ok: false, error: 'payment_processing' } });
    expect(sumup.client.retrieveCheckout).toHaveBeenCalledTimes(2);
    expect(sumup.created).toHaveLength(1);
  });

  it('preserves Express request methods and returns unauthenticated for an anonymous verification request', async () => {
    const { deps, sumup } = setup();
    const request = expressRequest({
      orderId: ORDER, acceptedTextVersion: 'v1', locale: 'it', expectedCheckoutId: 'setup-1',
    });
    deps.verify = vi.fn(async (received: any) => {
      expect(received).toBe(request);
      expect(received.get('user-agent')).toBe('Mozilla/5.0');
      expect(received.get('authorization')).toBeUndefined();
      return null;
    });

    const result = await handleVerifyAssistedApplicationCardSetup(request, deps);

    expect(result).toEqual({ status: 401, body: { ok: false, error: 'unauthenticated' } });
    expect(sumup.client.retrieveCheckout).not.toHaveBeenCalled();
    expect(sumup.client.createSetupCheckout).not.toHaveBeenCalled();
  });

  it('preserves Express request methods for an authorized synthetic verification without creating a checkout', async () => {
    const { call, deps, sumup } = setup();
    await call();
    const request = expressRequest({
      orderId: ORDER, acceptedTextVersion: 'v1', locale: 'it',
      expectedCheckoutId: 'setup-1', retryTerminalCheckout: true,
    });
    deps.verify = vi.fn(async (received: any) => {
      expect(received).toBe(request);
      expect(received.get('user-agent')).toBe('Mozilla/5.0');
      expect(received.get('authorization')).toBeUndefined();
      return { uid: USER };
    });

    const result = await handleVerifyAssistedApplicationCardSetup(request, deps);

    expect(result).toMatchObject({
      status: 200, body: { ok: true, checkoutId: 'setup-1', status: 'pending', recoveryState: 'retryable' },
    });
    expect(sumup.client.retrieveCheckout).toHaveBeenCalledWith('setup-1');
    expect(sumup.client.createSetupCheckout).toHaveBeenCalledTimes(1);
  });

  it('does not let the verification endpoint create a replacement when the body asks to retry EXPIRED', async () => {
    const { call, deps, sumup } = setup();
    await call();
    sumup.checkouts.get('setup-1').status = 'EXPIRED';

    const result = await handleVerifyAssistedApplicationCardSetup({
      method: 'POST', get: () => 'Mozilla/5.0',
      body: {
        orderId: ORDER, acceptedTextVersion: 'v1', locale: 'it',
        expectedCheckoutId: 'setup-1', retryTerminalCheckout: true,
      },
    }, deps);

    expect(result).toMatchObject({
      status: 200, body: {
        ok: true, orderId: ORDER, checkoutId: 'setup-1', status: 'terminal',
        recoveryState: 'terminal', terminalStatus: 'EXPIRED',
      },
    });
    expect(sumup.client.createSetupCheckout).toHaveBeenCalledTimes(1);
    expect(sumup.created).toEqual([sumUpSetupCheckoutReference(ORDER, 1)]);
  });

  it.each(['FAILED', 'EXPIRED'])('confirms terminal status %s before an explicit retry', async (status) => {
    const { call, sumup } = setup();
    await call();
    sumup.checkouts.get('setup-1').status = status;

    const result = await call({ verifyPaymentStatus: true, expectedCheckoutId: 'setup-1' });

    expect(result.body).toMatchObject({
      ok: true, orderId: ORDER, checkoutId: 'setup-1', status: 'terminal', recoveryState: 'terminal', terminalStatus: status,
    });
    expect(sumup.created).toEqual([sumUpSetupCheckoutReference(ORDER, 1)]);

    const explicitRetry = await call({ retryTerminalCheckout: true, expectedCheckoutId: 'setup-1' });
    if (status === 'FAILED') {
      expect(explicitRetry.body).toMatchObject({
        ok: true, checkoutId: 'setup-1', orderId: ORDER, status: 'terminal', terminalStatus: 'FAILED',
      });
      expect(sumup.created).toEqual([sumUpSetupCheckoutReference(ORDER, 1)]);
    } else {
      expect(explicitRetry.body).toMatchObject({
        ok: true, checkoutId: 'setup-2', orderId: ORDER, status: 'pending', recoveryState: 'retryable',
      });
      expect(sumup.created).toEqual([sumUpSetupCheckoutReference(ORDER, 1), sumUpSetupCheckoutReference(ORDER, 2)]);
    }
  });

  it('keeps PENDING status-check locked when a pre-submit marker commits during provider retrieval', async () => {
    const { call, sumup } = setup();
    await call();
    const retrieve = sumup.client.retrieveCheckout.getMockImplementation()!;
    let announceRetrieve!: () => void;
    let releaseRetrieve!: () => void;
    const retrieveStarted = new Promise<void>((resolve) => { announceRetrieve = resolve; });
    const retrieveGate = new Promise<void>((resolve) => { releaseRetrieve = resolve; });
    let count = 0;
    sumup.client.retrieveCheckout.mockImplementation(async (id: string) => {
      count += 1;
      if (count === 1) {
        announceRetrieve();
        await retrieveGate;
      }
      return retrieve(id);
    });

    const statusCheck = call({ verifyPaymentStatus: true, expectedCheckoutId: 'setup-1' });
    await retrieveStarted;
    const marker = await call({ markPaymentAttemptStarted: true, expectedCheckoutId: 'setup-1' });
    expect(marker.body).toMatchObject({ attemptRecorded: true, checkoutId: 'setup-1' });
    releaseRetrieve();

    expect((await statusCheck).body).toMatchObject({ recoveryState: 'pending', checkoutId: 'setup-1' });
    expect(sumup.client.createSetupCheckout).toHaveBeenCalledTimes(1);
  });

  it('serializes simultaneous setup pre-submit marker acquisitions', async () => {
    const { call, deps, memory, sumup } = setup();
    await call();
    let transactionTail = Promise.resolve();
    const serializedDb = {
      collection: (name: string) => memory.db.collection(name),
      runTransaction: (callback: (transaction: any) => Promise<unknown>) => {
        const result = transactionTail.then(() => memory.db.runTransaction(callback));
        transactionTail = result.then(() => undefined, () => undefined);
        return result;
      },
    };
    deps.db = () => serializedDb as any;
    const markerBody = { markPaymentAttemptStarted: true, expectedCheckoutId: 'setup-1' };

    const results = await Promise.all([call(markerBody), call(markerBody)]);

    expect(results.filter((result) => result.status === 200)).toHaveLength(1);
    expect(results.filter((result) => result.status === 409)).toHaveLength(1);
    expect(sumup.client.createSetupCheckout).toHaveBeenCalledTimes(1);
  });

  it('rejects an explicit setup retry when its checkout ID no longer matches', async () => {
    const { call, sumup } = setup();
    await call();
    sumup.checkouts.get('setup-1').status = 'FAILED';

    const result = await call({ retryTerminalCheckout: true, expectedCheckoutId: 'other-checkout' });

    expect(result).toEqual({ status: 409, body: { ok: false, error: 'payment_processing' } });
    expect(sumup.created).toHaveLength(1);
  });

  it('reconciles a paid registration as authorization without making a fee charge', async () => {
    const { call, sumup, memory } = setup();
    await call();
    paidSetup(sumup, 'setup-1');

    const result = await call({ verifyPaymentStatus: true, expectedCheckoutId: 'setup-1' });

    expect(result.body).toMatchObject({ ok: true, orderId: ORDER, status: 'authorized' });
    expect(memory.read(`assisted_applications/${ORDER}`)).toMatchObject({ paymentStatus: 'authorized', paymentOption: 'on_submission' });
    expect(sumup.created).toHaveLength(1);
    expect(sumup.client.deactivateCard).not.toHaveBeenCalled();
  });

  it('does not return an authorized result to a status check for a different setup checkout ID', async () => {
    const { call, sumup, memory } = setup();
    await call();
    await applyCardSetupCheckout(paidSetup(sumup, 'setup-1'), { db: memory.db, sumup: sumup.client });

    expect(await call({ verifyPaymentStatus: true, expectedCheckoutId: 'setup-other' })).toEqual({
      status: 409, body: { ok: false, error: 'payment_processing' },
    });
    expect(await call({ verifyPaymentStatus: true, expectedCheckoutId: 'setup-1' })).toMatchObject({
      status: 200, body: { status: 'authorized', orderId: ORDER },
    });
  });

  it('opens attempt 2 with a new reference after the first registration failed', async () => {
    const { call, sumup } = setup();
    await call();
    sumup.checkouts.get('setup-1').status = 'FAILED';
    const again = await call();
    expect(again.body).toMatchObject({ ok: true, checkoutId: 'setup-2' });
    expect(sumup.created).toEqual([sumUpSetupCheckoutReference(ORDER, 1), sumUpSetupCheckoutReference(ORDER, 2)]);
  });

  it('refuses a third open order (cap of 2) and a pending charge_failed', async () => {
    const full = setup(Object.fromEntries([authorizedOther('order-2'), authorizedOther('order-3')]));
    expect((await full.call()).body).toMatchObject({ ok: false, error: 'pay_on_submission_limit' });
    expect(full.sumup.created).toHaveLength(0);
    const unpaid = setup(Object.fromEntries([authorizedOther('order-2', { paymentStatus: 'charge_failed' })]));
    expect((await unpaid.call()).body).toMatchObject({ ok: false, error: 'pay_on_submission_unavailable' });
    const retrying = setup(Object.fromEntries([authorizedOther('order-2', { submissionStatus: 'submitted',
      submissionCharge: { status: 'retry_wait', attempt: 1, nextAttempt: 2, lastError: 'provider_failed' },
    })]));
    expect((await retrying.call()).body).toMatchObject({ ok: false, error: 'pay_on_submission_unavailable' });
    expect(retrying.sumup.created).toHaveLength(0);
    // An order that went out or was withdrawn frees its place.
    const freed = setup(Object.fromEntries([authorizedOther('order-2'), authorizedOther('order-3', { submissionStatus: 'withdrawn' })]));
    expect((await freed.call()).status).toBe(200);
  });

  it('refuses new registrations while the flag is off, but answers an already authorized order', async () => {
    const off = setup({}, { flag: false });
    expect(await off.call()).toMatchObject({ status: 409, body: { error: 'pay_on_submission_unavailable' } });
    expect(off.sumup.created).toHaveLength(0);
    const done = setup(Object.fromEntries([[`assisted_applications/${ORDER}`, pendingOrder({ paymentOption: 'on_submission', paymentStatus: 'authorized', cardSetup: { status: 'authorized' } })]]), { flag: false });
    expect(await done.call()).toMatchObject({ status: 200, body: { status: 'authorized' } });
  });

  it('refuses a paid order, another provider, someone else\'s order, bad input and a crawler', async () => {
    const paid = setup(Object.fromEntries([[`assisted_applications/${ORDER}`, pendingOrder({ paymentStatus: 'paid' })]]));
    expect((await paid.call()).body.error).toBe('pay_on_submission_unavailable');
    const stripe = setup(Object.fromEntries([[`assisted_applications/${ORDER}`, pendingOrder({ paymentProvider: 'stripe' })]]));
    expect((await stripe.call()).body.error).toBe('pay_on_submission_unavailable');
    expect((await setup({}, { user: 'someone-else' }).call()).status).toBe(403);
    const base = setup();
    expect((await base.call({ locale: 'es' })).status).toBe(400);
    expect((await base.call({ orderId: '../x' })).status).toBe(400);
    expect((await base.call({}, 'GET')).status).toBe(405);
    const bot = await handleCreateAssistedApplicationCardSetup({ method: 'POST', get: () => 'HeadlessChrome/120', body: { orderId: ORDER, acceptedTextVersion: 'v1', locale: 'it' } }, base.deps);
    expect(bot.status).toBe(403);
  });

  it('recovers an ambiguous SumUp create with the same reference instead of creating a substitute', async () => {
    const { call, sumup, memory } = setup();
    const providerCreate = sumup.client.createSetupCheckout.getMockImplementation()!;
    sumup.client.createSetupCheckout.mockImplementationOnce(async (input: any) => {
      await providerCreate(input);
      throw Object.assign(new Error('lost response'), { status: 503 });
    });
    expect((await call()).status).toBe(502);
    expect(memory.read(`assisted_applications/${ORDER}`)!.paymentStatus).toBe('pending');
    expect(await call()).toMatchObject({ status: 200, body: { ok: true, checkoutId: 'setup-1', orderId: ORDER } });
    expect(memory.read(`assisted_applications/${ORDER}`)!.cardSetup).toMatchObject({
      checkoutId: 'setup-1', attempt: 1, status: 'pending',
    });
    expect(sumup.created).toEqual([sumUpSetupCheckoutReference(ORDER, 1)]);
    expect(sumup.client.createSetupCheckout).toHaveBeenCalledTimes(2);
  });

  it('recovers an explicit expired-checkout retry from its same reserved setup reference after a lost response', async () => {
    const { call, memory, sumup } = setup();
    await call();
    sumup.checkouts.get('setup-1').status = 'EXPIRED';
    const create = sumup.client.createSetupCheckout.getMockImplementation()!;
    sumup.client.createSetupCheckout.mockImplementationOnce(async (input: any) => {
      await create(input);
      throw Object.assign(new Error('lost response'), { status: 503 });
    });
    const retry = { retryTerminalCheckout: true, expectedCheckoutId: 'setup-1' };

    expect((await call(retry)).status).toBe(502);
    expect(memory.read(`assisted_applications/${ORDER}`)!.cardSetup).toMatchObject({
      checkoutId: null, attempt: 2, status: 'creating', previousCheckoutId: 'setup-1',
    });
    expect(await call(retry)).toMatchObject({ status: 200, body: { ok: true, checkoutId: 'setup-2', orderId: ORDER } });
    expect(sumup.created).toEqual([sumUpSetupCheckoutReference(ORDER, 1), sumUpSetupCheckoutReference(ORDER, 2)]);
    expect(sumup.client.createSetupCheckout).toHaveBeenCalledTimes(3);
    expect(memory.read(`assisted_applications/${ORDER}`)!.cardSetup).toMatchObject({
      checkoutId: 'setup-2', attempt: 2, status: 'pending',
    });
  });

  it('logs the failed step with only the error name and status (never IDs, message, token or customer)', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { call, sumup } = setup();
      sumup.client.createCustomer.mockRejectedValueOnce(Object.assign(new Error('secret-body tok_leak person@example.test'), { name: 'SumUpError', status: 503 }));
      expect((await call()).status).toBe(502);
      expect(logged).toHaveBeenCalledWith('[assistedApplicationCardSetup] create customer failed', 'SumUpError', 503);
      const second = setup();
      second.sumup.client.createSetupCheckout.mockRejectedValueOnce(Object.assign(new Error('down'), { name: 'SumUpError', status: 500 }));
      expect((await second.call()).status).toBe(502);
      expect(logged).toHaveBeenCalledWith('[assistedApplicationCardSetup] create setup checkout failed', 'SumUpError', 500);
      const text = JSON.stringify(logged.mock.calls);
      expect(text).not.toContain(ORDER);
      expect(text).not.toContain('tok_leak');
      expect(text).not.toContain('person@example.test');
      expect(text).not.toContain(sumUpCustomerIdFor(USER));
    } finally {
      logged.mockRestore();
    }
  });
});

describe('applyCardSetupCheckout', () => {
  async function registered() {
    const ctx = setup();
    await ctx.call();
    return ctx;
  }

  it('authorizes the order only on PAID + active mandate + token, and stores the token server-side only', async () => {
    const { memory, sumup } = await registered();
    const checkout = paidSetup(sumup, 'setup-1');
    const result = await applyCardSetupCheckout(checkout, { db: memory.db, sumup: sumup.client });
    expect(result).toMatchObject({ handled: true, outcome: 'authorized', paymentStatus: 'unpaid' });
    expect(memory.read(`assisted_applications/${ORDER}`)).toMatchObject({
      paymentStatus: 'authorized', paymentOption: 'on_submission', submissionStatus: 'awaiting_upload',
      authorizedAt: '__server_timestamp__', chargePending: true, cardSetup: { status: 'authorized' },
      submissionCharge: { status: 'scheduled' },
    });
    expect(memory.read(`assisted_application_payment_secrets/${ORDER}`)).toMatchObject({ userId: USER, customerId, token: 'tok_real_1', setupCheckoutId: 'setup-1' });
    expect(JSON.stringify(memory.read(`assisted_applications/${ORDER}`))).not.toContain('tok_real_1');
    const events = memory.list(`assisted_applications/${ORDER}/events/`).map((path) => memory.read(path)!.eventType);
    expect(events).toEqual(['payment_authorized']);
  });

  it('does not authorize a PENDING checkout that already carries a token (mandate inactive)', async () => {
    const { memory, sumup } = await registered();
    const pending = structuredClone(sumup.checkouts.get('setup-1'));
    expect(pending.payment_instrument.token).toBeTruthy();
    await applyCardSetupCheckout(pending, { db: memory.db, sumup: sumup.client });
    expect(memory.read(`assisted_applications/${ORDER}`)).toMatchObject({ paymentStatus: 'pending', cardSetup: { status: 'pending' } });
    expect(memory.read(`assisted_application_payment_secrets/${ORDER}`)).toBeUndefined();
    // PAID without an active mandate, or without a token, does not authorize either.
    for (const patch of [{ mandate: { status: 'inactive' } }, { payment_instrument: {} }]) {
      const ctx = await registered();
      await applyCardSetupCheckout(paidSetup(ctx.sumup, 'setup-1', patch), { db: ctx.memory.db, sumup: ctx.sumup.client });
      expect(ctx.memory.read(`assisted_applications/${ORDER}`)!.paymentStatus).toBe('pending');
      expect(ctx.memory.read(`assisted_application_payment_secrets/${ORDER}`)).toBeUndefined();
    }
  });

  it('is idempotent on a double webhook', async () => {
    const { memory, sumup } = await registered();
    const checkout = paidSetup(sumup, 'setup-1');
    await applyCardSetupCheckout(checkout, { db: memory.db, sumup: sumup.client });
    const first = structuredClone(memory.read(`assisted_applications/${ORDER}`));
    const second = await applyCardSetupCheckout(checkout, { db: memory.db, sumup: sumup.client });
    expect(second.outcome).toBe('already_authorized');
    expect(memory.read(`assisted_applications/${ORDER}`)).toEqual(first);
    expect(memory.list(`assisted_applications/${ORDER}/events/`)).toHaveLength(1);
  });

  it('never treats the 0 € amount as a payment mismatch: a failed or expired registration leaves the order pending and retryable', async () => {
    for (const status of ['FAILED', 'EXPIRED']) {
      const { memory, sumup, call } = await registered();
      const checkout = { ...structuredClone(sumup.checkouts.get('setup-1')), status };
      const result = await applyCardSetupCheckout(checkout, { db: memory.db, sumup: sumup.client });
      expect(result.handled).toBe(true);
      expect(memory.read(`assisted_applications/${ORDER}`)).toMatchObject({ paymentStatus: 'pending', submissionStatus: 'awaiting_payment', cardSetup: { status: status === 'EXPIRED' ? 'expired' : 'failed' } });
      expect((await call()).body).toMatchObject({ ok: true, checkoutId: 'setup-2' });
    }
  });

  it('does not turn an undocumented CANCELLED checkout status into a terminal setup failure', async () => {
    const { memory, sumup } = await registered();
    const checkout = { ...structuredClone(sumup.checkouts.get('setup-1')), status: 'CANCELLED' };

    const result = await applyCardSetupCheckout(checkout, { db: memory.db, sumup: sumup.client });

    expect(result).toMatchObject({ handled: true, outcome: 'ignored' });
    expect(memory.read(`assisted_applications/${ORDER}`)).toMatchObject({
      paymentStatus: 'pending', cardSetup: { status: 'pending', checkoutId: 'setup-1' },
    });
  });

  it('ignores a checkout that is not the one on the order, or whose amount is not 0 €', async () => {
    const { memory, sumup } = await registered();
    const stranger = { ...paidSetup(sumup, 'setup-1'), id: 'setup-other' };
    expect((await applyCardSetupCheckout(stranger, { db: memory.db, sumup: sumup.client })).outcome).toBe('reference_mismatch');
    const amount = { ...paidSetup(sumup, 'setup-1'), amount: 2.99 };
    expect((await applyCardSetupCheckout(amount, { db: memory.db, sumup: sumup.client })).handled).toBe(false);
    expect(memory.read(`assisted_applications/${ORDER}`)!.paymentStatus).toBe('pending');
  });

  it('leaves a paid order alone and switches the useless card off', async () => {
    const { memory, sumup } = await registered();
    memory.docs.set(`assisted_applications/${ORDER}`, { ...memory.read(`assisted_applications/${ORDER}`)!, paymentStatus: 'paid' });
    const result = await applyCardSetupCheckout(paidSetup(sumup, 'setup-1'), { db: memory.db, sumup: sumup.client });
    expect(result.outcome).toBe('order_not_payable');
    expect(memory.read(`assisted_applications/${ORDER}`)!.paymentStatus).toBe('paid');
    expect(sumup.client.deactivateCard).toHaveBeenCalledWith({ customerId, token: 'tok_real_1' });
    expect(memory.read(`assisted_application_payment_secrets/${ORDER}`)).toBeUndefined();
  });

  it('enforces the cap again at confirmation and switches the card off', async () => {
    const { memory, sumup } = await registered();
    for (const id of ['order-2', 'order-3']) memory.docs.set(...authorizedOther(id) as [string, any]);
    const result = await applyCardSetupCheckout(paidSetup(sumup, 'setup-1'), { db: memory.db, sumup: sumup.client });
    expect(result.outcome).toBe('limit_reached');
    expect(memory.read(`assisted_applications/${ORDER}`)).toMatchObject({ paymentStatus: 'pending', cardSetup: { status: 'limit_reached' } });
    expect(sumup.client.deactivateCard).toHaveBeenCalledOnce();
  });
});

describe('the registration switch and the secrets collection', () => {
  it('is on only for the value `on`, and off when Remote Config cannot be read', async () => {
    expect(await isPayOnSubmissionEnabled(async () => 'on')).toBe(true);
    expect(await isPayOnSubmissionEnabled(async () => ' ON ')).toBe(true);
    for (const value of ['off', '', 'true', undefined]) expect(await isPayOnSubmissionEnabled(async () => value as any)).toBe(false);
    expect(await isPayOnSubmissionEnabled(async () => { throw new Error('rc_down'); })).toBe(false);
  });

  it('never exposes the SumUp customer id of the uid itself', () => {
    expect(sumUpCustomerIdFor(USER)).toMatch(/^fc_[0-9a-f]{40}$/);
    expect(sumUpCustomerIdFor(USER)).not.toContain(USER);
    expect(sumUpCustomerIdFor('user-2')).not.toBe(sumUpCustomerIdFor(USER));
  });

  it('keeps the payment secrets closed to every client', () => {
    const rules = directRules(matchBlock(firestoreRules, 'match /assisted_application_payment_secrets/{orderId}'));
    expect(rules).toMatch(/allow read, write: if false;/);
    expect(rules).not.toMatch(/if (true|request)/);
  });
});

// «Paga dopo» went from 5,99 € to 7,99 €: a registration is charged at most what its page showed.
describe('the «paga dopo» price a page showed (quotedPriceEurCents)', () => {
  const path = `assisted_applications/${ORDER}`;
  const quoted = (quotedPriceEurCents: unknown) => ({ quotedPriceEurCents });

  it.each([
    ['no field, a page built before the change', {}, 599],
    ['the new price', quoted(799), 799],
    ['the old price', quoted(599), 599],
  ])('%s is what gets authorized and answered', async (_label, body, expected) => {
    const { call, memory, sumup, deps } = setup();
    expect((await call(body)).body).toMatchObject({ ok: true, checkoutId: 'setup-1', amountCents: expected });
    expect(memory.read(path)!.paymentAuthorization).toMatchObject({ amountCents: expected, currency: 'EUR' });
    await applyCardSetupCheckout(paidSetup(sumup, 'setup-1'), { db: deps.db, sumup: sumup.client });
    expect(memory.read(path)!.paymentStatus).toBe('authorized');
    expect(memory.read(`${path}/events/payment-authorized-1`)).toMatchObject({ amountCents: expected });
    // A repeat on the registered card names the same amount.
    expect((await call(quoted(799))).body).toMatchObject({ status: 'authorized', amountCents: expected });
  });

  it.each([399, 500, 'abc', '799', 799.5, -799, 0, null])('refuses %j and registers nothing', async (price) => {
    const { call, memory, sumup } = setup();
    expect(await call(quoted(price))).toEqual({ status: 400, body: { ok: false, error: 'invalid_quoted_price' } });
    expect(memory.read(path)!.paymentAuthorization).toBeUndefined();
    expect(sumup.created).toHaveLength(0);
  });

  it('lowers an open 7,99 € registration to what an older tab shows', async () => {
    const { call, memory } = setup();
    await call(quoted(799));
    expect((await call({ acceptedTextVersion: 'v1' })).body).toMatchObject({ checkoutId: 'setup-1', amountCents: 599 });
    expect(memory.read(path)!.paymentAuthorization).toMatchObject({ amountCents: 599, textVersion: 'v1' });
  });

  it('never raises an open 5,99 € registration', async () => {
    const { call, memory } = setup();
    await call();
    expect((await call({ ...quoted(799), acceptedTextVersion: 'v2' })).body).toMatchObject({ checkoutId: 'setup-1', amountCents: 599 });
    expect(memory.read(path)!.paymentAuthorization).toMatchObject({ amountCents: 599, textVersion: 'v1' });
  });

  it('reuses the reserved setup reference after a provider error before checkout creation', async () => {
    const { call, memory, sumup } = setup();
    sumup.client.createSetupCheckout.mockRejectedValueOnce(new Error('sumup_down'));
    expect((await call()).status).toBe(502);
    expect((await call(quoted(799)))).toMatchObject({ status: 200, body: { ok: true, checkoutId: 'setup-1' } });
    expect(memory.read(path)!.paymentAuthorization).toMatchObject({ amountCents: 599 });
    expect(sumup.client.createSetupCheckout).toHaveBeenCalledTimes(2);
    expect(sumup.created).toEqual([sumUpSetupCheckoutReference(ORDER, 1)]);
  });

  it('reserves one owner for concurrent retries and reuses the published checkout after a network retry', async () => {
    const { call, deps, memory, sumup } = setup();
    await call();
    sumup.checkouts.get('setup-1').status = 'FAILED';

    let transactionTail = Promise.resolve();
    const serializedDb = {
      collection: (name: string) => memory.db.collection(name),
      runTransaction: (callback: (transaction: any) => Promise<unknown>) => {
        const result = transactionTail.then(() => memory.db.runTransaction(callback));
        transactionTail = result.then(() => undefined, () => undefined);
        return result;
      },
    };
    deps.db = () => serializedDb as any;

    let announceCreate!: () => void;
    let releaseCreate!: () => void;
    const createStarted = new Promise<void>((resolve) => { announceCreate = resolve; });
    const createGate = new Promise<void>((resolve) => { releaseCreate = resolve; });
    const providerCreate = sumup.client.createSetupCheckout.getMockImplementation()!;
    sumup.client.createSetupCheckout.mockImplementationOnce(async (input: any) => {
      announceCreate();
      await createGate;
      return providerCreate(input);
    });

    const first = call();
    await createStarted;
    const concurrent = call();

    releaseCreate();
    const results = await Promise.all([first, concurrent]);
    expect(results.filter((result) => result.status === 200)).toHaveLength(1);
    expect(results.filter((result) => result.status === 409)).toHaveLength(1);
    expect(results.find((result) => result.status === 200)).toMatchObject({ body: { checkoutId: 'setup-2', orderId: ORDER } });
    expect((await call()).body).toMatchObject({ checkoutId: 'setup-2', orderId: ORDER });
    expect(sumup.client.createSetupCheckout).toHaveBeenCalledTimes(2);
    expect(memory.read(`assisted_applications/${ORDER}`)!.cardSetup).toMatchObject({
      checkoutId: 'setup-2', attempt: 2, status: 'pending', reservationId: null,
    });
  });

  it('a new registration after a failed one is at the price this page shows', async () => {
    const { call, memory, sumup } = setup();
    await call();
    sumup.checkouts.get('setup-1').status = 'FAILED';
    expect((await call(quoted(799))).body).toMatchObject({ checkoutId: 'setup-2', amountCents: 799 });
    expect(memory.read(path)!.paymentAuthorization).toMatchObject({ amountCents: 799 });
  });
});
