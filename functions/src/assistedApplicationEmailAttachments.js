/**
 * The attachments of a candidate's reply, from the message to the order (assistedApplicationEmailCv.js reads
 * the message and finds the order). Owner rule of 2027-01-01: a document is never lost.
 *
 *   readEmailFiles()    which parts of the message are files a person sent. Signature images, tracking pixels
 *                       and mail-client leftovers are not. An image placed inside the text may be either: it
 *                       is kept and shown, never used by itself (`sure: false`).
 *   chooseCv()          which file is the CV, for an order that waits for one (waitsForCv).
 *   keepEmailFiles()    stores every file and records it (assistedApplicationReceivedFiles.js). A CV already on
 *                       the order is replaced only when nothing could be read in it, and stays in the folder.
 *   assignEmailFiles()  gives a file to the document the order waits for, through the page's own upload, only
 *                       when there is one reading of it. Anything else waits for the candidate on the page.
 */

import { createHash, randomUUID } from 'node:crypto';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { buildAssistedApplicationEvent } from './assistedApplicationAudit.js';
import { applyAutomationEvent, draftRefFor, flowRefFor, orderRefFor } from './assistedApplicationAutomation.js';
import { currentDocumentHolds, openRequiredDocuments, requiredDocumentsFor } from './assistedApplicationExtraDocuments.js';
import {
  assignReceivedFile, entryStillHolds, filesOfRecord, isWaitingFile, MAX_RECEIVED_FILES, missedOfRecord, receivedFileKey,
  receivedFilesRefFor, recordPatch, storeReceivedObject, takesFiles, withPreviousCv,
} from './assistedApplicationReceivedFiles.js';
import { convertCvImagesToPdf } from './lib/imageCvToPdf.js';
import { classifyUploadedFile, detectRasterImage, MAX_UPLOAD_BYTES, refusedUpload } from './lib/uploadedFileType.js';

// --- What a file's name says -----------------------------------------------------------------------------

// The kinds of document a name can declare, in the four languages. «Zeugnis», «certificat» and «attestato»
// cover several kinds: a name that says one of them fits any of those.
const NAME_KINDS = [
  [/^(?:cv|curriculum|curricula|resume|lebenslauf|europass|vitae)/, ['cv']],
  [/^(?:lettera|letter|lettre|motivation|motivazion|anschreiben|bewerbungsschreiben|cover)/, ['letter']],
  [/^(?:diplom|laurea|lauree|bachelor|master|degree|maturita|abitur|matura|hochschul)/, ['diploma', 'certificate']],
  [/^(?:zeugnis|zeugnisse|attestat|attestaz|attestation|certifica|certificat|zertifikat|bescheinigung)/, ['certificate', 'diploma', 'reference', 'school_report']],
  [/^(?:arbeitszeugnis|zwischenzeugnis|referen|empfehlung|raccomandazion|recommandation|recommendation)/, ['reference', 'certificate']],
  [/^(?:pagell|bulletin|schulzeugnis|notenblatt|schulnoten)/, ['school_report', 'certificate']],
  [/^(?:multicheck|stellwerk|eignungstest)/, ['aptitude_test']],
  [/^(?:permesso|permis|permit|bewilligung|aufenthalt|grenzganger|ausweis)/, ['work_permit', 'identity']],
  [/^(?:passaporto|passport|passeport|reisepass|identita|identite|identity|identitat|carta$)/, ['identity']],
  [/^(?:patente|fuhrerschein|fuhrerausweis|driving)/, ['driving_licence']],
  [/^(?:portfolio|progetti|projekte)/, ['portfolio']],
  [/^(?:fototessera|passfoto|bewerbungsfoto|ritratto|portrait|headshot)/, ['photo']],
];
// Words that say nothing about which document it is.
const EMPTY_WORDS = new Set(['allegato', 'allegati', 'attachment', 'anhang', 'copia', 'copie', 'copy', 'document', 'documenti',
  'documento', 'documents', 'dokument', 'dokumente', 'file', 'final', 'finale', 'image', 'immagine', 'nuovo', 'pagina', 'page', 'scan',
  'scansione', 'scanned', 'seite', 'della', 'delle', 'degli', 'dello', 'with', 'your', 'from', 'votre', 'ihre', 'oder', 'eines', 'einer',
  'required', 'richiesto', 'lavoro', 'travail', 'work', 'arbeit']);

