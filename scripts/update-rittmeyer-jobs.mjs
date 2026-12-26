#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
import { sourcePostingDateFields, mergeSourcePostingDates } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  printPublishedJobUrls,
  writeJobsSummary,
  snapshotJobSlugs,
  computeCrawlDiff,
  printCrawlChangeSummary,
  writeCrawlChangeSummaryToGH,
  setCrawlerStartTime,
  getCrawlerElapsedMs,
} from './jobs-url-helper.mjs';
import {
  writeJobsCrawlerSliceVerified,
  writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard,
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import {
  translateMissingJobLocales,
  validateDedicatedLocaleCoverage,
  detectLang,
  isLocationExplicitlyForeign,
  mergeLocaleTextMap,
  captureLostSlugs,
} from './lib/dedicated-crawler-common.mjs';
import {
  parseRittmeyerListingsPage,
  parseRittmeyerJobDetailWithUrl,
  isRittmeyerTicinoListing,
  buildRittmeyerLocalizedContent,
  buildRittmeyerOnlyfyPrintUrl,
  parseRittmeyerOnlyfyPrintAd,
  RITTMEYER_LEGACY_PLACEHOLDER_TITLES,
  RITTMEYER_LEGACY_SYNTHETIC_HEADINGS,
} from './lib/rittmeyer-job-parser.mjs';
import {
  isExplicitlyForeign,
  resolveSourceBackedSwissGeography,
  sourceBackedSwissGeographyFields,
} from './lib/prospector/location-evidence.mjs';
import { inferAnyCanton } from './lib/target-swiss-locations.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
import { evaluateAuthoritativeSnapshot, exitCrawlerOnError, fetchHtml } from './lib/crawler-template.mjs';
import { onlyfyFullAdUrl, extractOnlyfyJobAdText, isOnlyfyJobAdText } from './lib/onlyfy-listing-common.mjs';
import { extractPdfJobContentFromUrl } from './lib/pdf-job-content.mjs';
import { writeJsonAtomic as writeJson } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ADAPTER_PATH = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters', 'rittmeyer-ag.json');

const COMPANY_KEY = 'rittmeyer-ag';
// This script never calls runDedicatedBaseCrawler (it owns its own
// fetch+merge cycle end-to-end), but it still runs as one of ~25 sibling
// background:true steps in the same CI job, all racing to read-merge-write
// the same shared, gitignored, CI-absent data/jobs.json — the same clobber
// bug class confirmed by #3769/#3770. Scope this script's own read/write
// target to a private per-company scratch path so it can no longer race
// with siblings.
const DATA_JOBS = crawlerScratchPathFor(COMPANY_KEY);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const COMPANY_NAME = 'Rittmeyer AG';
const ONLYFY_HOST = 'brugg.onlyfy.jobs';
const COMPANY_HOST = ONLYFY_HOST;
const COMPANY_DOMAIN = 'rittmeyer.com';
// The public Rittmeyer careers site now answers 401 from crawler egress. The
// employer's own Onlyfy board is the same public vacancy source and keeps the
// role details available without an authenticated session.
const CAREERS_URL = 'https://brugg.onlyfy.jobs/en/';
const DETAIL_BASE = 'https://brugg.onlyfy.jobs/';
const LEGACY_CAREERS_URL = 'https://karriere.rittmeyer.com/offene-stellen/';
const LEGACY_DETAIL_BASE = 'https://karriere.rittmeyer.com/';
const LOCALES = ['it', 'en', 'de', 'fr'];
const ONLYFY_LISTING_MAX_PAGES = 50;

// Rittmeyer publishes jobs across multiple Swiss sites; address attribution
// must follow the `Schweiz` field extracted from the detail page, not the HQ
// default that applyCompanyDefaults would otherwise inject (Baar ZG 6340).
// `aliases` matches the strings the source actually emits (e.g. "Tessin" DE).
export const RITTMEYER_SITES = [
  {
    key: 'viamala',
    aliases: ['viamala'],
    location: 'Viamala', addressLocality: 'Viamala',
    canton: 'GR', addressRegion: 'GR', addressCountry: 'CH',
    postalCode: '', streetAddress: '',
  },
  {
    key: 'camorino',
    aliases: ['camorino', 'tessin', 'ticino'],
    location: 'Camorino', addressLocality: 'Camorino',
    canton: 'TI', addressRegion: 'TI', addressCountry: 'CH',
    postalCode: '6528', streetAddress: 'Via Sottomontagna 9',
  },
  {
    key: 'romanshorn',
    aliases: ['romanshorn'],
    location: 'Romanshorn', addressLocality: 'Romanshorn',
    canton: 'TG', addressRegion: 'TG', addressCountry: 'CH',
    postalCode: '8590', streetAddress: 'Romanshorn',
  },
  {
    key: 'baar',
    aliases: ['baar', 'zug', 'zugo'],
    location: 'Baar', addressLocality: 'Baar',
    canton: 'ZG', addressRegion: 'ZG', addressCountry: 'CH',
    postalCode: '6340', streetAddress: 'Inwilerriedstrasse 57',
  },
];

/**
 * A posting can attest a workplace in its own structured address or by naming
 * a known site. An unresolved or foreign workplace must never inherit the HQ.
 */
export function resolveRittmeyerSiteAddress(rawLocation = '', workplace = {}) {
  const locality = String(rawLocation || '').trim();
  if (isExplicitlyForeign(locality, workplace.addressCountry)) return null;
  const text = locality.toLowerCase();
  const knownSite = RITTMEYER_SITES.find((site) => site.aliases.includes(text));
  const hasStructuredWorkplace = Object.values(workplace).some(Boolean);
  if (knownSite && !hasStructuredWorkplace) return knownSite;
  const evidence = { ...workplace, location: locality };
  const resolved = resolveSourceBackedSwissGeography(evidence);
  const fields = resolved && sourceBackedSwissGeographyFields(evidence, resolved);
  if (fields) {
    const matchingSite = knownSite?.addressLocality === fields.addressLocality
      && knownSite?.canton === fields.canton ? knownSite : null;
    return {
      ...(matchingSite || {}),
      ...fields,
      postalCode: fields.postalCode || matchingSite?.postalCode || '',
      streetAddress: fields.streetAddress || matchingSite?.streetAddress || '',
    };
  }
  return null;
}

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeKey(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function fetchText(url, timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000) {
  return fetchHtml(url, {
    timeoutMs,
    headers: {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'de-CH,de;q=0.9,it;q=0.8,en;q=0.7',
    },
  });
}

export function buildRittmeyerOnlyfyListingPageUrl(sourceUrl, page) {
  const pageNumber = Number(page);
  if (!Number.isInteger(pageNumber) || pageNumber < 1) {
    throw new Error(`Rittmeyer: invalid Onlyfy listing page ${page}`);
  }
  const url = new URL(sourceUrl);
  if (url.hostname.toLowerCase() !== ONLYFY_HOST) {
    throw new Error(`Rittmeyer: Onlyfy pagination requested for untrusted host ${url.hostname}`);
  }
  if (pageNumber === 1) return url.toString();
  url.searchParams.set('page', String(pageNumber));
  return url.toString();
}

export function mergeRittmeyerListingPages(pages, expectedCount = null) {
  if (!Array.isArray(pages) || pages.length === 0) {
    throw new Error('Rittmeyer: no listing pages were read');
  }
  if (expectedCount != null && (!Number.isInteger(expectedCount) || expectedCount < 0)) {
    throw new Error(`Rittmeyer: invalid advertised listing count ${expectedCount}`);
  }

  const byHref = new Map();
  let advertisedCount = expectedCount;
  let skippedMalformedRows = 0;
  let listingMarkupSeen = true;
  let listingEmptyStateObserved = false;
  for (const page of pages) {
    if (!Array.isArray(page)) {
      throw new Error('Rittmeyer: listing page parser returned a non-array result');
    }
    if (page.rittmeyerListingCountConflict === true) {
      throw new Error('Rittmeyer: listing page exposed conflicting usable advertised counts');
    }
    const pageAdvertisedCount = page.rittmeyerListingAdvertisedCount;
    if (pageAdvertisedCount != null) {
      if (advertisedCount == null) advertisedCount = pageAdvertisedCount;
      if (advertisedCount !== pageAdvertisedCount) {
        throw new Error('Rittmeyer: advertised listing count changed while paging');
      }
    }
    skippedMalformedRows += page.rittmeyerListingSkippedMalformedRows || 0;
    listingMarkupSeen = listingMarkupSeen && page.rittmeyerListingMarkupSeen === true;
    listingEmptyStateObserved = listingEmptyStateObserved || page.rittmeyerListingEmptyStateObserved === true;
    for (const row of page) {
      const href = String(row?.href || '').trim();
      if (!href) throw new Error('Rittmeyer: listing row has no detail URL');
      if (byHref.has(href)) {
        throw new Error(`Rittmeyer: duplicate listing row while paging (${href})`);
      }
      byHref.set(href, row);
    }
  }

  const rows = [...byHref.values()];
  if (advertisedCount != null && rows.length !== advertisedCount) {
    throw new Error(`Rittmeyer: paginated listing count ${rows.length} does not match advertised ${advertisedCount}`);
  }
  Object.defineProperties(rows, {
    rittmeyerListingMarkupSeen: { value: listingMarkupSeen, enumerable: false },
    rittmeyerListingRecordCount: { value: rows.length, enumerable: false },
    rittmeyerListingAdvertisedCount: { value: advertisedCount, enumerable: false },
    rittmeyerListingSkippedMalformedRows: { value: skippedMalformedRows, enumerable: false },
    rittmeyerListingEmptyStateObserved: { value: listingEmptyStateObserved, enumerable: false },
  });
  return rows;
}

export async function fetchRittmeyerOnlyfyListingSource(source, fetchPage = fetchText) {
  const firstUrl = buildRittmeyerOnlyfyListingPageUrl(source.url, 1);
  const firstPage = parseRittmeyerListingsPage(await fetchPage(firstUrl));
  if (firstPage.rittmeyerListingCountConflict === true) {
    throw new Error('Rittmeyer: first listing page exposed conflicting usable advertised counts');
  }
  const advertisedCount = firstPage.rittmeyerListingAdvertisedCount;
  if (advertisedCount == null && firstPage.rittmeyerListingAdvertisedCountStale !== true) {
    return mergeRittmeyerListingPages([firstPage]);
  }
  if (advertisedCount == null) {
    const firstPageSize = firstPage.length;
    if (firstPageSize === 0) {
      throw new Error('Rittmeyer: stale listing count accompanied an empty first page');
    }
    const pages = [firstPage];
    for (let pageNumber = 2; pageNumber <= ONLYFY_LISTING_MAX_PAGES; pageNumber += 1) {
      const pageUrl = buildRittmeyerOnlyfyListingPageUrl(source.url, pageNumber);
      const pageRows = parseRittmeyerListingsPage(await fetchPage(pageUrl));
      if (pageRows.rittmeyerListingCountConflict === true) {
        throw new Error(`Rittmeyer: Onlyfy listing page ${pageNumber} exposed conflicting usable advertised counts`);
      }
      if (pageRows.length < firstPageSize && pageRows.rittmeyerListingSkippedMalformedRows > 0) {
        throw new Error(`Rittmeyer: Onlyfy listing page ${pageNumber} was short after skipping malformed rows`);
      }
      if (pageRows.length === 0) {
        if (pageRows.rittmeyerListingEmptyStateObserved !== true) {
          throw new Error(`Rittmeyer: Onlyfy listing page ${pageNumber} was empty without an authoritative empty state`);
        }
        return mergeRittmeyerListingPages(pages);
      }
      pages.push(pageRows);
      if (pageRows.length < firstPageSize) {
        return mergeRittmeyerListingPages(pages);
      }
    }
    throw new Error(`Rittmeyer: stale-count listing reached the ${ONLYFY_LISTING_MAX_PAGES}-page safety cap without a terminal page`);
  }
  if (firstPage.length > advertisedCount) {
    throw new Error(`Rittmeyer: first listing page has ${firstPage.length} rows, advertised ${advertisedCount}`);
  }
  if (firstPage.length === advertisedCount) {
    return mergeRittmeyerListingPages([firstPage], advertisedCount);
  }
  if (firstPage.length === 0) {
    throw new Error(`Rittmeyer: first listing page is empty but advertises ${advertisedCount} jobs`);
  }

  const pageSize = firstPage.length;
  const pageCount = Math.ceil(advertisedCount / pageSize);
  if (pageCount > ONLYFY_LISTING_MAX_PAGES) {
    throw new Error(`Rittmeyer: advertised listing requires ${pageCount} pages (maximum ${ONLYFY_LISTING_MAX_PAGES})`);
  }

  const pages = [firstPage];
  for (let pageNumber = 2; pageNumber <= pageCount; pageNumber += 1) {
    const pageUrl = buildRittmeyerOnlyfyListingPageUrl(source.url, pageNumber);
    const pageRows = parseRittmeyerListingsPage(await fetchPage(pageUrl));
    if (pageRows.rittmeyerListingCountConflict === true) {
      throw new Error(`Rittmeyer: Onlyfy listing page ${pageNumber} exposed conflicting usable advertised counts`);
    }
    if (pageRows.length === 0) {
      throw new Error(`Rittmeyer: Onlyfy listing page ${pageNumber} was empty before reaching ${advertisedCount} jobs`);
    }
    pages.push(pageRows);
  }
  return mergeRittmeyerListingPages(pages, advertisedCount);
}

function absoluteUrl(raw = '', base = DETAIL_BASE) {
  if (!raw) return '';
  const resolved = new URL(raw, base);
  if (resolved.hostname.toLowerCase() === ONLYFY_HOST && !resolved.pathname.endsWith('/')) {
    resolved.pathname += '/';
  }
  return resolved.toString();
}

function isTargetJob(job = {}) {
  const key = normalizeKey(job.companyKey || job.company || '');
  const company = normalize(job.company || '');
  const url = String(job.url || '').toLowerCase();
  return key === COMPANY_KEY || company.includes('rittmeyer')
    || url.includes('karriere.rittmeyer.com/offene-stellen/')
    || url.includes('brugg.onlyfy.jobs/');
}

function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === ONLYFY_HOST || host === 'karriere.rittmeyer.com' || host.endsWith('.rittmeyer.com') || host === 'rittmeyer.com';
  } catch {
    return false;
  }
}

