import React from 'react';
import {
 ArrowRight,
 Calculator,
 CheckCircle2,
 Coins,
 ExternalLink,
 FileText,
 HelpCircle,
 Receipt,
} from 'lucide-react';
import { getTicinoTaxRate } from '@/services/calculationService';
import {
 getOfficialWithholdingTaxTableGroups,
 withholdingCodeGuideLink,
 withholdingOtherYearLink,
 WITHHOLDING_2027_COPY,
 WITHHOLDING_2027_DIAGRAM_URL,
 type WithholdingTableYear,
 OFFICIAL_WITHHOLDING_TAX_OVERVIEW_URL,
} from '@/services/fisco/officialWithholdingTaxTables';
import { buildPath } from '@/services/router';
import { useLocale, type Locale } from '@/services/i18n';
import Tables2027Notice from './Tables2027Notice';
import { ToolTitle } from '@/components/shared/StaticPageFrame';

type TableCode = 'A' | 'B' | 'C' | 'H';

type Scenario = {
 code: TableCode;
 badge: string;
 state: 'SINGLE' | 'MARRIED';
 children: number;
 spouseWorks: boolean;
};

type Copy = {
 badge: string;
 title: string;
 intro: string;
 disclaimer: string;
 cardsTitle: string;
 matrixTitle: string;
 matrixIntro: string;
 matrixColumns: {
 scenario: string;
 who: string;
 low: string;
 medium: string;
 high: string;
 };
 fitTitle: string;
 fitIntro: string;
 notesTitle: string;
 notes: string[];
 deepLinksTitle: string;
 deepLinksIntro: string;
 openLabel: string;
 faqTitle: string;
 faq: Array<{ question: string; answer: string }>;
 cards: Record<TableCode, { title: string; who: string; detail: string }>;
 ctas: Array<{ title: string; body: string; route: Parameters<typeof buildPath>[0] }>;
 officialSourcesTitle: string;
 officialSourcesIntro: string;
 officialLinks: Array<{ label: string; url: string; detail: string }>;
};

const INCOME_STEPS = [50000, 80000, 100000];

const SCENARIOS: Scenario[] = [
 { code: 'A', badge: 'A0', state: 'SINGLE', children: 0, spouseWorks: false },
 { code: 'B', badge: 'B0', state: 'MARRIED', children: 0, spouseWorks: false },
 { code: 'C', badge: 'C0', state: 'MARRIED', children: 0, spouseWorks: true },
 { code: 'H', badge: 'H1', state: 'SINGLE', children: 1, spouseWorks: false },
];

