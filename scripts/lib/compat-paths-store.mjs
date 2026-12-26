/**
 * Sharded store for the `data/seo-404-compat-paths.json` accumulator
 * (the 404→301 redirect / soft-landing engine).
 *
 * Why this exists (2026-06-29, issue #2988): the accumulator is a single
 * committed JSON file that grows monotonically (multiple workflows append
 * orphan/404 paths and push to `main`). It crossed GitHub's HARD 100 MB
 * per-file push limit (1,078,516 paths / 100.14 MB at push time →
 * `remote: error: File data/seo-404-compat-paths.json is 100.14 MB; this
 * exceeds GitHub's file size limit of 100.00 MB` → `pre-receive hook
 * declined`). Every data-refresh job that commits the file is now permanently
 * red and the file can no longer accept a single new path.
 *
 * Fix (lossless): split the one monolith into a fixed set of plain-JSON-text
 * shards under `data/seo-404-compat/part-NN.json`, each well under the limit.
 * No path is dropped — the logical model is still ONE `{ source, lastUpdated,
 * paths }` set, reconstructed by unioning the shards.
 *
 * Design constraints honoured:
 *  - Plain JSON TEXT per shard (no gzip/binary): the in-rebase 3-way set merge
 *    in `resolve-404-compat-conflict.mjs` and git's own text diff must keep
 *    working across concurrent writers.
 *  - DETERMINISTIC path→shard assignment (stable FNV-1a hash % shardCount): a
 *    given path always lands in the same shard, so the per-shard 3-way merge is
 *    correct and only the shard(s) that actually changed diff on each write
 *    (minimal git churn).
 *  - Metadata (source/lastUpdated) lives in a tiny separate `manifest.json`,
 *    NOT in every shard, so an unchanged shard stays byte-identical run to run.
 *
 * Single source of truth (AGENTS.md #6): every compat reader/writer goes
 * through `readCompatPaths` / `writeCompatPaths` here instead of hand-rolling
 * `fs.readFileSync(...).paths` — that drift is exactly what caused the
 * truncation outages this file's floor-guard sibling guards against.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fnv1a32Mod } from './fnv1a.mjs';
import { shardFileName, listShardFilesIn, SHARD_FILE_RE } from './shard-file-naming.mjs';
import { writeShardFileIfChanged, writeFileAtomic } from './atomic-shard-write.mjs';
import { filterCompatPaths } from './compat-path-safety.mjs';
import ParserModule from 'stream-json/parser.js';
import PickModule from 'stream-json/filters/pick.js';
import ReplaceModule from 'stream-json/filters/replace.js';
import StreamArrayModule from 'stream-json/streamers/stream-array.js';
import StreamObjectModule from 'stream-json/streamers/stream-object.js';
import { PassThrough } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

/** Legacy single-file location (kept for read-fallback during/after migration). */
export const COMPAT_LEGACY_FILE = 'data/seo-404-compat-paths.json';

/** Directory that holds the shard files + manifest. */
export const COMPAT_SHARD_DIR = 'data/seo-404-compat';

/**
 * Number of shards. 16 keeps each shard ~6 MB at the current ~95 MB total,
 * with headroom to ~1.6 GB total before any shard nears the 100 MB limit
 * (a decade+ at the observed ~tens-of-MB/year growth). Changing this value
 * re-distributes every path on the next write, which is a one-time large diff
 * — pick generously and leave it.
 */
export const COMPAT_SHARD_COUNT = 16;

/**
 * Deterministic shard index for a path (FNV-1a hash, 32-bit, % count).
 * Delegates to the shared `scripts/lib/fnv1a.mjs` (AGENTS.md #6) — the exact
 * same algorithm as before, so the shard assignment is byte-identical and no
 * path gets redistributed (see this file's docblock).
 */
export function compatShardIndex(p, count = COMPAT_SHARD_COUNT) {
  return fnv1a32Mod(String(p), count);
}

/** Absolute path of shard `i`. */
export function compatShardFile(i, rootDir = process.cwd()) {
  return path.resolve(rootDir, COMPAT_SHARD_DIR, shardFileName(i));
}

/** Absolute path of the manifest. */
export function compatManifestFile(rootDir = process.cwd()) {
  return path.resolve(rootDir, COMPAT_SHARD_DIR, 'manifest.json');
}

/** List existing shard files (absolute), sorted, or [] if the dir is absent. */
export function listCompatShardFiles(rootDir = process.cwd()) {
  return listShardFilesIn(path.resolve(rootDir, COMPAT_SHARD_DIR));
}

/**
 * Read the full logical accumulator: `{ ...meta, paths: string[] }`.
 *
 * Unions every shard's `paths` (de-duped, insertion order preserved). If no
 * shards exist yet, falls back to the legacy monolith so callers keep working
 * across the migration. Never throws — a corrupt shard is skipped, mirroring
 * the prior `readJsonSafe(file, { paths: [] })` contract every caller relied
 * on. This is intentionally the forgiving reader for non-destructive runtime
 * consumers; every caller that will write the accumulator must use
 * `readCompatPathsStrict()` below so a partial read cannot be persisted.
 */
