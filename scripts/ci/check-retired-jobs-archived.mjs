#!/usr/bin/env node
/**
 * Observer: a posting that leaves the active job set must stay reachable as an
 * expired soft-landing, i.e. land in the expired archive WITH its title.
 *
 * Without an archive record carrying a title, the build serves the job URL as
 * the noindex «Offerta non verificata · rif. <hash>» stub
 * (build-plugins/shared/jobArchiveEvidence.ts) instead of the indexable
 * soft-landing with title, data and similar jobs. Measured live on 2026-11-12:
 * 26 of the 600 top job pages (5,5% of their clicks) were such stubs, all
 * postings that had been active a week earlier. Città di Locarno, Guess and
 * Sintetica had dropped them through bespoke runners that never archived an
 * ordinary removal (scripts/assemble-jobs-dataset.mjs writeJobsCrawlerSlice).
 *
 * The check compares two revisions of the data (`--base`, `--head`):
 *
 *   retired-unarchived  rows active at base whose slug, at head, is neither
 *                       served by an active row (slug, locale slug or slug
 *                       history) nor by an expired entry with a title;
 *   archive-lost        expired entries with a title at base whose slug, at
 *                       head, has the same lack of coverage — an archive that
 *                       shrinks between two builds (a writer that rewrites the
 *                       expired slice from a partial read, a merge that drops
 *                       records) falls here.
 *   active-locale-slug-lost
 *                       emitted locale routes on active base rows (canonical
 *                       fallback routes and EN/DE/FR master-slug bridges
 *                       included) that have no equal active,
 *                       historical-alias, or titled-expired path at head.
 *
 * All three are printed on every run, with totals per crawler. The two
 * existing thresholds retain their original behavior; the locale-slug
 * threshold also defaults to 0 so one lost active route fails closed.
 *
 * Usage:
 *   node scripts/ci/check-retired-jobs-archived.mjs --base <rev> [--head <rev>]
 *     [--max-retired-unarchived N] [--max-archive-lost N]
 *     [--max-active-locale-slug-lost N] [--json <path>] [--prefetch]
 *     [--defer-if-backfill-active <progress.tsv>]
 *
 * `--defer-if-backfill-active` skips the measurement while a history backfill
 * is between two checkpoints. Only a backfill that still advances earns that:
 * once its last checkpoint is older than STALLED_BACKFILL_HOURS the coverage
 * is measured as usual and the stall itself fails the run. From 2026-12-02 the
 * backfill stood still on one invalid slice, and this observer stayed green
 * for 21 days without measuring anything. When nothing says how old the
 * checkpoint is, or a revision holds no slice to compare, the run fails as
 * «not measured»: an empty measurement is not a clean one.
 *
 * `--prefetch` backfills the slice blobs of both revisions that a blobless CI
 * checkout does not have yet through Git's promisor-aware backfill command in
 * scripts/ci/prefetch-history-blobs.mjs.
 */

