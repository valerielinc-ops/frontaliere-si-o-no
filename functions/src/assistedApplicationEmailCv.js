/**
 * The candidate's reply to valerie@ is attached to their order automatically:
 * the CV it carries and the facts it states (owner mandate 2026-11-10:
 * applications run without anyone in between).
 *
 * The concierge e-mail asks the customer to simply reply with the CV and a few
 * facts. The Cloudflare Email Worker (infra/cloudflare-email-worker) still
 * forwards every reply to the human inbox, and additionally hands every reply
 * that is not an order alias's mail to this endpoint as the raw message. Here:
 *   1. the sender must be authenticated (DKIM or SPF aligned with From, as
 *      Cloudflare's MX recorded it), so nobody can put a CV or a fact on someone
 *      else's order by forging the From;
 *   2. the sender must own a paid order still open (customer or applicant
 *      address): the one the reply quotes by its reference, else the one still
 *      waiting for what the reply carries, else the most recent;
 *   3. every file of the reply is kept in the order's folder (owner rule of
 *      2027-01-01: a document is never lost), whatever its format and whether or
 *      not the order has a CV: assistedApplicationEmailAttachments.js. The first
 *      one becomes the CV of an order that has none (photographed pages as one
 *      PDF) and the order moves to "materials received": the order-trigger then
 *      runs the usual type check, which starts the flow. One that plainly is the
 *      document the order waits for answers that request; the others wait for
 *      the candidate on the review page. A CV already there is replaced only when
 *      nothing could be read in it and the candidate was asked for another version
 *      (order.automationNeedsCv): the same check then starts the flow again, and
 *      the first file stays;
 *   4. the reply's own text (no quoted history) is kept, private, as the
 *      candidate's notes for the AI draft and as a `candidate_replies` document,
 *      which assistedApplicationCandidateReply.js reads with Codex and applies
 *      to the order (permit, nationality, phone, start date, workload, languages).
 * A message from a stranger, or about no open order, is dropped here: the human
 * inbox has it.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { ASSISTED_APPLICATIONS_COLLECTION, ASSISTED_APPLICATION_ACTIVE_PAYMENT_STATUSES, canStartAssistedApplicationWork } from './assistedApplicationConstants.js';
import { draftRefFor, flowRefFor } from './assistedApplicationAutomation.js';
import { CANDIDATE_REPLIES_SUBCOLLECTION } from './assistedApplicationCandidateReply.js';
import { assignEmailFiles, awaitedDocuments, chooseCv, keepEmailFiles, readEmailFiles, waitsForCv } from './assistedApplicationEmailAttachments.js';
import { saveDocumentChange } from './assistedApplicationReview.js';
import { parseHeaders, parseMimeMessage, senderAuthenticated, singleMailboxAddress } from './lib/mimeMessage.js';

/** What Cloudflare accepts at most (25 MiB) and the Worker hands over whole: infra/cloudflare-email-worker. */
export const MAX_RAW_MESSAGE_BYTES = 25 * 1024 * 1024;
/** The Worker's header on the first part of a message it could not hand over whole: the message's real size. */
export const TRUNCATED_MESSAGE_HEADER = 'x-message-truncated';
const MAX_NOTES_CHARS = 4000;
const WAITING_STATUSES = new Set(['awaiting_upload', 'ready_for_manual_submission', 'in_progress']);
function secretsMatch(expected, provided) {
  const left = Buffer.from(String(expected || ''));
  const right = Buffer.from(String(provided || ''));
  return left.length > 0 && left.length === right.length && timingSafeEqual(left, right);
}

function millis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The reply without quoted history and signatures' long tails. */
const QUOTE_HEADER_START_RE = /^(?:il giorno|am|le|on|el|em)\b/i;
const QUOTE_HEADER_DATE_TOKEN_RE = /(?:\b(?:19|20)\d{2}\b|\b\d{1,2}[./-]\d{1,2}\b|\b\d{1,2}:\d{2}\b|\b(?:[012]?\d|3[01])\.?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|gen|mag|giu|lug|ago|set|ott|dic|f[eé]v|avr|mai|juin|juil|ao[uû]|m[aä]r|okt|dez))/i;
const QUOTE_HEADER_END_RE = /^(?:il giorno|am|le|on|el|em)\b.{0,240}(?:ha scritto|schrieb|a écrit|wrote|escribi[oó]|escreveu)\s*:?\s*$/iu;

// The line a phone adds under every message: it is not something the candidate wrote.
const MAIL_APP_LINE_RE = /^(?:inviato da(?:l mio)? .{1,40}|sent from (?:my )?.{1,40}|(?:von meinem .{1,40}|von .{1,40}) gesendet|gesendet von .{1,40}|envoyé (?:de|depuis) (?:mon )?.{1,40}|(?:get|scarica|ottieni|télécharger|holen sie sich) outlook .{1,40})$/iu;

