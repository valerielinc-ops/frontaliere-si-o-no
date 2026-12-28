#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
/**
 * Dedicated Fust crawler runner.
 *
 * Fust is a national household-electronics retailer (subsidiary of the Coop
 * Group) with stores throughout all of Switzerland, so this crawler collects
 * Fust jobs CH-wide across all 26 cantons (Cathedral). It uses the same
 * Prospective.ch JobBooster platform as Coop (Career Center 1000103).
 *
 * This script:
 *   1. Fetches the Prospective.ch JSON API server-side filtered to the Fust
 *      subsidiary alone (attribute 70 = company, filter id 1114045 — see
 *      "Company filter" below), no canton facet, paginating through the full
 *      national result set.
 *   2. Client-side company-text check as a defensive second layer only (the
 *      server-side filter above is what actually keeps other Coop-group
 *      subsidiaries out — see #5975).
 *   3. Drops any Fust job whose canton label doesn't resolve to a Swiss
 *      canton (CH-only gate — foreign/unresolved postings are dropped, never
 *      inheriting a fixed canton fallback).
 *   4. Declares those verified pages as adapter seedDetailUrls.
 *   5. Runs the base crawler to fetch JSON-LD JobPosting data from each page.
 *   6. Re-tags discovered jobs with companyKey "fust".
 *   7. Translates missing locales and validates coverage.
 *
 * Attribute 30 provides discovery metadata only. The final published canton
 * and locality remain those parsed from the authoritative detail JobPosting.
 *
 * Detail pages live at jobs.fust.ch and contain the authoritative JSON-LD
 * JobPosting payload used for description and work location.
 */
