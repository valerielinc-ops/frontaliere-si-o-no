/**
 * One active job, one URL per language.
 *
 * The SEO renderer gives every `(canton, locale, slug)` route to the FIRST job
 * in `compareActiveJobsByStableOrder` and silently skips the others, so a
 * translated slug shared by several active jobs leaves all but one of them
 * without a page of its own in that language. Nothing upstream enforces
 * uniqueness on non-Italian slugs (the assembler and `hardenJobLocaleFields`
 * only look at the Italian slug, and the registry pin puts a plain slug back at
 * every crawl), so the claim is settled here, at deploy housekeeping, after
 * `hardenJobLocaleFields`, on the assembled dataset.
 *
 * Rules (the invariants of the G2-S1 brief):
 *   I1  the holder of a route today keeps its plain slug: the first run seeds
 *       the owners file with the holder the renderer already serves.
 *   I2  a holder keeps the plain slug while active, and a loser keeps its
 *       suffixed slug even when the holder expires: every active claimant of a
 *       route that has a recorded owner other than itself gets a suffix. The
 *       memory is `data/locale-slug-route-owners.json`, because a slug written
 *       by a deploy does not survive: the deploy rebuilds `data/jobs.json` from
 *       the crawler slices and the registry pin restores the plain slug.
 *   I3  a newcomer that collides with an existing holder gets the suffix.
 *   I4  a loser never puts the plain slug in `previousSlugs`: only
 *       `slugByLocale` changes here.
 *   I5  Italian and unique slugs are untouched.
 *
 * The suffix is deterministic per job (`appendSlugDisambiguator` +
 * `stableSlugHash`), so the file stores only who owns which route.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { compareActiveJobsByStableOrder } from '../../build-plugins/shared/activeJobOrder.mjs';
import { createCantonResolvers } from '../../build-plugins/shared/cantonResolvers.mjs';
import { isListingInventoryRecord } from '../../build-plugins/shared/listingInventoryRules.mjs';
import { isFixtureJob } from './fixture-data-filter.mjs';
import { appendSlugDisambiguator, stableSlugHash } from './dedicated-crawler-common.mjs';
import { recordSlugMutation } from './slug-history-journal.mjs';

/** Italian is settled by the Italian slug dedup (I5); the claims cover the rest. */
export const ROUTE_OWNER_LOCALES = Object.freeze(['en', 'de', 'fr']);

export const ROUTE_OWNERS_FILE = 'data/locale-slug-route-owners.json';

/** A route entry goes away this many days after its last claimant left. */
export const ROUTE_OWNER_PRUNE_AFTER_DAYS = 90;

const KEY_RE = /^(en|de|fr)\|[^|]+\|[^|]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Same key shape as the renderer's `activeJobPathOwnerKey`, locale-first. */
export function routeOwnerKey(locale, canton, slug) {
  return `${locale}|${canton}|${slug}`;
}

/** The id the renderer's order and ownership use for a job. */
export function claimantId(job) {
  return String(job?.id || job?.slug || '');
}

/**
 * Parse the owners file. Never throws: an absent, unreadable or malformed file
 * is reported so the caller skips the pass and leaves every slug as it is.
 *
 * @param {string} filePath
 * @returns {{ status: 'ok', owners: Record<string, {owner: string, since: string, inactiveSince?: string}> }
 *   | { status: 'missing' } | { status: 'invalid', reason: string }}
 */
export function loadRouteOwners(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return { status: 'missing' };
    return { status: 'invalid', reason: `unreadable: ${error?.message || error}` };
  }
  return parseRouteOwners(raw);
}

/**
 * @param {string} raw file content
 * @returns {{ status: 'ok', owners: Record<string, any> } | { status: 'invalid', reason: string }}
 */
