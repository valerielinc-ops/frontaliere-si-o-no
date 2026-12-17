import { randomUUID } from 'node:crypto';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import {
  ASSISTED_APPLICATION_ORDER_ID_RE, ASSISTED_APPLICATIONS_COLLECTION, hasAssistedApplicationConsent,
  isAssistedApplicationOrderActive,
} from './assistedApplicationConstants.js';
import { ASSISTED_APPLICATION_STORAGE_BUCKET, detectCvFileType } from './assistedApplicationCvCheck.js';

import { APPLICATION_INTENT_ACCOUNT_TOMBSTONES_COLLECTION } from './applicationIntentPrivacy.js';

export const PROFILE_APPLICATION_IMPORT_VERSION = 'candidate-profile-application-import-v1';
const CONTENT_TYPES = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const MAX_CV_BYTES = 5 * 1024 * 1024;

export function importableApplicationCv(order, userId, orderId) {
  if (!userId || typeof orderId !== 'string' || !ASSISTED_APPLICATION_ORDER_ID_RE.test(orderId) || order?.userId !== userId
    || order.billingMode === 'application_concierge' || !isAssistedApplicationOrderActive(order)
    || !hasAssistedApplicationConsent(order) || order.retentionPurgingAt != null
    || order.retentionPurgedAt != null) return null;

  const prefix = `assisted-application-uploads/${orderId}/`;
  const key = order.cvStorageKey;
  if (typeof key !== 'string' || !key.startsWith(prefix)
    || !/^(?!\.{1,2}$)[A-Za-z0-9._-]{1,255}$/.test(key.slice(prefix.length))) return null;
  return key;
}

export function hasProfileImportAuthorization(profile) {
  return profile?.applicationImportAuthorization?.version === PROFILE_APPLICATION_IMPORT_VERSION
    && profile.applicationImportAuthorization.confirmedAt != null;
}

function canAutomaticallyImportCv(profile) {
  return hasProfileImportAuthorization(profile) && profile.savedCv !== null;
}

export async function authorizeProfileApplicationImport({ db, userId }) {
  const profile = db.collection('user_cv_profiles').doc(userId);
  const deletion = db.collection(APPLICATION_INTENT_ACCOUNT_TOMBSTONES_COLLECTION).doc(userId);
  return db.runTransaction(async tx => {
    const [current, deleted] = await Promise.all([tx.get(profile), tx.get(deletion)]);
    if (deleted.exists || current.data()?.profileDeletionPending === true) return false;
    if (!hasProfileImportAuthorization(current.data())) tx.set(profile, {
      userId, ...(current.data()?.profileDeletedAt != null ? { profileDeletedAt: FieldValue.delete() } : {}),
      applicationImportAuthorization: {
        version: PROFILE_APPLICATION_IMPORT_VERSION, confirmedAt: Timestamp.now(),
      },
    }, { merge: true });
    return true;
  });
}

export async function backfillAuthorizedApplicationCv({ db, userId, bucket }) {
  const profile = (await db.collection('user_cv_profiles').doc(userId).get()).data();
  if (!canAutomaticallyImportCv(profile)) return { status: 'unavailable' };
  if (profile.savedCv || profile.cvDocument?.sourceType === 'candidate_profile') return { status: 'already_saved' };

  const { docs } = await db.collection(ASSISTED_APPLICATIONS_COLLECTION).where('userId', '==', userId).get();
  const uploadedAt = order => Number(order.cvUploadedAt?.toMillis?.() ?? order.cvUploadedAt) || 0;
  const candidates = docs.map(doc => ({ id: doc.id, order: doc.data() }))
    .filter(({ id, order }) => importableApplicationCv(order, userId, id))
    .sort((a, b) => uploadedAt(b.order) - uploadedAt(a.order) || a.id.localeCompare(b.id));
  for (const { id } of candidates) {
    try {
      const result = await importApplicationCvIntoProfile({
        db, bucket, userId, orderId: id, consentVersion: PROFILE_APPLICATION_IMPORT_VERSION, automatic: true,
      });
      if (result.status === 'saved' || result.status === 'already_saved') return result;
    } catch (error) {
      if (Number(error?.code) !== 404) throw error;
    }
  }
  return { status: 'unavailable' };
}