import { sourcePostingDateCandidatesFields } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { execFileSync } from 'node:child_process';
import { createRequestPacer } from './lib/cloudflare-challenge.mjs';
import { resolveProspectorFetch } from './lib/prospector/public-fetch-policy.mjs';
import { exitCrawlerOnError, slugify } from './lib/crawler-template.mjs';
import { truncateSlugAtWordBoundary } from './lib/slug-truncate.mjs';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import {
  snapshotJobSlugs,
  computeCrawlDiff,
  printCrawlChangeSummary,
  writeCrawlChangeSummaryToGH,
  setCrawlerStartTime,
  getCrawlerElapsedMs,
} from './jobs-url-helper.mjs';
import {
  writeJobsCrawlerSlice,
  writeJobsCrawlerSliceVerified,
  writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard,
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import {
  runDedicatedBaseCrawler,
  translateMissingJobLocales,
  validateDedicatedLocaleCoverage,
  replaceActiveSlug,
  detectLang,
  normalize,
  normalizeKey,
} from './lib/dedicated-crawler-common.mjs';
import { assertJsonListShape } from './lib/assert-json-list-shape.mjs';
import {
  inferAnyCanton,
  isKnownSwissMunicipality,
  isTargetSwissLocation,
} from './lib/target-swiss-locations.mjs';
import { SWISS_CANTONS } from './lib/crawler-location-config.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
import { archiveRemovedJobsToSlice } from './lib/expired-jobs-archive.mjs';
import {
  collapseRepublishedCoopVacancies,
  createRepublishedCollapseForSliceWrite,
  applyCoopSourceDetailToJob,
  parseCoopDetailHtml,
  extractCoopFamilyWorkplace,
  normalizeCoopFamilyWorkplace,
  validateCoopDescription,
} from './lib/coop-job-parser.mjs';
import { detailDropSummaryFields } from './lib/crawler-detail-drop.mjs';
import { preferLocationEncodedCanton } from './lib/job-location-display.mjs';
import { readAttr, scanMarkupStartTags } from './lib/html-attr.mjs';
import {
  DETAIL_REVISION_FIELD,
  buildRevisionStamp,
  detailCodeRevision,
  formatReusePlan,
  listingRevision,
  planDetailFetches,
  resolveRefreshDays,
} from './lib/detail-reuse.mjs';

/* ── Constants ─────────────────────────────────────────────── */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ADAPTERS_DIR = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters');

const FUST_KEY = 'fust';
const fustSummaryCounts = { detailDrop: null };
// Per-crawler-scoped scratch path — matches what runDedicatedBaseCrawler
// defaults to internally for a single-key run, so this script's own
// pre/post-crawl reads see the shared engine's actual output instead of the
// gitignored, CI-absent, cross-process-racy shared data/jobs.json (bug class
// of #3775/#3768).
const DATA_JOBS = crawlerScratchPathFor(FUST_KEY);
const FUST_SUMMARY_SLICE = path.resolve(ROOT, 'data', 'jobs-crawler-summaries', 'by-crawler', `${FUST_KEY}.json`);
const FUST_SUMMARY_SLICE_REL = path.relative(ROOT, FUST_SUMMARY_SLICE).split(path.sep).join('/');
const FUST_COMPANY_NAME = 'Fust';
const FUST_SLUG_MAX_LENGTH = 90;

/**
 * Prospective.ch API — same medium as Coop (1000103), shared by Fust, Jumbo,
 * Interdiscount and other Coop-group subsidiaries.
 *
 * CH-wide fetch: no canton facet (`f=30:{cantonId}`), so the API returns every
 * Fust job across all 26 cantons. Company scoping IS server-side, via the
 * `f=70:{FUST_COMPANY_FILTER_ID}` attribute filter (mirrors the pattern in
 * jumbo-job-parser.mjs / interdiscount-job-parser.mjs) — the medium's
 * `/attributes` endpoint lists attribute 70 ("Azienda") value 1114045 as
 * "Fust". Before #5975 this query had NO company filter at all: it fetched
 * every subsidiary unfiltered and relied on a client-side substring check
 * against `attributes['70'][0]`, which does not reliably identify the true
 * per-job employer on this shared multi-brand medium — 78% of the resulting
 * fust.json entries turned out to belong to Jumbo/Interdiscount/Coop/etc.
 * Verified live: `f=70:1114045` returns exactly the Fust subsidiary's jobs,
 * all tagged `company: "Fust"`.
 *
 *   https://ohws.prospective.ch/public/v1/medium/1000103/jobs?lang=it&offset=0&limit=500&f=70:1114045
 *
 * Per-job canton comes from attribute 30, a localized source canton label
 * resolved across all 26 cantons by isTargetSwissLocation/inferAnyCanton.
 */
const API_BASE = 'https://ohws.prospective.ch/public/v1/medium/1000103';
const API_LIMIT = 500; // max jobs per request
// Operational safety ceiling for a malformed source total. This is not a
// regional pagination cap: values above it fail loudly before any truncation.
const MAX_SOURCE_TOTAL = 100_000;
const MAX_SOURCE_PAGES = Math.ceil(MAX_SOURCE_TOTAL / API_LIMIT);
// Attribute 70 ("Azienda") value id for "Fust" on medium 1000103 (Coop Group
// career center) — confirmed against /public/v1/medium/1000103/attributes.
const FUST_COMPANY_FILTER_ID = '1114045';

const UA =
  process.env.JOBS_CRAWLER_USER_AGENT ||
  'Mozilla/5.0 (compatible; FrontaliereSwissBot/1.0; +https://frontaliereticino.ch/)';

const FUST_DETAIL_HOST = 'jobs.fust.ch';
const FUST_DETAIL_CONCURRENCY = 8;
const FUST_DETAIL_FETCH_ATTEMPTS = 2;

function classifyFustHttpStatus(status) {
  if (!Number.isInteger(status) || status < 100 || status > 599) return 'unavailable';
  const statusClass = Math.floor(status / 100);
  if (statusClass === 1) return '1xx';
  if (statusClass === 2) return '2xx';
  if (statusClass === 3) return '3xx';
  if (statusClass === 4) return '4xx';
  if (statusClass === 5) return '5xx';
  return 'other';
}

function classifyFustFinalHost(responseUrl) {
  if (typeof responseUrl !== 'string' || !responseUrl) return 'unavailable';
  try {
    const url = new URL(responseUrl);
    return url.protocol === 'https:'
      && !url.username
      && !url.password
      && url.hostname.toLowerCase() === FUST_DETAIL_HOST
      ? 'expected'
      : 'non-target';
  } catch {
    return 'unavailable';
  }
}

function classifyFustMime(headers) {
  let contentType;
  try {
    contentType = headers?.get?.('content-type');
  } catch {
    return 'unavailable';
  }
  if (typeof contentType !== 'string' || !contentType.trim()) return 'unavailable';
  const mediaType = contentType.split(';', 1)[0].trim().toLowerCase();
  return mediaType === 'text/html' || mediaType === 'application/xhtml+xml'
    ? 'html'
    : 'non-html';
}

/** @typedef {{ fetchImpl?: typeof globalThis.fetch, enrichDetails?: boolean }} FustDiscoveryOptions */
/** @typedef {{ workplace: string, canton: string }} FustCantonFallback */
/**
 * @typedef {Object} FustSeedMeta
 * @property {string} location
 * @property {string} canton
 * @property {string} title
 * @property {string} sourceId
 * @property {string} [company]
 * @property {string} [contract]
 * @property {string} [postedDate]
 */
/**
 * @typedef {Object} FustDiscoveryResult
 * @property {string[]} urls
 * @property {Record<string, FustSeedMeta>} seedMetaByUrl
 * @property {Record<string, {modifiedAt: string, contentHash: string}>} revisionByUrl
 * @property {number} apiTotal
 * @property {number} droppedNonCh
 * @property {number} droppedMalformedUrl
 * @property {number} droppedDuplicateIdentity
 * @property {number} workplaceCount
 * @property {FustCantonFallback[]} unknownCantonFallbacks
 * @property {FustDetailRecordDiagnostic[]} detailDiagnostics
 */
/** @typedef {'1xx'|'2xx'|'3xx'|'4xx'|'5xx'|'other'|'unavailable'} FustHttpStatusClass */
/** @typedef {{ attempt: number, httpStatusCode: number|null, httpStatusClass: FustHttpStatusClass, finalHostClass: 'expected'|'non-target'|'unavailable', mimeClass: 'html'|'non-html'|'unavailable', transportClass: 'response'|'timeout'|'network_error', parseClass: 'found'|'miss'|'not_attempted', outcome: string }} FustDetailAttempt */
/** @typedef {{ record: number, metadataOutcome: 'resolved'|'not_enriched'|'canton_resolution_failure', attempts: FustDetailAttempt[] }} FustDetailRecordDiagnostic */
/**
 * @typedef {Object} FustCrawlDiff
 * @property {object[]} newJobs
 * @property {object[]} updatedJobs
 * @property {object[]} removedJobs
 * @property {object[]} [unchangedJobs]
 * @property {number} unchangedCount
 */
/**
 * @typedef {Object} FustPublishSummary
 * @property {string} key
 * @property {string} label
 * @property {string} generatedAt
 * @property {number} total
 * @property {number} newCount
 * @property {number} updatedCount
 * @property {number} removedCount
 * @property {number} unchangedCount
 * @property {number} durationMs
 * @property {number} avgDurationMs
 * @property {number[]} durationHistory
 * @property {object[]} newJobs
 * @property {object[]} updatedJobs
 * @property {object[]} removedJobs
 * @property {object[]} unchangedJobs
 */
/**
 * @typedef {Object} FustPublishPlan
 * @property {object[]} sliceJobs
 * @property {FustCrawlDiff} crawlDiff
 * @property {FustPublishSummary} summary
 */
/** @typedef {void | Promise<void>} FustMaybePromise */
/**
 * @typedef {Object} FustPublishOptions
 * @property {boolean} [authoritativeEmpty]
 * @property {object[]} [priorJobs]
 * @property {(key: string, jobs: object[], options: {skipShrinkGuard: boolean}) => FustMaybePromise} [writeSlice]
 * @property {(key: string, jobs: object[], options: {isTargetJob: (job: object) => boolean}) => FustMaybePromise} [writeVerified]
 * @property {(jobs: object[], key: string) => number | Promise<number>} [archive]
 * @property {(summary: FustPublishSummary) => FustMaybePromise} [writeSummary]
 * @property {() => FustMaybePromise} [assemble]
 */
/**
 * @typedef {FustPublishOptions & {
 *   readSummary?: () => object | null | Promise<object | null>,
 *   writeScratch?: (discovery: FustDiscoveryResult, priorJobs: object[]) => object[],
 *   durationMs?: number,
 *   generatedAt?: string,
 * }} FustEmptyPublishOptions
 */

/* ── Matchers ──────────────────────────────────────────────── */
// A present `company` field is authoritative (it comes from the scraped
// JSON-LD detail page, i.e. the real employer): a job whose company text
// names another Coop-group subsidiary is NOT Fust even if its companyKey was
// mistakenly stamped 'fust' upstream (#5975 — companyKey alone used to be
// sufficient here, which is exactly how 259 Jumbo/Interdiscount/Coop jobs
// ended up counted as Fust). companyKey is only trusted as a fallback when
// company is missing.
export function isFustJob(job) {
  const company = normalize(job?.company || '');
  if (company) return company.includes('fust');
  const key = normalizeKey(job?.companyKey || '');
  return key === FUST_KEY || key.includes('fust');
}

/**
 * Resolve a Prospective.ch attribute-30 canton label to a 2-letter Swiss
 * canton code across all 26 cantons.
 * Returns '' (never a fixed canton default) when the label doesn't resolve to a Swiss
 * canton — the caller uses that to drop foreign/unresolved postings.
 */
function normalizeCantonCode(raw = '', fallback = '') {
  const label = String(raw || '').trim();
  if (!label) return fallback || '';
  return isTargetSwissLocation(label, { includeBorderProximity: false })
    ? inferAnyCanton(label) || fallback || ''
    : '';
}

function cantonLabel(canton = '') {
  return canton || '';
}

function buildSeedMetaFromApiJob(job, fallbackCanton = '') {
  const attr30 = String(job?.attributes?.['30']?.[0] || '').trim();
  const apiCity = String(job?.location || job?.place || job?.city || job?.address?.city || '').trim();
  // Attribute 30 is the source's geographic facet. Validate the source text
  // before inferring the canton so a border place cannot become Swiss merely
  // because inferAnyCanton knows the nearby canton.
  const sourceLocation = attr30 || apiCity;
  const attrCanton = normalizeCantonCode(sourceLocation, fallbackCanton);
  const location = apiCity || attr30 || cantonLabel(attrCanton || fallbackCanton);
  const canton = preferLocationEncodedCanton(location, attrCanton || fallbackCanton)
    || attrCanton
    || fallbackCanton;
  const company = String(job?.attributes?.['70']?.[0] || job?.company || '').trim();
  const contract = String(job?.attributes?.['40']?.[0] || '').trim();
  return {
    location,
    canton: canton || fallbackCanton,
    title: String(job?.title || '').trim(),
    sourceId: String(job?.id || '').trim(),
    ...(company ? { company } : {}),
    ...(contract ? { contract } : {}),
    ...sourcePostingDateCandidatesFields([job?.date, job?.datePosted]),
  };
}

const normalizeFustWorkplace = normalizeCoopFamilyWorkplace;

/**
 * Prospective's JSON-LD always stamps Fust's Oberbüren headquarters as the
 * job location. The visible detail page carries the real workplace in the
 * `job_arbeitsort` analytics field (and in a localized workplace section).
 * The reader lives in `coop-job-parser.mjs` because detail enrichment
 * (`applyCoopSourceDetailToJob`) must read the same field: it used to let the
 * JSON-LD head office overwrite the workplace found here.
 */
export function extractFustWorkplaceFromHtml(html = '') {
  return extractCoopFamilyWorkplace(html);
}

/**
 * Resolve the canton from the verified detail-page workplace, never from the
 * pre-detail API region. `inferAnyCanton` handles unambiguous municipalities;
 * BFS entries stored as "<name> (XX)" need each canton as a hint. Exactly one
 * workplace match is authoritative. When several municipalities share the
 * name, the API canton may disambiguate only if the workplace helper validates
 * that exact pair; otherwise publishing would invent geography.
 *
 * @param {string} [workplace]
 * @param {string} [apiCanton]
 * @param {{onUnknownFallback?: (fallback: FustCantonFallback) => void}} [options]
 * @returns {string}
 */
export function deriveFustWorkplaceCanton(workplace = '', apiCanton = '', options = {}) {
  const location = normalizeFustWorkplace(workplace);
  const direct = inferAnyCanton(location);
  if (direct) {
    // `inferAnyCanton()` can resolve a trailing two-letter token (for
    // example, `Milan, TI`). Remove that token before the Swiss-location
    // predicate so a canton code cannot turn a foreign city into a match.
    const locationWithoutCantonCode = location
      .replace(new RegExp(`(?:,\\s*|\\s+)${direct}$`, 'i'), '')
      .trim();
    if (isTargetSwissLocation(locationWithoutCantonCode, { includeBorderProximity: false })) {
      return direct;
    }
    throw new Error(`Fust workplace canton invariant failed: "${location || '(empty)'}" is not resolvable to a Swiss municipality.`);
  }

  const hinted = Object.keys(SWISS_CANTONS)
    .filter((canton) => isKnownSwissMunicipality(location, canton));
  const normalizedApiCanton = String(apiCanton || '').trim().toUpperCase();
  let resolvedCanton = '';
  if (hinted.length === 1) resolvedCanton = hinted[0];
  if (hinted.length > 1 && hinted.includes(normalizedApiCanton)) resolvedCanton = normalizedApiCanton;
  if (hinted.length === 0 && SWISS_CANTONS[normalizedApiCanton]) {
    options.onUnknownFallback?.({ workplace: location, canton: normalizedApiCanton });
    resolvedCanton = normalizedApiCanton;
  }

  const reason = hinted.length > 1
    ? `ambiguous across ${hinted.join(', ')}`
    : 'not resolvable to a Swiss municipality';
  if (!resolvedCanton) {
    throw new Error(`Fust workplace canton invariant failed: "${location || '(empty)'}" is ${reason}.`);
  }
  const cantonName = SWISS_CANTONS[resolvedCanton]?.names?.[0] || resolvedCanton;
  if (!isTargetSwissLocation(`${location}, ${cantonName}`, { includeBorderProximity: false })) {
    throw new Error(`Fust workplace canton invariant failed: "${location || '(empty)'}" is not resolvable to a Swiss municipality.`);
  }
  return resolvedCanton;
}

function canonicalizeFustDetailUrl(rawUrl = '') {
  try {
    const url = new URL(String(rawUrl || '').trim());
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== FUST_DETAIL_HOST) return '';
    if (url.search || url.hash || url.username || url.password || url.port) return '';
    const pathname = url.pathname.replace(/\/+$/, '');
    if (!/^\/(?:offene-stellen|postes-vacants|posti-vacanti)\//i.test(pathname)) return '';
    const canonicalUrl = `https://${FUST_DETAIL_HOST}${pathname}`;
    return extractStableJobId(canonicalUrl).startsWith('uuid:') ? canonicalUrl : '';
  } catch {
    return '';
  }
}

export function isCanonicalFustDetailUrl(rawUrl = '') {
  return Boolean(canonicalizeFustDetailUrl(rawUrl));
}

// Both the discovery and Undici detail refresh share the same host queue.
export function createFustPacedFetch(fetchImpl = resolveProspectorFetch()) {
  const hosts = new Map();
  return async (url, options) => {
    const host = new URL(url).hostname;
    if (!hosts.has(host)) {
      hosts.set(host, { queue: Promise.resolve(), stopped: false, pacer: createRequestPacer({ maxRequests: Infinity }) });
    }
    const state = hosts.get(host);
    const request = state.queue.then(async () => {
      const rateLimitError = () => Object.assign(new Error(`Fust HTTP 429: requests to ${host} stopped for this run`), {
        code: 'FUST_HOST_RATE_LIMITED',
      });
      if (state.stopped) throw rateLimitError();
      await state.pacer.take();
      options?.signal?.throwIfAborted();
      const response = await fetchImpl(url, { redirect: 'error', ...options });
      if (response.status === 429) {
        state.stopped = true;
        await response.body?.cancel().catch(() => {});
        throw rateLimitError();
      }
      return response;
    });
    state.queue = request.catch(() => {});
    return request;
  };
}

function verifiedFustDetail(html, expectedUrl, responseUrl) {
  if (canonicalizeFustDetailUrl(responseUrl) !== expectedUrl) return null;
  const canonicals = scanMarkupStartTags(html, 'link').filter(({ raw }) =>
    readAttr(raw, 'rel').toLowerCase().split(/\s+/).includes('canonical'));
  if (canonicals.length !== 1
    || canonicalizeFustDetailUrl(readAttr(canonicals[0].raw, 'href')) !== expectedUrl) return null;
  const parsed = parseCoopDetailHtml(html);
  if (!parsed || (parsed.jsonLd.url && canonicalizeFustDetailUrl(parsed.jsonLd.url) !== expectedUrl)) return null;
  return { html, parsed, responseUrl: expectedUrl };
}

async function fetchFustWorkplace(rawUrl, { fetchImpl, timeoutMs, requireExactDetail = false }) {
  const attempts = [];
  for (let attempt = 1; attempt <= FUST_DETAIL_FETCH_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    let timer;
    let timedOut = false;
    const facts = {
      httpStatusCode: null,
      httpStatusClass: 'unavailable',
      finalHostClass: 'unavailable',
      mimeClass: 'unavailable',
    };
    const requestPromise = (async () => {
      const res = await fetchImpl(rawUrl, {
        signal: controller.signal,
        headers: { Accept: 'text/html', 'User-Agent': UA },
      });
      facts.httpStatusCode = Number.isInteger(res?.status) && res.status >= 100 && res.status <= 599
        ? res.status
        : null;
      facts.httpStatusClass = classifyFustHttpStatus(res?.status);
      facts.finalHostClass = classifyFustFinalHost(res?.url);
      facts.mimeClass = classifyFustMime(res?.headers);

      if (facts.httpStatusClass !== '2xx') {
        return { workplace: '', parseClass: 'not_attempted', outcome: 'http_status' };
      }
      if (facts.finalHostClass !== 'expected') {
        return {
          workplace: '',
          parseClass: 'not_attempted',
          outcome: facts.finalHostClass === 'non-target'
            ? 'final_host_non_target'
            : 'final_host_unavailable',
        };
      }
      if (facts.mimeClass !== 'html') {
        return {
          workplace: '',
          parseClass: 'not_attempted',
          outcome: facts.mimeClass === 'non-html' ? 'mime_non_html' : 'mime_unavailable',
        };
      }

      const html = await res.text();
      const detail = requireExactDetail ? verifiedFustDetail(html, rawUrl, res.url) : null;
      const workplace = !requireExactDetail || detail ? extractFustWorkplaceFromHtml(html) : '';
      return {
        workplace,
        detail,
        parseClass: workplace ? 'found' : 'miss',
        outcome: workplace ? 'workplace_found' : 'parse_miss',
      };
    })();
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new Error('fust-detail-timeout'));
      }, timeoutMs);
    });

    try {
      const result = await Promise.race([requestPromise, timeoutPromise]);
      const diagnostic = {
        attempt,
        ...facts,
        transportClass: 'response',
        parseClass: result.parseClass,
        outcome: result.outcome,
      };
      attempts.push(diagnostic);
      if (result.workplace) return { workplace: result.workplace, detail: result.detail, attempts };
    } catch (error) {
      if (error?.code === 'FUST_HOST_RATE_LIMITED') throw error;
      // Keep transport diagnostics categorical; raw network errors can include
      // source URLs or response data and must never reach crawler logs.
      attempts.push({
        attempt,
        ...facts,
        transportClass: timedOut ? 'timeout' : 'network_error',
        parseClass: 'not_attempted',
        outcome: timedOut ? 'timeout' : 'network_error',
      });
    } finally {
      clearTimeout(timer);
    }
  }
  return { workplace: '', attempts };
}

