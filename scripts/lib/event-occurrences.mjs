/**
 * When an event really happens: the days of a repeated event and the hour it
 * ends. Both come from the source or stay absent, never from a computation.
 *
 * `occurrenceDates` holds the next days (YYYY-MM-DD, Swiss calendar) on which
 * the source says the event takes place. `startDate`, `endDate` and `recurring`
 * keep their meaning: a range alone does not say which of its days are true.
 * `everyDay: true` takes the place of the list when the source gave every single
 * day from `startDate` to `endDate`: one closing day is enough to lose it.
 * `endTime` ("HH:MM") is the closing hour shared by every listed occurrence.
 */

import { isValidEventIsoDate } from './events-date-quality.mjs';

export const MAX_OCCURRENCE_DATES = 10;

const CLOCK_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const LOCAL_DATE_TIME_RE = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/u;
/** Hours a source writes when it does not know when the event ends. */
const UNKNOWN_END = new Set(['00:00', '23:59']);

const zurichFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

/** `{ day, time }` of an instant on the Swiss calendar and clock. */
export function zurichDayTime(instant = new Date()) {
  const parts = Object.fromEntries(zurichFormat.formatToParts(instant).map(({ type, value }) => [type, value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/**
 * `{ day, time }` of a source date: a naive value is already Swiss local time,
 * one with an offset is converted. `time` is absent when the source gives none.
 */
export function sourceDayTime(value) {
  const match = LOCAL_DATE_TIME_RE.exec(String(value ?? '').trim());
  if (!match || !isValidEventIsoDate(match[1])) return null;
  const [, day, time, offset] = match;
  if (!time) return { day };
  if (!CLOCK_RE.test(time)) return null;
  if (!offset) return { day, time };
  const instant = new Date(`${day}T${time}:00${offset}`);
  return Number.isFinite(instant.getTime()) ? zurichDayTime(instant) : null;
}

function nextDay(day) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** True when one occurrence is over within its day, or during the night after it. */
export function isOneDayOccurrence({ start, end } = {}) {
  if (!start?.day) return false;
  if (!end?.day || end.day === start.day) return true;
  return end.day === nextDay(start.day) && Boolean(start.time && end.time) && end.time < start.time;
}

/** The hour an occurrence ends, or undefined when the source does not say it. */
function knownEndTime({ start, end }) {
  if (!start?.time || start.time === '00:00' || !end?.time || UNKNOWN_END.has(end.time)) return undefined;
  return `${end.day}T${end.time}` > `${start.day}T${start.time}` ? end.time : undefined;
}

/** One closing hour, only when every occurrence of the source has that same one. */
export function sharedEndTime(occurrences) {
  const times = new Set((occurrences || []).map(knownEndTime));
  return times.size === 1 ? [...times][0] : undefined;
}

/** Sorted, unique, not before `today`, at most ten; undefined when none is left. */
export function upcomingOccurrenceDates(days, today = zurichDayTime().day) {
  const upcoming = [...new Set(days || [])].filter((day) => isValidEventIsoDate(day) && day >= today).sort();
  return upcoming.length ? upcoming.slice(0, MAX_OCCURRENCE_DATES) : undefined;
}

/**
 * Days of a repeated event from the occurrences the source lists. Undefined when
 * one of them covers several days: which of those the event is open is unknown.
 */
export function occurrenceDatesOf(occurrences, today) {
  const list = occurrences || [];
  if (list.length < 2 || !list.every(isOneDayOccurrence)) return undefined;
  const days = list.map(({ start }) => start.day);
  return new Set(days).size > 1 ? upcomingOccurrenceDates(days, today) : undefined;
}

/** The first days from `first` to `last`, as many as `occurrenceDates` may hold. */
export function firstDaysBetween(first, last) {
  const days = [];
  for (let day = first; day <= last && days.length < MAX_OCCURRENCE_DATES; day = nextDay(day)) days.push(day);
  return days;
}

/**
 * `{ everyDay }` when the occurrences fill each day from `startDate` to
 * `endDate`, otherwise `{ occurrenceDates }`, or nothing when no day is certain.
 */
export function scheduleDaysOf(occurrences, { startDate, endDate } = {}, today) {
  const list = occurrences || [];
  if (startDate < endDate && list.every(isOneDayOccurrence)) {
    const listed = new Set(list.map(({ start }) => start.day).filter((day) => day >= startDate && day <= endDate));
    if (listed.size === (Date.parse(endDate) - Date.parse(startDate)) / 86_400_000 + 1) return { everyDay: true };
  }
  const occurrenceDates = occurrenceDatesOf(list, today);
  return occurrenceDates ? { occurrenceDates } : {};
}

/**
 * The record with a schedule that still holds. A row read weeks ago lists days
 * that are over by now, and an ended event keeps none, so the archive does not
 * grow; an end hour whose start hour was dropped says nothing any more.
 */
export function withCurrentSchedule(event, today = zurichDayTime().day) {
  if (!event || (event.occurrenceDates === undefined && event.endTime === undefined && event.everyDay === undefined)) return event;
  const { occurrenceDates, endTime, everyDay, ...rest } = event;
  const lastDay = event.endDate || event.startDate;
  const daily = everyDay === true && lastDay > event.startDate && lastDay >= today;
  const dates = !daily && Array.isArray(occurrenceDates) && lastDay !== event.startDate
    ? upcomingOccurrenceDates(occurrenceDates.filter((day) => day >= event.startDate && day <= lastDay), today)
    : undefined;
  return {
    ...rest,
    ...(event.startTime && CLOCK_RE.test(endTime) ? { endTime } : {}),
    ...(daily ? { everyDay: true } : {}),
    ...(dates ? { occurrenceDates: dates } : {}),
  };
}

/**
 * The page where the source sells or reserves the tickets. Undefined for the
 * event's own page, for a bare home page and for anything that is not a web link.
 */
export function eventTicketUrl(value, eventPageUrl) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  try {
    const url = new URL(value.trim());
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || value.includes('@')) return undefined;
    if (url.pathname === '/' && !url.search && !url.hash) return undefined;
    const page = eventPageUrl ? new URL(eventPageUrl) : null;
    if (page && page.hostname === url.hostname && page.pathname.replace(/\/$/u, '') === url.pathname.replace(/\/$/u, '')) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

/**
 * Take from the discarded copies of one event the schedule facts its kept record
 * lacks, and only when the copy describes the same days and the same hour.
 */
export function withSharedScheduleFacts(winner, group) {
  const lastDay = (event) => event.endDate || event.startDate;
  const twins = group.filter((event) => event !== winner
    && event.startDate === winner.startDate && lastDay(event) === lastDay(winner));
  // The list and "every day" are two forms of one fact: both come from one record.
  const withDays = [winner, ...twins].find((event) => event.everyDay || event.occurrenceDates) || winner;
  const endTime = winner.endTime
    || (winner.startTime && twins.find((event) => event.endTime && event.startTime === winner.startTime)?.endTime);
  const ticketUrl = winner.ticketUrl || twins.find((event) => event.ticketUrl)?.ticketUrl;
  if (withDays === winner && (endTime || undefined) === winner.endTime && ticketUrl === winner.ticketUrl) return winner;
  return {
    ...winner,
    ...(withDays.everyDay ? { everyDay: true } : {}),
    ...(withDays.occurrenceDates ? { occurrenceDates: withDays.occurrenceDates } : {}),
    ...(endTime ? { endTime } : {}),
    ...(ticketUrl ? { ticketUrl } : {}),
  };
}
