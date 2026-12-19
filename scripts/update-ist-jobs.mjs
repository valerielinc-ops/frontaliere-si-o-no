#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { JSDOM } from 'jsdom';
/**
 * Dedicated International School of Ticino (IST) crawler runner.
 *
 * IST is part of the Inspired Education Group. Jobs are listed on the
 * group's careers portal at jobs.inspirededu.com.
 *
 * The portal migrated from a server-rendered TalentBrew/iCIMS site to a
 * SuccessFactors RMK / Jobs2Web (Phenom) AJAX-loaded widget (backend
 * 174502.jobs2web.com / career2.successfactors.eu?company=inspireded).
 * The search results are now injected client-side, so the static search
 * HTML no longer contains any `/job/<id>` hrefs. Discovery therefore reads
 * the portal's flat sitemap.xml, which still lists every live
 * `/job/<City-Slug>/<id>/` URL (no API key, no headless browser — $0).
 *
 * The per-job detail pages still expose the same schema.org microdata
 * (itemprop title / streetAddress / datePosted / hiringOrganization +
 * data-careersite-propertyid description), so detail parsing is unchanged.
 *
 * Discovery flow:
 *   1. Fetch https://jobs.inspirededu.com/sitemap.xml
 *   2. Extract every live /job/<slug>/<id>/ URL; the sitemap is the complete
 *      multi-campus source, so discovery must not encode a city allowlist.
 *   3. Fetch each job detail page, parse schema.org microdata
 *   4. Build job objects and merge into data/jobs.json
 *   5. Run the base crawler for AI localization (4 locales)
 *   6. Post-process: fix company name, location, canton
 *   7. Validate locale coverage across IT/EN/DE/FR
 *
 * The detail page remains authoritative for the Swiss location. Foreign
 * postings from the group's worldwide portal are discarded after parsing;
 * missing or unresolved locations are never assigned a historical default.
 */
import { sourcePostingDateFields, withLegacyPostingDay } from './lib/source-posting-date.mjs';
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
  registerCrawlerSummaryGuard,
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import {
  runDedicatedBaseCrawler,
  validateDedicatedLocaleCoverage,
  mergePreserveLocaleData,
  isLocationExplicitlyForeign,
} from './lib/dedicated-crawler-common.mjs';
import { dropStaleLocaleDescriptions, sourceSlotTitleAndSlug } from './lib/source-locale-slots.mjs';
import {
  dropFabricatedLocaleText,
  dropTranslationsOfFabricatedSource,
  sourceLocaleDescription,
} from './lib/source-locale-description.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
import {
  inferAnyCanton,
  isCantonRelevant,
  isTargetSwissLocation,
  locationFieldHasSwissSignal,
} from './lib/target-swiss-locations.mjs';
import { ISO_ALPHA2_COUNTRY_CODES } from './lib/prospector/country-inventory.mjs';
import {
  exitCrawlerOnError,
  fetchHtml as fetchHtmlShared,
  fetchJson as fetchJsonShared,
  isConnectionLevelFetchError,
  WAF_IP_BLOCK_STATUS,
} from './lib/crawler-template.mjs';
import {
  isAuthoritativeEmptySnapshot,
  markAuthoritativeEmptySnapshot,
} from './lib/authoritative-empty-snapshot.mjs';
import { archiveRemovedJobsToSlice } from './lib/expired-jobs-archive.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import {
  decodeEntities,
  extractBalancedTagBlock,
} from './lib/hospital-custom-html-helpers.mjs';
import { readAttr, scanMarkupStartTags, scanStartTags } from './lib/html-attr.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { truncateSlugAtWordBoundary } from './lib/slug-truncate.mjs';
import { meetsSourceBodyFloor } from './lib/source-body-floor.mjs';
import { keepStoredSourceBodies, sourceBodyForJob } from './lib/stored-source-body.mjs';
import { rewritePreparedStoredJobs } from './lib/stored-jobs-soft-exit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ADAPTERS_DIR = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters');

const IST_KEY = 'international-school-of-ticino';
// Per-crawler-scoped scratch path — matches what runDedicatedBaseCrawler
// defaults to internally for a single-key run, so this script's own
// pre/post-crawl reads see the shared engine's actual output instead of the
// gitignored, CI-absent, cross-process-racy shared data/jobs.json (bug class
// of #3775/#3768).
const DATA_JOBS = crawlerScratchPathFor(IST_KEY);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const IST_COMPANY_NAME = 'International School of Ticino';
const IST_COMPANY_HOST = 'jobs.inspirededu.com';
const IST_SEARCH_URL = 'https://jobs.inspirededu.com/search/?q=ticino';
const IST_SEARCH_EMPTY_MESSAGE = 'There are currently no open positions matching "ticino".';
const IST_SITEMAP_URL = 'https://jobs.inspirededu.com/sitemap.xml';
const IST_FACET_URL = 'https://jobs.inspirededu.com/services/jobs/options/facetValues/';
const IST_FACET_QUERY = {
  page: 0,
  keywords: '',
  locationsearch: '',
  sortby: 'referencedate',
  sortdir: 'desc',
  sortfield: 'title',
  recordsperpage: 25,
  startrow: 0,
  facetquery: {
    facet: true,
    mincount: 1,
    limit: 5000,
    fields: ['location', 'facility', 'title', 'customfield2'],
    sort: 'index',
    showPicklistAllLocales: true,
  },
};
const IST_FACET_LIMIT = IST_FACET_QUERY.facetquery.limit;
const LOCALES = ['it', 'en', 'de', 'fr'];
const SUMMARY_COUNTS = {
  discovered: null,
  parsed: null,
  lastFetchOutcome: null,
  abortKind: null,
  authoritativeEmptySnapshot: false,
};

// Stable discovery seed recorded in the adapter config. The sitemap stays
// valid as postings rotate — NOT the per-job `/job/<id>/` URLs, which 404 the
// moment a posting is filled (the prior single-job seed was the original
// source of the recurring 0-job health-check flag).
const IST_DISCOVERY_SEED_URLS = [
  IST_SITEMAP_URL,
];

const UA = process.env.JOBS_CRAWLER_USER_AGENT ||
  'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function normalizeFacilityName(value = '') {
  return normalizeSpace(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const IST_FACILITY_SIGNAL_RE = /\b(?:ticino|lugano|cadempino|ist)\b|\binternational school of ticino\b|\bscuola internazionale\b/i;
const IST_SITEMAP_HINT_TOKENS = new Set(['ticino', 'lugano', 'cadempino', 'ist']);

const IST_SHARED_PORTAL_COMPANIES = new Set([
  'inspired education',
  'inspired education group',
]);
const IST_DETAIL_TENANT_RE = /\b(?:international\s+school\s+of\s+ticino|scuola\s+internazionale\s+(?:di|del)\s+ticino|école\s+internationale\s+du\s+tessin|internationale\s+schule\s+des\s+tessins)\b/i;
const IST_ROLE_TENANT_SIGNAL_RE = /(?:\b(?:the\s+)?international\s+school\s+of\s+ticino\s+(?:\([^)]*\)\s+)?(?:is\s+(?:seeking|looking\s+for|recruiting|hiring))\b|\bscuola\s+internazionale\s+(?:di|del)\s+ticino\s+(?:cerca|sta\s+cercando)\b|\bécole\s+internationale\s+du\s+tessin\s+(?:recherche|cherche)\b|\binternationale\s+schule\s+des\s+tessins\s+sucht\b)/i;
const INSPIRED_ROLE_SUMMARY_SCHOOL_RE = /\brole\s+summary\s*:\s*(.{2,160}?\bschool)\b(?=\s*(?:,|\bin\b|\bis\b|\bseeks?\b))/i;
const INSPIRED_GENERIC_SCHOOL_IDENTITIES = new Set([
  'inspired education school',
  'inspired education group school',
  'an inspired education school',
  'an inspired education group school',
  'the inspired education group school',
]);
const IST_GENERIC_SWISS_LOCATION_RE = /^(?:lugano|cadempino),\s*ch$/i;
const IST_GENERIC_GROUP_ROLE_RE = /\binspired\s+education\s+group\s+school\b/i;
const IST_GENERIC_IB_SCHOOL_RE = /\bib\s+world\s+school\b/i;
const IST_GENERIC_ROLE_SUMMARY_SCHOOL_RE = /\brole\s+summary\s*:\s*(?:(?:(?:this|that)\s+is|our)\s+)?(?:an?\s+)?inspired\s+education(?:\s+group)?\s+school\b/i;
// The role summary names the school itself ("ROLE SUMMARY: For International
// School of Ticino, we seek ..."): the explicit tenant identity, as opposed to
// the generic group boilerplate above. The name must open the sentence the
// summary starts with and be closed by punctuation, a possessive or a verb, so
// a longer school name that merely contains it does not match.
const IST_ROLE_SUMMARY_TENANT_RE = new RegExp(
  '\\brole\\s+summary\\s*:\\s*(?:for\\s+)?(?:the\\s+)?'
  + '(?:international\\s+school\\s+of\\s+ticino|scuola\\s+internazionale\\s+(?:di|del)\\s+ticino'
  + '|école\\s+internationale\\s+du\\s+tessin|internationale\\s+schule\\s+des\\s+tessins)'
  + '(?=\\s*[,.;:]|\\s*[\'’]s\\b|\\s+(?:we|is|are|seeks?|has|needs?|offers?)\\b)',
  'i',
);
const IST_CAMPUS_IDENTITY_FIELDS = [
  'tenant',
  'tenantName',
  'facility',
  'facilityName',
  'school',
  'schoolName',
  'employer',
  'organization',
  'site',
  'siteName',
];
const TRAILING_COUNTRY_CODE_RE = /,\s*([A-Za-z]{2})\s*$/;
const IST_DETAIL_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const IST_NATIVE_FIELD_ALIASES = {
  title: ['title', 'job-title', 'jobtitle'],
  location: ['location', 'job-location', 'joblocation'],
  city: ['city', 'locality', 'address-locality', 'addresslocality'],
  region: ['region', 'address-region', 'addressregion'],
  country: ['country', 'address-country', 'addresscountry'],
  description: ['description', 'job-description', 'jobdescription'],
  datePosted: ['datePosted', 'date-posted', 'dateposted'],
  hiringOrganization: ['hiringOrganization', 'hiring-organization', 'organization', 'employer'],
  company: ['company', 'employer'],
  tenant: ['tenant', 'tenantName', 'tenant-name'],
  facility: ['facility', 'facilityName', 'facility-name', 'school', 'schoolName', 'school-name', 'campus'],
};
const IST_NATIVE_FIELD_ATTRIBUTES = [
  'itemprop',
  'data-careersite-propertyid',
  'data-field',
  'data-job-field',
  'data-job-property',
  'data-field-name',
];
const IST_NATIVE_FILLED_MESSAGE_RE = /^sorry,\s*this\s+position\s+has\s+been\s+filled\.?$/i;

