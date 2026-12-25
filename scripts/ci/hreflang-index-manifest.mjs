#!/usr/bin/env node
/**
 * hreflang-index-manifest — build this shard's hreflang index manifest and
 * keep only reciprocal hreflang clusters of indexable, self-canonical pages.
 *
 * Contract and rationale: scripts/lib/hreflang-index-manifest.mjs.
 *
 * Where it runs: every deploy.yml `build-locale` leg runs the dry pass after
 * `prune-locale-shard.mjs` to publish its own manifest. IT performs the rewrite
 * there before producing Pages; non-IT source artifacts defer the same rewrite
 * to deploy-publish.yml, after all four same-run manifests are available.
 *
 * Inputs
 *   - `dist/`, the final HTML of the locales this leg owns (`BUILD_LOCALE`,
 *     all four when unset): judged against THIS run's manifest, exactly.
 *   - `<manifest-dir>/<locale>.json` for every locale this leg does NOT own:
 *     the manifest another leg published, downloaded by
 *     exchange-hreflang-manifests.mjs. When one is missing or invalid,
 *     alternates into that locale are not judged — the behaviour before this
 *     step — and the summary says so, unless --require-foreign-manifests.
 *
 * Outputs
 *   - `<manifest-dir>/<locale>.json` for every owned locale (published as an
 *     artifact by the workflow for the other legs of the same run).
 *   - Rewritten HTML (unless `--dry-run`), written only after EVERY decision
 *     has been made. Writes use bounded batches, one in flight per write
 *     worker, and a failed write rolls back its own batch. After a failure no
 *     new batch starts and the step fails only once the batches in flight have
 *     settled. Other batches can be rewritten locally, but a failed workflow
 *     step cannot upload that partial `dist/`.
 *   - One summary line `[hreflang-index-manifest] {...}` with every counter,
 *     `pagesDeferred` (heads read a second time), `phaseMs` (walk and pass1, or
 *     scan when workers do both; pass2, write, manifest), `writeDetail` (write
 *     workers and the time summed over them in stage, commit and cleanup),
 *     `scanDetail` (scan workers and the heap limit V8 gave them, the most
 *     listings paused and directories waiting at once, and why the scan fell
 *     back to one thread, if it did) and
 *     `memoryMB` at the end of the run.
 *
 * Reads: each owned page head is read ONCE per run of this CLI. With a reused
 * pre-pass cache, only the blocks that need a manifest are read again: a strip
 * decided from the page alone travels in the cache. Pass 1 also decides every block
 * whose members are judged only by foreign manifests (the whole deferred
 * non-IT publish leg); only a block that needs this run's own manifest is
 * read again after the scan. Nothing extra is kept per page — see the pass-1
 * comment and the heap guard in tests/hreflang-index-manifest.test.ts.
 * With --manifest-only no block is decided against a manifest, so walk and
 * pass 1 run together in scan workers; see scanInWorkers.
 *
 * Usage:
 *   node scripts/ci/hreflang-index-manifest.mjs [distDir]
 *     [--manifest-dir .cache/hreflang-index-manifest] [--dry-run]
 *     [--manifest-only]
 *     [--prepass-cache <path> | --reuse-prepass-cache <path>
 *       [--prepass-run-id <build run id>]]
 *     [--require-foreign-manifests]
 *     [--base-url https://frontaliereticino.ch] [--concurrency 64]
 *     [--write-workers 8] [--scan-workers 12]
 *
 * `--prepass-run-id` is for a cache written by ANOTHER run: the non-IT publish
 * legs reuse the pre-pass of the build whose artifact they publish. The run id
 * is the one the cache must carry, and every page the cache lists is then read
 * again and must still say what the cache says; see listedPageDrift.
 *
 * This file is also the entry point of its own workers, and it must stay the
 * only file of the write path: post-build-matrix-test.yml overlays this
 * file alone on an older source commit to measure it on a real IT shard.
 */
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { readHeadOrAll, readHeadOrAllSync } from '../lib/readHead.mjs';
import { distFileToUrlPath } from '../lib/externally-served-paths.mjs';
import {
  DEFAULT_BASE_URL,
  MANIFEST_LOCALES,
  applyHreflangDecision,
  classifyHreflangPage,
  decideHreflangBlock,
  localeOfPath,
  parseHreflangManifest,
  serializeHreflangManifest,
} from '../lib/hreflang-index-manifest.mjs';

const SKIP_DIRS = new Set(['assets', 'data', 'images']);
export const HREFLANG_REWRITE_BATCH_SIZE = 64;
/**
 * Threads running the rewrite transactions. Each one issues synchronous fs
 * calls, so this is also the most disk requests the write pass has in flight.
 * It is not tied to the CPU count on purpose: a thread blocked on the disk uses
 * no CPU. The parallelism is what pays: ONE worker measured slower than the
 * former `fs.promises` code on a lightly loaded Mac (0.79x), while 4, 8 and 16
 * were within noise of each other there, on a warm cache. 8 doubles the four
 * requests libuv allowed, for the runner's cold reads; compare on CI with
 * `--write-workers` and the `write` / `writeDetail` fields of the summary
 * (scripts/dev/bench-hreflang-write.mjs for a local comparison).
 */
export const HREFLANG_WRITE_WORKERS = 8;
const WRITE_WORKER_ROLE = 'hreflang-rewrite';
/**
 * Threads of the --manifest-only scan (0 = this thread only). On one thread
 * the pre-barrier pass of run 51454681554 listed the tree for 226-330 s and
 * only then read 2.1M heads for 410-491 s, about 200 µs of JS per page. Like
 * the write workers, a scan worker mostly waits for the disk, so the count is
 * the number of requests in flight and not the vCPUs. Run 51758294705, 600k
 * cold pages on ubuntu-latest: 61.0 s with 4, 31.8 with 8, 23.6 with 12, 21.9
 * with 16 and 22.9 with 24.
 */
