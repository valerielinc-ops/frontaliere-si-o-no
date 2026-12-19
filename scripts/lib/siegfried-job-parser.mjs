#!/usr/bin/env node
/**
 * Siegfried job parser — Workday API fetcher and job builder.
 *
 * Siegfried is a global CDMO (Contract Development & Manufacturing
 * Organization) headquartered in Zofingen (AG), with a major
 * manufacturing site in Evionnaz (VS) and offices in Schlieren (ZH).
 *
 * The career portal runs on Workday (wd103). The public CXS API
 * returns structured JSON without authentication.
 *
 * API: POST https://siegfried.wd103.myworkdayjobs.com/wday/cxs/siegfried/external/jobs
 * Detail: GET  https://siegfried.wd103.myworkdayjobs.com/wday/cxs/siegfried/external{externalPath}
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllSiegfriedJobs()  — Fetch and parse all Swiss jobs
 *   - isSiegfriedJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()        — Validate URLs belong to this company
 *   - slugify() / stripHtml()  — Re-exported from crawler-template.mjs
 */
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang, isLocationExplicitlyForeign } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { inferAnyCanton } from './target-swiss-locations.mjs';
import {
  createWorkdayRequestContext,
  fetchWorkdayJsonWithRetry,
  firstLocationSegment,
  normalizeWorkdayLocationCandidate,
  shouldPropagateWorkdayFetchError,
  workdayPostingDateFields,
} from './ats-clients/workday-client.mjs';
import {
  recoverWorkdayPrimarySwissPlace,
  workdayStructuredForeignPrimaryCountry,
} from './workday-swiss-job-parser-common.mjs';
import { isAuthoritativeEmptySnapshot, markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { parseNonNegativeSourceCount } from './source-count.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const SIEGFRIED_KEY = 'siegfried';
export const SIEGFRIED_COMPANY_NAME = 'Siegfried';
export const SIEGFRIED_COMPANY_DOMAIN = 'siegfried.ch';

const WORKDAY_API_BASE = 'https://siegfried.wd103.myworkdayjobs.com/wday/cxs/siegfried/external';
const WORKDAY_PUBLIC_BASE = 'https://siegfried.wd103.myworkdayjobs.com/en/external';
const WORKDAY_HOST = 'siegfried.wd103.myworkdayjobs.com';

/** Workday facet ID for Switzerland */
const SWISS_COUNTRY_ID = '187134fccb084a0ea9b4b95f23890dbe';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Siegfried.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isSiegfriedJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === SIEGFRIED_KEY ||
    key.startsWith('siegfried') ||
    company.includes('siegfried') ||
    url.includes('siegfried.ch') ||
    url.includes(WORKDAY_HOST)
  );
}

/**
 * Validate that a URL belongs to Siegfried's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'siegfried.ch' ||
      host.endsWith('.siegfried.ch') ||
      host === WORKDAY_HOST
    );
  } catch {
    return false;
  }
}

/* ── Category Detection ────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(ingegner|engineer|entwickl|process.?safety)/.test(t)) return 'Ingegneria';
  if (/\b(techni|tecnic|mecanic|elektr|install|betriebselektrik)/.test(t)) return 'Tecnica';
  if (/\b(admin|segret|contab|buchhalt|account|officer|assistant)/.test(t)) return 'Amministrazione';
  if (/\b(vendita|sales|verkauf|commerce|procurement)/.test(t)) return 'Commerciale';
  if (/\b(logist|magazz|lager|warehouse|supply.?chain)/.test(t)) return 'Logistica';
  if (/\b(produz|operat|operator|manufactur|produktion|schichtf)/.test(t)) return 'Produzione';
  if (/\b(qualit|qa|qc|quality)/.test(t)) return 'Qualità';
  if (/\b(it\b|software|develop|programm)/.test(t)) return 'IT';
  if (/\b(hr|human|risorse|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(market|kommunik|comunicaz)/.test(t)) return 'Marketing';
  if (/\b(finanz|finance|financ)/.test(t)) return 'Finanza';
  if (/\b(legal|giurid|recht|compliance)/.test(t)) return 'Legale';
  if (/\b(lab\b|laborat|analyt|chemistry|chimie|r&d|research|scientist)/.test(t)) return 'Ricerca e Sviluppo';
  if (/\b(betriebsleiter|director|head|lead|manager|leitung)/.test(t)) return 'Management';
  if (/\b(maintenance|wartung|werkschutz|security)/.test(t)) return 'Manutenzione';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab|leitung|betriebsleiter)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(timeType = '') {
  const t = normalize(timeType);
  if (/part/i.test(t)) return 'PART_TIME';
  if (/full/i.test(t)) return 'FULL_TIME';
  return 'FULL_TIME';
}

/* ── Workday API ──────────────────────────────────────────── */

