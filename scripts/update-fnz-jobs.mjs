#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
/**
 * Dedicated FNZ crawler runner.
 *
 * FNZ is a global fintech platform provider with Swiss operations across
 * multiple locations.
 *
 * The FNZ careers site uses Workday (myworkdayjobs.com) with a REST API:
 *   - Listing: POST /wday/cxs/fnz/fnz_careers/jobs
 *   - Detail:  GET  /wday/cxs/fnz/fnz_careers/job/{externalPath}
 *
 * Discovery flow:
 *   1. Query Workday API for Swiss-location jobs across all 26 cantons
 *   2. Fetch full job detail for each listing
 *   3. Build job objects with canonical Workday URLs
 *   4. Merge into data/jobs.json (add new, update existing, prune stale)
 *   5. Run the base crawler for AI localization (4 locales)
 *   6. Post-process: fix company name, location, canton
 *   7. Validate locale coverage across IT/EN/DE/FR
 */
import { sourcePostingDateFields } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { exitCrawlerOnError, isConnectionLevelFetchError } from './lib/crawler-template.mjs';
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
import { dropStaleLocaleDescriptions, sourceSlotTitleAndSlug } from './lib/source-locale-slots.mjs';
import {
  dropFabricatedLocaleText,
  dropTranslationsOfFabricatedSource,
  sourceLocaleDescription,
} from './lib/source-locale-description.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
import { inferAnyCanton } from './lib/target-swiss-locations.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { truncateSlugAtWordBoundary } from './lib/slug-truncate.mjs';
import { createWorkdayRequestContext, fetchWorkdayJsonWithRetry, firstLocationSegment, WorkdayRateLimitError } from './lib/ats-clients/workday-client.mjs';
import {
  isRetryBudgetExhausted,
  RETRYABLE_STATUS,
  WAF_IP_BLOCK_STATUS,
} from './lib/transient-fetch.mjs';
import {
  CRAWLER_ABORT_KINDS,
  CRAWLER_FETCH_OUTCOMES,
  WORKDAY_COOLDOWN_ABORT_KIND,
  isWorkdayCooldownError,
} from './lib/crawler-fetch-outcome.mjs';
import { resolveFnzSwissLocation } from './lib/fnz-job-parser.mjs';
import {
  recoverWorkdayPrimarySwissPlace,
  workdayStructuredForeignPrimaryCountry,
} from './lib/workday-swiss-job-parser-common.mjs';
import { meetsSourceBodyFloor } from './lib/source-body-floor.mjs';
import { keepStoredSourceBodies } from './lib/stored-source-body.mjs';
import { rewritePreparedStoredJobs } from './lib/stored-jobs-soft-exit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ADAPTERS_DIR = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters');

const FNZ_KEY = 'fnz';
// Per-crawler-scoped scratch path — matches what runDedicatedBaseCrawler
// defaults to internally for a single-key run, so this script's own
// pre/post-crawl reads see the shared engine's actual output instead of the
// gitignored, CI-absent, cross-process-racy shared data/jobs.json (bug class
// of #3775/#3768).
const DATA_JOBS = crawlerScratchPathFor(FNZ_KEY);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const FNZ_COMPANY_NAME = 'FNZ (Switzerland) AG';
const FNZ_COMPANY_HOST = 'fnz.wd3.myworkdayjobs.com';
const FNZ_API_BASE = 'https://fnz.wd3.myworkdayjobs.com/wday/cxs/fnz/fnz_careers';
const FNZ_PUBLIC_BASE = 'https://fnz.wd3.myworkdayjobs.com/en/fnz_careers';
const LOCALES = ['it', 'en', 'de', 'fr'];

// Switzerland detection — text-based via the authoritative shared helper
// (isSwissLocationText: country tokens + all-26-canton BFS municipality data),
// NOT brittle Workday location UUIDs. Workday recycles/renames location facet
// IDs whenever FNZ restructures sites (previous office UUIDs can vanish from
// the facet list → 0 jobs). We fetch all FNZ postings except those whose
// location text explicitly proves a foreign country; details classify Swiss
// and unverified rows before publication.

