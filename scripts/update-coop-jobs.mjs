#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
/**
 * Dedicated Coop (Coop Società Cooperativa) crawler runner.
 * Coop is a national retail cooperative (~2600 stores, HQ Basel), so this
 * crawler collects Coop jobs CH-wide across all 26 cantons (Cathedral) and
 * enforces full locale coverage for SEO-critical fields.
 *
 * The Coop careers portal uses the Prospective.ch JobBooster platform. That
 * medium (1000103, "Coop Group career center") is SHARED with acquired Coop
 * Group subsidiaries — Fust, Jumbo, Interdiscount, Betty Bossi, CHRIST,
 * railCare, Marché, Two Spice, BâleHotels, Transgourmet/Prodega, etc. — all
 * served under the same jobs.coopjobs.ch domain, each with its own dedicated
 * crawler. The listing page is a client-side SPA that cannot be crawled
 * directly. Instead, this script:
 *   1. Fetches the Prospective.ch JSON API, scoped server-side to Coop's own
 *      internal division attribute-70 values (see COOP_DIVISION_FILTER_IDS —
 *      no canton facet, so all 26 cantons are covered in one pass), to
 *      discover every Coop (not-subsidiary) job detail URL, paginating
 *      through the full result set (API returns up to `limit` jobs per page).
 *      If the server-side filter returns a coherent zero, it retries the
 *      national feed without that filter and applies the same exact division
 *      allowlist client-side. This keeps an upstream filter-id drift from
 *      looking like an empty source while still excluding subsidiaries.
 *   2. Sets those SSR detail URLs as explicit adapter detail seeds.
 *   3. Runs the base crawler which fetches each detail page and parses
 *      the JSON-LD JobPosting structured data embedded in it.
 *
 * API endpoints used:
 *   - Jobs:       https://ohws.prospective.ch/public/v1/medium/1000103/jobs?lang=it&offset=0&limit=500&f=70:<COOP_DIVISION_FILTER_IDS>
 *                 (no `f=30:{cantonId}` filter → all CH cantons; an
 *                 unfiltered national retry is used only when this scoped
 *                 query returns a coherent zero)
 *   - Attributes: https://ohws.prospective.ch/public/v1/medium/1000103/attributes?lang=it
 *
 * Per-job canton is inferred from the canton label the API returns in
 * attribute 30 (e.g. "Zurigo", "Vallese", "Ticino") via the shared CH-wide
 * inferAnyCanton helper. The JSON-LD post-process step later refines it with
 * the authoritative addressRegion from the SSR detail page.
 *
 * Detail page URL pattern:
 *   https://jobs.coopjobs.ch/offene-stellen/{slug}/{uuid}
 *
 * The detail pages are fully SSR with schema.org/JobPosting JSON-LD,
 * so the base crawler's extractJsonLdBlocks() parses them correctly.
 */
import { sourcePostingDateFields } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { exitCrawlerOnError } from './lib/crawler-template.mjs';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { printPublishedJobUrls, writeJobsSummary, snapshotJobSlugs, computeCrawlDiff, printCrawlChangeSummary, writeCrawlChangeSummaryToGH, setCrawlerStartTime, getCrawlerElapsedMs } from './jobs-url-helper.mjs';
import {
  writeJobsCrawlerSlice,
  writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard,
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import { runDedicatedBaseCrawler, validateDedicatedLocaleCoverage, hasCorrectLocaleCoverage, normalizeSpace, mergeLocaleTextMap, fingerprintJob } from './lib/dedicated-crawler-common.mjs';
import { runQualityGuards } from './lib/crawler-quality-guards.mjs';
import {
  fetchCoopDetailPage,
  collapseRepublishedCoopVacancies,
  createRepublishedCollapseForSliceWrite,
  composeCoopFamilyDescription,
  coopDescHtmlToMarkdown,
  validateCoopDescription,
  titleOverlap,
  applyCoopJsonLdToJob,
  resolveCoopCantonCode,
} from './lib/coop-job-parser.mjs';
import {
  COOP_DEFAULT_REFRESH_DAYS,
  COOP_REVISION_FIELD,
  buildCoopRevisionStamp,
  coopCodeRevision,
  coopListingRevision,
  planCoopDetailFetches,
  prefetchCoopDetailPages,
  restoreStoredRouteIdentity,
  summarizeStampAge,
} from './lib/coop-detail-reuse.mjs';
import { detectLanguage } from './lib/detect-language.mjs';
import { holdSourceLang } from './lib/job-locale-utils.mjs';
import { assertJsonListShape } from './lib/assert-json-list-shape.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { archiveRemovedJobsToSlice } from './lib/expired-jobs-archive.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { preferLocationEncodedCanton } from './lib/job-location-display.mjs';
import { meetsSourceBodyFloor } from './lib/source-body-floor.mjs';
import { createMutableFeedPaginationTracker } from './lib/pagination-identity.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ADAPTERS_DIR = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters');
const COOP_KEY = 'coop-ticino';
const COOP_LIFECYCLE_DOMAINS = ['jobs.coopjobs.ch'];
// Whatever builds a stored record: a change to one of these files makes every
// stored record stale for the detail-reuse plan (coop-detail-reuse.mjs).
const COOP_CODE_REVISION_FILES = [
  'scripts/update-coop-jobs.mjs',
  'scripts/lib/coop-job-parser.mjs',
  'scripts/lib/coop-detail-reuse.mjs',
  'scripts/lib/shared-jobs-crawler.mjs',
  'scripts/lib/dedicated-crawler-common.mjs',
].map((file) => path.resolve(ROOT, file));
// Per-crawler-scoped scratch path — matches what runDedicatedBaseCrawler
// defaults to internally for a single-key run, so this script's own
// pre/post-crawl reads see the shared engine's actual output instead of the
// gitignored, CI-absent, cross-process-racy shared data/jobs.json (bug class
// of #3775/#3768).
const DATA_JOBS = crawlerScratchPathFor(COOP_KEY);

/**
 * Translation reuse across runs, including the run after a failed one, needs
 * no Coop-specific cache. A failed run publishes nothing, so the committed
 * slice `coop-ticino.json` stays the one of the last successful run. Each run
 * starts without the scratch dataset (DATA_JOBS lives in the runner's tmpdir),
 * so the shared crawler loads Coop's existing jobs from that slice
 * (`readExistingJobsFromSlices` in scripts/lib/shared-jobs-crawler.mjs) and
 * `mergeAndDeduplicate` keeps translations and previousSlugs of unchanged jobs
 * through contentReuse.
 *
 * The former `coop-ticino-locale-cache.json` sidecar was never committed
 * (git-commit-data.sh --slice-only stages only the slice), and its injection
 * returned before doing anything on CI because the scratch file did not exist
 * yet (issue 9142). Do not write any other file next to the slice.
 */

/**
 * Prospective.ch Career Center API for Coop.
 * Medium ID 1000103 = Coop's career center (shared with acquired Coop Group
 * subsidiaries — see file header).
 *
 * CH-wide fetch: no `f=30:{cantonId}` canton facet, so the API answers with
 * every job across all 26 cantons in one pass (the canton facet enumerates
 * all 26 — verified live), implicitly covering all 3 website tabs (Offerte
 * di lavoro / Posti di apprendistato / Tirocini di prova) too. We DO scope
 * the query server-side to attribute 70 ("Azienda"), restricted to Coop's own
 * internal division values (COOP_DIVISION_FILTER_IDS) — this excludes
 * subsidiary brands that live on the same medium/domain (#5975: without this
 * filter, and with the client-side isCoopJob() matcher's permissive
 * `host.includes('coopjobs.ch')` branch, ~680 Fust/Jumbo/Interdiscount/etc.
 * jobs were leaking into the Coop slice — the same root cause documented for
 * fust.json in #5975). We paginate via offset/limit until the full result
 * set is drained.
 *
 * Per-job canton comes from attribute 30 (a localized canton label such as
 * "Zurigo", "Vallese", "Ticino"), resolved CH-wide by inferAnyCanton. The
 * JSON-LD post-process later refines it with the SSR detail page addressRegion.
 */
const API_BASE = 'https://ohws.prospective.ch/public/v1/medium/1000103';

// Attribute 70 ("Azienda") value ids for Coop's OWN internal store/division
// formats on medium 1000103 — confirmed against
// /public/v1/medium/1000103/attributes. Distinct from acquired subsidiary
// brands (Fust=1114045, Jumbo=1343965, Interdiscount=1114048, ...), which
// have their own dedicated crawlers and must stay out of this slice.
const COOP_DIVISION_FILTER_IDS = [
  '1114036', // Coop
  '1114069', // coop.ch
  '1114039', // Coop City
  '1114040', // Coop Pronto AG
  '1114041', // Coop Pronto
  '1114075', // Coop Ristorante
  '1114042', // Coop Trading
  '1400311', // Coop Immobilien
  '1114038', // Coop Tagungszentrum
  '1114070', // Coop Cassa Depositi
  '1236129', // Cassa di compensazione Coop
].join(',');

