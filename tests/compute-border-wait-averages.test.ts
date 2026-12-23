/**
 * Verifies the per-crossing rolling-30-day averages script
 * (`scripts/compute-border-wait-averages.mjs`).
 *
 * The script reads `data/border-wait-history/*.json` and emits
 * `data/border-wait-averages.json`. We exercise the windows, the band and the
 * minimum number of readings through a temp repo root and a minimal fixture.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { zurichHour } from '../scripts/lib/border-wait-local-hour.mjs';

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'compute-border-wait-averages.mjs');

function nDaysAgo(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function bucket(avg: number) {
  return { min: avg, avg, max: avg, samples: 1, waitQuality: 'live' };
}

describe('compute-border-wait-averages', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-averages-'));
    fs.mkdirSync(path.join(tmp, 'data', 'border-wait-history'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'scripts', 'lib'), { recursive: true });
    // The script resolves repo root via `__dirname/..`, so when copied into
    // `<tmp>/scripts/` it will treat `<tmp>` as the repo root.
    fs.copyFileSync(SCRIPT, path.join(tmp, 'scripts', 'compute-border-wait-averages.mjs'));
    for (const lib of ['border-wait-ranking.mjs', 'border-wait-local-hour.mjs']) {
      fs.copyFileSync(path.join(path.dirname(SCRIPT), 'lib', lib), path.join(tmp, 'scripts', 'lib', lib));
    }
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** One reading per working hour, on the last `days` days: `hourly` gives the minutes at each SWISS hour. */
  function writeHistory(days: number, hourly: (daysAgo: number) => Record<number, number>, over: Record<string, unknown> = {}) {
    for (let daysAgo = 1; daysAgo <= days; daysAgo += 1) {
      const day = nDaysAgo(daysAgo);
      const swiss = hourly(daysAgo);
      const cells = Array.from({ length: 24 }, (_, utcHour) => {
        const minutes = swiss[zurichHour(day, utcHour).hour];
        return minutes === undefined ? null : { ...bucket(minutes), ...over };
      });
      fs.writeFileSync(
        path.join(tmp, 'data', 'border-wait-history', `${day}.json`),
        JSON.stringify({ date: day, perCrossing: { 'chiasso-strada': cells } }),
      );
    }
  }

  function computeAverages() {
    execFileSync('node', [path.join(tmp, 'scripts', 'compute-border-wait-averages.mjs')]);
    return JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'border-wait-averages.json'), 'utf-8'));
  }

  it('writes the p25-p90 band of the Swiss 6-9 and 16-19 windows', () => {
    // 9 and 19 sit just outside the windows: with UTC hours one of the two
    // would slip in whatever the season, and the band would reach 90 minutes.
    writeHistory(4, (daysAgo) => ({
      5: 90, 6: 2 * daysAgo, 7: 2 * daysAgo, 8: 2 * daysAgo, 9: 90,
      15: 90, 16: 10, 17: 10 + daysAgo, 18: 10, 19: 90,
    }));

    expect(computeAverages()['chiasso-strada']).toEqual({
      morning: '4-8 min', morningSamples: 12, evening: '10-13 min', eveningSamples: 12,
    });
  });

  it('keeps a free-flowing crossing: zero minutes is a measure', () => {
    writeHistory(3, (daysAgo) => ({ 6: 0, 7: 0, 8: 0, 16: 0, 17: 1, 18: daysAgo > 1 ? 1 : 0 }));

    expect(computeAverages()['chiasso-strada']).toEqual({
      morning: '0 min', morningSamples: 9, evening: '0-1 min', eveningSamples: 9,
    });
  });

  it('gives the count and no band below eight certified readings', () => {
    writeHistory(2, () => ({ 6: 12, 7: 15, 8: 9 }));

    expect(computeAverages()['chiasso-strada']).toEqual({ morningSamples: 6 });
  });

  it('leaves out the readings that are not certified', () => {
    writeHistory(10, () => ({ 6: 12, 7: 15, 8: 9 }), { waitQuality: undefined });

    expect(computeAverages()).toEqual({});
  });

  it('returns an empty object when no history files are present', () => {
    expect(computeAverages()).toEqual({});
  });
});
