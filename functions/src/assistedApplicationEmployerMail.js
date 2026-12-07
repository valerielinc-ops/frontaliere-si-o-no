/**
 * What every e-mail we send to an employer in the candidate's name shares:
 * the application (scripts/assisted-application/lib/submit.mjs) and its
 * follow-ups (assistedApplicationFollowupSweep.js).
 */

export const EMPLOYER_MAIL_FROM = 'valerie@frontaliereticino.ch';
// These adapters preserve both Reply-To and dossier attachments. Maileroo
// remains first; a definite rejection can fall back without losing CV files.
// The shared cascade stops on an ambiguous outcome, rather than sending twice.
export const ASSISTED_EMAIL_PROVIDERS = Object.freeze(['maileroo', 'resend']);

/** Use the persisted routing address for both headers when alias sending is configured. */
export function employerMailIdentity(order, identity) {
  const alias = order?.candidateAlias?.active === true
    ? order.candidateAlias.address
    : null;
  const routedAlias = typeof alias === 'string'
    && /^[a-z0-9.-]+@candidature\.frontaliereticino\.ch$/.test(alias)
    ? alias
    : null;
  const mailerooAliasApiKey = routedAlias ? process.env.MAILEROO_ASSISTED_ALIAS_API_KEY : undefined;
  return {
    from: `${senderName(identity.name)} <${mailerooAliasApiKey ? routedAlias : EMPLOYER_MAIL_FROM}>`,
    replyTo: routedAlias || EMPLOYER_MAIL_FROM,
    providers: mailerooAliasApiKey ? ['maileroo'] : ASSISTED_EMAIL_PROVIDERS,
    ...(mailerooAliasApiKey && { mailerooAliasApiKey }),
  };
}

/** Provider tracking references are not RFC Message-IDs used for reply threading. */
export function replyThreadMessageId(send, requestedMessageId) {
  if (typeof send?.rfcMessageId === 'string' && /^<[^<>@\s]+@[^<>@\s]+>$/.test(send.rfcMessageId)) return send.rfcMessageId;
  // Maileroo generates its own Message-ID; its API reference_id is not it.
  // Keep subject threading, rather than referencing an ID the employer never received.
  if (send?.provider === 'maileroo') return null;
  return requestedMessageId || null;
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function textToHtml(text) {
  return String(text || '').trim().split(/\n\s*\n/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

/** `"Maria Rossi via Frontaliere Ticino"`: the name is the candidate's, the mailbox ours. */
export function senderName(name) {
  const safe = String(name || '').replace(/["<>\\\r\n]/g, '').trim().slice(0, 80);
  return safe ? `"${safe} via Frontaliere Ticino"` : 'Frontaliere Ticino';
}

/** "Re: <subject>" once, whatever the language the original used. */
export function replySubject(subject) {
  const text = String(subject || '').trim();
  return /^(re|aw|r|rif)\s*:/i.test(text) ? text : `Re: ${text}`.trim();
}
