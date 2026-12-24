import React, { useMemo } from 'react';
import { ArrowRight, Calculator, MapPinned, Scale, Sparkles } from 'lucide-react';
import { useLocale } from '@/services/i18n';
import { buildPath, type AppRoute } from '@/services/router';
import { calculateSimulation } from '@/services/calculationService';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import { DEFAULT_INPUTS } from '@/constants';
import type { Locale } from '@/services/i18n';
import type { SimulationInputs, SimulationResult } from '@/types';

type ScenarioCard = {
 income: number;
 title: string;
 summary: string;
};

type Copy = {
 badge: string;
 title: string;
 subtitle: string;
 intro: string;
 bullets: string[];
 casesTitle: string;
 compareTitle: string;
 compareBody: string;
 compareOver: string;
 compareWithin: string;
 compareDelta: string;
 linksTitle: string;
 links: Array<{ label: string; route: AppRoute }>;
 editorialTitle: string;
 editorialParagraphs: string[];
 faqTitle: string;
 faq: Array<{ q: string; a: string }>;
 caseSummary: string;
 labelGross: string;
 labelSocial: string;
 labelTaxes: string;
 labelNetAnnual: string;
 labelNetMonthly: string;
 labelEffRate: string;
};

const COPY_BY_LOCALE: Record<Locale, Copy> = {
 it: {
 badge: 'Tariffa ticinese {year}',
 title: 'Nuovi frontalieri oltre 20 km',
 subtitle: 'Casi pratici, confronto con chi vive entro 20 km e simulazione immediata del tuo netto.',
 intro: 'Questa landing serve a capire in modo concreto cosa cambia se sei un nuovo frontaliere, lavori in Ticino e vivi in un comune italiano oltre 20 km dal confine. Sotto trovi tre casi già calcolati e un confronto diretto con lo scenario entro 20 km.',
 bullets: [
 'Oltre 20 km si applica la ritenuta svizzera ordinaria e l’Italia tassa il reddito con credito.',
 'Entro 20 km la Svizzera trattiene l’80% e l’Italia tassa con credito per le imposte già pagate.',
 'La distanza di residenza cambia quindi cash flow, dichiarazione fiscale e convenienza netta.',
 ],
 casesTitle: 'Casi pratici già calcolati',
 compareTitle: 'Confronto rapido entro vs oltre 20 km',
 compareBody: 'Per uno stesso nuovo frontaliere single con 80.000 CHF, il punto chiave è quanto trattiene la Svizzera: oltre 20 km la ritenuta è ordinaria, entro 20 km è ridotta all’80%. In entrambi i casi l’Italia tassa con credito d’imposta.',
 compareOver: 'Netto mensile oltre 20 km',
 compareWithin: 'Netto mensile entro 20 km',
 compareDelta: 'Differenza mensile a favore dello scenario migliore',
 linksTitle: 'Tool utili per approfondire',
 links: [
 { label: 'Calcola il tuo caso', route: { activeTab: 'calculator', calcolatoreSubTab: 'calculator' } },
 { label: 'Aliquote imposta alla fonte Ticino 2026', route: { activeTab: 'fisco', fiscoSubTab: 'withholding-rates' } },
 { label: 'Confronto netto 2025 vs 2026 oltre 20 km', route: { activeTab: 'calculator', calcolatoreSubTab: 'calculator', seoLanding: 'net-comparison-2025-2026-over20km' } },
 { label: 'Guida dichiarazione redditi', route: { activeTab: 'fisco', fiscoSubTab: 'tax-return' } },
 ],
 editorialTitle: 'Come si calcolano le tasse del frontaliere oltre 20 km',
 editorialParagraphs: [
 'Chi risiede oltre 20 km dal confine non è frontaliere ai sensi dell\'Accordo 2020 (in vigore dal 17 luglio 2023, applicabile dal 1° gennaio 2024): in Svizzera si applica la **ritenuta alla fonte ordinaria**, senza la riduzione all\'80%. In Italia il reddito va dichiarato e tassato con **credito per l\'imposta svizzera**, entro la quota di IRPEF proporzionale al reddito estero. I dati vengono scambiati automaticamente tra i due Paesi.',
 'La differenza con i **vecchi frontalieri** dell\'art. 9 è sostanziale: chi risiede nella fascia dei 20 km e ha lavorato come frontaliere tra il 31 dicembre 2018 e il 17 luglio 2023 resta tassato solo in Svizzera, mentre i nuovi frontalieri entro 20 km pagano in Svizzera l\'80% dell\'imposta ordinaria e dichiarano il reddito in Italia con credito d\'imposta. Oltre 20 km la ritenuta svizzera è piena e la dichiarazione italiana resta dovuta; la franchigia di 10.000 € non è esclusa solo dalla distanza, se ne ricorrono i requisiti.',
 'Esempio su uno stipendio lordo di CHF 60\'000 l\'anno (5\'000 CHF al mese), persona sola di 35 anni senza figli. I contributi sociali tolgono circa {social} CHF al mese. L\'imposta alla fonte ticinese {year} (tabella {code}) è il {rate}% del lordo, circa {tax} CHF al mese. Restano **circa {net} CHF al mese**, prima del saldo IRPEF in Italia. Per il tuo caso usa il calcolatore qui sopra, con comune di residenza e composizione familiare.',
 ],
 faqTitle: 'FAQ essenziali',
 faq: [
 {
 q: 'Chi è considerato nuovo frontaliere oltre 20 km?',
 a: 'Chi lavora in Svizzera e vive in un comune italiano fuori dall’elenco della fascia di 20 km. Ai sensi dell’Accordo non è frontaliere: ritenuta ordinaria in Svizzera e tassazione in Italia con credito.',
 },
 {
 q: 'È meglio vivere entro o oltre 20 km?',
 a: 'Non esiste una risposta unica: oltre 20 km la ritenuta svizzera è piena, entro 20 km è ridotta all’80%, e in entrambi i casi l’Italia tassa con credito. Va simulato sul tuo reddito reale.',
 },
 {
 q: 'Questa pagina basta per fare la dichiarazione?',
 a: 'No. È una guida pratica per orientarti e stimare il netto. Per la dichiarazione serve sempre una verifica puntuale della tua situazione.',
 },
 ],
 caseSummary: 'Nuovo frontaliere, residenza oltre 20 km',
 labelGross: 'Stipendio lordo',
 labelSocial: 'Contributi sociali',
 labelTaxes: 'Imposte totali',
 labelNetAnnual: 'Netto annuo',
 labelNetMonthly: 'Netto mensile',
 labelEffRate: 'Aliquota effettiva',
 },
 en: {
 badge: 'Ticino tariff {year}',
 title: 'New cross-border workers over 20 km',
 subtitle: 'Practical cases, comparison with residents within 20 km, and a ready-to-use net salary simulation.',
 intro: 'This page helps you understand what changes when you are a new cross-border worker, work in Ticino, and live in an Italian municipality more than 20 km from the border. Below you can see three pre-calculated cases and a direct comparison with the within-20-km scenario.',
 bullets: [
 'Over 20 km, ordinary Swiss withholding applies and Italy taxes the income with a credit.',
 'Within 20 km, Switzerland withholds 80% and Italy taxes the income with a foreign tax credit.',
 'Your residence distance changes cash flow, tax filing, and overall net convenience.',
 ],
 casesTitle: 'Pre-calculated practical cases',
 compareTitle: 'Quick comparison: within vs over 20 km',
 compareBody: 'For the same new single cross-border worker earning CHF 80,000, the key difference is how much Switzerland withholds: over 20 km the ordinary rate, within 20 km 80% of it. In both cases Italy taxes the income with a tax credit.',
 compareOver: 'Monthly net over 20 km',
 compareWithin: 'Monthly net within 20 km',
 compareDelta: 'Monthly difference in favor of the better scenario',
 linksTitle: 'Useful tools',
 links: [
 { label: 'Calculate your case', route: { activeTab: 'calculator', calcolatoreSubTab: 'calculator' } },
 { label: 'Ticino withholding tax rates 2026', route: { activeTab: 'fisco', fiscoSubTab: 'withholding-rates' } },
 { label: 'Net comparison 2025 vs 2026 over 20 km', route: { activeTab: 'calculator', calcolatoreSubTab: 'calculator', seoLanding: 'net-comparison-2025-2026-over20km' } },
 { label: 'Tax return guide', route: { activeTab: 'fisco', fiscoSubTab: 'tax-return' } },
 ],
 editorialTitle: 'How taxes are calculated for cross-border workers over 20 km',
 editorialParagraphs: [
 'Anyone living more than 20 km from the border is not a cross-border worker under the 2020 Agreement (in force from 17 July 2023, applicable from 1 January 2024): Switzerland applies **ordinary withholding tax**, without the reduction to 80%. In Italy the income must be declared and is taxed with a **credit for the Swiss tax**, up to the IRPEF share proportional to foreign income. Data is exchanged automatically between the two countries.',
 'The contrast with **old cross-border workers** under art. 9 is significant: those living inside the 20 km band who worked as cross-border workers between 31 December 2018 and 17 July 2023 remain taxed only in Switzerland, while new workers inside 20 km pay 80% of the ordinary Swiss tax and declare the income in Italy with a tax credit. Beyond 20 km Swiss withholding is in full and the Italian return remains due; the €10,000 exemption is not excluded by distance alone, if its requirements are met.',
 'Example on a gross salary of CHF 60\'000 a year (CHF 5\'000 a month), single person aged 35 without children. Social contributions take about CHF {social} a month. The {year} Ticino tax at source (table {code}) is {rate}% of gross pay, about CHF {tax} a month. That leaves **about CHF {net} a month**, before the Italian IRPEF balance. For your own case use the calculator above, with your municipality and family situation.',
 ],
 faqTitle: 'Essential FAQ',
 faq: [
 {
 q: 'Who is considered a new cross-border worker over 20 km?',
 a: 'Someone who works in Switzerland and lives in an Italian municipality outside the official 20 km list. Under the Agreement this is not a cross-border worker: ordinary Swiss withholding and taxation in Italy with a credit.',
 },
 {
 q: 'Is it better to live within or over 20 km?',
 a: 'There is no universal answer: over 20 km Swiss withholding is in full, within 20 km it is reduced to 80%, and in both cases Italy taxes with a credit. It should be simulated on your actual income.',
 },
 {
 q: 'Is this page enough to file taxes?',
 a: 'No. This is a practical guide to estimate your net position. Your real tax filing still needs a case-specific review.',
 },
 ],
 caseSummary: 'New cross-border worker, residence over 20 km',
 labelGross: 'Gross salary',
 labelSocial: 'Social contributions',
 labelTaxes: 'Total taxes',
 labelNetAnnual: 'Net annual',
 labelNetMonthly: 'Net monthly',
 labelEffRate: 'Effective rate',
 },
 de: {
 badge: 'Tessiner Tarif {year}',
 title: 'Neue Grenzgaenger ueber 20 km',
 subtitle: 'Praxisfaelle, Vergleich mit Wohnsitz innerhalb von 20 km und direkter Netto-Rechner.',
 intro: 'Diese Seite zeigt konkret, was sich aendert, wenn du ein neuer Grenzgaenger bist, im Tessin arbeitest und in einer italienischen Gemeinde mehr als 20 km von der Grenze entfernt wohnst. Unten findest du drei bereits berechnete Faelle und einen direkten Vergleich mit dem Szenario innerhalb von 20 km.',
 bullets: [
 'Ueber 20 km gilt die ordentliche Schweizer Quellensteuer und Italien besteuert das Einkommen mit Anrechnung.',
 'Innerhalb von 20 km behaelt die Schweiz 80% ein und Italien besteuert mit Steuergutschrift.',
 'Die Distanz des Wohnsitzes veraendert Cashflow, Steuererklaerung und den effektiven Netto-Vorteil.',
 ],
 casesTitle: 'Berechnete Praxisfaelle',
 compareTitle: 'Schnellvergleich: innerhalb vs ueber 20 km',
 compareBody: 'Bei einem neuen alleinstehenden Grenzgaenger mit CHF 80.000 liegt der Unterschied vor allem darin, wie viel die Schweiz einbehaelt: ueber 20 km den ordentlichen Satz, innerhalb 20 km 80 % davon. In beiden Faellen besteuert Italien mit Steueranrechnung.',
 compareOver: 'Monatliches Netto ueber 20 km',
 compareWithin: 'Monatliches Netto innerhalb 20 km',
 compareDelta: 'Monatliche Differenz zugunsten des besseren Szenarios',
 linksTitle: 'Nuetzliche Tools',
 links: [
 { label: 'Eigenen Fall berechnen', route: { activeTab: 'calculator', calcolatoreSubTab: 'calculator' } },
 { label: 'Quellensteuer Tessin 2026', route: { activeTab: 'fisco', fiscoSubTab: 'withholding-rates' } },
 { label: 'Nettovergleich 2025 vs 2026 ueber 20 km', route: { activeTab: 'calculator', calcolatoreSubTab: 'calculator', seoLanding: 'net-comparison-2025-2026-over20km' } },
 { label: 'Steuererklaerung Leitfaden', route: { activeTab: 'fisco', fiscoSubTab: 'tax-return' } },
 ],
 editorialTitle: 'So werden die Steuern fuer Grenzgaenger ueber 20 km berechnet',
 editorialParagraphs: [
 'Wer mehr als 20 km von der Grenze entfernt wohnt, ist kein Grenzgaenger im Sinne des Abkommens 2020 (in Kraft seit 17. Juli 2023, anwendbar ab 1. Januar 2024): In der Schweiz gilt die **ordentliche Quellensteuer**, ohne Reduktion auf 80 %. In Italien muss das Einkommen deklariert werden und wird mit **Anrechnung der Schweizer Steuer** besteuert, begrenzt auf den zum Auslandseinkommen proportionalen IRPEF-Anteil. Die Daten werden automatisch zwischen beiden Staaten ausgetauscht.',
 'Der Unterschied zu den **alten Grenzgaengern** nach Art. 9 ist erheblich: Wer in der 20-km-Zone wohnt und zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 Grenzgaenger war, bleibt nur in der Schweiz steuerpflichtig, waehrend neue Grenzgaenger innerhalb 20 km 80 % der ordentlichen Schweizer Steuer zahlen und das Einkommen in Italien mit Anrechnung deklarieren. Ueber 20 km ist die Schweizer Quellensteuer voll und die italienische Erklaerung bleibt geschuldet; der Freibetrag von 10\'000 € ist nicht allein wegen der Distanz ausgeschlossen, sofern seine Voraussetzungen erfuellt sind.',
 'Beispiel bei einem Bruttolohn von CHF 60\'000 im Jahr (CHF 5\'000 im Monat), alleinstehend, 35 Jahre, ohne Kinder. Die Sozialabgaben betragen rund CHF {social} im Monat. Die Tessiner Quellensteuer {year} (Tarif {code}) macht {rate} % des Bruttolohns aus, rund CHF {tax} im Monat. Es bleiben **rund CHF {net} im Monat**, vor dem italienischen IRPEF-Saldo. Für Ihren Fall verwenden Sie den Rechner oben mit Wohngemeinde und Familienstand.',
 ],
 faqTitle: 'Wichtige FAQ',
 faq: [
 {
 q: 'Wer gilt als neuer Grenzgaenger ueber 20 km?',
 a: 'Wer in der Schweiz arbeitet und in einer italienischen Gemeinde ausserhalb der offiziellen 20-km-Liste wohnt. Im Sinne des Abkommens ist das kein Grenzgaenger: ordentliche Quellensteuer und Besteuerung in Italien mit Anrechnung.',
 },
 {
 q: 'Ist es besser innerhalb oder ueber 20 km zu wohnen?',
 a: 'Das haengt vom konkreten Fall ab: ueber 20 km ist die Schweizer Quellensteuer voll, innerhalb 20 km auf 80 % reduziert, und in beiden Faellen besteuert Italien mit Anrechnung. Man sollte es konkret simulieren.',
 },
 {
 q: 'Reicht diese Seite fuer die Steuererklaerung aus?',
 a: 'Nein. Sie hilft bei Orientierung und Groessenordnung, ersetzt aber keine individuelle steuerliche Pruefung.',
 },
 ],
 caseSummary: 'Neuer Grenzgaenger, Wohnsitz ueber 20 km',
 labelGross: 'Bruttolohn',
 labelSocial: 'Sozialabgaben',
 labelTaxes: 'Steuern gesamt',
 labelNetAnnual: 'Netto jaehrlich',
 labelNetMonthly: 'Netto monatlich',
 labelEffRate: 'Effektiver Steuersatz',
 },
 fr: {
 badge: 'Barème tessinois {year}',
 title: 'Nouveaux frontaliers a plus de 20 km',
 subtitle: 'Cas pratiques, comparaison avec les residents a moins de 20 km et simulation immediate du net.',
 intro: 'Cette page explique concretement ce qui change si vous etes un nouveau frontalier, travaillez au Tessin et vivez dans une commune italienne a plus de 20 km de la frontiere. Vous trouverez ci-dessous trois cas deja calcules et une comparaison directe avec le scenario a moins de 20 km.',
 bullets: [
 'Au-dela de 20 km, la retenue suisse ordinaire s’applique et l’Italie impose le revenu avec credit.',
 'En dessous de 20 km, la Suisse retient 80% et l’Italie taxe avec credit pour l’impot deja paye.',
 'La distance de residence change donc le cash-flow, la declaration et l’avantage net reel.',
 ],
 casesTitle: 'Cas pratiques deja calcules',
 compareTitle: 'Comparaison rapide: moins vs plus de 20 km',
 compareBody: 'Pour un meme nouveau frontalier celibataire avec CHF 80 000, la difference principale est ce que la Suisse retient: au-dela de 20 km le taux ordinaire, en dessous de 20 km 80 % de ce taux. Dans les deux cas l’Italie impose avec credit d’impot.',
 compareOver: 'Net mensuel au-dela de 20 km',
 compareWithin: 'Net mensuel dans les 20 km',
 compareDelta: 'Difference mensuelle en faveur du meilleur scenario',
 linksTitle: 'Outils utiles',
 links: [
 { label: 'Calculer votre cas', route: { activeTab: 'calculator', calcolatoreSubTab: 'calculator' } },
 { label: 'Baremes impot a la source Tessin 2026', route: { activeTab: 'fisco', fiscoSubTab: 'withholding-rates' } },
 { label: 'Comparaison net 2025 vs 2026 au-dela de 20 km', route: { activeTab: 'calculator', calcolatoreSubTab: 'calculator', seoLanding: 'net-comparison-2025-2026-over20km' } },
 { label: 'Guide declaration fiscale', route: { activeTab: 'fisco', fiscoSubTab: 'tax-return' } },
 ],
 editorialTitle: 'Comment calculer les impots du frontalier a plus de 20 km',
 editorialParagraphs: [
 'Toute personne residant a plus de 20 km de la frontiere n\'est pas frontaliere au sens de l\'Accord 2020 (en vigueur depuis le 17 juillet 2023, applicable depuis le 1er janvier 2024) : la Suisse applique l\'**impot a la source ordinaire**, sans reduction a 80 %. En Italie, le revenu doit etre declare et il est impose avec un **credit pour l\'impot suisse**, dans la limite de la part d\'IRPEF proportionnelle au revenu etranger. Les donnees sont echangees automatiquement entre les deux pays.',
 'La difference avec les **anciens frontaliers** de l\'art. 9 est substantielle : ceux qui resident dans la bande des 20 km et ont travaille comme frontaliers entre le 31 decembre 2018 et le 17 juillet 2023 restent imposes uniquement en Suisse, tandis que les nouveaux frontaliers dans les 20 km paient 80 % de l\'impot suisse ordinaire et declarent le revenu en Italie avec credit d\'impot. Au-dela de 20 km la retenue suisse est pleine et la declaration italienne reste due ; la franchise de 10 000 € n\'est pas exclue par la seule distance, si ses conditions sont remplies.',
 'Exemple sur un salaire brut de CHF 60\'000 par an (CHF 5\'000 par mois), personne seule de 35 ans sans enfant. Les cotisations sociales retirent environ CHF {social} par mois. L\'impôt à la source tessinois {year} (barème {code}) représente {rate} % du brut, soit environ CHF {tax} par mois. Il reste **environ CHF {net} par mois**, avant le solde IRPEF en Italie. Pour votre cas, utilisez le calculateur ci-dessus avec votre commune et votre situation familiale.',
 ],
 faqTitle: 'FAQ essentielles',
 faq: [
 {
 q: 'Qui est considere comme nouveau frontalier a plus de 20 km?',
 a: 'Toute personne travaillant en Suisse et residant dans une commune italienne hors de la liste officielle des 20 km. Au sens de l’Accord ce n’est pas un frontalier: retenue suisse ordinaire et imposition en Italie avec credit.',
 },
 {
 q: 'Vaut-il mieux vivre a moins ou a plus de 20 km?',
 a: 'Il n’y a pas de reponse unique: au-dela de 20 km la retenue suisse est pleine, en dessous de 20 km elle est reduite a 80 %, et dans les deux cas l’Italie impose avec credit. Il faut le simuler sur votre revenu reel.',
 },
 {
 q: 'Cette page suffit-elle pour faire la declaration?',
 a: 'Non. C’est une page d’orientation pratique pour estimer le net. Une verification individuelle reste necessaire pour la declaration reelle.',
 },
 ],
 caseSummary: 'Nouveau frontalier, residence a plus de 20 km',
 labelGross: 'Salaire brut',
 labelSocial: 'Cotisations sociales',
 labelTaxes: 'Impots totaux',
 labelNetAnnual: 'Net annuel',
 labelNetMonthly: 'Net mensuel',
 labelEffRate: 'Taux effectif',
 },
};