export const HREFLANG_SCAN_WORKERS = 12;
const SCAN_WORKER_ROLE = 'hreflang-scan';
/** Directories sent to a scan worker at a time; almost all hold one page. */
const SCAN_BATCH_DIRS = 64;
/**
 * Subdirectories or pages after which a scan worker answers and pauses where
 * it is. A section holds hundreds of thousands of page directories: read
 * whole, a list of 400k left 570 MB in the worker's heap and its copy in this
 * thread.
 */
const SCAN_CHUNK_ENTRIES = 4_096;
/** Directories waiting in this thread above which a paused listing waits too. */
const SCAN_PENDING_DIRS = 16_384;
/**
 * A scan worker lives on about 15 MB; the parent's --max-old-space-size (6 GB
 * in deploy.yml) must not become the ceiling of each of them. While that flag
 * is set V8 ignores these limits, so scanInWorkers clears it first.
 */
const SCAN_WORKER_LIMITS = { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 16 };
const HREFLANG_PREPASS_CACHE_VERSION = 3;
/**
 * The strips `decideHreflangBlock` returns before it asks any manifest: they
 * depend on the page alone, so the pre-barrier pass can settle them and the
 * final pass need not read those heads again.
 */
const PAGE_ONLY_STRIP_REASONS = new Set([
  'page-noindex',
  'page-canonical-elsewhere',
  'page-not-member',
  'duplicate-hreflang',
  'incomplete-locale-set',
]);

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** Decide a block and tell whether the answer needed a manifest, the own one in particular. */
function decideBlock(page, lookup, owned) {
  let askedManifest = false;
  let needsOwnManifest = false;
  const decision = decideHreflangBlock(page, (locale, urlPath) => {
    askedManifest = true;
    if (owned.has(locale)) needsOwnManifest = true;
    return lookup(locale, urlPath);
  });
  return {
    decision,
    needsOwnManifest,
    pageOnlyStrip: !askedManifest && decision.action === 'strip' ? decision.reason : undefined,
  };
}

/**
 * What a page listed by a pre-pass cache says today that the cache does not, or
 * null when the two agree: same strip decided from the page alone, and the same
 * manifest entry for an eligible page.
 *
 * A page the cache does not list cannot be checked here. The producer covers
 * those: it hands the cache over only when nothing under the locale changed
 * since the pre-pass started (scripts/ci/hreflang-prepass-handoff.sh).
 */
function listedPageDrift(item, page, pageOnlyStrip, entries) {
  if (!page.hasHreflang) return 'no longer carries hreflang';
  if (pageOnlyStrip !== item.pageOnlyStrip) {
    return `page-only strip ${pageOnlyStrip ?? 'none'}, cached ${item.pageOnlyStrip ?? 'none'}`;
  }
  if (page.eligible && !item.shadowed && entries.get(item.urlPath) !== page.clusterKey) {
    return 'cluster key differs from the cached manifest';
  }
  return null;
}

