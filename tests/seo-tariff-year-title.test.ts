import { describe, expect, it } from 'vitest';
import LANDING_SEO from '@/services/seo/seo-landing';
import SEO_PAGES from '@/services/seo/seo-pages';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import {
  EVERGREEN_FULL,
  EVERGREEN_HEADLINE,
  headlineFollowsTariffYear,
  headlineYear,
  serpYearForTitle,
  seoEntryForTariffYear,
  tariffYearForPath,
  usesHeadlineYear,
  withHeadlineYear,
  withYear,
} from '@/services/seo/tariffYearTitle';
import { staticPageH1FromSeoData } from '../build-plugins/staticPagesPlugin';
import { emitStaticPages } from './utils/emitStaticPages';

const entry = (canonicalPath: string) => ({
  title: 'Calcolo stipendio netto Svizzera 2026',
  description: 'Frontalieri 2026: calcola il netto',
  keywords: 'aliquote 2026',
  ogTitle: 'Netto 2026',
  ogDescription: 'Stipendio netto 2026',
  h1: 'Simulatore netto 2026',
  canonicalPath,
});

const today = new Date('2026-12-28T12:00:00Z');

describe('titoli 2027 e anno della tariffa', () => {
  it('il titolo evergreen è almeno 2027 e segue il selettore tariffario dopo la decorrenza', () => {
    expect(defaultTicinoCalculatorTaxYear(new Date('2026-12-31T22:59:59Z'))).toBe(2026);
    expect(defaultTicinoCalculatorTaxYear(new Date('2026-12-31T23:00:00Z'))).toBe(2027);
    expect(headlineYear(new Date('2026-12-31T22:59:59Z'))).toBe(2027);
    expect(headlineYear(new Date('2026-12-31T23:00:00Z'))).toBe(2027);
  });

  it('home e calcolatore annunciano 2027 anche prima che la tariffa entri in vigore', () => {
    for (const path of ['/', '/calcola-stipendio/']) {
      const dated = seoEntryForTariffYear(entry(path), 2026, today);
      expect(`${dated.title} ${dated.description} ${dated.ogTitle} ${dated.ogDescription} ${dated.h1}`).not.toContain('2026');
      expect(dated.title).toContain('2027');
      expect(dated.description).toContain('2027');
      expect(dated.keywords).toBe('aliquote 2026');
    }
  });

  it('l’esperimento SERP non aggiunge un secondo anno a un titolo che ne ha già uno', () => {
    expect(serpYearForTitle('Calcolo stipendio netto', '2026')).toBe(2027);
    expect(serpYearForTitle('Calcolo stipendio netto 2026', '2026')).toBeUndefined();
    expect(serpYearForTitle('Confronto 2025 vs 2026', '2027')).toBeUndefined();
  });

  it('ogni percorso evergreen ratificato esiste nei metadati e conserva il suo indirizzo', () => {
    const pages = Object.values(SEO_PAGES);
    for (const path of [...EVERGREEN_FULL, ...EVERGREEN_HEADLINE]) {
      const page = pages.find((meta) => meta.canonicalPath === path);
      expect(page, `manca ${path} in seo-pages.ts`).toBeDefined();
      const dated = seoEntryForTariffYear(page!, 2026, today);
      expect(dated.canonicalPath).toBe(path);
      expect(dated.title).toBe(withHeadlineYear(page!.title, headlineYear(today)));
      expect(dated.title, path).toContain('2027');
      if (page!.ogTitle) {
        expect(dated.ogTitle).toBe(withHeadlineYear(page!.ogTitle, headlineYear(today)));
        expect(dated.ogTitle, path).toContain('2027');
      }
      if (dated.h1) {
        expect(dated.h1).toBe(withHeadlineYear(page!.h1!, headlineYear(today)));
        expect(dated.h1, path).toContain('2027');
      } else {
        const renderedH1 = staticPageH1FromSeoData({
          h1: dated.h1,
          ogT: dated.ogTitle ?? dated.title,
          title: dated.title,
        }, 'it');
        expect(renderedH1, `${path} static H1 fallback`).toContain('2027');
      }
      if (EVERGREEN_FULL.includes(path as (typeof EVERGREEN_FULL)[number])) {
        expect(dated.description, path).not.toContain('2026');
        expect(dated.ogDescription, path).not.toContain('2026');
      } else {
        expect(dated.description).toBe(page!.description);
        expect(dated.ogDescription).toBe(page!.ogDescription);
      }
    }
  });

  it('il comparatore segue title, ogTitle, H1 e copy all’anno della tariffa effettiva', () => {
    const page = Object.values(SEO_PAGES).find(
      (meta) => meta.canonicalPath === '/compara-servizi/confronta-offerte-lavoro/',
    );
    expect(page).toBeDefined();
    expect(usesHeadlineYear(page!.canonicalPath)).toBe(false);
    expect(headlineFollowsTariffYear(page!.canonicalPath)).toBe(true);

    for (const year of [2026, 2027]) {
      const dated = seoEntryForTariffYear(page!, year, today);
      expect(dated.title).toBe(withYear(page!.title, year));
      expect(dated.ogTitle).toBe(withYear(page!.ogTitle!, year));
      expect(dated.h1).toBe(withYear(page!.h1!, year));
      expect(dated.description).toBe(page!.description);
      expect(dated.canonicalPath).toBe(page!.canonicalPath);
    }
  });

  it('emette /vivere-in-ticino/ con title e H1 2027 senza datarvi la descrizione', async () => {
    const route = '/vivere-in-ticino/';
    const outputPath = route.slice(1, -1);
    const html = (await emitStaticPages(route, [outputPath]))[outputPath];

    expect(html).toMatch(/<title>[^<]*2027[^<]*<\/title>/);
    expect(html).toMatch(/<meta property="og:title" content="[^"]*2027[^"]*">/);
    expect(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1]).toContain('2027');
    expect(html).toContain('<link rel="canonical" href="https://frontaliereticino.ch/vivere-in-ticino/">');
    expect(html).not.toMatch(/<meta name="description" content="[^"]*2027[^"]*">/);
  });

  it('emette la guida EN con headline 2027, descrizione 2026 e canonical invariato', async () => {
    const outputPath = 'en/cross-border-guide/unemployment-benefits';
    const html = (await emitStaticPages('/guida-frontaliere/disoccupazione-transfrontaliera/', [outputPath]))[outputPath];

    expect(html).toMatch(/<title>[^<]*Unemployment: Switzerland and Italy 2027[^<]*<\/title>/);
    expect(html).toMatch(/<meta property="og:title" content="[^"]*Unemployment: Switzerland and Italy 2027[^"]*">/);
    expect(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1]).toContain('2027');
    expect(html).toContain('<link rel="canonical" href="https://frontaliereticino.ch/en/cross-border-guide/unemployment-benefits/">');
    const description = html.match(/<meta name="description" content="([^"]*)">/)?.[1] ?? '';
    expect(description).toContain('2026 amounts');
    expect(description).not.toContain('2027');
  });

  it('le pagine con importi calcolati seguono la tariffa disponibile e non aggiornano le descrizioni', () => {
    const salaryPages = Object.values(LANDING_SEO).filter(
      (meta) => headlineFollowsTariffYear(meta.canonicalPath) && !usesHeadlineYear(meta.canonicalPath),
    );
    expect(salaryPages.length).toBeGreaterThanOrEqual(12);
    for (const meta of salaryPages) {
      const dated = seoEntryForTariffYear(meta, 2026, today);
      expect(dated.title).toBe(withYear(meta.title, 2026));
      expect(dated.description).toBe(meta.description);
      expect(dated.ogDescription).toBe(meta.ogDescription);
      expect(dated.canonicalPath).toBe(meta.canonicalPath);

      const nextTariff = seoEntryForTariffYear(meta, 2027, today);
      expect(nextTariff.title).toBe(withYear(meta.title, 2027));
      expect(nextTariff.description).toBe(meta.description);
      expect(nextTariff.ogDescription).toBe(meta.ogDescription);
    }
  });

  it('il confronto fra permessi resta 2026 finché non valgono i premi 2027, un’ora dopo la tariffa', () => {
    const path = '/guida-frontaliere/confronta-permesso-g-vs-b/';
    const page = Object.values(SEO_PAGES).find((meta) => meta.canonicalPath === path)!;
    expect(`${page.title} ${page.description}`).toContain('2026');
    for (const [instant, year] of [['2026-12-31T23:30:00Z', 2026], ['2027-01-01T00:00:00Z', 2027]] as const) {
      const now = new Date(instant);
      expect(defaultTicinoCalculatorTaxYear(now)).toBe(2027);
      const dated = seoEntryForTariffYear(page, 2027, now);
      expect(dated.title).toBe(withYear(page.title, year));
      expect(dated.description).toBe(withYear(page.description, year));
      expect(tariffYearForPath(path, 2027, now)).toBe(year);
      expect(tariffYearForPath('/calcola-stipendio/', 2027, now)).toBe(2027);
    }
  });

  it('le pagine fuori dagli insiemi e i confronti 2025-2026 restano invariati', () => {
    expect(seoEntryForTariffYear(entry('/confronta-offerte/'), 2027, today)).toEqual(entry('/confronta-offerte/'));
    expect(withYear('Accordo 2023, tariffe 2026', 2027)).toBe('Accordo 2023, tariffe 2027');
    for (const meta of Object.values(LANDING_SEO)) {
      if (!meta.canonicalPath?.includes('2025-2026')) continue;
      expect(seoEntryForTariffYear(meta, 2027, today)).toEqual(meta);
    }
  });

  it('«Nuovo frontaliere 2026» è il nome del regime e resta', () => {
    const regime = Object.values(LANDING_SEO).filter((meta) => meta.canonicalPath?.includes('nuovo-frontaliere-2026'));
    expect(regime.length).toBe(3);
    for (const meta of regime) expect(seoEntryForTariffYear(meta, 2027, today)).toEqual(meta);
  });
});
