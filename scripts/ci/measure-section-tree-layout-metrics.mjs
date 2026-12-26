#!/usr/bin/env node
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread } from 'node:worker_threads';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { DIR_WALK_BATCH, dirBatches, startDirWorkers, warnPlainWalk } from '../lib/parallel-dir-walk.mjs';
import { loadRetainedList } from './shard-retained.mjs';

export const DEFAULT_SECTION_TREE_LIMIT_BYTES = 52_428_800;
const LOCALES = Object.freeze(['it', 'en', 'de', 'fr']);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SECTION_SLUGS_PATH = path.join(REPO_ROOT, 'scripts/lib/section-shard-slugs.json');

function checkedTreeLimit(value) {
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw new Error('SHARD_REMOTE_TREE_LIMIT_BYTES must be a positive safe integer');
  }
  return limit;
}

function treeEntryBytes(name, isDirectory) {
  // Git stores all non-directory modes as six octal characters (100644,
  // 100755, or 120000), and directories as five (40000). Object IDs are
  // always 20 raw bytes in this repository's SHA-1 object format.
  return (isDirectory ? 5 : 6) + 1 + Buffer.byteLength(name, 'utf8') + 1 + 20;
}

// Synchronous on purpose: nothing else runs in this process, and one async
// `opendir` iteration per directory costs more than reading the directory. The
// parallel walk below runs this same function in worker threads. On
// a locale of ~2M one-page directories it took 525-679 s (run 51454681554)
// while the audit doing this same synchronous walk took 226-330 s.
function measureDirectory(directory) {
  let bytes = 0;
  let largest = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const child = measureDirectory(path.join(directory, entry.name));
      if (child.bytes > 0) {
        bytes += treeEntryBytes(entry.name, true);
        largest = Math.max(largest, child.largest);
      }
      continue;
    }
    bytes += fileEntryBytes(directory, entry);
  }
  largest = Math.max(largest, bytes);
  return { bytes, largest };
}

function fileEntryBytes(directory, entry) {
  if (!entry.isFile() && !entry.isSymbolicLink()) {
    throw new Error(`unsupported filesystem entry in section tree: ${path.join(directory, entry.name)}`);
  }
  return treeEntryBytes(entry.name, false);
}

/** What the subdirectories `names` add to their parent tree, and the largest tree under them. */
export function measureSubdirectories(parent, names) {
  let bytes = 0;
  let largest = 0;
  for (const name of names) {
    const child = measureDirectory(path.join(parent, name));
    if (child.bytes === 0) continue;
    bytes += treeEntryBytes(name, true);
    largest = Math.max(largest, child.largest);
  }
  return { bytes, largest };
}

/**
 * Same result as `measureDirectory`: both sums and maxima do not depend on the
 * order. Only a directory with many subdirectories (a section root) is worth
 * splitting; the others are walked by whoever reads them.
 */
async function measureDirectoryWith(dirWorkers, directory) {
  let bytes = 0;
  let largest = 0;
  const subdirectories = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) subdirectories.push(entry.name);
    else bytes += fileEntryBytes(directory, entry);
  }
  const parts = subdirectories.length < DIR_WALK_BATCH
    ? [measureSubdirectories(directory, subdirectories)]
    : await Promise.all(Array.from(dirBatches(subdirectories), (names) => dirWorkers.run(directory, names)));
  for (const part of parts) {
    bytes += part.bytes;
    largest = Math.max(largest, part.largest);
  }
  return { bytes, largest: Math.max(largest, bytes) };
}

async function measureSectionTree(root, dirWorkers) {
  if (dirWorkers) {
    try {
      return await measureDirectoryWith(dirWorkers, root);
    } catch (error) {
      // Whatever went wrong, a worker or the tree, the plain walk below decides.
      if (error?.code !== 'ENOENT') warnPlainWalk('section-tree-metrics', error);
    }
  }
  try {
    return measureDirectory(root);
  } catch (error) {
    if (error?.code === 'ENOENT') return { bytes: 0, largest: 0 };
    throw error;
  }
}

/**
 * `kept`: `<page>/index.html` of the pages the build left to their published
 * copy (shard-retained.mjs). The push finds those directories in the shard, so
 * they fill the section root here too.
 */
