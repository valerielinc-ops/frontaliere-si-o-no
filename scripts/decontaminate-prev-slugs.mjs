#!/usr/bin/env node
/**
 * One-time decontamination pass for previousSlugs entries already
 * misattributed to the wrong job (see resolveRecoveryTarget in
 * backfill-prev-slugs-from-loss-events.mjs for the write-side guard that
 * prevents this going forward).
 *
 * Root cause: a loss event recorded during scan-prev-slug-losses.mjs's
 * git-history replay is keyed by a job.id snapshot up to 400 commits old.
 * backfill-prev-slugs-from-loss-events.mjs previously trusted that id was
 * still the same real posting today and wrote the recovered slug straight
 * onto whichever job currently holds it — corrupting an unrelated job's
 * previousSlugs whenever the id had been reused (e.g. a legacy collapsed-id
 * group later split by migrate-collapsed-job-ids.mjs, whose own
 * decontamination pass looked like a "loss" to the scan script and got
 * silently re-recovered onto the wrong job).
 *
 * This script re-validates every EXISTING previousSlugs / previousSlugsByLocale
 * entry against each job's own current stableSlugHash: entries that carry
 * another current job's disambiguator tail are moved to that job, including
 * a uniquely-owned target in another crawler slice. Entries whose tail
 * matches no current job are left untouched — a trailing 6-char
 * segment with no confirmed owner isn't reliable evidence of contamination
 * (real slug words can coincidentally be 6 lowercase letters, e.g.
 * "-campus"), so there is no safe basis for dropping them.
 *
 * Usage:
 *   node scripts/decontaminate-prev-slugs.mjs            # dry-run report
 *   node scripts/decontaminate-prev-slugs.mjs --apply    # write changes
 *
 * The CLI scans both active object slices and expired raw-array slices. The
 * decontaminateEntries() helper is also used by the active-slice writer with
 * the existing fleet as its owner index, so confirmed cross-file and
 * same-slice contamination cannot regrow after a crawl write.
 */
import fs from 'node:fs';
import { listSliceFilePaths } from './lib/crawler-slice-files.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { stableSlugHash } from './lib/dedicated-crawler-common.mjs';
import { cleanPreviousSlugsPerLocale, isSelfCanonicalPreviousSlug, pruneEmptyPreviousSlugLocaleBuckets } from './lib/dedicated-crawler-common.mjs';
import { addPreviousSlugForLocale, promotePreviousSlugToLegacy } from './lib/dedicated-crawler-common.mjs';
import { resolveRecoveryTarget } from './backfill-prev-slugs-from-loss-events.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { resolveJobDiffKey } from './lib/job-match-key.mjs';
import { withGuardOff } from './lib/slug-preservation-guard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ACTIVE_SLICES_DIR = path.join(ROOT, 'data', 'jobs', 'by-crawler');
const EXPIRED_SLICES_DIR = path.join(ROOT, 'data', 'jobs', 'expired', 'by-crawler');
const CRAWLER_SLICE_DIRS = [ACTIVE_SLICES_DIR, EXPIRED_SLICES_DIR];
const APPLY = process.argv.includes('--apply');

/**
 * The same ownership pass applies to active and expired crawler slices.
 * Keeping the directory list here prevents the CLI from silently reverting to
 * an active-only audit when a new archive writer is added.
 */
export function listCrawlerSlicePaths(directories = CRAWLER_SLICE_DIRS) {
  return directories.flatMap((dir) => listSliceFilePaths(dir)).sort();
}

function normalizedSlug(value) {
  return String(value ?? '').trim();
}

function hasSelfCanonicalBridge(job) {
  if (!job || typeof job !== 'object') return false;
  const masterSlug = normalizedSlug(job.slug);
  const activeByLocale = job.slugByLocale && typeof job.slugByLocale === 'object'
    ? job.slugByLocale
    : {};
  const activeAnyLocale = new Set(
    Object.values(activeByLocale).map(normalizedSlug).filter(Boolean),
  );

  for (const [locale, slugs] of Object.entries(job.previousSlugsByLocale || {})) {
    if (!Array.isArray(slugs)) continue;
    if (slugs.some((slug) => isSelfCanonicalPreviousSlug(job, locale, slug))) return true;
  }

  // Flat history needs normalization even when the candidate also serves
  // valid routes in other locales. The cleaner materializes those routes.
  return Array.isArray(job.previousSlugs)
    && job.previousSlugs.some((slug) => {
      const normalized = normalizedSlug(slug);
      return normalized === masterSlug || activeAnyLocale.has(normalized);
    });
}

