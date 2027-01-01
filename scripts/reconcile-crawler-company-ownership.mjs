#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * One-time, idempotent reconciliation for issues #6759 and #6797.
 *
 * The live-source fixes prevent the 18 overlaps from returning. This script
 * repairs the committed slices without losing indexed routes: when two jobs
 * collapse, every active/historical slug from the removed identity is added
 * to the surviving job's previousSlugs contract. Alias-only jobs are rehomed
 * under the canonical company so their active route remains served.
 *
 * Usage:
 *   node scripts/reconcile-crawler-company-ownership.mjs          # dry-run
 *   node scripts/reconcile-crawler-company-ownership.mjs --apply  # write
 *   node scripts/reconcile-crawler-company-ownership.mjs --expired-sweep --apply
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractStableJobId, hasUsableJobId } from './lib/job-match-key.mjs';
import { normalizeJobUrl } from './lib/crawler-source-hosts.mjs';
import {
  dedicatedFribourgOwner,
  dedicatedMigrosOwner,
  dedicatedPostOwner,
  isCantonTicinoOscPosting,
} from './lib/crawler-company-ownership.mjs';
import { isLegacyRouteCapRefusal } from './lib/dedicated-crawler-common.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { compareExpiredAt } from './lib/compare-expired-at.mjs';
import { listSliceFileNames } from './lib/crawler-slice-files.mjs';
import {
  deleteExpiredSlice,
  readExpiredSliceShards,
  rebalanceOversizeExpiredSlices,
  writeExpiredSliceRows,
} from './lib/expired-slice-store.mjs';
import { readJsonFile } from './lib/read-large-json.mjs';
// Route identity and history transfer now live with the archive WRITERS, which
// need the same two primitives to stop emitting duplicate routes in the first
// place. Re-exported here because this module is their historical home and the
// callers (tests included) import them from it.
import {
  collapseDuplicateRouteEntries,
  isDistinctRouteOwnershipRefusal,
  isUnresolvedRouteOwnershipRefusal,
  localeRouteKeys,
  normalizeExpiredAtEntries,
  repairExpiredRoutesWithinArchive,
  transferSlugHistory,
} from './lib/expired-jobs-archive.mjs';
import { jobDetailOwnershipRouteClaimsFor } from './lib/published-slug-stability.mjs';

export { localeRouteKeys, transferSlugHistory };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SLICES_DIR = path.join(ROOT, 'data', 'jobs', 'by-crawler');
const EXPIRED_SLICES_DIR = path.join(ROOT, 'data', 'jobs', 'expired', 'by-crawler');

export const RETIREMENTS = [
  { retired: 'solothurner-spitaeler', canonical: 'soh-solothurner-spitaeler', cause: 'alias-storico' },
  { retired: 'kssg', canonical: 'hoch-health', cause: 'alias-storico' },
  { retired: 'spz', canonical: 'paraplegie', cause: 'alias-storico' },
  { retired: 'stgag', canonical: 'spital-thurgau', cause: 'alias-storico' },
  { retired: 'bewerbermanagement-stellen', canonical: 'tschuggen', cause: 'record-transitorio' },
  { retired: 'burgenstock-collection', canonical: 'buergenstock-hotels', cause: 'record-transitorio' },
  { retired: 'gkb-jobservice', canonical: 'gkb', cause: 'record-transitorio' },
  { retired: 'bewerbungsmanagement-spital-davos', canonical: 'spital-davos', cause: 'record-transitorio' },
  { retired: 'kzu-recruiting', canonical: 'kzu', cause: 'record-transitorio' },
  { retired: 'diakoniewerk-neumuenster', canonical: 'spital-zollikerberg', cause: 'alias-storico' },
];

export const SHARED_BOARD_TRANSFERS = [
  { broad: 'migros-ticino', dedicated: 'denner', cause: 'brand-distinti-board-condivisa' },
  { broad: 'migros-ticino', dedicated: 'migrolino', cause: 'brand-distinti-board-condivisa' },
  { broad: 'posta-svizzera-centro-regionale', dedicated: 'postauto', cause: 'brand-distinti-board-condivisa' },
  { broad: 'etat-de-fribourg', dedicated: 'rfsm-fribourg', cause: 'brand-distinti-board-condivisa' },
  { broad: 'confederazione-ticino', dedicated: 'agroscope', cause: 'crawler-troppo-largo' },
  { broad: 'luks', dedicated: 'spital-nidwalden', cause: 'brand-distinti-board-condivisa' },
  { broad: 'amministrazione-cantonale-ti', dedicated: 'canton-ticino-osc', cause: 'crawler-troppo-largo' },
  { broad: 'jumbo', dedicated: 'coop-ticino', cause: 'crawler-troppo-largo' },
];

export const ISSUE_6759_COVERAGE = [...RETIREMENTS, ...SHARED_BOARD_TRANSFERS];

export const ISSUE_6797_SHARED_BOARD_TRANSFERS = [
  {
    broad: 'swiss-medical-network',
    dedicated: 'privatklinik-obach',
    cause: 'brand-distinti-board-condivisa-race',
  },
];

function jobsOf(payload) {
  return Array.isArray(payload) ? payload : (Array.isArray(payload?.jobs) ? payload.jobs : []);
}

function withJobs(payload, jobs) {
  return Array.isArray(payload) ? jobs : { ...payload, jobs };
}

