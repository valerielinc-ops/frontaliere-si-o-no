/**
 * La riga di tariffa si cerca su (lordo + assegni familiari) / 12 anche nei calcolatori
 * che non passano da `calculateSimulation` (PayslipSimulator, BonusCalculator).
 * Valori attesi dalle righe AFC copiate verbatim in `tests/fixtures/withholding-tax`:
 * con un figlio, +2.580 CHF fanno cambiare riga (lordo 60.000: U1 2,0% -> 2,1%,
 * S1 1,4% -> 1,6%).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  loadNamespaceTranslations: vi.fn(),
}));

import { getWithholdingRate } from '@/components/calculator/PayslipSimulator';
import { estimateSwissWithholding } from '@/components/calculator/BonusCalculator';
import { ticinoSourceTaxableIncomeCHF } from '@/services/withholdingTariffTi';
import { calculateSimulation } from '@/services/calculationService';
import { DEFAULT_INPUTS } from '@/constants';

const FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/withholding-tax/afc-ti-2026-rows.txt');
const ROWS: Array<{ code: string; from: number; step: number; rate: number }> = readFileSync(FIXTURE, 'latin1')
  .split('\n').filter((l) => l.startsWith('06'))
  .map((l) => ({ code: l.slice(6, 16).trim().replace(/N$/, ''), from: Number(l.slice(24, 33)), step: Number(l.slice(33, 42)), rate: Number(l.slice(54, 59)) }));
const official = (code: string, annualBase: number) =>
  (ROWS.find((r) => r.code === code && r.from * 12 <= annualBase * 100 && annualBase * 100 < (r.from + r.step) * 12)?.rate ?? 0) / 10000;

describe('base imponibile = lordo + assegni familiari', () => {
  it('la definizione e\' una sola: 215 CHF/mese per figlio', () => {
    expect(ticinoSourceTaxableIncomeCHF(60000, 1)).toBe(62580);
    expect(ticinoSourceTaxableIncomeCHF(60000, 0)).toBe(60000);
  });

  it('i valori attesi cambiano davvero riga (precondizione)', () => {
    expect(official('U1', 60000)).toBe(0.02);
    expect(official('U1', 62580)).toBe(0.021);
    expect(official('S1', 60000)).toBe(0.014);
    expect(official('S1', 62580)).toBe(0.016);
  });

  it('PayslipSimulator: aliquota della riga di lordo + 2.580, non del solo lordo', () => {
    expect(getWithholdingRate(60000, 'single', 1)).toBe(official('U1', 62580));
    expect(getWithholdingRate(60000, 'single', 1)).not.toBe(official('U1', 60000));
    expect(getWithholdingRate(60000, 'married', 1)).toBe(official('S1', 62580));
  });

  it('BonusCalculator: aliquota della riga di lordo + 2.580, non del solo lordo', () => {
    expect(estimateSwissWithholding(60000, false, 1)).toBe(official('U1', 62580));
    expect(estimateSwissWithholding(60000, false, 1)).not.toBe(official('U1', 60000));
    expect(estimateSwissWithholding(60000, true, 1)).toBe(official('S1', 62580));
  });

  it('senza figli la base e\' il solo lordo e i due calcolatori coincidono col motore', () => {
    expect(getWithholdingRate(60000, 'single', 0)).toBe(official('R0', 60000));
    expect(estimateSwissWithholding(60000, false, 0)).toBe(official('R0', 60000));
    const r = calculateSimulation({ ...DEFAULT_INPUTS, annualIncomeCHF: 60000, children: 1, maritalStatus: 'SINGLE', spouseWorks: false, frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM' } as never);
    const line = r.itResident.breakdown.find((b) => b.label.startsWith('calc.sourceCHPartial|'))!;
    expect(-line.amount).toBeCloseTo(62580 * getWithholdingRate(60000, 'single', 1), 6);
  });
});

describe('selezione dell’anno nel motore con assegni familiari', () => {
  it('applica le tariffe 2027 su CHF 62.580 imponibili nei due rami', () => {
    const inputs = {
      ...DEFAULT_INPUTS,
      annualIncomeCHF: 60000,
      children: 1,
      maritalStatus: 'SINGLE',
      spouseWorks: false,
      frontierWorkerType: 'NEW',
      distanceZone: 'WITHIN_20KM',
    } as const;

    const result = calculateSimulation({ ...inputs, ticinoWithholdingTaxYear: 2027 });
    const withholding = result.itResident.breakdown.find((line) => line.label === 'calc.sourceCHPartial|U1');

    // Record H1N e U1N di tar27ti per CHF 5.215 mensili, assegni inclusi.
    expect(result.chResident.taxes).toBeCloseTo(62580 * 0.027, 6);
    expect(withholding?.amount).toBeCloseTo(-62580 * 0.031, 6);
    expect(calculateSimulation(inputs)).toEqual(calculateSimulation({ ...inputs, ticinoWithholdingTaxYear: 2026 }));
  });
});
