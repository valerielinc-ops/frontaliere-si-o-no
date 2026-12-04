#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
import { sourcePostingDateFields, mergeSourcePostingDates } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeLocationToken } from './lib/safe-location-token.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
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
  slugify,
  captureLostSlugs,
  assignTitleSlugGuarded,
} from './lib/dedicated-crawler-common.mjs';
import { dropStaleLocaleDescriptions } from './lib/source-locale-slots.mjs';
import {
  parseSkyguideListings,
  parseSkyguideJobDetail,
  isSkyguideTargetLocation,
  inferSkyguideCanton,
  buildSkyguideLocalizedContent,
} from './lib/skyguide-job-parser.mjs';
import { classifyMalformedRowDrift } from './lib/malformed-row-observability.mjs';
import { evaluateAuthoritativeSnapshot, fetchHtml, exitCrawlerOnError } from './lib/crawler-template.mjs';
import { hasAuthoritativeListingPageEvidence } from './lib/job-listing-evidence.mjs';
import { writeJsonAtomic as writeJson } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { readCurrentRunJobs } from './lib/crawler-run-jobs.mjs';
import { createListingPaginationIntegrity } from './lib/listing-pagination-integrity.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ADAPTER_PATH = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters', 'skyguide-sa.json');

const COMPANY_KEY = 'skyguide-sa';
// This script never calls runDedicatedBaseCrawler (it owns its own
// fetch+merge cycle end-to-end), but it still runs as one of ~26 sibling
// background:true steps in crawler-group-08.yml, all racing to
// read-merge-write the same shared, gitignored, CI-absent data/jobs.json —
// the same clobber bug class confirmed by #3769/#3770. Scope this script's
// own read/write target to a private per-company scratch path so it can no
// longer race with siblings.
const DATA_JOBS = crawlerScratchPathFor(COMPANY_KEY);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const COMPANY_NAME = 'Skyguide';
const COMPANY_HOST = 'jobs.skyguide.ch';
const COMPANY_DOMAIN = 'skyguide.ch';
const DETAIL_BASE = 'https://jobs.skyguide.ch';
// National listing — NO location facet. Skyguide's largest sites are the two
// area control centres in Geneva (GE) and Dübendorf (ZH), plus tower units
// nationwide; the previous Locarno + Lugano-Agno facets omitted them. The
// SuccessFactors search paginates via `startrow` (25 rows/page).
const LISTING_BASE = 'https://jobs.skyguide.ch/search/?createNewAlert=false&q=&locationsearch=&optionsFacetsDD_department=&optionsFacetsDD_location=';
const LISTING_PAGE_SIZE = 25;
const LISTING_MAX_PAGES = 20;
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

// fetchText removed: replaced by shared fetchHtml from crawler-template.mjs,
// which adds connection-level Jina fallback for datacenter egress blocks (the
// root cause of the 2026-04-18 Skyguide CI outage). fetchHtml already includes
// retry+backoff via fetchWithRetry; no local loop needed.
//
// Skyguide's WAF gates on a realistic browser fingerprint, so we MUST keep the
// Chrome User-Agent + Accept-Language this crawler always sent (the bot DEFAULT_UA
// risks a 403, which is an HTTP error → NOT proxied via Jina → hard fail every wave).
// options.headers override DEFAULT_UA; 30s timeout preserved.
const SKYGUIDE_FETCH_HEADERS = {
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'it-IT,it;q=0.9,en;q=0.8,de;q=0.7,fr;q=0.6',
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};
const SKYGUIDE_FETCH_OPTS = { headers: SKYGUIDE_FETCH_HEADERS, timeoutMs: 30000 };

function absoluteUrl(raw = '') {
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  return new URL(raw, DETAIL_BASE).toString();
}

function normalizeLocation(raw = '') {
  const value = String(raw || '').trim();
  if (/lugano agno/i.test(value)) return 'Lugano Agno';
  if (/locarno/i.test(value)) return 'Locarno';
  return value.replace(/,\s*CH$/i, '').trim();
}

function isTargetJob(job = {}) {
  const key = normalizeKey(job.companyKey || job.company || '');
  const company = normalize(job.company || '');
  const url = String(job.url || '').toLowerCase();
  const applyUrl = String(job.applyUrl || '').toLowerCase();
  return key === COMPANY_KEY
    || company.includes('skyguide')
    || url.includes('jobs.skyguide.ch/job/')
    || applyUrl.includes('jobs.skyguide.ch/talentcommunity/apply/');
}

function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'jobs.skyguide.ch' || host.endsWith('.skyguide.ch') || host === 'skyguide.ch';
  } catch {
    return false;
  }
}