/**
 * Compare a slice without retaining a second object graph or materialising the
 * whole archive as one JSON string. The sweep can hold several large expired
 * slices at once, so the signature must be incremental per entry.
 */
function entriesSignature(entries) {
  const hash = createHash('sha256');
  hash.update('[');
  for (let index = 0; index < entries.length; index += 1) {
    if (index > 0) hash.update(',');
    hash.update(JSON.stringify(entries[index]) ?? 'null');
  }
  hash.update(']');
  return hash.digest('hex');
}

function readSliceFrom(dir, key) {
  const file = path.join(dir, `${key}.json`);
  if (!fs.existsSync(file)) return null;
  const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { file, payload, jobs: jobsOf(payload) };
}

function readSlice(key, dir = SLICES_DIR) {
  return readSliceFrom(dir, key);
}

/**
 * A crawler's whole expired archive — monolith + `<key>.shard-NNN.json`
 * (scripts/lib/expired-slice-store.mjs) — or null when it has no file.
 */
function readExpiredSlice(key, dir = EXPIRED_SLICES_DIR) {
  const shards = readExpiredSliceShards(key, { dir });
  if (shards.length === 0) return null;
  return { key, expired: true, shards, jobs: shards.flatMap((shard) => shard.rows) };
}

let activeRollbackJournal = null;

function writeSlice(slice, { expiredSlicesDir = EXPIRED_SLICES_DIR } = {}) {
  if (slice.expired) {
    writeExpiredSliceRows(slice.key, slice.jobs, {
      dir: expiredSlicesDir,
      existing: slice.shards,
      onBeforeWrite: (file) => activeRollbackJournal?.capture(file),
    });
    return;
  }
  activeRollbackJournal?.capture(slice.file);
  writeJsonAtomic(slice.file, withJobs(slice.payload, slice.jobs));
}

function deleteExpiredSliceIfPresent(key, dir = EXPIRED_SLICES_DIR) {
  return deleteExpiredSlice(key, {
    dir,
    onBeforeDelete: (file) => activeRollbackJournal?.capture(file),
  }).length > 0;
}

function deleteSliceIfPresent(dir, key) {
  const file = path.join(dir, `${key}.json`);
  if (!fs.existsSync(file)) return false;
  activeRollbackJournal?.capture(file);
  fs.rmSync(file);
  return true;
}

function restoreFileSnapshot(file, snapshot) {
  if (snapshot === null) {
    if (fs.existsSync(file)) fs.rmSync(file);
    return;
  }

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, snapshot);
}

function createRollbackJournal() {
  const snapshots = new Map();
  return {
    capture(file) {
      if (snapshots.has(file)) return;
      snapshots.set(file, fs.existsSync(file) ? fs.readFileSync(file) : null);
    },
    rollback() {
      for (const [file, snapshot] of [...snapshots.entries()].reverse()) {
        restoreFileSnapshot(file, snapshot);
      }
    },
  };
}

function assertRoutesPreserved(requiredJobs, actualJobs, label) {
  const required = new Set(requiredJobs.flatMap((job) => [...localeRouteKeys(job)]));
  const actual = new Set(actualJobs.flatMap((job) => [...localeRouteKeys(job)]));
  const missing = [...required].filter((route) => !actual.has(route));
  if (missing.length > 0) {
    throw new Error(`${label}: ${missing.length} locale routes lost (${missing.slice(0, 5).join(', ')})`);
  }
  return required.size;
}

/**
 * Merge a retired expired archive into the canonical archive by locale-aware
 * route identity. Expired records intentionally lack live URL/ID fields, so a
 * same-locale current/history route is their strongest safe identity.
 */
