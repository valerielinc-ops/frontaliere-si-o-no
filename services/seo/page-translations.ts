import { METHODOLOGY_COPY } from '../editorialMethodology';
import { DISCLOSURE_ROUTE_CONTRACT } from '../../packages/articles/engine/shared/aiDisclosure';
// Page-level structured data translations for CollectionPage, ItemList, WebPage,
// AboutPage and ContactPage schemas rendered on localized pages.
//
// Each translator mirrors the pattern established by ./howto-translations and
// ./faq-translations: lookup by Italian "name" -> { en, de, fr } translation,
// mutate the clone in place, silent fallback if no translation exists.
//
// Used by the ./schema-translators dispatcher (which in turn is called from
// services/seoService.ts and build-plugins/staticPagesPlugin.ts).

type Lang = 'en' | 'de' | 'fr';

interface BasicSchemaTranslation {
 name: string;
 description?: string;
}

type BasicLocaleMap = Record<string, { en: BasicSchemaTranslation; de: BasicSchemaTranslation; fr: BasicSchemaTranslation }>;

interface ItemListTranslation {
 name: string;
 description?: string;
 /** Translations of `itemListElement[].name` keyed by Italian child name. */
 children?: Record<string, { en: string; de: string; fr: string }>;
}

type ItemListLocaleMap = Record<string, { en: ItemListTranslation; de: ItemListTranslation; fr: ItemListTranslation }>;

// ───────────────────────────────────────────────────────────────────────────
// CollectionPage translations
// ───────────────────────────────────────────────────────────────────────────

