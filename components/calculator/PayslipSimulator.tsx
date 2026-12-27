import React, { useState, useMemo, useEffect, Suspense } from 'react';
import { useTranslation, loadNamespaceTranslations } from '@/services/i18n';
import { TranslationNamespaceGate } from '@/components/shared/TranslationNamespaceGate';
import { FileText, Download, Info, ChevronDown, ChevronUp, Shield, Coins, User, Heart, Baby, Plus, Minus, AlertTriangle } from 'lucide-react';
import { lazyRetry } from '@/services/lazyRetry';

const RelatedTools = lazyRetry(() => import('@/components/shared/RelatedTools'));
const AdSenseBanner = lazyRetry(() => import('@/components/shared/AdSenseBanner'));
import { AD_SLOTS } from '@/services/adsenseSlots';
import { AC_SALARY_CAP_CHF, DEFAULT_TECH_PARAMS, DEFAULT_INPUTS } from '@/constants';
import { lppEmployeeContributionCHF, lppEmployeeRateForAge, PENSION_PARAMETERS_YEAR } from '@/services/pensionParameters';
import { ticinoTariffCode, ticinoTariffRate, ticinoTariffRateForMonthly, ticinoSourceTaxableIncomeCHF, type TicinoWithholdingTaxYear } from '@/services/withholdingTariffTi';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import type { UserProfileData } from '@/components/pages/UserProfile';
import { BONUS_CHILDREN_MAX, BONUS_CHILDREN_MIN, parseProfileChildren } from './bonusProfilePrefill';
import { ToolTitle } from '@/components/shared/StaticPageFrame';
import AmountInput from './AmountInput';
import type { SimulationInputs } from '@/types';

// Swiss social deduction rates from shared constants
const AVS_RATE = DEFAULT_TECH_PARAMS.avsRate;
const AD_RATE = DEFAULT_TECH_PARAMS.acRate;
const AD_CAP = AC_SALARY_CAP_CHF; // AD salary cap (constants.ts, locked to the official dataset)
const AINF_RATE = DEFAULT_TECH_PARAMS.laaRate;
const IJM_RATE = DEFAULT_TECH_PARAMS.ijmRate;

// LPP: stessa funzione del motore (`calculateSimulation`): aliquota del
// dipendente per eta' x salario COORDINATO, il minimo legale (soglia, deduzione
// di coordinamento, massimo assicurato e minimo coordinato da
// services/pensionParameters.ts). Molte casse assicurano di piu'.
const LPP_AGE_RATES = {
 lppRate25_34: DEFAULT_TECH_PARAMS.lppRate25_34,
 lppRate35_44: DEFAULT_TECH_PARAMS.lppRate35_44,
 lppRate45_54: DEFAULT_TECH_PARAMS.lppRate45_54,
 lppRate55_plus: DEFAULT_TECH_PARAMS.lppRate55_plus,
};

// Fasce d'eta' mostrate nel riquadro informativo (le aliquote sono quelle del motore).
const LPP_RATES: { minAge: number; maxAge: number; rate: number }[] = [
 { minAge: 25, maxAge: 34, rate: LPP_AGE_RATES.lppRate25_34 },
 { minAge: 35, maxAge: 44, rate: LPP_AGE_RATES.lppRate35_44 },
 { minAge: 45, maxAge: 54, rate: LPP_AGE_RATES.lppRate45_54 },
 { minAge: 55, maxAge: 65, rate: LPP_AGE_RATES.lppRate55_plus },
];

function getLppRate(age: number): number {
 return lppEmployeeRateForAge(age, LPP_AGE_RATES);
}

