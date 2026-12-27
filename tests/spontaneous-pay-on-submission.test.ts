/**
 * La candidatura spontanea con le due opzioni di pagamento (#22008): `now` e `on_submission`. Il tetto dei due
 * ordini «a candidatura inviata» e l'addebito solo a `submissionStatus === 'submitted'` valgono anche per lei,
 * perche' dipendono dall'ordine e dall'utente, mai dall'annuncio. Nessun dato reale.
 */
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
import { handleCreateAssistedApplicationCardSetup } from '../functions/src/assistedApplicationCardSetup.js';
import { decideSubmissionCharge } from '../functions/src/assistedApplicationSubmissionCharge.js';
import { spontaneousJobId } from '../functions/src/lib/spontaneousChannelId.js';

const NOW = 1_800_000_000_000;
const USER = 'user-1';
const ID = spontaneousJobId('employer-demo');

const spontaneousOrder = (overrides: Record<string, any> = {}) => ({
  userId: USER, paymentProvider: 'sumup', paymentStatus: 'pending', submissionStatus: 'awaiting_payment',
  sumupCheckoutId: 'pay-checkout', checkoutAttempt: 1, expectedAmountCents: 299,
  orderPageUrl: 'https://frontaliereticino.ch/ordine/order-1/', customerEmail: 'candidate@example.com',
  applicationKind: 'spontaneous', desiredRole: 'Infermiere', jobId: ID,
  ...overrides,
});
const heldElsewhere = (id: string, overrides: Record<string, any> = {}) => [`assisted_applications/${id}`, {
  userId: USER, paymentProvider: 'sumup', paymentOption: 'on_submission', paymentStatus: 'authorized',
  submissionStatus: 'awaiting_upload', chargePending: true, ...overrides,
}] as const;

function cardSetup(others: Record<string, any>) {
  const memory = createMemoryFirestore({ 'assisted_applications/order-1': spontaneousOrder(), ...others });
  const sumup: any = {
    createCustomer: vi.fn(async () => ({ created: true })),
    createSetupCheckout: vi.fn(async () => ({ id: 'setup-1' })),
    retrieveCheckout: vi.fn(async (checkoutId: string) => {
      expect(checkoutId).toBe('setup-1');
      const [{ checkoutReference, customerId }] = sumup.createSetupCheckout.mock.calls[0];
      return {
        id: checkoutId,
        checkout_reference: checkoutReference,
        customer_id: customerId,
        status: 'PENDING',
        amount: 0,
        currency: 'EUR',
      };
    }),
    deactivateCard: vi.fn(),
  };
  return {
    sumup,
    call: () => handleCreateAssistedApplicationCardSetup({
      method: 'POST', get: () => 'Mozilla/5.0 (Macintosh)',
      body: { orderId: 'order-1', acceptedTextVersion: 'v1', locale: 'it' },
    }, { db: () => memory.db, verify: async () => ({ uid: USER }), readFlag: async () => true, getProvider: async () => 'sumup', sumup }),
  };
}

describe('spontaneous application, option «a candidatura inviata»', () => {
  it('registers the card for a spontaneous order, like for an ordinary one', async () => {
    const { call, sumup } = cardSetup({});
    expect((await call()).body).toMatchObject({ ok: true, orderId: 'order-1', status: 'pending' });
    expect(sumup.createSetupCheckout).toHaveBeenCalledTimes(1);
  });

  it('the cap of two open orders counts spontaneous and ordinary ones together', async () => {
    const full = cardSetup(Object.fromEntries([
      heldElsewhere('order-2', { applicationKind: 'spontaneous', desiredRole: 'Magazziniere', jobId: spontaneousJobId('other') }),
      heldElsewhere('order-3'),
    ]));
    expect((await full.call()).body).toMatchObject({ ok: false, error: 'pay_on_submission_limit' });
    expect(full.sumup.createSetupCheckout).not.toHaveBeenCalled();
    const room = cardSetup(Object.fromEntries([heldElsewhere('order-2')]));
    expect((await room.call()).body).toMatchObject({ ok: true, status: 'pending' });
  });

  it('charges only once the application is submitted', () => {
    const order = {
      ...spontaneousOrder(), paymentOption: 'on_submission', paymentStatus: 'authorized', chargePending: true,
      submissionCharge: { status: 'scheduled', attempt: 0, nextAttempt: 1 },
      paymentAuthorization: { amountCents: 599, currency: 'EUR', textVersion: 'v1', locale: 'it' },
      submittedAt: NOW - 2 * 3_600_000,
    };
    for (const submissionStatus of ['awaiting_upload', 'in_progress', 'awaiting_payment']) {
      expect(decideSubmissionCharge({ order: { ...order, submissionStatus }, flow: { state: 'submitted' }, nowMs: NOW }).action).not.toBe('charge');
    }
    expect(decideSubmissionCharge({ order: { ...order, submissionStatus: 'submitted' }, flow: { state: 'submitted' }, nowMs: NOW }))
      .toMatchObject({ action: 'charge', attempt: 1 });
  });
});
