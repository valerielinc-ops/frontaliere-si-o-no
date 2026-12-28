import React, { useState, useEffect, useMemo } from 'react';
import { useTranslation } from '@/services/i18n';
import { unlockAchievement, addXp } from '@/services/gamificationService';
import { Check, CheckCircle2, Circle, ChevronDown, ChevronUp, Flag, Sparkles, ExternalLink, Clock, AlertCircle, Trophy, User, Briefcase, IdCard, ClipboardList, Landmark, HeartPulse, Smartphone, Car, Banknote, Hash, BarChart3, FileText, type LucideIcon } from 'lucide-react';
import { loadUserProfile } from '@/components/pages/UserProfile';
import type { UserProfileData } from '@/components/pages/UserProfile';
import { useAuth } from '@/services/authService';
import { useNavigation } from '@/services/NavigationContext';
import { buildPath } from '@/services/router';
import { Analytics } from '@/services/analytics';
import AiExtractableTable from '@/components/shared/AiExtractableTable';

// ─── Checklist Steps ─────────────────────────────────────────────────────

interface ChecklistStep {
 id: string;
 category: 'documents' | 'work' | 'finance' | 'health' | 'life';
 icon: LucideIcon;
 estimatedDays: string;
 links?: { label: string; url: string }[];
 substeps?: string[];
 /** Show a primary internal job-board CTA before external links */
 jobBoardCta?: true;
}

const CHECKLIST_STEPS: ChecklistStep[] = [
 // Documents
 {
 id: 'find_job',
 category: 'documents',
 icon: Briefcase,
 estimatedDays: '1-3 mesi',
 jobBoardCta: true,
 links: [
 { label: 'jobs.ch', url: 'https://www.jobs.ch' },
 { label: 'Indeed Svizzera', url: 'https://www.indeed.ch' },
 ],
 },
 {
 id: 'permit_g',
 category: 'documents',
 icon: IdCard,
 estimatedDays: '2-4 settimane',
 substeps: ['permit_g_sub1', 'permit_g_sub2', 'permit_g_sub3', 'permit_g_sub4'],
 links: [
 { label: 'SEM - Permessi', url: 'https://www.sem.admin.ch/it/permesso-g-ue-aels-per-frontalieri' },
 ],
 },
 {
 id: 'aire',
 category: 'documents',
 icon: ClipboardList,
 estimatedDays: '1 giorno',
 substeps: ['aire_sub1', 'aire_sub2'],
 },
 // Work
 {
 id: 'open_bank_ch',
 category: 'finance',
 icon: Landmark,
 estimatedDays: '1-2 settimane',
 substeps: ['bank_sub1', 'bank_sub2', 'bank_sub3'],
 links: [
 { label: 'PostFinance', url: 'https://www.postfinance.ch' },
 { label: 'UBS', url: 'https://www.ubs.com/ch/it.html' },
 ],
 },
 {
 id: 'choose_insurance',
 category: 'health',
 icon: HeartPulse,
 estimatedDays: '1-2 settimane',
 substeps: ['insurance_sub1', 'insurance_sub2', 'insurance_sub3'],
 links: [
 { label: 'Comparis', url: 'https://www.comparis.ch/krankenkassen' },
 ],
 },
 {
 id: 'sim_mobile',
 category: 'life',
 icon: Smartphone,
 estimatedDays: '1 giorno',
 substeps: ['sim_sub1', 'sim_sub2'],
 },
 {
 id: 'transport_plan',
 category: 'life',
 icon: Car,
 estimatedDays: '1 settimana',
 substeps: ['transport_sub1', 'transport_sub2', 'transport_sub3'],
 },
 {
 id: 'first_salary',
 category: 'work',
 icon: Banknote,
 estimatedDays: 'Fine 1° mese',
 substeps: ['salary_sub1', 'salary_sub2', 'salary_sub3'],
 },
 {
 id: 'avs_number',
 category: 'documents',
 icon: Hash,
 estimatedDays: '2-4 settimane',
 },
 {
 id: 'tax_setup',
 category: 'finance',
 icon: BarChart3,
 estimatedDays: 'Entro 1° anno',
 substeps: ['tax_sub1', 'tax_sub2', 'tax_sub3'],
 },
 {
 id: 'pillar3',
 category: 'finance',
 icon: Landmark,
 estimatedDays: 'Entro 1° anno',
 substeps: ['pillar3_sub1', 'pillar3_sub2'],
 },
 {
 id: 'first_730',
 category: 'finance',
 icon: FileText,
 estimatedDays: 'Aprile anno successivo',
 substeps: ['730_sub1', '730_sub2', '730_sub3'],
 },
];