function summarizeFustDetailDiagnostics(records) {
  const attemptOutcomes = {};
  const metadataOutcomes = {};
  for (const record of records) {
    metadataOutcomes[record.metadataOutcome] = (metadataOutcomes[record.metadataOutcome] || 0) + 1;
    for (const attempt of record.attempts) {
      attemptOutcomes[attempt.outcome] = (attemptOutcomes[attempt.outcome] || 0) + 1;
    }
  }
  return { recordCount: records.length, records, attemptOutcomes, metadataOutcomes };
}

async function enrichFustSeedMetadata(urls, seedMetaByUrl, options) {
  const { fetchImpl, timeoutMs, pageCache } = options;
  const concurrency = Math.max(1, Math.min(
    FUST_DETAIL_CONCURRENCY,
    Number(process.env.JOBS_FUST_DETAIL_CONCURRENCY) || FUST_DETAIL_CONCURRENCY
  ));
  let cursor = 0;
  let enriched = 0;
  const unknownCantonFallbacks = [];
  const detailDiagnostics = new Array(urls.length);

  async function worker() {
    while (cursor < urls.length) {
      const index = cursor;
      cursor += 1;
      const url = urls[index];
      const fetched = await fetchFustWorkplace(url, { fetchImpl, timeoutMs, requireExactDetail: Boolean(pageCache) });
      detailDiagnostics[index] = {
        record: index + 1,
        metadataOutcome: 'not_enriched',
        attempts: fetched.attempts,
      };
      if (!fetched.workplace) continue;
      let canton;
      try {
        canton = deriveFustWorkplaceCanton(fetched.workplace, seedMetaByUrl[url]?.canton, {
          onUnknownFallback: (fallback) => unknownCantonFallbacks.push(fallback),
        });
      } catch {
        detailDiagnostics[index].metadataOutcome = 'canton_resolution_failure';
        continue;
      }
      seedMetaByUrl[url].location = fetched.workplace;
      seedMetaByUrl[url].canton = canton;
      if (pageCache) pageCache.set(url, fetched.detail);
      enriched += 1;
      detailDiagnostics[index].metadataOutcome = 'resolved';
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, () => worker()));
  return { enriched, unknownCantonFallbacks, detailDiagnostics };
}

/* ── API Discovery ─────────────────────────────────────────── */
/**
 * Fetch Fust job detail URLs from the Prospective.ch JSON API CH-wide.
 *
 * Uses a single UNFILTERED query (no canton facet) paginated over the full
 * national result set. Keeps only the Fust subsidiary (company attribute 70 =
 * "Fust"), and drops any Fust posting whose canton label doesn't resolve to a
 * Swiss canton (CH-only gate — never uses a fixed canton fallback).
 *
 * @param {FustDiscoveryOptions} [options]
 * @returns {Promise<FustDiscoveryResult>}
 */