async function fetchListings() {
  console.log('🔍 Fetching Rittmeyer jobs from the public employer board...');
  const sources = [
    { url: CAREERS_URL, detailBase: DETAIL_BASE, label: 'Onlyfy employer board', onlyfy: true },
    { url: LEGACY_CAREERS_URL, detailBase: LEGACY_DETAIL_BASE, label: 'Rittmeyer careers page' },
  ];
  let lastError;
  let sourceRows;
  let sourceLabel;
  for (const source of sources) {
    try {
      const parsedRows = source.onlyfy
        ? await fetchRittmeyerOnlyfyListingSource(source)
        : parseRittmeyerListingsPage(await fetchText(source.url));
      for (const row of parsedRows) row.sourceBase = source.detailBase;
      const sourceReadComplete = Boolean(
        parsedRows.rittmeyerListingSkippedMalformedRows === 0
        && (parsedRows.length > 0 ? parsedRows.rittmeyerListingMarkupSeen : parsedRows.rittmeyerListingEmptyStateObserved)
        && (parsedRows.rittmeyerListingAdvertisedCount == null
          || parsedRows.length === parsedRows.rittmeyerListingAdvertisedCount),
      );
      if (!sourceReadComplete) {
        throw new Error(`Rittmeyer: ${source.label} listing markup was not read completely`);
      }
      sourceRows = parsedRows;
      sourceLabel = source.label;
      break;
    } catch (err) {
      lastError = err;
      console.warn(`⚠️  ${source.label} unavailable: ${err?.message || err}`);
    }
  }
  if (!sourceRows) throw lastError || new Error('Rittmeyer: no public listing source available');
  console.log(`  Source: ${sourceLabel}`);
  const rows = sourceRows.filter(isRittmeyerTicinoListing);
  const unrecognizedLocations = sourceRows.filter((row) => !isRecognizedRittmeyerSourceLocation(row));
  console.log(`📋 Matching Ticino listing rows: ${rows.length}`);
  for (const row of rows) {
    console.log(`  📄 ${row.title}`);
  }
  if (rows.length === 0) {
    console.log('ℹ️  Nessun annuncio trovato per Rittmeyer — non è un errore, il crawler prosegue.');
  }
  Object.defineProperties(rows, {
    rittmeyerSourceRows: { value: sourceRows, enumerable: false },
    rittmeyerSourceReadComplete: { value: true, enumerable: false },
    rittmeyerSourceTerminationProven: { value: true, enumerable: false },
    rittmeyerSourceTargetCount: { value: rows.length, enumerable: false },
    rittmeyerSourceUnrecognizedLocationCount: { value: unrecognizedLocations.length, enumerable: false },
  });
  return rows;
}

