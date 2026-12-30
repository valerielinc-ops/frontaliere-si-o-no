/** Canonical routes for the two official Ticino carnival landings. */

export const CARNIVAL_LOCALES = ['it', 'en', 'de', 'fr'] as const;
export type CarnivalLocale = (typeof CARNIVAL_LOCALES)[number];

export const CARNIVAL_PAGE_IDS = ['rabadan', 'guide'] as const;
export type CarnivalPageId = (typeof CARNIVAL_PAGE_IDS)[number];

const PREFIX: Record<CarnivalLocale, string> = {
  it: '',
  en: '/en',
  de: '/de',
  fr: '/fr',
};

const SLUG: Record<CarnivalPageId, Record<CarnivalLocale, string>> = {
  rabadan: {
    it: 'rabadan-2027',
    en: 'rabadan-2027',
    de: 'rabadan-2027',
    fr: 'rabadan-2027',
  },
  guide: {
    it: 'carnevali-ticino-2027',
    en: 'ticino-carnivals-2027',
    de: 'fasnacht-tessin-2027',
    fr: 'carnavals-tessin-2027',
  },
};

export function buildCarnivalLandingPath(locale: CarnivalLocale, page: CarnivalPageId): string {
  return `${PREFIX[locale]}/${SLUG[page][locale]}/`.replace(/\/+/g, '/');
}

/** Anchor text of the two pages in the list of Ticino festivals. */
export const CARNIVAL_LINK_LABEL: Record<CarnivalPageId, Record<CarnivalLocale, string>> = {
  rabadan: {
    it: 'Rabadan 2027 a Bellinzona',
    en: 'Rabadan 2027 in Bellinzona',
    de: 'Rabadan 2027 in Bellinzona',
    fr: 'Rabadan 2027 à Bellinzone',
  },
  guide: {
    it: 'Carnevali in Ticino 2027',
    en: 'Carnivals in Ticino 2027',
    de: 'Fasnacht im Tessin 2027',
    fr: 'Carnavals au Tessin en 2027',
  },
};

export const CARNIVAL_LANDING_ROUTES: readonly string[] = CARNIVAL_LOCALES.flatMap((locale) =>
  CARNIVAL_PAGE_IDS.map((page) => buildCarnivalLandingPath(locale, page)),
);

export function parseCarnivalLandingPath(
  pathname: string,
): { locale: CarnivalLocale; page: CarnivalPageId } | null {
  const normalized = pathname.endsWith('/') ? pathname : `${pathname}/`;
  for (const locale of CARNIVAL_LOCALES) {
    for (const page of CARNIVAL_PAGE_IDS) {
      if (buildCarnivalLandingPath(locale, page) === normalized) return { locale, page };
    }
  }
  return null;
}

export function isCarnivalLandingPath(pathname: string): boolean {
  return parseCarnivalLandingPath(pathname) !== null;
}
