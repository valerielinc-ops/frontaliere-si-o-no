#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * Dedicated JYSK crawler runner.
 *
 * JYSK is a Danish retail chain with stores across Switzerland.
 * Their Swiss-German jobs portal is a Drupal CMS site at jobs.de.jysk.ch.
 *
 * This script:
 *   1. Scrapes the listing page at /offene-stellen to discover all job detail URLs.
 *   2. Writes discovered URLs as seed URLs in the adapter config.
 *   3. Runs the shared base crawler which fetches each detail page and
 *      parses JSON-LD JobPosting structured data.
 *   4. The shared infrastructure filters for locations in any Swiss canton.
 *   5. Translates missing locales and validates coverage.
 *
 * JYSK has stores in Sant'Antonino (TI) and Samedan/St. Moritz (GR) area.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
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
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import {
  runDedicatedBaseCrawler,
  translateMissingJobLocales,
  validateDedicatedLocaleCoverage,
  detectLang,
  normalize,
  normalizeKey,
} from './lib/dedicated-crawler-common.mjs';
import { exitCrawlerOnError, fetchHtml } from './lib/crawler-template.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { archiveRemovedJobsToSlice, releasePublishedFromArchive } from './lib/expired-jobs-archive.mjs';
import { closureCheckEnabled, probeVacancyPage } from './lib/unlisted-closure-check.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { readExpiredSliceRows } from './lib/expired-slice-store.mjs';
import { reconcileJyskRequisitions } from './lib/jysk-requisition-reconciliation.mjs';

/* ── Constants ─────────────────────────────────────────────── */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ADAPTERS_DIR = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters');

const JYSK_KEY = 'jysk';
// Per-crawler-scoped scratch path — matches what runDedicatedBaseCrawler
// defaults to internally for a single-key run, so this script's own
// pre/post-crawl reads see the shared engine's actual output instead of the
// gitignored, CI-absent, cross-process-racy shared data/jobs.json (bug class
// of #3775/#3768).
const DATA_JOBS = crawlerScratchPathFor(JYSK_KEY);
const JYSK_COMPANY_NAME = 'JYSK';
const JYSK_HOST = 'jobs.de.jysk.ch';
const JYSK_LISTING_URL = 'https://jobs.de.jysk.ch/offene-stellen';

const UA =
  process.env.JOBS_CRAWLER_USER_AGENT ||
  'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';

const JYSK_MAX_LISTING_PAGES = 30;
const JYSK_CLOSURE_GAP_MS = 1000;

/* ── Matchers ──────────────────────────────────────────────── */
function isJyskJob(job) {
  const key = normalizeKey(job?.companyKey || job?.company || '');
  const company = normalize(job?.company || '');
  const url = String(job?.url || '').toLowerCase();
  const host = (() => {
    try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
  })();
  return (
    key === JYSK_KEY ||
    key.includes('jysk') ||
    company.includes('jysk') ||
    host === JYSK_HOST ||
    host.endsWith('.jysk.ch')
  );
}

/* ── Discovery ─────────────────────────────────────────────── */
/**
 * Scrape the JYSK open positions listing page to discover all job detail URLs.
 * The listing page is server-rendered HTML (Drupal CMS) with links like:
 *   /offene-stellen/{slug}
 */
export async function fetchJyskJobUrls(options = {}) {
  const timeoutMs = Number(options.timeoutMs) || Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 12000;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  console.log(`🔍 Fetching JYSK listing page: ${JYSK_LISTING_URL}`);

  try {
    const urlPattern = /href="(\/offene-stellen\/[^"]+)"/g;
    const urls = new Set();
    let discoveredOccurrences = 0;
    // The Drupal listing is paged (?page=1, ?page=2…): the first page alone
    // held 40 of 83 vacancies on 25-12.
    for (let page = 0; ; page += 1) {
      if (page >= JYSK_MAX_LISTING_PAGES) {
        throw new Error(`JYSK discovery invariant failed: listing pager beyond ${JYSK_MAX_LISTING_PAGES} pages.`);
      }
      const html = await fetchHtml(page ? `${JYSK_LISTING_URL}?page=${page}` : JYSK_LISTING_URL, {
        fetchImpl,
        retries: options.retries,
        retryBaseMs: options.retryBaseMs,
        timeoutMs,
        headers: {
          Accept: 'text/html',
          'User-Agent': UA,
        },
      });

      if (!/<title[^>]*>[^<]*JYSK Open Positions/i.test(html)) {
        throw new Error('JYSK discovery failed: listing identity marker missing.');
      }

      for (const [, slug] of html.matchAll(urlPattern)) {
        discoveredOccurrences += 1;
        if (slug === '/offene-stellen' || slug === '/offene-stellen/') continue;
        const parsed = new URL(slug, JYSK_LISTING_URL);
        parsed.hash = '';
        parsed.search = '';
        if (parsed.protocol !== 'https:' || parsed.hostname !== JYSK_HOST
            || !/^\/offene-stellen\/[^/]+$/.test(parsed.pathname)) {
          throw new Error(`JYSK discovery invariant failed: non-canonical detail URL ${parsed.href}.`);
        }
        urls.add(parsed.href);
      }
      if (!html.includes('pager__item--next')) break;
    }

    console.log(`✅ Discovered ${urls.size} JYSK job detail URLs`);
    return {
      urls: [...urls].sort((a, b) => a.localeCompare(b)),
      sourceZero: urls.size === 0,
      discoveredOccurrences,
      duplicateIdentity: Math.max(0, discoveredOccurrences - urls.size),
    };
  } catch (err) {
    if (String(err?.message || '').startsWith('JYSK discovery')) throw err;
    throw new Error(`JYSK discovery failed: ${err.message}`, { cause: err });
  }
}

