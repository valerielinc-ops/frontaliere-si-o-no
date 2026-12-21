/**
 * Pure aggregation over the on-disk border-wait history
 * (`data/border-wait-history/*.json`) for the weekly "best/worst dogane"
 * ranking digest. Slug-driven only — mirrors compute-border-wait-averages.mjs
 * (no crossing-metadata import, so this runs under plain `node`, no `tsx`).
 * Display names / regions / page links are layered on top by the content
 * builder, which needs `build-plugins/borderWaitData.ts` and therefore runs
 * via `tsx` (same split as check-border-data-health.mjs).
 *
 * History file schema (one per day, `YYYY-MM-DD.json`):
 *   { date: 'YYYY-MM-DD', perCrossing: { [slug]: Array(24 hourly cells) } }
 *   cell = null | { min, avg, max, samples, waitQuality, providerSamples }
 * `avg`/`samples` are TOTAL crossing minutes (approach + checkpoint queue),
 * same metric as compute-border-wait-averages.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_WINDOW_DAYS = 7;
export const MIN_SAMPLES_FOR_RANKING = 20;

function isoDayOffset(todayIso, deltaDays) {
  const d = new Date(`${todayIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

/** File names (not existence-checked) for the `days` window ending the day BEFORE todayIso. */
export function windowFileNames(todayIso, days = DEFAULT_WINDOW_DAYS) {
  const names = [];
  for (let i = 1; i <= days; i += 1) names.push(`${isoDayOffset(todayIso, -i)}.json`);
  return names.sort();
}

/**
 * ISO start/end date of the trailing ranking window (the days the current
 * ranking is actually computed over) — lets the article/widget say "week of
 * 27 June – 3 July" instead of just a generation timestamp.
 * @returns {{ weekStart: string, weekEnd: string }}
 */
export function computeWeekWindow(todayIso, days = DEFAULT_WINDOW_DAYS) {
  const names = windowFileNames(todayIso, days);
  return {
    weekStart: names[0].replace('.json', ''),
    weekEnd: names[names.length - 1].replace('.json', ''),
  };
}

function readHistoryDoc(historyDir, fileName) {
  const file = path.join(historyDir, fileName);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    return null;
  }
}

/** Historical aggregates written after provenance is checked by the collector. */
export function isAttestedWaitCell(cell) {
  return cell?.waitQuality === 'live'
    && Number.isFinite(cell.avg) && cell.avg >= 0
    && Number.isSafeInteger(cell.samples) && cell.samples > 0;
}

/**
 * Weighted-average total-crossing-minutes per slug over a trailing window.
 * Weight = `samples` per hourly cell, so busier hours count proportionally
 * more than a lightly-sampled overnight cell.
 * @returns {Record<string, { weightedAvgMinutes: number, totalSamples: number }>}
 */
export function aggregateCrossingStats(historyDir, todayIso, days = DEFAULT_WINDOW_DAYS) {
  /** @type {Record<string, { sum: number, samples: number }>} */
  const acc = {};
  for (const fileName of windowFileNames(todayIso, days)) {
    const doc = readHistoryDoc(historyDir, fileName);
    if (!doc || typeof doc.perCrossing !== 'object' || doc.perCrossing === null) continue;
    for (const [slug, hours] of Object.entries(doc.perCrossing)) {
      if (!Array.isArray(hours)) continue;
      const bucket = acc[slug] || { sum: 0, samples: 0 };
      for (const cell of hours) {
        if (!isAttestedWaitCell(cell)) continue;
        bucket.sum += cell.avg * cell.samples;
        bucket.samples += cell.samples;
      }
      acc[slug] = bucket;
    }
  }

  /** @type {Record<string, { weightedAvgMinutes: number, totalSamples: number }>} */
  const out = {};
  for (const [slug, { sum, samples }] of Object.entries(acc)) {
    if (samples <= 0) continue;
    out[slug] = { weightedAvgMinutes: sum / samples, totalSamples: samples };
  }
  return out;
}

/**
 * Best→worst ranking (ascending average wait). Crossings under
 * `minSamples` total observations are dropped — not enough data to rank fairly.
 * @returns {Array<{ slug: string, avgMinutes: number, totalSamples: number, rank: number }>}
 */
export function computeRanking(historyDir, todayIso, { days = DEFAULT_WINDOW_DAYS, minSamples = MIN_SAMPLES_FOR_RANKING } = {}) {
  return rankingFromStats(aggregateCrossingStats(historyDir, todayIso, days), { minSamples });
}

/**
 * The ranking itself, over an ALREADY-AGGREGATED stats object rather than a
 * history directory.
 *
 * Split out for the generator migration (issue #4974 item 3): the 1.7 GB
 * `data/border-wait-history/**` tree stays in this repository, and the article
 * generator — which now runs in nanakokyobashi-rgb/frontaliere-articles — reads
 * a few-KB aggregate published over HTTP instead. That aggregate is exactly the
 * `aggregateCrossingStats()` return shape, so both sides run this identical
 * function over identical numbers; only where the numbers came from differs.
 *
 * `computeRanking()` above is unchanged in behaviour and still the entry point
 * for anything holding a history directory.
 *
 * @param {Record<string, { weightedAvgMinutes: number, totalSamples: number }>} stats
 * @returns {Array<{ slug: string, avgMinutes: number, totalSamples: number, rank: number }>}
 */
