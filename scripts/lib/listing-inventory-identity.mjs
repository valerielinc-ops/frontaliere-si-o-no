import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { slugifyJobPart } from './job-slug.mjs';

export const DEFAULT_LISTING_LOCATION = 'Ticino';
/** @type {WeakMap<object, boolean>} */
const listingIdentityProof = new WeakMap();

/**
 * Copy the internal identity verdict when a consumer creates a normalized
 * copy. An unrecorded source has no internal verdict to transfer.
 *
 * @template {object} T
 * @param {unknown} source
 * @param {T} target
 * @returns {T}
 */
export function copyListingIdentityProof(source, target) {
  if (!source || typeof source !== 'object') return target;
  const proof = listingIdentityProof.get(source);
  if (typeof proof === 'boolean') listingIdentityProof.set(target, proof);
  return target;
}

function normalizedIdentityPart(value, lowerCase = false) {
  if (typeof value !== 'string') return '';
  const normalized = value.normalize('NFKC').trim().replace(/\s+/g, ' ');
  return lowerCase ? normalized.toLocaleLowerCase() : normalized;
}

/**
 * Whether a record has a stable source identity or a location/source-backed
 * fallback discriminator. Generated IDs on an ambiguous normalized row do not
 * become proof merely because the row now has an `id` and `slug`.
 *
 * @param {unknown} job
 * @returns {boolean}
 */
export function hasReliableListingIdentity(job) {
  const record = job && typeof job === 'object' && !Array.isArray(job)
    ? /** @type {Record<string, unknown>} */ (job)
    : null;
  if (!record) return false;
  const proof = listingIdentityProof.get(record);
  if (typeof proof === 'boolean') return proof;
  if (record.listingIdentityReliable === false) return false;
  if (record.listingIdentityReliable === true) return true;

  const explicitId = normalizedIdentityPart(record.id);
  const explicitSlug = normalizedIdentityPart(record.slug);
  if (explicitId || explicitSlug) return true;

  const location = normalizedIdentityPart(record.location) || normalizedIdentityPart(record.addressLocality);
  const source = normalizedIdentityPart(record.sourceIdentity);
  return Boolean(location || source);
}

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
  const location = normalizedIdentityPart(record?.location, true)
    || normalizedIdentityPart(record?.addressLocality, true);
  const source = normalizedIdentityPart(record?.sourceIdentity);
  const discriminators = [
    ...(location ? [`location:${location}`] : []),
    ...(source ? [`source:${source}`] : []),
  ];
  const fallbackIdentity = discriminators.length > 0
    ? JSON.stringify([company, title, ...discriminators])
    : `${company}-${title}`;
  // The generated ID also names a JSON asset. Hash fallback identity so raw
  // location/URL text cannot become a path segment. Distinct cities or source
  // postings no longer collapse just because company and title are shared.
  return `listing-${bytesToHex(sha256(new TextEncoder().encode(fallbackIdentity)))}`;
}

/**
 * Persist the stable ID and canonical fallback slug before locale or route
 * ownership checks. This is the lower-level implementation shared by the SPA
 * and Node build scripts so both choose the same route key.
 *
 * @template T
 * @param {T & { id?: unknown, slug?: unknown, title?: unknown, company?: unknown, location?: unknown, addressLocality?: unknown }} job
 * @param {string} [defaultLocation]
 * @returns {T & { id: string, slug: string }}
 */
export function normalizeListingIdentityRecord(job, defaultLocation = DEFAULT_LISTING_LOCATION) {
  const record = /** @type {Record<string, unknown>} */ (job);
  const title = String(record.title || '').trim();
  const company = String(record.company || '').trim();
  const location = String(record.location || record.addressLocality || '').trim() || defaultLocation;
  const identityProven = hasReliableListingIdentity(job);
  const normalized = {
    ...job,
    // Compute before adding a fallback slug so legacy identity remains stable.
    id: listingInventoryId(job),
    slug: String(record.slug || '').trim()
      || slugifyJobPart(`${title}-${company}-${location}`)
      || slugifyJobPart(title),
  };
  listingIdentityProof.set(normalized, identityProven);
  return normalized;
}

/**
 * Keep the first eligible source row for each proven stable identity. Rows
 * without an identity discriminator remain candidates until route ownership
 * can resolve or reject their canonical path.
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
    if (!hasReliableListingIdentity(job)) {
      selected.push(job);
      continue;
    }
    const id = listingInventoryId(job);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    selected.push(job);
  }
  return selected;
}
