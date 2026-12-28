import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
 fetchFormatZeros,
 isAdSenseSnapshotDateIndexNotReady,
 loadSnapshots,
} from '../scripts/adsense-hourly-monitor.mjs';
import {
 buildIssueBody,
 buildSnapshot,
 comparableSnapshot,
 detectStale,
 diagnose,
 evaluateClosedDay,
 evaluateIntraday,
 hourlyDeltas,
 localClock,
 monitorDecision,
 shiftDate,
 SNAPSHOT_RETENTION_DAYS,
 snapshotId,
} from '../scripts/lib/adsense-hourly.mjs';
import { closedFormatWindow, evaluateFormatZeros } from '../scripts/lib/adsense-format-zero.mjs';
import { LOOP_CLOCK_ENTRIES } from '../functions/src/loopClockTable.js';

const snap = (date: string, minuteOfDay: number, earnings: number, pageViews = 1000) => ({
 date,
 minuteOfDay,
 earnings,
 pageViews,
 capturedAt: `${date}T${String(Math.floor(minuteOfDay / 60)).padStart(2, '0')}:${String(minuteOfDay % 60).padStart(2, '0')}:00.000Z`,
});
const day = (date: string, earnings: number, pageViews = 3000) => ({ date, earnings, pageViews });

describe('calendar helpers', () => {
 it('reads the account clock, not UTC', () => {
  expect(localClock(new Date('2026-10-31T23:30:00Z'))).toEqual({ date: '2026-11-01', hour: 0, minuteOfDay: 30 });
  expect(localClock(new Date('2026-07-01T22:30:00Z')).date).toBe('2026-07-02');
 });

 it('crosses month ends and keeps the id unique across the DST repeated hour', () => {
  expect(shiftDate('2026-11-03', -7)).toBe('2026-10-27');
  expect(snapshotId(new Date('2026-10-25T00:30:00Z'))).not.toBe(snapshotId(new Date('2026-10-25T01:30:00Z')));
 });

 it('stores zero, not undefined, before AdSense has a row for the day', () => {
  const capturedAt = new Date('2026-10-31T23:05:00Z');
  const snapshot = buildSnapshot({ capturedAt, today: undefined });
  expect(snapshot).toMatchObject({ date: '2026-11-01', earnings: 0, pageViews: 0, coverage: null });
  expect(snapshot.expiresAt).toEqual(new Date(capturedAt.getTime() + SNAPSHOT_RETENTION_DAYS * 86_400_000));
 });
});

describe('hourlyDeltas', () => {
 it('derives hourly amounts and flags a downward revision instead of hiding it', () => {
  const rows = [snap('2026-10-31', 60, 1), snap('2026-10-31', 120, 3.5, 1500), snap('2026-10-31', 180, 3, 1600)];
  const deltas = hourlyDeltas(rows, '2026-10-31');
  expect(deltas.map((d) => d.earnings)).toEqual([1, 2.5, -0.5]);
  expect(deltas.map((d) => d.revised)).toEqual([false, false, true]);
  expect(deltas[1].spanMinutes).toBe(60);
 });
});

describe('comparableSnapshot', () => {
 it('picks the nearest run and refuses one outside the tolerance', () => {
  const rows = [snap('2026-10-24', 540, 3), snap('2026-10-24', 600, 4)];
  expect(comparableSnapshot(rows, '2026-10-24', 590, 45)?.earnings).toBe(4);
  expect(comparableSnapshot(rows, '2026-10-24', 700, 45)).toBeNull();
 });
});

describe('evaluateIntraday', () => {
 const baseline = [600, 660, 720].map((m) => snap('2026-10-24', m, 20));

 it('waits for a week of history', () => {
  const today = [600, 660, 720].map((m) => snap('2026-10-31', m, 1));
  expect(evaluateIntraday(today, '2026-10-31').status).toBe('pending');
 });

 it('needs every confirmation run under the threshold', () => {
  const single = [snap('2026-10-31', 600, 18), snap('2026-10-31', 660, 18), snap('2026-10-31', 720, 14)];
  expect(evaluateIntraday([...baseline, ...single], '2026-10-31').status).toBe('ok');
  const all = [600, 660, 720].map((m) => snap('2026-10-31', m, 14));
  expect(evaluateIntraday([...baseline, ...all], '2026-10-31')).toMatchObject({ status: 'alarm', key: 'intraday-2026-10-31', severe: true });
 });

 it('stays silent on a morning total too small to mean anything', () => {
  const morning = [600, 660, 720].map((m) => snap('2026-10-24', m, 11.99));
  const today = [600, 660, 720].map((m) => snap('2026-10-31', m, 1));
  expect(evaluateIntraday([...morning, ...today], '2026-10-31').status).toBe('pending');
 });
});

