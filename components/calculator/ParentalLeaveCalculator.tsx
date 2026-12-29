import React, { useState, useMemo, useEffect, Suspense } from 'react';
import { useTranslation } from '@/services/i18n';
import { useExchangeRate } from '@/services/exchangeRateService';
import { Baby, Info, ChevronDown, ChevronUp, FileText, CheckCircle2, RefreshCw } from 'lucide-react';
import { lazyRetry } from '@/services/lazyRetry';
import { swissParentalAllowance, type ParentalLeaveType } from '@/services/swissParentalAllowance';

const RelatedTools = lazyRetry(() => import('@/components/shared/RelatedTools'));
import type { UserProfileData } from '@/components/pages/UserProfile';

/** Official AHV/IV leaflets: 6.02 for the mother, 6.04 for the other parent. */
const LEAFLET: Record<ParentalLeaveType, string> = { maternity: '6.02', paternity: '6.04' };
const LEAFLET_LANGUAGE: Record<string, string> = { it: 'i', en: 'e', de: 'd', fr: 'f' };

const SWISS_NOTES: Record<ParentalLeaveType, string[]> = {
 maternity: ['leave.ch.maternity.note1', 'leave.ch.maternity.note2', 'leave.ch.maternity.note3'],
 paternity: ['leave.ch.paternity.note1', 'leave.ch.paternity.note2', 'leave.ch.paternity.note3'],
};
const INPS_NOTES: Record<ParentalLeaveType, string[]> = {
 maternity: ['leave.inps.note1', 'leave.inps.note3', 'leave.inps.note2', 'leave.inps.note4'],
 paternity: ['leave.inps.note1', 'leave.inps.note2', 'leave.inps.note4'],
};

const CLAIM_CHECKLIST: Record<ParentalLeaveType, string[]> = {
 maternity: ['leave.doc.ipgForm', 'leave.doc.employerNotice', 'leave.doc.birthCert', 'leave.doc.periods', 'leave.doc.deadline'],
 paternity: ['leave.doc.ipgFormPat', 'leave.doc.employerNotice', 'leave.doc.birthCert', 'leave.doc.periods', 'leave.doc.deadline'],
};

// ─── Component ───────────────────────────────────────────────────────────

interface ParentalLeaveProps {
 userProfile?: UserProfileData | null;
}