export function readCompatPaths(rootDir = process.cwd()) {
  const shardFiles = listCompatShardFiles(rootDir);
  if (shardFiles.length > 0) {
    const seen = new Set();
    const paths = [];
    for (const f of shardFiles) {
      try {
        const j = JSON.parse(fs.readFileSync(f, 'utf-8'));
        if (Array.isArray(j?.paths)) {
          for (const p of j.paths) {
            if (typeof p === 'string' && !seen.has(p)) {
              seen.add(p);
              paths.push(p);
            }
          }
        }
      } catch {
        /* skip corrupt/mid-write shard */
      }
    }
    let meta = {};
    try {
      const m = JSON.parse(fs.readFileSync(compatManifestFile(rootDir), 'utf-8'));
      if (m && typeof m === 'object') meta = m;
    } catch {
      /* manifest optional */
    }
    delete meta.paths;
    delete meta.shardCount;
    delete meta.totalPaths;
    return { ...meta, paths };
  }

  // Legacy fallback: single monolith.
  try {
    const j = JSON.parse(fs.readFileSync(path.resolve(rootDir, COMPAT_LEGACY_FILE), 'utf-8'));
    if (j && typeof j === 'object') {
      const { paths: lp, ...rest } = j;
      delete rest.shardCount;
      delete rest.totalPaths;
      return { ...rest, paths: Array.isArray(lp) ? lp.filter((p) => typeof p === 'string') : [] };
    }
  } catch {
    /* nothing on disk */
  }
  return { paths: [] };
}

/**
 * Iterate the logical accumulator without retaining every path at once.
 *
 * Build-time consumers that only need to inspect each path (rather than return
 * the complete set) must use this generator. The normal reader intentionally
 * keeps its forgiving, de-duplicating return contract; this one keeps only the
 * current shard's parsed array alive, which is important when the accumulator
 * contains millions of paths and the caller is already holding a large SEO
 * route registry.
 *
 * Shard files are the canonical representation and are internally validated
 * by the writers. A duplicate path therefore has no semantic effect for a
 * streaming inspection. `readCompatPathsStrict()` heals an exact duplicate
 * inside one shard (reported as `duplicatesRemoved`) and still rejects the same
 * path in two shards or in the wrong shard. The repair readers additionally
 * remove an exact cross-shard copy when the hash-canonical occurrence is
 * present; a path with no canonical occurrence remains a hard failure.
 *
 * @param {string} [rootDir]
 * @returns {Generator<string>}
 */
export function* iterateCompatPaths(rootDir = process.cwd()) {
  const shardFiles = listCompatShardFiles(rootDir);
  if (shardFiles.length > 0) {
    for (const file of shardFiles) {
      let shard;
      try {
        shard = JSON.parse(fs.readFileSync(file, 'utf-8'));
      } catch {
        /* keep the forgiving runtime contract: skip a corrupt shard */
        continue;
      }
      if (!Array.isArray(shard?.paths)) continue;
      for (const value of shard.paths) {
        if (typeof value === 'string') yield value;
      }
    }
    return;
  }

  // Legacy fallback for checkouts that predate the sharded accumulator.
  try {
    const legacy = JSON.parse(fs.readFileSync(path.resolve(rootDir, COMPAT_LEGACY_FILE), 'utf-8'));
    if (!legacy || typeof legacy !== 'object' || !Array.isArray(legacy.paths)) return;
    for (const value of legacy.paths) {
      if (typeof value === 'string') yield value;
    }
  } catch {
    /* no accumulator on disk */
  }
}

/**
 * Strictly inspect the complete accumulator while retaining only one shard at
 * a time. A path in a noncanonical shard is either an exact duplicate of its
 * FNV-owned copy (repairable only when requested) or a hard ownership error.
 * This makes a global duplicate set unnecessary: two copies in different
 * shards cannot both have the same deterministic owner.
 *
 * For sharded stores, the callback receives canonical paths in the same
 * shard/order sequence as readCompatPathsStrict(). Legacy paths are streamed
 * in their original order, including duplicates; totalPaths is unique. An
 * async callback is awaited so a consumer can apply bounded backpressure.
 */
