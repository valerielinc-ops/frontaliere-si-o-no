/**
 * The files a candidate sent by e-mail (owner rule of 2027-01-01: a document is never lost).
 *
 * Every file of a reply is kept in the order's folder and listed in `automation/received_files`, whatever the
 * order already has. A file is then one of:
 *   waiting    nobody said yet what it is for: shown on the review page and in the owner's panel;
 *   used       it became the order's CV (`usedAs`) or answers a requested document (`assignedTo`);
 *   previous   it was the CV, nothing could be read in it, and a later e-mail brought another version
 *              (`usedAs: 'previous_cv'`): kept, and the owner can still open it;
 *   removed    the candidate said it is not needed: the file is deleted, its entry stays, so the same
 *              message read twice does not bring it back.
 * What could not be kept is listed too (`missed`), with the reason: the page asks to upload it there.
 * A waiting file never leaves with an application: only the candidate, or an unmistakable match
 * (assistedApplicationEmailAttachments.js), gives it a purpose.
 */

import { createHash } from 'node:crypto';
import { cleanExtension, MAX_UPLOAD_BYTES, uploadMetadata } from './lib/uploadedFileType.js';
import { documentFilesOf, openRequiredDocuments, requiredDocumentById, requiredDocumentsFor } from './assistedApplicationExtraDocuments.js';

export const RECEIVED_FILES_DOC_ID = 'received_files';
/** More than any person sends to one order; the record stays far below the size of a document. */
export const MAX_RECEIVED_FILES = 500;
const MAX_MISSED = 40;
const MISSED_REASONS = new Set(['program', 'empty', 'storage_failed', 'message_too_large', 'too_many']);

/** What the candidate can do with one on the review page. */
export const RECEIVED_FILE_ACTIONS = new Set(['received_file_use', 'received_file_remove']);
// While the candidate reviews, or a portal waits for them, a file can still be given to a document.
const USABLE_STATES = new Set(['candidate_review', 'needs_candidate_action']);
// Nothing more leaves with this application: the files are the owner's to look at.
const SETTLED_STATES = new Set(['submitted', 'withdrawn', 'candidate_handoff']);

export const receivedFilesRefFor = (db, orderId) => db.collection('assisted_applications').doc(String(orderId))
  .collection('automation').doc(RECEIVED_FILES_DOC_ID);

/** The same file always has the same name: a message read twice writes the same bytes in the same place. */
export const receivedFileKey = (orderId, id, type) => `assisted-application-uploads/${orderId}/mail-${id}.${type}`;

const listOf = (value) => (Array.isArray(value) ? value : []);
export const filesOfRecord = (record) => listOf(record?.files).filter((file) => file?.id && file.key);
export const missedOfRecord = (record) => listOf(record?.missed).filter((item) => item?.id && MISSED_REASONS.has(item.reason));
export const isWaitingFile = (file) => !file.usedAs && !file.assignedTo && !file.removedAt;

/** The record with what one message added: the oldest notes of missed files give way, files never do. */
export function recordPatch({ files, missed, nowMs }) {
  return { files, missed: missed.slice(-MAX_MISSED), updatedAt: nowMs };
}

/** The record once another CV takes the place of the order's: the one it had is listed, whoever uploaded it. */
export function withPreviousCv(record, order) {
  const files = filesOfRecord(record);
  const isIt = (file) => file.usedAs === 'cv' && file.cvKey === order.cvStorageKey;
  if (files.some(isIt)) return { ...record, files: files.map((file) => (isIt(file) ? { ...file, usedAs: 'previous_cv' } : file)) };
  const key = order.cvStorageKey;
  const check = order.cvFileCheck?.key === key ? order.cvFileCheck : null;
  return {
    ...record,
    files: [{
      id: createHash('sha256').update(key).digest('hex').slice(0, 40), key, name: String(order.cvFileName || 'CV').slice(0, 160), size: Number(check?.size) || 0,
      detectedType: check?.detectedType || cleanExtension(key) || 'bin', receivedAt: order.cvUploadedAt?.toMillis?.() || null, replyId: null, usedAs: 'previous_cv',
    }, ...files],
  };
}

