import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

// Il tasso vero cambia ogni giorno: qui conta che la costante segua il file.
vi.mock('../data/exchange-rate-snapshot.json', () => ({ currentRate: 1.0777, rateDate: '2026-10-30', default: { currentRate: 1.0777, rateDate: '2026-10-30' } }));

import { SECTION_EDITORIAL } from '../build-plugins/editorialContent';
import { DEFAULT_EXCHANGE_RATE, DEFAULT_EXCHANGE_RATE_DATE, DEFAULT_INPUTS } from '../constants';
import { calculateSimulation } from '../services/calculationService';
import { buildSpreadExample } from '../services/spreadExample';
import { buildReferenceNetScenario } from '../services/referenceNetScenario';
import SEO_PAGES_METADATA from '../services/seo/seo-pages';
import { getFaqTranslation } from '../services/seo/faq-translations';

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

describe('tasso CHF/EUR di riferimento', () => {
  it('è quello dello snapshot di /cambio-franco-euro/, con la sua data', () => {
    expect(DEFAULT_EXCHANGE_RATE).toBe(1.0777);
    expect(DEFAULT_EXCHANGE_RATE_DATE).toBe('2026-10-30');
  });

  it('il comparatore non ha un secondo tasso live', () => {
    const source = read('components/comparators/CurrencyExchange.tsx');
    expect(source).not.toContain('useExchangeRate');
    expect(source).toContain('const realRate = DEFAULT_EXCHANGE_RATE;');
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('mantiene le FAQ e i metadati del cambio senza tariffe nominative in %s', (locale) => {
    const exchange = SEO_PAGES_METADATA.exchange;
    const faq = (exchange.structuredData as Array<{ '@type': string; mainEntity?: Array<{ name: string; acceptedAnswer: { text: string } }> }>)
      .find(item => item['@type'] === 'FAQPage')?.mainEntity ?? [];
    expect(faq.map(item => item.name)).toEqual(expect.arrayContaining([
      'Come si calcola il controvalore di riferimento?',
      'Come si calcola la stima dopo la commissione?',
      'Come confronto due preventivi di cambio?',
      'Che cosa mostra lo storico del cambio?',
    ]));
    const translations = faq.map(item => locale === 'it'
      ? { q: item.name, a: item.acceptedAnswer.text }
      : getFaqTranslation(item.name, locale));
    for (const [index, item] of faq.entries()) {
      expect(translations[index], item.name).toMatchObject({
        q: expect.stringMatching(/\S/),
        a: expect.stringMatching(/\S/),
      });
    }
    expect(JSON.stringify({ exchange, translations })).not.toMatch(/Wise|Revolut|PostFinance|exchangeRateSpread/);
    const copy = read(`services/locales/${locale}-core.ts`).split('\n').filter(line => /'(?:seo\.exchange\.(?:title|description)|exchange\.methodology\.description)'/.test(line));
    expect(copy).toEqual(expect.arrayContaining([
      expect.stringContaining("'seo.exchange.title':"),
      expect.stringContaining("'seo.exchange.description':"),
      expect.stringContaining("'exchange.methodology.description':"),
    ]));
    expect(copy.join(' ')).not.toMatch(/Wise|Revolut|PostFinance|tempo reale|real.time|Echtzeit|temps réel/i);
  });

  it('le pagine non ripetono il cambio rovesciato 0,94', () => {
    const inverted = /(?<![\d.,])0[,.]94(?:00)?(?!\d)\s*(?:EUR|\)|euro)|1 CHF = 0[,.]9/;
    for (const rel of [
      'build-plugins/editorialContent.ts',
      'components/fisco/NewFrontierTaxSimHub.tsx',
      'components/shared/leadMagnetChecklists.ts',
      'services/seo/faq-translations.ts',
      'services/locales/it-comparatori.ts',
      'services/locales/en-comparatori.ts',
      'services/locales/de-comparatori.ts',
      'services/locales/fr-comparatori.ts',
    ]) {
      expect(read(rel), rel).not.toMatch(inverted);
    }
  });

  it("l'esempio sullo spread segue il tasso e il formato della lingua", () => {
    expect(buildSpreadExample(1.1, 'it').real).toBe('1,1000');
    expect(buildSpreadExample(1.1, 'en-US').real).toBe('1.1000');
    expect(buildSpreadExample(1.1, 'en-US').spread).toBe('2.66');
  });
});

describe('tabella SSR del cambio CHF/EUR', () => {
  it.each([
    ['it', 'it-IT', '/cambio-franco-euro/', '0,9277', '1,0779'],
    ['en', 'en-GB', '/en/chf-eur-exchange/', '0.9277', '1.0779'],
    ['de', 'de-DE', '/de/franken-euro-kurs/', '0,9277', '1,0779'],
    ['fr', 'fr-FR', '/fr/change-franc-euro/', '0,9277', '1,0779'],
  ])('separa riferimento, spread e commissioni in %s', (language, locale, ratePath, bceRate, inverseRate) => {
    const html = SECTION_EDITORIAL['/compara-servizi/cambio-franco-euro'][language].join('');
    const money = (value: number, currency: string) => new Intl.NumberFormat(locale, {
      style: 'currency', currency, currencyDisplay: 'code',
    }).format(value);
    const table = html.match(/<table id="exchange-fee-comparison".*?<\/table>/s)?.[0] ?? '';
    const rows = Array.from(table.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs), ([, row]) =>
      Array.from(row.matchAll(/<td[^>]*>([^<]+)<\/td>/g), ([, value]) => value),
    ).filter(row => row.length);
    expect(html).toContain('<caption');
    expect(html).toContain('overflow-x-auto');
    expect(html.match(/scope="col"/g)).toHaveLength(3);
    expect(html.match(/scope="row"/g)).toHaveLength(6);
    expect(rows).toEqual([
      [money(1000, 'CHF'), money(1000, 'CHF')],
      [money(1250, 'EUR'), money(1250, 'EUR')],
      [money(12.5, 'EUR'), money(12.45, 'EUR')],
      [money(5, 'EUR'), money(4, 'CHF')],
      [money(1232.50, 'EUR'), money(1232.55, 'EUR')],
      [money(14, 'CHF'), money(13.96, 'CHF')],
    ]);
    expect(html).toContain(`href="${ratePath}"`);
    expect(html).toContain('ecb.europa.eu');
    expect(html).toContain(`${bceRate} CHF`);
    expect(html).toContain(`${inverseRate} EUR`);
    expect(html).not.toMatch(/Wise|Revolut|PostFinance/);
  });
});

