#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
/**
 * Dedicated Bracco Suisse S.A. crawler runner.
 *
 * Bracco Group is an Italian multinational in healthcare/diagnostic imaging.
 * Bracco Suisse S.A. publishes Swiss openings across the nationwide target
 * scope; Cadempino (Ticino) and Plan-les-Ouates (Geneva) are known offices,
 * not a geographic allowlist.
 *
 * The Bracco careers site uses Workday (myworkdayjobs.com) with a REST API:
 *   - Listing: POST /wday/cxs/bracco/BraccoCareers/jobs
 *   - Detail:  GET  /wday/cxs/bracco/BraccoCareers/job/{externalPath}
 *
 * Discovery flow:
 *   1. Query Workday API for all postings and keep everything not proven foreign
 *   2. Fetch full job detail for each listing
 *   3. Build job objects with canonical Workday URLs
 *   4. Merge into data/jobs.json (add new, update existing, prune stale)
 *   5. Run the base crawler for AI localization (4 locales)
 *   6. Post-process: fix company name, location, canton
 *   7. Validate locale coverage across IT/EN/DE/FR
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { printPublishedJobUrls, writeJobsSummary, snapshotJobSlugs, computeCrawlDiff, printCrawlChangeSummary, writeCrawlChangeSummaryToGH, setCrawlerStartTime, getCrawlerElapsedMs } from './jobs-url-helper.mjs';
import {
  writeJobsCrawlerSlice,
  writeJobsCrawlerSliceVerified,
  writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard,
  markCrawlerSummaryAbortKind,
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import { validateJobUrls } from './lib/validate-job-url.mjs';
import { parseNonNegativeSourceCount } from './lib/source-count.mjs';
import {
  runDedicatedBaseCrawler,
  validateDedicatedLocaleCoverage,
  mergePreserveLocaleData,
  isLocationExplicitlyForeign,
} from './lib/dedicated-crawler-common.mjs';
import { isRetryBudgetExhausted } from './lib/transient-fetch.mjs';
import { WORKDAY_COOLDOWN_ABORT_KIND, isWorkdayCooldownError } from './lib/crawler-fetch-outcome.mjs';
import { dropStaleLocaleDescriptions, sourceSlotTitleAndSlug } from './lib/source-locale-slots.mjs';
import { crawledAtFromObservation } from './lib/source-crawl-observation.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
import { exitCrawlerOnError, isConnectionLevelFetchError } from './lib/crawler-template.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import {
  dropFabricatedLocaleText,
  dropTranslationsOfFabricatedSource,
  sourceLocaleDescription,
} from './lib/source-locale-description.mjs';
import {
  isSwissLocationText,
  isTargetSwissLocation,
  inferAnyCanton,
} from './lib/target-swiss-locations.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { truncateSlugAtWordBoundary } from './lib/slug-truncate.mjs';
import { createWorkdayRequestContext, fetchWorkdayJsonWithRetry, firstLocationSegment, WorkdayRateLimitError, workdayPostingDateFields } from './lib/ats-clients/workday-client.mjs';
import {
  recoverWorkdayPrimarySwissPlace,
  workdayStructuredForeignPrimaryCountry,
} from './lib/workday-swiss-job-parser-common.mjs';
import { meetsSourceBodyFloor } from './lib/source-body-floor.mjs';
import { keepStoredSourceBodies } from './lib/stored-source-body.mjs';
import { rewritePreparedStoredJobs } from './lib/stored-jobs-soft-exit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BRACCO_KEY = 'bracco';
// Per-crawler-scoped scratch path — matches what runDedicatedBaseCrawler
// defaults to internally for a single-key run, so this script's own
// pre/post-crawl reads see the shared engine's actual output instead of the
// gitignored, CI-absent, cross-process-racy shared data/jobs.json (bug class
// of #3775/#3768).
const DATA_JOBS = crawlerScratchPathFor(BRACCO_KEY);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const ADAPTERS_DIR = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters');
const BRACCO_COMPANY_NAME = 'Bracco Suisse S.A.';
const BRACCO_COMPANY_HOST = 'bracco.wd103.myworkdayjobs.com';
const BRACCO_API_BASE = 'https://bracco.wd103.myworkdayjobs.com/wday/cxs/bracco/BraccoCareers';
const BRACCO_PUBLIC_BASE = 'https://bracco.wd103.myworkdayjobs.com/it-IT/BraccoCareers';
const LOCALES = ['it', 'en', 'de', 'fr'];

// Switzerland discovery — text-based via the authoritative shared helpers
// (all-26-canton BFS municipality data),
// NOT brittle Workday location UUIDs. Workday recycles/renames location facet
// IDs whenever Bracco restructures sites (the old Cadempino/Plan-les-Ouates
// UUIDs would vanish from the facet list → 0 jobs). We instead fetch all Bracco
// postings and keep the ones whose location text resolves to Switzerland, so the
// crawler self-heals when Bracco adds/renames CH locations.

// ─────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function slugify(text = '', suffix = '') {
  let s = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (suffix) {
    s = `${s}-${suffix}`.replace(/--+/g, '-');
  }
  return truncateSlugAtWordBoundary(s, 200);
}

function stripHtml(html = '') {
  return html
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    // Open each <li> as a line-start bullet so list structure survives the strip (#2476).
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/(?:p|li|h[1-6]|div|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#8211;/g, '–')
    .replace(/&#8217;/g, "'")
    .replace(/&#8220;/g, '"')
    .replace(/&#8221;/g, '"')
    .replace(/\u00a0/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isBraccoJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = String(job?.url || '').toLowerCase();

  return (
    key === BRACCO_KEY ||
    key === 'bracco-suisse-s-a' ||
    key.startsWith('bracco') ||
    company.includes('bracco') ||
    url.includes('bracco.wd103.myworkdayjobs.com')
  );
}

function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === BRACCO_COMPANY_HOST || host.endsWith('.myworkdayjobs.com');
  } catch {
    return false;
  }
}

// ─────────────────────────────────────────────────────────────
// Workday API
// ─────────────────────────────────────────────────────────────

async function fetchJson(url, requestContext, options = {}) {
  const { timeoutMs: requestedTimeoutMs, method = 'GET', body } = options;
  const timeoutMs = requestedTimeoutMs || 20000;
  try {
    return await fetchWorkdayJsonWithRetry(BRACCO_API_BASE, url, {
      method,
      body,
      timeoutMs,
      userAgent: process.env.JOBS_CRAWLER_USER_AGENT ||
        'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)',
      requestContext,
    });
  } catch (err) {
    console.warn(`⚠️ Fetch failed for ${url}: ${err.message}`);
    throw err;
  }
}

/**
 * List candidate Swiss Bracco postings via Workday API.
 *
 * We do NOT filter by Workday location facet IDs (they go stale whenever Bracco
 * restructures sites). Instead we page through ALL postings and keep:
 *   - single-location postings whose locationsText resolves to Switzerland;
 *   - multi-location postings (e.g. "2 Locations") whose Swiss membership can
 *     only be confirmed from the detail page → handed downstream for resolution.
 * Pagination uses limit/offset and stops on a short/empty page (the genuine end
 * of results). The first page's `total` is used only as a positive upper bound:
 * an unfiltered Workday query can echo total:0 alongside a full page of postings,
 * so we never break on `offset >= total` when total is 0 (that would drop every
 * posting on pages 2+). A very high safety cap bounds a broken tenant; reaching
 * it throws instead of publishing an unverified partial result.
 */
