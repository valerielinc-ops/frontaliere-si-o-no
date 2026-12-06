/**
 * entity-artifact-slug.mjs: repair of a slug that picked up a double-encoded
 * punctuation entity.
 *
 * A module of its own, with no imports, on purpose: `dedicated-crawler-common.mjs`
 * loads it, and the housekeeping workflows materialize a sparse checkout sized
 * from the static import closure of their entrypoints. Importing `slugify.mjs`
 * there pulled the crawler framework into that closure (its docblock names
 * `crawler-template.mjs`), which this repair does not need.
 */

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