/* ── Helpers ───────────────────────────────────────────────── */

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
  if (suffix) s = `${s}-${suffix}`.replace(/--+/g, '-');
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

function isFnzJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = String(job?.url || '').toLowerCase();

  return (
    key === FNZ_KEY ||
    key === 'fnz-switzerland-ag' ||
    key.startsWith('fnz') ||
    company.includes('fnz') ||
    url.includes('fnz.wd3.myworkdayjobs.com')
  );
}

function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === FNZ_COMPANY_HOST || host.endsWith('.myworkdayjobs.com');
  } catch {
    return false;
  }
}

/* ── Workday API ───────────────────────────────────────────── */

async function fetchJson(url, options = {}) {
  const {
    timeoutMs: configuredTimeoutMs,
    method = 'GET',
    body,
    requestContext,
  } = options;
  const timeoutMs = Number(configuredTimeoutMs) || Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  try {
    return await fetchWorkdayJsonWithRetry(FNZ_API_BASE, url, {
      method,
      body,
      requestContext,
      timeoutMs,
      userAgent: process.env.JOBS_CRAWLER_USER_AGENT ||
        'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)',
    });
  } catch (err) {
    if (err instanceof WorkdayRateLimitError) throw err;
    console.warn(`⚠️ Fetch failed for ${url}: ${err?.message || err}`);
    throw err;
  }
}

/**
 * List candidate Swiss FNZ postings via Workday API.
 *
 * We do NOT filter by Workday location facet IDs (they go stale whenever FNZ
 * restructures sites). Instead we page through ALL postings and keep:
 *   - single-location postings whose locationsText resolves to Switzerland;
 *   - multi-location postings (e.g. "2 Locations") whose Swiss membership can
 *     only be confirmed from the detail page → handed downstream for resolution.
 * Pagination uses limit/offset and stops on a short/empty page (the genuine end
 * of results). The first page's `total` is used only as a positive upper bound:
 * an unfiltered Workday query can echo total:0 alongside a full page of postings,
 * so we never break on `offset >= total` when total is 0 (that would drop every
 * posting on pages 2+). A page cap bounds the loop if a tenant never shortens,
 * but reaching that cap without a verified end is an error, not a normal stop.
 */
async function listSwissJobs(requestContext) {
  const candidates = [];
  let discoveredCount = 0;
  let offset = 0;
  let total = null;
  let pages = 0;
  const limit = 20;
  const MAX_PAGES = 100;

  while (true) {
    const body = JSON.stringify({
      appliedFacets: {},
      limit,
      offset,
      searchText: '',
    });

    const data = await fetchJson(`${FNZ_API_BASE}/jobs`, {
      method: 'POST',
      body,
      requestContext,
    });

    const hasReportedTotal = data?.total !== null && data?.total !== undefined;
    if (hasReportedTotal) {
      const pageTotal = parseNonNegativeSourceCount(data.total);
      if (pageTotal === null) {
        throw new Error(`FNZ Workday pagination failed at offset ${offset}: invalid declared total.`);
      }
      // Workday can echo total=0 for an unfiltered query that still contains
      // rows. Keep only positive totals so that the response cannot truncate
      // the scan; a later positive total must remain stable across pages.
      if (pageTotal > 0) {
        if (total !== null && total !== pageTotal) {
          throw new Error(`FNZ Workday pagination failed: declared total changed from ${total} to ${pageTotal}.`);
        }
        total = pageTotal;
      }
    }

    if (!data || !Array.isArray(data.jobPostings)) {
      if (offset === 0 && total === null) {
        throw new Error('FNZ Workday listing response unavailable before any page was observed.');
      }
      throw new Error(
        `FNZ Workday pagination incomplete at offset ${offset}: ` +
          `${offset} jobs received${total !== null ? ` of ${total} declared` : ''}.`,
      );
    }

    pages += 1;
    discoveredCount += data.jobPostings.length;

    for (const posting of data.jobPostings) {
      const locText = posting.locationsText || '';
      // Exclude only source rows that are explicitly foreign. A missing or
      // unclassified listing location may still resolve to Switzerland in its detail.
      if (!isLocationExplicitlyForeign(locText)) candidates.push(posting);
    }

    const pageSize = data.jobPostings.length;
    const received = offset + pageSize;
    offset = received;
    // Stop on a short/empty page. Trust `total` as an upper bound ONLY when
    // positive: an unfiltered query echoing total:0 with a full page must not
    // break here, or every posting on pages 2+ is silently dropped.
    if (pageSize < limit) {
      if (total > 0 && received < total) {
        throw new Error(`FNZ Workday pagination incomplete: received ${received} of ${total} declared postings.`);
      }
      break;
    }
    if (total > 0 && received >= total) break;
    if (pages >= MAX_PAGES) {
      throw new Error(
        `FNZ Workday pagination safety cap reached at ${received}` +
          `${total > 0 ? ` of ${total} declared` : ''} postings without a verified end.`,
      );
    }
  }

  Object.defineProperty(candidates, 'discoveredCount', {
    value: discoveredCount,
    enumerable: false,
  });
  return candidates;
}