export function ownedLocalesFromEnv(raw = process.env.BUILD_LOCALE) {
  const wanted = String(raw || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((l) => MANIFEST_LOCALES.includes(l));
  return wanted.length > 0 ? [...new Set(wanted)] : MANIFEST_LOCALES.slice();
}

/**
 * The subdirectories to walk and the HTML pages of ONE directory, in listing
 * order.
 *
 * Also answers, without a Map over every page, the one question that used to
 * need one — which of `foo.html` and `foo/index.html` is the primary document
 * of `/foo`: a flat `X.html` is shadowed exactly when the SAME directory holds
 * a walked subdirectory `X` (not a skipped one, not a symlink) whose
 * `index.html` is a regular file, i.e. when this walk also yields
 * `X/index.html`. Those rare flat files are added to `shadowed`; the directory
 * index wins, as before.
 */
function* listHtmlDirectory(dir, shadowed) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    throw new Error(`cannot read HTML directory ${dir}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  // Stems of the flat pages of this directory that have a walked twin
  // directory. Sized by the flat pages, not by the (possibly huge) listing.
  let flatStems = null;
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.html') && entry.name !== 'index.html') {
      (flatStems ??= new Set()).add(entry.name.slice(0, -'.html'.length));
    }
  }
  let twinDirs = null;
  if (flatStems !== null) {
    for (const entry of entries) {
      if (entry.isDirectory() && !SKIP_DIRS.has(entry.name) && flatStems.has(entry.name)) (twinDirs ??= new Set()).add(entry.name);
    }
  }
  for (const entry of entries) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield { path: p, directory: true };
    } else if (entry.isFile() && entry.name.endsWith('.html')) {
      if (entry.name !== 'index.html' && twinDirs?.has(entry.name.slice(0, -'.html'.length))) {
        let index = null;
        try {
          index = fs.lstatSync(path.join(p.slice(0, -'.html'.length), 'index.html'));
        } catch {
          // No directory index: the flat file is the primary document.
        }
        if (index?.isFile()) shadowed.add(p);
      }
      yield { path: p, directory: false };
    }
  }
}

/**
 * Yield every HTML page under `dir` (serial walk, same order as before).
 *
 * Deliberately serial: a concurrent walk was measured (+170 B/page of live
 * heap on a 24k-page dist) to hold the whole directory frontier at once, which
 * on a 2.5M-page locale is the kind of heap growth this step cannot afford.
 */
function* walkHtml(dir, shadowed) {
  for (const entry of listHtmlDirectory(dir, shadowed)) {
    if (entry.directory) yield* walkHtml(entry.path, shadowed);
    else yield entry.path;
  }
}

async function writePrepassCache(cachePath, {
  distDir,
  ownedLocales,
  runId,
  pagesScanned,
  pagesByReason,
  withHreflang,
  shadowed,
  manifestCounts,
  manifestSha256,
}) {
  const target = path.resolve(cachePath);
  const temp = `${target}.${process.pid}.tmp`;
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  const output = fs.createWriteStream(temp, { encoding: 'utf-8' });

  try {
    const header = {
      kind: 'header',
      version: HREFLANG_PREPASS_CACHE_VERSION,
      ownedLocales,
      runId,
      pagesScanned,
      pagesByReason,
      recordCount: withHreflang.length,
      manifestCounts,
      manifestSha256,
    };
    output.write(`${JSON.stringify(header)}\n`);
    for (const item of withHreflang) {
      const record = {
        file: path.relative(distDir, item.file),
        urlPath: item.urlPath,
        ...(item.pageOnlyStrip ? { pageOnlyStrip: item.pageOnlyStrip } : {}),
        ...(shadowed.has(item.file) ? { shadowed: true } : {}),
      };
      if (!output.write(`${JSON.stringify(record)}\n`)) await once(output, 'drain');
    }
    output.end();
    await once(output, 'finish');
    await fs.promises.rename(temp, target);
  } catch (error) {
    output.destroy();
    await fs.promises.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

async function readPrepassCache(cachePath, {
  distDir,
  manifestDir,
  ownedLocales,
  runId,
}) {
  const root = path.resolve(distDir);
  const owned = new Set(ownedLocales);
  const current = new Map(MANIFEST_LOCALES.map((locale) => [locale, new Map()]));
  const manifestCounts = {};
  const manifestSha256 = {};

  for (const locale of owned) {
    const manifestPath = path.join(manifestDir, `${locale}.json`);
    const text = fs.readFileSync(manifestPath, 'utf-8');
    manifestSha256[locale] = sha256(text);
    const parsed = parseHreflangManifest(text, locale);
    if ('error' in parsed) throw new Error(`prepass manifest ${locale} invalid: ${parsed.error}`);
    if ((parsed.runId || '') !== (runId || '')) {
      throw new Error(`prepass manifest ${locale} belongs to run ${parsed.runId || '(empty)'}, expected ${runId || '(empty)'}`);
    }
    manifestCounts[locale] = parsed.entries.size;
    current.set(locale, parsed.entries);
  }

  const input = fs.createReadStream(cachePath, { encoding: 'utf-8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  const withHreflang = [];
  let header = null;

  for await (const line of lines) {
    if (!line) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch (error) {
      throw new Error(`invalid hreflang prepass cache JSON: ${error instanceof Error ? error.message : String(error)}`);
    }

    if (header === null) {
      header = record;
      continue;
    }
    if (typeof record.file !== 'string' || typeof record.urlPath !== 'string') {
      throw new Error('invalid hreflang prepass cache record');
    }
    const file = path.resolve(root, record.file);
    if (file === root || !file.startsWith(`${root}${path.sep}`)) {
      throw new Error(`hreflang prepass path escapes dist: ${record.file}`);
    }
    if (!owned.has(localeOfPath(record.urlPath))) {
      throw new Error(`hreflang prepass contains an unowned locale path: ${record.urlPath}`);
    }
    const { pageOnlyStrip } = record;
    if (pageOnlyStrip !== undefined && !PAGE_ONLY_STRIP_REASONS.has(pageOnlyStrip)) {
      throw new Error(`invalid hreflang prepass strip reason: ${pageOnlyStrip}`);
    }
    withHreflang.push({ file, urlPath: record.urlPath, pageOnlyStrip, shadowed: record.shadowed === true });
  }

  if (
    header?.kind !== 'header'
    || header.version !== HREFLANG_PREPASS_CACHE_VERSION
    || JSON.stringify(header.ownedLocales) !== JSON.stringify(ownedLocales)
    || (header.runId || '') !== (runId || '')
    || !Number.isSafeInteger(header.pagesScanned)
    || !Number.isSafeInteger(header.recordCount)
    || header.recordCount !== withHreflang.length
    || !header.pagesByReason
    || typeof header.pagesByReason !== 'object'
    || Array.isArray(header.pagesByReason)
  ) {
    throw new Error('hreflang prepass cache header is missing or incompatible');
  }
  for (const locale of owned) {
    if (header.manifestCounts?.[locale] !== manifestCounts[locale]) {
      throw new Error(`prepass manifest count mismatch for ${locale}`);
    }
    // The cache and the manifest are two files of one pass: a manifest of
    // another attempt can have the same run id and the same count.
    if (header.manifestSha256?.[locale] !== manifestSha256[locale]) {
      throw new Error(`prepass manifest ${locale} is not the one written with this cache`);
    }
  }

  return {
    current,
    pagesScanned: header.pagesScanned,
    pagesByReason: header.pagesByReason,
    withHreflang,
  };
}

async function mapPool(items, concurrency, fn) {
  let cursor = 0;
  let failed = false;
  let firstError;
  const lanes = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (cursor < items.length) {
      if (failed) return;
      const index = cursor++;
      try {
        await fn(items[index], index);
      } catch (error) {
        if (!failed) firstError = error;
        failed = true;
        return;
      }
    }
  });
  await Promise.all(lanes);
  if (failed) throw firstError;
}

function bump(map, key, by = 1) {
  map[key] = (map[key] ?? 0) + by;
}

function normaliseRewriteBatchSize(value) {
  if (value === Number.POSITIVE_INFINITY) return value;
  const number = Number(value);
  return Number.isFinite(number) && number > 0
    ? Math.max(1, Math.floor(number))
    : HREFLANG_REWRITE_BATCH_SIZE;
}

/**
 * Compare the logical bytes duplicated by the old single-transaction rewrite
 * with the bytes duplicated by bounded batches, on the exact same files.
 * The old implementation staged every changed HTML file before its first
 * rename, so its peak is the sum of original + staged bytes for all records.
 * With several batches in flight the peak is bounded by the largest
 * `parallelBatches` of them taken together.
 */
export function benchmarkHreflangStaging(records, batchSize = HREFLANG_REWRITE_BATCH_SIZE, parallelBatches = 1) {
  const size = normaliseRewriteBatchSize(batchSize);
  const preBatchPeakBytes = records.reduce(
    (total, record) => total + record.originalBytes + record.stagedBytes,
    0,
  );
  const batchTotals = [];
  for (let offset = 0; offset < records.length; offset += size) {
    const batch = records.slice(offset, offset + size);
    batchTotals.push(batch.reduce(
      (total, record) => total + record.originalBytes + record.stagedBytes,
      0,
    ));
  }
  const peakStagingBytes = batchTotals
    .sort((a, b) => b - a)
    .slice(0, Math.max(1, parallelBatches))
    .reduce((total, bytes) => total + bytes, 0);
  return {
    phase: 'build-locale:hreflang-index-manifest',
    inputFiles: records.length,
    batchSize: Number.isFinite(size) ? size : 'unbounded',
    parallelBatches: Math.max(1, parallelBatches),
    preBatchPeakBytes,
    peakStagingBytes,
    reductionBytes: preBatchPeakBytes - peakStagingBytes,
  };
}

/**
 * Rewrite one batch as a transaction: stage every changed page, then install
 * them one by one behind a backup, and drop the backups only once the whole
 * batch is installed.
 *
 * Synchronous on purpose. Through `fs.promises` each file cost about a dozen
 * round trips between the event loop and libuv's four threads, and the two
 * renames of every file were awaited one at a time. Parallelism comes from
 * running several of these transactions in worker threads.
 */
function rewriteBatchSync(distDir, batch) {
  const startedAt = performance.now();
  let stageEnd = startedAt;
  let commitEnd = startedAt;
  // The temp dir lives under `dist/` so staged files and page files share a
  // filesystem.
  const transactionDir = fs.mkdtempSync(path.join(distDir, '.hreflang-index-'));
  const staged = [];
  const moved = [];
  try {
    for (let index = 0; index < batch.length; index++) {
      const { file, decision } = batch[index];
      // One read gives both the text and the on-disk size the staging
      // benchmark needs (a regular file's size is its byte length).
      const original = fs.readFileSync(file);
      const next = applyHreflangDecision(original.toString('utf-8'), decision);
      if (next === null) continue;
      const stagedFile = path.join(transactionDir, String(index));
      fs.writeFileSync(stagedFile, next, 'utf-8');
      staged.push({ file, stagedFile, originalBytes: original.length, stagedBytes: Buffer.byteLength(next, 'utf-8') });
    }
    stageEnd = performance.now();

    const transactionId = path.basename(transactionDir);
    try {
      for (const item of staged) {
        const backup = `${item.file}.${transactionId}.bak`;
        fs.renameSync(item.file, backup);
        const record = { file: item.file, backup, installed: false };
        moved.push(record);
        fs.renameSync(item.stagedFile, item.file);
        record.installed = true;
      }
    } catch (error) {
      for (const item of [...moved].reverse()) {
        try {
          if (item.installed) fs.rmSync(item.file, { force: true });
          fs.renameSync(item.backup, item.file);
        } catch {
          // Preserve the original failure; the workflow remains fail-closed.
        }
      }
      throw error;
    }
    commitEnd = performance.now();
    for (const item of moved) fs.rmSync(item.backup, { force: true });
  } finally {
    fs.rmSync(transactionDir, { recursive: true, force: true });
  }
  return {
    records: staged.map(({ originalBytes, stagedBytes }) => ({ originalBytes, stagedBytes })),
    stageMs: stageEnd - startedAt,
    commitMs: commitEnd - stageEnd,
    cleanupMs: performance.now() - commitEnd,
  };
}

function serveRewriteWorker({ distDir }) {
  parentPort.on('message', (batch) => {
    try {
      parentPort.postMessage({ result: rewriteBatchSync(distDir, batch) });
    } catch (error) {
      parentPort.postMessage({ error });
    }
  });
}

/** Send one batch to an idle worker and wait for its outcome. */
function runInWorker(worker, batch) {
  return new Promise((resolve, reject) => {
    const settle = (done, value) => {
      worker.off('message', onMessage);
      worker.off('error', onError);
      worker.off('exit', onExit);
      done(value);
    };
    const onMessage = ({ result, error }) => (error ? settle(reject, error) : settle(resolve, result));
    const onError = (error) => settle(reject, error);
    const onExit = (code) => settle(reject, new Error(`hreflang worker exited with code ${code} during a batch`));
    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.on('exit', onExit);
    worker.postMessage(batch);
  });
}

/**
 * Run every batch, `workers` at a time (`0` = on this thread). After the first
 * failure no new batch starts, and the rejection is raised only once every
 * batch in flight has settled: nothing mutates `dist/` after this returns.
 */
async function rewriteChanges({ distDir, changes, batchSize, workers }) {
  const results = [];
  let cursor = 0;
  let failure = null;
  const lane = async () => {
    let worker = null;
    try {
      while (failure === null && cursor < changes.length) {
        const offset = cursor;
        cursor += batchSize;
        const batch = changes.slice(offset, offset + batchSize);
        if (workers === 0) {
          results.push({ offset, ...rewriteBatchSync(distDir, batch) });
          continue;
        }
        // execArgv emptied: the worker loads this file and must not inherit
        // flags of the parent that only fit its own entry (`--input-type`).
        worker ??= new Worker(new URL(import.meta.url), { execArgv: [], workerData: { role: WRITE_WORKER_ROLE, distDir } });
        results.push({ offset, ...await runInWorker(worker, batch) });
      }
    } catch (error) {
      failure ??= { error };
    } finally {
      await worker?.terminate();
    }
  };
  const lanes = Math.min(Math.max(1, workers), Math.ceil(changes.length / batchSize));
  await Promise.all(Array.from({ length: lanes }, lane));
  if (failure !== null) throw failure.error;
  // Batches settle out of order; restore the input order so the same-input
  // staging benchmark measures the groups that were on disk together.
  results.sort((a, b) => a.offset - b.offset);
  const sum = (key) => Math.round(results.reduce((total, result) => total + result[key], 0));
  return {
    records: results.flatMap((result) => result.records),
    detail: {
      workers: workers === 0 ? 0 : lanes,
      batches: results.length,
      stageMs: sum('stageMs'),
      commitMs: sum('commitMs'),
      cleanupMs: sum('cleanupMs'),
    },
  };
}

function normaliseWorkers(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : fallback;
}

/**
 * Like listHtmlDirectory for each of `dirs`, but every directory is read a few
 * entries at a time and never held whole. The twin of a flat page is therefore
 * asked to the filesystem, with the same rule.
 */
function* streamHtmlDirectories(dirs) {
  const lstat = (file) => {
    try {
      return fs.lstatSync(file);
    } catch {
      return null; // No directory index: the flat file is the primary document.
    }
  };
  for (const dir of dirs) {
    let handle = null;
    const next = () => {
      try {
        handle ??= fs.opendirSync(dir);
        return handle.readSync();
      } catch (error) {
        throw new Error(`cannot read HTML directory ${dir}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
    };
    try {
      for (let entry = next(); entry !== null; entry = next()) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name)) yield { path: p, directory: true };
        } else if (entry.isFile() && entry.name.endsWith('.html')) {
          const stem = p.slice(0, -'.html'.length);
          const shadowed = entry.name !== 'index.html' && !SKIP_DIRS.has(path.basename(stem))
            && lstat(stem)?.isDirectory() === true && lstat(path.join(stem, 'index.html'))?.isFile() === true;
          yield { path: p, directory: false, shadowed };
        }
      }
    } finally {
      handle?.closeSync();
    }
  }
}

