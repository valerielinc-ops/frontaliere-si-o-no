#!/usr/bin/env node
/**
 * One-off seed of data/event-demand-retained.json (owner decision 2026-12-15):
 * the union of
 *   (1) every event-detail path with >= 1 impression in ANY committed version of
 *       data/evidence-index.json from --since (default 2026-11-25) onwards, read with
 *       `git log --format=... -- <file>` + `git show <sha>:<file>` (no -p / -S);
 *   (2) every event-detail URL of the live sitemap-eventi.xml, given as one or more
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
  serializeEventDemandRetained,
  sitemapLocs,
} from './lib/event-demand-retained.mjs';

const DAY_MS = 86_400_000;
const args = { 'sitemap-file': [] };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if (!argv[i].startsWith('--')) continue;
  const key = argv[i].slice(2);
  const value = argv[++i];
  if (key === 'sitemap-file') args[key].push(value); else args[key] = value;
}
const today = args.today ?? new Date().toISOString().slice(0, 10);
const since = args.since ?? '2026-11-25';
const out = args.out ?? EVENT_DEMAND_RETAINED_FILE;
const evidenceFile = 'data/evidence-index.json';
const dayNumber = (day) => Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS);

const entries = {};
const bump = (path, day) => { if (!(path in entries) || entries[path] < day) entries[path] = day; };

const log = execFileSync('git', ['log', '--format=%H %cs', `--since=${since}`, '--', evidenceFile], { encoding: 'utf8', maxBuffer: 1 << 26 })
  .trim().split('\n').filter(Boolean).map((line) => line.split(' '));
const report = { versions: log.length, since, perVersion: [] };
for (const [sha, day] of log) {
  const raw = execFileSync('git', ['show', `${sha}:${evidenceFile}`], { encoding: 'utf8', maxBuffer: 1 << 30 });
  const pages = JSON.parse(raw)?.gsc?.pages ?? {};
  let n = 0;
  for (const [page, impressions] of Object.entries(pages)) {
    if (!(Number(impressions) >= 1)) continue;
    const path = normalizeEventPath(page);
    const slugDate = eventDetailSlugDate(path);
    if (!slugDate || dayNumber(day) - dayNumber(slugDate) > EVENT_DEMAND_RETAINED_MAX_PAST_DAYS) continue;
    bump(path, day);
    n += 1;
  }
  report.perVersion.push(`${sha.slice(0, 10)} ${day} ${n}`);
}
report.evidenceUnion = Object.keys(entries).length;
report.sitemapFiles = [];
for (const file of args['sitemap-file']) {
  let n = 0;
  for (const loc of sitemapLocs(fs.readFileSync(file, 'utf8'))) {
    const path = normalizeEventPath(loc);
    if (!eventDetailSlugDate(path)) continue;
    bump(path, today);
    n += 1;
  }
  report.sitemapFiles.push(`${file} ${n}`);
}
report.total = Object.keys(entries).length;
fs.writeFileSync(out, serializeEventDemandRetained(entries));
console.log(JSON.stringify(report, null, 2));
