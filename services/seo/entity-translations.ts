// Entity translations for schema.org structured data.
//
// Covers @type: WebApplication, Organization, Review, ClaimReview, Dataset
// as emitted by services/seo/seo-pages.ts.
//
// Each translator function mutates the passed object in place, silent-falls
// back on missing keys (leaving Italian source untouched) and sets
// `inLanguage` when it is already present on the object.
//
// Brand names NEVER translate: "Frontaliere Ticino", "Wise", "Revolut",
// "UBS", "PostFinance", "Raiffeisen", "N26", etc. Swiss domain terms like
// "Ticino", "LAMal", "AVS", "LPP", "AHV", "BVG", "IRPEF", "Permesso G/B"
// follow idiomatic per-locale conventions (e.g. LAMal → KVG in DE,
// AVS → AHV in DE, LPP → BVG in DE).
//
// Registered in services/seo/schema-translators.ts.
//
// NOTE: Strings intentionally avoid accented characters where the source
// avoids them (Swiss-German umlaut rendering under ASCII-safe build).

import { ORGANIZATION_ID } from './organizationLd';
import { dataLicenceUrl } from '../legal/types';

export type SupportedLocale = 'en' | 'de' | 'fr';

interface LocalizedText {
 name?: string;
 description?: string;
}

type LocaleBundle<T> = { en: T; de: T; fr: T };

// ─── WebApplication lookup ─────────────────────────────────────────────
// Key = Italian `name`. Translates name + description.

