import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';
import { directRules, matchBlock } from './helpers/firestoreRulesBlock';
import { canStartAssistedApplicationWork } from '../functions/src/assistedApplicationConstants.js';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const firestoreRules = readFileSync(resolve(repoRoot, 'firestore.rules'), 'utf8');
const assistedOrderRules = directRules(matchBlock(firestoreRules, 'match /assisted_applications/{orderId}'));
const auditRules = directRules(matchBlock(firestoreRules, 'match /assisted_applications/{orderId}/events/{eventId}'));

const mocks = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  getAdminDb: vi.fn(),
  resolveCvLink: vi.fn(),
  getStripe: vi.fn(),
  retrieveSumUpCheckout: vi.fn(),
  refundSumUpTransaction: vi.fn(),
}));

vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({ verifyIdToken: mocks.verifyIdToken }),
}));
vi.mock('../functions/src/newsletterResendWebhookCore.js', () => ({
  getAdminDb: () => mocks.getAdminDb(),
}));
vi.mock('../functions/src/publisherApplicationsCore.js', () => ({
  resolveCvLink: (...args: unknown[]) => mocks.resolveCvLink(...args),
}));
vi.mock('../functions/src/stripePublisherCore.js', () => ({
  getStripe: () => mocks.getStripe(),
}));
vi.mock('../functions/src/sumupAssistedApplicationCore.js', () => ({
  retrieveSumUpCheckout: (...args: unknown[]) => mocks.retrieveSumUpCheckout(...args),
  refundSumUpTransaction: (...args: unknown[]) => mocks.refundSumUpTransaction(...args),
  SumUpApiError: class SumUpApiError extends Error {},
}));

type Store = Record<string, Record<string, any>>;

// `meta`: the server-only documents (meta/{id}); without it the collection is unknown here, as any other.
function makeDb(initial: Record<string, any> = {}, meta: Record<string, any> | null = null) {
  const store: Store = { assisted_applications: { ...initial } };
  const events: Record<string, any[]> = {};
  let eventNumber = 0;

  function eventCollection(orderId: string) {
    return {
      doc(id?: string) {
        const eventId = id || `event-${++eventNumber}`;
        return {
          id: eventId,
          async set(data: any) {
            events[orderId] ||= [];
            events[orderId].push({ id: eventId, data });
          },
        };
      },
    };
  }

  function orderRef(id: string) {
    return {
      id,
      async get() {
        const data = store.assisted_applications[id];
        return { id, exists: data != null, data: () => data };
      },
      async set(data: any, options?: { merge?: boolean }) {
        const current = store.assisted_applications[id] || {};
        store.assisted_applications[id] = options?.merge ? { ...current, ...data } : data;
      },
      collection(name: string) {
        if (name !== 'events') throw new Error(`unexpected subcollection ${name}`);
        return eventCollection(id);
      },
    };
  }

  const applicationCollection = {
    async get() {
      return {
        docs: Object.entries(store.assisted_applications).map(([id, data]) => ({
          id,
          data: () => data,
        })),
      };
    },
    doc(id: string) {
      return orderRef(id);
    },
  };

  const db = {
    collection(name: string) {
      if (name === 'meta' && meta) {
        return { doc: (id: string) => ({ id, get: async () => ({ id, exists: meta[id] != null, data: () => meta[id] }) }) };
      }
      if (name === 'assisted_application_payment_secrets') {
        return { doc: (id: string) => ({ id, get: async () => ({ id, exists: false, data: () => undefined }), set: async () => {} }) };
      }
      if (name !== 'assisted_applications') throw new Error(`unexpected collection ${name}`);
      return applicationCollection;
    },
    async runTransaction(callback: (transaction: any) => Promise<any>) {
      return callback({
        get: (ref: any) => ref.get(),
        set: (ref: any, data: any, options?: { merge?: boolean }) => ref.set(data, options),
      });
    },
  };

  return { db, store, events };
}

function request(overrides: Record<string, any> = {}) {
  return {
    method: 'GET',
    query: {},
    get: (header: string) => (header === 'Authorization' ? 'Bearer valid-token' : undefined),
    ...overrides,
  };
}

const ADMIN_EMAIL = 'valerielinc@gmail.com';
const signedStripe = {
  refunds: { create: vi.fn() },
  checkout: { sessions: { retrieve: vi.fn() } },
};

// eslint-disable-next-line import/first
const { handleAssistedApplicationAdmin } = await import('../functions/src/assistedApplicationAdminCore.js');

describe('assisted application admin access contract', () => {
  it('keeps direct Firestore reads/writes private and permits only the order owner or site owner read paths', () => {
    expect(assistedOrderRules).toContain('allow get: if isSiteAdmin()');
    expect(assistedOrderRules).toContain("request.auth.uid == resource.data.userId");
    expect(assistedOrderRules).toContain('allow list: if false;');
    expect(assistedOrderRules).toContain('allow create: if false;');
    expect(assistedOrderRules).toContain('allow delete: if false;');
    expect(auditRules).toContain('allow read, write: if false;');
  });

  it('rejects a non-owner admin request before reading candidate data', async () => {
    const database = makeDb();
    mocks.getAdminDb.mockReturnValue(database.db);
    mocks.verifyIdToken.mockResolvedValue({ email: 'not-owner@example.com', email_verified: true });

    const result = await handleAssistedApplicationAdmin(request());

    expect(result).toEqual({ status: 403, body: { ok: false, error: 'not_admin' } });
    expect(database.store.assisted_applications).toEqual({});
  });
});

