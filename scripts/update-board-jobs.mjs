#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
import { normalizeSourceExpiryDate } from './lib/source-expiry-date.mjs';
import { sourcePostingDateFields, mergeSourcePostingDates } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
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
import { dropStaleLocaleDescriptions } from './lib/source-locale-slots.mjs';
import { JSDOM } from 'jsdom';
import { extractStableJobId } from './lib/job-match-key.mjs';
import {
  parseBoardListings,
  isBoardTargetLocation,
  inferBoardCanton,
  parseBoardJobDetail,
  inferBoardCategory,
  buildBoardLocalizedContent,
  hasBoardShortListingPageProof,
} from './lib/board-job-parser.mjs';
import { evaluateAuthoritativeSnapshot, exitCrawlerOnError, fetchHtml } from './lib/crawler-template.mjs';
import { hasAuthoritativeListingPageEvidence } from './lib/job-listing-evidence.mjs';
import { createVacancyLocationBatch } from './lib/vacancy-canton.mjs';
import { inferAnyCanton } from './lib/target-swiss-locations.mjs';
import { writeJsonAtomic as writeJson } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { createListingPaginationIntegrity } from './lib/listing-pagination-integrity.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const COMPANY_KEY = 'board-international';
// Per-crawler-scoped scratch path so sibling background-step crawlers in the
// same CI job never clobber each other by racing to merge into the shared,
// gitignored data/jobs.json (bug class of #3775/#3768, ref #3769/#3770).
const DATA_JOBS = crawlerScratchPathFor(COMPANY_KEY);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const ADAPTER_PATH = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters', 'board-international.json');
const COMPANY_NAME = 'Board International';
const COMPANY_HOST = 'www.board.com';
const COMPANY_DOMAIN = 'board.com';
const CAREERS_URL = 'https://boardinternationalsa.applytojob.com/apply';
const LOCALES = ['it', 'en', 'de', 'fr'];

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

function toIsoDate(value = '') {
  return sourcePostingDateFields(value).postedDate;
}

async function fetchText(url, timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000) {
  return fetchHtml(url, {
    timeoutMs,
    headers: {
      Accept: 'text/html,application/xhtml+xml',
      'User-Agent': 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)',
    },
  });
}

function isTargetJob(job = {}) {
  const key = normalizeKey(job.companyKey || job.company || '');
  const company = normalize(job.company || '');
  const url = String(job.url || '').toLowerCase();
  const applyUrl = String(job.applyUrl || '').toLowerCase();
  return key === COMPANY_KEY
    || company.includes('board international')
    || url.includes('boardinternationalsa.applytojob.com/apply/')
    || applyUrl.includes('boardinternationalsa.applytojob.com/apply/');
}

function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'www.board.com' || host === 'board.com' || host.endsWith('.applytojob.com');
  } catch {
    return false;
  }
}

function extractNextPageUrl(html, currentUrl) {
  const document = new JSDOM(html).window.document;
  // Look for "Next »" pagination link
  for (const a of document.querySelectorAll('a')) {
    const text = (a.textContent || '').trim();
    if (/next|»|›|successiv/i.test(text)) {
      const href = a.getAttribute('href');
      if (href) return new URL(href, currentUrl).href;
    }
  }
  return null;
}

function hasBoardTerminalPageEvidence(discovered, paginationIntegrityProven) {
  const explicitEmpty = discovered.boardListingEmptyStateObserved === true;
  const shortPage = discovered.boardListingMarkupSeen === true
    && hasBoardShortListingPageProof(discovered.boardListingSourceRowCount);
  return hasAuthoritativeListingPageEvidence({
    isTerminalPage: shortPage,
    paginationIntegrityProven,
    listingMarkupSeen: shortPage,
    listingRowsSeen: discovered.length > 0,
    emptyStateObserved: shortPage && explicitEmpty,
  });
}

