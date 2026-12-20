/**
 * «Chi contattare in azienda»: the pure rules, shared by the runner, the Cloud Functions and the coverage script.
 *
 * After a confirmed send, a background search proposes people named on PUBLIC pages (the employer's site, press
 * releases, team pages, articles). The model only proposes: a person is kept when WE open the source and the page
 * itself names the person, the company and the role. Nothing is inferred and no address or phone number is ever
 * stored or shown (the record has no field for them): the candidate gets a name, a role, a link to the page and a
 * short message to write themselves. We send nothing to anyone.
 *
 * The data belongs to third parties: it lives with the order (same 90 days, same purge), a person can ask not to
 * appear (an exclusion by hash of name and company), and neither names nor messages are ever logged.
 */
import { createHash } from 'node:crypto';

/** Remote Config switch (server and runner): `off` (default) | `shadow` (search and save, show nothing) | `on`. */
export const APPLICATION_CONTACTS_KEY = 'APPLICATION_CONTACTS';
/** Public Remote Config switch: `on` shows the promise line in the offers (the page itself follows APPLICATION_CONTACTS). */
export const APPLICATION_CONTACTS_PROMISE_KEY = 'APPLICATION_CONTACTS_PROMISE';

export const MAX_CONTACTS = 3;
export const MAX_HR_CONTACTS = 1;
export const MESSAGE_MAX_CHARS = 500;
const NAME_MAX_CHARS = 80;
const ROLE_MAX_CHARS = 80;
const TITLE_MAX_CHARS = 120;
const URL_MAX_CHARS = 500;

/** `off` unless the value says `shadow` or `on`; anything else, or no value, is off. */
export function contactsModeOf(value) {
  const word = String(value ?? '').trim().toLowerCase();
  return word === 'on' || word === 'shadow' ? word : 'off';
}

/**
 * The switch for this process: the environment first (the runner gets Remote Config as variables), then the
 * reader of the Cloud Functions. A read that fails leaves it off.
 */
export async function contactsMode({ env = process.env, read = null } = {}) {
  const fromEnv = String(env?.[APPLICATION_CONTACTS_KEY] || '').trim();
  if (fromEnv) return contactsModeOf(fromEnv);
  if (!read) return 'off';
  try {
    return contactsModeOf(await read(APPLICATION_CONTACTS_KEY));
  } catch {
    return 'off';
  }
}