const API_LIMIT = 500; // max jobs per request
const API_MAX_PAGES = 20; // hard ceiling: 20 * 500 = 10000 jobs (safety stop)
// Prospective's declared total counts source rows, while the same requisition
// can overlap two pages during a mutable feed refresh. Keep the floor high
// enough to reject a truncated/repeated feed while allowing the small overlaps
// that the source itself emitted in the authoritative run (#18189).
const MIN_COOP_UNIQUE_COVERAGE = 0.99;
const DISCOVERED_COOP_HOSTS = new Set();

// ──────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function hostOf(rawUrl = '') {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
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

function coopApiSourceIdentity(job) {
  const directLink = String(job?.links?.directlink || '').trim();
  return directLink ? fingerprintJob({ url: directLink }) : '';
}

function detectLang(text = '') {
  return detectLanguage(text, 'it');
}

// Coop's own internal division/store-format names (see
// COOP_DIVISION_FILTER_IDS above for the matching attribute-70 ids), as they
// appear in the scraped JSON-LD `company` text. Matched by EXACT set
// membership rather than a loose substring/word check: subsidiary jobs often
// describe themselves in prose as "division of Coop" (e.g.
// company="Jumbo, Division der Coop Genossenschaft"), so a substring test for
// "coop" would wrongly admit them.
const COOP_DIVISION_COMPANY_NAMES = new Set([
  'coop',
  'coop genossenschaft',
  'coop.ch',
  'coop city',
  'coop pronto',
  'coop pronto ag',
  'coop ristorante',
  'coop trading',
  'coop immobilien',
  'coop tagungszentrum',
  'coop cassa depositi',
  'cassa di compensazione coop',
]);

/**
 * Keep the zero-result recovery scoped to the same exact division contract as
 * the server-side filter. The fallback must not use a host or substring match:
 * the medium also contains Fust, Jumbo and other Coop Group subsidiaries.
 */
function isCoopApiDivision(job) {
  const rawCompany = job?.attributes?.['70'];
  const company = Array.isArray(rawCompany) ? rawCompany[0] : rawCompany;
  return COOP_DIVISION_COMPANY_NAMES.has(normalize(company || ''));
}

/**
 * Match a job object as belonging to the Coop crawl.
 *
 * A present `company` field is authoritative (it comes from the scraped
 * JSON-LD detail page, i.e. the real employer): a job whose company text
 * doesn't name one of Coop's own divisions is NOT Coop even if its
 * companyKey was stamped 'coop-ticino' upstream (#5975 — companyKey alone
 * used to be sufficient here, and every job seeded from this crawler shares
 * that companyKey regardless of the real employer; combined with
 * `host.includes('coopjobs.ch')` matching virtually anything on the shared
 * Coop Group portal, ~680 Fust/Jumbo/Interdiscount/etc. jobs ended up
 * counted as Coop — the same contamination mechanism documented for
 * fust.json in #5975). companyKey is only trusted as a fallback when company
 * is missing.
 */
export function isCoopJob(job) {
  const company = normalize(job?.company || '');
  if (company) return COOP_DIVISION_COMPANY_NAMES.has(company);
  const key = normalizeKey(job?.companyKey || '');
  return key === COOP_KEY || key.includes('coop-ticino') || key.includes('coop-gruppo');
}

/**
 * Find distinct company names among jobs scoped to this crawler's own
 * companyKey that isCoopJob() nonetheless rejects (#6945 item 1).
 * COOP_DIVISION_COMPANY_NAMES is a hand-maintained allowlist and may not be
 * exhaustive against every Coop division Prospective.ch exposes; a job stamped
 * with this crawler's companyKey (so it was discovered/scraped as Coop) but
 * whose scraped company text isn't in the allowlist silently drops out of
 * stats/postprocessing/slice with no signal. Callers surface the
 * result instead of letting an incomplete allowlist fail closed unnoticed.
 */
export function findUnrecognizedCoopDivisions(allJobs) {
  const unrecognized = new Set();
  for (const job of Array.isArray(allJobs) ? allJobs : []) {
    if (isCoopJob(job)) continue;
    if (normalizeKey(job?.companyKey || '') !== COOP_KEY) continue;
    const company = String(job?.company || '').trim();
    if (company) unrecognized.add(company);
  }
  return [...unrecognized];
}

/**
 * Fail-closed guard for #6945 item 2: pruneStaleCrawlerJobs's legacy-alias
 * fallback (shared-jobs-crawler.mjs) only resolves a bare company-name match
 * to this crawler's companyKey when it is scoped to exactly ONE company key
 * (`scopeCompanyKeys.size === 1`). That invariant held only by construction —
 * update-coop-jobs.mjs always passed the literal `COOP_KEY` — never
 * verified. If any pre-existing `JOBS_CRAWLER_COMPANY_KEYS`/
 * `JOBS_CRAWLER_COMPANY_KEY` env value ever leaked into this process before
 * runDedicatedBaseCrawler merges it with COOP_KEY (env pollution from a
 * misconfigured caller, a future refactor, or a shared-shell CI step), the
 * scope would silently widen past one key, the alias fallback would go
 * silently inert, and legitimate Coop jobs with only a legacy `company` text
 * match would fail-closed out of the lifecycle with no signal — precisely
 * the failure mode this crawler is supposed to fail LOUDLY against instead.
 * This caller-side assertion is the enforcement point, not a second
 * implementation of the shared legacy-alias fallback.
 */
export function assertCoopSingleCompanyKeyScope(env = process.env) {
  const preExisting = String(env.JOBS_CRAWLER_COMPANY_KEYS || env.JOBS_CRAWLER_COMPANY_KEY || '')
    .split(',')
    .map((key) => normalizeKey(key))
    .filter(Boolean);
  const scope = new Set([...preExisting, COOP_KEY]);
  if (scope.size !== 1) {
    throw new Error(
      `Coop crawler invariant failed: expected sole company-key scope ['${COOP_KEY}'], got [${[...scope].join(', ')}] — `
      + 'JOBS_CRAWLER_COMPANY_KEYS/JOBS_CRAWLER_COMPANY_KEY already held extraneous key(s) before this crawler ran. '
      + "The legacy-alias fallback in pruneStaleCrawlerJobs assumes a single scoped company key; a wider scope would "
      + 'silently disable it and could fail-closed-drop legitimate Coop jobs.'
    );
  }
}

/**
 * Check whether a URL belongs to one of Coop's trusted domains.
 */
function isTrustedCoopDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (DISCOVERED_COOP_HOSTS.has(host)) return true;
    return (
      host.endsWith('coopjobs.ch') ||
      host.endsWith('coop.ch') ||
      host.endsWith('fust.ch') ||       // Fust = Coop Group subsidiary
      host.includes('prospective.ch')
    );
  } catch {
    return false;
  }
}

function deriveLocalizedSlug(job, locale) {
  const explicit = String(job?.slugByLocale?.[locale] || '').trim();
  if (explicit) return explicit;
  return String(job?.slug || '').trim();
}

function cantonLabel(canton = '') {
  return canton || '';
}

function buildSeedMetaFromApiJob(job, fallbackCanton = '') {
  const attr30 = String(job?.attributes?.['30']?.[0] || '').trim();
  const attrCanton = resolveCoopCantonCode(attr30, '', fallbackCanton);
  const workplaceCity = normalizeSpace(String(
    job?.szas?.['sza_workplace.city'] ||
    job?.szas?.['sza_location.city'] ||
    job?.szas?.sza_workplace?.city ||
    job?.szas?.sza_location?.city ||
    '',
  ));
  // Prefer the job's explicit workplace over the generic listing location and canton.
  const apiCity = String(job?.location || job?.place || job?.city || job?.address?.city || '').trim();
  const location = workplaceCity || apiCity || attr30 || cantonLabel(attrCanton || fallbackCanton);
  // The source location is more specific than the feed's attr-30 stamp. Keep
  // that precedence in the parser helper so regional wrappers such as
  // "Region Muri AG" cannot enter the shared crawler with a stale canton.
  const canton = resolveCoopCantonCode(attr30, location, fallbackCanton);
  const company = String(job?.attributes?.['70']?.[0] || job?.company || '').trim();
  const contract = String(job?.attributes?.['40']?.[0] || '').trim();
  const sourceReference = normalizeSpace(String(job?.szas?.sza_reference_code || '').trim());
  return {
    location,
    canton,
    ...(workplaceCity ? { preferWorkplaceLocation: true } : {}),
    ...(company ? { company } : {}),
    ...(contract ? { contract } : {}),
    ...(sourceReference ? { sourceReference } : {}),
    ...sourcePostingDateFields(job?.datePosted || job?.publishedAt || job?.published_at || job?.date),
  };
}

/**
 * Stamp the canton the location already names when that marker is a real
 * Swiss canton. Shared JSON-LD assembly concatenates `locality, region` and
 * then prefers the Prospective attr-30 seed canton, which is how
 * `"Reinach (AG)"` / `"Büren an der Aare, Bern"` land with a different
 * `job.canton`. Returns the same object when nothing changes.
 *
 * @param {Record<string, any>} job
 * @returns {Record<string, any>}
 */
