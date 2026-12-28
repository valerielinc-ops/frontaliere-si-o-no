import { adsenseReportCoverage } from './adsense-report-coverage.mjs';
import { DEFAULT_CONFIG, shiftDate } from './adsense-hourly.mjs';

// In order: Anchor, In-page, Vignette (distinct from MANUAL_INTERSTITIAL), Rewarded.
const FORMAT_CODES = ['ANCHOR', 'ON_PAGE', 'INTERSTITIAL', 'MANUAL_REWARDED'];
const COLUMNS = ['DATE', 'AD_FORMAT_CODE', 'ESTIMATED_EARNINGS'];
const ZERO_DAYS = 3;

export function closedFormatWindow({ date, hour }) {
  const end = shiftDate(date, hour < DEFAULT_CONFIG.closedDaySettledHour ? -2 : -1);
  return { start: shiftDate(end, 1 - ZERO_DAYS), end };
}

export function formatReportQuery({ start, end }) {
  const params = new URLSearchParams({ dateRange: 'CUSTOM', reportingTimeZone: 'ACCOUNT_TIME_ZONE' });
  for (const [prefix, date] of [['startDate', start], ['endDate', end]]) {
    const [year, month, day] = date.split('-');
    params.set(`${prefix}.year`, year);
    params.set(`${prefix}.month`, month);
    params.set(`${prefix}.day`, day);
  }
  for (const dimension of COLUMNS.slice(0, 2)) params.append('dimensions', dimension);
  params.append('metrics', COLUMNS[2]);
  return params;
}

function reportDate(date) {
  return [date?.year, date?.month, date?.day].map((part) => String(part).padStart(2, '0')).join('-');
}

export function evaluateFormatZeros(report, window) {
  const { start, end } = window;
  const currency = report?.headers?.[2]?.currencyCode;
  const available = adsenseReportCoverage(report).complete
    && !report?.warnings?.length
    && report.headers?.length === COLUMNS.length
    && COLUMNS.every((name, index) => report.headers[index]?.name === name)
    && typeof currency === 'string' && currency.length > 0
    && reportDate(report.startDate) === start && reportDate(report.endDate) === end;
  const dates = Array.from({ length: ZERO_DAYS }, (_, i) => shiftDate(start, i));
  const formats = FORMAT_CODES.map((code) => {
    const days = dates.map((date) => {
      const rows = available ? (report.rows ?? []).filter(({ cells }) => cells?.[0]?.value === date && cells?.[1]?.value === code) : [];
      const value = rows[0]?.cells?.[2]?.value;
      const earnings = rows.length === 1 && rows[0].cells.length === COLUMNS.length
        && typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value))
        ? Number(value) : null;
      return { date, earnings };
    });
    const status = days.some((day) => day.earnings === null) ? 'unknown'
      : days.every((day) => day.earnings === 0) ? 'alarm' : 'ok';
    return { code, days, status };
  });
  const status = formats.some((format) => format.status === 'alarm') ? 'alarm'
    : formats.some((format) => format.status === 'unknown') ? 'unknown' : 'ok';
  return { status, formats, currency: available ? currency : null, window };
}
