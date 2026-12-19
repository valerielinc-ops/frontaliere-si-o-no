#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
/**
 * Dedicated Julius Baer crawler runner.
 *
 * Julius Baer is a Swiss private banking group headquartered in Zurich,
 * with offices across Switzerland.
 *
 * Uses Workday ATS:
 *   Listing: POST https://juliusbaer.wd3.myworkdayjobs.com/wday/cxs/juliusbaer/External/jobs
 *   Detail:  GET  https://juliusbaer.wd3.myworkdayjobs.com/wday/cxs/juliusbaer/External/job/{path}
 *
 * NOTE: Site name changed from "JuliusBaer" to "External" (2026-03-25).
 *
 * Filters for positions in any of the 26 Swiss cantons.
 */
import { sourcePostingDateFields } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { printPublishedJobUrls, writeJobsSummary, snapshotJobSlugs, computeCrawlDiff, printCrawlChangeSummary, writeCrawlChangeSummaryToGH, setCrawlerStartTime, getCrawlerElapsedMs } from './jobs-url-helper.mjs';
import { writeJobsCrawlerSliceVerified, writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard, assembleJobsDataset, readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import { runDedicatedBaseCrawler, validateDedicatedLocaleCoverage, mergePreserveLocaleData } from './lib/dedicated-crawler-common.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
import { exitCrawlerOnError } from './lib/crawler-template.mjs';
import { sourceLocaleDescription } from './lib/source-locale-description.mjs';
import { sourceSlotTitleAndSlug, dropStaleLocaleDescriptions } from './lib/source-locale-slots.mjs';
import { slugify, normalizeSpace, stripHtml, WORKDAY_API_BASE, WORKDAY_PUBLIC_BASE, COMPANY_HOST, resolveJuliusBaerPlace, detectCategory, detectExperienceLevel, detectEmploymentType, buildPublicUrl, dropJuliusBaerFabricatedText } from './lib/julius-baer-job-parser.mjs';
import { createWorkdayRequestContext, fetchWorkdayJsonWithRetry, shouldPropagateWorkdayFetchError } from './lib/ats-clients/workday-client.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { inferAnyCanton } from './lib/target-swiss-locations.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { rewritePreparedStoredJobs } from './lib/stored-jobs-soft-exit.mjs';
import { isAuthoritativeEmptySnapshot, markAuthoritativeEmptySnapshot } from './lib/authoritative-empty-snapshot.mjs';
import { parseNonNegativeSourceCount } from './lib/source-count.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ADAPTERS_DIR = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters');

const COMPANY_KEY = 'julius-baer';
// Per-crawler-scoped scratch path — matches what runDedicatedBaseCrawler
// defaults to internally for a single-key run, so this script's own
// pre/post-crawl reads see the shared engine's actual output instead of the
// gitignored, CI-absent, cross-process-racy shared data/jobs.json (bug class
// of #3775/#3768).
const DATA_JOBS = crawlerScratchPathFor(COMPANY_KEY);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const COMPANY_NAME = 'Julius Baer';
const LOCALES = ['it', 'en', 'de', 'fr'];

function normalize(value = '') { return String(value || '').trim().toLowerCase(); }

function isJuliusBaerJob(job) {
  const key = normalize(job?.companyKey || '').replace(/[^a-z0-9]+/g, '-');
  const company = normalize(job?.company || '');
  const url = String(job?.url || '').toLowerCase();
  return key === COMPANY_KEY || key.startsWith('julius-ba') || company.includes('julius ba') || company.includes('julius bär') || url.includes('juliusbaer.wd3.myworkdayjobs.com');
}

function isTrustedDomain(rawUrl = '') {
  try { const host = new URL(rawUrl).hostname.toLowerCase(); return host === COMPANY_HOST || host.endsWith('.myworkdayjobs.com') || host.includes('juliusbaer'); }
  catch { return false; }
}

async function fetchJson(url, requestContext, options = {}) {
  const {
    timeoutMs: configuredTimeoutMs,
    method = 'GET',
    body,
    throwOnError = false,
  } = options;
  const timeoutMs = Number(configuredTimeoutMs) || Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  try {
    return await fetchWorkdayJsonWithRetry(WORKDAY_API_BASE, url, {
      method,
      body,
      timeoutMs,
      requestContext,
      userAgent: process.env.JOBS_CRAWLER_USER_AGENT ||
        'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)',
    });
  } catch (err) {
    if (shouldPropagateWorkdayFetchError(err, throwOnError)) throw err;
    console.warn(`⚠️ Fetch failed for ${url}: ${err?.message || err}`);
    return null;
  }
}

