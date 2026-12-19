#!/usr/bin/env node
/**
 * Lonza job parser — Workday API fetcher and job builder.
 *
 * Extracted from update-lonza-jobs.mjs for use with the standard
 * crawler template. All fetch/parse/build logic lives here;
 * the crawler script only wires it into the template pipeline.
 *
 * Source: https://lonza.wd3.myworkdayjobs.com/en/Lonza_Careers
 */
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang, isLocationExplicitlyForeign } from './dedicated-crawler-common.mjs';
import {  inferSwissTargetCanton, inferAnyCanton  } from './target-swiss-locations.mjs';
import { truncateSlugAtWordBoundary } from './slug-truncate.mjs';
import {
  createWorkdayRequestContext,
  fetchWorkdayJsonWithRetry,
  firstLocationSegment,
  shouldPropagateWorkdayFetchError,
  workdayPostingDateFields,
} from './ats-clients/workday-client.mjs';
import { recoverWorkdayPrimarySwissPlace } from './workday-swiss-job-parser-common.mjs';
import {
  dropSameSourceReference,
  identicalAdvertisementKey,
  keepLowestStableIdPerKey,
} from './identical-posting-dedupe.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { isAuthoritativeEmptySnapshot, markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { parseNonNegativeSourceCount } from './source-count.mjs';

/* ── Constants ─────────────────────────────────────────────── */

const LONZA_API_BASE = 'https://lonza.wd3.myworkdayjobs.com/wday/cxs/lonza/Lonza_Careers';
const LONZA_PUBLIC_BASE = 'https://lonza.wd3.myworkdayjobs.com/en/Lonza_Careers';
const SWISS_LOCATION_IDS = ['187134fccb084a0ea9b4b95f23890dbe'];

export const LONZA_KEY = 'lonza';
export const LONZA_COMPANY_NAME = 'Lonza';
export const LONZA_COMPANY_DOMAIN = 'lonza.com';
export const LONZA_HOST = 'lonza.wd3.myworkdayjobs.com';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

export function slugify(text = '', suffix = '') {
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

export function isLonzaJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = String(job?.url || '').toLowerCase();

  return (
    key === LONZA_KEY ||
    key.startsWith('lonza') ||
    company.includes('lonza') ||
    url.includes('lonza.wd3.myworkdayjobs.com') ||
    url.includes('lonza.com')
  );
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === LONZA_HOST || host.endsWith('.lonza.com') || host.endsWith('.myworkdayjobs.com');
  } catch {
    return false;
  }
}

/* ── Workday API ───────────────────────────────────────────── */

