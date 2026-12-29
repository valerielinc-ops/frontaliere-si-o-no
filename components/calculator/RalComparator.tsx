import React, { useState, useMemo, useEffect, Suspense } from 'react';
import type { UserProfileData } from '@/components/pages/UserProfile';
import { useTranslation } from '@/services/i18n';
import { useExchangeRate } from '@/services/exchangeRateService';
import { lazyRetry } from '@/services/lazyRetry';

const RelatedTools = lazyRetry(() => import('@/components/shared/RelatedTools'));
const AdSenseBanner = lazyRetry(() => import('@/components/shared/AdSenseBanner'));
import PartnerRecommendations from '@/components/shared/PartnerRecommendations';
import { AD_SLOTS } from '@/services/adsenseSlots';
import { Euro, ChevronDown, ChevronUp, Info, TrendingUp, TrendingDown, Minus, ArrowLeftRight, RefreshCw } from 'lucide-react';
import { Analytics } from '@/services/analytics';
import { AC_SALARY_CAP_CHF, DEFAULT_TECH_PARAMS } from '@/constants';
import { calculateEmployeeDeduction, calculateSpouseDeduction, calculateChildrenDeduction, calculateIrpefGross, getTicinoTaxRate } from '@/services/calculationService';
import { lppCoordinatedSalaryCHF, PENSION_PARAMETERS_YEAR } from '@/services/pensionParameters';
import { defaultTicinoCalculatorTaxYear, type TicinoWithholdingTaxYear } from '@/services/ticinoTariffYear';
import { ticinoAdultAveragePremium } from '@/services/ticinoAveragePremium';

// ─── Italian INPS Contribution Rates 2026 ────────────────────────────────

const INPS_EMPLOYEE_RATE = 0.0919; // 9.19% carico dipendente
const INPS_EMPLOYER_RATE = 0.2381; // 23.81% carico datore (not shown to user, but relevant for cost)
const ADDIZIONALE_REGIONALE_AVG = 0.02; // ~2% media (varies by region)
const ADDIZIONALE_COMUNALE_AVG = 0.008; // ~0.8% media
// DETRAZIONI_LAVORO_DIPENDENTE: progressive per Art. 13 TUIR (via calculateEmployeeDeduction)

// ─── Swiss Rates (same as calculationService) ────────────────────────────

const AVS_RATE = DEFAULT_TECH_PARAMS.avsRate;
const AC_RATE = DEFAULT_TECH_PARAMS.acRate;
const LAA_RATE = 0.007;
const IJM_RATE = 0.008;
const LPP_RATES: Record<string, number> = {
 '25-34': 0.035,
 '35-44': 0.05,
 '45-54': 0.075,
 '55+': 0.09,
};

// Ticino withholding tax — single source of truth: `getTicinoTaxRate` in
// `services/calculationService.ts`, che legge la tariffa ufficiale AFC in vigore
// (`services/withholdingTariffTi.ts`). This file used to carry its own barème
// A/B tables (issue #5374, same defect fixed for `PermitCompare` in #5375/#5895).
// `spouseWorks`/`children` are not modeled on the Swiss side of
// this comparator (pre-existing behavior, unchanged): SINGLE maps to barème A,
// MARRIED to barème B, same as before.
export const getRalComparatorSwissTaxRate = (grossCHF: number, maritalStatus: string, year: TicinoWithholdingTaxYear = defaultTicinoCalculatorTaxYear()): number =>
 getTicinoTaxRate(grossCHF, maritalStatus, 0, false, false, year).rate;

// ─── Calculate Italian Net from RAL ──────────────────────────────────────

interface ItalianResult {
 ral: number;
 inpsEmployee: number;
 taxableIncome: number;
 irpefGross: number;
 detrazioni: number;
 irpefNet: number;
 addizionali: number;
 totalTax: number;
 netAnnual: number;
 netMonthly: number;
 effectiveRate: number;
}