async function listSwissJobs(requestContext) {
  const candidates = [];
  let offset = 0;
  let total = null;
  let pages = 0;
  let scanned = 0;
  const limit = 20;
  const MAX_PAGES_WITHOUT_TERMINATOR = 10000;

  while (true) {
    const body = JSON.stringify({
      appliedFacets: {},
      limit,
      offset,
      searchText: '',
    });

    const data = await fetchJson(`${BRACCO_API_BASE}/jobs`, requestContext, {
      method: 'POST',
      body,
    });

    if (!data || !Array.isArray(data.jobPostings)) {
      throw new Error('Bracco Workday listing response has no jobPostings array');
    }

    const hasDeclaredTotal = data.total !== null && data.total !== undefined;
    const declaredTotal = hasDeclaredTotal ? parseNonNegativeSourceCount(data.total) : null;
    if (hasDeclaredTotal && declaredTotal === null) {
      throw new Error(`Bracco Workday pagination returned an invalid declared total at offset ${offset}`);
    }
    if (declaredTotal > 0) {
      if (total !== null && total !== declaredTotal) {
        throw new Error(`Bracco Workday pagination total changed from ${total} to ${declaredTotal}`);
      }
      total = declaredTotal;
    }
    pages += 1;
    scanned += data.jobPostings.length;

    for (const posting of data.jobPostings) {
      const locText = posting.locationsText || '';
      // Exclude only source rows that are explicitly foreign. A missing or
      // unclassified listing location may still resolve to Switzerland in its detail.
      if (!isLocationExplicitlyForeign(locText)) candidates.push(posting);
    }

    offset += data.jobPostings.length;
    // Stop on a short/empty page. Trust `total` as an upper bound ONLY when
    // positive: an unfiltered query echoing total:0 with a full page must not
    // break here, or every posting on pages 2+ is silently dropped.
    if (data.jobPostings.length < limit) {
      if (total > 0 && scanned < total) {
        throw new Error(`Bracco Workday listing truncated: scanned ${scanned} of declared ${total} postings`);
      }
      break;
    }
    if (total > 0 && offset >= total) break;
    if (pages >= MAX_PAGES_WITHOUT_TERMINATOR) {
      throw new Error(`Bracco Workday listing did not terminate after ${MAX_PAGES_WITHOUT_TERMINATOR} pages (scanned ${scanned}; declared total ${total || 'unknown'})`);
    }
  }

  console.log(`  📚 Scanned ${scanned} Workday listing record(s) across ${pages} page(s) (declared total: ${total ?? 'not provided'}).`);
  return candidates;
}