export async function fetchFustJobUrls(options = {}) {
  /** @type {Set<string>} */
  const allUrls = new Set();
  /** @type {Record<string, Record<string, string>>} */
  const seedMetaByUrl = {};
  const revisionByUrl = {};
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 12000;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const enrichDetails = options.enrichDetails !== false;

  /** Canton distribution for logging (2-letter code → count). */
  const cantonCounts = {};
  let apiTotal = null;
  let fetched = 0;
  let fustFound = 0;
  let droppedNonCh = 0;
  let droppedMalformedUrl = 0;
  let droppedDuplicateIdentity = 0;
  const sourceListingKeys = new Set();
  const stableIds = new Set();
  let paginationComplete = false;

  for (let page = 0; page < MAX_SOURCE_PAGES; page += 1) {
    const offset = page * API_LIMIT;
    const params = new URLSearchParams({
      lang: 'it',
      offset: String(offset),
      limit: String(API_LIMIT),
    });
    // Company filter: Fust (server-side — see FUST_COMPANY_FILTER_ID above).
    params.append('f', `70:${FUST_COMPANY_FILTER_ID}`);
    const apiUrl = `${API_BASE}/jobs?${params}`;
    console.log(`🔍 Fetching Coop Group feed CH-wide page ${page + 1} (offset ${offset})…`);

    let jobs;
    const controller = new AbortController();
    // AbortSignal is advisory: a custom fetch implementation can ignore it and
    // leave the await pending until Node exits naturally. Reject the operation
    // as well, so an unfinished discovery cannot be recorded as a clean exit.
    let rejectTimeout;
    const timeoutError = new Error(`Fust API request timed out at offset ${offset} after ${timeoutMs}ms.`);
    timeoutError.name = 'TimeoutError';
    const timeoutPromise = new Promise((_, reject) => {
      rejectTimeout = reject;
    });
    const timer = setTimeout(() => {
      controller.abort();
      rejectTimeout(timeoutError);
    }, timeoutMs);

    try {
      const data = await Promise.race([
        (async () => {
          const res = await fetchImpl(apiUrl, {
            signal: controller.signal,
            headers: { Accept: 'application/json', 'User-Agent': UA },
          });
          if (!res.ok) {
            throw new Error(`Fust discovery failed at offset ${offset}: API returned HTTP ${res.status}.`);
          }
          return res.json();
        })(),
        timeoutPromise,
      ]);
      jobs = assertJsonListShape(data, { key: 'jobs', source: 'fust', lang: `offset:${offset}` });
      if (!Number.isSafeInteger(data?.total) || data.total < 0) {
        throw new Error(`Fust discovery invariant failed: API response at offset ${offset} did not expose a non-negative safe integer total.`);
      }
      if (data.total > MAX_SOURCE_TOTAL) {
        throw new Error(`Fust discovery invariant failed: API total ${data.total} exceeds the operational safety ceiling ${MAX_SOURCE_TOTAL}; refusing truncated pagination.`);
      }
      if (apiTotal === null) apiTotal = data.total;
      if (data.total !== apiTotal) {
        throw new Error(`Fust discovery invariant failed: API total changed from ${apiTotal} to ${data.total} at offset ${offset}.`);
      }
    } catch (err) {
      if (/Fust discovery invariant failed/.test(String(err?.message || err))) throw err;
      if (err?.name === 'TimeoutError') throw err;
      throw new Error(`Fust discovery failed at offset ${offset}: ${err?.message || err}`, { cause: err });
    } finally {
      clearTimeout(timer);
    }

    if (jobs.length === 0) {
      if (apiTotal !== null && sourceListingKeys.size === apiTotal) {
        paginationComplete = true;
        break;
      }
      throw new Error(`Fust discovery incomplete: fetched ${sourceListingKeys.size}/${apiTotal ?? '?' } API jobs; the source ended before its declared total.`);
    }

    let pageNew = 0;

    for (const job of jobs) {
      const sourceListingKey = String(
        job?.id
        ?? job?.hk_id
        ?? job?.viewkey
        ?? job?.links?.directlink
        ?? ''
      ).trim();
      if (!sourceListingKey) {
        throw new Error(`Fust discovery invariant failed: API row on page ${page + 1} has no stable source identity.`);
      }
      if (sourceListingKeys.has(sourceListingKey)) {
        droppedDuplicateIdentity += 1;
        throw new Error(`Fust discovery incomplete: page ${page + 1} repeated source identity "${sourceListingKey}"; unique progress stopped at ${sourceListingKeys.size}/${apiTotal ?? '?'}.`);
      }
      sourceListingKeys.add(sourceListingKey);
      pageNew += 1;
      const company = normalize(job?.attributes?.['70']?.[0] || job?.company || '');
      if (!company.includes('fust')) continue; // keep only the Fust subsidiary
      fustFound++;

      const directLink = canonicalizeFustDetailUrl(job?.links?.directlink || '');
      if (!directLink) {
        droppedMalformedUrl += 1;
        continue;
      }
      const stableId = extractStableJobId(directLink);
      if (stableIds.has(stableId)) {
        droppedDuplicateIdentity += 1;
        continue;
      }
      if (allUrls.has(directLink)) continue;

      const meta = buildSeedMetaFromApiJob(job);
      // CH-only gate: drop foreign/unresolved postings whose label doesn't
      // resolve to a Swiss canton (never uses a fixed canton fallback).
      if (!meta.canton) { droppedNonCh += 1; continue; }

      allUrls.add(directLink);
      stableIds.add(stableId);
      seedMetaByUrl[directLink] = meta;
      const revision = listingRevision(job);
      if (revision) revisionByUrl[directLink] = revision;
    }

    fetched = sourceListingKeys.size;
    if (pageNew === 0) {
      throw new Error(`Fust discovery incomplete: page ${page + 1} added no unique source records.`);
    }
    if (apiTotal !== null && fetched > apiTotal) {
      throw new Error(`Fust discovery invariant failed: unique source records ${fetched} exceed API total ${apiTotal}.`);
    }

    console.log(`  📦 page ${page + 1}: ${jobs.length} rows / ${pageNew} unique records (cumulative ${fetched}${apiTotal !== null ? `/${apiTotal}` : ''})`);

    // Drained the full result set.
    if (apiTotal !== null && fetched === apiTotal) {
      paginationComplete = true;
      break;
    }
    if (jobs.length < API_LIMIT) {
      throw new Error(`Fust discovery incomplete: fetched ${fetched}/${apiTotal ?? '?'} API jobs; a short page arrived before the declared total.`);
    }
  }

  if (!paginationComplete) {
    throw new Error(
      `Fust discovery incomplete: reached the pagination safety ceiling `
      + `MAX_SOURCE_PAGES=${MAX_SOURCE_PAGES} without reading the declared source total.`
    );
  }

  // A partial listing must never become an authoritative destructive snapshot.
  if (apiTotal === null) {
    throw new Error('Fust discovery invariant failed: API response did not expose a numeric total.');
  }
  if (fetched < apiTotal) {
    throw new Error(`Fust discovery incomplete: fetched ${fetched}/${apiTotal} API jobs.`);
  }
  // droppedNonCh is a normal, expected outcome (a job whose label doesn't
  // resolve to a Swiss canton is dropped, never given a fixed canton fallback) — it must
  // NOT gate a hard failure the same way droppedMalformedUrl/
  // droppedDuplicateIdentity do (those indicate real parser/feed drift), so
  // it's folded into the accounted total instead of compared to zero.
  if (
    allUrls.size + droppedNonCh !== apiTotal
    || fustFound !== apiTotal
    || droppedMalformedUrl > 0
    || droppedDuplicateIdentity > 0
  ) {
    throw new Error(
      `Fust discovery invariant failed: API=${apiTotal}, matched=${fustFound}, canonical=${allUrls.size}, non-CH=${droppedNonCh}, malformed=${droppedMalformedUrl}, duplicate identity=${droppedDuplicateIdentity}.`
    );
  }

  const urls = [...allUrls];
  let workplaceCount = 0;
  let unknownCantonFallbacks = [];
  let detailDiagnostics = [];
  if (enrichDetails && urls.length > 0) {
    ({ enriched: workplaceCount, unknownCantonFallbacks, detailDiagnostics } = await enrichFustSeedMetadata(
      urls,
      seedMetaByUrl,
      { fetchImpl, timeoutMs },
    ));
    console.log(`[fust-detail-diagnostics] ${JSON.stringify(summarizeFustDetailDiagnostics(detailDiagnostics))}`);
    if (workplaceCount !== urls.length) {
      throw new Error(`Fust workplace invariant failed: enriched ${workplaceCount}/${urls.length} canonical details.`);
    }
  }
  for (const url of urls) {
    const canton = seedMetaByUrl[url]?.canton;
    if (canton) cantonCounts[canton] = (cantonCounts[canton] || 0) + 1;
  }

  console.log(`\n📋 Fust API Discovery Summary (CH-wide):`);
  console.log(`  API total: ${apiTotal ?? '?'} · Fust matched: ${fustFound} · dropped non-CH/unresolved: ${droppedNonCh} · dropped malformed/off-host URLs: ${droppedMalformedUrl} · duplicate identities: ${droppedDuplicateIdentity} · unique detail URLs: ${allUrls.size}`);
  if (enrichDetails) {
    console.log(`  Real workplace metadata: ${workplaceCount}/${urls.length} detail pages (canton derived from workplace)`);
    if (unknownCantonFallbacks.length > 0) {
      const fallbackCantonCounts = {};
      for (const { canton } of unknownCantonFallbacks) {
        fallbackCantonCounts[canton] = (fallbackCantonCounts[canton] || 0) + 1;
      }
      console.log(`  ⚠️ Unknown-place API canton fallback: ${unknownCantonFallbacks.length} records · canton counts: ${Object.entries(fallbackCantonCounts).map(([canton, count]) => `${canton}=${count}`).join(', ')}`);
    }
  }
  const sortedCantons = Object.entries(cantonCounts).sort((a, b) => b[1] - a[1]);
  console.log(`  Cantons seen (${sortedCantons.length}): ${sortedCantons.map(([c, n]) => `${c}=${n}`).join(', ')}`);
  console.log(`✅ Total unique Fust detail URLs discovered: ${allUrls.size}\n`);
  return {
    urls,
    seedMetaByUrl,
    revisionByUrl,
    apiTotal,
    droppedNonCh,
    droppedMalformedUrl,
    droppedDuplicateIdentity,
    workplaceCount,
    unknownCantonFallbacks,
    detailDiagnostics,
  };
}

const FUST_DETAIL_CODE_FILES = [
  fileURLToPath(import.meta.url),
  path.join(__dirname, 'lib', 'coop-job-parser.mjs'),
  path.join(__dirname, 'lib', 'source-body-floor.mjs'),
  path.join(__dirname, 'lib', 'shared-jobs-crawler.mjs'),
  path.join(__dirname, 'lib', 'dedicated-crawler-common.mjs'),
  path.join(__dirname, 'lib', 'detail-reuse.mjs'),
];

