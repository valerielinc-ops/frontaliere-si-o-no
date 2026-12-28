/**
 * Ticino school-calendar landings: DECS data integrity, routes, render and
 * the yearly rollover driven by the data (no hand-written page per year).
 */
import { describe, it, expect } from 'vitest';
import {
  FIRST_GENERATED_START_YEAR,
  GENERATED_SCHOOL_YEARS,
  SCHOOL_CALENDARS,
  SCHOOL_CALENDAR_LANDING_ROUTES,
  SCHOOL_LOCALES,
  buildSchoolCalendarPath,
  latestPublishedSchoolYear,
  parseSchoolCalendarLandingPath,
  schoolCalendarFor,
  schoolYearLabel,
  schoolYearStatus,
} from '@/build-plugins/schoolCalendarData';
import { renderSchoolCalendarSource, renderSchoolYearLinks } from '@/build-plugins/schoolCalendarLinks';
import { __renderSchoolCalendarPageForTest } from '@/build-plugins/schoolCalendarLandingsPlugin';
import { MIN_INDEXABLE_WORDS } from '@/build-plugins/constants';
import { parsePath } from '@/services/router';

const weekday = (iso: string): number => new Date(`${iso}T12:00:00Z`).getUTCDay();
const shift = (iso: string, days: number): string =>
  new Date(new Date(`${iso}T12:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);

describe('school calendars — DECS data', () => {
  it('is sorted, contiguous and internally ordered', () => {
    SCHOOL_CALENDARS.forEach((c, i) => {
      if (i > 0) expect(c.startYear).toBe(SCHOOL_CALENDARS[i - 1].startYear + 1);
      const seq = [c.firstDay, c.autumn.from, c.autumn.to, c.christmas.from, c.christmas.to, c.carnival.from, c.carnival.to, c.easter.from, c.easter.to, c.lastDay];
      expect([...seq].sort(), String(c.startYear)).toEqual(seq);
      for (const h of [...c.closedHolidays.map((x) => x.date), ...c.extraDaysOff]) {
        expect(h > c.firstDay && h < c.lastDay, `${c.startYear} ${h}`).toBe(true);
      }
      expect(c.sourcePdf).toMatch(/^https:\/\/www4\.ti\.ch\/fileadmin\/DECS\/calendario_scolastico\/.+\.pdf$/);
    });
  });

  // Weekdays as printed in the official PDFs: a typo in a date would break them.
  it('matches the weekdays printed in the DECS documents', () => {
    const c27 = schoolCalendarFor(2027)!;
    expect(weekday(c27.firstDay)).toBe(1); // lunedì 30 agosto 2027
    expect(weekday(c27.lastDay)).toBe(3); // mercoledì 14 giugno 2028
    expect(c27.extraDaysOff.map(weekday)).toEqual([5, 5]); // venerdì 7 gennaio e 26 maggio 2028
    expect(weekday(c27.closedHolidays.find((h) => h.id === 'ascensione')!.date)).toBe(4);
    const c28 = schoolCalendarFor(2028)!;
    expect(weekday(c28.firstDay)).toBe(3); // mercoledì 30 agosto 2028
    expect(weekday(c28.lastDay)).toBe(5); // venerdì 15 giugno 2029
    const c29 = schoolCalendarFor(2029)!;
    expect(weekday(c29.firstDay)).toBe(1); // lunedì 3 settembre 2029
    expect(weekday(c29.lastDay)).toBe(3); // mercoledì 19 giugno 2030
    const c26 = schoolCalendarFor(2026)!;
    expect(weekday(c26.firstDay)).toBe(1); // lunedì 31 agosto 2026
    expect(c26.lastDay).toBe('2027-06-16');
  });
});

describe('school calendars — routes', () => {
  it('generates one route per locale for every published year from 2027/28', () => {
    expect(GENERATED_SCHOOL_YEARS[0]).toBe(FIRST_GENERATED_START_YEAR);
    expect(GENERATED_SCHOOL_YEARS).not.toContain(2026);
    expect(SCHOOL_CALENDAR_LANDING_ROUTES).toHaveLength(GENERATED_SCHOOL_YEARS.length * SCHOOL_LOCALES.length);
    for (const r of SCHOOL_CALENDAR_LANDING_ROUTES) expect(r.endsWith('/')).toBe(true);
  });

  it('keeps the URL pattern of the 2026/27 page and round-trips', () => {
    expect(buildSchoolCalendarPath('it', 2026)).toBe('/vita-in-ticino/vacanze-scolastiche-ticino-2026/');
    expect(buildSchoolCalendarPath('it', 2027)).toBe('/vita-in-ticino/vacanze-scolastiche-ticino-2027/');
    expect(buildSchoolCalendarPath('en', 2027)).toBe('/en/living-in-ticino/school-holidays-ticino-2027/');
    expect(buildSchoolCalendarPath('de', 2027)).toBe('/de/leben-im-tessin/schulferien-tessin-2027/');
    expect(buildSchoolCalendarPath('fr', 2027)).toBe('/fr/vivre-au-tessin/vacances-scolaires-tessin-2027/');
    expect(parseSchoolCalendarLandingPath('/vita-in-ticino/vacanze-scolastiche-ticino-2027')).toEqual({ locale: 'it', startYear: 2027 });
    // 2026 stays on its hand-written route; an unpublished year has no route.
    expect(parseSchoolCalendarLandingPath('/vita-in-ticino/vacanze-scolastiche-ticino-2026/')).toBeNull();
    expect(parseSchoolCalendarLandingPath(buildSchoolCalendarPath('it', latestPublishedSchoolYear() + 1))).toBeNull();
  });

  it('routes the generated pages to a static overlay in the SPA', () => {
    const parsed = parsePath('/en/living-in-ticino/school-holidays-ticino-2027/');
    expect(parsed.locale).toBe('en');
    expect(parsed.route.staticOverlay).toBe(true);
    expect(parsed.route.activeTab).toBe('vita');
  });
});

describe('school calendars — render', () => {
  const today = new Date().toISOString().slice(0, 10);

  it('renders every generated page above the thin floor, with the searched year in the title', () => {
    for (const startYear of GENERATED_SCHOOL_YEARS) {
      for (const locale of SCHOOL_LOCALES) {
        const r = __renderSchoolCalendarPageForTest({ locale, startYear, dateStamp: today });
        expect(r.wordCount, `${locale}/${startYear}`).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
        expect(r.html).toMatch(new RegExp(`<title>[^<]*${startYear}`));
        expect(r.html).toMatch(new RegExp(`rel="?canonical"? href="?https://frontaliereticino\\.ch${r.urlPath}`));
        expect(r.html).toContain(schoolCalendarFor(startYear)!.sourcePdf);
        expect((r.html.match(/<h1\b/g) ?? []).length).toBe(1);
      }
    }
  });

  it('shows the official calendar-year dates in order before the school-year table in all locales', () => {
    const annualDates = [
      ['2026-12-24', '2027-01-06'],
      ['2027-02-06', '2027-02-14'],
      ['2027-03-26', '2027-04-04'],
      ['2027-05-07'],
      ['2027-06-16'],
      ['2027-06-17', '2027-08-29'],
      ['2027-08-30'],
      ['2027-10-30', '2027-11-07'],
      ['2027-12-24', '2028-01-09'],
    ];
    for (const locale of SCHOOL_LOCALES) {
      const { html } = __renderSchoolCalendarPageForTest({ locale, startYear: 2027, dateStamp: today });
      const calendar = html.match(/<section[^>]*id="?calendar-year"?[^>]*>([\s\S]*?)<\/section>/);
      expect(calendar, locale).not.toBeNull();
      const rows = [...calendar![1].matchAll(/<li>(.*?)<\/li>/g)];
      expect(rows, locale).toHaveLength(annualDates.length);
      const longDate = new Intl.DateTimeFormat(`${locale}-CH`, {
        weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
      });
      for (const [index, dates] of annualDates.entries()) {
        for (const iso of dates) {
          expect(rows[index][1], `${locale}/${iso}`).toContain(longDate.format(new Date(`${iso}T12:00:00Z`)));
        }
      }
      expect(calendar![1]).toContain(schoolCalendarFor(2026)!.sourcePdf);
      expect(calendar![1]).toContain(schoolCalendarFor(2027)!.sourcePdf);
      const structuredData = [...html.matchAll(/<script type="?application\/ld\+json"?>([\s\S]*?)<\/script>/g)]
        .map((script) => JSON.parse(script[1]));
      expect(structuredData.find((entry) => entry['@type'] === 'WebPage')?.isBasedOn)
        .toEqual([schoolCalendarFor(2026)!.sourcePdf, schoolCalendarFor(2027)!.sourcePdf]);
      const tableIndex = html.indexOf('<table', calendar!.index! + calendar![0].length);
      expect(tableIndex).toBeGreaterThan(calendar!.index!);
      expect(html.slice(tableIndex, html.indexOf('</table>', tableIndex))).toContain('2027/28');

      const description = html.match(/<meta name="?description"? content="([^"]+)"/)?.[1] ?? '';
      const compactDate = new Intl.DateTimeFormat(`${locale}-CH`, { day: 'numeric', month: 'short', timeZone: 'UTC' });
      expect(description.length, locale).toBeLessThanOrEqual(155);
      for (const iso of [...annualDates[1], ...annualDates[2]]) {
        expect(description, `${locale}/${iso}`).toContain(compactDate.format(new Date(`${iso}T12:00:00Z`)));
      }
      // The four breaks of the year, no generic filler and no doubled full stop.
      expect(description, locale).toMatch(/: .+, .+, .+, .+\.$/);
      expect(description, locale).not.toMatch(/\.\.$|guide|guides|Ratgeber/i);
    }
  });

  it('compares the 2026/27 Lombardy regional baseline only on the 2027 pages', () => {
    const expected = {
      it: ['Lombardia', '7 settembre 2026', '14 settembre 2026', '8 giugno 2027', '30 giugno 2027', '23 dicembre 2026', '6 gennaio 2027', '25 al 30 marzo 2027', 'prima dell’inizio della Quaresima', 'Gli istituti possono adattare'],
      en: ['Lombardy', '7 September 2026', '14 September 2026', '8 June 2027', '30 June 2027', '23 December 2026', '6 January 2027', '25 to 30 March 2027', 'before Lent begins', 'Schools can adapt'],
      de: ['Lombardei', '7. September 2026', '14. September 2026', '8. Juni 2027', '30. Juni 2027', '23. Dezember 2026', '6. Januar 2027', '25. bis zum 30. März 2027', 'vor Beginn der Fastenzeit', 'Die Schulen können den regionalen Kalender anpassen'],
      fr: ['Lombardie', '7 septembre 2026', '14 septembre 2026', '8 juin 2027', '30 juin 2027', '23 décembre 2026', '6 janvier 2027', '25 au 30 mars 2027', 'qui précèdent le début du carême', 'Les établissements peuvent adapter'],
    };
    for (const locale of SCHOOL_LOCALES) {
      for (const startYear of GENERATED_SCHOOL_YEARS) {
        const { html } = __renderSchoolCalendarPageForTest({ locale, startYear, dateStamp: today });
        const comparison = html.match(/<section[^>]*id="?lombardy-school-calendar"?[^>]*>([\s\S]*?)<\/section>/)?.[1];
        if (startYear !== 2027) {
          expect(comparison).toBeUndefined();
          continue;
        }
        for (const text of expected[locale]) {
          expect(comparison, locale).toContain(text);
        }
        expect(comparison).toContain('https://www.regione.lombardia.it/istruzione-formazione-e-lavoro/formazione-professionale/calendario-scolastico-2026-2027');
      }
    }
  });

  it('labels the year from the build date (relative to the DECS dates)', () => {
    const c = schoolCalendarFor(FIRST_GENERATED_START_YEAR)!;
    const at = (d: string) => __renderSchoolCalendarPageForTest({ locale: 'it', startYear: c.startYear, dateStamp: d }).html;
    expect(at(shift(c.firstDay, -1))).toContain('Anno scolastico in arrivo');
    expect(at(c.firstDay)).toContain('Anno scolastico in corso');
    expect(at(shift(c.lastDay, 1))).toContain('Anno scolastico concluso');
    expect(schoolYearStatus(c, new Date(`${shift(c.lastDay, 1)}T12:00:00Z`))).toBe('past');
  });

  it('says when the next official calendar does not exist yet instead of estimating it', () => {
    const last = latestPublishedSchoolYear();
    const r = __renderSchoolCalendarPageForTest({ locale: 'it', startYear: last, dateStamp: today });
    expect(r.html).toContain(`che il DECS non ha ancora pubblicato`);
    expect(r.html).toContain(`fino all’anno ${schoolYearLabel(last)}`);
    const earlier = __renderSchoolCalendarPageForTest({ locale: 'it', startYear: FIRST_GENERATED_START_YEAR, dateStamp: today });
    expect(earlier.html).not.toContain('che il DECS non ha ancora pubblicato');
  });

  it('emits hreflang only for the locales the build writes', () => {
    const none = __renderSchoolCalendarPageForTest({ locale: 'it', startYear: 2027, dateStamp: today });
    expect(none.html).not.toMatch(/hreflang="?de/);
    const all = __renderSchoolCalendarPageForTest({ locale: 'it', startYear: 2027, dateStamp: today, eligibleLocales: new Set(SCHOOL_LOCALES) });
    expect(all.html).toMatch(/hreflang="?de"? href="?https:\/\/frontaliereticino\.ch\/de\/leben-im-tessin\/schulferien-tessin-2027\//);
  });
});

describe('school calendars — links from the 2026/27 page', () => {
  it('links every other published year, following the data', () => {
    const html = renderSchoolYearLinks('it', 2026);
    for (const y of GENERATED_SCHOOL_YEARS) expect(html).toContain(`href="${buildSchoolCalendarPath('it', y)}"`);
    expect(html).not.toContain('vacanze-scolastiche-ticino-2026/');
    expect(html).toContain('Vacanze scolastiche 2027/28');
  });

  it('cites the official 2026/27 DECS PDF', () => {
    expect(renderSchoolCalendarSource('it', 2026)).toContain('href="https://www4.ti.ch/fileadmin/DECS/calendario_scolastico/Calendario_scolastico_2026_2027.pdf"');
    expect(renderSchoolCalendarSource('de', 2026)).toContain('Schulkalender 2026/27');
  });
});