export function mergeRetiredCrawlerArchive(canonicalJobs, retiredJobs, canonicalKey) {
  let out = [];
  let routeOwners = new Map();
  let collapsed = 0;
  let canonicalCollapsed = 0;
  let rehomed = 0;
  let slugsTransferred = 0;
  const canonicalCompany = canonicalJobs[0]?.company || '';
  const normalizedCanonical = canonicalJobs.map((job) => ({
    ...structuredClone(job),
    companyKey: canonicalKey,
  }));
  const normalizedRetired = retiredJobs.map((job) => ({
    ...structuredClone(job),
    company: canonicalCompany || job.company,
    companyKey: canonicalKey,
  }));
  const normalized = [...normalizedCanonical, ...normalizedRetired];
  const routeRepair = repairExpiredRoutesWithinArchive(normalized, {
    source: `${canonicalKey}.archive-route-repair`,
    sourceIdentityOnly: true,
  });
  let repairedRoutes = routeRepair.repairedRoutes;
  let capRefused = 0;
  let routeOwnershipRefused = 0;

  const rebuildRouteOwners = () => {
    routeOwners = new Map();
    for (const job of out) {
      for (const route of localeRouteKeys(job)) routeOwners.set(route, job);
    }
  };

  for (const { job, retired } of [
    ...normalizedCanonical.map((job) => ({ job, retired: false })),
    ...normalizedRetired.map((job) => ({ job, retired: true })),
  ]) {
    const normalized = job;
    const owners = new Set(
      [...localeRouteKeys(normalized)].map((route) => routeOwners.get(route)).filter(Boolean),
    );
    if (owners.size === 0) {
      out.push(normalized);
      if (retired) rehomed += 1;
      rebuildRouteOwners();
      continue;
    }

    // A record can bridge multiple previously separate entries through
    // different locale/history routes. Collapse the whole connected component
    // onto the most recently expired payload, then rebuild the route index.
    const component = [...owners, normalized];
    component.sort((a, b) => compareExpiredAt(b.expiredAt, a.expiredAt));
    // Transfer on a clone. A legacy archive can have more route history than
    // the flat compatibility field can hold; the shared archive writer treats
    // that cap as an expected, non-destructive refusal. The reconciliation
    // path must do the same instead of leaving a partially-mutated survivor
    // behind or aborting the whole ownership pass.
    const survivor = structuredClone(component[0]);
    let merged = true;
    let transferred = 0;
    try {
      for (const removed of component.slice(1)) {
        transferred += transferSlugHistory(survivor, removed);
      }
    } catch (error) {
      if (isDistinctRouteOwnershipRefusal(error)) {
        routeOwnershipRefused += 1;
      } else if (isUnresolvedRouteOwnershipRefusal(error)) {
        routeOwnershipRefused += 1;
      } else if (isLegacyRouteCapRefusal(error)) {
        capRefused += 1;
      } else {
        throw error;
      }
      merged = false;
    }
    if (!merged) {
      // Keep the ambiguous component separate. A final route-repair pass below
      // gives each remaining owner a deterministic route without guessing
      // which legacy record should inherit the other one's history.
      out.push(normalized);
      rebuildRouteOwners();
      continue;
    }
    out = out.filter((entry) => !owners.has(entry));
    slugsTransferred += transferred;
    out.push(survivor);
    collapsed += retired ? 1 : 0;
    canonicalCollapsed += owners.size - (retired ? 1 : 0);
    rebuildRouteOwners();
  }

  // History transfer can widen a survivor with a route held by a third entry,
  // and a cap-refused component is intentionally still split. Re-run the
  // shared repair after the merge pass. The explicit reconciliation context is
  // enough to repair an unproven duplicate without merging either posting:
  // the original route remains on one owner and only the other occurrence gets
  // a deterministic suffix. This preserves the route union and the
  // route-unique archive invariant while keeping ambiguous source identity
  // unknown.
  const finalRouteRepair = repairExpiredRoutesWithinArchive(out, {
    source: `${canonicalKey}.archive-route-repair-final`,
    repairUnprovenCollisions: true,
    // A shared source identity normally means the records should merge. The
    // merge pass above has already had that chance: two records that still
    // share a route here were not merged, whether the legacy-history cap
    // refused them or their identity histories only overlap through an earlier
    // merge that was later split again (hoch-health, 2026-11-28: routes owned
    // twice outside every cap-refused scope; a survivor cloned after a refusal
    // is outside it by construction). The route still needs one owner; retain
    // both records and move only the duplicate to its deterministic alias.
    repairSharedIdentityCollisions: true,
  });
  repairedRoutes += finalRouteRepair.repairedRoutes;

  const routesBefore = assertRoutesPreserved(
    [...canonicalJobs, ...retiredJobs],
    out,
    `${canonicalKey} archive merge`,
  );
  return {
    jobs: out,
    collapsed,
    canonicalCollapsed,
    rehomed,
    slugsTransferred,
    repairedRoutes,
    capRefused,
    routeOwnershipRefused,
    routesBefore,
  };
}

/** Reconcile one canonical archive, including the no-retired-slice repair path. */
export function reconcileExpiredArchive(canonicalJobs, retiredJobs, canonicalKey) {
  const result = mergeRetiredCrawlerArchive(canonicalJobs, retiredJobs, canonicalKey);
  const repaired = normalizeExpiredAtEntries(
    result.jobs,
    { source: `reconcile-expired-slice/${canonicalKey}` },
  );
  return {
    ...result,
    repaired,
    needsWrite: Boolean(retiredJobs?.length)
      || result.canonicalCollapsed > 0
      || result.repairedRoutes > 0
      || repaired > 0,
  };
}

function ownershipIdentity(job = {}) {
  const url = String(job?.url || '');
  const yid = url.match(/[?&]yid=(\d+)/i)?.[1];
  if (yid) return `concorsi-ti-yid:${yid}`;
  const urlKey = extractStableJobId(url);
  if (urlKey && !urlKey.startsWith('url:')) return urlKey;
  const normalizedUrl = normalizeJobUrl(url);
  if (normalizedUrl) return `url:${normalizedUrl}`;
  if (hasUsableJobId(job)) return `id:${job.id}`;
  if (job?.slug) {
    throw new Error(`ownership identity reached unsafe slug fallback: ${job.slug}`);
  }
  return null;
}