/**
 * Fetch full detail for a single job via Workday API.
 */
async function fetchJobDetail(externalPath, requestContext) {
  try {
    return await fetchJson(`${BRACCO_API_BASE}${externalPath}`, requestContext);
  } catch (err) {
    // A detail endpoint that stays rate-limited after the shared retry budget
    // is exhausted means the snapshot is incomplete. Let main() preserve the
    // previous slice instead of silently publishing a partial listing.
    if (err instanceof WorkdayRateLimitError || isRetryBudgetExhausted(err)) throw err;
    console.warn(`⚠️ Bracco detail unavailable for ${externalPath}: ${err.message}`);
    return null;
  }
}

// ─────────────────────────────────────────────────────────────
// Location & canton mapping
// ─────────────────────────────────────────────────────────────

function parseWorkdayLocation(locText = '') {
  return firstLocationSegment(locText);
}

function inferCanton(location = '') {
  // Crawler keeps any Swiss location text (not just the 2 known offices —
  // see isSwissLocationText usage above, "other CH" self-heal), so canton
  // resolution must cover all 26 cantons via the BFS municipality registry
  // instead of a hand-rolled dict of just Cadempino/Plan-les-Ouates + a few
  // extra cities (would silently return '' for any other real Swiss site).
  return inferAnyCanton(location);
}

// ─────────────────────────────────────────────────────────────
// Job building
// ─────────────────────────────────────────────────────────────

function detectCategory(title = '') {
  const t = normalize(title);
  if (/engineer|developer|software|it\b|system|data|devops|cyber|network/i.test(t)) return 'technology';
  if (/qa|quality|validation|compliance|regulator/i.test(t)) return 'quality';
  if (/scientist|research|r&d|laboratory|lab\b|clinical/i.test(t)) return 'science';
  if (/produc|manufactur|operator|technic/i.test(t)) return 'production';
  if (/sales|commercial|marketing|brand|communication/i.test(t)) return 'sales';
  if (/legal|counsel|lawyer/i.test(t)) return 'legal';
  if (/account|financ|controller|audit/i.test(t)) return 'finance';
  if (/hr|human|recruit|people|talent/i.test(t)) return 'hr';
  if (/logistic|supply|warehouse|procurement|buyer/i.test(t)) return 'logistics';
  if (/field\s*service|service\s*tech|maintenance|install/i.test(t)) return 'service';
  if (/manag|director|head|lead|chief|vp\b/i.test(t)) return 'management';
  if (/improv|lean|continuous|optimi/i.test(t)) return 'operations';
  return 'general';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(junior|jr\.?|entry|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagist|apprenti)/i.test(t)) return 'ENTRY';
  if (/senior|sr\.?|lead|head|director|manager|principal|chief|vp\b/i.test(t)) return 'SENIOR';
  return 'MID';
}