/** Whether a file can be stored for a requested document: the same rule as the upload on the page. */
export function takesFiles(document, flow) {
  return !document.localOnly && document.delivery !== 'service'
    && (document.delivery !== 'offline' || flow?.postalSubmission?.enabled === true);
}

const fileView = (file) => ({
  id: file.id,
  name: String(file.name || ''),
  size: Number(file.size) || 0,
  detectedType: String(file.detectedType || 'bin'),
  receivedAt: Number(file.receivedAt) || null,
  looksLikeCv: file.looksLikeCv === true,
  // Kept as it is, and more than an application can carry: the page says so instead of offering to use it.
  tooLarge: Number(file.size) > MAX_UPLOAD_BYTES,
});
const missedView = (item) => ({
  id: item.id, name: String(item.name || ''), size: Number(item.size) || 0, reason: item.reason, at: Number(item.at) || null,
});

/**
 * What the review page shows: the files still waiting, with a signed link, those that did not arrive, and the
 * documents a file can be given to (the missing ones first).
 * Null when there is nothing to say; the record is read only for an order that received something.
 */
export async function receivedFilesForCandidate({ db, orderId, order, draft, flow, signUrl }) {
  if (!order?.emailFilesReceivedAt || SETTLED_STATES.has(flow?.state)) return null;
  const record = (await receivedFilesRefFor(db, orderId).get()).data();
  const files = await Promise.all(filesOfRecord(record).filter(isWaitingFile).map(async (file) => ({
    ...fileView(file), url: (await signUrl?.(file.key)) || null,
  })));
  const missed = missedOfRecord(record).filter((item) => !item.dismissedAt).map(missedView);
  if (!files.length && !missed.length) return null;
  const canUse = USABLE_STATES.has(flow?.state);
  const open = new Set(openRequiredDocuments(draft, flow?.documents || {}, flow));
  const documents = (canUse ? requiredDocumentsFor(draft, flow) : []).filter((document) => takesFiles(document, flow))
    .map((document) => ({ id: document.id, label: document.label, missing: open.has(document.id) }))
    .sort((left, right) => Number(right.missing) - Number(left.missing));
  return { files, missed, documents, canUse };
}

/** What the owner's panel shows: every file with what became of it, and every one that did not arrive. */
export async function receivedFilesForOwner({ db, orderId, order, draft, flow, signUrl }) {
  if (!order?.emailFilesReceivedAt) return null;
  const record = (await receivedFilesRefFor(db, orderId).get()).data();
  const files = await Promise.all(filesOfRecord(record).map(async (file) => ({
    ...fileView(file),
    status: file.removedAt ? 'removed' : file.usedAs || (file.assignedTo ? 'document' : 'waiting'),
    ...(file.assignedTo ? { documentLabel: requiredDocumentById(draft, flow, file.assignedTo)?.label || file.assignedTo } : {}),
    url: isWaitingFile(file) || file.usedAs === 'previous_cv' ? (await signUrl?.(file.key)) || null : null,
  })));
  const missed = missedOfRecord(record).map((item) => ({ ...missedView(item), dismissed: Boolean(item.dismissedAt) }));
  return files.length || missed.length ? { files, missed } : null;
}

/** Changes one entry of the record, found by id: the entry as it was, or null when it no longer waits. */
async function changeEntry({ db, orderId, id, change, nowMs }) {
  const ref = receivedFilesRefFor(db, orderId);
  let found = null;
  await db.runTransaction(async (transaction) => {
    found = null;
    const record = (await transaction.get(ref)).data();
    const files = filesOfRecord(record);
    const missed = missedOfRecord(record);
    found = files.find((file) => file.id === id && isWaitingFile(file)) || missed.find((item) => item.id === id) || null;
    if (!found) return;
    const changed = (list) => list.map((item) => (item === found ? { ...item, ...change(item) } : item));
    transaction.set(ref, { files: changed(files), missed: changed(missed), updatedAt: nowMs }, { merge: true });
  });
  return found;
}

