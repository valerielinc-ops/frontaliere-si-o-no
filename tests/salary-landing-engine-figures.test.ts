/**
 * Le cifre degli hub e delle pagine «stipendio netto» vengono dal calcolatore:
 * contributi sul lordo, costo dell'età, netto di un bonus.
 */
import { describe, expect, it, vi } from 'vitest';
import { buildSalaryLandingBody } from '@/build-plugins/shared/salaryLandingShell';
import { DEFAULT_INPUTS } from '@/constants';
import { calculateSimulation } from '@/services/calculationService';

// Cifre attese scritte per la tariffa 2026: la build dei test resta su quell'anno.
vi.mock('@/build-plugins/shared/buildTariffYear', () => ({ BUILD_TARIFF_YEAR: 2026 }));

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

  it('il costo dell’età è la differenza tra 30 e 55 anni allo stesso lordo', () => {
    const gap = swissGrouping(round100(net(80000, 30, 'NEW') - net(80000, 55, 'NEW')));
    expect(page('/calcola-stipendio/confronta-retribuzione-ral')).toContain(`circa CHF ${gap} l'anno in meno`);
    expect(page('/calcola-stipendio/stipendio-netto-80000-chf-nuovo-frontaliere-2026')).toContain(`circa CHF ${gap} più basso`);
  });
});
