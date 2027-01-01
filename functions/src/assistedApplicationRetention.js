/**
 * GDPR retention for assisted-application CVs (#6406).
 *
 * The public policy already uses a 90-day application window. This job only
 * removes files belonging to this flow, never follows an arbitrary path from
 * Firestore, and preserves an order explicitly opted into a future,
 * separately-consented talent pool.
 */

import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { ASSISTED_APPLICATIONS_COLLECTION, FOLLOWUP_DOC_ID, PORTAL_ACCOUNTS_DOC_ID } from './assistedApplicationConstants.js';
import { PLAN_REUSE_DOC_ID } from './assistedApplicationPlanReuse.js';
import { ASSISTED_APPLICATION_STORAGE_BUCKET } from './assistedApplicationCvCheck.js';
import { SUBMISSION_DOC_ID } from './assistedApplicationSubmissionGuard.js';
import { CONTACTS_DOC_ID } from './applicationContactsStore.js';
import { RECEIVED_FILES_DOC_ID } from './assistedApplicationReceivedFiles.js';
import { chargeIsOpen, closeUnsentCharge, purgePaymentSecrets } from './assistedApplicationSubmissionCharge.js';

export const ASSISTED_APPLICATION_RETENTION_DAYS = 90;

const ASSISTED_STORAGE_PREFIX = 'assisted-application-uploads/';
const RETENTION_PAGE_SIZE = 500;
const STORAGE_BUCKET = ASSISTED_APPLICATION_STORAGE_BUCKET;

function timestampMillis(value) {
  if (value && typeof value.toMillis === 'function') {
    const result = value.toMillis();
    return Number.isFinite(result) ? result : null;
  }
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  return null;
}

function retentionAnchor(order) {
  if (order?.refundedAt != null) return order.refundedAt;
  if (order?.submissionStatus === 'ready_for_manual_submission' && order.submittedAt != null) {
    return order.submittedAt;
  }
  // An order that only received files by e-mail, never a CV, counts from the last of them.
  return order?.cvUploadedAt ?? order?.cvReuseOrphanAt ?? order?.emailFilesReceivedAt ?? null;
}

/**
 * The order is kept for the talent pool: the consent is given and the purge has not run. The «inviata»
 * link of such an order lasts while this holds (owner decision 2026-10-05, «Fino a fine consenso»).
 * As of 2026-10-05 no code writes `talentPoolConsent`: the consent, its withdrawal and its duration are
 * not modelled yet (one boolean, no end date). Withdrawn = no longer true; the order then falls back to
 * the retention below.
 */
export function talentPoolConsentActive(order) {
  return order?.talentPoolConsent === true && order.retentionPurgedAt == null;
}

/**
 * When the purge below is due to delete the order's files and data (its anchor plus the retention days),
 * or null when it never is (no anchor, the talent pool). The «inviata» e-mail's link to the candidate's
 * documents lasts until then (owner decision 2026-10-03); for the talent pool, as long as the consent
 * (talentPoolConsentActive, owner decision 2026-10-05).
 * @returns {number|null} epoch ms
 */
export function retentionPurgeDueAt(order, retentionDays = ASSISTED_APPLICATION_RETENTION_DAYS) {
  if (order?.talentPoolConsent === true) return null;
  const anchorMillis = timestampMillis(retentionAnchor(order));
  return anchorMillis === null ? null : anchorMillis + retentionDays * 86400000;
}

function storageKeyForOrder(orderId, value) {
  const key = String(value || '');
  const prefix = `${ASSISTED_STORAGE_PREFIX}${orderId}/`;
  if (!key.startsWith(prefix) || key.length > 600) return null;
  const fileName = key.slice(prefix.length);
  return /^[A-Za-z0-9._-]+$/.test(fileName) ? key : null;
}

/** Persist the retention embargo before deleting any payload or shared answer evidence. */
export async function beginAssistedApplicationRetentionPurge({ db, orderRef, orderId, cutoffMillis }) {
  return db.runTransaction(async transaction => {
    const snapshot = await transaction.get(orderRef);
    if (!snapshot.exists) return null;
    const order = snapshot.data() || {};
    const anchorMillis = timestampMillis(retentionAnchor(order));
    if (order.retentionPurgedAt != null || order.talentPoolConsent === true
      || anchorMillis === null || anchorMillis >= cutoffMillis) return null;
    const rawKeys = [order.cvStorageKey, order.coverLetterStorageKey]
      .map(value => String(value || '').trim()).filter(Boolean);
    const keys = rawKeys.map(value => storageKeyForOrder(orderId, value)).filter(Boolean);
    if (keys.length !== rawKeys.length) return { invalidStorageReference: true };
    if (order.retentionPurgingAt == null) transaction.set(orderRef, {
      retentionPurgingAt: FieldValue.serverTimestamp(), automationDueAt: null, followupDueAt: null,
    }, { merge: true });
    return { order, keys };
  });
}