async function fetchListings() {
  console.log('🔍 Fetching Skyguide jobs (national, all cantons)...');
  const discovered = [];
  const seen = new Set();
  let skippedMalformedRowsTotal = 0;
  let terminalPageEvidenceProven = false;
  let terminationProven = false;
  const paginationIntegrity = createListingPaginationIntegrity({
    getRowKey: (row) => row?.href && absoluteUrl(row.href),
  });

  for (let page = 0; page < LISTING_MAX_PAGES; page += 1) {
    const startRow = page * LISTING_PAGE_SIZE;
    const listingUrl = `${LISTING_BASE}&startrow=${startRow}`;
    // eslint-disable-next-line no-await-in-loop
    const html = await fetchHtml(listingUrl, SKYGUIDE_FETCH_OPTS);
    const {
      rows,
      skippedMalformedRows,
      ignoredNonJobRows,
      listingMarkupSeen,
      emptyStateObserved: pageEmptyStateObserved,
    } = parseSkyguideListings(html);
    skippedMalformedRowsTotal += skippedMalformedRows;
    const diagnostic = classifyMalformedRowDrift(rows.length, skippedMalformedRows);
    if (skippedMalformedRows > 0) {
      console.warn(
        `⚠️ Skyguide listing page ${page + 1}: skipped ` +
          `${skippedMalformedRows}/${diagnostic.total} malformed row(s)` +
          (ignoredNonJobRows > 0 ? ` (${ignoredNonJobRows} non-job chrome row(s) ignored separately)` : ''),
      );
    }
    if (diagnostic.severity === 'error') {
      throw new Error(
        `Skyguide listing structure drift at startrow=${startRow}: ` +
          `${skippedMalformedRows}/${diagnostic.total} rows malformed`,
      );
    }
    const pageIntegrity = paginationIntegrity.observe(rows);
    if (!pageIntegrity.accepted) {
      throw new Error(
        `⚠️ Skyguide pagination integrity failed at startrow=${startRow} (${pageIntegrity.reason}); `
        + 'refusing to publish an incomplete source snapshot.',
      );
    }
    console.log(`📋 Page ${page + 1} (startrow ${startRow}): ${rows.length} rows`);
    if (rows.length === 0) {
      terminalPageEvidenceProven = hasAuthoritativeListingPageEvidence({
        isTerminalPage: true,
        paginationIntegrityProven: paginationIntegrity.proven,
        listingMarkupSeen,
        listingRowsSeen: rows.length > 0,
        emptyStateObserved: pageEmptyStateObserved,
      });
      terminationProven = terminalPageEvidenceProven;
      break;
    }
    for (const row of rows) {
      const key = absoluteUrl(row.href);
      if (seen.has(key)) continue;
      seen.add(key);
      discovered.push(row);
      if (isSkyguideTargetLocation(row.location)) console.log(`  📄 ${row.title} (${row.location})`);
    }
    // Last page reached when the page wasn't full (no further rows to fetch).
    // (Bounded by LISTING_MAX_PAGES; we don't early-break on all-duplicate pages
    // because SuccessFactors paginates sequentially by startrow.)
    if (rows.length < LISTING_PAGE_SIZE) {
      terminalPageEvidenceProven = hasAuthoritativeListingPageEvidence({
        isTerminalPage: true,
        paginationIntegrityProven: paginationIntegrity.proven,
        listingMarkupSeen,
        listingRowsSeen: rows.length > 0,
        emptyStateObserved: pageEmptyStateObserved,
      });
      terminationProven = terminalPageEvidenceProven;
      break;
    }
  }

  const target = discovered.filter((row) => isSkyguideTargetLocation(row.location));
  const unrecognizedLocations = discovered.filter((row) => !isRecognizedSkyguideSourceLocation(row.location));
  const sourceReadComplete = Boolean(
    terminationProven
    && skippedMalformedRowsTotal === 0
    && paginationIntegrity.proven
    && terminalPageEvidenceProven,
  );
  if (target.length === 0) {
    console.log('ℹ️  Nessun annuncio trovato per Skyguide — non è un errore, il crawler prosegue.');
  }
  Object.defineProperties(target, {
    skyguideSourceRows: { value: discovered, enumerable: false },
    skyguideSourceReadComplete: { value: sourceReadComplete, enumerable: false },
    skyguideSourceTerminationProven: { value: terminationProven, enumerable: false },
    skyguideSourcePaginationIntegrityProven: { value: paginationIntegrity.proven, enumerable: false },
    skyguideSourceTargetCount: { value: target.length, enumerable: false },
    skyguideSourceUnrecognizedLocationCount: { value: unrecognizedLocations.length, enumerable: false },
  });
  return target;
}

