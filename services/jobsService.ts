/**
 * jobsService.ts — per-canton job-shard fetch layer with IDB cache + ETag.
 *
 * Decision references:
 *   - D9 (CEO review):  SPA payload sharded per-canton with lazy fetch + IDB
 *                       cache. Monolithic public/data/jobs.json deprecated.
 *   - D11:              Default canton selection is referrer-aware (any URL
 *                       containing the substring "frontaliere" → TI; otherwise
 *                       fall back to the multi-canton _AGGREGATE_ shard).
 *   - E4 (eng review):  ETag-based freshness — first GET stores ETag; later
 *                       calls send `If-None-Match` and fall back to the cached
 *                       payload on a 304. GitHub Pages emits stable ETags.
 *
 * Fetch flow (single canton):
 *
 *     fetchJobsForCanton('TI', 'it')
 *           │
 *           ▼
 *     ┌─────────────────────┐
 *     │  IDB cache lookup   │  (frontaliere-jobs-cache › canton-shards)
 *     │  key = 'TI:it'      │  ← canton shard key + locale; shards are
 *     └─────────────────────┘    locale-flattened, so the locale is part of
 *      │ miss              │     the identity, not a detail.
 *      │                   │ hit (record has etag)
 *      ▼                   ▼
 *    GET                  GET   /data/jobs-by-canton/TI-it.json
 *      │                  │  + If-None-Match: <etag>
 *      │                  │  (GET, not HEAD: HEAD does not reliably echo the
 *      │                  │   ETag across every CDN edge — see
 *      │                  │   revalidateWithEtag.)
 *      │            ┌─────┴─────┐
 *      │            │  status?  │
 *      │            └─────┬─────┘
 *      │           304    │   200 (etag changed)
 *      │            │     │
 *      │            ▼     ▼
 *      │       return  → re-GET
 *      │       cached    │
 *      ▼                 ▼
 *    parse JSON ──── store {etag, fetchedAt, jobs}
 *      │                 │
 *      └───────┬─────────┘
 *              ▼
 *           Job[]
 *
 * If IDB is unavailable (Safari private mode pre-iOS 14, ad-blockers, SSR)
 * every IDB call short-circuits to a direct fetch with no caching layer —
 * correctness over speed.
 */

import { expandCantonGroup } from './cantonList';
import { cdnDataUrl } from './cdnDataBase';
import { jobCantonShardPath, resolveCantonShardKey } from './jobCantonShards';
import { openIndexedDbWithSchema } from './indexedDbSchema';
import { decodeJobBoardCatalog, jobBoardCatalogFileName } from './jobBoardCatalog';
import type { Locale } from './i18n';
import { parseJsonResponse } from './jsonResponseParser';

/**
 * Permissive Job shape. The full Job interface lives in component-level types,
 * but this fetch/cache layer is structure-agnostic — it only needs to round-trip
 * the JSON payload. Consumers re-cast to their own Job interface.
 */
export type Job = Record<string, unknown>;

/** Sentinel canton code for the multi-canton aggregate shard. */
export const AGGREGATE_CANTON_CODE = '_AGGREGATE_' as const;

/** Default cantons fetched when callers don't specify (backward-compat = TI/GR/VS). */
export const DEFAULT_AGGREGATE_CANTONS: readonly string[] = ['TI', 'GR', 'VS'] as const;

/** Per-canton shards ARE emitted since the shard pipeline landed (S10a): the
 * `localeJobsSplitPlugin` writes `dist/data/jobs-by-canton/<KEY>-<locale>.json`
 * for all 24 canton URL keys × 4 locales inside the same loop that writes the
 * locale index, and the deploy's `cp -r dist/data` carries them to the CDN.
 *
 * Turning this on is what stops every canton SERP from downloading all 26
 * cantons and filtering client-side. The fallback below it is intact: a shard
 * that 404s still degrades to the full locale index, so a bad deploy costs
 * bandwidth, never correctness. (S10a flipped 2026-08-07) */
export const CANTON_SHARDS_ENABLED = true;

