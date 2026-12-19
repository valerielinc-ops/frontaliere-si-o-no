#!/usr/bin/env node
/**
 * BKW job parser — Fetcher and job builder.
 *
 * Source: https://job.bkw.com/?lang=en
 *
 * BKW runs its own prospective.ch "careercenter" (id 1003018) embedded at
 * job.bkw.com. The listing is server-rendered HTML returned by a self-POST
 * form (offset/limit/lang/query/place/radius). limit=2000 returns every open
 * position in one shot. Each job is an <a id="job-{id}"> row carrying
 * data-location / data-workload / title / href (→ /offene-stellen/{slug}/{uuid}).
 *
 * The careercenter is GROUP-WIDE (140+ subsidiaries) and ~half the postings
 * are in Germany/Austria. There is NO working server-side CH filter, so we
 * filter Switzerland-only client-side: the authoritative signal is the
 * job-detail page JSON-LD "addressCountry":"Schweiz". We pre-filter the list
 * by Swiss canton inference (cheap, drops the obvious DE/AT cities) and then
 * confirm each survivor against the detail-page JSON-LD addressCountry.
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllBkwJobs()  — Fetch and parse all jobs
 *   - isBkwJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml, fetchHtml } from './crawler-template.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { selectProspectiveDetailDescription } from './prospective-ch-job-parser-common.mjs';
import { extractJobPostingNodes } from './jobposting-jsonld.mjs';
import { classifyCountryValue } from './prospector/country-inventory.mjs';
import { coerceCountryField } from './ch-country-guard.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const BKW_KEY = 'bkw';
export const BKW_COMPANY_NAME = 'BKW';
export const BKW_COMPANY_DOMAIN = 'bkw.ch';

const CAREER_URL = 'https://job.bkw.com/?lang=en';
// The careercenter self-POST endpoint (same URL, POST form). limit=2000
// returns all open positions in a single response.
const LISTING_URL = 'https://job.bkw.com/?lang=en';
const LISTING_PAGE_CAP = 2000;
const SECTOR = 'Energy / Buildings / Infrastructure (utilities & engineering services)';

// Realistic browser UA — the front (www.bkw.ch) is Akamai-protected and 403s
// generic agents; the careercenter accepts a Safari UA.
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to BKW.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isBkwJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === BKW_KEY ||
    key.startsWith('bkw') ||
    company.includes('bkw') ||
    url.includes('bkw.ch') ||
    url.includes('job.bkw.com')
  );
}

/**
 * Validate that a URL belongs to BKW's domain (or its careercenter ATS host).
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      // Primary domain + subdomains.
      host === 'bkw.ch' ||
      host.endsWith('.bkw.ch') ||
      // Real job-posting host (careercenter) + the prospective.ch ATS that
      // actually serves the listing/redirects.
      host === 'job.bkw.com' ||
      host.endsWith('.bkw.com') ||
      host === 'prospective.ch' ||
      host.endsWith('.prospective.ch')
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

function decodeEntities(s = '') {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)));
}

/**
 * Pull one HTML attribute value out of an <a …> tag string.
 * The leading (?:^|\s) boundary prevents `href` from matching inside
 * `data-href` (the careercenter row carries BOTH attributes).
 */
function attr(tag, name) {
  const m = tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`, 'i'));
  return m ? decodeEntities(m[1]) : '';
}

/**
 * POST the careercenter form and return the raw listing HTML.
 * fetchHtml() is GET-only, so we issue the POST directly here.
 */
async function fetchListingHtml() {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 30000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(LISTING_URL, {
      method: 'POST',
      headers: {
        'User-Agent': UA,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'de-CH,de;q=0.9,en;q=0.8',
      },
      body: `offset=0&limit=${LISTING_PAGE_CAP}&lang=en&query=&place=&radius=50000`,
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status} from listing POST`);
      err.status = res.status;
      throw err;
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Parse the careercenter HTML into raw listing rows.
 * Each row: { title, location, url, workload }.
 */