function isRecognizedSkyguideSourceLocation(raw = '') {
  const value = String(raw || '').trim();
  return Boolean(value && (isLocationExplicitlyForeign(value) || inferSkyguideCanton(value)));
}

function copySkyguideSourceEvidence(jobs, source) {
  Object.defineProperties(jobs, {
    skyguideSourceRows: { value: source.skyguideSourceRows, enumerable: false },
    skyguideSourceReadComplete: { value: source.skyguideSourceReadComplete === true, enumerable: false },
    skyguideSourceTerminationProven: { value: source.skyguideSourceTerminationProven === true, enumerable: false },
    skyguideSourcePaginationIntegrityProven: { value: source.skyguideSourcePaginationIntegrityProven === true, enumerable: false },
    skyguideSourceTargetCount: { value: source.skyguideSourceTargetCount, enumerable: false },
    skyguideSourceUnrecognizedLocationCount: { value: source.skyguideSourceUnrecognizedLocationCount, enumerable: false },
  });
  return jobs;
}

function assertCompleteSkyguideSnapshot(jobs = []) {
  if (
    !Array.isArray(jobs)
    || jobs.skyguideSourceReadComplete !== true
    || jobs.skyguideSourceTerminationProven !== true
    || jobs.skyguideSourcePaginationIntegrityProven !== true
  ) {
    throw new Error('Skyguide: source listing snapshot was not read to a proven terminal page');
  }
  const rows = jobs.skyguideSourceRows;
  if (!Array.isArray(rows) || rows.filter((row) => isSkyguideTargetLocation(row.location)).length !== jobs.skyguideSourceTargetCount) {
    throw new Error('Skyguide: source listing snapshot evidence is inconsistent');
  }
  const unrecognized = rows.filter((row) => !isRecognizedSkyguideSourceLocation(row.location));
  if (unrecognized.length > 0) {
    throw new Error(`Skyguide: ${unrecognized.length} source listing location(s) were not classifiable`);
  }
  if (jobs.skyguideSourceTargetCount !== 0 || jobs.length !== 0) {
    throw new Error('Skyguide: empty authority requested for a non-empty filtered result');
  }
  return true;
}

function inferCategory(detail = {}) {
  const haystack = normalize(`${detail.title || ''} ${detail.description || ''}`);
  if (haystack.includes('controllore') || haystack.includes('traffico aereo')) return 'aviation';
  return 'other';
}

async function buildSkyguideJob(listing) {
  const detailUrl = absoluteUrl(listing.href);
  const html = await fetchHtml(detailUrl, SKYGUIDE_FETCH_OPTS);
  const detail = parseSkyguideJobDetail(html);
  const localized = buildSkyguideLocalizedContent(detail, COMPANY_NAME);
  const location = normalizeLocation(detail.location || listing.location);
  const canton = inferSkyguideCanton(detail.location || listing.location);
  const { sourceLang } = localized;
  return {
    title: localized.titleByLocale[sourceLang] || detail.title || listing.title,
    slug: localized.slug,
    url: detailUrl,
    applyUrl: absoluteUrl(detail.applyPath),
    company: COMPANY_NAME,
    companyKey: COMPANY_KEY,
    companyDomain: COMPANY_DOMAIN,
    location,
    addressLocality: location,
    addressRegion: canton,
    addressCountry: 'CH',
    canton,
    country: 'CH',
    category: inferCategory(detail),
    sector: 'Logistica',
    source: 'skyguide-dedicated-crawler',
    sourceLang,
    ...sourcePostingDateFields(detail.datePostedRaw),
    crawledAt: new Date().toISOString(),
    employmentType: 'full-time',
    contractType: 'full-time',
    validThrough: '',
    description: localized.descriptionByLocale[sourceLang],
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
  return { total: mergedTarget.length, diff };
}

/**
 * Rebuild one target job's per-locale slugs from its localized titles, through
 * the published-slug guard. Returns the (copied) job and how many slots moved.
 */
export function refreshJobLocalizedSlugs(job) {
  const next = { ...job, slugByLocale: { ...(job.slugByLocale || {}) } };
  let changed = 0;
  for (const locale of LOCALES) {
    const localizedTitle = String(next.titleByLocale?.[locale] || '').trim();
    if (!localizedTitle) continue;
    // Slug-only guard: `addressLocality`/`location` can be the literal
    // "undefined"/"null" string (truthy → slips past `|| 'Svizzera'`) → `-undefined`
    // in an active slug (#952, class #900/#901). Stored addressLocality untouched.
    // Guard each operand BEFORE the `||`: a literal "undefined" addressLocality is
    // truthy, so `addressLocality || location` would short-circuit on it and mask a
    // valid `location`, yielding the 'Svizzera' fallback instead of the real city
    // (#1151). `safeLocationToken(x, null)` returns null for missing/"undefined"/
    // "null", letting the `||` fall through to `location`.
    const localizedLocation =
      safeLocationToken(next.addressLocality, null) || safeLocationToken(next.location, 'Svizzera');
    const slug = slugify(`${localizedTitle} ${COMPANY_NAME} ${localizedLocation}`);
    // An empty slot served the master slug, which the guard then protects.
    if (slug && next.slugByLocale[locale] !== slug
      && assignTitleSlugGuarded(next, locale, slug, { company: COMPANY_NAME, location: localizedLocation }, { source: 'update-skyguide-jobs/refreshLocalizedSlugs', emptySlotServed: next.slug })) {
      changed += 1;
    }
  }
  return { next, changed };
}

function refreshLocalizedSlugs() {
  // The run's own working set, not the previous run's published slice:
  // reading through `readExistingCrawlerJobs()` here handed back the jobs this
  // run had just merged away and wrote them back over `DATA_JOBS` (#7706).
  const jobs = readCurrentRunJobs(DATA_JOBS);
  let changed = 0;
  const nextJobs = jobs.map((job) => {
    if (!isTargetJob(job)) return job;
    const result = refreshJobLocalizedSlugs(job);
    changed += result.changed;
    return result.next;
  });
  if (changed > 0) {
    writeJson(DATA_JOBS, nextJobs);
    writeJson(PUBLIC_JOBS, nextJobs);
  }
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
    priority: 15,
    crawlerModes: ['html'],
    seedUrls: [`${LISTING_BASE}&startrow=0`],
    notes: 'Dedicated Skyguide crawler parses the national SuccessFactors listing (all cantons, paginated) and extracts full detail pages; canton derived per-job.',
    updatedAt: new Date().toISOString(),
    seedMetaByUrl,
  });
}

