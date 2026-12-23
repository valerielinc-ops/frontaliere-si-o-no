import React, { Suspense } from 'react';
import {
 ArrowRight,
 Calculator,
 CheckCircle2,
 FileText,
 HelpCircle,
 Receipt,
 Shield,
 Users,
} from 'lucide-react';
import { lazyRetry } from '@/services/lazyRetry';

const RelatedTools = lazyRetry(() => import('@/components/shared/RelatedTools'));
import { buildPath } from '@/services/router';
import { useLocale, type Locale } from '@/services/i18n';
import { buildReferenceNetScenario } from '@/services/referenceNetScenario';
import { ToolTitle } from '@/components/shared/StaticPageFrame';

const EXAMPLE = buildReferenceNetScenario();
const hundreds = (value: number) => Math.round(value / 100) * 100;
const exampleRate = EXAMPLE.rate.toFixed(4);
const exampleRateComma = exampleRate.replace('.', ',');
const exampleDate = EXAMPLE.rateDate.split('-').reverse().join('/');

type Copy = {
 badge: string;
 title: string;
 intro: string;
 disclaimer: string;
 regimeTitle: string;
 regimeCards: Array<{ icon: 'shield' | 'receipt' | 'users' | 'calculator'; title: string; body: string }>;
 howTitle: string;
 howSteps: string[];
 exampleTitle: string;
 exampleIntro: string;
 exampleRows: Array<{ label: string; value: string }>;
 exampleNote: string;
 deepLinksTitle: string;
 deepLinksIntro: string;
 openLabel: string;
 faqTitle: string;
 faq: Array<{ question: string; answer: string }>;
 ctas: Array<{ title: string; body: string; route: Parameters<typeof buildPath>[0] }>;
};

const ICON_MAP = { shield: Shield, receipt: Receipt, users: Users, calculator: Calculator };

