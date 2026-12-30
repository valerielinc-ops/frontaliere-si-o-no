/**
 * Boundary for live job discovery: a URL-set sitemap's canonical `<loc>`
 * entries are the probe candidates; hreflang alternates are metadata for
 * their page, not additional jobs to request.
 *
 * Keep this selection in the CI live-gate namespace so the e2e probes and
 * future live checks share the same primary-vs-alternate choice without
 * changing the generic crawler's union used by IndexNow and snapshots.
 */
import { parseSitemapXml } from '../lib/sitemap-crawl.mjs';
import { htmlHasActiveJobPosting } from '../lib/active-jobposting-coverage.mjs';
import { JOB_BOARD_DETAIL_PATH_RE } from '../lib/job-board-detail-path.mjs';
import { isAuthoritativeJobSitemapShardFilename } from '../lib/sitemap-shard.mjs';

const LIVE_BASE_URL = (process.env.LIVE_BASE_URL || 'https://frontaliereticino.ch').replace(/\/+$/, '');

// A job-detail path is a single slug segment under any locale's canton-aware
// job root. Hubs share that shape but are not listings — exclude them below.
export const JOB_DETAIL_PATH_RE = JOB_BOARD_DETAIL_PATH_RE;
const NON_DETAIL_EXACT_SLUG_RE = /^(?:tutti|all|alle|tous|aziende|companies|unternehmen|entreprises|settori|sectors|branchen|secteurs|categoria|category|kategorie|categorie|ricerca|recherche|search|suche|(?:pagina|page|seite)-\d+)$/i;

function livePathFromUrl(value, baseUrl = LIVE_BASE_URL) {
  let parsed;
  let base;
  try {
    parsed = new URL(value, `${baseUrl}/`);
    base = new URL(`${baseUrl}/`);
  } catch {
    return null;
  }
  if (parsed.hostname.toLowerCase() !== base.hostname.toLowerCase()) return null;
  return parsed.pathname.endsWith('/') ? parsed.pathname : `${parsed.pathname}/`;
}

/** First file of the active job family; the continuations are in the index. */
const JOB_SITEMAP_PRIMARY = 'sitemap-jobs.xml';

/**
 * Files that together list every active job: the primary one, then the
 * numbered continuations named by the sitemap index. The full build writes the
 * hubs first, so with enough of them the primary file holds hardly any job
 * (288 of 38,000 on 2026-12-30) and the rest is in the continuations.
 */
export function authoritativeJobSitemapFiles(indexXml, baseUrl = LIVE_BASE_URL) {
  let referenced = [];
  try {
    const host = new URL(`${baseUrl}/`).hostname;
    referenced = parseSitemapXml(indexXml, { baseUrl, host }).referencedSitemaps;
  } catch {
    // An unreadable index still leaves the primary file.
  }
  const continuations = referenced
    .map((url) => new URL(url).pathname.slice(1))
    .filter((file) => isAuthoritativeJobSitemapShardFilename(file));
  return [JOB_SITEMAP_PRIMARY, ...[...new Set(continuations)].sort()];
}

/**
 * `jobsSeoPagesPlugin` reserves the priority 0.6 + lastmod pair for active job
 * details: hubs, searches and company pages can share the priority, but they
 * carry no listing date.
 */
export function isJobDetailSitemapEntry({ lastmod, priority } = {}) {
  return typeof lastmod === 'string' && lastmod.trim() !== '' && priority === '0.6';
}

function detailPathsFromSitemapXml(xml, baseUrl) {
  const details = new Set();
  for (const [, block] of String(xml || '').matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
    const field = (tag) => new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`, 'i').exec(block)?.[1];
    if (!isJobDetailSitemapEntry({ lastmod: field('lastmod'), priority: field('priority') })) continue;
    const path = livePathFromUrl(field('loc'), baseUrl);
    if (path) details.add(path);
  }
  return details;
}

/**
 * Canonical job candidates of a URL-set sitemap: `details` are the entries the
 * producer marks as active jobs, `others` share the path shape without the mark.
 *
 * `urls` intentionally remains a primary-plus-hreflang union for the generic
 * crawler. This live-gate consumer selects `primaryUrls`, otherwise every
 * localized alternate becomes another HTTP probe and can be mistaken for a
 * second job. Prefix-shaped slugs are left to the HTML JobPosting contract:
 * a real job slug may itself begin with `company-` or `azienda-`.
 */
export function extractJobSitemapCandidates(xml, baseUrl = LIVE_BASE_URL) {
  let parsed;
  try {
    const host = new URL(`${baseUrl}/`).hostname;
    parsed = parseSitemapXml(xml, { baseUrl, host });
  } catch {
    return { details: [], others: [] };
  }

  const marked = detailPathsFromSitemapXml(xml, baseUrl);
  const details = new Set();
  const others = new Set();
  for (const url of parsed.primaryUrls) {
    const path = livePathFromUrl(url, baseUrl);
    const slug = path?.split('/').filter(Boolean).at(-1) || '';
    if (!path || !JOB_DETAIL_PATH_RE.test(path) || NON_DETAIL_EXACT_SLUG_RE.test(slug)) continue;
    (marked.has(path) ? details : others).add(path);
  }
  return { details: [...details], others: [...others] };
}

/** The live probe accepts only a rendered active listing, not a static hub. */
export function isActiveJobDetailHtml(html) {
  return /<main[\s>]/i.test(String(html || '')) && htmlHasActiveJobPosting(html);
}
