import { describe, expect, it } from 'vitest';

import { jsToJson } from '../build-plugins/shared/jsToJson';
import { NASPI_2026 } from '../services/calculationService';
import de from '../services/locales/de-guide';
import en from '../services/locales/en-guide';
import fr from '../services/locales/fr-guide';
import it_ from '../services/locales/it-guide';
import { NASPI_AMOUNTS_BY_YEAR, naspiAmountsText } from '../services/naspiParameters';
import { getFaqTranslation } from '../services/seo/faq-translations';
import SEO_PAGES_METADATA from '../services/seo/seo-pages';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const QUESTIONS = ['Quanto prende di NASpI un frontaliere?', 'Disoccupazione Svizzera per frontalieri: importi e durata 2026?'];
const GUIDES: Record<(typeof LOCALES)[number], Record<string, string>> = { it: it_, en, de, fr };

type Question = { name?: string; acceptedAnswer?: { text: string } };
const italianAnswer = (name: string): string => {
  const nodes = Object.values(SEO_PAGES_METADATA).flatMap((page) => [page.structuredData ?? []].flat() as { mainEntity?: Question[] }[]);
  return nodes.flatMap(({ mainEntity }) => (Array.isArray(mainEntity) ? mainEntity : [])).find((q) => q.name === name)!.acceptedAnswer!.text;
};

describe('importi NASpI 2026', () => {
  it('sono quelli della circolare INPS 4/2026, anche nel calcolatore', () => {
    expect(NASPI_AMOUNTS_BY_YEAR[2026]).toEqual({ referenceWageEUR: 1456.72, maxMonthlyEUR: 1584.7 });
    expect(NASPI_2026.THRESHOLD).toBe(1456.72);
    expect(NASPI_2026.MAX_MONTHLY).toBe(1584.7);
  });

  it('seguono il formato numerico della lingua', () => {
    expect(LOCALES.map((locale) => naspiAmountsText(locale).maxMonthly)).toEqual(['1.584,70', '1,584.70', '1.584,70', '1 584,70']);
  });

  it.each(LOCALES)('%s: le FAQ citano retribuzione di riferimento e massimale', (locale) => {
    const { referenceWage, maxMonthly } = naspiAmountsText(locale);
    for (const question of QUESTIONS) {
      const answer = locale === 'it' ? italianAnswer(question) : getFaqTranslation(question, locale)!.a;
      expect(answer).toContain(referenceWage);
      expect(answer).toContain(maxMonthly);
      expect(answer).not.toMatch(/1[.,\s]?425|1[.,\s]?550/);
    }
  });

  it.each(LOCALES)('%s: la guida disoccupazione usa gli stessi importi', (locale) => {
    const { referenceWage, maxMonthly } = naspiAmountsText(locale);
    expect(GUIDES[locale]['guide.unemployment.it.amount1']).toContain(referenceWage);
    expect(GUIDES[locale]['guide.unemployment.it.maxMonthly']).toContain(maxMonthly);
  });

  it('il build, che legge i literal come testo, risolve le costanti', () => {
    const source = '{ "text": `fino a €${NASPI_REFERENCE_WAGE_IT}, massimo €${NASPI_MAX_MONTHLY_IT}`, "numberOfItems": BORDER_MUNICIPALITY_COUNT }';
    expect(JSON.parse(jsToJson(source, { baseUrl: 'https://x', buildDateIso: '2026-01-01T00:00:00.000Z' })))
      .toEqual({ text: 'fino a €1.456,72, massimo €1.584,70', numberOfItems: 518 });
  });
});
