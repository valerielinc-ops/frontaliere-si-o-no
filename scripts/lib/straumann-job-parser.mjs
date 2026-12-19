#!/usr/bin/env node
/**
 * Straumann job parser — Fetcher and job builder.
 *
 * Source: https://careers.straumann.com/global/en/search-results
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllStraumannJobs()  — Fetch and parse all jobs
 *   - isStraumannJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml, fetchHtml } from './crawler-template.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { fetchPostWidgetWithAntiBotHardening } from './pastahr-widget-client.mjs';
import { extractJsonLd, selectDetailStructuredRecords } from './prospector/extract.mjs';
import { isExplicitlyForeign } from './prospector/location-evidence.mjs';
import { classifyCountryValue } from './prospector/country-inventory.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const STRAUMANN_KEY = 'straumann';
export const STRAUMANN_COMPANY_NAME = 'Straumann';
export const STRAUMANN_COMPANY_DOMAIN = 'straumann.com';

const CAREER_URL = 'https://careers.straumann.com/global/en/search-results';
const WIDGETS_API = 'https://careers.straumann.com/widgets';
const ATS_HOST = 'careers.straumann.com';
const SECTOR = 'Dental / Medical Devices (MedTech)';

// HQ fallback (Basel, Basel-Stadt) per recon record.
const HQ = { city: 'Basel', canton: 'BS', postalCode: '4002', region: 'Basel-Stadt' };

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Straumann.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isStraumannJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === STRAUMANN_KEY ||
    key.startsWith('straumann') ||
    company.includes('straumann') ||
    url.includes('straumann.com')
  );
}

/**
 * Validate that a URL belongs to Straumann's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    // Primary domain + subdomains (covers careers.straumann.com, the real ATS host).
    return host === 'straumann.com' || host.endsWith('.straumann.com');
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

/* ── Fetch + Parse ─────────────────────────────────────────── */

/**
 * Build the Phenom People `refineSearch` widget request body for a page offset.
 * The Switzerland country facet is selected server-side; we also post-filter below.
 */
function buildRefineSearchBody(from) {
  return {
    lang: 'en_global',
    deviceType: 'desktop',
    country: 'global',
    pageName: 'search-results',
    ddoKey: 'refineSearch',
    sortBy: '',
    subsearch: '',
    from,
    jobs: true,
    counts: true,
    all_fields: ['category', 'country', 'state', 'city', 'type'],
    size: 10,
    clearAll: false,
    jdsource: 'facets',
    isSliderEnable: false,
    pageId: 'page19',
    siteType: 'external',
    keywords: '',
    global: true,
    selected_fields: { country: ['Switzerland'] },
    locationData: {},
  };
}

/**
 * Build the public job-detail URL from a Phenom job record.
 * Format: https://careers.straumann.com/global/en/job/{jobId}/{slugified-title}
 */
function buildJobUrl(job) {
  const id = job.jobId || job.reqId;
  const titleSlug = slugify(job.title || '');
  // locale-segment-ok: external Straumann careers ATS URL, not a site locale route
  return `https://careers.straumann.com/global/en/job/${id}/${titleSlug}`;
}

/**
 * Fetch all Switzerland job listings from the Phenom People `refineSearch` widget.
 * The API caps each response at 10 jobs regardless of `size`, so we paginate via
 * `from` in increments of 10 until a page returns fewer than 10 jobs.
 * Returns raw listing objects: {title, location, url, postedAt?, description?, jobReqId?, ...}
 */
