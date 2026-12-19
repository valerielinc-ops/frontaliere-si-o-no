#!/usr/bin/env node
/**
 * Fielmann Group job parser — Workday API fetcher and job builder.
 *
 * The Fielmann career portal runs on Workday. The public CXS API
 * returns structured JSON without authentication.
 *
 * API:
 *   - POST .../jobs  — paginated listing (filter by Country facet)
 *   - GET  .../job/{externalPath}  — full job detail
 *
 * Source: https://jobs.fielmann.com/
 */
import { createWorkdayRequestContext, fetchWorkdayJsonWithRetry, shouldPropagateWorkdayFetchError, workdayPostingDateFields } from './ats-clients/workday-client.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import {  inferSwissTargetCanton, inferAnyCanton, rescueSwissCityFromText  } from './target-swiss-locations.mjs';
import { markLocationDerivedFromVacancyText } from './crawler-location-config.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { isAuthoritativeEmptySnapshot, markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { parseNonNegativeSourceCount } from './source-count.mjs';

/* ── Constants ─────────────────────────────────────────────── */

const WORKDAY_API_BASE = 'https://fielmann.wd3.myworkdayjobs.com/wday/cxs/fielmann/External';
const WORKDAY_PUBLIC_BASE = 'https://fielmann.wd3.myworkdayjobs.com/en/External';
const SWISS_COUNTRY_ID = '187134fccb084a0ea9b4b95f23890dbe';
const PAGE_SIZE = 20;

export const FIELMANN_KEY = 'fielmann';
export const FIELMANN_COMPANY_NAME = 'Fielmann Group';
export const FIELMANN_COMPANY_DOMAIN = 'jobs.fielmann.com';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Fielmann Group.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isFielmannJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === FIELMANN_KEY ||
    key.startsWith('fielmann') ||
    company.includes('fielmann group') ||
    url.includes('jobs.fielmann.com')
  );
}

/**
 * Validate that a URL belongs to Fielmann Group's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'jobs.fielmann.com' || host.endsWith('.jobs.fielmann.com') ||
      host === 'fielmann.wd3.myworkdayjobs.com';
  } catch {
    return false;
  }
}

/* ── Category Detection ────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(optik|optic|optom[eé]tr|augenoptik|opticien)/.test(t)) return 'Ottica';
  if (/\b(h[oö]rakustik|hearing|acousti)/.test(t)) return 'Acustica';
  if (/\b(ausbildung|apprenti|lehrling|lernend|formation)/.test(t)) return 'Formazione';
  if (/\b(trainee|graduate)/.test(t)) return 'Formazione';
  if (/\b(filialleiter|store\s*manager|responsab|boutique)/.test(t)) return 'Commerciale';
  if (/\b(vendita|sales|verkauf|commerce|conseill)/.test(t)) return 'Commerciale';
  if (/\b(it|software|develop|programm|data|digital)/.test(t)) return 'IT';
  if (/\b(hr|human|risorse|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(market|kommunik|comunicaz)/.test(t)) return 'Marketing';
  if (/\b(finanz|finance|financ|buchhalt|account|contab)/.test(t)) return 'Finanza';
  if (/\b(logist|magazz|lager|warehouse)/.test(t)) return 'Logistica';
  if (/\b(admin|segret)/.test(t)) return 'Amministrazione';
  if (/\b(ingegner|engineer|entwickl)/.test(t)) return 'Ingegneria';
  if (/\b(techni|tecnic|mecanic|elektr|install)/.test(t)) return 'Tecnica';
  if (/\b(qualit|qa|qc|quality)/.test(t)) return 'Qualità';
  if (/\b(legal|giurid|recht)/.test(t)) return 'Legale';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti|ausbildung|trainee)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab|meister|maître|master)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(timeType = '') {
  const t = normalize(timeType);
  if (t.includes('full') || t.includes('vollzeit')) return 'FULL_TIME';
  if (t.includes('part') || t.includes('teilzeit')) return 'PART_TIME';
  return 'FULL_TIME';
}

/* ── Workday API Client ───────────────────────────────────── */

/**
 * Fetch JSON from Workday API with timeout handling and bounded retries for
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
 * Fetch paginated Swiss job listings from the Workday CXS API.
 */
