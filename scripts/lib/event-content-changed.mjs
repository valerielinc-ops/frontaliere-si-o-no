/**
 * The day what a reader sees of an event last changed: the only true `<lastmod>`
 * an event page has. `crawledAt` is a liveness heartbeat and the event dates say
 * when it happens, not when the page changed. An event already published when
 * this was introduced carries no stamp until it changes: absent, not invented.
 */
const CONTENT_FIELDS = [
  'title', 'titleByLocale', 'description', 'descriptionByLocale', 'startDate', 'endDate',
  'startTime', 'endTime', 'occurrenceDates', 'venue', 'comune', 'canton', 'price',
];

export function stampContentChanges(events, previousEvents, todayIso = new Date().toISOString().slice(0, 10)) {
  const previous = new Map(previousEvents.map((event) => [event.id, event]));
  // With no previous dataset everything would look new.
  if (previous.size === 0) return events;
  return events.map((event) => {
    const before = previous.get(event.id);
    const changed = !before
      || CONTENT_FIELDS.some((field) => JSON.stringify(before[field] ?? null) !== JSON.stringify(event[field] ?? null));
    const contentChangedAt = changed ? todayIso : before.contentChangedAt;
    return contentChangedAt ? { ...event, contentChangedAt } : event;
  });
}
