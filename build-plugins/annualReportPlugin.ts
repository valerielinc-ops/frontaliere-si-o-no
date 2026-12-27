/**
 * Data page «Report Frontalieri» — Vite build plugin (Sprint 5.1 / Link Building).
 *
 * Emits a citable static HTML page at:
 *   IT: /report/frontalieri-2026/
 *   EN: /en/report/cross-border-workers-2026/
 *   DE: /de/report/grenzgaenger-2026/
 *   FR: /fr/report/frontaliers-2026/
 *
 * Three series, each with its table and its CSV (see shared/citableData.ts):
 * the weekly Ticino job ads, the waits at the Ticino-Italy crossings, and the
 * official wage median by sector next to the site estimate. A series without
 * rows stops the build: the page never offers an empty download.
 *
 * Emitted artefacts:
 *   - dist/report/.../index.html + flat .html alias (4 locales)
 *   - dist/data/{ticino-job-ads-weekly,ticino-border-waits-30d,jobs-salary-aggregate}.csv
 *   - dist/sitemap-annual-report.xml (patched into master sitemap.xml)
 *   - dist/data/annual-report-link.json (sidecar for cross-plugin linking)
 *
 * It also appends a callout with the link to the job-market hub pages, so it
 * is registered after jobMarketSnapshotPlugin in vite.config.ts.
 *
 * JSON-LD: WebPage + Dataset + BreadcrumbList.
 * Gate: SKIP_ANNUAL_REPORT=1 exits without generating pages.
 */

import path from 'node:path';
import { dataLicenceUrl } from '../services/legal/types';
import fs from 'node:fs';
import type { Plugin } from 'vite';
import { WriteCollector } from './batchWrite';
import {
  BASE_URL,
  countHtmlBodyWords,
  MIN_INDEXABLE_WORDS,
} from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import {
  renderSeoHeroImage,
  seoHeroImageObject,
  seoHeroImageUrl,
  SEO_HERO_WIDTH,
  SEO_HERO_HEIGHT,
  type SeoHeroImageOpts,
} from './shared/seoHeroImage';
import { endOfContentMultiplexHtml } from './lib/adSlotHtml';
import { resolveCantonSection, type CantonLocale } from './shared/cantonSection';
import { renderHreflangTags, type HreflangPaths } from './shared/hreflang';
import {
  HERO_EYEBROW_STYLE,
  H1_STYLE,
  LEDE_STYLE,
  BODY_STYLE,
  H2_STYLE,
  LINK_ACCENT_STYLE,
} from './shared/seoContentTokens';
import { imageObjectLd } from '../services/seo/imageObjectLd';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { buildTitleWithBrand } from './shared/titleSuffix';
import { guardArticleJsonLdDescription } from './shared/safeTruncate';
import { ANNUAL_REPORT_SLUG } from './shared/reportRoutes';
import {
  adReadingRows,
  adsCsv,
  borderCsv,
  csvMetadata,
  DATA_CSV_METADATA,
  borderWaitRows,
  BORDER_MIN_READINGS,
  DATA_CSV,
  loadOfficialWages,
  loadTicinoAds,
  loadTicinoHistory,
  salariesCsv,
  sectorSalaryRows,
  type AdReadingRow,
  type BorderWaitRow,
  type OfficialWages,
  type SectorSalaryRow,
} from './shared/citableData';

// ── Types ─────────────────────────────────────────────────────────

type Locale = 'it' | 'en' | 'de' | 'fr';

const LOCALES: readonly Locale[] = ['it', 'en', 'de', 'fr'] as const;

const LOCALE_PREFIX: Record<Locale, string> = {
  it: '',
  en: '/en',
  de: '/de',
  fr: '/fr',
};

const REPORT_YEAR = 2026;

export const REPORT_SLUG = ANNUAL_REPORT_SLUG;

const OG_LOCALE: Record<Locale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

/** Weekly readings shown on the page; the CSV has them all. */
const ADS_ROWS_ON_PAGE = 12;

interface ReportData {
  ads: AdReadingRow[];
  border: BorderWaitRow[];
  salaries: SectorSalaryRow[];
  wages: OfficialWages | null;
  /** Build date (ISO). */
  generatedAt: string;
}

// ── Helpers ───────────────────────────────────────────────────────

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatNumber(n: number): string {
  return Math.round(n).toLocaleString('de-CH');
}

function formatCHF(n: number): string {
  return `CHF ${formatNumber(n)}`;
}

