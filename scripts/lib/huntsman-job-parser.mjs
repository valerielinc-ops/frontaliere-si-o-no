#!/usr/bin/env node
/**
 * Huntsman Corporation job parser — Workday API fetcher and job builder.
 *
 * Source: https://huntsman.wd1.myworkdayjobs.com/en/Huntsman
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllHuntsmanJobs()  — Fetch and parse all jobs
 *   - isHuntsmanJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang, isLocationExplicitlyForeign } from './dedicated-crawler-common.mjs';
import { createWorkdayRequestContext, fetchWorkdayJsonWithRetry, firstLocationSegment, shouldPropagateWorkdayFetchError, workdayPrimaryLocationState, workdayPostingDateFields } from './ats-clients/workday-client.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import {  inferSwissTargetCanton, inferAnyCanton  } from './target-swiss-locations.mjs';
import { recoverWorkdayPrimarySwissPlace } from './workday-swiss-job-parser-common.mjs';
import { isAuthoritativeEmptySnapshot, markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { parseNonNegativeSourceCount } from './source-count.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const HUNTSMAN_KEY = 'huntsman';
export const HUNTSMAN_COMPANY_NAME = 'Huntsman Corporation';
export const HUNTSMAN_COMPANY_DOMAIN = 'huntsman.com';

const WORKDAY_API_BASE = 'https://huntsman.wd1.myworkdayjobs.com/wday/cxs/huntsman/Huntsman';
const WORKDAY_PUBLIC_BASE = 'https://huntsman.wd1.myworkdayjobs.com/en/Huntsman';
const WORKDAY_HOST = 'huntsman.wd1.myworkdayjobs.com';

/** Workday facet ID for Switzerland */
const SWISS_LOCATION_ID = '187134fccb084a0ea9b4b95f23890dbe';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Huntsman Corporation.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isHuntsmanJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === HUNTSMAN_KEY ||
    key.startsWith('huntsman') ||
    company.includes('huntsman corporation') ||
    url.includes('huntsman.com') ||
    url.includes('huntsman.wd1.myworkdayjobs.com')
  );
}

/**
 * Validate that a URL belongs to Huntsman Corporation's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'huntsman.com' ||
      host.endsWith('.huntsman.com') ||
      host === WORKDAY_HOST
    );
  } catch {
    return false;
  }
}

/* ── Category Detection ────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(ingegner|engineer|entwickl|measurement)/.test(t)) return 'Ingegneria';
  if (/\b(techni|tecnic|mecanic|elektr|install|electricien|automaticien|metrolog)/.test(t)) return 'Tecnica';
  if (/\b(admin|segret|contab|buchhalt|account)/.test(t)) return 'Amministrazione';
  if (/\b(vendita|sales|verkauf|commerce)/.test(t)) return 'Commerciale';
  if (/\b(logist|magazz|lager|warehouse|supply\s*chain|warehousing)/.test(t)) return 'Logistica';
  if (/\b(produz|operat|operator|manufactur|shift|conditionnement|pilote)/.test(t)) return 'Produzione';
  if (/\b(qualit|qa|qc|quality)/.test(t)) return 'Qualità';
  if (/\b(it\b|software|develop|programm)/.test(t)) return 'IT';
  if (/\b(hr|human|risorse|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(market|kommunik|comunicaz)/.test(t)) return 'Marketing';
  if (/\b(finanz|finance|financ)/.test(t)) return 'Finanza';
  if (/\b(legal|giurid|recht)/.test(t)) return 'Legale';
  if (/\b(project\s*manag|chef\s*de\s*projet)/.test(t)) return 'Management';
  if (/\b(laborat|lab\b|laboratory)/.test(t)) return 'Ricerca';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti|trainee)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab|supervisor|leader)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(timeType = '') {
  const t = normalize(timeType);
  if (t.includes('part')) return 'PART_TIME';
  if (t.includes('full')) return 'FULL_TIME';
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
 * List all Swiss jobs from the Workday API with pagination.
 */