const IDB_DB_NAME = 'frontaliere-jobs-cache';
/** v2: the cache key gained a locale segment (see CantonCacheRecord). v1
 * records were keyed by canton alone and would serve Italian slugs/titles to a
 * German page once per-locale shards landed, so the upgrade drops the store
 * and recreates it rather than migrating. */
const IDB_DB_VERSION = 2;
const IDB_STORE_NAME = 'canton-shards';
const SESSION_DEFAULT_CANTON_KEY = 'frontaliere:defaultCanton';

const CANTON_CACHE_SCHEMA = {
 name: IDB_DB_NAME,
 version: IDB_DB_VERSION,
 stores: [{ name: IDB_STORE_NAME, options: { keyPath: 'cacheKey' } }],
 onUpgrade(db: IDBDatabase, oldVersion: number): void {
  // v1 keyed records by canton alone. Those entries cannot be re-keyed in
  // place and holding them would mean serving one locale's slugs/titles to
  // another, so drop the store and recreate it on the locale-aware keyPath.
  if (oldVersion < IDB_DB_VERSION && db.objectStoreNames.contains(IDB_STORE_NAME)) {
   db.deleteObjectStore(IDB_STORE_NAME);
  }
 },
} as const;

interface CantonCacheRecord {
 /** Primary key: `<CANTON_KEY>:<locale>`. The locale segment is load-bearing —
  * shards are locale-flattened (a job's `slug` and `title` differ per locale),
  * so a canton-only key would serve a German visitor the Italian slugs cached
  * by an earlier Italian visit and emit wrong URLs. */
 readonly cacheKey: string;
 readonly cantonCode: string;
 readonly locale: string;
 readonly etag: string | null;
 readonly fetchedAt: number;
 readonly jobs: ReadonlyArray<Job>;
}

/** IDB primary key for one shard. */
function cantonCacheKey(cantonKey: string, locale: string): string {
 return `${cantonKey}:${locale}`;
}

interface FetchAggregatedJobsOptions {
 /** Remove cross-canton duplicates (same fingerprint appearing in 2+ shards). */
 readonly deduplicate?: boolean;
}

// --------------------------------------------------------------------------
// IDB minimal wrapper (no external dep — `idb` package is NOT in package.json)
// --------------------------------------------------------------------------

/**
 * Open the IDB database. Returns null when IDB is unavailable (SSR, private
 * mode, ad-blockers, quota-exceeded). Callers MUST treat null as "no cache".
 */
function openCantonCacheDb(): Promise<IDBDatabase | null> {
 return openIndexedDbWithSchema(CANTON_CACHE_SCHEMA).then(({ db }) => db);
}

function idbGet(db: IDBDatabase, cacheKey: string): Promise<CantonCacheRecord | null> {
 return new Promise((resolve) => {
  try {
   const tx = db.transaction(IDB_STORE_NAME, 'readonly');
   const store = tx.objectStore(IDB_STORE_NAME);
   const req = store.get(cacheKey);
   req.onsuccess = () => {
    const value = req.result as CantonCacheRecord | undefined;
    resolve(value ?? null);
   };
   req.onerror = () => resolve(null);
  } catch {
   resolve(null);
  }
 });
}

function idbPut(db: IDBDatabase, record: CantonCacheRecord): Promise<void> {
 return new Promise((resolve) => {
  try {
   const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
   const store = tx.objectStore(IDB_STORE_NAME);
   store.put(record);
   tx.oncomplete = () => resolve();
   tx.onerror = () => resolve();
   tx.onabort = () => resolve();
  } catch {
   resolve();
  }
 });
}

// --------------------------------------------------------------------------
// Network helpers
// --------------------------------------------------------------------------

/**
 * URL of one shard. `cantonCode` is normalised through
 * {@link resolveCantonShardKey} because the two callers speak different
 * dialects: the listing path passes the URL group key (`'BASILEA'`) while the
 * bridge path passes the raw BFS code off the slug map (`'BS'`). Without the
 * normalisation the bridge fetch 404s and an indexed job URL falls through to
 * JobOrphanView — the exact regression this pipeline must not introduce.
 */