function detectEmploymentType(timeType = '') {
  const t = normalize(timeType);
  if (t.includes('full')) return 'FULL_TIME';
  if (t.includes('part')) return 'PART_TIME';
  return 'FULL_TIME';
}

/**
 * Description fields of one posting: the Workday `jobDescription` text in its
 * own language. The runner used to append an English paragraph about Bracco
 * Suisse to it and to write an Italian company blurb of its own into
 * `descriptionByLocale.it` ("Posizione aperta presso Bracco Suisse S.A. a …");
 * neither was published by the source.
 * Under the shared word floor (50 words) nothing is emitted: the merge keeps
 * the stored source body, or the job is not published this run.
 */
export function buildBraccoDescriptionFields(title, descriptionText, location) {
  // Only the posting's own text over the shared word floor: nothing under it
  // (the merge keeps the stored source body, or omits the job this run).
  return sourceLocaleDescription(meetsSourceBodyFloor(descriptionText) ? descriptionText : '');
}

// Fossils of the removed builders in stored jobs (see source-locale-description.mjs).
const BRACCO_IT_BLURB_RE = /^Posizione aperta presso Bracco Suisse S\.A\. a [\s\S]*Gruppo Bracco/;
const BRACCO_APPENDED_BLURB_RE = /Bracco Suisse S\.A\. is part of the Bracco Group, an international leader in diagnostic imaging and healthcare\./;

/** Remove the fabricated text of the former builders from a stored job. */
export function dropBraccoFabricatedText(job) {
  const it = dropFabricatedLocaleText(job, 'it', BRACCO_IT_BLURB_RE);
  const derived = dropTranslationsOfFabricatedSource(job, BRACCO_APPENDED_BLURB_RE);
  return it || derived;
}

/**
 * Build a canonical public URL for a Workday job.
 * Format: https://bracco.wd103.myworkdayjobs.com/it-IT/BraccoCareers/job/{path}
 */
function buildPublicUrl(externalPath) {
  // externalPath is like "/job/CHE---Cadempino/FIELD-SERVICE-TECHNICIAN_"
  return `${BRACCO_PUBLIC_BASE}${externalPath}`;
}

// ─────────────────────────────────────────────────────────────
// Fetch and build all Bracco Swiss jobs
// ─────────────────────────────────────────────────────────────

export async function fetchBraccoJobs({ browserFallback } = {}) {
  const requestContext = createWorkdayRequestContext(BRACCO_API_BASE, { browserFallback });
  try {
    return await fetchBraccoJobsWithContext(requestContext);
  } finally {
    await requestContext.close();
  }
}

