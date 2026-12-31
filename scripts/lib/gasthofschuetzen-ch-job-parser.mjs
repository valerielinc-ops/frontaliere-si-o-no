#!/usr/bin/env node
/**
 * Gasthof zum Schützen job parser — Fetcher and job builder.
 *
 * Source: https://www.hotelcareer.ch/jobs/gasthof-zum-sch%C3%BCtzen-ag-75678
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllGasthofschuetzenChJobs()  — Fetch and parse all jobs
 *   - isGasthofschuetzenChJob()         — Match jobs belonging to this company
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
  resolveSpecRowSwissGeography,
  sourceBackedSwissJobAddressFields,
} from './prospector/location-evidence.mjs';
import { createResidentialRecordRuntime } from './hotelcareer-employer-page.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const GASTHOFSCHUETZEN_CH_KEY = 'gasthofschuetzen-ch';
export const GASTHOFSCHUETZEN_CH_COMPANY_NAME = 'Gasthof zum Schützen';
export const GASTHOFSCHUETZEN_CH_COMPANY_DOMAIN = 'hotelcareer.ch';

const CAREER_URL = 'https://www.hotelcareer.ch/jobs/gasthof-zum-sch%C3%BCtzen-ag-75678';
const GASTHOFSCHUETZEN_EMPLOYER_PATH = decodeURIComponent(new URL(CAREER_URL).pathname).toLowerCase();

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function isGasthofschuetzenEmployerUrl(rawUrl = '') {
  try {
    const url = new URL(rawUrl);
    if (!isTrustedDomain(url.href)) return false;
    const pathname = decodeURIComponent(url.pathname).replace(/\/+$/, '').toLowerCase();
    return pathname === GASTHOFSCHUETZEN_EMPLOYER_PATH
      || pathname.startsWith(`${GASTHOFSCHUETZEN_EMPLOYER_PATH}/`);
  } catch {
    return false;
  }
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Gasthof zum Schützen.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isGasthofschuetzenChJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');

  return (
    key === GASTHOFSCHUETZEN_CH_KEY ||
    key.startsWith('gasthofschuetzen-ch-') ||
    company.includes('gasthof zum schützen') ||
    isGasthofschuetzenEmployerUrl(job?.url || '')
  );
}

/**
 * Validate that a URL belongs to Gasthof zum Schützen's domain.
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
async function fetchJobListings({ runtime } = {}) {
  const spec = loadSpec(GASTHOFSCHUETZEN_CH_KEY);
  return runSpecInProduction(spec, runtime);
}

/**
 * Fetch all Gasthof zum Schützen jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllGasthofschuetzenChJobs({ fetchListings = fetchJobListings } = {}) {
  console.log(`🔍 Fetching Gasthof zum Schützen jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await fetchListings();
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
    const resolvedGeography = resolveSpecRowSwissGeography(listing);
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

    const sourceLang = detectLang(descriptionText || title, 'de');
    const jobSlug = slugify(`${title} ${location} gasthofschuetzen-ch ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `gasthofschuetzen-ch-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: GASTHOFSCHUETZEN_CH_COMPANY_NAME,
      companyKey: GASTHOFSCHUETZEN_CH_KEY,
      companyDomain: GASTHOFSCHUETZEN_CH_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'Gasthof zum Schützen Dedicated Parser',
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

  console.log(`\n📋 Total Gasthof zum Schützen jobs discovered: ${jobs.length}`);
  return copySpecFetchMetadata(jobs, listings || []);
}

/**
 * Crawl of the residential recorder (registry `scripts/residential/members.json`, family `http`): same
 * contract as `crawlBlattersHotelForResidentialStore` — the Mac records the plain-GET requests Hotelcareer
 * serves to a residential IP, with the Jina rescue off, and the VM replays them from the store.
 */
export async function crawlGasthofschuetzenChForResidentialStore() {
  const record = createResidentialRecordRuntime();
  const jobs = await fetchAllGasthofschuetzenChJobs({
    fetchListings: () => fetchJobListings({ runtime: record.runtime }),
  });
  record.assertClean();
  return jobs;
}