function isRecognizedRittmeyerSourceLocation(listing = {}) {
  const value = [listing.href, listing.title, listing.snippet].filter(Boolean).join(' ');
  return Boolean(inferAnyCanton(value) || isLocationExplicitlyForeign(value));
}

function copyRittmeyerSourceEvidence(jobs, source) {
  Object.defineProperties(jobs, {
    rittmeyerSourceRows: { value: source.rittmeyerSourceRows, enumerable: false },
    rittmeyerSourceReadComplete: { value: source.rittmeyerSourceReadComplete === true, enumerable: false },
    rittmeyerSourceTerminationProven: { value: source.rittmeyerSourceTerminationProven === true, enumerable: false },
    rittmeyerSourceTargetCount: { value: source.rittmeyerSourceTargetCount, enumerable: false },
    rittmeyerSourceUnrecognizedLocationCount: { value: source.rittmeyerSourceUnrecognizedLocationCount, enumerable: false },
  });
  return jobs;
}

function assertCompleteRittmeyerSnapshot(jobs = []) {
  if (!Array.isArray(jobs) || jobs.rittmeyerSourceReadComplete !== true || jobs.rittmeyerSourceTerminationProven !== true) {
    throw new Error('Rittmeyer: source listing snapshot was not read completely');
  }
  const rows = jobs.rittmeyerSourceRows;
  if (!Array.isArray(rows) || rows.filter(isRittmeyerTicinoListing).length !== jobs.rittmeyerSourceTargetCount) {
    throw new Error('Rittmeyer: source listing snapshot evidence is inconsistent');
  }
  const unrecognized = rows.filter((row) => !isRecognizedRittmeyerSourceLocation(row));
  if (unrecognized.length > 0) {
    throw new Error(`Rittmeyer: ${unrecognized.length} source listing location(s) were not classifiable`);
  }
  if (jobs.rittmeyerSourceTargetCount !== 0 || jobs.length !== 0) {
    throw new Error('Rittmeyer: empty authority requested for a non-empty filtered result');
  }
  return true;
}

