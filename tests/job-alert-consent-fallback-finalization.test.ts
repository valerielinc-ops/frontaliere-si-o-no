import { afterEach, describe, expect, it, vi } from 'vitest';
import { jobDedupKey, deliveryEntryBlocksRetry } from '../scripts/lib/alert-sent-jobs.mjs';

type CascadeTestItem = Record<string, unknown>;
type ProviderAttemptDecision = boolean | { allowed: boolean; reason?: string };
type CascadeStubResult = {
  sent: CascadeTestItem[];
  accepted: CascadeTestItem[];
  ambiguous: CascadeTestItem[];
  failed: CascadeTestItem[];
  skipped: Array<CascadeTestItem & {
    skipped: true;
    provider: string;
    skipReason?: string;
    definiteProviderRejection: { outcome: 'definite-rejection'; provider: string } | null;
  }>;
  providerBreakdown: Record<string, { identified: number; ambiguous: number; persistFailed: number }>;
  linkAudit?: { ok: boolean };
};
type CascadeStubOptions = {
  beforeProviderAttempt: (item: CascadeTestItem, provider: string) => ProviderAttemptDecision | Promise<ProviderAttemptDecision>;
};
type CascadeStub = (items: CascadeTestItem[], options: CascadeStubOptions) => Promise<CascadeStubResult>;

const send = vi.hoisted(() => vi.fn<CascadeStub>());
vi.mock('../scripts/lib/email-cascade.mjs', () => ({
  sendEmailCascade: send,
  BULK_PROVIDER_MIN_INTERVAL_MS: {},
}));

import {
  __setFirestoreAdminForTest,
  enqueueFailedEmails,
  persistJobAlertProviderAttempt,
  processRetryQueue,
  sendBatch,
} from '../scripts/send-job-alerts.mjs';

class FakeTimestamp {
  constructor(public value: number) {}
  isEqual(other: unknown) { return other instanceof FakeTimestamp && other.value === this.value; }
}

