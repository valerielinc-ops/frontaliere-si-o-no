/**
 * Server-side type check for assisted-application CV uploads.
 *
 * storage.rules can only trust the client-declared contentType; this reads
 * the stored object (Admin SDK) and records what it really is. Any format is a
 * good CV file (owner rule of 2027-01-01: the runner converts it, and asks the
 * candidate for another version when it cannot read it); only a program and an
 * empty file are not. The owner queue shows the CV as "type verified, not
 * virus-scanned" and withholds the link of those two: assistedApplicationAdminCore.js.
 */

import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { ASSISTED_APPLICATIONS_COLLECTION } from './assistedApplicationConstants.js';
import { classifyUploadedFile, refusedUpload } from './lib/uploadedFileType.js';

/**
 * Bucket of every assisted-application file (CV, generated letters, run
 * evidence). One definition for the whole flow: the CV check, the retention,
 * the owner queue and the GitHub Actions agent all read it from here.
 */
export const ASSISTED_APPLICATION_STORAGE_BUCKET =
  process.env.FIREBASE_STORAGE_BUCKET ||
  process.env.STORAGE_BUCKET ||
  'frontaliere-ticino.firebasestorage.app';
const STORAGE_BUCKET = ASSISTED_APPLICATION_STORAGE_BUCKET;

const SIGNATURES = [
  { type: 'pdf', bytes: [0x25, 0x50, 0x44, 0x46, 0x2d] }, // %PDF-
  { type: 'doc', bytes: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] }, // OLE2 compound file
  { type: 'docx', bytes: [0x50, 0x4b, 0x03, 0x04] }, // ZIP (Office Open XML)
];

/** @param {Uint8Array|Buffer} head the first bytes of the file */
export function detectCvFileType(head) {
  const bytes = head instanceof Uint8Array ? head : new Uint8Array(head || []);
  for (const signature of SIGNATURES) {
    if (signature.bytes.every((value, index) => bytes[index] === value)) return signature.type;
  }
  return null;
}

export function isAssistedApplicationCvKey(orderId, key) {
  const value = String(key || '');
  const prefix = `assisted-application-uploads/${orderId}/`;
  return value.startsWith(prefix)
    && value.length <= 600
    && /^[A-Za-z0-9._-]+$/.test(value.slice(prefix.length));
}

/** The stored file's type and whether it is one we keep. The whole file is read only when its head does not tell. */
async function storedCvType(file, key) {
  const [head] = await file.download({ start: 0, end: 1023 });
  const refused = refusedUpload(head);
  if (refused) return { verdict: refused, detectedType: null };
  const type = classifyUploadedFile(head, key);
  if (!['docx', 'doc', 'zip'].includes(type)) return { verdict: 'ok', detectedType: type };
  // Word, LibreOffice, Pages… share the first bytes: the parts inside tell them apart.
  const [content] = await file.download();
  return { verdict: 'ok', detectedType: classifyUploadedFile(content, key) };
}

/**
 * Read the stored object, record `cvFileCheck` on the order and return it.
 * Verdicts: `ok` (any document or picture), `program`, `empty`, `missing`
 * (object not found), `invalid_key` (reference outside this order's folder).
 * Orders checked before 2027-01-01 may hold `type_mismatch`: bytes that were no
 * PDF, DOC or DOCX, whatever they are.
 */
export async function checkAssistedApplicationCv({ orderId, key, db = getFirestore(), bucket = null } = {}) {
  const checkedAt = new Date();
  let verdict;
  let detectedType = null;
  let size = 0;
  if (!isAssistedApplicationCvKey(orderId, key)) {
    verdict = 'invalid_key';
  } else {
    const file = (bucket || getStorage().bucket(STORAGE_BUCKET)).file(key);
    try {
      ({ verdict, detectedType } = await storedCvType(file, key));
      if (detectedType && typeof file.getMetadata === 'function') {
        const [metadata] = await file.getMetadata();
        const actualSize = Number(metadata?.size);
        size = Number.isSafeInteger(actualSize) && actualSize > 0 ? actualSize : 0;
      }
    } catch (error) {
      // 416: a range of an empty object.
      if (![404, 416].includes(Number(error?.code))) throw error;
      verdict = Number(error.code) === 416 ? 'empty' : 'missing';
    }
  }
  const cvFileCheck = { key: String(key || ''), verdict, detectedType, size, checkedAt };
  await db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(String(orderId))
    .set({ cvFileCheck }, { merge: true });
  return cvFileCheck;
}