describe('evaluateClosedDay', () => {
 it('compares yesterday with the same weekday a week earlier, exactly at -20%', () => {
  const rows = [day('2026-10-23', 10), day('2026-10-30', 8)];
  expect(evaluateClosedDay(rows, '2026-10-31', 12)).toMatchObject({ status: 'alarm', date: '2026-10-30', baselineDate: '2026-10-23', severe: false, consecutive: false });
  expect(evaluateClosedDay([day('2026-10-23', 10), day('2026-10-30', 8.5)], '2026-10-31', 12).status).toBe('ok');
 });

 it('waits for the morning settlement and for both days', () => {
  expect(evaluateClosedDay([day('2026-10-23', 10), day('2026-10-30', 1)], '2026-10-31', 11).status).toBe('pending');
  expect(evaluateClosedDay([day('2026-10-30', 1)], '2026-10-31', 12).status).toBe('pending');
 });

 it('marks the real 25-26/10 sequence as consecutive', () => {
  const rows = [day('2026-10-18', 19.45), day('2026-10-19', 30.08), day('2026-10-25', 14.64), day('2026-10-26', 23.09)];
  expect(evaluateClosedDay(rows, '2026-10-27', 12)).toMatchObject({ status: 'alarm', consecutive: true });
 });
});

describe('detectStale', () => {
 it('fires on a frozen daytime total only', () => {
  const frozen = [600, 660, 720, 780].map((m) => snap('2026-10-31', m, 5));
  expect(detectStale(frozen, '2026-10-31')).toBe(true);
  expect(detectStale(frozen.map((s, i) => ({ ...s, earnings: i })), '2026-10-31')).toBe(false);
  expect(detectStale([60, 120, 180, 240].map((m) => snap('2026-10-31', m, 5)), '2026-10-31')).toBe(false);
 });
});

describe('monitorDecision', () => {
 const ok = { status: 'ok' };
 const pending = { status: 'pending' };
 const alarm = { status: 'alarm', key: 'closed-2026-10-30', severe: false, consecutive: false, pageViewsChange: -0.3, rpmChange: 0 };

 it('notifies a day once, at medium priority unless deep or repeated', () => {
  expect(monitorDecision({ closed: alarm, intraday: pending, stale: null })).toMatchObject({ status: 'alarm', priority: 3 });
  expect(monitorDecision({ closed: { ...alarm, consecutive: true }, intraday: pending, stale: null }).priority).toBe(2);
  expect(monitorDecision({ closed: alarm, intraday: pending, stale: null, alreadyNotified: () => true }).status).toBe('notified');
 });

 it('recovers only on a measured healthy day', () => {
  expect(monitorDecision({ closed: ok, intraday: ok, stale: null }).status).toBe('recovered');
  expect(monitorDecision({ closed: pending, intraday: ok, stale: null }).status).toBe('pending');
 });

 it('tells traffic from monetization in the issue', () => {
  const decision = monitorDecision({
   closed: { ...alarm, kind: 'closed', date: '2026-10-30', baselineDate: '2026-10-23', earnings: 7, baselineEarnings: 10, change: -0.3 },
   intraday: pending,
   stale: null,
  });
  expect(diagnose(decision.alarms[0] as never)).toContain('traffico');
  expect(diagnose({ kind: 'closed', pageViewsChange: 0, rpmChange: -0.3 } as never)).toContain('monetizzazione');
  const body = buildIssueBody({ decision, runUrl: 'https://example.test/run' });
  expect(body).toContain('measurements and diagnostics are withheld');
  expect(body).not.toContain('-30%');
  expect(body).not.toContain('7.00');
  expect(body).not.toContain('10.00');
 });
});

