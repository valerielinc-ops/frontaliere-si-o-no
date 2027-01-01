#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
/**
 * Artificialy — Dedicated Crawler
 *
 * Collects the company careers pages and the Artificialy JazzHR tenant.
 * Publishes Swiss vacancies with indexable source descriptions.
 * A JazzHR vacancy can retire after an exact closure probe and complete
 * JazzHR listing evidence for the same run.
 *
 * Artificialy: Swiss AI company, offices in Lugano (TI) and Zurich.
 * Specializes in finance, healthcare, manufacturing AI solutions.
 */

import { sourcePostingDateFields, mergeSourcePostingDates } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
  writeJobsCrawlerSlice,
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
  mergeLocaleTextMap,
  captureLostSlugs,
} from './lib/dedicated-crawler-common.mjs';
import {
  parseArtificialyCareerPage,
  parseArtificialyLinkedInJobPage,
  isArtificialySwissRelevant,
  inferArtificialyCanton,
  inferArtificialyCategory,
  buildArtificialyLocalizedContent,
  isArtificialyLinkedInJobUrl,
} from './lib/artificialy-job-parser.mjs';
import { exitCrawlerOnError, fetchHtml } from './lib/crawler-template.mjs';
import { fetchHtmlViaJinaWithRetry } from './lib/jina-proxy.mjs';
import { toLinkedInGuestEndpoint } from './lib/validate-job-url.mjs';
import { dropFabricatedDescription } from './lib/drop-fabricated-description.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { writeJsonAtomic as writeJson } from './lib/atomic-write-json.mjs';
import { rewritePreparedStoredJobs } from './lib/stored-jobs-soft-exit.mjs';
import { meetsSourceBodyFloor } from './lib/source-body-floor.mjs';
import {
  createCrawlerFetchReceipt,
  finalizeCrawlerFetchReceipt,
  recordCrawlerFetchReceiptPage,
} from './lib/crawler-fetch-receipt.mjs';
import {
  ARTIFICIALY_JAZZHR_LISTING,
  artificialyJazzHrPostingId,
  artificialyJazzHrStableId,
  confirmArtificialyJazzHrRetirements,
  fetchArtificialyJazzHrListings,
} from './lib/artificialy-jazzhr.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
// Per-crawler-scoped scratch path (never shared with sibling crawlers in the
// same crawler-group CI job -- no cross-process race possible by construction).
const SCRATCH_KEY = path.basename(fileURLToPath(import.meta.url), '.mjs');
const DATA_JOBS = path.join(os.tmpdir(), `frontaliere-jobs-scratch-${SCRATCH_KEY}.json`);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const ADAPTER_PATH = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters', 'artificialy.json');

const COMPANY_KEY = 'artificialy';
const COMPANY_NAME = 'Artificialy';
const COMPANY_HOST = 'artificialy.com';
const COMPANY_DOMAIN = 'artificialy.com';
const CAREER_URLS = [
  'https://www.artificialy.com/company',
  'https://www.artificialy.com/it/career',
  'https://www.artificialy.com/career',
];
const LOCALES = ['it', 'en', 'de', 'fr'];

const TIMEOUT_MS = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 25000;
const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 3000;
const DETAIL_DELAY_MS = 250;

/**
 * A listing without at least the source-body floor is metadata, not an
 * indexable job page. Keep it out of the dedicated pipeline so the locale
 * validator can distinguish a listing-only source response from a parser
 * regression; a zero usable-listing result takes the existing soft-exit path.
 */