/** The words of a name or a label: no accents, «CVMaria» and «diploma_2019» taken apart. */
function wordsOf(value) {
  return String(value || '').replace(/\.[A-Za-z0-9]{1,8}$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]{2,})([A-Z][a-z])/g, '$1 $2')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .split(/[^a-z]+/).filter(Boolean);
}

/** The kinds a file's name declares, or none: «IMG_2034», «Scan 3». */
export function kindsNamed(name) {
  return new Set(wordsOf(name).flatMap((word) => NAME_KINDS.filter(([pattern]) => pattern.test(word)).flatMap(([, kinds]) => kinds)));
}

// --- Which parts are files ---------------------------------------------------------------------------------

// An image of a page or a portrait as phones, scanners and chats name it.
const CAMERA_NAME = /^(?:img[-_ ]?\d|dsc|pxl|mvimg|p_?\d{6}|image\d{1,2}\.|image[-_ ]\d{4}|photo|foto|scan|doc[-_ ]?\d|camscanner|screenshot|schermata|bildschirmfoto|whatsapp[-_ ]image|signal-|\d{8}[-_]\d{4,})/i;
// What mail programs call the images of a signature.
const SIGNATURE_NAME = /^(?:image\d{3}\.|outlook-|logo|firma|signature|unterschrift|banner|icon|facebook|linkedin|instagram|twitter|whatsapp\.|youtube|separator|spacer)/i;
const ICON_SIDE_PX = 100;
const SMALL_IMAGE_BYTES = 25 * 1024;
const SMALL_IMAGE_SIDE_PX = 500;
const PAGE_LONG_SIDE_PX = 640;
const PAGE_SHORT_SIDE_PX = 400;
const PAGE_MAX_RATIO = 2.4;

async function imageSize(content) {
  try {
    const sharp = (await import('sharp')).default;
    const { width, height } = await sharp(content, { limitInputPixels: false }).metadata();
    return width && height ? { long: Math.max(width, height), short: Math.min(width, height) } : null;
  } catch {
    // A format this server does not read (a HEIC from a phone): its size says nothing, the file stays.
    return null;
  }
}

/** `decoration` (part of the mail's look), `unsure` (kept, never used by itself) or `file`. */
async function imageRole({ part, name, content, html }) {
  const cited = Boolean(part.contentId) && html.includes(`cid:${part.contentId}`.toLowerCase());
  const attached = part.contentDisposition === 'attachment' && !cited;
  const camera = CAMERA_NAME.test(name);
  const size = await imageSize(content);
  const small = content.length < SMALL_IMAGE_BYTES;
  if (!size) return attached || camera || !small ? 'file' : 'unsure';
  if (size.short < ICON_SIDE_PX) return 'decoration';
  if (attached) return SIGNATURE_NAME.test(name) && small && size.long < SMALL_IMAGE_SIDE_PX ? 'decoration' : 'file';
  // Mail on a phone puts the chosen photos inside the text, as it does with the images of a signature.
  const page = size.long >= PAGE_LONG_SIDE_PX && size.short >= PAGE_SHORT_SIDE_PX && size.long / size.short <= PAGE_MAX_RATIO && !small;
  if (camera && (page || size.short >= ICON_SIDE_PX * 2)) return 'file';
  if (!page) return 'decoration';
  return cited || SIGNATURE_NAME.test(name) ? 'unsure' : 'file';
}

/** Signatures of signed mail, the stubs Exchange writes around an attachment, the sender's card. */
function isMailLeftover(part, name) {
  return /^application\/(?:x-)?(?:pkcs7-signature|pgp-signature|pgp-keys)$/.test(part.contentType)
    || /^text\/(?:x-)?(?:vcard|directory)$/.test(part.contentType)
    || /\.(?:p7s|vcf)$/i.test(name)
    || (/^ATT\d{3,}\.(?:txt|html?|dat)$/i.test(name) && part.content.length < SMALL_IMAGE_BYTES);
}

