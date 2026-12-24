#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
/**
 * PwC Switzerland — Dedicated Crawler
 *
 * Crawls PwC Switzerland careers via Prospective.ch API:
 *   https://ohws.prospective.ch/public/v1/medium/1000311/jobs?lang=en&offset=0&limit=500
 *
 * 1. Fetches all PwC job listings via JSON API (medium 1000311)
 * 2. Listing fields come from the API; each description is read from the
 *    vacancy page (`links.directlink`), which prints what the API omits
 * 3. Pages to the API-declared total, then keeps source-backed Swiss
 *    localities across all 26 cantons and drops foreign/unresolved rows.
 * 4. Merges into data/jobs.json
 */

import { sourcePostingDateFields, mergeSourcePostingDates } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exitCrawlerOnError, fetchJson } from './lib/crawler-template.mjs';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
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
  LEGACY_PREV_SLUGS_CAP,
} from './lib/dedicated-crawler-common.mjs';
import { dropStaleLocaleDescriptions } from './lib/source-locale-slots.mjs';
import { capSlugArray } from './lib/slug-history-journal.mjs';
import {
  parsePwcJobs,
  inferPwcCategory,
  buildPwcLocalizedContent,
} from './lib/pwc-job-parser.mjs';
import { dropRepostedListings, enrichProspectiveJobsFromDetailPages } from './lib/prospective-ch-job-parser-common.mjs';
import { restoreDeferredDetailBodies } from './lib/deferred-detail-body.mjs';
import { inferAnyCanton, isTargetSwissLocation } from './lib/target-swiss-locations.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
import { writeJsonAtomic as writeJson } from './lib/atomic-write-json.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
// Per-crawler-scoped scratch path (never shared with sibling crawlers in the
// same crawler-group CI job -- no cross-process race possible by construction).
const SCRATCH_KEY = path.basename(fileURLToPath(import.meta.url), '.mjs');
const DATA_JOBS = path.join(os.tmpdir(), `frontaliere-jobs-scratch-${SCRATCH_KEY}.json`);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const ADAPTER_PATH = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters', 'pwc.json');

const COMPANY_KEY = 'pwc';
const COMPANY_NAME = 'PwC Switzerland';
const COMPANY_HOST = 'www.pwc.ch';
const COMPANY_DOMAIN = 'pwc.ch';
const CAREERS_URL = 'https://www.pwc.ch/en/careers-with-pwc/open-positions.html';
const API_BASE_URL = 'https://ohws.prospective.ch/public/v1/medium/1000311/jobs';
const LISTING_PAGE_SIZE = 100;
const API_URL = `${API_BASE_URL}?lang=en&offset=0&limit=${LISTING_PAGE_SIZE}`;
const LOCALES = ['it', 'en', 'de', 'fr'];
const SWISS_COUNTRY_VALUES = new Set(['CH', 'CHE', 'SWITZERLAND', 'SCHWEIZ', 'SUISSE', 'SVIZZERA']);

const TIMEOUT_MS = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 25000;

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
  return (
    key === COMPANY_KEY ||
    key === 'pwc-switzerland' ||
    company.includes('pwc') ||
    url.includes('pwc.ch')
  );
}

function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host.endsWith('pwc.ch') || host.endsWith('prospective.ch');
  } catch {
    return false;
  }
}