export const WEB_APPLICATION_TRANSLATIONS: Record<string, LocaleBundle<LocalizedText>> = {
 "Simulatore Fiscale Frontalieri": {
 en: {
 name: "Cross-Border Worker Tax Simulator",
 description: "Accurate tax calculation for cross-border workers between Switzerland and Italy under the 2020 Italy–Switzerland tax agreement"
 },
 de: {
 name: "Steuersimulator für Grenzgänger",
 description: "Steuerberechnung für Grenzgänger zwischen der Schweiz und Italien nach dem Steuerabkommen von 2020"
 },
 fr: {
 name: "Simulateur fiscal pour frontaliers",
 description: "Calcul des impôts des frontaliers entre la Suisse et l’Italie selon l’accord fiscal de 2020"
 }
 },
 "Simulatore Stipendio Frontaliere": {
 en: {
 name: "Cross-Border Worker Salary Simulator",
 description: "Simulator for the net salary of Swiss-Italian cross-border workers"
 },
 de: {
 name: "Lohnsimulator für Grenzgänger",
 description: "Simulator für den Nettolohn von Grenzgängern zwischen Schweiz und Italien"
 },
 fr: {
 name: "Simulateur de salaire pour frontaliers",
 description: "Simulateur du salaire net pour frontaliers Suisse-Italie"
 }
 },
 "Simulazione Tasse Nuovi Frontalieri 2026": {
 en: {
 name: "New Cross-Border Workers Tax Simulation 2026",
 description: "Free simulator for calculating taxes for new cross-border workers under the new Italy-Switzerland tax agreement: withholding tax, IRPEF with EUR 10,000 exemption, tax credit."
 },
 de: {
 name: "Steuersimulation für neue Grenzgänger 2026",
 description: "Kostenloser Simulator zur Berechnung der Steuern für neue Grenzgänger gemäss dem neuen Steuerabkommen Italien-Schweiz: Quellensteuer, IRPEF mit Freibetrag von 10.000 EUR, Steuergutschrift."
 },
 fr: {
 name: "Simulation fiscale pour nouveaux frontaliers 2026",
 description: "Simulateur gratuit pour le calcul des impôts des nouveaux frontaliers selon le nouvel accord fiscal Italie-Suisse : impôt à la source, IRPEF avec franchise de 10 000 EUR, crédit d'impôt."
 }
 },
 "Comparatore Cambio CHF/EUR": {
 en: {
 name: "CHF/EUR Exchange Rate Comparator",
 description: "Real-time CHF/EUR exchange rate comparison across 6 providers: Wise, Revolut, PostFinance, UBS, Raiffeisen, N26"
 },
 de: {
 name: "Wechselkursvergleich CHF/EUR",
 description: "Echtzeitvergleich der CHF/EUR-Wechselkurse bei 6 Anbietern: Wise, Revolut, PostFinance, UBS, Raiffeisen, N26"
 },
 fr: {
 name: "Comparateur de taux de change CHF/EUR",
 description: "Comparaison en temps réel des taux de change CHF/EUR entre 6 fournisseurs : Wise, Revolut, PostFinance, UBS, Raiffeisen, N26"
 }
 },
 "Confronto Operatori Mobili per Frontalieri": {
 en: {
 name: "Mobile Carrier Comparison for Cross-Border Workers",
 description: "Monthly cost comparison of 6 Swiss mobile carriers with unlimited roaming in Italy"
 },
 de: {
 name: "Mobilfunkanbieter-Vergleich für Grenzgänger",
 description: "Vergleich der monatlichen Kosten von 6 Schweizer Mobilfunkanbietern mit unbegrenztem Roaming in Italien"
 },
 fr: {
 name: "Comparaison des opérateurs mobiles pour frontaliers",
 description: "Comparaison des coûts mensuels de 6 opérateurs mobiles suisses avec roaming illimité en Italie"
 }
 },
 "Comparatore Assicurazioni Sanitarie LAMal": {
 en: {
 name: "LAMal Health Insurance Comparator",
 description: "Compare LAMal health insurance premiums across 14 Swiss insurers in 7 cantons"
 },
 de: {
 name: "KVG-Krankenversicherungsvergleich",
 description: "Vergleichen Sie die KVG-Krankenversicherungsprämien von 14 Schweizer Versicherern in 7 Kantonen"
 },
 fr: {
 name: "Comparateur d'assurance maladie LAMal",
 description: "Comparez les primes d'assurance maladie LAMal de 14 assureurs suisses dans 7 cantons"
 }
 },
 "Pianificatore Pensione Frontalieri": {
 en: {
 name: "Cross-Border Worker Pension Planner",
 description: "Tool to calculate and plan the pension of cross-border workers between Switzerland and Italy"
 },
 de: {
 name: "Rentenplaner für Grenzgänger",
 description: "Werkzeug zur Berechnung und Planung der Rente von Grenzgängern zwischen Schweiz und Italien"
 },
 fr: {
 name: "Planificateur de retraite pour frontaliers",
 description: "Outil pour calculer et planifier la retraite des frontaliers entre Suisse et Italie"
 }
 },
 "Simulatore What-If Frontalieri": {
 en: {
 name: "What-If Simulator for Cross-Border Workers",
 description: "Fiscal scenario simulator for cross-border workers: how taxes change with a child, a different salary, or marital status"
 },
 de: {
 name: "What-If-Simulator für Grenzgänger",
 description: "Simulator steuerlicher Szenarien für Grenzgänger: wie sich die Steuern bei einem Kind, einem anderen Gehalt oder einem anderen Zivilstand ändern"
 },
 fr: {
 name: "Simulateur What-If pour frontaliers",
 description: "Simulateur de scénarios fiscaux pour frontaliers : comment les impôts changent avec un enfant, un salaire différent ou un état civil différent"
 }
 },
 "Simulatore 3° Pilastro Svizzera": {
 en: {
 name: "Swiss 3rd Pillar Simulator",
 description: "Calculate tax savings and growth of the Swiss 3rd pillar (3a and 3b) with long-term projection"
 },
 de: {
 name: "Schweizer Säule-3-Simulator",
 description: "Berechnen Sie Steuerersparnisse und Wachstum der Schweizer 3. Säule (3a und 3b) mit Langzeitprojektion"
 },
 fr: {
 name: "Simulateur du 3e pilier suisse",
 description: "Calculez les économies d'impôt et la croissance du 3e pilier suisse (3a et 3b) avec projection à long terme"
 }
 },
 "Confronto Prezzi Supermercato Svizzera-Italia": {
 en: {
 name: "Switzerland-Italy Supermarket Price Comparison",
 description: "Interactive map of 40+ border supermarkets with price comparison of 25 products and a cost-of-living index by area"
 },
 de: {
 name: "Supermarkt-Preisvergleich Schweiz-Italien",
 description: "Interaktive Karte von 40+ Grenzsupermärkten mit Preisvergleich für 25 Produkte und Preisindex pro Gebiet"
 },
 fr: {
 name: "Comparaison des prix de supermarché Suisse-Italie",
 description: "Carte interactive de plus de 40 supermarchés frontaliers avec comparaison des prix de 25 produits et indice de coût par zone"
 }
 },
 "Confronto Costo della Vita Svizzera-Italia": {
 en: {
 name: "Switzerland-Italy Cost of Living Comparison",
 description: "Interactive comparison of the cost of living between Swiss and Italian border cities"
 },
 de: {
 name: "Lebenshaltungskosten-Vergleich Schweiz-Italien",
 description: "Interaktiver Vergleich der Lebenshaltungskosten zwischen Schweizer und italienischen Grenzstädten"
 },
 fr: {
 name: "Comparaison du coût de la vie Suisse-Italie",
 description: "Comparaison interactive du coût de la vie entre villes frontalières suisses et italiennes"
 }
 },
 "Mappa Comuni di Frontiera Italia-Svizzera": {
 en: {
 name: "Italy-Switzerland Border Towns Map",
 description: "Interactive map of Italian border towns with distances to crossings and useful information"
 },
 de: {
 name: "Karte der Grenzgemeinden Italien-Schweiz",
 description: "Interaktive Karte der italienischen Grenzgemeinden mit Entfernungen zu den Grenzübergängen und nützlichen Informationen"
 },
 fr: {
 name: "Carte des communes frontalières Italie-Suisse",
 description: "Carte interactive des communes italiennes frontalières avec distances aux passages et informations utiles"
 }
 },
 "Calcolatore RAL Netta Italia vs Svizzera": {
 en: {
 name: "Italy vs Switzerland Net Gross Salary Calculator",
 description: "Compare net salary at equal gross pay between Italy and Switzerland: IRPEF, INPS, withholding tax, Swiss social contributions"
 },
 de: {
 name: "Rechner Brutto-Netto Italien vs Schweiz",
 description: "Vergleichen Sie das Nettogehalt bei gleichem Bruttobetrag zwischen Italien und der Schweiz: IRPEF, INPS, Quellensteuer, Schweizer Sozialbeiträge"
 },
 fr: {
 name: "Calculateur salaire brut-net Italie vs Suisse",
 description: "Comparez le salaire net à brut égal entre Italie et Suisse : IRPEF, INPS, impôt à la source, cotisations sociales suisses"
 }
 },
 "Calcolatore Congedo Genitoriale Frontalieri": {
 en: {
 name: "Cross-Border Worker Parental Leave Calculator",
 description: "Calculate maternity and paternity leave for cross-border workers: Swiss IPG vs Italian INPS, amounts and documents"
 },
 de: {
 name: "Elternzeit-Rechner für Grenzgänger",
 description: "Berechnen Sie Mutterschafts- und Vaterschaftsurlaub für Grenzgänger: Schweizer EO vs italienische INPS, Beträge und Unterlagen"
 },
 fr: {
 name: "Calculateur de congé parental pour frontaliers",
 description: "Calculez le congé maternité et paternité pour frontaliers : APG suisse vs INPS italien, montants et documents"
 }
 },
 "Buongiorno Frontaliere - Dashboard Mattutino": {
 en: {
 name: "Good Morning Cross-Border Worker - Morning Dashboard",
 description: "Morning dashboard for cross-border workers with weather, border crossing traffic and live CHF-EUR exchange rate"
 },
 de: {
 name: "Guten Morgen Grenzgänger - Morgen-Dashboard",
 description: "Morgen-Dashboard für Grenzgänger mit Wetter, Grenzverkehr und Live-Wechselkurs CHF-EUR"
 },
 fr: {
 name: "Bonjour Frontalier - Tableau de bord matinal",
 description: "Tableau de bord matinal pour frontaliers avec météo, trafic aux passages et taux de change CHF-EUR en direct"
 }
 },
 "Simulatore Busta Paga Svizzera": {
 en: {
 name: "Swiss Payslip Simulator",
 description: "Simulate the Swiss payslip with AVS, AC, LAA, LPP deductions and withholding tax for cross-border workers"
 },
 de: {
 name: "Schweizer Lohnabrechnungs-Simulator",
 description: "Simulieren Sie die Schweizer Lohnabrechnung mit Abzügen für AHV, ALV, UVG, BVG und Quellensteuer für Grenzgänger"
 },
 fr: {
 name: "Simulateur de fiche de paie suisse",
 description: "Simulez la fiche de paie suisse avec les déductions AVS, AC, LAA, LPP et l'impôt à la source pour les frontaliers"
 }
 },
 "Confronto Permesso G vs B": {
 en: {
 name: "G Permit vs B Permit Comparison",
 description: "Tax comparison between the G permit (cross-border worker) and the B permit (resident): taxes, contributions, costs"
 },
 de: {
 name: "Vergleich G-Bewilligung vs B-Bewilligung",
 description: "Steuerlicher Vergleich zwischen G-Bewilligung (Grenzgänger) und B-Bewilligung (Aufenthalter): Steuern, Beiträge, Kosten"
 },
 fr: {
 name: "Comparaison Permis G vs Permis B",
 description: "Comparaison fiscale entre le permis G (frontalier) et le permis B (résident) : impôts, cotisations, coûts"
 }
 },
 "Calcolatore Credito d'Imposta Frontalieri": {
 en: {
 name: "Cross-Border Worker Tax Credit Calculator",
 description: "Calculate the tax credit to avoid double taxation Switzerland-Italy for cross-border workers"
 },
 de: {
 name: "Steuergutschrift-Rechner für Grenzgänger",
 description: "Berechnen Sie die Steuergutschrift zur Vermeidung der Doppelbesteuerung Schweiz-Italien für Grenzgänger"
 },
 fr: {
 name: "Calculateur de crédit d'impôt pour frontaliers",
 description: "Calculez le crédit d'impôt pour éviter la double imposition Suisse-Italie pour les frontaliers"
 }
 },
 "Calcolatore TFR vs LPP per Frontalieri": {
 en: {
 name: "TFR vs LPP Calculator for Cross-Border Workers",
 description: "Italian TFR vs Swiss 2nd pillar (LPP/BVG) simulator for cross-border workers. Comparison over N years of contributions."
 },
 de: {
 name: "TFR vs BVG-Rechner für Grenzgänger",
 description: "Simulator italienische TFR vs Schweizer 2. Säule (BVG) für Grenzgänger. Vergleich über N Beitragsjahre."
 },
 fr: {
 name: "Calculateur TFR vs LPP pour frontaliers",
 description: "Simulateur TFR italien vs 2e pilier suisse (LPP) pour frontaliers. Comparaison sur N années de cotisations."
 }
 },
 "Quiz Permesso B o G per Frontalieri": {
 en: {
 name: "B or G Permit Quiz for Cross-Border Workers",
 description: "Interactive quiz to choose between the B permit (residence) and the G permit (cross-border) in Switzerland. 8 personalised questions."
 },
 de: {
 name: "Quiz B- oder G-Bewilligung für Grenzgänger",
 description: "Interaktives Quiz zur Auswahl zwischen B-Bewilligung (Aufenthalt) und G-Bewilligung (Grenzgänger) in der Schweiz. 8 personalisierte Fragen."
 },
 fr: {
 name: "Quiz Permis B ou G pour frontaliers",
 description: "Quiz interactif pour choisir entre le permis B (résidence) et le permis G (frontalier) en Suisse. 8 questions personnalisées."
 }
 },
 "Calcolatore Tredicesima per Frontalieri": {
 en: {
 name: "13th Salary Calculator for Cross-Border Workers",
 description: "Calculate the 13th and 14th month pay for cross-border workers. Compare the Swiss 13th salary vs the Italian 13th month with pro-rata."
 },
 de: {
 name: "13.-Monatslohn-Rechner für Grenzgänger",
 description: "Berechnen Sie den 13. und 14. Monatslohn für Grenzgänger. Vergleich Schweizer 13. Monatslohn vs italienische tredicesima mit Pro-rata."
 },
 fr: {
 name: "Calculateur 13e salaire pour frontaliers",
 description: "Calculez le 13e et le 14e mois pour frontaliers. Comparez le 13e salaire suisse vs la tredicesima italienne au prorata."
 }
 },
 "Confronto Asili Nido in Ticino": {
 en: {
 name: "Ticino Nursery Comparison",
 description: "Comparison of a sample of nurseries in Canton Ticino for cross-border worker families"
 },
 de: {
 name: "Kita-Vergleich Tessin",
 description: "Vergleich einer Auswahl von Kitas im Kanton Tessin für Grenzgänger-Familien"
 },
 fr: {
 name: "Comparaison des crèches du Tessin",
 description: "Comparaison d'une sélection de crèches du Canton du Tessin pour les familles de frontaliers"
 }
 },
 "Simulatore Confronto Mutui Italia vs Svizzera": {
 en: {
 name: "Italy vs Switzerland Mortgage Comparison Simulator",
 description: "Interactive simulator to compare Italian mortgages and Swiss mortgages: monthly payment, total interest, tax advantages, Tragbarkeit"
 },
 de: {
 name: "Hypothekenvergleich-Simulator Italien vs Schweiz",
 description: "Interaktiver Simulator zum Vergleich italienischer Hypotheken und Schweizer Hypotheken: Monatsrate, Gesamtzinsen, Steuervorteile, Tragbarkeit"
 },
 fr: {
 name: "Simulateur de comparaison hypothécaire Italie vs Suisse",
 description: "Simulateur interactif pour comparer les prêts immobiliers italiens et les hypothèques suisses : mensualité, intérêts totaux, avantages fiscaux, Tragbarkeit"
 }
 },
 "Calcolatore Bonus Frontalieri": {
 en: {
 name: "Cross-Border Worker Bonus Calculator",
 description: "Calculate the taxation of bonuses and the 13th month for cross-border workers"
 },
 de: {
 name: "Bonus-Rechner für Grenzgänger",
 description: "Berechnen Sie die Besteuerung von Boni und 13. Monatslohn für Grenzgänger"
 },
 fr: {
 name: "Calculateur de bonus pour frontaliers",
 description: "Calculez la taxation des bonus et du 13e mois pour les frontaliers"
 }
 },
 "Calcolatore Bonus Ristrutturazione": {
 en: {
 name: "Home Renovation Bonus Calculator",
 description: "Calculate the deductions for home renovation available for cross-border workers resident in Italy"
 },
 de: {
 name: "Renovationsbonus-Rechner",
 description: "Berechnen Sie die Abzüge für Hausrenovationen, die Grenzgängern mit Wohnsitz in Italien zur Verfügung stehen"
 },
 fr: {
 name: "Calculateur de bonus rénovation",
 description: "Calculez les déductions pour la rénovation de la maison disponibles pour les frontaliers résidant en Italie"
 }
 }
};