function inferCategory(detail = {}) {
  const haystack = normalize([detail.title, detail.area, detail.summary].filter(Boolean).join(' '));
  if (haystack.includes('sales')) return 'sales';
  if (haystack.includes('engineer')) return 'engineering';
  return 'other';
}

export async function buildRittmeyerJob(listing) {
  const detailUrl = absoluteUrl(listing.href, listing.sourceBase || DETAIL_BASE);
  const shellHtml = await fetchText(detailUrl);
  const shellDetail = parseRittmeyerJobDetailWithUrl(shellHtml, detailUrl);
  if (isExplicitlyForeign(shellDetail.location, shellDetail.workplace.addressCountry)) return null;
  const fullAdUrl = onlyfyFullAdUrl(detailUrl);
  let detail = shellDetail;
  let fullAdError;
  if (fullAdUrl) {
    try {
      const fullAdHtml = await fetchText(fullAdUrl);
      const fullAdText = extractOnlyfyJobAdText(fullAdHtml);
      if (!isOnlyfyJobAdText(fullAdText)) {
        throw new Error('full ad response did not contain a complete job body');
      }
      const fullAdDetail = parseRittmeyerJobDetailWithUrl(fullAdHtml, detailUrl);
      detail = {
        ...fullAdDetail,
        ...Object.fromEntries(Object.entries(shellDetail).filter(([, value]) => value)),
        summary: fullAdText,
        workplace: Object.values(shellDetail.workplace).some(Boolean)
          ? shellDetail.workplace : fullAdDetail.workplace,
      };
    } catch (err) {
      fullAdError = err;
    }
  }
  if (!isOnlyfyJobAdText(detail.summary)) {
    const printAdUrl = buildRittmeyerOnlyfyPrintUrl(detailUrl);
    if (!printAdUrl) {
      throw new Error(`Rittmeyer: Onlyfy detail body unavailable for ${detailUrl}: ${fullAdError?.message || 'no trusted print source'}`);
    }
    const printAd = await extractPdfJobContentFromUrl(printAdUrl);
    const printDetail = parseRittmeyerOnlyfyPrintAd(printAd?.text || '', listing);
    if (!isOnlyfyJobAdText(printDetail.summary)) {
      const printError = printAd?.error || 'print PDF did not contain a complete job body';
      throw new Error(`Rittmeyer: Onlyfy detail body unavailable for ${detailUrl}: ${fullAdError?.message || 'HTML ad unavailable'}; ${printError}`);
    }
    detail = {
      ...shellDetail,
      ...printDetail,
      title: printDetail.title || shellDetail.title || listing.title,
      location: shellDetail.location || printDetail.location || listing.location || '',
      workload: printDetail.workload || shellDetail.workload || '',
      applyUrl: shellDetail.applyUrl || '',
    };
  }
  const declaredLocation = detail.location || listing.location || '';
  if (isExplicitlyForeign(declaredLocation, detail.workplace.addressCountry)) return null;
  const site = resolveRittmeyerSiteAddress(declaredLocation, detail.workplace);
  if (!site) throw new Error(`Rittmeyer: no verified workplace for ${detailUrl}`);
  detail.location = site.location;
  // Postings are German, French or Italian; the source slot must carry the
  // posting's own language so the translation step fills the other three.
  const sourceLang = detectLang(
    [detail.summary, ...detail.responsibilities, ...detail.requirements].filter(Boolean).join(' '),
    'it',
  );
  const localized = buildRittmeyerLocalizedContent(detail, sourceLang);
  const workload = detail.workload || String(listing.snippet || listing.title || '').match(/\b\d{2,3}\s*[-–]\s*\d{2,3}\s*%(?=\s|$)/)?.[0] || '';
  return {
    title: detail.title,
    slug: localized.slugByLocale[sourceLang],
    url: detailUrl,
    applyUrl: detail.applyUrl,
    company: COMPANY_NAME,
    companyKey: COMPANY_KEY,
    companyDomain: COMPANY_DOMAIN,
    location: site.location,
    addressLocality: site.addressLocality,
    addressRegion: site.addressRegion,
    addressCountry: site.addressCountry,
    postalCode: site.postalCode,
    streetAddress: site.streetAddress,
    canton: site.canton,
    country: 'CH',
    category: inferCategory(detail),
    sector: 'Energia',
    source: 'rittmeyer-dedicated-crawler',
    sourceLang,
    ...sourcePostingDateFields(detail.datePosted || ''),
    crawledAt: new Date().toISOString(),
    employmentType: workload && workload.includes('80') ? 'full-time' : detail.employmentType || 'other',
    contractType: workload && workload.includes('80') ? 'full-time' : detail.employmentType || 'other',
    validThrough: '',
    description: localized.descriptionByLocale[sourceLang],
    titleByLocale: localized.titleByLocale,
    descriptionByLocale: localized.descriptionByLocale,
    slugByLocale: localized.slugByLocale,
  };
}

