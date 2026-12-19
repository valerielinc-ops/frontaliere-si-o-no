#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
/**
 * Dedicated Capri Holdings (Michael Kors / Versace) crawler runner.
 *
 * Capri Holdings uses Workday as their ATS. They have a major logistics
 * hub in Mendrisio (TI) employing hundreds of workers.
 *
 * Workday API endpoints (tenant changed from "capriholdings" to "capri", 2026-03-25):
 *   Michael Kors: POST https://capri.wd1.myworkdayjobs.com/wday/cxs/capri/Michael_Kors/jobs
 *   (Versace's site is decommissioned — WORKDAY_SITES in lib/capri-holdings-job-parser.mjs)
 *   Detail:       GET  https://capri.wd1.myworkdayjobs.com/wday/cxs/capri/{site}/job/{path}
 *
 * This script:
 *   1. Queries every brand site in WORKDAY_SITES for Swiss positions
 *   2. Fetches full job details for each match
 *   3. Builds job objects with canonical Workday URLs
 *   4. Merges into data/jobs.json
 *   5. Runs base crawler for AI localization (4 locales)
 *   6. Post-processes and validates locale coverage
 */
import { createWorkdayRequestContext, fetchWorkdayJsonWithRetry, WorkdayRateLimitError, workdayPostingDateFields } from './lib/ats-clients/workday-client.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
  markCrawlerSummaryAbortKind,
  registerCrawlerSummaryGuard,
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import { crawledAtFromObservation } from './lib/source-crawl-observation.mjs';
import { isAuthoritativeEmptySnapshot, markAuthoritativeEmptySnapshot } from './lib/authoritative-empty-snapshot.mjs';
import {
  runDedicatedBaseCrawler,
  validateDedicatedLocaleCoverage,
  normalize,
  normalizeKey,
  mergePreserveLocaleData,
  isLocationExplicitlyForeign,
} from './lib/dedicated-crawler-common.mjs';
import { dropFabricatedLocaleText, sourceLocaleDescription } from './lib/source-locale-description.mjs';
import { dropStaleLocaleDescriptions, sourceSlotTitleAndSlug } from './lib/source-locale-slots.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
import { isChCountry } from './lib/ch-country-guard.mjs';
import {
  inferAnyCanton,
  isSwissLocationText,
  swissCityFromLocationField,
} from './lib/target-swiss-locations.mjs';
import { exitCrawlerOnError, isConnectionLevelFetchError, runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { truncateSlugAtWordBoundary } from './lib/slug-truncate.mjs';
import { resolveSwissStructuredAddress } from './lib/swiss-structured-address.mjs';
import { meetsSourceBodyFloor } from './lib/source-body-floor.mjs';
import { keepStoredSourceBodies } from './lib/stored-source-body.mjs';
import { rewritePreparedStoredJobs } from './lib/stored-jobs-soft-exit.mjs';
import { isRetryBudgetExhausted } from './lib/transient-fetch.mjs';
import { WORKDAY_COOLDOWN_ABORT_KIND, isWorkdayCooldownError } from './lib/crawler-fetch-outcome.mjs';
// Brand sites and endpoints live in one place: the parser module documents
// why a site is (no longer) queried.
import { WORKDAY_SITES, WORKDAY_API_BASE, WORKDAY_PUBLIC_BASE } from './lib/capri-holdings-job-parser.mjs';

/* ── Constants ─────────────────────────────────────────────── */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CAPRI_KEY = 'capri-holdings';
// Per-crawler-scoped scratch path — matches what runDedicatedBaseCrawler
// defaults to internally for a single-key run, so this script's own
// pre/post-crawl reads see the shared engine's actual output instead of the
// gitignored, CI-absent, cross-process-racy shared data/jobs.json (bug class
// of #3775/#3768).
const DATA_JOBS = crawlerScratchPathFor(CAPRI_KEY);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const ADAPTERS_DIR = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters');
// Il marchio che il candidato vede: Versace è passato a Prada (2026-10-01) e
// il crawler legge solo Michael Kors. Il vecchio nome «Capri Holdings (Michael
// Kors / Versace)» è un alias di `michael-kors` in brandCanonicalMap.mjs.
const CAPRI_COMPANY_NAME = 'Michael Kors';
const CAPRI_HOST = 'capri.wd1.myworkdayjobs.com';
const LOCALES = ['it', 'en', 'de', 'fr'];

const WORKDAY_TOTAL_DRIFT_RETRIES = 2;
const WORKDAY_TOTAL_DRIFT_RETRY_DELAY_MS = 500;
const WORKDAY_QUERY_RESTARTS = 2;
const WORKDAY_QUERY_RESTART_DELAY_MS = 1000;

/* ── Helpers ──────────────────────────────────────────────── */

function normalizeSpace(s = '') {
  return String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function stripHtml(html = '') {
  if (!html) return '';
  return String(html)
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    // Open each <li> as a line-start bullet so list structure survives the strip (#2476).
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/(?:p|li|h[1-6]|div|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&#8211;/g, '–')
    .replace(/&#8217;/g, "'")
    .replace(/\u00a0/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function slugify(text = '', suffix = '') {
  let s = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (suffix) s = `${s}-${suffix}`.replace(/--+/g, '-');
  return truncateSlugAtWordBoundary(s, 200);
}

function isSwissLocation(locationText = '') {
  return isSwissLocationText(locationText);
}

function stringifyWorkdayLocationField(value) {
  if (value == null) return '';
  if (Array.isArray(value)) return value.map(stringifyWorkdayLocationField).filter(Boolean).join(' ');
  if (typeof value === 'object') {
    return [
      value.descriptor,
      value.name,
      value.city,
      value.location,
      value.country,
      value.countryCode,
      value.addressLocality,
      value.address?.addressLocality,
      value.address?.city,
    ].map(stringifyWorkdayLocationField).filter(Boolean).join(' ');
  }
  return normalizeSpace(value);
}

const WORKDAY_COUNTRY_FIELDS = [
  'country',
  'countryName',
  'countryCode',
  'locationCountry',
  'locationCountryCode',
];

function getWorkdayLocationCandidates(posting = {}) {
  const namedFields = [
    posting.locationsText,
    posting.locationText,
    posting.location,
    posting.primaryLocation,
    posting.jobLocation,
    posting.addressLocality,
    posting.locations,
  ];
  const dynamicLocationFields = Object.entries(posting)
    .filter(([key]) => /location/i.test(key) && !/country/i.test(key))
    .map(([, value]) => value);
  const bulletFields = Array.isArray(posting.bulletFields) ? posting.bulletFields : [];
  return [...new Set([...namedFields, ...dynamicLocationFields, ...bulletFields]
    .map(stringifyWorkdayLocationField)
    .filter(Boolean))];
}

function getWorkdayCountrySignal(posting = {}) {
  return WORKDAY_COUNTRY_FIELDS
    .map((field) => stringifyWorkdayLocationField(posting[field]))
    .filter(Boolean)
    .join(' ');
}

function getWorkdayListingLocationSignal(posting = {}) {
  return [...getWorkdayLocationCandidates(posting), getWorkdayCountrySignal(posting)]
    .filter(Boolean)
    .join(' ');
}

function isWorkdayMultiLocation(signal = '') {
  return /\b\d+\s+locations?\b/i.test(String(signal || ''));
}

function hasWorkdaySwissCountry(posting = {}, signal = '') {
  return [getWorkdayCountrySignal(posting), signal].some((value) => isChCountry(value));
}

export function isSwissWorkdayListing(posting = {}) {
  // Candidate predicate only: unclassified rows must reach detail parsing so
  // their primary country is proved before publication.
  const signal = getWorkdayListingLocationSignal(posting);
  return isSwissLocation(signal)
    || hasWorkdaySwissCountry(posting, signal)
    || isWorkdayMultiLocation(signal)
    || !isLocationExplicitlyForeign(signal);
}

export function resolveWorkdayLocation(listing = {}, detail = {}) {
  const listingSignal = getWorkdayListingLocationSignal(listing);
  const detailSignal = getWorkdayListingLocationSignal(detail);
  const detailLocation = getWorkdayLocationCandidates(detail)
    .find((candidate) => Boolean(inferCanton(candidate))) || '';
  const listingLocation = getWorkdayLocationCandidates(listing)
    .find((candidate) => Boolean(inferCanton(candidate))) || '';
  const detailCountry = getWorkdayCountrySignal(detail);
  const listingCountry = getWorkdayCountrySignal(listing);
  const countryDesc = detailCountry || listingCountry;
  const locationRaw = detailLocation || listingLocation;

  return {
    countryDesc,
    countryIsSwiss: countryDesc ? isChCountry(countryDesc) : false,
    detailLocation,
    listingLocation,
    locationRaw,
    canton: inferCanton(locationRaw),
    resolvedSwissSignal: Boolean(locationRaw)
      || hasWorkdaySwissCountry(detail, detailSignal)
      || hasWorkdaySwissCountry(listing, listingSignal),
  };
}

export function resolveWorkdayCity(listing = {}, detail = {}) {
  return [
    ...getWorkdayLocationCandidates(detail),
    ...getWorkdayLocationCandidates(listing),
  ].map(swissCityFromLocationField).find(Boolean) || '';
}

function getWorkdaySourceField(info = {}, fields = []) {
  const sources = [
    info,
    info.address,
    info.jobRequisitionLocation,
    info.jobRequisitionLocation?.address,
  ];
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    for (const field of fields) {
      const value = stringifyWorkdayLocationField(source[field]);
      if (value) return value;
    }
  }
  return '';
}

function inferCanton(location = '') {
  return inferAnyCanton(String(location || ''));
}

function detectCategory(title = '') {
  const t = String(title || '').toLowerCase();
  if (/engineer|developer|software|it\b|system|data|devops|cyber|network/i.test(t)) return 'technology';
  if (/logistic|supply|warehouse|procurement|buyer|shipping|inventory/i.test(t)) return 'logistics';
  if (/sales|retail|store|boutique|shop|associate|supervisor/i.test(t)) return 'retail';
  if (/design|creative|visual|merchand/i.test(t)) return 'design';
  if (/marketing|brand|communication|pr\b|social\s*media/i.test(t)) return 'marketing';
  if (/hr|human|recruit|people|talent/i.test(t)) return 'hr';
  if (/account|financ|controller|audit|treasury|tax/i.test(t)) return 'finance';
  if (/legal|counsel|lawyer/i.test(t)) return 'legal';
  if (/manag|director|head|lead|chief|vp\b|general\s*manager/i.test(t)) return 'management';
  if (/customer|crm|client/i.test(t)) return 'customer-service';
  return 'general';
}

function detectExperienceLevel(title = '') {
  const t = String(title || '').toLowerCase();
  if (/\b(junior|jr\.?|entry|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagist|apprenti|trainee|graduate)/i.test(t)) return 'ENTRY';
  if (/senior|sr\.?|lead|head|director|manager|principal|chief|vp\b|managing/i.test(t)) return 'SENIOR';
  return 'MID';
}

function detectEmploymentType(timeType = '') {
  const t = String(timeType || '').toLowerCase();
  if (t.includes('full')) return 'FULL_TIME';
  if (t.includes('part')) return 'PART_TIME';
  return 'FULL_TIME';
}

/* ── Matchers ──────────────────────────────────────────────── */
function isCapriJob(job) {
  const key = normalizeKey(job?.companyKey || job?.company || '');
  const company = normalize(job?.company || '');
  const url = String(job?.url || '').toLowerCase();
  const host = (() => {
    try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
  })();
  return (
    key === CAPRI_KEY ||
    key.includes('capri') ||
    key.includes('michael-kors') ||
    key.includes('versace') ||
    key.includes('jimmy-choo') ||
    company.includes('capri') ||
    company.includes('michael kors') ||
    company.includes('versace') ||
    company.includes('jimmy choo') ||
    host.includes('capri') && host.includes('myworkdayjobs') ||
    host.includes('capriholdings') ||
    host.includes('versace') && host.includes('myworkdayjobs') ||
    host.includes('michaelkors') && host.includes('myworkdayjobs')
  );
}

function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === CAPRI_HOST || host.endsWith('.myworkdayjobs.com') || host.includes('capri');
  } catch {
    return false;
  }
}

/* ── Workday API ──────────────────────────────────────────── */

async function fetchJson(url, options = {}, apiBase = WORKDAY_API_BASE) {
  const { timeoutMs: configuredTimeoutMs, method = 'GET', body, requestContext } = options;
  const timeoutMs = Number(configuredTimeoutMs) || Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  try {
    return await fetchWorkdayJsonWithRetry(apiBase, url, {
      method,
      body,
      requestContext,
      timeoutMs,
      userAgent: process.env.JOBS_CRAWLER_USER_AGENT ||
        'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)',
    });
  } catch (err) {
    // A listing/detail transport failure is not an empty source. Preserve the
    // typed error so the custom main can keep the previous slice and publish a
    // health receipt instead of turning it into a malformed-page crash.
    if (
      err instanceof WorkdayRateLimitError
      || isRetryBudgetExhausted(err)
      || isConnectionLevelFetchError(err)
    ) throw err;
    console.warn(`⚠️ Fetch failed for ${url}: ${err?.message || err}`);
    return null;
  }
}

/**
 * List all jobs from a Workday site, filtering for Swiss locations.
 * Uses text search + client-side location filtering since location facet IDs are not stable.
 */
export async function listSwissJobs(site, brand) {
  const requestContext = createWorkdayRequestContext(`${WORKDAY_API_BASE}/${site}`);
  try {
    return await listSwissJobsWithContext(site, brand, requestContext);
  } finally {
    await requestContext.close();
  }
}

async function listSwissJobsWithContext(site, brand, requestContext, boardEvidence = null) {
  const apiUrl = `${WORKDAY_API_BASE}/${site}/jobs`;
  const allPostings = [];

  // Strategy 1: Search for "Switzerland" to find Swiss jobs
  for (const searchText of ['Switzerland', 'Mendrisio', 'Lugano', 'Ticino', '']) {
    let queryCompleted = false;
    for (let queryAttempt = 0; queryAttempt <= WORKDAY_QUERY_RESTARTS; queryAttempt += 1) {
      const limit = 20;
      let offset = 0;
      let queryPostingsFetched = 0;
      let queryExpectedTotal;
      let queryFacets;
      const queryLaterFacets = [];
      const queryPostingIdentities = new Set();
      const queryPostings = [];

      try {
        while (true) {
          const body = JSON.stringify({ appliedFacets: {}, limit, offset, searchText });
          const { jobPostings, declaredTotal, facets } = await fetchWorkdayPage(apiUrl, body, {
            brand,
            searchText,
            offset,
            expectedTotal: queryExpectedTotal,
            apiBase: `${WORKDAY_API_BASE}/${site}`,
          }, requestContext);
          if (queryExpectedTotal === undefined) {
            queryExpectedTotal = declaredTotal;
            queryFacets = facets;
          } else {
            queryLaterFacets.push(facets);
          }
          const pageLength = jobPostings.length;
          // Workday's declared total and page length are the pagination
          // contract. Every counted row must also retain the identity needed
          // for its detail lookup, otherwise the Swiss subset is unknowable.
          const identifiablePostings = filterIdentifiableWorkdayPostings(jobPostings, {
            brand,
            searchText,
            offset,
          });
          assertUniqueWorkdayPostings(identifiablePostings, {
            brand,
            searchText,
            offset,
            seen: queryPostingIdentities,
          });
          queryPostingsFetched += pageLength;
          if (queryPostingsFetched > declaredTotal) {
            const error = new Error(
              `Workday ${brand} ${searchText || 'empty'} search fetched `
              + `${queryPostingsFetched}/${declaredTotal} rows at offset ${offset}`,
            );
            error.code = 'WORKDAY_TOTAL_CHANGED';
            throw error;
          }
          queryPostings.push(...identifiablePostings);

          if (queryPostingsFetched < declaredTotal && pageLength < limit) {
            const error = new Error(
              `Workday ${brand} ${searchText || 'empty'} search returned `
              + `${queryPostingsFetched}/${declaredTotal} rows before a short page`,
            );
            error.code = 'WORKDAY_TOTAL_CHANGED';
            throw error;
          }
          if (queryPostingsFetched === declaredTotal) break;
          offset += limit;
        }
      } catch (error) {
        const restartablePaginationError = error?.code === 'WORKDAY_TOTAL_CHANGED'
          || error?.code === 'WORKDAY_PAGINATION_REPEATED';
        if (!restartablePaginationError || queryAttempt >= WORKDAY_QUERY_RESTARTS) {
          throw error;
        }
        const delayMs = WORKDAY_QUERY_RESTART_DELAY_MS * (queryAttempt + 1);
        console.warn(
          `⚠️ Workday ${brand} ${searchText || 'empty'} search pagination was not stable; `
          + `restarting query (${queryAttempt + 1}/${WORKDAY_QUERY_RESTARTS}) in ${delayMs}ms`,
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }

      // Keep each search query transactional: only merge its pages into the
      // cross-query set after its total and pagination have been verified.
      for (const posting of queryPostings) {
        if (allPostings.some((p) => p.externalPath === posting.externalPath)) continue;

        // Workday search matches arbitrary posting fields, so every result
        // still needs a location-only Swiss check, including country searches.
        // Location may be in locationsText, a later bullet field, or a country
        // field; don't assume bulletFields[0] is the location.
        if (!isSwissWorkdayListing(posting)) continue;
        allPostings.push({ ...posting, brand });
      }
      // The unfiltered query is the whole board: keep what is needed to prove,
      // later, that the board has no Swiss posting at all.
      if (searchText === '' && boardEvidence) {
        boardEvidence.board = {
          site,
          declaredTotal: queryExpectedTotal,
          fetched: queryPostingsFetched,
          identifiable: queryPostings.length,
          facets: queryFacets,
          laterFacets: queryLaterFacets,
          rows: queryPostings,
        };
      }
      queryCompleted = true;
      break;
    }
    if (!queryCompleted) {
      throw new Error(`Workday ${brand} ${searchText || 'empty'} search did not complete`);
    }
  }

  return allPostings;
}

async function fetchJobDetail(site, externalPath, requestContext) {
  return fetchJson(`${WORKDAY_API_BASE}/${site}${externalPath}`, { requestContext }, `${WORKDAY_API_BASE}/${site}`);
}

export function assertWorkdayPage(data, {
  brand = 'Capri Holdings',
  searchText = '',
  offset = 0,
  expectedTotal,
} = {}) {
  if (!data || !Array.isArray(data.jobPostings)) {
    throw new Error(
      `Workday ${brand} ${searchText || 'empty'} search returned a malformed page at offset ${offset}`,
    );
  }
  const rawTotal = data.total;
  const rawTotalText = typeof rawTotal === 'string' ? rawTotal.trim() : '';
  const hasNumericTotal = (typeof rawTotal === 'number' && Number.isFinite(rawTotal))
    || (typeof rawTotal === 'string' && /^\d+$/.test(rawTotalText));
  let declaredTotal = hasNumericTotal ? Number(rawTotal) : NaN;
  if (!hasNumericTotal || !Number.isInteger(declaredTotal) || declaredTotal < 0) {
    throw new Error(
      `Workday ${brand} ${searchText || 'empty'} search returned an invalid total `
      + `${rawTotal ?? '?'} at offset ${offset}`,
    );
  }
  // Capri's Workday endpoint currently returns `total: 0` on every non-zero
  // offset while still returning a full page of distinct postings. Page 0's
  // total remains stable and is the authoritative query bound. Treat only
  // that internally contradictory later-page zero as an omitted total; all
  // other drift still fails closed.
  if (
    expectedTotal > 0
    && offset > 0
    && declaredTotal === 0
    && data.jobPostings.length > 0
  ) {
    declaredTotal = expectedTotal;
  }
  if (expectedTotal !== undefined && declaredTotal !== expectedTotal) {
    const error = new Error(
      `Workday ${brand} ${searchText || 'empty'} search changed its total from `
      + `${expectedTotal} to ${declaredTotal} at offset ${offset}`,
    );
    error.code = 'WORKDAY_TOTAL_CHANGED';
    throw error;
  }
  return { jobPostings: data.jobPostings, declaredTotal, facets: data.facets };
}

async function fetchWorkdayPage(apiUrl, body, context, requestContext) {
  let retries = 0;
  while (true) {
    const data = await fetchJson(apiUrl, { method: 'POST', body, requestContext }, context.apiBase);
    try {
      return assertWorkdayPage(data, context);
    } catch (error) {
      if (error?.code !== 'WORKDAY_TOTAL_CHANGED' || retries >= WORKDAY_TOTAL_DRIFT_RETRIES) {
        throw error;
      }
      retries += 1;
      const delayMs = WORKDAY_TOTAL_DRIFT_RETRY_DELAY_MS * retries;
      console.warn(
        `⚠️ Workday ${context.brand} ${context.searchText || 'empty'} search total drift at `
        + `offset ${context.offset}; retrying page (${retries}/${WORKDAY_TOTAL_DRIFT_RETRIES}) `
        + `in ${delayMs}ms`,
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export function assertUniqueWorkdayPostings(
  jobPostings,
  { brand = 'Capri Holdings', searchText = '', offset = 0, seen = new Set() } = {},
) {
  for (const posting of jobPostings) {
    const identity = workdayPostingIdentity(posting);
    if (!identity) {
      throw new Error(
        `Workday ${brand} ${searchText || 'empty'} search returned a posting without an identity `
        + `at offset ${offset}`,
      );
    }
    if (seen.has(identity)) {
      const error = new Error(
        `Workday ${brand} ${searchText || 'empty'} search repeated posting identity `
        + `${identity} at offset ${offset}`,
      );
      error.code = 'WORKDAY_PAGINATION_REPEATED';
      throw error;
    }
    seen.add(identity);
  }
  return seen;
}

function workdayPostingIdentity(posting) {
  return typeof posting?.externalPath === 'string'
    ? normalizeSpace(posting.externalPath)
    : '';
}

/**
 * Workday has occasionally returned a row without the path needed to fetch
 * its detail page. Keep the source row in the pagination count, but exclude
 * it from the detail-fetch set so one malformed posting cannot kill the
 * complete brand crawl.
 */
export function filterIdentifiableWorkdayPostings(
  jobPostings,
  { brand = 'Capri Holdings', searchText = '', offset = 0 } = {},
) {
  const identifiablePostings = [];
  for (const [index, posting] of jobPostings.entries()) {
    if (!workdayPostingIdentity(posting)) {
      throw new Error(
        `Workday ${brand} ${searchText || 'empty'} search row ${index} at offset ${offset} `
        + 'has no externalPath identity required to fetch and classify its detail.',
      );
    }
    identifiablePostings.push(posting);
  }
  return identifiablePostings;
}

/**
 * Fetch all Swiss Capri Holdings jobs across both brand sites.
 */
/**
 * Description fields of one posting: the Workday `jobDescription` text in its
 * own language. The runner used to write an Italian company blurb of its own
 * into `descriptionByLocale.it` of every job ("Posizione aperta presso <brand>
 * (Capri Holdings) a …"), which the source never published.
 * Under the shared word floor (50 words) nothing is emitted: the merge keeps
 * the stored source body, or the job is not published this run.
 */
export function buildCapriDescriptionFields(title, descriptionText, brand, city) {
  // Only the posting's own text over the shared word floor: nothing under it
  // (the merge keeps the stored source body, or omits the job this run).
  return sourceLocaleDescription(meetsSourceBodyFloor(descriptionText) ? descriptionText : '');
}

// Fossil of the removed Italian builder in stored jobs (see source-locale-description.mjs).
const CAPRI_IT_BLURB_RE = /^Posizione aperta presso [\s\S]*\(Capri Holdings\)[\s\S]*gruppo globale della moda di lusso/;

/** Remove the fabricated Italian blurb from a stored job. */
export function dropCapriFabricatedText(job) {
  return dropFabricatedLocaleText(job, 'it', CAPRI_IT_BLURB_RE);
}

const CAPRI_COUNTRY_FACET = 'locationHierarchy1';
const SWISS_COUNTRY_LABEL_RE = /\b(?:switzerland|schweiz|suisse|svizzera)\b/i;

function capriCountryFacetLeaves(facets) {
  let found = null;
  const walk = (nodes) => {
    for (const node of Array.isArray(nodes) ? nodes : []) {
      if (!node || typeof node !== 'object') continue;
      if (node.facetParameter === CAPRI_COUNTRY_FACET && Array.isArray(node.values)) {
        found = node.values;
        return;
      }
      if (Array.isArray(node.values)) walk(node.values);
      if (found) return;
    }
  };
  walk(facets);
  return found && found.length > 0 && found.every((v) => v && typeof v === 'object' && !Array.isArray(v.values))
    ? found
    : null;
}

/** `label -> count` of the country facet, or null when it is not a labeled list. */
function capriCountryFacetCounts(facets) {
  const leaves = capriCountryFacetLeaves(facets);
  if (!leaves) return null;
  const counts = new Map();
  for (const leaf of leaves) {
    const label = typeof leaf.descriptor === 'string' ? leaf.descriptor.trim() : '';
    if (!label || counts.has(label)) return null;
    if (!Number.isSafeInteger(leaf.count) || leaf.count < 0) return null;
    counts.set(label, leaf.count);
  }
  return counts;
}

/**
 * Extra country memberships a row may legitimately add to the facet sum: a
 * "N Locations" roll-up counts once per country, at most N - 1 more than a
 * single-country row. A roll-up whose N is unreadable adds none (fail-closed).
 */
function multiLocationExtra(signal) {
  const n = Number((String(signal).match(/\b(\d+)\s+locations?\b/i) || [])[1]);
  return Number.isSafeInteger(n) && n > 1 ? n - 1 : 0;
}

/** The country facet node itself (its `values` may be empty), or null. */
function capriCountryFacetNode(facets) {
  let found = null;
  const walk = (nodes) => {
    for (const node of Array.isArray(nodes) ? nodes : []) {
      if (found || !node || typeof node !== 'object') continue;
      if (node.facetParameter === CAPRI_COUNTRY_FACET && Array.isArray(node.values)) found = node;
      else if (Array.isArray(node.values)) walk(node.values);
    }
  };
  walk(facets);
  return found;
}

/**
 * A board that states zero postings: declared total, rows read and rows with
 * identity are all 0, and the country facet is present and explicitly empty.
 * A missing facet, a facet that still lists countries, or any row contradicts
 * it and leaves the zero unproven.
 */
function provesCapriBoardIsEmpty(board) {
  if (board.fetched !== 0 || board.identifiable !== 0) return false;
  if (board.rows !== undefined && (!Array.isArray(board.rows) || board.rows.length !== 0)) return false;
  const facet = capriCountryFacetNode(board.facets);
  return Boolean(facet) && facet.values.length === 0;
}

/**
 * True only when the whole unfiltered board was enumerated and the employer's
 * own country facet states that no posting is in Switzerland. Every condition
 * is a fail-closed one:
 *  - the board was read whole (rows = declared total = rows with identity);
 *  - the country facet is a list of LABELED countries with numeric counts, none
 *    of them Switzerland with postings, whose sum covers the board total and
 *    exceeds it by no more than the "N Locations" roll-ups can explain;
 *  - no listing row carries an explicit Swiss signal of its own (a row the
 *    facet could be masking);
 *  - a later page that reports facets of its own must report the same country
 *    counts as page 0 (Workday sends an empty `facets` on later pages: that is
 *    no information, not a disagreement).
 * Anything else leaves the zero unproven and the stored slice untouched.
 *
 * @param {{ declaredTotal?: number, fetched?: number, identifiable?: number, facets?: unknown, laterFacets?: unknown[], rows?: object[] }|undefined} board
 */
export function provesCapriBoardHasNoSwissPosting(board) {
  const total = board?.declaredTotal;
  if (total === 0) return provesCapriBoardIsEmpty(board);
  if (!Number.isSafeInteger(total) || total <= 0) return false;
  if (board.fetched !== total || board.identifiable !== total) return false;
  const rows = board.rows;
  if (!Array.isArray(rows) || rows.length !== total) return false;
  const counts = capriCountryFacetCounts(board.facets);
  if (!counts) return false;

  let covered = 0;
  for (const [label, count] of counts) {
    const swiss = SWISS_COUNTRY_LABEL_RE.test(label) || /\bCH\b/.test(label)
      || isSwissLocationText(label) || isChCountry(label);
    if (swiss && count !== 0) return false;
    if (count > total) return false;
    covered += count;
  }

  let extra = 0;
  for (const row of rows) {
    const signal = getWorkdayListingLocationSignal(row);
    // The row's own place decides, not a Swiss-looking word elsewhere in its
    // text ("Vienna ... Graben" is Vienna): its primary location field, or every
    // location field for a "N Locations" roll-up, or an explicit Swiss country.
    const multi = isWorkdayMultiLocation(signal);
    const places = (multi
      ? getWorkdayLocationCandidates(row)
      : [row.locationsText, row.locationText, row.location, row.primaryLocation, (row.bulletFields || [])[0]]
        .map(stringifyWorkdayLocationField).filter(Boolean));
    if (hasWorkdaySwissCountry(row, signal) || places.some((place) => isSwissLocation(place))) return false;
    if (isWorkdayMultiLocation(signal)) extra += multiLocationExtra(signal);
  }
  if (covered < total || covered > total + extra) return false;

  for (const later of Array.isArray(board.laterFacets) ? board.laterFacets : []) {
    if (Array.isArray(later) && later.length === 0) continue;
    if (later === undefined || later === null) continue;
    const laterCounts = capriCountryFacetCounts(later);
    if (!laterCounts || laterCounts.size !== counts.size) return false;
    for (const [label, count] of counts) {
      if (laterCounts.get(label) !== count) return false;
    }
  }
  return true;
}

export async function fetchCapriHoldingsJobs() {
  const contexts = new Map();
  try {
    return await fetchCapriHoldingsJobsWithContexts(contexts);
  } finally {
    await Promise.all([...contexts.values()].map((context) => context.close()));
  }
}

async function fetchCapriHoldingsJobsWithContexts(contexts) {
  console.log(`🔍 Fetching Capri Holdings jobs from Workday API`);
  console.log(`   Tenant: capri.wd1.myworkdayjobs.com`);
  console.log(`   Sites: ${WORKDAY_SITES.map((s) => s.site).join(', ')}\n`);

  const allSwissListings = [];
  const boardEvidences = [];

  for (const { site, brand } of WORKDAY_SITES) {
    console.log(`  🏷️  Querying ${brand} (${site})...`);
    const requestContext = createWorkdayRequestContext(`${WORKDAY_API_BASE}/${site}`);
    contexts.set(site, requestContext);
    const boardEvidence = {};
    boardEvidences.push(boardEvidence);
    const listings = await listSwissJobsWithContext(site, brand, requestContext, boardEvidence);
    console.log(`     Swiss-location candidates found: ${listings.length}`);
    // Tag with site for detail fetching
    for (const l of listings) l._site = site;
    allSwissListings.push(...listings);
  }

  console.log(`\n  📋 Total Swiss-location candidates across all brands: ${allSwissListings.length}`);

  // The employer's own country facet over the whole enumerated board settles
  // it: no posting is Swiss, so any row the listing predicate let through as a
  // "candidate" is a false positive by construction and its detail is not read.
  // Without the proof of EVERY queried site nothing changes: candidates are
  // classified one by one and a zero stays a bare [] (the stored slice is kept).
  if (boardEvidences.length > 0 && boardEvidences.every((e) => provesCapriBoardHasNoSwissPosting(e.board))) {
    const evidence = `Capri Workday ${boardEvidences.map((e) => `${e.board.site} board enumerated ${e.board.fetched}/${e.board.declaredTotal}`).join(', ')}; country facet lists no Switzerland`;
    console.log(`  ✅ ${evidence}`);
    return markAuthoritativeEmptySnapshot([], evidence);
  }
  if (allSwissListings.length === 0) return [];

  const crawledAt = crawledAtFromObservation(new Date());
  if (!crawledAt) return [];

  const jobs = [];
  for (const listing of allSwissListings) {
    const externalPath = listing.externalPath;
    if (!externalPath) throw new Error(`Capri Holdings Workday Swiss listing is missing externalPath ID (${listing.brand || 'unknown brand'}).`);

    console.log(`  📄 Fetching detail: ${listing.title} [${listing.brand}]`);
    const detail = await fetchJobDetail(listing._site, externalPath, contexts.get(listing._site));
    const info = detail?.jobPostingInfo || {};
    const title = normalizeSpace(info.title || listing.title || '');
    if (!title || title.length < 3) {
      throw new Error(`Capri Holdings Workday candidate ${externalPath} has no usable title (${listing.brand || 'unknown brand'}).`);
    }

    const listingLocationSignal = getWorkdayListingLocationSignal(listing);
    const resolved = resolveWorkdayLocation(listing, info);
    const {
      countryDesc,
      countryIsSwiss,
      locationRaw,
      canton,
      resolvedSwissSignal,
    } = resolved;
    const city = resolveWorkdayCity(listing, info);

    // Double-check this is actually a Swiss job using authoritative country
    // data when present, otherwise the location-only all-canton matcher.
    if (countryDesc && !countryIsSwiss) {
      if (isLocationExplicitlyForeign(countryDesc)) {
        console.log(`     ⏭️  Skipped — explicit foreign country (${countryDesc})`);
        continue;
      }
      throw new Error(`Capri Holdings Workday candidate ${externalPath} has an unrecognized country signal: ${countryDesc}.`);
    }
    if (locationRaw && isLocationExplicitlyForeign(locationRaw)) {
      console.log(`     ⏭️  Skipped — explicit foreign location (${locationRaw})`);
      continue;
    }
    if (!resolvedSwissSignal || !canton) {
      throw new Error(`Capri Holdings Workday candidate ${externalPath} has no verifiable Swiss locality/canton: ${locationRaw || countryDesc || 'n/a'}.`);
    }
    if (!city) {
      throw new Error(`Capri Holdings Workday candidate ${externalPath} has no concrete Swiss city: ${locationRaw || countryDesc || 'n/a'}.`);
    }

    const descriptionHtml = info.jobDescription || '';
    const descriptionText = stripHtml(descriptionHtml);
    const publicUrl = `${WORKDAY_PUBLIC_BASE}/${listing._site}${externalPath}`;
    const brand = listing.brand || 'Capri Holdings';
    const resolvedCity = city;
    const { description, descriptionByLocale, sourceLang } = buildCapriDescriptionFields(title, descriptionText, brand, resolvedCity);
    const slug = slugify(title, 'capri-holdings');
    const locationText = `${locationRaw} ${listingLocationSignal}`;
    const sourcePostalCode = getWorkdaySourceField(info, ['postalCode', 'postal_code', 'zipCode', 'zip'])
      || locationText.match(/\b\d{4}\b/)?.[0]
      || '';
    const structuredAddress = resolveSwissStructuredAddress({
      city: resolvedCity,
      canton,
      postalCode: sourcePostalCode,
      streetAddress: getWorkdaySourceField(info, ['streetAddress', 'street_address', 'addressLine1', 'address_line_1']),
    });
    const addressCity = structuredAddress.city;
    const addressCanton = structuredAddress.canton;

    jobs.push({
      url: publicUrl,
      applyUrl: publicUrl,
      title,
      company: CAPRI_COMPANY_NAME,
      companyKey: CAPRI_KEY,
      location: addressCity,
      canton: addressCanton,
      country: 'CH',
      addressLocality: addressCity,
      addressRegion: addressCanton,
      addressCountry: 'CH',
      postalCode: structuredAddress.postalCode,
      streetAddress: structuredAddress.streetAddress,
      description,
      descriptionByLocale,
      // Title and slug in the body's source slot, not a fixed `en`/`it`.
      ...sourceSlotTitleAndSlug(title, slug, sourceLang),
      slug,
      category: detectCategory(title),
      ...workdayPostingDateFields(detail),
      crawledAt,
      source: 'capri-holdings-workday-crawler',
      employmentType: detectEmploymentType(info.timeType || ''),
      experienceLevel: detectExperienceLevel(title),
      sourceLang,
      sector: 'Fashion / Luxury Retail',
      _brand: brand,
      _targetScope: { canton: addressCanton, location: addressCity },
    });
  }

  console.log(`\n📋 Total unique Capri Holdings Swiss jobs: ${jobs.length}`);
  return jobs;
}

/* ── Merge ─────────────────────────────────────────────────── */

function filterEmpty(obj = {}) {
  if (!obj || typeof obj !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v && String(v).trim()) out[k] = v;
  }
  return out;
}

async function mergeJobs(discoveredJobs) {
  const existing = readExistingCrawlerJobs(CAPRI_KEY, DATA_JOBS);
  const allJobs = Array.isArray(existing) ? [...existing] : [];
  const nonCapriJobs = allJobs.filter((j) => !isCapriJob(j));
  const existingCapriJobs = allJobs.filter(isCapriJob);
  const fossils = existingCapriJobs.filter((job) => dropCapriFabricatedText(job)).length;
  if (fossils > 0) console.log(`  🧹 Dropped the fabricated Italian Capri blurb from ${fossils} stored job(s); they will be retranslated`);
  // Under the shared word floor the builder emits no body: keep the stored
  // source body (fossils already dropped above), or omit the job this run.
  const withBody = keepStoredSourceBodies(discoveredJobs, existingCapriJobs, (url) => extractStableJobId(url) || url);
  if (withBody.length < discoveredJobs.length) {
    console.log(`  ⏭️ ${discoveredJobs.length - withBody.length} job(s) without a source body over the word floor: not published this run`);
  }
  discoveredJobs = withBody;

  const existingKeys = new Set(
    existingCapriJobs.map((j) => extractStableJobId(j?.url)).filter(Boolean)
  );
  const discoveredKeys = new Set(
    discoveredJobs.map((j) => extractStableJobId(j?.url)).filter(Boolean)
  );
  const added = [...discoveredKeys].filter((k) => !existingKeys.has(k)).length;
  const updated = [...discoveredKeys].filter((k) => existingKeys.has(k)).length;
  const removed = [...existingKeys].filter((k) => !discoveredKeys.has(k)).length;

  // mergePreserveLocaleData matches on the stable trailing job id extracted
  // from the URL (falls back to the normalized full URL when no stable
  // token is found), so a vendor title/slug rewrite no longer orphans the
  // job's previousSlugs/previousSlugsByLocale/firstSeenAt history the way
  // the previous exact-URL-keyed merge did (issue #3699).
  const merged = mergePreserveLocaleData(existingCapriJobs, discoveredJobs).map((job) => ({
    ...job,
    company: CAPRI_COMPANY_NAME,
    companyKey: CAPRI_KEY,
    country: 'CH',
    source: 'capri-holdings-workday-crawler',
  }));
  // Non-source slots the merge kept that are not in their own language go
  // back to the translation pipeline.
  for (const job of merged) dropStaleLocaleDescriptions(job);

  const final = [...nonCapriJobs, ...merged];
  writeJsonAtomic(DATA_JOBS, final);
  fs.mkdirSync(path.dirname(PUBLIC_JOBS), { recursive: true });
  writeJsonAtomic(PUBLIC_JOBS, final);
  console.log(`\n📦 Merge: ➕${added} 🔄${updated} 🗑️${removed} 📊${final.length}`);
  return { added, updated, removed, total: final.length };
}

/* ── Adapter ───────────────────────────────────────────────── */

function updateAdapterConfig() {
  const adapterPath = path.join(ADAPTERS_DIR, `${CAPRI_KEY}.json`);
  const adapter = fs.existsSync(adapterPath)
    ? JSON.parse(fs.readFileSync(adapterPath, 'utf-8'))
    : {};

  Object.assign(adapter, {
    companyKey: CAPRI_KEY,
    companyName: CAPRI_COMPANY_NAME,
    companyHost: CAPRI_HOST,
    enabled: true,
    priority: Math.max(adapter.priority || 0, 10),
    crawlerModes: ['api'],
    seedUrls: WORKDAY_SITES.map((s) => `${WORKDAY_PUBLIC_BASE}/${s.site}`),
    notes: `Workday API at capri.wd1.myworkdayjobs.com — ${WORKDAY_SITES.map((s) => s.brand).join(' + ')}. Swiss positions (Mendrisio TI logistics hub).`,
    updatedAt: new Date().toISOString(),
  });

  fs.mkdirSync(path.dirname(adapterPath), { recursive: true });
  fs.writeFileSync(adapterPath, JSON.stringify(adapter, null, 2) + '\n');
}

/* ── Post-processing ──────────────────────────────────────── */

function postProcessCapriJobs() {
  if (!fs.existsSync(DATA_JOBS)) return;
  const raw = readJsonFile(DATA_JOBS);
  const jobs = Array.isArray(raw) ? raw : [];
  let fixed = 0;
  for (const j of jobs) {
    if (!isCapriJob(j)) continue;
    if (j.company !== CAPRI_COMPANY_NAME) { j.company = CAPRI_COMPANY_NAME; fixed++; }
    j.companyKey = CAPRI_KEY;
    j.country = 'CH';
    if (!j.canton && j.location) {
      j.canton = inferCanton(j.location);
      if (j.canton) fixed++;
    }
  }
  if (fixed > 0) {
    writeJsonAtomic(DATA_JOBS, jobs);
    writeJsonAtomic(PUBLIC_JOBS, jobs);
    console.log(`🔧 Post-processed ${fixed} Capri Holdings jobs.`);
  }
}

/* ── Stats & Validation ────────────────────────────────────── */

function logStats(beforeSnapshot = new Map()) {
  if (!fs.existsSync(DATA_JOBS)) {
    console.log('ℹ️ jobs.json not found — no stats available.');
    return { total: 0 };
  }
  const raw = readJsonFile(DATA_JOBS);
  const allJobs = Array.isArray(raw) ? raw : [];
  const jobs = allJobs.filter(isCapriJob);

  console.log(`\n📊 === Capri Holdings Job Stats ===`);
  console.log(`  👜 Total Capri Holdings jobs: ${jobs.length}`);
  if (jobs.length > 0) {
    for (const job of jobs) {
      console.log(`     - ${job.title} (${job.location || 'unknown'}, ${job.canton || '??'}) [${job._brand || 'Capri'}]`);
    }
  }
  console.log('');

  const afterSnapshot = snapshotJobSlugs(jobs);
  const crawlDiff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(crawlDiff, 'Capri Holdings');
  writeCrawlChangeSummaryToGH(crawlDiff, 'Capri Holdings');

  return { total: jobs.length, crawlDiff };

}

function validateLocaleCoverage() {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_CAPRI_HOLDINGS_STRICT',
    label: 'Capri Holdings',
    dataJobsPath: DATA_JOBS,
    isTargetJob: isCapriJob,
    locales: LOCALES,
    isTrustedDomain,
    untrustedDomainReason: 'url_not_capri_domain',
    failWhenNoJobs: false,
    noJobsMessage: 'No Capri Holdings Swiss jobs found — the company may not have active Swiss openings.',
    maxToleratedMissingDescriptions: 5,
  });
}

async function rewriteStoredJobsWithoutThinSource(storedJobs) {
  return rewritePreparedStoredJobs({
    prepare: (jobs) => jobs,
    storedJobs,
    companyKey: CAPRI_KEY,
    companyLabel: CAPRI_COMPANY_NAME,
    write: (jobs, options) => writeJobsCrawlerSliceVerified(CAPRI_KEY, jobs, {
      isTargetJob: isCapriJob,
      ...options,
    }),
    assemble: () => assembleJobsDataset(),
  });
}

/**
 * Preserve the response/no-response distinction in Capri's custom-main exit.
 *
 * @param {unknown} error
 * @returns {'retryable-http-response'|'connection-level-fetch'|'workday-rate-limit-cooldown'|null}
 */
export function classifyCapriFetchAbortKind(error) {
  if (isWorkdayCooldownError(error)) return WORKDAY_COOLDOWN_ABORT_KIND;
  if (error instanceof WorkdayRateLimitError || isRetryBudgetExhausted(error)) {
    return 'retryable-http-response';
  }
  if (isConnectionLevelFetchError(error)) return 'connection-level-fetch';
  return null;
}

/* ── Main ──────────────────────────────────────────────────── */
async function main() {
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(CAPRI_KEY, 'Capri Holdings');
  console.log('═══════════════════════════════════════════════');
  console.log('  Capri Holdings — Dedicated Crawler');
  console.log(`  Brand sites: ${WORKDAY_SITES.map((s) => s.brand).join(', ')}`);
  console.log('  ATS: Workday (capri.wd1.myworkdayjobs.com)');
  console.log('═══════════════════════════════════════════════\n');

    const _beforeSnapshot = snapshotJobSlugs(readExistingCrawlerJobs(CAPRI_KEY, DATA_JOBS).filter(isCapriJob))

  // Phase 1: Fetch jobs from Workday API
  let discoveredJobs;
  try {
    discoveredJobs = await fetchCapriHoldingsJobs();
  } catch (err) {
    const abortKind = classifyCapriFetchAbortKind(err);
    // Send the deliberate pre-request exit to the shared summary/log boundary.
    if (!abortKind || abortKind === WORKDAY_COOLDOWN_ABORT_KIND) throw err;
    const retryBudgetExhausted = abortKind === 'retryable-http-response';
    markCrawlerSummaryAbortKind(abortKind);
    console.log(
      retryBudgetExhausted
        ? `\n⚠️ Capri Holdings: retryable HTTP response exhausted its retry budget (${err?.message || err}). Keeping existing jobs (no de-index).`
        : `\n⚠️ Capri Holdings: connection-level fetch failure after retries + proxy fallback (${err?.message || err}). Keeping existing jobs (no de-index).`,
    );
    await rewriteStoredJobsWithoutThinSource(
      readExistingCrawlerJobs(CAPRI_KEY, DATA_JOBS).filter(isCapriJob),
    );
    return;
  }

  if (discoveredJobs.length === 0 && isAuthoritativeEmptySnapshot(discoveredJobs)) {
    // The board proof held in this very run: hand the stamped zero to the
    // shared pipeline, the one place that retires stored jobs on a proven zero.
    console.log('\n✅ Capri Holdings: the Workday board proves zero Swiss postings.');
    await runStandardCrawlerPipeline({
      companyKey: CAPRI_KEY,
      companyLabel: CAPRI_COMPANY_NAME,
      root: ROOT,
      fetchJobs: async () => discoveredJobs,
      isCompanyJob: isCapriJob,
      isTrustedDomain,
      defaultSourceLang: 'en',
    });
    return;
  }

  if (discoveredJobs.length === 0) {
    console.log('\n⚠️ No Swiss Capri Holdings jobs discovered.');
    console.log('   The Workday API may have no Swiss openings currently.');
    console.log('   Keeping valid existing jobs and quarantining thin-source rows.');
    await rewriteStoredJobsWithoutThinSource(
      readExistingCrawlerJobs(CAPRI_KEY, DATA_JOBS).filter(isCapriJob),
    );
    const stats = logStats(_beforeSnapshot);
  const crawlDiff = stats.crawlDiff;
    writeCrawlChangeSummaryToGH(computeCrawlDiff(_beforeSnapshot, new Map()), 'Capri Holdings');
    return;
  }

  // Phase 2: Update adapter config
  updateAdapterConfig();

  // Phase 3: Merge into data/jobs.json
  await mergeJobs(discoveredJobs);

  // Phase 4: Run base crawler for AI localization (DE/FR translations)
  console.log('\n🌐 Running base crawler for AI localization...');
  await runDedicatedBaseCrawler({
    root: ROOT,
    companyKeys: CAPRI_KEY,
    localizeOnlyCompanyKeys: CAPRI_KEY,
    forceLocalizeKeys: CAPRI_KEY,
    disableWorkdayForce: true,
    localizeExistingOnly: true,
    extraEnv: {
      JOBS_CRAWLER_MAX_JOB_LINKS: '100000',
      JOBS_CRAWLER_MAX_GENERIC_DETAIL_PAGES: '100000',
    },
  });

  // Phase 5: Post-process
  postProcessCapriJobs();

  // Phase 6: Stats & validation
  const stats = logStats(_beforeSnapshot);
  const crawlDiff = stats.crawlDiff;
  if (stats.total > 0) {
    validateLocaleCoverage();
  } else {
    console.log('ℹ️ No Capri Holdings Swiss jobs found after crawl. Exiting OK.');
  }

  console.log('\n✅ Capri Holdings crawler complete.');

  // Write per-crawler slice and reassemble
  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isCapriJob) : [];
  writeJobsCrawlerSlice(CAPRI_KEY, _sliceJobs, { observedJobs: discoveredJobs });
  writeSummaryCrawlerSlice({
    key: CAPRI_KEY,
    label: 'Capri Holdings',
    generatedAt: new Date().toISOString(),
    total: _sliceJobs.length,
    newCount: crawlDiff.newJobs.length,
    updatedCount: crawlDiff.updatedJobs.length,
    removedCount: crawlDiff.removedJobs.length,
    unchangedCount: crawlDiff.unchangedCount,
    durationMs: _durationMs,
    avgDurationMs: _durationMs,
    durationHistory: [_durationMs],
    newJobs: crawlDiff.newJobs.slice(0, 30),
    updatedJobs: crawlDiff.updatedJobs.slice(0, 30),
    removedJobs: crawlDiff.removedJobs.slice(0, 30),
    unchangedJobs: (crawlDiff.unchangedJobs || []).slice(0, 30),
  });
  await assembleJobsDataset();
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch((err) => exitCrawlerOnError(err, 'Capri Holdings'));
}
