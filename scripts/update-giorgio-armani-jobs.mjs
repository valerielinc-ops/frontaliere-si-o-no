#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
/**
 * Dedicated Giorgio Armani crawler runner.
 * Crawls the Giorgio Armani SAP SuccessFactors careers portal for
 * Switzerland-based positions.
 *
 * Architecture note: SuccessFactors (career5.successfactors.eu) switched BOTH
 * the listing AND detail pages to a client-rendered SPA. The listing tiles are
 * injected via an in-browser DWR POST (getInitialJobSearchData.dwr) that needs
 * runtime tokens — NOT replicable with curl (curl returns an empty JS shell,
 * which is why the old req-id scan started returning 0 jobs, issue #1956). The
 * crawler now renders the pages with a headless browser (Playwright) and parses
 * the resulting hydrated HTML.
 *
 * Discovery flow:
 *   1. Render the listing page with a headless browser; wait for the hydrated
 *      `tr.jobResultItem` tiles, then paginate through every page via the
 *      "Next Page" arrow, collecting { reqId, title, area, country } per job.
 *   2. Filter for Swiss jobs (country="Switzerland" or Swiss city names).
 *   3. Render each Swiss reqId's detail page and parse the hydrated
 *      `.joqReqDescription` for the full description.
 *   4. Publish jobs, or archive the previous slice after a verified Swiss zero.
 *   5. Run locale fill + validation.
 *
 * Giorgio Armani S.p.A. is an Italian luxury fashion house with retail
 * stores across Switzerland (Zurich, Landquart outlet, etc.), making
 * their positions relevant for Italian cross-border workers.
 */
import { sourcePostingDateFields, mergeSourcePostingDates } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isStealthBrowser, launchStealthOrChromium } from './lib/stealth-browser.mjs';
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
  writeJobsCrawlerSlice,
  writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard,
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import {
  translateMissingJobLocales,
  validateDedicatedLocaleCoverage,
  detectLang,
  mergeLocaleTextMap,
  captureLostSlugs,
} from './lib/dedicated-crawler-common.mjs';
import { dropStaleLocaleDescriptions } from './lib/source-locale-slots.mjs';
import { exitCrawlerOnError } from './lib/crawler-template.mjs';
import {
  parseGiorgioArmaniListingHtml,
  listingHasRenderedJobs,
  parseGiorgioArmaniJobDetail,
  isValidJobPage,
  isGiorgioArmaniSwissJob,
  inferGiorgioArmaniCanton,
  inferGiorgioArmaniCategory,
  buildGiorgioArmaniLocalizedContent,
} from './lib/giorgio-armani-job-parser.mjs';
import { writeJsonAtomic as writeJson } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { positiveIntFromEnv } from './lib/int-from-env.mjs';
import { archiveRemovedJobsToSlice } from './lib/expired-jobs-archive.mjs';
import { classifyCountryValue } from './lib/prospector/country-inventory.mjs';
import { isChCountry } from './lib/ch-country-guard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ADAPTER_PATH = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters', 'giorgio-armani.json');

const COMPANY_KEY = 'giorgio-armani';
// Per-crawler-scoped scratch path — this crawler does its own fetch+merge
// (no runDedicatedBaseCrawler call), but still runs as one of ~25 sibling
// background steps sharing a filesystem checkout in CI, so writing straight
// to the shared, gitignored, CI-absent data/jobs.json is the same
// cross-process-racy write pattern behind #3769/#3770. Scope it per-company.
const DATA_JOBS = crawlerScratchPathFor(COMPANY_KEY);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const COMPANY_NAME = 'Giorgio Armani S.p.A.';
const COMPANY_HOST = 'career5.successfactors.eu';
const COMPANY_DOMAIN = 'armani.com';
const CAREERS_URL = 'https://career5.successfactors.eu/career?company=3397177P&career_ns=job_listing_summary&navBarLevel=JOB_SEARCH';
const SF_COMPANY_ID = '3397177P';
const DETAIL_URL_BASE = `https://career5.successfactors.eu/career?career_ns=job_listing&company=${SF_COMPANY_ID}&navBarLevel=JOB_SEARCH&rcm_site_locale=en_US&selected_lang=it_IT&career_job_req_id=`;
const LOCALES = ['it', 'en', 'de', 'fr'];

