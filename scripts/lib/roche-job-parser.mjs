#!/usr/bin/env node
/**
 * Roche job parser — Workday API fetcher and job builder.
 *
 * Source: https://roche.wd3.myworkdayjobs.com/roche-ext
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllRocheJobs()  — Fetch and parse all jobs
 *   - isRocheJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()    — Validate URLs belong to this company
 *   - slugify() / stripHtml() — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { detectLang, isLocationExplicitlyForeign } from './dedicated-crawler-common.mjs';
import {
  createCrawlerDetailSnapshotFailure,
  fetchHtml,
  normalizeDescriptionBullets,
  slugify,
  stripHtml,
} from './crawler-template.mjs';
import { inferSwissTargetCanton, isSwissLocationText } from './target-swiss-locations.mjs';
import {
  buildWorkdayApiBase,
  fetchWorkdayJobs,
  fetchWorkdayJobDetailParts,
  workdayPostingDateFields,
  extractWorkdayJobIdentity,
  WorkdayAuthError,
  WorkdayRateLimitError,
} from './ats-clients/workday-client.mjs';
import { fetchWorkdayPrimarySwissLocation, fetchWorkdaySwissCanton } from './workday-swiss-job-parser-common.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { MAX_RETRY_AFTER_MS } from './transient-fetch.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const ROCHE_KEY = 'roche';
export const ROCHE_COMPANY_NAME = 'Roche';
export const ROCHE_COMPANY_DOMAIN = 'roche.com';
export const ROCHE_HOST = 'roche.wd3.myworkdayjobs.com';

const WORKDAY_TENANT_HOST = 'roche.wd3.myworkdayjobs.com';
const WORKDAY_SITE_PATH = 'roche-ext';
const CAREER_URL = `https://${WORKDAY_TENANT_HOST}/${WORKDAY_SITE_PATH}`;
const WORKDAY_API_BASE = buildWorkdayApiBase(WORKDAY_TENANT_HOST, WORKDAY_SITE_PATH);
const ROCHE_CAREERS_SEARCH_URL = 'https://careers.roche.com/global/en/search-results';
const ROCHE_CAREERS_JOB_URL = 'https://careers.roche.com/global/en/job';
const ROCHE_PORTAL_SWISS_COUNTRY = 'Switzerland';
const ROCHE_PORTAL_PAGE_DELAY_MS = 1000;
const ROCHE_PORTAL_SNAPSHOT_MAX_ATTEMPTS = 3;
const ROCHE_PORTAL_FALLBACK_MAX_BUDGET_MS = 120 * 60 * 1000;
const ROCHE_PORTAL_MAX_REQUEST_TIMEOUT_MS = 20000;
const ROCHE_PORTAL_FETCH_MAX_RETRIES = 3;
const ROCHE_PORTAL_MAX_PAGES = 100000;

// Switzerland country facet — standard Workday country UUID used across most tenants.
// It is NOT enforced by the Roche tenant: the published slice carried 540/862
// rows from Hyderabad, Penzberg, Mannheim… (#9508 FU-2026-09-22-018), so every
// listing must also prove Swiss membership below.
const SWISS_LOCATION_IDS = ['187134fccb084a0ea9b4b95f23890dbe'];

// Roche Swiss sites that Workday names by locality rather than by BFS
// municipality: Rotkreuz is a village of Risch (ZG), so the generic Swiss
// resolver cannot recognise the bare name.
const ROCHE_SWISS_LOCALITY_CANTONS = new Map([
  ['rotkreuz', 'ZG'],
]);

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function isRochePortalSwissCountry(value) {
  return normalizeSpace(value).toLowerCase() === ROCHE_PORTAL_SWISS_COUNTRY.toLowerCase();
}

function isTrustedRocheCareersUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'https:'
      && url.hostname.toLowerCase() === 'careers.roche.com'
      && url.pathname.startsWith('/global/en/');
  } catch {
    return false;
  }
}

function parseEmbeddedObject(source, marker, label) {
  const markerIndex = source.indexOf(marker);
  if (markerIndex < 0) throw new Error(`Roche portal ${label} marker is missing`);
  const start = source.indexOf('{', markerIndex + marker.length);
  if (start < 0) throw new Error(`Roche portal ${label} object is missing`);

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}' && --depth === 0) {
      try {
        return JSON.parse(source.slice(start, index + 1));
      } catch (error) {
        throw new Error(`Roche portal ${label} object is not valid JSON`, { cause: error });
      }
    }
  }
  throw new Error(`Roche portal ${label} object is incomplete`);
}

function rochePortalListingFailure(message, discoveredCount = 0, cause) {
  const error = new Error(`Roche official listing snapshot incomplete: ${message}`, cause ? { cause } : undefined);
  error.specListingFailure = true;
  error.specDiscoveredCount = Number.isSafeInteger(discoveredCount) && discoveredCount >= 0
    ? discoveredCount
    : 0;
  return error;
}

function rochePortalDetailFailure(message, candidateCount, cause) {
  const error = createCrawlerDetailSnapshotFailure(
    `Roche official job detail snapshot incomplete: ${message}`,
    candidateCount,
    1,
  );
  if (cause) error.cause = cause;
  return error;
}

function rocheExternalPathFromApplyUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const sitePrefix = `/${WORKDAY_SITE_PATH}`;
    const applySuffix = '/apply';
    if (
      url.protocol !== 'https:'
      || url.hostname.toLowerCase() !== WORKDAY_TENANT_HOST
      || url.search
      || url.hash
      || !url.pathname.startsWith(`${sitePrefix}/job/`)
      || !url.pathname.endsWith(applySuffix)
    ) return '';
    const externalPath = url.pathname.slice(sitePrefix.length, -applySuffix.length);
    return externalPath.startsWith('/job/') && externalPath.length > '/job/'.length
      ? externalPath
      : '';
  } catch {
    return '';
  }
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Roche.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isRocheJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === ROCHE_KEY ||
    key.startsWith('roche') ||
    company.includes('roche') ||
    url.includes('roche.com') ||
    url.includes('roche.wd3.myworkdayjobs.com')
  );
}

/**
 * Validate that a URL belongs to Roche's domain (incl. its Workday tenant).
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'roche.com' ||
      host.endsWith('.roche.com') ||
      host === ROCHE_HOST ||
      host.endsWith('.myworkdayjobs.com')
    );
  } catch {
    return false;
  }
}

/**
 * Canton of a Roche Workday location with positive Swiss evidence, or '' when
 * the location cannot be proven Swiss. An empty location, or a Swiss one that
 * resolves to no canton, is '' too: the Basel HQ is never a substitute (issue
 * 9842 — an `N Locations` roll-up has an empty listing location, and the old
 * Basel default published reqs worked in Warsaw, Shanghai or Madrid as `BS`).
 */
