#!/usr/bin/env node
import { realpathSync } from 'node:fs';
/**
 * monitor-revenue-signals.mjs
 *
 * Hourly ad-revenue alarm (workflow: .github/workflows/revenue-signal-monitor.yml).
 * Reads GA4 hourly counts for Italy + Switzerland and asks
 * scripts/lib/revenue-signals.mjs whether consent decisions, filled ads,
 * revenue per page or human traffic fell below the same hours of the same
 * weekday in the previous three weeks. Missing metric rows remain pending;
 * they are never synthesized as zero.
 *
 * It fills the gap the daily canaries leave (rpm-canary.yml, user-value-canary.yml
 * read settled days). GA4's intraday lag is variable, so incomplete windows wait for their own rows and
 * only a report stale beyond the configured threshold raises a freshness alarm.
 *
 * The alarm travels in the output, never in the exit code: 0 whenever the run
 * measured (alarm or not), 1 only when it could not measure (credentials, API,
 * truncated report), so a broken monitor is a red run and never a revenue issue.
 *
 * Usage:
 *   node scripts/monitor-revenue-signals.mjs                       # evaluate the current hour
 *   node scripts/monitor-revenue-signals.mjs --current-hour=2020010100   # replay a fixture hour
 *   node scripts/monitor-revenue-signals.mjs --out=result.json --body-out=issue.md
 *
 * Env: GOOGLE_APPLICATION_CREDENTIALS or FIREBASE_SERVICE_ACCOUNT_JSON (GA4 read),
 *      RUN_URL (link in the issue body), GITHUB_OUTPUT (status=, alarms=).
 */

import { appendFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { GA4_READONLY_SCOPE, getServiceAccountToken, runGa4Report } from './lib/ga4-service-account.mjs';
import { buildTargetMarketCountryFilter, TARGET_MARKET_COUNTRIES } from './lib/ga4-target-market.mjs';
import { DEFAULT_CONFIG, buildIssueBody, dateHourInZone, formatDateHour, monitorDecision, parseDateHour, shiftDateHour } from './lib/revenue-signals.mjs';
import { trafficBaseline } from './lib/traffic-holidays.mjs';

const AD_EVENTS = ['ad_filled', 'ad_consent_granted', 'ad_consent_denied'];
const CHECKOUT_FAILED_EVENT = 'checkout_failed';
const CHECKOUT_FAILED_REASON_DIMENSION = 'customEvent:reason';
const CHECKOUT_FAILED_SPECIAL_REASONS = new Set(['', '(not set)', '(other)', '(data not available)']);
const ROW_LIMIT = 10_000;

function parseArgs(argv) {
  const value = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const currentHour = value('current-hour');
  // Round-trip through a Date: 2026093214 (no such day) must not reach GA4.
  if (currentHour && !(/^\d{10}$/.test(currentHour) && formatDateHour(parseDateHour(currentHour)) === currentHour)) {
    throw new Error(`--current-hour must be a real hour as YYYYMMDDHH, got ${currentHour}`);
  }
  return { currentHour, out: value('out'), bodyOut: value('body-out') };
}

const isoDate = (key) => `${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}`;

/** Oldest hour any evaluation of this run reads: baseline weeks + recovery look-back + widest window. */
export function earliestHourNeeded(currentHour, config = DEFAULT_CONFIG) {
  const replayBack = config.recoveryRuns - 1 + Math.max(0, ...Object.values(config.persistence ?? {}).map((runs) => runs - 1));
  const first = Math.min(config.eventsWindow.to, config.revenueWindow.to);
  const last = replayBack + Math.max(config.eventsWindow.from, config.revenueWindow.from);
  let earliest = shiftDateHour(currentHour, -last);
  for (let back = first; back <= last; back++) {
    const { keys } = trafficBaseline(shiftDateHour(currentHour, -back), config.baselineWeeks);
    for (const key of keys) if (key < earliest) earliest = key;
  }
  return earliest;
}

/**
 * GA4 hourly counts keyed by dateHour, in the shape revenue-signals.mjs reads.
 * @param {{ token: string, currentHour: string, config?: typeof DEFAULT_CONFIG, fetchImpl?: typeof fetch }} opts
 */
export async function fetchHourlyCounts({ token, currentHour, config = DEFAULT_CONFIG, fetchImpl = fetch }) {
  const dateRanges = [{ startDate: isoDate(earliestHourNeeded(currentHour, config)), endDate: isoDate(currentHour) }];
  const targetMarket = buildTargetMarketCountryFilter();
  const [metrics, events] = await Promise.all([
    runGa4Report({
      token,
      fetchImpl,
      body: {
        dateRanges,
        dimensions: [{ name: 'dateHour' }],
        metrics: [{ name: 'sessions' }, { name: 'screenPageViews' }, { name: 'publisherAdImpressions' }, { name: 'totalAdRevenue' }],
        dimensionFilter: targetMarket,
        limit: ROW_LIMIT,
      },
    }),
    runGa4Report({
      token,
      fetchImpl,
      body: {
        dateRanges,
        dimensions: [{ name: 'dateHour' }, { name: 'eventName' }],
        metrics: [{ name: 'eventCount' }],
        dimensionFilter: { andGroup: { expressions: [targetMarket, { filter: { fieldName: 'eventName', inListFilter: { values: AD_EVENTS } } }] } },
        limit: ROW_LIMIT,
      },
    }),
  ]);
  for (const [name, report] of [['metrics', metrics], ['events', events]]) {
    const rows = report.rows?.length ?? 0;
    if ((report.rowCount ?? rows) > rows) throw new Error(`GA4 ${name} report truncated: ${rows} of ${report.rowCount} rows`);
    // Three weeks of Italy+Switzerland traffic never come back empty: an empty
    // report is a telemetry or query failure, and read as "nothing measured"
    // it would let the monitor stay silent or close the issue.
    if (rows === 0) throw new Error(`GA4 ${name} report returned no rows for ${TARGET_MARKET_COUNTRIES.join('+')} since ${dateRanges[0].startDate}`);
  }
  const hours = {};
  for (const row of metrics.rows || []) {
    const [sessions, pageViews, impressions, revenue] = row.metricValues.map((v) => Number(v.value));
    hours[row.dimensionValues[0].value] = { ...hours[row.dimensionValues[0].value], sessions, pageViews, impressions, revenue };
  }
  for (const row of events.rows || []) {
    const [key, eventName] = row.dimensionValues.map((v) => v.value);
    // The metric report defines which hours are complete. An event-only row
    // must not create an hour whose page views and revenue would be assumed 0.
    if (!Object.prototype.hasOwnProperty.call(hours, key)) continue;
    hours[key] = { ...hours[key], [eventName]: Number(row.metricValues[0].value) };
  }
  return hours;
}

/**
 * Read yesterday's `checkout_failed` breakdown as one count per registered
 * reason. Reason labels stay in the GA4 response only; callers receive counts
 * without the labels, so neither logs nor public issue bodies can reveal them.
 * An empty report is a valid zero-failure day. No other event is a fallback.
 * @param {{ token: string, currentHour: string, fetchImpl?: typeof fetch }} opts
 * @returns {Promise<number[]>}
 */
export async function fetchCheckoutFailureReasonCounts({ token, currentHour, fetchImpl = fetch }) {
  const settledDate = isoDate(shiftDateHour(currentHour, -24));
  const targetMarket = buildTargetMarketCountryFilter();
  const report = await runGa4Report({
    token,
    fetchImpl,
    body: {
      dateRanges: [{ startDate: settledDate, endDate: settledDate }],
      dimensions: [{ name: 'eventName' }, { name: CHECKOUT_FAILED_REASON_DIMENSION }],
      metrics: [{ name: 'eventCount' }],
      dimensionFilter: {
        andGroup: {
          expressions: [
            targetMarket,
            { filter: { fieldName: 'eventName', stringFilter: { value: CHECKOUT_FAILED_EVENT, matchType: 'EXACT' } } },
          ],
        },
      },
      limit: ROW_LIMIT,
    },
  });
  const rows = report.rows || [];
  if ((report.rowCount ?? rows.length) > rows.length) throw new Error(`GA4 checkout-failure report truncated: ${rows.length} of ${report.rowCount} rows`);
  if (report.metadata?.dataLossFromOtherRow || report.metadata?.subjectToThresholding) {
    throw new Error('GA4 checkout-failure report is incomplete');
  }

  const counts = [];
  for (const row of rows) {
    const [eventName, reason] = row.dimensionValues.map((v) => v.value);
    if (eventName !== CHECKOUT_FAILED_EVENT) throw new Error('GA4 checkout-failure report returned an unexpected event');
    if (CHECKOUT_FAILED_SPECIAL_REASONS.has(reason.trim())) continue;
    const count = Number(row.metricValues[0]?.value);
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('GA4 checkout-failure report returned an invalid count');
    counts.push(count);
  }
  return counts;
}

const defaultGetToken = () => getServiceAccountToken([GA4_READONLY_SCOPE], { logInfo: () => {}, logError: () => {} });

/**
 * One monitor run; resolves to the process exit code. `status=` reaches
 * GITHUB_OUTPUT only after a real measurement, so the workflow's issue steps
 * never act on a run that failed.
 */
export async function runMonitor({ argv = [], env = process.env, now = new Date(), fetchImpl = fetch, getToken = defaultGetToken, log = console } = {}) {
  try {
    const { currentHour: replayHour, out, bodyOut } = parseArgs(argv);
    const currentHour = replayHour || dateHourInZone(now);
    const token = await getToken();
    if (!token) throw new Error('no GA4 credentials: set GOOGLE_APPLICATION_CREDENTIALS or FIREBASE_SERVICE_ACCOUNT_JSON');
    const [hours, checkoutFailureReasonReportStatus] = await Promise.all([
      fetchHourlyCounts({ token, currentHour, fetchImpl }),
      // Keep checkout failures dimensioned separately. The counts remain
      // private until a reason-specific alert threshold is ratified. Its
      // failure cannot suppress an otherwise valid hourly decision.
      fetchCheckoutFailureReasonCounts({ token, currentHour, fetchImpl })
        .then(() => 'available', () => 'unavailable'),
    ]);
    const decision = monitorDecision({ hours, currentHour });
    const result = {
      currentHour,
      status: decision.status,
      checkoutFailureReasonReportStatus,
      latestAvailableHour: decision.evaluation.latestAvailableHour,
      alarms: decision.evaluation.alarms.map((a) => a.signal),
      lastAlarmHour: decision.lastAlarmHour ?? null,
      checks: decision.evaluation.checks.map((check) => ({
        signal: check.signal,
        status: check.status,
        baselineLabel: 'baselineLabel' in check ? check.baselineLabel : undefined,
      })),
    };
    const json = JSON.stringify(result, null, 2);
    if (out) writeFileSync(out, `${json}\n`);
    else log.log(json);
    if (bodyOut && decision.status === 'alarm') writeFileSync(bodyOut, `${buildIssueBody({ decision, runUrl: env.RUN_URL || '' })}\n`);
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `status=${result.status}\nalarms=${result.alarms.join(',')}\ncheckout_report_status=${result.checkoutFailureReasonReportStatus}\n`);
    log.error(`[revenue-signals] status=${result.status}; measurements withheld`);
    return 0;
  } catch (error) {
    log.error('::error::[revenue-signals] could not measure; details withheld');
    return 1;
  }
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  runMonitor({ argv: process.argv.slice(2) }).then((code) => process.exit(code));
}
