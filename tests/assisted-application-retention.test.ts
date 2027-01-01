import { describe, expect, it, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DAY = 86400000;
const NOW = 1_800_000_000_000;
const functionsIndexSource = readFileSync(resolve('functions/index.js'), 'utf8');
let orders: Record<string, Record<string, unknown>> = {};
// «Paga dopo»: the server-only card secrets (assisted_application_payment_secrets/{orderId}).
let secrets: Record<string, Record<string, unknown>> = {};
const deactivateCardMock = vi.fn(async () => ({}));
// A saved-card charge must never start from the retention job.
const chargeMock = vi.fn(async () => ({}));

const deleteFileMock = vi.fn(async () => {});
// The whole folder of an order.
const deleteFolderMock = vi.fn(async (_options: { prefix: string }) => {});
// The ids of the private documents the purge deletes next to an order (`{order}/{collection}/{id}`).
const deletedSubdocs: string[] = [];

function docRef(id: string, store: Record<string, Record<string, unknown>> | null = null) {
  const target = () => store || orders;
  return {
    id,
    // Order events (charge_not_due) are written next to the order; this test does not read them.
    collection: () => ({
      doc: (subId: string) => ({ async set() {}, async delete() { deletedSubdocs.push(subId); } }),
      async get() { return { docs: [] }; },
    }),
    async get() {
      const data = target()[id];
      return { id, exists: data != null, data: () => data };
    },
    async set(data: Record<string, unknown>, options?: { merge?: boolean }) {
      target()[id] = options?.merge ? { ...(target()[id] || {}), ...data } : data;
    },
    async delete() {
      delete target()[id];
    },
  };
}

const firestore = Object.assign(
  () => ({
    collection: (name: string) => name === 'assisted_application_payment_secrets' ? ({
      doc: (id: string) => docRef(id, secrets),
    }) : ({
      doc: (id: string) => docRef(id),
      where: (field: string, _operator: string, cutoff: { millis: number }) => {
        let cursorId: string | null = null;
        let pageSize = Number.POSITIVE_INFINITY;
        const query = {
          orderBy: () => query,
          startAfter: (cursor: { id?: string }) => {
            cursorId = cursor?.id || null;
            return query;
          },
          limit: (value: number) => {
            pageSize = value;
            return query;
          },
          async get() {
            const ids = Object.keys(orders)
              .filter((id) => {
                const value = orders[id][field] as { toMillis?: () => number } | undefined;
                return typeof value?.toMillis === 'function' && value.toMillis() < cutoff.millis;
              })
              .sort();
            const startIndex = cursorId ? Math.max(ids.indexOf(cursorId) + 1, 0) : 0;
            const page = ids.slice(startIndex, startIndex + pageSize);
            const docs = page.map((id) => ({
              id,
              data: () => orders[id],
              ref: docRef(id),
            }));
            return { docs, empty: docs.length === 0 };
          },
        };
        return query;
      },
    }),
    async runTransaction(callback: (transaction: any) => Promise<any>) {
      return callback({
        get: (ref: any) => ref.get(),
        set: (ref: any, data: Record<string, unknown>, options?: { merge?: boolean }) => ref.set(data, options),
      });
    },
  }),
  {
    Timestamp: { fromMillis: (millis: number) => ({ millis }) },
    FieldValue: { serverTimestamp: () => '__server_timestamp__' },
  },
);

vi.mock('../functions/src/sumupAssistedApplicationCore.js', () => ({
  deactivateSumUpPaymentInstrument: (...args: unknown[]) => deactivateCardMock(...args),
  chargeSumUpCheckoutWithSavedCard: (...args: unknown[]) => chargeMock(...args),
}));

vi.mock('firebase-admin', () => ({
  default: {
    firestore,
    storage: () => ({
      bucket: () => ({
        file: (path: string) => ({
          delete: (options: { ignoreNotFound: boolean }) => deleteFileMock(path, options),
        }),
      }),
    }),
  },
}));

vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => firestore(),
  Timestamp: firestore.Timestamp,
  FieldValue: firestore.FieldValue,
}));

vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({
    bucket: () => ({
      deleteFiles: (options: { prefix: string }) => deleteFolderMock(options),
      file: (path: string) => ({
        delete: (options: { ignoreNotFound: boolean }) => deleteFileMock(path, options),
      }),
    }),
  }),
}));

async function load() {
  return import('../functions/src/assistedApplicationRetention.js');
}

beforeEach(() => {
  secrets = {};
  orders = {
    submitted_old: {
      submissionStatus: 'ready_for_manual_submission',
      submittedAt: { toMillis: () => NOW - 91 * DAY },
      cvStorageKey: 'assisted-application-uploads/submitted_old/cv.pdf',
      coverLetterStorageKey: 'assisted-application-uploads/submitted_old/letter.docx',
      candidateLinks: [{ url: 'https://github.com/maria-rossi', type: 'github' }],
    },
    refunded_old: {
      paymentStatus: 'refunded',
      refundedAt: { toMillis: () => NOW - 100 * DAY },
      cvStorageKey: 'assisted-application-uploads/refunded_old/cv.docx',
    },
    talent_pool: {
      submissionStatus: 'ready_for_manual_submission',
      submittedAt: { toMillis: () => NOW - 120 * DAY },
      talentPoolConsent: true,
      cvStorageKey: 'assisted-application-uploads/talent_pool/cv.pdf',
    },
    recent: {
      submissionStatus: 'ready_for_manual_submission',
      submittedAt: { toMillis: () => NOW - 5 * DAY },
      cvStorageKey: 'assisted-application-uploads/recent/cv.pdf',
    },
    pending: {
      paymentStatus: 'pending',
      cvStorageKey: 'assisted-application-uploads/pending/cv.pdf',
    },
    abandoned_old: {
      paymentStatus: 'paid',
      submissionStatus: 'awaiting_upload',
      cvUploadedAt: { toMillis: () => NOW - 91 * DAY },
      cvStorageKey: 'assisted-application-uploads/abandoned_old/cv.pdf',
    },
    unsafe_reference: {
      paymentStatus: 'refunded',
      refundedAt: { toMillis: () => NOW - 100 * DAY },
      cvStorageKey: 'cv-uploads/other-job/other.pdf',
    },
    unsafe_nested: {
      paymentStatus: 'refunded',
      refundedAt: { toMillis: () => NOW - 100 * DAY },
      cvStorageKey: 'assisted-application-uploads/unsafe_nested/../other.pdf',
    },
  };
  vi.clearAllMocks();
});

