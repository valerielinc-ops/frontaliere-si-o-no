/**
 * The ASTRA weekly report (NEUZU_W) and the monthly flow files (NEUZU, GEBR)
 * count from 1 January: a period's total is year-to-date, not the number of
 * that week or month. A single week is the difference between two consecutive
 * reports of the same year; week 1 is its own total.
 */

const WEEK_PERIOD = /^(\d{4})-W(\d{2})$/;

/** Week number of a `YYYY-Www` period, or null for any other shape. */
export function astraWeekNumber(period: string): number | null {
  const match = WEEK_PERIOD.exec(period);
  return match ? Number(match[2]) : null;
}

/**
 * Registrations added in one week. Null when the report of the previous week is
 * missing or holds no count (the worker stores a missing total as 0), when it
 * belongs to another year, or when ASTRA revised the total down.
 */
export function astraWeeklyIncrease<
  Field extends string,
  Point extends { period: string } & Record<Field, number>,
>(history: readonly Point[], period: string, field: Field): number | null {
  const match = WEEK_PERIOD.exec(period);
  if (!match) return null;
  const week = Number(match[2]);
  const current = history.find((point) => point.period === period);
  if (!current || !(current[field] > 0)) return null;
  if (week === 1) return current[field];
  const previousPeriod = `${match[1]}-W${String(week - 1).padStart(2, "0")}`;
  const previous = history.find((point) => point.period === previousPeriod);
  if (!previous || !(previous[field] > 0)) return null;
  const increase = current[field] - previous[field];
  return increase >= 0 ? increase : null;
}

/**
 * Date of an ASTRA `dd.mm.yyyy` value (the NEUZU `Neuzulassungen_bis` column),
 * in UTC. Null for anything else, so that no date is shown rather than a wrong
 * one.
 */
export function astraDate(value: string | null | undefined): Date | null {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value ?? "");
  if (!match) return null;
  const [, day, month, year] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date
    : null;
}
