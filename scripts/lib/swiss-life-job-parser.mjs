#!/usr/bin/env node
/**
 * Swiss Life job parser — Workday API fetcher and job builder.
 *
 * Swiss Life uses a Workday ATS. The public career site is embedded via
 * Prospective.ch iframe at swisslife.ch, but the underlying data comes
 * from Workday at swisslife.wd3.myworkdayjobs.com.
 *
 * API:
 *   - POST /wday/cxs/swisslife/Swiss_Life_Career_Site/jobs  — paginated listing
 *   - GET  /wday/cxs/swisslife/Swiss_Life_Career_Site{externalPath} — job detail
 *
 * Scope: all Swiss locations — kept by location TEXT, NOT brittle Workday
 * location facet UUIDs.
 *
 * Source: https://www.swisslife.ch/en/about-us/job-careers/our-vacancies.html
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllSwissLifeJobs()  — Fetch and parse all Swiss jobs
 *   - isSwissLifeJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()        — Validate URLs belong to this company
 *   - slugify() / stripHtml()  — Re-exported from crawler-template.mjs
 */
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { resolveLocalityAddress } from './swiss-structured-address.mjs';
import { detectLang, isLocationExplicitlyForeign } from './dedicated-crawler-common.mjs';
import { parseNonNegativeSourceCount } from './source-count.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { inferAnyCanton, isKnownSwissCity, isSwissLocationText, isTargetSwissLocation } from './target-swiss-locations.mjs';
import { createWorkdayRequestContext, fetchWorkdayJsonWithRetry, firstLocationSegment, shouldPropagateWorkdayFetchError, workdayPostingDateFields } from './ats-clients/workday-client.mjs';
import {
  recoverWorkdayPrimarySwissPlace,
  workdayStructuredForeignPrimaryCountry,
} from './workday-swiss-job-parser-common.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const SWISS_LIFE_KEY = 'swiss-life';
export const SWISS_LIFE_COMPANY_NAME = 'Swiss Life';
export const SWISS_LIFE_COMPANY_DOMAIN = 'swisslife.ch';

const WORKDAY_API_BASE =
  'https://swisslife.wd3.myworkdayjobs.com/wday/cxs/swisslife/Swiss_Life_Career_Site';
const WORKDAY_PUBLIC_BASE =
  'https://swisslife.wd3.myworkdayjobs.com/en-US/Swiss_Life_Career_Site';

// Location detection is text-based via the shared all-canton helpers, NOT
// brittle Workday location UUIDs. Workday recycles/renames location facet IDs
// when Swiss Life restructures its agencies, so we fetch all postings and keep
// those whose location text resolves to Switzerland.
function isSwissLifeLocationText(text = '') {
  const value = String(text || '');
  return isTargetSwissLocation(value, { includeGrigioni: true, includeBorderProximity: false })
    || isSwissLocationText(value);
}

const PAGE_SIZE = 20;

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function swissLifePostingKey(posting = {}) {
  const id = [
    (posting.bulletFields || [])[0],
    posting.externalPath,
  ]
    .map((value) => String(value ?? '').trim())
    .find(Boolean);
  return id ? `id:${id}` : '';
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Swiss Life.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isSwissLifeJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === SWISS_LIFE_KEY ||
    key.startsWith('swiss-life') ||
    company.includes('swiss life') ||
    url.includes('swisslife.ch') ||
    url.includes('swisslife.wd3.myworkdayjobs.com')
  );
}