/**
 * Fetch full detail for a single job via Workday API.
 */
async function fetchJobDetail(externalPath, requestContext) {
  return fetchJson(`${FNZ_API_BASE}${externalPath}`, { requestContext });
}

/**
 * A listing can outlive its Workday detail URL. Treat only a definitive,
 * non-retryable HTTP client response as a per-posting miss; transport errors,
 * retry exhaustion, auth/WAF responses, and server failures must still abort
 * the crawl so the health receipt keeps the source failure visible.
 */
function isSkippableFnzDetailError(error) {
  const status = Number(error?.statusCode ?? error?.status);
  return Number.isFinite(status)
    && status >= 400
    && status < 500
    && status !== 401
    && !RETRYABLE_STATUS.has(status)
    && !WAF_IP_BLOCK_STATUS.has(status)
    && !isRetryBudgetExhausted(error)
    && !isConnectionLevelFetchError(error);
}

/* ── Location & canton mapping ─────────────────────────────── */

function parseWorkdayLocation(locText = '') {
  return firstLocationSegment(locText);
}

function inferCanton(location = '') {
  // Crawler keeps any Swiss location text across all 26 cantons (see
  // isSwissLocationText usage above), so canton
  // resolution must cover all 26 cantons via the BFS municipality registry
  // instead of a hand-rolled dict of just a handful of cities (would
  // silently return '' for any other real Swiss site).
  return inferAnyCanton(location);
}

/* ── Job building ──────────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/engineer|developer|software|architect|devops|cloud|data|cyber|network|infrastructure/i.test(t)) return 'technology';
  if (/qa|quality|test|validation/i.test(t)) return 'quality';
  if (/analyst|business\s*analyst/i.test(t)) return 'analysis';
  if (/sales|commercial|pre.?sales|account\s*exec/i.test(t)) return 'sales';
  if (/consult|solution/i.test(t)) return 'consulting';
  if (/project|programme|program|scrum|agile/i.test(t)) return 'project-management';
  if (/legal|counsel|lawyer|compliance|regulator/i.test(t)) return 'legal';
  if (/account|financ|controller|audit/i.test(t)) return 'finance';
  if (/hr|human|recruit|people|talent/i.test(t)) return 'hr';
  if (/support|helpdesk|service\s*desk/i.test(t)) return 'support';
  if (/manag|director|head|lead|chief|vp\b/i.test(t)) return 'management';
  if (/crm|salesforce|dynamics/i.test(t)) return 'crm';
  return 'general';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(junior|jr\.?|entry|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagist|apprenti|graduate)/i.test(t)) return 'ENTRY';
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
 * own language. The runner used to append an English paragraph about FNZ to
 * it and to write an Italian company blurb of its own into
 * `descriptionByLocale.it` ("Posizione aperta presso FNZ a …"); neither was
 * published by the source.
 * Under the shared word floor (50 words) nothing is emitted: the merge keeps
 * the stored source body, or the job is not published this run.
 */
export function buildFnzDescriptionFields(title, descriptionText, location) {
  // Only the posting's own text over the shared word floor: nothing under it
  // (the merge keeps the stored source body, or omits the job this run).
  return sourceLocaleDescription(meetsSourceBodyFloor(descriptionText) ? descriptionText : '');
}