export const COLLECTION_PAGE_TRANSLATIONS: BasicLocaleMap = {
 "Comuni Italiani di Frontiera": {
 en: { name: "Italian Border Municipalities", description: "List of Italian municipalities in the border zone with Switzerland" },
 de: { name: "Italienische Grenzgemeinden", description: "Liste der italienischen Gemeinden im Grenzgebiet zur Schweiz" },
 fr: { name: "Communes frontalières italiennes", description: "Liste des communes italiennes dans la zone frontalière avec la Suisse" }
 },
 "Comparatori Servizi Frontalieri": {
 en: { name: "Cross-Border Worker Service Comparators", description: "Comparison tools for essential services for cross-border workers" },
 de: { name: "Vergleichstools für Grenzgängerdienste", description: "Vergleichstools für wesentliche Dienstleistungen für Grenzgänger" },
 fr: { name: "Comparateurs de services pour frontaliers", description: "Outils de comparaison des services essentiels pour les frontaliers" }
 },
 "Calcolatore Stipendio Frontaliere": {
 en: { name: "Cross-Border Worker Salary Calculator", description: "Collection of calculation tools for cross-border workers Switzerland-Italy" },
 de: { name: "Grenzgänger-Gehaltsrechner", description: "Sammlung von Berechnungstools für Grenzgänger Schweiz-Italien" },
 fr: { name: "Calculateur de salaire frontalier", description: "Collection d'outils de calcul pour les frontaliers Suisse-Italie" }
 },
 "Guida Frontaliere Svizzera-Italia": {
 en: { name: "Cross-Border Worker Guide Switzerland-Italy", description: "Complete guide for cross-border workers between Switzerland and Italy" },
 de: { name: "Grenzgänger-Leitfaden Schweiz-Italien", description: "Umfassender Leitfaden für Grenzgänger zwischen der Schweiz und Italien" },
 fr: { name: "Guide du frontalier Suisse-Italie", description: "Guide complet pour les frontaliers entre la Suisse et l'Italie" }
 },
 "Fisco e Previdenza Frontalieri": {
 en: { name: "Cross-Border Worker Tax and Pension", description: "Tools and guides on tax and pensions for cross-border workers Switzerland-Italy" },
 de: { name: "Steuern und Vorsorge für Grenzgänger", description: "Tools und Leitfäden zu Steuern und Vorsorge für Grenzgänger Schweiz-Italien" },
 fr: { name: "Fiscalité et prévoyance pour frontaliers", description: "Outils et guides sur la fiscalité et la prévoyance pour frontaliers Suisse-Italie" }
 },
 "Vita in Ticino per Frontalieri": {
 en: { name: "Life in Ticino for Cross-Border Workers", description: "Guides and tools on daily life in Ticino for cross-border workers" },
 de: { name: "Leben im Tessin für Grenzgänger", description: "Leitfäden und Tools zum Alltag im Tessin für Grenzgänger" },
 fr: { name: "Vivre au Tessin pour les frontaliers", description: "Guides et outils sur la vie quotidienne au Tessin pour les frontaliers" }
 },
 "Aziende che assumono in Ticino": {
 en: { name: "Companies hiring in Ticino", description: "The employers with the most open job ads in Ticino, the number of companies by district and pay by sector" },
 de: { name: "Firmen im Tessin, die einstellen", description: "Die Arbeitgeber mit den meisten offenen Stellen im Tessin, die Zahl der Firmen je Bezirk und die Löhne nach Branche" },
 fr: { name: "Entreprises qui recrutent au Tessin", description: "Les employeurs avec le plus d’offres ouvertes au Tessin, le nombre d’entreprises par district et les salaires par secteur" }
 },
 "Offerte di Lavoro in Ticino": {
 en: { name: "Job Offers in Ticino", description: "Job board with up-to-date offers for cross-border workers in Ticino. Positions in various sectors: technology, finance, pharmaceutical, healthcare, industry." },
 de: { name: "Stellenangebote im Tessin", description: "Stellenbörse mit aktuellen Angeboten für Grenzgänger im Tessin. Positionen in verschiedenen Branchen: Technologie, Finanzen, Pharmazie, Gesundheitswesen, Industrie." },
 fr: { name: "Offres d'emploi au Tessin", description: "Plateforme de recrutement avec des offres à jour pour les frontaliers au Tessin. Postes dans divers secteurs: technologie, finance, pharmaceutique, santé, industrie." }
 },
 "Dialetto Ticinese — Espressioni e Proverbi": {
 en: { name: "Ticinese Dialect — Expressions and Proverbs", description: "Collection of 64 expressions, proverbs and words from the Ticinese dialect for cross-border workers" },
 de: { name: "Tessiner Dialekt — Ausdrücke und Sprichwörter", description: "Sammlung von 64 Ausdrücken, Sprichwörtern und Wörtern aus dem Tessiner Dialekt für Grenzgänger" },
 fr: { name: "Dialecte tessinois — Expressions et proverbes", description: "Collection de 64 expressions, proverbes et mots du dialecte tessinois pour les frontaliers" }
 },
 "Mappa del Sito — Frontaliere Ticino": {
 en: { name: "Sitemap — Frontaliere Ticino", description: "Complete index of all tools, calculators, guides and resources for cross-border workers Switzerland-Italy." },
 de: { name: "Sitemap — Frontaliere Ticino", description: "Vollständiges Verzeichnis aller Tools, Rechner, Leitfäden und Ressourcen für Grenzgänger Schweiz-Italien." },
 fr: { name: "Plan du site — Frontaliere Ticino", description: "Index complet de tous les outils, calculateurs, guides et ressources pour frontaliers Suisse-Italie." }
 },
 "Servizi Partner per Frontalieri": {
 en: { name: "Partner Services for Cross-Border Workers", description: "Collection of professional services selected for cross-border workers" },
 de: { name: "Partnerdienstleistungen für Grenzgänger", description: "Auswahl professioneller Dienstleistungen für Grenzgänger" },
 fr: { name: "Services partenaires pour frontaliers", description: "Sélection de services professionnels pour les frontaliers" }
 },
 "Articoli per Frontalieri": {
 en: { name: "Articles for Cross-Border Workers", description: "Collection of practical articles and guides for cross-border workers Switzerland-Italy" },
 de: { name: "Artikel für Grenzgänger", description: "Sammlung praktischer Artikel und Leitfäden für Grenzgänger Schweiz-Italien" },
 fr: { name: "Articles pour frontaliers", description: "Collection d'articles et guides pratiques pour frontaliers Suisse-Italie" }
 },
 "Sindacati per Frontalieri in Svizzera": {
 en: { name: "Unions for Cross-Border Workers in Switzerland", description: "Guide to the main Swiss unions for cross-border workers: UNIA, Syndicom, SEV, OCST. Costs, services and Ticino contacts." },
 de: { name: "Gewerkschaften für Grenzgänger in der Schweiz", description: "Leitfaden zu den wichtigsten Schweizer Gewerkschaften für Grenzgänger: UNIA, Syndicom, SEV, OCST. Kosten, Leistungen und Tessiner Kontakte." },
 fr: { name: "Syndicats pour les frontaliers en Suisse", description: "Guide des principaux syndicats suisses pour les frontaliers: UNIA, Syndicom, SEV, OCST. Coûts, services et contacts au Tessin." }
 }
};

// ───────────────────────────────────────────────────────────────────────────
// ItemList translations (with nested child element translations)
// ───────────────────────────────────────────────────────────────────────────

