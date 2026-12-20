import { crawlerJobActivity } from './crawler-job-activity-core.mjs';
import { isRetiredJobPosting } from './retired-job-postings.mjs';
import {
  dedupeListingInventoryById,
  hasReliableListingIdentity,
  listingInventoryId,
} from './listing-inventory-identity.mjs';
import { compareActiveJobsByStableOrder } from '../../build-plugins/shared/activeJobOrder.mjs';

/**
 * Return the shared exclusion reason for records that are no longer live.
 * Callers retain their own fixture, listing, locale, and sector eligibility.
 * Crawler grace remains active until the canonical expiredAt marker is set.
 * @param {unknown} job
 * @returns {'retired' | 'expired' | null}
 */
export function activeJobLivenessExclusionReason(job) {
  if (!job || typeof job !== 'object' || Array.isArray(job)) return null;
  if (isRetiredJobPosting(job)) return 'retired';
  if (job.expired === true) return 'expired';
  if (crawlerJobActivity(job) === 'expired') return 'expired';
  return null;
}

/**
 * Liveness-only inventory for aggregators whose local eligibility follows.
 * Stable IDs choose the same durable winner across the complete input before
 * callers apply locale, canton, title, or city filters.
 *
 * @template T
 * @param {readonly T[]} jobs
 * @returns {T[]}
 */
export function selectLiveListingInventory(jobs) {
  const live = (Array.isArray(jobs) ? jobs : [])
    .filter((job) => activeJobLivenessExclusionReason(job) === null)
    .sort(compareActiveJobsByStableOrder);
  return dedupeListingInventoryById(live);
}

/**
 * Select the same live, stable-ID winners while retaining source order among
 * distinct listings. Newsletter ranking uses source order to break ties after
 * its own subscriber, popularity, and freshness scores.
 *
 * @template T
 * @param {readonly T[]} jobs
 * @returns {T[]}
 */
export function selectLiveListingInventoryInSourceOrder(jobs) {
  const live = (Array.isArray(jobs) ? jobs : [])
    .filter((job) => activeJobLivenessExclusionReason(job) === null);
  const winners = dedupeListingInventoryById([...live].sort(compareActiveJobsByStableOrder));
  const winnerById = new Map(
    winners
      .filter(hasReliableListingIdentity)
      .map((job) => [listingInventoryId(job), job]),
  );
  const ambiguousWinners = new Set(winners.filter((job) => !hasReliableListingIdentity(job)));
  const emittedIds = new Set();
  return live.filter((job) => {
    if (!hasReliableListingIdentity(job)) return ambiguousWinners.has(job);
    const id = listingInventoryId(job);
    if (winnerById.get(id) !== job || emittedIds.has(id)) return false;
    emittedIds.add(id);
    return true;
  });
}