/**
 * Walk and pass 1 of the --manifest-only run, one chunk at a time. `dirs` are
 * directories to start on; null goes on with the paused listing, the only one
 * a worker may have. Any error is the worker's failure: the serial scan that
 * follows is the one that says which files cannot be read.
 */
function scanChunkSync(context, dirs) {
  const { distDir, baseUrl, owned } = context;
  if ((dirs === null) !== (context.listing !== null)) throw new Error('a scan worker finishes its paused listing before new directories');
  context.listing ??= streamHtmlDirectories(dirs);
  const result = { heapLimit: v8.getHeapStatistics().heap_size_limit, dirs: [], paused: true, pagesScanned: 0, pagesByReason: {}, entries: [], withHreflang: [], shadowed: [] };
  while (result.dirs.length < SCAN_CHUNK_ENTRIES && result.pagesScanned < SCAN_CHUNK_ENTRIES) {
    const { done, value: entry } = context.listing.next();
    if (done) {
      context.listing = null;
      result.paused = false;
      break;
    }
    if (entry.directory) {
      result.dirs.push(entry.path);
      continue;
    }
    const file = entry.path;
    const urlPath = distFileToUrlPath(file, distDir);
    if (urlPath === null || !owned.has(localeOfPath(urlPath))) continue;
    result.pagesScanned++;
    const page = classifyHreflangPage(readHeadOrAllSync(file), urlPath, { baseUrl });
    bump(result.pagesByReason, page.reason);
    if (page.eligible && !entry.shadowed) result.entries.push([urlPath, page.clusterKey]);
    if (!page.hasHreflang) continue;
    const { pageOnlyStrip } = decideBlock(page, () => ({ status: 'unknown', reason: 'deferred' }), owned);
    result.withHreflang.push({ file, urlPath, pageOnlyStrip });
    if (entry.shadowed) result.shadowed.push(file);
  }
  return result;
}