// ─── Organization lookup ───────────────────────────────────────────────
// "Frontaliere Ticino" is a brand: name stays. Translate description +
// knowsAbout (array of topic labels) + areaServed.name.

interface OrganizationTranslation {
 description?: string;
 slogan?: string;
 knowsAbout?: string[];
}

export const ORGANIZATION_TRANSLATIONS: Record<string, LocaleBundle<OrganizationTranslation>> = {
 "Frontaliere Ticino": {
 en: {
 description: "The most comprehensive resource for cross-border workers between Italy and Switzerland: tax simulator, pension, health insurance, currency exchange and practical guides.",
 knowsAbout: [
 "Cross-border worker taxation Switzerland-Italy",
 "2020 Italy–Switzerland tax agreement",
 "Social security AVS/LPP",
 "Health insurance LAMal/CMB",
 "G permit and B permit",
 "Ticino labour market"
 ]
 },
 de: {
 description: "Die umfassendste Ressource für Grenzgänger zwischen Italien und der Schweiz: Steuersimulator, Rente, Krankenversicherung, Währungsumtausch und praktische Leitfäden.",
 knowsAbout: [
 "Besteuerung Grenzgänger Schweiz-Italien",
 "Steuerabkommen von 2020 zwischen Italien und der Schweiz",
 "Sozialversicherung AHV/BVG",
 "Krankenversicherung KVG",
 "G-Bewilligung und B-Bewilligung",
 "Arbeitsmarkt Tessin"
 ]
 },
 fr: {
 description: "La ressource la plus complète pour les frontaliers entre Italie et Suisse : simulateur fiscal, retraite, assurance maladie, change de devises et guides pratiques.",
 knowsAbout: [
 "Fiscalité frontaliers Suisse-Italie",
 "Accord fiscal de 2020 entre l’Italie et la Suisse",
 "Prévoyance sociale AVS/LPP",
 "Assurance maladie LAMal",
 "Permis G et permis B",
 "Marche du travail Tessin"
 ]
 }
 },
 "Opinione comune": {
 en: { description: "Common belief" },
 de: { description: "Allgemeine Meinung" },
 fr: { description: "Opinion commune" }
 },
 "SECO — Segreteria di Stato dell'economia": {
 en: { description: "SECO — State Secretariat for Economic Affairs" },
 de: { description: "SECO — Staatssekretariat für Wirtschaft" },
 fr: { description: "SECO — Secrétariat d'État à l'économie" }
 }
};