async function fetchBraccoJobsWithContext(requestContext) {
  console.log(`🔍 Fetching Bracco Suisse S.A. jobs from Workday API`);
  console.log(`   API: ${BRACCO_API_BASE}/jobs`);
  console.log(`   Classifying Swiss and unverified locations across all 26 cantons\n`);

  const listings = await listSwissJobs(requestContext);
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No Swiss job listings returned from Workday API.');
    return [];
  }

  const crawledAt = crawledAtFromObservation(new Date());
  if (!crawledAt) return [];

  console.log(`  📋 Swiss job listings found: ${listings.length}`);

  const jobs = [];
  for (const listing of listings) {
    const externalPath = listing.externalPath;
    if (!externalPath) throw new Error('Bracco Workday Swiss listing is missing externalPath ID.');

    console.log(`  📄 Fetching detail: ${listing.title}`);
    const detail = await fetchJobDetail(externalPath, requestContext);

    const info = detail?.jobPostingInfo || {};
    const title = normalizeSpace(info.title || listing.title || '');
    if (!title || title.length < 3) {
      throw new Error(`Bracco Workday Swiss candidate ${externalPath} has no usable title.`);
    }

    // Resolve the Swiss city. Multi-location postings ("N Locations") only
    // reveal their real sites here, so we must confirm Switzerland membership
    // from the detail page rather than assuming a Swiss fallback.
    const additionalLocations = Array.isArray(info.additionalLocations)
      ? info.additionalLocations.map((l) => (typeof l === 'string' ? l : l?.descriptor || ''))
      : [];
    const locationCandidates = [
      info.location || '',
      ...additionalLocations,
      listing.locationsText || '',
    ];

    const swissLoc = locationCandidates.find((l) => isSwissLocationText(l));
    const parsedCity = swissLoc ? parseWorkdayLocation(swissLoc) : '';
    const parsedConcrete = parsedCity && isTargetSwissLocation(parsedCity, { includeBorderProximity: false });
    // A primary the commune gazetteer cannot place (a locality, an address)
    // gets the shared Workday recovery: official directory or postal code,
    // only on the req's structured Swiss country (workday-swiss-job-parser-common).
    const recovered = parsedConcrete && inferCanton(parsedCity) ? null : recoverWorkdayPrimarySwissPlace(info);
    if (!swissLoc && !recovered) {
      const primaryLocation = info.location || listing.locationsText || '';
      const foreignEvidence = workdayStructuredForeignPrimaryCountry(info)
        || (isLocationExplicitlyForeign(primaryLocation) ? primaryLocation : '');
      if (foreignEvidence) {
        console.log(`  ⏭️  Skipped — explicit foreign primary location (${foreignEvidence})`);
        continue;
      }
      throw new Error(`Bracco Workday candidate ${externalPath} has no verifiable Swiss or explicit foreign location: ${primaryLocation || '(empty)'}.`);
    }

    const city = recovered ? recovered.location : parsedCity;
    // A country-only descriptor proves Switzerland but does not identify the
    // vacancy's locality. Never turn that incomplete source data into a fixed
    // Cadempino address.
    if (!recovered && !parsedConcrete) {
      throw new Error(`Bracco Workday Swiss candidate ${externalPath} has no concrete locality: ${city || 'unknown'}.`);
    }
    const canton = recovered ? recovered.canton : inferCanton(city);
    if (!canton) {
      throw new Error(`Bracco Workday Swiss candidate ${externalPath} has no inferable canton for ${city}.`);
    }
    const country = 'CH';

    const descriptionHtml = info.jobDescription || '';
    const descriptionText = stripHtml(descriptionHtml);
    const publicUrl = buildPublicUrl(externalPath);

    const { description, descriptionByLocale, sourceLang } = buildBraccoDescriptionFields(title, descriptionText, city);

    const slug = slugify(title, 'bracco-suisse');
    const employmentType = detectEmploymentType(info.timeType || '');
    const jobReqId = info.jobReqId || (listing.bulletFields || [])[0] || '';

    const job = {
      url: publicUrl,
      applyUrl: publicUrl,
      title,
      company: BRACCO_COMPANY_NAME,
      companyKey: BRACCO_KEY,
      location: city,
      canton,
      country,
      description,
      descriptionByLocale,
      // Title and slug in the body's source slot, not a fixed `en`/`it`.
      ...sourceSlotTitleAndSlug(title, slug, sourceLang),
      slug,
      category: detectCategory(title),
      ...workdayPostingDateFields(detail),
      crawledAt,
      source: 'bracco-workday-crawler',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sourceLang,
      sector: 'Healthcare / Imaging diagnostico',
      _targetScope: { canton, location: city },
    };

    if (jobReqId) {
      job.jobReqId = jobReqId;
    }

    jobs.push(job);
  }

  console.log(`\n📋 Total unique Bracco jobs discovered: ${jobs.length}`);
  return jobs;
}

// ─────────────────────────────────────────────────────────────
// Merge into data/jobs.json
// ─────────────────────────────────────────────────────────────

function filterEmpty(obj = {}) {
  if (!obj || typeof obj !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v && String(v).trim()) out[k] = v;
  }
  return out;
}

