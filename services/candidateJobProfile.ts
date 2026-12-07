import type { UserCvProfileRecord } from '@/services/profileFirestore';

const MAX_PROFILE_CV_BYTES = 5 * 1024 * 1024;
const CV_CONTENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const skillSaveQueues = new Map<string, Promise<void>>();

async function appForOwner(uid: string) {
  const [{ getApp }, { getAuth }] = await Promise.all([
    import('@/services/firebase'),
    import('firebase/auth'),
  ]);
  const app = await getApp();
  if (getAuth(app).currentUser?.uid !== uid) throw new Error('candidate_profile_owner_mismatch');
  return app;
}

async function callProfileFunction<T>(uid: string, name: string, data: Record<string, unknown>): Promise<T> {
  const { getFunctions, httpsCallable } = await import('firebase/functions');
  const app = await appForOwner(uid);
  const callable = httpsCallable<Record<string, unknown>, T>(getFunctions(app, 'europe-west6'), name);
  const response = await callable(data);
  return response.data;
}

/** `null` means no saved list exists; an empty array is an intentional blank list. */
export async function loadCandidateJobSkills(uid: string): Promise<string[] | null> {
  if (!uid) return null;
  try {
    const { doc, getDoc, getFirestore } = await import('firebase/firestore');
    const app = await appForOwner(uid);
    const snapshot = await getDoc(doc(getFirestore(app), 'candidate_job_profiles', uid));
    if (!snapshot.exists()) return null;
    const values = snapshot.data()?.skills;
    return Array.isArray(values)
      ? values.filter((value): value is string => typeof value === 'string').map((value) => value.trim()).filter(Boolean).slice(0, 40)
      : null;
  } catch {
    return null;
  }
}

export async function saveCandidateJobSkills(uid: string, skills: string[]): Promise<void> {
  const previous = skillSaveQueues.get(uid) || Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      await callProfileFunction<{ saved: boolean }>(uid, 'saveCandidateJobProfileSkills', { skills });
    });
  skillSaveQueues.set(uid, next);
  const clearQueue = () => {
    if (skillSaveQueues.get(uid) === next) skillSaveQueues.delete(uid);
  };
  next.then(clearQueue, clearQueue);
  await next;
}

export async function uploadCandidateProfileCv(uid: string, file: File, fileOnly = false): Promise<{ status: string }> {
  const extension = file.name.split('.').pop()?.trim().toLowerCase() || '';
  const contentType = CV_CONTENT_TYPES[extension];
  if (!contentType) throw new Error('candidate_cv_unsupported_type');
  if (file.size <= 0 || file.size > MAX_PROFILE_CV_BYTES) throw new Error('candidate_cv_file_too_large');
  const app = await appForOwner(uid);
  const [{ getStorage, ref, uploadBytes }, { getFunctions, httpsCallable }] = await Promise.all([
    import('firebase/storage'),
    import('firebase/functions'),
  ]);
  const sourceId = globalThis.crypto?.randomUUID?.();
  if (!sourceId) throw new Error('candidate_cv_upload_unavailable');
  const storageKey = `candidate-cv-profiles/${uid}/${sourceId}`;
  await uploadBytes(ref(getStorage(app), storageKey), file, { contentType });
  const callable = httpsCallable<
    { storageKey: string; sourceId: string; fileName: string },
    { status: string }
  >(getFunctions(app, 'europe-west6'), 'processCandidateCvProfileUpload');
  try {
    if (fileOnly) {
      const result = await callProfileFunction<{ status: string }>(uid, 'saveCandidateCvFile', { fileId: sourceId, fileName: file.name });
      if (result.status !== 'saved') throw new Error('candidate_cv_upload_unavailable');
      return result;
    }
    const response = await callable({ storageKey, sourceId, fileName: file.name });
    return response.data;
  } catch (error) {
    try {
      const discard = httpsCallable<{ sourceId: string }, { deleted: boolean }>(
        getFunctions(app, 'europe-west6'),
        'discardCandidateCvProfileUpload',
      );
      await discard({ sourceId });
    } catch {
      // The callable also removes rejected objects; this retry covers a lost finalize response.
    }
    throw error;
  }
}