/**
 * Validate that a URL belongs to Swiss Life's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'swisslife.ch' ||
      host.endsWith('.swisslife.ch') ||
      host === 'swisslife.wd3.myworkdayjobs.com'
    );
  } catch {
    return false;
  }
}

/* ── Category Detection ────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(ingegner|engineer|entwickl)/.test(t)) return 'Ingegneria';
  if (/\b(techni|tecnic|mecanic|elektr|install)/.test(t)) return 'Tecnica';
  if (/\b(admin|segret|contab|buchhalt|account)/.test(t)) return 'Amministrazione';
  if (/\b(vendita|sales|verkauf|commerce|immobil|courtier|makler)/.test(t)) return 'Commerciale';
  if (/\b(logist|magazz|lager|warehouse)/.test(t)) return 'Logistica';
  if (/\b(produz|operat|operator|manufactur)/.test(t)) return 'Produzione';
  if (/\b(qualit|qa|qc|quality)/.test(t)) return 'Qualità';
  if (/\b(it|software|develop|programm)/.test(t)) return 'IT';
  if (/\b(hr|human|risorse|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(market|kommunik|comunicaz)/.test(t)) return 'Marketing';
  if (/\b(finanz|finance|financ|prévoyance|vorsorge|wealth|conseill|berat)/.test(t)) return 'Finanza';
  if (/\b(legal|giurid|recht)/.test(t)) return 'Legale';
  if (/\b(support|customer|kundenserv)/.test(t)) return 'Supporto';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab)/.test(t)) return 'senior';
  if (/\b(erfahrung|expérience|experienced)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(timeType = '') {
  const t = normalize(timeType);
  if (/\bfull/i.test(t)) return 'FULL_TIME';
  if (/\bpart/i.test(t)) return 'PART_TIME';
  return 'FULL_TIME';
}

/* ── Workday API Client ───────────────────────────────────── */

/**
 * Fetch JSON from the Workday API with timeout handling and bounded retries for
 * transient responses such as rate limits.
 */
async function fetchJson(url, requestContext, options = {}) {
  const {
    timeoutMs: configuredTimeoutMs,
    method = 'GET',
    body,
    throwOnError = false,
  } = options;
  const timeoutMs = Number(configuredTimeoutMs) || Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  try {
    return await fetchWorkdayJsonWithRetry(WORKDAY_API_BASE, url, {
      method,
      body,
      timeoutMs,
      retries: 3,
      userAgent: process.env.JOBS_CRAWLER_USER_AGENT ||
        'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)',
      requestContext,
    });
  } catch (err) {
    if (shouldPropagateWorkdayFetchError(err, throwOnError)) throw err;
    console.warn(`⚠️ Fetch failed for ${url}: ${err?.message || err}`);
    return null;
  }
}

/**
 * Refuse to publish a national result set unless pagination reached a
 * provable terminal condition. A short page is not terminal while Workday
 * still declares records that have not been read.
 */
export function assertSwissLifeNationalReadComplete({
  terminationProven = false,
  totalHits = null,
  recordsSeen = 0,
} = {}) {
  if (terminationProven && (totalHits === null || recordsSeen >= totalHits)) return;
  const coverage = totalHits === null
    ? `${recordsSeen} records fetched without a proven terminal page`
    : `${recordsSeen} of ${totalHits} declared records fetched`;
  throw new Error(
    `Swiss Life national Workday read is incomplete: ${coverage}. `
    + 'Refusing to conclude anything about Swiss openings from a truncated set.',
  );
}

/**
 * List candidate Swiss Life postings via Workday API.
 *
 * We do NOT filter by Workday location facet IDs (they go stale whenever Swiss
 * Life restructures its general agencies). Instead we page through ALL postings
 * (appliedFacets:{}) and exclude only rows whose location is explicitly
 * foreign. Swiss, multi-location, and unclassified rows go to detail parsing,
 * which must prove Swiss or foreign before the snapshot returns.
 * Pagination advances offset by the actual page length. A short page is not
 * treated as terminal: Workday can return one mid-set while still declaring a
 * higher total. We stop only on an empty page or after reaching a positive
 * declared total; an incomplete read fails closed.
 */
export async function fetchSwissListings({ browserFallback } = {}) {
  const requestContext = createWorkdayRequestContext(WORKDAY_API_BASE, { browserFallback });
  try {
    return await fetchSwissListingsWithContext(requestContext);
  } finally {
    await requestContext.close();
  }
}