export function rankingFromStats(stats, { minSamples = MIN_SAMPLES_FOR_RANKING } = {}) {
  return Object.entries(stats)
    .filter(([, s]) => s.totalSamples >= minSamples)
    .map(([slug, s]) => ({ slug, avgMinutes: s.weightedAvgMinutes, totalSamples: s.totalSamples }))
    .sort((a, b) => a.avgMinutes - b.avgMinutes)
    .map((entry, idx) => ({ ...entry, rank: idx + 1 }));
}

/**
 * Week-over-week trend per slug: current window vs. the immediately
 * preceding window of equal length. `deltaMinutes` > 0 means it got WORSE
 * (slower) week over week.
 * @returns {Record<string, { currentAvgMinutes: number, previousAvgMinutes: number, deltaMinutes: number, direction: 'better'|'worse'|'flat' }>}
 */
export function computeTrend(historyDir, todayIso, { days = DEFAULT_WINDOW_DAYS, minSamples = MIN_SAMPLES_FOR_RANKING } = {}) {
  const current = aggregateCrossingStats(historyDir, todayIso, days);
  const previousTodayIso = isoDayOffset(todayIso, -days);
  const previous = aggregateCrossingStats(historyDir, previousTodayIso, days);
  return trendFromStats(current, previous, { minSamples });
}

/**
 * The week-over-week comparison, over two ALREADY-AGGREGATED stats objects.
 * Same split, and same reason, as `rankingFromStats()` above — note this is the
 * function that makes the published aggregate need TWO windows rather than one.
 *
 * @param {Record<string, { weightedAvgMinutes: number, totalSamples: number }>} current
 * @param {Record<string, { weightedAvgMinutes: number, totalSamples: number }>} previous
 */
export function trendFromStats(current, previous, { minSamples = MIN_SAMPLES_FOR_RANKING } = {}) {
  /** @type {Record<string, ReturnType<typeof computeTrend>[string]>} */
  const out = {};
  for (const [slug, curr] of Object.entries(current)) {
    const prev = previous[slug];
    if (!prev || curr.totalSamples < minSamples || prev.totalSamples < minSamples) continue;
    const deltaMinutes = curr.weightedAvgMinutes - prev.weightedAvgMinutes;
    const direction = Math.abs(deltaMinutes) < 0.5 ? 'flat' : deltaMinutes > 0 ? 'worse' : 'better';
    out[slug] = {
      currentAvgMinutes: curr.weightedAvgMinutes,
      previousAvgMinutes: prev.weightedAvgMinutes,
      deltaMinutes,
      direction,
    };
  }
  return out;
}

/**
 * "Minutes of life" fun facts comparing the best vs. worst ranked crossing —
 * the engaging hook the article is built around. Pure arithmetic on an
 * explicit commuter assumption (round trip = 2 crossings/day).
 */
export function computeFunFacts(ranking, { crossingsPerDay = 2, workingDaysPerYear = 230 } = {}) {
  if (ranking.length < 2) return null;
  const best = ranking[0];
  const worst = ranking[ranking.length - 1];
  const deltaMinutesPerCrossing = worst.avgMinutes - best.avgMinutes;
  // Downstream (minutesPerYear etc.) uses the unrounded delta so the yearly
  // projection stays accurate; only the per-crossing figure is rounded, since
  // it's the one rendered directly to users (raw floats like
  // `6.257211538461538` are not a valid UI string).
  const minutesPerYear = deltaMinutesPerCrossing * crossingsPerDay * workingDaysPerYear;
  return {
    bestSlug: best.slug,
    worstSlug: worst.slug,
    deltaMinutesPerCrossing: Math.round(deltaMinutesPerCrossing * 10) / 10,
    minutesPerYear: Math.round(minutesPerYear),
    hoursPerYear: Math.round((minutesPerYear / 60) * 10) / 10,
    workingDaysLostPerYear: Math.round((minutesPerYear / (24 * 60)) * 10) / 10,
  };
}

/**
 * Biggest week-over-week improver/worsener, for a "what changed this week"
 * callout — the concrete temporal comparison distinct from `computeFunFacts`'s
 * this-week best-vs-worst snapshot gap.
 * @returns {{ improved: Array<{slug:string, deltaMinutes:number}>, worsened: Array<{slug:string, deltaMinutes:number}> }}
 */
export function computeMovers(trend, { limit = 3 } = {}) {
  const entries = Object.entries(trend).map(([slug, t]) => ({ slug, deltaMinutes: t.deltaMinutes }));
  const improved = entries
    .filter((e) => e.deltaMinutes < -0.5)
    .sort((a, b) => a.deltaMinutes - b.deltaMinutes)
    .slice(0, limit);
  const worsened = entries
    .filter((e) => e.deltaMinutes > 0.5)
    .sort((a, b) => b.deltaMinutes - a.deltaMinutes)
    .slice(0, limit);
  return { improved, worsened };
}