async function listSwissJobs(requestContext) {
  const allPostings = [];
  const seenPaths = new Set();
  let offset = 0;
  let pages = 0;
  const limit = 20;
  const MAX_PAGES = 100;
  let expectedTotal = null;

  while (true) {
    const body = JSON.stringify({
      appliedFacets: { Location_Country: [SWISS_LOCATION_ID] },
      limit,
      offset,
      searchText: '',
    });

    const data = await fetchJson(`${WORKDAY_API_BASE}/jobs`, requestContext, {
      method: 'POST',
      body,
      // A failed first listing request is not an observed empty source. Let
      // the standard pipeline classify the transport/API error and preserve
      // the previous slice instead of turning it into `no-jobs-parsed`.
      throwOnError: true,
    });

    if (!data || !Array.isArray(data.jobPostings)) {
      throw new Error(`Huntsman Workday listing page at offset=${offset} is missing jobPostings[]`);
    }

    const hasDeclaredTotal = data.total !== null && data.total !== undefined;
    const pageTotal = hasDeclaredTotal ? parseNonNegativeSourceCount(data.total) : null;
    if (hasDeclaredTotal && pageTotal === null) {
      throw new Error(`Huntsman Workday returned an invalid total at offset=${offset}`);
    }
    if (offset === 0 && data.jobPostings.length === 0 && pageTotal === 0) {
      return markAuthoritativeEmptySnapshot([], 'Huntsman Workday reports total=0 with an empty jobPostings array');
    }
    if (pageTotal > 0) {
      if (expectedTotal !== null && expectedTotal !== pageTotal) {
        throw new Error(`Huntsman Workday total changed between pages (${expectedTotal} → ${pageTotal})`);
      }
      expectedTotal = pageTotal;
    }
    for (const posting of data.jobPostings) {
      if (!posting?.externalPath) throw new Error(`Huntsman Workday returned a listing without externalPath at offset=${offset}`);
      if (seenPaths.has(posting.externalPath)) {
        throw new Error(`Huntsman Workday repeated externalPath ${posting.externalPath} before completing pagination`);
      }
      seenPaths.add(posting.externalPath);
    }
    allPostings.push(...data.jobPostings);
    pages += 1;
    if (expectedTotal !== null && allPostings.length > expectedTotal) {
      throw new Error(`Huntsman Workday returned ${allPostings.length} rows, above its declared total ${expectedTotal}`);
    }
    if (expectedTotal !== null && allPostings.length === expectedTotal) break;
    if (data.jobPostings.length === 0) {
      throw new Error(`Huntsman Workday returned an unverified empty page at offset=${offset}`);
    }

    // Stop on a short/empty page (genuine end of results). Trust `total` as a
    // positive upper bound ONLY: a degenerate Workday response can echo total:0
    // alongside a full page, so `length >= 0` must not break here or every
    // posting on pages 2+ is silently dropped.
    if (data.jobPostings.length < limit) {
      if (expectedTotal !== null && allPostings.length !== expectedTotal) {
        throw new Error(`Huntsman Workday ended after ${allPostings.length} of ${expectedTotal} declared rows`);
      }
      break;
    }
    if (pages >= MAX_PAGES) {
      throw new Error(`Huntsman Workday pagination safety cap reached after ${MAX_PAGES} pages without a verified end.`);
    }
    offset += limit;

    await new Promise((r) => setTimeout(r, 500));
  }

  return allPostings;
}

/**
 * Fetch full detail for a single job posting.
 */
async function fetchJobDetail(externalPath, requestContext) {
  return fetchJson(`${WORKDAY_API_BASE}${externalPath}`, requestContext);
}

/* ── Location & canton ────────────────────────────────────── */

function parseWorkdayLocation(locText = '') {
  return firstLocationSegment(locText);
}

