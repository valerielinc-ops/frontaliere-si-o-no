import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, any>;

const mocks = vi.hoisted(() => ({
  defaultDb: null as any,
  getStripe: vi.fn(),
  verifyCaller: vi.fn(),
  retrieveSumUpCheckout: vi.fn(),
  createSumUpAssistedApplicationCheckout: vi.fn(),
  applyAssistedApplicationSumUpCheckout: vi.fn(),
  handleAssistedApplicationWebhookEvent: vi.fn(),
  postingClosedForOrder: vi.fn(),
  postingClosedForSale: vi.fn(),
  sendPendingPaymentDigest: vi.fn(),
}));

vi.mock('firebase-admin/firestore', () => ({
  FieldValue: { serverTimestamp: () => '__server_timestamp__' },
}));

vi.mock('../functions/src/stripePublisherCore.js', () => ({
  db: mocks.defaultDb,
  getStripe: mocks.getStripe,
  verifyCaller: mocks.verifyCaller,
}));

vi.mock('../functions/src/assistedApplicationCheckout.js', () => ({
  ASSISTED_APPLICATION_CURRENCY: 'eur',
  ASSISTED_APPLICATION_PRODUCT: 'assisted_application',
  handleAssistedApplicationWebhookEvent: mocks.handleAssistedApplicationWebhookEvent,
}));

vi.mock('../functions/src/sumupAssistedApplicationCore.js', () => ({
  createSumUpAssistedApplicationCheckout: mocks.createSumUpAssistedApplicationCheckout,
  retrieveSumUpCheckout: mocks.retrieveSumUpCheckout,
  SUMUP_PAYMENT_PROVIDER: 'sumup',
}));

vi.mock('../functions/src/assistedApplicationSumupWebhook.js', () => ({
  applyAssistedApplicationSumUpCheckout: mocks.applyAssistedApplicationSumUpCheckout,
}));

vi.mock('../functions/src/assistedApplicationAutomation.js', () => ({
  postingClosedForOrder: mocks.postingClosedForOrder,
}));

vi.mock('../functions/src/assistedApplicationSaleCheck.js', () => ({
  postingClosedForSale: mocks.postingClosedForSale,
}));

vi.mock('../functions/src/lib/emailSuppression.js', () => ({
  isCrossChannelStop: () => false,
}));

vi.mock('../functions/src/assistedApplicationNotifications.js', () => ({
  buildOrderPageUrl: (_order: Row, orderId: string) => `https://frontaliereticino.ch/cerca-lavoro-ticino/?assisted_application_order_id=${orderId}`,
  customerEmailFor: (order: Row) => String(order.applicantEmail || order.customerEmail || '').toLowerCase(),
  paymentRecoveryDigestId: (_userId: string, orderIds: string[], stage: number) => `digest-${orderIds.join('-')}-${stage}`,
  sendPendingPaymentDigest: mocks.sendPendingPaymentDigest,
}));

function deepMerge(target: Row, source: Row): Row {
  const result = { ...target };
  for (const [key, value] of Object.entries(source)) {
    result[key] = value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)
      ? deepMerge(result[key] && typeof result[key] === 'object' ? result[key] : {}, value)
      : value;
  }
  return result;
}

function makeDb(initial: Record<string, Record<string, Row>> = {}) {
  const store = initial;
  const refFor = (collectionName: string, id: string) => ({
    id,
    async get() {
      const data = store[collectionName]?.[id];
      return { id, exists: data != null, data: () => data };
    },
    async set(data: Row, options?: { merge?: boolean }) {
      store[collectionName] ||= {};
      store[collectionName][id] = options?.merge
        ? deepMerge(store[collectionName][id] || {}, data)
        : data;
    },
  });
  const db = {
    collection(name: string) {
      return {
        doc(id: string) {
          return refFor(name, id);
        },
        where(field: string, operator: string, value: unknown) {
          return {
            async get() {
              expect(operator).toBe('==');
              const docs = Object.entries(store[name] || {})
                .filter(([, data]) => data?.[field] === value)
                .map(([id, data]) => ({ id, data: () => data, ref: refFor(name, id) }));
              return { docs };
            },
          };
        },
      };
    },
    async runTransaction(callback: (transaction: any) => Promise<unknown>) {
      return callback({
        get: (ref: any) => ref.get(),
        set: (ref: any, data: Row, options?: { merge?: boolean }) => ref.set(data, options),
      });
    },
    store,
  };
  return db;
}

const NOW = Date.parse('2026-10-21T10:00:00Z');
const HOUR = 60 * 60 * 1000;

function pendingOrder(orderId: string, overrides: Row = {}): Row {
  return {
    orderId,
    userId: 'user-1',
    applicantEmail: 'candidate@example.test',
    applicantName: 'Candidate Test',
    jobId: `job-${orderId}`,
    jobTitle: `Role ${orderId}`,
    companyName: 'Example SA',
    jobUrl: 'https://jobs.example.test/role',
    paymentStatus: 'pending',
    submissionStatus: 'awaiting_payment',
    paymentProvider: 'stripe',
    stripeCheckoutSessionId: `cs-${orderId}`,
    createdAt: new Date(NOW - 3 * HOUR),
    ...overrides,
  };
}

const recovery = await import('../functions/src/assistedApplicationPaymentRecovery.js');

beforeEach(() => {
  vi.clearAllMocks();
  mocks.defaultDb = makeDb();
  mocks.postingClosedForOrder.mockResolvedValue(false);
  mocks.postingClosedForSale.mockReset().mockResolvedValue(false);
  mocks.verifyCaller.mockResolvedValue({ uid: 'user-1' });
  mocks.getStripe.mockResolvedValue({});
  mocks.retrieveSumUpCheckout.mockResolvedValue({});
  mocks.createSumUpAssistedApplicationCheckout.mockResolvedValue({ id: 'sumup-new' });
  mocks.applyAssistedApplicationSumUpCheckout.mockResolvedValue({ paymentStatus: 'paid' });
  mocks.handleAssistedApplicationWebhookEvent.mockResolvedValue(true);
  mocks.sendPendingPaymentDigest.mockResolvedValue({ ok: true, provider: 'mailgun', messageId: 'msg-1' });
});