describe('purgeExpiredAssistedApplicationFiles', () => {
  it('deletes the files received by e-mail with their order, also when it never had a CV', async () => {
    deleteFolderMock.mockClear();
    deletedSubdocs.length = 0;
    const waiting = { paymentStatus: 'paid', submissionStatus: 'awaiting_upload' };
    orders = {
      emailed_old: { ...waiting, emailFilesReceivedAt: { toMillis: () => NOW - 91 * DAY } },
      emailed_recent: { ...waiting, emailFilesReceivedAt: { toMillis: () => NOW - 89 * DAY } },
      // With a CV the order counts from the CV, as always.
      cv_recent: { ...waiting, submissionStatus: 'in_progress', cvStorageKey: 'assisted-application-uploads/cv_recent/cv.pdf',
        cvUploadedAt: { toMillis: () => NOW - 10 * DAY }, emailFilesReceivedAt: { toMillis: () => NOW - 91 * DAY } },
    };
    const { purgeExpiredAssistedApplicationFiles } = await load();
    expect(await purgeExpiredAssistedApplicationFiles(90, NOW)).toMatchObject({ purged: 1, failed: 0 });
    expect(deleteFolderMock.mock.calls).toEqual([[{ prefix: 'assisted-application-uploads/emailed_old/' }]]);
    expect(deletedSubdocs).toContain('received_files');
    expect(orders.emailed_old).toMatchObject({ emailFilesReceivedAt: null, retentionPurgedAt: '__server_timestamp__' });
    expect(orders.emailed_recent.retentionPurgedAt).toBeUndefined();
    expect(orders.cv_recent.cvStorageKey).toBeTruthy();
  });

  it('is wired to a daily Cloud Scheduler function', () => {
    expect(functionsIndexSource).toContain("export const purgeAssistedApplicationFiles = onSchedule(");
    expect(functionsIndexSource).toMatch(/export const purgeAssistedApplicationFiles = onSchedule\(\s*\{[^}]*schedule: '\d+ \d+ \* \* \*'/);
    expect(functionsIndexSource).toContain('purgeExpiredAssistedApplicationFiles()');
  });

  it('deletes expired CV/cover-letter objects and clears their references', async () => {
    const { purgeExpiredAssistedApplicationFiles } = await load();

    const result = await purgeExpiredAssistedApplicationFiles(90, NOW);

    expect(result.purged).toBe(3);
    expect(deleteFileMock).toHaveBeenCalledTimes(4);
    expect(deleteFileMock).toHaveBeenCalledWith(
      'assisted-application-uploads/submitted_old/cv.pdf',
      { ignoreNotFound: true },
    );
    expect(deleteFileMock).toHaveBeenCalledWith(
      'assisted-application-uploads/refunded_old/cv.docx',
      { ignoreNotFound: true },
    );
    expect(orders.submitted_old.cvStorageKey).toBeNull();
    expect(orders.submitted_old.coverLetterStorageKey).toBeNull();
    expect(orders.submitted_old.retentionPurgedAt).toBe('__server_timestamp__');
    // The links given with the CV go with it.
    expect(orders.submitted_old.candidateLinks).toBeNull();
    // The people proposed as contacts at the employer (third parties' data) go with the order.
    expect(deletedSubdocs).toContain('contacts');
    expect(orders.refunded_old.cvStorageKey).toBeNull();
    expect(orders.abandoned_old.cvStorageKey).toBeNull();
    expect(orders.abandoned_old.cvUploadedAt).toBeNull();
    expect(deleteFileMock).toHaveBeenCalledWith(
      'assisted-application-uploads/abandoned_old/cv.pdf',
      { ignoreNotFound: true },
    );
  });

  it('erases the card secrets with the order, switching the card off first', async () => {
    secrets.submitted_old = { userId: 'user-1', customerId: 'fc_test', token: 'tok_test_1' };
    orders.submitted_old = { ...orders.submitted_old, paymentOption: 'on_submission', paymentStatus: 'paid', chargePending: false, submissionCharge: { status: 'succeeded' } };
    const { purgeExpiredAssistedApplicationFiles } = await load();
    await purgeExpiredAssistedApplicationFiles(90, NOW);
    expect(deactivateCardMock).toHaveBeenCalledWith({ customerId: 'fc_test', token: 'tok_test_1' });
    expect(secrets.submitted_old).toBeUndefined();
    expect(orders.submitted_old.retentionPurgedAt).toBe('__server_timestamp__');
  });

  it('keeps the order and its card while the charge of a sent order is still due, running or uncertain', async () => {
    for (const state of [
      { chargePending: true, submissionCharge: { status: 'scheduled' } },
      { chargePending: false, submissionCharge: { status: 'unknown' } },
      { chargePending: true, submissionCharge: { status: 'unknown' } },
      { chargePending: false, submissionCharge: { status: 'charging' } },
      { chargePending: true, submissionCharge: { status: 'charging' } },
    ]) {
      secrets.abandoned_old = { userId: 'user-1', customerId: 'fc_test', token: 'tok_test_1', charge: { leaseUntil: NOW + 60_000 } };
      orders.abandoned_old = { ...orders.abandoned_old, paymentOption: 'on_submission', paymentStatus: 'authorized', submissionStatus: 'submitted', retentionPurgedAt: undefined, cvStorageKey: 'assisted-application-uploads/abandoned_old/cv.pdf', ...state };
      const { purgeExpiredAssistedApplicationFiles } = await load();
      await purgeExpiredAssistedApplicationFiles(90, NOW);
      expect(secrets.abandoned_old?.token).toBe('tok_test_1');
      expect(orders.abandoned_old.retentionPurgedAt).toBeUndefined();
      expect(deactivateCardMock).not.toHaveBeenCalled();
      expect(chargeMock).not.toHaveBeenCalled();
    }
  });

  const neverSent = (ageDays: number, extra: Record<string, unknown> = {}) => {
    secrets.abandoned_old = { userId: 'user-1', customerId: 'fc_test', token: 'tok_test_1' };
    orders.abandoned_old = {
      paymentOption: 'on_submission', paymentStatus: 'authorized', submissionStatus: 'awaiting_upload',
      chargePending: true, submissionCharge: { status: 'scheduled' },
      cvUploadedAt: { toMillis: () => NOW - ageDays * DAY },
      cvStorageKey: 'assisted-application-uploads/abandoned_old/cv.pdf', ...extra,
    };
  };

  it('closes the charge of an authorized order never sent past the 90 days, switches the card off and erases the data', async () => {
    neverSent(91);
    const { purgeExpiredAssistedApplicationFiles } = await load();
    await purgeExpiredAssistedApplicationFiles(90, NOW);
    expect(deactivateCardMock).toHaveBeenCalledWith({ customerId: 'fc_test', token: 'tok_test_1' });
    expect(chargeMock).not.toHaveBeenCalled();
    expect(orders.abandoned_old.submissionCharge).toMatchObject({ status: 'not_due', reason: 'retention_expired' });
    expect(orders.abandoned_old.chargePending).toBe(false);
    expect(secrets.abandoned_old).toBeUndefined();
    expect(orders.abandoned_old.cvStorageKey).toBeNull();
    expect(orders.abandoned_old.retentionPurgedAt).toBe('__server_timestamp__');
    expect(deleteFileMock).toHaveBeenCalledWith('assisted-application-uploads/abandoned_old/cv.pdf', { ignoreNotFound: true });
  });

  it('leaves the same order untouched at 89 days', async () => {
    neverSent(89);
    const { purgeExpiredAssistedApplicationFiles } = await load();
    await purgeExpiredAssistedApplicationFiles(90, NOW);
    expect(orders.abandoned_old.submissionCharge).toMatchObject({ status: 'scheduled' });
    expect(orders.abandoned_old.chargePending).toBe(true);
    expect(secrets.abandoned_old?.token).toBe('tok_test_1');
    expect(orders.abandoned_old.retentionPurgedAt).toBeUndefined();
    expect(deactivateCardMock).not.toHaveBeenCalled();
    expect(chargeMock).not.toHaveBeenCalled();
  });

  it('does not close a charge that is running or of unknown outcome, even for an order never sent', async () => {
    for (const submissionCharge of [{ status: 'charging' }, { status: 'unknown' }]) {
      neverSent(91, { submissionCharge });
      const { purgeExpiredAssistedApplicationFiles } = await load();
      await purgeExpiredAssistedApplicationFiles(90, NOW);
      expect(orders.abandoned_old.submissionCharge).toMatchObject(submissionCharge);
      expect(secrets.abandoned_old?.token).toBe('tok_test_1');
      expect(orders.abandoned_old.retentionPurgedAt).toBeUndefined();
      expect(deactivateCardMock).not.toHaveBeenCalled();
    }
  });

  it('erases the card of a held or failed charge past the 90 days: nothing can be charged after the data is gone', async () => {
    for (const state of [
      { chargePending: false, paymentStatus: 'authorized', submissionStatus: 'submitted', submissionCharge: { status: 'held', reason: 'submitted_via_postal' } },
      { chargePending: false, paymentStatus: 'charge_failed', submissionStatus: 'submitted', submissionCharge: { status: 'failed' } },
    ]) {
      neverSent(91, state);
      const { purgeExpiredAssistedApplicationFiles } = await load();
      await purgeExpiredAssistedApplicationFiles(90, NOW);
      expect(secrets.abandoned_old).toBeUndefined();
      expect(orders.abandoned_old.retentionPurgedAt).toBe('__server_timestamp__');
      expect(chargeMock).not.toHaveBeenCalled();
    }
  });

  it('retries on the next run when the card cannot be switched off, keeping the token', async () => {
    secrets.refunded_old = { userId: 'user-1', customerId: 'fc_test', token: 'tok_test_1' };
    orders.refunded_old = { ...orders.refunded_old, paymentOption: 'on_submission', chargePending: false, submissionCharge: { status: 'not_due' } };
    deactivateCardMock.mockRejectedValueOnce(Object.assign(new Error('down'), { status: 503 }));
    const { purgeExpiredAssistedApplicationFiles } = await load();
    const first = await purgeExpiredAssistedApplicationFiles(90, NOW);
    expect(first.failed).toBe(1);
    expect(secrets.refunded_old?.token).toBe('tok_test_1');
    expect(orders.refunded_old.retentionPurgedAt).toBeUndefined();
    await purgeExpiredAssistedApplicationFiles(90, NOW);
    expect(secrets.refunded_old).toBeUndefined();
    expect(orders.refunded_old.retentionPurgedAt).toBe('__server_timestamp__');
  });

  it('persists the purge embargo before deleting any retained payload', async () => {
    let observedEmbargoBeforeDelete = false;
    deleteFileMock.mockImplementationOnce(async (path: string) => {
      const orderId = path.split('/')[1];
      observedEmbargoBeforeDelete = orders[orderId]?.retentionPurgingAt === '__server_timestamp__';
    });
    const { purgeExpiredAssistedApplicationFiles } = await load();

    await purgeExpiredAssistedApplicationFiles(90, NOW);

    expect(observedEmbargoBeforeDelete).toBe(true);
    expect(orders.submitted_old.retentionPurgingAt).toBeNull();
    expect(orders.submitted_old.retentionPurgedAt).toBe('__server_timestamp__');
  });

  it('preserves talent-pool consent and never deletes a path outside the assisted namespace', async () => {
    const { purgeExpiredAssistedApplicationFiles } = await load();

    await purgeExpiredAssistedApplicationFiles(90, NOW);

    expect(orders.talent_pool.cvStorageKey).toBe('assisted-application-uploads/talent_pool/cv.pdf');
    expect(orders.unsafe_reference.cvStorageKey).toBe('cv-uploads/other-job/other.pdf');
    expect(orders.unsafe_nested.cvStorageKey).toBe('assisted-application-uploads/unsafe_nested/../other.pdf');
    expect(deleteFileMock).not.toHaveBeenCalledWith(
      'assisted-application-uploads/talent_pool/cv.pdf',
      { ignoreNotFound: true },
    );
    expect(deleteFileMock).not.toHaveBeenCalledWith(
      'cv-uploads/other-job/other.pdf',
      { ignoreNotFound: true },
    );
    expect(deleteFileMock).not.toHaveBeenCalledWith(
      'assisted-application-uploads/unsafe_nested/../other.pdf',
      { ignoreNotFound: true },
    );
  });

  it('skips already purged records and paginates past the first 500 candidates', async () => {
    orders = {
      already_purged: {
        submissionStatus: 'ready_for_manual_submission',
        submittedAt: { toMillis: () => NOW - 100 * DAY },
        retentionPurgedAt: '__server_timestamp__',
        cvStorageKey: 'assisted-application-uploads/already_purged/cv.pdf',
      },
    };
    for (let index = 0; index < 500; index += 1) {
      const id = `expired_${String(index).padStart(3, '0')}`;
      orders[id] = {
        submissionStatus: 'ready_for_manual_submission',
        submittedAt: { toMillis: () => NOW - 100 * DAY },
        cvStorageKey: `assisted-application-uploads/${id}/cv.pdf`,
      };
    }

    const { purgeExpiredAssistedApplicationFiles } = await load();
    const result = await purgeExpiredAssistedApplicationFiles(90, NOW);

    expect(result.purged).toBe(500);
    expect(orders.already_purged.cvStorageKey).toBe(
      'assisted-application-uploads/already_purged/cv.pdf',
    );
    expect(orders.expired_499.cvStorageKey).toBeNull();
    expect(deleteFileMock).toHaveBeenCalledTimes(500);
  });
});