type Regime = Pick<SimulationInputs, 'frontierWorkerType' | 'distanceZone'>;
const DEFAULT_REGIME: Regime = { frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM' };

// Imposta alla fonte: tariffa ufficiale AFC del Ticino (non piu' una tabella
// semplificata). Il tipo di frontaliere sceglie la tariffa come nel motore:
// nuovo entro 20 km R (single, U con figli) o S (coniugato con un solo
// reddito), che incorporano gia' il tetto dell'80% dell'Accordo; vecchio e oltre
// 20 km A/B/C/H (oltre 20 km W/X/Y/Z dal 2027). La busta
// paga qui non mostra gli assegni familiari, ma la riga si cerca sulla base imponibile
// dell'AFC e del motore: lordo + assegni (ticinoSourceTaxableIncomeCHF).
export function getWithholdingRate(annualGross: number, maritalStatus: 'single' | 'married', children: number, year: TicinoWithholdingTaxYear = defaultTicinoCalculatorTaxYear(), regime: Regime = DEFAULT_REGIME): number {
 const outsideAgreement = regime.distanceZone === 'OVER_20KM';
 const code = ticinoTariffCode({
  maritalStatus: maritalStatus === 'married' ? 'MARRIED' : 'SINGLE',
  children,
  spouseWorks: false,
  newFrontierWithin20km: regime.frontierWorkerType === 'NEW' && !outsideAgreement,
  abroadOutsideAgreement: outsideAgreement,
 }, year);
 return ticinoTariffRate(code, ticinoSourceTaxableIncomeCHF(annualGross, children), year);
}

/** Anno e aliquote che i testi della pagina citano: la stessa tariffa del calcolo. */
function payslipTextParams(year: TicinoWithholdingTaxYear, locale: string): Record<string, string | number> {
 const rate = (code: string, monthly: number) => (ticinoTariffRateForMonthly(code, monthly, year) * 100)
  .toLocaleString(locale === 'en' ? 'en' : 'it', { maximumFractionDigits: 1 });
 return {
  year, parametersYear: PENSION_PARAMETERS_YEAR,
  old3: rate('A0', 3000), old5: rate('A0', 5000), old15: rate('A0', 15000),
  new3: rate('R0', 3000), new5: rate('R0', 5000), new15: rate('R0', 15000),
 };
}

interface PayslipResult {
 grossMonthly: number;
 avs: number;
 ad: number;
 ainf: number;
 ijm: number;
 lpp: number;
 taxSource: number;
 totalDeductions: number;
 netMonthly: number;
}

function calculatePayslip(grossAnnual: number, age: number, maritalStatus: 'single' | 'married', children: number, year: TicinoWithholdingTaxYear, regime: Regime): PayslipResult {
 const grossMonthly = grossAnnual / 12;

 // Social deductions (monthly)
 const avs = grossMonthly * AVS_RATE;
 const adBase = Math.min(grossAnnual, AD_CAP);
 const ad = (adBase * AD_RATE) / 12;
 const ainf = grossMonthly * AINF_RATE;
 const ijm = grossMonthly * IJM_RATE;

 // LPP (salario coordinato, stessa funzione del motore)
 const lpp = lppEmployeeContributionCHF(grossAnnual, age, LPP_AGE_RATES) / 12;

 // Withholding tax
 const taxRate = getWithholdingRate(grossAnnual, maritalStatus, children, year, regime);
 const taxSource = grossMonthly * taxRate;

 const totalDeductions = avs + ad + ainf + ijm + lpp + taxSource;
 const netMonthly = grossMonthly - totalDeductions;

 return { grossMonthly, avs, ad, ainf, ijm, lpp, taxSource, totalDeductions, netMonthly };
}

// --- Reusable UI Components (matching InputCard style) ---

const InfoTooltip = ({ text }: { text: string }) => {
 const [open, setOpen] = React.useState(false);
 const ref = React.useRef<HTMLButtonElement>(null);
 React.useEffect(() => {
 if (!open) return;
 const close = (e: MouseEvent | TouchEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
 document.addEventListener('mousedown', close);
 document.addEventListener('touchstart', close);
 return () => { document.removeEventListener('mousedown', close); document.removeEventListener('touchstart', close); };
 }, [open]);
 return (
 <button ref={ref} type="button" onClick={() => setOpen(v => !v)} aria-label="Info" className="group relative inline-flex items-center justify-center w-11 h-11 -my-3.5 -mr-2 -ml-1 cursor-help z-50">
 <Info size={12} className="text-muted hover:text-info transition-colors" />
 <div className={`absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-48 p-2.5 bg-surface-raised text-body text-xs font-medium leading-relaxed rounded-xl shadow-xl border border-edge text-center ${open ? 'block' : 'hidden group-hover:block'}`}>
 {text}
 <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-heading"></div>
 </div>
 </button>
 );
};

const StepperInput = ({ value, onChange, min = 0, max, label, icon: Icon, iconColor ="text-muted", tooltip, inputId, ariaLabel }: any) => (
 <div className="space-y-2">
 {label && <label htmlFor={inputId} className="text-xs font-bold text-subtle uppercase tracking-wide flex items-center gap-1.5 min-h-4">{Icon && <Icon size={12} className={iconColor}/>} {label} {tooltip && <InfoTooltip text={tooltip} />}</label>}
 <div className="flex items-center bg-surface-alt border border-edge rounded-xl overflow-hidden h-12 shadow-sm focus-within:ring-2 focus-within:ring-accent/20 focus-within:border-accent transition-[color,background-color,border-color,box-shadow,transform]">
 <button
 onClick={() => onChange(Math.max(min, value - 1))}
 className="min-w-[48px] w-12 h-full flex items-center justify-center text-muted hover:text-accent hover:bg-surface-raised active:scale-90 transition-[color,background-color,border-color,box-shadow,transform] border-r border-edge"
 aria-label={`${ariaLabel || label || 'Valore'}: diminuisci`}
 type="button"
 >
 <Minus size={16} strokeWidth={2.5} />
 </button>
 <div className="flex-1 h-full relative flex items-center justify-center bg-surface/50">
 <input
 id={inputId}
 type="number"
 inputMode="numeric"
 value={value}
 onChange={(e) => {
 let v = parseInt(e.target.value);
 if (isNaN(v)) v = min;
 v = Math.max(min, v);
 if (max !== undefined) v = Math.min(max, v);
 onChange(v);
 }}
 min={min}
 max={max}
 className="w-full h-full min-h-[48px] min-w-[48px] bg-transparent text-center font-bold text-base text-body outline-none focus-visible:ring-2 focus-visible:ring-accent appearance-none px-2 py-3"
 aria-label={ariaLabel || label || 'Valore numerico'}
 />
 </div>
 <button
 onClick={() => onChange(max ? Math.min(max, value + 1) : value + 1)}
 className="min-w-[48px] w-12 h-full flex items-center justify-center text-muted hover:text-accent hover:bg-surface-raised active:scale-90 transition-[color,background-color,border-color,transform] border-l border-edge"
 aria-label={`${ariaLabel || label || 'Valore'}: aumenta`}
 type="button"
 >
 <Plus size={16} strokeWidth={2.5} />
 </button>
 </div>
 </div>
);

const SALARY_MIN = 0;
const SALARY_MAX = 500_000;

interface PayslipProps {
 userProfile?: UserProfileData | null;
 /** Tipo di frontaliere e distanza gia' scelti nel calcolatore. */
 frontierWorkerType?: SimulationInputs['frontierWorkerType'];
 distanceZone?: SimulationInputs['distanceZone'];
}

const PayslipSimulator: React.FC<PayslipProps> = ({ userProfile, frontierWorkerType = DEFAULT_REGIME.frontierWorkerType, distanceZone = DEFAULT_REGIME.distanceZone }) => {
 const { t, locale } = useTranslation();
 const [grossAnnual, setGrossAnnual] = useState(DEFAULT_INPUTS.annualIncomeCHF);
 const [age, setAge] = useState(DEFAULT_INPUTS.age);
 const [maritalStatus, setMaritalStatus] = useState<'single' | 'married'>(DEFAULT_INPUTS.maritalStatus === 'SINGLE' ? 'single' : 'married');
 const [children, setChildren] = useState(DEFAULT_INPUTS.children);
 const [showInfo, setShowInfo] = useState(false);
 const [salaryError, setSalaryError] = useState<string | null>(null);
 const [regime, setRegime] = useState<Regime>({ frontierWorkerType, distanceZone });
 // The calculator fills its inputs after mount (shared link, saved data).
 useEffect(() => setRegime({ frontierWorkerType, distanceZone }), [frontierWorkerType, distanceZone]);

 const handleSalaryChange = (val: number) => {
 if (val < SALARY_MIN) { setSalaryError(t('input.salaryErrorNegative')); return; }
 if (val > SALARY_MAX) { setSalaryError(t('input.salaryErrorMax')); return; }
 setSalaryError(null);
 setGrossAnnual(val);
 };

 // Prefill from user profile when available
 useEffect(() => {
 if (!userProfile) return;
 if (userProfile.grossSalary) {
 const salary = parseFloat(userProfile.grossSalary);
 if (!isNaN(salary) && salary > 0) setGrossAnnual(salary);
 }
 if (userProfile.age) {
 const midpoints: Record<string, number> = { '18-25': 22, '26-35': 30, '36-45': 40, '46-55': 50, '56-65': 60, '65+': 67 };
 if (midpoints[userProfile.age]) setAge(midpoints[userProfile.age]);
 }
 if (userProfile.familySituation) {
 setMaritalStatus(userProfile.familySituation === 'married' ? 'married' : 'single');
 }
 const profileChildren = parseProfileChildren(userProfile.children);
 if (profileChildren !== null) setChildren(profileChildren);
 }, [userProfile]);

 const tariffYear = defaultTicinoCalculatorTaxYear();
 const result = useMemo(() => calculatePayslip(grossAnnual, age, maritalStatus, children, tariffYear, regime), [grossAnnual, age, maritalStatus, children, tariffYear, regime]);
 const lppRate = getLppRate(age);
 const taxRate = getWithholdingRate(grossAnnual, maritalStatus, children, tariffYear, regime);
 const textParams = payslipTextParams(tariffYear, locale);

 const deductions = [
 { key: 'avs', label: t('payslip.avs'), desc: t('payslip.avsDesc'), rate: AVS_RATE, amount: result.avs },
 { key: 'ad', label: t('payslip.ad'), desc: t('payslip.adDesc'), rate: AD_RATE, amount: result.ad },
 { key: 'ainf', label: t('payslip.ainf'), desc: t('payslip.ainfDesc'), rate: AINF_RATE, amount: result.ainf },
 { key: 'ijm', label: t('payslip.ijm'), desc: t('payslip.ijmDesc'), rate: IJM_RATE, amount: result.ijm },
 { key: 'lpp', label: t('payslip.lpp'), desc: t('payslip.lppDesc'), rate: lppRate, amount: result.lpp },
 { key: 'tax', label: t('payslip.taxSource'), desc: t('payslip.taxSourceDesc'), rate: taxRate, amount: result.taxSource },
 ];

 const fmt = (n: number) => n.toLocaleString('de-CH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
 const pct = (n: number) => (n * 100).toFixed(1) + '%';

 const renderAliquoteCard = (extraClassName = '') => (
 <div className={`bg-surface rounded-2xl border border-edge shadow-sm overflow-hidden ${extraClassName}`}>
 <button
 onClick={() => setShowInfo(!showInfo)}
 className="w-full flex items-center justify-between p-4 rounded-xl transition-colors duration-300 group cursor-pointer hover:bg-surface-alt"
 aria-label={t('payslip.lppAgeRates')}
 >
 <div className="flex items-center gap-3">
 <div className={`p-2 rounded-lg transition-colors ${showInfo ? 'bg-warning-subtle text-warning' : 'bg-surface-raised text-muted'}`}>
 <Info size={18} />
 </div>
 <span className={`text-sm font-bold transition-colors ${showInfo ? 'text-strong' : 'text-subtle'}`}>
 {t('payslip.lppAgeRates')}
 </span>
 </div>
 <div className={`transition-transform duration-300 ${showInfo ? 'rotate-180 text-accent' : 'text-muted'}`}>
 <ChevronDown size={18} />
 </div>
 </button>
 {showInfo && (
 <div className="px-5 pb-4 text-xs text-subtle bg-warning-subtle/50 border-t border-edge space-y-1 pt-3">
 {LPP_RATES.map(r => (
 <div key={r.minAge} className={`flex items-center justify-between py-1 px-2 rounded-lg ${age >= r.minAge && age <= r.maxAge ? 'font-bold text-warning bg-warning-subtle' : ''}`}>
 <span>{r.minAge}-{r.maxAge} {t('payslip.age').toLowerCase()}</span>
 <span>{(r.rate * 100).toFixed(1)}%</span>
 </div>
 ))}
 <p className="mt-2 text-xs text-muted">{t('payslip.anniFiglio')}</p>
 </div>
 )}
 </div>
 );

 const handleExportPdf = async () => {
 const { default: jsPDF } = await import('jspdf');
 const { default: autoTable } = await import('jspdf-autotable');
 const doc = new jsPDF();
 doc.setFontSize(16);
 doc.text(t('payslip.title'), 14, 20);
 doc.setFontSize(10);
 doc.text(`${t('payslip.grossSalary')}: CHF ${fmt(grossAnnual)} | ${t(regime.frontierWorkerType === 'NEW' ? 'input.newFrontier' : 'input.oldFrontier')}, ${t(regime.distanceZone === 'OVER_20KM' ? 'input.over20km' : 'input.within20km')}`, 14, 30);
 doc.text(`${t('payslip.age')}: ${age} | ${t('payslip.maritalStatus')}: ${maritalStatus === 'single' ? t('payslip.single') : t('payslip.married')} | ${t('payslip.children')}: ${children}`, 14, 36);

 autoTable(doc, {
 startY: 44,
 head: [[t('payslip.deduction'), t('payslip.rate'), t('payslip.amount') + ' (CHF)']],
 body: [
 ...deductions.map(d => [d.label, pct(d.rate), fmt(d.amount)]),
 [{ content: t('payslip.totalDeductions'), styles: { fontStyle: 'bold' } }, '', { content: fmt(result.totalDeductions), styles: { fontStyle: 'bold' } }],
 [{ content: t('payslip.netSalary'), styles: { fontStyle: 'bold', textColor: [22, 163, 74] } }, '', { content: 'CHF ' + fmt(result.netMonthly), styles: { fontStyle: 'bold', textColor: [22, 163, 74] } }],
 ],
 });

 doc.setFontSize(8);
 doc.setTextColor(128);
 doc.text(t('payslip.disclaimer', textParams), 14, (doc as any).lastAutoTable.finalY + 10, { maxWidth: 180 });
 doc.save('busta-paga-svizzera.pdf');
 };

 return (
 <div className="space-y-6">
 {/* Header */}
 <div className="text-center">
 <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-warning-subtle text-warning text-xs font-semibold mb-3">
 <FileText size={16} />
 {t('strumenti.payslip')}
 </div>
 <ToolTitle className="text-2xl sm:text-3xl font-bold font-display text-strong">{t('payslip.title')}</ToolTitle>
 <p className="text-subtle mt-2 max-w-2xl mx-auto">{t('payslip.subtitle')}</p>
 </div>

 <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
 {/* Input Panel — styled like InputCard */}
 <div className="lg:col-span-2 space-y-3">
 {/* Section 1: Income & Demographics */}
 <div className="bg-surface rounded-2xl border border-edge shadow-sm p-5 space-y-6">
 {/* Income Input — Prominent (matching InputCard) */}
 <div className="space-y-2">
 <label className="text-xs font-bold text-muted uppercase tracking-wide flex items-center gap-1.5">
 <Coins size={14} className="text-warning"/> {t('payslip.grossSalary')}
 <InfoTooltip text={t('payslip.grossMonthly') + ': CHF ' + fmt(grossAnnual / 12)} />
 </label>
 <div className="relative group transition-transform duration-200 focus-within:scale-[1.01]">
 <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
 <span className="text-muted font-bold text-lg">CHF</span>
 </div>
 <AmountInput
 value={grossAnnual}
 onValueChange={(val) => handleSalaryChange(Math.max(SALARY_MIN, Math.min(SALARY_MAX, val)))}
 className={`w-full pl-14 pr-4 py-4 bg-surface-alt border-2 rounded-2xl focus-visible:ring-4 outline-none transition-[color,background-color,border-color,box-shadow] font-bold text-strong text-2xl tracking-tight ${salaryError ? 'border-danger focus-visible:border-danger focus-visible:ring-danger/10' : 'border-edge focus-visible:border-accent focus-visible:ring-accent/10'}`}
 placeholder="0"
 aria-label="Stipendio lordo annuale in CHF"
 />
 </div>
 {salaryError && (
 <p className="text-sm text-danger font-semibold mt-1 flex items-center gap-1">
 <AlertTriangle size={12} /> {salaryError}
 </p>
 )}
 </div>

 {/* Demographics Grid */}
 <div className="grid grid-cols-[2fr_3fr] sm:grid-cols-2 gap-3 sm:gap-4">
 <StepperInput inputId="payslip-age" label={t('payslip.age')} value={age} onChange={setAge} min={18} max={65} icon={User} iconColor="text-accent" tooltip={t('payslip.lppAgeRates')} />
 {/* Marital Status */}
 <div className="space-y-1.5">
 <label htmlFor="payslip-status" className="text-xs font-bold text-subtle uppercase tracking-wide flex items-center gap-1.5 min-h-4">
 <Heart size={12} className="text-danger"/> {t('payslip.maritalStatus')}
 </label>
 <div className="relative">
 <select
 id="payslip-status"
 value={maritalStatus}
 onChange={e => setMaritalStatus(e.target.value as 'single' | 'married')}
 className="w-full h-11 pl-2.5 sm:pl-3 pr-8 bg-surface-alt border border-edge rounded-xl text-xs font-semibold sm:font-bold appearance-none outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/10 transition-[color,background-color,border-color,box-shadow] cursor-pointer text-body"
 >
 <option value="single">{t('payslip.single')}</option>
 <option value="married">{t('payslip.married')}</option>
 </select>
 <ChevronDown size={14} className="absolute right-3 top-3.5 text-muted pointer-events-none"/>
 </div>
 </div>
 </div>
 </div>

 {/* Frontier type: it picks the withholding tariff */}
 <div className="bg-surface rounded-2xl border border-edge shadow-sm p-5 space-y-3">
 <h3 className="text-xs font-bold text-muted uppercase tracking-widest">{t('input.frontierType')}</h3>
 {([
  ['frontierWorkerType', [['NEW', 'input.newFrontier'], ['OLD', 'input.oldFrontier']]],
  ['distanceZone', [['WITHIN_20KM', 'input.within20km'], ['OVER_20KM', 'input.over20km']]],
 ] as const).map(([field, options]) => (
  <div key={field} className="grid grid-cols-2 gap-2">
   {options.map(([value, labelKey]) => (
    <button
     key={value}
     type="button"
     aria-pressed={regime[field] === value}
     onClick={() => setRegime(prev => ({ ...prev, [field]: value }))}
     className={`min-h-[44px] rounded-xl border px-2 py-2 text-xs font-bold leading-snug transition-colors ${regime[field] === value ? 'border-accent bg-accent-subtle text-accent' : 'border-edge bg-surface-alt text-subtle hover:bg-surface-raised'}`}
    >
     {t(labelKey)}
    </button>
   ))}
  </div>
 ))}
 </div>

 {/* Section 2: Family */}
 <div className="bg-surface rounded-2xl border border-edge shadow-sm p-5 space-y-5">
 <h3 className="text-xs font-bold text-muted uppercase tracking-widest flex items-center gap-2">
 <Baby size={14} className="text-danger"/> {t('payslip.children')}
 </h3>
 <StepperInput
 inputId="payslip-children"
 label={null}
 ariaLabel={t('input.dependentChildren')}
 value={children}
 onChange={setChildren}
 min={BONUS_CHILDREN_MIN}
 max={BONUS_CHILDREN_MAX}
 icon={Baby}
 iconColor="text-danger"
 />
 </div>

 {/* Section 3: LPP Rates Info */}
 {renderAliquoteCard('hidden lg:block')}
 </div>

 {/* Results Panel */}
 <div className="lg:col-span-3 bg-surface rounded-2xl border border-edge p-6">
 <div className="flex items-center justify-between mb-4">
 <h3 className="text-lg font-bold font-display text-strong">{t('payslip.resultTitle')}</h3>
 <button
 onClick={handleExportPdf}
 className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-warning-subtle text-warning text-sm font-semibold hover:bg-warning-subtle transition-colors"
 aria-label={t('payslip.exportPdf')}
 >
 <Download size={14} />
 {t('payslip.exportPdf')}
 </button>
 </div>

 {/* Gross salary header */}
 <div className="bg-surface-alt rounded-xl p-4 mb-4">
 <div className="flex justify-between items-center">
 <span className="text-sm font-semibold text-subtle">{t('payslip.grossMonthly')}</span>
 <span className="text-xl font-bold text-strong tabular-nums">CHF {fmt(result.grossMonthly)}</span>
 </div>
 </div>

 {/* Deductions table */}
 <div className="space-y-2">
 {deductions.map(d => (
 <div key={d.key} className="flex items-center justify-between py-2.5 px-3 rounded-lg hover:bg-surface-raised/30 transition-colors group">
 <div className="flex-1">
 <div className="text-sm font-semibold text-body">{d.label}</div>
 <div className="text-xs text-muted">{d.desc}</div>
 </div>
 <div className="text-right tabular-nums">
 <div className="text-xs text-muted">{pct(d.rate)}</div>
 <div className="text-sm font-semibold text-danger">-{fmt(d.amount)}</div>
 </div>
 </div>
 ))}
 </div>

 {/* Separator */}
 <div className="border-t border-edge my-4" />

 {/* Total deductions */}
 <div className="flex items-center justify-between py-2 px-3">
 <span className="text-sm font-bold text-body">{t('payslip.totalDeductions')}</span>
 <span className="text-lg font-bold text-danger tabular-nums">-CHF {fmt(result.totalDeductions)}</span>
 </div>

 {/* Net salary */}
 <div className="bg-success-subtle rounded-xl p-4 mt-3">
 <div className="flex items-center justify-between">
 <div>
 <div className="text-sm font-bold text-success">{t('payslip.netSalary')}</div>
 <div className="text-sm text-success tabular-nums">{t('payslip.netAnnual')}: CHF {fmt(result.netMonthly * 12)}</div>
 </div>
 <span className="text-2xl font-bold text-success tabular-nums">CHF {fmt(result.netMonthly)}</span>
 </div>
 </div>

 {/* Visual bar chart */}
 <div className="mt-6 space-y-2">
 {deductions.map(d => {
 const widthPct = (d.amount / result.grossMonthly) * 100;
 return (
 <div key={d.key + '-bar'} className="flex items-center gap-2">
 <span className="text-sm text-subtle w-32 sm:w-36 leading-tight">{d.label}</span>
 <div className="flex-1 bg-surface-raised rounded-full h-3 overflow-hidden">
 <div
 className="h-full bg-danger rounded-full transition-transform duration-500 origin-left [transform:scaleX(var(--bar-sx))]"
 style={{ ['--bar-sx']: `${Math.max(widthPct, 1) / 100}` } as React.CSSProperties}
 />
 </div>
 <span className="text-sm text-muted w-12 text-right">{pct(d.rate)}</span>
 </div>
 );
 })}
 <div className="flex items-center gap-2">
 <span className="text-xs font-bold text-success w-32 sm:w-36 leading-tight">{t('payslip.netSalary')}</span>
 <div className="flex-1 bg-surface-raised rounded-full h-3 overflow-hidden">
 <div
 className="h-full bg-success rounded-full transition-transform duration-500 origin-left [transform:scaleX(var(--bar-sx))]"
 style={{ ['--bar-sx']: `${result.netMonthly / result.grossMonthly}` } as React.CSSProperties}
 />
 </div>
 <span className="text-xs font-bold text-success w-12 text-right">{((result.netMonthly / result.grossMonthly) * 100).toFixed(1)}%</span>
 </div>
 </div>

 {/* Mobile: aliquote sotto il dettaglio busta paga */}
 {renderAliquoteCard('lg:hidden mt-6')}

 {/* Disclaimer */}
 <p className="text-xs text-muted mt-4 leading-relaxed">
 ⚠️ {t('payslip.disclaimer', textParams)}
 </p>
 <div className="flex items-center gap-1.5 mt-2 text-sm text-success">
 <Shield size={12} className="flex-shrink-0" />
 <span>{t('payslip.dataPrivacy')}</span>
 </div>
 </div>
 </div>
 {/* Inline ad between calculator and related tools */}
 <Suspense fallback={<div style={{ ['--ad-mh']: `${AD_SLOTS.ARTICLE_INLINE_MOBILE.placeholderMinHeight}px` } as React.CSSProperties} className="my-6 min-h-[var(--ad-mh)] [contain:content]" />}><AdSenseBanner adSlot={AD_SLOTS.ARTICLE_INLINE_MOBILE.slot} adFormat={AD_SLOTS.ARTICLE_INLINE_MOBILE.format} adLayout={AD_SLOTS.ARTICLE_INLINE_MOBILE.layout} fullWidthResponsive={false} className="my-6" /></Suspense>

 {/* HowTo visible content — mirrors HowTo JSON-LD for Google Rich Results */}
 <section
 aria-labelledby="payslip-howto-title"
 className="mt-10 bg-surface rounded-2xl border border-edge p-6"
 data-testid="payslip-howto"
 >
 <h2 id="payslip-howto-title" className="text-xl sm:text-2xl font-bold font-display text-strong mb-2">
 {t('payslip.howto.title')}
 </h2>
 <p className="text-subtle mb-6">{t('payslip.howto.intro', textParams)}</p>
 <ol className="space-y-4">
 {[1, 2, 3, 4, 5, 6, 7].map((n) => (
 <li key={`howto-step-${n}`} className="flex gap-4">
 <span
 className="flex-shrink-0 w-8 h-8 rounded-full bg-warning-subtle text-warning font-bold flex items-center justify-center text-sm"
 aria-hidden="true"
 >
 {n}
 </span>
 <div>
 <h3 className="font-bold text-strong text-base">
 {t(`payslip.howto.step${n}.name`)}
 </h3>
 <p className="text-sm text-body leading-relaxed mt-1">
 {t(`payslip.howto.step${n}.text`, textParams)}
 </p>
 </div>
 </li>
 ))}
 </ol>
 </section>

 {/* FAQ visible content — mirrors FAQPage JSON-LD for Google Rich Results */}
 <section
 aria-labelledby="payslip-faq-title"
 className="mt-8 bg-surface rounded-2xl border border-edge p-6"
 data-testid="payslip-faq"
 >
 <h2 id="payslip-faq-title" className="text-xl sm:text-2xl font-bold font-display text-strong mb-4">
 {t('payslip.faq.title')}
 </h2>
 <div className="space-y-3">
 {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
 <details
 key={`faq-q-${n}`}
 className="group bg-surface-alt rounded-xl border border-edge overflow-hidden"
 >
 <summary className="flex items-center justify-between gap-3 px-4 py-3 cursor-pointer font-semibold text-strong text-sm sm:text-base list-none hover:bg-surface-raised/40 transition-colors">
 <span>{t(`payslip.faq.q${n}.q`, textParams)}</span>
 <ChevronDown
 size={18}
 className="text-muted flex-shrink-0 transition-transform duration-200 group-open:rotate-180"
 aria-hidden="true"
 />
 </summary>
 <div className="px-4 pb-4 pt-1 text-sm text-body leading-relaxed border-t border-edge">
 {t(`payslip.faq.q${n}.a`, textParams)}
 </div>
 </details>
 ))}
 </div>
 </section>

 <Suspense fallback={null}><RelatedTools context="payslip" /></Suspense>
 </div>
 );
};

// Its copy is the on-demand "payslip" namespace (services/locales/<locale>-ns-payslip.ts).
// The request starts as soon as this lazy module is evaluated.
void loadNamespaceTranslations('payslip');

const PayslipSimulatorWithStrings: React.FC<PayslipProps> = (props) => (
 <TranslationNamespaceGate namespace="payslip">
 <PayslipSimulator {...props} />
 </TranslationNamespaceGate>
);

export default PayslipSimulatorWithStrings;
