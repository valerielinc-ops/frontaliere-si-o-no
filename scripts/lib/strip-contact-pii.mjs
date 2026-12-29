/**
 * Shared contact-PII sanitizer for scraped job descriptions.
 *
 * Dedicated-employer crawlers copy the vacancy body verbatim from the source
 * ATS, and many of those bodies name an individual recruiter contact plus their
 * direct phone number, e.g.:
 *
 *   "Per qualsiasi chiarimento puoi contattare Luca Bianchi (tel. 058 123 45 67)
 *    quando vuoi. Agenzia generale Mario Rossi …"
 *
 * Re-publishing a named person's direct line is personal data we have no basis
 * to mirror (it triggered an erasure request, 2026-06-05). This strips the
 * recruiter name + direct phone while keeping the rest of the description intact,
 * so the listing still funnels candidates to the official application form.
 *
 * Scope: originally built for the insurer crawler where the 2026-06-05 erasure
 * request originated (that crawler has since been removed entirely); now wired
 * into the josef-mueller, holmes-place, swisslog and hirslanden parsers. The
 * helper is employer-agnostic on
 * purpose, so it can later be lifted to the assemble-time chokepoint
 * (`scripts/assemble-jobs-dataset.mjs`) to sanitize every crawler's slices and
 * locale translations by construction, should a corpus-wide policy be adopted.
 *
 * Precision over recall: a capitalized bigram/trigram is treated as a person
 * name ONLY when it is immediately tied to a phone parenthetical `(tel. …)`.
 * That phone anchor avoids stripping ordinary capitalized word pairs (company
 * names, city names, headings). Identified names are then removed from the rest
 * of the same description (e.g. the address block "Agenzia generale <Name>").
 *
 * Idempotent: running it twice yields the same output.
 */

import { meetsSourceBodyFloor } from './source-body-floor.mjs';

// Swiss phone numbers: landline "058 123 45 67" / "091 123 45 67" and mobile
// "076 123 45 67", with optional "+41" country prefix and any of space / dot /
// slash / hyphen as group separators. The 4-group 0XX-XXX-XX-XX shape (or +41
// equivalent) is specific enough that 4-digit postal codes (6500), years (2026)
// and salary figures (7500) do not match.
const SWISS_PHONE_RX =
  /(?:\+41[\s./-]?(?:\(0\)[ \t]?)?|0)\d{1,2}[\s./-]?\d{3}[\s./-]?\d{2}[\s./-]?\d{2}\b/g;

// A phone parenthetical: a telephone label with a number behind it, either a full
// one (seven digits or more) or a short extension right after a «tel.» label.
// «(Telearbeit möglich)», «(telelavoro)» or «(Telefon, Schalter)» start the same
// way and are job text; «mobile» is no label for the same reason («mobile Arbeit»).
const TEL_LABEL = '[Tt](?:el|EL|él)(?:[eé](?:f|ph)on\\p{L}*)?(?!\\p{L})';
const PHONE_LABEL = `(?:${TEL_LABEL}|(?:[Nn]atel|[Hh]andy|[Cc]ell(?:ulare)?)(?!\\p{L}))`;
// Dates («01.03.2027») and hours («08.00–12.00», «8-12») have as many digits.
const DATE_OR_HOURS = '\\d{1,2}(?:\\.\\s?\\d{1,2}\\.\\s?\\d{2,4}(?![\\d.]*\\d)|[.:]\\d{2}\\s*(?:Uhr|h|bis|\\p{Pd})|\\s*(?:bis|\\p{Pd})\\s*\\d{1,2}(?![./\\p{Pd}]?\\d))';
const PHONE_NUMBER = `(?!${DATE_OR_HOURS})\\+?\\d(?:[\\s./()|·\u2212\\p{Pd}]{0,3}\\d){6,}`;
// Three to five digits that close the item; a year, a postcode or a share do not.
const PHONE_EXTENSION = '[.:\\s]{0,3}(?:[Ii]nt(?:ern[oe]?)?\\.?\\s*)?(?!(?:19|20)\\d{2}(?!\\d))\\d{3,5}(?=\\s*[),;/])';
const PHONE_PAREN = `\\(\\s*(?:${PHONE_LABEL}[^)\\d+]{0,40}${PHONE_NUMBER}|${TEL_LABEL}${PHONE_EXTENSION})[^)]{0,40}\\)`;

