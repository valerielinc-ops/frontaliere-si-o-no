#!/usr/bin/env node
/**
 * Lists the pages of the previous build that the first-seen ledger lacks.
 *
 * The hole. `data/url-first-seen/` is committed by the PUBLISH of a build, more
 * than an hour after that build ended, while the next build starts the minute it
 * ends. So every build reads a ledger without the pages the previous one added
 * (6 686 of them on 2026-12-29). A page that existed for one build only then
 * looks never published: when its jobs fall below the floor the family writes
 * neither the page nor the `noindex,follow` bridge, the live URL turns 404 and
 * the publisher fast gate refuses the build (publish 52554167315: four
 * «filialleiter wettingen» URLs, first published by the build before).
 *
 * The fix. Each build uploads the list of the pages it validated
 * (`sitemap-page-manifest-<locale>-<runId>`). The prep job reads the lists of
 * the latest green build and writes what the ledger lacks to
 * `data/url-first-seen-previous-build.json`, which travels to the locale legs
 * with the rest of `data/` and which only the build filter reads
 * (`build-plugins/shared/trafficEvidenceFilter.ts`). The ledger itself keeps its
 * single writer, the publish.
 *
 * The Italian list is not there yet when the next build starts (the publish
 * binds it), so the three others are read. The readers that decide whether a
 * page may vanish ask for the whole language group, and one language is enough.
 *
 * A listed page whose build was never published costs at most one more bridge in
 * this build. Missing the lists is not an error either: the build goes on with
 * the ledger alone, as it always did, and says so.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  URL_FIRST_SEEN_SHARD_IDS,
  normalizeFirstSeenPath,
  urlFirstSeenShardFileName,
  urlFirstSeenShardId,
  urlFirstSeenStorePaths,
} from '../lib/url-first-seen-store.mjs';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { createdSinceFilter, newestFirst } from './lib/run-listing-window.mjs';

export const PREVIOUS_BUILD_LOCALES = Object.freeze(['en', 'de', 'fr']);
const SITE_ORIGIN = 'https://frontaliereticino.ch';
/** Page manifests are kept 8 days (deploy.yml): an older run has none to read. */
const RUN_WINDOW_DAYS = 7;
/**
 * Every run of the window, not the newest few: the queue checks (`schedule`) are
 * green too, and enough of them would push the last real build off a short list.
 * `gh` pages up to this limit, the most GitHub returns for a dated query.
 */
const RUN_LIMIT = 1000;
/** One `gh` call: a stalled one must not hold the prep job. */
const GH_TIMEOUT_MS = 180_000;

export const pageManifestArtifactName = (locale, runId) => `sitemap-page-manifest-${locale}-${runId}`;

/**
 * The latest green build before this one. `schedule` runs of deploy.yml only
 * look at the queue: they are green and have no pages.
 *
 * @param {{ databaseId: number|string, event: string, conclusion: string, createdAt: string }[]} runs
 * @param {string|number|undefined} currentRunId
 */
export function selectPreviousBuild(runs, currentRunId) {
  return newestFirst(runs).find((run) => run.conclusion === 'success'
    && run.event !== 'schedule'
    && String(run.databaseId) !== String(currentRunId ?? '')) ?? null;
}

/** Ledger keys of the pages listed by one manifest. */
export function manifestPagePaths(manifest) {
  if (!Array.isArray(manifest?.entries)) throw new Error('page manifest has no entries');
  const paths = new Set();
  for (const entry of manifest.entries) {
    const url = String(entry?.url ?? '');
    if (!url.startsWith(`${SITE_ORIGIN}/`)) continue;
    const key = normalizeFirstSeenPath(url);
    if (key) paths.add(key);
  }
  return paths;
}

/**
 * The `paths` no shard of the ledger has, sorted. One shard in memory at a time.
 *
 * @param {string} dir shard directory
 * @param {Iterable<string>} paths ledger keys
 * @returns {string[]}
 */
export function pathsMissingFromLedger(dir, paths) {
  const byShard = new Map(URL_FIRST_SEEN_SHARD_IDS.map((id) => [id, []]));
  for (const key of paths) byShard.get(urlFirstSeenShardId(key)).push(key);
  const missing = [];
  for (const [id, keys] of byShard) {
    if (keys.length === 0) continue;
    const shard = JSON.parse(fs.readFileSync(path.join(dir, urlFirstSeenShardFileName(id)), 'utf8'));
    for (const key of keys) if (!Object.hasOwn(shard, key)) missing.push(key);
  }
  return missing.sort();
}

function gh(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: GH_TIMEOUT_MS });
  if (result.status !== 0) {
    throw new Error(`gh ${args.slice(0, 2).join(' ')}: ${String(result.stderr || result.error?.message || '').trim().split('\n')[0]}`);
  }
  return result.stdout;
}

function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error('GITHUB_REPOSITORY is required');
  const { dir, previousBuildFile } = urlFirstSeenStorePaths();
  const runs = JSON.parse(gh([
    'run', 'list', '--repo', repo, '--workflow', 'deploy.yml', '--branch', 'main', '--created', createdSinceFilter(RUN_WINDOW_DAYS),
    '--status', 'success', '--limit', String(RUN_LIMIT), '--json', 'databaseId,event,conclusion,createdAt,headSha',
  ]));
  const previous = selectPreviousBuild(runs, process.env.GITHUB_RUN_ID);
  if (!previous) throw new Error(`no green build in the last ${RUN_WINDOW_DAYS} days`);
  const tmp = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'previous-build-pages-'));
  try {
    const paths = new Set();
    for (const locale of PREVIOUS_BUILD_LOCALES) {
      const localeDir = path.join(tmp, locale);
      gh(['run', 'download', String(previous.databaseId), '--repo', repo, '--name', pageManifestArtifactName(locale, previous.databaseId), '--dir', localeDir]);
      const manifest = JSON.parse(fs.readFileSync(path.join(localeDir, `sitemap-page-manifest-${locale}.json`), 'utf8'));
      for (const key of manifestPagePaths(manifest)) paths.add(key);
    }
    const missing = pathsMissingFromLedger(dir, paths);
    const today = new Date().toISOString().slice(0, 10);
    // No file when nothing is missing: the dataset assembly hashes it in its cache key.
    if (missing.length) fs.writeFileSync(previousBuildFile, `${JSON.stringify(Object.fromEntries(missing.map((key) => [key, today])))}\n`);
    console.log(`[previous-build-pages] build ${previous.databaseId} (${String(previous.headSha).slice(0, 10)}): ${paths.size} pages, ${missing.length} not in the ledger yet`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    main();
  } catch (error) {
    // Fail open: the build reads the ledger of `main` alone, and the publisher
    // fast gate still stops a page that would vanish.
    console.log(`::warning title=First-seen ledger::pages of the previous build not listed: ${error.message}`);
  }
}