export function parseRouteOwners(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { status: 'invalid', reason: `malformed JSON: ${error?.message || error}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { status: 'invalid', reason: 'not a JSON object' };
  }
  for (const [key, entry] of Object.entries(parsed)) {
    if (!KEY_RE.test(key)) return { status: 'invalid', reason: `bad key ${JSON.stringify(key)}` };
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
        || typeof entry.owner !== 'string' || !entry.owner
        || typeof entry.since !== 'string' || !DATE_RE.test(entry.since)
        || (entry.inactiveSince !== undefined
          && (typeof entry.inactiveSince !== 'string' || !DATE_RE.test(entry.inactiveSince)))) {
      return { status: 'invalid', reason: `bad entry for ${key}` };
    }
  }
  return { status: 'ok', owners: parsed };
}

/**
 * Union of two versions of the file (a rebase conflict between two deploys).
 * The recorded owner of a route never flips: where both sides have the route,
 * `upstream` (already on main) keeps its owner. A route is idle only if both
 * sides saw it idle.
 *
 * @param {Record<string, any>} upstream
 * @param {Record<string, any>} local
 */
export function mergeRouteOwners(upstream, local) {
  const merged = {};
  for (const key of new Set([...Object.keys(upstream), ...Object.keys(local)])) {
    const up = upstream[key];
    const lo = local[key];
    if (!up || !lo) {
      merged[key] = { ...(up || lo) };
      continue;
    }
    const entry = { owner: up.owner, since: up.since <= lo.since ? up.since : lo.since };
    if (up.inactiveSince && lo.inactiveSince) {
      entry.inactiveSince = up.inactiveSince <= lo.inactiveSince ? up.inactiveSince : lo.inactiveSince;
    }
    merged[key] = entry;
  }
  return merged;
}

/** Sorted keys, one entry per line: a commit only diffs the lines that changed. */
export function serializeRouteOwners(owners) {
  const keys = Object.keys(owners).sort();
  if (keys.length === 0) return '{}\n';
  const lines = keys.map((key) => {
    const { owner, since, inactiveSince } = owners[key];
    const entry = inactiveSince ? { owner, since, inactiveSince } : { owner, since };
    return `  ${JSON.stringify(key)}: ${JSON.stringify(entry)}`;
  });
  return `{\n${lines.join(',\n')}\n}\n`;
}

function timestampOrNull(value) {
  const ms = value ? new Date(String(value)).getTime() : NaN;
  return Number.isNaN(ms) || ms <= 0 ? null : ms;
}

/**
 * Who holds a route nobody has recorded yet. The renderer's order decides,
 * except that a claimant first seen strictly earlier than every other one holds
 * it: that job is the one the site was already serving, and a newcomer (I3)
 * must not take its URL by carrying a more recent `datePosted`. Unknown
 * `firstSeenAt` on any claimant keeps the renderer's order untouched.
 */
function pickNewHolder(claimants) {
  const ordered = [...claimants].sort(compareActiveJobsByStableOrder);
  const seen = ordered.map((job) => timestampOrNull(job.firstSeenAt));
  if (seen.some((value) => value === null)) return ordered[0];
  const oldest = Math.min(...seen);
  const oldestJobs = ordered.filter((_, index) => seen[index] === oldest);
  return oldestJobs[0];
}

function fallbackDisambiguator(job) {
  return createHash('sha1').update(claimantId(job)).digest('hex').slice(0, 6);
}

/**
 * Pure pass over the assembled jobs. Mutates `job.slugByLocale[locale]` of the
 * losers only and returns the next owners map.
 *
 * @param {object[]} jobs
 * @param {{ owners: Record<string, any>, resolveCanton: (job: object) => string, today: string }} options
 */
export function applyLocaleSlugRouteClaims(jobs, { owners, resolveCanton, today }) {
  const nextOwners = {};
  for (const [key, entry] of Object.entries(owners)) nextOwners[key] = { ...entry };

  // Claimants per route, in the renderer's own population: not fixtures, listed.
  const claims = new Map();
  const reserved = new Set(Object.keys(owners));
  for (const job of jobs) {
    if (!job || typeof job !== 'object' || isFixtureJob(job) || !isListingInventoryRecord(job)) continue;
    if (!claimantId(job)) continue;
    const canton = resolveCanton(job);
    for (const locale of ROUTE_OWNER_LOCALES) {
      const slug = String(job.slugByLocale?.[locale] || job.slug || '').trim();
      if (!slug) continue;
      const key = routeOwnerKey(locale, canton, slug);
      reserved.add(key);
      let list = claims.get(key);
      if (!list) claims.set(key, list = []);
      list.push({ job, locale, canton, slug });
    }
  }

  const stats = {
    routesWithOwner: 0,
    ownersRecorded: 0,
    ownersInactive: 0,
    suffixed: { en: 0, de: 0, fr: 0 },
    jobsChanged: 0,
    inactiveMarked: 0,
    pruned: 0,
  };
  const changedJobs = new Set();

  const assignSuffix = (claim) => {
    const { job, locale, canton, slug } = claim;
    const disambiguator = stableSlugHash(job) || fallbackDisambiguator(job);
    let candidate = appendSlugDisambiguator(slug, disambiguator);
    let guard = 0;
    while (reserved.has(routeOwnerKey(locale, canton, candidate)) && guard < 8) {
      candidate = appendSlugDisambiguator(candidate, disambiguator);
      guard += 1;
    }
    if (reserved.has(routeOwnerKey(locale, canton, candidate))) {
      candidate = `${candidate}-${fallbackDisambiguator(job)}`;
    }
    reserved.add(routeOwnerKey(locale, canton, candidate));
    if (!job.slugByLocale || typeof job.slugByLocale !== 'object') job.slugByLocale = {};
    // Deliberately NOT addPreviousSlugForLocale()/captureLostSlugs(): the plain
    // slug belongs to the route owner and must never become this loser's
    // previous slug (invariant I4, cfr. #6784). The mutation is still journaled.
    const outgoing = job.slugByLocale[locale];
    job.slugByLocale[locale] = candidate;
    recordSlugMutation({
      jobId: job.id || '<unkeyed>',
      locale,
      slug: candidate,
      action: 'sync',
      source: 'locale-slug-route-claims',
      reason: `route ${routeOwnerKey(locale, canton, slug)} is held by another job; suffixed (was ${outgoing || '<none>'})`,
    });
    stats.suffixed[locale] += 1;
    changedJobs.add(job);
  };

  for (const key of [...claims.keys()].sort()) {
    const list = claims.get(key);
    const entry = nextOwners[key];
    if (entry) {
      stats.routesWithOwner += 1;
      if (entry.inactiveSince) delete entry.inactiveSince;
      const holder = list.find((claim) => claimantId(claim.job) === entry.owner);
      if (!holder) stats.ownersInactive += 1;
      // The recorded owner keeps the plain slug; everyone else, even alone and
      // even after the owner has expired, keeps (or takes) a suffix.
      for (const claim of [...list].sort((a, b) => compareActiveJobsByStableOrder(a.job, b.job))) {
        if (holder && claim === holder) continue;
        assignSuffix(claim);
      }
      continue;
    }
    if (list.length < 2) continue; // a unique slug: nothing to settle (I5)
    const holderJob = pickNewHolder(list.map((claim) => claim.job));
    nextOwners[key] = { owner: claimantId(holderJob), since: today };
    stats.ownersRecorded += 1;
    for (const claim of [...list].sort((a, b) => compareActiveJobsByStableOrder(a.job, b.job))) {
      if (claim.job === holderJob) continue;
      assignSuffix(claim);
    }
  }

  // A route no claimant is on any more is kept for a while: its plain slug may
  // still be served by an expired page, and a returning claimant must not
  // inherit it. Only 90 days of silence from EVERY claimant removes the entry.
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  for (const key of Object.keys(nextOwners)) {
    if (claims.has(key)) continue;
    const entry = nextOwners[key];
    if (!entry.inactiveSince) {
      entry.inactiveSince = today;
      stats.inactiveMarked += 1;
      continue;
    }
    const idleDays = Math.floor((todayMs - Date.parse(`${entry.inactiveSince}T00:00:00Z`)) / DAY_MS);
    if (idleDays >= ROUTE_OWNER_PRUNE_AFTER_DAYS) {
      delete nextOwners[key];
      stats.pruned += 1;
    }
  }

  stats.jobsChanged = changedJobs.size;
  return { owners: nextOwners, stats, changedJobs };
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeFileAtomic(filePath, content) {
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, filePath);
}

/**
 * Deploy-housekeeping entry point. Fail-safe by construction: if the owners
 * file is absent or unreadable, or the canton tables cannot be read, nothing
 * changes (no slug, no file) and the reason is returned for the caller to log.
 * Holders are never recomputed from scratch without the file.
 *
 * @param {object} args
 * @param {object[]} args.jobs
 * @param {string} args.root repository root (canton tables are read from `data/`)
 * @param {string} [args.ownersPath]
 * @param {string} [args.today] YYYY-MM-DD
 * @returns {{ skipped: true, reason: string } | { skipped: false, changed: boolean, stats: object, ownersWritten: boolean }}
 */
export function runLocaleSlugRouteClaims({ jobs, root, ownersPath, today }) {
  const file = ownersPath || path.join(root, ROUTE_OWNERS_FILE);
  if (!Array.isArray(jobs) || jobs.length === 0) return { skipped: true, reason: 'no jobs to settle' };
  const loaded = loadRouteOwners(file);
  if (loaded.status === 'missing') {
    return { skipped: true, reason: `${path.basename(file)} is missing: slugs left as they are` };
  }
  if (loaded.status === 'invalid') {
    return { skipped: true, reason: `${path.basename(file)} is unusable (${loaded.reason}): slugs left as they are` };
  }
  let resolvers;
  try {
    resolvers = createCantonResolvers({
      cantonSlugFile: readJson(path.join(root, 'data', 'canton-url-slugs.json')),
      municipalitiesFile: readJson(path.join(root, 'data', 'canton-municipalities.json')),
    });
  } catch (error) {
    return { skipped: true, reason: `canton tables unreadable (${error?.message || error}): slugs left as they are` };
  }
  const day = today || new Date().toISOString().slice(0, 10);
  const { owners, stats, changedJobs } = applyLocaleSlugRouteClaims(jobs, {
    owners: loaded.owners,
    resolveCanton: (job) => resolvers.resolveJobCanton(job),
    today: day,
  });
  const before = serializeRouteOwners(loaded.owners);
  const after = serializeRouteOwners(owners);
  const ownersWritten = before !== after;
  if (ownersWritten) writeFileAtomic(file, after);
  return { skipped: false, changed: changedJobs.size > 0, stats, ownersWritten };
}
