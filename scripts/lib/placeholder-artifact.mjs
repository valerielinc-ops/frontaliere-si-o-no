/**
 * A program value printed where a word should be: `[object Object]` (an object
 * from an XML/HTML/PDF reader turned into a string), `undefined`, `NaN`.
 * Seen live: «F[object Object]B and Events Intern» (a PDF reader, #23204) and
 * `…-hilcona-undefined` slugs, pinned in the registry.
 *
 * Detection only. The repair of a job record is repairPlaceholderArtifacts in
 * dedicated-crawler-common.mjs (the module allowed to write slug fields).
 *
 * Narrow on purpose: «null» is a German word («null Toleranz»), «object» is in
 * «Objektschutz»/«object manager», and «an undefined period» is plain English,
 * so in prose `undefined` counts only where a value was glued in.
 */

const OBJECT_TAG = /\[object(?:\s+[A-Z]\w*)?\]/g;
const BARE_VALUE = /(?<![\p{L}\p{N}_])(?:undefined|NaN)(?![\p{L}\p{N}_])/gu;
const BARE_NAN = /(?<![\p{L}\p{N}_])NaN(?![\p{L}\p{N}_])/gu;
// Start of text, line or bullet, or right after punctuation, and followed by a
// gap, a line end, the end or a capital: «• undefined  Competencies»,
// «policies.undefined  People».
const GLUED_UNDEFINED = /(^|[\n•·▪●.!?:])([ \t]*)[Uu]ndefined(?=[ \t]{2,}|[ \t]*\n|\s*$|[ \t]+[A-ZÄÖÜ•·])[ \t]*/g;
// A bullet whose whole text is the value: the line goes with it.
const BULLET_UNDEFINED = /^[ \t]*[•·▪●][ \t]*[Uu]ndefined[ \t]*(?:\n+|$)/gm;
const SLUG_TOKEN = /(?:^|-)(object-object|undefined|nan)(?=-|$)/g;

const matches = (pattern, text) => {
  pattern.lastIndex = 0;
  return pattern.test(text);
};

/**
 * @param {unknown} value
 * @param {{ prose?: boolean }} [opts] `prose` for descriptions
 */
export function textHasPlaceholderArtifact(value, { prose = false } = {}) {
  if (typeof value !== 'string' || !value) return false;
  if (matches(OBJECT_TAG, value)) return true;
  if (!prose) return matches(BARE_VALUE, value);
  return matches(BARE_NAN, value) || matches(GLUED_UNDEFINED, value);
}

/** `value` without the artifacts. */
export function stripPlaceholderArtifacts(value, { prose = false } = {}) {
  const text = String(value ?? '');
  if (prose) {
    return text
      .replace(OBJECT_TAG, '')
      .replace(BARE_NAN, '')
      .replace(BULLET_UNDEFINED, '')
      .replace(GLUED_UNDEFINED, (match, before, gap, offset, whole) => {
        const next = whole[offset + match.length];
        return next === undefined || next === '\n' || before === '' || before === '\n' ? before : `${before}${gap || ' '}`;
      });
  }
  return text
    .replace(OBJECT_TAG, '')
    .replace(BARE_VALUE, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;:|/–-]+|[\s,;:|/–-]+$/g, '');
}

// Path words that name the page, not the posting.
const PAGE_WORDS = new Set(('all apply application career careers description detail details emploi emplois '
  + 'index job jobs karriere lavoro offene offer offre offres position positions posizione posizioni '
  + 'stelle stellen vacancies vacancy view').split(' '));
const GENDER_MARK = /^(?:mwd|wmd|mfd|fmd|dfm|hfd|mwx)$/i;
const OPAQUE_SEGMENT = /^(?:[0-9a-f]{8}-[0-9a-f-]{20,}|[^\p{L}]*)$/iu;

/**
 * The name the employer's own address gives the posting
 * (`…/fachkraft-recycling-wmd/<id>` → «Fachkraft recycling»), or '' when the
 * address holds only ids and page words.
 */
export function titleFromPostingUrl(url) {
  let segments;
  try {
    segments = new URL(String(url)).pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
  } catch {
    return '';
  }
  while (segments.length && OPAQUE_SEGMENT.test(segments.at(-1))) segments.pop();
  const words = String(segments.at(-1) || '').replace(/\.[a-z]{2,5}$/i, '').split(/[-_+\s]+/)
    .filter((word) => word && !/\d/.test(word) && !GENDER_MARK.test(word));
  if (words.filter((word) => /^\p{L}{3,}$/u.test(word)).length < 2) return '';
  if (words.some((word) => PAGE_WORDS.has(word.toLowerCase()))) return '';
  const text = stripPlaceholderArtifacts(words.join(' '));
  return text ? text[0].toUpperCase() + text.slice(1) : '';
}

/**
 * True when `slug` carries an artifact the employer's own words do not: a
 * company really called «Nan» keeps its slug.
 *
 * @param {unknown} slug
 * @param {{ title?: unknown, company?: unknown, location?: unknown, addressLocality?: unknown } | null} [job]
 */
export function slugHasPlaceholderArtifact(slug, job = null) {
  const value = String(slug || '').toLowerCase();
  if (!value) return false;
  const found = [...value.matchAll(SLUG_TOKEN)].map((match) => match[1].replace(/-/g, ' '));
  if (found.length === 0) return false;
  const employerWords = [job?.title, job?.company, job?.location, job?.addressLocality]
    .map((part) => stripPlaceholderArtifacts(part).toLowerCase().replace(/[^a-z0-9]+/g, ' '))
    .join(' | ');
  return found.some((token) => !new RegExp(`(?:^|[ |])${token}(?:$|[ |])`).test(employerWords));
}