export function filterArtificialyListingsWithIndexableSourceBody(listings = []) {
  return (Array.isArray(listings) ? listings : []).filter((listing) =>
    meetsSourceBodyFloor(listing?.description || ''),
  );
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

async function fetchText(url, timeoutMs = TIMEOUT_MS) {
  return fetchArtificialyHtml(fetchHtml, url, timeoutMs);
}

function fetchArtificialyHtml(fetchImpl, url, timeoutMs) {
  return fetchImpl(url, {
    timeoutMs,
    headers: {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept-Language': 'it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
    },
  });
}

function fetchTextWithImpl(url, timeoutMs = TIMEOUT_MS, fetchImpl = fetchHtml) {
  return fetchArtificialyHtml(fetchImpl, url, timeoutMs);
}

/**
 * LinkedIn's public job-view page is rate-limited in CI even while the
 * employer's career page remains reachable. Use the public guest endpoint for
 * the detail request, then give a 429 one clean-IP rescue through Jina before
 * the crawler's fail-closed empty-slice path preserves the previous jobs.
 *
 * @param {string} rawUrl
 * @param {{timeoutMs?: number, fetchHtmlImpl?: Function, jinaFetchImpl?: Function}} [options]
 * @returns {Promise<string>}
 */
export async function fetchArtificialyDetailHtml(
  rawUrl,
  {
    timeoutMs = TIMEOUT_MS,
    fetchHtmlImpl = fetchHtml,
    jinaFetchImpl = fetchHtmlViaJinaWithRetry,
  } = {},
) {
  const guestUrl = toLinkedInGuestEndpoint(rawUrl);
  const targetUrl = guestUrl || rawUrl;
  try {
    return await fetchTextWithImpl(targetUrl, timeoutMs, fetchHtmlImpl);
  } catch (error) {
    // A 429 is a response from LinkedIn, not proof that the source is empty.
    // The shared fetchHtml helper deliberately does not proxy rate limits for
    // every crawler; this detail-only fallback uses the clean-IP route where it
    // is known to be the failing boundary.
    if (!guestUrl || error?.status !== 429) throw error;
    const rescuedHtml = await jinaFetchImpl(guestUrl, { timeoutMs });
    if (rescuedHtml != null) return rescuedHtml;
    throw error;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTargetJob(job = {}) {
  const key = normalizeKey(job.companyKey || job.company || '');
  const company = normalize(job.company || '');
  const url = String(job.url || '').toLowerCase();
  return (
    key === COMPANY_KEY ||
    company === 'artificialy' ||
    url.includes('artificialy.com')
  );
}

function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host.endsWith('artificialy.com') || host.endsWith('linkedin.com') || Boolean(artificialyJazzHrPostingId(rawUrl));
  } catch {
    return false;
  }
}

/**
 * The career page is a listing surface: its cards carry only short summaries.
 * Resolve their LinkedIn detail pages before applying the source-body floor so
 * a markup change cannot turn every otherwise-live vacancy into an empty crawl.
 */
async function enrichArtificialyListings(listings) {
  const enriched = [];
  const stats = { attempted: 0, fetchFailures: 0, selectorMisses: 0 };

  for (const listing of listings) {
    if (meetsSourceBodyFloor(listing?.description || '') || !isArtificialyLinkedInJobUrl(listing?.applyUrl)) {
      enriched.push(listing);
      continue;
    }

    stats.attempted += 1;
    try {
      const detailHtml = await fetchArtificialyDetailHtml(listing.applyUrl);
      const detail = parseArtificialyLinkedInJobPage(detailHtml);
      if (detail.description) {
        enriched.push({
          ...listing,
          description: detail.description,
          location: detail.location || listing.location,
        });
      } else {
        stats.selectorMisses += 1;
        enriched.push(listing);
        console.warn(`  ⚠️ No publishable LinkedIn source body for ${listing.title}`);
      }
    } catch (err) {
      stats.fetchFailures += 1;
      enriched.push(listing);
      console.warn(`  ⚠️ LinkedIn detail fetch failed for ${listing.title}: ${err.message}`);
    }

    if (DETAIL_DELAY_MS > 0) await sleep(DETAIL_DELAY_MS);
  }

  return { listings: enriched, stats };
}

export async function fetchArtificialyCareerPage(fetchImpl = fetchText) {
  const receipt = createCrawlerFetchReceipt({ companyKey: COMPANY_KEY, seedUrls: CAREER_URLS });
  const finish = (items, discovered, fetchOutcome, abortKind) => ({
    items, discovered, parsed: items.length, fetchOutcome, abortKind,
    fetchReceipt: finalizeCrawlerFetchReceipt(receipt, { fetchOutcome }),
  });
  let fetchedPage = false;
  let blockedPage = false;
  let discoveredCount = 0;
  let detailAttempts = 0;
  let detailFetchFailures = 0;
  let detailSelectorMisses = 0;

  for (const url of CAREER_URLS) {
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        console.log(`  Fetching ${url} (attempt ${attempt + 1})...`);
        const html = await fetchImpl(url);
        recordCrawlerFetchReceiptPage(receipt, {}, url, 'listing');
        fetchedPage = true;
        const { items: parsedItems, blocked } = parseArtificialyCareerPage(html);

        if (blocked) {
          blockedPage = true;
          console.log(`  Cloudflare challenge detected on ${url}`);
          if (attempt < MAX_RETRIES) {
            console.log(`  Retrying in ${RETRY_DELAY_MS / 1000}s...`);
            await sleep(RETRY_DELAY_MS);
            continue;
          }
          break;
        }

        discoveredCount = Math.max(discoveredCount, parsedItems.length);
        const enriched = await enrichArtificialyListings(parsedItems);
        detailAttempts += enriched.stats.attempted;
        detailFetchFailures += enriched.stats.fetchFailures;
        detailSelectorMisses += enriched.stats.selectorMisses;
        const items = filterArtificialyListingsWithIndexableSourceBody(enriched.listings);
        if (items.length > 0) {
          console.log(`  Found ${items.length} jobs from ${url}`);
          return finish(items, parsedItems.length, 'ok', null);
        }

        const thinCount = enriched.listings.length - items.length;
        const reason = thinCount > 0
          ? `${thinCount} listing(s) had no indexable source body (under 50 words)`
          : 'no jobs extracted';
        console.log(`  ${reason} from ${url} (HTML length: ${html.length})`);
        break;
      } catch (err) {
        recordCrawlerFetchReceiptPage(receipt, { status: err.status }, url, 'listing');
        console.log(`  Fetch failed for ${url}: ${err.message}`);
        if (attempt < MAX_RETRIES) {
          await sleep(RETRY_DELAY_MS);
          continue;
        }
      }
    }
  }

  const fetchOutcome = !fetchedPage
    ? 'connection_error'
    : blockedPage && discoveredCount === 0
      ? 'anti_bot_block'
      : discoveredCount > 0 && detailFetchFailures === detailAttempts && detailAttempts > 0
        ? 'connection_error'
        : 'selector_miss';
  const abortKind = fetchOutcome === 'connection_error' || fetchOutcome === 'anti_bot_block'
    ? 'connection-level-fetch'
    : 'no-jobs-parsed';
  if (detailSelectorMisses > 0) {
    console.warn(`  ⚠️ ${detailSelectorMisses} LinkedIn detail page(s) did not expose a publishable body`);
  }
  return finish([], discoveredCount, fetchOutcome, abortKind);
}

