/**
 * /tasse-e-pensione/festivita-ticino/ and its translations said that the law
 * pays every holiday, that Ticino alone has the most of them, and quoted
 * surcharges and savings with no source.
 */
import { JSDOM } from 'jsdom';
import { emitStaticPages } from './utils/emitStaticPages';
import { describe, expect, it, vi } from 'vitest';
import { SECTION_EDITORIAL, renderTicinoHolidayEditorial } from '@/build-plugins/editorialContent';
import { __renderHolidayPageForTest } from '@/build-plugins/holidaysLandingsPlugin';
import { renderItalianTicinoHolidayEditorial, visibleFaqLimit } from '@/build-plugins/staticPagesPlugin';
import { buildTicinoHolidaysEditorial, TICINO_HOLIDAYS_EDITORIAL_PATHS } from '@/build-plugins/shared/ticinoHolidaysEditorial';
import { holidayFocusYear } from '@/build-plugins/shared/ticinoHolidaysCatalog.mjs';
import { buildTicinoHolidaySeoEntry } from '@/services/seo/ticinoHolidaySeo';
import SEO_PAGES from '@/services/seo/seo-pages';
import { getFaqTranslation } from '@/services/seo/faq-translations';

const LOCALES = ['en', 'de', 'fr'] as const;
const PAGE = '/tasse-e-pensione/festivita-ticino';

const italianPage = renderItalianTicinoHolidayEditorial(holidayFocusYear(new Date())).join('\n');

type Question = { name: string; acceptedAnswer: { text: string } };
const questions = (key: 'holidays' | 'holidaysDe'): Question[] =>
  (SEO_PAGES as unknown as Record<string, { structuredData: Array<{ '@type': string; mainEntity?: Question[] }> }>)[key]
    .structuredData.find((d) => d['@type'] === 'FAQPage')!.mainEntity!;

