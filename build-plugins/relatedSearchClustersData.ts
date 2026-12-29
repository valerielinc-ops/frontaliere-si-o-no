/**
 * Pure data + types for relatedSearchClustersPlugin.ts.
 *
 * Extracted to keep the main plugin file focused on emission logic. No I/O,
 * no side effects, no DOM. Locale copy lives here so translation drift can
 * be reviewed in one place.
 */

import type { Locale } from '../services/i18n';

export const SUPPORTED_LOCALES: ReadonlyArray<Locale> = ['it', 'en', 'de', 'fr'] as const;

export const LOCALE_PREFIX: Record<Locale, string> = {
  it: '',
  en: '/en',
  de: '/de',
  fr: '/fr',
};

export const OG_LOCALE: Record<Locale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

/** Known Swiss cities used to detect a city suffix in `sampleTerms[0]`. */
export const KNOWN_CITIES: ReadonlyArray<string> = [
  'Lugano-Paradiso', 'Locarno-Muralto',
  'Lugano', 'Bellinzona', 'Mendrisio', 'Locarno', 'Chiasso',
  'Chur', 'Davos', 'St. Moritz',
  'Sion', 'Brig', 'Visp', 'Martigny', 'Monthey', 'Sierre',
  'Zürich', 'Zurich', 'Basel', 'Bern', 'Geneva', 'Genève', 'Lausanne',
  'Winterthur', 'Lucerne', 'Luzern', 'Fribourg', 'Neuchâtel', 'Neuchatel',
  'Aarau', 'Zug', 'Schaffhausen', 'Thun', 'Biel', 'Bienne',
];

export interface CandidateEntry {
  slug: string;
  locale: Locale;
  jobCount: number;
  sampleJobIds?: string[];
  sampleTerms?: string[];
  editorialCollision: unknown;
  gscMatch?: boolean;
}

export interface CandidatesFile {
  generatedAt?: string;
  candidates: CandidateEntry[];
}

/**
 * Matching facts needed by a non-owning BUILD_LOCALE shard. The full job rows
 * stay on the owning shard; these fields are the complete cross-locale
 * contract used for paths, floor decisions, hub ranking and canton mirrors.
 */
export interface RelatedSearchClusterSummaryEntry {
  key: string;
  keyword: string;
  city: string | null;
  matchingJobCount: number;
  floorFillJobCount: number;
  /** Positions in the shared live inventory, only for candidates that need floor fill. */
  floorFillMatchIndexes?: number[];
  legacyCantonGroup: string;
}

export interface RelatedSearchClustersSummaryFile {
  version: 3;
  candidateCount: number;
  jobCount: number;
  jobInventoryDigest: string;
  entries: RelatedSearchClusterSummaryEntry[];
  skippedKeys: string[];
}

export interface EnrichedFaq {
  // Wire format produced by `scripts/enrich-related-search-clusters.mjs`
  // (and historical entries in `data/related-search-enriched.json`).
  q: string;
  a: string;
}

export interface EnrichedEntry {
  slug: string;
  locale: Locale;
  keyword: string;
  city: string | null;
  intro: string;
  faqs: EnrichedFaq[];
}

export interface EnrichedFile {
  entries: Record<string, EnrichedEntry>;
}

export interface RawJob {
  id?: string;
  slug?: string;
  slugByLocale?: Partial<Record<Locale, string>>;
  title?: string;
  titleByLocale?: Partial<Record<Locale, string>>;
  description?: string;
  descriptionByLocale?: Partial<Record<Locale, string>>;
  company?: string;
  companyKey?: string;
  companyDomain?: string;
  location?: string;
  addressLocality?: string;
  canton?: string;
  contract?: string;
  postedDate?: string;
  datePosted?: string;
  salarySource?: string;
  currency?: string;
  salaryMin?: number | string | null;
  salaryMax?: number | string | null;
  needsRetranslation?: boolean | Partial<Record<Locale, boolean>>;
  expired?: boolean;
  expiredAt?: string;
  sourceUrl?: string;
  sourceIdentity?: string;
}

