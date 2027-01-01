import { easterSunday, HOLIDAY_CATALOGUE } from '../../build-plugins/shared/ticinoHolidaysCatalog.mjs';

const trafficHolidays = HOLIDAY_CATALOGUE.filter(({ italy, ticino }) => italy || ticino);
export const TRAFFIC_BASELINE_WEEKS = Object.freeze([1, 2, 3]);
const MAX_WEEK_OFFSET = 6;

export function isTrafficHoliday(hour) {
  const year = Number(hour.slice(0, 4));
  const monthDay = hour.slice(4, 8);
  const date = `${year}-${monthDay.slice(0, 2)}-${monthDay.slice(2)}`;
  return monthDay === '1224' || monthDay === '1231'
    || date === easterSunday(year).toISOString().slice(0, 10)
    || trafficHolidays.some((holiday) => holiday.date(year) === date);
}

// Mantiene la stessa ora locale anche nel cambio dell’ora legale.
export function trafficBaseline(hour, weeks = TRAFFIC_BASELINE_WEEKS) {
  const date = new Date(Date.UTC(+hour.slice(0, 4), +hour.slice(4, 6) - 1, +hour.slice(6, 8)));
  const previousDay = (days) => {
    const candidate = new Date(date);
    candidate.setUTCDate(candidate.getUTCDate() - days);
    return candidate.toISOString().slice(0, 10).replaceAll('-', '') + hour.slice(8);
  };
  const sundays = isTrafficHoliday(hour);
  const keys = [];
  const excluded = [];
  if (sundays) {
    for (let days = date.getUTCDay() || 7; keys.length < weeks.length; days += 7) {
      const key = previousDay(days);
      if (!isTrafficHoliday(key)) keys.push(key);
    }
  } else {
    const lastWeek = Math.max(...weeks);
    const replacementWeeks = Array.from({ length: Math.max(0, MAX_WEEK_OFFSET - lastWeek) }, (_, i) => lastWeek + i + 1);
    for (const week of [...weeks, ...replacementWeeks]) {
      if (keys.length === weeks.length) break;
      const key = previousDay(week * 7);
      if (isTrafficHoliday(key)) excluded.push(key.slice(0, 8));
      else keys.push(key);
    }
  }
  const skipped = excluded.map((key) => `${key.slice(6)}-${key.slice(4, 6)}`);
  const label = sundays ? 'domeniche' : 'stesso giorno';
  return { keys, label: skipped.length ? `${label}, festivi esclusi: ${skipped.join(', ')}` : label };
}
