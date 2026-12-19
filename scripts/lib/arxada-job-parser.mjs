#!/usr/bin/env node
/**
 * Arxada job parser — Workday API fetcher and job builder.
 *
 * Arxada (formerly part of Lonza) is a specialty chemicals company
 * headquartered in Basel with major production facilities in Visp (VS).
 * Their careers portal runs on Workday under the LSI (Lonza Specialty
 * Ingredients) tenant.
 *
 * Source: https://lsi.wd3.myworkdayjobs.com/Arxada_Careers
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllArxadaJobs()  — Fetch and parse all Swiss jobs
 *   - isArxadaJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()     — Validate URLs belong to this company
 *   - slugify() / stripHtml() — Re-exported from crawler-template.mjs
 */
import { createWorkdayRequestContext, fetchWorkdayJsonWithRetry, firstLocationSegment, shouldPropagateWorkdayFetchError, workdayPostingDateFields } from './ats-clients/workday-client.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml, normalizeSpace } from './crawler-template.mjs';
import {  inferSwissTargetCanton, inferAnyCanton, rescueSwissCityFromText  } from './target-swiss-locations.mjs';
import { markLocationDerivedFromVacancyText } from './crawler-location-config.mjs';
import { isWorkdaySwissPlaceCandidate, recoverWorkdayPrimarySwissPlace } from './workday-swiss-job-parser-common.mjs';
import { isAuthoritativeEmptySnapshot, markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { parseNonNegativeSourceCount } from './source-count.mjs';

/* ── Constants ─────────────────────────────────────────────── */

const WORKDAY_API_BASE = 'https://lsi.wd3.myworkdayjobs.com/wday/cxs/lsi/Arxada_Careers';
const WORKDAY_PUBLIC_BASE = 'https://lsi.wd3.myworkdayjobs.com/en/Arxada_Careers';
const WORKDAY_HOST = 'lsi.wd3.myworkdayjobs.com';

const PAGE_SIZE = 20;

export const ARXADA_KEY = 'arxada';
export const ARXADA_COMPANY_NAME = 'Arxada';
export const ARXADA_COMPANY_DOMAIN = 'arxada.com';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Arxada.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isArxadaJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === ARXADA_KEY ||
    key.startsWith('arxada') ||
    company.includes('arxada') ||
    url.includes('arxada.com') ||
    url.includes('lsi.wd3.myworkdayjobs.com')
  );
}

/**
 * Validate that a URL belongs to Arxada's domain or Workday host.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'arxada.com' ||
      host.endsWith('.arxada.com') ||
      host === WORKDAY_HOST ||
      host.endsWith('.myworkdayjobs.com')
    );
  } catch {
    return false;
  }
}

/* ── Category Detection ────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(chem|laborat|lab\b|analyt|spectro|chromato|synthes)/.test(t)) return 'Chimica';
  if (/\b(ingegner|engineer|entwickl|anlage)/.test(t)) return 'Ingegneria';
  if (/\b(techni|tecnic|mecanic|elektr|install|schlosser|fitter|rohr|pipe)/.test(t)) return 'Tecnica';
  if (/\b(manufactur|production|batch|process|operat|schicht)/.test(t)) return 'Produzione';
  if (/\b(qualit|qa|qc|quality|valid|qualif)/.test(t)) return 'Qualita';
  if (/\b(scientist|research|r&d|innovation|forsch)/.test(t)) return 'Ricerca';
  if (/\b(safety|ehs|environment|health\s*&?\s*safety|umwelt|sicherheit)/.test(t)) return 'EHS';
  if (/\b(supply\s*chain|logist|warehous|lager|magazz|procurement|purchas|rangier)/.test(t)) return 'Logistica';
  if (/\b(it|software|develop|programm|digital|automat|cloud|data|cyber)/.test(t)) return 'IT';
  if (/\b(admin|segret|contab|buchhalt|account|specialist|sachbearbeit)/.test(t)) return 'Amministrazione';
  if (/\b(sales|commercial|verkauf|vendita|business\s*develop)/.test(t)) return 'Commerciale';
  if (/\b(project|programme|program|projekt)/.test(t)) return 'Project Management';
  if (/\b(mainten|instandhalt|wartung)/.test(t)) return 'Manutenzione';
  if (/\b(hr|human|recruit|people|talent|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(finanz|finance|financ|controller|audit)/.test(t)) return 'Finanza';
  if (/\b(legal|counsel|compliance|regulator|recht)/.test(t)) return 'Legale';
  if (/\b(manag|director|head|lead|chief|vp\b|leiter|supervisor|supv|chef|verantwort)/.test(t)) return 'Management';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti|trainee|graduate)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab|principal|manager)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(timeType = '') {
  const t = normalize(timeType);
  if (t.includes('full') || t.includes('vollzeit') || t.includes('100%')) return 'FULL_TIME';
  if (t.includes('part') || t.includes('teilzeit') || /\d{2,3}\s*%/.test(t)) return 'PART_TIME';
  return 'FULL_TIME';
}

/* ── Workday API ──────────────────────────────────────────── */