export function rocheSwissCanton(rawLocation = '') {
  const location = normalizeSpace(rawLocation);
  if (!location || isLocationExplicitlyForeign(location)) return '';
  const locality = normalizeSpace(location.split(/[,;]/, 1)[0]);
  const localityCanton = ROCHE_SWISS_LOCALITY_CANTONS.get(normalize(locality));
  if (localityCanton) return localityCanton;
  if (!isSwissLocationText(location)) return '';
  return inferSwissTargetCanton(location) || '';
}

/* ── Category Detection ────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(ingegner|engineer|entwickl)/.test(t)) return 'Ingegneria';
  if (/\b(techni|tecnic|mecanic|elektr|install)/.test(t)) return 'Tecnica';
  if (/\b(admin|segret|contab|buchhalt|account)/.test(t)) return 'Amministrazione';
  if (/\b(vendita|sales|verkauf|commerce)/.test(t)) return 'Commerciale';
  if (/\b(logist|magazz|lager|warehouse)/.test(t)) return 'Logistica';
  if (/\b(produz|operat|operator|manufactur)/.test(t)) return 'Produzione';
  if (/\b(qualit|qa|qc|quality)/.test(t)) return 'Qualità';
  if (/\b(it|software|develop|programm)/.test(t)) return 'IT';
  if (/\b(hr|human|risorse|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(market|kommunik|comunicaz)/.test(t)) return 'Marketing';
  if (/\b(finanz|finance|financ)/.test(t)) return 'Finanza';
  if (/\b(legal|giurid|recht)/.test(t)) return 'Legale';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(text = '') {
  const t = normalize(text);
  if (/\b(part.?time|teilzeit|tempo parziale|temps partiel)/.test(t)) return 'PART_TIME';
  if (/\b(full.?time|vollzeit|tempo pieno|temps plein)/.test(t)) return 'FULL_TIME';
  return 'OTHER';
}

/* ── Workday fetcher ──────────────────────────────────────────
 * Roche External careers — `roche.wd3.myworkdayjobs.com/roche-ext`.
 * Filter to Switzerland-based postings via the standard Workday country UUID.
 */
