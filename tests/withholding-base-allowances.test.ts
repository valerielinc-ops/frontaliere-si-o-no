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
    expect(getWithholdingRate(60000, 'single', 1, 2026)).toBe(official('U1', 62580));
    expect(getWithholdingRate(60000, 'single', 1, 2026)).not.toBe(official('U1', 60000));
    expect(getWithholdingRate(60000, 'married', 1, 2026)).toBe(official('S1', 62580));
  });

  it('BonusCalculator: aliquota della riga di lordo + 2.580, non del solo lordo', () => {
    expect(estimateSwissWithholding(60000, false, 1, 2026)).toBe(official('U1', 62580));
    expect(estimateSwissWithholding(60000, false, 1, 2026)).not.toBe(official('U1', 60000));
    expect(estimateSwissWithholding(60000, true, 1, 2026)).toBe(official('S1', 62580));
  });

  it('senza figli la base e\' il solo lordo e i due calcolatori coincidono col motore', () => {
    expect(getWithholdingRate(60000, 'single', 0, 2026)).toBe(official('R0', 60000));
    expect(estimateSwissWithholding(60000, false, 0, 2026)).toBe(official('R0', 60000));
    const r = calculateSimulation({ ...DEFAULT_INPUTS, annualIncomeCHF: 60000, children: 1, maritalStatus: 'SINGLE', spouseWorks: false, frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM' } as never);
    const line = r.itResident.breakdown.find((b) => b.label.startsWith('calc.sourceCHPartial|'))!;
    expect(-line.amount).toBeCloseTo(62580 * getWithholdingRate(60000, 'single', 1, 2026), 6);
  });
});

describe('selezione dell’anno nel motore con assegni familiari', () => {
  it('seleziona H1 e U1 per anno su CHF 64.580 imponibili e usa il 2026 come default', () => {
    const inputs = {
      ...DEFAULT_INPUTS,
      annualIncomeCHF: 62000,
      children: 1,
      maritalStatus: 'SINGLE',
      spouseWorks: false,
      frontierWorkerType: 'NEW',
      distanceZone: 'WITHIN_20KM',
    } as const;

    const result2026 = calculateSimulation({ ...inputs, ticinoWithholdingTaxYear: 2026 });
    const result2027 = calculateSimulation({ ...inputs, ticinoWithholdingTaxYear: 2027 });
    const withholding2026 = result2026.itResident.breakdown.find((line) => line.label === 'calc.sourceCHPartial|U1');
    const withholding2027 = result2027.itResident.breakdown.find((line) => line.label === 'calc.sourceCHPartial|U1');

    // Record AFC H1N e U1N sul mese medio di CHF 64.580 / 12, assegni inclusi.
    expect(result2026.chResident.taxes).toBeCloseTo(64580 * 0.029, 6);
    expect(withholding2026?.amount).toBeCloseTo(-64580 * 0.023, 6);
    expect(result2027.chResident.taxes).toBeCloseTo(64580 * 0.030, 6);
    expect(withholding2027?.amount).toBeCloseTo(-64580 * 0.032, 6);
    expect(calculateSimulation(inputs)).toEqual(result2026);
  });
});
