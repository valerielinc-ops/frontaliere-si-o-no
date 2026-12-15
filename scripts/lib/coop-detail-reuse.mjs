/**
 * Coop: read a vacancy's detail page only when the vacancy is new or changed.
 *
 * Prospective's listing (the feed `update-coop-jobs.mjs` already reads to
 * discover every vacancy) carries `last_modification_timestamp` and the whole
 * vacancy row. A record published by a previous run is reusable, without
 * touching its detail page, when ALL of these hold:
 *
 *   - it carries the revision stamp this run wrote when it last read the page
 *     (`_sourceRevision`), and the listing row still has the same
 *     `last_modification_timestamp` and the same content hash;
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
 * failed read never produces a stamp and is retried by the next run.
 *
 * The listing body is deliberately NOT turned into the published body: the
 * JSON-LD description is rendered by the source from the listing fields plus
 * per-employer headings and a contact block, and the page facts that
 * `composeCoopFamilyDescription` adds exist only in the HTML.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fetchCoopDetailHtml, parseCoopDetailHtml } from './coop-job-parser.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';

export const COOP_REVISION_FIELD = '_sourceRevision';
export const COOP_DEFAULT_REFRESH_DAYS = 14;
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
 */
export function coopListingRevision(row) {
  const modifiedAt = String(row?.last_modification_timestamp || '').trim();
  if (!modifiedAt || !Number.isFinite(Date.parse(modifiedAt))) return null;
  const { last_modification_timestamp: _ignored, ...rest } = row;
  return { modifiedAt, contentHash: sha1(stableStringify(rest)).slice(0, 16) };
}

/** Hash of the files whose output the stored records embody. */
export function coopCodeRevision(files) {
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
export function coopRotationTtlMs(url, refreshDays) {
  return refreshDays * DAY_MS * (0.5 + 0.5 * rotationFraction(url));
}

/**
 * The part of a stored description that is the vacancy text, without the
 * scaffold `update-coop-jobs.mjs` writes around it; injected so this module
 * does not import the runner.
 */
function storedBodyMeetsFloor(job, storedBody) {
  return meetsSourceBodyFloor(storedBody(job?.description || ''));
}

/**
 * Why a stored record cannot stand in for a fresh read, or `''` when it can.
 */
function reuseBlocker(previous, revision, { codeRevision, nowMs, refreshDays, url, storedBody }) {
  const stamp = previous?.[COOP_REVISION_FIELD];
  if (!previous) return 'new';
  if (!stamp || typeof stamp !== 'object') return 'unstamped';
  if (stamp.codeRevision !== codeRevision) return 'code';
  if (stamp.modifiedAt !== revision.modifiedAt) return 'modified';
  if (stamp.contentHash !== revision.contentHash) return 'content';
  for (const field of ['title', 'slug', 'canton', 'location', 'company', 'url']) {
    if (!String(previous[field] || '').trim()) return `incomplete:${field}`;
  }
  if (Number(previous.crawlerMissStreak) > 0) return 'miss-streak';
  if (!storedBodyMeetsFloor(previous, storedBody)) return 'incomplete:body';
  const fetchedAt = Date.parse(String(stamp.fetchedAt || ''));
  if (!Number.isFinite(fetchedAt)) return 'incomplete:fetchedAt';
  if (nowMs - fetchedAt >= coopRotationTtlMs(url, refreshDays)) return 'rotation';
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
 * @returns {{ reuseUrls: Set<string>, fetchReasons: Map<string, string>, counts: Record<string, number> }}
 */
export function planCoopDetailFetches({
  urls,
  revisionByUrl,
  previousJobs,
  codeRevision,
  storedBody,
  nowMs = Date.now(),
  refreshDays = COOP_DEFAULT_REFRESH_DAYS,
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
    else reason = reuseBlocker(previousByUrl.get(url), revision, { codeRevision, nowMs, refreshDays, url, storedBody });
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

/**
 * Read the detail pages of `urls` with bounded concurrency. Each page is tried
 * up to `attempts` times, backing off between tries (the origin answers 503
 * above roughly 12 requests in flight, so `concurrency` stays at or below 12).
 *
 * @returns {Promise<Map<string, { html: string, parsed: object|null }>>} pages
 *   by URL; a URL whose every try failed is absent. `parsed` is the JSON-LD and
 *   page facts, or `null` when the last page read had no JobPosting.
 */
export async function prefetchCoopDetailPages(urls, {
  concurrency = 8,
  timeoutMs = 12000,
  attempts = 4,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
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
        const html = await fetchCoopDetailHtml(url, timeoutMs, fetchImpl);
        if (html !== null) {
          const parsed = parseCoopDetailHtml(html);
          last = { html, parsed };
          if (parsed) break;
        }
        // Back off only when the read itself failed or had no JobPosting,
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
export function buildCoopRevisionStamp(revision, { codeRevision, fetchedAt }) {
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
    const fetchedAt = Date.parse(job?.[COOP_REVISION_FIELD]?.fetchedAt || '');
    if (!Number.isFinite(fetchedAt)) continue;
    stamped += 1;
    const age = Math.max(0, nowMs - fetchedAt);
    if (age > oldestMs) oldestMs = age;
    if (refreshDays > 0 && age >= refreshDays * DAY_MS) olderThanWindow += 1;
  }
  return { stamped, olderThanWindow, oldestDays: Math.round((oldestMs / DAY_MS) * 10) / 10 };
}
