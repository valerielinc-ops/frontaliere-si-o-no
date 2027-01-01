/**
 * Sports days: one event per sport, hall and day, with its matches in
 * `fixtures` (built by scripts/lib/guidle-sport.mjs, shown by
 * build-plugins/shared/eventFixtures.ts).
 */
export const SPORTS = Object.freeze({
  unihockey: { it: 'Unihockey', en: 'Floorball', de: 'Unihockey', fr: 'Unihockey' },
  basket: { it: 'Basket', en: 'Basketball', de: 'Basketball', fr: 'Basket' },
  'hockey-ghiaccio': { it: 'Hockey su ghiaccio', en: 'Ice hockey', de: 'Eishockey', fr: 'Hockey sur glace' },
  'hockey-pista': { it: 'Hockey su pista', en: 'Rink hockey', de: 'Rollhockey', fr: 'Rink-hockey' },
  'hockey-inline': { it: 'Hockey inline', en: 'Inline hockey', de: 'Inlinehockey', fr: 'Hockey inline' },
  pallanuoto: { it: 'Pallanuoto', en: 'Water polo', de: 'Wasserball', fr: 'Water-polo' },
});

/** French puts a space before the colon. */
export function colonOf(locale) {
  return locale === 'fr' ? ' : ' : ': ';
}

/**
 * «Unihockey: Palestra Livio Vacchini». It never says how many matches there
 * are: the title gives the address of the page, and the list grows while the
 * calendar is being read.
 */
export function sportsDayTitle(sport, venue, locale) {
  return `${SPORTS[sport][locale]}${colonOf(locale)}${venue}`;
}

/**
 * Events for the selections that choose a few out of many: the Facebook posts
 * and the public copy, from which the corpus writes the weekend article. On a
 * Saturday the sports days alone would fill them. They stay on the pages of
 * their town and canton.
 */
export function withoutSportsDays(events) {
  return events.filter((event) => !Array.isArray(event?.fixtures));
}