async function fetchBoardListings() {
  console.log('🔍 Fetching Board jobs from careers page...');
  const MAX_PAGES = 100000; // uncapped — loop breaks when there is no next page URL
  const allDiscovered = [];
  const seenPageUrls = new Set(); // cycle guard: a ciclic paginator (A→B→A) would otherwise spin to MAX_PAGES
  let skippedMalformedRows = 0;
  let terminalPageEvidenceProven = false;
  let terminationProven = false;
  let pageUrl = CAREERS_URL;
  let page = 1;
  const paginationIntegrity = createListingPaginationIntegrity({
    getRowKey: (row) => row?.href && new URL(row.href, CAREERS_URL).href,
  });

  while (pageUrl && page <= MAX_PAGES) {
    if (seenPageUrls.has(pageUrl)) {
      throw new Error(
        `⚠️ Board pagination cycle detected at ${pageUrl}; refusing to publish an incomplete source snapshot.`,
      );
    }
    seenPageUrls.add(pageUrl);
    console.log(`📄 Fetching page ${page}: ${pageUrl}`);
    const html = await fetchText(pageUrl);
    const discovered = parseBoardListings(html);
    skippedMalformedRows += Number(discovered.boardListingSkippedMalformedRows || 0);
    console.log(`  → Found ${discovered.length} listings on page ${page}`);
    const pageIntegrity = paginationIntegrity.observe(discovered);
    if (!pageIntegrity.accepted) {
      throw new Error(
        `⚠️ Board pagination integrity failed on page ${page} (${pageIntegrity.reason}); `
        + 'refusing to publish an incomplete source snapshot.',
      );
    }
    allDiscovered.push(...discovered);

    // Check for next page
    const nextUrl = extractNextPageUrl(html, pageUrl);
    if (!nextUrl) {
      terminalPageEvidenceProven = hasBoardTerminalPageEvidence(discovered, paginationIntegrity.proven);
      terminationProven = terminalPageEvidenceProven;
      break;
    }
    if (!seenPageUrls.has(nextUrl)) {
      pageUrl = nextUrl;
      page++;
    } else {
      // A cyclic paginator is not evidence that the entire source was read.
      throw new Error(
        `⚠️ Board pagination cycle detected at ${nextUrl}; refusing to publish an incomplete source snapshot.`,
      );
    }
  }

  const target = allDiscovered.filter((row) => isBoardTargetLocation(row.location));
  const unrecognizedLocations = allDiscovered.filter((row) => !isRecognizedBoardSourceLocation(row.location));
  const sourceReadComplete = Boolean(
    terminationProven
    && skippedMalformedRows === 0
    && paginationIntegrity.proven
    && terminalPageEvidenceProven,
  );
  console.log(`📋 Total listing rows (all pages): ${allDiscovered.length}`);
  console.log(`📋 Ticino/Grigioni rows: ${target.length}`);
  for (const row of target) {
    console.log(`  📄 ${row.title} (${row.location})`);
  }
  if (target.length === 0) {
    console.log('ℹ️  Nessun annuncio trovato per Board International — non è un errore, il crawler prosegue.');
  }
  Object.defineProperties(target, {
    boardSourceRows: { value: allDiscovered, enumerable: false },
    boardSourceReadComplete: { value: sourceReadComplete, enumerable: false },
    boardSourceTerminationProven: { value: terminationProven, enumerable: false },
    boardSourcePaginationIntegrityProven: { value: paginationIntegrity.proven, enumerable: false },
    boardSourceTargetCount: { value: target.length, enumerable: false },
    boardSourceUnrecognizedLocationCount: { value: unrecognizedLocations.length, enumerable: false },
  });
  return target;
}

function isRecognizedBoardSourceLocation(raw = '') {
  const value = String(raw || '').trim();
  return Boolean(value && (isLocationExplicitlyForeign(value) || inferAnyCanton(value)));
}

function copyBoardSourceEvidence(jobs, source) {
  Object.defineProperties(jobs, {
    boardSourceRows: { value: source.boardSourceRows, enumerable: false },
    boardSourceReadComplete: { value: source.boardSourceReadComplete === true, enumerable: false },
    boardSourceTerminationProven: { value: source.boardSourceTerminationProven === true, enumerable: false },
    boardSourcePaginationIntegrityProven: { value: source.boardSourcePaginationIntegrityProven === true, enumerable: false },
    boardSourceTargetCount: { value: source.boardSourceTargetCount, enumerable: false },
    boardSourceUnrecognizedLocationCount: { value: source.boardSourceUnrecognizedLocationCount, enumerable: false },
  });
  return jobs;
}