const COPY_BY_LOCALE: Record<Locale, Copy> = {
 it: {
 badge: 'Nuovo accordo 2024',
 title: 'Simulazione Tasse Nuovi Frontalieri',
 intro: 'Sei un "nuovo frontaliere" se risiedi in un comune dell\'elenco entro i 20 km, lavori in Ticino, Grigioni o Vallese, rientri ogni giorno e non beneficiavi del regime transitorio (attività da frontaliere tra il 31 dicembre 2018 e il 17 luglio 2023): la tassazione è concorrente in Svizzera e in Italia. Questa guida spiega come funziona il regime fiscale e come calcolare il tuo stipendio netto.',
 disclaimer: 'Le informazioni sono aggiornate all\'accordo fiscale Italia-Svizzera 2024 e alle tabelle Ticino 2026. Per casi particolari si consiglia di consultare un professionista fiscale.',
 regimeTitle: 'Come funziona la tassazione dei nuovi frontalieri',
 regimeCards: [
 {
 icon: 'shield',
 title: 'Imposta alla fonte in Svizzera',
 body: 'Il datore di lavoro svizzero trattiene l\'imposta alla fonte direttamente dalla busta paga. Per i nuovi frontalieri in Ticino si legge la tariffa ufficiale 2026 R, S, T o U, che include già il tetto dell\'80% dell\'aliquota ordinaria, in base a stato civile, figli e reddito lordo annuo.',
 },
 {
 icon: 'receipt',
 title: 'IRPEF in Italia con franchigia',
 body: 'L\'Italia tassa il reddito svizzero con l\'IRPEF ordinaria, ma concede una franchigia di \u20AC10.000: i primi 10.000 euro di reddito non vengono tassati in Italia. Spetta ai frontalieri che soddisfano le condizioni di legge, non dipende dalla sola distanza di 20 km.',
 },
 {
 icon: 'users',
 title: 'Credito d\'imposta anti-doppia imposizione',
 body: 'Per evitare di pagare due volte, l\'imposta alla fonte svizzera viene detratta dall\'IRPEF italiana tramite il credito d\'imposta (Art. 165 TUIR). Il credito non puo superare la quota di IRPEF relativa al reddito estero.',
 },
 {
 icon: 'calculator',
 title: 'Calcolo automatico nel simulatore',
 body: 'Il simulatore Frontaliere Ticino applica automaticamente tutti questi meccanismi: inserisci il lordo annuo, lo stato civile, i figli, il tipo di frontaliere e la zona di residenza per ottenere il netto mensile in pochi secondi.',
 },
 ],
 howTitle: 'Passaggi chiave per calcolare il netto',
 howSteps: [
 'Parti dallo stipendio lordo annuo in CHF indicato nel contratto svizzero.',
 'Sottrai i contributi sociali: AVS 5,3%, AC 1,1%, LAINF, IGM e LPP (sul salario coordinato, minimo legale).',
 'Leggi l\'imposta alla fonte ticinese nella tariffa corretta: R, S, T o U per i nuovi frontalieri (già all\'80%), A, B, C o H negli altri casi.',
 'Converti il reddito netto svizzero in EUR al tasso di cambio medio annuo.',
 'Calcola l\'IRPEF italiana sul reddito estero meno la franchigia di \u20AC10.000.',
 'Detrai il credito d\'imposta per le tasse svizzere gia pagate.',
 'Il risultato finale e il tuo stipendio netto mensile in euro.',
 ],
 exampleTitle: 'Esempio pratico: CHF 80.000 lordi, single, senza figli',
 exampleIntro: 'Ecco una simulazione indicativa per un nuovo frontaliere single residente entro 20 km dal confine:',
 exampleRows: [
 { label: 'Lordo annuo', value: `CHF ${EXAMPLE.grossCHF.toLocaleString('it-IT')}` },
 { label: 'Contributi CH (AVS, AC, LPP...)', value: `~ CHF ${hundreds(EXAMPLE.socialCHF).toLocaleString('it-IT')}` },
 { label: 'Imposta alla fonte Ticino (tariffa R0, già all\'80%)', value: `~ CHF ${hundreds(EXAMPLE.sourceTaxCHF).toLocaleString('it-IT')}` },
 { label: 'Netto CH annuo', value: `~ CHF ${hundreds(EXAMPLE.swissNetCHF).toLocaleString('it-IT')}` },
 { label: `Conversione EUR (cambio ${exampleRateComma}, ${exampleDate})`, value: `~ \u20AC${hundreds(EXAMPLE.swissNetEUR).toLocaleString('it-IT')}` },
 { label: 'IRPEF e addizionali su reddito estero (con franchigia)', value: `~ \u20AC${hundreds(EXAMPLE.irpefEUR).toLocaleString('it-IT')}` },
 { label: 'Credito d\'imposta (tasse CH)', value: `~ -\u20AC${hundreds(EXAMPLE.creditEUR).toLocaleString('it-IT')}` },
 { label: 'Netto finale annuo', value: `~ \u20AC${hundreds(EXAMPLE.newNetAnnualEUR).toLocaleString('it-IT')}` },
 ],
 exampleNote: 'Stima del calcolatore con queste ipotesi: 30 anni, tariffa R0, 12 mensilità, nessun premio sanitario. Il simulatore calcola il netto con i tuoi parametri.',
 deepLinksTitle: 'Calcola il tuo netto adesso',
 deepLinksIntro: 'Passa dalla teoria alla pratica: usa gli strumenti gratuiti per simulare la tua situazione reale.',
 openLabel: 'Apri',
 faqTitle: 'Domande frequenti sui nuovi frontalieri',
 faq: [
 {
 question: 'Chi sono i"nuovi frontalieri"?',
 answer: 'Sono i frontalieri fiscali che non beneficiano del regime transitorio (attività da frontaliere tra il 31 dicembre 2018 e il 17 luglio 2023), con comune entro i 20 km, lavoro in Ticino, Grigioni o Vallese e rientro quotidiano. A differenza dei vecchi frontalieri, pagano tasse sia in Svizzera (imposta alla fonte) sia in Italia (IRPEF con franchigia). La sola data di assunzione non basta.',
 },
 {
 question: 'La franchigia di \u20AC10.000 si applica sempre?',
 answer: 'No. Secondo l\'Agenzia delle Entrate (circolare 25/E del 2023) la soglia di \u20AC10.000 vale per i lavoratori frontalieri in generale: la distanza oltre 20 km non la esclude da sola. Verifica le condizioni di lavoro continuativo ed esclusivo.',
 },
 {
 question: 'Devo fare la dichiarazione dei redditi in Italia?',
 answer: 'Si. I nuovi frontalieri devono dichiarare il reddito svizzero in Italia tramite il Modello 730 o il Modello Redditi PF, indicando il credito d\'imposta nel quadro CE per le tasse pagate in Svizzera.',
 },
 {
 question: 'Quanto costa usare il simulatore?',
 answer: 'Nulla. Il simulatore e completamente gratuito e non richiede registrazione. Inserisci i tuoi dati e ottieni il calcolo in pochi secondi.',
 },
 ],
 ctas: [
 {
 title: 'Simula il tuo netto 2026',
 body: 'Calcola lo stipendio netto con il regime nuovi frontalieri in pochi click.',
 route: { activeTab: 'calculator' },
 },
 {
 title: 'Credito d\'imposta',
 body: 'Approfondisci il meccanismo anti-doppia imposizione e calcola la detrazione.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-credit' },
 },
 {
 title: 'Dichiarazione dei redditi',
 body: 'Guida passo-passo per compilare il 730 o il Modello Redditi PF come frontaliere.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-return', taxReturnCountry: 'italia' },
 },
 ],
 },
 en: {
 badge: 'New Agreement 2024',
 title: 'Tax Simulation for New Cross-Border Workers',
 intro: 'You are a "new cross-border worker" if you live in a municipality on the official list within 20 km, work in Ticino, Graubünden or Valais, return home daily and did not benefit from the transitional regime (work as a cross-border worker between 31 December 2018 and 17 July 2023): you are taxed concurrently in Switzerland and Italy. This guide explains how the tax regime works and how to calculate your net salary.',
 disclaimer: 'Information is based on the Italy-Switzerland fiscal agreement 2024 and Ticino 2026 tax tables. For complex cases, consult a tax professional.',
 regimeTitle: 'How new cross-border worker taxation works',
 regimeCards: [
 {
 icon: 'shield',
 title: 'Withholding tax in Switzerland',
 body: 'Your Swiss employer withholds tax at source from your payslip. In Ticino, new cross-border workers are read in the official 2026 tariff R, S, T or U, which already includes the 80% cap on the ordinary rate, based on marital status, children, and gross annual income.',
 },
 {
 icon: 'receipt',
 title: 'IRPEF in Italy with franchise',
 body: 'Italy taxes your Swiss income with standard IRPEF rates, but grants a EUR 10,000 franchise: the first 10,000 euros are not taxed in Italy. It goes to cross-border workers who meet the legal conditions and does not depend on the 20 km distance alone.',
 },
 {
 icon: 'users',
 title: 'Tax credit to avoid double taxation',
 body: 'To prevent paying twice, Swiss withholding tax is deducted from Italian IRPEF through the foreign tax credit (Art. 165 TUIR). The credit cannot exceed the IRPEF share attributable to foreign income.',
 },
 {
 icon: 'calculator',
 title: 'Automatic calculation in the simulator',
 body: 'The Frontaliere Ticino simulator applies all these mechanisms automatically: enter your gross salary, marital status, children, cross-border status and residence zone to get your monthly net in seconds.',
 },
 ],
 howTitle: 'Key steps to calculate your net salary',
 howSteps: [
 'Start from the gross annual salary in CHF stated in your Swiss contract.',
 'Deduct social contributions: AVS 5.3%, unemployment 1.1%, accident insurance, sickness benefits, and LPP (on the coordinated salary, legal minimum).',
 'Read Ticino withholding tax in the right tariff: R, S, T or U for new cross-border workers (already at 80%), A, B, C or H in the other cases.',
 'Convert Swiss net income to EUR at the annual average exchange rate.',
 'Calculate Italian IRPEF on foreign income minus the EUR 10,000 franchise.',
 'Deduct the tax credit for Swiss taxes already paid.',
 'The result is your monthly net salary in euros.',
 ],
 exampleTitle: 'Practical example: CHF 80,000 gross, single, no children',
 exampleIntro: 'Here is an indicative simulation for a new single cross-border worker residing within 20 km of the border:',
 exampleRows: [
 { label: 'Annual gross', value: `CHF ${EXAMPLE.grossCHF.toLocaleString('en-US')}` },
 { label: 'Swiss contributions (AVS, AC, LPP...)', value: `~ CHF ${hundreds(EXAMPLE.socialCHF).toLocaleString('en-US')}` },
 { label: 'Ticino withholding tax (tariff R0, already at 80%)', value: `~ CHF ${hundreds(EXAMPLE.sourceTaxCHF).toLocaleString('en-US')}` },
 { label: 'Swiss net annual', value: `~ CHF ${hundreds(EXAMPLE.swissNetCHF).toLocaleString('en-US')}` },
 { label: `EUR conversion (rate ${exampleRate}, ${exampleDate})`, value: `~ EUR ${hundreds(EXAMPLE.swissNetEUR).toLocaleString('en-US')}` },
 { label: 'IRPEF and local surcharges on foreign income (with franchise)', value: `~ EUR ${hundreds(EXAMPLE.irpefEUR).toLocaleString('en-US')}` },
 { label: 'Tax credit (Swiss taxes)', value: `~ -EUR ${hundreds(EXAMPLE.creditEUR).toLocaleString('en-US')}` },
 { label: 'Final net annual', value: `~ EUR ${hundreds(EXAMPLE.newNetAnnualEUR).toLocaleString('en-US')}` },
 ],
 exampleNote: 'Calculator estimate with these assumptions: age 30, tariff R0, 12 salaries, no health premium. The simulator works out the net with your own parameters.',
 deepLinksTitle: 'Calculate your net now',
 deepLinksIntro: 'Go from theory to practice: use the free tools to simulate your real situation.',
 openLabel: 'Open',
 faqTitle: 'Frequently asked questions about new cross-border workers',
 faq: [
 {
 question: 'Who are"new cross-border workers"?',
 answer: 'Tax cross-border workers who do not benefit from the transitional regime (work as a cross-border worker between 31 December 2018 and 17 July 2023), living in a municipality within 20 km, working in Ticino, Graubünden or Valais and returning home daily. Unlike old cross-border workers, they pay taxes in both Switzerland (withholding tax) and Italy (IRPEF with franchise). The hiring date alone is not enough.',
 },
 {
 question: 'Does the EUR 10,000 franchise always apply?',
 answer: 'No. According to the Agenzia delle Entrate (circular 25/E of 2023) the EUR 10,000 threshold applies to cross-border workers in general: living beyond 20 km does not exclude it by itself. Check the conditions on continuous and exclusive employment.',
 },
 {
 question: 'Do I need to file a tax return in Italy?',
 answer: 'Yes. New cross-border workers must declare their Swiss income in Italy using Modello 730 or Modello Redditi PF, indicating the tax credit in section CE for taxes paid in Switzerland.',
 },
 {
 question: 'How much does the simulator cost?',
 answer: 'Nothing. The simulator is completely free and requires no registration. Enter your data and get the calculation in seconds.',
 },
 ],
 ctas: [
 {
 title: 'Simulate your 2026 net',
 body: 'Calculate your net salary under the new cross-border worker regime in a few clicks.',
 route: { activeTab: 'calculator' },
 },
 {
 title: 'Tax credit',
 body: 'Learn about the double taxation prevention mechanism and calculate your deduction.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-credit' },
 },
 {
 title: 'Tax return guide',
 body: 'Step-by-step guide to filing your Italian tax return as a cross-border worker.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-return', taxReturnCountry: 'italia' },
 },
 ],
 },
 de: {
 badge: 'Neues Abkommen 2024',
 title: 'Steuerberechnung fuer neue Grenzgaenger',
 intro: 'Sie sind ein "neuer Grenzgaenger", wenn Sie in einer Gemeinde der offiziellen Liste innerhalb von 20 km wohnen, im Tessin, in Graubuenden oder im Wallis arbeiten, taeglich zurueckkehren und nicht vom Uebergangsregime profitieren (Grenzgaengertaetigkeit zwischen dem 31. Dezember 2018 und dem 17. Juli 2023): Sie unterliegen der konkurrierenden Besteuerung in der Schweiz und in Italien. Dieser Leitfaden erklaert das Steuersystem und wie Sie Ihr Nettogehalt berechnen.',
 disclaimer: 'Die Angaben basieren auf dem Steuerabkommen Italien-Schweiz 2024 und den Tessiner Tabellen 2026. Bei besonderen Faellen empfehlen wir eine professionelle Steuerberatung.',
 regimeTitle: 'So funktioniert die Besteuerung neuer Grenzgaenger',
 regimeCards: [
 {
 icon: 'shield',
 title: 'Quellensteuer in der Schweiz',
 body: 'Ihr Schweizer Arbeitgeber zieht die Quellensteuer direkt vom Lohn ab. Im Tessin gilt fuer neue Grenzgaenger der offizielle Tarif 2026 R, S, T oder U, der die 80%-Grenze des ordentlichen Satzes bereits enthaelt, nach Zivilstand, Kindern und Bruttojahreseinkommen.',
 },
 {
 icon: 'receipt',
 title: 'IRPEF in Italien mit Franchise',
 body: 'Italien besteuert Ihr Schweizer Einkommen mit den normalen IRPEF-Saetzen, gewaehrt aber eine Franchise von EUR 10.000: Die ersten 10.000 Euro werden in Italien nicht besteuert. Sie steht Grenzgaengern zu, die die gesetzlichen Bedingungen erfuellen, und haengt nicht allein von den 20 km ab.',
 },
 {
 icon: 'users',
 title: 'Steuergutschrift gegen Doppelbesteuerung',
 body: 'Um doppelte Zahlung zu vermeiden, wird die Schweizer Quellensteuer von der italienischen IRPEF ueber die Steuergutschrift (Art. 165 TUIR) abgezogen. Die Gutschrift darf den IRPEF-Anteil des auslaendischen Einkommens nicht uebersteigen.',
 },
 {
 icon: 'calculator',
 title: 'Automatische Berechnung im Simulator',
 body: 'Der Frontaliere Ticino-Simulator wendet alle diese Mechanismen automatisch an: Geben Sie Ihr Bruttogehalt, Zivilstand, Kinder, Grenzgaengerstatus und Wohnzone ein, um Ihr monatliches Netto in Sekunden zu erhalten.',
 },
 ],
 howTitle: 'Wichtige Schritte zur Berechnung Ihres Nettogehalts',
 howSteps: [
 'Ausgangspunkt ist das Bruttojahresgehalt in CHF laut Schweizer Vertrag.',
 'Sozialabzuege abziehen: AHV 5,3%, ALV 1,1%, UVG, KTG und BVG (auf dem koordinierten Lohn, gesetzliches Minimum).',
 'Tessiner Quellensteuer im richtigen Tarif ablesen: R, S, T oder U fuer neue Grenzgaenger (bereits zu 80%), A, B, C oder H in den anderen Faellen.',
 'Schweizer Nettoeinkommen zum Jahres-Durchschnittskurs in EUR umrechnen.',
 'Italienische IRPEF auf das auslaendische Einkommen abzueglich der EUR 10.000 Franchise berechnen.',
 'Steuergutschrift fuer bereits gezahlte Schweizer Steuern abziehen.',
 'Das Ergebnis ist Ihr monatliches Nettogehalt in Euro.',
 ],
 exampleTitle: 'Praxisbeispiel: CHF 80.000 brutto, ledig, ohne Kinder',
 exampleIntro: 'Hier eine indikative Simulation fuer einen neuen ledigen Grenzgaenger mit Wohnsitz innerhalb von 20 km der Grenze:',
 exampleRows: [
 { label: 'Jahresbrutto', value: `CHF ${EXAMPLE.grossCHF.toLocaleString('de-DE')}` },
 { label: 'CH-Beitraege (AHV, ALV, BVG...)', value: `~ CHF ${hundreds(EXAMPLE.socialCHF).toLocaleString('de-DE')}` },
 { label: 'Quellensteuer Tessin (Tarif R0, bereits zu 80%)', value: `~ CHF ${hundreds(EXAMPLE.sourceTaxCHF).toLocaleString('de-DE')}` },
 { label: 'CH-Netto jaehrlich', value: `~ CHF ${hundreds(EXAMPLE.swissNetCHF).toLocaleString('de-DE')}` },
 { label: `EUR-Umrechnung (Kurs ${exampleRateComma}, ${exampleDate})`, value: `~ EUR ${hundreds(EXAMPLE.swissNetEUR).toLocaleString('de-DE')}` },
 { label: 'IRPEF und Zuschläge auf ausländisches Einkommen (mit Freibetrag)', value: `~ EUR ${hundreds(EXAMPLE.irpefEUR).toLocaleString('de-DE')}` },
 { label: 'Steuergutschrift (CH-Steuern)', value: `~ -EUR ${hundreds(EXAMPLE.creditEUR).toLocaleString('de-DE')}` },
 { label: 'Endgueltiges Jahresnetto', value: `~ EUR ${hundreds(EXAMPLE.newNetAnnualEUR).toLocaleString('de-DE')}` },
 ],
 exampleNote: 'Schätzung des Rechners mit diesen Annahmen: 30 Jahre, Tarif R0, 12 Monatslöhne, keine Krankenkassenprämie. Der Simulator berechnet das Netto mit Ihren eigenen Angaben.',
 deepLinksTitle: 'Berechnen Sie jetzt Ihr Netto',
 deepLinksIntro: 'Von der Theorie zur Praxis: Nutzen Sie die kostenlosen Tools, um Ihre reale Situation zu simulieren.',
 openLabel: 'Oeffnen',
 faqTitle: 'Haeufige Fragen zu neuen Grenzgaengern',
 faq: [
 {
 question: 'Wer sind"neue Grenzgaenger"?',
 answer: 'Steuerliche Grenzgaenger, die nicht vom Uebergangsregime profitieren (Grenzgaengertaetigkeit zwischen dem 31. Dezember 2018 und dem 17. Juli 2023), in einer Gemeinde innerhalb von 20 km wohnen, im Tessin, in Graubuenden oder im Wallis arbeiten und taeglich zurueckkehren. Im Unterschied zu alten Grenzgaengern zahlen sie Steuern in der Schweiz (Quellensteuer) und in Italien (IRPEF mit Franchise). Das Einstellungsdatum allein genuegt nicht.',
 },
 {
 question: 'Gilt die Franchise von EUR 10.000 immer?',
 answer: 'Nein. Laut Agenzia delle Entrate (Rundschreiben 25/E von 2023) gilt die Schwelle von EUR 10.000 fuer Grenzgaenger allgemein: Ein Wohnsitz jenseits von 20 km schliesst sie nicht allein aus. Pruefen Sie die Bedingungen zur dauerhaften und ausschliesslichen Beschaeftigung.',
 },
 {
 question: 'Muss ich in Italien eine Steuererklaerung abgeben?',
 answer: 'Ja. Neue Grenzgaenger muessen ihr Schweizer Einkommen in Italien ueber das Modello 730 oder Modello Redditi PF deklarieren und die Steuergutschrift im Quadro CE angeben.',
 },
 {
 question: 'Kostet der Simulator etwas?',
 answer: 'Nein. Der Simulator ist voellig kostenlos und erfordert keine Registrierung. Geben Sie Ihre Daten ein und erhalten Sie die Berechnung in Sekunden.',
 },
 ],
 ctas: [
 {
 title: 'Netto 2026 simulieren',
 body: 'Berechnen Sie Ihr Nettogehalt unter dem neuen Grenzgaenger-Regime mit wenigen Klicks.',
 route: { activeTab: 'calculator' },
 },
 {
 title: 'Steuergutschrift',
 body: 'Erfahren Sie mehr ueber den Doppelbesteuerungsschutz und berechnen Sie Ihren Abzug.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-credit' },
 },
 {
 title: 'Steuererklaerung',
 body: 'Schritt-fuer-Schritt-Anleitung fuer die italienische Steuererklaerung als Grenzgaenger.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-return', taxReturnCountry: 'italia' },
 },
 ],
 },
 fr: {
 badge: 'Nouvel accord 2024',
 title: 'Simulation fiscale pour nouveaux frontaliers',
 intro: 'Vous etes un "nouveau frontalier" si vous residez dans une commune de la liste officielle a moins de 20 km, travaillez au Tessin, aux Grisons ou en Valais, rentrez chaque jour et ne beneficiez pas du regime transitoire (activite de frontalier entre le 31 decembre 2018 et le 17 juillet 2023) : vous etes impose de facon concurrente en Suisse et en Italie. Ce guide explique le regime fiscal et comment calculer votre salaire net.',
 disclaimer: 'Les informations sont basees sur l\'accord fiscal Italie-Suisse 2024 et les baremes du Tessin 2026. Pour les cas complexes, consultez un professionnel fiscal.',
 regimeTitle: 'Comment fonctionne la taxation des nouveaux frontaliers',
 regimeCards: [
 {
 icon: 'shield',
 title: 'Impot a la source en Suisse',
 body: 'Votre employeur suisse preleve l\'impot a la source directement sur votre salaire. Au Tessin, les nouveaux frontaliers relevent du bareme officiel 2026 R, S, T ou U, qui inclut deja le plafond de 80% du taux ordinaire, selon l\'etat civil, les enfants et le revenu brut annuel.',
 },
 {
 icon: 'receipt',
 title: 'IRPEF en Italie avec franchise',
 body: 'L\'Italie impose votre revenu suisse avec les taux IRPEF ordinaires, mais accorde une franchise de 10 000 EUR : les premiers 10 000 euros ne sont pas imposes en Italie. Elle revient aux frontaliers qui remplissent les conditions legales et ne depend pas de la seule distance de 20 km.',
 },
 {
 icon: 'users',
 title: 'Credit d\'impot anti-double imposition',
 body: 'Pour eviter de payer deux fois, l\'impot a la source suisse est deduit de l\'IRPEF italienne via le credit d\'impot (Art. 165 TUIR). Le credit ne peut pas depasser la part d\'IRPEF relative au revenu etranger.',
 },
 {
 icon: 'calculator',
 title: 'Calcul automatique dans le simulateur',
 body: 'Le simulateur Frontaliere Ticino applique automatiquement tous ces mecanismes : entrez votre salaire brut, etat civil, enfants, statut de frontalier et zone de residence pour obtenir votre net mensuel en quelques secondes.',
 },
 ],
 howTitle: 'Etapes cles pour calculer votre net',
 howSteps: [
 'Partez du salaire brut annuel en CHF indique dans votre contrat suisse.',
 'Deduisez les cotisations sociales : AVS 5,3%, AC 1,1%, LAA, IJM et LPP (sur le salaire coordonne, minimum legal).',
 'Lisez l\'impot a la source tessinois dans le bon bareme : R, S, T ou U pour les nouveaux frontaliers (deja a 80%), A, B, C ou H dans les autres cas.',
 'Convertissez le net suisse en EUR au taux de change moyen annuel.',
 'Calculez l\'IRPEF italienne sur le revenu etranger moins la franchise de 10 000 EUR.',
 'Deduisez le credit d\'impot pour les impots suisses deja payes.',
 'Le resultat est votre salaire net mensuel en euros.',
 ],
 exampleTitle: 'Exemple pratique : CHF 80 000 bruts, celibataire, sans enfants',
 exampleIntro: 'Voici une simulation indicative pour un nouveau frontalier celibataire residant a moins de 20 km de la frontiere :',
 exampleRows: [
 { label: 'Brut annuel', value: `CHF ${EXAMPLE.grossCHF.toLocaleString('fr-FR')}` },
 { label: 'Cotisations CH (AVS, AC, LPP...)', value: `~ CHF ${hundreds(EXAMPLE.socialCHF).toLocaleString('fr-FR')}` },
 { label: 'Impot a la source Tessin (bareme R0, deja a 80%)', value: `~ CHF ${hundreds(EXAMPLE.sourceTaxCHF).toLocaleString('fr-FR')}` },
 { label: 'Net CH annuel', value: `~ CHF ${hundreds(EXAMPLE.swissNetCHF).toLocaleString('fr-FR')}` },
 { label: `Conversion EUR (taux ${exampleRateComma}, ${exampleDate})`, value: `~ EUR ${hundreds(EXAMPLE.swissNetEUR).toLocaleString('fr-FR')}` },
 { label: 'IRPEF et additionnels sur revenu étranger (avec franchise)', value: `~ EUR ${hundreds(EXAMPLE.irpefEUR).toLocaleString('fr-FR')}` },
 { label: 'Credit d\'impot (impots CH)', value: `~ -EUR ${hundreds(EXAMPLE.creditEUR).toLocaleString('fr-FR')}` },
 { label: 'Net final annuel', value: `~ EUR ${hundreds(EXAMPLE.newNetAnnualEUR).toLocaleString('fr-FR')}` },
 ],
 exampleNote: 'Estimation du calculateur avec ces hypothèses : 30 ans, barème R0, 12 salaires, aucune prime maladie. Le simulateur calcule le net avec vos propres paramètres.',
 deepLinksTitle: 'Calculez votre net maintenant',
 deepLinksIntro: 'Passez de la theorie a la pratique : utilisez les outils gratuits pour simuler votre situation reelle.',
 openLabel: 'Ouvrir',
 faqTitle: 'Questions frequentes sur les nouveaux frontaliers',
 faq: [
 {
 question: 'Qui sont les"nouveaux frontaliers" ?',
 answer: 'Les frontaliers fiscaux qui ne beneficient pas du regime transitoire (activite de frontalier entre le 31 decembre 2018 et le 17 juillet 2023), residant dans une commune a moins de 20 km, travaillant au Tessin, aux Grisons ou en Valais et rentrant chaque jour. Contrairement aux anciens frontaliers, ils paient des impots en Suisse (impot a la source) et en Italie (IRPEF avec franchise). La seule date d\'embauche ne suffit pas.',
 },
 {
 question: 'La franchise de 10 000 EUR s\'applique-t-elle toujours ?',
 answer: 'Non. Selon l\'Agenzia delle Entrate (circulaire 25/E de 2023), le seuil de 10 000 EUR vaut pour les frontaliers en general : resider au-dela de 20 km ne l\'exclut pas a lui seul. Verifiez les conditions de travail continu et exclusif.',
 },
 {
 question: 'Dois-je faire une declaration de revenus en Italie ?',
 answer: 'Oui. Les nouveaux frontaliers doivent declarer leurs revenus suisses en Italie via le Modello 730 ou Modello Redditi PF, en indiquant le credit d\'impot dans le quadro CE.',
 },
 {
 question: 'Le simulateur est-il payant ?',
 answer: 'Non. Le simulateur est entierement gratuit et ne necessite aucune inscription. Entrez vos donnees et obtenez le calcul en quelques secondes.',
 },
 ],
 ctas: [
 {
 title: 'Simuler votre net 2026',
 body: 'Calculez votre salaire net sous le regime des nouveaux frontaliers en quelques clics.',
 route: { activeTab: 'calculator' },
 },
 {
 title: 'Credit d\'impot',
 body: 'Decouvrez le mecanisme anti-double imposition et calculez votre deduction.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-credit' },
 },
 {
 title: 'Declaration de revenus',
 body: 'Guide pas a pas pour remplir votre declaration italienne en tant que frontalier.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-return', taxReturnCountry: 'italia' },
 },
 ],
 },
};