function formatDay(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(`${locale}-CH`, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${iso}T00:00:00Z`));
}

// ── Localized copy ────────────────────────────────────────────────

interface Copy {
  title: string;
  description: string;
  h1: string;
  kicker: string;
  updatedLabel: string;
  lede: string;
  tileAds: string;
  tileWage: string;
  tileWageUnit: string;
  tileBorder: string;
  tileAdsSource: (readings: number) => string;
  tileWageSource: (employees: string | null) => string;
  tileBorderSource: (readings: string, until: string) => string;
  adsH2: string;
  adsColumns: readonly [string, string, string, string, string];
  notMeasured: string;
  sourcesChanged: string;
  borderH2: string;
  borderColumns: readonly [string, string, string];
  borderCell: (minutes: string, readings: number) => string;
  noReading: string;
  collecting: (readings: number, minimum: number) => string;
  borderPending: (from: string, minimum: number) => string;
  salaryH2: string;
  salaryColumns: (year: number) => readonly [string, string, string];
  notPublished: string;
  limitedNote: string;
  federalNote: string;
  estimateCell: (amount: string, ads: number) => string;
  methodH2: string;
  methodAds: string;
  methodBorder: string;
  methodSalary: (year: number) => string;
  methodSourcesLabel: string;
  csvAds: string;
  csvBorder: string;
  csvSalary: string;
  csvMetadataLabel: string;
  licence: string;
  citationH3: string;
  relatedH2: string;
  relatedLinkReport: string;
  relatedLinkFiscal: string;
  relatedLinkJobs: string;
  relatedCalloutTitle: string;
  relatedCalloutBody: string;
  relatedCalloutCta: string;
  breadcrumbHome: string;
  breadcrumbReport: string;
  sectors: Record<string, string>;
}

const COPY: Record<Locale, Copy> = {
  it: {
    title: buildTitleWithBrand(`Report Frontalieri ${REPORT_YEAR} — Stipendi, annunci e valichi`),
    description: `Dati del Ticino da citare: annunci di lavoro settimana per settimana, attese ai valichi con l’Italia e stipendi per settore. CSV scaricabili.`,
    h1: `Report Frontalieri ${REPORT_YEAR}: stipendi, annunci, valichi`,
    kicker: 'Dati Frontaliere Ticino',
    updatedLabel: 'Aggiornato',
    lede: 'Annunci di lavoro, attese ai valichi e stipendi in Ticino: tre serie con i numeri e i CSV.',
    tileAds: 'Annunci online in Ticino',
    tileWage: 'Mediana ufficiale dei salari in Ticino',
    tileWageUnit: 'al mese',
    tileBorder: 'Valichi con misure, ultimi 30 giorni',
    tileAdsSource: (readings) => `Fonte: annunci del sito · ${readings} letture settimanali`,
    tileWageSource: (employees) => `Fonte: UST/RSS, elaborazione Ustat · settore privato${employees ? ` · ${employees} addetti rappresentati` : ''}`,
    tileBorderSource: (readings, until) => `Fonte: misure del sito · ${readings} rilevazioni certificate fino al ${until}`,
    adsH2: 'Annunci di lavoro in Ticino, settimana per settimana',
    adsColumns: ['Lettura', 'Annunci online', 'Datori', 'Nuovi', 'Chiusi'],
    notMeasured: 'non misurato',
    sourcesChanged: '«Non misurato»: è la prima lettura, o le fonti sono cambiate rispetto a quella precedente.',
    borderH2: 'Attese ai valichi con l’Italia',
    borderColumns: ['Valico', 'Mattina (6–9)', 'Sera (16–19)'],
    borderCell: (minutes, readings) => `${minutes} min (${readings} rilevazioni)`,
    noReading: 'nessuna misura',
    collecting: (readings, minimum) => `in raccolta (${readings} di ${minimum})`,
    borderPending: (from, minimum) => `Le misure certificate ai valichi si raccolgono dal ${from}. La tabella si riempie quando un valico ha almeno ${minimum} rilevazioni in una fascia. Il CSV riporta già quelle raccolte, con il loro numero.`,
    salaryH2: 'Stipendi per settore: dato ufficiale e stima del sito',
    salaryColumns: (year) => ['Settore', `Mediana ufficiale UST/RSS ${year}, CHF al mese`, 'Stima del sito sugli annunci, CHF all’anno'],
    notPublished: 'non pubblicata',
    limitedNote: '* valore pubblicato con affidabilità limitata.',
    federalNote: 'UST, settore pubblico e privato',
    estimateCell: (amount, ads) => `stima ${amount} (${ads} annunci)`,
    methodH2: 'Metodo',
    methodAds: 'Annunci: una lettura a settimana degli annunci con sede in Ticino; nuovi e chiusi sono il confronto con la lettura precedente.',
    methodBorder: 'Valichi: otto passaggi di raccolta nei giorni feriali e quattro nel fine settimana; media degli ultimi 30 giorni dei minuti di attesa, avvicinamento e coda al valico insieme.',
    methodSalary: (year) => `Stipendi: la mediana ufficiale è del settore privato ticinese, standardizzata a tempo pieno (tredicesima compresa), anno ${year}, per divisione economica NOGA; dove l’Ustat non la pubblica (assicurazioni) è quella dell’UST per il Ticino, settore pubblico e privato. La stima parte dalle stesse cifre ma non misura la stessa cosa: un annuncio senza livello nel titolo è trattato come quadro intermedio, nei cantoni di confine si applica il rapporto di paga dei frontalieri, il tempo parziale riduce l’importo e per ogni annuncio si prende il centro dell’intervallo. Nella stima, una cifra per livello che l’Ustat segnala come poco affidabile e che si discosta di oltre un quarto dal rapporto del settore privato è sostituita da quel rapporto; un annuncio senza settore riconosciuto usa l’insieme del settore privato.`,
    methodSourcesLabel: 'Fonte ufficiale:',
    csvAds: 'Scarica gli annunci (CSV)',
    csvBorder: 'Scarica le attese ai valichi (CSV)',
    csvSalary: 'Scarica gli stipendi (CSV)',
    csvMetadataLabel: 'Metadati: fonte, metodo e licenza (JSON)',
    licence: 'I dati del sito sono riutilizzabili con licenza CC BY 4.0, citando la fonte e questa pagina. Le mediane ufficiali restano della loro fonte. Le attese ai valichi, calcolate con servizi di routing di terzi, non sono coperte.',
    citationH3: 'Formato di citazione suggerito',
    relatedH2: 'Approfondimenti correlati',
    relatedLinkReport: 'Report mercato del lavoro frontalieri (volume, aziende, città)',
    relatedLinkFiscal: 'Guida alla nuova legge fiscale frontalieri 2026',
    relatedLinkJobs: 'Tutte le offerte di lavoro per frontalieri',
    relatedCalloutTitle: 'Report annuale sugli stipendi frontalieri',
    relatedCalloutBody: 'Annunci in Ticino settimana per settimana, attese ai valichi e stipendi per settore, con i CSV da scaricare.',
    relatedCalloutCta: 'Leggi il Report Frontalieri 2026',
    breadcrumbHome: 'Home',
    breadcrumbReport: 'Report Frontalieri 2026',
    sectors: { IT: 'Informatica', Finance: 'Finanza e banche', Insurance: 'Assicurazioni', Pharma: 'Farmaceutica e ricerca', MedicalDevices: 'Dispositivi medici', Engineering: 'Industria e ingegneria', Healthcare: 'Sanità e sociale', Retail: 'Commercio', Hospitality: 'Alberghi e ristorazione', Construction: 'Edilizia', Education: 'Istruzione', Logistics: 'Trasporti e logistica', Legal: 'Legale e contabilità', Marketing: 'Marketing e pubblicità', Consulting: 'Consulenza', Telecom: 'Telecomunicazioni', Energy: 'Energia', FoodIndustry: 'Industria alimentare', Manufacturing: 'Manifattura', RealEstate: 'Immobiliare', PersonalServices: 'Servizi alla persona' },
  },
  en: {
    title: buildTitleWithBrand(`Frontalieri Salary Report ${REPORT_YEAR} — pay, ads, crossings`),
    description: `Citable Ticino data: job ads week by week, waiting times at the Italian border crossings and wages by sector. CSV downloads.`,
    h1: `Cross-Border Workers Report ${REPORT_YEAR}: salaries, job ads, crossings`,
    kicker: 'Frontaliere Ticino data',
    updatedLabel: 'Updated',
    lede: 'Job ads, border waits and wages in Ticino: three series with their figures and CSV files.',
    tileAds: 'Job ads online in Ticino',
    tileWage: 'Official median wage in Ticino',
    tileWageUnit: 'per month',
    tileBorder: 'Crossings measured, last 30 days',
    tileAdsSource: (readings) => `Source: job ads on this site · ${readings} weekly readings`,
    tileWageSource: (employees) => `Source: FSO wage structure survey, Ustat · private sector${employees ? ` · ${employees} employees covered` : ''}`,
    tileBorderSource: (readings, until) => `Source: this site’s measurements · ${readings} certified readings up to ${until}`,
    adsH2: 'Job ads in Ticino, week by week',
    adsColumns: ['Reading', 'Ads online', 'Employers', 'New', 'Closed'],
    notMeasured: 'not measured',
    sourcesChanged: '«Not measured»: first reading, or the sources changed since the previous one.',
    borderH2: 'Waiting times at the Italian border crossings',
    borderColumns: ['Crossing', 'Morning (6–9)', 'Evening (16–19)'],
    borderCell: (minutes, readings) => `${minutes} min (${readings} readings)`,
    noReading: 'no measure',
    collecting: (readings, minimum) => `collecting (${readings} of ${minimum})`,
    borderPending: (from, minimum) => `Certified crossing measurements are collected since ${from}. The table fills once a crossing has at least ${minimum} readings in one time slot. The CSV already lists those collected, with their count.`,
    salaryH2: 'Wages by sector: official figure and site estimate',
    salaryColumns: (year) => ['Sector', `Official FSO/RSS median ${year}, CHF per month`, 'Site estimate from job ads, CHF per year'],
    notPublished: 'not published',
    limitedNote: '* published with limited statistical reliability.',
    federalNote: 'FSO, public and private sector',
    estimateCell: (amount, ads) => `estimate ${amount} (${ads} ads)`,
    methodH2: 'Method',
    methodAds: 'Job ads: one reading a week of the ads located in Ticino; new and closed compare it with the previous reading.',
    methodBorder: 'Crossings: eight collection runs on working days and four at weekends; mean waiting minutes over the last 30 days, approach and checkpoint queue together.',
    methodSalary: (year) => `Wages: the official median is for the private sector in Ticino, standardised to full time (13th month included), ${year}, by NOGA economic division; where Ustat does not publish it (insurance) it is the FSO figure for Ticino, public and private sector. The estimate starts from the same figures but measures something else: an ad with no level in its title is treated as middle management, the cross-border pay ratio applies in border cantons, part time reduces the amount and each ad counts at the centre of its range. In the estimate, a level figure that Ustat flags as less reliable and that differs by more than a quarter from the private-sector ratio is replaced by that ratio; an ad with no recognised sector uses the private sector as a whole.`,
    methodSourcesLabel: 'Official source:',
    csvAds: 'Download the job ads (CSV)',
    csvBorder: 'Download the border waits (CSV)',
    csvSalary: 'Download the wages (CSV)',
    csvMetadataLabel: 'Metadata: source, method and licence (JSON)',
    licence: 'The site’s own data may be reused under CC BY 4.0, crediting the source and this page. Official medians keep the terms of their source. Border waiting times, computed with third-party routing services, are not covered.',
    citationH3: 'Suggested citation format',
    relatedH2: 'Related reading',
    relatedLinkReport: 'Cross-border job market report (volume, employers, cities)',
    relatedLinkFiscal: 'Guide to the 2026 new cross-border tax agreement',
    relatedLinkJobs: 'All cross-border job listings',
    relatedCalloutTitle: 'Annual cross-border salary report',
    relatedCalloutBody: 'Ticino job ads week by week, border waits and wages by sector, with CSV downloads.',
    relatedCalloutCta: 'Read the Cross-Border Workers Report 2026',
    breadcrumbHome: 'Home',
    breadcrumbReport: 'Cross-Border Workers Report 2026',
    sectors: { IT: 'IT', Finance: 'Finance and banking', Insurance: 'Insurance', Pharma: 'Pharma and research', MedicalDevices: 'Medical devices', Engineering: 'Industry and engineering', Healthcare: 'Health and social care', Retail: 'Trade', Hospitality: 'Hotels and restaurants', Construction: 'Construction', Education: 'Education', Logistics: 'Transport and logistics', Legal: 'Legal and accounting', Marketing: 'Marketing and advertising', Consulting: 'Consulting', Telecom: 'Telecommunications', Energy: 'Energy', FoodIndustry: 'Food industry', Manufacturing: 'Manufacturing', RealEstate: 'Real estate', PersonalServices: 'Personal services' },
  },
  de: {
    title: buildTitleWithBrand(`Grenzgänger-Lohnreport ${REPORT_YEAR} — Löhne, Stellen, Grenzen`),
    description: `Zitierbare Tessiner Daten: Stellenanzeigen Woche für Woche, Wartezeiten an den Grenzübergängen nach Italien und Löhne nach Branche. Mit CSV.`,
    h1: `Grenzgänger-Report ${REPORT_YEAR}: Löhne, Stellen, Grenzübergänge`,
    kicker: 'Daten von Frontaliere Ticino',
    updatedLabel: 'Aktualisiert',
    lede: 'Stellenanzeigen, Wartezeiten und Löhne im Tessin: drei Reihen mit Zahlen und CSV-Dateien.',
    tileAds: 'Stellenanzeigen online im Tessin',
    tileWage: 'Amtlicher Medianlohn im Tessin',
    tileWageUnit: 'pro Monat',
    tileBorder: 'Gemessene Grenzübergänge, letzte 30 Tage',
    tileAdsSource: (readings) => `Quelle: Stellenanzeigen der Website · ${readings} Wochenerhebungen`,
    tileWageSource: (employees) => `Quelle: BFS-Lohnstrukturerhebung, Ustat · Privatsektor${employees ? ` · ${employees} erfasste Beschäftigte` : ''}`,
    tileBorderSource: (readings, until) => `Quelle: eigene Messungen · ${readings} geprüfte Messungen bis ${until}`,
    adsH2: 'Stellenanzeigen im Tessin, Woche für Woche',
    adsColumns: ['Stand', 'Anzeigen online', 'Arbeitgeber', 'Neu', 'Geschlossen'],
    notMeasured: 'nicht gemessen',
    sourcesChanged: '«Nicht gemessen»: erste Messung, oder die Quellen haben sich seit der vorherigen geändert.',
    borderH2: 'Wartezeiten an den Grenzübergängen nach Italien',
    borderColumns: ['Grenzübergang', 'Morgen (6–9)', 'Abend (16–19)'],
    borderCell: (minutes, readings) => `${minutes} Min. (${readings} Messungen)`,
    noReading: 'keine Messung',
    collecting: (readings, minimum) => `wird erfasst (${readings} von ${minimum})`,
    borderPending: (from, minimum) => `Geprüfte Messungen an den Übergängen werden seit dem ${from} erfasst. Die Tabelle füllt sich, sobald ein Übergang in einem Zeitfenster mindestens ${minimum} Messungen hat. Die CSV-Datei enthält die bereits erfassten mit ihrer Anzahl.`,
    salaryH2: 'Löhne nach Branche: amtlicher Wert und Schätzung der Website',
    salaryColumns: (year) => ['Branche', `Amtlicher Median BFS/LSE ${year}, CHF pro Monat`, 'Schätzung der Website aus Anzeigen, CHF pro Jahr'],
    notPublished: 'nicht veröffentlicht',
    limitedNote: '* mit eingeschränkter statistischer Zuverlässigkeit veröffentlicht.',
    federalNote: 'BFS, öffentlicher und privater Sektor',
    estimateCell: (amount, ads) => `Schätzung ${amount} (${ads} Anzeigen)`,
    methodH2: 'Methode',
    methodAds: 'Anzeigen: eine Messung pro Woche der Anzeigen mit Arbeitsort im Tessin; neu und geschlossen im Vergleich zur vorherigen Messung.',
    methodBorder: 'Grenzübergänge: acht Erhebungen an Werktagen und vier am Wochenende; mittlere Wartezeit der letzten 30 Tage in Minuten, Zufahrt und Schlange am Übergang zusammen.',
    methodSalary: (year) => `Löhne: Der amtliche Median betrifft den privaten Sektor im Tessin, auf Vollzeit standardisiert (inklusive 13. Monatslohn), Jahr ${year}, nach NOGA-Wirtschaftsabteilung; wo das Ustat ihn nicht ausweist (Versicherungen), ist es der Wert des BFS für das Tessin, öffentlicher und privater Sektor. Die Schätzung geht von denselben Zahlen aus, misst aber etwas anderes: Eine Anzeige ohne Stufe im Titel gilt als mittleres Kader, in den Grenzkantonen wird das Lohnverhältnis der Grenzgänger angewendet, Teilzeit senkt den Betrag, und jede Anzeige zählt mit der Mitte ihrer Spanne. In der Schätzung wird ein Stufenwert, den das Ustat als weniger zuverlässig kennzeichnet und der mehr als ein Viertel vom Verhältnis des privaten Sektors abweicht, durch dieses Verhältnis ersetzt; eine Anzeige ohne erkannte Branche verwendet den gesamten privaten Sektor.`,
    methodSourcesLabel: 'Amtliche Quelle:',
    csvAds: 'Stellenanzeigen herunterladen (CSV)',
    csvBorder: 'Wartezeiten herunterladen (CSV)',
    csvSalary: 'Löhne herunterladen (CSV)',
    csvMetadataLabel: 'Metadaten: Quelle, Methode und Lizenz (JSON)',
    licence: 'Die eigenen Daten der Website dürfen unter CC BY 4.0 mit Quellenangabe und Link auf diese Seite weiterverwendet werden. Für amtliche Mediane gelten die Bedingungen ihrer Quelle. Die Wartezeiten an den Grenzübergängen, berechnet mit Routingdiensten Dritter, sind nicht erfasst.',
    citationH3: 'Empfohlenes Zitierformat',
    relatedH2: 'Weiterführende Informationen',
    relatedLinkReport: 'Grenzgänger-Arbeitsmarkt-Report (Volumen, Arbeitgeber, Städte)',
    relatedLinkFiscal: 'Leitfaden zum neuen Grenzgänger-Steuerabkommen 2026',
    relatedLinkJobs: 'Alle Grenzgänger-Stellenausschreibungen',
    relatedCalloutTitle: 'Jahresbericht Grenzgänger-Löhne',
    relatedCalloutBody: 'Tessiner Stellenanzeigen Woche für Woche, Wartezeiten und Löhne nach Branche, mit CSV-Downloads.',
    relatedCalloutCta: 'Lesen Sie den Grenzgänger-Report 2026',
    breadcrumbHome: 'Home',
    breadcrumbReport: 'Grenzgänger-Report 2026',
    sectors: { IT: 'Informatik', Finance: 'Finanzen und Banken', Insurance: 'Versicherungen', Pharma: 'Pharma und Forschung', MedicalDevices: 'Medizintechnik', Engineering: 'Industrie und Technik', Healthcare: 'Gesundheit und Soziales', Retail: 'Handel', Hospitality: 'Hotellerie und Gastronomie', Construction: 'Bau', Education: 'Bildung', Logistics: 'Transport und Logistik', Legal: 'Recht und Buchhaltung', Marketing: 'Marketing und Werbung', Consulting: 'Beratung', Telecom: 'Telekommunikation', Energy: 'Energie', FoodIndustry: 'Lebensmittelindustrie', Manufacturing: 'Verarbeitendes Gewerbe', RealEstate: 'Immobilien', PersonalServices: 'Persönliche Dienstleistungen' },
  },
  fr: {
    title: buildTitleWithBrand(`Rapport Frontaliers ${REPORT_YEAR} — salaires, annonces, douanes`),
    description: `Données du Tessin à citer : annonces d’emploi semaine après semaine, attentes aux douanes avec l’Italie et salaires par secteur. CSV.`,
    h1: `Rapport Frontaliers ${REPORT_YEAR} : salaires, annonces, douanes`,
    kicker: 'Données Frontaliere Ticino',
    updatedLabel: 'Mis à jour',
    lede: 'Annonces d’emploi, attentes aux douanes et salaires au Tessin : trois séries avec chiffres et CSV.',
    tileAds: 'Annonces en ligne au Tessin',
    tileWage: 'Salaire médian officiel au Tessin',
    tileWageUnit: 'par mois',
    tileBorder: 'Douanes mesurées, 30 derniers jours',
    tileAdsSource: (readings) => `Source : annonces du site · ${readings} relevés hebdomadaires`,
    tileWageSource: (employees) => `Source : OFS, enquête sur la structure des salaires, Ustat · secteur privé${employees ? ` · ${employees} salariés couverts` : ''}`,
    tileBorderSource: (readings, until) => `Source : mesures du site · ${readings} mesures certifiées jusqu’au ${until}`,
    adsH2: 'Annonces d’emploi au Tessin, semaine après semaine',
    adsColumns: ['Relevé', 'Annonces en ligne', 'Employeurs', 'Nouvelles', 'Fermées'],
    notMeasured: 'non mesuré',
    sourcesChanged: '«\u00a0Non mesuré\u00a0» : premier relevé, ou les sources ont changé depuis le précédent.',
    borderH2: 'Attentes aux douanes avec l’Italie',
    borderColumns: ['Douane', 'Matin (6–9)', 'Soir (16–19)'],
    borderCell: (minutes, readings) => `${minutes} min (${readings} mesures)`,
    noReading: 'aucune mesure',
    collecting: (readings, minimum) => `en cours de collecte (${readings} sur ${minimum})`,
    borderPending: (from, minimum) => `Les mesures certifiées aux douanes sont collectées depuis le ${from}. Le tableau se remplit dès qu’une douane a au moins ${minimum} mesures sur un créneau. Le CSV contient déjà celles collectées, avec leur nombre.`,
    salaryH2: 'Salaires par secteur : chiffre officiel et estimation du site',
    salaryColumns: (year) => ['Secteur', `Médiane officielle OFS/ESS ${year}, CHF par mois`, 'Estimation du site sur les annonces, CHF par an'],
    notPublished: 'non publiée',
    limitedNote: '* valeur publiée avec une fiabilité statistique limitée.',
    federalNote: 'OFS, secteurs public et privé',
    estimateCell: (amount, ads) => `estimation ${amount} (${ads} annonces)`,
    methodH2: 'Méthode',
    methodAds: 'Annonces : un relevé par semaine des annonces situées au Tessin ; nouvelles et fermées par rapport au relevé précédent.',
    methodBorder: 'Douanes : huit collectes les jours ouvrables et quatre le week-end ; attente moyenne des 30 derniers jours en minutes, approche et file à la douane ensemble.',
    methodSalary: (year) => `Salaires : la médiane officielle porte sur le secteur privé tessinois, standardisée à plein temps (13e compris), année ${year}, par division économique NOGA ; là où l’Ustat ne la publie pas (assurances), c’est celle de l’OFS pour le Tessin, secteurs public et privé. L’estimation part des mêmes chiffres mais mesure autre chose : une annonce sans niveau dans son titre est traitée comme un cadre intermédiaire, le rapport salarial des frontaliers s’applique dans les cantons frontière, le temps partiel réduit le montant et chaque annonce compte au milieu de sa fourchette. Dans l’estimation, un chiffre par niveau que l’Ustat signale comme peu fiable et qui s’écarte de plus d’un quart du rapport du secteur privé est remplacé par ce rapport ; une annonce sans secteur reconnu utilise l’ensemble du secteur privé.`,
    methodSourcesLabel: 'Source officielle :',
    csvAds: 'Télécharger les annonces (CSV)',
    csvBorder: 'Télécharger les attentes aux douanes (CSV)',
    csvSalary: 'Télécharger les salaires (CSV)',
    csvMetadataLabel: 'Métadonnées : source, méthode et licence (JSON)',
    licence: 'Les données propres au site sont réutilisables sous licence CC BY 4.0, en citant la source et cette page. Les médianes officielles restent soumises aux conditions de leur source. Les temps d’attente à la frontière, calculés avec des services d’itinéraires de tiers, ne sont pas couverts.',
    citationH3: 'Format de citation suggéré',
    relatedH2: 'À lire aussi',
    relatedLinkReport: 'Rapport marché de l\'emploi frontaliers (volume, employeurs, villes)',
    relatedLinkFiscal: 'Guide du nouvel accord fiscal frontaliers 2026',
    relatedLinkJobs: 'Toutes les offres d\'emploi frontaliers',
    relatedCalloutTitle: 'Rapport annuel sur les salaires frontaliers',
    relatedCalloutBody: 'Annonces au Tessin semaine après semaine, attentes aux douanes et salaires par secteur, avec les CSV.',
    relatedCalloutCta: 'Lire le Rapport Frontaliers 2026',
    breadcrumbHome: 'Accueil',
    breadcrumbReport: 'Rapport Frontaliers 2026',
    sectors: { IT: 'Informatique', Finance: 'Finance et banque', Insurance: 'Assurances', Pharma: 'Pharma et recherche', MedicalDevices: 'Dispositifs médicaux', Engineering: 'Industrie et ingénierie', Healthcare: 'Santé et social', Retail: 'Commerce', Hospitality: 'Hôtellerie et restauration', Construction: 'Construction', Education: 'Enseignement', Logistics: 'Transports et logistique', Legal: 'Droit et comptabilité', Marketing: 'Marketing et publicité', Consulting: 'Conseil', Telecom: 'Télécommunications', Energy: 'Énergie', FoodIndustry: 'Industrie alimentaire', Manufacturing: 'Industrie manufacturière', RealEstate: 'Immobilier', PersonalServices: 'Services à la personne' },
  },
};

// ── Rendering ─────────────────────────────────────────────────────

interface RenderedReport {
  urlPath: string;
  html: string;
  wordCount: number;
}

function renderTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  accessibleName: string,
): string {
  if (rows.length === 0) return '';
  const h = headers
    .map((x) => `<th scope="col" class="s-thd">${esc(x)}</th>`)
    .join('');
  const body = rows
    .map((r) => {
      const tds = r
        .map((c, idx) => `<td class="s-tcl"${idx === 0 ? ' style="font-weight:600"' : ''}>${c}</td>`)
        .join('');
      return `<tr>${tds}</tr>`;
    })
    .join('');
  return `<div class="s-Itl8IE"><table class="s-wkGd-4" aria-label="${esc(accessibleName)}"><thead><tr>${h}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function csvLink(series: keyof typeof DATA_CSV, label: string, metadataLabel: string): string {
  return `<a href="/data/${DATA_CSV[series]}" download class="s-cta">${esc(label)}</a>
      <p class="s-pz9soM"><a href="/data/${DATA_CSV_METADATA[series]}" style="${LINK_ACCENT_STYLE};text-decoration:underline;text-underline-offset:2px">${esc(metadataLabel)}</a></p>`;
}

/** Only the windows with enough readings carry a mean, on the table and on the tile. */
function publishableBorderRows(rows: readonly BorderWaitRow[]): BorderWaitRow[] {
  return rows.filter((r) => r.readings >= BORDER_MIN_READINGS);
}

function adsSection(data: ReportData, copy: Copy, locale: Locale): string {
  const rows = data.ads.slice(-ADS_ROWS_ON_PAGE).reverse().map((r) => [
    esc(formatDay(r.date, locale)),
    formatNumber(r.active),
    formatNumber(r.employers),
    r.newAds === null ? esc(copy.notMeasured) : formatNumber(r.newAds),
    r.closedAds === null ? esc(copy.notMeasured) : formatNumber(r.closedAds),
  ]);
  return `<section class="s-KZc0LQ">
      <h2 style="${H2_STYLE}">${esc(copy.adsH2)}</h2>
      ${renderTable(copy.adsColumns, rows, copy.adsH2)}
      <p style="${BODY_STYLE}">${esc(copy.sourcesChanged)}</p>
      ${csvLink('ads', copy.csvAds, copy.csvMetadataLabel)}
    </section>`;
}

function borderSection(data: ReportData, copy: Copy, locale: Locale): string {
  const enough = publishableBorderRows(data.border);
  const names = [...new Set(enough.map((r) => r.name))];
  const cellFor = (name: string, window: BorderWaitRow['window']): string => {
    const row = data.border.find((r) => r.name === name && r.window === window);
    if (!row) return esc(copy.noReading);
    if (row.readings < BORDER_MIN_READINGS) return esc(copy.collecting(row.readings, BORDER_MIN_READINGS));
    const minutes = row.meanMinutes.toLocaleString(`${locale}-CH`, { maximumFractionDigits: 1 });
    return esc(copy.borderCell(minutes, row.readings));
  };
  const firstDay = data.border.map((r) => r.from).sort()[0];
  const content = names.length
    ? renderTable(copy.borderColumns, names.map((name) => [esc(name), cellFor(name, 'morning'), cellFor(name, 'evening')]), copy.borderH2)
    : `<p style="${BODY_STYLE}">${esc(copy.borderPending(formatDay(firstDay, locale), BORDER_MIN_READINGS))}</p>`;
  return `<section class="s-KZc0LQ">
      <h2 style="${H2_STYLE}">${esc(copy.borderH2)}</h2>
      ${content}
      ${csvLink('border', copy.csvBorder, copy.csvMetadataLabel)}
    </section>`;
}

function salarySection(data: ReportData, copy: Copy): string {
  const year = data.wages?.year ?? REPORT_YEAR;
  let limited = false;
  const rows = data.salaries.map((r) => {
    const official = r.official.map((d) => {
      if (d.medianMonthlyChf === null) return `NOGA ${d.division}: ${copy.notPublished}`;
      if (d.reliability === 'limited') limited = true;
      const mark = d.reliability === 'limited' ? ' *' : d.reliability === 'fso-public-and-private' ? ` (${copy.federalNote})` : '';
      return `NOGA ${d.division}: ${formatCHF(d.medianMonthlyChf)}${mark}`;
    });
    return [
      esc(copy.sectors[r.sector] ?? r.sector),
      official.map(esc).join('<br>'),
      esc(copy.estimateCell(formatCHF(r.estimateAnnualChf), r.estimateAds)),
    ];
  });
  return `<section class="s-KZc0LQ">
      <h2 style="${H2_STYLE}">${esc(copy.salaryH2)}</h2>
      ${renderTable(copy.salaryColumns(year), rows, copy.salaryH2)}
      ${limited ? `<p style="${BODY_STYLE}">${esc(copy.limitedNote)}</p>` : ''}
      ${csvLink('salaries', copy.csvSalary, copy.csvMetadataLabel)}
    </section>`;
}

function buildHreflang(): string {
  // Shared helper emits 4 locales + x-default on the canonical host.
  const paths = LOCALES.reduce<Record<Locale, string>>((acc, alt) => {
    acc[alt] = `${LOCALE_PREFIX[alt]}/${REPORT_SLUG[alt].replace(/^(en|de|fr)\//, '')}/`.replace(/\/+/g, '/');
    return acc;
  }, { it: '', en: '', de: '', fr: '' });
  return renderHreflangTags(paths as HreflangPaths);
}

function renderReport(opts: {
  locale: Locale;
  data: ReportData;
  distDir: string;
}): RenderedReport {
  const { locale, data, distDir } = opts;
  const copy = COPY[locale];

  // Build canonical URL. REPORT_SLUG for non-IT locales already includes the
  // locale prefix (e.g. "en/report/..."), so we normalise on a leading "/".
  const urlPath = `/${REPORT_SLUG[locale]}/`.replace(/\/+/g, '/');
  const canonicalUrl = `${BASE_URL}${urlPath}`;

  // Related links — point at existing, stable targets.
  // Phase 9.1 (cathedral) — "jobs hub" link routes to the CH-wide aggregator
  // section now that the cathedral expansion covers all 26 cantons.
  const aggregatorJobsPathFor = (loc: Locale): string => {
    const section = resolveCantonSection(loc as CantonLocale, '_AGGREGATE_');
    const prefix = loc === 'it' ? '' : `/${loc}`;
    return `${prefix}/${section}/`.replace(/\/+/g, '/');
  };
  const relatedTargets: Record<Locale, { report: string; fiscal: string; jobs: string }> = {
    it: {
      report: '/reports/mercato-lavoro-frontalieri-ticino-2026/',
      fiscal: '/guida-tassazione-frontalieri-2026/',
      jobs: aggregatorJobsPathFor('it'),
    },
    en: {
      report: '/en/reports/ticino-cross-border-job-market-2026/',
      fiscal: '/en/cross-border-taxation-guide-2026/',
      jobs: aggregatorJobsPathFor('en'),
    },
    de: {
      report: '/de/reports/tessiner-grenzgaenger-arbeitsmarkt-2026/',
      fiscal: '/de/grenzgaenger-besteuerung-leitfaden-2026/',
      jobs: aggregatorJobsPathFor('de'),
    },
    fr: {
      report: '/fr/reports/marche-emploi-frontaliers-tessin-2026/',
      fiscal: '/fr/guide-imposition-frontaliers-2026/',
      jobs: aggregatorJobsPathFor('fr'),
    },
  };
  const related = relatedTargets[locale];
  const homeUrl = locale === 'it' ? `${BASE_URL}/` : `${BASE_URL}/${locale}/`;

  const latest = data.ads[data.ads.length - 1];
  const shown = publishableBorderRows(data.border);
  const measured = new Set(shown.map((r) => r.slug)).size;
  const officialTotal = data.wages?.total.medianMonthlyChf ?? null;

  // Headline figures, straight after the H1.
  const tile = (label: string, value: string, source: string): string => `
      <div class="s-tbase">
        <div class="s-tlbl">${esc(label)}</div>
        <div class="s-tval">${esc(value)}</div>
        <p class="s-pz9soM" style="margin-top:8px">${esc(source)}</p>
      </div>`;
  const employees = data.wages?.total.employees;
  const adsTile = tile(`${copy.tileAds} (${formatDay(latest.date, locale)})`, formatNumber(latest.active), copy.tileAdsSource(data.ads.length));
  const wageTile = officialTotal === null ? '' : tile(
    `${copy.tileWage} (${data.wages?.year}, ${copy.tileWageUnit})`,
    formatCHF(officialTotal),
    copy.tileWageSource(employees ? formatNumber(employees) : null),
  );
  // No crossing with enough readings yet: no tile, the border section says why.
  const borderTile = measured === 0 ? '' : tile(copy.tileBorder, formatNumber(measured), copy.tileBorderSource(
    formatNumber(shown.reduce((sum, r) => sum + r.readings, 0)),
    formatDay(shown.map((r) => r.to).sort().at(-1) as string, locale),
  ));
  const statCards = `
    <section class="s-oLqKsI">${adsTile}${wageTile}${borderTile}
    </section>`;

  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: copy.breadcrumbHome, item: homeUrl },
      { '@type': 'ListItem', position: 2, name: copy.breadcrumbReport, item: canonicalUrl },
    ],
  });

  // One description of the hero, used three times: the <img>, `Article.image`
  // and `og:image`, all deriving their URL from this single triple.
  const hero: SeoHeroImageOpts = {
    family: 'annual-report', key: 'report', locale, headline: copy.h1, eyebrow: copy.kicker, alt: copy.h1,
  };

  // Publication dates stay absent until an editorial history exists.
  const articleLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    '@id': `${canonicalUrl}#article`,
    headline: copy.h1,
    description: guardArticleJsonLdDescription(copy.description),
    image: seoHeroImageObject(hero),
    inLanguage: locale,
    url: canonicalUrl,
    author: { '@type': 'Organization', '@id': `${BASE_URL}/#organization`, name: 'Frontaliere Ticino', url: `${BASE_URL}/` },
    publisher: {
      '@type': 'Organization',
      '@id': `${BASE_URL}/#organization`,
      name: 'Frontaliere Ticino',
      url: `${BASE_URL}/`,
      logo: imageObjectLd({
        url: `${BASE_URL}/icons/icon-512x512.png`,
        width: 512,
        height: 512,
      }),
    },
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl },
  });

  const datasetLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: copy.h1,
    description: copy.description,
    url: canonicalUrl,
    // Mixed series: each file below says which licence covers it.
    license: dataLicenceUrl(locale),
    creator: { '@type': 'Organization', '@id': `${BASE_URL}/#organization`, name: 'Frontaliere Ticino', url: `${BASE_URL}/` },
    inLanguage: locale,
    temporalCoverage: `${data.ads[0].date}/${latest.date}`,
    spatialCoverage: 'Ticino',
    ...(data.wages ? { isBasedOn: data.wages.sourceUrl } : {}),
    variableMeasured: [copy.adsH2, copy.borderH2, copy.salaryH2],
    distribution: ([
      [DATA_CSV.ads, copy.adsH2, 'https://creativecommons.org/licenses/by/4.0/'],
      [DATA_CSV.border, copy.borderH2, dataLicenceUrl(locale)],
      [DATA_CSV.salaries, copy.salaryH2, dataLicenceUrl(locale)],
    ] as const).map(([file, name, license]) => ({
      '@type': 'DataDownload',
      name,
      license,
      encodingFormat: 'text/csv',
      contentUrl: `${BASE_URL}/data/${file}`,
    })),
  });

  const link = (href: string, label: string): string =>
    `<li><a href="${esc(href)}" style="${LINK_ACCENT_STYLE};text-decoration:underline;text-underline-offset:2px">${esc(label)}</a></li>`;

  const body = `
    <nav class="s-bcr">
      <a href="${esc(homeUrl)}" class="s-bcl">${esc(copy.breadcrumbHome)}</a>
      <span> / </span>
      <span>${esc(copy.breadcrumbReport)}</span>
    </nav>
    <header class="s-sy52lX">
      <p style="${HERO_EYEBROW_STYLE}">${esc(copy.kicker)} · ${esc(copy.updatedLabel)} ${esc(formatDay(data.generatedAt, locale))}</p>
      <h1 style="${H1_STYLE}">${esc(copy.h1)}</h1>
      <p style="${LEDE_STYLE}">${esc(copy.lede)}</p>
    </header>
    ${statCards}
    ${renderSeoHeroImage(hero)}
    ${adsSection(data, copy, locale)}
    ${borderSection(data, copy, locale)}
    ${salarySection(data, copy)}
    <section class="s-KZc0LQ">
      <h2 style="${H2_STYLE}">${esc(copy.methodH2)}</h2>
      <p style="${BODY_STYLE}">${esc(copy.methodAds)}</p>
      <p style="${BODY_STYLE}">${esc(copy.methodBorder)}</p>
      <p style="${BODY_STYLE}">${esc(copy.methodSalary(data.wages?.year ?? REPORT_YEAR))}</p>
      ${data.wages ? `<p style="${BODY_STYLE}">${esc(copy.methodSourcesLabel)} <a href="${esc(data.wages.sourceUrl)}" rel="nofollow noopener" target="_blank" style="${LINK_ACCENT_STYLE};text-decoration:underline;text-underline-offset:2px">Ustat / RSS</a></p>` : ''}
      <p style="${BODY_STYLE}">${esc(copy.licence)}</p>
      <h3 class="s-FoC0jz">${esc(copy.citationH3)}</h3>
      <p class="s-pz9soM">${esc(`Frontaliere Ticino (${REPORT_YEAR}). ${copy.h1.replace(/[.!?]+$/, '')}. ${canonicalUrl}`)}</p>
    </section>
    <section class="s-ixDYj7">
      <h2 style="${H2_STYLE}">${esc(copy.relatedH2)}</h2>
      <ul class="s-zayQ-B">
        ${link(related.report, copy.relatedLinkReport)}
        ${link(related.fiscal, copy.relatedLinkFiscal)}
        ${link(related.jobs, copy.relatedLinkJobs)}
      </ul>
    </section>
  `;

  const wordCount = countHtmlBodyWords(body);
  const heroImageUrl = seoHeroImageUrl(hero);
  // buildSeoPageHtml emits the canonical outer <main class="seo-static-content">
  // wrapper. Keep the report body a div so every report has one main landmark.
  const bodyHtml = `<div class="s-xzWvwM">${body}${endOfContentMultiplexHtml({ indexable: wordCount >= MIN_INDEXABLE_WORDS, contentHtml: body })}</div>`;

  const html = buildSeoPageHtml({
    locale,
    title: copy.title,
    description: copy.description,
    canonicalUrl,
    robots: wordCount >= MIN_INDEXABLE_WORDS ? 'index,follow' : 'noindex,follow',
    ogType: 'article',
    ogLocale: OG_LOCALE[locale],
    ogImage: heroImageUrl,
    ogImageWidth: SEO_HERO_WIDTH,
    ogImageHeight: SEO_HERO_HEIGHT,
    ogImageType: 'image/webp',
    ogImageAlt: copy.h1,
    extraHeadHtml: `<link rel="preload" as="image" href="${heroImageUrl}" type="image/webp" fetchpriority="high">`,
    hreflangHtml: buildHreflang(),
    jsonLdScripts: [breadcrumbLd, articleLd, datasetLd],
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'stats', activeSubTab: 'overview' },
  });

  return { urlPath, html, wordCount };
}