// A person name: 2–3 capitalized tokens. Each token is a single capital letter
// followed by a run of LOWERCASE letters (plus apostrophe/hyphen/dot). Using a
// lowercase-only continuation — disjoint from the capital that starts the NEXT
// token — keeps the match LINEAR: there is no nested unbounded quantifier over
// overlapping character classes, so a long run of Capitalized Words that is NOT
// followed by a phone parenthetical cannot trigger catastrophic backtracking.
// Used only when anchored to a "(tel. …)" parenthetical (steps 1–2).
const NAME = "[A-ZÀ-Þ][a-zà-öø-ÿ'’.-]*(?:\\s+[A-ZÀ-Þ][a-zà-öø-ÿ'’.-]*){1,2}";

// "contattare/contatti/rivolgersi a/chiamare/telefonare a <Name> (tel. …)".
// NOTE: no global `i` flag here — it would make `[A-ZÀ-Þ]` in NAME match
// lowercase too, defeating the "capitalized token only" precision guard (a
// lowercase phrase before "(tel. …)" would be captured as a name and removed
// elsewhere). Case-insensitivity is scoped to the verb's leading letter only,
// so a sentence-initial "Contattare" still matches.
const CONTACT_VERB_RX = new RegExp(
  `\\b([Cc]ontatt\\w+|[Rr]ivolgersi a|[Cc]hiamare|[Tt]elefonare a|[Ss]crivere a)\\s+(${NAME})\\s*${PHONE_PAREN}`,
  'gu',
);

// Bare "<Name> (tel. …)" not preceded by a contact verb. No `i` flag — NAME must
// start uppercase (see CONTACT_VERB_RX note).
const NAME_PHONE_RX = new RegExp(`(${NAME})\\s*${PHONE_PAREN}`, 'gu');

// Any leftover phone parenthetical "(tel. …)" / "(Tel. …)".
const PHONE_PAREN_RX = new RegExp(PHONE_PAREN, 'giu');

// Italian street-prefix words that open the address line right after the agency
// designation (the locale-translated variant collapses newlines to spaces, so
// the street prefix is the only structural marker left).
const STREET_PREFIX = 'Piazza|Piazzale|Via|Viale|Corso|Strada|Stradone|Vicolo|Largo|Salita|Contrada|Lungolago|Galleria|Stabile';

// The agency designation that may embed the agent's name, across the four
// locales the crawler emits (the IT source plus EN/DE/FR translations):
//   IT "Agenzia generale" · EN "General Agency" · DE "Allgemeine Agentur"
//   · FR "Agence générale". (DE occasionally leaves the EN form untranslated.)
const AGENCY_DESIGNATION = 'Agenzia generale|General Agency|Allgemeine Agentur|Agence générale';

// "<Agency designation> <First> <Last>" address line → "<Agency designation>".
// The agent's name occupies its own address line; it is followed EITHER by a
// newline / end-of-text (the `description` field keeps line breaks) OR by an
// Italian street prefix (the single-line locale variants, where the street name
// stays Italian). Both anchors discriminate a two-token person name from a
// single-word city/region designation ("Agenzia generale Bellinzona Piazza…",
// "…Sopraceneri\n…"): those have ONE token before the anchor, so the mandatory
// second token makes them non-matching and preserved. One capital + lowercase
// run per token → linear, no catastrophic backtracking.
const AGENCY_PERSON_RX = new RegExp(
  `(${AGENCY_DESIGNATION})\\s+[A-ZÀ-Þ][a-zà-öø-ÿ'’-]+\\s+[A-ZÀ-Þ][a-zà-öø-ÿ'’-]+` +
    `(?=[ \\t]*(?:\\n|$)|\\s+(?:${STREET_PREFIX})\\b)`,
  'gu',
);

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Remove recruiter-contact PII (name + direct phone) from a description string.
 *
 * @param {string} text
 * @returns {string}
 */
