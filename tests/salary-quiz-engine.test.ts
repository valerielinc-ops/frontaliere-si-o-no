import { describe, expect, it, vi } from 'vitest';

vi.mock('@/services/gamificationService', () => ({ unlockAchievement: vi.fn(), addXp: vi.fn() }));

import { quizEstimate, SECTORS } from '@/components/calculator/SalaryQuiz';
import { DEFAULT_INPUTS } from '@/constants';
import { calculateSimulation } from '@/services/calculationService';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import deCore from '@/services/locales/de-core';
import enCore from '@/services/locales/en-core';
import frCore from '@/services/locales/fr-core';
import itCore from '@/services/locales/it-core';

describe('quiz stipendio: stesso netto del calcolatore', () => {
  const calculator = (grossMonthly: number, frontierWorkerType: 'NEW' | 'OLD') => calculateSimulation({
    ...DEFAULT_INPUTS,
    annualIncomeCHF: grossMonthly * 12,
    monthsBasis: 12,
    frontierWorkerType,
    expensesCH: [],
    expensesIT: [],
    ticinoWithholdingTaxYear: defaultTicinoCalculatorTaxYear(),
  });

  it.each([['it_software', 'mid', 7083], ['retail', 'junior', 4181], ['finance_banking', 'senior', 11577], ['other', 'expert', 9620]] as const)(
    '%s %s: lordo della rilevazione e netto nei due regimi',
    (sector, experience, grossMonthly) => {
      const estimate = quizEstimate(sector, experience)!;
      expect(estimate.grossMonthly).toBe(grossMonthly);
      expect(estimate.medianGross).toBe(SECTORS[sector].p50);
      for (const [type, net] of [['NEW', estimate.newWorker], ['OLD', estimate.oldWorker]] as const) {
        const result = calculator(grossMonthly, type);
        expect(net.chf).toBe(Math.round(result.itResident.netIncomeAnnual / 12));
        expect(net.eur).toBe(Math.round((result.itResident.netIncomeAnnual / 12) * result.exchangeRate));
      }
      expect(estimate.newWorker.chf).toBeLessThan(estimate.oldWorker.chf);
    },
  );

  it('ogni settore ha quartili ordinati e una divisione della rilevazione', () => {
    for (const wages of Object.values(SECTORS)) {
      expect(wages.p25).toBeLessThan(wages.p50);
      expect(wages.p50).toBeLessThan(wages.p75);
      expect(wages.p75).toBeLessThan(wages.p90);
      expect(wages.noga).toMatch(/^(\d\d|total)$/);
    }
    // Mediana del settore privato ticinese 2024, la stessa di data/salaryData.ts.
    expect(SECTORS.other.p50).toBe(5393);
  });

  it('segnala come incerti i settori con un valore tra parentesi nel cubo USTAT (CV > 5%)', () => {
    const uncertain = Object.entries(SECTORS).filter(([, wages]) => wages.uncertain).map(([sector]) => sector);
    // NOGA 56: solo il P90; 85: P50 e P75; 52: P50, P75 e P90; 70: tutti e quattro.
    expect(uncertain.sort()).toEqual(['consulting', 'education', 'hospitality', 'logistics']);
  });

  it('settore o esperienza sconosciuti non producono un numero', () => {
    expect(quizEstimate('spazio', 'mid')).toBeNull();
    expect(quizEstimate('retail', 'stagista')).toBeNull();
  });
});

describe('quiz stipendio: la cifra è del settore, non una promessa a chi risponde', () => {
  it.each([
    ['it', itCore], ['en', enCore], ['de', deCore], ['fr', frCore],
  ] as const)('%s: fascia di riferimento, mediana, esperienza non misurata, fonte e anno', (_locale, messages) => {
    const text = messages as Record<string, string>;
    for (const point of ['p25', 'p50', 'p75', 'p90']) expect(text[`salaryQuiz.band.${point}`]).toBeTruthy();
    expect(text['salaryQuiz.sectorMedian']).toBeTruthy();
    expect(text['salaryQuiz.experienceNote']).toBeTruthy();
    expect(text['salaryQuiz.provinceNote']).toBeTruthy();
    expect(text['salaryQuiz.source']).toMatch(/USTAT.*2024/);
    for (const key of ['title', 'subtitle', 'resultSubtitle', 'shareText']) {
      expect(text[`salaryQuiz.${key}`]).not.toMatch(/guadagneresti|potrei|would|could|würde|könnt|gagneriez|pourrais|stimato|estimated|geschätzt|estimé/i);
    }
  });
});