export function reconcileCoopLocationCanton(job = {}) {
  const location = String(job?.location || '').trim();
  const preferred = preferLocationEncodedCanton(location, job?.canton);
  if (!preferred) return job;
  const canton = String(job?.canton || '').trim().toUpperCase();
  const region = String(job?.addressRegion || '').trim().toUpperCase();
  if (canton === preferred && (!region || region === preferred)) return job;
  return { ...job, canton: preferred, addressRegion: preferred };
}

function applyCoopLocationCantonPreference(job) {
  const next = reconcileCoopLocationCanton(job);
  if (next === job) return false;
  job.canton = next.canton;
  job.addressRegion = next.addressRegion;
  return true;
}

// ──────────────────────────────────────────────────────────────
// Prospective.ch API fetching
// ──────────────────────────────────────────────────────────────

/**
 * Fetch Coop job detail URLs from the Prospective.ch JSON API CH-wide.
 *
 * Uses a server-scoped query (and no canton facet) paginated over the full
 * result set. If the scoped query reports a coherent zero, the same national
 * feed is retried without the potentially stale division ids and filtered by
 * the exact attribute-70 allowlist. This covers all 26 cantons and all 3
 * position categories (regular offers, apprenticeships, trials) in one pass.
 * Per-job canton is inferred from the API canton label (attribute 30) by
 * buildSeedMetaFromApiJob.
 *
 * Returns unique detail URLs + metadata indexed by URL.
 */