export interface LocaleCopy {
  homeBreadcrumb: string;
  jobsBreadcrumb: string;
  searchBreadcrumb: string;
  taglineSingular: (n: number, kw: string, city: string | null) => string;
  /** "1 offerta aperta" / "12 offene Stellen": the count shown in the H1. */
  openCount: (n: number) => string;
  introSummary: string;
  faqSummary: string;
  relatedHeading: string;
  hubH1: string;
  hubIntro: (n: number) => string;
  hubTitle: string;
  hubDescription: string;
  ctaAllJobs: string;
  ctaCalculator: string;
  pageNavigatorLabel: string;
  citySectionLabel: string;
  alphabeticalLabel: string;
  /** H1 suffix used when matchingJobs.length === 0 — forward-framed
   *  ("alert quotidiano" / "daily alert") so the static-body H1 differs
   *  from <title> without surfacing a "0 offerte" negative-signal. */
  alertCta: string;
  publicTender: {
    headline: (city: string) => string;
    h1: (city: string, count: number) => string;
    description: (city: string, count: number) => string;
    intro: (city: string, count: number) => string;
    bridgeTitle: (city: string) => string;
    bridgeDescription: (city: string, count: number) => string;
    bridgeBody: (city: string, count: number) => string;
    bridgeCta: string;
    portalLabel: string;
  };
}