async function fetchJson(url, options = {}) {
  const {
    timeoutMs: configuredTimeoutMs,
    method = 'GET',
    body,
    requestContext,
    throwOnError = false,
  } = options;
  const timeoutMs = Number(configuredTimeoutMs) || Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  try {
    return await fetchWorkdayJsonWithRetry(LONZA_API_BASE, url, {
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
      appliedFacets: { locationCountry: SWISS_LOCATION_IDS },
      limit,
      offset,
      searchText: '',
    });

    const data = await fetchJson(`${LONZA_API_BASE}/jobs`, {
      method: 'POST',
      body,
      requestContext,
      throwOnError: true,
    });

    if (!data || !Array.isArray(data.jobPostings)) {
      throw new Error(`Lonza Workday listing response at offset=${offset} has no jobPostings array.`);
    }

    const pagePostings = data.jobPostings;
    for (const posting of pagePostings) {
      const externalPath = String(posting?.externalPath || '').trim();
      if (!externalPath) throw new Error(`Lonza Workday listing at offset=${offset} has no externalPath ID.`);
      if (seenExternalPaths.has(externalPath)) {
        throw new Error(`Lonza Workday repeated externalPath ${externalPath} while paginating.`);
      }
      seenExternalPaths.add(externalPath);
    }
    const hasReportedTotal = data.total !== null && data.total !== undefined;
    const reportedTotal = hasReportedTotal ? parseNonNegativeSourceCount(data.total) : null;
    if (hasReportedTotal && reportedTotal === null) {
      throw new Error(`Lonza Workday returned an invalid total at offset=${offset}.`);
    }
    // This tenant has been observed returning total:0 with non-empty pages;
    // that value is not authoritative, so coverage falls back to page EOF.
    const authoritativeTotal = reportedTotal === 0 && (pagePostings.length > 0 || allPostings.length > 0)
      ? null
      : reportedTotal;
    if (authoritativeTotal !== null) {
      if (total !== null && total !== authoritativeTotal) {
        throw new Error(`Lonza Workday total changed between pages (${total} → ${authoritativeTotal}).`);
      }
      total = authoritativeTotal;
    }
    if (pagePostings.length > limit) {
      throw new Error(`Lonza Workday returned ${pagePostings.length} jobs for a ${limit}-job page.`);
    }
    if (total !== null) {
      const expectedPageSize = Math.min(limit, total - allPostings.length);
      if (expectedPageSize < 0 || pagePostings.length !== expectedPageSize) {
        throw new Error(
          `Lonza Workday page at offset=${offset} returned ${pagePostings.length} jobs; `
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
      if (total !== null) throw new Error(`Lonza Workday pagination ended at ${allPostings.length}/${total} jobs.`);
      if (allPostings.length === 0) throw new Error('Lonza Workday returned an empty page without a source-declared total=0.');
      complete = true;
      break;
    }
    if (pages >= MAX_PAGES) {
      throw new Error(
        `Lonza Workday pagination safety cap reached at ${allPostings.length} postings without a verified end.`,
      );
    }
    offset += limit;

    await new Promise((r) => setTimeout(r, 500));
  }

  if (!complete) {
    throw new Error(`Lonza Workday pagination safety cap reached at ${allPostings.length} postings without a verified end.`);
  }

  if (allPostings.length === 0 && total === 0) {
    return markAuthoritativeEmptySnapshot([], 'Lonza Workday returned total=0 with an empty jobPostings array');
  }
  return allPostings;
}

async function fetchJobDetail(externalPath, requestContext) {
  return fetchJson(`${LONZA_API_BASE}${externalPath}`, { requestContext, throwOnError: true });
}

/* ── Location & canton ─────────────────────────────────────── */

function parseWorkdayLocation(locText = '') {
  return firstLocationSegment(locText);
}

function inferCanton(location = '') {
 const canton = inferAnyCanton(location);
 if (canton) return canton;
  const loc = normalize(location);
  if (loc.includes('visp') || loc.includes('viège')) return 'VS';
  if (loc.includes('basel') || loc.includes('bâle')) return 'BS';
  if (loc.includes('stein')) return 'AG';
  if (loc.includes('bern') || loc.includes('berne')) return 'BE';
  if (loc.includes('zürich') || loc.includes('zurich')) return 'ZH';
 if (loc.includes('genev') || loc.includes('genf')) return 'GE';
 return '';
}

function resolveWorkdayLocation(info = {}, listing = {}) {
 const candidates = [
  info.location,
  listing.locationsText,
  ...(Array.isArray(info.additionalLocations)
   ? info.additionalLocations.map((loc) => loc?.descriptor || loc?.location || '')
   : []),
 ];
 for (const raw of candidates) {
  const city = parseWorkdayLocation(raw);
  const canton = inferCanton(`${city} ${raw}`);
  if (city && canton) return { city, canton };
 }
 return null;
}

/** The req's own primary workplace descriptor, as the source wrote it. */
export function lonzaPrimaryLocationText(info = {}) {
 const primary = info?.location;
 if (typeof primary === 'string') return primary;
 return primary?.descriptor || primary?.location || '';
}

/**
 * The location a req may be PUBLISHED under, or `null`.
 *
 * `resolveWorkdayLocation` above reads the union of the primary location, the
 * listing summary and every additional location — and `listing.locationsText`
 * degrades to «N Locations» on exactly the multi-country reqs where that union
 * is misleading. Only the req's own primary workplace licenses a Swiss stamp.
 *
 * Measured on data/jobs/by-crawler/lonza.json: 1 of 215 records carries a
 * non-Swiss primary location in its own Workday path — `IN---Hyderabad`,
 * "Digital HR Time Management Specialist" — and it is published as Visp/VS.
 * It reached production through the `|| 'Visp'` / `|| 'VS'` rescue, which this
 * predicate replaces with a skip.
 */
export function resolveLonzaPublishLocation(info = {}) {
 const primary = lonzaPrimaryLocationText(info);
 if (!primary) return null;
 const city = parseWorkdayLocation(primary);
 const canton = inferCanton(`${city} ${primary}`);
 return city && canton ? { city, canton } : null;
}

/* ── Job classification ────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/pharma|drug|formul|gmp|clinical|regulatory\s*affair/i.test(t)) return 'pharma';
  if (/biotech|biolog|cell\s*therap|gene\s*therap|capsid/i.test(t)) return 'biotech';
  if (/chem|laborat|lab\b|analyt|spectro|chromato/i.test(t)) return 'chemistry';
  if (/manufactur|production|batch|process\s*engineer|process\s*techni/i.test(t)) return 'manufacturing';
  if (/quality|qa|qc|valid|qualif/i.test(t)) return 'quality';
  if (/engineer|developer|software|architect|devops|cloud|data|cyber|network|infrastructure|automat/i.test(t)) return 'technology';
  if (/scientist|research|r&d|innovation/i.test(t)) return 'research';
  if (/supply\s*chain|logist|warehous|procurement|purchas/i.test(t)) return 'logistics';
  if (/safety|ehs|environment|health\s*&?\s*safety/i.test(t)) return 'ehs';
  if (/sales|commercial|pre.?sales|account\s*exec|business\s*develop/i.test(t)) return 'sales';
  if (/project|programme|program|scrum|agile/i.test(t)) return 'project-management';
  if (/legal|counsel|lawyer|compliance|regulator/i.test(t)) return 'legal';
  if (/account|financ|controller|audit/i.test(t)) return 'finance';
  if (/hr|human|recruit|people|talent/i.test(t)) return 'hr';
  if (/support|helpdesk|service\s*desk/i.test(t)) return 'support';
  if (/manag|director|head|lead|chief|vp\b/i.test(t)) return 'management';
  if (/mainten|technic|mechani|electri/i.test(t)) return 'maintenance';
  return 'general';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(junior|jr\.?|entry|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagist|apprenti|graduate|trainee)/i.test(t)) return 'ENTRY';
  if (/senior|sr\.?|lead|head|director|manager|principal|chief|vp\b/i.test(t)) return 'SENIOR';
  return 'MID';
}

function detectEmploymentType(timeType = '') {
  const t = normalize(timeType);
  if (t.includes('full')) return 'FULL_TIME';
  if (t.includes('part')) return 'PART_TIME';
  return 'FULL_TIME';
}

/**
 * Fragment only the crawler's former text wrote: a company sentence appended
 * to every description, and the whole stand-in of a req without a body
 * ("{title} position at Lonza in {city}, Switzerland." plus that sentence).
 */
export const LONZA_FABRICATED_DESCRIPTION_RE =
  /Lonza is a global leader in pharma and biotech manufacturing\. The company operates major production facilities in Visp/;

/* ── Main fetch function ───────────────────────────────────── */

/**
 * Fetch all Lonza Swiss jobs from the Workday API.
 * Returns ParsedJob[] with source-locale fields only.
 */
export async function fetchAllLonzaJobs() {
  const requestContext = createWorkdayRequestContext(LONZA_API_BASE, {
    publicUrl: LONZA_PUBLIC_BASE,
  });
  try {
    console.log(`🔍 Fetching Lonza jobs from Workday API`);
    console.log(`   API: ${LONZA_API_BASE}/jobs`);
    console.log(`   Filter: Switzerland (all Swiss locations)\n`);

  const listings = await listSwissJobs(requestContext);
  if (!listings || listings.length === 0) {
    if (isAuthoritativeEmptySnapshot(listings)) return listings;
    throw new Error('Lonza Workday returned no Swiss listings without a verified zero total.');
  }

  console.log(`  📋 Swiss job listings found: ${listings.length}`);

  const jobs = [];
  const seenJobReqIds = new Set();
  // Workday attributes that tell two postings apart, kept out of the record.
  const advertisementKeys = new Map();
  for (const listing of listings) {
    const externalPath = String(listing.externalPath || '').trim();
    if (!externalPath) throw new Error('Lonza Workday listing lost its validated externalPath ID.');

    console.log(`  📄 Fetching detail: ${listing.title}`);
    const detail = await fetchJobDetail(externalPath, requestContext);

    const info = detail?.jobPostingInfo || {};
    const title = normalizeSpace(info.title || listing.title || '');
    if (!title || title.length < 3) {
      throw new Error(`Lonza Workday listing ${externalPath} has no usable title.`);
    }
    const jobReqId = info.jobReqId || (listing.bulletFields || [])[0] || '';
    if (jobReqId) {
      const normalizedJobReqId = String(jobReqId).trim();
      if (seenJobReqIds.has(normalizedJobReqId)) {
        throw new Error(`Lonza Workday repeated requisition ID ${normalizedJobReqId} across listing records.`);
      }
      seenJobReqIds.add(normalizedJobReqId);
    }

 // listSwissJobs() already scoped this listing to Switzerland via a
 // Workday country facet; a free-text location that failed to parse
 // doesn't mean it's foreign — give it the same second-chance anchor as
 // assemble-jobs-dataset.mjs's canton rescue: a real Swiss city named in
 // the description, falling back to Lonza's main Swiss site (Visp)
 // rather than dropping a listing the facet already confirmed is Swiss.
 // ORDER IS THE POINT. The foreign check has to see the SOURCE string, not a
 // substitute. It used to run below on `city`, i.e. on the already-rescued
 // 'Visp', so it inspected a Swiss name and never the source: that is how the
 // req whose own Workday path is `IN---Hyderabad` is published as Visp/VS.
 // `isLocationExplicitlyForeign('IN - Hyderabad')` now returns true (it
 // returned false before the mid-field country-code branch added to
 // dedicated-crawler-common.mjs in this PR), so the skip fires here.
 const primaryLocationText = lonzaPrimaryLocationText(info);
 if (isLocationExplicitlyForeign(primaryLocationText)) {
  console.log(`  ⏭️  Skipped foreign primary location: ${primaryLocationText} — ${title}`);
  await new Promise((r) => setTimeout(r, 300));
  continue;
 }

 // Fail closed instead of rescuing. The old rescue read a Swiss city out of
 // the job DESCRIPTION and then defaulted to Lonza's main site, and Lonza
 // names Visp in the boilerplate of reqs worked anywhere — the circular
 // corroboration audit-parser-quality.mjs counts as inconclusive, not as
 // evidence.
 // A primary the commune gazetteer cannot place (a locality, an address)
 // gets the shared Workday recovery: official directory or postal code, only
 // on the req's structured Swiss country (workday-swiss-job-parser-common).
 const publishLocation = resolveLonzaPublishLocation(info);
 const recovered = publishLocation ? null : recoverWorkdayPrimarySwissPlace(info);
 const resolvedLocation = publishLocation
  || (recovered ? { city: recovered.location, canton: recovered.canton } : null);
 if (!resolvedLocation) {
  throw new Error(`Lonza Workday Swiss-faceted listing ${externalPath} has no resolvable Swiss primary location: ${primaryLocationText || '(empty)'}.`);
 }
 const { city, canton } = resolvedLocation;

 const descriptionHtml = info.jobDescription || '';
    const descriptionText = stripHtml(descriptionHtml);
    const publicUrl = `${LONZA_PUBLIC_BASE}${externalPath}`;

    // Only the req's own text is published: no company sentence appended to
    // it, and no "{title} position at Lonza" stand-in when the detail has no
    // body — a req under the shared 50-word floor is not published (issue
    // 5253).
    const descEn = descriptionText.trim();
    if (!meetsSourceBodyFloor(descEn)) {
      throw new Error(`Lonza Workday Swiss-faceted listing ${externalPath} has no usable vacancy text in its detail.`);
    }

    const sourceLang = detectLang(descriptionText || title, 'en');
    const jobSlug = slugify(title, 'lonza-ch');
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);
    const employmentType = detectEmploymentType(info.timeType || '');

    // ParsedJob contract: only set source-locale fields.
    // Other locales are filled by mergePreserveLocaleData (preserves previous runs)
    // and translate-pending pipeline (AI translation for missing locales).
    const job = {
      id: `lonza-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: LONZA_COMPANY_NAME,
      companyKey: LONZA_KEY,
      companyDomain: LONZA_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descEn,
      descriptionByLocale: { [sourceLang]: descEn },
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
      sector: 'Farmaceutica / Biotecnologia',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates(workdayPostingDateFields(listing), workdayPostingDateFields(detail)),
      url: publicUrl,
      applyUrl: publicUrl,
      source: 'Lonza Dedicated Parser (Workday)',
      sourceLang,
      crawledAt: new Date().toISOString(),
    };

    if (jobReqId) job.jobReqId = jobReqId;
    // No vacancy-text marker any more: the location can only come from the
    // req's own primary workplace, never from the description, so it is never
    // "derived from vacancy text".

    // Everything the Workday posting says about the vacancy: title, primary
    // and additional locations, time type and text. jobPostingInfo.startDate
    // and postedOn are the publication dates of the req, not attributes of
    // the vacancy, so they are not part of it.
    advertisementKeys.set(job, identicalAdvertisementKey(job, [
      info.location || primaryLocationText,
      info.timeType,
      JSON.stringify(info.additionalLocations || []),
    ]));
    jobs.push(job);
    await new Promise((r) => setTimeout(r, 300));
  }

 // One Workday requisition reachable under two URLs is one advertisement.
 // Lonza also opens a second req with the very same posting: on 2026-09-29
 // R76184-1/R76397, R76163-1/R76165-1, R78180-1/R79814 and R78157-1/R79043
 // had the same title (up to the gender marker), locations, time type and
 // text, and differed only in their publication dates. With no attribute to
 // tell them apart they are two identical pages to a reader: one page, the
 // req with the lowest id (already published, so its URL stays).
 const byRequisition = dropSameSourceReference(jobs, (job) => job.jobReqId);
 const byAdvertisement = keepLowestStableIdPerKey(byRequisition.jobs, (job) => advertisementKeys.get(job) || '');
 const unique = byAdvertisement.jobs;
 const dropped = [...byRequisition.dropped, ...byAdvertisement.dropped];
 if (dropped.length > 0) {
  console.log(`  🧹 Dropped ${dropped.length} double publication(s): ${byRequisition.dropped.length} same requisition id under another URL, ${byAdvertisement.dropped.length} identical posting under another req.`);
 }

 console.log(`\n📋 Total unique Lonza jobs discovered: ${unique.length}`);
  return unique;
  } finally {
    await requestContext.close();
  }
}

export const __internals = {
 listSwissJobs,
 parseWorkdayLocation,
 inferCanton,
 resolveWorkdayLocation,
};