/* ── Adapter ───────────────────────────────────────────────── */
export function buildJyskAdapterConfig(baseAdapter, seedUrls, updatedAt = new Date().toISOString()) {
  return {
    ...(baseAdapter || {}),
    seedUrls,
    updatedAt,
  };
}

export function assertJyskAdapterParity(adapter, seedUrls) {
  if (!isDeepStrictEqual(adapter?.seedUrls, seedUrls)) {
    throw new Error('JYSK adapter parity failed: persisted seeds differ from the verified Drupal listing.');
  }
  return true;
}

export function ensureAdapterSeedUrls(
  seedUrls,
  adapterPath = path.join(ADAPTERS_DIR, `${JYSK_KEY}.json`),
  updatedAt = new Date().toISOString(),
) {
  const baseAdapter = fs.existsSync(adapterPath)
    ? JSON.parse(fs.readFileSync(adapterPath, 'utf-8'))
    : {
      companyKey: JYSK_KEY,
      companyName: JYSK_COMPANY_NAME,
      companyHost: JYSK_HOST,
      enabled: true,
      priority: 10,
      crawlerModes: ['jsonld', 'html', 'generic_ats'],
      notes: 'JYSK Swiss-German careers portal (Drupal CMS). Detail pages have JSON-LD JobPosting. Seed URLs auto-discovered from /offene-stellen listing page.',
    };
  const adapter = buildJyskAdapterConfig(baseAdapter, seedUrls, updatedAt);
  writeJsonAtomic(adapterPath, adapter);
  const persisted = JSON.parse(fs.readFileSync(adapterPath, 'utf-8'));
  assertJyskAdapterParity(persisted, seedUrls);
  console.log(`📝 Adapter ${JYSK_KEY} updated with ${seedUrls.length} seed URLs (Drupal parity verified).`);
  return persisted;
}

/* ── Base Crawler ──────────────────────────────────────────── */
export function buildJyskCrawlerEnv(env = process.env) {
  return {
    JOBS_CRAWLER_MAX_JOB_LINKS: env.JOBS_CRAWLER_MAX_JOB_LINKS || '100000',
    JOBS_CRAWLER_MAX_GENERIC_DETAIL_PAGES: env.JOBS_CRAWLER_MAX_GENERIC_DETAIL_PAGES || '100000',
    JOBS_CRAWLER_FETCH_RETRIES: env.JOBS_CRAWLER_FETCH_RETRIES || '2',
    JOBS_CRAWLER_CONCURRENCY: env.JOBS_CRAWLER_CONCURRENCY || '4',
    // JYSK's Drupal detail pages can fail on the GitHub Actions direct-egress
    // path. Use the existing host-gated Jina clean-egress transport for this
    // source only; the shared crawler keeps the original canonical URL and
    // retains its direct-fetch fallback if the proxy is unavailable.
    JOBS_CRAWLER_FETCH_PROXY: env.JOBS_CRAWLER_FETCH_PROXY || JYSK_HOST,
  };
}

function runBaseCrawler() {
  return runDedicatedBaseCrawler({
    root: ROOT,
    companyKeys: JYSK_KEY,
    localizeOnlyCompanyKeys: JYSK_KEY,
    forceLocalizeKeys: JYSK_KEY,
    disableWorkdayForce: true,
    extraEnv: buildJyskCrawlerEnv(),
  });
}