export const ITEM_LIST_TRANSLATIONS: ItemListLocaleMap = {
 "Strumenti di confronto frontalieri": {
 en: {
 name: "Cross-border worker comparison tools",
 children: {
 "Cambio Valuta CHF/EUR": { en: "CHF/EUR Currency Exchange", de: "CHF/EUR Währungstausch", fr: "Change CHF/EUR" },
 "Operatori Mobili": { en: "Mobile Operators", de: "Mobilfunkanbieter", fr: "Opérateurs mobiles" },
 "Assicurazioni Sanitarie LAMal": { en: "LAMal Health Insurance", de: "LAMal Krankenversicherungen", fr: "Assurance maladie LAMal" },
 "Confronto Banche CH-IT": { en: "CH-IT Bank Comparison", de: "Bankenvergleich CH-IT", fr: "Comparaison banques CH-IT" },
 "Spesa Transfrontaliera": { en: "Cross-Border Shopping", de: "Grenzüberschreitender Einkauf", fr: "Courses transfrontalières" },
 "Costo della Vita": { en: "Cost of Living", de: "Lebenshaltungskosten", fr: "Coût de la vie" },
 "Confronto Offerte Lavoro": { en: "Job Offer Comparison", de: "Vergleich von Stellenangeboten", fr: "Comparaison d'offres d'emploi" },
 "Bonus Ristrutturazione": { en: "Renovation Bonus", de: "Renovierungsbonus", fr: "Bonus de rénovation" }
 }
 },
 de: { name: "Vergleichstools für Grenzgänger", children: {} },
 fr: { name: "Outils de comparaison pour frontaliers", children: {} }
 },
 "Strumenti di calcolo frontalieri": {
 en: {
 name: "Cross-border worker calculation tools",
 children: {
 "Confronto RAL CH-IT": { en: "CH-IT Gross Salary Comparison", de: "Bruttolohnvergleich CH-IT", fr: "Comparaison salaire brut CH-IT" },
 "Simula Busta Paga": { en: "Pay Slip Simulator", de: "Lohnabrechnung simulieren", fr: "Simulateur de fiche de paie" },
 "Stima Bonus": { en: "Bonus Estimate", de: "Bonus-Schätzung", fr: "Estimation du bonus" },
 "Congedo Parentale": { en: "Parental Leave", de: "Elternurlaub", fr: "Congé parental" },
 "Permesso G vs B": { en: "G Permit vs B Permit", de: "G-Bewilligung vs B-Bewilligung", fr: "Permis G vs B" },
 "What-If Simulator": { en: "What-If Simulator", de: "Was-wäre-wenn-Simulator", fr: "Simulateur Que se passerait-il" },
 "Cambio Residenza": { en: "Residence Change", de: "Wohnsitzwechsel", fr: "Changement de résidence" },
 "Quanto Guadagneresti": { en: "How Much Would You Earn", de: "Wie viel würden Sie verdienen", fr: "Combien gagneriez-vous" }
 }
 },
 de: { name: "Berechnungstools für Grenzgänger", children: {} },
 fr: { name: "Outils de calcul pour frontaliers", children: {} }
 },
 "Guide per frontalieri": {
 en: {
 name: "Cross-border worker guides",
 children: {
 "Permessi di Lavoro G e B": { en: "G and B Work Permits", de: "Arbeitsbewilligungen G und B", fr: "Permis de travail G et B" },
 "Tempi Attesa Dogana": { en: "Customs Waiting Times", de: "Wartezeiten am Zoll", fr: "Temps d'attente a la douane" },
 "Primo Giorno di Lavoro": { en: "First Day at Work", de: "Erster Arbeitstag", fr: "Premier jour de travail" },
 "Trasferire Auto in Svizzera": { en: "Transferring Your Car to Switzerland", de: "Auto in die Schweiz überführen", fr: "Transférer votre voiture en Suisse" },
 "Disoccupazione Transfrontaliera": { en: "Cross-Border Unemployment", de: "Grenzüberschreitende Arbeitslosigkeit", fr: "Chômage transfrontalier" },
 "Mappa Comuni di Frontiera": { en: "Border Municipalities Map", de: "Karte der Grenzgemeinden", fr: "Carte des communes frontalières" },
 "Costo Auto Pendolare": { en: "Commuter Car Cost", de: "Kosten für Pendlerauto", fr: "Coût de la voiture pour navetteurs" }
 }
 },
 de: { name: "Leitfäden für Grenzgänger", children: {} },
 fr: { name: "Guides pour frontaliers", children: {} }
 },
 "Strumenti fiscali e previdenziali": {
 en: {
 name: "Tax and pension tools",
 children: {
 "Dichiarazione Redditi": { en: "Income Tax Return", de: "Steuererklärung", fr: "Déclaration de revenus" },
 "Ristorni Fiscali": { en: "Tax Refunds (Ristorni)", de: "Steuerrückerstattungen (Ristorni)", fr: "Rétrocessions fiscales (ristorni)" },
 "Calendario Scadenze": { en: "Tax Deadlines Calendar", de: "Steuertermine-Kalender", fr: "Calendrier des échéances fiscales" },
 "Pianificatore Pensione AVS/LPP": { en: "AVS/LPP Pension Planner", de: "AHV/BVG-Rentenplaner", fr: "Planificateur de retraite AVS/LPP" },
 "Simulatore Terzo Pilastro 3a": { en: "Pillar 3a Simulator", de: "Säule-3a-Simulator", fr: "Simulateur troisième pilier 3a" },
 "Quiz Fiscale": { en: "Tax Quiz", de: "Steuerquiz", fr: "Quiz fiscal" },
 "Festività Ticino": { en: "Ticino Public Holidays", de: "Tessiner Feiertage", fr: "Jours fériés du Tessin" },
 "Credito d'Imposta": { en: "Tax Credit", de: "Steuergutschrift", fr: "Crédit d'impôt" }
 }
 },
 de: { name: "Steuer- und Vorsorgetools", children: {} },
 fr: { name: "Outils fiscaux et de prévoyance", children: {} }
 },
 "Strumenti collegati imposta alla fonte Ticino 2026": {
 en: {
 name: "Related tools for Ticino withholding tax 2026",
 children: {
 "Simulatore netto frontalieri": { en: "Cross-border worker net salary simulator", de: "Netto-Simulator für Grenzgänger", fr: "Simulateur net pour frontaliers" },
 "Simula busta paga": { en: "Pay slip simulator", de: "Lohnabrechnung simulieren", fr: "Simulateur de fiche de paie" },
 "Credito d'imposta": { en: "Tax credit", de: "Steuergutschrift", fr: "Crédit d'impôt" },
 "Dichiarazione fiscale svizzera": { en: "Swiss tax return", de: "Schweizer Steuererklärung", fr: "Déclaration fiscale suisse" }
 }
 },
 de: { name: "Verbundene Tools zur Quellensteuer Tessin 2026", children: {} },
 fr: { name: "Outils liés à l'impôt à la source Tessin 2026", children: {} }
 },
 "Guide vita in Ticino": {
 en: {
 name: "Life in Ticino guides",
 children: {
 "Trasporti Frontalieri": { en: "Cross-Border Worker Transport", de: "Verkehr für Grenzgänger", fr: "Transports pour frontaliers" },
 "Vivere in Svizzera": { en: "Living in Switzerland", de: "Leben in der Schweiz", fr: "Vivre en Suisse" },
 "Vivere in Italia": { en: "Living in Italy", de: "Leben in Italien", fr: "Vivre en Italie" },
 "Aziende Svizzera Italiana": { en: "Italian-Swiss Companies", de: "Italienischsprachige Schweizer Unternehmen", fr: "Entreprises de Suisse italienne" },
 "Scuole Svizzera Italiana": { en: "Italian-Swiss Schools", de: "Italienischsprachige Schweizer Schulen", fr: "Écoles de Suisse italienne" },
 "Attrazioni Ticino": { en: "Ticino Attractions", de: "Tessiner Attraktionen", fr: "Attractions du Tessin" },
 "Confronta Asili Nido": { en: "Compare Nurseries", de: "Kitas vergleichen", fr: "Comparer les crèches" },
 "Comuni di Frontiera": { en: "Border Municipalities", de: "Grenzgemeinden", fr: "Communes frontalières" }
 }
 },
 de: { name: "Leitfäden zum Leben im Tessin", children: {} },
 fr: { name: "Guides sur la vie au Tessin", children: {} }
 },
 "Comuni Italiani di Frontiera": {
 en: { name: "Italian Border Municipalities", description: "List of Italian municipalities in the border zone with Switzerland" },
 de: { name: "Italienische Grenzgemeinden", description: "Liste der italienischen Gemeinden im Grenzgebiet zur Schweiz" },
 fr: { name: "Communes frontalières italiennes", description: "Liste des communes italiennes dans la zone frontalière avec la Suisse" }
 },
 "Scuole in Ticino per Frontalieri": {
 en: { name: "Schools in Ticino for Cross-Border Workers", description: "Complete list of schools in Canton Ticino: nurseries, kindergartens, primary, middle and secondary schools" },
 de: { name: "Schulen im Tessin für Grenzgänger", description: "Vollständige Liste der Schulen im Kanton Tessin: Kitas, Kindergärten, Primar-, Sekundar- und Mittelschulen" },
 fr: { name: "Écoles au Tessin pour frontaliers", description: "Liste complète des écoles du Canton Tessin: crèches, écoles enfantines, primaires, moyennes et secondaires" }
 },
 "Servizi Dashboard Mattutino": {
 en: {
 name: "Morning Dashboard Services",
 children: {
 "Meteo in tempo reale Lugano e Como": { en: "Real-time weather Lugano and Como", de: "Echtzeitwetter Lugano und Como", fr: "Météo en temps réel Lugano et Como" },
 "Traffico valichi di frontiera": { en: "Border crossing traffic", de: "Grenzübergangsverkehr", fr: "Trafic aux postes frontières" },
 "Tasso di cambio CHF-EUR": { en: "CHF-EUR exchange rate", de: "CHF-EUR-Wechselkurs", fr: "Taux de change CHF-EUR" }
 }
 },
 de: { name: "Dienste des Morgen-Dashboards", children: {} },
 fr: { name: "Services du tableau de bord du matin", children: {} }
 },
 "Offerte di Lavoro in Canton Ticino": {
 en: {
 name: "Job offers in Canton Ticino",
 description: "Up-to-date list of job offers in Canton Ticino for Italian cross-border workers",
 children: {
 "Lavoro Lugano": { en: "Jobs in Lugano", de: "Jobs in Lugano", fr: "Emplois a Lugano" },
 "Lavoro Mendrisio": { en: "Jobs in Mendrisio", de: "Jobs in Mendrisio", fr: "Emplois a Mendrisio" },
 "Lavoro Bellinzona": { en: "Jobs in Bellinzona", de: "Jobs in Bellinzona", fr: "Emplois a Bellinzona" },
 "Lavoro Locarno": { en: "Jobs in Locarno", de: "Jobs in Locarno", fr: "Emplois a Locarno" },
 "Lavoro Chiasso": { en: "Jobs in Chiasso", de: "Jobs in Chiasso", fr: "Emplois a Chiasso" }
 }
 },
 de: { name: "Stellenangebote im Kanton Tessin", description: "Aktuelle Liste von Stellenangeboten im Kanton Tessin für italienische Grenzgänger", children: {} },
 fr: { name: "Offres d'emploi au Canton Tessin", description: "Liste à jour des offres d'emploi au Canton Tessin pour les frontaliers italiens", children: {} }
 },
 "Asili Nido nel Canton Ticino": {
 en: { name: "Nurseries in Canton Ticino", description: "List of nurseries in Canton Ticino with costs, schedules and availability" },
 de: { name: "Kitas im Kanton Tessin", description: "Liste der Kitas im Kanton Tessin mit Kosten, Öffnungszeiten und Verfügbarkeit" },
 fr: { name: "Crèches au Canton Tessin", description: "Liste des crèches au Canton Tessin avec coûts, horaires et disponibilité" }
 },
 "Articoli Frontaliere": {
 en: { name: "Cross-Border Worker Articles" },
 de: { name: "Grenzgänger-Artikel" },
 fr: { name: "Articles pour frontaliers" }
 }
};

