#!/usr/bin/env node
/**
 * purge-stale-sitemap-edge.mjs — after a publish, make the edge serve the new
 * bytes of every sitemap file the sitemap index lists (V4, diagnosi V1/F15).
 *
 * THE DEFECT. `scripts/publish-edge-files.mjs` refreshes (R2 PUT + purge) only
 * the sitemap files the Worker serves from R2: the entries of EDGE_PUSHED_FILES
 * in infra/cloudflare-worker/locale-router.js (sitemap-jobs.xml, the per-canton
 * and per-locale shards, sitemap-new-jobs.xml, the corpus files...). Every
 * other sitemap the index lists is plain Pages passthrough: the Worker falls
 * through to the apex origin and the Cloudflare cache rule keeps the answer for
 * s-maxage=86400. Measured on 2026-12-05: `sitemap-jobs-legacy-001.xml` correct
 * at origin (3.002 `<lastmod>2026-10-25`) and in the build artifact, while the
 * canonical URL answered `cf-cache-status: HIT`, `age: 2350`, from the build of
 * the day before (162 occurrences). Same trap for `sitemap-jobs-expired-*`, the
 * expired-archive sitemap, `sitemap-eventi-storici*` and any future family.
 *
 * WHY OPTION (b) AND NOT (a). (a) would register these paths in
 * EDGE_PUSHED_FILES so the Worker serves them from R2 and publish-edge-files
 * refreshes them. That means touching the Worker (locale-router.js plus a
 * Worker deploy), and every new family would need its own registration. (b)
 * leaves the Worker alone: the files are Pages passthrough, so the only
 * stale copy is the apex cache entry, and a purge of the apex URL is the real
 * one (scripts/lib/cf-worker-routes.mjs: no shard origin, no R2 companion).
 *
 * THE LIST COMES FROM THE INDEX, NOT FROM PATTERNS. `--write-manifest` walks
 * `dist/sitemap.xml` (plus the sitemaps robots.txt declares) and every
 * sub-index it names, and hashes each listed file that exists in dist/. A new
 * family is covered the moment the build lists it. The files the Worker serves
 * from elsewhere (R2, corpus release, shard origin) are recorded in `skipped`
 * and never purged here: publish-edge-files owns them.
 *
 * WHAT GETS PURGED (V4b). The first criterion looked at the edge copy the
 * RUNNER sees and purged only when that copy was old. A runner reads one Cloudflare
 * data center; after publish 47549424482 it saw "82 already fresh, 9 stale" while
 * the Rome edge still served the pre-build bytes of at least 8 more files, and the
 * copies of the other data centers stay old for up to ~24 hours. A purge is global
 * and cheap, so the criterion is now the manifest alone: a file is purged when its
 * sha256 differs from the one in the PREVIOUS publish's manifest (`--previous-manifest`,
 * restored by the workflow). A file the previous manifest does not list counts as
 * changed. When the previous manifest is missing or unreadable EVERY file of the
 * manifest is purged. The edge read of the runner stays as a diagnostic log only and
 * never decides.
 *
 * ORDER MATTERS (memory «fast-publish: purge prima della build Pages», 19/10).
 * A purge that fires before Pages serves the new build lets the edge re-cache
 * the OLD file with the full TTL. `--purge` therefore:
 *   1. selects the changed files (sha differs from the previous manifest);
 *   2. reads each from the ORIGIN with a cache-busting `?v=` and waits until its
 *      sha256 equals the manifest's (build live at origin). A file the origin
 *      never serves in the window is NOT purged (warning);
 *   3. purges the changed, origin-confirmed files in blocks of MAX_TARGETED_FILES
 *      through `purgeUrlsInChunks` (publish-edge-files.mjs, E2 #21115), capped at
 *      MAX_PURGE_URLS per run with a warning for the rest, never a silent truncation;
 *   4. with `--record-out`, writes the manifest the NEXT publish compares against.
 *      A file that was changed but not purged (origin not live, failed block, cap)
 *      keeps its previous entry there (or is dropped), so the next publish still
 *      sees it as changed.
 *
 * Fail-open by design: a missing manifest or an unreachable origin is a notice
 * or warning and exit 0. Exit 1 only when stale files exist and the purge itself
 * failed (the workflow step is continue-on-error, the annotation stays visible).
 *
 * Usage:
 *   node scripts/ci/purge-stale-sitemap-edge.mjs --write-manifest --dist=dist --out=/tmp/sitemaps-bundle/sitemap-edge-manifest.json
 *   node scripts/ci/purge-stale-sitemap-edge.mjs --purge --manifest=/tmp/sitemaps-bundle/sitemap-edge-manifest.json \
 *     [--previous-manifest=<file>] [--record-out=<file>]
 * Env (purge): LIVE_BASE_URL (default https://frontaliereticino.ch),
 *   SITEMAP_ORIGIN_WAIT_MS (default 600000), SITEMAP_ORIGIN_POLL_MS (30000),
 *   SITEMAP_MAX_PURGE_URLS (default 600); CF_API_TOKEN/CF_ZONE_ID are read by
 *   cf-purge-cache.mjs.
 */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { DEFAULT_LIVE_CHECK_USER_AGENT } from '../lib/live-link-check.mjs';