export async function fetchAllListings() {
  console.log('Fetching PwC Switzerland job listings via Prospective API...');
  console.log(`  API: ${API_URL}`);

  const fetchPage = async (offset) => {
    const url = `${API_BASE_URL}?lang=en&offset=${offset}&limit=${LISTING_PAGE_SIZE}`;
    const data = await fetchJson(url, {
      timeoutMs: TIMEOUT_MS,
      headers: {
        Origin: 'https://www.pwc.ch',
        Referer: 'https://www.pwc.ch/',
      },
    });
    const parsed = parsePwcJobs(data);
    return { ...parsed, url };
  };

  const firstPage = await fetchPage(0);
  if (!Number.isInteger(firstPage.total) || firstPage.total < 0) {
    throw new Error('PwC source did not publish a declared total job count; refusing an unproven partial crawl');
  }

  const uniqueItems = new Map();
  const addUniqueItems = (items) => {
    let added = 0;
    for (const item of items) {
      const id = String(item?.id || '').trim();
      const viewkey = String(item?.viewkey || '').trim();
      const urlKey = extractStableJobId(item?.directLink);
      const key = id ? `id:${id}` : viewkey ? `viewkey:${viewkey}` : urlKey;
      if (!key) {
        throw new Error('PwC source listing has no stable identity; pagination completeness is unverified');
      }
      if (!uniqueItems.has(key)) {
        uniqueItems.set(key, item);
        added += 1;
      }
    }
    return added;
  };

  addUniqueItems(firstPage.items);
  if (uniqueItems.size > firstPage.total) {
    throw new Error(`PwC pagination exceeded declared total: fetched ${uniqueItems.size}/${firstPage.total} unique jobs`);
  }
  let offset = firstPage.items.length;
  while (uniqueItems.size < firstPage.total) {
    const page = await fetchPage(offset);
    if (page.total !== firstPage.total) {
      throw new Error(`PwC source total changed during pagination (${firstPage.total} → ${page.total})`);
    }
    if (page.items.length === 0) {
      throw new Error(`PwC source returned an empty page at offset ${offset} before declared total ${firstPage.total}`);
    }
    const added = addUniqueItems(page.items);
    if (uniqueItems.size > firstPage.total) {
      throw new Error(`PwC pagination exceeded declared total: fetched ${uniqueItems.size}/${firstPage.total} unique jobs`);
    }
    if (added === 0) {
      throw new Error(
        `PwC source pagination did not advance at offset ${offset}: page added no unique jobs`,
      );
    }
    offset += page.items.length;
  }

  if (uniqueItems.size !== firstPage.total) {
    throw new Error(`PwC pagination incomplete: fetched ${uniqueItems.size}/${firstPage.total} unique jobs`);
  }

  console.log(`API declared ${firstPage.total} PwC jobs; fetched ${uniqueItems.size}/${firstPage.total} unique jobs`);
  return [...uniqueItems.values()];
}

export function buildPwcJob(row) {
  const city = String(row._explodedCity || row.city || '').trim();
  const sourceCity = String(row.city || '').trim();
  const country = normalize(row.country).toUpperCase();
  if ((country && !SWISS_COUNTRY_VALUES.has(country)) || !city) return null;

  const canton = inferAnyCanton(city) || '';
  // `inferAnyCanton()` and the default location predicate include border
  // proximity (e.g. Como/Varese → TI). A source row without an explicit
  // country must still have a concrete Swiss locality, otherwise a foreign
  // row can be serialized as a Swiss JobPosting.
  if (!canton || !isTargetSwissLocation(city, { includeBorderProximity: false })) return null;

  const localized = buildPwcLocalizedContent({ ...row, city });
  const detailUrl = row.directLink || CAREERS_URL;
  const applyUrl = row.applyUrl || row.directLink || CAREERS_URL;
  // A multi-location tag has no per-city address in the API. Never copy the
  // primary office's CAP/street to a secondary city; the shared assembler can
  // fill a coherent city-level safe default for that secondary record.
  const hasSourceAddress = !row._explodedCity || city === sourceCity;

  return {
    title: localized.titleByLocale[localized.sourceLang],
    slug: localized.slugByLocale.it,
    url: detailUrl,
    applyUrl,
    company: COMPANY_NAME,
    companyKey: COMPANY_KEY,
    companyDomain: COMPANY_DOMAIN,
    location: city,
    addressLocality: city,
    addressRegion: canton,
    addressCountry: 'CH',
    postalCode: hasSourceAddress ? row.postalCode || '' : '',
    streetAddress: hasSourceAddress ? row.streetAddress || '' : '',
    canton,
    country: 'CH',
    category: inferPwcCategory(row.title, row.description),
    sector: 'Consulenza',
    source: 'pwc-dedicated-crawler',
    sourceLang: localized.sourceLang,
    // Prospective start_date has no verified publication meaning for this tenant.
    ...sourcePostingDateFields(),
    crawledAt: new Date().toISOString(),
    validThrough: row.endDate ? row.endDate.slice(0, 10) : '',
    employmentType: row.employmentType || 'full-time',
    contractType: row.employmentType || 'full-time',
    description: localized.descriptionByLocale[localized.sourceLang],
    titleByLocale: localized.titleByLocale,
    descriptionByLocale: localized.descriptionByLocale,
    slugByLocale: localized.slugByLocale,
  };
}