// Country name translation map (used by Organization.areaServed).
const COUNTRY_NAME_TRANSLATIONS: Record<string, LocaleBundle<string>> = {
 "Switzerland": { en: "Switzerland", de: "Schweiz", fr: "Suisse" },
 "Italy": { en: "Italy", de: "Italien", fr: "Italie" }
};

// ─── Review.reviewBody lookup ──────────────────────────────────────────

export const REVIEW_BODY_TRANSLATIONS: Record<string, LocaleBundle<string>> = {
 "Finalmente un calcolatore preciso per frontalieri! Ho verificato con la mia busta paga e il risultato era quasi identico. Utilissimo per chi deve decidere tra Permesso B e G.": {
 en: "Finally an accurate calculator for cross-border workers! I checked it against my payslip and the result was almost identical. Very useful for anyone deciding between the B and G permits.",
 de: "Endlich ein präziser Rechner für Grenzgänger! Ich habe ihn mit meiner Lohnabrechnung verglichen und das Ergebnis war fast identisch. Sehr nützlich, wenn man sich zwischen B- und G-Bewilligung entscheiden muss.",
 fr: "Enfin un calculateur précis pour frontaliers ! J'ai vérifié avec ma fiche de paie et le résultat était presque identique. Très utile pour ceux qui doivent choisir entre le permis B et le permis G."
 },
 "Ho usato il confronto Permesso G vs B per decidere se trasferirmi a Lugano o continuare a pendolare da Como. I numeri mi hanno aiutato a fare una scelta consapevole.": {
 en: "I used the G vs B permit comparison to decide whether to move to Lugano or keep commuting from Como. The numbers helped me make an informed choice.",
 de: "Ich habe den Vergleich G- vs B-Bewilligung genutzt, um zu entscheiden, ob ich nach Lugano ziehe oder weiter von Como pendle. Die Zahlen haben mir geholfen, eine fundierte Wahl zu treffen.",
 fr: "J'ai utilisé la comparaison permis G vs B pour décider si déménager à Lugano ou continuer à faire la navette depuis Côme. Les chiffres m'ont aidé à faire un choix éclairé."
 },
 "Il pianificatore pensione AVS/LPP è molto utile per capire quanto accumulerò lavorando in Svizzera. Manca solo la simulazione del terzo pilastro integrata, ma nel complesso ottimo.": {
 en: "The AVS/LPP pension planner is very useful to understand how much I will accumulate working in Switzerland. Only the integrated third-pillar simulation is missing, but overall excellent.",
 de: "Der AHV/BVG-Rentenplaner ist sehr nützlich, um zu verstehen, wie viel ich bei der Arbeit in der Schweiz ansparen werde. Nur die integrierte Simulation der 3. Säule fehlt, aber insgesamt ausgezeichnet.",
 fr: "Le planificateur de retraite AVS/LPP est très utile pour comprendre ce que j'accumulerai en travaillant en Suisse. Seule la simulation intégrée du 3e pilier manque, mais dans l'ensemble excellent."
 },
 "Il confronto LAMal vs SSN mi ha fatto risparmiare quasi 200 CHF al mese scegliendo l'assicurazione giusta. Strumento indispensabile per ogni frontaliere.": {
 en: "The LAMal vs SSN comparison saved me nearly CHF 200 per month by choosing the right insurance. An indispensable tool for every cross-border worker.",
 de: "Der Vergleich KVG vs SSN hat mir fast CHF 200 im Monat gespart, indem ich die richtige Versicherung gewählt habe. Ein unverzichtbares Werkzeug für jeden Grenzgänger.",
 fr: "La comparaison LAMal vs SSN m'a fait économiser près de 200 CHF par mois en choisissant la bonne assurance. Outil indispensable pour chaque frontalier."
 },
 "Lo uso ogni giorno per controllare il cambio CHF/EUR e calcolare il netto in euro. Pratico e veloce, ormai è il mio punto di riferimento per le finanze da frontaliere.": {
 en: "I use it every day to check the CHF/EUR exchange rate and calculate net pay in euros. Quick and practical, it has become my reference for cross-border finances.",
 de: "Ich nutze es jeden Tag, um den CHF/EUR-Wechselkurs zu prüfen und den Nettolohn in Euro zu berechnen. Praktisch und schnell, mittlerweile mein Referenzpunkt für Grenzgänger-Finanzen.",
 fr: "Je l'utilise tous les jours pour vérifier le taux de change CHF/EUR et calculer le net en euros. Pratique et rapide, c'est désormais ma référence pour les finances de frontalier."
 }
};

