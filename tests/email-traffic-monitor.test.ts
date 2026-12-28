import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { emailTrafficWindow, runEmailTrafficMonitor } from '../scripts/monitor-email-traffic.mjs';

const cronTime = new Date('2028-03-28T04:17:00Z');
const dates = ['20280324', '20280325'];

function row(date: string, sessions: string, channel = 'Email') {
  return {
    dimensionValues: [{ value: date }, { value: channel }],
    metricValues: [{ value: sessions }],
  };
}

function report(rows = [row(dates[0], '121'), row(dates[1], '119')], metadata = {}) {
  return { metadata: { timeZone: 'Europe/Zurich', ...metadata }, rowCount: rows.length, rows };
}

async function dryRun(payload: unknown, status = 200) {
  const fetchImpl = vi.fn(async (_url: string, _options: RequestInit) =>
    new Response(JSON.stringify(payload), { status }));
  const log = { log: vi.fn() };
  const result = await runEmailTrafficMonitor({
    now: cronTime,
    getToken: async () => 'synthetic-token',
    fetchImpl,
    log,
  });
  return { result, fetchImpl, log };
}

describe('Email traffic monitor', () => {
  it.each([
    ['2028-03-26T04:17:00Z', '2028-03-23'],
    ['2028-03-27T04:17:00Z', '2028-03-24'],
    ['2028-03-28T04:17:00Z', '2028-03-25'],
    ['2028-10-29T04:17:00Z', '2028-10-26'],
    ['2028-10-30T04:17:00Z', '2028-10-27'],
    ['2028-10-31T04:17:00Z', '2028-10-28'],
    ['2028-10-30T22:30:00Z', '2028-10-28'],
  ])('advances settled dates in Zurich at %s', (now, end) => {
    expect(emailTrafficWindow(new Date(now)).end).toBe(end);
  });

  it('raises an alarm for two complete low Email days', async () => {
    const { result, fetchImpl, log } = await dryRun(report());
    expect(result).toBe('alarm');
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1].body))).toMatchObject({
      dateRanges: [{ startDate: '2028-03-24', endDate: '2028-03-25' }],
      dimensions: [{ name: 'date' }, { name: 'sessionDefaultChannelGroup' }],
      metrics: [{ name: 'sessions' }],
      dimensionFilter: {
        filter: {
          fieldName: 'sessionDefaultChannelGroup',
          stringFilter: { matchType: 'EXACT', value: 'Email' },
        },
      },
    });
    expect(log.log).toHaveBeenCalledWith('[email-traffic] status=alarm; measurements withheld');
  });

  it('does not alarm for just one low day', async () => {
    const { result } = await dryRun(report([row(dates[0], '199'), row(dates[1], '200')]));
    expect(result).toBe('ok');
  });

  it.each([
    ['missing day', report([row(dates[0], '0')])],
    ['duplicate date', report([row(dates[0], '0'), row(dates[0], '0')])],
    ['wrong channel', report([row(dates[0], '0'), row(dates[1], '0', 'Direct')])],
    ['invalid metric', report([row(dates[0], ''), row(dates[1], '0')])],
    ['truncated report', { ...report(), rowCount: 3 }],
    ['time zone mismatch', report(undefined, { timeZone: 'UTC' })],
    ['thresholded report', report(undefined, { subjectToThresholding: true })],
    ['sampled report', report(undefined, { samplingMetadatas: [{}] })],
  ])('keeps %s pending', async (_name, payload) => {
    expect((await dryRun(payload)).result).toBe('pending');
  });

  it('does not leak the API error or alarm when the report cannot be read', async () => {
    const { result, log } = await dryRun({ error: 'synthetic API details' }, 403);
    expect(result).toBe('unavailable');
    expect(log.log).toHaveBeenCalledWith('[email-traffic] status=unavailable; measurements withheld');
  });

  it('uses a distinct daily cron and only opens issues for a measured alarm', () => {
    const workflow = readFileSync('.github/workflows/email-traffic-monitor.yml', 'utf8');
    const revenue = readFileSync('.github/workflows/revenue-signal-monitor.yml', 'utf8');
    expect(workflow).toContain("cron: '17 4 * * *'");
    expect(workflow).toContain("group: email-traffic-monitor");
    expect(revenue).not.toMatch(/17 4 \* \* \*|email-traffic-monitor/);
    expect(workflow).toContain("if: steps.email.outputs.status == 'alarm'");
  });
});
