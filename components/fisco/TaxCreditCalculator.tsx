/**
 * TaxCreditCalculator — Credito d'Imposta per Doppia Imposizione
 *
 * Auto-calculates the Italian tax credit from the user's gross salary
 * using the live CHF-EUR exchange rate. Swiss withholding tax and social
 * deductions are derived automatically from the same formulas as the
 * main calculator. The user only enters gross salary + optional other
 * Italian income.
 */

import React, { useState, useMemo, useEffect, useRef, Suspense } from 'react';
import { Info, ChevronDown, ChevronUp, HelpCircle, Receipt, RefreshCw, Users, Plus, Minus } from 'lucide-react';
import { lazyRetry } from '@/services/lazyRetry';

const RelatedTools = lazyRetry(() => import('@/components/shared/RelatedTools'));
import { useTranslation } from '@/services/i18n';
import { Analytics } from '@/services/analytics';
import { unlockAchievement } from '@/services/gamificationService';
import { useExchangeRate } from '@/services/exchangeRateService';
import { getTicinoTaxRate, calculateLombardiaRegionale, calculateItalianFrontierTax, normalizeChildrenAges } from '@/services/calculationService';
import { lppEmployeeContributionCHF } from '@/services/pensionParameters';
import { DEFAULT_TECH_PARAMS, FRANCHIGIA_NUOVI_FRONTALIERI } from '@/constants';
import { ticinoSourceTaxableIncomeCHF } from '@/services/withholdingTariffTi';
import { asksOtherParentWork, effectiveOtherParentWork, type OtherParentWork } from '@/services/calculatorHousehold';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';

// ─── Constants ───────────────────────────────────────────────

const ADDIZIONALE_COMUNALE_RATE = 0.008; // Common average

const EDIT_FIELD_CLASS =
 'w-full h-12 bg-surface-alt px-4 rounded-xl border border-edge text-sm font-semibold text-strong outline-none focus-visible:border-accent focus-visible:ring-4 focus-visible:ring-accent/10 transition-[color,background-color,border-color,box-shadow] placeholder-muted';

const STEPPER_SHELL_CLASS =
 'flex items-center bg-surface-alt border border-edge rounded-xl overflow-hidden h-12 shadow-sm focus-within:ring-2 focus-within:ring-accent/20 focus-within:border-accent transition-[color,background-color,border-color,box-shadow,transform]';

const STEP_BTN_CLASS =
 'w-10 shrink-0 h-full flex items-center justify-center text-muted hover:text-accent hover:bg-surface-raised active:scale-90 transition-[color,background-color,border-color,box-shadow,transform]';

type NumberStepperProps = {
 id: string;
 value: number;
 min: number;
 max: number;
 onChange: (next: number) => void;
 ariaLabel: string;
};

const NumberStepper: React.FC<NumberStepperProps> = ({ id, value, min, max, onChange, ariaLabel }) => (
 <div className={STEPPER_SHELL_CLASS}>
 <button
 type="button"
 className={`${STEP_BTN_CLASS} border-r border-edge`}
 onClick={() => onChange(Math.max(min, value - 1))}
 aria-label={`${ariaLabel}: diminuisci`}
 >
 <Minus size={16} strokeWidth={2.5} />
 </button>
 <div className="flex-1 min-w-[40px] h-full relative flex items-center justify-center bg-surface/50">
 <input
 id={id}
 type="number"
 inputMode="numeric"
 value={value}
 min={min}
 max={max}
 onChange={(e) => {
 let next = parseInt(e.target.value, 10);
 if (Number.isNaN(next)) next = min;
 next = Math.max(min, Math.min(max, next));
 onChange(next);
 }}
 className="w-full h-full min-h-[48px] bg-transparent text-center font-bold text-base text-body outline-none focus-visible:ring-2 focus-visible:ring-accent appearance-none px-1 py-3"
 aria-label={ariaLabel}
 />
 </div>
 <button
 type="button"
 className={`${STEP_BTN_CLASS} border-l border-edge`}
 onClick={() => onChange(Math.min(max, value + 1))}
 aria-label={`${ariaLabel}: aumenta`}
 >
 <Plus size={16} strokeWidth={2.5} />
 </button>
 </div>
);