// Workday `Location_Country` facet ID for Switzerland on the Julius Baer tenant.
// This is the same Workday-wide CH identifier used by Fielmann/Lonza and other
// Workday-hosted Swiss employers; it is stable across tenants.
const SWISS_COUNTRY_FACET_ID = '187134fccb084a0ea9b4b95f23890dbe';

/**
 * Paginate the Workday API for all Switzerland-based postings.
 *
 * Previously this used a hardcoded `Location_Region_State_Province` facet ID
 * and narrow regional text probes. By fetching the whole CH country facet
 * and relying on the shared `isSwissLocation` check (all 26 Swiss cantons),
 * we capture every Swiss opening without relying on tenant-specific region
 * IDs that drift.
 */
async function listAllJobs(requestContext) {
  const seenPaths = new Set();
  const allPostings = [];

  console.log(`  🔍 Strategy: Location_Country facet filter (Switzerland: ${SWISS_COUNTRY_FACET_ID})`);
  let offset = 0;
  const limit = 20;
  let pages = 0;
  const MAX_PAGES = 100;
  // Julius Baer's Workday tenant only returns `total` on the first page —
  // subsequent pages report total=0 even when they have rows. So we capture
  // the total once and only stop when (a) we've reached it, or (b) a page
  // comes back shorter than the page size (last page).
  let knownTotal = null;
  while (true) {
    const body = JSON.stringify({ appliedFacets: { Location_Country: [SWISS_COUNTRY_FACET_ID] }, limit, offset, searchText: '' });
    const data = await fetchJson(`${WORKDAY_API_BASE}/jobs`, requestContext, {
      method: 'POST',
      body,
      throwOnError: true,
    });
    if (!data || !Array.isArray(data.jobPostings)) {
      throw new Error(`Julius Baer Workday listing page at offset=${offset} is missing jobPostings[]`);
    }
    const hasDeclaredTotal = data.total !== null && data.total !== undefined;
    const pageTotal = hasDeclaredTotal ? parseNonNegativeSourceCount(data.total) : null;
    if (hasDeclaredTotal && pageTotal === null) {
      throw new Error(`Julius Baer Workday returned an invalid total at offset=${offset}`);
    }
    if (offset === 0 && data.jobPostings.length === 0 && pageTotal === 0) {
      return markAuthoritativeEmptySnapshot([], 'Julius Baer Workday reports total=0 with an empty jobPostings array');
    }
    if (pageTotal > 0) {
      if (knownTotal !== null && knownTotal !== pageTotal) {
        throw new Error(`Julius Baer Workday total changed between pages (${knownTotal} → ${pageTotal})`);
      }
      knownTotal = pageTotal;
    }
    for (const p of data.jobPostings) {
      if (!p?.externalPath) throw new Error(`Julius Baer Workday returned a listing without externalPath at offset=${offset}`);
      if (seenPaths.has(p.externalPath)) {
        throw new Error(`Julius Baer Workday repeated externalPath ${p.externalPath} before completing pagination`);
      }
      seenPaths.add(p.externalPath);
      allPostings.push(p);
    }
    pages += 1;
    if (knownTotal !== null && allPostings.length > knownTotal) {
      throw new Error(`Julius Baer Workday returned ${allPostings.length} rows, above its declared total ${knownTotal}`);
    }
    if (knownTotal !== null && allPostings.length === knownTotal) break;
    if (data.jobPostings.length === 0) {
      throw new Error(`Julius Baer Workday returned an unverified empty page at offset=${offset}`);
    }
    if (data.jobPostings.length < limit) {
      if (knownTotal !== null && allPostings.length !== knownTotal) {
        throw new Error(`Julius Baer Workday ended after ${allPostings.length} of ${knownTotal} declared rows`);
      }
      break;
    }
    if (pages >= MAX_PAGES) {
      throw new Error(`Julius Baer Workday pagination safety cap reached after ${MAX_PAGES} pages without a verified end`);
    }
    offset += limit;
  }
  console.log(`     Found: ${allPostings.length} via facet`);

  return allPostings;
}

async function fetchJobDetail(externalPath, requestContext) {
  return fetchJson(`${WORKDAY_API_BASE}${externalPath}`, requestContext);
}

