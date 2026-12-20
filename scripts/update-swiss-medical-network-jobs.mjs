#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * Dedicated Swiss Medical Network crawler runner.
 *
 * Swiss Medical Network operates 25+ healthcare facilities across Switzerland
 * (Genolier VD, Montchoisi/Lausanne VD, Valère VS, Fribourg, Bern, Zürich,
 * Neuchâtel, Sant'Anna/Moncucco TI, …). Uses SmartRecruiters as its ATS.
 *
 * Source: the complete, unfiltered official Swiss Medical Network board census
 * and the public JobPosting detail pages linked from its cards. Clinic
 * ownership is excluded from this umbrella only by exact source card labels.
 */
import { sourcePostingDateFields } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { exitCrawlerOnError } from './lib/crawler-template.mjs';
import { fileURLToPath } from 'node:url';
import { printPublishedJobUrls, writeJobsSummary, snapshotJobSlugs, computeCrawlDiff, printCrawlChangeSummary, writeCrawlChangeSummaryToGH, setCrawlerStartTime, getCrawlerElapsedMs } from './jobs-url-helper.mjs';
import { writeJobsCrawlerSlice, writeJobsCrawlerSliceVerified, writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard, assembleJobsDataset, readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import { runDedicatedBaseCrawler, validateDedicatedLocaleCoverage, mergePreserveLocaleData,
} from './lib/dedicated-crawler-common.mjs';
import { dropStaleLocaleDescriptions, sourceSlotTitleAndSlug } from './lib/source-locale-slots.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
import { sourceLocaleDescription } from './lib/source-locale-description.mjs';
import { extractSmnPostingId, slugify, dropSwissMedicalNetworkFabricatedText } from './lib/swiss-medical-network-job-parser.mjs';
import { matchesCliniqueDeGenolierPosting } from './lib/clinique-de-genolier-job-parser.mjs';
import { matchesCliniqueDeMontchoisiPosting } from './lib/clinique-de-montchoisi-job-parser.mjs';
import { matchesCliniqueDeValerePosting } from './lib/clinique-de-valere-job-parser.mjs';
import { matchesCliniqueGeneraleBeaulieuPosting } from './lib/clinique-generale-beaulieu-job-parser.mjs';
import { matchesCliniqueGeneraleSteAnnePosting } from './lib/clinique-generale-ste-anne-job-parser.mjs';
import { matchesHopitalDeMoutierPosting } from './lib/hopital-de-moutier-job-parser.mjs';
import { matchesKlinikSiloahPosting } from './lib/klinik-siloah-job-parser.mjs';
import { matchesPrivatklinikBethanienPosting } from './lib/privatklinik-bethanien-job-parser.mjs';
import { matchesPrivatklinikObachPosting } from './lib/privatklinik-obach-job-parser.mjs';
import { matchesVillaImParkPosting } from './lib/villa-im-park-job-parser.mjs';
import { inferAnyCanton } from './lib/target-swiss-locations.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { listSliceFileNames } from './lib/crawler-slice-files.mjs';
import { rewritePreparedStoredJobs } from './lib/stored-jobs-soft-exit.mjs';
import {
  fetchCompleteSwissMedicalNetworkBoardCensus,
  fetchSwissMedicalNetworkPublicPostingDetail,
  SwissMedicalNetworkPublicDetailError,
  SWISS_MEDICAL_NETWORK_BOARD_URL,
} from './lib/swiss-medical-network-public-board.mjs';
import { normalizeAnyCantonCode } from './lib/crawler-location-config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ADAPTERS_DIR = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters');

const COMPANY_KEY = 'swiss-medical-network';
// Per-crawler-scoped scratch path — matches what runDedicatedBaseCrawler
// defaults to internally for a single-key run, so this script's own
// pre/post-crawl reads see the shared engine's actual output instead of the
// gitignored, CI-absent, cross-process-racy shared data/jobs.json (bug class
// of #3775/#3768).
const DATA_JOBS = crawlerScratchPathFor(COMPANY_KEY);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const COMPANY_NAME = 'Swiss Medical Network';
const COMPANY_HOST = 'www.swissmedical.net';
const LOCALES = ['it', 'en', 'de', 'fr'];
const DEDICATED_CLINIC_MATCHERS = [
  matchesCliniqueDeGenolierPosting,
  matchesCliniqueDeMontchoisiPosting,
  matchesCliniqueDeValerePosting,
  matchesCliniqueGeneraleBeaulieuPosting,
  matchesCliniqueGeneraleSteAnnePosting,
  matchesHopitalDeMoutierPosting,
  matchesKlinikSiloahPosting,
  matchesPrivatklinikBethanienPosting,
  matchesPrivatklinikObachPosting,
  matchesVillaImParkPosting,
];

function normalize(value = '') { return String(value || '').trim().toLowerCase(); }

function isSwissMedicalJob(job) {
  const key = normalize(job?.companyKey || '').replace(/[^a-z0-9]+/g, '-');
  const company = normalize(job?.company || '');
  const url = String(job?.url || '').toLowerCase();
  return key === COMPANY_KEY || key.startsWith('swiss-medical') || company.includes('swiss medical') || company.includes('sant\'anna') || company.includes('moncucco') || url.includes('swissmedical.net') || url.includes('smartrecruiters.com/SwissMedicalNetwork');
}

function isTrustedDomain(rawUrl = '') {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    return host === 'swissmedical.net'
      || host === 'www.swissmedical.net'
      || host === 'jobs.smartrecruiters.com';
  }
  catch { return false; }
}

