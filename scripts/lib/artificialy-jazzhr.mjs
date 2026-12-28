import { createHash } from 'node:crypto';
import { BOARD_LISTING_FULL_PAGE_SIZE, parseBoardJobDetail, parseBoardListings } from './board-job-parser.mjs';
import {
  createCrawlerFetchReceipt,
  finalizeCrawlerFetchReceipt,
  recordCrawlerFetchReceiptPage,
} from './crawler-fetch-receipt.mjs';
import { extractApplytojobListingCandidates } from './prospector/platform-extractors.mjs';
import { fetchFollowingValidatedRedirectsWithUrl } from './prospector/public-fetch-policy.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { inferArtificialyCanton, isArtificialyCloudflareBlockedPage, isArtificialySwissRelevant } from './artificialy-job-parser.mjs';

const ATS_ORIGIN = 'https://artificialy.applytojob.com';
export const ARTIFICIALY_JAZZHR_LISTING = `${ATS_ORIGIN}/apply/`;

export function artificialyJazzHrPostingId(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.origin !== ATS_ORIGIN || url.username || url.password) return null;
    return /^\/apply\/([A-Za-z0-9_-]{6,64})\/[^/?#]+\/?$/.exec(url.pathname)?.[1] || null;
  } catch {
    return null;
  }
}

export function artificialyJazzHrStableId(postingId) {
  const hash = createHash('sha256').update(postingId).digest('hex').slice(0, 16);
  return `artificialy-jazzhr-${hash}`;
}

