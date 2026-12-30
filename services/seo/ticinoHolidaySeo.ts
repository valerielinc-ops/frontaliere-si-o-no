import {
  TICINO_HOLIDAYS_EDITORIAL_PATHS,
  buildTicinoHolidaysEditorial,
  getTicinoHolidaySeo,
} from '../../build-plugins/shared/ticinoHolidaysEditorial';
import { holidayFocusYear } from '../../build-plugins/shared/ticinoHolidaysCatalog.mjs';
import { buildTicinoHolidayFaq } from './ticinoHolidayFaq';

type Locale = keyof typeof TICINO_HOLIDAYS_EDITORIAL_PATHS;

const KEYWORDS = {
  it: 'festività ticino, giorni festivi ticino, ferie svizzera, festivi pagati, ponti ticino, 24 dicembre, 31 dicembre',
  en: 'Ticino public holidays, paid holidays, public holiday calendar, bridge days, Christmas Eve, New Year’s Eve',
  de: 'Feiertage Tessin, kantonale Feiertage, bezahlte Feiertage, Brückentage, Heiligabend, Silvester',
  fr: 'jours fériés au Tessin, jours fériés payés, ponts, vacances, 24 décembre, 31 décembre',
};

const SPEAKABLE = {
  '@type': 'SpeakableSpecification',
  cssSelector: ['h1', '[data-speakable]', 'article p:first-of-type'],
};

export function buildTicinoHolidaySeoEntry(locale: Locale, now = new Date()) {
  const year = holidayFocusYear(now);
  const meta = getTicinoHolidaySeo(locale, year);
  const canonicalPath = TICINO_HOLIDAYS_EDITORIAL_PATHS[locale];
  const url = `https://frontaliereticino.ch${canonicalPath}`;
  const calendar = buildTicinoHolidaysEditorial(year, locale);
  const keywords = KEYWORDS[locale];
  return {
    ...meta,
    canonicalPath,
    keywords,
    structuredData: [
      {
        '@context': 'https://schema.org',
        '@type': 'Article',
        headline: meta.h1,
        url,
        description: meta.description,
        inLanguage: locale,
        author: { '@id': 'https://frontaliereticino.ch/#organization' },
        datePublished: '2026-01-01T00:00:00+01:00',
        dateModified: now.toISOString(),
        keywords,
        speakable: SPEAKABLE,
      },
      {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        name: meta.title,
        description: meta.description,
        itemListOrder: 'https://schema.org/ItemListOrderAscending',
        numberOfItems: calendar.rows.length,
        itemListElement: calendar.rows.map((row, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          item: {
            '@type': 'Schedule',
            name: row.label,
            startDate: row.iso,
            endDate: row.iso,
            description: `${row.label} (${calendar.dateLabel(row)})`,
            url: `${url}#${index + 1}`,
            repeatFrequency: 'P1Y',
            repeatCount: 1,
            scheduleTimezone: 'Europe/Zurich',
          },
        })),
      },
      {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        inLanguage: locale,
        mainEntity: buildTicinoHolidayFaq(locale, now, year).map(({ q, a }) => ({
          '@type': 'Question',
          name: q,
          acceptedAnswer: { '@type': 'Answer', text: a },
        })),
        speakable: SPEAKABLE,
      },
    ],
  };
}