async function fetchAllListings() {
  console.log('Fetching Artificialy career page...');

  const result = await fetchArtificialyCareerPage();
  console.log(`Total jobs found: ${result.items.length}`);

  // Keep only jobs with a location in one of the 26 target cantons.
  const swissJobs = result.items.filter(isArtificialySwissRelevant);
  console.log(`Swiss target locations: ${swissJobs.length}`);

  const filteredEmpty = result.items.length > 0 && swissJobs.length === 0;
  const fetchOutcome = filteredEmpty ? 'filtered_empty' : result.fetchOutcome;
  return {
    ...result,
    items: swissJobs,
    parsed: swissJobs.length,
    fetchOutcome,
    fetchReceipt: { ...result.fetchReceipt, fetchOutcome },
    abortKind: filteredEmpty ? null : result.abortKind,
  };
}

export async function fetchArtificialySourceListings({
  fetchLegacy = fetchAllListings,
  fetchJazzHr = fetchArtificialyJazzHrListings,
} = {}) {
  const results = await Promise.allSettled([Promise.resolve().then(fetchLegacy), Promise.resolve().then(fetchJazzHr)]);
  const [legacy, jazzHr] = results.map((result, index) => {
    if (result.status === 'fulfilled') return result.value;
    const receipt = createCrawlerFetchReceipt({
      companyKey: COMPANY_KEY,
      seedUrls: index === 0 ? CAREER_URLS : [ARTIFICIALY_JAZZHR_LISTING],
    });
    const fetchOutcome = 'connection_error';
    return {
      items: [], discovered: 0, parsed: 0, fetchOutcome, abortKind: 'connection-level-fetch',
      fetchReceipt: finalizeCrawlerFetchReceipt(receipt, { fetchOutcome, fetchDetail: result.reason?.message }),
    };
  });
  const preferred = legacy.items.length && !jazzHr.items.length
    ? legacy
    : legacy.fetchOutcome === 'filtered_empty' && jazzHr.fetchOutcome !== 'ok'
      ? legacy
      : jazzHr;
  return {
    ...preferred,
    items: [...legacy.items, ...jazzHr.items],
    discovered: legacy.discovered + jazzHr.discovered,
    parsed: legacy.parsed + jazzHr.parsed,
    sourceFetchReceipts: { legacy: legacy.fetchReceipt, jazzHr: jazzHr.fetchReceipt },
    jazzHr,
  };
}

