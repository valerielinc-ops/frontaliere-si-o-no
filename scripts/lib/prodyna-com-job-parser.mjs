#!/usr/bin/env node
/**
 * PRODYNA (Schweiz) AG job parser — Fetcher and job builder.
 *
 * Source: https://www.prodyna.com/jobs/ai-engineer-athens
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllProdynaComJobs()  — Fetch and parse all jobs
 *   - isProdynaComJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { canonicalizeJobUrl, detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import {
  copySpecFetchMetadata,
  loadSpec,
  runSpecInProduction,
} from './prospector/spec-crawler.mjs';
import {
  resolveSourceBackedSwissGeography,
  sourceBackedSwissJobAddressFields,
} from './prospector/location-evidence.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const PRODYNA_COM_KEY = 'prodyna-com';
export const PRODYNA_COM_COMPANY_NAME = 'PRODYNA (Schweiz) AG';
export const PRODYNA_COM_COMPANY_DOMAIN = 'prodyna.com';

const CAREER_URL = 'https://www.prodyna.com/jobs/ai-engineer-athens';

// Source-observed labels only. A foreign Division is an expected geography
// filter only when the same detail page's exact Location label agrees with
// this closed country map; unknown and future values remain incomplete.
const PRODYNA_LOCATION_COUNTRY_CODES = Object.freeze({
  'Basel': 'CH',
  'Bern': 'CH',
  'Zurich': 'CH',
  'Vienna': 'AT',
  'Frankfurt am Main': 'DE',
  'Dusseldorf': 'DE',
  'Stuttgart': 'DE',
  'Munich': 'DE',
  'Hamburg': 'DE',
  'Berlin': 'DE',
  'Athens': 'GR',
  'Thessaloniki': 'GR',
  'Belgrade': 'RS',
  'London': 'GB',
});

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to PRODYNA (Schweiz) AG.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isProdynaComJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === PRODYNA_COM_KEY ||
    key.startsWith('prodyna-com-') ||
    company.includes('prodyna (schweiz) ag') ||
    url.includes('prodyna.com')
  );
}

/**
 * Validate that a URL belongs to PRODYNA (Schweiz) AG's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'prodyna.com' || host.endsWith('.prodyna.com');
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
export function isProdynaExpectedDetailFilter({ spec, detail, decision, reason } = {}) {
  if (spec?.companyKey !== PRODYNA_COM_KEY || reason !== 'geography'
    || decision?.explicitlyForeign !== true) return false;
  const evidence = detail?.sourceCountryEvidence;
  if (evidence?.status !== 'resolved' || evidence.countryCode === 'CH') return false;
  const location = normalizeSpace(detail?.location || '');
  return PRODYNA_LOCATION_COUNTRY_CODES[location] === evidence.countryCode;
}

async function fetchJobListings(runtime = {}) {
  const spec = loadSpec(PRODYNA_COM_KEY);
  const result = await runSpecInProduction(spec, {
    ...runtime,
    returnObservation: true,
    isExpectedDetailFilter: isProdynaExpectedDetailFilter,
  });
  const listings = result?.vacancies;
  const observation = result?.observation;
  if (!Array.isArray(listings) || !observation
    || !Number.isInteger(observation.sourceBackedLocationCount)
    || !Number.isInteger(observation.sourceBackedLocationDenominator)
    || observation.sourceBackedLocationCount !== observation.sourceBackedLocationDenominator) {
    throw Object.assign(new Error(
      'PRODYNA source geography population is incomplete; preserving the previous crawler slice',
    ), {
      specRuntimeObservation: observation || null,
      specDetailDrop: observation?.detailDrop || null,
      specDiscoveredCount: Number.isInteger(observation?.listingCount)
        ? observation.listingCount
        : null,
    });
  }
  return listings;
}

/**
 * Fetch all PRODYNA (Schweiz) AG jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllProdynaComJobs(runtime = {}) {
  console.log(`🔍 Fetching PRODYNA (Schweiz) AG jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await fetchJobListings(runtime);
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

    const sourceGeographyEvidence = {
      location: listing.location,
      addressLocality: listing.addressLocality,
      addressRegion: listing.addressRegion,
      addressCountry: listing.addressCountry,
      country: listing.country,
      postalCode: listing.postalCode,
      streetAddress: listing.streetAddress,
    };
    const resolvedGeography = resolveSourceBackedSwissGeography(listing);
    const geography = resolvedGeography
      && sourceBackedSwissJobAddressFields(sourceGeographyEvidence, resolvedGeography);
    // Required structured-data geography must come from the vacancy source.
    // Missing, foreign or non-specific values are not replaced with an HQ.
    if (!geography) continue;
    const {
      location,
      canton,
      addressLocality,
      addressRegion,
      addressCountry,
      postalCode,
      streetAddress,
    } = geography;
    const descriptionHtml = listing.description || '';
    const descriptionText = stripHtml(descriptionHtml);
    if (!descriptionText) continue;
    // The detail URL is the vacancy identity: falling back to the listing page
    // would give every posting the same `url`, `applyUrl` and `id` hash.
    const rawUrl = String(listing.url || '').trim();
    if (!rawUrl) continue;
    const publicUrl = canonicalizeJobUrl(rawUrl) || rawUrl;
    const employmentType = detectEmploymentType(listing.timeType || title);

    const sourceLang = detectLang(descriptionText || title, 'en');
    const jobSlug = slugify(`${title} ${location} prodyna-com ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `prodyna-com-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: PRODYNA_COM_COMPANY_NAME,
      companyKey: PRODYNA_COM_KEY,
      companyDomain: PRODYNA_COM_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'PRODYNA (Schweiz) AG Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      // Prospected runtime rows retain the selected structured candidate;
      // other ATS tiers use the same fields when their client exposes them.
      addressLocality: normalizeSpace(addressLocality || location.split(/[,;/|]/)[0]),
      addressRegion: normalizeSpace(addressRegion || canton),
      addressCountry: normalizeSpace(addressCountry || 'CH'),
      country: normalizeSpace(addressCountry || 'CH'),
      ...(postalCode ? { postalCode: normalizeSpace(postalCode) } : {}),
      ...(streetAddress ? { streetAddress: normalizeSpace(streetAddress) } : {}),
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME'
        ? 'part-time'
        : employmentType === 'FULL_TIME' ? 'full-time' : 'other',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Altro', // TODO: Set appropriate sector
      currency: 'CHF',
      featured: false,
      // Keep publication evidence separate from observation/creation aliases.
      ...mergeSourcePostingDates({}, listing),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  console.log(`\n📋 Total PRODYNA (Schweiz) AG jobs discovered: ${jobs.length}`);
  return copySpecFetchMetadata(jobs, listings || []);
}
