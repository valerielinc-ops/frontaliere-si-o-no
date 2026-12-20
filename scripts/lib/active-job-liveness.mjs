import { crawlerJobActivity } from './crawler-job-activity.mjs';
import { isRetiredJobPosting } from './retired-job-postings.mjs';
import { dedupeListingInventoryById } from './listing-inventory-identity.mjs';
import { compareActiveJobsByStableOrder } from '../../build-plugins/shared/activeJobOrder.mjs';

/**
 * Return the shared exclusion reason for records that are no longer live.
 * Callers retain their own fixture, listing, locale, and sector eligibility.
 * Crawler grace remains active until the canonical expiredAt marker is set.
 */
export function activeJobLivenessExclusionReason(job) {
  if (!job || typeof job !== 'object' || Array.isArray(job)) return null;
  if (isRetiredJobPosting(job)) return 'retired';
  if (crawlerJobActivity(job) === 'expired') return 'expired';
  return null;
}

/** Liveness-only inventory for aggregators whose local eligibility follows. */
export function selectLiveListingInventory(jobs) {
  const live = (Array.isArray(jobs) ? jobs : [])
    .filter((job) => activeJobLivenessExclusionReason(job) === null)
    .sort(compareActiveJobsByStableOrder);
  return dedupeListingInventoryById(live);
}
