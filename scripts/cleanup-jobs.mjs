#!/usr/bin/env node
/**
 * Job Board Housekeeping
 *
 * Removes job listings that are no longer available.
 *
 * - Source of truth: data/jobs.json + public/data/jobs.json (kept in sync)
 * - Uses shared URL validator (scripts/lib/validate-job-url.mjs)
 * - Deletes only on strong signals (404/410, explicit "no longer available" phrases,
 *   career-portal-specific closure signals, redirect to generic listing page)
 * - Fail-open: network/auth/rate-limit errors never trigger deletions
 * This script is a crawler-contract source input; changes trigger reattestation.
 */

import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import {
  validateJobUrls,
  isFreshProtected,
  DEFAULT_CONCURRENCY,
  DEFAULT_TIMEOUT_MS,
} from './lib/validate-job-url.mjs';
import { hardenJobLocaleFields, repairPlaceholderArtifactsInPlace, stableSlugHash } from './lib/dedicated-crawler-common.mjs';
import { classifyRetranslationInParallel } from './lib/retranslation-classify-pool.mjs';
import { writeJsonAtomic as writeJson } from './lib/atomic-write-json.mjs';
import { resolveJobDiffKey } from './lib/job-match-key.mjs';
import { sliceSlugFieldsChanged } from './lib/slice-slug-fields-changed.mjs';
import { truncateSlugAtWordBoundary } from './lib/slug-truncate.mjs';
import { compareExpiredAt } from './lib/compare-expired-at.mjs';
import { decontaminateJobs } from './decontaminate-prev-slugs.mjs';
import { intFromEnv } from './lib/int-from-env.mjs';
import {
  archiveRemovedJobsToSlice,
  collapseDuplicateRouteEntries,
  medimeoRetirementArchiveInput,
  carryReplacedExpiredEntry,
  normalizeExpiredEntryTitles,
  normalizeExpiredAtEntries,
} from './lib/expired-jobs-archive.mjs';
import {
  explicitExpiredRouteOwnersFor,
  preserveActiveRouteOwnersInExpiredEntry,
} from './lib/published-slug-stability.mjs';
import { isSliceFile, listSliceFilePaths } from './lib/crawler-slice-files.mjs';
import { readExpiredSliceShards, writeExpiredSliceRows } from './lib/expired-slice-store.mjs';

/**
 * The decision model's closing hint for the URL check, only when DECISION_USE_CRAWLER is shadow|on (the switch
 * is read here, not in validate-job-url.mjs, which also serves the e-mail jobs). The hint never changes a
 * verdict: `valid` stays what the rules say and the suspicion travels apart (scripts/lib/job-classifier.mjs).
 */
async function modelClosedHint() {
  if (!['shadow', 'on'].includes(String(process.env.DECISION_USE_CRAWLER || '').trim().toLowerCase())) return undefined;
  try {
    return (await import('./lib/job-classifier.mjs')).closedHint({ crawler: 'cleanup-jobs' });
  } catch {
    return undefined;
  }
}
import { buildStableJobIdentity } from './lib/job-identity.mjs';
import { deduplicateJobsBySlug } from './lib/job-slug-dedup.mjs';
import { runLocaleSlugRouteClaims } from './lib/locale-slug-route-claims.mjs';
import { isHeldFromPublication, isWorkplaceVerificationHeld } from './lib/translation-publication-hold.mjs';
import { dropHousekeepingDuplicatePostings } from './lib/housekeeping-duplicate-postings.mjs';
import {
  clearCrossCrawlerDedupProofFile,
  writeCrossCrawlerDedupProofFile,
  writeHousekeepingProofFile,
} from './lib/crawler-slice-integrity.mjs';
import { reportBlockingLocaleSlots } from './lib/job-locale-slot-prep-report.mjs';
import { MIN_REPAIRED_DESCRIPTION_CHARS, repairShortDescriptions } from './lib/job-locale-slot-repair.mjs';
import { readJsonFile } from './lib/read-large-json.mjs';
import { readJsonArrayFile } from './lib/streaming-json-array.mjs';
import { luganoCompetitionDeadline } from './lib/citta-di-lugano-competition-source.mjs';
import { jobLastObservedAtMs, timestampMs } from './lib/job-observation-heartbeat.mjs';
import { filterRetiredJobPostings } from './lib/retired-job-postings.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DATA_JOBS_PATH = path.resolve(__dirname, '..', 'data', 'jobs.json');
const PUBLIC_JOBS_PATH = path.resolve(__dirname, '..', 'public', 'data', 'jobs.json');
const PUBLIC_EXPIRED_JOBS_PATH = process.env.JOBS_PUBLIC_EXPIRED_JOBS_PATH
  ? path.resolve(process.env.JOBS_PUBLIC_EXPIRED_JOBS_PATH)
  : path.resolve(__dirname, '..', 'public', 'data', 'expired-jobs.json');
const META_PATH = path.resolve(__dirname, '..', 'data', 'jobs-meta.json');
const EXPIRED_JOBS_PATH = process.env.JOBS_EXPIRED_JOBS_PATH
  ? path.resolve(process.env.JOBS_EXPIRED_JOBS_PATH)
  : path.resolve(__dirname, '..', 'data', 'expired-jobs.json');
const EXPIRED_SLICES_DIR = process.env.JOBS_EXPIRED_SLICES_DIR
  ? path.resolve(process.env.JOBS_EXPIRED_SLICES_DIR)
  : path.resolve(__dirname, '..', 'data', 'jobs', 'expired', 'by-crawler');
const ACTIVE_SLICES_DIR = path.resolve(__dirname, '..', 'data', 'jobs', 'by-crawler');
const REPO_ROOT = path.resolve(__dirname, '..');
// Memory of which job holds each translated route (see lib/locale-slug-route-claims.mjs).
const LOCALE_SLUG_ROUTE_OWNERS_PATH = process.env.JOBS_LOCALE_SLUG_ROUTE_OWNERS_PATH
  ? path.resolve(process.env.JOBS_LOCALE_SLUG_ROUTE_OWNERS_PATH)
  : undefined;

const MAX_CONCURRENCY = Math.max(1, Math.min(20, intFromEnv('JOBS_HOUSEKEEPING_CONCURRENCY', DEFAULT_CONCURRENCY)));
const TIMEOUT_MS = Math.max(2000, Math.min(15000, intFromEnv('JOBS_HOUSEKEEPING_TIMEOUT_MS', DEFAULT_TIMEOUT_MS)));
const HOUSEKEEPING_SCOPE = String(process.env.JOBS_HOUSEKEEPING_SCOPE || '').trim();

/** Slice-only mode: operate on a single per-crawler slice file instead of the
 *  monolithic data/jobs.json. Set JOBS_SLICE_FILE to the slice path, e.g.
 *  data/jobs/by-crawler/coop-ticino.json. Assembly into data/jobs.json happens
 *  in the deploy pipeline instead of per-crawler. */
const SLICE_FILE = String(process.env.JOBS_SLICE_FILE || '').trim();