function hasVerifiedIstRoleTenantSignal(detail = {}) {
  return IST_ROLE_TENANT_SIGNAL_RE.test(normalizeSpace(detail.description));
}

function readInspiredRoleSummarySchoolIdentity(detail = {}) {
  const match = normalizeSpace(detail.description).match(INSPIRED_ROLE_SUMMARY_SCHOOL_RE);
  const identity = normalizeSpace(match?.[1]);
  if (!identity || INSPIRED_GENERIC_SCHOOL_IDENTITIES.has(normalize(identity))) return '';
  if (/^(?:(?:(?:this|that)\s+is|our)\s+)?(?:an?\s+)?inspired\s+education(?:\s+group)?\s+school$/i.test(identity)) return '';

  const properNameTokens = identity.split(/\s+/).filter((token) => (
    /^[A-ZÀ-ÖØ-Þ][\p{L}\p{M}'’.-]*$/u.test(token)
  ));
  return properNameTokens.length >= 2 ? identity : '';
}

function hasVerifiedConflictingRoleSummarySchool(detail = {}) {
  const identity = readInspiredRoleSummarySchoolIdentity(detail);
  return Boolean(identity && !IST_DETAIL_TENANT_RE.test(identity));
}

function hasConflictingCampusIdentity(detail = {}) {
  const hasStructuredConflict = IST_CAMPUS_IDENTITY_FIELDS
    .map((field) => normalize(detail[field]))
    .filter(Boolean)
    .some((value) => (
      !IST_SHARED_PORTAL_COMPANIES.has(value)
      && !IST_DETAIL_TENANT_RE.test(value)
    ));
  return hasStructuredConflict || hasVerifiedConflictingRoleSummarySchool(detail);
}

/**
 * The current portal has one Swiss vacancy whose native detail omits both
 * `facility` and `tenant`: it exposes only the shared organization, the
 * native `Lugano, CH` location, and a role body explicitly scoped to an
 * Inspired school. Keep this fallback narrower than a city allowlist
 * so a generic Swiss row without the source's role-context proof remains
 * incomplete and cannot certify an empty IST source.
 */
function hasVerifiedGenericSwissIstSignal(detail = {}, sourceUrl = detail.sourceUrl) {
  if (hasConflictingCampusIdentity(detail)) return false;
  if (!IST_GENERIC_SWISS_LOCATION_RE.test(normalizeSpace(detail.location))) return false;
  const description = normalizeSpace(detail.description);
  // An explicit tenant name in the role summary is the identity proof itself;
  // otherwise the generic group wording plus an IB / role-summary school marker.
  if (!IST_ROLE_SUMMARY_TENANT_RE.test(description)) {
    if (!IST_GENERIC_GROUP_ROLE_RE.test(description)) return false;
    if (!IST_GENERIC_IB_SCHOOL_RE.test(description)
      && !IST_GENERIC_ROLE_SUMMARY_SCHOOL_RE.test(description)) return false;
  }

  try {
    const parsed = new URL(String(sourceUrl || ''));
    return parsed.hostname.toLowerCase() === IST_COMPANY_HOST
      && /^\/job\/[^/]+\/\d+\/?$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

function normalizeIstFieldMarker(value = '') {
  return normalize(value).replace(/[^a-z0-9]+/g, '');
}

const IST_ACTIVE_DETAIL_FIELD_MARKERS = new Set(
  Object.values(IST_NATIVE_FIELD_ALIASES)
    .flat()
    .map(normalizeIstFieldMarker),
);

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

function stripHtml(html = '') {
  return html
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    // Open each <li> as a line-start bullet so list structure survives the strip (#2476).
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/(?:p|li|h[1-6]|div|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#8211;/g, '–')
    .replace(/&#8217;/g, "'")
    .replace(/&#8220;/g, '"')
    .replace(/&#8221;/g, '"')
    .replace(/\u00a0/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isIstJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');

  return (
    key === IST_KEY ||
    key.startsWith('international-school-of-ticino') ||
    company === normalize(IST_COMPANY_NAME)
  );
}

// The shared Inspired portal also publishes other schools and central-group
// roles. Keep the broad host match only for retiring legacy rows during merge;
// newly fetched details must pass isIstDetailJob() before they can be emitted.
function isLegacyIstJob(job) {
  return isIstJob(job) || String(job?.url || '').toLowerCase().includes(IST_COMPANY_HOST);
}

/**
 * Parse the portal's native School Name and location facets. The endpoint is
 * a complete active-facility/location map (`mincount=1`, limit 5000) only when
 * the response explicitly proves completeness and has not selected a later
 * page/offset, hit the facet cap, or reported truncation. The request shape
 * alone does not prove that the endpoint returned every facet row.
 */
function readIstFacetNumber(payload, keys) {
  for (const key of keys) {
    const value = payload?.[key];
    if (value === undefined || value === null || value === '') continue;
    const number = Number(value);
    return Number.isFinite(number) ? number : Number.NaN;
  }
  return null;
}

function hasIstFacetTruncationSignal(payload) {
  return [
    'truncated',
    'isTruncated',
    'partial',
    'hasMore',
    'has_more',
  ].some((key) => {
    const value = payload?.[key];
    return value === true || value === 1 || value === 'true' || value === '1';
  });
}

function parseIstFacetCoverage(payload, facetRows) {
  const page = readIstFacetNumber(payload, ['page', 'pageNumber']);
  const startrow = readIstFacetNumber(payload, ['startrow', 'startRow', 'start', 'offset']);
  const total = readIstFacetNumber(payload, ['total', 'totalCount', 'totalRecords', 'recordCount']);
  const limit = readIstFacetNumber(payload, ['limit', 'pageSize', 'pageLimit'])
    ?? IST_FACET_LIMIT;
  const pageIsInitial = page === null || (Number.isInteger(page) && page === 0);
  const startIsInitial = startrow === null || (Number.isInteger(startrow) && startrow === 0);
  const totalIsValid = total === null || (Number.isInteger(total) && total >= 0);
  const limitIsValid = Number.isInteger(limit) && limit > 0;
  const facetRowsBelowLimit = limitIsValid && facetRows.every((rows) => rows.length < limit);

  return {
    coverageComplete: payload?.complete === true
      && pageIsInitial
      && startIsInitial
      && totalIsValid
      && facetRowsBelowLimit
      && !hasIstFacetTruncationSignal(payload),
    page,
    startrow,
    total,
    facetLimit: limit,
  };
}

export function parseIstFacilityFacetResponse(payload = {}) {
  const facilityRows = payload?.facets?.map?.facility;
  const locationRows = payload?.facets?.map?.location;
  const facilityCount = Array.isArray(facilityRows) ? facilityRows.length : 0;
  const locationCount = Array.isArray(locationRows) ? locationRows.length : 0;
  const base = {
    facilityCount,
    locationCount,
    activeListingCount: 0,
    hasIstFacility: false,
    hasTicinoLocation: false,
  };
  if (facilityCount === 0 || locationCount === 0) {
    return {
      complete: false,
      ...base,
    };
  }

  const normalizedFacilityRows = facilityRows.map((row) => ({
    name: normalizeSpace(row?.name),
    count: Number(row?.count),
  }));
  const normalizedLocationRows = locationRows.map((row) => ({
    name: normalizeSpace(row?.name),
    count: Number(row?.count),
  }));
  const rowsAreComplete = (rows) => rows.every(({ name, count }) => (
    name && Number.isInteger(count) && count > 0
  ));
  if (!rowsAreComplete(normalizedFacilityRows) || !rowsAreComplete(normalizedLocationRows)) {
    return {
      complete: false,
      ...base,
    };
  }

  const coverage = parseIstFacetCoverage(payload, [facilityRows, locationRows]);

  return {
    complete: coverage.coverageComplete,
    ...base,
    activeListingCount: normalizedFacilityRows.reduce((sum, row) => sum + row.count, 0),
    hasIstFacility: normalizedFacilityRows.some(({ name }) => (
      IST_FACILITY_SIGNAL_RE.test(normalizeFacilityName(name))
    )),
    hasTicinoLocation: normalizedLocationRows.some(({ name }) => (
      isCantonRelevant(name, 'TI', { includeBorderProximity: false })
    )),
    page: coverage.page,
    startrow: coverage.startrow,
    total: coverage.total,
    facetLimit: coverage.facetLimit,
  };
}

/**
 * Stamp only the native-facet proof. A missing/partial facet or an IST/Ticino
 * row returns null so the caller must continue with the detail walk.
 */
export function markIstFacilityFacetEmptySnapshot(payload = {}) {
  const parsed = parseIstFacilityFacetResponse(payload);
  if (!parsed.complete || parsed.hasIstFacility || parsed.hasTicinoLocation) return null;
  return markAuthoritativeEmptySnapshot(
    [],
    `Inspired Education native School Name facet is complete (${parsed.facilityCount} active facilities, `
      + `${parsed.locationCount} active locations, ${parsed.activeListingCount} listings) with no `
      + `${IST_COMPANY_NAME} entry or Ticino location signal`,
  );
}

/**
 * A sitemap path can be positive IST evidence before any detail page is read.
 * Tokenize each path segment so `international-school-of-ticino` and
 * `Lugano-Teacher` match without treating a substring such as `list` as `ist`.
 */
export function hasIstSitemapPositiveHint(jobUrls = []) {
  return (Array.isArray(jobUrls) ? jobUrls : []).some((rawUrl) => {
    let pathname;
    try {
      pathname = new URL(String(rawUrl)).pathname;
    } catch {
      return false;
    }

    return pathname.split('/').filter(Boolean).some((segment) => {
      let decodedSegment;
      try {
        decodedSegment = decodeURIComponent(segment);
      } catch {
        decodedSegment = segment;
      }
      const tokens = decodedSegment
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
      return tokens.some((token) => IST_SITEMAP_HINT_TOKENS.has(token));
    });
  });
}

export function isIstDetailJob(detail = {}, sourceUrl = detail.sourceUrl) {
  const detailIdentityValues = [
    detail.hiringOrganization,
    detail.company,
    detail.tenant,
    detail.tenantName,
    detail.facility,
    detail.facilityName,
    detail.school,
    detail.employer,
    detail.schoolName,
    detail.organization,
    detail.site,
    detail.siteName,
  ]
    .map((value) => normalize(value))
    .filter(Boolean);
  const detailCompanies = [detail.hiringOrganization, detail.company]
    .map((value) => normalize(value))
    .filter(Boolean);
  const normalizedSourceUrl = normalize(sourceUrl).replace(/[-_/]+/g, ' ');
  const hasIstTenantMarker = IST_DETAIL_TENANT_RE.test(normalizedSourceUrl);
  const hasVerifiedIstTenant = detailIdentityValues.some((value) => IST_DETAIL_TENANT_RE.test(value));
  const hasOnlySharedPortalCompanies = detailCompanies.length === 0
    || detailCompanies.every((company) => IST_SHARED_PORTAL_COMPANIES.has(company));

  // The shared SuccessFactors page reports "Inspired Education" as the
  // hiringOrganization even for a campus posting. Prefer an explicit,
  // detail-level tenant/company field whenever the page exposes one; a
  // generic "international school" phrase in a title/description or the
  // shared host alone is not an identity signal. The exact tenant slug is
  // retained as the portal's verified fallback for pages whose structured
  // detail payload contains only the shared group organization.
  return hasVerifiedIstTenant
    || (hasOnlySharedPortalCompanies && (
      hasIstTenantMarker
      || hasVerifiedIstRoleTenantSignal(detail)
      || hasVerifiedGenericSwissIstSignal(detail, sourceUrl)
    ));
}

function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === IST_COMPANY_HOST || host.endsWith('.inspirededu.com');
  } catch {
    return false;
  }
}

/* ── HTML fetching ─────────────────────────────────────────── */

function createIstRedirectTrackingFetch(redirectTrace) {
  return async (requestUrl, requestOptions = {}) => {
    let currentUrl = requestUrl;
    for (let hop = 0; hop <= 5; hop += 1) {
      const response = await fetch(currentUrl, {
        ...requestOptions,
        redirect: 'manual',
      });
      if (!IST_DETAIL_REDIRECT_STATUSES.has(response.status)) return response;

      const location = response.headers.get('location');
      let target = null;
      if (location) {
        try {
          target = new URL(location, currentUrl).toString();
        } catch {
          target = null;
        }
      }
      redirectTrace.push({ status: response.status, from: currentUrl, to: target });
      await response.arrayBuffer().catch(() => {});
      if (!target) return response;
      currentUrl = target;
    }
    throw new Error(`Too many redirects (>5) fetching ${requestUrl}`);
  };
}

async function fetchHtml(url, { redirectTrace = null } = {}) {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 15000;
  try {
    return await fetchHtmlShared(url, {
      timeoutMs,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en,it-CH;q=0.9',
        'User-Agent': UA,
      },
      ...(Array.isArray(redirectTrace)
        ? { fetchImpl: createIstRedirectTrackingFetch(redirectTrace) }
        : {}),
    });
  } catch (err) {
    if (WAF_IP_BLOCK_STATUS.has(err?.status)) {
      SUMMARY_COUNTS.lastFetchOutcome = 'anti_bot_block';
    } else if (err?.retryExhausted === true || err?.response?.retryBudgetExhausted === true) {
      SUMMARY_COUNTS.lastFetchOutcome = 'exhausted_retry';
    } else if (isConnectionLevelFetchError(err)) {
      SUMMARY_COUNTS.lastFetchOutcome = 'connection_error';
    } else if (Number.isFinite(err?.status)) {
      SUMMARY_COUNTS.lastFetchOutcome = 'feed_endpoint_unavailable';
    }
    throw err;
  }
}

/**
 * Parse the flat sitemap contract used by the Inspired portal.
 *
 * A reachable but non-sitemap response, or a sitemap with URL entries whose
 * links no longer match the known `/job/` shape, is parser drift — never a
 * legitimate empty source. Only an empty `<urlset>` is authoritative zero.
 */
export function parseIstSitemapJobUrls(xml = '') {
  const source = String(xml || '');
  if (!/<urlset\b/i.test(source)) {
    const error = new Error('IST sitemap response is not a flat <urlset> document');
    error.fetchOutcome = 'selector_miss';
    error.abortKind = 'no-jobs-parsed';
    throw error;
  }

  const locPattern = /<loc>\s*(https?:\/\/[^<]*\/job\/[^<]+?)\s*<\/loc>/gi;
  const allJobUrls = [];
  let match;
  while ((match = locPattern.exec(source)) !== null) {
    // The live XML sitemap escapes ampersands and apostrophes in slugs
    // (`&amp;`, `&apos;`). Decode the URL text before the detail fetch; the
    // escaped entities are XML markup, not part of the source URL path.
    allJobUrls.push(decodeEntities(match[1].trim()));
  }

  const sitemapUrlCount = (source.match(/<url(?:\s|>)/gi) || []).length;
  if (sitemapUrlCount > 0 && allJobUrls.length === 0) {
    const error = new Error('IST sitemap contains URL entries but no /job/ links');
    error.fetchOutcome = 'selector_miss';
    error.abortKind = 'no-jobs-parsed';
    throw error;
  }

  return {
    urls: [...new Set(allJobUrls)],
    authoritativeEmptySnapshot: sitemapUrlCount === 0,
  };
}

/**
 * Discover live IST job-detail URLs from the careers portal sitemap.
 *
 * The portal's search results are AJAX-loaded (SuccessFactors RMK /
 * Jobs2Web), so the static search HTML has no `/job/` hrefs. The flat
 * sitemap.xml lists every live job URL across the group's campuses; the
 * detail fetch then applies the shared Swiss-location guard and re-derives
 * the canton from each page's streetAddress.
 */
async function discoverIstJobUrls() {
  console.log(`🔍 Reading IST job sitemap: ${IST_SITEMAP_URL}`);

  const xml = await fetchHtml(IST_SITEMAP_URL);
  let parsed;
  try {
    parsed = parseIstSitemapJobUrls(xml);
  } catch (error) {
    SUMMARY_COUNTS.lastFetchOutcome = error.fetchOutcome || SUMMARY_COUNTS.lastFetchOutcome;
    SUMMARY_COUNTS.abortKind = error.abortKind || SUMMARY_COUNTS.abortKind;
    throw error;
  }

  SUMMARY_COUNTS.discovered = parsed.urls.length;
  SUMMARY_COUNTS.authoritativeEmptySnapshot = parsed.authoritativeEmptySnapshot;
  SUMMARY_COUNTS.lastFetchOutcome = 'ok';
  console.log(`  🗺️  Sitemap lists ${parsed.urls.length} total job URLs`);
  console.log(`  📋 Discovered ${parsed.urls.length} job URLs for detail-level Swiss filtering`);
  if (parsed.urls.length === 0) {
    console.log('  ℹ️ No live job URLs in the portal sitemap.');
  }
  return parsed.urls;
}

/**
 * The school links to this exact Inspired Education keyword search.
 * Only its native empty notice counts, with no contradictory Ticino job link.
 */
export function markIstSearchEmptySnapshot(html, url, status) {
  if (status !== 200 || url !== IST_SEARCH_URL) return null;
  const dom = new JSDOM(html, { url });
  try {
    const { document } = dom.window;
    const notice = document.querySelectorAll('#noresults #attention > label');
    const linkedJobs = [...document.querySelectorAll('a[href]')]
      .map((link) => link.href)
      .filter((href) => href.startsWith(`https://${IST_COMPANY_HOST}/job/`));
    if (
      normalizeSpace(document.title) !== 'Ticino - Inspired Education Jobs'
      || document.querySelector('link[rel="canonical"]')?.getAttribute('href') !== 'https://jobs.inspirededu.com/search/'
      || notice.length !== 1
      || normalizeSpace(notice[0].textContent) !== IST_SEARCH_EMPTY_MESSAGE
      || hasIstSitemapPositiveHint(linkedJobs)
    ) return null;
    return markAuthoritativeEmptySnapshot([], `${IST_SEARCH_URL} (HTTP 200): ${IST_SEARCH_EMPTY_MESSAGE}`);
  } finally {
    dom.window.close();
  }
}

async function discoverIstSearchEmptySnapshot() {
  try {
    const response = await fetch(IST_SEARCH_URL, {
      redirect: 'error',
      signal: AbortSignal.timeout(Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 15000),
      headers: { 'User-Agent': UA, 'Accept-Language': 'en-GB' },
    });
    if (response.status !== 200 || response.url !== IST_SEARCH_URL) return null;
    return markIstSearchEmptySnapshot(await response.text(), response.url, response.status);
  } catch (error) {
    console.warn(`⚠️ IST search proof unavailable; falling back to detail walk (${error?.message || error}).`);
    return null;
  }
}

/**
 * Read the portal-native School Name facet before walking 325 global details.
 * Positive sitemap or facet signals take precedence over the keyword search.
 * If neither native source proves zero, keep the sitemap detail walk.
 */
async function discoverIstFacilityEmptySnapshot(jobUrls = []) {
  if (hasIstSitemapPositiveHint(jobUrls)) {
    console.log('  🏫 Sitemap contains a positive IST/Ticino hint; skipping the native facet and continuing with detail-level filtering.');
    return null;
  }

  try {
    const payload = await fetchJsonShared(IST_FACET_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': UA,
      },
      body: JSON.stringify(IST_FACET_QUERY),
      timeoutMs: Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 15000,
    });
    const parsed = parseIstFacilityFacetResponse(payload);
    if (parsed.hasIstFacility || parsed.hasTicinoLocation) {
      console.log('  🏫 Native facets contain an IST/Ticino signal; continuing with detail-level filtering.');
      return null;
    }
    if (parsed.complete) return markIstFacilityFacetEmptySnapshot(payload);
    console.warn('⚠️ IST School Name facet response was incomplete; checking the official search.');
  } catch (error) {
    console.warn(`⚠️ IST School Name facet unavailable; checking the official search (${error?.message || error}).`);
  }
  return discoverIstSearchEmptySnapshot();
}

/* ── Job detail parsing ────────────────────────────────────── */

const VOID_HTML_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

function decodeIstField(raw = '') {
  return normalizeSpace(decodeEntities(stripHtml(String(raw || ''))));
}

function stripIstPortalTitleSuffix(raw = '') {
  return decodeEntities(String(raw || ''))
    .trim()
    .replace(/\s+Job Details\s*\|\s*Inspired Education(?:\s+Group)?\s*$/iu, '')
    .replace(/\s*\|\s*Inspired Education(?:\s+Group)?\s*$/iu, '')
    .trim();
}

/**
 * Build one quote/order-tolerant reader for the SuccessFactors detail HTML.
 *
 * The portal has emitted all of these equivalent forms over time:
 * `itemprop="title" content="..."`, `content="..." itemprop='title'`,
 * and `data-careersite-propertyid = "title"`. The former regexes required
 * one exact spelling and turned a reachable detail page into a selector miss.
 * Attribute matching stays exact by name/value; no free-text first-match is
 * used for a job field.
 */
function createIstHtmlFieldReader(html) {
  const source = String(html || '');
  const tags = scanStartTags(source);

  const matchingTags = (attribute, expected) => {
    const wanted = String(expected || '').trim().toLowerCase();
    return tags.filter(({ raw }) => readAttr(raw, attribute).trim().toLowerCase() === wanted);
  };

  const readHtml = (attribute, expected) => {
    for (const tag of matchingTags(attribute, expected)) {
      if (tag.selfClosing || VOID_HTML_TAGS.has(tag.name)) continue;
      const inner = extractBalancedTagBlock(source.slice(tag.end), tag.name);
      if (inner) return inner;
    }
    return '';
  };

  const readText = (attribute, expected) => {
    for (const tag of matchingTags(attribute, expected)) {
      const content = readAttr(tag.raw, 'content');
      if (content) return decodeEntities(normalizeSpace(content));
      if (tag.selfClosing || VOID_HTML_TAGS.has(tag.name)) continue;
      const value = decodeIstField(extractBalancedTagBlock(source.slice(tag.end), tag.name));
      if (value) return value;
    }
    return '';
  };

  const readNativeText = (field) => {
    const aliases = new Set(
      (IST_NATIVE_FIELD_ALIASES[field] || [field]).map(normalizeIstFieldMarker),
    );
    for (const tag of tags) {
      const marker = IST_NATIVE_FIELD_ATTRIBUTES
        .map((attribute) => readAttr(tag.raw, attribute))
        .map(normalizeIstFieldMarker)
        .find((value) => aliases.has(value));
      if (!marker) continue;
      const content = readAttr(tag.raw, 'content');
      if (content) return decodeEntities(normalizeSpace(content));
      if (tag.selfClosing || VOID_HTML_TAGS.has(tag.name)) continue;
      const value = decodeIstField(extractBalancedTagBlock(source.slice(tag.end), tag.name));
      if (value) return value;
    }
    return '';
  };

  const readMeta = (expected) => {
    const wanted = String(expected || '').trim().toLowerCase();
    for (const tag of scanMarkupStartTags(source, 'meta')) {
      const property = readAttr(tag.raw, 'property').trim().toLowerCase();
      const name = readAttr(tag.raw, 'name').trim().toLowerCase();
      if (property !== wanted && name !== wanted) continue;
      const content = readAttr(tag.raw, 'content');
      if (content) return decodeEntities(normalizeSpace(content));
    }
    return '';
  };

  const readFirstTagText = (tagName) => {
    const wanted = String(tagName || '').trim().toLowerCase();
    for (const tag of tags) {
      if (tag.name !== wanted || tag.selfClosing || VOID_HTML_TAGS.has(tag.name)) continue;
      const value = decodeIstField(extractBalancedTagBlock(source.slice(tag.end), tag.name));
      if (value) return value;
    }
    return '';
  };

  return { readHtml, readMeta, readNativeText, readText, readFirstTagText };
}

function readJsonLdName(value) {
  if (typeof value === 'string') return normalizeSpace(value);
  if (!value || typeof value !== 'object') return '';
  return normalizeSpace(value.name || value.title || '');
}

function readIstJsonLd(html = '') {
  const scripts = String(html || '').matchAll(
    /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  );
  for (const match of scripts) {
    let payload;
    try {
      payload = JSON.parse(decodeEntities(match[1].trim()));
    } catch {
      continue;
    }
    const entries = [];
    const collect = (value) => {
      if (Array.isArray(value)) {
        value.forEach(collect);
      } else if (value && typeof value === 'object') {
        entries.push(value);
        if (Array.isArray(value['@graph'])) value['@graph'].forEach(collect);
      }
    };
    collect(payload);
    const jobPosting = entries.find((entry) => {
      const types = Array.isArray(entry['@type']) ? entry['@type'] : [entry['@type']];
      return types.some((type) => normalize(type) === 'jobposting');
    });
    if (!jobPosting) continue;

    const jobLocations = Array.isArray(jobPosting.jobLocation)
      ? jobPosting.jobLocation
      : [jobPosting.jobLocation];
    const locationRecord = jobLocations.find((value) => value && typeof value === 'object') || {};
    const address = locationRecord.address && typeof locationRecord.address === 'object'
      ? locationRecord.address
      : {};
    const location = normalizeSpace(
      address.streetAddress
      || [address.addressLocality, address.addressRegion, address.addressCountry]
        .filter(Boolean)
        .map(readJsonLdName)
        .filter(Boolean)
        .join(', ')
      || readJsonLdName(locationRecord.name),
    );
    return {
      title: readJsonLdName(jobPosting.title),
      location,
      datePosted: readJsonLdName(jobPosting.datePosted),
      hiringOrganization: readJsonLdName(jobPosting.hiringOrganization),
      company: readJsonLdName(jobPosting.company) || readJsonLdName(jobPosting.employer),
      tenant: readJsonLdName(jobPosting.tenant),
      facility: readJsonLdName(jobPosting.facility) || readJsonLdName(jobPosting.school),
      description: typeof jobPosting.description === 'string'
        ? decodeEntities(stripHtml(jobPosting.description))
        : '',
    };
  }
  return {};
}

export function extractIstMicrodata(html = '') {
  const reader = createIstHtmlFieldReader(html);
  const get = (prop) => reader.readText('itemprop', prop);
  const getPropertyId = (propId) => reader.readText('data-careersite-propertyid', propId);
  const getPropertyHtml = (propId) => reader.readHtml('data-careersite-propertyid', propId);
  const getNative = (field) => reader.readNativeText(field);
  const jsonLd = readIstJsonLd(html);

  const structuredTitle = get('title') || getPropertyId('title') || getNative('title') || jsonLd.title;
  const title = stripIstPortalTitleSuffix(
    structuredTitle
      || reader.readMeta('og:title')
      || reader.readFirstTagText('title')
      || reader.readFirstTagText('h1'),
  );

  const streetAddress = get('streetAddress');
  const locality = get('addressLocality') || getPropertyId('city') || getNative('city');
  const region = get('addressRegion') || getPropertyId('region') || getNative('region');
  const country = get('addressCountry') || getPropertyId('country') || getNative('country');
  const locationMarker = getPropertyId('location') || getNative('location');
  const locationContainsLocality = locationMarker && locality
    ? normalizeIstFieldMarker(locationMarker).includes(normalizeIstFieldMarker(locality))
    : !locality || !locationMarker;
  const composedLocation = [locality, region, country].filter(Boolean).join(', ');
  const location = streetAddress
    || (locationMarker && locationContainsLocality ? locationMarker : composedLocation)
    || jsonLd.location;

  const descriptionHtml = getPropertyHtml('description') || reader.readHtml('itemprop', 'description');
  const description = descriptionHtml
    ? decodeEntities(stripHtml(descriptionHtml))
    : getPropertyId('description') || get('description') || getNative('description') || jsonLd.description;

  return {
    title,
    location,
    datePosted: get('datePosted') || getNative('datePosted') || jsonLd.datePosted,
    hiringOrganization: get('hiringOrganization') || getNative('hiringOrganization') || jsonLd.hiringOrganization,
    company: get('company') || getPropertyId('company') || getPropertyId('employer') || getNative('company') || jsonLd.company,
    tenant: get('tenant') || getPropertyId('tenant') || getPropertyId('tenantName') || getNative('tenant') || jsonLd.tenant,
    facility: get('facility') || get('schoolName') || getPropertyId('facility') || getNative('facility') || jsonLd.facility,
    description,
  };
}

function hasIstActiveDetailMarkers(html = '') {
  return scanStartTags(String(html || '')).some(({ raw }) => (
    IST_NATIVE_FIELD_ATTRIBUTES.some((attribute) => (
      IST_ACTIVE_DETAIL_FIELD_MARKERS.has(normalizeIstFieldMarker(readAttr(raw, attribute)))
    ))
  ));
}

function hasIstClass(tag, className) {
  return new RegExp(`(?:^|\\s)${className}(?:\\s|$)`, 'i').test(readAttr(tag.raw, 'class'));
}

function readIstNativeClassBlocks(html = '', className = '') {
  const source = String(html || '');
  return scanStartTags(source, 'div')
    .filter((tag) => hasIstClass(tag, className))
    .map((tag) => extractBalancedTagBlock(source.slice(tag.end), tag.name))
    .filter(Boolean);
}

/**
 * The live SuccessFactors portal renders a filled detail as:
 * jobDisplayShell > jobDisplay > content > job > "Sorry, ... filled.".
 * Keep this proof tied to that native container and refuse it when any active
 * native field marker is present, so a sidebar or template text cannot certify
 * a removed detail.
 */
function hasIstRemovedPageEvidence(html = '') {
  const source = String(html || '');
  if (hasIstActiveDetailMarkers(source)) return false;

  const jobBlocks = readIstNativeClassBlocks(source, 'jobDisplayShell')
    .flatMap((shell) => readIstNativeClassBlocks(shell, 'jobDisplay'))
    .flatMap((display) => readIstNativeClassBlocks(display, 'content'))
    .flatMap((content) => readIstNativeClassBlocks(content, 'job'));

  return jobBlocks.some((job) => (
    IST_NATIVE_FILLED_MESSAGE_RE.test(normalizeSpace(stripHtml(job)))
  ));
}

function addIstRoleTenantEvidence(detail) {
  if (!detail.tenant && !detail.tenantName && hasVerifiedIstRoleTenantSignal(detail)) {
    detail.tenant = IST_COMPANY_NAME;
  }
  return detail;
}

/**
 * Classify one detail response without guessing through a missing template.
 * Removed entries are evidence that a sitemap URL is no longer active; every
 * other response needs native title/location/identity evidence before it can
 * count toward the complete detail walk.
 */
export function classifyIstDetailPage({
  sourceUrl = '',
  status = 200,
  finalUrl = sourceUrl,
  redirects = [],
  html = '',
  error = null,
} = {}) {
  const responseStatus = Number(error?.status ?? status);
  if (responseStatus === 404 || responseStatus === 410) {
    return { outcome: 'removed', evidence: `http-${responseStatus}`, sourceUrl };
  }
  if (error || responseStatus >= 500 || responseStatus < 200) {
    return {
      outcome: 'incomplete',
      evidence: Number.isFinite(responseStatus) && responseStatus > 0
        ? `http-${responseStatus}`
        : 'network-error',
      sourceUrl,
      finalUrl,
    };
  }
  if (hasIstRemovedPageEvidence(html)) {
    return { outcome: 'removed', evidence: 'native-filled-message', sourceUrl, finalUrl };
  }
  if (responseStatus >= 300) {
    return {
      outcome: 'incomplete',
      evidence: Number.isFinite(responseStatus) && responseStatus > 0
        ? `http-${responseStatus}`
        : 'network-error',
      sourceUrl,
      finalUrl,
    };
  }

  const detail = addIstRoleTenantEvidence({
    ...extractIstMicrodata(html),
    sourceUrl,
  });
  if (!hasCompleteIstDetailEvidence(detail, sourceUrl)) {
    return {
      outcome: 'incomplete',
      evidence: 'unknown-template',
      sourceUrl,
      finalUrl,
      detail,
    };
  }
  return {
    outcome: 'classified',
    evidence: 'native-detail-fields',
    sourceUrl,
    finalUrl,
    detail,
    isIst: isIstDetailJob(detail, sourceUrl),
  };
}

async function fetchJobDetail(url) {
  console.log(`  📄 Fetching: ${url.split('/').slice(-3, -1).join('/')}`);
  const redirects = [];
  try {
    const html = await fetchHtml(url, { redirectTrace: redirects });
    const finalUrl = redirects.at(-1)?.to || url;
    const result = classifyIstDetailPage({
      sourceUrl: url,
      status: 200,
      finalUrl,
      redirects,
      html,
    });
    if (result.outcome !== 'classified') {
      console.log(`  ⏭️  Skipped — ${result.evidence}`);
      return result;
    }

    const data = result.detail;

    // Get canonical URL if available
    const canonicalRe = /rel="canonical"\s+href="([^"]+)"/i;
    const canonicalMatch = html.match(canonicalRe);
    if (canonicalMatch) {
      data.canonicalUrl = canonicalMatch[1];
    }

    // Extract job ID from URL
    const idMatch = url.match(/\/(\d+)\/?$/);
    data.jobId = idMatch ? idMatch[1] : '';

    data.sourceUrl = url;

    return result;
  } catch (error) {
    const result = classifyIstDetailPage({
      sourceUrl: url,
      status: error?.status || 0,
      finalUrl: redirects.at(-1)?.to || url,
      redirects,
      error,
    });
    console.log(`  ⏭️  Skipped — ${result.evidence}`);
    return result;
  }
}

/* ── Location & canton mapping ─────────────────────────────── */

function parseLocation(locText = '') {
  // Format: "City, CH" or "City"
  const parts = locText.split(',');
  return parts[0].trim();
}

/**
 * Extract the ISO country code from a streetAddress like "City, CH" or
 * "City, IT". Returns the upper-cased 2-letter code, or '' when absent.
 * The detail page's country code is an additional guard for border or
 * ambiguous city names that the shared location table can recognize.
 */
export function parseCountryCode(locText = '') {
  const source = String(locText || '');
  if (/^[A-Za-z]{2}$/.test(source.trim())) {
    const code = source.trim().toUpperCase();
    if (code === 'CH') return 'CH';
    // The portal sometimes emits only a country code for a global posting.
    // Prefer that native country evidence over a coincident canton code (GR,
    // SG, BE, or FR) when no locality is present.
    if (ISO_ALPHA2_COUNTRY_CODES.has(code)) return code;
    return inferAnyCanton(code) === code ? 'CH' : '';
  }
  const suffixMatch = source.match(TRAILING_COUNTRY_CODE_RE);
  if (!suffixMatch) return '';
  const parts = source.split(',');
  const tail = suffixMatch[1].toUpperCase();
  // Inspired's location field also uses the final component for Swiss
  // canton codes (for example, "St. Gallen, SG" and "Fribourg, FR"). A
  // matching canton is Swiss evidence, not a foreign-country code. Resolve
  // only the locality before the suffix so a mismatched code remains foreign
  // (for example, "Zurich, FR").
  const locality = parts.slice(0, -1).join(',').trim();
  return inferAnyCanton(locality) === tail ? 'CH' : tail;
}

/**
 * A detail walk can prove that the global portal has no IST opening only when
 * every fetched page is classifiable. A title alone is not enough: a missing
 * location or tenant marker can be selector drift on an IST posting and must
 * keep the run fail-closed.
 */
export function hasCompleteIstDetailEvidence(detail = {}, sourceUrl = detail.sourceUrl) {
  const location = normalizeSpace(detail.location);
  if (!normalizeSpace(detail.title) || !location) return false;

  const resolvedCanton = inferAnyCanton(location);
  const suffixMatch = location.match(TRAILING_COUNTRY_CODE_RE);
  const suffix = suffixMatch?.[1]?.toUpperCase() || '';
  // `parseCountryCode` is intentionally permissive for the publication
  // filter, but an unassigned/malformed suffix is not evidence that a detail
  // was classified. Keep it fail-closed for the empty-source receipt. A
  // recognized Swiss canton suffix is valid even when it is not an ISO country
  // code (for example `Lugano, TI`).
  if (suffix && !ISO_ALPHA2_COUNTRY_CODES.has(suffix) && suffix !== resolvedCanton) return false;

  const countryCode = parseCountryCode(location);
  const explicitlyForeign = (countryCode && countryCode !== 'CH')
    || isLocationExplicitlyForeign(location);

  const identityValues = [
    detail.company,
    detail.tenant,
    detail.tenantName,
    detail.facility,
    detail.facilityName,
    detail.school,
    detail.schoolName,
    detail.organization,
    detail.site,
    detail.siteName,
    detail.hiringOrganization,
  ]
    .map((value) => normalize(value))
    .filter(Boolean);
  const hasIstTenantEvidence = isIstDetailJob(detail, sourceUrl);

  // A foreign location is not enough on its own: if tenant/identity fields
  // disappear after a schema change, the detail must remain fail-closed.
  // Keep the shared portal identity as evidence for the global foreign walk;
  // Swiss rows still require a non-shared tenant below.
  if (explicitlyForeign) return identityValues.length > 0 || hasIstTenantEvidence;

  // A generic country signal such as `Switzerland` is insufficient: the
  // detail walk must resolve the actual Swiss canton before it can certify
  // that a page was classifiable.
  if (!resolvedCanton || !locationFieldHasSwissSignal(location)) return false;
  if (hasIstTenantEvidence) return true;
  if (hasVerifiedConflictingRoleSummarySchool(detail)) return true;

  // `Inspired Education` is the shared portal owner, not a tenant identity.
  // Any other populated identity field is enough to prove that a Swiss row
  // was classified as another school rather than silently discarded.
  return identityValues.some((value) => !IST_SHARED_PORTAL_COMPANIES.has(value));
}

/**
 * Classify the source/detail boundary for the crawler-health receipt.
 *
 * A complete global detail walk with zero IST jobs is a source-backed empty
 * snapshot. If any detail was not classifiable, keep `selector_miss` so a
 * changed detail schema cannot be mistaken for a quiet school.
 */
export function classifyIstDetailWalk({ discoveredCount, parsedCount, completeDetailCount }) {
  const validCounts = [discoveredCount, parsedCount, completeDetailCount]
    .every((value) => Number.isInteger(value) && value >= 0);
  if (!validCounts || completeDetailCount > discoveredCount || parsedCount > discoveredCount) {
    return { authoritativeEmptySnapshot: false, lastFetchOutcome: 'selector_miss' };
  }
  const complete = discoveredCount === 0 || completeDetailCount === discoveredCount;
  if (!complete) {
    return { authoritativeEmptySnapshot: false, lastFetchOutcome: 'selector_miss' };
  }
  return {
    authoritativeEmptySnapshot: parsedCount === 0 && complete,
    lastFetchOutcome: parsedCount > 0 ? 'ok' : 'filtered_empty',
  };
}

/* ── Job building ──────────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/teacher|insegnante|docente|professor|tutor/i.test(t)) return 'education';
  if (/head\s*of|director|principal|coordinator/i.test(t)) return 'management';
  if (/counselor|counsellor|psych|welfare/i.test(t)) return 'student-services';
  if (/admin|secretary|reception|office/i.test(t)) return 'administration';
  if (/nurse|health|medical/i.test(t)) return 'healthcare';
  if (/it\b|tech|system/i.test(t)) return 'technology';
  if (/librarian|library/i.test(t)) return 'education';
  if (/maintenance|facility|caretaker|custodian/i.test(t)) return 'operations';
  if (/expression of interest/i.test(t)) return 'general';
  return 'education';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(junior|assistant|aide|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|trainee|apprenti)/i.test(t)) return 'ENTRY';
  if (/senior|head|director|principal|lead|chief|coordinator/i.test(t)) return 'SENIOR';
  return 'MID';
}

/**
 * Description fields of one posting: the detail page's own text in its own
 * language. The runner used to append an English paragraph about IST and
 * Inspired Education to it and to write an Italian company blurb of its own
 * into `descriptionByLocale.it` ("Posizione aperta presso la International
 * School of Ticino a …"); neither was published by the source.
 * Under the shared word floor (50 words) nothing is emitted: the merge keeps
 * the stored source body, or the job is not published this run.
 */
export function buildIstDescriptionFields(title, descriptionText, location, canton) {
  // Only the posting's own text over the shared word floor: nothing under it
  // (the merge keeps the stored source body, or omits the job this run).
  return sourceLocaleDescription(meetsSourceBodyFloor(descriptionText) ? descriptionText : '');
}

/**
 * Only source-backed stored records may enter the grace-period merge. A
 * metadata-only row cannot be kept as a live vacancy: it has no source body
 * for the shared quality floor, and without an identity it cannot preserve a
 * route safely. The old IST slice contained exactly such a row after a thin
 * detail was quarantined.
 */
export function filterPublishableIstStoredJobs(jobs) {
  return (Array.isArray(jobs) ? jobs : []).filter((job) => (
    String(job?.url || '').trim()
    && String(job?.title || '').trim()
    && meetsSourceBodyFloor(sourceBodyForJob(job))
  ));
}

// Fossils of the removed builders in stored jobs (see source-locale-description.mjs).
const IST_IT_BLURB_RE = /^Posizione aperta presso la International School of Ticino\b[\s\S]*Inspired Education Group/;
const IST_APPENDED_BLURB_RE = /The International School of Ticino \(IST\) is part of the Inspired Education Group/;

/** Remove the fabricated text of the former builders from a stored job. */
export function dropIstFabricatedText(job) {
  const it = dropFabricatedLocaleText(job, 'it', IST_IT_BLURB_RE);
  const derived = dropTranslationsOfFabricatedSource(job, IST_APPENDED_BLURB_RE);
  return it || derived;
}

/* ── Fetch and build all IST jobs ──────────────────────────── */

export async function fetchIstJobs() {
  console.log(`🏫 Fetching International School of Ticino jobs`);
  console.log(`   Portal: ${IST_COMPANY_HOST}\n`);

  const jobUrls = await discoverIstJobUrls();
  if (jobUrls.length === 0) {
    console.warn('⚠️ No IST job URLs discovered.');
    SUMMARY_COUNTS.parsed = 0;
    if (SUMMARY_COUNTS.authoritativeEmptySnapshot) {
      return markAuthoritativeEmptySnapshot(
        [],
        'IST sitemap response was a valid empty <urlset> with no job entries',
      );
    }
    return [];
  }

  const nativeEmptySnapshot = await discoverIstFacilityEmptySnapshot(jobUrls);
  if (nativeEmptySnapshot) {
    SUMMARY_COUNTS.parsed = 0;
    SUMMARY_COUNTS.lastFetchOutcome = 'filtered_empty';
    SUMMARY_COUNTS.authoritativeEmptySnapshot = true;
    console.log(`  ✅ ${nativeEmptySnapshot.authoritativeEmptyEvidence}.`);
    return nativeEmptySnapshot;
  }

  const jobs = [];
  let titledDetails = 0;
  let completeDetailCount = 0;
  for (const url of jobUrls) {
    const detailResult = await fetchJobDetail(url);
    if (detailResult?.outcome === 'removed') {
      completeDetailCount++;
      continue;
    }
    if (detailResult?.outcome !== 'classified') {
      console.log(`  ⏭️  Skipped — detail walk evidence incomplete`);
      continue;
    }
    const detail = detailResult.detail;
    titledDetails++;
    completeDetailCount++;

    if (!isIstDetailJob(detail)) {
      console.log(`  ⏭️  Skipped — detail belongs to another Inspired tenant: ${detail.title}`);
      continue;
    }

    const title = normalizeSpace(detail.title);
    const rawLocation = normalizeSpace(detail.location);
    const city = parseLocation(rawLocation);

    // The portal is worldwide. Require a resolved Swiss municipality/canton,
    // exclude explicit foreign locations, and then use the detail page's
    // canton as the per-announcement source of truth.
    const countryCode = parseCountryCode(rawLocation);
    if (countryCode && countryCode !== 'CH') {
      console.log(`  ⏭️  Skipped — ${city}, ${countryCode} is not in Switzerland`);
      continue;
    }

    if (
      !rawLocation ||
      isLocationExplicitlyForeign(rawLocation) ||
      !isTargetSwissLocation(rawLocation, { includeBorderProximity: false })
    ) {
      console.log(`  ⏭️  Skipped — unresolved or non-Swiss location: ${rawLocation || 'missing'}`);
      continue;
    }

    const canton = inferAnyCanton(rawLocation);
    if (!canton || !city) {
      console.log(`  ⏭️  Skipped — canton/city not resolved from: ${rawLocation}`);
      continue;
    }
    const publicUrl = detail.canonicalUrl || url;

    const { description, descriptionByLocale, sourceLang } = buildIstDescriptionFields(title, detail.description, city, canton);

    const slug = slugify(title, 'ist');

    const job = {
      url: publicUrl,
      applyUrl: publicUrl,
      title,
      company: IST_COMPANY_NAME,
      companyKey: IST_KEY,
      location: city,
      canton,
      country: 'CH',
      description,
      descriptionByLocale,
      // Title and slug in the body's source slot, not a fixed `en`/`it`.
      ...sourceSlotTitleAndSlug(title, slug, sourceLang),
      slug,
      category: detectCategory(title),
      ...withLegacyPostingDay(sourcePostingDateFields(detail.datePosted)),
      source: 'ist-inspirededu-crawler',
      sourceLang,
      employmentType: 'FULL_TIME',
      experienceLevel: detectExperienceLevel(title),
      sector: 'Istruzione / Scuola internazionale',
      _targetScope: { canton, location: city },
    };

    if (detail.jobId) job.jobReqId = detail.jobId;

    jobs.push(job);
  }

  SUMMARY_COUNTS.parsed = jobs.length;
  const detailWalk = classifyIstDetailWalk({
    discoveredCount: jobUrls.length,
    parsedCount: jobs.length,
    completeDetailCount,
  });
  SUMMARY_COUNTS.authoritativeEmptySnapshot = detailWalk.authoritativeEmptySnapshot;
  SUMMARY_COUNTS.lastFetchOutcome = detailWalk.lastFetchOutcome;
  if (jobs.length === 0 && titledDetails > 0 && !detailWalk.authoritativeEmptySnapshot) {
    console.warn(
      `⚠️ IST detail walk was incomplete (${completeDetailCount}/${jobUrls.length} pages classifiable); `
      + 'keeping the empty result fail-closed.',
    );
  }
  console.log(`\n📋 Total unique IST jobs discovered: ${jobs.length}`);
  if (detailWalk.authoritativeEmptySnapshot) {
    return markAuthoritativeEmptySnapshot(
      [],
      `complete IST detail walk classified ${completeDetailCount}/${jobUrls.length} pages with zero IST jobs`,
    );
  }
  return jobs;
}

/* ── Merge into data/jobs.json ─────────────────────────────── */

function filterEmpty(obj = {}) {
  if (!obj || typeof obj !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v && String(v).trim()) out[k] = v;
  }
  return out;
}

