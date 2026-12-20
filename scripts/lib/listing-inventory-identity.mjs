import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

/** Stable job-board identity before a fallback id/slug has been written. */
export function listingInventoryId(job) {
  const company = String(job?.company || '').trim() || 'Azienda';
  const title = String(job?.title || '').trim();
  if (job?.id || job?.slug) return String(job.id || job.slug);
  // This ID also names a JSON asset: source text may contain slashes, query
  // delimiters or exceed the filesystem's segment limit. Hash only the legacy
  // fallback identity so explicit IDs/slugs and dedup equivalence are retained.
  return `listing-${bytesToHex(sha256(new TextEncoder().encode(`${company}-${title}`)))}`;
}
