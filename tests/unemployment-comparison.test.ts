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

  it.each(LOCALES)('%s: verdetto con il massimale, poi tabella con otto voci', (locale) => {
    const blocks = renderUnemploymentComparison(PATH, locale)!;
    const { referenceWage, maxMonthly } = naspiAmountsText(locale);
    expect(blocks[1]).toContain(maxMonthly);
    expect(blocks[1]).toMatch(/80\s?%/);
    const table = blocks[3];
    expect(table).toContain('<caption');
    expect(table.match(/scope="col"/g)).toHaveLength(3);
    expect(table.match(/scope="row"/g)).toHaveLength(8);
    for (const value of [referenceWage, maxMonthly, 'PD U1', '13', '68']) expect(table).toContain(value);
    expect(blocks[7]).toContain('2026/2359');
    // Data del testo del regolamento (S6, D15), non quella della pagina SECO.
    expect(blocks[7]).toMatch(/\b2\.? (?:novembre|November) 2028/);
    expect(blocks[8]).toContain(`arbeit.swiss/${locale}/`);
  });

  // Schede INPS «NASpI» e «Disoccupazione lavoratori frontalieri», lette il 28-12-2026.
  it.each(LOCALES)('%s: i quattro passi vengono prima della tabella e ripetono i suoi termini', (locale) => {
    const [, , steps, table] = renderUnemploymentComparison(PATH, locale)!;
    const items = steps.match(/<li>.*?<\/li>/g)!;
    expect(items).toHaveLength(4);
    expect(items[0]).toContain('PD U1');
    expect(items[1]).toMatch(/NASpI.*\b68\b/);
    expect(items[2]).toContain('INPS');
    expect(items[3]).toMatch(/centro per l’impiego.*\b15\b/);
    expect(table).toContain('68');
  });

  // LADI art. 17, 18, 20, 27 e 32, OADI art. 50; scheda INPS «NASpI», «Decorrenza e durata».
  it.each([
    ['it', /ottavo giorno/, /Un giorno di attesa/, 'abiti in Italia, queste regole non ti riguardano', 'tre mesi', '5 giorni'],
    ['en', /eighth day/, /One waiting day/, 'live in Italy, these rules do not apply to you', 'three months', '5 days'],
    ['de', /achten Tag/, /Ein Wartetag/, 'wohnen in Italien, gelten diese Regeln nicht für Sie', 'drei Monaten', '5 Tage'],
    ['fr', /huitième jour/, /Un jour d’attente/, 'habitez en Italie, ces règles ne vous concernent pas', 'trois mois', '5 jours'],
  ] as const)('%s: attesa, durata e termini svizzeri senza offrirli a chi abita in Italia', (locale, naspiStart, shortTimeWait, notForItaly, claimDeadline, wait) => {
    const blocks = renderUnemploymentComparison(PATH, locale)!;
    expect(blocks[3]).toMatch(naspiStart);
    expect(blocks[3]).toMatch(shortTimeWait);
    // 5 e 520 giorni valgono per la disoccupazione totale: mai nella colonna del lavoro ridotto.
    expect(blocks[3]).not.toContain('520');
    const resident = blocks[5];
    expect(resident).toContain(notForItaly);
    for (const value of [claimDeadline, `${wait}</strong>`, '10, 15', '520', '22', '55', '40', '400', '18', '260', '12', '200']) expect(resident).toContain(value);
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
