import type { Page } from 'playwright/test';
import {
  authoritativeJobSitemapFiles,
  extractJobSitemapCandidates,
  isActiveJobDetailHtml,
} from '../../../scripts/ci/live-job-sitemap.mjs';
import { getLiveWithRetry } from './live-request';
export { extractJobSitemapCandidates, JOB_DETAIL_PATH_RE } from '../../../scripts/ci/live-job-sitemap.mjs';

/**
 * Runtime discovery of currently-active job-detail URLs on the deployed site.
 *
 * Why this exists: live e2e specs used to pin specific job slugs (e.g.
 * `…/senior-manager-reporting…-tether-operations-lugano/`). Job listings
 * expire on a rolling window. An expired job does NOT 404 — it serves a
 * soft-landing page (HTTP 200, SPA bundle present) whose content is wrapped
 * in `<article class="ft-static-article">` with **no `<main>` element**. So
 * specs that `await page.locator('main').waitFor({ state: 'attached' })`
 * silently time-bombed: green until the pinned slug crossed its expiry, then
 * a 30 s timeout with no code change — purely a calendar boundary
 * (incident 2026-06-03, validate-live run 26866011528).
 *
 * Fix: discover the job-detail URL at test time from the live jobs sitemap
 * (which lists only active listings — expired ones are pruned), verifying the
 * static HTML actually carries a `<main>` before committing. Pinned slugs
 * remain only as a last-resort fallback if the sitemap is unreachable.
 */

const LIVE_BASE_URL = (process.env.LIVE_BASE_URL || 'https://frontaliereticino.ch').replace(/\/+$/, '');

const MAX_SITEMAP_CANDIDATES = 40;

// Last-resort fallbacks if the live sitemap is unreachable. These may still
// expire — the sitemap is the durable source. Kept minimal.
const FALLBACK_JOB_DETAILS: ReadonlyArray<string> = [
  '/cerca-lavoro-ticino/meccanico-a-di-produzione-afc-bellinzona-ffs-officine-ferrovie-federali-bellinzona/',
];

// Company links are emitted under the same canton-aware section as their
// source job and use the locale-specific company namespace.
export const COMPANY_HUB_HREF_RE = /\/(?:azienda|company|unternehmen|entreprise)-/i;
export const COMPANY_HUB_LINK_SELECTOR = 'main a[href*="/azienda-"], main a[href*="/company-"], main a[href*="/unternehmen-"], main a[href*="/entreprise-"]';

async function fetchSitemap(page: Page, file: string): Promise<string | null> {
  const response = await getLiveWithRetry(
    page.request.get.bind(page.request),
    `${LIVE_BASE_URL}/${file}`,
    { timeout: 30_000 },
  )
    .catch(() => null);
  if (!response || !response.ok()) return null;
  return response.text();
}

/**
 * Job candidates, the entries the sitemap marks as active jobs first. The
 * continuations (tens of MB each) are read only while the files already read
 * do not mark enough of them.
 */
async function listSitemapJobDetailPaths(page: Page): Promise<string[]> {
  const details = new Set<string>();
  const others = new Set<string>();
  for (const file of authoritativeJobSitemapFiles(await fetchSitemap(page, 'sitemap.xml'))) {
    if (details.size >= MAX_SITEMAP_CANDIDATES) break;
    const xml = await fetchSitemap(page, file);
    if (!xml) continue;
    const found = extractJobSitemapCandidates(xml);
    for (const path of found.details) details.add(path);
    for (const path of found.others) others.add(path);
  }
  return [...new Set([...details, ...others])];
}

/**
 * Returns job-detail paths that respond 200 and emit a `<main>` element in
 * their static HTML (i.e. active listings, not expired soft-landings).
 *
 * @param opts.limit max paths to return (caps how many URLs are probed).
 * @param opts.requireCompanyLink also require a locale/canton-aware company
 *   link in the static HTML. Note: HTML presence does not guarantee the link
 *   is *visible* after hydration — callers that click it must still gate on
 *   `isVisible()` at runtime (some layouts hide the company link).
 */
export async function listActiveJobDetailPaths(
  page: Page,
  opts: { limit?: number; requireCompanyLink?: boolean } = {},
): Promise<string[]> {
  const limit = opts.limit ?? 8;
  // Keep the probe bounded while reserving a slot for every pinned fallback.
  // Otherwise 40 stale sitemap entries would prevent the fallback from being
  // tried at all, even though it is explicitly the last-resort source.
  const sitemapCandidates = await listSitemapJobDetailPaths(page);
  const candidates = [
    ...new Set([
      ...sitemapCandidates.slice(0, MAX_SITEMAP_CANDIDATES),
      ...FALLBACK_JOB_DETAILS,
    ]),
  ];
  const active: string[] = [];
  // Cap probes — the sitemap has thousands of URLs; we only need the first
  // few active ones and must not turn discovery into a slow crawl.
  for (const path of candidates) {
    if (active.length >= limit) break;
    const res = await getLiveWithRetry(
      page.request.get.bind(page.request),
      `${LIVE_BASE_URL}${path}`,
      { maxRedirects: 5, timeout: 15_000 },
    )
      .catch(() => null);
    if (!res || res.status() !== 200) continue;
    const html = await res.text();
    // Expired soft-landings and static hubs can both respond 200. The shared
    // boundary requires the same active JobPosting contract as the build gate.
    if (!isActiveJobDetailHtml(html)) continue;
    if (opts.requireCompanyLink && !COMPANY_HUB_HREF_RE.test(html)) continue;
    active.push(path);
  }
  return active;
}

/**
 * Resolves a single active job-detail path (200 + `<main>` in static HTML).
 * Throws if none can be found.
 */
export async function resolveActiveJobDetailPath(page: Page): Promise<string> {
  const [path] = await listActiveJobDetailPaths(page, { limit: 1 });
  if (!path) {
    throw new Error(
      'No active live job-detail URL found (canton-aware job sitemaps + pinned fallbacks all stale/expired/unreachable).',
    );
  }
  return path;
}