function calculateItalianNet(ral: number, maritalStatus: string, children: number): ItalianResult {
 const inpsEmployee = ral * INPS_EMPLOYEE_RATE;
 const taxableIncome = ral - inpsEmployee;

 // IRPEF progressive
 const irpefGross = calculateIrpefGross(taxableIncome, defaultTicinoCalculatorTaxYear());

 // Detrazioni: lavoro dipendente (art. 13, con +65 e ulteriore detrazione), coniuge
 // a carico (art. 12 c.1 lett. a-b). Figli: la detrazione di 950 EUR spetta solo
 // ai figli da 21 a 29 anni; il comparatore non chiede l'eta', quindi i figli sono
 // minorenni e non danno detrazione (assegno unico: sistema separato, non incluso).
 let detrazioni = calculateEmployeeDeduction(taxableIncome);
 if (maritalStatus === 'MARRIED') detrazioni += calculateSpouseDeduction(taxableIncome);
 detrazioni += calculateChildrenDeduction(taxableIncome, Array.from({ length: children }, () => 0));

 const irpefNet = Math.max(0, irpefGross - detrazioni);
 const addizionali = taxableIncome * (ADDIZIONALE_REGIONALE_AVG + ADDIZIONALE_COMUNALE_AVG);
 const totalTax = inpsEmployee + irpefNet + addizionali;
 const netAnnual = ral - totalTax;

 return {
 ral,
 inpsEmployee,
 taxableIncome,
 irpefGross,
 detrazioni,
 irpefNet,
 addizionali,
 totalTax,
 netAnnual,
 netMonthly: netAnnual / 13, // 13 mensilità in Italia
 effectiveRate: (totalTax / ral) * 100,
 };
}

// ─── Calculate Swiss Net from gross salary ───────────────────────────────

interface SwissResult {
 grossCHF: number;
 avs: number;
 ac: number;
 laa: number;
 ijm: number;
 lpp: number;
 totalSocial: number;
 taxRate: number;
 taxes: number;
 healthInsurance: number;
 netAnnual: number;
 netMonthly: number;
 effectiveRate: number;
}

function calculateSwissNet(grossCHF: number, ageGroup: string, maritalStatus: string, healthInsurance: number): SwissResult {
 const avs = grossCHF * AVS_RATE;
 const ac = Math.min(grossCHF, AC_SALARY_CAP_CHF) * AC_RATE;
 const laa = grossCHF * LAA_RATE;
 const ijm = grossCHF * IJM_RATE;
 // LPP sul salario coordinato (minimo legale), come il motore principale.
 const lpp = lppCoordinatedSalaryCHF(grossCHF) * (LPP_RATES[ageGroup] || 0.05);
 const totalSocial = avs + ac + laa + ijm + lpp;

 const taxRate = getRalComparatorSwissTaxRate(grossCHF, maritalStatus);
 const taxes = grossCHF * taxRate;
 const healthAnnual = healthInsurance * 12;

 const netAnnual = grossCHF - totalSocial - taxes - healthAnnual;

 return {
 grossCHF,
 avs, ac, laa, ijm, lpp,
 totalSocial,
 taxRate,
 taxes,
 healthInsurance: healthAnnual,
 netAnnual,
 netMonthly: netAnnual / 12,
 effectiveRate: ((totalSocial + taxes + healthAnnual) / grossCHF) * 100,
 };
}

// ─── Component ───────────────────────────────────────────────────────────

