/**
 * stop-reply-handler.js — Cloudflare Email Routing Worker for inbound
 * STOP/UNSUBSCRIBE replies (follow-up #2620, item 2; extended for the
 * newsletter mailbox — Apple Mail's `List-Unsubscribe` mailto: fallback lands
 * here as a plain email, e.g. "Please unsubscribe x@y.ch from Frontaliere
 * Weekly").
 *
 * Cloudflare Email Routing forwards every @frontaliereticino.ch message; this
 * Worker is bound (Email Routing → custom address → "Send to a Worker") to the
 * addresses in scripts/cf-email-worker-setup.mjs's ROUTING_RULES, all routed to
 * the SAME worker and branched on the recipient (`message.to`):
 *   - the cold-email outreach reply address (env.OUTREACH_ADDRESS,
 *     valerie@…) → handleOutreachReply
 *   - the newsletter mailbox (env.NEWSLETTER_ADDRESS, newsletter@…) →
 *     handleNewsletterUnsubscribe
 *   - every other bound address (alerts@, abuse@, …, i.e. the addresses our
 *     outbound mail is sent FROM, where autoresponders reply) → no
 *     classification at all, forward only
 *
 * Before ANY of that, an inbound message that is an automatic response
 * (out-of-office, autoresponder — RFC 3834) is dropped: see isAutoReply.
 *
 * handleOutreachReply, on a STOP/UNSUBSCRIBE intent, POSTs { from, subject,
 * body } to the outreachStopReply Cloud Function (secret-gated via
 * STOP_SECRET), which reverse-maps the sender → companyKey and writes
 * employer_outreach_suppression/{companyKey} — the SAME suppression
 * send-cold-emails.mjs honours.
 *
 * handleNewsletterUnsubscribe, on a STRICTER intent match
 * (NEWSLETTER_STOP_INTENT_PATTERNS below — explicit opt-out vocabulary only,
 * since this path writes an ACTUAL Firestore unsubscribe for a real
 * subscriber, not just a suppression flag), HMAC-signs the sender address
 * (Web Crypto — no node:crypto in Workers) with STOP_SECRET (==
 * NEWSLETTER_SECRET) and calls the SAME one-click endpoint the newsletter's
 * own unsubscribe link/List-Unsubscribe header uses
 * (services/newsletterUrls.mjs:makeOneClickUnsubscribeUrl →
 * newsletterManageSubscription Cloud Function) — no new suppression path, no
 * new secret.
 *
 * Either way the Worker ALWAYS forwards the original message to the human
 * inbox (FORWARD_TO) so no reply is ever swallowed — STOP handling is
 * additive, not a replacement for reading replies. The ONE exception is an
 * automatic response (isAutoReply), which is accepted and discarded.
 *
 * STOP-intent detection MIRRORS scripts/lib/stop-reply-detect.mjs (single
 * source) — kept in lockstep (AGENTS.md Non-Negotiable #6); both are
 * unit-tested (tests/stop-reply-detect.test.ts, tests/cf-email-worker-stop-reply-handler.test.ts).
 *
 * Deploy + config are AUTOMATED by .github/workflows/deploy-email-worker.yml
 * (wrangler deploy + scripts/cf-email-worker-setup.mjs). Bindings:
 *   vars (wrangler.toml): STOP_REPLY_FN_URL, REPLY_TRACK_FN_URL,
 *                          NEWSLETTER_UNSUB_URL, NEWSLETTER_ADDRESS,
 *                          OUTREACH_ADDRESS
 *   secrets (CF API, set by the setup script): STOP_SECRET (== NEWSLETTER_SECRET),
 *            FORWARD_TO (the human inbox; resolved from the zone catch-all target)
 *
 * The inbound bindings (both addresses → "send to worker") are also set by the
 * setup script via the Email Routing API — no manual dashboard step.
 */

// MIRROR of scripts/lib/stop-reply-detect.mjs STOP_INTENT_PATTERNS. Keep in
// sync. Outreach-reply path only — a suppression flag on a company-owned
// mailbox, so the loose conversational forms ("stop", "remove me") are an
// acceptable false-positive rate.
const STOP_INTENT_PATTERNS = [
  /\bstop\b/i,
  /\bunsubscribe\b/i,
  /\bunsub\b/i,
  /\bdisiscriv\w*/i,
  /\brimuovet?em?i\b/i,
  /\bcancellat?em?i\b/i,
  /\bcancellate(?:mi|ci)?\b/i,
  /\bremove\s+me\b/i,
  /\bopt[\s-]?out\b/i,
  /non\s+(?:mi\s+)?(?:scriv|contatt|invi|mandat?)\w*\s+pi[uù]/i,
  /annull\w*\s+l\W?iscrizione/i,
];