/**
 * A waiting file becomes the answer to a requested document, through the page's own upload: same checks, same
 * limits, same record. Its `uploadId` makes a repeated call store it once. The copy kept for the e-mail goes
 * only after the document has its own.
 */
export async function assignReceivedFile({ db, bucket, orderId, flow, requested, file, content = null, saveDocument, clientCheck = null, nowMs }) {
  const buffer = content || (await bucket.file(file.key).download())[0];
  await saveDocument({
    db, bucket, orderId, flow, requested, action: 'document_upload', nowMs,
    body: {
      documentId: requested.id,
      fileName: file.name,
      contentBase64: buffer.toString('base64'),
      uploadId: `mail-${file.id}`,
      clientCheck: clientCheck || { verdict: 'unknown' },
    },
  });
  await changeEntry({ db, orderId, id: file.id, nowMs, change: () => ({ assignedTo: requested.id, assignedAt: nowMs }) });
  await bucket.file(file.key).delete({ ignoreNotFound: true }).catch(() => {});
}

/**
 * The candidate's two choices on the page: «this file is for that document» and «not needed» (which also
 * closes the note of a file that did not arrive).
 * @returns {Promise<string|null>} an error code, or null when done
 */
export async function changeReceivedFile({ db, bucket, orderId, flow, draft, action, body, saveDocument, nowMs }) {
  const id = String(body.fileId || '');
  const record = (await receivedFilesRefFor(db, orderId).get()).data();
  const file = filesOfRecord(record).find((item) => item.id === id && isWaitingFile(item));
  if (action === 'received_file_remove') {
    const removed = await changeEntry({ db, orderId, id, nowMs, change: (item) => (item.key ? { removedAt: nowMs } : { dismissedAt: nowMs }) });
    if (!removed) return 'invalid_file';
    if (removed.key) await bucket.file(removed.key).delete({ ignoreNotFound: true }).catch(() => {});
    return null;
  }
  const requested = requiredDocumentById(draft, flow, body.documentId);
  if (!requested || !takesFiles(requested, flow)) return 'invalid_document';
  if (!file) return 'invalid_file';
  if (!bucket) return 'storage_unavailable';
  await assignReceivedFile({ db, bucket, orderId, flow, requested, file, saveDocument, clientCheck: body.clientCheck, nowMs });
  return null;
}

/**
 * Whether a file sent again is still where its entry says. One the candidate took away, or whose document is
 * empty again, and then mailed once more is a new file: it was sent on purpose.
 */
export function entryStillHolds(entry, { order, flow, draft, orderId, replyId }) {
  if (isWaitingFile(entry) || entry.replyId === replyId) return true;
  if (entry.removedAt) return false;
  if (entry.usedAs === 'previous_cv') return true;
  if (entry.usedAs === 'cv') return order?.cvStorageKey === entry.cvKey;
  const document = requiredDocumentsFor(draft, flow).find((item) => item.id === entry.assignedTo);
  return Boolean(document) && documentFilesOf(flow, orderId, document).length > 0;
}

// Waits between the attempts to write a file: it exists only in the message being read.
const STORE_RETRY_MS = [500, 2_000];

/** Writes a received file where its entry will point: with the download-only metadata of a kept upload. */
export async function storeReceivedObject(bucket, key, content, type) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await bucket.file(key).save(content, { ...uploadMetadata(type), resumable: false });
      return;
    } catch (error) {
      // After the last one the file is listed as missed and the candidate is asked for it.
      if (attempt >= STORE_RETRY_MS.length) throw error;
      await new Promise((resolve) => { setTimeout(resolve, STORE_RETRY_MS[attempt]); });
    }
  }
}
