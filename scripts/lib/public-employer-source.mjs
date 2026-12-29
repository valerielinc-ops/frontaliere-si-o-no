/**
 * What the crawlers of public administrations share when the employer's own
 * portal is read directly: paced requests, the workplace the ad names (the
 * seat of the administration only when it names none), the stated workload,
 * the publication date and deadline, the removal of contact persons, and the
 * job record.
 *
 * Failure contract: a listing that cannot be read throws, so the standard
 * pipeline keeps the stored jobs. A single vacancy that cannot be read is
 * skipped and its stored record kept, on a 404 too: the list still names it.
 * It is gone when the list drops it. More skipped than the shared
 * detail-failure grace fails the run.
 */
import { createHash } from 'node:crypto';
import POSTAL_DATA from '../../data/swiss-locality-postal-codes.json' with { type: 'json' };
import { slugify } from './crawler-template.mjs';
import { appendSlugDisambiguator, detectLang } from './dedicated-crawler-common.mjs';
import { isDetailPageGone } from './crawler-detail-drop.mjs';
import { DETAIL_FAILURE_MAX_RATIO, isDetailFailureWithinGrace } from './detail-failure-reuse-policy.mjs';
import { decodeEntities, detectHealthcareExperienceLevel, htmlToText } from './hospital-custom-html-helpers.mjs';
import { isPlaceholderStreetAddress } from './jobposting-field-provenance.mjs';
import { jsonLdBlocks } from './prospector/extract.mjs';
import { evaluateSourceBackedSwissGeography } from './prospector/location-evidence.mjs';
import { politeFetch } from './prospector/polite-fetch.mjs';
import { createSpecUrlPolicy, resolveProspectorFetch } from './prospector/public-fetch-policy.mjs';
import { isStoreFronted, markStoreFronted } from './residential-store-gate.mjs';
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { resolveSwissPostalCodeCanton, resolveSwissPostalCodePlace } from './swiss-locality-directory.mjs';
import {
  inferAnyCanton, normalizeSwissCantonCode, normalizeSwissTargetLocationText,
  swissCityFromLocationField, swissMunicipalityCantons,
} from './target-swiss-locations.mjs';
import { isConnectionLevelFetchError } from './transient-fetch.mjs';
import { settleVacancyLocations, VacancyLocationError } from './vacancy-location-exclusion.mjs';

export const PUBLIC_SECTOR = 'Amministrazione Pubblica';
const DEFAULT_DELAY_MS = 1500;

/* ── Requests ──────────────────────────────────────────────── */

/** @param {{ origins?: string[], delayMs?: number, fetchImpl?: Function, lookupImpl?: Function }} [options] */
export function createPublicReader({ origins, delayMs = DEFAULT_DELAY_MS, fetchImpl, lookupImpl } = {}) {
  const policy = createSpecUrlPolicy({ seedUrls: origins }, { lookupImpl });
  return {
    async read(url, { captureHeaders, captureBytes } = {}) {
      let bytes;
      let transport = fetchImpl;
      if (captureBytes) {
        // A PDF does not survive being read as text: keep the answer's bytes.
        const send = resolveProspectorFetch(fetchImpl);
        transport = async (target, init) => {
          const response = await send(target, init);
          if (response.ok) bytes = await response.clone().arrayBuffer();
          return response;
        };
        if (isStoreFronted(send)) markStoreFronted(transport);
      }
      const result = await politeFetch(url, {
        hostDelayMs: delayMs, urlPolicy: policy, dispatcher: policy.dispatcher,
        retries: 2, timeoutMs: 45_000, captureHeaders, ...(transport ? { fetchImpl: transport } : {}),
      });
      if (result.ok) return captureBytes ? { ...result, bytes } : result;
      // «fetch failed» is what the pipeline reads as a connection-level failure.
      const reason = result.status ? `Source page unavailable (${result.status})` : 'fetch failed';
      throw Object.assign(new Error(`${reason}: ${url} ${result.error || ''}`.trim()), {
        status: result.status || undefined,
      });
    },
    close: () => policy.dispatcher.close(),
  };
}

/** Run `work` with an injected reader (tests) or with a paced one of our own. */
export async function withPublicReader(options, readerConfig, work) {
  if (options?.read) return work(options.read);
  const reader = createPublicReader({ ...readerConfig, fetchImpl: options?.fetchImpl ?? readerConfig.fetchImpl });
  try {
    return await work(reader.read);
  } finally {
    await reader.close();
  }
}

/* ── Field readers ─────────────────────────────────────────── */