function markFetchOutcome(jobs, fetchOutcome) {
  Object.defineProperty(jobs, 'fetchOutcome', {
    value: fetchOutcome,
    enumerable: false,
  });
  return jobs;
}

function rochePortalRemainingMs(deadlineAt, onExpired) {
  const remainingMs = deadlineAt - performance.now();
  if (!Number.isFinite(deadlineAt) || remainingMs <= 0) throw onExpired();
  return remainingMs;
}

function rochePortalRequestOptions(deadlineAt, onExpired) {
  const remainingMs = rochePortalRemainingMs(deadlineAt, onExpired);
  const configuredTimeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS);
  const requestTimeoutMs = Number.isFinite(configuredTimeoutMs) && configuredTimeoutMs > 0
    ? Math.min(configuredTimeoutMs, ROCHE_PORTAL_MAX_REQUEST_TIMEOUT_MS)
    : ROCHE_PORTAL_MAX_REQUEST_TIMEOUT_MS;
  const timeoutMs = Math.max(1, Math.min(requestTimeoutMs, remainingMs));
  // Reserve the worst-case Retry-After window and request timeout per retry.
  const retries = Math.min(
    ROCHE_PORTAL_FETCH_MAX_RETRIES,
    Math.floor(Math.max(0, remainingMs - timeoutMs) / (timeoutMs + MAX_RETRY_AFTER_MS)),
  );
  return {
    timeoutMs,
    retries,
    retryBaseMs: 1000,
  };
}

function rochePortalFallbackBudgetMs() {
  const workerWatchdogMinutes = Number(process.env.CRAWLER_LAUNCH_MINUTES);
  if (!Number.isFinite(workerWatchdogMinutes) || workerWatchdogMinutes <= 0) {
    return ROCHE_PORTAL_FALLBACK_MAX_BUDGET_MS;
  }
  // Keep the full portal recovery below half the per-crawler watchdog and
  // reserve the rest for localization, validation, and slice publication.
  return Math.min(
    ROCHE_PORTAL_FALLBACK_MAX_BUDGET_MS,
    (workerWatchdogMinutes * 60 * 1000) / 2,
  );
}

async function waitWithinRochePortalBudget(delayMs, deadlineAt, onExpired) {
  const remainingMs = rochePortalRemainingMs(deadlineAt, onExpired);
  await new Promise((resolve) => setTimeout(resolve, Math.min(delayMs, remainingMs)));
  rochePortalRemainingMs(deadlineAt, onExpired);
}

async function fetchRochePortalSearchPage(offset, deadlineAt, discoveredCount = 0) {
  const url = new URL(ROCHE_CAREERS_SEARCH_URL);
  url.searchParams.set('qcountry', ROCHE_PORTAL_SWISS_COUNTRY);
  url.searchParams.set('from', String(offset));
  const requestOptions = rochePortalRequestOptions(
    deadlineAt,
    () => rochePortalListingFailure(`time budget expired before page at offset ${offset}`, discoveredCount),
  );
  const html = await fetchHtml(url.href, {
    ...requestOptions,
    headers: { Accept: 'text/html,application/xhtml+xml' },
    validateRedirectUrl: isTrustedRocheCareersUrl,
  });
  const ddo = parseEmbeddedObject(html, '"eagerLoadRefineSearch":', 'search payload');
  const rows = ddo?.data?.jobs;
  if (
    ddo?.status !== 200
    || !Number.isSafeInteger(ddo?.hits)
    || !Number.isSafeInteger(ddo?.totalHits)
    || !Array.isArray(rows)
  ) {
    throw new Error('Roche portal search payload schema did not match eagerLoadRefineSearch');
  }
  return { ddo, rows };
}