const CATEGORY_COLORS: Record<string, { bg: string; text: string; border: string }> = {
 documents: { bg: 'bg-accent-subtle', text: 'text-accent', border: 'border-accent-border' },
 work: { bg: 'bg-warning-subtle', text: 'text-warning', border: 'border-warning-border' },
 finance: { bg: 'bg-success-subtle', text: 'text-success', border: 'border-success-border' },
 health: { bg: 'bg-danger-subtle', text: 'text-danger', border: 'border-danger-border' },
 life: { bg: 'bg-accent-subtle', text: 'text-accent', border: 'border-accent-border' },
};

const STORAGE_KEY = 'frontaliere_firstday_checklist';

// ─── Component ───────────────────────────────────────────────────────────

const FirstDayGuide: React.FC = () => {
 const { t, revision: translationRevision } = useTranslation();
 const { user } = useAuth();
 const nav = useNavigation();
 const [completedSteps, setCompletedSteps] = useState<Set<string>>(() => {
 try {
 const raw = localStorage.getItem(STORAGE_KEY);
 return raw ? new Set(JSON.parse(raw)) : new Set();
 } catch {
 return new Set();
 }
 });
 const [expandedStep, setExpandedStep] = useState<string | null>(null);

 // ─── Profile-aware personalization ──────────────────────────
 const profile = useMemo<UserProfileData | null>(() => {
 try {
 return loadUserProfile(user?.uid);
 } catch { return null; }
 }, [user?.uid]);

 const profileHints = useMemo(() => {
 if (!profile) return {};
 const hints: Record<string, string> = {};
 if (profile.frontaliereType === 'permesso_g') {
 hints['permit_g'] = t('firstDay.hint.alreadyPermitG');
 }
 if (profile.familySituation === 'sposato' || profile.familySituation === 'convivente') {
 hints['choose_insurance'] = t('firstDay.hint.familyInsurance');
 }
 if (profile.children && parseInt(profile.children) > 0) {
 hints['tax_setup'] = t('firstDay.hint.childrenTax');
 }
 if (profile.municipality) {
 hints['find_job'] = t('firstDay.hint.fromMunicipality', { municipality: profile.municipality });
 }
 return hints;
 }, [profile, t, translationRevision]);


 // HowTo JSON-LD: la checklist E' la procedura del primo giorno, quindi lo
 // schema descrive gli stessi 12 passi che la pagina gia' mostra.
 // Stesso guard e stesse ragioni di WorkPermitsGuide: si interrogano solo i
 // JSON-LD STATICI (`:not([data-dynamic-ld])`) perche' quelli dinamici sono di
 // seoService e in navigazione SPA sarebbero ancora quelli della pagina
 // precedente; e lo script iniettato qui non porta quell'attributo, o
 // seoService lo cancellerebbe col componente ancora montato.
 const howToLdJson = JSON.stringify({
 '@context': 'https://schema.org',
 '@type': 'HowTo',
 name: t('firstday.title'),
 description: t('firstday.subtitle'),
 step: CHECKLIST_STEPS.map((step, i) => ({
 '@type': 'HowToStep',
 position: i + 1,
 name: t(`firstday.step.${step.id}`),
 text: t(`firstday.step.${step.id}.desc`),
 })),
 });

 useEffect(() => {
 const LD_ID = 'firstday-howto-jsonld';
 const alreadyOnPage = Array.from(
 document.querySelectorAll('script[type="application/ld+json"]:not([data-dynamic-ld])')
 ).some(el => {
 if (el.id === LD_ID) return false;
 try { return JSON.parse(el.textContent || '')?.['@type'] === 'HowTo'; } catch { return false; }
 });
 if (alreadyOnPage) return;
 document.getElementById(LD_ID)?.remove();
 const script = document.createElement('script');
 script.type = 'application/ld+json';
 script.id = LD_ID;
 script.textContent = howToLdJson;
 document.head.appendChild(script);
 return () => { document.getElementById(LD_ID)?.remove(); };
 }, [howToLdJson]);

 // Save to localStorage
 useEffect(() => {
 localStorage.setItem(STORAGE_KEY, JSON.stringify([...completedSteps]));
 }, [completedSteps]);

 const toggleStep = (id: string) => {
 setCompletedSteps(prev => {
 const next = new Set(prev);
 if (next.has(id)) {
 next.delete(id);
 } else {
 next.add(id);
 addXp(25);
 // Gamification achievements
 if (next.size === 1) unlockAchievement('first_visit');
 if (next.size === 6) unlockAchievement('guide_reader');
 if (next.size === CHECKLIST_STEPS.length) unlockAchievement('comparator_master');
 }
 return next;
 });
 };

 const progress = (completedSteps.size / CHECKLIST_STEPS.length) * 100;
 const completedCount = completedSteps.size;

 return (
 <div className="space-y-6">
 {/* Header */}
 <div className="bg-gradient-to-br from-warning-subtle to-warning-subtle rounded-2xl p-4 sm:p-6 border border-warning-border">
 <div className="flex items-center gap-3 mb-2">
 <div className="p-2 bg-warning-subtle rounded-xl">
 <Flag className="w-6 h-6 text-warning" />
 </div>
 <h2 className="text-2xl font-bold font-display text-warning">{t('firstday.title')}</h2>
 </div>
 <p className="text-warning text-sm">{t('firstday.subtitle')}</p>
 </div>

 {/* Progress Bar */}
 <div className="bg-surface rounded-2xl p-5 border border-edge">
 <div className="flex items-center justify-between mb-3">
 <div className="flex items-center gap-2">
 <Trophy className="w-5 h-5 text-warning" />
 <span className="font-bold text-strong">{t('firstday.progress')}</span>
 </div>
 <span className="text-sm font-bold text-muted">{completedCount}/{CHECKLIST_STEPS.length}</span>
 </div>
 <div className="w-full h-3 bg-surface-raised rounded-full overflow-hidden">
 <div
 className="h-full bg-gradient-to-r from-warning-strong to-warning-strong rounded-full transition-transform duration-500 ease-out origin-left [transform:var(--sx)]"
 style={{ ['--sx']: `scaleX(${progress / 100})` } as React.CSSProperties}
 />
 </div>
 {completedCount === CHECKLIST_STEPS.length && (
 <div className="mt-3 flex items-center gap-2 text-success">
 <Sparkles className="w-5 h-5" />
 <span className="font-bold">{t('firstday.complete')}</span>
 </div>
 )}
 </div>

 {/* Category Legend */}
 <div className="flex flex-wrap gap-2">
 {Object.entries(CATEGORY_COLORS).map(([cat, colors]) => (
 <span key={cat} className={`px-3 py-1 rounded-full text-xs font-bold ${colors.bg} ${colors.text}`}>
 {t(`firstday.cat.${cat}`)}
 </span>
 ))}
 </div>

 {/* Roadmap in forma estraibile. Collassata come in FiscoTabContent: la
 checklist sopra resta la superficie interattiva, la tabella aggiunge la
 forma che i bot leggono (e i tempi, che su mobile la lista nasconde). */}
 <details className="bg-surface rounded-2xl border border-edge p-4 sm:p-5 group">
 <summary className="flex items-center gap-2 cursor-pointer font-bold text-strong text-sm list-none">
 <svg className="w-4 h-4 transition-transform group-open:rotate-90" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
 {t('firstday.table.caption')}
 </summary>
 <div className="mt-3">
 <AiExtractableTable
 caption={t('firstday.table.caption')}
 columns={[
 { header: t('firstday.table.col.step'), accessor: 'step' },
 { header: t('firstday.table.col.category'), accessor: 'category' },
 { header: t('firstday.table.col.time'), accessor: 'time' },
 ]}
 rows={CHECKLIST_STEPS.map(step => ({
 step: t(`firstday.step.${step.id}`),
 category: t(`firstday.cat.${step.category}`),
 time: step.estimatedDays,
 }))}
 />
 </div>
 </details>

 {/* Checklist Steps */}
 <div className="space-y-3">
 {CHECKLIST_STEPS.map((step, index) => {
 const isCompleted = completedSteps.has(step.id);
 const isExpanded = expandedStep === step.id;
 const colors = CATEGORY_COLORS[step.category];

 return (
 <div
 key={step.id}
 className={`rounded-xl border transition-colors duration-200 ${
 isCompleted
 ? 'bg-success-subtle/50 border-success-border'
 : `bg-surface ${colors.border}`
 }`}
 >
 <div className="p-4 flex items-center gap-3">
 {/* Step number */}
 <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
 isCompleted
 ? 'bg-success-strong text-on-accent'
 : 'bg-surface-raised text-body'
 }`}>
 {isCompleted ? <Check size={14} aria-hidden="true" /> : index + 1}
 </div>

 {/* Checkbox + Content */}
 <button
 onClick={() => toggleStep(step.id)}
 className="flex items-center gap-3 flex-1 text-left"
 >
 {isCompleted
 ? <CheckCircle2 className="w-5 h-5 text-success shrink-0" />
 : <Circle className="w-5 h-5 text-edge shrink-0" />
 }
 <div className="flex-1">
 <div className="flex items-center gap-2">
 <step.icon className="h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
 <span className={`font-bold text-sm ${isCompleted ? 'text-success line-through' : 'text-strong'}`}>
 {t(`firstday.step.${step.id}`)}
 </span>
 </div>
 <p className="text-sm text-muted mt-0.5">{t(`firstday.step.${step.id}.desc`)}</p>
 </div>
 </button>

 {/* Time estimate + expand */}
 <div className="flex items-center gap-2 shrink-0">
 <span className="hidden sm:flex items-center gap-1 text-xs text-muted">
 <Clock className="w-3 h-3" />
 {step.estimatedDays}
 </span>
 <button
 onClick={() => setExpandedStep(isExpanded ? null : step.id)}
 className="p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-muted hover:text-body"
 aria-label={isExpanded ? 'Comprimi' : 'Espandi'}
 aria-expanded={isExpanded}
 >
 {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
 </button>
 </div>
 </div>

 {/* Expanded Details */}
 {isExpanded && (
 <div className="px-4 pb-4 ml-11 space-y-3 border-t border-edge pt-3">
 {/* Profile hint */}
 {profileHints[step.id] && (
 <div className="flex items-start gap-2 p-3 bg-accent-subtle rounded-lg border border-accent-border">
 <User className="w-4 h-4 text-accent shrink-0 mt-0.5" />
 <p className="text-xs text-accent font-medium">{profileHints[step.id]}</p>
 </div>
 )}

 {/* Substeps */}
 {step.substeps && (
 <div className="space-y-1.5">
 {step.substeps.map((sub, i) => (
 <div key={i} className="flex items-center gap-2 text-sm text-subtle">
 <AlertCircle className="w-3.5 h-3.5 text-warning shrink-0" />
 {t(`firstday.${sub}`)}
 </div>
 ))}
 </div>
 )}

 {/* Internal job-board CTA — shown before external links */}
 {step.jobBoardCta && (
 <div className="mt-2">
 <a
 href={buildPath({ activeTab: 'job-board' })}
 onClick={(e) => {
 if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
 e.preventDefault();
 nav.navigateTo('job-board');
 Analytics.trackUIInteraction('first_day_guide', 'job_board_cta', 'click', 'find_job_step');
 }}
 className="inline-flex items-center gap-2 px-4 py-2 bg-accent hover:bg-accent-hover bg-accent hover:bg-accent-hover text-on-accent rounded-lg text-xs font-bold transition-colors"
 >
 <Briefcase className="w-3.5 h-3.5" />
 {t('firstday.jobBoard.cta')}
 </a>
 </div>
 )}

 {/* Links — external portals as secondary resources */}
 {step.links && (
 <div className="flex flex-wrap gap-2 mt-2">
 {step.links.map((link, i) => (
 <a
 key={i}
 href={link.url}
 target="_blank"
 rel="noopener noreferrer"
 className="inline-flex items-center gap-1 text-xs px-3 py-1.5 bg-neutral-subtle text-neutral rounded-lg hover:bg-neutral-subtle transition-colors font-bold border border-neutral-border"
 >
 <ExternalLink className="w-3 h-3" />
 {link.label}
 </a>
 ))}
 </div>
 )}
 </div>
 )}
 </div>
 );
 })}
 </div>
 </div>
 );
};

export default FirstDayGuide;