async function mergeIstJobs(discoveredJobs) {
  const existing = readExistingCrawlerJobs(IST_KEY, DATA_JOBS);
  const allJobs = Array.isArray(existing) ? [...existing] : [];

  const nonIstJobs = allJobs.filter((j) => !isLegacyIstJob(j));
  const existingIstJobs = allJobs.filter(isLegacyIstJob);
  const fossils = existingIstJobs.filter((job) => dropIstFabricatedText(job)).length;
  if (fossils > 0) console.log(`  🧹 Dropped fabricated IST text from ${fossils} stored job(s); they will be retranslated`);
  const publishableExistingIstJobs = filterPublishableIstStoredJobs(existingIstJobs);
  const preMergeIstJobs = existingIstJobs.filter(isIstJob);
  if (publishableExistingIstJobs.length < existingIstJobs.length) {
    console.log(
      `  ⏭️  Excluded ${existingIstJobs.length - publishableExistingIstJobs.length} `
      + 'metadata-only or thin IST stored job(s) from grace retention',
    );
  }
  // Under the shared word floor the builder emits no body: keep the stored
  // source body (fossils already dropped above), or omit the job this run.
  const withBody = keepStoredSourceBodies(discoveredJobs, existingIstJobs, (url) => extractStableJobId(url) || url);
  if (withBody.length < discoveredJobs.length) {
    console.log(`  ⏭️ ${discoveredJobs.length - withBody.length} job(s) without a source body over the word floor: not published this run`);
  }
  discoveredJobs = withBody;

  const existingKeys = new Set(
    publishableExistingIstJobs.map((j) => extractStableJobId(j?.url)).filter(Boolean)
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
  const merged = mergePreserveLocaleData(publishableExistingIstJobs, discoveredJobs).map((job) => ({
    ...withLegacyPostingDay(job),
    company: IST_COMPANY_NAME,
    companyKey: IST_KEY,
    country: 'CH',
    source: 'ist-inspirededu-crawler',
  }));
  // Non-source slots the merge kept that are not in their own language go
  // back to the translation pipeline.
  for (const job of merged) dropStaleLocaleDescriptions(job);

  const final = [...nonIstJobs, ...merged];

  writeJsonAtomic(DATA_JOBS, final);
  fs.mkdirSync(path.dirname(PUBLIC_JOBS), { recursive: true });
  writeJsonAtomic(PUBLIC_JOBS, final);

  console.log(`\n📦 Merge results:`);
  console.log(`  ➕ Added: ${added}`);
  console.log(`  🔄 Updated: ${updated}`);
  console.log(`  🗑️  Removed (stale): ${removed}`);
  console.log(`  📊 Total jobs in file: ${final.length}`);

  return {
    added,
    updated,
    removed,
    total: final.length,
    publishedIstJobs: merged.length,
    preMergeIstJobs,
  };
}

/* ── Adapter management ────────────────────────────────────── */

function updateAdapterConfig() {
  const adapterPath = path.join(ADAPTERS_DIR, `${IST_KEY}.json`);

  const adapter = fs.existsSync(adapterPath)
    ? JSON.parse(fs.readFileSync(adapterPath, 'utf-8'))
    : {};

  adapter.companyKey = IST_KEY;
  adapter.companyName = IST_COMPANY_NAME;
  adapter.companyHost = IST_COMPANY_HOST;
  adapter.enabled = true;
  adapter.priority = Math.max(adapter.priority || 0, 10);
  adapter.crawlerModes = ['sitemap', 'html', 'jsonld'];
  adapter.seedUrls = IST_DISCOVERY_SEED_URLS;
  adapter.notes = 'SuccessFactors RMK / Jobs2Web portal at jobs.inspirededu.com — search is AJAX-loaded, so discovery reads the complete sitemap and filters each detail by isTargetSwissLocation() plus inferAnyCanton(). seedUrls contains the stable sitemap entry point; foreign or unresolved locations are never published.';
  adapter.updatedAt = new Date().toISOString();

  fs.mkdirSync(path.dirname(adapterPath), { recursive: true });
  fs.writeFileSync(adapterPath, JSON.stringify(adapter, null, 2) + '\n');
  console.log(`📝 Adapter ${IST_KEY} updated with ${IST_DISCOVERY_SEED_URLS.length} stable seed URLs.`);
}

/* ── Base crawler (AI localization only) ───────────────────── */

function runBaseCrawler() {
  return runDedicatedBaseCrawler({
    root: ROOT,
    companyKeys: IST_KEY,
    localizeOnlyCompanyKeys: IST_KEY,
    forceLocalizeKeys: IST_KEY,
    disableWorkdayForce: true,
    localizeExistingOnly: true,
    extraEnv: {
      JOBS_CRAWLER_MAX_JOB_LINKS: '100000',
      JOBS_CRAWLER_MAX_GENERIC_DETAIL_PAGES: '100000',
    },
  });
}

/* ── Post-processing ───────────────────────────────────────── */

function postProcessIstJobs() {
  if (!fs.existsSync(DATA_JOBS)) return;
  const raw = readJsonFile(DATA_JOBS);
  const jobs = Array.isArray(raw) ? raw : [];
  let fixed = 0;
  let dropped = 0;
  const nextJobs = [];

  for (const job of jobs) {
    if (!isIstJob(job)) {
      nextJobs.push(job);
      continue;
    }

    const location = parseLocation(normalizeSpace(job.location || job.addressLocality || ''));
    const rawLocation = normalizeSpace([job.location, job.addressLocality].filter(Boolean).join(', '));
    const canton = inferAnyCanton(rawLocation);
    if (
      !location ||
      !canton ||
      isLocationExplicitlyForeign(rawLocation) ||
      !isTargetSwissLocation(rawLocation, { includeBorderProximity: false })
    ) {
      dropped++;
      console.warn(`  ⏭️  Dropped IST row with unresolved or non-Swiss location: ${rawLocation || 'missing'}`);
      continue;
    }

    if (job.company !== IST_COMPANY_NAME) {
      job.company = IST_COMPANY_NAME;
      fixed++;
    }
    if (job.companyKey !== IST_KEY) {
      job.companyKey = IST_KEY;
      fixed++;
    }
    job.country = 'CH';
    if (job.canton !== canton) {
      job.canton = canton;
      fixed++;
    }
    if (job.location !== location) {
      job.location = location;
      fixed++;
    }
    nextJobs.push(job);
  }

  if (fixed > 0 || dropped > 0) {
    writeJsonAtomic(DATA_JOBS, nextJobs);
    writeJsonAtomic(PUBLIC_JOBS, nextJobs);
    console.log(`🔧 Post-processed IST jobs (fixed ${fixed}, dropped ${dropped}).`);
  }
}

/* ── Stats & validation ────────────────────────────────────── */

function logStats(beforeSnapshot = new Map()) {
  if (!fs.existsSync(DATA_JOBS)) {
    console.log('ℹ️ jobs.json not found — no stats available.');
    return { total: 0 };
  }
  const raw = readJsonFile(DATA_JOBS);
  const allJobs = Array.isArray(raw) ? raw : [];
  const istJobs = allJobs.filter(isIstJob);

  console.log(`\n📊 === International School of Ticino Job Stats ===`);
  const byCanton = new Map();
  for (const job of istJobs) {
    const canton = job.canton || 'UNKNOWN';
    byCanton.set(canton, (byCanton.get(canton) || 0) + 1);
  }
  const cantonSummary = [...byCanton.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([canton, count]) => `${canton}: ${count}`)
    .join(', ') || 'none';
  console.log(`  🏫 Total IST jobs: ${istJobs.length} (${cantonSummary})`);

  if (istJobs.length > 0) {
    console.log(`  📋 Jobs:`);
    for (const job of istJobs) {
      console.log(`     - ${job.title} (${job.location || 'unknown'}, ${job.canton || '??'})`);
    }
  }

  const afterSnapshot = snapshotJobSlugs(istJobs);
  const crawlDiff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(crawlDiff, 'IST');
  writeCrawlChangeSummaryToGH(crawlDiff, 'IST');
  return { total: istJobs.length, crawlDiff };

}

function validateLocales() {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_IST_STRICT',
    label: 'International School of Ticino',
    dataJobsPath: DATA_JOBS,
    isTargetJob: isIstJob,
    locales: LOCALES,
    isTrustedDomain: isTrustedDomain,
    untrustedDomainReason: 'url_not_inspirededu_domain',
    failWhenNoJobs: false,
    noJobsMessage: 'No IST jobs found — the school may not have active openings.',
  });
}