function normalizeRochePortalListing(row) {
  const externalPath = rocheExternalPathFromApplyUrl(row.applyUrl);
  if (
    !externalPath
    || !normalizeSpace(row.title)
    || normalizeSpace(row.siteType).toLowerCase() !== 'external'
    || normalizeSpace(row.jobId) !== normalizeSpace(row.reqId)
    || !normalizeSpace(row.jobSeqNo)
  ) return null;

  const portalLocation = rochePortalLocation(row);
  const posting = {
    title: row.title,
    location: portalLocation.display,
    externalPath,
    jobReqId: row.reqId,
    timeType: row.type,
    datePosted: row.postedDate,
  };
  const id = extractWorkdayJobIdentity(posting, {
    apiBase: WORKDAY_API_BASE,
    company: ROCHE_COMPANY_NAME,
  });
  return {
    title: id.title,
    location: id.location,
    url: id.applyUrl,
    ...workdayPostingDateFields(posting),
    externalPath: id.externalPath,
    jobReqId: id.jobReqId,
    timeType: row.type,
    officialPortalRow: row,
  };
}

function rochePortalLocation(row = {}) {
  const city = normalizeSpace(row.city);
  const state = normalizeSpace(row.state);
  const country = normalizeSpace(row.country);
  const cityState = normalizeSpace(row.cityState);
  const cityStateCountry = normalizeSpace(row.cityStateCountry);
  const location = normalizeSpace(row.location);
  const structuredLocation = cityStateCountry || cityState || location;
  // Keep the source state as a location fallback without folding it into a
  // synthetic city label; evidence retains its separate region field.
  const evidence = city
    ? [city, state, country].filter(Boolean).join(', ')
    : state
      ? [structuredLocation, state, country].filter(Boolean).join(', ')
      : structuredLocation || country;
  const display = city || cityState || cityStateCountry || location || state;
  return { evidence, display };
}

async function fetchRocheOfficialPortalSnapshot(deadlineAt) {
  let firstPage;
  try {
    firstPage = await fetchRochePortalSearchPage(0, deadlineAt);
  } catch (cause) {
    throw rochePortalListingFailure('the first search page could not be verified', 0, cause);
  }

  const totalHits = firstPage.ddo.totalHits;
  const pageSize = firstPage.rows.length;
  if (
    totalHits <= 0
    || pageSize <= 0
    || pageSize > totalHits
    || firstPage.ddo.hits !== pageSize
    || Math.ceil(totalHits / pageSize) > ROCHE_PORTAL_MAX_PAGES
  ) {
    throw rochePortalListingFailure('the first page did not prove a positive, paginatable result set');
  }

  const rows = [];
  let swissListingCount = 0;
  const seenReqIds = new Set();
  for (let offset = 0; offset < totalHits; offset += pageSize) {
    let page = firstPage;
    if (offset > 0) {
      try {
        page = await fetchRochePortalSearchPage(offset, deadlineAt, swissListingCount);
      } catch (cause) {
        throw rochePortalListingFailure(`page at offset ${offset} could not be verified`, swissListingCount, cause);
      }
      await waitWithinRochePortalBudget(
        ROCHE_PORTAL_PAGE_DELAY_MS,
        deadlineAt,
        () => rochePortalListingFailure('time budget expired between listing pages', swissListingCount),
      );
    }
    rochePortalRemainingMs(
      deadlineAt,
      () => rochePortalListingFailure('time budget expired during the official listing scan', swissListingCount),
    );

    const expectedHits = Math.min(pageSize, totalHits - offset);
    if (
      page.ddo.totalHits !== totalHits
      || page.ddo.hits !== expectedHits
      || page.rows.length !== expectedHits
    ) {
      throw rochePortalListingFailure(`pagination count changed at offset ${offset}`, swissListingCount);
    }

    for (const row of page.rows) {
      const reqId = normalizeSpace(row?.reqId);
      const country = normalizeSpace(row?.country);
      if (!reqId || !country || seenReqIds.has(reqId)) {
        throw rochePortalListingFailure(`row identity/country is missing or repeated at offset ${offset}`, swissListingCount);
      }
      seenReqIds.add(reqId);

      const isSwiss = isRochePortalSwissCountry(country);
      if (isSwiss && !normalizeRochePortalListing(row)) {
        throw rochePortalListingFailure(`Swiss row ${reqId} has no verified identity, title, or official Workday detail URL`, swissListingCount);
      }
      if (isSwiss) swissListingCount += 1;
      rows.push(row);
    }
  }

  if (rows.length !== totalHits) {
    throw rochePortalListingFailure(`collected ${rows.length} of ${totalHits} reported rows`, swissListingCount);
  }
  rochePortalRemainingMs(
    deadlineAt,
    () => rochePortalListingFailure('time budget expired before the listing scan completed', swissListingCount),
  );

  return { rows, reqIds: [...seenReqIds], swissListingCount, totalHits };
}

