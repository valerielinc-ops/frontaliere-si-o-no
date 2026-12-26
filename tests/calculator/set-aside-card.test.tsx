import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { DEFAULT_INPUTS } from '@/constants';
import { calculateSimulation } from '@/services/calculationService';
import SetAsideCard, { setAsidePlan, SET_ASIDE_FLAG } from '@/components/calculator/SetAsideCard';
import { PUBLIC_CONFIG_KEYS } from '../../functions/src/publicConfigKeys.js';

const getConfigValue = vi.fn<(key: string) => Promise<string>>();
vi.mock('@/services/firebase', () => ({ getConfigValue: (key: string) => getConfigValue(key) }));
vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({ t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${Object.values(params).join(' ')}` : key), locale: 'it' }),
}));

const inputs = { ...DEFAULT_INPUTS, annualIncomeCHF: 90_000 };
const result = calculateSimulation(inputs);

beforeEach(() => getConfigValue.mockReset());

describe('quanto mettere da parte', () => {
  it('usa i numeri del motore: busta meno imposta italiana, per ogni stipendio', () => {
    const plan = setAsidePlan(result)!;
    const taxEUR = result.itResident.details.irpefDetails!.finalNetTaxEUR;
    expect(plan.monthlyCHF).toBeCloseTo(taxEUR / result.exchangeRate / 12, 6);
    // Senza spese personali il netto dopo l'imposta e' quello del motore.
    expect(plan.realCHF).toBeCloseTo(result.itResident.netIncomeMonthly, 6);
    // Primo anno di versamento: saldo (addizionali comprese) piu' il 100% di acconto IRPEF.
    const irpefEUR = taxEUR - result.itResident.details.irpefDetails!.addizionaliEUR;
    expect(plan.juneEUR + plan.novemberEUR).toBeCloseTo(taxEUR + irpefEUR, 6);
    expect(plan.novemberEUR).toBeCloseTo(irpefEUR * 0.6, 6);
  });

  it('resta spento senza l’interruttore, che il browser può ricevere', async () => {
    getConfigValue.mockResolvedValue('false');
    const { container } = render(<SetAsideCard result={result} inputs={inputs} />);
    await vi.waitFor(() => expect(getConfigValue).toHaveBeenCalledWith(SET_ASIDE_FLAG));
    expect(container).toBeEmptyDOMElement();
    expect(PUBLIC_CONFIG_KEYS).toContain(SET_ASIDE_FLAG);
  });

  it('acceso, si vede ai nuovi frontalieri e non ai vecchi', async () => {
    getConfigValue.mockResolvedValue('true');
    const { rerender } = render(<SetAsideCard result={result} inputs={inputs} />);
    expect((await screen.findByTestId('set-aside-card')).textContent).toContain('setAside.firstYear ');
    rerender(<SetAsideCard result={result} inputs={{ ...inputs, frontierWorkerType: 'OLD' }} />);
    expect(screen.queryByTestId('set-aside-card')).toBeNull();
  });
});
