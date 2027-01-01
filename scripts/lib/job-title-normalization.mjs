/**
 * Recover a job title from the specific AI-translation narrative shape that
 * has reached the corpus. This is intentionally narrow: a normal long title
 * may contain bold text, and asterisks can be legitimate employer wording.
 *
 * The assembler and the static renderers share this extractor so a repaired
 * corpus field and a display-only fallback make the same decision.
 */
// The captured boundary and trailing lookahead ensure a `***brand***` run is never
// read as a `**brand**` segment beginning at its second asterisk.
const BOLD_SEGMENT_RE = /(^|[^*])\*\*([^*\n]{1,240})\*\*(?!\*)/g;

// A title is recoverable when a narrative sentence structurally introduces
// the following bold segment. This avoids length/suffix heuristics: the
// explanation may be short, and later bold fragments belong to the explanation.
// `\b` is deliberately avoided at the start of these expressions because
// JavaScript word boundaries are ASCII-only (`Übersetzung` would not match).
const NARRATIVE_TITLE_INTRODUCERS = [
  /(?:^|[^\p{L}\p{N}_])(?:translation|traduzione|traduction|übersetzung)(?=$|[^\p{L}\p{N}_])[^:!?\n]*:\s*$/iu,
  /(?:^|[^\p{L}\p{N}_])(?:the\s+)?title(?=$|[^\p{L}\p{N}_])[^:!?\n]*:\s*$/iu,
  /(?:^|[^\p{L}\p{N}_])(?:here(?:'s| is)|ecco|voici|hier ist)(?=$|[^\p{L}\p{N}_])[^:!?\n]*:\s*$/iu,
  /(?:^|[^\p{L}\p{N}_])(?:translation|traduzione|traduction|übersetzung)(?=$|[^\p{L}\p{N}_])[^.!?\n]*(?:^|[^\p{L}\p{N}_])(?:is|è|est|ist)(?=$|[^\p{L}\p{N}_])\s*$/iu,
  /(?:^|[^\p{L}\p{N}_])(?:the\s+)?title(?=$|[^\p{L}\p{N}_])[^.!?\n]*(?:^|[^\p{L}\p{N}_])(?:needs?|appears?|translated?)(?=$|[^\p{L}\p{N}_])(?:\s+to\s+be)?\s*:?\s*$/iu,
  /(?:^|[^\p{L}\p{N}_])based on(?=$|[^\p{L}\p{N}_])[^.!?\n]*(?:^|[^\p{L}\p{N}_])context(?=$|[^\p{L}\p{N}_])[^.!?\n]*$/iu,
  /(?:^|[^\p{L}\p{N}_])(?:i need to|let me|looking at|reading (?:the )?job files?|if you(?:'d| would) like me)(?=$|[^\p{L}\p{N}_])[^.!?\n]*$/iu,
];
const GENERIC_NARRATIVE_TITLE_RANK = NARRATIVE_TITLE_INTRODUCERS.length - 1;

function narrativeTitleRank(prefix) {
  return NARRATIVE_TITLE_INTRODUCERS.findIndex((introducer) => introducer.test(prefix));
}

/**
 * Return a structurally introduced bold segment only when the surrounding
 * value is clearly an explanatory AI response rather than a job title.
 */
export function extractNarrativeJobTitle(value) {
  const source = String(value ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const matches = [...source.matchAll(BOLD_SEGMENT_RE)];
  if (matches.length === 0) return '';

  // Keep the first title-specific introduction. A generic conversational
  // preamble is only a fallback: a later title introduction can replace it,
  // but a later bold note must never replace an earlier title.
  let narrative = '';
  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    const candidate = String(match[2] || '').trim();
    const matchStart = Number(match.index ?? -1);
    const start = matchStart < 0 ? -1 : matchStart + String(match[1] || '').length;
    if (!candidate || start < 0) continue;
    const prefix = source.slice(0, start);
    const rank = narrativeTitleRank(prefix);
    if (rank < 0) continue;
    if (rank === GENERIC_NARRATIVE_TITLE_RANK) {
      if (!narrative) narrative = candidate;
      continue;
    }
    return candidate;
  }
  return narrative;
}

const TITLE_MARKUP_RE = /<\/?(?:br|p|b|i|u|em|strong|span|div|font|sub|sup)\b[^<>]*>/giu;

/** «Infermiere 40-100%<br/>Medicina» → «Infermiere 40-100% Medicina»: a line break in the source field is not text. */
export function stripTitleMarkup(title) {
  const source = String(title ?? '');
  const stripped = source.replace(TITLE_MARKUP_RE, ' ');
  return stripped === source ? source : stripped.replace(/\s+/gu, ' ').trim();
}

const PAIR_SEPARATOR = String.raw`(?:\s*[/,|]\s*|\s+(?:o|oder|ou|or)\s+)`;
const REPEATED_ROLE_RE = new RegExp(String.raw`^([^/,|]{3,80}?)${PAIR_SEPARATOR}\1(?![\p{L}\p{N}])(.*)$`, 'iu');
const SOURCE_PAIR_RE = new RegExp(String.raw`^(.{3,80}?)${PAIR_SEPARATOR}(.+)$`, 'iu');
/** «Verkäufer/in», «Fachmann / -frau»: the second half is only the other ending. */
const ENDING_ONLY_RE = /^(?:[-–]|(?:in|innen|frau|mann|e|euse|trice|rice|se|ne|ère|ière|a|o)(?![\p{L}\p{N}]))/iu;

function foldTitle(value) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase().trim();
}

// One spelling for the two forms of a role: «Verkäuferin» and «Verkäufer», «Fachfrau» and «Fachmann», «vendeuse» and
// «vendeur», «educatrice» and «educatore», «infermiera» and «infermiere».
const GENDER_ENDINGS = [
  [/(?:frauen|frau|leute|mann)$/u, ''], [/innen$/u, ''], [/in$/u, ''],
  [/(?:trice|teur|tore|tor)$/u, 't'], [/euse$/u, 'eur'], [/essa$/u, ''], [/(?:ienne|ien)$/u, 'ien'], [/ffe$/u, 'f'], [/[aeio]+$/u, ''],
];

function genderlessWords(role) {
  return foldTitle(role).split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((word) => {
    const [ending, neutral] = word.length > 4 ? GENDER_ENDINGS.find(([pattern]) => pattern.test(word)) || [] : [];
    return ending ? word.replace(ending, neutral) : word;
  });
}

/** «Verkäuferin / Verkäufer TopShop» names one role twice; «Küchenchef / Küchenhilfe» names two. */
function namesOneRoleTwice(sourceTitle) {
  const pair = SOURCE_PAIR_RE.exec(String(sourceTitle ?? '').trim());
  if (!pair) return false;
  if (ENDING_ONLY_RE.test(pair[2])) return true;
  // The words before the role are written once: «Ausbildung Pflegefachfrau / Pflegefachmann HF».
  const first = genderlessWords(pair[1]);
  const second = genderlessWords(pair[2]);
  return first.some((_word, start) => first.slice(start).every((word, index) => word === second[index]));
}

/**
 * «Seller / Seller TopShop» → «Seller TopShop». The employer writes both forms of the role («Verkäuferin / Verkäufer»)
 * and a language that has one form gets it twice. When more words follow, the source must name one role twice:
 * otherwise «medico / medico senior» would lose the first of two roles.
 *
 * @param {string} title       translated title
 * @param {string} sourceTitle title in the language of the ad
 */
export function collapseRepeatedRole(title, sourceTitle) {
  const current = String(title ?? '');
  const repeated = REPEATED_ROLE_RE.exec(current.trim());
  if (!repeated || !/\p{L}{3}/u.test(repeated[1])) return current;
  const [, role, rest] = repeated;
  if (/\p{L}/u.test(rest.replace(/\([^()]*\)/gu, '')) && !namesOneRoleTwice(sourceTitle)) return current;
  return `${role}${rest}`.trim();
}