function sameReqIdSequence(left = [], right = []) {
  return left.length === right.length && left.every((reqId, index) => reqId === right[index]);
}

async function fetchRocheOfficialPortalListings(deadlineAt) {
  // The portal exposes offset pagination without a snapshot cursor, so a
  // same-count mutation can otherwise combine pages from different listings.
  // Require two adjacent complete scans to agree on the full ordered identity
  // sequence before any part of the fallback slice can be published.
  let previousSnapshot;
  let snapshot;
  let stableSnapshot;
  for (let attempt = 0; attempt < ROCHE_PORTAL_SNAPSHOT_MAX_ATTEMPTS; attempt += 1) {
    snapshot = await fetchRocheOfficialPortalSnapshot(deadlineAt);
    if (previousSnapshot && sameReqIdSequence(previousSnapshot.reqIds, snapshot.reqIds)) {
      stableSnapshot = snapshot;
      break;
    }
    previousSnapshot = snapshot;
    if (attempt < ROCHE_PORTAL_SNAPSHOT_MAX_ATTEMPTS - 1) {
      await waitWithinRochePortalBudget(
        ROCHE_PORTAL_PAGE_DELAY_MS,
        deadlineAt,
        () => rochePortalListingFailure('time budget expired between complete listing scans', snapshot.swissListingCount),
      );
    }
  }
  if (!stableSnapshot) {
    throw rochePortalListingFailure(
      `ordered requisition sequence changed across ${ROCHE_PORTAL_SNAPSHOT_MAX_ATTEMPTS} complete scans`,
      snapshot?.swissListingCount || previousSnapshot?.swissListingCount || 0,
    );
  }
  rochePortalRemainingMs(
    deadlineAt,
    () => rochePortalListingFailure('time budget expired before the stable listing snapshot could be published', stableSnapshot.swissListingCount),
  );

  const swissRows = stableSnapshot.rows.filter((row) => isRochePortalSwissCountry(row.country));
  const listings = swissRows.map(normalizeRochePortalListing);
  Object.defineProperties(listings, {
    sourceChannel: { value: 'roche-careers-portal' },
    discoveredCount: { value: swissRows.length },
    swissListingCount: { value: swissRows.length },
    portalDeadlineAt: { value: deadlineAt },
  });
  console.log(`  📋 Roche official portal coverage verified: ${stableSnapshot.totalHits} rows, ${swissRows.length} Swiss listings`);
  return listings;
}