// ─── ClaimReview lookup ────────────────────────────────────────────────

export const CLAIM_REVIEWED_TRANSLATIONS: Record<string, LocaleBundle<string>> = {
 "I frontalieri pagano le tasse due volte, sia in Svizzera che in Italia": {
 en: "Cross-border workers pay taxes twice, both in Switzerland and in Italy",
 de: "Grenzgänger zahlen zweimal Steuern, sowohl in der Schweiz als auch in Italien",
 fr: "Les frontaliers paient les impôts deux fois, en Suisse et en Italie"
 },
 "Con il nuovo accordo 2026 i frontalieri pagano più tasse": {
 en: "Under the new 2026 agreement, cross-border workers pay more taxes",
 de: "Mit dem neuen Abkommen 2026 zahlen Grenzgänger mehr Steuern",
 fr: "Avec le nouvel accord 2026, les frontaliers paient plus d'impôts"
 },
 "Il Permesso G costa meno del Permesso B": {
 en: "The G permit costs less than the B permit",
 de: "Die G-Bewilligung kostet weniger als die B-Bewilligung",
 fr: "Le permis G coûte moins que le permis B"
 },
 "I frontalieri non hanno diritto alla pensione svizzera": {
 en: "Cross-border workers are not entitled to the Swiss pension",
 de: "Grenzgänger haben keinen Anspruch auf die Schweizer Rente",
 fr: "Les frontaliers n'ont pas droit a la retraite suisse"
 },
 "La franchigia di 10.000€ è per tutti i frontalieri": {
 en: "The EUR 10,000 exemption applies to all cross-border workers",
 de: "Der Freibetrag von 10.000 EUR gilt für alle Grenzgänger",
 fr: "La franchise de 10 000 EUR s'applique à tous les frontaliers"
 }
};

