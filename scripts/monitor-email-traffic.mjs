import { appendFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ANALYTICS_PROCESSING_LAG_DAYS, settledWindow } from './lib/analytics-settled-window.mjs';
import { GA4_REPORT_TIMEZONE } from './lib/ga4-report-timezone.mjs';
import { GA4_READONLY_SCOPE, getServiceAccountToken, runGa4Report } from './lib/ga4-service-account.mjs';

const MIN_DAILY_SESSIONS = 200;
const DAY_MS = 24 * 60 * 60 * 1000;
const dateInPropertyZone = new Intl.DateTimeFormat('sv-SE', {
  timeZone: GA4_REPORT_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function emailTrafficWindow(now) {
  // The day containing the cutoff might have closed less than 48 hours ago.
  // Use the two preceding days on the property's calendar, even across DST.
  const cutoff = new Date(now.getTime() - ANALYTICS_PROCESSING_LAG_DAYS * DAY_MS);
  const cutoffDate = new Date(`${dateInPropertyZone.format(cutoff)}T00:00:00Z`);
  return settledWindow({ days: 2, lagDays: 1, now: cutoffDate });
}

function evaluateEmailTraffic(report, { start, end }) {
  const metadata = report.metadata;
  if (
    metadata?.timeZone !== GA4_REPORT_TIMEZONE ||
    metadata.emptyReason ||
    metadata.dataLossFromOtherRow ||
    metadata.subjectToThresholding ||
    metadata.samplingMetadatas?.length ||
    metadata.dataTruncationReasons?.length ||
    report.rowCount !== 2 ||
    report.rows?.length !== 2
  ) return 'pending';

  const expectedDates = new Set([start, end].map((date) => date.replaceAll('-', '')));
  const sessions = [];
  for (const row of report.rows) {
    const [date, channel] = row.dimensionValues ?? [];
    const value = row.metricValues?.[0]?.value;
    if (
      channel?.value !== 'Email' ||
      !expectedDates.delete(date?.value) ||
      typeof value !== 'string' ||
      !/^\d+$/.test(value) ||
      !Number.isSafeInteger(Number(value))
    ) return 'pending';
    sessions.push(Number(value));
  }

  return sessions.every((count) => count < MIN_DAILY_SESSIONS) ? 'alarm' : 'ok';
}

const readOnlyToken = () => getServiceAccountToken([GA4_READONLY_SCOPE], {
  logInfo: () => {},
  logError: () => {},
});

export async function runEmailTrafficMonitor({
  now = new Date(),
  getToken = readOnlyToken,
  fetchImpl = fetch,
  outputFile = '',
  log = console,
} = {}) {
  let status;
  try {
    const window = emailTrafficWindow(now);
    const token = await getToken();
    const report = await runGa4Report({
      token,
      fetchImpl,
      body: {
        dateRanges: [{ startDate: window.start, endDate: window.end }],
        dimensions: [{ name: 'date' }, { name: 'sessionDefaultChannelGroup' }],
        metrics: [{ name: 'sessions' }],
        dimensionFilter: {
          filter: {
            fieldName: 'sessionDefaultChannelGroup',
            stringFilter: { matchType: 'EXACT', value: 'Email', caseSensitive: true },
          },
        },
        keepEmptyRows: true,
        limit: 2,
      },
    });
    status = evaluateEmailTraffic(report, window);
  } catch {
    // Error bodies can contain property identifiers or private report details.
    status = 'unavailable';
  }

  if (outputFile) appendFileSync(outputFile, `status=${status}\n`);
  log.log(`[email-traffic] status=${status}; measurements withheld`);
  return status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  await runEmailTrafficMonitor({ outputFile: process.env.GITHUB_OUTPUT });
}