import { decodeSitemapLoc } from '../lib/sitemap-loc.mjs';
import { purgeUrlsInChunks } from '../publish-edge-files.mjs';
import { shardOriginForApexUrl } from '../lib/cf-worker-routes.mjs';
import {
  corpusEdgeFileForPath,
  resolveEdgePushedFileEntry,
} from '../../infra/cloudflare-worker/locale-router.js';

export const SITEMAP_EDGE_MANIFEST_VERSION = 1;
export const DEFAULT_HOST = 'frontaliereticino.ch';
export const DEFAULT_MAX_PURGE_URLS = 600;
const ROOT_SITEMAP = 'sitemap.xml';
const HEAD_BYTES = 4096;
const FETCH_TIMEOUT_MS = 60_000;
const FETCH_CONCURRENCY = 4;
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PURGE_SCRIPT = path.resolve(SCRIPT_DIR, '../cf-purge-cache.mjs');

const sha256Buffer = (buffer) => createHash('sha256').update(buffer).digest('hex');

function readHead(file) {
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const read = readSync(fd, buffer, 0, HEAD_BYTES, 0);
    return buffer.subarray(0, read).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** A sitemap index is recognised by its root element, read from the head only. */
function isSitemapIndex(file) {
  return /<(?:[\w.-]+:)?sitemapindex\b/iu.test(readHead(file));
}

function indexLocs(file) {
  const xml = readFileSync(file, 'utf8');
  const locs = [];
  for (const block of xml.matchAll(/<(?:[\w.-]+:)?sitemap\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?sitemap>/giu)) {
    const loc = /<(?:[\w.-]+:)?loc\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?loc>/iu.exec(block[1])?.[1];
    if (loc) locs.push(decodeSitemapLoc(loc));
  }
  return locs;
}

function robotsSitemapSeeds(distDir) {
  const robots = path.join(distDir, 'robots.txt');
  if (!existsSync(robots)) return [];
  return [...readFileSync(robots, 'utf8').matchAll(/^\s*Sitemap:\s*(\S+)/gimu)].map((match) => match[1]);
}

/**
 * Why a sitemap path is NOT plain Pages passthrough, or null when it is. These
 * are the files another publisher owns: purging their apex URL moves nothing
 * (R2 / corpus release / shard origin) or is already done by that publisher.
 */
export function servedElsewhereReason(pathname) {
  if (resolveEdgePushedFileEntry(pathname)) return 'r2-edge-pushed (publish-edge-files owns it)';
  if (corpusEdgeFileForPath(pathname)) return 'corpus-release (served from the corpus R2 release)';
  if (shardOriginForApexUrl(new URL(`https://${DEFAULT_HOST}${pathname}`))) return 'shard-origin (keyed on the shard host)';
  return null;
}

/**
 * Walks the sitemap graph rooted at dist/sitemap.xml (and robots.txt Sitemap:
 * lines) and returns every same-host, query-less `.xml` node that exists in
 * dist/, sub-indexes included.
 */
export function collectSitemapManifest({ distDir, host = DEFAULT_HOST, now = new Date() }) {
  const dist = path.resolve(distDir);
  const files = new Map();
  const skipped = new Map();
  const missing = new Set();
  const external = new Set();
  const visited = new Set();
  const queue = [`https://${host}/${ROOT_SITEMAP}`, ...robotsSitemapSeeds(dist)];

  while (queue.length > 0) {
    const raw = queue.shift();
    let url;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.hostname !== host || url.search || !/\.xml$/iu.test(url.pathname)) {
      external.add(raw);
      continue;
    }
    if (visited.has(url.pathname)) continue;
    visited.add(url.pathname);
    const file = path.resolve(dist, `.${url.pathname}`);
    if (!file.startsWith(`${dist}${path.sep}`) || !existsSync(file) || !statSync(file).isFile()) {
      missing.add(url.pathname);
      continue;
    }
    const children = isSitemapIndex(file) ? indexLocs(file) : [];
    queue.push(...children);
    const reason = servedElsewhereReason(url.pathname);
    if (reason) {
      skipped.set(url.pathname, reason);
      continue;
    }
    const bytes = readFileSync(file);
    files.set(url.pathname, { path: url.pathname, sha256: sha256Buffer(bytes), bytes: bytes.length });
  }

  const byPath = (a, b) => a.path.localeCompare(b.path);
  return {
    version: SITEMAP_EDGE_MANIFEST_VERSION,
    generatedAt: now.toISOString(),
    host,
    files: [...files.values()].sort(byPath),
    skipped: [...skipped].map(([p, reason]) => ({ path: p, reason })).sort(byPath),
    missing: [...missing].sort(),
    external: [...external].sort(),
  };
}