// Rating alternateName (verdict label).
export const CLAIM_RATING_ALTERNATE_NAME_TRANSLATIONS: Record<string, LocaleBundle<string>> = {
 "Parzialmente falso": { en: "Partly false", de: "Teilweise falsch", fr: "Partiellement faux" },
 "Dipende": { en: "It depends", de: "Kommt darauf an", fr: "Cela dépend" },
 "Generalmente vero": { en: "Generally true", de: "Allgemein wahr", fr: "Généralement vrai" },
 "Falso": { en: "False", de: "Falsch", fr: "Faux" },
 "Vero": { en: "True", de: "Wahr", fr: "Vrai" }
};

// ─── Dataset lookup ────────────────────────────────────────────────────

interface DatasetTranslation {
 name?: string;
 description?: string;
 keywords?: string;
}

export const DATASET_TRANSLATIONS: Record<string, LocaleBundle<DatasetTranslation>> = {
 "Statistiche frontalieri e osservatorio offerte lavoro Ticino 2026": {
 en: {
 name: "Cross-Border Worker Statistics and Ticino Job Offers Observatory 2026",
 description: "Statistical data on Swiss-Italian cross-border workers and the Ticino job board observatory: number of G permits, active companies, locations, job offer trends and BFS 2026 statistics."
 },
 de: {
 name: "Grenzgänger-Statistiken und Tessiner Stellenangebots-Observatorium 2026",
 description: "Statistische Daten zu Schweizer-italienischen Grenzgängern und das Observatorium des Tessiner Job Boards: Anzahl G-Bewilligungen, aktive Unternehmen, Orte, Trends bei Stellenangeboten und BFS-Statistiken 2026."
 },
 fr: {
 name: "Statistiques frontaliers et observatoire des offres d'emploi Tessin 2026",
 description: "Données statistiques sur les frontaliers suisses-italiens et observatoire du job board Tessin : nombre de permis G, entreprises actives, localités, tendances des offres et statistiques BFS 2026."
 }
 },
 "Confronto Stipendi Frontalieri Svizzera-Italia 2026": {
 en: {
 name: "Cross-Border Worker Salary Comparison Switzerland-Italy 2026",
 description: "Salary database with 60 professions across 15 sectors: min-median-max range for junior, mid and senior levels. Swiss (CHF) and Italian (EUR) data for cross-border workers."
 },
 de: {
 name: "Gehaltsvergleich Grenzgänger Schweiz-Italien 2026",
 description: "Gehaltsdatenbank mit 60 Berufen in 15 Sektoren: Min-Median-Max-Bereich für Junior-, Mid- und Senior-Stufen. Schweizer (CHF) und italienische (EUR) Daten für Grenzgänger."
 },
 fr: {
 name: "Comparaison salariale frontaliers Suisse-Italie 2026",
 description: "Base de données salariale avec 60 professions dans 15 secteurs : fourchette min-médiane-max pour les niveaux junior, mid et senior. Données Suisse (CHF) et Italie (EUR) pour les frontaliers."
 }
 },
 "Osservatorio stipendi e lavori in Ticino": {
 en: {
 name: "Ticino Salaries and Jobs Observatory",
 description: "Daily observatory of the Frontaliere Ticino job board with posting trends, active companies, most dynamic locations and salary ranges observed in the offers."
 },
 de: {
 name: "Observatorium Löhne und Stellen im Tessin",
 description: "Tägliches Observatorium des Frontaliere Ticino Job Boards mit Ausschreibungstrends, aktiven Unternehmen, dynamischsten Orten und in den Angeboten beobachteten Gehaltsbereichen."
 },
 fr: {
 name: "Observatoire des salaires et emplois au Tessin",
 description: "Observatoire quotidien du job board Frontaliere Ticino avec les tendances des annonces, entreprises actives, localités les plus dynamiques et fourchettes salariales observées dans les offres."
 }
 },
 "Classifica Migliori Comuni di Frontiera 2026": {
 en: {
 name: "Best Border Towns Ranking 2026",
 description: "Ranking of the best Italian border towns for quality of life, services and distance from the crossing"
 },
 de: {
 name: "Rangliste der besten Grenzgemeinden 2026",
 description: "Rangliste der besten italienischen Grenzgemeinden nach Lebensqualität, Dienstleistungen und Entfernung vom Grenzübergang"
 },
 fr: {
 name: "Classement des meilleures communes frontalières 2026",
 description: "Classement des meilleures communes italiennes frontalières pour la qualité de vie, les services et la distance du passage"
 }
 },
 "Storico Traffico Dogane Svizzera-Italia": {
 en: {
 name: "Switzerland-Italy Customs Traffic History",
 description: "Historical traffic data at border crossings between Switzerland and Italy with trends and comparisons"
 },
 de: {
 name: "Verkehrshistorie Schweizer-italienischer Zoll",
 description: "Historische Verkehrsdaten an den Grenzübergängen zwischen Schweiz und Italien mit Trends und Vergleichen"
 },
 fr: {
 name: "Historique du trafic aux douanes Suisse-Italie",
 description: "Données historiques du trafic aux passages frontaliers entre Suisse et Italie avec tendances et comparaisons"
 }
 },
 "Tasso di Disoccupazione Svizzera": {
 en: {
 name: "Swiss Unemployment Rate",
 description: "Monthly time series of the registered unemployment rate in Switzerland (SECO) from 2016"
 },
 de: {
 name: "Arbeitslosenquote Schweiz",
 description: "Monatliche Zeitreihe der registrierten Arbeitslosenquote in der Schweiz (SECO) ab 2016"
 },
 fr: {
 name: "Taux de chômage suisse",
 description: "Série chronologique mensuelle du taux de chômage enregistré en Suisse (SECO) depuis 2016"
 }
 },
 "Prezzi benzina al confine Italia-Svizzera": {
 en: {
 name: "Gasoline prices at the Italy-Switzerland border",
 description: "Comparative dataset of gasoline prices between Italian border towns and Swiss petrol stations in the border area."
 },
 de: {
 name: "Benzinpreise an der Grenze Italien-Schweiz",
 description: "Vergleichender Datensatz der Benzinpreise zwischen italienischen Grenzgemeinden und Schweizer Tankstellen im Grenzgebiet."
 },
 fr: {
 name: "Prix de l'essence à la frontière Italie-Suisse",
 description: "Jeu de données comparatif des prix de l'essence entre communes italiennes frontalières et stations-service suisses de la zone frontalière."
 }
 },
 "Premi cassa malati per comune svizzero": {
 en: {
 name: "Health insurance premiums by Swiss municipality",
 description: "Dataset of LAMal premiums by Swiss municipality and canton, with historical evolution and comparison across age brackets."
 },
 de: {
 name: "Krankenkassenprämien pro Schweizer Gemeinde",
 description: "Datensatz der KVG-Prämien pro Schweizer Gemeinde und Kanton, mit historischer Entwicklung und Vergleich nach Altersgruppen."
 },
 fr: {
 name: "Primes d'assurance maladie par commune suisse",
 description: "Jeu de données des primes LAMal par commune et canton suisse, avec évolution historique et comparaison par tranche d'âge."
 }
 },
 "Ristorni fiscali del Cantone Ticino, anno fiscale 2025": {
 en: {
 name: "Canton Ticino tax compensation to Italy, tax year 2025",
 description: "Amount of the tax compensation that Canton Ticino pays for tax year 2025, announced by the Lombardy Region on 18 December 2026."
 },
 de: {
 name: "Ausgleichszahlung des Kantons Tessin an Italien, Steuerjahr 2025",
 description: "Betrag der Ausgleichszahlung des Kantons Tessin für das Steuerjahr 2025, mitgeteilt von der Region Lombardei am 18. Dezember 2026."
 },
 fr: {
 name: "Compensation fiscale du canton du Tessin à l’Italie, année fiscale 2025",
 description: "Montant de la compensation fiscale que le canton du Tessin verse pour l’année fiscale 2025, communiqué par la Région Lombardie le 18 décembre 2026."
 }
 }
};

