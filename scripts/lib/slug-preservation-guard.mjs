/**
 * scripts/lib/slug-preservation-guard.mjs
 *
 * Makes losing a `previousSlug` impossible BY CONSTRUCTION, at the one place
 * every job slice has to pass through to become durable: the atomic write.
 *
 * ── Why this exists (issue #5157) ────────────────────────────────────────
 *
 * A lost previousSlug is a lost redirect: an URL Google already indexed
 * starts answering 404, and the organic traffic that URL had earned is gone.
 * It is the kind of loss nobody notices until it is irrecoverable.
 *
 * Before this module, slug history was protected by CONVENTION: crawlers were
 * expected to call `addPreviousSlugForLocale` / `captureLostSlugs`
 * (scripts/lib/dedicated-crawler-common.mjs) before overwriting a slug, and
 * those helpers journal into scripts/lib/slug-history-journal.mjs. The
 * convention worked exactly as well as conventions ever do. The recovery
 * workflow's 24h tripwire fired at 79 losses against a threshold of 10,
 * spread thinly across 21 commits and a dozen different crawlers — the
 * signature of a rule many authors independently forget, not of one broken
 * commit.
 *
 * The concrete bypass behind #5157: a slice can be rewritten from freshly
 * crawled jobs WITHOUT the old job's state ever reaching a journaling helper.
 * When the merge-with-existing step does not match a job (or is skipped
 * entirely), the fresh record simply replaces the old one. Observed on
 * banca-cler.json job `company-sbman6` in commit 8b8b68208b:
 *
 *     BEFORE  slugByLocale = { it: <it-slug>,
 *                              en: individual-customer-advisor-lugano-…,
 *                              de: individueller-kundenberater-lugano-…,
 *                              fr: conseiller-client-individuel-lugano-… }
 *     AFTER   slugByLocale = { it: <it-slug>, en: <it-slug>,
 *                              de: <it-slug>, fr: <it-slug> }
 *
 * Three live, indexed, translated URLs vanished. `previousSlugs` was never
 * touched, so nothing in the previousSlugs-focused tooling could see it: the
 * loss was in the ACTIVE slug fields. No journal helper was called, so there
 * was no journal entry either — the loss was silent by construction.
 *
 * ── What this module does ────────────────────────────────────────────────
 *
 * It refuses to let a slice write DROP a slug. On every write to
 * `data/jobs/by-crawler/*.json` it diffs the payload against the version
 * already on disk and, for every job present in both, re-captures any slug
 * that was reachable before (active or archived) but is not reachable after —
 * into `previousSlugsByLocale` under the locale it belonged to, journaled as
 * a `restore` mutation.
 *
 * That inverts the failure mode. Forgetting to journal is no longer a silent
 * SEO loss; it is a `restore` event with the offending writer's file path
 * attached. The rule is enforced at the boundary instead of asked for at ~40
 * call sites, which is what `writeJsonAtomic` itself already does for
 * atomicity ("Keeping it in one module makes the atomic guarantee impossible
 * to drift away from by copy-paste" — same argument, same chokepoint).
 *
 * Deliberately NOT resurrected:
 *   - slugs on the decontamination denylist (data/prev-slug-restore-denylist.json)
 *     — those were removed on purpose (#4055/#4056) and restoring them would
 *     re-inject the exact poison the decontamination deleted;
 *   - flat routes evicted past GUARD_LEGACY_HARD_CAP, each with a warning;
 *   - cap-evicted slugs with no current GSC evidence — those remain ordinary
 *     LRU history. A slug in `data/gsc-job-urls.json` or
 *     `data/gsc-orphan-job-slugs.json` outranks an unindexed history entry.
 *
 * Escape hatch: scripts that delete slug history ON PURPOSE (decontamination,
 * denylist building) set SLUG_PRESERVATION_GUARD=off for their own process.
 */
import fs from 'node:fs';
import path from 'node:path';
import { activeJobEmittedRouteSlugsForLocale } from './active-job-route-slug.mjs';
import { resolveJobDiffKey } from './job-match-key.mjs';
import { recordSlugMutation } from './slug-history-journal.mjs';

/** Locales carrying their own slug bucket. Mirrors dedicated-crawler-common's
 *  LOCALES, duplicated here on purpose: this module must stay a leaf so the
 *  atomic writer can import it without an import cycle. */