export function cleanText(value = '') {
  return decodeEntities(decodeEntities(String(value ?? '')).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** `YYYY-MM-DD` from an ISO or a Swiss `dd.mm.yyyy` date, '' for anything else. */
export function isoSourceDate(raw) {
  const value = String(raw ?? '').trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(value);
  const swiss = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
  const [year, month, day] = iso ? iso.slice(1) : swiss ? [swiss[3], swiss[2], swiss[1]] : [];
  if (!year) return '';
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return date.getUTCMonth() === Number(month) - 1 ? date.toISOString().slice(0, 10) : '';
}

const MONTHS = [
  'januar janvier', 'februar février', 'märz mars', 'april avril', 'mai', 'juni juin',
  'juli juillet', 'august août', 'september septembre', 'oktober octobre', 'november novembre', 'dezember décembre',
].map((names) => names.split(' '));

/** `YYYY-MM-DD` from a text that opens with a German or French written date, else the numeric forms. */
export function writtenSourceDate(raw) {
  const value = String(raw ?? '').replace(/\s+/g, ' ').trim();
  const written = /^(\d{1,2})(?:\.|er)? ?(\p{L}+) (\d{4})/u.exec(value);
  if (written) {
    const month = MONTHS.findIndex((names) => names.includes(written[2].toLowerCase()));
    return month < 0 ? '' : isoSourceDate(`${written[1]}.${month + 1}.${written[3]}`);
  }
  return isoSourceDate(/^\d{1,2}\.\d{1,2}\.\d{4}/.exec(value)?.[0] ?? value);
}

/**
 * The workload the source states, from the first text that carries one. Only
 * pass the title and the source's own workload field: a percentage in the body
 * of an ad is as often a pension share as a workload.
 */
export function statedPensum(...texts) {
  for (const text of texts) {
    const value = String(text ?? '');
    // The lookbehinds keep the tail of a year or of «1'000» from being read.
    const range = /(?<!\d)(?<!\d[.,'’])(\d{1,3})\s*%?\s*(?:[-–—]|bis|à)\s*(\d{1,3})\s*%/i.exec(value);
    const single = range ? null : /(?<!\d)(?<!\d[.,'’])(\d{1,3})\s*%/.exec(value);
    // Some ads write the range downwards («100 - 80 %»).
    const [min, max] = [Number(range?.[1] ?? single?.[1]), Number(range?.[2] ?? single?.[1])].sort((a, b) => a - b);
    if (min >= 1 && max <= 100) {
      return { pensumMin: min, pensumMax: max, pensum: min === max ? `${max}%` : `${min} - ${max}%` };
    }
  }
  return {};
}

/** The page's `JobPosting` block in the shape a parser hands on, or `null`. */
export function readJobPosting(html = '') {
  const nodes = jsonLdBlocks(html).flatMap((block) => [block, ...(block?.['@graph'] || [])].flat());
  const posting = nodes.find((node) => [node?.['@type']].flat().includes('JobPosting'));
  if (!posting) return null;
  return {
    title: cleanText(posting.title),
    // Some portals escape the markup itself, so decode before reading it.
    description: htmlToText(decodeEntities(String(posting.description || ''))),
    places: [posting.jobLocation].flat().map((place) => place?.address).filter(Boolean),
    datePosted: String(posting.datePosted || ''),
    validThrough: String(posting.validThrough || ''),
    employmentType: [posting.employmentType].flat().find((type) => typeof type === 'string') || '',
  };
}

/* ── Contact persons ───────────────────────────────────────── */

const PHONE = String.raw`(?:(?:\+|00)41[\s./-]*(?:\(0\)[\s./-]*)?|\b0)\d{2}[\s./-]*\d{3}[\s./-]*\d{2}[\s./-]*\d{2}(?!\d)`;
// «vorname.nachname@»; an office mailbox («stellen.bern@») is not a person.
const OFFICE_WORD = String.raw`(?:jobs?|stellen?|bewerbung\p{L}*|hr|personal\p{L}*|recruiting|rekrutierung|info|kontakt|karriere|office|admin)`;
const DOTTED_EMAIL = String.raw`(?!(?:[\p{L}'’]+[._-])*${OFFICE_WORD}[._@-])\p{L}[\p{L}'’]*(?:[._-]\p{L}[\p{L}'’]*)+@[\w.-]+\.\p{L}{2,}`;
// «mmuster@»: one word is a person unless it names an office, a department or the
// domain itself. Words of up to three letters or without a vowel are abbreviations.
const OFFICE_BOX = [
  // Whole word: too short to be read as the start of a name.
  String.raw`(?:kesb)@`,
  String.raw`(?:info|jobs?|stelle|bewerb|personal|recruit|rekrut|kontakt|contact|karriere|career|office|admin|emploi|recrutement|candidature|postulation|service|secr|sekretariat|kanzlei|staatskanzlei|standeskanzlei|chancellerie|greffe|tribunal|prefecture|préfecture|commune|mairie|departement|direction|lettres|infra|empfang|gemeinde|stadt|einwohner|sozial|steuer|finanz|bildung|schul|musikschule|tiefbau|hochbau|liegenschaft|werkhof|feuerwehr|polizei|police|bibliothek|kultur|umwelt|informatik|kommunikation)\p{L}*@`,
  String.raw`\p{L}+(?:amt|dienste?|stelle|abteilung|verwaltung|direktion|sekretariat|zentrum|schule|polizei|candidatures?|jobs)@`,
].join('|');
const SINGLE_WORD_EMAIL = String.raw`(?!(?:${OFFICE_BOX}))(?!(?<box>\p{L}+)@\k<box>\.)(?=\p{L}*[aeiouyäöüàâéèêëîïôûù])\p{L}{4,}@[\w.-]+\.\p{L}{2,}`;
const PERSONAL_EMAIL = String.raw`(?<![\p{L}\p{N}_.+'’-])(?:${DOTTED_EMAIL}|${SINGLE_WORD_EMAIL})`;
// Words that only introduce a number or an address: they go with it.
const LABEL_WORD = String.raw`(?<!\p{L})(?:(?:tel|telefon(?:nummer)?|tél|téléphone|mobile?|natel|direkt(?:wahl)?|t|m|d|e-?mail|mail|unter|oder|und|ou|per|via|an|au|der|die)(?!\p{L})|(?:auskunft|auskünfte|kontakt|rückfragen)(?=\s{0,3}:))`;
// Bounded, and one place only for the separators: nested they backtrack exponentially.
const LABELS = String.raw`(?:${LABEL_WORD}[\s.:,;|·/–-]{0,10}){0,8}`;
const RECAPITO_RE = new RegExp(String.raw`[\s,;|·/–-]{0,10}${LABELS}(?:${PHONE}|${PERSONAL_EMAIL})`, 'giu');
const CARRIES_RECAPITO_RE = new RegExp(`${PHONE}|${PERSONAL_EMAIL}`, 'iu');
// A number or address that opens its line: the signature under a name.
const OPENS_WITH_CONTACT_RE = new RegExp(`^${LABELS}(?:${PHONE}|${PERSONAL_EMAIL})`, 'iu');

// A contact person announced by a label goes with it, with or without a number.
const PERSON = String.raw`(?:(?:Herrn?|Frau|Dr\.|Prof\.|M\.|Mme|Monsieur|Madame)\s+)*\p{Lu}[\p{L}'’-]+(?:\s+(?:von|van|de|del|da|di|le))?(?:\s+\p{Lu}[\p{L}'’-]+){1,2}`;
const CONTACT_TITLE = String.raw`(?:Ansprechpartner(?:in(?:nen)?)?|Ansprechperson(?:en)?|Kontaktperson(?:en)?|Personne de contact|Persona di contatto)`;
const NAMED_CONTACT_RE = new RegExp(String.raw`(?<!\p{L})(?:(?:[Ii]hre?|[Dd]eine?|[Uu]nsere?)\s+(?:${CONTACT_TITLE}|Kontakt)\s*:?|(?:${CONTACT_TITLE}|Kontakt|Auskunft|Auskünfte|Contact|(?:bei|für) Fragen)\s*:)\s*${PERSON}(?:\s*(?:und|&)\s+${PERSON})?(?:\s*,[^.!?:;\d%()]*)?`, 'gu');
// «Auskünfte erteilt Ihnen Max Muster»: a clause that says whom to ask. The
// cue and its verb may stand in one clause, or have an enumeration in between.
const whomToAsk = (between) => new RegExp(String.raw`(?<!\p{L})(?:Auskunft|Auskünfte|Fragen|Ansprech\p{L}{0,20})(?!\p{L})${between}{0,80}?(?<!\p{L})(?:erteil\p{L}{0,3}|geben|gibt|steh(?:t|en)|beantworte[nt])(?:\s+\p{Ll}+){0,3}\s+(?:Ihnen|dir|euch|gerne)(?:\s+\p{Ll}+){0,3}\s+${PERSON}`, 'u');
const WHOM_TO_ASK_RE = whomToAsk('[^.!?,;:]');
const WHOM_TO_ASK_AFTER_LIST_RE = whomToAsk('[^.!?]');
// «Du bist Ansprechperson für …», «Sie beantworten Fragen …»: a duty of the job.
const DUTY_START_RE = /^[-–•*\s]*(?:(?:Du|Sie)\s+(?:bist|sind|beantworte\p{L}*|erteil\p{L}*|gibst|geben)|Als|Vous\s+(?:êtes|répondez|renseignez))(?!\p{L})/u;

// A name that a number or an address follows is a person to call, not a duty.
const ENDS_WITH_NAME_RE = new RegExp(String.raw`${PERSON}[\s,(:–-]{0,5}$`, 'u');
const isDuty = (text) => DUTY_START_RE.test(text) && !WHOM_TO_ASK_AFTER_LIST_RE.test(text)
  && !ENDS_WITH_NAME_RE.test(text.slice(0, Math.max(text.search(RECAPITO_RE), 0)));

const CONTACT_CUE_RE = /Fragen|Auskunft|Auskünfte|Kontakt|Ansprech|Anruf|erreich|beantwort|Verfügung|(?:[Mm]elden?|[Ww]enden?) (?:dich|Sie sich)|für (?:Sie|dich) da|renseigne|[Ii]nformation|adresse[rz]|question|contact/u;
// What a sentence may say about the job besides whom to call. A date alone is
// not it: contact sentences say from when the person can be reached.
const JOB_DATA_RE = /\d\s*%|(?<!\p{L})(?:Arbeitsort|Dienstort|Einsatzort|Lieu de travail|(?:per|Eintritt|Stellenantritt|Bewerbungsfrist|Bewerbung(?:en)? bis)(?!\p{L})[^.]{0,20}\d)/u;
const FULL_NAME_RE = /\p{Lu}\p{Ll}+\s+\p{Lu}\p{Ll}+|(?<!\p{L})(?:Herrn?|Frau)\s+\p{Lu}/u;
// A name, alone or with the role after a comma or a dash.
const NAME_LINE_RE = /^(?:(?:Herr|Frau|Dr\.|Prof\.|M\.|Mme|Monsieur|Madame)\s+)*\p{Lu}[\p{L}'’-]+(?:\s+(?:von|van|de|del|da|di|le))?(?:\s+\p{Lu}[\p{L}'’-]+){1,2}(?:(?:\s*,|\s+[-–|])(?:[^.!?:]|(?<=Stv|Dr)\.)*)?$/u;
// «Max Muster, Bereichsleiter …» beside a number is a person to call, wherever it stands.
const PERSON_WITH_ROLE_RE = /\p{Lu}\p{Ll}+\s+\p{Lu}[\p{L}'’-]+\s*,\s*(?:\p{Ll}+\.?\s+)?[\p{L}-]*(?:[Ll]eiter|[Cc]hef|[Vv]erantwortlich)/u;
// «Beide sind unter … erreichbar»: the persons are named one sentence earlier.
const BACK_REFERENCE_RE = /^(?:Er|Sie|Beide|Diese[rs]?)(?!\p{L})[^.!?]*erreich/u;
// A sentence ends here, except after an abbreviation or in a date («1. März»).
// It also ends after a bare web address followed by a capital.
const SENTENCE_BREAK_RE = /(?<=[.!?])(?<!(?<!\p{L})(?:Stv|Stellv|abw|Dr|Prof|Hr|Fr|Tel|tél|Nr|St|lic|iur|phil|dipl|med|Mme|M|bzw|ca|inkl|des|z|\p{Lu})\.)(?!(?<=\b\d{1,2}\.)\s+(?:Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)(?!\p{L}))\s+(?=["«(•]?\p{Lu})|(?<=(?:https?:\/\/|www\.)\S*[\p{L}\d/])\s+(?=\p{Lu})/u;

/** Punctuation a removal leaves behind. */
const tidy = (text) => text
  .replace(/\(\s*[,;:/|-]*\s*\)/g, '')
  .replace(/[,;]\s*(?=\))/g, '')
  .replace(/[ \t]{2,}/g, ' ')
  .replace(/\s+([.,;!?])/g, '$1')
  .replace(/[,;:]+(?=[.!?])/g, '')
  .replace(/^[\s,;:.|·/–-]+|[\s,;:|·/–-]+$/g, '')
  .replace(/^(?:oder|und|ou)\s+/, '');

/**
 * One sentence without its contact details. `bare`: it held nothing else. It
 * goes whole only then, or when it asks to get in touch and says nothing about
 * the job.
 */
function withoutContact(text) {
  const duty = isDuty(text);
  const whom = WHOM_TO_ASK_RE.exec(text) || WHOM_TO_ASK_AFTER_LIST_RE.exec(text);
  if (whom && !JOB_DATA_RE.test(text)) {
    // What another clause says about the job stays; «Für Fragen,» alone says nothing.
    const before = text.slice(0, Math.max(...[...',;:'].map((mark) => text.lastIndexOf(mark, whom.index)), 0));
    return { left: before.split(/\s+/).length > 3 && !CARRIES_RECAPITO_RE.test(before) ? `${tidy(before)}.` : '', bare: false };
  }
  const stripped = text.replace(RECAPITO_RE, '').replace(NAMED_CONTACT_RE, '');
  if (stripped === text) return { left: text, bare: false };
  const left = tidy(stripped);
  if (!/\p{L}/u.test(left)) return { left: '', bare: true };
  const onlyContact = (!duty && CONTACT_CUE_RE.test(text) && !JOB_DATA_RE.test(left))
    || (CARRIES_RECAPITO_RE.test(text) && !JOB_DATA_RE.test(left)
      && (NAME_LINE_RE.test(left.replace(/\.$/, '')) || PERSON_WITH_ROLE_RE.test(left)));
  return { left: onlyContact ? '' : left, bare: false };
}

/**
 * Drop what introduced a bare number: the name line above it (and a role line
 * between them), or the sentence asking to get in touch, and that one's label.
 */
function dropIntroduction(kept) {
  const isName = (unit) => unit && unit.text.length <= 80 && NAME_LINE_RE.test(unit.text)
    && !JOB_DATA_RE.test(unit.text);
  const isRequest = (unit) => unit && CONTACT_CUE_RE.test(unit.text) && FULL_NAME_RE.test(unit.text)
    && !DUTY_START_RE.test(unit.text) && !JOB_DATA_RE.test(unit.text);
  if (isName(kept.at(-2))) {
    const between = kept.at(-1).text;
    kept.splice(-2, /[.!?]$/.test(between) || JOB_DATA_RE.test(between) ? 1 : 2);
  } else if (isName(kept.at(-1)) || isRequest(kept.at(-1))) kept.pop();
  const label = kept.at(-1)?.text || '';
  if (label.endsWith(':') && CONTACT_CUE_RE.test(label) && !JOB_DATA_RE.test(label)) kept.pop();
}

/**
 * The ad without its contact persons: phone numbers, personal e-mail addresses
 * and the person's name go. The rest of the sentence that carried them stays.
 */
export function removeContactPersons(description = '') {
  const lines = String(description).replace(/[^\S\n]{20,}/g, ' ').split('\n');
  const sentences = lines.map((line) => line.trim().split(SENTENCE_BREAK_RE).filter(Boolean));
  const kept = [];
  let afterContact = false;
  let changed = false;
  sentences.forEach((texts, index) => {
    for (const text of texts) {
      const contact = CARRIES_RECAPITO_RE.test(text);
      const { left, bare } = withoutContact(text);
      if (contact && !afterContact && (bare || OPENS_WITH_CONTACT_RE.test(text) || BACK_REFERENCE_RE.test(text))) {
        dropIntroduction(kept);
      }
      if (left) kept.push({ index, text: left });
      changed ||= left !== text;
      afterContact = contact;
    }
  });
  if (!changed) return String(description);
  return lines.map((line, index) => {
    const left = kept.filter((unit) => unit.index === index).map((unit) => unit.text);
    // A line that lost nothing stays exactly as written.
    if (left.length === sentences[index].length && left.every((text, i) => text === sentences[index][i])) return line;
    return left.length ? left.join(' ') : null;
  }).filter((line) => line !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const ITALIAN_NAME = String.raw`\p{Lu}[\p{L}'’-]+(?:\s+(?:(?:de|del|della|di|da|von|van)\s+)?(?!(?:Tel|Telefono|Fax|Email|E-mail|Via|Piazza)(?!\p{L}))\p{Lu}[\p{L}'’-]+)`;
const ITALIAN_PERSON_RE = new RegExp([
  String.raw`(?:,\s*)?(?<!\p{L})(?:(?:[Ll]a\s+)?(?:(?:[Vv]ostr|[Nn]ostr)a\s+)?[Pp]ersona\s+di\s+(?:contatto|riferimento)\s*:?\s*(?:\p{L}+,\s*)?)?`,
  // «sig. Rossi» is a person; «dott. Economia» may be a degree, so that title needs name and surname.
  String.raw`(?:(?:[Ss]ig\.(?:\s?(?:ra|na))?|[Ss]ignor(?:a|e|ina)?)\s+${ITALIAN_NAME}{0,3}|(?:[Dd]ott\.(?:\s?ssa)?|[Dd]r\.)\s+${ITALIAN_NAME}{1,3})`,
].join(''), 'gu');

/** Stands for a removed person while the words around it are mended; never in a source text. */
const REMOVED = '\u0000';

/**
 * An Italian notice names whom to ask with a courtesy title («persona di
 * contatto Direttore, sig. Nome Cognome»): name, title and label go, the office
 * stays. A text without such a person comes back as it is. Run it before
 * {@link removeContactPersons}.
 */
export function removeItalianContactNames(text = '') {
  return String(text)
    .replace(ITALIAN_PERSON_RE, REMOVED)
    // «al sig. Nome Cognome, Segretario comunale» → «al Segretario comunale»
    .replace(/(?<!\p{L})(al|alla|il|la|dal|dalla)\s*\u0000\s*,\s*(?!(?:tel|fax|e-?mail)(?!\p{L}))(?=\p{L})/giu, '$1 ')
    // «presso la sig.ra Nome Cognome, tel.» → «presso la persona di contatto, tel.»
    .replace(/(?<!\p{L})(alla|la|dalla)\s*\u0000/giu, '$1 persona di contatto')
    .replace(/(?<!\p{L})(al|il|dal)\s*\u0000/giu, '$1 contatto')
    .replace(/[^\S\n]*\u0000(?=\s*(?:[,.;]|\n|$))/g, '')
    .replace(/(^|\n)\u0000[^\S\n]*/g, '$1')
    .replace(/[^\S\n]*\u0000[^\S\n]*/g, ' ');
}

/* ── Workplace ─────────────────────────────────────────────── */

// Labels that name no place: the administration's seat is then the answer.
const NOT_A_PLACE_RE = /^(?:diverse|verschiedene|mehrere|div\.)(?!\p{L})|^(?:ganze[rnms]?\s+)?kanton(?!\p{L})|(?<!\p{L})(?:ganzer\s+kanton|kantonsweit|home[\s-]?office)(?!\p{L})|^(?:(?:l['’])?ensemble du |tout le )?canton(?:\s+(?:du |de |d['’])\p{L}[\p{L}-]*)?\.?$/iu;
// «Rue de …» is a street, not the commune of Rue (FR) or the town the street is named after.
const FRENCH_STREET_RE = /^(?:Rue|Route|Chemin|Avenue|Boulevard|Quai|Place)\s+(?:(?:de|du|des|la|le|les)\s|[dl]['’]|\p{Lu}\p{Ll})/u;
const PLACE_LABEL_RE = /(?:(?:Arbeitsort|Dienstort|Einsatzort|Stellenort|Lieu de travail)\s*(?:ist|est|befindet sich|liegt|:)\s*:?\s*(?:(?:in|à)\s+)?|Arbeitsplatz(?:\s+(?:ist|befindet sich|liegt)\s+in|\s+in|\s*:)\s+)((?:\d{4}\s+)?\p{Lu}(?:St\.|\([A-Z]{2}\)|[^\n.;:()]){1,60})/gu;

/** The places the ad's own text labels as the workplace. */
function workplacesFromText(text = '') {
  return [...String(text).matchAll(PLACE_LABEL_RE)].map((match) => match[1].trim());
}

function cantonsOf(name) {
  return swissMunicipalityCantons(name, { includeOfficialLocalities: true });
}

const localityKey = (name) => normalizeSwissTargetLocationText(name)
  .replace(/\b(?:sankt|saint)\b/g, 'st').replace(/\bbei\b/g, 'b');

/** Canton of a locality name and postcode the official directory lists as a pair. */
function cantonOfPair(name, postalCode) {
  const key = localityKey(name);
  if (!Object.hasOwn(POSTAL_DATA.crossCantonLocalities, key)) return '';
  return POSTAL_DATA.crossCantonLocalities[key].byPostalCode[postalCode]?.canton || '';
}

/** Canton of a postcode, '' when the directory does not place it in one. */
const cantonOfPostcode = (postalCode) => (
  resolveSwissPostalCodePlace(postalCode)?.canton || resolveSwissPostalCodeCanton(postalCode)
);

/**
 * One name among those a place string carries. `null`: not a name we know.
 * `conflict`: its postcode or canton sign contradicts it.
 */
function resolvePart(part, { region, employerCanton, postalCode }) {
  const cap = postalCode || /^(\d{4})\s+/.exec(part)?.[1] || '';
  let name = part.replace(/^\d{4}\s+/, '').replace(/\s*\([^)]*\)\s*$/, '');
  let marker = '';
  const suffix = /\s+([A-Z]{2})$/.exec(name);
  if (suffix && normalizeSwissCantonCode(suffix[1])) {
    marker = normalizeSwissCantonCode(suffix[1]);
    name = name.slice(0, suffix.index);
  }
  name = name.replace(/\s+\d{1,2}$/, '').trim();
  let cantons = cantonsOf(name);
  if (!cantons.length) {
    // District or street forms («Bern-Bümpliz»): the municipality inside them.
    const found = swissCityFromLocationField(name);
    cantons = found ? cantonsOf(found) : [];
    if (cantons.length) name = found;
  }
  if (!cantons.length && name.includes('-')) {
    // The same in French («Berne-Bümpliz»).
    const head = name.split('-')[0];
    cantons = cantonsOf(head);
    if (cantons.length) name = head;
  }
  const paired = cap && cantonOfPair(name, cap);
  if (paired) return { locality: name, canton: paired };
  if (!cantons.length) return null;
  const inferred = inferAnyCanton(name);
  const fits = (code) => cantons.includes(code) || code === inferred;
  const byPostcode = cap && cantonOfPostcode(cap);
  if (byPostcode) {
    // «Stein» with 8260 is Stein am Rhein: the postcode's own name can carry ours.
    const official = localityKey(resolveSwissPostalCodePlace(cap)?.locality || '');
    return fits(byPostcode) || official.startsWith(`${localityKey(name)} `)
      ? { locality: name, canton: byPostcode }
      : { conflict: true };
  }
  if (marker && !fits(marker)) return { conflict: true };
  const stated = [marker, region].find((code) => code && fits(code));
  // The only municipality record named «Biel» is the village in VS.
  const namesake = /^biel$/i.test(name) ? 'BE' : '';
  const canton = stated
    || namesake
    || (inferred === employerCanton && inferred)
    || (cantons.length === 1 ? cantons[0] : cantons.includes(employerCanton) && employerCanton);
  return canton ? { locality: name, canton } : null;
}

/**
 * «St-Prex», as French-speaking employers write it, is Saint-Prex; «St. Moritz»
 * stays as it is. «St-Aubin» can be Saint-Aubin (FR) or St-Aubin-Sauges (NE).
 */
function spelledOutSaint(place) {
  return place.replace(/(?<![\p{L}-])St(?:-|\.\s?)(?!Aubin(?![\p{L}-]))(\p{Lu}[\p{L}'’-]+)/gu, (written, name) => (
    !cantonsOf(written).length && cantonsOf(`Saint-${name}`).length ? `Saint-${name}` : written));
}

/**
 * One place as the ad writes it. `none`: it names no place. `unresolved`: it
 * names one we cannot put in a canton, which is never replaced by the seat.
 * Among several names, the one in the employer's canton, else the first.
 */
export function resolvePublicWorkplace(place = {}, { canton: employerCanton } = {}) {
  // «Oberdorf (SO)» is a canton sign, which the foreign check would read as a country code.
  const raw = spelledOutSaint(cleanText(place.locality ?? place.addressLocality ?? ''))
    .replace(/\s*\(([A-Z]{2})\)/g, (match, code) => (normalizeSwissCantonCode(code) ? ` ${code}` : match));
  if (!raw || NOT_A_PLACE_RE.test(raw)) return { kind: 'none' };
  const { explicitlyForeign } = evaluateSourceBackedSwissGeography([
    { location: raw, addressCountry: place.addressCountry },
  ]);
  if (explicitlyForeign) return { kind: 'foreign' };
  const postalTown = /(?:^|[,;]\s*)(\d{4}\s+[^,;/]+)/.exec(raw)?.[1];
  const parts = [postalTown, ...raw.split(/\s*(?:\/|,|;|\||\+|&|\s(?:und|et|sowie|oder|ou)\s)\s*/)]
    .filter((part) => part && !NOT_A_PLACE_RE.test(part))
    .map((part) => part.trim());
  const towns = parts.filter((part) => !FRENCH_STREET_RE.test(part));
  if (parts.length && !towns.length) return { kind: 'none' };
  const postalCode = /^\d{4}$/.test(String(place.postalCode ?? '').trim()) ? String(place.postalCode).trim() : '';
  const hints = { region: normalizeSwissCantonCode(place.addressRegion), employerCanton, postalCode };
  const outcomes = towns.map((part) => resolvePart(part, hints)).filter(Boolean);
  const named = outcomes.filter((outcome) => !outcome.conflict);
  let resolved = named.find((outcome) => outcome.canton === employerCanton) || named[0];
  if (!resolved && !outcomes.length && postalCode && towns.length) {
    // A name the directory does not know: the postcode alone places the ad.
    const canton = cantonOfPostcode(postalCode);
    if (canton) resolved = { locality: resolveSwissPostalCodePlace(postalCode)?.locality || towns[0], canton };
  }
  if (!resolved) return { kind: 'unresolved' };
  const street = cleanText(place.streetAddress ?? '').replace(/[,;\s]+$/, '');
  return {
    kind: 'ad', ...resolved, postalCode,
    streetAddress: street && !NOT_A_PLACE_RE.test(street) && !isPlaceholderStreetAddress(street) ? street : '',
  };
}

/**
 * Where the vacancy is: the ad's structured data, then what the portal's list
 * prints, then what the ad's text labels as the workplace, and the employer's
 * seat only when none of them names a place.
 */
function settleWorkplace(employer, { id, places = [], listed = '', description = '' }) {
  let unresolved = '';
  for (const group of [places, listed ? [{ locality: listed }] : []]) {
    const outcomes = group.map((place) => resolvePublicWorkplace(place, employer));
    const named = outcomes.filter((outcome) => outcome.kind === 'ad');
    const chosen = named.find((outcome) => outcome.canton === employer.canton)
      || named[0]
      || outcomes.find((outcome) => outcome.kind === 'foreign');
    if (chosen) return chosen;
    const index = outcomes.findIndex((outcome) => outcome.kind === 'unresolved');
    if (index >= 0) unresolved ||= group[index].locality ?? group[index].addressLocality;
  }
  for (const labelled of workplacesFromText(description)) {
    const resolved = resolvePublicWorkplace({ locality: labelled }, employer);
    // A labelled line that runs on into prose proves nothing: only a resolved place counts.
    if (resolved.kind === 'ad') return resolved;
  }
  if (unresolved) throw new VacancyLocationError(id, 'unverifiable', { sourceLocation: unresolved });
  return {
    kind: 'fallback', locality: employer.city, canton: employer.canton,
    postalCode: employer.postalCode, streetAddress: employer.streetAddress || '',
  };
}

/* ── Job record ────────────────────────────────────────────── */

/**
 * The job of one vacancy, or `null` when the ad places it abroad. `vacancy`
 * carries what the source says; nothing here is invented beyond the seat
 * fallback described above.
 */
export function buildPublicVacancy(employer, vacancy) {
  const title = cleanText(vacancy.title);
  const description = removeContactPersons(String(vacancy.description || '').trim());
  if (!title || !description) throw new Error(`${employer.key}: vacancy ${vacancy.id} has no title or body`);
  const workplace = settleWorkplace(employer, {
    id: vacancy.id, places: vacancy.places, listed: vacancy.listed, description,
  });
  if (workplace.kind === 'foreign') return null;
  const pensum = statedPensum(vacancy.workload, title);
  const temporary = /(?<!un)befristet|mutterschaftsvertretung|(?<!in)détermin|temporaire/i.test(`${vacancy.term || ''} ${title}`);
  // Without a stated workload nobody said full-time: «OTHER» records that.
  const declared = /full|vollzeit/i.test(vacancy.employmentType || '') ? '' : vacancy.employmentType;
  const employmentType = pensum.pensumMax
    ? (pensum.pensumMax < 90 ? 'PART_TIME' : 'FULL_TIME')
    : declared || 'OTHER';
  const partTime = employmentType === 'PART_TIME';
  // A portal of one language states it; the others are read from the text.
  const sourceLang = vacancy.sourceLang || detectLang(description, 'de');
  // Every slug carries the vacancy's own suffix, so it does not depend on which
  // other ads are listed or in what order.
  const slugDisambiguator = createHash('sha1').update(`${employer.key}-${vacancy.id}`).digest('hex').slice(0, 8);
  const slug = appendSlugDisambiguator(slugify(`${title} ${employer.key} ${workplace.locality}`), slugDisambiguator);
  const validThrough = isoSourceDate(vacancy.validThrough);
  return {
    id: `${employer.key}-${vacancy.id}`,
    externalId: String(vacancy.id),
    slug,
    slugByLocale: { [sourceLang]: slug },
    slugDisambiguator,
    company: vacancy.company || employer.name,
    companyKey: employer.key,
    companyDomain: employer.domain,
    source: `${employer.name} (${employer.portal})`,
    sourceLang,
    crawledAt: vacancy.crawledAt || new Date().toISOString(),
    title,
    titleByLocale: { [sourceLang]: title },
    description,
    descriptionByLocale: { [sourceLang]: description },
    needsRetranslation: true,
    url: vacancy.url,
    applyUrl: vacancy.url,
    location: workplace.locality,
    canton: workplace.canton,
    addressLocality: workplace.locality,
    addressRegion: workplace.canton,
    addressCountry: 'CH',
    country: 'CH',
    postalCode: workplace.postalCode || '',
    ...(workplace.streetAddress ? { streetAddress: workplace.streetAddress } : {}),
    ...pensum,
    employmentType,
    contract: temporary ? 'temporary' : partTime ? 'part-time' : pensum.pensumMax ? 'full-time' : 'other',
    category: PUBLIC_SECTOR,
    sector: PUBLIC_SECTOR,
    experienceLevel: detectHealthcareExperienceLevel(title),
    currency: 'CHF',
    featured: false,
    ...sourcePostingDateFields(isoSourceDate(vacancy.datePosted)),
    ...(validThrough ? { validThrough } : {}),
    requirements: [],
    requirementsByLocale: { [sourceLang]: [] },
    // Read by `collectPublicVacancies` for the run's report, then removed.
    locationOrigin: workplace.kind,
  };
}

/**
 * Read every listed vacancy, one at a time. The returned array carries
 * `discoveredCount`, `locationSources` (ad / fallback), the exclusions and
 * `detailDrop` for the skipped ones. `existingJobs` are the stored records.
 */
export async function collectPublicVacancies(employer, entries, readVacancy, { existingJobs = [] } = {}) {
  const stored = new Map(existingJobs.map((job) => [job.url, job]));
  const settled = [];
  const failures = [];
  const detailDrop = { candidates: entries.length, gone: 0, rejected: 0 };
  let notFound = 0;
  for (const entry of entries) {
    try {
      settled.push({ status: 'fulfilled', value: await readVacancy(entry) });
    } catch (error) {
      if (error instanceof VacancyLocationError) {
        settled.push({ status: 'rejected', reason: error });
        continue;
      }
      failures.push(error);
      const gone = isDetailPageGone(error);
      // Every entry is listed, so even a 404 does not prove the vacancy gone: what is online stays.
      const previous = stored.get(entry.url);
      console.warn(`  ⚠️ ${employer.key}: vacancy skipped (${error?.message || error}), ${previous ? 'stored record kept' : 'not published'}: ${entry.url}`);
      if (gone) notFound += 1;
      // One unreadable page, or two missing ones, would freeze a small
      // employer: they stop the run only when nothing else is listed.
      const few = failures.length < entries.length
        && failures.length <= (notFound === failures.length ? 2 : 1);
      if (!few && !isDetailFailureWithinGrace(failures.length, entries.length)) {
        // An outage keeps its own error, which the pipeline treats as transient.
        if (failures.every(isConnectionLevelFetchError)) throw error;
        throw new Error(
          `${employer.key}: ${failures.length}/${entries.length} vacancies could not be read `
          + `(limit ${DETAIL_FAILURE_MAX_RATIO * 100}%), the source may have changed. Last: ${error?.message || error}`,
        );
      }
      if (!previous) detailDrop[gone ? 'gone' : 'rejected'] += 1;
      else {
        const { crawlerMissStreak, crawlerMissAt, ...record } = previous;
        settled.push({ status: 'fulfilled', value: { ...record, crawledAt: new Date().toISOString() } });
      }
    }
  }
  if (failures.length) console.warn(`  ⚠️ ${employer.key}: ${failures.length}/${entries.length} vacancies skipped`);
  // Nothing listed: no proof of an empty board, so the pipeline keeps the stored jobs.
  if (!settled.length) return Object.assign([], { discoveredCount: entries.length, detailDrop });
  const { values, locationExclusions } = settleVacancyLocations(employer.key, settled);
  const locationSources = { ad: 0, fallback: 0 };
  const jobs = values.filter(Boolean).map(({ locationOrigin, ...job }) => {
    // A kept stored record was placed in an earlier run.
    if (locationOrigin) locationSources[locationOrigin] += 1;
    return job;
  });
  console.log(`📋 ${employer.name}: ${jobs.length}/${entries.length} vacancies; workplace from the ad ${locationSources.ad}, from the seat ${locationSources.fallback}`);
  return Object.assign(jobs, {
    discoveredCount: entries.length,
    locationSources,
    detailDrop,
    ...(locationExclusions.count ? { locationExclusions } : {}),
  });
}

/** A listing that declares more vacancies than were read is incomplete: fail, keep the stored jobs. */
export function assertListingComplete(employer, entries, declared) {
  if (Number.isFinite(declared) && entries.length < declared) {
    throw new Error(`${employer.key}: listing incomplete, ${entries.length} of ${declared} declared vacancies read`);
  }
}

/** `urlPrefixes` narrows the hosts an employer shares with others (Refline, Solique). */
export function publicEmployerMatchers(employer) {
  const prefixes = employer.urlPrefixes || employer.origins.map((origin) => `${origin}/`);
  return {
    isCompanyJob: (job) => job?.companyKey === employer.key,
    isTrustedDomain: (rawUrl = '') => prefixes.some((prefix) => String(rawUrl).startsWith(prefix)),
  };
}