function buildShardUrl(cantonCode: string, locale: string): string {
 const key = resolveCantonShardKey(cantonCode);
 // Encode just in case a code contains characters needing escaping (e.g. '_AGGREGATE_').
 return cdnDataUrl(jobCantonShardPath(encodeURIComponent(key), encodeURIComponent(locale)));
}

async function fetchShardDirect(cantonCode: string, locale: string): Promise<{
 readonly jobs: ReadonlyArray<Job>;
 readonly etag: string | null;
}> {
 const url = buildShardUrl(cantonCode, locale);
 const res = await fetch(url, { method: 'GET' });
 if (res.status === 404) {
  // Canton not yet built — keep the SPA alive, just log a warning.
  // eslint-disable-next-line no-console
  console.warn(`[jobsService] shard 404 for canton "${cantonCode}" at ${url}`);
  return { jobs: [], etag: null };
 }
 if (!res.ok) {
  throw new Error(`[jobsService] fetch ${url} failed: HTTP ${res.status}`);
 }
 const etag = res.headers.get('etag');
 const data = await parseJsonResponse(res);
 if (!Array.isArray(data)) {
  throw new Error(`[jobsService] shard payload for "${cantonCode}" is not an array`);
 }
 return { jobs: data as ReadonlyArray<Job>, etag };
}

async function revalidateWithEtag(
 cantonCode: string,
 locale: string,
 etag: string,
): Promise<{ readonly status: 304 | 200; readonly jobs?: ReadonlyArray<Job>; readonly etag?: string | null }> {
 const url = buildShardUrl(cantonCode, locale);
 // Use GET + If-None-Match. HEAD on GitHub Pages does NOT echo ETag reliably for
 // every CDN edge, and a conditional GET is what `Pragma: cache` was designed for.
 const res = await fetch(url, {
  method: 'GET',
  headers: { 'If-None-Match': etag },
 });
 if (res.status === 304) {
  return { status: 304 };
 }
 if (res.status === 404) {
  // eslint-disable-next-line no-console
  console.warn(`[jobsService] shard 404 on revalidate for canton "${cantonCode}"`);
  return { status: 200, jobs: [], etag: null };
 }
 if (!res.ok) {
  throw new Error(`[jobsService] revalidate ${url} failed: HTTP ${res.status}`);
 }
 const newEtag = res.headers.get('etag');
 const data = await parseJsonResponse(res);
 if (!Array.isArray(data)) {
  throw new Error(`[jobsService] revalidate payload for "${cantonCode}" is not an array`);
 }
 return { status: 200, jobs: data as ReadonlyArray<Job>, etag: newEtag };
}

// --------------------------------------------------------------------------
// Public API
// --------------------------------------------------------------------------

/**
 * Fetch a canton shard using IDB cache + ETag revalidation, or the complete
 * locale slim index for the national aggregate.
 *
 * @param cantonCode  Two-letter Swiss canton code (e.g. `'TI'`, `'ZH'`) or the
 *                    sentinel {@link AGGREGATE_CANTON_CODE} (`'_AGGREGATE_'`)
 *                    for the complete national inventory.
 * @returns           Job[] for the requested canton. Returns `[]` (not a
 *                    rejection) when the shard is missing (404), so callers
 *                    can render an empty state without try/catch noise.
 *
 * Canton-shard behavior (the national index uses an ordinary GET):
 *   - First call:   IDB miss → GET → store `{etag, fetchedAt, jobs}`
 *   - Later calls:  IDB hit  → conditional GET (If-None-Match) →
 *                   304 ⇒ return cached jobs;
 *                   200 ⇒ replace cache with new payload + new ETag.
 *   - Empty shards (canton with 0 jobs) are cached as `[]` so we don't
 *     re-fetch on every navigation.
 *   - IDB unavailable: degrades to a plain GET each time — correctness over
 *     bandwidth.
 */