/**
 * Undo what the old locale builder left in stored jobs: the three placeholder
 * titles it stamped on every posting, and non-source description slots that
 * are either the source text under translated headings rather than a
 * translation (a slot whose detected language is not its own locale) or that
 * builder's output/translation carrying its invented headings and application
 * line. They are dropped so the translation step refills them from the
 * current source text; a translation of the current text is kept.
 */
const LEGACY_HEADING_RE = new RegExp(
  `^## (?:${RITTMEYER_LEGACY_SYNTHETIC_HEADINGS.map((h) => h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\s*$`,
  'mi',
);

export function scrubRittmeyerLegacyLocaleCopies(job = {}) {
  const placeholders = new Set(RITTMEYER_LEGACY_PLACEHOLDER_TITLES);
  const titleByLocale = { ...(job.titleByLocale || {}) };
  const sourceTitle = String(titleByLocale[job.sourceLang] || job.title || '').trim();
  let removed = 0;
  for (const [locale, value] of Object.entries(titleByLocale)) {
    const text = String(value || '').trim();
    if (placeholders.has(text) && text !== String(job.title || '').trim()) {
      delete titleByLocale[locale];
      removed += 1;
      continue;
    }
    // The old builder also copied the SOURCE title into every locale
    // ("Titel Deutsch" in `it`): an untranslated copy keeps the translation
    // step from ever filling that slot (review #10333).
    if (job.sourceLang && locale !== job.sourceLang && sourceTitle && text === sourceTitle) {
      delete titleByLocale[locale];
      removed += 1;
    }
  }
  const descriptionByLocale = { ...(job.descriptionByLocale || {}) };
  for (const [locale, value] of Object.entries(descriptionByLocale)) {
    if (locale === job.sourceLang || !value) continue;
    if (detectLang(String(value), locale) !== locale || LEGACY_HEADING_RE.test(String(value))) {
      delete descriptionByLocale[locale];
      removed += 1;
    }
  }
  return {
    ...job,
    titleByLocale,
    descriptionByLocale,
    ...(removed > 0 ? { needsRetranslation: true } : {}),
  };
}

