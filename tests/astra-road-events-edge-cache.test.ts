import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import worker from '../infra/cloudflare-worker/locale-router.js';
import {
  ASTRA_ROAD_EVENTS_FUNCTION_ENDPOINT,
  ASTRA_ROAD_EVENTS_PATH,
} from '../services/publicConfigConstants.mjs';

const CACHE_KEY = `https://frontaliereticino.ch${ASTRA_ROAD_EVENTS_PATH}`;

beforeEach(() => {
  vi.stubGlobal('caches', { default: { match: vi.fn(), put: vi.fn() } });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('public ASTRA road events edge route', () => {
  it('uses one fixed GET origin, drops visitor credentials and caches only a fresh projection for 300 seconds', async () => {
    const payload = {
      schemaVersion: 1,
      status: 'fresh',
      source: 'Federal Roads Office (FEDRO) Traffic Data Platform (TDP)',
      events: [{ id: 'fixture:record:A2', road: 'A2', cantons: ['TI', 'UR'] }],
    };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=0, s-maxage=300' },
    }));

    const response = await worker.fetch(new Request(`${CACHE_KEY}?ignored=1`, {
      headers: { Cookie: 'private=discarded', Authorization: 'Bearer discarded' },
    }), {});

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=0, s-maxage=300, must-revalidate');
    expect(await response.json()).toEqual(payload);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(ASTRA_ROAD_EVENTS_FUNCTION_ENDPOINT, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Accept-Encoding': 'identity',
        'User-Agent': 'data-check/1.0',
      },
      cf: { cacheEverything: true },
    });
  });

  it('caches an explicit unknown snapshot for 300 seconds and accepts only GET', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      schemaVersion: 1,
      status: 'unknown',
      events: null,
    }), { status: 200, headers: { 'Cache-Control': 'public, max-age=0, s-maxage=300' } }));
    const response = await worker.fetch(new Request(CACHE_KEY), {});

    expect(response.headers.get('Cache-Control')).toBe('public, max-age=0, s-maxage=300, must-revalidate');
    expect(await response.json()).toMatchObject({ status: 'unknown', events: null });
    const rejected = await worker.fetch(new Request(CACHE_KEY, { method: 'POST' }), {});
    expect(rejected.status).toBe(405);
    expect(rejected.headers.get('Cache-Control')).toBe('no-store');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('fails open to an unknown, no-store response when the origin fails or is partial', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('temporarily unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response('{', { status: 200, headers: { 'Cache-Control': 'public, s-maxage=300' } }))
      .mockResolvedValueOnce(new Response('not found', { status: 404 }));

    for (let index = 0; index < 3; index += 1) {
      const response = await worker.fetch(new Request(CACHE_KEY), {});
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(await response.json()).toMatchObject({ status: 'unknown', events: null });
    }
  });
});
