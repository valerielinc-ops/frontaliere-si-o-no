#!/usr/bin/env node
/**
 * Anker Swiss Ticino AG job parser — national source-backed vacancy fetcher
 * and job builder.
 *
 * Source: https://anker-swiss.ch/stellen/
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllAnkerSwissJobs()  — Fetch and parse all jobs
 *   - isAnkerSwissJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { detectLang } from './dedicated-crawler-common.mjs';
import { stripHtml } from './crawler-template.mjs';
import { extractDetailFields } from './prospector/extract.mjs';
import { buildSlug as buildCanonicalSlug } from './regenerate-slugs-helpers.mjs';
import { copySpecFetchMetadata, loadSpec, runSpecInProduction } from './prospector/spec-crawler.mjs';
import { resolveSourceBackedSwissGeography } from './prospector/location-evidence.mjs';
import { classifyCountryValue } from './prospector/country-inventory.mjs';
import { lookupSwissPostalCode } from './swiss-postal-code.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import {
  isKnownSwissMunicipality,
  swissMunicipalityCantons,
} from './target-swiss-locations.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const ANKER_SWISS_KEY = 'anker-swiss';
export const ANKER_SWISS_COMPANY_NAME = 'Anker Swiss Ticino AG';
export const ANKER_SWISS_COMPANY_DOMAIN = 'anker-swiss.ch';
// The source starts returning HTTP 429 responses during the 1.1 s shared
// prospector cadence once the listing grows beyond roughly 30 detail pages per
// minute. Keep the slower cadence local to this source so other crawlers retain
// the shared default while Anker's full detail snapshot remains complete.
export const ANKER_SWISS_HOST_DELAY_MS = 2500;

const CAREER_URL = 'https://anker-swiss.ch/stellen/';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/**
 * The board's Swiss filter may leak vacancies whose detail explicitly locates
 * them abroad. Only that source-backed foreign geography is an accepted filter;
 * a missing or unparseable workplace remains an incomplete snapshot.
 */
export function isAnkerSwissExpectedDetailFilter({ reason, decision } = {}) {
  return reason === 'geography'
    && decision?.explicitlyForeign === true;
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Anker Swiss Ticino AG.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isAnkerSwissJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === ANKER_SWISS_KEY ||
    key.startsWith('anker-swiss') ||
    company.includes('anker swiss ticino ag') ||
    url.includes('anker-swiss.ch')
  );
}

/**
 * Validate that a URL belongs to Anker Swiss Ticino AG's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'anker-swiss.ch' || host.endsWith('.anker-swiss.ch');
  } catch {
    return false;
  }
}

/* ── Slug ──────────────────────────────────────────────────── */

/**
 * Stable per-vacancy slug suffix, derived from the detail-page URL.
 *
 * Anker Swiss is a staffing agency: the same title in the same locality recurs
 * across distinct vacancies, so `title + location` is not injective and two
 * different postings would otherwise share one slug (overwriting job pages and
 * making the canonical unstable). The URL hash is deterministic per detail page,
 * so the suffix survives every slug rebuild (hardenJobLocaleFields,
 * regenerate-slugs-by-locale) via `job.slugDisambiguator`.
 */
export function buildSlugDisambiguator(publicUrl = '') {
  const url = String(publicUrl || '').trim();
  if (!url) return '';
  return createHash('sha1').update(url).digest('hex').slice(0, 8);
}

/**
 * Build the canonical slug base used by the generic slug validators.
 *
 * The company name is part of the identity contract: using only the source
 * key/domain made this parser's slugs differ from regenerated slugs.
 */
