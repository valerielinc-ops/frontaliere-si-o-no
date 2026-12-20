#!/usr/bin/env node
/**
 * buersten-technik job parser — Fetcher and job builder.
 *
 * Source: https://www.yousty.ch/de-CH/lehrstellen/firmen/2234171-a-b-buersten-technik-ag
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllBuerstenTechnikJobs()  — Fetch and parse all jobs
 *   - isBuerstenTechnikJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { JSDOM } from 'jsdom';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { detectLang } from './dedicated-crawler-common.mjs';
import { createCrawlerDetailSnapshotFailure, slugify, stripHtml } from './crawler-template.mjs';
import { hardenJobsWithStructuredSalary } from './structured-salary.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { copySpecFetchMetadata, loadSpec, runSpecInProduction } from './prospector/spec-crawler.mjs';
import { resolveSourceBackedSwissGeography } from './prospector/location-evidence.mjs';
import { isSufficientVacancyDescription } from './prospector/extract.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const BUERSTEN_TECHNIK_KEY = 'buersten-technik';
export const BUERSTEN_TECHNIK_COMPANY_NAME = 'buersten-technik';
export const BUERSTEN_TECHNIK_COMPANY_DOMAIN = 'yousty.ch';

const BUERSTEN_TECHNIK_DETAIL_URL_RE = /^https:\/\/www\.yousty\.ch\/de-CH\/lehrstellen\/profile\/\d+-[a-z0-9-]+-a-b-buersten-technik-ag$/i;
const BUERSTEN_TECHNIK_PROFILE_PATH = /\/lehrstellen\/profile\/[^/]*buersten-technik(?:[-/]|$)/i;

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function isBuerstenTechnikProfileUrl(rawUrl = '') {
  try {
    const parsed = new URL(rawUrl);
    return isTrustedDomain(parsed.href) && BUERSTEN_TECHNIK_PROFILE_PATH.test(parsed.pathname);
  } catch {
    return false;
  }
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to buersten-technik.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isBuerstenTechnikJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');

  return (
    key === BUERSTEN_TECHNIK_KEY ||
    key.startsWith('buersten-technik-') ||
    company.includes('buersten-technik') ||
    isBuerstenTechnikProfileUrl(job?.url || '')
  );
}

/**
 * Validate that a URL belongs to buersten-technik's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'yousty.ch' || host.endsWith('.yousty.ch');
  } catch {
    return false;
  }
}

/* ── Category Detection ────────────────────────────────────── */

function buerstenTechnikRoleTitle(title = '') {
  const match = /^Lehrstelle bei A\+B Bürsten-Technik AG in .+? als (.+)$/u.exec(normalizeSpace(title));
  return match?.[1] || title;
}

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(ingegner|engineer|entwickl)/.test(t)) return 'Ingegneria';
  if (/\b(techni|tecnic|mecanic|elektr|install)|mechanik/.test(t)) return 'Tecnica';
  if (/\b(admin|segret|contab|buchhalt|account|kaufmann|kauffrau)/.test(t)) return 'Amministrazione';
  if (/\b(vendita|sales|verkauf|commerce)/.test(t)) return 'Commerciale';
  if (/\b(logist|magazz|lager|warehouse)/.test(t)) return 'Logistica';
  if (/\b(anlagenf[uü]hrer|maschinenf[uü]hrer|produz|operat|operator|manufactur)/.test(t)) return 'Produzione';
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

/* ── Company-profile detail attestation ─────────────────────── */

function failIncompleteSnapshot(message, candidates, rejected = 1) {
  throw createCrawlerDetailSnapshotFailure(
    `[buersten-technik] ${message}`,
    candidates,
    rejected,
  );
}

function canonicalBuerstenTechnikDetailUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return '';
  try {
    const url = new URL(rawUrl);
    if (url.username || url.password || url.search || url.hash) return '';
    return BUERSTEN_TECHNIK_DETAIL_URL_RE.test(url.href) ? url.href : '';
  } catch {
    return '';
  }
}

function sourceDetailH1(html) {
  const { window } = new JSDOM(String(html || ''));
  try {
    const titles = Array.from(window.document.querySelectorAll('noscript h1'))
      .map((node) => normalizeSpace(node.textContent || ''))
      .filter(Boolean);
    if (titles.length !== 1) return '';
    const title = titles[0];
    return /^Lehrstelle bei A\+B Bürsten-Technik AG in .+ als .+$/u.test(title) ? title : '';
  } finally {
    window.close();
  }
}