async function fetchSwissJobListings(requestContext) {
  const allPostings = [];
  const seenPaths = new Set();
  let offset = 0;
  let pages = 0;
  const MAX_PAGES = 100;
  let expectedTotal = null;

  while (true) {
    console.log(`  📄 Fetching page at offset ${offset}...`);
    const data = await fetchJson(`${WORKDAY_API_BASE}/jobs`, requestContext, {
      method: 'POST',
      body: JSON.stringify({
        appliedFacets: { Country: [SWISS_COUNTRY_ID] },
        limit: PAGE_SIZE,
        offset,
        searchText: '',
      }),
      throwOnError: true,
    });

    if (!data || !Array.isArray(data.jobPostings)) {
      throw new Error(`Fielmann Workday listing page at offset=${offset} is missing jobPostings[]`);
    }

    const hasDeclaredTotal = data.total !== null && data.total !== undefined;
    const pageTotal = hasDeclaredTotal ? parseNonNegativeSourceCount(data.total) : null;
    if (hasDeclaredTotal && pageTotal === null) {
      throw new Error(`Fielmann Workday returned an invalid total at offset=${offset}`);
    }
    if (offset === 0 && data.jobPostings.length === 0 && pageTotal === 0) {
      return markAuthoritativeEmptySnapshot([], 'Fielmann Workday reports total=0 with an empty jobPostings array');
    }
    if (pageTotal > 0) {
      if (expectedTotal !== null && expectedTotal !== pageTotal) {
        throw new Error(`Fielmann Workday total changed between pages (${expectedTotal} → ${pageTotal})`);
      }
      expectedTotal = pageTotal;
    }
    for (const posting of data.jobPostings) {
      if (!posting?.externalPath) throw new Error(`Fielmann Workday returned a listing without externalPath at offset=${offset}`);
      if (seenPaths.has(posting.externalPath)) {
        throw new Error(`Fielmann Workday repeated externalPath ${posting.externalPath} before completing pagination`);
      }
      seenPaths.add(posting.externalPath);
    }
    allPostings.push(...data.jobPostings);
    pages += 1;
    console.log(`  📋 Fetched ${data.jobPostings.length} jobs (total so far: ${allPostings.length} / ${data.total})`);

    if (expectedTotal !== null && allPostings.length > expectedTotal) {
      throw new Error(`Fielmann Workday returned ${allPostings.length} rows, above its declared total ${expectedTotal}`);
    }
    if (expectedTotal !== null && allPostings.length === expectedTotal) break;
    if (data.jobPostings.length === 0) {
      throw new Error(`Fielmann Workday returned an unverified empty page at offset=${offset}`);
    }

    // Stop on a short/empty page (genuine end of results). Trust `total` as a
    // positive upper bound ONLY: a degenerate Workday response can echo total:0
    // alongside a full page, so `length >= 0` must not break here or every
    // posting on pages 2+ is silently dropped.
    if (data.jobPostings.length < PAGE_SIZE) {
      if (expectedTotal !== null && allPostings.length !== expectedTotal) {
        throw new Error(`Fielmann Workday ended after ${allPostings.length} of ${expectedTotal} declared rows`);
      }
      break;
    }
    if (pages >= MAX_PAGES) {
      throw new Error(`Fielmann Workday pagination safety cap reached after ${MAX_PAGES} pages without a verified end.`);
    }
    offset += PAGE_SIZE;
    await new Promise((r) => setTimeout(r, 500));
  }

  return allPostings;
}

/**
 * Fetch full detail for a single job from the Workday CXS API.
 */
async function fetchJobDetail(externalPath, requestContext) {
  return fetchJson(`${WORKDAY_API_BASE}${externalPath}`, requestContext);
}

/* ── Location Parsing ─────────────────────────────────────── */

/**
 * Parse location from Workday bulletFields or location string.
 * bulletFields[1] typically has format: "Street, PostalCode City"
 */
function parseWorkdayLocation(bulletFields = [], locationText = '') {
  const addressField = (bulletFields || [])[1] || locationText || '';
  const cleaned = normalizeSpace(addressField);

  // Try to extract city from "Street, PostalCode City" or "Store City (CHE)"
  const postalMatch = cleaned.match(/(\d{4})\s+([A-ZÀ-Ÿa-zà-ÿ][A-ZÀ-Ÿa-zà-ÿ\s-]+)/);
  if (postalMatch) {
    return {
      city: normalizeSpace(postalMatch[2]),
      postalCode: postalMatch[1],
      streetAddress: cleaned.split(',')[0]?.trim() || '',
    };
  }

  // Try "StoreCode City (CHE)" format
  const storeMatch = cleaned.match(/^\d+\/?\d*\s+([A-ZÀ-Ÿa-zà-ÿ][\w\s-]+)/);
  if (storeMatch) {
    return {
      city: normalizeSpace(storeMatch[1]).replace(/\s*\(CHE\)\s*$/i, ''),
      postalCode: '',
      streetAddress: '',
    };
  }

  // Fallback: use the location text as city
  const fallbackCity = cleaned.replace(/\s*\(CHE\)\s*$/i, '').trim();
  return {
    city: fallbackCity || locationText || '',
    postalCode: '',
    streetAddress: '',
  };
}

/* ── Main Fetch Function ─────────────────────────────────── */

