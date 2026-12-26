/**
 * Quando il calcolatore puo' dire «meglio vivere in…». Senza l'affitto in
 * Svizzera il confronto e' sbilanciato: chi si trasferisce la casa la paga di
 * sicuro, mentre in Italia la spesa puo' anche essere zero (casa di proprieta').
 */
import type { SimulationInputs } from '@/types';

/** Voci preimpostate (la chiave di traduzione resta l'etichetta) e voci scritte a mano. */
const HOUSING_PRESET = /^expenses\.ch\.rent/;
const HOUSING_TEXT = /\b(affitto|mutuo|pigione|rent|mortgage|miete|mietzins|hypothek|loyer|hypoth[eè]que)\b/i;

export type VerdictState = 'noSalary' | 'beforeHousing' | 'ready';

export function hasSwissHousingCost(inputs: Partial<Pick<SimulationInputs, 'expensesCH'>>): boolean {
  return (inputs.expensesCH ?? []).some(
    (expense) => expense.amount > 0 && (HOUSING_PRESET.test(expense.label) || HOUSING_TEXT.test(expense.label)),
  );
}

export function verdictState(inputs: Partial<Pick<SimulationInputs, 'annualIncomeCHF' | 'expensesCH'>>): VerdictState {
  if (!((inputs.annualIncomeCHF ?? 0) > 0)) return 'noSalary';
  return hasSwissHousingCost(inputs) ? 'ready' : 'beforeHousing';
}
