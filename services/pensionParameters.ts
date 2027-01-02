import { federal as federal2026, year as year2026 } from '../data/pension-parameters/2026.json';
import { federal as federal2027, year as year2027 } from '../data/pension-parameters/2027.json';
import { federal as federalLatest, year as yearLatest } from '../data/pension-parameters/latest.json';
import { formatPensionCopy, pensionEditionForDate, renderPensionContent } from './pensionYear.mjs';

// Use named imports so the browser bundles only federal data.
const editions = [
  { year: yearLatest, federal: federalLatest },
  { year: year2027, federal: federal2027 },
  { year: year2026, federal: federal2026 },
];

export function pensionParametersForDate(now?: Date) {
  return pensionEditionForDate(editions, now);
}

const edition = pensionParametersForDate();
const { federal, year } = edition;

export const currentPensionCopy = (copy: string) => formatPensionCopy(copy, edition);
export const currentPensionContent = <T>(content: T): T => renderPensionContent(content, currentPensionCopy);

/** Anno per cui le fonti dichiarano validi i parametri («Stand am 1. Januar»). */
export const PENSION_PARAMETERS_YEAR: number = year;

/** Rendita AVS di vecchiaia mensile a scala completa (44 anni), minima e massima. */
export const AVS_MIN_MONTHLY_CHF: number = federal.avs.minMonthlyCHF;
export const AVS_MAX_MONTHLY_CHF: number = federal.avs.maxMonthlyCHF;
export const AVS_FULL_CONTRIBUTION_YEARS: number = federal.avs.fullContributionYears;
/** Anno dell'opuscolo 2.01 da cui vengono le aliquote AVS/AI/IPG. */
export const AVS_CONTRIBUTIONS_YEAR: number = federal.contributions.asOf;

/** Previdenza professionale obbligatoria (LPP). */
export const LPP_ENTRY_THRESHOLD_CHF: number = federal.lpp.entryThresholdCHF;
export const LPP_COORDINATION_DEDUCTION_CHF: number = federal.lpp.coordinationDeductionCHF;
export const LPP_MIN_COORDINATED_SALARY_CHF: number = federal.lpp.minCoordinatedSalaryCHF;
export const LPP_MAX_INSURED_SALARY_CHF: number = federal.lpp.maxInsuredSalaryCHF;
/** Published minimum rate; it can be future-effective, so pair it with the year below. */
export const LPP_MIN_INTEREST_RATE: number = federal.lpp.minInterestRatePct / 100;
export const LPP_MIN_INTEREST_RATE_EFFECTIVE_YEAR: number = federal.lpp.minInterestRateSince;
export const LPP_MIN_CONVERSION_RATE: number = federal.lpp.minConversionRatePct / 100;

/** Massimali annui deducibili del pilastro 3a. */
export const PILLAR_3A_MAX_WITH_LPP_CHF: number = federal.pillar3a.maxWithLppCHF;
export const PILLAR_3A_MAX_WITHOUT_LPP_CHF: number = federal.pillar3a.maxWithoutLppCHF;

/**
 * Salario coordinato LPP (art. 8 LPP), il MINIMO LEGALE: salario annuo limitato
 * al massimo assicurato meno la deduzione di coordinamento, con il minimo
 * coordinato; zero se il salario annuo non supera la soglia d'ingresso (art. 7).
 * Molte casse pensioni assicurano di piu' del minimo legale: la quota calcolata
 * qui e' una stima prudente, non il valore della cassa del singolo lavoratore.
 * Fonte dei valori: UFAS (cifre 2026: 22'680 / 26'460 / 3'780 / 90'720).
 */
export type LppSalaryLimits = Pick<typeof federal.lpp,
  'entryThresholdCHF' | 'maxInsuredSalaryCHF' | 'coordinationDeductionCHF' | 'minCoordinatedSalaryCHF'
>;

export function lppCoordinatedSalaryCHF(grossAnnualCHF: number, limits: LppSalaryLimits = federal.lpp): number {
  if (!(grossAnnualCHF > limits.entryThresholdCHF)) return 0;
  const insured = Math.min(grossAnnualCHF, limits.maxInsuredSalaryCHF);
  return Math.max(insured - limits.coordinationDeductionCHF, limits.minCoordinatedSalaryCHF);
}

/** Aliquote del dipendente (quota al 50% della bonifica di vecchiaia) per fascia d'eta'. */
export interface LppEmployeeAgeRates {
  lppRate25_34: number;
  lppRate35_44: number;
  lppRate45_54: number;
  lppRate55_plus: number;
}

/** Aliquota del dipendente per eta': sotto i 25 anni nessuna bonifica di vecchiaia. */
export function lppEmployeeRateForAge(age: number, rates: LppEmployeeAgeRates): number {
  if (!(age >= 25)) return 0;
  if (age <= 34) return rates.lppRate25_34;
  if (age <= 44) return rates.lppRate35_44;
  if (age <= 54) return rates.lppRate45_54;
  return rates.lppRate55_plus;
}

/**
 * Contributo LPP annuo del dipendente: aliquota per eta' x salario coordinato.
 * UNICA funzione per motore (`calculateSimulation`, municipale, stagionale) e
 * `PayslipSimulator`: i due devono dare lo stesso valore.
 */
export function lppEmployeeContributionCHF(grossAnnualCHF: number, age: number, rates: LppEmployeeAgeRates, limits?: LppSalaryLimits): number {
  return lppCoordinatedSalaryCHF(grossAnnualCHF, limits) * lppEmployeeRateForAge(age, rates);
}
