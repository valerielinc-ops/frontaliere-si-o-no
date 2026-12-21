/**
 * Detail reuse: read a vacancy's detail page only when it is new or changed.
 *
 * Contract shared by every crawler whose listing says when a vacancy last
 * changed (Prospective `last_modification_timestamp` for Coop and its family,
 * SmartRecruiters `releasedDate`, Workday `postedOn`, ...). A record published
 * by a previous run is reusable, without touching its detail page, when ALL of
 * these hold:
 *
 *   - it carries the revision stamp this module wrote when it last read the
 *     page (`_sourceRevision`), and the listing still reports the same
 *     modification time and the same content hash;
 *   - the code that builds the record is unchanged (`codeRevision`), so a
 *     parser fix is never held back by reused records;
 *   - it is complete (title, slug, canton, location, company, a body that
 *     clears the source-body floor, no pending miss streak);
 *   - its rotation deadline has not passed: every record is read again at
 *     least every `refreshDays` days, staggered by a hash of the URL so the
 *     re-reads spread over the window instead of landing on one run.
 *
 * Anything else is read again, which is what every run did before. The stamp
 * is written only after a detail page cleared the source-body gate, so a
 * failed read never produces a stamp and is retried by the next run. A crawler
 * without a revision source simply does not call this module and behaves as
 * before: a reuse is never granted without proof.
 *
 * `CRAWLER_DETAIL_REUSE=0` turns the reuse off for every crawler that has it;
 * `resolveRefreshDays` also takes a per-crawler default and env override.
 *
 * Coop's listing body is deliberately NOT turned into the published body: the
 * JSON-LD description is rendered by the source from the listing fields plus
 * per-employer headings and a contact block, and the page facts that
 * `composeCoopFamilyDescription` adds exist only in the HTML.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { explicitExpiredRouteOwnersFor } from './published-slug-stability.mjs';

export const DETAIL_REVISION_FIELD = '_sourceRevision';
export const DEFAULT_DETAIL_REFRESH_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

function sha1(value) {
  return crypto.createHash('sha1').update(value).digest('hex');
}

/** JSON with sorted object keys: equal rows hash equal whatever the key order. */
export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * Revision of one listing row: the source's own modification timestamp and a
 * hash of everything else the row says (so an edit that did not move the
 * timestamp still changes the revision). Returns `null` for a row without a
 * usable timestamp: nothing can then be proven unchanged.
 *
 * @param {object} row the listing row
 * @param {{ timestampField?: string, modifiedAtOf?: (row: object) => string }} [options]
 *   `timestampField` names the row field holding the modification time
 *   (default Prospective's `last_modification_timestamp`); `modifiedAtOf`
 *   reads it from a nested place and the field is then not stripped.
 */
export function listingRevision(row, { timestampField = 'last_modification_timestamp', modifiedAtOf } = {}) {
  const modifiedAt = String((modifiedAtOf ? modifiedAtOf(row) : row?.[timestampField]) || '').trim();
  if (!modifiedAt || !Number.isFinite(Date.parse(modifiedAt))) return null;
  const rest = { ...row };
  if (!modifiedAtOf) delete rest[timestampField];
  return { modifiedAt, contentHash: sha1(stableStringify(rest)).slice(0, 16) };
}

/** Hash of the files whose output the stored records embody. */
export function detailCodeRevision(files) {
  const hash = crypto.createHash('sha1');
  for (const file of [...files].sort()) {
    hash.update(`${file}\0`);
    try {
      hash.update(fs.readFileSync(file));
    } catch {
      hash.update('<unreadable>');
    }
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

/** Position of a URL inside the refresh window, in [0, 1). */
function rotationFraction(url) {
  return parseInt(sha1(String(url)).slice(0, 8), 16) / 0x100000000;
}

/** How long a record may go unread: between half the window and the window. */
export function rotationTtlMs(url, refreshDays) {
  return refreshDays * DAY_MS * (0.5 + 0.5 * rotationFraction(url));
}

/**
 * The part of a stored description that is the vacancy text, without the
 * scaffold the crawler writes around it; injected so this module does not
 * import any runner.
 */
function storedBodyMeetsFloor(job, storedBody) {
  return meetsSourceBodyFloor(storedBody(job?.description || ''));
}

/**
 * Why a stored record cannot stand in for a fresh read, or `''` when it can.
 */
export const DEFAULT_REQUIRED_FIELDS = ['title', 'slug', 'canton', 'location', 'company', 'url'];

function reuseBlocker(previous, revision, { codeRevision, nowMs, refreshDays, url, storedBody, requiredFields }) {
  const stamp = previous?.[DETAIL_REVISION_FIELD];
  if (!previous) return 'new';
  if (!stamp || typeof stamp !== 'object') return 'unstamped';
  if (stamp.codeRevision !== codeRevision) return 'code';
  if (stamp.modifiedAt !== revision.modifiedAt) return 'modified';
  if (stamp.contentHash !== revision.contentHash) return 'content';
  for (const field of requiredFields) {
    if (!String(previous[field] || '').trim()) return `incomplete:${field}`;
  }
  if (Number(previous.crawlerMissStreak) > 0) return 'miss-streak';
  if (!storedBodyMeetsFloor(previous, storedBody)) return 'incomplete:body';
  const fetchedAt = Date.parse(String(stamp.fetchedAt || ''));
  if (!Number.isFinite(fetchedAt)) return 'incomplete:fetchedAt';
  if (nowMs - fetchedAt >= rotationTtlMs(url, refreshDays)) return 'rotation';
  return '';
}

/**
 * Split the discovered URLs into the ones whose stored record is reused and
 * the ones whose detail page is read.
 *
 * @param {object} input
 * @param {string[]} input.urls                discovered detail URLs
 * @param {Record<string, {modifiedAt: string, contentHash: string}>} input.revisionByUrl
 * @param {object[]} input.previousJobs        records of the previous run's slice
 * @param {string} input.codeRevision
 * @param {(description: string) => string} input.storedBody
 * @param {number} [input.nowMs]
 * @param {number} [input.refreshDays]         0 turns reuse off
 * @param {string[]} [input.requiredFields]    fields a stored record must carry to stand in
 * @returns {{ reuseUrls: Set<string>, fetchReasons: Map<string, string>, counts: Record<string, number> }}
 */
export function planDetailFetches({
  urls,
  revisionByUrl,
  previousJobs,
  codeRevision,
  storedBody,
  nowMs = Date.now(),
  refreshDays = DEFAULT_DETAIL_REFRESH_DAYS,
  requiredFields = DEFAULT_REQUIRED_FIELDS,
}) {
  const previousByUrl = new Map();
  for (const job of Array.isArray(previousJobs) ? previousJobs : []) {
    if (job?.url && !previousByUrl.has(job.url)) previousByUrl.set(job.url, job);
  }
  const reuseUrls = new Set();
  const fetchReasons = new Map();
  const counts = {};
  const bump = (key) => { counts[key] = (counts[key] || 0) + 1; };
  for (const url of urls) {
    const revision = revisionByUrl?.[url];
    let reason;
    if (!(refreshDays > 0)) reason = 'reuse-disabled';
    else if (!revision) reason = 'no-source-revision';
    else reason = reuseBlocker(previousByUrl.get(url), revision, { codeRevision, nowMs, refreshDays, url, storedBody, requiredFields });
    if (reason) {
      fetchReasons.set(url, reason);
      bump(reason.startsWith('incomplete:') ? 'incomplete' : reason);
    } else {
      reuseUrls.add(url);
      bump('reused');
    }
  }
  return { reuseUrls, fetchReasons, counts };
}

/** Let the event loop run one macrotask turn (timers, I/O callbacks, GC finalization). */
export const yieldToEventLoop = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Run `worker(item)` over `items` with at most `concurrency` in flight, and
 * give the event loop a macrotask turn after every item.
 *
 * Why the turn: once the pages are prefetched, a per-vacancy pass is pure
 * CPU on data already in memory, so a plain `await worker(item)` loop is one
 * unbroken microtask run for the whole set. V8 keeps every object a `WeakRef`
 * dereferenced alive until that run ends and jsdom (the Coop parsers) uses
 * them, so the heap grew by about 1.9 MB of LIVE memory per vacancy: 4.1 GB at
 * 1.800 vacancies, 6 GB and a fatal `Reached heap limit` on the 2.138 of the
 * first full Coop run after the reuse landed (measured 2026-12-15, live heap
 * after a forced gc; it dropped to 0.6 GB as soon as the loop reached an
 * item that awaited the network). Before the prefetch each item awaited its
 * own request, which is what supplied the turn.
 *
 * @template T
 * @param {T[]} items
 * @param {(item: T, index: number) => Promise<void>} worker
 * @param {{ concurrency?: number }} [options]
 */
export async function runPool(items, worker, { concurrency = 8 } = {}) {
  let cursor = 0;
  async function lane() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index], index);
      await yieldToEventLoop();
    }
  }
  const lanes = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(Array.from({ length: items.length === 0 ? 0 : lanes }, lane));
}

