#!/usr/bin/env node
/**
 * In-place rebase resolver for `data/locale-slug-route-owners.json`.
 *
 * Same contract as `resolve-winners-conflict.mjs` (it runs INSIDE the rebase
 * that `git-push-with-retry.sh` performs when another deploy committed first),
 * with one difference that matters: the file is the memory of who holds each
 * translated route, so where both sides have a route the owner already on main
 * wins and never flips. Keys present on one side only are kept; where the sides
 * differ the value that delays pruning wins (see mergeRouteOwners).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { gitShowStage } from './git-show-stage.mjs';
import { ROUTE_OWNERS_FILE, mergeRouteOwners, mergeUpdatedAt, parseRouteOwners, serializeRouteOwners } from './locale-slug-route-claims.mjs';

const TARGET = ROUTE_OWNERS_FILE;
// Resolved by its own resolver, chained before this one.
const SIBLING_TARGET = 'data/previous-slug-winners.json';

const conflicted = execFileSync('git', ['diff', '--name-only', '--diff-filter=U'], { encoding: 'utf-8' })
  .split('\n')
  .map((s) => s.trim())
  .filter(Boolean);

if (!conflicted.includes(TARGET)) {
  process.stdout.write(`[resolve-route-owners] no conflict on ${TARGET}\n`);
  process.exit(0);
}

const unexpected = conflicted.filter((f) => f !== TARGET && f !== SIBLING_TARGET);
if (unexpected.length > 0) {
  process.stderr.write(`[resolve-route-owners] unexpected conflicted files: ${unexpected.join(', ')}\n`);
  process.exit(1);
}

function readStage(label, stage) {
  const parsed = parseRouteOwners(gitShowStage(stage, TARGET));
  if (parsed.status !== 'ok') {
    throw new Error(`[resolve-route-owners] ${label} version is unusable: ${parsed.reason}`);
  }
  return parsed;
}

// During rebase stage 2 = upstream (main), stage 3 = the commit being replayed.
const upstreamFile = readStage('upstream', 2);
const localFile = readStage('local', 3);
const upstream = upstreamFile.owners;
const local = localFile.owners;
const merged = mergeRouteOwners(upstream, local);
const updatedAt = mergeUpdatedAt(upstreamFile.updatedAt, localFile.updatedAt);

fs.writeFileSync(path.resolve(process.cwd(), TARGET), serializeRouteOwners(merged, updatedAt), 'utf-8');
process.stdout.write(
  `[resolve-route-owners] merged ${Object.keys(upstream).length} upstream + ${Object.keys(local).length} local -> ${Object.keys(merged).length} routes\n`,
);
execFileSync('git', ['add', TARGET]);
