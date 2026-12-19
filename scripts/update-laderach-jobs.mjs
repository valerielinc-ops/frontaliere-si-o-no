#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
/**
 * Dedicated Läderach (Schweiz) AG crawler runner.
 * Source: https://laderach.career.softgarden.de/
 */
import { sourcePostingDateFields } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { snapshotJobSlugs, computeCrawlDiff, printCrawlChangeSummary, writeCrawlChangeSummaryToGH, printPublishedJobUrls, writeJobsSummary, setCrawlerStartTime, getCrawlerElapsedMs } from './jobs-url-helper.mjs';
import { writeJobsCrawlerSliceVerified, writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard, assembleJobsDataset, readExistingCrawlerJobs } from './assemble-jobs-dataset.mjs';
import { runDedicatedBaseCrawler, validateDedicatedLocaleCoverage, detectLang, deriveLocalizedSlug, mergePreserveLocaleData } from './lib/dedicated-crawler-common.mjs';
import { dropStaleLocaleDescriptions, sourceLangOfBody } from './lib/source-locale-slots.mjs';
import { fetchLaderachJobUrls, fetchLaderachDetailPage, slugify, inferEmploymentType } from './lib/laderach-job-parser.mjs';
import {
  inferAnyCanton,
  normalizeSwissCantonCode,
  swissCityFromLocationField,
} from './lib/target-swiss-locations.mjs';
import { safeLocationToken } from './lib/safe-location-token.mjs';
import { exitCrawlerOnError } from './lib/crawler-template.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
import { meetsSourceBodyFloor } from './lib/source-body-floor.mjs';
import { collectThinSourceJobsForQuarantine, keepStoredSourceBodiesByKey, sourceBodyForJob, storedJobForFailedSource } from './lib/stored-source-body.mjs';
import { rewritePreparedStoredJobs } from './lib/stored-jobs-soft-exit.mjs';
import { archiveRemovedJobsToSlice } from './lib/expired-jobs-archive.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const COMPANY_KEY = 'laderach';
// Per-crawler-scoped scratch path — matches what runDedicatedBaseCrawler
// defaults to internally for a single-key run, so this script's own
// pre/post-crawl reads see the shared engine's actual output instead of the
// gitignored, CI-absent, cross-process-racy shared data/jobs.json (bug class
// of #3775/#3768).
const DATA_JOBS = crawlerScratchPathFor(COMPANY_KEY);
const PUBLIC_DATA_JOBS = `${DATA_JOBS}.public.json`;
const COMPANY_NAME = 'Läderach (Schweiz) AG';

function isCompanyJob(job) {
  const key = String(job?.companyKey || job?.company || '').toLowerCase();
  const url = String(job?.url || '').toLowerCase();
  return key.includes(COMPANY_KEY) || url.includes('laderach');
}

function jobMatchKey(job) {
  return extractStableJobId(job?.url)
    || String(job?.url || '').trim().replace(/\/+$/, '');
}

function normalizeCountryValue(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toUpperCase();
}

const COUNTRY_CODES_BY_SOURCE_VALUE = (() => {
  const codesByValue = new Map();
  const displayNames = ['en', 'de', 'fr', 'it']
    .map((locale) => new Intl.DisplayNames([locale], { type: 'region' }));
  const add = (value, code) => {
    const key = normalizeCountryValue(value);
    if (!key) return;
    const codes = codesByValue.get(key) || new Set();
    codes.add(code);
    codesByValue.set(key, codes);
  };

  for (let first = 65; first <= 90; first += 1) {
    for (let second = 65; second <= 90; second += 1) {
      const code = String.fromCharCode(first, second);
      const names = displayNames.map((displayName) => displayName.of(code));
      if (!names.some((name) => name && name !== code && !/^unknown region$/i.test(name))) continue;
      add(code, code);
      for (const name of names) {
        if (name && name !== code && !/^unknown region$/i.test(name)) add(name, code);
      }
    }
  }
  add('CHE', 'CH');
  add('756', 'CH');
  return codesByValue;
})();