// ───────────────────────────────────────────────────────────────────────────
// WebPage translations
// ───────────────────────────────────────────────────────────────────────────

export const WEB_PAGE_TRANSLATIONS: BasicLocaleMap = {
 "Aliquote imposta alla fonte Ticino 2026": {
 en: { name: "Ticino Withholding Tax Rates 2026", description: "Practical guide to tables A, B, C and H of Ticino for cross-border workers with tax rate examples, FAQ and links to fiscal simulators." },
 de: { name: "Quellensteuertarife Tessin 2026", description: "Praktischer Leitfaden zu den Tarifen A, B, C und H des Tessins für Grenzgänger mit Tarifbeispielen, FAQ und Links zu Steuersimulatoren." },
 fr: { name: "Taux d'impôt à la source Tessin 2026", description: "Guide pratique des barèmes A, B, C et H du Tessin pour frontaliers avec exemples, FAQ et liens vers les simulateurs fiscaux." }
 },
 "Statistiche frontalieri e osservatorio lavoro Ticino 2026": {
 en: { name: "Cross-Border Worker Statistics and Ticino Job Observatory 2026", description: "Statistical data on cross-border workers and Ticino job board observatory with companies, locations and offer trends" },
 de: { name: "Grenzgängerstatistiken und Tessiner Arbeitsmarktbeobachtung 2026", description: "Statistische Daten zu Grenzgängern und Beobachtungsstelle der Tessiner Stellenbörse mit Unternehmen, Standorten und Stellentrends" },
 fr: { name: "Statistiques des frontaliers et observatoire du travail Tessin 2026", description: "Données statistiques sur les frontaliers et observatoire de la plateforme d'emploi du Tessin avec entreprises, localités et tendances des offres" }
 },
 "Aiutaci a Migliorare - Segnalazioni e Suggerimenti": {
 en: { name: "Help Us Improve - Reports and Suggestions", description: "Report bugs and suggest features for the Switzerland-Italy cross-border worker tax simulator on GitHub" },
 de: { name: "Helfen Sie uns, besser zu werden - Meldungen und Vorschläge", description: "Melden Sie Fehler und schlagen Sie Funktionen für den Grenzgänger-Steuersimulator Schweiz-Italien auf GitHub vor" },
 fr: { name: "Aidez-nous à nous améliorer - Signalements et suggestions", description: "Signalez des bugs et suggérez des fonctionnalités pour le simulateur fiscal frontaliers Suisse-Italie sur GitHub" }
 },
 "Newsletter Frontalieri": {
 en: { name: "Cross-Border Worker Newsletter", description: "Weekly newsletter for cross-border workers with CHF/EUR exchange rate, border traffic and tax news" },
 de: { name: "Grenzgänger-Newsletter", description: "Wöchentlicher Newsletter für Grenzgänger mit CHF/EUR-Wechselkurs, Grenzverkehr und Steuernachrichten" },
 fr: { name: "Newsletter frontaliers", description: "Newsletter hebdomadaire pour les frontaliers avec taux de change CHF/EUR, trafic aux frontières et actualités fiscales" }
 },
 "Previsioni Meteo Lugano e Como per Frontalieri": {
 en: { name: "Weather Forecast Lugano and Como for Cross-Border Workers", description: "Real-time weather forecasts for Lugano (CH) and Como (IT): temperature, humidity, wind, sunrise and sunset" },
 de: { name: "Wettervorhersage Lugano und Como für Grenzgänger", description: "Echtzeit-Wettervorhersagen für Lugano (CH) und Como (IT): Temperatur, Luftfeuchtigkeit, Wind, Sonnenauf- und -untergang" },
 fr: { name: "Prévisions météo Lugano et Como pour frontaliers", description: "Prévisions météo en temps réel pour Lugano (CH) et Como (IT): température, humidité, vent, lever et coucher du soleil" }
 },
 "Community Frontalieri": {
 en: { name: "Cross-Border Worker Community", description: "Cross-border worker community forum: questions and answers on taxes, permits, insurance" },
 de: { name: "Grenzgänger-Community", description: "Community-Forum für Grenzgänger: Fragen und Antworten zu Steuern, Bewilligungen, Versicherungen" },
 fr: { name: "Communauté des frontaliers", description: "Forum de la communauté des frontaliers: questions et réponses sur taxes, permis, assurances" }
 },
 "Digest Settimanale Frontaliere": {
 en: { name: "Cross-Border Worker Weekly Digest", description: "Weekly digest with essential information for cross-border workers: exchange rate, articles, tools and job offers." },
 de: { name: "Wöchentliche Grenzgänger-Zusammenfassung", description: "Wöchentliche Zusammenfassung mit wesentlichen Informationen für Grenzgänger: Wechselkurs, Artikel, Tools und Stellenangebote." },
 fr: { name: "Digest hebdomadaire frontalier", description: "Digest hebdomadaire avec informations essentielles pour les frontaliers: taux de change, articles, outils et offres d'emploi." }
 },
 "Strumento della Settimana per Frontalieri": {
 en: { name: "Tool of the Week for Cross-Border Workers", description: "Every week a different tool for cross-border workers: salary calculators, insurance comparators, pension simulators and more." },
 de: { name: "Tool der Woche für Grenzgänger", description: "Jede Woche ein anderes Tool für Grenzgänger: Gehaltsrechner, Versicherungsvergleiche, Rentensimulatoren und mehr." },
 fr: { name: "Outil de la semaine pour frontaliers", description: "Chaque semaine un outil different pour les frontaliers: calculateurs de salaire, comparateurs d'assurance, simulateurs de retraite et plus." }
 },
 "Gamification Frontaliere": {
 en: { name: "Cross-Border Worker Gamification", description: "Gamification system with levels, goals and XP points for cross-border workers" },
 de: { name: "Grenzgänger-Gamification", description: "Gamification-System mit Leveln, Zielen und XP-Punkten für Grenzgänger" },
 fr: { name: "Gamification pour frontaliers", description: "Système de gamification avec niveaux, objectifs et points XP pour frontaliers" }
 },
 "Privacy Policy": {
 en: { name: "Privacy Policy", description: "Privacy policy of Frontaliere Ticino" },
 de: { name: "Datenschutzerklärung", description: "Datenschutzerklärung von Frontaliere Ticino" },
 fr: { name: "Politique de confidentialité", description: "Politique de confidentialité de Frontaliere Ticino" }
 },
 "Termini di Servizio": {
 en: { name: "Terms of Service", description: "Terms and conditions of use of Frontaliere Ticino" },
 de: { name: "Nutzungsbedingungen", description: "Nutzungsbedingungen von Frontaliere Ticino" },
 fr: { name: "Conditions d'utilisation", description: "Conditions generales d'utilisation de Frontaliere Ticino" }
 },
 "Benvenuto Frontaliere": {
 en: { name: "Welcome Cross-Border Worker", description: "Welcome page for new subscribers to the Frontaliere Ticino newsletter" },
 de: { name: "Willkommen Grenzgänger", description: "Willkommensseite für neue Abonnenten des Frontaliere Ticino Newsletters" },
 fr: { name: "Bienvenue frontalier", description: "Page de bienvenue pour les nouveaux abonnés à la newsletter de Frontaliere Ticino" }
 },
 "Eliminazione Dati Personali": {
 en: { name: "Personal Data Deletion", description: "Procedure to request deletion of personal data" },
 de: { name: "Löschung personenbezogener Daten", description: "Verfahren zur Beantragung der Löschung personenbezogener Daten" },
 fr: { name: "Suppression des données personnelles", description: "Procédure pour demander la suppression des données personnelles" }
 },
 "Stato dei Servizi API": {
 en: { name: "API Services Status", description: "Real-time status of the API services used by Frontaliere Ticino" },
 de: { name: "Status der API-Dienste", description: "Echtzeitstatus der von Frontaliere Ticino verwendeten API-Dienste" },
 fr: { name: "Statut des services API", description: "Statut en temps réel des services API utilisés par Frontaliere Ticino" }
 },
 "Privacy Policy — Frontaliere Ticino": {
 en: { name: "Privacy Policy — Frontaliere Ticino", description: "Privacy policy of Frontaliere Ticino" },
 de: { name: "Datenschutzerklärung — Frontaliere Ticino", description: "Datenschutzerklärung von Frontaliere Ticino" },
 fr: { name: "Politique de confidentialité — Frontaliere Ticino", description: "Politique de confidentialité de Frontaliere Ticino" }
 }
};

