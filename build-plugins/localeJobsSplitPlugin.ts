import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { historicalJobRouteProjection } from '../scripts/lib/job-canton-relocation-plan.mjs';
import { loadHistoricalJobRouteSeeds } from '../scripts/lib/job-historical-route-seeds.mjs';
import { iterateJsonArrayFile } from '../scripts/lib/read-large-json.mjs';
import type { Plugin } from 'vite';
import {
 buildLocaleJob,
 buildLocaleJobSlim,
 FIRST_PAGE_SLICE_SIZE,
 firstPageIndexFileName,
 type JobEntry,
} from './shared/slimJobIndex';
import { encodeJobBoardCatalog } from './shared/jobBoardCatalogEncoder';
import { jobBoardCatalogFileName } from '../services/jobBoardCatalog';
import { JOB_POPULARITY_MIN_VIEWS } from './adminDataPlugin';
// Relative import (no `@/` alias): this file is in the vite.config plugin
// graph, where alias VALUE imports fail at config load time.
import { buildJobSlugShards, type SlugMapJobEntry } from '../services/jobSlugShards';
import { ACTIVE_JOB_IDS_FILE_NAME, buildActiveJobIdIndex } from '../functions/src/assistedApplicationActiveJobIndex.js';
import { normalizeListingIdentity } from '../services/jobBoardInventory';
import { localizedActiveJobSlug } from './shared/activeJobPageSelection';
import { buildCanonicalJobDetailPath } from './shared/jobDetailPath';
import { activeJobDetailInventoryExclusionReason } from './shared/activeJobDetailInventory.mjs';
import { compareActiveJobsByStableOrder } from './shared/activeJobOrder.mjs';
import { dedupeListingInventoryById } from '../scripts/lib/listing-inventory-identity.mjs';
import { serializeJobCanonOrderingFields, setJobCanonOrderingFields } from './shared/jobCanonInputs';
import {
 registerLocaleJobsSplitProducer,
 resolveLocaleJobsSplitFlushed,
 type BuildProducerOutcome,
} from './shared/buildSignals';
import {
 buildCantonShards,
 cantonShardFileName,
 CANTON_SHARD_KEYS,
 type CantonShardManifest,
} from '../services/jobCantonShards';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;

const ATS_FORM_SNAPSHOTS_FILE = 'ats-application-forms.json';
const ATS_FORM_MAX_AGE_MS = 45 * 24 * 60 * 60 * 1000;

interface StoredATSFormSnapshot {
 provider: string;
 jobId?: string;
 jobSlug?: string;
 jobUrl?: string;
 snapshot: Record<string, unknown>;
}

function atsUrlKey(raw: unknown): string {
 if (typeof raw !== 'string' || !raw.trim()) return '';
 try {
  const url = new URL(raw.trim());
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return '';
  url.hostname = url.hostname.toLowerCase();
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return url.toString();
 } catch {
  return '';
 }
}

