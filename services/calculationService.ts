import { estimateAnnualFrontierSsnEUR, isFrontierSsnFixed, normalizeFrontierSsnMonthlyEUR, normalizeFrontierSsnRate } from './frontierHealthContribution';
import { SimulationInputs, SimulationResult, TaxResult, TaxBreakdownItem, ExpenseItem } from '../types';
import { AC_SALARY_CAP_CHF, FRANCHIGIA_NUOVI_FRONTALIERI, SWISS_CHILD_ALLOWANCE_ANNUAL, LINKS, LOMBARDIA_ADDIZIONALE_REGIONALE, DEFAULT_TECH_PARAMS } from '../constants';
import { NASPI_AMOUNTS_BY_YEAR } from './naspiParameters';
import { lppEmployeeContributionCHF, lppEmployeeRateForAge, type LppSalaryLimits } from './pensionParameters';
import { hasTicinoTariffCode, TI_TARIFF_MAX_CHILDREN, TI_WITHHOLDING_TARIFF_YEAR, ticinoTariffCode, ticinoTariffRate, ticinoSourceTaxableIncomeCHF, type TicinoWithholdingTaxYear } from './withholdingTariffTi';
import { irpefSecondBracketLimitEUR } from './ticinoTariffYear';
export { defaultTicinoCalculatorTaxYear } from './ticinoTariffYear';
import { effectiveOtherParentWork } from './calculatorHousehold';
import { TICINO_CHILD_AVERAGE_PREMIUM_CHF } from './ticinoAveragePremium';

// --- Imposta alla fonte svizzera: tariffe ufficiali AFC (Ticino) ---
// Le aliquote NON si calcolano piu' da punti interpolati: stanno nella tariffa
// ufficiale (`services/withholdingTariffTi.ts`, dato in
// `data/withholding-tax/ti-<anno>.json`). I nuovi frontalieri entro 20 km usano le
// tariffe R/S/T/U, che incorporano gia' il tetto dell'80% dell'Accordo 2020
// art. 3 (non esiste piu' un fattore 0,8 da applicare in piu'); i figli sono
// gia' nel codice tariffa (A0..A5, H1..H5, ...), quindi nessuna riduzione per
// figlio va applicata a mano. La base soggetta e' lordo + assegni familiari.

/**
 * Aliquota di imposta alla fonte (frazione) e codice tariffa per un reddito
 * ANNUO soggetto (salario lordo + assegni familiari: l'aliquota si legge sul
 * mese medio, annuo / 12). `newFrontierWithin20km` seleziona R/S/T/U al posto di
 * A/B/C/H; `abroadOutsideAgreement` seleziona W/X/Y/Z dal 2027. Senza `year` vale il
 * 2026: i calcolatori passano `defaultTicinoCalculatorTaxYear()`.
 */
export const getTicinoTaxRate = (income: number, marital: string, children: number, spouseWorks: boolean, newFrontierWithin20km: boolean = false, year: TicinoWithholdingTaxYear = TI_WITHHOLDING_TARIFF_YEAR, abroadOutsideAgreement: boolean = false): { rate: number, table: string, tableCode: string, code: string } => {
 const code = ticinoTariffCode({ maritalStatus: marital, children, spouseWorks, newFrontierWithin20km, abroadOutsideAgreement }, year);
 const letter = code.charAt(0);
 return { rate: ticinoTariffRate(code, income, year), table: `calc.table${letter}`, tableCode: letter, code };
};

type TicinoWithholdingProfile = {
 subjectToSourceTax?: boolean;
} & (
 | { residence: 'CH_DIMORANTE' }
 | {
  residence: 'IT';
  /** Permesso G, notifica di breve durata oppure cittadinanza svizzera. */
  eligibleCrossBorderStatus?: boolean;
  domicileInList1?: boolean;
  returnFrequency?: 'DAILY' | 'WEEKLY';
  /** Diritto transitorio confermato, inclusa la qualifica nel periodo previsto e l'elenco 1A. */
  verifiedTransitionalRight?: boolean;
 }
);

type TicinoWithholdingFamily = {
 /** Figli riconosciuti ai fini della tariffa nella stessa economia domestica e a carico. */
 qualifyingChildren?: number;
} & (
 | { kind: 'MARRIED_OR_REGISTERED'; partnerHasQualifyingIncome?: boolean }
 | {
  kind: 'UNMARRIED';
  cohabitsWithPartner?: boolean;
  /**
   * Una voce per ogni figlio a carico del contribuente convivente: confronto
   * non richiesto oppure reddito lordo verificato rispetto all'altro genitore.
   * Si confrontano i redditi per minori con autorità parentale congiunta e
   * maggiorenni in prima formazione. Usare null per parità o dati mancanti.
   */
  childIncomeComparisons?: readonly ('NOT_REQUIRED' | 'HIGHER' | 'LOWER' | null)[];
 }
);

export interface TicinoWithholdingEstimateInput {
 year: TicinoWithholdingTaxYear;
 /** Imponibile CHF proiettato su 12 mesi a profilo costante, inclusi gli assegni imponibili. */
 annualTaxableIncomeCHF?: number;
 profile?: TicinoWithholdingProfile;
 /** Per il partner rilevano lavoro, indennità sostitutive, rendite e pensioni. */
 family?: TicinoWithholdingFamily;
 /** Codice confermato sul cedolino per lo stesso anno e profilo, variante senza culto. */
 confirmedPayrollCode?: string;
}

type TicinoWithholdingRegime = 'CH_DIMORANTE' | 'OLD_FRONTIER' | 'NEW_FRONTIER' | 'FOREIGN_NON_AGREEMENT';

export type TicinoWithholdingEstimate =
 | {
  status: 'estimated';
  year: TicinoWithholdingTaxYear;
  regime: TicinoWithholdingRegime;
  code: string;
  rate: number;
  /** Ritenuta CHF proiettata su 12 mesi a profilo costante. */
  annualWithholdingCHF: number;
 }
 | {
  status: 'incomplete' | 'outside-scope' | 'invalid-income' | 'unsupported-family' | 'invalid-code';
  year: TicinoWithholdingTaxYear;
 };

function ticinoWithholdingRegime(profile: TicinoWithholdingProfile): TicinoWithholdingRegime | undefined {
 if (profile.residence === 'CH_DIMORANTE') return 'CH_DIMORANTE';
 if (profile.returnFrequency === 'WEEKLY' || profile.domicileInList1 === false || profile.eligibleCrossBorderStatus === false) {
  return 'FOREIGN_NON_AGREEMENT';
 }
 if (profile.domicileInList1 !== true || profile.returnFrequency !== 'DAILY' || profile.eligibleCrossBorderStatus !== true) return;
 if (profile.verifiedTransitionalRight === undefined) return;
 return profile.verifiedTransitionalRight ? 'OLD_FRONTIER' : 'NEW_FRONTIER';
}

function ticinoFamilyTariffCode(family: TicinoWithholdingFamily, letters: string, qualifyingChildren: number): string | undefined {
 const [unmarried, singleIncome, doubleIncome, supporting] = letters;
 if (family.kind === 'MARRIED_OR_REGISTERED') {
  if (family.partnerHasQualifyingIncome === undefined) return;
  return `${family.partnerHasQualifyingIncome ? doubleIncome : singleIncome}${qualifyingChildren}`;
 }
 if (qualifyingChildren === 0) return `${unmarried}0`;
 if (family.cohabitsWithPartner === undefined) return;
 if (!family.cohabitsWithPartner) return `${supporting}${qualifyingChildren}`;

 const comparisons = family.childIncomeComparisons;
 if (!comparisons || comparisons.length !== qualifyingChildren) return;
 let creditedChildren = 0;
 for (const comparison of comparisons) {
  if (comparison === 'LOWER') continue;
  if (comparison !== 'NOT_REQUIRED' && comparison !== 'HIGHER') return;
  creditedChildren += 1;
 }
 return creditedChildren > 0 ? `${supporting}${creditedChildren}` : `${unmarried}0`;
}

/**
 * Proiezione della sola ritenuta ticinese su 12 mesi a profilo costante.
 * Per periodi incompleti servono imponibile effettivo e reddito annualizzato
 * distinti (direttiva DFE §2.4.2): questa API non tratta quella casistica.
 * Non calcola il netto, l'IRPEF o gli altri regimi e non modifica la simulazione storica.
 * Copre il lavoro dipendente dichiarato soggetto alla fonte, senza culto, fino a cinque figli.
 */
export function calculateTicinoWithholdingEstimate(input: TicinoWithholdingEstimateInput): TicinoWithholdingEstimate {
 const { year, profile, family, confirmedPayrollCode, annualTaxableIncomeCHF } = input;
 if (profile?.subjectToSourceTax === false) return { status: 'outside-scope', year };
 if (!profile?.subjectToSourceTax) return { status: 'incomplete', year };
 const profileRegime = ticinoWithholdingRegime(profile);
 // Dal 2027 chi sceglie in Italia l'imposta sostitutiva del 25% ha un codice W, X, Y o Z
 // pur rientrando ogni giorno da un comune dell'elenco (direttiva DFE 2027, n. 2.3.3).
 const optsForSubstituteTax = profileRegime === 'NEW_FRONTIER' && year === 2027
  && /^[WXYZ]/i.test(confirmedPayrollCode?.trim() ?? '');
 const regime = optsForSubstituteTax ? 'FOREIGN_NON_AGREEMENT' : profileRegime;
 if (!regime || annualTaxableIncomeCHF === undefined) return { status: 'incomplete', year };
 if (!Number.isFinite(annualTaxableIncomeCHF) || annualTaxableIncomeCHF < 0 || annualTaxableIncomeCHF > 1_200_000) {
  return { status: 'invalid-income', year };
 }

 const letters = regime === 'NEW_FRONTIER' ? 'RSTU' : regime === 'FOREIGN_NON_AGREEMENT' && year === 2027 ? 'WXYZ' : 'ABCH';
 let code = confirmedPayrollCode?.trim().toUpperCase().replace(/N$/, '');
 if (confirmedPayrollCode === undefined) {
  const children = family?.qualifyingChildren;
  if (!family || children === undefined) return { status: 'incomplete', year };
  if (!Number.isInteger(children) || children < 0 || children > TI_TARIFF_MAX_CHILDREN) {
   return { status: 'unsupported-family', year };
  }
  code = ticinoFamilyTariffCode(family, letters, children);
  if (!code) return { status: 'incomplete', year };
 }
 if (!code || !letters.includes(code[0]) || !hasTicinoTariffCode(code, year)) return { status: 'invalid-code', year };

 const rate = ticinoTariffRate(code, annualTaxableIncomeCHF, year);
 return { status: 'estimated', year, regime, code, rate, annualWithholdingCHF: annualTaxableIncomeCHF * rate };
}