async function mergeBraccoJobs(discoveredJobs) {
  const existing = readExistingCrawlerJobs(BRACCO_KEY, DATA_JOBS);
  const allJobs = Array.isArray(existing) ? [...existing] : [];

  const nonBraccoJobs = allJobs.filter((j) => !isBraccoJob(j));
  const existingBraccoJobs = allJobs.filter(isBraccoJob);
  const fossils = existingBraccoJobs.filter((job) => dropBraccoFabricatedText(job)).length;
  if (fossils > 0) console.log(`  🧹 Dropped fabricated Bracco text from ${fossils} stored job(s); they will be retranslated`);
  // Under the shared word floor the builder emits no body: keep the stored
  // source body (fossils already dropped above), or omit the job this run.
  const withBody = keepStoredSourceBodies(discoveredJobs, existingBraccoJobs, (url) => extractStableJobId(url) || url);
  if (withBody.length < discoveredJobs.length) {
    console.log(`  ⏭️ ${discoveredJobs.length - withBody.length} job(s) without a source body over the word floor: not published this run`);
  }
  discoveredJobs = withBody;

  const existingKeys = new Set(
    existingBraccoJobs.map((j) => extractStableJobId(j?.url)).filter(Boolean)
  );
  const discoveredKeys = new Set(
    discoveredJobs.map((j) => extractStableJobId(j?.url)).filter(Boolean)
  );
  const added = [...discoveredKeys].filter((k) => !existingKeys.has(k)).length;
  const updated = [...discoveredKeys].filter((k) => existingKeys.has(k)).length;
  const removed = [...existingKeys].filter((k) => !discoveredKeys.has(k)).length;

  // mergePreserveLocaleData matches on the stable trailing job id extracted
  // from the URL (falls back to the normalized full URL when no stable
  // token is found), so a vendor title/slug rewrite no longer orphans the
  // job's previousSlugs/previousSlugsByLocale/firstSeenAt history the way
  // the previous exact-URL-keyed merge did (issue #3699).
  const merged = mergePreserveLocaleData(existingBraccoJobs, discoveredJobs).map((job) => ({
    ...job,
    company: BRACCO_COMPANY_NAME,
    companyKey: BRACCO_KEY,
    country: 'CH',
    source: 'bracco-workday-crawler',
  }));
  // Non-source slots the merge kept that are not in their own language go
  // back to the translation pipeline.
  for (const job of merged) dropStaleLocaleDescriptions(job);

  const final = [...nonBraccoJobs, ...merged];

  writeJsonAtomic(DATA_JOBS, final);
  fs.mkdirSync(path.dirname(PUBLIC_JOBS), { recursive: true });
  writeJsonAtomic(PUBLIC_JOBS, final);

  console.log(`\n📦 Merge results:`);
  console.log(`  ➕ Added: ${added}`);
  console.log(`  🔄 Updated: ${updated}`);
  console.log(`  🗑️  Removed (stale): ${removed}`);
  console.log(`  📊 Total jobs in file: ${final.length}`);

  return { added, updated, removed, total: final.length };
}

// ─────────────────────────────────────────────────────────────
// Adapter management
// ─────────────────────────────────────────────────────────────

function updateAdapterConfig() {
  const adapterPath = path.join(ADAPTERS_DIR, `${BRACCO_KEY}.json`);

  const adapter = fs.existsSync(adapterPath)
    ? JSON.parse(fs.readFileSync(adapterPath, 'utf-8'))
    : {};

  adapter.companyKey = BRACCO_KEY;
  adapter.companyName = BRACCO_COMPANY_NAME;
  adapter.companyHost = BRACCO_COMPANY_HOST;
  adapter.enabled = true;
  adapter.priority = Math.max(adapter.priority || 0, 10);
  adapter.crawlerModes = ['api'];
  // No location facet UUIDs in the seed: those go stale when Bracco restructures
  // sites. The runner fetches all postings and keeps Swiss ones by location text.
  adapter.seedUrls = [BRACCO_PUBLIC_BASE];
  adapter.notes = 'Workday REST API at bracco.wd103.myworkdayjobs.com — the complete feed is paged, then each vacancy with a concrete Swiss locality is retained across all 26 cantons; the canton is inferred from the source location text, without brittle location UUIDs or fixed office defaults.';
  adapter.updatedAt = new Date().toISOString();

  fs.mkdirSync(path.dirname(adapterPath), { recursive: true });
  fs.writeFileSync(adapterPath, JSON.stringify(adapter, null, 2) + '\n');
  console.log(`📝 Adapter ${BRACCO_KEY} updated.`);
}

// ─────────────────────────────────────────────────────────────
// Base crawler (AI localization only)
// ─────────────────────────────────────────────────────────────

