import { describe, expect, it } from 'vitest';

import { profileToSimInputs } from '../components/pages/UserProfile';
import { DEFAULT_INPUTS, FRANCHIGIA_NUOVI_FRONTALIERI } from '../constants';
import { MUNICIPALITIES } from '../data/municipalities';
import { calculateSimulation } from '../services/calculationService';
import type { SimulationInputs } from '../types';

// Agenzia delle Entrate, circ. 25/E del 18/8/2023, parte II, par. 2.4.1: se il comune
// dista piu' di 20 km si applica l'art. 15 della Convenzione, non l'art. 1
// dell'Accordo 1974. Franchigia di 10.000 EUR dal 2024: par. 2.4.4.
const simulate = (overrides: Partial<SimulationInputs>) =>
  calculateSimulation({ ...DEFAULT_INPUTS, ...overrides }).itResident;

const PROFILES: Partial<SimulationInputs>[] = [
  { annualIncomeCHF: 45_000 },
  { annualIncomeCHF: 80_000 },
  { annualIncomeCHF: 80_000, maritalStatus: 'MARRIED', spouseWorks: false, children: 2, familyMembers: 4, childrenAges: [22, 8] },
  { annualIncomeCHF: 150_000, age: 56 },
];

describe('vecchio frontaliere oltre 20 km', () => {
  it.each(PROFILES)('ha gli stessi importi del nuovo frontaliere oltre 20 km: %o', (profile) => {
    const old = simulate({ ...profile, frontierWorkerType: 'OLD', distanceZone: 'OVER_20KM' });
    const next = simulate({ ...profile, frontierWorkerType: 'NEW', distanceZone: 'OVER_20KM' });

    expect(old.taxes).toBe(next.taxes);
    expect(old.netIncomeAnnual).toBe(next.netIncomeAnnual);
    expect(old.swissNetIncomeMonthlyCHF).toBe(next.swissNetIncomeMonthlyCHF);
    expect(old.details.irpefDetails).toEqual(next.details.irpefDetails);
    expect(old.details.franchigiaEUR).toBe(FRANCHIGIA_NUOVI_FRONTALIERI);
    expect(old.breakdown.map(({ label, amount }) => [label, amount]))
      .toEqual(next.breakdown.map(({ label, amount }) => [label, amount]));
  });

  it('dichiara il proprio regime e non la tassazione esclusiva', () => {
    const { details } = simulate({ frontierWorkerType: 'OLD', distanceZone: 'OVER_20KM' });
    expect(details.regime).toBe('calc.regime.oldFrontierOver20km');
    expect(details.notes).toEqual(['calc.regime.oldFrontierOver20km', 'calc.notes.concurrentTax', 'calc.notes.franchiseApplied']);
  });

  it('non applica il contributo SSN del regime transitorio', () => {
    const over = { frontierWorkerType: 'OLD', distanceZone: 'OVER_20KM' } as const;
    expect(simulate({ ...over, enableOldFrontierHealthTax: true }).netIncomeAnnual).toBe(simulate(over).netIncomeAnnual);
  });

  it('entro 20 km resta la sola imposta svizzera', () => {
    const old = simulate({ annualIncomeCHF: 80_000, frontierWorkerType: 'OLD', distanceZone: 'WITHIN_20KM' });
    expect(old.details.regime).toBe('calc.regime.oldFrontier');
    expect(old.details.notes).toEqual(['calc.notes.exclusiveTax']);
    expect(old.details.irpefDetails).toBeUndefined();
    expect(old.breakdown.map(({ label }) => label)).not.toContain('calc.irpefBalance');
    const over = simulate({ annualIncomeCHF: 80_000, frontierWorkerType: 'OLD', distanceZone: 'OVER_20KM' });
    expect(over.netIncomeAnnual).toBeLessThan(old.netIncomeAnnual);
  });
});

describe('comune del profilo', () => {
  it('ogni comune dell’elenco ufficiale vale «entro 20 km», anche con il centro piu lontano', () => {
    const far = MUNICIPALITIES.find(({ distanceKm }) => distanceKm > 20)!;
    expect(profileToSimInputs({ municipality: far.name } as Parameters<typeof profileToSimInputs>[0]).distanceZone).toBe('WITHIN_20KM');
  });
});
