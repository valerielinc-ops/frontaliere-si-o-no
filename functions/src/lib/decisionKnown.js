/**
 * decisionKnown.js — the values of a person that decisionRedaction.js strikes out of a text before it goes
 * to a decision model. One builder for the server and for the bench's collector, so they never drift.
 *
 * A name shows up in more than one spelling: the order's, the CV's, the profile's, the one inside the
 * alias address (`nome.cognome.xxxx`) and the one written in the To line of the message (measured on
 * 143 real messages: 3 kept a name the order's own spelling did not cover). All of them go in as names, so
 * each word is struck out, without accents and when glued to the greeting.
 */

import { decodeEncodedWords } from './mimeMessage.js';

const MAILBOX_NAME = /^\s*"?([^"<>@]+?)"?\s*<[^>]*>\s*$/;

const text = (value) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');
const present = (values) => [...new Set(values.map(text).filter(Boolean))];

/** The display names of the mailboxes of a To/Cc header value («Mario Rossi <alias@…>» → «Mario Rossi»). */
export function mailboxNames(value) {
  const names = [];
  let current = '';
  let quoted = false;
  for (const character of decodeEncodedWords(String(value || ''))) {
    if (character === '"') quoted = !quoted;
    if (character === ',' && !quoted) { names.push(current); current = ''; } else current += character;
  }
  names.push(current);
  return present(names.map((mailbox) => MAILBOX_NAME.exec(mailbox)?.[1]?.replace(/\s+/g, ' ')))
    .filter((name) => name.length >= 3);
}

/** The names written in the recipient lines of a parsed message (`headers` is a list of [lowercase key, value]). */
export function recipientNamesOf(headers) {
  return (Array.isArray(headers) ? headers : [])
    .filter(([key]) => key === 'to' || key === 'cc')
    .flatMap(([, value]) => mailboxNames(value));
}

/** The words of an alias address's local part that are not its random tail: `mario.rossi.k3j2` → mario, rossi. */
export function aliasNameWords(address) {
  const local = text(address).split('@')[0] || '';
  if (!local || /^c-[a-z0-9]{10}$/.test(local)) return [];
  return local.split('.').slice(0, -1).flatMap((part) => part.split('-')).filter((word) => word.length >= 3);
}

/**
 * @param {object} [order] the order document (applicantName, emails, phone, alias)
 * @param {object} [profile] the draft's profile read from the CV (fullName, firstName, lastName, contacts, address)
 * @param {object} [extra] `identity` (the draft's identity block), `recipientNames` (see recipientNamesOf)
 */
export function knownValuesOf(order = {}, profile = {}, { identity = {}, recipientNames = [] } = {}) {
  const o = order || {};
  const p = profile || {};
  const id = identity || {};
  const alias = text(o.candidateAlias?.address);
  const aliasLocal = alias.split('@')[0] || '';
  return {
    name: present([o.applicantName, o.fullName, id.name, ...recipientNames]),
    fullName: present([p.fullName, p.name, id.fullName]),
    firstName: present([o.firstName, p.firstName, p.givenName, id.firstName, id.givenName]),
    lastName: present([o.lastName, p.lastName, p.familyName, p.surname, id.lastName, id.familyName]),
    givenName: aliasNameWords(alias),
    values: present([
      o.applicantEmail, o.applicantPhone, o.customerEmail, alias, aliasLocal.length >= 6 ? aliasLocal : '',
      id.email, id.phone, p.email, p.phone, p.location, p.linkedin, p.website, p.dateOfBirth,
      p.address?.street, p.address?.postalCode, p.address?.city,
    ]),
  };
}
