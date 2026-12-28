import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_INPUTS } from '../constants';
import { buildPermitNetRows, PERMIT_GROSS_CHF, renderPermitComparison } from '../build-plugins/comparisons/permitComparison';
import { permitBreakEvenCopy, PERMIT_PREMIUMS, PERMIT_YEAR } from '../build-plugins/shared/permitBreakEven';
import { calculateSimulation } from '../services/calculationService';
import { FISCAL_EXAMPLES_AGE, FISCAL_EXAMPLES_FX } from '../services/fiscalExamples2026';
import { summarizeItalianAdultPremiums, type EuHealthPremiums } from '../services/healthPremiumResidency';
import { getFaqTranslation } from '../services/seo/faq-translations';
import { formatInteger } from '../services/seo/simulationFaq';
import { permitComparisonYear } from '../services/seo/tariffYearTitle';
import { emitStaticPages } from './utils/emitStaticPages';

const PATH = '/guida-frontaliere/confronta-permesso-g-vs-b/';
const ROUTES = {
  it: PATH,
  en: '/en/cross-border-guide/compare-permit-g-vs-b/',
  de: '/de/grenzgaenger-ratgeber/bewilligung-g-vs-b/',
  fr: '/fr/guide-frontalier/comparer-permis-g-vs-b/',
} as const;
const LOCALES = ['it', 'en', 'de', 'fr'] as const;

const simulate = (grossCHF: number, frontierWorkerType: 'NEW' | 'OLD', distanceZone: 'WITHIN_20KM' | 'OVER_20KM') =>
  calculateSimulation({
    ...DEFAULT_INPUTS,
    annualIncomeCHF: grossCHF,
    healthInsuranceCHF: 0,
    age: FISCAL_EXAMPLES_AGE,
    frontierWorkerType,
    distanceZone,
    customExchangeRate: FISCAL_EXAMPLES_FX,
    ticinoWithholdingTaxYear: PERMIT_YEAR,
  });