async function fetchJson(url, requestContext, options = {}) {
  const {
    timeoutMs: configuredTimeoutMs,
    method = 'GET',
    body,
    throwOnError = false,
  } = options;
  const timeoutMs = Number(configuredTimeoutMs) || Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20_000;
  try {
    return await fetchWorkdayJsonWithRetry(WORKDAY_API_BASE, url, {
      method,
      body,
      timeoutMs,
      requestContext,
      userAgent: process.env.JOBS_CRAWLER_USER_AGENT ||
        'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)',
    });
  } catch (err) {
    if (shouldPropagateWorkdayFetchError(err, throwOnError)) throw err;
    console.warn(`⚠️ Fetch failed for ${url}: ${err?.message || err}`);
    return null;
  }
}

/**
 * List all Swiss jobs from the Workday API, handling pagination.
 */
async function listSwissJobs(requestContext) {
  const allPostings = [];
  const seenExternalPaths = new Set();
  let offset = 0;
  let pages = 0;
  const limit = 20;
  const MAX_PAGES = 100;
  let total = null;
  let complete = false;

  while (true) {
    const body = JSON.stringify({
      appliedFacets: { locationCountry: [SWISS_COUNTRY_ID] },
      limit,
      offset,
      searchText: '',
    });

    const data = await fetchJson(`${WORKDAY_API_BASE}/jobs`, requestContext, {
      method: 'POST',
      body,
      throwOnError: true,
    });

    if (!data || !Array.isArray(data.jobPostings)) {
      throw new Error(`Siegfried Workday listing response at offset=${offset} has no jobPostings array.`);
    }

    const pagePostings = data.jobPostings;
    for (const posting of pagePostings) {
      const externalPath = String(posting?.externalPath || '').trim();
      if (!externalPath) throw new Error(`Siegfried Workday listing at offset=${offset} has no externalPath ID.`);
      if (seenExternalPaths.has(externalPath)) {
        throw new Error(`Siegfried Workday repeated externalPath ${externalPath} while paginating.`);
      }
      seenExternalPaths.add(externalPath);
    }
    const hasReportedTotal = data.total !== null && data.total !== undefined;
    const reportedTotal = hasReportedTotal ? parseNonNegativeSourceCount(data.total) : null;
    if (hasReportedTotal && reportedTotal === null) {
      throw new Error(`Siegfried Workday returned an invalid total at offset=${offset}.`);
    }
    // This tenant has been observed returning total:0 with non-empty pages;
    // that value is not authoritative, so coverage falls back to page EOF.
    const authoritativeTotal = reportedTotal === 0 && (pagePostings.length > 0 || allPostings.length > 0)
      ? null
      : reportedTotal;
    if (authoritativeTotal !== null) {
      if (total !== null && total !== authoritativeTotal) {
        throw new Error(`Siegfried Workday total changed between pages (${total} → ${authoritativeTotal}).`);
      }
      total = authoritativeTotal;
    }
    if (pagePostings.length > limit) {
      throw new Error(`Siegfried Workday returned ${pagePostings.length} jobs for a ${limit}-job page.`);
    }
    if (total !== null) {
      const expectedPageSize = Math.min(limit, total - allPostings.length);
      if (expectedPageSize < 0 || pagePostings.length !== expectedPageSize) {
        throw new Error(
          `Siegfried Workday page at offset=${offset} returned ${pagePostings.length} jobs; `
          + `expected ${Math.max(0, expectedPageSize)} for total=${total}.`,
        );
      }
    }

    allPostings.push(...pagePostings);
    pages += 1;

    if (total !== null && allPostings.length === total) {
      complete = true;
      break;
    }
    if (pagePostings.length < limit) {
      if (total !== null) throw new Error(`Siegfried Workday pagination ended at ${allPostings.length}/${total} jobs.`);
      if (allPostings.length === 0) throw new Error('Siegfried Workday returned an empty page without a source-declared total=0.');
      complete = true;
      break;
    }
    if (pages >= MAX_PAGES) {
      break;
    }
    offset += limit;

    // Rate limiting between pagination requests
    await new Promise((r) => setTimeout(r, 500));
  }

  if (!complete) {
    throw new Error(`Siegfried Workday pagination safety cap reached at ${allPostings.length} postings without a verified end.`);
  }

  if (allPostings.length === 0 && total === 0) {
    return markAuthoritativeEmptySnapshot([], 'Siegfried Workday returned total=0 with an empty jobPostings array');
  }
  return allPostings;
}