const LOCALES = ['it', 'en', 'de', 'fr'];

/** Per-locale previousSlugs cap. Mirrors DEFAULT_PREV_SLUG_CAP. */
export const GUARD_PER_LOCALE_CAP = 20;

/** Flat legacy `previousSlugs` cap — scales with the number of locale buckets
 *  it unions (issue #3630/#3587: capping the union at the single-locale value
 *  collapsed the flat array the instant any per-locale capture fired). */
export const GUARD_LEGACY_CAP = GUARD_PER_LOCALE_CAP * LOCALES.length;

/**
 * Hard ceiling of the flat `previousSlugs`. Past GUARD_LEGACY_CAP the list may
 * still grow, because an entry no bucket holds is the only record of its route
 * (#20768); this is where the growth ends. Up to here no flat-only route is
 * evicted for space; beyond it the oldest leaves, with a `::warning`. Measured
 * on 2026-12-23: 34,445 jobs, 2 above 80, longest list 81.
 */
export const GUARD_LEGACY_HARD_CAP = 200;

/** Routes that left a list above GUARD_LEGACY_HARD_CAP in this process. */
const _hardCapEvictions = [];

/** @returns {{ jobId: string, file: string, slug: string }[]} */
export function flatHardCapEvictions() {
  return _hardCapEvictions.map((eviction) => ({ ...eviction }));
}

/** Test seam: forget the evictions of previous writes. */
export function _resetFlatHardCapEvictions() {
  _hardCapEvictions.length = 0;
}

/** Only slices under this directory are guarded — the same surface
 *  `scripts/scan-prev-slug-losses.mjs` monitors, so the guard and the
 *  tripwire can never disagree about what counts as a loss. */
const GUARDED_DIR = path.join('data', 'jobs', 'by-crawler');

let _denylistCache = null;
const _gscIndexedSlugsByRoot = new Map();

function normalize(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/** Same key shape as backfill-prev-slugs-from-loss-events.mjs's denylistKey. */
export function denylistKey(file, slug) {
  return `${file}\u0000${slug}`;
}

/**
 * Load data/prev-slug-restore-denylist.json — slugs deleted ON PURPOSE that
 * must never be restored. Read directly (not imported from the backfill
 * script) to keep this module a dependency-light leaf.
 *
 * @param {string} root repository root
 * @returns {Set<string>} denylistKey(file, slug) entries
 */
export function loadGuardDenylist(root) {
  if (_denylistCache) return _denylistCache;
  const file = path.join(root, 'data', 'prev-slug-restore-denylist.json');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`Missing previous-slug restore denylist at ${file}`, { cause: error });
    }
    throw new Error(`Cannot read previous-slug restore denylist at ${file}`, { cause: error });
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`Malformed previous-slug restore denylist at ${file}`, { cause: error });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.entries)
    || !parsed.entries.every((entry) => entry && typeof entry === 'object' && !Array.isArray(entry)
      && typeof entry.file === 'string' && entry.file.trim()
      && typeof entry.slug === 'string' && entry.slug.trim())) {
    throw new Error(`Invalid previous-slug restore denylist shape at ${file}`);
  }

  const set = new Set(parsed.entries.map((entry) => denylistKey(entry.file, entry.slug)));
  _denylistCache = set;
  return set;
}

/** Test seam: drop the memoized denylist. */
export function _resetDenylistCache() {
  _denylistCache = null;
}

