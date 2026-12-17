/**
 * social-explainer-speech.mjs — turn written site text into text a voice can
 * read: job titles without «/a» and «(m/f/d)», percentages and ranges said the
 * way an Italian speaker says them, thousands without separators.
 *
 * Pure module: no filesystem, no network. Everything here is deterministic so
 * the job and border scripts stay reproducible and testable.
 */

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
  return stripThousandsSeparators(speakPercentages(String(text ?? '')
    .replace(EMOJI, ' ')
    .replace(/[*_`#]+/g, ' ')
    .replace(/\s&\s/g, ' e ')
    .replace(/\s\+\s/g, ' più ')
    .replace(/\s*[|]\s*/g, ', ')
    .replace(/\s+/g, ' ')))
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
