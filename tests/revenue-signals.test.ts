/**
 * The hourly ad-revenue alarm (scripts/lib/revenue-signals.mjs,
 * scripts/monitor-revenue-signals.mjs, .github/workflows/revenue-signal-monitor.yml).
 *
 * Pinned here:
 * - the detector on synthetic weeks (windows, persistence, low volume, baseline);
 * - the issue lifecycle: fixed title outside close-recovered-failure-issues,
 *   body in the bl-planner card shape, open/resolve gated on the run status.
 * - GA4 gaps stay pending instead of becoming zero, while a real zero still
 *   alarms and a stale report raises the distinct freshness signal.
 */
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import { TITLE_RE } from '../scripts/ci/close-recovered-failure-issues.mjs';
import {
  DEFAULT_CONFIG,
  GA4_FRESHNESS_SIGNAL,
  ISSUE_TITLE,
  SIGNALS,
  buildIssueBody,
  dateHourInZone,
  evaluateRevenueSignals,
  monitorDecision,
  shiftDateHour,
  windowKeys,
} from '../scripts/lib/revenue-signals.mjs';
import { buildTargetMarketCountryFilter } from '../scripts/lib/ga4-target-market.mjs';
import { runGa4Report } from '../scripts/lib/ga4-service-account.mjs';
import { earliestHourNeeded, fetchCheckoutFailureReasonCounts, fetchHourlyCounts, runMonitor } from '../scripts/monitor-revenue-signals.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workflow = readFileSync(resolve(REPO_ROOT, '.github/workflows/revenue-signal-monitor.yml'), 'utf8');

type Counts = Record<string, number>;

// Four identical weeks ending on 2026-09-28: busy days 08-21h, quiet nights.
function syntheticWeeks(): Record<string, Counts> {
  const hours: Record<string, Counts> = {};
  for (let k = shiftDateHour('2026092823', -24 * 28); k <= '2026092823'; k = shiftDateHour(k, 1)) {
    const h = Number(k.slice(8));
    const busy = h >= 8 && h <= 21;
    hours[k] = busy
      ? { sessions: 200, pageViews: 500, impressions: 700, revenue: 1.5, ad_filled: 400, ad_consent_granted: 60, ad_consent_denied: 6 }
      : { sessions: 20, pageViews: 40, impressions: 50, revenue: 0.1, ad_filled: 30, ad_consent_granted: 5, ad_consent_denied: 1 };
  }
  return hours;
}

function degrade(hours: Record<string, Counts>, from: string, to: string, patch: (c: Counts) => Counts) {
  for (let k = from; k <= to; k = shiftDateHour(k, 1)) hours[k] = patch({ ...hours[k] });
  return hours;
}

const statusOf = (r: ReturnType<typeof evaluateRevenueSignals>, signal: string) => r.checks.find((c) => c.signal === signal)?.status;

describe('dateHour arithmetic', () => {
  it('crosses midnight and months', () => {
    expect(shiftDateHour('2026093023', 1)).toBe('2026100100');
    expect(shiftDateHour('2026100100', -1)).toBe('2026093023');
    expect(shiftDateHour('2026092814', -168)).toBe('2026092114');
  });

  it('reads the current hour in the property time zone, summer and winter', () => {
    expect(dateHourInZone(new Date('2026-09-28T13:05:00Z'))).toBe('2026092815');
    expect(dateHourInZone(new Date('2026-12-01T23:30:00Z'))).toBe('2026120200');
  });

  it('windows end hours before the run and shift by whole weeks', () => {
    expect(windowKeys('2026092714', DEFAULT_CONFIG.eventsWindow)).toEqual(['2026092711', '2026092712']);
    expect(windowKeys('2026092714', DEFAULT_CONFIG.revenueWindow)).toEqual(['2026092708', '2026092709', '2026092710']);
    expect(windowKeys('2026092714', DEFAULT_CONFIG.eventsWindow, 1)).toEqual(['2026092011', '2026092012']);
  });

  it('fetches far enough back for three baseline weeks and the recovery look-back', () => {
    const earliest = earliestHourNeeded('2026092816');
    for (let back = 0; back < DEFAULT_CONFIG.recoveryRuns; back++) {
      const run = shiftDateHour('2026092816', -back);
      expect(windowKeys(run, DEFAULT_CONFIG.revenueWindow, 3)[0] >= earliest).toBe(true);
    }
  });
});

