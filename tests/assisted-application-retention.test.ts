import { describe, expect, it, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DAY = 86400000;
const NOW = 1_800_000_000_000;
const functionsIndexSource = readFileSync(resolve('functions/index.js'), 'utf8');
let orders: Record<string, Record<string, unknown>> = {};

const deleteFileMock = vi.fn(async () => {});

function docRef(id: string) {
  return {
    id,
    async get() {
      const data = orders[id];
      return { id, exists: data != null, data: () => data };
    },
    async set(data: Record<string, unknown>, options?: { merge?: boolean }) {
      orders[id] = options?.merge ? { ...(orders[id] || {}), ...data } : data;
    },
  };
}

const firestore = Object.assign(
  () => ({
    collection: () => ({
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
  it('is wired to a daily Cloud Scheduler function', () => {
    expect(functionsIndexSource).toContain("export const purgeAssistedApplicationFiles = onSchedule(");
    expect(functionsIndexSource).toContain("schedule: 'every 24 hours'");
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
    expect(orders.refunded_old.cvStorageKey).toBeNull();
    expect(orders.abandoned_old.cvStorageKey).toBeNull();
    expect(orders.abandoned_old.cvUploadedAt).toBeNull();
    expect(deleteFileMock).toHaveBeenCalledWith(
      'assisted-application-uploads/abandoned_old/cv.pdf',
      { ignoreNotFound: true },
    );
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