export async function forEachCompatPathsStrict(
  rootDir = process.cwd(),
  onPath = null,
  {
    allowStaleManifest = false,
    repairExactCrossShardDuplicates = false,
    warnDuplicates = true,
  } = {},
) {
  const dir = path.resolve(rootDir, COMPAT_SHARD_DIR);
  let shardNames;
  try {
    shardNames = fs.readdirSync(dir).filter((name) => SHARD_FILE_RE.test(name)).sort();
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw new Error(`[compat-paths-store] cannot list shards: ${err?.message ?? err}`);
    }
    return forEachLegacyCompatPathsStrict(rootDir, onPath);
  }

  const expectedShardNames = Array.from({ length: COMPAT_SHARD_COUNT }, (_, i) => shardFileName(i));
  const shardNameSet = new Set(shardNames);
  const missingShards = expectedShardNames.filter((name) => !shardNameSet.has(name));
  if (shardNames.length !== COMPAT_SHARD_COUNT || missingShards.length > 0) {
    throw new Error(
      `[compat-paths-store] incomplete shard set (${shardNames.length}/${COMPAT_SHARD_COUNT}); `
      + `missing: ${missingShards.slice(0, 5).join(', ') || '(unexpected shard names)'}`,
    );
  }

  const manifest = readStrictCompatManifest(rootDir);
  let totalPaths = 0;
  let duplicatesRemoved = 0;
  const duplicateShards = [];
  const duplicateExamples = [];
  const recordDuplicate = (name, value) => {
    duplicatesRemoved++;
    if (!duplicateShards.includes(name)) duplicateShards.push(name);
    if (duplicateExamples.length < 5) duplicateExamples.push(value);
  };

  for (let shardIndex = 0; shardIndex < COMPAT_SHARD_COUNT; shardIndex++) {
    const name = shardFileName(shardIndex);
    const rawPaths = readStrictCompatShard(rootDir, name).paths;
    const seenInShard = new Set();
    const canonicalPaths = [];
    const wrongByTarget = new Map();

    for (const value of rawPaths) {
      if (seenInShard.has(value)) {
        recordDuplicate(name, value);
        continue;
      }
      seenInShard.add(value);
      const expectedIndex = compatShardIndex(value);
      if (expectedIndex === shardIndex) {
        canonicalPaths.push(value);
      } else {
        if (!wrongByTarget.has(expectedIndex)) wrongByTarget.set(expectedIndex, []);
        wrongByTarget.get(expectedIndex).push(value);
      }
    }

    for (const [expectedIndex, wrongPaths] of wrongByTarget) {
      const expectedName = shardFileName(expectedIndex);
      const expectedPaths = new Set(readStrictCompatShard(rootDir, expectedName).paths);
      for (const value of wrongPaths) {
        if (!expectedPaths.has(value)) {
          throw new Error(
            `[compat-paths-store] ${name} contains path assigned to shard ${expectedIndex}: ${value}; `
            + 'refusing destructive rewrite',
          );
        }
        if (!repairExactCrossShardDuplicates) {
          throw new Error(
            `[compat-paths-store] duplicate path ${value} across shards; refusing destructive rewrite`,
          );
        }
        recordDuplicate(name, value);
      }
    }

    totalPaths += canonicalPaths.length;
    if (onPath) {
      for (const value of canonicalPaths) await onPath(value);
    }
  }

  if (!allowStaleManifest && totalPaths !== manifest.totalPaths) {
    throw new Error(
      `[compat-paths-store] manifest declares ${manifest.totalPaths} paths, `
      + `but complete shards contain ${totalPaths}; refusing destructive rewrite`,
    );
  }
  if (warnDuplicates && duplicatesRemoved > 0) {
    console.warn(
      `[compat-paths-store] dropped ${duplicatesRemoved} exact duplicate path(s) in shard(s) `
      + `${duplicateShards.join(', ')} (kept canonical occurrence; examples: `
      + `${JSON.stringify(duplicateExamples)})`,
    );
  }

  const meta = { ...manifest };
  delete meta.paths;
  delete meta.shardCount;
  delete meta.totalPaths;
  return {
    meta,
    totalPaths,
    previousTotalPaths: manifest.totalPaths,
    duplicatesRemoved,
    changed: allowStaleManifest && totalPaths !== manifest.totalPaths,
    sharded: true,
  };
}

async function forEachLegacyCompatPathsStrict(rootDir, onPath) {
  const file = path.resolve(rootDir, COMPAT_LEGACY_FILE);
  let meta;
  try {
    meta = await readLegacyCompatMetadata(file);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new Error(
        '[compat-paths-store] compatibility accumulator is missing; '
        + 'refusing to bootstrap a destructive rewrite from an empty checkout',
      );
    }
    throw new Error(`[compat-paths-store] cannot read legacy accumulator: ${err?.message ?? err}`);
  }

  // A legacy monolith has no shard ownership or manifest count. Count its
  // unique paths using one deterministic shard-sized Set per pass.
  let totalPaths = 0;
  for (let shardIndex = 0; shardIndex < COMPAT_SHARD_COUNT; shardIndex++) {
    const pathsInShard = new Set();
    for await (const value of streamLegacyCompatPaths(file)) {
      if (compatShardIndex(value) === shardIndex) pathsInShard.add(value);
    }
    totalPaths += pathsInShard.size;
  }

  if (onPath) {
    for await (const value of streamLegacyCompatPaths(file)) await onPath(value);
  }
  return {
    meta,
    totalPaths,
    previousTotalPaths: totalPaths,
    duplicatesRemoved: 0,
    changed: false,
    sharded: false,
  };
}

function readStrictCompatManifest(rootDir) {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(compatManifestFile(rootDir), 'utf-8'));
  } catch (err) {
    throw new Error(`[compat-paths-store] cannot read shard manifest: ${err?.message ?? err}`);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
    || manifest.shardCount !== COMPAT_SHARD_COUNT
    || !Number.isSafeInteger(manifest.totalPaths) || manifest.totalPaths < 0) {
    throw new Error('[compat-paths-store] invalid shard manifest; refusing destructive rewrite');
  }
  return manifest;
}

function readStrictCompatShard(rootDir, name) {
  const shardIndex = Number(name.slice('part-'.length, -'.json'.length));
  if (!Number.isSafeInteger(shardIndex) || shardIndex < 0 || shardIndex >= COMPAT_SHARD_COUNT) {
    throw new Error(`[compat-paths-store] invalid shard name ${name}; refusing destructive rewrite`);
  }
  let shard;
  try {
    shard = JSON.parse(fs.readFileSync(path.join(rootDir, COMPAT_SHARD_DIR, name), 'utf-8'));
  } catch (err) {
    throw new Error(`[compat-paths-store] cannot read ${name}: ${err?.message ?? err}`);
  }
  if (!shard || typeof shard !== 'object' || Array.isArray(shard) || !Array.isArray(shard.paths)
    || shard.paths.some((value) => typeof value !== 'string')) {
    throw new Error(`[compat-paths-store] invalid ${name}; refusing destructive rewrite`);
  }
  return { shardIndex, paths: shard.paths };
}