export async function prepareFustDetailSnapshot(discovery, priorJobs, {
  fetchImpl,
  codeRevision = detailCodeRevision(FUST_DETAIL_CODE_FILES),
  fetchedAt = new Date().toISOString(),
  refreshDays = resolveRefreshDays({ envName: 'JOBS_FUST_DETAIL_REFRESH_DAYS' }),
  timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 12000,
} = {}) {
  const priorByUrl = new Map();
  const duplicateUrls = new Set();
  for (const job of priorJobs) {
    if (priorByUrl.has(job.url)) duplicateUrls.add(job.url);
    priorByUrl.set(job.url, job);
  }
  const eligible = [...priorByUrl.values()].filter((job) => (
    !duplicateUrls.has(job.url) && job.companyKey === FUST_KEY
    && canonicalizeFustDetailUrl(job.url) === job.url && Object.hasOwn(SWISS_CANTONS, job.canton)
    && validateCoopDescription(job.description || '', 0).ok
  ));
  const observedAtMs = Date.parse(fetchedAt);
  const plan = planDetailFetches({
    urls: discovery.urls,
    revisionByUrl: discovery.revisionByUrl,
    previousJobs: eligible,
    codeRevision,
    nowMs: observedAtMs,
    refreshDays,
    storedBody: (description) => description,
  });
  console.log(formatReusePlan('Fust', plan, { refreshDays, codeRevision }));
  const reusedJobs = new Map();
  const seedMetaByUrl = structuredClone(discovery.seedMetaByUrl);
  for (const url of plan.reuseUrls) {
    const prior = priorByUrl.get(url);
    const priorCrawledAtMs = Date.parse(prior.crawledAt);
    const advanced = Number.isFinite(observedAtMs)
      && !(priorCrawledAtMs >= observedAtMs);
    // The complete listing confirms liveness without refreshing the detail.
    reusedJobs.set(url, advanced ? { ...prior, crawledAt: fetchedAt } : prior);
    Object.assign(seedMetaByUrl[url], { canton: prior.canton, location: prior.location });
  }
  const pageCache = new Map();
  const toRead = [...plan.fetchReasons.keys()];
  const details = await enrichFustSeedMetadata(toRead, seedMetaByUrl, { fetchImpl, timeoutMs, pageCache });
  console.log(`[fust-detail-diagnostics] ${JSON.stringify(summarizeFustDetailDiagnostics(details.detailDiagnostics))}`);
  if (pageCache.size !== toRead.length) {
    throw new Error(`Fust workplace invariant failed: enriched ${pageCache.size}/${toRead.length} canonical details.`);
  }
  return { discovery: { ...discovery, seedMetaByUrl }, pageCache, reusedJobs, codeRevision, fetchedAt };
}

/* ── Adapter ───────────────────────────────────────────────── */
export function buildFustAdapterConfig(
  baseAdapter,
  seedDetailUrls,
  seedMetaByUrl = {},
  updatedAt = new Date().toISOString(),
) {
  const adapter = {
    ...(baseAdapter || {}),
    seedDetailUrls,
    seedMetaByUrl,
    updatedAt,
  };
  // The Prospective feed already proves that every canonical UUID is a Fust
  // vacancy detail. Keeping the same URLs as generic seeds makes non-DE/IT
  // routes pass through the listing heuristic before the explicit detail path.
  delete adapter.seedUrls;
  return adapter;
}

export function assertFustAdapterParity(adapter, seedDetailUrls, seedMetaByUrl = {}) {
  if (!isDeepStrictEqual(adapter?.seedDetailUrls, seedDetailUrls)) {
    throw new Error('Fust adapter parity failed: seedDetailUrls differ from the authoritative feed.');
  }
  if (!isDeepStrictEqual(adapter?.seedMetaByUrl, seedMetaByUrl)) {
    throw new Error('Fust adapter parity failed: seedMetaByUrl differs from the authoritative feed.');
  }
  if (Object.hasOwn(adapter || {}, 'seedUrls')) {
    throw new Error('Fust adapter parity failed: generic seedUrls must stay disabled.');
  }
  return true;
}

export function ensureAdapterSeedUrls(
  seedUrls,
  seedMetaByUrl = {},
  adapterPath = path.join(ADAPTERS_DIR, `${FUST_KEY}.json`),
  updatedAt = new Date().toISOString(),
) {
  const baseAdapter = fs.existsSync(adapterPath)
    ? JSON.parse(fs.readFileSync(adapterPath, 'utf-8'))
    : {
      companyKey: FUST_KEY,
      companyName: FUST_COMPANY_NAME,
      companyHost: 'fust.ch',
      enabled: true,
      priority: 10,
      crawlerModes: ['generic_ats', 'html', 'jsonld'],
      notes: 'Fust (Coop Group) — CH-wide discovery across all 26 cantons via Prospective.ch JobBooster (Career Center 1000103, server-side filtered to Fust). Canonical detail pages on jobs.fust.ch; real workplace enriched from source page metadata.',
    };
  if (!fs.existsSync(adapterPath)) {
    console.log(`⚠️ Adapter ${FUST_KEY}.json not found — creating it.`);
  }
  const adapter = buildFustAdapterConfig(baseAdapter, seedUrls, seedMetaByUrl, updatedAt);
  writeJsonAtomic(adapterPath, adapter);
  const persisted = JSON.parse(fs.readFileSync(adapterPath, 'utf-8'));
  assertFustAdapterParity(persisted, seedUrls, seedMetaByUrl);
  console.log(`📝 Adapter ${FUST_KEY} updated with ${seedUrls.length} detail seed URLs (feed parity verified).`);
  return persisted;
}

/* ── Re-tag existing Fust jobs ─────────────────────────────── */
function retagFustJobs() {
  if (!fs.existsSync(DATA_JOBS)) return 0;

  const raw = readJsonFile(DATA_JOBS);
  if (!Array.isArray(raw)) return 0;

  let retagged = 0;
  for (const job of raw) {
    const company = normalize(job?.company || '');
    if (company.includes('fust') && job.companyKey !== FUST_KEY) {
      job.companyKey = FUST_KEY;
      retagged++;
    }
    if (isFustJob(job) && !job.sourceLang) {
      job.sourceLang = detectLang((job.description || job.title || ''), 'de');
    }
  }

  if (retagged > 0) {
    writeJsonAtomic(DATA_JOBS, raw);
    const publicPath = path.resolve(ROOT, 'public', 'data', 'jobs.json');
    if (fs.existsSync(publicPath)) {
      writeJsonAtomic(publicPath, raw);
    }
    console.log(`🔄 Re-tagged ${retagged} existing Fust jobs from the legacy company key → ${FUST_KEY}`);
  }
  return retagged;
}

function fustStableKey(jobOrUrl) {
  const rawUrl = typeof jobOrUrl === 'string' ? jobOrUrl : jobOrUrl?.url;
  return extractStableJobId(rawUrl || '');
}

function jobPayloadScore(job = {}) {
  return String(job.description || '').length
    + String(job.title || '').length
    + Object.keys(job.titleByLocale || {}).length * 100
    + Object.keys(job.descriptionByLocale || {}).length * 100;
}

function buildFustSlug(job, title, location, locale = '') {
  const localizedTitle = String(job?.titleByLocale?.[locale] || title || '').trim();
  const locationSlug = slugify(location, 32);
  const suffix = [slugify(FUST_COMPANY_NAME), locationSlug].filter(Boolean).join('-');
  const titleBudget = Math.max(24, 90 - suffix.length - 1);
  return [slugify(localizedTitle, titleBudget), suffix].filter(Boolean).join('-');
}

/**
 * Make the server-side Fust listing the authoritative allowlist after the
 * generic engine merge. This removes stale prior URLs and generic-discovery
 * noise, while preserving the stable id/slug/history of every still-listed
 * job matched by the UUID embedded in its canonical detail URL.
 *
 * `goneUrls` are detail URLs the source-detail enricher found withdrawn
 * (HTTP 404/410) and dropped from `jobs`. The listing still advertises them —
 * that lag is the whole of #6659 — so they must leave the authoritative set
 * here too, before the completeness check: otherwise a vacancy retired at the
 * source counts as a job we failed to parse and throws the run dead, which is
 * the same crash the enricher's drop was meant to remove. Dropping the key also
 * takes the job out of the returned slice, so the archive path retires it.
 */