function detectCategory(title = '') {
  const t = normalize(title);
  if (/medico|arzt|physician|doctor|médecin/i.test(t)) return 'medical';
  if (/infermier|pflege|nurse|krankenschwester/i.test(t)) return 'nursing';
  if (/chirurg|surgeon/i.test(t)) return 'surgery';
  if (/fisioterapi|physiotherap/i.test(t)) return 'physiotherapy';
  if (/psicolog|psycholog/i.test(t)) return 'psychology';
  if (/farmaci|pharma|apothek/i.test(t)) return 'pharmacy';
  if (/amministr|admin|sachbearbeit|assistant/i.test(t)) return 'admin';
  if (/tecnic|techni|labor|lab\b/i.test(t)) return 'technical';
  if (/hr|human|recruit|personal/i.test(t)) return 'hr';
  if (/financ|contabil|buchhalt|account/i.test(t)) return 'finance';
  if (/it\b|software|system|informatik/i.test(t)) return 'technology';
  if (/manag|director|responsabil|leiter|chef/i.test(t)) return 'management';
  return 'healthcare';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(junior|entry|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprenti|assistant)/i.test(t)) return 'ENTRY';
  if (/senior|lead|head|director|chief|capo|primario/i.test(t)) return 'SENIOR';
  return 'MID';
}

/**
 * Posting ids already owned by a DEDICATED SMN clinic crawler (genolier,
 * montchoisi, valère, beaulieu, ste-anne, bethanien, obach, siloah, moutier, …).
 * They read the same SmartRecruiters tenant with a clinic filter, so the CH-wide
 * umbrella must skip those postings to avoid duplicate / canonical-churn pages
 * (the dedicated crawler keeps its stable per-clinic slug). Future dedicated SMN
 * crawlers are covered automatically — any non-umbrella slice with a
 * SwissMedicalNetwork1 URL claims its posting ids.
 */
