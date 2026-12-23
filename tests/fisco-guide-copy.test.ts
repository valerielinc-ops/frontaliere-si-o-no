import { createElement, type FC } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import itFisco from '@/services/locales/it-fisco';
import enFisco from '@/services/locales/en-fisco';
import deFisco from '@/services/locales/de-fisco';
import frFisco from '@/services/locales/fr-fisco';

const TEXTS: Record<string, Record<string, string>> = { it: itFisco, en: enFisco, de: deFisco, fr: frFisco };
const LOCALES = Object.keys(TEXTS);
const state = vi.hoisted(() => ({ locale: 'it', step: 'overview', missing: [] as string[] }));

vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({
    locale: state.locale,
    t: (key: string) => {
      const value = TEXTS[state.locale][key];
      if (!value) state.missing.push(`${state.locale}:${key}`);
      return value ?? key;
    },
  }),
}));
vi.mock('@/services/router', () => ({ getHashSection: () => state.step, pushRoute: () => {} }));
vi.mock('@/services/lazyRetry', () => ({ lazyRetry: () => () => null }));

const { default: SwissTaxReturn, WITHHOLDING_EXAMPLE_2026 } = await import('@/components/fisco/SwissTaxReturn');
const { default: TaxReturnGuide } = await import('@/components/fisco/TaxReturnGuide');
const { ticinoTariffRate } = await import('@/services/withholdingTariffTi');
const { calculateSimulation } = await import('@/services/calculationService');
const { DEFAULT_INPUTS } = await import('@/constants');

const SWISS_STEPS = ['overview', 'quellensteuer', 'correction', 'tdr', 'documents', 'deadlines', 'faq'];
const ITALY_STEPS = ['overview', 'documents', 'deductions', 'timeline', 'faq'];

function render(locale: string, step: string, component: FC): string {
  state.locale = locale;
  state.step = step;
  return renderToStaticMarkup(createElement(component));
}
const numbers = (text: string) => text.replaceAll('&#x27;', "'").replace(/['’\u00a0\u202f ,.]/g, '');

beforeEach(() => { state.missing.length = 0; });

describe('guida alla dichiarazione dei redditi', () => {
  it.each(LOCALES)('ogni scheda ha tutti i testi in %s', locale => {
    for (const step of SWISS_STEPS) expect(render(locale, step, SwissTaxReturn)).not.toContain('swissTaxReturn.');
    for (const step of ITALY_STEPS) expect(render(locale, step, TaxReturnGuide)).not.toContain('taxReturn.');
    expect(state.missing).toEqual([]);
  });

  it('l’esempio della busta paga coincide con la tabella ufficiale del Ticino', () => {
    const { grossMonthly, tax, oasi, unemployment, net } = WITHHOLDING_EXAMPLE_2026;
    expect(Math.round(grossMonthly * ticinoTariffRate('A0', grossMonthly * 12, 2026)!)).toBe(tax);
    expect(Math.round(grossMonthly * 0.053)).toBe(oasi);
    expect(Math.round(grossMonthly * 0.011)).toBe(unemployment);
    expect(grossMonthly - tax - oasi - unemployment).toBe(net);
    for (const locale of LOCALES) {
      const html = numbers(render(locale, 'quellensteuer', SwissTaxReturn));
      for (const amount of [grossMonthly, tax, oasi, unemployment, net]) expect(html, locale).toContain(`${amount}CHF`);
    }
  });

  it('le date del 2026 compaiono nella lingua della pagina', () => {
    expect(render('it', 'timeline', TaxReturnGuide)).toContain('2 novembre 2026');
    expect(render('en', 'timeline', TaxReturnGuide)).toContain('2 November 2026');
    expect(render('de', 'timeline', TaxReturnGuide)).toContain('2. November 2026');
    expect(render('fr', 'timeline', TaxReturnGuide)).toContain('2 novembre 2026');
  });
});

describe('confronto tra vecchio e nuovo frontaliere a 60’000 CHF', () => {
  const base = { ...DEFAULT_INPUTS, annualIncomeCHF: 60_000, age: 35, healthInsuranceCHF: 0 };
  const old = calculateSimulation({ ...base, frontierWorkerType: 'OLD' }).itResident.netIncomeAnnual;
  const next = calculateSimulation({ ...base, frontierWorkerType: 'NEW' }).itResident.netIncomeAnnual;
  const hundreds = (value: number) => String(Math.round(value / 100) * 100);

  it.each(LOCALES)('netti e aliquote in %s escono dal motore del calcolatore', locale => {
    expect(numbers(TEXTS[locale]['fisco.table.row5.old'])).toContain(hundreds(old));
    expect(numbers(TEXTS[locale]['fisco.table.row5.new'])).toContain(hundreds(next));
    const rates = TEXTS[locale]['fisco.faq.a1'].replace(/,/g, '.');
    for (const code of ['A0', 'R0']) {
      expect(rates, code).toContain((ticinoTariffRate(code, 60_000, 2026)! * 100).toFixed(1));
    }
  });
});