function addIndexedUrlSlug(slugs, raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  let url;
  try {
    url = new URL(raw, 'https://frontaliereticino.ch');
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const encodedSlug = url.pathname.split('/').filter(Boolean).at(-1);
  if (!encodedSlug) return false;
  let slug;
  try {
    slug = decodeURIComponent(encodedSlug);
  } catch {
    return false;
  }
  const normalized = normalize(slug).normalize('NFC');
  if (!normalized) return false;
  slugs.add(normalized);
  return true;
}

/**
 * Load the GSC-known job URL suffixes once per repository root. The files are
 * intentionally read only when a writer is about to lose history, not on
 * every crawler write. If either snapshot is missing or malformed, pruning is
 * disabled for that write: absence of evidence is not proof of no indexing.
 */
export function loadGscIndexedSlugEvidence(root) {
  const rootPath = path.resolve(root);
  const cached = _gscIndexedSlugsByRoot.get(rootPath);
  if (cached) return cached;

  const slugs = new Set();
  let complete = true;
  const jobUrlsPath = path.join(rootPath, 'data', 'gsc-job-urls.json');
  const orphanSlugsPath = path.join(rootPath, 'data', 'gsc-orphan-job-slugs.json');
  try {
    const urls = JSON.parse(fs.readFileSync(jobUrlsPath, 'utf8'));
    if (!Array.isArray(urls)) complete = false;
    else for (const url of urls) {
      if (!addIndexedUrlSlug(slugs, url)) complete = false;
    }
  } catch {
    complete = false;
  }
  try {
    const orphanSlugs = JSON.parse(fs.readFileSync(orphanSlugsPath, 'utf8'));
    if (!Array.isArray(orphanSlugs)) complete = false;
    else {
      for (const slug of orphanSlugs) {
        if (typeof slug !== 'string') {
          complete = false;
          continue;
        }
        const normalized = normalize(slug).normalize('NFC');
        if (!normalized) {
          complete = false;
          continue;
        }
        slugs.add(normalized);
      }
    }
  } catch {
    complete = false;
  }

  const evidence = { slugs, complete };
  _gscIndexedSlugsByRoot.set(rootPath, evidence);
  return evidence;
}

/** Test seam: clear cached GSC URL evidence between isolated roots. */
export function _resetGscIndexedSlugsCache() {
  _gscIndexedSlugsByRoot.clear();
}

/**
 * Run synchronous `fn` with SLUG_PRESERVATION_GUARD forced 'off', restoring
 * whatever value the env var held before (even if `fn` throws). Scripts that
 * intentionally delete previousSlugs history (decontamination, denylist
 * `--clean`) call this around the specific `writeJsonAtomic` call, never as a
 * module-load-time assignment: a top-level `process.env.SLUG_PRESERVATION_GUARD
 * = 'off'` leaks into any test file that imports the module for a pure helper
 * and shares a vitest worker (`isolate: true` sandboxes module state, not the
 * live `process.env`) — silently disabling the guard for every other
 * slug-write test scheduled to that worker for the rest of the run.
 *
 * @param {() => any} fn
 * @returns {any} fn's return value
 */
export function withGuardOff(fn) {
  const prev = process.env.SLUG_PRESERVATION_GUARD;
  process.env.SLUG_PRESERVATION_GUARD = 'off';
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.SLUG_PRESERVATION_GUARD;
    else process.env.SLUG_PRESERVATION_GUARD = prev;
  }
}

/** True when `filePath` is a per-crawler job slice. */
export function isGuardedSlicePath(filePath) {
  const normalized = path.normalize(String(filePath || ''));
  return normalized.includes(GUARDED_DIR) && normalized.endsWith('.json');
}

/** Route identity includes locale: equal slug text under `/en/` and `/it/` is
 * still two independently reachable URLs. */
function slugRouteKey(locale, slug) {
  return JSON.stringify([locale, slug]);
}

/**
 * Every route a job can still serve, retaining separate locale routes when
 * their slug text is equal. A flat legacy slug is attributed to a real locale
 * when that same slug already has locale-specific storage.
 *
 * @param {object} job
 * @returns {Map<string, {slug: string, locale: string|null}>}
 */
function reachableSlugRoutes(job) {
  const out = new Map();
  const add = (slug, locale) => {
    const norm = normalize(slug);
    if (!norm) return;
    out.set(slugRouteKey(locale, norm), { slug: norm, locale });
  };

  add(job?.slug, 'it'); // Italian master route remains separate from non-IT descriptors.
  for (const locale of LOCALES) {
    for (const { slug } of activeJobEmittedRouteSlugsForLocale(job, locale)) add(slug, locale);
  }
  if (job?.previousSlugsByLocale && typeof job.previousSlugsByLocale === 'object') {
    for (const locale of LOCALES) {
      const arr = job.previousSlugsByLocale[locale];
      if (Array.isArray(arr)) for (const s of arr) add(s, locale);
    }
  }
  if (Array.isArray(job?.previousSlugs)) for (const s of job.previousSlugs) add(s, null);

  const localizedSlugs = new Set(
    [...out.values()].filter((route) => route.locale !== null).map((route) => route.slug),
  );
  for (const [key, route] of out) {
    if (route.locale === null && localizedSlugs.has(route.slug)) out.delete(key);
  }

  return out;
}

