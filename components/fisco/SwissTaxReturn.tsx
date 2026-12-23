import React, { useState } from 'react';
import { useTranslation } from '@/services/i18n';
import { FileText, CheckCircle2, Calendar, Euro, ArrowRight, Info, Clock, AlertTriangle, Scale, Calculator, ExternalLink, Lightbulb, TrendingDown, FileCheck, Users } from 'lucide-react';
import { getHashSection } from '@/services/router';
import { formatDeadline, nextYearlyDeadline } from '@/services/italianTaxDeadlines';

/**
 * Guida all'imposta in Svizzera per chi abita in Italia.
 *
 * Fonti: Canton Ticino, «Richiesta di correzione dell'imposizione alla fonte» e Direttiva
 * dell'Ufficio delle imposte alla fonte (versione 1.0, 1.1.2027); AFC, circolare 45.
 * Un frontaliere dell'Accordo non può chiedere la tassazione ordinaria ulteriore; può chiedere
 * il ricalcolo online entro il 31 marzo. Per questo non c'è un elenco di deduzioni.
 */
const SWISS_TAX_STEPS = ['overview', 'quellensteuer', 'correction', 'tdr', 'documents', 'deadlines', 'faq'] as const;
type SwissTaxStep = (typeof SWISS_TAX_STEPS)[number];

/** Vecchio frontaliere celibe, 6'000 CHF al mese: 10,1% in tabella A0 (Ticino, 2026). */
export const WITHHOLDING_EXAMPLE_2026 = { grossMonthly: 6000, tax: 606, oasi: 318, unemployment: 66, net: 5010 } as const;

/** Migliaia scritte come nei testi: 6'000 in italiano e tedesco, 6,000 in inglese, 6 000 in francese. */
const CHF_FORMAT: Record<string, string> = { it: 'de-CH', en: 'en-US', de: 'de-CH', fr: 'fr-FR' };

const SWISS_DEADLINES = [
 { monthDay: '03-31', key: 'correction' },
 { monthDay: '12-31', key: 'pillar3a' },
] as const;

const SWISS_DOCUMENTS = [
 { key: 'lohnausweis', required: true },
 { key: 'form1', required: true },
 { key: 'form4A', required: true },
 { key: 'foreignTaxReturn', required: false },
 { key: 'familyStatus', required: false },
 { key: 'schoolCertificates', required: false },
 { key: 'alimony', required: false },
 { key: 'pillar3aReceipt', required: false },
 { key: 'lppCertificate', required: false },
 { key: 'propertyDocs', required: false },
] as const;

const OFFICIAL_LINKS = [
 { key: 'cantonTicino', url: 'https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/informazioni-sullimposte-alla-fonte' },
 { key: 'correctionForm', url: 'https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/richiesta-di-correzione-dellimposizione-alla-fonte' },
 { key: 'taxTables', url: 'https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte' },
 { key: 'taxCalculator', url: 'https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/calcolatore-dimposta' },
 { key: 'newAgreement', url: 'https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/accordo-tra-la-svizzera-e-litalia-sullimposizione-dei-lavoratori-frontalieri' },
 { key: 'frontalierSimulator', url: 'https://www.pform2.ti.ch/form/wizard/instance-resource-id/152/instance-id/-1/form-id/124' },
] as const;

const TONES = {
 accent: { box: 'bg-accent-subtle border-accent-border', text: 'text-accent' },
 danger: { box: 'bg-danger-subtle border-danger-border', text: 'text-danger' },
 success: { box: 'bg-success-subtle border-success-border', text: 'text-success' },
 warning: { box: 'bg-warning-subtle border-warning-border', text: 'text-warning' },
 plain: { box: 'bg-surface-alt border-edge', text: 'text-strong' },
} as const;

const Box: React.FC<{ tone: keyof typeof TONES; icon?: React.ElementType; title: string; children: React.ReactNode }> = ({ tone, icon: Icon, title, children }) => (
 <div className={`rounded-xl p-4 border ${TONES[tone].box}`}>
 <h4 className={`font-bold mb-2 flex items-center gap-2 text-sm ${TONES[tone].text}`}>
 {Icon && <Icon size={16} className="shrink-0" />} {title}
 </h4>
 <div className={`text-sm ${tone === 'plain' ? 'text-subtle' : TONES[tone].text}`}>{children}</div>
 </div>
);

