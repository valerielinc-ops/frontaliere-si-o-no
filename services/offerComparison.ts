import { DEFAULT_INPUTS } from '../constants';
import { calculateItalianFrontierTax, calculateSimulation } from './calculationService';
import { withOtherParentDefault } from './calculatorHousehold';
import { CANTON_CODES } from './cantonList';
import { TI_WITHHOLDING_TARIFF_YEAR, type TicinoWithholdingTaxYear } from './ticinoTariffYear';
import type { SimulationInputs } from '../types';

export type OfferTaxProfile = Pick<typeof DEFAULT_INPUTS, 'age' | 'children' | 'spouseWorks'> & {
  maritalStatus: 'SINGLE' | 'MARRIED';
  frontierWorkerType: 'OLD' | 'NEW';
  distanceZone: 'WITHIN_20KM' | 'OVER_20KM';
  itAddizionaleRate: number;
};

export interface ComparedJob {
  country: 'IT' | 'CH';
  canton: string;
  company: string;
  salary: number;
  distanceKm: number;
  travelMinutes: number;
  remoteDays: number;
  tollsEUR: number;
  parking: number;
  dailyMeal: number;
  monthlyBenefits: number;
}

export const MAX_OFFER_SALARY = 10_000_000;

export function readOfferPrefill(search: string, hash: string): Partial<Pick<ComparedJob, 'salary' | 'canton' | 'company'>> {
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));
  const read = <T>(key: string, validate: (value: string) => T | undefined) =>
    validate(fragment.get(key) ?? '') ?? validate(query.get(key) ?? '');
  const salary = read('salary', value => {
    const amount = Number(value);
    return /^\d+(?:\.\d{1,2})?$/.test(value) && amount > 0 && amount <= MAX_OFFER_SALARY ? amount : undefined;
  });
  const canton = read('canton', value => {
    const code = value.trim().toUpperCase();
    return CANTON_CODES.includes(code) ? code : undefined;
  });
  const company = read('company', value => {
    const name = value.trim();
    return name && name.length <= 120 && !/[\x00-\x1f\x7f]/.test(name) ? name : undefined;
  });
  return { ...(salary !== undefined && { salary }), ...(canton && { canton }), ...(company && { company }) };
}

// IVS ordinaria FPLD, quota dipendente: INPS, messaggio n. 4623 del
// 15 marzo 2013, allegato 1 (tabelle delle aliquote per i dipendenti).
const INPS_EMPLOYEE_RATE = 0.0919;
// INPS, circolare n. 6 del 30 gennaio 2026: prima fascia e massimale applicabile
// ai lavoratori soggetti al sistema contributivo senza anzianità al 31/12/1995.
const INPS_FIRST_BAND_EUR = 56_224;
const INPS_CAP_EUR = 122_295;

function italianAnnualNet(salary: number, profile: OfferTaxProfile, taxYear: TicinoWithholdingTaxYear): number {
  const pensionable = Math.min(salary, INPS_CAP_EUR);
  const contributions = pensionable * INPS_EMPLOYEE_RATE + Math.max(0, pensionable - INPS_FIRST_BAND_EUR) * 0.01;
  const taxable = salary - contributions;
  const tax = calculateItalianFrontierTax({
    ...profile,
    taxableBaseEUR: taxable,
    paidSourceTaxEUR: 0,
    grossForeignIncomeEUR: 0,
    addizionaleEUR: taxable * profile.itAddizionaleRate,
    taxYear,
  });
  // Legge 207/2024, art. 1 c. 4–5: somma esente per dipendenti con reddito fino a 20.000 €.
  const credit = taxable <= 8_500 ? 0.071 : taxable <= 15_000 ? 0.053 : taxable <= 20_000 ? 0.048 : 0;
  // D.L. 3/2020, art. 1, come modificato dalla legge 207/2024, art. 1 c. 3.
  const integrative = taxable <= 15_000 && tax.irpefGrossEUR > tax.workDeductionEUR - 75 ? 1_200 : 0;
  return taxable - tax.totalEUR + taxable * credit + integrative;
}

export function compareJob(
  job: ComparedJob,
  profile: OfferTaxProfile,
  exchangeRate: number, // EUR per CHF
  litresPer100Km: number,
  fuelPriceEUR: number | null,
  taxYear: TicinoWithholdingTaxYear = TI_WITHHOLDING_TARIFF_YEAR,
) {
  const outsideAgreement = job.country === 'CH' && !['TI', 'GR', 'VS'].includes(job.canton);
  const unsupportedCanton = job.country === 'CH' && job.canton !== 'TI';
  const currencyRate = job.country === 'CH' ? exchangeRate : 1;
  let netEUR: number | null = null;
  // Vero quando l'assegno svizzero resta fuori dal netto (l'altro genitore lavora in Italia).
  let allowancePending = false;
  if (!unsupportedCanton) {
    if (job.salary === 0) netEUR = 0;
    else if (job.country === 'IT') netEUR = italianAnnualNet(job.salary, profile, taxYear) / 12;
    else {
      const inputs = withOtherParentDefault<SimulationInputs>({
        ...DEFAULT_INPUTS,
        ...profile,
        annualIncomeCHF: job.salary,
        customExchangeRate: exchangeRate,
        ticinoWithholdingTaxYear: taxYear,
      });
      allowancePending = inputs.otherParentWork === 'IT';
      const result = calculateSimulation(inputs);
      // Il confronto fra offerte tiene fuori l'assegno quando la ripartizione e' incerta:
      // il netto italiano di confronto non contiene l'assegno unico.
      const excludedCHF = allowancePending ? result.itResident.familyAllowance / result.monthsBasis : 0;
      netEUR = (result.itResident.netIncomeMonthly - excludedCHF) * exchangeRate;
    }
  }

  const officeDays = 20 * (1 - job.remoteDays / 5);
  const litres = job.distanceKm * 2 * officeDays * litresPer100Km / 100;
  const commuteEUR = litres > 0 && fuelPriceEUR === null ? null : litres * (fuelPriceEUR ?? 0) + job.tollsEUR * officeDays;
  const parkingEUR = job.parking * currencyRate;
  const benefitsEUR = (job.monthlyBenefits + job.dailyMeal * officeDays) * currencyRate;
  return {
    netEUR, commuteEUR, parkingEUR, benefitsEUR, outsideAgreement, unsupportedCanton, allowancePending,
    travelHours: job.travelMinutes * 2 * officeDays / 60,
    remainingEUR: netEUR === null || commuteEUR === null ? null : netEUR - commuteEUR - parkingEUR + benefitsEUR,
  };
}