/** The name as the person wrote it: some mail programs send UTF-8 bytes where a header allows only ASCII. */
function readableName(value) {
  const name = String(value || '').split(/[\\/]/).pop().trim();
  const bytes = Buffer.from(name, 'latin1').toString('utf8');
  return (/[\u0080-\u00ff]/.test(name) && !/[^\u0000-\u00ff]/.test(name) && !bytes.includes('\ufffd') ? bytes : name)
    .normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').slice(-120);
}

export const fileIdOf = (content) => createHash('sha256').update(content).digest('hex').slice(0, 40);
const missedId = (replyId, name, reason) => `miss-${createHash('sha256').update(`${replyId}|${name}|${reason}`).digest('hex').slice(0, 24)}`;

/**
 * @param {ReturnType<import('./lib/mimeMessage.js').parseMimeMessage>} message
 * @returns {Promise<{files:Array<{id:string, name:string, type:string, raster:string|null, size:number, content:Buffer,
 *   sure:boolean, kinds:Set<string>}>, missed:Array<{name:string, size:number, reason:string}>}>}
 */
export async function readEmailFiles(message) {
  const files = [];
  const missed = [];
  const html = String(message.html || '').toLowerCase();
  for (const part of message.files || []) {
    const { content } = part;
    const name = readableName(part.filename);
    if (isMailLeftover(part, name)) continue;
    const refused = refusedUpload(content);
    if (refused) {
      // An empty part without a name is the mail program's own.
      if (refused !== 'empty' || name) missed.push({ name, size: content.length, reason: refused });
      continue;
    }
    const raster = detectRasterImage(content);
    const role = raster ? await imageRole({ part, name, content, html }) : 'file';
    if (role === 'decoration') continue;
    const id = fileIdOf(content);
    if (files.some((file) => file.id === id)) continue;
    const type = classifyUploadedFile(content, name);
    files.push({ id, name: name || `${files.length + 1}.${type}`, type, raster, size: content.length, content, sure: role === 'file', kinds: kindsNamed(name) });
  }
  if (message.incomplete) missed.push({ name: '', size: 0, reason: 'too_many' });
  return { files, missed };
}

// --- The CV of an order that waits for one ---------------------------------------------------------------------

/**
 * Whether the order takes a CV from an e-mail: it has none, or nothing could be read in the one it has and the
 * candidate was asked for another version (`automationNeedsCv`, assistedApplicationAutomation.js; owner decision of
 * 2027-01-01). Any other CV that arrives is kept next to it and never takes its place.
 */
export const waitsForCv = (order) => !order?.cvStorageKey || order.automationNeedsCv === true;

/** Small enough to leave with an application, as an upload on the page. A larger file is kept, with a notice. */
const fits = (file) => !(file.size > MAX_UPLOAD_BYTES);

const CV_DOCUMENTS = new Set(['pdf', 'doc', 'docx']);
const OTHER_CV_TYPES = new Set(['odt', 'rtf', 'pages', 'heic', 'avif']);
const CV_PAGE_SIDE_PX = 200;

/**
 * The file (or the photographed pages) to take as the CV: one that says so, else a document whose name says
 * nothing else. A diploma, a letter or a permit is never taken for it. Null when none fits.
 * @returns {{mode:'document'|'pages', sources:Array<object>}|null}
 */
export function chooseCv(files) {
  const own = files.filter((file) => file.sure && fits(file));
  const named = own.filter((file) => file.kinds.has('cv'));
  const plain = own.filter((file) => !file.kinds.size);
  for (const list of [named, plain]) {
    const document = list.find((file) => CV_DOCUMENTS.has(file.type));
    if (document) return { mode: 'document', sources: [document] };
    const pages = list.filter((file) => file.raster && file.raster !== 'heif');
    if (pages.length) return { mode: 'pages', sources: pages };
    const others = list.filter((file) => OTHER_CV_TYPES.has(file.type));
    if (others.length === 1 || (others.length && list === named)) return { mode: 'document', sources: [others[0]] };
  }
  return null;
}