// Newsletter-mailbox path only. Its trigger writes an ACTUAL Firestore
// unsubscribe for a real subscriber (stronger than the outreach path's
// suppression flag), so it matches ONLY explicit opt-out vocabulary — no
// standalone "stop" or "remove me", which show up in ordinary reader replies
// ("will this stop working next month?", "please remove me from your
// spreadsheet, not the newsletter") and would opt someone out by mistake.
const NEWSLETTER_STOP_INTENT_PATTERNS = [
  /\bunsubscribe\b/i,
  /\bunsub\b/i,
  /\bdisiscriv\w*/i,
  /\bopt[\s-]?out\b/i,
  /annull\w*\s+l\W?iscrizione/i,
];

// MIRROR of scripts/lib/stop-reply-detect.mjs AUTO_REPLY_SUBJECT_MARKER /
// AUTO_REPLY_SUBJECT_PATTERNS (the queue-side processor needs the same subject
// rules). Kept byte-identical by an assertion in
// tests/cf-email-worker-stop-reply-handler.test.ts — drift fails CI.
//
// Subject shapes autoresponders use when they omit the RFC 3834 headers below.
// Anchored at the start (after any Re:/AW:/R: prefix chain) or bracketed at the
// end — the two forms real out-of-office subjects take ("Out of office Re: …",
// "Automatic reply: …", "… [Out of Office]"). Never a bare substring match, so
// a human writing "Re: our out of office policy" is not dropped.
const AUTO_REPLY_SUBJECT_MARKER =
  'out\\s+of\\s+(?:the\\s+)?office|automatic(?:al)?\\s+repl(?:y|ies)|auto[\\s-]?repl(?:y|ies)|automatische\\s+antwort|abwesenheits?notiz|risposta\\s+automatica|assente\\s+dall\\W?ufficio|fuori\\s+sede|r[ée]ponse\\s+automatique|absence\\s+du\\s+bureau|respuesta\\s+autom[áa]tica';
const AUTO_REPLY_SUBJECT_PATTERNS = [
  new RegExp(`^\\s*(?:(?:re|r|aw|antw|rif|tr|fwd?)\\s*:\\s*)*(?:${AUTO_REPLY_SUBJECT_MARKER})`, 'i'),
  new RegExp(`[[(]\\s*(?:${AUTO_REPLY_SUBJECT_MARKER})\\s*[\\])]\\s*$`, 'i'),
];

/**
 * RFC 3834 (+ de-facto vendor headers) automatic-response detection.
 *
 * An out-of-office / autoresponder is NOT a human reply, and treating it as one
 * is wrong three separate ways:
 *   1. it is forwarded to the human inbox as pure noise (the incident that
 *      started this: a vacation responder answering a job-alert send landed in
 *      the owner's inbox via the zone catch-all);
 *   2. handleOutreachReply records it through outreachReplyTrack, so the admin
 *      dashboard shows "this company replied" when nobody did;
 *   3. the STOP/unsubscribe intent patterns run over its body — and a corporate
 *      auto-reply footer routinely carries the word "unsubscribe", which on the
 *      newsletter path writes a REAL Firestore unsubscribe for a subscriber who
 *      never asked for one.
 *
 * So a detected auto-reply is accepted and discarded: not classified, not
 * tracked, not forwarded.
 *
 * @param {{ get?: (name: string) => string | null | undefined } | null | undefined} headers
 * @param {string} [subject]
 * @returns {boolean}
 */
export function isAutoReply(headers, subject = '') {
  const header = (name) => {
    try { return String(headers?.get?.(name) ?? '').trim().toLowerCase(); }
    catch { return ''; }
  };

  // RFC 3834 §5: any value other than the explicit "no" marks an automatically
  // generated message (auto-replied / auto-generated / auto-notified).
  const autoSubmitted = header('auto-submitted');
  if (autoSubmitted && autoSubmitted !== 'no') return true;

  // De-facto vendor markers (Gmail vacation responder, Exchange, cPanel,
  // Zimbra, older Sendmail-era autoresponders).
  if (['yes', 'true', '1'].includes(header('x-autoreply'))) return true;
  if (header('x-autorespond')) return true;
  if (header('x-autoreply-from')) return true;

  const precedence = header('precedence');
  if (precedence === 'auto_reply' || precedence === 'auto-reply') return true;
  // `Precedence: bulk|list|junk` alone is ambiguous — plenty of human-sent mail
  // from mailing lists carries it — so it only counts alongside a second
  // automated signal (Exchange stamps X-Auto-Response-Suppress on its own
  // generated mail).
  if (['bulk', 'list', 'junk'].includes(precedence) && header('x-auto-response-suppress')) return true;

  return AUTO_REPLY_SUBJECT_PATTERNS.some((re) => re.test(String(subject || '')));
}