function assertCompleteBoardSnapshot(jobs = []) {
  if (
    !Array.isArray(jobs)
    || jobs.boardSourceReadComplete !== true
    || jobs.boardSourceTerminationProven !== true
    || jobs.boardSourcePaginationIntegrityProven !== true
  ) {
    throw new Error('Board: source listing snapshot was not read to a proven terminal page');
  }
  const rows = jobs.boardSourceRows;
  const actualTargetCount = Array.isArray(rows)
    ? rows.filter((row) => isBoardTargetLocation(row.location)).length
    : -1;
  if (!Array.isArray(rows) || actualTargetCount !== jobs.boardSourceTargetCount) {
    throw new Error('Board: source listing snapshot evidence is inconsistent');
  }
  const unrecognized = rows.filter((row) => !isRecognizedBoardSourceLocation(row.location));
  if (unrecognized.length > 0) {
    throw new Error(`Board: ${unrecognized.length} source listing location(s) were not classifiable`);
  }
  if (jobs.boardSourceTargetCount !== 0 || jobs.length !== 0) {
    throw new Error('Board: empty authority requested for a non-empty filtered result');
  }
  return true;
}

async function buildBoardJob(listing, locations) {
  const html = await fetchText(listing.href);
  const detail = parseBoardJobDetail(html);
  const location = detail.location || listing.location;
  const canton = locations.resolve(listing.href, () => inferBoardCanton(`${location} ${detail.region || ''}`, location));
  if (canton === undefined) return null;
  const localized = buildBoardLocalizedContent(detail, COMPANY_NAME);
  const sourceUrl = detail.canonicalUrl || listing.href;
  const title = detail.title || listing.title;

  return {
    title,
    slug:
      localized.slug ||
      normalizeKey(`${title} ${COMPANY_NAME} ${location}`),
    url: sourceUrl,
    applyUrl: sourceUrl,
    company: COMPANY_NAME,
    companyKey: COMPANY_KEY,
    companyDomain: COMPANY_DOMAIN,
    location,
    addressLocality: location,
    addressRegion: canton,
    addressCountry: 'CH',
    canton,
    country: 'CH',
    category: inferBoardCategory(title, detail),
    sector: 'Tecnologia & IT',
    source: 'board-dedicated-crawler',
    sourceLang: localized.sourceLang,
    ...sourcePostingDateFields(toIsoDate(detail.postedDate)),
    employmentType: normalize(detail.employmentType).replace(/_/g, '-') || 'full-time',
    contractType: normalize(detail.employmentType).includes('part') ? 'part-time' : 'full-time',
    validThrough: normalizeSourceExpiryDate(detail.validThrough),
    description: detail.description,
    titleByLocale: localized.titleByLocale,
    descriptionByLocale: localized.descriptionByLocale,
    slugByLocale: localized.slugByLocale,
  };
}

function jobMatchKey(job = {}) {
  return extractStableJobId(job.url) || String(job.slug || '').trim().toLowerCase();
}

function mergeJobs(discoveredJobs) {
  const existing = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS);
  const nonTargetJobs = existing.filter((job) => !isTargetJob(job));
  const targetExisting = existing.filter(isTargetJob);
  const beforeSnapshot = snapshotJobSlugs(targetExisting);
  const existingByKey = new Map(targetExisting.map((job) => [jobMatchKey(job), job]));

  let added = 0;
  let updated = 0;
  const mergedTarget = discoveredJobs.map((job) => {
    const prev = existingByKey.get(jobMatchKey(job));
    if (!prev) {
      added += 1;
      return job;
    }
    updated += 1;
    const merged = {
      ...prev,
      ...job,
      ...mergeSourcePostingDates(prev, job),
      // Fresh text wins in the SOURCE slot only; translations are kept.
      titleByLocale: mergeLocaleTextMap(prev.titleByLocale, job.titleByLocale, 3, job.sourceLang),
      descriptionByLocale: mergeLocaleTextMap(prev.descriptionByLocale, job.descriptionByLocale, 30, job.sourceLang),
      slugByLocale: mergeLocaleTextMap(prev.slugByLocale, job.slugByLocale, 3),
    };
    dropStaleLocaleDescriptions(merged);
    captureLostSlugs(merged, prev.slugByLocale, prev.slug, 20);
    return merged;
  });

  const allJobs = [...nonTargetJobs, ...mergedTarget];
  writeJson(DATA_JOBS, allJobs);
  writeJson(PUBLIC_JOBS, allJobs);

  const afterSnapshot = snapshotJobSlugs(mergedTarget);
  const diff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(diff, COMPANY_NAME);
  writeCrawlChangeSummaryToGH(diff, COMPANY_NAME);
  writeJobsSummary(mergedTarget, COMPANY_NAME);
  printPublishedJobUrls(mergedTarget, COMPANY_NAME);
  return { total: mergedTarget.length, added, updated, diff };
}

