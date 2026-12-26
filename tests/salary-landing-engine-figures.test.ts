/**
 * Le cifre degli hub e delle pagine «stipendio netto» vengono dal calcolatore:
 * contributi sul lordo, costo dell'età, netto di un bonus.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { buildSalaryLandingBody } from '@/build-plugins/shared/salaryLandingShell';
import { DEFAULT_INPUTS } from '@/constants';
import { calculateSimulation } from '@/services/calculationService';
import { TICINO_ADULT_AVERAGE_PREMIUM_CHF } from '@/services/ticinoAveragePremium';

// Cifre attese scritte per la tariffa 2026: la build dei test resta su quell'anno.
vi.mock('@/build-plugins/shared/buildTariffYear', () => ({ BUILD_TARIFF_YEAR: 2026 }));

// Le FAQ riportano questo cambio. Anche le cifre generate (come il bonus)
// usano lo stesso scenario in questo test, tramite i default del rendering.
const { exchangeRate } = vi.hoisted(() => ({ exchangeRate: 1.08 }));
vi.mock('@/constants', async (importOriginal) => {
  const constants = await importOriginal<typeof import('@/constants')>();
  return {
    ...constants,
    DEFAULT_INPUTS: { ...constants.DEFAULT_INPUTS, customExchangeRate: exchangeRate },
  };
});

const page = (canonicalPath: string) =>
  buildSalaryLandingBody({ canonicalPath, h1Text: 'H1', seoDesc: '', editorialHtml: '', navHtml: '' });

const net = (ral: number, age: number, frontierWorkerType: 'NEW' | 'OLD') => calculateSimulation({
  ...DEFAULT_INPUTS, annualIncomeCHF: ral, age, frontierWorkerType, expensesIT: [], expensesCH: [], ticinoWithholdingTaxYear: 2026,
}).itResident.netIncomeAnnual;

const swissGrouping = (value: number) => String(value).replace(/\B(?=(\d{3})+$)/g, '.');
const round10 = (value: number) => Math.round(value / 10) * 10;
const round100 = (value: number) => Math.round(value / 100) * 100;

/** Cifre scritte a mano fino al 23.12.2026, che il calcolatore smentisce. */
const HAND_WRITTEN = /11[-–]17 ?%|CHF 4\.000\/anno|~CHF 380|CHF 7\.200|88\.000|4-6k|40-60 ?%/;

describe('hub e pagine «stipendio netto»: nessuna cifra che il calcolatore smentisce', () => {
  it.each([
    '/calcola-stipendio/simula-busta-paga',
    '/calcola-stipendio/confronta-retribuzione-ral',
    '/calcola-stipendio/stima-bonus-frontaliere',
    '/calcola-stipendio/verifica-congedo-parentale',
    '/calcola-stipendio/stipendio-netto-80000-chf-nuovo-frontaliere-2026',
  ])('%s', (path) => {
    expect(page(path)).not.toMatch(HAND_WRITTEN);
  });

  it('il netto di un bonus di CHF 10.000 è quello del calcolatore, nei due regimi', () => {
    const html = page('/calcola-stipendio/stima-bonus-frontaliere');
    for (const regime of ['OLD', 'NEW'] as const) {
      const extra = round10(net(90000, 30, regime) - net(80000, 30, regime));
      expect(html).toContain(`CHF ${swissGrouping(extra)}`);
    }
  });

  it('il bonus non promette al frontaliere una deduzione 3a che l’Accordo esclude (FAQ 5.3 ESTV)', () => {
    const html = page('/calcola-stipendio/stima-bonus-frontaliere');
    expect(html).toContain('FAQ 5.3 ESTV');
    expect(html).not.toMatch(/quasi residente|nessuna trattenuta|deducibile\)/);
  });

  it('il quiz stipendio descrive le tre domande del componente, non un quiz fiscale', () => {
    const html = page('/calcola-stipendio/quanto-guadagneresti-in-svizzera');
    expect(html).toContain('In quale settore lavori?');
    expect(html).not.toMatch(/20 domande|pool di 20|Quiz fiscale|franchigia/);
  });

  it('il costo dell’età è la differenza tra 30 e 55 anni allo stesso lordo', () => {
    const gap = swissGrouping(round100(net(80000, 30, 'NEW') - net(80000, 55, 'NEW')));
    expect(page('/calcola-stipendio/confronta-retribuzione-ral')).toContain(`circa CHF ${gap} l'anno in meno`);
    expect(page('/calcola-stipendio/stipendio-netto-80000-chf-nuovo-frontaliere-2026')).toContain(`circa CHF ${gap} più basso`);
  });
});