// ── Delivery Status Notification (bounce) detection + parsing ─
//
// Maileroo's return_path for frontaliereticino.ch is a local part on OUR domain
// (measured 2026-08-21 via GET /v1/domains/83576: `"return_path": "abuse"`), and
// the zone MX are Cloudflare Email Routing. An ISP that accepts a message at
// SMTP time and rejects it afterwards therefore reports the failure HERE, by
// mail, and never to the ESP — so a bounce that never reaches a provider
// webhook is not an edge case, it is the normal shape of an asynchronous
// bounce for this domain. Measured that day: jorgeromero@bluewin.ch was
// recorded `delivered` by Maileroo at the same second Swisscom's report
// arrived, and stayed fully mailable.
//
// This branch runs BEFORE isAutoReply on purpose. RFC 3464 reports routinely
// carry `Auto-Submitted: auto-replied`, which isAutoReply drops on sight — so
// the conforming reports were being discarded unread and the non-conforming
// ones (Swisscom sends no Auto-Submitted at all) were forwarded as inbox noise.
// Neither reached the suppression model.
const DSN_SENDER_LOCALPARTS = [
  'mailer-daemon', 'mailerdaemon', 'postmaster', 'noreply', 'no-reply',
  'bounce', 'bounces', 'bounce-daemon',
];
// Subject shapes a bounce takes when the Content-Type does not say `report`.
// Anchored loosely (a DSN subject is machine-written, not conversational) but
// only ever consulted together with a daemon sender, so a human writing
// "delivery failed?" from their own address is not swallowed.
const DSN_SUBJECT_RE = /(delivery\s+status\s+notification|undeliverable|delivery\s+(?:has\s+)?failed|delivery\s+failure|returned\s+mail|mail\s+delivery\s+failed|failure\s+notice|unzustellbar|unzustellbare|nachricht\s+konnte\s+nicht\s+zugestellt|messaggio\s+non\s+(?:recapitato|consegnato)|mancata\s+consegna|avis\s+de\s+non[\s-]remise|[ée]chec\s+de\s+(?:la\s+)?remise)/i;

/**
 * How confident, from headers alone, that this inbound message is a delivery
 * report about mail WE sent:
 *   - 'confirmed': RFC 6522 multipart/report, or a known daemon local-part
 *     with a bounce subject — the only two shapes measured in real traffic
 *     (Swisscom/Bluewin report, 2026-08-21).
 *   - 'ambiguous': ONLY the empty-envelope-sender + subject heuristic
 *     matched. Cloudflare surfaces `MAIL FROM: <>` as an empty `from`, which
 *     is the other RFC-mandated bounce marker, but a non-conformant relay
 *     (some corporate forwarders) can ALSO blank the envelope sender on a
 *     genuine human reply — so a coincidental subject match here is not
 *     proof. See parseDeliveryStatusReport's requireExplicitRecipient for how
 *     this is kept from mis-suppressing that reply (#6264).
 *   - 'none': not a delivery report.
 *
 * @param {{ get?: (name: string) => string | null | undefined } | null | undefined} headers
 * @param {string} [from]
 * @param {string} [subject]
 * @returns {'confirmed' | 'ambiguous' | 'none'}
 */
export function classifyDeliveryStatusReport(headers, from = '', subject = '') {
  const header = (name) => {
    try { return String(headers?.get?.(name) ?? '').trim().toLowerCase(); }
    catch { return ''; }
  };

  // RFC 6522: multipart/report is the machine-readable marker. The report-type
  // parameter is REQUIRED by the RFC and omitted in practice — the Swisscom
  // report measured on 2026-08-21 sends a bare
  // `Content-Type: multipart/report; boundary="…"` — so matching on the media
  // type alone is what actually catches real traffic.
  if (/multipart\/report/i.test(header('content-type'))) return 'confirmed';

  const sender = extractSenderEmail(from);
  const localPart = sender.split('@')[0];
  if (!sender) return DSN_SUBJECT_RE.test(String(subject || '')) ? 'ambiguous' : 'none';
  return DSN_SENDER_LOCALPARTS.includes(localPart) && DSN_SUBJECT_RE.test(String(subject || ''))
    ? 'confirmed'
    : 'none';
}

/**
 * Is this inbound message a delivery report about mail WE sent? Boolean
 * convenience wrapper over classifyDeliveryStatusReport — callers that need
 * to distinguish 'confirmed' from 'ambiguous' (to decide how much to trust
 * the extracted recipient) should call that directly instead.
 *
 * @param {{ get?: (name: string) => string | null | undefined } | null | undefined} headers
 * @param {string} [from]
 * @param {string} [subject]
 */
