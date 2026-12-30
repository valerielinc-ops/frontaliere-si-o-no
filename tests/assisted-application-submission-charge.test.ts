import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

import { createMemoryFirestore } from './helpers/memoryFirestore';
import {
  ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
  canStartAssistedApplicationWork,
} from '../functions/src/assistedApplicationConstants.js';
import {
  ensureFallbackPaymentCheckout,
  PAY_LATER_DUNNING_DEADLINE_MS,
  chargeReleasable,
  closeUnsentCharge,
  declineHeldCharge,
  purgePaymentSecrets,
  releaseHeldCharge,
  runSubmissionChargeCycle,
} from '../functions/src/assistedApplicationSubmissionCharge.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
let cycleNow = NOW;
beforeEach(() => {
  cycleNow = NOW;
  vi.spyOn(Date, 'now').mockImplementation(() => cycleNow);
});
afterEach(() => vi.mocked(Date.now).mockRestore());

/** The in-memory transaction is not isolated: serialise them, as Firestore's contention retry effectively does. */
function serialised(memory: ReturnType<typeof createMemoryFirestore>) {
  let tail: Promise<unknown> = Promise.resolve();
  const db = memory.db;
  const original = db.runTransaction.bind(db);
  db.runTransaction = (callback: any) => {
    const run = tail.then(() => original(callback));
    tail = run.catch(() => undefined);
    return run;
  };
  return db;
}

function authorizedOrder(overrides: Record<string, any> = {}) {
  return {
    userId: 'user-1',
    paymentProvider: 'sumup',
    paymentOption: 'on_submission',
    paymentStatus: 'authorized',
    submissionStatus: 'submitted',
    chargePending: true,
    submittedAt: NOW - 2 * 60 * 60 * 1000,
    checkoutAttempt: 1,
    submissionCharge: { status: 'scheduled', attempt: 0, nextAttempt: 1 },
    paymentAuthorization: { amountCents: 599, currency: 'EUR', textVersion: 'v1', locale: 'it' },
    ...overrides,
  };
}

function seed(orderId = 'order-1', order: Record<string, any> = authorizedOrder(), flow: Record<string, any> | null = { state: 'submitted' }) {
  const memory = createMemoryFirestore({
    [`assisted_applications/${orderId}`]: order,
    [`assisted_application_payment_secrets/${orderId}`]: { userId: order.userId, customerId: 'fc_test', token: 'tok_test_1' },
    ...(flow ? { [`assisted_applications/${orderId}/automation/flow`]: flow } : {}),
  });
  return { memory, db: serialised(memory), orderId };
}

type Behaviour = 'paid' | 'declined' | 'timeout_then_paid' | 'timeout_then_pending' | 'timeout_then_declined' | 'reject_400';

/** A fake SumUp: one object, every call counted, each checkout keeping its own state like the real thing. */
function fakeSumUp(behaviour: Behaviour | Behaviour[] = 'paid') {
  const checkouts = new Map<string, any>();
  const calls = { created: [] as string[], puts: [] as string[], deactivated: [] as string[], retrieved: 0 };
  const plan = Array.isArray(behaviour) ? [...behaviour] : null;
  const next = () => (plan ? plan.shift() || 'declined' : behaviour as Behaviour);
  const byRef = new Map<string, string>();
  const client = {
    createCustomer: vi.fn(),
    createSetupCheckout: vi.fn(),
    createPaymentCheckout: vi.fn(async ({ orderId, checkoutAttempt }: any) => ({ id: `fallback-${orderId}-${checkoutAttempt}` })),
    createChargeCheckout: vi.fn(async ({ checkoutReference, amountCents }: any) => {
      calls.created.push(checkoutReference);
      // The same reference gives back the same checkout (SumUp: 409 DUPLICATED_CHECKOUT, then recovered).
      const existing = byRef.get(checkoutReference);
      if (existing) return { id: existing };
      const id = `chk-${calls.created.length}`;
      byRef.set(checkoutReference, id);
      checkouts.set(id, { id, checkout_reference: checkoutReference, amount: amountCents / 100, currency: 'EUR', status: 'PENDING', transactions: [] });
      return { id };
    }),
    retrieveCheckout: vi.fn(async (id: string) => {
      calls.retrieved += 1;
      const checkout = checkouts.get(id);
      if (!checkout) throw Object.assign(new Error('not_found'), { status: 404 });
      return structuredClone(checkout);
    }),
    chargeWithSavedCard: vi.fn(async ({ checkoutId }: any) => {
      calls.puts.push(checkoutId);
      const checkout = checkouts.get(checkoutId);
      if (checkout.status !== 'PENDING' && checkout.transactions.length) {
        throw Object.assign(new Error('conflict'), { status: 409 });
      }
      const kind = next();
      if (kind === 'reject_400') throw Object.assign(new Error('bad'), { status: 400 });
      if (kind === 'paid' || kind === 'timeout_then_paid') {
        Object.assign(checkout, { status: 'PAID', transactions: [{ id: `txn-${checkoutId}`, transaction_code: `TC-${checkoutId}`, status: 'SUCCESSFUL' }] });
      } else if (kind === 'declined' || kind === 'timeout_then_declined') {
        Object.assign(checkout, { status: 'FAILED', transactions: [{ id: `txn-${checkoutId}`, status: 'FAILED' }] });
      }
      if (kind.startsWith('timeout')) throw Object.assign(new Error('timeout'), { status: 504 });
      return structuredClone(checkout);
    }),
    deactivateCard: vi.fn(async ({ token }: any) => { calls.deactivated.push(token); return {}; }),
  };
  return { client, calls, checkouts };
}

