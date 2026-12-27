/**
 * The municipality pages when the nearest crossing has no reading and no
 * typical wait: the estimate used to add eight minutes nobody measured, and
 * the prose printed «n.d.» as if it were a duration.
 */
import { describe, expect, it, vi } from 'vitest';
import { renderPage } from '../build-plugins/borderMunicipalityPagesPlugin';
import { MUNICIPALITIES } from '../data/municipalities';

vi.mock('@/data/border-wait-averages.json', () => ({
  default: {
    'chiasso-strada': { morningSamples: 3, eveningSamples: 3 },
    'luino-fornasette': { morning: '0 min', morningSamples: 40, evening: '0-1 min', eveningSamples: 40 },
  },
}));

const LOCALES = ['it', 'en', 'de', 'fr'] as const;

function page(name: string, locale: (typeof LOCALES)[number], minutes?: number): string {
  const municipality = MUNICIPALITIES.find((candidate) => candidate.name === name);
  if (!municipality) throw new Error(`${name} is not in the dataset`);
  const reading = {
    waitTimeMinutes: minutes, approachMinutes: 0, totalCrossingMinutes: minutes, waitQuality: 'live',
    crossingProvider: 'tomtom', approachProvider: 'tomtom', source: 'tomtom', lastUpdate: new Date().toISOString(),
  };
  return renderPage({
    municipality,
    locale,
    dateStamp: '2026-07-22',
    distDir: '/nonexistent',
    waitSnapshot: { perCrossing: minutes === undefined ? {} : { 'chiasso-strada': reading, 'luino-fornasette': reading } } as never,
  }).html;
}

const minutesToLugano = (html: string) => Number(/(\d+) minuti verso Lugano/.exec(html)?.[1]);

describe('border municipality pages without a wait', () => {
  it('leaves the wait out of the estimate and says so, in every language', () => {
    const NOT_INCLUDED = {
      it: 'ma senza l’attesa, che ora qui non è misurata',
      en: 'but not the wait, which is not measured here right now',
      de: 'aber ohne die Wartezeit, die hier derzeit nicht gemessen wird',
      fr: 'mais sans l’attente, qui n’est pas mesurée ici en ce moment',
    };
    for (const locale of LOCALES) {
      const html = page('Como', locale);
      expect(html).toContain(NOT_INCLUDED[locale]);
      const homePath = locale === 'it' ? '/' : `/${locale}/`;
      expect(html).toContain(`"position":1,"name":"Home","item":"https://frontaliereticino.ch${homePath}"`);
      // «n.d.» may fill a table cell, never a sentence.
      const paragraphs = html.replace(/<script[\s\S]*?<\/script>/g, '').match(/<p[ >][\s\S]*?<\/p>/g) ?? [];
      expect(paragraphs.filter((text) => /\b(?:circa|pesa|includendo|around|including|rund|etwa|inklusive|environ|avec) (?:n\.d\.|n\/a|k\. A\.)/.test(text))).toEqual([]);
    }
    expect(minutesToLugano(page('Como', 'it', 0))).toBe(minutesToLugano(page('Como', 'it')));
    expect(minutesToLugano(page('Como', 'it', 9))).toBe(minutesToLugano(page('Como', 'it')) + 9);
  });

  it('counts a typical wait of zero minutes as a measure', () => {
    const html = page('Luino', 'it');
    expect(html).toContain('inclusi l’avvicinamento alla dogana e l’attesa');
    expect(html).toContain('Negli ultimi 30 giorni l’attesa tipica è stata 0 min al mattino (6–9) e 0-1 min la sera (16–19).');
    expect(html).toContain('Per questo valico non c’è una misura recente dell’attesa.');
  });
});