export function isDeliveryStatusReport(headers, from = '', subject = '') {
  return classifyDeliveryStatusReport(headers, from, subject) !== 'none';
}

// The report quotes the original message's headers in a `text/rfc822-headers`
// (or `message/rfc822`) part. Everything about OUR message — who it was really
// for, which campaign, which message id — is read from there and nowhere else:
// the top-level `To:` of the report itself is our own abuse@ address, and
// taking it would file the bounce against ourselves.
const QUOTED_PART_RE = /content-type:\s*(?:text\/rfc822-headers|message\/rfc822)/i;

function fieldIn(text, name) {
  // Header field with RFC 5322 folded continuation lines.
  const re = new RegExp(`^${name}:[ \\t]*(.*(?:\\r?\\n[ \\t]+.*)*)$`, 'im');
  const m = text.match(re);
  return m ? m[1].replace(/\r?\n[ \t]+/g, ' ').trim() : '';
}

/**
 * Pull the machine-readable parts out of a delivery report.
 *
 * Returns `recipient: ''` when the report cannot be attributed — the caller
 * must then fall through to plain forwarding rather than guess. In particular
 * NOTHING is read out of the human-prose section: Swisscom lists the failed
 * address there as a bullet, in four languages, and mining prose for an address
 * to suppress is exactly the kind of heuristic that ends up suppressing the
 * wrong person.
 *
 * @param {string} raw the report's raw source (headers + body)
 * @param {string} [ownDomain] our domain, never a valid bounce subject
 * @param {{ requireExplicitRecipient?: boolean }} [opts] when
 *   `requireExplicitRecipient` is true, the quoted-headers `To:` fallback is
 *   ignored and only the explicit RFC 3464 Final-Recipient/Original-Recipient
 *   field is trusted. Set this for reports classified only 'ambiguous' by
 *   classifyDeliveryStatusReport: a human forward that attaches the original
 *   message (many mail clients' "forward as attachment" produces a
 *   message/rfc822 part) would otherwise have ITS `To:` read as a bounced
 *   recipient and get silently suppressed instead of reaching a human
 *   (#6264) — a line literally reading `Final-Recipient: rfc822; …` is not
 *   something genuine correspondence produces by coincidence.
 */
export function parseDeliveryStatusReport(raw, ownDomain = 'frontaliereticino.ch', opts = {}) {
  const { requireExplicitRecipient = false } = opts || {};
  const text = String(raw || '');
  const empty = {
    recipient: '', status: '', action: '', diagnosticCode: '',
    campaignId: '', originalMessageId: '', reportingMta: '',
  };
  if (!text) return empty;

  const quotedAt = text.search(QUOTED_PART_RE);
  const quoted = quotedAt >= 0 ? text.slice(quotedAt) : '';

  // 1. RFC 3464 message/delivery-status — the authoritative field.
  // 2. The quoted original `To:` — needed because that part is allowed to be,
  //    and in the measured Swisscom report actually is, EMPTY. Skipped when
  //    requireExplicitRecipient (see opts doc above).
  const finalRecipient = fieldIn(text, 'Final-Recipient') || fieldIn(text, 'Original-Recipient');
  const quotedTo = quoted ? fieldIn(quoted, 'To') : '';
  const recipientSource = requireExplicitRecipient ? finalRecipient : (finalRecipient || quotedTo);
  const recipient = extractSenderEmail(
    recipientSource.replace(/^[a-z0-9-]+\s*;\s*/i, ''),
  );

  // A report naming one of our own addresses is either a loop or a forgery.
  if (!recipient || recipient.endsWith(`@${String(ownDomain).toLowerCase()}`)) return empty;

  const statusField = fieldIn(text, 'Status');
  const status = (statusField.match(/\d\.\d{1,3}\.\d{1,3}/) || [''])[0];

  return {
    recipient,
    status,
    action: (fieldIn(text, 'Action').match(/^[a-z-]+/i) || [''])[0].toLowerCase(),
    diagnosticCode: fieldIn(text, 'Diagnostic-Code').slice(0, 300),
    campaignId: quoted ? (fieldIn(quoted, 'X-Campaign-Id') || fieldIn(quoted, 'X-Tag-campaign_id')) : '',
    originalMessageId: quoted ? fieldIn(quoted, 'Message-ID') : '',
    reportingMta: fieldIn(text, 'Reporting-MTA').replace(/^[a-z0-9-]+\s*;\s*/i, '').slice(0, 120),
  };
}

export function isStopReply(subject, body, patterns = STOP_INTENT_PATTERNS) {
  const haystack = `${subject || ''}\n${body || ''}`;
  if (!haystack.trim()) return false;
  return patterns.some((re) => re.test(haystack));
}