/**
 * Eta' dei figli a carico, una per figlio. Quelle non indicate (o non valide)
 * valgono 0: minorenni, che non danno la detrazione IRPEF per figli
 * (TUIR art. 12 c.1 lett. c: solo da 21 a 29 anni).
 */
export function normalizeChildrenAges(children: number, childrenAges?: ReadonlyArray<number>): number[] {
 const count = Math.max(0, Math.floor(Number.isFinite(children) ? children : 0));
 return Array.from({ length: count }, (_, i) => {
  const age = childrenAges?.[i];
  return typeof age === 'number' && Number.isFinite(age) && age >= 0 ? age : 0;
 });
}

const calcExpensesTotal = (expenses: ExpenseItem[]): number => {
 return expenses.reduce((acc, exp) => acc + (exp.frequency === 'MONTHLY' ? exp.amount * 12 : exp.amount), 0);
};

// Ticino wealth tax (imposta sulla sostanza) for Permit B residents
// Tax-free threshold: CHF 200,000 single / CHF 200,000 married (source: Comparis.ch, Art. 58 LT)
// Progressive per-mille rates on net wealth above threshold (cantonal + avg municipal combined)
const calculateTicinoWealthTax = (netWealth: number): number => {
 if (netWealth <= 200000) return 0;
 const taxable = netWealth - 200000;
 // Progressive brackets on taxable portion (per-mille rates, cantonal base + avg municipal multiplier ~95%)
 const brackets: [number, number][] = [
 [100000, 1.5], // 200,001–300,000: 1.5‰
 [200000, 2.0], // 300,001–500,000: 2.0‰
 [500000, 2.5], // 500,001–1,000,000: 2.5‰
 [Infinity, 3.0], // 1,000,001+: 3.0‰
 ];
 let tax = 0;
 let remaining = taxable;
 for (const [width, ratePerMille] of brackets) {
 const slice = Math.min(remaining, width);
 tax += slice * (ratePerMille / 1000);
 remaining -= slice;
 if (remaining <= 0) break;
 }
 return Math.round(tax);
};

/**
 * Assegni familiari di chi fa il frontaliere quando l'altro genitore lavora in
 * Italia, dove vivono i figli: due diritti a titolo di un'attivita' lucrativa,
 * quindi paga per primo lo Stato di residenza dei figli e la Svizzera solo
 * l'eventuale integrazione differenziale. Reg. (CE) n. 883/2004 art. 68 par. 1
 * lett. b) i) e par. 2, applicato alla Svizzera dall'ALC (allegato II); UFAS,
 * Guida all'applicazione dell'ALC per le prestazioni familiari, par. 7.1:
 * https://sozialversicherungen.admin.ch/it/d/6450
 * La ripartizione fra INPS e cassa svizzera dipende dall'importo italiano, che il
 * sito non conosce: l'assegno non entra in busta paga ne' nella base della
 * ritenuta. Il totale della famiglia e' invece almeno pari all'importo svizzero
 * (art. 68 par. 2): vedi `householdAllowanceNetCHF`. Vale solo se il chiamante
 * dice dove lavora l'altro genitore.
 */
function familyAllowanceIsDifferential(inputs: SimulationInputs): boolean {
 return inputs.otherParentWork !== undefined && effectiveOtherParentWork(inputs) === 'IT';
}

/** Base della ritenuta del frontaliere: lordo, piu' gli assegni se spettano per intero. */
function frontierSourceBaseCHF(inputs: SimulationInputs): number {
 return familyAllowanceIsDifferential(inputs)
  ? inputs.annualIncomeCHF
  : ticinoSourceTaxableIncomeCHF(inputs.annualIncomeCHF, inputs.children);
}

/**
 * Ritenuta del frontaliere con le tariffe di `year`. Entro 20 km il nuovo ha
 * R/S/T/U; il vecchio A/B/C/H; oltre 20 km A/B/C/H nel 2026 e W/X/Y/Z dal 2027.
 */
function frontierWithholding(inputs: SimulationInputs, year: TicinoWithholdingTaxYear) {
 const outsideAgreement = inputs.distanceZone === 'OVER_20KM';
 const base = frontierSourceBaseCHF(inputs);
 const tariff = getTicinoTaxRate(base, inputs.maritalStatus, inputs.children, inputs.spouseWorks, inputs.frontierWorkerType === 'NEW' && !outsideAgreement, year, outsideAgreement);
 return { code: tariff.code, amountCHF: base * tariff.rate };
}

const ALLOWANCE_HOUSEHOLD_NOTE = 'calc.notes.familyAllowanceHousehold';

/**
 * Stima prudente di cio' che resta alla famiglia frontaliera fra assegno italiano
 * e integrazione svizzera: l'importo svizzero meno la ritenuta che avrebbe se
 * passasse tutto dalla busta paga (la parte INPS non e' tassata, quindi il netto
 * vero non e' inferiore). Senza questo, a chi vive in Svizzera l'assegno era
 * sommato e al frontaliere no, e il divario fra i due dipendeva da quello.
 */
function householdAllowanceNetCHF(inputs: SimulationInputs, year: TicinoWithholdingTaxYear, allowanceCHF: number): number {
 const taxWithAllowance = frontierWithholding({ ...inputs, otherParentWork: 'CH' }, year).amountCHF;
 return allowanceCHF - (taxWithAllowance - frontierWithholding(inputs, year).amountCHF);
}

type SimulationTaxInputs = SimulationInputs & {
 /** Limiti previdenziali espliciti per il ricalcolo di scenari storici. */
 lppSalaryLimits?: LppSalaryLimits;
 unemploymentSalaryCapCHF?: number;
 /** Anno della sola tariffa alla fonte ticinese. Se omesso, usa il 2026. */
 ticinoWithholdingTaxYear?: TicinoWithholdingTaxYear;
};

export const calculateSimulation = (inputs: SimulationTaxInputs): SimulationResult => calculateSalaryComparison(inputs);

/** Proiezione distinta dal confronto storico, solo per il reddito coperto dall’art. 9. */
export function calculateTransitionalFrontierNet(
 inputs: SimulationInputs,
 withholding: TicinoWithholdingEstimate,
 annualTaxableIncomeCHF: number | undefined,
 confirmsCoveredEmployment: boolean,
): { year: TicinoWithholdingTaxYear; comparison: SimulationResult } | undefined {
 if (!confirmsCoveredEmployment || withholding.status !== 'estimated' || withholding.regime !== 'OLD_FRONTIER') return;
 if (inputs.frontierWorkerType !== 'OLD' || inputs.distanceZone !== 'WITHIN_20KM') return;
 if (!Number.isFinite(inputs.annualIncomeCHF) || inputs.annualIncomeCHF <= 0 ||
     !Number.isFinite(inputs.customExchangeRate) || inputs.customExchangeRate <= 0 ||
     !Number.isInteger(inputs.children) || inputs.children < 0 || inputs.children > TI_TARIFF_MAX_CHILDREN) return;
 const modeledTaxableCHF = frontierSourceBaseCHF(inputs);
 // Il pannello accetta un imponibile mensile con due decimali, annualizzato su 12 mesi.
 if (annualTaxableIncomeCHF === undefined ||
     Math.round((modeledTaxableCHF / 12) * 100) !== Math.round((annualTaxableIncomeCHF / 12) * 100) ||
     withholding.annualWithholdingCHF !== annualTaxableIncomeCHF * withholding.rate ||
     ticinoTariffCode(inputs, withholding.year) !== withholding.code) return;

 const comparison = calculateSalaryComparison({ ...inputs, monthsBasis: 12, ticinoWithholdingTaxYear: withholding.year }, withholding.annualWithholdingCHF);
 return { year: withholding.year, comparison };
}

