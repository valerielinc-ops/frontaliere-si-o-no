import { parseJobBoardDetailPath } from '../../scripts/lib/job-board-detail-path-core.mjs';
import { createCantonResolvers } from './cantonResolvers.mjs';

// The unqualified slugs still resolve as legacy editorial landing aliases.
export const LEGACY_JOB_PART_TIME_LANDING_SLUGS = Object.freeze({
  it: 'lavoro-part-time',
  en: 'part-time-jobs',
  de: 'teilzeit-jobs',
  fr: 'emploi-temps-partiel',
});

/** @typedef {keyof typeof LEGACY_JOB_PART_TIME_LANDING_SLUGS} JobPartTimeLocale */

/**
 * Bind the part-time landing contract to the canonical canton registry.
 * The sitemap adapter can load that registry lazily in sparse checkouts.
 * @param {any} cantonSlugFile
 * @param {any} municipalitiesFile
 */
export function createJobPartTimeLandingMatcher(cantonSlugFile, municipalitiesFile) {
  const { cantons } = cantonSlugFile;
  const { resolveCantonFromSection } = createCantonResolvers({
    cantonSlugFile,
    municipalitiesFile,
  });

  /**
   * Canonical editorial landing slug for the given canton.
   * @param {JobPartTimeLocale} locale
   * @param {string} [canton]
   */
  function getJobPartTimeLandingSlug(locale, canton = 'TI') {
    const cantonSlugs = Object.hasOwn(cantons, canton) ? cantons[canton] : cantons.TI;
    return `${LEGACY_JOB_PART_TIME_LANDING_SLUGS[locale]}-${cantonSlugs[locale]}`;
  }

  /** @type {JobPartTimeLocale[]} */
  const locales = ['it', 'en', 'de', 'fr'];
  const partTimeLandingSlugs = new Set([
    ...Object.values(LEGACY_JOB_PART_TIME_LANDING_SLUGS),
    'ricerca-part-time',
    ...Object.keys(cantons).flatMap((canton) =>
      locales.map((locale) => getJobPartTimeLandingSlug(locale, canton))),
  ]);

  /** @param {string} slug */
  function isJobPartTimeLandingSlug(slug) {
    return partTimeLandingSlugs.has(slug);
  }

  /** @param {string} input */
  function isJobBoardPartTimeLandingPath(input) {
    let path;
    try {
      path = new URL(input, 'https://frontaliereticino.ch').pathname;
    } catch {
      return false;
    }
    const route = parseJobBoardDetailPath(path);
    // The router reserves editorial slugs in registered sections, including aliases.
    return route?.tail.length === 1
      && isJobPartTimeLandingSlug(route.tail[0])
      && Boolean(resolveCantonFromSection(route.locale, route.section));
  }

  return { getJobPartTimeLandingSlug, isJobPartTimeLandingSlug, isJobBoardPartTimeLandingPath };
}
