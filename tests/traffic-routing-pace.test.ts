import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  remainingCollectionSlots,
  routedCrossingAllowance,
  selectRoutedCrossings,
} from '../functions/src/lib/trafficRoutingPace.js';
import { BORDER_CROSSINGS, runTrafficCollection } from '../functions/src/trafficSchedulerCore.js';

const { reserveRequest, readUsage, batchSet } = vi.hoisted(() => ({
  reserveRequest: vi.fn(),
  readUsage: vi.fn(),
  batchSet: vi.fn(),
}));
vi.mock('../functions/src/trafficProviderMesh.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../functions/src/trafficProviderMesh.js')>(),
  reserveTrafficProviderRequest: reserveRequest,
  readTrafficProviderUsage: readUsage,
}));
vi.mock('firebase-admin/app', () => ({ getApps: () => [{}], getApp: () => ({}) }));
vi.mock('firebase-admin/firestore', () => {
  const ref = { collection: () => ref, doc: () => ref };
  return {
    getFirestore: () => ({ ...ref, batch: () => ({ set: batchSet, commit: vi.fn() }) }),
    Timestamp: { now: () => ({ toDate: () => new Date() }) },
  };
});

const lastDayEvening = new Date('2026-12-31T17:00:00Z');

describe('TomTom routing pace', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    reserveRequest.mockReset();
    readUsage.mockReset();
    batchSet.mockClear();
  });

  it('counts the current run plus the calendar slots left in the UTC month', () => {
    expect(remainingCollectionSlots(lastDayEvening)).toBe(1);
    // Thursday 31-12 05:00: 05, 06, 07, 11, 14, 15, 16, 17.
    expect(remainingCollectionSlots(new Date('2026-12-31T05:06:00Z'))).toBe(8);
  });

  it('divides what is left by the slots left, two requests per crossing', () => {
    const now = new Date('2026-12-31T05:00:00Z');
    expect(routedCrossingAllowance({ budget: 18_000, used: 17_200, now })).toBe(50);
    expect(routedCrossingAllowance({ budget: 18_000, used: 17_996, now })).toBe(1);
    expect(routedCrossingAllowance({ budget: 18_000, used: 17_999, now })).toBe(0);
  });

  it('serves the busiest Ticino crossings first, then Ticino, then the rest', () => {
    const names = [...selectRoutedCrossings(BORDER_CROSSINGS, 40)];
    expect(names.slice(0, 3)).toEqual([
      'Chiasso Centro (Ponte Chiasso)', 'Chiasso-Brogeda', 'Gaggiolo (Cantello-Stabio)',
    ]);
    const ticino = BORDER_CROSSINGS.filter((crossing) => crossing.canton === 'TI');
    expect(ticino.every((crossing) => names.includes(crossing.name))).toBe(true);
    expect(names).toHaveLength(40);
  });

  it('rotates the other cantons so that none stays unmeasured', () => {
    const measured = new Set<string>();
    for (let turn = 200; turn > 190; turn--) {
      const routed = selectRoutedCrossings(BORDER_CROSSINGS, 43, turn);
      expect(routed.size).toBe(43);
      for (const crossing of BORDER_CROSSINGS) {
        if (crossing.canton === 'TI') expect(routed.has(crossing.name)).toBe(true);
      }
      routed.forEach((name) => measured.add(String(name)));
    }
    expect(measured.size).toBe(BORDER_CROSSINGS.length);
  });

  it('does not publish when the routed crossings fail, however many were paced out', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(lastDayEvening);
    readUsage.mockResolvedValue({ used: 17_980, budget: 18_000 });
    reserveRequest.mockResolvedValue({ allowed: true });
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      // The preflight answers, then every routed request fails.
      calls += 1;
      return calls === 1
        ? { ok: true, json: async () => ({ routes: [{ summary: { travelTimeInSeconds: 180, trafficDelayInSeconds: 60 } }] }) }
        : { ok: false, status: 503, text: async () => 'unavailable' };
    }));

    const collection = runTrafficCollection({ tomtomApiKey: 'tomtom-key', routingMeasurementAt: lastDayEvening });
    const [outcome] = await Promise.all([collection, vi.runAllTimersAsync()]);

    expect(outcome).toMatchObject({ persisted: false });
    expect(batchSet).not.toHaveBeenCalled();
  });

  it('spends requests only within the allowance and publishes the rest as unavailable', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(lastDayEvening);
    readUsage.mockResolvedValue({ used: 17_980, budget: 18_000 });
    reserveRequest.mockResolvedValue({ allowed: true });
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => ({
      ok: true,
      json: async () => (String(url).includes('/traffic/services/')
        ? { flowSegmentData: { currentSpeed: 60, freeFlowSpeed: 60, confidence: 1 } }
        : { routes: [{ summary: { travelTimeInSeconds: 180, trafficDelayInSeconds: 60 } }] }),
    })));

    const collection = runTrafficCollection({
      tomtomApiKey: 'tomtom-key',
      hereApiKey: 'here-key',
      routingMeasurementAt: lastDayEvening,
    });
    const [outcome] = await Promise.all([collection, vi.runAllTimersAsync()]);

    expect(outcome).toMatchObject({
      collected: BORDER_CROSSINGS.length, errors: 0, persisted: true, paced: BORDER_CROSSINGS.length - 10,
    });
    const routing = reserveRequest.mock.calls.filter(([, operation]) => operation === 'route');
    expect(routing).toHaveLength(20);
    expect(routing.every(([provider]) => provider === 'tomtom')).toBe(true);
    // Each crossing writes the current document first, then the history one.
    const published = batchSet.mock.calls.filter((_call, index) => index % 2 === 0).map(([, doc]) => doc);
    expect(published.filter((doc) => doc.waitQuality === 'live')).toHaveLength(10);
    expect(published.find((doc) => doc.crossingName === 'Sempione (Iselle-Gondo)')).toMatchObject({
      waitTimeMinutes: null,
      approachMinutes: null,
      status: null,
      waitQuality: 'unavailable',
      source: null,
      crossingProvider: null,
    });
  });
});