function inferCanton(location = '') {
  const canton = inferAnyCanton(location);
  if (canton) return canton;
  const loc = normalize(location);
  if (loc.includes('monthey')) return 'VS';
  if (loc.includes('basel') || loc.includes('bâle')) return 'BS';
  if (loc.includes('visp') || loc.includes('viège')) return 'VS';
  if (loc.includes('sion')) return 'VS';
  if (loc.includes('zürich') || loc.includes('zurich')) return 'ZH';
  if (loc.includes('genev') || loc.includes('genf')) return 'GE';
  if (loc.includes('bern') || loc.includes('berne')) return 'BE';
  // Was `return 'VS'` ("Monthey is Huntsman's main Swiss site"). A canton
  // resolver that never fails makes an unresolvable location undetectable by
  // every caller: inferCanton('Stockton-on-Tees') answered 'VS'. Returning ''
  // lets the publish path skip instead of stamping Valais on a UK req.
  return '';
}

/**
 * The city a req may be PUBLISHED under, or `''`.
 *
 * `resolveSwissCity` below answers "is any location on this req Swiss" over
 * the primary location, the listing summary and every additional location, and
 * then falls through to `parseWorkdayLocation(primaryLoc)` for ANYTHING at all —
 * so a UK req returns a UK city and the caller stamps a Swiss canton on it.
 *
 * Measured on data/jobs/by-crawler/huntsman.json: 1 of 7 records carries a
 * non-Swiss primary location in its own Workday path —
 * `UK---Stockton-on-Tees-Wynyard` — and it is published as Basel/BS.
 * `isLocationExplicitlyForeign` already flagged that string, but the guard ran
 * on the already-substituted city, so it never saw it.
 */
export function resolveHuntsmanPublishCity(detail) {
  const info = detail?.jobPostingInfo || {};
  // Structured country metadata, NOT a literal `switzerland` substring. The
  // first version of this gate tested `normalize(primary).includes('switzerland')`
  // and so REJECTED every other valid representation Workday sends — a
  // `country.alpha2Code` of `CH`, a localised country name (`Suisse`,
  // `Schweiz`, `Svizzera`), and the `CH-ZH` / `CHE-8002` shapes — which drops
  // legitimate Swiss reqs. That is the opposite defect to the one this gate
  // exists to close: fail-closed instead of fail-open.
  // `workdayPrimaryLocationState` flattens the primary through
  // `normalizeWorkdayLocationCandidate`, so the country object is folded into
  // the text before the Swiss predicate reads it.
  const primary = workdayPrimaryLocationState(info);
  if (!primary.present || !primary.text) return '';
  if (isLocationExplicitlyForeign(primary.text)) return '';
  if (!primary.isSwiss) return '';
  // The city/canton resolution is the second half: the caller drops the req
  // when `inferCanton` cannot place this string, so "Switzerland" alone never
  // publishes on its own.
  return parseWorkdayLocation(primary.text);
}

/**
 * Extract the best Swiss location from a job listing + detail.
 * Multi-location jobs list Switzerland locations in additionalLocations.
 */
function resolveSwissCity(detail, listing) {
  const info = detail?.jobPostingInfo || {};
  const primaryLoc = info.location || listing?.locationsText || '';

  // If primary location is already in Switzerland, use it
  if (normalize(primaryLoc).includes('switzerland')) {
    return parseWorkdayLocation(primaryLoc);
  }

  // Check additionalLocations for Swiss locations
  const additionalLocs = info.additionalLocations || [];
  for (const addLoc of additionalLocs) {
    const loc = typeof addLoc === 'string' ? addLoc : (addLoc?.descriptor || '');
    if (normalize(loc).includes('switzerland')) {
      return parseWorkdayLocation(loc);
    }
  }

  // Fallback: parse whatever location text we have
  const city = parseWorkdayLocation(primaryLoc);
  return city;
}

/* ── Main fetch function ─────────────────────────────────── */