describe('snapshot loading', () => {
 const indexError = () => Object.assign(new Error(
  'The query requires a COLLECTION_ASC index for collection adsense_hourly_snapshots and field date. That index is not ready yet.',
 ), { code: 9 });

 it('falls back only while the date index is propagating', async () => {
  const calls: string[] = [];
  const docs = [
   { data: () => ({ date: '2026-11-08', capturedAt: 'new' }) },
   { data: () => ({ date: '2026-10-31', capturedAt: 'old' }) },
   { data: () => ({ date: null, capturedAt: 'unknown' }) },
  ];
  const collection = {
   where: (...args: unknown[]) => {
    calls.push(`where:${args.join(':')}`);
    return { get: async () => { throw indexError(); } };
   },
   get: async () => {
    calls.push('get');
    return { docs };
   },
  };

  await expect(loadSnapshots({ collection: () => collection }, '2026-11-01')).resolves.toEqual([docs[0].data()]);
  expect(calls).toEqual(['where:date:>=:2026-11-01', 'get']);
 });

 it('does not hide a different Firestore failure behind the fallback', async () => {
  const collection = {
   where: () => ({ get: async () => { throw Object.assign(new Error('permission denied'), { code: 7 }); } }),
   get: async () => ({ docs: [] }),
  };

  await expect(loadSnapshots({ collection: () => collection }, '2026-11-01')).rejects.toThrow('permission denied');
  expect(isAdSenseSnapshotDateIndexNotReady(Object.assign(new Error('same message'), { code: 7 }))).toBe(false);
 });
});

describe('adsense-hourly-monitor.yml', () => {
 const workflow = readFileSync(resolve(__dirname, '../.github/workflows/adsense-hourly-monitor.yml'), 'utf8');

 it('runs on the external clock, because the native cron is not hourly here', () => {
  const entry = LOOP_CLOCK_ENTRIES.find((e) => e.workflow === 'adsense-hourly-monitor.yml');
  expect(entry).toMatchObject({ id: 'site-adsense-hourly-monitor', repo: 'site', everyMinutes: 60 });
  expect(workflow).toContain('loop_clock:');
  expect(workflow).toContain('[loop-clock');
 });

 it('isolates the public format dry run from every issue and snapshot write step', () => {
  const [monitor, dryRun] = workflow.split('  format-dry-run:');
  expect(monitor).toContain("if: github.event_name != 'workflow_dispatch' || !inputs.dry_run");
  expect(dryRun).toContain("if: github.event_name == 'workflow_dispatch' && inputs.dry_run");
  expect(dryRun).toContain('contents: read');
  expect(dryRun).toContain('node scripts/adsense-hourly-monitor.mjs --format-dry-run');
  expect(dryRun).not.toMatch(/issues: write|github-issue-creator|--ack|--out|upload-artifact/);
 });

 it('reports unknown format coverage after the aggregate failure reporter', () => {
  const failureStep = workflow.indexOf('Fail on unknown format coverage');
  expect(failureStep).toBeGreaterThan(workflow.indexOf('Report failure to GitHub Issues'));
  expect(workflow).toContain("if: always() && steps.monitor.outputs.format_status == 'unknown'");
  expect(workflow).toContain("if: steps.monitor.outputs.format_status == 'alarm'");
  expect(workflow).toContain("if: steps.monitor.outputs.format_status == 'recovered'");
 });

 it('acknowledges an alarm only after the issue exists', () => {
  expect(workflow.indexOf('github-issue-creator.mjs')).toBeLessThan(workflow.indexOf('--ack='));
 });
});