export async function fetchJuliusBaerJobs() {
  const requestContext = createWorkdayRequestContext(WORKDAY_API_BASE);
  try {
    return await fetchJuliusBaerJobsWithContext(requestContext);
  } finally {
    await requestContext.close();
  }
}

async function fetchJuliusBaerJobsWithContext(requestContext) {
  console.log(`🔍 Fetching Julius Baer jobs from Workday API`);
  console.log(`   API: ${WORKDAY_API_BASE}/jobs`);

  const allListings = await listAllJobs(requestContext);
  if (isAuthoritativeEmptySnapshot(allListings)) return allListings;
  console.log(`  📋 Total listings: ${allListings.length}`);

  // The Workday query already applies Location_Country=Switzerland. Do not
  // discard rows whose listing roll-up is ambiguous (for example "N Locations"):
  // the detail carries the requisition's structured primary location, and an
  // unresolved result there must abort the snapshot rather than disappear.
  const swissListings = allListings;
  console.log(`  📋 Swiss country-facet listings: ${swissListings.length}`);

  const jobs = [];
  for (const listing of swissListings) {
    const externalPath = listing.externalPath;
    if (!externalPath) {
      throw new Error('Julius Baer Workday country-facet listing is missing externalPath');
    }
    console.log(`  📄 Fetching detail: ${listing.title}`);
    const detail = await fetchJobDetail(externalPath, requestContext);
    const info = detail?.jobPostingInfo || {};
    const title = normalizeSpace(info.title || listing.title || '');
    if (!title || title.length < 3) {
      throw new Error(`Julius Baer Workday detail ${externalPath} has no usable title`);
    }

    const locationRaw = info.location || listing.locationsText || '';
    // The parser's one place rule: commune gazetteer, then the shared Workday
    // recovery (directory or postal code, on the req's structured Swiss country).
    const place = resolveJuliusBaerPlace(info, listing.locationsText || '');
    const city = place?.city || '';
    const inferredCanton = place?.canton || '';
    if (!city || !inferredCanton) {
      throw new Error(`Julius Baer Workday country-facet listing has unresolved Swiss location: ${title} (${locationRaw || '?'})`);
    }
    const isLuganoHq = inferredCanton === 'TI' && /\blugano\b/i.test(city);
    const postalCode = isLuganoHq ? '6900' : '';
    const streetAddress = isLuganoHq ? 'Via Pretorio 22' : '';
    const descriptionHtml = info.jobDescription || '';
    const descriptionText = stripHtml(descriptionHtml);
    const publicUrl = buildPublicUrl(externalPath);
    // The Workday description (with the bullet markup stripHtml() keeps) is
    // published in its own language slot only; the translation step fills the
    // others. Without a Workday description there is none: the runner used to
    // publish "<title> position at Julius Baer in <city>, Switzerland." and an
    // Italian company paragraph of its own ("Posizione aperta presso Julius
    // Baer a … Ruolo: …") instead, and to key German postings as `en`.
    const { description, descriptionByLocale, sourceLang } = sourceLocaleDescription(descriptionText);
    const slug = slugify(title, 'julius-baer');
    // Title and slug in the same source slot as the body (German postings are
    // `de`), not under a fixed `en` title and an `en`/`it` slug.
    const { titleByLocale, slugByLocale } = sourceSlotTitleAndSlug(title, slug, sourceLang);

    jobs.push({
      url: publicUrl, applyUrl: publicUrl, title, company: COMPANY_NAME, companyKey: COMPANY_KEY,
      location: city, canton: inferredCanton, country: 'CH',
      addressLocality: city, addressRegion: inferredCanton, addressCountry: 'CH',
      postalCode, streetAddress,
      description, descriptionByLocale,
      titleByLocale, slug, slugByLocale,
      category: detectCategory(title), ...sourcePostingDateFields(info.startDate),
      source: 'julius-baer-workday-crawler', employmentType: detectEmploymentType(info.timeType || ''),
      sourceLang,
      experienceLevel: detectExperienceLevel(title), sector: 'Banking / Wealth Management',
      _targetScope: { canton: inferredCanton, location: city },
    });
  }
  console.log(`\n📋 Total unique Julius Baer Swiss target-canton jobs: ${jobs.length}`);
  return jobs;
}