function applyAddition(action) {
  // A live route of the target needs no history entry. The cleaner's predicate
  // decides what is live, so the move and the cleanup cannot disagree.
  if (isSelfCanonicalPreviousSlug(action.targetJob, action.locale, action.slug)) return false;

  if (action.locale !== null) {
    addPreviousSlugForLocale(
      action.targetJob,
      action.locale,
      action.slug,
      Number.MAX_SAFE_INTEGER,
      'decontaminate-prev-slugs',
    );
    return true;
  }
  // A locale-aware action already synchronized this slug to the legacy flat
  // union. Only promote genuinely flat-only history; promotePreviousSlugToLegacy
  // intentionally removes locale provenance and must not erase a locale move.
  if (Array.isArray(action.targetJob.previousSlugs)
      && action.targetJob.previousSlugs.includes(action.slug)) return false;
  promotePreviousSlugToLegacy(
    action.targetJob,
    action.slug,
    Number.MAX_SAFE_INTEGER,
    'decontaminate-prev-slugs',
  );
  return true;
}

function removePlannedSlugs(job, plans) {
  const flat = new Set(plans.filter((plan) => plan.locale === null).map((plan) => plan.slug));
  if (flat.size && Array.isArray(job.previousSlugs)) {
    job.previousSlugs = job.previousSlugs.filter((slug) => !flat.has(slug));
  }

  const byLocale = new Map();
  for (const plan of plans) {
    if (plan.locale === null) continue;
    if (!byLocale.has(plan.locale)) byLocale.set(plan.locale, new Set());
    byLocale.get(plan.locale).add(plan.slug);
  }
  for (const [locale, slugs] of byLocale) {
    if (!Array.isArray(job.previousSlugsByLocale?.[locale])) continue;
    job.previousSlugsByLocale[locale] = job.previousSlugsByLocale[locale]
      .filter((slug) => !slugs.has(slug));
  }
}

function collectRedirectPlans(jobs, owners, { sourceEntry, ownerEntry, hashes }) {
  const plans = [];
  for (const job of jobs) {
    if (!job || typeof job !== 'object') continue;
    for (const [locale, slugs] of Object.entries(job.previousSlugsByLocale || {})) {
      if (!Array.isArray(slugs)) continue;
      for (const slug of slugs) {
        const { targetJob, redirected } = resolveRecoveryTarget(job, slug, owners, hashes.get(job));
        if (!redirected) continue;
        plans.push({
          sourceEntry,
          sourceJob: job,
          targetEntry: ownerEntry?.get(targetJob) || sourceEntry,
          targetJob,
          locale,
          slug,
        });
      }
    }
    if (Array.isArray(job.previousSlugs)) {
      for (const slug of job.previousSlugs) {
        const { targetJob, redirected } = resolveRecoveryTarget(job, slug, owners, hashes.get(job));
        if (!redirected) continue;
        plans.push({
          sourceEntry,
          sourceJob: job,
          targetEntry: ownerEntry?.get(targetJob) || sourceEntry,
          targetJob,
          locale: null,
          slug,
        });
      }
    }
  }
  return plans;
}

