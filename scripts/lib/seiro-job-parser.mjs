#!/usr/bin/env node
/**
 * SEIRO GmbH job parser — Fetcher and job builder.
 *
 * Source: https://seiro.ch/gesundheitswesen/aerzte, listed by /api/vacancies?taxonomies=8
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllSeiroJobs()  — Fetch and parse all jobs
 *   - isSeiroJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { readAttr, scanMarkupStartTags } from './html-attr.mjs';
import { copySpecFetchMetadata, loadSpec, runSpecInProduction } from './prospector/spec-crawler.mjs';
import { extractDetailFields, isSufficientVacancyDescription } from './prospector/extract.mjs';
import {
  sourceBackedSwissGeographyFields,
  resolveSpecRowSwissGeography,
} from './prospector/location-evidence.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const SEIRO_KEY = 'seiro';
export const SEIRO_COMPANY_NAME = 'SEIRO GmbH';
export const SEIRO_COMPANY_DOMAIN = 'seiro.ch';

const CAREER_URL = 'https://seiro.ch/gesundheitswesen/aerzte';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/**
 * The listing page shows 20 ads and loads the rest from this API, which the
 * seed address reads in one request. A second page would be a truncated
 * listing, so it fails the run.
 */
export function extractSeiroListingCandidates(body = '') {
  const data = JSON.parse(body);
  if (!Array.isArray(data?.records) || data.lastPage > 1) {
    throw new Error('[seiro] the vacancy API did not return the whole listing');
  }
  return data.records
    .filter((record) => record?.title && /^\/[a-z0-9-]+$/i.test(String(record.path || '')))
    .map((record) => ({
      title: String(record.title).trim(),
      url: `https://seiro.ch/jobs${record.path}`,
      location: String(record.location || '').trim(),
      via: 'seiro-vacancy-api',
    }));
}

export function seiroCompletePostingIdentities(body, effectiveUrl) {
  if (effectiveUrl !== 'https://seiro.ch/api/vacancies?taxonomies=8') return new Map();
  let data;
  try { data = JSON.parse(body); } catch { return new Map(); }
  if (data?.currentPage !== 1 || data?.lastPage !== 1 || !Array.isArray(data.records)
    || !Number.isSafeInteger(data.total) || data.total < 1 || data.records.length !== data.total
    || !Number.isSafeInteger(data.perPage) || data.perPage < data.total) return new Map();
  const byUrl = new Map();
  const ids = new Set();
  for (const row of data.records) {
    const { id, path } = row || {};
    if (!Number.isSafeInteger(id) || id < 1 || typeof path !== 'string'
      || !/^\/[a-z0-9-]+$/u.test(path)) return new Map();
    const url = `https://seiro.ch/jobs${path}`;
    if (ids.has(id) || byUrl.has(url)) return new Map();
    ids.add(id);
    byUrl.set(url, id);
  }
  return byUrl;
}

export function seiroDetailHasExactCanonical(html, effectiveUrl, requestedUrl) {
  if (effectiveUrl !== requestedUrl || !/^https:\/\/seiro\.ch\/jobs\/[a-z0-9-]+$/u.test(requestedUrl || '')) return false;
  const canonicals = scanMarkupStartTags(html, 'link').filter(({ raw }) =>
    readAttr(raw, 'rel').toLowerCase().split(/\s+/u).includes('canonical'));
  return canonicals.length === 1 && readAttr(canonicals[0].raw, 'href') === requestedUrl;
}

/**
 * A vacancy page has no JobPosting and often no heading over its text, so the
 * generic reader finds nothing: the text is the CMS block of the page. Ads on
 * the first screen of the listing used to take it from there instead.
 */
export function extractSeiroDetailFields(html, url, opts) {
  const fields = extractDetailFields(html, url, opts);
  if (isSufficientVacancyDescription(fields.description)) return fields;
  const block = /<div class="prose [^"]*\bcontent\b[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(String(html))?.[1];
  return block ? { ...fields, description: stripHtml(block) } : fields;
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to SEIRO GmbH.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isSeiroJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  return (
    key === SEIRO_KEY ||
    key.startsWith('seiro-') ||
    company.includes('seiro gmbh') ||
    isTrustedDomain(job?.url || '')
  );
}

/**
 * Validate that a URL belongs to SEIRO GmbH's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'seiro.ch' || host.endsWith('.seiro.ch');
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
async function fetchJobListings() {
  const spec = loadSpec(SEIRO_KEY);
  const listingProofs = [];
  const exactDetails = new Set();
  const listings = await runSpecInProduction(spec, {
    listingExtractor(body, effectiveUrl) {
      const candidates = extractSeiroListingCandidates(body);
      listingProofs.push(seiroCompletePostingIdentities(body, effectiveUrl));
      return candidates;
    },
    detailExtractor(html, effectiveUrl, options) {
      const detail = extractSeiroDetailFields(html, effectiveUrl, options);
      if (seiroDetailHasExactCanonical(html, effectiveUrl, options?.recordUrl)
        && isSufficientVacancyDescription(detail.description)) exactDetails.add(effectiveUrl);
      return detail;
    },
  });
  const identities = listingProofs.length === 1 ? listingProofs[0] : new Map();
  return { listings, identities, exactDetails };
}

/**
 * Fetch all SEIRO GmbH jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllSeiroJobs() {
  console.log(`🔍 Fetching SEIRO GmbH jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const { listings, identities, exactDetails } = await fetchJobListings();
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
      && (typeof sourceBackedSwissGeographyFields === 'function'
        ? sourceBackedSwissGeographyFields(sourceGeographyEvidence, resolvedGeography)
        : resolvedGeography);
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
    const publicUrl = listing.url;
    const employmentType = detectEmploymentType(listing.timeType || title);

    const sourceLang = detectLang(descriptionText || title, 'de');
    const jobSlug = slugify(`${title} ${location} seiro ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const providerId = exactDetails.has(publicUrl) ? identities.get(publicUrl) : null;
    const job = {
      seiroExactPosting: providerId ? { providerId, url: publicUrl } : null,
      // ── Required fields ──
      id: `seiro-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: SEIRO_COMPANY_NAME,
      companyKey: SEIRO_KEY,
      companyDomain: SEIRO_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'SEIRO GmbH Dedicated Parser',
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

  console.log(`\n📋 Total SEIRO GmbH jobs discovered: ${jobs.length}`);
  return copySpecFetchMetadata(jobs, listings || []);
}