function filterEmpty(obj = {}) { if (!obj || typeof obj !== 'object') return {}; const out = {}; for (const [k, v] of Object.entries(obj)) { if (v && String(v).trim()) out[k] = v; } return out; }

async function mergeJobs(discoveredJobs) {
  const existing = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS);
  const allJobs = Array.isArray(existing) ? [...existing] : [];
  const nonCompanyJobs = allJobs.filter((j) => !isJuliusBaerJob(j));
  const existingCompanyJobs = allJobs.filter(isJuliusBaerJob);
  const fabricatedFossils = existingCompanyJobs.filter((job) => dropJuliusBaerFabricatedText(job)).length;
  if (fabricatedFossils > 0) console.log(`  🧹 Removed the former crawler-written description from ${fabricatedFossils} stored Julius Baer job(s); they will be retranslated`);

  const existingKeys = new Set(existingCompanyJobs.map((j) => extractStableJobId(j?.url)).filter(Boolean));
  const discoveredKeys = new Set(discoveredJobs.map((j) => extractStableJobId(j?.url)).filter(Boolean));
  const added = [...discoveredKeys].filter((k) => !existingKeys.has(k)).length;
  const updated = [...discoveredKeys].filter((k) => existingKeys.has(k)).length;
  const removed = [...existingKeys].filter((k) => !discoveredKeys.has(k)).length;

  // mergePreserveLocaleData matches on the stable trailing job id extracted
  // from the URL (falls back to the normalized full URL when no stable
  // token is found), so a vendor title/slug rewrite no longer orphans the
  // job's previousSlugs/previousSlugsByLocale/firstSeenAt history the way
  // the previous exact-URL-keyed merge did (issue #3699).
  const merged = mergePreserveLocaleData(existingCompanyJobs, discoveredJobs, {
    ...(isAuthoritativeEmptySnapshot(discoveredJobs) ? { retainMissingJobs: false } : {}),
  });
  // The merge keeps every non-source slot it finds: drop the ones not written
  // in their own language (an English body left under `it`) for retranslation.
  for (const job of merged) dropStaleLocaleDescriptions(job);

  const final = [...nonCompanyJobs, ...merged];
  writeJsonAtomic(DATA_JOBS, final);
  fs.mkdirSync(path.dirname(PUBLIC_JOBS), { recursive: true });
  writeJsonAtomic(PUBLIC_JOBS, final);
  console.log(`\n📦 Merge: ➕${added} 🔄${updated} 🗑️${removed} 📊${final.length}`);
  return { added, updated, removed, total: final.length };
}

function updateAdapterConfig() {
  const adapterPath = path.join(ADAPTERS_DIR, `${COMPANY_KEY}.json`);
  const adapter = fs.existsSync(adapterPath) ? JSON.parse(fs.readFileSync(adapterPath, 'utf-8')) : {};
  Object.assign(adapter, { companyKey: COMPANY_KEY, companyName: COMPANY_NAME, companyHost: COMPANY_HOST, enabled: true, priority: Math.max(adapter.priority || 0, 10), crawlerModes: ['api'], seedUrls: [WORKDAY_PUBLIC_BASE], notes: 'Workday API at juliusbaer.wd3.myworkdayjobs.com — Swiss positions across all 26 cantons; canton inferred per listing.', updatedAt: new Date().toISOString() });
  fs.mkdirSync(path.dirname(adapterPath), { recursive: true });
  fs.writeFileSync(adapterPath, JSON.stringify(adapter, null, 2) + '\n');
}

// The zero-job exits keep the stored slice: remove from it the text the
// crawler once wrote, as the merge does (stored-jobs-soft-exit.mjs).
function cleanStoredJobsOnSoftExit() {
  return rewritePreparedStoredJobs({
    prepare: (jobs) => { for (const job of jobs) dropJuliusBaerFabricatedText(job); },
    storedJobs: readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS).filter(isJuliusBaerJob),
    companyKey: COMPANY_KEY,
    companyLabel: COMPANY_NAME,
    write: (jobs, options) => writeJobsCrawlerSliceVerified(COMPANY_KEY, jobs, options),
  });
}