function calculateSalaryComparison(inputs: SimulationTaxInputs, transitionalWithholdingCHF?: number): SimulationResult {
 const { annualIncomeCHF, children, healthInsuranceCHF, frontierWorkerType, customExchangeRate, monthsBasis, distanceZone, age, maritalStatus, spouseWorks, avsRate, acRate, laaRate, ijmRate, lppRate25_34, lppRate35_44, lppRate45_54, lppRate55_plus, itAddizionaleRate, itWorkDeduction, expensesCH, expensesIT, enableOldFrontierHealthTax, ssnHealthTaxPercentage, ssnHealthTaxMonthlyEUR, netWealthCHF, childrenAges, spouseAnnualIncomeEUR, ticinoWithholdingTaxYear = TI_WITHHOLDING_TARIFF_YEAR } = inputs;
 const EXCHANGE_RATE = customExchangeRate;

 const avsAmount = annualIncomeCHF * avsRate;
 const acAmount = Math.min(annualIncomeCHF, inputs.unemploymentSalaryCapCHF ?? AC_SALARY_CAP_CHF) * acRate;
 const laaAmount = annualIncomeCHF * laaRate;
 const ijmAmount = annualIncomeCHF * ijmRate;
 
 // LPP: quota del dipendente sul SALARIO COORDINATO (minimo legale: lordo
 // limitato al massimo assicurato meno la deduzione di coordinamento, con il
 // minimo coordinato; sotto la soglia d'ingresso nulla), non sul lordo intero.
 // Molte casse assicurano di piu': e' una stima prudente. Stessa funzione del
 // PayslipSimulator (services/pensionParameters.ts).
 const lppAmount = lppEmployeeContributionCHF(annualIncomeCHF, age, { lppRate25_34, lppRate35_44, lppRate45_54, lppRate55_plus }, inputs.lppSalaryLimits);

 const totalSocialDeductions = avsAmount + acAmount + laaAmount + ijmAmount + lppAmount;
 // Assegni familiari TI: 215 CHF/mese per figlio (2.580/anno). Sono soggetti
 // all'imposta alla fonte (circolare UFAS n. 1033-1034) e quindi entrano nella
 // base della tariffa, ma NON sono reddito IRPEF italiano (L. 83/2023 art. 6).
 const sourceTaxableIncomeCHF = ticinoSourceTaxableIncomeCHF(annualIncomeCHF, children);
 const annualFamilyAllowanceCHF = sourceTaxableIncomeCHF - annualIncomeCHF;

 // Tariffa ordinaria A/B/C/H del residente in Svizzera.
 const { table: appliedTable, tableCode, rate: effectiveTaxRateCH } = getTicinoTaxRate(sourceTaxableIncomeCHF, maritalStatus, children, spouseWorks, false, ticinoWithholdingTaxYear);
 const totalTaxCH = sourceTaxableIncomeCHF * effectiveTaxRateCH;
 // healthInsuranceCHF è il premio di un adulto. I figli pagano la media UFSP dei
 // minorenni, mai più dell'adulto: con 0 (SSN, o premio escluso) non paga nessuno.
 const childMembers = Math.min(Math.max(0, children), Math.max(0, inputs.familyMembers - 1));
 const childPremiumCHF = Math.min(healthInsuranceCHF, TICINO_CHILD_AVERAGE_PREMIUM_CHF[ticinoWithholdingTaxYear]);
 const healthAnnualCH = (healthInsuranceCHF * (inputs.familyMembers - childMembers) + childPremiumCHF * childMembers) * 12;
 const expensesTotalCH = calcExpensesTotal(expensesCH);
 const wealthTaxCH = calculateTicinoWealthTax(netWealthCHF || 0);

 const grossTotalCH = annualIncomeCHF + annualFamilyAllowanceCHF;
 const netIncomeAnnualCH = grossTotalCH - totalSocialDeductions - totalTaxCH - healthAnnualCH - expensesTotalCH - wealthTaxCH;

 const chResidentResult: TaxResult = {
 grossIncome: annualIncomeCHF, familyAllowance: annualFamilyAllowanceCHF, socialContributions: totalSocialDeductions, taxableIncome: annualIncomeCHF, taxes: totalTaxCH, healthInsurance: healthAnnualCH, customExpensesTotal: expensesTotalCH, netIncomeAnnual: netIncomeAnnualCH, netIncomeMonthly: netIncomeAnnualCH / monthsBasis, currency: 'CHF',
 breakdown: [
 { label: 'calc.workIncome', amount: annualIncomeCHF, percentage: (annualIncomeCHF/grossTotalCH)*100, description: 'calc.workIncomeDesc' },
 { label: 'calc.familyAllowance', amount: annualFamilyAllowanceCHF, percentage: (annualFamilyAllowanceCHF/grossTotalCH)*100, description: 'calc.familyAllowanceDesc' },
 { label: 'calc.socialContributions', amount: -(avsAmount + acAmount + laaAmount + ijmAmount), percentage: ((avsAmount + acAmount + laaAmount + ijmAmount)/grossTotalCH)*100, description: 'calc.socialContributionsDesc' },
 { label: 'calc.pension', amount: -lppAmount, percentage: (lppAmount/grossTotalCH)*100, description: 'calc.pensionDesc' },
 { label: 'calc.totalTaxes', amount: -totalTaxCH, percentage: (totalTaxCH/grossTotalCH)*100, description: 'calc.totalTaxesDesc' },
 { label: 'calc.healthInsurance', amount: -healthAnnualCH, percentage: (healthAnnualCH/grossTotalCH)*100, description: `calc.healthInsuranceDesc|${healthInsuranceCHF}|${inputs.familyMembers}` },
 ...(wealthTaxCH > 0 ? [{ label: 'calc.wealthTax', amount: -wealthTaxCH, percentage: (wealthTaxCH/grossTotalCH)*100, description: 'calc.wealthTaxDesc' }] : []),
 { label: 'calc.personalExpenses', amount: -expensesTotalCH, percentage: (expensesTotalCH/grossTotalCH)*100, description: 'calc.personalExpensesDesc' },
 { label: 'calc.netAnnualIncome', amount: netIncomeAnnualCH, percentage: (netIncomeAnnualCH/grossTotalCH)*100, description: `calc.netIncomeDescCH|${(effectiveTaxRateCH*100).toFixed(1)}|${tableCode}` },
 ],
 details: { regime: "calc.regime.chResident", effectiveRate: (totalTaxCH / grossTotalCH) * 100, source: appliedTable, notes: [`calc.notes.standardRates|${ticinoWithholdingTaxYear}`, `calc.notes.taxTable|${tableCode}`] }
 };

 // Nuovo frontaliere entro 20 km: tariffe R/S/T/U (gia' all'80%, Accordo 2020
 // art. 3). Vecchio frontaliere entro 20 km: A/B/C/H al 100%. Oltre 20 km il comune
 // e' fuori dall'Accordo, per vecchi e nuovi: A/B/C/H nel 2026, W/X/Y/Z dal 2027.
 const outsideAgreement = distanceZone === 'OVER_20KM';
 const withheldTariff = frontierWithholding(inputs, ticinoWithholdingTaxYear);
 const taxWithheldInCH_CHF = transitionalWithholdingCHF ?? withheldTariff.amountCHF;
 const sourceTaxByYearCHF = { 2026: frontierWithholding(inputs, 2026).amountCHF, 2027: frontierWithholding(inputs, 2027).amountCHF };
 const allowancePending = familyAllowanceIsDifferential(inputs);
 const frontierAllowanceCHF = frontierSourceBaseCHF(inputs) - annualIncomeCHF;
 const frontierGrossCHF = annualIncomeCHF + frontierAllowanceCHF;
 const householdAllowanceCHF = allowancePending
  ? householdAllowanceNetCHF(inputs, ticinoWithholdingTaxYear, annualFamilyAllowanceCHF)
  : 0;
 const expensesTotalIT = calcExpensesTotal(expensesIT);
 const expensesTotalIT_CHF = expensesTotalIT / EXCHANGE_RATE; // Convert EUR to CHF

 const grossIncomeEUR = annualIncomeCHF * EXCHANGE_RATE;
 const allowanceEUR = frontierAllowanceCHF * EXCHANGE_RATE;
 const socialEUR = totalSocialDeductions * EXCHANGE_RATE;
 let paidSourceTaxEUR = taxWithheldInCH_CHF * EXCHANGE_RATE;
 
 const allowanceRow = (description: string): TaxBreakdownItem => allowancePending
 ? { label: 'calc.familyAllowanceDifferential', amount: householdAllowanceCHF, amountEUR: householdAllowanceCHF * EXCHANGE_RATE, percentage: (householdAllowanceCHF/frontierGrossCHF)*100, description: ALLOWANCE_HOUSEHOLD_NOTE }
 : { label: 'calc.familyAllowanceCH', amount: frontierAllowanceCHF, amountEUR: allowanceEUR, percentage: (frontierAllowanceCHF/frontierGrossCHF)*100, description };

 let finalItTaxEUR = 0;
 let notesIT: string[] = [];
 let itBreakdown: TaxBreakdownItem[] = [];

 const taxPercentage = normalizeFrontierSsnRate(ssnHealthTaxPercentage ?? 3);
 let franchigiaUsed = 0;
 const concurrentRegime = frontierWorkerType === 'OLD' ? 'calc.regime.oldFrontierOver20km' : outsideAgreement ? 'calc.regime.outsideAgreement' : 'calc.regime.newFrontier';
 let irpefDetails = undefined;

 // Vecchio frontaliere: l'imposizione esclusiva in Svizzera (art. 1 Accordo 1974,
 // art. 9 Accordo 2020) vale solo se il comune di residenza e' nella fascia di
 // 20 km. Oltre, si applica l'art. 15 della Convenzione: l'Italia tassa il
 // reddito con la franchigia (10.000 EUR dal 2024, L. 83/2023 art. 4) e il
 // credito per l'imposta svizzera, come per il nuovo frontaliere oltre 20 km
 // (Agenzia delle Entrate, circ. 25/E del 18/8/2023, parte II, par. 2.4.1 e 2.4.4).
 if (frontierWorkerType === 'OLD' && distanceZone !== 'OVER_20KM') {
 notesIT = ["calc.notes.exclusiveTax"];
 
 // Calculate SSN Health Tax for Old Frontier Workers (if enabled)
 let ssnHealthTaxEUR = 0;
 let ssnHealthTaxCHF = 0;
 // DM 14 November 2025, art. 1: salary net of payroll deductions, not disposable income.
 const netBeforeSsnEUR = (frontierGrossCHF - totalSocialDeductions - taxWithheldInCH_CHF) * EXCHANGE_RATE;
 
 if (enableOldFrontierHealthTax) {
 // Fino al 2026: percentuale del netto, 30-200 EUR al mese. Dal 2027: importo fisso, 30-150 EUR al mese.
 const fixedSsn = isFrontierSsnFixed(ticinoWithholdingTaxYear);
 ssnHealthTaxEUR = fixedSsn ? normalizeFrontierSsnMonthlyEUR(ssnHealthTaxMonthlyEUR) * 12 : estimateAnnualFrontierSsnEUR(netBeforeSsnEUR, taxPercentage);
 ssnHealthTaxCHF = ssnHealthTaxEUR / EXCHANGE_RATE;
 notesIT.push(`calc.ssnHealthTaxNote|${Math.round(ssnHealthTaxEUR/12)}${fixedSsn ? '' : `|${taxPercentage}`}`);
 }
 
 itBreakdown = [
 { label: 'calc.grossIncome', amount: annualIncomeCHF, amountEUR: grossIncomeEUR, percentage: (annualIncomeCHF/frontierGrossCHF)*100, description: 'calc.grossIncomeDesc' },
 allowanceRow('calc.familyAllowanceCHDesc'),
 { label: 'calc.socialContributionsCH', amount: -totalSocialDeductions, amountEUR: -socialEUR, percentage: (totalSocialDeductions/frontierGrossCHF)*100, description: 'calc.socialContributionsCHDesc' },
 { label: 'calc.sourceChFull', amount: -taxWithheldInCH_CHF, amountEUR: -paidSourceTaxEUR, percentage: (taxWithheldInCH_CHF/frontierGrossCHF)*100, description: 'calc.sourceChFullDesc' },
 ];
 
 // Add SSN Tax line if enabled
 if (enableOldFrontierHealthTax && ssnHealthTaxCHF > 0) {
 itBreakdown.push({ 
 label: 'calc.ssnHealthTax', 
 amount: -ssnHealthTaxCHF, 
 amountEUR: -ssnHealthTaxEUR, 
 percentage: (ssnHealthTaxCHF/frontierGrossCHF)*100, 
 description: `calc.ssnHealthTaxDesc|${Math.round(ssnHealthTaxEUR/12)}` 
 });
 }
 
 itBreakdown.push({ 
 label: 'calc.personalExpensesIT', 
 amount: -expensesTotalIT_CHF, 
 amountEUR: -expensesTotalIT, 
 percentage: (expensesTotalIT_CHF/frontierGrossCHF)*100, 
 description: 'calc.personalExpensesITDesc' 
 });
 
 if (allowancePending) notesIT.push(ALLOWANCE_HOUSEHOLD_NOTE);

 // Update totalTaxIT_CHF to include SSN if enabled
 const totalTaxIT_CHF_OLD = taxWithheldInCH_CHF + ssnHealthTaxCHF;
 const netAnnualIT_CHF_OLD = frontierGrossCHF + householdAllowanceCHF - totalSocialDeductions - totalTaxIT_CHF_OLD - expensesTotalIT_CHF;
 
 itBreakdown.push({
 label: 'calc.netAnnualIncome',
 amount: netAnnualIT_CHF_OLD,
 amountEUR: netAnnualIT_CHF_OLD * EXCHANGE_RATE,
 percentage: (netAnnualIT_CHF_OLD/frontierGrossCHF)*100,
 description: notesIT.join("||")
 });

 const netSwissSalaryAnnual_OLD = frontierGrossCHF - totalSocialDeductions - taxWithheldInCH_CHF;
 
 return {
 chResident: chResidentResult,
 itResident: { 
 grossIncome: annualIncomeCHF, 
 familyAllowance: frontierAllowanceCHF + householdAllowanceCHF, 
 socialContributions: totalSocialDeductions, 
 taxableIncome: annualIncomeCHF, 
 taxes: totalTaxIT_CHF_OLD, 
 healthInsurance: 0, 
 customExpensesTotal: expensesTotalIT_CHF, 
 netIncomeAnnual: netAnnualIT_CHF_OLD, 
 netIncomeMonthly: netAnnualIT_CHF_OLD / monthsBasis, 
 swissNetIncomeMonthlyCHF: netSwissSalaryAnnual_OLD / monthsBasis,
 currency: 'CHF', 
 breakdown: itBreakdown, 
 details: { regime: "calc.regime.oldFrontier", effectiveRate: (totalTaxIT_CHF_OLD / frontierGrossCHF) * 100, source: "calc.notes.fiscalAgreement", franchigiaEUR: 0, notes: notesIT } 
 },
 savingsCHF: netAnnualIT_CHF_OLD - netIncomeAnnualCH,
 savingsEUR: (netAnnualIT_CHF_OLD - netIncomeAnnualCH) * EXCHANGE_RATE,
 exchangeRate: EXCHANGE_RATE,
 monthsBasis: monthsBasis,
 ticinoWithholdingTaxYear,
 sourceTaxByYearCHF
 };
 } else {
 franchigiaUsed = FRANCHIGIA_NUOVI_FRONTALIERI;
 // Gli assegni familiari esteri sono ESCLUSI dall'IRPEF (L. 83/2023 art. 6; dal
 // 2027 art. 219 TU): la base e' lordo meno contributi sociali meno franchigia.
 const italianTaxableBaseEUR = Math.max(0, grossIncomeEUR - socialEUR - franchigiaUsed);
 const addizionali = italianTaxableBaseEUR * itAddizionaleRate;
 // Regola unica (calculateItalianFrontierTax): detrazioni lavoro/coniuge/figli,
 // credito svizzero sull'IRPEF netta, addizionali solo se resta IRPEF.
 const italianTax = calculateItalianFrontierTax({
  taxableBaseEUR: italianTaxableBaseEUR,
  paidSourceTaxEUR,
  grossForeignIncomeEUR: grossIncomeEUR + allowanceEUR,
  addizionaleEUR: addizionali,
  maritalStatus,
  spouseWorks,
  spouseAnnualIncomeEUR,
  childrenAges: normalizeChildrenAges(children, childrenAges),
  taxYear: ticinoWithholdingTaxYear,
 });
 const irpefGross = italianTax.irpefGrossEUR;
 const progressiveWorkDeduction = italianTax.workDeductionEUR;
 const itDeductions = italianTax.deductionsEUR;
 const usableTaxCredit = italianTax.creditUsedEUR;
 finalItTaxEUR = italianTax.totalEUR;
 const finalItTaxCHF = finalItTaxEUR / EXCHANGE_RATE;

 irpefDetails = { taxableBaseEUR: italianTaxableBaseEUR, grossTaxEUR: irpefGross, deductionsEUR: itDeductions, workDeductionEUR: progressiveWorkDeduction, addizionaliEUR: italianTax.addizionaleDueEUR, creditSwissTaxEUR: usableTaxCredit, finalNetTaxEUR: finalItTaxEUR };
 notesIT = [concurrentRegime, "calc.notes.concurrentTax", "calc.notes.franchiseApplied", ...(allowancePending ? [ALLOWANCE_HOUSEHOLD_NOTE] : [])];

 // Build IRPEF sub-items for expandable breakdown
 const irpefSubItems = [
 { label: 'calc.irpefGross', amountEUR: irpefGross },
 { label: 'calc.irpefAddizionali', amountEUR: italianTax.addizionaleDueEUR },
 { label: 'calc.irpefWorkDeduction', amountEUR: -progressiveWorkDeduction },
 ...(italianTax.spouseDeductionEUR > 0 ? [{ label: 'calc.irpefSpouseDeduction', amountEUR: -italianTax.spouseDeductionEUR }] : []),
 ...(italianTax.childrenDeductionEUR > 0 ? [{ label: 'calc.irpefChildrenDeduction', amountEUR: -italianTax.childrenDeductionEUR }] : []),
 { label: 'calc.irpefSwissCredit', amountEUR: -usableTaxCredit },
 ];

 itBreakdown = [
 { label: 'calc.grossIncome', amount: annualIncomeCHF, amountEUR: grossIncomeEUR, percentage: (annualIncomeCHF/frontierGrossCHF)*100, description: 'calc.grossIncomeDesc' },
 allowanceRow('calc.familyAllowanceCHDesc2'),
 { label: 'calc.socialContributionsCH', amount: -totalSocialDeductions, amountEUR: -socialEUR, percentage: (totalSocialDeductions/frontierGrossCHF)*100, description: 'calc.socialContributionsCHDeductibleDesc' },
 { label: `calc.sourceCHPartial|${withheldTariff.code}`, amount: -taxWithheldInCH_CHF, amountEUR: -paidSourceTaxEUR, percentage: (taxWithheldInCH_CHF/frontierGrossCHF)*100, description: 'calc.sourceCHPartialDesc' },
 { label: 'calc.irpefBalance', amount: -finalItTaxCHF, amountEUR: -finalItTaxEUR, percentage: (finalItTaxCHF/frontierGrossCHF)*100, description: 'calc.irpefBalanceDesc', subItems: irpefSubItems },
 { label: 'calc.personalExpensesIT', amount: -expensesTotalIT_CHF, amountEUR: -expensesTotalIT, percentage: (expensesTotalIT_CHF/frontierGrossCHF)*100, description: 'calc.personalExpensesITDesc' },
 ];
 }

 const totalTaxIT_CHF = taxWithheldInCH_CHF + (finalItTaxEUR / EXCHANGE_RATE);
 const netAnnualIT_CHF = frontierGrossCHF + householdAllowanceCHF - totalSocialDeductions - totalTaxIT_CHF - expensesTotalIT_CHF;
 const netSwissSalaryAnnual = frontierGrossCHF - totalSocialDeductions - taxWithheldInCH_CHF;
 
 // Add Net Income Row
 itBreakdown.push({
 label: 'calc.netAnnualIncome',
 amount: netAnnualIT_CHF,
 amountEUR: netAnnualIT_CHF * EXCHANGE_RATE,
 percentage: (netAnnualIT_CHF/frontierGrossCHF)*100,
 description: notesIT.join("||")
 });

 return {
 chResident: chResidentResult,
 itResident: {
 grossIncome: annualIncomeCHF,
 familyAllowance: frontierAllowanceCHF + householdAllowanceCHF,
 socialContributions: totalSocialDeductions,
 taxableIncome: annualIncomeCHF,
 taxes: totalTaxIT_CHF, 
 healthInsurance: 0, 
 customExpensesTotal: expensesTotalIT_CHF, 
 netIncomeAnnual: netAnnualIT_CHF, 
 netIncomeMonthly: netAnnualIT_CHF / monthsBasis, 
 swissNetIncomeMonthlyCHF: netSwissSalaryAnnual / monthsBasis,
 currency: 'CHF', 
 breakdown: itBreakdown, 
 details: { regime: concurrentRegime, effectiveRate: (totalTaxIT_CHF / frontierGrossCHF) * 100, source: "calc.notes.fiscalAgreement", franchigiaEUR: franchigiaUsed, notes: notesIT, irpefDetails: irpefDetails } 
 },
 savingsCHF: netAnnualIT_CHF - netIncomeAnnualCH,
 savingsEUR: (netAnnualIT_CHF - netIncomeAnnualCH) * EXCHANGE_RATE,
 exchangeRate: EXCHANGE_RATE,
 monthsBasis: monthsBasis,
 ticinoWithholdingTaxYear,
 sourceTaxByYearCHF
 };
}