const countNoun = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export const COPY: Record<Locale, LocaleCopy> = {
  it: {
    homeBreadcrumb: 'Home',
    jobsBreadcrumb: 'Cerca lavoro Ticino',
    searchBreadcrumb: 'Ricerche',
    taglineSingular: (n, kw, city) =>
      city
        ? `${countNoun(n, 'offerta di lavoro', 'offerte di lavoro')} per "${kw}" a ${city}, ${n === 1 ? 'aggiornata' : 'aggiornate'} ogni giorno.`
        : `${countNoun(n, 'offerta di lavoro', 'offerte di lavoro')} per "${kw}", ${n === 1 ? 'aggiornata' : 'aggiornate'} ogni giorno.`,
    openCount: (n) => (n === 1 ? '1 offerta aperta' : `${n} offerte aperte`),
    introSummary: 'Cosa cercare per questa posizione',
    faqSummary: 'Domande frequenti',
    relatedHeading: 'Ricerche correlate',
    hubH1: 'Tutte le ricerche di lavoro',
    hubIntro: (n) => `Indice di ${n} ricerche specifiche per il mercato del lavoro ticinese, con offerte aggiornate ogni giorno.`,
    hubTitle: 'Tutte le ricerche di lavoro',
    hubDescription: 'Indice completo delle ricerche di lavoro per frontalieri italo-svizzeri.',
    ctaAllJobs: 'Tutte le offerte',
    ctaCalculator: 'Calcola stipendio netto',
    pageNavigatorLabel: 'Pagina',
    citySectionLabel: 'Per città',
    alphabeticalLabel: 'Altre ricerche',
    alertCta: 'alert quotidiano nuove offerte',
    publicTender: {
      headline: (city) => `Concorsi pubblici a ${city}`,
      h1: (city, count) => `Concorsi pubblici a ${city} — ${countNoun(count, 'annuncio', 'annunci')} di enti pubblici`,
      description: (city, count) => `${countNoun(count, 'annuncio selezionato', 'annunci selezionati')} da enti pubblici a ${city}. Consulta bandi, requisiti e scadenze sul portale ufficiale del Canton Ticino.`,
      intro: (city, count) => `La selezione comprende ${countNoun(count, 'annuncio pubblicato', 'annunci pubblicati')} da enti pubblici con sede a ${city}. Per il testo integrale dei bandi, i requisiti e le scadenze fa fede il portale ufficiale del Canton Ticino. Le schede ufficiali riportano il grado di occupazione, la classe salariale e le modalità di candidatura: verifica le condizioni del singolo annuncio prima di inviare la domanda.`,
      bridgeTitle: (city) => `Concorsi pubblici a ${city} | Frontaliere Ticino`,
      bridgeDescription: (city, count) => `La selezione per ${city} mostra ${countNoun(count, 'annuncio', 'annunci')} di enti pubblici. Consulta bandi, requisiti e scadenze sul portale ufficiale del Canton Ticino.`,
      bridgeBody: (city, count) => `La selezione locale per ${city} comprende ${countNoun(count, 'annuncio', 'annunci')} di enti pubblici. Consulta il portale ufficiale per i bandi, i requisiti e le scadenze aggiornate.`,
      bridgeCta: 'Apri la pagina dei concorsi pubblici in Ticino',
      portalLabel: 'Portale ufficiale concorsi.ti.ch',
    },
  },
  en: {
    homeBreadcrumb: 'Home',
    jobsBreadcrumb: 'Find jobs Ticino',
    searchBreadcrumb: 'Searches',
    taglineSingular: (n, kw, city) =>
      city
        ? `${countNoun(n, 'job', 'jobs')} matching "${kw}" in ${city}, updated daily.`
        : `${countNoun(n, 'job', 'jobs')} matching "${kw}", updated daily.`,
    openCount: (n) => (n === 1 ? '1 open position' : `${n} open positions`),
    introSummary: 'About these jobs',
    faqSummary: 'Frequently asked questions',
    relatedHeading: 'Related searches',
    hubH1: 'All job searches',
    hubIntro: (n) => `Index of ${n} specific searches for the Ticino labour market, with daily-refreshed openings.`,
    hubTitle: 'All job searches',
    hubDescription: 'Full index of job searches for Italian-Swiss cross-border workers.',
    ctaAllJobs: 'All openings',
    ctaCalculator: 'Calculate net salary',
    pageNavigatorLabel: 'Page',
    citySectionLabel: 'By city',
    alphabeticalLabel: 'Other searches',
    alertCta: 'daily alert for new openings',
    publicTender: {
      headline: (city) => `Public sector jobs in ${city}`,
      h1: (city, count) => `Public sector jobs in ${city} — ${countNoun(count, 'public listing', 'public listings')}`,
      description: (city, count) => `${countNoun(count, 'listing', 'listings')} selected from public employers in ${city}. Check the official Canton Ticino portal for competition details, requirements and deadlines.`,
      intro: (city, count) => `This selection includes ${countNoun(count, 'listing', 'listings')} from public employers based in ${city}. The official Canton Ticino portal is the source for full competition notices, requirements and deadlines. Official notices also state workload, salary class and application steps. These job-board listings do not replace the official notice for each competition; verify its current terms before applying.`,
      bridgeTitle: (city) => `Public sector jobs in ${city} | Frontaliere Ticino`,
      bridgeDescription: (city, count) => `The selection for ${city} shows ${countNoun(count, 'public employer listing', 'public employer listings')}. Check the official Canton Ticino portal for notices, requirements and deadlines.`,
      bridgeBody: (city, count) => `The local selection for ${city} contains ${countNoun(count, 'listing', 'listings')} from public employers. Check the official portal for competition notices, requirements and current deadlines.`,
      bridgeCta: 'Open the public sector jobs page for Ticino',
      portalLabel: 'Official concorsi.ti.ch portal',
    },
  },
  de: {
    homeBreadcrumb: 'Home',
    jobsBreadcrumb: 'Jobs im Tessin',
    searchBreadcrumb: 'Suchen',
    taglineSingular: (n, kw, city) =>
      city
        ? `${countNoun(n, 'Stelle', 'Stellen')} für "${kw}" in ${city}, täglich aktualisiert.`
        : `${countNoun(n, 'Stelle', 'Stellen')} für "${kw}", täglich aktualisiert.`,
    openCount: (n) => (n === 1 ? '1 offene Stelle' : `${n} offene Stellen`),
    introSummary: 'Über diese Stellen',
    faqSummary: 'Häufige Fragen',
    relatedHeading: 'Verwandte Suchen',
    hubH1: 'Alle Suchen',
    hubIntro: (n) => `Index von ${n} spezifischen Suchen für den Tessiner Arbeitsmarkt, mit täglich aktualisierten Inseraten.`,
    hubTitle: 'Alle Suchen',
    hubDescription: 'Vollständiger Index der Stellensuchen für italienisch-schweizerische Grenzgänger.',
    ctaAllJobs: 'Alle Stellen',
    ctaCalculator: 'Nettolohn berechnen',
    pageNavigatorLabel: 'Seite',
    citySectionLabel: 'Nach Stadt',
    alphabeticalLabel: 'Weitere Suchen',
    alertCta: 'täglicher Alert für neue Inserate',
    publicTender: {
      headline: (city) => `Öffentliche Stellen in ${city}`,
      h1: (city, count) => `Öffentliche Stellen in ${city} — ${countNoun(count, 'Inserat', 'Inserate')} öffentlicher Arbeitgeber`,
      description: (city, count) => `${countNoun(count, 'ausgewähltes Inserat', 'ausgewählte Inserate')} öffentlicher Arbeitgeber in ${city}. Ausschreibungen, Anforderungen und Fristen stehen im offiziellen Portal des Kantons Tessin.`,
      intro: (city, count) => `Diese Auswahl umfasst ${countNoun(count, 'Inserat', 'Inserate')} öffentlicher Arbeitgeber am Standort ${city}. Für vollständige Ausschreibungen, Anforderungen und Fristen ist das offizielle Portal des Kantons Tessin maßgeblich. Offizielle Ausschreibungen nennen auch Beschäftigungsgrad, Lohnklasse und Bewerbungsverfahren. Diese Jobboard-Einträge ersetzen den offiziellen Ausschreibungstext nicht; prüfe vor der Bewerbung immer die aktuellen Bedingungen der jeweiligen Stelle im offiziellen Text.`,
      bridgeTitle: (city) => `Öffentliche Stellen in ${city} | Frontaliere Ticino`,
      bridgeDescription: (city, count) => `Die Auswahl für ${city} zeigt ${countNoun(count, 'Inserat', 'Inserate')} öffentlicher Arbeitgeber. Ausschreibungen, Anforderungen und Fristen finden Sie im offiziellen Portal des Kantons Tessin.`,
      bridgeBody: (city, count) => `Die lokale Auswahl für ${city} umfasst ${countNoun(count, 'Inserat', 'Inserate')} öffentlicher Arbeitgeber. Im offiziellen Portal finden Sie Ausschreibungen, Anforderungen und aktuelle Fristen.`,
      bridgeCta: 'Öffentliche Stellen im Tessin öffnen',
      portalLabel: 'Offizielles Portal concorsi.ti.ch',
    },
  },
  fr: {
    homeBreadcrumb: 'Home',
    jobsBreadcrumb: 'Trouver emploi Tessin',
    searchBreadcrumb: 'Recherches',
    taglineSingular: (n, kw, city) =>
      city
        ? `${countNoun(n, 'offre', 'offres')} pour "${kw}" à ${city}, ${n === 1 ? 'mise' : 'mises'} à jour quotidiennement.`
        : `${countNoun(n, 'offre', 'offres')} pour "${kw}", ${n === 1 ? 'mise' : 'mises'} à jour quotidiennement.`,
    openCount: (n) => (n === 1 ? '1 poste ouvert' : `${n} postes ouverts`),
    introSummary: 'À propos de ces offres',
    faqSummary: 'Questions fréquentes',
    relatedHeading: 'Recherches associées',
    hubH1: 'Toutes les recherches',
    hubIntro: (n) => `Index de ${n} recherches spécifiques pour le marché du travail tessinois, avec offres mises à jour quotidiennement.`,
    hubTitle: 'Toutes les recherches',
    hubDescription: 'Index complet des recherches d\'emploi pour les frontaliers italo-suisses.',
    ctaAllJobs: 'Toutes les offres',
    ctaCalculator: 'Calculer salaire net',
    pageNavigatorLabel: 'Page',
    citySectionLabel: 'Par ville',
    alphabeticalLabel: 'Autres recherches',
    alertCta: 'alerte quotidienne pour nouvelles offres',
    publicTender: {
      headline: (city) => `Emplois publics à ${city}`,
      h1: (city, count) => `Emplois publics à ${city} — ${countNoun(count, 'annonce', 'annonces')} d’employeurs publics`,
      description: (city, count) => `${countNoun(count, 'annonce sélectionnée', 'annonces sélectionnées')} auprès d’employeurs publics à ${city}. Consultez le portail officiel du canton du Tessin pour les concours, conditions et délais.`,
      intro: (city, count) => `Cette sélection comprend ${countNoun(count, 'annonce', 'annonces')} d’employeurs publics établis à ${city}. Le portail officiel du canton du Tessin fait foi pour le texte complet des concours, les conditions et les délais. Les fiches officielles indiquent aussi le taux d’activité, la classe salariale et les modalités de candidature. Ces annonces ne remplacent pas le texte officiel du concours ; vérifiez les conditions de chaque poste avant d’envoyer votre dossier.`,
      bridgeTitle: (city) => `Emplois publics à ${city} | Frontaliere Ticino`,
      bridgeDescription: (city, count) => `La sélection pour ${city} montre ${countNoun(count, 'annonce', 'annonces')} d’employeurs publics. Consultez le portail officiel du canton du Tessin pour les concours et les délais.`,
      bridgeBody: (city, count) => `La sélection locale pour ${city} comprend ${countNoun(count, 'annonce', 'annonces')} d’employeurs publics. Consultez le portail officiel pour les concours, les conditions et les délais à jour.`,
      bridgeCta: 'Voir les emplois publics au Tessin',
      portalLabel: 'Portail officiel concorsi.ti.ch',
    },
  },
};

