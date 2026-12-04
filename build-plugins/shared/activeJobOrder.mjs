// Durable ordering of the active-job corpus, shared by the SEO renderer
// (`build-plugins/jobsSeoPagesPlugin.ts`) and raw-node scripts
// (`scripts/lib/locale-slug-route-claims.mjs`). Pure and import-free so it
// loads unchanged in both runtimes. The behaviour is the one the plugin always
// had; `tests/active-job-order-parity.test.ts` pins it against the original.

/**
 * Return the stable ordering timestamp used by the active-job corpus.
 *
 * `crawledAt` is a liveness heartbeat: it changes when a crawler sees the
 * same listing again, but it does not change the active page's related-job
 * pool. Using it to order `validJobs` made that pool (and therefore the page
 * reuse input) move on every crawl. `datePosted` and `firstSeenAt` are the
 * durable timestamps that can decide which duplicate route wins without
 * turning a heartbeat into a content change.
 *
 * @param {unknown} job
 * @returns {number}
 */
export function activeJobOrderTimestamp(job) {
  const record = job && typeof job === 'object' ? job : null;
  for (const value of [record?.datePosted, record?.firstSeenAt]) {
    const timestamp = value ? new Date(String(value)).getTime() : 0;
    if (timestamp > 0 && !Number.isNaN(timestamp)) return timestamp;
  }
  return 0;
}

/**
 * @param {unknown} left
 * @param {unknown} right
 * @returns {number}
 */
export function compareActiveJobsByStableOrder(left, right) {
  const leftTimestamp = activeJobOrderTimestamp(left);
  const rightTimestamp = activeJobOrderTimestamp(right);
  if (leftTimestamp !== rightTimestamp) return rightTimestamp - leftTimestamp;
  const leftRecord = left && typeof left === 'object' ? left : null;
  const rightRecord = right && typeof right === 'object' ? right : null;
  return String(leftRecord?.id || leftRecord?.slug || '')
    .localeCompare(String(rightRecord?.id || rightRecord?.slug || ''));
}