/**
 * Italian IRPEF brackets for tax year 2026 (art. 11 TUIR as amended by
 * Legge 30 dicembre 2025 n. 199, art. 1 c. 3): 23% up to €28,000, 33% from
 * €28,000 to €50,000 (35% until 2025), 43% above €50,000.
 * Single source of truth for every calculator that needs the brackets or
 * the marginal rate: do not re-declare the rates in a component.
 * The L. 199/2025 c. 4 neutralisation for incomes above €200,000 cuts the
 * 19% oneri detraibili by €440; it lives in the deductions, not in the
 * gross tax, and the site models no such oneri.
 */
export const IRPEF_BRACKETS_2026: ReadonlyArray<{ readonly upTo: number; readonly rate: number }> = [
 { upTo: 28000, rate: 0.23 },
 { upTo: 50000, rate: 0.33 },
 { upTo: Infinity, rate: 0.43 },
];

/**
 * Scaglioni del solo 2027: il 33% arriva a 55.000 EUR. La detrazione da lavoro
 * dipendente non cambia: si azzera sempre a 50.000 EUR.
 */
export const IRPEF_BRACKETS_2027: typeof IRPEF_BRACKETS_2026 = IRPEF_BRACKETS_2026
 .map((bracket) => bracket.rate === 0.33 ? { ...bracket, upTo: irpefSecondBracketLimitEUR(2027) } : bracket);

