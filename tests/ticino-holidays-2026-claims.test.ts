/**
 * /tasse-e-pensione/festivita-ticino/ and its translations said that the law
 * pays every holiday, that Ticino alone has the most of them, and quoted
 * surcharges and savings with no source.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SECTION_EDITORIAL } from '@/build-plugins/editorialContent';
import { __renderHolidayPageForTest } from '@/build-plugins/holidaysLandingsPlugin';
import { visibleFaqLimit } from '@/build-plugins/staticPagesPlugin';
import SEO_PAGES from '@/services/seo/seo-pages';
import { getFaqTranslation } from '@/services/seo/faq-translations';

const LOCALES = ['en', 'de', 'fr'] as const;
const PAGE = '/tasse-e-pensione/festivita-ticino';

const italianPage = (() => {
  const source = readFileSync('build-plugins/staticPagesPlugin.ts', 'utf8');
  const start = source.indexOf(`canonicalPath.startsWith('${PAGE}'))`);
  return source.slice(start, source.indexOf('} else if (canonicalPath.startsWith', start + 10));
})();

type Question = { name: string; acceptedAnswer: { text: string } };
const questions = (key: 'holidays' | 'holidaysDe'): Question[] =>
  (SEO_PAGES as unknown as Record<string, { structuredData: Array<{ '@type': string; mainEntity?: Question[] }> }>)[key]
    .structuredData.find((d) => d['@type'] === 'FAQPage')!.mainEntity!;

const everyText = (): Record<string, string> => {
  const texts: Record<string, string> = { 'it page': italianPage };
  for (const locale of LOCALES) {
    texts[`${locale} page`] = SECTION_EDITORIAL[PAGE][locale].join('\n');
    texts[`${locale} faq`] = questions('holidays').map((q) => getFaqTranslation(q.name, locale)?.a ?? '').join('\n');
  }
  texts['it faq'] = questions('holidays').map((q) => q.acceptedAnswer.text).join('\n');
  texts['de-native faq'] = questions('holidaysDe').map((q) => q.acceptedAnswer.text).join('\n');
  return texts;
};

const UNSUPPORTED: Array<[string, RegExp]> = [
  ['CO art. 329 as holiday pay', /art\.? ?329(?![a_])/i],
  ['wrong law numbers', /10\.1\.1\.5|5\.1\.1\.1/],
  ['savings or day arithmetic', /1[.,’' ]?400|25-28|15-17|36 (?:giorni|bezahlte)/],
  ['six weeks over 50', /over 50|über 50|plus de 50 ans/i],
  ['surcharges without a source', /1[.,]25|125 ?%|150 ?%|200 ?%|\bMEM\b/],
  ['richest calendar', /più ricco|richest|reichsten|plus riche/i],
  ['comparison with Italian recovery', /recupero automatico|automatic recovery|automatische Nachholung|rattrapage automatique|unlike Italy|anders als in Italien|a differenza dell/i],
  ['what most contracts say', /maggior parte dei CCL|most Ticino|la plupart des/i],
];

describe('Ticino 2026 holiday pages', () => {
  it('make none of the unsupported claims in any language', () => {
    const offenders: string[] = [];
    for (const [where, text] of Object.entries(everyText())) {
      for (const [claim, pattern] of UNSUPPORTED) {
        const found = text.match(pattern);
        if (found) offenders.push(`${where}: ${claim} («${found[0]}»)`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('translate every question, so no Italian answer survives on a translated page', () => {
    for (const q of [...questions('holidays'), ...questions('holidaysDe')]) {
      for (const locale of LOCALES) expect(getFaqTranslation(q.name, locale)?.a, `${locale} ${q.name}`).toBeTruthy();
    }
  });

  it('send the reader to the 2027 page first', () => {
    expect(italianPage.slice(0, 500)).toContain('/giorni-festivi-ticino/');
    const pages = { en: '/en/public-holidays-ticino/', de: '/de/feiertage-tessin/', fr: '/fr/jours-feries-tessin/' };
    for (const locale of LOCALES) expect(SECTION_EDITORIAL[PAGE][locale][0]).toContain(pages[locale]);
  });
});

describe('Ticino 2027 holiday pages (linked from the 2026 page)', () => {
  const SCHWYZ = { it: 'Svitto', en: 'Schwyz', de: 'Schwyz', fr: 'Schwytz' } as const;
  const FIRST_AUGUST = { it: 'solo il 1° agosto', en: 'only 1 August', de: 'nur der 1. August', fr: 'seul le 1er août' } as const;

  it('tie the holiday count with Schwyz and say only 1 August is paid by law', () => {
    for (const locale of ['it', ...LOCALES] as const) {
      for (const page of ['ticino', 'ch-vs-it'] as const) {
        const { html } = __renderHolidayPageForTest({ locale, page, dateStamp: '2026-12-23' });
        expect(html.toLowerCase(), `${locale} ${page}`).toContain(FIRST_AUGUST[locale].toLowerCase());
        expect(html, `${locale} ${page}`).not.toMatch(/retribuiti secondo il contratto|are paid non-working days|sind bezahlte arbeitsfreie Tage|sont des jours chômés payés/);
        if (page === 'ticino') expect(html, `${locale} ${page}`).toContain(SCHWYZ[locale]);
      }
    }
  });

  it('show every question of the 2026 page in the visible text', () => {
    expect(visibleFaqLimit(`${PAGE}/`)).toBeGreaterThanOrEqual(questions('holidays').length);
    expect(visibleFaqLimit('/de/steuern-und-vorsorge/tessin-feiertage/')).toBeGreaterThanOrEqual(questions('holidaysDe').length);
  });
});
