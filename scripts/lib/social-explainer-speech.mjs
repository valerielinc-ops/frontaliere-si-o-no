/**
 * social-explainer-speech.mjs — turn written site text into text a voice can
 * read: job titles without «/a» and «(m/f/d)», percentages and ranges said the
 * way an Italian speaker says them, thousands without separators.
 *
 * Pure module: no filesystem, no network. Everything here is deterministic so
 * the job and border scripts stay reproducible and testable.
 */

import { isSpontaneousApplicationTitle } from './spontaneous-application.mjs';

/** Gender/inclusive suffixes: «Operaio/a», «Collaboratore/trice», «Infermiere/i». */
const SLASH_SUFFIX = /(?<=[\p{L}])\/(?:a|e|i|o|ina|ice|trice|essa|sa|iera|ora|tora)\b/giu;
/** «(m/f/d)», «(m/w/d)», «(f/m/x)», «(h/f)», «m/w/d», «(all genders)», «(gn)». */
const GENDER_MARKER = /\s*[([]?\s*\b(?:[mfwhdx]\s*\/\s*){1,3}[mfwhdx]\b\s*[)\]]?|\s*\((?:all\s+genders?|gn|m\*w\*d)\)/giu;
/** «(Ref. 4711)», «(Job-ID 123)», «[REF 12]» — codes nobody wants read aloud. */
const REFERENCE_CODE = /\s*[([]\s*(?:ref|job[- ]?id|id|nr|n°|no)\b[^)\]]*[)\]]/giu;
const EMOJI = /[\p{Extended_Pictographic}\uFE0F\u200D]/gu;

const withElision = (n, preposition) => {
  const vowelStart = /^(8|11)/.test(String(n));
  if (preposition === 'dal') return vowelStart ? `dall'${n}` : `dal ${n}`;
  return vowelStart ? `all'${n}` : `al ${n}`;
};

/**
 * «80-100%» → «dall'80 al 100 per cento»; «al 100%» → «al 100 per cento»;
 * «50 %» → «50 per cento». Idempotent on text without a percent sign.
 */
export function speakPercentages(text) {
  return String(text ?? '')
    .replace(/(?:\bdal?\s+)?(\d{1,3})\s*[-–—]\s*(\d{1,3})\s*%/giu, (_m, a, b) => `${withElision(a, 'dal')} ${withElision(b, 'al')} per cento`)
    .replace(/\b(\d{1,3}(?:[.,]\d+)?)\s*%/gu, '$1 per cento');
}

/** «1'250», «1.250», «1 250» → «1250» when the groups are exactly three digits. */
export function stripThousandsSeparators(text) {
  return String(text ?? '').replace(/\b\d{1,3}(?:[.'’\u202f\u00a0 ]\d{3})+\b(?![.,]\d)/gu, (m) => m.replace(/[.'’\u202f\u00a0 ]/gu, ''));
}