async function readLegacyCompatMetadata(file) {
  const parser = ParserModule.asStream();
  const replacement = ReplaceModule.asStream({
    filter: 'paths',
    replacement: [{ name: 'startArray' }, { name: 'endArray' }],
  });
  const objectStream = StreamObjectModule.asStream();
  const output = new PassThrough({ objectMode: true });
  const running = pipeline(fs.createReadStream(file), parser, replacement, objectStream, output);
  const metadata = Object.create(null);
  let pathsSeen = false;
  try {
    for await (const { key, value } of output) {
      if (key === 'paths') {
        if (pathsSeen) throw new Error('legacy accumulator has duplicate paths keys');
        pathsSeen = true;
      } else {
        metadata[key] = value;
      }
    }
    await running;
  } catch (err) {
    output.destroy();
    await running.catch(() => {});
    throw err;
  }
  if (!pathsSeen) throw new Error('invalid legacy accumulator; refusing destructive rewrite');
  delete metadata.shardCount;
  delete metadata.totalPaths;
  return metadata;
}

async function* streamLegacyCompatPaths(file) {
  const parser = ParserModule.asStream();
  let depth = 0;
  let rootSeen = false;
  let pathsSeen = false;
  let awaitingPathsValue = false;
  let invalidShape = null;
  parser.on('data', (token) => {
    if (!rootSeen) {
      rootSeen = true;
      if (token.name !== 'startObject') invalidShape = new Error('invalid legacy accumulator; refusing destructive rewrite');
      else depth = 1;
      return;
    }
    if (token.name === 'keyValue' && depth === 1 && token.value === 'paths') {
      if (pathsSeen) invalidShape = new Error('legacy accumulator has duplicate paths keys');
      pathsSeen = true;
      awaitingPathsValue = true;
      return;
    }
    if (awaitingPathsValue) {
      awaitingPathsValue = false;
      if (token.name !== 'startArray') {
        invalidShape = new Error('invalid legacy accumulator; refusing destructive rewrite');
      }
    }
    if (token.name === 'startObject' || token.name === 'startArray') depth++;
    else if (token.name === 'endObject' || token.name === 'endArray') depth--;
  });

  const picked = PickModule.asStream({ filter: 'paths', once: true });
  const arrayStream = StreamArrayModule.asStream();
  const output = new PassThrough({ objectMode: true });
  const running = pipeline(fs.createReadStream(file), parser, picked, arrayStream, output);
  try {
    for await (const item of output) {
      if (typeof item.value !== 'string') {
        throw new Error('[compat-paths-store] invalid legacy accumulator; refusing destructive rewrite');
      }
      if (invalidShape) throw invalidShape;
      yield item.value;
    }
    await running;
  } catch (err) {
    output.destroy();
    await running.catch(() => {});
    throw err;
  }
  if (invalidShape) throw invalidShape;
  if (!rootSeen || !pathsSeen || awaitingPathsValue) {
    throw new Error('[compat-paths-store] invalid legacy accumulator; refusing destructive rewrite');
  }
}

function* trackingCompatPaths(tracking) {
  for (const slug in tracking) {
    if (!Object.hasOwn(tracking, slug)) continue;
    for (const locale of ['it', 'en', 'de', 'fr']) {
      const value = tracking[slug]?.[locale];
      if (value) yield value;
    }
  }
}

export function prepareCompatPathsForTracking(tracking, options) {
  return prepareCompatPaths(trackingCompatPaths(tracking), options);
}

/**
 * Stage a compat update without materializing the entire accumulator.
 * @param {Iterable<unknown>} incomingPaths
 * @param {{
 *   rootDir?: string,
 *   dryRun?: boolean,
 *   lastUpdated?: string,
 *   keepPath?: (value: string) => boolean,
 *   normalizeExistingPath?: (value: string) => string,
 * }} [options]
 */