async function fetchSwissListingsWithContext(requestContext) {
  const seen = new Map();
  const seenSourceRecordKeys = new Set();
  let offset = 0;
  let totalHits = null;
  let recordsSeen = 0;
  let terminationProven = false;
  let pages = 0;
  const MAX_PAGES = 100;

  while (true) {
    console.log(`  📄 Fetching postings at offset ${offset}...`);
    const data = await fetchJson(`${WORKDAY_API_BASE}/jobs`, requestContext, {
      method: 'POST',
      body: JSON.stringify({
        appliedFacets: {},
        limit: PAGE_SIZE,
        offset,
        searchText: '',
      }),
      throwOnError: true,
    });

    if (!data || !Array.isArray(data.jobPostings)) {
      if (offset === 0) console.warn('  ⚠️ Failed to fetch Workday listings.');
      break;
    }

    const hasReportedTotal = data.total !== null && data.total !== undefined;
    const reportedTotal = hasReportedTotal ? parseNonNegativeSourceCount(data.total) : null;
    if (hasReportedTotal && reportedTotal === null) {
      throw new Error(`Swiss Life national Workday page ${pages + 1} has an invalid declared total`);
    }
    if (reportedTotal > 0) {
      if (totalHits !== null && totalHits !== reportedTotal) {
        throw new Error(`Swiss Life national Workday total changed from ${totalHits} to ${reportedTotal}`);
      }
      totalHits = reportedTotal;
    }
    pages += 1;

    const pageRecordKeys = data.jobPostings.map(swissLifePostingKey);
    if (pageRecordKeys.some((key) => !key)) {
      throw new Error(
        `Swiss Life national Workday page ${pages} contains a record without a stable record identity (requisition ID/path). `
        + 'Refusing to count a source row that the final deduplication map cannot retain.',
      );
    }
    const uniquePageRecordKeys = [...new Set(pageRecordKeys)];
    const newRecordKeys = uniquePageRecordKeys.filter((key) => !seenSourceRecordKeys.has(key));
    if (uniquePageRecordKeys.length !== pageRecordKeys.length || newRecordKeys.length !== uniquePageRecordKeys.length) {
      throw new Error(
        `Swiss Life national Workday page ${pages} made no progress: repeated page or no new records. `
        + 'Refusing to conclude national coverage from a duplicated response.',
      );
    }
    for (const key of newRecordKeys) seenSourceRecordKeys.add(key);

    for (const posting of data.jobPostings) {
      const locText = posting.locationsText || '';
      if (isLocationExplicitlyForeign(locText)) continue;
      // Unclassified rows remain candidates; the national feed is complete,
      // but only detail's structured country/locality can classify them.
      const key = swissLifePostingKey(posting);
      if (!seen.has(key)) {
        seen.set(key, posting);
      }
    }

    const pageCount = uniquePageRecordKeys.length;
    recordsSeen += newRecordKeys.length;
    offset += pageCount;
    if (pageCount === 0) {
      terminationProven = true;
      break;
    }
    if (totalHits !== null && recordsSeen >= totalHits) {
      terminationProven = true;
      break;
    }
    if (pages >= MAX_PAGES) {
      console.warn(`  ⚠️ Reached pagination safety cap (${MAX_PAGES} pages); stopping.`);
      break;
    }
    await new Promise((r) => setTimeout(r, 300));
  }

  assertSwissLifeNationalReadComplete({ terminationProven, totalHits, recordsSeen });
  return [...seen.values()];
}

/**
 * Fetch full detail for a single job from Workday.
 */
async function fetchJobDetail(externalPath, requestContext) {
  return fetchJson(`${WORKDAY_API_BASE}${externalPath}`, requestContext);
}

/* ── Location helpers ─────────────────────────────────────── */

