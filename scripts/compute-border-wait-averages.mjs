#!/usr/bin/env node
/**
 * Compute the typical morning/evening wait per crossing from the on-disk
 * border-wait history (`data/border-wait-history/*.json`).
 *
 * Output: `data/border-wait-averages.json`, keyed by crossing slug:
 *
 *   {
 *     "chiasso-strada": { "morning": "0-4 min", "morningSamples": 62, … },
 *     "luino-fornasette": { "morning": "0 min", "morningSamples": 62, … },
 *     "gaggiolo": { "morningSamples": 6 },
 *     ...
 *   }
 *
 * The numbers are TOTAL minutes (approach delay + checkpoint queue) because
 * `snapshot-border-wait-history.mjs` aggregates buckets on
 * `totalCrossingMinutes`. The card "Ora" and the per-card bands share the
 * same metric — no more visual discontinuity between live and historical
 * values.
 *
 * Window: 6:00–9:00 and 16:00–19:00 on a SWISS clock. The history cells are
 * indexed by UTC hour, so each one is converted with its own date.
 *
 * Range = [p25, p90] of the certified readings of the last 30 days: nine times
 * out of ten the wait stays within the upper bound. A free-flowing crossing is
 * a measure like any other and reads «0 min» or «0-1 min».
 *
 * A window with fewer than MIN_BAND_SAMPLES certified readings has no range,
 * only its sample count: there is no hand-written fallback downstream, the
 * pages say that the figure is not available.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zurichHour } from './lib/border-wait-local-hour.mjs';
import { isAttestedWaitCell } from './lib/border-wait-ranking.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const HISTORY_DIR = path.join(REPO_ROOT, 'data', 'border-wait-history');
const OUTPUT_PATH = path.join(REPO_ROOT, 'data', 'border-wait-averages.json');
// Second copy under public/, i.e. served at /data/border-wait-averages.json.
// data/ is not part of the deployed surface, and the article generator moving
// to nanakokyobashi-rgb/frontaliere-articles (issue #4974 item 3, §5.3 REWIRE)
// needs this overlay over HTTP: its data/borderCrossings.ts used to import the
// data/ copy directly, which stops being reachable once it runs in another
// repository. Same both-places pattern border-wait-current.json already uses.
const PUBLIC_OUTPUT_PATH = path.join(REPO_ROOT, 'public', 'data', 'border-wait-averages.json');

/** Write the averages to both the data/ copy and the published public/ one. */
function writeBoth(json) {
  fs.writeFileSync(OUTPUT_PATH, json, 'utf-8');
  fs.mkdirSync(path.dirname(PUBLIC_OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(PUBLIC_OUTPUT_PATH, json, 'utf-8');
}
const ROLLING_DAYS = 30;
/** Swiss hours: 6:00–8:59 and 16:00–18:59. */
const MORNING_HOURS = new Set([6, 7, 8]);
const EVENING_HOURS = new Set([16, 17, 18]);
/** Three working days of the ordinary calendar: fewer readings describe a day, not a habit. */
const MIN_BAND_SAMPLES = 8;

function pickRecentFiles() {
  if (!fs.existsSync(HISTORY_DIR)) return [];
  const cutoff = Date.now() - ROLLING_DAYS * 24 * 60 * 60 * 1000;
  return fs
    .readdirSync(HISTORY_DIR)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .filter((f) => {
      const day = f.slice(0, 10);
      const t = new Date(day).getTime();
      return Number.isFinite(t) && t >= cutoff;
    })
    .sort();
}

function percentile(sortedAsc, p) {
  return sortedAsc[Math.round((p / 100) * (sortedAsc.length - 1))];
}

function bandFor(readings) {
  if (readings.length < MIN_BAND_SAMPLES) return null;
  const sorted = [...readings].sort((a, b) => a - b);
  const low = Math.round(percentile(sorted, 25));
  const high = Math.round(percentile(sorted, 90));
  return low === high ? `${low} min` : `${low}-${high} min`;
}

function main() {
  const files = pickRecentFiles();
  if (files.length === 0) {
    console.warn(`[averages] no history files in ${HISTORY_DIR} — writing empty averages`);
    writeBoth(JSON.stringify({}, null, 2) + '\n');
    return;
  }

  /** @type {Record<string, { morning: number[]; evening: number[] }>} */
  const acc = {};
  for (const f of files) {
    const raw = fs.readFileSync(path.join(HISTORY_DIR, f), 'utf-8');
    let doc;
    try {
      doc = JSON.parse(raw);
    } catch (err) {
      console.warn(`[averages] skip ${f}: ${err.message}`);
      continue;
    }
    const day = f.slice(0, 10);
    for (const [slug, hours] of Object.entries(doc.perCrossing || {})) {
      if (!Array.isArray(hours) || hours.length !== 24) continue;
      hours.forEach((cell, utcHour) => {
        if (!isAttestedWaitCell(cell)) return;
        const { hour } = zurichHour(day, utcHour);
        const window = MORNING_HOURS.has(hour) ? 'morning' : EVENING_HOURS.has(hour) ? 'evening' : null;
        if (!window) return;
        acc[slug] ??= { morning: [], evening: [] };
        // A cell is the mean of its readings: it counts as many times as they are.
        for (let i = 0; i < cell.samples; i += 1) acc[slug][window].push(cell.avg);
      });
    }
  }

  /** @type {Record<string, { morning?: string; morningSamples?: number; evening?: string; eveningSamples?: number }>} */
  const out = {};
  let withBand = 0;
  for (const [slug, windows] of Object.entries(acc)) {
    const entry = {};
    for (const window of ['morning', 'evening']) {
      const readings = windows[window];
      if (readings.length === 0) continue;
      const band = bandFor(readings);
      if (band) entry[window] = band;
      entry[`${window}Samples`] = readings.length;
    }
    if (entry.morning || entry.evening) withBand += 1;
    out[slug] = entry;
  }

  writeBoth(JSON.stringify(out, null, 2) + '\n');
  console.log(`✅ Wrote ${OUTPUT_PATH} + ${PUBLIC_OUTPUT_PATH} (${withBand} crossings with a band, ${Object.keys(out).length} with readings)`);
}

main();