export async function prepareCompatPaths(
  incomingPaths,
  {
    rootDir = process.cwd(),
    dryRun = false,
    lastUpdated = new Date().toISOString().split('T')[0],
    keepPath,
    normalizeExistingPath = (value) => value,
  } = {},
) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-paths-miner-'));
  const stageDir = dryRun ? null : workDir;
  let store;
  let compatAdded = 0;
  let totalPaths = 0;
  let filteredPaths = 0;
  const nonStringTrackingPaths = new Set();
  const existingFiles = Array.from({ length: COMPAT_SHARD_COUNT }, (_, i) =>
    path.join(workDir, `existing-${shardFileName(i)}.jsonl`),
  );
  const incomingFiles = Array.from({ length: COMPAT_SHARD_COUNT }, (_, i) =>
    path.join(workDir, `incoming-${shardFileName(i)}.jsonl`),
  );
  const existingStreams = existingFiles.map((file) => fs.createWriteStream(file, { encoding: 'utf8' }));
  const incomingStreams = incomingFiles.map((file) => fs.createWriteStream(file, { encoding: 'utf8' }));

  try {
    // Bucket tracking paths once on disk. The stream high-water marks bound
    // pending writes; this avoids rescanning/hashing every tracking path once
    // for each of the 16 shards and avoids a global in-memory bucket array.
    for (const value of incomingPaths) {
      if (typeof value !== 'string') {
        if (!nonStringTrackingPaths.has(value)) {
          nonStringTrackingPaths.add(value);
          compatAdded++;
        }
        continue;
      }
      const shardIndex = compatShardIndex(value);
      const stream = incomingStreams[shardIndex];
      if (!stream.write(`${JSON.stringify(value)}\n`)) await once(stream, 'drain');
    }
    for (const stream of incomingStreams) stream.end();
    await Promise.all(incomingStreams.map((stream) => finished(stream)));

    // Validate and spool the existing store in the same read pass. This keeps
    // the staged union tied to the exact shard contents that passed strict
    // ownership/manifest validation, without a second raceable store read.
    store = await forEachCompatPathsStrict(rootDir, async (value) => {
      const normalized = normalizeExistingPath(value);
      const stream = existingStreams[compatShardIndex(normalized)];
      if (!stream.write(`${JSON.stringify(normalized)}\n`)) await once(stream, 'drain');
    }, {
      allowStaleManifest: !dryRun,
      repairExactCrossShardDuplicates: !dryRun,
    });
    for (const stream of existingStreams) stream.end();
    await Promise.all(existingStreams.map((stream) => finished(stream)));

    for (let shardIndex = 0; shardIndex < COMPAT_SHARD_COUNT; shardIndex++) {
      const paths = new Set();
      const existing = fs.createReadStream(existingFiles[shardIndex], { encoding: 'utf8' });
      const existingLines = createInterface({ input: existing, crlfDelay: Infinity });
      for await (const line of existingLines) paths.add(JSON.parse(line));

      const incoming = fs.createReadStream(incomingFiles[shardIndex], { encoding: 'utf8' });
      const incomingLines = createInterface({ input: incoming, crlfDelay: Infinity });
      for await (const line of incomingLines) {
        const value = JSON.parse(line);
        if (!paths.has(value)) {
          paths.add(value);
          compatAdded++;
        }
      }

      const slashPaths = [];
      let nonSlashPaths = 0;
      for (const value of paths) {
        if (keepPath && !keepPath(value)) continue;
        if (value.startsWith('/')) slashPaths.push(value);
        else nonSlashPaths++;
      }
      slashPaths.sort();
      const filtered = filterCompatPaths(slashPaths);
      filteredPaths += nonSlashPaths + filtered.dropped.length;
      totalPaths += filtered.paths.length;
      if (stageDir) {
        fs.writeFileSync(
          path.join(stageDir, shardFileName(shardIndex)),
          JSON.stringify({ paths: filtered.paths }, null, 2) + '\n',
        );
      }
    }
  } catch (err) {
    for (const stream of existingStreams) stream.destroy();
    for (const stream of incomingStreams) stream.destroy();
    await Promise.allSettled(existingStreams.map((stream) => finished(stream)));
    await Promise.allSettled(incomingStreams.map((stream) => finished(stream)));
    fs.rmSync(workDir, { recursive: true, force: true });
    throw err;
  }

  if (filteredPaths > 0) {
    console.warn(`[compat-paths-store] dropped ${filteredPaths} unsafe path(s) before persist`);
  }
  const temporaryBytes = fs.readdirSync(workDir)
    .reduce((total, name) => total + fs.statSync(path.join(workDir, name)).size, 0);

  let committed = false;
  return {
    previousTotalPaths: store.totalPaths,
    previousManifestTotalPaths: store.previousTotalPaths,
    totalPaths,
    compatAdded,
    filteredPaths,
    temporaryBytes,
    changed: store.changed,
    needsRepair: store.changed || store.duplicatesRemoved > 0,
    previousMetadata: store.meta,
    readPreparedShard(index) {
      return JSON.parse(fs.readFileSync(path.join(stageDir, shardFileName(index)), 'utf-8')).paths;
    },
    commit(committedLastUpdated = lastUpdated, source = store.meta.source, destination = rootDir) {
      if (dryRun || committed) return;
      const dir = path.resolve(destination, COMPAT_SHARD_DIR);
      fs.mkdirSync(dir, { recursive: true });
      for (let shardIndex = 0; shardIndex < COMPAT_SHARD_COUNT; shardIndex++) {
        const content = fs.readFileSync(path.join(stageDir, shardFileName(shardIndex)), 'utf-8');
        writeShardFileIfChanged(compatShardFile(shardIndex, destination), content);
      }
      writeFileAtomic(
        compatManifestFile(destination),
        JSON.stringify({
          ...store.meta,
          source,
          lastUpdated: committedLastUpdated,
          shardCount: COMPAT_SHARD_COUNT,
          totalPaths,
        }, null, 2) + '\n',
      );
      try {
        const legacy = path.resolve(destination, COMPAT_LEGACY_FILE);
        if (fs.existsSync(legacy)) fs.rmSync(legacy);
      } catch {
        /* best-effort, matching writeCompatPaths */
      }
      committed = true;
    },
    cleanup() {
      fs.rmSync(workDir, { recursive: true, force: true });
    },
  };
}

/**
 * Read the accumulator for a destructive rewrite. Unlike readCompatPaths(),
 * this fails closed if a shard or its manifest is missing, corrupt, or
 * inconsistent: a partial read must never be written back as the new set.
 * The merge-conflict resolver uses the separate
 * `readCompatPathsStrictAfterMerge()` entry point for its post-write invariant
 * check with an independently computed expected path count; shard
 * completeness, assignment, uniqueness, and that count remain mandatory.
 */
export function readCompatPathsStrict(rootDir = process.cwd()) {
  return readCompatPathsStrictInternal(rootDir);
}

