#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
/**
 * Dedicated PKB Private Bank crawler runner.
 *
 * PKB Private Bank SA uses the Arca24 recruitment ATS at
 * https://careers.pkb.ch/jobs.php (same ATS backend as LIS Lugano Istituti
 * Sociali). This crawler was previously retired (#222) after repeatedly
 * returning 0 jobs — root cause: the listing page requires a bot-recognised
 * User-Agent (containing "Slackbot") plus `?custom2=Yes&source=direct` query
 * params to skip Arca24's JS-redirect bounce page and return real HTML. See
 * scripts/lib/pkb-private-bank-job-parser.mjs for full detail.
 */
import fs from 'node:fs';
import path from 'node:path';
import { exitCrawlerOnError } from './lib/crawler-template.mjs';
import { abortKindForFetchOutcome } from './lib/crawler-fetch-outcome.mjs';
import { fileURLToPath } from 'node:url';
import { safeLocationToken } from './lib/safe-location-token.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { printPublishedJobUrls, writeJobsSummary, snapshotJobSlugs, computeCrawlDiff, printCrawlChangeSummary, writeCrawlChangeSummaryToGH, setCrawlerStartTime, getCrawlerElapsedMs } from './jobs-url-helper.mjs';
import {
  writeJobsCrawlerSliceVerified,
  writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard,
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import {
  runDedicatedBaseCrawler,
  validateDedicatedLocaleCoverage,
  detectLang,
  deriveLocalizedSlug,
  mergePreserveLocaleData,
} from './lib/dedicated-crawler-common.mjs';
import {
  fetchPkbJobUrls,
  fetchPkbDetailPage,
  buildPkbJob,
  PKB_KEY,
  COMPANY_NAME,
  COMPANY_DOMAIN,
  extractPkbJobId,
  extractExactPkbSourceId,
  dropPkbFabricatedText,
} from './lib/pkb-private-bank-job-parser.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { rewritePreparedStoredJobs } from './lib/stored-jobs-soft-exit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
// Per-crawler-scoped scratch path — matches what runDedicatedBaseCrawler
// defaults to internally for a single-key run (see corner-banca/dic-sa
// runners for the same pattern; bug class of #3775/#3768).
const DATA_JOBS = crawlerScratchPathFor(PKB_KEY);
const PUBLIC_DATA_JOBS = `${DATA_JOBS}.public.json`;

// ──────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────

function normalizeKey(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function isPkbJob(job) {
  const key = normalizeKey(job?.companyKey || job?.company || '');
  const url = String(job?.url || '').toLowerCase();
  const host = (() => {
    try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
  })();
  return key.includes(PKB_KEY) || host.includes('pkb.ch');
}

function isTrustedPkbDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host.endsWith('pkb.ch');
  } catch {
    return false;
  }
}

// ──────────────────────────────────────────────────────────────
// Fetch + parse
// ──────────────────────────────────────────────────────────────

