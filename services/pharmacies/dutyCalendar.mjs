/**
 * Calendar window of the duty snapshots that follow the solar year.
 *
 * A source collected on 30 December must already cover January: the window
 * always reaches the end of the calendar year AND at least
 * DUTY_CALENDAR_HORIZON_DAYS past the collection, so the rollover never
 * depends on the first collection of the new year arriving in time.
 */
import { PHARMACY_TIME_ZONE } from './time.mjs';

export const DUTY_CALENDAR_HORIZON_DAYS = 42;

const DAY_MS = 86_400_000;
const LOCAL_DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: PHARMACY_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Calendar date (YYYY-MM-DD) in Zurich at the given instant, or null. */
export function zurichDateKey(timestamp) {
  const instant = Date.parse(timestamp);
  if (!Number.isFinite(instant)) return null;
  const parts = Object.fromEntries(LOCAL_DATE.formatToParts(new Date(instant)).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function shiftDateKey(dateKey, days) {
  return new Date(Date.parse(`${dateKey}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Number of calendar days between two date keys, both included. */
export function calendarDaysInclusive(validFrom, validTo) {
  return Math.round((Date.parse(`${validTo}T00:00:00.000Z`) - Date.parse(`${validFrom}T00:00:00.000Z`)) / DAY_MS) + 1;
}

/** Window of a service open every day of the year, as declared at `fetchedAt`. */
export function yearRoundDutyWindow(fetchedAt) {
  const fetchedOn = zurichDateKey(fetchedAt);
  if (!fetchedOn) return null;
  const year = fetchedOn.slice(0, 4);
  const yearEnd = `${year}-12-31`;
  const horizon = shiftDateKey(fetchedOn, DUTY_CALENDAR_HORIZON_DAYS);
  const validFrom = `${year}-01-01`;
  const validTo = horizon > yearEnd ? horizon : yearEnd;
  return { validFrom, validTo, calendarDays: calendarDaysInclusive(validFrom, validTo) };
}
