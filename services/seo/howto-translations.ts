// HowTo translations for structured data (HowTo schema)
// Maps Italian HowTo "name" → { en, de, fr } translations of name, description, and steps
// Used by seoService.ts and staticPagesPlugin.ts to serve locale-appropriate HowTo structured data

export interface HowToStepTranslation {
 name: string;
 text: string;
}

export interface HowToTranslation {
 name: string;
 description: string;
 steps: HowToStepTranslation[];
}

export type HowToLocaleMap = Record<string, { en: HowToTranslation; de: HowToTranslation; fr: HowToTranslation }>;

/**
 * Lookup map: Italian HowTo "name" (trimmed) -> translations in EN/DE/FR.
 * Key = exact Italian "name" field from HowTo entries in seo-pages.ts.
 */
export const HOWTO_TRANSLATIONS: HowToLocaleMap = {
 // ── HowTo 1: Calculator – net salary calculation ──
 "Come calcolare lo stipendio netto da frontaliere Svizzera-Italia": {
 en: {
 name: "How to calculate your net salary as a cross-border worker (Switzerland-Italy)",
 description: "Step-by-step guide to calculating your net salary as a cross-border worker using the free tax simulator from Frontaliere Ticino.",
 steps: [
 { name: "Enter your annual gross salary", text: "Enter your annual gross salary in CHF in the designated field." },
 { name: "Select marital status and children", text: "Choose your marital status (single, married, single parent) and number of children. They decide the tax table: A, B, C or H for old cross-border workers, R, S, T or U for new ones." },
 { name: "Choose old or new cross-border worker status", text: "Enter your tax status: you count as an old cross-border worker if you worked in Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023, lived in a listed Italian municipality and, as a rule, returned home every day. The date of your latest contract is not enough." },
 { name: "Analyze the results", text: "View the breakdown of withholding tax, social contributions (AVS, AC, LAA, LPP), any Italian IRPEF, and your monthly net salary in CHF and EUR." }
 ]
 },
 de: {
 name: "So berechnen Sie Ihr Nettogehalt als Grenzgänger (Schweiz-Italien)",
 description: "Schritt-für-Schritt-Anleitung zur Berechnung Ihres Nettogehalts als Grenzgänger mit dem kostenlosen Steuersimulator von Frontaliere Ticino.",
 steps: [
 { name: "Geben Sie Ihr Jahresbruttgehalt ein", text: "Geben Sie Ihr Jahresbruttogehalt in CHF in das vorgesehene Feld ein." },
 { name: "Zivilstand und Kinder wählen", text: "Wählen Sie Ihren Zivilstand (ledig, verheiratet, alleinerziehend) und die Anzahl der Kinder. Davon hängt der Tarif ab: A, B, C oder H für alte Grenzgänger, R, S, T oder U für neue." },
 { name: "Alten oder neuen Grenzgängerstatus wählen", text: "Geben Sie Ihren Steuerstatus an: Alter Grenzgänger ist, wer zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 im Tessin, in Graubünden oder im Wallis gearbeitet, in einer italienischen Gemeinde der Liste gewohnt hat und in der Regel täglich zurückgekehrt ist. Das Datum des letzten Vertrags genügt nicht." },
 { name: "Ergebnisse analysieren", text: "Sehen Sie die Aufschlüsselung von Quellensteuer, Sozialabgaben (AHV, ALV, UVG, BVG), eventueller italienischer IRPEF und Ihrem monatlichen Nettogehalt in CHF und EUR." }
 ]
 },
 fr: {
 name: "Comment calculer votre salaire net en tant que frontalier (Suisse-Italie)",
 description: "Guide étape par étape pour calculer votre salaire net en tant que frontalier avec le simulateur fiscal gratuit de Frontaliere Ticino.",
 steps: [
 { name: "Saisissez votre salaire brut annuel", text: "Saisissez votre salaire brut annuel en CHF dans le champ prévu." },
 { name: "Sélectionnez la situation familiale et les enfants", text: "Choisissez votre situation familiale (célibataire, marié, parent seul) et le nombre d'enfants. Ils déterminent le barème : A, B, C ou H pour les anciens frontaliers, R, S, T ou U pour les nouveaux." },
 { name: "Choisissez ancien ou nouveau frontalier", text: "Indiquez votre statut fiscal : est ancien frontalier celui qui a travaillé au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, en habitant dans une commune italienne de la liste et en rentrant en principe chaque jour. La date du dernier contrat ne suffit pas." },
 { name: "Analysez les résultats", text: "Consultez le détail de l'impôt à la source, des cotisations sociales (AVS, AC, LAA, LPP), de l'éventuel IRPEF italien et de votre salaire net mensuel en CHF et EUR." }
 ]
 }
 },

 // ── HowTo 2: Transfer car from Italy to Switzerland ──
 "Come trasferire l'auto dall'Italia alla Svizzera": {
 en: {
 name: "How to transfer your car from Italy to Switzerland",
 description: "Step-by-step guide to importing and registering an Italian vehicle in Switzerland",
 steps: [
 { name: "Swiss insurance", text: "Take out liability insurance with a Swiss insurance company" },
 { name: "Customs clearance", text: "Declare the vehicle at Swiss customs; for household effects use form 18.44" },
 { name: "MFK inspection", text: "Pass the Swiss technical inspection at the Traffic Office (Sezione della Circolazione)" },
 { name: "Registration", text: "Apply for Swiss cantonal license plates" },
 { name: "License conversion", text: "Convert your Italian driving license to a Swiss one within 12 months" }
 ]
 },
 de: {
 name: "So überführen Sie Ihr Auto von Italien in die Schweiz",
 description: "Schritt-für-Schritt-Anleitung zur Einfuhr und Zulassung eines italienischen Fahrzeugs in der Schweiz",
 steps: [
 { name: "Schweizer Versicherung", text: "Schliessen Sie eine Haftpflichtversicherung bei einer Schweizer Versicherungsgesellschaft ab" },
 { name: "Verzollung", text: "Deklarieren Sie das Fahrzeug beim Schweizer Zoll; als Übersiedlungsgut mit dem Formular 18.44" },
 { name: "MFK-Prüfung", text: "Bestehen Sie die technische Prüfung beim Strassenverkehrsamt (Sezione della Circolazione)" },
 { name: "Zulassung", text: "Beantragen Sie die kantonalen Schweizer Kontrollschilder" },
 { name: "Führerschein-Umtausch", text: "Tauschen Sie Ihren italienischen Führerschein innerhalb von 12 Monaten in einen Schweizer um" }
 ]
 },
 fr: {
 name: "Comment transférer votre voiture d'Italie en Suisse",
 description: "Guide étape par étape pour importer et immatriculer un véhicule italien en Suisse",
 steps: [
 { name: "Assurance suisse", text: "Souscrire une assurance RC auprès d'une compagnie suisse" },
 { name: "Dédouanement", text: "Déclarer le véhicule à la douane suisse; comme effet de déménagement avec le formulaire 18.44" },
 { name: "Contrôle MFK", text: "Réussir le contrôle technique suisse auprès de l'Office de la circulation" },
 { name: "Immatriculation", text: "Demander les plaques d'immatriculation cantonales suisses" },
 { name: "Conversion du permis", text: "Convertir votre permis de conduire italien en permis suisse dans les 12 mois" }
 ]
 }
 },

 // ── HowTo 3: First day as a cross-border worker ──
 "Primo Giorno da Frontaliere: Guida Completa": {
 en: {
 name: "First Day as a Cross-Border Worker: Complete Guide",
 description: "Complete checklist for your first day as a cross-border worker: G permit, AIRE registration, bank, insurance, transport",
 steps: [
 { name: "Apply for the G Permit", text: "Apply for a G work permit from Canton Ticino. You need an employment contract and valid ID; in Ticino the copy must be certified by the Gendarmeria. Border zones no longer apply to EU/EFTA citizens." },
 { name: "Register with AIRE", text: "If you are moving to Switzerland, register with AIRE (Registry of Italians Residing Abroad) at the competent Italian consulate within 90 days." },
 { name: "Open a Swiss Bank Account", text: "Open a current account in Switzerland (for example with PostFinance, Raiffeisen or UBS) to receive your salary in CHF." },
 { name: "Choose Health Insurance", text: "You have three months from the start of your job to ask the canton where you work for an exemption from LAMal and stay in the Italian health service. If you choose LAMal, compare the premiums for people who live in Italy." },
 { name: "Organize Daily Transport", text: "Plan your commute: car, TILO train, bus, or a combination. Check border crossing wait times and calculate commuting costs." },
 { name: "Understand the Tax Regime", text: "Everyone pays tax at source in Switzerland. New cross-border workers also declare the salary in Italy, with a €10,000 allowance and a credit for the Swiss tax. Old cross-border workers are taxed only in Switzerland." }
 ]
 },
 de: {
 name: "Erster Tag als Grenzgänger: Vollständiger Leitfaden",
 description: "Vollständige Checkliste für den ersten Tag als Grenzgänger: G-Bewilligung, AIRE-Anmeldung, Bank, Versicherung, Transport",
 steps: [
 { name: "G-Bewilligung beantragen", text: "Beantragen Sie die G-Arbeitsbewilligung beim Kanton Tessin. Sie benötigen einen Arbeitsvertrag und einen gültigen Ausweis; im Tessin muss die Kopie von der Gendarmerie beglaubigt werden. Für EU/EFTA-Bürger gelten keine Grenzzonen mehr." },
 { name: "Bei AIRE anmelden", text: "Wenn Sie in die Schweiz ziehen, melden Sie sich innerhalb von 90 Tagen beim zuständigen italienischen Konsulat bei AIRE (Register der im Ausland lebenden Italiener) an." },
 { name: "Schweizer Bankkonto eröffnen", text: "Eröffnen Sie ein Konto in der Schweiz (zum Beispiel bei PostFinance, Raiffeisen oder UBS), um Ihren Lohn in CHF zu erhalten." },
 { name: "Krankenversicherung wählen", text: "Sie haben drei Monate ab Stellenantritt, um beim Arbeitskanton die Befreiung von der KVG-Versicherungspflicht zu beantragen und im italienischen Gesundheitsdienst zu bleiben. Wählen Sie die Versicherung nach KVG, vergleichen Sie die Prämien für Personen mit Wohnsitz in Italien." },
 { name: "Täglichen Transport organisieren", text: "Planen Sie Ihren Arbeitsweg: Auto, TILO-Zug, Bus oder eine Kombination. Prüfen Sie die Wartezeiten an den Grenzübergängen und berechnen Sie die Pendelkosten." },
 { name: "Steuerregime verstehen", text: "Alle zahlen in der Schweiz Quellensteuer. Neue Grenzgänger deklarieren den Lohn auch in Italien, mit einem Freibetrag von 10'000 Euro und Anrechnung der Schweizer Steuer. Alte Grenzgänger werden nur in der Schweiz besteuert." }
 ]
 },
 fr: {
 name: "Premier jour en tant que frontalier : guide complet",
 description: "Checklist complète pour le premier jour en tant que frontalier : permis G, inscription AIRE, banque, assurance, transports",
 steps: [
 { name: "Demander le permis G", text: "Demandez le permis de travail G auprès du Canton du Tessin. Vous avez besoin d'un contrat de travail et d'une pièce d'identité valide ; au Tessin, la copie doit être certifiée par la Gendarmerie. Les zones frontalières ne s'appliquent plus aux citoyens UE/AELE." },
 { name: "S'inscrire à l'AIRE", text: "Si vous vous installez en Suisse, inscrivez-vous à l'AIRE (Registre des Italiens résidant à l'étranger) auprès du consulat italien compétent dans les 90 jours." },
 { name: "Ouvrir un compte bancaire suisse", text: "Ouvrez un compte courant en Suisse (par exemple chez PostFinance, Raiffeisen ou UBS) pour recevoir votre salaire en CHF." },
 { name: "Choisir l'assurance maladie", text: "Vous avez trois mois dès le début de votre emploi pour demander au canton où vous travaillez l'exemption de la LAMal et rester dans le service de santé italien. Si vous choisissez la LAMal, comparez les primes pour les personnes domiciliées en Italie." },
 { name: "Organiser le transport quotidien", text: "Planifiez votre trajet domicile-travail : voiture, train TILO, bus ou combinaison. Vérifiez les temps d'attente aux postes-frontières et calculez les coûts de pendulaire." },
 { name: "Comprendre le régime fiscal", text: "Tout le monde paie l'impôt à la source en Suisse. Les nouveaux frontaliers déclarent aussi le salaire en Italie, avec un abattement de 10 000 euros et un crédit pour l'impôt suisse. Les anciens frontaliers sont imposés uniquement en Suisse." }
 ]
 }
 },

 // ── HowTo 4: Filing tax returns as a cross-border worker ──
 "Compilare la Dichiarazione dei Redditi da Frontaliere": {
 en: {
 name: "Filing Tax Returns as a Cross-Border Worker",
 description: "Step-by-step guide to tax returns for cross-border workers between Switzerland and Italy: documents, deductions, deadlines and FAQ.",
 steps: [
 { name: "Overview and tax regime", text: "Check your status under the 2020 Italy-Switzerland Agreement and the transitional rules of Article 9. Your hiring date alone is not enough. For the Italian €10,000 allowance, check the conditions in Article 4 of Law 83/2023." },
 { name: "Gather documents", text: "Gather the documents you need: Swiss salary certificate (Lohnausweis), pension fund certificate, pillar 3a certificate, receipts for medical expenses, transport pass, health insurance certificate and Certificazione Unica." },
 { name: "Calculate deductions", text: "Keep the Italian return and the Swiss procedure apart. Check which deductions apply to your status and which documents you need. Cross-border workers under the Agreement cannot use subsequent ordinary assessment to deduct pillar 3a." },
 { name: "2026 tax deadlines", text: "Deadlines in 2026: Certificazione Unica by 16 March, pre-filled return online from 30 April, form 730 by 30 September, form Redditi Persone fisiche by 2 November, second IRPEF advance by 30 November." },
 { name: "Complete and submit", text: "In form 730, enter the salary in section C with code 4 and the credit for Swiss tax in line G4. In form Redditi Persone fisiche, use sections RC and CE. If the average balance of your Swiss accounts with the same intermediary exceeds €5,000, also fill in section RW (section W in form 730) for IVAFE." }
 ]
 },
 de: {
 name: "Steuererklärung als Grenzgänger ausfüllen",
 description: "Schritt-für-Schritt-Anleitung zur Steuererklärung für Grenzgänger zwischen der Schweiz und Italien: Unterlagen, Abzüge, Fristen und FAQ.",
 steps: [
 { name: "Überblick und Steuerstatus", text: "Prüfen Sie Ihren Status nach dem Abkommen Italien-Schweiz von 2020 und den Übergangsregeln von Artikel 9. Das Einstellungsdatum allein genügt nicht. Für den italienischen Freibetrag von 10'000 Euro gelten die Voraussetzungen von Artikel 4 des Gesetzes 83/2023." },
 { name: "Unterlagen sammeln", text: "Sammeln Sie die nötigen Unterlagen: Lohnausweis, Pensionskassenausweis, Bescheinigung der Säule 3a, Belege für Arztkosten, Abonnement für den Arbeitsweg, Krankenversicherungsnachweis und Certificazione Unica." },
 { name: "Abzüge berechnen", text: "Trennen Sie die italienische Erklärung vom Schweizer Verfahren. Prüfen Sie, welche Abzüge für Ihren Status gelten und welche Belege nötig sind. Grenzgänger im Sinne des Abkommens können keine nachträgliche ordentliche Veranlagung beantragen, um die Säule 3a abzuziehen." },
 { name: "Steuerfristen 2026", text: "Fristen 2026: Certificazione Unica bis 16. März, vorausgefüllte Erklärung online ab 30. April, Formular 730 bis 30. September, Formular Redditi Persone fisiche bis 2. November, zweite IRPEF-Vorauszahlung bis 30. November." },
 { name: "Ausfüllen und einreichen", text: "Im Formular 730 tragen Sie den Lohn in Abschnitt C mit Code 4 und die Anrechnung der Schweizer Steuer in Zeile G4 ein. Im Formular Redditi Persone fisiche nutzen Sie die Abschnitte RC und CE. Übersteigt das durchschnittliche Guthaben Ihrer Schweizer Konten beim selben Finanzintermediär 5000 Euro, füllen Sie für die IVAFE auch den Abschnitt RW (Abschnitt W im Formular 730) aus." }
 ]
 },
 fr: {
 name: "Remplir la déclaration de revenus en tant que frontalier",
 description: "Guide étape par étape de la déclaration de revenus des frontaliers entre la Suisse et l'Italie : documents, déductions, délais et FAQ.",
 steps: [
 { name: "Aperçu et régime fiscal", text: "Vérifiez votre statut selon l'Accord entre l'Italie et la Suisse de 2020 et les règles transitoires de l'article 9. La date d'embauche ne suffit pas. Pour l'abattement italien de 10 000 euros, vérifiez les conditions de l'article 4 de la loi 83/2023." },
 { name: "Rassembler les documents", text: "Rassemblez les documents nécessaires : certificat de salaire suisse (Lohnausweis), certificat de la caisse de pension, attestation du pilier 3a, justificatifs de frais médicaux, abonnement de transport, attestation d'assurance maladie et Certificazione Unica." },
 { name: "Calculer les déductions", text: "Distinguez la déclaration italienne de la procédure suisse. Vérifiez les déductions admises pour votre statut et les documents demandés. Les frontaliers au sens de l'Accord ne peuvent pas déduire le pilier 3a par la taxation ordinaire ultérieure." },
 { name: "Délais fiscaux 2026", text: "Échéances de 2026 : Certificazione Unica jusqu'au 16 mars, déclaration préremplie en ligne dès le 30 avril, formulaire 730 jusqu'au 30 septembre, formulaire Redditi Persone fisiche jusqu'au 2 novembre, deuxième acompte IRPEF jusqu'au 30 novembre." },
 { name: "Remplir et envoyer", text: "Dans le formulaire 730, indiquez le salaire dans le cadre C avec le code 4 et le crédit pour l'impôt suisse à la ligne G4. Dans le formulaire Redditi Persone fisiche, utilisez les cadres RC et CE. Si le solde moyen de vos comptes suisses auprès du même intermédiaire dépasse 5 000 euros, remplissez aussi le cadre RW (cadre W dans le 730) pour l'IVAFE." }
 ]
 }
 },

 // ── HowTo 5: Italian tax return for cross-border workers ──
 "Compilare la Dichiarazione dei Redditi in Italia da Frontaliere": {
 en: {
 name: "Filing Italian Tax Returns as a Cross-Border Worker",
 description: "Guide to the Italian tax return for cross-border workers: documents, IRPEF deductions, tax credit and 2026 deadlines.",
 steps: [
 { name: "Check your tax regime", text: "Check the transitional regime in Article 9 of the 2020 Agreement and, separately, the Italian €10,000 allowance in Article 4 of Law 83/2023. The hiring date alone does not decide the regime." },
 { name: "Gather documents", text: "Swiss salary certificate (Lohnausweis), Certificazione Unica, pension fund certificate, receipts for medical and transport expenses." },
 { name: "Calculate deductions", text: "Use the instructions for the Italian form to check which contributions and expenses you can deduct. Do not carry the Swiss deduction limits over into the Italian return." },
 { name: "Complete and submit", text: "In form 730 use section C and line G4; in form Redditi Persone fisiche use sections RC and CE. If the average balance of your Swiss accounts with the same intermediary exceeds €5,000, also fill in section RW (section W in form 730) for IVAFE. In 2026 form 730 was due by 30 September and form Redditi by 2 November." }
 ]
 },
 de: {
 name: "Italienische Steuererklärung als Grenzgänger ausfüllen",
 description: "Anleitung zur italienischen Steuererklärung für Grenzgänger: Unterlagen, IRPEF-Abzüge, Steueranrechnung und Fristen 2026.",
 steps: [
 { name: "Steuerstatus prüfen", text: "Prüfen Sie die Übergangsregelung in Artikel 9 des Abkommens von 2020 und getrennt davon den italienischen Freibetrag von 10'000 Euro in Artikel 4 des Gesetzes 83/2023. Das Einstellungsdatum allein entscheidet nicht." },
 { name: "Unterlagen sammeln", text: "Lohnausweis, Certificazione Unica, Pensionskassenausweis, Belege für Arzt- und Fahrkosten." },
 { name: "Abzüge berechnen", text: "Prüfen Sie anhand der Anleitung zum italienischen Formular, welche Beiträge und Ausgaben abziehbar sind. Übernehmen Sie die Schweizer Höchstbeträge nicht in die italienische Erklärung." },
 { name: "Ausfüllen und einreichen", text: "Im Formular 730 nutzen Sie Abschnitt C und Zeile G4, im Formular Redditi Persone fisiche die Abschnitte RC und CE. Übersteigt das durchschnittliche Guthaben Ihrer Schweizer Konten beim selben Finanzintermediär 5000 Euro, füllen Sie für die IVAFE auch den Abschnitt RW (Abschnitt W im Formular 730) aus. 2026 war das Formular 730 bis 30. September fällig, das Formular Redditi bis 2. November." }
 ]
 },
 fr: {
 name: "Remplir la déclaration de revenus italienne en tant que frontalier",
 description: "Guide de la déclaration de revenus italienne des frontaliers : documents, déductions IRPEF, crédit d'impôt et délais 2026.",
 steps: [
 { name: "Vérifier le régime fiscal", text: "Vérifiez le régime transitoire de l'article 9 de l'Accord de 2020 et, séparément, l'abattement italien de 10 000 euros prévu par l'article 4 de la loi 83/2023. La date d'embauche ne détermine pas à elle seule le régime." },
 { name: "Rassembler les documents", text: "Certificat de salaire suisse (Lohnausweis), Certificazione Unica, certificat de la caisse de pension, justificatifs de frais médicaux et de transport." },
 { name: "Calculer les déductions", text: "Vérifiez dans les instructions du formulaire italien quelles cotisations et dépenses sont déductibles. Ne reportez pas dans la déclaration italienne les plafonds de déduction suisses." },
 { name: "Remplir et envoyer", text: "Dans le formulaire 730, utilisez le cadre C et la ligne G4 ; dans le formulaire Redditi Persone fisiche, les cadres RC et CE. Si le solde moyen de vos comptes suisses auprès du même intermédiaire dépasse 5 000 euros, remplissez aussi le cadre RW (cadre W dans le 730) pour l'IVAFE. En 2026, le 730 était à envoyer jusqu'au 30 septembre et le formulaire Redditi jusqu'au 2 novembre." }
 ]
 }
 },

 // ── HowTo 6: Swiss tax return for cross-border workers ──
 "Dichiarazione Fiscale in Svizzera per Frontalieri": {
 en: {
 name: "Swiss Tax Return for Cross-Border Workers",
 description: "How to check the tax withheld in Switzerland and find the procedure that applies to your tax status.",
 steps: [
 { name: "Check the tax at source", text: "Check the percentage your employer applies against the Ticino tax tables: A, B, C or H for old cross-border workers, R, S, T or U for new ones." },
 { name: "Check which procedure applies", text: "A wrong deduction is not the same as subsequent ordinary assessment. FAQ 5.3 of the Swiss Federal Tax Administration excludes that assessment for cross-border workers under the Italy-Switzerland Agreement." },
 { name: "Cantonal deductions", text: "If you do not fall under the Agreement, ask the tax authority whether you can use the ordinary procedure and its deductions. Do not assume that a G permit gives you access to it." },
 { name: "Submit your request and wait for the decision", text: "Follow the procedure and deadlines the cantonal authority gives for your case. Filing a request does not guarantee a refund." }
 ]
 },
 de: {
 name: "Schweizer Steuererklärung für Grenzgänger",
 description: "So prüfen Sie den Schweizer Steuerabzug und finden das Verfahren, das für Ihren Steuerstatus gilt.",
 steps: [
 { name: "Quellensteuer prüfen", text: "Vergleichen Sie den vom Arbeitgeber angewandten Satz mit den Tessiner Tarifen: A, B, C oder H für alte Grenzgänger, R, S, T oder U für neue." },
 { name: "Das richtige Verfahren bestimmen", text: "Ein falscher Abzug ist nicht dasselbe wie die nachträgliche ordentliche Veranlagung. Die FAQ 5.3 der Eidgenössischen Steuerverwaltung schliesst diese Veranlagung für Grenzgänger im Sinne des Abkommens Italien-Schweiz aus." },
 { name: "Kantonale Abzüge", text: "Wer nicht unter das Abkommen fällt, klärt mit der Steuerbehörde, ob das ordentliche Verfahren und dessen Abzüge offenstehen. Der Ausweis G allein gibt keinen Anspruch darauf." },
 { name: "Antrag einreichen und Entscheid abwarten", text: "Halten Sie sich an das Verfahren und die Fristen, die der Kanton für Ihren Fall angibt. Ein Antrag garantiert keine Rückerstattung." }
 ]
 },
 fr: {
 name: "Déclaration fiscale en Suisse pour les frontaliers",
 description: "Comment vérifier l'impôt retenu en Suisse et trouver la procédure qui correspond à votre statut fiscal.",
 steps: [
 { name: "Vérifier l'impôt à la source", text: "Comparez le pourcentage appliqué par votre employeur avec les barèmes du Tessin : A, B, C ou H pour les anciens frontaliers, R, S, T ou U pour les nouveaux." },
 { name: "Vérifier la procédure applicable", text: "Une retenue erronée n'est pas la même chose que la taxation ordinaire ultérieure. La FAQ 5.3 de l'Administration fédérale des contributions exclut cette taxation pour les frontaliers au sens de l'Accord entre l'Italie et la Suisse." },
 { name: "Déductions cantonales", text: "Si vous n'êtes pas concerné par l'Accord, demandez à l'autorité fiscale si la procédure ordinaire et ses déductions vous sont ouvertes. Le permis G n'y donne pas droit automatiquement." },
 { name: "Déposer la demande et attendre la décision", text: "Suivez la procédure et les délais indiqués par l'autorité cantonale pour votre cas. Le dépôt d'une demande ne garantit pas un remboursement." }
 ]
 }
 },

 // ── HowTo: Payslip simulator (new frontaliere 2026) ──
 "Come simulare la busta paga del nuovo frontaliere Svizzera-Italia": {
 en: {
 name: "How to simulate the payslip of a new cross-border worker (Switzerland-Italy)",
 description: "Step-by-step guide to simulating a new cross-border worker's payslip for 2026 with Ticino withholding tax, AVS/LPP deductions and CH vs IT net comparison.",
 steps: [
 { name: "Enter the annual gross salary in CHF", text: "Enter the annual gross salary in Swiss francs (CHF) as stated in the employment contract. The simulator automatically derives the monthly gross by dividing by 13 (13th month included)." },
 { name: "Provide age, marital status and children", text: "Select age (drives the LPP rate), marital status and number of dependent children. Marital status and children decide the tax table, and so the rate." },
 { name: "Pick where you live", text: "Say whether your municipality is on the official list of border municipalities. New cross-border workers who live in a listed municipality and return home as a rule every day pay 80% of the ordinary Swiss tax at source. Distance alone does not decide the rate." },
 { name: "Review the Swiss social deductions", text: "Check the breakdown of mandatory contributions: AVS/AI/IPG (5.3%), AD unemployment (1.1%), AINF non-occupational accident insurance, IJM daily sickness allowance, and LPP (2nd pillar, age-bracketed rate 25-65)." },
 { name: "Check the tax at source", text: "See the tax at source calculated on the Ticino tables in force (R, S, T or U for new cross-border workers), with the percentage and the monthly amount in CHF." },
 { name: "Compare the Swiss net with the Italian net in euro", text: "Compare the Swiss net with the Italian net taking into account IRPEF and the tax credit: this is the amount actually left to a new cross-border worker in 2026." },
 { name: "Export the payslip to PDF", text: "Download the simulation summary as a PDF including all AVS, AD, AINF, IJM, LPP deductions and withholding tax: useful for comparing it against the real payslip issued by the employer." }
 ]
 },
 de: {
 name: "So simulieren Sie die Lohnabrechnung eines neuen Grenzgängers (Schweiz-Italien)",
 description: "Schritt-für-Schritt-Anleitung zur Simulation der Lohnabrechnung eines neuen Grenzgängers für 2026 mit Tessiner Quellensteuer, AHV/BVG-Abzügen und Netto-Vergleich CH vs. IT.",
 steps: [
 { name: "Bruttojahresgehalt in CHF eingeben", text: "Geben Sie das Bruttojahresgehalt in Schweizer Franken (CHF) gemäss Arbeitsvertrag ein. Der Simulator berechnet das Monatsbrutto durch Division durch 13 (13. Monatslohn inbegriffen)." },
 { name: "Alter, Zivilstand und Kinder angeben", text: "Wählen Sie Alter (bestimmt den BVG-Satz), Zivilstand und Anzahl der unterhaltsberechtigten Kinder. Zivilstand und Kinder bestimmen den Tarif und damit den Steuersatz." },
 { name: "Wohnort wählen", text: "Geben Sie an, ob Ihre Gemeinde auf der offiziellen Liste der Grenzgemeinden steht. Neue Grenzgänger, die in einer Gemeinde der Liste wohnen und in der Regel täglich heimkehren, zahlen 80 % der ordentlichen Schweizer Quellensteuer. Die Entfernung allein entscheidet nicht." },
 { name: "Schweizer Sozialabzüge prüfen", text: "Überprüfen Sie die Aufschlüsselung der obligatorischen Beiträge: AHV/IV/EO (5,3%), ALV Arbeitslosenversicherung (1,1%), UVG Nichtberufsunfallversicherung, Krankentaggeld IJM und BVG (2. Säule, altersgestaffelter Satz 25-65)." },
 { name: "Quellensteuer prüfen", text: "Sehen Sie die Quellensteuer nach den geltenden Tessiner Tarifen (R, S, T oder U für neue Grenzgänger) mit Prozentsatz und Monatsbetrag in CHF." },
 { name: "Schweizer Netto mit italienischem Netto in Euro vergleichen", text: "Vergleichen Sie das Schweizer Netto mit dem italienischen unter Berücksichtigung von IRPEF und Steuergutschrift: das ist der Betrag, der einem neuen Grenzgänger 2026 tatsächlich bleibt." },
 { name: "Lohnabrechnung als PDF exportieren", text: "Laden Sie die Zusammenfassung der Simulation als PDF mit allen Abzügen AHV, ALV, UVG, IJM, BVG und Quellensteuer herunter: nützlich zum Vergleich mit der echten Lohnabrechnung des Arbeitgebers." }
 ]
 },
 fr: {
 name: "Comment simuler la fiche de paie d'un nouveau frontalier (Suisse-Italie)",
 description: "Guide étape par étape pour simuler la fiche de paie d'un nouveau frontalier en 2026 avec l'impôt à la source tessinois, les déductions AVS/LPP et la comparaison du net CH vs IT.",
 steps: [
 { name: "Saisissez le salaire brut annuel en CHF", text: "Saisissez le salaire brut annuel en francs suisses (CHF) tel qu'indique sur le contrat de travail. Le simulateur calcule automatiquement le brut mensuel en divisant par 13 (13e mois inclus)." },
 { name: "Indiquez âge, état civil et enfants à charge", text: "Sélectionnez l'âge (détermine le taux LPP), l'état civil et le nombre d'enfants à charge. L'état civil et les enfants déterminent le barème, donc le taux." },
 { name: "Choisissez votre commune de résidence", text: "Indiquez si votre commune figure sur la liste officielle des communes frontalières. Les nouveaux frontaliers qui habitent dans une commune de la liste et rentrent en principe chaque jour paient 80 % de l'impôt à la source suisse ordinaire. La distance ne détermine pas à elle seule le taux." },
 { name: "Vérifiez les déductions sociales suisses", text: "Consultez le détail des cotisations obligatoires : AVS/AI/APG (5,3%), AC chômage (1,1%), AANP accident non professionnel, IJM indemnités maladie et LPP (2e pilier, taux par tranche d'âge 25-65)." },
 { name: "Vérifiez l'impôt à la source", text: "Consultez l'impôt à la source calculé selon les barèmes tessinois en vigueur (R, S, T ou U pour les nouveaux frontaliers), avec le pourcentage et le montant mensuel en CHF." },
 { name: "Comparez le net suisse avec le net italien en euros", text: "Comparez le net suisse au net italien en tenant compte de l'IRPEF et du crédit d'impôt : c'est le montant qui reste effectivement à un nouveau frontalier en 2026." },
 { name: "Exportez la fiche de paie en PDF", text: "Téléchargez le récapitulatif de la simulation en PDF avec toutes les déductions AVS, AC, AANP, IJM, LPP et l'impôt à la source : utile pour la comparer à la vraie fiche de paie remise par l'employeur." }
 ]
 }
 },

 // ── HowTo 7: Apply for the G permit (cross-border work permit) ──
 "Come richiedere il permesso G per frontalieri in Svizzera": {
 en: {
 name: "How to apply for the G permit for cross-border workers in Switzerland",
 description: "Step-by-step guide to obtaining the G work permit as a cross-border worker in Switzerland: requirements, application, costs and renewal.",
 steps: [
 { name: "Find a Swiss employer", text: "Secure an employment contract with an employer based in Switzerland: this is the basic requirement to apply for the G permit." },
 { name: "Check the residence requirement", text: "Make sure you reside in an EU/EFTA state and can guarantee a return home at least once a week. Border zones no longer apply to EU/EFTA citizens." },
 { name: "Submit the application", text: "The application goes to the canton where you will work: ask your employer which of you sends it. In Ticino it is made online only, after your identity document has been checked at a cantonal police station." },
 { name: "Receive the G permit", text: "Once approved, you receive the G permit: in Ticino it costs CHF 75 for EU/EFTA adults (CHF 40 for minors) and is valid for 5 years with an open-ended contract or one over a year, otherwise for the contract term." },
 { name: "Renew before expiry", text: "Check when your permit expires and apply for renewal under the procedure of your canton. Renewal is not automatic: in Ticino you must apply at least 14 days before it expires." }
 ]
 },
 de: {
 name: "So beantragen Sie die G-Bewilligung für Grenzgänger in der Schweiz",
 description: "Schritt-für-Schritt-Anleitung zur G-Bewilligung als Grenzgänger in der Schweiz: Voraussetzungen, Antrag, Kosten und Verlängerung.",
 steps: [
 { name: "Schweizer Arbeitgeber finden", text: "Sichern Sie sich einen Arbeitsvertrag mit einem Arbeitgeber mit Sitz in der Schweiz: das ist die Grundvoraussetzung für die G-Bewilligung." },
 { name: "Wohnsitzvoraussetzung prüfen", text: "Stellen Sie sicher, dass Sie in einem EU/EFTA-Staat wohnen und mindestens einmal pro Woche heimkehren können. Für EU/EFTA-Bürger gelten keine Grenzzonen mehr." },
 { name: "Gesuch einreichen", text: "Das Gesuch geht an den Kanton, in dem Sie arbeiten werden: Klären Sie mit dem Arbeitgeber, wer es einreicht. Im Tessin geht das nur online, nachdem ein Posten der Kantonspolizei Ihr Ausweisdokument geprüft hat." },
 { name: "G-Bewilligung erhalten", text: "Nach Genehmigung erhalten Sie die G-Bewilligung: im Tessin kostet sie CHF 75 für Erwachsene aus EU/EFTA (CHF 40 für Minderjährige) und gilt 5 Jahre bei unbefristetem oder über einjährigem Vertrag, sonst für die Vertragsdauer." },
 { name: "Vor Ablauf verlängern", text: "Prüfen Sie das Ablaufdatum und beantragen Sie die Verlängerung nach dem Verfahren Ihres Kantons. Sie erfolgt nicht automatisch: Im Tessin muss sie mindestens 14 Tage vor Ablauf beantragt werden." }
 ]
 },
 fr: {
 name: "Comment demander le permis G pour frontaliers en Suisse",
 description: "Guide étape par étape pour obtenir le permis de travail G en tant que frontalier en Suisse : conditions, demande, coûts et renouvellement.",
 steps: [
 { name: "Trouvez un employeur suisse", text: "Obtenez un contrat de travail auprès d'un employeur basé en Suisse : c'est la condition de base pour demander le permis G." },
 { name: "Vérifiez la condition de résidence", text: "Assurez-vous de résider dans un État UE/AELE et de pouvoir rentrer au moins une fois par semaine. Les zones frontalières ne s'appliquent plus aux citoyens UE/AELE." },
 { name: "Déposez la demande", text: "La demande va au canton où vous travaillerez : voyez avec l’employeur qui l’envoie. Au Tessin, elle se fait uniquement en ligne, après le contrôle de votre pièce d’identité dans un poste de gendarmerie." },
 { name: "Recevez le permis G", text: "Une fois approuvé, vous recevez le permis G : au Tessin il coûte CHF 75 pour les adultes UE/AELE (CHF 40 pour les mineurs) et vaut 5 ans avec un contrat à durée indéterminée ou de plus d'un an, sinon pour la durée du contrat." },
 { name: "Renouvelez avant l'échéance", text: "Vérifiez la date d'échéance et demandez le renouvellement selon la procédure de votre canton. Il n'est pas automatique : au Tessin, il faut le demander au moins 14 jours avant l'échéance." }
 ]
 }
 }
};

/**
 * Look up a HowTo translation by Italian "name" text.
 * Returns undefined if no translation exists for the given HowTo name.
 */
export function getHowToTranslation(
 italianName: string,
 locale: 'en' | 'de' | 'fr'
): HowToTranslation | undefined {
 const entry = HOWTO_TRANSLATIONS[italianName];
 return entry?.[locale];
}

/**
 * Translate an entire HowTo structured data object for a given locale.
 * Mutates the clone in place. If no translation is found, it stays in Italian.
 */
export function translateHowToSchema(
 howTo: Record<string, any>,
 locale: 'en' | 'de' | 'fr'
): void {
 if (!howTo.name || typeof howTo.name !== 'string') return;
 const translation = getHowToTranslation(howTo.name, locale);
 if (!translation) return;

 howTo.name = translation.name;
 howTo.description = translation.description;

 if (!Array.isArray(howTo.step)) return;
 for (let i = 0; i < howTo.step.length; i++) {
 const step = howTo.step[i];
 if (step['@type'] !== 'HowToStep') continue;
 const translatedStep = translation.steps[i];
 if (translatedStep) {
 step.name = translatedStep.name;
 step.text = translatedStep.text;
 }
 }
}