export function jobMatchKey(job = {}) {
  // Key on the stable identifier embedded in the source URL (UUID, numeric ID,
  // content hash) rather than the full URL. PwC and similar vendors rewrite
  // the slug-portion of the URL when titles change while keeping the same
  // underlying job — keying on the stable token preserves the merge so
  // previousSlugs and locale translations carry across the rename.
  // City is still part of the key so multi-location explosions (same job
  // listed under several cities) stay distinct.
  const stableId = extractStableJobId(job.url);
  const city = String(job.addressLocality || job.location || '').trim().toLowerCase();
  if (stableId) return `${stableId}#${city}`;
  return String(job.slug || '').trim().toLowerCase();
}

function dedupeCitiesByCanton(cities) {
  const seen = new Set();
  const result = [];
  for (const raw of cities) {
    const c = String(raw || '').trim();
    if (!c) continue;
    const canton = inferAnyCanton(c);
    const key = canton || c.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(c);
  }
  return result;
}

function explodeListings(listings) {
  const exploded = [];
  for (const row of listings) {
    const candidates = [row.city, ...(row.locationAttrs || [])].filter(Boolean);
    const cities = dedupeCitiesByCanton(candidates);
    if (cities.length === 0) {
      console.warn(`  ⚠️  Skipped PwC listing ${row.id || '?'}: source provided no locality`);
      continue;
    }
    for (const city of cities) {
      exploded.push({ ...row, _explodedCity: city });
    }
  }
  return exploded;
}

export function mergeJobs(discoveredJobs) {
  const existing = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS);
  const nonTargetJobs = existing.filter((job) => !isTargetJob(job));
  const targetExisting = existing.filter(isTargetJob);
  const beforeSnapshot = snapshotJobSlugs(targetExisting);
  restoreDeferredDetailBodies(discoveredJobs, targetExisting, jobMatchKey);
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
    const mergedSlugByLocale = mergeLocaleTextMap(prev.slugByLocale, job.slugByLocale, 3);
    // When the PwC source URL rewrites its slug-portion (e.g. title
    // localisation flipped from "stage-de-..." to "fy27-asr-..."), the new
    // crawl yields a different `slug` / `slugByLocale` but the underlying
    // job ID (UUID embedded in the URL) is the same. We catch this via the
    // stable-id matchKey above, then record every previously-emitted slug
    // value so the build pipeline emits a bridge page (301 via canonical)
    // instead of a thin "expired" soft-landing at the old URL.
    const previousSlugsUnion = Array.from(new Set([
      ...(Array.isArray(prev.previousSlugs) ? prev.previousSlugs : []),
      ...(Array.isArray(job.previousSlugs) ? job.previousSlugs : []),
      ...(prev.slug && prev.slug !== job.slug ? [prev.slug] : []),
      ...LOCALES.flatMap((l) => {
        const oldL = prev.slugByLocale?.[l];
        const newL = mergedSlugByLocale?.[l];
        return oldL && oldL !== newL ? [oldL] : [];
      }),
    ])).filter(Boolean);
    // Union spans prev.previousSlugs, job.previousSlugs, and a per-locale
    // drift scan across all LOCALES — same multi-source-union-capped-at-
    // single-bucket-value construct as dedicated-crawler-common.mjs's
    // syncLegacyPreviousSlugs (issue #3630), so use the same scaled cap.
    const previousSlugs = capSlugArray(previousSlugsUnion, LEGACY_PREV_SLUGS_CAP, {
      jobId: prev.id || job.id, source: 'update-pwc-jobs.mergeJobs',
    });
    const merged = {
      ...prev,
      ...job,
      ...mergeSourcePostingDates(prev, job),
      // Fresh text wins in the SOURCE slot only; translations are kept.
      titleByLocale: mergeLocaleTextMap(prev.titleByLocale, job.titleByLocale, 3, job.sourceLang),
      descriptionByLocale: mergeLocaleTextMap(prev.descriptionByLocale, job.descriptionByLocale, 30, job.sourceLang),
      slugByLocale: mergedSlugByLocale,
      ...(previousSlugs.length > 0 ? { previousSlugs } : {}),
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
  printCrawlChangeSummary(diff, 'PwC');
  writeCrawlChangeSummaryToGH(diff, 'PwC');
  writeJobsSummary(mergedTarget, 'PwC');
  printPublishedJobUrls(mergedTarget, 'PwC');
  return { total: mergedTarget.length, added, updated, diff };
}