/**
 * Backwards-compatible slug-only view for diagnostics and callers that do not
 * need to distinguish equal slug text served under different locales.
 *
 * @param {object} job
 * @returns {Map<string, string|null>} slug → locale it is attributed to
 *          (null = unattributed / flat legacy entry)
 */
export function reachableSlugs(job) {
  const out = new Map();
  for (const { slug, locale } of reachableSlugRoutes(job).values()) {
    if (!out.has(slug) || (out.get(slug) === null && locale !== null)) out.set(slug, locale);
  }
  return out;
}

/** Slugs held by a bucket of a supported locale; a stray key serves no route. */
function bucketedSlugs(job) {
  return new Set(LOCALES.flatMap((locale) => priorBucket(job, locale)));
}

/**
 * Flat `previousSlugs` entries with no locale bucket. Each one is served under
 * all four locales (getPreviousSlugsForLocale), so it already covers every
 * localized route for that slug; bucketing it would narrow it to one.
 */
function flatOnlySlugs(job) {
  const bucketed = bucketedSlugs(job);
  const flat = Array.isArray(job?.previousSlugs) ? job.previousSlugs.map(normalize) : [];
  return new Set(flat.filter((slug) => slug && !bucketed.has(slug)));
}

/** The bucket `locale` occupied in the PREVIOUS on-disk version of a job. */
function priorBucket(beforeJob, locale) {
  const arr = locale === null
    ? beforeJob?.previousSlugs
    : beforeJob?.previousSlugsByLocale?.[locale];
  const out = [];
  if (Array.isArray(arr)) for (const s of arr) { const n = normalize(s); if (n) out.push(n); }
  return out;
}

/** Routes actively served by the prior version of a job (not its history). */
function activeSlugRoutes(job) {
  const out = new Map();
  const add = (slug, locale) => {
    const normalized = normalize(slug);
    if (normalized) out.set(slugRouteKey(locale, normalized), { slug: normalized, locale });
  };
  add(job?.slug, 'it');
  for (const locale of LOCALES) {
    for (const { slug } of activeJobEmittedRouteSlugsForLocale(job, locale)) add(slug, locale);
  }
  return out;
}

/**
 * Bank `slug` — a slug with PROVEN history, i.e. one the on-disk version could
 * already serve — into `bucket`, without letting the cap swallow it.
 *
 * Why this is not a plain `capSlugArray([slug, ...bucket], cap)` (issue #5229):
 * `capSlugArray` keeps the NEWEST `cap` entries, and a rescued slug is inserted
 * at the OLDEST position, so it was always the first entry evicted. Whenever
 * the destination bucket came out of the write at/over cap, the guard was a
 * guaranteed no-op that reported the benign-looking 'cap-trim' outcome — the
 * silent loss it exists to prevent, wearing the name of the one eviction that
 * is legitimate.
 *
 * A full bucket can explain an ordinary LRU eviction, but not the loss of a
 * slug that GSC still reports or that was the job's active route before this
 * write. Either replaces a non-indexed history item (or exceeds the soft cap
 * if every slot is evidence-backed). When instead the WRITE itself creates
 * pressure, a slug that was already serving outranks one that has never been
 * published: make room by dropping the newest unindexed entry this write
 * introduced.
 *
 * @param {Set<string>} [protectedActiveRoutes] active routes that must survive this write
 * @param {string|null} [bucketLocale] locale of the history bucket; null for the flat legacy mirror
 * @param {Set<string>|null} [bucketedSlugs] flat mirror only: slugs a locale bucket of the job also
 *   holds. Any other flat entry is the only record of its route, so it is never the victim of a full
 *   mirror: the mirror overflows its soft cap instead (issue #20768), up to GUARD_LEGACY_HARD_CAP.
 * @returns {{ next: string[], outcome: 'present'|'restored'|'cap-trim' }}
 */