async function fetchRocheOfficialPortalDetail(listing, candidateCount, deadlineAt) {
  const row = listing.officialPortalRow;
  const reqId = normalizeSpace(row?.reqId);
  if (!reqId) throw rochePortalDetailFailure('listing has no requisition identity', candidateCount);

  const detailUrl = `${ROCHE_CAREERS_JOB_URL}/${encodeURIComponent(reqId)}`;
  const requestOptions = rochePortalRequestOptions(
    deadlineAt,
    () => rochePortalDetailFailure('time budget expired before an official detail request', candidateCount),
  );
  let detail;
  try {
    const html = await fetchHtml(detailUrl, {
      ...requestOptions,
      headers: { Accept: 'text/html,application/xhtml+xml' },
      validateRedirectUrl: isTrustedRocheCareersUrl,
    });
    detail = parseEmbeddedObject(html, 'phApp.ddo =', 'job detail payload')?.jobDetail;
  } catch (cause) {
    throw rochePortalDetailFailure(`official detail ${reqId} could not be read`, candidateCount, cause);
  }
  rochePortalRemainingMs(
    deadlineAt,
    () => rochePortalDetailFailure(`time budget expired while reading official detail ${reqId}`, candidateCount),
  );

  const job = detail?.data?.job;
  const listingPath = rocheExternalPathFromApplyUrl(row.applyUrl);
  const detailPath = rocheExternalPathFromApplyUrl(job?.applyUrl);
  if (
    detail?.status !== 200
    || detail.hits !== 1
    || detail.totalHits !== 1
    || !job
    || normalizeSpace(job.reqId) !== reqId
    || normalizeSpace(job.jobId) !== normalizeSpace(row.jobId)
    || normalizeSpace(job.jobSeqNo) !== normalizeSpace(row.jobSeqNo)
    || !isRochePortalSwissCountry(job.country)
    || !normalizeSpace(row.jobSeqNo)
    || !normalizeSpace(job.jobSeqNo)
    || normalizeSpace(job.siteType).toLowerCase() !== 'external'
    || normalizeSpace(job.title) === ''
    || typeof job.description !== 'string'
    || !listingPath
    || detailPath !== listingPath
  ) {
    throw rochePortalDetailFailure(`official detail ${reqId} did not match its Swiss listing`, candidateCount);
  }
  return job;
}

function normalizeRochePortalDescription(html = '') {
  const text = stripHtml(String(html || ''));
  return normalizeDescriptionBullets(String(text || '')
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim());
}

async function fetchJobListings() {
  const out = [];
  const portalDeadlineAt = performance.now() + rochePortalFallbackBudgetMs();
  try {
    for await (const posting of fetchWorkdayJobs(WORKDAY_API_BASE, {
      locationFilters: SWISS_LOCATION_IDS,
      maxPages: 100000,
    })) {
      const id = extractWorkdayJobIdentity(posting, {
        apiBase: WORKDAY_API_BASE,
        company: ROCHE_COMPANY_NAME,
      });
      out.push({
        title: id.title,
        location: id.location,
        url: id.applyUrl,
        ...workdayPostingDateFields(posting),
        externalPath: id.externalPath,
        jobReqId: id.jobReqId,
      });
    }
  } catch (err) {
    if (err instanceof WorkdayRateLimitError) {
      console.warn(`⚠️ Workday CXS rate limit: recovering Roche listings from the official careers portal.`);
      return fetchRocheOfficialPortalListings(portalDeadlineAt);
    }
    if (err instanceof WorkdayAuthError) {
      console.error(`❌ Workday anti-bot block: ${err.message}`);
      // Do not let a blocked listing request look like a source-proven zero.
      // The standard pipeline keeps the previous slice and the health monitor
      // can route the failure to transport/anti-bot diagnostics.
      return markFetchOutcome(out, 'anti_bot_block');
    }
    throw err;
  }
  return out;
}

