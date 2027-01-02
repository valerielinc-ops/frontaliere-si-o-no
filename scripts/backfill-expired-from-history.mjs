#!/usr/bin/env node
/**
 * One-shot backfill: recover indexed-URL coverage for jobs that were dropped
 * by dedicated crawlers BEFORE the archival fix landed (PR #703).
 *
 * For each `data/jobs/by-crawler/<key>.json`, walk every commit that touched
 * the file. Any job (by `id`) that appeared in history but is no longer in
 * the current slice is "lost" — re-archive it into
 * `data/jobs/expired/by-crawler/<key>.json` using the most-recent historical
 * version of the job. Existing expired entries are preserved (merge by slug);
 * historical expired entries that later disappeared from the archive are also
 * restored, and legacy entries receive sourceIdentity/firstSeenAt metadata
 * from the active-slice history. The same history pass repairs active slice
 * entries whose crawler-generated firstSeenAt was reset by a fresh rewrite;
 * otherwise the next company-alert run would still treat a standing vacancy
 * as new.
 * the on-disk shape matches what `runStandardCrawlerPipeline` would write
 * going forward, so the build plugin renders the same JobExpiredView.
 *
 * Run once, commit the resulting data diff. Subsequent crawl runs handle
 * fresh drops automatically.
 *
 * Usage:
 *   node scripts/backfill-expired-from-history.mjs           # all crawlers
 *   node scripts/backfill-expired-from-history.mjs upd       # one crawler
 *   node scripts/backfill-expired-from-history.mjs upd galenica  # several
 *
 * Env:
 *   DRY_RUN=1   — log what would change, don't write
 *   MAX_COMMITS=N — cap history depth per file (default: unbounded)
 *   CRAWLER_KEYS=key-a,key-b — restrict one run to a bounded crawler batch
 *   HISTORY_SINCE=<git date> — walk only commits newer than this ("all" = unbounded)
 */

import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { ROUTE_REASONS, ROUTE_SAMPLE_LIMIT } from './lib/backfill-route-evidence.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { mergeUrlKey } from './lib/job-url-key.mjs';
import {
  collapseDuplicateRouteEntries,
  createSameIdentityArchiveIndex,
  mergeExpiredRouteEvidence,
  mergeSourceIdentityHistory,
  normalizeExpiredEntryTitles,
  normalizeExpiredAtEntries,
} from './lib/expired-jobs-archive.mjs';
import { listSliceFileNames } from './lib/crawler-slice-files.mjs';
import {
  listExpiredSliceFiles,
  readExpiredSliceShards,
  writeExpiredSliceRows,
} from './lib/expired-slice-store.mjs';
import { historySinceArgs } from './ci/prefetch-history-blobs.mjs';
import { compareExpiredAt } from './lib/compare-expired-at.mjs';
import {
  archiveRecordNamesPosting,
  archiveRecordSourceIdentities,
  buildStableJobIdentity,
  declaredSourcePostingIdentities,
  stablePostingIdentities,
} from './lib/job-identity.mjs';
import { ambiguousJobIdentities, createFirstSeenMetadataIndex } from './lib/first-seen-history.mjs';
import { isHeldFromPublication } from './lib/translation-publication-hold.mjs';
import {
  explicitExpiredRouteOwnersFor,
  jobDetailOwnershipPathsFor,
  jobDetailOwnershipRouteClaimsFor,
  preserveActiveRouteOwnersInExpiredEntry,
} from './lib/published-slug-stability.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const BY_CRAWLER_DIR = path.join(ROOT, 'data', 'jobs', 'by-crawler');
const EXPIRED_DIR = path.join(ROOT, 'data', 'jobs', 'expired', 'by-crawler');

const DRY_RUN = process.env.DRY_RUN === '1';
const MAX_COMMITS = process.env.MAX_COMMITS ? Number(process.env.MAX_COMMITS) : 0;

const argv = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const envKeys = String(process.env.CRAWLER_KEYS || '')
  .split(/[\s,]+/u)
  .map((key) => key.trim())
  .filter(Boolean);
const onlyKeys = new Set([...argv, ...envKeys]);

function git(args, { quiet = false, cwd = ROOT, input } = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    maxBuffer: 256 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
    ...(quiet ? { stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'] } : {}),
  });
}

function readJobsFromSlice(blob, context) {
  return jobsFromParsedSlice(parseSlice(blob, context), context);
}

function sliceContext(context) {
  const revision = context.revision ? ` at commit ${context.revision}` : '';
  return `backfill-expired-from-history/${context.crawlerKey}: ${context.relativePath}${revision}`;
}

function jobsFromParsedSlice(parsed, context) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.jobs)) return parsed.jobs;
  throw new Error(
    `${sliceContext(context)} has an unsupported JSON shape; expected an array or an object with a jobs array.`,
  );
}