export async function fetchCoopJobDetailUrls(options = {}) {
  const allUrls = new Set();
  const allFingerprints = new Set();
  const seedMetaByUrl = {};
  // Listing revision of each discovered URL (timestamp + row hash): what a
  // later step compares against the stamp stored on the previous record.
  const revisionByUrl = {};
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 12000;
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  /** Canton distribution for logging (2-letter code → count). */
  const cantonCounts = {};
  const apiTotals = new Set();
  let apiTotal = null;
  let fetched = 0;
  let droppedNonCh = 0;
  let droppedNonCoop = 0;
  let droppedMalformedUrl = 0;
  let droppedDuplicateUrl = 0;
  let droppedDuplicateIdentity = 0;
  const sourceIdentities = new Set();
  const createProgressTracker = () => createMutableFeedPaginationTracker({
    getIdentity: coopApiSourceIdentity,
    source: 'Coop API',
  });
  let progress = createProgressTracker();
  let useCompanyFilter = true;
  let usedUnfilteredFallback = false;

  for (let page = 0; page < API_MAX_PAGES; page += 1) {
    const offset = page * API_LIMIT;
    const params = new URLSearchParams({
      lang: 'it',
      offset: String(offset),
      limit: String(API_LIMIT),
    });
    // Company filter: Coop's own divisions only (server-side — see
    // COOP_DIVISION_FILTER_IDS above). Comma-joined ids are OR'd by the API.
    if (useCompanyFilter) params.append('f', `70:${COOP_DIVISION_FILTER_IDS}`);
    const apiUrl = `${API_BASE}/jobs?${params}`;
    console.log(`🔍 Fetching Coop CH-wide page ${page + 1} (${useCompanyFilter ? 'scoped' : 'unfiltered fallback'}, offset ${offset})…`);

    let jobs;
    try {
      const controller = new AbortController();
      // AbortSignal is advisory for injected/proxy fetch implementations. If
      // one ignores it, aborting alone leaves this await pending; once the
      // timer is the last active handle Node exits with code 0 and the summary
      // guard records an unobserved early exit (null counters). Keep the timer
      // as a real rejection as well as an abort signal.
      let rejectTimeout;
      const timeoutError = new Error(`Coop API request timed out at offset ${offset} after ${timeoutMs}ms.`);
      timeoutError.name = 'TimeoutError';
      const timeoutPromise = new Promise((_, reject) => {
        rejectTimeout = reject;
      });
      const timer = setTimeout(() => {
        controller.abort();
        rejectTimeout(timeoutError);
      }, timeoutMs);

      try {
        const data = await Promise.race([
          (async () => {
            const res = await fetchImpl(apiUrl, {
              signal: controller.signal,
              headers: {
                Accept: 'application/json',
                'User-Agent': 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)',
              },
            });
            if (!res?.ok) {
              const error = new Error(`Coop discovery failed at offset ${offset}: API returned HTTP ${res?.status ?? 'unknown'}.`);
              if (Number.isFinite(res?.status)) error.status = res.status;
              throw error;
            }
            return res.json();
          })(),
          timeoutPromise,
        ]);
        jobs = assertJsonListShape(data, { key: 'jobs', source: 'coop', lang: `offset:${offset}` });
        if (typeof data?.total === 'number') {
          apiTotals.add(data.total);
          if (apiTotal === null) apiTotal = data.total;
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      console.warn(`⚠️ API fetch failed at offset ${offset}: ${err.message}`);
      // Do not turn an unreadable/unfinished page into an empty discovery.
      // The caller's crawler-level handler preserves the last valid slice and
      // records a connection-level abort for transport errors.
      throw err;
    }

    if (jobs.length === 0) {
      // A zero from the filtered endpoint is ambiguous: the division ids may
      // have drifted even though the national source still has live jobs.
      // Retry from offset zero without the server filter, then apply the
      // exact attribute-70 allowlist below. Do not silently accept a filtered
      // zero as an authoritative empty source.
      if (page === 0 && useCompanyFilter && apiTotal === 0) {
        console.warn('⚠️ Coop division filter returned a coherent zero; retrying the national feed with exact client-side division filtering.');
        useCompanyFilter = false;
        usedUnfilteredFallback = true;
        allUrls.clear();
        allFingerprints.clear();
        for (const key of Object.keys(seedMetaByUrl)) delete seedMetaByUrl[key];
        for (const key of Object.keys(revisionByUrl)) delete revisionByUrl[key];
        apiTotals.clear();
        apiTotal = null;
        fetched = 0;
        droppedNonCh = 0;
        droppedNonCoop = 0;
        droppedMalformedUrl = 0;
        droppedDuplicateUrl = 0;
        droppedDuplicateIdentity = 0;
        sourceIdentities.clear();
        progress = createProgressTracker();
        page = -1;
        continue;
      }
      if (apiTotal !== null && progress.scannedRows < apiTotal) {
        throw new Error(
          `Coop discovery incomplete: received ${progress.scannedRows}/${apiTotal} source rows `
          + `(${fetched} unique) before an empty page.`,
        );
      }
      break;
    }
    let pageNew = 0;

    for (const job of jobs) {
      const directLink = String(job?.links?.directlink || '').trim();
      if (!directLink) {
        throw new Error(`Coop discovery incomplete: page ${page + 1} contains a source row without a stable identity.`);
      }
      const fingerprint = coopApiSourceIdentity(job);
      if (!fingerprint) {
        throw new Error(`Coop discovery incomplete: page ${page + 1} contains a source row without a stable identity.`);
      }
      if (sourceIdentities.has(fingerprint)) {
        if (allUrls.has(directLink)) droppedDuplicateUrl += 1;
        else droppedDuplicateIdentity += 1;
        continue;
      }
      sourceIdentities.add(fingerprint);
      fetched = sourceIdentities.size;
      pageNew += 1;

      if (!useCompanyFilter && !isCoopApiDivision(job)) {
        droppedNonCoop += 1;
        continue;
      }

      let parsedUrl;
      try {
        parsedUrl = new URL(directLink);
      } catch {
        droppedMalformedUrl += 1;
        continue;
      }
      const discoveredHost = parsedUrl.hostname.toLowerCase();
      if (!['http:', 'https:'].includes(parsedUrl.protocol)
          || !COOP_LIFECYCLE_DOMAINS.includes(discoveredHost)) {
        droppedMalformedUrl += 1;
        continue;
      }
      if (allUrls.has(directLink)) {
        droppedDuplicateUrl += 1;
        continue;
      }
      if (allFingerprints.has(fingerprint)) {
        droppedDuplicateIdentity += 1;
        continue;
      }

      const meta = buildSeedMetaFromApiJob(job);
      // CH-only gate: drop foreign postings (e.g. "Principato del Liechtenstein")
      // whose label doesn't resolve to a Swiss canton — mirrors confederazione's
      // Boolean(job.canton) filter. Keeps JobPosting structured data complete
      // (addressRegion present) and the dataset on-target for a CH site.
      if (!meta.canton) { droppedNonCh += 1; continue; }
      DISCOVERED_COOP_HOSTS.add(discoveredHost);
      allUrls.add(directLink);
      allFingerprints.add(fingerprint);
      seedMetaByUrl[directLink] = meta;
      const revision = coopListingRevision(job);
      if (revision) revisionByUrl[directLink] = revision;
      cantonCounts[meta.canton] = (cantonCounts[meta.canton] || 0) + 1;
    }

    if (pageNew === 0) {
      throw new Error(
        `Coop discovery incomplete: page ${page + 1} added no unique source records; `
        + 'refusing to infer completeness from a repeated page.',
      );
    }
    progress.record(jobs, page + 1);
    if (progress.uniqueCount !== fetched) {
      throw new Error(
        `Coop discovery invariant failed: pagination tracker counted ${progress.uniqueCount} `
        + `unique records, crawler counted ${fetched}.`,
      );
    }
    if (apiTotal !== null && progress.scannedRows > apiTotal) {
      throw new Error(
        `Coop discovery invariant failed: scanned source rows ${progress.scannedRows} `
        + `exceed API total ${apiTotal}.`,
      );
    }

    console.log(
      `  📦 page ${page + 1}: ${jobs.length} rows `
      + `(cumulative ${progress.scannedRows}${apiTotal !== null ? `/${apiTotal}` : ''}; `
      + `${fetched} unique)`,
    );

    // Drained the full result set.
    const reachedDeclaredTotal = progress.hasReached(apiTotal);
    const uniqueCoverageComplete = progress.hasMinimumUniqueCoverage(apiTotal, MIN_COOP_UNIQUE_COVERAGE);
    if (reachedDeclaredTotal && uniqueCoverageComplete) break;
    if (jobs.length < API_LIMIT) {
      if (apiTotal !== null && progress.scannedRows < apiTotal) {
        throw new Error(
          `Coop discovery incomplete: received ${progress.scannedRows}/${apiTotal} source rows `
          + `(${fetched} unique) before a short page.`,
        );
      }
      if (apiTotal !== null && !uniqueCoverageComplete) {
        throw new Error(
          `Coop discovery incomplete: received ${fetched}/${apiTotal} unique source records `
          + `(${progress.scannedRows} rows; minimum unique coverage ${MIN_COOP_UNIQUE_COVERAGE}).`,
        );
      }
      break;
    }
  }

  // Surface the safety-ceiling so a silent stop ≠ a fully drained feed.
  if (apiTotal !== null && progress.scannedRows < apiTotal) {
    throw new Error(
      `Coop discovery incomplete: pagination stopped at ${progress.scannedRows}/${apiTotal} source rows `
      + `(${fetched} unique; API_MAX_PAGES=${API_MAX_PAGES} ceiling).`,
    );
  }
  if (apiTotal !== null && !progress.hasMinimumUniqueCoverage(apiTotal, MIN_COOP_UNIQUE_COVERAGE)) {
    throw new Error(
      `Coop discovery incomplete: received ${fetched}/${apiTotal} unique source records `
      + `(${progress.scannedRows} rows; minimum unique coverage ${MIN_COOP_UNIQUE_COVERAGE}).`,
    );
  }

  // Summary log
  console.log(`\n📋 Coop API Discovery Summary (CH-wide):`);
  console.log(`  API total: ${apiTotal ?? '?'} · scanned rows: ${progress.scannedRows} · unique source records: ${fetched} · dropped non-Coop: ${droppedNonCoop} · dropped non-CH: ${droppedNonCh} · malformed/off-host: ${droppedMalformedUrl} · duplicate URL: ${droppedDuplicateUrl} · duplicate identity: ${droppedDuplicateIdentity} · unique detail URLs: ${allUrls.size}`);
  const sortedCantons = Object.entries(cantonCounts).sort((a, b) => b[1] - a[1]);
  console.log(`  Cantons seen (${sortedCantons.length}): ${sortedCantons.map(([c, n]) => `${c}=${n}`).join(', ')}`);
  if (DISCOVERED_COOP_HOSTS.size > 0) {
    console.log(`  Trusted hosts from Coop API: ${[...DISCOVERED_COOP_HOSTS].sort().join(', ')}`);
  }
  console.log(`✅ Total unique Coop detail URLs discovered: ${allUrls.size}\n`);
  return {
    urls: [...allUrls],
    seedMetaByUrl,
    revisionByUrl,
    apiTotal,
    fetched,
    scannedRows: progress.scannedRows,
    droppedNonCoop,
    droppedNonCh,
    droppedMalformedUrl,
    droppedDuplicateUrl,
    droppedDuplicateIdentity,
    apiTotals: [...apiTotals],
    usedUnfilteredFallback,
  };
}

// ──────────────────────────────────────────────────────────────
// Adapter setup
// ──────────────────────────────────────────────────────────────

/**
 * Build the Coop adapter from the authoritative Prospective detail allowlist.
 * Generic seeds are deliberately removed: the feed already proves that each
 * canonical UUID is a vacancy detail, including localized URL families that
 * the shared listing heuristic must continue to reject by default.
 */
export function buildCoopAdapterConfig(
  baseAdapter,
  seedDetailUrls,
  seedMetaByUrl = {},
  updatedAt = new Date().toISOString(),
  skipDetailFetchUrls = [],
) {
  const adapter = {
    ...(baseAdapter || {}),
    seedDetailUrls,
    seedMetaByUrl,
    // Part of the authoritative snapshot above, but already known-good: the
    // shared crawler leaves their detail pages unread this run.
    skipDetailFetchUrls,
    authoritativeDetailSnapshot: true,
    authoritativeLifecycleDomains: COOP_LIFECYCLE_DOMAINS,
    authoritativeLegacyCompanyAliases: [...COOP_DIVISION_COMPANY_NAMES],
    updatedAt,
  };
  delete adapter.seedUrls;
  return adapter;
}

export function assertCoopAdapterParity(adapter, seedDetailUrls, seedMetaByUrl = {}, skipDetailFetchUrls = []) {
  if (JSON.stringify(adapter?.seedDetailUrls) !== JSON.stringify(seedDetailUrls)) {
    throw new Error('Coop adapter parity failed: seedDetailUrls differ from the authoritative feed.');
  }
  if (!isDeepStrictEqual(adapter?.seedMetaByUrl, seedMetaByUrl)) {
    throw new Error('Coop adapter parity failed: seedMetaByUrl differs from the authoritative feed.');
  }
  if (JSON.stringify(adapter?.skipDetailFetchUrls || []) !== JSON.stringify(skipDetailFetchUrls)) {
    throw new Error('Coop adapter parity failed: skipDetailFetchUrls differ from the reuse plan.');
  }
  if (adapter?.authoritativeDetailSnapshot !== true
      || JSON.stringify(adapter?.authoritativeLifecycleDomains) !== JSON.stringify(COOP_LIFECYCLE_DOMAINS)
      || !isDeepStrictEqual(adapter?.authoritativeLegacyCompanyAliases, [...COOP_DIVISION_COMPANY_NAMES])) {
    throw new Error('Coop adapter parity failed: authoritative lifecycle scope is missing or invalid.');
  }
  return true;
}

export function assertCompleteCoopDiscovery(discovery) {
  const apiTotal = Number(discovery?.apiTotal);
  const fetched = Number(discovery?.fetched);
  const scannedRows = Number(discovery?.scannedRows ?? fetched);
  const droppedNonCoop = Number(discovery?.droppedNonCoop || 0);
  const droppedNonCh = Number(discovery?.droppedNonCh);
  const droppedMalformedUrl = Number(discovery?.droppedMalformedUrl || 0);
  const droppedDuplicateUrl = Number(discovery?.droppedDuplicateUrl || 0);
  const droppedDuplicateIdentity = Number(discovery?.droppedDuplicateIdentity || 0);
  const apiTotals = Array.isArray(discovery?.apiTotals) ? discovery.apiTotals : [discovery?.apiTotal];
  const urls = Array.isArray(discovery?.urls) ? discovery.urls : [];
  const seedMetaByUrl = discovery?.seedMetaByUrl && typeof discovery.seedMetaByUrl === 'object'
    ? discovery.seedMetaByUrl
    : {};
  if (typeof discovery?.apiTotal !== 'number' || !Number.isInteger(apiTotal) || apiTotal < 0) {
    throw new Error('Coop discovery invariant failed: API response did not expose a non-negative integer total.');
  }
  if (!Number.isInteger(fetched) || fetched < 0 || !Number.isInteger(scannedRows) || scannedRows < fetched || scannedRows !== apiTotal) {
    throw new Error(`Coop discovery incomplete: fetched ${fetched}/${apiTotal} unique records (${scannedRows}/${apiTotal} source rows).`);
  }
  if (apiTotal > 0 && fetched < Math.ceil(apiTotal * MIN_COOP_UNIQUE_COVERAGE)) {
    throw new Error(
      `Coop discovery incomplete: unique coverage ${fetched}/${apiTotal} is below `
      + `${MIN_COOP_UNIQUE_COVERAGE}.`,
    );
  }
  const feedFingerprints = new Set(urls.map((url) => fingerprintJob({ url })).filter(Boolean));
  const trustedHostsOnly = urls.every((url) => {
    try {
      return COOP_LIFECYCLE_DOMAINS.includes(new URL(url).hostname.toLowerCase());
    } catch {
      return false;
    }
  });
  const droppedCounts = [droppedNonCoop, droppedNonCh, droppedMalformedUrl, droppedDuplicateUrl, droppedDuplicateIdentity];
  const accountedRows = urls.length + droppedNonCoop + droppedNonCh + droppedMalformedUrl
    + droppedDuplicateUrl + droppedDuplicateIdentity;
  if (droppedCounts.some((count) => !Number.isInteger(count) || count < 0)
      || accountedRows !== scannedRows
      || apiTotals.length !== 1
      || apiTotals[0] !== apiTotal
      || (apiTotal > 0 && urls.length === 0)
      || Object.keys(seedMetaByUrl).length !== urls.length
      || feedFingerprints.size !== urls.length
      || !trustedHostsOnly) {
    throw new Error(
      `Coop discovery invariant failed: totals=${apiTotals.join(',')}, fetched=${fetched}, scannedRows=${scannedRows}, accountedRows=${accountedRows}, canonical=${urls.length}, identities=${feedFingerprints.size}, non-Coop=${droppedNonCoop}, non-CH=${droppedNonCh}, malformed=${droppedMalformedUrl}, duplicate-url=${droppedDuplicateUrl}, duplicate-identity=${droppedDuplicateIdentity}, metadata=${Object.keys(seedMetaByUrl).length}, trusted-hosts=${trustedHostsOnly}.`
    );
  }
  return true;
}

/**
 * Ensure the Coop adapter JSON has the correct detail seed URLs
 * (detail page URLs discovered from the API).
 */
export function ensureAdapterSeedUrls(
  seedUrls,
  seedMetaByUrl = {},
  adapterPath = path.join(ADAPTERS_DIR, `${COOP_KEY}.json`),
  skipDetailFetchUrls = [],
) {
  let adapter;

  if (!fs.existsSync(adapterPath)) {
    console.log(`⚠️ Adapter ${COOP_KEY}.json not found — creating it.`);
    adapter = buildCoopAdapterConfig({
      companyKey: COOP_KEY,
      companyName: 'Coop Ticino',
      companyHost: 'coopjobs.ch',
      enabled: true,
      priority: 10,
      crawlerModes: ['generic_ats', 'html', 'jsonld'],
      notes: 'Prospective.ch JobBooster platform — detail URLs from JSON API covering Offerte di lavoro + Posti di apprendistato + Tirocini di prova. Each page has JSON-LD JobPosting.',
    }, seedUrls, seedMetaByUrl, undefined, skipDetailFetchUrls);
    fs.mkdirSync(path.dirname(adapterPath), { recursive: true });
  } else {
    adapter = buildCoopAdapterConfig(
      JSON.parse(fs.readFileSync(adapterPath, 'utf-8')),
      seedUrls,
      seedMetaByUrl,
      undefined,
      skipDetailFetchUrls,
    );
    adapter.companyHost = 'coopjobs.ch';
    if (!adapter.crawlerModes?.includes('generic_ats')) {
      adapter.crawlerModes = adapter.crawlerModes || [];
      adapter.crawlerModes.unshift('generic_ats');
    }
    adapter.priority = Math.max(adapter.priority || 0, 10);
    adapter.notes = 'Prospective.ch JobBooster platform — detail URLs from JSON API covering Offerte di lavoro + Posti di apprendistato + Tirocini di prova. Each page has JSON-LD JobPosting.';
  }
  writeJsonAtomic(adapterPath, adapter);
  const persisted = JSON.parse(fs.readFileSync(adapterPath, 'utf-8'));
  assertCoopAdapterParity(persisted, seedUrls, seedMetaByUrl, skipDetailFetchUrls);
  console.log(`📝 Adapter ${COOP_KEY} updated with ${seedUrls.length} detail seed URLs (${skipDetailFetchUrls.length} reused without a detail read; feed parity verified).`);
  return persisted;
}

// ──────────────────────────────────────────────────────────────
// Base crawler invocation
// ──────────────────────────────────────────────────────────────

function runBaseCrawler(detailPageCache) {
  assertCoopSingleCompanyKeyScope();
  return runDedicatedBaseCrawler({
    root: ROOT,
    // Detail pages already read this run (new/changed vacancies): the shared
    // crawler parses them instead of requesting them again.
    detailPageCache,
    companyKeys: COOP_KEY,
    localizeOnlyCompanyKeys: COOP_KEY,
    forceLocalizeKeys: COOP_KEY,
    disableWorkdayForce: true,
    extraEnv: {
      JOBS_CRAWLER_MAX_JOB_LINKS: process.env.JOBS_CRAWLER_MAX_JOB_LINKS || '100000',
      JOBS_CRAWLER_MAX_GENERIC_DETAIL_PAGES: process.env.JOBS_CRAWLER_MAX_GENERIC_DETAIL_PAGES || '100000',
      JOBS_CRAWLER_FETCH_RETRIES: process.env.JOBS_CRAWLER_FETCH_RETRIES || '2',
      // 8 concurrent detail fetches against jobs.coopjobs.ch were verified
      // live in #1882 (100% success for the full national set; the origin
      // starts returning 503 only above ~12-16 in-flight). At 4 the CH-wide
      // base crawl alone takes ~2h20 of the 6h CI budget.
      JOBS_CRAWLER_CONCURRENCY: process.env.JOBS_CRAWLER_CONCURRENCY || '8',
    },
  });
}

// ──────────────────────────────────────────────────────────────
// Post-processing: validate & repair Coop jobs against JSON-LD
// ──────────────────────────────────────────────────────────────

const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;

/**
 * The source body of a stored Coop description, without the scaffold this
 * runner writes around it (`## <title>`, `**<company>** — <place>, Svizzera`,
 * and the `---` / `**Tipo:**` / `**Sede:**` footer), so the source-body word
 * floor measures the vacancy text and not our own labels.
 */
export function coopStoredBody(description = '') {
  const lines = String(description || '').split('\n');
  const footer = lines.lastIndexOf('---');
  const body = footer >= 0 ? lines.slice(0, footer) : lines;
  if (/^##\s/.test(body[0] || '')) body.shift();
  while (body.length > 0 && !body[0].trim()) body.shift();
  if (/^\*\*[^*]+\*\* — .*Svizzera$/.test(body[0] || '')) body.shift();
  return body.join('\n').trim();
}

/**
 * The source body a Coop-family detail page publishes: the JSON-LD
 * description plus the page's own facts and sections, exactly as
 * `repairJobFromJsonLd` composes it (source text only, never our scaffold).
 */
export function coopDetailSourceBody(jsonLd, page = null) {
  const ldDesc = String(jsonLd?.description || '').trim();
  if (!ldDesc) return '';
  return composeCoopFamilyDescription(coopDescHtmlToMarkdown(ldDesc), page);
}

/**
 * Quarantine decision for one Coop job (issue 5253 review): the 50-word
 * source floor is applied to the COMPOSED body the job would publish, not to
 * the bare JSON-LD — a 49-word JSON-LD whose page facts and sections carry the
 * vacancy past the floor is a publishable posting. Without a publishable
 * detail body, the stored body (scaffold aside) keeps the job; otherwise it
 * is quarantined.
 */
export function coopDetailNeedsQuarantine(job, jsonLd, page = null) {
  if (jsonLd && meetsSourceBodyFloor(coopDetailSourceBody(jsonLd, page))) return false;
  return !meetsSourceBodyFloor(coopStoredBody(job?.description));
}

/**
 * @param {object} [options]
 * @param {Map<string, {html: string, parsed: object|null}>} [options.pageCache]
 *   detail pages already read this run; a job found here is repaired from them
 *   instead of being requested again.
 * @param {Set<string>} [options.reuseUrls] vacancies whose stored record stands
 *   in for a fresh read: their detail page is neither requested nor repaired.
 * @param {Set<string>|null} [options.listedUrls] URLs of this run's authoritative listing;
 *   a stored record whose URL is not in it left the source (it is only kept by the
 *   miss grace), so its page is not requested again: it answers 404/410 and the
 *   outcome is the one of a failed read (kept while its stored body meets the floor).
 * @param {Record<string, {modifiedAt: string, contentHash: string}>} [options.revisionByUrl]
 * @param {string} [options.codeRevision]
 * @param {string} [options.nowIso]
 */
async function postProcessCoopJobs({
  pageCache = new Map(),
  reuseUrls = new Set(),
  listedUrls = null,
  revisionByUrl = {},
  codeRevision = '',
  nowIso = new Date().toISOString(),
  previousJobs = [],
} = {}) {
  if (!fs.existsSync(DATA_JOBS)) return;
  const previousByUrl = new Map(previousJobs.map((job) => [job.url, job]));

  const allJobs = readJsonFile(DATA_JOBS);
  const coopJobs = allJobs.filter(isCoopJob);
  if (coopJobs.length === 0) return;

  console.log(`\n🔧 Post-processing ${coopJobs.length} Coop jobs (title + description validation)…`);

  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 12000;
  let repaired = 0;
  let reusedCount = 0;
  let absentCount = 0;
  let stamped = 0;

  // Detail-page fetch resilience + throughput at national scale.
  //
  // ROOT CAUSE (issue #1789): jobs.coopjobs.ch is slow (~2.8s per detail page)
  // and the previous serial loop re-fetched all ~2200 CH-wide jobs one-by-one
  // → ~100 min for a single pass. Together with the base crawler's own serial
  // detail loop and the localization step, the 360-min CI budget was exhausted
  // before most pages were fetched, so the vast majority of descriptions stayed
  // EMPTY (not boilerplate-text) and the assemble boilerplate-guard hard-failed
  // at ~95%.
  //
  // FIX: fetch the authoritative JSON-LD with BOUNDED CONCURRENCY (verified
  // live: a pool of 8 sustains 100% success in ~18 min for the full national
  // set; the origin starts returning HTTP 503 only above ~12-16 in-flight
  // requests). A failed fetch (503/timeout) is retried with backoff, so the
  // real description is recovered instead of left blank. Jobs that still resolve
  // no real description are quarantined below (dropped, never published as
  // boilerplate). The concurrency is env-overridable but capped at 12 to stay
  // under the origin's rate-limit ceiling.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const concurrency = Math.min(
    12,
    Math.max(1, Number(process.env.JOBS_COOP_DETAIL_CONCURRENCY) || 8),
  );
  async function fetchCoopDetailResilient(url) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const detail = await fetchCoopDetailPage(url, timeoutMs);
      if (detail) return detail; // got JSON-LD (+ page facts; description handled downstream)
      await sleep(400 * (attempt + 1)); // backoff only when the fetch itself failed (e.g. 503 under load)
    }
    return null;
  }
  const quarantineUrls = new Set();
  const sourceBackedUrls = new Set();

  // Pure per-job repair: applies authoritative JSON-LD (location/company/title/
  // description) to a single job object in place. Safe to run from concurrent
  // workers because each call mutates only its own `job` (Node is single-threaded;
  // there is no shared mutable state between jobs here).
  function repairJobFromJsonLd(job, jsonLd, page = null) {
    let changed = false;
    // Snapshot BEFORE any mutation below: gates the needsRetranslation flag
    // further down (issue #3442). Coop's detail page is re-fetched every
    // crawl cycle, so `descLang !== 'it'` is a near-permanent condition for
    // German/French postings — flagging needsRetranslation unconditionally
    // on every cycle bypasses the merge-time stability lock in
    // dedicated-crawler-common.mjs (runBaseCrawler already ran before this
    // post-processing step), forcing the AI pipeline to re-translate an
    // already fully-translated title every run and churn slugByLocale.
    // hasCorrectLocaleCoverage (not hasFullLocaleCoverage) is deliberate
    // (issue #4788 sibling): presence-only coverage would call a job
    // "already fully localized" even if a non-source title slot still holds
    // source-language text, permanently suppressing the retranslation flag.
    const wasFullyLocalized = hasCorrectLocaleCoverage(job, job.sourceLang);
    // Snapshot the prior assembled description too (review #3454): coverage
    // alone freezes the flag forever once a job reaches full 4-locale
    // coverage, even if the live Coop posting is later rewritten. The
    // assembly below is deterministic from title/company/locality/ldDesc, so
    // comparing old vs new full text detects genuine source content drift —
    // mirrors the sourceTitleStable gate in mergePreserveLocaleData.
    const priorDescriptionText = job.description || '';

    // ── Location & company update from JSON-LD ──
    const ldResult = applyCoopJsonLdToJob(job, jsonLd);
    if (ldResult.changed) {
      Object.assign(job, ldResult.job);
      changed = true;
    }
    if (applyCoopLocationCantonPreference(job)) changed = true;

    // ── Title validation ──
    const ldTitle = (jsonLd.title || '').trim();
    if (ldTitle && job.title !== ldTitle) {
      const overlap = titleOverlap(job.title, ldTitle);
      if (overlap < 0.6) {
        const titleLang = detectLang(ldTitle);
        console.log(`  ⚠️ Title fix: "${job.title}" → "${ldTitle}" (overlap=${overlap.toFixed(2)}, lang=${titleLang})`);
        job.title = ldTitle;
        // Assign title to the correct locale based on detected language
        if (job.titleByLocale) {
          job.titleByLocale[titleLang] = ldTitle;
          // Don't copy German/French/English titles into IT locale
          if (titleLang !== 'it' && !job.titleByLocale.it) {
            // Leave IT empty — will be translated by localization pipeline
          }
        }
        changed = true;
      }
    }

    // ── Description validation ──
    const descLen = (job.description || '').length;
    const ldDesc = (jsonLd.description || '').trim();
    if (ldDesc) {
      // The JSON-LD body plus the vacancy's own facts the page shows around it
      // (store address, Pensum, Stellenantritt): without them every store of a
      // city published the same text for the same role.
      const markdown = composeCoopFamilyDescription(coopDescHtmlToMarkdown(ldDesc), page);
      const validation = validateCoopDescription(markdown, ldDesc.length);

      // Replace if: current is shorter than JSON-LD markdown, current is too
      // short, OR the raw source text drifted from what's already reflected
      // in the stored description (issue #3442 completeness gap: this
      // length-only gate previously skipped the whole rebuild — and
      // therefore the sourceContentChanged check below — whenever a live
      // posting was rewritten to similar-or-shorter length, freezing
      // needsRetranslation exactly like the bug this guard exists to fix).
      // The incoming markdown still appearing verbatim in the prior stored
      // text means no real drift; anything else means the source changed.
      // Both floors are the shared source-body word floor: the stored text
      // (its generated title/company/"Tipo"/"Sede" scaffold aside) and the
      // fresh body are judged in words, never in characters.
      const bodyPublishable = meetsSourceBodyFloor(markdown);
      const sourceDrifted =
        bodyPublishable && !normalizeSpace(priorDescriptionText).includes(normalizeSpace(markdown));
      if (markdown.length > descLen || !meetsSourceBodyFloor(coopStoredBody(priorDescriptionText)) || sourceDrifted) {
        if (bodyPublishable) {
          // Build structured description with metadata
          const lines = [`## ${job.title || ldTitle}`, ''];
          // Add company from OG or hiringOrganization
          const company = jsonLd.hiringOrganization?.name || 'Coop';
          const locality = job.location || jsonLd.jobLocation?.address?.addressLocality || '';
          const region = job.addressRegion || job.canton || jsonLd.jobLocation?.address?.addressRegion || '';
          if (locality) {
            lines.push(`**${company}** — ${locality}${region ? `, ${region}` : ''}, Svizzera`, '');
          }
          lines.push(markdown);
          // Footer
          const employment = jsonLd.employmentType === 'PART_TIME' ? 'Part-time' : 'Full-time';
          lines.push('', '---');
          lines.push(`**Tipo:** ${employment}`);
          if (locality) lines.push(`**Sede:** ${locality}`);

          const fullDesc = lines.join('\n');
          job.description = fullDesc;
          // Detect source language and keep an existing source locale when the
          // fresh detection is too weak to justify a flip (FRO-309/#8065).
          const descLang = detectLang(fullDesc);
          const sourceLang = holdSourceLang(job, fullDesc, descLang);
          // Issue #3453: this used to reset the WHOLE descriptionByLocale map
          // to `{ [descLang]: fullDesc }` whenever the rebuilt text differed
          // from the previously stored description by >100 chars — a bound
          // easily crossed by incidental reformatting (footer/company/
          // locality lines shift the assembled length) rather than a genuine
          // rewrite of the source posting, discarding already-translated
          // locales outright. Use the same source-locale-aware merge as the
          // rest of the dedicated crawlers instead: only the freshly fetched
          // locale's slot is authoritative here, every other locale keeps its
          // existing (real) translation. `sourceContentChanged` below still
          // flags genuine drift for retranslation, so no data needs to be
          // destroyed up front to achieve that.
          job.descriptionByLocale = mergeLocaleTextMap(
            job.descriptionByLocale || {},
            { [sourceLang]: fullDesc },
            30,
            sourceLang,
          );
          // Update sourceLang only when the shared hold permits the change.
          if (sourceLang !== 'it') {
            job.sourceLang = sourceLang;
          }
          // Post-process runs AFTER the localization step, so a freshly fetched
          // German/French description leaves descriptionByLocale.it empty. The
          // boilerplate guard reads descriptionByLocale.it and would count such a
          // job as `empty_description` even though its real source text is now
          // present — only translation is pending. Mark it for retranslation so
          // the guard correctly excludes it (translation backlog ≠ parser
          // failure) and the next localization pass fills IT. Jobs whose source
          // already IS Italian keep IT populated and pass the guard directly.
          // Guard (issue #3442): skip the flag when the job already had full
          // 4-locale coverage BEFORE this repair ran — descLang !== 'it' is
          // near-permanent for German/French Coop postings, so without this
          // guard an already-translated job gets re-flagged (and
          // re-translated, with MT non-determinism churning slugByLocale) on
          // every single re-crawl. But coverage alone must not freeze the
          // flag forever (review #3454): also re-flag when the assembled
          // description actually changed from the previous crawl, so a
          // rewritten live posting still reaches the translation pipeline.
          const sourceContentChanged = normalizeSpace(priorDescriptionText) !== normalizeSpace(fullDesc);
          if ((!wasFullyLocalized || sourceContentChanged) && (sourceLang !== 'it' || !String(job.descriptionByLocale?.it || '').trim())) {
            job.needsRetranslation = true;
          }
          changed = true;
        }
      }

      if (!validation.ok) {
        for (const w of validation.warnings) {
          console.warn(`  ⚠️ ${(job.title || '').substring(0, 40)} — ${w}`);
        }
      }
    }

    return changed;
  }

  // Fetch + repair one job. Quarantines jobs that resolve no real description.
  async function processOne(job) {
    if (reuseUrls.has(job.url)) {
      // The stored record was built from this vacancy's detail page at the
      // revision the listing still reports (see coop-detail-reuse.mjs): it
      // already is the repaired record. It was seen live in this run's listing.
      if (meetsSourceBodyFloor(coopStoredBody(job.description))) sourceBackedUrls.add(job.url);
      job.crawledAt = nowIso;
      // The record was not rebuilt, so the merge that ran before this pass had
      // no fresh job to hold its published routes against the locale hardener:
      // put back the route identity the previous run published.
      restoreStoredRouteIdentity(job, previousByUrl.get(job.url));
      reusedCount += 1;
      return;
    }
    const cachedDetail = pageCache.get(job.url)?.parsed || null;
    if (!cachedDetail && listedUrls && !listedUrls.has(job.url)) {
      // Not in this run's listing and not read: the same verdict a failed read gives.
      if (coopDetailNeedsQuarantine(job, null, null)) quarantineUrls.add(job.url);
      absentCount += 1;
      return;
    }
    // A page read earlier in this run is parsed as is; a read that failed is
    // requested again, as before.
    const detail = cachedDetail || await fetchCoopDetailResilient(job.url);
    const jsonLd = detail?.jsonLd || null;
    if (coopDetailNeedsQuarantine(job, jsonLd, detail?.page || null)) quarantineUrls.add(job.url);
    if (!jsonLd) return;
    if (meetsSourceBodyFloor(coopDetailSourceBody(jsonLd, detail?.page || null))) {
      sourceBackedUrls.add(job.url);
      // Stamp only a record whose detail page just cleared the body gate: a
      // failed read leaves the old stamp, which no longer matches, and the
      // next run reads the page again.
      const revision = revisionByUrl[job.url];
      if (revision) {
        job[COOP_REVISION_FIELD] = buildCoopRevisionStamp(revision, { codeRevision, fetchedAt: nowIso });
        stamped += 1;
      }
    }
    if (repairJobFromJsonLd(job, jsonLd, detail.page)) repaired += 1;
  }

  // Bounded-concurrency pool over the Coop jobs. A shared index cursor feeds
  // `concurrency` workers; each pulls the next job until the queue drains.
  let cursor = 0;
  const startMs = Date.now();
  async function worker() {
    while (cursor < coopJobs.length) {
      const job = coopJobs[cursor];
      cursor += 1;
      await processOne(job);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, coopJobs.length) }, worker));
  console.log(`  ⏱️  Detail JSON-LD fetch: ${coopJobs.length - reusedCount} of ${coopJobs.length} jobs in ${((Date.now() - startMs) / 1000).toFixed(0)}s (concurrency=${concurrency}; ${reusedCount} reused, ${absentCount} absent from the listing, ${pageCache.size} pages already read this run)`);

  // Quarantine: drop Coop jobs for which no real source description could be
  // fetched (after retries) and whose own description is too thin — publishing a
  // boilerplate-padded thin page violates the <50-word / boilerplate-guard
  // contract. Better to ship fewer, well-described jobs than to fail the whole
  // crawler (fail-per-record, not fail-the-batch).
  let dropped = 0;
  if (quarantineUrls.size > 0) {
    const kept = allJobs.filter((j) => !(isCoopJob(j) && quarantineUrls.has(j.url)));
    dropped = allJobs.length - kept.length;
    allJobs.length = 0;
    allJobs.push(...kept);
  }

  let reconciled = 0;
  for (const job of allJobs) {
    if (!isCoopJob(job)) continue;
    if (applyCoopLocationCantonPreference(job)) reconciled += 1;
  }

  // The same source-backed ad published under several UUIDs is one vacancy
  // for the reader: keep the earliest-seen record. The explicit source URL
  // set permits the no-address case only after a detail page cleared the
  // source-body gate; listing fallbacks remain conservative.
  const routeHistoryOverflow = [];
  const { collapsed } = collapseRepublishedCoopVacancies(allJobs.filter(isCoopJob), {
    allowIdenticalSourcePostingsWithoutAddress: true,
    sourceBackedUrls,
    onRouteHistoryOverflow: (overflowJobs) => routeHistoryOverflow.push(...overflowJobs),
  });
  if (collapsed.length > 0) {
    const collapsedUrls = new Set(collapsed.map(({ url }) => url));
    const kept = allJobs.filter((j) => !(isCoopJob(j) && collapsedUrls.has(j.url)));
    allJobs.length = 0;
    allJobs.push(...kept);
    for (const { url, keptUrl } of collapsed) console.log(`  ↪️ Republished Coop vacancy ${url} collapsed into ${keptUrl}`);
  }
  if (routeHistoryOverflow.length > 0) {
    const archived = archiveRemovedJobsToSlice(routeHistoryOverflow, COOP_KEY, { activeJobs: allJobs });
    console.warn(
      `  📦 Coop repost history exceeded the active route cap; preserved ${routeHistoryOverflow.length} `
        + `removed source record(s) in the expired-route archive (${archived} new archive row(s)).`,
    );
  }

  if (repaired > 0 || dropped > 0 || reconciled > 0 || collapsed.length > 0 || stamped > 0 || reusedCount > 0) {
    writeJsonAtomic(DATA_JOBS, allJobs);
    writeJsonAtomic(PUBLIC_JOBS, allJobs);
    console.log(`  ✅ Repaired ${repaired}/${coopJobs.length} Coop jobs`
      + (dropped ? ` · quarantined ${dropped} without a real source description` : '')
      + (reconciled ? ` · aligned ${reconciled} location/canton stamps` : '')
      + (collapsed.length ? ` · collapsed ${collapsed.length} republished duplicate(s)` : ''));
  } else {
    console.log(`  ✅ All ${coopJobs.length} Coop jobs passed validation`);
  }
}

