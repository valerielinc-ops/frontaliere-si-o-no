import { describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';

vi.mock('firebase-admin/firestore', () => ({
  FieldValue: { serverTimestamp: () => '__server_timestamp__' },
  Timestamp: { now: () => new Date('2026-12-07T00:00:00.000Z') },
}));
vi.mock('firebase-admin/storage', () => ({ getStorage: vi.fn() }));
vi.mock('../functions/src/assistedApplicationAiDocuments.js', () => ({
  MAX_CV_SOURCE_BYTES: 20 * 1024 * 1024,
  extractCvText: vi.fn(async () => 'Esperienza professionale\nSpecialista supporto informatico\nCompetenze\nAssistenza tecnica'),
}));

import { extractCvText } from '../functions/src/assistedApplicationAiDocuments.js';
import { processCandidateProfileCvUpload } from '../functions/src/candidateCvProfile.js';

type CandidateProfileCvUploadInput = Parameters<typeof processCandidateProfileCvUpload>[0] & {
  userId: string;
  storageKey: string;
  sourceId: string;
  fileName: string;
};

const processProfileCvUpload = (input: CandidateProfileCvUploadInput) => processCandidateProfileCvUpload(input);

const USER_ID = 'candidate-test-user';
const NEW_SOURCE_ID = 'new-cv-source-123456';
const NEW_KEY = `candidate-cv-profiles/${USER_ID}/${NEW_SOURCE_ID}`;
const OLD_PROFILE_KEY = `candidate-cv-profiles/${USER_ID}/old-cv-source-123456`;
const SENT_APPLICATION_KEY = 'assisted-application-uploads/order-test-123/cv.pdf';

function syntheticPdf(): Buffer {
  const stream = 'BT /F1 12 Tf 72 720 Td (CV sintetico aggiornato) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  const parts = ['%PDF-1.4\n'];
  const offsets = [0];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(parts.join('')));
    parts.push(`${index + 1} 0 obj\n${body}\nendobj\n`);
  });
  const xrefOffset = Buffer.byteLength(parts.join(''));
  parts.push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  offsets.slice(1).forEach(offset => parts.push(`${String(offset).padStart(10, '0')} 00000 n \n`));
  parts.push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return Buffer.from(parts.join(''));
}

type StoredDocument = Record<string, unknown>;

function createDb(seed: Record<string, StoredDocument>, failFinalProfileSave = false) {
  const documents = new Map(Object.entries(seed).map(([path, value]) => [path, structuredClone(value)]));
  let profileSetCount = 0;
  let shouldFail = failFinalProfileSave;
  type Ref = { get: () => Promise<unknown>; set: (value: StoredDocument, options?: { merge?: boolean; mergeFields?: string[] }) => Promise<void>; delete: () => Promise<void> };
  const db = {
    runTransaction: async (run: (transaction: unknown) => Promise<unknown>) => {
      const writes: (() => Promise<void>)[] = [];
      const result = await run({
        get: (ref: Ref) => ref.get(),
        set: (ref: Ref, value: StoredDocument, options?: { merge?: boolean; mergeFields?: string[] }) => {
          writes.push(() => ref.set(value, options));
        },
        update: (ref: Ref, value: StoredDocument) => { writes.push(() => ref.set(value, { merge: true })); },
        delete: (ref: Ref) => { writes.push(() => ref.delete()); },
      });
      for (const write of writes) await write();
      return result;
    },
    collection: (collectionName: string) => ({
      doc: (id: string) => {
        const path = `${collectionName}/${id}`;
        return {
          get: async () => ({ exists: documents.has(path), data: () => documents.get(path) }),
          set: async (value: StoredDocument, options?: { merge?: boolean; mergeFields?: string[] }) => {
            if (path === `user_cv_profiles/${USER_ID}`) {
              profileSetCount += 1;
              if (shouldFail && profileSetCount === 2) {
                shouldFail = false;
                throw new Error('firestore_profile_save_failed');
              }
            }
            documents.set(path, (options?.merge || options?.mergeFields) ? { ...(documents.get(path) || {}), ...structuredClone(value) } : structuredClone(value));
          },
          delete: async () => { documents.delete(path); },
        };
      },
    }),
  };
  return { db, read: (path: string) => documents.get(path), has: (path: string) => documents.has(path) };
}