export function stripContactPII(text) {
  if (typeof text !== 'string' || !text) return text;

  const names = new Set();
  let out = text;
  let removed = false;

  // 1. "contattare <Name> (tel. …)" → keep the sentence, drop name + phone.
  out = out.replace(CONTACT_VERB_RX, (_m, verb, name) => {
    names.add(name.trim());
    removed = true;
    return `${verb} l'agenzia`;
  });

  // 2. Bare "<Name> (tel. …)" → drop name + phone.
  out = out.replace(NAME_PHONE_RX, (_m, name) => {
    names.add(name.trim());
    removed = true;
    return "l'agenzia";
  });

  // 3. Any remaining "(tel. …)" parenthetical (phone without a captured name).
  out = out.replace(PHONE_PAREN_RX, () => {
    removed = true;
    return '';
  });

  // 4. Standalone Swiss phone numbers anywhere in the body.
  out = out.replace(SWISS_PHONE_RX, () => {
    removed = true;
    return '';
  });

  // 4b. Agency designation that embeds a person's name, e.g.
  //     "Agenzia generale Mario Rossi" → "Agenzia generale". Requires
  //     exactly two capitalized First+Last tokens, so single-token city/region
  //     designations ("Agenzia generale Bellinzona/Sopraceneri/Lugano/Coira")
  //     are preserved. The trailing lookahead stops before the street address.
  out = out.replace(AGENCY_PERSON_RX, (_m, designation) => {
    removed = true;
    return designation;
  });

  // Nothing matched → return the ORIGINAL untouched. This guard is essential:
  // without it the tidy step below would re-flow whitespace/punctuation on every
  // description in the corpus (e.g. the French typographic space before ":"),
  // producing massive churn unrelated to any PII removal.
  if (!removed) return text;

  // 5. Remove the identified recruiter name(s) elsewhere (e.g. the address block
  //    "Agenzia generale Mario Rossi" → "Agenzia generale").
  for (const name of names) {
    out = out.replace(new RegExp(`\\s*${escapeRegExp(name)}`, 'gu'), '');
  }

  // 6. Tidy ONLY the artifacts the removals can create — no global punctuation
  //    normalization. Stripping a number from a "(Name, 056 …)" list leaves a
  //    dangling ", )" / "( )"; deletions leave double spaces.
  out = out
    .replace(/,\s*\)/g, ')')
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    // Only period/comma — NOT ":"/";" which carry a legitimate French
    // typographic space before them in the localized descriptions.
    .replace(/ +([.,])/g, '$1')
    .trim();

  return out;
}

// ─── Personal e-mail addresses ─────────────────────────────────────────────
// «vorname.nachname@…» (or «v.nachname@…») names one person; «bewerbung@…» or
// «jobs.pflege@…» is a mailbox of the employer and stays. A single word
// («nachname@…») is a person only when the ad names someone so.
const EMAIL_RX = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const PERSON_LOCAL_PART_RX = /^\p{L}+(?:-\p{L}+)*(?:[._]\p{L}{2,}(?:-\p{L}+)*){1,2}\d{0,4}$/u;
const SINGLE_WORD_LOCAL_PART_RX = /^\p{L}{3,}\d{0,4}$/u;
// «name.initial@…»: a person only when the ad writes the name too.
const TRAILING_INITIAL_LOCAL_PART_RX = /^\p{L}{2,}(?:-\p{L}+)*[._]\p{L}\d{0,4}$/u;
// Written without accents: the address part is folded before the lookup.
const MAILBOX_WORDS = new Set((
  // de
  'admin administration anmeldung arzt ausbildung beratung bereich betrieb bewerben bewerbung bewerbungen '
  + 'buero buro dienst direktion dispo disposition einsatzplanung empfang finanzen geschaeftsleitung geschaftsleitung '
  + 'geschaeftsstelle geschaftsstelle hallo hauswirtschaft heim info karriere klinik kontakt lehre lehrstellen leitung '
  + 'mail notfall pdl personal personalabteilung pflege pflegedienst pflegeteam post praktikum praxis praxisteam '
  + 'recruiting recruitment rekrutierung sekretariat selektion spital spitex standort station stellen stiftung '
  + 'teamleitung therapie verwaltung zentrale zentrum zukunft '
  // fr
  + 'accueil administratif admission bureau cabinet candidature candidatures contact direction emploi emplois '
  + 'equipe inscription medical postulation reception recrutement ressources rh secretariat service soins urgence urgences '
  // it
  + 'accettazione amministrazione assistenza candidatura candidature contatto cure direzione emergenza lavoro medico '
  + 'infermieri personale prenotazioni ricezione risorse segreteria selezione studio ufficio umane urgenza '
  // en
  + 'application apply career careers hello hr job jobs office people talent team welcome work'
).split(' '));
const EMAIL_PLACEHOLDER = {
  de: 'die im Originalinserat genannte E-Mail-Adresse',
  en: 'the e-mail address given in the original posting',
  fr: 'l’adresse e-mail indiquée dans l’annonce d’origine',
  it: 'l’indirizzo e-mail indicato nell’annuncio originale',
};

