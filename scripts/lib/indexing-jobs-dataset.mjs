/**
 * Google Indexing API — second source of job URLs: the published dataset.
 *
 * ## Why
 *
 * The submitter used to read job URLs ONLY from the live job sitemaps. The job
 * sitemaps are written by the full publish; when that publish fails they stay
 * frozen (from 2026-11-06 every one of them carried the 06-11 build, e.g.
 * sitemap-jobs-zurigo-de.xml `last-modified: Fri, 06 Nov 2026 07:21:05 GMT`)
 * while the offer pages keep going live through the section shard pushes. A
 * page published on 2026-11-12 was therefore in no sitemap and was never
 * notified: Google for Jobs did not see the new offers at all.
 *
 * ## Which file, and why this one
 *
 * The build derives the job-detail pages from `data/jobs.json` and publishes,
 * from the SAME filtered inventory, two files on the data CDN:
 *
 *   - `/data/jobs-it-index.json` (slim index: id, slug, canton, location and
 *     the posting-date fields the sitemap lastmod is computed from);
 *   - `/data/jobs-slug-map.json` (id → slug per locale + canton + source language).
 *
 * They are fetched over HTTP (~6.5 MB + ~4 MB brotli) instead of checking out
 * the dataset: the assembled jobs file is not tracked (the assembler needs the
 * per-crawler slices, 1.4 GB tracked, plus `npm ci`; the indexing job's sparse
 * checkout leaves them out on purpose), and the CDN copy is
 * refreshed by the deploy offload even on the days the final publish fails
 * (2026-11-12: last-modified 18:27Z, sitemaps still at 06-11).
 *
 * ## Contract with the caller
 *
 * - A URL in both sources keeps the sitemap entry, with the later of the two
 *   lastmods (both come from scripts/lib/job-sitemap-lastmod.mjs).
 * - A dataset-only URL is a CANDIDATE, never a fact: the caller live-checks it
 *   with {@link judgeDatasetLive} before spending a request on it.
 * - Any failure here (network, JSON, empty or truncated file) returns
 *   `{ entries: [], error }`: the caller warns and goes on with the sitemaps
 *   alone, exactly the pre-2026-11-12 behaviour.
 *
 * @module scripts/lib/indexing-jobs-dataset
 */
import { readFileSync } from 'node:fs';
import { createCantonResolvers } from '../../build-plugins/shared/cantonResolvers.mjs';
import { CDN_ASSET_ORIGIN } from '../../build-plugins/shared/cdnAssetOffloadRx.mjs';
import { jobSitemapLastmodDay } from './job-sitemap-lastmod.mjs';
import { extractJobPostingNodes } from './jobposting-jsonld.mjs';
import { decodeHtmlText, isJobDetailCandidate, judgeLive } from './indexing-jobs-planner.mjs';

export const DATASET_LOCALES = Object.freeze(['it', 'en', 'de', 'fr']);
export const DATASET_INDEX_URL = `${CDN_ASSET_ORIGIN}/data/jobs-it-index.json`;
export const DATASET_SLUG_MAP_URL = `${CDN_ASSET_ORIGIN}/data/jobs-slug-map.json`;
/**
 * Fewer records than this means a truncated or placeholder file (the corpus
 * holds ~34k active jobs in 2026-11): ignore it rather than plan from it.
 */
export const DATASET_MIN_RECORDS = 1000;
const SITE_ORIGIN = 'https://frontaliereticino.ch';

let defaultResolvers = null;
/** Canton resolvers fed with the same JSON the build uses (data/ is in the indexing job checkout). */
export function loadCantonResolvers() {
  if (defaultResolvers) return defaultResolvers;
  const read = (name) => JSON.parse(readFileSync(new URL(`../../data/${name}`, import.meta.url), 'utf8'));
  defaultResolvers = createCantonResolvers({
    cantonSlugFile: read('canton-url-slugs.json'),
    municipalitiesFile: read('canton-municipalities.json'),
  });
  return defaultResolvers;
}