function classifyLaderachCountry(value) {
  const codes = COUNTRY_CODES_BY_SOURCE_VALUE.get(normalizeCountryValue(value));
  if (!codes || codes.size !== 1) return 'unknown';
  return codes.has('CH') ? 'swiss' : 'foreign';
}

function resolveLaderachSwissAddress(sourceAddress = {}) {
  if (classifyLaderachCountry(sourceAddress.addressCountry) !== 'swiss') return null;
  const locality = String(sourceAddress.addressLocality || '').trim();
  if (!locality) return null;

  const sourceRegion = String(sourceAddress.addressRegion || '').trim();
  const regionCanton = sourceRegion ? normalizeSwissCantonCode(sourceRegion) : '';
  if (sourceRegion && !regionCanton) return null;
  const localityName = swissCityFromLocationField(locality, regionCanton);
  if (!localityName) return null;
  const canton = inferAnyCanton(localityName);
  if (!canton || (regionCanton && canton !== regionCanton)) return null;

  return { sourceAddress, locality, canton };
}

function classifyLaderachJobLocations(rawJob = {}) {
  const locations = Array.isArray(rawJob.jobLocations) ? rawJob.jobLocations : [];
  const swissLocation = locations
    .map(resolveLaderachSwissAddress)
    .find(Boolean);
  if (swissLocation) return { kind: 'swiss', ...swissLocation };

  const countryClasses = locations.map((address) => classifyLaderachCountry(address?.addressCountry));
  if (countryClasses.length > 0 && countryClasses.every((country) => country === 'foreign')) {
    return { kind: 'foreign' };
  }
  return { kind: 'unknown' };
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

async function publishAuthoritativeEmptySnapshot(existingJobs, evidence) {
  const emptyDiff = computeCrawlDiff(snapshotJobSlugs(existingJobs), snapshotJobSlugs([]));
  const archived = archiveRemovedJobsToSlice(existingJobs, COMPANY_KEY);
  printCrawlChangeSummary(emptyDiff, COMPANY_NAME);
  await writeJobsCrawlerSliceVerified(COMPANY_KEY, [], {
    isTargetJob: isCompanyJob,
    skipShrinkGuard: true,
  });
  writeCrawlChangeSummaryToGH(emptyDiff, COMPANY_NAME);
  const durationMs = getCrawlerElapsedMs();
  writeSummaryCrawlerSlice({
    key: COMPANY_KEY,
    label: COMPANY_NAME,
    generatedAt: new Date().toISOString(),
    total: 0,
    discovered: 0,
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
  console.log(`ℹ️ Persisted authoritative Läderach zero (${evidence}); archived ${archived} previous route(s).`);
}

function sourceSnapshotFailure(message, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  for (const marker of [
    'status',
    'retryable',
    'retryBudgetExhausted',
    'retryExhausted',
    'feedEndpointUnavailable',
    'antiBotExhausted',
    'code',
  ]) {
    if (cause?.[marker] !== undefined) error[marker] = cause[marker];
  }
  if (cause?.name) error.name = cause.name;
  return error;
}

async function main() {
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(COMPANY_KEY, 'Läderach');
  console.log('🍫 Running dedicated Läderach crawler...');
  const existingTargetJobs = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS).filter(isCompanyJob);
  const _beforeSnapshot = snapshotJobSlugs(existingTargetJobs);
  const rawJobs = await fetchLaderachJobUrls();
  if (rawJobs.length === 0) {
    // This runner only accepts the structured Softgarden feed, whose declared
    // numberOfItems is checked against every parsed row. A returned [] proves
    // that the source itself declared and returned zero active positions.
    await publishAuthoritativeEmptySnapshot(existingTargetJobs, 'validated Softgarden numberOfItems=0');
    return;
  }
  console.log(`🧩 Found ${rawJobs.length} job links. Fetching details...`);

  const parsedJobs = [];
  let explicitForeignJobs = 0;
  for (const raw of rawJobs) {
    const swissLocation = classifyLaderachJobLocations(raw);
    if (swissLocation.kind === 'foreign') {
      explicitForeignJobs += 1;
      console.log(`  ⚠️  All source locations are explicitly non-Swiss — skipping: ${raw.title}`);
      continue;
    }
    if (swissLocation.kind !== 'swiss') {
      throw new Error(
        `Läderach cannot classify a complete source location for ${raw.url}: `
        + `${JSON.stringify(raw.jobLocations || [])}`,
      );
    }
    const rawLocation = swissLocation.locality;
    const inferredCanton = swissLocation.canton;
    const sourceAddress = swissLocation.sourceAddress;
    if (!rawLocation || !inferredCanton || classifyLaderachCountry(sourceAddress.addressCountry) !== 'swiss') {
      throw new Error(`Läderach selected a Swiss location without explicit country/locality evidence for ${raw.url}`);
    }
    let detail = null;
    let detailError = null;
    try {
      detail = await fetchLaderachDetailPage(raw.url);
    } catch (error) {
      detailError = error;
    }
    const description = String(detail?.description || '').trim();
    if (!meetsSourceBodyFloor(description)) {
      const retained = storedJobForFailedSource(jobMatchKey(raw), existingTargetJobs, jobMatchKey);
      if (!retained) {
        throw sourceSnapshotFailure(
          `Läderach cannot prepare a complete snapshot: Swiss vacancy ${raw.url} has no publishable detail body `
          + `and no publishable stored body for the same stable identity${detailError?.message ? ` (${detailError.message})` : ''}`,
          detailError,
        );
      }
      console.warn(
        `[laderach-detail-stored-body-reuse] Retaining the prior source record for ${raw.url} `
        + `because the current detail body is missing or below the shared source-body floor`
        + `${detailError?.message ? `: ${detailError.message}` : ''}`,
      );
      parsedJobs.push(retained);
      continue;
    }
    const urlHash = createHash('sha1').update(raw.url).digest('hex').slice(0, 12);
    const jobSlug = slugify(`${raw.title}-laderach-${safeLocationToken(rawLocation, 'Switzerland')}`);
    // The language the body is written in, not a fixed `de` key.
    const sourceLang = sourceLangOfBody(description, 'de');
    parsedJobs.push({
      id: `laderach-${urlHash}`, slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: COMPANY_NAME, companyKey: COMPANY_KEY, companyDomain: 'laderach.com',
      title: raw.title, titleByLocale: { [sourceLang]: raw.title },
      description, descriptionByLocale: { [sourceLang]: description },
      sourceLang,
      requirements: [], requirementsByLocale: { [sourceLang]: [] },
      location: rawLocation, canton: inferredCanton,
      addressRegion: sourceAddress.addressRegion,
      addressLocality: sourceAddress.addressLocality,
      streetAddress: sourceAddress.streetAddress,
      postalCode: sourceAddress.postalCode,
      addressCountry: sourceAddress.addressCountry,
      country: sourceAddress.addressCountry,
      category: 'manufacturing', contract: 'full-time',
      employmentType: inferEmploymentType(raw.title, description),
      currency: 'CHF', featured: false, ...sourcePostingDateFields(),
      url: raw.url, source: 'Läderach Dedicated Parser', crawledAt: new Date().toISOString(),
    });
    if (meetsSourceBodyFloor(description)) console.log(`  ✅ ${raw.title} — ${rawLocation}`);
    else console.log(`  ⚠️  ${raw.title}: source body below 50 words — quarantining`);
  }

  if (parsedJobs.length === 0) {
    if (rawJobs.length > 0 && explicitForeignJobs === rawJobs.length) {
      console.log('✅ Complete Läderach source snapshot contains no Swiss vacancies; publishing authoritative empty slice.');
      const emptyDiff = computeCrawlDiff(_beforeSnapshot, snapshotJobSlugs([]));
      const archived = archiveRemovedJobsToSlice(existingTargetJobs, COMPANY_KEY);
      printCrawlChangeSummary(emptyDiff, 'Läderach');
      await writeJobsCrawlerSliceVerified(COMPANY_KEY, [], {
        isTargetJob: isCompanyJob,
        skipShrinkGuard: true,
      });
      writeCrawlChangeSummaryToGH(emptyDiff, 'Läderach');
      writeSummaryCrawlerSlice({
        key: COMPANY_KEY,
        label: 'Läderach',
        generatedAt: new Date().toISOString(),
        total: 0,
        discovered: rawJobs.length,
        parsed: 0,
        written: 0,
        sourceProvenEmpty: true,
        authoritativeEmptySnapshot: true,
        authoritativeSnapshotVerified: true,
        newCount: 0,
        updatedCount: 0,
        removedCount: emptyDiff.removedJobs.length,
        unchangedCount: 0,
        durationMs: getCrawlerElapsedMs(),
        avgDurationMs: getCrawlerElapsedMs(),
        durationHistory: [getCrawlerElapsedMs()],
        newJobs: [],
        updatedJobs: [],
        removedJobs: emptyDiff.removedJobs.slice(0, 30),
        unchangedJobs: [],
      });
      await assembleJobsDataset();
      console.log(`ℹ️ Persisted authoritative Läderach zero; archived ${archived} previous route(s).`);
      return;
    }
    console.log('⚠️ No valid jobs parsed.');
    await rewriteStoredJobsWithoutThinSource(existingTargetJobs);
    return;
  }
  const stats = mergeCompanyJobs(parsedJobs);
  if (stats.noPublishableJobs) {
    console.warn(`⚠️ ${COMPANY_NAME}: all detail bodies are below the 50-word source-body floor; quarantining thin-source rows.`);
    await rewriteStoredJobsWithoutThinSource(stats.targetExisting);
    return;
  }
  const published = stats.jobs;
  printPublishedJobUrls(published, 'Läderach'); writeJobsSummary(published, 'Läderach');
  const afterSnapshot = snapshotJobSlugs(published);
  const diff = computeCrawlDiff(_beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(diff, 'Läderach'); writeCrawlChangeSummaryToGH(diff, 'Läderach');

  await runDedicatedBaseCrawler({ root: ROOT, companyKeys: COMPANY_KEY, disableWorkdayForce: true, localizeExistingOnly: true, forceLocalizationWhenAiEnabledOnly: true });
  validateDedicatedLocaleCoverage({ strictEnvVar: 'JOBS_LADERACH_STRICT', label: 'Läderach', dataJobsPath: DATA_JOBS, isTargetJob: isCompanyJob, failOnMissingJobsFile: true, failWhenNoJobs: true, noJobsMessage: 'No Läderach jobs found.', detectSourceLang: (text) => detectLang(text, 'de'), deriveSlug: deriveLocalizedSlug });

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
  writeSummaryCrawlerSlice({ key: COMPANY_KEY, label: 'Läderach', generatedAt: new Date().toISOString(), total: _sliceJobs.length, newCount: diff.newJobs.length, updatedCount: diff.updatedJobs.length, removedCount: diff.removedJobs.length, unchangedCount: diff.unchangedCount, durationMs: _durationMs, avgDurationMs: _durationMs, durationHistory: [_durationMs], newJobs: diff.newJobs.slice(0,30), updatedJobs: diff.updatedJobs.slice(0,30), removedJobs: diff.removedJobs.slice(0,30), unchangedJobs: (diff.unchangedJobs || []).slice(0, 30) });
  await assembleJobsDataset();
}

main().catch((err) => exitCrawlerOnError(err, 'Läderach'));