describe('closed days by AdSense format', () => {
 const clock = { date: '2026-11-02', hour: 12 };
 const window = closedFormatWindow(clock);
 const calendar = (date: string) => {
  const [year, month, day] = date.split('-').map(Number);
  return { year, month, day };
 };
 const report = (codes: string[], values: string[]) => {
  const rows = codes.flatMap((code) => values.map((amount, i) => ({
   cells: [shiftDate(window.start, i), code, amount].map((value) => ({ value })),
  })));
  return {
   headers: [{ name: 'DATE' }, { name: 'AD_FORMAT_CODE' }, { name: 'ESTIMATED_EARNINGS', currencyCode: 'CHF' }],
   startDate: calendar(window.start), endDate: calendar(window.end), rows, totalMatchedRows: String(rows.length),
  };
 };
 const codes = ['ANCHOR', 'ON_PAGE', 'INTERSTITIAL', 'MANUAL_REWARDED'];

 it('uses the latest three settled consecutive calendar days', () => {
  expect(window).toEqual({ start: '2026-10-30', end: '2026-11-01' });
  expect(closedFormatWindow({ ...clock, hour: 11 })).toEqual({ start: '2026-10-29', end: '2026-10-31' });
 });

 it.each(codes)('detects explicit zeros for %s independently of adjacent ad formats', (code) => {
  const input = report([...codes, 'MANUAL_INTERSTITIAL', 'SHOPPING_ANCHOR'], ['0', '0.00', '1']);
  input.rows.find(({ cells }) => cells[0].value === window.end && cells[1].value === code)!.cells[2].value = '0.00';
  const verdict = evaluateFormatZeros(input, window);
  expect(verdict.status).toBe('alarm');
  expect(verdict.formats.filter((format) => format.status === 'alarm').map((format) => format.code)).toEqual([code]);
 });

 it('reports a normal window and treats a negative adjustment as nonzero', () => {
  expect(evaluateFormatZeros(report(codes, ['0', '-0.01', '1']), window).status).toBe('ok');
 });

 it('keeps an absent format, duplicate date, or blank earnings unknown', () => {
  const input = report(codes.slice(0, 3), ['0', '0', '']);
  input.rows.push(input.rows[0]);
  input.totalMatchedRows = String(input.rows.length);
  const verdict = evaluateFormatZeros(input, window);
  expect(verdict.status).toBe('unknown');
  expect(verdict.formats.map((format) => format.status)).toEqual(codes.map(() => 'unknown'));
  expect(verdict.formats[0].days.map((day) => day.earnings)).toEqual([null, 0, null]);
 });

 it('keeps a mixed window unknown even with three explicit zeros for another format', () => {
  const input = report(codes, ['0', '0', '0']);
  input.rows.pop();
  input.totalMatchedRows = String(input.rows.length);
  const verdict = evaluateFormatZeros(input, window);
  expect(verdict.formats[0].status).toBe('alarm');
  expect(verdict.formats[3].status).toBe('unknown');
  expect(verdict.status).toBe('unknown');
 });

 it('cannot prove zero with incomplete coverage, warnings, or a different window', () => {
  const input = report(codes, ['0', '0', '0']);
  for (const patch of [{ totalMatchedRows: '100' }, { warnings: ['partial data'] }, { startDate: calendar('2026-10-29') }]) {
   expect(evaluateFormatZeros({ ...input, ...patch }, window).status).toBe('unknown');
  }
 });

 it.each([403, 429])('keeps HTTP %d unknown instead of inventing zeros', async (status) => {
  const calls: URL[] = [];
  const fetchImpl = async (url: string) => {
   calls.push(new URL(url));
   return calls.length === 1
    ? Response.json({ timeZone: { id: 'Europe/Rome' } })
    : new Response(null, { status });
  };
  expect((await fetchFormatZeros({ token: 'fixture', clock, fetchImpl })).status).toBe('unknown');
  expect(calls[1].searchParams.getAll('dimensions')).toEqual(['DATE', 'AD_FORMAT_CODE']);
  expect(calls[1].searchParams.get('reportingTimeZone')).toBe('ACCOUNT_TIME_ZONE');
 });

 it('refuses a differently zoned account without reading a report', async () => {
  const calls: string[] = [];
  const fetchImpl = async (url: string) => {
   calls.push(url);
   return Response.json({ timeZone: { id: 'America/Los_Angeles' } });
  };
  expect((await fetchFormatZeros({ token: 'fixture', clock, fetchImpl })).status).toBe('unknown');
  expect(calls).toHaveLength(1);
 });
});
