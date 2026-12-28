/**
 * The address of a search landing is decided once.
 *
 * A cluster groups the same words in any order, and its canonical query used to
 * be the one with the most impressions in the latest Search Console snapshot.
 * One more impression on "logisticien emploi valais" renamed the published
 * /fr/recherche/emploi-logisticien-valais/: the old page left the build with
 * nothing in its place and the publisher gate stopped the whole site
 * (2026-12-28). A cluster that already has an address keeps it; the other word
 * orders stay aliases (orphan-query-aliases.mjs).
 */
import { slugify } from './query-tokenizer.mjs';

export function clusterSignature({ locale, roleTokens, regionTokens }) {
  return `${locale}|${roleTokens.join(',')}|${regionTokens.join(',')}`;
}

/** Signature → address already given to that cluster. */
export function publishedCanonicals(previousClusters) {
  const published = new Map();
  for (const cluster of Array.isArray(previousClusters) ? previousClusters : []) {
    const { locale, roleTokens, regionTokens, canonicalQuery, canonicalSlug } = cluster ?? {};
    if (!locale || !Array.isArray(roleTokens) || !Array.isArray(regionTokens) || !canonicalQuery || !canonicalSlug) continue;
    published.set(clusterSignature({ locale, roleTokens, regionTokens }), { canonicalQuery, canonicalSlug });
  }
  return published;
}

/**
 * @param {{ locale: string, roleTokens: string[], regionTokens: string[], queries: Array<{ query: string }> }} cluster
 *        queries sorted by impressions, most first
 * @param {Map<string, { canonicalQuery: string, canonicalSlug: string }>} published
 */
export function clusterCanonical(cluster, published) {
  const kept = published.get(clusterSignature(cluster));
  if (kept) return kept;
  const canonicalQuery = cluster.queries[0].query;
  return { canonicalQuery, canonicalSlug: slugify(canonicalQuery) };
}