function readATSFormSnapshotIndex(rootDir: string): {
 byId: Map<string, StoredATSFormSnapshot>;
 byUrl: Map<string, StoredATSFormSnapshot>;
} {
 const statePath = path.resolve(rootDir, 'data', ATS_FORM_SNAPSHOTS_FILE);
 if (!fs.existsSync(statePath)) return { byId: new Map(), byUrl: new Map() };

 let state: unknown;
 try {
  state = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
 } catch (error) {
  throw new Error(`[locale-jobs-split] Cannot read ${ATS_FORM_SNAPSHOTS_FILE}: ${error instanceof Error ? error.message : String(error)}`);
 }
 if (!state || typeof state !== 'object' || (state as { schemaVersion?: unknown }).schemaVersion !== 1) {
  throw new Error(`[locale-jobs-split] Unsupported ${ATS_FORM_SNAPSHOTS_FILE} schema`);
 }

 const snapshots = (state as { snapshots?: unknown }).snapshots;
 if (!snapshots || typeof snapshots !== 'object' || Array.isArray(snapshots)) {
  throw new Error(`[locale-jobs-split] ${ATS_FORM_SNAPSHOTS_FILE} must contain a snapshots object`);
 }
 const byId = new Map<string, StoredATSFormSnapshot>();
 const byUrl = new Map<string, StoredATSFormSnapshot>();
 const now = Date.now();
 for (const rawEntry of Object.values(snapshots as Record<string, unknown>)) {
  if (!rawEntry || typeof rawEntry !== 'object') continue;
  const entry = rawEntry as Partial<StoredATSFormSnapshot>;
  const form = entry.snapshot as Record<string, unknown> | undefined;
  const fields = form?.fields;
  if (!form || !Array.isArray(fields) || fields.length === 0) continue;
  if (typeof entry.provider !== 'string' || form.provider !== entry.provider) continue;
  const checkedAt = Date.parse(String(form.checkedAt || ''));
  if (!Number.isFinite(checkedAt) || now - checkedAt > ATS_FORM_MAX_AGE_MS || checkedAt > now + 5 * 60 * 1000) continue;
  const normalized: StoredATSFormSnapshot = {
   provider: entry.provider,
   ...(typeof entry.jobId === 'string' ? { jobId: entry.jobId } : {}),
   ...(typeof entry.jobSlug === 'string' ? { jobSlug: entry.jobSlug } : {}),
   ...(typeof entry.jobUrl === 'string' ? { jobUrl: entry.jobUrl } : {}),
   snapshot: form,
  };
  if (normalized.jobId) byId.set(normalized.jobId, normalized);
  const urlKey = atsUrlKey(normalized.jobUrl);
  if (urlKey) byUrl.set(urlKey, normalized);
 }
 return { byId, byUrl };
}

function applyATSFormSnapshot(job: Record<string, unknown>, index: ReturnType<typeof readATSFormSnapshotIndex>): void {
 const urlKey = atsUrlKey(job.applyUrl || job.url);
 if (!urlKey) return;
 const byId = typeof job.id === 'string' ? index.byId.get(job.id) : undefined;
 const stored = byId && atsUrlKey(byId.jobUrl) === urlKey ? byId : index.byUrl.get(urlKey);
 if (!stored || stored.provider !== (stored.snapshot as { provider?: unknown }).provider) return;
 if (atsUrlKey(stored.jobUrl) !== urlKey) return;
 const current = job.atsApplicationForm as { checkedAt?: unknown } | undefined;
 const currentAt = Date.parse(String(current?.checkedAt || ''));
 const storedAt = Date.parse(String((stored.snapshot as { checkedAt?: unknown }).checkedAt || ''));
 if (!Number.isFinite(currentAt) || storedAt > currentAt) job.atsApplicationForm = stored.snapshot;
}

// SLIM_INDEX_FIELDS / JobEntry / buildLocaleJob / buildLocaleJobSlim now live in
// ./shared/slimJobIndex — shared with jobsSeoPagesPlugin's window.__JOB_SEED__
// emit so the seeded record stays byte-shape-identical to the index entry
// (AGENTS.md §6: a literal-duplicated field set across ≥2 files → one module).

/** Fields included in per-job detail files (fetched on-demand when a job detail is opened).
 * This avoids fetching the full 11MB locale file just to show one job's details. */
const DETAIL_FIELDS = new Set([
 'description', 'descriptionByLocale',
 'requirements', 'requirementsByLocale',
 'canonicalContent',
 'baseSalary', 'streetAddress', 'postalCode', 'url', 'applyUrl',
 'addressLocality', 'addressRegion', 'addressCountry',
 'employmentType', 'contractType', 'hiringOrganization', 'company', 'companyKey',
 'titleByLocale', 'slugByLocale',
 'sector', 'experienceLevel',
 'validThrough', 'validThroughSource', 'benefits',
 // Posting age for the assisted application's legitimacy check (career-ops Block G).
 'postingDateSource', 'datePosted', 'postedDate', 'firstSeenAt',
 'contactPerson', 'contactPhone',
 'pensum', 'pensumMin', 'pensumMax',
 'workModel', 'remote',
 'applicationDeadline',
 // Public ATS form fields captured from the verified application-form source.
 'atsApplicationForm',
 // Publisher-ad fields (logo, markdown description, in-house apply wiring).
 'companyLogo', 'companyLogoKey', 'descriptionMd', 'tier', 'applyMode', 'publisherUid', 'publisherJobId',
]);


