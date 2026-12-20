import { describe, expect, it } from 'vitest';
import { fetchGscByPage, fetchGscPageQueryRows } from '../scripts/lib/perf-sources/gsc.mjs';

const exactUrl = 'https://frontaliereticino.ch/guida-frontaliere/trasferire-auto-svizzera/';
const samePathDifferentHost = 'https://www.frontaliereticino.ch/guida-frontaliere/trasferire-auto-svizzera/';

function mockGscFetch(bodies: unknown[]) {
  return async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return {
      ok: true,
      json: async () => ({
        rows: [
          { keys: [samePathDifferentHost, 'site:other.example'], clicks: 99, impressions: 999, ctr: 0.099, position: 2 },
          { keys: [exactUrl, 'trasferire auto svizzera'], clicks: 8, impressions: 657, ctr: 8 / 657, position: 10.44 },
        ],
      }),
    } as Response;
  };
}

describe('Search Console exact page URL filter', () => {
  it('uses page equals and rejects the same path on another host for page totals and page/query rows', async () => {
    const pageBodies: unknown[] = [];
    const pageResult = await fetchGscByPage({
      windowDays: 14,
      pageUrlEquals: exactUrl,
      fetchImpl: mockGscFetch(pageBodies) as typeof fetch,
      getTokenImpl: async () => 'test-token',
    });
    expect(pageBodies).toMatchObject([{
      dimensionFilterGroups: [{ filters: [{ dimension: 'page', operator: 'equals', expression: exactUrl }] }],
    }]);
    expect([...pageResult.perPath.entries()]).toEqual([[
      '/guida-frontaliere/trasferire-auto-svizzera/',
      { clicks: 8, impressions: 657, ctr: 8 / 657, position: 10.44 },
    ]]);

    const queryBodies: unknown[] = [];
    const queryResult = await fetchGscPageQueryRows({
      windowDays: 14,
      pageUrlEquals: exactUrl,
      queryRegex: '.*',
      fetchImpl: mockGscFetch(queryBodies) as typeof fetch,
      getTokenImpl: async () => 'test-token',
    });
    expect(queryBodies).toMatchObject([{
      dimensionFilterGroups: [{
        filters: [
          { dimension: 'page', operator: 'equals', expression: exactUrl },
          { dimension: 'query', operator: 'includingRegex', expression: '.*' },
        ],
      }],
    }]);
    expect(queryResult.rows).toEqual([{
      path: '/guida-frontaliere/trasferire-auto-svizzera/',
      url: exactUrl,
      query: 'trasferire auto svizzera',
      clicks: 8,
      impressions: 657,
      ctr: 8 / 657,
      position: 10.44,
    }]);
  });
});