function serveScanWorker({ distDir, baseUrl, ownedLocales }) {
  const context = { distDir, baseUrl, owned: new Set(ownedLocales), listing: null };
  parentPort.on('message', (dirs) => {
    try {
      parentPort.postMessage({ result: scanChunkSync(context, dirs) });
    } catch (error) {
      parentPort.postMessage({ error });
    }
  });
}

/**
 * Scan `distDir` with `workers` threads and return what they found; a failed
 * worker rejects and nothing of the scan is kept. Directories still to read are
 * taken from the END of the list. A worker with a paused listing gets nothing
 * else until it is over, so it has one directory open at most, and it waits
 * while the list is long unless no other worker is busy.
 */
async function scanInWorkers({ distDir, baseUrl, ownedLocales, workers, detail }) {
  const found = {
    current: new Map(MANIFEST_LOCALES.map((l) => [l, new Map()])),
    pagesScanned: 0,
    pagesByReason: {},
    withHreflang: [],
    shadowed: [],
  };
  // Read when an isolate starts: this thread keeps the heap it already has.
  v8.setFlagsFromString('--max-old-space-size=0');
  const pending = [distDir];
  let inFlight = 0;
  let pausedListings = 0;
  let failure = null;
  let wake = [];
  const wakeAll = () => {
    const waiting = wake;
    wake = [];
    for (const resolve of waiting) resolve();
  };
  const lane = async () => {
    let worker = null;
    let paused = false;
    try {
      while (failure === null) {
        if (inFlight === 0 && pending.length === 0 && !paused) return;
        if (paused ? pending.length >= SCAN_PENDING_DIRS && inFlight > 0 : pending.length === 0) {
          await new Promise((resolve) => wake.push(resolve));
          continue;
        }
        const batch = paused ? null : pending.splice(-SCAN_BATCH_DIRS);
        inFlight++;
        try {
          if (worker === null) {
            worker = new Worker(new URL(import.meta.url), {
              execArgv: [],
              resourceLimits: SCAN_WORKER_LIMITS,
              workerData: { role: SCAN_WORKER_ROLE, distDir, baseUrl, ownedLocales },
            });
            // Also heard between two batches, when runInWorker is not listening.
            worker.on('error', (error) => {
              failure ??= { error };
              wakeAll();
            });
          }
          const result = await runInWorker(worker, batch);
          pausedListings += Number(result.paused) - Number(paused);
          paused = result.paused;
          for (const dir of result.dirs) pending.push(dir);
          detail.workerHeapLimitMB = Math.max(detail.workerHeapLimitMB, Math.round(result.heapLimit / 1024 / 1024));
          detail.maxPausedListings = Math.max(detail.maxPausedListings, pausedListings);
          detail.maxPendingDirs = Math.max(detail.maxPendingDirs, pending.length);
          found.pagesScanned += result.pagesScanned;
          for (const [reason, count] of Object.entries(result.pagesByReason)) bump(found.pagesByReason, reason, count);
          for (const [urlPath, clusterKey] of result.entries) found.current.get(localeOfPath(urlPath)).set(urlPath, clusterKey);
          for (const item of result.withHreflang) found.withHreflang.push(item);
          for (const file of result.shadowed) found.shadowed.push(file);
        } finally {
          inFlight--;
        }
        wakeAll();
      }
    } catch (error) {
      failure ??= { error };
    } finally {
      wakeAll();
      await worker?.terminate();
    }
  };
  await Promise.all(Array.from({ length: workers }, lane));
  if (failure !== null) throw failure.error;
  return found;
}