function parseSlice(blob, context) {
  let parsed;
  try {
    parsed = JSON.parse(blob);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${sliceContext(context)} contains malformed JSON: ${detail}`);
  }
  return parsed;
}

function buildExpiredEntry(job) {
  const routeOwnerEvidence = explicitExpiredRouteOwnersFor(job);
  if (routeOwnerEvidence.invalid.length > 0) {
    const error = new Error('backfill-expired-from-history: malformed route-owner evidence cannot be archived');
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
    expiredAt: pickExpiredAt(job),
    previousSlugs:
      Array.isArray(job.previousSlugs) && job.previousSlugs.length > 0
        ? [...job.previousSlugs]
        : undefined,
    previousSlugsByLocale:
      job.previousSlugsByLocale &&
      typeof job.previousSlugsByLocale === 'object' &&
      Object.keys(job.previousSlugsByLocale).length > 0
        ? JSON.parse(JSON.stringify(job.previousSlugsByLocale))
        : undefined,
    previousSlugCantonByLocale:
      job.previousSlugCantonByLocale &&
      typeof job.previousSlugCantonByLocale === 'object' &&
      Object.keys(job.previousSlugCantonByLocale).length > 0
        ? JSON.parse(JSON.stringify(job.previousSlugCantonByLocale))
        : undefined,
    routeOwners: routeOwnerEvidence.owners.length > 0
      ? JSON.parse(JSON.stringify(routeOwnerEvidence.owners))
      : undefined,
    postalCode: job.postalCode || '',
    streetAddress: job.streetAddress || '',
    salaryMin: job.salaryMin || null,
    salaryMax: job.salaryMax || null,
    salaryCurrency: job.salaryCurrency || job.currency || 'CHF',
    salaryPeriod: job.salaryPeriod || 'YEAR',
    sourceIdentityHistory:
      Array.isArray(job.sourceIdentityHistory) && job.sourceIdentityHistory.length > 0
        ? JSON.parse(JSON.stringify(job.sourceIdentityHistory))
        : undefined,
  };
  normalizeExpiredEntryTitles(entry);
  if (!entry.postalCode) delete entry.postalCode;
  if (!entry.streetAddress) delete entry.streetAddress;
  if (!entry.salaryMin) delete entry.salaryMin;
  if (!entry.salaryMax) delete entry.salaryMax;
  if (!entry.canton) delete entry.canton;
  if (!entry.id) delete entry.id;
  if (sourceIdentity) entry.sourceIdentity = sourceIdentity;
  if (job.firstSeenAt) entry.firstSeenAt = job.firstSeenAt;
  if (!entry.sourceIdentityHistory) delete entry.sourceIdentityHistory;
  if (!entry.routeOwners) delete entry.routeOwners;
  preserveActiveRouteOwnersInExpiredEntry(entry, job);
  return entry;
}

/**
 * Pick an expiredAt timestamp from job metadata. Prefer the most recent
 * timestamp we have (crawledAt is when we last saw it alive — close enough
 * to "expired right after" without lying about the actual upstream removal
 * time, which we don't have for historical jobs).
 */
function pickExpiredAt(job) {
  const ca = job.crawledAt && !Number.isNaN(new Date(job.crawledAt).getTime()) ? job.crawledAt : null;
  const dp = job.datePosted && !Number.isNaN(new Date(job.datePosted).getTime()) ? job.datePosted : null;
  return ca || dp || new Date().toISOString();
}

// Non escludeva nulla oltre l'estensione: stesso difetto di
// repair-job-locales.mjs. Il filtro `onlyKeys` resta suo, il predicato no.
function listSliceFiles() {
  return listSliceFileNames(BY_CRAWLER_DIR)
    .filter((f) => (onlyKeys.size === 0 ? true : onlyKeys.has(path.basename(f, '.json'))));
}

const HISTORY_COMMIT_RE = /^(\d+) ([0-9a-f]{40}(?:[0-9a-f]{24})?)$/u;
const HISTORY_STATUS_RE = /^[ACDMRTUXB]\d*$/u;

function parseHistoryNameStatus(output) {
  const tokens = String(output).split('\0');
  const commits = [];
  let currentCommit = null;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index].replace(/^\n/u, '');
    const commitMatch = token.match(HISTORY_COMMIT_RE);
    if (commitMatch) {
      currentCommit = { timestamp: Number(commitMatch[1]) || 0, sha: commitMatch[2] };
      commits.push({ ...currentCommit, changes: [] });
      continue;
    }
    if (!currentCommit || !HISTORY_STATUS_RE.test(token)) continue;
    const status = token[0];
    const pathCount = status === 'R' || status === 'C' ? 2 : 1;
    const paths = tokens.slice(index + 1, index + 1 + pathCount);
    if (paths.length !== pathCount || paths.some((file) => !file)) {
      throw new Error('Malformed Git history name-status output.');
    }
    commits.at(-1).changes.push({ status, paths });
    index += pathCount;
  }

  return commits;
}

/**
 * Discover all versions of the active slice and current expired shards with a
 * shared path-history walk. A multi-path `git log` reports rename pairs; when
 * it finds a predecessor, add that path and repeat. This keeps `--all`, date
 * cutoff and rename coverage while avoiding one expensive `--follow` walk per
 * archive shard.
 */
export function discoverHistoryBlobRefs(initialPaths, {
  rootDir = ROOT,
  since = process.env.HISTORY_SINCE,
} = {}) {
  const rolesByPath = new Map();
  for (const item of initialPaths) {
    if (!item || typeof item.path !== 'string' || !item.path || typeof item.role !== 'string') {
      throw new TypeError('History paths require a repository-relative path and role.');
    }
    const roles = rolesByPath.get(item.path) || new Set();
    roles.add(item.role);
    rolesByPath.set(item.path, roles);
  }

  let parsedCommits = [];
  let renameDiscoveryRounds = 0;
  for (; renameDiscoveryRounds < 64; renameDiscoveryRounds += 1) {
    const output = git([
      'log', '--all', '--full-history', '--find-renames',
      ...historySinceArgs(since), '--format=%ct %H', '--name-status', '-z',
      '--', ...rolesByPath.keys(),
    ], { cwd: rootDir, quiet: true });
    parsedCommits = parseHistoryNameStatus(output);

    let addedPredecessor = false;
    for (const commit of parsedCommits) {
      for (const change of commit.changes) {
        if (change.status !== 'R') continue;
        const [oldPath, newPath] = change.paths;
        const inheritedRoles = new Set([
          ...(rolesByPath.get(oldPath) || []),
          ...(rolesByPath.get(newPath) || []),
        ]);
        if (inheritedRoles.size === 0) continue;
        for (const renamedPath of [oldPath, newPath]) {
          let roles = rolesByPath.get(renamedPath);
          if (!roles) {
            roles = new Set();
            rolesByPath.set(renamedPath, roles);
            addedPredecessor = true;
          }
          for (const role of inheritedRoles) roles.add(role);
        }
      }
    }
    if (!addedPredecessor) break;
  }
  if (renameDiscoveryRounds >= 64) throw new Error('Git history rename discovery exceeded 64 path expansions.');

  const commitBySha = new Map();
  const eventByRef = new Map();
  for (const [logOrder, commit] of parsedCommits.entries()) {
    if (!commitBySha.has(commit.sha)) {
      commitBySha.set(commit.sha, { sha: commit.sha, timestamp: commit.timestamp, logOrder });
    }
    for (const change of commit.changes) {
      if (change.status === 'D') continue;
      const changedPath = change.status === 'R' ? change.paths[1] : change.paths.at(-1);
      const roles = rolesByPath.get(changedPath);
      if (!roles || roles.size === 0) continue;
      const key = `${commit.sha}\0${changedPath}`;
      const previous = eventByRef.get(key);
      if (previous) for (const role of roles) previous.roles.add(role);
      else eventByRef.set(key, { sha: commit.sha, timestamp: commit.timestamp, path: changedPath, roles: new Set(roles) });
    }
  }

  const orderedCommits = [...commitBySha.values()].sort((a, b) =>
    b.timestamp - a.timestamp || a.logOrder - b.logOrder);
  const commitOrder = new Map(orderedCommits.map((commit, index) => [commit.sha, index]));
  const commits = orderedCommits.map(({ logOrder: _logOrder, ...commit }) => commit);
  const events = [...eventByRef.values()].sort((a, b) =>
    (commitOrder.get(a.sha) ?? 0) - (commitOrder.get(b.sha) ?? 0)
      || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (events.length === 0) return { commits, events: [], renameDiscoveryRounds: renameDiscoveryRounds + 1 };

  const refs = events.map(({ sha, path: file }) => `${sha}:${file}`);
  const output = git(['cat-file', '--batch-check'], {
    cwd: rootDir,
    quiet: true,
    input: `${refs.join('\n')}\n`,
  });
  const lines = output.trimEnd().split('\n');
  if (lines.length !== events.length) throw new Error('Git returned an incomplete historical slice object index.');
  const withOids = events.map((event, index) => {
    const [oid, type, size] = lines[index].split(/\s+/u);
    if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u.test(oid || '') || type !== 'blob' || !Number.isFinite(Number(size))) {
      throw new Error(`Historical slice blob is unavailable: ${event.sha}:${event.path}`);
    }
    return { ...event, oid };
  });
  return { commits, events: withOids, renameDiscoveryRounds: renameDiscoveryRounds + 1 };
}

/**
 * Whether a `url:` source identity carries a posting-specific token in its last
 * path segment or its query. A token only in an ancestor segment names a board
 * or a tenant. Identities that are not URLs are declared per posting.
 */
function namesOnePosting(identity) {
  if (!identity.startsWith('url:')) return true;
  const url = identity.slice(4).toLowerCase().replace(/\/+$/, '');
  const key = mergeUrlKey(url);
  // `url:` = no token; `req:<host>:num:…` = the vendor rules' tenant fallback.
  if (key.startsWith('url:') || /:(?:num|hex|url):/.test(key)) return false;
  if (key.startsWith('req:')) return true;
  const token = key.slice(key.indexOf(':') + 1);
  const [beforeQuery, ...query] = url.split('#')[0].split('?');
  return `${beforeQuery.split('/').pop()}?${query.join('?')}`.includes(token);
}

/**
 * Collect the identities that name a page, not a posting (a listing URL). Such
 * an identity never proves on its own that a recovered payload is already
 * archived. Three signals:
 *   - two postings under it in one version of the slice;
 *   - two `#fragment`s under it over history;
 *   - for a URL without a posting token, sightings anywhere in history or in the
 *     archive that no chain of shared ids or slugs connects: successive
 *     postings of a one-vacancy listing are never open in the same version.
 * A URL that names one posting needs no link, so a rename that also changes the
 * id is still recognised.
 */
function createListingIdentityCollector() {
  const ambiguous = new Set();
  const fragmentByIdentity = new Map();
  const groupsByIdentity = new Map(); // identity -> disjoint Set<id/slug key>[]

  const addSighting = (identity, record) => {
    if (!identity || namesOnePosting(identity)) return;
    const slugs = [
      record.slug,
      ...Object.values(record.slugByLocale || {}),
      ...(record.previousSlugs || []),
      ...Object.values(record.previousSlugsByLocale || {}).flat(),
    ].filter(Boolean);
    const keys = [
      ...(record.id ? [`id:${record.id}`] : []),
      ...slugs.map((slug) => `slug:${slug}`),
    ];
    if (keys.length === 0) return;
    // Repeated blob versions arrive often in the history walk. Set union is
    // idempotent, so retaining a JSON signature per sighting only grows memory
    // without changing the component/ambiguity result.
    const merged = new Set(keys);
    const apart = [];
    for (const group of groupsByIdentity.get(identity) || []) {
      if (keys.some((key) => group.has(key))) for (const key of group) merged.add(key);
      else apart.push(group);
    }
    groupsByIdentity.set(identity, [...apart, merged]);
  };

  return {
    isAmbiguous: (identity) => ambiguous.has(identity)
      || (groupsByIdentity.get(identity)?.length || 0) > 1,
    identityCount: () => groupsByIdentity.size,
    evidenceCount: () => [...groupsByIdentity.values()]
      .reduce((total, groups) => total + groups.reduce((count, group) => count + group.size, 0), 0),
    addArchiveRow(row) {
      for (const identity of archiveRecordSourceIdentities(row)) {
        addSighting(identity, row || {});
      }
    },
    addVersion(jobs) {
      for (const identity of ambiguousJobIdentities(jobs)) ambiguous.add(identity);
      for (const job of jobs) {
        // The record built from this job also declares its identity history, and
        // the index matches on it. Sightings only: the job's own `#fragment`
        // says nothing about those older identities.
        for (const identity of archiveRecordSourceIdentities(job)) addSighting(identity, job);
        const url = String(job?.url || '');
        const hashAt = url.indexOf('#');
        const fragment = hashAt < 0 ? null : url.slice(hashAt);
        for (const identity of new Set([job?.sourceIdentity, buildStableJobIdentity(job || {})])) {
          if (!identity) continue;
          addSighting(identity, job || {});
          if (fragment === null) continue;
          const seen = fragmentByIdentity.get(identity);
          if (seen === undefined) fragmentByIdentity.set(identity, fragment);
          else if (seen !== fragment) ambiguous.add(identity);
        }
      }
    },
  };
}

function routeOwnerIdentities(record) {
  return stablePostingIdentities(record);
}

function archiveSlotKey(record) {
  const slug = String(record?.slug || '').trim();
  const ownership = slug
    ? jobDetailOwnershipPathsFor('it', slug, record, { expired: true })
    : null;
  if (ownership) return ownership.paths[0];
  return `unresolved:${JSON.stringify([
    slug,
    String(record?.canton || ''),
  ])}`;
}

function archiveEntryKey(record) {
  const id = String(record?.id ?? record?.externalId ?? record?.jobId ?? '').trim();
  const sourceIdentity = String(record?.sourceIdentity || '').trim();
  const owner = id
    ? `id:${id}\u0000source:${sourceIdentity}`
    : sourceIdentity
      ? `source:${sourceIdentity}\u0000firstSeen:${String(record?.firstSeenAt || record?.title || '')}`
      : `unknown:${String(record?.firstSeenAt || record?.title || '')}\u0000company:${String(record?.companyKey || '')}`;
  return `${archiveSlotKey(record)}\u0000${owner}`;
}

/**
 * Archive rows by posting identity. Two rows can name the same posting only
 * when they share an identity, so a lookup reads those rows and not the whole
 * archive: coop-ticino holds thousands of rows and recovers thousands more, and
 * comparing each pair took over ninety minutes (run 53224720159).
 *
 * A row is added again after every change: it may have gained an identity.
 */
export function createPostingIdentityIndex(records = []) {
  const rowsByIdentity = new Map();
  const identitiesByRow = new Map();
  const add = (record) => {
    const known = identitiesByRow.get(record) ?? new Set();
    identitiesByRow.set(record, known);
    for (const identity of routeOwnerIdentities(record)) {
      if (known.has(identity)) continue;
      known.add(identity);
      const rows = rowsByIdentity.get(identity);
      if (rows) rows.add(record);
      else rowsByIdentity.set(identity, new Set([record]));
    }
  };
  for (const record of records) add(record);
  return {
    add,
    remove(record) {
      for (const identity of identitiesByRow.get(record) ?? []) rowsByIdentity.get(identity)?.delete(record);
      identitiesByRow.delete(record);
    },
    /** Every row that shares at least one identity with `entry`. */
    sharing(entry) {
      const rows = new Set();
      for (const identity of routeOwnerIdentities(entry)) {
        for (const row of rowsByIdentity.get(identity) ?? []) rows.add(row);
      }
      return rows;
    },
  };
}

function hasSamePostingAcrossDistinctPaths(entry, records, isAmbiguousIdentity) {
  const entryIdentities = routeOwnerIdentities(entry);
  if (entryIdentities.size === 0) return false;
  const byLocaleSlug = (claims) => {
    const grouped = new Map();
    for (const claim of claims) {
      const key = `${claim.locale}:${claim.slug}`;
      const group = grouped.get(key) || { unresolved: false, paths: new Set() };
      if (!claim.resolved) group.unresolved = true;
      else if (claim.path) group.paths.add(claim.path);
      grouped.set(key, group);
    }
    return grouped;
  };
  const entryRoutes = byLocaleSlug(jobDetailOwnershipRouteClaimsFor(entry, { expired: true }));
  const signature = (group) => group.unresolved
    ? null
    : JSON.stringify([...group.paths].sort());
  for (const record of records) {
    if (!sameProvenRouteOwner(entry, record, isAmbiguousIdentity)) continue;
    const otherRoutes = byLocaleSlug(jobDetailOwnershipRouteClaimsFor(record, { expired: true }));
    for (const [localeSlugKey, routeClaims] of entryRoutes) {
      if (!otherRoutes.has(localeSlugKey)) continue;
      if (signature(routeClaims) !== signature(otherRoutes.get(localeSlugKey))) return true;
    }
  }
  return false;
}

export function collapseBackfillArchiveCandidates(records) {
  const parents = records.map((_, index) => index);
  const find = (index) => {
    let root = index;
    while (parents[root] !== root) root = parents[root];
    while (parents[index] !== index) {
      const next = parents[index];
      parents[index] = root;
      index = next;
    }
    return root;
  };
  const union = (left, right) => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parents[rightRoot] = leftRoot;
  };
  const facts = records.map((record) => {
    const paths = new Set();
    const byLocaleSlug = new Map();
    for (const claim of jobDetailOwnershipRouteClaimsFor(record, { expired: true })) {
      const localeSlugKey = `${claim.locale}:${claim.slug}`;
      const group = byLocaleSlug.get(localeSlugKey) || { unresolved: false, paths: new Set() };
      if (!claim.resolved) group.unresolved = true;
      else if (claim.path) {
        group.paths.add(claim.path);
        paths.add(claim.path);
      }
      byLocaleSlug.set(localeSlugKey, group);
    }
    for (const [key, group] of byLocaleSlug) {
      byLocaleSlug.set(key, group.unresolved ? null : JSON.stringify([...group.paths].sort()));
    }
    return { paths, byLocaleSlug };
  });

  const ownerByCompanyAndPath = new Map();
  for (let index = 0; index < records.length; index += 1) {
    const companyKey = String(records[index]?.companyKey || '').trim();
    if (!companyKey) continue;
    for (const route of facts[index].paths) {
      const key = `${companyKey}\u0000${route}`;
      const previous = ownerByCompanyAndPath.get(key);
      if (previous === undefined) ownerByCompanyAndPath.set(key, index);
      else union(previous, index);
    }
  }

  const components = new Map();
  for (let index = 0; index < records.length; index += 1) {
    const root = find(index);
    const component = components.get(root) || [];
    component.push(index);
    components.set(root, component);
  }

  const output = [];
  for (const indices of components.values()) {
    const component = indices.map((index) => records[index]);
    if (component.length < 2) {
      output.push(...component);
      continue;
    }
    const pathByLocaleSlug = new Map();
    let unsafeCoarseOverlap = false;
    for (const index of indices) {
      for (const [localeSlugKey, pathSignature] of facts[index].byLocaleSlug) {
        if (pathByLocaleSlug.has(localeSlugKey)
          && (pathSignature === null || pathByLocaleSlug.get(localeSlugKey) === null
            || pathByLocaleSlug.get(localeSlugKey) !== pathSignature)) {
          unsafeCoarseOverlap = true;
          break;
        }
        pathByLocaleSlug.set(localeSlugKey, pathSignature);
      }
      if (unsafeCoarseOverlap) break;
    }
    if (unsafeCoarseOverlap) {
      output.push(...component);
      continue;
    }
    output.push(...collapseDuplicateRouteEntries(
      component,
      { source: 'backfill-expired-from-history' },
    ).entries);
  }
  return output.sort((a, b) => compareExpiredAt(b.expiredAt, a.expiredAt));
}

/**
 * Return exact archive routes claimed by more than one archived record.
 *
 * @param {Array<Record<string, unknown>>} records
 * @returns {string[]}
 */
export function duplicateExpiredRouteKeys(records) {
  /** @type {Map<string, number>} */
  const holdersByPath = new Map();
  for (const record of records) {
    for (const claim of jobDetailOwnershipRouteClaimsFor(record, { expired: true })) {
      if (!claim.resolved || !claim.path) continue;
      holdersByPath.set(claim.path, (holdersByPath.get(claim.path) || 0) + 1);
    }
  }
  return [...holdersByPath.entries()].filter(([, count]) => count > 1).map(([route]) => route);
}

function sameProvenRouteOwner(left, right, isAmbiguousIdentity) {
  const leftIdentities = routeOwnerIdentities(left);
  const rightIdentities = routeOwnerIdentities(right);
  if (leftIdentities.size === 0 || rightIdentities.size === 0) return false;
  if (!archiveRecordNamesPosting(left, right)) return false;
  return [...leftIdentities].some((identity) => rightIdentities.has(identity)
    && (identity.startsWith('id:') || !isAmbiguousIdentity(identity)));
}

function routeOwnersByKey(records) {
  const owners = new Map();
  const identitiesByRecord = new Map();
  for (const { record, source } of records) {
    let identities = identitiesByRecord.get(record);
    if (!identities) {
      identities = routeOwnerIdentities(record);
      identitiesByRecord.set(record, identities);
    }
    const claims = jobDetailOwnershipRouteClaimsFor(record || {}, { expired: source === 'expired' });
    for (const claim of claims) {
      const routeOwners = owners.get(claim.routeKey) || [];
      routeOwners.push({
        record,
        source,
        identities,
        locale: claim.locale,
        slug: claim.slug,
        canton: claim.canton,
        routeResolved: claim.resolved,
      });
      owners.set(claim.routeKey, routeOwners);
    }
  }
  return owners;
}

function routeSnapshotRecord(routeKey, holders, isAmbiguousIdentity) {
  const owners = new Set();
  const cantons = new Set();
  const ownerGroups = [];
  for (const holder of holders) {
    if (holder.identities.size === 0) owners.add('unknown');
    else for (const identity of holder.identities) owners.add(identity);
    ownerGroups.push({
      identities: [...holder.identities].sort(),
      proven: [...holder.identities]
        .filter((identity) => identity.startsWith('id:') || !isAmbiguousIdentity(identity))
        .sort(),
      declared: [...declaredSourcePostingIdentities(holder.record)].sort(),
    });
    if (holder.canton) cantons.add(holder.canton);
  }
  ownerGroups.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return {
    routeKey,
    locale: holders[0]?.locale,
    slug: holders[0]?.slug,
    owners: [...owners].sort(),
    ownerGroups,
    cantons: [...cantons].sort(),
    resolved: holders.every((holder) => holder.routeResolved),
  };
}

function routeSnapshot(ownersByKey, isAmbiguousIdentity) {
  return [...ownersByKey.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([routeKey, holders]) => routeSnapshotRecord(routeKey, holders, isAmbiguousIdentity));
}

function unresolvedKeyOf({ locale, slug }) {
  return `unresolved:${JSON.stringify([locale, slug])}`;
}

export function writeRouteEvidenceJsonl(filePath, {
  crawlerKey, beforeByKey, candidateByKey, afterByKey, isAmbiguousIdentity, reasons,
}) {
  const maps = [beforeByKey, candidateByKey, afterByKey];
  const totals = Object.fromEntries(ROUTE_REASONS.map((reason) => [reason, 0]));
  const samples = new Map();
  let unchanged = 0;
  const identities = new WeakMap();
  const ownerFacts = (holder) => {
    if (!identities.has(holder.record)) {
      const all = [...routeOwnerIdentities(holder.record)].sort();
      identities.set(holder.record, {
        proven: all.filter((id) => id.startsWith('id:') || !isAmbiguousIdentity(id)),
        declared: [...declaredSourcePostingIdentities(holder.record)].sort(),
      });
    }
    return identities.get(holder.record);
  };
  const view = (holder) => ({
    ...ownerFacts(holder),
    source: holder.source,
    locale: holder.locale,
    routeSlug: holder.slug,
    resolved: holder.routeResolved,
    canton: holder.canton || '',
    identities: [...holder.identities].sort(),
    slug: holder.identities.size === 0 ? holder.record.slug || '' : '',
    title: holder.identities.size === 0 ? holder.record.title || '' : '',
  });
  const sameHolders = (left, right) => {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    const leftViews = left.map(view);
    const rightViews = right.map(view);
    return isDeepStrictEqual(leftViews, rightViews)
      || isDeepStrictEqual(leftViews.map((holder) => JSON.stringify(holder)).sort(),
        rightViews.map((holder) => JSON.stringify(holder)).sort());
  };
  const visit = (key) => {
    const matches = ROUTE_REASONS.filter((reason) => reasons[reason]?.has(key));
    if (matches.length === 0) {
      const [before, candidate, after] = maps.map((map) => map.get(key) || []);
      if (sameHolders(before, candidate) && sameHolders(before, after)) {
        unchanged++;
        return;
      }
      matches.push('changed');
    }
    const sampledFor = matches.filter((reason) => ++totals[reason] <= ROUTE_SAMPLE_LIMIT);
    if (sampledFor.length > 0) samples.set(key, sampledFor);
  };
  for (let phase = 0; phase < maps.length; phase++) {
    for (const key of maps[phase].keys()) {
      if (!maps.slice(0, phase).some((map) => map.has(key))) visit(key);
    }
  }

  // Per una chiave senza cantone servono anche i titolari delle rotte risolte dello stesso slug.
  const includePeers = [...samples.keys()].some((key) => key.startsWith('unresolved:'));
  const related = maps.map((map) => {
    const groups = new Map();
    if (!includePeers) return groups;
    for (const [key, holders] of map) {
      if (key.startsWith('unresolved:')) continue;
      for (const holder of holders) {
        const unresolvedKey = unresolvedKeyOf(holder);
        if (!samples.has(unresolvedKey)) continue;
        const peers = groups.get(unresolvedKey) || [];
        peers.push(holder);
        groups.set(unresolvedKey, peers);
      }
    }
    return groups;
  });
  const append = (record) => fs.appendFileSync(filePath, `${JSON.stringify({ crawlerKey, ...record })}\n`, 'utf8');
  append({ type: 'snapshot-start', schemaVersion: 3, counts: maps.map((map) => map.size) });
  for (const [routeKey, sampledFor] of samples) {
    // I gruppi indicano uguaglianza profonda della scheda senza esportarne il contenuto.
    const phases = maps.map((map) => map.get(routeKey) || []);
    const records = [];
    for (const holders of phases) {
      for (const holder of holders) {
        if (holder.identities.size === 0
          && !records.some((record) => isDeepStrictEqual(record, holder.record))) records.push(holder.record);
      }
    }
    const encode = (holder) => {
      const exact = records.findIndex((record) => isDeepStrictEqual(record, holder.record));
      return { ...view(holder), exact: exact < 0 ? null : exact };
    };
    append({
      type: 'route-sample', routeKey, sampledFor,
      phases: phases.map((holders) => holders.map(encode)),
      peers: related.map((map) => (map.get(routeKey) || []).map(view)),
    });
  }
  append({
    type: 'snapshot-end', unchanged, samples: samples.size,
    reasons: Object.fromEntries(ROUTE_REASONS.map((reason) => [
      reason, { total: totals[reason], truncated: totals[reason] > ROUTE_SAMPLE_LIMIT },
    ])),
  });
}

function addRouteOwnershipConflictKeys(ownersByKey, isAmbiguousIdentity, conflicts) {
  for (const [routeKey, holders] of ownersByKey) {
    if (holders.length < 2) continue;
    for (let left = 0; left < holders.length; left += 1) {
      let conflicted = false;
      for (let right = left + 1; right < holders.length; right += 1) {
        if (holders[left].routeResolved && holders[right].routeResolved
          && sameProvenRouteOwner(holders[left].record, holders[right].record, isAmbiguousIdentity)) continue;
        conflicts.add(routeKey);
        conflicted = true;
        break;
      }
      if (conflicted) break;
    }
  }
  const byLocaleSlug = new Map();
  for (const holders of ownersByKey.values()) {
    for (const holder of holders) {
      const key = `${holder.locale}:${holder.slug}`;
      const group = byLocaleSlug.get(key) || { resolved: null, unresolved: null };
      if (holder.routeResolved) group.resolved ||= holder;
      else group.unresolved ||= holder;
      byLocaleSlug.set(key, group);
    }
  }
  for (const [localeSlugKey, group] of byLocaleSlug) {
    if (!group.unresolved || !group.resolved) continue;
    const [locale, ...slugParts] = localeSlugKey.split(':');
    const slug = slugParts.join(':');
    const routeKey = `unresolved:${JSON.stringify([locale, slug])}`;
    if (conflicts.has(routeKey)) continue;
    conflicts.add(routeKey);
  }
}

/**
 * Who claims each of `routeKeys`, one signature per record. An `unresolved:`
 * key names a locale and slug whose canton is unknown for some claimant, so it
 * collects every holder of that locale and slug.
 */
function routeClaimants(ownersByKey, routeKeys) {
  const claimants = new Map([...routeKeys].map((routeKey) => [routeKey, new Set()]));
  for (const [routeKey, holders] of ownersByKey) {
    for (const holder of holders) {
      const signature = JSON.stringify([
        holder.source,
        holder.canton || '',
        holder.identities.size > 0
          ? [...holder.identities].sort()
          : [holder.record?.slug || '', holder.record?.title || ''],
      ]);
      for (const key of new Set([routeKey, unresolvedKeyOf(holder)])) claimants.get(key)?.add(signature);
    }
  }
  return claimants;
}

export function conflictsAlreadyOnDisk(routeKeys, { before, after }) {
  if (routeKeys.size === 0) return new Set();
  const claimantsBefore = routeClaimants(before, routeKeys);
  const claimantsAfter = after.map((ownersByKey) => routeClaimants(ownersByKey, routeKeys));
  return new Set([...routeKeys].filter((routeKey) => {
    const known = claimantsBefore.get(routeKey);
    // Uguaglianza, non inclusione: chi sparisce dalla rotta è un proprietario perso.
    return known.size > 1
      && claimantsAfter.every((claimants) => claimants.get(routeKey).size === known.size
        && [...claimants.get(routeKey)].every((claimant) => known.has(claimant)));
  }));
}

function routeOwnerChanges(beforeByKey, afterByKey, isAmbiguousIdentity) {
  const lost = new Set();
  const added = new Set();
  const ownerChanged = new Set();
  const cantonLost = new Set();
  const unresolved = new Set();
  for (const routeKey of beforeByKey.keys()) if (!afterByKey.has(routeKey)) lost.add(routeKey);
  for (const routeKey of afterByKey.keys()) if (!beforeByKey.has(routeKey)) added.add(routeKey);
  const cantonsOf = (holders) => new Set(holders.map((holder) => holder.canton).filter(Boolean));
  const sameUnresolvedOwner = (left, right) => {
    if (left.identities.size > 0 && right.identities.size > 0) {
      return sameProvenRouteOwner(left.record, right.record, isAmbiguousIdentity);
    }
    return isDeepStrictEqual(left.record, right.record);
  };
  for (const [routeKey, currentHolders] of afterByKey) {
    for (const current of currentHolders) {
      if (current.routeResolved) continue;
      const priorHolders = beforeByKey.get(routeKey) || [];
      if (!priorHolders.some((prior) => !prior.routeResolved && sameUnresolvedOwner(prior, current))) {
        unresolved.add(routeKey);
      }
    }
  }
  for (const [routeKey, priorHolders] of beforeByKey) {
    const currentHolders = afterByKey.get(routeKey);
    if (!currentHolders) {
      if (cantonsOf(priorHolders).size > 0) cantonLost.add(routeKey);
      continue;
    }
    const hadKnownOwner = priorHolders.some((holder) => holder.identities.size > 0);
    const everyPriorOwnerLost = priorHolders
      .filter((holder) => holder.identities.size > 0)
      .some((holder) => !currentHolders.some((current) =>
        sameProvenRouteOwner(holder.record, current.record, isAmbiguousIdentity)));
    // An identity-less holder cannot be matched to a different record through
    // posting identity. Pair exact record values one-to-one so a route
    // collapsing from an unknown owner onto a known owner (or another unknown
    // row) fails closed instead of silently deleting its evidence. Deep
    // comparison uses existing records directly and retains no full-record copies.
    const unmatchedCurrentUnknown = currentHolders.filter((holder) => holder.identities.size === 0);
    const unknownHolderLost = priorHolders
      .filter((holder) => holder.identities.size === 0)
      .some((prior) => {
        const matchIndex = unmatchedCurrentUnknown.findIndex((current) =>
          isDeepStrictEqual(prior.record, current.record));
        if (matchIndex < 0) return true;
        unmatchedCurrentUnknown.splice(matchIndex, 1);
        return false;
      });
    if (unknownHolderLost || (hadKnownOwner && everyPriorOwnerLost)) {
      ownerChanged.add(routeKey);
    }
    const currentCantons = cantonsOf(currentHolders);
    if ([...cantonsOf(priorHolders)].some((canton) => !currentCantons.has(canton))) cantonLost.add(routeKey);
  }
  return { lost, added, ownerChanged, cantonLost, unresolved };
}

/**
 * Backfill one crawler's expired archive. The directories are parameters so a
 * test can run the real history walk inside a throwaway git repository.
 */
export function processSlice(sliceFile, {
  rootDir = ROOT,
  byCrawlerDir = path.join(rootDir, 'data', 'jobs', 'by-crawler'),
  expiredDir = path.join(rootDir, 'data', 'jobs', 'expired', 'by-crawler'),
  deduplicateHistoryBlobs = true,
  includeRouteSnapshots = Boolean(process.env.BACKFILL_ROUTE_EVIDENCE_PATH),
  onRouteEvidence = null,
} = {}) {
  const crawlerKey = path.basename(sliceFile, '.json');
  const currentRel = `data/jobs/by-crawler/${sliceFile}`;
  // The archive is the monolith plus its `<key>.shard-NNN.json` files
  // (scripts/lib/expired-slice-store.mjs): walk the history of each of them.
  const expiredRels = [
    `data/jobs/expired/by-crawler/${sliceFile}`,
    ...listExpiredSliceFiles(crawlerKey, { dir: expiredDir })
      .filter((file) => file.index > 0)
      .map((file) => `data/jobs/expired/by-crawler/${file.name}`),
  ];
  const currentPath = path.join(byCrawlerDir, sliceFile);
  if (!fs.existsSync(currentPath)) return null;

  const currentBlob = fs.readFileSync(currentPath, 'utf-8');
  const currentContext = { crawlerKey, relativePath: currentRel };
  const currentPayload = parseSlice(currentBlob, currentContext);
  const currentJobs = jobsFromParsedSlice(currentPayload, currentContext);
  const phaseStartedAt = Date.now();
  const currentIds = new Set(currentJobs.map((j) => j.id).filter(Boolean));
  const currentSlugs = new Set(currentJobs.map((j) => j.slug).filter(Boolean));

  // --all is required here: the 2026-05-27 history rewrite (PR #645)
  // stranded the pre-rewrite branch tips. Those refs hold recoverable rows.
  // One path-set walk covers the active slice and all current expired shards;
  // rename pairs expand the path set until predecessor history is included.
  const discovery = discoverHistoryBlobRefs([
    { path: currentRel, role: 'active' },
    ...expiredRels.map((file) => ({ path: file, role: 'expired' })),
  ], { rootDir });
  const discoveredCommits = discovery.commits;
  if (discoveredCommits.length === 0) return null;
  const sliceCommitRecords = MAX_COMMITS > 0
    ? discoveredCommits.slice(0, MAX_COMMITS)
    : discoveredCommits;
  const sliceCommits = sliceCommitRecords.map(({ sha }) => sha);
  const selectedCommitSet = new Set(sliceCommits);
  const historyEvents = discovery.events.filter((event) => selectedCommitSet.has(event.sha));

  // Walk commits NEWEST → OLDEST (git log default order). First time we see
  // a lost id wins — that's the most recent version of the job. The compact
  // metadata index sees every historical version, including jobs that are
  // active today, so legacy archive entries can recover firstSeenAt too.
  const lostById = new Map();
  // Ids whose most recent historical version was held out of publication for
  // translation: never public, so never archived (no expired soft-landing).
  const heldLostIds = new Set();
  const historicalExpiredByRoute = new Map();
  const historicalIndex = createFirstSeenMetadataIndex();
  const listingIdentities = createListingIdentityCollector();
  listingIdentities.addVersion(currentJobs);
  const eventsByCommit = new Map();
  const rolesByOid = new Map();
  for (const event of historyEvents) {
    const inCommit = eventsByCommit.get(event.sha) || [];
    inCommit.push(event);
    eventsByCommit.set(event.sha, inCommit);
    const roles = rolesByOid.get(event.oid) || new Set();
    for (const role of event.roles) roles.add(role);
    rolesByOid.set(event.oid, roles);
  }
  const parsedOids = new Set();
  let historyBlobParseCount = 0;
  let lastPhaseCommitCount = 0;
  const phaseLogPath = process.env.BACKFILL_PHASE_LOG;
  const recordPhase = (entry) => {
    if (!phaseLogPath) return;
    fs.appendFileSync(phaseLogPath, `${JSON.stringify({
      crawlerKey,
      elapsedMs: Date.now() - phaseStartedAt,
      rssBytes: process.memoryUsage().rss,
      ...entry,
    })}\n`);
  };
  recordPhase({
    phase: 'history-listed',
    commits: sliceCommits.length,
    blobRefs: historyEvents.length,
    distinctBlobs: rolesByOid.size,
    renameDiscoveryRounds: discovery.renameDiscoveryRounds,
  });

  const processActiveBlob = (jobs) => {
    listingIdentities.addVersion(jobs);
    for (const job of jobs) {
      historicalIndex.add(job);
      if (!job?.id || !job?.slug) continue;
      if (currentIds.has(job.id)) continue;
      if (currentSlugs.has(job.slug)) continue; // same slug, different id — treat as kept
      if (lostById.has(job.id) || heldLostIds.has(job.id)) continue;
      if (isHeldFromPublication(job)) {
        heldLostIds.add(job.id);
        continue;
      }
      lostById.set(job.id, JSON.stringify(job));
    }
  };
  const processExpiredBlob = (jobs) => {
    for (const entry of jobs) {
      if (!entry?.slug) continue;
      const routeSlotKey = archiveEntryKey(entry);
      const previous = historicalExpiredByRoute.get(routeSlotKey);
      if (!previous || compareExpiredAt(previous.expiredAt, entry.expiredAt) < 0) {
        historicalExpiredByRoute.set(routeSlotKey, {
          routeSlotKey,
          expiredAt: entry.expiredAt,
          json: JSON.stringify(entry),
        });
      }
    }
  };

  for (let commitIndex = 0; commitIndex < sliceCommits.length; commitIndex += 1) {
    const sha = sliceCommits[commitIndex];
    for (const event of eventsByCommit.get(sha) || []) {
      if (deduplicateHistoryBlobs && parsedOids.has(event.oid)) continue;
      const blob = git(['cat-file', 'blob', event.oid], { quiet: true, cwd: rootDir });
      const jobs = readJobsFromSlice(blob, {
        crawlerKey,
        relativePath: event.path,
        revision: event.sha,
      });
      historyBlobParseCount += 1;
      if (deduplicateHistoryBlobs) {
        parsedOids.add(event.oid);
        const roles = rolesByOid.get(event.oid) || event.roles;
        if (roles.has('active')) processActiveBlob(jobs);
        if (roles.has('expired')) processExpiredBlob(jobs);
      } else {
        if (event.roles.has('active')) processActiveBlob(jobs);
        if (event.roles.has('expired')) processExpiredBlob(jobs);
      }
    }
    if ((commitIndex + 1) % 10 === 0 || commitIndex + 1 === sliceCommits.length) {
      lastPhaseCommitCount = commitIndex + 1;
      recordPhase({
        phase: 'history-walk',
        commitsScanned: lastPhaseCommitCount,
        commitTotal: sliceCommits.length,
        parsedBlobs: historyBlobParseCount,
        distinctBlobs: rolesByOid.size,
        listingIdentityCount: listingIdentities.identityCount(),
        listingEvidenceCount: listingIdentities.evidenceCount(),
      });
    }
  }

  // No early return on an empty `lostById`: the existing slice still gets its
  // ingress repair below, which is the whole point of reading it.

  // Read any existing expired slice, merge by slug. We keep entries whose
  // expiredAt is newer (the existing slice may already have entries from
  // PR #703 or earlier cleanup-jobs runs that we shouldn't downgrade).
  // Monolith + shards through the store. An unreadable file fails the run:
  // starting fresh would rewrite it with only the recovered rows.
  const existingShards = readExpiredSliceShards(crawlerKey, { dir: expiredDir });
  const existing = existingShards.flatMap((shard) => shard.rows);
  const routeOwnersBefore = routeOwnersByKey([
    ...currentJobs.map((record) => ({ record, source: 'active' })),
    ...existing.map((record) => ({ record, source: 'expired' })),
  ]);
  const bySlug = new Map();
  for (const ej of existing) {
    if (ej?.slug) bySlug.set(archiveEntryKey(ej), ej);
  }

  // Every sighting is in before the first identity lookup. Archive rows count
  // too: a bounded history may know a departed posting only from them.
  for (const row of existing) listingIdentities.addArchiveRow(row);
  for (const { json } of historicalExpiredByRoute.values()) {
    listingIdentities.addArchiveRow(JSON.parse(json));
  }
  // What the archive serves before this run: none of it may disappear below.
  const routesServedBefore = new Set(routeOwnersByKey(
    existing.map((record) => ({ record, source: 'expired' })),
  ).keys());
  // History keeps the rows an earlier run merged away. One that names no source
  // posting and holds only routes the archive already serves adds no URL, and
  // the route collapse never merges it into a record that does name one: adding
  // it back only gives those routes a second owner. Since the final gate stopped
  // committing the assembled slices, nothing repaired that on main (2026-11-28:
  // every duplicate route the checkpoints added to soh-solothurner-spitaeler,
  // tschuggen and buergenstock-hotels came from such a row).
  const addsOnlyServedRoutes = (entry) => archiveRecordSourceIdentities(entry).size === 0
    && [...routeOwnersByKey([{ record: entry, source: 'expired' }]).keys()]
      .every((route) => routesServedBefore.has(route));
  const indexArchive = () => createSameIdentityArchiveIndex([...bySlug.values()], {
    activeJobs: currentJobs,
    isAmbiguousIdentity: listingIdentities.isAmbiguous,
  });

  /**
   * Fold one recovered payload (historical archive row or lost active job) into
   * the archive. Both merge directions carry the loser's routes: the newer
   * payload wins the content, never the right to forget a served URL. Work done
   * on an already-archived posting is counted in `recoveredFromHistory`.
   *
   * @returns {boolean} whether `entry` became a new record
   */
  const recover = (entry, identityIndex, postings) => {
    const slotKey = archiveEntryKey(entry);
    const previous = bySlug.get(slotKey);
    // The slug alone is not the posting. Unless its holder declares this source
    // posting, look for the record that does (a rename or a collision alias).
    const sameIdentityAtDifferentPath = hasSamePostingAcrossDistinctPaths(
      entry,
      postings.sharing(entry),
      listingIdentities.isAmbiguous,
    );
    if ((!previous || !archiveRecordSourceIdentities(previous).has(entry.sourceIdentity))
      && !sameIdentityAtDifferentPath) {
      const absorbed = identityIndex.absorb(entry);
      if (absorbed) {
        postings.add(absorbed.record);
        if (absorbed.changed) recoveredFromHistory++;
        return false;
      }
    }
    if (!previous) {
      if (addsOnlyServedRoutes(entry)) return false;
      bySlug.set(slotKey, entry);
      identityIndex.add(entry);
      postings.add(entry);
      return true;
    }
    const source = `backfill-expired-from-history/${sliceFile}`;
    if (compareExpiredAt(previous.expiredAt, entry.expiredAt) < 0) {
      let routeCapRefused = false;
      let routeOwnershipRefused = false;
      mergeExpiredRouteEvidence(
        entry,
        previous,
        source,
        {
          onLegacyRouteCapRefusal: () => { routeCapRefused = true; },
          onUnresolvedRouteOwnershipRefusal: () => { routeOwnershipRefused = true; },
        },
      );
      // The existing record remains the proven owner of its older routes;
      // replacing it would turn a cap refusal into an archive 404.
      if (routeCapRefused || routeOwnershipRefused) return false;
      identityIndex.remove(previous);
      postings.remove(previous);
      mergeSourceIdentityHistory(entry, previous);
      bySlug.set(slotKey, entry);
      identityIndex.add(entry);
      postings.add(entry);
      recoveredFromHistory++;
      return false;
    }
    identityIndex.update(previous, () => {
      let routeOwnershipRefused = false;
      const routeEvidenceChanged = mergeExpiredRouteEvidence(previous, entry, source, {
        onUnresolvedRouteOwnershipRefusal: () => { routeOwnershipRefused = true; },
      });
      // Do not merge source identities when route ownership could not be
      // proven: that would make the unknown canton look like an owned route.
      if (routeOwnershipRefused) return false;
      const sourceIdentityChanged = mergeSourceIdentityHistory(previous, entry);
      if (routeEvidenceChanged || sourceIdentityChanged) recoveredFromHistory++;
    });
    postings.add(previous);
    return false;
  };

  // Newest first: of several recovered payloads of one posting, the latest
  // becomes the record and the older ones only add what it does not serve.
  const newestFirst = (a, b) => compareExpiredAt(b.expiredAt, a.expiredAt);
  let recoveredFromHistory = 0;
  const historicalIdentityIndex = indexArchive();
  const historicalPostings = createPostingIdentityIndex(bySlug.values());
  // Rows whose slug the archive still holds go first, so that their routes count
  // as served when the vanished slugs are examined.
  const historicalEntries = [...historicalExpiredByRoute.values()]
    .sort(newestFirst);
  for (const candidate of [
    ...historicalEntries.filter((entry) => bySlug.has(entry.routeSlotKey)),
    ...historicalEntries.filter((entry) => !bySlug.has(entry.routeSlotKey)),
  ]) {
    const entry = JSON.parse(candidate.json);
    if (recover(entry, historicalIdentityIndex, historicalPostings)) recoveredFromHistory++;
  }
  recordPhase({ phase: 'archive-merged', archiveRows: bySlug.size, historicalRows: historicalEntries.length });

  // Older archives predate sourceIdentity/firstSeenAt. Enrich them from the
  // complete Git history before merging newly recovered drops. This also
  // handles a vacancy that is active again today: it need not be absent from
  // the current slice to have a durable first-seen date in the archive.
  const metadata = historicalIndex.enrich([...bySlug.values()]);
  const activeMetadata = historicalIndex.enrichActive(currentJobs);

  let added = 0;
  // Indexed after the enrichment, which gives legacy rows their sourceIdentity.
  const lostIdentityIndex = indexArchive();
  const lostPostings = createPostingIdentityIndex(bySlug.values());
  for (const serialized of lostById.values()) {
    const entry = buildExpiredEntry(JSON.parse(serialized));
    if (recover(entry, lostIdentityIndex, lostPostings)) added++;
  }
  recordPhase({ phase: 'lost-jobs-merged', archiveRows: bySlug.size, lostJobs: lostById.size });

  // Repair AFTER the historical merge, never before: stamping the run
  // timestamp on a legacy entry first would make it the MOST recent one, so
  // the refresh above would never fire and the degraded payload would keep the
  // soft landing — the comparator inverts, instead of the entry losing as it
  // does with an unorderable value.
  const repaired = normalizeExpiredAtEntries(
    [...bySlug.values()],
    { source: `backfill-expired-from-history/${sliceFile}` },
  );

  // A repair adds no slug, so `added` stays put: write it out anyway,
  // otherwise the unorderable value survives on disk until an unrelated add.
  // The slot index preserves separate emitted paths for equal locale slugs.
  // Collapse exact-path components independently so an unrelated canton
  // distinction cannot disable safe same-route dedup elsewhere in the slice.
  const archiveCandidates = [...bySlug.values()]
    .sort((a, b) => compareExpiredAt(b.expiredAt, a.expiredAt));
  const routesBefore = includeRouteSnapshots
    ? routeSnapshot(routeOwnersBefore, listingIdentities.isAmbiguous)
    : null;
  // Last boundary before the write: whatever step caused it, a route the
  // archive served on entry and nobody serves now would become a 404. Keep the
  // archive on disk untouched and say which routes were at stake.
  const routeOwnersAfter = routeOwnersByKey([
    ...currentJobs.map((record) => ({ record, source: 'active' })),
    ...archiveCandidates.map((record) => ({ record, source: 'expired' })),
  ]);
  const servedAfter = new Set(routeOwnersAfter.keys());
  const archived = collapseBackfillArchiveCandidates(archiveCandidates);
  const persistedRouteOwners = routeOwnersByKey([
    ...currentJobs.map((record) => ({ record, source: 'active' })),
    ...archived.map((record) => ({ record, source: 'expired' })),
  ]);
  const routesAfter = includeRouteSnapshots
    ? routeSnapshot(persistedRouteOwners, listingIdentities.isAmbiguous)
    : null;
  const candidateRouteChanges = routeOwnerChanges(routeOwnersBefore, routeOwnersAfter, listingIdentities.isAmbiguous);
  const persistedRouteChanges = routeOwnerChanges(routeOwnersBefore, persistedRouteOwners, listingIdentities.isAmbiguous);
  const routeChanges = {};
  for (const field of ['lost', 'added', 'ownerChanged', 'cantonLost', 'unresolved']) {
    routeChanges[field] = new Set(candidateRouteChanges[field]);
    for (const routeKey of persistedRouteChanges[field]) routeChanges[field].add(routeKey);
  }
  const ownershipConflictKeys = new Set();
  addRouteOwnershipConflictKeys(routeOwnersAfter, listingIdentities.isAmbiguous, ownershipConflictKeys);
  addRouteOwnershipConflictKeys(persistedRouteOwners, listingIdentities.isAmbiguous, ownershipConflictKeys);
  const lostDuringCollapse = new Set([...servedAfter].filter((routeKey) => !persistedRouteOwners.has(routeKey)));
  const duplicateArchiveRoutes = new Set(duplicateExpiredRouteKeys(archived));
  // Two postings already share these routes on disk. Refusing the slice keeps
  // the conflict and also drops every job it could recover: on 2027-01-01
  // a-group, with five such routes, stopped the whole batch. A conflict that
  // is new, or that gains a claimant, is still refused.
  const preexistingConflictKeys = conflictsAlreadyOnDisk(
    new Set([...ownershipConflictKeys, ...duplicateArchiveRoutes]),
    { before: routeOwnersBefore, after: [routeOwnersAfter, persistedRouteOwners] },
  );
  for (const routeKey of preexistingConflictKeys) {
    ownershipConflictKeys.delete(routeKey);
    duplicateArchiveRoutes.delete(routeKey);
  }
  if (preexistingConflictKeys.size > 0) {
    console.warn(
      `::warning::backfill-expired-from-history/${sliceFile}: ${preexistingConflictKeys.size} route(s) already `
      + `claimed by more than one posting, left as they are: ${[...preexistingConflictKeys].slice(0, 5).join(', ')}`,
    );
  }
  const droppedRoutes = new Set([...routesServedBefore].filter((routeKey) => !servedAfter.has(routeKey)));
  const refusedRouteKeys = new Set();
  for (const routeKeys of [
    droppedRoutes,
    lostDuringCollapse,
    duplicateArchiveRoutes,
    routeChanges.lost,
    routeChanges.ownerChanged,
    routeChanges.cantonLost,
    routeChanges.unresolved,
    ownershipConflictKeys,
  ]) {
    for (const routeKey of routeKeys) refusedRouteKeys.add(routeKey);
  }
  const historyComplete = MAX_COMMITS <= 0 || discoveredCommits.length <= sliceCommits.length;
  const nothingToRecover = historyComplete && lostById.size === 0 && added === 0
    && recoveredFromHistory === 0 && repaired === 0
    && metadata.enrichedEntries === 0 && activeMetadata.enrichedEntries === 0;
  if (onRouteEvidence) {
    onRouteEvidence({
      crawlerKey,
      beforeByKey: routeOwnersBefore,
      candidateByKey: nothingToRecover ? routeOwnersBefore : routeOwnersAfter,
      afterByKey: nothingToRecover ? routeOwnersBefore : persistedRouteOwners,
      isAmbiguousIdentity: listingIdentities.isAmbiguous,
      reasons: nothingToRecover ? {} : {
        ...routeChanges, ambiguous: ownershipConflictKeys, preexistingAmbiguous: preexistingConflictKeys,
        duplicateArchive: duplicateArchiveRoutes, collapseLost: lostDuringCollapse,
      },
    });
  }
  if (nothingToRecover) {
    console.warn(
      `::warning::backfill-expired-from-history/${sliceFile}: niente da recuperare `
      + `(added=0 recovered=0 enriched=0 lostJobs=0 activeEnriched=0; simulazione scartata: `
      + `lost=${routeChanges.lost.size} ownerChanged=${routeChanges.ownerChanged.size} `
      + `unresolved=${routeChanges.unresolved.size} ambiguous=${ownershipConflictKeys.size} `
      + `cantonLost=${routeChanges.cantonLost.size} duplicateArchive=${duplicateArchiveRoutes.size} `
      + `preexistingAmbiguous=${preexistingConflictKeys.size} routesAdded=${routeChanges.added.size} `
      + `refused=${refusedRouteKeys.size})`,
    );
    return {
      crawlerKey, scannedCommits: sliceCommits.length, historyCommitCount: discoveredCommits.length,
      historyComplete, historyBlobCount: rolesByOid.size, historyBlobParseCount,
      rssBytes: process.memoryUsage().rss, outcome: 'nothing-to-recover',
      lost: 0, lostJobs: 0, added: 0, recovered: 0, enriched: 0, activeEnriched: 0,
      routesAdded: 0, ownerChanged: 0, cantonLost: 0, unresolvedRoutes: 0,
      ambiguousRoutes: 0, preexistingAmbiguousRoutes: 0, duplicateArchiveRoutes: 0,
      collapseLostRoutes: 0, refusedRoutes: 0,
      ...(includeRouteSnapshots ? { routesBefore, routesAfter: routesBefore } : {}),
    };
  }
  if (refusedRouteKeys.size > 0 || !historyComplete) {
    console.error(
      `::error::backfill-expired-from-history/${sliceFile}: refusing to write the archive, `
      + `lost=${routeChanges.lost.size} ownerChanged=${routeChanges.ownerChanged.size} `
      + `cantonLost=${routeChanges.cantonLost.size} `
      + `unresolved=${routeChanges.unresolved.size} `
      + `collapseLost=${lostDuringCollapse.size} duplicateArchive=${duplicateArchiveRoutes.size} `
      + `ambiguous=${ownershipConflictKeys.size} historyComplete=${historyComplete} `
      + `routes=${[...refusedRouteKeys].slice(0, 10).join(', ')}`,
    );
    return {
      crawlerKey,
      scannedCommits: sliceCommits.length,
      historyCommitCount: discoveredCommits.length,
      historyComplete,
      historyBlobCount: rolesByOid.size,
      historyBlobParseCount,
      rssBytes: process.memoryUsage().rss,
      lost: routeChanges.lost.size,
      lostJobs: lostById.size,
      added: 0,
      recovered: 0,
      enriched: 0,
      activeEnriched: activeMetadata.enrichedEntries,
      proposed: { added, recovered: recoveredFromHistory, enriched: metadata.enrichedEntries, repaired },
      routesAdded: routeChanges.added.size,
      ownerChanged: routeChanges.ownerChanged.size,
      cantonLost: routeChanges.cantonLost.size,
      unresolvedRoutes: routeChanges.unresolved.size,
      ambiguousRoutes: ownershipConflictKeys.size,
      preexistingAmbiguousRoutes: preexistingConflictKeys.size,
      duplicateArchiveRoutes: duplicateArchiveRoutes.size,
      collapseLostRoutes: lostDuringCollapse.size,
      refusedRoutes: refusedRouteKeys.size,
      ...(includeRouteSnapshots ? { routesBefore, routesAfter } : {}),
    };
  }

  if (
    added === 0
    && recoveredFromHistory === 0
    && repaired === 0
    && metadata.enrichedEntries === 0
    && activeMetadata.enrichedEntries === 0
  ) {
    return {
      crawlerKey,
      scannedCommits: sliceCommits.length,
      historyCommitCount: discoveredCommits.length,
      historyComplete,
      historyBlobCount: rolesByOid.size,
      historyBlobParseCount,
      rssBytes: process.memoryUsage().rss,
      lost: routeChanges.lost.size,
      lostJobs: lostById.size,
      added: 0,
      recovered: 0,
      enriched: 0,
      activeEnriched: 0,
      routesAdded: routeChanges.added.size,
      ownerChanged: routeChanges.ownerChanged.size,
      cantonLost: routeChanges.cantonLost.size,
      unresolvedRoutes: routeChanges.unresolved.size,
      ambiguousRoutes: ownershipConflictKeys.size,
      preexistingAmbiguousRoutes: preexistingConflictKeys.size,
      duplicateArchiveRoutes: duplicateArchiveRoutes.size,
      collapseLostRoutes: lostDuringCollapse.size,
      refusedRoutes: 0,
      ...(includeRouteSnapshots ? { routesBefore, routesAfter } : {}),
    };
  }

  if (!DRY_RUN) {
    // Shard placement + the 90 MB ceiling on every file.
    writeExpiredSliceRows(crawlerKey, archived, { dir: expiredDir, existing: existingShards });
    if (activeMetadata.enrichedEntries > 0) {
      const nextPayload = Array.isArray(currentPayload)
        ? currentJobs
        : { ...(currentPayload || {}), jobs: currentJobs };
      writeJsonAtomic(currentPath, nextPayload);
    }
  }
  return {
    crawlerKey,
    scannedCommits: sliceCommits.length,
    historyCommitCount: discoveredCommits.length,
    historyComplete,
    historyBlobCount: rolesByOid.size,
    historyBlobParseCount,
    rssBytes: process.memoryUsage().rss,
    lost: routeChanges.lost.size,
    lostJobs: lostById.size,
    added: added + recoveredFromHistory,
    recovered: recoveredFromHistory,
    enriched: metadata.enrichedEntries,
    activeEnriched: activeMetadata.enrichedEntries,
    routesAdded: routeChanges.added.size,
    ownerChanged: routeChanges.ownerChanged.size,
    cantonLost: routeChanges.cantonLost.size,
    unresolvedRoutes: routeChanges.unresolved.size,
    ambiguousRoutes: ownershipConflictKeys.size,
    preexistingAmbiguousRoutes: preexistingConflictKeys.size,
    duplicateArchiveRoutes: duplicateArchiveRoutes.size,
    collapseLostRoutes: lostDuringCollapse.size,
    refusedRoutes: 0,
    ...(includeRouteSnapshots ? { routesBefore, routesAfter } : {}),
  };
}

function main() {
  const startedAt = Date.now();
  const routeEvidencePath = String(process.env.BACKFILL_ROUTE_EVIDENCE_PATH || '').trim();
  if (routeEvidencePath) {
    fs.mkdirSync(path.dirname(path.resolve(routeEvidencePath)), { recursive: true });
    fs.writeFileSync(routeEvidencePath, '');
  }
  if (!fs.existsSync(BY_CRAWLER_DIR)) {
    console.error(`❌ ${BY_CRAWLER_DIR} not found`);
    process.exitCode = 1;
    process.exit(1);
  }
  const files = listSliceFiles();
  const requestedKeys = onlyKeys.size > 0
    ? [...onlyKeys].sort()
    : files.map((file) => path.basename(file, '.json')).sort();
  const missingKeys = requestedKeys.filter((key) => !files.includes(`${key}.json`));
  if (files.length === 0) {
    console.log('ℹ️  No slice files matched.');
    writeRunReport({
      schemaVersion: 1,
      historySince: String(process.env.HISTORY_SINCE || 'all'),
      maxCommits: MAX_COMMITS,
      requestedKeys,
      processedKeys: [],
      missing: missingKeys,
      reports: [],
      complete: requestedKeys.length === 0,
      routeEvidenceRecords: 0,
      elapsedSeconds: Math.ceil((Date.now() - startedAt) / 1000),
      rssBytes: process.memoryUsage().rss,
      totals: { lost: 0, ownerChanged: 0, historyCommits: 0, scannedCommits: 0 },
    });
    if (requestedKeys.length > 0) process.exitCode = 1;
    return;
  }
  console.log(`🧮 Backfilling expired slices from history${DRY_RUN ? ' (DRY RUN)' : ''}`);
  console.log(`   crawlers: ${files.length}, history cap: ${MAX_COMMITS || 'unbounded'}`);

  const summary = {
    crawlers: 0,
    withDrops: 0,
    withMetadata: 0,
    addedTotal: 0,
    recoveredTotal: 0,
    enrichedTotal: 0,
    activeEnrichedTotal: 0,
    lostTotal: 0,
    routeLostTotal: 0,
    ownerChangedTotal: 0,
    cantonLostTotal: 0,
    unresolvedRoutesTotal: 0,
    scannedTotal: 0,
    refusedArchives: 0,
  };
  const reports = [];
  const errors = [];
  const missing = [...missingKeys];
  let routeEvidenceRecords = 0;
  for (const file of files) {
    const crawlerKey = path.basename(file, '.json');
    let result;
    let routeEvidenceWritten = false;
    try {
      result = processSlice(file, {
        includeRouteSnapshots: false,
        onRouteEvidence: routeEvidencePath ? (evidence) => {
          writeRouteEvidenceJsonl(routeEvidencePath, evidence);
          routeEvidenceWritten = true;
          routeEvidenceRecords += 1;
        } : null,
      });
      if (routeEvidencePath) {
        if (!routeEvidenceWritten) throw new Error('Route-equivalence evidence was requested but snapshots are missing.');
      }
    } catch (error) {
      errors.push({ crawlerKey, error: error instanceof Error ? error.message : String(error) });
      missing.push(crawlerKey);
      console.error(`::error::backfill-expired-from-history/${crawlerKey}: ${errors.at(-1).error}`);
      continue;
    }
    if (!result) {
      missing.push(crawlerKey);
      continue;
    }
    const compactResult = { ...result };
    delete compactResult.routesBefore;
    delete compactResult.routesAfter;
    delete compactResult.ownershipConflicts;
    reports.push(compactResult);
    summary.crawlers++;
    summary.scannedTotal += result.scannedCommits;
    if (result.lostJobs > 0) summary.withDrops++;
    summary.lostTotal += result.lostJobs || 0;
    summary.routeLostTotal += result.lost || 0;
    summary.ownerChangedTotal += result.ownerChanged || 0;
    summary.cantonLostTotal += result.cantonLost || 0;
    summary.unresolvedRoutesTotal += result.unresolvedRoutes || 0;
    if (result.refusedRoutes > 0) summary.refusedArchives++;
    summary.addedTotal += result.added;
    summary.recoveredTotal += result.recovered;
    summary.enrichedTotal += result.enriched;
    summary.activeEnrichedTotal += result.activeEnriched || 0;
    if (result.enriched > 0 || result.activeEnriched > 0) summary.withMetadata++;
    if (result.lostJobs > 0 || result.lost > 0 || result.enriched > 0 || result.activeEnriched > 0 || process.env.VERBOSE === '1') {
      console.log(
        `  ${result.crawlerKey}: scanned=${result.scannedCommits}/${result.historyCommitCount} lostRoutes=${result.lost} lostJobs=${result.lostJobs || 0} ownerChanged=${result.ownerChanged || 0} added=${result.added} recovered=${result.recovered} metadata=${result.enriched} activeMetadata=${result.activeEnriched || 0}`,
      );
    }
  }
  const complete = missing.length === 0
    && reports.length === requestedKeys.length
    && (!routeEvidencePath || routeEvidenceRecords === requestedKeys.length)
    && reports.every((result) => result.historyComplete
      && result.refusedRoutes === 0
      && result.historyBlobParseCount === result.historyBlobCount);
  const report = {
    schemaVersion: 1,
    historySince: String(process.env.HISTORY_SINCE || 'all'),
    maxCommits: MAX_COMMITS,
    requestedKeys,
    processedKeys: reports.map((result) => result.crawlerKey).sort(),
    missing: [...new Set(missing)].sort(),
    errors,
    complete,
    routeEvidenceRecords,
    elapsedSeconds: Math.ceil((Date.now() - startedAt) / 1000),
    rssBytes: process.memoryUsage().rss,
    totals: {
      lost: summary.routeLostTotal,
      ownerChanged: summary.ownerChangedTotal,
      cantonLost: summary.cantonLostTotal,
      unresolvedRoutes: summary.unresolvedRoutesTotal,
      historyCommits: reports.reduce((total, result) => total + result.historyCommitCount, 0),
      scannedCommits: summary.scannedTotal,
      historyBlobCount: reports.reduce((total, result) => total + result.historyBlobCount, 0),
      historyBlobParseCount: reports.reduce((total, result) => total + result.historyBlobParseCount, 0),
    },
    reports,
  };
  writeRunReport(report);
  console.log('');
  console.log(`✅ Done. Crawlers: ${summary.crawlers}, with drops: ${summary.withDrops}`);
  console.log(`   Lost jobs: ${summary.lostTotal}, lost routes: ${summary.routeLostTotal}, owner changes: ${summary.ownerChangedTotal}, newly archived: ${summary.addedTotal}`);
  console.log(`   Route canton evidence lost: ${summary.cantonLostTotal}`);
  console.log(`   Recovered historical archive entries: ${summary.recoveredTotal}`);
  console.log(`   Archives enriched: ${summary.enrichedTotal} entries across ${summary.withMetadata} crawlers`);
  console.log(`   Active slices enriched: ${summary.activeEnrichedTotal} jobs`);
  console.log(`   Total commits scanned: ${summary.scannedTotal}`);
  console.log(`   Archives left untouched (route loss refused): ${summary.refusedArchives}`);
  console.log(`   Complete workset: ${complete ? 'yes' : 'no'}; elapsed=${report.elapsedSeconds}s; RSS=${report.rssBytes}`);
  if (!complete) {
    // Codice riservato ai rifiuti di ownership con storia completa.
    const archiveAmbiguous = !routeEvidencePath && missing.length === 0 && reports.length === 1
      && reports.every((result) => result.historyComplete
        && result.historyBlobCount === result.historyBlobParseCount
        && result.ambiguousRoutes > 0);
    process.exitCode = archiveAmbiguous ? 3 : 1;
  }
}

function writeRunReport(report) {
  const reportPath = String(process.env.BACKFILL_REPORT_PATH || '').trim();
  if (!reportPath) return;
  fs.mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
}

// Importing the module (tests) must not start a repository-wide backfill.
if (isInvokedDirectly(import.meta.url)) main();
