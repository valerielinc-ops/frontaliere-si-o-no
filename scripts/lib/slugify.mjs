/**
 * slugify.mjs — the standard slug helper, split out of crawler-template.mjs.
 *
 * This is pure string work with a single dependency-free local import, so it
 * can be reached by scripts that run WITHOUT `npm ci`.
 *
 * Why it lives in its own module: `crawler-template.mjs` is the crawler
 * framework, and it imports `./prospector/public-fetch-policy.mjs`, which
 * imports the npm package `undici`. Any module that pulled `slugify` from
 * crawler-template therefore inherited the whole fetch stack — so a read-only
 * observer such as `scripts/check-pharmacy-data-health.mjs`, whose workflow
 * deliberately skips `npm ci` because it needs no network, died at module load
 * with `ERR_MODULE_NOT_FOUND: Cannot find package 'undici'` before it could
 * write its report. It was blind rather than red, which is the exact failure
 * class that monitor exists to close.
 *
 * `crawler-template.mjs` re-exports `slugify` from here, so every existing
 * `import { slugify } from './crawler-template.mjs'` keeps working unchanged.
 * New pure consumers should import it from this module instead.
 *
 * Guarded by `scripts/ci/check-dependency-free-import-closure.mjs`.
 */
import { truncateSlugAtWordBoundary } from './slug-truncate.mjs';

/**
 * Standard slugify function. Parsers should use this to build slugs
 * consistently (lowercase, diacritics stripped, alphanumeric+dash only).
 * Trims at word boundary when the cap would split a token.
 * @param {string} text
 * @param {number} maxLength
 * @returns {string}
 */
export function slugify(text = '', maxLength = 90) {
  const base = String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return truncateSlugAtWordBoundary(base, maxLength);
}

// Named references that survive as plain text in a double-encoded title
// (`&amp;#8217;`, `&amp;quot;`). Punctuation and spacing only: they never
// carry a letter, so decoding them can only remove a token from the slug.
const NAMED_ENTITIES = Object.freeze({
  amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»',
});
const ENTITY_RX = /&(?:#(x[0-9a-f]+|[0-9]+)|([a-z]+));/gi;
const MAX_ENTITY_PASSES = 3;

/**
 * Decode HTML entities, also when a title was encoded more than once
 * (`&amp;#8217;` -> `&#8217;` -> a right single quote). Bounded to three
 * passes; an unknown reference is left as written.
 *
 * Use it for NEW slugs only. `slugify` deliberately stays as is: a writer that
 * re-derives a slug from a raw title must keep producing the slug a job
 * already serves, even when that slug carries an entity token.
 *
 * @param {string} text
 * @returns {string}
 */
export function decodeHtmlEntitiesDeep(text = '') {
  let value = String(text || '');
  for (let pass = 0; pass < MAX_ENTITY_PASSES; pass += 1) {
    const next = value.replace(ENTITY_RX, (match, numeric, named) => {
      if (numeric) {
        const code = /^x/i.test(numeric) ? parseInt(numeric.slice(1), 16) : Number(numeric);
        const valid = Number.isInteger(code) && code > 0 && code <= 0x10ffff
          && !(code >= 0xd800 && code <= 0xdfff);
        return valid ? String.fromCodePoint(code) : match;
      }
      return Object.hasOwn(NAMED_ENTITIES, named.toLowerCase())
        ? NAMED_ENTITIES[named.toLowerCase()]
        : match;
    });
    if (next === value) break;
    value = next;
  }
  return value;
}

/**
 * `slugify` over the entity-decoded text, for slugs that are being minted.
 * @param {string} text
 * @param {number} maxLength
 * @returns {string}
 */
export function slugifyDecoded(text = '', maxLength = 90) {
  return slugify(decodeHtmlEntitiesDeep(text), maxLength);
}

const ENTITY_ARTIFACT_CODES = new Set([
  '34', '38', '39', '039', '160', '8211', '8212', '8216', '8217', '8218', '8220', '8221',
  '8222', '8226', '8230', 'x27', 'x2019', 'quot', 'apos', 'nbsp', 'lsquo', 'rsquo', 'ldquo',
  'rdquo', 'ndash', 'mdash', 'hellip', 'laquo', 'raquo',
]);

/**
 * Remove the `amp-<reference>` token pair a slug picked up from a
 * double-encoded punctuation entity (`dell-amp-8217-asfalto` ->
 * `dell-asfalto`, the slug `slugifyDecoded` gives the decoded title). Only a
 * reference that decodes to punctuation or a space is removed, so `r-amp-d` and
 * `assistant-amp-80-heure` (a real ampersand before a word or a number) are left
 * alone. Returns the input unchanged when there is nothing to remove.
 *
 * @param {string} slug
 * @returns {string}
 */
export function stripEntityArtifactTokens(slug = '') {
  const tokens = String(slug || '').split('-');
  const kept = [];
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index] === 'amp' && ENTITY_ARTIFACT_CODES.has(tokens[index + 1])) {
      index += 1;
      continue;
    }
    kept.push(tokens[index]);
  }
  return kept.length === tokens.length ? String(slug || '') : kept.join('-');
}