export function reconcileFustJobsWithDiscovery(jobs, discovery, priorJobs = [], { goneUrls = [] } = {}) {
  const sourceByKey = new Map();
  for (const url of discovery?.urls || []) {
    if (!isCanonicalFustDetailUrl(url)) {
      throw new Error(`Fust discovery contains a non-canonical detail URL: ${url}`);
    }
    const key = fustStableKey(url);
    if (!key || sourceByKey.has(key)) {
      throw new Error(`Fust discovery contains a duplicate/unstable identity: ${url}`);
    }
    sourceByKey.set(key, { url, meta: discovery?.seedMetaByUrl?.[url] || {} });
  }

  for (const url of Array.isArray(goneUrls) ? goneUrls : []) {
    const key = fustStableKey(url);
    if (key) sourceByKey.delete(key);
  }

  const crawledByKey = new Map();
  for (const job of Array.isArray(jobs) ? jobs : []) {
    const key = fustStableKey(job);
    if (!sourceByKey.has(key)) continue;
    const previous = crawledByKey.get(key);
    if (!previous || jobPayloadScore(job) > jobPayloadScore(previous)) {
      crawledByKey.set(key, job);
    }
  }

  const missingKeys = [...sourceByKey.keys()].filter((key) => !crawledByKey.has(key));
  if (missingKeys.length > 0) {
    throw new Error(
      `Fust completeness invariant failed: ${missingKeys.length}/${sourceByKey.size} authoritative jobs were not parsed (${missingKeys.slice(0, 5).join(', ')})`
    );
  }

  const priorByKey = new Map();
  for (const job of Array.isArray(priorJobs) ? priorJobs : []) {
    const key = fustStableKey(job);
    if (sourceByKey.has(key) && !priorByKey.has(key)) priorByKey.set(key, job);
  }

  return [...sourceByKey.entries()].map(([key, source]) => {
    const job = crawledByKey.get(key);
    const prior = priorByKey.get(key);
    const meta = source.meta || {};
    const location = String(job.location || '').trim();
    const canton = String(job.canton || '').trim().toUpperCase();
    // One floor for a published source body: the shared word floor, which
    // `validateCoopDescription` applies (the separate whitespace-split count
    // it duplicated also counted markdown markers as words).
    const detailDescription = validateCoopDescription(job.description || '', 0);
    if (!location || !canton || !detailDescription.ok) {
      throw new Error(`Fust source-detail invariant failed for ${source.url}`);
    }
    const title = String(job.title || meta.title || '').trim();
    const previousSlugs = [...new Set([
      ...(Array.isArray(job.previousSlugs) ? job.previousSlugs : []),
      ...(Array.isArray(prior?.previousSlugs) ? prior.previousSlugs : []),
    ].filter(Boolean))];
    const previousSlugsByLocale = {};
    for (const locale of new Set([
      ...Object.keys(job.previousSlugsByLocale || {}),
      ...Object.keys(prior?.previousSlugsByLocale || {}),
    ])) {
      previousSlugsByLocale[locale] = [...new Set([
        ...(Array.isArray(job.previousSlugsByLocale?.[locale]) ? job.previousSlugsByLocale[locale] : []),
        ...(Array.isArray(prior?.previousSlugsByLocale?.[locale]) ? prior.previousSlugsByLocale[locale] : []),
      ].filter(Boolean))];
    }
    const slug = prior?.slug || buildFustSlug(job, title, location);
    const slugByLocale = prior
      ? { ...(job.slugByLocale || {}), ...(prior.slugByLocale || {}) }
      : Object.fromEntries(Object.keys(job.slugByLocale || {}).map((locale) => [
        locale,
        buildFustSlug(job, title, location, locale),
      ]));
    return {
      ...job,
      ...(prior?.id ? { id: prior.id } : {}),
      slug,
      ...(Object.keys(slugByLocale).length > 0 ? { slugByLocale } : {}),
      ...(job.titleByLocale ? { titleByLocale: { ...job.titleByLocale } } : {}),
      ...(job.descriptionByLocale ? { descriptionByLocale: { ...job.descriptionByLocale } } : {}),
      ...(previousSlugs.length > 0 ? { previousSlugs } : {}),
      ...(Object.keys(previousSlugsByLocale).length > 0 ? { previousSlugsByLocale } : {}),
      url: source.url,
      company: FUST_COMPANY_NAME,
      companyKey: FUST_KEY,
      title,
      location,
      addressLocality: location,
      canton,
      addressRegion: canton,
      _targetScope: {
        type: 'source_detail',
        location,
        canton,
      },
    };
  });
}