async function fetchAndParsePkbJobs(summaryCounts = null) {
  console.log(`🏦 Fetching ${COMPANY_NAME} jobs from Arca24 (${COMPANY_DOMAIN})...`);
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;

  const {
    jobs: listingJobs,
    attempted,
    succeeded,
    failed,
    fetchOutcome,
    authoritativeEmptySnapshot,
    authoritativeEmptyEvidence,
    declaredTotal,
    coverageComplete,
    coverage,
  } = await fetchPkbJobUrls({ timeoutMs });
  if (summaryCounts) {
    summaryCounts.discovered = listingJobs.length;
    summaryCounts.lastFetchOutcome = fetchOutcome;
    summaryCounts.authoritativeEmptySnapshot = authoritativeEmptySnapshot === true;
    summaryCounts.authoritativeEmptyEvidence = authoritativeEmptyEvidence || null;
    summaryCounts.sourceCoverage = coverage;
  }
  console.log(
    `  📦 Arca24 coverage: pages=${succeeded}/${attempted}, declared=${declaredTotal ?? 'unknown'}, ` +
    `urls=${coverage?.uniqueUrls ?? listingJobs.length}, ids=${coverage?.uniqueIds ?? 0}, complete=${coverageComplete}`,
  );
  if (!coverageComplete) {
    if (summaryCounts) {
      summaryCounts.parsed = 0;
      summaryCounts.abortKind = failed > 0
        ? abortKindForFetchOutcome(fetchOutcome) ?? 'connection-level-fetch'
        : 'incomplete-source-coverage';
    }
    throw new Error(
      `PKB Arca24 listing coverage is incomplete (${coverage?.reasons?.join(', ') || fetchOutcome}); ` +
      'refusing to merge or publish the partial snapshot.',
    );
  }
  if (authoritativeEmptySnapshot) {
    if (summaryCounts) {
      summaryCounts.parsed = 0;
      summaryCounts.abortKind = null;
      summaryCounts.sourceCoverage = {
        ...coverage,
        detailsParsed: 0,
        detailsBuilt: 0,
        complete: true,
      };
    }
    return [];
  }

  const parsedJobs = [];
  let parsedDetailCount = 0;
  const detailFailures = [];
  const builtIds = new Set();
  for (const listingJob of listingJobs) {
    // eslint-disable-next-line no-await-in-loop
    const detail = await fetchPkbDetailPage(listingJob.url, { timeoutMs });
    if (!detail) {
      detailFailures.push(listingJob.url);
      console.warn(`  ⚠️ PKB detail did not parse: ${listingJob.url}`);
      continue;
    }
    parsedDetailCount += 1;
    if (!listingJob.id || detail.sourceId !== listingJob.id) {
      detailFailures.push(listingJob.url);
      console.warn(
        `  ⚠️ PKB detail identity mismatch `
        + `(requested=${listingJob.id || 'missing'}, attested=${detail.sourceId || 'missing'}): ${listingJob.url}`,
      );
      continue;
    }
    const job = buildPkbJob(listingJob.url, detail);
    const jobId = job ? extractPkbJobId(job.url) : '';
    if (!job || jobId !== listingJob.id || builtIds.has(jobId)) {
      detailFailures.push(listingJob.url);
      console.warn(`  ⚠️ PKB detail did not build with source ID ${listingJob.id}: ${listingJob.url}`);
      continue;
    }
    builtIds.add(jobId);
    job.sourceLang = detectLang(job.description || job.title, 'it');
    job.crawledAt = new Date().toISOString();
    parsedJobs.push(job);
    console.log(`  ✅ ${job.title} — ${job.location} (${job.canton})`);
  }
  console.log(`✅ Parsed ${COMPANY_NAME} jobs: ${parsedJobs.length}`);
  const sourceCoverage = {
    ...coverage,
    detailsParsed: parsedDetailCount,
    detailsBuilt: parsedJobs.length,
    complete: detailFailures.length === 0
      && parsedDetailCount === declaredTotal
      && parsedJobs.length === declaredTotal
      && builtIds.size === declaredTotal,
    reasons: [...(coverage?.reasons || [])],
  };
  if (detailFailures.length > 0) sourceCoverage.reasons.push('detail-parse-or-build-failed');
  if (!sourceCoverage.complete && !sourceCoverage.reasons.includes('detail-count-mismatch')) {
    sourceCoverage.reasons.push('detail-count-mismatch');
  }
  if (summaryCounts) {
    summaryCounts.parsed = parsedJobs.length;
    summaryCounts.sourceCoverage = sourceCoverage;
    summaryCounts.lastFetchOutcome = fetchOutcome;
    summaryCounts.abortKind = sourceCoverage.complete ? null : 'incomplete-detail-coverage';
  }
  if (!sourceCoverage.complete) {
    throw new Error(
      `PKB Arca24 detail coverage is incomplete (${sourceCoverage.reasons.join(', ')}); ` +
      'refusing to merge or publish the partial snapshot.',
    );
  }
  return parsedJobs;
}