// ─── Helpers ───────────────────────────────────────────────────────────

function setInLanguageIfPresent(
 obj: Record<string, any>,
 locale: SupportedLocale
): void {
 if (typeof obj.inLanguage === 'string' && obj.inLanguage.length > 0) {
 obj.inLanguage = locale;
 }
}

function translateCountryNamesInPlace(
 areaServed: unknown,
 locale: SupportedLocale
): void {
 if (!Array.isArray(areaServed)) return;
 for (const area of areaServed) {
 if (!area || typeof area !== 'object') continue;
 const rec = area as Record<string, any>;
 if (rec['@type'] !== 'Country') continue;
 const name = typeof rec.name === 'string' ? rec.name : undefined;
 if (!name) continue;
 const mapped = COUNTRY_NAME_TRANSLATIONS[name];
 if (mapped) rec.name = mapped[locale];
 }
}

// ─── Translator functions ──────────────────────────────────────────────

/**
 * Translate a WebApplication schema object in place.
 * Fields: name, description. Leaves applicationCategory/operatingSystem
 * alone (they are typically schema.org enums or brand-neutral strings).
 */
export function translateWebApplication(
 obj: Record<string, any>,
 locale: SupportedLocale
): void {
 const italianName = typeof obj.name === 'string' ? obj.name : undefined;
 if (italianName) {
 const entry = WEB_APPLICATION_TRANSLATIONS[italianName];
 const tr = entry?.[locale];
 if (tr?.name) obj.name = tr.name;
 if (tr?.description && typeof obj.description === 'string') {
 obj.description = tr.description;
 }
 }
 setInLanguageIfPresent(obj, locale);
}

/**
 * Translate an Organization schema object in place.
 * The brand name ("Frontaliere Ticino", "UBS", etc.) stays, but description,
 * slogan, knowsAbout, and areaServed.name are translated.
 * Also handles the generic "Opinione comune" placeholder used for
 * ClaimReview attribution.
 */
