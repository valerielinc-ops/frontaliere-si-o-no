import React, { useState, useEffect } from 'react';
import { useTranslation } from '@/services/i18n';
import { Car, FileText, CreditCard, Shield, Clock, CheckCircle2, AlertCircle, Info, ArrowRight, Landmark, ExternalLink, MapPin } from 'lucide-react';
import AiExtractableTable from '@/components/shared/AiExtractableTable';
import FaqAccordion from '@/components/shared/FaqAccordion';
import { getHashSection } from '@/services/router';

type CarSection = 'overview' | 'customs' | 'registration' | 'plates' | 'license' | 'insurance' | 'costs' | 'checklist';

const CAR_SECTIONS = ['overview', 'customs', 'registration', 'plates', 'license', 'insurance', 'costs', 'checklist'] as const;

const CarTransferGuide: React.FC = () => {
 const { t } = useTranslation();
 const [activeSection, setActiveSection] = useState<CarSection>(() => getHashSection(CAR_SECTIONS, 'overview'));

 const sections: { key: CarSection; icon: React.ElementType; label: string }[] = [
 { key: 'overview', icon: Car, label: t('carTransfer.sections.overview') },
 { key: 'customs', icon: Landmark, label: t('carTransfer.sections.customs') },
 { key: 'registration', icon: FileText, label: t('carTransfer.sections.registration') },
 { key: 'plates', icon: MapPin, label: t('carTransfer.sections.plates') },
 { key: 'license', icon: CreditCard, label: t('carTransfer.sections.license') },
 { key: 'insurance', icon: Shield, label: t('carTransfer.sections.insurance') },
 { key: 'costs', icon: CreditCard, label: t('carTransfer.sections.costs') },
 { key: 'checklist', icon: CheckCircle2, label: t('carTransfer.sections.checklist') },
 ];

 const faqItems = [
 { question: t('carTransfer.faq.q1'), answer: t('carTransfer.faq.a1') },
 { question: t('carTransfer.faq.q2'), answer: t('carTransfer.faq.a2') },
 { question: t('carTransfer.faq.q3'), answer: t('carTransfer.faq.a3') },
 { question: t('carTransfer.faq.q4'), answer: t('carTransfer.faq.a4') },
 { question: t('carTransfer.faq.q5'), answer: t('carTransfer.faq.a5') },
 { question: t('carTransfer.faq.q6'), answer: t('carTransfer.faq.a6') },
 ];

 // HowTo JSON-LD sui 5 passi della timeline, FAQPage sulle 6 Q&A gia' tradotte.
 // Stesso guard e stesse ragioni di WorkPermitsGuide: si interrogano solo i
 // JSON-LD STATICI (`:not([data-dynamic-ld])`) perche' quelli dinamici sono di
 // seoService e in navigazione SPA sarebbero ancora quelli della pagina
 // precedente; e lo script iniettato qui non porta quell'attributo, o
 // seoService lo cancellerebbe col componente ancora montato.
 const howToLdJson = JSON.stringify({
 '@context': 'https://schema.org',
 '@type': 'HowTo',
 name: t('carTransfer.title'),
 description: t('carTransfer.subtitle'),
 step: [1, 2, 3, 4, 5].map(n => ({
 '@type': 'HowToStep',
 position: n,
 name: t(`carTransfer.overview.step${n}Title`),
 text: t(`carTransfer.overview.step${n}Desc`),
 })),
 });

 const faqLdJson = JSON.stringify({
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 mainEntity: faqItems.map(item => ({
 '@type': 'Question',
 name: item.question,
 acceptedAnswer: { '@type': 'Answer', text: item.answer },
 })),
 });

 useEffect(() => {
 const blocks: { id: string; type: string; json: string }[] = [
 { id: 'car-transfer-howto-jsonld', type: 'HowTo', json: howToLdJson },
 { id: 'car-transfer-faq-jsonld', type: 'FAQPage', json: faqLdJson },
 ];
 const injected: string[] = [];
 for (const block of blocks) {
 const alreadyOnPage = Array.from(
 document.querySelectorAll('script[type="application/ld+json"]:not([data-dynamic-ld])')
 ).some(el => {
 if (el.id === block.id) return false;
 try { return JSON.parse(el.textContent || '')?.['@type'] === block.type; } catch { return false; }
 });
 if (alreadyOnPage) continue;
 document.getElementById(block.id)?.remove();
 const script = document.createElement('script');
 script.type = 'application/ld+json';
 script.id = block.id;
 script.textContent = block.json;
 document.head.appendChild(script);
 injected.push(block.id);
 }
 return () => { injected.forEach(id => document.getElementById(id)?.remove()); };
 }, [howToLdJson, faqLdJson]);

 return (
 <div className="space-y-6">
 {/* Header */}
 <div className="bg-gradient-to-br from-accent-strong to-accent-strong-hover rounded-2xl p-4 sm:p-6 text-on-accent">
 <div className="flex items-center gap-3 mb-3">
 <div className="p-3 bg-on-accent/20 rounded-xl">
 <Car size={28} />
 </div>
 <div>
 <h2 className="text-2xl font-bold font-display">{t('carTransfer.title')}</h2>
 <p className="text-on-accent/70 text-sm mt-1">{t('carTransfer.subtitle')}</p>
 </div>
 </div>
 <div className="mt-4 bg-on-accent/10 rounded-xl p-4">
 <div className="flex items-start gap-2">
 <AlertCircle size={18} className="mt-0.5 shrink-0" />
 <p className="text-sm text-on-accent/70">{t('carTransfer.disclaimer')}</p>
 </div>
 </div>
 </div>

 {/* Section Navigation */}
 <div className="flex flex-wrap gap-2">
 {sections.map(({ key, icon: Icon, label }) => (
 <button
 key={key}
 onClick={() => setActiveSection(key)}
 className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
 activeSection === key
 ? 'bg-accent-subtle text-accent ring-1 ring-accent'
 : 'bg-surface text-subtle hover:bg-surface-raised border border-edge'
 }`}
 >
 <Icon size={16} />
 {label}
 </button>
 ))}
 </div>

 {/* Overview */}
 {activeSection === 'overview' && (
 <div className="space-y-4 animate-fade-in">
 <div className="bg-surface rounded-2xl border border-edge p-6">
 <h3 className="text-lg font-bold font-display text-strong mb-4">{t('carTransfer.overview.title')}</h3>
 <p className="text-subtle mb-6">{t('carTransfer.overview.intro')}</p>
 
 {/* Timeline */}
 <div className="space-y-4">
 <h4 className="text-sm font-bold text-body uppercase tracking-wide">{t('carTransfer.overview.timeline')}</h4>
 {[
 { step: '1', title: t('carTransfer.overview.step1Title'), desc: t('carTransfer.overview.step1Desc'), time: t('carTransfer.overview.step1Time') },
 { step: '2', title: t('carTransfer.overview.step2Title'), desc: t('carTransfer.overview.step2Desc'), time: t('carTransfer.overview.step2Time') },
 { step: '3', title: t('carTransfer.overview.step3Title'), desc: t('carTransfer.overview.step3Desc'), time: t('carTransfer.overview.step3Time') },
 { step: '4', title: t('carTransfer.overview.step4Title'), desc: t('carTransfer.overview.step4Desc'), time: t('carTransfer.overview.step4Time') },
 { step: '5', title: t('carTransfer.overview.step5Title'), desc: t('carTransfer.overview.step5Desc'), time: t('carTransfer.overview.step5Time') },
 ].map((item, i) => (
 <div key={i} className="flex gap-4">
 <div className="flex flex-col items-center">
 <div className="w-8 h-8 bg-accent-strong text-on-accent rounded-full flex items-center justify-center text-xs font-bold">{item.step}</div>
 {i < 4 && <div className="w-0.5 h-full bg-accent-subtle mt-1" />}
 </div>
 <div className="flex-1 pb-4">
 <h5 className="font-bold text-strong">{item.title}</h5>
 <p className="text-sm text-subtle mt-1">{item.desc}</p>
 <div className="flex items-center gap-1 mt-2 text-xs text-link">
 <Clock size={12} />
 {item.time}
 </div>
 </div>
 </div>
 ))}
 </div>
 </div>

 {/* Key deadlines */}
 <div className="bg-warning-subtle border border-warning-border rounded-2xl p-6">
 <h4 className="font-bold text-warning flex items-center gap-2 mb-3">
 <AlertCircle size={18} />
 {t('carTransfer.overview.deadlinesTitle')}
 </h4>
 <ul className="space-y-2 text-sm text-warning">
 <li className="flex items-start gap-2"><ArrowRight size={14} className="mt-1 shrink-0" />{t('carTransfer.overview.deadline1')}</li>
 <li className="flex items-start gap-2"><ArrowRight size={14} className="mt-1 shrink-0" />{t('carTransfer.overview.deadline2')}</li>
 <li className="flex items-start gap-2"><ArrowRight size={14} className="mt-1 shrink-0" />{t('carTransfer.overview.deadline3')}</li>
 </ul>
 </div>
 </div>
 )}

 {/* Customs (Dogana/UDSC) */}
 {activeSection === 'customs' && (
 <div className="space-y-4 animate-fade-in">
 <div className="bg-surface rounded-2xl border border-edge p-6">
 <h3 className="text-lg font-bold font-display text-strong mb-4 flex items-center gap-2">
 <Landmark size={20} className="text-accent" />
 {t('carTransfer.customs.title')}
 </h3>
 <p className="text-subtle mb-6">{t('carTransfer.customs.intro')}</p>

 <div className="space-y-4">
 <div className="bg-neutral-subtle rounded-xl p-4">
 <h4 className="font-bold text-body mb-2">{t('carTransfer.customs.formTitle')}</h4>
 <p className="text-sm text-subtle mb-3">{t('carTransfer.customs.formDesc')}</p>
 <ul className="space-y-2 text-sm text-subtle">
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="mt-1 shrink-0 text-success" />{t('carTransfer.customs.doc1')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="mt-1 shrink-0 text-success" />{t('carTransfer.customs.doc2')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="mt-1 shrink-0 text-success" />{t('carTransfer.customs.doc3')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="mt-1 shrink-0 text-success" />{t('carTransfer.customs.doc4')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="mt-1 shrink-0 text-success" />{t('carTransfer.customs.doc5')}</li>
 </ul>
 </div>

 <div className="bg-accent-subtle rounded-xl p-4">
 <h4 className="font-bold text-accent mb-2 flex items-center gap-2">
 <Info size={16} />
 {t('carTransfer.customs.taxTitle')}
 </h4>
 <p className="text-sm text-link mb-3">{t('carTransfer.customs.taxDesc')}</p>
 <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
 <div className="bg-surface rounded-lg p-3 border border-accent-border">
 <div className="text-xs text-link font-semibold">{t('carTransfer.customs.vehicleTaxLabel')}</div>
 <div className="text-xl font-bold text-strong">4%</div>
 <div className="text-xs text-muted">{t('carTransfer.customs.vehicleTaxNote')}</div>
 </div>
 <div className="bg-surface rounded-lg p-3 border border-accent-border">
 <div className="text-xs text-link font-semibold">{t('carTransfer.customs.ivaLabel')}</div>
 <div className="text-xl font-bold text-strong">8.1%</div>
 <div className="text-xs text-muted">{t('carTransfer.customs.ivaNote')}</div>
 </div>
 <div className="bg-surface rounded-lg p-3 border border-accent-border">
 <div className="text-xs text-link font-semibold">{t('carTransfer.customs.dutyLabel')}</div>
 <div className="text-xl font-bold text-strong">0 CHF</div>
 <div className="text-xs text-muted">{t('carTransfer.customs.dutyNote')}</div>
 </div>
 </div>
 </div>

 <div className="bg-success-subtle rounded-xl p-4">
 <h4 className="font-bold text-success mb-2 flex items-center gap-2">
 <CheckCircle2 size={16} />
 {t('carTransfer.customs.exemptionTitle')}
 </h4>
 <p className="text-sm text-success">{t('carTransfer.customs.exemptionDesc')}</p>
 <ul className="space-y-1 mt-2 text-sm text-success">
 <li className="flex items-start gap-2"><ArrowRight size={14} className="mt-1 shrink-0" />{t('carTransfer.customs.exemption1')}</li>
 <li className="flex items-start gap-2"><ArrowRight size={14} className="mt-1 shrink-0" />{t('carTransfer.customs.exemption2')}</li>
 <li className="flex items-start gap-2"><ArrowRight size={14} className="mt-1 shrink-0" />{t('carTransfer.customs.exemption3')}</li>
 </ul>
 </div>
 </div>
 </div>
 </div>
 )}

 {/* Registration (Immatricolazione) */}
 {activeSection === 'registration' && (
 <div className="space-y-4 animate-fade-in">
 <div className="bg-surface rounded-2xl border border-edge p-6">
 <h3 className="text-lg font-bold font-display text-strong mb-4 flex items-center gap-2">
 <FileText size={20} className="text-accent" />
 {t('carTransfer.registration.title')}
 </h3>
 <p className="text-subtle mb-6">{t('carTransfer.registration.intro')}</p>

 <div className="space-y-4">
 <div className="bg-surface-alt rounded-xl p-4">
 <h4 className="font-bold text-body mb-3">{t('carTransfer.registration.mfkTitle')}</h4>
 <p className="text-sm text-subtle mb-3">{t('carTransfer.registration.mfkDesc')}</p>
 <ul className="space-y-2 text-sm text-subtle">
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="mt-1 shrink-0 text-success" />{t('carTransfer.registration.mfk1')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="mt-1 shrink-0 text-success" />{t('carTransfer.registration.mfk2')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="mt-1 shrink-0 text-success" />{t('carTransfer.registration.mfk3')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="mt-1 shrink-0 text-success" />{t('carTransfer.registration.mfk4')}</li>
 </ul>
 </div>

 <div className="bg-neutral-subtle rounded-xl p-4">
 <h4 className="font-bold text-body mb-3">{t('carTransfer.registration.docsTitle')}</h4>
 <ul className="space-y-2 text-sm text-subtle">
 <li className="flex items-start gap-2"><FileText size={14} className="mt-1 shrink-0 text-accent" />{t('carTransfer.registration.doc1')}</li>
 <li className="flex items-start gap-2"><FileText size={14} className="mt-1 shrink-0 text-accent" />{t('carTransfer.registration.doc2')}</li>
 <li className="flex items-start gap-2"><FileText size={14} className="mt-1 shrink-0 text-accent" />{t('carTransfer.registration.doc3')}</li>
 <li className="flex items-start gap-2"><FileText size={14} className="mt-1 shrink-0 text-accent" />{t('carTransfer.registration.doc4')}</li>
 <li className="flex items-start gap-2"><FileText size={14} className="mt-1 shrink-0 text-accent" />{t('carTransfer.registration.doc5')}</li>
 <li className="flex items-start gap-2"><FileText size={14} className="mt-1 shrink-0 text-accent" />{t('carTransfer.registration.doc6')}</li>
 </ul>
 </div>

 <div className="bg-warning-subtle border border-warning-border rounded-xl p-4">
 <h4 className="font-bold text-warning flex items-center gap-2 mb-2">
 <AlertCircle size={16} />
 {t('carTransfer.registration.tiTitle')}
 </h4>
 <p className="text-sm text-warning">{t('carTransfer.registration.tiDesc')}</p>
 <a
 href="https://www4.ti.ch/di/sc/veicoli/immatricolazione"
 target="_blank"
 rel="noopener noreferrer"
 className="inline-flex items-center gap-1 mt-2 text-sm text-warning underline hover:text-warning"
 >
 {t('carTransfer.registration.tiLink')}
 <ExternalLink size={12} />
 </a>
 </div>
 </div>
 </div>
 </div>
 )}

 {/* Swiss Plates */}
 {activeSection === 'plates' && (
 <div className="space-y-4 animate-fade-in">
 <div className="bg-surface rounded-2xl border border-edge p-6">
 <h3 className="text-lg font-bold font-display text-strong mb-4 flex items-center gap-2">
 <MapPin size={20} className="text-accent" />
 {t('carTransfer.plates.title')}
 </h3>
 <p className="text-subtle mb-6">{t('carTransfer.plates.intro')}</p>

 <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
 <div className="bg-surface-alt rounded-xl p-4">
 <h4 className="font-bold text-body mb-3">{t('carTransfer.plates.typesTitle')}</h4>
 <ul className="space-y-3 text-sm">
 <li className="flex items-start gap-3">
 <div className="shrink-0 w-16 h-8 bg-surface border-2 border-edge rounded flex items-center justify-center text-xs font-bold text-body">TI ···</div>
 <div>
 <div className="font-semibold text-body">{t('carTransfer.plates.permanent')}</div>
 <div className="text-muted">{t('carTransfer.plates.permanentDesc')}</div>
 </div>
 </li>
 <li className="flex items-start gap-3">
 <div className="shrink-0 w-16 h-8 bg-accent-subtle border-2 border-accent-border rounded flex items-center justify-center text-xs font-bold text-accent">U ···</div>
 <div>
 <div className="font-semibold text-body">{t('carTransfer.plates.temp')}</div>
 <div className="text-muted">{t('carTransfer.plates.tempDesc')}</div>
 </div>
 </li>
 <li className="flex items-start gap-3">
 <div className="shrink-0 w-16 h-8 bg-warning-subtle border-2 border-warning rounded flex items-center justify-center text-xs font-bold text-warning">TI ···</div>
 <div>
 <div className="font-semibold text-body">{t('carTransfer.plates.transfer')}</div>
 <div className="text-muted">{t('carTransfer.plates.transferDesc')}</div>
 </div>
 </li>
 </ul>
 </div>

 <div className="bg-surface-alt rounded-xl p-4">
 <h4 className="font-bold text-body mb-3">{t('carTransfer.plates.costTitle')}</h4>
 <div className="space-y-3 text-sm">
 <div className="flex justify-between items-center py-2 border-b border-edge">
 <span className="text-subtle">{t('carTransfer.plates.costPlate')}</span>
 <span className="font-bold text-strong">CHF 40</span>
 </div>
 <div className="flex justify-between items-center py-2 border-b border-edge">
 <span className="text-subtle">{t('carTransfer.plates.costLicenseDoc')}</span>
 <span className="font-bold text-strong">CHF 50</span>
 </div>
 <div className="flex justify-between items-center py-2 border-b border-edge">
 <span className="text-subtle">{t('carTransfer.plates.costVignette')}</span>
 <span className="font-bold text-strong">CHF 40</span>
 </div>
 <div className="flex justify-between items-center py-2">
 <span className="text-subtle">{t('carTransfer.plates.costTax')}</span>
 <span className="font-bold text-strong">{t('carTransfer.plates.costTaxVal')}</span>
 </div>
 </div>
 </div>
 </div>

 <div className="mt-4 bg-accent-subtle rounded-xl p-4">
 <div className="flex items-start gap-2">
 <Info size={16} className="mt-0.5 shrink-0 text-accent" />
 <p className="text-sm text-accent">{t('carTransfer.plates.italianNote')}</p>
 </div>
 </div>
 </div>
 </div>
 )}

 {/* Driving License Exchange */}
 {activeSection === 'license' && (
 <div className="space-y-4 animate-fade-in">
 <div className="bg-surface rounded-2xl border border-edge p-6">
 <h3 className="text-lg font-bold font-display text-strong mb-4 flex items-center gap-2">
 <CreditCard size={20} className="text-accent" />
 {t('carTransfer.license.title')}
 </h3>
 <p className="text-subtle mb-6">{t('carTransfer.license.intro')}</p>

 <div className="space-y-4">
 <div className="bg-danger-subtle border border-danger-border rounded-xl p-4">
 <h4 className="font-bold text-danger flex items-center gap-2 mb-2">
 <AlertCircle size={16} />
 {t('carTransfer.license.deadlineTitle')}
 </h4>
 <p className="text-sm text-danger">{t('carTransfer.license.deadlineDesc')}</p>
 </div>

 <div className="bg-surface-alt rounded-xl p-4">
 <h4 className="font-bold text-body mb-3">{t('carTransfer.license.processTitle')}</h4>
 <ol className="space-y-3 text-sm text-subtle">
 <li className="flex items-start gap-3">
 <span className="shrink-0 w-6 h-6 bg-accent-strong text-on-accent rounded-full flex items-center justify-center text-xs font-bold">1</span>
 <span>{t('carTransfer.license.step1')}</span>
 </li>
 <li className="flex items-start gap-3">
 <span className="shrink-0 w-6 h-6 bg-accent-strong text-on-accent rounded-full flex items-center justify-center text-xs font-bold">2</span>
 <span>{t('carTransfer.license.step2')}</span>
 </li>
 <li className="flex items-start gap-3">
 <span className="shrink-0 w-6 h-6 bg-accent-strong text-on-accent rounded-full flex items-center justify-center text-xs font-bold">3</span>
 <span>{t('carTransfer.license.step3')}</span>
 </li>
 <li className="flex items-start gap-3">
 <span className="shrink-0 w-6 h-6 bg-accent-strong text-on-accent rounded-full flex items-center justify-center text-xs font-bold">4</span>
 <span>{t('carTransfer.license.step4')}</span>
 </li>
 </ol>
 </div>

 <div className="bg-surface-alt rounded-xl p-4">
 <h4 className="font-bold text-body mb-3">{t('carTransfer.license.docsTitle')}</h4>
 <ul className="space-y-2 text-sm text-subtle">
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="mt-1 shrink-0 text-success" />{t('carTransfer.license.doc1')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="mt-1 shrink-0 text-success" />{t('carTransfer.license.doc2')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="mt-1 shrink-0 text-success" />{t('carTransfer.license.doc3')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="mt-1 shrink-0 text-success" />{t('carTransfer.license.doc4')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="mt-1 shrink-0 text-success" />{t('carTransfer.license.doc5')}</li>
 </ul>
 </div>

 <div className="bg-success-subtle rounded-xl p-4">
 <h4 className="font-bold text-success flex items-center gap-2 mb-2">
 <CheckCircle2 size={16} />
 {t('carTransfer.license.euTitle')}
 </h4>
 <p className="text-sm text-success">{t('carTransfer.license.euDesc')}</p>
 </div>
 </div>
 </div>
 </div>
 )}

 {/* Insurance */}
 {activeSection === 'insurance' && (
 <div className="space-y-4 animate-fade-in">
 <div className="bg-surface rounded-2xl border border-edge p-6">
 <h3 className="text-lg font-bold font-display text-strong mb-4 flex items-center gap-2">
 <Shield size={20} className="text-accent" />
 {t('carTransfer.insurance.title')}
 </h3>
 <p className="text-subtle mb-6">{t('carTransfer.insurance.intro')}</p>

 <div className="space-y-4">
 <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
 <div className="bg-danger-subtle rounded-xl p-4 border border-danger-border">
 <h4 className="font-bold text-danger mb-2">{t('carTransfer.insurance.rcTitle')}</h4>
 <p className="text-sm text-danger">{t('carTransfer.insurance.rcDesc')}</p>
 <div className="mt-2 text-sm text-danger">{t('carTransfer.insurance.rcNote')}</div>
 </div>
 <div className="bg-warning-subtle rounded-xl p-4 border border-warning-border">
 <h4 className="font-bold text-warning mb-2">{t('carTransfer.insurance.cascoTitle')}</h4>
 <p className="text-sm text-warning">{t('carTransfer.insurance.cascoDesc')}</p>
 </div>
 <div className="bg-accent-subtle rounded-xl p-4 border border-accent-border">
 <h4 className="font-bold text-accent mb-2">{t('carTransfer.insurance.assistTitle')}</h4>
 <p className="text-sm text-link">{t('carTransfer.insurance.assistDesc')}</p>
 </div>
 </div>

 <div className="bg-surface-alt rounded-xl p-4">
 <h4 className="font-bold text-body mb-3">{t('carTransfer.insurance.bonusTitle')}</h4>
 <p className="text-sm text-subtle">{t('carTransfer.insurance.bonusDesc')}</p>
 </div>

 <div className="bg-accent-subtle rounded-xl p-4">
 <div className="flex items-start gap-2">
 <Info size={16} className="mt-0.5 shrink-0 text-accent" />
 <p className="text-sm text-accent">{t('carTransfer.insurance.tip')}</p>
 </div>
 </div>
 </div>
 </div>
 </div>
 )}

 {/* Costs Summary */}
 {activeSection === 'costs' && (
 <div className="space-y-4 animate-fade-in">
 <div className="bg-surface rounded-2xl border border-edge p-6">
 <p className="text-subtle mb-6">{t('carTransfer.costs.intro')}</p>

 <AiExtractableTable
 caption={t('carTransfer.costs.title')}
 columns={[
 { header: t('carTransfer.costs.item'), accessor: 'item' },
 { header: t('carTransfer.costs.amount'), accessor: 'amount' },
 { header: t('carTransfer.costs.notes'), accessor: 'note' },
 ]}
 rows={[
 { item: t('carTransfer.costs.vehicleTaxItem'), amount: t('carTransfer.costs.vehicleTaxAmount'), note: t('carTransfer.costs.vehicleTaxNote') },
 { item: t('carTransfer.costs.importVatItem'), amount: t('carTransfer.costs.importVatAmount'), note: t('carTransfer.costs.importVatNote') },
 { item: t('carTransfer.costs.customsDutyItem'), amount: t('carTransfer.costs.customsDutyAmount'), note: t('carTransfer.costs.customsDutyNote') },
 { item: t('carTransfer.costs.assessmentProofItem'), amount: t('carTransfer.costs.assessmentProofAmount'), note: t('carTransfer.costs.assessmentProofNote') },
 { item: t('carTransfer.costs.row2Item'), amount: 'CHF 80 + 20\u2013500', note: t('carTransfer.costs.row2Note') },
 { item: t('carTransfer.costs.row3Item'), amount: 'CHF 40', note: t('carTransfer.costs.row3Note') },
 { item: t('carTransfer.costs.row4Item'), amount: 'CHF 50', note: t('carTransfer.costs.row4Note') },
 { item: t('carTransfer.costs.row5Item'), amount: 'CHF 40', note: t('carTransfer.costs.row5Note') },
 { item: t('carTransfer.costs.row6Item'), amount: t('carTransfer.costs.row6Amount'), note: t('carTransfer.costs.row6Note') },
 { item: t('carTransfer.costs.row7Item'), amount: t('carTransfer.costs.row7Amount'), note: t('carTransfer.costs.row7Note') },
 ]}
 />
 <p className="mt-4 rounded-xl bg-accent-subtle p-4 text-sm text-accent">{t('carTransfer.costs.noUniversalTotal')}</p>
 </div>
 </div>
 )}

 {/* Checklist */}
 {activeSection === 'checklist' && (
 <div className="space-y-4 animate-fade-in">
 <div className="bg-surface rounded-2xl border border-edge p-6">
 <h3 className="text-lg font-bold font-display text-strong mb-4 flex items-center gap-2">
 <CheckCircle2 size={20} className="text-success" />
 {t('carTransfer.checklist.title')}
 </h3>
 <p className="text-subtle mb-6">{t('carTransfer.checklist.intro')}</p>

 <div className="space-y-6">
 {[
 {
 phase: t('carTransfer.checklist.phase1'),
 color: 'blue',
 items: [
 t('carTransfer.checklist.p1i1'),
 t('carTransfer.checklist.p1i2'),
 t('carTransfer.checklist.p1i3'),
 t('carTransfer.checklist.p1i4'),
 ],
 },
 {
 phase: t('carTransfer.checklist.phase2'),
 color: 'amber',
 items: [
 t('carTransfer.checklist.p2i1'),
 t('carTransfer.checklist.p2i2'),
 t('carTransfer.checklist.p2i3'),
 ],
 },
 {
 phase: t('carTransfer.checklist.phase3'),
 color: 'green',
 items: [
 t('carTransfer.checklist.p3i1'),
 t('carTransfer.checklist.p3i2'),
 t('carTransfer.checklist.p3i3'),
 t('carTransfer.checklist.p3i4'),
 ],
 },
 ].map((phase, pi) => (
 <div key={pi}>
 <h4 className={`font-bold mb-3 ${phase.color === 'blue' ? 'text-info' : phase.color === 'amber' ? 'text-warning' : 'text-success'}`}>
 {phase.phase}
 </h4>
 <div className="space-y-2">
 {phase.items.map((item, ii) => (
 <label key={ii} className="flex items-start gap-3 p-3 bg-surface-alt rounded-lg cursor-pointer hover:bg-surface-raised transition-colors">
 <input type="checkbox" className="mt-1 h-4 w-4 rounded border-edge text-accent focus-visible:ring-accent" aria-label={item} />
 <span className="text-sm text-body">{item}</span>
 </label>
 ))}
 </div>
 </div>
 ))}
 </div>
 </div>
 </div>
 )}

 {/* FAQ — stesse Q&A del FAQPage JSON-LD, rese da FaqAccordion */}
 <FaqAccordion
 title={t('carTransfer.faq.title')}
 items={faqItems}
 className="bg-surface rounded-2xl border border-edge p-6"
 />

 {/* Useful Links */}
 <div className="bg-surface-alt rounded-2xl border border-edge p-6">
 <h3 className="text-lg font-bold font-display text-strong mb-4">{t('carTransfer.links.title')}</h3>
 <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
 {[
 { label: t('carTransfer.links.bazg'), url: 'https://www.bazg.admin.ch/it/importazione-veicolo-svizzera-doganali-tasse/' },
 { label: t('carTransfer.links.bazgMove'), url: 'https://www.bazg.admin.ch/it/sdoganamento-veicoli-trasloco/' },
 { label: t('carTransfer.links.seco'), url: 'https://www.seco.admin.ch/it/abolizione-dazi-industriali/' },
 { label: t('carTransfer.links.sc'), url: 'https://www4.ti.ch/di/sc' },
 { label: t('carTransfer.links.asa'), url: 'https://www.asa.ch/it/' },
 { label: t('carTransfer.links.tcs'), url: 'https://www.tcs.ch/it/' },
 ].map((link, i) => (
 <a
 key={i}
 href={link.url}
 target="_blank"
 rel="noopener noreferrer"
 className="flex items-center gap-2 p-3 bg-surface rounded-xl border border-edge hover:border-accent transition-colors text-sm text-accent font-medium"
 >
 <ExternalLink size={14} />
 {link.label}
 </a>
 ))}
 </div>
 </div>
 </div>
 );
};

export default CarTransferGuide;
