import React, { useState, useEffect, useMemo, Suspense } from 'react';
import type { UserProfileData } from '@/components/pages/UserProfile';
import { Analytics } from '@/services/analytics';
import { TrendingUp, PiggyBank, Calendar, Info, AlertCircle, CheckCircle2, Users, Home, Banknote, Calculator, Clock, Globe, Percent, Shield, Share2, Check } from 'lucide-react';
import { useTranslation } from '@/services/i18n';
import DataFreshness from '@/components/shared/DataFreshness';
import { AVS_FULL_CONTRIBUTION_YEARS, AVS_MAX_MONTHLY_CHF, LPP_MIN_CONVERSION_RATE } from '@/services/pensionParameters';
import { lazyRetry } from '@/services/lazyRetry';
import { ToolTitle } from '@/components/shared/StaticPageFrame';
const LeadMagnetCTA = lazyRetry(() => import('@/components/shared/LeadMagnetCTA'));
const RelatedTools = lazyRetry(() => import('@/components/shared/RelatedTools'));

interface PensionInputs {
 currentAge: number;
 retirementAge: number;
 currentSalaryCHF: number;
 yearsWorkedCH: number;
 yearsWorkedIT: number;
 plannedYearsCH: number;
 hasItalianContributions: boolean;
 contributionRatePercent: number; // LPP rate based on age
 currentLPPCapital: number;
 expectedReturnRate: number;
 repatriationPlan: 'stay_ch' | 'return_it' | 'undecided';
}

interface PensionResult {
 lppAccumulated: number;
 lppMonthlyPension: number;
 avsPensionCHF: number;
 italianPensionEUR: number;
 totalMonthlyPensionCHF: number;
 capitalAtRetirement: number;
 yearsOfContributions: {
 switzerland: number;
 italy: number;
 };
}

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
 <button ref={ref} type="button" onClick={() => setOpen(v => !v)} aria-label="Info" className="group relative inline-flex items-center justify-center w-11 h-11 -my-3.5 -mr-2 -ml-1 cursor-help">
 <Info size={14} className="text-muted hover:text-info transition-colors" />
 <div className={`absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-64 p-3 bg-surface-raised text-body text-sm leading-relaxed rounded-xl shadow-2xl z-50 border border-edge ${open ? 'block' : 'hidden group-hover:block'}`}>
 {text}
 <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-heading"></div>
 </div>
 </button>
 );
};