import { execFileSync, spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { stablePostingIdentities } from '../lib/job-identity.mjs';
import { isHeldFromPublication } from '../lib/translation-publication-hold.mjs';
import { isSliceFile } from '../lib/crawler-slice-files.mjs';
import { expiredSliceKeyOf } from '../lib/expired-slice-names.mjs';
import { DEFAULT_JSON_STRING_LIMIT, parseLargeJsonArray } from '../lib/read-large-json.mjs';
import { activeJobEmittedRouteSlugsForLocale } from '../lib/active-job-route-slug.mjs';
import {
  EXPIRED_ROUTE_OWNER_FIELDS,
  activeLegacyTicinoAliasPathsFor,
  jobDetailOwnershipPathsFor,
  jobDetailOwnershipRouteClaimsFor,
} from '../lib/published-slug-stability.mjs';
import {
  backfillHistoryBlobs,
  verifyPrefetchedBlobs,
} from './prefetch-history-blobs.mjs';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..', '..');
const ACTIVE_DIR = 'data/jobs/by-crawler';
const EXPIRED_DIR = 'data/jobs/expired/by-crawler';
const JOB_LOCALES = ['it', 'en', 'de', 'fr'];
const nonblank = (value) => typeof value === 'string' && value.trim().length > 0;

/** Same identity evidence the build reads (build-plugins/shared/jobArchiveEvidence.ts). */
export function hasArchivedTitle(entry) {
  return nonblank(entry?.title) || Object.values(entry?.titleByLocale || {}).some(nonblank);
}

const stalledBackfillFinding = ({ lastCompletedKey, idleHours }) => (
  `The history backfill has not moved for ${idleHours} hours: it stopped after \`${lastCompletedKey}\`, so the crawlers that follow are not recovered. `
  + 'Recovery: fix the cause in its last failed run, then dispatch backfill-expired-from-history.yml with dry_run=false.');

const notMeasuredFinding = (reason) => `Not measured: ${reason}. This run says nothing about the archive.`;

/** Builds category-specific recovery guidance for the observer issue body. */
export function buildFailureIssueDescription(report = {}, runUrl = '') {
  const count = (value) => {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
  };
  const retiredUnarchived = count(report?.retiredUnarchived);
  const archiveLost = count(report?.archiveLost);
  const activeLocaleSlugLost = count(report?.activeLocaleSlugLost);
  const lines = ['## Retired-job archive observer findings'];

  if (retiredUnarchived > 0) {
    lines.push(`- ${retiredUnarchived} retired posting(s) left the active set without a titled expired archive record. Recovery: dispatch backfill-expired-from-history.yml with dry_run=false for the listed crawlers.`);
  }
  if (archiveLost > 0) {
    lines.push(`- ${archiveLost} titled expired archive record(s) disappeared between revisions. Recovery: dispatch backfill-expired-from-history.yml with dry_run=false for the listed crawlers.`);
  }
  if (activeLocaleSlugLost > 0) {
    lines.push(`- ${activeLocaleSlugLost} locale route(s) were lost while the offer remains active. Recovery: preserve or restore the affected locale slugs on the active posting; expired-archive backfill does not repair an offer that remains active.`);
  }
  if (report?.stalledBackfill) lines.push(`- ${stalledBackfillFinding(report.stalledBackfill)}`);
  if (nonblank(report?.notMeasured)) {
    lines.push(`- ${notMeasuredFinding(report.notMeasured)}`);
  } else if (retiredUnarchived === 0 && archiveLost === 0 && activeLocaleSlugLost === 0 && !report?.stalledBackfill) {
    lines.push('The observer failed before it produced category counts. Inspect the run log to identify the cause.');
  }
  if (nonblank(runUrl)) lines.push('', `**Run:** ${runUrl.trim()}`);
  return lines.join('\n');
}

function routeClaimsFor(job, expired) {
  return jobDetailOwnershipRouteClaimsFor(job, { expired });
}

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 200);
}

/** Mirrors the active renderer's persisted-slug and safe title fallback. */
function activeJobSlug(job, locale) {
  const explicit = String(job?.slugByLocale?.[locale] || '').trim();
  if (explicit) return explicit;
  const canonical = String(job?.slug || '').trim();
  if (canonical) return canonical;
  const localizedTitle = String(job?.titleByLocale?.[locale] || job?.title || '');
  return slugify(`${localizedTitle}-${job?.company || ''}-${job?.location || ''}`)
    || slugify(localizedTitle);
}

function routeOwnershipFor(job, expired) {
  const paths = new Set();
  const unresolved = new Set();
  const add = (locale, slug) => {
    if (!nonblank(slug)) return;
    const normalizedSlug = String(slug).trim();
    const ownership = jobDetailOwnershipPathsFor(locale, normalizedSlug, job, { expired });
    if (ownership?.paths.length) {
      for (const routePath of ownership.paths) paths.add(routePath);
    } else {
      unresolved.add(`unresolved:${JSON.stringify([locale, normalizedSlug])}`);
    }
  };

  for (const locale of JOB_LOCALES) {
    const slug = expired
      ? job?.slugByLocale?.[locale] || job?.slug
      : activeJobSlug(job, locale);
    add(locale, slug);
  }
  for (const claim of routeClaimsFor(job, expired)) {
    if (claim.resolved && claim.path) paths.add(claim.path);
    else unresolved.add(claim.routeKey);
  }
  return { paths, unresolved };
}

/** Only resolved renderer paths may prove that a row still serves a route. */
function addResolvedRoutePaths(target, job, expired) {
  for (const routePath of routeOwnershipFor(job, expired).paths) target.add(routePath);
}

/** Keep unresolved ownership visible as a missing key so it cannot pass coverage. */
function routeClaimKeysFor(job, expired) {
  const ownership = routeOwnershipFor(job, expired);
  return [...ownership.paths, ...ownership.unresolved];
}

function activePrimaryRouteKey(job) {
  const locale = 'it';
  const slug = nonblank(job?.slug) ? job.slug.trim() : activeJobSlug(job, locale);
  const ownership = jobDetailOwnershipPathsFor(locale, slug, job, { expired: false });
  return ownership?.paths[0] || `unresolved:${JSON.stringify([locale, slug])}`;
}

