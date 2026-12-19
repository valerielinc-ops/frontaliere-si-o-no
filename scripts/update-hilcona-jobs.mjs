#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * Dedicated Hilcona AG (Bell Food Group) crawler runner.
 * Source: https://career.bellfoodgroup.com/en
 */
import { sourcePostingDateFields } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { exitCrawlerOnError } from './lib/crawler-template.mjs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { snapshotJobSlugs, computeCrawlDiff, printCrawlChangeSummary, writeCrawlChangeSummaryToGH, printPublishedJobUrls, writeJobsSummary, setCrawlerStartTime, getCrawlerElapsedMs } from './jobs-url-helper.mjs';
import { writeJobsCrawlerSliceVerified, writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard, assembleJobsDataset, readExistingCrawlerJobs } from './assemble-jobs-dataset.mjs';
import { runDedicatedBaseCrawler, validateDedicatedLocaleCoverage, detectLang, deriveLocalizedSlug, mergePreserveLocaleData } from './lib/dedicated-crawler-common.mjs';
import { dropStaleLocaleDescriptions, sourceLangOfBody } from './lib/source-locale-slots.mjs';
import { inferAnyCanton, isKnownSwissMunicipalityInCanton } from './lib/target-swiss-locations.mjs';
import { fetchHilconaJobUrls, fetchHilconaDetailPage, slugify, inferEmploymentType } from './lib/hilcona-job-parser.mjs';
import { archiveRemovedJobsToSlice } from './lib/expired-jobs-archive.mjs';
import { isAuthoritativeEmptySnapshot } from './lib/authoritative-empty-snapshot.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
import { meetsSourceBodyFloor } from './lib/source-body-floor.mjs';
import { collectThinSourceJobsForQuarantine, keepStoredSourceBodiesByKey, sourceBodyForJob } from './lib/stored-source-body.mjs';
import { rewritePreparedStoredJobs } from './lib/stored-jobs-soft-exit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const COMPANY_KEY = 'hilcona';
// Per-crawler-scoped scratch path — matches what runDedicatedBaseCrawler
// defaults to internally for a single-key run, so this script's own
// pre/post-crawl reads see the shared engine's actual output instead of the
// gitignored, CI-absent, cross-process-racy shared data/jobs.json (bug class
// of #3775/#3768).
const DATA_JOBS = crawlerScratchPathFor(COMPANY_KEY);
const PUBLIC_DATA_JOBS = `${DATA_JOBS}.public.json`;
const COMPANY_NAME = 'Hilcona AG (Bell Food Group)';

function isCompanyJob(job) {
  const key = String(job?.companyKey || job?.company || '').toLowerCase();
  const url = String(job?.url || '').toLowerCase();
  return key.includes(COMPANY_KEY) || url.includes('bellfoodgroup');
}

function jobMatchKey(job) {
  return extractStableJobId(job?.url)
    || String(job?.url || '').trim().replace(/\/+$/, '');
}

function writeJobsFiles(jobs) {
  writeJsonAtomic(DATA_JOBS, jobs);
  if (fs.existsSync(PUBLIC_DATA_JOBS)) writeJsonAtomic(PUBLIC_DATA_JOBS, jobs);
}