/**
 * Read the detail pages of `urls` with bounded concurrency. Each page is tried
 * up to `attempts` times, backing off between tries (the origin answers 503
 * above roughly 12 requests in flight, so `concurrency` stays at or below 12).
 *
 * @param {string[]} urls
 * @param {object} options
 * @param {(url: string, timeoutMs: number, fetchImpl: typeof fetch) => Promise<string|null>} options.fetchHtml
 *   the crawler's own page read: the HTML, or `null` when the read failed
 * @param {(html: string) => object|null} options.parseHtml
 *   the crawler's own page parse: `null` when the page has no usable posting
 * @returns {Promise<Map<string, { html: string, parsed: object|null }>>} pages
 *   by URL; a URL whose every try failed is absent. `parsed` is what
 *   `parseHtml` returned for the last page read.
 */
export async function prefetchDetailPages(urls, {
  fetchHtml,
  parseHtml,
  concurrency = 8,
  timeoutMs = 12000,
  attempts = 4,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (typeof fetchHtml !== 'function' || typeof parseHtml !== 'function') {
    throw new TypeError('prefetchDetailPages needs fetchHtml and parseHtml');
  }
  const pages = new Map();
  const queue = [...urls];
  const workers = Math.min(Math.max(1, Math.min(12, concurrency)), Math.max(1, queue.length));
  let cursor = 0;
  async function worker() {
    while (cursor < queue.length) {
      const url = queue[cursor];
      cursor += 1;
      let last = null;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        const html = await fetchHtml(url, timeoutMs, fetchImpl);
        if (html !== null) {
          const parsed = parseHtml(html);
          last = { html, parsed };
          if (parsed) break;
        }
        // Back off only when the read itself failed or had no posting,
        // e.g. a 503 under load.
        if (attempt + 1 < attempts) await sleep(400 * (attempt + 1));
      }
      if (last) pages.set(url, last);
    }
  }
  await Promise.all(Array.from({ length: queue.length === 0 ? 0 : workers }, worker));
  return pages;
}

