import { isActiveJobSitemapGroupCandidate } from './activeJobSitemapEligibility.ts';
import { compareActiveJobsByStableOrder } from './activeJobOrder.mjs';
import { isFixtureJob } from '../../scripts/lib/fixture-data-filter.mjs';
import { activeJobLivenessExclusionReason } from '../../scripts/lib/active-job-liveness.mjs';
import { dedupeListingInventoryById } from '../../scripts/lib/listing-inventory-identity.mjs';
import { isListingInventoryRecord } from './listingInventoryRules.mjs';

/**
 * Structural input gate shared with the active detail producer.
 *
 * The active corpus uses `expiredAt` as its lifecycle marker; crawler miss
 * grace remains in the active dataset until the assembler retires it. Explicit
 * withdrawn sources, fixtures, and records outside the visible job-board
 * inventory cannot contribute to a published active detail or employer count.
 */
export function activeJobDetailInventoryExclusionReason(job) {
  if (!job || typeof job !== 'object' || Array.isArray(job)) return 'invalid';
  const livenessReason = activeJobLivenessExclusionReason(job);
  if (livenessReason !== null) return livenessReason;
  if (isFixtureJob(job)) return 'fixture';
  if (!isListingInventoryRecord(job)) return 'not-listing';
  return null;
}

export function isActiveJobDetailInventoryCandidate(job) {
  return activeJobDetailInventoryExclusionReason(job) === null;
}

/**
 * Select the single all-canton profile input before any derived field is
 * calculated. A stable posting id contributes once across the national union;
 * thin/otherwise unadvertised detail candidates do not inflate profile facts.
 *
 * @template {Record<string, unknown>} T
 * @param {readonly T[] | null | undefined} jobs
 * @returns {T[]}
 */
export function selectEmployerProfileInventory(jobs) {
  const candidates = [];
  for (const job of Array.isArray(jobs) ? jobs : []) {
    if (!isActiveJobDetailInventoryCandidate(job)) continue;
    if (!isActiveJobSitemapGroupCandidate(job)) continue;
    candidates.push(job);
  }
  return dedupeListingInventoryById(
    candidates.sort(compareActiveJobsByStableOrder),
  );
}