function createConsentStopDb({
  failGetAllAt = 0,
  failBatchCommitAt = 0,
  failTransactionAt = 0,
}: { failGetAllAt?: number; failBatchCommitAt?: number; failTransactionAt?: number } = {}) {
  const email = 'seeker@example.test';
  const alertId = 'alert-1';
  const rootPath = `job_alert_subscribers/${email}`;
  const newsletterPath = `newsletter_subscribers/${email}`;
  const alertPath = `${rootPath}/alerts/${alertId}`;
  const docs = new Map<string, { data: Record<string, any>; updateTime: FakeTimestamp }>();
  let clock = 0;
  let getAllCalls = 0;
  let batchCommitCalls = 0;
  let transactionCalls = 0;
  let retryDocCounter = 0;
  const nextTime = () => new FakeTimestamp(++clock);
  docs.set(rootPath, { data: { status: 'active' }, updateTime: nextTime() });
  docs.set(newsletterPath, { data: { status: 'active' }, updateTime: nextTime() });
  docs.set(alertPath, {
    data: {
      id: alertId,
      email,
      active: true,
      paused: false,
      specificCompanyKey: 'acme',
      deliveryLedger: {},
      sentJobIds: {},
    },
    updateTime: nextTime(),
  });

  const refOf = (path: string): any => ({
    path,
    id: path.split('/').at(-1),
    collection: (name: string) => ({ doc: (id: string) => refOf(`${path}/${name}/${id}`) }),
    get: async () => snapshotOf(path),
  });
  const snapshotOf = (path: string): any => {
    const found = docs.get(path);
    return {
      exists: Boolean(found),
      ref: refOf(path),
      updateTime: found?.updateTime,
      data: () => found?.data,
    };
  };
  const applyFields = (target: Record<string, any>, fields: Record<string, any>) => {
    for (const [key, value] of Object.entries(fields)) {
      const parts = key.split('.');
      let node = target;
      for (const part of parts.slice(0, -1)) {
        if (!node[part] || typeof node[part] !== 'object') node[part] = {};
        node = node[part];
      }
      node[parts[parts.length - 1]] = value;
    }
  };
  const db = {
    collection: (name: string) => ({
      doc: (id?: string) => refOf(`${name}/${id || `retry-${++retryDocCounter}`}`),
    }),
    getAll: async (...refs: any[]) => {
      getAllCalls += 1;
      if (failGetAllAt === getAllCalls) throw new Error('temporary consent read failure');
      return refs.map((ref) => snapshotOf(ref.path));
    },
    batch: () => {
      const updates: Array<{ ref: any; fields: Record<string, any>; precondition?: any }> = [];
      const sets: Array<{ ref: any; fields: Record<string, any> }> = [];
      return {
        update(ref: any, fields: Record<string, any>, precondition?: any) {
          updates.push({ ref, fields, precondition });
          return this;
        },
        set(ref: any, fields: Record<string, any>) {
          sets.push({ ref, fields });
          return this;
        },
        async commit() {
          batchCommitCalls += 1;
          if (failBatchCommitAt === batchCommitCalls) throw new Error('temporary batch commit failure');
          for (const update of updates) {
            const current = docs.get(update.ref.path);
            if (!current) throw Object.assign(new Error('NOT_FOUND'), { code: 5 });
            const expected = update.precondition?.lastUpdateTime;
            if (expected && !current.updateTime.isEqual(expected)) {
              throw Object.assign(new Error('FAILED_PRECONDITION'), { code: 9 });
            }
          }
          const writeTime = nextTime();
          for (const update of updates) {
            const current = docs.get(update.ref.path)!;
            applyFields(current.data, update.fields);
            current.updateTime = writeTime;
          }
          for (const write of sets) {
            docs.set(write.ref.path, { data: { ...write.fields }, updateTime: writeTime });
          }
          return updates.map(() => ({ writeTime }));
        },
      };
    },
    runTransaction: async (callback: (tx: any) => Promise<any>) => {
      transactionCalls += 1;
      if (failTransactionAt === transactionCalls) throw new Error('temporary transaction failure');
      const updates: Array<{ ref: any; fields: Record<string, any> }> = [];
      const result = await callback({
        get: async (ref: any) => snapshotOf(ref.path),
        update: (ref: any, fields: Record<string, any>) => updates.push({ ref, fields }),
      });
      const writeTime = nextTime();
      for (const update of updates) {
        const current = docs.get(update.ref.path);
        if (!current) throw new Error('document not found');
        applyFields(current.data, update.fields);
        current.updateTime = writeTime;
      }
      return result;
    },
  };

  return {
    db,
    email,
    alertId,
    alertPath,
    job: { id: 'job-1', title: 'Infermiere' },
    setOptOut: () => { docs.get(newsletterPath)!.data.global_email_opt_out = true; },
    alert: () => docs.get(alertPath)!,
    alertRef: () => refOf(alertPath),
    setLedger: (ledger: Record<string, any>) => {
      const alert = docs.get(alertPath)!;
      alert.data.deliveryLedger = ledger;
      alert.updateTime = nextTime();
    },
    batchCommitCalls: () => batchCommitCalls,
    retryRows: () => [...docs.entries()]
      .filter(([path]) => path.startsWith('job_alert_retry_queue/'))
      .map(([, doc]) => doc.data),
    transactionCalls: () => transactionCalls,
    getAllCalls: () => getAllCalls,
  };
}