const COPY_BY_LOCALE: Record<Locale, Copy> = {
 it: {
 badge: 'Tabelle ufficiali 2026',
 title: 'Tabelle ufficiali imposta alla fonte Ticino 2026',
 intro: 'Consulta i PDF ufficiali 2026 del Canton Ticino per il tuo regime fiscale. Più sotto trovi esempi indicativi per le tabelle A, B, C e H.',
 disclaimer: 'Le percentuali e gli importi degli esempi sono stime del simulatore. Per la trattenuta in busta paga verifica il PDF ufficiale in base al tuo regime fiscale e alla tua situazione familiare.',
 cardsTitle: 'Le tabelle A, B, C e H negli esempi',
 matrixTitle: 'Aliquote indicative 2026 per le tabelle A, B, C e H',
 matrixIntro: 'Tabella orientativa utile per capire come cambia la trattenuta svizzera tra un single, una coppia con un solo reddito, una coppia con due redditi e un genitore solo.',
 matrixColumns: {
 scenario: 'Tabella',
 who: 'Scenario',
 low: 'CHF 50.000',
 medium: 'CHF 80.000',
 high: 'CHF 100.000',
 },
 fitTitle: 'Come capire quale tabella ti riguarda',
 fitIntro: 'Il regime fiscale determina il gruppo di tabelle. La situazione familiare determina il codice all’interno del gruppo.',
 notesTitle: 'Controlli rapidi prima della prima busta paga',
 notes: [
 'Controlla sulla busta paga che il codice corrisponda al tuo regime fiscale e alla tua situazione familiare.',
 'Segnala subito nascita figli, matrimonio, separazione o cambio del reddito del coniuge.',
 'Controlla se il simulatore e il cedolino usano la stessa base lorda annua.',
 'Se qualcosa non torna, confronta il cedolino con il simulatore busta paga e la guida fiscale svizzera.',
 ],
 deepLinksTitle: 'Vai subito agli strumenti giusti',
 deepLinksIntro: 'Da questa pagina puoi passare dal quadro teorico alla tua situazione reale: simulazione netto, busta paga e credito d’imposta.',
 openLabel: 'Apri',
 faqTitle: 'FAQ sulle aliquote 2026',
 faq: [
 {
 question: 'Qual e la differenza tra tabella A, B, C e H?',
 answer: 'La A si usa di norma per persone sole senza figli. La B per coniugati con un solo reddito. La C per coniugati con due redditi. La H per genitori soli con figli a carico.',
 },
 {
 question: 'La tabella dipende dal Comune italiano di residenza?',
 answer: 'Il Comune di residenza può contribuire a determinare lo status di frontaliere fiscale. All’interno del gruppo applicabile, il codice dipende dalla situazione familiare.',
 },
 {
 question: 'Perche il mio cedolino mostra una percentuale diversa dal simulatore?',
 answer: 'Di solito dipende da tabella errata, figli non registrati, tredicesima, bonus, periodo di paga o differenze tra lordo annuo e lordo mensile usato dal payroll.',
 },
 {
 question: 'Se ho figli posso pagare meno imposta alla fonte?',
 answer: 'Spesso si, ma dipende dalla tabella applicata e dalla composizione del nucleo. Nel simulatore puoi vedere subito come cambia il netto nei diversi scenari.',
 },
 {
 question: 'I nuovi frontalieri devono guardare solo la tabella svizzera?',
 answer: 'No. L’imposta alla fonte Ticino resta fondamentale, ma per i nuovi frontalieri va letta insieme a IRPEF italiana, franchigia e credito d’imposta.',
 },
 ],
 cards: {
 A: {
 title: 'Tabella A',
 who: 'Single o divorziato senza figli a carico',
 detail: 'È uno degli scenari delle tariffe ordinarie usati negli esempi.',
 },
 B: {
 title: 'Tabella B',
 who: 'Coniugato con un solo reddito',
 detail: 'Di solito piu favorevole della A a parita di lordo, perche tiene conto del nucleo con un solo reddito principale.',
 },
 C: {
 title: 'Tabella C',
 who: 'Coniugato con due redditi',
 detail: 'Conta quando anche il coniuge lavora. E una delle situazioni dove gli errori di classificazione payroll si notano di piu sul netto.',
 },
 H: {
 title: 'Tabella H',
 who: 'Genitore solo con figli a carico',
 detail: 'Pensata per nuclei monoparentali. Se non e caricata correttamente, il netto puo risultare molto piu basso del dovuto.',
 },
 },
 ctas: [
 {
 title: 'Simula il netto 2026',
 body: 'Vedi subito come cambia lo stipendio netto con la tua tabella e il tuo reddito.',
 route: { activeTab: 'calculator' },
 },
 {
 title: 'Controlla la busta paga',
 body: 'Confronta imposta alla fonte, AVS, LPP e deduzioni del tuo cedolino svizzero.',
 route: { activeTab: 'calculator', calcolatoreSubTab: 'payslip' },
 },
 {
 title: 'Calcola il credito d’imposta',
 body: 'Se sei nuovo frontaliere, incrocia la trattenuta svizzera con l’IRPEF italiana.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-credit' },
 },
 {
 title: 'Guida fiscale svizzera',
 body: 'Approfondisci rettifica, TDR e controlli da fare sulla tariffa applicata.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-return', taxReturnCountry: 'svizzera' },
 },
 ],
 officialSourcesTitle: 'PDF ufficiali delle tabelle 2026',
 officialSourcesIntro: 'La Divisione delle contribuzioni del Canton Ticino pubblica i PDF per ogni codice. I valori del simulatore riportati in questa pagina restano stime indicative.',
 officialLinks: [
 {
 label: 'Tariffe imposta alla fonte – Canton Ticino',
 url: OFFICIAL_WITHHOLDING_TAX_OVERVIEW_URL,
 detail: 'Indice ufficiale del Canton Ticino con tabelle di calcolo e anni pubblicati.',
 },
 {
 label: 'Imposta alla fonte – AFC (Confederazione)',
 url: 'https://www.estv.admin.ch/it/imposta-alla-fonte',
 detail: 'Quadro federale sulla ritenuta alla fonte, normativa e circolari aggiornate.',
 },
 ],
 },
 en: {
 badge: '2026 tax hub',
 title: 'Official Ticino withholding tax tables 2026',
 intro: 'Find Ticino’s official 2026 PDFs for your tax regime. The examples below show estimates for tables A, B, C and H.',
 disclaimer: 'The example rates and amounts are simulator estimates. Check the official PDF that matches your tax regime and family circumstances for payroll withholding.',
 cardsTitle: 'Tables A, B, C and H in the examples',
 matrixTitle: 'Indicative 2026 rates for tables A, B, C and H',
 matrixIntro: 'A quick comparison to understand how Swiss withholding changes for a single worker, a one-income couple, a two-income couple and a single parent.',
 matrixColumns: {
 scenario: 'Table',
 who: 'Scenario',
 low: 'CHF 50,000',
 medium: 'CHF 80,000',
 high: 'CHF 100,000',
 },
 fitTitle: 'How to understand which table fits your case',
 fitIntro: 'Your tax regime determines the group of tables. Your family circumstances determine the code within that group.',
 notesTitle: 'Quick checks before your first payslip',
 notes: [
 'Check that the code on your payslip matches your tax regime and family circumstances.',
 'Report children, marriage, separation or spouse income changes immediately.',
 'Make sure the simulator and the payslip use the same annual gross basis.',
 'If something looks off, compare the payslip with the net salary and payslip simulators.',
 ],
 deepLinksTitle: 'Jump straight to the right tools',
 deepLinksIntro: 'Move from general tax tables to your real scenario with net salary, payslip and tax credit tools.',
 openLabel: 'Open',
 faqTitle: 'FAQ about 2026 withholding rates',
 faq: [
 {
 question: 'What is the difference between tables A, B, C and H?',
 answer: 'A is usually for single people without dependent children. B is for married workers with one income. C is for married workers with two incomes. H is for single parents with dependent children.',
 },
 {
 question: 'Does the Italian municipality of residence decide the Swiss table?',
 answer: 'Your municipality of residence can help determine your tax status as a cross-border worker. Within the applicable group, the code depends on your family circumstances.',
 },
 {
 question: 'Why is my payslip percentage different from the simulator?',
 answer: 'The most common reasons are a wrong table, children not registered, bonus or 13th salary effects, payroll timing, or a mismatch between annual and monthly gross salary.',
 },
 {
 question: 'If I have children, can the withholding tax be lower?',
 answer: 'Often yes, but it depends on the table applied and the household setup. The simulator helps you compare the impact quickly.',
 },
 {
 question: 'Do new cross-border workers need to look only at the Swiss tax table?',
 answer: 'No. Ticino withholding remains central, but it must be read together with Italian IRPEF, the allowance and the tax credit rules.',
 },
 ],
 cards: {
 A: {
 title: 'Table A',
 who: 'Single or divorced, no dependent children',
 detail: 'The examples use this scenario for the ordinary tariffs.',
 },
 B: {
 title: 'Table B',
 who: 'Married, one income',
 detail: 'Usually more favorable than A at the same gross salary because it reflects a family with one main income.',
 },
 C: {
 title: 'Table C',
 who: 'Married, two incomes',
 detail: 'Relevant when both spouses earn. It is also one of the cases where payroll classification mistakes show up quickly.',
 },
 H: {
 title: 'Table H',
 who: 'Single parent with dependent children',
 detail: 'Designed for single-parent households. If it is not applied correctly, net pay can be materially lower than expected.',
 },
 },
 ctas: [
 {
 title: 'Run the 2026 net salary simulator',
 body: 'See how your net pay changes with your own tax table and salary.',
 route: { activeTab: 'calculator' },
 },
 {
 title: 'Check your payslip',
 body: 'Compare withholding tax, AVS, LPP and other deductions line by line.',
 route: { activeTab: 'calculator', calcolatoreSubTab: 'payslip' },
 },
 {
 title: 'Estimate the tax credit',
 body: 'For new cross-border workers, combine Swiss withholding and Italian IRPEF.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-credit' },
 },
 {
 title: 'Read the Swiss tax guide',
 body: 'Go deeper on corrections, ordinary assessment and tax table checks.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-return', taxReturnCountry: 'svizzera' },
 },
 ],
 officialSourcesTitle: 'Official 2026 table PDFs',
 officialSourcesIntro: 'The Ticino Division of Contributions publishes a PDF for each table code. Values from the simulator on this page remain estimates.',
 officialLinks: [
 {
 label: 'Withholding tax tariffs – Canton Ticino',
 url: OFFICIAL_WITHHOLDING_TAX_OVERVIEW_URL,
 detail: 'Official Ticino index of calculation tables and published years.',
 },
 {
 label: 'Withholding tax – FTA (Swiss Confederation)',
 url: 'https://www.estv.admin.ch/en/tax-at-source',
 detail: 'Federal framework on withholding tax, regulations and updated circulars.',
 },
 ],
 },
 de: {
 badge: 'Offizielle Tabellen 2026',
 title: 'Offizielle Quellensteuertabellen Tessin 2026',
 intro: 'Hier finden Sie die offiziellen Tessiner PDFs 2026 für Ihr Steuerregime. Die Beispiele unten zeigen Richtwerte für die Tabellen A, B, C und H.',
 disclaimer: 'Die Beispielwerte sind Schätzungen des Rechners. Prüfen Sie für den Lohnabzug das offizielle PDF, das zu Ihrem Steuerregime und Ihrer Familiensituation passt.',
 cardsTitle: 'Die Tabellen A, B, C und H in den Beispielen',
 matrixTitle: 'Richtwerte 2026 für die Tabellen A, B, C und H',
 matrixIntro: 'Schneller Vergleich fuer Alleinstehende, Ehepaare mit einem Einkommen, Ehepaare mit zwei Einkommen und Alleinerziehende.',
 matrixColumns: {
 scenario: 'Tabelle',
 who: 'Szenario',
 low: 'CHF 50.000',
 medium: 'CHF 80.000',
 high: 'CHF 100.000',
 },
 fitTitle: 'So erkennen Sie die richtige Tabelle',
 fitIntro: 'Das Steuerregime bestimmt die Tabellengruppe. Innerhalb der Gruppe richtet sich der Tarifcode nach Ihrer Familiensituation.',
 notesTitle: 'Schnellchecks vor der ersten Lohnabrechnung',
 notes: [
 'Prüfen Sie, ob der Tarifcode auf Ihrer Lohnabrechnung zu Ihrem Steuerregime und Ihrer Familiensituation passt.',
 'Melden Sie Kinder, Heirat, Trennung oder Aenderungen beim Einkommen des Ehepartners sofort.',
 'Vergleichen Sie, ob Simulator und Payroll dieselbe Jahreslohn-Basis verwenden.',
 'Bei Unstimmigkeiten Lohnabrechnung, Nettolohn-Simulator und Steuerleitfaden gemeinsam pruefen.',
 ],
 deepLinksTitle: 'Direkt zu den passenden Tools',
 deepLinksIntro: 'Von der allgemeinen Tabelle direkt zur eigenen Situation: Nettolohn, Lohnabrechnung und Steuergutschrift.',
 openLabel: 'Oeffnen',
 faqTitle: 'FAQ zur Quellensteuer 2026',
 faq: [
 {
 question: 'Worin unterscheiden sich die Tabellen A, B, C und H?',
 answer: 'A gilt meist fuer Alleinstehende ohne Kinder. B fuer Verheiratete mit einem Einkommen. C fuer Verheiratete mit zwei Einkommen. H fuer Alleinerziehende mit unterhaltspflichtigen Kindern.',
 },
 {
 question: 'Bestimmt die italienische Wohngemeinde die Schweizer Tabelle?',
 answer: 'Die Wohngemeinde kann für den steuerlichen Grenzgängerstatus relevant sein. Innerhalb der anwendbaren Tabellengruppe richtet sich der Tarifcode nach der Familiensituation.',
 },
 {
 question: 'Warum weicht der Prozentsatz auf meiner Lohnabrechnung vom Simulator ab?',
 answer: 'Hauefige Gruende sind eine falsche Tabelle, nicht erfasste Kinder, Bonus- oder 13.-Monatslohn-Effekte, Payroll-Zeitpunkte oder unterschiedliche Brutto-Basis.',
 },
 {
 question: 'Kann die Quellensteuer mit Kindern tiefer sein?',
 answer: 'Oft ja, aber das haengt von der angewendeten Tabelle und der Familiensituation ab. Der Simulator zeigt die Unterschiede schnell.',
 },
 {
 question: 'Muessen neue Grenzgaenger nur die Schweizer Tabelle ansehen?',
 answer: 'Nein. Die Tessiner Quellensteuer bleibt zentral, muss aber zusammen mit italienischer IRPEF, Freibetrag und Steuergutschrift gelesen werden.',
 },
 ],
 cards: {
 A: {
 title: 'Tabelle A',
 who: 'Ledig oder geschieden, keine Kinder',
 detail: 'Dieses Beispiel gehört zu den ordentlichen Tarifen.',
 },
 B: {
 title: 'Tabelle B',
 who: 'Verheiratet, ein Einkommen',
 detail: 'Meist guenstiger als A bei gleichem Bruttolohn, weil sie einen Haushalt mit einem Haupteinkommen widerspiegelt.',
 },
 C: {
 title: 'Tabelle C',
 who: 'Verheiratet, zwei Einkommen',
 detail: 'Relevant, wenn beide Ehepartner verdienen. Hier fallen Payroll-Fehler oft besonders schnell auf.',
 },
 H: {
 title: 'Tabelle H',
 who: 'Alleinerziehend mit Kindern',
 detail: 'Fuer Einelternhaushalte gedacht. Eine falsche Einstufung kann den Nettolohn deutlich verschlechtern.',
 },
 },
 ctas: [
 {
 title: 'Nettolohn 2026 simulieren',
 body: 'Sehen Sie sofort, wie sich Tabelle und Lohn auf Ihren Nettobetrag auswirken.',
 route: { activeTab: 'calculator' },
 },
 {
 title: 'Lohnabrechnung pruefen',
 body: 'Vergleichen Sie Quellensteuer, AVS, LPP und weitere Abzuege Zeile fuer Zeile.',
 route: { activeTab: 'calculator', calcolatoreSubTab: 'payslip' },
 },
 {
 title: 'Steuergutschrift berechnen',
 body: 'Fuer neue Grenzgaenger: Schweizer Quellensteuer und italienische IRPEF zusammen betrachten.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-credit' },
 },
 {
 title: 'Schweizer Steuerleitfaden',
 body: 'Mehr zu Berichtigung, ordentlicher Veranlagung und Tarifpruefung.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-return', taxReturnCountry: 'svizzera' },
 },
 ],
 officialSourcesTitle: 'Offizielle Tabellen-PDFs 2026',
 officialSourcesIntro: 'Die Steuerverwaltung des Kantons Tessin veröffentlicht für jeden Tarifcode ein PDF. Die Rechnerwerte auf dieser Seite bleiben Schätzungen.',
 officialLinks: [
 {
 label: 'Quellensteuertarife – Kanton Tessin',
 url: OFFICIAL_WITHHOLDING_TAX_OVERVIEW_URL,
 detail: 'Offizielles Tessiner Verzeichnis der Berechnungstabellen und veröffentlichten Jahre.',
 },
 {
 label: 'Quellensteuer – ESTV (Bund)',
 url: 'https://www.estv.admin.ch/de/quellensteuer',
 detail: 'Bundesrechtlicher Rahmen zur Quellensteuer, Verordnungen und aktuelle Rundschreiben.',
 },
 ],
 },
 fr: {
 badge: 'Barèmes officiels 2026',
 title: 'Barèmes officiels impôt à la source Tessin 2026',
 intro: 'Consultez les PDF officiels 2026 du Tessin pour votre régime fiscal. Les exemples ci-dessous donnent des estimations pour les barèmes A, B, C et H.',
 disclaimer: 'Les taux et montants indiqués dans les exemples sont des estimations. Pour la retenue sur le salaire, vérifiez le PDF officiel qui correspond à votre régime fiscal et à votre situation familiale.',
 cardsTitle: 'Les barèmes A, B, C et H dans les exemples',
 matrixTitle: 'Taux indicatifs 2026 pour les barèmes A, B, C et H',
 matrixIntro: 'Comparaison rapide pour une personne seule, un couple a un revenu, un couple a deux revenus et un parent seul.',
 matrixColumns: {
 scenario: 'Bareme',
 who: 'Situation',
 low: 'CHF 50 000',
 medium: 'CHF 80 000',
 high: 'CHF 100 000',
 },
 fitTitle: 'Comment identifier le bon bareme',
 fitIntro: 'Le régime fiscal détermine le groupe de barèmes. Dans ce groupe, le code dépend de la situation familiale.',
 notesTitle: 'Verifications rapides avant la premiere fiche de paie',
 notes: [
 'Vérifiez que le code sur votre fiche de paie correspond à votre régime fiscal et à votre situation familiale.',
 'Signalez rapidement enfants, mariage, separation ou changement de revenu du conjoint.',
 'Assurez-vous que le simulateur et la paie utilisent la meme base de salaire brut annuel.',
 'En cas d ecart, comparez la fiche de paie, le simulateur net et le guide fiscal suisse.',
 ],
 deepLinksTitle: 'Accedez directement aux bons outils',
 deepLinksIntro: 'Passez du cadre general a votre situation reelle avec les outils net, fiche de paie et credit d impot.',
 openLabel: 'Ouvrir',
 faqTitle: 'FAQ sur les baremes 2026',
 faq: [
 {
 question: 'Quelle est la difference entre les baremes A, B, C et H?',
 answer: 'Le A s applique generalement aux personnes seules sans enfant. Le B aux couples maries avec un seul revenu. Le C aux couples maries avec deux revenus. Le H aux parents seuls avec enfants a charge.',
 },
 {
 question: 'La commune italienne de residence decide-t-elle du bareme suisse?',
 answer: 'La commune de résidence peut contribuer à déterminer le statut de frontalier fiscal. Dans le groupe applicable, le code dépend de la situation familiale.',
 },
 {
 question: 'Pourquoi le pourcentage de ma fiche de paie differe-t-il du simulateur?',
 answer: 'Les raisons les plus frequentes sont un mauvais bareme, des enfants non enregistres, un bonus, un 13e salaire, le calendrier de paie ou une base brute differente.',
 },
 {
 question: 'Avec des enfants, puis-je payer moins d impot a la source?',
 answer: 'Souvent oui, mais cela depend du bareme applique et de la situation du foyer. Le simulateur permet de comparer rapidement les cas.',
 },
 {
 question: 'Les nouveaux frontaliers doivent-ils regarder uniquement le bareme suisse?',
 answer: 'Non. L impot a la source tessinois reste central, mais il doit etre lu avec l IRPEF italienne, la franchise et le credit d impot.',
 },
 ],
 cards: {
 A: {
 title: 'Bareme A',
 who: 'Celibataire ou divorce, sans enfant a charge',
 detail: 'Cet exemple correspond à un barème du régime ordinaire.',
 },
 B: {
 title: 'Bareme B',
 who: 'Marie, un seul revenu',
 detail: 'Souvent plus favorable que le A a salaire brut egal, car il reflète un foyer avec un seul revenu principal.',
 },
 C: {
 title: 'Bareme C',
 who: 'Marie, deux revenus',
 detail: 'Important si les deux conjoints travaillent. C est aussi un cas ou les erreurs de paie se voient vite sur le net.',
 },
 H: {
 title: 'Bareme H',
 who: 'Parent seul avec enfants a charge',
 detail: 'Prevue pour les familles monoparentales. Si elle est mal appliquee, le net peut etre nettement plus bas que prevu.',
 },
 },
 ctas: [
 {
 title: 'Simuler le net 2026',
 body: 'Voyez tout de suite comment votre bareme et votre salaire modifient le net.',
 route: { activeTab: 'calculator' },
 },
 {
 title: 'Verifier la fiche de paie',
 body: 'Comparez impot a la source, AVS, LPP et autres retenues ligne par ligne.',
 route: { activeTab: 'calculator', calcolatoreSubTab: 'payslip' },
 },
 {
 title: 'Calculer le credit d impot',
 body: 'Pour les nouveaux frontaliers, croisez retenue suisse et IRPEF italienne.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-credit' },
 },
 {
 title: 'Guide fiscal suisse',
 body: 'Approfondissez correction, taxation ordinaire et verification du bareme applique.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-return', taxReturnCountry: 'svizzera' },
 },
 ],
 officialSourcesTitle: 'PDF officiels des barèmes 2026',
 officialSourcesIntro: 'La Division des contributions du Tessin publie un PDF pour chaque code de barème. Les valeurs du simulateur présentées ici restent des estimations.',
 officialLinks: [
 {
 label: 'Baremes impot a la source – Canton du Tessin',
 url: OFFICIAL_WITHHOLDING_TAX_OVERVIEW_URL,
 detail: 'Index officiel du Tessin avec les tables de calcul et les années publiées.',
 },
 {
 label: 'Impot a la source – AFC (Confederation)',
 url: 'https://www.estv.admin.ch/fr/impot-a-la-source',
 detail: 'Cadre federal de l impot a la source, reglements et circulaires a jour.',
 },
 ],
 },
};