function validateLocales(authoritativeEmptySnapshot = false) {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_SKYGUIDE_STRICT',
    label: 'Skyguide',
    dataJobsPath: DATA_JOBS,
    isTargetJob,
    locales: LOCALES,
    isTrustedDomain,
    untrustedDomainReason: 'url_not_skyguide_domain',
    failWhenNoJobs: !authoritativeEmptySnapshot,
    noJobsMessage: 'No Skyguide jobs found after dedicated crawl.',
    detectSourceLang: (text) => detectLang(text, 'it'),
  });
}

async function main() {
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(COMPANY_KEY, 'Skyguide');
  console.log('═══════════════════════════════════════════════');
  console.log('  Skyguide — Dedicated Crawler');
  console.log('═══════════════════════════════════════════════');
  console.log(`  Listing: national (all cantons)\n`);

  const listings = await fetchListings();
  const jobs = [];
  for (const listing of listings) {
    jobs.push(await buildSkyguideJob(listing));
  }
  copySkyguideSourceEvidence(jobs, listings);
  const {
    authoritativeEmptySnapshot,
    authoritativeSnapshotVerified,
  } = evaluateAuthoritativeSnapshot(jobs, {
    validateAuthoritativeSnapshot: assertCompleteSkyguideSnapshot,
    allowAuthoritativeEmptySnapshot: true,
    authoritativeSnapshotScope: 'empty-only',
    companyLabel: COMPANY_NAME,
  });
  const { total , diff } = mergeJobs(jobs);
  updateAdapterConfig(jobs);

  // Seed the slice with the freshly-merged jobs now. This was the workaround
  // for the clobber fixed in #7706: refreshLocalizedSlugs() read via
  // readExistingCrawlerJobs() and got the STALE committed slice back, so the
  // slice was pre-seeded to make that stale read return the fresh dataset.
  // It now reads the run's working set directly and the pre-seed is redundant
  // for that purpose; kept because dropping a slice write also moves WHICH
  // write faces the shrink guard, and that is a behaviour change this runner
  // has no test to cover.
  await writeJobsCrawlerSliceVerified(COMPANY_KEY, (readJsonFile(DATA_JOBS) || []).filter(isTargetJob), {
    isTargetJob,
    skipShrinkGuard: authoritativeEmptySnapshot && authoritativeSnapshotVerified,
  });

  console.log('\n🌐 Running locale fill for Skyguide jobs...');
  await translateMissingJobLocales({
    dataJobsPath: DATA_JOBS,
    isTargetJob,
  });
  refreshLocalizedSlugs();

  validateLocales(authoritativeEmptySnapshot);
  console.log(`\n✅ Skyguide crawler complete (${total} jobs).`);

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
    label: 'Skyguide',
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

if (isInvokedDirectly(import.meta.url)) {
  main().catch((err) => exitCrawlerOnError(err, 'Skyguide'));
}
