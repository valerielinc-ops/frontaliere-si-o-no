import { describe, expect, it } from 'vitest';
import { CRAWLER_MISS_MIN_INTERVAL_HOURS, chargeMiss } from '../scripts/lib/crawler-miss-accounting.mjs';

const HOUR = 3_600_000;
const t0 = Date.parse('2026-12-10T21:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

describe('chargeMiss — a miss is worth a real interval, not a crawl wave', () => {
  it('names the minimum interval: above 12 h (two waves a day), below 24 h (one wave a day)', () => {
    expect(CRAWLER_MISS_MIN_INTERVAL_HOURS).toBe(20);
  });

  it('charges the first miss at once and stamps when', () => {
    expect(chargeMiss({}, t0)).toEqual({ counted: true, streak: 1, missAt: iso(t0) });
    expect(chargeMiss({ crawlerMissStreak: 0 }, t0)).toEqual({ counted: true, streak: 1, missAt: iso(t0) });
  });

  it('does not charge a second miss 12 h after the first (two waves a day)', () => {
    const job = { crawlerMissStreak: 1, crawlerMissAt: iso(t0) };
    expect(chargeMiss(job, t0 + 12 * HOUR)).toEqual({ counted: false, streak: 1, missAt: iso(t0) });
    expect(chargeMiss(job, t0 + 19 * HOUR + 59 * 60_000).counted).toBe(false);
  });

  it('charges the second miss from 20 h on, so a wave 24 h later counts', () => {
    const job = { crawlerMissStreak: 1, crawlerMissAt: iso(t0) };
    expect(chargeMiss(job, t0 + 20 * HOUR)).toEqual({ counted: true, streak: 2, missAt: iso(t0 + 20 * HOUR) });
    expect(chargeMiss(job, t0 + 24 * HOUR)).toEqual({ counted: true, streak: 2, missAt: iso(t0 + 24 * HOUR) });
  });

  it('a streak with no crawlerMissAt starts its interval now instead of counting', () => {
    expect(chargeMiss({ crawlerMissStreak: 1 }, t0)).toEqual({ counted: false, streak: 1, missAt: iso(t0) });
    expect(chargeMiss({ crawlerMissStreak: 1, crawlerMissAt: 'not a date' }, t0).counted).toBe(false);
  });

  it('a crawlerMissAt in the future is no reference: the miss is charged', () => {
    expect(chargeMiss({ crawlerMissStreak: 1, crawlerMissAt: iso(t0 + 5 * HOUR) }, t0).counted).toBe(true);
  });
});