const money = (value: number, locale: Locale, currency: 'CHF' | 'EUR') =>
 new Intl.NumberFormat(locale === 'de' ? 'de-CH' : locale === 'fr' ? 'fr-CH' : locale === 'en' ? 'en-CH' : 'it-CH', {
 style: 'currency',
 currency,
 maximumFractionDigits: 0,
 }).format(value);

const buildScenarioInputs = (annualIncomeCHF: number, distanceZone: SimulationInputs['distanceZone']): SimulationInputs => ({
 ...DEFAULT_INPUTS,
 annualIncomeCHF,
 distanceZone,
 frontierWorkerType: 'NEW',
 maritalStatus: 'SINGLE',
 familyMembers: 1,
 children: 0,
 spouseWorks: false,
 age: annualIncomeCHF >= 100000 ? 40 : 35,
 ticinoWithholdingTaxYear: defaultTicinoCalculatorTaxYear(),
});

/** L'esempio scritto nel testo usa le cifre del primo caso calcolato qui sopra. */
const exampleFiller = (locale: Locale, result: SimulationResult) => {
 const it = result.itResident;
 const source = it.breakdown.find((row) => row.label.startsWith('calc.sourceCHPartial|'));
 const tax = -(source?.amount ?? 0);
 const tens = (annual: number) => String(Math.round(annual / 120) * 10).replace(/\B(?=(\d{3})+$)/g, "'");
 const values: Record<string, string> = {
 year: String(result.ticinoWithholdingTaxYear),
 code: source?.label.split('|')[1] ?? '',
 rate: ((tax / it.grossIncome) * 100).toFixed(1).replace('.', locale === 'en' ? '.' : ','),
 social: tens(it.socialContributions),
 tax: tens(tax),
 net: tens(it.grossIncome - it.socialContributions - tax),
 };
 return (text: string) => text.replace(/\{(\w+)\}/g, (token, key: string) => values[key] ?? token);
};