const ParentalLeaveCalculator: React.FC<ParentalLeaveProps> = ({ userProfile }) => {
 const { t, locale } = useTranslation();
 const { rate: chfEurRate, loading: rateLoading } = useExchangeRate();
 const [grossMonthlyCHF, setGrossMonthlyCHF] = useState(8333);
 const [leaveType, setLeaveType] = useState<ParentalLeaveType>('maternity');
 const [showDocs, setShowDocs] = useState(false);

 // Prefill from user profile when available
 useEffect(() => {
 if (!userProfile) return;
 if (userProfile.grossSalary) {
 const salary = parseFloat(userProfile.grossSalary);
 if (!isNaN(salary) && salary > 0) setGrossMonthlyCHF(Math.round(salary / 12));
 }
 }, [userProfile]);

 const swiss = useMemo(() => swissParentalAllowance(grossMonthlyCHF, leaveType), [grossMonthlyCHF, leaveType]);

 const fmt = (n: number, c: string = '€') => `${c} ${Math.round(n).toLocaleString('it-IT')}`;
 const leafletUrl = `https://www.ahv-iv.ch/p/${LEAFLET[leaveType]}.${LEAFLET_LANGUAGE[locale] ?? 'i'}`;

 return (
 <div className="space-y-6">
 {/* Header */}
 <div className="bg-gradient-to-br from-warning-subtle to-warning-subtle rounded-2xl p-4 sm:p-6 border border-warning-border">
 <div className="flex items-center gap-3 mb-2">
 <div className="p-2 bg-warning-subtle rounded-xl">
 <Baby className="w-6 h-6 text-warning" />
 </div>
 <h2 className="text-2xl font-bold font-display text-warning">{t('leave.title')}</h2>
 </div>
 <p className="text-warning text-sm">{t('leave.subtitle')}</p>
 </div>

 {/* Type Selector */}
 <div className="flex gap-2 bg-surface rounded-xl p-1.5 border border-edge max-w-md">
 <button
 onClick={() => setLeaveType('maternity')}
 className={`flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold rounded-lg transition-colors ${
 leaveType === 'maternity' ? 'bg-danger-strong text-on-accent shadow-sm' : 'text-subtle hover:bg-surface-raised'
 }`}
 >
 <Baby size={16} />
 {t('leave.maternity')}
 </button>
 <button
 onClick={() => setLeaveType('paternity')}
 className={`flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold rounded-lg transition-colors ${
 leaveType === 'paternity' ? 'bg-accent-strong text-on-accent shadow-sm' : 'text-subtle hover:bg-surface-raised'
 }`}
 >
 <Baby size={16} />
 {t('leave.paternity')}
 </button>
 </div>

 {/* Inputs */}
 <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
 <div className="bg-surface rounded-xl p-4 border border-edge">
 <label className="block text-sm font-bold text-body mb-2">{t('leave.grossMonthlyCHF')}</label>
 <input
 type="number"
 inputMode="numeric"
 value={grossMonthlyCHF}
 onChange={(e) => setGrossMonthlyCHF(Number(e.target.value) || 0)}
 className="w-full px-4 py-2.5 rounded-lg border border-edge bg-surface-alt text-strong font-bold"
 min={3000}
 max={25000}
 step={100}
 aria-label="Stipendio lordo mensile in CHF"
 />
 <input type="range" min={3000} max={15000} step={100} value={grossMonthlyCHF}
 onChange={(e) => setGrossMonthlyCHF(Number(e.target.value))}
 className="w-full mt-2 accent-danger"
 aria-label="Regola stipendio lordo mensile"
 />
 </div>

 <div className="bg-surface rounded-xl p-4 border border-edge">
 <label className="block text-sm font-bold text-body mb-2">{t('leave.exchangeRate')}</label>
 <div className="flex items-center gap-2 px-4 py-2.5 rounded-lg border border-edge bg-surface-alt">
 <span className="font-bold text-strong">1 CHF = {chfEurRate.toFixed(4)} EUR</span>
 {rateLoading && <RefreshCw size={14} className="animate-spin text-muted" />}
 </div>
 <p className="text-xs text-muted mt-1">{t('exchange.liveRate') || 'Tasso di cambio live CHF/EUR'}</p>
 </div>
 </div>

 {/* Results */}
 <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
 {/* Swiss IPG */}
 <div className="bg-surface rounded-2xl border border-edge overflow-hidden">
 <div className="bg-danger-strong h-1.5" />
 <div className="p-5 space-y-3">
 <div className="flex items-center gap-2">
 <span className="text-xl">🇨🇭</span>
 <h3 className="font-bold text-strong">{t('leave.chTitle')}</h3>
 </div>

 <div className="space-y-2 text-sm">
 <div className="flex justify-between gap-4">
 <span className="text-muted">{t('leave.duration')}</span>
 <span className="font-bold text-right">{t(`leave.duration.${leaveType}`)}</span>
 </div>
 <div className="flex justify-between gap-4">
 <span className="text-muted">{t('leave.rate')}</span>
 <span className="font-bold text-right">{t('leave.rateValue')}</span>
 </div>
 <div className="flex justify-between gap-4">
 <span className="text-muted">{t('leave.dailyAllowance')}</span>
 <span className="font-bold">{fmt(swiss.dailyAllowance, 'CHF')}</span>
 </div>
 <hr className="border-edge" />
 <div className="flex justify-between">
 <span className="font-bold">{t('leave.totalAllowance')}</span>
 <span className="font-bold text-lg text-success">{fmt(swiss.totalAllowance, 'CHF')}</span>
 </div>
 <div className="flex justify-between text-muted">
 <span>{t('leave.inEUR')}</span>
 <span className="font-bold">{fmt(swiss.totalAllowance * chfEurRate)}</span>
 </div>
 <div className="flex justify-between gap-4">
 <span className="text-muted">{t('leave.gap')}</span>
 <span className="font-bold text-warning whitespace-nowrap">{fmt(swiss.gapVsSalary, 'CHF')}</span>
 </div>
 </div>

 <div className="space-y-1 mt-3">
 {SWISS_NOTES[leaveType].map((note) => (
 <p key={note} className="text-sm text-muted flex items-start gap-1.5">
 <Info className="w-3 h-3 mt-0.5 shrink-0" />
 {t(note)}
 </p>
 ))}
 </div>
 </div>
 </div>

 {/* Italian INPS */}
 <div className="bg-surface rounded-2xl border border-edge overflow-hidden">
 <div className="bg-gradient-to-r from-success-strong via-surface to-danger-strong h-1.5" />
 <div className="p-5 space-y-3">
 <div className="flex items-center gap-2">
 <span className="text-xl">🇮🇹</span>
 <h3 className="font-bold text-strong">{t('leave.itTitle')}</h3>
 </div>
 {INPS_NOTES[leaveType].map((note) => (
 <p key={note} className="text-sm text-body flex items-start gap-1.5">
 <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" />
 {t(note)}
 </p>
 ))}
 </div>
 </div>
 </div>

 {/* Documents Checklist */}
 <button
 onClick={() => setShowDocs(!showDocs)}
 aria-expanded={showDocs}
 className="flex items-center gap-2 text-sm font-bold text-muted hover:text-body transition-colors"
 >
 <FileText size={16} />
 {showDocs ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
 {t('leave.docsTitle')}
 </button>

 {showDocs && (
 <div className="bg-surface rounded-2xl border border-edge p-5">
 <div className="space-y-2">
 {CLAIM_CHECKLIST[leaveType].map((item) => (
 <div key={item} className="flex items-center gap-3 p-2">
 <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
 <span className="text-sm text-body flex-1">{t(item)}</span>
 </div>
 ))}
 <a href={leafletUrl} target="_blank" rel="noopener noreferrer" className="inline-block px-2 text-sm font-bold text-link hover:underline">{t('leave.leaflet')}</a>
 </div>
 </div>
 )}

 {/* LPP Impact */}
 <div className="bg-surface rounded-2xl border border-edge p-5">
 <h4 className="font-bold text-strong mb-3 flex items-center gap-2">
 <Info className="w-4 h-4 text-accent" />
 {t('leave.lppImpactTitle')}
 </h4>
 <p className="text-sm text-muted mb-3">
 {t('leave.lppImpactDesc')}
 </p>
 <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
 <div className="bg-accent-subtle rounded-lg p-3">
 <p className="text-xs text-link font-bold uppercase">AVS/AHV</p>
 <p className="text-body">{t('leave.lppAvs')}</p>
 </div>
 <div className="bg-accent-subtle rounded-lg p-3">
 <p className="text-xs text-link font-bold uppercase">LPP/BVG</p>
 <p className="text-body">{t('leave.lppBvg')}</p>
 </div>
 <div className="bg-accent-subtle rounded-lg p-3">
 <p className="text-xs text-link font-bold uppercase">{t('leave.taxTitle')}</p>
 <p className="text-body">{t('leave.tax')}</p>
 </div>
 </div>
 </div>

 {/* Disclaimer */}
 <div className="p-3 bg-warning-subtle rounded-xl border border-warning-border">
 <p className="text-sm text-warning">
 <Info className="inline w-3 h-3 mr-1" />
 {t('leave.disclaimer')}
 </p>
 </div>
 <Suspense fallback={null}><RelatedTools context="guide" /></Suspense>
 </div>
 );
};

export default ParentalLeaveCalculator;