function bankPreservingHistory(slug, bucket, prior, cap, gscEvidence, protectedActiveRoutes = new Set(), bucketLocale = null, bucketedSlugs = null) {
  const isGscIndexed = (value) => !gscEvidence.complete
    || gscEvidence.slugs.has(normalize(value).normalize('NFC'));
  const isProtectedActive = (value) => {
    const normalized = normalize(value);
    if (bucketLocale === null) {
      return LOCALES.some((locale) => protectedActiveRoutes.has(slugRouteKey(locale, normalized)));
    }
    return protectedActiveRoutes.has(slugRouteKey(bucketLocale, normalized));
  };
  const mustPreserve = isProtectedActive(slug);
  if (bucket.includes(slug)) return { next: bucket, outcome: 'present' };
  // Oldest-first position: a rescued slug is older than whatever is banked.
  if (bucket.length < cap) return { next: [slug, ...bucket], outcome: 'restored' };

  // A GSC URL or previously active route is not disposable merely because its
  // history bucket is full. Keep it by evicting the oldest entry with no GSC
  // evidence; if every entry is protected, let the proven route overflow the
  // soft cap. Current-GSC status is not required for an active route: the
  // active field itself proves that this URL was served before this write.
  // Protect every route active before the write, including one the payload
  // already moved into history, so later recaptures cannot evict it.
  if (prior.length >= cap) {
    if (!mustPreserve && !isGscIndexed(slug)) return { next: bucket, outcome: 'cap-trim' };
    const victimIndex = bucket.findIndex((candidate) => !isGscIndexed(candidate) && !isProtectedActive(candidate)
      && (bucketedSlugs === null || bucketedSlugs.has(normalize(candidate))));
    if (victimIndex < 0) return { next: [slug, ...bucket], outcome: 'restored' };
    const next = bucket.slice();
    next.splice(victimIndex, 1);
    return { next: [slug, ...next], outcome: 'restored' };
  }

  // The WRITE created the pressure. Make room by dropping the newest entry it
  // introduced: a slug that has never been published loses to one that was
  // already serving. A GSC-known entry is never selected as the victim.
  const priorSet = new Set(prior);
  for (let i = bucket.length - 1; i >= 0; i--) {
    if (priorSet.has(bucket[i])) continue; // proven history — never sacrificed
    if (isGscIndexed(bucket[i])) continue;
    if (isProtectedActive(bucket[i])) continue;
    const next = bucket.slice();
    next.splice(i, 1);
    return { next: [slug, ...next], outcome: 'restored' };
  }
  if (mustPreserve || isGscIndexed(slug)) return { next: [slug, ...bucket], outcome: 'restored' };
  return { next: bucket, outcome: 'cap-trim' };
}

/**
 * Re-capture `slug` into `job`'s history under `locale`.
 *
 * Returns 'restored' when the slug survives the write, 'cap-trim' when the
 * destination bucket was already full BEFORE this write and the slug has no
 * current GSC evidence and was not an active route, or 'present' when already there.
 */
function recapture(job, slug, locale, beforeJob, gscEvidence, protectedActiveRoutes = new Set()) {
  const norm = normalize(slug);
  if (!norm) return 'present';

  if (locale === null) {
    // Unattributed legacy entry → flat array only.
    if (!Array.isArray(job.previousSlugs)) job.previousSlugs = [];
    const { next, outcome } = bankPreservingHistory(
      norm, job.previousSlugs, priorBucket(beforeJob, null), GUARD_LEGACY_CAP, gscEvidence, protectedActiveRoutes, null,
      bucketedSlugs(job),
    );
    job.previousSlugs = next;
    if (outcome === 'cap-trim') {
      recordSlugMutation({
        jobId: job.id || '<unkeyed>', locale: null, slug: norm, action: 'cap-trim',
        source: 'slug-preservation-guard/flat',
        reason: `bucket-full-before-write cap=${GUARD_LEGACY_CAP}`,
      });
    }
    return outcome;
  }

  if (!job.previousSlugsByLocale || typeof job.previousSlugsByLocale !== 'object') {
    job.previousSlugsByLocale = {};
  }
  const bucket = Array.isArray(job.previousSlugsByLocale[locale])
    ? job.previousSlugsByLocale[locale]
    : [];
  const banked = bankPreservingHistory(
    norm, bucket, priorBucket(beforeJob, locale), GUARD_PER_LOCALE_CAP, gscEvidence, protectedActiveRoutes, locale,
  );
  job.previousSlugsByLocale[locale] = banked.next;

  if (banked.outcome === 'cap-trim') {
    recordSlugMutation({
      jobId: job.id || '<unkeyed>', locale, slug: norm, action: 'cap-trim',
      source: 'slug-preservation-guard',
      reason: `bucket-full-before-write cap=${GUARD_PER_LOCALE_CAP}`,
    });
    return 'cap-trim';
  }
  if (banked.outcome === 'present') return 'present';

  // Keep the flat legacy mirror in sync so consumers that never migrated to
  // previousSlugsByLocale still emit the redirect.
  if (!Array.isArray(job.previousSlugs)) job.previousSlugs = [];
  const mirrored = bankPreservingHistory(
    norm, job.previousSlugs, priorBucket(beforeJob, null), GUARD_LEGACY_CAP, gscEvidence, protectedActiveRoutes, null,
    bucketedSlugs(job),
  );
  job.previousSlugs = mirrored.next;
  return 'restored';
}