/** The first title in a fixed order: the same evidence `hasArchivedTitle` accepts. */
function archivedTitle(row) {
  const byLocale = row?.titleByLocale || {};
  return [row?.title, ...JOB_LOCALES.map((locale) => byLocale[locale]), ...Object.values(byLocale)].find(nonblank) || '';
}

const contentKey = (row) => JSON.stringify([row.company, row.location, archivedTitle(row)]
  .map((value) => String(value ?? '').trim().toLowerCase()));

/** Identities the source declared; an unreadable URL yields a `fallback:` key that names no posting. */
function postingIdentities(row) {
  return [...stablePostingIdentities(row)].filter((identity) => !identity.startsWith('fallback:'));
}

/** URLs that two rows of one revision declare: a careers page, not the address of one posting. */
function collectSharedUrls(revision, shared) {
  const seen = new Set();
  for (const slices of revision) {
    for (const rows of slices.values()) {
      for (const row of rows) {
        for (const identity of postingIdentities(row)) {
          if (identity.startsWith('url:')) (seen.has(identity) ? shared : seen).add(identity);
        }
      }
    }
  }
}

function isHeld(job) {
  return typeof job?.heldFromPublication === 'boolean'
    ? job.heldFromPublication
    : isHeldFromPublication(job);
}

/**
 * Pure measurement. Each argument maps a crawler key to the rows of that slice
 * at one revision. Coverage at head is global: a posting handed from one
 * crawler key to another is still served.
 *
 * @param {{
 *   baseActive: Map<string, object[]>,
 *   baseExpired: Map<string, object[]>,
 *   headActive: Map<string, object[]>,
 *   headExpired: Map<string, object[]>,
 * }} input
 */
