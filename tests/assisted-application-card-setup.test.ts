import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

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
  isPayOnSubmissionEnabled,
  sumUpCustomerIdFor,
} from '../functions/src/assistedApplicationCardSetup.js';
import { sumUpSetupCheckoutReference } from '../functions/src/sumupCheckoutReference.js';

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
  const deps = {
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
  return { memory, sumup, deps, call };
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

  it('reuses the open checkout when the call is repeated', async () => {
    const { call, sumup } = setup();
    await call();
    const again = await call();
    expect(again.body).toMatchObject({ ok: true, checkoutId: 'setup-1', status: 'pending' });
    expect(sumup.created).toHaveLength(1);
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

  it('answers 502 when SumUp fails and leaves the order retryable', async () => {
    const { call, sumup, memory } = setup();
    sumup.client.createSetupCheckout.mockRejectedValueOnce(Object.assign(new Error('down'), { status: 503 }));
    expect((await call()).status).toBe(502);
    expect(memory.read(`assisted_applications/${ORDER}`)!.paymentStatus).toBe('pending');
    expect((await call()).status).toBe(200);
  });

  it('logs the failed step with the order id, error name and status only (never the message, token or customer)', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { call, sumup } = setup();
      sumup.client.createCustomer.mockRejectedValueOnce(Object.assign(new Error('secret-body tok_leak person@example.test'), { name: 'SumUpError', status: 503 }));
      expect((await call()).status).toBe(502);
      expect(logged).toHaveBeenCalledWith('[assistedApplicationCardSetup] create customer failed', ORDER, 'SumUpError', 503);
      sumup.client.createSetupCheckout.mockRejectedValueOnce(Object.assign(new Error('down'), { name: 'SumUpError', status: 500 }));
      expect((await call()).status).toBe(502);
      expect(logged).toHaveBeenCalledWith('[assistedApplicationCardSetup] create setup checkout failed', ORDER, 'SumUpError', 500);
      const text = JSON.stringify(logged.mock.calls);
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

  it('keeps the lower promise when the same attempt is still being created', async () => {
    const { call, memory, sumup } = setup();
    sumup.client.createSetupCheckout.mockRejectedValueOnce(new Error('sumup_down'));
    expect((await call()).status).toBe(502);
    expect((await call(quoted(799))).body).toMatchObject({ amountCents: 599 });
    expect(memory.read(path)!.paymentAuthorization).toMatchObject({ amountCents: 599 });
  });

  it('a new registration after a failed one is at the price this page shows', async () => {
    const { call, memory, sumup } = setup();
    await call();
    sumup.checkouts.get('setup-1').status = 'FAILED';
    expect((await call(quoted(799))).body).toMatchObject({ checkoutId: 'setup-2', amountCents: 799 });
    expect(memory.read(path)!.paymentAuthorization).toMatchObject({ amountCents: 799 });
  });
});