function createBucket(seed: Record<string, { bytes: Buffer; contentType?: string }>) {
  const files = new Map(Object.entries(seed).map(([key, value]) => [key, { ...value }]));
  const bucket = {
    file: (key: string) => ({
      getMetadata: async () => {
        const entry = files.get(key);
        if (!entry) throw new Error('storage_object_missing');
        return [{ size: entry.bytes.length, contentType: entry.contentType || 'application/pdf' }];
      },
      download: async () => {
        const entry = files.get(key);
        if (!entry) throw new Error('storage_object_missing');
        return [entry.bytes];
      },
      delete: async ({ ignoreNotFound }: { ignoreNotFound?: boolean } = {}) => {
        if (!files.has(key) && !ignoreNotFound) throw new Error('storage_object_missing');
        files.delete(key);
      },
    }),
  };
  return { bucket, has: (key: string) => files.has(key) };
}

function priorCandidateProfile() {
  return {
    userId: USER_ID,
    status: 'ready',
    parserVersion: 1,
    sourceType: 'candidate_profile',
    sourceId: USER_ID,
    cvDocument: { fileName: 'CV_precedente.pdf', sourceType: 'candidate_profile', sourceId: USER_ID },
    profile: { workPosition: 'Ruolo precedente' },
  };
}

describe('candidate profile CV replacement persistence', () => {
  it('replaces the profile projection from a synthetic PDF without changing a submitted application', async () => {
    const submittedApplication = {
      userId: USER_ID,
      submissionStatus: 'submitted',
      cvStorageKey: SENT_APPLICATION_KEY,
      cvFileName: 'CV_inviato.pdf',
    };
    const store = createDb({
      [`user_cv_profiles/${USER_ID}`]: {
        userId: USER_ID,
        status: 'ready',
        sourceType: 'assisted_application',
        sourceId: 'order-test-123',
        cvDocument: { fileName: 'CV_inviato.pdf', sourceType: 'assisted_application', sourceId: 'order-test-123' },
        profile: { workPosition: 'Ruolo precedente' },
      },
      'assisted_applications/order-test-123': submittedApplication,
    });
    const objects = createBucket({
      [NEW_KEY]: { bytes: syntheticPdf() },
      [SENT_APPLICATION_KEY]: { bytes: syntheticPdf() },
    });

    const result = await processProfileCvUpload({
      db: store.db as unknown as Firestore,
      bucket: objects.bucket,
      userId: USER_ID,
      storageKey: NEW_KEY,
      sourceId: NEW_SOURCE_ID,
      fileName: 'CV_aggiornato.pdf',
    });

    expect(result.status).toMatch(/^(ready|needs_review)$/);
    expect(store.read(`user_cv_profiles/${USER_ID}`)).toMatchObject({
      sourceType: 'candidate_profile',
      cvDocument: { fileName: 'CV_aggiornato.pdf', sourceType: 'candidate_profile' },
    });
    expect(store.read('assisted_applications/order-test-123')).toEqual(submittedApplication);
    expect(objects.has(NEW_KEY)).toBe(true);
    expect(objects.has(SENT_APPLICATION_KEY)).toBe(true);
  });

  // Owner rule of 2027-01-01: any format is kept, a name that does not match the bytes included.
  it.each([
    ['IMG_0001.HEIC', Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic')])],
    ['CV_aggiornato.pdf', Buffer.from('not a PDF')],
    ['curriculum', Buffer.from([1, 2, 3, 4])],
  ])('keeps a CV in any format: %s', async (fileName, bytes) => {
    const store = createDb({ [`user_cv_profiles/${USER_ID}`]: priorCandidateProfile() });
    const objects = createBucket({ [NEW_KEY]: { bytes, contentType: 'application/octet-stream' } });
    const result = await processProfileCvUpload({
      db: store.db as unknown as Firestore, bucket: objects.bucket, userId: USER_ID, storageKey: NEW_KEY, sourceId: NEW_SOURCE_ID, fileName,
    });
    expect(result.status).toMatch(/^(ready|needs_review)$/);
    expect(objects.has(NEW_KEY)).toBe(true);
    expect(store.read(`user_cv_profiles/${USER_ID}`)).toMatchObject({ cvDocument: { fileName } });
  });

  it('keeps a CV whose text cannot be read, as a profile to review', async () => {
    vi.mocked(extractCvText).mockRejectedValueOnce(new Error('password protected'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = createDb({ [`user_cv_profiles/${USER_ID}`]: priorCandidateProfile() });
    const objects = createBucket({ [NEW_KEY]: { bytes: syntheticPdf() } });
    await expect(processProfileCvUpload({
      db: store.db as unknown as Firestore, bucket: objects.bucket, userId: USER_ID, storageKey: NEW_KEY, sourceId: NEW_SOURCE_ID, fileName: 'protetto.pdf',
    })).resolves.toMatchObject({ status: 'needs_review' });
    expect(objects.has(NEW_KEY)).toBe(true);
    // Nothing of the file in the logs.
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/protetto|password/);
    warn.mockRestore();
  });

  it.each([
    ['a program', Buffer.from('MZ\u0090'), 'candidate_cv_file_is_program'],
    ['an empty file', Buffer.alloc(0), 'candidate_cv_file_empty'],
  ])('refuses only %s, and keeps the previous CV', async (_, bytes, error) => {
    const priorProfile = priorCandidateProfile();
    const priorSource = { userId: USER_ID, cvStorageKey: OLD_PROFILE_KEY, cvFileName: 'CV_precedente.pdf' };
    const store = createDb({
      [`user_cv_profiles/${USER_ID}`]: priorProfile,
      [`candidate_cv_sources/${USER_ID}`]: priorSource,
    });
    const objects = createBucket({
      [NEW_KEY]: { bytes },
      [OLD_PROFILE_KEY]: { bytes: syntheticPdf() },
    });

    await expect(processProfileCvUpload({
      db: store.db as unknown as Firestore,
      bucket: objects.bucket,
      userId: USER_ID,
      storageKey: NEW_KEY,
      sourceId: NEW_SOURCE_ID,
      fileName: 'CV_aggiornato.pdf',
    })).rejects.toThrow(error);

    expect(store.read(`user_cv_profiles/${USER_ID}`)).toEqual(priorProfile);
    expect(store.read(`candidate_cv_sources/${USER_ID}`)).toEqual(priorSource);
    expect(objects.has(OLD_PROFILE_KEY)).toBe(true);
    expect(objects.has(NEW_KEY)).toBe(false);
  });

  it('rolls back a failed Firestore save and keeps the previous source and file', async () => {
    const priorProfile = priorCandidateProfile();
    const priorSource = { userId: USER_ID, cvStorageKey: OLD_PROFILE_KEY, cvFileName: 'CV_precedente.pdf' };
    const store = createDb({
      [`user_cv_profiles/${USER_ID}`]: priorProfile,
      [`candidate_cv_sources/${USER_ID}`]: priorSource,
    }, true);
    const objects = createBucket({
      [NEW_KEY]: { bytes: syntheticPdf() },
      [OLD_PROFILE_KEY]: { bytes: syntheticPdf() },
    });

    await expect(processProfileCvUpload({
      db: store.db as unknown as Firestore,
      bucket: objects.bucket,
      userId: USER_ID,
      storageKey: NEW_KEY,
      sourceId: NEW_SOURCE_ID,
      fileName: 'CV_aggiornato.pdf',
    })).rejects.toThrow('candidate_cv_profile_save_failed');

    expect(store.read(`user_cv_profiles/${USER_ID}`)).toEqual(priorProfile);
    expect(store.read(`candidate_cv_sources/${USER_ID}`)).toEqual(priorSource);
    expect(objects.has(OLD_PROFILE_KEY)).toBe(true);
    expect(objects.has(NEW_KEY)).toBe(false);
  });
});
