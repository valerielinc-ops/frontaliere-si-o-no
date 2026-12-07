import { expect, it, vi } from 'vitest';
import { authorizeProfileApplicationImport, deleteCandidateApplicationProfile } from '../functions/src/candidateProfileApplicationImport.js';
import { enrichCandidateProfileFromCv } from '../functions/src/candidateCvProfile.js';

it('erases the profile and fences retries while deleting only the owner CV namespace', async () => {
  const userId = 'test-candidate';
  const path = 'user_cv_profiles/' + userId;
  const records = new Map<string, Record<string, unknown>>([
    [path, { userId, profile: { skills: ['SQL'] }, confirmedProfileAnswers: { answer: 'yes' } }],
    ['candidate_job_profiles/' + userId, { skills: ['SQL'] }],
    ['candidate_cv_sources/' + userId, { userId }],
    ['assisted_applications/sample-order', { userId, cvStorageKey: 'assisted-application-uploads/sample-order/cv.pdf' }],
  ]);
  type Ref = { path: string };
  const db = {
    collection: (name: string) => ({ doc: (id: string) => ({ path: name + '/' + id }) }),
    runTransaction: async (run: (tx: any) => Promise<unknown>) => run({
      get: async (ref: Ref) => ({ exists: records.has(ref.path), data: () => records.get(ref.path) }),
      set: (ref: Ref, value: Record<string, unknown>) => records.set(ref.path, value),
      delete: (ref: Ref) => records.delete(ref.path),
    }),
  };
  const bucket = { deleteFiles: vi.fn().mockRejectedValueOnce(new Error('temporary')).mockResolvedValue(undefined) };
  const input = { db, bucket, userId, nowMs: Date.now() };
  await expect(deleteCandidateApplicationProfile(input)).rejects.toThrow('temporary');
  expect(records.get(path)).toEqual({ userId, profileDeletedAt: input.nowMs, profileDeletionPending: true });
  await expect(authorizeProfileApplicationImport({ db, userId })).resolves.toBe(false);
  await expect(enrichCandidateProfileFromCv({
    db, bucket, userId, sourceId: 'sample-order', sourceType: 'assisted_application',
    cvStorageKey: 'assisted-application-uploads/sample-order/cv.pdf',
  })).resolves.toMatchObject({ status: 'skipped' });

  await expect(deleteCandidateApplicationProfile(input)).resolves.toEqual({ deleted: true });
  await expect(deleteCandidateApplicationProfile(input)).resolves.toEqual({ deleted: true });
  expect(bucket.deleteFiles).toHaveBeenCalledTimes(2);
  expect(bucket.deleteFiles).toHaveBeenLastCalledWith({ prefix: 'candidate-cv-profiles/test-candidate/' });
  expect(records.get(path)).toEqual({ userId, profileDeletedAt: input.nowMs });
  expect(records.has('candidate_cv_sources/' + userId)).toBe(false);
  expect(records.has('candidate_job_profiles/' + userId)).toBe(false);
  expect(records.has('assisted_applications/sample-order')).toBe(true);
});