describe('evaluateRevenueSignals on synthetic weeks', () => {
  it('stays silent on an ordinary day', () => {
    const r = evaluateRevenueSignals({ hours: syntheticWeeks(), currentHour: '2026092816' });
    expect(r.alarms).toEqual([]);
    expect(r.checks.every((c) => c.status === 'ok')).toBe(true);
  });

  it('fires consent in one run when CMP decisions collapse', () => {
    const hours = degrade(syntheticWeeks(), '2026092811', '2026092816', (c) => ({ ...c, ad_consent_granted: 1, ad_consent_denied: 0 }));
    const r = evaluateRevenueSignals({ hours, currentHour: '2026092814' });
    expect(r.alarms.map((a) => a.signal)).toEqual(['consent']);
    expect(r.alarms[0].ratio).toBeLessThan(0.1);
  });

  it('needs two runs below threshold before fill becomes an alarm', () => {
    const hours = degrade(syntheticWeeks(), '2026092812', '2026092812', (c) => ({ ...c, ad_filled: 20 }));
    // The window of the 14h run is 11-12h: one degraded hour.
    expect(statusOf(evaluateRevenueSignals({ hours, currentHour: '2026092814' }), 'fill')).toBe('ok');
    degrade(hours, '2026092811', '2026092813', (c) => ({ ...c, ad_filled: 20 }));
    expect(statusOf(evaluateRevenueSignals({ hours, currentHour: '2026092814' }), 'fill')).toBe('below_once');
    expect(statusOf(evaluateRevenueSignals({ hours, currentHour: '2026092815' }), 'fill')).toBe('alarm');
  });

  it('reads revenue only on settled hours', () => {
    // The last three hours carry no revenue yet (AdSense link lag): no alarm.
    const hours = degrade(syntheticWeeks(), '2026092813', '2026092815', (c) => ({ ...c, revenue: 0, impressions: 0 }));
    expect(statusOf(evaluateRevenueSignals({ hours, currentHour: '2026092816' }), 'revenue')).toBe('ok');
  });

  it('judges traffic when a daytime slot drops to zero (site or tag down), never as low volume', () => {
    const zero = { sessions: 0, pageViews: 0, impressions: 0, revenue: 0, ad_filled: 0, ad_consent_granted: 0, ad_consent_denied: 0 };
    const hours = degrade(syntheticWeeks(), '2026092811', '2026092816', () => ({ ...zero }));
    const first = evaluateRevenueSignals({ hours, currentHour: '2026092814' });
    expect(statusOf(first, 'traffic')).toBe('below_once');
    expect(statusOf(first, 'consent')).toBe('low_volume');
    expect(monitorDecision({ hours, currentHour: '2026092814' }).status).toBe('watching');
    const second = evaluateRevenueSignals({ hours, currentHour: '2026092815' });
    expect(second.alarms.map((a) => a.signal)).toContain('traffic');
    expect(monitorDecision({ hours, currentHour: '2026092815' }).status).toBe('alarm');
  });


  it('keeps a window with missing recent GA4 rows pending instead of treating them as zero', () => {
    const hours = syntheticWeeks();
    delete hours['2026092812'];
    const evaluation = evaluateRevenueSignals({ hours, currentHour: '2026092814' });
    expect(statusOf(evaluation, 'traffic')).toBe('incomplete');
    expect(monitorDecision({ hours, currentHour: '2026092814' })).toMatchObject({ status: 'pending' });
    expect(evaluation.alarms).toEqual([]);
    delete hours['2026092811'];
    expect(statusOf(evaluateRevenueSignals({ hours, currentHour: '2026092814' }), 'traffic')).toBe('pending');
  });

  it('still alarms when the complete low-value rows are real', () => {
    const hours = degrade(syntheticWeeks(), '2026092811', '2026092813', (c) => ({ ...c, pageViews: 1 }));
    const evaluation = evaluateRevenueSignals({ hours, currentHour: '2026092815' });
    expect(statusOf(evaluation, 'traffic')).toBe('alarm');
    expect(evaluation.alarms.map((a) => a.signal)).toContain('traffic');
  });

  it('raises a distinct freshness alarm when no recent GA4 hour has been processed', () => {
    const hours = syntheticWeeks();
    for (const key of Object.keys(hours)) if (key >= '2026092810') delete hours[key];
    const decision = monitorDecision({ hours, currentHour: '2026092816' });
    expect(decision.status).toBe('alarm');
    expect(decision.evaluation.alarms.map((a) => a.signal)).toEqual(['ga4_freshness']);
    expect(statusOf(decision.evaluation, 'traffic')).toBe('pending');
    expect(decision.evaluation.freshness.latestAvailableHour).toBe('2026092809');
    expect(decision.evaluation.freshness.ageHours).toBe(7);
  });

  it('skips night volumes and missing baselines instead of guessing', () => {
    const hours = syntheticWeeks();
    const night = evaluateRevenueSignals({ hours, currentHour: '2026092805' });
    expect(night.checks.filter((c) => c.signal !== GA4_FRESHNESS_SIGNAL).every((c) => c.status === 'low_volume')).toBe(true);
    for (const k of Object.keys(hours)) if (k < '2026092800') delete hours[k];
    const missingBaseline = evaluateRevenueSignals({ hours, currentHour: '2026092816' });
    expect(missingBaseline.checks.filter((c) => c.signal !== GA4_FRESHNESS_SIGNAL).every((c) => c.status === 'no_baseline')).toBe(true);
  });
});

