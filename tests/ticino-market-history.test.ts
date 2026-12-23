/**
 * Ticino job-market reports: where the numbers come from, and what a page says
 * when there are none. Before 23.12.2026 the reports quoted the national daily
 * history as Ticino and printed 0 for every figure that history had lost.
 */
import { describe, expect, it } from 'vitest';

import {
  JOB_MARKET_SNAPSHOT_LOCALES,
  buildHubPath,
  buildMonthlyPath,
  buildWeeklyPath,
  mondayOfIsoWeek,
} from '../build-plugins/jobMarketSnapshotData';
import { generateJobMarketSnapshotPages } from '../build-plugins/jobMarketSnapshotPlugin';
import {
  assertPublishablePeriod,
  buildTicinoMarketHistory,
  changeOver,
  marketMonth,
  marketTrend,
  marketWeek,
  snapshotOfToday,
  withToday,
  type MarketPeriod,
  type SnapshotRow,
  type WeeklySnapshot,
} from '../build-plugins/shared/ticinoMarketHistory';

const ads = (from: number, to: number, row: SnapshotRow = {}): SnapshotRow[] =>
  Array.from({ length: to - from }, (_, i) => ({
    slug: `${row.employerKey ?? 'ad'}-${from + i}`,
    employer: `Datore ${(from + i) % 7}`,
    employerKey: `datore-${(from + i) % 7}`,
    city: 'Lugano',
    role: `Cuoco ${from + i}`,
    ...row,
  }));

const reading = (day: string, jobs: SnapshotRow[]): WeeklySnapshot => ({
  week: day, generatedAt: `${day}T15:00:00.000Z`, jobs,
});