/**
 * Call the Workday JSON API with timeout handling and bounded retries for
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
    console.warn(`\u26a0\ufe0f Fetch failed for ${url}: ${err?.message || err}`);
    return null;
  }
}

/**
 * Check if a listing's location text indicates a Swiss location.
 * Arxada's Workday tenant (LSI) doesn't support server-side country
 * filtering, so we fetch all listings and filter client-side.
 */
function isSwissLocation(locationsText = '') {
  const loc = normalize(locationsText);
  return (
    loc.startsWith('ch ') ||
    loc.startsWith('ch-') ||
    loc.includes('switzerland') ||
    loc.includes('schweiz') ||
    loc.includes('suisse') ||
    loc.includes('visp') ||
    loc.includes('basel') ||
    loc.includes('zürich') ||
    loc.includes('zurich') ||
    loc.includes('bern') ||
    loc.includes('genev') ||
    loc.includes('lausanne')
  );
}

/**
 * Fetch all job listings from the Workday API with pagination,
 * then filter client-side for Swiss locations.
 */
async function listSwissJobs(requestContext) {
  const allPostings = [];
  const seenPaths = new Set();
  let offset = 0;
  let pages = 0;
  const MAX_PAGES = 100;
  let expectedTotal = null;

  while (true) {
    const body = JSON.stringify({
      limit: PAGE_SIZE,
      offset,
      searchText: '',
    });

    const data = await fetchJson(`${WORKDAY_API_BASE}/jobs`, requestContext, {
      method: 'POST',
      body,
      throwOnError: true,
    });

    if (!data || !Array.isArray(data.jobPostings)) {
      throw new Error(`Arxada Workday listing page at offset=${offset} is missing jobPostings[]`);
    }

    const hasDeclaredTotal = data.total !== null && data.total !== undefined;
    const pageTotal = hasDeclaredTotal ? parseNonNegativeSourceCount(data.total) : null;
    if (hasDeclaredTotal && pageTotal === null) {
      throw new Error(`Arxada Workday returned an invalid total at offset=${offset}`);
    }
    if (offset === 0 && data.jobPostings.length === 0 && pageTotal === 0) {
      return markAuthoritativeEmptySnapshot([], 'Arxada Workday reports total=0 with an empty jobPostings array');
    }
    if (pageTotal > 0) {
      if (expectedTotal !== null && expectedTotal !== pageTotal) {
        throw new Error(`Arxada Workday total changed between pages (${expectedTotal} → ${pageTotal})`);
      }
      expectedTotal = pageTotal;
    }

    for (const posting of data.jobPostings) {
      if (!posting?.externalPath) {
        throw new Error(`Arxada Workday returned a listing without externalPath at offset=${offset}`);
      }
      if (seenPaths.has(posting.externalPath)) {
        throw new Error(`Arxada Workday repeated externalPath ${posting.externalPath} before completing pagination`);
      }
      seenPaths.add(posting.externalPath);
    }

    allPostings.push(...data.jobPostings);
    pages += 1;

    if (expectedTotal !== null && allPostings.length > expectedTotal) {
      throw new Error(`Arxada Workday returned ${allPostings.length} rows, above its declared total ${expectedTotal}`);
    }
    if (expectedTotal !== null && allPostings.length === expectedTotal) break;
    if (data.jobPostings.length === 0) {
      throw new Error(`Arxada Workday returned an unverified empty page at offset=${offset}`);
    }

    // Stop on a short/empty page (genuine end of results). Trust `total` as a
    // positive upper bound ONLY: this unfiltered Workday query can echo total:0
    // with a full page, so `length >= 0` must not break here or every posting
    // on pages 2+ is silently dropped.
    if (data.jobPostings.length < PAGE_SIZE) {
      if (expectedTotal !== null && allPostings.length !== expectedTotal) {
        throw new Error(`Arxada Workday ended after ${allPostings.length} of ${expectedTotal} declared rows`);
      }
      break;
    }
    if (pages >= MAX_PAGES) {
      throw new Error(`Arxada Workday pagination safety cap reached after ${MAX_PAGES} pages without a verified end`);
    }
    offset += PAGE_SIZE;

    await new Promise((r) => setTimeout(r, 500));
  }

  // Client-side filter: only Swiss locations
  // A row named after a Swiss locality outside the commune gazetteer is kept
  // for its detail, whose structured country decides (shared Workday recovery).
  const swissPostings = allPostings.filter((p) => isSwissLocation(p.locationsText)
    || isWorkdaySwissPlaceCandidate(p.locationsText));
  console.log(`  \ud83c\udfaf Filtered ${allPostings.length} total → ${swissPostings.length} Swiss jobs`);
  return swissPostings;
}