describe('scenario netto di riferimento', () => {
  it('ricompone il netto dal lordo, nel motore del calcolatore', () => {
    const s = buildReferenceNetScenario(1.08, '2026-10-30');
    const expected = calculateSimulation({
      ...DEFAULT_INPUTS,
      annualIncomeCHF: 80_000,
      healthInsuranceCHF: 0,
      customExchangeRate: 1.08,
    }).itResident;
    expect(s.grossCHF - s.socialCHF - s.sourceTaxCHF).toBeCloseTo(s.swissNetCHF, 6);
    expect(s.newNetMonthlyCHF).toBeCloseTo(s.newNetAnnualCHF / 12, 6);
    expect(s.newNetAnnualEUR).toBeCloseTo(s.newNetAnnualCHF * 1.08, 6);
    expect(s.newNetAnnualCHF).toBe(expected.netIncomeAnnual);
    expect(s.oldNetAnnualCHF).toBeGreaterThan(s.newNetAnnualCHF);
  });
});

describe('netto su CHF 80.000 nelle pagine', () => {
  it('le pagine scenario non riportano forchette scritte a mano', () => {
    const source = read('build-plugins/staticPagesPlugin.ts');
    for (const stale of ["CHF 4'800-5'100", "CHF 5'100-5'400", "CHF 5'000 e CHF 5'300", "CHF 10'000-10'500"]) {
      expect(source).not.toContain(stale);
    }
    const faq = read('services/seo/faq-translations.ts');
    expect(faq).not.toMatch(/4[.,  ]400-4[.,  ]600/);
  });
});