/** The text a reader sees, without markup. */
const visible = (html: string): string => html
  .slice(html.indexOf('<main'), html.indexOf('</main>'))
  .replace(/<svg[\s\S]*?<\/svg>/g, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&#0?39;|&#x27;/g, "'")
  .replace(/\s+/g, ' ');

const metaDescription = (html: string): string =>
  /<meta(?=[^>]*name=["']?description)[^>]*content="([^"]*)"/.exec(html)?.[1] ?? '';

/** Days with a build, so that every week and month in the range has a page. */
function daysBetween(first: string, last: string): Array<{ date: string }> {
  const days: Array<{ date: string }> = [];
  for (let t = Date.parse(first); t <= Date.parse(last); t += 86_400_000) {
    days.push({ date: new Date(t).toISOString().slice(0, 10) });
  }
  return days;
}

describe('buildTicinoMarketHistory', () => {
  it('counts only the ads whose town is in Ticino', () => {
    const [only] = buildTicinoMarketHistory([reading('2026-11-09', [
      ...ads(0, 30),
      ...ads(30, 80, { city: 'Zürich' }),
      // A canton in place of the town is the default of a national crawler.
      ...ads(80, 90, { city: 'Ticino' }),
    ])]);
    expect(only.postings.size).toBe(30);
    expect(only.employers).toBe(7);
  });

  it('takes out of the older readings the employers that later turn out to be elsewhere', () => {
    const national = { employer: 'Agenzia nazionale', employerKey: 'nazionale' };
    const history = buildTicinoMarketHistory([
      reading('2026-08-24', [...ads(0, 40), ...ads(0, 10, national)]),
      reading('2026-08-31', [...ads(0, 40), ...ads(0, 10, national)]),
      reading('2026-09-07', [...ads(0, 40), ...ads(10, 60, { ...national, city: 'Bern' })]),
      reading('2026-09-14', [...ads(0, 40), ...ads(10, 60, { ...national, city: 'Bern' })]),
    ]);
    expect(history.map((r) => r.postings.size)).toEqual([40, 40, 40, 40]);
  });

  it('keeps the same ad when only its slug changes', () => {
    const history = buildTicinoMarketHistory([
      reading('2026-11-09', [...ads(0, 30), { slug: 'vecchio', employer: 'Hotel X', city: 'Locarno', role: 'Barista' }]),
      reading('2026-11-16', [...ads(0, 30), { slug: 'nuovo', employer: 'Hotel X', city: 'Locarno', role: 'Barista' }]),
    ]);
    expect(marketWeek(history, mondayOfIsoWeek(2026, 46))).toMatchObject({ newJobs: 0, closedJobs: 0, active: 31 });
  });

  it('counts the same title in another town as a new ad and a closed one', () => {
    const history = buildTicinoMarketHistory([
      reading('2026-11-09', [...ads(0, 30), { slug: 'lugano', employer: 'Fiduciaria X', city: 'Lugano', role: 'Contabile' }]),
      reading('2026-11-16', [...ads(0, 30), { slug: 'bellinzona', employer: 'Fiduciaria X', city: 'Bellinzona', role: 'Contabile' }]),
    ]);
    expect(marketWeek(history, mondayOfIsoWeek(2026, 46))).toMatchObject({ newJobs: 1, closedJobs: 1, activeStart: 31, active: 31 });
  });

  it('drops a reading that agrees with neither neighbour', () => {
    const history = buildTicinoMarketHistory([
      reading('2026-11-02', ads(0, 100)),
      reading('2026-11-09', ads(0, 100)),
      reading('2026-11-16', ads(0, 5)),
      reading('2026-11-23', ads(0, 98)),
      reading('2026-11-30', ads(0, 98)),
    ]);
    expect(history.map((r) => r.takenOn)).toEqual(['2026-11-02', '2026-11-09', '2026-11-23', '2026-11-30']);
  });

  it('closes the last week with the ads of today only when the snapshot is old enough', () => {
    const today = snapshotOfToday(
      [{ slug: 'a', company: 'X', location: 'Lugano', title: 'Cuoco' }, { slug: 'b', company: 'X', location: 'Lugano', expired: true }],
      '2026-11-16',
    );
    expect(today.jobs).toHaveLength(1);
    expect([...withToday([reading('2026-11-09', ads(0, 3))], today)]).toHaveLength(2);
    expect([...withToday([reading('2026-11-13', ads(0, 3))], today)]).toHaveLength(1);
  });
});

describe('periods', () => {
  const steady = buildTicinoMarketHistory([
    reading('2026-11-02', ads(0, 100)),
    reading('2026-11-09', ads(10, 115)),
    reading('2026-11-16', ads(30, 120)),
    reading('2026-11-23', ads(30, 125)),
    reading('2026-11-30', ads(40, 130)),
  ]);

  it('measures a week as the difference between its two Mondays', () => {
    const week = marketWeek(steady, mondayOfIsoWeek(2026, 45));
    expect(week).toMatchObject({
      status: 'measured', activeStart: 100, newJobs: 15, closedJobs: 10, active: 105, employers: 7,
      from: '2026-11-02', takenOn: '2026-11-09',
    });
  });

  it('counts in a month the ads that came and went between its readings', () => {
    const month = marketMonth(steady, 2026, 11);
    expect(month).toMatchObject({ status: 'measured', activeStart: 100, newJobs: 30, closedJobs: 40, active: 90, readings: 5 });
    expect(() => assertPublishablePeriod(month, 'novembre')).not.toThrow();
  });

  it('gives the level without new and closed ads when one of the two readings is missing', () => {
    const week = marketWeek(steady, mondayOfIsoWeek(2026, 49));
    expect(week).toMatchObject({ status: 'level', reason: 'single-reading', active: 90 });
    expect(week).not.toHaveProperty('newJobs');
  });

  it('has no numbers at all for a period without readings', () => {
    expect(marketMonth(steady, 2026, 3)).toEqual({ status: 'missing' });
  });

  it('does not compare across a change of sources', () => {
    const history = buildTicinoMarketHistory([
      reading('2026-10-19', ads(0, 100)),
      reading('2026-10-26', ads(0, 100)),
      reading('2026-11-02', ads(0, 150)),
      reading('2026-11-09', ads(0, 152)),
    ]);
    expect(marketWeek(history, mondayOfIsoWeek(2026, 44))).toMatchObject({ status: 'level', reason: 'sources-changed' });
    expect(changeOver(history, 14, 2, () => true)).toBeNull();
    expect(changeOver(history, 7, 2, () => true)).toBe(2);
    expect(marketTrend(history, (d) => d.toISOString().slice(5, 10)).breaks).toEqual(['2026-11-02']);
  });

  it('caps the trend at its last 12 readings', () => {
    const days = Array.from({ length: 15 }, (_, i) => new Date(Date.UTC(2026, 3, 27 + i * 7)).toISOString().slice(0, 10));
    const { series } = marketTrend(
      buildTicinoMarketHistory(days.map((day, i) => reading(day, ads(0, 100 + i)))),
      (d) => d.toISOString().slice(0, 10),
    );
    expect(series.map((point) => point.periodLabel)).toEqual(days.slice(-12));
    expect(series.map((point) => point.value)).toEqual(Array.from({ length: 12 }, (_, i) => 103 + i));
  });

  it('names the employer that alone moves the balance', () => {
    const big = { employer: 'Ospedale', employerKey: 'ospedale' };
    const history = buildTicinoMarketHistory([
      reading('2026-11-09', [...ads(0, 300), ...ads(0, 80, big)]),
      reading('2026-11-16', [...ads(0, 300), ...ads(0, 10, big)]),
    ]);
    expect(marketWeek(history, mondayOfIsoWeek(2026, 46)))
      .toMatchObject({ concentratedIn: { employer: 'Ospedale', net: -70 } });
  });
});

describe('assertPublishablePeriod', () => {
  const good = {
    status: 'measured', from: '2026-11-02', takenOn: '2026-11-30', readings: 5, activeStart: 1315,
    newJobs: 881, closedJobs: 799, active: 1397, employers: 323, postings: [], concentratedIn: null,
  } as const satisfies MarketPeriod;

  it('accepts a report whose numbers add up, and one that says the figure is missing', () => {
    expect(() => assertPublishablePeriod(good, 'novembre')).not.toThrow();
    expect(() => assertPublishablePeriod({ status: 'missing' }, 'marzo')).not.toThrow();
  });

  it.each([
    ['0 employers', { employers: 0 }],
    ['0 active ads', { active: 0, employers: 0 }],
    ['more employers than ads', { employers: 2022, active: 1397 }],
    ['the national count of November 2026', { newJobs: 32248, closedJobs: 29877 }],
    ['the start after the end', { from: '2026-12-01' }],
  ])('stops a report with %s', (_label, wrong) => {
    expect(() => assertPublishablePeriod({ ...good, ...wrong }, 'novembre')).toThrow(/job-market-snapshot/);
  });
});

describe('report pages', () => {
  const market = buildTicinoMarketHistory([
    reading('2026-04-27', ads(0, 100)),
    reading('2026-05-06', ads(10, 115)),
    reading('2026-05-11', ads(30, 120)),
    reading('2026-05-18', ads(30, 125)),
    reading('2026-05-25', ads(40, 130)),
    reading('2026-06-01', ads(45, 140)),
  ]);
  const out = generateJobMarketSnapshotPages({
    history: { version: 1, generatedAt: '', entries: daysBetween('2026-03-02', '2026-06-01') } as never,
    market,
    jobs: [],
    today: new Date('2026-06-02T06:00:00.000Z'),
  });
  const MISSING: Record<string, RegExp> = {
    it: /Per marzo 2026 non abbiamo rilevazioni/,
    en: /For March 2026 we have no count/,
    de: /Für März 2026 haben wir keine Zählung/,
    fr: /Pour mars 2026, nous n'avons aucun relevé/,
  };
  const WINDOW: Record<string, [string, string]> = {
    it: ['27/04/2026', '01/06/2026'],
    en: ['2026-04-27', '2026-06-01'],
    de: ['27.04.2026', '01.06.2026'],
    fr: ['27/04/2026', '01/06/2026'],
  };
  const ZERO = /(^|[^\d'.,])0 (annunci|aziende|offerte|new|closed|employers|job|ads|neue|geschlossene|Arbeitgeber|Inserate|nouvelles|offres|employeurs|fermées)/i;

  it.each(JOB_MARKET_SNAPSHOT_LOCALES)('%s: a month without readings says so, stays online and never shows a zero', (locale) => {
    const html = out.pages[buildMonthlyPath(locale, 2026, 3)];
    const text = visible(html);
    expect(text).toMatch(MISSING[locale]);
    expect(metaDescription(html).replace(/&#0?39;|&#x27;/g, "'")).toMatch(MISSING[locale]);
    expect(`${text} ${metaDescription(html)}`).not.toMatch(ZERO);
    expect(html).toContain('max-image-preview:large');
    expect(html).not.toMatch(/noindex/);
    // No data, no Dataset.
    expect(html).not.toMatch(/"@type":"Dataset"/);
  });

  it.each(JOB_MARKET_SNAPSHOT_LOCALES)('%s: a measured month quotes the readings, not the national history', (locale) => {
    const html = out.pages[buildMonthlyPath(locale, 2026, 5)];
    const text = visible(html);
    // 100 at the start, 40 appeared, 45 gone, 95 at the end.
    for (const n of ['40', '45', '95']) expect(text, `${locale} ${n}`).toContain(n);
    expect(html).toMatch(/"temporalCoverage":"2026-04-27\/2026-06-01"/);
    // «May» is counted from 27 April to 1 June, and the page says so.
    const [opened, closed] = WINDOW[locale];
    expect(text.split(opened).length, `${locale} ${opened}`).toBeGreaterThan(2);
    expect(text.split(closed).length, `${locale} ${closed}`).toBeGreaterThan(2);
    expect(html).not.toContain('jobs-stats.json');
  });

  it('keeps every description inside the budget, so none is cut or padded', () => {
    for (const locale of JOB_MARKET_SNAPSHOT_LOCALES) {
      for (const path of [
        ...[3, 4, 5].map((month) => buildMonthlyPath(locale, 2026, month)),
        ...[11, 18, 19, 22].map((week) => buildWeeklyPath(locale, 2026, week)),
      ]) {
        const text = metaDescription(out.pages[path]).replace(/&#0?39;|&#x27;/g, "'");
        expect(text.length, `${path}: ${text}`).toBeGreaterThanOrEqual(100);
        expect(text, path).toMatch(/[.]$/);
        expect(text, path).not.toContain('…');
      }
    }
  });

  it('without any reading the weekly pages are still emitted and the hub has no numbers', () => {
    const bare = generateJobMarketSnapshotPages({
      history: { version: 1, generatedAt: '', entries: daysBetween('2026-03-02', '2026-06-01') } as never,
      jobs: [],
      today: new Date('2026-06-02T06:00:00.000Z'),
    });
    expect(Object.keys(bare.pages).sort()).toEqual(Object.keys(out.pages).sort());
    for (const locale of JOB_MARKET_SNAPSHOT_LOCALES) {
      expect(visible(bare.pages[buildHubPath(locale)])).not.toMatch(ZERO);
      expect(visible(bare.pages[buildWeeklyPath(locale, 2026, 20)])).not.toMatch(ZERO);
    }
  });
});