const EXPLICIT_SKIP_URL_VALIDATION = String(process.env.JOBS_SKIP_URL_VALIDATION || '0') === '1';
// A grouped crawler has just handed this slice to housekeeping after its
// source-specific snapshot and anti-shrink checks. The generic URL probe is a
// separate housekeeping lane: on ATS portals it can mistake a detail-page
// tombstone/redirect for a closed listing and erase a complete source snapshot
// before the grouped commit. Keep age pruning, decontamination and slug dedup
// here; URL validation remains active for unscoped housekeeping and explicit
// callers that do not provide this grouped slice contract.
const GROUPED_SLICE_MODE = Boolean(SLICE_FILE && HOUSEKEEPING_SCOPE);
const SKIP_URL_VALIDATION = EXPLICIT_SKIP_URL_VALIDATION || GROUPED_SLICE_MODE;
const URL_VALIDATION_SKIP_REASON = EXPLICIT_SKIP_URL_VALIDATION
  ? 'JOBS_SKIP_URL_VALIDATION=1'
  : 'grouped crawler slice (source snapshot already accepted)';

/** Maximum age in days before a job is considered stale regardless of URL status.
 *  Override via JOBS_STALE_DAYS env var. Default: 60 days. */
const STALE_DAYS = Math.max(7, Math.min(180, intFromEnv('JOBS_STALE_DAYS', 60)));
const STALE_MS = STALE_DAYS * 24 * 60 * 60 * 1000;
let localeReportJobs = null;

/**
 * Age-based pruning decision shared by slice and dataset mode.
 *
 * A record is aged by its LAST OBSERVATION, not only by `crawledAt`: a record
 * that never received a heartbeat used to be skipped forever (`ts > 0`), so a
 * vacancy closed at the source stayed active on the site (1.544 such slice
 * records on 2026-11-10). `jobLastObservedAtMs` falls back to `firstSeenAt`
 * and, for a row its crawler still lists as active, to the time its slice was
 * last written; the same STALE_DAYS window applies. Pruned records follow the
 * existing archive path (expired soft-landing), never a bare deletion.
 *
 * @returns {{ stale: boolean, lastObservedMs: number|null, fallback: boolean }}
 */
function ageVerdict(job, nowMs, { sliceObservedAtMs = null } = {}) {
  const lastObservedMs = jobLastObservedAtMs(job, { sliceObservedAtMs });
  const fallback = timestampMs(job?.crawledAt) === null;
  return {
    stale: lastObservedMs !== null && nowMs - lastObservedMs > STALE_MS,
    lastObservedMs,
    fallback,
  };
}

function hasClosedLuganoCompetition(job, swissDate) {
  const deadline = luganoCompetitionDeadline(job);
  return Boolean(deadline && deadline < swissDate);
}

function logHeartbeatlessAge(counts) {
  if (counts.aged === 0 && counts.unknown === 0 && counts.pruned === 0) return;
  console.log(
    `🫀 Records without crawledAt: ${counts.aged} aged by last observation `
    + `(${counts.pruned} past ${STALE_DAYS} days), ${counts.unknown} with no known observation (kept).`,
  );
}

function readJson(filePath) {
  return readJsonFile(filePath);
}

/**
 * Write the dataset once and copy the bytes to its public twin. Serializing
 * 34k records takes seconds per pass and both files hold the same text. The
 * copy lands through temp + rename, like every other write of this file.
 */
