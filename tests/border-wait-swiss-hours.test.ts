/**
 * The hours of the crossing pages. The history is indexed by UTC hour and the
 * reader lives on Swiss time; and an hour is worth naming only when enough
 * certified readings back it. Without them every text must read well with no
 * hour at all, in the four languages.
 */
import { describe, expect, it } from 'vitest';
import {
  generateBorderWaitArchives,
  generateBorderWaitPages,
  type BorderWaitCurrent,
  type BorderWaitHistoryDay,
} from '../build-plugins/borderWaitPagesPlugin';
import { BORDER_WAIT_LOCALES, buildArchivePath, buildOggiPath, type BorderCrossingSlug } from '../build-plugins/borderWaitData';
import { zurichHour } from '../scripts/lib/border-wait-local-hour.mjs';

// A Wednesday of July: Switzerland is two hours ahead of the files.
const TODAY = new Date('2026-07-22T18:30:00Z');

type MinutesAt = (hour: number, weekday: number, daysAgo: number) => number | null | undefined;

/** Quiet at 11, slow at 8 on working days; Sunday at noon beats them all. */
const commuter: MinutesAt = (hour, weekday) =>
  weekday >= 6 ? (hour === 12 ? 60 : null) : ({ 8: 19, 11: 2, 17: 9 } as Record<number, number>)[hour];

/** One build for every case: each crossing tells a different history, in SWISS hours. */
const CASES: Partial<Record<BorderCrossingSlug, MinutesAt>> = {
  'chiasso-brogeda': (hour, weekday, daysAgo) => (daysAgo <= 30 ? commuter(hour, weekday, daysAgo) : hour === 14 ? 90 : null),
  gaggiolo: (hour, weekday, daysAgo) => (daysAgo < 2 ? commuter(hour, weekday, daysAgo) : null),
  'ponte-tresa': (hour) => (hour === 8 ? 19 : null),
  'oria-gandria': (hour) => (hour === 8 || hour === 11 || hour === 17 ? 1 : null),
};

const history: BorderWaitHistoryDay[] = Array.from({ length: 60 }, (_, daysAgo) => {
  const date = new Date(TODAY.getTime() - daysAgo * 86_400_000).toISOString().slice(0, 10);
  const series = (minutesAt: MinutesAt) => Array.from({ length: 24 }, (_cell, utcHour) => {
    const { hour, weekday } = zurichHour(date, utcHour);
    const avg = minutesAt(hour, weekday, daysAgo) ?? null;
    return avg === null ? null : { min: avg, avg, max: avg, samples: 1, waitQuality: 'live' };
  });
  return { date, perCrossing: Object.fromEntries(Object.entries(CASES).map(([slug, minutesAt]) => [slug, series(minutesAt)])) };
});

const current = {
  updatedAt: TODAY.toISOString(),
  perCrossing: Object.fromEntries(Object.keys(CASES).map((slug) => [slug, {
    waitTimeMinutes: 1, approachMinutes: 0, totalCrossingMinutes: 1, waitQuality: 'live', crossingProvider: 'tomtom',
    approachProvider: 'tomtom', source: 'tomtom', status: 'green', lastUpdate: TODAY.toISOString(),
  }])),
} as BorderWaitCurrent;

const pages = generateBorderWaitPages({ current, history, today: TODAY });
const leaf = (locale: (typeof BORDER_WAIT_LOCALES)[number], slug: BorderCrossingSlug = 'chiasso-brogeda') => pages[buildOggiPath(locale, slug)];

describe('border-wait pages — Swiss hours', () => {
  it('names the quietest and the busiest weekday hour on a Swiss clock', () => {
    expect(leaf('it')).toContain('l’attesa media è stata più bassa alle 11:00 e più alta alle 08:00');
    expect(leaf('en')).toContain('the average wait was lowest at 11:00 and highest at 08:00');
    expect(leaf('de')).toContain('in den von Montag bis Freitag erfassten Stunden um 11:00 Uhr am tiefsten und um 08:00 Uhr am höchsten');
    expect(leaf('fr')).toContain('l’attente moyenne a été la plus basse à 11:00 et la plus élevée à 08:00');
  });

  it('draws both charts at the Swiss hour, with the weekdays in the page language', () => {
    expect(leaf('it')).toContain('<title>19 min @ 08:00</title>');
    expect(leaf('it')).toContain('<title>dom 12:00 — 60 min</title>');
    expect(leaf('en')).toContain('<title>Sun 12:00 — 60 min</title>');
    expect(leaf('fr')).toContain('<title>lun. 08:00 — 19 min</title>');
    expect(leaf('en')).toContain('<title>Mon 03:00 — n/a</title>');
  });

  it('leaves the readings older than the 30 days it declares out of the pattern', () => {
    expect(leaf('it')).not.toContain('90 min');
  });

  it.each([
    ['two days of readings', 'gaggiolo'],
    ['one hour measured', 'ponte-tresa'],
    ['no reading at all', 'san-pietro'],
  ] as const)('names no hour with %s', (_case, slug) => {
    for (const locale of BORDER_WAIT_LOCALES) {
      const html = leaf(locale, slug);
      expect(html).not.toMatch(/più (?:bassa|alta) (?:è stata )?alle|(?:lowest|highest)(?: average wait was)? at|Uhr am (?:tiefsten|höchsten)|(?:basse|élevée) (?:a été relevée )?à/);
      // The placeholder used to be printed as if it were an hour: «è —», «um —».
      expect(html).not.toMatch(/(?:\sè|alle|\sis|\sat|\sum|war|\sà|été) —[.,;\s]/);
    }
  });

  it('says that no hour is slower instead of electing one among equals', () => {
    expect(leaf('it', 'oria-gandria')).toContain('nessuna ora rilevata ha avuto un’attesa media più lunga delle altre');
    expect(leaf('en', 'oria-gandria')).toContain('no recorded hour had an average wait');
    expect(leaf('de', 'oria-gandria')).toContain('keine erfasste Stunde');
    expect(leaf('fr', 'oria-gandria')).toContain('aucune heure relevée');
    expect(leaf('it', 'oria-gandria')).not.toContain('Ora più carica');
  });

  it('prints the monthly archive on the same clock', () => {
    const nextMonth = new Date('2026-08-02T10:00:00Z');
    const html = generateBorderWaitArchives({ history, today: nextMonth })[buildArchivePath('it', 'chiasso-brogeda', '2026-07')];
    expect(html).toMatch(/08:00<\/td>\s*<td[^>]*>19 min/);
    expect(html).toMatch(/06:00<\/td>\s*<td[^>]*>—/);
    expect(html).toContain('60 min alle 12:00');
  });
});