// ── Cross-plugin hub patching ─────────────────────────────────────

/**
 * Append a "read the annual report" callout to the job-market hub page for
 * each locale, *only* if not already present. Idempotent by checking for a
 * sentinel comment. Runs only for hub pages that already exist on disk.
 */
function patchJobMarketHubs(distDir: string, logger: (msg: string) => void): void {
  const SENTINEL = '<!-- annual-report-callout -->';
  const HUBS: Record<Locale, string> = {
    it: 'mercato-lavoro-ticino',
    en: 'en/ticino-job-market',
    de: 'de/tessiner-arbeitsmarkt',
    fr: 'fr/marche-travail-tessin',
  };

  for (const locale of LOCALES) {
    const copy = COPY[locale];
    const hubHtml = path.join(distDir, HUBS[locale], 'index.html');
    if (!fs.existsSync(hubHtml)) {
      // Hub plugin may not have run (fast build / skip flag) — silently skip.
      continue;
    }
    try {
      const existing = fs.readFileSync(hubHtml, 'utf-8');
      if (existing.includes(SENTINEL)) continue;

      const reportUrl = `/${REPORT_SLUG[locale]}/`.replace(/\/+/g, '/');
      const callout = `${SENTINEL}
<aside class="s-PvJP35" aria-labelledby="annualReportCallout">
  <h2 class="s-8pnpWY" id="annualReportCallout">${esc(copy.relatedCalloutTitle)}</h2>
  <p class="s-Qeytrn">${esc(copy.relatedCalloutBody)}</p>
  <a href="${esc(reportUrl)}" class="s-cta">${esc(copy.relatedCalloutCta)}</a>
</aside>`;

      // Inject right before </main> (first occurrence).
      const patched = existing.replace(/<\/main>/i, `${callout}\n</main>`);
      if (patched === existing) {
        // No </main> — skip silently rather than fail the build.
        continue;
      }
      fs.writeFileSync(hubHtml, patched, 'utf-8');
      logger(`[annual-report] linked from ${HUBS[locale]}/index.html`);
    } catch (err) {
      logger(`[annual-report] hub patch failed (${locale}): ${(err as Error).message}`);
    }
  }
}