async function fetchJobListings() {
  console.log(`   Fetching from: ${WIDGETS_API} (Phenom refineSearch, country=Switzerland)`);

  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const listings = [];
  const seenJobIds = new Set();
  const PAGE = 10;
  const MAX_PAGES = 50;
  let totalHits = null;

  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE;
    // Phenom People WAF uses Cloudflare and blocks GitHub Actions IPs when the
    // request fingerprint looks like a bot (#1751). Use the shared anti-bot
    // client: Chrome 131 UA + client-hint headers first, Playwright fallback on
    // 403 — same pattern used for publicjobs.ch/widget (#1679, #1783).
    const data = await fetchPostWidgetWithAntiBotHardening(
      buildRefineSearchBody(from),
      WIDGETS_API,
      {
        referer: CAREER_URL,
        origin: `https://${ATS_HOST}`,
        timeoutMs,
      },
    );

    const refine = data?.refineSearch;
    const jobs = refine?.data?.jobs;
    const parsedTotal = Number(refine?.totalHits);
    if (!Array.isArray(jobs)
      || refine?.totalHits == null
      || String(refine.totalHits).trim() === ''
      || !Number.isSafeInteger(parsedTotal)
      || parsedTotal < 0) {
      throw new Error('Straumann widget returned an incomplete jobs/totalHits response');
    }
    if (totalHits === null) {
      totalHits = parsedTotal;
      if (Math.ceil(totalHits / PAGE) > MAX_PAGES) {
        throw new Error(`Straumann widget totalHits=${totalHits} exceeds the complete snapshot limit of ${MAX_PAGES * PAGE}`);
      }
    } else if (parsedTotal !== totalHits) {
      throw new Error(`Straumann widget totalHits changed during pagination (${totalHits} -> ${parsedTotal})`);
    }
    const expectedPageSize = Math.min(PAGE, Math.max(0, totalHits - from));
    if (jobs.length !== expectedPageSize) {
      throw new Error(`Straumann widget page ${page + 1} returned ${jobs.length} rows; expected ${expectedPageSize} to cover totalHits=${totalHits}`);
    }
    if (expectedPageSize === 0) break;

    for (const job of jobs) {
      const country = normalizeSpace(job.country || '');
      const cityStateCountry = job.cityStateCountry || '';
      const countryClass = classifyCountryValue(country);
      const isCh = countryClass === 'CH' || /(?:^|[,;|])\s*Switzerland\s*$/i.test(cityStateCountry);
      const explicitlyForeign = countryClass === 'foreign' || isExplicitlyForeign(cityStateCountry, country);
      if (isCh && explicitlyForeign) {
        throw new Error(`Straumann widget row has conflicting Swiss/foreign country evidence (${job.jobId || job.reqId || 'missing ID'})`);
      }
      if (explicitlyForeign) continue;
      if (!isCh) {
        throw new Error(`Straumann widget row has unknown country evidence (${job.jobId || job.reqId || 'missing ID'})`);
      }
      const jobId = String(job.jobId || job.reqId || '').trim();
      const title = normalizeSpace(job.title || '');
      if (!jobId || title.length < 3) {
        throw new Error('Straumann widget returned a Swiss row without a stable job ID or valid title');
      }
      if (seenJobIds.has(jobId)) throw new Error(`Straumann widget duplicated job ID ${jobId} across pages`);
      seenJobIds.add(jobId);

      const location =
        job.city ||
        (cityStateCountry ? cityStateCountry.replace(/,\s*Switzerland\s*$/i, '').trim() : '') ||
        job.state ||
        '';

      listings.push({
        title,
        location,
        city: job.city || '',
        state: job.state || '',
        url: buildJobUrl({ ...job, jobId }),
        postedAt: job.postedDate || '',
        description: job.descriptionTeaser || '',
        category: job.category || '',
        department: job.department || '',
        jobReqId: job.reqId || job.jobId || '',
      });
    }

    if (from + jobs.length >= totalHits) return listings;
    if (page === MAX_PAGES - 1) {
      throw new Error(`Straumann widget pagination stopped at ${from + jobs.length}/${totalHits} rows`);
    }
  }

  return listings;
}

/**
 * Parse the full schema.org JobPosting from a Straumann detail page. The
 * Phenom listing widget only returns a short `descriptionTeaser`; the SSR
 * detail page carries the authoritative description and geography in JSON-LD.
 */
export function parseStraumannDetailHtml(html = '', pageUrl = '', recordTitle = '') {
  const [posting] = selectDetailStructuredRecords(
    extractJsonLd(html, pageUrl),
    pageUrl,
    recordTitle,
    pageUrl,
    recordTitle,
  );
  if (!posting) {
    return { description: '', location: '', postalCode: '', explicitlyForeign: false };
  }
  const candidate = posting.locationCandidates?.[0] || {};
  const location = normalizeSpace(candidate.addressLocality || candidate.location || posting.location || '');
  const addressCountry = normalizeSpace(candidate.addressCountry || posting.addressCountry || '');
  return {
    description: String(posting.description || ''),
    location,
    postalCode: normalizeSpace(candidate.postalCode || ''),
    explicitlyForeign: isExplicitlyForeign(location, addressCountry),
  };
}