async function main() {
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(COMPANY_KEY, 'Julius Baer');
  console.log('═══════════════════════════════════════════════');
  console.log('  Julius Baer — Dedicated Crawler');
  console.log('═══════════════════════════════════════════════\n');

    const beforeSnapshot = snapshotJobSlugs(readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS).filter(isJuliusBaerJob))

  const discoveredJobs = await fetchJuliusBaerJobs();
  const authoritativeEmptySnapshot = isAuthoritativeEmptySnapshot(discoveredJobs);
  if (discoveredJobs.length === 0 && !authoritativeEmptySnapshot) {
    console.log('\n⚠️ No Swiss target-canton Julius Baer jobs discovered. Keeping existing.');
    const afterSnapshot = fs.existsSync(DATA_JOBS) ? snapshotJobSlugs((readJsonFile(DATA_JOBS) || []).filter(isJuliusBaerJob)) : new Map();
    printCrawlChangeSummary(computeCrawlDiff(beforeSnapshot, afterSnapshot), 'Julius Baer');
    writeCrawlChangeSummaryToGH(computeCrawlDiff(beforeSnapshot, afterSnapshot), 'Julius Baer');
    await cleanStoredJobsOnSoftExit();
    return;
  }

  updateAdapterConfig();
  await mergeJobs(discoveredJobs);
  console.log('\n🌐 Running base crawler for AI localization...');
  await runDedicatedBaseCrawler({ root: ROOT, companyKeys: COMPANY_KEY, localizeOnlyCompanyKeys: COMPANY_KEY, forceLocalizeKeys: COMPANY_KEY, disableWorkdayForce: true, localizeExistingOnly: true, extraEnv: { JOBS_CRAWLER_MAX_JOB_LINKS: '100000', JOBS_CRAWLER_MAX_GENERIC_DETAIL_PAGES: '100000' } });

  // Post-process
  if (fs.existsSync(DATA_JOBS)) {
    const jobs = readJsonFile(DATA_JOBS);
    let fixed = 0;
    for (const j of (Array.isArray(jobs) ? jobs : [])) {
      if (!isJuliusBaerJob(j)) continue;
      if (j.company !== COMPANY_NAME) { j.company = COMPANY_NAME; fixed++; }
      j.companyKey = COMPANY_KEY;
      j.country = 'CH';
      if (!j.canton && j.location) {
        const inferred = inferAnyCanton(j.location);
        if (inferred) { j.canton = inferred; fixed++; }
      }
    }
    if (fixed > 0) { writeJsonAtomic(DATA_JOBS, jobs); writeJsonAtomic(PUBLIC_JOBS, jobs); }
  }

  const finalJobs = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS);
  const companyJobs = (Array.isArray(finalJobs) ? finalJobs : []).filter(isJuliusBaerJob);
  console.log(`\n📊 Julius Baer Swiss target-canton jobs: ${companyJobs.length}`);
  const diff = computeCrawlDiff(beforeSnapshot, snapshotJobSlugs(companyJobs));
  printCrawlChangeSummary(diff, 'Julius Baer');
  writeCrawlChangeSummaryToGH(diff, 'Julius Baer');
  validateDedicatedLocaleCoverage({ strictEnvVar: 'JOBS_JULIUS_BAER_STRICT', label: 'Julius Baer', dataJobsPath: DATA_JOBS, isTargetJob: isJuliusBaerJob, locales: LOCALES, isTrustedDomain, untrustedDomainReason: 'url_not_julius_baer_domain', failWhenNoJobs: false, noJobsMessage: 'No Julius Baer Swiss target-canton jobs found.' });
  console.log('\n✅ Julius Baer crawler complete.');

  const _durationMs = getCrawlerElapsedMs();
  await writeJobsCrawlerSliceVerified(COMPANY_KEY, companyJobs, {
    observedJobs: discoveredJobs,
    skipShrinkGuard: authoritativeEmptySnapshot,
  });
  writeSummaryCrawlerSlice({ key: COMPANY_KEY, label: 'Julius Baer', generatedAt: new Date().toISOString(), total: companyJobs.length, newCount: diff.newJobs.length, updatedCount: diff.updatedJobs.length, removedCount: diff.removedJobs.length, unchangedCount: diff.unchangedCount, durationMs: _durationMs, avgDurationMs: _durationMs, durationHistory: [_durationMs], newJobs: diff.newJobs.slice(0, 30), updatedJobs: diff.updatedJobs.slice(0, 30), removedJobs: diff.removedJobs.slice(0, 30), unchangedJobs: (diff.unchangedJobs || []).slice(0, 30), authoritativeEmptySnapshot });
  await assembleJobsDataset();
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch((err) => exitCrawlerOnError(err, 'Julius Baer'));
}