// Synthetic consent drop used to verify that the detector raises the matching signal.
const collapsed = () => degrade(syntheticWeeks(), '2026092711', '2026092716', (c) => ({ ...c, ad_consent_granted: 0, ad_consent_denied: 0 }));

describe('monitorDecision', () => {
  it('a slot busier than its thin baseline does not hold the issue open', () => {
    const hours = syntheticWeeks();
    const before = monitorDecision({ hours, currentHour: '2026092816' });
    expect(before.status).toBe('recovered');
    // 04h is a night slot in every baseline week; today it passes the floor.
    hours['2026092804'] = { ...hours['2026092811'] };
    const busy = evaluateRevenueSignals({ hours, currentHour: '2026092806' });
    expect(statusOf(busy, 'consent')).toBe('low_volume');
    expect(monitorDecision({ hours, currentHour: '2026092816' }).status).toBe('recovered');

    // Weeks GA4 never returned are still a missing baseline.
    for (const k of Object.keys(hours)) if (k < '2026092800') delete hours[k];
    expect(statusOf(evaluateRevenueSignals({ hours, currentHour: '2026092816' }), 'consent')).toBe('no_baseline');
  });

  it('alarms, then watches for a day, then recovers', () => {
    const hours = collapsed();
    expect(monitorDecision({ hours, currentHour: '2026092714' }).status).toBe('alarm');
    const watching = monitorDecision({ hours, currentHour: '2026092808' });
    expect(watching.status).toBe('watching');
    expect(watching.lastAlarmHour).toBe('2026092718');
    expect(monitorDecision({ hours, currentHour: '2026092819' }).status).toBe('recovered');
  });

  it('is quiet when nothing could be measured', () => {
    const hours = syntheticWeeks();
    for (const k of Object.keys(hours)) if (k < '2026092700') delete hours[k];
    expect(monitorDecision({ hours, currentHour: '2026092816' }).status).toBe('quiet');
  });

  it('recovers after 24 complete clean targets when low-volume slots are neutral', () => {
    const hours = syntheticWeeks();
    const currentHour = '2026092816';
    let hasMeasuredSignal = false;
    for (let back = 0; back < DEFAULT_CONFIG.recoveryRuns; back++) {
      const runHour = shiftDateHour(currentHour, -back);
      const evaluation = evaluateRevenueSignals({ hours, currentHour: runHour });
      expect(evaluation.alarms).toEqual([]);
      const signalChecks = evaluation.checks.filter((check) => SIGNALS[check.signal as keyof typeof SIGNALS]);
      expect(signalChecks).toHaveLength(Object.keys(SIGNALS).length);
      expect(signalChecks.every((check) => check.status === 'ok' || check.status === 'low_volume')).toBe(true);
      hasMeasuredSignal ||= signalChecks.some((check) => check.status === 'ok');
    }
    expect(hasMeasuredSignal).toBe(true);
    expect(monitorDecision({ hours, currentHour }).status).toBe('recovered');
  });

  it('does not treat a complete all-low-volume target as recovery evidence', () => {
    const hours = syntheticWeeks();
    const decision = monitorDecision({
      hours,
      currentHour: '2026092805',
      config: { ...DEFAULT_CONFIG, recoveryRuns: 1 },
    });
    const signalChecks = decision.evaluation.checks.filter((check) => SIGNALS[check.signal as keyof typeof SIGNALS]);
    expect(signalChecks).toHaveLength(Object.keys(SIGNALS).length);
    expect(signalChecks.every((check) => check.status === 'low_volume')).toBe(true);
    expect(decision.status).toBe('quiet');
  });

  it('keeps the revenue issue open when only one of the final 24 runs is measured', () => {
    const hours = degrade(syntheticWeeks(), '2026092611', '2026092616', (c) => ({
      ...c,
      ad_consent_granted: 1,
      ad_consent_denied: 0,
    }));
    const currentHour = '2026092814';

    for (let back = 1; back < DEFAULT_CONFIG.recoveryRuns; back++) {
      const runHour = shiftDateHour(currentHour, -back);
      for (const signal of Object.values(SIGNALS)) {
        const currentWindow = new Set(windowKeys(currentHour, DEFAULT_CONFIG[signal.window]));
        const priorOnlyHours = windowKeys(runHour, DEFAULT_CONFIG[signal.window])
          .filter((hour) => !currentWindow.has(hour));
        for (const hour of priorOnlyHours) {
          for (const week of DEFAULT_CONFIG.baselineWeeks.slice(0, 2)) {
            delete hours[shiftDateHour(hour, -week * 168)];
          }
        }
      }
    }

    const isMeasured = (evaluation: ReturnType<typeof evaluateRevenueSignals>) =>
      evaluation.checks.some((check) => SIGNALS[check.signal as keyof typeof SIGNALS]
        && (check.status === 'ok' || check.status === 'below_once'));
    const isPending = (evaluation: ReturnType<typeof evaluateRevenueSignals>) =>
      evaluation.checks.some((check) => check.status === 'pending' || check.status === 'incomplete');

    expect(isMeasured(evaluateRevenueSignals({ hours, currentHour }))).toBe(true);
    for (let back = 1; back < DEFAULT_CONFIG.recoveryRuns; back++) {
      const evaluation = evaluateRevenueSignals({ hours, currentHour: shiftDateHour(currentHour, -back) });
      expect(isMeasured(evaluation)).toBe(false);
      expect(isPending(evaluation)).toBe(false);
    }
    expect(monitorDecision({ hours, currentHour }).status).toBe('watching');
  });
});