/**
 * Fetch all Huntsman Corporation Swiss jobs from the Workday API.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllHuntsmanJobs() {
  const requestContext = createWorkdayRequestContext(WORKDAY_API_BASE);
  try {
    return await fetchAllHuntsmanJobsWithContext(requestContext);
  } finally {
    await requestContext.close();
  }
}

async function fetchAllHuntsmanJobsWithContext(requestContext) {
  console.log(`🔍 Fetching Huntsman Corporation jobs from Workday API`);
  console.log(`   API: ${WORKDAY_API_BASE}/jobs`);
  console.log(`   Filter: Switzerland (all Swiss locations)\n`);

  const listings = await listSwissJobs(requestContext);
  if (isAuthoritativeEmptySnapshot(listings)) return listings;
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No Swiss job listings returned from Workday API.');
    return [];
  }

  console.log(`  📋 Swiss job listings found: ${listings.length}`);

  const jobs = [];
  for (const listing of listings) {
    const externalPath = listing.externalPath;
    if (!externalPath) continue;

    console.log(`  📄 Fetching detail: ${listing.title}`);
    const detail = await fetchJobDetail(externalPath, requestContext);

    const info = detail?.jobPostingInfo || {};
    const title = normalizeSpace(info.title || listing.title || '');
    if (!title || title.length < 3) {
      console.log(`  ⏭️  Skipped — empty title`);
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }

    // The country facet matches a req on ANY of its locations, so "the API
    // confirmed it is Swiss" does not say the WORKPLACE is. Fail closed on the
    // req's own primary location instead of rescuing a city out of the
    // description: Huntsman's boilerplate names "a major production site in
    // Monthey (Valais), Switzerland" in EVERY description, so that rescue
    // corroborated the company, never the vacancy.
    const publishCity = resolveHuntsmanPublishCity(detail);
    const publishCanton = publishCity ? inferCanton(publishCity) : '';
    // A primary the commune gazetteer cannot place (a locality, an address)
    // gets the shared Workday recovery: official directory or postal code,
    // only on the req's structured Swiss country (workday-swiss-job-parser-common).
    const recovered = publishCanton ? null : recoverWorkdayPrimarySwissPlace(info);
    const city = recovered ? recovered.location : publishCity;
    const canton = recovered ? recovered.canton : publishCanton;
    if (!city || !canton) {
      console.log(`  ⏭️  Skipped (no Swiss primary location): ${title}`);
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }
    const descriptionHtml = info.jobDescription || '';
    const descriptionText = stripHtml(descriptionHtml);
    const publicUrl = `${WORKDAY_PUBLIC_BASE}${externalPath}`;

    const descBody = descriptionText
      ? `${descriptionText}\n\nHuntsman Corporation is a global manufacturer of differentiated and specialty chemicals. The company operates a major production site in Monthey (Valais), Switzerland.`.trim()
      : `${title} position at Huntsman Corporation in ${city}, Switzerland.\n\nHuntsman Corporation is a global manufacturer of differentiated and specialty chemicals. The company operates a major production site in Monthey (Valais), Switzerland.`.trim();

    const sourceLang = detectLang(descriptionText || title, 'en');
    const jobSlug = slugify(`${title} huntsman ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);
    const employmentType = detectEmploymentType(info.timeType || '');
    const jobReqId = info.jobReqId || (listing.bulletFields || [])[0] || '';

    const job = {
      // ── Required fields ──
      id: `huntsman-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: HUNTSMAN_COMPANY_NAME,
      companyKey: HUNTSMAN_KEY,
      companyDomain: HUNTSMAN_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descBody,
      descriptionByLocale: { [sourceLang]: descBody },
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
      location: city,
      canton,
      addressLocality: city,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Chimica',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates(workdayPostingDateFields(listing), workdayPostingDateFields(detail)),
      url: publicUrl,
      applyUrl: publicUrl,
      source: 'Huntsman Corporation Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),
    };

    if (jobReqId) job.jobReqId = jobReqId;
    // No vacancy-text marker any more: the city can only come from the req's
    // own primary workplace, never from the description.

    jobs.push(job);
    await new Promise((r) => setTimeout(r, 300));
  }

  console.log(`\n📋 Total Huntsman Corporation jobs discovered: ${jobs.length}`);
  return jobs;
}
