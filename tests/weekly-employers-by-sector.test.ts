import { describe, expect, it } from 'vitest';
import {
  buildCityWeeklyStats,
  weeklyEmployersHeadline,
  weeklyPlace,
  type WeeklyCountableJob,
} from '../build-plugins/weeklyEmployersPlugin';
import { employersBySector, renderEmployersBySector } from '../build-plugins/shared/weeklyEmployersBySector';

const vacancy = (company: string, title: string, index = 0) => ({
  slug: `${company}-${title}-${index}`.toLowerCase().replace(/\W+/g, '-'),
  title,
  titleByLocale: { it: title },
  company,
  companyKey: company.toLowerCase().replace(/\W+/g, '-'),
});
const keyOf = (job: { companyKey?: string }) => String(job.companyKey);
const builders = [
  vacancy('Alfa Costruzioni', 'Muratore edilizia'),
  vacancy('Beta Cantieri', 'Capo cantiere', 1),
  vacancy('Beta Cantieri', 'Muratore edilizia', 2),
  vacancy('Gamma Opere', 'Tecnico di cantiere'),
];

describe('headline of the weekly employers page', () => {
  it.each([
    ['it', 'Aziende che assumono in Ticino: 428 datori questa settimana'],
    ['en', 'Companies hiring in Ticino: 428 employers this week'],
    ['de', 'Firmen, die im Tessin einstellen: 428 diese Woche'],
    ['fr', 'Entreprises qui recrutent au Tessin : 428 cette semaine'],
  ] as const)('names the region and every employer (%s)', (locale, expected) => {
    const headline = weeklyEmployersHeadline(locale, weeklyPlace(locale, 'Ticino', true), 428);
    expect(headline).toBe(expected);
    expect(headline.length).toBeLessThanOrEqual(60);
  });

  it('keeps the preposition of a city, the week of an archive and no zero', () => {
    const place = weeklyPlace('it', 'Lugano', false);
    expect(weeklyEmployersHeadline('it', place, 0)).toBe('Aziende che assumono a Lugano');
    expect(weeklyEmployersHeadline('it', place, 12, 'W40 2026')).toBe('Aziende che assumono a Lugano — W40 2026');
  });

  it('drops the week instead of cutting a word when the city is long', () => {
    expect(weeklyEmployersHeadline('it', weeklyPlace('it', 'Bellinzona', false), 53)).toBe('Aziende che assumono a Bellinzona: 53 datori');
  });

  it('counts the employers left out of the ranking', () => {
    const jobs = Array.from({ length: 25 }, (_, index) => ({
      ...vacancy(`Datore ${index}`, 'Impiegato'),
      location: 'Lugano',
      addressLocality: 'Lugano',
      description: 'Lavoro a tempo pieno con contratto e formazione. '.repeat(12),
    })) as WeeklyCountableJob[];
    const stats = buildCityWeeklyStats({
      city: 'ticino', locale: 'it', jobs, activeLocaleJobs: jobs, previousSnapshot: null, historicalSnapshots: [],
    });
    expect(stats.topCompanies).toHaveLength(20);
    expect(stats.employersCount).toBe(25);
  });
});

describe('employers by sector', () => {
  it('ranks by open vacancies and counts each employer once', () => {
    expect(employersBySector(builders, 'it', keyOf)).toEqual([{
      sector: 'edilizia',
      employersCount: 3,
      employers: [
        { employer: 'Beta Cantieri', employerKey: 'beta-cantieri', active: 2 },
        { employer: 'Alfa Costruzioni', employerKey: 'alfa-costruzioni', active: 1 },
        { employer: 'Gamma Opere', employerKey: 'gamma-opere', active: 1 },
      ],
    }]);
  });

  it('lists the newer sectors after the first four', () => {
    const gardeners = ['Verde', 'Prato', 'Siepe'].map((name) => vacancy(`${name} Giardini`, 'Giardiniere paesaggista'));
    const sectors = employersBySector([...gardeners, ...builders], 'it', keyOf).map(({ sector }) => sector);
    expect(sectors).toEqual(['edilizia', 'giardinieri']);
  });

  it('leaves out a sector with two employers', () => {
    expect(employersBySector(builders.slice(0, 3), 'it', keyOf)).toEqual([]);
  });

  it('links each employer and the full list of the sector', () => {
    const render = (sectors: ReturnType<typeof employersBySector>) => renderEmployersBySector(sectors, {
      locale: 'it', headingStyle: '', employerHref: (key) => `/aziende/${key}/`, jobsCountLabel: (n) => `${n} annunci`,
    });
    const html = render(employersBySector(builders, 'it', keyOf));
    expect(html).toContain('3 datori con annunci aperti in questo settore.');
    expect(html).toContain('href="/aziende/beta-cantieri/">Beta Cantieri</a> — 2 annunci');
    expect(html).toMatch(/href="\/cerca-lavoro-ticino\/[a-z-]+\/">Tutti gli annunci: Edilizia/);
    expect(render([])).toBe('');
  });
});
