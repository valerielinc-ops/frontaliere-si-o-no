/**
 * A message from the contact page, delivered to a person.
 *
 * The page writes `contact_submissions` and then opens the visitor's own mail app: until 1 January 2027 that app
 * was the only way out. Without one configured (most phones with webmail, every shared computer) the page said
 * «Messaggio inviato» and nobody ever read the text. Every submission is now e-mailed to the public mailbox from
 * here, whole, with the visitor as reply-to.
 *
 * The collection accepts anonymous writes (firestore.rules): past MAX_NOTICES_PER_DAY the message stays stored and
 * the log says so, without its text.
 */

import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from './newsletterResendWebhookCore.js';
import { bridgeEmailCascadeCredentialsToEnv } from './remoteConfigSecrets.js';
import { sendEmailCascade } from './emailCascade.js';

const COLLECTION = 'contact_submissions';
const FROM_EMAIL = 'Frontaliere Ticino <confirmation@frontaliereticino.ch>';
// The mailbox the contact page shows (services/publicContact.ts).
export const CONTACT_MAILBOX = 'redazione@frontaliereticino.ch';
export const MAX_NOTICES_PER_DAY = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
// Longer than one run of the function can last: a claim older than this belongs to a run that died.
export const CLAIM_LEASE_MS = 2 * 60 * 1000;
// A delivery nobody confirmed is tried again (two copies in our own mailbox are better than none), but not for a day.
export const MAX_UNCONFIRMED_SENDS = 3;
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

const TOPIC_LABELS = {
  'contact.topic.taxes': 'Tasse',
  'contact.topic.pension': 'Pensione',
  'contact.topic.simulator': 'Simulatore',
  'contact.topic.suggestion': 'Suggerimento',
  'contact.topic.bug': 'Segnalazione di un problema',
  'contact.topic.jobPost': 'Pubblicare un annuncio',
  'contact.topic.other': 'Altro',
};

const esc = (value) => String(value ?? '').replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]));
const line = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

/** The e-mail of one submission. The message is never shortened: what does not fit is not a case we have. */
export function contactSubmissionEmail(data) {
  const name = line(data.name).slice(0, 200);
  const email = line(data.email);
  const topic = TOPIC_LABELS[data.topic] || 'Altro';
  const message = String(data.message ?? '').trim();
  return {
    from: FROM_EMAIL,
    to: CONTACT_MAILBOX,
    subject: `Messaggio dal sito: ${topic}`,
    html: `<p><strong>Nome:</strong> ${esc(name || 'non indicato')}</p>`
      + `<p><strong>Email:</strong> ${esc(email || 'non indicata')}</p>`
      + `<p><strong>Argomento:</strong> ${esc(topic)}</p>`
      + `<p><strong>Lingua della pagina:</strong> ${esc(line(data.locale).slice(0, 5) || 'it')}</p>`
      + `<p>${esc(message).replace(/\r?\n/g, '<br>')}</p>`,
    text: `Nome: ${name || 'non indicato'}\nEmail: ${email || 'non indicata'}\nArgomento: ${topic}\n\n${message}`,
    ...(EMAIL_RE.test(email) && email.length <= 320 ? { replyTo: email } : {}),
  };
}

/**
 * Sends one submission once: the trigger is at-least-once, so a run claims it (`notifyingAt`) in a transaction and
 * writes `notifiedAt` only after a provider confirmed it. A run that dies in between leaves a claim that expires: the
 * next try sends. An unconfirmed delivery is tried again too, MAX_UNCONFIRMED_SENDS times in all, and never counts as
 * notified. The caller throws on `ok: false` to be tried again.
 * @returns {Promise<{ok:boolean, skipped?:string, error?:string}>}
 */
export async function handleContactSubmission(submissionId, { db = getAdminDb(), send = sendEmailCascade, prepare = bridgeEmailCascadeCredentialsToEnv, nowMs = Date.now() } = {}) {
  const ref = db.collection(COLLECTION).doc(submissionId);
  const recent = await db.collection(COLLECTION).where('notifiedAt', '>=', nowMs - DAY_MS).count().get();
  if (Number(recent.data().count) >= MAX_NOTICES_PER_DAY) return { ok: true, skipped: 'daily_cap' };
  const data = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists ? snapshot.data() : null;
    if (Number(current?.unconfirmedSends) >= MAX_UNCONFIRMED_SENDS) return 'unconfirmed';
    if (!current || current.notifiedAt || typeof current.message !== 'string' || !current.message.trim()) return null;
    if (Number(current.notifyingAt) > nowMs - CLAIM_LEASE_MS) return 'claimed';
    transaction.set(ref, { notifyingAt: nowMs }, { merge: true });
    return current;
  });
  if (!data) return { ok: true, skipped: 'nothing_to_send' };
  if (data === 'claimed') return { ok: false, error: 'claimed_by_another_run' };
  if (data === 'unconfirmed') return { ok: true, skipped: 'unconfirmed' };
  const release = () => ref.set({ notifyingAt: FieldValue.delete() }, { merge: true });
  try {
    await prepare();
    const { accepted = [], ambiguous = [], failed = [] } = await send([{ payload: contactSubmissionEmail(data), recipient: { email: CONTACT_MAILBOX }, meta: {} }]);
    if (accepted.length) {
      await ref.set({ notifiedAt: nowMs, notifyingAt: FieldValue.delete() }, { merge: true });
      return { ok: true };
    }
    if (ambiguous.length || failed.some((item) => item?.ambiguousDelivery)) {
      await ref.set({ unconfirmedSends: (Number(data.unconfirmedSends) || 0) + 1, notifyingAt: FieldValue.delete() }, { merge: true });
      return { ok: false, error: 'send_unconfirmed' };
    }
    await release();
    return { ok: false, error: `send_failed:${String(failed[0]?.error || 'unknown').slice(0, 120)}` };
  } catch (error) {
    await release();
    throw error;
  }
}