export default function NewFrontierTaxSimHub() {
 const [locale] = useLocale();
 const c = COPY_BY_LOCALE[locale] || COPY_BY_LOCALE.it;

 return (
 <article className="max-w-4xl mx-auto px-4 py-6 space-y-6">
 {/* Badge + Title */}
 <header className="space-y-3">
 <span className="inline-block rounded-full bg-success-subtle text-success text-xs font-bold px-3 py-1 uppercase tracking-wide">
 {c.badge}
 </span>
 <ToolTitle className="text-3xl sm:text-4xl font-extrabold font-display text-heading leading-tight">{c.title}</ToolTitle>
 <p className="text-base sm:text-lg text-subtle leading-relaxed max-w-3xl">{c.intro}</p>
 <p className="text-xs text-muted italic">{c.disclaimer}</p>
 </header>

 {/* Regime explanation cards */}
 <section className="space-y-4" data-speakable>
 <h2 className="text-2xl font-bold font-display text-heading">{c.regimeTitle}</h2>
 <div className="grid gap-4 sm:grid-cols-2">
 {c.regimeCards.map((card) => {
 const Icon = ICON_MAP[card.icon];
 return (
 <div key={card.title} className="rounded-2xl border border-edge p-5 bg-surface">
 <div className="flex items-start gap-3">
 <div className="flex-shrink-0 w-9 h-9 rounded-lg bg-success-subtle flex items-center justify-center">
 <Icon className="w-5 h-5 text-success" />
 </div>
 <div>
 <h3 className="font-semibold text-heading text-sm">{card.title}</h3>
 <p className="mt-1 text-sm text-subtle leading-relaxed">{card.body}</p>
 </div>
 </div>
 </div>
 );
 })}
 </div>
 </section>

 {/* How to calculate steps */}
 <section className="space-y-4">
 <h2 className="text-2xl font-bold font-display text-heading">{c.howTitle}</h2>
 <ol className="space-y-3 pl-0 list-none">
 {c.howSteps.map((step, i) => (
 <li key={i} className="flex items-start gap-3">
 <span className="flex-shrink-0 w-7 h-7 rounded-full bg-success-subtle text-success text-xs font-bold flex items-center justify-center mt-0.5">
 {i + 1}
 </span>
 <span className="text-sm text-body leading-relaxed">{step}</span>
 </li>
 ))}
 </ol>
 </section>

 {/* Example table */}
 <section className="space-y-4">
 <h2 className="text-2xl font-bold font-display text-heading">{c.exampleTitle}</h2>
 <p className="text-sm text-subtle">{c.exampleIntro}</p>
 <div className="rounded-2xl border border-edge overflow-hidden">
 <table className="w-full text-sm">
 <tbody>
 {c.exampleRows.map((row, i) => (
 <tr key={i} className={i % 2 === 0 ? 'bg-surface-alt/50' : 'bg-surface'}>
 <td className="px-4 py-2.5 text-body font-medium">{row.label}</td>
 <td className="px-4 py-2.5 text-right text-heading font-semibold tabular-nums">{row.value}</td>
 </tr>
 ))}
 </tbody>
 </table>
 </div>
 <p className="text-xs text-muted italic">{c.exampleNote}</p>
 </section>

 {/* CTA deep links */}
 <section className="space-y-4">
 <h2 className="text-2xl font-bold font-display text-heading">{c.deepLinksTitle}</h2>
 <p className="text-sm text-subtle">{c.deepLinksIntro}</p>
 <div className="grid gap-3 sm:grid-cols-3">
 {c.ctas.map((cta) => (
 <a
 key={cta.title}
 href={buildPath(cta.route)}
 className="group rounded-2xl border border-edge p-5 bg-surface hover:border-success transition-colors no-underline"
 >
 <h3 className="font-semibold text-success text-sm flex items-center gap-1.5">
 {cta.title}
 <ArrowRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity" />
 </h3>
 <p className="mt-1 text-sm text-subtle leading-relaxed">{cta.body}</p>
 </a>
 ))}
 </div>
 </section>

 {/* FAQ */}
 <section className="space-y-4" data-speakable>
 <h2 className="text-2xl font-bold font-display text-heading flex items-center gap-2">
 <HelpCircle className="w-5 h-5 text-success" />
 {c.faqTitle}
 </h2>
 <div className="space-y-3">
 {c.faq.map((item) => (
 <details key={item.question} className="group rounded-2xl border border-edge bg-surface overflow-hidden">
 <summary className="cursor-pointer px-5 py-4 text-sm font-medium text-heading select-none list-none flex items-center justify-between">
 {item.question}
 <CheckCircle2 className="w-4 h-4 text-success opacity-0 group-open:opacity-100 transition-opacity flex-shrink-0 ml-2" />
 </summary>
 <div className="px-5 pb-4 text-sm text-subtle leading-relaxed faq-answer">{item.answer}</div>
 </details>
 ))}
 </div>
 </section>
 <Suspense fallback={null}><RelatedTools context="tax" /></Suspense>
 </article>
 );
}