export function measureRetiredArchiveCoverage({ baseActive, baseExpired, headActive, headExpired }) {
  const served = new Set();
  for (const rows of headActive.values()) {
    for (const job of rows) {
      addResolvedRoutePaths(served, job, false);
      for (const routePath of activeLegacyTicinoAliasPathsFor(job)) served.add(routePath);
    }
  }
  for (const rows of headExpired.values()) {
    for (const entry of rows) {
      if (hasArchivedTitle(entry)) addResolvedRoutePaths(served, entry, true);
    }
  }

  const headActivePaths = new Set();
  for (const rows of headActive.values()) {
    for (const job of rows) addResolvedRoutePaths(headActivePaths, job, false);
  }

  const retiredCandidates = [];
  let retired = 0;
  for (const [crawlerKey, rows] of baseActive) {
    for (const job of rows) {
      if (!nonblank(job?.slug)) continue;
      if (typeof job.heldFromPublication === 'boolean' ? job.heldFromPublication : isHeldFromPublication(job)) continue;
      const baseRoutes = [...new Set(routeClaimKeysFor(job, false))];
      if (headActivePaths.has(activePrimaryRouteKey(job))) continue;
      retired++;
      const missingRoutes = baseRoutes.filter((routePath) => !served.has(routePath));
      if (missingRoutes.length === 0) continue;
      retiredCandidates.push({
        job,
        missingRoutes,
        finding: { crawlerKey, slug: job.slug, title: job.title || '', canton: job.canton || '' },
      });
    }
  }

  // Locale-slug coverage is keyed by the actual canonical URL path. Canton is
  // part of that path, so an equal slug in another canton is not evidence that
  // this route is still served. IDs are diagnostic only; ownership is decided
  // by route equality, including routes owned by a different row.
  const localeSlugCandidates = [];
  for (const [crawlerKey, rows] of baseActive) {
    for (const job of rows) {
      if (isHeld(job)) continue;
      const baseSlug = nonblank(job.slug) ? job.slug.trim() : '';
      const baseIdentifier = nonblank(job.id)
        ? job.id.trim()
        : baseSlug || `locale-slug:${crawlerKey}`;
      for (const locale of JOB_LOCALES) {
        for (const { slug } of activeJobEmittedRouteSlugsForLocale(job, locale)) {
          const ownership = jobDetailOwnershipPathsFor(locale, slug, job, { expired: false });
          const routePaths = ownership?.paths.length
            ? ownership.paths
            : [`unresolved:${JSON.stringify([locale, slug])}`];
          for (const routePath of routePaths) {
            if (served.has(routePath)) continue;
            localeSlugCandidates.push({
              job,
              routePath,
              finding: {
                crawlerKey,
                locale,
                slug,
                path: routePath,
                baseIdentifier,
                baseSlug: baseSlug || slug,
              },
            });
          }
        }
      }
    }
  }
  const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  localeSlugCandidates.sort((a, b) => compareText(a.routePath, b.routePath)
    || compareText(a.finding.crawlerKey, b.finding.crawlerKey)
    || compareText(a.finding.baseIdentifier, b.finding.baseIdentifier)
    || compareText(a.finding.baseSlug, b.finding.baseSlug)
    || compareText(a.finding.slug, b.finding.slug));

  // A row whose canton nobody recorded has an unresolved route in both
  // revisions: it was not lost between them, so only its disappearance counts.
  // An unresolved key is a language and a slug, which two postings can share:
  // it clears a row only when the row at head is the same posting. Older archive
  // rows declare no source identity: for those, and only those, the same
  // employer, place and title have to do.
  const sharedUrls = new Set();
  collectSharedUrls([baseActive, baseExpired], sharedUrls);
  collectSharedUrls([headActive, headExpired], sharedUrls);
  const identitiesOf = (row) => postingIdentities(row).filter((identity) => !sharedUrls.has(identity));
  // Rows are indexed by posting, never by key: head has more unresolved keys
  // than one Set can hold.
  const headRows = new Map();
  for (const [revision, expired] of [[headActive, false], [headExpired, true]]) {
    for (const rows of revision.values()) {
      for (const row of rows) {
        if (expired && !hasArchivedTitle(row)) continue;
        for (const posting of [...identitiesOf(row), contentKey(row)]) {
          const same = headRows.get(posting);
          if (same) same.push({ row, expired });
          else headRows.set(posting, [{ row, expired }]);
        }
      }
    }
  }
  // Large groups are read once, not once per archived row that asks for them.
  const keysOfLargeGroups = new Map();
  const unresolvedKeysOf = (posting) => {
    const known = keysOfLargeGroups.get(posting);
    if (known) return known;
    const same = headRows.get(posting) ?? [];
    const keys = new Set(same.flatMap(({ row, expired }) => [...routeOwnershipFor(row, expired).unresolved]));
    if (same.length > 8) keysOfLargeGroups.set(posting, keys);
    return keys;
  };
  /** The routes that no row of the same posting still carries at head. */
  const lostRoutesOf = (entry, routes) => {
    const identities = identitiesOf(entry);
    let lost = routes;
    for (const posting of identities.length > 0 ? identities : [contentKey(entry)]) {
      const carried = unresolvedKeysOf(posting);
      lost = lost.filter((routePath) => !carried.has(routePath));
      if (lost.length === 0) break;
    }
    return lost;
  };
  const retiredUnarchived = retiredCandidates
    .filter(({ job, missingRoutes }) => lostRoutesOf(job, missingRoutes).length > 0)
    .map(({ finding }) => finding);
  const activeLocaleSlugLost = [];
  const seenLocalePaths = new Set();
  for (const { job, routePath, finding } of localeSlugCandidates) {
    if (seenLocalePaths.has(routePath) || lostRoutesOf(job, [routePath]).length === 0) continue;
    seenLocalePaths.add(routePath);
    activeLocaleSlugLost.push(finding);
  }
  const archiveLost = [];
  const seenLost = new Set();
  for (const [crawlerKey, rows] of baseExpired) {
    for (const entry of rows) {
      if (!nonblank(entry?.slug) || !hasArchivedTitle(entry)) continue;
      const routes = [...new Set(routeClaimKeysFor(entry, true))].filter((routePath) => !served.has(routePath));
      if (routes.length === 0) continue;
      const missingRoutes = lostRoutesOf(entry, routes);
      if (missingRoutes.length === 0) continue;
      const routeSignature = missingRoutes.sort().join('\u0000');
      if (seenLost.has(routeSignature)) continue;
      seenLost.add(routeSignature);
      archiveLost.push({ crawlerKey, slug: entry.slug.trim(), title: entry.title || '' });
    }
  }

  const countBy = (rows) => {
    const out = {};
    for (const row of rows) out[row.crawlerKey] = (out[row.crawlerKey] || 0) + 1;
    return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
  };
  return {
    retired,
    retiredUnarchived,
    retiredUnarchivedByCrawler: countBy(retiredUnarchived),
    archiveLost,
    archiveLostByCrawler: countBy(archiveLost),
    activeLocaleSlugLost,
    activeLocaleSlugLostByCrawler: countBy(activeLocaleSlugLost),
  };
}

function git(args, options = {}) {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    ...options,
  });
}

