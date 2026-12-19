#!/usr/bin/env node
/**
 * Givaudan job parser — Fetcher and job builder.
 *
 * Source: https://careers.givaudan.com/global/en
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllGivaudanJobs()  — Fetch and parse all jobs
 *   - isGivaudanJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { sourceCompactOffsetPostingDateFields, mergeSourcePostingDates } from './source-posting-date.mjs';
import { extractJobPostingAddress, extractJobPostingDescription, extractJobPostingField } from './jobposting-jsonld.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml, fetchJson, fetchHtml } from './crawler-template.mjs';
import { htmlToMarkdown } from './axpo-job-parser.mjs';
import { isExplicitlyForeign, resolveSourceBackedSwissGeography } from './prospector/location-evidence.mjs';
import { classifyCountryValue } from './prospector/country-inventory.mjs';
import { normalizeSwissTargetLocationText } from './target-swiss-locations.mjs';
import { assertJsonListShape } from './assert-json-list-shape.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const GIVAUDAN_KEY = 'givaudan';
export const GIVAUDAN_COMPANY_NAME = 'Givaudan';
export const GIVAUDAN_COMPANY_DOMAIN = 'givaudan.com';

const CAREER_URL = 'https://careers.givaudan.com/global/en';

// Phenom People (CareerConnect) widgets endpoint, tenant GIVGIVGB.
const WIDGETS_URL = 'https://careers.givaudan.com/widgets';
const JOB_DETAIL_BASE = 'https://careers.givaudan.com/global/en/job';
const PAGE_SIZE = 50;
const MAX_LISTING_PAGES = 50;
const HQ = { city: 'Vernier', canton: 'GE', postalCode: '1214', addressRegion: 'Genève' };
const SECTOR = 'Flavors & Fragrances (chemicals / FMCG ingredients)';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Givaudan.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isGivaudanJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === GIVAUDAN_KEY ||
    key.startsWith('givaudan') ||
    company.includes('givaudan') ||
    url.includes('givaudan.com')
  );
}

/**
 * Validate that a URL belongs to Givaudan's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    // Primary domain + subdomains (careers.givaudan.com, jobs.givaudan.com,
    // the real Phenom-served job-posting hosts) all live under givaudan.com.
    return host === 'givaudan.com' || host.endsWith('.givaudan.com');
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
 * Build the Phenom `refineSearch` request body for a given pagination offset.
 * `selected_fields.country=['Switzerland']` narrows the global pool (368) to
 * the Swiss-relevant set (~31) on the server side.
 */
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

function normalizeCountry(value) {
  if (value && typeof value === 'object') {
    return normalizeSpace(value.name || value.identifier || value.value || '');
  }
  return normalizeSpace(value || '');
}

function hasGivaudanLocationEvidence(record = {}, location = '') {
  return [
    location,
    record.addressCountry,
    record.country,
    record.addressLocality,
    record.addressRegion,
    record.state,
    record.postalCode,
    record.address,
    record.streetAddress,
  ].some((value) => normalizeSpace(value) !== '');
}

/**
 * Classify one source location without treating missing or unrecognized
 * geography as evidence that a listing is foreign.
 */
function classifyGivaudanLocation({
  location = '',
  country = '',
  addressLocality = '',
  addressRegion = '',
  postalCode = '',
  streetAddress = '',
} = {}) {
  const normalizedLocation = normalizeSpace(location || addressLocality);
  const normalizedCountry = normalizeCountry(country);
  const countryClass = classifyCountryValue(normalizedCountry);
  const explicitForeignLocation = Boolean(normalizedLocation && isExplicitlyForeign(normalizedLocation));
  const explicitForeignCountry = countryClass === 'foreign';
  const geography = resolveSourceBackedSwissGeography({
    location: normalizedLocation,
    addressLocality: normalizeSpace(addressLocality),
    addressRegion: normalizeSpace(addressRegion),
    addressCountry: countryClass === 'CH' ? normalizedCountry : '',
    postalCode: normalizeSpace(postalCode),
    streetAddress: normalizeSpace(streetAddress),
  });
  const hasForeignEvidence = explicitForeignLocation || explicitForeignCountry;
  const hasSwissEvidence = countryClass === 'CH' || Boolean(geography);

  if (hasSwissEvidence && hasForeignEvidence) return { status: 'conflict', geography: null };
  if (hasForeignEvidence) return { status: 'foreign', geography: null };
  if (geography) return { status: 'swiss', geography };
  return { status: 'unknown', geography: null };
}

