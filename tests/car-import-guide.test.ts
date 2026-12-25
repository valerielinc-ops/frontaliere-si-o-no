import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// BAZG, vehicles as removal goods: clearance at the first border crossing, Swiss
// plates at the latest after one year; https://www.bazg.admin.ch/de/umzug-fahrzeuge
// Ticino fee regulation 760.510 (as of 1 August 2026): conversion of a foreign
// licence CHF 150, car inspection CHF 80 plus CHF 20-500 for imported vehicles,
// registration document CHF 50, pair of plates CHF 40.
// ACI, deregistration for export: EUR 13.50 + 10.20 + 32.00.
const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const value = (locale: string, key: string) => {
  const line = read(`services/locales/${locale}-guide.ts`).split('\n').find((l) => l.includes(`'carTransfer.${key}':`));
  if (!line) throw new Error(`${locale}: missing carTransfer.${key}`);
  return line;
};

describe('car import guide', () => {
  it.each([
    ['it', 'primo passaggio del confine', 'auto elettriche'],
    ['en', 'first time', 'electric cars'],
    ['de', 'ersten Grenzübertritt', 'Elektroautos'],
    ['fr', 'premier passage', 'voitures électriques'],
  ] as const)('%s: customs at the first crossing and 4% also on electric cars', (locale, crossing, electric) => {
    expect(value(locale, 'overview.step2Time')).toContain(crossing);
    expect(value(locale, 'faq.a3')).toContain(crossing);
    expect(value(locale, 'customs.taxDesc')).toContain(electric);
  });

  it.each(LOCALES)('%s: licence exchange and deregistration cost what the offices charge', (locale) => {
    expect(value(locale, 'costs.row6Amount')).toContain('CHF 150');
    expect(value(locale, 'costs.row7Amount')).toMatch(/55[.,]70/);
    expect(value(locale, 'faq.a4')).toContain('15.30');
  });

  it('shows the Ticino fees in the cost table and plate tiles', () => {
    const component = read('components/guide/CarTransferGuide.tsx');
    expect(component).toContain("'CHF 80 + 20\\u2013500'");
    expect(component).toContain("t('carTransfer.costs.row7Amount')");
    expect(component).not.toMatch(/CHF (30–50|50–80|30\\u201350|50\\u201380|35)\b/);
  });

  it('keeps the structured FAQ on the official fee and names no «cheapest» insurer', () => {
    for (const rel of ['services/seo/seo-pages.ts', 'services/seo/faq-translations.ts']) {
      const source = read(rel);
      expect(source, rel).not.toMatch(/Smile\.direct e Vaudoise|Smile\.direct (and|und|et) Vaudoise/);
      expect(source, rel).toContain('760.510');
    }
  });
});