/**
 * Fetch full detail for a single job posting.
 */
async function fetchJobDetail(externalPath, requestContext) {
  return fetchJson(`${WORKDAY_API_BASE}${externalPath}`, requestContext);
}

/* ── Location & Canton ────────────────────────────────────── */

/**
 * Parse city name from Workday location text like "CH - Visp".
 */
function parseWorkdayLocation(locText = '') {
  return firstLocationSegment(locText);
}

function inferCanton(location = '') {
  const canton = inferAnyCanton(location);
  if (canton) return canton;
  const loc = normalize(location);
  if (loc.includes('visp') || loc.includes('viège') || loc.includes('viege')) return 'VS';
  if (loc.includes('basel') || loc.includes('bâle')) return 'BS';
  if (loc.includes('bern') || loc.includes('berne')) return 'BE';
  if (loc.includes('zürich') || loc.includes('zurich')) return 'ZH';
  return 'VS'; // Default to Valais — Arxada's main Swiss site is Visp
}

/* ── Main Fetch Function ─────────────────────────────────── */

/**
 * Fetch all Arxada Swiss jobs from the Workday API.
 * Returns ParsedJob[] with source-locale fields only.
 */
export async function fetchAllArxadaJobs() {
  const requestContext = createWorkdayRequestContext(WORKDAY_API_BASE);
  try {
    return await fetchArxadaJobs(requestContext);
  } finally {
    await requestContext.close();
  }
}