// ── Plugin ────────────────────────────────────────────────────────

function patchAnnualReportSitemapIndex(distDir: string, dateStamp: string): void {
  const masterSitemap = path.join(distDir, 'sitemap.xml');
  if (!fs.existsSync(masterSitemap)) return;
  try {
    let idx = fs.readFileSync(masterSitemap, 'utf-8');
    if (!idx.includes('sitemap-annual-report.xml')) {
      idx = idx.replace(
        '</sitemapindex>',
        `  <sitemap>\n    <loc>${BASE_URL}/sitemap-annual-report.xml</loc>\n    <lastmod>${dateStamp}</lastmod>\n  </sitemap>\n</sitemapindex>`,
      );
    } else {
      idx = idx.replace(
        /(<loc>https:\/\/frontaliereticino\.ch\/sitemap-annual-report\.xml<\/loc>\s*<lastmod>)\d{4}-\d{2}-\d{2}(<\/lastmod>)/,
        `$1${dateStamp}$2`,
      );
    }
    fs.writeFileSync(masterSitemap, idx, 'utf-8');
  } catch (err) {
    console.warn('\x1b[33m[annual-report]\x1b[0m sitemap-index patch failed:', err);
  }
}

export function annualReportPlugin(rootDir: string): Plugin {
  return {
    name: 'annual-report-landing',
    apply: 'build',
    async closeBundle() {
      if (process.env.SKIP_ANNUAL_REPORT === '1') {
        console.log('\x1b[36m[annual-report]\x1b[0m skipped (SKIP_ANNUAL_REPORT=1)');
        return;
      }

      const distDir = path.resolve(rootDir, 'dist');
      // `dateStamp` is fixed once per build. This mirrors `aggregate()`'s
      // `generatedAt` so output stays byte-identical within a build.
      const dateStamp = new Date().toISOString().slice(0, 10);

      const meta = { generatedAt: dateStamp, pageUrl: `${BASE_URL}/${REPORT_SLUG.it}/` };
      const data: ReportData = {
        ads: adReadingRows(loadTicinoHistory(rootDir)),
        border: borderWaitRows(rootDir, dateStamp),
        wages: loadOfficialWages(rootDir),
        salaries: [],
        generatedAt: dateStamp,
      };
      data.salaries = sectorSalaryRows(loadTicinoAds(rootDir), data.wages);
      // Built before any page: a series without rows throws here.
      const csvFiles = [
        [DATA_CSV.ads, adsCsv(data.ads)],
        [DATA_CSV.border, borderCsv(data.border)],
        [DATA_CSV.salaries, salariesCsv(data.salaries, data.wages)],
        ...(['ads', 'border', 'salaries'] as const).map((series) =>
          [DATA_CSV_METADATA[series], csvMetadata(series, meta, data.wages)] as const),
      ];

      const collector = new WriteCollector({
        distDir,
        pluginName: 'annualReportPlugin',
      });
      const sitemapEntries: string[] = [];

      for (const locale of LOCALES) {
        const render = renderReport({ locale, data, distDir });

        if (render.wordCount < MIN_INDEXABLE_WORDS) {
          console.warn(
            `\x1b[33m[annual-report]\x1b[0m ${locale} below MIN_INDEXABLE_WORDS (${render.wordCount}) — will be noindex`,
          );
        }

        const indexPath = path.join(distDir, render.urlPath, 'index.html');
        const flatPath = path.join(distDir, render.urlPath.replace(/\/+$/, '') + '.html');
        collector.add(indexPath, render.html);
        collector.add(flatPath, render.html);

        sitemapEntries.push(
          `  <url>\n    <loc>${BASE_URL}${render.urlPath}</loc>\n    <changefreq>monthly</changefreq>\n    <priority>0.8</priority>\n  </url>`,
        );
      }

      for (const [file, content] of csvFiles) collector.add(path.join(distDir, 'data', file), content);

      // Sidecar link manifest — other plugins MAY read this to surface a
      // "read the annual report" link without duplicating data.
      const linkManifest = {
        generatedAt: data.generatedAt,
        urls: Object.fromEntries(
          LOCALES.map((l) => [l, `${BASE_URL}/${REPORT_SLUG[l]}/`.replace(/\/+/g, '/')]),
        ),
        title: Object.fromEntries(LOCALES.map((l) => [l, COPY[l].relatedCalloutTitle])),
      };
      collector.add(
        path.join(distDir, 'data', 'annual-report-link.json'),
        JSON.stringify(linkManifest, null, 2) + '\n',
      );

      // Dedicated sitemap (master-index patch is applied as always-run
      // below so it survives when other plugins regenerate sitemap.xml).
      if (sitemapEntries.length > 0) {
        const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemapEntries.join('\n')}\n</urlset>\n`;
        try {
          fs.mkdirSync(distDir, { recursive: true });
          const sitemapPath = path.join(distDir, 'sitemap-annual-report.xml');
          fs.writeFileSync(sitemapPath, sitemapXml, 'utf-8');
        } catch (err) {
          console.warn('\x1b[33m[annual-report]\x1b[0m sitemap write failed:', err);
        }
      }

      const t0 = Date.now();
      const written = await collector.flush();

      console.log(
        `\x1b[36m[annual-report]\x1b[0m Generated ${LOCALES.length} locale reports + ${csvFiles.length} data files — flushed ${written} files in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
      );

      // Always-run: patch sitemap.xml index `<lastmod>` for the
      // sitemap-annual-report.xml entry. Only when our sitemap exists in
      // dist (either freshly written or restored from cache).
      if (fs.existsSync(path.join(distDir, 'sitemap-annual-report.xml'))) {
        patchAnnualReportSitemapIndex(distDir, dateStamp);
      }

      // Always-run: post-process job-market hubs (idempotent — sentinel-
      // guarded). The hubs are emitted by jobMarketSnapshotPlugin and may
      // have just been freshly written (or restored from THAT plugin's
      // cache), so on cache hit they still need the annual-report callout
      // injected. Runs after our own work so the dist/ structure is settled.
      patchJobMarketHubs(distDir, (msg) => console.log(`\x1b[36m${msg}\x1b[0m`));
    },
  };
}
