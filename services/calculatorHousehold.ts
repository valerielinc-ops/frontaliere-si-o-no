/**
 * Regole sul nucleo familiare del calcolatore. Stanno fuori dal motore
 * (`calculationService`, caricato a richiesta con le tariffe) perche' servono
 * anche allo stato iniziale, ai link condivisi e ai campi del modulo.
 */
import type { SimulationInputs } from '../types';

type Household = Pick<SimulationInputs, 'maritalStatus' | 'children' | 'spouseWorks' | 'familyMembers' | 'otherParentWork'>;
export type OtherParentWork = NonNullable<SimulationInputs['otherParentWork']>;

/** Componenti del nucleo ricavati da coniuge e figli. */
export function householdSize(inputs: Pick<Household, 'maritalStatus' | 'children'>): number {
  return 1 + (inputs.maritalStatus === 'MARRIED' ? 1 : 0) + Math.max(0, inputs.children || 0);
}

/**
 * Il nucleo segue coniuge e figli finche' la persona non lo modifica: se prima
 * del cambio coincideva con quello ricavato, resta ricavato. `explicit` dice che
 * il cambio porta un suo nucleo (campo modificato, preset, link).
 */
export function withDerivedHousehold<T extends Household>(
  previous: Household,
  next: T,
  explicit: boolean = next.familyMembers !== previous.familyMembers,
): T {
  if (explicit || previous.familyMembers !== householdSize(previous)) return next;
  const familyMembers = householdSize(next);
  return familyMembers === next.familyMembers ? next : { ...next, familyMembers };
}

/**
 * La domanda «Dove lavora l'altro genitore?» ha senso con figli, salvo per chi e'
 * vedovo o ha il coniuge che non lavora.
 */
export function asksOtherParentWork(inputs: Household): boolean {
  return inputs.children > 0
    && inputs.maritalStatus !== 'WIDOWED'
    && !(inputs.maritalStatus === 'MARRIED' && !inputs.spouseWorks);
}

/**
 * Risposta che vale per il calcolo. Senza risposta: con il coniuge che lavora si
 * assume «in Italia» (prudente: non promette l'assegno svizzero pieno), negli
 * altri casi «non lavora», cioe' il calcolo di prima.
 */
export function effectiveOtherParentWork(inputs: Household): OtherParentWork {
  if (!asksOtherParentWork(inputs)) return 'NONE';
  return inputs.otherParentWork ?? (inputs.maritalStatus === 'MARRIED' ? 'IT' : 'NONE');
}

/**
 * Lo passano i calcolatori interattivi al motore. Le pagine con esempi fissi non
 * lo passano: il motore resta com'era per loro. Dove la domanda non si pone i
 * dati restano invariati.
 */
export function withOtherParentDefault<T extends Household>(inputs: T): T {
  return asksOtherParentWork(inputs) ? { ...inputs, otherParentWork: effectiveOtherParentWork(inputs) } : inputs;
}