export async function reuseCandidateProfileCvForAssistedApplication(
  uid: string,
  orderId: string,
): Promise<{ status: 'reused' | 'already_uploaded'; cvStorageKey: string; cvFileName: string }> {
  return callProfileFunction<{ status: 'reused' | 'already_uploaded'; cvStorageKey: string; cvFileName: string }>(
    uid,
    'reuseCandidateProfileCvForAssistedApplication',
    { orderId },
  );
}

export async function deleteCandidateProfileCv(uid: string): Promise<void> {
  const result = await callProfileFunction<{ deleted: boolean }>(uid, 'deleteCandidateCvProfile', {});
  if (!result.deleted) throw new Error('candidate_cv_delete_unavailable');
}

export function cvSkillsFromProfile(profile: UserCvProfileRecord | null): string[] {
  const parsed = profile?.profile;
  const skills = Array.isArray(parsed?.skills) ? parsed.skills : [];
  const languages = Array.isArray(parsed?.languages) ? parsed.languages : [];
  return [...skills, ...languages]
    .filter((skill): skill is string => typeof skill === 'string' && Boolean(skill.trim()))
    .map((skill) => skill.trim())
    .filter((skill, index, list) => list.findIndex((candidate) => candidate.toLocaleLowerCase() === skill.toLocaleLowerCase()) === index)
    .slice(0, 40);
}

export function authorizeApplicationProfileImport(uid: string) {
  return callProfileFunction<{ status: string; importedAnswers: number }>(uid, 'importAssistedApplicationCv', {
    consentVersion: 'candidate-profile-application-import-v1',
  });
}

export async function downloadImportedCandidateCv(uid: string): Promise<void> {
  const result = await callProfileFunction<{ status: string; base64?: string; contentType?: string; fileName?: string }>(
    uid, 'downloadCandidateImportedCv', {},
  );
  if (result.status !== 'ready' || !result.base64 || !result.fileName) throw new Error('candidate_cv_unavailable');
  const data = Uint8Array.from(atob(result.base64), character => character.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([data], { type: result.contentType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = result.fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function deleteImportedCandidateCv(uid: string) {
  return callProfileFunction<{ deleted: boolean }>(uid, 'deleteCandidateImportedCv', {});
}

export function updateCandidateProposalEmail(uid: string, enabled: boolean, locale: string) {
  return callProfileFunction<{ enabled: boolean }>(uid, 'updateCandidateProposalEmail', { enabled, locale });
}

export async function declineCandidateProposal(uid: string, proposalId: string): Promise<void> {
  const result = await callProfileFunction<{ declined: boolean }>(uid, 'declineCandidateProposal', { proposalId });
  if (!result.declined) throw new Error('candidate_proposal_unavailable');
}

export async function editCandidateProfileAnswer(uid: string, key: string, action: 'edit' | 'confirm' | 'delete', answer?: unknown) {
  const result = await callProfileFunction<{ updated: boolean }>(uid, 'editCandidateProfileAnswer', {
    key, action, ...(action === 'edit' ? { answer } : {}),
  });
  if (!result.updated) throw new Error('candidate_answer_update_failed');
}

export async function editCandidateCvData(uid: string, action: 'edit' | 'delete' | 'delete_all', field?: string, value?: unknown, memberId?: string) {
  const result = await callProfileFunction<{ updated: boolean }>(uid, 'editCandidateCvData', {
    action, ...(field ? { field } : {}), ...(memberId ? { memberId } : {}), ...(value !== undefined ? { value } : {}),
  });
  if (!result.updated) throw new Error('candidate_cv_data_update_failed');
}

export async function deleteCandidateApplicationProfileData(uid: string) {
  const result = await callProfileFunction<{ deleted: boolean }>(uid, 'deleteCandidateApplicationProfileData', {});
  if (!result.deleted) throw new Error('candidate_application_profile_delete_failed');
}