export function jobMatchKey(job = {}) {
  // The legacy careers URL and the Onlyfy board assign unrelated vendor IDs
  // to the same vacancy. Prefer the source-independent role/location identity
  // so a source migration keeps previousSlugs and locale continuity.
  const titleLocationKey = `title:${normalizeKey(job.title)}|location:${normalizeKey(job.location)}`;
  if (titleLocationKey !== 'title:|location:') return titleLocationKey;

  const stableUrlKey = extractStableJobId(job.url);
  if (stableUrlKey && !stableUrlKey.startsWith('url:')) return stableUrlKey;
  const stableApplyKey = extractStableJobId(job.applyUrl);
  if (stableApplyKey && !stableApplyKey.startsWith('url:')) return stableApplyKey;
  return String(job.slug || '').trim().toLowerCase();
}

function mergeJobs(discoveredJobs) {
  const existing = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS);
  const nonTargetJobs = existing.filter((job) => !isTargetJob(job));
  const targetExisting = existing.filter(isTargetJob);
  const beforeSnapshot = snapshotJobSlugs(targetExisting);
  const existingByKey = new Map(targetExisting.map((job) => [jobMatchKey(job), job]));
  const existingByUrl = new Map(targetExisting.filter((job) => job.url)
    .map((job) => [extractStableJobId(job.url), job]));

  let added = 0;
  let updated = 0;
  const mergedTarget = discoveredJobs.map((job) => {
    const prev = existingByUrl.get(extractStableJobId(job.url)) || existingByKey.get(jobMatchKey(job));
    if (!prev) {
      added += 1;
      return job;
    }
    updated += 1;
    const merged = {
      ...prev,
      ...job,
      ...mergeSourcePostingDates(prev, job),
      titleByLocale: mergeLocaleTextMap(prev.titleByLocale, job.titleByLocale, 3),
      descriptionByLocale: mergeLocaleTextMap(prev.descriptionByLocale, job.descriptionByLocale, 30, job.sourceLang),
      slugByLocale: mergeLocaleTextMap(prev.slugByLocale, job.slugByLocale, 3),
    };
    captureLostSlugs(merged, prev.slugByLocale, prev.slug, 20);
    return scrubRittmeyerLegacyLocaleCopies(merged);
  });

  const allJobs = [...nonTargetJobs, ...mergedTarget];
  writeJson(DATA_JOBS, allJobs);
  writeJson(PUBLIC_JOBS, allJobs);

  const afterSnapshot = snapshotJobSlugs(mergedTarget);
  const diff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(diff, 'Rittmeyer AG');
  writeCrawlChangeSummaryToGH(diff, 'Rittmeyer AG');
  writeJobsSummary(mergedTarget, 'Rittmeyer AG');
  printPublishedJobUrls(mergedTarget, 'Rittmeyer AG');
  return { total: mergedTarget.length, added, updated, diff };
}