function loadDedicatedClinicPostingIds() {
  const ids = new Set();
  const dir = path.resolve(ROOT, 'data', 'jobs', 'by-crawler');
  const files = listSliceFileNames(dir);
  for (const f of files) {
    if (f === `${COMPANY_KEY}.json`) continue; // skip the umbrella's own slice
    let data;
    try { data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8')); } catch { continue; }
    const jobs = data?.jobs || (Array.isArray(data) ? data : []);
    for (const j of jobs) {
      const id = extractSmnPostingId(j?.url);
      if (id) ids.add(id);
    }
  }
  return ids;
}

/**
 * The umbrella and dedicated clinic crawlers read the same public listing.
 * Snapshot ids remain a useful catch-all for legacy clinics, but
 * cannot prevent a new clinic posting from leaking when the umbrella and a
 * dedicated crawler run in parallel. Apply every dedicated clinic's source
 * predicate directly so ownership does not depend on which slice finishes
 * first.
 */
export function isDedicatedClinicOwnedPosting(card, dedicatedIds = new Set()) {
  const id = String(card?.id || '');
  return (id !== '' && dedicatedIds.has(id))
    || DEDICATED_CLINIC_MATCHERS.some((matches) => matches(card));
}

/**
 * Build one umbrella job from a complete source-owned public JobPosting page.
 */
export function buildJobFromPublicDetail(detail) {
  const slug = slugify(detail.title, 'swiss-medical-network');
  const city = detail.addressLocality;
  const canton = normalizeAnyCantonCode(detail.addressRegion) || inferAnyCanton(city) || '';
  const publication = sourcePostingDateFields(detail.datePosted);
  if (publication.postingDateSource !== 'reported') {
    throw new SwissMedicalNetworkPublicDetailError(
      'invalid-date-posted',
      `Official public detail ${detail.id} has no valid employer-reported datePosted`,
    );
  }
  const { description, descriptionByLocale, sourceLang } = sourceLocaleDescription(detail.description);

  return {
    url: detail.publicUrl,
    applyUrl: detail.publicUrl,
    title: detail.title,
    hiringOrganizationName: detail.hiringOrganizationName,
    company: COMPANY_NAME,
    companyKey: COMPANY_KEY,
    location: city,
    addressLocality: city,
    addressRegion: canton || detail.addressRegion,
    canton,
    country: 'CH',
    postalCode: detail.postalCode,
    streetAddress: detail.streetAddress,
    description,
    descriptionByLocale,
    // Title and slug in the body's source slot, not a fixed `en`/`it`.
    ...sourceSlotTitleAndSlug(detail.title, slug, sourceLang),
    slug,
    category: detectCategory(detail.title),
    ...publication,
    crawledAt: new Date().toISOString(),
    source: 'swiss-medical-public-board-crawler',
    employmentType: detail.employmentType,
    experienceLevel: detectExperienceLevel(detail.title),
    sector: 'Sanità / Healthcare',
    _targetScope: { canton, location: city },
    sourceLang,
  };
}

async function mergeJobs(discoveredJobs) {
  const existing = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS);
  const allJobs = Array.isArray(existing) ? [...existing] : [];
  const nonCompanyJobs = allJobs.filter((j) => !isSwissMedicalJob(j));
  const existingCompanyJobs = allJobs.filter(isSwissMedicalJob);
  const fabricatedFossils = existingCompanyJobs.filter((job) => dropSwissMedicalNetworkFabricatedText(job)).length;
  if (fabricatedFossils > 0) console.log(`  🧹 Removed the former crawler-written description from ${fabricatedFossils} stored Swiss Medical Network job(s); they will be retranslated`);

  const existingKeys = new Set(existingCompanyJobs.map((j) => extractStableJobId(j?.url)).filter(Boolean));
  const discoveredKeys = new Set(discoveredJobs.map((j) => extractStableJobId(j?.url)).filter(Boolean));
  const added = [...discoveredKeys].filter((k) => !existingKeys.has(k)).length;
  const updated = [...discoveredKeys].filter((k) => existingKeys.has(k)).length;
  const removed = [...existingKeys].filter((k) => !discoveredKeys.has(k)).length;

  // mergePreserveLocaleData matches on the stable trailing job id extracted
  // from the URL (falls back to the normalized full URL when no stable
  // token is found), so a SmartRecruiters title/slug rewrite no longer
  // orphans the job's previousSlugs/previousSlugsByLocale/firstSeenAt
  // history the way the previous exact-URL-keyed merge did (issue #3699).
  const merged = mergePreserveLocaleData(existingCompanyJobs, discoveredJobs).map((job) => ({
    ...job,
    company: COMPANY_NAME,
    companyKey: COMPANY_KEY,
    source: 'swiss-medical-public-board-crawler',
  }));
  // Non-source slots the merge kept that are not in their own language go
  // back to the translation pipeline.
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
  Object.assign(adapter, {
    companyKey: COMPANY_KEY,
    companyName: COMPANY_NAME,
    companyHost: COMPANY_HOST,
    enabled: true,
    priority: Math.max(adapter.priority || 0, 10),
    crawlerModes: ['html'],
    seedUrls: [SWISS_MEDICAL_NETWORK_BOARD_URL],
    notes: 'Swiss Medical Network — complete unfiltered public board census; linked JobPosting detail pages.',
    updatedAt: new Date().toISOString(),
  });
  fs.mkdirSync(path.dirname(adapterPath), { recursive: true });
  fs.writeFileSync(adapterPath, JSON.stringify(adapter, null, 2) + '\n');
}

function runBaseCrawler() {
  return runDedicatedBaseCrawler({ root: ROOT, companyKeys: COMPANY_KEY, localizeOnlyCompanyKeys: COMPANY_KEY, forceLocalizeKeys: COMPANY_KEY, localizeExistingOnly: true, extraEnv: { JOBS_CRAWLER_MAX_JOB_LINKS: '100000', JOBS_CRAWLER_MAX_GENERIC_DETAIL_PAGES: '100000' } });
}

// The zero-job exits keep the stored slice: remove from it the text the
// crawler once wrote, as the merge does (stored-jobs-soft-exit.mjs).
function cleanStoredJobsOnSoftExit() {
  return rewritePreparedStoredJobs({
    prepare: (jobs) => { for (const job of jobs) dropSwissMedicalNetworkFabricatedText(job); },
    storedJobs: readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS).filter(isSwissMedicalJob),
    companyKey: COMPANY_KEY,
    companyLabel: COMPANY_NAME,
    write: (jobs, options) => writeJobsCrawlerSliceVerified(COMPANY_KEY, jobs, options),
  });
}

