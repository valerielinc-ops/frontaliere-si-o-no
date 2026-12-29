import type { TicinoWithholdingTaxYear } from './ticinoTariffYear';

/** Annual (12 worked months) simulation under DM 14 November 2025, art. 1.
 * This is the frontier-worker contribution, not voluntary SSN registration.
 * Eligibility and the effective regional rate must be checked separately.
 */
export const FRONTIER_SSN_MIN_RATE = 3;
export const FRONTIER_SSN_MAX_RATE = 6;
const ANNUAL_MIN_EUR = 30 * 12;
const ANNUAL_MAX_EUR = 200 * 12;

/**
 * Dal 2027 la quota non dipende piu' dal salario: importo fisso deciso dalla Regione
 * fra 30 e 150 EUR al mese (legge di bilancio 2027, approvata il 29/12/2026). I
 * familiari a carico (fino a 50 EUR al mese) non sono nella stima.
 */
export const FRONTIER_SSN_FIXED_MIN_EUR = 30;
export const FRONTIER_SSN_FIXED_MAX_EUR = 150;
export const isFrontierSsnFixed = (year: TicinoWithholdingTaxYear): boolean => year >= 2027;

export function normalizeFrontierSsnMonthlyEUR(monthlyEUR: number | undefined): number {
  const amount = monthlyEUR !== undefined && Number.isFinite(monthlyEUR) ? monthlyEUR : FRONTIER_SSN_FIXED_MIN_EUR;
  return Math.max(FRONTIER_SSN_FIXED_MIN_EUR, Math.min(FRONTIER_SSN_FIXED_MAX_EUR, amount));
}

export function normalizeFrontierSsnRate(ratePercent: number): number {
  const rate = Number.isFinite(ratePercent) ? ratePercent : FRONTIER_SSN_MIN_RATE;
  return Math.max(FRONTIER_SSN_MIN_RATE, Math.min(FRONTIER_SSN_MAX_RATE, rate));
}

export function estimateAnnualFrontierSsnEUR(netSalaryEUR: number, ratePercent: number): number {
  return Math.max(ANNUAL_MIN_EUR, Math.min(ANNUAL_MAX_EUR, netSalaryEUR * normalizeFrontierSsnRate(ratePercent) / 100));
}

export function compareFrontierSsnWithLamal(netSalaryCHF: number, lamalAnnualCHF: number, eurPerCHF: number, year: TicinoWithholdingTaxYear) {
  const fixed = isFrontierSsnFixed(year);
  const ssnMin = (fixed ? FRONTIER_SSN_FIXED_MIN_EUR * 12 : estimateAnnualFrontierSsnEUR(netSalaryCHF * eurPerCHF, FRONTIER_SSN_MIN_RATE)) / eurPerCHF;
  const ssnMax = (fixed ? FRONTIER_SSN_FIXED_MAX_EUR * 12 : estimateAnnualFrontierSsnEUR(netSalaryCHF * eurPerCHF, FRONTIER_SSN_MAX_RATE)) / eurPerCHF;
  const verdict: 'lamal' | 'ssn' | 'depends' = lamalAnnualCHF <= ssnMin ? 'lamal' : lamalAnnualCHF >= ssnMax ? 'ssn' : 'depends';
  // Only an interior crossing changes which option is cheaper. At a capped/floored
  // boundary the same option remains no more expensive throughout the interval.
  const breakevenPct = verdict === 'depends' && !fixed ? lamalAnnualCHF / netSalaryCHF * 100 : null;
  /** Importo mensile deciso dalla Regione a cui i due costi si equivalgono (dal 2027). */
  const breakevenMonthlyEUR = verdict === 'depends' && fixed ? lamalAnnualCHF * eurPerCHF / 12 : null;
  const saving = verdict === 'lamal' ? ssnMin - lamalAnnualCHF : verdict === 'ssn' ? lamalAnnualCHF - ssnMax : 0;
  return { ssnMin, ssnMax, verdict, breakevenPct, breakevenMonthlyEUR, saving };
}
