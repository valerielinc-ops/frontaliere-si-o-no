import { isActiveJobSitemapGroupCandidate } from './activeJobSitemapEligibility.ts';
import { compareActiveJobsByStableOrder } from './activeJobOrder.mjs';
import { isFixtureJob } from '../../scripts/lib/fixture-data-filter.mjs';
import { activeJobLivenessExclusionReason } from '../../scripts/lib/active-job-liveness.mjs';
import { dedupeListingInventoryById, normalizeListingIdentityRecord } from '../../scripts/lib/listing-inventory-identity.mjs';
import { ACTIVE_JOB_PAGE_LOCALES, activeJobPathOwnerKey, buildActiveJobPathOwners, localizedActiveJobSlug } from './activeJobPageSelection.ts';
import { isListingInventoryRecord } from './listingInventoryRules.mjs';
import { takesPublicAdminSlug } from './publicAdminPaths.ts';

/**
 * Structural input gate shared with the active detail producer.
 *
 * The active corpus uses `expiredAt` as its lifecycle marker and preserves
 * the legacy boolean `expired` exclusion used by older snapshot producers;
 * crawler miss grace remains active until the assembler retires it. Explicit
 * withdrawn sources, fixtures, and records outside the visible job-board
 * inventory cannot contribute to a published active detail or employer count.
 * @param {unknown} job
 * @returns {'invalid' | 'retired' | 'expired' | 'fixture' | 'not-listing' | null}
 */
export function activeJobDetailInventoryExclusionReason(job) {
  if (!job || typeof job !== 'object' || Array.isArray(job)) return 'invalid';
  const livenessReason = activeJobLivenessExclusionReason(job);
  if (livenessReason !== null) return livenessReason;
  if (job.expired === true) return 'expired';
  if (isFixtureJob(job)) return 'fixture';
  if (!isListingInventoryRecord(job)) return 'not-listing';
  return null;
}

/**
 * @param {unknown} job
 * @returns {boolean}
 */
export function isActiveJobDetailInventoryCandidate(job) {
  return activeJobDetailInventoryExclusionReason(job) === null;
}

/** Select the normalized rows that the active detail renderer can publish. */
export function selectNormalizedActiveJobDetailRows(rows) {
  const candidates = [];
  let fixtureCount = 0;
  for (const row of rows) {
    const exclusion = activeJobDetailInventoryExclusionReason(row);
    if (exclusion === 'fixture') fixtureCount++;
    if (exclusion !== null) continue;
    const normalized = normalizeListingIdentityRecord(row);
    if (normalized.slug && !takesPublicAdminSlug(normalized)) candidates.push(normalized);
  }
  const jobs = dedupeListingInventoryById(candidates.sort(compareActiveJobsByStableOrder));
  return { jobs, fixtureCount };
}

/**
 * Select the single all-canton profile input before any derived field is
 * calculated. A stable posting id contributes once across the national union;
 * thin/otherwise unadvertised detail candidates do not inflate profile facts.
 * Route ownership uses the same normalized row, durable ordering and
 * `(canton, locale, slug)` owner map as jobsSeoPagesPlugin. Thin winners remain
 * in the owner map even though they do not enter profile facts; this prevents
 * an older duplicate from taking over a route that the active renderer has
 * already reserved. A profile record is retained in the national union when
 * it owns at least one locale route; the page renderer applies ownership for
 * the locale currently being rendered.
 *
 * @template {import('../../services/jobBoardInventory.ts').ListingInventoryJob} T
 * @param {readonly T[] | null | undefined} jobs
 * @param {(job: T & { id: string, slug: string }) => string} resolveCanton
 * @returns {(T & { id: string, slug: string })[]}
 */
export function selectEmployerProfileInventory(jobs, resolveCanton) {
  return selectEmployerProfileInventoryWithRouteOwners(jobs, resolveCanton).jobs;
}