// Fossils of the removed builders in stored jobs (see source-locale-description.mjs).
const FNZ_IT_BLURB_RE = /^Posizione aperta presso FNZ\b[\s\S]*provider globale di piattaforme fintech/;
const FNZ_APPENDED_BLURB_RE = /FNZ is a global fintech platform provider that partners with financial institutions/;

/** Remove the fabricated text of the former builders from a stored job. */
export function dropFnzFabricatedText(job) {
  const it = dropFabricatedLocaleText(job, 'it', FNZ_IT_BLURB_RE);
  const derived = dropTranslationsOfFabricatedSource(job, FNZ_APPENDED_BLURB_RE);
  return it || derived;
}

/** Resolve a Workday location list while preserving national fallback data. */
export function resolveFnzLocation(locationCandidates = []) {
  const resolved = resolveFnzSwissLocation(locationCandidates);
  if (!resolved) return null;
  return {
    raw: resolved.raw,
    city: resolved.location,
    canton: resolved.canton,
    ...(resolved.nationalFallback ? {
      nationalFallback: true,
      addressLocality: resolved.addressLocality,
      addressRegion: resolved.addressRegion,
      postalCode: resolved.postalCode,
      streetAddress: resolved.streetAddress,
    } : {}),
  };
}

function buildPublicUrl(externalPath) {
  return `${FNZ_PUBLIC_BASE}${externalPath}`;
}

function attachFetchDiagnostics(jobs, {
  discoveredCount = null,
  fetchOutcome = null,
  abortKind = null,
} = {}) {
  Object.defineProperties(jobs, {
    discoveredCount: {
      value: Number.isSafeInteger(discoveredCount) ? discoveredCount : null,
      enumerable: false,
    },
    fetchOutcome: {
      value: CRAWLER_FETCH_OUTCOMES.has(fetchOutcome) ? fetchOutcome : null,
      enumerable: false,
    },
    abortKind: {
      value: CRAWLER_ABORT_KINDS.has(abortKind) ? abortKind : null,
      enumerable: false,
    },
  });
  return jobs;
}

/* ── Fetch and build all FNZ Swiss jobs ────────────────────── */

export async function fetchFnzJobs({ browserFallback } = {}) {
  const requestContext = createWorkdayRequestContext(FNZ_API_BASE, { browserFallback });
  try {
    return await fetchFnzJobsWithContext(requestContext);
  } finally {
    await requestContext.close();
  }
}