const Panel: React.FC<{ title: string; intro?: string; children: React.ReactNode }> = ({ title, intro, children }) => (
 <div className="bg-surface rounded-2xl p-4 sm:p-6 border border-edge animate-fade-in">
 <h3 className="text-lg font-bold font-display text-strong mb-4">{title}</h3>
 {intro && <p className="text-sm text-subtle mb-4">{intro}</p>}
 <div className="space-y-4">{children}</div>
 </div>
);

const SwissTaxReturn: React.FC = () => {
 const { t, locale } = useTranslation();
 const text = (key: string) => t(`swissTaxReturn.${key}`);
 const [activeStep, setActiveStep] = useState<SwissTaxStep>(() => getHashSection(SWISS_TAX_STEPS, 'overview'));
 const [checkedDocs, setCheckedDocs] = useState<Set<string>>(new Set());

 const toggleDoc = (key: string) => {
 setCheckedDocs(prev => {
 const next = new Set(prev);
 if (next.has(key)) next.delete(key);
 else next.add(key);
 return next;
 });
 };

 const chf = (amount: number) => `${amount.toLocaleString(CHF_FORMAT[locale] ?? 'de-CH')} CHF`;

 const steps: { key: SwissTaxStep; icon: React.ElementType }[] = [
 { key: 'overview', icon: FileText },
 { key: 'quellensteuer', icon: Euro },
 { key: 'correction', icon: Scale },
 { key: 'tdr', icon: Calculator },
 { key: 'documents', icon: CheckCircle2 },
 { key: 'deadlines', icon: Calendar },
 { key: 'faq', icon: Info },
 ];

 const deadlines = SWISS_DEADLINES
 .map(({ monthDay, key }) => ({ key, date: nextYearlyDeadline(monthDay) }))
 .sort((a, b) => a.date.localeCompare(b.date));

 return (
 <div className="space-y-6">
 <div className="flex gap-2 flex-wrap">
 {steps.map(({ key, icon: Icon }) => (
 <button
 key={key}
 onClick={() => setActiveStep(key)}
 aria-label={text(`tabs.${key}`)}
 aria-pressed={activeStep === key}
 className={`flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-semibold transition-colors ${
 activeStep === key
 ? 'bg-danger-subtle text-danger ring-1 ring-danger-border'
 : 'bg-surface text-subtle hover:bg-surface-raised border border-edge'
 }`}
 >
 <Icon size={16} />
 <span className="hidden sm:inline">{text(`tabs.${key}`)}</span>
 </button>
 ))}
 </div>

 {activeStep === 'overview' && (
 <div className="space-y-6">
 <Panel title={text('overview.title')} intro={text('overview.intro')}>
 <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
 <Box tone="danger" icon={Euro} title={text('overview.quellensteuer')}>{text('overview.quellensteuerDesc')}</Box>
 <Box tone="accent" icon={Scale} title={text('overview.rettifica')}>{text('overview.rettificaDesc')}</Box>
 <Box tone="warning" icon={Calculator} title={text('overview.tdr')}>{text('overview.tdrDesc')}</Box>
 </div>
 <Box tone="accent" icon={Lightbulb} title={text('overview.flowchart')}>
 <ol className="list-decimal list-inside space-y-2">
 {[1, 2, 3, 4].map(i => <li key={i}>{text(`overview.flow${i}`)}</li>)}
 </ol>
 </Box>
 <Box tone="warning" icon={Users} title={text('overview.oldVsNew')}>
 <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
 {(['oldFrontalier', 'newFrontalier'] as const).map(kind => (
 <div key={kind} className="bg-surface rounded-lg p-3 border border-warning-border">
 <h5 className="font-bold mb-1">{text(`overview.${kind}`)}</h5>
 <p>{text(`overview.${kind}Desc`)}</p>
 </div>
 ))}
 </div>
 </Box>
 </Panel>

 <Panel title={text('overview.officialLinks')}>
 <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
 {OFFICIAL_LINKS.map(link => (
 <a
 key={link.key}
 href={link.url}
 target="_blank"
 rel="noopener noreferrer"
 className="flex items-start gap-3 p-3 rounded-xl border border-edge hover:border-danger-border hover:bg-danger-subtle transition-colors group"
 >
 <ExternalLink size={14} className="text-danger mt-0.5 shrink-0" />
 <div>
 <span className="font-semibold text-sm text-strong group-hover:text-danger">{text(`overview.link.${link.key}`)}</span>
 <p className="text-sm text-muted mt-0.5">{text(`overview.linkDesc.${link.key}`)}</p>
 </div>
 </a>
 ))}
 </div>
 </Panel>
 </div>
 )}

 {activeStep === 'quellensteuer' && (
 <Panel title={text('quellensteuer.title')} intro={text('quellensteuer.intro')}>
 <Box tone="plain" title={text('quellensteuer.tariffs')}>
 <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
 {(['A', 'B', 'C', 'H'] as const).map(table => (
 <div key={table} className="bg-surface rounded-lg p-3 border border-edge">
 <span className="font-bold text-danger">{text(`quellensteuer.table${table}`)}</span>
 <p className="text-muted mt-1">{text(`quellensteuer.table${table}Desc`)}</p>
 </div>
 ))}
 </div>
 <p className="mt-3">{text('quellensteuer.tableNote')}</p>
 </Box>
 <Box tone="accent" title={text('quellensteuer.howItWorks')}>
 <ul className="list-disc list-inside space-y-1">
 {[1, 2, 3, 4].map(i => <li key={i}>{text(`quellensteuer.step${i}`)}</li>)}
 </ul>
 </Box>
 <Box tone="success" icon={TrendingDown} title={text('quellensteuer.calcExample')}>
 <dl className="bg-surface rounded-lg p-3 border border-success-border space-y-1">
 {[
 WITHHOLDING_EXAMPLE_2026.grossMonthly,
 -WITHHOLDING_EXAMPLE_2026.tax,
 -WITHHOLDING_EXAMPLE_2026.oasi,
 -WITHHOLDING_EXAMPLE_2026.unemployment,
 WITHHOLDING_EXAMPLE_2026.net,
 ].map((amount, i) => (
 <div key={i} className={`flex justify-between gap-4 ${i === 4 ? 'font-bold border-t border-success-border pt-1' : ''}`}>
 <dt>{text(`quellensteuer.calcLine${i + 1}`)}</dt>
 <dd className="font-mono whitespace-nowrap">{amount < 0 ? '− ' : ''}{chf(Math.abs(amount))}</dd>
 </div>
 ))}
 </dl>
 </Box>
 </Panel>
 )}

 {activeStep === 'correction' && (
 <Panel title={text('correction.title')} intro={text('correction.intro')}>
 <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
 {([1, 2] as const).map(request => (
 <Box key={request} tone="accent" icon={FileCheck} title={text(`correction.request${request}`)}>
 <ul className="list-disc list-inside space-y-1">
 {[1, 2, 3].map(i => <li key={i}>{text(`correction.request${request}Ex${i}`)}</li>)}
 </ul>
 </Box>
 ))}
 </div>
 <Box tone="warning" icon={AlertTriangle} title={text('correction.notAllowed')}>{text('correction.notAllowedDesc')}</Box>
 <Box tone="plain" title={text('correction.how')}>
 <ol className="list-decimal list-inside space-y-2">
 {[1, 2, 3, 4].map(i => <li key={i}>{text(`correction.step${i}`)}</li>)}
 </ol>
 </Box>
 <Box tone="danger" icon={Clock} title={text('correction.deadline')}>{text('correction.deadlineDesc')}</Box>
 <Box tone="plain" icon={Info} title={text('correction.savings')}>{text('correction.savingsDesc')}</Box>
 </Panel>
 )}

 {activeStep === 'tdr' && (
 <Panel title={text('tdr.title')} intro={text('tdr.intro')}>
 <Box tone="danger" title={text('tdr.mandatory')}>
 <ul className="list-disc list-inside space-y-1">
 {[1, 2, 3].map(i => <li key={i}>{text(`tdr.mandatory${i}`)}</li>)}
 </ul>
 </Box>
 <Box tone="accent" title={text('tdr.request')}>{text('tdr.requestDesc')}</Box>
 <Box tone="plain" title={text('tdr.quasiResident')}>{text('tdr.quasiResidentDesc')}</Box>
 </Panel>
 )}

 {activeStep === 'documents' && (
 <Panel title={text('documents.title')}>
 <p className="text-sm text-muted">{checkedDocs.size}/{SWISS_DOCUMENTS.length} {text('documents.completed')}</p>
 <div className="w-full bg-surface-raised rounded-full h-2 overflow-hidden">
 <div
 className="bg-danger-strong-hover h-2 rounded-full transition-transform duration-300 origin-left [transform:var(--bar-sx)]"
 style={{ ['--bar-sx']: `scaleX(${checkedDocs.size / SWISS_DOCUMENTS.length})` } as React.CSSProperties}
 />
 </div>
 <div className="space-y-3">
 {SWISS_DOCUMENTS.map(doc => (
 <label
 key={doc.key}
 className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
 checkedDocs.has(doc.key) ? 'bg-success-subtle border-success-border' : 'bg-surface border-edge hover:border-edge'
 }`}
 >
 <input
 type="checkbox"
 checked={checkedDocs.has(doc.key)}
 onChange={() => toggleDoc(doc.key)}
 className="mt-0.5 w-4 h-4 text-danger rounded border-edge focus-visible:ring-danger"
 aria-label={text(`documents.${doc.key}`)}
 />
 <div className="flex-1">
 <div className="flex items-center gap-2">
 <span className="font-semibold text-sm text-strong">{text(`documents.${doc.key}`)}</span>
 {doc.required && (
 <span className="text-xs font-bold bg-danger-subtle text-danger px-1.5 py-0.5 rounded-full">{text('documents.required')}</span>
 )}
 </div>
 <p className="text-sm text-muted mt-0.5">{text(`documents.${doc.key}Desc`)}</p>
 </div>
 </label>
 ))}
 </div>
 </Panel>
 )}

 {activeStep === 'deadlines' && (
 <Panel title={text('deadlines.title')}>
 <ul className="space-y-6">
 {deadlines.map(({ key, date }) => (
 <li key={key} className="flex items-start gap-4">
 <span className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 bg-surface border-2 border-danger text-danger">
 <Clock size={14} />
 </span>
 <div>
 <time dateTime={date} className="text-xs font-bold text-danger">{formatDeadline(date, locale)}</time>
 <h4 className="font-semibold text-sm text-strong">{text(`deadlines.${key}`)}</h4>
 <p className="text-sm text-muted mt-0.5">{text(`deadlines.${key}Desc`)}</p>
 </div>
 </li>
 ))}
 </ul>
 </Panel>
 )}

 {activeStep === 'faq' && (
 <div className="space-y-4 animate-fade-in">
 {[1, 2, 3, 4, 5, 6, 7, 8].map(i => (
 <FaqItem key={i} q={text(`faq.q${i}`)} a={text(`faq.a${i}`)} />
 ))}
 </div>
 )}
 </div>
 );
};

const FaqItem: React.FC<{ q: string; a: string }> = ({ q, a }) => {
 const [open, setOpen] = useState(false);
 return (
 <div className="bg-surface rounded-xl border border-edge overflow-hidden">
 <button
 onClick={() => setOpen(!open)}
 aria-expanded={open}
 className="w-full flex items-center justify-between p-4 text-left"
 >
 <span className="font-semibold text-sm text-strong">{q}</span>
 <ArrowRight size={16} className={`text-muted transition-transform ${open ? 'rotate-90' : ''}`} />
 </button>
 {open && <div className="px-4 pb-4 text-sm text-subtle animate-fade-in">{a}</div>}
 </div>
 );
};

export default SwissTaxReturn;