const cycle = (db: any, sumup: any, nowMs = NOW) => {
  cycleNow = nowMs;
  return runSubmissionChargeCycle({ db, sumup, nowMs });
};
const orderOf = (memory: any, id = 'order-1') => memory.read(`assisted_applications/${id}`);
const secretsOf = (memory: any, id = 'order-1') => memory.read(`assisted_application_payment_secrets/${id}`);
const eventTypes = (memory: any, id = 'order-1') => memory.list(`assisted_applications/${id}/events/`).map((path: string) => memory.read(path).eventType);

describe('«paga dopo»: the charge after the application was sent', () => {
  it('charges 5.99 € once and leaves the order paid, refundable and with the card off', async () => {
    const { memory, db } = seed();
    const sumup = fakeSumUp('paid');
    const summary = await cycle(db, sumup.client);
    expect(summary.charged).toBe(1);
    expect(sumup.calls.created).toEqual(['order-1~charge~1']);
    expect(sumup.calls.puts).toHaveLength(1);
    expect(orderOf(memory)).toMatchObject({
      paymentStatus: 'paid', amountTotal: 599, expectedAmountCents: 599, chargePending: false,
      sumupTransactionId: 'txn-chk-1', sumupTransactionCode: 'TC-chk-1',
      submissionCharge: { status: 'succeeded', attempt: 1 },
    });
    expect(eventTypes(memory)).toContain('charge_succeeded');
    expect(sumup.calls.deactivated).toEqual(['tok_test_1']);
    expect(secretsOf(memory).token).toBeNull();
    // A second cycle finds nothing to do.
    await cycle(db, sumup.client);
    expect(sumup.calls.puts).toHaveLength(1);
  });

  it('starts no saved-card attempt while a withdrawal is sending', async () => {
    const { memory, db } = seed('order-1', authorizedOrder({ unpaidWithdrawal: { status: 'sending' } }));
    const sumup = fakeSumUp('paid');
    await cycle(db, sumup.client);
    expect(sumup.calls.created).toEqual([]);
    expect(sumup.calls.puts).toEqual([]);
    expect(orderOf(memory).paymentStatus).toBe('authorized');
  });

  it('holds a late saved-card capture until withdrawal delivery is resolved', async () => {
    const { memory, db } = seed();
    const sumup = fakeSumUp('paid');
    const providerCharge = sumup.client.chargeWithSavedCard.getMockImplementation()!;
    sumup.client.chargeWithSavedCard.mockImplementationOnce(async (...args) => {
      const checkout = await providerCharge(...args);
      await db.collection('assisted_applications').doc('order-1').set({
        unpaidWithdrawal: { status: 'sending' },
      }, { merge: true });
      return checkout;
    });
    await cycle(db, sumup.client);
    expect(orderOf(memory)).toMatchObject({
      paymentStatus: 'authorized',
      unpaidWithdrawal: { heldPayment: { paymentStatus: 'paid', sumupTransactionId: 'txn-chk-1', amountTotal: 599 } },
    });
    expect(orderOf(memory).paidAt).toBeUndefined();
  });

  it('charges once even with two concurrent cycles', async () => {
    const { memory, db } = seed();
    const sumup = fakeSumUp('paid');
    await Promise.all([cycle(db, sumup.client), cycle(db, sumup.client)]);
    expect(sumup.calls.puts).toHaveLength(1);
    expect(orderOf(memory).paymentStatus).toBe('paid');
  });

  it('after a timeout that did capture the money records one charge and never PUTs again', async () => {
    const { memory, db } = seed();
    const sumup = fakeSumUp('timeout_then_paid');
    await cycle(db, sumup.client);
    expect(sumup.calls.puts).toHaveLength(1);
    expect(orderOf(memory)).toMatchObject({ paymentStatus: 'paid', submissionCharge: { status: 'succeeded' } });
    await cycle(db, sumup.client, NOW + 10 * DAY);
    expect(sumup.calls.puts).toHaveLength(1);
  });

  it('keeps an unknown outcome unknown: no new attempt while the checkout is still pending, then holds it after a day', async () => {
    const { memory, db } = seed();
    const sumup = fakeSumUp('timeout_then_pending');
    await cycle(db, sumup.client);
    expect(orderOf(memory).submissionCharge).toMatchObject({ status: 'unknown', attempt: 1 });
    await cycle(db, sumup.client, NOW + 60 * 60 * 1000);
    await cycle(db, sumup.client, NOW + 2 * 60 * 60 * 1000);
    expect(sumup.calls.puts).toHaveLength(1);
    expect(sumup.calls.created).toEqual(['order-1~charge~1']);
    await cycle(db, sumup.client, NOW + DAY + 60 * 1000);
    expect(orderOf(memory)).toMatchObject({ chargePending: false, submissionCharge: { status: 'held', reason: 'charge_outcome_unknown' } });
    expect(sumup.calls.puts).toHaveLength(1);
  });

  it('daily3 retries at +1 and +2 days with a new reference, then makes withdrawal due at +3 days', async () => {
    const { memory, db } = seed();
    const sumup = fakeSumUp('declined');
    expect(await ensureFallbackPaymentCheckout({ db, orderId: 'order-1', sumup: sumup.client })).toMatchObject({ skipped: true });
    expect(sumup.client.createPaymentCheckout).not.toHaveBeenCalled();
    await cycle(db, sumup.client);
    const dunning = orderOf(memory).submissionCharge.dunning;
    expect(dunning).toEqual({ schedule: 'daily3', startedAt: NOW, deadlineAt: NOW + 3 * DAY });
    expect(orderOf(memory)).toMatchObject({ chargePending: true, sumupCheckoutId: 'fallback-order-1-2',
      submissionCharge: { status: 'retry_wait', attempt: 1, nextAttempt: 2, dunning } });
    // Not due yet: nothing happens.
    await cycle(db, sumup.client, NOW + DAY - 1);
    expect(sumup.calls.puts).toHaveLength(1);
    await cycle(db, sumup.client, NOW + DAY);
    expect(orderOf(memory).submissionCharge).toMatchObject({ status: 'retry_wait', attempt: 2, dueAt: NOW + 2 * DAY, dunning });
    await cycle(db, sumup.client, NOW + 2 * DAY);
    expect(sumup.calls.created).toEqual(['order-1~charge~1', 'order-1~charge~2', 'order-1~charge~3']);
    expect(sumup.calls.puts).toHaveLength(3);
    expect(orderOf(memory)).toMatchObject({
      paymentStatus: 'charge_failed', paymentOption: 'on_submission', submissionStatus: 'submitted',
      sumupCheckoutId: 'fallback-order-1-2', expectedAmountCents: 599, chargePending: false,
    });
    expect(orderOf(memory).submissionCharge.dunning).toEqual(dunning);
    expect(sumup.client.createPaymentCheckout).toHaveBeenCalledTimes(1);
    expect(eventTypes(memory)).toEqual(expect.arrayContaining(['charge_attempt_failed', 'charge_failed']));
    expect(sumup.calls.deactivated).toEqual(['tok_test_1']);
    await cycle(db, sumup.client, NOW + 3 * DAY - 1);
    expect(orderOf(memory).unpaidWithdrawal).toBeUndefined();
    await cycle(db, sumup.client, NOW + 3 * DAY);
    expect(orderOf(memory).unpaidWithdrawal).toMatchObject({ status: 'due', dueAt: NOW + 3 * DAY });
    await cycle(db, sumup.client, NOW + 30 * DAY);
    expect(sumup.calls.puts).toHaveLength(3);
  });

  it('keeps the already-announced deadline and retry dates for dunning without a schedule', async () => {
    const dueAt = NOW + 2 * DAY;
    const dunning = { startedAt: NOW, deadlineAt: NOW + PAY_LATER_DUNNING_DEADLINE_MS };
    const { memory, db } = seed('order-1', authorizedOrder({ submissionCharge: {
      status: 'retry_wait', attempt: 1, nextAttempt: 2, dueAt, firstAttemptAt: NOW, lastError: 'provider_failed', dunning,
    } }));
    const sumup = fakeSumUp('declined');
    await cycle(db, sumup.client, NOW + DAY);
    expect(orderOf(memory)).toMatchObject({ sumupCheckoutId: 'fallback-order-1-2', submissionCharge: { dueAt, dunning } });
    expect(sumup.calls.puts).toHaveLength(0);
    await cycle(db, sumup.client, dueAt);
    expect(orderOf(memory).submissionCharge).toMatchObject({ attempt: 2, dueAt: NOW + 6 * DAY });
    await cycle(db, sumup.client, NOW + 6 * DAY);
    expect(sumup.calls.puts).toHaveLength(2);
    expect(orderOf(memory).submissionCharge.dunning).toEqual(dunning);
  });

  it('starts daily3 at the first reminder for a previously declined order without dunning', async () => {
    const { memory, db } = seed('order-1', authorizedOrder({ submissionCharge: {
      status: 'retry_wait', attempt: 1, nextAttempt: 2, dueAt: NOW, firstAttemptAt: NOW - 2 * DAY, lastError: 'provider_failed',
    } }));
    const sumup = fakeSumUp('paid');
    await cycle(db, sumup.client, NOW);
    expect(sumup.calls.puts).toHaveLength(0);
    expect(orderOf(memory).submissionCharge).toMatchObject({
      dueAt: NOW + DAY,
      dunning: { schedule: 'daily3', startedAt: NOW, deadlineAt: NOW + 3 * DAY },
    });
    await cycle(db, sumup.client, NOW + DAY);
    expect(orderOf(memory)).toMatchObject({ paymentStatus: 'paid', submissionCharge: {
      dunning: { closedAt: NOW + DAY, closeReason: 'automatic_payment' },
    } });
  });

  it('flags the saved-card capture when the fallback checkout wins during a retry', async () => {
    const { memory, db } = seed();
    const sumup = fakeSumUp(['declined', 'paid']);
    await cycle(db, sumup.client);
    const charge = sumup.client.chargeWithSavedCard.getMockImplementation()!;
    sumup.client.chargeWithSavedCard.mockImplementationOnce(async (args) => {
      expect(orderOf(memory).sumupCheckoutId).toBe('fallback-order-1-2');
      await db.collection('assisted_applications').doc('order-1').set({
        paymentStatus: 'paid', sumupTransactionId: 'manual-payment',
        submissionCharge: { dunning: { closedAt: NOW + 2 * DAY, closeReason: 'checkout_payment' } },
      }, { merge: true });
      return charge(args);
    });
    await cycle(db, sumup.client, NOW + 2 * DAY + 1);
    expect(orderOf(memory)).toMatchObject({
      paymentStatus: 'paid', sumupTransactionId: 'manual-payment',
      duplicatePayment: { source: 'charge_after_payment', amountCents: 599 },
    });
    expect(eventTypes(memory).filter((type: string) => type === 'duplicate_payment_detected')).toHaveLength(1);
  });

  it('a request SumUp refuses (4xx) is held for the owner, not counted as a declined card', async () => {
    const { memory, db } = seed();
    const sumup = fakeSumUp('reject_400');
    await cycle(db, sumup.client);
    expect(orderOf(memory)).toMatchObject({ paymentStatus: 'authorized', submissionCharge: { status: 'held', reason: 'provider_rejected_400' } });
    await cycle(db, sumup.client, NOW + 10 * DAY);
    expect(sumup.calls.puts).toHaveLength(1);
  });

  it('never charges an order withdrawn before sending, and switches the card off', async () => {
    const { memory, db } = seed('order-1', authorizedOrder({ submissionStatus: 'withdrawn', withdrawnAt: NOW - 1000 }));
    const sumup = fakeSumUp('paid');
    await cycle(db, sumup.client);
    expect(sumup.calls.created).toHaveLength(0);
    expect(sumup.calls.puts).toHaveLength(0);
    expect(orderOf(memory)).toMatchObject({ paymentStatus: 'authorized', chargePending: false, submissionCharge: { status: 'not_due', reason: 'withdrawn' } });
    expect(sumup.calls.deactivated).toEqual(['tok_test_1']);
    expect(eventTypes(memory)).toContain('charge_not_due');
  });

  it('never charges an order sent through WhatsApp: held with the reason', async () => {
    const { memory, db } = seed('order-1', authorizedOrder(), { state: 'submitted', submittedVia: 'whatsapp' });
    const sumup = fakeSumUp('paid');
    await cycle(db, sumup.client);
    expect(sumup.calls.puts).toHaveLength(0);
    expect(orderOf(memory).submissionCharge).toMatchObject({ status: 'held', reason: 'submitted_via_whatsapp' });
    expect(eventTypes(memory)).toContain('charge_held');
  });

  it('never charges an unconfirmed or ambiguous submission', async () => {
    for (const flow of [{ state: 'submitted', ambiguousSubmit: true }]) {
      const { memory, db } = seed('order-1', authorizedOrder(), flow);
      const sumup = fakeSumUp('paid');
      await cycle(db, sumup.client);
      expect(sumup.calls.puts).toHaveLength(0);
      expect(orderOf(memory).submissionCharge.status).toBe('held');
    }
    const unconfirmed = seed('order-1', authorizedOrder());
    unconfirmed.memory.docs.set('assisted_applications/order-1/automation/submission', { r1: { state: 'sending', clickedAt: NOW - 1000 } });
    const sumup = fakeSumUp('paid');
    await cycle(unconfirmed.db, sumup.client);
    expect(sumup.calls.puts).toHaveLength(0);
    expect(orderOf(unconfirmed.memory).submissionCharge).toMatchObject({ status: 'held', reason: 'submission_unconfirmed' });
  });

  it('does not charge an order that is still waiting for the candidate or not yet sent', async () => {
    const { memory, db } = seed('order-1', authorizedOrder({ submissionStatus: 'awaiting_upload' }));
    const sumup = fakeSumUp('paid');
    await cycle(db, sumup.client);
    expect(sumup.calls.created).toHaveLength(0);
    expect(orderOf(memory)).toMatchObject({ paymentStatus: 'authorized', chargePending: true });
  });

  it('does not take `submittedAt` for proof of sending: set by the CV upload, with any status but `submitted`, nothing is charged', async () => {
    for (const submissionStatus of ['awaiting_upload', 'in_progress', 'ready_for_manual_submission', 'blocked']) {
      const { memory, db } = seed('order-1', authorizedOrder({ submissionStatus, submittedAt: NOW - 3 * DAY }));
      const sumup = fakeSumUp('paid');
      await cycle(db, sumup.client);
      await cycle(db, sumup.client, NOW + 10 * DAY);
      expect(sumup.calls.created).toHaveLength(0);
      expect(sumup.calls.puts).toHaveLength(0);
      expect(orderOf(memory)).toMatchObject({ paymentStatus: 'authorized', chargePending: true });
    }
  });

  it('waits a while for the flow of an order the owner just marked sent, timed from the first look, then holds it', async () => {
    // `submittedAt` is far in the past (CV upload) and must not shorten the wait.
    const { memory, db } = seed('order-1', authorizedOrder({ submittedAt: NOW - 30 * DAY }), { state: 'in_progress' });
    const sumup = fakeSumUp('paid');
    await cycle(db, sumup.client);
    expect(orderOf(memory).submissionCharge).toMatchObject({ flowWaitSince: NOW });
    await cycle(db, sumup.client, NOW + 30 * 60 * 1000);
    expect(sumup.calls.puts).toHaveLength(0);
    expect(orderOf(memory).chargePending).toBe(true);
    await cycle(db, sumup.client, NOW + 61 * 60 * 1000);
    expect(sumup.calls.puts).toHaveLength(0);
    expect(orderOf(memory).submissionCharge).toMatchObject({ status: 'held', reason: 'flow_not_submitted' });
  });

  it('charges nothing when the 2.99 € payment arrived after the registration, and switches the card off', async () => {
    const { memory, db } = seed('order-1', authorizedOrder({ paymentStatus: 'paid', paidAt: NOW - 5000 }));
    const sumup = fakeSumUp('paid');
    await cycle(db, sumup.client);
    expect(sumup.calls.created).toHaveLength(0);
    expect(sumup.calls.puts).toHaveLength(0);
    expect(orderOf(memory)).toMatchObject({ paymentStatus: 'paid', chargePending: false, submissionCharge: { status: 'not_due', reason: 'payment_settled_otherwise' } });
    expect(sumup.calls.deactivated).toEqual(['tok_test_1']);
  });

  it('keeps charging the orders already authorized whatever the registration switch says (the cycle never reads it)', async () => {
    const { memory, db } = seed();
    const sumup = fakeSumUp('paid');
    await cycle(db, sumup.client);
    expect(orderOf(memory).paymentStatus).toBe('paid');
  });

  it('closing an unsent order is idempotent and refuses a sent one', async () => {
    const unsent = seed('order-1', authorizedOrder({ submissionStatus: 'awaiting_upload' }));
    const sumup = fakeSumUp('paid');
    expect(await closeUnsentCharge({ db: unsent.db, orderId: 'order-1', reason: 'refund_requested', sumup: sumup.client })).toBe(true);
    expect(await closeUnsentCharge({ db: unsent.db, orderId: 'order-1', reason: 'refund_requested', sumup: sumup.client })).toBe(false);
    expect(sumup.calls.deactivated).toEqual(['tok_test_1']);
    const sent = seed();
    expect(await closeUnsentCharge({ db: sent.db, orderId: 'order-1', reason: 'refund_requested', sumup: sumup.client })).toBe(false);
    expect(orderOf(sent.memory).chargePending).toBe(true);
  });

  it('keeps the card when its switch-off fails and retries it in a later cycle', async () => {
    const { memory, db } = seed('order-1', authorizedOrder({ submissionStatus: 'withdrawn', withdrawnAt: NOW - 1 }));
    const sumup = fakeSumUp('paid');
    sumup.client.deactivateCard.mockRejectedValueOnce(Object.assign(new Error('down'), { status: 503 }));
    await cycle(db, sumup.client);
    expect(orderOf(memory).cardToDeactivate).toBe(true);
    await cycle(db, sumup.client);
    expect(orderOf(memory).cardToDeactivate).toBe(false);
    expect(secretsOf(memory).token).toBeNull();
  });
  it('charges the amount the candidate accepted, not the current price, in the checkout, the order and the events', async () => {
    const { memory, db } = seed('order-1', authorizedOrder({ paymentAuthorization: { amountCents: 749, currency: 'EUR', textVersion: 'v1', locale: 'it' } }));
    const sumup = fakeSumUp('paid');
    await cycle(db, sumup.client);
    expect(sumup.client.createChargeCheckout).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 749 }));
    expect(orderOf(memory)).toMatchObject({ paymentStatus: 'paid', amountTotal: 749, expectedAmountCents: 749 });
    const event = memory.list('assisted_applications/order-1/events/').map((path: string) => memory.read(path)).find((e: any) => e.eventType === 'charge_succeeded');
    expect(event.amountCents).toBe(749);
  });

  it('keeps charging a card registered at the previous amount after the price change, on the retries too', async () => {
    expect(ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS).toBe(599);
    const { memory, db } = seed('order-1', authorizedOrder({
      paymentAuthorization: { amountCents: 799, currency: 'EUR', textVersion: 'v1', locale: 'it' },
    }));
    const sumup = fakeSumUp(['declined', 'paid']);
    for (const at of [0, DAY]) await cycle(db, sumup.client, NOW + at);
    expect(sumup.client.createChargeCheckout.mock.calls.map(([options]: any) => options.amountCents)).toEqual([799, 799]);
    expect(orderOf(memory)).toMatchObject({ paymentStatus: 'paid', amountTotal: 799, expectedAmountCents: 799 });
  });

  it('offers the authorized amount again in the checkout of a failed charge', async () => {
    const { memory, db } = seed('order-1', authorizedOrder({ paymentAuthorization: { amountCents: 749, currency: 'EUR' } }));
    const sumup = fakeSumUp('declined');
    for (const at of [0, DAY, 2 * DAY]) await cycle(db, sumup.client, NOW + at);
    expect(orderOf(memory)).toMatchObject({ paymentStatus: 'charge_failed', expectedAmountCents: 749 });
    expect(sumup.client.createPaymentCheckout).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 749 }));
  });

  it('holds an order whose authorization is missing, not a positive integer, or not in EUR: nothing is charged', async () => {
    for (const paymentAuthorization of [undefined, {}, { amountCents: 5.99, currency: 'EUR' }, { amountCents: 0, currency: 'EUR' }, { amountCents: '599', currency: 'EUR' }, { amountCents: 599, currency: 'CHF' }, { amountCents: 599 }]) {
      const { memory, db } = seed('order-1', authorizedOrder({ paymentAuthorization }));
      const sumup = fakeSumUp('paid');
      await cycle(db, sumup.client);
      expect(sumup.calls.created).toHaveLength(0);
      expect(sumup.calls.puts).toHaveLength(0);
      expect(orderOf(memory).submissionCharge).toMatchObject({ status: 'held', reason: 'authorization_missing' });
    }
  });

  it('never takes a checkout of another amount as the charge of the authorized one', async () => {
    const { memory, db } = seed();
    const sumup = fakeSumUp('paid');
    sumup.client.createChargeCheckout.mockImplementationOnce(async ({ checkoutReference }: any) => {
      sumup.checkouts.set('chk-x', { id: 'chk-x', checkout_reference: checkoutReference, amount: 9.99, currency: 'EUR', status: 'PENDING', transactions: [] });
      return { id: 'chk-x' };
    });
    await cycle(db, sumup.client);
    expect(sumup.calls.puts).toHaveLength(0);
    expect(orderOf(memory).submissionCharge).toMatchObject({ status: 'held', reason: 'checkout_mismatch' });
  });

  it('holds an application the candidate posted (postal) like one sent through WhatsApp', async () => {
    const { memory, db } = seed('order-1', authorizedOrder(), { state: 'submitted', submittedVia: 'postal' });
    const sumup = fakeSumUp('paid');
    await cycle(db, sumup.client);
    expect(sumup.calls.puts).toHaveLength(0);
    expect(orderOf(memory).submissionCharge).toMatchObject({ status: 'held', reason: 'submitted_via_postal' });
  });

  it('is not starved by orders that only wait: 30 in a retry pause do not hide the one to charge', async () => {
    const initial: Record<string, any> = {};
    for (let n = 0; n < 30; n += 1) {
      const id = `order-a${String(n).padStart(2, '0')}`;
      initial[`assisted_applications/${id}`] = authorizedOrder({ submissionCharge: { status: 'retry_wait', attempt: 1, nextAttempt: 2, dueAt: NOW + DAY, firstAttemptAt: NOW } });
      initial[`assisted_applications/${id}/automation/flow`] = { state: 'submitted' };
      initial[`assisted_application_payment_secrets/${id}`] = { userId: 'user-1', customerId: 'fc_test', token: `tok_${n}` };
    }
    initial['assisted_applications/order-zz'] = authorizedOrder();
    initial['assisted_applications/order-zz/automation/flow'] = { state: 'submitted' };
    initial['assisted_application_payment_secrets/order-zz'] = { userId: 'user-1', customerId: 'fc_test', token: 'tok_zz' };
    const memory = createMemoryFirestore(initial);
    const sumup = fakeSumUp('paid');
    const summary = await cycle(serialised(memory), sumup.client);
    expect(summary.charged).toBe(1);
    expect(sumup.calls.created).toEqual(['order-zz~charge~1']);
    expect(summary.waiting).toBe(30);
  });

  it('caps the charges started in one cycle, not the orders read', async () => {
    const initial: Record<string, any> = {};
    for (let n = 0; n < 5; n += 1) {
      const id = `order-${n}`;
      initial[`assisted_applications/${id}`] = authorizedOrder();
      initial[`assisted_applications/${id}/automation/flow`] = { state: 'submitted' };
      initial[`assisted_application_payment_secrets/${id}`] = { userId: 'user-1', customerId: 'fc_test', token: `tok_${n}` };
    }
    const memory = createMemoryFirestore(initial);
    const sumup = fakeSumUp('paid');
    const db = serialised(memory);
    expect((await runSubmissionChargeCycle({ db, sumup: sumup.client, nowMs: NOW, maxCharges: 2 })).charged).toBe(2);
    expect((await runSubmissionChargeCycle({ db, sumup: sumup.client, nowMs: NOW, maxCharges: 2 })).charged).toBe(2);
    expect((await runSubmissionChargeCycle({ db, sumup: sumup.client, nowMs: NOW, maxCharges: 2 })).charged).toBe(1);
    expect(sumup.calls.puts).toHaveLength(5);
  });

  it('after a cancelled charge no new work may start on the order (the application would go out for free)', async () => {
    const authorized = authorizedOrder({ submissionStatus: 'awaiting_upload' });
    expect(canStartAssistedApplicationWork(authorized)).toBe(true);
    const withdrawn = seed('order-1', authorizedOrder({ submissionStatus: 'withdrawn', withdrawnAt: NOW - 1 }));
    await cycle(withdrawn.db, fakeSumUp('paid').client);
    expect(orderOf(withdrawn.memory).submissionCharge.status).toBe('not_due');
    expect(canStartAssistedApplicationWork(orderOf(withdrawn.memory))).toBe(false);
    // The stale-order sweep closes an archived one the same way (it is not in the cycle's queries).
    const archived = seed('order-1', authorizedOrder({ submissionStatus: 'awaiting_upload', candidateStaleArchivedAt: NOW - 1 }));
    await closeUnsentCharge({ db: archived.db, orderId: 'order-1', reason: 'stale_archived', sumup: fakeSumUp('paid').client });
    expect(orderOf(archived.memory).submissionCharge).toMatchObject({ status: 'not_due', reason: 'stale_archived' });
    expect(canStartAssistedApplicationWork(orderOf(archived.memory))).toBe(false);
    const open = seed('order-1', authorizedOrder({ submissionStatus: 'awaiting_upload' }));
    const sumup = fakeSumUp('paid');
    await closeUnsentCharge({ db: open.db, orderId: 'order-1', reason: 'posting_closed', sumup: sumup.client });
    expect(canStartAssistedApplicationWork(orderOf(open.memory))).toBe(false);
  });

  describe('erasing the card secrets', () => {
    it('switches the card off, then deletes the secrets of an order that ended', async () => {
      const { memory, db } = seed('order-1', authorizedOrder({ submissionStatus: 'withdrawn', chargePending: false, submissionCharge: { status: 'not_due' } }));
      const sumup = fakeSumUp('paid');
      expect(await purgePaymentSecrets({ db, orderId: 'order-1', sumup: sumup.client })).toEqual({ deleted: true });
      expect(sumup.calls.deactivated).toEqual(['tok_test_1']);
      expect(secretsOf(memory)).toBeUndefined();
    });

    it('never while a charge is due, running or uncertain', async () => {
      for (const order of [authorizedOrder(), authorizedOrder({ chargePending: false, submissionCharge: { status: 'unknown' } }), authorizedOrder({ chargePending: false, submissionCharge: { status: 'charging' } })]) {
        const { memory, db } = seed('order-1', order);
        const sumup = fakeSumUp('paid');
        expect(await purgePaymentSecrets({ db, orderId: 'order-1', sumup: sumup.client })).toMatchObject({ deleted: false, reason: 'charge_open' });
        expect(sumup.calls.deactivated).toHaveLength(0);
        expect(secretsOf(memory).token).toBe('tok_test_1');
      }
    });

    it('keeps the token when the card could not be switched off, and treats «already gone» as off', async () => {
      const ended = authorizedOrder({ chargePending: false, submissionCharge: { status: 'not_due' } });
      const failing = seed('order-1', ended);
      const sumup = fakeSumUp('paid');
      sumup.client.deactivateCard.mockRejectedValueOnce(Object.assign(new Error('down'), { status: 503 }));
      expect(await purgePaymentSecrets({ db: failing.db, orderId: 'order-1', sumup: sumup.client })).toMatchObject({ deleted: false, reason: 'card_still_on' });
      expect(secretsOf(failing.memory).token).toBe('tok_test_1');
      sumup.client.deactivateCard.mockRejectedValueOnce(Object.assign(new Error('gone'), { status: 404 }));
      expect(await purgePaymentSecrets({ db: failing.db, orderId: 'order-1', sumup: sumup.client })).toEqual({ deleted: true });
      expect(secretsOf(failing.memory)).toBeUndefined();
    });
  });
});