const irpefBrackets = (year: TicinoWithholdingTaxYear) => year === 2027 ? IRPEF_BRACKETS_2027 : IRPEF_BRACKETS_2026;

/** Marginal IRPEF rate for a given taxable base and tax year. */
export function irpefMarginalRate(taxableBase: number, year: TicinoWithholdingTaxYear = TI_WITHHOLDING_TARIFF_YEAR): number {
 const brackets = irpefBrackets(year);
 for (const bracket of brackets) {
 if (taxableBase <= bracket.upTo) return bracket.rate;
 }
 return brackets[brackets.length - 1].rate;
}

/**
 * Calculate gross IRPEF from a taxable base using the brackets of the given tax
 * year. Chi non passa l'anno dichiara il 2026, come per la tariffa ticinese.
 */
export function calculateIrpefGross(taxableBase: number, year: TicinoWithholdingTaxYear = TI_WITHHOLDING_TARIFF_YEAR): number {
 if (taxableBase <= 0) return 0;
 let tax = 0;
 let lower = 0;
 for (const { upTo, rate } of irpefBrackets(year)) {
 if (taxableBase <= lower) break;
 tax += (Math.min(taxableBase, upTo) - lower) * rate;
 lower = upTo;
 }
 return tax;
}

/**
 * Progressive work deduction (detrazione lavoro dipendente) per Art. 13 c.1 TUIR
 * (stesso articolo nel T.U. IRPEF D.Lgs. 117/2026, in vigore dal 1/1/2027): SOLO il
 * comma 1. The deduction decreases as income increases and reaches zero above €50,000:
 * - Up to €15,000: €1,955
 * - €15,001–€28,000: €1,910 + 1,190 × (28,000 − reddito) / 13,000
 * - €28,001–€50,000: €1,910 × (50,000 − reddito) / 22,000
 * - Over €50,000: €0
 * I calcolatori devono usare `calculateEmployeeDeduction`, che aggiunge i commi 2 e 10.
 */
export function calculateProgressiveWorkDeduction(taxableBaseEUR: number): number {
 if (taxableBaseEUR <= 0) return 0;
 if (taxableBaseEUR <= 15000) return 1955;
 if (taxableBaseEUR <= 28000) return 1910 + 1190 * (28000 - taxableBaseEUR) / 13000;
 if (taxableBaseEUR <= 50000) return 1910 * (50000 - taxableBaseEUR) / 22000;
 return 0;
}

/**
 * Detrazione totale del lavoratore dipendente, TUIR art. 13: comma 1
 * (`calculateProgressiveWorkDeduction`) piu'
 *  - comma 2: +65 EUR se il reddito complessivo e' tra 25.000 (escluso) e 35.000 (incluso);
 *  - comma 10: ulteriore detrazione di 1.000 EUR tra 20.000 (escluso) e 32.000, poi
 *    1.000 x (40.000 - R) / 8.000 fino a 40.000, zero oltre.
 * R e' il reddito complessivo, qui la base imponibile italiana (dopo contributi e
 * franchigia). Non applica il minimo di 690/1.380 EUR del comma 1 lett. a, che
 * riguarda rapporti inferiori all'anno.
 */
export function calculateEmployeeDeduction(taxableBaseEUR: number): number {
 const r = taxableBaseEUR;
 if (!(r > 0)) return 0;
 const plus65 = r > 25000 && r <= 35000 ? 65 : 0;
 const additional = r > 20000 && r <= 32000 ? 1000 : r > 32000 && r <= 40000 ? 1000 * (40000 - r) / 8000 : 0;
 return calculateProgressiveWorkDeduction(r) + plus65 + additional;
}

/**
 * Detrazione per il coniuge a carico, TUIR art. 12 c.1 lett. a) e b): 800 EUR
 * diminuiti di 110 x R / 15.000 fino a 15.000; 690 fino a 40.000; 690 x
 * (80.000 - R) / 40.000 fino a 80.000; maggiorazioni di 10/20/30/20/10 EUR tra
 * 29.000 e 35.200 (lett. b). Il chiamante la applica solo se il coniuge e' a
 * carico (reddito proprio non oltre 2.840,51 EUR, art. 12 c.2).
 */
export function calculateSpouseDeduction(taxableBaseEUR: number): number {
 const r = taxableBaseEUR;
 if (!(r > 0)) return 0;
 let d: number;
 if (r <= 15000) d = 800 - 110 * r / 15000;
 else if (r <= 40000) d = 690;
 else if (r <= 80000) d = 690 * (80000 - r) / 40000;
 else d = 0;
 if (d <= 0) return 0;
 if (r > 29000 && r <= 29200) d += 10;
 else if (r > 29200 && r <= 34700) d += 20;
 else if (r > 34700 && r <= 35000) d += 30;
 else if (r > 35000 && r <= 35100) d += 20;
 else if (r > 35100 && r <= 35200) d += 10;
 return d;
}

/**
 * Detrazione per figli a carico, TUIR art. 12 c.1 lett. c): 950 EUR per ogni
 * figlio di eta' da 21 a 29 anni (i minori di 21 anni non danno detrazione IRPEF,
 * ricevono l'assegno unico; i figli con disabilita' non sono modellati), ridotta
 * in proporzione (95.000 + 15.000 per ogni figlio oltre il primo - R) / lo stesso
 * importo. Ripartita al 50% tra i genitori quando entrambi lavorano.
 * `childrenAges` ha un valore per figlio; i figli senza eta' indicata sono
 * considerati minorenni (nessuna detrazione).
 */
export function calculateChildrenDeduction(taxableBaseEUR: number, childrenAges: ReadonlyArray<number> = [], sharedWithWorkingSpouse = false): number {
 const eligible = childrenAges.filter((age) => Number.isFinite(age) && age >= 21 && age < 30).length;
 if (eligible === 0 || !(taxableBaseEUR >= 0)) return 0;
 const ceiling = 95000 + 15000 * (eligible - 1);
 const ratio = (ceiling - taxableBaseEUR) / ceiling;
 if (!(ratio > 0)) return 0;
 const total = 950 * eligible * Math.min(1, ratio);
 return sharedWithWorkingSpouse ? total / 2 : total;
}

/** Art. 12 c. 2 TUIR: limite di reddito annuo del coniuge a carico (EUR). */
export const SPOUSE_DEPENDENT_INCOME_LIMIT_EUR = 2840.51;
/** Istruzioni IRPEF 2026, addizionali (quadro RV): soglia di IRPEF residua sotto cui non sono dovute (EUR). */
export const ADDIZIONALI_MIN_IRPEF_EUR = 10.33;

export interface ItalianFrontierTaxInput {
 /** Reddito complessivo italiano (EUR): lordo CH meno contributi sociali meno franchigia, assegni familiari esclusi (L. 83/2023 art. 6). */
 taxableBaseEUR: number;
 /** Imposta svizzera effettivamente trattenuta (EUR), assegni familiari compresi (circolare UFAS n. 1033-1034). */
 paidSourceTaxEUR: number;
 /** Reddito estero lordo assoggettato a imposta svizzera (EUR): denominatore del credito proporzionale, art. 185 c.10 TU (ex art. 165 TUIR). */
 grossForeignIncomeEUR: number;
 /** Addizionali regionale + comunale (EUR) sull'imponibile. */
 addizionaleEUR: number;
 maritalStatus: string;
 spouseWorks: boolean;
 /**
 * Reddito annuo del coniuge (EUR). Il coniuge e' a carico (detrazione art. 12 c. 2
 * TUIR) solo se non supera 2.840,51 EUR (art. 12 c. 2); uguale al limite = a carico.
 * Se fornito decide lui; se assente: `spouseWorks` false => ASSUNTO 0 (coniuge a carico),
 * `spouseWorks` true => nessuna detrazione.
 */
 spouseAnnualIncomeEUR?: number;
 childrenAges?: ReadonlyArray<number>;
 /** Imponibile del solo reddito da frontaliere se diverso da `taxableBaseEUR` (scenario con NASpI): numeratore del credito. */
 creditBaseEUR?: number;
 /** Altre detrazioni dall'imposta (es. previdenza complementare), EUR. */
 extraDeductionsEUR?: number;
 /** Quota di reddito estero sul reddito complessivo: il credito non supera l'IRPEF netta x questa quota (art. 185 c.1 TU). Se omessa nessun tetto oltre l'IRPEF netta. */
 creditCapShare?: number;
 /** Anno d'imposta degli scaglioni IRPEF. Se omesso, 2026. */
 taxYear?: TicinoWithholdingTaxYear;
}