/** Common cleanup of written text before it reaches a voice. */
export function speakable(text) {
  return stripThousandsSeparators(speakPercentages(speakLoneSeparators(String(text ?? '')
    .replace(EMOJI, ' ')
    .replace(/[*_`#]+/g, ' ')
    .replace(/\s&\s/g, ' e ')
    .replace(/\s\+\s/g, ' più ')
    .replace(/\s*[|]\s*/g, ', ')
    .replace(/\s+/g, ' '))))
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();
}

const DANGLING_WORDS = new Set(['e', 'o', 'ed', 'di', 'del', 'dello', 'della', 'dei', 'degli', 'delle', 'il', 'lo', 'la', 'le', 'i', 'gli', 'l', 'un', 'una', 'per', 'in', 'a', 'al', 'alla', 'alle', 'ai', 'presso', 'con', 'su', 'da', 'und', 'oder', 'der', 'die', 'das', 'im', 'fur', 'für', 'von', 'bei', 'mit', 'et', 'de', 'du', 'des', 'and', 'the', 'of', 'for']);

/** A title cut at a character limit must not end on «e», «di», «presso»… */
function dropDanglingWords(text) {
  let t = String(text).trim();
  for (;;) {
    const match = /(?:^|[\s'’])([\p{L}]+)$/u.exec(t);
    if (!match || !DANGLING_WORDS.has(match[1].toLowerCase()) || t.length <= match[1].length + 1) break;
    t = t.slice(0, match.index).replace(/[,;:\s'’-]+$/u, '').trim();
  }
  return t;
}

/**
 * An employer name for the voice: no parenthesised notes, no legal form
 * («Aziende Industriali di Lugano (AIL) SA» → «Aziende Industriali di Lugano»).
 */
export function speakableCompany(name) {
  return String(name ?? '')
    .replace(/\([^)]*\)/gu, ' ')
    .replace(/\s+(?:SA|AG|GmbH|Sàrl|Sagl|S\.A\.|S\.r\.l\.|SRL|SpA)\.?$/iu, '')
    .replace(/\s+/g, ' ')
    .replace(/[,;:\s-]+$/u, '')
    .trim();
}

/**
 * A separator standing alone between two words («Autista - Magazziniere») is
 * shown but never pronounced, and the kit refuses a shown word without a voice:
 * a comma says the same pause. Between two figures it is a range («80 - 100»).
 */
export function speakLoneSeparators(text) {
  return String(text ?? '')
    .replace(/(?<=\d)\s+[-–—]\s+(?=\d)/gu, ' a ')
    .replace(/,?\s+[-–—|]\s+/gu, ', ');
}

/**
 * A job title as it is said aloud, never as it is written in the feed.
 * Cuts at the first long separator (« - », « – », « | », «,») once at least
 * `minKeep` characters survive, and never exceeds `maxChars` (word boundary).
 */
export function speakableJobTitle(title, { maxChars = 72, minKeep = 14 } = {}) {
  let t = String(title ?? '')
    .replace(EMOJI, ' ')
    .replace(REFERENCE_CODE, ' ')
    .replace(GENDER_MARKER, ' ')
    .replace(SLASH_SUFFIX, '')
    .replace(/\s+\/\s+/g, ' o ')
    .replace(/\s+/g, ' ')
    .trim();
  const separator = /\s[-–—|]\s|,\s/u;
  const match = separator.exec(t);
  if (match && match.index >= minKeep) t = t.slice(0, match.index).trim();
  // a separator before `minKeep` characters stays in the title: it needs a voice
  t = speakLoneSeparators(t);
  t = speakPercentages(t);
  // «Fachspezialist Finanz- und Rechnungswesen»: a dangling hyphen is read as a pause.
  t = t.replace(/-\s+(?=und\b|oder\b|e\b|o\b)/giu, ' ').replace(/\s+/g, ' ').trim();
  if (t.length > maxChars) {
    const cut = t.slice(0, maxChars);
    const lastSpace = cut.lastIndexOf(' ');
    t = dropDanglingWords((lastSpace > maxChars * 0.5 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\s-]+$/u, ''));
  }
  return t;
}

/** The same title for the screen: gender markers out, original punctuation kept. */
export function displayJobTitle(title, { maxChars = 60 } = {}) {
  let t = String(title ?? '')
    .replace(EMOJI, ' ')
    .replace(REFERENCE_CODE, ' ')
    .replace(GENDER_MARKER, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > maxChars) {
    const cut = t.slice(0, maxChars);
    const lastSpace = cut.lastIndexOf(' ');
    t = `${dropDanglingWords((lastSpace > maxChars * 0.5 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\s-]+$/u, ''))}…`;
  }
  return t;
}

/** «Hochdorf, Luzern» → «Hochdorf»; an empty location stays empty. */
export function speakablePlace(location) {
  const first = String(location ?? '').split(/[,;/(]/u)[0].replace(/\s+/g, ' ').trim();
  return first;
}

/** Italian word count the way the contract counts it (whitespace-delimited tokens with a letter or digit). */
export function countWords(text) {
  return (String(text ?? '').match(/[\p{L}\p{N}][\p{L}\p{N}'’.,%/-]*/gu) || []).length;
}

// ───────────────────────── job role: short, neutral, whole words ─────────────────────────

/** Postings that are not a real vacancy: spontaneous applications, talent pools, generic calls. */
const NOT_A_VACANCY = /\b(?:autocandidatur\w*|pool\s+di\s+candidat\w*|banca\s+dati\s+candidat\w*|elenco\s+(?:di\s+)?idone\w*|graduatoria)\b/iu;
const CONTEST_PREFIX = /^(?:bando\s+di\s+)?concors[oi]\s+(?:generale|pubblico|interno|esterno)?\s*(?:\d{4})?\s*[:\-–—]?\s*/iu;
const EMPLOYER_TAIL = /\s+(?:presso|per\s+conto\s+di|bei|chez|alla|all['’]|al\s+servizio|dell['’]|del(?:la)?\s+(?:ufficio|dipartimento|servizio|sezione))\b.*$/iu;
const WORKLOAD_TAIL = /\s*(?:\(?\b\d{1,3}\s*(?:[-–—]\s*\d{1,3}\s*)?%\)?|\b\d{1,3}\s*(?:[-–—]\s*\d{1,3}\s*)?per\s+cento)\s*$/iu;

/**
 * Words that describe a CONTRACT, a DATE or the ad itself and never a job: with them stripped, a title that has no
 * word left is not a role («Permanente 2026», «Posto fisso», «Concorso aperto»). One rule for every title, no list of
 * titles: the test is «what is left once the generic words, the years, the numbers and the place are taken away».
 */
export const GENERIC_TITLE_WORDS = Object.freeze(new Set([
  'permanente', 'permanenti', 'fisso', 'fissa', 'fissi', 'determinato', 'indeterminato', 'temporaneo', 'temporanea', 'stagionale', 'interinale',
  'tempo', 'pieno', 'parziale', 'part', 'time', 'full', 'urgente', 'subito', 'immediato', 'immediata', 'nuovo', 'nuova', 'nuovi', 'nuove',
  'offerta', 'offerte', 'posizione', 'posizioni', 'posto', 'posti', 'annuncio', 'annunci', 'lavoro', 'impiego', 'candidatura', 'candidature',
  'concorso', 'concorsi', 'bando', 'bandi', 'selezione', 'selezioni', 'apertura', 'aperto', 'aperta', 'aperte', 'aperti', 'ricerca', 'ricerchiamo',
  'cercasi', 'ricercasi', 'cerchiamo', 'assunzione', 'assunzioni', 'generale', 'pubblico', 'pubblica', 'interno', 'interna', 'esterno', 'esterna',
  'anno', 'annuale', 'ticino', 'svizzera', 'lugano', 'bellinzona', 'locarno', 'mendrisio', 'chiasso', 'giubiasco', 'biasca',
  'per', 'di', 'a', 'al', 'alla', 'in', 'da', 'del', 'della', 'dei', 'delle', 'e', 'o', 'il', 'la', 'le', 'lo', 'un', 'una', 'uno', 'con', 'su',
  'mf', 'fm', 'md', 'mfd', 'wmd', 'hf', 'fh', 'sa', 'sagl', 'ag', 'gmbh',
]));

/**
 * Does the title name a job? After the generic words, the years, the numbers and the workload are taken away, at least
 * one word of four letters or more (or an acronym in capitals) must remain: that word is the trade. «Permanente 2026» and «Concorso permanente
 * 2026» have none; «Docente permanente 2026» has «docente».
 */
export function namesAJob(role, place = '') {
  const placeWords = new Set(String(place ?? '').toLowerCase().split(/[^\p{L}]+/u).filter(Boolean));
  const words = String(role ?? '').replace(/\b\d+([.,]\d+)?\b|%|\(.*?\)/gu, ' ').split(/[^\p{L}]+/u).filter(Boolean);
  // a trade is a word of four letters or more, or an acronym of capitals («MRT», «OSS», «WMS»): never a generic word
  return words.some((w) => {
    const low = w.toLowerCase();
    if (GENERIC_TITLE_WORDS.has(low) || placeWords.has(low)) return false;
    return w.length >= 4 || /^\p{Lu}{2,5}$/u.test(w);
  });
}

/** Feminine heads with their masculine pair, and the adjective endings that follow them. */
const FEMININE_PAIR = Object.freeze({
  impiegata: 'impiegato', operaia: 'operaio', cuoca: 'cuoco', infermiera: 'infermiere', segretaria: 'segretario',
  addetta: 'addetto', collaboratrice: 'collaboratore', commessa: 'commesso', magazziniera: 'magazziniere',
  cameriera: 'cameriere', parrucchiera: 'parrucchiere', educatrice: 'educatore', insegnante: null,
  responsabile: null, tecnica: 'tecnico', ingegnera: 'ingegnere', avvocata: 'avvocato', contabile: null,
});
const ADJECTIVE_PAIR = /^(\p{L}+?)(iva|ica|ata|osa)$/iu;
const MASCULINE_HEAD = /^(?:\p{L}+(?:ore|iere|ario|aio|ico|tto|llo|nzo|iso|ato))$|^(?:aiuto|operaio|cuoco|commesso|autista|magazziniere|apprendista)$/iu;
const NOT_MASCULINE = /^(?:autista|apprendista|ragioniere)$/iu;

/** Sentence-case Italian titles read mid-sentence in lower case; «Compliance Officer» keeps its capitals. */
function lowerFirst(word, rest) {
  const sentenceCase = rest.every((w) => !/^\p{Lu}\p{Ll}/u.test(w));
  return sentenceCase && /^\p{Lu}\p{Ll}/u.test(word) ? word[0].toLowerCase() + word.slice(1) : word;
}

const WORKLOAD_NOTE = /\b(?:grado|impiego|tempo|pensum|occupazione|ore)\b/iu;
const QUALIFICATION = /^con\s+(?:esperienza|conoscenza|laurea|diploma|patente|attestato|formazione)(?!\p{L})/iu;

/**
 * The job as a short role, or null when the posting is not a real vacancy.
 *  - no «Concorso generale 2026», no «Candidature spontanee per…»;
 *  - no «presso l'Ufficio…», no workload («80%»), at most `maxWords` whole words;
 *  - `masculine` says whether «un <role>» is safe; otherwise use a colon
 *    construction, and `neutral` pairs a feminine title with its masculine one
 *    («impiegata o impiegato amministrativo»).
 * @returns {{ role: string, neutral: string, masculine: boolean } | null}
 */
export function shortJobRole(title, { maxWords = 6, requireTrade = true, company } = {}) {
  if (isSpontaneousApplicationTitle(title, { company })) return null;
  // the workload («80-100%», «al 60%») is dropped before the percentage is spelled out
  const unloaded = String(title ?? '').replace(/\s*[([]?\s*(?:(?:al|dal)\s+)?\d{1,3}\s*(?:[-–—]\s*\d{1,3}\s*)?%\s*[)\]]?/giu, ' ');
  const base = speakableJobTitle(unloaded, { maxChars: 120, minKeep: 10 });
  if (!base || NOT_A_VACANCY.test(base)) return null;
  let t = base
    .replace(CONTEST_PREFIX, '')
    .replace(EMPLOYER_TAIL, '')
    .replace(WORKLOAD_TAIL, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/gu, '');
  let words = t.split(' ').filter(Boolean);
  if (words.length > maxWords) words = words.slice(0, maxWords);
  // a bracket left open by the workload cut or by the word limit loses the bracket and keeps the trade; a note about
  // the workload («(grado d’impiego») or a cut qualification («con esperienza nel») goes with it
  const closed = words.join(' ').replace(/\s*[([]([^()[\]]*)$/u, (_, inner) => (WORKLOAD_NOTE.test(inner) || QUALIFICATION.test(inner.trim()) ? '' : ` ${inner.trim()}`));
  t = dropDanglingWords(closed).replace(/[,;:\s-]+$/u, '');
  if (t.length < 4 || NOT_A_VACANCY.test(t)) return null;
  // «Permanente 2026»: a contract and a year, not a trade — the job is skipped, whoever the employer is
  if (requireTrade && !namesAJob(t)) return null;
  const parts = t.split(' ');
  const head = parts[0].toLowerCase();
  parts[0] = lowerFirst(parts[0], parts.slice(1));
  const role = parts.join(' ');
  let neutral = role;
  if (Object.hasOwn(FEMININE_PAIR, head) && FEMININE_PAIR[head]) {
    const rest = parts.slice(1).map((word, i) => {
      const match = i === 0 ? ADJECTIVE_PAIR.exec(word) : null;
      return match ? `${match[1]}${{ iva: 'ivo', ica: 'ico', ata: 'ato', osa: 'oso' }[match[2].toLowerCase()]}` : word;
    });
    neutral = [`${head} o ${FEMININE_PAIR[head]}`, ...rest].join(' ');
  }
  const masculine = !Object.hasOwn(FEMININE_PAIR, head) && MASCULINE_HEAD.test(head) && !NOT_MASCULINE.test(head) && !head.endsWith('a');
  return { role, neutral, masculine };
}

/** A text cut at whole words to fit `maxChars`, never with an ellipsis. */
export function fitWords(text, maxChars) {
  let t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if ([...t].length <= maxChars) return t;
  const words = t.split(' ');
  while (words.length > 1 && [...words.join(' ')].length > maxChars) words.pop();
  t = dropDanglingWords(words.join(' ')).replace(/[,;:·•|\s-]+$/u, '');
  return [...t].length <= maxChars ? t : '';
}

export function capitalizeFirst(text) {
  const t = String(text ?? '');
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

/** The first `count` words of a text, never ending on «e», «di»… and without an ellipsis. */
export function firstWords(text, count) {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  return dropDanglingWords(words.slice(0, count).join(' ')).replace(/[,;:\s-]+$/u, '');
}