const fold = (value) => value.toLowerCase()
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
  .normalize('NFD').replace(/\p{M}/gu, '');

// The names a text gives to a person: after a form of address, or two
// capitalised words followed by their role or by an offer to help.
const PERSON_WORD = '\\p{Lu}[\\p{Ll}’\'-]+';
const ADDRESSED_PERSON_RX = new RegExp(
  `(?<![\\p{L}])(?:Frau|Herrn?|Madame|Monsieur|Mme|Mrs?\\.?|Ms\\.?|Signora|Signor|Sig\\.ra|Sig\\.|Dr\\.)[ \\t]+((?:${PERSON_WORD}[ \\t]+){0,2}${PERSON_WORD})`,
  'gu',
);
const INTRODUCED_PERSON_RX = new RegExp(
  `(?<![\\p{L}])(${PERSON_WORD}[ \\t]+${PERSON_WORD})(?=[ \\t]*(?:\\(|\\||,[ \\t]*(?:Leiter|Leitung|Team|Bereich|Gesch|HR|Standort|Zentrum|Pflege|Ausbildung|Bildung|Personal|Betrieb|Co-|Stv|Fach|responsable|responsabile|directeur|directrice|chef|[Hh]ead|[Mm]anager))|[ \\t]+(?:gerne|gibt|hilft|steht|zur[ \\t]+Verfügung|will|se[ \\t]+fera|sarà)(?![\\p{L}]))`,
  'gu',
);

function personNames(text) {
  const names = new Set();
  for (const rx of [ADDRESSED_PERSON_RX, INTRODUCED_PERSON_RX]) {
    for (const [, person] of text.matchAll(rx)) {
      const parts = person.split(/[ \t]+/u).map(fold);
      for (const part of parts) {
        names.add(part);
        // «pmuster», «musterp»
        for (const other of parts) if (other !== part) names.add(other[0] + part).add(part + other[0]);
      }
    }
  }
  return names;
}

// «Ruth Lang» or «Lang Ruth» for ruth.l, with or without a cue around it.
function writesNameWithInitial(text, name, initial) {
  const pairs = text.matchAll(new RegExp(`(?<![\\p{L}])(${PERSON_WORD})(?=[ \\t]+(${PERSON_WORD}|\\p{Lu}\\.))`, 'gu'));
  for (const [, first, second] of pairs) {
    const [one, two] = [fold(first), fold(second)];
    if ((one === name && two.startsWith(initial)) || (two === name && one.startsWith(initial))) return true;
  }
  return false;
}

