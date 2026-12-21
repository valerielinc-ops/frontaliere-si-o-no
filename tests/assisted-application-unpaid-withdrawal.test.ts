import { handleAssistedApplicationWebhookEvent } from '../functions/src/assistedApplicationCheckout.js';
import { describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';
import {
  actOnUnpaidWithdrawal as act, expireUnpaidWithdrawalSend, employerWithdrawalText, markUnpaidWithdrawalDue,
} from '../functions/src/assistedApplicationUnpaidWithdrawal.js';
import { DAILY_DUNNING_DAY_MS, startDailyDunning } from '../functions/src/assistedApplicationConstants.js';
import { followupRefFor } from '../functions/src/assistedApplicationFollowup.js';

import { applyAssistedApplicationSumUpCheckout } from '../functions/src/assistedApplicationSumupWebhook.js';
import { inspectPendingAssistedApplicationPayment } from '../functions/src/assistedApplicationPaymentRecovery.js';
import { runSubmissionChargeCycle } from '../functions/src/assistedApplicationSubmissionCharge.js';
import { payOnSubmissionStanding } from '../functions/src/assistedApplicationCardSetup.js';
import { buildCustomerEmail, payLaterEmailTransitions } from '../functions/src/assistedApplicationNotifications.js';

const nowMs = Date.now();
const orderId = 'alpenblick';
const actor = 'owner:owner@example.test';
const originalId = '<application@example.test>';

function fixture({ messageId = originalId, email = true, deadlineAt = nowMs, paymentStatus = 'charge_failed' } = {}) {
  const orderPath = `assisted_applications/${orderId}`;
  const { db } = createMemoryFirestore({
    [orderPath]: {
      userId: 'test-candidate', paymentOption: 'on_submission', paymentStatus,
      paymentProvider: 'sumup', sumupCheckoutId: 'checkout-test', expectedAmountCents: 599,
      paymentAuthorization: { amountCents: 599 }, submissionStatus: 'submitted', chargePending: true,
      submittedAt: nowMs - 15 * 86400000, companyName: 'Alpenblick Hotels', jobTitle: 'Commis de cuisine',
      applicantName: 'Ada Example', applicantEmail: 'ada@example.test',
      submissionCharge: { dunning: { deadlineAt } },
    },
  });
  const runTransaction = db.runTransaction.bind(db);
  let tail: Promise<unknown> = Promise.resolve();
  db.runTransaction = callback => {
    const result = tail.then(() => runTransaction(callback));
    tail = result.catch(() => undefined);
    return result;
  };
  const ref = db.collection('assisted_applications').doc(orderId);
  const followup = followupRefFor(db, orderId);
  return { db, ref, followup, setup: () => email
    ? followup.set({ to: 'hiring@example.test', messageId, subject: 'Application', state: 'scheduled' })
    : Promise.resolve() };
}

function actOnUnpaidWithdrawal(args: Omit<Parameters<typeof act>[0], 'sumup'> & { sumup?: Parameters<typeof act>[0]['sumup'] }) {
  return act({
    sumup: { retrieve: async () => ({ id: 'checkout-test', status: 'EXPIRED' }), deactivate: vi.fn() },
    ...args,
  });
}

function payCheckout(db: ReturnType<typeof createMemoryFirestore>['db'], fromPaymentRecovery = false) {
  return applyAssistedApplicationSumUpCheckout({
    id: 'checkout-test', status: 'PAID', amount: 5.99, currency: 'EUR', checkout_reference: orderId,
  }, { db: () => db, ts: nowMs, fromPaymentRecovery });
}

describe('unpaid application withdrawal', () => {
  it.each(['it', 'de', 'fr', 'en'])('uses fixed employer copy in %s', language => {
    const text = employerWithdrawalText({ language, role: 'Commis de cuisine', sentDate: '15/12', name: 'Ada Example' });
    expect(text).toContain('Commis de cuisine');
    expect(text).toContain('15/12');
    expect(text).toContain('Ada Example');
    expect(text).not.toMatch(/pagamento|payment|Zahlung|paiement/i);
  });

  it.each([{ deadlineAt: nowMs + 1 }, { paymentStatus: 'paid' }])('skips $paymentStatus before qualification', async options => {
    const { db, ref } = fixture(options);
    expect(await markUnpaidWithdrawalDue({ db, orderId, nowMs })).toBe(false);
    expect((await ref.get()).data()?.unpaidWithdrawal).toBeUndefined();
  });

  it.each([originalId, ''])('sends in the recorded thread when available (%s)', async messageId => {
    const { db, ref, followup, setup } = fixture({ messageId });
    await setup();
    expect(await markUnpaidWithdrawalDue({ db, orderId, nowMs })).toBe(true);
    expect(await markUnpaidWithdrawalDue({ db, orderId, nowMs })).toBe(false);
    expect((await ref.collection('events').get()).docs).toHaveLength(1);
    expect((await followup.get()).data()).toMatchObject({ state: 'stopped', stopReason: 'unpaid_withdrawal_due' });
    expect((await ref.get()).data()?.unpaidWithdrawal.channel).toBe('email');
    const sendCascade = vi.fn(async () => ({ sent: [{}], failed: [] }));
    const action = { db, orderId, action: 'email', actor, sendCascade, nowMs };
    await Promise.all([actOnUnpaidWithdrawal(action), actOnUnpaidWithdrawal(action)]);
    expect(sendCascade).toHaveBeenCalledTimes(1);
    const payload = (sendCascade.mock.calls as any)[0][0][0].payload;
    expect(payload.subject).toBe('Re: Application');
    expect(payload.headers['Message-ID']).toMatch(/^<wd-/);
    if (messageId) expect(payload.headers).toMatchObject({ 'In-Reply-To': messageId, References: messageId });
    else {
      expect(payload.headers).not.toHaveProperty('In-Reply-To');
      expect(payload.headers).not.toHaveProperty('References');
    }
    expect((await ref.get()).data()).toMatchObject({
      submissionStatus: 'withdrawn', withdrawalReason: 'unpaid_fee', chargePending: false, cardToDeactivate: true,
    });
  });

  it.each(['keep', 'manual'])('records the owner decision %s once', async action => {
    const { db, ref } = fixture({ email: false });
    await markUnpaidWithdrawalDue({ db, orderId, nowMs });
    expect((await ref.get()).data()?.unpaidWithdrawal.channel).toBe('manual');
    for (let click = 0; click < 2; click++) {
      expect(await actOnUnpaidWithdrawal({ db, orderId, action, actor, nowMs })).toEqual({
        status: action === 'keep' ? 'kept' : 'sent',
      });
    }
    expect((await ref.get()).data()?.submissionCharge.dunning.closeReason).toBe(action === 'keep' ? 'owner_kept' : 'withdrawn');
  });

  it.each([true, false])('never sends twice after a late payment or ambiguous result (paid=%s)', async paid => {
    const { db, ref, setup } = fixture();
    await setup();
    await markUnpaidWithdrawalDue({ db, orderId, nowMs });
    if (paid) await ref.set({ paymentStatus: 'paid' }, { merge: true });
    const sendCascade = vi.fn(async () => ({ sent: [], failed: [{ ambiguousDelivery: true }] }));
    const args = { db, orderId, action: 'email', actor, sendCascade, nowMs };
    for (let click = 0; click < 2; click++) {
      expect(await actOnUnpaidWithdrawal(args)).toEqual({ status: paid ? 'paid_before_withdrawal' : 'unknown' });
    }
    expect(sendCascade).toHaveBeenCalledTimes(paid ? 0 : 1);
  });

  it('makes daily3 withdrawal due on day three and stops it on payment after the final notice', async () => {
    const { db, ref, setup } = fixture();
    await setup();
    const dunning = startDailyDunning(nowMs - 3 * DAILY_DUNNING_DAY_MS);
    await ref.set({
      submissionCharge: { status: 'failed', attempt: 3, dunning },
      notifications: {
        customer_charge_final_notice: { status: 'sent', sentAt: nowMs - DAILY_DUNNING_DAY_MS },
      },
    }, { merge: true });
    expect(await markUnpaidWithdrawalDue({ db, orderId, nowMs: nowMs - 1 })).toBe(false);
    expect(await markUnpaidWithdrawalDue({ db, orderId, nowMs })).toBe(true);
    await payCheckout(db);
    const sendCascade = vi.fn();
    expect(await actOnUnpaidWithdrawal({ db, orderId, action: 'email', actor, nowMs: nowMs + 1, sendCascade }))
      .toEqual({ status: 'paid_before_withdrawal' });
    expect(sendCascade).not.toHaveBeenCalled();
    expect((await ref.get()).data()).toMatchObject({
      paymentStatus: 'paid', submissionStatus: 'submitted',
      unpaidWithdrawal: { status: 'paid_before_withdrawal' },
    });
  });

  async function verifyPaymentRace(phase: 'claimed' | 'intent' | 'dispatch' | 'after_dispatch' | 'final_read') {
    const { db, ref, setup } = fixture(phase === 'final_read' ? { paymentStatus: 'authorized' } : {});
    const originalOrder = (await ref.get()).data();
    const chargeWithSavedCard = vi.fn();
    const createChargeCheckout = vi.fn();
    const retrieveSumUp = vi.fn();
    await setup();
    await markUnpaidWithdrawalDue({ db, orderId, nowMs });
    let checkoutStatus = 'PENDING';
    const sumup = {
      retrieve: async () => ({ id: 'checkout-test', status: checkoutStatus }),
      deactivate: async () => { checkoutStatus = 'EXPIRED'; },
    };
    const runTransaction = db.runTransaction.bind(db);
    let paid = false;
    db.runTransaction = async (callback: Parameters<typeof runTransaction>[0]) => {
      const result = await runTransaction(callback);
      if (!paid && (phase === 'claimed' ? result?.status === 'claimed'
        : phase === 'intent' ? Boolean(result?.sendIntentId)
          : phase === 'dispatch' ? result === null
            : phase === 'after_dispatch' ? result?.status === 'dispatch_started' && Boolean(result?.sendIntentId)
              : result === null)) {
        paid = true;
        if (phase === 'intent' || phase === 'dispatch' || phase === 'after_dispatch') {
          expect(await payCheckout(db, true)).toMatchObject({ handled: false, reason: 'withdrawal_in_progress' });
          expect((await ref.get()).data()?.paymentStatus).toBe('charge_failed');
        }
        if (phase !== 'final_read' || checkoutStatus !== 'EXPIRED') {
          const payment = await payCheckout(db);
          if (phase === 'intent') {
            expect(payment.paymentStatus).toBe('held');
            const order = (await ref.get()).data();
            expect(order.paymentStatus).toBe('charge_failed');
            expect(order.paidAt).toBeUndefined();
            expect(order.unpaidWithdrawal.heldPayment).toMatchObject({ paymentStatus: 'paid', amountTotal: 599 });
          }
        }
        else {
          expect(await inspectPendingAssistedApplicationPayment({
            db, orderId, order: originalOrder, retrieveSumUp,
          })).toEqual({ status: 'withdrawal_in_progress' });
          await runSubmissionChargeCycle({ db, nowMs, sumup: { chargeWithSavedCard, createChargeCheckout } });
        }
      }
      return result;
    };
    const sendCascade = vi.fn(async () => ({ sent: [{}], failed: [] }));
    const sends = phase === 'final_read';
    expect(await actOnUnpaidWithdrawal({ db, orderId, actor, nowMs, sendCascade, sumup, action: 'email' }))
      .toEqual({ status: sends ? 'sent' : 'paid_before_withdrawal' });
    expect(paid).toBe(true);
    expect(sendCascade).toHaveBeenCalledTimes(sends ? 1 : 0);
    const order = (await ref.get()).data();
    expect(order).toMatchObject({
      paymentStatus: sends ? 'authorized' : 'paid', submissionStatus: sends ? 'withdrawn' : 'submitted',
      unpaidWithdrawal: { status: sends ? 'sent' : 'paid_before_withdrawal' },
    });
    expect(order.unpaidWithdrawal.dispatchStartedAt).toBe(sends ? nowMs : undefined);
    const event = (await ref.collection('events').doc('payment-after-withdrawal-intent').get()).data();
    if (phase === 'final_read') {
      expect(retrieveSumUp).not.toHaveBeenCalled();
      expect(createChargeCheckout).not.toHaveBeenCalled();
      expect(chargeWithSavedCard).not.toHaveBeenCalled();
      expect(event).toBeUndefined();
    } else if (phase === 'claimed') {
      expect(order.unpaidWithdrawal.sendIntentId).toBeUndefined();
      expect(order.submissionCharge.dunning.closeReason).toBe('checkout_payment');
      expect(event).toBeUndefined();
    } else {
      expect(order.unpaidWithdrawal.paidAfterIntentAt).toEqual(expect.any(Number));
      expect(event?.eventType).toBe('payment_after_withdrawal_intent');
    }
    expect(order.refundStatus).toBeUndefined();
  }

  it('closes a claimed withdrawal when payment is recorded before the intent', () => verifyPaymentRace('claimed'));
  it('if paymentStatus becomes paid after the intent transaction commits and before sendCascade, sendCascade is not called and withdrawal status becomes paid_before_withdrawal', () => verifyPaymentRace('intent'));
  it('if payment arrives after the final cancellation read but before dispatch, sendCascade is not called and withdrawal status becomes paid_before_withdrawal', () => verifyPaymentRace('dispatch'));
  it('if payment arrives after the dispatch transaction but before sendCascade, sendCascade is not called and withdrawal status becomes paid_before_withdrawal', () => verifyPaymentRace('after_dispatch'));
  it('blocks checkout recovery and saved-card attempts after the final read', () => verifyPaymentRace('final_read'));

  it('holds a Stripe checkout confirmation in the shared payment transaction', async () => {
    const { db, ref } = fixture();
    await ref.set({
      paymentProvider: 'stripe', stripeCheckoutSessionId: 'stripe-test',
      unpaidWithdrawal: { status: 'sending' },
    }, { merge: true });
    await handleAssistedApplicationWebhookEvent({
      type: 'checkout.session.completed',
      data: { object: { id: 'stripe-test', amount_total: 599, currency: 'eur', payment_status: 'paid',
        payment_intent: 'intent-test', metadata: { product: 'assisted_application', orderId } } },
    }, { db: () => db, ts: nowMs });
    expect((await ref.get()).data()).toMatchObject({
      paymentStatus: 'charge_failed',
      unpaidWithdrawal: { heldPayment: { paymentStatus: 'paid', paymentProvider: 'stripe', stripePaymentIntentId: 'intent-test' } },
    });
  });

  it.each(['sent', 'unknown', 'definite_failure', 'expired'])('releases a payment received during delivery (%s)', async outcome => {
    const { db, ref, setup } = fixture();
    await setup();
    await markUnpaidWithdrawalDue({ db, orderId, nowMs });
    let captured = false;
    const sendCascade = vi.fn(async () => {
      const payment = await payCheckout(db);
      const pendingOrder = (await ref.get()).data();
      captured = payment.paymentStatus === 'held' && pendingOrder.paymentStatus === 'charge_failed'
        && !pendingOrder.paidAt && Boolean(pendingOrder.unpaidWithdrawal.heldPayment);
      if (outcome === 'expired') {
        await expireUnpaidWithdrawalSend({ db, orderId, nowMs: nowMs + 31 * 60 * 1000 });
        expect((await ref.get()).data()).toMatchObject({ paymentStatus: 'paid', unpaidWithdrawal: { status: 'unknown' } });
      }
      return outcome === 'sent' ? { sent: [{}], failed: [] }
        : { sent: [], failed: [{ ambiguousDelivery: outcome !== 'definite_failure' }] };
    });
    const expected = outcome === 'sent' ? 'sent' : outcome === 'definite_failure' ? 'paid_before_withdrawal' : 'unknown';
    expect(await actOnUnpaidWithdrawal({ db, orderId, actor, nowMs, sendCascade, action: 'email' })).toEqual({ status: expected });
    expect(captured).toBe(true);
    const order = (await ref.get()).data();
    expect(order).toMatchObject({ paymentStatus: 'paid', amountTotal: 599,
      unpaidWithdrawal: { status: expected, heldPaymentAppliedAt: outcome === 'expired' ? nowMs + 31 * 60 * 1000 : nowMs },
    });
    expect(order.unpaidWithdrawal.heldPayment).toBeUndefined();
    expect(order.refundStatus).toBeUndefined();
    expect((await ref.collection('events').doc('held-withdrawal-payment-applied').get()).data()?.outcome).toBe(expected);
    if (outcome === 'sent') {
      expect(order.submissionStatus).toBe('withdrawn');
      expect(order.unpaidWithdrawal.paymentAfterWithdrawalAt).toBe(nowMs);
    } else {
      expect(order.submissionStatus).toBe('submitted');
    }
  });

  it('blocks the provider attempt when a payment is held after the send preflight', async () => {
    const { db, ref, setup } = fixture();
    await setup();
    await markUnpaidWithdrawalDue({ db, orderId, nowMs });
    let providerAllowed = true;
    const sendCascade = vi.fn(async (items: any[], options: any) => {
      expect(await payCheckout(db)).toMatchObject({ paymentStatus: 'held' });
      const preflight = await options.beforeProviderAttempt(items[0], 'resend');
      providerAllowed = preflight.allowed;
      return { sent: [], failed: [], skipped: [{ reason: preflight.reason }] };
    });

    expect(await actOnUnpaidWithdrawal({ db, orderId, actor, nowMs, sendCascade, action: 'email' }))
      .toEqual({ status: 'paid_before_withdrawal' });
    expect(sendCascade).toHaveBeenCalledTimes(1);
    expect(providerAllowed).toBe(false);
    expect((await ref.get()).data()).toMatchObject({
      paymentStatus: 'paid',
      submissionStatus: 'submitted',
      unpaidWithdrawal: { status: 'paid_before_withdrawal' },
    });
  });

  it.each(['expired', 'paid', 'failed', 'charge_in_flight'])('checks the native payment source before sending (%s)', async outcome => {
    const { db, ref, setup } = fixture();
    await setup();
    await markUnpaidWithdrawalDue({ db, orderId, nowMs });
    if (outcome === 'charge_in_flight') {
      await db.collection('assisted_application_payment_secrets').doc(orderId).set({ charge: { leaseUntil: nowMs + 1000 } });
    }
    let checkoutStatus = 'PENDING';
    const sumup = {
      retrieve: vi.fn(async () => ({ id: 'checkout-test', status: checkoutStatus,
        checkout_reference: orderId, amount: 5.99, currency: 'EUR' })),
      deactivate: vi.fn(async () => {
        if (outcome === 'failed') throw new Error('timeout');
        checkoutStatus = outcome === 'paid' ? 'PAID' : 'EXPIRED';
      }),
    };
    const sendCascade = vi.fn(async () => {
      expect(checkoutStatus).toBe('EXPIRED');
      return { sent: [{}], failed: [] };
    });
    await actOnUnpaidWithdrawal({ db, orderId, actor, nowMs, sendCascade, sumup, action: 'email' });
    expect(sendCascade).toHaveBeenCalledTimes(outcome === 'expired' ? 1 : 0);
    const order = (await ref.get()).data();
    expect(order.unpaidWithdrawal.status).toBe(outcome === 'expired' ? 'sent' : outcome === 'paid' ? 'paid_before_withdrawal' : 'due');
    if (outcome === 'paid') expect(order.paymentStatus).toBe('paid');
    if (outcome === 'failed') expect(order.unpaidWithdrawal.deactivationFailedAt).toBe(nowMs);
    if (outcome === 'charge_in_flight') expect(sumup.retrieve).not.toHaveBeenCalled();
  });

  async function ambiguousWithdrawal() {
    const { db, ref, setup } = fixture();
    await setup();
    await markUnpaidWithdrawalDue({ db, orderId, nowMs });
    const sendCascade = vi.fn()
      .mockResolvedValueOnce({ sent: [], failed: [{ ambiguousDelivery: true }] })
      .mockResolvedValue({ sent: [{}], failed: [] });
    const args = { db, orderId, actor, sendCascade, nowMs };
    expect(await actOnUnpaidWithdrawal({ ...args, action: 'email' })).toEqual({ status: 'unknown' });
    return { ref, args, sendCascade };
  }

  it.each([
    ['confirm_sent', 'sent', 'email', 'withdrawn'],
    ['manual', 'sent', 'manual', 'withdrawn'],
    ['keep', 'kept', 'email', 'owner_kept'],
  ])('resolves an ambiguous send through %s without sending again', async (action, status, channel, closeReason) => {
    const { ref, args, sendCascade } = await ambiguousWithdrawal();
    const verifiedAt = nowMs + 1;
    const verify = { ...args, action, nowMs: verifiedAt };
    await Promise.all([actOnUnpaidWithdrawal(verify), actOnUnpaidWithdrawal(verify)]);
    const order = (await ref.get()).data();
    expect(order).toMatchObject({
      unpaidWithdrawal: { status, channel },
      submissionStatus: status === 'sent' ? 'withdrawn' : 'submitted',
      chargePending: false, cardToDeactivate: true,
      submissionCharge: { dunning: { closeReason } },
    });
    if (action === 'confirm_sent') {
      expect(order.unpaidWithdrawal).toMatchObject({ verifiedBy: actor, verifiedAt, unknownAt: nowMs });
      expect(order.outboundMail).toHaveLength(1);
      expect(payLaterEmailTransitions({}, order, verifiedAt)).toEqual(['application_withdrawn_unpaid']);
    }
    expect(sendCascade).toHaveBeenCalledTimes(1);
  });

  it('records a verified send on a paid order for the owner without withdrawing it', async () => {
    const { ref, args, sendCascade } = await ambiguousWithdrawal();
    await payCheckout(args.db);
    const verifiedAt = nowMs + 1;
    const action = { ...args, action: 'confirm_sent', nowMs: verifiedAt };
    await actOnUnpaidWithdrawal(action);
    await actOnUnpaidWithdrawal(action);
    const order = (await ref.get()).data();
    expect(order).toMatchObject({
      submissionStatus: 'submitted',
      unpaidWithdrawal: { status: 'paid_before_withdrawal', verifiedBy: actor, verifiedAt,
        paymentBeforeWithdrawalConfirmedAt: verifiedAt },
    });
    expect(payLaterEmailTransitions({}, order, verifiedAt)).not.toContain('application_withdrawn_unpaid');
    expect((await ref.collection('events').doc('payment-before-withdrawal-confirmed').get()).data()?.eventType)
      .toBe('payment_before_withdrawal_confirmed');
    expect(order.outboundMail).toHaveLength(1);
    expect(sendCascade).toHaveBeenCalledTimes(1);
  });

  it('allows one new email after the owner verifies non-delivery', async () => {
    const { ref, args, sendCascade } = await ambiguousWithdrawal();
    const verify = { ...args, action: 'confirm_not_sent', nowMs: nowMs + 1 };
    await actOnUnpaidWithdrawal(verify);
    await actOnUnpaidWithdrawal({ ...verify, nowMs: nowMs + 2 });
    expect((await ref.get()).data()?.unpaidWithdrawal).toMatchObject({
      status: 'due', unknownAt: nowMs, verifiedNotSentAt: nowMs + 1, verifiedNotSentBy: actor,
    });
    const retry = { ...args, action: 'email', nowMs: nowMs + 3 };
    await Promise.all([actOnUnpaidWithdrawal(retry), actOnUnpaidWithdrawal(retry)]);
    expect(sendCascade).toHaveBeenCalledTimes(2);
    expect((await ref.get()).data()?.unpaidWithdrawal.status).toBe('sent');
  });

  it.each(['due', 'sent', 'kept'])('rejects verification from %s without changing the order', async status => {
    const { db, ref } = fixture();
    await ref.set({ unpaidWithdrawal: { status, channel: 'email' } }, { merge: true });
    const before = (await ref.get()).data();
    for (const action of ['confirm_sent', 'confirm_not_sent']) {
      expect(await actOnUnpaidWithdrawal({ db, orderId, action, actor, nowMs })).toEqual({ status });
      expect((await ref.get()).data()).toEqual(before);
    }
  });

  it('flags a payment after withdrawal without reopening or refunding', async () => {
    const { db, ref } = fixture({ email: false });
    await markUnpaidWithdrawalDue({ db, orderId, nowMs });
    await actOnUnpaidWithdrawal({ db, orderId, action: 'manual', actor, nowMs });
    const before = (await ref.get()).data();
    expect(await payOnSubmissionStanding(db, 'test-candidate')).toMatchObject({ unpaidFailure: true });
    expect(payLaterEmailTransitions({}, before, nowMs)).toEqual(['application_withdrawn_unpaid']);
    expect(payLaterEmailTransitions(before, before, nowMs)).toEqual([]);
    for (const locale of ['it', 'de', 'fr', 'en']) {
      const mail = buildCustomerEmail('application_withdrawn_unpaid', { ...before, locale }, orderId, { nowMs });
      expect(mail.text).toContain('Alpenblick Hotels');
      expect(mail.text).toContain('Commis de cuisine');
    }
    await payCheckout(db);
    await payCheckout(db);
    expect((await ref.get()).data()).toMatchObject({
      paymentStatus: 'paid', submissionStatus: 'withdrawn',
      unpaidWithdrawal: { status: 'sent', paymentAfterWithdrawalAt: expect.any(Number) },
      submissionCharge: { dunning: { closeReason: 'withdrawn' } },
    });
    expect((await ref.get()).data()?.refundStatus).toBeUndefined();
    expect((await ref.collection('events').doc('payment-after-unpaid-withdrawal').get()).data()?.eventType)
      .toBe('payment_after_unpaid_withdrawal');
  });
});