// Headless browser configuration. Default is headless (required for CI). Set
// JOBS_GIORGIO_ARMANI_HEADLESS=0 locally to watch the browser while debugging.
const HEADLESS = process.env.JOBS_GIORGIO_ARMANI_HEADLESS !== '0';
const BROWSER_TIMEOUT_MS = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 60000;
const MAX_LISTING_PAGES = positiveIntFromEnv('ARMANI_MAX_LISTING_PAGES', 25);
const DEFAULT_UA =
  process.env.JOBS_CRAWLER_USER_AGENT ||
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';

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

function isTargetJob(job = {}) {
  const key = normalizeKey(job.companyKey || job.company || '');
  const company = normalize(job.company || '');
  const url = String(job.url || '').toLowerCase();
  return key === COMPANY_KEY || company.includes('giorgio armani') || url.includes('career5.successfactors.eu/career') && url.includes(SF_COMPANY_ID);
}

function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'career5.successfactors.eu' || host.endsWith('.armani.com');
  } catch {
    return false;
  }
}

/**
 * Run `fn(page)` inside a headless Chromium session (self-healing install).
 */
async function withBrowser(fn) {
  const browser = await launchStealthOrChromium({
    purpose: 'crawler',
    headless: HEADLESS,
    locale: 'en-US',
    fallbackOptions: { headless: HEADLESS },
  });
  const context = await browser.newContext(isStealthBrowser(browser)
    ? { viewport: null }
    : {
        userAgent: DEFAULT_UA,
        viewport: { width: 1440, height: 1200 },
        locale: 'en-US',
      });
  const page = await context.newPage();
  try {
    return await fn(page);
  } finally {
    await context.close();
    await browser.close();
  }
}

/** Poll until the SPA injects the hydrated job tiles (or timeout). */
async function waitForListingHydration(page) {
  const started = Date.now();
  while (Date.now() - started < BROWSER_TIMEOUT_MS) {
    if (listingHasRenderedJobs(await page.content().catch(() => ''))) return true;
    await page.waitForTimeout(1000);
  }
  return false;
}

/**
 * Render the listing SPA and paginate through every page, collecting every
 * job summary across all countries. Returns { reqId, title, area, country }[].
 *
 * Pagination is driven by clicking the `a.paginationArrow[aria-label="Next Page"]`
 * control (the SF SPA re-renders the same `tr.jobResultItem` table in place).
 * A stalled transition and the safety cap are incomplete snapshots.
 * Only an explicitly disabled Next Page control proves a complete listing.
 */
