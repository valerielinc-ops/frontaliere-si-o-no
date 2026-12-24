import { describe, expect, it } from 'vitest';
import { seoEntryForTariffYear, withYear } from '@/services/seo/tariffYearTitle';

const entry = (canonicalPath: string) => ({
  title: 'Calcolo stipendio netto Svizzera 2026',
  description: 'Frontalieri 2026: calcola il netto',
  keywords: 'aliquote 2026',
  ogTitle: 'Netto 2026',
  ogDescription: 'Stipendio netto 2026',
  canonicalPath,
});

describe('titoli che seguono l’anno della tariffa', () => {
  it('home e calcolatore passano all’anno della tariffa', () => {
    for (const path of ['/', '/calcola-stipendio/']) {
      const dated = seoEntryForTariffYear(entry(path), 2027);
      expect([dated.title, dated.description, dated.ogTitle, dated.ogDescription].join(' ')).not.toContain('2026');
      expect(dated.title).toContain('2027');
      expect(dated.keywords).toBe('aliquote 2026');
    }
  });

  it('nel 2026 nulla cambia e le altre pagine restano come sono', () => {
    expect(seoEntryForTariffYear(entry('/'), 2026)).toEqual(entry('/'));
    expect(seoEntryForTariffYear(entry('/confronta-offerte/'), 2027)).toEqual(entry('/confronta-offerte/'));
    expect(withYear('Accordo 2023, tariffe 2026', 2027)).toBe('Accordo 2023, tariffe 2027');
  });
});