function runBaseCrawler() {
  return runDedicatedBaseCrawler({
    root: ROOT,
    companyKeys: BRACCO_KEY,
    localizeOnlyCompanyKeys: BRACCO_KEY,
    forceLocalizeKeys: BRACCO_KEY,
    disableWorkdayForce: true,
    localizeExistingOnly: true,
    extraEnv: {
      JOBS_CRAWLER_MAX_JOB_LINKS: '100000',
      JOBS_CRAWLER_MAX_GENERIC_DETAIL_PAGES: '100000',
    },
  });
}

// ─────────────────────────────────────────────────────────────
// Post-processing
// ─────────────────────────────────────────────────────────────

function postProcessBraccoJobs() {
  if (!fs.existsSync(DATA_JOBS)) return;
  const raw = readJsonFile(DATA_JOBS);
  const jobs = Array.isArray(raw) ? raw : [];
  let fixed = 0;
  let unresolved = 0;

  for (const job of jobs) {
    if (!isBraccoJob(job)) continue;

    if (job.company !== BRACCO_COMPANY_NAME) {
      job.company = BRACCO_COMPANY_NAME;
      fixed++;
    }
    if (job.companyKey !== BRACCO_KEY) {
      job.companyKey = BRACCO_KEY;
      fixed++;
    }
    job.country = 'CH';
    if (!job.canton && job.location) {
      job.canton = inferCanton(job.location);
      if (job.canton) fixed++;
    }
    if (!job.location) {
      unresolved++;
      console.warn(`⚠️ Bracco job has no concrete Swiss locality; leaving it unresolved: ${job.title || 'untitled'}`);
    }
  }

  if (fixed > 0) {
    writeJsonAtomic(DATA_JOBS, jobs);
    writeJsonAtomic(PUBLIC_JOBS, jobs);
    console.log(`🔧 Post-processed ${fixed} Bracco jobs (fixed company/canton).`);
  }
  if (unresolved > 0) console.warn(`⚠️ ${unresolved} Bracco job(s) remain without a concrete Swiss locality.`);
}

// ─────────────────────────────────────────────────────────────
// Stats & validation
// ─────────────────────────────────────────────────────────────

function logStats(beforeSnapshot = new Map()) {
  if (!fs.existsSync(DATA_JOBS)) {
    console.log('ℹ️ jobs.json not found — no stats available.');
    return { total: 0 };
  }
  const raw = readJsonFile(DATA_JOBS);
  const allJobs = Array.isArray(raw) ? raw : [];
  const braccoJobs = allJobs.filter(isBraccoJob);

  console.log(`\n📊 === Bracco Suisse S.A. Job Stats ===`);
  console.log(`  🏢 Total Bracco jobs: ${braccoJobs.length}`);

  if (braccoJobs.length > 0) {
    console.log(`  📋 Jobs:`);
    for (const job of braccoJobs) {
      console.log(`     - ${job.title} (${job.location || 'unknown'}, ${job.canton || '??'})`);
    }
  }

  const afterSnapshot = snapshotJobSlugs(braccoJobs);
  const crawlDiff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(crawlDiff, 'Bracco Suisse');
  writeCrawlChangeSummaryToGH(crawlDiff, 'Bracco Suisse');
  return { total: braccoJobs.length, crawlDiff };

}

function validateLocales() {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_BRACCO_STRICT',
    label: 'Bracco Suisse',
    dataJobsPath: DATA_JOBS,
    isTargetJob: isBraccoJob,
    locales: LOCALES,
    isTrustedDomain: isTrustedDomain,
    untrustedDomainReason: 'url_not_bracco_domain',
    failWhenNoJobs: false,
    noJobsMessage: 'No Bracco Suisse jobs found — the company may not have active Swiss openings.',
  });
}

async function rewriteStoredJobsWithoutThinSource(storedJobs) {
  return rewritePreparedStoredJobs({
    prepare: (jobs) => jobs,
    storedJobs,
    companyKey: BRACCO_KEY,
    companyLabel: BRACCO_COMPANY_NAME,
    write: (jobs, options) => writeJobsCrawlerSliceVerified(BRACCO_KEY, jobs, {
      isTargetJob: isBraccoJob,
      ...options,
    }),
    assemble: () => assembleJobsDataset(),
  });
}