/**
 * Extract a city name from Workday's locationsText field.
 * Handles "N Locations" format by returning empty string.
 */
export function parseWorkdayLocation(locText = '') {
  return firstLocationSegment(locText).split(/\s*,\s*/)[0].trim();
}

/**
 * Resolve the Swiss city for a job from detail data.
 *
 * Multi-location postings ("N Locations") only reveal their real sites here, so
 * we confirm Swiss membership from the detail page (primary location,
 * additionalLocations — string or `{descriptor}` — and the requisition
 * descriptor). Returns the first candidate whose city is a known Swiss
 * municipality, or '' when none is (caller skips it without a fallback).
 *
 * A candidate that only yields a canton is not a locality: the agency labels
 * `GA Wil`, `GA Graubünden` or `GS Yverdon-les-Bains` name a general agency
 * or its branch office, and `Rapperswil Rathausstrasse` names a homonym
 * (Rapperswil BE / the former SG commune) with a street. Accepting them let
 * `resolveLocalityAddress` publish the canton capital's full tuple
 * (`St. Gallen`, `Gallusstrasse 14`, `9000`) as the workplace (issue 9838).
 * The workplace is never deduced from the agency region.
 */
export function resolveSwissLifeLocation(info = {}, listingLocText = '') {
  const additionalLocations = Array.isArray(info.additionalLocations)
    ? info.additionalLocations.map((l) => (typeof l === 'string' ? l : l?.descriptor || ''))
    : [];
  const candidates = [
    info.location || '',
    ...additionalLocations,
    info.jobRequisitionLocation?.descriptor || '',
    listingLocText || '',
  ];

  for (const value of candidates) {
    const text = normalizeSpace(value);
    if (!isSwissLifeLocationText(text)) continue;
    const city = parseWorkdayLocation(text);
    // No fabricated city or canton: only a known municipality is a locality.
    if (city && isKnownSwissCity(city) && inferAnyCanton(city)) return city;
  }
  return '';
}

/* ── Main fetch function ──────────────────────────────────── */

