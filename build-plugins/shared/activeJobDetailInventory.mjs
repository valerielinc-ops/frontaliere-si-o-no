import { isActiveJobSitemapGroupCandidate } from './activeJobSitemapEligibility.ts';
import { compareActiveJobsByStableOrder } from './activeJobOrder.mjs';
import { isFixtureJob } from '../../scripts/lib/fixture-data-filter.mjs';
import { activeJobLivenessExclusionReason } from '../../scripts/lib/active-job-liveness.mjs';
import { dedupeListingInventoryById, normalizeListingIdentityRecord } from '../../scripts/lib/listing-inventory-identity.mjs';
import { ACTIVE_JOB_PAGE_LOCALES, activeJobPathOwnerKey, buildActiveJobPathOwners, localizedActiveJobSlug } from './activeJobPageSelection.ts';
import { isListingInventoryRecord } from './listingInventoryRules.mjs';

/**
 * Structural input gate shared with the active detail producer.
 *
 * The active corpus uses `expiredAt` as its lifecycle marker; crawler miss
 * grace remains in the active dataset until the assembler retires it. Explicit
 * withdrawn sources, fixtures, and records outside the visible job-board
 * inventory cannot contribute to a published active detail or employer count.
 * @param {unknown} job
 * @returns {'invalid' | 'retired' | 'expired' | 'fixture' | 'not-listing' | null}
 */
export function activeJobDetailInventoryExclusionReason(job) {
  if (!job || typeof job !== 'object' || Array.isArray(job)) return 'invalid';
  const livenessReason = activeJobLivenessExclusionReason(job);
  if (livenessReason !== null) return livenessReason;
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

/**
 * Select the single all-canton profile input before any derived field is
 * calculated. A stable posting id contributes once across the national union;
 * thin/otherwise unadvertised detail candidates do not inflate profile facts.
 * Route ownership uses the same normalized row, durable ordering and
 * `(canton, locale, slug)` owner map as jobsSeoPagesPlugin. Thin winners remain
 * in the owner map even though they do not enter profile facts; this prevents
 * an older duplicate from taking over a route that the active renderer has
 * already reserved.
 *
 * @template {import('../../services/jobBoardInventory.ts').ListingInventoryJob} T
 * @param {readonly T[] | null | undefined} jobs
 * @param {(job: T & { id: string, slug: string }) => string} resolveCanton
 * @returns {(T & { id: string, slug: string })[]}
 */
export function selectEmployerProfileInventory(jobs, resolveCanton) {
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
  // Match jobsSeoPagesPlugin: stable-ID ownership is decided among active
  // detail/listing candidates before the winner's sitemap-content eligibility
  // is applied. Otherwise an older duplicate with a longer description could
  // keep a profile/card count alive when the actual winning route is thin.
  return stableIdWinners.filter((job) => (
    isActiveJobSitemapGroupCandidate(job)
    && ACTIVE_JOB_PAGE_LOCALES.every((locale) => (
      routeOwners.get(activeJobPathOwnerKey(
        resolveCanton(job),
        locale,
        localizedActiveJobSlug(job, locale),
      )) === job
    ))
  ));
}