export async function measureLargestSectionGitTreeBytes(root, dirWorkers = null, kept = []) {
  const { bytes, largest } = await measureSectionTree(root, dirWorkers);
  let whole = bytes;
  for (const name of new Set(Array.from(kept, (file) => file.split('/', 1)[0]))) {
    if (!existsSync(path.join(root, name))) whole += treeEntryBytes(name, true);
  }
  return Math.max(largest, whole);
}

export async function measureSectionTreeLayoutMetrics({
  dist,
  locale,
  sourceRunId,
  sourceRunAttempt = 1,
  sourceSha,
  treeLimitBytes = process.env.SHARD_REMOTE_TREE_LIMIT_BYTES || DEFAULT_SECTION_TREE_LIMIT_BYTES,
  slugs,
  retainedFile = '',
} = {}) {
  if (!LOCALES.includes(locale)) throw new Error(`unsupported locale: ${locale}`);
  if (typeof sourceRunId !== 'string' || !/^\d+$/u.test(sourceRunId)) throw new Error('sourceRunId must be a decimal run id');
  if (!Number.isSafeInteger(Number(sourceRunAttempt)) || Number(sourceRunAttempt) < 1) throw new Error('sourceRunAttempt must be a positive safe integer');
  if (typeof sourceSha !== 'string' || !/^[a-f0-9]{40}$/iu.test(sourceSha)) throw new Error('sourceSha must be a 40-character Git SHA');
  if (typeof dist !== 'string' || dist.length === 0) throw new Error('dist is required');
  const limit = checkedTreeLimit(treeLimitBytes);
  const sectionSlugs = slugs ?? JSON.parse(await readFile(SECTION_SLUGS_PATH, 'utf8'));
  const sections = {};
  const retained = retainedFile ? [...loadRetainedList(retainedFile, { locale, scope: '' }).R] : [];
  const dirWorkers = startDirWorkers(import.meta.url, 'measureSubdirectories');
  try {
    for (const [section, localeSlugs] of Object.entries(sectionSlugs)) {
      if (section.startsWith('_')) continue;
      const slug = localeSlugs?.[locale];
      if (typeof slug !== 'string' || slug.length === 0) throw new Error(`missing section slug for ${section}/${locale}`);
      const sub = locale === 'it' ? slug : path.join(locale, slug);
      const kept = retained.filter((file) => file.startsWith(`${sub}/`)).map((file) => file.slice(sub.length + 1));
      const bytes = await measureLargestSectionGitTreeBytes(path.join(dist, sub), dirWorkers, kept);
      sections[section] = { bytes, pct: (bytes * 100) / limit };
    }
  } finally {
    await dirWorkers.close();
  }
  return {
    version: 1,
    locale,
    sourceRunId,
    sourceRunAttempt: Number(sourceRunAttempt),
    sourceSha,
    treeLimitBytes: limit,
    sections,
  };
}

function flag(args, name) {
  const index = args.indexOf(name);
  if (index === -1 || !args[index + 1]) throw new Error(`${name} is required`);
  return args[index + 1];
}

/** Whether the build in `dist` says it left pages to their published copy. */
async function leftPagesOnline(dist, locale) {
  try {
    return JSON.parse(await readFile(path.join(dist, 'assets', `expired-archive-evidence-${locale}.json`), 'utf8')).partial === true;
  } catch {
    return false;
  }
}

async function main(args = process.argv.slice(2)) {
  // Only a build that left pages to their published copy writes this list.
  const retained = args.includes('--retained') ? flag(args, '--retained') : '';
  const dist = flag(args, '--dist');
  const locale = flag(args, '--locale');
  if (!existsSync(retained) && await leftPagesOnline(dist, locale)) {
    console.error(`::warning::${locale}: this build left pages to their published copy but their list ${retained || '(--retained)'} is missing: the section trees measured here are smaller than those published`);
  }
  const metrics = await measureSectionTreeLayoutMetrics({
    retainedFile: existsSync(retained) ? retained : '',
    dist,
    locale,
    sourceRunId: flag(args, '--source-run-id'),
    sourceRunAttempt: Number(flag(args, '--source-run-attempt')),
    sourceSha: flag(args, '--source-sha'),
    treeLimitBytes: flag(args, '--tree-limit'),
  });
  const out = flag(args, '--out');
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(metrics)}\n`);
  process.stdout.write(`measured ${Object.keys(metrics.sections).length} section trees for ${metrics.locale}\n`);
}

// A walk worker imports this module with the same argv.
if (isMainThread && isInvokedDirectly(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