async function candidateDocs(collection, field, cutoff) {
  const candidates = [];
  let cursor = null;

  while (true) {
    let query = collection.where(field, '<', cutoff).orderBy(field);
    if (cursor) query = query.startAfter(cursor);
    const snapshot = await query.limit(RETENTION_PAGE_SIZE).get();
    const docs = snapshot.docs || [];
    candidates.push(...docs.filter((doc) => doc.data()?.retentionPurgedAt == null));
    if (docs.length < RETENTION_PAGE_SIZE) break;

    const nextCursor = docs[docs.length - 1];
    if (!nextCursor || nextCursor.id === cursor?.id) break;
    cursor = nextCursor;
  }

  return candidates;
}

/**
 * The automated flow (assistedApplicationAutomation.js) adds more personal
 * data next to the CV: generated cover letters and encrypted run evidence in
 * the order's Storage folder, the AI draft (profile, CV text) and the flow
 * (answers, feedback) and the people proposed as contacts («Chi contattare in azienda», third parties' public
 * data) in private subcollections, and the opens and clicks of
 * the candidate's e-mails (assistedApplicationEmailEvents.js). They share the
 * CV's retention: the whole order folder and those documents go with it.
 */
async function purgeAutomationData(bucket, orderRef, orderId, db, order, nowMs) {
  if (typeof bucket.deleteFiles === 'function') {
    await bucket.deleteFiles({ prefix: `${ASSISTED_STORAGE_PREFIX}${orderId}/` });
  }
  if (typeof orderRef?.collection !== 'function') return;
  for (const [collection, id] of [['ai_drafts', 'current'], ['automation', 'flow'], ['automation', SUBMISSION_DOC_ID], ['automation', 'portal_verification'], ['automation', 'intake'], ['automation', PORTAL_ACCOUNTS_DOC_ID], ['automation', FOLLOWUP_DOC_ID], ['automation', PLAN_REUSE_DOC_ID], ['automation', CONTACTS_DOC_ID], ['automation', RECEIVED_FILES_DOC_ID]]) {
    await orderRef.collection(collection).doc(id).delete();
  }
  for (const name of ['automation_events', 'inbox', 'email_events', 'candidate_replies']) {
    const docs = await orderRef.collection(name).get();
    for (const doc of docs.docs || []) await doc.ref.delete();
  }
  // This copy follows the source order's consent and retention window as well.
  const { purgeCandidateAnswerEvidence } = await import('./assistedApplicationAnswerEvidence.js');
  await purgeCandidateAnswerEvidence({ db, userId: order.userId, orderId, nowMs });
  // The remembered free-text answers confirmed on this order follow it as well (never what a newer order confirmed).
  const { purgeAnswerMemoryForOrder } = await import('./assistedApplicationAnswerMemory.js');
  await purgeAnswerMemoryForOrder({ db, userId: order.userId, orderId });
}

/**
 * Delete expired assisted-application files and clear their references.
 * @param {number} [retentionDays]
 * @param {number} [nowMs]
 * @returns {Promise<{purged:number, skipped:number, failed:number}>}
 */
