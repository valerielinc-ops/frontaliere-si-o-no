import { isActiveJobSitemapGroupCandidate } from './activeJobSitemapEligibility.ts';
import { isFixtureJob } from '../../scripts/lib/fixture-data-filter.mjs';
import { crawlerJobActivity } from '../../scripts/lib/crawler-job-activity.mjs';
import { isRetiredJobPosting } from '../../scripts/lib/retired-job-postings.mjs';
import { listingInventoryId } from '../../scripts/lib/listing-inventory-identity.mjs';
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
  if (isRetiredJobPosting(job)) return 'retired';
  if (crawlerJobActivity(job) === 'expired') return 'expired';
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
 */
export function selectEmployerProfileInventory(jobs) {
  const selected = [];
  const seenIds = new Set();
  for (const job of jobs || []) {
    if (!isActiveJobDetailInventoryCandidate(job)) continue;
    if (!isActiveJobSitemapGroupCandidate(job)) continue;
    const id = listingInventoryId(job);
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    selected.push(job);
  }
  return selected;
}