const everyText = (): Record<string, string> => {
  const texts: Record<string, string> = { 'it page': italianPage };
  for (const locale of LOCALES) {
    texts[`${locale} page`] = renderTicinoHolidayEditorial(locale).join('\n');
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

const MAIN_CALENDAR = {
  it: '/giorni-festivi-ticino/',
  en: '/en/public-holidays-ticino/',
  de: '/de/feiertage-tessin/',
  fr: '/fr/jours-feries-tessin/',
} as const;

const PAY_AND_WORK = {
  it: ['Per legge è pagato il 1° agosto', 'Per gli altri festivi conta il contratto', 'serve il consenso del lavoratore', 'se il lavoro domenicale è temporaneo, spetta un supplemento salariale del 50%'],
  en: ['By law, 1 August is paid', 'For the other holidays it depends on your contract', 'the employee must consent', 'if the Sunday work is temporary, a 50% wage supplement is due'],
  de: ['Von Gesetzes wegen bezahlt ist der 1. August', 'Bei den übrigen Feiertagen gilt der Vertrag', 'Die Arbeitnehmenden müssen einverstanden sein', 'bei vorübergehender Sonntagsarbeit ist ein Lohnzuschlag von 50 % geschuldet'],
  fr: ['De par la loi, le 1er août est payé', "Pour les autres jours fériés, c’est le contrat qui compte", 'le consentement du travailleur est nécessaire', 'si le travail du dimanche est temporaire, un supplément de salaire de 50 % est dû'],
} as const;

describe('Ticino holiday pay pages', () => {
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

  it('links to the main calendar and cites the law for Christmas Eve and New Year’s Eve', () => {
    const openings = LOCALES.map((locale) => renderTicinoHolidayEditorial(locale)[0]);
    expect(italianPage.slice(0, 500)).toContain('/giorni-festivi-ticino/');
    for (const body of [italianPage, ...openings]) {
      expect(body).toContain('24');
      expect(body).toContain('31');
      expect(body).toContain('RL 843.200');
      expect(body).toContain('/legge-piatta/num/568');
    }
  });

  it.each(['2026-12-30', '2027-01-02', '2027-01-05'])('emits the same 2027 dates as the main calendar on %s', async (date) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const now = new Date(`${date}T00:00:00.000Z`);
      vi.setSystemTime(now);
      const focusYear = holidayFocusYear(new Date());
      expect(focusYear).toBe(2027);
      const paths = Object.values(TICINO_HOLIDAYS_EDITORIAL_PATHS);
      const pages = await emitStaticPages(TICINO_HOLIDAYS_EDITORIAL_PATHS.it, paths);
      for (const locale of ['it', ...LOCALES] as const) {
        const seo = buildTicinoHolidaySeoEntry(locale, now);
        expect(seo.structuredData[0]).toMatchObject({ dateModified: now.toISOString() });
        expect(seo.canonicalPath).toBe(TICINO_HOLIDAYS_EDITORIAL_PATHS[locale]);
        const dom = new JSDOM(pages[seo.canonicalPath]);
        const document = dom.window.document;
        const body = document.querySelector('main')!;
        const description = document.querySelector('meta[name="description"]')!.getAttribute('content')!;
        const schemas = Array.from(document.querySelectorAll('script[type="application/ld+json"]'))
          .map((script) => JSON.parse(script.textContent ?? ''));
        const article = schemas.find((node) => node['@type'] === 'Article');
        const itemList = schemas.find((node) => node['@type'] === 'ItemList');
        const faq = schemas.find((node) => node['@type'] === 'FAQPage');
        expect(article?.inLanguage).toBe(locale);
        expect(document.title).toBe(seo.title);
        expect(body.querySelector('h1')?.textContent).toBe(seo.h1);
        expect(description).toBe(seo.description);
        expect(article?.datePublished).toBe('2026-01-01T00:00:00+01:00');
        expect(article?.dateModified).toBe(now.toISOString());
        expect(faq?.mainEntity).toHaveLength(questions('holidays').length);
        const paragraphText = Array.from(body.querySelectorAll('p'), (paragraph) => paragraph.textContent ?? '');
        const calendar = buildTicinoHolidaysEditorial(focusYear, locale);
        expect(paragraphText).toContain(calendar.bridgeSummary);
        expect(paragraphText.some((text) => text.startsWith(calendar.weekendSummary))).toBe(true);
        const articlesText = paragraphText.join(' ').replaceAll("'", '’');
        for (const claim of PAY_AND_WORK[locale]) expect(articlesText, locale).toContain(claim);
        for (const [claim, pattern] of UNSUPPORTED) expect(articlesText, `${locale}: ${claim}`).not.toMatch(pattern);
        const sourceLinks = Array.from(body.querySelectorAll('a[href]'), (link) => link.getAttribute('href') ?? '');
        expect(sourceLinks).toContain(MAIN_CALENDAR[locale]);
        expect(sourceLinks.some((href) => href.endsWith('/legge-piatta/num/568'))).toBe(true);
        expect(sourceLinks.some((href) => href.includes('fedlex.admin.ch') && /#art_(19|20_a)/.test(href))).toBe(true);

        const faqTerms = Array.from(body.querySelectorAll('dt'), (term) => term.textContent);
        for (const question of faq.mainEntity as Question[]) expect(faqTerms).toContain(question.name);
        const content = body.cloneNode(true) as HTMLElement;
        // The visible build date records provenance independently of the calendar year.
        content.querySelector('time[itemprop="dateModified"]')?.remove();
        expect(document.title + description + content.textContent + JSON.stringify([article?.headline, article?.description, itemList, faq])).not.toContain('2026');
        expect(document.title.length).toBeLessThanOrEqual(66);
        expect(description.length).toBeGreaterThanOrEqual(120);
        expect(description.length).toBeLessThanOrEqual(150);
        const dates = Array.from(body.querySelectorAll('table time'), (time) => time.getAttribute('datetime'));
        dom.window.close();
        expect(dates).toHaveLength(15);
        expect(itemList?.itemListElement?.map(({ item }: { item: { startDate: string } }) => item.startDate)).toEqual(dates);
        const { html } = __renderHolidayPageForTest({ locale, page: 'ticino', dateStamp: date });
        const mainTable = html.split('</table>')[0];
        for (const iso of dates) {
          const [year, month, day] = iso!.split('-');
          expect(mainTable).toContain(`${day}.${month}.${year}`);
        }
        expect(calendar.weekend).toEqual(
          expect.arrayContaining([expect.objectContaining({ iso: '2027-05-01', day: 6 })]),
        );
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the 2026 archive and its main calendar link in all locales', () => {
    const archive = SECTION_EDITORIAL['/vita-in-ticino/ponti-2026-ticino'];
    for (const locale of ['it', ...LOCALES] as const) {
      expect(archive[locale][0]).toContain(MAIN_CALENDAR[locale]);
      expect(archive[locale].slice(1).join('')).toContain('2026');
    }
  });
});

describe('Main Ticino holiday calendar and visible holiday-pay FAQ', () => {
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

  it('show every question of the holiday-pay pages in the visible text', () => {
    expect(visibleFaqLimit(`${PAGE}/`)).toBeGreaterThanOrEqual(questions('holidays').length);
    expect(visibleFaqLimit('/de/steuern-und-vorsorge/tessin-feiertage/')).toBeGreaterThanOrEqual(questions('holidaysDe').length);
  });
});