function updateAdapterConfig(jobs) {
  const seedMetaByUrl = {};
  for (const job of jobs) {
    seedMetaByUrl[job.url] = {
      location: job.location,
      canton: job.canton,
      company: COMPANY_NAME,
      ...sourcePostingDateFields(job.postingDateSource === 'reported' ? (job.postedDate || job.datePosted) : ''),
    };
  }
  writeJson(ADAPTER_PATH, {
    companyKey: COMPANY_KEY,
    companyName: COMPANY_NAME,
    companyHost: COMPANY_HOST,
    enabled: true,
    priority: 14,
    crawlerModes: ['html'],
    seedUrls: [CAREERS_URL, LEGACY_CAREERS_URL],
    notes: 'Dedicated Rittmeyer crawler reads the public employer Onlyfy board (with the legacy careers page as fallback) and keeps the Ticino vacancy exposed on the filtered public listing.',
    updatedAt: new Date().toISOString(),
    seedMetaByUrl,
  });
}

function validateLocales(authoritativeEmptySnapshot = false) {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_RITTMEYER_STRICT',
    label: 'Rittmeyer AG',
    dataJobsPath: DATA_JOBS,
    isTargetJob,
    locales: LOCALES,
    isTrustedDomain,
    untrustedDomainReason: 'url_not_rittmeyer_domain',
    failWhenNoJobs: !authoritativeEmptySnapshot,
    noJobsMessage: 'No Rittmeyer jobs found after dedicated crawl.',
    detectSourceLang: (text) => detectLang(text, 'it'),
  });
}