/**
 * Absolute job-detail URL, the string-target branch of
 * build-plugins/shared/jobDetailPath.ts#buildCanonicalJobDetailPath (pinned by
 * tests/indexing-jobs-dataset.test.ts for every canton and locale).
 */
export function jobDetailUrl(resolvers, locale, cantonCode, slug) {
  const section = resolvers.resolveCantonSection(locale, cantonCode);
  const normalizedSlug = String(slug ?? '').trim().replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
  if (!normalizedSlug) return null;
  const path = [locale === 'it' ? '' : locale, section, normalizedSlug].filter(Boolean).join('/');
  return `${SITE_ORIGIN}/${path}/`;
}

/**
 * Job-detail entries `{loc, lastmod, id}` for every active job and locale.
 * `index` is the slim IT index (dates, canton, location); `slugMap` gives the
 * per-locale slugs. Without a slug map only the IT URL of each job is derived.
 */
function isJobId(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function datasetJobEntries(index, slugMap, { resolvers = loadCantonResolvers(), now = new Date() } = {}) {
  const slugsById = new Map();
  const sourceLangById = new Map();
  for (const rec of Array.isArray(slugMap) ? slugMap : []) {
    if (!rec || typeof rec.id !== 'string') continue;
    if (rec.slugByLocale && typeof rec.slugByLocale === 'object') slugsById.set(rec.id, rec.slugByLocale);
    if (DATASET_LOCALES.includes(rec.sourceLang)) sourceLangById.set(rec.id, rec.sourceLang);
  }
  const out = [];
  const seen = new Set();
  for (const job of Array.isArray(index) ? index : []) {
    // No id, no identity check on the live page: such a URL could only ever be
    // verified as "some active job", so it is not derived at all.
    if (!job || typeof job !== 'object' || !isJobId(job.id)) continue;
    const canton = resolvers.resolveJobCanton({ canton: job.canton, location: job.location });
    const lastmod = jobSitemapLastmodDay(job, now) || null;
    const slugs = slugsById.get(job.id) || { it: job.slug };
    const urls = [];
    for (const locale of DATASET_LOCALES) {
      const slug = locale === 'it' ? slugs.it || job.slug : slugs[locale];
      if (!slug) continue;
      const loc = jobDetailUrl(resolvers, locale, canton, slug);
      if (!loc || seen.has(loc) || !isJobDetailCandidate(loc)) continue;
      seen.add(loc);
      urls.push(loc);
    }
    // The locale URLs of one job share its Italian URL as identity — the
    // hreflang x-default the sitemaps carry — so both sources agree on the
    // grouping the planner uses to notify a job through a single URL.
    const group = urls.find((u) => !/^https:\/\/[^/]+\/(?:en|de|fr)\//.test(u)) || urls[0];
    const sourceLang = sourceLangById.get(job.id) ?? (DATASET_LOCALES.includes(job.sourceLang) ? job.sourceLang : null);
    const company = typeof job.company === 'string' && job.company.trim() ? job.company.trim() : null;
    for (const loc of urls) out.push({
      loc,
      lastmod,
      id: job.id,
      group,
      ...(sourceLang ? { sourceLang } : {}),
      ...(company ? { company } : {}),
    });
  }
  return out;
}

/**
 * Merge the two sources, one entry per URL.
 * @returns {{entries: Array<{loc: string, lastmod: string|null}>, datasetOnly: Map<string, string|null>,
 *   counts: {sitemap: number, dataset: number, datasetOnly: number, both: number}}}
 *   `datasetOnly` maps each URL found only in the dataset to its job id.
 */
export function mergeJobSources(sitemapEntries, datasetEntries) {
  const byUrl = new Map();
  for (const e of sitemapEntries) byUrl.set(e.loc, { loc: e.loc, lastmod: e.lastmod ?? null, ...(e.group ? { group: e.group } : {}) });
  const datasetOnly = new Map();
  const both = new Set();
  for (const e of datasetEntries) {
    const prev = byUrl.get(e.loc);
    if (prev) {
      both.add(e.loc);
      if (e.lastmod && (!prev.lastmod || e.lastmod > prev.lastmod)) prev.lastmod = e.lastmod;
      if (!prev.group && e.group) prev.group = e.group;
      if (e.sourceLang) prev.sourceLang = e.sourceLang;
      if (e.id) prev.id = e.id;
      if (e.company) prev.company = e.company;
      continue;
    }
    byUrl.set(e.loc, {
      loc: e.loc,
      lastmod: e.lastmod ?? null,
      ...(e.group ? { group: e.group } : {}),
      ...(e.sourceLang ? { sourceLang: e.sourceLang } : {}),
      ...(e.id ? { id: e.id } : {}),
      ...(e.company ? { company: e.company } : {}),
    });
    datasetOnly.set(e.loc, e.id ?? null);
  }
  return {
    entries: [...byUrl.values()],
    datasetOnly,
    counts: { sitemap: sitemapEntries.length, dataset: datasetEntries.length, datasetOnly: datasetOnly.size, both: both.size },
  };
}

/**
 * The active-page seed as an object: `undefined` when the page has no seed,
 * `null` when it has one that is not a JSON object (never an active page we
 * can attribute to a job).
 */
export function parseJobSeed(html) {
  const m = /<script\b[^>]*>\s*window\s*\.\s*__JOB_SEED__\s*=\s*([\s\S]*?)<\/script\s*>/i.exec(html);
  if (!m) return undefined;
  try {
    const seed = JSON.parse(m[1].trim().replace(/;\s*$/, ''));
    return seed && typeof seed === 'object' && !Array.isArray(seed) ? seed : null;
  } catch {
    return null;
  }
}

/**
 * href of the first `<link rel=canonical>` of the page, or null. The published
 * HTML is minified and drops the quotes (`<link rel=canonical href="...">`),
 * so the tag is read attribute by attribute, quoted or not.
 */
export function pageCanonicalHref(html) {
  for (const [tag] of String(html).matchAll(/<link\b[^>]*>/gi)) {
    // Whole attribute names, first occurrence wins (as in an HTML parser):
    // `data-rel` / `data-href` are other attributes, and a value that contains
    // ` rel=` is not one.
    const attrs = new Map();
    for (const m of tag.slice(5).matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      const name = m[1].toLowerCase();
      if (!attrs.has(name)) attrs.set(name, decodeHtmlText(m[2] ?? m[3] ?? m[4] ?? ''));
    }
    const rel = attrs.get('rel');
    if (rel && rel.toLowerCase().split(/\s+/).includes('canonical')) return attrs.get('href') ?? null;
  }
  return null;
}

function sameCanonical(a, b) {
  try {
    const norm = (u) => { const x = new URL(u, SITE_ORIGIN); return `${x.origin}${x.pathname.replace(/\/+$/, '')}${x.search}`; };
    return norm(a) === norm(b);
  } catch {
    return false;
  }
}

function jobPostingValidThroughDays(html) {
  return [...html.matchAll(/"validThrough"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
}

/**
 * Live verdict for a URL that only the dataset knows, stricter than
 * judgeLive: the page must be the ACTIVE detail page of this job.
 *   - 404/410 → `not-live`: not published yet (the shard has not been pushed),
 *     re-checked on a later quota day without the 7-day not-job penalty;
 *   - judgeLive's rules (200, JobPosting, no robots noindex), then
 *   - `window.__JOB_SEED__`, which the build injects only into active
 *     job-detail pages: the expired soft-landing and the «Offerta non
 *     verificata» archive stub never carry it (they use
 *     `__EXPIRED_JOB_DATA__`), even when they keep an archived JobPosting;
 *   - the seed's top-level id is exactly this job id; without a non-empty
 *     string id the page cannot be attributed and is never sent;
 *   - no JobPosting `validThrough` in the past.
 * @param {{status: number, html?: string}} res
 * @param {{id?: string|null, now?: Date}} [opts]
 * @returns {'ok'|'not-job'|'not-live'|'transient'}
 */
export function judgeDatasetLive(res, { id = null, now = new Date() } = {}) {
  const page = inspectPublishedJob(res, now);
  if (page.verdict !== 'ok') return page.verdict;
  return isJobId(id) && page.seed.id === id ? 'ok' : 'not-job';
}

/** Read the site's active-detail seed. A retained archive can serve 200,
 * index, and historical JobPosting. Only active pages carry __JOB_SEED__. */
export function inspectPublishedJob(res, now = new Date()) {
  if (res.status === 404 || res.status === 410) return { verdict: 'not-live' };
  const base = judgeLive('URL_UPDATED', res);
  if (base !== 'ok') return { verdict: base };
  const html = res.html || '';
  const seed = parseJobSeed(html);
  if (!isJobId(seed?.id)) return { verdict: 'not-job' };
  // A generated compatibility bridge can seed the destination job. Only the
  // public canonical detail URL may consume an update or enter the live sample.
  if (res.url) {
    const postings = extractJobPostingNodes(html).filter(posting => posting['@type'] === 'JobPosting');
    if (postings.length !== 1 || postings[0].url !== res.url) return { verdict: 'not-job' };
    // Only a self-canonical page is eligible (isActiveJobLocaleSitemapEligible):
    // a page whose canonical points elsewhere is not the page to notify. A page
    // with no canonical link says nothing, and the JobPosting url above already
    // ties it to this URL.
    const canonical = pageCanonicalHref(html);
    if (canonical && !sameCanonical(canonical, res.url)) return { verdict: 'not-job' };
  }
  const nowMs = now.getTime();
  if (jobPostingValidThroughDays(html).some((v) => Number.isFinite(Date.parse(v)) && Date.parse(v) < nowMs)) {
    return { verdict: 'not-job' };
  }
  return { verdict: 'ok', seed };
}

async function fetchJson(url, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { signal: controller.signal, headers: { 'User-Agent': 'frontaliere-indexing-api/2.0 (+https://frontaliereticino.ch)' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch and derive the dataset entries. Never throws.
 * @returns {Promise<{entries: Array<{loc: string, lastmod: string|null, id: string|null}>, jobs: number,
 *   error: string|null, warning?: string|null}>} `warning`: the slug map failed, Italian URLs only.
 */
export async function loadDatasetJobEntries({
  fetchImpl = fetch,
  indexUrl = DATASET_INDEX_URL,
  slugMapUrl = DATASET_SLUG_MAP_URL,
  timeoutMs = 120_000,
  resolvers,
  now = new Date(),
} = {}) {
  let index;
  try {
    index = await fetchJson(indexUrl, fetchImpl, timeoutMs);
  } catch (err) {
    return { entries: [], jobs: 0, error: `${indexUrl}: ${err.message}` };
  }
  if (!Array.isArray(index) || index.length < DATASET_MIN_RECORDS) {
    return { entries: [], jobs: 0, error: `${indexUrl}: ${Array.isArray(index) ? `${index.length} records, below ${DATASET_MIN_RECORDS}` : 'not an array'}` };
  }
  let slugMap = null;
  let warning = null;
  try {
    slugMap = await fetchJson(slugMapUrl, fetchImpl, timeoutMs);
    if (!Array.isArray(slugMap)) throw new Error('not an array');
  } catch (err) {
    slugMap = null;
    warning = `${slugMapUrl}: ${err.message} — Italian URLs only`;
  }
  try {
    const entries = datasetJobEntries(index, slugMap, { ...(resolvers ? { resolvers } : {}), now });
    return { entries, jobs: index.length, error: null, warning };
  } catch (err) {
    return { entries: [], jobs: 0, error: `dataset entries: ${err.message}` };
  }
}