async function rewriteStoredJobsWithoutThinSource(storedJobs) {
  return rewritePreparedStoredJobs({
    prepare: (jobs) => jobs,
    storedJobs,
    companyKey: IST_KEY,
    companyLabel: IST_COMPANY_NAME,
    write: (jobs, options) => writeJobsCrawlerSliceVerified(IST_KEY, jobs, {
      isTargetJob: isIstJob,
      ...options,
    }),
    assemble: () => assembleJobsDataset(),
  });
}

/**
 * Publish a source-proven zero and retire the previous IST slice. The native
 * facet stamp is the only path allowed to bypass the N→0 shrink guard; an
 * unproven empty result continues through the soft-exit path below.
 */
async function publishAuthoritativeEmptySnapshot(beforeSnapshot, evidence) {
  const priorJobs = readExistingCrawlerJobs(IST_KEY, DATA_JOBS).filter(isIstJob);
  const emptyDiff = computeCrawlDiff(beforeSnapshot, new Map());
  const archived = archiveRemovedJobsToSlice(priorJobs, IST_KEY);

  writeJobsCrawlerSlice(IST_KEY, [], {
    skipShrinkGuard: true,
    preserveExistingSlugs: true,
  });
  writeJsonAtomic(DATA_JOBS, []);
  writeJsonAtomic(PUBLIC_JOBS, []);
  printCrawlChangeSummary(emptyDiff, 'IST');
  writeCrawlChangeSummaryToGH(emptyDiff, 'IST');

  const durationMs = getCrawlerElapsedMs();
  writeSummaryCrawlerSlice({
    key: IST_KEY,
    label: 'International School of Ticino',
    generatedAt: new Date().toISOString(),
    total: 0,
    discovered: SUMMARY_COUNTS.discovered,
    parsed: 0,
    written: 0,
    lastFetchOutcome: 'filtered_empty',
    abortKind: null,
    authoritativeEmptySnapshot: true,
    authoritativeSnapshotVerified: true,
    authoritativeEmptyEvidence: evidence,
    newCount: 0,
    updatedCount: 0,
    removedCount: emptyDiff.removedJobs.length,
    unchangedCount: 0,
    durationMs,
    avgDurationMs: durationMs,
    durationHistory: [durationMs],
    newJobs: [],
    updatedJobs: [],
    removedJobs: emptyDiff.removedJobs.slice(0, 30),
    unchangedJobs: [],
  });
  await assembleJobsDataset();
  console.log(
    `ℹ️ Persisted authoritative IST zero; archived ${archived} expired route(s).`,
  );
}