/**
 * Validate all shards against the resolver's expected post-merge total. This
 * deliberately allows a stale manifest total for callers that validate before
 * refreshing metadata; it still
 * rejects missing/corrupt shards, duplicates, wrong assignments, invalid
 * manifest shape, and any mismatch with the resolver's independently
 * computed expected total. Callers outside
 * `resolve-404-compat-conflict.mjs` must use `readCompatPathsStrict()` instead.
 *
 * @param {string} rootDir
 * @param {number} expectedTotalPaths path count from the merged index stages
 * and all clean shards; never omit this safety check
 */
export function readCompatPathsStrictAfterMerge(rootDir = process.cwd(), expectedTotalPaths) {
  if (!Number.isSafeInteger(expectedTotalPaths) || expectedTotalPaths < 0) {
    throw new Error(
      '[compat-paths-store] resolver must provide a non-negative expected path count '
      + 'while recomputing the manifest',
    );
  }
  return readCompatPathsStrictInternal(rootDir, { expectedTotalPaths });
}

/**
 * Repair stale manifest metadata and exact duplicate shard copies after the
 * complete shard set has been validated. A stale count is a recoverable
 * merge-order artifact, and an exact duplicate is recoverable only when the
 * path's hash-canonical occurrence is present. Missing/corrupt data and a
 * path with no canonical shard remain hard failures.
 *
 * This is intentionally separate from readCompatPathsStrict(). Consumers that
 * are about to mine or append the accumulator may opt into this recovery;
 * strict readers keep rejecting stale manifests and cross-shard duplicates so
 * a caller cannot accidentally treat an unvalidated store as safe.
 */
function repairCompatManifestFromValidated(rootDir, validated) {
  const dir = path.resolve(rootDir, COMPAT_SHARD_DIR);
  let shardNames;
  try {
    shardNames = fs.readdirSync(dir).filter((name) => SHARD_FILE_RE.test(name)).sort();
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { changed: false, totalPaths: null, previousTotalPaths: null };
    }
    throw new Error(`[compat-paths-store] cannot list shards: ${err?.message ?? err}`);
  }

  // A non-empty directory with no canonical shards is not a safe repair target.
  // Let the strict validator produce the existing fail-closed error instead of
  // guessing whether a legacy or partial migration is intended.
  if (shardNames.length === 0) {
    throw new Error('[compat-paths-store] compatibility shard directory has no canonical shards; refusing manifest repair');
  }

  const manifestPath = compatManifestFile(rootDir);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch (err) {
    throw new Error(`[compat-paths-store] cannot read shard manifest: ${err?.message ?? err}`);
  }

  const { paths: _manifestPaths, ...manifestMeta } = manifest;
  const nextManifest = {
    ...manifestMeta,
    shardCount: COMPAT_SHARD_COUNT,
    totalPaths: validated.paths.length,
  };
  const nextContent = JSON.stringify(nextManifest, null, 2) + '\n';
  const currentContent = fs.readFileSync(manifestPath, 'utf-8');
  const changed = currentContent !== nextContent;
  if (changed) writeFileAtomic(manifestPath, nextContent);

  return {
    changed,
    totalPaths: validated.paths.length,
    previousTotalPaths: manifest.totalPaths,
  };
}

export function repairCompatManifest(rootDir = process.cwd()) {
  const validated = readCompatPathsStrictInternal(rootDir, {
    allowStaleManifest: true,
    repairExactCrossShardDuplicates: true,
  });
  repairExactDuplicateShards(rootDir, validated);
  return repairCompatManifestFromValidated(rootDir, validated);
}

/**
 * Strictly read the store and repair its derived manifest metadata plus exact
 * duplicate shard copies in the same validation pass. The returned `data` is
 * safe for a destructive writer; `changed` describes whether the manifest was
 * rewritten.
 */
export function readCompatPathsStrictWithManifestRepair(rootDir = process.cwd()) {
  const data = readCompatPathsStrictInternal(rootDir, {
    allowStaleManifest: true,
    repairExactCrossShardDuplicates: true,
  });
  repairExactDuplicateShards(rootDir, data);
  return {
    data,
    ...repairCompatManifestFromValidated(rootDir, data),
  };
}

