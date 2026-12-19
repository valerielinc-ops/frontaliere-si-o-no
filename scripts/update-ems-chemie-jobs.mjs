#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * Dedicated EMS-Chemie AG crawler runner.
 *
 * Source:
 *   https://www.ems-group.com/en/career/job-vacancies/
 *
 * EMS-Chemie AG is the world's leading producer of high-performance polyamides,
 * headquartered in Domat/Ems (Graubünden) with ~3000 employees globally.
 * This crawler is tied to the company's own career portal and Swiss sites; it
 * is not a national employer-search crawler.
 *
 * This script:
 *   1. Fetches the career page HTML.
 *   2. Parses job listings using the dedicated parser.
 *   3. Fetches detail pages for additional content.
 *   4. Merges discovered jobs into data/jobs.json.
 *   5. Updates the adapter config.
 *   6. Runs the shared base crawler for AI localization.
 *   7. Post-processes and validates.
 */
import { mergeSourcePostingDates } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { exitCrawlerOnError, fetchHtml as templateFetchHtml } from './lib/crawler-template.mjs';
import { fileURLToPath } from 'node:url';
import {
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
  markCrawlerSummaryAbortKind,
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import {
  runDedicatedBaseCrawler,
  validateDedicatedLocaleCoverage,
  detectLang,
  deriveLocalizedSlug,
  normalize,
  normalizeKey,
mergeLocaleTextMap,
  captureLostSlugs,
} from './lib/dedicated-crawler-common.mjs';
import {
  parseListingPage,
  parsePortalDetailPage,
  isForeignPortalListing,
  isForeignPortalDetail,
  buildJob,
} from './lib/ems-chemie-job-parser.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
import { writeJsonAtomic as writeJson } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { meetsSourceBodyFloor } from './lib/source-body-floor.mjs';

/* ── Constants ─────────────────────────────────────────────── */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ADAPTERS_DIR = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters');

const COMPANY_KEY = 'ems-chemie';
// Per-crawler-scoped scratch path — matches what runDedicatedBaseCrawler
// defaults to internally for a single-key run, so this script's own
// pre/post-crawl reads see the shared engine's actual output instead of the
// gitignored, CI-absent, cross-process-racy shared data/jobs.json (bug class
// of #3775/#3768).
const DATA_JOBS = crawlerScratchPathFor(COMPANY_KEY);
const PUBLIC_DATA_JOBS = `${DATA_JOBS}.public.json`;
const COMPANY_NAME = 'EMS-Chemie AG';
const CAREER_CENTER_PAGE_SIZE = 10;
const CAREER_CENTER_MAX_PAGES = 21;
const COMPANY_HOST = 'www.ems-group.com';
/**
 * EMS-Group moved their job listings to a dedicated career portal.
 * The old static page at ems-group.com/en/career/job-vacancies/ loads
 * content dynamically and returns empty HTML to crawlers.
 * We try the portal first, then fall back to legacy URLs.
 */
const CAREERS_URLS = [
  'https://jobs.ems-group.com/',
  'https://www.ems-group.com/en/career/job-vacancies/',
  'https://www.ems-group.com/de/karriere/offene-stellen/',
];
const CAREERS_URL = CAREERS_URLS[0];
const LOCALES = ['it', 'en', 'de', 'fr'];
const UA = process.env.JOBS_CRAWLER_USER_AGENT || 'Mozilla/5.0 (compatible; FrontaliereBot/1.0; +https://frontaliereticino.ch/)';

/* ── Matcher ───────────────────────────────────────────────── */
export function isCompanyJob(job) {
  const key = normalizeKey(job?.companyKey || job?.company || '');
  const company = normalize(job?.company || '');
  const url = String(job?.url || '').trim();
  const host = (() => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } })();
  return (
    key === COMPANY_KEY ||
    key.includes('ems-chemie') ||
    key.includes('ems-group') ||
    company.includes('ems-chemie') ||
    company.includes('ems group') ||
    host === COMPANY_HOST ||
    host === 'ems-group.com'
  );
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === COMPANY_HOST || host === 'ems-group.com' || host === 'jobs.ems-group.com';
  } catch { return false; }
}

// Exported for regression tests exercising the exact validateDedicatedLocaleCoverage()
// call-site wiring below (locales list + strict env var name) without duplicating it.
export { COMPANY_KEY, COMPANY_NAME, LOCALES };

/* ── Fetch ─────────────────────────────────────────────────── */
async function fetchHtml(url, timeoutMs = 15000) {
  return templateFetchHtml(url, { timeoutMs, headers: { Accept: 'text/html', 'User-Agent': UA } });
}