async function fetchStraumannDetail(url, recordTitle) {
  if (!url || !/^https?:\/\//.test(url)) {
    throw new Error(`Straumann listing "${recordTitle}" has no valid detail URL`);
  }
  try {
    const html = await fetchHtml(url, { timeoutMs: 15000 });
    if (!html) throw new Error('empty detail response');
    return parseStraumannDetailHtml(html, url, recordTitle);
  } catch (error) {
    throw new Error(`Straumann detail fetch failed for "${recordTitle}" (${url}): ${error?.message || error}`, { cause: error });
  }
}

/**
 * Fetch all Straumann jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllStraumannJobs() {
  console.log(`🔍 Fetching Straumann jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await fetchJobListings();
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No job listings returned.');
    return [];
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  let explicitForeignDetails = 0;
  for (const listing of listings) {
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3 || !listing.url) {
      throw new Error(`Straumann source snapshot contains a listing without a valid title/detail URL (${listing.url || '(missing URL)'})`);
    }

    const publicUrl = listing.url;
    // The Phenom listing only carries a short `descriptionTeaser`; fetch the FULL
    // schema.org JobPosting description from the detail page (verified ~400 words)
    // so jobs aren't thin → boilerplate-padded → boilerplate-guard failures.
    const detail = await fetchStraumannDetail(publicUrl, title);
    // The Phenom country facet occasionally leaks a foreign vacancy while
    // labelling its listing row as Swiss. The detail JobPosting is the
    // authoritative record: never turn an explicit Madrid/Spain vacancy into
    // Basel through the employer-HQ fallback.
    if (detail.explicitlyForeign) {
      explicitForeignDetails += 1;
      console.log(`  ⏭️ Excluding detail explicitly located outside Switzerland: ${publicUrl}`);
      continue;
    }
    const location = detail.location || normalizeSpace(listing.location || listing.city || '');
    const canton = inferSwissTargetCanton(location);
    if (!location || !canton) {
      throw new Error(`Straumann detail has no source-backed Swiss canton for "${title}" (${publicUrl})`);
    }
    const descriptionHtml = detail.description || '';
    const descriptionText = normalizeSpace(stripHtml(descriptionHtml));
    if (!meetsSourceBodyFloor(descriptionText)) {
      throw new Error(`Straumann detail body is missing or incomplete for "${title}" (${publicUrl})`);
    }

    const sourceLang = detectLang(descriptionText, 'en');
    const jobSlug = slugify(`${title} straumann ch`);
    const idSeed = listing.jobReqId ? `straumann-${listing.jobReqId}` : publicUrl;
    const urlHash = createHash('sha1').update(idSeed).digest('hex').slice(0, 12);

    // Only the posting's own text (issue 5253): no "<title> — Straumann,
    // <place> (CH)." line in place of a missing body. A body under the common
    // 50-word floor gives no description (the shared pipeline's thin-source
    // path).
    const description = descriptionText;

    const job = {
      // ── Required fields ──
      id: `straumann-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: STRAUMANN_COMPANY_NAME,
      companyKey: STRAUMANN_KEY,
      companyDomain: STRAUMANN_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      location,
      canton,
      url: publicUrl,
      source: 'Straumann Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: location,
      addressRegion: canton,
      postalCode: detail.postalCode || (/basel/i.test(location) ? HQ.postalCode : undefined),
      addressCountry: 'CH',
      country: 'CH',
      category: listing.category || detectCategory(title),
      contract: 'full-time',
      employmentType: detectEmploymentType(title),
      experienceLevel: detectExperienceLevel(title),
      sector: SECTOR,
      currency: 'CHF',
      featured: false,
      ...sourcePostingDateFields(listing.postedAt),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  if (jobs.length + explicitForeignDetails !== listings.length) {
    throw new Error(`Straumann detail snapshot accounted for ${jobs.length + explicitForeignDetails}/${listings.length} Swiss facet listings`);
  }
  console.log(`\n📋 Total Straumann jobs discovered: ${jobs.length}`);
  return jobs;
}