/* ── Stats & Validation ────────────────────────────────────── */
function logStats(beforeSnapshot = new Map()) {
  if (!fs.existsSync(DATA_JOBS)) {
    console.log('ℹ️ jobs.json not found — no stats available.');
    return { total: 0 };
  }
  const raw = readJsonFile(DATA_JOBS);
  const allJobs = Array.isArray(raw) ? raw : [];
  const jobs = allJobs.filter(isJyskJob);
  const byCanton = new Map();
  for (const job of jobs) {
    const canton = normalize(job?.canton).toUpperCase() || '??';
    byCanton.set(canton, (byCanton.get(canton) || 0) + 1);
  }

  console.log(`\n📊 === JYSK Job Stats ===`);
  console.log(`  🛋️ Total JYSK jobs: ${jobs.length}`);
  console.log(`  🗺️ Swiss canton distribution: ${[...byCanton.entries()].sort().map(([canton, count]) => `${canton}=${count}`).join(', ') || 'none detected'}`);
  console.log('');

  const afterSnapshot = snapshotJobSlugs(jobs);
  const crawlDiff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(crawlDiff, 'JYSK');
  writeCrawlChangeSummaryToGH(crawlDiff, 'JYSK');

  return { total: jobs.length, crawlDiff };

}

function validateLocaleCoverage() {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_JYSK_STRICT',
    label: 'JYSK',
    dataJobsPath: DATA_JOBS,
    isTargetJob: isJyskJob,
    noJobsMessage: 'No JYSK jobs found after crawl.',
    maxToleratedMissingDescriptions: 5,
  });
}

/* ── Closure ───────────────────────────────────────────────── */

/**
 * The base crawler only refreshes what is listed, so a stored ad that left the
 * listing stayed published for good (21 of 48 such ads answered 404 on 25-12).
 * Its own page decides: only a proof of closure retires it, and the first
 * block stops the reading.
 */