/** Merge one retired company slice into its canonical survivor. */
export function mergeRetiredCrawlerJobs(canonicalJobs, retiredJobs, canonicalKey, { onUnmergeable } = {}) {
  const out = canonicalJobs.map((job) => ({ ...job }));
  const byIdentity = new Map(out.map((job) => [ownershipIdentity(job), job]));
  const canonicalTemplate = out[0] || {};
  let collapsed = 0;
  let rehomed = 0;
  let slugsTransferred = 0;

  for (const retired of retiredJobs) {
    const identity = ownershipIdentity(retired);
    const survivor = identity ? byIdentity.get(identity) : null;
    if (survivor) {
      try {
        slugsTransferred += transferSlugHistory(survivor, retired, undefined, { preserveActivePaths: true });
        collapsed += 1;
      } catch (error) {
        if (!isDistinctRouteOwnershipRefusal(error) && !isUnresolvedRouteOwnershipRefusal(error)) throw error;
        if (onUnmergeable) {
          onUnmergeable(retired, error);
          continue;
        }
        out.push({
          ...retired,
          company: canonicalTemplate.company || retired.company,
          companyKey: canonicalKey,
          companyDomain: canonicalTemplate.companyDomain || retired.companyDomain,
          source: canonicalTemplate.source || retired.source,
        });
        rehomed += 1;
      }
      continue;
    }

    const rehomedJob = {
      ...retired,
      company: canonicalTemplate.company || retired.company,
      companyKey: canonicalKey,
      companyDomain: canonicalTemplate.companyDomain || retired.companyDomain,
      source: canonicalTemplate.source || retired.source,
    };
    out.push(rehomedJob);
    if (identity) byIdentity.set(identity, rehomedJob);
    rehomed += 1;
  }

  return { jobs: out, collapsed, rehomed, slugsTransferred };
}

/** Remove jobs already owned by a dedicated slice, transferring slug history. */
export function transferOverlappingJobs(sourceJobs, targetJobs, predicate = () => true) {
  const targets = targetJobs.map((job) => ({ ...job }));
  const byIdentity = new Map(targets.map((job) => [ownershipIdentity(job), job]));
  const kept = [];
  let moved = 0;
  let slugsTransferred = 0;

  for (const source of sourceJobs) {
    const identity = ownershipIdentity(source);
    const target = identity ? byIdentity.get(identity) : null;
    if (!target || !predicate(source)) {
      kept.push(source);
      continue;
    }
    try {
      slugsTransferred += transferSlugHistory(target, source, undefined, { preserveActivePaths: true });
      moved += 1;
    } catch (error) {
      if (!isDistinctRouteOwnershipRefusal(error) && !isUnresolvedRouteOwnershipRefusal(error)) throw error;
      kept.push(source);
    }
  }
  return { sourceJobs: kept, targetJobs: targets, moved, slugsTransferred };
}

/** Transfer every predicate-owned record, rehoming unique records safely. */
export function transferOwnedJobs(sourceJobs, targetJobs, targetKey, predicate) {
  const targets = targetJobs.map((job) => ({ ...job }));
  const byIdentity = new Map(targets.map((job) => [ownershipIdentity(job), job]));
  const targetTemplate = targets[0] || {};
  const kept = [];
  let moved = 0;
  let rehomed = 0;
  let slugsTransferred = 0;

  for (const source of sourceJobs) {
    if (!predicate(source)) {
      kept.push(source);
      continue;
    }
    const identity = ownershipIdentity(source);
    const target = identity ? byIdentity.get(identity) : null;
    if (target) {
      try {
        slugsTransferred += transferSlugHistory(target, source, undefined, { preserveActivePaths: true });
      } catch (error) {
        if (!isDistinctRouteOwnershipRefusal(error) && !isUnresolvedRouteOwnershipRefusal(error)) throw error;
        kept.push(source);
        continue;
      }
    } else {
      const rehomedJob = {
        ...source,
        company: targetTemplate.company || source.company,
        companyKey: targetKey,
        companyDomain: targetTemplate.companyDomain || source.companyDomain,
        source: targetTemplate.source || source.source,
      };
      targets.push(rehomedJob);
      if (identity) byIdentity.set(identity, rehomedJob);
      rehomed += 1;
    }
    moved += 1;
  }

  return { sourceJobs: kept, targetJobs: targets, moved, rehomed, slugsTransferred };
}

function assertOwnedTransfer(sourceJobs, result, predicate, label) {
  const targetIdentities = new Set(result.targetJobs.map(ownershipIdentity).filter(Boolean));
  const missing = sourceJobs
    .filter(predicate)
    .map(ownershipIdentity)
    .filter((identity) => identity && !targetIdentities.has(identity));
  const leaked = result.sourceJobs.filter(predicate);
  if (missing.length > 0 || leaked.length > 0) {
    throw new Error(`${label}: ownership transfer incomplete (${missing.length} missing target, ${leaked.length} left in broad slice)`);
  }
}

/** Shared-board overlaps must be fully removed even when ownership has no predicate. */
export function assertNoOverlappingJobs(broadJobs, dedicatedJobs, label) {
  const targetIdentities = new Set(dedicatedJobs.map(ownershipIdentity).filter(Boolean));
  const overlaps = broadJobs
    .map(ownershipIdentity)
    .filter((identity) => identity && targetIdentities.has(identity));
  if (overlaps.length > 0) {
    throw new Error(`${label}: ${overlaps.length} shared ownership identities remain`);
  }
}

/**
 * A RETIREMENTS merge (active or archive) must leave every locale route owned
 * by exactly one job. `mergeRetiredCrawlerJobs`/`mergeRetiredCrawlerArchive`
 * collapse overlaps found *during* the merge, but two jobs that already
 * shared a route before this run (e.g. two separately-merged historical
 * records) are never compared against each other otherwise — the same class
 * of asymmetry `assertNoOverlappingJobs` guards against for shared-board
 * transfers.
 */