/** Lower case, no accents, letters and digits only, single spaces: how names, companies and pages are compared. */
export function foldText(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const LEGAL_FORMS = new Set([
  'sa', 'ag', 'gmbh', 'sagl', 'sarl', 'sarl', 'srl', 'spa', 'ltd', 'inc', 'llc', 'kg', 'ug', 'plc', 'bv', 'nv', 'co', 'cie', 'et', 'e', 'und', 'and', 'the', 'di', 'de', 'der', 'die', 'das', 'le', 'la', 'il', 'of',
]);

/** The words that identify a company, without its legal form («Rossi Impianti SA» → «rossi impianti»). */
export function companyCore(company) {
  const words = foldText(company).split(' ').filter(Boolean);
  const core = words.filter((word) => !LEGAL_FORMS.has(word));
  return (core.length ? core : []).join(' ');
}

const wrap = (text) => ` ${text} `;

/** The name as two to five words of two letters or more, or null. */
function nameWords(name) {
  const words = foldText(name).split(' ').filter(Boolean);
  if (words.length < 2 || words.length > 5 || words.some((word) => word.length < 2)) return null;
  return words;
}

/** The ways a page may write the person: first and last name together, in either order. */
function nameForms(words) {
  const first = words[0];
  const last = words[words.length - 1];
  return [...new Set([words.join(' '), [last, ...words.slice(0, -1)].join(' '), `${first} ${last}`, `${last} ${first}`])];
}

/** Word positions where the phrase starts in the folded text. */
function phraseStarts(tokens, phrase) {
  const parts = phrase.split(' ');
  const starts = [];
  for (let index = 0; index + parts.length <= tokens.length; index += 1) {
    if (parts.every((part, offset) => tokens[index + offset] === part)) starts.push(index);
  }
  return starts;
}

/** A role counts for a person only when one of its occurrences starts this many words from one of the name's. */
export const ROLE_NEAR_NAME_WORDS = 15;

/** Verify the role by its local attribution, or by an unambiguous entry on the employer site. */
export function pageNamesPerson({ text, name, company, role, employerSource = false, scopedAttribution = false }) {
  const folded = foldText(text);
  if (!folded) return { ok: false, reason: 'page_empty' };
  const words = nameWords(name);
  if (!words) return { ok: false, reason: 'name_invalid' };
  const core = companyCore(company);
  if (core.length < 3) return { ok: false, reason: 'company_unverifiable' };
  const tokens = folded.split(' ');
  const forms = nameForms(words);
  const companyForms = [...new Set([foldText(company), core])];
  if (!employerSource && !scopedAttribution && !companyForms.some((form) => phraseStarts(tokens, form).length)) return { ok: false, reason: 'company_not_on_page' };
  if (!forms.some((form) => phraseStarts(tokens, form).length)) return { ok: false, reason: 'name_not_on_page' };
  const foldedRole = foldText(role);
  if (foldedRole.length < 2 || foldedRole.length > ROLE_MAX_CHARS) return { ok: false, reason: 'role_invalid' };
  if (!phraseStarts(tokens, foldedRole).length) return { ok: false, reason: 'role_not_on_page' };

  const lines = String(text).split(/[\r\n]+/u).filter((line) => line.trim());
  const units = lines.flatMap((line, index) => {
    const sentences = line.split(/[.!?;]\s+/u);
    // Team cards often render the name as a heading followed by a separate title.
    const next = lines[index + 1];
    if ((employerSource || scopedAttribution) && next && forms.includes(foldText(line)) && wrap(foldText(next)).startsWith(wrap(foldedRole))) {
      sentences.push(`${line}, ${next.split(/[.!?;]\s+/u)[0]}`);
    }
    return sentences;
  });
  const attributed = units.some((part) => {
    const unit = foldText(part);
    const unitTokens = unit.split(' ');
    const names = forms.flatMap((form) => phraseStarts(unitTokens, form));
    const roles = phraseStarts(unitTokens, foldedRole);
    // A second legal entity in the same statement makes the attribution ambiguous.
    const withoutEmployer = companyForms.reduce((value, form) => value.replaceAll(wrap(form), ' '), wrap(unit));
    if (/\b(?:sa|ag|gmbh|sagl|sarl|srl|spa|ltd|inc|llc|plc|bv|nv)\b/.test(withoutEmployer)) return false;

    const nearby = roles.some((start) => names.some((position) => Math.abs(start - position) <= ROLE_NEAR_NAME_WORDS));
    if (!nearby) return false;
    const raw = part.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/ß/g, 'ss');
    const pattern = (phrase) => phrase.replaceAll(' ', '[^\\p{L}\\p{N}]+');
    const explicit = companyForms.some((form) => {
      const employer = pattern(form);
      const title = pattern(foldedRole);
      const connector = '(?:at|of|for|chez|de la|de l|du|de|bei|der|von|fur|presso|della|dello|dell|del|di|per)';
      const affiliation = new RegExp(`(?:^|[^\\p{L}\\p{N}])${title}(?: +${connector}['’ ]+| *[–—,] *)${employer}(?:[.!?)]*$| *[,–—] *(?!(?:and|et|und|e|y|or|ou|oder|o)\\b))`, 'u');
      if (affiliation.test(raw)) return true;
      // A self-contained list entry can label the employer before the name and role.
      return forms.some((person) => new RegExp(
        `^${employer} *: *${pattern(person)} *[,–—] *${title}[.!?]*$`, 'u',
      ).test(raw.trim()));
    });
    if (explicit || (!employerSource && !scopedAttribution)) return explicit;
    // An explicit affiliation on an employer page overrides its implicit attribution.
    const foreignAffiliation = new RegExp(`(?:^|[^\\p{L}\\p{N}])${pattern(foldedRole)} +(?:at|of|for|chez|de la|de l|du|de|bei|der|von|fur|presso|della|dello|dell|del|di|per)['’ ]+\\p{L}`, 'u');
    return !foreignAffiliation.test(raw);
  });
  return attributed ? { ok: true } : { ok: false, reason: 'role_not_attributed' };
}

const HR_ROLE_RE = /(?:^| )(?:hr|rh|human resources?|risorse umane|ressources humaines|recruit\w*|talent|personal\w*|people (?:and|culture|ops|operations))(?: |$)/;

