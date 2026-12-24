import { describe, expect, it } from 'vitest';
import LANDING_SEO from '@/services/seo/seo-landing';
import { headlineFollowsTariffYear, seoEntryForTariffYear, withYear } from '@/services/seo/tariffYearTitle';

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

  it('le pagine di stipendio spostano titolo e ogTitle, non le cifre scritte per il 2026', () => {
    const followers = Object.values(LANDING_SEO).filter((meta) => headlineFollowsTariffYear(meta.canonicalPath));
    expect(followers.length).toBeGreaterThanOrEqual(12);
    for (const meta of followers) {
      const dated = seoEntryForTariffYear(meta, 2027);
      expect(`${dated.title} ${dated.ogTitle ?? ''}`).not.toContain('2026');
      expect(dated.description).toBe(meta.description);
      expect(dated.ogDescription).toBe(meta.ogDescription);
      // L'indirizzo è un nome, non un anno: non cambia mai.
      expect(dated.canonicalPath).toBe(meta.canonicalPath);
    }
  });

  it('«Nuovo frontaliere 2026» è il nome del regime e resta', () => {
    const regime = Object.values(LANDING_SEO).filter((meta) => meta.canonicalPath?.includes('nuovo-frontaliere-2026'));
    expect(regime.length).toBe(3);
    for (const meta of regime) expect(seoEntryForTariffYear(meta, 2027)).toEqual(meta);
  });

  it('i confronti 2025-2026 tengono i loro anni', () => {
    for (const meta of Object.values(LANDING_SEO)) {
      if (!meta.canonicalPath?.includes('2025-2026')) continue;
      expect(seoEntryForTariffYear(meta, 2027)).toEqual(meta);
    }
  });
});