async function fetchFnzJobsWithContext(requestContext) {
  console.log(`🔍 Fetching FNZ jobs from Workday API`);
  console.log(`   API: ${FNZ_API_BASE}/jobs`);
  console.log(`   Classifying Swiss and unverified locations across all 26 cantons\n`);

  const listings = await listSwissJobs(requestContext);
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No Swiss job listings returned from Workday API.');
    return attachFetchDiagnostics([], {
      discoveredCount: listings?.discoveredCount ?? 0,
      fetchOutcome: (listings?.discoveredCount ?? 0) > 0 ? 'filtered_empty' : 'ok',
    });
  }

  console.log(`  📋 Swiss job listings found: ${listings.length}`);

  const jobs = [];
  for (const listing of listings) {
    const externalPath = listing.externalPath;
    if (!externalPath) throw new Error('FNZ Workday Swiss listing is missing externalPath ID.');

    console.log(`  📄 Fetching detail: ${listing.title}`);
    let detail;
    try {
      detail = await fetchJobDetail(externalPath, requestContext);
    } catch (err) {
      if (!isSkippableFnzDetailError(err)) throw err;
      const status = Number(err?.statusCode ?? err?.status);
      console.warn(`  ⏭️  Skipped — stale/unavailable detail (HTTP ${status})`);
      continue;
    }

    const info = detail?.jobPostingInfo || {};
    const title = normalizeSpace(info.title || listing.title || '');
    if (!title || title.length < 3) {
      throw new Error(`FNZ Workday Swiss candidate ${externalPath} has no usable title.`);
    }

    // Resolve the Swiss city. Multi-location postings ("N Locations") only
    // reveal their real sites here, so we must confirm Switzerland membership
    // from the detail page rather than assuming a Swiss fallback.
    const additionalLocations = Array.isArray(info.additionalLocations)
      ? info.additionalLocations.filter(Boolean)
      : [];
    // Order is load-bearing: `hasFnzSwissPrimaryLocation` in
    // `lib/fnz-job-parser.mjs` licenses publication from candidates[0] only —
    // the req's OWN primary workplace — and everything after it can enrich
    // that primary but never authorise it. Keep `info.location` first.
    const locationCandidates = [
      info.location || '',
      ...additionalLocations,
      // Workday can expose only `Switzerland` in `location` while the
      // requisition object still carries the concrete office (`CH Zurich`,
      // `CH Chiasso`, ...). Pass the full object so its address/CAP fields can
      // participate in canton inference as well.
      info.jobRequisitionLocation || '',
      listing.locationsText || '',
    ];

    const fnzLocation = resolveFnzLocation(locationCandidates);
    // A primary the commune gazetteer cannot place (a locality, an address)
    // gets the shared Workday recovery — official directory or postal code,
    // only on the req's structured Swiss country — before the req is dropped
    // or kept with the country-only national fallback.
    const recovered = !fnzLocation || fnzLocation.nationalFallback
      ? recoverWorkdayPrimarySwissPlace(info)
      : null;
    const resolvedLocation = recovered
      ? { raw: info.location || '', city: recovered.location, canton: recovered.canton }
      : fnzLocation;
    if (!resolvedLocation) {
      const primaryLocation = info.location || listing.locationsText || '';
      const foreignEvidence = workdayStructuredForeignPrimaryCountry(info)
        || (isLocationExplicitlyForeign(primaryLocation) ? primaryLocation : '');
      if (foreignEvidence) {
        console.log(`  ⏭️  Skipped — explicit foreign primary location (${foreignEvidence})`);
        continue;
      }
      throw new Error(`FNZ Workday candidate ${externalPath} has no verifiable Swiss or explicit foreign location: ${primaryLocation || '(empty)'}.`);
    }

    const {
      city: location,
      canton,
      nationalFallback,
      addressLocality,
      addressRegion,
      postalCode,
      streetAddress,
    } = resolvedLocation;
    if (nationalFallback) {
      console.log(
        `  ℹ️ Retained — Swiss country-only location with national address fallback `
        + `(${addressLocality}, ${addressRegion} ${postalCode})`,
      );
    }

    const descriptionHtml = info.jobDescription || '';
    const descriptionText = stripHtml(descriptionHtml);
    const publicUrl = buildPublicUrl(externalPath);

    const { description, descriptionByLocale, sourceLang } = buildFnzDescriptionFields(title, descriptionText, location);

    const slug = slugify(title, 'fnz');
    const employmentType = detectEmploymentType(info.timeType || '');
    const jobReqId = info.jobReqId || (listing.bulletFields || [])[0] || '';

    const job = {
      url: publicUrl,
      applyUrl: publicUrl,
      title,
      company: FNZ_COMPANY_NAME,
      companyKey: FNZ_KEY,
      location,
      addressLocality: addressLocality || location,
      addressRegion: addressRegion || canton,
      addressCountry: 'CH',
      canton,
      country: 'CH',
      description,
      descriptionByLocale,
      // Title and slug in the body's source slot, not a fixed `en`/`it`.
      ...sourceSlotTitleAndSlug(title, slug, sourceLang),
      slug,
      category: detectCategory(title),
      ...sourcePostingDateFields(info.startDate),
      source: 'fnz-workday-crawler',
      sourceLang,
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Fintech / Servizi finanziari',
      _targetScope: { canton, location },
    };

    if (nationalFallback) {
      job.nationalFallback = true;
      job.postalCode = postalCode;
      job.streetAddress = streetAddress;
    }

    if (jobReqId) job.jobReqId = jobReqId;

    jobs.push(job);
  }

  console.log(`\n📋 Total unique FNZ jobs discovered: ${jobs.length}`);
  return attachFetchDiagnostics(jobs, {
    discoveredCount: listings.discoveredCount ?? listings.length,
    fetchOutcome: jobs.length > 0 ? 'ok' : 'selector_miss',
    abortKind: jobs.length > 0 ? null : 'no-jobs-parsed',
  });
}

