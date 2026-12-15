import { createCantonResolvers } from '../../build-plugins/shared/cantonResolvers.mjs';
import { loadCantonUrlSlugs } from './canton-url-slugs.mjs';

const LOCALES = /** @type {const} */ (['it', 'en', 'de', 'fr']);
let cantonRoots;

/** Validate a redirect policy and order its locales for the release digest.
 * @param {unknown} value
 * @returns {Partial<Record<(typeof LOCALES)[number], string>>}
 */
export function canonicalJobCanonCantonRoots(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length === 0 || Object.keys(value).some((key) => !LOCALES.includes(key))) {
    throw new Error('Invalid locale scope for job-canon canton-root redirect');
  }
  if (!cantonRoots) {
    const cantonSlugFile = loadCantonUrlSlugs();
    const { resolveCantonSection } = createCantonResolvers({ cantonSlugFile, municipalitiesFile: { cantons: {} } });
    cantonRoots = Object.fromEntries(LOCALES.map((locale) => [
      locale, new Set(Object.keys(cantonSlugFile.cantons).map((code) =>
        `${locale === 'it' ? '' : '/' + locale}/${resolveCantonSection(locale, code)}/`)),
    ]));
  }
  const ordered = {};
  for (const locale of LOCALES) {
    if (!Object.hasOwn(value, locale)) continue;
    const target = value[locale];
    if (!cantonRoots[locale].has(target)) throw new Error('Invalid canonical canton-root redirect target');
    ordered[locale] = target;
  }
  return ordered;
}
