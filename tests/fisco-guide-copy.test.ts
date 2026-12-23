import { createElement, type FC } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
    t: (key: string, params: Record<string, string | number> = {}) => {
      const value = TEXTS[state.locale][key];
      if (!value) state.missing.push(`${state.locale}:${key}`);
      return Object.entries(params).reduce((text, [name, v]) => text.replaceAll(`{${name}}`, String(v)), value ?? key);
    },
  }),
}));
vi.mock('@/services/router', () => ({ getHashSection: () => state.step, pushRoute: () => {} }));
vi.mock('@/services/lazyRetry', () => ({ lazyRetry: () => () => null }));
vi.mock('@/services/authService', () => ({
  useAuth: () => ({ user: null, signIn: () => {}, signInFacebook: () => {} }),
  getAuthEmail: () => null,
  renderGoogleButtonWithReadiness: () => {},
  signInWithLinkedIn: () => {},
}));
vi.mock('@/services/newsletterSubscribers', () => ({ upsertNewsletterSubscriber: () => {}, markNewsletterSubscribedLocally: () => {} }));
vi.mock('@/hooks/useLinkedInSignInAvailable', () => ({ useLinkedInSignInAvailable: () => false, linkedInPendingClass: () => '' }));
vi.mock('@/components/shared/EmailConsentCheckbox', () => ({ default: () => null }));

const { default: SwissTaxReturn, WITHHOLDING_EXAMPLE_2026 } = await import('@/components/fisco/SwissTaxReturn');
const { default: TaxReturnGuide } = await import('@/components/fisco/TaxReturnGuide');
const { default: TaxCalendar } = await import('@/components/fisco/TaxCalendar');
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
afterEach(() => { vi.useRealTimers(); });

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

  // Giorni fissi: si prova il passaggio tra i due anni verificati, non una finestra mobile.
  it.each([
    ['2026-10-20', '2026'],
    ['2026-12-23', '2027'],
    ['2027-01-01', '2027'],
  ])('il %s la guida mostra le scadenze del %s nella lingua della pagina', (today, year) => {
    vi.useFakeTimers({ now: new Date(`${today}T12:00:00`), toFake: ['Date'] });
    expect(render('it', 'timeline', TaxReturnGuide)).toContain(`2 novembre ${year}`);
    expect(render('en', 'timeline', TaxReturnGuide)).toContain(`2 November ${year}`);
    expect(render('de', 'timeline', TaxReturnGuide)).toContain(`2. November ${year}`);
    expect(render('fr', 'timeline', TaxReturnGuide)).toContain(`2 novembre ${year}`);
    expect(render('it', 'timeline', TaxReturnGuide)).toContain(`Saldo ${Number(year) - 1} e primo acconto ${year}`);
  });
});

describe('calendario fiscale', () => {
  it.each([
    ['2026-12-23', 'Dicembre 2026', '31 dicembre 2026'],
    ['2027-01-01', 'Gennaio 2027', '16 marzo 2027'],
    ['2027-12-31', 'Dicembre 2027', '31 dicembre 2027'],
  ])('il %s apre su %s e ha una prossima scadenza', (today, month, next) => {
    vi.useFakeTimers({ now: new Date(`${today}T12:00:00`), toFake: ['Date'] });
    const html = render('it', '', TaxCalendar);
    expect(html).toContain(month);
    expect(html).toContain('Prossima scadenza');
    expect(html).toContain(next);
    expect(html).toContain(`Calendario Scadenze Fiscali ${today.slice(0, 4)}`);
  });

  it.each(LOCALES)('ha tutti i testi in %s', locale => {
    vi.useFakeTimers({ now: new Date('2027-01-01T12:00:00'), toFake: ['Date'] });
    expect(render(locale, '', TaxCalendar)).not.toMatch(/calendar\.|\{(year|prev|next)\}/);
    expect(state.missing).toEqual([]);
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