export interface ItalianFrontierTax {
 irpefGrossEUR: number;
 workDeductionEUR: number;
 spouseDeductionEUR: number;
 childrenDeductionEUR: number;
 extraDeductionsEUR: number;
 deductionsEUR: number;
 /** IRPEF dopo le detrazioni, prima del credito per imposte estere. */
 irpefNetEUR: number;
 /** Credito per l'imposta svizzera effettivamente usato (non oltre l'IRPEF netta). */
 creditUsedEUR: number;
 /** IRPEF residua dopo il credito. */
 irpefDueEUR: number;
 /** Addizionali dovute: solo se l'IRPEF dopo detrazioni e crediti supera 10,33 EUR (D.Lgs. 446/1997 art. 50 c.2; istruzioni 2026). */
 addizionaleDueEUR: number;
 totalEUR: number;
}

/**
 * UNICA regola dell'imposta italiana del nuovo frontaliere, usata dal motore
 * principale, da `calculateMunicipalityTaxImpact` e dallo scenario stagionale:
 * IRPEF per scaglioni, detrazioni (lavoro dipendente, coniuge, figli), credito
 * per l'imposta svizzera sottratto dall'IRPEF NETTA e non dalle addizionali,
 * addizionali dovute solo se l'IRPEF residua supera 10,33 EUR. Cio' che puo' differire tra i
 * chiamanti e' l'importo delle addizionali (aliquota unica modificabile
 * dall'utente, oppure scaglioni lombardi + comune).
 */
export function calculateItalianFrontierTax(input: ItalianFrontierTaxInput): ItalianFrontierTax {
 const base = Math.max(0, input.taxableBaseEUR);
 const irpefGrossEUR = calculateIrpefGross(base, input.taxYear);
 const workDeductionEUR = calculateEmployeeDeduction(base);
 // Art. 12 c. 2 TUIR: coniuge a carico se il suo reddito annuo non supera 2.840,51 EUR.
 // Reddito fornito: decide lui. Non fornito: spouseWorks false => assunto 0 (a carico);
 // spouseWorks true => coniuge con reddito proprio, nessuna detrazione.
 const spouseIncomeEUR = input.spouseAnnualIncomeEUR !== undefined ? Math.max(0, input.spouseAnnualIncomeEUR) : (input.spouseWorks ? Infinity : 0);
 const spouseDependent = input.maritalStatus === 'MARRIED' && spouseIncomeEUR <= SPOUSE_DEPENDENT_INCOME_LIMIT_EUR;
 const spouseDeductionEUR = spouseDependent ? calculateSpouseDeduction(base) : 0;
 const sharedChildren = input.maritalStatus === 'MARRIED' && input.spouseWorks;
 const childrenDeductionEUR = calculateChildrenDeduction(base, input.childrenAges ?? [], sharedChildren);
 const extraDeductionsEUR = Math.max(0, input.extraDeductionsEUR ?? 0);
 const deductionsEUR = workDeductionEUR + spouseDeductionEUR + childrenDeductionEUR + extraDeductionsEUR;
 const irpefNetEUR = Math.max(0, irpefGrossEUR - deductionsEUR);
 const creditAvailableEUR = calculateProportionalTaxCredit(input.paidSourceTaxEUR, input.creditBaseEUR ?? base, input.grossForeignIncomeEUR);
 const creditCapEUR = input.creditCapShare === undefined ? irpefNetEUR : irpefNetEUR * Math.min(1, Math.max(0, input.creditCapShare));
 const creditUsedEUR = Math.min(creditCapEUR, creditAvailableEUR);
 const irpefDueEUR = irpefNetEUR - creditUsedEUR;
 // Istruzioni dichiarazione redditi 2026 (addizionali, quadro RV): nessuna addizionale se
 // l'IRPEF dopo detrazioni e crediti per imposte estere non supera 10,33 EUR.
 const addizionaleDueEUR = irpefDueEUR > ADDIZIONALI_MIN_IRPEF_EUR ? Math.max(0, input.addizionaleEUR) : 0;
 return { irpefGrossEUR, workDeductionEUR, spouseDeductionEUR, childrenDeductionEUR, extraDeductionsEUR, deductionsEUR, irpefNetEUR, creditUsedEUR, irpefDueEUR, addizionaleDueEUR, totalEUR: irpefDueEUR + addizionaleDueEUR };
}

/**
 * Calculate proportional foreign tax credit per Art. 165 c.10 TUIR.
 * When foreign income only partially contributes to the Italian taxable base
 * (e.g. due to franchigia deduction), the usable credit must be reduced proportionally.
 * Formula: creditUsable = paidSourceTaxEUR × (italianTaxableBase / grossForeignIncome)
 * Ref: Risoluzione 38/E/2017 Agenzia delle Entrate
 */
export function calculateProportionalTaxCredit(
 paidSourceTaxEUR: number,
 italianTaxableBaseEUR: number,
 grossForeignIncomeEUR: number,
): number {
 if (grossForeignIncomeEUR <= 0 || paidSourceTaxEUR <= 0) return 0;
 const ratio = Math.min(1, Math.max(0, italianTaxableBaseEUR / grossForeignIncomeEUR));
 return paidSourceTaxEUR * ratio;
}

// ─── Ticino municipal tax multiplier (issue #4470) ───────────────────────────
/**
 * Extra annual CH tax (CHF) a Ticino RESIDENT (permit B/C) pays in a given
 * municipality relative to the cantonal-average multiplier already baked into
 * the source-tax tariff used by `calculateSimulation`.
 *
 * Ticino levies: imposta_totale = imposta_cantonale_base × (1 + moltiplicatore
 * comunale / 100). The withholding tariff embeds the cantonal-AVERAGE municipal
 * multiplier (`baselineMultiplierPct`), so `baseTicinoTaxAnnualCHF` already
 * corresponds to that baseline. Only the municipal share scales with the chosen
 * comune, hence:
 *
 *   base_cantonal          = baseTax / (1 + baseline/100)
 *   tax(comune)            = base_cantonal × (1 + m/100)
 *   delta                  = tax(comune) − baseTax
 *                          = baseTax × (m − baseline) / (100 + baseline)
 *
 * A comune with a HIGHER multiplier than the baseline returns a positive delta
 * (more tax → lower net); a lower one returns a negative delta (more net).
 * Pure and side-effect-free — unit-tested in tests/ticino-municipal-tax.test.ts.
 */
export function ticinoMunicipalTaxDeltaCHF(
  baseTicinoTaxAnnualCHF: number,
  multiplierPct: number,
  baselineMultiplierPct: number,
): number {
  if (!Number.isFinite(baseTicinoTaxAnnualCHF) || baseTicinoTaxAnnualCHF <= 0) return 0;
  if (!Number.isFinite(multiplierPct) || !Number.isFinite(baselineMultiplierPct)) return 0;
  const denom = 100 + baselineMultiplierPct;
  if (denom <= 0) return 0;
  return baseTicinoTaxAnnualCHF * (multiplierPct - baselineMultiplierPct) / denom;
}

/**
 * Adjusted total CH tax (CHF/year) for a Ticino resident once the selected
 * municipality's multiplier is applied. Never returns below 0.
 */
export function applyTicinoMunicipalMultiplier(
  baseTicinoTaxAnnualCHF: number,
  multiplierPct: number,
  baselineMultiplierPct: number,
): number {
  const adjusted = baseTicinoTaxAnnualCHF
    + ticinoMunicipalTaxDeltaCHF(baseTicinoTaxAnnualCHF, multiplierPct, baselineMultiplierPct);
  return Math.max(0, adjusted);
}

// ─── NASpI 2026 (INPS circular) ──────────────────────────────────────────────
/**
 * Single source of truth for NASpI constants — previously duplicated only
 * inside `components/calculator/NaspiCalculator.tsx` (see AGENTS.md #6).
 * Gli importi rivalutati ogni anno stanno in services/naspiParameters.ts, da cui
 * li leggono anche i testi SEO.
 *
 * THRESHOLD/MAX_MONTHLY per Circolare INPS n.4 del 28/1/2026 (rivalutati
 * annualmente — verificare i valori correnti al momento dell'implementazione).
 * MIN_WEEKS_REQUIRED: 13 settimane nei quattro anni precedenti (D.Lgs. 22/2015
 * art. 3 e scheda INPS sulla NASpI aggiornata al 2.2.2026). Il valore 18 usato
 * qui in precedenza non ha riscontro in quella scheda.
 */
export const NASPI_2026 = {
  THRESHOLD: NASPI_AMOUNTS_BY_YEAR[2026].referenceWageEUR, // € — soglia retribuzione mensile
  MAX_MONTHLY: NASPI_AMOUNTS_BY_YEAR[2026].maxMonthlyEUR, // € — tetto massimo mensile
  RATE_BELOW: 0.75, // 75% fino alla soglia
  RATE_ABOVE: 0.25, // 25% sull'eccedenza
  DECALAGE_RATE: 0.03, // -3% al mese
  DECALAGE_START_NORMAL: 6, // dal 6° mese (< 55 anni)
  DECALAGE_START_SENIOR: 8, // dall'8° mese (≥ 55 anni)
  MAX_DURATION_MONTHS: 24,
  WEEKS_PER_MONTH: 4.33,
  MIN_WEEKS_REQUIRED: 13, // requisito minimo di contribuzione nel quadriennio
};

export interface NaspiMonthRow {
  month: number;
  gross: number;
  cumulative: number;
  decalagePercent: number;
}

export interface NaspiResult {
  monthlyInitial: number;
  duration: number;
  rows: NaspiMonthRow[];
  totalGross: number;
  /** False when net contributed weeks fall below the 13-week minimum requirement — no NASpI entitlement at all, distinct from a short-but-nonzero duration. */
  eligible: boolean;
}

/**
 * Calculate NASpI amount and duration.
 *
 * `monthsAlreadyIndemnifiedInQuadriennio` (default 0) accounts for a PRIOR
 * NASpI already received within the same reference 4-year window: per INPS
 * circular, the contribution weeks that already generated a previous NASpI
 * indemnity are excluded when computing the new duration, to prevent the
 * same contribution period from being counted twice.
 */