async function fetchArxadaJobs(requestContext) {
  console.log(`\ud83d\udd0d Fetching Arxada jobs from Workday API`);
  console.log(`   API: ${WORKDAY_API_BASE}/jobs`);
  console.log(`   Filter: Switzerland (all Swiss locations)\n`);

  const listings = await listSwissJobs(requestContext);
  if (isAuthoritativeEmptySnapshot(listings)) return listings;
  if (!listings || listings.length === 0) {
    console.warn('\u26a0\ufe0f No Swiss job listings returned from Workday API.');
    return [];
  }

  console.log(`  \ud83d\udccb Swiss job listings found: ${listings.length}`);

  const jobs = [];
  for (const listing of listings) {
    const externalPath = listing.externalPath;
    if (!externalPath) continue;

    console.log(`  \ud83d\udcc4 Fetching detail: ${listing.title}`);
    const detail = await fetchJobDetail(externalPath, requestContext);

    const info = detail?.jobPostingInfo || {};
    const title = normalizeSpace(info.title || listing.title || '');
    if (!title || title.length < 3) {
      console.log(`  \u23ed\ufe0f  Skipped — empty title`);
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }

    // Extract city from Workday location text. listSwissJobs() already
    // scoped this listing to Switzerland; a free-text location that
    // failed to parse doesn't mean it's foreign — give it the same
    // second-chance anchor as assemble-jobs-dataset.mjs's canton rescue:
    // a real Swiss city named in the description, falling back to
    // Arxada's documented main Swiss site (Visp) rather than dropping a
    // listing the API itself already confirmed is Swiss.
    const locationRaw = info.location || listing.locationsText || '';
    const cityFromSource = parseWorkdayLocation(locationRaw);
    const cityFromVacancyText = cityFromSource
      ? '' : rescueSwissCityFromText(stripHtml(info.jobDescription || ''));
    // Gate on the gazetteer, not on `inferCanton`, whose final `return 'VS'`
    // never fails and would hide every place it cannot resolve.
    const sourceCanton = cityFromSource ? inferAnyCanton(cityFromSource) : '';
    // A primary the commune gazetteer cannot place (a locality, an address)
    // gets the shared Workday recovery: official directory or postal code,
    // only on the req's structured Swiss country (workday-swiss-job-parser-common).
    const recovered = sourceCanton ? null : recoverWorkdayPrimarySwissPlace(info);
    const city = recovered?.location || cityFromSource || cityFromVacancyText || 'Visp';

    const canton = recovered ? recovered.canton : inferCanton(city);
    const descriptionHtml = info.jobDescription || '';
    const descriptionText = stripHtml(descriptionHtml);
    const publicUrl = `${WORKDAY_PUBLIC_BASE}${externalPath}`;

    // Build source-locale description with company context
    const descText = descriptionText
      ? `${descriptionText}\n\nArxada is a global specialty chemicals company with major production facilities in Visp (Valais), Switzerland. The company develops innovative solutions for microbial control, nutrition, care, and environmental applications.`.trim()
      : `${title} position at Arxada in ${city}, Switzerland.\n\nArxada is a global specialty chemicals company with major production facilities in Visp (Valais), Switzerland. The company develops innovative solutions for microbial control, nutrition, care, and environmental applications.`.trim();

    const sourceLang = detectLang(descriptionText || title, 'en');
    const jobSlug = slugify(`${title} arxada ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);
    const employmentType = detectEmploymentType(info.timeType || listing.timeType || '');
    const jobReqId = info.jobReqId || (listing.bulletFields || [])[0] || '';

    // ParsedJob contract: only set source-locale fields.
    // Other locales are filled by mergePreserveLocaleData (preserves previous runs)
    // and translate-pending pipeline (AI translation for missing locales).
    const job = {
      id: `arxada-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: ARXADA_COMPANY_NAME,
      companyKey: ARXADA_KEY,
      companyDomain: ARXADA_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descText,
      descriptionByLocale: { [sourceLang]: descText },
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
      sector: 'Chimica / Specialty Chemicals',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates(workdayPostingDateFields(listing), workdayPostingDateFields(detail)),
      url: publicUrl,
      applyUrl: publicUrl,
      source: 'Arxada Dedicated Parser (Workday)',
      sourceLang,
      crawledAt: new Date().toISOString(),
    };

    if (jobReqId) job.jobReqId = jobReqId;
    if (cityFromVacancyText) markLocationDerivedFromVacancyText(job);

    jobs.push(job);
    await new Promise((r) => setTimeout(r, 300));
  }

  console.log(`\n\ud83d\udccb Total unique Arxada jobs discovered: ${jobs.length}`);
  return jobs;
}
