import { isSlashSeparatedMultiLocation, splitJobLocation } from '../../scripts/lib/job-location-display.mjs';
import { canonicalSwissCityName, swissMunicipalityCantons } from '../../scripts/lib/target-swiss-locations.mjs';
import { normalizeCitySlug } from './cantonResolvers.mjs';
import { hasRecordedJobIdentity } from './jobArchiveEvidence';
import { jobDetailOwnershipRouteClaimsFor } from '../../scripts/lib/published-slug-stability.mjs';
import type { ExpiredJobSlugs } from './expiredSlugVariants';
import type { JobInput } from './jobPostingSchema';

export type ExpiredArchiveRecord = ExpiredJobSlugs & {
  title?: string;
  titleByLocale?: Record<string, unknown>;
  company?: string;
  companyKey?: string;
  addressLocality?: string;
  location?: string;
  canton?: string;
  routeOwnerLocale?: string;
  routeOwnerSlug?: string;
  routeOwnerPath?: string;
  routeOwnerCanton?: string;
  routeOwners?: Array<{ locale: string; slug: string; path: string; canton: string }>;
};

/** Payload shape carried by the archive owner index and exact-route sweep. */
export type ExpiredArchiveRecordWithIdentity = ExpiredArchiveRecord & Partial<JobInput> & {
  id?: string;
  url?: string;
  sourceIdentity?: string;
  currency?: string | null;
  employerAttribution?: 'verified' | 'unverified';
  requirements?: string[] | null;
  requirementsByLocale?: Record<string, string[]> | null;
  baseSalary?: {
    currency?: string | null;
    value?: { minValue?: number | null; maxValue?: number | null; currency?: string | null } | null;
  } | null;
};

export function expiredSlugRank(job: ExpiredJobSlugs, slug: string, locale?: string): number {
  if (job.slug === slug || (locale ? job.slugByLocale?.[locale] === slug : Object.values(job.slugByLocale || {}).includes(slug))) return 2;
  if (Array.isArray(job.routeOwners) && job.routeOwners.some((owner) => (
    owner?.slug === slug && (!locale || owner.locale === locale)
  ))) return 2;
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
  const company = normalizeCitySlug(job.companyKey || job.company || '');
  const beforeCompany = endsWith(leaf, company) ? leaf.slice(0, -(company.length + 1)) : '';
  return [...locations].some((candidate) => endsWith(leaf, candidate) || endsWith(beforeCompany, candidate));
}

/** Exact route-specific evidence for an emitted compatibility mirror. */
export function hasExplicitExpiredRouteOwner(
  job: ExpiredArchiveRecord | undefined, slug: string, locale: string,
): boolean {
  if (!job) return false;
  return jobDetailOwnershipRouteClaimsFor(job, { expired: true }).some((claim) => (
    claim.resolved && claim.routeOwner === true
    && claim.locale === locale && claim.slug === slug
  ));
}

/** Check the actual locale path before either renderer can use the payload. */
export function verifiedExpiredArchiveRoute(
  job: ExpiredArchiveRecord | undefined, slug: string, locale: string, exactOnly = false,
): boolean {
  return Boolean(job && hasRecordedJobIdentity(job)
    && expiredSlugRank(job, slug, locale) >= (exactOnly ? 2 : 1)
    && (archiveLocationMatchesSlug(job, slug) || hasExplicitExpiredRouteOwner(job, slug, locale)));
}
