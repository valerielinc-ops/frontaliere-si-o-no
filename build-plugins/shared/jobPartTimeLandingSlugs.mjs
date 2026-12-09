import cantonSlugFile from '../../data/canton-url-slugs.json' with { type: 'json' };

// The unqualified slugs still resolve as legacy editorial landing aliases.
export const LEGACY_JOB_PART_TIME_LANDING_SLUGS = Object.freeze({
  it: 'lavoro-part-time',
  en: 'part-time-jobs',
  de: 'teilzeit-jobs',
  fr: 'emploi-temps-partiel',
});

/** @typedef {keyof typeof LEGACY_JOB_PART_TIME_LANDING_SLUGS} JobPartTimeLocale */

/**
 * Canonical editorial landing slug for the given canton.
 * @param {JobPartTimeLocale} locale
 * @param {string} [canton]
 */
export function getJobPartTimeLandingSlug(locale, canton = 'TI') {
  const cantonSlugs = cantonSlugFile.cantons[canton] ?? cantonSlugFile.cantons.TI;
  return `${LEGACY_JOB_PART_TIME_LANDING_SLUGS[locale]}-${cantonSlugs[locale]}`;
}

/** @type {JobPartTimeLocale[]} */
const locales = ['it', 'en', 'de', 'fr'];
const partTimeLandingSlugs = new Set([
  ...Object.values(LEGACY_JOB_PART_TIME_LANDING_SLUGS),
  ...Object.keys(cantonSlugFile.cantons).flatMap((canton) =>
    locales.map((locale) => getJobPartTimeLandingSlug(locale, canton))),
]);

/**
 * The router recognises these exact slugs before the job-detail fallback.
 * @param {string} slug
 */
export function isJobPartTimeLandingSlug(slug) {
  return partTimeLandingSlugs.has(slug);
}
