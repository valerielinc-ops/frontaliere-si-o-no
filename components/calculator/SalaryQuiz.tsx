import { useState, useMemo } from 'react';
import { useTranslation } from '@/services/i18n';
import { DEFAULT_INPUTS } from '@/constants';
import { calculateSimulation } from '@/services/calculationService';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import { Briefcase, TrendingUp, MapPin, Share2, ChevronRight, RotateCcw, Award } from 'lucide-react';
import { unlockAchievement, addXp } from '@/services/gamificationService';

/* ─── Wages: official survey, never hand-written ranges ─── */

/**
 * Gross monthly standardised wage, private sector, Ticino, 2024, all employees:
 * USTAT cube `cubi_RSS_02` (Swiss Earnings Structure Survey, FSO), data version
 * 25.11.2025. Standardised = full time, one twelfth of the 13th salary included.
 * `uncertain`: USTAT marks a coefficient of variation above 5%.
 */
export const RSS_SOURCE_URL =
 'https://www3.ti.ch/DFE/DR/USTAT/index.php?fuseaction=definizioni.fonti&tema=35&id=64&proID=178';

interface SectorWages {
 icon: string;
 /** NOGA 2008 division, or 'total' for the whole private sector. */
 noga: string;
 p25: number;
 p50: number;
 p75: number;
 p90: number;
 uncertain?: boolean;
}

export const SECTORS: Record<string, SectorWages> = {
 it_software: { icon: '💻', noga: '62', p25: 5429, p50: 7083, p75: 9298, p90: 12128 },
 pharma_biotech: { icon: '🧬', noga: '21', p25: 4455, p50: 5369, p75: 7149, p90: 10188 },
 finance_banking: { icon: '🏦', noga: '64', p25: 6589, p50: 8431, p75: 11577, p90: 17087 },
 engineering: { icon: '⚙️', noga: '71', p25: 5181, p50: 6320, p75: 8199, p90: 10720 },
 // Cube row "70 Att. di sedi centrali; consul. gest.": the name holds a semicolon.
 consulting: { icon: '📊', noga: '70', p25: 4597, p50: 6192, p75: 10222, p90: 15701, uncertain: true },
 healthcare: { icon: '🏥', noga: '86', p25: 5091, p50: 5878, p75: 7144, p90: 8776 },
 education: { icon: '📚', noga: '85', p25: 4160, p50: 5410, p75: 7706, p90: 9081, uncertain: true },
 hospitality: { icon: '🍽️', noga: '56', p25: 3748, p50: 4066, p75: 4600, p90: 5233, uncertain: true },
 construction: { icon: '🏗️', noga: '43', p25: 5087, p50: 5653, p75: 6568, p90: 8029 },
 retail: { icon: '🛒', noga: '47', p25: 4181, p50: 4736, p75: 5638, p90: 7756 },
 logistics: { icon: '🚛', noga: '52', p25: 3911, p50: 4557, p75: 6601, p90: 8736, uncertain: true },
 other: { icon: '💼', noga: 'total', p25: 4310, p50: 5393, p75: 6973, p90: 9620 },
};

const EXPERIENCE_LEVELS = ['junior', 'mid', 'senior', 'expert'] as const;

/**
 * The survey does not measure years of experience. This is our own, declared
 * reference point inside the sector's distribution.
 */
const EXPERIENCE_POINT: Record<(typeof EXPERIENCE_LEVELS)[number], 'p25' | 'p50' | 'p75' | 'p90'> = {
 junior: 'p25',
 mid: 'p50',
 senior: 'p75',
 expert: 'p90',
};

/** The province only keeps the three-step path: it changes neither gross nor tax. */
const PROVINCES = ['como', 'varese', 'verbania', 'sondrio', 'milano', 'lecco', 'novara'] as const;