async function discoverAllListings(page) {
  const expected = new URL(CAREERS_URL);
  const matchesListing = (rawUrl) => {
    const url = new URL(rawUrl);
    return url.origin === expected.origin && url.pathname === expected.pathname
      && [...expected.searchParams].every(([key, value]) => {
        const values = url.searchParams.getAll(key);
        return values.length === 1 && values[0] === value;
      });
  };
  const response = await page.goto(CAREERS_URL, { waitUntil: 'domcontentloaded', timeout: BROWSER_TIMEOUT_MS });
  if (response?.status() !== 200 || !matchesListing(response.url())) {
    throw new Error(`Giorgio Armani listing source not verified (HTTP ${response?.status() ?? 'unknown'})`);
  }
  const hydrated = await waitForListingHydration(page);
  if (!hydrated) throw new Error('Giorgio Armani listing did not hydrate in browser session');

  const byReqId = new Map();
  const nextSelector = 'a.paginationArrow[aria-label="Next Page"]';

  for (let pageNum = 1; pageNum <= MAX_LISTING_PAGES; pageNum += 1) {
    const snapshot = await page.evaluate((selector) => {
      const arrows = document.querySelectorAll(selector);
      return {
        url: location.href,
        html: document.documentElement.outerHTML,
        rowMetadata: Array.from(document.querySelectorAll('tr.jobResultItem'), (row) =>
          Array.from(row.querySelectorAll('.jobContentEM'), (span) => span.textContent.trim())),
        arrowStates: Array.from(arrows, (arrow) => ({
          ariaDisabled: arrow.getAttribute('aria-disabled'),
          disabledClass: arrow.classList.contains('disabled'),
        })),
      };
    }, nextSelector);
    if (!matchesListing(snapshot.url)) throw new Error('Giorgio Armani listing changed source during pagination');
    const rows = parseGiorgioArmaniListingHtml(snapshot.html);
    if (!rows.length || rows.length !== snapshot.rowMetadata.length) {
      throw new Error('Giorgio Armani listing rows were incomplete');
    }
    for (const [index, row] of rows.entries()) {
      if (byReqId.has(row.reqId)) throw new Error('Giorgio Armani listing repeated a requisition during pagination');
      const meta = snapshot.rowMetadata[index];
      // The parser uses the last span. Require the documented row structure
      // before treating that field as positive evidence of a foreign country.
      const countryVerified = meta.length === 4 && meta[0] === row.reqId
        && classifyCountryValue(row.country) !== 'unknown';
      byReqId.set(row.reqId, { ...row, countryVerified });
    }
    console.log(`  📄 Listing page ${pageNum}: ${rows.length} jobs (total unique so far: ${byReqId.size})`);

    const nextControlCount = snapshot.arrowStates.length;
    if (nextControlCount !== 1) {
      console.warn(`⚠️ Giorgio Armani listing pagination is unverified: found ${nextControlCount} Next Page controls.`);
      return null;
    }
    const [next] = snapshot.arrowStates;
    if (![null, 'false', 'true'].includes(next.ariaDisabled)) {
      console.warn('⚠️ Giorgio Armani listing pagination has an unknown Next Page state.');
      return null;
    }
    if (next.ariaDisabled === 'true' || next.disabledClass) {
      return {
        listings: [...byReqId.values()],
        pages: pageNum,
        terminalNextPage: { controlCount: nextControlCount, ...next },
      };
    }
    if (pageNum === MAX_LISTING_PAGES) break;
    await page.locator(nextSelector).click({ timeout: BROWSER_TIMEOUT_MS });

    // Requisition IDs identify transitions even when job titles repeat.
    const startedWait = Date.now();
    let changed = false;
    while (Date.now() - startedWait < BROWSER_TIMEOUT_MS) {
      await page.waitForTimeout(800);
      const nextFirst = parseGiorgioArmaniListingHtml(await page.content())[0]?.reqId;
      if (nextFirst && !byReqId.has(nextFirst)) { changed = true; break; }
    }
    if (!changed) throw new Error('Giorgio Armani listing pagination did not advance');
  }

  throw new Error('Giorgio Armani listing reached the pagination cap before its last page');
}

/** Render one detail page and return its hydrated HTML (or null on failure). */
async function fetchDetailHtml(page, reqId) {
  try {
    const response = await page.goto(buildJobUrl(reqId), { waitUntil: 'domcontentloaded', timeout: BROWSER_TIMEOUT_MS });
    if (response?.status() !== 200) return null;
    const started = Date.now();
    while (Date.now() - started < BROWSER_TIMEOUT_MS) {
      const html = await page.content();
      if (/joqReqDescription/i.test(html) && isValidJobPage(html)) return html;
      await page.waitForTimeout(800);
    }
    return null;
  } catch (err) {
    console.warn(`  ⚠️  Failed to render detail for reqId ${reqId}: ${err.message}`);
    return null;
  }
}

