/**
 * social-explainer-border-hours.mjs — the hour of the day at which each Ticino
 * crossing is slowest, from the hourly cells of data/border-wait-history.
 *
 * File format (scripts/lib/border-wait-ranking.mjs): one file per UTC day,
 * `perCrossing[slug]` = 24 cells indexed by hour, each `null | {min, avg, max,
 * samples}` in TOTAL crossing minutes.
 *
 * TIME ZONE — the index is a UTC hour; `./border-wait-local-hour.mjs` converts it,
 * date by date, to Europe/Zurich BEFORE it is spoken. A «7» in the file is «8:00»
 * on a winter morning.
 *
 * Pure module apart from reading the history directory.
 */
import fs from 'node:fs';
import path from 'node:path';

import { zurichHour } from './border-wait-local-hour.mjs';
import { isAttestedWaitCell, windowFileNames } from './border-wait-ranking.mjs';

export { BORDER_TIME_ZONE, zurichHour } from './border-wait-local-hour.mjs';
/** A cell is told only when enough readings stand behind it, on enough working days. */
export const MIN_CELL_SAMPLES = 4;
export const MIN_CELL_DAYS = 3;
/** Under this worst-hour average (minutes) the week is «tranquilla»: nothing to avoid. */
export const CALM_BELOW_MINUTES = 3;

/**
 * Hourly cells of the window, by Zurich hour, working days (Mon–Fri) only.
 * @returns {Map<string, Map<number, { sum: number, samples: number, max: number, days: Set<string> }>>}
 */
export function readWeekdayCells(historyDir, todayIso, { days = 7 } = {}) {
  const bySlug = new Map();
  for (const fileName of windowFileNames(todayIso, days)) {
    const file = path.join(historyDir, fileName);
    if (!fs.existsSync(file)) continue;
    let doc;
    try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    const dayIso = fileName.replace('.json', '');
    for (const [slug, cells] of Object.entries(doc?.perCrossing ?? {})) {
      if (!Array.isArray(cells)) continue;
      cells.forEach((cell, utcHour) => {
        if (!isAttestedWaitCell(cell)) return;
        const local = zurichHour(dayIso, utcHour);
        if (local.weekday > 5) return;
        const hours = bySlug.get(slug) ?? new Map();
        const acc = hours.get(local.hour) ?? { sum: 0, samples: 0, max: 0, days: new Set() };
        acc.sum += cell.avg * cell.samples;
        acc.samples += cell.samples;
        acc.max = Math.max(acc.max, typeof cell.max === 'number' ? cell.max : cell.avg);
        acc.days.add(local.date);
        hours.set(local.hour, acc);
        bySlug.set(slug, hours);
      });
    }
  }
  return bySlug;
}

const finishCell = (hour, acc) => ({ hour, avg: acc.sum / acc.samples, max: acc.max, samples: acc.samples, days: acc.days.size });
const trusted = (cell) => cell.samples >= MIN_CELL_SAMPLES && cell.days >= MIN_CELL_DAYS;

/** The relief hour is the nearest trusted hour whose wait is at most this share of the peak. */
export const RELIEF_SHARE = 0.4;
/** Hours next to the worst one that are at least this share of it belong to the same peak. */
export const PEAK_SHARE = 0.8;

/**
 * Worst hour of a crossing and the hour to compare it with.
 * Only cells with MIN_CELL_SAMPLES readings on MIN_CELL_DAYS working days count.
 * The comparison hour is the NEAREST trusted hour whose average is at most
 * RELIEF_SHARE of the peak (the alternative a commuter can actually take); when
 * no hour is that calm, the calmest trusted hour.
 * @returns {{ worst: object, best: object|null } | null}
 */
export function peakProfile(hours) {
  const cells = [...hours.entries()].map(([hour, acc]) => finishCell(hour, acc)).filter(trusted);
  if (!cells.length) return null;
  const top = cells.reduce((a, b) => (b.avg > a.avg || (b.avg === a.avg && b.hour < a.hour) ? b : a));
  // The peak is a window: the consecutive trusted hours within PEAK_SHARE of the worst one.
  const byHour = new Map(cells.map((c) => [c.hour, c]));
  let from = top.hour;
  let to = top.hour;
  while ((byHour.get(from - 1)?.avg ?? -1) >= top.avg * PEAK_SHARE && top.avg > 0) from -= 1;
  while ((byHour.get(to + 1)?.avg ?? -1) >= top.avg * PEAK_SHARE && top.avg > 0) to += 1;
  const worst = { ...top, windowFrom: from, windowTo: to + 1 };
  const others = cells.filter((c) => (c.hour < from || c.hour > to) && c.avg < worst.avg);
  const distance = (c) => Math.abs(c.hour - worst.hour);
  const relief = others.filter((c) => c.avg <= worst.avg * RELIEF_SHARE);
  const pool = relief.length ? relief : others;
  const best = pool.length
    ? pool.reduce((a, b) => {
      if (relief.length) return distance(b) < distance(a) || (distance(b) === distance(a) && b.avg < a.avg) ? b : a;
      return b.avg < a.avg || (b.avg === a.avg && distance(b) < distance(a)) ? b : a;
    })
    : null;
  return { worst, best };
}

/**
 * The crossings of the week, worst peak first.
 * @param {{ historyDir: string, todayIso: string, include?: (slug: string) => boolean }} input
 * @returns {Array<{ slug: string, worst: object, best: object|null }>}
 */
export function buildHourlyRanking({ historyDir, todayIso, include = () => true, days = 7 }) {
  const out = [];
  for (const [slug, hours] of readWeekdayCells(historyDir, todayIso, { days })) {
    if (!include(slug)) continue;
    const profile = peakProfile(hours);
    if (profile) out.push({ slug, ...profile });
  }
  return out.sort((a, b) => b.worst.avg - a.worst.avg || a.slug.localeCompare(b.slug));
}

/** True when the busiest hour of the whole week is still short: nothing to avoid. */
export function isCalmWeek(ranking) {
  return ranking.length > 0 && ranking[0].worst.avg < CALM_BELOW_MINUTES;
}