describe('handleAssistedApplicationAdmin', () => {
  beforeEach(() => {
    mocks.verifyIdToken.mockReset();
    mocks.verifyIdToken.mockResolvedValue({ uid: 'aAqGpXr2mUQNQlio3gCxut4bBzH3', email: ADMIN_EMAIL, email_verified: true });
    mocks.resolveCvLink.mockReset();
    mocks.resolveCvLink.mockResolvedValue('https://storage.example.test/signed-cv');
    mocks.getStripe.mockReset();
    mocks.retrieveSumUpCheckout.mockReset();
    mocks.refundSumUpTransaction.mockReset();
    signedStripe.refunds.create.mockReset();
    signedStripe.checkout.sessions.retrieve.mockReset();
    mocks.getStripe.mockResolvedValue(signedStripe);
  });

  it('lists paid queue orders with a signed CV URL and no raw Storage path', async () => {
    const database = makeDb({
      ready: {
        jobId: 'job-1', jobUrl: 'https://jobs.example.test/job-1', companyName: 'ACME SA',
        jobTitle: 'Developer', paymentStatus: 'paid', amountTotal: 199, currency: 'eur',
        submissionStatus: 'ready_for_manual_submission', cvStorageKey: 'assisted-application-uploads/ready/cv.pdf',
        cvScanStatus: 'clean',
        consentVersion: 'assisted-application-v1', consentedAt: '2026-09-15T10:00:00.000Z',
        createdAt: '2026-09-15T10:00:00.000Z',
      },
      pending: { paymentStatus: 'pending', submissionStatus: 'awaiting_payment' },
    });
    mocks.getAdminDb.mockReturnValue(database.db);

    const result = await handleAssistedApplicationAdmin(request());

    expect(result.status).toBe(200);
    expect(result.body.orders).toHaveLength(1);
    expect(result.body.orders[0]).toMatchObject({
      orderId: 'ready',
      submissionStatus: 'ready_for_manual_submission',
      hasCv: true,
      cvUrl: 'https://storage.example.test/signed-cv',
    });
    expect(result.body.orders[0].cvStorageKey).toBeUndefined();
    expect(mocks.resolveCvLink).toHaveBeenCalledWith('assisted-application-uploads/ready/cv.pdf');
  });

  it('lists the dunning schedule, sent notices and next planned notice for both calendars', async () => {
    const day = 24 * 60 * 60 * 1000;
    const startedAt = Date.now() - 60 * 60 * 1000;
    const order = {
      paymentOption: 'on_submission', paymentStatus: 'authorized', submissionStatus: 'submitted',
      companyName: 'Alpenblick Hotels', notifications: { customer_charge_declined_1: { status: 'sent' } },
    };
    const charge = { status: 'retry_wait', attempt: 1, nextAttempt: 2, firstAttemptAt: startedAt };
    const database = makeDb({
      daily: { ...order, submissionCharge: { ...charge, dunning: { schedule: 'daily3', startedAt, deadlineAt: startedAt + 3 * day } } },
      legacy: { ...order, submissionCharge: { ...charge, dunning: { startedAt, deadlineAt: startedAt + 14 * day } } },
    });
    mocks.getAdminDb.mockReturnValue(database.db);

    const result = await handleAssistedApplicationAdmin(request());
    expect(result.status).toBe(200);
    expect(result.body.orders).toEqual(expect.arrayContaining([
      expect.objectContaining({ orderId: 'daily', submissionCharge: expect.objectContaining({
        dunningSchedule: 'daily3', sentNotices: 1, nextNoticeAt: startedAt + day, deadlineAt: startedAt + 3 * day,
      }) }),
      expect.objectContaining({ orderId: 'legacy', submissionCharge: expect.objectContaining({
        dunningSchedule: 'legacy', sentNotices: 1, nextNoticeAt: startedAt + 2 * day, deadlineAt: startedAt + 14 * day,
      }) }),
    ]));
  });

  it('returns the read-only order page state shown to the candidate', async () => {
    const database = makeDb({
      paid: {
        jobTitle: 'Developer', companyName: 'ACME SA', paymentStatus: 'paid',
        submissionStatus: 'awaiting_upload', cvStorageKey: 'assisted-application-uploads/paid/cv.pdf',
        consentVersion: 'assisted-application-v2', consentedAt: '2026-09-15T10:00:00.000Z',
        updatedAt: '2026-09-15T10:05:00.000Z', applicantEmail: 'candidate@example.test',
      },
    });
    mocks.getAdminDb.mockReturnValue(database.db);

    const result = await handleAssistedApplicationAdmin(request({
      method: 'POST',
      body: { action: 'candidateView', orderId: 'paid' },
    }));

    expect(result).toEqual({
      status: 200,
      body: {
        ok: true,
        candidateView: {
          orderId: 'paid',
          jobTitle: 'Developer',
          companyName: 'ACME SA',
          pageState: 'paid',
          paymentStatus: 'paid',
          submissionStatus: 'awaiting_upload',
          hasCv: true,
          hasConsent: true,
          updatedAt: '2026-09-15T10:05:00.000Z',
        },
      },
    });
  });

  it('maps the queued candidate page before payment and rejects an unknown order', async () => {
    const database = makeDb({ queued: { paymentStatus: 'pending', submissionStatus: 'awaiting_payment' } });
    mocks.getAdminDb.mockReturnValue(database.db);

    const queued = await handleAssistedApplicationAdmin(request({
      method: 'POST',
      body: { action: 'candidateView', orderId: 'queued' },
    }));
    const missing = await handleAssistedApplicationAdmin(request({
      method: 'POST',
      body: { action: 'candidateView', orderId: 'missing' },
    }));

    expect(queued).toMatchObject({
      status: 200,
      body: { candidateView: { pageState: 'pending', paymentStatus: 'pending', submissionStatus: 'awaiting_payment' } },
    });
    expect(missing).toEqual({ status: 404, body: { ok: false, error: 'order_not_found' } });
  });

  it('keeps the candidate page precedence once submission is taken in charge', async () => {
    const database = makeDb({
      ready: {
        paymentStatus: 'paid',
        submissionStatus: 'ready_for_manual_submission',
        updatedAt: '2026-09-15T10:05:00.000Z',
      },
      in_progress: { paymentStatus: 'paid', submissionStatus: 'in_progress' },
      submitted: { paymentStatus: 'paid', submissionStatus: 'submitted' },
      blocked: { paymentStatus: 'paid', submissionStatus: 'blocked' },
    });
    mocks.getAdminDb.mockReturnValue(database.db);

    for (const orderId of ['ready', 'in_progress', 'submitted', 'blocked']) {
      const result = await handleAssistedApplicationAdmin(request({
        method: 'POST',
        body: { action: 'candidateView', orderId },
      }));

      expect(result).toMatchObject({
        status: 200,
        body: { candidateView: { orderId, pageState: 'submitted', submissionStatus: orderId === 'ready' ? 'ready_for_manual_submission' : orderId } },
      });
    }
  });

  it('never hides a paid order and withholds only CV links with a bad or pending verdict', async () => {
    const database = makeDb({
      clean: {
        paymentStatus: 'paid', submissionStatus: 'ready_for_manual_submission',
        cvStorageKey: 'assisted-application-uploads/clean/cv.pdf', cvScanStatus: 'clean',
        createdAt: '2026-09-15T10:05:00.000Z',
      },
      unscanned: {
        paymentStatus: 'paid', submissionStatus: 'ready_for_manual_submission',
        cvStorageKey: 'assisted-application-uploads/unscanned/cv.pdf',
        cvFileCheck: { key: 'assisted-application-uploads/unscanned/cv.pdf', verdict: 'ok', detectedType: 'pdf' },
        createdAt: '2026-09-15T10:04:00.000Z',
      },
      pending: {
        paymentStatus: 'paid', submissionStatus: 'ready_for_manual_submission',
        cvStorageKey: 'assisted-application-uploads/pending/cv.pdf', cvScanStatus: 'pending',
        createdAt: '2026-09-15T10:03:00.000Z',
      },
      infected: {
        paymentStatus: 'paid', submissionStatus: 'ready_for_manual_submission',
        cvStorageKey: 'assisted-application-uploads/infected/cv.pdf', cvScanStatus: 'infected',
        createdAt: '2026-09-15T10:02:00.000Z',
      },
      mismatch: {
        paymentStatus: 'paid', submissionStatus: 'ready_for_manual_submission',
        cvStorageKey: 'assisted-application-uploads/mismatch/cv.pdf',
        cvFileCheck: { key: 'assisted-application-uploads/mismatch/cv.pdf', verdict: 'type_mismatch', detectedType: null },
        createdAt: '2026-09-15T10:01:00.000Z',
      },
    });
    mocks.getAdminDb.mockReturnValue(database.db);

    const result = await handleAssistedApplicationAdmin(request());
    const byId = Object.fromEntries(result.body.orders.map((order: any) => [order.orderId, order]));

    expect(result.status).toBe(200);
    expect(Object.keys(byId).sort()).toEqual(['clean', 'infected', 'mismatch', 'pending', 'unscanned']);
    expect(byId.clean).toMatchObject({ hasCv: true, cvUrl: 'https://storage.example.test/signed-cv', cvScanStatus: 'clean' });
    expect(byId.unscanned).toMatchObject({ hasCv: true, cvUrl: 'https://storage.example.test/signed-cv', cvScanStatus: 'unscanned', cvFileCheck: 'ok' });
    expect(byId.pending).toMatchObject({ hasCv: true, cvUrl: null, cvScanStatus: 'pending' });
    expect(byId.infected).toMatchObject({ hasCv: true, cvUrl: null, cvScanStatus: 'infected' });
    expect(byId.mismatch).toMatchObject({ hasCv: true, cvUrl: null, cvFileCheck: 'type_mismatch' });
    expect(mocks.resolveCvLink).toHaveBeenCalledTimes(2);
  });

  // The self-check of the PDF renderer (functions/src/assistedApplicationRendererCheck.js), read and never run here.
  it('returns the last self-check of the PDF renderer next to the orders', async () => {
    const check = {
      status: 'failed', switch: 'typst', error: 'assisted-letter.typ: 0: file not found', node: 'v22.0.0',
      service: 'sweepassistedapplicationfollowups', revision: 'sweepassistedapplicationfollowups-00042-abc', rssMb: 180, checkedAt: 2_000, failingSince: 1_000,
    };
    const order = { ready: { paymentStatus: 'paid', submissionStatus: 'ready_for_manual_submission', createdAt: '2026-09-15T10:00:00.000Z' } };

    mocks.getAdminDb.mockReturnValue(makeDb(order, { assistedApplicationPdfRenderer: check }).db);
    const stored = await handleAssistedApplicationAdmin(request());
    mocks.getAdminDb.mockReturnValue(makeDb(order, {}).db);
    const never = await handleAssistedApplicationAdmin(request());

    expect(stored.body).toMatchObject({ ok: true, pdfRenderer: check, orders: [expect.objectContaining({ orderId: 'ready' })] });
    // Before the first check.
    expect(never.body).toMatchObject({ ok: true, pdfRenderer: null });
  });

  it('lists the queue when the self-check cannot be read', async () => {
    // No `meta` here: the fake database throws on it, as a failing read would.
    mocks.getAdminDb.mockReturnValue(makeDb({
      ready: { paymentStatus: 'paid', submissionStatus: 'ready_for_manual_submission', createdAt: '2026-09-15T10:00:00.000Z' },
    }).db);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await handleAssistedApplicationAdmin(request());

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ ok: true, pdfRenderer: null, orders: [expect.objectContaining({ orderId: 'ready' })] });
    expect(logged).toHaveBeenCalledWith('[manageAssistedApplicationAdmin] renderer check not read', 'unexpected collection meta');
    logged.mockRestore();
  });

  it('lists paid orders still waiting for materials with the checkout email and email status', async () => {
    const database = makeDb({
      waiting: {
        paymentStatus: 'paid', submissionStatus: 'awaiting_upload', customerEmail: 'buyer@example.com', locale: 'fr',
        notifications: { customer_intro: { status: 'sent' } },
        createdAt: '2026-09-24T09:21:59.000Z',
      },
      unpaid: { paymentStatus: 'pending', submissionStatus: 'awaiting_payment' },
    });
    mocks.getAdminDb.mockReturnValue(database.db);

    const all = await handleAssistedApplicationAdmin(request());
    const filtered = await handleAssistedApplicationAdmin(request({ query: { status: 'awaiting_upload' } }));

    expect(all.body.orders.map((order: any) => order.orderId)).toEqual(['waiting']);
    expect(all.body.orders[0]).toMatchObject({
      submissionStatus: 'awaiting_upload',
      customerEmail: 'buyer@example.com',
      locale: 'fr',
      hasCv: false,
      cvScanStatus: null,
      emails: { intro: 'sent', reminder: null, submitted: null },
    });
    expect(filtered.body.orders.map((order: any) => order.orderId)).toEqual(['waiting']);
  });

  it('keeps concierge orders out of the one-off queue and lists them through the concierge filter', async () => {
    const database = makeDb({
      oneOff: {
        paymentStatus: 'paid', submissionStatus: 'ready_for_manual_submission',
        createdAt: '2026-09-24T09:22:00.000Z',
      },
      concierge: {
        billingMode: 'application_concierge', parentServiceId: 'service-1',
        paymentStatus: 'paid', submissionStatus: 'awaiting_upload',
        createdAt: '2026-09-24T09:21:00.000Z',
      },
    });
    mocks.getAdminDb.mockReturnValue(database.db);

    const oneOffQueue = await handleAssistedApplicationAdmin(request());
    const conciergeQueue = await handleAssistedApplicationAdmin(request({ query: { billingMode: 'application_concierge' } }));

    expect(oneOffQueue.body.orders.map((order: any) => order.orderId)).toEqual(['oneOff']);
    expect(conciergeQueue.body.orders).toMatchObject([
      { orderId: 'concierge', billingMode: 'application_concierge', parentServiceId: 'service-1' },
    ]);
  });

  it('rejects unsupported billing mode filters', async () => {
    mocks.getAdminDb.mockReturnValue(makeDb().db);

    const result = await handleAssistedApplicationAdmin(request({ query: { billingMode: 'one_off' } }));

    expect(result).toEqual({ status: 400, body: { ok: false, error: 'invalid_billing_mode' } });
  });

  it('records materials received by email as awaiting_upload → in_progress', async () => {
    const database = makeDb({
      waiting: { paymentStatus: 'paid', submissionStatus: 'awaiting_upload' },
    });
    mocks.getAdminDb.mockReturnValue(database.db);

    const result = await handleAssistedApplicationAdmin(request({
      method: 'POST',
      body: { action: 'transitionStatus', orderId: 'waiting', submissionStatus: 'in_progress', submissionNotes: 'CV ricevuto via email.' },
    }));

    expect(result).toEqual({ status: 200, body: { ok: true, orderId: 'waiting', submissionStatus: 'in_progress' } });
    expect(database.events.waiting[0].data).toMatchObject({
      eventType: 'materials_received_by_email',
      fromStatus: 'awaiting_upload',
      toStatus: 'in_progress',
    });
  });

  it('records a completed transition and rejects submitted → awaiting_upload', async () => {
    const database = makeDb({
      ready: { paymentStatus: 'paid', submissionStatus: 'ready_for_manual_submission', createdAt: '2026-09-15T10:00:00.000Z' },
      submitted: { paymentStatus: 'paid', submissionStatus: 'submitted' },
    });
    mocks.getAdminDb.mockReturnValue(database.db);

    const completed = await handleAssistedApplicationAdmin(request({
      method: 'POST',
      body: { action: 'transitionStatus', orderId: 'ready', submissionStatus: 'submitted', submissionNotes: 'Inviata tramite portale aziendale.' },
    }));
    const invalid = await handleAssistedApplicationAdmin(request({
      method: 'POST',
      body: { action: 'transitionStatus', orderId: 'submitted', submissionStatus: 'awaiting_upload' },
    }));

    expect(completed).toEqual({ status: 200, body: { ok: true, orderId: 'ready', submissionStatus: 'submitted' } });
    expect(database.store.assisted_applications.ready).toMatchObject({
      submissionStatus: 'submitted',
      submissionNotes: 'Inviata tramite portale aziendale.',
    });
    expect(database.events.ready[0].data).toMatchObject({
      eventType: 'manual_submission_completed',
      fromStatus: 'ready_for_manual_submission',
      toStatus: 'submitted',
    });
    expect(invalid).toEqual({ status: 409, body: { ok: false, error: 'invalid_transition' } });
    expect(database.store.assisted_applications.submitted.submissionStatus).toBe('submitted');
  });

  it('requires a block reason and issues an audited full Stripe refund', async () => {
    const database = makeDb({
      blocked: {
        paymentStatus: 'paid', submissionStatus: 'in_progress', stripePaymentIntentId: 'pi_assisted_1',
      },
    });
    mocks.getAdminDb.mockReturnValue(database.db);
    signedStripe.refunds.create.mockResolvedValue({ id: 're_assisted_1', status: 'succeeded' });

    const missingReason = await handleAssistedApplicationAdmin(request({
      method: 'POST',
      body: { action: 'transitionStatus', orderId: 'blocked', submissionStatus: 'blocked' },
    }));
    const refunded = await handleAssistedApplicationAdmin(request({
      method: 'POST',
      body: { action: 'refund', orderId: 'blocked', submissionNotes: 'Processo aziendale non delegabile.' },
    }));

    expect(missingReason).toEqual({ status: 400, body: { ok: false, error: 'blocked_reason_required' } });
    expect(signedStripe.refunds.create).toHaveBeenCalledWith(
      { payment_intent: 'pi_assisted_1' },
      { idempotencyKey: 'assisted-application-refund:blocked' },
    );
    expect(refunded).toMatchObject({ status: 200, body: { ok: true, orderId: 'blocked', submissionStatus: 'refunded', refundId: 're_assisted_1' } });
    expect(database.store.assisted_applications.blocked).toMatchObject({ paymentStatus: 'refunded', submissionStatus: 'refunded' });
    expect(database.events.blocked[0].data).toMatchObject({ eventType: 'refund_issued', refundId: 're_assisted_1' });
  });

  it('closes a card-registered order not yet sent like a refunded one, without moving or writing any money', async () => {
    const database = makeDb({
      later: {
        paymentProvider: 'sumup', paymentOption: 'on_submission', paymentStatus: 'authorized', submissionStatus: 'awaiting_upload',
        chargePending: true, submissionCharge: { status: 'scheduled' },
      },
    });
    mocks.getAdminDb.mockReturnValue(database.db);

    const request1 = () => handleAssistedApplicationAdmin(request({
      method: 'POST',
      body: { action: 'refund', orderId: 'later', submissionNotes: 'Il candidato ci ha ripensato.' },
    }));
    const result = await request1();

    expect(result).toMatchObject({ status: 200, body: { ok: true, orderId: 'later', nothingToRefund: true, submissionStatus: 'refunded' } });
    expect(mocks.refundSumUpTransaction).not.toHaveBeenCalled();
    expect(signedStripe.refunds.create).not.toHaveBeenCalled();
    const order = database.store.assisted_applications.later;
    expect(order).toMatchObject({
      paymentStatus: 'authorized', submissionStatus: 'refunded', refundStatus: 'completed', chargePending: false,
      submissionCharge: { status: 'not_due', reason: 'refund_requested' },
    });
    expect(order.refundId ?? order.sumupRefundId ?? order.stripeRefundId).toBeUndefined();
    expect(database.events.later.map((e: any) => e.data.eventType)).toEqual(expect.arrayContaining(['charge_not_due', 'refund_issued']));
    expect(database.events.later.find((e: any) => e.data.eventType === 'refund_issued').data).toMatchObject({ moneyMoved: false, refundId: null, toStatus: 'refunded' });
    // Nothing may start on it any more, and repeating the request changes nothing.
    expect(canStartAssistedApplicationWork(order)).toBe(false);
    expect(await request1()).toMatchObject({ status: 200, body: { alreadyRefunded: true } });
    expect(database.events.later.filter((e: any) => e.data.eventType === 'refund_issued')).toHaveLength(1);
  });

  it('does not close the order while its charge may be running', async () => {
    const database = makeDb({
      busy: { paymentProvider: 'sumup', paymentOption: 'on_submission', paymentStatus: 'authorized', submissionStatus: 'awaiting_upload', chargePending: true, submissionCharge: { status: 'charging' } },
    });
    mocks.getAdminDb.mockReturnValue(database.db);
    const result = await handleAssistedApplicationAdmin(request({ method: 'POST', body: { action: 'refund', orderId: 'busy', submissionNotes: 'x' } }));
    expect(result).toMatchObject({ status: 409, body: { error: 'charge_in_progress' } });
    expect(database.store.assisted_applications.busy.submissionStatus).toBe('awaiting_upload');
  });

  it('keeps refusing the refund of a card-registered order that was already sent (the charge decides)', async () => {
    const database = makeDb({
      sent: { paymentProvider: 'sumup', paymentOption: 'on_submission', paymentStatus: 'authorized', submissionStatus: 'submitted', chargePending: true },
    });
    mocks.getAdminDb.mockReturnValue(database.db);
    const result = await handleAssistedApplicationAdmin(request({ method: 'POST', body: { action: 'refund', orderId: 'sent', submissionNotes: 'x' } }));
    expect(result).toMatchObject({ status: 409 });
    expect(database.store.assisted_applications.sent.chargePending).toBe(true);
  });

  it('shows the payment option and the state of the charge on a card-registered order, and what is being charged', async () => {
    const database = makeDb({
      held: {
        paymentProvider: 'sumup', paymentOption: 'on_submission', paymentStatus: 'authorized', submissionStatus: 'submitted',
        paymentAuthorization: { amountCents: 599, currency: 'EUR' }, cvStorageKey: 'assisted-application-uploads/held/cv.pdf', cvScanStatus: 'clean',
        submissionCharge: { status: 'held', reason: 'submitted_via_whatsapp' }, createdAt: '2026-12-16T10:00:00.000Z',
        authorizedAt: '2026-12-16T10:00:00.000Z',
      },
    });
    mocks.getAdminDb.mockReturnValue(database.db);
    const result = await handleAssistedApplicationAdmin(request());
    const order = result.body.orders.find((item: any) => item.orderId === 'held');
    expect(order).toMatchObject({
      paymentOption: 'on_submission', paymentStatus: 'authorized', authorizedAmountCents: 599, chargeReleasable: true,
      submissionCharge: { status: 'held', reason: 'submitted_via_whatsapp' }, duplicatePayment: null,
    });
  });

  it('«Addebita» and «Non addebitare» act on a held charge of a sent application, once, and leave a trace in the events', async () => {
    const held = (extra: Record<string, any> = {}) => ({
      paymentProvider: 'sumup', paymentOption: 'on_submission', paymentStatus: 'authorized', submissionStatus: 'submitted',
      paymentAuthorization: { amountCents: 599, currency: 'EUR' }, chargePending: false,
      submissionCharge: { status: 'held', reason: 'submitted_via_postal', heldAt: 1 }, ...extra,
    });
    const database = makeDb({ a: held(), b: held(), unsent: held({ submissionStatus: 'awaiting_upload' }) });
    mocks.getAdminDb.mockReturnValue(database.db);
    const act = (action: string, orderId: string) => handleAssistedApplicationAdmin(request({ method: 'POST', body: { action, orderId } }));

    expect(await act('chargeRelease', 'a')).toMatchObject({ status: 200, body: { ok: true, orderId: 'a' } });
    expect(database.store.assisted_applications.a.submissionCharge).toMatchObject({ status: 'scheduled', ownerApproved: true });
    expect(database.store.assisted_applications.a.chargePending).toBe(true);
    expect(database.events.a.map((e: any) => e.data.eventType)).toContain('charge_released');
    expect(database.events.a.find((e: any) => e.data.eventType === 'charge_released').data.actorEmail).toBe(ADMIN_EMAIL);
    expect(await act('chargeRelease', 'a')).toMatchObject({ status: 200 });
    expect(database.events.a.filter((e: any) => e.data.eventType === 'charge_released')).toHaveLength(1);

    expect(await act('chargeDecline', 'b')).toMatchObject({ status: 200, body: { ok: true } });
    expect(database.store.assisted_applications.b.submissionCharge).toMatchObject({ status: 'not_due', reason: 'owner_declined' });
    expect(await act('chargeDecline', 'b')).toMatchObject({ status: 200 });
    expect(database.events.b.filter((e: any) => e.data.eventType === 'charge_not_due')).toHaveLength(1);

    // No charge for an application that was not sent.
    expect(await act('chargeRelease', 'unsent')).toMatchObject({ status: 409, body: { ok: false, error: 'not_submitted' } });
    expect(database.store.assisted_applications.unsent.submissionCharge.status).toBe('held');
    expect(await act('chargeRelease', 'missing')).toMatchObject({ status: 404 });
    expect(mocks.refundSumUpTransaction).not.toHaveBeenCalled();
  });

  it('refunds a double payment once: the request is written before SumUp is called, and a second ask never calls it again', async () => {
    const database = makeDb({
      dup: {
        paymentProvider: 'sumup', paymentOption: 'on_submission', paymentStatus: 'paid', submissionStatus: 'submitted',
        duplicatePayment: { source: 'fallback_checkout', amountCents: 299, transactionId: 'txn_dup_1' },
      },
      none: { paymentStatus: 'paid', submissionStatus: 'submitted' },
    });
    mocks.getAdminDb.mockReturnValue(database.db);
    mocks.refundSumUpTransaction.mockResolvedValue({ status: 204 });
    const act = (orderId: string) => handleAssistedApplicationAdmin(request({ method: 'POST', body: { action: 'refundDuplicate', orderId } }));

    expect(await act('none')).toMatchObject({ status: 409, body: { error: 'no_duplicate_payment' } });
    expect(await act('dup')).toMatchObject({ status: 200, body: { ok: true, refundedDuplicate: true } });
    expect(mocks.refundSumUpTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.refundSumUpTransaction).toHaveBeenCalledWith('txn_dup_1');
    expect(database.store.assisted_applications.dup.duplicatePayment.refund.status).toBe('refunded');
    expect(database.events.dup.map((e: any) => e.data.eventType)).toContain('duplicate_payment_refunded');
    expect(await act('dup')).toMatchObject({ status: 200, body: { alreadyRefunded: true } });
    expect(mocks.refundSumUpTransaction).toHaveBeenCalledTimes(1);
  });

  it('leaves the request marked, and never resends it, when the outcome of a double-payment refund is unknown', async () => {
    const database = makeDb({
      dup: { paymentOption: 'on_submission', paymentStatus: 'paid', submissionStatus: 'submitted', duplicatePayment: { amountCents: 299, transactionId: 'txn_dup_2' } },
    });
    mocks.getAdminDb.mockReturnValue(database.db);
    mocks.refundSumUpTransaction.mockRejectedValue(new Error('network down'));
    const act = () => handleAssistedApplicationAdmin(request({ method: 'POST', body: { action: 'refundDuplicate', orderId: 'dup' } }));
    expect(await act()).toMatchObject({ status: 502, body: { error: 'payment_refund_failed' } });
    expect(database.store.assisted_applications.dup.duplicatePayment.refund.status).toBe('requested');
    expect(await act()).toMatchObject({ status: 409, body: { error: 'refund_in_progress' } });
    expect(mocks.refundSumUpTransaction).toHaveBeenCalledTimes(1);
  });

  it('requires a parent-service refund for a concierge order', async () => {
    const database = makeDb({
      concierge: {
        billingMode: 'application_concierge', paymentStatus: 'paid', submissionStatus: 'in_progress',
        stripePaymentIntentId: 'pi_concierge_1',
      },
    });
    mocks.getAdminDb.mockReturnValue(database.db);

    const result = await handleAssistedApplicationAdmin(request({
      method: 'POST',
      body: { action: 'refund', orderId: 'concierge' },
    }));

    expect(result).toEqual({ status: 409, body: { ok: false, error: 'parent_service_refund_required' } });
    expect(mocks.getStripe).not.toHaveBeenCalled();
  });

  it('does not mark an order refunded when Stripe returns a pending refund', async () => {
    const database = makeDb({
      blocked: {
        paymentStatus: 'paid', submissionStatus: 'in_progress', stripePaymentIntentId: 'pi_assisted_pending',
      },
    });
    mocks.getAdminDb.mockReturnValue(database.db);
    signedStripe.refunds.create.mockResolvedValue({ id: 're_assisted_pending', status: 'pending' });

    const result = await handleAssistedApplicationAdmin(request({
      method: 'POST',
      body: { action: 'refund', orderId: 'blocked' },
    }));

    expect(result).toEqual({ status: 502, body: { ok: false, error: 'payment_refund_failed' } });
    expect(database.store.assisted_applications.blocked).toMatchObject({
      paymentStatus: 'paid',
      submissionStatus: 'in_progress',
      refundStatus: null,
      refundReservationId: null,
      refundPendingAt: null,
    });
    expect(database.store.assisted_applications.blocked).not.toHaveProperty('stripeRefundId');
    expect(database.events.blocked || []).toHaveLength(0);
  });

  it('refunds a SumUp order through its transaction reference', async () => {
    const database = makeDb({
      blocked: {
        paymentProvider: 'sumup',
        paymentStatus: 'paid',
        submissionStatus: 'in_progress',
        sumupCheckoutId: 'sumup_checkout_1',
        sumupTransactionId: 'sumup_transaction_1',
      },
    });
    mocks.getAdminDb.mockReturnValue(database.db);
    mocks.refundSumUpTransaction.mockResolvedValue({
      id: 'sumup_transaction_1',
      status: 'REFUNDED',
    });

    const result = await handleAssistedApplicationAdmin(request({
      method: 'POST',
      body: { action: 'refund', orderId: 'blocked' },
    }));

    expect(result).toMatchObject({
      status: 200,
      body: { ok: true, orderId: 'blocked', submissionStatus: 'refunded', refundId: 'sumup_transaction_1' },
    });
    expect(mocks.refundSumUpTransaction).toHaveBeenCalledWith('sumup_transaction_1');
    expect(mocks.getStripe).not.toHaveBeenCalled();
    expect(database.store.assisted_applications.blocked).toMatchObject({
      paymentStatus: 'refunded',
      submissionStatus: 'refunded',
      sumupRefundId: 'sumup_transaction_1',
    });
  });

  it('reconciles a SumUp refund after the provider accepts it but the first Firestore commit fails', async () => {
    const database = makeDb({
      blocked: {
        paymentProvider: 'sumup',
        paymentStatus: 'paid',
        submissionStatus: 'in_progress',
        sumupCheckoutId: 'sumup_checkout_1',
        sumupTransactionId: 'sumup_transaction_1',
      },
    });
    mocks.getAdminDb.mockReturnValue(database.db);
    mocks.retrieveSumUpCheckout.mockResolvedValue({
      transactions: [{ id: 'sumup_transaction_1', status: 'SUCCESSFUL' }],
    });
    mocks.refundSumUpTransaction.mockResolvedValue({ status: 204 });

    const originalRunTransaction = database.db.runTransaction.bind(database.db);
    let transactionCalls = 0;
    database.db.runTransaction = async (callback: any) => {
      transactionCalls += 1;
      if (transactionCalls === 2) throw new Error('firestore_commit_failed');
      return originalRunTransaction(callback);
    };

    await expect(handleAssistedApplicationAdmin(request({
      method: 'POST',
      body: { action: 'refund', orderId: 'blocked' },
    }))).rejects.toThrow('firestore_commit_failed');

    expect(database.store.assisted_applications.blocked).toMatchObject({
      refundStatus: 'pending',
      sumupRefundRequestId: 'sumup_transaction_1',
      sumupRefundRequestStatus: 'accepted',
    });
    const result = await handleAssistedApplicationAdmin(request({
      method: 'POST',
      body: { action: 'refund', orderId: 'blocked' },
    }));

    expect(result).toMatchObject({
      status: 200,
      body: { ok: true, orderId: 'blocked', submissionStatus: 'refunded', refundId: 'sumup_transaction_1' },
    });
    expect(mocks.refundSumUpTransaction).toHaveBeenCalledTimes(1);
    expect(database.store.assisted_applications.blocked).toMatchObject({
      paymentStatus: 'refunded',
      submissionStatus: 'refunded',
      sumupRefundId: 'sumup_transaction_1',
    });
  });

  it('exposes both the public posting URL and the site published URL on listed orders', async () => {
    const memory = createMemoryFirestore({
      'assisted_applications/siteOriginOrder': {
        jobId: 'ext-1',
        jobUrl: 'https://frontaliereticino.ch/cerca-lavoro-ticino/tecnico-schindler/',
        orderPageUrl: 'https://frontaliereticino.ch/cerca-lavoro-ticino/tecnico-schindler/?assisted_application_order_id=siteOriginOrder',
        companyName: 'Schindler',
        jobTitle: 'Tecnico',
        paymentStatus: 'paid',
        submissionStatus: 'in_progress',
        createdAt: '2026-12-20T10:00:00.000Z',
      },
      'assisted_applications/externalOriginOrder': {
        jobId: 'ext-2',
        jobUrl: 'https://recruitingapp-2761.umantis.com/Vacancies/2806/Description/4',
        orderPageUrl: 'https://frontaliereticino.ch/cerca-lavoro-ticino/impiegato-eoc/?assisted_application_order_id=externalOriginOrder',
        companyName: 'EOC',
        jobTitle: 'Impiegato',
        paymentStatus: 'paid',
        submissionStatus: 'in_progress',
        createdAt: '2026-12-19T10:00:00.000Z',
      },
      'assisted_applications/siteOriginOrder/ai_drafts/current': {
        job: { postingUrl: 'https://careers.schindler.com/job/123', applyUrl: 'https://careers.schindler.com/apply/123' },
        channel: { type: 'successfactors', applyUrl: 'https://careers.schindler.com/apply/123' },
      },
    });
    mocks.getAdminDb.mockReturnValue(memory.db);

    const result = await handleAssistedApplicationAdmin(request());
    expect(result.status).toBe(200);
    expect(result.body.orders).toEqual(expect.arrayContaining([
      expect.objectContaining({
        orderId: 'siteOriginOrder',
        publicJobUrl: 'https://careers.schindler.com/job/123',
        publishedJobUrl: 'https://frontaliereticino.ch/cerca-lavoro-ticino/tecnico-schindler/',
      }),
      expect.objectContaining({
        orderId: 'externalOriginOrder',
        publicJobUrl: 'https://recruitingapp-2761.umantis.com/Vacancies/2806/Description/4',
        publishedJobUrl: 'https://frontaliereticino.ch/cerca-lavoro-ticino/impiegato-eoc/',
      }),
    ]));
  });
});