// MIRROR of scripts/lib/stop-reply-detect.mjs extractSenderEmail. Keep in sync.
export function extractSenderEmail(fromHeader) {
  const raw = String(fromHeader || '').trim();
  if (!raw) return '';
  const angle = raw.match(/<([^>]+)>/);
  const candidate = (angle ? angle[1] : raw).trim();
  const m = candidate.match(/[^\s<>"']+@[^\s<>"']+\.[^\s<>"']+/);
  return m ? m[0].toLowerCase().replace(/[).,;]+$/, '') : '';
}

// Web Crypto HMAC-SHA256 hex digest — byte-identical to Node's
// createHmac('sha256', secret).update(message).digest('hex')
// (functions/src/lib/newsletterUrls.js:signedEmailToken, re-exported for
// scripts/ callers via services/newsletterUrls.mjs), which the Worker
// runtime cannot call directly (no node:crypto).
export async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Read a bounded prefix of the raw email stream as text. We only need the first
// few KB — a STOP intent in a reply lives at the top, and reading the whole MIME
// body (attachments etc.) would waste Worker CPU/memory.
async function readBodyPrefix(stream, maxBytes = 8192) {
  if (!stream) return '';
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
  } catch {
    // best-effort: partial read is enough for STOP detection
  } finally {
    try { reader.releaseLock(); } catch { /* noop */ }
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { merged.set(c.subarray(0, Math.min(c.length, maxBytes - off)), off); off += c.length; if (off >= maxBytes) break; }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged.subarray(0, maxBytes));
}

// Detect on subject first (cheap); read the body only if needed. Shared by
// both the outreach and newsletter paths so the "read body lazily" behavior
// can't drift between them. `prefix` is a body prefix already read by the
// caller: message.raw is a stream and can be read only once.
async function classifyStopIntent(subject, message, patterns, prefix = null) {
  if (isStopReply(subject, '', patterns)) return { stop: true, body: '' };
  const body = prefix ?? await readBodyPrefix(message.raw);
  return { stop: isStopReply(subject, body, patterns), body };
}

// The assisted-application concierge asks the customer to reply to valerie@
// with the CV attached and a few facts written in the reply. Every reply is
// handed, as the raw message, to assistedApplicationEmailCv (Cloud Function),
// which keeps its files and the stated facts on the customer's order when the
// sender is authenticated and owns an open order; a reply with only text (no
// attachment) states facts too. The reply is forwarded to the human inbox as
// always. 25 MiB is the largest message Email Routing accepts, so none is left
// out (functions/src/assistedApplicationEmailCv.js takes the same size): if one
// is ever larger, or cannot be read to the end, its first part goes with the
// header below and the candidate is told that the files did not arrive.
export const ASSISTED_CV_MAX_BYTES = 25 * 1024 * 1024;
export const TRUNCATED_MESSAGE_HEADER = 'x-message-truncated';
const TRUNCATED_MESSAGE_BYTES = 256 * 1024;
const HANDOFF_RETRY_DELAY_MS = 3_000;

// Aliases of the automated assisted application (nome.cognome.xxxx@ALIAS_DOMAIN per order, c-xxxxxxxxxx@ without a name,
// or the candidate's own nome.cognome@):
// every message goes to assistedApplicationInbound, which classifies it and
// forwards it to the candidate. Handled BEFORE the auto-reply filter (an ATS
// acknowledgement is automatic by nature) and never forwarded to the human
// inbox: it is the candidate's correspondence with the employer.
export const ASSISTED_ALIAS_DOMAIN = 'candidature.frontaliereticino.ch';
export const ASSISTED_INBOUND_MAX_BYTES = 12 * 1024 * 1024;
// The inbound function classifies with Codex: leave it time, below the Worker's own limit.
export const ASSISTED_INBOUND_TIMEOUT_MS = 25_000;

export function isAssistedAlias(address) {
  const value = String(address || '').toLowerCase();
  const [local, domain, ...rest] = value.split('@');
  if (rest.length || domain !== ASSISTED_ALIAS_DOMAIN) return false;
  // Same shapes as functions/src/assistedApplicationAlias.js: c-xxxxxxxxxx or nome.cognome.xxxx (per order),
  // or the candidate's own mario.rossi / mario.rossi2 (functions/src/lib/candidateAddress.js, at most 17 characters).
  // tests/cf-email-worker-stop-reply-handler.test.ts compares this with both.
  return (local.length <= 40
    && /^(?:c-[a-z2-9]{10}|[a-z]+(?:-[a-z]+)*(?:\.[a-z]+(?:-[a-z]+)*){0,3}\.[a-z2-9]{4})$/.test(local))
    || (local.length <= 17
      && /^[a-z]+(?:-[a-z]+)*\.[a-z]+(?:-[a-z]+)*(?:[2-9]|[1-9][0-9]{1,2})?$/.test(local));
}

