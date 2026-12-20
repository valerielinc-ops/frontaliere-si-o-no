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

/**
 * Keep the first eligible source row for each stable listing identity.
 *
 * @template {Record<string, unknown>} T
 * @param {readonly T[]} jobs
 * @returns {T[]}
 */
export function dedupeListingInventoryById(jobs) {
  const selected = [];
  const seen = new Set();
  for (const job of Array.isArray(jobs) ? jobs : []) {
    if (!job || typeof job !== 'object' || Array.isArray(job)) continue;
    const id = listingInventoryId(job);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    selected.push(job);
  }
  return selected;
}
