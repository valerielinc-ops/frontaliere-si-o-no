import type { TicinoWithholdingTaxYear } from './services/ticinoTariffYear';

export interface ExpenseItem {
 id: string;
 label: string;
 amount: number;
 frequency: 'MONTHLY' | 'ANNUAL';
 tooltip?: string;
}

export interface SimulationInputs {
 annualIncomeCHF: number;
 familyMembers: number;
 children: number;
 healthInsuranceCHF: number;
 frontierWorkerType: 'NEW' | 'OLD';
 distanceZone: 'WITHIN_20KM' | 'OVER_20KM';
 customExchangeRate: number;
 monthsBasis: number;
 age: number;
 maritalStatus: 'SINGLE' | 'MARRIED' | 'DIVORCED' | 'WIDOWED';
 spouseWorks: boolean;
 /** Eta' dei figli a carico (una per figlio). Se assente i figli sono minorenni: nessuna detrazione IRPEF per figli (TUIR art. 12 c.1 lett. c). */
 childrenAges?: number[];
 /** Reddito annuo del coniuge (EUR), solo parametro del motore: serve alla detrazione coniuge (limite 2.840,51 EUR). Assente con spouseWorks=false => 0. */
 spouseAnnualIncomeEUR?: number;
 /** Dove lavora l'altro genitore. 'IT': assegno familiare svizzero solo per la differenza (Reg. CE 883/2004 art. 68). */
 otherParentWork?: 'NONE' | 'IT' | 'CH';
 // Custom Expenses
 expensesCH: ExpenseItem[];
 expensesIT: ExpenseItem[];
 // Technical Parameters
 avsRate: number;
 acRate: number;
 laaRate: number;
 ijmRate: number;
 lppRate25_34: number;
 lppRate35_44: number;
 lppRate45_54: number;
 lppRate55_plus: number;
 itAddizionaleRate: number;
 itWorkDeduction: number;
 // Experimental Features
 enableOldFrontierHealthTax: boolean;
 ssnHealthTaxPercentage: number;
 /** Dal 2027 il contributo e' un importo fisso, EUR al mese (30-150). Se omesso vale il minimo. */
 ssnHealthTaxMonthlyEUR?: number;
 // Wealth Tax (CH only)
 netWealthCHF: number;
 /** Anno della sola tariffa alla fonte ticinese. Se omesso, usa il 2026. */
 ticinoWithholdingTaxYear?: TicinoWithholdingTaxYear;
}

export interface TaxBreakdownItem {
 label: string;
 amount: number;
 amountEUR?: number;
 percentage: number;
 description?: string;
 subItems?: { label: string; amountEUR: number }[];
}

export interface TaxResult {
 grossIncome: number;
 familyAllowance: number;
 socialContributions: number;
 taxableIncome: number;
 taxes: number;
 healthInsurance: number;
 customExpensesTotal: number;
 netIncomeAnnual: number;
 netIncomeMonthly: number;
 swissNetIncomeMonthlyCHF?: number;
 currency: 'CHF' | 'EUR';
 breakdown: TaxBreakdownItem[];
 details: {
 regime: string;
 effectiveRate: number;
 source: string;
 sourceUrl?: string;
 franchigiaEUR?: number;
 notes: string[];
 irpefDetails?: {
 taxableBaseEUR: number;
 grossTaxEUR: number;
 deductionsEUR: number;
 workDeductionEUR: number;
 addizionaliEUR: number;
 creditSwissTaxEUR: number;
 finalNetTaxEUR: number;
 };
 };
}

export interface SimulationResult {
 chResident: TaxResult;
 itResident: TaxResult;
 savingsCHF: number;
 savingsEUR: number;
 exchangeRate: number;
 monthsBasis: number;
 /** Anno della tariffa ticinese usata: è l'anno da scrivere accanto alle cifre. */
 ticinoWithholdingTaxYear: TicinoWithholdingTaxYear;
 /** Imposta alla fonte annua (CHF) del frontaliere con le tariffe ticinesi di ciascun anno. */
 sourceTaxByYearCHF?: { 2026: number; 2027: number };
}