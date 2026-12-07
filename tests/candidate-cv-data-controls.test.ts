import { expect, it, vi } from 'vitest';
import { editCandidateCvFields, readCandidateProposalCvEvidence } from '../functions/src/candidateCvProfile.js';
import { FieldValue } from 'firebase-admin/firestore';

it('edits and deletes extracted CV fields without changing the file or saved answers', async () => {
  const file = { storageKey: 'candidate-cv-profiles/test-user/test-file' };
  const answers = { stable: { answer: 'example' } };
  const member = { id: 'cv-family-0', relationship: 'child', liveTogether: true, dependent: true };
  const record: Record<string, any> = {
    userId: 'test-user', savedCv: file, confirmedProfileAnswers: answers,
    profile: { skills: ['SQL'], headline: 'Original title', searchText: 'SQL Original title', familyMembersList: [member] },
  };
  const deleteConstructor = FieldValue.delete().constructor;
  const db = {
    collection: () => ({ doc: () => ({}) }),
    runTransaction: async (run: (tx: any) => Promise<unknown>) => run({
      get: async () => ({ data: () => record }),
      update: (_ref: unknown, values: Record<string, any>) => {
        for (const [key, value] of Object.entries(values)) {
          if (value instanceof deleteConstructor) delete record[key];
          else record[key] = value;
        }
      },
    }),
  };
  const context = { db, userId: 'test-user', nowMs: Date.now() };
  await expect(editCandidateCvFields({ ...context, action: 'edit', field: 'savedCv', value: 'tampered' })).resolves.toEqual({ updated: false });
  const family = { ...context, field: 'familyMembersList', memberId: member.id };
  await expect(editCandidateCvFields({ ...family, action: 'edit', value: { ...member, dependent: false } }))
    .resolves.toEqual({ updated: true });
  expect(record.profile.familyMembersList).toEqual([{ ...member, dependent: false }]);
  await expect(editCandidateCvFields({ ...family, action: 'delete' })).resolves.toEqual({ updated: true });
  expect(record.profile.familyMembersList).toEqual([]);
  expect(record.cvFamilyMemberDecisions[member.id]).toMatchObject({ deleted: true });
  await expect(editCandidateCvFields({ ...context, action: 'edit', field: 'skills', value: ['TypeScript'] })).resolves.toEqual({ updated: true });
  await expect(editCandidateCvFields({ ...context, action: 'delete', field: 'headline' })).resolves.toEqual({ updated: true });
  expect(record.profile).toEqual({ skills: ['TypeScript'], searchText: 'TypeScript', familyMembersList: [] });
  expect(record.cvFieldDecisions.headline).toMatchObject({ deleted: true, confirmedAt: context.nowMs });
  await expect(editCandidateCvFields({ ...context, action: 'delete_all' })).resolves.toEqual({ updated: true });
  expect(record.profile).toBeUndefined();
  expect(record.savedCv).toEqual(file);
  expect(record.confirmedProfileAnswers).toEqual(answers);
  expect(record.cvDataDeletedAt).toBe(context.nowMs);
});


it('reads replacement CV evidence while honoring deleted and candidate-edited fields', async () => {
  const userId = 'test-user';
  const storageKey = `candidate-cv-profiles/${userId}/replacement-file-1`;
  const bytes = Buffer.from('%PDF-1.7\n');
  const file = vi.fn(() => ({ getMetadata: async () => [{ size: bytes.length }], download: async () => [bytes] }));
  const extractText = vi.fn(async () => [
    'Test Candidate', 'Mechanical Engineer', 'candidate@example.test',
    'Skills', 'AutoCAD, SolidWorks', 'Languages', 'Italian', 'Workplace: Lugano',
  ].join('\n'));
  const profile = { skills: ['CAD review'], workplace: 'Previous location' };
  const profileRecord = {
    userId, profile, savedCv: { storageKey }, cvFieldDecisions: {
      skills: { deleted: false }, workplace: { deleted: true },
    },
  };
  const input = { userId, profileRecord, bucket: { file }, extractText };
  expect(await readCandidateProposalCvEvidence(input)).toMatchObject({
    skills: ['CAD review'], workPosition: 'Mechanical Engineer', extractedTextAvailable: true,
  });
  const result = await readCandidateProposalCvEvidence(input);
  expect(result).not.toHaveProperty('workplace');
  expect(result).not.toHaveProperty('email');
  expect(profile).toEqual({ skills: ['CAD review'], workplace: 'Previous location' });
  await expect(readCandidateProposalCvEvidence({ ...input, profileRecord: { ...profileRecord, cvDataDeletedAt: Date.now() } }))
    .resolves.toBeNull();
  expect(file).toHaveBeenCalledTimes(2);
  expect(file).toHaveBeenCalledWith(storageKey);
});
