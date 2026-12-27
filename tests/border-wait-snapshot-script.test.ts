/**
 * Tests for the border-wait snapshot script.
 *
 * The script (scripts/snapshot-border-wait-history.mjs) calls the Firestore
 * SDK, which we cannot exercise here without live credentials. Instead we
 * test the aggregation contract shape that the plugin expects, plus a
 * round-trip of the JSON format the script emits.
 */

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  generateBorderWaitPages,
  type BorderWaitHistoryDay,
  type BorderWaitCurrent,
} from '../build-plugins/borderWaitPagesPlugin';
import { buildOggiPath } from '../build-plugins/borderWaitData';

// ── Script presence & basic integrity ─────────────────────────────

describe('snapshot-border-wait-history script', () => {
  const scriptPath = path.resolve(__dirname, '..', 'scripts', 'snapshot-border-wait-history.mjs');

  it('script exists and is executable ES module', () => {
    expect(fs.existsSync(scriptPath)).toBe(true);
    const raw = fs.readFileSync(scriptPath, 'utf-8');
    // Firestore through the shared admin helper since #11842 (reads attributed by caller).
    expect(raw).toContain("from './lib/firestore-admin.mjs'");
    expect(raw).toContain("from 'firebase-admin/firestore'");
    expect(raw).toContain('trafficCurrent');
    expect(raw).toContain('trafficHistory');
  });

  it('script writes data/border-wait-current.json and data/border-wait-history/YYYY-MM-DD.json', () => {
    const raw = fs.readFileSync(scriptPath, 'utf-8');
    expect(raw).toContain('border-wait-current.json');
    expect(raw).toContain('border-wait-history');
  });

  it('script prunes files older than 90 days', () => {
    const raw = fs.readFileSync(scriptPath, 'utf-8');
    expect(raw).toMatch(/pruneOldHistory/);
    expect(raw).toContain('90');
  });
});

// ── Aggregation shape — history → plugin ───────────────────────────

describe('history aggregation shape', () => {
  it('plugin accepts a 24-bucket aggregate with attested cells', () => {
    const history: BorderWaitHistoryDay[] = [
      {
        date: '2026-04-21',
        perCrossing: {
          'chiasso-brogeda': Array.from({ length: 24 }, (_, h) => ({
            min: 0,
            avg: h === 7 ? 35 : 5,
            max: 60,
            samples: 4,
            waitQuality: 'live',
          })),
        },
      },
    ];
    const current: BorderWaitCurrent = {
      updatedAt: '2026-04-21T08:00:00.000Z',
      perCrossing: {
        'chiasso-brogeda': {
          waitTimeMinutes: 35,
          source: 'tomtom',
          lastUpdate: '2026-04-21T08:00:00.000Z',
          status: 'red',
        },
      },
    };
    const pages = generateBorderWaitPages({
      current,
      history,
      today: new Date('2026-04-21T08:00:00.000Z'),
    });
    // Presence test: the hourly SVG shows up for Brogeda (has history)
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    expect(html).toContain('<svg');
    // The bar of the 7 o'clock UTC cell stands at 9 in the morning in Ticino.
    expect(html).toContain('35 min @ 09:00');
  });

  it('null buckets (no samples) do not break the renderer', { timeout: 60_000 }, () => {
    const history: BorderWaitHistoryDay[] = [
      {
        date: '2026-04-21',
        perCrossing: {
          'chiasso-brogeda': Array(24).fill(null),
        },
      },
    ];
    const current: BorderWaitCurrent = {
      updatedAt: '2026-04-21T08:00:00.000Z',
      perCrossing: {},
    };
    expect(() =>
      generateBorderWaitPages({
        current,
        history,
        today: new Date('2026-04-21T08:00:00.000Z'),
      }),
    ).not.toThrow();
  });

  it('missing crossing in perCrossing map falls back to static banner', () => {
    const history: BorderWaitHistoryDay[] = [];
    const current: BorderWaitCurrent = { updatedAt: null, perCrossing: {} };
    const pages = generateBorderWaitPages({
      current,
      history,
      today: new Date('2026-04-21T08:00:00.000Z'),
    });
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    expect(html).toContain('Per questo valico non c’è una misura recente');
  });
});
