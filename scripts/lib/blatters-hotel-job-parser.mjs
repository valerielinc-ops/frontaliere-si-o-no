#!/usr/bin/env node
/**
 * Blatter's Arosa Hotel job parser — Fetcher and job builder.
 *
 * Source: https://www.hotelcareer.ch/jobs/blatter-s-hotel-arosa-4340?intcid=autosuggest-company-4340
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllBlattersHotelJobs()  — Fetch and parse all jobs
 *   - isBlattersHotelJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import {
  copySpecFetchMetadata,
  fetchHtmlViaBrowser,
  loadSpec,
  runSpecInProduction,
} from './prospector/spec-crawler.mjs';
import { resolveSourceBackedSwissGeography } from './prospector/location-evidence.mjs';
import {
  isAuthoritativeEmptySnapshot,
  markAuthoritativeEmptySnapshot,
} from './authoritative-empty-snapshot.mjs';
import {
  createResidentialRecordRuntime,
  hotelcareerEmptyEmployerPageEvidence,
} from './hotelcareer-employer-page.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const BLATTERS_HOTEL_KEY = 'blatters-hotel';
export const BLATTERS_HOTEL_COMPANY_NAME = 'Blatter';
export const BLATTERS_HOTEL_COMPANY_DOMAIN = 'hotelcareer.ch';

const CAREER_URL = 'https://www.hotelcareer.ch/jobs/blatter-s-hotel-arosa-4340?intcid=autosuggest-company-4340';
const BLATTERS_HOTEL_PATH = '/jobs/blatter-s-hotel-arosa-4340';
const BLATTERS_HOTEL_EMPTY_FETCH_OUTCOME = 'anti_bot_block';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function isBlattersHotelListingUrl(rawUrl = '') {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.toLowerCase();
    const path = url.pathname.toLowerCase();
    return (host === BLATTERS_HOTEL_COMPANY_DOMAIN || host.endsWith(`.${BLATTERS_HOTEL_COMPANY_DOMAIN}`))
      && (path === BLATTERS_HOTEL_PATH || path.startsWith(`${BLATTERS_HOTEL_PATH}/`));
  } catch {
    return false;
  }
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Blatter's Arosa Hotel.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isBlattersHotelJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = job?.url || '';

  return (
    key === BLATTERS_HOTEL_KEY ||
    key.startsWith('blatters-hotel-') ||
    company.includes("blatter's arosa hotel") ||
    isBlattersHotelListingUrl(url)
  );
}

/**
 * Validate that a URL belongs to Blatter's Arosa Hotel's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'hotelcareer.ch' || host.endsWith('.hotelcareer.ch');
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

/* ── Fetcher guidato dalla spec ───────────────────────────────
 * Spec: data/prospector/crawlers/{key}.json — seed, modalita' di estrazione e
 * template degli URL di dettaglio, appresi dalla pagina reale.
 */
export async function fetchJobListings({
  spec = loadSpec(BLATTERS_HOTEL_KEY),
  runtime = { browserFetchImpl: fetchHtmlViaBrowser },
} = {}) {
  const seedPages = [];
  const seedUrls = new Set(spec.seedUrls || []);
  // Hotelcareer can reject the CI egress at the transport boundary and has
  // also served an unmarked HTTP 200 interstitial. Keep the previous slice on
  // an unobserved source, but give the shared prospector its bounded browser
  // rescue before that soft exit and preserve the anti-bot evidence when a
  // zero is still unproven (the same contract as the Vereina sibling).
  const rows = await runSpecInProduction(
    {
      ...spec,
      rescueOnEmptyListing: true,
      emptyListingOutcome: BLATTERS_HOTEL_EMPTY_FETCH_OUTCOME,
    },
    {
      ...runtime,
      onPageFetched: (page, url) => {
        if (seedUrls.has(url)) seedPages.push(page);
      },
    },
  );
  if (rows.length > 0) return rows;
  // Same Hotelcareer employer page as vereinaklosters: an empty result is a
  // zero only when the page itself states it has no vacancy.
  for (const page of seedPages) {
    const evidence = hotelcareerEmptyEmployerPageEvidence(page?.body, BLATTERS_HOTEL_PATH);
    if (evidence) return markAuthoritativeEmptySnapshot([], evidence);
  }
  return rows;
}

/**
 * Fetch all Blatter's Arosa Hotel jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllBlattersHotelJobs({ fetchListings = fetchJobListings } = {}) {
  console.log(`🔍 Fetching Blatter's Arosa Hotel jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await fetchListings();
  if (isAuthoritativeEmptySnapshot(listings)) {
    console.log(`  🧩 Source-proven zero: ${listings.authoritativeEmptyEvidence}`);
    return listings;
  }
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No job listings returned.');
    return copySpecFetchMetadata([], listings || []);
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  for (const listing of listings) {
    // TODO: Extract fields from each listing.
    // Adapt these field names to match the actual API response.
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) continue;

    const geography = resolveSourceBackedSwissGeography(listing.location);
    // Required structured-data geography must come from the vacancy source.
    // Missing, foreign or non-specific values are not replaced with an HQ.
    if (!geography) continue;
    const { location, canton } = geography;
    const descriptionHtml = listing.description || '';
    const descriptionText = stripHtml(descriptionHtml);
    if (!descriptionText) continue;
    // The detail URL is the vacancy identity: falling back to the listing page
    // would give every posting the same `url`, `applyUrl` and `id` hash.
    if (!listing.url) continue;
    const publicUrl = listing.url;
    const employmentType = detectEmploymentType(listing.timeType || title);

    const sourceLang = detectLang(descriptionText || title, 'de');
    const jobSlug = slugify(`${title} ${location} blatters-hotel ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `blatters-hotel-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: BLATTERS_HOTEL_COMPANY_NAME,
      companyKey: BLATTERS_HOTEL_KEY,
      companyDomain: BLATTERS_HOTEL_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: "Blatter's Arosa Hotel Dedicated Parser",
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      // Prospected runtime rows retain the selected structured candidate;
      // other ATS tiers use the same fields when their client exposes them.
      addressLocality: normalizeSpace(listing.addressLocality || location.split(/[,;/|]/)[0]),
      addressRegion: normalizeSpace(listing.addressRegion || canton),
      addressCountry: normalizeSpace(listing.addressCountry || 'CH'),
      country: normalizeSpace(listing.addressCountry || 'CH'),
      ...(listing.postalCode ? { postalCode: normalizeSpace(listing.postalCode) } : {}),
      ...(listing.streetAddress ? { streetAddress: normalizeSpace(listing.streetAddress) } : {}),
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

  console.log(`\n📋 Total Blatter's Arosa Hotel jobs discovered: ${jobs.length}`);
  return copySpecFetchMetadata(jobs, listings || []);
}

/**
 * Crawl of the residential recorder (registry `scripts/residential/members.json`, family `http`): same
 * contract as `crawlVereinaklostersForResidentialStore` — the Mac records the plain-GET requests Hotelcareer
 * serves to a residential IP, with the Jina and browser rescues off, and the VM replays them from the store.
 */
export async function crawlBlattersHotelForResidentialStore() {
  const record = createResidentialRecordRuntime();
  const jobs = await fetchAllBlattersHotelJobs({
    fetchListings: () => fetchJobListings({ runtime: record.runtime }),
  });
  record.assertClean();
  return jobs;
}