/**
 * Bring a flat list back to GUARD_LEGACY_HARD_CAP, oldest entry first. Entries a
 * locale bucket also holds go before any other: their route stays served. The
 * next to go are the only record of a route, so each one is reported. A route
 * that was active before this write is never chosen.
 */
function enforceFlatHardCap(job, file, protectedActiveRoutes = new Set()) {
  if (!Array.isArray(job?.previousSlugs)) return;
  let excess = job.previousSlugs.length - GUARD_LEGACY_HARD_CAP;
  if (excess <= 0) return;
  const bucketed = bucketedSlugs(job);
  const drop = new Set();
  for (const soleRecord of [false, true]) {
    for (let i = 0; i < job.previousSlugs.length && excess > 0; i++) {
      const slug = normalize(job.previousSlugs[i]);
      if (drop.has(i) || bucketed.has(slug) === soleRecord) continue;
      if (LOCALES.some((locale) => protectedActiveRoutes.has(slugRouteKey(locale, slug)))) continue;
      drop.add(i);
      excess--;
      if (!soleRecord) continue;
      const jobId = job.id || '<unkeyed>';
      _hardCapEvictions.push({ jobId, file, slug });
      recordSlugMutation({
        jobId, locale: null, slug, action: 'cap-trim',
        source: 'slug-preservation-guard/flat-hard-cap',
        reason: `hard-cap=${GUARD_LEGACY_HARD_CAP}`,
      });
      console.warn(`::warning title=previousSlugs hard cap::${file} ${jobId}: evicted ${slug} (hard cap ${GUARD_LEGACY_HARD_CAP})`);
    }
  }
  job.previousSlugs = job.previousSlugs.filter((_, index) => !drop.has(index));
}

/**
 * Diff `nextValue` against the slice currently on disk and re-capture every
 * slug that would otherwise disappear. Mutates `nextValue` in place.
 *
 * Pure-ish and directly unit-testable: pass `previousValue` to skip the read.
 *
 * @param {string} filePath        destination slice path
 * @param {any}    nextValue       payload about to be written
 * @param {object} [opts]
 * @param {any}    [opts.previousValue] pre-loaded previous slice (test seam)
 * @param {Set<string>} [opts.denylist] pre-loaded denylist (test seam)
 * @param {string} [opts.root]     repository root (for the denylist lookup)
 * @returns {{ restored: number, capTrimmed: number, jobsTouched: number, slugs: string[] }}
 */