/**
 * Preserve the response/no-response distinction in Bracco's custom-main exit.
 *
 * @param {unknown} error
 * @returns {'retryable-http-response'|'connection-level-fetch'|'workday-rate-limit-cooldown'|null}
 */
export function classifyBraccoFetchAbortKind(error) {
  if (isWorkdayCooldownError(error)) return WORKDAY_COOLDOWN_ABORT_KIND;
  if (error instanceof WorkdayRateLimitError || isRetryBudgetExhausted(error)) {
    return 'retryable-http-response';
  }
  if (isConnectionLevelFetchError(error)) return 'connection-level-fetch';
  return null;
}

// ─────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────

async function main() {
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(BRACCO_KEY, 'Bracco Suisse');
  let crawlDiff = { newJobs: [], updatedJobs: [], removedJobs: [], unchangedCount: 0, unchangedJobs: [] };
  console.log('═══════════════════════════════════════════════');
  console.log('  Bracco Suisse S.A. — Dedicated Crawler');
  console.log('═══════════════════════════════════════════════');
  console.log(`  Workday API: ${BRACCO_API_BASE}\n`);

  // Snapshot before
  const beforeSnapshot = snapshotJobSlugs(readExistingCrawlerJobs(BRACCO_KEY, DATA_JOBS).filter(isBraccoJob))

  // Phase 1: Fetch jobs from Workday API
  let discoveredJobs;
  try {
    discoveredJobs = await fetchBraccoJobs();
  } catch (err) {
    const abortKind = classifyBraccoFetchAbortKind(err);
    // Send the deliberate pre-request exit to the shared summary/log boundary.
    if (!abortKind || abortKind === WORKDAY_COOLDOWN_ABORT_KIND) throw err;
    const retryBudgetExhausted = abortKind === 'retryable-http-response';
    markCrawlerSummaryAbortKind(abortKind);
    console.log(
      retryBudgetExhausted
        ? `\n⚠️ Bracco Suisse: retryable HTTP response exhausted its retry budget (${err?.message || err}). Keeping existing jobs (no de-index).`
        : `\n⚠️ Bracco Suisse: connection-level fetch failure after retries + proxy fallback (${err?.message || err}). Keeping existing jobs (no de-index).`,
    );
    await rewriteStoredJobsWithoutThinSource(
      readExistingCrawlerJobs(BRACCO_KEY, DATA_JOBS).filter(isBraccoJob),
    );
    return;
  }

  if (discoveredJobs.length === 0) {
    console.log('\n⚠️ No Bracco jobs discovered.');
    console.log('   The Workday API may be unreachable or have no Swiss openings.');
    console.log('   Keeping valid existing jobs and quarantining thin-source rows.');
    await rewriteStoredJobsWithoutThinSource(
      readExistingCrawlerJobs(BRACCO_KEY, DATA_JOBS).filter(isBraccoJob),
    );
    const _cdResult = logStats(beforeSnapshot);
    crawlDiff = _cdResult.crawlDiff || crawlDiff;
    return;
  }

  // Phase 2: Update adapter config
  updateAdapterConfig();

  // Phase 3: Merge into data/jobs.json
  await mergeBraccoJobs(discoveredJobs);

  // Phase 4: Run base crawler for AI localization (DE/FR translations)
  console.log('\n🌐 Running base crawler for AI localization of Bracco jobs...');
  await runBaseCrawler();

  // Phase 5: Post-process
  postProcessBraccoJobs();

  // Phase 6: Log stats
  const stats = logStats(beforeSnapshot);
  if (stats.total === 0) {
    console.log('ℹ️ No Bracco jobs found after crawl. No error — exiting OK.');
    return;
  }

  // Phase 7: Validate locale coverage
  validateLocales();

  console.log('\n✅ Bracco Suisse S.A. crawler complete.');

  // Write per-crawler slice and reassemble global dataset
  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isBraccoJob) : [];
  writeJobsCrawlerSlice(BRACCO_KEY, _sliceJobs, { observedJobs: discoveredJobs });
  writeSummaryCrawlerSlice({
    key: BRACCO_KEY,
    label: 'Bracco Suisse',
    generatedAt: new Date().toISOString(),
    total: _sliceJobs.length,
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
  main().catch((err) => exitCrawlerOnError(err, 'Bracco Suisse'));
}
