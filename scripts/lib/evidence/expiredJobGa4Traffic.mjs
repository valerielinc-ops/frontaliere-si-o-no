// Dedicated GA4 evidence for expired job pages. Unlike ga4Fetcher.mjs this
// report deliberately has no sessionMedium filter and keeps every page with
// at least one session, so absence can prove zero only with complete coverage.
import { GA4_READONLY_SCOPE, getServiceAccountToken, paginateGa4Report } from '../ga4-service-account.mjs';
import { normalizeExpiredJobPagePath } from '../../../build-plugins/shared/expiredJobEdgePolicy.mjs';

function normalizePropertyId(raw) {
  if (!raw) return null;
  return raw.startsWith('properties/') ? raw : `properties/${raw}`;
}

function safeError(err) {
  const message = String(err?.message || err || 'GA4 fetch failed')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .split(/\r?\n/, 1)[0]
    .slice(0, 180);
  return message || 'GA4 fetch failed';
}

function hasCoverageRestriction(metadata = {}) {
  return Boolean(
    metadata.dataLossFromOtherRow
    || metadata.subjectToThresholding
    || metadata.dataTruncationReasons?.length
    || metadata.schemaRestrictionResponse?.activeMetricRestrictions?.length
    || metadata.samplingMetadatas?.some((sample) => (
      Number(sample.samplesReadCount) < Number(sample.samplingSpaceSize)
    )),
  );
}

const DAY_MS = 86_400_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** GA4 folded the pages past its cardinality limit into one `(other)` row. */
function hasOtherRow(report) {
  return report.metadata?.dataLossFromOtherRow === true
    || report.rows.some((row) => row.dimensionValues?.[0]?.value === '(other)');
}

/** Consecutive windows of at most `days` days covering the inclusive range. */
function splitWindow({ startMs, endMs }, days) {
  const windows = [];
  for (let from = startMs; from <= endMs; from += days * DAY_MS) {
    windows.push({ startMs: from, endMs: Math.min(endMs, from + (days - 1) * DAY_MS) });
  }
  return windows;
}

/**
 * Read one window, or the smaller windows that replace it. A page folded into
 * `(other)` looks exactly like a page with zero sessions, so a report with that
 * row proves nothing. On 2026-12-21 the 90-day report returned all its 103,243
 * rows and still hid 194,299 sessions there. The union of whole windows answers
 * the same question: any session in the range?
 *
 * The steps are 7 days, one day, then one day by `hour`: the extra dimension
 * takes GA4 off its pre-aggregated daily table, which is where the row comes
 * from. 15 days between 2026-09-28 and 2026-10-21 need that last step.
 */
async function fetchWholeWindows(window, fetchReport) {
  const report = await fetchReport(window);
  const days = Math.round((window.endMs - window.startMs) / DAY_MS) + 1;
  if (!hasOtherRow(report)) return [report];
  if (days === 1) return [await fetchReport({ ...window, byHour: true })];
  const reports = [];
  for (const smaller of splitWindow(window, days > 7 ? 7 : 1)) {
    reports.push(...await fetchWholeWindows(smaller, fetchReport));
  }
  return reports;
}

/**
 * Fetch every GA4 pagePath with sessions >= 1 for the supplied 90-day range.
 * Coverage is complete only when, in every window read, pagination reaches
 * rowCount and GA4 reports no `(other)` row, sampling, thresholding,
 * truncation, or row restrictions.
 */
export async function fetchExpiredJobGa4Traffic({
  startDate,
  endDate,
  propertyId,
  fetchImpl = fetch,
  getTokenImpl = () => getServiceAccountToken([GA4_READONLY_SCOPE]),
  now = () => new Date(),
  pageSize = 100_000,
} = {}) {
  const generatedAt = now().toISOString();
  const dateRange = { startDate: String(startDate ?? ''), endDate: String(endDate ?? '') };
  const empty = {
    version: 1,
    generatedAt,
    dateRange,
    pages: {},
    coverage: { complete: false, returnedRows: 0, reportedRows: null },
  };

  try {
    const startDateMs = Date.parse(`${dateRange.startDate}T00:00:00Z`);
    const endDateMs = Date.parse(`${dateRange.endDate}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateRange.startDate)
      || !/^\d{4}-\d{2}-\d{2}$/.test(dateRange.endDate)
      || !Number.isFinite(startDateMs)
      || !Number.isFinite(endDateMs)
      || startDateMs > endDateMs) {
      throw new Error('invalid GA4 date range');
    }
    const property = normalizePropertyId(propertyId || process.env.GA4_PROPERTY_ID);
    if (!property) throw new Error('no GA4_PROPERTY_ID');
    const token = await getTokenImpl();
    if (!token) throw new Error('no service-account token');

    const url = `https://analyticsdata.googleapis.com/v1beta/${property}:runReport`;
    const fetchReport = ({ startMs, endMs, byHour = false }) => paginateGa4Report({
      pageSize,
      body: {
        dateRanges: [{ startDate: isoDay(startMs), endDate: isoDay(endMs) }],
        dimensions: [{ name: 'pagePath' }, ...(byHour ? [{ name: 'hour' }] : [])],
        metrics: [{ name: 'sessions' }],
      },
      fetchPage: async (body) => {
        const response = await fetchImpl(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(`GA4 request failed (${response.status})`);
        return response.json();
      },
    });
    const reports = await fetchWholeWindows({ startMs: startDateMs, endMs: endDateMs }, fetchReport);
    const rows = reports.flatMap((report) => report.rows);

    const pages = Object.create(null);
    let rowsValid = true;
    for (const row of rows) {
      const pagePath = normalizeExpiredJobPagePath(row.dimensionValues?.[0]?.value);
      const rawSessions = row.metricValues?.[0]?.value;
      const sessions = Number(rawSessions);
      if (!pagePath || rawSessions == null || !Number.isSafeInteger(sessions) || sessions < 1) {
        rowsValid = false;
        continue;
      }
      const totalSessions = (pages[pagePath] ?? 0) + sessions;
      if (!Number.isSafeInteger(totalSessions)) {
        rowsValid = false;
        continue;
      }
      pages[pagePath] = totalSessions;
    }

    const reasons = [
      ...(rowsValid ? [] : ['invalid rows']),
      ...(reports.every((report) => report.complete) ? [] : ['pagination short of rowCount']),
      ...(reports.some(hasOtherRow) ? ['(other) row in a one-day hourly report'] : []),
      ...(reports.some((report) => hasCoverageRestriction(report.metadata)) ? ['restricted report'] : []),
    ];
    const complete = reasons.length === 0;
    const rowCounts = reports.map((report) => report.rowCount);
    return {
      ...empty,
      pages,
      coverage: {
        complete,
        returnedRows: rows.length,
        reportedRows: rowCounts.every(Number.isSafeInteger) ? rowCounts.reduce((sum, count) => sum + count, 0) : null,
        pageCount: reports.reduce((sum, report) => sum + report.pages, 0),
        windowCount: reports.length,
      },
      ...(!complete ? { error: `GA4 report coverage is incomplete or restricted: ${reasons.join(', ')}` } : {}),
    };
  } catch (err) {
    return { ...empty, error: safeError(err) };
  }
}