// ───────────────────────────────────────────────────────────────────────────
// AboutPage translations
// ───────────────────────────────────────────────────────────────────────────

export const ABOUT_PAGE_TRANSLATIONS: BasicLocaleMap = {
 "Chi Siamo — Frontaliere Ticino": {
 en: { name: "About Us — Frontaliere Ticino", description: "Information platform for Italian cross-border workers in Switzerland" },
 de: { name: "Über uns — Frontaliere Ticino", description: "Informationsplattform für italienische Grenzgänger in der Schweiz" },
 fr: { name: "A propos — Frontaliere Ticino", description: "Plateforme d'information pour les frontaliers italiens en Suisse" }
 },
 "About Us — Frontaliere Ticino": {
 en: { name: "About Us — Frontaliere Ticino", description: "Frontaliere Ticino is the leading platform for Italian cross-border workers in Switzerland" },
 de: { name: "Über uns — Frontaliere Ticino", description: "Frontaliere Ticino ist die führende Plattform für italienische Grenzgänger in der Schweiz" },
 fr: { name: "A propos — Frontaliere Ticino", description: "Frontaliere Ticino est la plateforme de référence pour les frontaliers italiens en Suisse" }
 }
};

// ───────────────────────────────────────────────────────────────────────────
// ContactPage translations
// ───────────────────────────────────────────────────────────────────────────

