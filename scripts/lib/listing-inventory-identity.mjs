import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { slugifyJobPart } from './job-slug.mjs';

export const DEFAULT_LISTING_LOCATION = 'Ticino';

/**
 * Stable job-board identity before a fallback id/slug has been written.
 *
 * @param {unknown} job
 * @returns {string}
 */
export function listingInventoryId(job) {
  const record = job && typeof job === 'object'
    ? /** @type {Record<string, unknown>} */ (job)
    : null;
  const company = String(record?.company || '').trim() || 'Azienda';
  const title = String(record?.title || '').trim();
  if (record?.id || record?.slug) return String(record.id || record.slug);
  // This ID also names a JSON asset: source text may contain slashes, query
  // delimiters or exceed the filesystem's segment limit. Hash only the legacy
  // fallback identity so explicit IDs/slugs and dedup equivalence are retained.
  return `listing-${bytesToHex(sha256(new TextEncoder().encode(`${company}-${title}`)))}`;
}

/**
 * Persist the stable ID and canonical fallback slug before locale or route
 * ownership checks. This is the lower-level implementation shared by the SPA
 * and Node build scripts so both choose the same route key.
 *
 * @template T
 * @param {T & { id?: unknown, slug?: unknown, title?: unknown, company?: unknown, location?: unknown }} job
 * @param {string} [defaultLocation]
 * @returns {T & { id: string, slug: string }}
 */
export function normalizeListingIdentityRecord(job, defaultLocation = DEFAULT_LISTING_LOCATION) {
  const record = /** @type {Record<string, unknown>} */ (job);
  const title = String(record.title || '').trim();
  const company = String(record.company || '').trim();
  const location = String(record.location || '').trim() || defaultLocation;
  return {
    ...job,
    // Compute before adding a fallback slug so legacy identity remains stable.
    id: listingInventoryId(job),
    slug: String(record.slug || '').trim()
      || slugifyJobPart(`${title}-${company}-${location}`)
      || slugifyJobPart(title),
  };
}

/**
 * Keep the first eligible source row for each stable listing identity.
 *
 * @template T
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