async function main() {
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(COMPANY_KEY, 'Rittmeyer AG');
  console.log('═══════════════════════════════════════════════');
  console.log('  Rittmeyer AG — Dedicated Crawler');
  console.log('═══════════════════════════════════════════════');
  console.log(`  Careers page: ${CAREERS_URL}\n`);

  const listings = await fetchListings();
  const jobs = [];
  for (const listing of listings) {
    const job = await buildRittmeyerJob(listing);
    if (job) jobs.push(job);
  }
  copyRittmeyerSourceEvidence(jobs, listings);
  const {
    authoritativeEmptySnapshot,
    authoritativeSnapshotVerified,
  } = evaluateAuthoritativeSnapshot(jobs, {
    validateAuthoritativeSnapshot: assertCompleteRittmeyerSnapshot,
    allowAuthoritativeEmptySnapshot: true,
    authoritativeSnapshotScope: 'empty-only',
    companyLabel: COMPANY_NAME,
  });
  const { total, diff} = mergeJobs(jobs);
  updateAdapterConfig(jobs);

  console.log('\n🌐 Running locale fill for Rittmeyer jobs...');
  await translateMissingJobLocales({
    dataJobsPath: DATA_JOBS,
    isTargetJob,
  });

  validateLocales(authoritativeEmptySnapshot);
  console.log(`\n✅ Rittmeyer crawler complete (${total} jobs).`);

  // Write per-crawler slice and reassemble global dataset
  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isTargetJob) : [];
  await writeJobsCrawlerSliceVerified(COMPANY_KEY, _sliceJobs, {
    isTargetJob,
    skipShrinkGuard: authoritativeEmptySnapshot && authoritativeSnapshotVerified,
  });
  writeSummaryCrawlerSlice({
    key: COMPANY_KEY,
    label: 'Rittmeyer AG',
    generatedAt: new Date().toISOString(),
    total: _sliceJobs.length,
    authoritativeEmptySnapshot,
    authoritativeSnapshotVerified,
    newCount: diff.newJobs.length,
    updatedCount: diff.updatedJobs.length,
    removedCount: diff.removedJobs.length,
    unchangedCount: diff.unchangedCount,
    durationMs: _durationMs,
    avgDurationMs: _durationMs,
    durationHistory: [_durationMs],
    newJobs: diff.newJobs.slice(0, 30),
    updatedJobs: diff.updatedJobs.slice(0, 30),
    removedJobs: diff.removedJobs.slice(0, 30),
    unchangedJobs: (diff.unchangedJobs || []).slice(0, 30),
  });
  await assembleJobsDataset();
}

// Importable by tests (scrubRittmeyerLegacyLocaleCopies) without running the
// crawl or writing the slice.
if (isInvokedDirectly(import.meta.url)) {
  main().catch((err) => exitCrawlerOnError(err, 'Rittmeyer'));
}
