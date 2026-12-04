/** Identity and scope of the listing inventory, shared by SEO and the SPA. */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { expandCantonGroup } from './cantonList';
import { DEFAULT_CANTON_DISPLAY, slugifyJobPart } from './relatedSearchClusters';
import { isForeignLocation, isListingInventoryRecord } from '../build-plugins/shared/listingInventoryRules.mjs';

export interface ListingInventoryJob {
  id?: unknown;
  slug?: unknown;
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

export function listingInventoryId(job: ListingInventoryJob): string {
  const company = String(job.company || '').trim() || 'Azienda';
  const title = String(job.title || '').trim();
  if (job.id || job.slug) return String(job.id || job.slug);
  // This ID also names a JSON asset: source text may contain slashes, query
  // delimiters or exceed the filesystem's segment limit. Hash only the legacy
  // fallback identity so explicit IDs/slugs and dedup equivalence are retained.
  return `listing-${bytesToHex(sha256(new TextEncoder().encode(`${company}-${title}`)))}`;
}

/** Persist the same route fallback before locale flattening or SPA defaults. */
export function normalizeListingIdentity<T extends ListingInventoryJob>(job: T): T & { id: string; slug: string } {
  const title = String(job.title || '').trim();
  const company = String(job.company || '').trim();
  const location = String(job.location || '').trim() || DEFAULT_CANTON_DISPLAY;
  return {
    ...job,
    // Compute identity before adding a derived slug, preserving dedup semantics.
    id: listingInventoryId(job),
    slug: String(job.slug || '').trim()
      || slugifyJobPart(`${title}-${company}-${location}`)
      || slugifyJobPart(title),
  };
}

export function selectJobBoardInventory<T extends ListingInventoryJob>(jobs: readonly T[], canton: string): T[] {
  const members = new Set(expandCantonGroup(canton));
  const seen = new Set<string>();
  return jobs.filter((job) => {
    if (!isListingInventoryJob(job)) return false;
    if (canton !== '_AGGREGATE_' && !members.has(String(job.canton || ''))) return false;
    const id = listingInventoryId(job);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
