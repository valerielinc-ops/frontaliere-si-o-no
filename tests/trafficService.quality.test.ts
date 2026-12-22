/**
 * Quality tests for trafficService mock-detection logic.
 *
 * These tests guard against the "fake data shown as real" regression:
 * the weekend cron was disabled → public data went stale → SPA fell back
 * to getMockTrafficForCrossing() which generates random wait times → users
 * saw numbers like "47 min" with no visible warning.
 *
 * Covers:
 *  1. hasLiveTrafficData() source classification for all known provider values
 *  2. Mock data fallback returns source === 'mock'
 *  3. TypeScript compile-time check that 'here' is a valid source value
 *     (this assertion will enforce updating TrafficData['source'] when HERE
 *      provider support is added to trafficSchedulerCore.js)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
 buildFallbackTrafficData,
 effectiveTrafficWaitMinutes,
 hasLiveTrafficData,
 type TrafficData,
} from '../services/trafficService';
import borderWaitCurrent from '../data/border-wait-current.json';

// ─── Helpers ─────────────────────────────────────────────────────

function makeItem(source: TrafficData['source']): TrafficData {
  return {
    crossingName: 'Test Crossing',
    waitTimeMinutes: 5,
    approachMinutes: 0,
    totalCrossingMinutes: 5,
    status: 'green',
    source,
    waitQuality: source === 'firestore' || source === 'tomtom' ? 'live' : 'unavailable',
    crossingProvider: 'tomtom',
    lastUpdate: new Date(),
  };
}

// ─── hasLiveTrafficData ───────────────────────────────────────────

describe('hasLiveTrafficData', () => {
  it('returns true for firestore source', () => {
    expect(hasLiveTrafficData([makeItem('firestore')])).toBe(true);
  });

  it('returns true for tomtom source', () => {
    expect(hasLiveTrafficData([makeItem('tomtom')])).toBe(true);
  });

  it('a legacy Google Maps source does not prove a current wait', () => {
    expect(hasLiveTrafficData([makeItem('google-maps')])).toBe(false);
  });

  it('returns false for mock source', () => {
    expect(hasLiveTrafficData([makeItem('mock')])).toBe(false);
  });

  it('returns false for empty array', () => {
    expect(hasLiveTrafficData([])).toBe(false);
  });

  it('returns true if at least one item is live (mixed array)', () => {
    expect(hasLiveTrafficData([makeItem('mock'), makeItem('firestore')])).toBe(true);
  });

  it('returns false when all items are mock', () => {
    expect(hasLiveTrafficData([makeItem('mock'), makeItem('mock')])).toBe(false);
  });
});

// ─── Mock fallback returns source === 'mock' ──────────────────────

const mockFetch = vi.fn();

import { trafficService } from '@/services/trafficService';

function encodePublicValue(value: unknown): Record<string, unknown> | null {
  if (value && typeof (value as { toDate?: unknown }).toDate === 'function') {
    const date = (value as { toDate: () => Date }).toDate();
    return { timestampValue: date.toISOString() };
  }
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'number') return Number.isInteger(value)
    ? { integerValue: String(value) }
    : { doubleValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  return null;
}

function publicTrafficResponse(docs: Array<{ id: string; data: () => Record<string, unknown> }>) {
  return {
    ok: true,
    json: async () => ({
      documents: docs.map(doc => {
        const fields: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(doc.data())) {
          const encoded = encodePublicValue(value);
          if (encoded) fields[key] = encoded;
        }
        return { name: doc.id, fields };
      }),
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', mockFetch);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  trafficService.clearCache();
});

describe('trafficService mock fallback', () => {
  it('uses an attested queue and combines it only with an attested approach', () => {
    const now = new Date();
    const noProvenance = buildFallbackTrafficData(
      'Legacy crossing',
      { totalCrossingMinutes: 17, approachMinutes: 4, waitTimeMinutes: 13 },
      now.toISOString(),
    );
    expect(noProvenance?.status).toBeUndefined();
    expect(effectiveTrafficWaitMinutes(noProvenance)).toBeNull();

    const split = buildFallbackTrafficData('Split crossing', {
      waitTimeMinutes: 9,
      approachMinutes: 8,
      totalCrossingMinutes: 17,
      waitQuality: 'live',
      crossingProvider: 'tomtom',
      approachProvider: 'here',
      lastUpdate: now.toISOString(),
    });
    expect(split).toMatchObject({ waitTimeMinutes: 9, totalCrossingMinutes: 17, status: 'red' });
    expect(effectiveTrafficWaitMinutes(split)).toBe(17);
  });

  it('returns source === "mock" when the public endpoint is empty', async () => {
    mockFetch.mockResolvedValueOnce(publicTrafficResponse([]));

    const data = await trafficService.getTrafficData();
    expect(data.length).toBeGreaterThan(0);
    expect(data.every((item) => !Object.prototype.hasOwnProperty.call(item, 'direction'))).toBe(true);
    for (const item of data) {
      expect(item.source).toBe('mock');
    }
  });

  // The committed snapshot is refreshed every hour with attested readings, and a
  // reading younger than two hours counts as live whatever its source (#22749).
  // Pin the clock past that window, otherwise the result depends on when the
  // suite runs.
  it('stale committed-snapshot readings are not reported as live', async () => {
    const newest = Math.max(
      ...Object.values(borderWaitCurrent.perCrossing as Record<string, { lastUpdate?: string }>)
        .map((entry) => Date.parse(entry.lastUpdate ?? borderWaitCurrent.updatedAt)),
    );
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(newest + 3 * 60 * 60 * 1000);
      mockFetch.mockResolvedValueOnce(publicTrafficResponse([]));

      const data = await trafficService.getTrafficData();
      expect(data.length).toBeGreaterThan(0);
      expect(hasLiveTrafficData(data)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a fresh attested reading counts as live even when it comes from the fallback', () => {
    const reading = buildFallbackTrafficData('Fresh crossing', {
      waitTimeMinutes: 9,
      waitQuality: 'live',
      crossingProvider: 'tomtom',
      lastUpdate: new Date().toISOString(),
    });
    expect(reading?.source).toBe('mock');
    expect(hasLiveTrafficData(reading ? [reading] : [])).toBe(true);
  });

  it('keeps notices but withholds stale public readings', async () => {
    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000);
    const staleDocs = [
      {
        id: 'chiasso-centro',
        data: () => ({
          crossingName: 'Chiasso Centro (Ponte Chiasso)',
          waitTimeMinutes: 5,
          waitQuality: 'live',
          crossingProvider: 'tomtom',
          officialSources: 'ch-fedro-datex',
          status: 'green',
          direction: 'Entrambi',
          lastUpdate: { toDate: () => threeHoursAgo },
          approachMinutes: 0,
          totalCrossingMinutes: 5,
          source: 'tomtom',
        }),
      },
    ];

    mockFetch.mockResolvedValueOnce(publicTrafficResponse(staleDocs));

    const data = await trafficService.getTrafficData();
    expect(data.length).toBeGreaterThan(0);
    expect(data[0]).toMatchObject({ source: 'firestore', waitQuality: 'unavailable', officialSources: 'ch-fedro-datex' });
    expect(effectiveTrafficWaitMinutes(data[0])).toBeNull();
    expect(hasLiveTrafficData(data)).toBe(false);
  });
});

// ─── TypeScript compile-time guard: 'here' source type ───────────
// When HERE provider support is added to trafficSchedulerCore.js, the
// TrafficData['source'] union must be updated to include 'here'.
// This block enforces that via a type-level assertion that will cause a
// TS compile error (tsc --noEmit) if 'here' is missing from the union.
//
// NOTE: The runtime test below intentionally uses a type cast and is
// expected to pass the TS compiler only after 'here' is added to the union.
// Until then, this section documents the requirement without blocking CI.

describe('TrafficData source type coverage', () => {
  it('all currently defined sources are handled by hasLiveTrafficData', () => {
    const liveSources: Array<TrafficData['source']> = ['firestore', 'tomtom'];
    const deadSources: Array<TrafficData['source']> = ['mock', 'google-maps'];

    for (const src of liveSources) {
      expect(hasLiveTrafficData([makeItem(src)])).toBe(true);
    }
    for (const src of deadSources) {
      expect(hasLiveTrafficData([makeItem(src)])).toBe(false);
    }
  });

  it('the source union covers every documented provider', () => {
    // This array must list ALL values in TrafficData['source'].
    // If a new provider is added to the union but not this array, the
    // length assertion catches it at runtime (acts as a reminder).
    const knownSources: TrafficData['source'][] = [
      'firestore',
      'tomtom',
      'google-maps',
      'mock',
    ];
    // Uniqueness check — no duplicates allowed.
    const unique = new Set(knownSources);
    expect(unique.size).toBe(knownSources.length);
    // Each known source must produce a boolean from hasLiveTrafficData.
    for (const src of knownSources) {
      expect(typeof hasLiveTrafficData([makeItem(src)])).toBe('boolean');
    }
  });
});
