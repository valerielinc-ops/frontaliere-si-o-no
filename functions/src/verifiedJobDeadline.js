export function expiryTimestamp(value, { calendarDateInclusive = false } = {}) {
  if (value instanceof Date) return value.getTime();
  if (typeof value !== 'string') return Number(value?.toMillis?.());
  const normalized = value.trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.000)?Z)?$/.exec(normalized);
  if (dateOnly && calendarDateInclusive) {
    const [, year, month, day] = dateOnly;
    const startOfDate = Date.UTC(Number(year), Number(month) - 1, Number(day));
    const datePrefix = normalized.slice(0, 10);
    return new Date(startOfDate).toISOString().slice(0, 10) === datePrefix
      ? startOfDate + 86_400_000 - 1
      : Number.NaN;
  }
  return Date.parse(normalized);
}

/** Only employer-supplied deadlines can prove closure or urgency. */
export function verifiedJobDeadline(job) {
  if (job?.validThroughSource !== 'source') return null;
  const deadline = expiryTimestamp(job.validThrough, { calendarDateInclusive: true });
  return Number.isFinite(deadline) && deadline > 0 ? deadline : null;
}