/**
 * Decontaminate selected crawler slices against one complete fleet index.
 *
 * `entries` supplies every slice used to resolve a hash tail; `sourceEntries`
 * selects the slices whose previous-slug claims are scanned and removed. The
 * direct writer passes the fresh entry plus the existing fleet as sources; only
 * entries with a confirmed redirect or empty-bucket cleanup are written, which
 * closes cross-file regrowth without rewriting unrelated claimants.
 * Cross-file targets are persisted before source removal, so a failed target
 * write leaves the old route recoverable for a retry.
 *
 * `ownedEntries` names the slices this caller is the writer of. A fleet pass
 * (CLI, scatter) runs alone and owns everything it scans, which is the
 * default. A crawler's slice writer owns exactly one file and runs next to
 * its group siblings in one checkout (issue 12467): for the files of the
 * others it may only carry out a redirect that involves its own slice. It
 * must not tidy them on its own account, because between reading a sibling's
 * file and writing it back the sibling may have published its final slice,
 * and what was read can be the sibling's seed (raw parser slugs), which has
 * the self-canonical shape by construction.
 *
 * `writeSlice` may return `false` to say it did not write (a file that is not
 * the caller's changed since it was read). A redirect whose target was not
 * written is dropped before the claimant loses the route.
 *
 * @param {{filePath:string|null, slice:{jobs:object[]}}[]} entries complete owner namespace
 * @param {{sourceEntries?:object[], ownedEntries?:object[]|null, apply?:boolean, writeSlice?:Function, getSlugHash?:Function}} [options]
 * @returns {{moved:number, emptyLocaleBucketsPruned:number, affected:object[], skipped:string[]}}
 */