export function calculateNaspi(
  grossMonthlyCHF: number,
  monthsWorked: number,
  age: number,
  exchangeRate: number,
  monthsAlreadyIndemnifiedInQuadriennio: number = 0,
): NaspiResult {
  const { THRESHOLD, MAX_MONTHLY, RATE_BELOW, RATE_ABOVE, DECALAGE_RATE, DECALAGE_START_NORMAL, DECALAGE_START_SENIOR, MAX_DURATION_MONTHS, WEEKS_PER_MONTH, MIN_WEEKS_REQUIRED } = NASPI_2026;

  // Convert CHF → EUR
  const grossMonthlyEUR = grossMonthlyCHF * exchangeRate;

  // Calculate initial monthly amount
  const belowThreshold = Math.min(grossMonthlyEUR, THRESHOLD);
  const aboveThreshold = Math.max(0, grossMonthlyEUR - THRESHOLD);
  let monthlyInitial = belowThreshold * RATE_BELOW + aboveThreshold * RATE_ABOVE;
  monthlyInitial = Math.min(monthlyInitial, MAX_MONTHLY);

  // Duration: half the weeks contributed in last 4 years (net of weeks already
  // indemnified by a prior NASpI in the same quadriennio), capped at 24 months.
  // Below the 13-week minimum requirement there is no entitlement at all.
  const weeksContributed = Math.round(monthsWorked * WEEKS_PER_MONTH);
  const weeksAlreadyIndemnified = Math.round(monthsAlreadyIndemnifiedInQuadriennio * WEEKS_PER_MONTH);
  const netWeeksContributed = Math.max(0, weeksContributed - weeksAlreadyIndemnified);
  const eligible = netWeeksContributed >= MIN_WEEKS_REQUIRED;
  const durationWeeks = eligible ? Math.floor(netWeeksContributed / 2) : 0;
  const duration = eligible ? Math.min(Math.ceil(durationWeeks / WEEKS_PER_MONTH), MAX_DURATION_MONTHS) : 0;

  // Decalage start based on age
  const decalageStart = age >= 55 ? DECALAGE_START_SENIOR : DECALAGE_START_NORMAL;

  // Build month-by-month table
  const rows: NaspiMonthRow[] = [];
  let cumulative = 0;
  for (let m = 1; m <= duration; m++) {
    const decalageMonths = m >= decalageStart ? m - decalageStart : 0;
    const decalagePercent = decalageMonths * DECALAGE_RATE;
    const gross = Math.max(0, monthlyInitial * (1 - decalagePercent));
    cumulative += gross;
    rows.push({ month: m, gross: Math.round(gross * 100) / 100, cumulative: Math.round(cumulative * 100) / 100, decalagePercent: Math.round(decalagePercent * 100) });
  }

  return {
    monthlyInitial: Math.round(monthlyInitial * 100) / 100,
    duration,
    rows,
    totalGross: Math.round(cumulative * 100) / 100,
    eligible,
  };
}

// ─── Lightweight per-municipality IRPEF impact calculator ────────────────────
export interface MunicipalityTaxResult {
 italianTaxableBaseEUR: number;
 irpefGross: number;
 addizionaleRegionale: number;
 addizionaleComunale: number;
 totalAddizionali: number;
 deductions: number;
 irpefNet: number;
 swissTaxCHF: number;
 swissTaxCredit: number;
 finalItalianTaxEUR: number;
 totalTaxEUR: number;
}

/**
 * Calculate the Lombardia regional addizionale using progressive brackets.
 * The tax is applied marginally per bracket (like IRPEF scaglioni).
 */
export function calculateLombardiaRegionale(taxableBaseEUR: number): number {
 let remaining = Math.max(0, taxableBaseEUR);
 let tax = 0;
 let prevLimit = 0;
 for (const bracket of LOMBARDIA_ADDIZIONALE_REGIONALE) {
 const bracketWidth = bracket.upTo === Infinity ? remaining : bracket.upTo - prevLimit;
 const taxableInBracket = Math.min(remaining, bracketWidth);
 tax += taxableInBracket * bracket.rate;
 remaining -= taxableInBracket;
 prevLimit = bracket.upTo;
 if (remaining <= 0) break;
 }
 return tax;
}

/**
 * Lightweight IRPEF calculation for a new frontaliere in a given municipality.
 * Used to compare tax impact across municipalities without running the full simulation.
 *
 * Stesse regole del motore principale (nessuna seconda risposta sullo stesso
 * sito): LPP sul salario coordinato, tariffa ufficiale AFC (R0 entro 20 km, A0
 * oltre), detrazioni art. 13, credito svizzero sull'IRPEF netta, addizionali
 * dovute solo se resta IRPEF (`calculateItalianFrontierTax`). Cio' che e'
 * specifico del comune sono le addizionali: scaglioni regionali lombardi +
 * aliquota comunale, al posto dell'aliquota unica modificabile del simulatore.
 * Profilo: persona sola, senza figli.
 */
export function calculateMunicipalityTaxImpact(
 annualIncomeCHF: number,
 exchangeRate: number,
 addizionaleComunalePercent: number, // e.g. 0.8 means 0.8%
 fascia: '1' | '1A' | '2',
 age: number = 35,
 ticinoWithholdingTaxYear: TicinoWithholdingTaxYear = TI_WITHHOLDING_TARIFF_YEAR,
): MunicipalityTaxResult {
 const { avsRate, acRate, laaRate, ijmRate, lppRate25_34, lppRate35_44, lppRate45_54, lppRate55_plus } = DEFAULT_TECH_PARAMS;

 const lppAmountCHF = lppEmployeeContributionCHF(annualIncomeCHF, age, { lppRate25_34, lppRate35_44, lppRate45_54, lppRate55_plus });
 const socialDeductionsCHF = annualIncomeCHF * (avsRate + laaRate + ijmRate) + Math.min(annualIncomeCHF, AC_SALARY_CAP_CHF) * acRate + lppAmountCHF;
 const socialDeductionsEUR = socialDeductionsCHF * exchangeRate;

 // Gross income in EUR
 const grossIncomeEUR = annualIncomeCHF * exchangeRate;

 // Franchigia: €10k for all frontalieri (Art. 1 c.175 L.147/2013, modified by Art. 4 L.83/2023)
 const franchigia = FRANCHIGIA_NUOVI_FRONTALIERI;
 const withinTwenty = fascia === '1' || fascia === '1A';

 // Italian taxable base
 const italianTaxableBaseEUR = Math.max(0, grossIncomeEUR - socialDeductionsEUR - franchigia);

 // Addizionali
 const addizionaleRegionale = calculateLombardiaRegionale(italianTaxableBaseEUR);
 const addizionaleComunale = italianTaxableBaseEUR * (addizionaleComunalePercent / 100);

 // Swiss withholding tax (official tariff): entro 20 km la tariffa R (gia' all'80%
 // dell'ordinaria, Accordo 2020 art. 3); oltre i 20 km si e' fuori dall'Accordo e
 // vale l'ordinaria al 100%, A nel 2026 e W dal 2027.
 const ticinoRate = getTicinoTaxRate(annualIncomeCHF, 'SINGLE', 0, false, withinTwenty, ticinoWithholdingTaxYear, !withinTwenty);
 const swissTaxCHF = annualIncomeCHF * ticinoRate.rate;
 const paidSourceTaxEUR = swissTaxCHF * exchangeRate;

 const it = calculateItalianFrontierTax({
  taxableBaseEUR: italianTaxableBaseEUR,
  paidSourceTaxEUR,
  grossForeignIncomeEUR: grossIncomeEUR,
  addizionaleEUR: addizionaleRegionale + addizionaleComunale,
  maritalStatus: 'SINGLE',
  spouseWorks: false,
  taxYear: ticinoWithholdingTaxYear,
 });

 // Total tax burden in EUR (Swiss portion paid + Italian portion)
 const totalTaxEUR = paidSourceTaxEUR + it.totalEUR;

 return {
 italianTaxableBaseEUR,
 irpefGross: it.irpefGrossEUR,
 addizionaleRegionale,
 addizionaleComunale,
 totalAddizionali: addizionaleRegionale + addizionaleComunale,
 deductions: it.deductionsEUR,
 irpefNet: it.irpefNetEUR,
 swissTaxCHF,
 swissTaxCredit: it.creditUsedEUR,
 finalItalianTaxEUR: it.totalEUR,
 totalTaxEUR,
 };
}

// ─── Seasonal (part-year work + NASpI) scenario calculator ───────────────────
/**
 * Annual deduction cap for voluntary contributions to a "fondo pensione
 * complementare" (Art. 8 co.4 D.Lgs. 252/2005). Raised from €5'164,57 (fixed
 * since 2007) to €5'300 from FY2026 by Legge di Bilancio 2026 (L. 199/2025,
 * comma 201) — confirm against current Agenzia Entrate guidance before relying on it,
 * since this cap can change again with future budget laws.
 */
export const PENSION_FUND_DEDUCTION_CAP_EUR = 5300;

export interface SeasonalScenarioInput {
  grossMonthlyCHF: number;
  monthsWorked: number;
  monthsOnNaspi: number;
  /** Months contributed in CH in the last 4 years — feeds the NASpI duration/eligibility check. */
  contributedMonthsLast4Years: number;
  /** Months of a PRIOR NASpI already received within the same 4-year reference window. */
  monthsAlreadyIndemnifiedInQuadriennio: number;
  age: number;
  maritalStatus: 'SINGLE' | 'MARRIED' | 'DIVORCED' | 'WIDOWED';
  spouseWorks: boolean;
  children: number;
  /** Come `SimulationInputs.otherParentWork`: 'IT' lascia fuori l'assegno svizzero. */
  otherParentWork?: 'NONE' | 'IT' | 'CH';
  /** Eta' dei figli (una per figlio); se assente i figli sono minorenni: nessuna detrazione IRPEF per figli. */
  childrenAges?: number[];
  /** Reddito annuo del coniuge (EUR) per la detrazione art. 12 c. 2 TUIR; se assente e `spouseWorks` e' false si assume 0. */
  spouseAnnualIncomeEUR?: number;
  /** Scoped to the post-2024-Accordo "nuovo frontaliere" concurrent-taxation regime only. */
  distanceZone: 'WITHIN_20KM' | 'OVER_20KM';
  /** Anno della tariffa ticinese. Se omesso, usa il 2026. */
  ticinoWithholdingTaxYear?: TicinoWithholdingTaxYear;
  /** e.g. 0.55 for a 0.55% addizionale comunale IRPEF. */
  addizionaleComunalePercent: number;
  exchangeRate: number;
  /** Optional voluntary contribution to a fondo pensione (EUR/year), scenario 3 in the seasonal-vs-annual plan. */
  pensionContributionEUR?: number;
}

