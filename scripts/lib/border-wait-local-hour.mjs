/**
 * border-wait-local-hour.mjs — the Swiss wall-clock hour of a border-wait
 * history cell.
 *
 * `data/border-wait-history/<YYYY-MM-DD>.json` is one file per UTC day and its
 * 24 cells are indexed by UTC hour: the row is written by
 * functions/src/trafficSchedulerCore.js (`new Date().getHours()`) on the UTC
 * runner of traffic-scheduler.yml, and scripts/snapshot-border-wait-history.mjs
 * falls back to `getUTCHours()`. A «7» in the file is «8:00» on a winter
 * morning and «9:00» on a summer one. Whoever tells a reader an hour, or picks
 * the commuter window, converts it here first, date by date.
 *
 * No imports, so `scripts/compute-border-wait-averages.mjs` runs on plain node
 * and the build plugins can share the same conversion.
 */
export const BORDER_TIME_ZONE = 'Europe/Zurich';

const zurichParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: BORDER_TIME_ZONE,
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short',
});
const WEEKDAY = Object.freeze({ Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 });

/** The build asks for the same 90 days × 24 hours once per crossing and locale. */
const cache = new Map();

/**
 * @param {string} dayIso UTC day of the file («YYYY-MM-DD»)
 * @param {number} utcHour 0..23
 * @returns {{ hour: number, weekday: number, date: string }} weekday 1 = Monday … 7 = Sunday
 */
export function zurichHour(dayIso, utcHour) {
  const key = `${dayIso}T${utcHour}`;
  const known = cache.get(key);
  if (known) return known;
  const [y, m, d] = String(dayIso).split('-').map(Number);
  const parts = Object.fromEntries(zurichParts.formatToParts(new Date(Date.UTC(y, m - 1, d, utcHour))).map((p) => [p.type, p.value]));
  const local = Object.freeze({ hour: Number(parts.hour), weekday: WEEKDAY[parts.weekday], date: `${parts.year}-${parts.month}-${parts.day}` });
  cache.set(key, local);
  return local;
}

/** The Swiss calendar day («YYYY-MM-DD») of an instant. */
export function zurichDate(instant) {
  return zurichHour(instant.toISOString().slice(0, 10), instant.getUTCHours()).date;
}