/**
 * Run the manifest pass. Exported for tests; the CLI below wraps it.
 */
export async function runHreflangIndexManifest({
  distDir,
  manifestDir,
  ownedLocales = MANIFEST_LOCALES.slice(),
  baseUrl = DEFAULT_BASE_URL,
  dryRun = false,
  manifestOnly = false,
  requireForeignManifests = false,
  prepassCachePath = null,
  reusePrepassCachePath = null,
  prepassRunId = null,
  concurrency = 64,
  runId = process.env.GITHUB_RUN_ID || '',
  rewriteBatchSize = HREFLANG_REWRITE_BATCH_SIZE,
  writeWorkers = HREFLANG_WRITE_WORKERS,
  scanWorkers = HREFLANG_SCAN_WORKERS,
  log = (line) => console.log(line),
}) {
  if (manifestOnly && !dryRun) throw new Error('--manifest-only requires --dry-run');
  const batchSize = normaliseRewriteBatchSize(rewriteBatchSize);
  const owned = new Set(ownedLocales);
  let files = [];
  let current = new Map(MANIFEST_LOCALES.map((l) => [l, new Map()]));
  let pagesByReason = {};
  let withHreflang = [];
  let pagesScanned = 0;
  let prepassCache = 'unused';
  let shadowed = new Set();
  const readFailures = [];
  const startedAt = performance.now();
  const phaseMs = {};
  let phaseStart = startedAt;
  const elapsed = () => {
    const now = performance.now();
    const ms = Math.round(now - phaseStart);
    phaseStart = now;
    return ms;
  };

  if (reusePrepassCachePath) {
    try {
      ({ current, pagesScanned, pagesByReason, withHreflang } = await readPrepassCache(reusePrepassCachePath, {
        distDir,
        manifestDir,
        ownedLocales,
        runId: prepassRunId ?? runId,
      }));
      prepassCache = 'reused';
    } catch (error) {
      prepassCache = 'fallback';
      log(`::warning title=hreflang prepass cache unavailable::${error instanceof Error ? error.message : String(error)}; scanning dist again`);
    }
    phaseMs.prepassRead = elapsed();
  }

  // ── Manifests of the locales this leg does not own ───────────────────────
  // Read BEFORE pass 1 so that pass 1 can already decide every block whose
  // members it can judge without this run's own manifest (see below), and so
  // a missing required manifest fails before the dist is scanned.
  const foreign = new Map();
  const manifestSources = {};
  const foreignManifestFailures = [];
  for (const locale of MANIFEST_LOCALES) {
    if (owned.has(locale)) {
      manifestSources[locale] = 'this-run';
      continue;
    }
    const file = path.join(manifestDir, `${locale}.json`);
    if (!fs.existsSync(file)) {
      manifestSources[locale] = 'missing';
      foreignManifestFailures.push(`${locale}: missing`);
      continue;
    }
    const parsed = parseHreflangManifest(fs.readFileSync(file, 'utf-8'), locale);
    if ('error' in parsed) {
      manifestSources[locale] = `invalid: ${parsed.error}`;
      foreignManifestFailures.push(`${locale}: ${parsed.error}`);
      continue;
    }
    foreign.set(locale, parsed.entries);
    manifestSources[locale] = `run ${parsed.runId || '?'} (${parsed.entries.size} entries)`;
  }
  if (requireForeignManifests && foreignManifestFailures.length > 0) {
    throw new Error(`required foreign hreflang manifests missing or invalid after barrier: ${foreignManifestFailures.join(', ')}`);
  }

  const lookup = (locale, urlPath) => {
    const entries = owned.has(locale) ? current.get(locale) : foreign.get(locale);
    if (!entries) return { status: 'unknown', reason: `no-manifest-${locale}` };
    const key = entries.get(urlPath);
    return key === undefined ? { status: 'absent' } : { status: 'eligible', key };
  };

  let blocksByDecision = {};
  let unknownMembers = {};
  let changes = [];
  const recordDecision = (item, decision) => {
    bump(blocksByDecision, `${decision.action}:${decision.reason}`);
    for (const reason of decision.unknown) bump(unknownMembers, reason);
    if (decision.action === 'strip' || decision.xDefault !== null) {
      changes.push({ file: item.file, decision: { action: decision.action, reason: decision.reason, xDefault: decision.xDefault } });
    }
  };

  // A cache from another run is checked page by page while its blocks are
  // decided. Nothing has been written yet, so on the first disagreement the
  // cache and every decision taken from it are dropped and dist is scanned.
  const checkListedPages = prepassCache === 'reused' && prepassRunId !== null;
  if (checkListedPages) {
    let drift = null;
    await mapPool(withHreflang, concurrency, async (item) => {
      if (drift !== null) return;
      const head = await readHeadOrAll(item.file);
      if (head === null) {
        drift ??= `${item.urlPath}: file missing or unreadable`;
        return;
      }
      const page = classifyHreflangPage(head, item.urlPath, { baseUrl });
      const { decision, pageOnlyStrip } = decideBlock(page, lookup, owned);
      const difference = listedPageDrift(item, page, pageOnlyStrip, current.get(localeOfPath(page.path)));
      if (difference !== null) drift ??= `${item.urlPath}: ${difference}`;
      else recordDecision(item, decision);
    });
    phaseMs.checkListed = elapsed();
    if (drift !== null) {
      log(`::warning title=hreflang prepass cache is stale::${drift}; scanning dist again`);
      prepassCache = 'fallback';
      current = new Map(MANIFEST_LOCALES.map((l) => [l, new Map()]));
      pagesByReason = {};
      withHreflang = [];
      pagesScanned = 0;
      blocksByDecision = {};
      unknownMembers = {};
      changes = [];
    }
  }

  // Pages whose block cannot be decided in pass 1 and are read again in pass 2.
  let deferred = [];
  const parallelScan = manifestOnly && prepassCache !== 'reused' ? normaliseWorkers(scanWorkers, HREFLANG_SCAN_WORKERS) : 0;
  let scanDetail = null;
  let scanned = null;
  if (parallelScan > 0) {
    scanDetail = { workers: parallelScan, workerHeapLimitMB: 0, maxPausedListings: 0, maxPendingDirs: 0, fallback: null };
    try {
      scanned = await scanInWorkers({ distDir, baseUrl, ownedLocales: [...owned], workers: parallelScan, detail: scanDetail });
    } catch (error) {
      scanDetail.fallback = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ');
      log(`::warning title=hreflang scan workers failed::${scanDetail.fallback}; scanning dist again on one thread`);
    }
    phaseMs.scan = elapsed();
  }
  if (scanned !== null) {
    ({ current, pagesScanned, pagesByReason, withHreflang } = scanned);
    for (const file of scanned.shadowed) shadowed.add(file);
  } else if (prepassCache !== 'reused') {
    files = [];
    for (const file of walkHtml(distDir, shadowed)) {
      const urlPath = distFileToUrlPath(file, distDir);
      if (urlPath === null) continue;
      if (!owned.has(localeOfPath(urlPath))) continue;
      files.push({ file, urlPath });
    }
    phaseMs.walk = elapsed();

    // ── Pass 1: classify every owned page from its head ───────────────────
    // Only what the decision needs survives the pass: the manifest entry of
    // an eligible page, the PATH of a page carrying hreflang and, for a page
    // whose block is already decidable, its (small) rewrite decision.
    //
    // A block is decidable here when deciding it never asks THIS run's
    // manifest — still being built by this very pass — about a member:
    // `decideHreflangBlock` is pure, and the foreign manifests are complete
    // and immutable, so the decision equals the one pass 2 would take after
    // the full scan. A non-IT publish leg owns one locale and its pages list
    // themselves as their only owned member, so every block is decided here
    // and the second read of ~1.2M heads disappears. A block that does ask
    // the own manifest is deferred and re-read after the scan, exactly as
    // before. Nothing is accumulated per page beyond what pass 2 kept.
    await mapPool(files, concurrency, async (item) => {
      const head = await readHeadOrAll(item.file);
      if (head === null) {
        readFailures.push(item.file);
        return;
      }
      const page = classifyHreflangPage(head, item.urlPath, { baseUrl });
      bump(pagesByReason, page.reason);
      if (page.eligible && !shadowed.has(item.file)) {
        current.get(localeOfPath(page.path)).set(item.urlPath, page.clusterKey);
      }
      if (!page.hasHreflang) return;
      withHreflang.push(item);
      const { decision, needsOwnManifest, pageOnlyStrip } = decideBlock(page, (locale, urlPath) => (
        owned.has(locale) ? { status: 'unknown', reason: 'deferred' } : lookup(locale, urlPath)
      ), owned);
      if (manifestOnly) {
        // No decision is final here unless it never asked a manifest: the
        // foreign ones are not available before the barrier.
        item.pageOnlyStrip = pageOnlyStrip;
        return;
      }
      if (needsOwnManifest) deferred.push(item);
      else recordDecision(item, decision);
    });
    if (readFailures.length > 0) {
      throw new Error(`${readFailures.length} HTML file(s) unreadable, first: ${readFailures[0]}`);
    }
    pagesScanned = files.length;
    phaseMs.pass1 = elapsed();
  } else if (!checkListedPages) {
    // Settled by the pre-pass from the page alone (see
    // PAGE_ONLY_STRIP_REASONS); same job, and no step mutates dist in between.
    for (const item of withHreflang) {
      if (item.pageOnlyStrip === undefined) deferred.push(item);
      else recordDecision(item, { action: 'strip', reason: item.pageOnlyStrip, xDefault: null, unknown: [] });
    }
  }

  // ── Pass 2: decide the remaining blocks before touching any file ────────
  if (!manifestOnly) {
    await mapPool(deferred, concurrency, async (item) => {
      const head = await readHeadOrAll(item.file);
      if (head === null) {
        readFailures.push(item.file);
        return;
      }
      const page = classifyHreflangPage(head, item.urlPath, { baseUrl });
      recordDecision(item, decideHreflangBlock(page, lookup));
    });
    if (readFailures.length > 0) {
      throw new Error(`${readFailures.length} HTML file(s) unreadable in pass 2, first: ${readFailures[0]}`);
    }
  }
  const pagesDeferred = manifestOnly ? 0 : deferred.length;
  deferred = [];
  phaseMs.pass2 = elapsed();

  // ── Pass 3: write ──────────────────────────────────────────────────────
  // At most one bounded batch of duplicate HTML per write worker is on disk.
  // A failed batch rolls back its own renames; a failure fails this workflow
  // step, so the partially rewritten local dist is never packed or uploaded.
  let filesRewritten = 0;
  let stagingRecords = [];
  let writeDetail = null;
  const parallelBatches = Math.max(1, normaliseWorkers(writeWorkers, HREFLANG_WRITE_WORKERS));
  if (!dryRun) {
    ({ records: stagingRecords, detail: writeDetail } = await rewriteChanges({
      distDir,
      changes,
      batchSize: Number.isFinite(batchSize) ? batchSize : Math.max(1, changes.length),
      workers: normaliseWorkers(writeWorkers, HREFLANG_WRITE_WORKERS),
    }));
    filesRewritten = stagingRecords.length;
  }

  phaseMs.write = elapsed();

  fs.mkdirSync(manifestDir, { recursive: true });
  const manifestCounts = {};
  const manifestSha256 = {};
  for (const locale of owned) {
    const entries = current.get(locale);
    manifestCounts[locale] = entries.size;
    const target = path.join(manifestDir, `${locale}.json`);
    const tmp = `${target}.tmp`;
    const text = serializeHreflangManifest({ locale, entries, runId });
    manifestSha256[locale] = sha256(text);
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, target);
  }

  if (dryRun && prepassCachePath) {
    try {
      await writePrepassCache(prepassCachePath, {
        distDir,
        ownedLocales,
        runId,
        pagesScanned,
        pagesByReason,
        withHreflang,
        shadowed,
        manifestCounts,
        manifestSha256,
      });
      prepassCache = 'written';
    } catch (error) {
      prepassCache = 'write-failed';
      log(`::warning title=hreflang prepass cache write failed::${error instanceof Error ? error.message : String(error)}; final pass will scan dist again`);
    }
  }

  phaseMs.manifest = elapsed();
  phaseMs.total = Math.round(performance.now() - startedAt);
  const memory = process.memoryUsage();

  const stagingBenchmark = dryRun ? null : benchmarkHreflangStaging(stagingRecords, batchSize, parallelBatches);
  const summary = {
    owned: [...owned],
    dryRun,
    manifestOnly,
    pagesScanned,
    pagesByReason,
    pagesWithHreflang: withHreflang.length,
    pagesDeferred,
    prepassCache,
    blocksByDecision,
    unknownMembers,
    manifestSources,
    manifestCounts,
    filesToRewrite: changes.length,
    filesRewritten,
    stagingBenchmark,
    stagingBytes: stagingBenchmark === null ? null : {
      allAtOnceEquivalent: stagingBenchmark.preBatchPeakBytes,
      boundedBatchPeak: stagingBenchmark.peakStagingBytes,
    },
    phaseMs,
    writeDetail,
    scanDetail,
    memoryMB: { heapUsed: Math.round(memory.heapUsed / 1048576), rss: Math.round(memory.rss / 1048576) },
  };
  log(`[hreflang-index-manifest] ${JSON.stringify(summary)}`);
  for (const [locale, source] of Object.entries(manifestSources)) {
    if (source === 'missing' || source.startsWith('invalid')) {
      log(`::warning title=hreflang manifest ${locale} assente::Manifest ${locale} ${source}: le alternate verso /${locale === 'it' ? '' : `${locale}/`} non sono verificate in questa gamba (comportamento precedente).`);
    }
  }
  return summary;
}

