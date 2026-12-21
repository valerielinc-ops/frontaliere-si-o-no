import { isSlashSeparatedMultiLocation, splitJobLocation } from '../../scripts/lib/job-location-display.mjs';
import { canonicalSwissCityName, swissMunicipalityCantons } from '../../scripts/lib/target-swiss-locations.mjs';
import { normalizeCitySlug } from './cantonResolvers.mjs';
import { companyDisplayIdentityKeys } from './companyProfileSlug.mjs';
import { hasRecordedJobIdentity } from './jobArchiveEvidence';
import type { ExpiredJobSlugs } from './expiredSlugVariants';

export type ExpiredArchiveRecord = ExpiredJobSlugs & {
  title?: string;
  titleByLocale?: Record<string, unknown>;
  company?: string;
  companyKey?: string;
  addressLocality?: string;
  location?: string;
  canton?: string;
};

export function expiredSlugRank(job: ExpiredJobSlugs, slug: string, locale?: string): number {
  if (job.slug === slug || (locale ? job.slugByLocale?.[locale] === slug : Object.values(job.slugByLocale || {}).includes(slug))) return 2;
  const localizedHistory = locale ? [job.previousSlugsByLocale?.[locale]] : Object.values(job.previousSlugsByLocale || {});
  const hasSlug = (slugs: unknown): boolean => Array.isArray(slugs) && slugs.includes(slug);
  return hasSlug(job.previousSlugs) || localizedHistory.some(hasSlug) ? 1 : 0;
}

/** A recorded municipality is evidence only when the slug ends in its city or full location. */
export function archiveLocationMatchesSlug(job: ExpiredArchiveRecord, slug: string): boolean {
  const raw = job.location || job.addressLocality || '';
  if (!raw || isSlashSeparatedMultiLocation(raw)) return false;
  const location = splitJobLocation(raw, job.canton);
  if (location.conflict) return false;
  const city = location.city.replace(/^\d{4}\s+/, '');
  const cantons = swissMunicipalityCantons(city, { includeOfficialLocalities: true });
  if (!(location.canton ? cantons.includes(location.canton) : cantons.length === 1)) return false;
  const locality = normalizeCitySlug(canonicalSwissCityName(city));
  if (job.addressLocality) {
    const split = splitJobLocation(job.addressLocality, location.canton);
    if (split.conflict || normalizeCitySlug(canonicalSwissCityName(split.city.replace(/^\d{4}\s+/, ''))) !== locality) return false;
  }
  const leaf = slug.replace(/-(?:[0-9a-f]{6,12}|\d{1,5})$/i, '');
  const endsWith = (value: string, suffix: string): boolean => Boolean(suffix) && (value === suffix || value.endsWith(`-${suffix}`));
  const locations = new Set([locality, normalizeCitySlug(city), normalizeCitySlug(raw)]);
  if ([...locations].some((candidate) => endsWith(leaf, candidate))) return true;
  const companySlugs = new Set([
    normalizeCitySlug(job.companyKey || ''),
    normalizeCitySlug(job.company || ''),
    ...companyDisplayIdentityKeys(job.company || ''),
  ]);
  for (const companySlug of companySlugs) {
    if (!endsWith(leaf, companySlug)) continue;
    const beforeCompany = leaf.slice(0, -(companySlug.length + 1));
    if ([...locations].some((candidate) => endsWith(beforeCompany, candidate))) return true;
  }
  return false;
}

/** Check the actual locale path before either renderer can use the payload. */
export function verifiedExpiredArchiveRoute(
  job: ExpiredArchiveRecord | undefined, slug: string, locale: string, exactOnly = false,
): boolean {
  return Boolean(job && hasRecordedJobIdentity(job)
    && expiredSlugRank(job, slug, locale) >= (exactOnly ? 2 : 1)
    && archiveLocationMatchesSlug(job, slug));
}