function buildArtificialyJob(row) {
  const sourceLang = detectLang(`${row.title} ${row.description}`, 'it');
  const localized = buildArtificialyLocalizedContent({ ...row, sourceLang });
  const canton = inferArtificialyCanton(row);
  const detailUrl = row.applyUrl || `${CAREER_URLS[0]}`;
  const jazzHrId = artificialyJazzHrPostingId(detailUrl);
  return {
    ...(jazzHrId ? { id: artificialyJazzHrStableId(jazzHrId) } : {}),
    title: localized.titleByLocale.it,
    slug: localized.slugByLocale.it,
    url: detailUrl,
    applyUrl: row.applyUrl || detailUrl,
    company: COMPANY_NAME,
    companyKey: COMPANY_KEY,
    companyDomain: COMPANY_DOMAIN,
    location: row.location || 'Switzerland',
    addressLocality: row.location || 'Switzerland',
    addressRegion: canton,
    addressCountry: 'CH',
    canton,
    country: 'CH',
    category: inferArtificialyCategory(row.title),
    sector: 'Intelligenza Artificiale',
    source: 'artificialy-dedicated-crawler',
    sourceLang,
    ...sourcePostingDateFields(row.datePosted),
    validThrough: row.validThrough || '',
    employmentType: 'full-time',
    contractType: 'full-time',
    description: localized.description,
    titleByLocale: localized.titleByLocale,
    descriptionByLocale: localized.descriptionByLocale,
    slugByLocale: localized.slugByLocale,
  };
}

// The sentence the builder used to write, in all four slots, for a posting without text:
// "Artificialy cerca <title> con sede a <place>. Azienda svizzera specializzata…".
// Only ever recognised, to be removed from stored records (issue 5253).
const ARTIFICIALY_FABRICATED_RE = /Artificialy cerca [^\n]* con sede a [^\n]*\. Azienda svizzera specializzata in intelligenza artificiale/;

/**
 * Remove, from a stored job, the text this runner used to write itself
 * (ARTIFICIALY_FABRICATED_RE): the slots that carry it, the flat
 * `description`, and the translations made from it, flagging the job for
 * retranslation (`dropFabricatedDescription`). The merge keeps stored locale
 * slots, so without this they would outlive the fix; the runner calls it on
 * its stored jobs right before the merge.
 *
 * @returns {boolean} true when the job changed.
 */
export function dropArtificialyFabricatedText(job) {
  return dropFabricatedDescription(job, ARTIFICIALY_FABRICATED_RE);
}

function jobMatchKey(job = {}) {
  const jazzHrId = artificialyJazzHrPostingId(job.url);
  return jazzHrId
    ? `jazzhr:${jazzHrId}`
    : extractStableJobId(job.url) || String(job.slug || '').trim().toLowerCase();
}

const GENERIC_ARTIFICIALY_LOCATION_KEYS = new Set([
  'ch', 'schweiz', 'swiss', 'switzerland', 'suisse', 'svizzera',
]);

function artificialyLocationKey(job = {}) {
  const city = String(job.location || '').split(',')[0].trim();
  const key = normalizeKey(city);
  return key && !GENERIC_ARTIFICIALY_LOCATION_KEYS.has(key)
    ? key
    : null;
}

