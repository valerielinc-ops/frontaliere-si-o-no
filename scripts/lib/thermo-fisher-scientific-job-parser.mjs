#!/usr/bin/env node
/**
 * Thermo Fisher Scientific (Schweiz) AG job parser — Fetcher and job builder.
 *
 * Source: https://jobs.thermofisher.com/global/en/switzerland
 *
 * Career site runs on Phenom People (CareerConnect) — same widgets JSON
 * API pattern as Givaudan (scripts/lib/givaudan-job-parser.mjs). The
 * search widget returns listing teasers and a direct `applyUrl` that
 * points straight at the underlying Workday tenant
 * (thermofisher.wd5.myworkdayjobs.com) — verified live. The full
 * structured job description is only available on the Phenom detail
 * page (schema.org JobPosting JSON-LD), so we fetch that per-job.
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllThermoFisherScientificJobs()  — Fetch and parse all jobs
 *   - isThermoFisherScientificJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml, fetchJson } from './crawler-template.mjs';
import { htmlToMarkdown } from './axpo-job-parser.mjs';
import { isExplicitlyForeign, resolveSourceBackedSwissGeography } from './prospector/location-evidence.mjs';
import { classifyCountryValue } from './prospector/country-inventory.mjs';
import { normalizeSwissTargetLocationText } from './target-swiss-locations.mjs';
import { assertJsonListShape } from './assert-json-list-shape.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { fetchWithRetry, RETRYABLE_STATUS } from './transient-fetch.mjs';
import { sourcePostingDateFields, sourceCompactOffsetPostingDateFields, mergeSourcePostingDates } from './source-posting-date.mjs';
import { extractJobPostingAddress, extractJobPostingDescription, extractJobPostingField } from './jobposting-jsonld.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const THERMO_FISHER_SCIENTIFIC_KEY = 'thermo-fisher-scientific';
export const THERMO_FISHER_SCIENTIFIC_COMPANY_NAME = 'Thermo Fisher Scientific (Schweiz) AG';
export const THERMO_FISHER_SCIENTIFIC_COMPANY_DOMAIN = 'thermofisher.com';

const CAREER_URL = 'https://jobs.thermofisher.com/global/en/switzerland';
// Phenom People (CareerConnect) widgets endpoint.
const WIDGETS_URL = 'https://jobs.thermofisher.com/widgets';
const JOB_DETAIL_BASE = 'https://jobs.thermofisher.com/global/en/job';
const PAGE_SIZE = 50;
const MAX_LISTING_PAGES = 50;

const HQ = { city: 'Reinach', canton: 'BL', postalCode: '4153', addressRegion: 'Basel-Landschaft' };

/** @param {string} locality @param {string} canton @param {string} [sourcePostalCode] */
export function thermoFisherPostalCode(locality, canton, sourcePostalCode = '') {
  return normalizeSpace(sourcePostalCode)
    || (canton === HQ.canton && normalize(locality) === normalize(HQ.city) ? HQ.postalCode : '');
}
const SECTOR = 'Life Sciences — Pharma Manufacturing & Quality';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Thermo Fisher Scientific (Schweiz) AG.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isThermoFisherScientificJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === THERMO_FISHER_SCIENTIFIC_KEY ||
    key.startsWith('thermo-fisher-scientific') ||
    company.includes('thermo fisher scientific') ||
    url.includes('thermofisher.com') ||
    url.includes('thermofisher.wd5.myworkdayjobs.com')
  );
}