/**
 * Fetch all Fielmann Group Swiss jobs from the Workday API.
 * Returns ParsedJob[] with source-locale fields only.
 */
export async function fetchAllFielmannJobs() {
  const requestContext = createWorkdayRequestContext(WORKDAY_API_BASE);
  try {
    return await fetchAllFielmannJobsWithContext(requestContext);
  } finally {
    await requestContext.close();
  }
}

async function fetchAllFielmannJobsWithContext(requestContext) {
  console.log(`🔍 Fetching Fielmann Group jobs from Workday API`);
  console.log(`   API: ${WORKDAY_API_BASE}/jobs`);
  console.log(`   Filter: Switzerland\n`);

  const listings = await fetchSwissJobListings(requestContext);
  if (isAuthoritativeEmptySnapshot(listings)) return listings;
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No Swiss job listings returned from Workday API.');
    return [];
  }

  console.log(`\n  📋 Swiss job listings found: ${listings.length}. Fetching details...\n`);

  const jobs = [];
  let withoutBody = 0;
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

    // Parse location from detail or listing bulletFields
    const locInfo = parseWorkdayLocation(
      listing.bulletFields,
      info.location || '',
    );
    // No fabricated Sion: Fielmann runs optician stores nationwide, so skip
    // rows with no resolvable city instead of stamping a fake Valais address.
    // But the Workday facet already scoped this listing to Switzerland, so
    // before skipping, try a real Swiss city named in the description —
    // same second-chance anchor as assemble-jobs-dataset.mjs's canton
    // rescue (no single-site default here, since Fielmann is nationwide).
    const cityFromVacancyText = locInfo.city
      ? '' : rescueSwissCityFromText(stripHtml(info.jobDescription || ''));
    const city = locInfo.city || cityFromVacancyText;
    if (!city) {
      console.log('  ⏭️  Skipped — unresolved location');
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }
    const postalCode = locInfo.postalCode || '';
    const streetAddress = locInfo.streetAddress || '';
    const canton = inferAnyCanton(city) || '';

    // Description. Only the posting's own text is published (issue 5253):
    // a req without a Workday body used to go out as "{title} — Fielmann
    // Group"; it is not published any more.
    const descriptionHtml = info.jobDescription || '';
    const descriptionText = stripHtml(descriptionHtml);
    if (!meetsSourceBodyFloor(descriptionText)) {
      console.log(`  ⏭️  Skipped — no vacancy text in the Workday detail: ${title}`);
      withoutBody += 1;
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }
    // Canonical public URL: the Workday tenant detail page (live + HEAD-friendly).
    // The previously-used `jobs.fielmann.com/de/stellenangebote/detail/{reqId}-{slug}`
    // pattern was fabricated and returns 404, which made cleanup-jobs.mjs delete
    // every Fielmann job on every housekeeping run.
    const publicUrl = `${WORKDAY_PUBLIC_BASE}${externalPath}`;

    const sourceLang = detectLang(descriptionText || title, 'de');
    const jobSlug = slugify(`${title} fielmann ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);
    const employmentType = detectEmploymentType(info.timeType || '');
    const jobReqId = info.jobReqId || (listing.bulletFields || [])[0] || '';

    const job = {
      // ── Required fields ──
      id: `fielmann-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: FIELMANN_COMPANY_NAME,
      companyKey: FIELMANN_KEY,
      companyDomain: FIELMANN_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      // Newly-discovered jobs ship with source-locale-only fields. The
      // shared AI-localization step clears this flag when it fills the
      // remaining locales; if it can't (cache miss + AI quota), the flag
      // stays and `translate-pending.yml` picks the job up out-of-band.
      // Without this flag the locale-completeness gate trips before the
      // translation pipeline can run.
      needsRetranslation: true,
      location: city,
      canton,
      url: publicUrl,
      source: 'Fielmann Group Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: city,
      addressCountry: 'CH',
      country: 'CH',
      postalCode,
      streetAddress,
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Ottica / Acustica',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates(workdayPostingDateFields(listing), workdayPostingDateFields(detail)),
      applyUrl: `${WORKDAY_PUBLIC_BASE}${externalPath}`,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    if (jobReqId) job.jobReqId = jobReqId;
    if (cityFromVacancyText) markLocationDerivedFromVacancyText(job);

    jobs.push(job);
    await new Promise((r) => setTimeout(r, 300));
  }

  // Deduplicate by URL
  const seen = new Set();
  const deduped = [];
  for (const job of jobs) {
    const key = job.url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(job);
  }

  if (withoutBody > 0) {
    console.log(`  ⏭️  ${withoutBody} req(s) without vacancy text in the Workday detail — not published.`);
  }
  console.log(`\n📋 Total Fielmann Group jobs discovered: ${deduped.length}`);
  return deduped;
}