/**
 * Fetch all Swiss Life jobs from the Workday API.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllSwissLifeJobs() {
  const requestContext = createWorkdayRequestContext(WORKDAY_API_BASE);
  try {
    return await fetchAllSwissLifeJobsWithContext(requestContext);
  } finally {
    await requestContext.close();
  }
}

async function fetchAllSwissLifeJobsWithContext(requestContext) {
  console.log(`🔍 Fetching Swiss Life jobs from Workday API`);
  console.log(`   API: ${WORKDAY_API_BASE}/jobs`);
  console.log(`   Keeping Swiss locations across all 26 cantons by location text\n`);

  const listings = await fetchSwissListingsWithContext(requestContext);
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No Swiss job listings returned from Workday API.');
    return [];
  }

  console.log(`\n  📋 Unique Swiss listings found: ${listings.length}\n`);

  const jobs = [];
  for (const listing of listings) {
    const externalPath = listing.externalPath;
    if (!externalPath) throw new Error('Swiss Life Workday Swiss listing is missing externalPath ID.');

    console.log(`  📄 Fetching detail: ${listing.title}`);
    const detail = await fetchJobDetail(externalPath, requestContext);

    const info = detail?.jobPostingInfo || {};
    const title = normalizeSpace(info.title || listing.title || '');
    if (!title || title.length < 3) {
      throw new Error(`Swiss Life Workday candidate ${externalPath} has no usable title.`);
    }

    // Confirm Swiss membership from detail. Multi-location and unclassified
    // postings remain candidates until the source resolves their country.
    const resolvedCity = resolveSwissLifeLocation(info, listing.locationsText);
    // A primary the commune gazetteer cannot place (a locality, an address)
    // gets the shared Workday recovery: official directory or postal code,
    // only on the req's structured Swiss country (workday-swiss-job-parser-common).
    const recovered = resolvedCity ? null : recoverWorkdayPrimarySwissPlace(info);
    const city = resolvedCity || recovered?.location || '';
    if (!city) {
      const primaryLocation = info.location || listing.locationsText || '';
      const foreignEvidence = workdayStructuredForeignPrimaryCountry(info)
        || (isLocationExplicitlyForeign(primaryLocation) ? primaryLocation : '');
      if (foreignEvidence) {
        console.log(`  ⏭️  Skipped — explicit foreign primary location (${foreignEvidence})`);
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      throw new Error(`Swiss Life Workday candidate ${externalPath} has no verifiable Swiss or explicit foreign location: ${primaryLocation || '(empty)'}.`);
    }
    const canton = recovered ? recovered.canton : inferAnyCanton(city);
    if (!canton) {
      throw new Error(`Swiss Life Workday candidate ${externalPath} has no inferable canton for ${city}.`);
    }
    // La località della vacancy, non il capoluogo di ripiego: `Buchs SG`
    // usciva come `addressLocality: St. Gallen` (audit-parser-quality, issue
    // 5253). Un'etichetta d'agenzia (`GA Wil`) non arriva fin qui: non è un
    // comune e `resolveSwissLifeLocation` la scarta (issue 9838).
    const fallbackAddress = resolveLocalityAddress({ city, canton });
    const sourceAddress = typeof info.streetAddress === 'string'
      ? info.streetAddress
      : typeof info.address === 'string'
        ? info.address
        : info.address?.streetAddress || info.address?.addressLine1 || '';
    const sourcePostalCode = info.postalCode
      || info.zipCode
      || info.address?.postalCode
      || info.address?.zipCode
      || '';
    const normalizedSourceAddress = normalizeSpace(sourceAddress);
    const normalizedSourcePostalCode = normalizeSpace(sourcePostalCode);
    const resolvedAddress = normalizedSourceAddress && normalizedSourcePostalCode
      ? {
        addressLocality: city,
        streetAddress: normalizedSourceAddress,
        postalCode: normalizedSourcePostalCode,
      }
      : fallbackAddress;
    const descriptionHtml = info.jobDescription || '';
    const descriptionText = stripHtml(descriptionHtml);
    const publicUrl = `${WORKDAY_PUBLIC_BASE}${externalPath}`;
    const hiringOrg = detail?.hiringOrganization?.name || SWISS_LIFE_COMPANY_NAME;

    const sourceLang = detectLang(descriptionText || title, 'de');
    const jobSlug = slugify(`${title} swiss-life ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);
    const employmentType = detectEmploymentType(info.timeType || listing.timeType || '');
    const jobReqId = info.jobReqId || (listing.bulletFields || [])[0] || '';

    const description = descriptionText
      ? descriptionText
      : `${title} — ${hiringOrg}`;

    const job = {
      // ── Required fields ──
      id: `swiss-life-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: SWISS_LIFE_COMPANY_NAME,
      companyKey: SWISS_LIFE_KEY,
      companyDomain: SWISS_LIFE_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      location: city,
      canton,
      url: publicUrl,
      source: 'Swiss Life Dedicated Parser (Workday)',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: resolvedAddress.addressLocality,
      addressRegion: canton,
      streetAddress: resolvedAddress.streetAddress,
      postalCode: resolvedAddress.postalCode,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Assicurazioni / Previdenza',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates(workdayPostingDateFields(listing), workdayPostingDateFields(detail)),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    if (jobReqId) job.jobReqId = jobReqId;
    if (hiringOrg !== SWISS_LIFE_COMPANY_NAME) job.hiringOrganization = hiringOrg;

    jobs.push(job);
    console.log(`  ✅ ${jobReqId || '—'} — ${title.substring(0, 70)}`);
    await new Promise((r) => setTimeout(r, 300));
  }

  console.log(`\n📋 Total Swiss Life jobs discovered: ${jobs.length}`);
  return jobs;
}