function namesOnePerson(address, names, text) {
  const [local, domain] = address.toLowerCase().split('@');
  const words = local.replace(/\d+$/u, '').split(/[._-]/u).map(fold);
  // A mailbox word, or a word the domain repeats (the town of
  // «aarau.nord@spitex-aarau.ch»), makes it the employer's own address.
  if (words.some((word) => MAILBOX_WORDS.has(word) || (word.length > 2 && fold(domain).includes(word)))) return false;
  if (PERSON_LOCAL_PART_RX.test(local)) return true;
  if (TRAILING_INITIAL_LOCAL_PART_RX.test(local)) {
    return names.has(words[0]) || writesNameWithInitial(text, words[0], words[1]);
  }
  return SINGLE_WORD_LOCAL_PART_RX.test(local) && names.has(words[0]);
}

/**
 * Replace the personal e-mail addresses of a description with a pointer to the
 * original posting, so the sentence around them still reads.
 *
 * @param {string} text
 * @param {string} [lang] language of the text (de, en, fr, it)
 * @returns {string}
 */
export function stripPersonEmails(text, lang = 'de') {
  return redactPersonEmails(text, EMAIL_PLACEHOLDER[lang] || EMAIL_PLACEHOLDER.de);
}

function redactPersonEmails(text, placeholder) {
  if (typeof text !== 'string' || !text) return text;
  let names;
  return text.replace(EMAIL_RX, (address) => {
    names ||= personNames(text);
    return namesOnePerson(address, names, text) ? placeholder : address;
  });
}

const PHONE_PLACEHOLDER = {
  de: 'die im Originalinserat genannte Telefonnummer',
  en: 'the phone number given in the original posting',
  fr: 'le numéro de téléphone indiqué dans l’annonce d’origine',
  it: 'il numero di telefono indicato nell’annuncio originale',
};
const CONTACT_NAME = `${PERSON_WORD}[ \t]+${PERSON_WORD}`;
const CONTACT_ROLE = '(?:Geschäftsleitung|Geschäftsführer(?:in)?|Leitung|Leiter(?:in)?|Teamleitung|Bereichsleitung|Betriebsleitung|Pflegedienstleitung|Verantwortliche|HR|Personalverantwortliche|responsable|directeur|directrice|responsabile|[Mm]anager)';
const CONTACT_INTRO = '(?:Frau|Herrn?|Mme|Monsieur|Madame|Signor[ae]?|Ms\\.?|Mr\\.?|[Kk]ontaktperson|[Aa]nsprechperson|[Aa]uskunft gibt|[Aa]uskünfte erteilt|[Ff]ragen beantwortet|[Vv]otre contact|[Cc]ontact person)';
const CONTACT_SEPARATORS = '[ \t,;:()|/–-]{0,12}';
const CONTACT_PHONE_LABEL = `(?:${PHONE_LABEL}|[Pp]hone|[Dd]irektwahl|[Mm]obil)(?!\\p{L})\\.?`;
const CONTACT_PHONE_PREFIX_RX = new RegExp(
  `(?<![\\p{L}])(?:${CONTACT_INTRO}${CONTACT_SEPARATORS}(?<introduced>${CONTACT_NAME})|`
    + `(?<named>${CONTACT_NAME})[ \t]*[,(/–-][ \t]*${CONTACT_ROLE}(?:[ \t]+[\\p{L}-]+){0,3})`
    + `${CONTACT_SEPARATORS}(?:\\r?\\n[ \t]*)?${CONTACT_PHONE_LABEL}[ \t:.-]{0,8}$`,
  'u',
);
// Swiss German contact clauses may put the person's role and the end
// of the invitation between their name and the phone.
const GERMAN_CONTACT_PERSON = `(?:(?:unsere[nr]?|Frau|Herr|Dr\\.)[ \\t]+)?${CONTACT_NAME}(?:[ \\t]+${PERSON_WORD})?`;
const GERMAN_CONTACT_ROLE = '[ \\t]*,[ \\t]*[^.!?;:\\r\\n]{1,44}?';
const GERMAN_CONTACT_OFFER = '(?:(?:bei[ \\t]+Fragen|gerne|direkt)[ \\t]+)*(?:zur[ \\t]+Verfügung|Auskunft)';
const GERMAN_CONTACT_LABEL = `${CONTACT_PHONE_LABEL}[ \\t:.-]{0,8}`;
const GERMAN_CONTACT_END = `[ \\t,.:()]*(?:${GERMAN_CONTACT_LABEL}(?:\\r?\\n[ \\t]*)?|`
  + `(?:gerne[ \\t]+)?unter[ \\t]*(?:(?:der[ \\t]+)?(?:Nummer|Rufnummer|Telefonnummer|Telefon)[ \\t:]*|${GERMAN_CONTACT_LABEL})?(?:\\r?\\n[ \\t]*)?)`;
