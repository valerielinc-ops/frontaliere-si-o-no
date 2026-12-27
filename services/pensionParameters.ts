/**
 * Parametri previdenziali svizzeri in vigore.
 *
 * Gli importi AVS/LPP/3a vengono da `pensionAmounts.mjs`, per l'anno della data
 * di Europe/Zurich: il 1° gennaio passano da soli al nuovo anno, anche se il
 * dataset non e' ancora stato riscaricato, e un dataset nuovo non li anticipa.
 * Il dataset ufficiale `data/pension-parameters/latest.json` (prodotto da
 * scripts/fetch-pension-parameters.mjs, workflow update-pension-parameters.yml)
 * da' gli anni successivi all'ultimo in tabella, i parametri che non cambiano
 * (anni di contribuzione, aliquota di conversione) e la verifica della tabella
 * (tests/pension-parameters.test.ts).
 *
 * E' la fonte delle cifre AVS/LPP/3a usate dai simulatori (aliquote AVS/AD e
 * massimale AD stanno in constants.ts, che e' nel grafo dei build-plugin, e
 * un test le blocca a questo stesso dataset). Prima ogni componente aveva il
 * suo literal e la rendita AVS massima e' rimasta a 2'450 CHF (valore 2024)
 * anche dopo l'adeguamento del 2025 a 2'520.
 *
 * Import con nome: Vite fa tree-shaking delle chiavi JSON, quindi nel bundle
 * entra solo il blocco `federal` (non le schede cantonali).
 */
import { federal, year } from '../data/pension-parameters/latest.json';
import { currentPensionYear, LAST_PENSION_AMOUNTS_YEAR, PENSION_AMOUNTS } from './pensionAmounts.mjs';

/**
 * Anno degli importi per un calcolo fatto con la tariffa `taxYear`: mai oltre
 * l'anno in vigore, mai oltre quello della tariffa dichiarata dalla pagina.
 */
export function pensionAmountsYear(taxYear: number = currentPensionYear()): 2026 | 2027 {
  return taxYear >= 2027 && currentPensionYear() === 2027 ? 2027 : 2026;
}

/** Il dataset ha superato la tabella: comanda lui. */
const datasetIsNewer: boolean = year > LAST_PENSION_AMOUNTS_YEAR;

function amountsFor(amountsYear: 2026 | 2027) {
  if (!datasetIsNewer || amountsYear === 2026) return PENSION_AMOUNTS[amountsYear];
  return {
    avsMin: federal.avs.minMonthlyCHF,
    avsMax: federal.avs.maxMonthlyCHF,
    lppEntry: federal.lpp.entryThresholdCHF,
    lppDeduction: federal.lpp.coordinationDeductionCHF,
    lppMinCoordinated: federal.lpp.minCoordinatedSalaryCHF,
    lppMaxSalary: federal.lpp.maxInsuredSalaryCHF,
    lppMinRatePct: federal.lpp.minInterestRatePct,
    lppMinRateSince: federal.lpp.minInterestRateSince,
    p3aWithLpp: federal.pillar3a.maxWithLppCHF,
    p3aWithoutLpp: federal.pillar3a.maxWithoutLppCHF,
  };
}

const current = amountsFor(pensionAmountsYear());

/** Anno per cui le fonti dichiarano validi i parametri («Stand am 1. Januar»). */
export const PENSION_PARAMETERS_YEAR: number = datasetIsNewer ? year : pensionAmountsYear();

/** Rendita AVS di vecchiaia mensile a scala completa (44 anni), minima e massima. */
export const AVS_MIN_MONTHLY_CHF: number = current.avsMin;
export const AVS_MAX_MONTHLY_CHF: number = current.avsMax;
export const AVS_FULL_CONTRIBUTION_YEARS: number = federal.avs.fullContributionYears;

/** Previdenza professionale obbligatoria (LPP). */
export const LPP_ENTRY_THRESHOLD_CHF: number = current.lppEntry;
export const LPP_COORDINATION_DEDUCTION_CHF: number = current.lppDeduction;
export const LPP_MIN_COORDINATED_SALARY_CHF: number = current.lppMinCoordinated;
export const LPP_MAX_INSURED_SALARY_CHF: number = current.lppMaxSalary;
/** Published minimum rate; it can be future-effective, so pair it with the year below. */
export const LPP_MIN_INTEREST_RATE: number = current.lppMinRatePct / 100;
export const LPP_MIN_INTEREST_RATE_EFFECTIVE_YEAR: number = current.lppMinRateSince;
export const LPP_MIN_CONVERSION_RATE: number = federal.lpp.minConversionRatePct / 100;

/** Massimali annui deducibili del pilastro 3a. */
export const PILLAR_3A_MAX_WITH_LPP_CHF: number = current.p3aWithLpp;
export const PILLAR_3A_MAX_WITHOUT_LPP_CHF: number = current.p3aWithoutLpp;

/**
 * Salario coordinato LPP (art. 8 LPP), il MINIMO LEGALE: salario annuo limitato
 * al massimo assicurato meno la deduzione di coordinamento, con il minimo
 * coordinato; zero se il salario annuo non supera la soglia d'ingresso (art. 7).
 * Molte casse pensioni assicurano di piu' del minimo legale: la quota calcolata
 * qui e' una stima prudente, non il valore della cassa del singolo lavoratore.
 * `taxYear` e' l'anno di tariffa del calcolo: una pagina che dichiara il 2026
 * resta sugli importi 2026.
 */
export function lppCoordinatedSalaryCHF(grossAnnualCHF: number, taxYear?: number): number {
  const amounts = amountsFor(pensionAmountsYear(taxYear));
  if (!(grossAnnualCHF > amounts.lppEntry)) return 0;
  const insured = Math.min(grossAnnualCHF, amounts.lppMaxSalary);
  return Math.max(insured - amounts.lppDeduction, amounts.lppMinCoordinated);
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
export function lppEmployeeContributionCHF(grossAnnualCHF: number, age: number, rates: LppEmployeeAgeRates, taxYear?: number): number {
  return lppCoordinatedSalaryCHF(grossAnnualCHF, taxYear) * lppEmployeeRateForAge(age, rates);
}