function parseListingRows(html) {
  const rows = [];
  const seen = new Set();
  const ANCHOR_RE = /<a\s+id="job-\d+"[^>]*>/gi;
  let m;
  while ((m = ANCHOR_RE.exec(html)) !== null) {
    const tag = m[0];
    const url = attr(tag, 'href');
    if (!/^https:\/\/job\.bkw\.com\/offene-stellen\/[a-z0-9-]+\/[0-9a-f-]{36}$/.test(url)) {
      throw new Error(`BKW listing row has an invalid detail URL: ${url || '(missing href)'}`);
    }
    if (seen.has(url)) throw new Error(`BKW listing inventory repeats detail URL ${url}`);
    seen.add(url);
    const title = attr(tag, 'title');
    const location = attr(tag, 'data-location');
    if (!title || title.trim().length < 3 || !location.trim()) {
      throw new Error(`BKW listing row ${url} is missing title or source location`);
    }
    rows.push({
      title,
      location,
      workload: attr(tag, 'data-workload'),
      url,
    });
  }
  return rows;
}

/** Extract the JobPosting JSON-LD object from a detail page, or null. */
function extractJobPostingJsonLd(html) {
  return extractJobPostingNodes(html)[0] || null;
}

/**
 * Enrich one listing row by fetching its detail page and reading the
 * authoritative JSON-LD JobPosting. Returns an enriched listing object, or
 * null if the job is not in Switzerland (addressCountry !== "Schweiz") or the
 * detail page can't be read.
 */
async function enrichListing(row) {
  const html = await fetchHtml(row.url, { headers: { 'User-Agent': UA } });
  const jp = extractJobPostingJsonLd(html);
  if (!jp) throw new Error(`BKW detail page has no JobPosting JSON-LD: ${row.url}`);

  const listingCanton = inferSwissTargetCanton(row.location);
  const addressLocations = (Array.isArray(jp.jobLocation) ? jp.jobLocation : [jp.jobLocation]).filter(Boolean);
  const swissAddresses = [];
  let explicitForeignCount = 0;
  for (const jobLocation of addressLocations.filter(Boolean)) {
    const address = jobLocation?.address || {};
    const country = coerceCountryField(address.addressCountry || jobLocation.addressCountry);
    if (country) {
      const classification = classifyCountryValue(country);
      if (classification === 'foreign') {
        explicitForeignCount += 1;
        continue;
      }
      if (classification !== 'CH') continue;
    } else if (!inferSwissTargetCanton(address.addressLocality || row.location)) {
      continue;
    }
    swissAddresses.push(address);
  }
  if (addressLocations.length === 0 && inferSwissTargetCanton(row.location)) {
    swissAddresses.push({ addressLocality: row.location });
  }
  if (swissAddresses.length === 0) {
    if (addressLocations.length > 0 && explicitForeignCount === addressLocations.length) {
      if (listingCanton) {
        throw new Error(`BKW Swiss listing location conflicts with foreign-only detail locations: ${row.url}`);
      }
      return { explicitForeign: true, url: row.url };
    }
    throw new Error(`BKW detail page has no verifiable Swiss geography: ${row.url}`);
  }
  const addr = swissAddresses.find((address) => address.addressLocality) || swissAddresses[0];

  // The JSON-LD body is only part of the rendered vacancy (28 % on the audit
  // sample of 2026-09-29): "Vos perspectives/Deine Perspektiven", the
  // "Aperçu/Überblick" facts and the BKW benefit block are page-only. The
  // same page is already in hand, so its vacancy text becomes the
  // description; the JSON-LD body stays the fallback.
  const listingText = stripHtml(jp.description || '');
  const { text: pageDescription } = selectProspectiveDetailDescription(html, {
    title: row.title,
    listingText,
  });
  const description = pageDescription || listingText;
  if (!meetsSourceBodyFloor(description)) {
    throw new Error(`BKW detail body is unreadable or below the source body floor: ${row.url}`);
  }

  return {
    title: row.title,
    location: addr.addressLocality || row.location,
    workload: row.workload,
    url: row.url,
    description: description,
    pageDescription: pageDescription || '',
    postedDate: jp.datePosted || '',
    employmentType: jp.employmentType || '',
    addressLocality: addr.addressLocality || '',
    postalCode: addr.postalCode || '',
    addressRegion: addr.addressRegion || '',
    streetAddress: addr.streetAddress || '',
    jsonLdTitle: jp.title || '',
  };
}