export function decontaminateEntries(entries, {
  sourceEntries = entries,
  ownedEntries = null,
  apply = APPLY,
  writeSlice = (filePath, slice) => writeJsonAtomic(filePath, slice),
  getSlugHash = stableSlugHash,
  onTransfer,
} = {}) {
  const validEntries = (Array.isArray(entries) ? entries : [])
    .filter((entry) => Array.isArray(entry?.slice?.jobs));
  const validSet = new Set(validEntries);
  const sourceSet = new Set(
    (Array.isArray(sourceEntries) ? sourceEntries : validEntries)
      .filter((entry) => validSet.has(entry)),
  );
  const ownedSet = Array.isArray(ownedEntries)
    ? new Set(ownedEntries.filter((entry) => validSet.has(entry)))
    : sourceSet;
  const ownerEntry = new WeakMap();
  const hashes = new WeakMap();
  const globallyUnique = new Map();
  const ambiguous = new Set();

  for (const entry of validEntries) {
    for (const job of entry.slice.jobs) {
      if (!job || typeof job !== 'object') continue;
      const hash = getSlugHash(job);
      hashes.set(job, hash);
      if (!hash || ambiguous.has(hash)) continue;
      if (globallyUnique.has(hash)) {
        globallyUnique.delete(hash);
        ambiguous.add(hash);
      } else {
        globallyUnique.set(hash, job);
        ownerEntry.set(job, entry);
      }
    }
  }

  const plans = [];
  const stats = new Map(validEntries.map((entry) => [entry, { moved: 0, emptyLocaleBucketsPruned: 0 }]));

  for (const entry of validEntries) {
    if (!sourceSet.has(entry)) continue;
    // This index is shared by the whole fleet pass. A hash that was ambiguous
    // across slices stays ambiguous even when one claimant is scanned alone.
    const entryPlans = collectRedirectPlans(entry.slice.jobs, globallyUnique, { sourceEntry: entry, ownerEntry, hashes });
    for (const plan of entryPlans) {
      // A redirect between two slices the caller does not own is not its to
      // carry out: the next fleet pass, or either owner's writer, does it.
      if (!ownedSet.has(plan.sourceEntry) && !ownedSet.has(plan.targetEntry)) continue;
      plans.push(plan);
    }
  }

  const crossFilePlans = plans.filter((plan) => plan.sourceEntry !== plan.targetEntry);
  for (const plan of crossFilePlans) applyAddition(plan);

  // Persist cross-file targets first. A failure here cannot remove a claimant
  // route; a retry merely deduplicates additions that were already written.
  const skippedEntries = new Set();
  if (apply) {
    const targets = [...new Set(crossFilePlans.map((plan) => plan.targetEntry))]
      .sort((a, b) => a.filePath.localeCompare(b.filePath));
    for (const entry of targets) {
      const written = writeSlice(entry.filePath, entry.slice, { phase: 'cross-file-target', owned: ownedSet.has(entry) });
      if (written === false) skippedEntries.add(entry);
    }
  }

  // The route never reached a target that was not written: the claimant keeps it.
  const keptPlans = plans.filter((plan) => !skippedEntries.has(plan.targetEntry));
  for (const plan of keptPlans) stats.get(plan.sourceEntry).moved++;

  const plansByJob = new Map();
  for (const plan of keptPlans) {
    if (!plansByJob.has(plan.sourceJob)) plansByJob.set(plan.sourceJob, []);
    plansByJob.get(plan.sourceJob).push(plan);
    if (plan.sourceEntry === plan.targetEntry) applyAddition(plan);
  }
  for (const [job, jobPlans] of plansByJob) removePlannedSlugs(job, jobPlans);

  // Ownership moves can add a slug that is already the target's active route.
  // Clean after additions/removals as well as before a direct writer's pass so
  // the final persisted slice cannot emit a self-canonical bridge. Keep the
  // cleanup scoped to the source entries the caller owns: a slice used only
  // for lookup, or scanned for claims on behalf of another writer, is not
  // rewritten merely because it could be tidier (issue 12467).
  const cleanupChangedEntries = new Set();
  for (const entry of validEntries) {
    if (!sourceSet.has(entry) || !ownedSet.has(entry)) continue;
    for (const job of entry.slice.jobs) {
      if (!job || typeof job !== 'object') continue;
      if (!hasSelfCanonicalBridge(job)) continue;
      const before = JSON.stringify({
        previousSlugs: job.previousSlugs,
        previousSlugsByLocale: job.previousSlugsByLocale,
      });
      cleanPreviousSlugsPerLocale(job);
      const after = JSON.stringify({
        previousSlugs: job.previousSlugs,
        previousSlugsByLocale: job.previousSlugsByLocale,
      });
      if (before !== after) cleanupChangedEntries.add(entry);
    }
  }

  for (const entry of validEntries) {
    if (!sourceSet.has(entry)) continue;
    // A claimant the caller does not own is pruned only when it is being
    // rewritten anyway for a redirect that left one of its buckets empty.
    if (!ownedSet.has(entry) && stats.get(entry).moved === 0) continue;
    for (const job of entry.slice.jobs) {
      if (!job || typeof job !== 'object') continue;
      stats.get(entry).emptyLocaleBucketsPruned += pruneEmptyPreviousSlugLocaleBuckets(job);
    }
  }

  const sourceChangedEntries = validEntries.filter((entry) => (
    sourceSet.has(entry)
    && !skippedEntries.has(entry)
    && (
      stats.get(entry).moved > 0
      || stats.get(entry).emptyLocaleBucketsPruned > 0
      || cleanupChangedEntries.has(entry)
    )
  ));
  if (apply) {
    // This pass intentionally drops claimant entries. Disable the preservation
    // guard only for final source writes; target-first additions remain
    // protected by the normal writer and are already persisted above.
    for (const entry of sourceChangedEntries.sort((a, b) => String(a.filePath).localeCompare(String(b.filePath)))) {
      const written = withGuardOff(() => writeSlice(entry.filePath, entry.slice, { phase: 'final', owned: ownedSet.has(entry) }));
      // The claimant keeps the route in its file; the target already has it.
      // Both copies are redirected again by the next pass that reads them.
      if (written === false) skippedEntries.add(entry);
    }
  }
  const crossFileTargets = new Set(keptPlans
    .filter((plan) => plan.sourceEntry !== plan.targetEntry)
    .map((plan) => plan.targetEntry));
  const changedEntries = validEntries.filter((entry) => (
    !skippedEntries.has(entry)
    && (sourceChangedEntries.includes(entry) || crossFileTargets.has(entry))
  ));

  if (apply && onTransfer) {
    for (const plan of keptPlans) {
      if (skippedEntries.has(plan.sourceEntry) || skippedEntries.has(plan.targetEntry)) continue;
      const jobId = resolveJobDiffKey(plan.sourceJob);
      const targetJobId = resolveJobDiffKey(plan.targetJob);
      if (!jobId || !targetJobId) continue;
      onTransfer({
        filePath: plan.sourceEntry.filePath,
        jobId,
        locale: plan.locale,
        slug: plan.slug,
        targetFilePath: plan.targetEntry.filePath,
        targetJobId,
      });
    }
  }

  const affected = changedEntries.map((entry) => ({ filePath: entry.filePath, ...stats.get(entry) }));
  return {
    moved: keptPlans.length,
    emptyLocaleBucketsPruned: affected.reduce((sum, entry) => sum + entry.emptyLocaleBucketsPruned, 0),
    affected,
    skipped: [...skippedEntries].map((entry) => entry.filePath),
  };
}

