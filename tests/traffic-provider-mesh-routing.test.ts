import { afterEach, describe, expect, it, vi } from 'vitest';
import { BORDER_CROSSINGS, fetchCrossingTraffic, runTrafficCollection } from '../functions/src/trafficSchedulerCore.js';
import { buildTrafficProviderChain } from '../functions/src/trafficProviderMesh.js';

const { webcamVerdict } = vi.hoisted(() => ({ webcamVerdict: vi.fn() }));
vi.mock('../scripts/analyze-webcam-frame.mjs', () => ({
  analyzeWebcamForCrossing: (...args: unknown[]) => webcamVerdict(...args),
}));

const { reserveRequest, batchSet, batchCommit } = vi.hoisted(() => ({
  reserveRequest: vi.fn(),
  batchSet: vi.fn(),
  batchCommit: vi.fn(),
}));
vi.mock('../functions/src/trafficProviderMesh.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../functions/src/trafficProviderMesh.js')>(),
  reserveTrafficProviderRequest: reserveRequest,
}));
vi.mock('firebase-admin/app', () => ({
  getApps: () => [{}],
  getApp: () => ({}),
}));
vi.mock('firebase-admin/firestore', () => {
  const ref = {
    collection: () => ref,
    doc: () => ref,
  };
  return {
    getFirestore: () => ({ ...ref, batch: () => ({ set: batchSet, commit: batchCommit }) }),
    Timestamp: { now: () => ({ toDate: () => new Date() }) },
  };
});

describe('reuse of the provider mesh preflight', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    reserveRequest.mockReset();
    batchSet.mockClear();
    batchCommit.mockClear();
  });

  it.each(['attested', 'unattested', 'transient'] as const)(
    'keeps 141 crossing and approach measurements after an %s preflight',
    async (scenario) => {
      vi.useFakeTimers();
      reserveRequest.mockResolvedValue({ allowed: true });
      if (scenario === 'transient') {
        reserveRequest.mockResolvedValueOnce({ allowed: false, reason: 'quota-check-failed' });
      }
      const fetchMock = vi.fn(async (url: unknown) => {
        const request = String(url);
        if (request.includes('/traffic/services/')) {
          return { ok: true, json: async () => ({ flowSegmentData: { currentSpeed: 60, freeFlowSpeed: 60, confidence: 1 } }) };
        }
        if (request.includes('mapbox.com')) {
          return { ok: true, json: async () => ({ routes: [{ duration: 600, duration_typical: 300 }] }) };
        }
        const unattested = scenario === 'unattested' && fetchMock.mock.calls.length === 1;
        return { ok: true, json: async () => ({
          routes: [{ summary: { travelTimeInSeconds: 180, ...(unattested ? {} : { trafficDelayInSeconds: 60 }) } }],
        }) };
      });
      vi.stubGlobal('fetch', fetchMock);

      const collection = runTrafficCollection({
        tomtomApiKey: 'tomtom-key',
        ...(scenario === 'transient' ? { mapboxAccessToken: 'mapbox-key' } : {}),
      });
      const [result] = await Promise.all([collection, vi.runAllTimersAsync()]);
      expect(result).toMatchObject({ collected: 141, errors: 0, persisted: true });
      const routing = reserveRequest.mock.calls.filter(([, operation]) => operation === 'route');
      expect(routing).toHaveLength(scenario === 'attested' ? 282 : scenario === 'transient' ? 284 : 283);
      expect(reserveRequest.mock.calls.filter(([, operation]) => operation === 'flow')).toHaveLength(141);
      const firstCrossing = BORDER_CROSSINGS[0];
      const suffix = `/${firstCrossing.lat},${firstCrossing.lng}:${firstCrossing.lat + 0.01},${firstCrossing.lng}/json`;
      const firstCrossingRequests = fetchMock.mock.calls.filter(([url]) => new URL(String(url)).pathname.endsWith(suffix));
      expect(firstCrossingRequests).toHaveLength(scenario === 'unattested' ? 2 : 1);
      expect(batchSet).toHaveBeenCalledTimes(282);
      for (let index = 0; index < BORDER_CROSSINGS.length; index++) {
        expect(batchSet.mock.calls[index * 2][1]).toMatchObject({
          crossingName: BORDER_CROSSINGS[index].name,
          crossingProvider: 'tomtom', approachProvider: 'tomtom',
          waitTimeMinutes: 1, approachMinutes: 1, totalCrossingMinutes: 2, waitQuality: 'live',
        });
      }
    },
  );
});