function updateAdapterConfig(jobs) {
  const seedMetaByUrl = {};
  for (const job of jobs) {
    seedMetaByUrl[job.url] = {
      location: job.location,
      canton: job.canton || '',
      company: COMPANY_NAME,
      ...sourcePostingDateFields(job.postingDateSource === 'reported' ? (job.postedDate || job.datePosted) : ''),
    };
  }
  writeJson(ADAPTER_PATH, {
    companyKey: COMPANY_KEY,
    companyName: COMPANY_NAME,
    companyHost: COMPANY_HOST,
    enabled: true,
    priority: 10,
    crawlerModes: ['api'],
    seedUrls: [API_URL],
    notes: 'Dedicated PwC Switzerland crawler. Uses the Prospective.ch API (medium 1000311), paginates to the declared total, and keeps source-backed city, postal code and canton across all 26 Swiss cantons. Foreign or unresolved locations are dropped; no historical HQ fallback is used.',
    updatedAt: new Date().toISOString(),
    seedMetaByUrl,
  });
}

function validateLocales() {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_PWC_STRICT',
    label: 'PwC Switzerland',
    dataJobsPath: DATA_JOBS,
    isTargetJob,
    locales: LOCALES,
    isTrustedDomain,
    untrustedDomainReason: 'url_not_pwc_domain',
    failWhenNoJobs: false,
    noJobsMessage: 'No PwC jobs found after dedicated crawl.',
    detectSourceLang: (text, job) => job?.sourceLang || detectLang(text, 'en'),
  });
}

/**
 * Listing → per-city records → vacancy-page descriptions → re-posts dropped.
 * Returns `null` when the source lists no vacancy (the caller skips the run).
 * Writes nothing: `main()` merges and publishes the result.
 */
export async function fetchAllPwcJobs() {
  const listings = await fetchAllListings();
  if (listings.length === 0) return null;

  const explodedListings = explodeListings(listings);
  if (explodedListings.length !== listings.length) {
    console.log(`🏙️  Multi-location explosion: ${listings.length} listings → ${explodedListings.length} per-city records`);
  }
  const jobs = [];
  let rejectedLocations = 0;
  for (const row of explodedListings) {
    const job = buildPwcJob(row);
    if (!job) {
      rejectedLocations += 1;
      const city = String(row._explodedCity || row.city || '').trim() || '(missing)';
      const country = String(row.country || '').trim();
      const reason = country && !SWISS_COUNTRY_VALUES.has(country.toUpperCase())
        ? `foreign country: ${country}`
        : 'unresolved Swiss locality';
      console.log(`  ⏭️  Skipped ${reason}: ${city} — ${row.title}`);
      continue;
    }
    jobs.push(job);
  }
  if (rejectedLocations > 0) {
    console.log(`🌍 Location filter: ${explodedListings.length} source locations → ${jobs.length} Swiss jobs (${rejectedLocations} rejected)`);
  }

  // The API text (intro + tasks + requirements) is 32-36 % of the rendered
  // vacancy (audit 2026-09-29): "Your Team", "Your Benefits" and the office
  // details exist only on the jobs.pwc.ch page.
  const { pageDescribed } = await enrichProspectiveJobsFromDetailPages(jobs, { isTrustedDomain, label: COMPANY_NAME });
  return dropRepostedListings(jobs, COMPANY_NAME, { pageDescribed });
}

export async function main() {
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(COMPANY_KEY, 'PwC Switzerland');
  console.log('===============================================');
  console.log('  PwC Switzerland — Dedicated Crawler');
  console.log('===============================================');
  console.log(`  API: ${API_URL}`);
  console.log(`  Careers: ${CAREERS_URL}\n`);

  const uniqueJobs = await fetchAllPwcJobs();
  if (uniqueJobs === null) {
    console.log('No PwC jobs found — skipping.');
    return;
  }

  const { total, added, updated, diff } = mergeJobs(uniqueJobs);
  updateAdapterConfig(uniqueJobs);

  console.log('\nRunning locale fill for PwC jobs...');
  await translateMissingJobLocales({
    dataJobsPath: DATA_JOBS,
    isTargetJob,
  });

  validateLocales();

  console.log('\n=== PwC Switzerland Job Stats ===');
  console.log(`  Total PwC jobs: ${total}`);
  console.log(`  Added: ${added}`);
  console.log(`  Updated: ${updated}`);

  // Write per-crawler slice and reassemble global dataset
  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isTargetJob) : [];
  writeJobsCrawlerSlice(COMPANY_KEY, _sliceJobs);
  writeSummaryCrawlerSlice({
    key: COMPANY_KEY,
    label: 'PwC Switzerland',
    generatedAt: new Date().toISOString(),
    total: _sliceJobs.length,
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
  main().catch((error) => exitCrawlerOnError(error, 'PwC'));
}