describe('FAQ con un netto scritto: le cifre sono quelle del calcolatore', () => {
  const pages = readFileSync('services/seo/seo-pages.ts', 'utf8');
  const translations = readFileSync('services/seo/faq-translations.ts', 'utf8');
  const profile = (ral: number, frontierWorkerType: 'NEW' | 'OLD' = 'NEW') => calculateSimulation({
    ...DEFAULT_INPUTS, annualIncomeCHF: ral, frontierWorkerType, expensesIT: [], expensesCH: [], ticinoWithholdingTaxYear: 2026,
    // I testi dicono la media UFSP 2026: il default del calcolatore cambia il 1° gennaio.
    healthInsuranceCHF: TICINO_ADULT_AVERAGE_PREMIUM_CHF[2026],
  });
  const chf = (value: number, separator: string) => `CHF ${String(value).replace(/\B(?=(\d{3})+$)/g, separator)}`;
  const answerIt = (question: string) => {
    const at = pages.indexOf(question);
    return pages.slice(at, pages.indexOf('\n', pages.indexOf('text', at)));
  };
  const answerIn = (question: string, locale: 'en' | 'de' | 'fr') => {
    const at = translations.indexOf(`"${question}": {`);
    const start = translations.indexOf(`${locale}: {`, at);
    return translations.slice(start, translations.indexOf('\n', translations.indexOf('a: "', start)));
  };
  const SEPARATORS = { en: ',', de: '.', fr: ' ' } as const;
  const LOCALES = ['en', 'de', 'fr'] as const;
  const expectPublishedRate = (question: string) => {
    const rate = exchangeRate.toFixed(2);
    expect(answerIt(question)).toContain(`1 CHF = ${rate.replace('.', ',')} €`);
    for (const locale of LOCALES) {
      expect(answerIn(question, locale)).toContain(`1 CHF = ${locale === 'en' ? rate : rate.replace('.', ',')} €`);
    }
  };

  it('guadagno medio: netto a 60.000 e 80.000 lordi', () => {
    const question = 'Quanto guadagna in media un frontaliere in Ticino?';
    expectPublishedRate(question);
    const figures = [60000, 80000].flatMap((ral) => {
      const annual = profile(ral).itResident.netIncomeAnnual;
      return [round100(annual), round100(annual / 12)];
    });
    for (const value of figures) expect(answerIt(question)).toContain(chf(value, '.'));
    for (const locale of LOCALES) for (const value of figures) expect(answerIn(question, locale)).toContain(chf(value, SEPARATORS[locale]));
  });

  it('frontaliere o residente: differenza di netto a 40.000, 60.000 e 80.000', () => {
    const question = 'Quanto si risparmia vivendo in Italia e lavorando in Svizzera?';
    expectPublishedRate(question);
    const gaps = [40000, 60000, 80000].map((ral) => {
      const result = profile(ral);
      return result.itResident.netIncomeAnnual - result.chResident.netIncomeAnnual;
    });
    expect(gaps.map(Math.sign)).toEqual([1, -1, -1]);
    for (const gap of gaps) {
      const value = round100(Math.abs(gap));
      expect(answerIt(question)).toContain(chf(value, '.'));
      for (const locale of LOCALES) expect(answerIn(question, locale)).toContain(chf(value, SEPARATORS[locale]));
    }
  });

  it('confronto Italia–Svizzera: netto mensile a 70.000 nei due regimi', () => {
    const question = 'Come si confronta il netto tra Italia e Svizzera?';
    expectPublishedRate(question);
    for (const regime of ['NEW', 'OLD'] as const) {
      const value = round100(profile(70000, regime).itResident.netIncomeAnnual / 12);
      expect(answerIt(question)).toContain(chf(value, '.'));
      for (const locale of LOCALES) expect(answerIn(question, locale)).toContain(chf(value, SEPARATORS[locale]));
    }
  });

  it('nessuna delle forbici senza base torna nelle FAQ', () => {
    for (const source of [pages, translations]) {
      expect(source).not.toMatch(/1\.500–2\.200 €|1.500–2.200 per month|25–35 ?% h|25–35% higher|75-82% del|CHF 65.000 netto|CHF 65,000 net|12% e il 22% del lordo/);
    }
  });
});
