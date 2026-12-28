import { describe, expect, it, vi } from 'vitest';
import { monitorGooglebotRecency } from '../scripts/monitor-googlebot-job-recency.mjs';

const target = '/cerca-lavoro-ticino/ultimi-3-giorni/';
const now = Date.UTC(2026, 0, 8, 12, 34);
const hour = 60 * 60 * 1000;
const analyticsRowLimit = 10_000;
const row = (path: string, count: number, sampleInterval = 1) => ({
  count,
  avg: { sampleInterval },
  dimensions: { clientRequestPath: path },
});

function fixture(firstHour: unknown[], { dryRun = false, failedHour = 0, alwaysSaturated = false } = {}) {
  const filters: Array<Record<string, string | number>> = [];
  const fetchImpl = vi.fn(async (_url, request) => {
    if (!request.body) return Response.json({ success: true, result: [{ id: 'fixture-zone' }] });
    const { query, variables } = JSON.parse(request.body);
    expect(query).toContain('sampleInterval');
    expect(variables.filter).toMatchObject({
      clientRequestHTTPHost: 'frontaliereticino.ch',
      edgeResponseStatus: 200,
      userAgent_like: '%Googlebot/2.1%',
    });
    filters.push(variables.filter);
    if (filters.length === failedHour) {
      return Response.json({ errors: [{ message: 'fixture error' }] });
    }
    const rows = filters.length === 1 || alwaysSaturated ? firstHour : [row('/other-page/', 10)];
    return Response.json({ data: { viewer: { zones: [{ httpRequestsAdaptiveGroups: rows }] } } });
  });
  const openIssue = vi.fn();
  const closeIssue = vi.fn();
  const log = vi.fn();
  return {
    filters, openIssue, closeIssue, log,
    run: () => monitorGooglebotRecency({
      token: 'fixture-token', now, dryRun, fetchImpl, openIssue, closeIssue, log,
    }),
  };
}

describe('Googlebot job recency alert', () => {
  it('alerts below threshold on a covered 48-hour window, excluding other paths', async () => {
    const f = fixture([row(target, 1), row(`${target}child/`, 20)]);
    expect(await f.run()).toBe('low');
    expect(f.openIssue).toHaveBeenCalledOnce();
    expect(f.closeIssue).not.toHaveBeenCalled();
    expect(f.filters).toHaveLength(48);
    expect(f.filters[0].datetime_geq).toBe(new Date(Date.UTC(2026, 0, 8, 11) - 48 * hour).toISOString());
    expect(f.filters.at(-1)?.datetime_lt).toBe(new Date(Date.UTC(2026, 0, 8, 11)).toISOString());
    f.filters.slice(1).forEach((filter, i) => expect(filter.datetime_geq).toBe(f.filters[i].datetime_lt));
  });

  it('alerts on zero target reads when the same query shows unsampled traffic on other paths', async () => {
    const f = fixture([row('/other-page/', 10)]);
    expect(await f.run()).toBe('low');
    expect(f.openIssue).toHaveBeenCalledOnce();
  });

  it('resolves an alert at the threshold only with complete coverage', async () => {
    const f = fixture([row(target, 2)]);
    expect(await f.run()).toBe('ok');
    expect(f.closeIssue).toHaveBeenCalledOnce();
    expect(f.openIssue).not.toHaveBeenCalled();
  });

  it.each([
    ['sampled', [row(target, 12, 10)]],
    ['absent', []],
    ['missing sampling metadata', [{ count: 1, dimensions: { clientRequestPath: target } }]],
  ])('leaves the alert unchanged on %s coverage', async (_label, rows) => {
    const f = fixture(rows);
    expect(await f.run()).toBe('unknown');
    expect(f.openIssue).not.toHaveBeenCalled();
    expect(f.closeIssue).not.toHaveBeenCalled();
  });

  it('leaves the alert unchanged when GraphQL errors after a valid hour', async () => {
    const f = fixture([row(target, 3)], { failedHour: 2 });
    expect(await f.run()).toBe('unknown');
    expect(f.openIssue).not.toHaveBeenCalled();
    expect(f.closeIssue).not.toHaveBeenCalled();
  });

  it('leaves the alert unchanged if the result stays capped after splitting', async () => {
    const rows = Array.from({ length: analyticsRowLimit }, (_, id) => row(`/fixture/${id}/`, 5));
    const f = fixture(rows, { alwaysSaturated: true });
    expect(await f.run()).toBe('unknown');
    expect(f.filters).toHaveLength(2);
    expect(f.openIssue).not.toHaveBeenCalled();
    expect(f.closeIssue).not.toHaveBeenCalled();
  });

  it('logs only the abstract outcome in dry-run', async () => {
    const f = fixture([row(target, 1)], { dryRun: true });
    expect(await f.run()).toBe('low');
    expect(f.openIssue).not.toHaveBeenCalled();
    expect(f.closeIssue).not.toHaveBeenCalled();
    expect(f.log).toHaveBeenCalledExactlyOnceWith('Googlebot Job Recency Monitor: low (dry-run)');
  });
});