function updateAdapterConfig(jobs) {
  const seedMetaByUrl = {};
  for (const job of jobs) {
    seedMetaByUrl[job.url] = {
      location: job.location,
      canton: job.canton,
      company: COMPANY_NAME,
      ...mergeSourcePostingDates({}, job),
    };
  }
  writeJson(ADAPTER_PATH, {
    companyKey: COMPANY_KEY,
    companyName: COMPANY_NAME,
    companyHost: COMPANY_HOST,
    enabled: true,
    priority: 18,
    crawlerModes: ['html'],
    seedUrls: [CAREERS_URL],
    notes: 'Dedicated Board crawler parses the public jobs listing and applytojob detail pages, keeping only Ticino or Grigioni vacancies.',
    updatedAt: new Date().toISOString(),
    seedMetaByUrl,
  });
}

function validateLocales(authoritativeEmptySnapshot = false) {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_BOARD_STRICT',
    label: COMPANY_NAME,
    dataJobsPath: DATA_JOBS,
    isTargetJob,
    locales: LOCALES,
    isTrustedDomain,
    untrustedDomainReason: 'url_not_board_domain',
    failWhenNoJobs: !authoritativeEmptySnapshot,
    noJobsMessage: 'No Board jobs found after dedicated crawl.',
    detectSourceLang: (text) => detectLang(text, 'en'),
  });
}

async function main() {
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(COMPANY_KEY, 'board');
  console.log('═══════════════════════════════════════════════');
  console.log('  Board International — Dedicated Crawler');
  console.log('═══════════════════════════════════════════════');
  console.log(`  Careers page: ${CAREERS_URL}\n`);

  const listings = await fetchBoardListings();
  const locations = createVacancyLocationBatch(COMPANY_KEY);
  const jobs = [];
  for (const listing of listings) {
    try {
      const job = await buildBoardJob(listing, locations);
      if (job) jobs.push(job);
    } catch (err) {
      console.warn(`⚠️ Skipping "${listing.title}" — detail fetch failed: ${err?.message || err}`);
    }
  }
  locations.finish(jobs);
  if (jobs.length === 0 && listings.length > 0) {
    throw new Error(`All ${listings.length} Board job detail fetches failed — no jobs to process.`);
  }
  console.log(`✅ Built ${jobs.length}/${listings.length} Board job objects from detail pages.`);
  copyBoardSourceEvidence(jobs, listings);
  const {
    authoritativeEmptySnapshot,
    authoritativeSnapshotVerified,
  } = evaluateAuthoritativeSnapshot(jobs, {
    validateAuthoritativeSnapshot: assertCompleteBoardSnapshot,
    allowAuthoritativeEmptySnapshot: true,
    authoritativeSnapshotScope: 'empty-only',
    companyLabel: COMPANY_NAME,
  });

  const result = mergeJobs(jobs);
  const diff = result.diff || { newJobs: [], updatedJobs: [], removedJobs: [], unchangedJobs: [], unchangedCount: 0 };
  updateAdapterConfig(jobs);

  console.log('\n🌐 Running locale fill for Board jobs...');
  await translateMissingJobLocales({
    dataJobsPath: DATA_JOBS,
    isTargetJob,
  });

  validateLocales(authoritativeEmptySnapshot);
  console.log(`\n✅ Board crawler complete (${result.total} jobs).`);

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
    label: 'board',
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

main().catch((err) => exitCrawlerOnError(err, 'Board'));