/**
 * Fetch full detail for a single job posting.
 */
async function fetchJobDetail(externalPath, requestContext) {
  return fetchJson(`${WORKDAY_API_BASE}${externalPath}`, requestContext);
}

/* ── Location & Canton ────────────────────────────────────── */

function parseWorkdayLocation(locText = '') {
  return firstLocationSegment(locText);
}

function inferCanton(location = '') {
  const canton = inferAnyCanton(location);
  if (canton) return canton;
  const loc = normalize(location);
  if (loc.includes('evionnaz') || loc.includes('monthey') || loc.includes('st-maurice')) return 'VS';
  if (loc.includes('zofingen') || loc.includes('aarau')) return 'AG';
  if (loc.includes('schlieren') || loc.includes('zürich') || loc.includes('zurich')) return 'ZH';
  if (loc.includes('basel') || loc.includes('bâle')) return 'BS';
  return '';
}

/**
 * Resolve the only location that licenses publication for a Siegfried req.
 *
 * The Switzerland facet is a set-level filter: a cross-posted requisition can
 * match it because one of its locations is Swiss. It is not evidence that the
 * primary workplace is Swiss. Keep the publish decision on `info.location`,
 * reject an explicitly foreign primary before parsing or falling back, and do
 * not rescue a city from the description (the company blurb names all three
 * Swiss sites on every posting).
 */
export function resolveSiegfriedPublishLocation(info = {}) {
  const primaryText = normalizeWorkdayLocationCandidate(info?.location);
  if (!primaryText || isLocationExplicitlyForeign(primaryText)) return null;

  const city = parseWorkdayLocation(primaryText);
  const canton = inferCanton(`${city} ${primaryText}`);
  if (!city || !canton) return null;
  return { city, canton };
}

/* ── Main Fetch Function ─────────────────────────────────── */