function readCompatPathsStrictInternal(
  rootDir,
  {
    expectedTotalPaths = null,
    allowStaleManifest = false,
    repairExactCrossShardDuplicates = false,
  } = {},
) {
  const dir = path.resolve(rootDir, COMPAT_SHARD_DIR);
  let shardNames;
  try {
    shardNames = fs.readdirSync(dir).filter((name) => SHARD_FILE_RE.test(name)).sort();
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw new Error(`[compat-paths-store] cannot list shards: ${err?.message ?? err}`);
    }

    const legacyFile = path.resolve(rootDir, COMPAT_LEGACY_FILE);
    let legacy;
    try {
      legacy = JSON.parse(fs.readFileSync(legacyFile, 'utf-8'));
    } catch (legacyErr) {
      if (legacyErr?.code === 'ENOENT') {
        throw new Error(
          '[compat-paths-store] compatibility accumulator is missing; '
          + 'refusing to bootstrap a destructive rewrite from an empty checkout',
        );
      }
      throw new Error(`[compat-paths-store] cannot read legacy accumulator: ${legacyErr?.message ?? legacyErr}`);
    }
    if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy) || !Array.isArray(legacy.paths)
      || legacy.paths.some((p) => typeof p !== 'string')) {
      throw new Error('[compat-paths-store] invalid legacy accumulator; refusing destructive rewrite');
    }
    const { paths: legacyPaths, ...meta } = legacy;
    delete meta.shardCount;
    delete meta.totalPaths;
    const paths = [...new Set(legacyPaths)];
    if (expectedTotalPaths !== null && paths.length !== expectedTotalPaths) {
      throw new Error(
        `[compat-paths-store] legacy accumulator contains ${paths.length} paths, `
        + `but the resolver expected ${expectedTotalPaths}; refusing destructive rewrite`,
      );
    }
    return { ...meta, paths };
  }

  const expectedShardNames = Array.from({ length: COMPAT_SHARD_COUNT }, (_, i) => shardFileName(i));
  const shardNameSet = new Set(shardNames);
  const missingShards = expectedShardNames.filter((name) => !shardNameSet.has(name));
  if (shardNames.length !== COMPAT_SHARD_COUNT || missingShards.length > 0) {
    throw new Error(
      `[compat-paths-store] incomplete shard set (${shardNames.length}/${COMPAT_SHARD_COUNT}); `
      + `missing: ${missingShards.slice(0, 5).join(', ') || '(unexpected shard names)'}`,
    );
  }

  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(compatManifestFile(rootDir), 'utf-8'));
  } catch (err) {
    throw new Error(`[compat-paths-store] cannot read shard manifest: ${err?.message ?? err}`);
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)
    || meta.shardCount !== COMPAT_SHARD_COUNT
    || !Number.isSafeInteger(meta.totalPaths) || meta.totalPaths < 0) {
    throw new Error('[compat-paths-store] invalid shard manifest; refusing destructive rewrite');
  }

  const shardEntries = [];
  for (const name of shardNames) {
    const file = path.join(dir, name);
    const shardIndex = Number(name.slice('part-'.length, -'.json'.length));
    if (!Number.isSafeInteger(shardIndex) || shardIndex < 0 || shardIndex >= COMPAT_SHARD_COUNT) {
      throw new Error(`[compat-paths-store] invalid shard name ${name}; refusing destructive rewrite`);
    }
    let shard;
    try {
      shard = JSON.parse(fs.readFileSync(file, 'utf-8'));
    } catch (err) {
      throw new Error(`[compat-paths-store] cannot read ${name}: ${err?.message ?? err}`);
    }
    if (!shard || typeof shard !== 'object' || Array.isArray(shard) || !Array.isArray(shard.paths)
      || shard.paths.some((p) => typeof p !== 'string')) {
      throw new Error(`[compat-paths-store] invalid ${name}; refusing destructive rewrite`);
    }
    shardEntries.push({ name, shardIndex, paths: shard.paths });
  }

  const normalized = normalizeCompatShardEntries(shardEntries, {
    repairExactCrossShardDuplicates,
    errorPrefix: '[compat-paths-store]',
  });
  if (normalized.duplicatesRemoved > 0) {
    console.warn(
      `[compat-paths-store] dropped ${normalized.duplicatesRemoved} exact duplicate path(s) in shard(s) `
      + `${normalized.duplicateShards.join(', ')} (kept canonical occurrence; examples: `
      + `${JSON.stringify(normalized.duplicateExamples)})`,
    );
  }

  if (expectedTotalPaths !== null && normalized.paths.length !== expectedTotalPaths) {
    throw new Error(
      `[compat-paths-store] merged shards contain ${normalized.paths.length} paths, `
      + `but the resolver expected ${expectedTotalPaths}; refusing destructive rewrite`,
    );
  }

  if (expectedTotalPaths === null && !allowStaleManifest && normalized.paths.length !== meta.totalPaths) {
    throw new Error(
      `[compat-paths-store] manifest declares ${meta.totalPaths} paths, `
      + `but complete shards contain ${normalized.paths.length}; refusing destructive rewrite`,
    );
  }

  delete meta.paths;
  delete meta.shardCount;
  delete meta.totalPaths;
  const result = { ...meta, paths: normalized.paths };
  // Non-enumerable on purpose: `data` is handed back to writeCompatPaths(), whose
  // manifest meta is every enumerable key except `paths`.
  Object.defineProperty(result, 'duplicatesRemoved', {
    value: normalized.duplicatesRemoved,
    enumerable: false,
  });
  Object.defineProperty(result, 'duplicateShardRepairs', {
    value: normalized.shards.filter((entry) => entry.changed),
    enumerable: false,
  });
  return result;
}

/**
 * Validate and normalize shard entries while preserving the strict ownership
 * invariant. A cross-shard duplicate is recoverable only when one occurrence
 * is in the path's deterministic hash shard; a duplicate with no canonical
 * occurrence is still a routing failure and must not be guessed at.
 *
 * @param {{name: string, shardIndex: number, paths: string[]}[]} entries
 * @param {{repairExactCrossShardDuplicates?: boolean, errorPrefix?: string}} options
 */