export function assertNoDuplicateRoutesWithin(jobs, label) {
  const owners = new Map();
  for (const job of jobs) {
    for (const route of localeRouteKeys(job)) {
      const owner = owners.get(route);
      if (owner !== undefined && owner !== job) {
        throw new Error(`${label}: route ${route} is owned by more than one job`);
      }
      owners.set(route, job);
    }
  }
}

/**
 * Observe previous-route claims that cross expired-slice boundaries.
 *
 * The normal collapse is intentionally scoped to one company slice. This
 * observer covers the sibling case: two grouped-commit slices can carry the
 * same companyKey and claim the same historical route even when neither file
 * is one of the explicit RETIREMENTS inputs.
 */
export function auditExpiredArchiveRouteOverlaps(slices) {
  const ownersByPath = new Map();
  const ownersByLocaleSlug = new Map();
  const crossSliceDuplicateRoutes = [];
  const overlapKeys = new Set();
  const addOverlap = (route, previous, current, proven = false) => {
    if (!previous || previous.file === current.file) return;
    const files = [previous.file, current.file].sort();
    const key = `${route}\u0000${files.join('\u0000')}`;
    if (overlapKeys.has(key)) return;
    overlapKeys.add(key);
    crossSliceDuplicateRoutes.push({
      companyKey: previous.companyKey === current.companyKey ? previous.companyKey : undefined,
      route,
      files,
      slugs: [previous.slug, current.slug],
      // Both records resolve to this exact path. Otherwise one of them has no
      // canton, its path is unknown and the overlap is only a suspicion.
      proven,
    });
  };
  for (const slice of slices || []) {
    const file = path.basename(String(slice?.file || slice?.key || '(unknown)'));
    for (const job of slice?.jobs || []) {
      for (const claim of jobDetailOwnershipRouteClaimsFor(job, { expired: true })) {
        const owner = { file, slug: job.slug, companyKey: job.companyKey, claim };
        const localeSlugKey = `${claim.locale}:${claim.slug}`;
        const coarseOwners = ownersByLocaleSlug.get(localeSlugKey) || [];
        if (!claim.resolved) {
          const other = coarseOwners.find((previous) => previous.file !== file);
          if (other) addOverlap(claim.routeKey, other, owner);
        } else {
          const unknown = coarseOwners.find((previous) => !previous.claim.resolved && previous.file !== file);
          if (unknown) addOverlap(unknown.claim.routeKey, unknown, owner);
          const previous = ownersByPath.get(claim.path);
          if (previous) addOverlap(claim.path, previous, owner, true);
          else ownersByPath.set(claim.path, owner);
        }
        coarseOwners.push(owner);
        ownersByLocaleSlug.set(localeSlugKey, coarseOwners);
      }
    }
  }
  const retired = new Set(RETIREMENTS.map(({ retired: key }) => `${key}.json`));
  return {
    crossSliceDuplicateRoutes,
    retiredArchiveFiles: [...new Set((slices || [])
      .map((slice) => path.basename(String(slice?.file || slice?.key || '')))
      .filter((file) => retired.has(file)))],
  };
}

/**
 * Paths that the sweep gives to one more record while another already owns them.
 *
 * It counts records, not files: merging two rows moves their history between
 * files, and a duplicate that was already inside one file must not look new
 * because it now spans two. The key is the resolved path, since the same slug
 * in two cantons is two addresses. A path also gains an owner when a record of
 * unknown canton merges into one that has it: the slug then keeps the same
 * number of records, and the old suspicion is not a new duplicate.
 *
 * Unchanged files weigh the same on both sides, so only the changed ones are
 * compared; the whole archive is read again just for the candidate paths.
 *
 * @param {Array<{before: object[], after: object[]}>} changes changed files only
 * @param {Array<{jobs: object[]}>} slices the archive as the sweep leaves it
 * @returns {string[]} sorted resolved paths
 */
export function introducedDuplicateRoutes(changes, slices) {
  const claimsOf = (job) => jobDetailOwnershipRouteClaimsFor(job, { expired: true });
  const slugKey = (claim) => `${claim.locale}:${claim.slug}`;
  const slugDelta = new Map();
  const pathDelta = new Map();
  const slugOfPath = new Map();
  const count = (jobs, weight) => {
    for (const job of jobs) {
      const claims = claimsOf(job);
      for (const slug of new Set(claims.map(slugKey))) {
        slugDelta.set(slug, (slugDelta.get(slug) || 0) + weight);
      }
      const resolved = claims.filter((claim) => claim.resolved);
      for (const claim of resolved) slugOfPath.set(claim.path, slugKey(claim));
      for (const routePath of new Set(resolved.map((claim) => claim.path))) {
        pathDelta.set(routePath, (pathDelta.get(routePath) || 0) + weight);
      }
    }
  };
  for (const { before, after } of changes) {
    count(before, -1);
    count(after, 1);
  }
  const owners = new Map([...pathDelta]
    .filter(([routePath, gained]) => gained > 0 && slugDelta.get(slugOfPath.get(routePath)) > 0)
    .map(([routePath]) => [routePath, 0]));
  if (owners.size === 0) return [];
  for (const { jobs } of slices) {
    for (const job of jobs) {
      for (const routePath of new Set(claimsOf(job).map((claim) => claim.path))) {
        if (owners.has(routePath)) owners.set(routePath, owners.get(routePath) + 1);
      }
    }
  }
  return [...owners].filter(([, total]) => total > 1).map(([routePath]) => routePath).sort();
}