export async function fetchJobsForCanton(cantonCode: string, locale: Locale): Promise<Job[]> {
 if (typeof cantonCode !== 'string' || cantonCode.length === 0) {
  throw new Error('[jobsService] fetchJobsForCanton: cantonCode must be a non-empty string');
 }
 if (typeof locale !== 'string' || locale.length === 0) {
  throw new Error('[jobsService] fetchJobsForCanton: locale must be a non-empty string');
 }

 // The national hub represents the whole inventory, including jobs outside
 // the popular canton subset and records without an assigned canton. One
 // locale index preserves the exact build snapshot used by its SEO metadata.
 if (cantonCode === AGGREGATE_CANTON_CODE) return fetchAllJobs(locale);

 // Kill switch. Shards ARE deployed (the flag is on); this is the one-character
 // revert if they ever stop serving — returning [] sends every caller straight
 // to the full-locale-index fallback without first eating a 404 per canton.
 if (!CANTON_SHARDS_ENABLED) {
  return [];
 }

 const db = await openCantonCacheDb();
 const cacheKey = cantonCacheKey(resolveCantonShardKey(cantonCode), locale);

 // No IDB available — straight GET, no cache.
 if (db === null) {
  const { jobs } = await fetchShardDirect(cantonCode, locale);
  return [...jobs];
 }

 const cached = await idbGet(db, cacheKey);

 // Cache hit with ETag → revalidate.
 if (cached && cached.etag) {
  try {
   const result = await revalidateWithEtag(cantonCode, locale, cached.etag);
   if (result.status === 304) {
    return [...cached.jobs];
   }
   const fresh: CantonCacheRecord = {
    cacheKey,
    cantonCode,
    locale,
    etag: result.etag ?? null,
    fetchedAt: Date.now(),
    jobs: result.jobs ?? [],
   };
   await idbPut(db, fresh);
   return [...fresh.jobs];
  } catch (err: unknown) {
   // Network failure on revalidate → serve stale cache (bounded staleness
   // is preferred to a broken UI).
   // eslint-disable-next-line no-console
   console.warn('[jobsService] revalidate failed, serving stale cache', err);
   return [...cached.jobs];
  }
 }

 // Cache miss (or cached without ETag) → fresh GET.
 const { jobs, etag } = await fetchShardDirect(cantonCode, locale);
 const record: CantonCacheRecord = {
  cacheKey,
  cantonCode,
  locale,
  etag,
  fetchedAt: Date.now(),
  jobs,
 };
 await idbPut(db, record);
 return [...jobs];
}

/**
 * Fetch multiple canton shards in parallel and concatenate the results.
 *
 * @param cantonCodes  List of canton codes to fetch in parallel. Defaults to
 *                     {@link DEFAULT_AGGREGATE_CANTONS} (`['TI','GR','VS']`)
 *                     for backward-compat with the legacy "Italian-speaking
 *                     cantons" SPA behavior.
 * @param options      Optional flags. Set `deduplicate: true` to drop jobs
 *                     whose fingerprint (`fingerprint` field, falling back to
 *                     `id`, then `url`) appears more than once across shards.
 *
 * Each shard is fetched independently — a partial failure on one canton does
 * NOT abort the others (Promise.allSettled-style behavior). Failed shards log
 * a warning and contribute 0 jobs to the result.
 */
export async function fetchAggregatedJobs(
 cantonCodes: ReadonlyArray<string> = DEFAULT_AGGREGATE_CANTONS,
 locale: Locale = 'it',
 options: FetchAggregatedJobsOptions = {},
): Promise<Job[]> {
 const settled = await Promise.allSettled(
  cantonCodes.map((code) => fetchJobsForCanton(code, locale)),
 );
 const merged: Job[] = [];
 settled.forEach((result, idx) => {
  if (result.status === 'fulfilled') {
   merged.push(...result.value);
  } else {
   // eslint-disable-next-line no-console
   console.warn(
    `[jobsService] aggregated fetch failed for canton "${cantonCodes[idx]}"`,
    result.reason,
   );
  }
 });
 if (!options.deduplicate) {
  return merged;
 }
 const seen = new Set<string>();
 const deduped: Job[] = [];
 for (const job of merged) {
  const fp = jobFingerprint(job);
  if (fp === null) {
   // Cannot fingerprint — keep it (better duplicate than data loss).
   deduped.push(job);
   continue;
  }
  if (seen.has(fp)) continue;
  seen.add(fp);
  deduped.push(job);
 }
 return deduped;
}