// ──────────────────────────────────────────────────────────────
// Stats & validation
// ──────────────────────────────────────────────────────────────

function logCoopJobStats(beforeSnapshot = new Map()) {
  if (!fs.existsSync(DATA_JOBS)) {
    console.log('ℹ️ jobs.json non trovato — nessuna statistica disponibile.');
    return { total: 0, crawlDiff: { newJobs: [], updatedJobs: [], removedJobs: [], unchangedCount: 0, unchangedJobs: [] } };
  }
  const raw = readJsonFile(DATA_JOBS);
  const allJobs = Array.isArray(raw) ? raw : [];
  const coopJobs = allJobs.filter(isCoopJob);
  const unrecognizedDivisions = findUnrecognizedCoopDivisions(allJobs);
  if (unrecognizedDivisions.length > 0) {
    console.warn(
      `⚠️ ${unrecognizedDivisions.length} Coop-scoped job(s) have a company name not in COOP_DIVISION_COMPANY_NAMES ` +
      `(excluded from Coop stats/postprocessing/slice) — verify the allowlist: ${unrecognizedDivisions.join(', ')}`
    );
  }

  // CH-wide canton distribution (2-letter code → count).
  const byCanton = {};
  for (const job of coopJobs) {
    const code = String(job?.canton || '').toUpperCase() || '??';
    byCanton[code] = (byCanton[code] || 0) + 1;
  }
  const sortedCantons = Object.entries(byCanton).sort((a, b) => b[1] - a[1]);

  console.log(`\n📊 === Coop Job Stats (CH-wide) ===`);
  console.log(`  🛒 Job totali trovati (Coop): ${coopJobs.length}`);
  console.log(`  🇨🇭 Cantoni coperti (${sortedCantons.length}): ${sortedCantons.map(([c, n]) => `${c}=${n}`).join(', ')}`);
  console.log('');

  // Crawl change summary (new/updated/removed)
  const afterSnapshot = snapshotJobSlugs(coopJobs);
  const crawlDiff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(crawlDiff, 'Coop');
  writeCrawlChangeSummaryToGH(crawlDiff, 'Coop');

  return { total: coopJobs.length, coopJobs, crawlDiff };
}

