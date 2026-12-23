import { describe, expect, it } from 'vitest';
import { naspiCapWageEUR, renderUnemploymentComparison } from '../build-plugins/comparisons/unemploymentComparison';
import { NASPI_AMOUNTS_BY_YEAR, naspiAmountsText } from '../services/naspiParameters';
import { getFaqTranslation } from '../services/seo/faq-translations';
import SEO_PAGES_METADATA from '../services/seo/seo-pages';
import { emitStaticPages } from './utils/emitStaticPages';

const PATH = '/guida-frontaliere/disoccupazione-transfrontaliera/';
const ROUTES = {
  it: PATH,
  en: '/en/cross-border-guide/unemployment-benefits/',
  de: '/de/grenzgaenger-ratgeber/arbeitslosengeld/',
  fr: '/fr/guide-frontalier/allocations-chomage/',
} as const;
const LOCALES = ['it', 'en', 'de', 'fr'] as const;

describe('confronto NASpI / cassa di disoccupazione svizzera', () => {
  it('ricava dalla formula di legge la retribuzione che porta al massimale', () => {
    const { referenceWageEUR, maxMonthlyEUR } = NASPI_AMOUNTS_BY_YEAR[2026];
    const wage = naspiCapWageEUR();
    expect(0.75 * referenceWageEUR + 0.25 * (wage - referenceWageEUR)).toBeCloseTo(maxMonthlyEUR, 6);
  });

  it('fissa gli importi della circolare INPS 4/2026', () => {
    expect(NASPI_AMOUNTS_BY_YEAR[2026]).toMatchObject({ referenceWageEUR: 1456.72, maxMonthlyEUR: 1584.7 });
  });

  it.each(LOCALES)('%s: verdetto con il massimale, poi tabella con sette voci', (locale) => {
    const blocks = renderUnemploymentComparison(PATH, locale)!;
    const { referenceWage, maxMonthly } = naspiAmountsText(locale);
    expect(blocks[1]).toContain(maxMonthly);
    expect(blocks[1]).toMatch(/80\s?%/);
    const table = blocks[2];
    expect(table).toContain('<caption');
    expect(table.match(/scope="col"/g)).toHaveLength(3);
    expect(table.match(/scope="row"/g)).toHaveLength(7);
    for (const value of [referenceWage, maxMonthly, 'PD U1', '13', '68']) expect(table).toContain(value);
    expect(blocks[4]).toContain('2026/2359');
    // Data del testo del regolamento (S6, D15), non quella della pagina SECO.
    expect(blocks[4]).toMatch(/\b2\.? (?:novembre|November) 2028/);
    expect(blocks[5]).toContain(`arbeit.swiss/${locale}/`);
  });

  it('vale solo per la guida sulla disoccupazione', () => {
    expect(renderUnemploymentComparison(PATH.slice(0, -1), 'it')).not.toBeNull();
    expect(renderUnemploymentComparison(`${PATH}altro/`, 'it')).toBeNull();
    expect(renderUnemploymentComparison('/guida-frontaliere/', 'it')).toBeNull();
  });

  it('le FAQ della pagina non contraddicono la tabella', () => {
    const question = 'Disoccupazione Svizzera per frontalieri: importi e durata 2026?';
    const italian = JSON.stringify(SEO_PAGES_METADATA.unemployment.structuredData);
    expect(italian).not.toMatch(/70-80%|18 mesi|non può totalizzare/);
    for (const locale of ['en', 'de', 'fr'] as const) {
      const answer = getFaqTranslation(question, locale)!.a;
      expect(answer).toMatch(/80\s?%/);
      expect(answer).not.toMatch(/70-80/);
    }
  });

  it('la pagina emessa apre con il verdetto nelle quattro lingue', async () => {
    const pages = await emitStaticPages(PATH, Object.values(ROUTES));
    for (const locale of LOCALES) {
      const html = pages[ROUTES[locale]];
      const verdict = html.indexOf(renderUnemploymentComparison(PATH, locale)![1]);
      expect(verdict, locale).toBeGreaterThan(html.indexOf('<h1'));
      expect(html.indexOf('<table id="unemployment-comparison"'), locale).toBeGreaterThan(verdict);
      expect(html.match(/<table\b/g), locale).toHaveLength(1);
    }
  });
});