/**
 * D11 — referrer-aware default canton resolution.
 *
 * Returns:
 *   - `'TI'` when `document.referrer` contains the substring `'frontaliere'`
 *     (the visitor came from the Italian-speaking frontaliere funnel and
 *     should land on the Ticino shard immediately).
 *   - {@link AGGREGATE_CANTON_CODE} otherwise (uncertain intent → load the
 *     multi-canton aggregate shard).
 *
 * The decision is cached in `sessionStorage` so subsequent in-session
 * navigations stay stable even after the referrer is lost (e.g. after a
 * client-side route push). Falls back to live evaluation when sessionStorage
 * is unavailable.
 */
export function getDefaultCantonForVisit(): string {
 // SSR / non-DOM environment: aggregate is the safe default.
 if (typeof window === 'undefined' || typeof document === 'undefined') {
  return AGGREGATE_CANTON_CODE;
 }

 // Try cached decision first.
 try {
  const cached = window.sessionStorage?.getItem(SESSION_DEFAULT_CANTON_KEY);
  if (cached) return cached;
 } catch {
  // sessionStorage blocked — fall through to live eval.
 }

 const referrer = typeof document.referrer === 'string' ? document.referrer : '';
 const decision = referrer.toLowerCase().includes('frontaliere')
  ? 'TI'
  : AGGREGATE_CANTON_CODE;

 try {
  window.sessionStorage?.setItem(SESSION_DEFAULT_CANTON_KEY, decision);
 } catch {
  // Ignore — quota / disabled storage; decision stays correct for this call.
 }
 return decision;
}

// --------------------------------------------------------------------------
// Backward-compat: locale-flattened jobs loader
// --------------------------------------------------------------------------

/**
 * The whole locale inventory: listing fields of every canton, no descriptions.
 * Read from the compact browser catalogue (services/jobBoardCatalog.ts), or
 * from `/data/jobs-{locale}-index.json` when that one is missing or unreadable.
 * Authoritative inventory for the national board, and a final fallback when
 * a canton shard is unavailable. Detail (descriptions) is never needed here
 * — the detail view lazy-fetches `job-detail/{id}.json`. The full
 * `jobs-{locale}.json` monolith is no longer emitted (its prose duplicated
 * job-detail); the master `/data/jobs.json` (88 MB with all *ByLocale fields)
 * lives in `public/data/` for build-plugin consumers and is stripped from
 * `dist/` by `jobsJsonDistCleanupPlugin`. Bypasses the IDB cache entirely.
 */
const localeIndexCache = new Map<Locale, { expiresAt: number; request: Promise<Job[]> }>();
const LOCALE_INDEX_MEMORY_TTL_MS = 60_000;

/** Null on any miss, so the caller reads the index instead. */
async function fetchJobBoardCatalog(locale: Locale): Promise<Job[] | null> {
 try {
  const res = await fetch(cdnDataUrl(`/data/${jobBoardCatalogFileName(locale)}`));
  if (!res.ok) return null;
  return await decodeJobBoardCatalog(await parseJsonResponse(res));
 } catch (error: unknown) {
  // eslint-disable-next-line no-console
  console.warn('[jobsService] compact catalogue unusable, reading the index', error);
  return null;
 }
}

async function fetchJobIndex(locale: Locale): Promise<Job[]> {
 const res = await fetch(cdnDataUrl(`/data/jobs-${locale}-index.json`));
 if (!res.ok) throw new Error(`[jobsService] fetchAllJobs(${locale}): HTTP ${res.status}`);
 const data = await parseJsonResponse(res);
 if (!Array.isArray(data)) {
  throw new Error(`[jobsService] fetchAllJobs(${locale}): payload is not an array`);
 }
 return data as Job[];
}

export function fetchAllJobs(locale: Locale): Promise<Job[]> {
 const cached = localeIndexCache.get(locale);
 if (cached && cached.expiresAt > Date.now()) return cached.request;

 const entry = {
  expiresAt: Infinity,
  request: fetchJobBoardCatalog(locale).then(async (catalog) => {
   const jobs = catalog ?? await fetchJobIndex(locale);
   entry.expiresAt = Date.now() + LOCALE_INDEX_MEMORY_TTL_MS;
   return jobs;
  }).catch((error) => {
   localeIndexCache.delete(locale);
   throw error;
  }),
 };
 localeIndexCache.set(locale, entry);
 return entry.request;
}