function stableSlugSuffix(job = {}) {
  const idSuffix = String(job.id || '').replace(/^company-/i, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
  if (idSuffix.length >= 6) return idSuffix.slice(0, 10);
  // A UUID prefix alone is not an identity: two canonical jobs can share the
  // first 10 characters. This fallback is used only when the generated
  // company id is unavailable/too short, so keep the complete canonical UUID
  // to make the disambiguation deterministic and collision-free.
  return fustStableKey(job).replace(/^[^:]+:/, '').replace(/[^a-z0-9]/gi, '') || 'job';
}

function appendStableSlugSuffix(slug, job) {
  const suffix = stableSlugSuffix(job);
  const cleanSlug = String(slug || '').replace(/-+$/, '');
  if (cleanSlug.endsWith(`-${suffix}`)) return cleanSlug;
  const baseBudget = Math.max(1, FUST_SLUG_MAX_LENGTH - suffix.length - 1);
  const boundedBase = truncateSlugAtWordBoundary(cleanSlug, baseBudget) || 'job';
  return `${boundedBase}-${suffix}`;
}

/**
 * Locale slugs are stable for already-published jobs. Only a newcomer that
 * collides with an existing/current slug receives its deterministic job-id
 * suffix; the shared colliding slug is not added to previousSlugs because it
 * belongs to the keeper and cannot be a redirect for two identities.
 */
export function ensureUniqueFustSlugs(jobs, priorJobs = []) {
  const result = (Array.isArray(jobs) ? jobs : []).map((job) => ({
    ...job,
    ...(job.slugByLocale ? { slugByLocale: { ...job.slugByLocale } } : {}),
  }));
  const priorKeys = new Set((Array.isArray(priorJobs) ? priorJobs : []).map(fustStableKey).filter(Boolean));
  const scopes = new Set(['slug']);
  for (const job of result) {
    for (const locale of Object.keys(job.slugByLocale || {})) scopes.add(locale);
  }

  for (const scope of scopes) {
    const bySlug = new Map();
    for (const job of result) {
      const slug = scope === 'slug' ? job.slug : job.slugByLocale?.[scope];
      if (!slug) continue;
      const normalized = String(slug).trim().toLowerCase();
      const bucket = bySlug.get(normalized) || [];
      bucket.push(job);
      bySlug.set(normalized, bucket);
    }

    for (const colliding of [...bySlug.values()].filter((bucket) => bucket.length > 1)) {
      const keeper = colliding.find((job) => priorKeys.has(fustStableKey(job)))
        || [...colliding].sort((a, b) => fustStableKey(a).localeCompare(fustStableKey(b)))[0];
      for (const job of colliding) {
        if (job === keeper) continue;
        if (scope === 'slug') {
          replaceActiveSlug(job, appendStableSlugSuffix(job.slug, job), {
            // The un-suffixed collision remains live on the keeper, so it is
            // not this job's redirect history.
            capturePrevious: false,
          });
        } else {
          replaceActiveSlug(job, appendStableSlugSuffix(job.slugByLocale[scope], job), {
            locale: scope,
            // See the canonical collision rationale above.
            capturePrevious: false,
          });
        }
      }
    }

    const stableValues = result
      .map((job) => scope === 'slug' ? job.slug : job.slugByLocale?.[scope])
      .filter(Boolean)
      .map((slug) => String(slug).trim().toLowerCase());
    if (new Set(stableValues).size !== stableValues.length) {
      throw new Error(`Fust slug invariant failed after deterministic disambiguation (${scope}).`);
    }
  }
  return result;
}

function readScratchJobs() {
  if (!fs.existsSync(DATA_JOBS)) return [];
  const parsed = readJsonFile(DATA_JOBS);
  return Array.isArray(parsed) ? parsed : [];
}

// Republished duplicates collapsed by the source refresh stay out of the
// authoritative set for the rest of the run: the post-translation pass
// (`refreshSource: false`) reads a scratch that no longer contains them.
const fustCollapsedUrls = new Set();

export function applyFustDetailSnapshot(scratchJobs, snapshot) {
  const { discovery, pageCache, reusedJobs, codeRevision, fetchedAt } = snapshot;
  const scratchByKey = new Map();
  for (const job of scratchJobs) {
    const key = fustStableKey(job);
    if (!key) continue;
    const previous = scratchByKey.get(key);
    if (!previous || jobPayloadScore(job) > jobPayloadScore(previous)) scratchByKey.set(key, job);
  }
  return discovery.urls.map((url) => {
    const prior = reusedJobs.get(url);
    if (prior) return prior;
    const cached = pageCache.get(url);
    const job = scratchByKey.get(fustStableKey(url));
    if (!cached || !job) throw new Error(`Fust verified detail was not parsed: ${url}`);
    const { jsonLd, page } = cached.parsed;
    // A rejected detail is incomplete evidence. Give it no retirement
    // authority, even though it belonged to a complete listing.
    const sourced = applyCoopSourceDetailToJob({ ...job, url }, jsonLd, page);
    const revision = discovery.revisionByUrl[url];
    if (revision) sourced[DETAIL_REVISION_FIELD] = buildRevisionStamp(revision, { codeRevision, fetchedAt });
    else delete sourced[DETAIL_REVISION_FIELD];
    return sourced;
  });
}

async function writeReconciledFustScratch(snapshot, priorJobs, { refreshSource = true } = {}) {
  const scratchJobs = readScratchJobs();
  const goneUrls = [...fustCollapsedUrls];
  const { discovery, pageCache, reusedJobs } = snapshot;
  const sourceBackedJobs = refreshSource ? applyFustDetailSnapshot(scratchJobs, snapshot) : scratchJobs;
  if (refreshSource) {
    fustSummaryCounts.detailDrop = { candidates: pageCache.size, gone: 0, rejected: 0, dropped: 0, unavailable: 0 };
  }
  const { kept: distinctJobs, collapsed } = collapseRepublishedCoopVacancies(sourceBackedJobs, {
    onRouteHistoryOverflow: (overflowJobs, activeJobs) => {
      archiveRemovedJobsToSlice(overflowJobs, FUST_KEY, { activeJobs });
    },
  });
  for (const { url, keptUrl } of collapsed) {
    fustCollapsedUrls.add(url);
    goneUrls.push(url);
    console.log(`  ↪️ Republished Fust vacancy ${url} collapsed into ${keptUrl}`);
  }
  const reconciled = reconcileFustJobsWithDiscovery(distinctJobs, discovery, priorJobs, { goneUrls });
  const stable = ensureUniqueFustSlugs(reconciled, priorJobs);
  writeJsonAtomic(DATA_JOBS, stable);
  console.log(`🧭 Fust authoritative reconciliation: ${stable.length} canonical identities, ${reusedJobs.size} reused without a detail read.`);
  return stable;
}

function runBaseCrawler(snapshot) {
  return runDedicatedBaseCrawler({
    root: ROOT,
    companyKeys: FUST_KEY,
    localizeOnlyCompanyKeys: FUST_KEY,
    forceLocalizeKeys: FUST_KEY,
    disableWorkdayForce: true,
    detailPageCache: snapshot.pageCache,
    verifiedDetailSnapshot: {
      companyKey: FUST_KEY,
      lifecycleDomains: [FUST_DETAIL_HOST],
      unchangedUrls: [...snapshot.reusedJobs.keys()],
    },
    extraEnv: {
      JOBS_CRAWLER_MAX_JOB_LINKS: process.env.JOBS_CRAWLER_MAX_JOB_LINKS || '100000',
      JOBS_CRAWLER_MAX_GENERIC_DETAIL_PAGES: process.env.JOBS_CRAWLER_MAX_GENERIC_DETAIL_PAGES || '100000',
      JOBS_CRAWLER_FETCH_RETRIES: process.env.JOBS_CRAWLER_FETCH_RETRIES || '2',
      JOBS_CRAWLER_CONCURRENCY: process.env.JOBS_CRAWLER_CONCURRENCY || '4',
    },
  });
}

/* ── Stats & Validation ────────────────────────────────────── */
/**
 * @param {object[]} jobs
 * @param {Map<string, object>} [beforeSnapshot]
 * @param {{durationMs?: number, generatedAt?: string}} [options]
 * @returns {FustPublishPlan}
 */
export function buildFustPublishPlan(
  jobs,
  beforeSnapshot = new Map(),
  { durationMs = 0, generatedAt = new Date().toISOString(), detailDrop = null } = {},
) {
  const sliceJobs = (Array.isArray(jobs) ? jobs : []).filter(isFustJob);
  const crawlDiff = computeCrawlDiff(beforeSnapshot, snapshotJobSlugs(sliceJobs));
  return {
    sliceJobs,
    crawlDiff,
    summary: {
      key: FUST_KEY,
      label: 'Fust',
      generatedAt,
      total: sliceJobs.length,
      ...detailDropSummaryFields(detailDrop),
      newCount: crawlDiff.newJobs.length,
      updatedCount: crawlDiff.updatedJobs.length,
      removedCount: crawlDiff.removedJobs.length,
      unchangedCount: crawlDiff.unchangedCount,
      durationMs,
      avgDurationMs: durationMs,
      durationHistory: [durationMs],
      newJobs: crawlDiff.newJobs.slice(0, 30),
      updatedJobs: crawlDiff.updatedJobs.slice(0, 30),
      removedJobs: crawlDiff.removedJobs.slice(0, 30),
      unchangedJobs: (crawlDiff.unchangedJobs || []).slice(0, 30),
    },
  };
}

function logStats(plan) {
  const jobs = plan.sliceJobs;

  // CH-wide canton distribution (2-letter code → count).
  const byCanton = {};
  for (const job of jobs) {
    const code = String(job?.canton || '').toUpperCase() || '??';
    byCanton[code] = (byCanton[code] || 0) + 1;
  }
  const sortedCantons = Object.entries(byCanton).sort((a, b) => b[1] - a[1]);

  console.log(`\n📊 === Fust Job Stats (CH-wide) ===`);
  console.log(`  🏪 Total Fust jobs: ${jobs.length}`);
  console.log(`  🇨🇭 Cantons covered (${sortedCantons.length}): ${sortedCantons.map(([c, n]) => `${c}=${n}`).join(', ')}`);
  console.log('');

  const crawlDiff = plan.crawlDiff;
  printCrawlChangeSummary(crawlDiff, 'Fust');
  writeCrawlChangeSummaryToGH(crawlDiff, 'Fust');

  return { total: jobs.length, crawlDiff };
}

/**
 * Persist one internally-coherent jobs+summary snapshot. A verified API
 * `total=0` is stronger evidence than probing stale detail URLs one by one,
 * so that one case archives the prior jobs and bypasses only the generic
 * anti-shrink guard for the empty write.
 *
 * @param {FustPublishPlan} plan
 * @param {FustPublishOptions} [options]
 * @returns {Promise<{total: number, archived: number}>}
 */
export async function writeFustPublishPlan(plan, options = {}) {
  const {
    authoritativeEmpty = false,
    priorJobs = [],
    writeSlice = writeJobsCrawlerSlice,
    writeVerified = writeJobsCrawlerSliceVerified,
    archive = archiveRemovedJobsToSlice,
    writeSummary = writeSummaryCrawlerSlice,
    assemble = assembleJobsDataset,
  } = options;

  if (!plan || !Array.isArray(plan.sliceJobs) || !plan.summary) {
    throw new TypeError('writeFustPublishPlan requires a jobs+summary plan.');
  }
  if (plan.summary.total !== plan.sliceJobs.length) {
    throw new Error(`Fust publish invariant failed: summary=${plan.summary.total}, slice=${plan.sliceJobs.length}.`);
  }

  let archived = 0;
  let publishedTotal = plan.sliceJobs.length;
  if (authoritativeEmpty) {
    if (plan.sliceJobs.length !== 0) {
      throw new Error('Fust authoritative-empty write refused: slice is not empty.');
    }
    archived = await archive(priorJobs, FUST_KEY);
    await writeSlice(FUST_KEY, plan.sliceJobs, { skipShrinkGuard: true });
  } else {
    // The final-state collapse runs inside the writer, on the records it
    // persists (#20424); the summary total must follow what was written.
    const finalCollapse = createRepublishedCollapseForSliceWrite('Fust', {
      onRouteHistoryOverflow: (overflowJobs, activeJobs) => {
        archiveRemovedJobsToSlice(overflowJobs, FUST_KEY, { activeJobs });
      },
    });
    await writeVerified(FUST_KEY, plan.sliceJobs, { isTargetJob: isFustJob, collapseRepublishedJobs: finalCollapse });
    publishedTotal = plan.sliceJobs.length - finalCollapse.collapsedCount;
  }
  await writeSummary(publishedTotal === plan.summary.total ? plan.summary : { ...plan.summary, total: publishedTotal });
  await assemble();
  return { total: publishedTotal, archived };
}

/**
 * Reads the Fust summary slice as the source of empty-snapshot confirmation
 * state. Corrupt or unexpected-shape content (e.g. truncated JSON from an
 * interrupted write, or a shape written by tooling this crawler doesn't
 * recognize) degrades to "no prior confirmation" (null) instead of crashing
 * the crawler: `emptySnapshotRunCount(null)` is 0, which only ever delays
 * authoritative-empty archival by one more confirmation cycle — never causes
 * a wrongful bulk-archive of live Fust vacancies. A hard crash here would be
 * strictly worse for the funnel (no job-board update at all for that run) for
 * state that isn't required to be perfect, only safe-to-reset.
 */
function parseFustSummaryJson(raw, warnPrefix) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.warn(`⚠️ ${warnPrefix} is not valid JSON (${error.message}) — treating as no prior confirmation.`);
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    console.warn(`⚠️ ${warnPrefix} is not a JSON object — treating as no prior confirmation.`);
    return null;
  }
  return parsed;
}

export function readFustSummarySlice() {
  if (!fs.existsSync(FUST_SUMMARY_SLICE)) return null;
  let raw;
  try {
    raw = fs.readFileSync(FUST_SUMMARY_SLICE, 'utf8');
  } catch (error) {
    console.warn(`⚠️ Fust empty-snapshot confirmation state could not be read (${error.message}) — treating as no prior confirmation.`);
    return null;
  }
  return parseFustSummaryJson(raw, 'Fust empty-snapshot confirmation state');
}

/**
 * Live variant of readFustSummarySlice(): reads the confirmation state from
 * `origin/main` instead of the local checkout. Two Fust crawler runs whose
 * execution windows overlap (crawl + discovery, several minutes) each read
 * their OWN pre-run local checkout in handleFustEmptyDiscovery(), so the
 * previous local-only read made the race window the full run duration
 * instead of the sub-second gap between a live read and the eventual push
 * (#6803): both runs would see `authoritativeEmptyConsecutiveRuns=0` and
 * both take the "first observation" branch, so neither ever confirms.
 * Fetching+reading `origin/main` immediately before the decision lets a run
 * that starts after another run's write see that write instead of stale
 * local state, shrinking the race window to the (still nonzero, but much
 * smaller) gap between this read and the eventual commit+push.
 *
 * Any git failure (no repo, offline, sandboxed test run, no `origin` remote,
 * summary not yet present on origin/main) falls back to the local-file read
 * — this never throws, matching the fail-soft philosophy of
 * readFustSummarySlice() above.
 */
export function readFustSummarySliceLive() {
  try {
    execFileSync('git', ['fetch', '--quiet', 'origin', 'main'], { cwd: ROOT, stdio: 'ignore' });
    const raw = execFileSync('git', ['show', `origin/main:${FUST_SUMMARY_SLICE_REL}`], { cwd: ROOT, encoding: 'utf8' });
    return parseFustSummaryJson(raw, 'Fust empty-snapshot confirmation state (origin/main)');
  } catch {
    return readFustSummarySlice();
  }
}

