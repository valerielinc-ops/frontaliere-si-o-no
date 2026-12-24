/**
 * Shared, dependency-free contract for the public traffic-history read model.
 * The browser and the Admin SDK endpoint must use the same names and slugs;
 * keeping them here prevents a client/server query drift.
 */

import { borderWaitSample } from './borderWaitQuality.js';

export const PUBLIC_TRAFFIC_HISTORY_TARGETS = Object.freeze([
  Object.freeze({ name: 'Chiasso - Strada', slug: 'chiasso-strada' }),
  Object.freeze({ name: 'Chiasso - Brogeda', slug: 'chiasso-brogeda' }),
  Object.freeze({ name: 'Gaggiolo', slug: 'gaggiolo' }),
  Object.freeze({ name: 'Ponte Tresa', slug: 'ponte-tresa' }),
  Object.freeze({ name: 'Stabio', slug: 'san-pietro' }),
  Object.freeze({ name: 'Ponte Chiasso', slug: 'chiasso-centro' }),
]);

export const PUBLIC_TRAFFIC_HISTORY_PAGE_SIZE = 500;
export const PUBLIC_TRAFFIC_HISTORY_MIN_SNAPSHOTS = 20;

const ZURICH_SLOT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Zurich', weekday: 'short', hour: '2-digit', hourCycle: 'h23',
});
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Swiss weekday (0 = Sunday) and hour of a snapshot. The collector also stores
 * `dayOfWeek` and `hour`, but in the runner's clock, which is UTC: shown as they
 * are, every reading looked one or two hours earlier than it was.
 */
function zurichSlot(lastUpdate) {
  const date = typeof lastUpdate?.toDate === 'function' ? lastUpdate.toDate() : new Date(lastUpdate ?? NaN);
  if (Number.isNaN(date.getTime())) return null;
  const parts = Object.fromEntries(ZURICH_SLOT.formatToParts(date).map(({ type, value }) => [type, value]));
  return { day: WEEKDAYS.indexOf(parts.weekday), hour: Number(parts.hour) };
}

/**
 * Aggregate the same bounded sample previously read by the browser, by Swiss
 * weekday and hour. Invalid rows are ignored, while a sample below the existing
 * minimum remains absent so the UI says so rather than inventing a trend.
 */
export function aggregateTrafficHistoryDocuments(
  documents,
  minimumSnapshots = PUBLIC_TRAFFIC_HISTORY_MIN_SNAPSHOTS,
  sampleCounts,
) {
  if (!Array.isArray(documents) || documents.length < minimumSnapshots) return null;

  const accumulator = {};
  let valid = 0;
  for (const document of documents) {
    const data = typeof document?.data === 'function' ? document.data() : document;
    const slot = zurichSlot(data?.lastUpdate);
    const minutes = borderWaitSample(data)?.total ?? null;
    if (slot === null || minutes === null) continue;
    const { day, hour } = slot;

    accumulator[day] ||= {};
    accumulator[day][hour] ||= { sum: 0, count: 0 };
    accumulator[day][hour].sum += minutes;
    accumulator[day][hour].count += 1;
    valid += 1;
  }

  if (valid < minimumSnapshots) return null;

  const aggregated = {};
  for (const [day, hours] of Object.entries(accumulator)) {
    aggregated[day] = {};
    if (sampleCounts) sampleCounts[day] = {};
    for (const [hour, value] of Object.entries(hours)) {
      aggregated[day][hour] = Math.round(value.sum / value.count);
      if (sampleCounts) sampleCounts[day][hour] = value.count;
    }
  }
  return Object.keys(aggregated).length > 0 ? aggregated : null;
}