/**
 * Validate that a URL belongs to Thermo Fisher Scientific (Schweiz) AG's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'thermofisher.com' ||
      host.endsWith('.thermofisher.com') ||
      host === 'thermofisher.wd5.myworkdayjobs.com'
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

function buildWidgetsBody(from) {
  return {
    lang: 'en_global',
    deviceType: 'desktop',
    country: 'global',
    ddoKey: 'refineSearch',
    sortBy: 'Most relevant',
    from,
    jobs: true,
    counts: true,
    size: PAGE_SIZE,
    clearAll: false,
    jdsource: 'facets',
    pageName: 'search-results',
    siteType: 'external',
    keywords: '',
    global: true,
    selected_fields: { country: ['Switzerland'] },
  };
}

function countryValue(value) {
  if (value && typeof value === 'object') {
    return normalizeSpace(value.name || value.identifier || value.value || '');
  }
  return normalizeSpace(value || '');
}

function classifyThermoFisherEvidence(evidence = {}) {
  const location = normalizeSpace(evidence.location || evidence.addressLocality || '');
  const countries = [evidence.addressCountry, evidence.country]
    .map(countryValue)
    .filter(Boolean);
  const countryClasses = countries.map(classifyCountryValue);
  const hasSwissCountry = countryClasses.includes('CH');
  const hasForeignCountry = countryClasses.includes('foreign');
  const hasForeignLocation = Boolean(location && isExplicitlyForeign(location));
  const recognizedSwissCountry = countries[countryClasses.indexOf('CH')] || '';
  const geography = resolveSourceBackedSwissGeography({
    ...evidence,
    location,
    addressCountry: recognizedSwissCountry,
  });
  const hasSwissEvidence = hasSwissCountry || Boolean(geography);
  const hasForeignEvidence = hasForeignCountry || hasForeignLocation;

  if (hasSwissEvidence && hasForeignEvidence) return { status: 'conflict', geography: null };
  if (hasForeignEvidence) return { status: 'foreign', geography: null };
  if (geography) return { status: 'swiss', geography };
  return { status: 'unknown', geography: null };
}

function listingEvidence(raw = {}) {
  const location = normalizeSpace(raw.location || raw.cityStateCountry || raw.city || '');
  return {
    location,
    addressLocality: normalizeSpace(raw.addressLocality || raw.city || ''),
    addressRegion: normalizeSpace(raw.addressRegion || raw.region || ''),
    addressCountry: countryValue(raw.addressCountry || raw.country),
    country: countryValue(raw.country),
    postalCode: normalizeSpace(raw.postalCode || ''),
    streetAddress: normalizeSpace(raw.address || raw.streetAddress || ''),
  };
}

async function fetchJobListings() {
  console.log(`   Fetching from: ${WIDGETS_URL} (Phenom widgets API)`);

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Origin: 'https://jobs.thermofisher.com',
    Referer: CAREER_URL,
    'User-Agent': UA,
  };

  const listings = [];
  const seenJobIds = new Set();
  let explicitForeignCount = 0;
  let totalHits = null;
  let from = 0;
  let page = 0;

  do {
    const payload = await fetchJson(WIDGETS_URL, {
      method: 'POST',
      headers,
      body: buildWidgetsBody(from),
    });
    const refine = payload?.refineSearch;
    const rawJobs = assertJsonListShape(refine?.data, { key: 'jobs', source: 'thermo-fisher-scientific' });
    const reportedTotal = refine?.totalHits;
    const parsedTotal = Number(reportedTotal);
    if (reportedTotal == null || String(reportedTotal).trim() === ''
      || !Number.isSafeInteger(parsedTotal) || parsedTotal < 0) {
      throw new Error('[thermo-fisher-listing-snapshot] widget returned a missing or invalid totalHits count');
    }
    if (totalHits == null) {
      totalHits = parsedTotal;
      const pageCount = Math.ceil(totalHits / PAGE_SIZE);
      if (pageCount > MAX_LISTING_PAGES) {
        throw new Error(
          `[thermo-fisher-listing-snapshot] totalHits=${totalHits} requires ${pageCount} pages, `
          + `beyond the supported complete-snapshot limit of ${MAX_LISTING_PAGES}`,
        );
      }
    } else if (parsedTotal !== totalHits) {
      throw new Error(
        `[thermo-fisher-listing-snapshot] widget totalHits changed during pagination (${totalHits} -> ${parsedTotal})`,
      );
    }

    const expectedPageSize = Math.min(PAGE_SIZE, totalHits - from);
    if (rawJobs.length !== expectedPageSize) {
      throw new Error(
        `[thermo-fisher-listing-snapshot] page ${page + 1} returned ${rawJobs.length} rows; `
        + `expected ${expectedPageSize} to cover totalHits=${totalHits}`,
      );
    }

    for (const raw of rawJobs) {
      const jobId = String(raw.jobId || raw.reqId || raw.jobSeqNo || '').trim();
      const title = String(raw.title || '').trim();
      if (!jobId || title.length < 3) {
        throw new Error(
          `[thermo-fisher-listing-snapshot] page ${page + 1} contains a row without a stable requisition ID or title`,
        );
      }
      if (seenJobIds.has(jobId)) {
        throw new Error(`[thermo-fisher-listing-snapshot] duplicate requisition ID ${jobId} across paginated rows`);
      }
      seenJobIds.add(jobId);

      const evidence = listingEvidence(raw);
      const decision = classifyThermoFisherEvidence(evidence);
      if (decision.status === 'foreign') {
        explicitForeignCount += 1;
        continue;
      }
      if (decision.status === 'conflict') {
        throw new Error(
          `[thermo-fisher-listing-snapshot] listing ${jobId} has conflicting Swiss and foreign geography evidence`,
        );
      }

      const url = `${JOB_DETAIL_BASE}/${jobId}/${slugify(title) || 'job'}`;

      listings.push({
        title,
        location: decision.geography?.location || evidence.location,
        rawLocation: evidence.location,
        listingEvidence: evidence,
        url,
        applyUrl: raw.applyUrl || url,
        ...sourceCompactOffsetPostingDateFields(raw.postedDate),
        description: raw.descriptionTeaser || '',
        jobReqId: jobId,
        category: raw.category || (Array.isArray(raw.multi_category) ? raw.multi_category[0] : ''),
        jobType: raw.type || '',
        postalCode: evidence.postalCode,
        address: evidence.streetAddress,
      });
    }

    from += PAGE_SIZE;
    page += 1;
  } while (from < totalHits);

  return { listings, totalHits, explicitForeignCount };
}

/**
 * Fetch the FULL structured description for one Thermo Fisher job from
 * its Phenom detail page.
 *
 * The listing widget only carries a short flat `descriptionTeaser`
 * (1-2 sentences, no list structure). The SSR detail page (same URL
 * the listing builds) embeds a complete schema.org JobPosting
 * description in a JSON-LD <script> block, with real <ul>/<li>
 * bullets and headings (verified live: ~4500 chars per job). We
 * extract that HTML and convert it to markdown via the shared
 * htmlToMarkdown helper (same pattern used by the Givaudan parser).
 */