/** Same engine and same defaults as the calculator, for both frontier regimes. */
export function quizEstimate(sector: string, experience: string) {
 const wages = SECTORS[sector];
 const point = EXPERIENCE_POINT[experience as (typeof EXPERIENCE_LEVELS)[number]];
 if (!wages || !point) return null;
 const grossMonthly = wages[point];
 const net = (frontierWorkerType: 'NEW' | 'OLD') => {
 const simulation = calculateSimulation({
 ...DEFAULT_INPUTS,
 annualIncomeCHF: grossMonthly * 12,
 monthsBasis: 12,
 frontierWorkerType,
 expensesCH: [],
 expensesIT: [],
 ticinoWithholdingTaxYear: defaultTicinoCalculatorTaxYear(),
 });
 const chf = simulation.itResident.netIncomeAnnual / 12;
 return { chf: Math.round(chf), eur: Math.round(chf * simulation.exchangeRate) };
 };
 return { grossMonthly, point, medianGross: wages.p50, newWorker: net('NEW'), oldWorker: net('OLD') };
}

type Step = 'sector' | 'experience' | 'province' | 'result';

export default function SalaryQuiz() {
 const { t } = useTranslation();
 const [step, setStep] = useState<Step>('sector');
 const [sector, setSector] = useState('');
 const [experience, setExperience] = useState('');
 const [province, setProvince] = useState('');
 const [shared, setShared] = useState(false);

 const result = useMemo(() => {
 if (!sector || !experience || !province) return null;
 const estimate = quizEstimate(sector, experience);
 if (!estimate) return null;
 const wages = SECTORS[sector];
 return { ...estimate, p25Gross: wages.p25, p75Gross: wages.p75, uncertain: Boolean(wages.uncertain), sectorIcon: wages.icon };
 }, [sector, experience, province]);

 const handleSectorSelect = (s: string) => { setSector(s); setStep('experience'); };
 const handleExperienceSelect = (e: string) => { setExperience(e); setStep('province'); };
 const handleProvinceSelect = (p: string) => { setProvince(p); setStep('result'); unlockAchievement('salary_quiz'); addXp(20); };

 const reset = () => {
 setSector(''); setExperience(''); setProvince(''); setStep('sector'); setShared(false);
 };

 const shareText = result
 ? t('salaryQuiz.shareText', { sector: t(`salaryQuiz.sector.${sector}`), net: result.newWorker.eur.toLocaleString() })
 : '';

 const handleShare = async (platform: 'whatsapp' | 'facebook' | 'copy') => {
 setShared(true);
 unlockAchievement('social_sharer');
 if (platform === 'whatsapp') {
 window.open(`https://wa.me/?text=${encodeURIComponent(shareText)}`, '_blank');
 } else if (platform === 'facebook') {
 window.open(`https://www.facebook.com/sharer/sharer.php?quote=${encodeURIComponent(shareText)}&u=${encodeURIComponent('https://frontaliereticino.ch')}`, '_blank');
 } else {
 try { await navigator.clipboard.writeText(shareText); } catch { /* ignore */ }
 }
 };

 const progressWidth = step === 'sector' ? '25%' : step === 'experience' ? '50%' : step === 'province' ? '75%' : '100%';

 return (
 <div className="max-w-2xl mx-auto">
 {/* Header */}
 <div className="text-center mb-8">
 <div className="inline-flex items-center gap-2 bg-gradient-to-r from-success-strong to-info-strong text-on-accent px-4 py-2 rounded-full text-xs font-bold mb-4">
 <TrendingUp size={16} />
 {t('salaryQuiz.badge')}
 </div>
 <h2 className="text-2xl sm:text-3xl font-bold font-display text-strong mb-2">
 {t('salaryQuiz.title')}
 </h2>
 <p className="text-subtle">
 {t('salaryQuiz.subtitle')}
 </p>
 </div>

 {/* Progress bar */}
 <div className="h-2 bg-surface-raised rounded-full mb-8 overflow-hidden">
 <div
 className={`h-full bg-gradient-to-r from-success-strong to-info-strong rounded-full transition-transform duration-500 origin-left ${progressWidth === '25%' ? 'scale-x-[0.25]' : progressWidth === '50%' ? 'scale-x-[0.5]' : progressWidth === '75%' ? 'scale-x-[0.75]' : 'scale-x-100'}`}
 />
 </div>

 {/* Step 1: Sector */}
 {step === 'sector' && (
 <div className="animate-fade-in">
 <h3 className="text-lg font-semibold font-display text-body mb-4 flex items-center gap-2">
 <Briefcase size={20} className="text-success" />
 {t('salaryQuiz.step1')}
 </h3>
 <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
 {Object.entries(SECTORS).map(([key, { icon }]) => (
 <button
 key={key}
 onClick={() => handleSectorSelect(key)}
 className="flex items-center gap-3 p-4 rounded-xl border-2 border-edge hover:border-success hover:bg-success-subtle transition-colors text-left group"
 >
 <span className="text-2xl">{icon}</span>
 <span className="text-sm font-medium text-body group-hover:text-success">
 {t(`salaryQuiz.sector.${key}`)}
 </span>
 </button>
 ))}
 </div>
 </div>
 )}

 {/* Step 2: Experience */}
 {step === 'experience' && (
 <div className="animate-fade-in">
 <h3 className="text-lg font-semibold font-display text-body mb-4 flex items-center gap-2">
 <Award size={20} className="text-success" />
 {t('salaryQuiz.step2')}
 </h3>
 <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
 {EXPERIENCE_LEVELS.map(level => (
 <button
 key={level}
 onClick={() => handleExperienceSelect(level)}
 className="flex items-center justify-between p-4 rounded-xl border-2 border-edge hover:border-success hover:bg-success-subtle transition-colors group"
 >
 <span className="text-sm font-medium text-body group-hover:text-success">
 {t(`salaryQuiz.experience.${level}`)}
 </span>
 <ChevronRight size={18} className="text-muted group-hover:text-success" />
 </button>
 ))}
 </div>
 </div>
 )}

 {/* Step 3: Province */}
 {step === 'province' && (
 <div className="animate-fade-in">
 <h3 className="text-lg font-semibold font-display text-body mb-4 flex items-center gap-2">
 <MapPin size={20} className="text-success" />
 {t('salaryQuiz.step3')}
 </h3>
 <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
 {PROVINCES.map(prov => (
 <button
 key={prov}
 onClick={() => handleProvinceSelect(prov)}
 className="flex items-center gap-2 p-4 rounded-xl border-2 border-edge hover:border-success hover:bg-success-subtle transition-colors group"
 >
 <MapPin size={16} className="text-muted group-hover:text-success" />
 <span className="text-sm font-medium text-body group-hover:text-success capitalize">
 {t(`salaryQuiz.province.${prov}`)}
 </span>
 </button>
 ))}
 </div>
 </div>
 )}

 {/* Step 4: Result */}
 {step === 'result' && result && (
 <div className="animate-fade-in space-y-6">
 {/* Result card */}
 <div className="bg-success rounded-2xl p-4 sm:p-6 text-on-accent shadow-xl">
 <div className="text-center mb-6">
 <p className="text-on-accent/80 text-sm mb-1">{t('salaryQuiz.resultSubtitle')}</p>
 <div className="text-4xl sm:text-5xl font-bold mb-1">
 CHF {result.grossMonthly.toLocaleString()}
 </div>
 <p className="text-on-accent/80 text-sm">{t('salaryQuiz.grossPerMonth')}</p>
 <p className="text-sm text-on-accent mt-3">{t(`salaryQuiz.band.${result.point}`)}</p>
 <p className="text-sm text-on-accent mt-1 font-semibold">{t('salaryQuiz.sectorMedian')} CHF {result.medianGross.toLocaleString()}</p>
 <p className="text-xs text-on-accent/80 mt-2">
 {t('salaryQuiz.experienceNote')} {t('salaryQuiz.provinceNote')}{result.uncertain ? ` ${t('salaryQuiz.uncertain')}` : ''}{' '}
 <a className="underline" href={RSS_SOURCE_URL} target="_blank" rel="noopener noreferrer">{t('salaryQuiz.source')}</a>
 </p>
 </div>

 <div className="space-y-2 mb-6">
 {([['salaryQuiz.newWorker', result.newWorker], ['salaryQuiz.oldWorker', result.oldWorker]] as const).map(([labelKey, net]) => (
 <div key={labelKey} className="flex flex-wrap items-center gap-x-4 gap-y-1">
 <span className="text-sm text-on-accent/80">{t(labelKey)}</span>
 <div><span className="text-lg font-semibold">CHF {net.chf.toLocaleString()}</span> <span className="text-sm text-on-accent/80">{t('salaryQuiz.netCHF')}</span></div>
 <div><span className="text-lg font-semibold">€{net.eur.toLocaleString()}</span> <span className="text-sm text-on-accent/80">{t('salaryQuiz.netEUR')}</span></div>
 </div>
 ))}
 </div>

 {/* Salary range bar */}
 <div className="bg-on-accent/15 rounded-xl p-4">
 <p className="text-on-accent/80 text-xs mb-3">{t('salaryQuiz.rangeLabel')}</p>
 <div className="relative h-3 bg-on-accent/20 rounded-full">
 <div
 className="absolute h-full bg-on-accent/60 rounded-full left-0 w-full"
 />
 <div
 className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-4 h-4 bg-surface rounded-full shadow-lg border-2 border-success left-1/2"
 />
 </div>
 <div className="flex justify-between mt-2 text-xs text-on-accent/80">
 <span>CHF {result.p25Gross.toLocaleString()}</span>
 <span className="font-bold text-on-accent">CHF {result.medianGross.toLocaleString()}</span>
 <span>CHF {result.p75Gross.toLocaleString()}</span>
 </div>
 <div className="flex justify-between text-xs text-on-accent/60">
 <span>25°</span>
 <span>50° {t('salaryQuiz.median')}</span>
 <span>75°</span>
 </div>
 </div>
 </div>

 {/* Share buttons */}
 <div className="bg-surface rounded-2xl p-4 sm:p-6 border border-edge">
 <p className="text-sm font-semibold text-body mb-4 flex items-center gap-2">
 <Share2 size={16} />
 {t('salaryQuiz.shareTitle')}
 </p>
 <div className="flex flex-wrap gap-3">
 <button
 onClick={() => handleShare('whatsapp')}
 className="flex items-center gap-2 px-5 py-3 bg-brand-whatsapp hover:bg-brand-whatsapp-hover text-on-accent rounded-xl font-semibold text-sm transition-colors"
 >
 💬 WhatsApp
 </button>
 <button
 onClick={() => handleShare('facebook')}
 className="flex items-center gap-2 px-5 py-3 bg-brand-facebook hover:bg-brand-facebook-hover text-on-accent rounded-xl font-semibold text-sm transition-colors"
 >
 📘 Facebook
 </button>
 <button
 onClick={() => handleShare('copy')}
 className="flex items-center gap-2 px-5 py-3 bg-surface-raised hover:bg-surface-raised text-body rounded-xl font-semibold text-sm transition-colors"
 >
 📋 {shared ? t('salaryQuiz.copied') : t('salaryQuiz.copyLink')}
 </button>
 </div>
 </div>

 {/* Info box */}
 <div className="bg-warning-subtle border border-warning-border rounded-xl p-4">
 <p className="text-sm text-warning">
 {t('salaryQuiz.disclaimer')}
 </p>
 <p className="text-sm text-warning mt-2">
 {t('salaryQuiz.assumptions')}
 </p>
 </div>

 {/* Reset button */}
 <button
 onClick={reset}
 className="flex items-center gap-2 mx-auto px-6 py-3 rounded-xl bg-surface-raised hover:bg-surface-raised text-subtle font-semibold text-sm transition-colors"
 >
 <RotateCcw size={16} />
 {t('salaryQuiz.tryAgain')}
 </button>
 </div>
 )}
 </div>
 );
}
