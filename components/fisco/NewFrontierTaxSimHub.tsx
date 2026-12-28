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
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import Tables2027Notice from './Tables2027Notice';
import { s2WithholdingComparison } from '@/services/fisco/tables2027Examples';
import { ToolTitle } from '@/components/shared/StaticPageFrame';

const EXAMPLE = buildReferenceNetScenario(undefined, undefined, defaultTicinoCalculatorTaxYear());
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
 badge: 'Accordo applicato dal 2024',
 title: 'Simulazione Tasse Nuovi Frontalieri',
 intro: 'Sei un nuovo frontaliere se lavori in Ticino, nei Grigioni o in Vallese, abiti in un comune italiano dell\'elenco, rientri di regola ogni giorno e non sei un vecchio frontaliere: cioè non lavoravi già da frontaliere tra il 31 dicembre 2018 e il 17 luglio 2023 abitando in un comune che il Cantone di lavoro riconosceva allora come di confine. Paghi le imposte sia in Svizzera sia in Italia: qui trovi come funzionano e come calcolare lo stipendio netto.',
 disclaimer: 'Le informazioni sono aggiornate all\'accordo fiscale Italia-Svizzera del 2020, applicato dal 2024, e alle tabelle Ticino ' + EXAMPLE.tariffYear + '. Per casi particolari si consiglia di consultare un professionista fiscale.',
 regimeTitle: 'Come funziona la tassazione dei nuovi frontalieri',
 regimeCards: [
 {
 icon: 'shield',
 title: 'Imposta alla fonte in Svizzera',
 body: 'Il datore di lavoro svizzero trattiene l\'imposta alla fonte direttamente dalla busta paga. Per i nuovi frontalieri in Ticino si legge la tariffa ufficiale ' + EXAMPLE.tariffYear + ' R, S, T o U, che include già il tetto dell\'80% dell\'aliquota ordinaria, in base a stato civile, figli e reddito lordo annuo.',
 },
 {
 icon: 'receipt',
 title: 'IRPEF in Italia con franchigia',
 body: 'L\'Italia tassa lo stipendio svizzero con l\'IRPEF ordinaria, ma non sui primi 10.000 euro. La franchigia vale anche per chi abita fuori dai comuni dell\'elenco, se rientra ogni giorno e paga le imposte anche in Italia.',
 },
 {
 icon: 'users',
 title: 'Credito d\'imposta anti-doppia imposizione',
 body: 'Per evitare di pagare due volte, l\'imposta alla fonte svizzera viene detratta dall\'IRPEF italiana tramite il credito d\'imposta (Art. 165 TUIR). Il credito si riduce in proporzione alla parte di reddito tassata in Italia (art. 165, comma 10, TUIR; circolare dell\'Agenzia delle Entrate 25/E del 2023) e non può superare la quota di IRPEF relativa al reddito estero.',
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
 'Leggi l\'imposta alla fonte ticinese nella tariffa corretta: R, S, T o U per i nuovi frontalieri (già all\'80%), A, B, C, H per i vecchi frontalieri; oltre 20 km W, X, Y, Z dal 2027.',
 'Converti lo stipendio in euro. Nella dichiarazione vale il cambio del giorno in cui lo hai ricevuto, o del giorno precedente più vicino. Solo se in quei giorni il cambio non è stato fissato si usa la media del mese.',
 'Calcola l\'IRPEF italiana sul reddito estero meno la franchigia di \u20AC10.000.',
 'Detrai il credito d\'imposta per le imposte svizzere già pagate.',
 'Il risultato finale è il tuo stipendio netto mensile in euro.',
 ],
 exampleTitle: 'Esempio pratico: CHF 80.000 lordi, single, senza figli',
 exampleIntro: 'Ecco una simulazione indicativa per un nuovo frontaliere single che abita in un comune dell\'elenco:',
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
 question: 'Chi sono i nuovi frontalieri?',
 answer: 'Chi lavora in Ticino, nei Grigioni o in Vallese, abita in un comune italiano dell\'elenco, rientra di regola ogni giorno e non è un vecchio frontaliere. È vecchio chi lavorava già da frontaliere tra il 31 dicembre 2018 e il 17 luglio 2023 abitando in un comune che il Cantone di lavoro riconosceva allora come di confine. I nuovi pagano in Svizzera l\'80% dell\'imposta alla fonte ordinaria e dichiarano lo stesso stipendio in Italia.',
 },
 {
 question: 'La franchigia di \u20AC10.000 si applica sempre?',
 answer: 'No. Vale dal 2024, senza una data di fine, per i frontalieri che rientrano ogni giorno e pagano le imposte anche in Italia, compresi quelli che abitano fuori dai comuni dell\'elenco. Chi rientra una volta alla settimana non può contarci. Chi è vecchio frontaliere non ne ha bisogno: è tassato solo in Svizzera. Fonte: Agenzia delle Entrate, circolare 25/E del 2023.',
 },
 {
 question: 'Devo fare la dichiarazione dei redditi in Italia?',
 answer: 'Sì, con il modello 730 o con il modello Redditi Persone fisiche. Nel 730 lo stipendio va nel quadro C con il codice 4 e il credito per l\'imposta svizzera nel quadro G, rigo G4. Nel modello Redditi il credito va nel quadro CE. Chi sceglie l\'imposta sostitutiva italiana pari al 25% di quella svizzera, possibile solo in alcuni comuni, compila invece nel 730 il rigo M38. In Ticino chi sceglie questa opzione paga il 100% dell\'imposta alla fonte, non l\'80%: su 100 franchi di imposta ordinaria, 100 in Ticino e 25 in Italia.',
 },
 {
 question: 'Quanto costa usare il simulatore?',
 answer: 'Nulla. Il simulatore è completamente gratuito e non richiede registrazione. Inserisci i tuoi dati e ottieni il calcolo in pochi secondi.',
 },
 ],
 ctas: [
 {
 title: `Simula il tuo netto ${EXAMPLE.tariffYear}`,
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
 badge: 'Agreement applied since 2024',
 title: 'Tax Simulation for New Cross-Border Workers',
 intro: 'You are a new cross-border worker if you work in Ticino, Graubünden or Valais, live in an Italian municipality on the list, as a rule return home every day and are not an old cross-border worker: that is, you did not already work as a cross-border worker between 31 December 2018 and 17 July 2023 while living in a municipality that the canton where you worked recognised as a border municipality at the time. You pay tax in both Switzerland and Italy: this page explains how it works and how to calculate your net salary.',
 disclaimer: 'Information is based on the 2020 Italy-Switzerland tax agreement, applied since 2024, and Ticino ' + EXAMPLE.tariffYear + ' tax tables. For complex cases, consult a tax professional.',
 regimeTitle: 'How new cross-border worker taxation works',
 regimeCards: [
 {
 icon: 'shield',
 title: 'Withholding tax in Switzerland',
 body: 'Your Swiss employer withholds tax at source from your payslip. In Ticino, new cross-border workers are read in the official ' + EXAMPLE.tariffYear + ' tariff R, S, T or U, which already includes the 80% cap on the ordinary rate, based on marital status, children, and gross annual income.',
 },
 {
 icon: 'receipt',
 title: 'IRPEF in Italy with franchise',
 body: 'Italy taxes your Swiss salary with ordinary Italian income tax (IRPEF), but not on the first 10,000 euros. The allowance also applies to people who live outside the listed municipalities, if they return home every day and also pay tax in Italy.',
 },
 {
 icon: 'users',
 title: 'Tax credit to avoid double taxation',
 body: 'To prevent paying twice, Swiss withholding tax is deducted from Italian IRPEF through the foreign tax credit (Art. 165 TUIR). The credit is reduced in proportion to the share of income taxed in Italy (Art. 165, paragraph 10, TUIR; Agenzia delle Entrate circular 25/E of 2023) and cannot exceed the IRPEF share attributable to foreign income.',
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
 'Read Ticino withholding tax in the right tariff: R, S, T or U for new cross-border workers (already at 80%), A, B, C, H for old cross-border workers; beyond 20 km W, X, Y, Z from 2027.',
 'Convert the salary into euros. In the tax return, use the exchange rate of the day you received it, or of the closest previous day. Only if no rate was set on those days do you use the monthly average.',
 'Calculate Italian IRPEF on foreign income minus the EUR 10,000 franchise.',
 'Deduct the tax credit for Swiss taxes already paid.',
 'The result is your monthly net salary in euros.',
 ],
 exampleTitle: 'Practical example: CHF 80,000 gross, single, no children',
 exampleIntro: 'Here is an indicative simulation for a new single cross-border worker living in a listed municipality:',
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
 question: 'Who are new cross-border workers?',
 answer: 'People who work in Ticino, Graubünden or Valais, live in an Italian municipality on the list, as a rule return home every day and are not old cross-border workers. Old means they already worked as cross-border workers between 31 December 2018 and 17 July 2023 while living in a municipality that the canton where they worked recognised as a border municipality at the time. New cross-border workers pay 80% of the ordinary tax at source in Switzerland and declare the same salary in Italy.',
 },
 {
 question: 'Does the EUR 10,000 franchise always apply?',
 answer: 'No. Since 2024, with no end date, it applies to cross-border workers who return home every day and are also taxed in Italy, including those who live outside the listed municipalities. If you return once a week, you cannot count on it. Old cross-border workers do not need it: they are taxed only in Switzerland. Source: Agenzia delle Entrate, circular 25/E of 2023.',
 },
 {
 question: 'Do I need to file a tax return in Italy?',
 answer: 'Yes, using form 730 or the Redditi Persone fisiche form. In form 730 the salary goes in section C with code 4 and the credit for the Swiss tax in section G, line G4. In the Redditi form the credit goes in section CE. Those who opt for the Italian substitute tax equal to 25% of the Swiss tax, possible only in certain municipalities, fill in line M38 of form 730 instead. In Ticino, anyone who chooses this option pays 100% of the tax at source, not 80%: for every CHF 100 of ordinary tax, 100 in Ticino and 25 in Italy.',
 },
 {
 question: 'How much does the simulator cost?',
 answer: 'Nothing. The simulator is completely free and requires no registration. Enter your data and get the calculation in seconds.',
 },
 ],
 ctas: [
 {
 title: `Simulate your ${EXAMPLE.tariffYear} net`,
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
 badge: 'Abkommen, angewendet seit 2024',
 title: 'Steuerberechnung für neue Grenzgänger',
 intro: 'Sie sind neuer Grenzgänger, wenn Sie im Tessin, in Graubünden oder im Wallis arbeiten, in einer italienischen Gemeinde der Liste wohnen, in der Regel täglich nach Hause zurückkehren und kein alter Grenzgänger sind, also nicht schon zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 als Grenzgänger arbeiteten und dabei in einer Gemeinde wohnten, die der Arbeitskanton damals als Grenzgemeinde anerkannte. Sie zahlen Steuern in der Schweiz und in Italien: Hier lesen Sie, wie das funktioniert und wie Sie Ihren Nettolohn berechnen.',
 disclaimer: 'Die Angaben basieren auf dem seit 2024 angewendeten Steuerabkommen Italien-Schweiz von 2020 und den Tessiner Tabellen ' + EXAMPLE.tariffYear + '. Bei besonderen Fällen empfehlen wir eine professionelle Steuerberatung.',
 regimeTitle: 'So funktioniert die Besteuerung neuer Grenzgänger',
 regimeCards: [
 {
 icon: 'shield',
 title: 'Quellensteuer in der Schweiz',
 body: 'Ihr Schweizer Arbeitgeber zieht die Quellensteuer direkt vom Lohn ab. Im Tessin gilt für neue Grenzgänger der offizielle Tarif ' + EXAMPLE.tariffYear + ' R, S, T oder U, der die 80%-Grenze des ordentlichen Satzes bereits enthält, nach Zivilstand, Kindern und Bruttojahreseinkommen.',
 },
 {
 icon: 'receipt',
 title: 'IRPEF in Italien mit Franchise',
 body: 'Italien besteuert Ihren Schweizer Lohn mit der ordentlichen IRPEF, aber nicht auf den ersten 10\'000 Euro. Der Freibetrag gilt auch, wenn Sie ausserhalb der Gemeinden der Liste wohnen, sofern Sie täglich zurückkehren und auch in Italien Steuern zahlen.',
 },
 {
 icon: 'users',
 title: 'Steuergutschrift gegen Doppelbesteuerung',
 body: 'Um doppelte Zahlung zu vermeiden, wird die Schweizer Quellensteuer von der italienischen IRPEF über die Steuergutschrift (Art. 165 TUIR) abgezogen. Die Gutschrift wird im Verhältnis zum in Italien besteuerten Einkommensteil gekürzt (Art. 165 Abs. 10 TUIR; Rundschreiben 25/E von 2023 der Agenzia delle Entrate) und darf den IRPEF-Anteil des ausländischen Einkommens nicht übersteigen.',
 },
 {
 icon: 'calculator',
 title: 'Automatische Berechnung im Simulator',
 body: 'Der Frontaliere Ticino-Simulator wendet alle diese Mechanismen automatisch an: Geben Sie Ihr Bruttogehalt, Zivilstand, Kinder, Grenzgängerstatus und Wohnzone ein, um Ihr monatliches Netto in Sekunden zu erhalten.',
 },
 ],
 howTitle: 'Wichtige Schritte zur Berechnung Ihres Nettogehalts',
 howSteps: [
 'Ausgangspunkt ist das Bruttojahresgehalt in CHF laut Schweizer Vertrag.',
 'Sozialabzüge abziehen: AHV 5,3%, ALV 1,1%, UVG, KTG und BVG (auf dem koordinierten Lohn, gesetzliches Minimum).',
 'Tessiner Quellensteuer im richtigen Tarif ablesen: R, S, T oder U für neue Grenzgänger (bereits zu 80%), A, B, C, H für alte Grenzgänger; über 20 km ab 2027 W, X, Y, Z.',
 'Lohn in Euro umrechnen. In der Steuererklärung gilt der Kurs des Tages, an dem Sie ihn erhalten haben, oder des nächstliegenden Vortages. Nur wenn an diesen Tagen kein Kurs festgelegt wurde, gilt der Monatsdurchschnitt.',
 'Italienische IRPEF auf das ausländische Einkommen abzüglich der EUR 10.000 Franchise berechnen.',
 'Steuergutschrift für bereits gezahlte Schweizer Steuern abziehen.',
 'Das Ergebnis ist Ihr monatliches Nettogehalt in Euro.',
 ],
 exampleTitle: 'Praxisbeispiel: CHF 80.000 brutto, ledig, ohne Kinder',
 exampleIntro: 'Hier eine indikative Simulation für einen neuen ledigen Grenzgänger mit Wohnsitz in einer Gemeinde der Liste:',
 exampleRows: [
 { label: 'Jahresbrutto', value: `CHF ${EXAMPLE.grossCHF.toLocaleString('de-DE')}` },
 { label: 'CH-Beiträge (AHV, ALV, BVG...)', value: `~ CHF ${hundreds(EXAMPLE.socialCHF).toLocaleString('de-DE')}` },
 { label: 'Quellensteuer Tessin (Tarif R0, bereits zu 80%)', value: `~ CHF ${hundreds(EXAMPLE.sourceTaxCHF).toLocaleString('de-DE')}` },
 { label: 'CH-Netto jährlich', value: `~ CHF ${hundreds(EXAMPLE.swissNetCHF).toLocaleString('de-DE')}` },
 { label: `EUR-Umrechnung (Kurs ${exampleRateComma}, ${exampleDate})`, value: `~ EUR ${hundreds(EXAMPLE.swissNetEUR).toLocaleString('de-DE')}` },
 { label: 'IRPEF und Zuschläge auf ausländisches Einkommen (mit Freibetrag)', value: `~ EUR ${hundreds(EXAMPLE.irpefEUR).toLocaleString('de-DE')}` },
 { label: 'Steuergutschrift (CH-Steuern)', value: `~ -EUR ${hundreds(EXAMPLE.creditEUR).toLocaleString('de-DE')}` },
 { label: 'Endgültiges Jahresnetto', value: `~ EUR ${hundreds(EXAMPLE.newNetAnnualEUR).toLocaleString('de-DE')}` },
 ],
 exampleNote: 'Schätzung des Rechners mit diesen Annahmen: 30 Jahre, Tarif R0, 12 Monatslöhne, keine Krankenkassenprämie. Der Simulator berechnet das Netto mit Ihren eigenen Angaben.',
 deepLinksTitle: 'Berechnen Sie jetzt Ihr Netto',
 deepLinksIntro: 'Von der Theorie zur Praxis: Nutzen Sie die kostenlosen Tools, um Ihre reale Situation zu simulieren.',
 openLabel: 'Öffnen',
 faqTitle: 'Häufige Fragen zu neuen Grenzgängern',
 faq: [
 {
 question: 'Wer sind neue Grenzgänger?',
 answer: 'Wer im Tessin, in Graubünden oder im Wallis arbeitet, in einer italienischen Gemeinde der Liste wohnt, in der Regel täglich nach Hause zurückkehrt und kein alter Grenzgänger ist. Alt ist, wer schon zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 als Grenzgänger arbeitete und dabei in einer Gemeinde wohnte, die der Arbeitskanton damals als Grenzgemeinde anerkannte. Neue Grenzgänger zahlen in der Schweiz 80 % der ordentlichen Quellensteuer und deklarieren denselben Lohn in Italien.',
 },
 {
 question: 'Gilt der Freibetrag von EUR 10.000 immer?',
 answer: 'Nein. Er gilt seit 2024 ohne Enddatum für Grenzgänger, die täglich nach Hause zurückkehren und auch in Italien Steuern zahlen, auch wenn sie ausserhalb der Gemeinden der Liste wohnen. Wer nur einmal pro Woche zurückkehrt, kann nicht damit rechnen. Alte Grenzgänger brauchen ihn nicht: Sie werden nur in der Schweiz besteuert. Quelle: Agenzia delle Entrate, Rundschreiben 25/E von 2023.',
 },
 {
 question: 'Muss ich in Italien eine Steuererklärung abgeben?',
 answer: 'Ja, mit dem Formular 730 oder dem Formular Redditi Persone fisiche. Im Formular 730 kommt der Lohn in den Abschnitt C mit Code 4 und die Anrechnung der Schweizer Steuer in den Abschnitt G, Zeile G4. Im Formular Redditi kommt die Anrechnung in den Abschnitt CE. Wer die italienische Ersatzsteuer in Höhe von 25 % der Schweizer Steuer wählt, was nur in bestimmten Gemeinden möglich ist, füllt im Formular 730 stattdessen die Zeile M38 aus. Wer diese Option wählt, zahlt im Tessin 100 % der Quellensteuer und nicht 80 %: Auf 100 Franken ordentliche Steuer kommen 100 im Tessin und 25 in Italien.',
 },
 {
 question: 'Kostet der Simulator etwas?',
 answer: 'Nein. Der Simulator ist völlig kostenlos und erfordert keine Registrierung. Geben Sie Ihre Daten ein und erhalten Sie die Berechnung in Sekunden.',
 },
 ],
 ctas: [
 {
 title: `Netto ${EXAMPLE.tariffYear} simulieren`,
 body: 'Berechnen Sie Ihr Nettogehalt unter dem neuen Grenzgänger-Regime mit wenigen Klicks.',
 route: { activeTab: 'calculator' },
 },
 {
 title: 'Steuergutschrift',
 body: 'Erfahren Sie mehr über den Doppelbesteuerungsschutz und berechnen Sie Ihren Abzug.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-credit' },
 },
 {
 title: 'Steuererklärung',
 body: 'Schritt-für-Schritt-Anleitung für die italienische Steuererklärung als Grenzgänger.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-return', taxReturnCountry: 'italia' },
 },
 ],
 },
 fr: {
 badge: 'Accord appliqué depuis 2024',
 title: 'Simulation fiscale pour nouveaux frontaliers',
 intro: 'Vous êtes un nouveau frontalier si vous travaillez au Tessin, dans les Grisons ou en Valais, habitez dans une commune italienne de la liste, rentrez en principe chaque jour et n\'êtes pas un ancien frontalier : c\'est-à-dire que vous ne travailliez pas déjà comme frontalier entre le 31 décembre 2018 et le 17 juillet 2023 en habitant dans une commune que le canton de travail reconnaissait alors comme frontalière. Vous payez des impôts en Suisse et en Italie : cette page explique comment cela fonctionne et comment calculer votre salaire net.',
 disclaimer: 'Les informations sont basées sur l\'accord fiscal Italie-Suisse de 2020, appliqué depuis 2024, et les barèmes du Tessin ' + EXAMPLE.tariffYear + '. Pour les cas complexes, consultez un professionnel fiscal.',
 regimeTitle: 'Comment fonctionne la taxation des nouveaux frontaliers',
 regimeCards: [
 {
 icon: 'shield',
 title: 'Impôt à la source en Suisse',
 body: 'Votre employeur suisse prélève l\'impôt à la source directement sur votre salaire. Au Tessin, les nouveaux frontaliers relèvent du barème officiel ' + EXAMPLE.tariffYear + ' R, S, T ou U, qui inclut déjà le plafond de 80% du taux ordinaire, selon l\'état civil, les enfants et le revenu brut annuel.',
 },
 {
 icon: 'receipt',
 title: 'IRPEF en Italie avec franchise',
 body: 'L\'Italie impose votre salaire suisse avec l\'IRPEF ordinaire, mais pas sur les 10 000 premiers euros. L\'abattement vaut aussi si vous habitez hors des communes de la liste, à condition de rentrer chaque jour et de payer aussi des impôts en Italie.',
 },
 {
 icon: 'users',
 title: 'Crédit d\'impôt anti-double imposition',
 body: 'Pour éviter de payer deux fois, l\'impôt à la source suisse est déduit de l\'IRPEF italienne via le crédit d\'impôt (Art. 165 TUIR). Le crédit est réduit en proportion de la part du revenu imposée en Italie (art. 165, alinéa 10, TUIR ; circulaire 25/E de 2023 de l\'Agenzia delle Entrate) et ne peut pas dépasser la part d\'IRPEF relative au revenu étranger.',
 },
 {
 icon: 'calculator',
 title: 'Calcul automatique dans le simulateur',
 body: 'Le simulateur Frontaliere Ticino applique automatiquement tous ces mécanismes : entrez votre salaire brut, état civil, enfants, statut de frontalier et zone de résidence pour obtenir votre net mensuel en quelques secondes.',
 },
 ],
 howTitle: 'Étapes clés pour calculer votre net',
 howSteps: [
 'Partez du salaire brut annuel en CHF indiqué dans votre contrat suisse.',
 'Déduisez les cotisations sociales : AVS 5,3%, AC 1,1%, LAA, IJM et LPP (sur le salaire coordonné, minimum légal).',
 'Lisez l\'impôt à la source tessinois dans le bon barème : R, S, T ou U pour les nouveaux frontaliers (déjà à 80%), A, B, C, H pour les anciens frontaliers ; au-delà de 20 km W, X, Y, Z dès 2027.',
 'Convertissez le salaire en euros. Dans la déclaration, on utilise le cours du jour où vous l\'avez reçu, ou du jour précédent le plus proche. La moyenne du mois ne sert que si aucun cours n\'a été fixé ces jours-là.',
 'Calculez l\'IRPEF italienne sur le revenu étranger moins la franchise de 10 000 EUR.',
 'Déduisez le crédit d\'impôt pour les impôts suisses déjà payés.',
 'Le résultat est votre salaire net mensuel en euros.',
 ],
 exampleTitle: 'Exemple pratique : CHF 80 000 bruts, célibataire, sans enfants',
 exampleIntro: 'Voici une simulation indicative pour un nouveau frontalier célibataire qui habite dans une commune de la liste :',
 exampleRows: [
 { label: 'Brut annuel', value: `CHF ${EXAMPLE.grossCHF.toLocaleString('fr-FR')}` },
 { label: 'Cotisations CH (AVS, AC, LPP...)', value: `~ CHF ${hundreds(EXAMPLE.socialCHF).toLocaleString('fr-FR')}` },
 { label: 'Impôt à la source Tessin (barème R0, déjà à 80%)', value: `~ CHF ${hundreds(EXAMPLE.sourceTaxCHF).toLocaleString('fr-FR')}` },
 { label: 'Net CH annuel', value: `~ CHF ${hundreds(EXAMPLE.swissNetCHF).toLocaleString('fr-FR')}` },
 { label: `Conversion EUR (taux ${exampleRateComma}, ${exampleDate})`, value: `~ EUR ${hundreds(EXAMPLE.swissNetEUR).toLocaleString('fr-FR')}` },
 { label: 'IRPEF et additionnels sur revenu étranger (avec franchise)', value: `~ EUR ${hundreds(EXAMPLE.irpefEUR).toLocaleString('fr-FR')}` },
 { label: 'Crédit d\'impôt (impôts CH)', value: `~ -EUR ${hundreds(EXAMPLE.creditEUR).toLocaleString('fr-FR')}` },
 { label: 'Net final annuel', value: `~ EUR ${hundreds(EXAMPLE.newNetAnnualEUR).toLocaleString('fr-FR')}` },
 ],
 exampleNote: 'Estimation du calculateur avec ces hypothèses : 30 ans, barème R0, 12 salaires, aucune prime maladie. Le simulateur calcule le net avec vos propres paramètres.',
 deepLinksTitle: 'Calculez votre net maintenant',
 deepLinksIntro: 'Passez de la théorie à la pratique : utilisez les outils gratuits pour simuler votre situation réelle.',
 openLabel: 'Ouvrir',
 faqTitle: 'Questions fréquentes sur les nouveaux frontaliers',
 faq: [
 {
 question: 'Qui sont les nouveaux frontaliers ?',
 answer: 'Ceux qui travaillent au Tessin, dans les Grisons ou en Valais, habitent dans une commune italienne de la liste, rentrent en principe chaque jour et ne sont pas d\'anciens frontaliers. Est ancien celui qui travaillait déjà comme frontalier entre le 31 décembre 2018 et le 17 juillet 2023 en habitant dans une commune que le canton de travail reconnaissait alors comme frontalière. Les nouveaux paient en Suisse 80 % de l\'impôt à la source ordinaire et déclarent le même salaire en Italie.',
 },
 {
 question: 'La franchise de 10 000 EUR s\'applique-t-elle toujours ?',
 answer: 'Non. Depuis 2024 et sans date de fin, elle vaut pour les frontaliers qui rentrent chaque jour et paient aussi l\'impôt en Italie, y compris ceux qui habitent hors des communes de la liste. Qui rentre une fois par semaine ne peut pas compter dessus. Les anciens frontaliers n\'en ont pas besoin : ils sont imposés uniquement en Suisse. Source : Agenzia delle Entrate, circulaire 25/E de 2023.',
 },
 {
 question: 'Dois-je faire une déclaration de revenus en Italie ?',
 answer: 'Oui, avec le formulaire 730 ou le formulaire Redditi Persone fisiche. Dans le 730, le salaire va dans le cadre C avec le code 4 et le crédit pour l\'impôt suisse dans le cadre G, ligne G4. Dans le formulaire Redditi, le crédit va dans le cadre CE. Ceux qui optent pour l\'impôt substitutif italien égal à 25 % de l\'impôt suisse, possible seulement dans certaines communes, remplissent plutôt la ligne M38 du 730. Au Tessin, qui choisit cette option paie 100 % de l\'impôt à la source, et non 80 % : pour 100 francs d\'impôt ordinaire, 100 au Tessin et 25 en Italie.',
 },
 {
 question: 'Le simulateur est-il payant ?',
 answer: 'Non. Le simulateur est entièrement gratuit et ne nécessite aucune inscription. Entrez vos données et obtenez le calcul en quelques secondes.',
 },
 ],
 ctas: [
 {
 title: `Simuler votre net ${EXAMPLE.tariffYear}`,
 body: 'Calculez votre salaire net sous le régime des nouveaux frontaliers en quelques clics.',
 route: { activeTab: 'calculator' },
 },
 {
 title: 'Crédit d\'impôt',
 body: 'Découvrez le mécanisme anti-double imposition et calculez votre déduction.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-credit' },
 },
 {
 title: 'Déclaration de revenus',
 body: 'Guide pas à pas pour remplir votre déclaration italienne en tant que frontalier.',
 route: { activeTab: 'fisco', fiscoSubTab: 'tax-return', taxReturnCountry: 'italia' },
 },
 ],
 },
};

export default function NewFrontierTaxSimHub() {
 const [locale] = useLocale();
 const c = COPY_BY_LOCALE[locale] || COPY_BY_LOCALE.it;
 const s2 = s2WithholdingComparison(locale);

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
 <Tables2027Notice />
 </header>

 <section className="space-y-3">
 <h2 className="text-2xl font-bold font-display text-heading">{s2.title}</h2>
 <p className="text-sm text-body">{s2.profile}</p>
 <div className="overflow-x-auto">
 <table className="w-full text-sm">
 <thead><tr><th scope="col" className="p-2 text-left">{s2.gross}</th><th scope="col" className="p-2">2026</th><th scope="col" className="p-2">2027</th></tr></thead>
 <tbody>{s2.rows.map(row => (
 <tr key={row.monthly} className="border-t border-edge">
 <th scope="row" className="p-2 text-left">{row.gross}</th>
 <td className="p-2 text-center">{row.rate2026}</td>
 <td className="p-2 text-center">{row.rate2027}</td>
 </tr>
 ))}</tbody>
 </table>
 </div>
 <a href={s2.source.url} className="font-semibold text-link underline">{s2.source.label}</a>
 </section>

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