// ──────────────────────────────────────────────────────────────
// Merge & write
// ──────────────────────────────────────────────────────────────

function writeJobsFiles(jobs) {
  writeJsonAtomic(DATA_JOBS, jobs);
  if (fs.existsSync(PUBLIC_DATA_JOBS)) {
    writeJsonAtomic(PUBLIC_DATA_JOBS, jobs);
  }
}

function exactPkbIds(jobs) {
  const ids = new Set();
  for (const job of jobs) {
    const id = extractExactPkbSourceId(job?.url);
    if (!id || ids.has(id)) {
      throw new Error('PKB Arca24 posting identity is missing or ambiguous; retaining the committed slice.');
    }
    ids.add(id);
  }
  return ids;
}

export function planPkbAuthoritativeSnapshot(priorJobs, parsedJobs, coverage) {
  if (coverage?.complete !== true || parsedJobs.length === 0
      || coverage.declaredTotal !== parsedJobs.length
      || coverage.detailsParsed !== parsedJobs.length || coverage.detailsBuilt !== parsedJobs.length) {
    throw new Error('PKB Arca24 snapshot is incomplete; retaining the committed slice.');
  }
  const activeSourceIds = exactPkbIds(parsedJobs);
  exactPkbIds(priorJobs);
  const pkbExisting = structuredClone(priorJobs);
  const fabricatedFossils = pkbExisting.filter((job) => dropPkbFabricatedText(job)).length;
  if (fabricatedFossils > 0) console.log(`  🧹 Removed the former crawler-written description from ${fabricatedFossils} stored PKB Private Bank job(s); they will be retranslated`);

  const observed = parsedJobs.map((job) => ({
    ...job, location: safeLocationToken(job.location, job.location || 'Lugano'),
  }));
  const mergedJobs = mergePreserveLocaleData(pkbExisting, observed, {
    matchKey: (job) => extractExactPkbSourceId(job?.url),
    retainMissingJobs: false,
  }).sort(
    (a, b) => String(b.postedDate || '').localeCompare(String(a.postedDate || ''))
  );
  return { mergedJobs, activeSourceIds };
}


export async function writePkbAuthoritativeSlice(jobs, priorJobs, activeSourceIds) {
  exactPkbIds(priorJobs);
  const assertObservedIds = (rows) => {
    const ids = exactPkbIds(rows);
    if (ids.size !== activeSourceIds.size || [...activeSourceIds].some((id) => !ids.has(id))) {
      throw new Error(`PKB post-processing changed the complete Arca24 source coverage: `
        + `declared=${activeSourceIds.size}, prepared=${rows.length}, uniqueIds=${ids.size}`);
    }
  };
  assertObservedIds(jobs);
  const housekeepingProof = priorJobs
    .filter((job) => !activeSourceIds.has(extractExactPkbSourceId(job.url)))
    .map((job) => ({ job, definitive: true, reason: 'absent-from-complete-arca24-snapshot' }));
  return writeJobsCrawlerSliceVerified(PKB_KEY, jobs, {
    isTargetJob: isPkbJob,
    housekeepingProof,
    validateFinalJobs: assertObservedIds,
    // Use the atomic archive path with the active route owners available,
    // so a prior requisition cannot claim a different active requisition's URL.
    projectArchiveRow: (row) => row,
  });
}

// ──────────────────────────────────────────────────────────────
// Validation
// ──────────────────────────────────────────────────────────────

function validatePkbLocaleCoverage() {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_PKB_STRICT',
    label: 'PKB',
    dataJobsPath: DATA_JOBS,
    isTargetJob: isPkbJob,
    failOnMissingJobsFile: true,
    failWhenNoJobs: true,
    noJobsMessage: 'No PKB Private Bank jobs found after crawl.',
    detectSourceLang: (text) => detectLang(text, 'it'),
    deriveSlug: deriveLocalizedSlug,
    isTrustedDomain: isTrustedPkbDomain,
    untrustedDomainReason: 'untrusted_domain_for_pkb_job',
  });
}