describe('assisted-application payment recovery policy', () => {
  it('aggregates one user’s orders and schedules at most one follow-up per order', () => {
    const orders = [
      pendingOrder('order-new'),
      pendingOrder('order-old', { createdAt: new Date(NOW - 4 * HOUR) }),
      pendingOrder('other-user', { userId: 'user-2', applicantEmail: 'other@example.test' }),
    ];
    const groups = recovery.groupPendingPaymentOrders(orders);
    expect(groups).toHaveLength(2);
    expect(groups.find((group) => group.userId === 'user-1')?.orders.map((order) => order.orderId))
      .toEqual(['order-new', 'order-old']);

    expect(recovery.pendingPaymentRecoveryDueStage({}, groups[0].orders, {
      nowMs: NOW,
      initialDelayMs: 2 * HOUR,
    })).toBe(1);
    expect(recovery.pendingPaymentRecoveryDueStage({
      orders: {
        'order-old': { reminderCount: 1, lastSentAt: new Date(NOW - 49 * HOUR) },
        'order-new': { reminderCount: 2, lastSentAt: new Date(NOW - 100 * HOUR) },
      },
    }, groups[0].orders, { nowMs: NOW })).toBe(2);
    expect(recovery.pendingPaymentRecoveryDueStage({
      orders: { 'order-old': { reminderCount: 2, lastSentAt: new Date(NOW - 100 * HOUR) } },
    }, [groups[0].orders.find((order) => order.orderId === 'order-old')!], { nowMs: NOW })).toBe(0);
  });

  it('sends one digest for a due user group and keeps provider checks per order', async () => {
    const db = makeDb({
      assisted_applications: {
        'order-a': pendingOrder('order-a'),
        'order-b': pendingOrder('order-b'),
      },
    });
    const inspectPayment = vi.fn(async () => ({ status: 'open' as const }));

    const summary = await recovery.runAssistedApplicationPaymentRecoverySweep({
      db,
      nowMs: NOW,
      getStripeClient: vi.fn(async () => ({})),
      inspectPayment,
      postingClosed: mocks.postingClosedForOrder,
    });

    expect(summary.candidates).toBe(2);
    expect(summary.groups).toBe(1);
    expect(summary.sent).toBe(1);
    expect(inspectPayment).toHaveBeenCalledTimes(2);
    expect(mocks.sendPendingPaymentDigest).toHaveBeenCalledTimes(1);
    expect(mocks.sendPendingPaymentDigest.mock.calls[0][0].orders.map((order: Row) => order.orderId))
      .toEqual(['order-a', 'order-b']);
  });

  it('reconciles a paid Stripe checkout instead of emailing a pending reminder', async () => {
    const order = pendingOrder('order-paid');
    const applyStripe = vi.fn(async () => true);
    const result = await recovery.inspectPendingAssistedApplicationPayment({
      db: makeDb(),
      orderId: order.orderId,
      order,
      stripe: {},
      retrieveStripe: vi.fn(async () => ({
        id: order.stripeCheckoutSessionId,
        status: 'complete',
        payment_status: 'paid',
        amount_total: 199,
        currency: 'eur',
        client_reference_id: order.orderId,
        metadata: { product: 'assisted_application', orderId: order.orderId },
      })),
      applyStripe,
    });

    expect(result).toEqual({ status: 'paid' });
    expect(applyStripe).toHaveBeenCalledOnce();
  });

  it('reconciles a paid SumUp checkout with the handler database factory', async () => {
    const order = pendingOrder('order-sumup-paid', {
      paymentProvider: 'sumup',
      stripeCheckoutSessionId: null,
      sumupCheckoutId: 'sumup-paid',
    });
    const db = makeDb();
    const applySumUp = vi.fn(async (_checkout: Row, context: { db: () => unknown }) => {
      expect(typeof context.db).toBe('function');
      expect(context.db()).toBe(db);
      return { paymentStatus: 'paid' };
    });
    const result = await recovery.inspectPendingAssistedApplicationPayment({
      db,
      orderId: order.orderId,
      order,
      retrieveSumUp: vi.fn(async () => ({
        id: order.sumupCheckoutId,
        checkout_reference: order.orderId,
        status: 'PAID',
      })),
      applySumUp,
    });

    expect(result).toEqual({ status: 'paid' });
    expect(applySumUp).toHaveBeenCalledOnce();
  });

  it('creates a replacement session only after an explicit provider expiry', async () => {
    const order = pendingOrder('order-expired', { stripeRequestKey: 'initial-checkout-key' });
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    const create = vi.fn(async () => ({ id: 'cs-replacement', url: 'https://checkout.stripe.test/replacement' }));
    const result = await recovery.inspectPendingAssistedApplicationPayment({
      db,
      orderId: order.orderId,
      order,
      nowMs: NOW,
      stripe: { checkout: { sessions: { create } } },
      retrieveStripe: vi.fn(async () => ({ id: order.stripeCheckoutSessionId, status: 'expired' })),
    });

    expect(result.status).toBe('renewed');
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0][1].idempotencyKey).toBe('assisted-application:recovery:order-expired:2');
    expect(db.store.assisted_applications[order.orderId].stripeCheckoutSessionId).toBe('cs-replacement');
  });

  it('reports an expired SumUp checkout without renewing during a status check', async () => {
    const order = pendingOrder('order-sumup-expired', {
      paymentProvider: 'sumup',
      stripeCheckoutSessionId: null,
      sumupCheckoutId: 'sumup-old',
    });
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    const create = vi.fn(async () => ({ id: 'sumup-new' }));
    const retrieveSumUp = vi.fn(async (checkoutId: string) => checkoutId === 'sumup-old'
      ? { id: checkoutId, checkout_reference: order.orderId, amount: 1.99, currency: 'EUR', status: 'EXPIRED' }
      : { id: checkoutId, checkout_reference: `${order.orderId}~sumup~2`, amount: 1.99, currency: 'EUR', status: 'PENDING' });
    const result = await recovery.inspectPendingAssistedApplicationPayment({
      db,
      orderId: order.orderId,
      order,
      nowMs: NOW,
      verifyPaymentStatus: true,
      retrieveSumUp,
      createSumUp: create,
    });

    expect(result).toEqual({ status: 'terminal', checkoutId: 'sumup-old', terminalStatus: 'EXPIRED' });
    expect(create).not.toHaveBeenCalled();
    expect(db.store.assisted_applications[order.orderId].sumupCheckoutId).toBe('sumup-old');

    const retried = await recovery.inspectPendingAssistedApplicationPayment({
      db, orderId: order.orderId, order, nowMs: NOW, verifyPaymentStatus: true,
      retryTerminalCheckout: true, retrieveSumUp, createSumUp: create,
    });
    expect(retried).toMatchObject({ status: 'renewed', checkoutId: 'sumup-new' });
    expect(create).toHaveBeenCalledWith({
      orderId: order.orderId,
      redirectUrl: expect.stringContaining(order.orderId),
      checkoutAttempt: 2,
      amountCents: 199,
    });
    expect(db.store.assisted_applications[order.orderId].sumupCheckoutId).toBe('sumup-new');
  });

  it('returns the same fresh PENDING checkout only when no attempt marker exists', async () => {
    const order = pendingOrder('order-sumup-pending', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same' });
    const create = vi.fn();
    const result = await recovery.inspectPendingAssistedApplicationPayment({
      db: makeDb({ assisted_applications: { [order.orderId]: order } }),
      orderId: order.orderId,
      order,
      verifyPaymentStatus: true,
      retrieveSumUp: vi.fn(async () => ({ id: 'sumup-same', checkout_reference: order.orderId, amount: 1.99, currency: 'EUR', status: 'PENDING' })),
      createSumUp: create,
    } as any);

    expect(result).toEqual({ status: 'retryable', checkoutId: 'sumup-same' });
    expect(create).not.toHaveBeenCalled();
  });

  it('keeps a SumUp PENDING checkout locked after the pre-submit marker, even with no provider transaction yet', async () => {
    const order = pendingOrder('order-sumup-marked-pending', {
      paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same',
      paymentAttemptStartedAt: new Date(NOW), paymentAttemptStartedCheckoutId: 'sumup-same',
    });
    const create = vi.fn();
    const result = await recovery.inspectPendingAssistedApplicationPayment({
      db: makeDb({ assisted_applications: { [order.orderId]: order } }),
      orderId: order.orderId,
      order,
      verifyPaymentStatus: true,
      retrieveSumUp: vi.fn(async () => ({ id: 'sumup-same', checkout_reference: order.orderId, amount: 1.99, currency: 'EUR', status: 'PENDING', transactions: [] })),
      createSumUp: create,
      nowMs: NOW,
    } as any);

    expect(result).toEqual({ status: 'pending' });
    expect(create).not.toHaveBeenCalled();
  });

  it.each(['OPEN', 'UNKNOWN'])('keeps undocumented SumUp state %s unconfirmed in status-check mode', async (status) => {
    const order = pendingOrder('order-sumup-unknown', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same' });
    const create = vi.fn();
    const result = await recovery.inspectPendingAssistedApplicationPayment({
      db: makeDb({ assisted_applications: { [order.orderId]: order } }),
      orderId: order.orderId,
      order,
      verifyPaymentStatus: true,
      retrieveSumUp: vi.fn(async () => ({ id: 'sumup-same', checkout_reference: order.orderId, amount: 1.99, currency: 'EUR', status })),
      createSumUp: create,
    } as any);

    expect(result.status).toBe('waiting_provider');
    expect(create).not.toHaveBeenCalled();
  });

  it('keeps FAILED terminal in the verified path and never creates a replacement checkout', async () => {
    const order = pendingOrder('order-sumup-failed', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same' });
    const create = vi.fn(async () => ({ id: 'sumup-replacement' }));
    const retrieveSumUp = vi.fn(async (checkoutId: string) => checkoutId === 'sumup-same'
      ? { id: checkoutId, checkout_reference: order.orderId, amount: 1.99, currency: 'EUR', status: 'FAILED' }
      : { id: checkoutId, checkout_reference: `${order.orderId}~sumup~2`, amount: 1.99, currency: 'EUR', status: 'PENDING' });
    const result = await recovery.inspectPendingAssistedApplicationPayment({
      db: makeDb({ assisted_applications: { [order.orderId]: order } }),
      orderId: order.orderId,
      order,
      verifyPaymentStatus: true,
      retrieveSumUp,
      createSumUp: create,
    } as any);

    expect(result).toEqual({ status: 'terminal', checkoutId: 'sumup-same', terminalStatus: 'FAILED' });
    expect(create).not.toHaveBeenCalled();
    expect(retrieveSumUp).toHaveBeenCalledOnce();

    const retriedOrder = pendingOrder('order-sumup-failed-retry', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same' });
    const retriedDb = makeDb({ assisted_applications: { [retriedOrder.orderId]: retriedOrder } });
    const retryLookup = vi.fn(async (checkoutId: string) => checkoutId === 'sumup-same'
      ? { id: checkoutId, checkout_reference: retriedOrder.orderId, amount: 1.99, currency: 'EUR', status: 'FAILED' }
      : { id: checkoutId, checkout_reference: `${retriedOrder.orderId}~sumup~2`, amount: 1.99, currency: 'EUR', status: 'PENDING' });
    const retryCreate = vi.fn(async () => ({ id: 'sumup-replacement' }));
    const retried = await recovery.inspectPendingAssistedApplicationPayment({
      db: retriedDb, orderId: retriedOrder.orderId, order: retriedOrder,
      verifyPaymentStatus: true, retryTerminalCheckout: true,
      retrieveSumUp: retryLookup, createSumUp: retryCreate,
    } as any);
    expect(retried).toEqual({ status: 'terminal', checkoutId: 'sumup-same', terminalStatus: 'FAILED' });
    expect(retryCreate).not.toHaveBeenCalled();
    expect(retryLookup).toHaveBeenCalledOnce();
    expect(retriedDb.store.assisted_applications[retriedOrder.orderId].sumupCheckoutId).toBe('sumup-same');
  });

  describe('a payment that SumUp refused, or that the candidate left half way', () => {
    const MINUTE = 60_000;
    const at = (minutesAgo: number) => new Date(NOW - minutesAgo * MINUTE).toISOString();
    const inspect = async (overrides: Row, checkout: Row) => {
      const order = pendingOrder('order-next-card', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same', ...overrides });
      const db = makeDb({ assisted_applications: { [order.orderId]: order } });
      const createSumUp = vi.fn();
      const result = await recovery.inspectPendingAssistedApplicationPayment({
        db, orderId: order.orderId, order, nowMs: NOW, verifyPaymentStatus: true, createSumUp,
        retrieveSumUp: vi.fn(async () => ({ id: 'sumup-same', checkout_reference: order.orderId, amount: 1.99, currency: 'EUR', ...checkout })),
      } as any);
      expect(createSumUp).not.toHaveBeenCalled();
      return { result, stored: db.store.assisted_applications[order.orderId] };
    };
    const mark = (minutesAgo: number) => ({
      paymentAttemptStartedAt: new Date(NOW - minutesAgo * MINUTE), paymentAttemptStartedCheckoutId: 'sumup-same',
    });
    const refused = (minutesAgo: number, id = 'txn-1') => ({ id, status: 'FAILED', timestamp: at(minutesAgo) });

    it.each([
      ['by a wallet, with no press recorded', {}, [refused(1)]],
      ['after our button, whose press it answers', mark(2), [refused(1)]],
      ['twice, the last one recorded by the webhook', { sumupTransactionId: 'txn-2' }, [refused(9), refused(1, 'txn-2')]],
    ])('offers the same checkout to the next card when it was refused %s', async (_label, overrides, transactions) => {
      const { result, stored } = await inspect({
        paymentStatus: 'failed', paymentFailureReason: 'payment_not_confirmed', checkoutSessionStatus: 'failed', ...overrides,
      }, { status: 'FAILED', transactions });
      expect(result).toEqual({ status: 'retryable', checkoutId: 'sumup-same', attemptEnded: true });
      expect(stored).toMatchObject({
        paymentStatus: 'pending', submissionStatus: 'awaiting_payment', checkoutSessionStatus: 'open', paymentFailureReason: null,
        paymentAttemptStartedAt: null, paymentAttemptStartedCheckoutId: null, sumupCheckoutId: 'sumup-same',
      });
    });

    it.each([
      ['a press made after the refusal has no answer yet', mark(1), [refused(5)]],
      ['a press recorded at an unreadable time', { ...mark(1), paymentAttemptStartedAt: '__server_timestamp__' }, [refused(0)]],
      ['another attempt is waiting for the bank', {}, [refused(5), { id: 'txn-2', status: 'PENDING', timestamp: at(1) }]],
      ['an attempt went through', {}, [refused(60), { id: 'txn-2', status: 'SUCCESSFUL', timestamp: at(50) }]],
      ['an attempt has a state SumUp does not document', {}, [refused(60), { id: 'txn-2', status: 'UNKNOWN', timestamp: at(50) }]],
      ['the recorded payment is not among those listed', { sumupTransactionId: 'txn-other' }, [refused(5)]],
    ])('keeps it closed when %s', async (_label, overrides, transactions) => {
      const { result, stored } = await inspect(overrides, { status: 'FAILED', transactions });
      expect(result).toEqual({ status: 'terminal', checkoutId: 'sumup-same', terminalStatus: 'FAILED' });
      expect(stored).toMatchObject(overrides);
    });

    it.each([
      ['a press without any payment', mark, () => []],
      ['a PayPal window left open', () => ({}), (minutes: number) => [{ id: 'txn-1', status: 'PENDING', timestamp: at(minutes) }]],
    ])('waits 15 minutes before it gives up on %s', async (_label, overrides, transactions) => {
      expect((await inspect(overrides(14), { status: 'PENDING', transactions: transactions(14) })).result).toEqual({ status: 'pending' });
      const { result, stored } = await inspect(overrides(15), { status: 'PENDING', transactions: transactions(15) });
      expect(result).toEqual({ status: 'retryable', checkoutId: 'sumup-same' });
      expect(stored.paymentAttemptStartedAt).toBeNull();
    });

    it('changes nothing else on an order whose fee failed, nor on one whose card was registered meanwhile', async () => {
      for (const paymentStatus of ['charge_failed', 'authorized']) {
        const { result, stored } = await inspect(
          { paymentOption: 'on_submission', paymentStatus, submissionStatus: 'submitted' },
          { status: 'FAILED', transactions: [refused(1)] },
        );
        expect(result).toMatchObject({ status: 'retryable' });
        expect(stored).toMatchObject({ paymentStatus, submissionStatus: 'submitted' });
      }
    });

    it('records the next press on the same checkout, which a status check then sees under way', async () => {
      const order = pendingOrder('order-second-press', {
        paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same', ...mark(3),
        paymentStatus: 'failed', paymentFailureReason: 'payment_not_confirmed',
      });
      const db = makeDb({ assisted_applications: { [order.orderId]: order } });
      mocks.retrieveSumUpCheckout.mockResolvedValue({
        id: 'sumup-same', checkout_reference: order.orderId, amount: 1.99, currency: 'EUR', status: 'FAILED', transactions: [refused(2)],
      });
      const ask = (body: Row) => recovery.handleResumeAssistedApplicationPayment({
        method: 'POST', body: { orderId: order.orderId, quotedPriceEurCents: 399, expectedCheckoutId: 'sumup-same', ...body },
      }, { db: db as any, postingClosed: mocks.postingClosedForOrder, nowMs: NOW } as any);

      expect(await ask({ verifyPaymentStatus: true })).toMatchObject({
        status: 200, body: { status: 'open', checkoutId: 'sumup-same', recoveryState: 'retryable', attemptEnded: true },
      });
      expect(await ask({ markPaymentAttemptStarted: true })).toMatchObject({ status: 200, body: { attemptRecorded: true } });
      expect(await ask({ markPaymentAttemptStarted: true })).toMatchObject({ status: 409, body: { error: 'payment_processing' } });
      expect(await ask({ verifyPaymentStatus: true })).toMatchObject({ status: 200, body: { status: 'terminal', terminalStatus: 'FAILED' } });
    });
  });

  it('keeps a PENDING checkout locked when the pre-submit marker commits during SumUp retrieval', async () => {
    const order = pendingOrder('order-sumup-marker-race', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same' });
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    let announceRetrieve!: () => void;
    let releaseRetrieve!: () => void;
    const retrieveStarted = new Promise<void>((resolve) => { announceRetrieve = resolve; });
    const retrieveGate = new Promise<void>((resolve) => { releaseRetrieve = resolve; });
    let count = 0;
    const retrieveSumUp = vi.fn(async (checkoutId: string) => {
      count += 1;
      if (count === 1) {
        announceRetrieve();
        await retrieveGate;
      }
      return { id: checkoutId, checkout_reference: order.orderId, amount: 1.99, currency: 'EUR', status: 'PENDING', transactions: [] };
    });
    const inspectPayment = (options: any) => recovery.inspectPendingAssistedApplicationPayment({
      ...options, retrieveSumUp,
    });

    const statusCheck = inspectPayment({ db, orderId: order.orderId, order, verifyPaymentStatus: true });
    await retrieveStarted;
    const marked = await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: {
        orderId: order.orderId, quotedPriceEurCents: 399,
        markPaymentAttemptStarted: true, expectedCheckoutId: 'sumup-same',
      },
    }, { db: db as any, postingClosed: mocks.postingClosedForOrder, inspectPayment });
    expect(marked).toMatchObject({ status: 200, body: { attemptRecorded: true, checkoutId: 'sumup-same' } });
    releaseRetrieve();

    expect(await statusCheck).toEqual({ status: 'pending' });
    expect(db.store.assisted_applications[order.orderId]).toMatchObject({
      paymentAttemptStartedCheckoutId: 'sumup-same', paymentAttemptStartedAt: expect.anything(),
    });
  });

  it('serializes simultaneous explicit retries after the same terminal checkout', async () => {
    const order = pendingOrder('order-sumup-terminal-race', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same' });
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    let announceCreate!: () => void;
    let releaseCreate!: () => void;
    const createStarted = new Promise<void>((resolve) => { announceCreate = resolve; });
    const createGate = new Promise<void>((resolve) => { releaseCreate = resolve; });
    const createSumUp = vi.fn(async () => {
      announceCreate();
      await createGate;
      return { id: 'sumup-replacement' };
    });
    const retrieveSumUp = vi.fn(async (checkoutId: string) => checkoutId === 'sumup-same'
      ? { id: checkoutId, checkout_reference: order.orderId, amount: 1.99, currency: 'EUR', status: 'EXPIRED' }
      : { id: checkoutId, checkout_reference: `${order.orderId}~sumup~2`, amount: 1.99, currency: 'EUR', status: 'PENDING' });
    const options = {
      db, orderId: order.orderId, order, nowMs: NOW, verifyPaymentStatus: true, retryTerminalCheckout: true,
      retrieveSumUp, createSumUp,
    };

    const first = recovery.inspectPendingAssistedApplicationPayment(options);
    await createStarted;
    const second = recovery.inspectPendingAssistedApplicationPayment(options);
    releaseCreate();
    const results = await Promise.all([first, second]);

    expect(createSumUp).toHaveBeenCalledOnce();
    expect(results.filter((result) => result.status === 'renewed')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'in_progress')).toHaveLength(1);
    expect(db.store.assisted_applications[order.orderId].checkoutAttempt).toBe(2);
  });

  it.each([
    ['reference', { checkout_reference: 'another-order~sumup~2' }],
    ['amount', { amount: 1.98 }],
    ['currency', { currency: 'CHF' }],
    ['status', { status: 'FAILED' }],
  ])('does not publish a replacement checkout whose %s mismatches', async (_label, patch) => {
    const order = pendingOrder('order-sumup-replacement-mismatch', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same' });
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    const result = await recovery.inspectPendingAssistedApplicationPayment({
      db,
      orderId: order.orderId,
      order,
      verifyPaymentStatus: true,
      retryTerminalCheckout: true,
      retrieveSumUp: vi.fn(async (checkoutId: string) => checkoutId === 'sumup-same'
        ? { id: checkoutId, checkout_reference: order.orderId, amount: 1.99, currency: 'EUR', status: 'EXPIRED' }
        : { id: checkoutId, checkout_reference: `${order.orderId}~sumup~2`, amount: 1.99, currency: 'EUR', status: 'PENDING', ...patch }),
      createSumUp: vi.fn(async () => ({ id: 'sumup-replacement' })),
    } as any);

    expect(result).toMatchObject({ status: 'error' });
    expect(db.store.assisted_applications[order.orderId].sumupCheckoutId).toBe('sumup-same');
  });

  it.each([
    ['checkout ID', { id: 'sumup-other' }],
    ['order reference', { checkout_reference: 'another-order' }],
    ['amount', { amount: 1.98 }],
    ['currency', { currency: 'CHF' }],
  ])('does not make a FAILED checkout retryable when its %s mismatches', async (_label, patch) => {
    const order = pendingOrder('order-sumup-mismatch', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same' });
    const create = vi.fn();
    const result = await recovery.inspectPendingAssistedApplicationPayment({
      db: makeDb({ assisted_applications: { [order.orderId]: order } }),
      orderId: order.orderId,
      order,
      verifyPaymentStatus: true,
      retrieveSumUp: vi.fn(async () => ({
        id: 'sumup-same', checkout_reference: order.orderId, amount: 1.99, currency: 'EUR', status: 'FAILED', ...patch,
      })),
      createSumUp: create,
    } as any);

    expect(result).toEqual({ status: 'error', reason: 'sumup_checkout_mismatch' });
    expect(create).not.toHaveBeenCalled();
  });

  it('reports confirmed SumUp expiry without renewal and preserves explicit retry and legacy behavior', async () => {
    const order = pendingOrder('order-sumup-expired-resume', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-old' });
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    const inspectPayment = vi.fn(async ({ retryTerminalCheckout }: { retryTerminalCheckout?: boolean }) => (
      retryTerminalCheckout
        ? { status: 'renewed' as const, checkoutId: 'sumup-new' }
        : { status: 'terminal' as const, checkoutId: 'sumup-old', terminalStatus: 'EXPIRED' as const }
    ));

    const verified = await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: { orderId: order.orderId, verifyPaymentStatus: true },
    }, { db: db as any, postingClosed: mocks.postingClosedForOrder, inspectPayment });
    expect(verified).toEqual({ status: 200, body: {
      ok: true, status: 'terminal', paymentProvider: 'sumup', orderId: order.orderId,
      checkoutId: 'sumup-old', recoveryState: 'terminal', terminalStatus: 'EXPIRED',
    } });

    const retried = await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: {
        orderId: order.orderId, verifyPaymentStatus: true, retryTerminalCheckout: true, expectedCheckoutId: 'sumup-old',
      },
    }, { db: db as any, postingClosed: mocks.postingClosedForOrder, inspectPayment });
    expect(retried).toEqual({ status: 200, body: {
      ok: true, status: 'open', paymentProvider: 'sumup', orderId: order.orderId,
      checkoutId: 'sumup-new', amountCents: 199, recoveryState: 'retryable',
    } });
    expect(inspectPayment).toHaveBeenLastCalledWith(expect.objectContaining({
      verifyPaymentStatus: true, retryTerminalCheckout: true,
    }));

    const unverified = await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: { orderId: order.orderId },
    }, { db: db as any, postingClosed: mocks.postingClosedForOrder, inspectPayment: vi.fn(async () => ({ status: 'open' })) });
    expect(unverified).toMatchObject({ status: 200, body: { status: 'open', checkoutId: 'sumup-old' } });
    expect(unverified.body).not.toHaveProperty('recoveryState');
  });

  it.each(['open', 'renewed'])('does not let a status check consume legacy inspector state %s', async (status) => {
    const order = pendingOrder('order-sumup-old-inspector', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same' });
    const result = await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: { orderId: order.orderId, verifyPaymentStatus: true },
    }, {
      db: makeDb({ assisted_applications: { [order.orderId]: order } }) as any,
      postingClosed: mocks.postingClosedForOrder,
      inspectPayment: vi.fn(async () => ({ status, checkoutId: 'legacy-replacement' })),
    });

    expect(result).toEqual({ status: 409, body: { ok: false, error: 'payment_processing' } });
  });

  it('requires the exact checkout ID before an explicit terminal retry', async () => {
    const order = pendingOrder('order-sumup-terminal-retry-id', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same' });
    const inspectPayment = vi.fn();
    const result = await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: {
        orderId: order.orderId, verifyPaymentStatus: true, retryTerminalCheckout: true, expectedCheckoutId: 'sumup-other',
      },
    }, {
      db: makeDb({ assisted_applications: { [order.orderId]: order } }) as any,
      postingClosed: mocks.postingClosedForOrder,
      inspectPayment,
    });

    expect(result).toEqual({ status: 409, body: { ok: false, error: 'payment_processing' } });
    expect(inspectPayment).not.toHaveBeenCalled();
  });

  it('returns a marked pending result to a status-check caller without opening another checkout', async () => {
    const order = pendingOrder('order-sumup-pending-endpoint', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same' });
    const inspectPayment = vi.fn(async ({ verifyPaymentStatus }: { verifyPaymentStatus?: boolean }) => (
      verifyPaymentStatus ? { status: 'pending' as const } : { status: 'open' as const }
    ));
    const result = await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: { orderId: order.orderId, verifyPaymentStatus: true },
    }, {
      db: makeDb({ assisted_applications: { [order.orderId]: order } }) as any,
      postingClosed: mocks.postingClosedForOrder,
      inspectPayment,
    });

    expect(result).toEqual({ status: 200, body: {
      ok: true, status: 'pending', paymentProvider: 'sumup', orderId: order.orderId, recoveryState: 'pending',
    } });
    expect(inspectPayment).toHaveBeenCalledWith(expect.objectContaining({ verifyPaymentStatus: true }));
  });

  it('records the exact SumUp checkout before submit and rejects a duplicate pre-submit marker', async () => {
    const order = pendingOrder('order-attempt-marker', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same' });
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    const inspectPayment = vi.fn(async () => ({ status: 'retryable' as const, checkoutId: 'sumup-same' }));
    const req = {
      method: 'POST',
      body: {
        orderId: order.orderId, quotedPriceEurCents: 399,
        markPaymentAttemptStarted: true, expectedCheckoutId: 'sumup-same',
      },
    };

    const first = await recovery.handleResumeAssistedApplicationPayment(req, {
      db: db as any, postingClosed: mocks.postingClosedForOrder, inspectPayment,
    });
    expect(first).toEqual({ status: 200, body: {
      ok: true, orderId: order.orderId, checkoutId: 'sumup-same', attemptRecorded: true,
    } });
    expect(db.store.assisted_applications[order.orderId]).toMatchObject({
      paymentAttemptStartedCheckoutId: 'sumup-same', paymentAttemptStartedAt: expect.anything(),
    });

    const duplicate = await recovery.handleResumeAssistedApplicationPayment(req, {
      db: db as any, postingClosed: mocks.postingClosedForOrder, inspectPayment,
    });
    expect(duplicate).toEqual({ status: 409, body: { ok: false, error: 'payment_processing' } });
    expect(inspectPayment).toHaveBeenCalledTimes(2);
  });

  it('serializes simultaneous payment pre-submit marker acquisitions', async () => {
    const order = pendingOrder('order-attempt-marker-race', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same' });
    const baseDb = makeDb({ assisted_applications: { [order.orderId]: order } });
    let transactionTail = Promise.resolve();
    const db = {
      collection: (name: string) => baseDb.collection(name),
      runTransaction: (callback: (transaction: any) => Promise<unknown>) => {
        const result = transactionTail.then(() => baseDb.runTransaction(callback));
        transactionTail = result.then(() => undefined, () => undefined);
        return result;
      },
      store: baseDb.store,
    };
    const inspectPayment = vi.fn(async () => ({ status: 'retryable' as const, checkoutId: 'sumup-same' }));
    const req = {
      method: 'POST', body: {
        orderId: order.orderId, quotedPriceEurCents: 399,
        markPaymentAttemptStarted: true, expectedCheckoutId: 'sumup-same',
      },
    };
    const options = { db: db as any, postingClosed: mocks.postingClosedForOrder, inspectPayment };

    const results = await Promise.all([
      recovery.handleResumeAssistedApplicationPayment(req, options),
      recovery.handleResumeAssistedApplicationPayment(req, options),
    ]);

    expect(results.filter((result) => result.status === 200)).toHaveLength(1);
    expect(results.filter((result) => result.status === 409)).toHaveLength(1);
    expect(inspectPayment).toHaveBeenCalledTimes(2);
  });

  it('returns paid only after the server inspector confirms the active SumUp order', async () => {
    const order = pendingOrder('order-sumup-paid-endpoint', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same' });
    const inspectPayment = vi.fn(async ({ orderId, verifyPaymentStatus }: { orderId: string; verifyPaymentStatus?: boolean }) => (
      orderId === order.orderId && verifyPaymentStatus ? { status: 'paid' as const } : { status: 'waiting_provider' as const }
    ));
    const result = await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: { orderId: order.orderId, verifyPaymentStatus: true },
    }, {
      db: makeDb({ assisted_applications: { [order.orderId]: order } }) as any,
      postingClosed: mocks.postingClosedForOrder,
      inspectPayment,
    });

    expect(result).toMatchObject({ status: 200, body: { ok: true, status: 'paid', orderId: order.orderId } });
    expect(inspectPayment).toHaveBeenCalledWith(expect.objectContaining({
      orderId: order.orderId, verifyPaymentStatus: true,
    }));
  });

  it.each(['open', 'renewed'])('returns a client-compatible SumUp checkout for %s recovery', async (status) => {
    const order = pendingOrder('order-resume', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-existing' });
    const result = await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: { orderId: order.orderId },
    }, {
      db: makeDb({ assisted_applications: { [order.orderId]: order } }),
      postingClosed: mocks.postingClosedForOrder,
      inspectPayment: vi.fn(async () => ({ status, checkoutId: 'sumup-renewed' })),
    });
    expect(result).toEqual({ status: 200, body: {
      ok: true, status: 'open', paymentProvider: 'sumup', orderId: order.orderId,
      checkoutId: status === 'open' ? 'sumup-existing' : 'sumup-renewed', amountCents: 199,
    } });
  });

  it.each(['open', 'renewed'])('returns a client-compatible Stripe URL for %s recovery', async (status) => {
    const order = pendingOrder('order-resume');
    const result = await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: { orderId: order.orderId },
    }, {
      db: makeDb({ assisted_applications: { [order.orderId]: order } }),
      postingClosed: mocks.postingClosedForOrder,
      inspectPayment: vi.fn(async () => ({ status, session: { url: 'https://checkout.stripe.com/test/' } })),
    });
    expect(result).toEqual({ status: 200, body: {
      ok: true, status: 'open', paymentProvider: 'stripe', orderId: order.orderId,
      url: 'https://checkout.stripe.com/test/', amountCents: 199,
    } });
  });

  it('waits for an asynchronous completed Stripe checkout even after its original expiry', async () => {
    const order = pendingOrder('stripe-delayed-processing');
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    const create = vi.fn();
    const result = await recovery.inspectPendingAssistedApplicationPayment({ db, orderId: order.orderId, order, nowMs: NOW,
      stripe: { checkout: { sessions: { create, retrieve: vi.fn(async () => ({
        id: order.stripeCheckoutSessionId, status: 'complete', payment_status: 'unpaid', amount_total: 199,
        currency: 'eur', expires_at: Math.floor(NOW / 1000) - 60,
      })) } } },
    });
    expect(result).toEqual({ status: 'waiting_provider', reason: 'stripe_payment_processing' });
    expect(create).not.toHaveBeenCalled();
    expect(db.store.assisted_applications[order.orderId].checkoutAttempt).toBeUndefined();
  });

  it('renews a completed Stripe checkout after a confirmed asynchronous failure and expiry', async () => {
    const order = pendingOrder('stripe-delayed-failed', {
      paymentStatus: 'failed', paymentFailureReason: 'payment_not_confirmed',
    });
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    const create = vi.fn(async () => ({ id: 'cs-delayed-replacement', url: 'https://checkout.stripe.com/replacement', expires_at: Math.floor(NOW / 1000) + 3600 }));
    const result = await recovery.inspectPendingAssistedApplicationPayment({ db, orderId: order.orderId, order, nowMs: NOW,
      stripe: { checkout: { sessions: { create, retrieve: vi.fn(async () => ({
        id: order.stripeCheckoutSessionId, status: 'complete', payment_status: 'unpaid', amount_total: 199,
        currency: 'eur', expires_at: Math.floor(NOW / 1000) - 60,
      })) } } },
    });
    expect(result).toMatchObject({ status: 'renewed', session: { id: 'cs-delayed-replacement' } });
    expect(create).toHaveBeenCalledOnce();
    expect(db.store.assisted_applications[order.orderId]).toMatchObject({ paymentStatus: 'pending', checkoutAttempt: 2 });
  });

  it('does not renew an expired paid Stripe checkout with an unverified amount', async () => {
    const order = pendingOrder('stripe-paid-mismatch', {
      paymentStatus: 'failed', paymentFailureReason: 'payment_not_confirmed',
    });
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    const create = vi.fn();
    const result = await recovery.inspectPendingAssistedApplicationPayment({ db, orderId: order.orderId, order, nowMs: NOW,
      stripe: { checkout: { sessions: { create, retrieve: vi.fn(async () => ({
        id: order.stripeCheckoutSessionId, status: 'complete', payment_status: 'paid', amount_total: 99,
        currency: 'eur', expires_at: Math.floor(NOW / 1000) - 60,
      })) } } },
    });
    expect(result).toEqual({ status: 'waiting_provider', reason: 'stripe_paid_checkout_mismatch' });
    expect(create).not.toHaveBeenCalled();
    expect(db.store.assisted_applications[order.orderId].checkoutAttempt).toBeUndefined();
  });

  it('keeps legacy Stripe orders without an explicit provider recoverable', async () => {
    const order = pendingOrder('stripe-legacy-publish');
    delete order.paymentProvider;
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    const stripe = { checkout: { sessions: {
      retrieve: vi.fn(async () => ({ id: order.stripeCheckoutSessionId, status: 'expired', expires_at: 1 })),
      create: vi.fn(async () => ({ id: 'legacy-replacement', url: 'https://checkout.stripe.com/legacy-replacement', expires_at: Math.floor(NOW / 1000) + 3600 })),
    } } };
    expect(await recovery.inspectPendingAssistedApplicationPayment({ db, orderId: order.orderId, order, nowMs: NOW, stripe }))
      .toMatchObject({ status: 'renewed', session: { id: 'legacy-replacement' } });
    expect(db.store.assisted_applications[order.orderId]).toMatchObject({ paymentProvider: 'stripe', stripeCheckoutSessionId: 'legacy-replacement', checkoutSessionStatus: 'open' });
  });

  it.each(['paid', 'refunded', 'replacement'])('preserves a concurrent %s while publishing a renewed Stripe checkout', async (state) => {
    const order = pendingOrder('stripe-publish-race');
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    const retrieve = vi.fn(async () => ({ id: order.stripeCheckoutSessionId, status: 'expired', expires_at: 1 }));
    const create = vi.fn(async () => {
      const current = db.store.assisted_applications[order.orderId];
      if (state === 'replacement') { current.checkoutAttempt = 3; current.stripeCheckoutSessionId = 'newer-checkout'; }
      else current.paymentStatus = state;
      return { id: 'stale-result', url: 'https://checkout.stripe.com/stale-result', expires_at: Math.floor(NOW / 1000) + 3600 };
    });
    const result = await recovery.inspectPendingAssistedApplicationPayment({ db, orderId: order.orderId, order, nowMs: NOW,
      stripe: { checkout: { sessions: { retrieve, create } } },
    });
    expect(result.status).toBe(state === 'paid' ? 'paid' : state === 'refunded' ? 'waiting_provider' : 'in_progress');
    expect(result).not.toHaveProperty('session');
    expect(db.store.assisted_applications[order.orderId].stripeCheckoutSessionId).toBe(state === 'replacement' ? 'newer-checkout' : order.stripeCheckoutSessionId);
    expect(db.store.assisted_applications[order.orderId].paymentStatus).toBe(state === 'replacement' ? 'pending' : state);
  });

  it('does not replace a checkout already renewed by another request using the old snapshot', async () => {
    const order = pendingOrder('order-concurrent', { paymentProvider: 'sumup', sumupCheckoutId: 'old' });
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    const retrieveSumUp = vi.fn(async (checkoutId: string) => checkoutId === 'old'
      ? { id: checkoutId, checkout_reference: order.orderId, amount: 1.99, currency: 'EUR', status: 'EXPIRED' }
      : { id: checkoutId, checkout_reference: `${order.orderId}~sumup~2`, amount: 1.99, currency: 'EUR', status: 'PENDING' });
    const options = { db, orderId: order.orderId, order, retrieveSumUp, nowMs: NOW };
    expect(await recovery.inspectPendingAssistedApplicationPayment(options)).toMatchObject({ status: 'renewed' });
    expect(await recovery.inspectPendingAssistedApplicationPayment(options)).toEqual({ status: 'in_progress' });
    expect(mocks.createSumUpAssistedApplicationCheckout).toHaveBeenCalledOnce();
    expect(db.store.assisted_applications[order.orderId].checkoutAttempt).toBe(2);
  });

  it.each(['paid', 'refunded'])('does not overwrite %s while publishing a renewed checkout', async (paymentStatus) => {
    const order = pendingOrder('order-state-race', { paymentProvider: 'sumup', sumupCheckoutId: 'old' });
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    const result = await recovery.inspectPendingAssistedApplicationPayment({ db, orderId: order.orderId, order, nowMs: NOW,
      retrieveSumUp: vi.fn(async (checkoutId: string) => checkoutId === 'old'
        ? { id: checkoutId, checkout_reference: order.orderId, amount: 1.99, currency: 'EUR', status: 'EXPIRED' }
        : { id: checkoutId, checkout_reference: `${order.orderId}~sumup~2`, amount: 1.99, currency: 'EUR', status: 'PENDING' }),
      createSumUp: vi.fn(async () => {
        db.store.assisted_applications[order.orderId].paymentStatus = paymentStatus;
        return { id: 'new-unpublished' };
      }),
    });
    expect(result.status).toBe(paymentStatus === 'paid' ? 'paid' : 'waiting_provider');
    expect(db.store.assisted_applications[order.orderId]).toMatchObject({ paymentStatus, sumupCheckoutId: 'old' });
  });

  it('restores a failed ledger for the same retryable provider checkout without minting another session', async () => {
    const order = pendingOrder('order-failed', { paymentProvider: 'sumup', sumupCheckoutId: 'same', paymentStatus: 'failed', paymentFailureReason: 'payment_not_confirmed' });
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    expect(await recovery.inspectPendingAssistedApplicationPayment({ db, orderId: order.orderId, order,
      retrieveSumUp: vi.fn(async () => ({ id: 'same', checkout_reference: order.orderId, status: 'FAILED' })),
    })).toEqual({ status: 'open' });
    expect(db.store.assisted_applications[order.orderId]).toMatchObject({ paymentStatus: 'pending', paymentFailureReason: null, sumupCheckoutId: 'same' });
    expect(mocks.createSumUpAssistedApplicationCheckout).not.toHaveBeenCalled();
  });

  it.each(['PENDING', 'FAILED'])('reuses the current renewed checkout when its provider state is %s', async (status) => {
    const order = pendingOrder('order-retry', { paymentProvider: 'sumup', sumupCheckoutId: 'current', checkoutAttempt: 2 });
    const result = await recovery.inspectPendingAssistedApplicationPayment({
      db: makeDb({ assisted_applications: { [order.orderId]: order } }), orderId: order.orderId, order,
      retrieveSumUp: vi.fn(async () => ({ id: 'current', checkout_reference: 'order-retry~sumup~2', status })),
    });
    expect(result).toEqual({ status: 'open' });
    expect(mocks.createSumUpAssistedApplicationCheckout).not.toHaveBeenCalled();
  });

  it('does not treat a card-registered or failed-charge order as an abandoned cart (no reminders)', () => {
    for (const paymentStatus of ['authorized', 'charge_failed']) {
      const order = pendingOrder('order-later', { paymentProvider: 'sumup', sumupCheckoutId: 'old', paymentOption: 'on_submission', paymentStatus, submissionStatus: 'submitted' });
      expect(recovery.groupPendingPaymentOrders([order])).toEqual([]);
    }
    expect(recovery.groupPendingPaymentOrders([pendingOrder('order-cart')])).toHaveLength(1);
  });

  it('lets the candidate pay the 5.99 € checkout of a failed charge, resumed without resetting the order', async () => {
    const order = pendingOrder('order-failed-charge', {
      paymentProvider: 'sumup', sumupCheckoutId: 'fallback-1', paymentOption: 'on_submission', paymentStatus: 'charge_failed', submissionStatus: 'submitted',
    });
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    const result = await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: { orderId: order.orderId },
    }, { db, postingClosed: mocks.postingClosedForOrder, inspectPayment: vi.fn(async () => ({ status: 'open' })) });
    expect(result).toEqual({ status: 200, body: { ok: true, status: 'open', paymentProvider: 'sumup', orderId: order.orderId, checkoutId: 'fallback-1', amountCents: 199 } });
    // A FAILED attempt on that checkout is offered again as it is, and the order stays a failed charge.
    expect(await recovery.inspectPendingAssistedApplicationPayment({ db, orderId: order.orderId, order,
      retrieveSumUp: vi.fn(async () => ({ id: 'fallback-1', checkout_reference: `${order.orderId}~sumup~2`, status: 'FAILED' })),
    })).toEqual({ status: 'open' });
    expect(db.store.assisted_applications[order.orderId]).toMatchObject({ paymentStatus: 'charge_failed', submissionStatus: 'submitted' });
  });

  it.each([
    ['a 2,99 € order, resumed by the new page', 299, 399, 299],
    ['a 2,99 € order, resumed by a page that sends no price', 299, undefined, 299],
    ['a 3,99 € order, resumed by the new page', 399, 399, 399],
  ])('returns the amount of the order: %s', async (_label, expectedAmountCents, quotedPriceEurCents, amountCents) => {
    const order = pendingOrder('order-price', { paymentProvider: 'sumup', sumupCheckoutId: 'open-1', expectedAmountCents });
    const result = await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: { orderId: order.orderId, quotedPriceEurCents },
    }, { db: makeDb({ assisted_applications: { [order.orderId]: order } }), postingClosed: mocks.postingClosedForOrder,
      inspectPayment: vi.fn(async () => ({ status: 'open' })) });
    expect(result).toMatchObject({ status: 200, body: { ok: true, checkoutId: 'open-1', amountCents } });
  });

  it.each([undefined, 299])('gives a page showing 2,99 € (%s) no payment form for a 3,99 € order', async (quotedPriceEurCents) => {
    const order = pendingOrder('order-dear', { paymentProvider: 'sumup', sumupCheckoutId: 'open-1', expectedAmountCents: 399 });
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    const before = structuredClone(db.store);
    const result = await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: { orderId: order.orderId, quotedPriceEurCents },
    }, { db, postingClosed: mocks.postingClosedForOrder, inspectPayment: vi.fn(async () => ({ status: 'open' })) });
    expect(result).toEqual({ status: 409, body: { ok: false, error: 'assisted_application_price_changed' } });
    expect(db.store).toEqual(before);
    // A payment already made is still reconciled for that page.
    expect(await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: { orderId: order.orderId, quotedPriceEurCents },
    }, { db, postingClosed: mocks.postingClosedForOrder, inspectPayment: vi.fn(async () => ({ status: 'paid' })) }))
      .toMatchObject({ status: 200, body: { ok: true, status: 'paid', orderId: order.orderId } });
  });

  it.each([199, 'abc', 399.5])('refuses a resume quoting %j', async (quotedPriceEurCents) => {
    const inspectPayment = vi.fn();
    const result = await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: { orderId: 'order-resume', quotedPriceEurCents },
    }, { db: makeDb({ assisted_applications: { 'order-resume': pendingOrder('order-resume') } }),
      postingClosed: mocks.postingClosedForOrder, inspectPayment });
    expect(result).toEqual({ status: 400, body: { ok: false, error: 'invalid_quoted_price' } });
    expect(inspectPayment).not.toHaveBeenCalled();
  });

  describe('an ad the employer closed is not paid', () => {
    const closedAnswer = { status: 409, body: { ok: false, error: 'job_unavailable' } };
    const resume = (body: Row, inspectPayment: any, overrides: Row = {}) => {
      const order = pendingOrder('order-closed-ad', { paymentProvider: 'sumup', sumupCheckoutId: 'sumup-same', ...overrides });
      const db = makeDb({ assisted_applications: { [order.orderId]: order } });
      const before = structuredClone(db.store);
      const answer = recovery.handleResumeAssistedApplicationPayment({
        method: 'POST', body: { orderId: order.orderId, quotedPriceEurCents: 399, ...body },
      }, { db: db as any, inspectPayment });
      return { answer, untouched: () => expect(db.store).toEqual(before) };
    };
    beforeEach(() => mocks.postingClosedForSale.mockResolvedValue(true));

    it('before anything can open a checkout: the plain resume and the retry of an expired one', async () => {
      const inspectPayment = vi.fn(async () => ({ status: 'renewed', checkoutId: 'sumup-new' }));
      for (const body of [{}, { verifyPaymentStatus: true, retryTerminalCheckout: true, expectedCheckoutId: 'sumup-same' }]) {
        const { answer, untouched } = resume(body, inspectPayment);
        expect(await answer).toEqual(closedAnswer);
        untouched();
      }
      expect(inspectPayment).not.toHaveBeenCalled();
      expect(mocks.postingClosedForSale).toHaveBeenLastCalledWith(
        expect.objectContaining({ orderId: 'order-closed-ad' }), { entry: 'resume' },
      );
    });

    it('before the tap on «Paga» is recorded', async () => {
      const { answer, untouched } = resume(
        { markPaymentAttemptStarted: true, expectedCheckoutId: 'sumup-same' },
        vi.fn(async () => ({ status: 'retryable', checkoutId: 'sumup-same' })),
      );
      expect(await answer).toEqual(closedAnswer);
      untouched();
    });

    it('when a status check would put the form back', async () => {
      const inspectPayment = vi.fn(async () => ({ status: 'retryable', checkoutId: 'sumup-same' }));
      expect(await resume({ verifyPaymentStatus: true }, inspectPayment).answer).toEqual(closedAnswer);
    });

    it.each([
      ['paid', { status: 'paid' }, { status: 'paid' }],
      ['under way', { status: 'pending' }, { status: 'pending', recoveryState: 'pending' }],
      ['failed at the provider', { status: 'terminal', checkoutId: 'sumup-same', terminalStatus: 'FAILED' }, { status: 'terminal' }],
      // Its replacement asks about the ad (above).
      ['never made on an expired checkout', { status: 'terminal', checkoutId: 'sumup-same', terminalStatus: 'EXPIRED' }, { terminalStatus: 'EXPIRED' }],
    ])('but a status check answers for a payment %s', async (_label, inspected, body) => {
      expect(await resume({ verifyPaymentStatus: true }, vi.fn(async () => inspected)).answer).toMatchObject({ status: 200, body });
    });

    it('and an order already paid does not look at the ad', async () => {
      const inspectPayment = vi.fn();
      expect(await resume({}, inspectPayment, { paymentStatus: 'paid' }).answer).toMatchObject({ status: 200, body: { status: 'paid' } });
      expect(mocks.postingClosedForSale).not.toHaveBeenCalled();
      expect(inspectPayment).not.toHaveBeenCalled();
    });
  });

  it('does not resume an order for a different Firebase user', async () => {
    const order = pendingOrder('order-for-someone-else', { userId: 'other-user' });
    const db = makeDb({ assisted_applications: { [order.orderId]: order } });
    const result = await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST',
      body: { orderId: order.orderId },
    }, { db, postingClosed: mocks.postingClosedForOrder });

    expect(result).toEqual({ status: 403, body: { ok: false, error: 'forbidden' } });
  });
});