const NewFrontierOver20KmHub: React.FC = () => {
 const [locale] = useLocale();
 const copy = COPY_BY_LOCALE[locale];

 const cases = useMemo(() => {
 const definitions: ScenarioCard[] = [
 { income: 60000, title: 'CHF 60.000', summary: copy.caseSummary },
 { income: 80000, title: 'CHF 80.000', summary: copy.caseSummary },
 { income: 100000, title: 'CHF 100.000', summary: copy.caseSummary },
 ];
 return definitions.map((item) => {
 const result = calculateSimulation(buildScenarioInputs(item.income, 'OVER_20KM'));
 return {
 ...item,
 result,
 };
 });
 }, [copy.caseSummary]);

 const fillExample = exampleFiller(locale, cases[0].result);
 const tariffYear = cases[0].result.ticinoWithholdingTaxYear;

 const comparison = useMemo(() => {
 const over20 = calculateSimulation(buildScenarioInputs(80000, 'OVER_20KM'));
 const within20 = calculateSimulation(buildScenarioInputs(80000, 'WITHIN_20KM'));
 return {
 over20,
 within20,
 delta: Math.abs(over20.itResident.netIncomeMonthly - within20.itResident.netIncomeMonthly),
 };
 }, []);

 return (
 <section className="mb-6 rounded-[28px] border border-edge bg-surface shadow-sm overflow-hidden">
 <div className="px-5 py-6 sm:px-7 sm:py-8 bg-hero-info">
 <div className="inline-flex items-center gap-2 rounded-full border border-info-border bg-info-subtle px-3 py-1 text-xs font-semibold text-info">
 <Sparkles className="w-3.5 h-3.5" />
 {copy.badge.replace('{year}', String(tariffYear))}
 </div>
 <h2 className="mt-3 text-2xl sm:text-3xl font-bold font-display tracking-tight text-heading">
 {copy.title}
 </h2>
 <p className="mt-3 max-w-3xl text-sm sm:text-base leading-7 text-subtle">
 {copy.subtitle}
 </p>
 <p className="mt-3 max-w-4xl text-sm leading-7 text-subtle">
 {copy.intro}
 </p>
 <div className="mt-5 grid grid-cols-1 md:grid-cols-3 gap-3">
 {copy.bullets.map((bullet) => (
 <div
 key={bullet}
 className="rounded-2xl border border-edge bg-surface/90 p-4 text-sm leading-6 text-body"
 >
 {bullet}
 </div>
 ))}
 </div>
 </div>

 <div className="px-5 py-6 sm:px-7 sm:py-8 space-y-8">
 <div>
 <div className="flex items-center gap-2 text-sm font-bold text-heading">
 <Calculator className="w-4 h-4 text-info" />
 {copy.casesTitle}
 </div>
 <div className="mt-4 grid grid-cols-1 lg:grid-cols-3 gap-4">
 {cases.map(({ title, summary, result, income }) => (
 <article key={title} className="rounded-2xl border border-neutral-border bg-neutral-subtle p-4">
 <div className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">
 {summary}
 </div>
 <h3 className="mt-2 text-lg font-bold font-display text-heading">{title}</h3>
 <div className="mt-4 space-y-2 text-sm">
 <div className="flex items-center justify-between gap-3">
 <span className="text-subtle">{copy.labelGross}</span>
 <span className="font-bold text-heading">{money(result.itResident.grossIncome, locale, 'CHF')}</span>
 </div>
 <div className="flex items-center justify-between gap-3">
 <span className="text-subtle">{copy.labelSocial}</span>
 <span className="font-bold text-heading">{money(result.itResident.socialContributions, locale, 'CHF')}</span>
 </div>
 <div className="flex items-center justify-between gap-3">
 <span className="text-subtle">{copy.labelTaxes}</span>
 <span className="font-bold text-heading">{money(result.itResident.taxes, locale, 'CHF')}</span>
 </div>
 <div className="mt-2 pt-2 border-t border-edge flex items-center justify-between gap-3">
 <span className="text-subtle">{copy.labelNetAnnual}</span>
 <span className="font-bold text-heading">{money(result.itResident.netIncomeAnnual, locale, 'CHF')}</span>
 </div>
 <div className="flex items-center justify-between gap-3">
 <span className="text-subtle">{copy.labelNetMonthly}</span>
 <span className="font-bold text-info">{money(result.itResident.netIncomeMonthly, locale, 'CHF')}</span>
 </div>
 <div className="flex items-center justify-between gap-3">
 <span className="text-subtle">{copy.labelEffRate}</span>
 <span className="font-bold text-heading">{result.itResident.details.effectiveRate.toFixed(1)}%</span>
 </div>
 </div>
 <a
 href={buildPath({ activeTab: 'calculator', calcolatoreSubTab: 'calculator', seoLanding: income === 60000 ? 'salary-60000-over20km' : income === 80000 ? 'salary-80000-over20km' : 'salary-100000-over20km' }, locale)}
 className="mt-4 inline-flex items-center gap-2 text-sm font-semibold text-info no-underline hover:underline"
 >
 {copy.links[0].label}
 <ArrowRight className="w-4 h-4" />
 </a>
 </article>
 ))}
 </div>
 </div>

 <div className="rounded-3xl border border-neutral-border bg-neutral-subtle p-5">
 <div className="flex items-center gap-2 text-sm font-bold text-heading">
 <Scale className="w-4 h-4 text-neutral" />
 {copy.compareTitle}
 </div>
 <p className="mt-3 text-sm leading-7 text-subtle">{copy.compareBody}</p>
 <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-3">
 <div className="rounded-2xl bg-surface border border-edge p-4">
 <div className="text-sm text-muted">{copy.compareOver}</div>
 <div className="mt-2 text-xl font-bold text-heading">
 {money(comparison.over20.itResident.netIncomeMonthly, locale, 'CHF')}
 </div>
 </div>
 <div className="rounded-2xl bg-surface border border-edge p-4">
 <div className="text-sm text-muted">{copy.compareWithin}</div>
 <div className="mt-2 text-xl font-bold text-heading">
 {money(comparison.within20.itResident.netIncomeMonthly, locale, 'CHF')}
 </div>
 </div>
 <div className="rounded-2xl bg-info-strong text-on-accent p-4">
 <div className="text-sm text-on-accent">{copy.compareDelta}</div>
 <div className="mt-2 text-xl font-bold">
 {money(comparison.delta, locale, 'CHF')}
 </div>
 </div>
 </div>
 </div>

 <div>
 <div className="flex items-center gap-2 text-sm font-bold text-heading">
 <MapPinned className="w-4 h-4 text-success" />
 {copy.linksTitle}
 </div>
 <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3">
 {copy.links.map((link) => (
 <a
 key={link.label}
 href={buildPath(link.route, locale)}
 className="group rounded-2xl border border-edge bg-surface p-4 no-underline hover:border-info-border transition-colors"
 >
 <div className="flex items-center justify-between gap-3">
 <span className="text-sm font-semibold text-heading">{link.label}</span>
 <ArrowRight className="w-4 h-4 text-muted group-hover:text-info transition-colors" />
 </div>
 </a>
 ))}
 </div>
 </div>

 <div>
 <h3 className="text-base font-bold font-display text-heading">{copy.editorialTitle}</h3>
 <div className="mt-3 space-y-3 text-sm leading-7 text-body max-w-4xl">
 {copy.editorialParagraphs.map(fillExample).map((paragraph, idx) => (
 <p
 key={idx}
 dangerouslySetInnerHTML={{
 __html: paragraph
 .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>'),
 }}
 />
 ))}
 </div>
 </div>

 <div>
 <h3 className="text-sm font-bold text-heading">{copy.faqTitle}</h3>
 <div className="mt-4 space-y-3">
 {copy.faq.map((item) => (
 <div key={item.q} className="rounded-2xl border border-edge bg-surface p-4">
 <div className="text-sm font-semibold text-heading">{item.q}</div>
 <p className="mt-2 text-sm leading-7 text-subtle">{item.a}</p>
 </div>
 ))}
 </div>
 </div>
 </div>
 </section>
 );
};

export default NewFrontierOver20KmHub;
