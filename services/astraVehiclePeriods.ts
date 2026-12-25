/**
 * The ASTRA weekly report (NEUZU_W) and the monthly flow files (NEUZU, GEBR)
 * count from 1 January: a period's total is year-to-date, not the number of
 * that week or month. A single week is the difference between two consecutive
 * reports of the same year.
 */

const WEEK_PERIOD = /^(\d{4})-W(\d{2})$/;

/** Week number of a `YYYY-Www` period, or null for any other shape. */
export function astraWeekNumber(period: string): number | null {
  const match = WEEK_PERIOD.exec(period);
  return match ? Number(match[2]) : null;
}

/**
 * Registrations added since the previous week's report. Null when that report
 * is missing, belongs to another year, or when ASTRA revised the total down.
 */
export function astraWeeklyIncrease<
  Field extends string,
  Point extends { period: string } & Record<Field, number>,
>(history: readonly Point[], period: string, field: Field): number | null {
  const match = WEEK_PERIOD.exec(period);
  if (!match || Number(match[2]) < 2) return null;
  const previousPeriod = `${match[1]}-W${String(Number(match[2]) - 1).padStart(2, "0")}`;
  const current = history.find((point) => point.period === period);
  const previous = history.find((point) => point.period === previousPeriod);
  if (!current || !previous) return null;
  const increase = current[field] - previous[field];
  return Number.isFinite(increase) && increase >= 0 ? increase : null;
}