function mergeCompanyJobs(parsedJobs) {
  const existing = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS);
  const allJobs = Array.isArray(existing) ? existing : [];
  const others = allJobs.filter((job) => !isCompanyJob(job));
  const companyExisting = allJobs.filter((job) => isCompanyJob(job));
  const byUrl = new Map();
  for (const job of parsedJobs) { const key = String(job?.url || '').trim().replace(/\/+$/, ''); if (!key) continue; byUrl.set(key, job); }
  const deduped = [...byUrl.values()];
  const sourceBodyJobs = keepStoredSourceBodiesByKey(deduped, companyExisting, jobMatchKey);
  const reusableSourceBodyKeys = new Set(
    sourceBodyJobs
      .filter((job) => meetsSourceBodyFloor(sourceBodyForJob(job)))
      .map(jobMatchKey)
      .filter(Boolean),
  );
  const liveJobsWithoutPublishableBody = deduped.filter((job) => !reusableSourceBodyKeys.has(jobMatchKey(job)));
  if (liveJobsWithoutPublishableBody.length > 0) {
    const examples = liveJobsWithoutPublishableBody.slice(0, 5).map(jobMatchKey).filter(Boolean).join(', ');
    throw new Error(
      `Hilcona listing is incomplete for publication: ${liveJobsWithoutPublishableBody.length} live Swiss job(s) `
      + 'have no fresh or reusable stored source body meeting the 50-word floor; preserving the current slice'
      + (examples ? ` (source IDs: ${examples}).` : '.'),
    );
  }
  const merged = mergePreserveLocaleData(companyExisting, sourceBodyJobs);
  // Non-source slots the merge kept that are not in their own language go
  // back to the translation pipeline.
  for (const job of merged) dropStaleLocaleDescriptions(job);
  const thinSourceJobs = collectThinSourceJobsForQuarantine(deduped, merged, jobMatchKey);
  const clean = merged
    .filter((job) => meetsSourceBodyFloor(sourceBodyForJob(job)))
    .sort((a, b) => String(b.postedDate || '').localeCompare(String(a.postedDate || '')));
  writeJobsFiles([...others, ...clean]);
  return {
    jobs: clean,
    targetExisting: companyExisting,
    sourceBodyJobs,
    thinSourceJobs,
    noPublishableJobs: sourceBodyJobs.length === 0,
  };
}

async function rewriteStoredJobsWithoutThinSource(storedJobs) {
  return rewritePreparedStoredJobs({
    prepare: (jobs) => jobs,
    storedJobs,
    companyKey: COMPANY_KEY,
    companyLabel: COMPANY_NAME,
    write: (jobs, options) => writeJobsCrawlerSliceVerified(COMPANY_KEY, jobs, {
      isTargetJob: isCompanyJob,
      ...options,
    }),
    assemble: () => assembleJobsDataset(),
  });
}

export function resolveHilconaSwissLocation(detail = {}) {
  const location = String(detail?.location ?? '').trim();
  const postalCode = String(detail?.postalCode ?? '').trim();
  const addressCountry = String(detail?.addressCountry ?? '').trim().toUpperCase();
  if (!location || /^(?:undefined|null)$/i.test(location)) return null;
  if (addressCountry !== 'CH') return null;

  // Zell is a BFS homonym (LU/ZH), so the bare city intentionally does not
  // resolve. The portal's explicit 6144 + Schweiz evidence identifies Zell LU;
  // no generic HQ or ambiguous-city fallback is allowed.
  const canton = /^zell$/i.test(location) && postalCode === '6144'
    ? 'LU'
    : inferAnyCanton(location);
  if (!canton || !isKnownSwissMunicipalityInCanton(location, canton)) return null;
  return { location, canton, postalCode };
}

function classifyHilconaDetailLocation(detail = {}) {
  const addressCountry = String(detail?.addressCountry ?? '').trim().toUpperCase();
  if (!addressCountry) {
    return { kind: 'unknown', reason: 'detail page has no source-backed country' };
  }
  if (addressCountry !== 'CH') {
    return { kind: 'foreign', country: addressCountry };
  }
  const swissLocation = resolveHilconaSwissLocation(detail);
  if (!swissLocation) {
    return { kind: 'unknown', reason: `Swiss detail has no verified municipality (${detail?.location || 'empty'})` };
  }
  return { kind: 'swiss', location: swissLocation };
}