function identityText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function listingDetailsFor(listings, url) {
  const detail = listings.observedDetailsByUrl instanceof Map
    ? listings.observedDetailsByUrl.get(url)
    : null;
  const titleEvidence = listings.titleEvidenceByUrl instanceof Map
    ? listings.titleEvidenceByUrl.get(url)
    : null;
  return { detail, titleEvidence };
}

function reconcileListingDetails(listings) {
  const rows = Array.isArray(listings) ? listings : [];
  const discoveredCount = Number.isInteger(listings?.discoveredCount)
    ? listings.discoveredCount
    : rows.length;
  if (!rows.length || discoveredCount !== rows.length) {
    failIncompleteSnapshot('listing discovery and parsed detail counts do not match', discoveredCount, Math.max(1, discoveredCount - rows.length));
  }

  const details = listings.observedDetailsByUrl;
  const titles = listings.titleEvidenceByUrl;
  if (!(details instanceof Map) || !(titles instanceof Map)
    || details.size !== rows.length || titles.size !== rows.length) {
    failIncompleteSnapshot('detail or title evidence is missing from the complete listing', discoveredCount);
  }

  const detailDrop = listings.detailDrop;
  if (!detailDrop || detailDrop.candidates !== rows.length || detailDrop.dropped !== 0) {
    failIncompleteSnapshot('Prospector rejected or lost a source listing row', discoveredCount,
      Math.max(1, Number(detailDrop?.dropped) || 0));
  }

  const urls = new Set();
  const identities = new Set();
  for (const row of rows) {
    const detailUrl = canonicalBuerstenTechnikDetailUrl(row?.url || '');
    // `url` is the primary identity emitted for explicit detail links. Prospector
    // omits `sourceUrl` for those rows; accept that shape only after the exact
    // Yousty vacancy route above proves company ownership. When sourceUrl is
    // present it remains independent evidence and must agree with that identity.
    const sourceUrl = row?.sourceUrl === undefined
      ? detailUrl
      : canonicalBuerstenTechnikDetailUrl(row.sourceUrl);
    if (!detailUrl || sourceUrl !== detailUrl || urls.has(detailUrl)) {
      failIncompleteSnapshot('listing detail URL is missing, duplicated, or mismatched', discoveredCount);
    }
    urls.add(detailUrl);

    const { detail, titleEvidence } = listingDetailsFor(listings, detailUrl);
    if (!detail || detail.status !== 200 || detail.url !== detailUrl
      || !detail.detail?.youstyApprenticeshipId
      || identities.has(detail.detail.youstyApprenticeshipId)) {
      failIncompleteSnapshot('native Yousty detail identity is missing, duplicated, or mismatched', discoveredCount);
    }
    identities.add(detail.detail.youstyApprenticeshipId);

    const title = sourceDetailH1(detail.body);
    const titleMatch = title
      ? /^Lehrstelle bei A\+B Bürsten-Technik AG in (.+) als (.+)$/u.exec(title)
      : null;
    const detailTitle = normalizeSpace(detail.detail.title || '');
    const finalTitle = normalizeSpace(titleEvidence?.finalTitle || row.title || '');
    const listingTitle = normalizeSpace(titleEvidence?.listingTitle || '');
    const locality = normalizeSpace(detail.detail.addressLocality || detail.detail.location || '');
    const expectedListingTitle = locality && listingTitle.endsWith(`, ${locality}`)
      ? listingTitle.slice(0, -(`, ${locality}`).length).trim()
      : listingTitle;
    if (!titleMatch || detailTitle !== title || finalTitle !== title || !listingTitle
      || !locality || identityText(titleMatch[1]) !== identityText(locality)
      || identityText(titleMatch[2]) !== identityText(expectedListingTitle)) {
      failIncompleteSnapshot('listing title, detail H1, or employer identity does not reconcile', discoveredCount);
    }
  }

  if (details.size !== urls.size || titles.size !== urls.size
    || [...details.keys()].some((url) => !urls.has(url))
    || [...titles.keys()].some((url) => !urls.has(url))) {
    failIncompleteSnapshot('source URL, detail, and title-evidence sets do not match', discoveredCount);
  }

  return urls;
}