/** Matching role names flag ambiguity across sources. They never move identity or history. */
export function selectArtificialySourceUpserts(existing, discovered) {
  const titles = (job) => [job.title, ...Object.values(job.titleByLocale || {})]
    .map((title) => String(title || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const differentKnownLocations = (left, right) => {
    const leftLocation = artificialyLocationKey(left);
    const rightLocation = artificialyLocationKey(right);
    return Boolean(leftLocation && rightLocation && leftLocation !== rightLocation);
  };
  const priorKeys = new Set(existing.map(jobMatchKey));
  const items = [];
  let quarantined = 0;
  for (const job of discovered) {
    const fromJazzHr = Boolean(artificialyJazzHrPostingId(job.url));
    const names = new Set(titles(job));
    const ambiguous = !priorKeys.has(jobMatchKey(job)) && [...existing, ...discovered].some((other) => (
      Boolean(artificialyJazzHrPostingId(other.url)) !== fromJazzHr
      && titles(other).some((name) => names.has(name))
      // A shared title alone cannot identify one posting across providers.
      // Only distinct, explicit source cities disambiguate; an absent or
      // generic location remains ambiguous and fail-closed.
      && !differentKnownLocations(job, other)
    ));
    if (ambiguous) quarantined += 1;
    else items.push(job);
  }
  return { items, quarantined };
}

export function mergeArtificialySourceRows(targetExisting, discoveredJobs, retirementProof = []) {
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
    };
    captureLostSlugs(merged, prev.slugByLocale, prev.slug, 20);
    return merged;
  });

  // Neither provider's absence can close an offer from another provider.
  const observedKeys = new Set(mergedTarget.map(jobMatchKey));
  const retiredRows = new Set(retirementProof.map(({ job }) => job));
  mergedTarget.push(...targetExisting.filter((job) => !observedKeys.has(jobMatchKey(job)) && !retiredRows.has(job)));
  return { mergedTarget, added, updated };
}

function mergeJobs(discoveredJobs, existing, retirementProof) {
  const nonTargetJobs = existing.filter((job) => !isTargetJob(job));
  const targetExisting = existing.filter(isTargetJob);
  const fossils = targetExisting.filter((job) => dropArtificialyFabricatedText(job)).length;
  if (fossils > 0) console.log(`  🧹 Removed the former invented description from ${fossils} stored Artificialy job(s); they will be retranslated`);
  const beforeSnapshot = snapshotJobSlugs(targetExisting);
  const { mergedTarget, added, updated } = mergeArtificialySourceRows(targetExisting, discoveredJobs, retirementProof);
  const allJobs = [...nonTargetJobs, ...mergedTarget];
  writeJson(DATA_JOBS, allJobs);
  writeJson(PUBLIC_JOBS, allJobs);

  const afterSnapshot = snapshotJobSlugs(mergedTarget);
  const diff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(diff, 'Artificialy');
  writeCrawlChangeSummaryToGH(diff, 'Artificialy');
  writeJobsSummary(mergedTarget, 'Artificialy');
  printPublishedJobUrls(mergedTarget, 'Artificialy');
  return { total: mergedTarget.length, added, updated, diff, mergedTarget };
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
    seedUrls: CAREER_URLS,
    notes: 'Dedicated Artificialy crawler keeps Swiss-located openings across the target cantons. Swiss AI company with offices in Lugano (TI) and Zurich. Specializes in AI solutions for finance, healthcare, manufacturing. Site behind Cloudflare managed challenge — may intermittently block automated requests.',
    updatedAt: new Date().toISOString(),
    seedMetaByUrl,
  });
}

function validateLocales() {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_ARTIFICIALY_STRICT',
    label: 'Artificialy',
    dataJobsPath: DATA_JOBS,
    isTargetJob,
    locales: LOCALES,
    isTrustedDomain,
    untrustedDomainReason: 'url_not_artificialy_domain',
    failWhenNoJobs: false,
    noJobsMessage: 'No Artificialy Swiss-located jobs found after dedicated crawl (site may be Cloudflare-blocked).',
    detectSourceLang: (text, job) => job?.sourceLang || detectLang(text, 'it'),
  });
}

// The zero-job exits keep the stored slice: remove from it the text the
// crawler once wrote, as the merge does (stored-jobs-soft-exit.mjs).
function cleanStoredJobsOnSoftExit() {
  return rewritePreparedStoredJobs({
    prepare: (jobs) => { for (const job of jobs) dropArtificialyFabricatedText(job); },
    storedJobs: readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS).filter(isTargetJob),
    companyKey: COMPANY_KEY,
    companyLabel: COMPANY_NAME,
    write: (jobs, options) => writeJobsCrawlerSliceVerified(COMPANY_KEY, jobs, options),
  });
}