/**
 * Ids of the postings that are live, a few hundred KB instead of the inventory.
 * Throws on anything incomplete: a missing list must never read as «expired».
 */
export async function fetchActiveJobIds(): Promise<Set<string>> {
 const res = await fetch(cdnDataUrl('/data/jobs-active-ids.json'));
 if (!res.ok) throw new Error(`[jobsService] fetchActiveJobIds: HTTP ${res.status}`);
 const data = await parseJsonResponse(res) as { schemaVersion?: unknown; total?: unknown; ids?: unknown } | null;
 if (data?.schemaVersion !== 1 || !Array.isArray(data.ids) || data.ids.length === 0 || data.total !== data.ids.length) {
  throw new Error('[jobsService] fetchActiveJobIds: unexpected payload');
 }
 return new Set(data.ids as string[]);
}

const pendingJobDetails = new Map<string, Promise<unknown>>();
const cachedJobDetails = new Map<string, unknown>();
const JOB_DETAIL_CACHE_MAX = 50;

export function fetchJobDetailData(jobId: string): Promise<unknown> {
 if (cachedJobDetails.has(jobId)) return Promise.resolve(cachedJobDetails.get(jobId));
 const pending = pendingJobDetails.get(jobId);
 if (pending) return pending;

 const request = fetch(cdnDataUrl(`/data/job-detail/${jobId}.json`)).then(async response => {
  if (!response.ok) throw new Error(`[jobsService] job detail: HTTP ${response.status}`);
  const detail: unknown = await response.json();
  if (cachedJobDetails.size >= JOB_DETAIL_CACHE_MAX) {
   const oldest = cachedJobDetails.keys().next().value;
   if (oldest !== undefined) cachedJobDetails.delete(oldest);
  }
  cachedJobDetails.set(jobId, detail);
  return detail;
 }).finally(() => {
  pendingJobDetails.delete(jobId);
 });
 pendingJobDetails.set(jobId, request);
 return request;
}

/**
 * Scope a job array to a canton, preserving the input when the canton is
 * {@link AGGREGATE_CANTON_CODE}. Used by JobBoard's legacy-fallback path:
 * when the per-canton shard 404s and we load the locale-wide monolith
 * (`/data/jobs-{locale}.json`, ~13 MB, all 26 cantons mixed), this filter
 * prevents the TI-dominant payload from leaking into non-TI canton SERPs.
 *
 * URL group codes (`BASILEA` → BL+BS, `APPENZELLO` → AI+AR) are expanded
 * to their BFS members before matching, since `job.canton` always carries
 * the real BFS code (BL/BS/AI/AR), never the URL group key. Without the
 * expansion, `/cerca-lavoro-basilea/` would render an empty SERP because
 * no row has `canton === 'BASILEA'`.
 *
 * Pure / side-effect free → unit-testable without DOM or network.
 */
export function scopeJobsToCanton<T extends { canton?: string | null }>(
 jobs: ReadonlyArray<T>,
 targetCanton: string,
): T[] {
 if (targetCanton === AGGREGATE_CANTON_CODE) return jobs.slice();
 const members = expandCantonGroup(targetCanton);
 if (members.length === 0) return [];
 if (members.length === 1) {
  const only = members[0];
  return jobs.filter((j) => j.canton === only);
 }
 const memberSet = new Set(members);
 return jobs.filter((j) => typeof j.canton === 'string' && memberSet.has(j.canton));
}

// --------------------------------------------------------------------------
// Internals
// --------------------------------------------------------------------------

function jobFingerprint(job: Job): string | null {
 const fp = job['fingerprint'];
 if (typeof fp === 'string' && fp.length > 0) return fp;
 const id = job['id'];
 if (typeof id === 'string' && id.length > 0) return id;
 if (typeof id === 'number') return String(id);
 const url = job['url'];
 if (typeof url === 'string' && url.length > 0) return url;
 return null;
}