/** Build the locale-specific template intro paragraph. */
export function buildTemplateIntro(opts: {
  locale: Locale;
  jobCount: number;
  keyword: string;
  city: string | null;
  topCompanies: ReadonlyArray<string>;
}): string {
  const { locale, jobCount, keyword, city, topCompanies } = opts;
  const citySuffix = city ? ` ${locale === 'it' ? 'a' : locale === 'fr' ? 'à' : 'in'} ${city}` : '';
  const top3 = topCompanies.length > 0 ? topCompanies.join(', ') : '';

  // Template intro is ~140-160 words to ensure visible-text/total-HTML ratio
  // exceeds the 10% Semrush threshold (audit:text-html-ratio gate). Each
  // paragraph adds context that's coherent and page-relevant — never filler:
  // (1) what the page lists + frontaliere context, (2) salary/permit angle,
  // (3) how to apply / next steps with cross-link to the calculator. Variability
  // comes from {jobCount}, {keyword}, {citySuffix}, {top3} so 1,500 pages
  // don't share boilerplate that would trigger doorway-page detection.
  if (locale === 'it') {
    const companyPart = top3 ? ` Le aziende che assumono di più in questo momento sono ${top3}.` : '';
    const cityClause = city ? `a ${city}` : 'in tutta la Svizzera italofona';
    return `In questa pagina trovi ${countNoun(jobCount, 'offerta di lavoro', 'offerte di lavoro')} per ${keyword}${citySuffix}. Le posizioni sono aggiornate ogni giorno e includono opportunità sia per chi vive in Svizzera sia per i lavoratori frontalieri residenti in Italia. Per ciascun annuncio puoi consultare il salario indicativo (quando disponibile), il tipo di contratto e la sede esatta.${companyPart} Per i frontalieri, una posizione ${cityClause} comporta valutazioni specifiche su permesso G, tassazione dell’accordo bilaterale, contributi previdenziali AVS/LPP e assicurazione malattia LAMal. Il salario lordo svizzero in CHF, una volta convertito in EUR e dedotti i contributi obbligatori, va confrontato con il costo della vita italiano e con i tempi di pendolarismo dal proprio comune di residenza. Visita le pagine dei singoli annunci per i dettagli completi su mansioni e requisiti, oppure usa il calcolatore di stipendio netto per stimare il guadagno reale e confrontare residenza B vs frontaliere G.`;
  }
  if (locale === 'en') {
    const companyPart = top3 ? ` Top hiring employers right now: ${top3}.` : '';
    const cityClause = city ? `in ${city}` : 'across Italian-speaking Switzerland';
    return `This page lists ${countNoun(jobCount, 'open position', 'open positions')} for ${keyword}${citySuffix}. Listings refresh every day and cover both Swiss residents and Italian cross-border workers. Each ad shows the salary range (when available), contract type, and exact location.${companyPart} For cross-border workers ("frontalieri"), a role ${cityClause} comes with specific considerations: G permit eligibility, taxation under the new bilateral agreement, AVS/LPP pension contributions, and LAMal/Italian health-insurance interplay. The gross CHF salary, once converted to EUR and net of mandatory contributions, should be weighed against Italian cost of living and the daily commute time from your home municipality. Open individual listings for full details on duties and requirements, or use the net-salary calculator to estimate real take-home pay and compare a Swiss B residence vs an Italian G frontaliere setup.`;
  }
  if (locale === 'de') {
    const companyPart = top3 ? ` Die wichtigsten Arbeitgeber, die aktuell einstellen: ${top3}.` : '';
    const cityClause = city ? `in ${city}` : 'im italienischsprachigen Teil der Schweiz';
    return `Auf dieser Seite finden Sie ${countNoun(jobCount, 'offene Stelle', 'offene Stellen')} für ${keyword}${citySuffix}. Die Inserate werden täglich aktualisiert und decken sowohl in der Schweiz wohnhafte als auch italienische Grenzgängerinnen und Grenzgänger ab. Jedes Inserat zeigt Lohnspanne (sofern verfügbar), Vertragsart und Arbeitsort.${companyPart} Für Grenzgänger ("frontalieri") bringt eine Stelle ${cityClause} spezifische Überlegungen mit sich: Bewilligung G, Besteuerung nach dem neuen Abkommen, AHV-/BVG-Beiträge sowie das Zusammenspiel von LAMal-Krankenversicherung und italienischem Gesundheitssystem. Der Schweizer Bruttolohn in CHF, umgerechnet in EUR und nach Abzug der Pflichtbeiträge, ist gegen die italienischen Lebenshaltungskosten und die Pendelzeit ab Ihrem Wohnort abzuwägen. Öffnen Sie die einzelnen Inserate für vollständige Angaben zu Aufgaben und Anforderungen oder nutzen Sie den Nettolohnrechner, um den realen Verdienst zu schätzen und Aufenthalt B mit Grenzgänger G zu vergleichen.`;
  }
  // fr
  const companyPart = top3 ? ` Les principaux employeurs qui recrutent actuellement : ${top3}.` : '';
  const cityClause = city ? `à ${city}` : 'dans toute la Suisse italophone';
  return `Cette page liste ${countNoun(jobCount, "offre d'emploi", "offres d'emploi")} pour ${keyword}${citySuffix}. Les annonces sont mises à jour chaque jour et concernent aussi bien les résidents suisses que les frontaliers italiens. Chaque annonce indique la fourchette de salaire (lorsqu'elle est disponible), le type de contrat et la localisation exacte.${companyPart} Pour les travailleurs frontaliers ("frontalieri"), un poste ${cityClause} implique des considérations spécifiques : permis G, fiscalité selon le nouvel accord bilatéral, cotisations AVS/LPP et articulation entre l'assurance-maladie LAMal suisse et le système italien. Le salaire brut suisse en CHF, converti en EUR et net des cotisations obligatoires, doit être mis en perspective avec le coût de la vie italien et le temps de trajet quotidien depuis votre commune de résidence. Consultez les annonces individuelles pour le détail des missions et des prérequis, ou utilisez le calculateur de salaire net pour estimer le revenu réel et comparer un séjour B avec un statut frontalier G.`;
}