/**
 * Sweep every committed expired slice with the same route-collapse primitive
 * used by the crawler writers. Each file is checked for route conservation
 * before an optional atomic write; the legacy-cap refusal remains reportable
 * and leaves that component untouched.
 */
export function sweepExpiredArchiveSlices({
  dir = EXPIRED_SLICES_DIR,
  apply = false,
  ceilingOptions = {},
} = {}) {
  const slices = listSliceFileNames(dir).map((file) => {
    const filePath = path.join(dir, file);
    let jobs;
    try {
      jobs = readJsonFile(filePath);
    } catch (error) {
      throw new Error(`expired archive ${file} is not valid JSON: ${error.message}`, { cause: error });
    }
    if (!Array.isArray(jobs)) throw new Error(`expired archive ${file} is not a JSON array`);
    return { file, filePath, jobs, originalSignature: entriesSignature(jobs) };
  });
  const beforeAudit = auditExpiredArchiveRouteOverlaps(slices);
  let collapsed = 0;
  let repaired = 0;
  let capRefused = 0;
  const report = [];

  for (const slice of slices) {
    const result = collapseDuplicateRouteEntries(slice.jobs, { source: `expired-sweep/${slice.file}` });
    assertRoutesPreserved(slice.jobs, result.entries, `expired-sweep/${slice.file}`);
    const repairedInSlice = normalizeExpiredAtEntries(
      result.entries,
      { source: `expired-sweep/${slice.file}` },
    );
    const changed = result.collapsed > 0 || result.repairedRoutes > 0 || repairedInSlice > 0;
    // A cap refusal returns a sorted view containing the original entries.
    // Do not substitute that view for the candidate when nothing was actually
    // repaired: the refusal is an explicit "leave this component untouched".
    slice.candidateJobs = changed ? result.entries : slice.jobs;
    collapsed += result.collapsed;
    repaired += repairedInSlice + result.repairedRoutes;
    capRefused += result.capRefused;
    report.push({
      file: slice.file,
      collapsed: result.collapsed,
      repaired: repairedInSlice + result.repairedRoutes,
      repairedRoutes: result.repairedRoutes,
      capRefused: result.capRefused,
      changed,
    });
  }

  // The per-file collapse above cannot see two grouped-commit slices that
  // claim the same company route. Tag each candidate with its source file,
  // collapse only when the audit still finds a cross-slice collision, and then
  // return a merged survivor to the file that owned its newest payload.
  const candidateSlices = slices.map((slice) => ({ file: slice.file, jobs: slice.candidateJobs }));
  const candidateAudit = auditExpiredArchiveRouteOverlaps(candidateSlices);
  let crossSliceCollapsed = 0;
  let crossSliceCapRefused = 0;
  let finalJobsByFile = new Map(slices.map((slice) => [slice.file, slice.candidateJobs]));
  if (candidateAudit.crossSliceDuplicateRoutes.length > 0) {
    // Cross-slice collapse only needs entries from a company that actually
    // overlaps. Avoid retaining a second graph for the complete archive as the
    // corpus grows. Keep the clone transactional per company: if any group
    // hits the legacy cap, discard all temporary results and retain the
    // candidate files.
    const affectedCompanyKeys = [...new Set(
      candidateAudit.crossSliceDuplicateRoutes.map((overlap) => overlap.companyKey),
    )].sort();
    const candidateJobsByFile = finalJobsByFile;
    finalJobsByFile = new Map(slices.map((slice) => [slice.file, [...slice.candidateJobs]]));

    for (const companyKey of affectedCompanyKeys) {
      const taggedEntries = [];
      for (const slice of slices) {
        for (const job of slice.candidateJobs) {
          if (job?.companyKey !== companyKey) continue;
          const taggedJob = structuredClone(job);
          taggedJob.__sweepSourceFile = slice.file;
          taggedEntries.push(taggedJob);
        }
      }

      const crossResult = collapseDuplicateRouteEntries(taggedEntries, {
        source: 'expired-sweep/cross-slice',
      });
      assertRoutesPreserved(taggedEntries, crossResult.entries, 'expired-sweep/cross-slice');
      crossSliceCapRefused += crossResult.capRefused;
      if (crossSliceCapRefused > 0) continue;
      if (crossResult.collapsed === 0) continue;

      crossSliceCollapsed += crossResult.collapsed;
      for (const [file, jobs] of finalJobsByFile) {
        finalJobsByFile.set(file, jobs.filter((job) => job?.companyKey !== companyKey));
      }
      for (const entry of crossResult.entries) {
        const sourceFile = entry.__sweepSourceFile;
        if (!finalJobsByFile.has(sourceFile)) {
          throw new Error(`expired archive sweep lost source file marker for ${sourceFile}`);
        }
        delete entry.__sweepSourceFile;
        finalJobsByFile.get(sourceFile).push(entry);
      }
    }

    if (crossSliceCapRefused > 0) {
      // A global result can contain both a safe component and a component
      // refused by the legacy route cap. Do not adopt any temporary result:
      // that would silently reorder or rewrite the refused component while the
      // report says it was left untouched. The next run can retry the safe
      // component after the cap is resolved, while this run stays fail-closed.
      crossSliceCollapsed = 0;
      finalJobsByFile = candidateJobsByFile;
    }
  }
  collapsed += crossSliceCollapsed;
  capRefused += crossSliceCapRefused;

  const changedFiles = new Set();
  const changes = [];
  for (const slice of slices) {
    const finalJobs = finalJobsByFile.get(slice.file) || [];
    const changed = entriesSignature(finalJobs) !== slice.originalSignature;
    if (changed) {
      changedFiles.add(slice.file);
      changes.push({ before: slice.jobs, after: finalJobs });
    }
    // Make the audit below represent exactly what an apply would persist. An
    // unchanged file retains the parsed candidate; no deep-cloned original is
    // kept solely for this comparison.
    slice.jobs = finalJobs;
    const entryReport = report.find((item) => item.file === slice.file);
    if (entryReport) entryReport.changed = changed;
  }

  const afterAudit = auditExpiredArchiveRouteOverlaps(slices);
  // Overlaps that the archive already had are tolerated (owner decision of
  // 2027-01-01, #17631): they belong to distinct postings that no rule can
  // merge, and assembly gives each route one owner before publishing. Requiring
  // zero, or refusing every file that still held one, kept the weekly run red
  // and blocked the repairs of all the other files.
  const introducedRoutes = introducedDuplicateRoutes(changes, slices);
  if (apply && introducedRoutes.length > 0) {
    throw new Error(
      `expired archive sweep introduced ${introducedRoutes.length} duplicate route(s): ${introducedRoutes.slice(0, 5).join(', ')}`,
    );
  }
  if (apply) {
    for (const slice of slices) {
      if (!changedFiles.has(slice.file)) continue;
      activeRollbackJournal?.capture(slice.filePath);
      writeJsonAtomic(slice.filePath, slice.jobs);
    }
    // A collapse moves routes onto the surviving row, possibly across files.
    rebalanceOversizeExpiredSlices({
      ...ceilingOptions,
      dir,
      onBeforeWrite: (file) => activeRollbackJournal?.capture(file),
    });
  }
  return {
    filesScanned: slices.length,
    filesChanged: changedFiles.size,
    collapsed,
    repaired,
    capRefused,
    crossSliceDuplicatesBefore: beforeAudit.crossSliceDuplicateRoutes.length,
    crossSliceDuplicatesAfter: afterAudit.crossSliceDuplicateRoutes.length,
    crossSliceDuplicatesProven: afterAudit.crossSliceDuplicateRoutes.filter((overlap) => overlap.proven).length,
    duplicatesIntroduced: introducedRoutes.length,
    crossSliceCollapsed,
    retiredArchiveFiles: beforeAudit.retiredArchiveFiles,
    report,
  };
}