function sliceTree(rev, dir) {
  const out = git(['ls-tree', `${rev}:${dir}`]).trim();
  if (!out) return [];
  return out.split('\n').map((line) => {
    const [meta, name] = line.split('\t');
    // `<key>.shard-NNN.json` belongs to `<key>` (expired-slice-store.mjs).
    return { oid: meta.split(' ')[2], key: expiredSliceKeyOf(name) ?? name.replace(/\.json$/u, ''), name };
  }).filter((entry) => isSliceFile(entry.name));
}

function prefetchMissing(oids, revisionRange) {
  const unique = [...new Set(oids)];
  if (unique.length === 0) return;
  const check = git(['cat-file', '--batch-check'], {
    input: `${unique.join('\n')}\n`,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
  });
  const missing = check.split('\n').filter((line) => / missing$/u.test(line)).map((line) => line.split(' ')[0]);
  if (missing.length === 0) return;
  console.log(`📦 Backfilling ${missing.length} slice blob(s) through Git's promisor batches.`);
  backfillHistoryBlobs({ revisionRange });
  verifyPrefetchedBlobs(missing);
}

/** Streams blobs through one `git cat-file --batch` and parses each slice. */
function createBlobReader() {
  const child = spawn('git', ['cat-file', '--batch'], { cwd: ROOT });
  let buffer = Buffer.alloc(0);
  const waiting = [];
  const drain = () => {
    while (waiting.length > 0) {
      const newline = buffer.indexOf(10);
      if (newline < 0) return;
      const header = buffer.subarray(0, newline).toString('utf8');
      if (/ missing$/u.test(header)) {
        buffer = buffer.subarray(newline + 1);
        waiting.shift().reject(new Error(`blob missing: ${header}`));
        continue;
      }
      const size = Number(header.split(' ')[2]);
      if (buffer.length < newline + 1 + size + 1) return;
      const body = buffer.subarray(newline + 1, newline + 1 + size);
      buffer = buffer.subarray(newline + 1 + size + 1);
      waiting.shift().resolve(body);
    }
  };
  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    drain();
  });
  // An EOF or a failure of `git cat-file --batch` must reach every pending
  // read() at once; otherwise the run waits for the workflow timeout.
  let failure = null;
  const failAll = (error) => {
    failure = failure || error;
    while (waiting.length > 0) waiting.shift().reject(failure);
  };
  child.on('error', (error) => failAll(new Error(`git cat-file --batch failed: ${error.message}`)));
  child.stdout.on('end', () => failAll(new Error('git cat-file --batch closed its output before answering')));
  child.on('exit', (code, signal) => failAll(new Error(`git cat-file --batch exited (${signal || code})`)));
  child.stdin.on('error', (error) => failAll(new Error(`git cat-file --batch stdin: ${error.message}`)));
  return {
    read(oid) {
      return new Promise((resolve, reject) => {
        if (failure) {
          reject(failure);
          return;
        }
        waiting.push({ resolve, reject });
        child.stdin.write(`${oid}\n`);
      });
    },
    close() {
      child.stdin.end();
    },
  };
}

/**
 * Parse one slice blob. Same rule as readJsonFile (#18272): below the V8
 * string limit a plain parse, above it item-wise parsing of the array, and
 * never a silent `[]` — an unreadable slice stops the measurement.
 */
function rowsOf(bytes) {
  if (bytes.length > DEFAULT_JSON_STRING_LIMIT) {
    const decoder = new StringDecoder('utf8');
    const chunks = function* chunked() {
      for (let offset = 0; offset < bytes.length; offset += 1024 * 1024) {
        yield decoder.write(bytes.subarray(offset, offset + 1024 * 1024));
      }
      yield decoder.end();
    };
    return parseLargeJsonArray(chunks());
  }
  const parsed = JSON.parse(bytes.toString('utf8'));
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.jobs)) return parsed.jobs;
  // Any other root is a malformed slice, not an empty one: counting it as
  // empty would let the observer pass on exactly the data it cannot judge.
  const shape = parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed;
  throw new Error(`unsupported slice root (${shape}${shape === 'object' ? ` with keys ${Object.keys(parsed).slice(0, 5).join(',') || 'none'}` : ''}); expected an array or {jobs: [...]}`);
}