// Reads the one-shot raw stream: all of it up to maxBytes (bytes: null when
// larger or cut on the way), and always its first 8 KB (head) and 256 KB
// (start), because the stream cannot be read again and the STOP classification
// needs the body prefix. With the size known, the bytes go straight into one
// buffer: a large message is never held twice in the Worker's memory.
const HEAD_BYTES = 8192;
async function readAllBytes(stream, maxBytes, knownSize = 0) {
  if (!stream) return { bytes: new Uint8Array(0), head: new Uint8Array(0), start: new Uint8Array(0) };
  const reader = stream.getReader();
  let buffer = new Uint8Array(Math.min(Math.max(Number(knownSize) || 0, 64 * 1024), maxBytes));
  let total = 0;
  let complete = false;
  try {
    while (total <= maxBytes) {
      const { done, value } = await reader.read();
      if (done) {
        complete = true;
        break;
      }
      const room = Math.min(value.length, maxBytes - total);
      if (total + room > buffer.length) {
        const larger = new Uint8Array(Math.min(Math.max(buffer.length * 2, total + room), maxBytes));
        larger.set(buffer.subarray(0, total));
        buffer = larger;
      }
      buffer.set(value.subarray(0, room), total);
      total += value.length;
    }
  } catch (error) {
    if (!total) throw error;
  } finally {
    try { reader.releaseLock(); } catch { /* noop */ }
  }
  const read = buffer.subarray(0, Math.min(total, maxBytes));
  return {
    bytes: complete && total <= maxBytes ? read : null,
    head: read.subarray(0, HEAD_BYTES),
    start: read.subarray(0, TRUNCATED_MESSAGE_BYTES),
  };
}

// The candidate's files exist only in this message: a refused or broken handoff
// is tried once more. Safe to repeat, the function stores each file once.
async function handOverCandidateReply(env, body, truncatedSize = 0) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(env.ASSISTED_CV_FN_URL, {
        method: 'POST',
        headers: {
          'content-type': 'message/rfc822',
          'x-stop-secret': env.STOP_SECRET,
          ...(truncatedSize ? { [TRUNCATED_MESSAGE_HEADER]: String(truncatedSize) } : {}),
        },
        body,
      });
      if (!response || response.status < 500) return;
    } catch { /* network: tried again below */ }
    // After that the reply is still in the human inbox, as every reply is.
    if (attempt > 1) return;
    await new Promise((resolve) => { setTimeout(resolve, HANDOFF_RETRY_DELAY_MS); });
  }
}

async function handleOutreachReply({ from, to = '', subject, message, env, ctx }) {
  // Track EVERY inbound reply (best-effort) so the admin dashboard can show
  // whether a company replied. Only from+subject are needed (no body read),
  // so this runs cheaply on every message. Additive to STOP suppression below.
  if (env.REPLY_TRACK_FN_URL && env.STOP_SECRET) {
    const track = fetch(env.REPLY_TRACK_FN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-stop-secret': env.STOP_SECRET },
      body: JSON.stringify({ from, subject }),
    }).catch(() => { /* best-effort telemetry; never block forwarding */ });
    ctx.waitUntil(track);
  }

  let prefix = null;
  const ownerReply = to === (env.OUTREACH_ADDRESS || '').trim().toLowerCase()
    && env.ASSISTED_INBOUND_FN_URL && ['in-reply-to', 'references'].some(name =>
      /@(?:candidature\.)?frontaliereticino\.ch>/i.test(message.headers?.get(name) || ''));
  const candidateReply = Boolean(env.ASSISTED_CV_FN_URL);
  // Read the one-shot stream once and reuse it for both authenticated handoffs.
  if (env.STOP_SECRET && !isAssistedAlias(to) && (ownerReply || candidateReply)) {
    const { bytes, head, start } = await readAllBytes(message.raw, ASSISTED_CV_MAX_BYTES, message.rawSize)
      .catch(() => ({ bytes: null, head: null, start: null }));
    if (head) prefix = new TextDecoder('utf-8', { fatal: false }).decode(head);
    if (candidateReply && (bytes || start?.length)) {
      // Cut: the real size, or at least the one reached.
      ctx.waitUntil(handOverCandidateReply(env, bytes || start, bytes ? 0 : Math.max(Number(message.rawSize) || 0, start.length)));
    }
    if (bytes && ownerReply && bytes.length <= ASSISTED_INBOUND_MAX_BYTES) {
      const handoff = fetch(env.ASSISTED_INBOUND_FN_URL, {
        method: 'POST',
        headers: { 'content-type': 'message/rfc822', 'x-stop-secret': env.STOP_SECRET, 'x-envelope-to': to },
        body: bytes,
        signal: AbortSignal.timeout(ASSISTED_INBOUND_TIMEOUT_MS),
      }).catch(() => { /* unmatched and failed handoffs still reach the human inbox */ });
      ctx.waitUntil(handoff);
    }
  }

  const { stop, body } = await classifyStopIntent(subject, message, undefined, prefix);

  if (stop && env.STOP_REPLY_FN_URL && env.STOP_SECRET) {
    // Fire-and-forget the suppression POST; never block forwarding on it.
    const suppress = fetch(env.STOP_REPLY_FN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-stop-secret': env.STOP_SECRET },
      body: JSON.stringify({ from, subject, body: body.slice(0, 2000) }),
    }).catch(() => { /* best-effort; the cron processor is the safety net */ });
    ctx.waitUntil(suppress);
  }
}

