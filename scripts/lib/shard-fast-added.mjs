#!/usr/bin/env node
/**
 * Job pages the fast lane added to a section shard since the last builds.
 *
 * A full publication mirrors the shard to its build, and a build reads its data
 * hours before it is published. A page the fast lane added in between is in no
 * build yet: without this list the publication deleted it, while the job lists
 * kept linking it and the fast lane counted it as published (2026-12-27, ads
 * answering 404 from the Ticino list).
 *
 * The fast overlay lists every page it adds in `.shard-fast-added`, one
 * `<unix seconds>\t<path relative to the shard scope>` per line. A full
 * publication keeps the listed pages its build did not render, until they are
 * older than the window below.
 */
import fs from 'node:fs';
import path from 'node:path';

import { isInvokedDirectly } from './is-invoked-directly.mjs';

export const SHARD_FAST_ADDED_FILE = '.shard-fast-added';
/**
 * Longer than the oldest data a publication can carry: a build keeps the commit
 * of its creation while it waits in the queue, then builds and publishes.
 */
export const FAST_ADDED_WINDOW_SECONDS = 24 * 3600;

/** Path → time it was added. Malformed lines are ignored. */
export function parseFastAdded(text) {
  const entries = new Map();
  for (const line of String(text ?? '').split('\n')) {
    const match = /^(\d+)\t(.+)$/.exec(line);
    if (match) entries.set(match[2], Number(match[1]));
  }
  return entries;
}

function format(entries) {
  return [...entries]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([file, time]) => `${time}\t${file}\n`)
    .join('');
}

function recent(entries, now) {
  return new Map([...entries].filter(([, time]) => now - time < FAST_ADDED_WINDOW_SECONDS));
}

/** The list after one fast run that added `added`. */
export function recordFastAdded(previous, added, now) {
  const entries = recent(parseFastAdded(previous), now);
  for (const file of added) entries.set(file, now);
  return format(entries);
}

/**
 * What a full publication does with the list: `keep` are the pages its payload
 * lacks and must not delete, `ledger` is the list to publish. A page the build
 * rendered belongs to the build and leaves the list.
 */
export function planFastAdded(previous, payload, now) {
  const entries = recent(parseFastAdded(previous), now);
  for (const file of payload) entries.delete(file);
  return { keep: [...entries.keys()].sort(), ledger: format(entries) };
}

function readNulList(file) {
  return fs.readFileSync(file, 'utf8').split('\0').filter(Boolean);
}

function main(argv) {
  const args = Object.fromEntries(argv.map((arg) => arg.replace(/^--/, '').split('=', 2)));
  for (const name of ['ledger', 'payload', 'kept', 'out']) {
    if (!args[name]) throw new Error(`--${name} is required`);
  }
  const { keep, ledger } = planFastAdded(
    fs.readFileSync(args.ledger, 'utf8'),
    readNulList(args.payload),
    Math.floor(Date.now() / 1000),
  );
  const kept = [...new Set([...readNulList(args.kept), ...keep])];
  fs.writeFileSync(path.join(args.out, 'kept-with-fast.txt'), kept.map((file) => `${file}\0`).join(''));
  fs.writeFileSync(path.join(args.out, 'fast-added.txt'), ledger);
  console.log(`[shard-fast-added] kept ${keep.length} page(s) the fast lane added after this build read its data`);
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`[shard-fast-added] ${error?.message || error}`);
    process.exitCode = 1;
  }
}
