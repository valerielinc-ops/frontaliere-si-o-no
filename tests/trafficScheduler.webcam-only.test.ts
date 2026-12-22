/**
 * Tests for the webcam-only collection fallback in
 * functions/src/trafficSchedulerCore.js.
 *
 * Why this exists:
 * The HERE free-tier monthly budget guard returns early from
 * runTrafficCollection WITHOUT running the per-crossing loop once the budget is
 * exhausted, freezing data/border-wait-current.json for the rest of the month
 * and forcing the SPA onto its statistical mock. runWebcamOnlyCollection closes
 * that gap: it derives a PRIMARY wait estimate from the FREE road-facing webcams
 * and persists it through the SAME Firestore path the normal collection uses, so
 * the on-disk JSON mirror (scripts/collect-traffic.mjs) refreshes off it.
 *
 * Covers:
 *  1. runWebcamOnlyCollection — produces source:'webcam' results for
 *     good-visibility crossings, skips night/poor/no-feed, persists via
 *     saveTrafficToFirestore, derives status from the estimated minutes.
 *  2. runTrafficCollection — routes to the webcam-only fallback when the HERE
 *     budget is exhausted, and when no routing provider is configured; preserves
 *     the original skip-and-return-0 behavior when webcam analysis is disabled.
 *
 * All network/sharp/Firestore I/O is mocked — NO real fetches, NO real DB.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import geometryDataset from '../data/border-routing-geometry.json';

// ─── firebase-admin v14 modular mocks ─────────────────────────────
// Captures every saveTrafficToFirestore write (trafficCurrent + trafficHistory)
// and serves a controllable HERE-budget transaction document. Pure in-memory;
// no real Firestore connection.

const { adminState, firestore, Timestamp } = vi.hoisted(() => {
  const adminState = {
    // Records pushed to saveTrafficToFirestore via batch.set on trafficCurrent.
    savedCurrent: [] as Array<Record<string, unknown>>,
    // Records pushed to the append-only trafficHistory snapshots.
    savedHistory: [] as Array<Record<string, unknown>>,
    // Controls reserveHereTransactionBudget: { month, count } stored doc.
    budgetDoc: undefined as { month?: string; count?: number } | undefined,
    trafficBudgets: new Map<string, { month?: string; period?: string; count?: number | string }>(),
  };
  const Timestamp = { now: () => {
    const now = new Date();
    return { __ts: now.getTime(), toDate: () => now };
  } };
  const firestore = {
      // saveTrafficToFirestore: db.batch() then batch.set(currentRef|historyRef)
      batch: () => {
        const writes: { writeTime: string }[] = [];
        return {
          set: (ref: { __collection?: string; __id?: string }, data: Record<string, unknown>) => {
            writes.push({ writeTime: ref.__collection + '/' + ref.__id });
            if (ref.__collection === 'trafficCurrent') {
              adminState.savedCurrent.push(data);
            }
            if (ref.__collection === 'trafficHistorySnapshot') {
              adminState.savedHistory.push(data);
            }
          },
          commit: async () => writes,
        };
      },
      // reserveHereTransactionBudget: db.collection('meta').doc(...).
      // saveTrafficToFirestore: db.collection('trafficCurrent'|'trafficHistory').
      collection: (name: string) => ({
        doc: (id: string) => ({
          path: `${name}/${id}`,
          __collection: name,
          __id: id,
          // trafficHistory chains .collection('snapshots').doc(id)
          collection: () => ({ doc: () => ({ __collection: 'trafficHistorySnapshot', __id: id }) }),
        }),
      }),
      runTransaction: async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          get: async (ref: { __id: string }) => {
            const data = ref.__id === 'hereTransactionBudget'
              ? adminState.budgetDoc
              : adminState.trafficBudgets.get(ref.__id);
            return { exists: data !== undefined, data: () => data };
          },
          set: (ref: { __id: string }, data: { month?: string; period?: string; count?: number }) => {
            if (ref?.__id === 'hereTransactionBudget') {
              adminState.budgetDoc = { month: data.month, count: data.count };
            } else if (ref.__id.includes('tomtom')) {
              adminState.trafficBudgets.set(ref.__id, data);
            }
          },
        }),
  };
  return { adminState, firestore, Timestamp };
});

vi.mock('firebase-admin/app', () => ({
  applicationDefault: vi.fn(() => ({})),
  getApp: vi.fn(() => ({})),
  getApps: vi.fn(() => [{}]),
  initializeApp: vi.fn(),
}));

vi.mock('firebase-admin/firestore', () => ({
  getFirestore: vi.fn(() => firestore),
  Timestamp,
}));

vi.mock('firebase-admin', () => {
  return {
    default: {
      apps: [{}], // pretend an app already exists → ensureAdminApp() no-ops
      initializeApp: vi.fn(),
      credential: { applicationDefault: vi.fn() },
      firestore,
    },
  };
});

// ─── webcam module mock ───────────────────────────────────────────
// Maps a crossing slug → its aggregated verdict. Anything not in the map
// returns null (crossing has no CV feed), matching analyzeWebcamForCrossing.

const { webcamBySlug } = vi.hoisted(() => ({
  webcamBySlug: new Map<string, unknown>(),
}));

vi.mock('../scripts/analyze-webcam-frame.mjs', () => ({
  // An `Error` value in the map makes the analysis THROW for that crossing,
  // which is the only path that increments `errors` in
  // runWebcamOnlyCollection() — a crossing with no camera is skipped, not
  // failed. Needed to exercise the publishability ceiling on this path.
  analyzeWebcamForCrossing: vi.fn(async (slug: string) => {
    const verdict = webcamBySlug.get(slug);
    if (verdict instanceof Error) throw verdict;
    return webcamBySlug.has(slug) ? verdict : null;
  }),
}));

// ─── helpers ──────────────────────────────────────────────────────

import { slugifyCrossingName, BORDER_CROSSINGS } from '../functions/src/borderCrossingsData.js';

interface CrossingResult {
  crossingName: string;
  waitTimeMinutes: number;
  approachMinutes: number;
  totalCrossingMinutes: number;
  status: string;
  source: string;
}

interface CollectionResult {
  persisted?: boolean;
  collected: number;
  errors: number;
  source?: string;
  skipped?: string;
}

type CoreModule = {
  runWebcamOnlyCollection: (options?: Record<string, unknown>) => Promise<CollectionResult>;
  runTrafficCollection: (options?: Record<string, unknown>) => Promise<CollectionResult>;
};

function resetState() {
  adminState.savedCurrent.length = 0;
  adminState.savedHistory.length = 0;
  adminState.budgetDoc = undefined;
  adminState.trafficBudgets.clear();
  webcamBySlug.clear();
}

beforeEach(() => {
  vi.resetModules();
  resetState();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('saveTrafficToFirestore shadow history', () => {
  it('pairs the receipt only with the corresponding current writes', async () => {
    const { saveTrafficToFirestore } = await import('../functions/src/trafficSchedulerCore.js');
    const onBatchCommitted = vi.fn();
    await saveTrafficToFirestore([
      { crossingName: 'Chiasso-Brogeda' },
      { crossingName: 'Gaggiolo' },
    ], onBatchCommitted);
    expect(onBatchCommitted).toHaveBeenCalledTimes(1);
    expect(onBatchCommitted).toHaveBeenCalledWith({
      lastUpdate: expect.any(String),
      writeTimes: new Map([
        ['chiasso-brogeda', 'trafficCurrent/chiasso-brogeda'],
        ['gaggiolo', 'trafficCurrent/gaggiolo'],
      ]),
    });
  });

  it('keeps baseline observations out of the current public document', async () => {
    const { saveTrafficToFirestore } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as { saveTrafficToFirestore: (results: Array<Record<string, unknown>>) => Promise<void> };

    const observations = [{
      crossingName: 'Chiasso-Brogeda',
      provider: 'tomtom',
      providerWaitMinutes: 6,
      feedKey: '03.3S',
      vehicleCount: 4,
      congestionScore: 0.5,
      observedAt: '2026-10-15T06:00:00.000Z',
      incrementalPaidRequests: 0,
    }];
    await saveTrafficToFirestore([{
      crossingName: 'Chiasso-Brogeda',
      waitTimeMinutes: 6,
      approachMinutes: 0,
      totalCrossingMinutes: 6,
      status: 'yellow',
      source: 'tomtom',
      webcamBaselineObservations: observations,
    }]);

    expect(adminState.savedCurrent[0]).not.toHaveProperty('webcamBaselineObservations');
    expect(adminState.savedHistory[0]?.webcamBaselineObservations).toEqual(observations);
  });
});

// ─── runWebcamOnlyCollection ──────────────────────────────────────

describe('runWebcamOnlyCollection', () => {
  /**
   * Reviewer finding on PR #9143 L995: the publishability ceiling was applied
   * on the provider-mesh path only, so the webcam path — the one the scheduled
   * workflow actually falls back to (`ENABLE_WEBCAM_ANALYSIS: '1'`) — could
   * still write a mixed fresh/stale snapshot to Firestore while the collector
   * exited non-zero. Both paths now share persistIfPublishable().
   */
  it('does not persist a snapshot when more than half the analysed crossings failed', async () => {
    const good = BORDER_CROSSINGS.slice(0, 2);
    const broken = BORDER_CROSSINGS.slice(2, 9); // 7 throws vs 2 successes = 78% failure
    for (const crossing of good) {
      webcamBySlug.set(slugifyCrossingName(crossing.name), {
        congestionScore: 0.85,
        queueDetected: true,
        visibility: 'good',
        feeds: ['02.0N'],
      });
    }
    for (const crossing of broken) {
      webcamBySlug.set(slugifyCrossingName(crossing.name), new Error('frame fetch failed'));
    }

    const { runWebcamOnlyCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    const result = await runWebcamOnlyCollection({ enableWebcam: true });

    expect(result.collected).toBe(2);
    expect(result.errors).toBe(7);
    // The two readings exist, but publishing them would leave trafficCurrent
    // fresh for 2 slugs and months old for the rest, with nothing marking it.
    expect(result.persisted).toBe(false);
    expect(adminState.savedCurrent).toHaveLength(0);
  });

  it('still persists when the failure share stays under the ceiling', async () => {
    const good = BORDER_CROSSINGS.slice(0, 5);
    const broken = BORDER_CROSSINGS.slice(5, 9); // 4 throws vs 5 successes = 44%
    for (const crossing of good) {
      webcamBySlug.set(slugifyCrossingName(crossing.name), {
        congestionScore: 0.85,
        queueDetected: true,
        visibility: 'good',
        feeds: ['02.0N'],
      });
    }
    for (const crossing of broken) {
      webcamBySlug.set(slugifyCrossingName(crossing.name), new Error('frame fetch failed'));
    }

    const { runWebcamOnlyCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    const result = await runWebcamOnlyCollection({ enableWebcam: true });

    expect(result.collected).toBe(5);
    expect(result.errors).toBe(4);
    expect(result.persisted).toBe(true);
    expect(adminState.savedCurrent).toHaveLength(5);
  });

  it('produces source:"webcam" results for good-visibility crossings and persists them', async () => {
    const first = BORDER_CROSSINGS[0];
    const second = BORDER_CROSSINGS[1];
    webcamBySlug.set(slugifyCrossingName(first.name), {
      congestionScore: 0.85, // heavy → 22 min → red
      queueDetected: true,
      visibility: 'good',
      feeds: ['02.0N'],
    });
    webcamBySlug.set(slugifyCrossingName(second.name), {
      congestionScore: 0.45, // light → 8 min → yellow
      queueDetected: true,
      visibility: 'good',
      feeds: ['01.2S'],
    });

    const { runWebcamOnlyCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    const result = await runWebcamOnlyCollection({ enableWebcam: true });

    expect(result.collected).toBe(2);
    expect(result.errors).toBe(0);
    expect(result.source).toBe('webcam-only');

    // Both crossings persisted via the normal Firestore path.
    expect(adminState.savedCurrent).toHaveLength(2);
    const saved = adminState.savedCurrent as unknown as CrossingResult[];
    for (const r of saved) {
      expect(r.source).toBe('webcam');
      expect(r).toMatchObject({
        waitTimeMinutes: null, approachMinutes: null, totalCrossingMinutes: null,
        status: null, waitQuality: 'unavailable',
      });
      expect(r).not.toHaveProperty('direction');
    }

    const byName = new Map(saved.map((r) => [r.crossingName, r]));
    expect(byName.get(first.name)).toHaveProperty('webcamEstimateMinutes', 22);
    expect(byName.get(second.name)).toHaveProperty('webcamEstimateMinutes', 8);
  });

  it('skips crossings with no CV feed (analyzeWebcamForCrossing → null)', async () => {
    // No entries in webcamBySlug → every crossing returns null.
    const { runWebcamOnlyCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    const result = await runWebcamOnlyCollection({ enableWebcam: true });

    expect(result.collected).toBe(0);
    expect(result.errors).toBe(0);
    expect(adminState.savedCurrent).toHaveLength(0);
  });

  it('skips night and poor visibility crossings', async () => {
    const nightCrossing = BORDER_CROSSINGS[0];
    const poorCrossing = BORDER_CROSSINGS[1];
    webcamBySlug.set(slugifyCrossingName(nightCrossing.name), {
      congestionScore: null,
      queueDetected: false,
      visibility: 'night',
      feeds: [],
    });
    webcamBySlug.set(slugifyCrossingName(poorCrossing.name), {
      congestionScore: null,
      queueDetected: false,
      visibility: 'poor',
      feeds: [],
    });

    const { runWebcamOnlyCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    const result = await runWebcamOnlyCollection({ enableWebcam: true });

    expect(result.collected).toBe(0);
    expect(adminState.savedCurrent).toHaveLength(0);
  });

  it('keeps numeric-string official notices separate from attested waits', async () => {
    const crossing = BORDER_CROSSINGS[0];
    const { runWebcamOnlyCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    const result = await runWebcamOnlyCollection({
      enableWebcam: true,
      officialSignals: {
        [slugifyCrossingName(crossing.name)]: {
          queueMinutes: '12',
          approachMinutes: '4',
          queueKm: '1.5',
        },
      },
    });

    expect(result.collected).toBe(1);
    expect(result.errors).toBe(0);
    expect(adminState.savedCurrent).toHaveLength(1);
    expect(adminState.savedCurrent[0]).toMatchObject({
      crossingName: crossing.name,
      waitTimeMinutes: null,
      approachMinutes: null,
      totalCrossingMinutes: null,
      waitQuality: 'unavailable',
      officialQueueMinutes: 12,
      officialApproachMinutes: 4,
      officialQueueKm: 1.5,
      source: 'official',
    });
  });

  it('keeps a clear webcam frame from producing a green live wait', async () => {
    const crossing = BORDER_CROSSINGS[0];
    webcamBySlug.set(slugifyCrossingName(crossing.name), {
      congestionScore: 0.1, // below the 0.40 trust floor → 0 min
      queueDetected: false,
      visibility: 'good',
      feeds: ['02.0N'],
    });

    const { runWebcamOnlyCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    const result = await runWebcamOnlyCollection({ enableWebcam: true });

    expect(result.collected).toBe(1);
    const saved = adminState.savedCurrent as unknown as CrossingResult[];
    expect(saved[0]).toMatchObject({ waitTimeMinutes: null, status: null, webcamEstimateMinutes: 0 });
    expect(saved[0].source).toBe('webcam');
  });

  it('counts a thrown webcam analysis as an error and keeps going', async () => {
    const good = BORDER_CROSSINGS[0];
    webcamBySlug.set(slugifyCrossingName(good.name), {
      congestionScore: 0.7,
      queueDetected: true,
      visibility: 'good',
      feeds: ['02.0N'],
    });

    const { runWebcamOnlyCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    // Make the webcam analyzer throw for one specific crossing.
    const webcamModule = await import('../scripts/analyze-webcam-frame.mjs');
    const throwingSlug = slugifyCrossingName(BORDER_CROSSINGS[1].name);
    vi.mocked(webcamModule.analyzeWebcamForCrossing).mockImplementation(async (slug: string) => {
      if (slug === throwingSlug) throw new Error('sharp boom');
      return webcamBySlug.has(slug) ? webcamBySlug.get(slug) : null;
    });

    const result = await runWebcamOnlyCollection({ enableWebcam: true });

    // One good crossing collected, one threw → 1 error, the rest skipped.
    expect(result.collected).toBe(1);
    expect(result.errors).toBe(1);
  });
});

// ─── runTrafficCollection routing into the fallback ───────────────

describe('runTrafficCollection — routes to webcam-only fallback', () => {
  it('falls back to webcam-only when the HERE monthly budget is exhausted', async () => {
    // Pre-load the budget doc so reserveHereTransactionBudget rejects this run.
    const month = new Date()
      .toLocaleDateString('en-CA', {
        timeZone: 'Europe/Rome',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
      .slice(0, 7);
    adminState.budgetDoc = { month, count: 4500 }; // at budget → any callsThisRun > 0 rejects

    const crossing = BORDER_CROSSINGS[0];
    webcamBySlug.set(slugifyCrossingName(crossing.name), {
      congestionScore: 0.85,
      queueDetected: true,
      visibility: 'good',
      feeds: ['02.0N'],
    });

    const { runTrafficCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    const result = await runTrafficCollection({ hereApiKey: 'here-key', enableWebcam: true });

    expect(result.source).toBe('webcam-only');
    expect(result.collected).toBe(1);
    const saved = adminState.savedCurrent as unknown as CrossingResult[];
    expect(saved[0].source).toBe('webcam');
    expect(saved[0]).toMatchObject({ waitTimeMinutes: null, status: null, webcamEstimateMinutes: 22 });
  });

  it('keeps the original skip-and-return-0 behavior when webcam is disabled and budget is exhausted', async () => {
    const month = new Date()
      .toLocaleDateString('en-CA', {
        timeZone: 'Europe/Rome',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
      .slice(0, 7);
    adminState.budgetDoc = { month, count: 4500 };

    const crossing = BORDER_CROSSINGS[0];
    webcamBySlug.set(slugifyCrossingName(crossing.name), {
      congestionScore: 0.85,
      queueDetected: true,
      visibility: 'good',
      feeds: ['02.0N'],
    });

    const { runTrafficCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    const result = await runTrafficCollection({ hereApiKey: 'here-key', enableWebcam: false });

    expect(result.collected).toBe(0);
    expect(result.errors).toBe(0);
    expect(result.skipped).toBe('here-budget');
    expect(result.source).toBeUndefined();
    // Nothing persisted: the budget guard short-circuited before any webcam work.
    expect(adminState.savedCurrent).toHaveLength(0);
  });

  it('falls back to webcam-only when no routing provider key is configured', async () => {
    const crossing = BORDER_CROSSINGS[0];
    webcamBySlug.set(slugifyCrossingName(crossing.name), {
      congestionScore: 0.65, // moderate → 15 min → red (>=15)
      queueDetected: true,
      visibility: 'good',
      feeds: ['02.0N'],
    });

    const { runTrafficCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    // No routing credentials → provider is null.
    const result = await runTrafficCollection({ enableWebcam: true });

    expect(result.source).toBe('webcam-only');
    expect(result.collected).toBe(1);
    const saved = adminState.savedCurrent as unknown as CrossingResult[];
    expect(saved[0]).toMatchObject({ waitTimeMinutes: null, status: null, webcamEstimateMinutes: 15 });
  });

  it('keeps returning 0 (no webcam work) when no provider AND webcam disabled', async () => {
    const { runTrafficCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    const result = await runTrafficCollection({ enableWebcam: false });

    expect(result.collected).toBe(0);
    expect(result.errors).toBe(0);
    expect(result.source).toBeUndefined();
    expect(adminState.savedCurrent).toHaveLength(0);
  });

  it('falls back to TomTom (free tier) live routing when HERE budget is exhausted and a TomTom key is set', async () => {
    const month = new Date()
      .toLocaleDateString('en-CA', {
        timeZone: 'Europe/Rome',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
      .slice(0, 7);
    adminState.budgetDoc = { month, count: 4500 }; // HERE budget exhausted

    // Mock the TomTom routing fetch: a summary with a small traffic delay (5 min,
    // not <5, so the flow sanity check is skipped). Any non-route URL gets a benign body.
    const fetchMock = vi.fn(async (url: unknown) => {
      if (String(url).includes('calculateRoute')) {
        return {
          ok: true,
          json: async () => ({ routes: [{ summary: { travelTimeInSeconds: 600, noTrafficTravelTimeInSeconds: 300 } }] }),
        } as unknown as Response;
      }
      return { ok: true, json: async () => ({}) } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    const { runTrafficCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    // hereApiKey present (would normally win) but budget exhausted → must fall back
    // to TomTom, NOT to webcam-only or a skip. TomTom routing rate-limits itself
    // with a real 1s inter-batch setTimeout (25 crossings / batch size 2 = 12
    // delays = ~12s) to stay under the free-tier QPS cap — fake timers let this
    // real production delay resolve instantly against the fully-mocked fetch
    // below, without touching Date (the budget-month check above depends on it).
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const resultPromise = runTrafficCollection({
      hereApiKey: 'here-key',
      tomtomApiKey: 'tt-key',
      enableWebcam: false,
    });
    await vi.runAllTimersAsync();
    const result = await resultPromise;
    vi.useRealTimers();

    expect(result.skipped).toBeUndefined(); // did NOT skip the run
    expect(result.source).not.toBe('webcam-only'); // did NOT degrade to webcam-only
    expect(result.collected).toBeGreaterThan(0); // real routing collection ran
    expect(fetchMock).toHaveBeenCalled(); // TomTom routing was actually queried
    const saved = adminState.savedCurrent as Array<{ source?: string }>;
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.every((s) => s.source === 'tomtom')).toBe(true);
  });
});

// ─── runTrafficCollection — TomTom account-exhaustion fallback (#4743) ────

describe('TomTom operation budgets', () => {
  const historicalRun = new Date(Date.UTC(2026, 11, 7));
  const month = '2026-12';
  const route = 'trafficProviderQuota-tomtom-routing';
  const flow = 'trafficProviderQuota-tomtom-flow';
  const legacy = 'trafficProviderBudget-tomtom';

  beforeEach(() => {
    vi.stubEnv('TOMTOM_ROUTING_MONTHLY_BUDGET', '18000');
    vi.stubEnv('TOMTOM_FLOW_MONTHLY_BUDGET', '18000');
  });

  afterEach(() => vi.unstubAllEnvs());

  it('reserves both operation ledgers with the historical full legacy total', async () => {
    adminState.trafficBudgets.set(route, { period: month, count: 12_048 });
    adminState.trafficBudgets.set(flow, { period: month, count: 5_955 });
    adminState.trafficBudgets.set(legacy, { month, count: 18_000 });
    const { reserveTrafficProviderRequest } = await import('../functions/src/trafficProviderMesh.js');

    const results = await Promise.all([
      reserveTrafficProviderRequest('tomtom', 'route', 1, historicalRun),
      reserveTrafficProviderRequest('tomtom', 'flow', 1, historicalRun),
    ]);
    expect(results.map(({ allowed }) => allowed)).toEqual([true, true]);
    expect(adminState.trafficBudgets.get(route)?.count).toBe(12_049);
    expect(adminState.trafficBudgets.get(flow)?.count).toBe(5_956);
    expect(adminState.trafficBudgets.get(legacy)).toEqual({ month, count: 18_000 });
  });

  it('migrates a missing operation ledger conservatively and keeps the two caps independent', async () => {
    adminState.trafficBudgets.set(legacy, { month, count: '17999' });
    const { reserveTrafficProviderRequest } = await import('../functions/src/trafficProviderMesh.js');

    await expect(reserveTrafficProviderRequest('tomtom', 'route', 1, historicalRun))
      .resolves.toMatchObject({ allowed: true, periods: [{ count: 18_000 }] });
    await expect(reserveTrafficProviderRequest('tomtom', 'route', 1, historicalRun))
      .resolves.toMatchObject({ allowed: false, reason: 'quota', count: 18_000 });
    await expect(reserveTrafficProviderRequest('tomtom', 'flow', 1, historicalRun))
      .resolves.toMatchObject({ allowed: true, periods: [{ count: 18_000 }] });
    expect(adminState.trafficBudgets.get(legacy)).toEqual({ month, count: '17999' });
  });

  it('fails closed on a malformed current ledger and resets the allowance next month', async () => {
    adminState.trafficBudgets.set(legacy, { month, count: 18_000 });
    adminState.trafficBudgets.set(route, { period: month, count: 'invalid' });
    const { reserveTrafficProviderRequest } = await import('../functions/src/trafficProviderMesh.js');

    await expect(reserveTrafficProviderRequest('tomtom', 'route', 1, historicalRun))
      .resolves.toMatchObject({ allowed: false, reason: 'quota' });
    expect(adminState.trafficBudgets.get(route)?.count).toBe('invalid');
    const nextMonth = new Date(Date.UTC(2027, 0, 1));
    await expect(reserveTrafficProviderRequest('tomtom', 'route', 1, nextMonth))
      .resolves.toMatchObject({ allowed: true, periods: [{ period: '2027-01', count: 1 }] });
  });
});

describe('runTrafficCollection — TomTom account exhaustion fallback', () => {
  it('keeps collecting with TomTom routing after Flow reaches its own cap', async () => {
    const now = new Date();
    const period = now.toISOString().slice(0, 7);
    adminState.trafficBudgets.set('trafficProviderQuota-tomtom-routing', { period, count: 12_048 });
    adminState.trafficBudgets.set('trafficProviderQuota-tomtom-flow', { period, count: 18_000 });
    adminState.trafficBudgets.set('trafficProviderBudget-tomtom', { period, count: 18_000 });
    vi.stubEnv('TOMTOM_ROUTING_MONTHLY_BUDGET', '18000');
    vi.stubEnv('TOMTOM_FLOW_MONTHLY_BUDGET', '18000');
    const fetchMock = vi.fn(async (url: unknown) => {
      expect(String(url)).toContain('calculateRoute');
      return {
        ok: true,
        json: async () => ({ routes: [{ summary: { travelTimeInSeconds: 300, noTrafficTravelTimeInSeconds: 300 } }] }),
      } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);
    const { runTrafficCollection, BORDER_CROSSINGS } = await import('../functions/src/trafficSchedulerCore.js');

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      const resultPromise = runTrafficCollection({ tomtomApiKey: 'tt-key', enableWebcam: false });
      await vi.runAllTimersAsync();
      await expect(resultPromise).resolves.toMatchObject({ collected: BORDER_CROSSINGS.length, errors: 0, persisted: true });
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('flowSegmentData'))).toBe(false);
      expect(adminState.savedCurrent.every((crossing) => crossing.source === 'tomtom')).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ['2026-12-21T05:00:00Z', 'toSwitzerland'],
    ['2026-12-21T11:59:59Z', 'toSwitzerland'],
    ['2026-12-21T12:00:00Z', 'fromSwitzerland'],
    ['2026-12-21T14:00:00Z', 'fromSwitzerland'],
    ['2026-12-26T10:00:00Z', 'toSwitzerland'],
    ['2026-12-27T18:00:00Z', 'fromSwitzerland'],
  ] as const)('uses the V4 direction for preflight and collection at %s', async (measuredAt, direction) => {
    const fetchMock = vi.fn(async (url: unknown) => ({
      ok: true,
      json: async () => String(url).includes('flowSegmentData')
        ? { flowSegmentData: { currentSpeed: 60, freeFlowSpeed: 60, confidence: 1 } }
        : { routes: [{ summary: { travelTimeInSeconds: 300, trafficDelayInSeconds: 0 } }] },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { runTrafficCollection } = await import('../functions/src/trafficSchedulerCore.js');
    const routingGeometries = new Map(Object.entries(geometryDataset.records));
    const chiasso = geometryDataset.records['chiasso-centro'][direction];
    const providerPoint = ([lon, lat]: number[]) => `${lat},${lon}`;
    const crossing = `${providerPoint(chiasso.border)}:${providerPoint(chiasso.destination)}`;
    const approach = `${providerPoint(chiasso.origin)}:${providerPoint(chiasso.border)}`;

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      const result = runTrafficCollection({
        tomtomApiKey: 'tt-key',
        routingGeometries,
        routingMeasurementAt: new Date(measuredAt),
      });
      await vi.runAllTimersAsync();
      await expect(result).resolves.toMatchObject({ collected: 141, errors: 0, persisted: true });
      const requests = fetchMock.mock.calls.map(([url]) => new URL(String(url)));
      const routes = requests.filter(({ pathname }) => pathname.includes('calculateRoute'));
      const flows = requests.filter(({ pathname }) => pathname.includes('flowSegmentData'));
      expect(routes[0].pathname).toContain(`/${crossing}/json`);
      expect(routes.filter(({ pathname }) => pathname.includes(`/${crossing}/json`))).toHaveLength(2);
      expect(routes.filter(({ pathname }) => pathname.includes(`/${approach}/json`))).toHaveLength(1);
      expect(flows.map(({ searchParams }) => searchParams.get('point'))).toContain(providerPoint(chiasso.border));
      expect(routes).toHaveLength(1 + 2 * 141);
      expect(flows).toHaveLength(141);
      const provisional = BORDER_CROSSINGS.find((entry) =>
        (routingGeometries.get(slugifyCrossingName(entry.name))?.status ?? '') === 'candidate');
      expect(provisional).toBeDefined();
      const { lat, lng } = provisional!;
      expect(routes.some(({ pathname }) => pathname.includes(`/${lat},${lng}:${lat + 0.01},${lng}/json`))).toBe(true);
      const verified = BORDER_CROSSINGS.filter(({ name }) =>
        routingGeometries.get(slugifyCrossingName(name))?.status === 'verified').length;
      const line = log.mock.calls.find(([tag]) => String(tag).includes('Traffic request geometry:'));
      expect(JSON.parse(String(line?.[1]))).toMatchObject({
        direction, preflight: 'verified', crossings: { verified, provisionalOffset: BORDER_CROSSINGS.length - verified },
      });
      expect(adminState.savedCurrent[0]).toMatchObject({ waitTimeMinutes: 0, waitQuality: 'live' });
      expect(adminState.savedCurrent[0]).not.toHaveProperty('routingGeometries');
    } finally {
      vi.useRealTimers();
      log.mockRestore();
    }
  });

  it('falls back to HERE when a preflight call reveals TomTom InsufficientFunds', async () => {
    const insufficientFundsBody = {
      detailedError: { code: 'InsufficientFunds', message: 'You do not have enough credits to perform this action' },
    };
    const fetchMock = vi.fn(async (url: unknown) => {
      const u = String(url);
      if (u.includes('calculateRoute')) {
        return {
          ok: false,
          status: 403,
          text: async () => JSON.stringify(insufficientFundsBody),
        } as unknown as Response;
      }
      if (u.includes('router.hereapi.com')) {
        return {
          ok: true,
          json: async () => ({ routes: [{ sections: [{ summary: { baseDuration: 300, duration: 600 } }] }] }),
        } as unknown as Response;
      }
      return { ok: true, json: async () => ({}) } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    const { runTrafficCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const resultPromise = runTrafficCollection({
      tomtomApiKey: 'tt-key',
      hereApiKey: 'here-key',
      enableWebcam: false,
    });
    await vi.runAllTimersAsync();
    const result = await resultPromise;
    vi.useRealTimers();

    expect(result.collected).toBeGreaterThan(0);
    const saved = adminState.savedCurrent as Array<{ source?: string }>;
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.every((s) => s.source === 'here')).toBe(true);
    // Only the preflight call hit TomTom; every crossing routed through HERE.
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('calculateRoute'))).toHaveLength(1);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('router.hereapi.com'))).toBe(true);
    // The HERE fallback must reserve against the same monthly budget as the
    // initially-resolved-here path, or this run bills untracked (#4747).
    expect(adminState.budgetDoc).toBeDefined();
    expect(adminState.budgetDoc?.count).toBeGreaterThan(0);
  });

  it('skips routing without using Google when TomTom and HERE are exhausted', async () => {
    const month = new Date()
      .toLocaleDateString('en-CA', {
        timeZone: 'Europe/Rome',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
      .slice(0, 7);
    adminState.budgetDoc = { month, count: 4500 }; // HERE budget already exhausted

    const insufficientFundsBody = {
      detailedError: { code: 'InsufficientFunds', message: 'You do not have enough credits to perform this action' },
    };
    const fetchMock = vi.fn(async (url: unknown) => {
      const u = String(url);
      if (u.includes('calculateRoute')) {
        return {
          ok: false,
          status: 403,
          text: async () => JSON.stringify(insufficientFundsBody),
        } as unknown as Response;
      }
      return { ok: true, json: async () => ({}) } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    const { runTrafficCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const resultPromise = runTrafficCollection({
      tomtomApiKey: 'tt-key',
      hereApiKey: 'here-key',
      googleApiKey: 'google-key',
      googleRoutesApiKey: 'routes-key',
      enableWebcam: false,
    });
    await vi.runAllTimersAsync();
    const result = await resultPromise;
    vi.useRealTimers();

    expect(result).toEqual({ collected: 0, errors: 0, skipped: 'traffic-provider-mesh-exhausted' });
    expect(adminState.savedCurrent).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('calculateRoute');
  });

  it('keeps using TomTom when the preflight call succeeds', async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      const u = String(url);
      if (u.includes('calculateRoute')) {
        return {
          ok: true,
          json: async () => ({ routes: [{ summary: { travelTimeInSeconds: 600, noTrafficTravelTimeInSeconds: 300 } }] }),
        } as unknown as Response;
      }
      return { ok: true, json: async () => ({}) } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    const { runTrafficCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const resultPromise = runTrafficCollection({
      tomtomApiKey: 'tt-key',
      hereApiKey: 'here-key',
      enableWebcam: false,
    });
    await vi.runAllTimersAsync();
    const result = await resultPromise;
    vi.useRealTimers();

    expect(result.collected).toBeGreaterThan(0);
    const saved = adminState.savedCurrent as Array<{ source?: string }>;
    expect(saved.every((s) => s.source === 'tomtom')).toBe(true);
    expect(fetchMock.mock.calls.every((c) => String(c[0]).includes('calculateRoute'))).toBe(true);
  });
});

describe('runTrafficCollection with former Google credentials', () => {
  it.each([true, false])('makes zero routing requests, including in webcam mode %s', async (enableWebcam) => {
    const good = BORDER_CROSSINGS[0];
    webcamBySlug.set(slugifyCrossingName(good.name), {
      congestionScore: 0.7,
      queueDetected: true,
      visibility: 'good',
      feeds: ['02.0N'],
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const { runTrafficCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;
    const result = await runTrafficCollection({
      googleApiKey: 'legacy-key',
      googleRoutesApiKey: 'routes-key',
      enableWebcam,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    if (enableWebcam) {
      expect(result).toMatchObject({ collected: 1, source: 'webcam-only' });
      expect(adminState.savedCurrent.every((crossing) => crossing.source === 'webcam')).toBe(true);
    } else {
      expect(result).toEqual({ collected: 0, errors: 0, skipped: 'no-provider' });
      expect(adminState.savedCurrent).toHaveLength(0);
    }
  });

  it('keeps the provider error and class in preflight warnings', async () => {
    const fetchMock = vi.fn(async (_url: unknown) => new Response('Directions access disabled', { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);

    const { runTrafficCollection } = (await import(
      '../functions/src/trafficSchedulerCore.js'
    )) as CoreModule;
    const result = await runTrafficCollection({
      mapboxAccessToken: 'mapbox-test-token',
      googleApiKey: 'legacy-key',
      googleRoutesApiKey: 'routes-key',
    });

    expect(result).toEqual({ collected: 0, errors: 0, skipped: 'traffic-provider-mesh-exhausted' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('api.mapbox.com');
    const warnings = vi.mocked(console.warn).mock.calls.map((call) => String(call[0]));
    const warning = warnings.find((line) => line.startsWith('🛑 mapbox preflight failed'));
    expect(warning).toContain('(auth)');
    expect(warning).toContain('HTTP 403: Directions access disabled');
    expect(warnings.join('\n')).not.toContain('mapbox-test-token');
  });
});