const GERMAN_CONTACT_PHONE_RX = new RegExp(
  `(?<![\\p{L}])(?:[Ss]teht[ \\t]+(?:dir|Ihnen)[ \\t]+(?<available>${GERMAN_CONTACT_PERSON})`
    + `(?:${GERMAN_CONTACT_ROLE},?)?(?:[ \\t]+${GERMAN_CONTACT_OFFER})?|`
    + `(?:[Bb]eantwortet|[Ee]rteilt)[ \\t]+(?:dir|Ihnen)[ \\t]+gerne[ \\t]+`
    + `(?<answers>${GERMAN_CONTACT_PERSON})(?:${GERMAN_CONTACT_ROLE})?|`
    + `(?<beforeVerb>${GERMAN_CONTACT_PERSON})(?:${GERMAN_CONTACT_ROLE},?)?[ \\t,]+`
    + `(?:beantwortet[ \\t]+gerne[ \\t]+(?:deine|Ihre)[ \\t]+Fragen|`
    + `(?:steht|gibt)[ \\t]+(?:dir|Ihnen)(?:[ \\t]+${GERMAN_CONTACT_OFFER})?))`
    + `(?:[ \\t]*[.,:][ \\t]*\\r?\\n[ \\t]*|[ \\t]*)${GERMAN_CONTACT_END}$`,
  'u',
);
const OFFICE_CUE_RX = /\b(?:Zentrale|Empfang|Sekretariat|Geschäftsstelle|Büro|Accueil|Secrétariat|Reception|Office)\b/iu;
const ORGANIZATION_CUE_RX = /\b(?:Spitex|Stiftung|Verein)\b/iu;

/** Replace only a phone immediately attributed to a named person. */
export function stripPersonPhones(text, lang = 'de') {
  return redactPersonPhones(text, PHONE_PLACEHOLDER[lang] || PHONE_PLACEHOLDER.de);
}

function redactPersonPhones(text, placeholder) {
  if (typeof text !== 'string' || !text) return text;
  return text.replace(SWISS_PHONE_RX, (phone, offset) => {
    // Inspect only the local contact clause. In particular a blank line
    // between a contact and a switchboard ends the attribution.
    const prefix = text.slice(Math.max(0, offset - 140), offset);
    if (!isPersonalPhonePrefix(prefix)) return phone;
    return /\s$/u.test(prefix) ? placeholder : ` ${placeholder}`;
  });
}

function isPersonalPhonePrefix(prefix) {
  const direct = CONTACT_PHONE_PREFIX_RX.exec(prefix);
  if (direct && !OFFICE_CUE_RX.test(direct[0]) && !ORGANIZATION_CUE_RX.test(direct[0])) return true;

  const german = GERMAN_CONTACT_PHONE_RX.exec(prefix);
  if (!german || OFFICE_CUE_RX.test(german[0])) return false;
  const { available, answers, beforeVerb } = german.groups;
  return !ORGANIZATION_CUE_RX.test(available || answers || beforeVerb);
}

function phoneKey(phone) {
  return phone.replace(/\D/gu, '').replace(/^410?(?=\d{9}$)/u, '0');
}

function uniquePersonalPhones(text) {
  const personal = new Set();
  const seen = new Set();
  const repeated = new Set();
  for (const match of text.matchAll(SWISS_PHONE_RX)) {
    const key = phoneKey(match[0]);
    if (seen.has(key)) repeated.add(key);
    seen.add(key);
    if (isPersonalPhonePrefix(text.slice(Math.max(0, match.index - 140), match.index))) personal.add(key);
  }
  for (const key of repeated) personal.delete(key);
  return personal;
}