export function preserveSlugHistory(filePath, nextValue, opts = {}) {
  const empty = { restored: 0, capTrimmed: 0, jobsTouched: 0, slugs: [] };

  if (String(process.env.SLUG_PRESERVATION_GUARD || '').toLowerCase() === 'off') return empty;
  if (!isGuardedSlicePath(filePath)) return empty;
  if (!nextValue || !Array.isArray(nextValue.jobs) || nextValue.jobs.length === 0) return empty;

  let previous = opts.previousValue;
  if (previous === undefined) {
    try {
      previous = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return empty; // first write of this slice — nothing to preserve
    }
  }
  if (!previous || !Array.isArray(previous.jobs) || previous.jobs.length === 0) return empty;

  const base = path.basename(filePath);
  const root = opts.root ?? path.resolve(path.dirname(filePath), '..', '..', '..');
  const denylist = opts.denylist ?? loadGuardDenylist(root);

  const previousByKey = new Map();
  for (const job of previous.jobs) {
    const key = resolveJobDiffKey(job);
    if (key && !previousByKey.has(key)) previousByKey.set(key, job);
  }

  let restored = 0;
  let capTrimmed = 0;
  const touched = new Set();
  const restoredSlugs = [];
  const protectedRoutesByJob = new Map();
  let gscEvidence = null;

  for (const job of nextValue.jobs) {
    const key = resolveJobDiffKey(job);
    if (!key) continue;
    const before = previousByKey.get(key);
    if (!before) continue; // brand-new job — no history to lose

    const beforeRoutes = reachableSlugRoutes(before);
    if (beforeRoutes.size === 0) continue;
    const afterRoutes = reachableSlugRoutes(job);
    // Snapshot of the payload before any recapture mutates it.
    const servedFlatOnly = flatOnlySlugs(job);
    const protectedActiveRoutes = new Set(
      [...activeSlugRoutes(before)].filter(([, route]) => (
        !denylist.has(denylistKey(base, route.slug))
      )).map(([routeKey]) => routeKey),
    );
    // A localized route that now rests only on a flat entry must keep that
    // entry: another route's recapture must not cap-evict it from the mirror.
    for (const [routeKey, route] of beforeRoutes) {
      if (route.locale !== null && !afterRoutes.has(routeKey) && servedFlatOnly.has(route.slug)
        && !denylist.has(denylistKey(base, route.slug))) protectedActiveRoutes.add(routeKey);
    }
    protectedRoutesByJob.set(job, protectedActiveRoutes);

    for (const [routeKey, route] of beforeRoutes) {
      const { slug, locale } = route;
      if (afterRoutes.has(routeKey)) continue;
      if (locale !== null && servedFlatOnly.has(slug)) continue; // flat-only already serves it
      if (denylist.has(denylistKey(base, slug))) continue; // removed on purpose

      // The evidence snapshot can be several megabytes, so load it lazily and
      // only after a real candidate loss has been found in this write.
      gscEvidence ??= loadGscIndexedSlugEvidence(root);
      const outcome = recapture(job, slug, locale, before, gscEvidence, protectedActiveRoutes);
      if (outcome === 'restored') {
        restored++;
        touched.add(key);
        restoredSlugs.push(slug);
        recordSlugMutation({
          jobId: job.id || key,
          locale,
          slug,
          action: 'restore',
          source: 'slug-preservation-guard',
          reason: `would-have-been-dropped-by-write:${base}`,
        });
      } else if (outcome === 'cap-trim') {
        capTrimmed++;
      }
    }

    // A prior flat-only entry served all four locales, and one bucket entry
    // ends that fallback. The payload's attribution stays; the other locales
    // get the entry too. Additive and past the cap, so nothing served leaves.
    for (const slug of flatOnlySlugs(before)) {
      if (denylist.has(denylistKey(base, slug))) continue;
      if (!LOCALES.some((locale) => priorBucket(job, locale).includes(slug))) continue;
      for (const locale of LOCALES) {
        if (priorBucket(job, locale).includes(slug)) continue;
        if (normalize(job.slugByLocale?.[locale]) === slug) continue;
        if (locale === 'it' && normalize(job.slug) === slug) continue;
        const bucket = job.previousSlugsByLocale[locale];
        job.previousSlugsByLocale[locale] = [slug, ...(Array.isArray(bucket) ? bucket : [])];
        restored++;
        touched.add(key);
        restoredSlugs.push(slug);
        recordSlugMutation({
          jobId: job.id || key,
          locale,
          slug,
          action: 'restore',
          source: 'slug-preservation-guard',
          reason: `flat-only-route-narrowed-by-write:${base}`,
        });
      }
    }
  }

  for (const job of nextValue.jobs) enforceFlatHardCap(job, base, protectedRoutesByJob.get(job));

  return { restored, capTrimmed, jobsTouched: touched.size, slugs: restoredSlugs };
}
