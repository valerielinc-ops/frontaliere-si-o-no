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

/**
 * Active detail-route slugs emitted within one locale's canton section.
 * The canonical localized route is always first. A distinct master-slug
 * compatibility route is present only in EN/DE/FR; the separate Italian
 * master and legacy-TI routes are intentionally handled by their own rules.
 *
 * @param {{ slug?: unknown, slugByLocale?: Record<string, unknown> | null } | null} job
 * @param {string} locale
 * @returns {Array<{kind: 'canonical' | 'master-slug-bridge', slug: string}>}
 */
export function activeJobEmittedRouteSlugsForLocale(job, locale) {
  const canonicalSlug = activeJobPersistedSlugForLocale(job, locale);
  if (!canonicalSlug) return [];
  const routes = [{ kind: 'canonical', slug: canonicalSlug }];
  const bridgeSlug = activeJobMasterSlugBridgeForLocale(job, locale);
  if (bridgeSlug) routes.push({ kind: 'master-slug-bridge', slug: bridgeSlug });
  return routes;
}