describe('traffic provider rotation at crossing level', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    webcamVerdict.mockReset();
  });

  it('keeps an attested zero when the approach rotates to a static router', async () => {
    let tomTomCalls = 0;
    const fetchMock = vi.fn(async (url: unknown) => {
      if (String(url).includes('api.tomtom.com')) {
        tomTomCalls += 1;
        return tomTomCalls === 1
          ? { ok: true, json: async () => ({ routes: [{ summary: { travelTimeInSeconds: 120, trafficDelayInSeconds: 0 } }] }) }
          : { ok: false, status: 503, text: async () => 'approach unavailable' };
      }
      return { ok: true, json: async () => ({ paths: [{ time: 240_000 }] }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    const keys = { tomtomApiKey: 'tomtom-key', graphhopperApiKey: 'graphhopper-key' };

    const result = await fetchCrossingTraffic(
      { name: 'Chiasso-Brogeda', lat: 45.8409, lng: 9.0376 },
      { ...keys, providerChain: buildTrafficProviderChain(keys), enableWebcam: false },
    );

    expect(result).toMatchObject({
      waitQuality: 'live', waitTimeMinutes: 0, status: 'green',
      crossingProvider: 'tomtom', approachProvider: 'graphhopper',
      approachMinutes: null, totalCrossingMinutes: null,
    });
  });

  it('keeps the measured routing delay when Flow and the webcam suggest a queue', async () => {
    const routing = { routes: [{ summary: { travelTimeInSeconds: 120, trafficDelayInSeconds: 0 } }] };
    const flow = { flowSegmentData: { currentSpeed: 10, freeFlowSpeed: 100, confidence: 0.8 } };
    const fetchMock = vi.fn(async (url: unknown) => ({
      ok: true,
      json: async () => String(url).includes('/traffic/services/') ? flow : routing,
    }));
    vi.stubGlobal('fetch', fetchMock);
    webcamVerdict.mockResolvedValue({ congestionScore: 0.85, queueDetected: true, visibility: 'good' });

    const result = await fetchCrossingTraffic(
      { name: 'Chiasso-Brogeda', lat: 45.8409, lng: 9.0376 },
      { tomtomApiKey: 'tomtom-key', enableWebcam: true },
    );

    expect(result).toMatchObject({
      waitTimeMinutes: 0, approachMinutes: 0, totalCrossingMinutes: 0, waitQuality: 'live',
      flowDiagnostic: { ratio: 0.1, confidence: 0.8 },
      webcamDiagnostic: { estimateMinutes: 8, queueDetected: true },
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('keeps a measured approach in the raw sample when the crossing is unknown', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 503, text: async () => 'crossing unavailable' })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ routes: [{ summary: { travelTimeInSeconds: 180, trafficDelayInSeconds: 120 } }] }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchCrossingTraffic(
      { name: 'Chiasso-Brogeda', lat: 45.8409, lng: 9.0376 },
      { tomtomApiKey: 'tomtom-key' },
    );

    expect(result).toMatchObject({
      waitTimeMinutes: null, approachMinutes: 2, approachProvider: 'tomtom',
      totalCrossingMinutes: null, waitQuality: 'unavailable', status: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('uses one route request for a static provider because it cannot measure approach delay', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ paths: [{ time: 240_000 }] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchCrossingTraffic(
      { name: 'Chiasso-Brogeda', lat: 45.8409, lng: 9.0376 },
      {
        graphhopperApiKey: 'graphhopper-key',
        providerChain: buildTrafficProviderChain({ graphhopperApiKey: 'graphhopper-key' }),
        enableWebcam: false,
      },
    );

    expect(result.source).toBe('graphhopper');
    expect(result.waitTimeMinutes).toBeNull();
    expect(result.approachMinutes).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rotates from a 429 Mapbox segment to openrouteservice', async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      if (String(url).includes('mapbox.com')) {
        return { ok: false, status: 429, text: async () => 'rate limit' } as unknown as Response;
      }
      return {
        ok: true,
        json: async () => ({ features: [{ properties: { summary: { duration: 240 } } }] }),
      } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchCrossingTraffic(
      { name: 'Chiasso-Brogeda', lat: 45.8409, lng: 9.0376 },
      {
        mapboxAccessToken: 'mapbox-public',
        openrouteserviceApiKey: 'ors-key',
        providerChain: buildTrafficProviderChain({ mapboxAccessToken: 'mapbox-public', openrouteserviceApiKey: 'ors-key' }),
        enableWebcam: false,
      },
    );

    expect(result.source).toBe('openrouteservice');
    expect(result.waitTimeMinutes).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('mapbox.com'))).toHaveLength(1);
  });

  it('skips the approach after a traffic-aware failure falls back to GraphHopper', async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      const requestUrl = String(url);
      if (requestUrl.includes('mapbox.com')) {
        return { ok: false, status: 429, text: async () => 'rate limit' } as unknown as Response;
      }
      return {
        ok: true,
        json: async () => ({ paths: [{ time: 240_000 }] }),
      } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    const disabled = new Set<string>();
    const result = await fetchCrossingTraffic(
      { name: 'Chiasso-Brogeda', lat: 45.8409, lng: 9.0376 },
      {
        mapboxAccessToken: 'mapbox-public',
        graphhopperApiKey: 'graphhopper-key',
        providerChain: buildTrafficProviderChain({
          mapboxAccessToken: 'mapbox-public',
          graphhopperApiKey: 'graphhopper-key',
        }),
        providerRuntime: {
          disabled,
          ensureProvider: async (providerId: string) => !disabled.has(providerId),
          reserveRequest: async () => ({ allowed: true }),
        },
        enableWebcam: false,
      },
    );

    expect(result.source).toBe('graphhopper');
    expect(result.approachMinutes).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('mapbox.com'))).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('graphhopper.com'))).toHaveLength(1);
  });

  it('uses the fallback chain for the approach when the crossing fails', async () => {
    const crossingLat = 45.8409;
    const crossingLng = 9.0376;
    const crossingStart = `${crossingLat},${crossingLng}`;
    const crossingEnd = `${crossingLat + 0.01},${crossingLng}`;
    const approachStart = `${crossingLat - 0.0045},${crossingLng}`;
    const fetchMock = vi.fn(async (url: unknown) => {
      const requestUrl = String(url);
      if (requestUrl.includes('mapbox.com')) {
        return { ok: false, status: 503, text: async () => 'crossing unavailable' } as unknown as Response;
      }
      if (requestUrl.includes('graphhopper.com')) {
        const points = new URL(requestUrl).searchParams.getAll('point');
        if (points[0] === crossingStart && points[1] === crossingEnd) {
          return { ok: false, status: 503, text: async () => 'crossing unavailable' } as unknown as Response;
        }
        if (points[0] !== approachStart || points[1] !== crossingStart) {
          throw new Error(`unexpected GraphHopper segment: ${points.join(' → ')}`);
        }
        return {
          ok: true,
          json: async () => ({ paths: [{ time: 240_000 }] }),
        } as unknown as Response;
      }
      throw new Error(`unexpected provider request: ${requestUrl}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchCrossingTraffic(
      { name: 'Chiasso-Brogeda', lat: 45.8409, lng: 9.0376 },
      {
        mapboxAccessToken: 'mapbox-public',
        graphhopperApiKey: 'graphhopper-key',
        providerChain: buildTrafficProviderChain({
          mapboxAccessToken: 'mapbox-public',
          graphhopperApiKey: 'graphhopper-key',
        }),
        enableWebcam: false,
      },
    );

    expect(result.source).toBe('graphhopper');
    expect(result.approachMinutes).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('graphhopper.com'))).toHaveLength(2);
  });

  it('keeps an official queue separate from an attested zero', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ routes: [{ summary: { travelTimeInSeconds: 120, trafficDelayInSeconds: 0, noTrafficTravelTimeInSeconds: 120 } }] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchCrossingTraffic(
      { name: 'Bardonnex', lat: 46.1495357, lng: 6.0960713 },
      {
        tomtomApiKey: 'tomtom-key',
        officialSignals: {
          bardonnex: { queueMinutes: 12, queueKm: 3, sourceIds: ['fr-atmb-bulletin'] },
        },
        enableWebcam: false,
      },
    );

    expect(result.waitTimeMinutes).toBe(0);
    expect(result.officialQueueMinutes).toBe(12);
    expect(result.source).toBe('tomtom');
    expect(result.officialSources).toBe('fr-atmb-bulletin');
    expect(result.officialQueueKm).toBe(3);
    expect(result.dataQuality).toBe('live+official');
  });

  it('normalizes numeric-string official queue, approach, and distance values', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ routes: [{ summary: { travelTimeInSeconds: 120, trafficDelayInSeconds: 0, noTrafficTravelTimeInSeconds: 120 } }] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchCrossingTraffic(
      { name: 'Bardonnex', lat: 46.1495357, lng: 6.0960713 },
      {
        tomtomApiKey: 'tomtom-key',
        officialSignals: {
          bardonnex: { queueMinutes: '12', approachMinutes: '4', queueKm: '3.5' },
        },
        enableWebcam: false,
      },
    );

    expect(result.waitTimeMinutes).toBe(0);
    expect(result.officialQueueMinutes).toBe(12);
    expect(result.approachMinutes).toBe(0);
    expect(result.totalCrossingMinutes).toBe(0);
    expect(result.officialApproachMinutes).toBe(4);
    expect(result.officialQueueKm).toBe(3.5);
  });

  it('records per-feed shadow pairs with the raw provider wait before webcam sanity', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ routes: [{ sections: [{ summary: { baseDuration: 60, typicalDuration: 180, duration: 240 } }] }] }),
    });
    vi.stubGlobal('fetch', fetchMock);
    webcamVerdict.mockResolvedValue({
      congestionScore: 0.7,
      queueDetected: true,
      visibility: 'good',
      feeds: ['03.3S'],
      feedObservations: [{
        feedKey: '03.3S',
        congestionScore: 0.7,
        vehicleCount: 7,
        queueDetected: true,
        visibility: 'good',
      }],
    });

    const result = await fetchCrossingTraffic(
      { name: 'Chiasso-Brogeda', lat: 45.8409, lng: 9.0376 },
      { hereApiKey: 'here-key', enableWebcam: true },
    );

    expect(result.webcamBaselineObservations).toEqual([
      expect.objectContaining({
        crossingName: 'Chiasso-Brogeda',
        provider: 'here',
        providerWaitMinutes: 3,
        feedKey: '03.3S',
        vehicleCount: 7,
        congestionScore: 0.7,
        observedAt: expect.any(String),
        incrementalPaidRequests: 0,
      }),
    ]);
  });

  it('drops shadow pairs with null or non-numeric feed measurements', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ routes: [{ summary: { travelTimeInSeconds: 120, trafficDelayInSeconds: 0, noTrafficTravelTimeInSeconds: 120 } }] }),
    });
    vi.stubGlobal('fetch', fetchMock);
    webcamVerdict.mockResolvedValue({
      congestionScore: 0.7,
      queueDetected: false,
      visibility: 'good',
      feeds: [],
      feedObservations: [
        { feedKey: 'null-vehicles', congestionScore: 0.7, vehicleCount: null, visibility: 'good' },
        { feedKey: 'empty-score', congestionScore: '', vehicleCount: 7, visibility: 'good' },
      ],
    });

    const result = await fetchCrossingTraffic(
      { name: 'Chiasso-Brogeda', lat: 45.8409, lng: 9.0376 },
      { hereApiKey: 'here-key', enableWebcam: true },
    );

    expect(result).not.toHaveProperty('webcamBaselineObservations');
  });
});