/** Save the original independently of the order; the caller authenticates the owner. */
export async function importApplicationCvIntoProfile({ db, bucket, userId, orderId, consentVersion, automatic = false }) {
  if (!userId || typeof orderId !== 'string' || !ASSISTED_APPLICATION_ORDER_ID_RE.test(orderId)
    || consentVersion !== PROFILE_APPLICATION_IMPORT_VERSION) return { status: 'unavailable' };
  const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  const profileRef = db.collection('user_cv_profiles').doc(userId);
  const deletedAccountRef = db.collection(APPLICATION_INTENT_ACCOUNT_TOMBSTONES_COLLECTION).doc(userId);
  const [orderSnapshot, profileSnapshot] = await Promise.all([orderRef.get(), profileRef.get()]);
  const order = orderSnapshot.data();
  const key = importableApplicationCv(order, userId, orderId);
  if (!key) return { status: 'unavailable' };
  const profile = profileSnapshot.data();
  if (automatic && !canAutomaticallyImportCv(profile)) return { status: 'unavailable' };
  if (profile?.savedCv || profile?.cvDocument?.sourceType === 'candidate_profile') return { status: 'already_saved' };

  const storage = bucket || getStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET);
  const input = storage.file(key);
  const [metadata] = await input.getMetadata();
  const size = Number(metadata?.size);
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_CV_BYTES) return { status: 'invalid_file' };
  const [bytes] = await input.download();
  const type = detectCvFileType(bytes.subarray(0, 8));
  const contentType = CONTENT_TYPES[type];
  if (!contentType || bytes.length !== size) return { status: 'invalid_file' };

  const storageKey = `candidate-cv-profiles/${userId}/${randomUUID()}`;
  const destination = storage.file(storageKey);
  await destination.save(bytes, { contentType, resumable: false, preconditionOpts: { ifGenerationMatch: 0 } });
  const savedCv = {
    storageKey,
    fileName: `CV.${type}`,
    sourceType: 'assisted_application',
    sourceId: orderId,
    originalUploadedAt: order.cvUploadedAt ?? null,
    confirmedAt: Timestamp.now(),
    consentVersion,
  };

  try {
    const result = await db.runTransaction(async transaction => {
      const [latestProfile, latestOrder, deletion] = await Promise.all([
        transaction.get(profileRef), transaction.get(orderRef), transaction.get(deletedAccountRef),
      ]);
      if (deletion.exists || latestProfile.data()?.profileDeletedAt != null || (automatic && !canAutomaticallyImportCv(latestProfile.data()))) return { status: 'unavailable' };
      if (latestProfile.data()?.savedCv || latestProfile.data()?.cvDocument?.sourceType === 'candidate_profile') return { status: 'already_saved' };
      if (latestProfile.updateTime?.toMillis() !== profileSnapshot.updateTime?.toMillis()
        || importableApplicationCv(latestOrder.data(), userId, orderId) !== key) return { status: 'unavailable' };
      transaction.set(profileRef, { userId, savedCv, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return { status: 'saved' };
    });
    if (result.status !== 'saved') await destination.delete({ ignoreNotFound: true });
    return result;
  } catch (error) {
    // A lost transaction response can hide a successful commit.
    const latest = await profileRef.get();
    if (latest.data()?.savedCv?.storageKey === storageKey) return { status: 'saved' };
    await destination.delete({ ignoreNotFound: true });
    throw error;
  }
}

function ownedSavedCv(profile, userId) {
  const file = profile?.savedCv;
  const prefix = `candidate-cv-profiles/${userId}/`;
  return profile?.userId === userId && typeof file?.storageKey === 'string'
    && file.storageKey.startsWith(prefix) && /^[A-Za-z0-9_-]{16,80}$/.test(file.storageKey.slice(prefix.length))
    ? file : null;
}

export async function downloadImportedProfileCv({ db, bucket, userId }) {
  const ref = db.collection('user_cv_profiles').doc(userId);
  const saved = ownedSavedCv((await ref.get()).data(), userId);
  if (!saved || saved.deleting === true) return { status: 'unavailable' };
  const storage = bucket || getStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET);
  const [bytes] = await storage.file(saved.storageKey).download();
  const type = detectCvFileType(bytes.subarray(0, 8));
  if (!(type in CONTENT_TYPES) || bytes.length > MAX_CV_BYTES) return { status: 'unavailable' };
  const current = ownedSavedCv((await ref.get()).data(), userId);
  if (current?.storageKey !== saved.storageKey || current.deleting === true) return { status: 'unavailable' };
  return { status: 'ready', fileName: `CV.${type}`, contentType: CONTENT_TYPES[type], base64: bytes.toString('base64') };
}

