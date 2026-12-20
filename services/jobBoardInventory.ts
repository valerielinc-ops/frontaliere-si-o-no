/** Identity and scope of the listing inventory, shared by SEO and the SPA. */
import { expandCantonGroup } from './cantonList';
import { isForeignLocation, isListingInventoryRecord } from '../build-plugins/shared/listingInventoryRules.mjs';
import {
  copyListingIdentityProof,
  DEFAULT_LISTING_LOCATION,
  hasReliableListingIdentity,
  listingInventoryId,
  normalizeListingIdentityRecord,
} from '../scripts/lib/listing-inventory-identity.mjs';

export interface ListingInventoryJob {
  id?: unknown;
  slug?: unknown;
  listingIdentityReliable?: boolean;
  title?: unknown;
  company?: unknown;
  canton?: string | null;
  location?: unknown;
  addressLocality?: unknown;
}

// Foreign-location keywords and the record-level listing predicate live in
// build-plugins/shared/listingInventoryRules.mjs, so raw-node scripts decide
// "is this job listed" exactly as the SPA and the SEO renderer do.
export { isForeignLocation };

/** Listing identity is independent of description/detail indexability. */
export function isListingInventoryJob(value: unknown): value is ListingInventoryJob {
  return isListingInventoryRecord(value);
}

export { listingInventoryId };
export { copyListingIdentityProof };
export { hasReliableListingIdentity };

/** Persist the same route fallback before locale flattening or SPA defaults. */
export function normalizeListingIdentity<T extends ListingInventoryJob>(job: T): T & { id: string; slug: string } {
  return normalizeListingIdentityRecord(job, DEFAULT_LISTING_LOCATION);
}

export function selectJobBoardInventory<T extends ListingInventoryJob>(jobs: readonly T[], canton: string): T[] {
  const members = new Set(expandCantonGroup(canton));
  const seen = new Set<string>();
  return jobs.filter((job) => {
    if (!isListingInventoryJob(job)) return false;
    if (canton !== '_AGGREGATE_' && !members.has(String(job.canton || ''))) return false;
    if (!hasReliableListingIdentity(job)) return true;
    const id = listingInventoryId(job);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