const PensionPlanner: React.FC<{ userProfile?: UserProfileData | null }> = ({ userProfile }) => {
 const { t } = useTranslation();
 const [inputs, setInputs] = useState<PensionInputs>({
 currentAge: 35,
 retirementAge: 65,
 currentSalaryCHF: 100000,
 yearsWorkedCH: 5,
 yearsWorkedIT: 3,
 plannedYearsCH: 25,
 hasItalianContributions: true,
 contributionRatePercent: 7, // Default LPP rate 35-44 years
 currentLPPCapital: 25000,
 expectedReturnRate: 1.5,
 repatriationPlan: 'undecided'
 });

 // Prefill salary from user profile
 useEffect(() => {
 if (userProfile?.grossSalary) {
 const s = parseFloat(userProfile.grossSalary);
 if (!isNaN(s) && s > 0) setInputs(prev => ({ ...prev, currentSalaryCHF: s }));
 }
 }, [userProfile]);

 const handleChange = (field: keyof PensionInputs, value: any) => {
 setInputs(prev => ({ ...prev, [field]: value }));
 if (field === 'retirementAge' || field === 'currentSalaryCHF') {
 Analytics.trackPensionPlanner('change_param', inputs.retirementAge - inputs.currentAge, inputs.currentSalaryCHF);
 }
 };

 // Calculate LPP contribution rate based on age
 const getLPPRate = (age: number): number => {
 if (age < 25) return 0;
 if (age >= 25 && age <= 34) return 7;
 if (age >= 35 && age <= 44) return 10;
 if (age >= 45 && age <= 54) return 15;
 return 18; // 55+
 };

 // Calculate pension results
 const calculatePension = (): PensionResult => {
 const yearsUntilRetirement = inputs.retirementAge - inputs.currentAge;
 const avgYearlyContribution = (inputs.currentSalaryCHF * inputs.contributionRatePercent) / 100;
 
 // LPP accumulation with compound interest
 let lppTotal = inputs.currentLPPCapital;
 for (let year = 0; year < yearsUntilRetirement; year++) {
 const currentAge = inputs.currentAge + year;
 const rate = getLPPRate(currentAge);
 const contribution = (inputs.currentSalaryCHF * rate) / 100;
 lppTotal = lppTotal * (1 + inputs.expectedReturnRate / 100) + contribution;
 }

 // LPP monthly pension (minimum statutory conversion rate, art. 14 LPP)
 const conversionRate = LPP_MIN_CONVERSION_RATE;
 const lppMonthlyPension = (lppTotal * conversionRate) / 12;

 // AVS calculation (simplified: maximum full pension, proportional to years).
 // Figures come from the official dataset (services/pensionParameters.ts).
 const totalWorkYears = inputs.yearsWorkedCH + inputs.plannedYearsCH;
 const requiredYears = AVS_FULL_CONTRIBUTION_YEARS;
 const avsPensionCHF = Math.min((totalWorkYears / requiredYears) * AVS_MAX_MONTHLY_CHF, AVS_MAX_MONTHLY_CHF);

 // Italian pension (simplified: ~70% of last salary, proportional to years)
 const italianYears = inputs.yearsWorkedIT;
 const italianPensionEUR = inputs.hasItalianContributions 
 ? (italianYears / 35) * (inputs.currentSalaryCHF * 1.06 * 0.7) / 12
 : 0;

 const totalMonthlyPensionCHF = lppMonthlyPension + avsPensionCHF + (italianPensionEUR / 1.06);

 return {
 lppAccumulated: lppTotal,
 lppMonthlyPension,
 avsPensionCHF,
 italianPensionEUR,
 totalMonthlyPensionCHF,
 capitalAtRetirement: lppTotal,
 yearsOfContributions: {
 switzerland: totalWorkYears,
 italy: italianYears
 }
 };
 };

 const result = useMemo(() => calculatePension(), [inputs]);
 const yearsUntilRetirement = inputs.retirementAge - inputs.currentAge;

 const [shareState, setShareState] = useState<'idle' | 'copied'>('idle');
 const handleShare = async () => {
 const url = window.location.href;
 const title = t('pension.title');
 try {
 if (navigator.share) {
 await navigator.share({ title, url });
 } else if (navigator.clipboard?.writeText) {
 await navigator.clipboard.writeText(url);
 setShareState('copied');
 setTimeout(() => setShareState('idle'), 2500);
 }
 Analytics.trackShare('link', 'pension');
 } catch { /* user cancelled */ }
 };

 return (
 <div className="space-y-6 pb-12">
 {/* Header */}
 <div className="text-center space-y-3 mb-8">
 <ToolTitle className="text-3xl sm:text-4xl font-extrabold font-display text-success flex items-center justify-center gap-3">
 <PiggyBank size={28} className="text-success" />
 {t('pension.title')}
 </ToolTitle>
 <p className="text-subtle max-w-2xl mx-auto">
 {t('pension.subtitle')}
 </p>
 </div>

 {/* Quick Summary — visible immediately on mobile */}
 <div className="bg-surface rounded-2xl border border-edge p-5 shadow-sm lg:hidden">
 <div className="flex items-center justify-between mb-3">
 <span className="text-sm font-bold text-body">{t('pension.totalMonthlyPension')}</span>
 <span className="text-2xl font-bold text-success">
 CHF {Math.round(result.totalMonthlyPensionCHF).toLocaleString('it-IT')}
 </span>
 </div>
 <div className="flex rounded-full h-3 overflow-hidden bg-surface-raised">
 {result.totalMonthlyPensionCHF > 0 && (
 <>
 <div className="bg-accent-strong h-full transition-transform duration-500 w-full origin-left [transform:var(--bar-sx)]" style={{ ['--bar-sx']: `scaleX(${result.lppMonthlyPension / result.totalMonthlyPensionCHF})` } as React.CSSProperties} title="LPP" />
 <div className="bg-danger-strong h-full transition-transform duration-500 w-full origin-left [transform:var(--bar-sx)]" style={{ ['--bar-sx']: `scaleX(${result.avsPensionCHF / result.totalMonthlyPensionCHF})` } as React.CSSProperties} title="AVS" />
 {inputs.hasItalianContributions && (
 <div className="bg-success-strong h-full transition-transform duration-500 w-full origin-left [transform:var(--bar-sx)]" style={{ ['--bar-sx']: `scaleX(${(result.italianPensionEUR / 1.06) / result.totalMonthlyPensionCHF})` } as React.CSSProperties} title="INPS" />
 )}
 </>
 )}
 </div>
 <div className="flex gap-4 mt-2 text-xs text-muted">
 <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-accent-strong inline-block" /> LPP</span>
 <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-danger-strong inline-block" /> AVS</span>
 {inputs.hasItalianContributions && (
 <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-success-strong inline-block" /> INPS</span>
 )}
 </div>
 </div>

 <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
 {/* Left Column: Inputs */}
 <div className="space-y-4">
 {/* Personal Info */}
 <div className="bg-surface rounded-2xl border border-edge p-5 sm:p-6 shadow-sm">
 <div className="flex items-center gap-3 mb-4">
 <Users className="text-success" size={20} />
 <h2 className="text-lg font-bold font-display text-strong">{t('pension.personalData')}</h2>
 </div>

 <div className="space-y-4">
 <div>
 <label htmlFor="pp-age" className="flex items-center text-sm font-semibold text-body mb-2">
 {t('pension.currentAge')}
 <InfoTooltip text={t('pension.currentAgeTooltip')} />
 </label>
 <input
 id="pp-age"
 type="number"
 inputMode="numeric"
 value={inputs.currentAge}
 onChange={(e) => handleChange('currentAge', parseInt(e.target.value) || 0)}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-lg text-strong font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-success"
 min="18"
 max="70"
 />
 </div>

 <div>
 <label htmlFor="pp-retire" className="flex items-center text-sm font-semibold text-body mb-2">
 {t('pension.retirementAge')}
 <InfoTooltip text={t('pension.retirementAgeTooltip')} />
 </label>
 <input
 id="pp-retire"
 type="number"
 inputMode="numeric"
 value={inputs.retirementAge}
 onChange={(e) => handleChange('retirementAge', parseInt(e.target.value) || 65)}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-lg text-strong font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-success"
 min="55"
 max="70"
 />
 </div>

 <div className="p-3 bg-success-subtle rounded-lg">
 <div className="flex items-center gap-2 text-success">
 <Clock size={16} />
 <span className="text-sm font-bold">
 {yearsUntilRetirement} {t('pension.yearsToRetirement')}
 </span>
 </div>
 </div>
 </div>
 </div>

 {/* Work History */}
 <div className="bg-surface rounded-2xl border border-edge p-5 sm:p-6 shadow-sm">
 <div className="flex items-center gap-3 mb-4">
 <Calendar className="text-accent" size={20} />
 <h2 className="text-lg font-bold font-display text-strong">{t('pension.workHistory')}</h2>
 </div>

 <div className="space-y-4">
 <div>
 <label htmlFor="pp-years-ch" className="flex items-center text-sm font-semibold text-body mb-2">
 {t('pension.yearsWorkedCH')}
 <InfoTooltip text={t('pension.yearsWorkedCHTooltip')} />
 </label>
 <input
 id="pp-years-ch"
 type="number"
 inputMode="numeric"
 value={inputs.yearsWorkedCH}
 onChange={(e) => handleChange('yearsWorkedCH', parseInt(e.target.value) || 0)}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-lg text-strong font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 min="0"
 max="50"
 />
 </div>

 <div>
 <label htmlFor="pp-planned-ch" className="flex items-center text-sm font-semibold text-body mb-2">
 {t('pension.plannedYearsCH')}
 <InfoTooltip text={t('pension.plannedYearsCHTooltip')} />
 </label>
 <input
 id="pp-planned-ch"
 type="number"
 inputMode="numeric"
 value={inputs.plannedYearsCH}
 onChange={(e) => handleChange('plannedYearsCH', parseInt(e.target.value) || 0)}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-lg text-strong font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 min="0"
 max="50"
 />
 </div>

 <div>
 <label className="flex items-center text-sm font-semibold text-body mb-2">
 <input
 type="checkbox"
 checked={inputs.hasItalianContributions}
 onChange={(e) => handleChange('hasItalianContributions', e.target.checked)}
 className="mr-2 w-4 h-4 text-accent rounded focus-visible:ring-2 focus-visible:ring-accent"
 aria-label={t('pension.hasItalianContributions') || 'Contributi italiani'}
 />
 {t('pension.hasItalianContributions')}
 <InfoTooltip text={t('pension.hasItalianContributionsTooltip')} />
 </label>
 </div>

 {inputs.hasItalianContributions && (
 <div>
 <label htmlFor="pp-years-it" className="flex items-center text-sm font-semibold text-body mb-2">
 {t('pension.yearsWorkedIT')}
 <InfoTooltip text={t('pension.yearsWorkedITTooltip')} />
 </label>
 <input
 id="pp-years-it"
 type="number"
 inputMode="numeric"
 value={inputs.yearsWorkedIT}
 onChange={(e) => handleChange('yearsWorkedIT', parseInt(e.target.value) || 0)}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-lg text-strong font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 min="0"
 max="50"
 />
 </div>
 )}
 </div>
 </div>

 {/* Financial Info */}
 <div className="bg-surface rounded-2xl border border-edge p-5 sm:p-6 shadow-sm">
 <div className="flex items-center gap-3 mb-4">
 <Banknote className="text-accent" size={20} />
 <h2 className="text-lg font-bold font-display text-strong">{t('pension.financialData')}</h2>
 </div>

 <div className="space-y-4">
 <div>
 <label htmlFor="pp-salary" className="flex items-center text-sm font-semibold text-body mb-2">
 {t('pension.grossSalary')}
 <InfoTooltip text={t('pension.grossSalaryTooltip')} />
 </label>
 <input
 id="pp-salary"
 type="number"
 inputMode="numeric"
 value={inputs.currentSalaryCHF}
 onChange={(e) => handleChange('currentSalaryCHF', parseInt(e.target.value) || 0)}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-lg text-strong font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 min="0"
 step="1000"
 />
 </div>

 <div>
 <label htmlFor="pp-lpp" className="flex items-center text-sm font-semibold text-body mb-2">
 {t('pension.currentLPP')}
 <InfoTooltip text={t('pension.currentLPPTooltip')} />
 </label>
 <input
 id="pp-lpp"
 type="number"
 inputMode="numeric"
 value={inputs.currentLPPCapital}
 onChange={(e) => handleChange('currentLPPCapital', parseInt(e.target.value) || 0)}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-lg text-strong font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 min="0"
 step="5000"
 />
 </div>

 <div>
 <label htmlFor="pp-return" className="flex items-center text-sm font-semibold text-body mb-2">
 {t('pension.returnRate')}
 <InfoTooltip text={t('pension.returnRateTooltip')} />
 </label>
 <input
 id="pp-return"
 type="number"
 inputMode="decimal"
 value={inputs.expectedReturnRate}
 onChange={(e) => handleChange('expectedReturnRate', parseFloat(e.target.value) || 0)}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-lg text-strong font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 min="0"
 max="5"
 step="0.1"
 />
 </div>
 </div>
 </div>

 {/* Repatriation Plan */}
 <div className="bg-surface rounded-2xl border border-edge p-5 sm:p-6 shadow-sm">
 <div className="flex items-center gap-3 mb-4">
 <Globe className="text-warning" size={20} />
 <h2 className="text-lg font-bold font-display text-strong">{t('pension.repatriationPlan')}</h2>
 </div>

 <div className="space-y-3">
 <label className="flex items-center text-sm font-semibold text-body mb-2">
 {t('pension.whereRetire')}
 <InfoTooltip text={t('pension.whereRetireTooltip')} />
 </label>

 {(['stay_ch', 'return_it', 'undecided'] as const).map((option) => (
 <button
 key={option}
 onClick={() => handleChange('repatriationPlan', option)}
 className={`w-full p-4 rounded-xl border-2 transition-colors text-left ${
 inputs.repatriationPlan === option
 ? 'border-success bg-success-subtle'
 : 'border-edge hover:border-edge'
 }`}
 >
 <div className="flex items-center gap-3">
 {inputs.repatriationPlan === option && (
 <CheckCircle2 size={20} className="text-success flex-shrink-0" />
 )}
 <div className="flex-1">
 <div className="font-bold text-strong">
 {option === 'stay_ch' && `🇨🇭 ${t('pension.stayCH')}`}
 {option === 'return_it' && `🇮🇹 ${t('pension.returnIT')}`}
 {option === 'undecided' && `🤔 ${t('pension.undecided')}`}
 </div>
 <div className="text-sm text-muted mt-1">
 {option === 'stay_ch' && t('pension.stayCHDesc')}
 {option === 'return_it' && t('pension.returnITDesc')}
 {option === 'undecided' && t('pension.undecidedDesc')}
 </div>
 </div>
 </div>
 </button>
 ))}
 </div>
 </div>
 </div>

 {/* Right Column: Results */}
 <div className="space-y-4">
 {/* Summary Cards */}
 <div className="grid grid-cols-1 gap-4">
 {/* Total Monthly Pension */}
 <div className="bg-gradient-to-br from-success-strong to-info-strong rounded-2xl p-5 sm:p-6 shadow-lg text-on-accent">
 <div className="flex items-start justify-between mb-4">
 <div>
 <div className="text-on-accent/80 text-sm font-semibold uppercase tracking-wide mb-1">
 {t('pension.totalMonthlyPension')}
 </div>
 <div className="text-3xl sm:text-4xl font-bold">
 CHF {Math.round(result.totalMonthlyPensionCHF).toLocaleString('it-IT')}
 </div>
 </div>
 <div className="flex items-center gap-2">
 <button onClick={handleShare} aria-label={t('common.share')} className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-on-accent/20 hover:bg-on-accent/30 transition-colors">
 {shareState === 'copied' ? <Check size={18} className="text-on-accent" /> : <Share2 size={18} className="text-on-accent" />}
 </button>
 <TrendingUp size={32} className="text-on-accent" />
 </div>
 </div>
 <div className="text-on-accent/80 text-sm">
 {t('pension.estimateBased')} {yearsUntilRetirement} {t('pension.yearsOfFutureContributions')}
 </div>
 </div>

 {/* LPP Capital */}
 <div className="bg-surface rounded-2xl border border-edge p-5 sm:p-6 shadow-sm">
 <div className="flex items-center gap-3 mb-3">
 <div className="p-2 bg-accent-subtle rounded-lg">
 <PiggyBank className="text-accent" size={20} />
 </div>
 <div>
 <div className="text-xs text-muted font-semibold uppercase tracking-wide">
 {t('pension.lppCapital')}
 </div>
 <div className="text-2xl font-bold text-strong">
 CHF {Math.round(result.lppAccumulated).toLocaleString('it-IT')}
 </div>
 </div>
 </div>
 <div className="flex items-center justify-between pt-3 border-t border-edge">
 <span className="text-sm text-subtle">{t('pension.monthlyAnnuity')}:</span>
 <span className="text-lg font-bold text-accent">
 CHF {Math.round(result.lppMonthlyPension).toLocaleString('it-IT')}
 </span>
 </div>
 <div className="mt-2 text-sm text-muted">
 <InfoTooltip text={`Tasso conversione ${(LPP_MIN_CONVERSION_RATE * 100).toLocaleString('it-IT')}% - Capitale può essere prelevato in parte o totalmente`} />
 {t('pension.conversionRate')}
 </div>
 </div>

 {/* AVS Pension */}
 <div className="bg-surface rounded-2xl border border-edge p-5 sm:p-6 shadow-sm">
 <div className="flex items-center gap-3 mb-3">
 <div className="p-2 bg-danger-subtle rounded-lg">
 <Home className="text-danger" size={20} />
 </div>
 <div>
 <div className="text-xs text-muted font-semibold uppercase tracking-wide">
 {t('pension.avsPension')}
 </div>
 <div className="text-2xl font-bold text-strong">
 CHF {Math.round(result.avsPensionCHF).toLocaleString('it-IT')}
 </div>
 </div>
 </div>
 <div className="flex items-center gap-2 text-xs text-muted">
 <Calculator size={12} />
 <span>
 {result.yearsOfContributions.switzerland} {t('pension.contributionsOf44')}
 </span>
 </div>
 <div className="mt-2 w-full bg-surface-raised rounded-full h-2 overflow-hidden">
 <div 
 className="bg-danger-strong h-full rounded-full transition-transform duration-500 origin-left [transform:var(--bar-sx)]"
 style={{ ['--bar-sx']: `scaleX(${Math.min(result.yearsOfContributions.switzerland / AVS_FULL_CONTRIBUTION_YEARS, 1)})` } as React.CSSProperties}
 />
 </div>
 </div>

 {/* Italian Pension */}
 {inputs.hasItalianContributions && (
 <div className="bg-surface rounded-2xl border border-edge p-5 sm:p-6 shadow-sm">
 <div className="flex items-center gap-3 mb-3">
 <div className="p-2 bg-success-subtle rounded-lg">
 <Globe className="text-success" size={20} />
 </div>
 <div>
 <div className="text-xs text-muted font-semibold uppercase tracking-wide">
 {t('pension.inpsPension')}
 </div>
 <div className="text-2xl font-bold text-strong">
 € {Math.round(result.italianPensionEUR).toLocaleString('it-IT')}
 </div>
 </div>
 </div>
 <div className="flex items-center gap-2 text-xs text-muted">
 <Calculator size={12} />
 <span>
 {inputs.yearsWorkedIT} {t('pension.italianContributionYears')}
 </span>
 </div>
 <div className="mt-3 p-2 bg-neutral-subtle rounded-lg text-sm text-neutral border border-neutral-border">
 <strong>{t('pension.note')}:</strong> {t('pension.proportionalPension')}
 </div>
 </div>
 )}
 </div>

 {/* Breakdown Table */}
 <div className="bg-surface rounded-2xl border border-edge p-5 sm:p-6 shadow-sm">
 <h2 className="text-lg font-bold font-display text-strong mb-4 flex items-center gap-2">
 <Calculator size={20} className="text-success" />
 {t('pension.monthlyBreakdown')}
 </h2>

 <div className="space-y-3">
 <div className="flex items-center justify-between p-3 bg-neutral-subtle rounded-lg border border-neutral-border">
 <span className="text-sm font-semibold text-body">{t('pension.lppAnnuity')}</span>
 <span className="text-lg font-bold text-accent">
 CHF {Math.round(result.lppMonthlyPension).toLocaleString('it-IT')}
 </span>
 </div>

 <div className="flex items-center justify-between p-3 bg-surface-alt rounded-lg">
 <span className="text-sm font-semibold text-body">{t('pension.avsFirstPillar')}</span>
 <span className="text-lg font-bold text-danger">
 CHF {Math.round(result.avsPensionCHF).toLocaleString('it-IT')}
 </span>
 </div>

 {inputs.hasItalianContributions && result.italianPensionEUR > 0 && (
 <div className="flex items-center justify-between p-3 bg-neutral-subtle rounded-lg border border-neutral-border">
 <span className="text-sm font-semibold text-body">{t('pension.inpsPension')}</span>
 <span className="text-lg font-bold text-success">
 € {Math.round(result.italianPensionEUR).toLocaleString('it-IT')}
 </span>
 </div>
 )}

 <div className="border-t-2 border-success pt-3 mt-3">
 <div className="flex items-center justify-between p-4 bg-gradient-to-r from-success-subtle to-info-subtle rounded-xl">
 <span className="text-base font-bold text-strong">{t('pension.monthlyTotal')}</span>
 <span className="text-2xl font-bold text-success">
 CHF {Math.round(result.totalMonthlyPensionCHF).toLocaleString('it-IT')}
 </span>
 </div>
 </div>
 </div>
 </div>

 {/* Repatriation Info */}
 {inputs.repatriationPlan !== 'undecided' && (
 <div className={`rounded-2xl border-2 p-5 sm:p-6 ${
 inputs.repatriationPlan === 'stay_ch'
 ? 'bg-accent-subtle border-accent-border'
 : 'bg-warning-subtle border-warning-border'
 }`}>
 <div className="flex items-start gap-3 mb-3">
 <AlertCircle 
 size={24} 
 className={inputs.repatriationPlan === 'stay_ch' ? 'text-accent' : 'text-warning'} 
 />
 <div>
 <h3 className="font-bold text-strong mb-2">
 {inputs.repatriationPlan === 'stay_ch' ? `🇨🇭 ${t('pension.scenarioStayCH')}` : `🇮🇹 ${t('pension.scenarioReturnIT')}`}
 </h3>
 <ul className="text-sm space-y-1 text-subtle">
 {inputs.repatriationPlan === 'stay_ch' ? (
 <>
 <li>✓ {t('pension.stayCH1')}</li>
 <li>✓ {t('pension.stayCH2')}</li>
 <li>✓ {t('pension.stayCH3')}</li>
 <li>✓ {t('pension.stayCH4')}</li>
 </>
 ) : (
 <>
 <li>⚠️ {t('pension.returnIT1')}</li>
 <li>✓ {t('pension.returnIT2')}</li>
 <li>⚠️ {t('pension.returnIT3')}</li>
 <li>⚠️ {t('pension.returnIT4')}</li>
 </>
 )}
 </ul>
 </div>
 </div>
 </div>
 )}

 {/* Important Notes */}
 <div className="bg-warning-subtle border-2 border-warning-border rounded-2xl p-6">
 <div className="flex items-start gap-3">
 <AlertCircle size={20} className="text-warning flex-shrink-0 mt-0.5" />
 <div className="space-y-2 text-sm text-warning">
 <p className="font-bold">⚠️ {t('pension.disclaimer')}</p>
 <ul className="space-y-1 text-sm">
 <li>• {t('pension.disclaimer1')}</li>
 <li>• {t('pension.disclaimer2')}</li>
 <li>• {t('pension.disclaimer3')}</li>
 <li>• {t('pension.disclaimer4')}</li>
 <li>• {t('pension.disclaimer5')}</li>
 </ul>
 </div>
 <div className="flex items-center gap-1.5 mt-3 text-sm text-success">
 <Shield size={12} className="flex-shrink-0" />
 <span>{t('pension.dataPrivacy')}</span>
 </div>
 </div>
 </div>
 </div>
 </div>

 {/* Source methodology — AI SEO citability */}
 <div className="mt-6 p-4 bg-surface-alt/50 rounded-xl border border-edge">
 <p className="text-sm text-muted leading-relaxed">
 <strong>{t('pension.methodology.title')}</strong>{' '}
 {t('pension.methodology.description')}
 </p>
 </div>

 <Suspense fallback={null}>
 <LeadMagnetCTA variant="pension" delay={5000} />
 </Suspense>
 <Suspense fallback={null}>
 <RelatedTools context="pension" />
 </Suspense>
 </div>
 );
};

export default React.memo(PensionPlanner);
