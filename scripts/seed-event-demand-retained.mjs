#!/usr/bin/env node
/**
 * One-off seed of data/event-demand-retained.json (owner decision 2026-12-15):
 * the union of
 *   (1) every event-detail path with >= 1 impression in ANY committed version of
 *       data/evidence-index.json from --since (default 2026-11-25) onwards, read with
 *       `git log --format=... -- <file>` + `git show <sha>:<file>` (no -p / -S);
 *   (2) every event-detail URL of the live upcoming-event sitemap family, given as one or more
 *       `--sitemap-file` documents (the current live file, plus the pre-deploy snapshot
 *       listing when the live file already lost the events this seed exists for).
 * Each path carries the day of the newest input that contained it.
 *
 *   node scripts/seed-event-demand-retained.mjs --out data/event-demand-retained.json
 *     --sitemap-file live.xml [--sitemap-file pre-deploy.xml] [--today YYYY-MM-DD] [--since YYYY-MM-DD]
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  EVENT_DEMAND_RETAINED_FILE,
  EVENT_DEMAND_RETAINED_MAX_PAST_DAYS,
  eventDetailSlugDate,
  normalizeEventPath,
  sitemapLocs,
  writeEventDemandRetained,
} from './lib/event-demand-retained.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';

const DAY_MS = 86_400_000;
const EVIDENCE_FILE = 'data/evidence-index.json';
const dayNumber = (day) => Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS);

function parseArgs(argv) {
  const args = { 'sitemap-file': [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const value = argv[++i];
    if (key === 'sitemap-file') args[key].push(value); else args[key] = value;
  }
  return args;
}

/** Every committed version of the evidence index since `since`: `[{ sha, day, pages }]`, newest first. */
function gitEvidenceVersions(since) {
  const log = execFileSync('git', ['log', '--format=%H %cs', `--since=${since}`, '--', EVIDENCE_FILE], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .trim().split('\n').filter(Boolean).map((line) => line.split(' '));
  return log.map(([sha, day]) => ({
    sha,
    day,
    pages: JSON.parse(execFileSync('git', ['show', `${sha}:${EVIDENCE_FILE}`], { encoding: 'utf8', maxBuffer: 1 << 30 }))?.gsc?.pages ?? {},
  }));
}

/**
 * Builds and writes the seed. Refuses (throws, BEFORE touching the output) when
 * no readable live sitemap is given: a seed made only of impression history would
 * silently drop the URLs that are in the sitemap alone. The write is atomic.
 */
export function runSeed(argv, { readVersions = gitEvidenceVersions, beforeReplace = null, log = console.log } = {}) {
  const args = parseArgs(argv);
  const today = args.today ?? new Date().toISOString().slice(0, 10);
  const since = args.since ?? '2026-11-25';
  const out = args.out ?? EVENT_DEMAND_RETAINED_FILE;
  if (args['sitemap-file'].length === 0) {
    throw new Error('at least one --sitemap-file (one per live upcoming-event sitemap) is required; the output was not touched');
  }
  const sitemaps = args['sitemap-file'].map((file) => {
    let xml;
    try { xml = fs.readFileSync(file, 'utf8'); } catch (error) { throw new Error(`cannot read --sitemap-file ${file} (${error.message}); the output was not touched`); }
    const paths = sitemapLocs(xml).map(normalizeEventPath).filter((path) => eventDetailSlugDate(path));
    if (paths.length === 0) throw new Error(`--sitemap-file ${file} lists no event detail URL; the output was not touched`);
    return { file, paths };
  });

  const entries = {};
  const bump = (path, day) => { if (!(path in entries) || entries[path] < day) entries[path] = day; };
  const versions = readVersions(since);
  const report = { versions: versions.length, since, perVersion: [] };
  for (const { sha, day, pages } of versions) {
    let n = 0;
    for (const [page, impressions] of Object.entries(pages)) {
      if (!(Number(impressions) >= 1)) continue;
      const path = normalizeEventPath(page);
      const slugDate = eventDetailSlugDate(path);
      if (!slugDate || dayNumber(day) - dayNumber(slugDate) > EVENT_DEMAND_RETAINED_MAX_PAST_DAYS) continue;
      bump(path, day);
      n += 1;
    }
    report.perVersion.push(`${String(sha).slice(0, 10)} ${day} ${n}`);
  }
  report.evidenceUnion = Object.keys(entries).length;
  report.sitemapFiles = [];
  for (const { file, paths } of sitemaps) {
    for (const path of paths) bump(path, today);
    report.sitemapFiles.push(`${file} ${paths.length}`);
  }
  report.total = Object.keys(entries).length;
  writeEventDemandRetained(out, entries, { beforeReplace });
  log(JSON.stringify(report, null, 2));
  return report;
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    runSeed(process.argv.slice(2));
  } catch (error) {
    console.error(`[seed-event-demand-retained] ${error.message}`);
    process.exit(2);
  }
}