/**
 * Parse a delivery report and hand it to inboundBounceReport, which applies the
 * same suppression path the provider webhooks use.
 *
 * Returns true when the report was attributed and the POST accepted, which is
 * the ONLY case where the message is not forwarded: an attributed bounce is
 * machine-handled noise. Anything unparseable is forwarded untouched, so a
 * report we cannot read is still a report a human can read.
 *
 * @param {{ requireExplicitRecipient?: boolean }} [opts] forwarded to
 *   parseDeliveryStatusReport — see its doc.
 */
async function handleBounceReport({ message, env }, opts = {}) {
  if (!env.BOUNCE_REPORT_FN_URL || !env.STOP_SECRET) return false;

  // The prose preamble of a real report is long — the Swisscom one repeats
  // itself in four languages before the machine-readable parts — so the 8 KB
  // used for STOP detection would cut the quoted headers off. This path reads
  // far enough to reach them and no further.
  const raw = await readBodyPrefix(message.raw, 64 * 1024);
  const report = parseDeliveryStatusReport(raw, undefined, opts);
  if (!report.recipient) return false;

  try {
    const res = await fetch(env.BOUNCE_REPORT_FN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-stop-secret': env.STOP_SECRET },
      body: JSON.stringify(report),
    });
    // Awaited, not fire-and-forget: whether the message is forwarded depends on
    // the answer, so there is nothing to hand to waitUntil.
    return res.ok;
  } catch {
    return false;
  }
}

async function handleNewsletterUnsubscribe({ from, subject, message, env, ctx }) {
  const { stop } = await classifyStopIntent(subject, message, NEWSLETTER_STOP_INTENT_PATTERNS);
  if (!stop) return;

  const senderEmail = extractSenderEmail(from);
  if (!senderEmail || !env.STOP_SECRET || !env.NEWSLETTER_UNSUB_URL) return;

  const unsub = (async () => {
    const token = await hmacHex(env.STOP_SECRET, senderEmail);
    const url = `${env.NEWSLETTER_UNSUB_URL}?action=unsubscribe&email=${encodeURIComponent(senderEmail)}&token=${token}&format=json`;
    return fetch(url);
  })().catch(() => { /* best-effort; the recipient still reaches the human inbox below */ });
  ctx.waitUntil(unsub);
}

