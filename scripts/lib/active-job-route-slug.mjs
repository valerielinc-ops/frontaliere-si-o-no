/**
 * The persisted part of the active renderer's per-locale slug selection.
 * A non-empty localized slug wins; absent, empty, or whitespace-only values
 * use the master's slug in every locale.
 *
 * @param {{ slug?: unknown, slugByLocale?: Record<string, unknown> | null } | null} job
 * @param {string} locale
 * @returns {string}
 */
export function activeJobPersistedSlugForLocale(job, locale) {
  const localized = String(job?.slugByLocale?.[locale] || '').trim();
  if (localized) return localized;
  return String(job?.slug || '').trim();
}

/**
 * The active renderer's non-Italian compatibility route at the master's slug.
 * It is emitted only when a localized page has a distinct current slug.
 *
 * @param {{ slug?: unknown, slugByLocale?: Record<string, unknown> | null } | null} job
 * @param {string} locale
 * @returns {string | null}
 */
export function activeJobMasterSlugBridgeForLocale(job, locale) {
  if (!job || typeof job !== 'object' || Array.isArray(job)
    || !['en', 'de', 'fr'].includes(locale)) return null;
  const masterSlug = String(job.slug || '').trim();
  if (!masterSlug || activeJobPersistedSlugForLocale(job, locale) === masterSlug) return null;
  return masterSlug;
}