export function buildAnkerSwissJobSlug(title, location, publicUrl = '') {
  return buildCanonicalSlug(
    title,
    ANKER_SWISS_COMPANY_NAME,
    location,
    buildSlugDisambiguator(publicUrl),
  );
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

/* ── Fetcher guidato dalla spec ───────────────────────────────
 * Spec: data/prospector/crawlers/{key}.json — seed, modalita' di estrazione e
 * template degli URL di dettaglio, appresi dalla pagina reale.
 */
/**
 * Normalize Anker's current JobPosting geography contract.
 *
 * The live detail JSON-LD puts the municipality in `addressRegion` while
 * leaving `addressLocality` empty (for example `addressRegion: "Lyss"`). The
 * source may still include `addressCountry: "CH"`; country evidence alone is
 * not a complete street/locality address. The shared extractor correctly
 * preserves the source evidence, but the generic geography guard interprets
 * a non-canton region as an explicit foreign signal and drops the row.
 * Promote the value only when it is a catalogue-backed Swiss municipality or
 * an official locality that belongs to exactly one canton, and the country is
 * Swiss or absent; foreign, ambiguous and unknown values stay fail-closed.
 */
export function extractAnkerSwissDetailFields(html = '', pageUrl = '', opts = {}) {
  const detail = extractDetailFields(html, pageUrl, opts);
  const candidates = Array.isArray(detail.locationCandidates)
    ? detail.locationCandidates
    : [];
  let promoted = false;
  const locationCandidates = candidates.map((candidate) => {
    const region = normalizeSpace(candidate?.addressRegion || '');
    const country = normalizeSpace(
      candidate?.addressCountry || candidate?.country || '',
    );
    const hasExplicitAddress = Boolean(
      candidate?.addressLocality
      || candidate?.postalCode
      || candidate?.streetAddress,
    );
    const countryIsSwissOrMissing = !country || classifyCountryValue(country) === 'CH';
    const isKnownMunicipality = isKnownSwissMunicipality(region);
    const officialLocalityCantons = isKnownMunicipality
      ? []
      : swissMunicipalityCantons(region, { includeOfficialLocalities: true });
    const uniqueOfficialLocalityCanton = officialLocalityCantons.length === 1
      ? officialLocalityCantons[0]
      : '';
    if (
      !region
      || hasExplicitAddress
      || !countryIsSwissOrMissing
      || (!isKnownMunicipality && !uniqueOfficialLocalityCanton)
    ) return candidate;
    promoted = true;
    return {
      ...candidate,
      location: candidate.location || region,
      addressLocality: region,
      addressRegion: uniqueOfficialLocalityCanton,
      addressCountry: 'CH',
      country: 'CH',
    };
  });
  if (!promoted) return detail;

  const primary = locationCandidates[0] || {};
  return {
    ...detail,
    location: primary.location || detail.location || '',
    addressLocality: primary.addressLocality || detail.addressLocality || '',
    addressRegion: primary.addressRegion || '',
    addressCountry: primary.addressCountry || 'CH',
    country: primary.country || 'CH',
    locationCandidates,
  };
}

async function fetchJobListings() {
  const spec = loadSpec(ANKER_SWISS_KEY);
  const listings = await runSpecInProduction(spec, {
    hostDelayMs: ANKER_SWISS_HOST_DELAY_MS,
    detailExtractor: extractAnkerSwissDetailFields,
    isExpectedDetailFilter: isAnkerSwissExpectedDetailFilter,
  });
  const detailDrop = listings?.detailDrop;
  const expectedFilterCount = listings?.expectedFilterCount;
  const expectedFilters = listings?.expectedFilters;
  const expectedGeographyCount = expectedFilters?.source_geography;
  const expectedTenantCount = expectedFilters?.tenant_scope;
  const expectedNotFoundCount = expectedFilters?.detail_not_found;
  const discoveredCount = listings?.discoveredCount;
  // Thin but successfully read source bodies are an observed publication
  // filter; reconcile their count without treating them as fetch failures.
  const sourceBodyFloorFilteredCount = listings?.sourceBodyFloorFilteredCount;
  if (!detailDrop
    || !Number.isSafeInteger(detailDrop.dropped)
    || detailDrop.dropped < 0
    || detailDrop.dropped !== 0
    || !Number.isSafeInteger(expectedFilterCount)
    || expectedFilterCount < 0
    || !Number.isSafeInteger(expectedGeographyCount)
    || expectedGeographyCount < 0
    || !Number.isSafeInteger(expectedTenantCount)
    || expectedTenantCount < 0
    || !Number.isSafeInteger(expectedNotFoundCount)
    || expectedNotFoundCount < 0
    || !Number.isSafeInteger(discoveredCount)
    || discoveredCount < 0
    || !Number.isSafeInteger(sourceBodyFloorFilteredCount)
    || sourceBodyFloorFilteredCount < 0
    || !expectedFilters
    || expectedGeographyCount + expectedTenantCount + expectedNotFoundCount !== expectedFilterCount
    || expectedTenantCount !== 0
    || expectedNotFoundCount !== 0
    || discoveredCount !== listings.length + expectedFilterCount + sourceBodyFloorFilteredCount) {
    throw new Error(`Anker Swiss source snapshot is incomplete: ${JSON.stringify({
      detailDrop,
      expectedFilterCount,
      expectedFilters,
      expectedGeographyCount,
      expectedTenantCount,
      expectedNotFoundCount,
      discoveredCount,
      sourceBodyFloorFilteredCount,
      outputCount: listings.length,
    })}`);
  }
  return listings;
}

/**
 * Fetch all Anker Swiss Ticino AG jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllAnkerSwissJobs() {
  console.log(`🔍 Fetching Anker Swiss Ticino AG jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await fetchJobListings();
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No job listings returned.');
    return copySpecFetchMetadata([], listings || []);
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  for (const listing of listings) {
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) {
      throw new Error(`Anker Swiss detail snapshot contains a vacancy without a valid title (${listing.url || '(missing URL)'})`);
    }

    // Structured address fields are authoritative when the prospector found
    // them; otherwise validate the plain source location directly. The latter
    // keeps the generated-parser contract explicit for unstructured rows.
    const geography = listing.addressLocality
      || listing.addressRegion
      || listing.addressCountry
      || listing.postalCode
      || listing.streetAddress
      ? resolveSourceBackedSwissGeography(listing)
      : resolveSourceBackedSwissGeography(listing.location);
    // Required structured-data geography must come from the vacancy source.
    // Missing, foreign or non-specific values are not replaced with an HQ.
    if (!geography) {
      throw new Error(`Anker Swiss detail snapshot contains an unclassified location for "${title}" (${listing.url || '(missing URL)'})`);
    }
    const { location, canton } = geography;
    const descriptionHtml = listing.description || '';
    const descriptionText = stripHtml(descriptionHtml);
    if (!meetsSourceBodyFloor(descriptionText)) {
      throw new Error(`Anker Swiss detail body is missing or incomplete for "${title}" (${listing.url || '(missing URL)'})`);
    }
    // The detail URL is the vacancy identity: falling back to the listing page
    // would give every posting the same `url`, `applyUrl` and `id` hash.
    if (!listing.url) {
      throw new Error(`Anker Swiss vacancy "${title}" has no canonical detail URL`);
    }
    const publicUrl = listing.url;
    const employmentType = detectEmploymentType(listing.timeType || title);

    const sourceLang = detectLang(descriptionText || title, 'de');
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);
    const disambiguator = buildSlugDisambiguator(publicUrl);
    const jobSlug = buildAnkerSwissJobSlug(title, location, publicUrl);
    const addressLocality = normalizeSpace(listing.addressLocality || location.split(/[,;/|]/)[0]);
    const postalCode = normalizeSpace(listing.postalCode || lookupSwissPostalCode(addressLocality || location));
    const streetAddress = normalizeSpace(listing.streetAddress || '');

    const job = {
      // ── Required fields ──
      id: `anker-swiss-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      slugDisambiguator: disambiguator,
      company: ANKER_SWISS_COMPANY_NAME,
      companyKey: ANKER_SWISS_KEY,
      companyDomain: ANKER_SWISS_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'Anker Swiss Ticino AG Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      // Prospected runtime rows retain the selected structured candidate;
      // other ATS tiers use the same fields when their client exposes them.
      addressLocality,
      addressRegion: normalizeSpace(listing.addressRegion || canton),
      addressCountry: normalizeSpace(listing.addressCountry || 'CH'),
      country: normalizeSpace(listing.addressCountry || 'CH'),
      postalCode,
      streetAddress,
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Altro', // TODO: Set appropriate sector
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates({}, listing),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  console.log(`  📍 Source-backed workplace rows: ${jobs.length}/${listings.length}`);
  if (jobs.length !== listings.length) {
    throw new Error(`Anker Swiss source returned ${listings.length} listings but only ${jobs.length} complete Swiss jobs`);
  }
  console.log(`\n📋 Total Anker Swiss Ticino AG jobs discovered: ${jobs.length}`);
  return copySpecFetchMetadata(jobs, listings || []);
}