function reconcile({
  apply = false,
  slicesDir = SLICES_DIR,
  expiredSlicesDir = EXPIRED_SLICES_DIR,
} = {}) {
  const report = [];

  for (const item of RETIREMENTS) {
    const canonical = readSlice(item.canonical, slicesDir);
    const retired = readSlice(item.retired, slicesDir);
    let activeResult = { skipped: 'retired active slice already absent' };
    if (retired) {
      if (!canonical) {
        throw new Error(`${item.retired}->${item.canonical}: canonical slice absent; refusing to delete retired jobs`);
      }
      const result = mergeRetiredCrawlerJobs(canonical.jobs, retired.jobs, item.canonical);
      canonical.jobs = result.jobs;
      assertNoDuplicateRoutesWithin(canonical.jobs, `${item.retired}->${item.canonical} active merge`);
      activeResult = { ...result, jobs: undefined, retiredSlice: apply ? 'deleted' : 'would-delete' };
      if (apply) {
        // Write the survivor first. A crash before the unlink leaves a duplicate
        // that the next idempotent run can retry; unlinking first could lose the
        // only copy of an alias-only job and its indexed routes.
        writeSlice(canonical, { expiredSlicesDir });
        if (!deleteSliceIfPresent(slicesDir, item.retired)) {
          throw new Error(`${item.retired}->${item.canonical}: retired slice was not deleted after merge`);
        }
      }
    }

    const canonicalExpired = readExpiredSlice(item.canonical, expiredSlicesDir);
    const retiredExpired = readExpiredSlice(item.retired, expiredSlicesDir);
    let archiveResult = { skipped: 'retired expired slice already absent; canonical archive already deduplicated' };
    if (retiredExpired && !canonicalExpired) {
      throw new Error(`${item.retired}->${item.canonical}: canonical expired slice absent; refusing to delete retired archive`);
    }
    if (canonicalExpired) {
      const result = reconcileExpiredArchive(
        canonicalExpired.jobs,
        retiredExpired?.jobs || [],
        item.canonical,
      );
      canonicalExpired.jobs = result.jobs;
      const needsWrite = result.needsWrite;
      if (needsWrite) {
        // The check protects a write. Rows that already share an unresolved
        // route and are left exactly as they are do not stop the other
        // retirements and the sweep: the sweep audits them on its own.
        assertNoDuplicateRoutesWithin(canonicalExpired.jobs, `${item.retired}->${item.canonical} archive merge`);
        archiveResult = {
          ...result,
          jobs: undefined,
          retiredSlice: retiredExpired ? (apply ? 'deleted' : 'would-delete') : 'already-absent',
        };
      }
      if (apply && needsWrite) {
        // Archive soft landings are route state. Persist and re-read the
        // canonical target before unlinking the alias so a partial write can
        // only leave duplicates, never erase history.
        writeSlice(canonicalExpired, { expiredSlicesDir });
        const persisted = readExpiredSlice(item.canonical, expiredSlicesDir);
        if (!persisted) {
          throw new Error(`${item.retired}->${item.canonical}: canonical expired slice missing after write`);
        }
        assertRoutesPreserved(
          [...canonicalExpired.jobs, ...(retiredExpired?.jobs || [])],
          persisted.jobs,
          `${item.retired}->${item.canonical} persisted archive`,
        );
        if (persisted.jobs.some((job) => job.companyKey !== item.canonical)) {
          throw new Error(`${item.retired}->${item.canonical}: non-canonical companyKey remained after archive write`);
        }
        if (retiredExpired && !deleteExpiredSliceIfPresent(item.retired, expiredSlicesDir)) {
          throw new Error(`${item.retired}->${item.canonical}: retired expired slice was not deleted after merge`);
        }
      }
    }
    report.push({
      ...item,
      active: activeResult,
      archive: archiveResult,
    });
  }

  for (const item of [...SHARED_BOARD_TRANSFERS, ...ISSUE_6797_SHARED_BOARD_TRANSFERS]) {
    const source = readSlice(item.broad, slicesDir);
    const target = readSlice(item.dedicated, slicesDir);
    if (!source || !target) {
      report.push({ ...item, skipped: 'slice absent' });
      continue;
    }
    const ownerPredicate = item.broad === 'migros-ticino'
      ? (job) => dedicatedMigrosOwner(job) === item.dedicated
      : item.broad === 'posta-svizzera-centro-regionale'
        ? (job) => dedicatedPostOwner(job) === item.dedicated
        : item.broad === 'etat-de-fribourg'
          ? (job) => dedicatedFribourgOwner(job) === item.dedicated
          : item.broad === 'amministrazione-cantonale-ti'
            ? isCantonTicinoOscPosting
            : null;
    const result = ownerPredicate
      ? transferOwnedJobs(source.jobs, target.jobs, item.dedicated, ownerPredicate)
      : transferOverlappingJobs(source.jobs, target.jobs);
    if (ownerPredicate) {
      assertOwnedTransfer(source.jobs, result, ownerPredicate, `${item.broad}->${item.dedicated}`);
    }
    source.jobs = result.sourceJobs;
    target.jobs = result.targetJobs;
    if (!ownerPredicate) {
      // These boards expose the umbrella company on every record, so there is
      // no honest owner predicate. The supplier vacancy identity is the
      // ownership contract; assert its postcondition instead.
      assertNoOverlappingJobs(source.jobs, target.jobs, `${item.broad}->${item.dedicated}`);
    }
    if (apply) {
      writeSlice(source, { expiredSlicesDir });
      writeSlice(target, { expiredSlicesDir });
    }
    report.push({ ...item, moved: result.moved, rehomed: result.rehomed || 0, slugsTransferred: result.slugsTransferred });
  }

  // The OSC slice also contained four general-administration jobs. Run the
  // inverse transfer after the explicit OSC jobs have left the broad slice.
  const osc = readSlice('canton-ticino-osc', slicesDir);
  const administration = readSlice('amministrazione-cantonale-ti', slicesDir);
  if (!osc || !administration) return report;
  const inverse = transferOverlappingJobs(
    osc.jobs,
    administration.jobs,
    (job) => !isCantonTicinoOscPosting({ ...job, companyKey: '' }),
  );
  osc.jobs = inverse.sourceJobs;
  administration.jobs = inverse.targetJobs;
  if (apply) {
    writeSlice(osc, { expiredSlicesDir });
    writeSlice(administration, { expiredSlicesDir });
  }
  report.push({ broad: 'canton-ticino-osc', dedicated: 'amministrazione-cantonale-ti', correction: 'inverse', moved: inverse.moved, slugsTransferred: inverse.slugsTransferred });

  return report;
}

