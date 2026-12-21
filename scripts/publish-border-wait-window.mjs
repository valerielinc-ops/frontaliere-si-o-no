#!/usr/bin/env node
/**
 * Publish the border-wait ranking window as a small public artifact
 * (issue #4974 item 3 — the REWIRE that lets `generate-border-wait-ranking-article.mjs`
 * move to nanakokyobashi-rgb/frontaliere-articles).
 *
 * WHY
 *
 * The weekly ranking article is computed from `data/border-wait-history/*.json`:
 * 90 daily files, 1.7 GB, committed here and nowhere else, and deliberately not
 * part of the deployed surface (`deploy.yml` ignores it as a deploy trigger).
 * The generator cannot take that with it, and should not — it is site telemetry
 * this repository collects from Firestore, not article content.
 *
 * What the generator actually needs is much smaller than the history. Every one
 * of `computeRanking` / `computeTrend` / `computeFunFacts` bottoms out on
 * `aggregateCrossingStats()`, whose output is ~23 crossings x 2 numbers. So this
 * publishes that aggregate — a few KB — and nanako runs the identical pure
 * functions over it. The heavy data never leaves this repo, and the editorial
 * half (ranking, trend, fun facts, article text) lives with the generator.
 *
 * TWO windows, not one: `computeTrend()` compares the current window against the
 * immediately preceding one of equal length. Publishing only `current` would
 * silently cost the article its week-over-week trend section.
 *
 * The numbers here come from the SAME `aggregateCrossingStats()` the in-repo
 * producer uses — imported, not reimplemented — so there is no second definition
 * of the statistic to drift.
 *
 * Every crossing also carries `canton`: the URL group code of
 * data/canton-url-slugs.json (BS/BL → BASILEA, AI/AR → APPENZELLO), taken from
 * the collector registry functions/src/borderCrossingsData.js (itself pinned to
 * data/borderCrossings.ts by tests/trafficScheduler.test.ts). The articles repo
 * builds one ranking per canton from it. A slug still in the history but no
 * longer in the registry (a crossing since closed) gets `canton: null` and is
 * simply in no canton's ranking.
 *
 * Usage:
 *   node scripts/publish-border-wait-window.mjs
 *   node scripts/publish-border-wait-window.mjs --check    # validate, write nothing
 *   node scripts/publish-border-wait-window.mjs --today=2026-07-15   # pin the clock
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { BORDER_CROSSINGS, slugifyCrossingName } from '../functions/src/borderCrossingsData.js';
import {
  DEFAULT_WINDOW_DAYS,
  aggregateCrossingStats,
  computeWeekWindow,
  windowFileNames,
} from './lib/border-wait-ranking.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const HISTORY_DIR = path.join(REPO_ROOT, 'data', 'border-wait-history');
const OUT_PATH = path.join(REPO_ROOT, 'public', 'data', 'border-wait-ranking-window.json');

const CHECK_ONLY = process.argv.includes('--check');
const todayArg = process.argv.find((a) => a.startsWith('--today='))?.slice('--today='.length);

const log = (msg) => console.log(`[publish-border-wait-window] ${msg}`);
const fail = (msg) => {
  console.error(`::error::[publish-border-wait-window] ${msg}`);
  process.exit(1);
};

if (todayArg && !/^\d{4}-\d{2}-\d{2}$/.test(todayArg)) {
  fail(`--today must be YYYY-MM-DD, got ${JSON.stringify(todayArg)}`);
}
const todayIso = todayArg ?? new Date().toISOString().slice(0, 10);

if (!fs.existsSync(HISTORY_DIR)) {
  fail(`${path.relative(REPO_ROOT, HISTORY_DIR)} does not exist — nothing to aggregate`);
}

const days = DEFAULT_WINDOW_DAYS;

const cantonUrlSlugs = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data', 'canton-url-slugs.json'), 'utf8'));
const groupOf = new Map();
for (const [group, def] of Object.entries(cantonUrlSlugs.cantonGroups ?? {})) {
  for (const member of def?.members ?? []) groupOf.set(member, group);
}
const cantonBySlug = new Map(
  BORDER_CROSSINGS.map((c) => [slugifyCrossingName(c.name), groupOf.get(c.canton) ?? c.canton]),
);

/** perCrossing with each crossing's canton URL group attached (null when unknown). */
function withCanton(perCrossing) {
  return Object.fromEntries(
    Object.entries(perCrossing).map(([slug, stats]) => [slug, { ...stats, canton: cantonBySlug.get(slug) ?? null }]),
  );
}

/** ISO "today" for the previous window: the current window shifted back `days`. */
function isoDayOffset(iso, delta) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

const previousTodayIso = isoDayOffset(todayIso, -days);

const precedingDays = [...windowFileNames(todayIso, days), ...windowFileNames(previousTodayIso, days)];
let currentDocuments = 0;
for (const [index, file] of precedingDays.entries()) {
  const pathToFile = path.join(HISTORY_DIR, file);
  if (!fs.existsSync(pathToFile)) continue;
  try {
    const day = JSON.parse(fs.readFileSync(pathToFile, 'utf-8'));
    if (day?.date !== file.slice(0, 10) || !day.perCrossing || typeof day.perCrossing !== 'object'
        || Array.isArray(day.perCrossing) || Object.values(day.perCrossing).some(hours => !Array.isArray(hours) || hours.length !== 24)) {
      throw new Error('invalid daily snapshot');
    }
  } catch (error) {
    fail(`${file}: ${error.message}`);
  }
  if (index < days) currentDocuments += 1;
}
if (currentDocuments === 0) fail(`no daily snapshots in the ${days}-day window ending ${todayIso}`);

const current = aggregateCrossingStats(HISTORY_DIR, todayIso, days);
const previous = aggregateCrossingStats(HISTORY_DIR, previousTodayIso, days);
const waitQuality = Object.keys(current).length > 0 ? 'live' : 'unavailable';

const payload = {
  generatedFor: todayIso,
  windowDays: days,
  waitQuality,
  current: { ...computeWeekWindow(todayIso, days), perCrossing: withCanton(current) },
  previous: { ...computeWeekWindow(previousTodayIso, days), perCrossing: withCanton(previous) },
};

const body = `${JSON.stringify(payload, null, 2)}\n`;

if (CHECK_ONLY) {
  log(
    `--check: ${Object.keys(current).length} crossings current / ` +
      `${Object.keys(previous).length} previous, wrote nothing`,
  );
  process.exit(0);
}

writeJsonAtomic(OUT_PATH, payload);
log(
  `wrote ${path.relative(REPO_ROOT, OUT_PATH)} — ` +
    `${payload.current.weekStart}..${payload.current.weekEnd}, ` +
    `${Object.keys(current).length} crossings (${(body.length / 1024).toFixed(1)} KB)`,
);