async function fetchThermoFisherDetail(detailUrl, timeoutMs = 15_000) {
  let html;
  try {
    html = await fetchWithRetry(async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(detailUrl, {
          signal: controller.signal,
          headers: { 'User-Agent': UA, Accept: 'text/html' },
        });
        if (!res.ok) {
          const error = new Error(`[thermo-fisher-detail-fetch] HTTP ${res.status} for the listing detail page`);
          error.status = res.status;
          error.retryable = RETRYABLE_STATUS.has(res.status);
          error.response = res;
          throw error;
        }
        const body = await res.text();
        if (!body.trim()) {
          throw new Error('[thermo-fisher-detail-fetch] empty response for the listing detail page');
        }
        return body;
      } finally {
        clearTimeout(timeout);
      }
    }, { retries: 2, label: `Thermo Fisher detail ${detailUrl}` });
  } catch (error) {
    const wrapped = new Error(
      `[thermo-fisher-detail-fetch] ${error?.message || error} for the listing detail page`,
      { cause: error },
    );
    for (const marker of [
      'status',
      'retryable',
      'retryBudgetExhausted',
      'retryExhausted',
      'feedEndpointUnavailable',
      'antiBotExhausted',
      'code',
    ]) {
      if (error?.[marker] !== undefined) wrapped[marker] = error[marker];
    }
    const seen = new Set();
    for (let current = error; current && typeof current === 'object' && !seen.has(current); current = current.cause) {
      seen.add(current);
      if (wrapped.code === undefined && current.code !== undefined) wrapped.code = current.code;
      if (wrapped.status === undefined && Number.isFinite(current.status)) wrapped.status = current.status;
    }
    if (error?.name) wrapped.name = error.name;
    throw wrapped;
  }
  const { markdown } = htmlToMarkdown(extractJobPostingDescription(html));
  return {
    description: markdown,
    detailAddress: extractJobPostingAddress(html),
    ...sourcePostingDateFields(extractJobPostingField(html, 'datePosted')),
  };
}