/**
 * Discover Swiss Giorgio Armani jobs via a headless browser.
 * Returns an array of { reqId, title, area, country, html } for Swiss jobs.
 *
 * Returns null on a transient browser/site failure so the caller preserves the
 * existing dataset rather than wiping it.
 */
async function discoverSwissJobs(summaryCounts) {
  console.log('🔍 Rendering SuccessFactors listing with headless browser...');
  try {
    return await withBrowser(async (page) => {
      const listing = await discoverAllListings(page);
      if (!listing) {
        summaryCounts.abortKind = 'source-extraction-failed';
        return null;
      }
      const { listings, pages, terminalNextPage } = listing;
      console.log(`📋 Discovered ${listings.length} total jobs across all pages.`);
      summaryCounts.discovered = listings.length;
      if (listings.length === 0) {
        summaryCounts.parsed = 0;
        summaryCounts.abortKind = 'no-jobs-parsed';
        throw new Error('Giorgio Armani listing rendered 0 jobs');
      }

      const swiss = listings.filter((l) => isGiorgioArmaniSwissJob(l.title, l.country)
        || isChCountry(l.country) || classifyCountryValue(l.country) === 'CH');
      console.log(`🇨🇭 ${swiss.length}/${listings.length} jobs match Swiss locations.`);
      summaryCounts.parsed = swiss.length;
      if (swiss.length === 0) {
        if (listings.some((row) => !row.countryVerified)) {
          summaryCounts.abortKind = 'source-extraction-failed';
          console.warn('⚠️ Giorgio Armani zero is unverified: country evidence is missing.');
          return null;
        }
        summaryCounts.lastFetchOutcome = 'filtered_empty';
        summaryCounts.swissEmptyProof = {
          tenant: SF_COMPANY_ID,
          listingUrl: CAREERS_URL,
          pages,
          foreignListings: listings.length,
          terminalNextPage,
        };
        return [];
      }

      const out = [];
      for (const job of swiss) {
        console.log(`  📄 Rendering Swiss detail: ${job.title} (${job.reqId}) — ${job.country}`);
        const html = await fetchDetailHtml(page, job.reqId);
        if (!html) {
          // A partial detail response is not a valid snapshot. Publishing the
          // successfully parsed subset would make the next merge drop the
          // failed listing, so preserve the existing dataset fail-closed.
          summaryCounts.parsed = out.length;
          summaryCounts.abortKind = 'source-extraction-failed';
          return null;
        }
        out.push({ ...job, html });
      }
      summaryCounts.parsed = out.length;
      if (out.length === 0) {
        summaryCounts.abortKind = 'source-extraction-failed';
      } else {
        summaryCounts.lastFetchOutcome = 'ok';
      }
      return out;
    });
  } catch (err) {
    const msg = err?.message || String(err);
    const isTransient = /did not hydrate|rendered 0 jobs|net::ERR_|timeout|TimeoutError|403/i.test(msg);
    if (isTransient) {
      const selectorMiss = /did not hydrate|rendered 0 jobs/i.test(msg);
      const antiBotBlock = /403/i.test(msg);
      summaryCounts.lastFetchOutcome = selectorMiss
        ? null
        : antiBotBlock
          ? 'anti_bot_block'
          : 'connection_error';
      summaryCounts.abortKind = selectorMiss ? 'no-jobs-parsed' : 'connection-level-fetch';
      console.warn(`⚠️  Giorgio Armani listing unavailable: ${msg}`);
      console.log('ℹ️  Keeping existing data — no updates this run.');
      return null;
    }
    throw err;
  }
}

function buildJobUrl(reqId) {
  return `${DETAIL_URL_BASE}${reqId}`;
}

function buildApplyUrl(reqId) {
  return `https://career5.successfactors.eu/sfcareer/jobreqcareer?jobId=${reqId}&company=${SF_COMPANY_ID}`;
}

