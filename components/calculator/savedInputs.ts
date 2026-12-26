/**
 * Dati del calcolatore ricordati solo in questo browser. Si salvano le sole
 * differenze dai valori iniziali, cosi' un'aliquota aggiornata dal sito non
 * resta coperta da una copia vecchia. Il cambio non si salva: e' del giorno.
 */
import { DEFAULT_INPUTS } from '@/constants';
import { readBestEffortLocalStorage, writeBestEffortLocalStorage } from '@/services/storageAvailability';
import type { ExpenseItem, SimulationInputs } from '@/types';

export const SAVED_INPUTS_KEY = 'calc_inputs_v1';

const ENUMS: Partial<Record<keyof SimulationInputs, readonly string[]>> = {
  frontierWorkerType: ['NEW', 'OLD'],
  distanceZone: ['WITHIN_20KM', 'OVER_20KM'],
  maritalStatus: ['SINGLE', 'MARRIED', 'DIVORCED', 'WIDOWED'],
  otherParentWork: ['NONE', 'IT', 'CH'],
};

const KEYS = [...Object.keys(DEFAULT_INPUTS), 'otherParentWork']
  .filter((key) => key !== 'customExchangeRate') as (keyof SimulationInputs)[];

function isExpense(item: unknown): item is ExpenseItem {
  const expense = item as Partial<ExpenseItem> | null;
  return !!expense && typeof expense.id === 'string' && typeof expense.label === 'string'
    && Number.isFinite(expense.amount) && (expense.frequency === 'MONTHLY' || expense.frequency === 'ANNUAL');
}

function isValid(key: keyof SimulationInputs, value: unknown): boolean {
  const allowed = ENUMS[key];
  if (allowed) return allowed.includes(value as string);
  if (key === 'expensesCH' || key === 'expensesIT') return Array.isArray(value) && value.every(isExpense);
  if (typeof value === 'number') return typeof DEFAULT_INPUTS[key as keyof typeof DEFAULT_INPUTS] === 'number' && Number.isFinite(value) && value >= 0;
  return typeof value === 'boolean' && typeof DEFAULT_INPUTS[key as keyof typeof DEFAULT_INPUTS] === 'boolean';
}

/** Le sole voci che la persona ha cambiato rispetto ai valori iniziali. */
export function savedDelta(inputs: SimulationInputs): Partial<SimulationInputs> {
  const delta: Record<string, unknown> = {};
  for (const key of KEYS) {
    const value = inputs[key];
    if (value === undefined) continue;
    if (JSON.stringify(value) === JSON.stringify(DEFAULT_INPUTS[key as keyof typeof DEFAULT_INPUTS])) continue;
    delta[key] = value;
  }
  return delta as Partial<SimulationInputs>;
}

export function writeSavedInputs(inputs: SimulationInputs): void {
  writeBestEffortLocalStorage(SAVED_INPUTS_KEY, JSON.stringify(savedDelta(inputs)));
}

export function readSavedInputs(): Partial<SimulationInputs> {
  try {
    const stored: unknown = JSON.parse(readBestEffortLocalStorage(SAVED_INPUTS_KEY) || '{}');
    if (!stored || typeof stored !== 'object') return {};
    const restored: Record<string, unknown> = {};
    for (const key of KEYS) {
      const value = (stored as Record<string, unknown>)[key];
      if (value !== undefined && isValid(key, value)) restored[key] = value;
    }
    return restored as Partial<SimulationInputs>;
  } catch {
    return {};
  }
}
