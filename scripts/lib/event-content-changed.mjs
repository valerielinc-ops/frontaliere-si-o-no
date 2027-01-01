/**
 * The day what a reader sees of an event last changed: the only true `<lastmod>`
 * an event page has. `crawledAt` is a liveness heartbeat and the event dates say
 * when it happens, not when the page changed. An event already published when
 * this was introduced carries no stamp until it changes: absent, not invented.
 */
const CONTENT_FIELDS = [
  'title', 'titleByLocale', 'description', 'descriptionByLocale', 'startDate', 'endDate',
  'startTime', 'endTime', 'everyDay', 'venue', 'comune', 'canton', 'price', 'fixtures',
];
/** A repeated event lists at most its next ten days. */
const LISTED_DATES = 10;

/**
 * The days still to come differ from the known ones. A day that has passed, and
 * the later day that takes its place in a full list, are the calendar moving on,
 * not a change of the event: they would renew `<lastmod>` every day.
 */
function occurrenceDatesChanged(before, event, todayIso) {
  const listed = (record) => (Array.isArray(record.occurrenceDates) ? record.occurrenceDates : []);
  const known = listed(before).filter((day) => day >= todayIso);
  let current = listed(event).filter((day) => day >= todayIso);
  if (known.length > 0 && listed(before).length >= LISTED_DATES) current = current.filter((day) => day <= known.at(-1));
  return current.join() !== known.join();
}

export function stampContentChanges(events, previousEvents, todayIso = new Date().toISOString().slice(0, 10)) {
  const previous = new Map(previousEvents.map((event) => [event.id, event]));
  // With no previous dataset everything would look new.
  if (previous.size === 0) return events;
  return events.map((event) => {
    const before = previous.get(event.id);
    const changed = !before
      || CONTENT_FIELDS.some((field) => JSON.stringify(before[field] ?? null) !== JSON.stringify(event[field] ?? null))
      || occurrenceDatesChanged(before, event, todayIso);
    const contentChangedAt = changed ? todayIso : before.contentChangedAt;
    return contentChangedAt ? { ...event, contentChangedAt } : event;
  });
}
