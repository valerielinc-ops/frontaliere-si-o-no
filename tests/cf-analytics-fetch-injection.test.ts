import { describe, expect, it, vi } from 'vitest';

import {
  cfGraphQL,
  fetchErrorDiagnostics,
  fetchErrorPaths,
  fetchGooglebotPaths,
  resolveZoneId,
  sweepErrorPathsWindowed,
} from '../scripts/lib/cf-analytics.mjs';

const response = (body: unknown, status = 200) => ({
  status,
  json: async () => body,
});

const graphqlBody = (rows: unknown[]) => ({
  data: { viewer: { zones: [{ httpRequestsAdaptiveGroups: rows }] } },
});

const asFetch = (value: unknown): typeof fetch => value as typeof fetch;

describe('Cloudflare analytics fetch injection', () => {
  it('routes REST zone resolution through the caller fetch implementation', async () => {
    const fetchImpl = vi.fn(async () => response({ success: true, result: [{ id: 'zone-1' }] }));

    await expect(resolveZoneId('token', 'example.test', undefined, asFetch(fetchImpl))).resolves.toBe('zone-1');
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('bounds a GraphQL request that never returns response headers', async () => {
    const fetchImpl = vi.fn(() => new Promise(() => {}));

    await expect(cfGraphQL('token', 'query', {}, asFetch(fetchImpl), 10)).rejects.toMatchObject({
      name: 'TimeoutError',
      code: 'CF_ANALYTICS_TIMEOUT',
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ signal: expect.anything() }),
    );
  });

  it('bounds zone resolution while the response body is still pending', async () => {
    const fetchImpl = vi.fn(async () => ({
      status: 200,
      json: async () => new Promise(() => {}),
    }));

    await expect(resolveZoneId('token', 'example.test', undefined, asFetch(fetchImpl), 10)).rejects.toMatchObject({
      name: 'TimeoutError',
      code: 'CF_ANALYTICS_TIMEOUT',
    });
  });

  it('routes GraphQL paths and diagnostics through the caller fetch implementation', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(response(graphqlBody([
        { count: 4, dimensions: { edgeResponseStatus: 503, clientRequestHTTPHost: 'example.test', clientRequestPath: '/a' } },
      ])))
      .mockResolvedValueOnce(response(graphqlBody([
        {
          count: 2,
          dimensions: {
            datetimeHour: '2026-09-14T10:00:00Z',
            edgeResponseStatus: 503,
            originResponseStatus: 0,
            cacheStatus: 'none',
            clientRequestHTTPHost: 'example.test',
          },
        },
      ])));

    await expect(fetchErrorPaths('token', 'zone-1', { fetchImpl: asFetch(fetchImpl) })).resolves.toEqual([
      { status: 503, host: 'example.test', path: '/a', count: 4 },
    ]);
    await expect(fetchErrorDiagnostics('token', 'zone-1', { fetchImpl: asFetch(fetchImpl) })).resolves.toEqual([
      {
        hour: '2026-09-14T10:00:00Z',
        edgeStatus: 503,
        originStatus: 0,
        cacheStatus: 'none',
        host: 'example.test',
        count: 2,
      },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('queries complete one-hour Googlebot windows with the documented host, agent and status filters', async () => {
    const fetchImpl = vi.fn(async () => response(graphqlBody([
      { count: 2, dimensions: { clientRequestPath: '/cerca-lavoro-zurigo/a/' } },
    ])));

    await expect(fetchGooglebotPaths('token', 'zone-1', {
      since: '2026-12-26T10:00:00.000Z',
      until: '2026-12-26T11:00:00.000Z',
      fetchImpl: asFetch(fetchImpl),
    })).resolves.toEqual([{
      path: '/cerca-lavoro-zurigo/a/', readAt: '2026-12-26T10:59:59.999Z',
    }]);

    const request = JSON.parse(fetchImpl.mock.calls[0][1]?.body as string);
    expect(request.variables).toMatchObject({
      zone: 'zone-1',
      limit: 10_000,
      filter: {
        datetime_geq: '2026-12-26T10:00:00.000Z',
        datetime_lt: '2026-12-26T11:00:00.000Z',
        clientRequestHTTPHost: 'frontaliereticino.ch',
        userAgent_like: '%Googlebot/2.1%',
        edgeResponseStatus: 200,
      },
    });
  });

  it('splits a saturated hour into two halves and uses only the complete responses', async () => {
    const saturated = Array.from({ length: 10_000 }, (_, i) => ({
      count: 1,
      dimensions: { clientRequestPath: `/saturated/${i}/` },
    }));
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response(graphqlBody(saturated)))
      .mockResolvedValueOnce(response(graphqlBody([
        { count: 2, dimensions: { clientRequestPath: '/first-half/' } },
      ])))
      .mockResolvedValueOnce(response(graphqlBody([
        { count: 3, dimensions: { clientRequestPath: '/second-half/' } },
      ])));

    await expect(fetchGooglebotPaths('token', 'zone-1', {
      since: '2026-12-26T10:00:00.000Z',
      until: '2026-12-26T11:00:00.000Z',
      fetchImpl: asFetch(fetchImpl),
    })).resolves.toEqual([
      { path: '/first-half/', readAt: '2026-12-26T10:29:59.999Z' },
      { path: '/second-half/', readAt: '2026-12-26T10:59:59.999Z' },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const filters = fetchImpl.mock.calls.map((call) => JSON.parse(call[1]?.body as string).variables.filter);
    expect(filters.map((filter) => [filter.datetime_geq, filter.datetime_lt])).toEqual([
      ['2026-12-26T10:00:00.000Z', '2026-12-26T11:00:00.000Z'],
      ['2026-12-26T10:00:00.000Z', '2026-12-26T10:30:00.000Z'],
      ['2026-12-26T10:30:00.000Z', '2026-12-26T11:00:00.000Z'],
    ]);
  });

  it('rejects HTTP 200 GraphQL errors, incomplete path rows and a still-saturated half-window', async () => {
    const errors = vi.fn(async () => response({
      data: graphqlBody([]).data,
      errors: [{ message: 'query failed' }],
    }));
    await expect(fetchGooglebotPaths('token', 'zone-1', {
      since: '2026-12-26T10:00:00.000Z', until: '2026-12-26T11:00:00.000Z', fetchImpl: asFetch(errors),
    })).rejects.toThrow(/GraphQL error/);

    const malformed = vi.fn(async () => response(graphqlBody([
      { count: 1, dimensions: { clientRequestPath: null } },
    ])));
    await expect(fetchGooglebotPaths('token', 'zone-1', {
      since: '2026-12-26T10:00:00.000Z', until: '2026-12-26T11:00:00.000Z', fetchImpl: asFetch(malformed),
    })).rejects.toThrow(/malformed path row/);

    const saturatedRows = Array.from({ length: 10_000 }, () => ({
      count: 1, dimensions: { clientRequestPath: '/cap/' },
    }));
    const saturatedHalfRows = Array.from({ length: 10_000 }, () => ({
      count: 1, dimensions: { clientRequestPath: '/cap-half/' },
    }));
    const stillSaturated = vi.fn()
      .mockResolvedValueOnce(response(graphqlBody(saturatedRows)))
      .mockResolvedValueOnce(response(graphqlBody(saturatedHalfRows)));
    await expect(fetchGooglebotPaths('token', 'zone-1', {
      since: '2026-12-26T10:00:00.000Z', until: '2026-12-26T11:00:00.000Z', fetchImpl: asFetch(stillSaturated),
    })).rejects.toThrow(/remained saturated/);
    expect(stillSaturated).toHaveBeenCalledTimes(2);
  });

  it('retries transient Cloudflare HTTP errors without accepting any response rows', async () => {
    const unavailable = vi.fn(async () => response(graphqlBody([
      { count: 1, dimensions: { clientRequestPath: '/must-not-be-accepted/' } },
    ]), 503));
    await expect(fetchGooglebotPaths('token', 'zone-1', {
      since: '2026-12-26T10:00:00.000Z',
      until: '2026-12-26T11:00:00.000Z',
      fetchImpl: asFetch(unavailable),
      sleepImpl: async () => {},
      log: () => {},
    })).rejects.toMatchObject({ status: 503 });
    expect(unavailable).toHaveBeenCalledTimes(3);
  });

  it('caps the row limit and the single-query lookback at Cloudflare limits', async () => {
    const fetchImpl = vi.fn(async () => response(graphqlBody([])));

    await fetchErrorPaths('token', 'zone-1', {
      hours: 48,
      limit: 50_000,
      until: '2026-09-14T12:00:00.000Z',
      fetchImpl: asFetch(fetchImpl),
    });

    const request = JSON.parse(fetchImpl.mock.calls[0][1]?.body as string);
    expect(request.variables.limit).toBe(10_000);
    expect(request.variables.filter.datetime_geq).toBe('2026-09-13T12:06:00.000Z');
    expect(request.variables.filter.datetime_leq).toBe('2026-09-14T12:00:00.000Z');
  });

  it('keeps 404 sweep rows distinct from 5xx and ignores unknown rows', async () => {
    const fetchImpl = vi.fn(async () => response(graphqlBody([
      { count: 2, dimensions: { edgeResponseStatus: 404, clientRequestHTTPHost: 'example.test', clientRequestPath: '/a/' } },
      { count: 7, dimensions: { edgeResponseStatus: 503, clientRequestHTTPHost: 'example.test', clientRequestPath: '/a' } },
      { count: 3, dimensions: { edgeResponseStatus: 404, clientRequestHTTPHost: 'example.test', clientRequestPath: null } },
      { count: 'unknown', dimensions: { edgeResponseStatus: 404, clientRequestHTTPHost: 'example.test', clientRequestPath: '/b' } },
    ])));

    await expect(sweepErrorPathsWindowed('token', 'zone-1', {
      windowCount: 1,
      minStatus: 404,
      maxStatus: 404,
      fetchImpl: asFetch(fetchImpl),
    })).resolves.toMatchObject({
      rows: [{ path: '/a', count: 2 }],
      windowsOk: 1,
    });
  });

  it('propagates the first error when every bounded window fails', async () => {
    const timeout = Object.assign(new Error('deadline'), {
      name: 'TimeoutError',
      code: 'CF_ANALYTICS_TIMEOUT',
    });
    const fetchImpl = vi.fn(async () => { throw timeout; });

    await expect(sweepErrorPathsWindowed('token', 'zone-1', {
      windowCount: 2,
      fetchImpl: asFetch(fetchImpl),
    })).rejects.toMatchObject({
      name: 'TimeoutError',
      code: 'CF_ANALYTICS_TIMEOUT',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('caps a requested sweep to the useful retention horizon', async () => {
    const fetchImpl = vi.fn(async () => response(graphqlBody([
      { count: 1, dimensions: { edgeResponseStatus: 404, clientRequestHTTPHost: 'example.test', clientRequestPath: '/a' } },
    ])));

    await expect(sweepErrorPathsWindowed('token', 'zone-1', {
      windowHours: 24,
      windowCount: 999,
      fetchImpl: asFetch(fetchImpl),
    })).resolves.toMatchObject({ windowsOk: 3, windowCount: 3 });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('forwards the injected fetch through a windowed sweep', async () => {
    const fetchImpl = vi.fn(async () => response(graphqlBody([
      { count: 1, dimensions: { edgeResponseStatus: 404, clientRequestHTTPHost: 'example.test', clientRequestPath: '/a/' } },
    ])));

    await expect(sweepErrorPathsWindowed('token', 'zone-1', { windowCount: 2, fetchImpl: asFetch(fetchImpl) })).resolves.toMatchObject({
      rows: [{ path: '/a', count: 2 }],
      windowsOk: 2,
      windowCount: 2,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