/**
 * A raw job is CH-relevant when its primary country is Switzerland, or when
 * one of its explicit multi-location entries supplies verified Swiss
 * geography. Unknown rows cannot be dropped from a supposedly complete feed.
 */
function classifyGivaudanListing(raw = {}) {
  const primaryLocation = normalizeSpace(raw.cityStateCountry || raw.location || raw.city || '');
  const primary = classifyGivaudanLocation({
    location: primaryLocation,
    country: raw.addressCountry || raw.country,
    addressLocality: raw.addressLocality || raw.city,
    addressRegion: raw.addressRegion || raw.state,
    postalCode: raw.postalCode,
    streetAddress: raw.address || raw.streetAddress,
  });
  const candidates = [];
  if (hasGivaudanLocationEvidence(raw, primaryLocation)) {
    candidates.push({ location: primaryLocation, decision: primary });
  }

  const advertisedLocations = raw.multi_location_array;
  if (advertisedLocations !== undefined && advertisedLocations !== null) {
    if (!Array.isArray(advertisedLocations)) {
      if (String(advertisedLocations).trim()) {
        return { status: 'unknown', geography: null, location: '' };
      }
    } else {
      for (const entry of advertisedLocations) {
        // Keep every advertised entry in the decision set. A malformed or
        // empty item is unknown source evidence, not a location we may drop
        // while proving that the complete listing is foreign.
        const record = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {};
        const location = normalizeSpace(record.location || record.cityStateCountry || record.city || '');
        candidates.push({
          location,
          decision: classifyGivaudanLocation({
            location,
            country: record.addressCountry || record.country,
            addressLocality: record.addressLocality || record.city,
            addressRegion: record.addressRegion || record.state,
            postalCode: record.postalCode,
            streetAddress: record.address || record.streetAddress,
          }),
        });
      }
    }
  }

  if (candidates.some(({ decision }) => decision.status === 'conflict')) {
    return { status: 'conflict', geography: null, location: '' };
  }
  const swissCandidate = candidates.find(({ decision }) => decision.status === 'swiss');
  if (swissCandidate) {
    return { ...swissCandidate.decision, location: swissCandidate.location };
  }
  if (classifyCountryValue(normalizeCountry(raw.country || raw.addressCountry)) === 'CH') {
    return { status: 'conflict', geography: null, location: '' };
  }
  if (candidates.length > 0 && candidates.every(({ decision }) => decision.status === 'foreign')) {
    return { status: 'foreign', geography: null, location: '' };
  }
  return { status: 'unknown', geography: null, location: '' };
}

/**
 * Resolve the published location against the strongest source evidence.
 * A structured detail-page address outranks the Phenom listing widget. When
 * the detail explicitly identifies a foreign or ambiguous place, return null
 * instead of publishing the widget's Swiss fallback (for example Vernier for
 * a role whose canonical page says Ashford).
 */
export function resolveGivaudanSourceGeography({
  listingLocation = '',
  listingPostalCode = '',
  listingAddress = '',
  detailAddress = null,
} = {}) {
  if (detailAddress) {
    return resolveSourceBackedSwissGeography({
      location: detailAddress.locality,
      addressLocality: detailAddress.locality,
      addressCountry: detailAddress.addressCountry,
      postalCode: detailAddress.postalCode,
      streetAddress: detailAddress.streetAddress,
    });
  }
  return resolveSourceBackedSwissGeography({
    location: listingLocation,
    postalCode: listingPostalCode,
    streetAddress: listingAddress,
  });
}

/**
 * Fetch all Swiss listings from the Phenom widgets endpoint, paginating via
 * `from`/`size` until `from >= totalHits`. Returns normalized raw listings.
 */