describe('issue lifecycle', () => {
  it('uses a fixed title the dedup and the recovery closer can hold', () => {
    expect(ISSUE_TITLE.length).toBeLessThanOrEqual(60);
    expect(ISSUE_TITLE).not.toMatch(/\d/);
    // Not a `Workflow Failure:` title: a green run must not close a revenue alarm.
    expect(TITLE_RE.test(ISSUE_TITLE)).toBe(false);
  });

  it('writes a status-only bl-planner card without exposing measurements or diagnostics', () => {
    const body = buildIssueBody({ decision: { evaluation: { alarms: [{
      signal: 'revenue', current: 987654.321, baseline: 123456.789, ratio: 0.12345,
      timestamp: 'SYNTHETIC_PRIVATE_TIMESTAMP', diagnostic: 'SYNTHETIC_PRIVATE_DIAGNOSTIC',
    }] } } as never, runUrl: 'https://example.test/run/1' });
    for (const field of ['SCHEDA:', '1-CAUSA:', '2-FIX:', '3-METRICA:', '4-OSSERVATORE:', '5-FALLIMENTO:']) expect(body).toContain(field);
    expect(body).toContain('Raw GA4 values');
    expect(body).toContain('authorized private runtime');
    expect(body).not.toContain('987654.321');
    expect(body).not.toContain('123456.789');
    expect(body).not.toContain('0.12345');
    expect(body).not.toContain('SYNTHETIC_PRIVATE_TIMESTAMP');
    expect(body).not.toContain('SYNTHETIC_PRIVATE_DIAGNOSTIC');
    expect(body).toContain('## Suggested action');
    // check-workflows-scope.mjs routes the fixer from the body: no workflow path in it.
    expect(body).not.toMatch(/\.github\/workflows\//);
    expect(body).toContain(`5-FALLIMENTO: "${ISSUE_TITLE}"`);
  });

  it('describes a GA4 freshness alarm without treating it as a traffic ratio', () => {
    const hours = syntheticWeeks();
    for (const key of Object.keys(hours)) if (key >= '2026092810') delete hours[key];
    const body = buildIssueBody({ decision: monitorDecision({ hours, currentHour: '2026092816' }) });
    expect(body).toContain('ga4_freshness');
    expect(body).toContain('Raw GA4 values');
    expect(body).not.toContain('2026092816');
    expect(body).not.toContain('undefined');
  });
});

describe('fetchHourlyCounts', () => {
  const report = (rows: unknown[], rowCount = rows.length) => ({ ok: true, json: async () => ({ rows, rowCount }) });

  it('retries a transient GA4 transport failure before giving up', async () => {
    vi.useFakeTimers();
    try {
      let attempts = 0;
      const request = runGa4Report({
        token: 't',
        body: { dimensions: [] },
        fetchImpl: async () => {
          attempts += 1;
          if (attempts === 1) throw new TypeError('fetch failed');
          return { ok: true, json: async () => ({ rows: [] }) };
        },
      });

      await vi.advanceTimersByTimeAsync(2_000);
      await expect(request).resolves.toEqual({ rows: [] });
      expect(attempts).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('merges the metrics and the ad events per hour', async () => {
    const calls: string[] = [];
    const bodies: Record<string, unknown>[] = [];
    const fetchImpl = async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      calls.push(body.dateRanges[0].startDate);
      return body.dimensions.length === 1
        ? report([{ dimensionValues: [{ value: '2026092814' }], metricValues: [{ value: '10' }, { value: '25' }, { value: '30' }, { value: '0.05' }] }])
        : report([
            { dimensionValues: [{ value: '2026092814' }, { value: 'ad_filled' }], metricValues: [{ value: '20' }] },
            { dimensionValues: [{ value: '2026092813' }, { value: 'ad_filled' }], metricValues: [{ value: '99' }] },
          ]);
    };
    const hours = await fetchHourlyCounts({ token: 't', currentHour: '2026092816', fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(hours['2026092814']).toEqual({ sessions: 10, pageViews: 25, impressions: 30, revenue: 0.05, ad_filled: 20 });
    expect(hours['2026092813']).toBeUndefined();
    expect(calls).toEqual(['2026-09-06', '2026-09-06']);
    expect(bodies[0].dimensionFilter).toEqual(buildTargetMarketCountryFilter());
    expect((bodies[1].dimensionFilter as { andGroup: { expressions: unknown[] } }).andGroup.expressions[0]).toEqual(buildTargetMarketCountryFilter());
  });

  it('refuses a truncated report instead of measuring on partial data', async () => {
    const fetchImpl = async () => report([], 12_000);
    await expect(fetchHourlyCounts({ token: 't', currentHour: '2026092816', fetchImpl: fetchImpl as unknown as typeof fetch })).rejects.toThrow(/truncated/);
  });
});

describe('fetchCheckoutFailureReasonCounts', () => {
  const report = (rows: unknown[], rowCount = rows.length, metadata = {}) => ({
    ok: true,
    json: async () => ({ rows, rowCount, metadata }),
  });

  it('uses only checkout_failed with the registered reason dimension and redacts labels', async () => {
    let body: Record<string, unknown> | undefined;
    const fetchImpl = async (_url: string, init: { body: string }) => {
      body = JSON.parse(init.body);
      return report([
        { dimensionValues: [{ value: 'checkout_failed' }, { value: 'SYNTHETIC_REASON_A' }], metricValues: [{ value: '2' }] },
        { dimensionValues: [{ value: 'checkout_failed' }, { value: 'SYNTHETIC_REASON_B' }], metricValues: [{ value: '1' }] },
        { dimensionValues: [{ value: 'checkout_failed' }, { value: '(not set)' }], metricValues: [{ value: '7' }] },
        { dimensionValues: [{ value: 'checkout_failed' }, { value: '(other)' }], metricValues: [{ value: '8' }] },
      ]);
    };

    const counts = await fetchCheckoutFailureReasonCounts({
      token: 't',
      currentHour: '2026092816',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(counts).toEqual([2, 1]);
    expect(JSON.stringify(counts)).not.toContain('SYNTHETIC_REASON');
    expect(body?.dateRanges).toEqual([{ startDate: '2026-09-27', endDate: '2026-09-27' }]);
    expect(body?.dimensions).toEqual([{ name: 'eventName' }, { name: 'customEvent:reason' }]);
    expect(body?.metrics).toEqual([{ name: 'eventCount' }]);
    expect(body?.dimensionFilter).toEqual({
      andGroup: {
        expressions: [
          buildTargetMarketCountryFilter(),
          { filter: { fieldName: 'eventName', stringFilter: { value: 'checkout_failed', matchType: 'EXACT' } } },
        ],
      },
    });
  });

  it('accepts an empty day and rejects partial, thresholded, or mislabeled reports', async () => {
    const empty = async () => report([]);
    await expect(fetchCheckoutFailureReasonCounts({ token: 't', currentHour: '2026092816', fetchImpl: empty as unknown as typeof fetch })).resolves.toEqual([]);

    const truncated = async () => report([], 10_001);
    await expect(fetchCheckoutFailureReasonCounts({ token: 't', currentHour: '2026092816', fetchImpl: truncated as unknown as typeof fetch })).rejects.toThrow(/truncated/);

    const thresholded = async () => report([], 0, { subjectToThresholding: true });
    await expect(fetchCheckoutFailureReasonCounts({ token: 't', currentHour: '2026092816', fetchImpl: thresholded as unknown as typeof fetch })).rejects.toThrow(/incomplete/);

    const wrongEvent = async () => report([
      { dimensionValues: [{ value: 'checkout_invalid' }, { value: 'SYNTHETIC_REASON' }], metricValues: [{ value: '1' }] },
    ]);
    await expect(fetchCheckoutFailureReasonCounts({ token: 't', currentHour: '2026092816', fetchImpl: wrongEvent as unknown as typeof fetch })).rejects.toThrow(/unexpected event/);
  });
});

describe('runMonitor (CLI contract)', () => {
  // Serve hourly counts the way the GA4 Data API returns them.
  function ga4From(hours: Record<string, Counts>, requests: Record<string, unknown>[] = []) {
    const metricRows = Object.entries(hours).map(([k, c]) => ({
      dimensionValues: [{ value: k }],
      metricValues: [c.sessions, c.pageViews, c.impressions, c.revenue].map((v) => ({ value: String(v) })),
    }));
    const eventRows = Object.entries(hours).flatMap(([k, c]) =>
      ['ad_filled', 'ad_consent_granted', 'ad_consent_denied'].map((e) => ({ dimensionValues: [{ value: k }, { value: e }], metricValues: [{ value: String(c[e]) }] })),
    );
    return (async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      const dimensions = body.dimensions.map((dimension: { name: string }) => dimension.name);
      const rows = dimensions[0] === 'dateHour'
        ? dimensions.length === 1 ? metricRows : eventRows
        : [{ dimensionValues: [{ value: 'checkout_failed' }, { value: 'SYNTHETIC_REASON' }], metricValues: [{ value: '3' }] }];
      return { ok: true, json: async () => ({ rows, rowCount: rows.length }) };
    }) as unknown as typeof fetch;
  }
  function checkoutReportFailureFrom(hours: Record<string, Counts>, requests: Record<string, unknown>[] = []) {
    const hourly = ga4From(hours, requests);
    return (async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      const dimensions = body.dimensions.map((dimension: { name: string }) => dimension.name);
      if (dimensions[0] === 'eventName' && dimensions[1] === 'customEvent:reason') {
        requests.push(body);
        return { ok: false, status: 403, text: async () => 'SYNTHETIC_PRIVATE_GA4_ERROR' };
      }
      return hourly(url, init);
    }) as unknown as typeof fetch;
  }
  const quietLog = () => {
    const errors: string[] = [];
    const logs: string[] = [];
    return { errors, logs, log: { log: (m: string) => logs.push(m), error: (m: string) => errors.push(m) } };
  };
  const tmpOutput = () => resolve(mkdtempSync(resolve(tmpdir(), 'revenue-signals-')), 'github-output');

  it('writes status to GITHUB_OUTPUT and exits 0 after a real measurement', async () => {
    const out = tmpOutput();
    const { logs, log } = quietLog();
    const requests: Record<string, unknown>[] = [];
    const code = await runMonitor({ argv: ['--current-hour=2026092816'], env: { GITHUB_OUTPUT: out }, fetchImpl: ga4From(syntheticWeeks(), requests), getToken: async () => 't', log });
    expect(code).toBe(0);
    expect(readFileSync(out, 'utf8')).toContain('status=recovered');
    expect(readFileSync(out, 'utf8')).toContain('checkout_report_status=available');
    expect(requests.some((body) => JSON.stringify(body.dimensions).includes('customEvent:reason'))).toBe(true);
    expect(logs.join('\n')).not.toContain('SYNTHETIC_REASON');
  });

  it('keeps a valid hourly alarm when the checkout report is unavailable', async () => {
    const currentHour = '2026092714';
    const hours = collapsed();
    const availableJson = tmpOutput();
    const unavailableJson = tmpOutput();
    const availableOutput = tmpOutput();
    const unavailableOutput = tmpOutput();
    const requestBodies: Record<string, unknown>[] = [];
    const availableRun = await runMonitor({
      argv: [`--current-hour=${currentHour}`, `--out=${availableJson}`],
      env: { GITHUB_OUTPUT: availableOutput },
      fetchImpl: ga4From(hours),
      getToken: async () => 't',
      log: quietLog().log,
    });
    const { errors, logs, log } = quietLog();
    const unavailableRun = await runMonitor({
      argv: [`--current-hour=${currentHour}`, `--out=${unavailableJson}`],
      env: { GITHUB_OUTPUT: unavailableOutput },
      fetchImpl: checkoutReportFailureFrom(hours, requestBodies),
      getToken: async () => 't',
      log,
    });
    const available = JSON.parse(readFileSync(availableJson, 'utf8'));
    const unavailable = JSON.parse(readFileSync(unavailableJson, 'utf8'));

    expect(availableRun).toBe(0);
    expect(unavailableRun).toBe(0);
    expect(available.status).toBe('alarm');
    expect(unavailable.status).toBe(available.status);
    expect(unavailable.alarms).toEqual(available.alarms);
    expect(unavailable.checkoutFailureReasonReportStatus).toBe('unavailable');
    expect(available.checkoutFailureReasonReportStatus).toBe('available');
    expect(readFileSync(unavailableOutput, 'utf8')).toContain('checkout_report_status=unavailable');
    expect(requestBodies).toHaveLength(3);
    expect(JSON.stringify(unavailable)).not.toContain('SYNTHETIC_REASON');
    expect(JSON.stringify(unavailable)).not.toContain('SYNTHETIC_PRIVATE_GA4_ERROR');
    expect(readFileSync(unavailableOutput, 'utf8')).not.toContain('SYNTHETIC_PRIVATE_GA4_ERROR');
    expect(errors.join('\n')).not.toContain('SYNTHETIC_PRIVATE_GA4_ERROR');
    expect(logs.join('\n')).not.toContain('SYNTHETIC_PRIVATE_GA4_ERROR');
  });

  it('writes pending for missing recent metric rows and does not emit an alarm', async () => {
    const out = tmpOutput();
    const hours = syntheticWeeks();
    delete hours['2026092811'];
    delete hours['2026092812'];
    const { log } = quietLog();
    const code = await runMonitor({ argv: ['--current-hour=2026092814'], env: { GITHUB_OUTPUT: out }, fetchImpl: ga4From(hours), getToken: async () => 't', log });
    expect(code).toBe(0);
    expect(readFileSync(out, 'utf8')).toContain('status=pending');
    expect(readFileSync(out, 'utf8')).toContain('alarms=');
  });

  it('fails with ::error:: and no status= when GA4 answers with two empty reports', async () => {
    const out = tmpOutput();
    const { errors, log } = quietLog();
    const empty = (async () => ({ ok: true, json: async () => ({ rows: [], rowCount: 0 }) })) as unknown as typeof fetch;
    const code = await runMonitor({ argv: ['--current-hour=2026092816'], env: { GITHUB_OUTPUT: out }, fetchImpl: empty, getToken: async () => 't', log });
    expect(code).toBe(1);
    expect(errors.join('\n')).toMatch(/::error::.*details withheld/);
    expect(existsSync(out)).toBe(false);
  });

  it('keeps hourly report failures fatal when the checkout report also fails', async () => {
    const out = tmpOutput();
    const requests: Record<string, unknown>[] = [];
    const hourly = ga4From(syntheticWeeks());
    const fetchImpl = (async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      const dimensions = body.dimensions.map((dimension: { name: string }) => dimension.name);
      requests.push(body);
      if (dimensions[0] === 'dateHour' && dimensions.length === 1) {
        return { ok: false, status: 403, text: async () => 'SYNTHETIC_PRIVATE_HOURLY_ERROR' };
      }
      if (dimensions[0] === 'eventName' && dimensions[1] === 'customEvent:reason') {
        return { ok: false, status: 403, text: async () => 'SYNTHETIC_PRIVATE_GA4_ERROR' };
      }
      return hourly(url, init);
    }) as unknown as typeof fetch;
    const { errors, log } = quietLog();
    const code = await runMonitor({
      argv: ['--current-hour=2026092816'],
      env: { GITHUB_OUTPUT: out },
      fetchImpl,
      getToken: async () => 't',
      log,
    });

    expect(code).toBe(1);
    expect(errors.join('\n')).toMatch(/::error::.*details withheld/);
    expect(errors.join('\n')).not.toContain('SYNTHETIC_PRIVATE_HOURLY_ERROR');
    expect(errors.join('\n')).not.toContain('SYNTHETIC_PRIVATE_GA4_ERROR');
    expect(existsSync(out)).toBe(false);
    expect(requests).toHaveLength(3);
  });

  it('rejects an hour that does not exist before calling GA4', async () => {
    const { errors, log } = quietLog();
    let called = false;
    const fetchImpl = (async () => { called = true; return { ok: true, json: async () => ({}) }; }) as unknown as typeof fetch;
    expect(await runMonitor({ argv: ['--current-hour=2026093214'], env: {}, fetchImpl, getToken: async () => 't', log })).toBe(1);
    expect(called).toBe(false);
    expect(errors.join('\n')).toContain('::error::');
  });
});

describe('revenue-signal-monitor.yml', () => {
  const titles = [...workflow.matchAll(/--title "([^"]+)"/g)].map((m) => m[1]);

  it('runs hourly and carries the alarm in the output, not in the exit code', () => {
    expect(workflow).toMatch(/cron: '41 \* \* \* \*'/);
    expect(workflow).toContain('node scripts/monitor-revenue-signals.mjs "${args[@]}"');
    expect(workflow).toContain("if: steps.monitor.outputs.status == 'alarm'");
    expect(workflow).toContain("if: steps.monitor.outputs.status == 'recovered'");
    expect(workflow).not.toMatch(/steps\.monitor\.outcome/);
  });

  it('never opens or resolves the issue on a replay (dispatch with current_hour)', () => {
    expect(workflow).toMatch(/status == 'alarm' && github\.event\.inputs\.current_hour == ''/);
    expect(workflow).toMatch(/status == 'recovered' && github\.event\.inputs\.current_hour == ''/);
  });

  it('opens and resolves the same fixed title, with the revenue routing label', () => {
    expect(titles.filter((t) => t === ISSUE_TITLE)).toHaveLength(2);
    expect(workflow).toContain('--resolve');
    expect(workflow).toContain('--label revenue');
    expect(workflow).not.toContain('agent:fix');
  });

  it('reports a run that could not measure as a workflow failure, not as a revenue alarm', () => {
    expect(titles).toContain('Workflow Failure: ${{ github.workflow }}');
    expect(workflow).toMatch(/- name: Report failure to GitHub Issues\n\s+if: failure\(\)/);
  });
});

describe('base dei festivi IT+CH', () => {
  function traffic(currentHour: string, current: number, sundays: number, weekdays: number) {
    const hours: Record<string, Counts> = {};
    for (let week = 1; week <= 6; week++) {
      for (const key of windowKeys(currentHour, { from: 4, to: 2 }, week)) {
        hours[key] = { pageViews: weekdays };
      }
    }
    for (const day of ['20301208', '20301215', '20301222', '20301201']) {
      for (const hour of ['10', '11', '12']) hours[day + hour] = { pageViews: sundays };
    }
    for (const key of windowKeys(currentHour, { from: 4, to: 2 })) hours[key] = { pageViews: current };
    return { hours, currentHour };
  }

  it.each(['2030122414', '2030122514'])('confronta %s con le domeniche e rileva lo zero', (currentHour) => {
    for (const [current, status] of [[200, 'ok'], [0, 'alarm']] as const) {
      const result = evaluateRevenueSignals(traffic(currentHour, current, 200, 800));
      expect(result.checks.find(({ signal }) => signal === 'traffic')).toMatchObject({
        status, baselineWeeks: 3, baselineLabel: 'domeniche',
      });
    }
  });

  it('sostituisce Natale e Capodanno nella base del mercoledì', () => {
    const currentHour = '2031010814';
    const input = traffic(currentHour, 800, 200, 800);
    for (const week of [1, 2]) {
      for (const key of windowKeys(currentHour, DEFAULT_CONFIG.eventsWindow, week)) input.hours[key] = {};
    }
    expect(evaluateRevenueSignals(input).checks.find(({ signal }) => signal === 'traffic')).toMatchObject({
      status: 'ok', baselineWeeks: 3, baselineLabel: 'stesso giorno, festivi esclusi: 01-01, 25-12',
    });
    expect(earliestHourNeeded(currentHour).slice(0, 8)).toBe('20301203');
  });
});