export function readManifest(file) {
  if (!existsSync(file)) return null;
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (manifest?.version !== SITEMAP_EDGE_MANIFEST_VERSION || !Array.isArray(manifest.files)) return null;
  const valid = manifest.files.filter((entry) =>
    typeof entry?.path === 'string' && entry.path.startsWith('/') && /^[0-9a-f]{64}$/u.test(entry.sha256 ?? ''));
  return { ...manifest, files: valid };
}

/** sha256 of the response body, streamed; `status` is the HTTP status. */
export async function fetchSha256(url, { fetchImpl = fetch, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/xml,text/xml', 'User-Agent': DEFAULT_LIVE_CHECK_USER_AGENT },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const status = response.status;
    if (status !== 200) {
      await response.body?.cancel?.();
      return { status, sha256: null };
    }
    const hash = createHash('sha256');
    for await (const chunk of response.body) hash.update(chunk);
    return { status, sha256: hash.digest('hex'), cacheStatus: response.headers.get('cf-cache-status'), age: response.headers.get('age') };
  } catch (error) {
    return { status: null, sha256: null, error: error.message };
  }
}

async function mapPool(items, worker, concurrency = FETCH_CONCURRENCY) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index], index);
    }
  }));
  return results;
}

function defaultPurgeBatch(urls) {
  const result = spawnSync(process.execPath, [PURGE_SCRIPT, `--files=${urls.join(',')}`], { stdio: 'inherit' });
  return result.status === 0;
}

/**
 * One logger contract for the whole pass: a line sink `(line) => void`. It
 * accepts a bare function, or an object exposing `log`, `info` or `warn` (the
 * CLI passes `console`), and falls back to console.log for anything else, so a
 * partial logger can never break the purge branch.
 */
export function normalizeLogger(logger) {
  if (typeof logger === 'function') return logger;
  for (const method of ['log', 'info', 'warn']) {
    if (typeof logger?.[method] === 'function') return (line) => logger[method](line);
  }
  return (line) => console.log(line);
}

/** Paths whose sha256 differs from the previous manifest; all of them when there is none. */
export function changedSitemapFiles(manifest, previousManifest) {
  if (!previousManifest) return { changed: [...manifest.files], unchanged: [], previousAvailable: false };
  const previous = new Map(previousManifest.files.map((entry) => [entry.path, entry.sha256]));
  const changed = [];
  const unchanged = [];
  for (const entry of manifest.files) (previous.get(entry.path) === entry.sha256 ? unchanged : changed).push(entry);
  return { changed, unchanged, previousAvailable: true };
}