async function runBaseCrawler() {
  console.log('🚀 Running shared crawler for AI localization...');
  await runDedicatedBaseCrawler({
    root: ROOT,
    companyKeys: PKB_KEY,
    disableWorkdayForce: true,
    localizeExistingOnly: true,
    dataJobsPath: DATA_JOBS,
    forceLocalizationWhenAiEnabledOnly: true,
  });
}

// ──────────────────────────────────────────────────────────────
// Main
// ──────────────────────────────────────────────────────────────

// The zero-job exits keep the stored slice: remove from it the text the
// crawler once wrote, as the merge does (stored-jobs-soft-exit.mjs).
function cleanStoredJobsOnSoftExit() {
  return rewritePreparedStoredJobs({
    prepare: (jobs) => { for (const job of jobs) dropPkbFabricatedText(job); },
    storedJobs: readExistingCrawlerJobs(PKB_KEY, DATA_JOBS).filter(isPkbJob),
    companyKey: PKB_KEY,
    companyLabel: COMPANY_NAME,
    write: (jobs, options) => writeJobsCrawlerSliceVerified(PKB_KEY, jobs, options),
  });
}

/**
 * Retire the previous PKB slice only when Arca24 positively declared that the
 * tenant has no open offers. A parser miss continues through the soft-exit
 * path above and keeps the live slice intact.
 */
async function publishAuthoritativeEmptySnapshot(beforeSnapshot, evidence, sourceCoverage, summaryCounts) {
  const emptyDiff = computeCrawlDiff(beforeSnapshot, new Map());
  const sliceWrite = await writeJobsCrawlerSliceVerified(PKB_KEY, [], {
    isTargetJob: isPkbJob,
    preserveExistingSlugs: true,
    validate: async (candidates) => candidates.map((candidate) => {
      const sourceId = extractExactPkbSourceId(candidate.url);
      if (!sourceId) {
        return {
          id: candidate.id,
          valid: true,
          reason: 'prior-pkb-source-id-unverifiable',
        };
      }
      return {
        id: candidate.id,
        valid: false,
        definitive: true,
        reason: 'absent-from-complete-empty-arca24-snapshot',
      };
    }),
  });
  const archived = sliceWrite.archived ?? 0;
  writeJsonAtomic(DATA_JOBS, []);
  if (fs.existsSync(PUBLIC_DATA_JOBS)) writeJsonAtomic(PUBLIC_DATA_JOBS, []);
  printCrawlChangeSummary(emptyDiff, 'PKB');
  writeCrawlChangeSummaryToGH(emptyDiff, 'PKB');

  const durationMs = getCrawlerElapsedMs();
  registerCrawlerSummaryGuard(PKB_KEY, 'PKB', summaryCounts);
  writeSummaryCrawlerSlice({
    key: PKB_KEY,
    label: 'PKB',
    generatedAt: new Date().toISOString(),
    total: 0,
    discovered: 0,
    parsed: 0,
    written: 0,
    lastFetchOutcome: 'filtered_empty',
    abortKind: null,
    authoritativeEmptySnapshot: true,
    authoritativeSnapshotVerified: true,
    authoritativeEmptyEvidence: evidence,
    sourceCoverage,
    newCount: 0,
    updatedCount: 0,
    removedCount: emptyDiff.removedJobs.length,
    unchangedCount: 0,
    durationMs,
    avgDurationMs: durationMs,
    durationHistory: [durationMs],
    newJobs: [],
    updatedJobs: [],
    removedJobs: emptyDiff.removedJobs.slice(0, 30),
    unchangedJobs: [],
  });
  await assembleJobsDataset();
  console.log(`ℹ️ Persisted authoritative PKB zero; archived ${archived} expired route(s).`);
}