const RalComparator: React.FC<{ userProfile?: UserProfileData | null }> = ({ userProfile }) => {
 const { t } = useTranslation();
 const { rate: chfEurRate, loading: rateLoading } = useExchangeRate();
 const [grossSalary, setGrossSalary] = useState(75000);

 // Prefill salary from user profile
 useEffect(() => {
 Analytics.trackPageView('/simulatori/ral-comparator/', 'RAL Comparator');
 Analytics.trackUIInteraction('ral_comparator', 'screen', 'view', 'open', undefined, 'calculator.ral_comparator.open');
 }, []);

 useEffect(() => {
 if (userProfile?.grossSalary) {
 const s = parseFloat(userProfile.grossSalary);
 if (!isNaN(s) && s > 0) setGrossSalary(s);
 }
 }, [userProfile]);
 const [maritalStatus, setMaritalStatus] = useState<'SINGLE' | 'MARRIED'>('SINGLE');
 const [children, setChildren] = useState(0);
 const [ageGroup, setAgeGroup] = useState('25-34');
 const [healthInsurance, setHealthInsurance] = useState<number>(() => ticinoAdultAveragePremium().chf);
 const [showDetails, setShowDetails] = useState(false);

 // CHF/EUR rate from API (e.g. 0.94 = 1 CHF → 0.94 EUR)
 // EUR/CHF = 1/chfEurRate (e.g. 1.064 = 1 EUR → 1.064 CHF)
 const eurChfRate = chfEurRate > 0 ? 1 / chfEurRate : 1.06;

 // Same gross in EUR → compare IT job vs CH job
 const itResult = useMemo(() => calculateItalianNet(grossSalary, maritalStatus, children), [grossSalary, maritalStatus, children]);
 
 // Convert EUR gross to CHF for Swiss calculation
 const grossCHF = grossSalary * eurChfRate;
 const chResult = useMemo(() => calculateSwissNet(grossCHF, ageGroup, maritalStatus, healthInsurance), [grossCHF, ageGroup, maritalStatus, healthInsurance]);

 // Compare: monthly net in EUR
 const itNetMonthlyEUR = itResult.netMonthly;
 const chNetMonthlyEUR = chResult.netMonthly * chfEurRate;
 const diff = chNetMonthlyEUR - itNetMonthlyEUR;
 const diffPercent = itNetMonthlyEUR > 0 ? ((diff / itNetMonthlyEUR) * 100) : 0;

 const formatCurrency = (amount: number, currency: string = '€') => {
 return `${currency} ${Math.round(amount).toLocaleString('it-IT')}`;
 };

 return (
 <div className="space-y-6">
 {/* Header */}
 <div className="bg-gradient-to-br from-success-subtle to-success-subtle rounded-2xl p-4 sm:p-6 border border-success-border">
 <div className="flex items-center gap-3 mb-2">
 <div className="p-2 bg-success-subtle rounded-xl">
 <ArrowLeftRight className="w-6 h-6 text-success" />
 </div>
 <h2 className="text-2xl font-bold font-display text-success">{t('ral.title')}</h2>
 </div>
 <p className="text-success text-sm">{t('ral.subtitle')}</p>
 </div>

 {/* Input Controls */}
 <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
 <div className="bg-surface rounded-xl p-4 border border-edge">
 <label className="block text-sm font-bold text-body mb-2">{t('ral.grossSalary')}</label>
 <div className="relative">
 <Euro className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
 <input
 type="number"
 inputMode="numeric"
 value={grossSalary}
 onChange={(e) => {
 const value = Number(e.target.value) || 0;
 setGrossSalary(value);
 Analytics.trackInputChange('ral_gross_salary', value);
 }}
 className="w-full pl-9 pr-4 py-2.5 rounded-lg border border-edge bg-surface-alt text-strong font-bold"
 min={15000}
 max={500000}
 step={1000}
 aria-label="RAL lorda annuale in euro"
 />
 </div>
 <input
 type="range"
 min={15000}
 max={250000}
 step={1000}
 value={grossSalary}
 onChange={(e) => {
 const value = Number(e.target.value);
 setGrossSalary(value);
 Analytics.trackInputChange('ral_gross_salary_slider', value);
 }}
 className="w-full mt-2 accent-success"
 aria-label="Regola RAL lorda annuale"
 />
 <div className="flex justify-between text-xs text-muted mt-1">
 <span>€15k</span>
 <span>€250k</span>
 </div>
 </div>

 <div className="bg-surface rounded-xl p-4 border border-edge">
 <label className="block text-sm font-bold text-body mb-2">{t('ral.exchangeRate')}</label>
 <div className="flex items-center gap-2 px-4 py-2.5 rounded-lg border border-edge bg-surface-alt">
 <span className="font-bold text-strong">1 EUR = {eurChfRate.toFixed(4)} CHF</span>
 {rateLoading && <RefreshCw size={14} className="animate-spin text-muted" />}
 </div>
 <p className="text-xs text-muted mt-1">{t('exchange.liveRate') || 'Tasso di cambio live CHF/EUR'}</p>
 </div>

 <div className="bg-surface rounded-xl p-4 border border-edge">
 <label className="block text-sm font-bold text-body mb-2">{t('ral.maritalStatus')}</label>
 <select
 value={maritalStatus}
 onChange={(e) => {
 const value = e.target.value as 'SINGLE' | 'MARRIED';
 setMaritalStatus(value);
 Analytics.trackInputChange('ral_marital_status', value);
 }}
 className="w-full px-4 py-2.5 rounded-lg border border-edge bg-surface-alt text-strong font-bold"
 aria-label="Stato civile"
 >
 <option value="SINGLE">{t('ral.single')}</option>
 <option value="MARRIED">{t('ral.married')}</option>
 </select>
 </div>

 <div className="bg-surface rounded-xl p-4 border border-edge">
 <label className="block text-sm font-bold text-body mb-2">{t('ral.children')}</label>
 <select
 value={children}
 onChange={(e) => {
 const value = Number(e.target.value);
 setChildren(value);
 Analytics.trackInputChange('ral_children', value);
 }}
 className="w-full px-4 py-2.5 rounded-lg border border-edge bg-surface-alt text-strong font-bold"
 aria-label="Numero di figli a carico"
 >
 {[0, 1, 2, 3, 4].map(n => <option key={n} value={n}>{n}</option>)}
 </select>
 </div>

 <div className="bg-surface rounded-xl p-4 border border-edge">
 <label className="block text-sm font-bold text-body mb-2">{t('ral.ageGroup')}</label>
 <select
 value={ageGroup}
 onChange={(e) => {
 setAgeGroup(e.target.value);
 Analytics.trackInputChange('ral_age_group', e.target.value);
 }}
 className="w-full px-4 py-2.5 rounded-lg border border-edge bg-surface-alt text-strong font-bold"
 aria-label="Fascia di età"
 >
 <option value="25-34">25-34</option>
 <option value="35-44">35-44</option>
 <option value="45-54">45-54</option>
 <option value="55+">55+</option>
 </select>
 </div>

 <div className="bg-surface rounded-xl p-4 border border-edge">
 <label className="block text-sm font-bold text-body mb-2">{t('ral.healthInsurance')}</label>
 <input
 type="number"
 step="0.1"
 inputMode="decimal"
 value={healthInsurance}
 onChange={(e) => {
 const value = Number(e.target.value) || 0;
 setHealthInsurance(value);
 Analytics.trackInputChange('ral_health_insurance', value);
 }}
 className="w-full px-4 py-2.5 rounded-lg border border-edge bg-surface-alt text-strong font-bold"
 min={0}
 max={1500}
 aria-label="Costo assicurazione sanitaria mensile in CHF"
 />
 <p className="text-xs text-muted mt-1">{t('ral.healthInsuranceNote')}</p>
 </div>
 </div>

 {/* Big Result Card */}
 <div className={`rounded-2xl p-4 sm:p-6 border-2 ${diff > 0 ? 'bg-success-subtle border-success-border' : diff < 0 ? 'bg-danger-subtle border-danger-border' : 'bg-surface-alt border-edge'}`}>
 <div className="text-center space-y-2">
 <div className="flex items-center justify-center gap-2">
 {diff > 0 ? <TrendingUp className="w-6 h-6 text-success" /> : diff < 0 ? <TrendingDown className="w-6 h-6 text-danger" /> : <Minus className="w-6 h-6 text-subtle" />}
 <p className="text-sm font-bold text-subtle">{t('ral.monthlyDifference')}</p>
 </div>
 <p className={`text-4xl font-bold ${diff > 0 ? 'text-success' : diff < 0 ? 'text-danger' : 'text-subtle'}`}>
 {diff > 0 ? '+' : ''}{formatCurrency(diff)} /mese
 </p>
 <p className="text-sm text-muted">
 {t('ral.swissAdvantage')}: {diff > 0 ? '+' : ''}{diffPercent.toFixed(1)}%
 </p>
 </div>
 </div>

 {/* Side-by-Side Comparison */}
 <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
 {/* Italy Card */}
 <div className="bg-surface rounded-2xl border border-edge overflow-hidden">
 <div className="bg-gradient-to-r from-success-strong via-surface to-danger-strong h-1.5" />
 <div className="p-5 space-y-4">
 <div className="flex items-center gap-2">
 <span className="text-2xl">🇮🇹</span>
 <h3 className="text-lg font-bold font-display text-strong">{t('ral.italyTitle')}</h3>
 </div>

 <div className="space-y-2">
 <div className="flex justify-between">
 <span className="text-sm text-subtle">RAL</span>
 <span className="font-bold">{formatCurrency(itResult.ral)}</span>
 </div>
 <div className="flex justify-between text-danger">
 <span className="text-sm">INPS ({(INPS_EMPLOYEE_RATE * 100).toFixed(1)}%)</span>
 <span className="font-bold">-{formatCurrency(itResult.inpsEmployee)}</span>
 </div>
 <div className="flex justify-between text-danger">
 <span className="text-sm">IRPEF</span>
 <span className="font-bold">-{formatCurrency(itResult.irpefNet)}</span>
 </div>
 <div className="flex justify-between text-danger">
 <span className="text-sm">{t('ral.addizionali')}</span>
 <span className="font-bold">-{formatCurrency(itResult.addizionali)}</span>
 </div>
 <hr className="border-edge" />
 <div className="flex justify-between">
 <span className="font-bold text-strong">{t('ral.netAnnual')}</span>
 <span className="font-bold text-lg text-success">{formatCurrency(itResult.netAnnual)}</span>
 </div>
 <div className="flex justify-between">
 <span className="text-sm text-muted">{t('ral.netMonthly')} (×13)</span>
 <span className="font-bold text-success">{formatCurrency(itResult.netMonthly)}</span>
 </div>
 <div className="mt-2 p-2 bg-surface-alt rounded-lg">
 <span className="text-sm text-muted">{t('ral.effectiveRate')}: <b>{itResult.effectiveRate.toFixed(1)}%</b></span>
 </div>
 </div>
 </div>
 </div>

 {/* Switzerland Card */}
 <div className="bg-surface rounded-2xl border border-edge overflow-hidden">
 <div className="bg-gradient-to-r from-danger-strong via-danger-strong to-danger-strong h-1.5 relative">
 <div className="absolute inset-0 flex items-center justify-center">
 <div className="w-3 h-3 bg-surface [clip-path:polygon(35%_0,_65%_0,_65%_35%,_100%_35%,_100%_65%,_65%_65%,_65%_100%,_35%_100%,_35%_65%,_0_65%,_0_35%,_35%_35%)]" />
 </div>
 </div>
 <div className="p-5 space-y-4">
 <div className="flex items-center gap-2">
 <span className="text-2xl">🇨🇭</span>
 <h3 className="text-lg font-bold font-display text-strong">{t('ral.swissTitle')}</h3>
 </div>

 <div className="space-y-2">
 <div className="flex justify-between">
 <span className="text-sm text-subtle">{t('ral.grossCHF')}</span>
 <span className="font-bold">{formatCurrency(chResult.grossCHF, 'CHF')}</span>
 </div>
 <div className="flex justify-between text-sm text-muted">
 <span>({t('ral.equivalentEUR')})</span>
 <span>{formatCurrency(grossSalary)}</span>
 </div>
 <div className="flex justify-between text-danger">
 <span className="text-sm">AVS/AC/LAA/IJM</span>
 <span className="font-bold">-{formatCurrency(chResult.totalSocial - chResult.lpp, 'CHF')}</span>
 </div>
 <div className="flex justify-between text-danger">
 <span className="text-sm">LPP ({ageGroup})</span>
 <span className="font-bold">-{formatCurrency(chResult.lpp, 'CHF')}</span>
 </div>
 <div className="flex justify-between text-danger">
 <span className="text-sm">{t('ral.withholdingTax')} ({(chResult.taxRate * 100).toFixed(1)}%)</span>
 <span className="font-bold">-{formatCurrency(chResult.taxes, 'CHF')}</span>
 </div>
 <div className="flex justify-between text-danger">
 <span className="text-sm">{t('ral.healthIns')}</span>
 <span className="font-bold">-{formatCurrency(chResult.healthInsurance, 'CHF')}</span>
 </div>
 <hr className="border-edge" />
 <div className="flex justify-between">
 <span className="font-bold text-strong">{t('ral.netAnnual')}</span>
 <span className="font-bold text-lg text-success">{formatCurrency(chResult.netAnnual, 'CHF')}</span>
 </div>
 <div className="flex justify-between">
 <span className="text-sm text-muted">{t('ral.netMonthly')} (×12)</span>
 <span className="font-bold text-success">{formatCurrency(chResult.netMonthly, 'CHF')}</span>
 </div>
 <div className="flex justify-between">
 <span className="text-sm text-muted">{t('ral.inEUR')}</span>
 <span className="font-bold text-success">{formatCurrency(chResult.netMonthly * chfEurRate)}</span>
 </div>
 <div className="mt-2 p-2 bg-surface-alt rounded-lg">
 <span className="text-sm text-muted">{t('ral.effectiveRate')}: <b>{chResult.effectiveRate.toFixed(1)}%</b></span>
 </div>
 </div>
 </div>
 </div>
 </div>

 {/* Details toggle */}
 <button
 onClick={() => {
 const next = !showDetails;
 setShowDetails(next);
 Analytics.trackUIInteraction('ral_comparator', 'details', 'toggle', next ? 'open' : 'close', undefined, 'calculator.ral_comparator.toggle_details');
 }}
 className="flex items-center gap-2 text-sm font-bold text-muted hover:text-body transition-colors mx-auto"
 >
 {showDetails ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
 {t('ral.showDetails')}
 </button>

 {showDetails && (
 <div className="bg-surface rounded-2xl border border-edge p-5 space-y-4">
 <div className="flex items-center gap-2 mb-3">
 <Info className="w-5 h-5 text-accent" />
 <h4 className="font-bold text-strong">{t('ral.detailsTitle')}</h4>
 </div>
 
 <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm">
 <div>
 <h5 className="font-bold text-body mb-2">🇮🇹 {t('ral.italyDetails')}</h5>
 <table className="w-full">
 <tbody className="divide-y divide-edge">
 <tr><td className="py-1 text-muted">{t('ral.taxableIncome')}</td><td className="py-1 text-right font-mono">{formatCurrency(itResult.taxableIncome)}</td></tr>
 <tr><td className="py-1 text-muted">IRPEF lorda</td><td className="py-1 text-right font-mono">{formatCurrency(itResult.irpefGross)}</td></tr>
 <tr><td className="py-1 text-muted">{t('ral.deductions')}</td><td className="py-1 text-right font-mono text-success">-{formatCurrency(itResult.detrazioni)}</td></tr>
 <tr><td className="py-1 text-muted">IRPEF netta</td><td className="py-1 text-right font-mono">{formatCurrency(itResult.irpefNet)}</td></tr>
 <tr><td className="py-1 text-muted">{t('ral.addizionali')}</td><td className="py-1 text-right font-mono">{formatCurrency(itResult.addizionali)}</td></tr>
 </tbody>
 </table>
 </div>
 <div>
 <h5 className="font-bold text-body mb-2">🇨🇭 {t('ral.swissDetails')}</h5>
 <table className="w-full">
 <tbody className="divide-y divide-edge">
 <tr><td className="py-1 text-muted">AVS (5.3%)</td><td className="py-1 text-right font-mono">{formatCurrency(chResult.avs, 'CHF')}</td></tr>
 <tr><td className="py-1 text-muted">AC (1.1%)</td><td className="py-1 text-right font-mono">{formatCurrency(chResult.ac, 'CHF')}</td></tr>
 <tr><td className="py-1 text-muted">LAA (0.7%)</td><td className="py-1 text-right font-mono">{formatCurrency(chResult.laa, 'CHF')}</td></tr>
 <tr><td className="py-1 text-muted">IJM (0.8%)</td><td className="py-1 text-right font-mono">{formatCurrency(chResult.ijm, 'CHF')}</td></tr>
 <tr><td className="py-1 text-muted">LPP ({ageGroup})</td><td className="py-1 text-right font-mono">{formatCurrency(chResult.lpp, 'CHF')}</td></tr>
 </tbody>
 </table>
 </div>
 </div>

 <div className="mt-4 p-3 bg-warning-subtle rounded-xl border border-warning-border">
 <p className="text-sm text-warning">
 <Info className="inline w-3 h-3 mr-1" />
 {t('ral.disclaimer', { year: defaultTicinoCalculatorTaxYear(), parametersYear: PENSION_PARAMETERS_YEAR })}
 </p>
 </div>
 </div>
 )}
 {/* Inline ad between comparator and related tools */}
 <Suspense fallback={<div style={{ ['--ad-mh']: `${AD_SLOTS.ARTICLE_INLINE_MOBILE.placeholderMinHeight}px` } as React.CSSProperties} className="my-6 min-h-[var(--ad-mh)] [contain:content]" />}><AdSenseBanner adSlot={AD_SLOTS.ARTICLE_INLINE_MOBILE.slot} adFormat={AD_SLOTS.ARTICLE_INLINE_MOBILE.format} adLayout={AD_SLOTS.ARTICLE_INLINE_MOBILE.layout} fullWidthResponsive={false} className="my-6" /></Suspense>
 <PartnerRecommendations context="ral" />
 <Suspense fallback={null}><RelatedTools context="salary" /></Suspense>
 </div>
 );
};

export default RalComparator;