/** A single short JazzHR page is proof for this tenant, never for another source. */
export async function fetchArtificialyJazzHrListings({ fetchImpl } = {}) {
  const receipt = createCrawlerFetchReceipt({ companyKey: 'artificialy', seedUrls: [ARTIFICIALY_JAZZHR_LISTING] });
  receipt.listingCompletion = 'incomplete';
  let discovered = 0;
  let listedPostingIds = [];
  let phase = 'listing';
  const read = async (url, validateUrl) => {
    const { response, effectiveUrl } = await fetchFollowingValidatedRedirectsWithUrl(url, {
      fetchImpl,
      validateUrl,
      requestOptions: { signal: AbortSignal.timeout(12_000) },
    });
    recordCrawlerFetchReceiptPage(receipt, { status: response.status, url: effectiveUrl }, url, phase);
    if (response.status !== 200) throw new Error(`HTTP ${response.status} on Artificialy JazzHR ${phase}`);
    return response.text();
  };
  const finish = (items, fetchOutcome, abortKind, fetchDetail = '') => ({
    items,
    discovered,
    listedPostingIds,
    parsed: items.length,
    fetchOutcome,
    abortKind,
    fetchReceipt: finalizeCrawlerFetchReceipt(receipt, { fetchOutcome, fetchDetail }, null, phase),
  });

  try {
    const html = await read(ARTIFICIALY_JAZZHR_LISTING, (url) => {
      if (url !== ARTIFICIALY_JAZZHR_LISTING) throw new Error('Unexpected Artificialy JazzHR listing destination');
    });
    const board = parseBoardListings(html);
    discovered = board.boardListingSourceRowCount || 0;
    const links = extractApplytojobListingCandidates(html, ARTIFICIALY_JAZZHR_LISTING);
    const postingIds = links.map(({ url }) => artificialyJazzHrPostingId(url));
    const boardIds = board.map(({ href }) => artificialyJazzHrPostingId(new URL(href, ARTIFICIALY_JAZZHR_LISTING)));
    if (
      !/<title>\s*Artificialy\s+-\s+Career Page\s*<\/title>/i.test(html)
      || !board.boardListingShortPageProof
      || board.boardListingSkippedMalformedRows !== 0
      || !discovered
      || board.length !== discovered
      || links.length !== discovered
      || postingIds.some((id) => !id || !boardIds.includes(id))
      || new Set(postingIds).size !== discovered
      || new Set(boardIds).size !== discovered
      || /<a\b[^>]*(?:rel=["']next["']|href=["'][^"']*[?&](?:amp;)?page=)/i.test(html)
    ) {
      return finish([], 'selector_miss', 'no-jobs-parsed', 'Artificialy JazzHR tenant listing completeness unproven');
    }
    listedPostingIds = postingIds;
    receipt.listingCompletion = 'complete';
    phase = 'detail';
    const items = [];
    for (const [index, { url }] of links.entries()) {
      const postingId = postingIds[index];
      const detailHtml = await read(url, (destination) => {
        if (artificialyJazzHrPostingId(destination) !== postingId) {
          throw new Error('Unexpected Artificialy JazzHR posting destination');
        }
      });
      const detail = parseBoardJobDetail(detailHtml);
      const locality = detail.location.split(',')[0].trim();
      const item = { ...detail, location: locality, applyUrl: detail.canonicalUrl };
      if (
        artificialyJazzHrPostingId(detail.canonicalUrl) !== postingId
        || !detail.title
        || !locality
        || !isArtificialySwissRelevant(item)
        || !inferArtificialyCanton(item)
        || !meetsSourceBodyFloor(detail.description)
      ) {
        return finish([], 'selector_miss', 'no-jobs-parsed', 'Artificialy JazzHR detail evidence incomplete');
      }
      items.push(item);
    }
    return finish(items, 'ok', null);
  } catch (error) {
    return finish([], 'connection_error', 'connection-level-fetch', error.message);
  }
}

/** Only direct terminal status on an absent, uniquely owned posting can retire it. */
export async function confirmArtificialyJazzHrRetirements(priorJobs, crawl, { fetchImpl } = {}) {
  if (crawl.fetchReceipt?.listingCompletion !== 'complete' || !crawl.listedPostingIds?.length) return [];
  const listed = new Set(crawl.listedPostingIds);
  if (listed.size !== crawl.listedPostingIds.length || [...listed].some((id) => !/^[A-Za-z0-9_-]{6,64}$/.test(id))) return [];
  const priorCounts = new Map();
  const ownerIdCounts = new Map();
  for (const job of priorJobs) {
    const postingId = artificialyJazzHrPostingId(job.url);
    if (postingId) priorCounts.set(postingId, (priorCounts.get(postingId) || 0) + 1);
    ownerIdCounts.set(job.id, (ownerIdCounts.get(job.id) || 0) + 1);
  }

  const candidates = priorJobs.filter((job) => {
    const postingId = artificialyJazzHrPostingId(job.url);
    return postingId && !listed.has(postingId) && priorCounts.get(postingId) === 1
      && ownerIdCounts.get(job.id) === 1 && job.companyKey === 'artificialy'
      && job.id === artificialyJazzHrStableId(postingId) && job.slug
      && !/[?#]/.test(job.url) && new URL(job.url).href === job.url;
  });
  // A larger historical drop than the tenant's single-page proof warrants a review.
  if (candidates.length >= BOARD_LISTING_FULL_PAGE_SIZE) return [];
  const proof = [];
  for (const job of candidates) {
    const postingId = artificialyJazzHrPostingId(job.url);
    try {
      const { response } = await fetchFollowingValidatedRedirectsWithUrl(job.url, {
        fetchImpl,
        maxRedirects: 0,
        validateUrl: (url) => {
          if (url !== job.url) throw new Error('Unexpected Artificialy JazzHR retirement destination');
        },
        requestOptions: { signal: AbortSignal.timeout(12_000) },
      });
      if (response.status !== 404 && response.status !== 410) {
        await response.body?.cancel?.();
        continue;
      }
      const html = await response.text();
      const detail = parseBoardJobDetail(html);
      if (response.headers?.get('cf-mitigated') === 'challenge' || isArtificialyCloudflareBlockedPage(html)
        || (detail.canonicalUrl && artificialyJazzHrPostingId(detail.canonicalUrl) !== postingId)
        || (detail.title && meetsSourceBodyFloor(detail.description))) continue;
      proof.push({ definitive: true, job, reason: `jazzhr-exact-http-${response.status}`, status: response.status });
    } catch {
      // A transport or identity failure leaves the prior row active.
    }
  }
  return proof;
}