/**
 * The cheap identity of a file on disk, for a writer that has to tell whether
 * somebody else replaced it. Every slice writer here goes through a temp file
 * and a rename, so a rewrite always changes the inode.
 */
function sliceFileStamp(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return null;
  }
}

/**
 * Read the slices of a fleet for a writer that owns only `ownPath`, and build
 * the `writeSlice` that goes with them.
 *
 * Crawlers of one group run side by side in one checkout. A sibling's file
 * read here can be replaced a moment later by its owner; writing back what
 * was read would silently revert it (issue 12467: 2.835 master slugs back to
 * the raw parser form). The stamp is taken before the read, so a file that
 * changes while it is being read is treated as changed. On a mismatch the
 * write is refused and `decontaminateEntries` keeps the redirect for a later
 * pass.
 *
 * @param {string[]} filePaths slices of the other crawlers
 * @param {{ownPath:string, readSlice:Function, write:Function}} options
 * @returns {{entries:{filePath:string, slice:object}[], writeSlice:Function, refused:string[]}}
 */
export function readFleetForSingleOwner(filePaths, { ownPath, readSlice, write }) {
  const stamps = new Map();
  const refused = [];
  const entries = [];
  for (const filePath of filePaths) {
    if (filePath === ownPath) continue;
    const stamp = sliceFileStamp(filePath);
    const slice = readSlice(filePath);
    if (!Array.isArray(slice?.jobs)) continue;
    stamps.set(filePath, stamp);
    entries.push({ filePath, slice });
  }
  const writeSlice = (filePath, slice) => {
    if (filePath === ownPath) return write(filePath, slice);
    if (stamps.get(filePath) === null || sliceFileStamp(filePath) !== stamps.get(filePath)) {
      refused.push(filePath);
      return false;
    }
    const written = write(filePath, slice);
    stamps.set(filePath, sliceFileStamp(filePath));
    return written;
  };
  return { entries, writeSlice, refused };
}

/**
 * Decontaminate one crawler slice already held in memory.
 *
 * This is the write-side form of the fleet pass below. It only redirects a
 * previous slug when its hash tail positively identifies one current job; a
 * hash shared by multiple jobs stays untouched instead of depending on array
 * order. Unknown tails stay untouched because they are not evidence of
 * contamination.
 *
 * @param {object[]} jobs jobs about to be persisted in one crawler slice
 * @returns {{moved: number, emptyLocaleBucketsPruned: number}}
 */
export function decontaminateJobs(jobs) {
  if (!Array.isArray(jobs)) return { moved: 0, emptyLocaleBucketsPruned: 0 };
  const entry = { filePath: null, slice: { jobs } };
  const result = decontaminateEntries([entry], { sourceEntries: [entry], apply: false });
  return {
    moved: result.moved,
    emptyLocaleBucketsPruned: result.emptyLocaleBucketsPruned,
  };
}

/**
 * Process one or more crawler slices as a single ownership namespace.
 *
 * Cross-file redirects are written to their target slice before any claimant
 * removal. If a later write fails, the old route therefore still exists on
 * the claimant and a retry can safely finish the move; successful earlier
 * files are already idempotent. Hashes with more than one global record are
 * deliberately not used for cross-file routing, while same-file resolution
 * uses a unique owner only and leaves ambiguous hashes untouched.
 */