function createRetryQueueDb({ failGetAllAt = 0 }: { failGetAllAt?: number } = {}) {
  const email = 'seeker@example.test';
  const alertId = 'alert-1';
  const job = { id: 'job-1', title: 'Infermiere' };
  const retryPath = 'job_alert_retry_queue/retry-1';
  const alertPath = `job_alert_subscribers/${email}/alerts/${alertId}`;
  const docs = new Map<string, { data: Record<string, any>; updateTime: FakeTimestamp }>();
  let clock = 0;
  let getAllCalls = 0;
  let retryDeleted = false;
  const nextTime = () => new FakeTimestamp(++clock);
  docs.set(`job_alert_subscribers/${email}`, { data: { status: 'active' }, updateTime: nextTime() });
  docs.set(`newsletter_subscribers/${email}`, { data: { status: 'active' }, updateTime: nextTime() });
  docs.set(alertPath, {
    data: {
      id: alertId,
      email,
      active: true,
      paused: false,
      specificCompanyKey: 'acme',
      deliveryLedger: {},
      sentJobIds: {},
    },
    updateTime: nextTime(),
  });
  docs.set(retryPath, {
    data: {
      alertId,
      email,
      deliveryState: 'definite-failure',
      sourceAttemptId: 'original-attempt',
      subject: 'Jobs',
      html: '<p>Jobs</p>',
      rankingJobs: [job],
      retryCount: 1,
    },
    updateTime: nextTime(),
  });

  const applyFields = (target: Record<string, any>, fields: Record<string, any>) => {
    for (const [key, value] of Object.entries(fields)) {
      const parts = key.split('.');
      let node = target;
      for (const part of parts.slice(0, -1)) {
        if (!node[part] || typeof node[part] !== 'object') node[part] = {};
        node = node[part];
      }
      node[parts[parts.length - 1]] = value;
    }
  };
  const refOf = (path: string): any => ({
    path,
    id: path.split('/').at(-1),
    collection: (name: string) => ({ doc: (id: string) => refOf(`${path}/${name}/${id}`) }),
    get: async () => snapshotOf(path),
    update: async (fields: Record<string, any>) => {
      const current = docs.get(path);
      if (!current) throw new Error('document not found');
      applyFields(current.data, fields);
      current.updateTime = nextTime();
    },
    set: async (fields: Record<string, any>, { merge = false } = {}) => {
      const current = docs.get(path);
      if (current && merge) applyFields(current.data, fields);
      else docs.set(path, { data: { ...fields }, updateTime: nextTime() });
    },
    delete: async () => {
      if (path === retryPath) retryDeleted = true;
      docs.delete(path);
    },
  });
  const snapshotOf = (path: string): any => {
    const found = docs.get(path);
    return {
      exists: Boolean(found),
      ref: refOf(path),
      updateTime: found?.updateTime,
      data: () => found?.data,
    };
  };
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => refOf(`${name}/${id}`),
      where: () => ({ limit: () => ({ get: async () => ({ docs: [] }) }) }),
      get: async () => {
        const data = docs.get(retryPath)?.data;
        const row = data ? { ref: refOf(retryPath), data: () => data } : null;
        return { empty: !row, size: row ? 1 : 0, docs: row ? [row] : [] };
      },
    }),
    getAll: async (...refs: any[]) => {
      getAllCalls += 1;
      if (failGetAllAt === getAllCalls) throw new Error('temporary consent read failure');
      return refs.map((ref) => snapshotOf(ref.path));
    },
    batch: () => {
      const updates: Array<{ ref: any; fields: Record<string, any>; precondition?: any }> = [];
      return {
        update(ref: any, fields: Record<string, any>, precondition?: any) {
          updates.push({ ref, fields, precondition });
          return this;
        },
        async commit() {
          for (const update of updates) {
            const current = docs.get(update.ref.path);
            if (!current) throw new Error('document not found');
            if (update.precondition?.lastUpdateTime
                && !current.updateTime.isEqual(update.precondition.lastUpdateTime)) {
              throw Object.assign(new Error('FAILED_PRECONDITION'), { code: 9 });
            }
          }
          const writeTime = nextTime();
          for (const update of updates) {
            applyFields(docs.get(update.ref.path)!.data, update.fields);
            docs.get(update.ref.path)!.updateTime = writeTime;
          }
          return updates.map(() => ({ writeTime }));
        },
      };
    },
  };

  return {
    db,
    alert: () => docs.get(alertPath)!,
    getAllCalls: () => getAllCalls,
    retry: () => docs.get(retryPath)?.data,
    retryDeleted: () => retryDeleted,
  };
}

