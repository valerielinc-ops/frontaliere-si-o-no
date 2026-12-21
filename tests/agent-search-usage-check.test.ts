/**
 * Cost guard of the agent search Worker: month-to-date usage from
 * workersInvocationsAdaptive, projected to the month and priced at the
 * Workers Paid overage rates (the router already uses the included quota).
 */
import { describe, expect, it } from 'vitest';
import {
  MONTHLY_REQUESTS_ALERT,
  MONTHLY_USD_ALERT,
  ZONE_WORKER_CPU_MS_PER_SUBREQUEST,
  monthWindow,
  renderReport,
  summarizeUsage,
} from '../scripts/agent-search-usage-check.mjs';

const row = (date: string, requests: number, cpuTimeUs: number, errors = 0, subrequests = 0) => ({
  dimensions: { date },
  sum: { requests, errors, subrequests, cpuTimeUs },
});

describe('monthWindow', () => {
  it('runs from the first of the UTC month to now and knows the month length', () => {
    const w = monthWindow(new Date('2026-12-11T00:00:00Z'));
    expect(w.start).toBe('2026-12-01T00:00:00.000Z');
    expect(w.elapsedDays).toBe(10);
    expect(w.monthDays).toBe(31);
    expect(monthWindow(new Date('2027-02-15T12:00:00Z')).monthDays).toBe(28);
  });
});

describe('summarizeUsage', () => {
  const window = monthWindow(new Date('2026-12-11T00:00:00Z'));

  it('projects the month linearly and prices requests and CPU at the overage rates', () => {
    const u = summarizeUsage([row('2026-12-02', 60_000, 120_000_000), row('2026-12-01', 40_000, 80_000_000, 3)], window);
    expect(u.byDay.map((d: { date: string }) => d.date)).toEqual(['2026-12-01', '2026-12-02']);
    expect(u.total).toEqual({ requests: 100_000, errors: 3, subrequests: 0, cpuMs: 200_000 });
    expect(u.projected.requests).toBeCloseTo(310_000);
    // 0.31 M requests × 0.30 + 0.62 M CPU-ms × 0.02
    expect(u.usdProjected).toBeCloseTo(0.31 * 0.3 + 0.62 * 0.02, 6);
    expect(u.overBudget).toBe(false);
  });

  it('prices each source fetch as one more request to the zone\'s Workers, with their CPU', () => {
    // 10 days, 50 rebuilds of 216 sources: 10,800 subrequests, 33,480 projected.
    const u = summarizeUsage([row('2026-12-03', 1_000, 2_000_000, 0, 10_800)], window);
    expect(u.projected.subrequests).toBeCloseTo(33_480);
    const requests = (1_000 + 10_800) * 3.1;
    const cpuMs = (2_000 + 10_800 * ZONE_WORKER_CPU_MS_PER_SUBREQUEST) * 3.1;
    expect(u.usdProjected).toBeCloseTo((requests / 1e6) * 0.3 + (cpuMs / 1e6) * 0.02, 6);
    expect(renderReport(u, 'off')).toContain("| Subrequests (index sources, each a request to this zone's Workers) | 10,800 | 33,480 |");
  });

  it('alarms on the projected requests even while the price is still small', () => {
    const u = summarizeUsage([row('2026-12-05', Math.ceil((MONTHLY_REQUESTS_ALERT * 10) / 31) + 10, 0)], window);
    expect(u.usdProjected).toBeLessThan(MONTHLY_USD_ALERT);
    expect(u.overBudget).toBe(true);
  });

  it('alarms on a CPU runaway with few requests', () => {
    const cpuMsOverBudget = ((MONTHLY_USD_ALERT / 0.02) * 1e6 * 10) / 31 + 1e6;
    const u = summarizeUsage([row('2026-12-05', 1_000, cpuMsOverBudget * 1000)], window);
    expect(u.overBudget).toBe(true);
  });

  it('no rows (Worker not deployed yet) is zero usage, not an error', () => {
    const u = summarizeUsage(undefined, window);
    expect(u.total.requests).toBe(0);
    expect(u.overBudget).toBe(false);
  });
});

describe('renderReport', () => {
  it('shows month to date, projection, cost and the zone setting', () => {
    const u = summarizeUsage([row('2026-12-01', 1234, 5_000_000)], monthWindow(new Date('2026-12-11T00:00:00Z')));
    const report = renderReport(u, 'off');
    expect(report).toContain('| Requests | 1,234 | 3,825 |');
    expect(report).toContain('search_for_agents: **off** (must stay off)');
  });
});