function formatPercent(locale: Locale, value: number): string {
 return new Intl.NumberFormat(locale, {
 style: 'percent',
 minimumFractionDigits: 1,
 maximumFractionDigits: 1,
 }).format(value);
}

function computeRate(code: TableCode, income: number, year: WithholdingTableYear): number {
 const scenario = SCENARIOS.find((item) => item.code === code)!;
 // Tariffa ufficiale AFC: il numero di figli e' gia' nel codice tariffa, nessuna riduzione a mano.
 return getTicinoTaxRate(income, scenario.state, scenario.children, scenario.spouseWorks, false, year).rate;
}

export default function WithholdingRatesHub({ year = 2026 }: { year?: WithholdingTableYear }) {
 const [locale] = useLocale();
 const copy = COPY_BY_LOCALE[locale];
 const annualCopy = WITHHOLDING_2027_COPY[locale];
 const yearLink = withholdingOtherYearLink(year, locale);
 const guide = year === 2027
 ? { href: WITHHOLDING_2027_DIAGRAM_URL, label: annualCopy.diagramLabel }
 : withholdingCodeGuideLink(locale);

 return (
 <div className="space-y-6">
 {year === 2027 ? (
 <header>
 <ToolTitle className="text-3xl font-bold font-display text-heading">{annualCopy.title}</ToolTitle>
 <p className="mt-3 max-w-4xl text-sm leading-7 text-body">{annualCopy.intro}</p>
 </header>
 ) : (
 <section className="rounded-2xl bg-gradient-to-br from-success-strong via-success-strong-hover to-info-strong p-4 sm:p-6 text-on-accent shadow-xl shadow-success-strong/20">
 <div className="inline-flex items-center gap-2 rounded-full bg-on-accent/15 px-3 py-1 text-xs font-bold uppercase tracking-[0.14em]">
 <Coins className="h-4 w-4" />
 {copy.badge}
 </div>
 <ToolTitle className="mt-4 max-w-4xl text-3xl font-bold font-display leading-tight sm:text-4xl">{copy.title}</ToolTitle>
 <p className="mt-4 max-w-4xl text-sm leading-7 text-on-accent sm:text-base">{copy.intro}</p>
 <div className="mt-6 rounded-2xl border border-on-accent/20 bg-on-accent/10 p-4 text-sm leading-7 text-on-accent">
 {copy.disclaimer}
 </div>
 <div className="mt-6 flex flex-wrap gap-3">
 {copy.ctas.slice(0, 2).map((cta) => (
 <a
 key={cta.title}
 href={buildPath(cta.route, locale)}
 className="inline-flex items-center gap-2 rounded-2xl bg-surface px-4 py-3 text-sm font-bold text-success no-underline transition hover:-translate-y-0.5 hover:bg-success-subtle "
 >
 {cta.title}
 <ArrowRight className="h-4 w-4" />
 </a>
 ))}
 </div>
 </section>
 )}
 {year === 2026
 ? <Tables2027Notice />
 : <a href={yearLink.href} className="inline-block font-semibold text-link underline">{yearLink.label}</a>}

 <section className="rounded-2xl border border-success-border bg-success-subtle p-4 sm:p-6 shadow-sm">
 <div className="flex items-center gap-3">
 <ExternalLink className="h-5 w-5 text-success" />
 <h2 className="text-2xl font-bold font-display text-heading">{year === 2027 ? annualCopy.yearLink[2027] : copy.officialSourcesTitle}</h2>
 </div>
 {year === 2026 && <p className="mt-3 max-w-4xl text-sm leading-7 text-body">{copy.officialSourcesIntro}</p>}
 <a href={guide.href} className="mt-2 inline-block font-semibold text-link underline">{guide.label}</a>
 {getOfficialWithholdingTaxTableGroups(year).map((group) => {
 const titleId = `withholding-table-group-${group.id}`;
 return (
 <div key={group.id} className="mt-5">
 <h3 id={titleId} className="text-base font-semibold text-heading">{group.label[locale]}</h3>
 <ul className="mt-2 grid gap-4 sm:grid-cols-2" aria-labelledby={titleId}>
 {group.tables.map((table) => (
 <li key={table.code} className="rounded-2xl border border-success-border bg-surface p-4">
 <a
 href={table.url}
 target="_blank"
 rel="noopener noreferrer"
 className="group inline-flex items-center gap-2 no-underline"
 >
 <span className="text-sm font-bold text-success">{table.label[locale]}</span>
 <ExternalLink className="h-3.5 w-3.5 text-success" aria-hidden="true" />
 </a>
 <p className="mt-2 text-sm leading-6 text-subtle">{table.detail[locale]}</p>
 </li>
 ))}
 </ul>
 </div>
 );
 })}
 <div className="mt-4 grid gap-4 sm:grid-cols-2">
 {copy.officialLinks.map((link) => (
 <a
 key={link.url}
 href={link.url}
 target="_blank"
 rel="noopener noreferrer"
 className="group rounded-2xl border border-success-border bg-surface p-4 no-underline transition hover:-translate-y-0.5 hover:border-success-border "
 >
 <div className="flex items-center gap-2">
 <span className="text-sm font-bold text-success">{link.label}</span>
 <ExternalLink className="h-3.5 w-3.5 text-success" />
 </div>
 <p className="mt-2 text-sm leading-6 text-subtle">{link.detail}</p>
 </a>
 ))}
 </div>
 </section>

 {year === 2026 && <>
 <section className="space-y-4">
 <div>
 <h2 className="text-2xl font-bold font-display text-heading">{copy.cardsTitle}</h2>
 </div>
 <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
 {SCENARIOS.map((scenario) => {
 const item = copy.cards[scenario.code];
 return (
 <article
 key={scenario.code}
 className="rounded-2xl border border-edge bg-surface p-4 sm:p-6 shadow-sm"
 >
 <div className="inline-flex rounded-full bg-success-subtle px-3 py-1 text-xs font-bold text-success">
 {scenario.badge}
 </div>
 <h3 className="mt-4 text-lg font-bold font-display text-heading">{item.title}</h3>
 <p className="mt-2 text-sm font-semibold text-body">{item.who}</p>
 <p className="mt-3 text-sm leading-7 text-subtle">{item.detail}</p>
 </article>
 );
 })}
 </div>
 </section>

 <section className="rounded-2xl border border-edge bg-surface p-4 sm:p-6 shadow-sm">
 <div className="flex items-center gap-3">
 <Receipt className="h-5 w-5 text-success" />
 <h2 className="text-2xl font-bold font-display text-heading">{copy.matrixTitle}</h2>
 </div>
 <p className="mt-3 max-w-4xl text-sm leading-7 text-subtle">{copy.matrixIntro}</p>
 <div className="mt-5 overflow-x-auto">
 <table className="min-w-full border-separate border-spacing-0 overflow-hidden rounded-2xl">
 <thead>
 <tr>
 <th className="bg-surface-raised px-4 py-3 text-left text-xs font-bold uppercase tracking-[0.12em] text-subtle">{copy.matrixColumns.scenario}</th>
 <th className="bg-surface-raised px-4 py-3 text-left text-xs font-bold uppercase tracking-[0.12em] text-subtle">{copy.matrixColumns.who}</th>
 <th className="bg-surface-raised px-4 py-3 text-left text-xs font-bold uppercase tracking-[0.12em] text-subtle">{copy.matrixColumns.low}</th>
 <th className="bg-surface-raised px-4 py-3 text-left text-xs font-bold uppercase tracking-[0.12em] text-subtle">{copy.matrixColumns.medium}</th>
 <th className="bg-surface-raised px-4 py-3 text-left text-xs font-bold uppercase tracking-[0.12em] text-subtle">{copy.matrixColumns.high}</th>
 </tr>
 </thead>
 <tbody>
 {SCENARIOS.map((scenario) => (
 <tr key={scenario.code}>
 <td className="border-t border-edge px-4 py-4 text-sm font-bold text-heading">{scenario.badge}</td>
 <td className="border-t border-edge px-4 py-4 text-sm text-subtle">{copy.cards[scenario.code].who}</td>
 {INCOME_STEPS.map((income) => (
 <td key={income} className="border-t border-edge px-4 py-4 text-sm font-semibold text-strong">
 {formatPercent(locale, computeRate(scenario.code, income, year))}
 </td>
 ))}
 </tr>
 ))}
 </tbody>
 </table>
 </div>
 </section>

 <section className="grid gap-6 xl:grid-cols-[1.15fr_0.85fr]">
 <article className="rounded-2xl border border-edge bg-surface p-4 sm:p-6 shadow-sm">
 <div className="flex items-center gap-3">
 <HelpCircle className="h-5 w-5 text-success" />
 <h2 className="text-2xl font-bold font-display text-heading">{copy.fitTitle}</h2>
 </div>
 <p className="mt-3 text-sm leading-7 text-subtle">{copy.fitIntro}</p>
 <div className="mt-5 space-y-3">
 {SCENARIOS.map((scenario) => (
 <div key={scenario.code} className="rounded-2xl border border-edge p-4">
 <div className="flex items-center gap-3">
 <div className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-success-subtle text-xs font-bold text-success">
 {scenario.code}
 </div>
 <div>
 <h3 className="text-sm font-bold text-heading">{copy.cards[scenario.code].title}</h3>
 <p className="text-sm text-subtle">{copy.cards[scenario.code].who}</p>
 </div>
 </div>
 </div>
 ))}
 </div>
 </article>

 <article className="rounded-2xl border border-edge bg-surface p-4 sm:p-6 shadow-sm">
 <div className="flex items-center gap-3">
 <CheckCircle2 className="h-5 w-5 text-success" />
 <h2 className="text-2xl font-bold font-display text-heading">{copy.notesTitle}</h2>
 </div>
 <ul className="mt-5 space-y-3">
 {copy.notes.map((note) => (
 <li key={note} className="rounded-2xl bg-surface-alt px-4 py-3 text-sm leading-7 text-body">
 {note}
 </li>
 ))}
 </ul>
 </article>
 </section>

 <section className="rounded-2xl border border-edge bg-surface p-4 sm:p-6 shadow-sm">
 <div className="flex items-center gap-3">
 <Calculator className="h-5 w-5 text-success" />
 <h2 className="text-2xl font-bold font-display text-heading">{copy.deepLinksTitle}</h2>
 </div>
 <p className="mt-3 max-w-4xl text-sm leading-7 text-subtle">{copy.deepLinksIntro}</p>
 <div className="mt-5 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
 {copy.ctas.map((cta) => (
 <a
 key={cta.title}
 href={buildPath(cta.route, locale)}
 className="group rounded-2xl border border-edge p-4 sm:p-6 no-underline transition hover:-translate-y-0.5 hover:border-success-border"
 >
 <h3 className="text-base font-bold text-heading">{cta.title}</h3>
 <p className="mt-2 text-sm leading-7 text-subtle">{cta.body}</p>
 <span className="mt-4 inline-flex items-center gap-2 text-sm font-bold text-success">
 {copy.openLabel}
 <ArrowRight className="h-4 w-4 transition group-hover:translate-x-0.5" />
 </span>
 </a>
 ))}
 </div>
 </section>

 <section className="rounded-2xl border border-edge bg-surface p-4 sm:p-6 shadow-sm">
 <div className="flex items-center gap-3">
 <FileText className="h-5 w-5 text-success" />
 <h2 className="text-2xl font-bold font-display text-heading">{copy.faqTitle}</h2>
 </div>
 <div className="mt-5 grid gap-4">
 {copy.faq.map((item) => (
 <article key={item.question} className="rounded-2xl border border-edge p-5">
 <h3 className="text-base font-bold text-heading">{item.question}</h3>
 <p className="mt-2 text-sm leading-7 text-subtle">{item.answer}</p>
 </article>
 ))}
 </div>
 </section>
 </>}
 </div>
 );
}
