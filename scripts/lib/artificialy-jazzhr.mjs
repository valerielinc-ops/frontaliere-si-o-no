import { createHash } from 'node:crypto';
import { parseBoardJobDetail, parseBoardListings } from './board-job-parser.mjs';
import {
  createCrawlerFetchReceipt,
  finalizeCrawlerFetchReceipt,
  recordCrawlerFetchReceiptPage,
} from './crawler-fetch-receipt.mjs';
import { extractApplytojobListingCandidates } from './prospector/platform-extractors.mjs';
import { fetchFollowingValidatedRedirectsWithUrl } from './prospector/public-fetch-policy.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { inferArtificialyCanton, isArtificialySwissRelevant } from './artificialy-job-parser.mjs';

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