export async function purgeExpiredAssistedApplicationFiles(
  retentionDays = ASSISTED_APPLICATION_RETENTION_DAYS,
  nowMs = Date.now(),
) {
  if (!Number.isFinite(retentionDays) || retentionDays < 0) {
    throw new Error('invalid_assisted_application_retention_days');
  }
  const firestore = getFirestore();
  const cutoffMillis = nowMs - retentionDays * 86400000;
  const cutoff = Timestamp.fromMillis(cutoffMillis);
  const collection = firestore.collection(ASSISTED_APPLICATIONS_COLLECTION);
  const [submittedDocs, refundedDocs, uploadedDocs, orphanedDocs, emailedDocs] = await Promise.all([
    candidateDocs(collection, 'submittedAt', cutoff),
    candidateDocs(collection, 'refundedAt', cutoff),
    candidateDocs(collection, 'cvUploadedAt', cutoff),
    candidateDocs(collection, 'cvReuseOrphanAt', cutoff),
    candidateDocs(collection, 'emailFilesReceivedAt', cutoff),
  ]);

  const candidates = new Map();
  for (const snapshot of [
    ...submittedDocs,
    ...refundedDocs,
    ...uploadedDocs,
    ...orphanedDocs,
    ...emailedDocs,
  ]) {
    candidates.set(snapshot.id, snapshot);
  }

  const bucket = getStorage().bucket(STORAGE_BUCKET);
  let purged = 0;
  let skipped = 0;
  let failed = 0;

  for (const snapshot of candidates.values()) {
    const order = snapshot.data() || {};
    const anchorMillis = timestampMillis(retentionAnchor(order));
    if (order.talentPoolConsent === true || anchorMillis === null || anchorMillis >= cutoffMillis) {
      skipped += 1;
      continue;
    }

    // «Paga dopo»: while a charge of a SENT order is due, running or uncertain, the order (and its card) is kept.
    // An order that was never sent past the retention term owes nothing: the charge is closed (card off) and the
    // purge goes on. A charge running or of unknown outcome is never closed here (closeUnsentCharge says no).
    if (chargeIsOpen(order)) {
      let closed = false;
      if (order.submissionStatus !== 'submitted') {
        try {
          closed = await closeUnsentCharge({ db: firestore, orderId: snapshot.id, reason: 'retention_expired', nowMs });
        } catch (error) {
          console.error('[purgeExpiredAssistedApplicationFiles] charge close failed', snapshot.id, error?.name, error?.status ?? '');
        }
      }
      if (!closed) { skipped += 1; continue; }
    }

    try {
      // The transaction fences answer-ledger writers before this run deletes
      // the ledger. If a later step fails, the persisted marker lets the next
      // retention run resume the idempotent purge without reopening writes.
      const purge = await beginAssistedApplicationRetentionPurge({ db: firestore, orderRef: snapshot.ref,
        orderId: snapshot.id, cutoffMillis });
      if (!purge) { skipped += 1; continue; }
      if (purge.invalidStorageReference) {
        skipped += 1;
        console.error('[purgeExpiredAssistedApplicationFiles] invalid storage reference', snapshot.id);
        continue;
      }
      const currentOrder = purge.order;
      const keys = purge.keys;
      for (const key of keys) {
        await bucket.file(key).delete({ ignoreNotFound: true });
      }
      await purgeAutomationData(bucket, snapshot.ref, snapshot.id, firestore, currentOrder, nowMs);
      // The card token and SumUp customer go with the order: card switched off first, a failure retries next run.
      const secrets = await purgePaymentSecrets({ db: firestore, orderId: snapshot.id, nowMs });
      if (secrets.reason === 'card_still_on' || secrets.reason === 'charge_open') throw new Error(`payment_secrets_${secrets.reason}`);
      if (currentOrder.candidateAlias?.address) {
        const { removeOrderAlias } = await import('./assistedApplicationAlias.js');
        await removeOrderAlias({ db: firestore, order: currentOrder, orderId: snapshot.id, bucket, nowMs });
      }
      await snapshot.ref.set({
        cvStorageKey: null,
        cvUploadedAt: null,
        cvReuseOrphanAt: null,
        emailFilesReceivedAt: null,
        coverLetterStorageKey: null,
        automationDueAt: null,
        followupDueAt: null,
        interviewPrep: null,
        candidateAlias: null,
        // What we sent the employer (assistedApplicationOutboundMail.js).
        outboundMail: null,
        ...(currentOrder.unpaidWithdrawal ? {
          unpaidWithdrawal: { to: null, subject: null, messageId: null, sentMessageId: null, preview: null },
        } : {}),
        emailEngagement: null,
        employerResponse: null,
        employerReplies: 0,
        lastEmployerReplyAt: null,
        lastEmployerReplyCategory: null,
        // Start date, workload and languages the candidate stated by e-mail (assistedApplicationCandidateReply.js).
        candidateStatements: null,
        // The links given with the CV (lib/candidateLinks.js) go with it.
        candidateLinks: null,
        retentionPurgingAt: null,
        retentionPurgedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      purged += 1;
    } catch (error) {
      failed += 1;
      console.error(
        '[purgeExpiredAssistedApplicationFiles]',
        snapshot.id,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  // Messages of a candidate's own address still waiting for an order (assistedApplicationUnmatchedInbox.js).
  try {
    const { purgeExpiredUnmatched } = await import('./assistedApplicationUnmatchedInbox.js');
    await purgeExpiredUnmatched({ db: firestore, bucket, nowMs });
  } catch (error) {
    console.error('[purgeExpiredAssistedApplicationFiles] unmatched queue', error instanceof Error ? error.message : String(error));
  }

  return { purged, skipped, failed };
}