function emptySnapshotRunCount(summary) {
  const raw = summary?.authoritativeEmptyConsecutiveRuns;
  if (raw === undefined) return 0;
  if (!Number.isInteger(raw) || raw < 0) {
    throw new Error('Fust empty-snapshot confirmation counter must be a non-negative integer.');
  }
  return raw;
}

function isConfirmedEmptySnapshot(summary) {
  return summary?.authoritativeEmptyConfirmed === true;
}

/**
 * A coherent `total=0` is destructive only after two consecutive successful
 * observations. The first observation writes a durable pending marker into
 * Fust's already-versioned summary slice while preserving the jobs slice
 * verbatim. The confirming observation replaces it with a durable confirmed
 * marker. Later zero observations see that marker and perform no writes; a
 * successful non-empty publication overwrites it, resetting the sequence.
 *
 * @param {FustDiscoveryResult} discovery
 * @param {object[]} priorJobs
 * @param {ReturnType<typeof snapshotJobSlugs>} beforeSnapshot
 * @param {FustEmptyPublishOptions} [options]
 */
export async function handleFustEmptyDiscovery(discovery, priorJobs, beforeSnapshot, options = {}) {
  if (discovery?.apiTotal !== 0 || (discovery?.urls || []).length !== 0) {
    throw new Error('Fust empty-snapshot confirmation requires an internally coherent total=0 discovery.');
  }

  const {
    readSummary = readFustSummarySliceLive,
    writeScratch = writeReconciledFustScratch,
    durationMs = getCrawlerElapsedMs(),
    generatedAt,
    writeSummary = writeSummaryCrawlerSlice,
    ...publishOptions
  } = options;
  const previousSummary = await readSummary();
  if (isConfirmedEmptySnapshot(previousSummary)) {
    // No-op for the DATA: the durable zero is already published, so the jobs
    // slice, the archive and the dataset stay untouched. The SUMMARY slice is
    // not data though — it is the run's only report to
    // `check-crawler-health.mjs`, and returning without writing it left the
    // process-exit guard (`registerCrawlerSummaryGuard`) to publish it
    // instead. That guard writes a placeholder — `total: 0`, `earlyExit: true`,
    // and crucially NO `authoritativeEmptySnapshot` — because it exists to mark
    // runs that never reached publish. From the third durable-zero observation
    // on, a Fust that keeps proving its zero every day therefore published a
    // slice claiming it had aborted: `emptyOk` collapsed to false (`fust` is
    // deliberately NOT on `EMPTY_OK_CRAWLERS`, that is the point of #7324), the
    // empty streak accrued one per day and the crawler was re-filed as `broken`
    // after three — the exact loop #7324 closed for the first two observations
    // and reopened for every one after them.
    // Heartbeat: re-publish the confirmed zero with a fresh `generatedAt` so the
    // proof, and the freshness the `stale` gate reads, both keep advancing.
    const heartbeatPlan = buildFustPublishPlan([], beforeSnapshot, { durationMs, generatedAt, detailDrop: fustSummaryCounts.detailDrop });
    await writeSummary({
      ...heartbeatPlan.summary,
      authoritativeEmptyConfirmed: true,
      authoritativeEmptySnapshot: true,
    });
    return { confirmed: true, total: 0, archived: 0, noop: true };
  }
  const priorEmptyRuns = emptySnapshotRunCount(previousSummary);

  if (priorEmptyRuns < 1) {
    const preservedPlan = buildFustPublishPlan(priorJobs, beforeSnapshot, { durationMs, generatedAt, detailDrop: fustSummaryCounts.detailDrop });
    await writeSummary({
      ...preservedPlan.summary,
      authoritativeEmptyConsecutiveRuns: 1,
      authoritativeEmptyPending: true,
    });
    return { confirmed: false, total: priorJobs.length, archived: 0 };
  }

  const emptyJobs = await writeScratch(discovery, priorJobs);
  const emptyPlan = buildFustPublishPlan(emptyJobs, beforeSnapshot, { durationMs, generatedAt, detailDrop: fustSummaryCounts.detailDrop });
  const result = await writeFustPublishPlan(emptyPlan, {
    ...publishOptions,
    authoritativeEmpty: true,
    priorJobs,
    writeSummary: (summary) => writeSummary({
      ...summary,
      authoritativeEmptyConfirmed: true,
      // Same per-run proof the shared template emits (crawler-template.mjs).
      // `authoritativeEmptyConfirmed` above is Fust's own two-run confirmation
      // bookkeeping, which `check-crawler-health.mjs` does not read; without
      // this field the monitor sees a bare zero and accrues a broken streak no
      // parser fix can clear (#7324). Only the CONFIRMED branch sets it: the
      // pending branch above republishes the preserved non-empty plan.
      authoritativeEmptySnapshot: true,
    }),
  });
  return { confirmed: true, ...result, noop: false };
}

function validateLocaleCoverage() {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_FUST_STRICT',
    label: 'Fust',
    dataJobsPath: DATA_JOBS,
    isTargetJob: isFustJob,
    noJobsMessage: 'No Fust jobs found after crawl.',
    maxToleratedMissingDescriptions: 5,
  });
}

/* ── Main ──────────────────────────────────────────────────── */
async function main() {
  setCrawlerStartTime();
  fustSummaryCounts.detailDrop = null;
  registerCrawlerSummaryGuard(FUST_KEY, 'Fust', fustSummaryCounts);
  console.log('🏪 Running dedicated Fust jobs crawler...');
  console.log('   Platform: Prospective.ch JobBooster (Career Center 1000103, Coop Group)');
  console.log('   Scope: CH-wide (all 26 cantons, unfiltered national query; Fust subsidiary only)');
  console.log('');

  // Step 0: Re-tag existing Fust jobs that may carry a legacy company key.
  retagFustJobs();

  // Step 1: Discover Fust job URLs from the Prospective.ch API
  const fetchImpl = createFustPacedFetch();
  const discovery = await fetchFustJobUrls({ fetchImpl, enrichDetails: false });

  // Snapshot before crawl for diff summary and slug-stability precedence.
  // The per-crawler slice is already scoped to Fust. Do not re-filter it by
  // mutable company text: a localized/mislabelled prior record must still keep
  // its published identity when its canonical UUID is present in discovery.
  const _priorJobs = readExistingCrawlerJobs(FUST_KEY, DATA_JOBS);
  const _beforeSnapshot = snapshotJobSlugs(_priorJobs);

  // A numeric API total of zero has passed every discovery completeness
  // invariant above, but a single internally-coherent zero can still be an
  // upstream cache/WAF incident. Persist the first observation without
  // touching the jobs slice; only a second consecutive zero is authoritative.
  if (discovery.apiTotal === 0) {
    ensureAdapterSeedUrls(discovery.urls, discovery.seedMetaByUrl);
    const result = await handleFustEmptyDiscovery(discovery, _priorJobs, _beforeSnapshot, {
      durationMs: getCrawlerElapsedMs(),
    });
    if (result.confirmed) {
      console.log(`✅ Fust authoritative empty snapshot confirmed and published (${result.archived} prior job(s) removed).`);
    } else {
      console.log(`⚠️ Fust empty snapshot pending confirmation; preserved ${result.total} prior job(s).`);
    }
    return;
  }

  if (discovery.urls.length === 0) {
    throw new Error('Fust listing is nonempty but yielded no Swiss detail URLs; cannot confirm an empty snapshot.');
  }
  const snapshot = await prepareFustDetailSnapshot(discovery, _priorJobs, { fetchImpl });
  ensureAdapterSeedUrls(discovery.urls, snapshot.discovery.seedMetaByUrl);

  // The base parser and source-quality projection consume the same verified
  // pages. A fully reused snapshot still supplies its lifecycle fingerprint.
  const { observedJobs } = await runBaseCrawler(snapshot);
  const observed = new Set(observedJobs.map(({ url }) => canonicalizeFustDetailUrl(url)));
  if ([...snapshot.pageCache.keys()].some((url) => !observed.has(url))) {
    throw new Error('Fust verified detail cache was not fully admitted by the shared crawler.');
  }
  retagFustJobs();
  await writeReconciledFustScratch(snapshot, _priorJobs);
  snapshot.pageCache.clear();

  // Step 5: Translate missing locales
  await translateMissingJobLocales({
    dataJobsPath: DATA_JOBS,
    isTargetJob: isFustJob,
  });
  // Translation/local-hardening may fill locale slugs. Re-run the deterministic
  // collision pass so housekeeping never has to delete a valid sibling job.
  await writeReconciledFustScratch(snapshot, _priorJobs, { refreshSource: false });

  // Step 6: Stats + validation
  const _durationMs = getCrawlerElapsedMs();
  const _plan = buildFustPublishPlan(readScratchJobs(), _beforeSnapshot, { durationMs: _durationMs, detailDrop: fustSummaryCounts.detailDrop });
  const stats = logStats(_plan);
  if (stats.total === 0) {
    console.warn('⚠️ Fust source was read and reconciled, but produced zero publishable jobs; retaining the verified empty result for the normal shrink/empty-snapshot handling.');
  }

  validateLocaleCoverage();

  // Write per-crawler slice and reassemble global dataset
  await writeFustPublishPlan(_plan);
}

// Only run main() when invoked as a script, not when imported by tests.
if (isInvokedDirectly(import.meta.url)) {
  main().catch((err) => exitCrawlerOnError(err, 'Fust'));
}