/**
 * Fetch the listing, then enrich + Switzerland-filter each candidate.
 * Returns an array of raw listing objects ready for the assembly loop.
 */
async function fetchJobListings() {
  console.log(`   Fetching listing: POST ${LISTING_URL} (limit=${LISTING_PAGE_CAP})`);
  const html = await fetchListingHtml();
  const rows = parseListingRows(html);
  console.log(`  📋 Listing rows: ${rows.length}`);
  if (rows.length === 0) {
    throw new Error('BKW listing contains no verifiable job rows; source zero cannot be distinguished from markup drift');
  }
  if (rows.length >= LISTING_PAGE_CAP) {
    throw new Error(`BKW listing reached the ${LISTING_PAGE_CAP}-row response cap; full inventory is unverified`);
  }

  const enriched = [];
  let explicitForeignCount = 0;
  for (const row of rows) {
    const job = await enrichListing(row);
    if (job?.explicitForeign === true) explicitForeignCount += 1;
    else if (job) enriched.push(job);
    await new Promise((r) => setTimeout(r, 250)); // rate limiting
  }
  if (enriched.length + explicitForeignCount !== rows.length) {
    throw new Error(`BKW enriched ${enriched.length} jobs and excluded ${explicitForeignCount} explicit foreign rows from ${rows.length} listings`);
  }
  if (enriched.length === 0 && explicitForeignCount > 0) {
    return markAuthoritativeEmptySnapshot([], `BKW checked all ${explicitForeignCount} current rows and found only explicit foreign jobs`);
  }
  console.log(`  ✅ Switzerland-confirmed jobs: ${enriched.length}`);
  return enriched;
}

/**
 * Fetch all BKW jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllBkwJobs() {
  console.log(`🔍 Fetching ${BKW_COMPANY_NAME} jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await fetchJobListings();
  if (!listings || listings.length === 0) {
    if (listings?.authoritativeEmptyState === 'authoritative-source-zero') return listings;
    throw new Error('BKW has no Swiss listings without authoritative-empty evidence');
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  const seenUrls = new Set();
  for (const listing of listings) {
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3 || !listing.url) {
      throw new Error('BKW enriched source inventory contains a malformed listing');
    }

    const location = normalizeSpace(listing.location || '');
    const canton = inferSwissTargetCanton(location);
    if (!location || !canton) throw new Error(`BKW job ${listing.url} has unknown Swiss geography: ${location || '(missing location)'}`);
    const descriptionHtml = listing.description || '';
    const descriptionText = listing.pageDescription || stripHtml(descriptionHtml);
    if (!meetsSourceBodyFloor(descriptionText)) throw new Error(`BKW job ${listing.url} has no publishable source body`);
    const publicUrl = listing.url;
    if (seenUrls.has(publicUrl)) throw new Error(`BKW enriched inventory repeats detail URL ${publicUrl}`);
    seenUrls.add(publicUrl);

    // Language of the vacancy body (JSON-LD), not of the page template.
    const sourceLang = detectLang(stripHtml(descriptionHtml) || title, 'de');
    const jobSlug = slugify(`${title} bkw ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const employmentType =
      listing.employmentType || detectEmploymentType(listing.workload || title);

    const job = {
      // ── Required fields ──
      id: `bkw-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: BKW_COMPANY_NAME,
      companyKey: BKW_KEY,
      companyDomain: BKW_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'BKW Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: listing.addressLocality || location,
      postalCode: listing.postalCode || '',
      addressRegion: listing.addressRegion || canton,
      streetAddress: listing.streetAddress || undefined,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: SECTOR,
      currency: 'CHF',
      featured: false,
      ...sourcePostingDateFields(listing.postedDate),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  if (jobs.length !== listings.length) throw new Error(`BKW built ${jobs.length}/${listings.length} Swiss listings`);
  console.log(`\n📋 Total ${BKW_COMPANY_NAME} jobs discovered: ${jobs.length}`);
  return jobs;
}
