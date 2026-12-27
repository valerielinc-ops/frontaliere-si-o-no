import { createElement, type FC } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// I casi storici e il conto indipendente usano i parametri previdenziali 2026.
vi.mock('@/services/pensionYear.mjs', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/services/pensionYear.mjs')>();
  return {
    ...original,
    pensionEditionForDate: (editions: Parameters<typeof original.pensionEditionForDate>[0]) =>
      original.pensionEditionForDate(editions, new Date('2026-01-01T00:00:00Z')),
  };
});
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
  useLocale: () => [state.locale, () => {}],
}));
vi.mock('@/services/router', () => ({ getHashSection: () => state.step, pushRoute: () => {}, buildPath: () => '/' }));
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
const { default: NewFrontierTaxSimHub } = await import('@/components/fisco/NewFrontierTaxSimHub');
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
    expect(html).toContain('Calendario Scadenze Fiscali 2026 e 2027');
  });

  it.each(LOCALES)('ha tutti i testi in %s', locale => {
    vi.useFakeTimers({ now: new Date('2027-01-01T12:00:00'), toFake: ['Date'] });
    expect(render(locale, '', TaxCalendar)).not.toMatch(/calendar\.|\{(year|prev|next)\}/);
    expect(state.missing).toEqual([]);
  });
});

/**
 * Conto rifatto qui a mano, senza il motore. Righe della tabella ufficiale AFC
 * (https://www.estv2.admin.ch/qst/2026/loehne/tar26ti.zip, file tar26ti.txt): da 4'951 a
 * 5'000 CHF al mese, A0N = 0840 e R0N = 0670, in centesimi di punto percentuale.
 */
describe('confronto tra vecchio e nuovo frontaliere a 60’000 CHF', () => {
  const gross = 60_000;
  const A0 = 0.084;
  const R0 = 0.067;
  const EUR_PER_CHF = 1.08;
  // AVS/AI/IPG 5,3%, AD 1,1%, infortuni 0,7%, malattia 0,8%; LPP a 35 anni: metà del 10% oltre la deduzione di coordinamento.
  const social = gross * (0.053 + 0.011 + 0.007 + 0.008) + (gross - 26_460) * 0.10 / 2;
  const oldNet = gross - social - gross * A0;

  // IRPEF 2026: 23% fino a 28.000 euro, 33% fino a 50.000; detrazione art. 13 TUIR;
  // credito ridotto in proporzione alla parte di stipendio tassata in Italia (art. 165 c. 10).
  const taxable = (gross - social) * EUR_PER_CHF - 10_000;
  const irpef = 28_000 * 0.23 + (taxable - 28_000) * 0.33 - 1_910 * (50_000 - taxable) / 22_000;
  const credit = gross * R0 * EUR_PER_CHF * taxable / (gross * EUR_PER_CHF);
  const newNet = gross - social - gross * R0 - (irpef - credit + taxable * 0.02) / EUR_PER_CHF;

  const shown = (value: number) => String(Math.round(value / 100) * 100);
  const percent = (rate: number) => (rate * 100).toFixed(1);

  it.each(LOCALES)('netti, aliquote e ipotesi in %s coincidono con il conto', locale => {
    const copy = TEXTS[locale];
    expect(numbers(copy['fisco.table.row5.old'])).toContain(shown(oldNet));
    expect(numbers(copy['fisco.table.row5.new'])).toContain(shown(newNet));
    for (const text of [copy['fisco.faq.a1'], copy['fisco.table.note']]) {
      expect(text.replace(/,/g, '.')).toContain(percent(A0));
      expect(text.replace(/,/g, '.')).toContain(percent(R0));
    }
    const note = copy['fisco.table.note'].replace(/,/g, '.');
    for (const assumption of ['5.3', '1.1', '0.7', '0.8', '1.08']) expect(note).toContain(assumption);
    // Deduzione di coordinamento LPP 2025-2026: UFAS, importi limite del secondo pilastro.
    expect(numbers(copy['fisco.table.note'])).toContain('26460');
  });

  it('il motore del calcolatore dà gli stessi netti', () => {
    const base = {
      ...DEFAULT_INPUTS,
      annualIncomeCHF: gross,
      age: 35,
      healthInsuranceCHF: 0,
      customExchangeRate: EUR_PER_CHF,
      ticinoWithholdingTaxYear: 2026 as const,
    };
    expect(calculateSimulation({ ...base, frontierWorkerType: 'OLD' }).itResident.netIncomeAnnual).toBeCloseTo(oldNet, 0);
    expect(calculateSimulation({ ...base, frontierWorkerType: 'NEW' }).itResident.netIncomeAnnual).toBeCloseTo(newNet, 0);
  });
});

describe('condizioni che un frontaliere deve leggere nelle quattro lingue', () => {
  const DAILY = { it: 'ogni giorno', en: 'every day', de: 'täglich', fr: 'chaque jour' } as Record<string, string>;
  const MONTHLY_RATE = { it: 'media del mese', en: 'monthly average', de: 'Monatsdurchschnitt', fr: 'moyenne du mois' } as Record<string, string>;

  it.each(LOCALES)('la franchigia vale solo con il rientro quotidiano, in %s', locale => {
    const html = render(locale, '', NewFrontierTaxSimHub);
    // La 25/E e' citata anche per il credito d'imposta (art. 165): qui serve la risposta sulla franchigia.
    const answer = html.split(/<[^>]+>/).find(text => text.includes('25/E') && !text.includes('165'));
    expect(answer).toContain(DAILY[locale]);
    expect(html).toContain(MONTHLY_RATE[locale]);
  });

  it.each(LOCALES)('le sanzioni sono quelle in vigore dal D.Lgs. 87/2024, in %s', locale => {
    // D.Lgs. 471/1997 art. 1: 120% se la dichiarazione manca, 70% se e' infedele; prima 120-240%.
    // La risposta compare al clic, quindi nella pagina ferma si controlla la domanda e nei testi la risposta.
    const shown = render(locale, 'faq', TaxReturnGuide).replaceAll('&#x27;', "'");
    expect(shown).toContain(TEXTS[locale]['taxReturn.faq.q6']);
    const answer = TEXTS[locale]['taxReturn.faq.a6'];
    expect(answer).toContain('471/1997');
    expect(answer).toMatch(/120\s?%[^.]*250/);
    expect(answer).toMatch(/70\s?%/);
    expect(answer).not.toMatch(/240\s?%/);
  });

  it.each(LOCALES)('pilastro 3a e riscatti portano sempre la soglia del 90%%, in %s', locale => {
    for (const key of ['calendar.d4.description', 'calendar.d16.description', 'taxReturn.directAnswer.svizzera', 'swissTaxReturn.overview.rettificaDesc']) {
      expect(TEXTS[locale][key], key).toMatch(/90\s?%/);
    }
    expect(TEXTS[locale]['taxReturn.overview.whoMustFile3']).toContain(MONTHLY_RATE[locale]);
  });
});
