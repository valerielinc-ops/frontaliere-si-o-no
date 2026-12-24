import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DENSE_LEDE, FAQS, netScenario, TOP_CANTONS } from '@/build-plugins/frSalaireNetLandingPlugin';
import { DEFAULT_INPUTS } from '@/constants';
import { calculateSimulation } from '@/services/calculationService';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';

const source = readFileSync(resolve(__dirname, '..', 'build-plugins/frSalaireNetLandingPlugin.ts'), 'utf-8');
const fmt = (n: number) => Math.round(n).toLocaleString('fr-CH', { maximumFractionDigits: 0 });

describe('page FR du salaire net : les montants sont ceux du simulateur', () => {
  it.each([4500, 6000, 8000, 10000])('CHF %i brut par mois', (grossMonthly) => {
    const run = (frontierWorkerType: 'NEW' | 'OLD') => calculateSimulation({
      ...DEFAULT_INPUTS,
      annualIncomeCHF: grossMonthly * 12,
      frontierWorkerType,
      ticinoWithholdingTaxYear: defaultTicinoCalculatorTaxYear(),
    }).itResident;
    const scenario = netScenario(grossMonthly);
    expect(scenario.netAfterIrpef).toBe(Math.round(run('NEW').netIncomeMonthly));
    expect(scenario.oldWorkerNet).toBe(Math.round(run('OLD').netIncomeMonthly));
    // Un nouveau frontalier paie encore l'IRPEF après la fiche de paie.
    expect(scenario.netAfterIrpef).toBeLessThan(scenario.payslipNet);
  });

  it('la FAQ cite les montants calculés', () => {
    const mid = netScenario(6000);
    expect(FAQS[0].answer).toContain(fmt(mid.payslipNet));
    expect(FAQS[0].answer).toContain(fmt(mid.netAfterIrpef));
  });

  it('distingue résidents de France et d\'Italie, sans « accord 2026 » ni barème « dégressif »', () => {
    const taxes = FAQS[2].answer;
    expect(taxes).toContain('accord de 1983');
    expect(taxes).toContain('31 décembre 2018 et le 17 juillet 2023');
    expect(TOP_CANTONS.find((c) => c.name === 'Vaud')!.rule).toContain('imposé en France');
    expect(source).not.toMatch(/fiscal italo-suisse 2026|dégressif|\+45 %|8 800 €|engagés avant le 17 juillet/);
    expect(DENSE_LEDE.length).toBeLessThanOrEqual(120);
  });
});
