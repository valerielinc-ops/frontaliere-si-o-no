#!/usr/bin/env node
/**
 * Freshness gate for the fuel caches behind the /prezzi-*\/oggi/ pages.
 *
 * Why: from 2026-10-17 to 2026-10-23 every daily `update-fuel-prices` run was
 * green while `data/fuel-prices.json` stayed on the 16.10 cut — the generator
 * exits 0 on a "transient" fetch failure, and MIMIT kept failing. The pages
 * were honest (their title printed «TCS 16.10.2026»), but nobody was told.
 * This check turns that silence into a failed step and an issue.
 *
 *   node scripts/check-fuel-freshness.mjs [--max-age-hours 48] [--now ISO]
 *        [--fuel data/fuel-prices.json] [--cantons data/fuel-prices-cantons.json]
 *        [--history data/fuel-prices-history]
 *
 * The retrieval time alone proves nothing about the prices: a source that
 * keeps answering with the same file looks fresh on every run. So the Swiss
 * prices are also compared with the previous daily snapshots, and the newest
 * price reported to TCS has to fall inside the window.
 *
 * Exit 1 when any tracked source is older than the window (or undated),
 * 0 otherwise. Prints one JSON line with the measured ages either way, so the
 * run log carries the number even when it passes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_MAX_AGE_HOURS = 48;

function ageHours(now, iso, { dateOnly = false } = {}) {
  if (typeof iso !== 'string' || !iso.trim()) return null;
  // A date-only stamp (MIMIT `priceSnapshotDate`) covers its whole day.
  const ms = Date.parse(dateOnly && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T23:59:59.999Z` : iso);
  if (!Number.isFinite(ms)) return null;
  return Number(((now.getTime() - ms) / 3_600_000).toFixed(1));
}

/** Fewer shared prices than this cannot tell a frozen source from a quiet one. */
const MIN_COMPARABLE_PRICES = 10;

function comparablePrices(older, newer) {
  const pairs = [];
  for (const [slug, prices] of Object.entries(newer?.stations ?? {})) {
    for (const fuel of ['benzina', 'diesel']) {
      const before = older?.stations?.[slug]?.[fuel];
      if (typeof before === 'number' && typeof prices?.[fuel] === 'number') pairs.push([before, prices[fuel]]);
    }
  }
  return pairs;
}

/**
 * Hours between the newest daily snapshot and the oldest one in a row with the
 * very same Swiss prices, or null without enough prices to compare. In the 85
 * days to 2026-12-23 two consecutive days were identical only from 16 to 23
 * October, when the dataset was not being refreshed; otherwise some price always moved.
 */
export function unchangedPriceHours(history) {
  const snapshots = (history ?? [])
    .filter((snapshot) => /^\d{4}-\d{2}-\d{2}$/.test(snapshot?.date ?? ''))
    .sort((a, b) => b.date.localeCompare(a.date));
  const latest = snapshots[0];
  if (!latest) return null;
  let since = null;
  for (const snapshot of snapshots.slice(1)) {
    const pairs = comparablePrices(snapshot, latest);
    if (pairs.length < MIN_COMPARABLE_PRICES) break;
    since ??= latest.date;
    if (pairs.some(([before, now]) => before !== now)) break;
    since = snapshot.date;
  }
  return since === null ? null : (Date.parse(latest.date) - Date.parse(since)) / 3_600_000;
}

/** Newest price date given by TCS itself, or null when no price has one. */
function newestReportedPrice(stations) {
  const dates = stations
    .flatMap((station) => [station?.updatedAt, station?.dieselUpdatedAt])
    .filter((value) => typeof value === 'string' && Number.isFinite(Date.parse(value)));
  return dates.length > 0 ? new Date(Math.max(...dates.map((value) => Date.parse(value)))).toISOString() : null;
}

/**
 * Pure evaluation, exported for tests. Returns one entry per source with its
 * age and whether it breaches the window, plus the overall verdict.
 *
 * @param {{ fuel: any, cantons?: any, history?: any[], now?: Date, maxAgeHours?: number }} input
 */
export function evaluateFuelFreshness({ fuel, cantons, history, now = new Date(), maxAgeHours = DEFAULT_MAX_AGE_HOURS }) {
  const checks = [
    {
      source: 'TCS (prezzi Svizzera, pagine /oggi/)',
      key: 'tcs',
      age: ageHours(now, fuel?.sources?.switzerland?.latestObservedUpdate),
    },
    {
      source: 'MIMIT (prezzi Italia)',
      key: 'mimit',
      age: ageHours(now, fuel?.sources?.italy?.priceSnapshotDate, { dateOnly: true }),
      status: fuel?.sources?.italy?.status ?? 'live',
    },
    {
      source: 'fuel-prices.json generatedAt',
      key: 'generatedAt',
      age: ageHours(now, fuel?.generatedAt),
    },
  ];
  if (cantons !== undefined) {
    checks.push({ source: 'fuel-prices-cantons.json generatedAt', key: 'cantons', age: ageHours(now, cantons?.generatedAt) });
  }
  for (const check of checks) check.stale = check.age === null || check.age > maxAgeHours;
  // Without a single dated price every /oggi/ page loses its day: as bad as an old one.
  const swissStations = fuel?.national?.stations ?? [];
  if (swissStations.length > 0) {
    const age = ageHours(now, newestReportedPrice(swissStations));
    checks.push({ source: 'TCS (prezzo segnalato più di recente)', key: 'tcsReported', age, stale: age === null || age > maxAgeHours });
  }
  const unchanged = unchangedPriceHours(history);
  if (unchanged !== null) {
    checks.push({ source: 'TCS (prezzi identici in tutte le stazioni)', key: 'tcsUnchanged', age: unchanged, stale: unchanged >= maxAgeHours });
  }
  return { ok: checks.every((c) => !c.stale), maxAgeHours, checks };
}

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function readJsonOrNull(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readRecentHistory(dir, days = 10) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((file) => /^\d{4}-\d{2}-\d{2}\.json$/.test(file))
    .sort()
    .slice(-days)
    .map((file) => readJsonOrNull(path.join(dir, file)))
    .filter(Boolean);
}

function main() {
  const maxAgeHours = Number(argValue('--max-age-hours') ?? DEFAULT_MAX_AGE_HOURS);
  const nowArg = argValue('--now');
  const now = nowArg ? new Date(nowArg) : new Date();
  const fuelPath = path.resolve(ROOT, argValue('--fuel') ?? 'data/fuel-prices.json');
  const cantonsPath = path.resolve(ROOT, argValue('--cantons') ?? 'data/fuel-prices-cantons.json');
  const verdict = evaluateFuelFreshness({
    fuel: readJsonOrNull(fuelPath),
    cantons: fs.existsSync(cantonsPath) ? readJsonOrNull(cantonsPath) : undefined,
    history: readRecentHistory(path.resolve(ROOT, argValue('--history') ?? 'data/fuel-prices-history')),
    now,
    maxAgeHours,
  });
  console.log(JSON.stringify({ check: 'fuel-freshness', now: now.toISOString(), ...verdict }));
  for (const c of verdict.checks.filter((x) => x.stale)) {
    console.error(`::error::[fuel-freshness] ${c.source}: ${c.age === null ? 'non datato' : `${c.age}h`} (max ${maxAgeHours}h)${c.status && c.status !== 'live' ? ` — stato ${c.status}` : ''}`);
  }
  if (!verdict.ok) process.exit(1);
}

const invokedAsCli = process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();
if (invokedAsCli) main();