export const CONTACT_PAGE_TRANSLATIONS: BasicLocaleMap = {
 "Contatti Frontaliere Ticino": {
 en: { name: "Contact Frontaliere Ticino", description: "Contact page for Frontaliere Ticino service" },
 de: { name: "Kontakt Frontaliere Ticino", description: "Kontaktseite für den Frontaliere Ticino Service" },
 fr: { name: "Contact Frontaliere Ticino", description: "Page de contact pour le service Frontaliere Ticino" }
 },
 "Contact Frontaliere Ticino": {
 en: { name: "Contact Frontaliere Ticino", description: "Contact page for Frontaliere Ticino cross-border workers platform" },
 de: { name: "Kontakt Frontaliere Ticino", description: "Kontaktseite der Frontaliere Ticino Grenzgänger-Plattform" },
 fr: { name: "Contact Frontaliere Ticino", description: "Page de contact de la plateforme Frontaliere Ticino pour les frontaliers" }
 }
};

// ───────────────────────────────────────────────────────────────────────────
// Translators
// ───────────────────────────────────────────────────────────────────────────

function applyBasic(
 obj: Record<string, any>,
 table: BasicLocaleMap,
 locale: Lang
): void {
 if (!obj || typeof obj.name !== 'string') return;
 const entry = table[obj.name];
 const translation = entry?.[locale];
 if (!translation) return;
 obj.name = translation.name;
 if (translation.description !== undefined && typeof obj.description === 'string') {
 obj.description = translation.description;
 }
 if (typeof obj.inLanguage === 'string') obj.inLanguage = locale;
}