/**
 * The manifest the next publish compares against: this one, except that a file
 * which changed but was not purged goes back to its previous entry (or is
 * dropped), so the next publish treats it as changed again.
 */
export function nextPreviousManifest({ manifest, previousManifest, unresolved }) {
  const skip = new Set(unresolved);
  const previous = new Map((previousManifest?.files ?? []).map((entry) => [entry.path, entry]));
  const files = [];
  for (const entry of manifest.files) {
    if (!skip.has(entry.path)) files.push(entry);
    else if (previous.has(entry.path)) files.push(previous.get(entry.path));
  }
  return { ...manifest, files };
}

/**
 * The purge pass. Dependencies are injectable so the contract (nothing is
 * purged before the origin serves the new bytes; only files whose manifest sha
 * changed are) is testable without a network.
 */
export async function purgeStaleSitemapEdge({
  manifest,
  previousManifest = null,
  baseUrl = process.env.LIVE_BASE_URL || `https://${DEFAULT_HOST}`,
  fetchImpl = fetch,
  purgeBatch = defaultPurgeBatch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
  originWaitMs = Number(process.env.SITEMAP_ORIGIN_WAIT_MS) || 600_000,
  originPollMs = Number(process.env.SITEMAP_ORIGIN_POLL_MS) || 30_000,
  maxPurgeUrls = Number(process.env.SITEMAP_MAX_PURGE_URLS) || DEFAULT_MAX_PURGE_URLS,
  log = console,
}) {
  const out = normalizeLogger(log);
  const origin = baseUrl.replace(/\/+$/u, '');
  const { changed, unchanged, previousAvailable } = changedSitemapFiles(manifest, previousManifest);
  const summary = {
    total: manifest.files.length,
    changed: changed.map((entry) => entry.path),
    unchanged: unchanged.map((entry) => entry.path),
    previousAvailable,
    originNotLive: [], runnerEdgeStale: [], edgeErrors: [], purged: [], notPurged: [], failedBatches: 0, blocks: 0, unresolved: [],
  };
  if (!previousAvailable) {
    out(`[sitemap-edge] no previous manifest: treating all ${summary.total} sitemap file(s) as changed`);
  }

  // 1. Origin first: the new bytes must be served before any purge.
  let pending = changed;
  const live = [];
  const deadline = now() + originWaitMs;
  while (pending.length > 0) {
    const checked = await mapPool(pending, async (entry) => ({
      entry,
      result: await fetchSha256(`${origin}${entry.path}?v=${now()}`, { fetchImpl }),
    }));
    const still = [];
    for (const { entry, result } of checked) (result.sha256 === entry.sha256 ? live : still).push(entry);
    pending = still;
    if (pending.length === 0 || now() + originPollMs > deadline) break;
    out(`[sitemap-edge] ${pending.length} file(s) not yet served by the origin; next check in ${Math.round(originPollMs / 1000)}s`);
    await sleep(originPollMs);
  }
  summary.originNotLive = pending.map((entry) => entry.path);
  if (pending.length > 0) {
    out(`::warning title=Sitemap origin not live::${pending.length} sitemap file(s) are not served by the origin with the build's bytes after ${Math.round(originWaitMs / 1000)}s, so they were NOT purged (a purge now would re-cache the old copy): ${summary.originNotLive.slice(0, 20).join(', ')}`);
  }

  // 2. Diagnostic only: what the one data center this runner reaches serves.
  // It never decides (V4b): other data centers keep their old copy up to ~24h
  // even when this one is fresh.
  const edge = await mapPool(live, async (entry) => ({ entry, result: await fetchSha256(`${origin}${entry.path}`, { fetchImpl }) }));
  for (const { entry, result } of edge) {
    if (result.sha256 === entry.sha256) continue;
    if (result.status === null) summary.edgeErrors.push(`${entry.path} (${result.error ?? 'network error'})`);
    summary.runnerEdgeStale.push(entry.path);
  }
  out(`[sitemap-edge] diagnostic only: this runner's edge copy is already fresh for ${live.length - summary.runnerEdgeStale.length} of ${live.length} changed file(s) and differs for ${summary.runnerEdgeStale.length}${summary.edgeErrors.length ? ` (${summary.edgeErrors.length} edge read error(s))` : ''}; the purge does not depend on it`);

  // 3. Purge every changed, origin-confirmed file, in blocks, capped.
  const urls = live.map((entry) => `${origin}${entry.path}`);
  const selected = urls.slice(0, maxPurgeUrls);
  summary.notPurged = urls.slice(maxPurgeUrls);
  if (summary.notPurged.length > 0) {
    out(`::warning title=Sitemap purge capped::${urls.length} changed sitemap files exceed the cap of ${maxPurgeUrls}; ${summary.notPurged.length} were NOT purged: ${summary.notPurged.slice(0, 20).join(', ')}`);
  }
  const failedUrls = [];
  if (selected.length > 0) {
    const result = purgeUrlsInChunks(selected, {
      log: { log: out, warn: out },
      run: (block) => {
        if (purgeBatch(block)) return 0;
        failedUrls.push(...block);
        return 1;
      },
    });
    summary.blocks = result.total;
    summary.failedBatches = result.failed;
  }
  const failed = new Set(failedUrls);
  summary.purged = selected.filter((url) => !failed.has(url));
  const toPath = (url) => url.slice(origin.length);
  summary.unresolved = [...summary.originNotLive, ...summary.notPurged.map(toPath), ...failedUrls.map(toPath)];
  out(`purge-stale-sitemap-edge: changed=${changed.length} unchanged=${unchanged.length} purged=${summary.purged.length} in ${summary.blocks} block(s)`);
  return summary;
}