function parseArgs(argv) {
  const args = { distDir: 'dist', manifestDir: '.cache/hreflang-index-manifest', dryRun: false, manifestOnly: false, requireForeignManifests: false, baseUrl: DEFAULT_BASE_URL, concurrency: 64 };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--manifest-only') args.manifestOnly = true;
    else if (a === '--require-foreign-manifests') args.requireForeignManifests = true;
    else if (a === '--manifest-dir') args.manifestDir = argv[++i];
    else if (a === '--prepass-cache') args.prepassCachePath = argv[++i];
    else if (a === '--reuse-prepass-cache') args.reusePrepassCachePath = argv[++i];
    else if (a === '--prepass-run-id') args.prepassRunId = argv[++i];
    else if (a === '--base-url') args.baseUrl = argv[++i];
    else if (a === '--concurrency') args.concurrency = Number(argv[++i]) || 64;
    else if (a === '--write-workers') args.writeWorkers = normaliseWorkers(argv[++i], HREFLANG_WRITE_WORKERS);
    else if (a === '--scan-workers') args.scanWorkers = normaliseWorkers(argv[++i], HREFLANG_SCAN_WORKERS);
    else rest.push(a);
  }
  if (rest[0]) args.distDir = rest[0];
  return args;
}

const invokedDirectly = isMainThread && (() => {
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1] || '');
  } catch {
    return false;
  }
})();
if (invokedDirectly) {
  const args = parseArgs(process.argv.slice(2));
  const distDir = path.resolve(args.distDir);
  if (!fs.existsSync(distDir)) {
    console.error(`[hreflang-index-manifest] ${distDir} does not exist`);
    process.exit(1);
  }
  runHreflangIndexManifest({
    distDir,
    manifestDir: path.resolve(args.manifestDir),
    ownedLocales: ownedLocalesFromEnv(),
    baseUrl: args.baseUrl,
    dryRun: args.dryRun,
    manifestOnly: args.manifestOnly,
    requireForeignManifests: args.requireForeignManifests,
    prepassCachePath: args.prepassCachePath ? path.resolve(args.prepassCachePath) : null,
    reusePrepassCachePath: args.reusePrepassCachePath ? path.resolve(args.reusePrepassCachePath) : null,
    prepassRunId: args.prepassRunId ?? null,
    concurrency: args.concurrency,
    writeWorkers: args.writeWorkers,
    scanWorkers: args.scanWorkers,
  }).catch((error) => {
    console.error(`[hreflang-index-manifest] failed: ${error instanceof Error ? error.stack : String(error)}`);
    process.exit(1);
  });
}

if (!isMainThread && workerData?.role === WRITE_WORKER_ROLE) serveRewriteWorker(workerData);
if (!isMainThread && workerData?.role === SCAN_WORKER_ROLE) serveScanWorker(workerData);
