#!/usr/bin/env node
/**
 * averecura holding ag job parser — Fetcher and job builder.
 *
 * Listing source: https://www.averecura.ch/de/offene-stellen
 * Vacancy details: the averecura tenant on app.reflinejobs.io.
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllAverecuraHoldingAgJobs()  — Fetch and parse all jobs
 *   - isAverecuraHoldingAgJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { canonicalizeJobUrl, detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { extractLinks } from './prospector/careers-trail.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import {
  copySpecFetchMetadata,
  loadSpec,
  runSpecInProduction,
} from './prospector/spec-crawler.mjs';
import {
  sourceBackedSwissJobAddressFields,
  resolveSpecRowSwissGeography,
} from './prospector/location-evidence.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const AVERECURA_HOLDING_AG_KEY = 'averecura-holding-ag';
export const AVERECURA_HOLDING_AG_COMPANY_NAME = 'averecura holding ag';
export const AVERECURA_HOLDING_AG_COMPANY_DOMAIN = 'app.reflinejobs.io';

const CAREER_URL = 'https://www.averecura.ch/de/offene-stellen';
const AVERECURA_REFLINE_JOB_PATH = /^\/3034\/\d{4}(?:\/|$)/u;
const AVERECURA_REFLINE_DETAIL_PATH = /^\/3034\/\d{4}\/index\.html$/u;

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function isAverecuraTenantUrl(rawUrl = '') {
  try {
    const url = new URL(String(rawUrl || '').trim());
    const host = url.hostname.toLowerCase();
    const trustedHost = host === AVERECURA_HOLDING_AG_COMPANY_DOMAIN
      || host.endsWith('.' + AVERECURA_HOLDING_AG_COMPANY_DOMAIN);
    const isTenantPath = AVERECURA_REFLINE_JOB_PATH.test(url.pathname);
    return url.protocol === 'https:' && trustedHost && isTenantPath;
  } catch {
    return false;
  }
}

/**
 * The employer's stable openings page links to changing Refline posting IDs.
 * Accept only links from that page to the observed Refline tenant and job URL
 * shape; a shared Refline host or an unrelated employer link is not evidence.
 * @param {string} html
 * @param {string} effectiveUrl
 * @returns {Array<{ title: string, url: string, sourceUrl: string, urlExplicit: true, via: 'known-template' }>}
 */
export function extractAverecuraHoldingAgListingCandidates(html, effectiveUrl) {
  let page;
  try {
    page = new URL(effectiveUrl);
  } catch {
    return [];
  }
  if (page.origin !== 'https://www.averecura.ch' || !/^\/de\/offene-stellen\/?$/u.test(page.pathname)) {
    return [];
  }

  const seen = new Set();
  const candidates = [];
  for (const link of extractLinks(html, page.href, { sameOriginOnly: false })) {
    let url;
    try {
      url = new URL(link.url);
    } catch {
      continue;
    }
    if (!isAverecuraTenantUrl(url.href) || !AVERECURA_REFLINE_DETAIL_PATH.test(url.pathname)) continue;
    const title = normalizeSpace(link.text || '');
    if (!title || title.length <= 3) continue;
    url.hash = '';
    const canonicalUrl = url.href;
    if (seen.has(canonicalUrl)) continue;
    seen.add(canonicalUrl);
    candidates.push({
      title,
      url: canonicalUrl,
      sourceUrl: canonicalUrl,
      urlExplicit: true,
      via: 'known-template',
    });
  }
  return candidates;
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to averecura holding ag.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isAverecuraHoldingAgJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === AVERECURA_HOLDING_AG_KEY ||
    key.startsWith('averecura-holding-ag-') ||
    company.includes('averecura holding ag') ||
    isAverecuraTenantUrl(url)
  );
}

/**
 * Validate that a URL belongs to averecura holding ag's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  return isAverecuraTenantUrl(rawUrl);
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
  const spec = loadSpec(AVERECURA_HOLDING_AG_KEY);
  return runSpecInProduction(spec, {
    listingExtractor: extractAverecuraHoldingAgListingCandidates,
  });
}

/**
 * Fetch all averecura holding ag jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllAverecuraHoldingAgJobs() {
  console.log(`🔍 Fetching averecura holding ag jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await fetchJobListings();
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
    const jobSlug = slugify(`${title} ${location} averecura-holding-ag ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `averecura-holding-ag-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: AVERECURA_HOLDING_AG_COMPANY_NAME,
      companyKey: AVERECURA_HOLDING_AG_KEY,
      companyDomain: AVERECURA_HOLDING_AG_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'averecura holding ag Dedicated Parser',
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

  console.log(`\n📋 Total averecura holding ag jobs discovered: ${jobs.length}`);
  return copySpecFetchMetadata(jobs, listings || []);
}