/** Keep only the fields the measurement reads: slices weigh ~2 GB per revision. */
export function slim(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    slug: row.slug,
    slugByLocale: row.slugByLocale,
    previousSlugs: row.previousSlugs,
    previousSlugsByLocale: row.previousSlugsByLocale,
    previousSlugCantonByLocale: row.previousSlugCantonByLocale,
    // The proof that an archived row owns a route: without it every posting
    // archived under a recorded route reads as lost.
    ...Object.fromEntries(['routeOwners', ...EXPIRED_ROUTE_OWNER_FIELDS]
      .filter((field) => Object.hasOwn(row, field)).map((field) => [field, row[field]])),
    title: typeof row.title === 'string' ? row.title : undefined,
    titleByLocale: row.titleByLocale,
    id: row.id,
    url: row.url,
    // What an archived row keeps of the source id and URL.
    sourceIdentity: row.sourceIdentity,
    sourceIdentityHistory: row.sourceIdentityHistory,
    company: row.company,
    location: row.location,
    canton: row.canton,
    // Judged on the whole row: the hold predicate reads more than this slim copy keeps.
    heldFromPublication: isHeldFromPublication(row),
  };
}

async function readRevision(reader, tree) {
  const out = new Map();
  for (const entry of tree) {
    try {
      const rows = rowsOf(await reader.read(entry.oid)).map(slim).filter(Boolean);
      // A sharded archive has several files per key: concatenate them.
      if (out.has(entry.key)) out.get(entry.key).push(...rows);
      else out.set(entry.key, rows);
    } catch (error) {
      throw new Error(`cannot read ${entry.name} (${entry.oid}): ${error.message}`);
    }
  }
  return out;
}

function parseArgs(argv) {
  const args = {
    head: 'HEAD',
    maxRetiredUnarchived: 0,
    maxArchiveLost: 0,
    maxActiveLocaleSlugLost: 0,
    json: '',
    prefetch: false,
    deferIfBackfillActive: '',
  };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    const value = () => argv[++index];
    if (flag === '--base') args.base = value();
    else if (flag === '--head') args.head = value();
    else if (flag === '--max-retired-unarchived') args.maxRetiredUnarchived = Number(value());
    else if (flag === '--max-archive-lost') args.maxArchiveLost = Number(value());
    else if (flag === '--max-active-locale-slug-lost') args.maxActiveLocaleSlugLost = Number(value());
    else if (flag === '--json') args.json = value();
    else if (flag === '--prefetch') args.prefetch = true;
    else if (flag === '--defer-if-backfill-active') args.deferIfBackfillActive = value();
    else throw new Error(`unknown argument: ${flag}`);
  }
  if (!args.base && !args.deferIfBackfillActive) throw new Error('--base <rev> is required');
  for (const key of ['maxRetiredUnarchived', 'maxArchiveLost', 'maxActiveLocaleSlugLost']) {
    if (!Number.isInteger(args[key]) || args[key] < 0) throw new Error(`invalid threshold for ${key}`);
  }
  return args;
}

/**
 * Read the durable cursor written by backfill-expired-from-history.yml.
 * An active cursor means the archive is intentionally between stable slices;
 * an observer must defer rather than turn that transient boundary into a
 * production-data issue. Malformed state fails closed so it cannot suppress
 * a real observation silently.
 */
export function readBackfillProgress(filePath) {
  const { worksetHash, lastCompletedKey, status } = parseBackfillProgress(fs.readFileSync(filePath, 'utf8'), filePath);
  return { worksetHash, lastCompletedKey, status };
}

function parseBackfillProgress(content, filePath) {
  // The writer uses printf with one LF-terminated TSV record. Do not trim:
  // accepting a second blank line would turn a malformed durable marker into
  // a valid defer signal and could suppress the observer indefinitely.
  if (!content.endsWith('\n') || content.endsWith('\n\n') || content.includes('\r')) {
    throw new Error(`invalid backfill progress file: ${filePath}`);
  }
  const fields = content.slice(0, -1).split('\t');
  const validWorksetHash = /^[0-9a-f]{40}$/iu.test(fields[0] || '');
  const validCursor = fields[1] === '-'
    || /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(fields[1] || '');
  const hasLegacyShape = fields.length === 3;
  const hasCanonicalShape = fields.length === 5;
  const validRequestScopeHash = hasCanonicalShape && /^[0-9a-f]{40}$/u.test(fields[3] || '');
  const historySince = fields[4] || '';
  const historySinceDate = new Date(historySince);
  const validHistorySince = historySince === 'all'
    || (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u.test(historySince)
      && Number.isFinite(historySinceDate.getTime())
      && historySinceDate.toISOString() === `${historySince.slice(0, -1)}.000Z`);
  if ((!hasLegacyShape && !hasCanonicalShape)
    || !validWorksetHash
    || !validCursor
    || !['active', 'complete'].includes(fields[2])
    || (hasCanonicalShape && (!validRequestScopeHash || !validHistorySince))) {
    throw new Error(`invalid backfill progress file: ${filePath}`);
  }
  // Scope and history cutoff are fixed when a backfill starts and kept until it completes.
  return { worksetHash: fields[0], lastCompletedKey: fields[1], status: fields[2], run: fields.slice(3).join(' ') };
}