export async function splitClosedJyskJobs(jobs, listedUrls, {
  probe = probeVacancyPage,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const listed = new Set(listedUrls);
  const kept = [];
  const closed = [];
  const live = [];
  const verdicts = new Map();
  let blocked = false;
  for (const job of jobs) {
    if (listed.has(job.url)) live.push(job);
    else if (isExactJyskDetailUrl(job.url)) {
      if (!blocked && !verdicts.has(job.url)) {
        await wait(JYSK_CLOSURE_GAP_MS);
        const verdict = await probe(job);
        verdicts.set(job.url, verdict.state);
        blocked = String(verdict.reason).startsWith('blocked-');
      }
      if (verdicts.get(job.url) === 'closed') {
        closed.push(job);
        continue;
      }
      if (verdicts.get(job.url) === 'open') live.push(job);
    }
    kept.push(job);
  }
  return { kept, closed, live };
}

function isExactJyskDetailUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === `https://${JYSK_HOST}` && !url.username && !url.password
      && !url.search && !url.hash && /^\/offene-stellen\/[^/]+\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

export function jyskCrawlSeeds(listedUrls, confirmedLiveJobs) {
  return [...new Set([...listedUrls, ...confirmedLiveJobs.map(({ url }) => url)])];
}

export async function crawlWithJyskSeeds(
  listedUrls,
  crawlUrls,
  { persist = ensureAdapterSeedUrls, crawl = runBaseCrawler } = {},
) {
  // The temporary crawl can include confirmed open postings off the listing.
  // Restore the persisted adapter whenever it differs from the listing.
  try {
    persist(crawlUrls);
    return await crawl();
  } finally {
    const listingParity = crawlUrls.length === listedUrls.length
      && crawlUrls.every((url, index) => url === listedUrls[index]);
    if (!listingParity) persist(listedUrls);
  }
}

/* ── Main ──────────────────────────────────────────────────── */
async function main() {
  setCrawlerStartTime();
  const summaryCounts = {
    discovered: null,
    parsed: null,
    lastFetchOutcome: null,
    abortKind: null,
  };
  registerCrawlerSummaryGuard(JYSK_KEY, 'JYSK', summaryCounts);
  console.log('🛋️ Running dedicated JYSK jobs crawler...');
  console.log(`   Portal: ${JYSK_HOST} (Drupal CMS)`);
  console.log('');

  // Step 1: Discover job detail URLs from the listing page
  const discovery = await fetchJyskJobUrls();
  const detailUrls = discovery.urls;
  summaryCounts.discovered = detailUrls.length;
  summaryCounts.lastFetchOutcome = discovery.sourceZero ? 'selector_miss' : 'ok';
  if (discovery.sourceZero) {
    // The title marker proves that the page belongs to JYSK, but an empty link
    // set is not proof that the board has no vacancies. Keep the live slice and
    // name this fail-closed bail-out so crawler-health can route it to the
    // discovery/parser boundary instead of reporting an anonymous exit guard.
    summaryCounts.parsed = 0;
    summaryCounts.abortKind = 'no-jobs-parsed';
    console.log('⚠️ No JYSK job URLs discovered without an empty-board proof; preserving the existing slice.');
    return;
  }

  // Snapshot before crawl for diff summary
  const beforeJobs = readExistingCrawlerJobs(JYSK_KEY, DATA_JOBS).filter(isJyskJob);
  const _beforeSnapshot = snapshotJobSlugs(beforeJobs);
  const checkUnlisted = closureCheckEnabled(JYSK_KEY, { declared: true });
  const lifecycle = checkUnlisted
    ? await splitClosedJyskJobs(beforeJobs, detailUrls)
    : { closed: [], live: [] };
  const crawlUrls = jyskCrawlSeeds(detailUrls, lifecycle.live);

  const crawlResult = await crawlWithJyskSeeds(detailUrls, crawlUrls);
  const observedJobs = Array.isArray(crawlResult?.observedJobs) ? crawlResult.observedJobs : null;
  summaryCounts.parsed = observedJobs?.length ?? null;

  // Step 3b: Stamp sourceLang on JYSK jobs
  if (fs.existsSync(DATA_JOBS)) {
    const raw = readJsonFile(DATA_JOBS);
    if (Array.isArray(raw)) {
      for (const job of raw) {
        if (isJyskJob(job) && !job.sourceLang) {
          job.sourceLang = detectLang((job.description || job.title || ''), 'de');
        }
      }
      writeJsonAtomic(DATA_JOBS, raw);
    }
  }

  // Step 4: Translate missing locales
  await translateMissingJobLocales({
    dataJobsPath: DATA_JOBS,
    isTargetJob: isJyskJob,
  });

  // Coalesce only source-proven requisitions, after localized AG routes exist.
  const workingJobs = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const isUsableObservation = observedJobs?.length && Array.isArray(workingJobs);
  const reconciled = isUsableObservation ? await reconcileJyskRequisitions({
    jobs: workingJobs,
    priorJobs: beforeJobs,
    observedJobs,
    moves: readJsonFile(path.join(ROOT, 'data', 'job-canton-relocations.json')),
    archivedJobs: readExpiredSliceRows(JYSK_KEY),
  }) : { coalesced: [], observedJobs: [] };
  if (reconciled.coalesced.length) writeJsonAtomic(DATA_JOBS, reconciled.jobs);

  // Step 5: Stats + validation
  const stats = logStats(_beforeSnapshot);
  const crawlDiff = stats.crawlDiff;
  if (stats.total === 0) {
    summaryCounts.abortKind = 'no-jobs-parsed';
    console.log('⚠️ No JYSK jobs found after a non-empty discovery; preserving the existing slice and recording the fail-closed result.');
    return;
  }

  validateLocaleCoverage();

  // Write per-crawler slice and reassemble global dataset
  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isJyskJob) : [];
  const observed = new Set(reconciled.observedJobs.map((job) => job?.url).filter(Boolean));
  const closedUrls = new Set(lifecycle.closed.map(({ url }) => url).filter((url) => !observed.has(url)));
  const verifiedLiveUrls = new Set(checkUnlisted ? crawlUrls : []);
  const kept = _sliceJobs.filter(({ url }) => !closedUrls.has(url));
  const closed = _sliceJobs.filter(({ url }) => closedUrls.has(url));
  const live = kept.filter(({ url }) => verifiedLiveUrls.has(url));
  if (closed.length > 0) {
    console.log(`  📦 ${closed.length} ad(s) gone from the listing and closed on their own page: archived.`);
    // Archive first: interrupted here, the next run reads the page again and
    // removes the duplicate; the other order would lose the address.
    archiveRemovedJobsToSlice(closed, JYSK_KEY);
  }
  const archive = releasePublishedFromArchive(live, JYSK_KEY);
  if (archive.released > 0) console.log(`  ♻️ ${archive.released} expired record(s) of published ads folded back into them.`);
  writeJobsCrawlerSlice(JYSK_KEY, kept, {
    observedJobs: reconciled.observedJobs,
    jyskRequisitionHandoffs: reconciled.coalesced,
  });
  archive.commit();
  writeSummaryCrawlerSlice({
    key: JYSK_KEY,
    label: 'JYSK',
    generatedAt: new Date().toISOString(),
    total: kept.length,
    newCount: crawlDiff.newJobs.length,
    updatedCount: crawlDiff.updatedJobs.length,
    removedCount: crawlDiff.removedJobs.length + closed.length,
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

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((err) => exitCrawlerOnError(err, 'JYSK'));
}