/**
 * Convert schema.org's first jobLocation address into the same evidence shape
 * used for the listing. The caller combines these two source records below.
 */
function buildThermoFisherDetailEvidence(detailAddress) {
  if (!detailAddress) return null;
  return {
    location: normalizeSpace(detailAddress.locality || ''),
    addressLocality: normalizeSpace(detailAddress.locality || ''),
    addressCountry: countryValue(detailAddress.addressCountry),
    postalCode: normalizeSpace(detailAddress.postalCode || ''),
    streetAddress: normalizeSpace(detailAddress.streetAddress || ''),
  };
}

function combineThermoFisherGeography(listingDecision, detailDecision) {
  if (listingDecision.status === 'conflict' || detailDecision.status === 'conflict') {
    return { status: 'conflict', geography: null };
  }
  if ((listingDecision.status === 'swiss' && detailDecision.status === 'foreign')
    || (listingDecision.status === 'foreign' && detailDecision.status === 'swiss')) {
    return { status: 'conflict', geography: null };
  }
  if (listingDecision.status === 'swiss' && detailDecision.status === 'swiss') {
    const listingLocationKey = normalizeSwissTargetLocationText(listingDecision.geography.location);
    const detailLocationKey = normalizeSwissTargetLocationText(detailDecision.geography.location);
    const sameLocation = listingDecision.geography.canton === detailDecision.geography.canton
      && listingLocationKey
      && detailLocationKey
      && (listingLocationKey === detailLocationKey
        || listingLocationKey.includes(detailLocationKey)
        || detailLocationKey.includes(listingLocationKey));
    return sameLocation
      ? { status: 'swiss', geography: detailDecision.geography }
      : { status: 'conflict', geography: null };
  }
  if (detailDecision.status === 'foreign') return detailDecision;
  if (detailDecision.status === 'swiss') return detailDecision;
  if (listingDecision.status === 'swiss' || listingDecision.status === 'foreign') return listingDecision;
  return { status: 'unknown', geography: null };
}

/**
 * Resolve source geography while preserving the distinction between explicit
 * foreign evidence and incomplete/ambiguous evidence. An unknown detail page
 * falls back to proven listing geography; contradictory Swiss/foreign evidence
 * remains unresolved so callers can abort the whole snapshot.
 */
export function classifyThermoFisherSourceGeography({
  listingLocation = '',
  listingPostalCode = '',
  listingAddress = '',
  listingCountry = '',
  listingAddressRegion = '',
  listingAddressLocality = '',
  listingEvidence: suppliedListingEvidence = null,
  detailAddress = null,
} = {}) {
  const evidence = suppliedListingEvidence || {
    location: listingLocation,
    addressLocality: listingAddressLocality,
    addressRegion: listingAddressRegion,
    addressCountry: listingCountry,
    postalCode: listingPostalCode,
    streetAddress: listingAddress,
  };
  const listingDecision = classifyThermoFisherEvidence(evidence);
  const detailSourceEvidence = buildThermoFisherDetailEvidence(detailAddress);
  const detailDecision = detailSourceEvidence
    ? classifyThermoFisherEvidence(detailSourceEvidence)
    : { status: 'unknown', geography: null };
  return combineThermoFisherGeography(listingDecision, detailDecision);
}

export function resolveThermoFisherSourceGeography(options = {}) {
  const decision = classifyThermoFisherSourceGeography(options);
  return decision.status === 'swiss' ? decision.geography : null;
}

/**
 * Fetch all Thermo Fisher Scientific (Schweiz) AG jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 * A non-empty run returns an array; a fully verified zero returns
 * `{ jobs, discoveredCount }` with a source-empty stamp for the standard
 * crawler pipeline.
 */