describe('confronto permesso G / permesso B', () => {
  it('le righe sono quelle del motore di calcolo', () => {
    const rows = buildPermitNetRows();
    expect(rows.map(({ grossCHF }) => grossCHF)).toEqual([...PERMIT_GROSS_CHF]);
    for (const row of rows) {
      expect(row.netGWithinCHF).toBe(simulate(row.grossCHF, 'NEW', 'WITHIN_20KM').itResident.netIncomeAnnual);
      expect(row.netGOverCHF).toBe(simulate(row.grossCHF, 'NEW', 'OVER_20KM').itResident.netIncomeAnnual);
      expect(row.netBCHF).toBe(simulate(row.grossCHF, 'NEW', 'OVER_20KM').chResident.netIncomeAnnual);
      // Il testo dice che B lascia di più e che il vecchio frontaliere entro 20 km è pari a B.
      expect(row.netBCHF).toBeGreaterThan(row.netGWithinCHF);
      const old = simulate(row.grossCHF, 'OLD', 'WITHIN_20KM');
      expect(old.itResident.netIncomeAnnual).toBeCloseTo(row.netBCHF, 6);
    }
  });

  it.each(LOCALES)('%s: verdetto su CHF 80.000 e tabella con le stesse cifre', (locale) => {
    const blocks = renderPermitComparison(PATH, locale)!;
    const [, verdict, table] = blocks;
    for (const row of buildPermitNetRows()) {
      const cells = [row.grossCHF, row.netGWithinCHF, row.netGOverCHF, row.netBCHF].map((value) => formatInteger(value, locale));
      expect(table).toContain(`>${cells[0]}</th>${cells.slice(1).map((cell) => `<td class="p-2 align-top">${cell}</td>`).join('')}`);
      if (row.grossCHF === 80000) for (const cell of cells) expect(verdict).toContain(cell);
    }
    expect(blocks.join('')).not.toMatch(/undefined|NaN/);
    // CHF 80.000 è un esempio: il pareggio è un intervallo, lo stesso delle pagine /calcola-stipendio/.
    expect(verdict).toMatch(/Un esempio|One example|Ein Beispiel|Un exemple/);
    const { single, family } = permitBreakEvenCopy(locale, 'WITHIN_20KM');
    expect(blocks[3]).toContain(single);
    expect(blocks[3]).toContain(family);
    const { premium, premiumItaly, singleLamal, fx } = permitBreakEvenCopy(locale, 'WITHIN_20KM');
    for (const figure of [premium, premiumItaly, singleLamal]) expect(blocks[3]).toContain(figure);
    // La didascalia dice cambio e che il netto è prima della cassa malati.
    expect(table).toMatch(new RegExp(`<caption[^>]*>[^<]*(?:prima della cassa malati|before health insurance|vor Krankenkasse|avant l’assurance maladie)[^<]*${fx}`));
  });

  it.each([2026, 2027] as const)('i premi %i sono quelli UFSP: Ticino per chi ha il B, Italia per il frontaliere con LAMal', (year) => {
    /** Età, copertura infortuni, franchigia, modello. */
    type InsurerQuotes = Record<string, Record<string, Record<string, Record<string, number>>>>;
    const regions = JSON.parse(readFileSync(`data/health-premiums/${year}.json`, 'utf8')).quotes.TI as Record<string, Record<string, InsurerQuotes>>;
    const insurers = Object.values(regions).flatMap((region) => Object.values(region));
    const range = (age: 'ERW' | 'KIN', accident: 'withAccident' | 'withoutAccident', deductible: '300' | '0') => {
      const premiums = insurers.flatMap((quotes) => Object.values(quotes[age]?.[accident]?.[deductible] ?? {}));
      return { low: Math.min(...premiums), high: Math.max(...premiums) };
    };
    expect(PERMIT_PREMIUMS[year].ticino).toEqual({
      employee: range('ERW', 'withoutAccident', '300'),
      adultNotEmployed: range('ERW', 'withAccident', '300'),
      child: range('KIN', 'withAccident', '0'),
    });
    const eu = JSON.parse(readFileSync(`data/health-premiums-eu/${year}.json`, 'utf8')) as EuHealthPremiums;
    const withoutAccident = summarizeItalianAdultPremiums(eu).rows.find((row) => !row.withAccident)!;
    expect(PERMIT_PREMIUMS[year].italy).toEqual({ low: withoutAccident.min, high: withoutAccident.max });
  });

  it('il 2027 parte alle 00:00 UTC del 1° gennaio, insieme alla tariffa', () => {
    const newYear = Date.UTC(2027, 0, 1);
    expect(permitComparisonYear(2027, new Date(newYear - 1))).toBe(2026);
    expect(permitComparisonYear(2026, new Date(newYear))).toBe(2026);
    expect(permitComparisonYear(2027, new Date(newYear))).toBe(2027);
  });

  it('non lega il permesso G a una distanza dal confine (S6, D2)', () => {
    for (const locale of LOCALES) {
      const visible = renderPermitComparison(PATH, locale)!.join(' ').replace(/href="[^"]*"/g, '');
      expect(visible, locale).not.toMatch(/20\s?km/i);
      for (const zone of ['WITHIN_20KM', 'OVER_20KM'] as const) {
        expect(JSON.stringify(permitBreakEvenCopy(locale, zone)), `${locale} ${zone}`).not.toMatch(/20\s?km/i);
      }
    }
  });

  it('non contraddice le FAQ tradotte: nessuna soglia di stipendio, nessun affitto senza fonte', () => {
    for (const locale of ['en', 'de', 'fr'] as const) {
      expect(getFaqTranslation('Conviene di più il permesso G o il permesso B in Svizzera?', locale)!.a).not.toMatch(/80.000|60.000/);
      expect(getFaqTranslation("Quanto si risparmia sull'affitto vivendo in Italia con permesso G?", locale)!.a).not.toMatch(/\d/);
    }
  });

  it('la pagina emessa ha verdetto e due tabelle nelle quattro lingue', async () => {
    const pages = await emitStaticPages(PATH, Object.values(ROUTES));
    for (const locale of LOCALES) {
      const html = pages[ROUTES[locale]];
      expect(html, locale).toContain(renderPermitComparison(PATH, locale)![1]);
      expect(html.match(/<table\b/g), locale).toHaveLength(2);
      expect(html, locale).toContain('id="permit-net-comparison"');
      expect(html, locale).toContain('id="permit-rules-comparison"');
    }
  });
});