/**
 * Extract city/location from the job title.
 * Giorgio Armani titles often contain the city: "Client Advisor - Giorgio Armani Zurigo"
 */
function extractLocationFromTitle(title = '') {
  // Common patterns: "Role - Brand Location", "Role - Location"
  const parts = title.split(/\s+-\s+/);
  if (parts.length >= 2) {
    const lastPart = parts[parts.length - 1].trim();
    // Remove brand prefixes
    const location = lastPart
      .replace(/^(?:Giorgio Armani|Emporio Armani|Armani Outlet|Armani Exchange|A\|X)\s*/i, '')
      .trim();
    if (location && location.length > 2) return location;
  }
  return '';
}

async function buildGiorgioArmaniJob(discovery) {
  const detail = parseGiorgioArmaniJobDetail(discovery.html);
  const location = extractLocationFromTitle(detail.title);
  const canton = inferGiorgioArmaniCanton(detail.title, location);
  const localized = buildGiorgioArmaniLocalizedContent(
    { ...detail, location },
    COMPANY_NAME
  );

  return {
    title: detail.title,
    slug: localized.slug,
    url: buildJobUrl(discovery.reqId),
    applyUrl: detail.applyHref ? `https://career5.successfactors.eu${detail.applyHref}` : buildApplyUrl(discovery.reqId),
    company: COMPANY_NAME,
    companyKey: COMPANY_KEY,
    companyDomain: COMPANY_DOMAIN,
    location: location || detail.country,
    addressLocality: location || '',
    addressRegion: canton,
    addressCountry: 'CH',
    canton,
    country: 'CH',
    category: inferGiorgioArmaniCategory(detail.area, detail.title),
    sector: 'Moda & Lusso',
    source: 'giorgio-armani-dedicated-crawler',
    sourceLang: localized.sourceLang,
    ...sourcePostingDateFields(),
    employmentType: 'full-time',
    contractType: 'full-time',
    validThrough: '',
    description: detail.description,
    titleByLocale: localized.titleByLocale,
    descriptionByLocale: localized.descriptionByLocale,
    slugByLocale: localized.slugByLocale,
  };
}

function jobMatchKey(job = {}) {
  // Match by URL (which contains the unique reqId)
  const url = String(job.url || '').trim().toLowerCase();
  const reqIdMatch = url.match(/career_job_req_id=(\d+)/);
  if (reqIdMatch) return `armani-${reqIdMatch[1]}`;
  return String(job.slug || '').trim().toLowerCase();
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
    priority: 16,
    crawlerModes: ['playwright', 'html'],
    seedUrls: [CAREERS_URL],
    notes: `Dedicated Giorgio Armani crawler renders the SuccessFactors SPA (company=${SF_COMPANY_ID}) with a headless browser (Playwright): paginates the hydrated job listing, filters for Switzerland-based positions across all cantons, and parses the hydrated detail .joqReqDescription. The listing/detail pages are no longer curl-fetchable (DWR-rendered SPA).`,
    updatedAt: new Date().toISOString(),
    seedMetaByUrl,
  });
}

function writeGiorgioArmaniSummary({ counts, sliceJobs = [], diff = null }) {
  const summaryDiff = diff || {
    newJobs: [], updatedJobs: [], removedJobs: [], unchangedJobs: [], unchangedCount: 0,
  };
  const durationMs = getCrawlerElapsedMs();
  writeSummaryCrawlerSlice({
    key: COMPANY_KEY,
    label: 'giorgio-armani',
    generatedAt: new Date().toISOString(),
    total: sliceJobs.length,
    discovered: counts.discovered,
    parsed: counts.parsed,
    written: sliceJobs.length,
    lastFetchOutcome: counts.lastFetchOutcome,
    abortKind: counts.abortKind,
    ...(counts.swissEmptyProof ? {
      authoritativeEmptySnapshot: true,
      authoritativeSnapshotVerified: true,
      swissEmptyProof: counts.swissEmptyProof,
    } : {}),
    newCount: summaryDiff.newJobs.length,
    updatedCount: summaryDiff.updatedJobs.length,
    removedCount: summaryDiff.removedJobs.length,
    unchangedCount: summaryDiff.unchangedCount,
    durationMs,
    avgDurationMs: durationMs,
    durationHistory: [durationMs],
    newJobs: summaryDiff.newJobs.slice(0, 30),
    updatedJobs: summaryDiff.updatedJobs.slice(0, 30),
    removedJobs: summaryDiff.removedJobs.slice(0, 30),
    unchangedJobs: (summaryDiff.unchangedJobs || []).slice(0, 30),
  });
}