export async function fetchAllThermoFisherScientificJobs() {
  console.log(`🔍 Fetching Thermo Fisher Scientific (Schweiz) AG jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const { listings, totalHits, explicitForeignCount } = await fetchJobListings();
  if (listings.length === 0) {
    if (totalHits === explicitForeignCount) {
      const evidence = totalHits === 0
        ? 'widget totalHits=0 after complete pagination'
        : `widget totalHits=${totalHits}; every fully paginated listing had explicit foreign geography`;
      return {
        jobs: markAuthoritativeEmptySnapshot([], evidence),
        discoveredCount: totalHits,
      };
    }
    throw new Error(
      `[thermo-fisher-listing-snapshot] complete widget pagination produced no Swiss candidates, `
      + `but explicit foreign rows (${explicitForeignCount}) did not account for totalHits (${totalHits})`,
    );
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  const seen = new Set();
  for (const listing of listings) {
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) {
      throw new Error('[thermo-fisher-listing-snapshot] validated listing lost its required title before detail parsing');
    }

    const publicUrl = listing.url || CAREER_URL;
    const applyUrl = listing.applyUrl || publicUrl;

    if (seen.has(listing.jobReqId || publicUrl)) {
      throw new Error(`[thermo-fisher-listing-snapshot] duplicate requisition ID ${listing.jobReqId || publicUrl}`);
    }
    seen.add(listing.jobReqId || publicUrl);

    // Prefer FULL structured detail-page description (markdown bullets)
    // over the flat listing teaser. A failed required detail fetch aborts this
    // snapshot instead of turning that known listing into a silent omission.
    const detail = await fetchThermoFisherDetail(publicUrl);
    const sourceLocation = normalizeSpace(listing.rawLocation || listing.location || '');
    const geographyDecision = classifyThermoFisherSourceGeography({
      listingEvidence: listing.listingEvidence,
      listingLocation: sourceLocation,
      listingPostalCode: listing.postalCode,
      listingAddress: listing.address,
      detailAddress: detail.detailAddress,
    });
    if (geographyDecision.status === 'foreign') {
      console.log(`  ⏭️ Thermo Fisher Scientific: explicit foreign source geography for ${title}; excluding vacancy`);
      continue;
    }
    if (geographyDecision.status !== 'swiss') {
      throw new Error(
        `[thermo-fisher-geography-snapshot] vacancy ${listing.jobReqId || publicUrl} has `
        + `${geographyDecision.status} listing/detail geography; aborting before any sibling snapshot can be written`,
      );
    }
    const geography = geographyDecision.geography;
    const { location, canton } = geography;
    const addressLocality = normalizeSpace(location.split(',')[0]);
    const descriptionText = detail.description || stripHtml(listing.description || '');
    // Only the posting's own text is published (issue 5253): with neither a
    // detail body nor a publishable listing teaser, a known Swiss listing
    // would otherwise be silently omitted while sibling jobs were written.
    if (!meetsSourceBodyFloor(descriptionText)) {
      throw new Error(
        `[thermo-fisher-detail-snapshot] Swiss vacancy ${listing.jobReqId || publicUrl} has no publishable `
        + `detail body or listing teaser; aborting before any sibling snapshot can be written`,
      );
    }

    const sourceLang = detectLang(descriptionText || title, 'en');
    const jobSlug = slugify(`${title} thermo-fisher-scientific ch`);
    const urlHash = createHash('sha1').update(listing.jobReqId || publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `thermo-fisher-scientific-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: THERMO_FISHER_SCIENTIFIC_COMPANY_NAME,
      companyKey: THERMO_FISHER_SCIENTIFIC_KEY,
      companyDomain: THERMO_FISHER_SCIENTIFIC_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'Thermo Fisher Scientific (Schweiz) AG Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality,
      postalCode: geography.postalCode || thermoFisherPostalCode(addressLocality, canton, listing.postalCode),
      streetAddress: geography.streetAddress || listing.address || '',
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: /part.?time/i.test(listing.jobType || '') ? 'part-time' : 'full-time',
      employmentType: detectEmploymentType(`${listing.jobType || ''} ${title}`),
      experienceLevel: detectExperienceLevel(title),
      sector: SECTOR,
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates(listing, detail),
      applyUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
    await new Promise((r) => setTimeout(r, 300)); // Rate limiting
  }

  console.log(`\n📋 Total Thermo Fisher Scientific (Schweiz) AG jobs discovered: ${jobs.length}`);
  Object.defineProperty(jobs, 'discoveredCount', { value: totalHits, enumerable: false });
  return jobs;
}