/**
 * A running backfill checkpoints every eight crawlers (minutes apart) and its
 * continuation waits in the same concurrency queue as this observer.
 */
export const STALLED_BACKFILL_HOURS = 12;

/** Past this many hours from its start a moving backfill no longer postpones the measurement. */
export const MAX_DEFERRAL_HOURS = 72;

const repoPath = (filePath) => path.relative(fs.realpathSync(ROOT), fs.realpathSync(filePath)).split(path.sep).join('/');

/** Was this same backfill already active on `head` MAX_DEFERRAL_HOURS ago? */
function deferralExpired(progressPath, head) {
  const since = Math.floor(Date.now() / 1000 - MAX_DEFERRAL_HOURS * 3600);
  const commit = git(['rev-list', '-1', '--first-parent', `--before=${since}`, head]).trim();
  const relative = repoPath(progressPath);
  if (!commit || !git(['ls-tree', commit, '--', relative]).trim()) return false;
  const then = parseBackfillProgress(git(['show', `${commit}:${relative}`]), `${commit}:${relative}`);
  const now = parseBackfillProgress(fs.readFileSync(progressPath, 'utf8'), progressPath);
  return then.status === 'active' && then.run === now.run;
}

/**
 * Hours since the cursor last moved on `head`; null when no commit has it yet.
 * The commit date is the evidence: CI materializes the file at checkout time,
 * so its mtime is always fresh.
 */
function hoursSinceCheckpoint(progressPath, head) {
  const relative = repoPath(progressPath);
  if (relative.startsWith('..')) return null;
  const committedAt = Number(git(['log', '-1', '--format=%ct', head, '--', relative]).trim());
  return committedAt > 0 ? (Date.now() / 1000 - committedAt) / 3600 : null;
}

function writeReport(filePath, report) {
  if (filePath) fs.writeFileSync(filePath, `${JSON.stringify(report, null, 2)}\n`);
}