export function processFiles(filePaths, options = {}) {
  const readSlice = (filePath) => {
    const payload = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const arrayPayload = Array.isArray(payload);
    return { slice: arrayPayload ? { jobs: payload } : payload, arrayPayload };
  };
  const stamps = new Map();
  const entries = [];
  const routingFields = [
    'id', 'url', 'slug', 'slugByLocale', 'expiredAt', 'previousSlugs', 'previousSlugsByLocale',
    'company', 'companyKey', 'sourceReference', 'title', 'location', 'postalCode', 'streetAddress',
  ];
  const historyFields = ['previousSlugs', 'previousSlugsByLocale'];
  for (const filePath of filePaths) {
    const stamp = sliceFileStamp(filePath);
    const { slice } = readSlice(filePath);
    if (!Array.isArray(slice?.jobs)) continue;
    const routeRows = slice.jobs.map((job) => {
      if (!job || typeof job !== 'object') return job;
      const route = { hash: stableSlugHash(job) };
      for (const field of routingFields) {
        if (Object.hasOwn(job, field)) route[field] = job[field];
      }
      // The repost comparison needs the original body only when both jobs
      // have an explicit source reference. Other text never enters the index.
      if (typeof job.sourceReference === 'string' && job.sourceReference.trim()) {
        route.description = job.description;
      }
      return route;
    });
    // Detach retained strings from the full parsed JSON before reading the
    // next shard. Neither localized bodies nor unrelated metadata stay live.
    entries.push({ filePath, slice: { jobs: structuredClone(routeRows) } });
    stamps.set(filePath, stamp);
  }

  const writeSlice = (filePath, routeSlice, context) => {
    const stamp = stamps.get(filePath);
    if (stamp === null || sliceFileStamp(filePath) !== stamp) return false;
    const { slice, arrayPayload } = readSlice(filePath);
    if (sliceFileStamp(filePath) !== stamp || slice?.jobs?.length !== routeSlice.jobs.length) return false;
    for (const [index, route] of routeSlice.jobs.entries()) {
      if (!route || typeof route !== 'object') continue;
      const job = slice.jobs[index];
      for (const field of historyFields) {
        if (Object.hasOwn(route, field)) job[field] = route[field];
        else delete job[field];
      }
    }
    const result = typeof options.writeSlice === 'function'
      ? options.writeSlice(filePath, slice, context)
      : writeJsonAtomic(filePath, arrayPayload ? slice.jobs : slice);
    if (result !== false) stamps.set(filePath, sliceFileStamp(filePath));
    return result;
  };
  return decontaminateEntries(entries, { ...options, getSlugHash: (job) => job.hash, writeSlice });
}

/**
 * Run one ownership pass over every active object slice in a directory.
 *
 * This is the canonical post-write hook for workflows that update slices
 * directly. Keeping directory discovery here makes those writers use the
 * same slice predicate and cross-file owner index as the CLI observer.
 *
 * @param {string} directory active crawler-slice directory
 * @param {{apply?:boolean, writeSlice?:Function}} [options]
 * @returns {{moved:number, emptyLocaleBucketsPruned:number, affected:object[]}}
 */
export function decontaminateSliceDirectory(directory = ACTIVE_SLICES_DIR, options = {}) {
  return processFiles(listSliceFilePaths(directory), options);
}

export function processFile(filePath, options) {
  const result = processFiles([filePath], options);
  if (result.affected.length === 0) return null;
  const [{ moved, emptyLocaleBucketsPruned }] = result.affected;
  return { moved, emptyLocaleBucketsPruned };
}

function main() {
  const filePaths = listCrawlerSlicePaths();
  const result = processFiles(filePaths);
  for (const entry of result.affected) {
    console.log(`${path.basename(entry.filePath)}: ${entry.moved} moved, ${entry.emptyLocaleBucketsPruned} empty locale bucket(s) pruned`);
  }
  console.log(`\n${APPLY ? 'APPLIED' : 'DRY-RUN'}: ${result.affected.length} file(s), ${result.moved} slug(s) redirected to their correct current owner.`);
  console.log(`${result.emptyLocaleBucketsPruned} empty locale bucket(s) pruned.`);
  if (!APPLY && result.affected.length > 0) console.log('Re-run with --apply to write.');
}

if (isInvokedDirectly(import.meta.url)) {
  main();
}