async function fetchJobListings(spec, runtime = {}) {
  return runSpecInProduction(spec, { ...runtime, retainDetailPages: true });
}

/**
 * Fetch all buersten-technik jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllBuerstenTechnikJobs(runtime = {}) {
  const spec = loadSpec(BUERSTEN_TECHNIK_KEY);
  const companyProfileUrl = spec.seedUrls?.[0];
  if (typeof companyProfileUrl !== 'string' || !companyProfileUrl) {
    throw new Error('[buersten-technik] crawler spec has no company listing seed');
  }
  console.log(`🔍 Fetching buersten-technik jobs`);
  console.log(`   Source: ${companyProfileUrl}\n`);

  const listings = await fetchJobListings(spec, runtime);
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No job listings returned.');
    failIncompleteSnapshot('company listing did not produce verified vacancy rows',
      Number.isInteger(listings?.discoveredCount) ? listings.discoveredCount : 0, 0);
  }

  console.log(`  📋 Listings found: ${listings.length}`);
  const expectedUrls = reconcileListingDetails(listings);

  const jobs = [];
  let rejected = 0;
  for (const listing of listings) {
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) {
      rejected++;
      failIncompleteSnapshot('verified detail has no publishable title', listings.length, rejected);
    }

    const geography = resolveSourceBackedSwissGeography(listing.location);
    // Required structured-data geography must come from the vacancy source.
    // Missing, foreign or non-specific values are not replaced with an HQ.
    if (!geography) {
      rejected++;
      failIncompleteSnapshot('verified detail has no source-backed Swiss location', listings.length, rejected);
    }
    const { location, canton } = geography;
    const descriptionHtml = listing.description || '';
    const descriptionText = stripHtml(descriptionHtml);
    if (!isSufficientVacancyDescription(descriptionText)) {
      rejected++;
      failIncompleteSnapshot('verified detail has no sufficient source description', listings.length, rejected);
    }
    // The detail URL is the vacancy identity: falling back to the listing page
    // would give every posting the same `url`, `applyUrl` and `id` hash.
    if (!canonicalBuerstenTechnikDetailUrl(listing.url)) {
      rejected++;
      failIncompleteSnapshot('verified detail has no canonical company-owned URL', listings.length, rejected);
    }
    const publicUrl = listing.url;
    const employmentType = detectEmploymentType(listing.timeType || title);

    const sourceLang = detectLang(descriptionText || title, 'de');
    const jobSlug = slugify(`${title} ${location} buersten-technik ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `buersten-technik-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: BUERSTEN_TECHNIK_COMPANY_NAME,
      companyKey: BUERSTEN_TECHNIK_KEY,
      companyDomain: BUERSTEN_TECHNIK_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'buersten-technik Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      // Prospected runtime rows retain the selected structured candidate;
      // other ATS tiers use the same fields when their client exposes them.
      addressLocality: normalizeSpace(listing.addressLocality || location.split(/[,;/|]/)[0]),
      addressRegion: normalizeSpace(listing.addressRegion || canton),
      addressCountry: normalizeSpace(listing.addressCountry || 'CH'),
      country: normalizeSpace(listing.addressCountry || 'CH'),
      // Keep mandatory address keys on every row; the job-page JSON-LD
      // normalizer supplies safe fallbacks when the source omits them.
      postalCode: normalizeSpace(listing.postalCode || ''),
      streetAddress: normalizeSpace(listing.streetAddress || ''),
      baseSalary: null,
      category: detectCategory(buerstenTechnikRoleTitle(title)),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Industria / Manifattura',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates({}, listing),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  const hardenedJobs = hardenJobsWithStructuredSalary(jobs).jobs;
  const outputUrls = hardenedJobs.map((job) => canonicalBuerstenTechnikDetailUrl(job.url));
  const outputUrlSet = new Set(outputUrls.filter(Boolean));
  if (hardenedJobs.length !== expectedUrls.size || outputUrlSet.size !== expectedUrls.size
    || outputUrls.some((url) => !url || !expectedUrls.has(url))) {
    failIncompleteSnapshot('company listing, verified details, and crawler output do not reconcile',
      listings.length, Math.max(1, listings.length - outputUrlSet.size));
  }

  console.log(`\n📋 Total buersten-technik jobs discovered: ${jobs.length}`);
  return copySpecFetchMetadata(hardenedJobs, listings);
}