// The offer opens its own SumUp checkout: a pending order alone is not a candidate who chose to pay.
describe('payment reminders only after a payment attempt or an explicit choice', () => {
  let checkouts: Record<string, Row>;

  function sumUpOrder(orderId: string, overrides: Row = {}, checkout: Row = {}): Row {
    checkouts[`sumup-${orderId}`] = {
      id: `sumup-${orderId}`, checkout_reference: orderId, status: 'PENDING', transactions: [], ...checkout,
    };
    return pendingOrder(orderId, {
      paymentProvider: 'sumup', stripeCheckoutSessionId: null, sumupCheckoutId: `sumup-${orderId}`, ...overrides,
    });
  }

  const sweep = (db: ReturnType<typeof makeDb>, nowMs = NOW) => recovery.runAssistedApplicationPaymentRecoverySweep({
    db, nowMs, postingClosed: mocks.postingClosedForOrder,
  });
  const emailedOrderIds = () => mocks.sendPendingPaymentDigest.mock.calls
    .map((call) => call[0].orders.map((order: Row) => order.orderId));
  const stateFor = (db: ReturnType<typeof makeDb>) => recovery.paymentRecoveryStateRefFor(db, 'user-1').get();

  beforeEach(() => {
    checkouts = {};
    mocks.retrieveSumUpCheckout.mockImplementation(async (id: string) => checkouts[id]);
  });

  it.each(['auto', undefined])('neither emails nor renews an untouched checkout when the choice is %s', async (checkoutInitiation) => {
    const db = makeDb({ assisted_applications: {
      open: sumUpOrder('open', { checkoutInitiation }),
      expired: sumUpOrder('expired', { checkoutInitiation }, { status: 'EXPIRED' }),
    } });
    const summary = await sweep(db);

    expect(summary).toMatchObject({ sent: 0, regenerated: 0, noAttempt: 2, errors: 0 });
    expect(mocks.sendPendingPaymentDigest).not.toHaveBeenCalled();
    expect(mocks.createSumUpAssistedApplicationCheckout).not.toHaveBeenCalled();
    expect((await stateFor(db)).exists).toBe(false);
    expect(db.store.assisted_applications.expired).toMatchObject({ paymentStatus: 'pending', sumupCheckoutId: 'sumup-expired' });
  });

  it.each([
    ['FAILED', 'FAILED'],
    // A 3-D Secure or wallet step left half way: the checkout stays PENDING with a PENDING transaction.
    ['PENDING', 'PENDING'],
  ])('emails an automatic order whose %s checkout lists a %s attempt', async (status, transaction) => {
    const db = makeDb({ assisted_applications: {
      tried: sumUpOrder('tried', { checkoutInitiation: 'auto' }, { status, transactions: [{ status: transaction }] }),
    } });

    expect(await sweep(db)).toMatchObject({ sent: 1 });
    expect(emailedOrderIds()).toEqual([['tried']]);
    expect(db.store.assisted_applications.tried.paymentAttemptSeenAt).toEqual(new Date(NOW));
  });

  it('emails an explicit order abandoned before any attempt', async () => {
    const db = makeDb({ assisted_applications: { chosen: sumUpOrder('chosen', { checkoutInitiation: 'explicit' }) } });

    expect(await sweep(db)).toMatchObject({ sent: 1 });
    expect(emailedOrderIds()).toEqual([['chosen']]);
    expect(db.store.assisted_applications.chosen).not.toHaveProperty('paymentAttemptChecks');
  });

  it('promotes an automatic order SumUp reports paid, without a reminder', async () => {
    const db = makeDb({ assisted_applications: {
      paid: sumUpOrder('paid', { checkoutInitiation: 'auto' }, { status: 'PAID' }),
    } });

    expect(await sweep(db)).toMatchObject({ promoted: 1, sent: 0 });
    expect(mocks.applyAssistedApplicationSumUpCheckout).toHaveBeenCalledOnce();
    expect(mocks.sendPendingPaymentDigest).not.toHaveBeenCalled();
  });

  it('emails only the explicit order of a user who also has an automatic one', async () => {
    const db = makeDb({ assisted_applications: {
      auto: sumUpOrder('auto', { checkoutInitiation: 'auto' }),
      chosen: sumUpOrder('chosen', { checkoutInitiation: 'explicit' }),
    } });

    expect(await sweep(db)).toMatchObject({ sent: 1, noAttempt: 1 });
    expect(emailedOrderIds()).toEqual([['chosen']]);
    expect((await stateFor(db)).data()?.orders).not.toHaveProperty('auto');
  });

  it.each(['throws', 'mismatch', 'invalid_job'])('an unproven order that %s does not hold back the explicit one', async (failure) => {
    const db = makeDb({ assisted_applications: {
      auto: sumUpOrder('auto', failure === 'invalid_job' ? { jobUrl: 'not-a-url' } : {},
        failure === 'mismatch' ? { checkout_reference: 'someone-else' } : {}),
      chosen: sumUpOrder('chosen', { checkoutInitiation: 'explicit' }),
    } });
    if (failure === 'throws') {
      mocks.retrieveSumUpCheckout.mockImplementation(async (id: string) => {
        if (id === 'sumup-auto') throw new Error('sumup_api_request_failed');
        return checkouts[id];
      });
    }

    expect(await sweep(db)).toMatchObject({ sent: 1 });
    expect(emailedOrderIds()).toEqual([['chosen']]);
  });

  it('sends no second reminder for an automatic order that already received one', async () => {
    const db = makeDb({ assisted_applications: {
      reminded: sumUpOrder('reminded', { createdAt: new Date(NOW - 80 * HOUR) }),
    } });
    await recovery.paymentRecoveryStateRefFor(db, 'user-1').set({
      orders: { reminded: { reminderCount: 1, lastSentAt: new Date(NOW - 49 * HOUR) } },
    });

    expect(await sweep(db)).toMatchObject({ sent: 0, followups: 0, noAttempt: 1 });
    expect(mocks.sendPendingPaymentDigest).not.toHaveBeenCalled();
    expect((await stateFor(db)).data()?.orders.reminded.reminderCount).toBe(1);
  });

  it('asks SumUp about an unproven order once a day for a week, not every hour', async () => {
    const db = makeDb({ assisted_applications: { auto: sumUpOrder('auto', { checkoutInitiation: 'auto' }) } });
    const askedAt: number[] = [];
    for (let hour = 0; hour < 14 * 24; hour += 1) {
      mocks.retrieveSumUpCheckout.mockClear();
      await sweep(db, NOW + hour * HOUR);
      if (mocks.retrieveSumUpCheckout.mock.calls.length) askedAt.push(hour);
    }

    expect(askedAt).toEqual([0, 24, 48, 72, 96, 120, 144]);
    expect(db.store.assisted_applications.auto.paymentAttemptChecks).toBe(7);
    expect(mocks.sendPendingPaymentDigest).not.toHaveBeenCalled();
  });

  it('reminds once about a payment left halfway days after the order was opened', async () => {
    const db = makeDb({ assisted_applications: { auto: sumUpOrder('auto', { checkoutInitiation: 'auto' }) } });
    const sentAt: number[] = [];
    for (let hour = 0; hour < 72; hour += 1) {
      if (hour === 30) checkouts['sumup-auto'].transactions = [{ status: 'PENDING' }];
      const summary = await sweep(db, NOW + hour * HOUR);
      if (summary.sent) sentAt.push(hour);
    }

    expect(sentAt).toEqual([48]);
  });

  it('keeps the proof of an attempt when the expired checkout is renewed', async () => {
    const db = makeDb({ assisted_applications: {
      tried: sumUpOrder('tried', { checkoutInitiation: 'auto' }, { status: 'EXPIRED', transactions: [{ status: 'FAILED' }] }),
    } });
    checkouts['sumup-new'] = { id: 'sumup-new', checkout_reference: 'tried~sumup~2', amount: 1.99, currency: 'EUR', status: 'PENDING', transactions: [] };

    expect(await sweep(db)).toMatchObject({ regenerated: 1, sent: 1 });
    expect(await sweep(db, NOW + 49 * HOUR)).toMatchObject({ sent: 1, followups: 1, noAttempt: 0 });
  });

  it('counts the attempt a payment callback already recorded on the order', async () => {
    const db = makeDb({ assisted_applications: {
      recorded: sumUpOrder('recorded', { checkoutInitiation: 'auto', sumupTransactionId: 'txn-earlier' }),
    } });

    expect(await sweep(db)).toMatchObject({ sent: 1 });
  });

  it('still renews an untouched automatic checkout when its owner resumes it from the order page', async () => {
    const order = sumUpOrder('resume', { checkoutInitiation: 'auto' }, { status: 'EXPIRED' });
    const db = makeDb({ assisted_applications: { resume: order } });
    checkouts['sumup-new'] = { id: 'sumup-new', checkout_reference: 'resume~sumup~2', amount: 1.99, currency: 'EUR', status: 'PENDING', transactions: [] };

    expect(await recovery.handleResumeAssistedApplicationPayment({
      method: 'POST', body: { orderId: 'resume' },
    }, { db, nowMs: NOW, postingClosed: mocks.postingClosedForOrder })).toEqual({ status: 200, body: {
      ok: true, status: 'open', paymentProvider: 'sumup', orderId: 'resume', checkoutId: 'sumup-new', amountCents: 199,
    } });
  });
});