export default {
  /**
   * Cloudflare Email Routing entrypoint.
   * @param {EmailMessage} message
   * @param {Record<string, string>} env
   * @param {ExecutionContext} ctx
   */
  async email(message, env, ctx) {
    // Everything that reads off `message` before the forward must be
    // throw-proof: a throw here escapes the handler, Email Routing treats the
    // message as failed and the sender gets a bounce — the exact opposite of
    // the "no reply is ever lost" guarantee below. `headers.get` on a malformed
    // or duplicated header is the realistic way that happens.
    let from = '';
    let to = '';
    let subject = '';
    let auto = false;
    // Whether the reads below ALL completed. A partial failure must fail
    // CLOSED: if `headers.get('subject')` throws after `to` already resolved,
    // `auto` keeps its `false` default, so isAutoReply never actually ran — and
    // classifying anyway would send an unexamined message down the STOP path
    // with `subject: ''`, where classifyStopIntent still reads the body. An
    // out-of-office footer carrying the word "unsubscribe" would then suppress
    // a company that never opted out: exactly the bug this filter exists to
    // prevent, re-entered through a partial-read path. Unreadable headers mean
    // we cannot know whether this is an automatic response, so we do not guess
    // — forward only.
    let readOk = false;
    try {
      from = message.from || '';
      // `message.to` is the SMTP envelope-to (RFC 5321 RCPT TO), not the `To:`
      // header (RFC 5322) — envelope addresses are bare per spec, so a
      // display-name wrapper ("Frontaliere Newsletter" <newsletter@…>) should
      // never reach here. Normalized defensively anyway via the same bare-address
      // extraction used for `from` below, in case an upstream relay is
      // non-conformant.
      to = extractSenderEmail(message.to);
      subject = (message.headers && message.headers.get && message.headers.get('subject')) || '';
      auto = isAutoReply(message.headers, subject);
      readOk = true;
    } catch {
      // Unreadable envelope/headers: fall through with the empty defaults and
      // let the forward below still happen. Never classified, never dropped.
    }

    if (readOk && isAssistedAlias(to)) {
      let failure = 'not_configured';
      if (env.ASSISTED_INBOUND_FN_URL && env.STOP_SECRET) {
        const { bytes } = await readAllBytes(message.raw, ASSISTED_INBOUND_MAX_BYTES).catch(() => ({ bytes: null }));
        failure = 'too_large';
        if (bytes) {
          // The handoff is awaited: an employer's reply must never be accepted
          // here and then lost on a 5xx or a network error.
          try {
            const response = await fetch(env.ASSISTED_INBOUND_FN_URL, {
              method: 'POST',
              headers: { 'content-type': 'message/rfc822', 'x-stop-secret': env.STOP_SECRET, 'x-envelope-to': to },
              body: bytes,
              signal: AbortSignal.timeout(ASSISTED_INBOUND_TIMEOUT_MS),
            });
            if (response.ok) return;
            failure = `http_${response.status}`;
          } catch {
            failure = 'network';
          }
        }
      }
      // Not handed over: always rejected, so the sender's server reports it
      // and the employer can send it again (review of #10491: a reply is never
      // silently accepted). The owner's inbox gets a copy first, best effort,
      // so she can act before the resend.
      if (env.FORWARD_TO) {
        try {
          await message.forward(env.FORWARD_TO, new Headers({ 'X-Frontaliere-Alias-Fallback': `${failure} ${to}` }));
        } catch { /* the reject below still reports it */ }
      }
      try { message.setReject(failure === 'too_large' ? 'Message too large for this address' : 'Temporary failure, please retry later'); } catch { /* noop */ }
      return;
    }

    // A delivery report is examined BEFORE the auto-reply filter, because many
    // reports set Auto-Submitted and would otherwise be dropped unread — see
    // classifyDeliveryStatusReport. A report that was attributed and accepted
    // is fully handled, so it is not forwarded; anything else falls through.
    const dsnConfidence = readOk ? classifyDeliveryStatusReport(message.headers, from, subject) : 'none';
    if (dsnConfidence !== 'none') {
      let handled = false;
      try {
        // 'ambiguous' (empty envelope sender + coincidental subject match,
        // no multipart/report structure and no known daemon sender) does not
        // trust the quoted-headers `To:` fallback — see
        // parseDeliveryStatusReport's requireExplicitRecipient doc (#6264).
        handled = await handleBounceReport({ message, env }, { requireExplicitRecipient: dsnConfidence === 'ambiguous' });
      } catch {
        // Never let a malformed report cost the forward below.
      }
      if (handled) return;
    }

    // An automatic response is not a reply: drop it before any classification,
    // tracking or forwarding happens (see isAutoReply for why all three).
    if (auto) return;

    const newsletterAddress = (env.NEWSLETTER_ADDRESS || '').trim().toLowerCase();
    const outreachAddress = (env.OUTREACH_ADDRESS || '').trim().toLowerCase();
    const isNewsletterAddress = !!newsletterAddress && to === newsletterAddress;
    // Only valerie@ + newsletter@ used to be bound here, so "not the newsletter
    // mailbox" was a safe proxy for "the outreach mailbox". Now that the
    // addresses our outbound mail is sent FROM (alerts@, abuse@, …) are bound
    // too, the outreach paths must fire ONLY for the outreach mailbox —
    // otherwise a message to alerts@ would be logged as a company reply and run
    // through STOP suppression. The fallback keeps the pre-OUTREACH_ADDRESS
    // behavior if the var is not deployed yet.
    const isOutreachAddress = outreachAddress ? to === outreachAddress : !isNewsletterAddress;

    try {
      if (!readOk) {
        // Fail closed — see readOk above. Forward untouched, classify nothing.
      } else if (isNewsletterAddress) {
        await handleNewsletterUnsubscribe({ from, subject, message, env, ctx });
      } else if (isOutreachAddress) {
        await handleOutreachReply({ from, to, subject, message, env, ctx });
      }
    } catch {
      // Classification is best-effort: a throw here must never cost us the
      // forward below (a rejected message would bounce back to the sender).
    }

    // ALWAYS forward to the human inbox so no reply is ever lost.
    if (env.FORWARD_TO) {
      try { await message.forward(env.FORWARD_TO); } catch { /* recipient may be unverified; ignore */ }
    }
  },
};