/* ── Merge into data/jobs.json ─────────────────────────────── */

function filterEmpty(obj = {}) {
  if (!obj || typeof obj !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v && String(v).trim()) out[k] = v;
  }
  return out;
}

async function mergeFnzJobs(discoveredJobs) {
  const existing = readExistingCrawlerJobs(FNZ_KEY, DATA_JOBS);
  const allJobs = Array.isArray(existing) ? [...existing] : [];

  const nonFnzJobs = allJobs.filter((j) => !isFnzJob(j));
  const existingFnzJobs = allJobs.filter(isFnzJob);
  const fossils = existingFnzJobs.filter((job) => dropFnzFabricatedText(job)).length;
  if (fossils > 0) console.log(`  🧹 Dropped fabricated FNZ text from ${fossils} stored job(s); they will be retranslated`);
  // Under the shared word floor the builder emits no body: keep the stored
  // source body (fossils already dropped above), or omit the job this run.
  const withBody = keepStoredSourceBodies(discoveredJobs, existingFnzJobs, (url) => extractStableJobId(url) || url);
  if (withBody.length < discoveredJobs.length) {
    console.log(`  ⏭️ ${discoveredJobs.length - withBody.length} job(s) without a source body over the word floor: not published this run`);
  }
  discoveredJobs = withBody;

  const existingKeys = new Set(
    existingFnzJobs.map((j) => extractStableJobId(j?.url)).filter(Boolean)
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
  const merged = mergePreserveLocaleData(existingFnzJobs, discoveredJobs).map((job) => ({
    ...job,
    company: FNZ_COMPANY_NAME,
    companyKey: FNZ_KEY,
    country: 'CH',
    source: 'fnz-workday-crawler',
  }));
  // Non-source slots the merge kept that are not in their own language go
  // back to the translation pipeline.
  for (const job of merged) dropStaleLocaleDescriptions(job);

  const final = [...nonFnzJobs, ...merged];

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

/* ── Adapter management ────────────────────────────────────── */

function updateAdapterConfig() {
  const adapterPath = path.join(ADAPTERS_DIR, `${FNZ_KEY}.json`);

  const adapter = fs.existsSync(adapterPath)
    ? JSON.parse(fs.readFileSync(adapterPath, 'utf-8'))
    : {};

  adapter.companyKey = FNZ_KEY;
  adapter.companyName = FNZ_COMPANY_NAME;
  adapter.companyHost = FNZ_COMPANY_HOST;
  adapter.enabled = true;
  adapter.priority = Math.max(adapter.priority || 0, 10);
  adapter.crawlerModes = ['api'];
  // No location facet UUIDs in the seed: those go stale when FNZ restructures
  // sites. The runner fetches all postings and keeps Swiss ones by location text.
  adapter.seedUrls = [FNZ_PUBLIC_BASE];
  adapter.notes = 'Workday REST API at fnz.wd3.myworkdayjobs.com — all postings fetched, Swiss ones across all 26 cantons kept by location text (no brittle location UUIDs).';
  adapter.updatedAt = new Date().toISOString();

  fs.mkdirSync(path.dirname(adapterPath), { recursive: true });
  fs.writeFileSync(adapterPath, JSON.stringify(adapter, null, 2) + '\n');
  console.log(`📝 Adapter ${FNZ_KEY} updated.`);
}

/* ── Base crawler (AI localization only) ───────────────────── */

function runBaseCrawler() {
  return runDedicatedBaseCrawler({
    root: ROOT,
    companyKeys: FNZ_KEY,
    localizeOnlyCompanyKeys: FNZ_KEY,
    forceLocalizeKeys: FNZ_KEY,
    disableWorkdayForce: true,
    localizeExistingOnly: true,
    extraEnv: {
      JOBS_CRAWLER_MAX_JOB_LINKS: '100000',
      JOBS_CRAWLER_MAX_GENERIC_DETAIL_PAGES: '100000',
    },
  });
}

/* ── Post-processing ───────────────────────────────────────── */

function postProcessFnzJobs() {
  if (!fs.existsSync(DATA_JOBS)) return;
  const raw = readJsonFile(DATA_JOBS);
  const jobs = Array.isArray(raw) ? raw : [];
  let fixed = 0;

  for (const job of jobs) {
    if (!isFnzJob(job)) continue;

    if (job.company !== FNZ_COMPANY_NAME) {
      job.company = FNZ_COMPANY_NAME;
      fixed++;
    }
    if (job.companyKey !== FNZ_KEY) {
      job.companyKey = FNZ_KEY;
      fixed++;
    }
    job.country = 'CH';
    if (!job.canton && job.location) {
      job.canton = inferCanton(job.location);
      if (job.canton) fixed++;
    }
  }

  if (fixed > 0) {
    writeJsonAtomic(DATA_JOBS, jobs);
    writeJsonAtomic(PUBLIC_JOBS, jobs);
    console.log(`🔧 Post-processed ${fixed} FNZ jobs (fixed company/location/canton).`);
  }
}

/* ── Stats & validation ────────────────────────────────────── */

function logStats(beforeSnapshot = new Map()) {
  if (!fs.existsSync(DATA_JOBS)) {
    console.log('ℹ️ jobs.json not found — no stats available.');
    return { total: 0 };
  }
  const raw = readJsonFile(DATA_JOBS);
  const allJobs = Array.isArray(raw) ? raw : [];
  const fnzJobs = allJobs.filter(isFnzJob);

  console.log(`\n📊 === FNZ Job Stats ===`);
  console.log(`  🏢 Total FNZ jobs: ${fnzJobs.length}`);

  if (fnzJobs.length > 0) {
    console.log(`  📋 Jobs:`);
    for (const job of fnzJobs) {
      console.log(`     - ${job.title} (${job.location || 'unknown'}, ${job.canton || '??'})`);
    }
  }

  const afterSnapshot = snapshotJobSlugs(fnzJobs);
  const crawlDiff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(crawlDiff, 'FNZ');
  writeCrawlChangeSummaryToGH(crawlDiff, 'FNZ');
  return { total: fnzJobs.length, crawlDiff };

}

function writeFnzSummary(crawlDiff, summaryCounts) {
  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isFnzJob) : [];
  writeSummaryCrawlerSlice({
    key: FNZ_KEY,
    label: 'FNZ',
    generatedAt: new Date().toISOString(),
    total: _sliceJobs.length,
    discovered: summaryCounts.discovered,
    parsed: summaryCounts.parsed,
    written: _sliceJobs.length,
    lastFetchOutcome: summaryCounts.lastFetchOutcome,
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
}

function validateLocales() {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_FNZ_STRICT',
    label: 'FNZ',
    dataJobsPath: DATA_JOBS,
    isTargetJob: isFnzJob,
    locales: LOCALES,
    isTrustedDomain: isTrustedDomain,
    untrustedDomainReason: 'url_not_fnz_domain',
    failWhenNoJobs: false,
    noJobsMessage: 'No FNZ jobs found — the company may not have active Swiss openings.',
  });
}

async function rewriteStoredJobsWithoutThinSource(storedJobs) {
  return rewritePreparedStoredJobs({
    prepare: (jobs) => jobs,
    storedJobs,
    companyKey: FNZ_KEY,
    companyLabel: FNZ_COMPANY_NAME,
    write: (jobs, options) => writeJobsCrawlerSliceVerified(FNZ_KEY, jobs, {
      isTargetJob: isFnzJob,
      ...options,
    }),
    assemble: () => assembleJobsDataset(),
  });
}

/**
 * Preserve the response/no-response distinction when FNZ cannot fetch its
 * Workday listing. A transport failure is not an empty Swiss source.
 *
 * @param {unknown} error
 * @returns {'retryable-http-response'|'connection-level-fetch'|'workday-rate-limit-cooldown'|null}
 */
export function classifyFnzFetchAbortKind(error) {
  if (isWorkdayCooldownError(error)) return WORKDAY_COOLDOWN_ABORT_KIND;
  if (isRetryBudgetExhausted(error)) return 'retryable-http-response';
  if (isConnectionLevelFetchError(error)) return 'connection-level-fetch';
  return null;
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
  registerCrawlerSummaryGuard(FNZ_KEY, 'FNZ', summaryCounts);
  let crawlDiff = { newJobs: [], updatedJobs: [], removedJobs: [], unchangedCount: 0, unchangedJobs: [] };
  console.log('═══════════════════════════════════════════════');
  console.log('  FNZ (Switzerland) AG — Dedicated Crawler');
  console.log('═══════════════════════════════════════════════');
  console.log(`  Workday API: ${FNZ_API_BASE}\n`);

  // Snapshot before
  const beforeSnapshot = snapshotJobSlugs(readExistingCrawlerJobs(FNZ_KEY, DATA_JOBS).filter(isFnzJob))

  // Phase 1: Fetch jobs from Workday API
  let discoveredJobs;
  try {
    discoveredJobs = await fetchFnzJobs();
  } catch (err) {
    const abortKind = classifyFnzFetchAbortKind(err);
    // Send the deliberate pre-request exit to the shared summary/log boundary.
    if (!abortKind || abortKind === WORKDAY_COOLDOWN_ABORT_KIND) throw err;
    summaryCounts.lastFetchOutcome = abortKind === 'retryable-http-response'
      ? 'exhausted_retry'
      : 'connection_error';
    summaryCounts.abortKind = abortKind;
    markCrawlerSummaryAbortKind(abortKind);
    console.log(
      abortKind === 'retryable-http-response'
        ? `\n⚠️ FNZ: retryable HTTP response exhausted its retry budget (${err?.message || err}). Keeping existing jobs (no de-index).`
        : `\n⚠️ FNZ: connection-level fetch failure after retries (${err?.message || err}). Keeping existing jobs (no de-index).`,
    );
    await rewriteStoredJobsWithoutThinSource(
      readExistingCrawlerJobs(FNZ_KEY, DATA_JOBS).filter(isFnzJob),
    );
    return;
  }
  summaryCounts.discovered = discoveredJobs.discoveredCount;
  summaryCounts.parsed = discoveredJobs.length;
  summaryCounts.lastFetchOutcome = discoveredJobs.fetchOutcome;
  summaryCounts.abortKind = discoveredJobs.abortKind;

  if (discoveredJobs.length === 0) {
    console.log('\n⚠️ No FNZ jobs discovered.');
    console.log('   The Workday API may be unreachable or have no Swiss openings.');
    console.log('   Keeping valid existing jobs and quarantining thin-source rows.');
    await rewriteStoredJobsWithoutThinSource(
      readExistingCrawlerJobs(FNZ_KEY, DATA_JOBS).filter(isFnzJob),
    );
    const _cdResult = logStats(beforeSnapshot);
    crawlDiff = _cdResult.crawlDiff || crawlDiff;
    if (summaryCounts.lastFetchOutcome === 'ok' || summaryCounts.lastFetchOutcome === 'filtered_empty') {
      writeFnzSummary(crawlDiff, summaryCounts);
    } else if (!summaryCounts.abortKind) {
      summaryCounts.abortKind = 'no-jobs-parsed';
    }
    return;
  }

  // Phase 2: Update adapter config
  updateAdapterConfig();

  // Phase 3: Merge into data/jobs.json
  await mergeFnzJobs(discoveredJobs);

  // Phase 4: Run base crawler for AI localization (DE/FR translations)
  console.log('\n🌐 Running base crawler for AI localization of FNZ jobs...');
  await runBaseCrawler();

  // Phase 5: Post-process
  postProcessFnzJobs();

  // Phase 6: Log stats
  const stats = logStats(beforeSnapshot);
  if (stats.total === 0) {
    console.log('ℹ️ No FNZ jobs found after crawl. No error — exiting OK.');
    return;
  }

  // Phase 7: Validate locale coverage
  validateLocales();

  console.log('\n✅ FNZ crawler complete.');

  // Write per-crawler slice and reassemble global dataset
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isFnzJob) : [];
  writeJobsCrawlerSlice(FNZ_KEY, _sliceJobs, { observedJobs: discoveredJobs });
  writeFnzSummary(crawlDiff, summaryCounts);
  await assembleJobsDataset();
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch((err) => exitCrawlerOnError(err, 'FNZ'));
}
