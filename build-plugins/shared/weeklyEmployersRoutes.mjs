// weeklyEmployersRoutes.mjs
//
// Runtime-neutral route contract shared by the TypeScript page generator,
// client analytics classifier and Node SEO crawler. Keeping the locale/slug
// mapping here prevents each runtime from accepting a different weekly route.
export const WEEKLY_EMPLOYERS_ROUTE_CONFIG = Object.freeze([
  Object.freeze({
    locale: 'it',
    localePrefix: '',
    section: 'aziende-che-assumono',
    currentSlug: 'settimana-corrente',
    archivePrefix: 'settimana',
  }),
  Object.freeze({
    locale: 'en',
    localePrefix: 'en',
    section: 'companies-hiring',
    currentSlug: 'current-week',
    archivePrefix: 'week',
  }),
  Object.freeze({
    locale: 'de',
    localePrefix: 'de',
    section: 'unternehmen-einstellen',
    currentSlug: 'aktuelle-woche',
    archivePrefix: 'woche',
  }),
  Object.freeze({
    locale: 'fr',
    localePrefix: 'fr',
    section: 'entreprises-recrutent',
    currentSlug: 'semaine-courante',
    archivePrefix: 'semaine',
  }),
]);

export const WEEKLY_EMPLOYERS_CITIES = Object.freeze([
  'ticino',
  'lugano',
  'mendrisio',
  'chiasso',
  'stabio',
  'bellinzona',
  'locarno',
]);

// Only the Italian section had this alternate spelling. The root and current
// city hubs are emitted every build, even without snapshots. Archive weeks and
// employer leaves depend on inventory and must not get an unconditional 301.
export const WEEKLY_EMPLOYERS_LEGACY_SECTION = 'aziende-assumono';
const italianRoute = WEEKLY_EMPLOYERS_ROUTE_CONFIG.find(({ locale }) => locale === 'it');
const permanentSuffixes = ['', ...WEEKLY_EMPLOYERS_CITIES.map(city => `${city}/${italianRoute.currentSlug}/`)];
export const WEEKLY_EMPLOYERS_LEGACY_REDIRECTS = Object.freeze(Object.fromEntries(
  permanentSuffixes.map(suffix => [
    `/${WEEKLY_EMPLOYERS_LEGACY_SECTION}/${suffix}`,
    `/${italianRoute.section}/${suffix}`,
  ]),
));