export async function writeArtificialySlice(jobs, observedJobs, retirementProof) {
  if (!retirementProof.length) {
    writeJobsCrawlerSlice(COMPANY_KEY, jobs, { observedJobs });
    return;
  }
  await writeJobsCrawlerSliceVerified(COMPANY_KEY, jobs, {
    observedJobs,
    housekeepingProof: retirementProof,
    // Complete, exact closure evidence is handled by the writer's proof path.
    // A shrink that reaches this callback has no complete retirement proof.
    validate: async () => {
      throw new Error('[artificialy] Refusing shrink without exact JazzHR closure evidence for every removed row');
    },
  });
}

async function main() {
  setCrawlerStartTime();
  const counts = { discovered: null, parsed: null, lastFetchOutcome: null, abortKind: null };
  registerCrawlerSummaryGuard(COMPANY_KEY, 'Artificialy', counts);
  console.log('===============================================');
  console.log('  Artificialy — Dedicated Crawler');
  console.log('===============================================');
  console.log(`  URLs: ${CAREER_URLS.join(', ')}\n`);

  const crawl = await fetchArtificialySourceListings();
  counts.discovered = crawl.discovered;
  counts.parsed = crawl.parsed;
  counts.lastFetchOutcome = crawl.fetchOutcome;
  counts.abortKind = crawl.abortKind;
  counts.fetchReceipt = crawl.fetchReceipt;
  const existing = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS);
  const selected = selectArtificialySourceUpserts(existing.filter(isTargetJob), crawl.items.map(buildArtificialyJob));
  const retirementProof = await confirmArtificialyJazzHrRetirements(existing, crawl.jazzHr);
  const sourceEvidence = {
    fetchReceipt: counts.fetchReceipt,
    sourceFetchReceipts: crawl.sourceFetchReceipts,
    jazzHrListedIds: crawl.jazzHr.listedPostingIds || [],
    crossSourceQuarantined: selected.quarantined,
  };
  if (selected.quarantined > 0) {
    console.warn(`  ⚠️ ${selected.quarantined} cross-source vacancy match(es) quarantined without exact posting proof`);
  }
  if (selected.items.length === 0 && retirementProof.length === 0) {
    printCrawlChangeSummary({ newJobs: [], updatedJobs: [], removedJobs: [], unchangedCount: 0 }, COMPANY_NAME);
    await cleanStoredJobsOnSoftExit();
    writeSummaryCrawlerSlice({
      key: COMPANY_KEY,
      label: COMPANY_NAME,
      generatedAt: new Date().toISOString(),
      total: 0,
      discovered: counts.discovered,
      parsed: counts.parsed,
      written: 0,
      lastFetchOutcome: counts.lastFetchOutcome,
      ...sourceEvidence,
      abortKind: counts.abortKind || (selected.quarantined ? 'no-jobs-parsed' : null),
      earlyExit: true,
      exitCode: 0,
      newCount: 0,
      updatedCount: 0,
      removedCount: 0,
      unchangedCount: 0,
      newJobs: [],
      updatedJobs: [],
      removedJobs: [],
      unchangedJobs: [],
    });
    return;
  }

  const { total, added, updated, diff, mergedTarget } = mergeJobs(selected.items, existing, retirementProof);
  updateAdapterConfig(mergedTarget);

  console.log('\nRunning locale fill for Artificialy jobs...');
  await translateMissingJobLocales({
    dataJobsPath: DATA_JOBS,
    isTargetJob,
  });

  validateLocales();

  console.log('\n=== Artificialy Job Stats ===');
  console.log(`  Total Artificialy Swiss jobs: ${total}`);
  console.log(`  Added: ${added}`);
  console.log(`  Updated: ${updated}`);

  // Write per-crawler slice and reassemble global dataset
  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isTargetJob) : [];
  await writeArtificialySlice(_sliceJobs, selected.items, retirementProof);
  writeSummaryCrawlerSlice({
    key: COMPANY_KEY,
    label: 'Artificialy',
    generatedAt: new Date().toISOString(),
    total: _sliceJobs.length,
    discovered: counts.discovered,
    parsed: counts.parsed,
    written: _sliceJobs.length,
    lastFetchOutcome: counts.lastFetchOutcome || 'ok',
    ...sourceEvidence,
    jazzHrRetirementEvidence: retirementProof.map(({ job, status }) => ({ id: artificialyJazzHrPostingId(job.url), url: job.url, status })),
    abortKind: null,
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
  main().catch((error) => exitCrawlerOnError(error, 'Artificialy'));
}