function writeDataset(jobs) {
  writeJson(DATA_JOBS_PATH, jobs);
  const tmp = `${PUBLIC_JOBS_PATH}.${process.pid}.copy.tmp`;
  try {
    fs.copyFileSync(DATA_JOBS_PATH, tmp);
    fs.renameSync(tmp, PUBLIC_JOBS_PATH);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

function dedupProofJob(job) {
  return {
    id: job?.id ?? null,
    url: String(job?.url ?? '').trim(),
    title: job?.title ?? '',
    company: job?.company ?? '',
    location: job?.location ?? '',
    slug: String(job?.slug ?? '').trim(),
  };
}

function dedupProofSourceKeys(job) {
  const keys = new Set();
  const url = String(job?.url ?? '').trim();
  if (url) keys.add(`url:${url}`);
  const stableIdentity = buildStableJobIdentity(job);
  if (stableIdentity) keys.add(`identity:${stableIdentity}`);
  const id = String(job?.id ?? '').trim().toLowerCase();
  if (id) keys.add(`id:${id}`);
  const slug = String(job?.slug ?? '').trim().toLowerCase();
  if (slug) keys.add(`slug:${slug}`);
  return keys;
}

/**
 * Index the exact records still present in the active slices.
 *
 * Assembly intentionally normalizes records before cleanup-jobs sees them
 * (absolute URLs, titles, companies, locations and generated IDs). The later
 * slice-pruning phase needs evidence for the pre-assembly record, so a proof
 * entry carries every raw source snapshot sharing the loser identity.
 */
function buildDedupProofSourceIndex() {
  const index = new Map();
  for (const slicePath of listSliceFilePaths(ACTIVE_SLICES_DIR)) {
    let slice;
    try {
      slice = JSON.parse(fs.readFileSync(slicePath, 'utf8'));
    } catch {
      continue;
    }
    if (!Array.isArray(slice?.jobs)) continue;
    for (const sourceJob of slice.jobs) {
      const snapshot = dedupProofJob(sourceJob);
      for (const key of dedupProofSourceKeys(sourceJob)) {
        const entries = index.get(key) || [];
        const duplicate = entries.some((entry) => JSON.stringify(entry) === JSON.stringify(snapshot));
        if (!duplicate) entries.push(snapshot);
        index.set(key, entries);
      }
    }
  }
  return index;
}

function dedupProofSourceJobs(index, job) {
  if (!index) return [];
  const keys = [...dedupProofSourceKeys(job)];
  const directKeys = keys.filter((key) => !key.startsWith('identity:'));
  const collect = (lookupKeys) => {
    const candidates = [];
    const seen = new Set();
    for (const key of lookupKeys) {
      for (const sourceJob of index.get(key) || []) {
        const serialized = JSON.stringify(sourceJob);
        if (seen.has(serialized)) continue;
        seen.add(serialized);
        candidates.push(sourceJob);
      }
    }
    return candidates;
  };

  // Prefer the least ambiguous source key. In particular, identityUrlKey
  // strips fragments by design, while some vendors use the fragment for the
  // per-posting identity; falling back to it too early would copy unrelated
  // records into every proof entry for that vendor.
  for (const key of directKeys) {
    const direct = collect([key]);
    if (direct.length > 0) return direct;
  }

  return collect(keys);
}

function normalizeScopeValue(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function compactScopeValue(value) {
  return normalizeScopeValue(value).replace(/-/g, '');
}

function buildJobScopeTokens(job) {
  const tokens = new Set();
  const add = (value) => {
    const normalized = normalizeScopeValue(value);
    if (!normalized) return;
    tokens.add(normalized);
    const compact = compactScopeValue(value);
    if (compact) tokens.add(compact);
  };

  add(job?.companyKey);
  add(job?.company);
  add(job?.companyHost);
  try {
    if (job?.url) add(new URL(String(job.url)).hostname);
  } catch {
    // ignore invalid URL
  }
  return tokens;
}

function jobMatchesHousekeepingScope(job, scopeRaw) {
  const scope = normalizeScopeValue(scopeRaw);
  const compactScope = compactScopeValue(scopeRaw);
  if (!scope) return true;

  const jobTokens = buildJobScopeTokens(job);
  return jobTokens.has(scope) || jobTokens.has(compactScope);
}

/** Maximum number of expired jobs to keep in the archive. Older entries are
 *  evicted when the cap is exceeded. */
const EXPIRED_JOBS_CAP = 5000;

/**
 * Build an expired-job archive entry from a job object.
 */
function buildExpiredEntry(job) {
  const routeOwnerEvidence = explicitExpiredRouteOwnersFor(job);
  if (routeOwnerEvidence.invalid.length > 0) {
    const error = new Error('cleanup-jobs: malformed route-owner evidence cannot be archived');
    error.code = 'UNRESOLVED_ROUTE_OWNERSHIP';
    throw error;
  }
  const sourceIdentity = job?.sourceIdentity || (job?.url ? buildStableJobIdentity(job) : '');
  const entry = {
    id: job?.id || job?.externalId || job?.jobId || undefined,
    slug: job.slug,
    title: job.title || '',
    titleByLocale: { ...(job.titleByLocale || {}) },
    company: job.company || '',
    companyKey: job.companyKey || '',
    location: job.location || '',
    canton: job.canton || undefined,
    addressLocality: job.addressLocality || '',
    descriptionByLocale: job.descriptionByLocale || {},
    slugByLocale: job.slugByLocale || {},
    sector: job.sector || '',
    expiredAt: new Date().toISOString(),
    // Preserve old slug aliases so the build plugin can generate enriched
    // soft-landing pages for URLs that were renamed before expiry.
    previousSlugs: Array.isArray(job.previousSlugs) && job.previousSlugs.length > 0
      ? [...job.previousSlugs]
      : undefined,
    // Locale-aware slug history so expired soft-landing pages are generated
    // under the correct locale prefix (e.g. /fr/trouver-emploi-tessin/old-slug).
    previousSlugsByLocale: job.previousSlugsByLocale && typeof job.previousSlugsByLocale === 'object'
        && Object.keys(job.previousSlugsByLocale).length > 0
      ? JSON.parse(JSON.stringify(job.previousSlugsByLocale))
      : undefined,
    previousSlugCantonByLocale: job.previousSlugCantonByLocale && typeof job.previousSlugCantonByLocale === 'object'
        && Object.keys(job.previousSlugCantonByLocale).length > 0
      ? JSON.parse(JSON.stringify(job.previousSlugCantonByLocale))
      : undefined,
    routeOwners: routeOwnerEvidence.owners.length > 0
      ? JSON.parse(JSON.stringify(routeOwnerEvidence.owners))
      : undefined,
    // FRO-343: preserve address + salary data for rich soft-landing pages
    postalCode: job.postalCode || '',
    streetAddress: job.streetAddress || '',
    salaryMin: job.salaryMin || null,
    salaryMax: job.salaryMax || null,
    salaryCurrency: job.salaryCurrency || 'CHF',
    salaryPeriod: job.salaryPeriod || 'YEAR',
    // Marker so dedup-archived losers are distinguishable from URL-validation
    // and age-based expirations. Preserves SEO continuity without losing the
    // signal that this job was a within-slice slug-collision loser.
    dedupArchive: job.dedupArchive === true ? true : undefined,
    sourceIdentityHistory:
      Array.isArray(job.sourceIdentityHistory) && job.sourceIdentityHistory.length > 0
        ? JSON.parse(JSON.stringify(job.sourceIdentityHistory))
        : undefined,
  };
  normalizeExpiredEntryTitles(entry);
  preserveActiveRouteOwnersInExpiredEntry(entry, job);
  // Clean up empty fields
  if (!entry.postalCode) delete entry.postalCode;
  if (!entry.streetAddress) delete entry.streetAddress;
  if (!entry.salaryMin) delete entry.salaryMin;
  if (!entry.salaryMax) delete entry.salaryMax;
  if (!entry.canton) delete entry.canton;
  if (!entry.id) delete entry.id;
  if (entry.dedupArchive !== true) delete entry.dedupArchive;
  if (!entry.routeOwners) delete entry.routeOwners;
  if (sourceIdentity) entry.sourceIdentity = sourceIdentity;
  if (job.firstSeenAt) entry.firstSeenAt = job.firstSeenAt;
  if (!entry.sourceIdentityHistory) delete entry.sourceIdentityHistory;
  return entry;
}

/**
 * Recency timestamp for slug-dedup tiebreaking. Prefers `datePosted` (when
 * the employer actually published the listing — the freshness signal that
 * matters to job seekers) and falls back to `crawledAt` (when our crawler
 * last saw it) when datePosted is absent. Returns 0 for jobs with neither
 * — those tie-break by lexicographic id at the call site.
 *
 * Why two fields: most crawlers populate datePosted from the employer's
 * structured data (JobPosting.datePosted) but a handful only have
 * crawledAt. Sticking to a single field would silently demote those
 * fallback jobs into being picked as losers regardless of recency.
 */
function jobRecencyTimestamp(job) {
  const dp = job?.datePosted ? new Date(job.datePosted).getTime() : 0;
  if (dp > 0 && !Number.isNaN(dp)) return dp;
  const ca = job?.crawledAt ? new Date(job.crawledAt).getTime() : 0;
  if (ca > 0 && !Number.isNaN(ca)) return ca;
  return 0;
}

/**
 * Disambiguate a within-slice slug-dedup loser so it can be archived to the
 * expired pipeline without colliding with the winning slug. The loser receives
 * a deterministic slug based on its fingerprint hash, and the original
 * (colliding) slug is preserved in previousSlugs[] so any indexed URL still
 * resolves to an enriched soft-landing page generated by jobsSeoPagesPlugin.
 *
 * Pure: returns a new job object, never mutates the input.
 */
function disambiguateDedupLoser(loser, collidingSlug) {
  const suffix = stableSlugHash(loser) || '';
  const originalSlug = String(collidingSlug || loser.slug || '').trim();
  const baseInput = originalSlug || `${loser?.title || ''}-${loser?.company || ''}-${loser?.location || ''}`;
  const baseSlug = baseInput
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  let disambiguated;
  if (suffix) {
    const baseMaxLen = Math.max(0, 90 - (suffix.length + 1));
    const trimmedBase = truncateSlugAtWordBoundary(baseSlug, baseMaxLen).replace(/-+$/, '');
    disambiguated = trimmedBase ? `${trimmedBase}-${suffix}` : suffix;
  } else {
    // Fallback for jobs without a stable fingerprint: use the loser id
    // (which is itself derived from a stable hash by the crawler infra).
    const idTail = String(loser?.id || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '')
      .slice(-6) || 'dedup';
    const baseMaxLen = Math.max(0, 90 - (idTail.length + 1));
    const trimmedBase = truncateSlugAtWordBoundary(baseSlug, baseMaxLen).replace(/-+$/, '');
    disambiguated = trimmedBase ? `${trimmedBase}-${idTail}` : idTail;
  }

  const previousSlugs = Array.isArray(loser.previousSlugs) ? [...loser.previousSlugs] : [];
  if (originalSlug && !previousSlugs.includes(originalSlug)) {
    previousSlugs.push(originalSlug);
  }

  const slugByLocale = (loser.slugByLocale && typeof loser.slugByLocale === 'object')
    ? Object.fromEntries(
        Object.entries(loser.slugByLocale).map(([locale, value]) => {
          if (value === originalSlug) return [locale, disambiguated];
          return [locale, value];
        }),
      )
    : {};

  return {
    ...loser,
    slug: disambiguated,
    slugByLocale,
    previousSlugs,
    dedupArchive: true,
  };
}

/**
 * Archive only records with matching source identity. Distinct jobs that
 * happen to share a route stay active and receive town-bearing Italian slugs.
 */
function deduplicateWithinSliceSlugs(jobs) {
  const deduped = deduplicateJobsBySlug(jobs, {
    preferCurrent: (current, previous) => {
      const currentTimestamp = jobRecencyTimestamp(current);
      const previousTimestamp = jobRecencyTimestamp(previous);
      return currentTimestamp > previousTimestamp
        || (currentTimestamp === previousTimestamp
          && String(current.id || current.url || '') < String(previous.id || previous.url || ''));
    },
  });
  return {
    ...deduped,
    archived: deduped.duplicates.map(({ loser, winner, slug }) => ({
      loser: disambiguateDedupLoser(loser, slug),
      winner,
      slug,
    })),
  };
}

/**
 * Archive removed jobs to data/expired-jobs.json (aggregated, used during deploy).
 *
 * Only jobs with a slug are archived (slugless jobs have no page to land on).
 * Existing entries are preserved; newer removals overwrite older ones for the
 * same slug.
 */
function archiveExpiredJobs(removedJobs, allJobsById) {
  let existing = [];
  try {
    existing = readJsonFile(EXPIRED_JOBS_PATH);
    if (!Array.isArray(existing)) existing = [];
  } catch { /* file missing or malformed — start fresh */ }
  const existingCount = existing.length;
  existing = filterRetiredJobPostings(existing);
  const retiredExistingCount = existingCount - existing.length;

  // Keyed by companyKey+slug, not bare slug — this archives across every
  // company in the assembled dataset, and two companies' jobs sharing a
  // computed slug would silently drop one company's expired-job record here
  // (same collision class fixed in scatter-jobs-to-slices.mjs /
  // reconcile-job-slugs.mjs for issue #3734).
  const archiveKey = (entry) => `${entry.companyKey || ''}::${entry.slug}`;
  const repaired = normalizeExpiredAtEntries(existing, { source: 'cleanup-jobs/aggregate' });
  const bySlug = new Map();
  for (const ej of existing) {
    if (ej.slug) bySlug.set(archiveKey(ej), ej);
  }

  let added = 0;
  for (const r of removedJobs) {
    const job = allJobsById.get(r.id);
    if (!job || !job.slug) continue;
    // Held out of publication for translation: never had a public URL, so no
    // expired soft-landing either (scripts/lib/translation-publication-hold.mjs).
    if (isHeldFromPublication(job)) continue;
    const entry = buildExpiredEntry(job);
    const key = archiveKey(job);
    if (!carryReplacedExpiredEntry(entry, bySlug.get(key), 'cleanup-jobs/aggregate')) continue;
    bySlug.set(key, entry);
    added++;
  }

  // Sort by expiredAt descending, cap at EXPIRED_JOBS_CAP.
  // `archiveKey` dedups on companyKey+slug, i.e. the CURRENT slug: two entries
  // whose histories overlap on a locale route still both survive it. Collapse
  // by route before capping so the aggregate never publishes a URL owned twice.
  const collapse = collapseDuplicateRouteEntries(
    [...bySlug.values()].sort((a, b) => compareExpiredAt(b.expiredAt, a.expiredAt)),
    { source: 'cleanup-jobs/aggregate' },
  );
  if (added === 0 && retiredExistingCount === 0 && existing.length === bySlug.size && repaired === 0
    && collapse.collapsed === 0 && collapse.repairedRoutes === 0) return 0;
  let archived = collapse.entries;
  if (archived.length > EXPIRED_JOBS_CAP) {
    archived = archived.slice(0, EXPIRED_JOBS_CAP);
  }

  writeJson(EXPIRED_JOBS_PATH, archived);
  writeJson(PUBLIC_EXPIRED_JOBS_PATH, archived);
  return added;
}

/**
 * Archive removed jobs to a per-crawler expired slice file.
 * Used in slice-only mode so each crawler persists its own expired jobs
 * independently. The aggregated expired-jobs.json is assembled at deploy time.
 */
function archiveExpiredJobsPerCrawler(removedJobs, allJobsById, crawlerKey) {
  if (!crawlerKey) return 0;

  fs.mkdirSync(EXPIRED_SLICES_DIR, { recursive: true });

  // The crawler's whole archive: monolith + `<key>.shard-NNN.json`
  // (scripts/lib/expired-slice-store.mjs). An unreadable file throws instead
  // of starting fresh, which would rewrite it with only this run's rows.
  const shards = readExpiredSliceShards(crawlerKey, { dir: EXPIRED_SLICES_DIR });
  const existing = shards.flatMap((shard) => shard.rows);

  const repaired = normalizeExpiredAtEntries(existing, { source: `cleanup-jobs/slice/${crawlerKey}` });
  const bySlug = new Map();
  for (const ej of existing) {
    if (ej.slug) bySlug.set(ej.slug, ej);
  }

  let added = 0;
  for (const r of removedJobs) {
    const job = allJobsById.get(r.id);
    if (!job || !job.slug) continue;
    // Same rule as the aggregate archive above: a held job was never public.
    if (isHeldFromPublication(job)) continue;
    const entry = buildExpiredEntry(job);
    const previous = bySlug.get(job.slug);
    if (!carryReplacedExpiredEntry(entry, previous, `cleanup-jobs/slice/${crawlerKey}`)) continue;
    bySlug.set(job.slug, entry);
    added++;
  }

  const collapse = collapseDuplicateRouteEntries(
    [...bySlug.values()].sort((a, b) => compareExpiredAt(b.expiredAt, a.expiredAt)),
    { source: 'cleanup-jobs/slice' },
  );
  if (added === 0 && existing.length === bySlug.size && repaired === 0
    && collapse.collapsed === 0 && collapse.repairedRoutes === 0) return 0;
  const archived = collapse.entries;
  // Shard placement + the 90 MB ceiling on every file.
  writeExpiredSliceRows(crawlerKey, archived, { dir: EXPIRED_SLICES_DIR, existing: shards });
  return added;
}

function updateMeta(totalJobs) {
  let meta;
  try {
    meta = readJson(META_PATH);
  } catch {
    meta = {};
  }

  const next = {
    ...meta,
    lastUpdated: new Date().toISOString(),
    totalJobs,
    sources: {
      ...(meta.sources || {}),
      // Current dataset is a curated import list; keep shape stable.
      arbeitSwiss: 0,
      ubs: 0,
      migros: 0,
      tutti: 0,
      remotive: 0,
      findwork: 0,
      curatedTicino: totalJobs,
    },
  };

  writeJson(META_PATH, next);
}

async function main() {
  // ── Slice-only mode: operate on a single per-crawler slice file ──────────
  if (SLICE_FILE) {
    const slicePath = path.resolve(SLICE_FILE);
    // The caller is a shell glob over `data/jobs/by-crawler/*.json`
    // (cleanup-stale-jobs.yml), and that directory also holds crawler scratch
    // companions that are NOT slices: `update-coop-jobs.mjs` used to park its
    // translation cache in `coop-ticino-locale-cache.json` (a bare array, still
    // tracked on main as `[]`), and a housekeeping run killed mid-write leaves a
    // `<key>.json.cleanup-tmp.json`. Without this guard the bare array fell
    // through `sliceJobs` below as if it were a job list: housekeeping pruned
    // the Coop cache down to `[]` on 2026-08-31, and the `crawlerKey` basename
    // fallback further down archived it into a phantom
    // `data/jobs/expired/by-crawler/coop-ticino-locale-cache.json`. Guarding here
    // rather than in the glob covers every caller of this script at once.
    if (!isSliceFile(path.basename(slicePath))) {
      console.log(`ℹ️  Not a crawler slice: ${SLICE_FILE} — skip housekeeping`);
      return;
    }
    if (!fs.existsSync(slicePath)) {
      console.log(`ℹ️  Slice file not found: ${SLICE_FILE} — skip housekeeping`);
      return;
    }
    console.log(`📦 Slice-only housekeeping: ${SLICE_FILE}`);
    const sliceRaw = fs.readFileSync(slicePath, 'utf8');
    const sliceData = JSON.parse(sliceRaw);
    const crawlerKey = sliceData?.crawlerKey || path.basename(slicePath, '.json');
    const sliceJobs = Array.isArray(sliceData?.jobs) ? sliceData.jobs : (Array.isArray(sliceData) ? sliceData : []);
    if (sliceJobs.length === 0) {
      console.log('ℹ️  Slice is empty — skip housekeeping');
      return;
    }

    // Run locale hardening on the slice (skip if JOBS_SKIP_LOCALE_HARDENING=1,
    // e.g. when slug hardening is deferred to after translations in the combined pipeline).
    // Also auto-skip when running in scoped mode (JOBS_HOUSEKEEPING_SCOPE set): the
    // dedicated crawler already hardened this slice moments ago — re-hardening in a
    // separate process can revert AI-translated slugs and generate spurious previousSlugs.
    const skipHardening = process.env.JOBS_SKIP_LOCALE_HARDENING === '1'
      || !!process.env.JOBS_HOUSEKEEPING_SCOPE;
    const tempPath = slicePath + '.cleanup-tmp.json';
    writeJson(tempPath, sliceJobs);
    try {
      if (!skipHardening) {
        // This slice goes back to git: an empty locale slot must stay empty
        // ("to translate"), never become a source copy that looks translated.
        // The publish-gate fill happens on the build-time dataset (standard
        // mode below, deploy.yml prep), which is not committed.
        const lh = hardenJobLocaleFields({ dataJobsPath: tempPath, fillEmptyWithSourceCopy: false });
        if (lh.changed) console.log(`🛡️ Locale hardening: repaired ${lh.repaired}/${lh.total} jobs in slice.`);
      }
      const hardenedJobs = readJson(tempPath);
      // A repaired slug is a write too: hardening is the only place the
      // stale/italian_repair/registry_pin slugs get derived (behind the same
      // published-slug guard), and the deploy re-derives every one of them on
      // each run until the slice carries the result.
      const slugsChanged = sliceSlugFieldsChanged(sliceJobs, hardenedJobs);
      if (slugsChanged) console.log('🔗 Locale hardening changed slug fields — slice will be written back.');
      // Same guard as the crawler writer (lib/placeholder-artifact.mjs): the row
      // read from disk is the previous good value.
      const artifacts = repairPlaceholderArtifactsInPlace(hardenedJobs, sliceJobs);
      const artifactsRepaired = artifacts.fields > 0 || artifacts.slugs > 0;
      const decontamination = decontaminateJobs(hardenedJobs);
      const decontaminationChanged = decontamination.moved > 0
        || decontamination.emptyLocaleBucketsPruned > 0;
      if (decontaminationChanged) {
        console.log(
          `🧼 Previous-slug decontamination: moved ${decontamination.moved} claim(s), `
          + `pruned ${decontamination.emptyLocaleBucketsPruned} empty locale bucket(s).`,
        );
      }

      // Age-based pruning (last observation; see ageVerdict). The slice's
      // own write time is the observation of the active rows it still holds.
      const now = Date.now();
      const sliceObservedAtMs = timestampMs(sliceData?.assembledAt);
      const heartbeatless = { aged: 0, unknown: 0, pruned: 0 };
      const swissDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich' }).format(now);
      const deadlineRemoved = [];
      let kept = hardenedJobs.filter((job) => {
        if (isWorkplaceVerificationHeld(job)) return true;
        if (hasClosedLuganoCompetition(job, swissDate)) {
          deadlineRemoved.push({
            job,
            id: resolveJobDiffKey(job),
            reason: 'Lugano competition deadline passed',
            definitive: true,
          });
          return false;
        }
        const verdict = ageVerdict(job, now, { sliceObservedAtMs });
        if (verdict.fallback) {
          if (verdict.lastObservedMs === null) heartbeatless.unknown++;
          else heartbeatless.aged++;
          if (verdict.stale) heartbeatless.pruned++;
        }
        return !verdict.stale;
      });
      logHeartbeatlessAge(heartbeatless);
      const agePruned = hardenedJobs.length - kept.length - deadlineRemoved.length;
      if (deadlineRemoved.length) console.log(`🗓️  Removed ${deadlineRemoved.length} Lugano competitions past their published deadline.`);
      if (agePruned > 0) console.log(`🗓️  Removed ${agePruned} stale jobs (> ${STALE_DAYS} days) from slice.`);

      // URL validation (honors JOBS_SKIP_URL_VALIDATION for tests + scoped runs)
      const urlRemoved = [];
      if (SKIP_URL_VALIDATION) {
        console.log(`⏭️  Slice URL validation skipped (${URL_VALIDATION_SKIP_REASON}) — keeping ${kept.length} jobs`);
      } else {
        console.log(`🧹 Slice housekeeping: checking ${kept.length} jobs (concurrency=${MAX_CONCURRENCY}, timeout=${TIMEOUT_MS}ms)`);
        // Keyed by resolveJobDiffKey() not bare job.id: id-less per-crawler
        // slices (JOBS_HOUSEKEEPING_SCOPE+SLICE_FILE mode — see #3411) stamp
        // `.id` only at data/jobs.json assembly time, so every job.id here is
        // `undefined` and a bare-id Map collapses all of them onto one key,
        // making lookups return an arbitrary sibling job's validation result.
        const checkable = kept.filter((job) => !isWorkplaceVerificationHeld(job)
          || (medimeoRetirementArchiveInput(job, crawlerKey)
            && kept.filter((row) => row.id === job.id || row.url === job.url).length === 1));
        const checks = await validateJobUrls(checkable.map((job) => ({
          id: resolveJobDiffKey(job), url: job.url,
          ...(isWorkplaceVerificationHeld(job) ? { directHttpClosureOnly: true } : {}),
        })), { concurrency: MAX_CONCURRENCY, timeoutMs: TIMEOUT_MS, closedHint: await modelClosedHint() });
        const checkById = new Map(checks.map((c) => [c.id, c]));
        const fallbackCandidates = kept
          .filter((job) => {
            const c = checkById.get(resolveJobDiffKey(job));
            return !isWorkplaceVerificationHeld(job) && c?.valid === false && job.applyUrl && job.applyUrl !== job.url;
          })
          .map((job) => ({ id: resolveJobDiffKey(job), url: job.applyUrl }));
        const fallbackById = fallbackCandidates.length > 0
          ? new Map((await validateJobUrls(fallbackCandidates, { concurrency: MAX_CONCURRENCY, timeoutMs: TIMEOUT_MS })).map((c) => [c.id, c]))
          : new Map();
        kept = kept.filter((job) => {
          const c = checkById.get(resolveJobDiffKey(job));
          if (c && c.valid === false) {
            const fallback = fallbackById.get(resolveJobDiffKey(job));
            if (fallback && fallback.valid !== false) return true;
            // A recent successful crawler observation is stronger than one
            // generic URL probe, including a definitive HTTP status. Let the
            // source crawler or the 72-hour freshness window settle transient
            // portal responses before archiving a live posting.
            if (isFreshProtected(job)) return true;
            urlRemoved.push({
              job,
              id: resolveJobDiffKey(job),
              reason: c.reason,
              definitive: c.definitive === true,
            });
            return false;
          }
          return true;
        });
        if (urlRemoved.length > 0) console.log(`🧹 Removed ${urlRemoved.length} invalid-URL jobs from slice.`);
      }

      const stillHeld = kept.filter(isWorkplaceVerificationHeld);
      const slugDedup = deduplicateWithinSliceSlugs(kept.filter((job) => !isWorkplaceVerificationHeld(job)));
      const dedupLosers = slugDedup.archived.map((entry) => entry.loser);
      const dedupCollisions = slugDedup.archived.map((entry) => ({
        removedId: entry.loser.id,
        keptId: entry.winner.id,
        slug: entry.slug,
      }));
      const archivedIdentityMismatches = slugDedup.archived.filter((entry) =>
        buildStableJobIdentity(entry.loser) !== buildStableJobIdentity(entry.winner),
      ).length;
      if (archivedIdentityMismatches !== 0) {
        throw new Error(`slug dedup attempted to archive ${archivedIdentityMismatches} job(s) with a different stable identity`);
      }
      if (dedupLosers.length > 0) {
        console.log(`🧹 Archived ${dedupLosers.length} within-slice same-identity duplicate-slug jobs from slice (winner identity differs: ${archivedIdentityMismatches}; preserved in expired/).`);
        for (const c of dedupCollisions.slice(0, 5)) {
          console.log(`   - ${c.removedId} (duplicate of ${c.keptId}) slug=${c.slug}`);
        }
      }
      if (slugDedup.distinctCollisions.length > 0) {
        console.log(`🔀 Kept ${slugDedup.distinctPostingCount} distinct posting(s) with colliding slugs active under Italian town-specific routes.`);
      }
      kept = [...slugDedup.jobs, ...stillHeld];

      // Archive removed jobs to per-crawler expired slice (not the shared file).
      // Combines URL/age-prune removals (`sliceRemoved`) with dedup losers
      // (`dedupLosers`). Dedup losers are NOT in the original `hardenedJobs`
      // map under their disambiguated slug, so they're tracked separately.
      const keptKeys = new Set(kept.map((job) => resolveJobDiffKey(job)));
      const archivedDedupKeys = new Set(dedupLosers.map((job) => resolveJobDiffKey(job)));
      const sliceRemoved = hardenedJobs.filter((job) => {
        const key = resolveJobDiffKey(job);
        return job.slug && !keptKeys.has(key) && !archivedDedupKeys.has(key);
      });
      // Keyed by resolveJobDiffKey() not bare j.id — see comment above on the
      // checkById Map for why bare id-less-slice ids collide (#3411).
      const archiveJobsById = new Map(hardenedJobs.map((j) => [resolveJobDiffKey(j), j]));
      const archiveRefs = sliceRemoved.map((j) => ({ id: resolveJobDiffKey(j) }));
      for (const loser of dedupLosers) {
        // Use a synthetic key to avoid colliding with the original job's key
        // (the original may already be in the map under its pre-dedup slug).
        const loserKey = `__dedup__${resolveJobDiffKey(loser)}__${loser.slug}`;
        archiveJobsById.set(loserKey, loser);
        archiveRefs.push({ id: loserKey });
      }
      // Run even with no removals: the archive helper also repairs legacy
      // title/timestamp values already on disk during a clean crawler run.
      const retiredWorkplaceHolds = urlRemoved.filter(({ job }) => isWorkplaceVerificationHeld(job)).map(({ job }) => job);
      const sliceArchived = archiveExpiredJobsPerCrawler(
        archiveRefs.filter(({ id }) => !isWorkplaceVerificationHeld(archiveJobsById.get(id))),
        archiveJobsById,
        crawlerKey,
      ) + (retiredWorkplaceHolds.length ? archiveRemovedJobsToSlice(retiredWorkplaceHolds, crawlerKey, {
        dir: EXPIRED_SLICES_DIR, activeJobs: kept,
      }) : 0);
      if (sliceArchived > 0) console.log(`📦 Archived ${sliceArchived} expired jobs → data/jobs/expired/by-crawler/${crawlerKey}.json`);

      // Write back to slice file (preserve envelope)
      const totalRemoved = hardenedJobs.length - kept.length;
      if (totalRemoved > 0 || decontaminationChanged || slugsChanged || artifactsRepaired
        || slugDedup.distinctCollisions.length > 0) {
        const envelope = (sliceData && typeof sliceData === 'object' && !Array.isArray(sliceData))
          ? { ...sliceData, jobs: kept, assembledAt: new Date().toISOString() }
          : kept;
        const housekeepingProof = [...deadlineRemoved, ...urlRemoved];
        writeJson(slicePath, envelope, { housekeepingProof });
        writeHousekeepingProofFile(slicePath, housekeepingProof, {
          baseRaw: sliceRaw,
          candidateRaw: fs.readFileSync(slicePath, 'utf8'),
        });
        console.log(`✅ Slice cleaned: ${hardenedJobs.length} → ${kept.length} jobs (-${totalRemoved})`);
      } else {
        console.log('✅ Slice clean — no jobs removed.');
      }
    } finally {
      try { fs.unlinkSync(tempPath); } catch { /* ignore */ }
    }
    return;
  }

  // ── Standard mode: operate on monolithic data/jobs.json ──────────────────
  // A proof belongs to exactly one cleanup pass. Remove any residue before
  // reading the next candidate so a failed/empty run can never authorize a
  // later slice write with stale duplicate decisions.
  clearCrossCrawlerDedupProofFile();
  if (!fs.existsSync(DATA_JOBS_PATH) || !fs.existsSync(PUBLIC_JOBS_PATH)) {
    console.log('ℹ️  jobs.json non trovato in data/ o public/data — skip housekeeping');
    return;
  }
  readJsonArrayFile(PUBLIC_JOBS_PATH, { collect: false });

  // ── 0. Locale hardening (fill missing titleByLocale/descriptionByLocale/slugByLocale) ──
  const localeHardening = hardenJobLocaleFields({ dataJobsPath: DATA_JOBS_PATH, includeJobs: true });
  if (localeHardening.changed) {
    console.log(`🛡️ Locale hardening: repaired ${localeHardening.repaired}/${localeHardening.total} jobs.`);
  }
  let dataJobs = localeHardening.jobs;
  delete localeHardening.jobs;
  if (!Array.isArray(dataJobs)) {
    throw new Error('jobs.json must be an array');
  }
  const publishableJobs = filterRetiredJobPostings(dataJobs);
  const retiredActiveCount = dataJobs.length - publishableJobs.length;
  dataJobs = publishableJobs;

  // ── 0b. Enrich short descriptions (deploy-blocking safety net) ──────────
  // If any job's description in any locale is too short or contains garbage
  // (e.g. search widget text scraped instead of real content), replace it with
  // a minimal viable description built from title + company + location.
  // This prevents deploy failures from the validate-jobs-quality gate.
  // tests/job-locale-slot-gate-contract.test.ts binds step 0 + 0b to the
  // blocking predicate of validate:translation-completeness.
  // The padded records are written by whichever exit path ends the run: the
  // final write already contains them, and writing here too would serialize the
  // whole dataset twice more for bytes nobody reads.
  let descriptionsPending = false;
  {
    const { jobs: repairedJobs, enriched } = repairShortDescriptions(dataJobs);
    dataJobs = repairedJobs;
    if (enriched > 0) {
      descriptionsPending = true;
      console.log(`📝 Description enrichment: padded ${enriched} short/garbage descriptions above ${MIN_REPAIRED_DESCRIPTION_CHARS} chars.`);
    }
  }
  localeReportJobs = dataJobs;

  // Housekeeping must stay fast and deterministic: missing-locale translation
  // belongs to dedicated crawler localization or the explicit relocalize job,
  // not to the final cleanup pass that runs after every crawler.
  if (String(process.env.JOBS_HOUSEKEEPING_TRANSLATE_MISSING || '0') === '1') {
    console.log('ℹ️  Housekeeping locale translation explicitly enabled via JOBS_HOUSEKEEPING_TRANSLATE_MISSING=1');
  }

  // Use data/ as source of truth, but ensure public/ stays in sync.
  const jobs = dataJobs;
  const scopedJobs = HOUSEKEEPING_SCOPE ? jobs.filter((job) => jobMatchesHousekeepingScope(job, HOUSEKEEPING_SCOPE)) : jobs;
  const untouchedJobs = HOUSEKEEPING_SCOPE ? jobs.filter((job) => !jobMatchesHousekeepingScope(job, HOUSEKEEPING_SCOPE)) : [];

  if (HOUSEKEEPING_SCOPE) {
    console.log(`🎯 Housekeeping scoped to company selector: ${HOUSEKEEPING_SCOPE}`);
    console.log(`   Scoped jobs: ${scopedJobs.length} | Untouched jobs: ${untouchedJobs.length}`);
    if (scopedJobs.length === 0) {
      if (descriptionsPending) writeDataset(dataJobs);
      console.log('ℹ️  Nessun job corrisponde allo scope richiesto — skip housekeeping scoped');
      return;
    }
  }

  // ── 1. Age-based pruning (safety net) ────────────────────────────────
  // The assembled dataset has lost slice provenance, so an ACTIVE record
  // without crawledAt has no known last sighting here and is kept: expiring it
  // in this (uncommitted) build dataset would publish as expired a vacancy its
  // slice still holds. Slice-mode housekeeping makes and persists that call.
  const now = Date.now();
  const ageRemoved = [];
  const afterAgePrune = [];
  const heartbeatless = { aged: 0, unknown: 0, pruned: 0 };

  const swissDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich' }).format(now);
  for (const job of scopedJobs) {
    if (hasClosedLuganoCompetition(job, swissDate)) {
      ageRemoved.push({ id: job.id, url: job.url, reason: 'Lugano competition deadline passed' });
      continue;
    }
    const verdict = ageVerdict(job, now);
    if (verdict.fallback) {
      if (verdict.lastObservedMs === null) heartbeatless.unknown++;
      else heartbeatless.aged++;
      if (verdict.stale) heartbeatless.pruned++;
    }
    if (verdict.stale) {
      ageRemoved.push({
        id: job.id,
        url: job.url,
        reason: `older than ${STALE_DAYS} days`,
        lastObservedAt: new Date(verdict.lastObservedMs).toISOString(),
      });
    } else {
      afterAgePrune.push(job);
    }
  }
  logHeartbeatlessAge(heartbeatless);

  if (ageRemoved.length > 0) {
    console.log(`\n🗓️  Rimossi ${ageRemoved.length} job scaduti o più vecchi di ${STALE_DAYS} giorni:`);
    for (const r of ageRemoved.slice(0, 20)) {
      console.log(`   - ${r.id} (${r.lastObservedAt ? `last observed: ${r.lastObservedAt}` : r.reason})`);
    }
    if (ageRemoved.length > 20) console.log(`   … +${ageRemoved.length - 20} altri`);
  }

  // ── 2. URL validation ─────────────────────────────────────────────────
  const removed = [...ageRemoved];
  const dedupProofEntries = [];
  const dedupProofSourceIndex = buildDedupProofSourceIndex();
  let kept = [];

  if (SKIP_URL_VALIDATION) {
    console.log(`\n⏭️  URL validation skipped (JOBS_SKIP_URL_VALIDATION=1) — keeping ${afterAgePrune.length} jobs`);
    kept = afterAgePrune;
  } else {
    console.log(`\n🧹 Job housekeeping: checking ${afterAgePrune.length} jobs (concurrency=${MAX_CONCURRENCY}, timeout=${TIMEOUT_MS}ms)`);

    const checks = await validateJobUrls(
      afterAgePrune.map((j) => ({ id: j.id, url: j.url })),
      { concurrency: MAX_CONCURRENCY, timeoutMs: TIMEOUT_MS, closedHint: await modelClosedHint() }
    );

    const checkById = new Map(checks.map((c) => [c.id, c]));
    const fallbackCandidates = afterAgePrune
      .filter((job) => {
        const c = checkById.get(job.id);
        return c?.valid === false && job.applyUrl && job.applyUrl !== job.url;
      })
      .map((job) => ({ id: job.id, url: job.applyUrl }));
    const fallbackById = fallbackCandidates.length > 0
      ? new Map((await validateJobUrls(fallbackCandidates, { concurrency: MAX_CONCURRENCY, timeoutMs: TIMEOUT_MS })).map((c) => [c.id, c]))
      : new Map();
    for (const job of afterAgePrune) {
      const c = checkById.get(job.id);
      if (c && c.valid === false) {
        const fallback = fallbackById.get(job.id);
        if (fallback && fallback.valid !== false) {
          kept.push(job);
          continue;
        }
        // A recent successful crawler observation is stronger than one generic
        // URL probe, including HTTP 404/410 and portal-specific signals. Let
        // the source crawler or the 72-hour freshness window settle a transient
        // response before archiving a live posting.
        if (isFreshProtected(job)) {
          kept.push(job);
          continue;
        }
        removed.push({ id: job.id, url: job.url, reason: c.reason, status: c.status, definitive: !!c.definitive });
      } else {
        kept.push(job);
      }
    }
  }

  // ── 3. Same posting published twice (dropHousekeepingDuplicatePostings) ──
  // Only a proof from the source groups two records: the same title, company
  // and location plus a full workplace (postal code AND street) or the same
  // source identity. Title+company+location alone deleted distinct vacancies
  // that are still online (stores of one city, one Workday req per vacancy).
  const { kept: afterTcDedup, removed: tcDuplicates } = dropHousekeepingDuplicatePostings(kept);
  for (const { loser, retained, duplicateKey } of tcDuplicates) {
    dedupProofEntries.push({
      job: dedupProofJob(loser),
      retainedJob: dedupProofJob(retained),
      sourceJobs: dedupProofSourceJobs(dedupProofSourceIndex, loser),
      reason: 'duplicate title+company',
      duplicateKey,
    });
    removed.push({ id: loser.id, title: loser.title, url: loser.url, reason: 'duplicate title+company' });
  }
  kept = afterTcDedup;

  // ── 4. Slug collisions: archive only confirmed duplicate postings. ──
  const slugDedup = deduplicateWithinSliceSlugs(kept);
  const standardDedupLosers = slugDedup.archived.map((entry) => entry.loser);
  const archivedIdentityMismatches = slugDedup.archived.filter((entry) =>
    buildStableJobIdentity(entry.loser) !== buildStableJobIdentity(entry.winner),
  ).length;
  if (archivedIdentityMismatches !== 0) {
    throw new Error(`slug dedup attempted to archive ${archivedIdentityMismatches} job(s) with a different stable identity`);
  }
  for (const entry of slugDedup.archived) {
    dedupProofEntries.push({
      job: dedupProofJob(entry.loser),
      retainedJob: dedupProofJob(entry.winner),
      sourceJobs: dedupProofSourceJobs(dedupProofSourceIndex, entry.loser),
      reason: 'duplicate slug',
      duplicateKey: entry.slug,
    });
    removed.push({ id: entry.loser.id, url: entry.loser.url, reason: 'duplicate slug' });
  }
  if (standardDedupLosers.length > 0) {
    console.log(`🧹 Archived ${standardDedupLosers.length} within-slice same-identity duplicate-slug jobs (winner identity differs: ${archivedIdentityMismatches}; preserved in expired/).`);
  }
  if (slugDedup.distinctCollisions.length > 0) {
    console.log(`🔀 Kept ${slugDedup.distinctPostingCount} distinct posting(s) with colliding slugs active under Italian town-specific routes.`);
  }
  kept = slugDedup.jobs;

  // ── 4b. One URL per active job in every language ──────────────────────
  // A translated slug shared by several active jobs gives a page to the first
  // one only; the rest get a deterministic suffix. Runs after the locale
  // hardening above (the registry pin would undo it earlier) and never in a
  // scoped run. If its memory file is unusable it changes nothing.
  let routeClaimsChangedJobs = false;
  if (!HOUSEKEEPING_SCOPE) {
    const routeClaims = runLocaleSlugRouteClaims({
      jobs: kept,
      root: REPO_ROOT,
      ownersPath: LOCALE_SLUG_ROUTE_OWNERS_PATH,
    });
    if (routeClaims.skipped) {
      console.log(`✖ Locale slug routes: pass skipped, ${routeClaims.reason}`);
    } else {
      const { suffixed, ownersRecorded, ownersInactive, pruned } = routeClaims.stats;
      for (const key of routeClaims.stats.invalidDates) {
        console.log(`✖ Locale slug routes: ${key} has an invalid date in the owners file, kept and not pruned`);
      }
      console.log(
        `🔗 Locale slug routes: ${routeClaims.stats.jobsChanged} job(s) moved to a suffixed slug `
        + `(en ${suffixed.en}, de ${suffixed.de}, fr ${suffixed.fr}); ${ownersRecorded} new owner(s), `
        + `${ownersInactive} route(s) whose owner is inactive, ${pruned} pruned.`,
      );
      routeClaimsChangedJobs = routeClaims.changed;
    }
  }

  if (removed.length === 0) {
    if (routeClaimsChangedJobs || retiredActiveCount > 0) {
      writeDataset(kept);
    } else if (descriptionsPending) {
      writeDataset(dataJobs);
    }
    // A clean run must still persist repairs to the existing aggregate archive.
    // Otherwise legacy malformed entries survive indefinitely until a removal
    // happens to trigger the archival path again.
    archiveExpiredJobs([], new Map());
    console.log('✅ Nessun job da rimuovere (nessun segnale forte rilevato)');
    return;
  }

  console.log(`⚠️  Rimossi ${removed.length} job non più disponibili:`);
  for (const r of removed.slice(0, 30)) {
    const label = r.id || r.title || r.url || 'unknown';
    console.log(`   - ${label} (${r.status ?? '?'}) ${r.reason}`);
  }
  if (removed.length > 30) console.log(`   … +${removed.length - 30} altri`);

  // Archive removed jobs for rich soft-landing pages.
  // Dedup losers replace their pre-dedup entry in the lookup map under a
  // synthetic key so the archive preserves the disambiguated slug + the
  // original (colliding) slug in previousSlugs[].
  const jobsById = new Map(jobs.map((j) => [j.id, j]));
  const archiveRemoved = removed.filter((r) => !standardDedupLosers.some((loser) => loser.id === r.id && r.reason === 'duplicate slug'));
  for (const loser of standardDedupLosers) {
    const loserKey = `__dedup__${loser.id}__${loser.slug}`;
    jobsById.set(loserKey, loser);
    archiveRemoved.push({ id: loserKey, url: loser.url, reason: 'duplicate slug' });
  }
  const archived = archiveExpiredJobs(archiveRemoved, jobsById);
  if (archived > 0) {
    console.log(`📦 Archiviati ${archived} job scaduti in data/expired-jobs.json (soft-landing SEO)`);
  }

  const finalJobs = HOUSEKEEPING_SCOPE ? [...untouchedJobs, ...kept] : kept;
  const classifyStartedAt = performance.now();
  const { workers } = await classifyRetranslationInParallel(kept);
  console.log(`🏷️  Retranslation state: ${kept.length} jobs classified in ${((performance.now() - classifyStartedAt) / 1000).toFixed(1)} s (${workers} thread(s)).`);
  localeReportJobs = finalJobs;

  writeDataset(finalJobs);
  updateMeta(finalJobs.length);
  writeCrossCrawlerDedupProofFile(dedupProofEntries, {
    candidatePath: DATA_JOBS_PATH,
  });

  // Basic reference sanity checks (expected: no per-job routes/translations/sitemap entries)
  const suspiciousFiles = [
    path.resolve(__dirname, '..', 'public', 'sitemap.xml'),
    path.resolve(__dirname, '..', 'services', 'locales', 'it.ts'),
    path.resolve(__dirname, '..', 'services', 'locales', 'en.ts'),
    path.resolve(__dirname, '..', 'services', 'locales', 'de.ts'),
    path.resolve(__dirname, '..', 'services', 'locales', 'fr.ts'),
  ].filter((p) => fs.existsSync(p));

  for (const file of suspiciousFiles) {
    const content = fs.readFileSync(file, 'utf-8');
    const hit = removed.find((r) => content.includes(r.id) || (r.url && content.includes(r.url)));
    if (hit) {
      console.warn(`⚠️  Trovato riferimento a job rimosso in ${path.relative(process.cwd(), file)}: ${hit.id}`);
    }
  }

  console.log(`✅ jobs.json aggiornati (data/ + public/data) e meta aggiornato${HOUSEKEEPING_SCOPE ? ` — scope ${HOUSEKEEPING_SCOPE}` : ''}`);
}

main()
  .then(() => {
    // Dataset mode only, and after main() on EVERY exit path — including the
    // early return when nothing was removed, which skips the final writes.
    // Reuse the prepared in-memory dataset (the exact data/jobs.json content
    // written by cleanup) and name, per crawler, the records the dist gate
    // validate:translation-completeness would block. Report only: no record
    // is removed and the exit code does not change (see the module header).
    if (!SLICE_FILE) {
      // Post-merge RSS measure is read from this notice; the threshold is in the PR body.
      const reportStartedAt = performance.now();
      try {
        reportBlockingLocaleSlots({ dataJobsPath: DATA_JOBS_PATH, jobs: localeReportJobs, slicesDir: ACTIVE_SLICES_DIR });
      } finally {
        try {
          // maxRSS is in kilobytes (libuv) and is the process peak, not a delta.
          const peakMb = Math.round(process.resourceUsage().maxRSS / 1024);
          const seconds = ((performance.now() - reportStartedAt) / 1000).toFixed(1);
          // Keep the "reparse" telemetry token stable for the existing CI contract.
          // This now measures the in-memory report path without rereading jobs.json.
          console.log(`::notice::cleanup-jobs report: peak RSS ${peakMb} MB (reparse ${seconds} s)`);
        } catch {
          /* the probe must never change the outcome or the exit code */
        }
      }
    }
  })
  .catch((err) => {
    console.error('❌ Job housekeeping error:', err);
    process.exitCode = 1;
  });
