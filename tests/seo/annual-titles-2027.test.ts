import { describe, expect, it } from 'vitest';

import { SECTION_EDITORIAL } from '../../build-plugins/editorialContent';
import { FRONTALIERE_PILLAR_COPY } from '../../build-plugins/frontalierePillarCopy';
import { TITLE_MAX_CHARS } from '../../build-plugins/shared/titleSuffix';
import { resolveGuideLocaleSeoByPath } from '../../build-plugins/shared/guideLocaleSeo';
import de from '../../services/locales/de-core';
import en from '../../services/locales/en-core';
import fr from '../../services/locales/fr-core';
import pages from '../../services/seo/seo-pages';
import { getFaqTranslation } from '../../services/seo/faq-translations';
import { TI_WITHHOLDING_TARIFF_YEAR } from '../../services/ticinoTariffYear';

const byPath = (path: string) => {
  const entry = Object.values(pages).find((page) => page.canonicalPath === path);
  expect(entry, path).toBeDefined();
  return entry!;
};

/** Domande e risposte FAQ di un nodo JSON-LD, a qualsiasi profondità. */
const faqs = (node: unknown): { q: string; a: string }[] => {
  if (!node || typeof node !== 'object') return [];
  const item = node as { '@type'?: string; name?: string; acceptedAnswer?: { text: string } };
  if (item['@type'] === 'Question') return [{ q: item.name!, a: item.acceptedAnswer!.text }];
  return Object.values(node).flatMap(faqs);
};

describe('titoli annuali 2027 (#22629, R1)', () => {
  it.each([
    '/guida-frontaliere/',
    '/guida-frontaliere/permessi-di-lavoro/',
    '/guida-frontaliere/mappa-confine/',
    '/articoli-frontaliere/',
    '/vivere-in-ticino/comuni-di-frontiera/',
    '/traffico-dogane/',
    '/vita-in-ticino/outlet-svizzera-fox-town-mendrisio/',
  ])('%s: titolo, H1, description, OG e FAQ non dicono più 2026', (path) => {
    const { title, h1, description, ogTitle, ogDescription, structuredData } = byPath(path);
    expect(title).toContain('2027');
    expect(title.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
    for (const text of [title, h1, description, ogTitle, ogDescription]) expect(text ?? '').not.toContain('2026');
    for (const { q, a } of faqs(structuredData)) {
      expect(`${q} ${a}`).not.toContain('2026');
      for (const locale of ['en', 'de', 'fr'] as const) {
        const translated = getFaqTranslation(q, locale);
        expect(translated, `${locale}: ${q}`).toBeTruthy();
        expect(`${translated!.q} ${translated!.a}`, locale).not.toContain('2026');
      }
    }
  });

  it('il pilastro dice 2027 nelle quattro lingue e porta alle aliquote 2027', () => {
    for (const copy of Object.values(FRONTALIERE_PILLAR_COPY)) {
      expect(copy.title).toContain('2027');
      expect(JSON.stringify(copy)).not.toContain('2026');
    }
    expect(JSON.stringify(FRONTALIERE_PILLAR_COPY.it)).toContain('/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2027/');
  });

  it.each(['en', 'de', 'fr'] as const)('%s: la guida dice 2027', (locale) => {
    expect(resolveGuideLocaleSeoByPath('/guida-frontaliere/', locale)?.description).toContain('2027');
  });

  it("il calcolatore nomina l'anno della tariffa delle pagine generate e dice quando passa al 2027", () => {
    const calculator = byPath('/calcola-stipendio/');
    expect(byPath('/').title).toContain(String(TI_WITHHOLDING_TARIFF_YEAR));
    expect(calculator.title).toBe(`Calcolo stipendio netto Svizzera ${TI_WITHHOLDING_TARIFF_YEAR}`);
    const question = 'Il calcolatore è aggiornato al 2026?';
    expect(faqs(calculator.structuredData).find(({ q }) => q === question)!.a).toMatch(/dal 1° gennaio 2027 passa da solo a quella 2027/);
    expect(getFaqTranslation(question, 'en')!.a).toMatch(/from 1 January 2027 it switches to the 2027 tariff/);
    expect(getFaqTranslation(question, 'de')!.a).toMatch(/ab dem 1\. Januar 2027 wechselt er von selbst zum Tarif 2027/);
    expect(getFaqTranslation(question, 'fr')!.a).toMatch(/dès le 1er janvier 2027, il passe de lui-même à celui de 2027/);
  });

  it("l'elenco lavoro non ha un anno scritto a mano", () => {
    const jobs = byPath('/cerca-lavoro-ticino/');
    expect(`${jobs.title} ${jobs.ogTitle}`).not.toMatch(/20\d\d/);
    for (const core of [en, de, fr] as Record<string, string>[]) {
      expect(core['jobBoard.seoTitle']).toContain('{year}');
      expect(core['jobBoard.seoTitle']).not.toMatch(/20\d\d/);
    }
  });

  it('Fox Town elenca i cinque giorni di chiusura ufficiali del 2027 in ogni lingua', () => {
    const editorial = SECTION_EDITORIAL['/vita-in-ticino/outlet-svizzera-fox-town-mendrisio'];
    const easter = { it: '28 marzo', en: '28 March', de: '28. März', fr: '28 mars' };
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const body = editorial[locale]!.join(' ');
      expect(body).toContain(easter[locale]);
      expect(body).not.toContain('2026');
    }
    const question = 'Quali sono gli orari di Fox Town Mendrisio nel 2027?';
    expect(JSON.stringify(byPath('/vita-in-ticino/outlet-svizzera-fox-town-mendrisio/').structuredData)).toContain(question);
    for (const locale of ['en', 'de', 'fr'] as const) {
      expect(getFaqTranslation(question, locale)!.a).toContain(easter[locale]);
    }
  });
});