function argValue(argv, name) {
  const prefix = `--${name}=`;
  return argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

export async function main(argv = process.argv) {
  if (argv.includes('--write-manifest')) {
    const dist = argValue(argv, 'dist') || 'dist';
    const out = argValue(argv, 'out');
    if (!out) throw new Error('--write-manifest requires --out=<file>');
    const manifest = collectSitemapManifest({ distDir: dist });
    mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`[sitemap-edge] manifest: ${manifest.files.length} Pages-served file(s), ${manifest.skipped.length} served elsewhere, ${manifest.missing.length} listed but not in dist, ${manifest.external.length} external -> ${out}`);
    return 0;
  }
  if (argv.includes('--purge')) {
    const file = argValue(argv, 'manifest');
    if (!file) throw new Error('--purge requires --manifest=<file>');
    const manifest = readManifest(file);
    if (!manifest) {
      console.log(`::notice title=Sitemap edge purge skipped::no readable sitemap-edge manifest at ${file} (older build or artifact missing); nothing purged.`);
      return 0;
    }
    const previousFile = argValue(argv, 'previous-manifest');
    const previousManifest = previousFile ? readManifest(previousFile) : null;
    if (previousFile && !previousManifest) {
      console.log(`::notice title=Sitemap previous manifest missing::no readable previous manifest at ${previousFile}; every sitemap file of this publish is purged.`);
    }
    const summary = await purgeStaleSitemapEdge({ manifest, previousManifest });
    const recordOut = argValue(argv, 'record-out');
    if (recordOut) {
      mkdirSync(path.dirname(path.resolve(recordOut)), { recursive: true });
      writeFileSync(recordOut, `${JSON.stringify(nextPreviousManifest({ manifest, previousManifest, unresolved: summary.unresolved }), null, 2)}\n`);
    }
    return summary.failedBatches > 0 ? 1 : 0;
  }
  throw new Error('usage: purge-stale-sitemap-edge.mjs --write-manifest --dist=<dir> --out=<file> | --purge --manifest=<file> [--previous-manifest=<file>] [--record-out=<file>]');
}

if (isInvokedDirectly(import.meta.url)) {
  main(process.argv).then((code) => process.exit(code), (error) => {
    console.error(`::error::[sitemap-edge] ${error.message}`);
    process.exit(1);
  });
}
