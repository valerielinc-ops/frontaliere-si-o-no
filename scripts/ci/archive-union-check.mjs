#!/usr/bin/env node
import fs from 'node:fs';

import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';

/**
 * Acceptance check of the archive lane: the pages a short build wrote, with the
 * ones it left to their published copy, must be the site a complete build of
 * the same data writes. Same paths and same bytes; only a kept page may differ,
 * and only when the ledger comes from earlier data: it lists other open jobs.
 *
 * node scripts/ci/archive-union-check.mjs --complete=<manifest> --short=<manifest> \
 *   --published=<manifest of the build that wrote the ledger> --list=<retained list> [--same-data]
 *
 * One file differs by design: the sample of archive pages the publisher looks
 * for (assets/expired-archive-evidence-<locale>.json) is taken from the pages
 * the build itself wrote.
 *
 * Manifests are the ones of dist-hash-manifest.mjs, `<sha256>  <path>` per line.
 */
const OWN_SAMPLE = /^assets\/expired-archive-evidence-(?:it|en|de|fr)\.json$/;

const PROBLEMS = {
  missing: 'in the complete build, neither written nor kept',
  extra: 'written by the short build only',
  different: 'written by both with other bytes',
  both: 'kept and written too',
  unpublished: 'kept, but the build of the ledger never wrote it',
  lingering: 'kept, but the complete build has no such page',
  stale: 'kept with other bytes although the data are the same',
};

export function checkArchiveUnion({ complete, short, published, retained, sameData = false }) {
  const problems = Object.fromEntries(Object.keys(PROBLEMS).map((name) => [name, []]));
  const counts = { complete: complete.size, short: short.size, kept: retained.size, keptWithOtherText: 0, ownSample: 0 };
  for (const [file, digest] of complete) {
    if (short.has(file)) {
      if (short.get(file) === digest) continue;
      if (OWN_SAMPLE.test(file)) counts.ownSample++;
      else problems.different.push(file);
    } else if (!retained.has(file)) problems.missing.push(file);
  }
  for (const file of short.keys()) if (!complete.has(file)) problems.extra.push(file);
  for (const file of retained) {
    if (short.has(file)) problems.both.push(file);
    if (!published.has(file)) problems.unpublished.push(file);
    if (!complete.has(file)) problems.lingering.push(file);
    else if (published.has(file) && published.get(file) !== complete.get(file)) {
      counts.keptWithOtherText++;
      if (sameData) problems.stale.push(file);
    }
  }
  return { counts, problems, ok: Object.values(problems).every((files) => files.length === 0) };
}

export function readHashManifest(file) {
  const files = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    const at = line.indexOf('  ');
    if (at !== 64) throw new Error(`${file}: not a hash manifest line: ${line.slice(0, 100)}`);
    files.set(line.slice(at + 2), line.slice(0, at));
  }
  if (files.size === 0) throw new Error(`${file}: empty`);
  return files;
}

function main() {
  const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
    const [, key, value = ''] = /^--([a-z-]+)(?:=(.+))?$/.exec(arg) ?? [];
    return [key, value];
  }));
  if (!args.complete || !args.short || !args.published || !args.list) throw new Error('--complete, --short, --published and --list are required');
  const rows = fs.readFileSync(args.list, 'utf8').split('\n');
  if (!rows.some((row) => row.startsWith('{"type":"footer"'))) throw new Error(`${args.list}: incomplete list`);
  const { counts, problems, ok } = checkArchiveUnion({
    complete: readHashManifest(args.complete),
    short: readHashManifest(args.short),
    published: readHashManifest(args.published),
    retained: new Set(rows.filter((row) => row.startsWith('R\t')).map((row) => row.slice(2))),
    sameData: args['same-data'] !== undefined,
  });
  console.log(`[archive-union] ${ok ? 'EQUAL' : 'DIFFERENT'} ${Object.entries(counts).map(([name, count]) => `${name}=${count}`).join(' ')} ${Object.entries(problems).map(([name, files]) => `${name}=${files.length}`).join(' ')}`);
  for (const [name, files] of Object.entries(problems)) {
    if (files.length > 0) console.log(`::error::[archive-union] ${files.length} ${PROBLEMS[name]}, first ${Math.min(20, files.length)}: ${files.slice(0, 20).join(' ')}`);
  }
  if (!ok) process.exitCode = 1;
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`::error::[archive-union] ${error?.message || error}`);
    process.exitCode = 1;
  }
}