export function candidateNotesFrom(text) {
  const lines = [];
  let pendingQuoteHeader = [];
  for (const line of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*>/.test(line)) continue;
    const trimmed = line.trim();
    if (QUOTE_HEADER_END_RE.test(trimmed)) {
      pendingQuoteHeader = [];
      break;
    }
    if (pendingQuoteHeader.length) {
      const joined = [...pendingQuoteHeader, trimmed].join(' ').replace(/\s+/g, ' ').trim();
      if (QUOTE_HEADER_END_RE.test(joined)) {
        pendingQuoteHeader = [];
        break;
      }
      if (pendingQuoteHeader.length < 3 && joined.length <= 240 && trimmed) {
        pendingQuoteHeader.push(trimmed);
        continue;
      }
      lines.push(...pendingQuoteHeader);
      pendingQuoteHeader = [];
    }
    if (QUOTE_HEADER_START_RE.test(trimmed) && QUOTE_HEADER_DATE_TOKEN_RE.test(trimmed) && trimmed.length <= 200) {
      pendingQuoteHeader = [line];
      continue;
    }
    lines.push(line);
  }
  if (pendingQuoteHeader.length) lines.push(...pendingQuoteHeader);
  while (lines.length && (!lines.at(-1).trim() || MAIL_APP_LINE_RE.test(lines.at(-1).trim()))) lines.pop();
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_NOTES_CHARS);
}

/** An order still open for the candidate: active (paid or card registered), not refunded, not sent yet. */
function isOpenOrder(order) {
  return canStartAssistedApplicationWork(order) && WAITING_STATUSES.has(order.submissionStatus)
    && !order.refundedAt && order.refundStatus !== 'pending' && !order.retentionPurgedAt;
}

/**
 * The sender's order the reply is about. The concierge e-mails print the order's reference: an order of the
 * sender quoted in the reply (also in the quoted history) is that one. Otherwise a CV goes to the most recent
 * open order still waiting for one, other files to the one order that waits for a document, and anything else
 * to the most recent open order.
 * @returns {Promise<{orderDoc:object|null, certain:boolean}>} certain: the reply can only be about this order
 */
async function replyOrderOf(db, sender, { fullText = '', hasCv = false, hasFiles = false } = {}) {
  const snapshot = await db.collection(ASSISTED_APPLICATIONS_COLLECTION).where('paymentStatus', 'in', [...ASSISTED_APPLICATION_ACTIVE_PAYMENT_STATUSES]).get();
  const owned = (snapshot.docs || []).filter((doc) => {
    const order = doc.data() || {};
    const addresses = [order.customerEmail, order.applicantEmail].map((value) => String(value || '').trim().toLowerCase());
    return addresses.includes(sender) && isOpenOrder(order);
  });
  owned.sort((left, right) => millis(right.data()?.paidAt ?? right.data()?.createdAt) - millis(left.data()?.paidAt ?? left.data()?.createdAt));
  const quoted = owned.filter((doc) => doc.id.length >= 8 && String(fullText).includes(doc.id));
  if (quoted.length === 1) return { orderDoc: quoted[0], certain: true };
  if (owned.length < 2) return { orderDoc: owned[0] || null, certain: owned.length === 1 };
  if (hasCv) {
    const waiting = owned.find((doc) => waitsForCv(doc.data()));
    if (waiting) return { orderDoc: waiting, certain: false };
  }
  if (hasFiles) {
    const awaiting = [];
    for (const doc of owned) {
      const [flow, draft] = await Promise.all([flowRefFor(db, doc.id).get(), draftRefFor(db, doc.id).get()]);
      if (['candidate_review', 'needs_candidate_action'].includes(flow.data()?.state) && awaitedDocuments(draft.data(), flow.data()).length) awaiting.push(doc);
    }
    if (awaiting.length) return { orderDoc: awaiting[0], certain: awaiting.length === 1 };
  }
  return { orderDoc: owned[0], certain: false };
}

/** The order alone: replyOrderOf(). */
export async function findReplyOrder(db, sender, options = {}) {
  return (await replyOrderOf(db, sender, options)).orderDoc;
}

/** One document per message: Cloudflare can hand the same reply over twice. */
function replyIdentity(raw) {
  const text = Buffer.from(raw || '').toString('latin1');
  const separator = /\r?\n\r?\n/.exec(text);
  const ids = parseHeaders(separator ? text.slice(0, separator.index) : text)
    .filter(([name]) => name === 'message-id').map(([, value]) => value.trim()).filter(Boolean);
  const identity = ids.length === 1 ? `message-id:${ids[0]}` : raw;
  return `re-${createHash('sha256').update(identity).digest('hex').slice(0, 40)}`;
}

/**
 * The reply's text for the draft (automation/intake, appended) and for the facts reader
 * (candidate_replies/{replyId}, created once: its trigger reads it with Codex).
 */
