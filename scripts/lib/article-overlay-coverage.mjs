/**
 * Shared article-overlay coverage decisions.
 *
 * The browser and the hydrated-parity probe must make the same choice about
 * whether the recent index is complete enough or the full index is required.
 * Keeping the decision here prevents a green client and a red probe from
 * evaluating different article sets.
 */

/** Counts alone cannot prove that a deleted row did not mask a missing one. */
export async function coversPublishedMembership(membership, bundledIds, recent) {
  if (!membership || !bundledIds || !globalThis.crypto?.subtle) return false;
  const covered = new Set(bundledIds);
  for (const article of recent.articles) covered.add(article.id);
  if (covered.size !== membership.count) return false;
  try {
    const payload = new TextEncoder().encode(JSON.stringify([...covered].sort()));
    const bytes = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', payload));
    const digest = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return digest === membership.sha256;
  } catch {
    return false;
  }
}

/** Match the browser's escalation from the recent window to the full index. */
export function shouldFetchFullArticleIndex({
  bundledCount,
  bundledNewest,
  bundledIds,
  recent,
  publishedCount,
  membership,
  membershipCovered = false,
}) {
  if (membershipCovered) return false;

  const freshInWindow = bundledIds
    ? recent.articles.filter((article) => !bundledIds.has(article.id)).length
    : null;
  const countSaysGap = typeof bundledCount === 'number'
    && bundledCount + (freshInWindow ?? recent.articles.length) < recent.total;
  const dateSaysGap = typeof bundledNewest === 'string'
    && recent.oldest !== null && bundledNewest < recent.oldest;
  const manifestSaysGap = typeof bundledCount === 'number' && publishedCount !== null
    && publishedCount > bundledCount;
  const replacementMayHideGap = typeof bundledCount === 'number'
    && freshInWindow !== null && freshInWindow > 0
    && (publishedCount === null || publishedCount <= bundledCount);

  return (membership !== null && membership !== undefined && bundledIds !== undefined)
    || countSaysGap || dateSaysGap || manifestSaysGap || replacementMayHideGap;
}