export function translateOrganization(
 obj: Record<string, any>,
 locale: SupportedLocale
): void {
 // `#organization` is one graph entity shared by every locale. Translating
 // its description, knowsAbout, areaServed, or inLanguage in place creates
 // conflicting definitions for the same @id (the crawler reports one value
 // per locale). Locale-specific copy belongs to page-local organizations;
 // keep the canonical publisher node byte-stable instead.
 if (obj['@id'] === ORGANIZATION_ID) return;

 const name = typeof obj.name === 'string' ? obj.name : undefined;
 if (name) {
 const entry = ORGANIZATION_TRANSLATIONS[name];
 const tr = entry?.[locale];
 if (tr) {
 // Only "Opinione comune" mutates the name itself (it's a label, not a brand).
 if (name === "Opinione comune" && tr.description) {
 obj.name = tr.description;
 } else if (tr.description && typeof obj.description === 'string') {
 obj.description = tr.description;
 }
 if (tr.slogan && typeof obj.slogan === 'string') obj.slogan = tr.slogan;
 if (tr.knowsAbout && Array.isArray(obj.knowsAbout)) {
 obj.knowsAbout = tr.knowsAbout;
 }
 }
 // SECO creator — translate its "name" field even though the acronym stays.
 if (name === "SECO — Segreteria di Stato dell'economia" && tr?.description) {
 obj.name = tr.description;
 }
 }
 translateCountryNamesInPlace(obj.areaServed, locale);
 setInLanguageIfPresent(obj, locale);
}

/**
 * Translate a Review schema object in place.
 * Fields: reviewBody (keyed by Italian source), name (if present).
 * Also recurses into itemReviewed when itemReviewed["@type"] has a
 * registered translator (delegation deliberately avoided to keep the
 * dispatcher as the single source of truth — callers should flatten first).
 */
export function translateReview(
 obj: Record<string, any>,
 locale: SupportedLocale
): void {
 const body = typeof obj.reviewBody === 'string' ? obj.reviewBody : undefined;
 if (body) {
 const tr = REVIEW_BODY_TRANSLATIONS[body]?.[locale];
 if (tr) obj.reviewBody = tr;
 }
 // Translate nested itemReviewed (typically a WebApplication).
 if (obj.itemReviewed && typeof obj.itemReviewed === 'object' && !Array.isArray(obj.itemReviewed)) {
 const nested = obj.itemReviewed as Record<string, any>;
 if (nested['@type'] === 'WebApplication') {
 translateWebApplication(nested, locale);
 }
 }
 setInLanguageIfPresent(obj, locale);
}

/**
 * Translate a ClaimReview schema object in place.
 * Fields: claimReviewed, reviewBody (if present), reviewRating.alternateName,
 * nested itemReviewed.author (e.g. "Opinione comune" → localised).
 */
export function translateClaimReview(
 obj: Record<string, any>,
 locale: SupportedLocale
): void {
 const claim = typeof obj.claimReviewed === 'string' ? obj.claimReviewed : undefined;
 if (claim) {
 const tr = CLAIM_REVIEWED_TRANSLATIONS[claim]?.[locale];
 if (tr) obj.claimReviewed = tr;
 }
 if (typeof obj.reviewBody === 'string') {
 const trBody = REVIEW_BODY_TRANSLATIONS[obj.reviewBody]?.[locale];
 if (trBody) obj.reviewBody = trBody;
 }
 // reviewRating.alternateName (verdict label).
 if (obj.reviewRating && typeof obj.reviewRating === 'object' && !Array.isArray(obj.reviewRating)) {
 const rating = obj.reviewRating as Record<string, any>;
 if (typeof rating.alternateName === 'string') {
 const trVerdict = CLAIM_RATING_ALTERNATE_NAME_TRANSLATIONS[rating.alternateName]?.[locale];
 if (trVerdict) rating.alternateName = trVerdict;
 }
 }
 // itemReviewed is typically { "@type": "Claim", "author": { "@type": "Organization", "name": "Opinione comune" } }.
 if (obj.itemReviewed && typeof obj.itemReviewed === 'object' && !Array.isArray(obj.itemReviewed)) {
 const item = obj.itemReviewed as Record<string, any>;
 if (item.author && typeof item.author === 'object' && !Array.isArray(item.author)) {
 translateOrganization(item.author as Record<string, any>, locale);
 }
 }
 setInLanguageIfPresent(obj, locale);
}

/**
 * Translate a Dataset schema object in place.
 * Fields: name, description, keywords. Also recurses into creator
 * (Organization).
 */
export function translateDataset(
 obj: Record<string, any>,
 locale: SupportedLocale
): void {
 if (obj.license === dataLicenceUrl('it')) obj.license = dataLicenceUrl(locale);
 const name = typeof obj.name === 'string' ? obj.name : undefined;
 if (name) {
 const entry = DATASET_TRANSLATIONS[name];
 const tr = entry?.[locale];
 if (tr?.name) obj.name = tr.name;
 if (tr?.description && typeof obj.description === 'string') {
 obj.description = tr.description;
 }
 if (tr?.keywords && typeof obj.keywords === 'string') {
 obj.keywords = tr.keywords;
 }
 }
 // Translate nested creator (Organization).
 if (obj.creator && typeof obj.creator === 'object' && !Array.isArray(obj.creator)) {
 const creator = obj.creator as Record<string, any>;
 if (creator['@type'] === 'Organization') {
 translateOrganization(creator, locale);
 }
 }
 setInLanguageIfPresent(obj, locale);
}