async function fetchJobListings() {
  console.log(`   Fetching from: ${WIDGETS_URL}`);

  const headers = {
    'User-Agent': UA,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Origin: 'https://careers.givaudan.com',
    Referer: CAREER_URL,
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
    const rawJobs = assertJsonListShape(refine?.data, { key: 'jobs', source: 'givaudan' });
    if (!Array.isArray(refine?.data)) {
      throw new Error('[givaudan-listing-snapshot] widget did not return a jobs array');
    }
    const reportedTotal = refine?.totalHits;
    const parsedTotal = Number(reportedTotal);
    if (reportedTotal == null || String(reportedTotal).trim() === ''
      || !Number.isSafeInteger(parsedTotal) || parsedTotal < 0) {
      throw new Error('[givaudan-listing-snapshot] widget returned a missing or invalid totalHits count');
    }
    if (totalHits == null) {
      totalHits = parsedTotal;
      const pageCount = Math.ceil(totalHits / PAGE_SIZE);
      if (pageCount > MAX_LISTING_PAGES) {
        throw new Error(
          `[givaudan-listing-snapshot] totalHits=${totalHits} requires ${pageCount} pages, `
          + `beyond the supported complete-snapshot limit of ${MAX_LISTING_PAGES}`,
        );
      }
    } else if (parsedTotal !== totalHits) {
      throw new Error(
        `[givaudan-listing-snapshot] widget totalHits changed during pagination (${totalHits} -> ${parsedTotal})`,
      );
    }

    const expectedPageSize = Math.min(PAGE_SIZE, totalHits - from);
    if (rawJobs.length !== expectedPageSize) {
      throw new Error(
        `[givaudan-listing-snapshot] page ${page + 1} returned ${rawJobs.length} rows; `
        + `expected ${expectedPageSize} to cover totalHits=${totalHits}`,
      );
    }

    for (const raw of rawJobs) {
      const jobSeqNo = String(raw.jobSeqNo || raw.jobId || raw.reqId || '').trim();
      const title = String(raw.title || '').trim();
      if (!jobSeqNo || title.length < 3) {
        throw new Error(
          `[givaudan-listing-snapshot] page ${page + 1} contains a row without a stable requisition ID or title`,
        );
      }
      if (seenJobIds.has(jobSeqNo)) {
        throw new Error(`[givaudan-listing-snapshot] duplicate requisition ID ${jobSeqNo} across paginated rows`);
      }
      seenJobIds.add(jobSeqNo);

      const geography = classifyGivaudanListing(raw);
      if (geography.status === 'foreign') {
        explicitForeignCount += 1;
        continue;
      }
      if (geography.status !== 'swiss') {
        throw new Error(
          `[givaudan-listing-snapshot] listing ${jobSeqNo} has ${geography.status} source geography; `
          + 'aborting the incomplete widget snapshot',
        );
      }

      const url = `${JOB_DETAIL_BASE}/${jobSeqNo}/${slugify(title) || 'job'}`;

      listings.push({
        title,
        location: geography.geography.location,
        rawLocation: geography.location,
        listingGeography: geography.geography,
        url,
        applyUrl: raw.applyUrl || raw.externalApply || url,
        ...sourceCompactOffsetPostingDateFields(raw.postedDate),
        description: raw.descriptionTeaser || '',
        jobReqId: jobSeqNo,
        category: raw.category || '',
        jobType: raw.jobType || raw.type || '',
        postalCode: raw.postalCode || '',
        address: raw.address || '',
      });
    }

    from += PAGE_SIZE;
    page += 1;
  } while (from < totalHits);

  return { listings, totalHits, explicitForeignCount };
}

/**
 * Fetch the FULL structured description for one Givaudan job from its detail page.
 *
 * The Phenom listing widget only carries a short flat `descriptionTeaser`
 * (1-2 sentences, no list structure) — publishing that leaves every job as flat
 * prose with no <ul><li>, which the parser-quality audit flags as a
 * "no structured content" critical. The SSR detail page (the same URL the
 * listing builds) embeds the complete schema.org JobPosting description in a
 * JSON-LD <script>, with real <ul>/<li> bullets and headings (verified live:
 * 5000-8000 chars per job). We extract that HTML and convert it to markdown via
 * the shared htmlToMarkdown so the bullets/headings survive as `- `/`## ` lines.
 *
 * Returns source markdown and publication fields from the same detail response.
 * Fetch failures propagate so the caller cannot publish a partial snapshot.
 */
async function fetchGivaudanDetail(url) {
  if (!url || !/^https?:\/\//.test(url)) {
    throw new Error('[givaudan-detail-snapshot] listing has no valid detail URL');
  }
  const html = await fetchHtml(url, { timeoutMs: 15000, label: 'Givaudan detail page' });
  if (!String(html || '').trim()) {
    throw new Error(`[givaudan-detail-snapshot] empty response for detail page ${url}`);
  }
  const { markdown } = htmlToMarkdown(extractJobPostingDescription(html));
  return {
    description: markdown || '',
    detailAddress: extractJobPostingAddress(html),
    ...sourceCompactOffsetPostingDateFields(extractJobPostingField(html, 'datePosted')),
  };
}