export function withFileRollback(operation) {
  const previousJournal = activeRollbackJournal;
  const journal = createRollbackJournal();
  activeRollbackJournal = journal;
  try {
    return operation(journal.capture);
  } catch (error) {
    try {
      journal.rollback();
    } catch (rollbackError) {
      const combined = new Error('reconciliation failed and its file rollback also failed');
      combined.cause = { error, rollbackError };
      throw combined;
    }
    throw error;
  } finally {
    activeRollbackJournal = previousJournal;
  }
}

export function run({
  apply = false,
  expiredSweep = false,
  slicesDir = SLICES_DIR,
  expiredSlicesDir = EXPIRED_SLICES_DIR,
} = {}) {
  const operation = () => {
    if (!expiredSweep) return reconcile({ apply, slicesDir, expiredSlicesDir });
    return {
      ownership: reconcile({ apply, slicesDir, expiredSlicesDir }),
      expiredSweep: sweepExpiredArchiveSlices({ apply, dir: expiredSlicesDir }),
    };
  };
  return apply ? withFileRollback(operation) : operation();
}

function main() {
  const apply = process.argv.includes('--apply');
  const expiredSweep = process.argv.includes('--expired-sweep');
  const report = run({ apply, expiredSweep });
  console.log(JSON.stringify({
    mode: apply ? 'apply' : 'dry-run',
    expiredSweep,
    coverage: ISSUE_6759_COVERAGE.length + ISSUE_6797_SHARED_BOARD_TRANSFERS.length,
    report,
  }, null, 2));
}

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main();
}