/**
 * The jobs.ems-group.com "careercenter" portal paginates 10 jobs per page.
 * The listing page has no page-2 GET URL — the pagination widget
 * (`sendPagination(offset)`) self-submits `<form id="careercenter-form"
 * method="post">` with a hidden `offset` field (0, 10, 20, ...). Without
 * following this, only page 1 (10 jobs) is ever discovered even when more
 * jobs exist on later pages (confirmed: page offset=10 returns 3 more jobs
 * for a real total of 13).
 */
async function fetchEmsPage(offset, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(CAREERS_URL, {
      method: 'POST',
      headers: {
        Accept: 'text/html',
        'User-Agent': UA,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: `offset=${offset}`,
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status} while fetching EMS offset=${offset}.`);
      err.status = res.status;
      throw err;
    }
    return await res.text();
  } catch (err) {
    console.warn(`  ⚠️ Failed to fetch offset=${offset}: ${err?.message || err}`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function validateEmsPortalListingPage(html, listings, offset) {
  const formCount = [...String(html || '').matchAll(/<form\b[^>]*\bid=["']careercenter-form["'][^>]*>/gi)].length;
  if (formCount !== 1) {
    throw new Error(`EMS careercenter page at offset=${offset} has ${formCount} expected listing forms.`);
  }

  const source = String(html || '');
  const cardIds = [];
  const divStack = [];
  const divTagRe = /<div\b[^>]*>|<\/div\s*>/gi;
  let divTag;
  while ((divTag = divTagRe.exec(source)) !== null) {
    if (/^<\//.test(divTag[0])) {
      const open = divStack.pop();
      if (!open) throw new Error(`EMS careercenter page at offset=${offset} has an unmatched div close tag.`);
      if (open.isJobCard) {
        const ids = [...new Set(
          [...source.slice(open.contentStart, divTag.index).matchAll(/<a\b[^>]+href="(?:https?:\/\/jobs\.ems-group\.com)?\/offene-stellen\/[^\"]+\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"[^>]*>/gi)]
            .map((match) => match[1].toLowerCase()),
        )];
        if (ids.length !== 1) {
          throw new Error(`EMS careercenter card at offset=${offset} has ${ids.length} distinct requisition IDs.`);
        }
        cardIds.push(ids[0]);
      }
    } else {
      const className = divTag[0].match(/\bclass=["']([^"']*)["']/i)?.[1] || '';
      divStack.push({ isJobCard: /(?:^|\s)job(?:\s|$)/i.test(className), contentStart: divTag.index + divTag[0].length });
    }
  }
  if (divStack.some((entry) => entry.isJobCard)) {
    throw new Error(`EMS careercenter page at offset=${offset} has an unclosed job card.`);
  }

  const sourceIds = [...new Set(
    [...source.matchAll(/<a\b[^>]+href="(?:https?:\/\/jobs\.ems-group\.com)?\/offene-stellen\/[^\"]+\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"[^>]*>/gi)]
      .map((match) => match[1].toLowerCase()),
  )];
  if (new Set(cardIds).size !== cardIds.length) {
    throw new Error(`EMS careercenter page at offset=${offset} repeats a requisition ID across job cards.`);
  }
  if (sourceIds.length !== cardIds.length || sourceIds.some((id) => !cardIds.includes(id))) {
    throw new Error(`EMS careercenter page at offset=${offset} has ${sourceIds.length} source IDs across ${cardIds.length} job cards.`);
  }
  const parsedIds = new Set();
  for (const listing of listings) {
    const id = String(listing?.url || '').match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)?.[0]?.toLowerCase();
    if (!id) throw new Error(`EMS primary listing at offset=${offset} returned a non-portal row.`);
    if (parsedIds.has(id)) throw new Error(`EMS careercenter parser repeated requisition ${id} at offset=${offset}.`);
    parsedIds.add(id);
  }
  if (cardIds.length !== parsedIds.size || cardIds.some((id) => !parsedIds.has(id))) {
    throw new Error(`EMS careercenter page at offset=${offset} has ${cardIds.length} job cards but ${parsedIds.size} parsed jobs.`);
  }
  if (cardIds.length === 0 && !/\b(?:no\s+(?:open\s+)?(?:jobs?|vacancies?|positions?)|keine\s+(?:offenen\s+)?stellen(?:angebote)?|aucun\s+(?:poste|emploi)|aucune\s+(?:offre|vacance))\b/i.test(source.replace(/<[^>]+>/g, ' '))) {
    throw new Error(`EMS careercenter page at offset=${offset} has no listings or explicit empty-state evidence.`);
  }
  if (cardIds.length > CAREER_CENTER_PAGE_SIZE) {
    throw new Error(`EMS careercenter returned ${cardIds.length} jobs for a ${CAREER_CENTER_PAGE_SIZE}-job page.`);
  }

  return cardIds;
}

const DETAIL_DELAY_MS = 300;

/**
 * Read one careercenter vacancy page. An unreadable or unparseable Swiss
 * detail invalidates the source snapshot, so fetch and parse errors propagate.
 */
async function fetchPortalDetail(url, timeoutMs) {
  try {
    const html = await fetchHtml(url, timeoutMs);
    const detail = parsePortalDetailPage(html);
    if (!detail) throw new Error('EMS careercenter detail page did not match the vacancy template.');
    return detail;
  } catch (err) {
    console.warn(`  ⚠️ Detail fetch failed for ${url}: ${err?.message || err}`);
    throw err;
  }
}

export async function fetchJobs() {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 15000;
  console.log(`🔍 Fetching ${COMPANY_NAME} career page...`);

  // Try each career URL until one returns job listings
  let allListings = [];
  let observedAt = null;
  for (const url of CAREERS_URLS) {
    let html;
    try {
      html = await fetchHtml(url, timeoutMs);
    } catch (err) {
      console.warn(`  ⚠️ Failed to fetch ${url}: ${err?.message || err}`);
      if (url === CAREERS_URL) throw err;
      continue;
    }

    const rawListings = parseListingPage(html);
    console.log(`  📋 ${url} → ${rawListings.length} listing(s)`);
    let firstPageIds = null;
    if (url === CAREERS_URL) {
      firstPageIds = validateEmsPortalListingPage(html, rawListings, 0);
    }
    if (rawListings.length === 0) {
      if (url === CAREERS_URL) {
        // A careercenter form plus explicit empty-state text is exact evidence
        // that the current source set is empty; do not substitute a legacy page.
        observedAt = new Date();
        allListings = [];
        break;
      }
      continue;
    }

    // This timestamp belongs to the successful source observation; the
    // parser never derives crawl freshness from the posting date.
    observedAt = new Date();
    allListings = rawListings;
    if (url === CAREERS_URL) {
      const seenPortalIds = new Set(firstPageIds);
      let complete = firstPageIds.length < CAREER_CENTER_PAGE_SIZE;
      for (let page = 1; !complete && page < CAREER_CENTER_MAX_PAGES; page += 1) {
        const offset = page * CAREER_CENTER_PAGE_SIZE;
        const pageHtml = await fetchEmsPage(offset, timeoutMs);
        const pageListings = parseListingPage(pageHtml);
        const pageIds = validateEmsPortalListingPage(pageHtml, pageListings, offset);
        console.log(`  📋 ${url} (offset=${offset}) → ${pageListings.length} listing(s)`);

        for (const id of pageIds) {
          if (seenPortalIds.has(id)) {
            throw new Error(`EMS careercenter repeated requisition ${id} while paginating at offset=${offset}.`);
          }
          seenPortalIds.add(id);
        }
        allListings.push(...pageListings);
        if (pageIds.length < CAREER_CENTER_PAGE_SIZE) complete = true;
      }
      if (!complete) {
        throw new Error(`EMS careercenter pagination reached the ${CAREER_CENTER_MAX_PAGES}-page safety cap before a short final page.`);
      }
    }
    break;
  }

  if (allListings.length === 0) {
    console.log('ℹ️  No job listings found on any career page URL.');
    return [];
  }

  const jobs = [];
  for (const listing of allListings) {
    // The careercenter lists EMS's German sites (Groß-Umstadt, DEU) next to
    // the Swiss ones. They used to be published under the Domat/Ems seat with
    // an invented Italian blurb; they are not Swiss vacancies at all.
    if (isForeignPortalListing(listing)) {
      console.log(`  ⏭️  Skipped non-Swiss vacancy: ${listing.title} (${listing.location}, ${listing.countryCode})`);
      continue;
    }
    // The vacancy body lives on the detail page only. Without this fetch
    // every job carried an invented seat blurb instead of its tasks, profile
    // and benefits (audit run 36528331656: 312-363 published characters
    // against ~3k on the source page). Without a body the listing is not
    // published (issue 5253).
    if (!/\/offene-stellen\//.test(listing.url)) {
      throw new Error(`EMS Swiss listing ${listing.url} does not point to a careercenter vacancy detail.`);
    }
    const detail = await fetchPortalDetail(listing.url, Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 15000);
    if (isForeignPortalDetail(detail)) {
      console.log(`  ⏭️  Skipped non-Swiss vacancy: ${listing.title} (${detail.locality}, ${detail.country})`);
      await new Promise((resolve) => setTimeout(resolve, DETAIL_DELAY_MS));
      continue;
    }
    const detailDescription = String(detail.description || '').trim();
    if (!meetsSourceBodyFloor(detailDescription)) {
      throw new Error(`EMS Swiss listing ${listing.url} has no publishable vacancy body.`);
    }
    const job = buildJob({
      ...listing,
      crawlObservedAt: observedAt,
      description: detailDescription,
      sourceLang: detailDescription ? detectLang(detailDescription, 'de') : undefined,
      datePosted: listing.datePosted || detail?.datePosted || '',
      employmentType: detail?.employmentType || listing.employmentType,
    });
    if (!job) throw new Error(`EMS Swiss listing ${listing.url} could not be built for publication.`);
    console.log(`  ✅ ${job.title} (${job.location})`);
    jobs.push(job);
    await new Promise((resolve) => setTimeout(resolve, DETAIL_DELAY_MS));
  }
  console.log(`📋 Total unique ${COMPANY_NAME} jobs discovered: ${jobs.length}`);
  return jobs;
}

/* ── Merge ─────────────────────────────────────────────────── */

function jobMatchKey(job = {}) {
  return extractStableJobId(job.url) || String(job.slug || '').trim().toLowerCase();
}

function mergeJobs(discoveredJobs) {
  const existing = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS);
  const nonTargetJobs = existing.filter((job) => !isCompanyJob(job));
  const targetExisting = existing.filter(isCompanyJob);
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
      titleByLocale: mergeLocaleTextMap(prev.titleByLocale, job.titleByLocale, 3),
      descriptionByLocale: mergeLocaleTextMap(prev.descriptionByLocale, job.descriptionByLocale, 30, job.sourceLang),
      slugByLocale: mergeLocaleTextMap(prev.slugByLocale, job.slugByLocale, 3),
      salaryMin: prev.salaryMin || job.salaryMin,
      salaryMax: prev.salaryMax || job.salaryMax,
      currency: prev.currency || job.currency,
      sourceLang: prev.sourceLang || job.sourceLang,
      needsRetranslation: prev.needsRetranslation ?? job.needsRetranslation,
    };
    captureLostSlugs(merged, prev.slugByLocale, prev.slug, 20);
    return merged;
  });

  const allJobs = [...nonTargetJobs, ...mergedTarget];
  writeJson(DATA_JOBS, allJobs);
  if (fs.existsSync(PUBLIC_DATA_JOBS)) writeJson(PUBLIC_DATA_JOBS, allJobs);

  const afterSnapshot = snapshotJobSlugs(mergedTarget);
  const diff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(diff, COMPANY_NAME);
  writeCrawlChangeSummaryToGH(diff, COMPANY_NAME);

  console.log(`  ➕ Added: ${added}\n  🔄 Updated: ${updated}\n  ➖ Removed: ${targetExisting.length - updated}\n  📦 Total: ${mergedTarget.length}`);
  return { total: mergedTarget.length, added, updated, diff };
}

/* ── Adapter ───────────────────────────────────────────────── */
function updateAdapterConfig(seedUrls) {
  const adapterPath = path.join(ADAPTERS_DIR, `${COMPANY_KEY}.json`);
  let adapter = {};
  try { adapter = JSON.parse(fs.readFileSync(adapterPath, 'utf-8')); } catch { /* first run */ }
  const seedMetaByUrl = {};
  for (const url of seedUrls) seedMetaByUrl[url] = { company: COMPANY_NAME, companyDomain: 'ems-group.com' };
  adapter = { ...adapter, companyKey: COMPANY_KEY, companyName: COMPANY_NAME, companyHost: COMPANY_HOST, enabled: true, priority: 10, crawlerModes: ['html'], seedUrls, seedMetaByUrl, notes: 'Career-portal HTML crawler tied to EMS-Chemie/EFTEC Swiss sites, centered on the Domat/Ems (GR) company seat; not a national employer search.', updatedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(adapterPath), { recursive: true });
  fs.writeFileSync(adapterPath, `${JSON.stringify(adapter, null, 2)}\n`, 'utf-8');
  console.log(`📝 Adapter updated: ${adapterPath}`);
}

/* ── Base crawler ──────────────────────────────────────────── */
async function runBaseCrawler() {
  console.log('🚀 Running shared crawler for AI localization...');
  await runDedicatedBaseCrawler({ root: ROOT, companyKeys: COMPANY_KEY, disableWorkdayForce: true, localizeExistingOnly: true, forceLocalizationWhenAiEnabledOnly: true });
}

/* ── Post-processing ───────────────────────────────────────── */
function postProcess() {
  if (!fs.existsSync(DATA_JOBS)) return;
  const jobs = readJsonFile(DATA_JOBS);
  if (!Array.isArray(jobs)) return;
  let changed = false;
  const seenKeys = new Map();
  const processed = jobs.filter((job) => {
    if (!isCompanyJob(job)) return true;
    if (job.company !== COMPANY_NAME) { job.company = COMPANY_NAME; changed = true; }
    if (job.companyKey !== COMPANY_KEY) { job.companyKey = COMPANY_KEY; changed = true; }
    const dedupKey = String(job.url || '').toLowerCase().replace(/\/+$/, '') || normalizeKey(job.slug || job.title || '');
    if (seenKeys.has(dedupKey)) return false;
    seenKeys.set(dedupKey, true);
    return true;
  });
  if (changed || processed.length !== jobs.length) {
    writeJson(DATA_JOBS, processed);
    if (fs.existsSync(PUBLIC_DATA_JOBS)) writeJson(PUBLIC_DATA_JOBS, processed);
    console.log(`🔧 Post-processed: ${jobs.length} → ${processed.length} jobs`);
  }
}

/* ── Main ──────────────────────────────────────────────────── */
async function main() {
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(COMPANY_KEY, COMPANY_NAME);
  console.log('═══════════════════════════════════════════════');
  console.log(`  ${COMPANY_NAME} — Dedicated Crawler`);
  console.log('═══════════════════════════════════════════════');

  const discoveredJobs = await fetchJobs();
  let diff = { newJobs: [], updatedJobs: [], removedJobs: [], unchangedCount: 0, unchangedJobs: [] };
  if (discoveredJobs.length === 0) {
    markCrawlerSummaryAbortKind('no-jobs-parsed');
    console.log('ℹ️  No job listings found — skipping crawl.');
    return;
  }

  const seedUrls = discoveredJobs.map((j) => j.url);
  const mergeResult = mergeJobs(discoveredJobs);
  diff = mergeResult.diff;
  updateAdapterConfig(seedUrls);
  await runBaseCrawler();
  postProcess();

  // Stats
  if (fs.existsSync(DATA_JOBS)) {
    const jobs = readJsonFile(DATA_JOBS);
    const companyJobs = Array.isArray(jobs) ? jobs.filter(isCompanyJob) : [];
    console.log(`\n🏦 Total ${COMPANY_NAME} jobs: ${companyJobs.length}`);
    for (const j of companyJobs) console.log(`  • ${j.title} (${j.location})`);
  }

  validateDedicatedLocaleCoverage({ strictEnvVar: 'JOBS_EMS_CHEMIE_STRICT', label: COMPANY_NAME, dataJobsPath: DATA_JOBS, isTargetJob: isCompanyJob, locales: LOCALES, isTrustedDomain, untrustedDomainReason: 'url_not_ems_group_domain', failWhenNoJobs: false, noJobsMessage: `No ${COMPANY_NAME} jobs found — the company may not have active openings.` });

  console.log(`✅ ${COMPANY_NAME} crawler complete.`);

  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isCompanyJob) : [];
  writeJobsCrawlerSlice(COMPANY_KEY, _sliceJobs, { observedJobs: discoveredJobs });
  writeSummaryCrawlerSlice({ key: COMPANY_KEY, label: COMPANY_NAME, generatedAt: new Date().toISOString(), total: _sliceJobs.length, newCount: diff.newJobs.length, updatedCount: diff.updatedJobs.length, removedCount: diff.removedJobs.length, unchangedCount: diff.unchangedCount, durationMs: _durationMs, avgDurationMs: _durationMs, durationHistory: [_durationMs], newJobs: diff.newJobs.slice(0, 30), updatedJobs: diff.updatedJobs.slice(0, 30), removedJobs: diff.removedJobs.slice(0, 30), unchangedJobs: (diff.unchangedJobs || []).slice(0, 30) });
  await assembleJobsDataset();
}

const isDirectRun = process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();
if (isDirectRun) { main().catch((err) => exitCrawlerOnError(err, COMPANY_NAME)); }