export interface SeasonalScenarioResult {
  grossWorkedCHF: number;
  swissSocialContributionsCHF: number;
  swissSourceTaxCHF: number;
  netSwissSalaryCHF: number;
  naspiMonthlyEUR: number;
  naspiEligibleMonths: number;
  naspiMonthsPaid: number;
  naspiShortfallMonths: number;
  naspiTotalGrossEUR: number;
  frontaliereTaxableBaseEUR: number;
  combinedTaxableBaseEUR: number;
  irpefGrossEUR: number;
  addizionaleRegionaleEUR: number;
  addizionaleComunaleEUR: number;
  workDeductionEUR: number;
  maritalDeductionEUR: number;
  childrenDeductionEUR: number;
  pensionDeductionEUR: number;
  pensionContributionCashOutEUR: number;
  swissTaxCreditEUR: number;
  finalItalianTaxEUR: number;
  netAnnualEUR: number;
  netMonthlyEquivalentEUR: number;
}

/**
 * Compare a full year of CH frontaliere work against a part-year scenario
 * where the remaining months are covered by NASpI (Italian unemployment
 * benefit), with an optional voluntary fondo pensione contribution.
 *
 * Scoped to the "nuovo frontaliere" (post-17/7/2023 Accordo) concurrent-taxation
 * regime only — the "vecchio frontaliere" exclusive-CH-taxation regime has a
 * structurally different Italian tax treatment (NASpI would still be Italian-
 * taxable even though the CH salary is not) and is out of scope for this tool.
 *
 * Reuses the same pure tax primitives as `calculateSimulation`'s NEW-frontier
 * branch (franchigia, IRPEF brackets, Lombardia addizionale, proportional
 * Swiss tax credit) so the two engines never drift apart — the boundary case
 * `monthsWorked=12, monthsOnNaspi=0` must reduce to the same combined taxable
 * base and net figure as `calculateSimulation` (see
 * tests/calculationService.test.ts).
 *
 * Swiss source tax uses the ANNUALIZED monthly salary to pick the withholding
 * bracket (as Swiss "imposta alla fonte" tables always do) but applies that
 * rate only to the ACTUAL gross earned during the worked months — the two
 * coincide only when monthsWorked === 12.
 */
export function calculateSeasonalScenario(input: SeasonalScenarioInput): SeasonalScenarioResult {
  const {
    grossMonthlyCHF, monthsWorked, monthsOnNaspi, contributedMonthsLast4Years,
    monthsAlreadyIndemnifiedInQuadriennio, age, maritalStatus, spouseWorks, children,
    distanceZone, addizionaleComunalePercent, exchangeRate,
    pensionContributionEUR = 0,
    ticinoWithholdingTaxYear = TI_WITHHOLDING_TARIFF_YEAR,
  } = input;

  const { avsRate, acRate, laaRate, ijmRate, lppRate25_34, lppRate35_44, lppRate45_54, lppRate55_plus } = DEFAULT_TECH_PARAMS;

  // ── Swiss side: actual gross earned in the worked months ──
  const grossWorkedCHF = grossMonthlyCHF * monthsWorked;
  const annualizedGrossCHF = grossMonthlyCHF * 12; // for bracket lookups only
  // Family allowance is paid per month actually employed — prorated here (unlike
  // calculateSimulation's always-full-year convention) since this function explicitly
  // models a partial working year.
  const allowancePending = input.otherParentWork !== undefined
    && effectiveOtherParentWork({ maritalStatus, children, spouseWorks, familyMembers: 1, otherParentWork: input.otherParentWork }) === 'IT';
  const familyAllowanceCHF = allowancePending ? 0 : children * SWISS_CHILD_ALLOWANCE_ANNUAL * (monthsWorked / 12);

  const avsAmount = grossWorkedCHF * avsRate;
  const acAmount = Math.min(grossWorkedCHF, AC_SALARY_CAP_CHF) * acRate;
  const laaAmount = grossWorkedCHF * laaRate;
  const ijmAmount = grossWorkedCHF * ijmRate;
  // LPP sul salario coordinato annualizzato, per i mesi lavorati (stessa regola di calculateSimulation).
  const lppAmount = lppEmployeeContributionCHF(annualizedGrossCHF, age, { lppRate25_34, lppRate35_44, lppRate45_54, lppRate55_plus }) * (monthsWorked / 12);
  const swissSocialContributionsCHF = avsAmount + acAmount + laaAmount + ijmAmount + lppAmount;

  // Tariffa ufficiale AFC: la riga si sceglie sul mese medio annualizzato (come
  // per ogni busta paga svizzera) incluso l'assegno familiare mensile, e
  // l'aliquota si applica a quanto percepito nei mesi lavorati, assegni compresi
  // (soggetti all'imposta alla fonte). Entro 20 km vale la tariffa R/S/T/U,
  // gia' all'80% dell'ordinaria (Accordo 2020 art. 3): nessun fattore ulteriore.
  const annualizedSourceBaseCHF = allowancePending ? annualizedGrossCHF : ticinoSourceTaxableIncomeCHF(annualizedGrossCHF, children);
  const { rate: effectiveTaxRateCH } = getTicinoTaxRate(annualizedSourceBaseCHF, maritalStatus, children, spouseWorks, distanceZone === 'WITHIN_20KM', ticinoWithholdingTaxYear, distanceZone === 'OVER_20KM');
  const swissSourceTaxCHF = (grossWorkedCHF + familyAllowanceCHF) * effectiveTaxRateCH;
  const netSwissSalaryCHF = grossWorkedCHF + familyAllowanceCHF - swissSocialContributionsCHF - swissSourceTaxCHF;

  const grossWorkedEUR = grossWorkedCHF * exchangeRate;
  const allowanceEUR = familyAllowanceCHF * exchangeRate;
  const socialEUR = swissSocialContributionsCHF * exchangeRate;
  const paidSourceTaxEUR = swissSourceTaxCHF * exchangeRate;

  // ── NASpI for the non-worked months ──
  const naspi = calculateNaspi(grossMonthlyCHF, contributedMonthsLast4Years, age, exchangeRate, monthsAlreadyIndemnifiedInQuadriennio);
  const naspiEligibleMonths = naspi.duration;
  const naspiMonthsPaid = Math.min(monthsOnNaspi, naspiEligibleMonths);
  const naspiShortfallMonths = Math.max(0, monthsOnNaspi - naspiEligibleMonths);
  const naspiTotalGrossEUR = naspi.rows.slice(0, naspiMonthsPaid).reduce((sum, r) => sum + r.gross, 0);

  // ── Italian side: franchigia applies only to the frontaliere-sourced base (not NASpI) ──
  // Gli assegni familiari esteri non concorrono all'IRPEF (L. 83/2023 art. 6).
  const frontaliereTaxableBaseEUR = Math.max(0, grossWorkedEUR - socialEUR - FRANCHIGIA_NUOVI_FRONTALIERI);
  const combinedTaxableBaseEUR = frontaliereTaxableBaseEUR + naspiTotalGrossEUR;

  const addizionaleRegionaleEUR = calculateLombardiaRegionale(combinedTaxableBaseEUR);
  const addizionaleComunaleEUR = combinedTaxableBaseEUR * (addizionaleComunalePercent / 100);
  const pensionDeductionEUR = Math.min(Math.max(0, pensionContributionEUR), PENSION_FUND_DEDUCTION_CAP_EUR);
  const it = calculateItalianFrontierTax({
    taxableBaseEUR: combinedTaxableBaseEUR,
    creditBaseEUR: frontaliereTaxableBaseEUR,
    paidSourceTaxEUR,
    grossForeignIncomeEUR: grossWorkedEUR + allowanceEUR,
    addizionaleEUR: addizionaleRegionaleEUR + addizionaleComunaleEUR,
    maritalStatus,
    spouseWorks,
    spouseAnnualIncomeEUR: input.spouseAnnualIncomeEUR,
    childrenAges: normalizeChildrenAges(children, input.childrenAges),
    extraDeductionsEUR: pensionDeductionEUR,
    taxYear: ticinoWithholdingTaxYear,
  });
  const irpefGrossEUR = it.irpefGrossEUR;
  const workDeductionEUR = it.workDeductionEUR;
  const maritalDeductionEUR = it.spouseDeductionEUR;
  const childrenDeductionEUR = it.childrenDeductionEUR;
  const swissTaxCreditEUR = it.creditUsedEUR;
  const finalItalianTaxEUR = it.totalEUR;

  const netAnnualEUR = grossWorkedEUR + allowanceEUR - socialEUR - paidSourceTaxEUR + naspiTotalGrossEUR
    - finalItalianTaxEUR - Math.max(0, pensionContributionEUR);

  return {
    grossWorkedCHF,
    swissSocialContributionsCHF,
    swissSourceTaxCHF,
    netSwissSalaryCHF,
    naspiMonthlyEUR: naspi.monthlyInitial,
    naspiEligibleMonths,
    naspiMonthsPaid,
    naspiShortfallMonths,
    naspiTotalGrossEUR,
    frontaliereTaxableBaseEUR,
    combinedTaxableBaseEUR,
    irpefGrossEUR,
    addizionaleRegionaleEUR,
    addizionaleComunaleEUR,
    workDeductionEUR,
    maritalDeductionEUR,
    childrenDeductionEUR,
    pensionDeductionEUR,
    pensionContributionCashOutEUR: Math.max(0, pensionContributionEUR),
    swissTaxCreditEUR,
    finalItalianTaxEUR,
    netAnnualEUR,
    netMonthlyEquivalentEUR: netAnnualEUR / 12,
  };
}