async function storeReply({ db, orderRef, replyId, notes, subject, nowMs, cv }) {
  const replyRef = orderRef.collection(CANDIDATE_REPLIES_SUBCOLLECTION).doc(replyId);
  const intakeRef = orderRef.collection('automation').doc('intake');
  let created = false;
  await db.runTransaction(async (transaction) => {
    created = false;
    const [reply, intake] = await Promise.all([transaction.get(replyRef), transaction.get(intakeRef)]);
    if (reply.exists) return;
    const previous = String(intake.data()?.emailNotes || '').trim();
    const emailNotes = (previous ? `${previous}\n\n${notes}` : notes).slice(-MAX_NOTES_CHARS);
    transaction.set(intakeRef, { emailNotes, receivedAt: nowMs }, { merge: true });
    transaction.set(replyRef, {
      status: 'received',
      receivedAt: nowMs,
      text: notes,
      subject: String(subject || '').slice(0, 300),
      cv,
      attempts: 0,
    });
    created = true;
  });
  return created;
}

/**
 * @param {{method:string, get:(name:string)=>string|undefined, rawBody?:Buffer, body?:any}} req
 * @param {{db, bucket, secret:string, isEnabled?:Function, runEffect?:Function, nowMs?:number}} deps
 *   runEffect: the automation's side effects (e-mails, dispatch), for a file that answers a requested document
 * @returns {Promise<{status:number, body:object}>} body.files only when the reply carried other files than the CV
 */
export async function handleAssistedApplicationEmailCv(req, deps) {
  if (String(req.method || '').toUpperCase() !== 'POST') return { status: 405, body: { ok: false, error: 'method_not_allowed' } };
  if (!secretsMatch(deps.secret, req.get?.('x-stop-secret'))) return { status: 403, body: { ok: false, error: 'forbidden' } };
  const raw = Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(typeof req.body === 'string' ? req.body : '');
  if (!raw.length || raw.length > MAX_RAW_MESSAGE_BYTES) return { status: 413, body: { ok: false, error: 'size' } };
  // The first part of a message too large to hand over: who wrote and what, and that its files did not arrive.
  const fullSize = Number(req.get?.(TRUNCATED_MESSAGE_HEADER)) || 0;

  const message = parseMimeMessage(raw);
  const sender = singleMailboxAddress(message.from);
  if (!sender || !senderAuthenticated(message.headers, sender)) return { status: 200, body: { ok: true, matched: false, reason: 'unauthenticated' } };
  const { files, missed } = fullSize
    ? { files: [], missed: [{ name: '', size: fullSize, reason: 'message_too_large' }] }
    : await readEmailFiles(message);
  const notes = candidateNotesFrom(message.text);
  if (!files.length && !missed.length && !notes) return { status: 200, body: { ok: true, matched: false, reason: 'nothing_to_read' } };

  const { orderDoc, certain } = await replyOrderOf(deps.db, sender, {
    fullText: `${message.subject || ''}\n${message.text || ''}`, hasCv: Boolean(chooseCv(files)), hasFiles: files.length + missed.length > 0,
  });
  if (!orderDoc) return { status: 200, body: { ok: true, matched: false, reason: 'no_open_order' } };

  const orderId = orderDoc.id;
  // Behind the automation flag like the rest of the automated second half
  // (owner decision: everything off until the final trial run), for this
  // order. Off: the e-mail reaches Valerie's inbox as today, nothing attached.
  if (deps.isEnabled && !(await deps.isEnabled(orderId))) return { status: 200, body: { ok: true, matched: false, reason: 'automation_off' } };
  const nowMs = deps.nowMs || Date.now();
  const replyId = replyIdentity(raw);

  // The files before the text: reading the text may start a new draft, which must find them.
  const kept = await keepEmailFiles({ db: deps.db, bucket: deps.bucket, orderDoc, files, missed, replyId, isOpen: isOpenOrder, nowMs });
  const assigned = kept.waiting.length || kept.missed
    ? await assignEmailFiles({
      db: deps.db, bucket: deps.bucket, orderId, files, waiting: kept.waiting, missed: kept.missed, orderIsCertain: certain,
      saveDocument: saveDocumentChange, runEffect: deps.runEffect, nowMs,
    })
    : 0;
  const reply = notes
    ? ((await storeReply({ db: deps.db, orderRef: orderDoc.ref, replyId, notes, subject: message.subject, nowMs, cv: kept.cv })) ? 'queued' : 'duplicate')
    : 'empty';
  const matched = kept.cv === 'stored' || reply === 'queued' || kept.kept > 0 || kept.missed > 0;
  const counts = { kept: kept.kept, assigned, missed: kept.missed };
  return { status: 200, body: { ok: true, matched, cv: kept.cv, reply, ...(kept.kept || assigned || kept.missed ? { files: counts } : {}) } };
}