/**
 * Fetch all Givaudan jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllGivaudanJobs() {
  console.log(`🔍 Fetching Givaudan jobs`);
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
      `[givaudan-listing-snapshot] complete widget pagination produced no Swiss candidates, `
      + `but explicit foreign rows (${explicitForeignCount}) did not account for totalHits (${totalHits})`,
    );
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  const seen = new Set();
  for (const listing of listings) {
    const title = normalizeSpace(listing.title || '');
    if (title.length < 3 || !listing.jobReqId) {
      throw new Error('[givaudan-listing-snapshot] validated listing lost its required requisition ID or title');
    }

    const publicUrl = listing.url || CAREER_URL;
    const applyUrl = listing.applyUrl || publicUrl;

    if (seen.has(listing.jobReqId)) {
      throw new Error(`[givaudan-listing-snapshot] duplicate requisition ID ${listing.jobReqId}`);
    }
    seen.add(listing.jobReqId);

    // Prefer the FULL structured detail-page description (markdown with bullets).
    // A failed or incomplete detail read aborts the complete source snapshot
    // unless the source listing itself supplied a publishable body.
    const detail = await fetchGivaudanDetail(publicUrl);
    const listingGeography = listing.listingGeography;
    const detailGeography = detail.detailAddress
      ? classifyGivaudanLocation({
        location: detail.detailAddress.locality,
        addressLocality: detail.detailAddress.locality,
        country: detail.detailAddress.addressCountry,
        postalCode: detail.detailAddress.postalCode,
        streetAddress: detail.detailAddress.streetAddress,
      })
      : { status: 'unknown', geography: null };

    let geographyDecision;
    if (detailGeography.status === 'conflict') {
      geographyDecision = detailGeography;
    } else if (listingGeography?.canton && detailGeography.status === 'foreign') {
      geographyDecision = { status: 'conflict', geography: null };
    } else if (detailGeography.status === 'swiss') {
      const listingCanton = listingGeography?.canton;
      const listingLocationKey = normalizeSwissTargetLocationText(listingGeography?.location || '');
      const detailLocationKey = normalizeSwissTargetLocationText(detailGeography.geography.location || '');
      const sameLocation = listingCanton === detailGeography.geography.canton
        && listingLocationKey
        && detailLocationKey
        && (listingLocationKey === detailLocationKey
          || listingLocationKey.includes(detailLocationKey)
          || detailLocationKey.includes(listingLocationKey));
      if (!sameLocation) {
        geographyDecision = { status: 'conflict', geography: null };
      } else {
        geographyDecision = detailGeography;
      }
    } else if (listingGeography?.canton) {
      geographyDecision = { status: 'swiss', geography: listingGeography };
    } else {
      geographyDecision = detailGeography;
    }

    if (geographyDecision.status !== 'swiss') {
      throw new Error(
        `[givaudan-geography-snapshot] vacancy ${listing.jobReqId || publicUrl} has `
        + `${geographyDecision.status} listing/detail geography; aborting before a partial snapshot can be written`,
      );
    }
    const geography = geographyDecision.geography;
    const { location, canton } = geography;
    // Locality = leading city token of the "City, Switzerland" string.
    const addressLocality = normalizeSpace(location.split(',')[0]);
    const detailMarkdown = detail.description;
    const listingDescription = stripHtml(listing.description || '');
    const descriptionText = meetsSourceBodyFloor(detailMarkdown)
      ? detailMarkdown
      : listingDescription;
    if (!meetsSourceBodyFloor(descriptionText)) {
      throw new Error(
        `[givaudan-detail-snapshot] Swiss vacancy ${listing.jobReqId || publicUrl} has no publishable `
        + 'detail body or listing teaser; aborting before a partial snapshot can be written',
      );
    }

    const sourceLang = detectLang(descriptionText || title, 'en');
    const jobSlug = slugify(`${title} givaudan ch`);
    const idBasis = listing.jobReqId || publicUrl;
    const urlHash = createHash('sha1').update(idBasis).digest('hex').slice(0, 12);

    const publication = mergeSourcePostingDates(listing, detail);

    const job = {
      // ── Required fields ──
      id: `givaudan-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: GIVAUDAN_COMPANY_NAME,
      companyKey: GIVAUDAN_KEY,
      companyDomain: GIVAUDAN_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'Givaudan Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality,
      postalCode: geography.postalCode || listing.postalCode || (addressLocality === HQ.city ? HQ.postalCode : ''),
      streetAddress: geography.streetAddress || listing.address || '',
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: /part.?time|teilzeit/i.test(listing.jobType || '') ? 'part-time' : 'full-time',
      employmentType: detectEmploymentType(`${listing.jobType || ''} ${title}`),
      experienceLevel: detectExperienceLevel(title),
      sector: SECTOR,
      currency: 'CHF',
      featured: false,
      ...publication,
      applyUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  console.log(`\n📋 Total Givaudan jobs discovered: ${jobs.length}`);
  Object.defineProperty(jobs, 'discoveredCount', { value: totalHits, enumerable: false });
  return jobs;
}
