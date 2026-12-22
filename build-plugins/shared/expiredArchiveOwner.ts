import { isSlashSeparatedMultiLocation, splitJobLocation } from '../../scripts/lib/job-location-display.mjs';
import { canonicalSwissCityName, swissMunicipalityCantons } from '../../scripts/lib/target-swiss-locations.mjs';
import { resolveSwissPostalCodeCanton, resolveSwissPostalCodePlace } from '../../scripts/lib/swiss-locality-directory.mjs';
import { introducesOffensiveTerm, jobOffensiveSourceTitle } from '../../scripts/lib/offensive-term-guard.mjs';
import { normalizeCitySlug } from './cantonResolvers.mjs';
import { companyDisplayIdentityKeys } from './companyProfileSlug.mjs';
import { hasRecordedJobIdentity } from './jobArchiveEvidence';
import { jobDetailOwnershipRouteClaimsFor } from '../../scripts/lib/published-slug-stability.mjs';
import type { ExpiredArchiveRouteClaims } from './expiredArchiveRoute';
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
  postalCode?: string;
  sourceIdentity?: string;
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

/** Validate the recorded location, using a slug only to detect contradictory locality evidence. */
export function archiveLocationMatchesSlug(job: ExpiredArchiveRecord, slug: string): boolean {
  if (introducesOffensiveTerm(slug, '', jobOffensiveSourceTitle(job))) return false;
  const raw = job.location || job.addressLocality || '';
  if (!raw || isSlashSeparatedMultiLocation(raw)) return false;
  const location = splitJobLocation(raw, job.canton);
  if (location.conflict) return false;
  const city = location.city.replace(/^\d{4}\s+/, '');
  const cantons = swissMunicipalityCantons(city, { includeOfficialLocalities: true });
  const postalCode = String(job.postalCode ?? '').trim();
  const postalPlace = cantons.length === 0 ? resolveSwissPostalCodePlace(postalCode) : null;
  const tokens = city.split(/\s+/);
  const facilityLocality = cantons.length === 0 && tokens.length > 1 ? tokens.slice(1).join(' ') : '';
  const facilityCantons = facilityLocality
    ? swissMunicipalityCantons(facilityLocality, { includeOfficialLocalities: true })
    : [];
  const sourceNamesPostalCode = /^\d{4}$/.test(postalCode)
    && new RegExp(`(?:^|[-/])${postalCode}(?:[-/]|$)`).test(job.sourceIdentity ?? '');
  const confirmedLocality = cantons.length > 0 ? city
    : postalPlace?.canton === location.canton && sourceNamesPostalCode ? postalPlace.locality
      : location.canton && facilityCantons.includes(location.canton)
        && resolveSwissPostalCodeCanton(postalCode) === location.canton ? facilityLocality : '';
  if (!confirmedLocality || (cantons.length > 0
    && !(location.canton ? cantons.includes(location.canton) : cantons.length === 1))) return false;
  const locality = normalizeCitySlug(canonicalSwissCityName(confirmedLocality));
  if (job.addressLocality) {
    const split = splitJobLocation(job.addressLocality, location.canton);
    if (split.conflict || ![locality, normalizeCitySlug(city)].includes(normalizeCitySlug(canonicalSwissCityName(split.city.replace(/^\d{4}\s+/, ''))))) return false;
  }
  const leaf = slug.replace(/-(?:[0-9a-f]{6,12}|\d{1,5})$/i, '');
  const endsWith = (value: string, suffix: string): boolean => Boolean(suffix) && (value === suffix || value.endsWith(`-${suffix}`));
  const locations = new Set([locality, normalizeCitySlug(city), normalizeCitySlug(raw)]);
  // "Wil SG, St. Gallen" names its canton twice and is reduced to "Wil", while
  // the published leaf ends in "wil-sg": the same place in the same canton.
  if (location.canton) locations.add(normalizeCitySlug(`${city} ${location.canton}`));
  if ([...locations].some((candidate) => endsWith(leaf, candidate))) return true;
  const companySlugs = [
    normalizeCitySlug(job.companyKey || ''),
    normalizeCitySlug(job.company || ''),
    ...companyDisplayIdentityKeys(job.company || ''),
  ];
  let companySuffix = '';
  for (const candidate of companySlugs) {
    if (candidate.length > companySuffix.length && endsWith(leaf, candidate)) companySuffix = candidate;
  }
  const locationLeaf = companySuffix ? leaf.slice(0, -(companySuffix.length + 1)) : leaf;
  if ([...locations].some((candidate) => endsWith(locationLeaf, candidate))) return true;
  // Legacy employer/numeric leaves often contain no locality. A recognizable
  // but different municipality before the employer still makes the claim unsafe.
  const segments = locationLeaf.split('-');
  for (let size = 1; size <= Math.min(4, segments.length); size++) {
    const suffix = segments.slice(-size).join(' ');
    if (swissMunicipalityCantons(suffix, { includeOfficialLocalities: true }).length > 0) return false;
  }
  return true;
}

/**
 * Exact route-specific evidence for an emitted compatibility mirror.
 * `routeClaims`: the job's expired route claims (all, or every claim of
 * `slug`) when the caller already derived them; deriving costs every
 * locale × alias route of the job.
 */
export function hasExplicitExpiredRouteOwner(
  job: ExpiredArchiveRecord | undefined, slug: string, locale: string, routeClaims?: ExpiredArchiveRouteClaims,
): boolean {
  if (!job) return false;
  return (routeClaims ?? jobDetailOwnershipRouteClaimsFor(job, { expired: true })).some((claim) => (
    claim.resolved && claim.routeOwner === true
    && claim.locale === locale && claim.slug === slug
  ));
}

/** Check the actual locale path before either renderer can use the payload. */
export function verifiedExpiredArchiveRoute(
  job: ExpiredArchiveRecord | undefined, slug: string, locale: string, exactOnly = false,
  routeClaims?: ExpiredArchiveRouteClaims,
): boolean {
  return Boolean(job && hasRecordedJobIdentity(job)
    && expiredSlugRank(job, slug, locale) >= (exactOnly ? 2 : 1)
    && (archiveLocationMatchesSlug(job, slug) || hasExplicitExpiredRouteOwner(job, slug, locale, routeClaims)));
}