async function main() {
  setCrawlerStartTime();
  const summaryCounts = {
    discovered: null,
    parsed: null,
    lastFetchOutcome: null,
    abortKind: null,
    authoritativeEmptySnapshot: false,
    authoritativeEmptyEvidence: null,
    sourceCoverage: null,
  };
  console.log(`🏦 Running dedicated ${COMPANY_NAME} jobs crawler (Arca24)...`);

  const existing = readExistingCrawlerJobs(PKB_KEY, DATA_JOBS);
  const priorJobs = existing.filter(isPkbJob);
  const _beforeSnapshot = snapshotJobSlugs(priorJobs);

  const parsedJobs = await fetchAndParsePkbJobs(summaryCounts);
  if (parsedJobs.length === 0) {
    if (summaryCounts.authoritativeEmptySnapshot) {
      console.log('✅ PKB source proves there are no active offers.');
      await publishAuthoritativeEmptySnapshot(
        _beforeSnapshot,
        summaryCounts.authoritativeEmptyEvidence,
        summaryCounts.sourceCoverage,
        summaryCounts,
      );
      return;
    }
    console.log('⚠️ No valid jobs parsed — keeping existing PKB jobs unchanged.');
    await cleanStoredJobsOnSoftExit();
    return;
  }

  const { mergedJobs: publishedJobs, activeSourceIds } = planPkbAuthoritativeSnapshot(
    priorJobs, parsedJobs, summaryCounts.sourceCoverage,
  );
  writeJobsFiles([...existing.filter((job) => !isPkbJob(job)), ...publishedJobs]);
  printPublishedJobUrls(publishedJobs, 'PKB');

  const afterSnapshot = snapshotJobSlugs(publishedJobs);
  const crawlDiff = computeCrawlDiff(_beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(crawlDiff, 'PKB');

  await runBaseCrawler();
  validatePkbLocaleCoverage();

  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isPkbJob) : [];
  const sliceWrite = await writePkbAuthoritativeSlice(_sliceJobs, priorJobs, activeSourceIds);
  console.log(
    `📦 Verified PKB slice persistence: ${_sliceJobs.length}/${summaryCounts.sourceCoverage.declaredTotal} jobs, ` +
    `shrinkAccepted=${sliceWrite.shrinkAccepted === true}`,
  );
  writeJobsSummary(publishedJobs, 'PKB');
  writeCrawlChangeSummaryToGH(crawlDiff, 'PKB');
  registerCrawlerSummaryGuard(PKB_KEY, 'PKB', summaryCounts);
  writeSummaryCrawlerSlice({
    key: PKB_KEY,
    label: 'PKB',
    generatedAt: new Date().toISOString(),
    total: _sliceJobs.length,
    discovered: summaryCounts.discovered,
    parsed: summaryCounts.parsed,
    lastFetchOutcome: summaryCounts.lastFetchOutcome,
    authoritativeEmptySnapshot: false,
    authoritativeSnapshotVerified: true,
    sourceCoverage: summaryCounts.sourceCoverage,
    written: _sliceJobs.length,
    newCount: crawlDiff.newJobs.length,
    updatedCount: crawlDiff.updatedJobs.length,
    removedCount: crawlDiff.removedJobs.length,
    unchangedCount: crawlDiff.unchangedCount,
    durationMs: _durationMs,
    avgDurationMs: _durationMs,
    durationHistory: [_durationMs],
    newJobs: crawlDiff.newJobs.slice(0, 30),
    updatedJobs: crawlDiff.updatedJobs.slice(0, 30),
    removedJobs: crawlDiff.removedJobs.slice(0, 30),
    unchangedJobs: (crawlDiff.unchangedJobs || []).slice(0, 30),
  });
  await assembleJobsDataset();
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch((err) => exitCrawlerOnError(err, 'PKB'));
}