async function publishAuthoritativeEmptySnapshot(priorJobs, beforeSnapshot, evidence, discovered) {
  const emptyDiff = computeCrawlDiff(beforeSnapshot, snapshotJobSlugs([]));
  const archived = archiveRemovedJobsToSlice(priorJobs, COMPANY_KEY);
  printCrawlChangeSummary(emptyDiff, 'Hilcona');
  await writeJobsCrawlerSliceVerified(COMPANY_KEY, [], {
    isTargetJob: isCompanyJob,
    skipShrinkGuard: true,
  });
  writeCrawlChangeSummaryToGH(emptyDiff, 'Hilcona');
  const durationMs = getCrawlerElapsedMs();
  writeSummaryCrawlerSlice({
    key: COMPANY_KEY,
    label: 'Hilcona',
    generatedAt: new Date().toISOString(),
    total: 0,
    discovered,
    parsed: 0,
    written: 0,
    sourceProvenEmpty: true,
    authoritativeEmptySnapshot: true,
    authoritativeSnapshotVerified: true,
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
  console.log(`ℹ️ Persisted authoritative Hilcona zero (${evidence}); archived ${archived} previous route(s).`);
}

async function main() {
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(COMPANY_KEY, 'Hilcona');
  console.log('🥗 Running dedicated Hilcona crawler...');
  const priorCompanyJobs = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS).filter(isCompanyJob);
  const _beforeSnapshot = snapshotJobSlugs(priorCompanyJobs);
  const rawJobs = await fetchHilconaJobUrls();
  if (rawJobs.length === 0) {
    if (isAuthoritativeEmptySnapshot(rawJobs)) {
      await publishAuthoritativeEmptySnapshot(
        priorCompanyJobs,
        _beforeSnapshot,
        'validated sitemap sourceEntryCount=0',
        rawJobs.discoveredCount || 0,
      );
    } else {
      console.log('⚠️ No jobs found. Keeping existing publishable jobs and quarantining thin-source rows.');
      await rewriteStoredJobsWithoutThinSource(priorCompanyJobs);
    }
    return;
  }
  console.log(`🧩 Found ${rawJobs.length} job links. Fetching details...`);

  const parsedJobs = [];
  let explicitForeignJobs = 0;
  let classifiedDetailCount = 0;
  for (const raw of rawJobs) {
    const detail = await fetchHilconaDetailPage(raw.url);
    if (!detail) {
      throw new Error(`Hilcona detail coverage is incomplete: no parsed detail for ${raw.url}`);
    }
    classifiedDetailCount += 1;
    const description = detail.description;
    // The Bell Food sitemap is international. A real Swiss municipality is
    // therefore required before this job can enter a canton slice. Only an
    // explicit foreign country is an intentional exclusion; missing or
    // unresolvable country/location evidence invalidates this source snapshot.
    const locationClassification = classifyHilconaDetailLocation(detail);
    if (locationClassification.kind === 'foreign') {
      explicitForeignJobs += 1;
      console.log(`  🌍 Explicit foreign country ${locationClassification.country} — skipping: ${raw.title}`);
      continue;
    }
    if (locationClassification.kind === 'unknown') {
      throw new Error(`Hilcona detail coverage is incomplete for ${raw.url}: ${locationClassification.reason}`);
    }
    const { location: loc, canton, postalCode } = locationClassification.location;
    const company = detail?.company || COMPANY_NAME;
    const urlHash = createHash('sha1').update(raw.url).digest('hex').slice(0, 12);
    const jobSlug = slugify(`${raw.title}-hilcona-${loc}`);
    // The language the body is written in, not a fixed `de` key.
    const sourceLang = sourceLangOfBody(description, 'de');
    parsedJobs.push({
      id: `hilcona-${urlHash}`, slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company, companyKey: COMPANY_KEY, companyDomain: 'bellfoodgroup.com',
      title: raw.title, titleByLocale: { [sourceLang]: raw.title },
      description, descriptionByLocale: { [sourceLang]: description },
      requirements: [], requirementsByLocale: { [sourceLang]: [] },
      location: loc, canton,
      addressLocality: loc, addressCountry: 'CH',
      postalCode,
      category: 'manufacturing', contract: detail?.contractType || 'full-time',
      employmentType: inferEmploymentType(raw.title, description, detail?.pensum),
      currency: 'CHF', featured: false, ...sourcePostingDateFields(),
      url: raw.url, source: 'Hilcona Dedicated Parser', crawledAt: new Date().toISOString(),
      sourceLang,
    });
    if (meetsSourceBodyFloor(description)) console.log(`  ✅ ${raw.title} — ${loc}`);
    else console.log(`  ⚠️  ${raw.title}: source body below 50 words — quarantining`);
  }

  if (classifiedDetailCount !== rawJobs.length || parsedJobs.length + explicitForeignJobs !== rawJobs.length) {
    throw new Error(
      `Hilcona detail coverage is incomplete: listing=${rawJobs.length}, classified=${classifiedDetailCount}, `
      + `Swiss=${parsedJobs.length}, explicitForeign=${explicitForeignJobs}.`,
    );
  }
  console.log(
    `✅ Hilcona detail coverage complete: ${classifiedDetailCount}/${rawJobs.length} classified, `
    + `${parsedJobs.length} Swiss jobs, ${explicitForeignJobs} explicitly foreign jobs.`,
  );

  if (parsedJobs.length === 0) {
    if (rawJobs.length > 0 && explicitForeignJobs === rawJobs.length) {
      await publishAuthoritativeEmptySnapshot(
        priorCompanyJobs,
        _beforeSnapshot,
        'complete sitemap with every vacancy explicitly outside Switzerland',
        rawJobs.length,
      );
      return;
    }
    console.log('⚠️ No valid jobs parsed.');
    await rewriteStoredJobsWithoutThinSource(priorCompanyJobs);
    return;
  }
  const stats = mergeCompanyJobs(parsedJobs);
  if (stats.noPublishableJobs) {
    console.warn(`⚠️ ${COMPANY_NAME}: all detail bodies are below the 50-word source-body floor; quarantining thin-source rows.`);
    await rewriteStoredJobsWithoutThinSource(stats.targetExisting);
    return;
  }
  const published = stats.jobs;
  printPublishedJobUrls(published, 'Hilcona'); writeJobsSummary(published, 'Hilcona');
  const afterSnapshot = snapshotJobSlugs(published);
  const diff = computeCrawlDiff(_beforeSnapshot, afterSnapshot);
  archiveRemovedJobsToSlice(diff.removedJobs, COMPANY_KEY);
  printCrawlChangeSummary(diff, 'Hilcona'); writeCrawlChangeSummaryToGH(diff, 'Hilcona');

  await runDedicatedBaseCrawler({ root: ROOT, companyKeys: COMPANY_KEY, disableWorkdayForce: true, localizeExistingOnly: true, forceLocalizationWhenAiEnabledOnly: true });
  validateDedicatedLocaleCoverage({ strictEnvVar: 'JOBS_HILCONA_STRICT', label: 'Hilcona', dataJobsPath: DATA_JOBS, isTargetJob: isCompanyJob, failOnMissingJobsFile: true, failWhenNoJobs: true, noJobsMessage: 'No Hilcona jobs found.', detectSourceLang: (text) => detectLang(text, 'de'), deriveSlug: deriveLocalizedSlug });

  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw)
    ? _sliceRaw.filter(isCompanyJob).filter((job) => meetsSourceBodyFloor(sourceBodyForJob(job)))
    : [];
  const removedKeys = new Set((diff.removedJobs || []).map(jobMatchKey).filter(Boolean));
  const thinQuarantineJobs = stats.thinSourceJobs.filter((job) => removedKeys.has(jobMatchKey(job)));
  const housekeepingProof = thinQuarantineJobs.length > 0
    ? thinQuarantineJobs.map((job) => ({ job, reason: 'thin-source-quarantine', definitive: true }))
    : undefined;
  await writeJobsCrawlerSliceVerified(COMPANY_KEY, _sliceJobs, {
    isTargetJob: isCompanyJob,
    ...(housekeepingProof ? { housekeepingProof, verifyUnprovenHousekeeping: true } : {}),
  });
  writeSummaryCrawlerSlice({ key: COMPANY_KEY, label: 'Hilcona', generatedAt: new Date().toISOString(), total: _sliceJobs.length, newCount: diff.newJobs.length, updatedCount: diff.updatedJobs.length, removedCount: diff.removedJobs.length, unchangedCount: diff.unchangedCount, durationMs: _durationMs, avgDurationMs: _durationMs, durationHistory: [_durationMs], newJobs: diff.newJobs.slice(0,30), updatedJobs: diff.updatedJobs.slice(0,30), removedJobs: diff.removedJobs.slice(0,30), unchangedJobs: (diff.unchangedJobs || []).slice(0, 30) });
  await assembleJobsDataset();
}

const isDirectRun = process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();
if (isDirectRun) main().catch((err) => exitCrawlerOnError(err, 'Hilcona'));