/** Build the stamp a record gets when its detail page has just been read. */
export function buildRevisionStamp(revision, { codeRevision, fetchedAt }) {
  return {
    modifiedAt: revision.modifiedAt,
    contentHash: revision.contentHash,
    codeRevision,
    fetchedAt,
  };
}

const ROUTE_IDENTITY_FIELDS = [
  'slug',
  'slugByLocale',
  'previousSlugs',
  'previousSlugsByLocale',
  'previousSlugCantonByLocale',
  'routeOwners',
  'slugDisambiguator',
];

/**
 * A reused vacancy keeps the routes it published. The locale hardener runs on
 * the whole file before this pass and may re-derive a slug from a company name
 * that moved since the slug was minted; a rebuilt job is protected from that by
 * `restoreExistingSlugIdentity`, a reused one never went through it.
 */
export function restoreStoredRouteIdentity(job, previous) {
  if (!previous) return;
  for (const field of ROUTE_IDENTITY_FIELDS) {
    if (previous[field] === undefined) delete job[field];
    else job[field] = structuredClone(previous[field]);
  }
  const routeOwnerEvidence = explicitExpiredRouteOwnersFor(previous);
  if (routeOwnerEvidence.invalid.length > 0) {
    const error = new Error('restoreStoredRouteIdentity: malformed route-owner evidence cannot be restored');
    error.code = 'UNRESOLVED_ROUTE_OWNERSHIP';
    throw error;
  }
  if (routeOwnerEvidence.owners.length > 0) job.routeOwners = structuredClone(routeOwnerEvidence.owners);
  else delete job.routeOwners;
  for (const field of ['routeOwnerLocale', 'routeOwnerSlug', 'routeOwnerPath', 'routeOwnerCanton']) delete job[field];
}

