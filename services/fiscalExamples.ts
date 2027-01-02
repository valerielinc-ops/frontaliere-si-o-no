import { calculateSimulation } from './calculationService';
import { DEFAULT_INPUTS } from '../constants';
import { federal as federal2026 } from '../data/pension-parameters/2026.json';
import { federal as federal2027 } from '../data/pension-parameters/2027.json';
import type { TicinoWithholdingTaxYear } from './ticinoTariffYear';

/**
 * Anno di tariffa, IRPEF e contributi degli esempi, scritto nella tabella e nelle FAQ.
 * Quando cambia va rigenerato `data/fiscal-examples.json` (`scripts/update-fiscal-examples.ts`).
 */
export const FISCAL_EXAMPLES_YEAR: TicinoWithholdingTaxYear = 2027;

const PENSION = { 2026: federal2026, 2027: federal2027 };

/**
 * Cambio fisso degli esempi: la tabella delle pagine cita sempre lo stesso valore,
 * indipendente dallo snapshot giornaliero (e lo scrive accanto alle cifre).
 */
export const FISCAL_EXAMPLES_FX = 1.0841;

/** Ipotesi comuni agli otto profili (le stesse che le pagine scrivono sotto la tabella). */
export const FISCAL_EXAMPLES_AGE = 30;

export type FiscalExampleId =
  | 'single-40'
  | 'single-60'
  | 'single-80'
  | 'single-100'
  | 'married-single-income-80'
  | 'married-dual-income-2kids-80'
  | 'married-single-income-2kids-80'
  | 'lone-parent-1kid-60';

export interface FiscalExampleProfile {
  readonly id: FiscalExampleId;
  readonly grossCHF: number;
  readonly maritalStatus: 'SINGLE' | 'MARRIED';
  readonly children: number;
  readonly spouseWorks: boolean;
}

export const FISCAL_EXAMPLE_PROFILES: ReadonlyArray<FiscalExampleProfile> = [
  { id: 'single-40', grossCHF: 40000, maritalStatus: 'SINGLE', children: 0, spouseWorks: false },
  { id: 'single-60', grossCHF: 60000, maritalStatus: 'SINGLE', children: 0, spouseWorks: false },
  { id: 'single-80', grossCHF: 80000, maritalStatus: 'SINGLE', children: 0, spouseWorks: false },
  { id: 'single-100', grossCHF: 100000, maritalStatus: 'SINGLE', children: 0, spouseWorks: false },
  { id: 'married-single-income-80', grossCHF: 80000, maritalStatus: 'MARRIED', children: 0, spouseWorks: false },
  { id: 'married-dual-income-2kids-80', grossCHF: 80000, maritalStatus: 'MARRIED', children: 2, spouseWorks: true },
  { id: 'married-single-income-2kids-80', grossCHF: 80000, maritalStatus: 'MARRIED', children: 2, spouseWorks: false },
  { id: 'lone-parent-1kid-60', grossCHF: 60000, maritalStatus: 'SINGLE', children: 1, spouseWorks: false },
];

export interface FiscalExampleRow extends FiscalExampleProfile {
  /** Codice della tariffa AFC applicata (R0, S0, T2, U1...). */
  readonly tariff: string;
  /** Imposta alla fonte svizzera annua (CHF) letta nella tariffa. */
  readonly sourceTaxCHF: number;
  readonly netAnnualCHF: number;
  readonly netAnnualEUR: number;
}

/**
 * Otto profili «lordo CHF -> netto annuo» calcolati dal motore: nuovo frontaliere
 * entro 20 km, 30 anni, 12 mensilita', nessun premio sanitario ne' spesa, figli
 * minorenni. Nessuna cifra e' scritta a mano: le pagine citano queste righe.
 */
export function buildFiscalExamples(
  year: TicinoWithholdingTaxYear = FISCAL_EXAMPLES_YEAR,
  fx: number = FISCAL_EXAMPLES_FX,
): FiscalExampleRow[] {
  const pension = PENSION[year];
  return FISCAL_EXAMPLE_PROFILES.map((profile) => {
    const result = calculateSimulation({
      ...DEFAULT_INPUTS,
      ticinoWithholdingTaxYear: year,
      avsRate: pension.contributions.employeePct / 100,
      acRate: pension.unemployment.employeePct / 100,
      unemploymentSalaryCapCHF: pension.unemployment.salaryCapCHF,
      lppSalaryLimits: pension.lpp,
      annualIncomeCHF: profile.grossCHF,
      healthInsuranceCHF: 0,
      maritalStatus: profile.maritalStatus,
      children: profile.children,
      spouseWorks: profile.spouseWorks,
      age: FISCAL_EXAMPLES_AGE,
      frontierWorkerType: 'NEW',
      distanceZone: 'WITHIN_20KM',
      customExchangeRate: fx,
    });
    const net = result.itResident.netIncomeAnnual;
    const source = result.itResident.breakdown.find((item) => item.label.startsWith('calc.sourceCHPartial|'));
    return {
      ...profile,
      tariff: source ? source.label.split('|')[1] : '',
      sourceTaxCHF: source ? -source.amount : 0,
      netAnnualCHF: net,
      netAnnualEUR: net * fx,
    };
  });
}