function readJobPopularity(rootDir: string): Record<string, unknown> {
 try {
  const parsed: unknown = JSON.parse(fs.readFileSync(path.resolve(rootDir, 'data', 'job-popularity.json'), 'utf-8'));
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  console.warn('[locale-jobs-split] job-popularity.json is not a slug map: publishing empty popularity files');
 } catch (error) {
  // An enhancement of the recommendation strip: never worth a failed build.
  console.warn(`[locale-jobs-split] job-popularity.json not read: ${error instanceof Error ? error.message : String(error)}`);
 }
 return {};
}

/**
 * Views of one locale's live jobs, the only ones the board can rank or show:
 * the full map is nine tenths expired and other-locale slugs.
 */
export function activeJobPopularity(
 slimJobs: ReadonlyArray<Record<string, unknown>>,
 popularity: Record<string, unknown>,
): Record<string, number> {
 const out: Record<string, number> = {};
 for (const { slug } of slimJobs) {
  if (typeof slug !== 'string') continue;
  const views = popularity[slug];
  if (typeof views === 'number' && views >= JOB_POPULARITY_MIN_VIEWS) out[slug] = views;
 }
 return out;
}

/**
 * Generates locale-specific job JSON files at build time.
 *
 * Reads `data/jobs.json` and emits, for each locale, the slim listing index
 * `dist/data/jobs-{locale}-index.json` (+ first-page slim slice), its compact
 * browser copy `jobs-{locale}-board.json`, `job-popularity-{locale}.json`, plus a shared
 * `jobs-slug-map.json` and per-job `job-detail/{id}.json` files. Records are
 * flattened from *ByLocale to base fields for the locale. The full
 * `jobs-{locale}.json` monolith is intentionally NOT emitted — its descriptions
 * duplicated job-detail and were never needed for listing (see inline note).
 *
 * Locale files are emitted into dist/data/ during the build.
 */