/**
 * Fetch all Roche jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllRocheJobs() {
  console.log(`🔍 Fetching Roche jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await fetchJobListings();
  const usesOfficialPortal = listings?.sourceChannel === 'roche-careers-portal';
  const portalSwissListingCount = Number.isSafeInteger(listings?.swissListingCount)
    ? listings.swissListingCount
    : 0;
  const portalDeadlineAt = listings?.portalDeadlineAt;
  if (listings?.fetchOutcome === 'anti_bot_block') {
    console.warn('⚠️ Workday anti-bot block prevented a complete Roche listing snapshot.');
    // A partial listing batch is not safe to publish or merge with the live
    // slice. Preserve only the diagnostic metadata on the empty result.
    return markFetchOutcome([], listings.fetchOutcome);
  }
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No job listings returned.');
    const empty = [];
    if (Number.isSafeInteger(listings?.discoveredCount)) {
      Object.defineProperty(empty, 'discoveredCount', { value: listings.discoveredCount });
    }
    return empty;
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  let withoutBody = 0;
  let missingDetailUrlCount = 0;
  for (const listing of listings) {
    const officialJob = usesOfficialPortal
      ? await fetchRocheOfficialPortalDetail(listing, portalSwissListingCount, portalDeadlineAt)
      : null;
    const title = normalizeSpace(officialJob?.title || listing.title || '');
    if (!title || title.length < 3) continue;

    const row = listing.officialPortalRow;
    const rawLocation = String(listing.location || '').trim();
    let location;
    let canton;
    if (officialJob) {
      const portalLocation = rochePortalLocation(row);
      canton = rocheSwissCanton(portalLocation.evidence);
      if (!canton) {
        throw rochePortalDetailFailure(
          `official Swiss listing ${listing.jobReqId} has no resolvable Swiss location`,
          portalSwissListingCount,
        );
      }
      location = normalizeSpace(portalLocation.display || rawLocation);
    } else {
      // An empty listing location is an `N Locations` roll-up (or a req with no
      // location text): only the req's own primary workplace, read from the
      // detail, may place it in Switzerland.
      location = rawLocation
        || await fetchWorkdayPrimarySwissLocation(WORKDAY_API_BASE, listing.externalPath);
      canton = rocheSwissCanton(location)
        || await fetchWorkdaySwissCanton(WORKDAY_API_BASE, listing.externalPath, location);
    }
    if (!canton) {
      console.log(`  ⏭️  Skipped non-Swiss location: ${rawLocation || '(roll-up without Swiss primary)'} — ${title}`);
      continue;
    }

    const publicUrl = String(listing.url || '').trim();
    if (!publicUrl) {
      if (usesOfficialPortal) {
        throw rochePortalListingFailure('a Swiss row lost its normalized Workday URL', listings.discoveredCount);
      }
      missingDetailUrlCount += 1;
      console.log(`  ⏭️  Skipped listing without detail URL: ${title}`);
      continue;
    }

    let detailDescription;
    let detailInfo;
    if (officialJob) {
      detailDescription = normalizeRochePortalDescription(officialJob.description);
      detailInfo = {
        timeType: officialJob.timeType || officialJob.type,
        postedDate: officialJob.postedDate,
      };
    } else {
      // Workday listing rows do not contain the job body; read the official
      // per-job detail and retain only source text that clears the existing floor.
      ({ text: detailDescription, info: detailInfo } = await fetchWorkdayJobDetailParts(
        WORKDAY_API_BASE,
        listing.externalPath,
        stripHtml,
      ));
    }
    const employmentType = detectEmploymentType(listing.timeType || detailInfo.timeType || title);
    if (usesOfficialPortal) {
      await waitWithinRochePortalBudget(
        400,
        portalDeadlineAt,
        () => rochePortalDetailFailure('total official portal time budget expired during detail processing', portalSwissListingCount),
      );
    } else {
      await new Promise((r) => setTimeout(r, 400)); // Polite rate limit between detail calls
    }

    // Only the posting's own text is published (issue 5253): a req whose
    // Workday detail has no body used to go out as a synthetic "Key details"
    // stub (location, employer, "apply on the portal"); it is not published
    // any more.
    if (!meetsSourceBodyFloor(detailDescription)) {
      console.log(`  ⏭️  No vacancy text in the official detail, not published: ${title}`);
      withoutBody += 1;
      continue;
    }
    const descriptionText = detailDescription;

    const sourceLang = detectLang(descriptionText || title, 'it');
    const jobSlug = slugify(`${title} roche ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `roche-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: ROCHE_COMPANY_NAME,
      companyKey: ROCHE_KEY,
      companyDomain: ROCHE_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'Roche Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: location,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Farmaceutico',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates(
        listing,
        officialJob
          ? workdayPostingDateFields({ datePosted: officialJob.postedDate })
          : workdayPostingDateFields({ jobPostingInfo: detailInfo }),
      ),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  if (usesOfficialPortal) {
    rochePortalRemainingMs(
      portalDeadlineAt,
      () => rochePortalDetailFailure('total official portal time budget expired before publication', portalSwissListingCount),
    );
  }
  if (withoutBody > 0) {
    console.log(`  ⏭️  ${withoutBody} req(s) without vacancy text in the official detail — not published.`);
  }
  console.log(`\n📋 Total Roche jobs discovered: ${jobs.length}`);
  jobs.missingDetailUrlCount = missingDetailUrlCount;
  if (Number.isSafeInteger(listings.discoveredCount)) {
    Object.defineProperty(jobs, 'discoveredCount', { value: listings.discoveredCount });
  }
  return jobs;
}