/**
 * Translate a CollectionPage JSON-LD object in place.
 * Silent fallback: if no translation is found, the object is left in Italian.
 */
export function translateCollectionPage(obj: Record<string, any>, locale: Lang): void {
 applyBasic(obj, COLLECTION_PAGE_TRANSLATIONS, locale);
 // Some CollectionPages embed an ItemList via `mainEntity` — translate it too.
 if (obj && obj.mainEntity && typeof obj.mainEntity === 'object' && obj.mainEntity['@type'] === 'ItemList') {
 translateItemList(obj.mainEntity, locale);
 }
}

/**
 * Translate a WebPage JSON-LD object in place.
 */
export function translateWebPage(obj: Record<string, any>, locale: Lang): void {
 applyBasic(obj, WEB_PAGE_TRANSLATIONS, locale);
}

/**
 * Translate an AboutPage JSON-LD object in place.
 */
export function translateAboutPage(obj: Record<string, any>, locale: Lang): void {
 if (Object.values(METHODOLOGY_COPY).some(copy => copy.title === obj.name) || (typeof obj.url === 'string' && Object.values(DISCLOSURE_ROUTE_CONTRACT).some(path => obj.url === `https://frontaliereticino.ch${path.methodology}`))) {
 const copy = METHODOLOGY_COPY[locale];
 obj.name = copy.title;
 obj.description = copy.description;
 obj.url = `https://frontaliereticino.ch${DISCLOSURE_ROUTE_CONTRACT[locale].methodology}`;
 obj.inLanguage = locale;
 if (obj.about?.['@type'] === 'CreativeWork') obj.about.name = copy.title;
 return;
 }
 applyBasic(obj, ABOUT_PAGE_TRANSLATIONS, locale);
}