function failNotMeasured(filePath, reason) {
  writeReport(filePath, { notMeasured: reason });
  console.error(`❌ ${notMeasuredFinding(reason)}`);
  return 1;
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  let stalledBackfill = null;
  if (args.deferIfBackfillActive) {
    const progress = readBackfillProgress(args.deferIfBackfillActive);
    const active = progress.status === 'active';
    const idleHours = active ? hoursSinceCheckpoint(args.deferIfBackfillActive, args.head) : null;
    if (active && idleHours === null) {
      return failNotMeasured(args.json, `the history backfill is active after \`${progress.lastCompletedKey}\`, but no commit on ${args.head} dates its checkpoint`);
    }
    if (active && idleHours > STALLED_BACKFILL_HOURS) {
      stalledBackfill = { lastCompletedKey: progress.lastCompletedKey, idleHours: Math.round(idleHours) };
    } else if (active && deferralExpired(args.deferIfBackfillActive, args.head)) {
      console.log(`⏱️ The history backfill started over ${MAX_DEFERRAL_HOURS} hours ago and is still active after ${progress.lastCompletedKey}: measuring anyway.`);
    } else if (active) {
      const report = {
        deferred: true,
        notMeasured: 'the history backfill is active and moving',
        reason: 'history-backfill-active',
        backfillProgress: progress,
      };
      writeReport(args.json, report);
      console.log(`⏸️ Retired-job archive coverage deferred: history backfill is active after ${progress.lastCompletedKey}, checkpoint ${idleHours.toFixed(1)} hours old (over ${STALLED_BACKFILL_HOURS} the run measures and fails; ${MAX_DEFERRAL_HOURS} hours after the start it measures anyway).`);
      console.log(`   ${notMeasuredFinding(report.notMeasured)}`);
      return 0;
    }
  }
  if (!args.base) throw new Error('--base <rev> is required');
  const base = git(['rev-parse', '--verify', `${args.base}^{commit}`]).trim();
  const head = git(['rev-parse', '--verify', `${args.head}^{commit}`]).trim();
  const trees = {
    baseActive: sliceTree(base, ACTIVE_DIR),
    baseExpired: sliceTree(base, EXPIRED_DIR),
    headActive: sliceTree(head, ACTIVE_DIR),
    headExpired: sliceTree(head, EXPIRED_DIR),
  };
  const empty = Object.keys(trees).filter((name) => trees[name].length === 0);
  if (empty.length > 0) {
    return failNotMeasured(args.json, `no slice to compare in ${empty.join(', ')} (${base.slice(0, 12)}..${head.slice(0, 12)})`);
  }
  if (args.prefetch) {
    prefetchMissing(
      Object.values(trees).flat().map((entry) => entry.oid),
      `${base}^..${head}`,
    );
  }

  const reader = createBlobReader();
  let result;
  try {
    const input = {};
    for (const [name, tree] of Object.entries(trees)) input[name] = await readRevision(reader, tree);
    result = measureRetiredArchiveCoverage(input);
  } finally {
    reader.close();
  }

  const report = {
    base,
    head,
    stalledBackfill,
    retired: result.retired,
    retiredUnarchived: result.retiredUnarchived.length,
    archiveLost: result.archiveLost.length,
    activeLocaleSlugLost: result.activeLocaleSlugLost.length,
    thresholds: {
      retiredUnarchived: args.maxRetiredUnarchived,
      archiveLost: args.maxArchiveLost,
      activeLocaleSlugLost: args.maxActiveLocaleSlugLost,
    },
    retiredUnarchivedByCrawler: result.retiredUnarchivedByCrawler,
    archiveLostByCrawler: result.archiveLostByCrawler,
    activeLocaleSlugLostByCrawler: result.activeLocaleSlugLostByCrawler,
    retiredUnarchivedSample: result.retiredUnarchived.slice(0, 50),
    archiveLostSample: result.archiveLost.slice(0, 50),
    activeLocaleSlugLostSample: result.activeLocaleSlugLost.slice(0, 50),
  };
  writeReport(args.json, report);

  console.log(`🔎 Retired-job archive coverage ${base.slice(0, 12)}..${head.slice(0, 12)}`);
  console.log(`   rows retired from the active set: ${report.retired}`);
  console.log(`   retired WITHOUT an archive record with title: ${report.retiredUnarchived} (max ${args.maxRetiredUnarchived})`);
  console.log(`   archive records with title lost: ${report.archiveLost} (max ${args.maxArchiveLost})`);
  console.log(`   active locale slugs lost: ${report.activeLocaleSlugLost} (max ${args.maxActiveLocaleSlugLost})`);
  const top = (byCrawler) => Object.entries(byCrawler).slice(0, 15).map(([key, count]) => `${key}×${count}`).join(', ');
  if (report.retiredUnarchived > 0) console.log(`   retired-unarchived by crawler: ${top(report.retiredUnarchivedByCrawler)}`);
  if (report.archiveLost > 0) console.log(`   archive-lost by crawler: ${top(report.archiveLostByCrawler)}`);
  if (report.activeLocaleSlugLost > 0) console.log(`   active-locale-slug-lost by crawler: ${top(report.activeLocaleSlugLostByCrawler)}`);
  for (const row of result.retiredUnarchived.slice(0, 10)) console.log(`     ↳ retired ${row.crawlerKey}: ${row.slug}`);
  for (const row of result.archiveLost.slice(0, 10)) console.log(`     ↳ lost ${row.crawlerKey}: ${row.slug}`);
  for (const row of result.activeLocaleSlugLost.slice(0, 10)) {
    console.log(`     ↳ locale slug lost ${row.crawlerKey} [${row.locale}]: ${row.slug} (${row.path})`);
  }

  const retiredArchiveFailed = report.retiredUnarchived > args.maxRetiredUnarchived
    || report.archiveLost > args.maxArchiveLost;
  const localeSlugFailed = report.activeLocaleSlugLost > args.maxActiveLocaleSlugLost;
  if (retiredArchiveFailed) {
    console.error('❌ Job URLs left the active set without an expired soft-landing: the build will serve them as unverified stubs.');
    console.error('   Recovery: dispatch backfill-expired-from-history.yml (dry_run=false) for the crawlers above.');
  }
  if (localeSlugFailed) {
    console.error('❌ Active job locale routes lost their explicit slug without a matching route at head.');
  }
  if (stalledBackfill) {
    console.error(`❌ ${stalledBackfillFinding(stalledBackfill)}`);
  }
  return retiredArchiveFailed || localeSlugFailed || stalledBackfill ? 1 : 0;
}

if (isInvokedDirectly(import.meta.url)) {
  main().then((code) => {
    process.exitCode = code;
  }, (error) => {
    console.error(`❌ ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  });
}