const LOCAL_OFFICE_CUE_RX = /\b(?:centrale|centralino|reception|réception|secrétariat|segreteria|accueil|switchboard|front desk|office|zentrale|empfang|sekretariat|geschäftsstelle|büro)\b/iu;

// A sentence stop separates contact clauses. Titles, initials and phone
// labels can contain a period within a single clause.
function localContactClause(prefix) {
  const clause = prefix.split(/[!?;\n]/u).at(-1);
  let start = 0;
  for (const stop of clause.matchAll(/\.(?=[ \t]+\p{Lu})/gu)) {
    if (/(?:^|[^\p{L}])(?:\p{Lu}|tel|dr|mr|mrs|ms|mme|prof|ext)$/iu.test(clause.slice(0, stop.index))) continue;
    start = stop.index + 1;
  }
  return clause.slice(start);
}

function stripTranslatedPersonalPhones(text, phoneKeys, lang) {
  if (phoneKeys.size === 0) return stripPersonalJobContacts(text, lang);
  const counts = new Map();
  for (const [phone] of text.matchAll(SWISS_PHONE_RX)) {
    const key = phoneKey(phone);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const hasSourceBody = meetsSourceBodyFloor(text);
  const placeholder = hasSourceBody ? PHONE_PLACEHOLDER[lang] || PHONE_PLACEHOLDER.de : '—';
  const redacted = text.replace(SWISS_PHONE_RX, (phone, offset) => {
    const prefix = text.slice(Math.max(0, offset - 140), offset);
    const key = phoneKey(phone);
    const fromSource = phoneKeys.has(key) && counts.get(key) === 1
      && !LOCAL_OFFICE_CUE_RX.test(localContactClause(prefix));
    if (!isPersonalPhonePrefix(prefix) && !fromSource) return phone;
    return /\s$/u.test(prefix) ? placeholder : ` ${placeholder}`;
  });
  return hasSourceBody ? stripPersonEmails(redacted, lang) : redactPersonEmails(redacted, '—');
}

export function stripPersonalJobContacts(text, lang = 'de') {
  // A localized pointer adds words. Keep contact redaction on thin stored
  // bodies, but do not turn those added words into source publication evidence.
  if (!meetsSourceBodyFloor(text)) return redactPersonEmails(redactPersonPhones(text, '—'), '—');
  return stripPersonEmails(stripPersonPhones(text, lang), lang);
}

/** A prepareExistingJobs step for crawlers opting in to contact redaction. */
export function stripStoredPersonalJobContacts(jobs) {
  for (const job of jobs) repairStoredPersonalJobContacts(job);
  return jobs;
}

function repairStoredPersonalJobContacts(job) {
  if (!job || typeof job !== 'object' || Array.isArray(job)) return false;
  let changed = false;
  const primary = typeof job.description === 'string' && job.description.trim() ? job.description : job.descriptionByLocale?.de;
  const personalPhones = typeof primary === 'string' ? uniquePersonalPhones(primary) : new Set();
  if (typeof job.description === 'string') {
    const description = stripPersonalJobContacts(job.description, job.sourceLang);
    changed = description !== job.description;
    job.description = description;
  }
  const descriptions = job.descriptionByLocale;
  if (!descriptions || typeof descriptions !== 'object') return changed;
  for (const [locale, text] of Object.entries(descriptions)) {
    if (typeof text !== 'string') continue;
    const description = stripTranslatedPersonalPhones(text, personalPhones, locale);
    if (description !== text) {
      job.descriptionByLocale[locale] = description;
      changed = true;
    }
  }
  return changed;
}

export function hasExpiredPersonalJobContactPolicy(crawlerKey) {
  return crawlerKey === 'spitex-ch' || crawlerKey === 'spitex-zuerich';
}

export function repairExpiredPersonalJobContacts(crawlerKey, rows) {
  if (!hasExpiredPersonalJobContactPolicy(crawlerKey)) return 0;
  let changed = 0;
  for (const row of rows) {
    if (repairStoredPersonalJobContacts(row)) changed++;
  }
  return changed;
}

export default stripContactPII;