/** A role of the human-resources side (the search may return at most one of them). */
export function isHrRole(role) {
  return HR_ROLE_RE.test(foldText(role));
}

const SOCIAL_HOST_RE = /(?:^|\.)(?:linkedin\.com|xing\.com|facebook\.com|fb\.com|instagram\.com|x\.com|twitter\.com|tiktok\.com|whatsapp\.com|t\.me)$/;

/** The page the candidate may open: https, a public name, no credentials, never a login-walled social network. */
export function usableSourceUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.length > URL_MAX_CHARS) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || SOCIAL_HOST_RE.test(url.hostname.toLowerCase())) return '';
    url.hash = '';
    return url.href;
  } catch {
    return '';
  }
}

const EMAIL_RE = /[^\s@<>()]+@[^\s@<>()]+\.[A-Za-z]{2,}/;
const URL_RE = /\b(?:https?:\/\/|www\.)\S+/i;
const PHONE_RE = /(?:\+|00)\s?\d[\d\s().-]{6,}\d|\b0\d{2}[\s./-]?\d{3}[\s./-]?\d{2}[\s./-]?\d{2}\b/;

/** Whether a text carries an address, a link or a phone number: the message never may. */
export function carriesContactDetails(text) {
  const value = String(text ?? '');
  return EMAIL_RE.test(value) || URL_RE.test(value) || PHONE_RE.test(value);
}

/** The message as shown: plain text, at most 500 characters, none with contact details. */
export function cleanMessage(value) {
  const text = String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (!text || text.length > MESSAGE_MAX_CHARS || carriesContactDetails(text) || /[<>]/.test(text)) return '';
  return text;
}

const oneLine = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Which of the people the search proposed this employer's opposition list keeps out. `excluded` is a Set of
 * exclusionKey() values.
 */
export function exclusionKey(name, company) {
  const words = nameWords(name);
  const core = companyCore(company);
  if (!words || !core) return '';
  return createHash('sha256').update(`application-contacts-exclusion\n${[...words].sort().join(' ')}\n${core}`).digest('hex');
}

/**
 * At most three people, at most one of the human-resources side, no one twice, no one who asked not to appear.
 * The order of the search is kept: it puts the head of the area first.
 * @param {Array<{name:string, role:string}>} people already verified
 * @param {{company:string, excluded?:Set<string>}} options
 */
export function selectContacts(people, { company, excluded = new Set() } = {}) {
  const chosen = [];
  const seen = new Set();
  let hr = 0;
  for (const person of Array.isArray(people) ? people : []) {
    const key = exclusionKey(person?.name, company);
    if (!key || seen.has(key) || excluded.has(key)) continue;
    const isHr = isHrRole(person.role);
    if (isHr && hr >= MAX_HR_CONTACTS) continue;
    seen.add(key);
    if (isHr) hr += 1;
    chosen.push(person);
    if (chosen.length >= MAX_CONTACTS) break;
  }
  return chosen;
}

/**
 * The record kept with the order: exactly these fields, nothing else (no address, no phone), every text bounded.
 * Returns null when a field a contact cannot do without is missing.
 */
export function contactRecord(person, { verifiedAt }) {
  const name = oneLine(person?.name, NAME_MAX_CHARS);
  const role = oneLine(person?.role, ROLE_MAX_CHARS);
  const sourceUrl = usableSourceUrl(person?.sourceUrl);
  if (!name || !role || !sourceUrl) return null;
  const sourceTitle = oneLine(person?.sourceTitle, TITLE_MAX_CHARS) || new URL(sourceUrl).hostname;
  return { name, role, sourceUrl, sourceTitle, ...(['posting', 'official_page'].includes(person?.sourceType) ? { sourceType: person.sourceType } : {}), verifiedAt: Number(verifiedAt) || 0, message: cleanMessage(person?.message) };
}

/** What the page shows of a stored contact: the same fields, re-bounded and with the opposition list applied again. */
export function contactView(contact, { company, excluded = new Set() } = {}) {
  const record = contactRecord(contact, { verifiedAt: contact?.verifiedAt });
  if (!record) return null;
  const key = exclusionKey(record.name, company);
  if (!key || excluded.has(key)) return null;
  return record;
}