/**
 * How many stamped records were last read from their detail page `refreshDays`
 * or more ago. The rotation keeps this at 0 after every run: a value above 0 in
 * the run log means a record outlived its window.
 *
 * @param {object[]} jobs records of this run's slice
 * @param {{ nowMs: number, refreshDays: number }} options
 * @returns {{ stamped: number, olderThanWindow: number, oldestDays: number }}
 */
export function summarizeStampAge(jobs, { nowMs, refreshDays }) {
  let stamped = 0;
  let olderThanWindow = 0;
  let oldestMs = 0;
  for (const job of jobs || []) {
    const fetchedAt = Date.parse(job?.[DETAIL_REVISION_FIELD]?.fetchedAt || '');
    if (!Number.isFinite(fetchedAt)) continue;
    stamped += 1;
    const age = Math.max(0, nowMs - fetchedAt);
    if (age > oldestMs) oldestMs = age;
    if (refreshDays > 0 && age >= refreshDays * DAY_MS) olderThanWindow += 1;
  }
  return { stamped, olderThanWindow, oldestDays: Math.round((oldestMs / DAY_MS) * 10) / 10 };
}

/**
 * Refresh window of one crawler, in days (0 = reuse off). Precedence: the global
 * switch `CRAWLER_DETAIL_REUSE=0`, then the crawler's own env variable, then the
 * crawler's `defaultDays` (its adapter's `detailRefreshDays`), then 14. An
 * unparsable or negative value falls back to the default instead of turning the
 * reuse on or off by accident.
 *
 * @param {{ env?: Record<string, string|undefined>, envName?: string, defaultDays?: number }} [options]
 */
export function resolveRefreshDays({ env = process.env, envName = '', defaultDays = DEFAULT_DETAIL_REFRESH_DAYS } = {}) {
  if (env.CRAWLER_DETAIL_REUSE === '0') return 0;
  const fallback = Number.isFinite(defaultDays) && defaultDays >= 0 ? defaultDays : DEFAULT_DETAIL_REFRESH_DAYS;
  const raw = envName ? env[envName] : undefined;
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/** The plan line of a run: how many were reused, how many read, and why. */
export function formatReusePlan(label, plan, { refreshDays, codeRevision }) {
  const reasons = Object.entries(plan.counts)
    .filter(([key]) => key !== 'reused')
    .map(([key, n]) => `${key}=${n}`)
    .join(', ') || 'none';
  return `♻️  ${label} detail reuse: ${plan.reuseUrls.size} reused, ${plan.fetchReasons.size} to read `
    + `(${reasons}; refresh window ${refreshDays}d, code ${codeRevision})`;
}

/** The result line of a run, with the age invariant (`olderThanWindow` must be 0). */
export function formatReuseResult(label, { reused, read }, age, refreshDays) {
  return `♻️  ${label} detail reuse result: ${reused} reused, ${read} read; `
    + `stamped records ${age.stamped}, older than the ${refreshDays}d window ${age.olderThanWindow}, oldest ${age.oldestDays}d`;
}
