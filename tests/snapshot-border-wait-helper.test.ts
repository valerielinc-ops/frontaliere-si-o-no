/**
 * Tests for the `snapshotBorderWaitFiles` helper extracted from
 * `scripts/snapshot-border-wait-history.mjs`. The helper is the shared core
 * used both by the daily CLI and by the live traffic collector
 * (`scripts/collect-traffic.mjs`) so that on-disk JSON stays as fresh as
 * the Firestore writes.
 *
 * We mock the Firestore client to return a deterministic set of crossings
 * and snapshots, run the helper against a temporary repoRoot, and assert
 * the on-disk shape is exactly what the static SEO build expects.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Timestamp } from 'firebase-admin/firestore';
import { ordinaryTrafficRun, snapshotBorderWaitFiles } from '../scripts/snapshot-border-wait-history.mjs';

interface CurrentDocData {
  waitTimeMinutes: number;
  approachMinutes: number | null;
  totalCrossingMinutes: number | null;
  status: 'green' | 'yellow' | 'red' | null;
  crossingProvider?: string;
  approachProvider?: string;
  waitQuality?: string;
  source: string;
  direction?: 'IT → CH' | 'CH → IT' | 'Entrambi' | null;
  lastUpdate: { toDate: () => Date };
}

interface HistorySnapshotData {
  hour: number;
  crossingProvider?: string;
  approachProvider?: string;
  approachMinutes?: number;
  waitQuality?: string;
  waitTimeMinutes: number;
}

/**
 * Minimal stand-in for the firestore client surface that
 * `snapshotBorderWaitFiles` uses. Only the methods/fields actually exercised
 * by the helper are implemented.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildMockDb(opts: {
  current: Record<string, CurrentDocData>;
  history: Record<string, Record<string, HistorySnapshotData>>;
  writeTimes?: Record<string, Timestamp>;
}): any {
  const collection = (name: string) => {
    if (name === 'trafficCurrent') {
      return {
        get: async () => ({
          forEach: (cb: (doc: { id: string; data: () => CurrentDocData; updateTime?: Timestamp }) => void) => {
            for (const [id, data] of Object.entries(opts.current)) {
              cb({ id, data: () => data, updateTime: opts.writeTimes?.[id] });
            }
          },
        }),
      };
    }
    if (name === 'trafficHistory') {
      return {
        doc: (slug: string) => ({
          collection: (sub: string) => {
            if (sub !== 'snapshots') throw new Error(`unexpected subcollection ${sub}`);
            const snapshots = opts.history[slug] ?? {};
            return {
              where: () => ({
                where: () => ({
                  get: async () => ({
                    forEach: (cb: (doc: { id: string; data: () => HistorySnapshotData }) => void) => {
                      for (const [id, data] of Object.entries(snapshots)) {
                        cb({ id, data: () => data });
                      }
                    },
                  }),
                }),
              }),
            };
          },
        }),
      };
    }
    throw new Error(`unexpected collection ${name}`);
  };

  return { collection };
}

// Pick the Tuesday of the current UTC week, independent of the machine date.
const slot = new Date();
slot.setUTCDate(slot.getUTCDate() - ((slot.getUTCDay() + 5) % 7));
slot.setUTCHours(5, 0, 0, 0);
const measurementStartedAt = new Date(slot.getTime() + 60_000);
const runEnv = {
  TRAFFIC_COLLECTION_SLOT_UTC: slot.toISOString(),
  GITHUB_RUN_ID: '123',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_SHA: 'b'.repeat(40),
};

describe('ordinaryTrafficRun', () => {
  it('uses the actual checkout and distinguishes workflow reruns', () => {
    const first = ordinaryTrafficRun(runEnv, measurementStartedAt, () => 'a'.repeat(40));
    const retry = ordinaryTrafficRun({ ...runEnv, GITHUB_RUN_ATTEMPT: '2' }, measurementStartedAt, () => 'c'.repeat(40));
    expect(first).toEqual({
      slotUtc: slot.toISOString(),
      runId: '123',
      runAttempt: '1',
      sourceSha: 'a'.repeat(40),
      measurementStartedAt: measurementStartedAt.toISOString(),
    });
    expect(retry).toEqual({ ...first, runAttempt: '2', sourceSha: 'c'.repeat(40) });
  });

  it.each([
    '',
    slot.toISOString().replace('.000Z', 'Z'),
    new Date(slot.getTime() + 500).toISOString(),
    new Date(slot.getTime() - 60 * 60_000).toISOString(),
    new Date(slot.getTime() + 60 * 60_000).toISOString(),
  ])('omits absent, invalid or future slots (%s) without reading Git', (input) => {
    const readHead = vi.fn();
    expect(ordinaryTrafficRun({ ...runEnv, TRAFFIC_COLLECTION_SLOT_UTC: input }, measurementStartedAt, readHead)).toBeNull();
    expect(readHead).not.toHaveBeenCalled();
  });
});

describe('snapshotBorderWaitFiles', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'border-wait-helper-'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it.each(['matching', 'other write', 'missing crossing', 'manual'] as const)(
    'attributes the same batch in both mirrors only when proven (%s)',
    async (scenario) => {
      const lastUpdate = measurementStartedAt.toISOString();
      const expectedWrite = new Timestamp(Math.floor(measurementStartedAt.getTime() / 1000), 1);
      const otherWrite = new Timestamp(expectedWrite.seconds, 2);
      const slug = 'chiasso-brogeda';
      const db = buildMockDb({
        current: {
          [slug]: {
            waitTimeMinutes: 0,
            approachMinutes: null,
            totalCrossingMinutes: null,
            status: 'green',
            source: 'tomtom',
            crossingProvider: 'tomtom',
            waitQuality: 'live',
            lastUpdate: { toDate: () => measurementStartedAt },
          },
        },
        writeTimes: { [slug]: scenario === 'other write' ? otherWrite : expectedWrite },
        history: {},
      });
      const writeTimes = new Map([[slug, expectedWrite]]);
      if (scenario === 'missing crossing') writeTimes.set('gaggiolo', expectedWrite);
      const run = ordinaryTrafficRun(runEnv, measurementStartedAt, () => 'a'.repeat(40));
      const result = await snapshotBorderWaitFiles(db, {
        repoRoot: tmpRoot,
        prune: false,
        observation: scenario === 'manual' ? undefined : {
          batch: { lastUpdate, writeTimes },
          collected: writeTimes.size,
          run,
        },
      });
      const source = fs.readFileSync(result.currentPath, 'utf-8');
      expect(source).toBe(fs.readFileSync(result.publicCurrentPath, 'utf-8'));
      const snapshot = JSON.parse(source);
      expect(snapshot.perCrossing[slug].lastUpdate).toBe(lastUpdate);
      if (scenario === 'matching') {
        expect(snapshot.collectionRun).toEqual({ ...run, batchLastUpdate: lastUpdate });
      } else {
        expect(snapshot).not.toHaveProperty('collectionRun');
      }
    },
  );

  it('writes border-wait-current.json with the documented shape', async () => {
    const lastUpdate = new Date('2026-04-29T07:00:00.000Z');
    const db = buildMockDb({
      current: {
        'chiasso-brogeda': {
          waitTimeMinutes: 12,
          approachMinutes: 3,
          totalCrossingMinutes: 15,
          status: 'red',
          crossingProvider: 'tomtom',
          approachProvider: 'here',
          waitQuality: 'live',
          source: 'tomtom',
          // Legacy Firestore documents may still carry the former derived
          // field; the mirror must not preserve or expose it.
          direction: 'IT → CH',
          lastUpdate: { toDate: () => lastUpdate },
        },
      },
      history: {},
    });

    const result = await snapshotBorderWaitFiles(db, {
      repoRoot: tmpRoot,
      today: '2026-04-29',
      prune: false,
    });

    expect(result.slugs).toEqual(['chiasso-brogeda']);
    expect(result.currentPath).toBe(path.join(tmpRoot, 'data', 'border-wait-current.json'));

    const current = JSON.parse(fs.readFileSync(result.currentPath, 'utf-8'));
    expect(current.updatedAt).toBe(lastUpdate.toISOString());
    expect(current.perCrossing['chiasso-brogeda']).toMatchObject({
      waitTimeMinutes: 12,
      approachMinutes: 3,
      totalCrossingMinutes: 15,
      status: 'red',
      waitQuality: 'live',
      source: 'tomtom',
      lastUpdate: lastUpdate.toISOString(),
    });
    expect(current.perCrossing['chiasso-brogeda']).not.toHaveProperty('direction');
  });

  it('writes today\'s history file with 24 hour buckets per crossing', async () => {
    const db = buildMockDb({
      current: {
        'chiasso-brogeda': {
          waitTimeMinutes: 5,
          approachMinutes: null,
          totalCrossingMinutes: null,
          status: 'green',
          source: 'tomtom',
          lastUpdate: { toDate: () => new Date('2026-04-29T07:00:00.000Z') },
        },
      },
      history: {
        'chiasso-brogeda': {
          // Two samples in hour 7 → avg should be 30
          '1': { hour: 7, waitTimeMinutes: 20, crossingProvider: 'tomtom', approachProvider: 'here', approachMinutes: 0, waitQuality: 'live' },
          '2': { hour: 7, waitTimeMinutes: 40, crossingProvider: 'tomtom', approachProvider: 'here', approachMinutes: 0, waitQuality: 'live' },
          '4': { hour: 7, waitTimeMinutes: 999 },
          '5': { hour: 7, waitTimeMinutes: 0, crossingProvider: 'tomtom', waitQuality: 'live' },
          '3': { hour: 9, waitTimeMinutes: 10, crossingProvider: 'tomtom', approachProvider: 'here', approachMinutes: 0, waitQuality: 'live' },
        },
      },
    });

    const result = await snapshotBorderWaitFiles(db, {
      repoRoot: tmpRoot,
      today: '2026-04-29',
      prune: false,
    });

    expect(result.dayFile).toBe(
      path.join(tmpRoot, 'data', 'border-wait-history', '2026-04-29.json'),
    );

    const day = JSON.parse(fs.readFileSync(result.dayFile, 'utf-8'));
    expect(day.date).toBe('2026-04-29');
    const buckets = day.perCrossing['chiasso-brogeda'];
    expect(Array.isArray(buckets)).toBe(true);
    expect(buckets).toHaveLength(24);
    expect(buckets[7]).toEqual({
      min: 20, avg: 30, max: 40, samples: 2, waitQuality: 'live',
      providerSamples: { tomtom: 2 }, approachProviderSamples: { here: 2 },
    });
    expect(buckets[9]).toEqual({
      min: 10, avg: 10, max: 10, samples: 1, waitQuality: 'live',
      providerSamples: { tomtom: 1 }, approachProviderSamples: { here: 1 },
    });
    expect(buckets[0]).toBeNull();
    expect(buckets[23]).toBeNull();
  });

  it('prune option removes history files older than the retention window', async () => {
    const db = buildMockDb({ current: {}, history: {} });
    const historyDir = path.join(tmpRoot, 'data', 'border-wait-history');
    fs.mkdirSync(historyDir, { recursive: true });
    // 200 days ago → should be pruned at default 90d retention.
    const oldDate = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const oldFile = path.join(historyDir, `${oldDate}.json`);
    fs.writeFileSync(oldFile, '{}', 'utf-8');

    await snapshotBorderWaitFiles(db, {
      repoRoot: tmpRoot,
      today: '2026-04-29',
      // prune defaults to true (90 days); explicit for clarity
      prune: true,
    });

    expect(fs.existsSync(oldFile)).toBe(false);
  });

  it('prune: false keeps stale history files in place', async () => {
    const db = buildMockDb({ current: {}, history: {} });
    const historyDir = path.join(tmpRoot, 'data', 'border-wait-history');
    fs.mkdirSync(historyDir, { recursive: true });
    const oldDate = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const oldFile = path.join(historyDir, `${oldDate}.json`);
    fs.writeFileSync(oldFile, '{}', 'utf-8');

    await snapshotBorderWaitFiles(db, {
      repoRoot: tmpRoot,
      today: '2026-04-29',
      prune: false,
    });

    expect(fs.existsSync(oldFile)).toBe(true);
  });
});