afterEach(() => {
  vi.clearAllMocks();
  __setFirestoreAdminForTest(null);
});

describe('provider rejection followed by a stopped consent gate', () => {
  it.each([
    { status: 'denied', reason: 'consent-denied' },
    { status: 'unknown', reason: 'consent-unknown' },
  ])('does not send the fallback after consent becomes $status and releases the rejected provider intent', async ({ status, reason }) => {
    const fake = createConsentStopDb({ failGetAllAt: status === 'unknown' ? 2 : 0 });
    __setFirestoreAdminForTest(fake.db);
    const snapshot = fake.alert();
    const item = {
      to: fake.email,
      alertId: fake.alertId,
      subject: 'Jobs',
      html: '<p>Jobs</p>',
      ref: fake.alertRef(),
      sentJobs: [fake.job],
      deliveryAttemptId: 'first-attempt',
      alertSnapshot: { data: { ...snapshot.data }, updateTime: snapshot.updateTime },
    };
    const providerAttempts: string[] = [];

    send.mockImplementationOnce(async (items, opts) => {
      const cascadeItem = items[0];
      expect(await opts.beforeProviderAttempt(cascadeItem, 'mailgun')).toMatchObject({
        allowed: true,
        validFromMs: expect.any(Number),
        validUntilMs: expect.any(Number),
      });
      providerAttempts.push('mailgun'); // The provider responds with a definite rejection.
      expect(fake.alert().data.deliveryLedger[jobDedupKey(fake.job)]).toMatchObject({
        state: 'ambiguous',
        reason: 'provider-attempt-intent',
      });

      if (status === 'denied') fake.setOptOut();
      const fallbackDecision = await opts.beforeProviderAttempt(cascadeItem, 'mailjet');
      expect(fallbackDecision).toEqual({ allowed: false, reason });
      if (fallbackDecision === true || (typeof fallbackDecision === 'object' && fallbackDecision.allowed)) {
        providerAttempts.push('mailjet');
      }

      return {
        sent: [],
        accepted: [],
        ambiguous: [],
        failed: [],
        skipped: [{
          ...cascadeItem,
          skipped: true,
          provider: 'mailjet',
          skipReason: reason,
          definiteProviderRejection: { outcome: 'definite-rejection', provider: 'mailgun' },
        }],
        providerBreakdown: {},
      };
    });

    const result = await sendBatch([item]);

    expect(providerAttempts).toEqual(['mailgun']);
    expect(fake.getAllCalls()).toBe(2);
    expect(result.failedItems).toHaveLength(status === 'unknown' ? 1 : 0);
    if (status === 'unknown') {
      await enqueueFailedEmails(fake.db, result.failedItems);
      expect(fake.retryRows()).toHaveLength(1);
      expect(fake.retryRows()[0]).toMatchObject({
        alertId: fake.alertId,
        email: fake.email,
        deliveryState: 'definite-failure',
        sourceAttemptId: 'first-attempt',
        retryCount: 0,
        error: 'consent-unknown',
      });
    }
    expect(fake.alert().data.deliveryLastOutcomeReason).toBe('provider-rejected');
    expect(fake.alert().data.deliveryLedger).toEqual({});
    expect(deliveryEntryBlocksRetry(fake.alert().data.deliveryLedger[jobDedupKey(fake.job)])).toBe(false);

    const current = fake.alert();
    expect(await persistJobAlertProviderAttempt({
      recipient: { email: fake.email },
      deliveryRef: fake.alertRef(),
      meta: {
        alertId: fake.alertId,
        deliveryAttemptId: 'safe-retry-after-provider-rejection',
        rankingJobs: [fake.job],
        alertSnapshot: { data: { ...current.data }, updateTime: current.updateTime },
      },
    }, 'mailgun')).toBe(true);
  });

  it('queues a proven rejection from a partial cascade when a later send aborts the batch', async () => {
    const fake = createConsentStopDb({ failGetAllAt: 2 });
    __setFirestoreAdminForTest(fake.db);
    const snapshot = fake.alert();
    const item = {
      to: fake.email,
      alertId: fake.alertId,
      subject: 'Jobs',
      html: '<p>Jobs</p>',
      ref: fake.alertRef(),
      sentJobs: [fake.job],
      deliveryAttemptId: 'partial-first-attempt',
      alertSnapshot: { data: { ...snapshot.data }, updateTime: snapshot.updateTime },
    };
    const providerAttempts: string[] = [];

    send.mockImplementationOnce(async (items, opts) => {
      const cascadeItem = items[0];
      expect(await opts.beforeProviderAttempt(cascadeItem, 'mailgun')).toMatchObject({
        allowed: true,
        validFromMs: expect.any(Number),
        validUntilMs: expect.any(Number),
      });
      providerAttempts.push('mailgun');
      expect(await opts.beforeProviderAttempt(cascadeItem, 'mailjet')).toEqual({
        allowed: false,
        reason: 'consent-unknown',
      });
      const error = new Error('later cascade item failed');
      Object.assign(error, {
        partialResult: {
          sent: [],
          accepted: [],
          ambiguous: [],
          failed: [],
          skipped: [{
            ...cascadeItem,
            skipped: true,
            provider: 'mailjet',
            skipReason: 'consent-unknown',
            definiteProviderRejection: { outcome: 'definite-rejection', provider: 'mailgun' },
          }],
          providerBreakdown: {},
        },
      });
      throw error;
    });

    await expect(sendBatch([item])).rejects.toThrow('later cascade item failed');

    expect(providerAttempts).toEqual(['mailgun']);
    expect(fake.alert().data.deliveryLedger).toEqual({});
    expect(fake.retryRows()).toHaveLength(1);
    expect(fake.retryRows()[0]).toMatchObject({
      alertId: fake.alertId,
      email: fake.email,
      deliveryState: 'definite-failure',
      sourceAttemptId: 'partial-first-attempt',
      retryCount: 0,
      error: 'consent-unknown',
    });
  });

  it('keeps a real ambiguous ledger entry blocked when a provider rejection was not observed', async () => {
    const fake = createConsentStopDb();
    __setFirestoreAdminForTest(fake.db);
    const key = jobDedupKey(fake.job);
    const ambiguousEntry = {
      state: 'ambiguous',
      at: Date.now(),
      claimId: 'other-provider-attempt',
      reason: 'provider-outcome-ambiguous',
    };
    fake.setLedger({ [key]: ambiguousEntry });
    const snapshot = fake.alert();

    send.mockImplementationOnce(async (items, opts) => {
      const decision = await opts.beforeProviderAttempt(items[0], 'mailgun');
      expect(decision).toEqual({ allowed: false, reason: 'delivery-ledger-blocked' });
      return {
        sent: [],
        accepted: [],
        ambiguous: [],
        failed: [],
        skipped: [{
          ...items[0],
          skipped: true,
          provider: 'mailgun',
          skipReason: 'delivery-ledger-blocked',
          definiteProviderRejection: null,
        }],
        providerBreakdown: {},
      };
    });

    await sendBatch([{
      to: fake.email,
      alertId: fake.alertId,
      subject: 'Jobs',
      html: '<p>Jobs</p>',
      ref: fake.alertRef(),
      sentJobs: [fake.job],
      deliveryAttemptId: 'blocked-attempt',
      alertSnapshot: { data: { ...snapshot.data }, updateTime: snapshot.updateTime },
    }]);

    expect(fake.alert().data.deliveryLedger[key]).toMatchObject(ambiguousEntry);
    expect(deliveryEntryBlocksRetry(fake.alert().data.deliveryLedger[key])).toBe(true);
  });

  it('retries consent-stop finalization after the first batch and transaction cleanup both fail', async () => {
    // Both provider intents commit before the first cleanup batch.
    const fake = createConsentStopDb({ failBatchCommitAt: 3, failTransactionAt: 1 });
    __setFirestoreAdminForTest(fake.db);
    const snapshot = fake.alert();
    const item = {
      to: fake.email,
      alertId: fake.alertId,
      subject: 'Jobs',
      html: '<p>Jobs</p>',
      ref: fake.alertRef(),
      sentJobs: [fake.job],
      deliveryAttemptId: 'attempt-with-transient-finalize-failure',
      alertSnapshot: { data: { ...snapshot.data }, updateTime: snapshot.updateTime },
    };

    send.mockImplementationOnce(async (items, opts) => {
      const cascadeItem = items[0];
      expect(await opts.beforeProviderAttempt(cascadeItem, 'mailgun')).toMatchObject({
        allowed: true,
        validFromMs: expect.any(Number),
        validUntilMs: expect.any(Number),
      });
      fake.setOptOut();
      expect(await opts.beforeProviderAttempt(cascadeItem, 'mailjet')).toEqual({
        allowed: false,
        reason: 'consent-denied',
      });
      return {
        sent: [],
        accepted: [],
        ambiguous: [],
        failed: [],
        skipped: [{
          ...cascadeItem,
          skipped: true,
          provider: 'mailjet',
          skipReason: 'consent-denied',
          definiteProviderRejection: { outcome: 'definite-rejection', provider: 'mailgun' },
        }],
        providerBreakdown: {},
      };
    });

    await expect(sendBatch([item])).resolves.toMatchObject({ failed: 1 });

    expect(fake.batchCommitCalls()).toBe(4);
    expect(fake.transactionCalls()).toBe(1);
    expect(fake.alert().data.deliveryLastOutcomeReason).toBe('provider-rejected');
    expect(fake.alert().data.deliveryLedger).toEqual({});
  });

  it('leaves a near-limit retry pending when fallback consent is unknown after a definite rejection', async () => {
    const fake = createRetryQueueDb({ failGetAllAt: 3 });
    __setFirestoreAdminForTest(fake.db);
    const providerAttempts: string[] = [];

    send.mockImplementationOnce(async (items, opts) => {
      const retryItem = items[0];
      expect(await opts.beforeProviderAttempt(retryItem, 'mailgun')).toMatchObject({
        allowed: true,
        validFromMs: expect.any(Number),
        validUntilMs: expect.any(Number),
      });
      providerAttempts.push('mailgun');
      const fallbackDecision = await opts.beforeProviderAttempt(retryItem, 'mailjet');
      expect(fallbackDecision).toEqual({ allowed: false, reason: 'consent-unknown' });
      return {
        sent: [],
        accepted: [],
        ambiguous: [],
        failed: [],
        skipped: [{
          ...retryItem,
          skipped: true,
          provider: 'mailjet',
          skipReason: 'consent-unknown',
          definiteProviderRejection: { outcome: 'definite-rejection', provider: 'mailgun' },
        }],
        providerBreakdown: {},
      };
    });

    await processRetryQueue(fake.db);

    expect(providerAttempts).toEqual(['mailgun']);
    expect(fake.getAllCalls()).toBe(3);
    expect(fake.retryDeleted()).toBe(false);
    expect(fake.retry()).toMatchObject({ deliveryState: 'definite-failure', retryCount: 1 });
    expect(fake.alert().data.deliveryLedger).toEqual({});
  });
});
