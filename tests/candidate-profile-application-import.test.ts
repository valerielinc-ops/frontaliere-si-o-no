import { describe, expect, it, vi } from 'vitest';
import {
  authorizeProfileApplicationImport, backfillAuthorizedApplicationCv, deleteImportedProfileCv, downloadImportedProfileCv, importableApplicationCv, importApplicationCvIntoProfile, PROFILE_APPLICATION_IMPORT_VERSION, saveCandidateProfileFile,
} from '../functions/src/candidateProfileApplicationImport.js';

const orderId = 'test-order';
const uid = 'test-candidate';
const key = `assisted-application-uploads/${orderId}/CV.pdf`;
const order = {
  userId: uid,
  paymentStatus: 'paid',
  consentVersion: 'assisted-application-v3',
  consentedAt: 1,
  cvStorageKey: key,
};

describe('candidate profile application import source', () => {
  it('accepts an owned, paid single application with a verified order-scoped reference', () => {
    expect(importableApplicationCv(order, uid, orderId)).toBe(key);
  });

  it.each([
    { userId: 'another-user' },
    { paymentStatus: 'pending' },
    { consentedAt: null },
    { billingMode: 'application_concierge' },
    { retentionPurgingAt: 1 },
    { retentionPurgedAt: 1 },
    { cvStorageKey: 'assisted-application-uploads/another-order/CV.pdf' },
    { cvStorageKey: `assisted-application-uploads/${orderId}/../CV.pdf` },
  ])('rejects an ineligible order or storage reference %#', (patch) => {
    expect(importableApplicationCv({ ...order, ...patch }, uid, orderId)).toBeNull();
  });
});

it('keeps one private copy across retries and leaves extracted data and the order intact', async () => {
  const profile = { userId: uid, profile: { skills: ['SQL'] } };
  const records = new Map<string, unknown>([
    [`assisted_applications/${orderId}`, order],
    [`user_cv_profiles/${uid}`, profile],
  ]);
  const ref = (path: string) => ({
    path,
    get: async () => ({ exists: records.has(path), data: () => records.get(path) }),
    update: vi.fn(async () => {}),
  });
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ref(`${name}/${id}`),
      where: () => ({ get: async () => ({ docs: [{ id: orderId, data: () => order }] }) }),
    }),
    runTransaction: async (callback: (tx: unknown) => Promise<unknown>) => callback({
      get: (document: ReturnType<typeof ref>) => document.get(),
      update: ({ path }: ReturnType<typeof ref>, value: Record<string, unknown>) => {
        const current = records.get(path) as { savedCv: Record<string, unknown> };
        if (value['savedCv.deleting']) current.savedCv.deleting = true;
        else records.set(path, { ...current, ...value });
      },
      set: ({ path }: ReturnType<typeof ref>, value: object) => {
        records.set(path, { ...records.get(path) as object, ...value });
      },
    }),
  };
  const bytes = Buffer.from('%PDF-1.7\n');
  const save = vi.fn();
  const remove = vi.fn();
  const bucket = { file: vi.fn((path: string) => path === key
    ? { getMetadata: async () => [{ size: bytes.length }], download: async () => [bytes] }
    : { save, delete: remove, download: async () => [bytes], getMetadata: async () => [{ size: bytes.length, contentType: 'application/pdf' }] }) };
  const input = { db, bucket, userId: uid, orderId, consentVersion: PROFILE_APPLICATION_IMPORT_VERSION };

  await expect(importApplicationCvIntoProfile({ ...input, consentVersion: order.consentVersion }))
    .resolves.toEqual({ status: 'unavailable' });
  await expect(backfillAuthorizedApplicationCv(input)).resolves.toEqual({ status: 'unavailable' });
  await expect(authorizeProfileApplicationImport(input)).resolves.toBe(true);
  await expect(backfillAuthorizedApplicationCv(input)).resolves.toEqual({ status: 'saved' });
  await expect(backfillAuthorizedApplicationCv(input)).resolves.toEqual({ status: 'already_saved' });

  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith(bytes, expect.objectContaining({ contentType: 'application/pdf' }));
  expect(records.get(`user_cv_profiles/${uid}`)).toMatchObject({
    profile: profile.profile,
    savedCv: {
      storageKey: expect.stringMatching(/^candidate-cv-profiles\/test-candidate\//),
      sourceId: orderId,
      consentVersion: PROFILE_APPLICATION_IMPORT_VERSION,
    },
  });
  await expect(downloadImportedProfileCv(input)).resolves.toMatchObject({
    status: 'ready', base64: bytes.toString('base64'),
  });
  const replacement = { ...input, fileId: 'test-replacement-file', fileName: 'new.pdf' };
  // Only an empty file and a program are turned down (owner rule of 2027-01-01); the bytes name the file, not its extension.
  for (const refused of [Buffer.alloc(0), Buffer.from('MZ\u0090')]) {
    const refusing = { file: () => ({ getMetadata: async () => [{ size: refused.length }], download: async () => [refused] }) };
    await expect(saveCandidateProfileFile({ ...replacement, bucket: refusing })).resolves.toEqual({ status: 'invalid_file' });
  }
  await expect(saveCandidateProfileFile({ ...replacement, fileName: 'new.docx' })).resolves.toEqual({ status: 'saved' });
  expect(records.get(`user_cv_profiles/${uid}`)).toMatchObject({
    profile: profile.profile,
    savedCv: { storageKey: `candidate-cv-profiles/${uid}/test-replacement-file`, fileName: 'CV.pdf', sourceType: 'candidate_profile' },
  });
  await expect(downloadImportedProfileCv(input)).resolves.toMatchObject({ status: 'ready' });
  await expect(deleteImportedProfileCv(input)).resolves.toEqual({ deleted: true });
  await expect(deleteImportedProfileCv(input)).resolves.toEqual({ deleted: true });
  await expect(downloadImportedProfileCv(input)).resolves.toEqual({ status: 'unavailable' });
  await expect(backfillAuthorizedApplicationCv(input)).resolves.toEqual({ status: 'unavailable' });
  expect(remove).toHaveBeenCalledTimes(2);
  expect(records.get(`user_cv_profiles/${uid}`)).toMatchObject({ savedCv: null, profile: profile.profile });
  expect(records.get(`assisted_applications/${orderId}`)).toEqual(order);
});