const TaxCreditCalculator: React.FC = () => {
 const { t } = useTranslation();
 const { rate: liveRate, loading: rateLoading, refresh: refreshRate } = useExchangeRate();

 // ─── State ───
 const [grossSalaryCHF, setGrossSalaryCHF] = useState(70000);
 const [maritalStatus, setMaritalStatus] = useState<'SINGLE' | 'MARRIED'>('SINGLE');
 const [children, setChildren] = useState(0);
 const [spouseWorks, setSpouseWorks] = useState(false);
 const [otherParentWork, setOtherParentWork] = useState<OtherParentWork>();
 const household = { maritalStatus, children, spouseWorks, familyMembers: 1, otherParentWork };
 const otherParent = effectiveOtherParentWork(household);
 const [withinTwentyKm, setWithinTwentyKm] = useState(true);
 const [otherItalianIncome, setOtherItalianIncome] = useState(0);
 const [age, setAge] = useState(35);
 const [showDetails, setShowDetails] = useState(false);
 const trackedRef = useRef(false);

 // Track first interaction for gamification
 useEffect(() => {
 if (!trackedRef.current) {
 trackedRef.current = true;
 unlockAchievement('tax_expert');
 Analytics.trackUIInteraction('tax_credit', 'calculator', 'view', 'first');
 }
 }, []);

 const exchangeRate = liveRate;

 // ─── Calculations ───
 const result = useMemo(() => {
 // Social deductions (same as main calculator): LPP sul salario coordinato
 const { avsRate, acRate, laaRate, ijmRate, lppRate25_34, lppRate35_44, lppRate45_54, lppRate55_plus } = DEFAULT_TECH_PARAMS;
 const lppAmountCHF = lppEmployeeContributionCHF(grossSalaryCHF, age, { lppRate25_34, lppRate35_44, lppRate45_54, lppRate55_plus });
 const socialDeductionsCHF = grossSalaryCHF * (avsRate + acRate + laaRate + ijmRate) + lppAmountCHF;
 const socialDeductionsEUR = socialDeductionsCHF * exchangeRate;

 // Swiss withholding tax (imposta alla fonte): tariffa ufficiale AFC come nel
 // motore principale. Entro 20 km tariffa R/S/T/U (gia' all'80%, nessun fattore
 // ulteriore); oltre 20 km, fuori dall'Accordo, A/B/C/H nel 2026 e W/X/Y/Z dal
 // 2027. La base soggetta include gli
 // assegni familiari (2.580 CHF/figlio), che non sono invece reddito IRPEF; non
 // li include se l'altro genitore lavora in Italia (vedi calculationService).
 const sourceTaxableCHF = otherParent === 'IT' ? grossSalaryCHF : ticinoSourceTaxableIncomeCHF(grossSalaryCHF, children);
 const { rate: effectiveSwissRate, tableCode } = getTicinoTaxRate(sourceTaxableCHF, maritalStatus, children, spouseWorks, withinTwentyKm, defaultTicinoCalculatorTaxYear(), !withinTwentyKm);
 const swissTaxCHF = sourceTaxableCHF * effectiveSwissRate;
 const paidSourceTaxCHF = swissTaxCHF;

 const grossEUR = grossSalaryCHF * exchangeRate;
 const sourceTaxableEUR = sourceTaxableCHF * exchangeRate;
 const swissTaxEUR = swissTaxCHF * exchangeRate;
 const paidSourceTaxEUR = paidSourceTaxCHF * exchangeRate;

 // Franchigia for new frontalieri (2026 agreement) — always applies
 const franchigia = FRANCHIGIA_NUOVI_FRONTALIERI;
 const taxableInItaly = Math.max(0, grossEUR - socialDeductionsEUR - franchigia);

 // Total Italian income (foreign + other)
 const totalIncome = taxableInItaly + otherItalianIncome;

 // Addizionali (use real Lombardia progressive brackets for regional)
 const addizionaleRegionaleFull = calculateLombardiaRegionale(totalIncome);
 const addizionaleComunaleFull = totalIncome * ADDIZIONALE_COMUNALE_RATE;

 // Regola unica del motore: detrazioni (lavoro, coniuge, figli), credito sull'IRPEF
 // netta nel limite dell'imposta attribuibile al reddito estero (art. 185 c.1 e 10 TU),
 // addizionali dovute solo se resta IRPEF.
 const foreignIncomeRatio = totalIncome > 0 ? taxableInItaly / totalIncome : 0;
 const italian = calculateItalianFrontierTax({
  taxableBaseEUR: totalIncome,
  creditBaseEUR: taxableInItaly,
  paidSourceTaxEUR,
  grossForeignIncomeEUR: sourceTaxableEUR,
  addizionaleEUR: addizionaleRegionaleFull + addizionaleComunaleFull,
  maritalStatus,
  spouseWorks,
  childrenAges: normalizeChildrenAges(children),
  creditCapShare: foreignIncomeRatio,
  taxYear: defaultTicinoCalculatorTaxYear(),
 });
 const irpef = italian.irpefGrossEUR;
 const itDeductions = italian.deductionsEUR;
 const addDue = italian.addizionaleDueEUR > 0;
 const addizionaleRegionale = addDue ? addizionaleRegionaleFull : 0;
 const addizionaleComunale = addDue ? addizionaleComunaleFull : 0;
 const totalItalianTax = italian.irpefNetEUR + addizionaleRegionale + addizionaleComunale;
 const italianTaxOnForeignIncome = italian.irpefNetEUR * foreignIncomeRatio;
 const taxCredit = italian.creditUsedEUR;

 // Net Italian tax after credit
 const netItalianTax = italian.totalEUR;

 // Total tax burden (Swiss + net Italian)
 const totalTaxBurden = swissTaxEUR + netItalianTax;
 const effectiveRate = grossEUR > 0 ? (totalTaxBurden / grossEUR) * 100 : 0;

 return {
 grossEUR: Math.round(grossEUR),
 swissTaxCHF: Math.round(swissTaxCHF),
 swissTaxEUR: Math.round(swissTaxEUR),
 paidSourceTaxEUR: Math.round(paidSourceTaxEUR),
 socialDeductionsEUR: Math.round(socialDeductionsEUR),
 effectiveSwissRate: (effectiveSwissRate * 100).toFixed(1),
 tableCode,
 franchigia,
 itDeductions: Math.round(itDeductions),
 taxableInItaly: Math.round(taxableInItaly),
 totalIncome: Math.round(totalIncome),
 irpef: Math.round(irpef),
 addizionaleRegionale: Math.round(addizionaleRegionale),
 addizionaleComunale: Math.round(addizionaleComunale),
 totalItalianTax: Math.round(totalItalianTax),
 foreignIncomeRatio: Math.round(foreignIncomeRatio * 100),
 italianTaxOnForeignIncome: Math.round(italianTaxOnForeignIncome),
 taxCredit: Math.round(taxCredit),
 netItalianTax: Math.round(netItalianTax),
 totalTaxBurden: Math.round(totalTaxBurden),
 effectiveRate: effectiveRate.toFixed(1),
 };
 }, [grossSalaryCHF, exchangeRate, withinTwentyKm, otherItalianIncome, maritalStatus, children, spouseWorks, otherParent, age]);

 const fmt = (n: number) => n.toLocaleString('it-IT');

 return (
 <div className="space-y-6">
 {/* Header */}
 <div className="bg-surface rounded-2xl border border-edge p-4 sm:p-6">
 <div className="flex items-center gap-3 mb-4">
 <div className="p-2 rounded-xl bg-success-subtle">
 <Receipt size={24} className="text-success" />
 </div>
 <div>
 <h2 className="text-lg font-bold font-display text-heading">{t('taxCredit.title')}</h2>
 <p className="text-sm text-subtle">{t('taxCredit.subtitle')}</p>
 </div>
 </div>

 {/* Info box */}
 <div className="bg-accent-subtle border border-accent-border rounded-xl p-4 mb-6">
 <div className="flex gap-2">
 <Info size={18} className="text-accent mt-0.5 shrink-0" />
 <p className="text-xs text-accent">{t('taxCredit.info')}</p>
 </div>
 </div>

 {/* Live exchange rate badge */}
 <div className="flex items-center gap-2 mb-4 bg-surface-alt/50 rounded-lg px-3 py-2">
 <span className="text-sm text-subtle">{t('taxCredit.exchangeRate')}:</span>
 <span className="text-sm font-semibold text-heading">
 1 CHF = {exchangeRate.toFixed(4)} EUR
 </span>
 <button
 onClick={refreshRate}
 disabled={rateLoading}
 className="ml-auto p-1 rounded-md hover:bg-surface-raised transition-colors"
 aria-label={t('taxCredit.refreshRate')}
 >
 <RefreshCw size={14} className={`text-muted ${rateLoading ? 'animate-spin' : ''}`} />
 </button>
 </div>

 {/* Input fields */}
 <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
 {/* Gross salary */}
 <div>
 <label htmlFor="tc-gross" className="block text-xs font-bold text-subtle uppercase tracking-wide mb-1">
 {t('taxCredit.grossSalary')}
 </label>
 <div className="relative">
 <input
 id="tc-gross"
 type="number"
 inputMode="numeric"
 value={grossSalaryCHF}
 onChange={(e) => setGrossSalaryCHF(Number(e.target.value))}
 className={EDIT_FIELD_CLASS}
 min={0}
 />
 <span className="absolute right-4 top-3.5 text-xs font-bold text-muted">CHF</span>
 </div>
 </div>

 {/* Age */}
 <div>
 <label htmlFor="tc-age" className="block text-xs font-bold text-subtle uppercase tracking-wide mb-1">
 👤 {t('taxCredit.age')}
 </label>
 <NumberStepper
 id="tc-age"
 value={age}
 min={18}
 max={70}
 onChange={setAge}
 ariaLabel={t('taxCredit.age')}
 />
 </div>

 {/* Marital status */}
 <div>
 <label htmlFor="tc-marital" className="block text-xs font-bold text-subtle uppercase tracking-wide mb-1">
 <Users size={14} className="inline mr-1" />
 {t('taxCredit.maritalStatus')}
 </label>
 <select
 id="tc-marital"
 value={maritalStatus}
 onChange={(e) => setMaritalStatus(e.target.value as 'SINGLE' | 'MARRIED')}
 className={EDIT_FIELD_CLASS}
 >
 <option value="SINGLE">{t('taxCredit.single')}</option>
 <option value="MARRIED">{t('taxCredit.married')}</option>
 </select>
 </div>

 {/* Children */}
 <div>
 <label htmlFor="tc-children" className="block text-xs font-bold text-subtle uppercase tracking-wide mb-1">
 👶 {t('taxCredit.children')}
 </label>
 <NumberStepper
 id="tc-children"
 value={children}
 min={0}
 max={10}
 onChange={setChildren}
 ariaLabel={t('taxCredit.children')}
 />
 </div>

 {/* Spouse works (only if married) */}
 {maritalStatus === 'MARRIED' && (
 <div className="sm:col-span-2">
 <label htmlFor="tc-spouse" className="flex items-center gap-3 cursor-pointer min-h-[44px]">
 <div className="relative inline-flex items-center">
 <input
 id="tc-spouse"
 type="checkbox"
 checked={spouseWorks}
 onChange={(e) => setSpouseWorks(e.target.checked)}
 className="sr-only peer"
 />
 <div className="w-11 h-6 bg-surface-raised peer-focus:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-accent rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-surface after:border-edge after:border after:rounded-full after:h-5 after:w-5 after:transition-transform peer-checked:bg-accent"></div>
 </div>
 <span className="text-sm font-medium text-body">{t('taxCredit.spouseWorks')}</span>
 </label>
 </div>
 )}

 {asksOtherParentWork(household) && (
 <div className="sm:col-span-2">
 <label htmlFor="tc-other-parent" className="block text-xs font-bold text-subtle uppercase tracking-wide mb-1">
 {t('input.otherParentWork')}
 </label>
 <select
 id="tc-other-parent"
 value={otherParent}
 onChange={(e) => setOtherParentWork(e.target.value as OtherParentWork)}
 className={EDIT_FIELD_CLASS}
 >
 <option value="NONE">{t('input.otherParent.none')}</option>
 <option value="IT">{t('input.otherParent.it')}</option>
 <option value="CH">{t('input.otherParent.ch')}</option>
 </select>
 {otherParent === 'IT' && <p className="mt-1 text-xs text-subtle">{t('calc.notes.familyAllowanceDifferential')}</p>}
 </div>
 )}

 {/* Other Italian income */}
 <div className="sm:col-span-2">
 <label htmlFor="tc-other" className="block text-xs font-bold text-subtle uppercase tracking-wide mb-1">
 {t('taxCredit.otherIncome')}
 </label>
 <div className="relative">
 <input
 id="tc-other"
 type="number"
 inputMode="numeric"
 value={otherItalianIncome}
 onChange={(e) => setOtherItalianIncome(Number(e.target.value))}
 className={EDIT_FIELD_CLASS}
 min={0}
 />
 <span className="absolute right-4 top-3.5 text-xs font-bold text-muted">EUR</span>
 </div>
 <p className="text-sm text-muted mt-1">{t('taxCredit.otherIncomeHelp')}</p>
 </div>
 </div>

 {/* Distance from border selector */}
 <div className="mt-4">
 <label htmlFor="tc-distance" className="block text-xs font-bold text-subtle uppercase tracking-wide mb-1">
 {t('taxCredit.distanceLabel')}
 </label>
 <select
 id="tc-distance"
 value={withinTwentyKm ? 'within' : 'beyond'}
 onChange={(e) => setWithinTwentyKm(e.target.value === 'within')}
 className={`${EDIT_FIELD_CLASS} sm:w-auto sm:min-w-[320px]`}
 >
 <option value="within">{t('taxCredit.within20km')}</option>
 <option value="beyond">{t('taxCredit.beyond20km')}</option>
 </select>
 <div className="flex items-center gap-1 mt-1">
 <HelpCircle size={14} className="text-muted" />
 <span className="text-sm text-muted">{t('taxCredit.distanceHelp')}</span>
 </div>
 </div>

 {/* Computed Swiss tax info */}
 <div className="mt-4 bg-surface-alt/50 rounded-xl p-3 space-y-1">
 <p className="text-xs font-medium text-muted">{t('taxCredit.autoCalculated')}</p>
 <div className="flex flex-wrap gap-x-6 gap-y-1">
 <span className="text-sm text-body">
 {t('taxCredit.swissTax')}: <span className="font-semibold">CHF {fmt(result.swissTaxCHF)}</span>
 <span className="text-sm text-muted ml-1">({t('taxCredit.table')} {result.tableCode}, {result.effectiveSwissRate}%)</span>
 </span>
 <span className="text-sm text-body">
 {t('taxCredit.socialDeductions')}: <span className="font-semibold">€{fmt(result.socialDeductionsEUR)}</span>
 </span>
 </div>
 </div>
 </div>

 {/* Results — always visible, updates automatically */}
 <div className="bg-surface rounded-2xl border border-edge p-4 sm:p-6">
 <h3 className="text-lg font-bold font-display text-heading mb-4">{t('taxCredit.results')}</h3>

 {/* Summary cards */}
 <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
 <div className="bg-success-subtle rounded-xl p-4 border border-success-border">
 <p className="text-xs font-medium text-success mb-1">{t('taxCredit.creditAmount')}</p>
 <p className="text-2xl font-bold text-success">€{fmt(result.taxCredit)}</p>
 </div>
 <div className="bg-accent-subtle rounded-xl p-4 border border-accent-border">
 <p className="text-xs font-medium text-accent mb-1">{t('taxCredit.netItalianTax')}</p>
 <p className="text-2xl font-bold text-accent">€{fmt(result.netItalianTax)}</p>
 </div>
 <div className="bg-accent-subtle rounded-xl p-4 border border-accent-border">
 <p className="text-xs font-medium text-accent mb-1">{t('taxCredit.effectiveRate')}</p>
 <p className="text-2xl font-bold text-accent">{result.effectiveRate}%</p>
 </div>
 </div>

 {/* Details toggle */}
 <button
 onClick={() => setShowDetails(!showDetails)}
 className="flex items-center gap-2 text-sm font-medium text-link hover:text-accent transition-colors"
 >
 {showDetails ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
 {t('taxCredit.showDetails')}
 </button>

 {showDetails && (
 <div className="mt-4 space-y-3">
 <div className="bg-surface-alt/50 rounded-xl p-4 space-y-2">
 <h4 className="text-sm font-semibold text-body mb-3">{t('taxCredit.breakdown')}</h4>
 {[
 [t('taxCredit.grossEUR'), `€${fmt(result.grossEUR)}`],
 [t('taxCredit.socialDeductions'), `- €${fmt(result.socialDeductionsEUR)}`],
 [t('taxCredit.swissTaxEUR'), `€${fmt(result.swissTaxEUR)}`],
 [t('taxCredit.paidSourceTax'), `€${fmt(result.paidSourceTaxEUR)}`],
 ...(result.franchigia > 0 ? [[t('taxCredit.franchigiaLabel'), `- €${fmt(result.franchigia)}`]] : []),
 [t('taxCredit.taxableInItaly'), `€${fmt(result.taxableInItaly)}`],
 [t('taxCredit.irpef'), `€${fmt(result.irpef)}`],
 [t('taxCredit.addizionaleRegionale'), `€${fmt(result.addizionaleRegionale)}`],
 [t('taxCredit.addizionaleComunale'), `€${fmt(result.addizionaleComunale)}`],
 [t('taxCredit.deductions'), `- €${fmt(result.itDeductions)}`],
 [t('taxCredit.totalItalianTax'), `€${fmt(result.totalItalianTax)}`],
 [t('taxCredit.foreignIncomeRatio'), `${result.foreignIncomeRatio}%`],
 [t('taxCredit.italianTaxOnForeign'), `€${fmt(result.italianTaxOnForeignIncome)}`],
 ].map(([label, value], i) => (
 <div key={i} className="flex justify-between text-sm">
 <span className="text-subtle">{label}</span>
 <span className="font-medium text-heading">{value}</span>
 </div>
 ))}
 <div className="border-t border-edge pt-2 mt-2">
 <div className="flex justify-between text-sm font-bold">
 <span className="text-success">{t('taxCredit.creditAmount')}</span>
 <span className="text-success">€{fmt(result.taxCredit)}</span>
 </div>
 </div>
 </div>

 {/* Explanation */}
 <div className="bg-warning-subtle border border-warning-border rounded-xl p-4">
 <p className="text-sm text-warning">
 {t('taxCredit.explanation')}
 </p>
 <a className="text-sm text-link underline" href="https://www.agenziaentrate.gov.it/portale/documents/20143/5476618/Circolare+Smart+working+e+Frontalieri+18+ago+2023.pdf/988122df-912b-afd1-8942-c2b20f0ab64c" target="_blank" rel="noopener noreferrer">
 {t('taxCredit.source')}
 </a>
 </div>
 </div>
 )}
 </div>
 <Suspense fallback={null}><RelatedTools context="tax" /></Suspense>
 </div>
 );
};

export default TaxCreditCalculator;