/**
 * Select the one active-detail listing winner per stable identity and retain
 * the renderer's `(canton, locale, slug)` route owners. Consumers that derive
 * a locale-specific list can filter this inventory by its route owner without
 * importing the employer profile's separate description floor.
 *
 * @template {import('../../services/jobBoardInventory.ts').ListingInventoryJob} T
 * @param {readonly T[] | null | undefined} jobs
 * @param {(job: T & { id: string, slug: string }) => string} resolveCanton
 * @returns {{ jobs: (T & { id: string, slug: string })[], routeOwners: Map<string, (T & { id: string, slug: string }) | null> }}
 */
export function selectActiveJobDetailInventoryWithRouteOwners(jobs, resolveCanton) {
  const candidates = [];
  for (const job of Array.isArray(jobs) ? jobs : []) {
    if (!isActiveJobDetailInventoryCandidate(job)) continue;
    const normalized = normalizeListingIdentityRecord(job);
    if (!normalized.slug) continue;
    candidates.push(normalized);
  }
  const stableIdWinners = dedupeListingInventoryById(
    candidates.sort(compareActiveJobsByStableOrder),
  );
  const routeOwners = buildActiveJobPathOwners(
    stableIdWinners,
    ACTIVE_JOB_PAGE_LOCALES,
    resolveCanton,
    localizedActiveJobSlug,
  );
  return { jobs: stableIdWinners, routeOwners };
}

/**
 * Select the all-canton, live stable-ID winners and their route-owner map.
 * The route map includes thin winners, while `jobs` contains only source-text
 * eligible candidates that own at least one locale route.
 *
 * @template {import('../../services/jobBoardInventory.ts').ListingInventoryJob} T
 * @param {readonly T[] | null | undefined} jobs
 * @param {(job: T & { id: string, slug: string }) => string} resolveCanton
 * @returns {{ jobs: (T & { id: string, slug: string })[], routeOwners: Map<string, (T & { id: string, slug: string }) | null> }}
 */
export function selectEmployerProfileInventoryWithRouteOwners(jobs, resolveCanton) {
  const { jobs: stableIdWinners, routeOwners } =
    selectActiveJobDetailInventoryWithRouteOwners(jobs, resolveCanton);
  // Match jobsSeoPagesPlugin: stable-ID ownership is decided among active
  // detail/listing candidates before the winner's sitemap-content eligibility
  // is applied. Otherwise an older duplicate with a longer description could
  // keep a profile/card count alive when the actual winning route is thin.
  const groupCandidates = stableIdWinners.filter(isActiveJobSitemapGroupCandidate);
  const jobsWithOwnedLocale = groupCandidates.filter((job) => ACTIVE_JOB_PAGE_LOCALES.some((locale) => (
    isEmployerProfileLocaleRouteOwner(job, locale, resolveCanton, routeOwners)
  )));
  return { jobs: jobsWithOwnedLocale, routeOwners };
}

/**
 * Employer profile caller for the shared active-detail route ownership rule.
 *
 * @template {import('../../services/jobBoardInventory.ts').ListingInventoryJob} T
 * @param {T & { id: string, slug: string }} job
 * @param {'it' | 'en' | 'de' | 'fr'} locale
 * @param {(job: T & { id: string, slug: string }) => string} resolveCanton
 * @param {ReadonlyMap<string, (T & { id: string, slug: string }) | null>} routeOwners
 * @returns {boolean}
 */
export function isEmployerProfileLocaleRouteOwner(job, locale, resolveCanton, routeOwners) {
  return isActiveJobDetailLocaleRouteOwner(job, locale, resolveCanton, routeOwners);
}

/**
 * Match active detail ownership for one locale and the same route tuple used
 * by jobsSeoPagesPlugin.
 *
 * @template {import('../../services/jobBoardInventory.ts').ListingInventoryJob} T
 * @param {T & { id: string, slug: string }} job
 * @param {'it' | 'en' | 'de' | 'fr'} locale
 * @param {(job: T & { id: string, slug: string }) => string} resolveCanton
 * @param {ReadonlyMap<string, (T & { id: string, slug: string }) | null>} routeOwners
 * @returns {boolean}
 */
export function isActiveJobDetailLocaleRouteOwner(job, locale, resolveCanton, routeOwners) {
  return routeOwners.get(activeJobPathOwnerKey(
    resolveCanton(job),
    locale,
    localizedActiveJobSlug(job, locale),
  )) === job;
}