/**
 * Translate a ContactPage JSON-LD object in place.
 */
export function translateContactPage(obj: Record<string, any>, locale: Lang): void {
 applyBasic(obj, CONTACT_PAGE_TRANSLATIONS, locale);
}

/**
 * Translate an ItemList JSON-LD object in place, including any child
 * `itemListElement[].name` entries that have a dedicated translation.
 *
 * - Never touches ListItems whose `.name` lives on a nested `.item`
 * (e.g. Organizations, Cities, EducationalOrganizations) — those are
 * proper nouns and must stay intact.
 * - ItemLists without a top-level `name` (anonymous lists embedded in
 * CollectionPages) still get their children translated if we can match
 * the list by shape via parent dispatch; standalone anonymous lists fall
 * back silently.
 */
export function translateItemList(obj: Record<string, any>, locale: Lang): void {
 if (!obj) return;
 const italianName = typeof obj.name === 'string' ? obj.name : undefined;
 const entry = italianName ? ITEM_LIST_TRANSLATIONS[italianName] : undefined;
 const translation = entry?.[locale];

 if (translation) {
 obj.name = translation.name;
 if (translation.description !== undefined && typeof obj.description === 'string') {
 obj.description = translation.description;
 }
 }
 if (typeof obj.inLanguage === 'string') obj.inLanguage = locale;

 if (!Array.isArray(obj.itemListElement)) return;

 // Pick the English child map as the source of child keys (canonical).
 const childMapEn = entry?.en.children;
 if (!childMapEn) return;

 for (const element of obj.itemListElement) {
 if (!element || typeof element !== 'object') continue;
 // Skip elements whose name lives inside a nested `.item` (proper nouns).
 if (element.item && typeof element.item === 'object' && typeof element.item.name === 'string') continue;
 if (typeof element.name !== 'string') continue;
 const childTranslations = childMapEn[element.name];
 if (childTranslations) {
 element.name = childTranslations[locale];
 }
 }
}