function validateLocales() {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_GIORGIO_ARMANI_STRICT',
    label: COMPANY_NAME,
    dataJobsPath: DATA_JOBS,
    isTargetJob,
    locales: LOCALES,
    isTrustedDomain,
    untrustedDomainReason: 'url_not_armani_domain',
    failWhenNoJobs: false,
    noJobsMessage: 'No Giorgio Armani Swiss jobs found (this may be normal — positions fluctuate).',
    detectSourceLang: (text) => detectLang(text, 'en'),
  });
}

async function main() {
  setCrawlerStartTime();
  const summaryCounts = {
    discovered: null,
    parsed: null,
    lastFetchOutcome: null,
    abortKind: null,
  };
  registerCrawlerSummaryGuard(COMPANY_KEY, 'giorgio-armani', summaryCounts);
  console.log('═══════════════════════════════════════════════');
  console.log('  Giorgio Armani — Dedicated Crawler');
  console.log('═══════════════════════════════════════════════');
  console.log(`  Careers page: ${CAREERS_URL}`);
  console.log(`  SuccessFactors company: ${SF_COMPANY_ID}`);
  console.log(`  Headless browser: ${HEADLESS ? 'on' : 'off'}\n`);

  const discoveries = await discoverSwissJobs(summaryCounts);

  // Transient browser/site failure → discoverSwissJobs returned null. Preserve
  // the existing dataset untouched rather than wiping target jobs on a bad run.
  if (discoveries === null) {
    console.log('⏩ Skipping Giorgio Armani update — listing unavailable this run.');
    validateLocales();
    return;
  }

  const authoritativeEmpty = discoveries.length === 0 && Boolean(summaryCounts.swissEmptyProof);
  if (discoveries.length === 0 && !authoritativeEmpty) {
    summaryCounts.abortKind ||= 'no-jobs-parsed';
    return;
  }

  const priorSwissJobs = authoritativeEmpty
    ? readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS).filter(isTargetJob)
    : [];
  const jobs = [];
  for (const disc of discoveries) {
    console.log(`  📄 Processing: ${disc.title} (${disc.reqId})`);
    jobs.push(await buildGiorgioArmaniJob(disc));
  }

  const { total, added, updated, diff} = mergeJobs(jobs);
  updateAdapterConfig(jobs);

  console.log('\n🌐 Running locale fill for Giorgio Armani jobs...');
  await translateMissingJobLocales({
    dataJobsPath: DATA_JOBS,
    isTargetJob,
  });

  validateLocales();
  console.log(`\n✅ Giorgio Armani crawler complete (${total} jobs, added=${added}, updated=${updated}).`);

  // Write per-crawler slice and reassemble global dataset
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isTargetJob) : [];
  if (authoritativeEmpty && priorSwissJobs.length) {
    archiveRemovedJobsToSlice(priorSwissJobs, COMPANY_KEY);
  }
  writeJobsCrawlerSlice(COMPANY_KEY, _sliceJobs, { skipShrinkGuard: authoritativeEmpty });
  writeGiorgioArmaniSummary({ counts: summaryCounts, sliceJobs: _sliceJobs, diff });
  await assembleJobsDataset();
}

main().catch((err) => exitCrawlerOnError(err, 'Giorgio Armani'));