export async function deleteImportedProfileCv({ db, bucket, userId }) {
  const ref = db.collection('user_cv_profiles').doc(userId);
  const saved = await db.runTransaction(async tx => {
    const current = ownedSavedCv((await tx.get(ref)).data(), userId);
    if (current && current.deleting !== true) tx.update(ref, { 'savedCv.deleting': true });
    return current;
  });
  if (!saved) return { deleted: true };
  const storage = bucket || getStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET);
  await storage.file(saved.storageKey).delete({ ignoreNotFound: true });
  await db.runTransaction(async tx => {
    const current = ownedSavedCv((await tx.get(ref)).data(), userId);
    if (current?.storageKey === saved.storageKey) {
      tx.update(ref, { savedCv: null, candidateLinks: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
    }
  });
  return { deleted: true };
}

export async function saveCandidateProfileFile({ db, bucket, userId, fileId, fileName }) {
  if (!userId || typeof fileId !== 'string' || !/^[A-Za-z0-9_-]{16,80}$/.test(fileId)
    || typeof fileName !== 'string' || fileName.length > 160) return { status: 'unavailable' };
  const storageKey = `candidate-cv-profiles/${userId}/${fileId}`;
  const ref = db.collection('user_cv_profiles').doc(userId);
  const deletedRef = db.collection(APPLICATION_INTENT_ACCOUNT_TOMBSTONES_COLLECTION).doc(userId);
  const legacySourceRef = db.collection('candidate_cv_sources').doc(userId);
  const storage = bucket || getStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET);
  const file = storage.file(storageKey);
  const [metadata] = await file.getMetadata();
  const size = Number(metadata.size);
  const type = fileName.split('.').pop()?.toLowerCase();
  if (!Object.hasOwn(CONTENT_TYPES, type) || metadata.contentType !== CONTENT_TYPES[type]
    || !Number.isSafeInteger(size) || size < 1 || size > MAX_CV_BYTES) return { status: 'invalid_file' };
  const [header] = await file.download({ start: 0, end: 7 });
  if (detectCvFileType(header) !== type) return { status: 'invalid_file' };

  const result = await db.runTransaction(async tx => {
    const [snapshot, deletion, legacySnapshot] = await Promise.all([
      tx.get(ref), tx.get(deletedRef), tx.get(legacySourceRef),
    ]);
    if (deletion.exists) return { status: 'unavailable' };
    const profile = snapshot.data();
    if (profile?.profileDeletionPending === true || (snapshot.exists && profile.userId !== userId)) return { status: 'unavailable' };
    const current = ownedSavedCv(profile, userId);
    if (current?.deleting === true || profile?.retiredProfileCvKeys?.includes(storageKey)) return { status: 'unavailable' };
    if (current?.storageKey === storageKey) return { status: 'saved', obsolete: profile.retiredProfileCvKeys || [] };
    const legacy = legacySnapshot.data();
    const legacyFile = ownedSavedCv({ userId: legacy?.userId, savedCv: { storageKey: legacy?.cvStorageKey } }, userId);
    const obsolete = [...new Set([...(profile?.retiredProfileCvKeys || []), current?.storageKey, legacyFile?.storageKey])]
      .filter(key => key && key !== storageKey);
    if (legacyFile) tx.delete(legacySourceRef);
    tx.set(ref, {
      userId,
      savedCv: {
        storageKey, fileName: `CV.${type}`, sourceType: 'candidate_profile',
        confirmedAt: Timestamp.now(),
      },
      retiredProfileCvKeys: obsolete,
      profileDeletedAt: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { mergeFields: ['userId', 'savedCv', 'retiredProfileCvKeys', 'profileDeletedAt', 'updatedAt'] });
    return { status: 'saved', obsolete };
  });
  if (result.status !== 'saved') return result;
  if (result.obsolete.length) {
    const prefix = `candidate-cv-profiles/${userId}/`;
    const safe = result.obsolete.filter(key => typeof key === 'string' && key.startsWith(prefix)
      && /^[A-Za-z0-9_-]{16,80}$/.test(key.slice(prefix.length)));
    const deletions = await Promise.allSettled(safe.map(key => storage.file(key).delete({ ignoreNotFound: true })));
    const removed = safe.filter((_, index) => deletions[index].status === 'fulfilled');
    if (removed.length) await ref.update({ retiredProfileCvKeys: FieldValue.arrayRemove(...removed) });
  }
  return { status: 'saved' };
}

/** Delete the candidate profile and its private namespace while retaining an import barrier. */
export async function deleteCandidateApplicationProfile({ db, bucket, userId, nowMs = Date.now() }) {
  if (!userId || userId.includes('/')) return { deleted: false };
  const ref = db.collection('user_cv_profiles').doc(userId);
  const barrierAt = await db.runTransaction(async tx => {
    const snapshot = await tx.get(ref);
    const profile = snapshot.data();
    if (profile?.userId && profile.userId !== userId) return null;
    if (profile?.profileDeletedAt != null && profile.profileDeletionPending !== true) return 0;
    const deletedAt = profile?.profileDeletedAt ?? nowMs;
    tx.set(ref, { userId, profileDeletedAt: deletedAt, profileDeletionPending: true });
    return deletedAt;
  });
  if (barrierAt === null) return { deleted: false };
  if (!barrierAt) return { deleted: true };

  const storage = bucket || getStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET);
  await storage.deleteFiles({ prefix: `candidate-cv-profiles/${userId}/` });
  await db.runTransaction(async tx => {
    const latest = (await tx.get(ref)).data();
    if (latest?.profileDeletedAt !== barrierAt || latest.profileDeletionPending !== true) return;
    tx.delete(db.collection('candidate_cv_sources').doc(userId));
    tx.delete(db.collection('candidate_job_profiles').doc(userId));
    tx.set(ref, { userId, profileDeletedAt: barrierAt });
  });
  return { deleted: true };
}