function validateCoopLocaleCoverage() {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_COOP_STRICT',
    label: 'Coop',
    dataJobsPath: DATA_JOBS,
    isTargetJob: isCoopJob,
    detectSourceLang: (text) => detectLang(text),
    deriveSlug: deriveLocalizedSlug,
    isTrustedDomain: isTrustedCoopDomain,
    untrustedDomainReason: 'untrusted_domain_for_coop_job',
    noJobsMessage: 'Nessun job Coop trovato dopo il crawl — niente da validare.',
    maxToleratedMissingDescriptions: 12,
  });
}

// ──────────────────────────────────────────────────────────────
// Main
// ──────────────────────────────────────────────────────────────

async function main() {
  setCrawlerStartTime(); // reset wall-clock baseline at actual crawler start
  const summaryCounts = { discovered: null, parsed: null, lastFetchOutcome: null, abortKind: null };
  registerCrawlerSummaryGuard(COOP_KEY, 'Coop', summaryCounts);
  console.log('   Platform: Prospective.ch JobBooster (Career Center 1000103)');
  console.log('   Scope: CH-wide (all 26 cantons, strict Coop division scope)');
  console.log('   Categories: Offerte di lavoro + Posti di apprendistato + Tirocini di prova');
  console.log('');

  // Step 1: Fetch job detail URLs from the Prospective.ch JSON API
  const discovery = await fetchCoopJobDetailUrls();
  summaryCounts.discovered = discovery.fetched;
  summaryCounts.parsed = discovery.urls.length;
  summaryCounts.lastFetchOutcome = discovery.urls.length > 0 ? 'ok' : null;
  assertCompleteCoopDiscovery(discovery);
  const detailUrls = discovery.urls;
  if (detailUrls.length === 0) {
    summaryCounts.abortKind = 'no-jobs-parsed';
    console.warn('⚠️ La sorgente Coop è stata letta ma non ha prodotto URL di dettaglio; preservo la slice pubblicata e lascio una diagnosi esplicita.');
    return;
  }

  // Snapshot company jobs before crawl for diff summary. The same read is the
  // previous run's slice that the detail-reuse plan below compares against.
  const previousCoopJobs = readExistingCrawlerJobs(COOP_KEY, DATA_JOBS).filter(isCoopJob);
  const _beforeSnapshot = snapshotJobSlugs(previousCoopJobs);

  // Step 2: Decide which detail pages must be read. A vacancy whose listing
  // revision, record and code are unchanged keeps its stored record; only new,
  // changed, incomplete or due-for-rotation vacancies are requested.
  const refreshDaysEnv = process.env.JOBS_COOP_DETAIL_REFRESH_DAYS;
  // CRAWLER_DETAIL_REUSE=0 turns the reuse off for every crawler that has it.
  const refreshDays = process.env.CRAWLER_DETAIL_REUSE === '0'
    ? 0
    : refreshDaysEnv === undefined || refreshDaysEnv === ''
      ? COOP_DEFAULT_REFRESH_DAYS
      : Number(refreshDaysEnv);
  const codeRevision = coopCodeRevision(COOP_CODE_REVISION_FILES);
  const nowIso = new Date().toISOString();
  const plan = planCoopDetailFetches({
    urls: detailUrls,
    revisionByUrl: discovery.revisionByUrl,
    previousJobs: previousCoopJobs,
    codeRevision,
    storedBody: coopStoredBody,
    nowMs: Date.parse(nowIso),
    refreshDays: Number.isFinite(refreshDays) ? refreshDays : COOP_DEFAULT_REFRESH_DAYS,
  });
  console.log(
    `♻️  Coop detail reuse: ${plan.reuseUrls.size} reused, ${plan.fetchReasons.size} to read `
    + `(${Object.entries(plan.counts).filter(([key]) => key !== 'reused').map(([key, n]) => `${key}=${n}`).join(', ') || 'none'}; `
    + `refresh window ${refreshDays}d, code ${codeRevision})`,
  );

  // Step 2b: Update the adapter with the discovered URLs as explicit detail
  // seeds; the reused ones stay in the authoritative snapshot but are not read.
  ensureAdapterSeedUrls(detailUrls, discovery.seedMetaByUrl, undefined, [...plan.reuseUrls]);

  // Step 2c: Read the pages that must be read once, with bounded concurrency.
  // The shared crawler and the post-process below both parse these pages, so
  // each vacancy is requested at most once (it used to be twice).
  const pageCache = await prefetchCoopDetailPages([...plan.fetchReasons.keys()], {
    concurrency: Math.min(12, Math.max(1, Number(process.env.JOBS_COOP_DETAIL_CONCURRENCY) || 8)),
    timeoutMs: Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 12000,
  });
  console.log(`📥 Coop detail pages read: ${pageCache.size}/${plan.fetchReasons.size}`);

  // Step 3: Run the base crawler which parses each SSR detail page
  // and parses the JSON-LD JobPosting structured data
  await runBaseCrawler(pageCache);
  // The shared crawler has parsed every page: keep the parsed JSON-LD and page
  // facts for the post-process, drop the raw HTML (about 60 KB a page, which on
  // a run that reads every vacancy is hundreds of MB held through the heaviest
  // phase of the run).
  for (const entry of pageCache.values()) entry.html = '';

  // Step 3b: Post-process — validate titles and descriptions against JSON-LD
  await postProcessCoopJobs({
    pageCache,
    reuseUrls: plan.reuseUrls,
    listedUrls: new Set(detailUrls),
    revisionByUrl: discovery.revisionByUrl,
    codeRevision,
    nowIso,
    previousJobs: previousCoopJobs,
  });

  // Step 4: Log stats and validate
  const stats = logCoopJobStats(_beforeSnapshot);
  {
    const age = summarizeStampAge(stats.coopJobs || [], {
      nowMs: Date.parse(nowIso),
      refreshDays: Number.isFinite(refreshDays) ? refreshDays : COOP_DEFAULT_REFRESH_DAYS,
    });
    console.log(
      `♻️  Coop detail reuse result: ${plan.reuseUrls.size} reused, ${pageCache.size} read; `
      + `stamped records ${age.stamped}, older than the ${refreshDays}d window ${age.olderThanWindow}, oldest ${age.oldestDays}d`,
    );
  }
  const crawlDiff = stats.crawlDiff;
  if (stats.total === 0) {
    summaryCounts.abortKind = 'no-jobs-parsed';
    console.warn('⚠️ La discovery Coop era non vuota, ma il crawl non ha prodotto job pubblicabili; preservo la slice pubblicata.');
    return;
  }

  validateCoopLocaleCoverage();

  // Step 4b: Quality guards — min description length only.
  // No company-name allowlist: every job here already passed isCoopJob (host
  // coopjobs.ch / jobs.coop.ch), so Coop-group membership is proven by the
  // trusted domain. An allowlist adds no anti-hallucination value there and
  // only produces false negatives — it would silently drop legitimate
  // Coop-group brands whose company name isn't "Coop" (Bell, Halba, Coop
  // Vitality, …). The title-overlap guard already runs in-line (≥0.6).
  if (process.env.SKIP_QUALITY_GUARDS !== '1') {
    const raw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
    const allJobs = Array.isArray(raw) ? raw : [];
    const coopSubset = allJobs.filter(isCoopJob);
    const report = runQualityGuards(coopSubset, {
      minDescription: 250,
      logger: (msg) => console.warn(msg),
    });
    if (report.rejected > 0) {
      const keptIds = new Set(coopSubset.map((j) => j.id || j.url));
      const filtered = allJobs.filter((j) => !isCoopJob(j) || keptIds.has(j.id || j.url));
      writeJsonAtomic(DATA_JOBS, filtered);
      console.log(
        `  🧹 Coop quality guards: rejected ${report.rejected} job(s) — ${JSON.stringify(report.reasons)}`,
      );
    }
  }

  // Step 5: Write per-crawler slice and assemble global dataset
  if (stats.coopJobs && stats.coopJobs.length > 0) {
    // Collapse on the exact records the writer persists: the post-process pass
    // above runs before the writer resolves addresses and normalizes bodies, so
    // it cannot see a repost that only matches after that (#20424).
    const finalCollapse = createRepublishedCollapseForSliceWrite('Coop', {
      onRouteHistoryOverflow: (overflowJobs, activeJobs) => {
        archiveRemovedJobsToSlice(overflowJobs, COOP_KEY, { activeJobs });
      },
    });
    writeJobsCrawlerSlice(COOP_KEY, stats.coopJobs, { collapseRepublishedJobs: finalCollapse });
    const publishedTotal = stats.coopJobs.length - finalCollapse.collapsedCount;

    const durationMs = getCrawlerElapsedMs();
    const diff = stats.crawlDiff || { newJobs: [], updatedJobs: [], removedJobs: [], unchangedJobs: [], unchangedCount: 0 };
    const summaryEntry = {
      key: COOP_KEY,
      label: 'Coop',
      generatedAt: new Date().toISOString(),
      total: publishedTotal,
      discovered: summaryCounts.discovered,
      parsed: summaryCounts.parsed,
      written: publishedTotal,
      lastFetchOutcome: 'ok',
      newCount: crawlDiff.newJobs.length,
      updatedCount: crawlDiff.updatedJobs.length,
      removedCount: crawlDiff.removedJobs.length,
      unchangedCount: crawlDiff.unchangedCount,
      durationMs,
      avgDurationMs: durationMs,
      durationHistory: [durationMs],
      newJobs: crawlDiff.newJobs.slice(0, 30),
      updatedJobs: crawlDiff.updatedJobs.slice(0, 30),
      removedJobs: crawlDiff.removedJobs.slice(0, 30),
      unchangedJobs: (crawlDiff.unchangedJobs || []).slice(0, 30),
    };
    writeSummaryCrawlerSlice(summaryEntry);
    await assembleJobsDataset();
  }
}

// Only run main() when invoked as a script, not when imported by tests.
if (isInvokedDirectly(import.meta.url)) {
  main().catch((err) => exitCrawlerOnError(err, 'Coop'));
}