export function localeJobsSplitPlugin(rootDir: string): Plugin {
 const dataJobsPath = path.resolve(rootDir, 'data', 'jobs.json');

 function generateFiles(outDir: string): number {
 if (!fs.existsSync(dataJobsPath)) return 0;
 const atsFormSnapshots = readATSFormSnapshotIndex(rootDir);
 const popularity = readJobPopularity(rootDir);

 // Strip fixture-data records (e.g. "Fixture Corp SA" seed) so they cannot
 // leak into dist/data/jobs-*.json or dist/data/job-detail/*.json.
 // Keep only the normalized records needed by the downstream projections:
 // the source array itself is never retained alongside this build state.
 const activeCandidates: JobEntry[] = [];
 let dropped = 0;
 for (const value of iterateJsonArrayFile(dataJobsPath)) {
   if (!value || typeof value !== 'object') {
     dropped += 1;
     continue;
   }
   const job = value as JobEntry;
   if (activeJobDetailInventoryExclusionReason(job) !== null) {
     dropped += 1;
     continue;
   }
   const normalized = normalizeListingIdentity(job);
   if (!normalized.id) {
     dropped += 1;
     continue;
   }
   activeCandidates.push(normalized);
 }
 const jobs = dedupeListingInventoryById(
  activeCandidates.sort(compareActiveJobsByStableOrder),
 );
 dropped += activeCandidates.length - jobs.length;
 for (const job of jobs) {
  applyATSFormSnapshot(job as Record<string, unknown>, atsFormSnapshots);
 }
 // Keep only the stable sort fields job-canon needs; they stay out of the
 // public slug map and cross the staged-build process boundary in a private file.
 setJobCanonOrderingFields(jobs);
 const orderingHandoffPath = process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH;
 if (orderingHandoffPath) {
  fs.mkdirSync(path.dirname(orderingHandoffPath), { recursive: true });
  fs.writeFileSync(orderingHandoffPath, serializeJobCanonOrderingFields(), 'utf-8');
 }
 if (dropped > 0) {
 console.log(`[locale-jobs-split] Filtered ${dropped} retired, expired, fixture, ineligible or duplicate listing job(s) before locale split`);
 }

 const dataDir = path.resolve(outDir, 'data');
 if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

 // The job-detail files are retained after a posting leaves the active set
 // (for historical URLs/SEO), so their existence is not an active-job signal.
 // Publish a compact exact membership index from this same filtered inventory
 // for the assisted-application liveness check; do not make it from a crawler
 // summary or a different build slice.
 const activeIdIndex = buildActiveJobIdIndex(jobs);
 fs.writeFileSync(
  path.resolve(dataDir, ACTIVE_JOB_IDS_FILE_NAME),
  JSON.stringify(activeIdIndex),
  'utf-8',
 );

 const cantonShardDir = path.resolve(dataDir, 'jobs-by-canton');
 if (!fs.existsSync(cantonShardDir)) fs.mkdirSync(cantonShardDir, { recursive: true });
 let cantonShardManifest: CantonShardManifest | null = null;
 // sha256 of the exact bytes written for every shard, keyed by the file name
 // WITHOUT `.json` (`<cantonKey>-<locale>`, from `cantonShardFileName`) so the
 // corpus consumer and this emitter cannot diverge on the key. The manifest
 // is the only proof that a manifest and the shards a CDN serves with it
 // come from the same build: a row count cannot tell two builds apart.
 const shardSha256: Record<string, string> = {};

 for (const locale of LOCALES) {
 // Locale-flattened records (full *ByLocale → base fields). Kept in memory
 // to derive the slim index + first-page slim below, but no longer written
 // to disk: the full `jobs-{locale}.json` monolith (~48MB each, descriptions
 // ×4 locales) duplicated prose already canonical in job-detail/{id}.json and
 // was only ever a listing fallback (listing never reads descriptions). All
 // consumers repointed to jobs-{locale}-index.json + job-detail.
 const localeJobs = jobs.map((j) => buildLocaleJob(j, locale));
 // Slim index: listing-only fields for fast initial LCP (FRO-386)
 const slimJobs = localeJobs.map(buildLocaleJobSlim);
 fs.writeFileSync(
 path.resolve(dataDir, `jobs-${locale}-index.json`),
 JSON.stringify(slimJobs),
 'utf-8',
 );
 // The same jobs for the browser, in a fraction of the bytes. The index above
 // stays as it is for its other readers.
 fs.writeFileSync(
 path.resolve(dataDir, jobBoardCatalogFileName(locale)),
 JSON.stringify(encodeJobBoardCatalog(slimJobs)),
 'utf-8',
 );
 fs.writeFileSync(
 path.resolve(dataDir, `job-popularity-${locale}.json`),
 JSON.stringify(activeJobPopularity(slimJobs, popularity)),
 'utf-8',
 );
 // First-page slim asset: the first N records of the slim index (same
 // recency-desc disk order as data/jobs.json). The JobBoard listing fetches
 // this tiny payload first so page-1 cards paint without waiting on the
 // ~1.9 MB full index + the synchronous normalize of all ~5.5k records
 // (#2580). The full index then loads in the background and replaces it.
 // Additive + reversible: if this asset is missing (CDN-offloaded), the SPA
 // degrades to fetching the full index directly (prior behavior).
 const firstPageSlim = slimJobs.slice(0, FIRST_PAGE_SLICE_SIZE);
 fs.writeFileSync(
 path.resolve(dataDir, firstPageIndexFileName(locale)),
 JSON.stringify(firstPageSlim),
 'utf-8',
 );

 // Per-canton shards (S10a). Derived from the SAME `slimJobs` array that
 // was just written as the index, so a shard is by construction the exact
 // slice `scopeJobsToCanton(index, KEY)` the SPA computes client-side today
 // — sharding moves that filter from the browser to the build, it does not
 // change which jobs a canton SERP renders. `services/jobCantonShards.ts`
 // owns the bucketing so the emitter and `jobsService`'s fetch layer cannot
 // disagree about keys or the half-canton merge.
 //
 // Every key is written, empty cantons as `[]`: `fetchShardDirect` reads a
 // 404 as "shards not built" and falls back to the full locale index, so a
 // missing file would silently restore the full-corpus download for exactly
 // the small cantons that benefit most.
 const cantonShards = buildCantonShards(slimJobs as Array<{ canton?: string | null }>);
 for (const cantonKey of CANTON_SHARD_KEYS) {
 // Serialise ONCE: the string that is hashed is the string that is written.
 const shardFileName = cantonShardFileName(cantonKey, locale);
 const shardBody = JSON.stringify(cantonShards[cantonKey] ?? []);
 fs.writeFileSync(path.resolve(cantonShardDir, shardFileName), shardBody, 'utf-8');
 shardSha256[shardFileName.replace(/\.json$/, '')] = crypto
 .createHash('sha256')
 .update(shardBody, 'utf8')
 .digest('hex');
 }
 if (locale === 'it') {
 // Shard manifest — emitted once (counts are locale-invariant: the same
 // job set, only its strings are localised). Two jobs:
 //   1. `total` replaces the reason services/seoService.ts used to download
 //      the whole locale index on every job-board page (it needed nothing
 //      from it but `map.size` for the "1500+ offerte" title);
 //   2. `byCanton` lets a consumer reject a truncated set before using it,
 //      and gives the post-deploy reachability gate a single cheap URL that
 //      proves the shard directory actually published.
 cantonShardManifest = {
 generatedAt: new Date().toISOString(),
 total: slimJobs.length,
 locales: [...LOCALES],
 byCanton: Object.fromEntries(
 CANTON_SHARD_KEYS.map((k) => [k, (cantonShards[k] ?? []).length]),
 ),
 };
 }
 }
 if (cantonShardManifest) {
 // Additive field, filled after every locale loop so it covers all locales.
 cantonShardManifest = { ...cantonShardManifest, sha256: shardSha256 };
 fs.writeFileSync(
 path.resolve(cantonShardDir, 'manifest.json'),
 JSON.stringify(cantonShardManifest),
 'utf-8',
 );
 }

 // Slug map: minimal file for router.ts slug translation (~2MB vs 44MB full).
 // Also includes `id` + `canton` so the SPA can resolve a bridge URL whose
 // target job lives in a canton shard that wasn't loaded by the initial
 // referrer-aware fetch (e.g. /cerca-lavoro-ticino/<bridge>/ for a job now
 // in AI — JobBoard would otherwise show JobOrphanView even though the job
 // is alive). With id+canton the SPA can lazy-fetch /data/job-detail/{id}.json.
 const historicalSeeds = loadHistoricalJobRouteSeeds(rootDir);
 const slugMap = jobs.map((j) => {
 const entry: Record<string, unknown> = {};
 if (j.id) entry.id = j.id;
 if (j.slug) entry.slug = j.slug;
 if (j.slugByLocale) entry.slugByLocale = j.slugByLocale;
 if (LOCALES.some((locale) => locale === j.sourceLang)) entry.sourceLang = j.sourceLang;
 if (j.canton) entry.canton = j.canton;
 if (Array.isArray(j.previousSlugs) && j.previousSlugs.length) entry.previousSlugs = j.previousSlugs;
 if (j.previousSlugsByLocale) entry.previousSlugsByLocale = j.previousSlugsByLocale;
 const historicalJobRoutes = historicalJobRouteProjection(j, historicalSeeds.get(j.id));
 if (historicalJobRoutes) {
  entry.historicalJobRoutes = historicalJobRoutes;
  entry.sourcePostingUrlHref = historicalJobRoutes[0].sourcePostingUrlHref;
 }
 return entry;
 }).filter((e) => Object.keys(e).length > 0);
 fs.writeFileSync(
 path.resolve(dataDir, 'jobs-slug-map.json'),
 JSON.stringify(slugMap),
 'utf-8',
 );

 // Sharded slug map (issue #3526): the monolith above is ~12 MB raw /
 // ~1.5 MB br and the SPA used to fetch it on effectively every page view.
 // Emit data/jobs-slug-map/{00..ff}.json shards keyed by lookup slug
 // (current slugs + previousSlugs* aliases) so the router can fetch only
 // the ~16 KB br shard covering one slug (ensureJobSlugEntriesLoaded).
 // The monolith stays: old cached SPA chunks still fetch it, and
 // corpus-wide consumers (UserProfile, stats leader links) still need it.
 // Shard hashing + record shape live in services/jobSlugShards.ts, shared
 // with the router by construction. All shard files are written (empty
 // shards as {}), so an unknown slug gets a 200 + miss (confirmed absent)
 // instead of a 404 (which the router treats as "shards unavailable" and
 // falls back to the monolith).
 const shardDir = path.resolve(dataDir, 'jobs-slug-map');
 if (!fs.existsSync(shardDir)) fs.mkdirSync(shardDir, { recursive: true });
 const shards = buildJobSlugShards(slugMap as SlugMapJobEntry[]);
 for (const [shardKey, shard] of Object.entries(shards)) {
 fs.writeFileSync(
 path.resolve(shardDir, `${shardKey}.json`),
 JSON.stringify(shard),
 'utf-8',
 );
 }

 // Per-job detail files: ~15KB each vs 11MB full locale file (FRO-detail-split)
 const detailDir = path.resolve(dataDir, 'job-detail');
 if (!fs.existsSync(detailDir)) fs.mkdirSync(detailDir, { recursive: true });
 for (const job of jobs) {
 const detail: Record<string, unknown> = {};
 for (const key of DETAIL_FIELDS) {
 if (key in job && (job as Record<string, unknown>)[key] !== undefined) {
 detail[key] = (job as Record<string, unknown>)[key];
 }
 }
 if (job.id) {
   const target = { canton: String(job.canton || ''), location: String(job.location || '') };
   detail.publicListing = {
     jobId: job.id,
     paths: Object.fromEntries(LOCALES.flatMap(locale => {
       const slug = localizedActiveJobSlug(job, locale);
       return slug ? [[locale, buildCanonicalJobDetailPath(locale, target, slug)]] : [];
     })),
   };
 }
 if (Object.keys(detail).length > 0) {
 fs.writeFileSync(
 path.resolve(detailDir, `${job.id || job.slug || 'unknown'}.json`),
 JSON.stringify(detail),
 'utf-8',
 );
 }
 }

 return jobs.length;
 }

 return {
 name: 'locale-jobs-split',
 apply: 'build',
  buildStart() {
   registerLocaleJobsSplitProducer();
  },
 closeBundle() {
  let outcome: BuildProducerOutcome = { ok: true };
  try {
   const distDir = path.resolve(rootDir, 'dist');
   const count = generateFiles(distDir);
   if (count > 0) {
    console.log(`[locale-jobs-split] Generated 4 slim index files + 4 compact catalogues + 4 popularity maps + 4 first-page slim files + ${CANTON_SHARD_KEYS.length * LOCALES.length} canton shards + slug map (+ sharded slug map) + ${count} detail files (${count} jobs)`);
   }
  } catch (error) {
   outcome = { ok: false, error };
   throw error;
  } finally {
   // Consumers must not read a stale map after a failed producer run. The
   // non-rejecting outcome carries the original error across the barrier.
   resolveLocaleJobsSplitFlushed(outcome);
 }
 },
 // Locale files are generated only during build (closeBundle).
 };
}