/** The bytes to store as the CV: the document as it is, or the photographed pages as one PDF. */
async function cvContent(choice) {
  const [first] = choice.sources;
  if (choice.mode === 'document') return { type: first.type, content: first.content, sources: choice.sources };
  const pages = [];
  for (const file of choice.sources) {
    const size = await imageSize(file.content);
    if (size && size.short >= CV_PAGE_SIDE_PX && (file.size >= SMALL_IMAGE_BYTES || size.long >= SMALL_IMAGE_SIDE_PX)) pages.push(file);
  }
  if (!pages.length) return null;
  const contents = pages.map((file) => file.content);
  // Small enough for every portal when it can be; a CV of many pages up to the size of any other upload.
  const converted = await convertCvImagesToPdf(contents)
    .then((pdf) => pdf || convertCvImagesToPdf(contents, { maxOutputBytes: MAX_UPLOAD_BYTES })).catch(() => null);
  if (converted) return { type: 'pdf', content: converted.pdf, sources: pages, convertedFrom: pages[0].raster, pageCount: converted.pageCount };
  // One picture that does not convert is still their CV, as they sent it. Several are not one file.
  return pages.length === 1 ? { type: pages[0].type, content: pages[0].content, sources: pages } : null;
}

function fileStem(name) {
  return String(name || 'cv').replace(/\.[A-Za-z0-9]{1,8}$/, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'cv';
}

// --- Keeping ---------------------------------------------------------------------------------------------------

/**
 * Stores the message's files in the order's folder and records them, in one transaction with the CV: the
 * order takes one only if it still waits for it (waitsForCv), and the CV it had stays in the folder and in the
 * record. The same message read again changes nothing.
 * @returns {Promise<{cv:'stored'|'already_present'|'none', kept:number, missed:number, waiting:Array<object>}>}
 *   kept, missed: what this reading added besides the CV; waiting: the message's files nobody has used yet
 */
export async function keepEmailFiles({ db, bucket, orderDoc, files, missed, replyId, isOpen, nowMs }) {
  const orderId = orderDoc.id;
  const orderRef = orderRefFor(db, orderId);
  const recordRef = receivedFilesRefFor(db, orderId);
  const choice = waitsForCv(orderDoc.data()) ? chooseCv(files) : null;
  // The reply brought a CV and the order keeps the one it has.
  const notTaken = (order) => (order?.cvStorageKey && (choice || files.some((file) => file.kinds.has('cv'))) ? 'already_present' : 'none');
  const nothing = { cv: notTaken(orderDoc.data()), kept: 0, missed: 0, waiting: [] };
  if (!files.length && !missed.length) return nothing;

  const [recordSnapshot, flowSnapshot, draftSnapshot] = await Promise.all([recordRef.get(), flowRefFor(db, orderId).get(), draftRefFor(db, orderId).get()]);
  const context = { flow: flowSnapshot.data() || null, draft: draftSnapshot.data() || null, orderId, replyId };
  const known = (record, order) => new Map(filesOfRecord(record).filter((entry) => entryStillHolds(entry, { ...context, order })).map((entry) => [entry.id, entry]));
  const before = known(recordSnapshot.data(), orderDoc.data());
  // The very file nothing could be read in, sent once more, is not another version of it. One new page is.
  const usedBefore = (sources, entries) => sources.every((file) => ['cv', 'previous_cv'].includes(entries.get(file.id)?.usedAs));

  // The CV first: the file it is made of is recorded as used.
  let cv = null;
  if (choice && !usedBefore(choice.sources, before)) {
    const content = await cvContent(choice);
    if (content) cv = { ...content, name: `${fileStem(choice.sources[0].name)}.${content.type}`,
      key: `assisted-application-uploads/${orderId}/${nowMs}-${randomUUID()}-${fileStem(choice.sources[0].name)}.${content.type}` };
  }
  const notKept = missed.slice();
  const stored = new Map();
  if (cv) {
    try {
      await storeReceivedObject(bucket, cv.key, cv.content, cv.type);
    } catch {
      cv = null;
    }
  }
  for (const file of files) {
    if (before.has(file.id)) continue;
    // A document taken as the CV is one object, the CV's own; photographed pages keep theirs too.
    if (cv && cv.content === file.content) {
      stored.set(file.id, cv.key);
      continue;
    }
    const key = receivedFileKey(orderId, file.id, file.type);
    try {
      await storeReceivedObject(bucket, key, file.content, file.type);
      stored.set(file.id, key);
    } catch {
      notKept.push({ name: file.name, size: file.size, reason: 'storage_failed' });
    }
  }

  let result = nothing;
  await db.runTransaction(async (transaction) => {
    result = { ...nothing };
    const [orderSnapshot, snapshot] = await Promise.all([transaction.get(orderRef), transaction.get(recordRef)]);
    const order = orderSnapshot.data() || {};
    if (!isOpen(order)) return;
    const record = snapshot.data();
    const current = known(record, order);
    const fresh = files.filter((file) => stored.has(file.id) && !current.has(file.id));
    const takesCv = Boolean(cv) && waitsForCv(order) && !usedBefore(cv.sources, current);
    const isSource = (id) => takesCv && cv.sources.some((file) => file.id === id);
    // A file that waited here and is now asked for as the CV: the same entry, with its purpose.
    const entries = filesOfRecord(takesCv && order.cvStorageKey ? withPreviousCv(record, order) : record)
      .filter((entry) => !fresh.some((file) => file.id === entry.id))
      .map((entry) => (isSource(entry.id) ? { ...entry, usedAs: 'cv', cvKey: cv.key } : entry));
    for (const file of fresh) {
      if (entries.length >= MAX_RECEIVED_FILES) {
        notKept.push({ name: file.name, size: file.size, reason: 'too_many' });
        continue;
      }
      entries.push({
        id: file.id, key: stored.get(file.id), name: file.name, size: file.size, detectedType: file.type, receivedAt: nowMs, replyId, sure: file.sure,
        ...(file.kinds.has('cv') ? { looksLikeCv: true } : {}), ...(isSource(file.id) ? { usedAs: 'cv', cvKey: cv.key } : {}),
      });
    }
    const notes = missedOfRecord(record);
    const freshNotes = notKept.map((item) => ({ ...item, id: missedId(replyId, item.name, item.reason), at: nowMs, replyId }))
      .filter((item, index, all) => !notes.some((note) => note.id === item.id) && all.findIndex((other) => other.id === item.id) === index);
    const kept = entries.filter((entry) => fresh.some((file) => file.id === entry.id) && !entry.usedAs).length;
    const timestamp = FieldValue.serverTimestamp();
    if (fresh.length || freshNotes.length || takesCv) {
      transaction.set(recordRef, recordPatch({ files: entries, missed: [...notes, ...freshNotes], nowMs }), { merge: true });
      transaction.set(orderRef, {
        // The purge of an order that never had a CV counts from here (assistedApplicationRetention.js).
        emailFilesReceivedAt: Timestamp.fromMillis(nowMs),
        candidateStaleArchivedAt: null,
        updatedAt: timestamp,
        ...(takesCv ? {
          cvStorageKey: cv.key,
          cvFileName: cv.name,
          cvUploadedAt: Timestamp.fromMillis(nowMs),
          cvUploadedBy: 'email_reply',
          ...(order.submissionStatus === 'awaiting_upload' ? { submissionStatus: 'in_progress', statusChangedAt: timestamp } : {}),
        } : {}),
      }, { merge: true });
    }
    if (takesCv) {
      transaction.set(orderRef.collection('events').doc(), buildAssistedApplicationEvent('materials_received_by_email', {
        actorEmail: 'email_reply',
        fromStatus: order.submissionStatus,
        toStatus: order.submissionStatus === 'awaiting_upload' ? 'in_progress' : order.submissionStatus,
        detectedType: cv.type,
        ...(cv.convertedFrom ? { convertedFrom: cv.convertedFrom, pageCount: cv.pageCount || 1 } : {}),
        ...(order.cvStorageKey ? { previousCvKept: true } : {}),
      }));
    }
    if (kept || freshNotes.length) {
      // How many, never which: names stay in the record, which the retention deletes.
      transaction.set(orderRef.collection('events').doc(), buildAssistedApplicationEvent('materials_received_by_email', {
        actorEmail: 'email_reply', fromStatus: order.submissionStatus, toStatus: order.submissionStatus, filesKept: kept, filesMissed: freshNotes.length,
      }));
    }
    const ids = new Set(files.map((file) => file.id));
    result = {
      cv: takesCv ? 'stored' : notTaken(order),
      kept,
      missed: freshNotes.length,
      waiting: entries.filter((entry) => ids.has(entry.id) && isWaitingFile(entry)),
    };
    result.cvKeyKept = takesCv || entries.some((entry) => entry.key === cv?.key);
  });
  // Another CV came first, or the order closed meanwhile: what nothing names is deleted. The `mail-` objects
  // have one name per file, another reading of the message may be recording them now: the retention covers them.
  if (cv && !result.cvKeyKept) await bucket.file(cv.key).delete({ ignoreNotFound: true }).catch(() => {});
  delete result.cvKeyKept;
  return result;
}

// --- Giving a file to the document the order waits for ------------------------------------------------------------

// Only while the candidate still reviews the application. In `needs_candidate_action` the last document given
// sends it at once: a file nobody looked at on the page must not leave, so there the page asks.
const ASSIGNING_STATES = new Set(['candidate_review']);
const WAITING_STATES = new Set(['candidate_review', 'needs_candidate_action']);

/** The documents the order waits for and that take files, as the page shows them. */
export function awaitedDocuments(draft, flow) {
  const open = new Set(openRequiredDocuments(draft, flow?.documents || {}, flow));
  return requiredDocumentsFor(draft, flow).filter((document) => open.has(document.id) && takesFiles(document, flow));
}

const isPhoto = (document) => document.kind === 'photo';
const PICTURES = new Set(['jpg', 'png', 'heic', 'webp', 'avif', 'tiff', 'gif']);
// What a document can be by itself: an archive, a message or a spreadsheet is kept, and the candidate says what it is.
const DOCUMENT_FILES = new Set(['pdf', 'doc', 'docx', 'odt', 'rtf', 'pages', ...PICTURES]);

/** The words of the request itself: its label, and the words the draft read for it in the posting. */
function requestWords(document) {
  return new Set([document.label, ...(Array.isArray(document.keywords) ? document.keywords : [])]
    .flatMap(wordsOf).filter((word) => word.length >= 4 && !EMPTY_WORDS.has(word)));
}

/** Whether the file's name points at this document: the kind it declares, or a word of the request. */
function pointsAt(file, document) {
  if (isPhoto(document)) return PICTURES.has(file.type) && file.kinds.has('photo');
  if (file.kinds.has('cv') || file.kinds.has('letter') || file.kinds.has('photo')) return false;
  const words = requestWords(document);
  return file.kinds.has(document.kind) || wordsOf(file.name).some((word) => words.has(word));
}

/** Whether the file may be this document: the right sort of file, and a name that does not say something else. */
function mayBe(file, document) {
  if (isPhoto(document)) return PICTURES.has(file.type) && (!file.kinds.size || file.kinds.has('photo'));
  return !file.kinds.size || pointsAt(file, document);
}

/**
 * The pairs with one reading: a name that points at exactly one awaited document, or one file for the one
 * document awaited, when its name does not say otherwise. Everything else is the candidate's to say.
 * @returns {Array<{file:object, document:object}>}
 */
export function matchFiles(files, documents) {
  const sure = files.filter((file) => file.sure);
  const fit = sure.filter((file) => DOCUMENT_FILES.has(file.type) && fits(file));
  if (documents.length === 1 && sure.length === 1) {
    return fit.length && mayBe(fit[0], documents[0]) ? [{ file: fit[0], document: documents[0] }] : [];
  }
  return fit.flatMap((file) => {
    const pointed = documents.filter((document) => pointsAt(file, document));
    return pointed.length === 1 ? [{ file, document: pointed[0] }] : [];
  });
}

/**
 * @param {{files:Array<object>, waiting:Array<object>, missed:number, orderIsCertain:boolean, saveDocument:Function, runEffect?:Function}} args
 *   files: those of the message; waiting, missed: keepEmailFiles()'s; orderIsCertain: the reply can only be about this order
 * @returns {Promise<number>} how many files answered a requested document
 */
export async function assignEmailFiles({ db, bucket, orderId, files, waiting, missed, orderIsCertain, saveDocument, runEffect, nowMs }) {
  const read = async () => {
    const [flow, draft] = await Promise.all([flowRefFor(db, orderId).get(), draftRefFor(db, orderId).get()]);
    return { flow: flow.data() || null, draft: draft.data() || null };
  };
  const { flow, draft } = await read();
  if (!flow || !WAITING_STATES.has(flow.state) || draft?.status !== 'ready') return 0;
  const entries = new Map(waiting.map((entry) => [entry.id, entry]));
  const left = files.filter((file) => entries.has(file.id));
  const pairs = orderIsCertain && ASSIGNING_STATES.has(flow.state)
    ? matchFiles(files, awaitedDocuments(draft, flow)).filter(({ file }) => entries.has(file.id)) : [];
  const assigned = new Set();
  for (const { file, document } of pairs) {
    try {
      await assignReceivedFile({ db, bucket, orderId, flow, requested: document, file: entries.get(file.id), content: file.content, saveDocument, nowMs });
      assigned.add(file.id);
    } catch (error) {
      // The document does not take it (a postal packet, too many files): it stays among the received ones.
      console.warn('[assistedApplicationEmailCv] file left to the candidate', String(error?.code || error?.name || 'error').slice(0, 60));
    }
  }
  // The holds are evaluated again, as after an upload on the page; also when an earlier reading of this message
  // stopped between the document and this step.
  const now = assigned.size ? await read() : { flow, draft };
  const open = new Set(openRequiredDocuments(now.draft, now.flow.documents || {}, now.flow).map((id) => `document:${id}`));
  const settled = currentDocumentHolds(now.flow.heldBy, now.draft, now.flow).some((hold) => hold.startsWith('document:') && !open.has(hold));
  let after = now.flow;
  if (ASSIGNING_STATES.has(now.flow.state) && (assigned.size || settled)) {
    const result = await applyAutomationEvent({ db, orderId, event: { type: 'candidate_answers' }, actor: 'candidate_email_reply', runEffect, nowMs });
    after = result.flow || after;
  }
  const day = Math.floor(nowMs / 86_400_000);
  const released = ASSIGNING_STATES.has(after.state) && (now.flow.heldBy || []).length > 0 && !(after.heldBy || []).length;
  const unexplained = left.some((file) => file.sure && !assigned.has(file.id)) || missed > 0;
  // Whoever answers by e-mail is not on the page. Both are e-mails the order already has, at most one a day:
  //   released     the review starts now: its e-mail, with the link, says so before the 12 hours run out;
  //   unexplained  the reminder of what is missing: the page shows the files that arrived, asks what they are
  //                for, and names those that did not.
  const effect = released
    ? { type: 'email', kind: 'candidate_review', held: false, round: after.round, mail: day }
    : unexplained && (after.heldBy || []).length
      ? { type: 'email', kind: 'candidate_questions_reminder', since: Number(after.heldSince) || 0, nudge: `mail${day}` } : null;
  if (effect && runEffect) {
    await runEffect({ db, orderId, flow: after, nowMs, effect })
      .catch((error) => console.warn('[assistedApplicationEmailCv] e-mail not sent', String(error?.message || error).slice(0, 120)));
  }
  return assigned.size;
}
