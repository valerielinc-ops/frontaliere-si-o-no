#!/usr/bin/env node
/**
 * Opacc Software AG job parser — Fetcher and job builder.
 *
 * Source: https://jobs.opacc.ch/
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllOpaccSoftwareAgJobs()  — Fetch and parse all jobs
 *   - isOpaccSoftwareAgJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { canonicalizeJobUrl, detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { extractBalancedTagBlockWithStatus } from './hospital-custom-html-helpers.mjs';
import { readAttr, scanStartTags } from './html-attr.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { copySpecFetchMetadata, loadSpec, runSpecInProduction } from './prospector/spec-crawler.mjs';
import {
  bodyTextOf,
  extractDetailFields,
  isSufficientVacancyDescription,
  textOf,
  vacancyTitleIdentity,
} from './prospector/extract.mjs';
import {
  resolveSourceBackedSwissGeography,
  sourceBackedSwissJobAddressFields,
  resolveSpecRowSwissGeography,
} from './prospector/location-evidence.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const OPACC_SOFTWARE_AG_KEY = 'opacc-software-ag';
export const OPACC_SOFTWARE_AG_COMPANY_NAME = 'Opacc Software AG';
export const OPACC_SOFTWARE_AG_COMPANY_DOMAIN = 'jobs.opacc.ch';

const CAREER_URL = 'https://jobs.opacc.ch/';
const OPACC_SOFTWARE_AG_APPLICATION_HOST = 'my.jobalino.ch';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/**
 * Match the detail heading against the listing title after applying the shared
 * vacancy-title normalization (including presentation-only gender markers).
 */
export function titleMatchesListing(detailTitle = '', recordTitle = '') {
  const titleIdentity = vacancyTitleIdentity(detailTitle);
  const recordTitleIdentity = vacancyTitleIdentity(recordTitle);
  if (!titleIdentity || !recordTitleIdentity) return false;
  return recordTitleIdentity === titleIdentity
    || recordTitleIdentity.startsWith(`${titleIdentity} `);
}

function hasClasses(opening = '', ...wanted) {
  const classes = new Set(readAttr(opening, 'class').split(/\s+/).filter(Boolean));
  return wanted.every((className) => classes.has(className));
}

/**
 * Opacc renders the vacancy and the application form as adjacent wizard
 * steps. The generic detail extractor deliberately refuses the page-wide
 * `#main` wrapper because it is a div with no vacancy semantics; reading that
 * wrapper would also mix the hidden application form into every description.
 * Select the visible step only when its H1 proves that it owns the requested
 * listing. A missing/renamed boundary therefore remains fail-closed.
 */
export function extractOpaccSoftwareAgDetailFields(html = '', pageUrl = '', opts = {}) {
  const source = String(html || '');
  const generic = extractDetailFields(source, pageUrl, opts);
  const opening = scanStartTags(source, 'div')
    .find((tag) => hasClasses(tag.raw, 'container', 'step1'));
  if (!opening) return generic;

  const block = extractBalancedTagBlockWithStatus(
    source.slice(opening.end),
    'div',
    source.length - opening.end,
  );
  if (!block.complete) return generic;

  const title = textOf(/<h1\b[^>]*>([\s\S]{0,1000}?)<\/h1>/i.exec(block.html)?.[1] || '');
  if (!title || !titleMatchesListing(title, opts.recordTitle)) return generic;

  const description = bodyTextOf(block.html);
  if (!isSufficientVacancyDescription(description)) return generic;

  const locationLabel = textOf(
    /<h2\b[^>]*>([\s\S]{0,1000}?)<\/h2>/i.exec(block.html)?.[1] || '',
  ).replace(/,?\s*Schweiz\s*$/i, '').trim();
  const resolved = resolveSourceBackedSwissGeography({
    location: locationLabel,
    addressCountry: 'CH',
  });
  const sourceLocation = resolved ? {
    location: resolved.location,
    addressLocality: resolved.location,
    addressRegion: resolved.canton,
    addressCountry: 'CH',
  } : null;

  return {
    ...generic,
    title,
    description,
    ...(sourceLocation ? {
      ...sourceLocation,
      locationCandidates: [sourceLocation, ...(generic.locationCandidates || [])],
    } : {}),
  };
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Opacc Software AG.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isOpaccSoftwareAgJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === OPACC_SOFTWARE_AG_KEY ||
    key.startsWith('opacc-software-ag-') ||
    company.includes('opacc software ag') ||
    isTrustedDomain(url)
  );
}

/**
 * Validate that a URL belongs to Opacc Software AG's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return [OPACC_SOFTWARE_AG_COMPANY_DOMAIN, OPACC_SOFTWARE_AG_APPLICATION_HOST]
      .some((trustedHost) => host === trustedHost || host.endsWith(`.${trustedHost}`));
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
async function fetchJobListings(runtime = {}) {
  const spec = loadSpec(OPACC_SOFTWARE_AG_KEY);
  return runSpecInProduction(spec, {
    ...runtime,
    detailExtractor: extractOpaccSoftwareAgDetailFields,
  });
}

/**
 * Fetch all Opacc Software AG jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllOpaccSoftwareAgJobs(runtime = {}) {
  console.log(`🔍 Fetching Opacc Software AG jobs`);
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
    if (!listing.url) continue;
    const rawUrl = String(listing.url || '').trim();
    const publicUrl = canonicalizeJobUrl(rawUrl) || rawUrl;
    const employmentType = detectEmploymentType(listing.timeType || title);

    const sourceLang = detectLang(descriptionText || title, 'de');
    const jobSlug = slugify(`${title} ${location} opacc-software-ag ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `opacc-software-ag-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: OPACC_SOFTWARE_AG_COMPANY_NAME,
      companyKey: OPACC_SOFTWARE_AG_KEY,
      companyDomain: OPACC_SOFTWARE_AG_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'Opacc Software AG Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      // Prospected runtime rows retain the selected structured candidate;
      // other ATS tiers use the same fields when their client exposes them.
      addressLocality: normalizeSpace(addressLocality),
      addressRegion: normalizeSpace(addressRegion),
      addressCountry: normalizeSpace(addressCountry || 'CH'),
      country: normalizeSpace(addressCountry || 'CH'),
      postalCode: normalizeSpace(postalCode),
      streetAddress: normalizeSpace(streetAddress),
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

  console.log(`\n📋 Total Opacc Software AG jobs discovered: ${jobs.length}`);
  return copySpecFetchMetadata(jobs, listings || []);
}