async function main() {
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(COMPANY_KEY, 'Swiss Medical Network');
  console.log('═══════════════════════════════════════════════');
  console.log('  Swiss Medical Network — Dedicated Crawler');
  console.log('═══════════════════════════════════════════════\n');

    const beforeSnapshot = snapshotJobSlugs(readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS).filter(isSwissMedicalJob))

  // One two-pass complete census drives the umbrella and every dedicated
  // clinic parser. Only source-owned card labels decide clinic ownership.
  const census = await fetchCompleteSwissMedicalNetworkBoardCensus();
  const dedicatedIds = loadDedicatedClinicPostingIds();
  const postings = census.cards.filter((card) => !isDedicatedClinicOwnedPosting(card, dedicatedIds));
  const skippedDedicated = census.cards.length - postings.length;
  console.log(`  📋 Public board: ${postings.length} / ${census.total} cards for the umbrella (skipped ${skippedDedicated} exact clinic-owned labels)`);

  // Build the complete detail set before any write. A single linked detail
  // failure leaves the previous snapshot intact instead of publishing a
  // partial board.
  const discoveredJobs = [];
  for (const card of postings) {
    // eslint-disable-next-line no-await-in-loop
    const detail = await fetchSwissMedicalNetworkPublicPostingDetail(card);
    const job = buildJobFromPublicDetail(detail);
    console.log(`    ✅ ${job.title} → ${job.location || '?'} (${job.canton || '?'})`);
    discoveredJobs.push(job);
    // Small delay to be respectful to the public posting host.
    await new Promise((r) => setTimeout(r, 150));
  }

  updateAdapterConfig();
  await mergeJobs(discoveredJobs);
  // The base crawler seeds the per-crawler slice from the fresh data/jobs.json
  // before localizing (see runDedicatedBaseCrawler), so the stale committed
  // slice no longer collapses the freshly-expanded crawl.
  console.log('\n🌐 Running base crawler for AI localization...');
  await runBaseCrawler();

  // Post-process
  if (fs.existsSync(DATA_JOBS)) {
    const jobs = readJsonFile(DATA_JOBS);
    let fixed = 0;
    for (const j of (Array.isArray(jobs) ? jobs : [])) { if (!isSwissMedicalJob(j)) continue; if (j.company !== COMPANY_NAME) { j.company = COMPANY_NAME; fixed++; } j.companyKey = COMPANY_KEY; j.country = 'CH'; if (!j.canton) { const c = inferAnyCanton(j.location || j.addressLocality || ''); if (c) { j.canton = c; fixed++; } } }
    if (fixed > 0) { writeJsonAtomic(DATA_JOBS, jobs); writeJsonAtomic(PUBLIC_JOBS, jobs); }
  }

  const finalJobs = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS);
  const companyJobs = (Array.isArray(finalJobs) ? finalJobs : []).filter(isSwissMedicalJob);
  console.log(`\n📊 Swiss Medical Network jobs: ${companyJobs.length}`);
  const afterSnapshot = snapshotJobSlugs(companyJobs);
  const diff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(diff, 'Swiss Medical Network');
  writeCrawlChangeSummaryToGH(diff, 'Swiss Medical Network');

  validateDedicatedLocaleCoverage({ strictEnvVar: 'JOBS_SWISS_MEDICAL_STRICT', label: 'Swiss Medical Network', dataJobsPath: DATA_JOBS, isTargetJob: isSwissMedicalJob, locales: LOCALES, isTrustedDomain, untrustedDomainReason: 'url_not_swiss_medical_domain', failWhenNoJobs: false, noJobsMessage: 'No Swiss Medical Network jobs found.' });
  console.log('\n✅ Swiss Medical Network crawler complete.');

  const _durationMs = getCrawlerElapsedMs();
  writeJobsCrawlerSlice(COMPANY_KEY, companyJobs);
  writeSummaryCrawlerSlice({ key: COMPANY_KEY, label: 'Swiss Medical Network', generatedAt: new Date().toISOString(), total: companyJobs.length, newCount: diff.newJobs.length, updatedCount: diff.updatedJobs.length, removedCount: diff.removedJobs.length, unchangedCount: diff.unchangedCount, durationMs: _durationMs, avgDurationMs: _durationMs, durationHistory: [_durationMs], newJobs: diff.newJobs.slice(0, 30), updatedJobs: diff.updatedJobs.slice(0, 30), removedJobs: diff.removedJobs.slice(0, 30), unchangedJobs: (diff.unchangedJobs || []).slice(0, 30) });
  await assembleJobsDataset();
}

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((err) => exitCrawlerOnError(err, 'Swiss Medical Network'));
}