export function normalizeCompatShardEntries(
  entries,
  { repairExactCrossShardDuplicates = false, errorPrefix = '[compat-paths-store]' } = {},
) {
  const occurrences = new Map();
  for (const entry of entries) {
    for (const p of entry.paths) {
      if (typeof p !== 'string') {
        throw new Error(
          `${errorPrefix} ${entry.name} contains a non-string path; refusing destructive rewrite`,
        );
      }
      const list = occurrences.get(p) || [];
      list.push({ name: entry.name, shardIndex: entry.shardIndex });
      occurrences.set(p, list);
    }
  }

  const seen = new Set();
  const paths = [];
  const shards = [];
  let duplicatesRemoved = 0;
  const duplicateShards = [];
  const duplicateExamples = [];
  const recordDuplicate = (name, p) => {
    duplicatesRemoved++;
    if (!duplicateShards.includes(name)) duplicateShards.push(name);
    if (duplicateExamples.length < 5) duplicateExamples.push(p);
  };

  for (const entry of entries) {
    const normalizedPaths = [];
    const keptInShard = new Set();
    for (const p of entry.paths) {
      const pathOccurrences = occurrences.get(p) || [];
      const occurrenceShardIndexes = new Set(pathOccurrences.map(({ shardIndex }) => shardIndex));
      const expectedShardIndex = compatShardIndex(p);
      const hasCanonicalOccurrence = occurrenceShardIndexes.has(expectedShardIndex);

      if (occurrenceShardIndexes.size > 1 && !repairExactCrossShardDuplicates) {
        throw new Error(
          `${errorPrefix} duplicate path ${p} across shards; refusing destructive rewrite`,
        );
      }
      if (!hasCanonicalOccurrence) {
        throw new Error(
          `${errorPrefix} ${entry.name} contains path assigned to shard ${expectedShardIndex}: ${p}; `
          + 'refusing destructive rewrite',
        );
      }
      if (entry.shardIndex !== expectedShardIndex) {
        recordDuplicate(entry.name, p);
        continue;
      }
      if (keptInShard.has(p)) {
        recordDuplicate(entry.name, p);
        continue;
      }
      keptInShard.add(p);
      normalizedPaths.push(p);
      if (!seen.has(p)) {
        seen.add(p);
        paths.push(p);
      }
    }
    shards.push({ ...entry, paths: normalizedPaths, changed: normalizedPaths.length !== entry.paths.length });
  }

  return { paths, shards, duplicatesRemoved, duplicateShards, duplicateExamples };
}

function repairExactDuplicateShards(rootDir, validated) {
  for (const entry of validated.duplicateShardRepairs || []) {
    const file = path.join(path.resolve(rootDir, COMPAT_SHARD_DIR), entry.name);
    writeShardFileIfChanged(file, JSON.stringify({ paths: entry.paths }, null, 2) + '\n');
  }
}

/**
 * Write the full logical accumulator across the shards + manifest.
 *
 * `data` is `{ ...meta, paths }`; `paths` is de-duped, distributed by
 * `compatShardIndex`, each shard sorted for a stable diff. Meta (everything
 * except `paths`) goes to the manifest. The legacy monolith is removed if
 * present (it cannot be pushed). Unsafe externally observed paths are rejected
 * here as the single data-ingress gate and reported before the write. Returns
 * both `filteredPaths` (the branch contract) and `rejectedPaths` (the main-side
 * alias) for callers that need the count.
 *
 * Only shards whose serialized content actually differs from what's on disk
 * are written (2026-08-30, issue #6384): with 146 commits/30d touching this
 * directory and most persists changing a handful of paths, unconditionally
 * rewriting all 16 shards every call inflated every commit's diff (and the
 * repo's git history weight) 16x beyond the real change. Comparing the
 * about-to-be-written bytes against the existing file before writing keeps
 * the shard set byte-identical run to run wherever nothing changed, with no
 * change to the logical read/write contract.
 */
export function writeCompatPaths(data, rootDir = process.cwd()) {
  const { paths: rawPaths, ...meta } = data || {};
  delete meta.shardCount;
  delete meta.totalPaths;
  delete meta.duplicatesRemoved;
  const filtered = filterCompatPaths(rawPaths);
  if (filtered.dropped.length > 0) {
    const byReason = filtered.dropped.reduce((counts, { reason }) => {
      counts[reason] = (counts[reason] || 0) + 1;
      return counts;
    }, {});
    console.warn(
      `[compat-paths-store] dropped ${filtered.dropped.length} unsafe path(s) before persist `
      + `(filesystem-limit=${byReason['filesystem-limit'] || 0}, attack-payload=${byReason['attack-payload'] || 0})`,
    );
  }
  const uniq = [...new Set(filtered.paths)];

  const buckets = Array.from({ length: COMPAT_SHARD_COUNT }, () => []);
  for (const p of uniq) buckets[compatShardIndex(p)].push(p);

  const dir = path.resolve(rootDir, COMPAT_SHARD_DIR);
  fs.mkdirSync(dir, { recursive: true });
  let shardsWritten = 0;
  for (let i = 0; i < COMPAT_SHARD_COUNT; i++) {
    buckets[i].sort();
    const content = JSON.stringify({ paths: buckets[i] }, null, 2) + '\n';
    const file = compatShardFile(i, rootDir);
    if (writeShardFileIfChanged(file, content)) shardsWritten++;
  }
  writeFileAtomic(
    compatManifestFile(rootDir),
    JSON.stringify({ ...meta, shardCount: COMPAT_SHARD_COUNT, totalPaths: uniq.length }, null, 2) + '\n',
  );

  // The monolith is unpushable (>100 MB) and now superseded — drop it.
  try {
    const legacy = path.resolve(rootDir, COMPAT_LEGACY_FILE);
    if (fs.existsSync(legacy)) fs.rmSync(legacy);
  } catch {
    /* best-effort */
  }

  return {
    totalPaths: uniq.length,
    shardCount: COMPAT_SHARD_COUNT,
    shardsWritten,
    filteredPaths: filtered.dropped.length,
    rejectedPaths: filtered.dropped.length,
  };
}