/* ── Main ──────────────────────────────────────────────────── */

async function main() {
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(IST_KEY, 'International School of Ticino', SUMMARY_COUNTS);
  let crawlDiff = { newJobs: [], updatedJobs: [], removedJobs: [], unchangedCount: 0, unchangedJobs: [] };
  console.log('═══════════════════════════════════════════════');
  console.log('  International School of Ticino — Crawler');
  console.log('═══════════════════════════════════════════════');
  console.log(`  Portal: ${IST_COMPANY_HOST}\n`);

  // Snapshot before
  const beforeSnapshot = snapshotJobSlugs(readExistingCrawlerJobs(IST_KEY, DATA_JOBS).filter(isIstJob))

  // Phase 1: Discover job URLs
  const discoveredJobs = await fetchIstJobs();

  if (isAuthoritativeEmptySnapshot(discoveredJobs)) {
    console.log('\n✅ IST source proves there are no active IST postings.');
    updateAdapterConfig();
    await publishAuthoritativeEmptySnapshot(
      beforeSnapshot,
      discoveredJobs.authoritativeEmptyEvidence,
    );
    return;
  }

  if (discoveredJobs.length === 0) {
    console.log('\n⚠️ No IST jobs discovered.');
    console.log('   The careers portal may have no current Swiss openings.');
    console.log('   Keeping valid existing jobs and quarantining thin-source rows.');
    await rewriteStoredJobsWithoutThinSource(
      readExistingCrawlerJobs(IST_KEY, DATA_JOBS).filter(isIstJob),
    );
    // Refresh adapter metadata even on the empty path so its stable discovery
    // seeds never drift back to a frozen per-job URL between live openings.
    updateAdapterConfig();
    const _cdResult = logStats(beforeSnapshot);
    crawlDiff = _cdResult.crawlDiff || crawlDiff;
    const _durationMs = getCrawlerElapsedMs();
    writeSummaryCrawlerSlice({
      key: IST_KEY,
      label: 'International School of Ticino',
      generatedAt: new Date().toISOString(),
      total: _cdResult.total,
      discovered: SUMMARY_COUNTS.discovered,
      parsed: SUMMARY_COUNTS.parsed,
      lastFetchOutcome: SUMMARY_COUNTS.lastFetchOutcome,
      authoritativeEmptySnapshot: SUMMARY_COUNTS.authoritativeEmptySnapshot === true,
      written: _cdResult.total,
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
    return;
  }

  // Phase 2: Update adapter config
  updateAdapterConfig();

  // Phase 3: Merge into data/jobs.json
  const mergeResult = await mergeIstJobs(discoveredJobs);

  // A discovered detail can still be quarantined by the shared source-body
  // floor. In that case the merged scratch dataset has no IST rows, but the
  // localize-only runner would otherwise fall back to the previous crawler
  // slice and then return before its final slice write. That leaves a stale
  // metadata-only row indexed indefinitely (the recurring #5253 failure).
  // Reuse the normal soft-exit writer so the stale row is removed with
  // housekeeping proof instead of weakening the source-body gate.
  if (mergeResult.publishedIstJobs === 0) {
    await rewriteStoredJobsWithoutThinSource(
      mergeResult.preMergeIstJobs,
    );
    updateAdapterConfig();
    const _cdResult = logStats(beforeSnapshot);
    crawlDiff = _cdResult.crawlDiff || crawlDiff;
    const _durationMs = getCrawlerElapsedMs();
    writeSummaryCrawlerSlice({
      key: IST_KEY,
      label: 'International School of Ticino',
      generatedAt: new Date().toISOString(),
      total: _cdResult.total,
      discovered: SUMMARY_COUNTS.discovered,
      parsed: SUMMARY_COUNTS.parsed,
      lastFetchOutcome: SUMMARY_COUNTS.lastFetchOutcome,
      authoritativeEmptySnapshot: false,
      authoritativeSnapshotVerified: false,
      written: _cdResult.total,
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
    return;
  }

  // Phase 4: Run base crawler for AI localization
  console.log('\n🌐 Running base crawler for AI localization of IST jobs...');
  await runBaseCrawler();

  // Phase 5: Post-process
  postProcessIstJobs();

  // Phase 6: Log stats
  const stats = logStats(beforeSnapshot);
  if (stats.total === 0) {
    console.log('ℹ️ No IST jobs found after crawl. No error — exiting OK.');
    return;
  }

  // Phase 7: Validate locale coverage
  validateLocales();

  console.log('\n✅ International School of Ticino crawler complete.');

  // Write per-crawler slice and reassemble global dataset
  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isIstJob) : [];
  writeJobsCrawlerSlice(IST_KEY, _sliceJobs);
  writeSummaryCrawlerSlice({
    key: IST_KEY,
    label: 'International School of Ticino',
    generatedAt: new Date().toISOString(),
    total: _sliceJobs.length,
    discovered: SUMMARY_COUNTS.discovered,
    parsed: SUMMARY_COUNTS.parsed,
    lastFetchOutcome: SUMMARY_COUNTS.lastFetchOutcome,
    authoritativeEmptySnapshot: false,
    authoritativeSnapshotVerified: false,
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

const isDirectRun = process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();

if (isDirectRun) {
  main().catch((err) => exitCrawlerOnError(err, 'International School of Ticino'));
}
