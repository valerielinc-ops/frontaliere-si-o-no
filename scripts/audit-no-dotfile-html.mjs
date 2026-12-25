#!/usr/bin/env node
/**
 * audit-no-dotfile-html.mjs
 *
 * 0-tolerance gate: fails if any HTML file emitted under `dist/` has a
 * basename that starts with `.` (e.g. `dist/articoli-frontaliere/<slug>/.html`).
 *
 * Why exists: incident 2026-05-28 — `ogPagesPlugin` concatenated `+ '.html'`
 * onto a canonicalPath that already ended in `/`, producing a dotfile
 * `<slug>/.html` instead of the intended flat sibling `<slug>.html`. The
 * post-walk coordinator then rewrote it into a redirect bridge. GitHub
 * Pages served that dotfile for the trailing-slash URL with
 * `content-type=application/octet-stream`, masking the real
 * `<slug>/index.html` (full article) and reducing the served body to a
 * 1.7 KB infinite-redirect stub. ~2 540 articles affected; AdSense RPM
 * collapsed from 3.04 to 1.74 CHF in a single day because the stubs
 * carry no SPA bundle and no AdSense tags.
 *
 * Wired into `post-deploy-validate-dist.yml` as a strict gate (count must
 * stay at zero — there is no legitimate use case for a `dist/**\/.html`
 * dotfile).
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { isMainThread } from "node:worker_threads";
import { isInvokedDirectly } from "./lib/is-invoked-directly.mjs";
import { DIR_WALK_BATCH, dirBatches, startDirWorkers, warnPlainWalk } from "./lib/parallel-dir-walk.mjs";

// Skip static-asset directories that may legitimately ship dotfiles
// (none currently, but matches the post-walk coordinator convention).
const SKIP_DIRS = new Set(["assets", "data", "images"]);

/** One directory: its dotfile pages go to `offenders`, its subdirectories are returned. */
function readDirectory(dir, offenders) {
  const subdirectories = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) subdirectories.push(entry.name);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".html") || !entry.name.startsWith(".")) continue;
    const file = path.join(dir, entry.name);
    offenders.push({ file, size: fs.statSync(file).size });
  }
  return subdirectories;
}

/** Dotfile pages under the subdirectories `names` of `parent`. */
export function findDotfilePages(parent, names) {
  const offenders = [];
  const walk = (dir) => {
    for (const name of readDirectory(dir, offenders)) walk(path.join(dir, name));
  };
  for (const name of names) walk(path.join(parent, name));
  return offenders;
}

/**
 * Same walk, with the subdirectories of a section root (hundreds of thousands)
 * split among worker threads. Any failure falls back to the plain walk.
 */
export async function findDotfilePagesInDist(distDir) {
  const dirWorkers = startDirWorkers(import.meta.url, "findDotfilePages");
  try {
    const walk = async (dir) => {
      const offenders = [];
      const names = readDirectory(dir, offenders);
      const parts = [];
      if (names.length < DIR_WALK_BATCH) for (const name of names) parts.push(await walk(path.join(dir, name)));
      else parts.push(...await Promise.all(Array.from(dirBatches(names), (batch) => dirWorkers.run(dir, batch))));
      return offenders.concat(...parts);
    };
    return await walk(distDir);
  } catch (error) {
    warnPlainWalk("audit-no-dotfile-html", error);
    return findDotfilePages(path.dirname(distDir), [path.basename(distDir)]);
  } finally {
    await dirWorkers.close();
  }
}

async function main() {
  const distDir = path.resolve(process.cwd(), "dist");
  if (!fs.existsSync(distDir)) {
    console.error("[audit-no-dotfile-html] dist/ not found — nothing to audit");
    return 0;
  }

  const offenders = (await findDotfilePagesInDist(distDir))
    .map(({ file, size }) => ({ rel: path.relative(distDir, file), size }));

  if (offenders.length === 0) {
    console.log("\x1b[32m[audit-no-dotfile-html]\x1b[0m PASS — no dotfile .html under dist/");
    return 0;
  }

  console.error(
    `\x1b[31m[audit-no-dotfile-html]\x1b[0m FAIL — ${offenders.length} dotfile .html files under dist/`,
  );
  const sample = offenders.slice(0, 20);
  for (const o of sample) {
    console.error(`  - dist/${o.rel} (${o.size} bytes)`);
  }
  if (offenders.length > sample.length) {
    console.error(`  … ${offenders.length - sample.length} more`);
  }
  console.error(
    "Hint: a build plugin likely concatenated `+ '.html'` onto a path ending in `/`. " +
      "Strip the trailing slash before the concat (see ogPagesPlugin.ts:1049 fix).",
  );
  return 1;
}

// A walk worker imports this module with the same argv.
if (isMainThread && isInvokedDirectly(import.meta.url)) process.exitCode = await main();