describe('«paga dopo»: the owner decides on a held charge', () => {
  const heldWhatsapp = async () => {
    const seeded = seed('order-1', authorizedOrder(), { state: 'submitted', submittedVia: 'whatsapp' });
    const sumup = fakeSumUp('paid');
    await cycle(seeded.db, sumup.client);
    expect(orderOf(seeded.memory).submissionCharge).toMatchObject({ status: 'held', reason: 'submitted_via_whatsapp' });
    return { ...seeded, sumup };
  };

  it('«Addebita» sends a held WhatsApp order back to the cycle, which charges it once, with no hold on the proof of sending', async () => {
    const { memory, db, sumup } = await heldWhatsapp();
    expect(chargeReleasable(orderOf(memory))).toBe(true);
    expect(await releaseHeldCharge({ db, orderId: 'order-1', actorEmail: 'owner@example.test', nowMs: NOW })).toMatchObject({ ok: true, released: true });
    expect(orderOf(memory)).toMatchObject({ chargePending: true, submissionCharge: { status: 'scheduled', ownerApproved: true } });
    // Asking again changes nothing.
    expect(await releaseHeldCharge({ db, orderId: 'order-1', actorEmail: 'owner@example.test', nowMs: NOW })).toMatchObject({ ok: true, already: true });
    expect(sumup.calls.puts).toHaveLength(0);
    await cycle(db, sumup.client, NOW + 1000);
    await cycle(db, sumup.client, NOW + 2000);
    expect(sumup.calls.puts).toHaveLength(1);
    expect(orderOf(memory)).toMatchObject({ paymentStatus: 'paid', submissionCharge: { status: 'succeeded' } });
    expect(eventTypes(memory)).toEqual(expect.arrayContaining(['charge_held', 'charge_released', 'charge_succeeded']));
    expect(await releaseHeldCharge({ db, orderId: 'order-1', actorEmail: 'owner@example.test', nowMs: NOW })).toMatchObject({ ok: true, already: true });
  });

  it('«Addebita» is never possible for an application that was not sent', async () => {
    for (const status of ['awaiting_upload', 'ready_for_manual_submission', 'in_progress', 'refunded', 'withdrawn']) {
      const { memory, db } = seed('order-1', authorizedOrder({ submissionStatus: status, submissionCharge: { status: 'held', reason: 'submitted_via_whatsapp' } }));
      expect(chargeReleasable(orderOf(memory))).toBe(false);
      expect(await releaseHeldCharge({ db, orderId: 'order-1', actorEmail: 'owner@example.test', nowMs: NOW })).toEqual({ ok: false, error: 'not_submitted' });
      expect(orderOf(memory).submissionCharge.status).toBe('held');
    }
    const missing = seed();
    expect(await releaseHeldCharge({ db: missing.db, orderId: 'nope', actorEmail: 'o@example.test', nowMs: NOW })).toEqual({ ok: false, error: 'order_not_found' });
  });

  it('«Addebita» refuses a hold that is not about the proof of sending (a rejected request, an unknown outcome)', async () => {
    for (const reason of ['provider_rejected_400', 'charge_outcome_unknown', 'authorization_missing', 'checkout_mismatch']) {
      const { memory, db } = seed('order-1', authorizedOrder({ submissionCharge: { status: 'held', reason } }));
      expect(chargeReleasable(orderOf(memory))).toBe(false);
      expect(await releaseHeldCharge({ db, orderId: 'order-1', actorEmail: 'owner@example.test', nowMs: NOW })).toEqual({ ok: false, error: 'charge_not_releasable' });
    }
  });

  it('«Non addebitare» closes the charge for good, switches the card off and is idempotent', async () => {
    const { memory, db, sumup } = await heldWhatsapp();
    expect(await declineHeldCharge({ db, orderId: 'order-1', actorEmail: 'owner@example.test', nowMs: NOW, sumup: sumup.client })).toMatchObject({ ok: true, declined: true });
    expect(orderOf(memory)).toMatchObject({ paymentStatus: 'authorized', chargePending: false, submissionCharge: { status: 'not_due', reason: 'owner_declined' } });
    expect(sumup.calls.deactivated).toEqual(['tok_test_1']);
    expect(await declineHeldCharge({ db, orderId: 'order-1', actorEmail: 'owner@example.test', nowMs: NOW, sumup: sumup.client })).toMatchObject({ ok: true, already: true });
    expect(sumup.calls.deactivated).toHaveLength(1);
    await cycle(db, sumup.client, NOW + 1000);
    expect(sumup.calls.puts).toHaveLength(0);
    expect(eventTypes(memory).filter((type: string) => type === 'charge_not_due')).toHaveLength(1);
    // Once declined it cannot be released from the panel.
    expect(await releaseHeldCharge({ db, orderId: 'order-1', actorEmail: 'owner@example.test', nowMs: NOW })).toEqual({ ok: false, error: 'charge_not_held' });
  });

  it('«Non addebitare» does not touch a charge that is running, waiting for a retry or of unknown outcome', async () => {
    for (const status of ['charging', 'retry_wait', 'unknown', 'scheduled']) {
      const { memory, db } = seed('order-1', authorizedOrder({ submissionCharge: { status } }));
      expect(await declineHeldCharge({ db, orderId: 'order-1', actorEmail: 'owner@example.test', nowMs: NOW, sumup: fakeSumUp().client })).toEqual({ ok: false, error: 'charge_not_held' });
      expect(orderOf(memory).submissionCharge.status).toBe(status);
    }
  });
});
