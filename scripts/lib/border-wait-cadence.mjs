/**
 * How often the border waits are really measured, in one sentence per language.
 *
 * The slots live in `functions/src/lib/trafficCollectionCalendar.js` (eight on
 * weekdays, four at weekends). «Up to», because near the end of the month the
 * provider quota covers fewer crossings per run. Every public text about the
 * cadence uses this constant: `tests/border-wait-cadence.test.ts` counts the
 * calendar slots and fails when the two numbers drift apart.
 *
 * The webcam images have their own refresh rate and are not covered here.
 */
export const WEEKDAY_COLLECTIONS = 8;
export const WEEKEND_COLLECTIONS = 4;

/** @type {Readonly<Record<'it' | 'en' | 'de' | 'fr', string>>} */
export const BORDER_WAIT_CADENCE = Object.freeze({
  it: 'Le attese si misurano fino a otto volte al giorno dal lunedì al venerdì e fino a quattro nel fine settimana.',
  en: 'Waits are measured up to eight times a day from Monday to Friday and up to four times a day at weekends.',
  de: 'Die Wartezeiten werden von Montag bis Freitag bis zu achtmal täglich gemessen, am Wochenende bis zu viermal.',
  fr: 'Les attentes sont mesurées jusqu’à huit fois par jour du lundi au vendredi et jusqu’à quatre fois le week-end.',
});