/**
 * Fetch all Siegfried Swiss jobs from the Workday API.
 * Returns ParsedJob[] with source-locale fields only.
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllSiegfriedJobs() {
  const requestContext = createWorkdayRequestContext(WORKDAY_API_BASE);
  try {
    return await fetchAllSiegfriedJobsWithContext(requestContext);
  } finally {
    await requestContext.close();
  }
}

async function fetchAllSiegfriedJobsWithContext(requestContext) {
  console.log(`🔍 Fetching Siegfried jobs from Workday API`);
  console.log(`   API: ${WORKDAY_API_BASE}/jobs`);
  console.log(`   Filter: Switzerland (locationCountry=${SWISS_COUNTRY_ID})\n`);

  const listings = await listSwissJobs(requestContext);
  if (!listings || listings.length === 0) {
    if (isAuthoritativeEmptySnapshot(listings)) return listings;
    throw new Error('Siegfried Workday returned no Swiss listings without a verified zero total.');
  }

  console.log(`  📋 Swiss job listings found: ${listings.length}`);

  const jobs = [];
  const seenJobReqIds = new Set();
  let explicitlyForeignPrimaryCount = 0;
  for (const listing of listings) {
    const externalPath = String(listing.externalPath || '').trim();
    if (!externalPath) throw new Error('Siegfried Workday listing lost its validated externalPath ID.');

    console.log(`  📄 Fetching detail: ${listing.title}`);
    const detail = await fetchJobDetail(externalPath, requestContext);

    const info = detail?.jobPostingInfo || {};
    const title = normalizeSpace(info.title || listing.title || '');
    if (!title || title.length < 3) {
      throw new Error(`Siegfried Workday listing ${externalPath} has no usable title.`);
    }
    const jobReqId = info.jobReqId || (listing.bulletFields || [])[0] || '';
    if (jobReqId) {
      const normalizedJobReqId = String(jobReqId).trim();
      if (seenJobReqIds.has(normalizedJobReqId)) {
        throw new Error(`Siegfried Workday repeated requisition ID ${normalizedJobReqId} across listing records.`);
      }
      seenJobReqIds.add(normalizedJobReqId);
    }

    // The country facet accepts a req when ANY cross-posted location is Swiss.
    // Publish only when the req's own primary location is concrete and Swiss;
    // never substitute the listing union, a description city, or Evionnaz HQ.
    // A primary the commune gazetteer cannot place (a locality, an address)
    // gets the shared Workday recovery: official directory or postal code,
    // only on the req's structured Swiss country (workday-swiss-job-parser-common).
    const publishLocation = resolveSiegfriedPublishLocation(info);
    const recovered = publishLocation ? null : recoverWorkdayPrimarySwissPlace(info);
    const resolvedLocation = publishLocation
      || (recovered ? { city: recovered.location, canton: recovered.canton } : null);
    if (!resolvedLocation) {
      const primaryText = normalizeWorkdayLocationCandidate(info?.location);
      const explicitForeign = workdayStructuredForeignPrimaryCountry(info)
        || (primaryText && isLocationExplicitlyForeign(primaryText));
      if (explicitForeign) {
        console.log(`  ⏭️  Skipped (explicit foreign primary location): ${explicitForeign} — ${title}`);
        explicitlyForeignPrimaryCount += 1;
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      throw new Error(`Siegfried Workday country-facet candidate ${externalPath} has no verifiable Swiss or explicit foreign primary location: ${primaryText || '(empty)'}.`);
    }

    const { city, canton } = resolvedLocation;
    const descriptionHtml = info.jobDescription || '';
    const descriptionText = stripHtml(descriptionHtml);
    const publicUrl = `${WORKDAY_PUBLIC_BASE}${externalPath}`;

    if (!meetsSourceBodyFloor(descriptionText)) {
      throw new Error(`Siegfried Workday Swiss listing ${externalPath} has no usable source description.`);
    }
    const description = descriptionText;

    const sourceLang = detectLang(descriptionText || title, 'en');
    const jobSlug = slugify(`${title} siegfried ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);
    const employmentType = detectEmploymentType(info.timeType || '');
    const hiringOrg = detail?.hiringOrganization?.name || SIEGFRIED_COMPANY_NAME;

    const job = {
      // ── Required fields ──
      id: `siegfried-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: SIEGFRIED_COMPANY_NAME,
      companyKey: SIEGFRIED_KEY,
      companyDomain: SIEGFRIED_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      location: city,
      canton,
      url: publicUrl,
      source: 'Siegfried Dedicated Parser (Workday)',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: city,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Farmaceutica / Biotecnologia',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates(workdayPostingDateFields(listing), workdayPostingDateFields(detail)),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    if (jobReqId) job.jobReqId = jobReqId;
    if (hiringOrg !== SIEGFRIED_COMPANY_NAME) job.hiringOrganization = hiringOrg;

    jobs.push(job);
    await new Promise((r) => setTimeout(r, 300)); // Rate limiting
  }

  console.log(`\n📋 Total Siegfried Swiss jobs discovered: ${jobs.length}`);
  if (jobs.length === 0 && listings.length > 0 && explicitlyForeignPrimaryCount === listings.length) {
    return markAuthoritativeEmptySnapshot(
      [],
      `Siegfried completed all ${listings.length} Swiss-facet requisitions and each primary location explicitly declared non-CH`,
    );
  }
  return jobs;
}
