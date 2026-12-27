/**
 * Shared server-side hub chrome renderer for programmatic SEO landing pages.
 *
 * Why this exists (BUG-2 fix)
 * ---------------------------
 * The 6 programmatic-landing plugins (fuelDaily, weeklyEmployers,
 * jobMarketSnapshot, healthPremiumsLanding, borderWaitPages, orphanQueryLanding)
 * emit pages with `seoContentOutsideRoot: true`. The React SPA hydrates into
 * `#root` but — because parsePath sets `staticOverlay: true` for these URLs —
 * App.tsx suppresses its `<SubTabNav>` in lite-shell mode. The net effect is
 * that production pages render WITHOUT the canonical hub sub-navigation bar
 * users expect on `/confronti/*`, `/statistiche/*`, `/guida/*` hubs.
 *
 * Fix: plugins opt-in to rendering the hub sub-nav chrome in the static HTML
 * they emit (outside `#root`, so the SPA never touches it). The chrome looks
 * like what `<SubTabNav>` renders in the SPA — same tokens, same sub-tab set,
 * same "active" styling, through short `.hn-*` classes — so the first paint
 * matches what the SPA would hydrate to if it were allowed.
 *
 * Notes
 * -----
 * - Labels are baked in per locale (it/en/de/fr). We don't hit the i18n
 *   runtime because this module runs at build time in a pure-Node context.
 * - Anchor hrefs are constructed from a hub/sub-tab slug table derived from
 *   the shared `SLUG_TABLES` (services/routeSlugs.data.ts, #4315). Using
 *   build-time `<a href="...">` is intentional — the SPA will perform a full
 *   navigation when users click them, which is fine because the target is
 *   another hub (may itself be a programmatic landing).
 * - Inline SVG icons mirror lucide-react shapes (no runtime React import).
 */

import { esc } from '../htmlTemplate';
import { SLUG_TABLES } from '../../services/routeSlugs.data';
import { buildRootHubPath } from '../borderWaitData';

// ── Types ──────────────────────────────────────────────────────

export type HubLocale = 'it' | 'en' | 'de' | 'fr';

/** Identifier for a hub — matches the SPA tabs that draw a second bar, plus `job-board`. */
export type HubKey = 'calculator' | 'confronti' | 'fisco' | 'guida' | 'vita' | 'stats' | 'job-board' | 'blog';

/** Hero variants mirror the big coloured hero strips on SPA hubs. */
export type HubHeroVariant = 'green' | 'blue' | 'purple';

export interface HubHero {
  readonly title: string;
  readonly subtitle?: string;
  readonly variant?: HubHeroVariant;
}

export interface RenderHubChromeOpts {
  readonly hubKey: HubKey;
  readonly activeSubTab: string;
  readonly locale: HubLocale;
  readonly hero?: HubHero;
  /** Pre-rendered inner body HTML to wrap (e.g. the page's existing `<main>`). */
  readonly innerHtml: string;
}

// ── Slug tables (derived view of the shared SLUG_TABLES, see hubSlugsFor) ──

interface HubSlugs {
  readonly calcolatore: string;
  readonly confronti: string;
  readonly fisco: string;
  readonly guida: string;
  readonly vita: string;
  readonly stats: string;
  readonly jobBoard: string;
  readonly blog: string;
  readonly blogCh: string;
  // confronti sub-tab slugs
  readonly exchange: string;
  readonly banks: string;
  readonly health: string;
  readonly mobile: string;
  readonly shopping: string;
  readonly costOfLiving: string;
  readonly jobs: string;
  readonly renovation: string;
  // guida sub-tab slugs
  readonly firstDay: string;
  readonly permits: string;
  readonly border: string;
  readonly unemployment: string;
  readonly carTransfer: string;
  readonly carCost: string;
  readonly permitCompare: string;
  readonly borderMap: string;
  // stats sub-tab slugs
  readonly livability: string;
  readonly jobsObservatory: string;
  readonly salaryCompare: string;
  readonly trafficHistory: string;
  readonly unemploymentStats: string;
  readonly mortgageComparison: string;
  readonly fuelPrices: string;
  readonly healthPremiums: string;
  // fisco sub-tab slugs
  readonly taxReturnBase: string;
  readonly withholdingRates: string;
  readonly calendar: string;
  readonly holidays: string;
  readonly ristorni: string;
  readonly pension: string;
  readonly pillar3: string;
  readonly taxCredit: string;
  // vita sub-tab slugs
  readonly livingChBase: string;
  readonly livingIt: string;
  readonly companies: string;
  readonly schools: string;
  readonly nursery: string;
  readonly places: string;
  readonly transport: string;
  readonly municipalities: string;
  // calculator sub-tab slugs (mirror services/router.ts table)
  readonly calculatorBase: string;
  readonly calcWhatif: string;
  readonly calcPayslip: string;
  readonly calcRal: string;
  readonly calcBonus: string;
  readonly calcParentalLeave: string;
  readonly calcResidency: string;
  readonly calcSalaryQuiz: string;
}

/** Derives this module's renamed/subset view from the shared SLUG_TABLES (#4315). */
function hubSlugsFor(locale: HubLocale): HubSlugs {
  const t = SLUG_TABLES[locale];
  return {
    calcolatore: t.calcolatore,
    confronti: t.confronti,
    fisco: t.fisco,
    guida: t.guida,
    vita: t.vita,
    stats: t.stats,
    jobBoard: t.jobBoard, // cathedral-allow: TI hub-chrome registry key
    blog: t.blog,
    blogCh: t.blogCh,
    exchange: t.exchange,
    banks: t.banks,
    health: t.health,
    mobile: t.mobile,
    shopping: t.shopping,
    costOfLiving: t.costOfLiving,
    jobs: t.jobs,
    renovation: t.renovation,
    firstDay: t.firstDay,
    permits: t.permits,
    border: t.border,
    unemployment: t.unemployment,
    carTransfer: t.carTransfer,
    carCost: t.carCost,
    permitCompare: t.permitCompare,
    borderMap: t.borderMap,
    livability: t.livability,
    jobsObservatory: t.jobsObservatory,
    salaryCompare: t.salaryCompare,
    trafficHistory: t.trafficHistory,
    unemploymentStats: t.unemploymentStats,
    mortgageComparison: t.mortgageComparison,
    fuelPrices: t.fuelPrices,
    healthPremiums: t.healthPremiums,
    // The first fisco and vita tabs are the hub root, like the calculator one.
    taxReturnBase: '',
    withholdingRates: t.withholdingRates,
    calendar: t.calendar,
    holidays: t.holidays,
    ristorni: t.ristorni,
    pension: t.pension,
    pillar3: t.pillar3,
    taxCredit: t.taxCredit,
    livingChBase: '',
    livingIt: t.livingIT,
    companies: t.companies,
    schools: t.schools,
    nursery: t.nursery,
    places: t.places,
    transport: t.transport,
    municipalities: t.municipalities,
    // calculatorBase has no SLUG_TABLES equivalent — it's the calculator hub's
    // own landing (no sub-slug), always empty.
    calculatorBase: '',
    calcWhatif: t.whatif,
    calcPayslip: t.payslip,
    calcRal: t.ral,
    calcBonus: t.bonus,
    calcParentalLeave: t.parentalLeave,
    calcResidency: t.residency,
    calcSalaryQuiz: t.salaryQuiz,
  };
}

const HUB_SLUGS: Record<HubLocale, HubSlugs> = {
  it: hubSlugsFor('it'),
  en: hubSlugsFor('en'),
  de: hubSlugsFor('de'),
  fr: hubSlugsFor('fr'),
};

// ── Labels (baked-in per locale) ───────────────────────────────

interface HubLabels {
  // confronti
  readonly exchange: string;
  readonly banks: string;
  readonly health: string;
  readonly mobile: string;
  readonly shopping: string;
  readonly costOfLiving: string;
  readonly jobs: string;
  readonly renovation: string;
  // guida
  readonly firstDay: string;
  readonly permits: string;
  readonly border: string;
  readonly unemployment: string;
  readonly carTransfer: string;
  readonly carCost: string;
  readonly permitCompare: string;
  readonly borderMap: string;
  // stats
  readonly statsOverview: string;
  readonly livability: string;
  readonly jobsObservatory: string;
  readonly salaryCompare: string;
  readonly trafficHistory: string;
  readonly unemploymentStats: string;
  readonly mortgageComparison: string;
  readonly fuelPrices: string;
  // fisco
  readonly taxReturnBase: string;
  readonly withholdingRates: string;
  readonly calendar: string;
  readonly holidays: string;
  readonly ristorni: string;
  readonly pension: string;
  readonly pillar3: string;
  readonly taxCredit: string;
  // vita
  readonly livingChBase: string;
  readonly livingIt: string;
  readonly companies: string;
  readonly schools: string;
  readonly nursery: string;
  readonly places: string;
  readonly transport: string;
  readonly municipalities: string;
  // article sections
  readonly blog: string;
  readonly blogCh: string;
  // calculator
  readonly calculatorBase: string;
  readonly calcWhatif: string;
  readonly calcPayslip: string;
  readonly calcRal: string;
  readonly calcBonus: string;
  readonly calcParentalLeave: string;
  readonly calcResidency: string;
  readonly calcSalaryQuiz: string;
}

const HUB_LABELS: Record<HubLocale, HubLabels> = {
  it: {
    exchange: 'Cambio Valuta',
    banks: 'Conti Correnti',
    health: 'Assicurazione Sanitaria',
    mobile: 'Telefonia Mobile',
    shopping: 'Spesa Transfrontaliera',
    costOfLiving: 'Costo della Vita',
    jobs: 'Offerte Lavoro',
    renovation: 'Ristrutturazione',
    firstDay: 'Primo Giorno',
    permits: 'Permessi Lavoro',
    border: 'Dogane & Tempi',
    unemployment: 'Disoccupazione',
    carTransfer: 'Auto in CH',
    carCost: 'Costo Auto',
    permitCompare: 'G vs B',
    borderMap: 'Mappa Comuni',
    statsOverview: 'Panoramica',
    livability: 'Vivibilità',
    jobsObservatory: 'Osservatorio lavoro',
    salaryCompare: 'Stipendi',
    trafficHistory: 'Storico Traffico',
    unemploymentStats: 'Disoccupazione',
    mortgageComparison: 'Mutui',
    fuelPrices: 'Carburanti',
    calculatorBase: 'Calcolatore',
    calcWhatif: '✨ Cosa cambia se...',
    calcPayslip: 'Busta Paga',
    calcRal: 'RAL Netta',
    calcBonus: 'Calcolo Bonus',
    calcParentalLeave: 'Congedo Genitoriale',
    calcResidency: 'Cambio Residenza',
    calcSalaryQuiz: 'Quiz Stipendio',
    taxReturnBase: 'Dichiarazione',
    withholdingRates: 'Aliquote Fonte',
    calendar: 'Scadenze Fiscali',
    holidays: 'Festività Ticino 2026',
    ristorni: 'Ristorni',
    pension: 'Pensione',
    pillar3: '3° Pilastro',
    taxCredit: 'Credito Imposta',
    livingChBase: 'Vivere in CH',
    livingIt: 'Vivere in IT',
    companies: 'Aziende Ticino',
    schools: 'Scuole in Ticino',
    nursery: 'Asili Nido',
    places: 'Posti da Visitare',
    transport: 'Costi Trasporto',
    municipalities: 'Comuni Frontalieri',
    blog: 'Frontalieri',
    blogCh: 'Svizzera',
  },
  en: {
    exchange: 'Currency Exchange',
    banks: 'Bank Accounts',
    health: 'Health Insurance',
    mobile: 'Mobile Plans',
    shopping: 'Cross-Border Shopping',
    costOfLiving: 'Cost of Living',
    jobs: 'Job Offers',
    renovation: 'Renovation',
    firstDay: 'First Day',
    permits: 'Work Permits',
    border: 'Customs & Times',
    unemployment: 'Unemployment',
    carTransfer: 'Car Transfer',
    carCost: 'Car Costs',
    permitCompare: 'G vs B',
    borderMap: 'Border Map',
    statsOverview: 'Overview',
    livability: 'Livability',
    jobsObservatory: 'Jobs observatory',
    salaryCompare: 'Salaries',
    trafficHistory: 'Traffic History',
    unemploymentStats: 'Unemployment',
    mortgageComparison: 'Mortgages',
    fuelPrices: 'Fuel prices',
    calculatorBase: 'Calculator',
    calcWhatif: '✨ What if...',
    calcPayslip: 'Payslip',
    calcRal: 'Net Salary',
    calcBonus: 'Bonus Calc',
    calcParentalLeave: 'Parental Leave',
    calcResidency: 'Move Simulator',
    calcSalaryQuiz: 'Salary Quiz',
    taxReturnBase: 'Tax Return',
    withholdingRates: 'Tax Rates',
    calendar: 'Tax Deadlines',
    holidays: 'Ticino Holidays 2026',
    ristorni: 'Ristorni',
    pension: 'Pension',
    pillar3: '3rd Pillar',
    taxCredit: 'Tax Credit',
    livingChBase: 'Living in CH',
    livingIt: 'Living in IT',
    companies: 'Ticino Companies',
    schools: 'Schools in Ticino',
    nursery: 'Nurseries',
    places: 'Places to Visit',
    transport: 'Transport Costs',
    municipalities: 'Border Municipalities',
    blog: 'Cross-border',
    blogCh: 'Switzerland',
  },
  de: {
    exchange: 'Währungstausch',
    banks: 'Bankkonten',
    health: 'Krankenversicherung',
    mobile: 'Mobilfunk',
    shopping: 'Grenzgänger-Einkauf',
    costOfLiving: 'Lebenshaltungskosten',
    jobs: 'Stellenangebote',
    renovation: 'Renovierung',
    firstDay: 'Erster Tag',
    permits: 'Arbeitsbewilligungen',
    border: 'Zoll & Zeiten',
    unemployment: 'Arbeitslosigkeit',
    carTransfer: 'Auto ummelden',
    carCost: 'Autokosten',
    permitCompare: 'G vs B',
    borderMap: 'Grenzkarte',
    statsOverview: 'Übersicht',
    livability: 'Lebensqualität',
    jobsObservatory: 'Job-Observatorium',
    salaryCompare: 'Gehälter',
    trafficHistory: 'Verkehrshistorie',
    unemploymentStats: 'Arbeitslosigkeit',
    mortgageComparison: 'Hypotheken',
    fuelPrices: 'Spritpreise',
    calculatorBase: 'Rechner',
    calcWhatif: '✨ Was wäre wenn...',
    calcPayslip: 'Lohnabrechnung',
    calcRal: 'Nettogehalt',
    calcBonus: 'Bonus-Rechner',
    calcParentalLeave: 'Elternzeit',
    calcResidency: 'Umzugssimulator',
    calcSalaryQuiz: 'Gehaltsquiz',
    taxReturnBase: 'Steuererklärung',
    withholdingRates: 'Steuersaetze',
    calendar: 'Steuerfristen',
    holidays: 'Feiertage Tessin 2026',
    ristorni: 'Ristorni',
    pension: 'Rente',
    pillar3: '3. Säule',
    taxCredit: 'Steuergutschrift',
    livingChBase: 'Leben in CH',
    livingIt: 'Leben in IT',
    companies: 'Tessiner Firmen',
    schools: 'Schulen im Tessin',
    nursery: 'Kinderkrippen',
    places: 'Sehenswürdigkeiten',
    transport: 'Transportkosten',
    municipalities: 'Grenzgemeinden',
    blog: 'Grenzgänger',
    blogCh: 'Schweiz',
  },
  fr: {
    exchange: 'Change Devise',
    banks: 'Comptes Bancaires',
    health: 'Assurance Maladie',
    mobile: 'Téléphonie Mobile',
    shopping: 'Courses transfrontalières',
    costOfLiving: 'Coût de la vie',
    jobs: "Offres d'Emploi",
    renovation: 'Rénovation',
    firstDay: 'Premier Jour',
    permits: 'Permis de travail',
    border: 'Douane & Temps',
    unemployment: 'Chômage',
    carTransfer: 'Transfert auto',
    carCost: 'Coût auto',
    permitCompare: 'G vs B',
    borderMap: 'Carte Frontière',
    statsOverview: 'Aperçu',
    livability: 'Habitabilité',
    jobsObservatory: 'Observatoire emploi',
    salaryCompare: 'Salaires',
    trafficHistory: 'Historique Trafic',
    unemploymentStats: 'Chômage',
    mortgageComparison: 'Hypothèques',
    fuelPrices: 'Carburants',
    calculatorBase: 'Calculateur',
    calcWhatif: '✨ Et si...',
    calcPayslip: 'Fiche de paie',
    calcRal: 'Salaire Net',
    calcBonus: 'Calcul Bonus',
    calcParentalLeave: 'Congé Parental',
    calcResidency: 'Simulateur Déménagement',
    calcSalaryQuiz: 'Quiz Salaire',
    taxReturnBase: 'Déclaration',
    withholdingRates: 'Taux source',
    calendar: 'Échéances fiscales',
    holidays: 'Jours fériés Tessin 2026',
    ristorni: 'Ristorni',
    pension: 'Retraite',
    pillar3: '3ème Pilier',
    taxCredit: "Crédit d'impôt",
    livingChBase: 'Vivre en CH',
    livingIt: 'Vivre en IT',
    companies: 'Entreprises tessinoises',
    schools: 'Écoles au Tessin',
    nursery: 'Crèches',
    places: 'Lieux à visiter',
    transport: 'Coûts Transport',
    municipalities: 'Communes frontalières',
    blog: 'Frontaliers',
    blogCh: 'Suisse',
  },
};

// ── Inline SVG icons (mirror lucide-react) ─────────────────────

/**
 * The icons `<SubTabNav>` gets in App.tsx, with every lucide shape of an icon
 * joined into one path `d`: the bar is repeated on tens of thousands of pages
 * whose text-to-HTML ratio is audited, so it carries no byte it can do without.
 * Paint, stroke and size come from `.hn-a svg`.
 */
const ICON_PATH: Record<string, string> = {
  // comparators
  exchange: 'M16 3l4 4-4 4M20 7H4M8 21l-4-4 4-4M4 17h16',
  banks: 'M10 12h4M10 8h4M14 21v-3a2 2 0 0 0-4 0v3M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16',
  health: 'M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5',
  mobile: 'M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384',
  shopping: 'M7 21a1 1 0 1 0 2 0a1 1 0 1 0-2 0M18 21a1 1 0 1 0 2 0a1 1 0 1 0-2 0M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12',
  costOfLiving: 'M4 10h12M4 14h9M19 6a7.7 7.7 0 0 0-5.2-2A7.9 7.9 0 0 0 6 12c0 4.4 3.5 8 7.8 8 2 0 3.8-.8 5.2-2',
  jobs: 'M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16M4 6h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-16a2 2 0 0 1-2-2v-10a2 2 0 0 1 2-2z',
  renovation: 'M15 12l-9.373 9.373a1 1 0 0 1-3.001-3L12 9M18 15l4-4M21.5 11.5l-1.914-1.914A2 2 0 0 1 19 8.172v-.344a2 2 0 0 0-.586-1.414l-1.657-1.657A6 6 0 0 0 12.516 3H9l1.243 1.243A6 6 0 0 1 12 8.485V10l2 2h1.172a2 2 0 0 1 1.414.586L18.5 14.5',
  // guida
  firstDay: 'M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09zM12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2zM9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5',
  permits: 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z',
  border: 'M10 2h4M12 14l3-3M4 14a8 8 0 1 0 16 0a8 8 0 1 0-16 0',
  unemployment: 'M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0M4.93 4.93l4.24 4.24M14.83 9.17l4.24-4.24M14.83 14.83l4.24 4.24M9.17 14.83l-4.24 4.24M8 12a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
  carTransfer: 'M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2M5 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0M9 17h6M15 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  carCost: 'M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2M5 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0M9 17h6M15 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  permitCompare: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M16 3.128a4 4 0 0 1 0 7.744M22 21v-2a4 4 0 0 0-3-3.87M5 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
  borderMap: 'M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0zM15 5.764v15M9 3.236v15',
  // stats
  statsOverview: 'M3 5a9 3 0 1 0 18 0a9 3 0 1 0-18 0M3 5V19A9 3 0 0 0 21 19V5M3 12A9 3 0 0 0 21 12',
  livability: 'M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0M9 10a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  jobsObservatory: 'M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16M4 6h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-16a2 2 0 0 1-2-2v-10a2 2 0 0 1 2-2z',
  salaryCompare: 'M16 7h6v6M22 7l-8.5 8.5-5-5L2 17',
  trafficHistory: 'M12 6v6l4 2M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0',
  unemploymentStats: 'M3 3v16a2 2 0 0 0 2 2h16M18 17V9M13 17V5M8 17v-3',
  mortgageComparison: 'M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  fuelPrices: 'M14 13h2a2 2 0 0 1 2 2v2a2 2 0 0 0 4 0v-6.998a2 2 0 0 0-.59-1.42L18 5M14 21V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v16M2 21h13M3 9h11',
  // calculator
  calculatorBase: 'M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2h-12a2 2 0 0 1-2-2v-16a2 2 0 0 1 2-2zM8 6h8M16 14v4M16 10h.01M12 10h.01M8 10h.01M12 14h.01M8 14h.01M12 18h.01M8 18h.01',
  calcWhatif: 'M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594zM20 2v4M22 4h-4M2 20a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  calcPayslip: 'M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2zM14 2v5a1 1 0 0 0 1 1h5M10 9H8M16 13H8M16 17H8',
  calcRal: 'M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-2a1 1 0 0 1 1-1zM16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M12 11h4M12 16h4M8 11h.01M8 16h.01',
  calcBonus: 'M4 8h16a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1h-16a1 1 0 0 1-1-1v-2a1 1 0 0 1 1-1zM12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5',
  calcParentalLeave: 'M10 16c.5.3 1.2.5 2 .5s1.5-.2 2-.5M15 12h.01M19.38 6.813A9 9 0 0 1 20.8 10.2a2 2 0 0 1 0 3.6 9 9 0 0 1-17.6 0 2 2 0 0 1 0-3.6A9 9 0 0 1 12 3c2 0 3.5 1.1 3.5 2.5s-.9 2.5-2 2.5c-.8 0-1.5-.4-1.5-1M9 12h.01',
  calcResidency: 'M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  calcSalaryQuiz: 'M16 7h6v6M22 7l-8.5 8.5-5-5L2 17',
  // fisco
  withholdingRates: 'M4 6h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-16a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM10 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0M6 12h.01M18 12h.01',
  calendar: 'M8 2v4M16 2v4M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2v-14a2 2 0 0 1 2-2zM3 10h18',
  ristorni: 'M5 21v-6M12 21V3M19 21V9',
  pension: 'M11 17h3v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-3a3.16 3.16 0 0 0 2-2h1a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1h-1a5 5 0 0 0-2-4V3a4 4 0 0 0-3.2 1.6l-.3.4H11a6 6 0 0 0-6 6v1a5 5 0 0 0 2 4v3a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1zM16 10h.01M2 8v1a2 2 0 0 0 2 2h1',
  taxCredit: 'M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1ZM16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8M12 17.5v-11',
  // vita
  livingIt: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M16 3.128a4 4 0 0 1 0 7.744M22 21v-2a4 4 0 0 0-3-3.87M5 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
  companies: 'M10 12h4M10 8h4M14 21v-3a2 2 0 0 0-4 0v3M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16',
  schools: 'M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0zM22 10v6M6 12.5V16a6 3 0 0 0 12 0v-3.5',
  nursery: 'M14 21v-3a2 2 0 0 0-4 0v3M18 5v16M4 6l7.106-3.79a2 2 0 0 1 1.788 0L20 6M6 11l-3.52 2.147a1 1 0 0 0-.48.854V19a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5a1 1 0 0 0-.48-.853L18 11M6 5v16M10 9a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  places: 'M8 3l4 8 5-5 5 15H2L8 3z',
  transport: 'M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2M5 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0M9 17h6M15 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
};

function renderIcon(key: string): string {
  // The size the classes set, for the paint without them: a returning visitor may
  // hold a cached critical.css older than the page.
  return `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON_PATH[key] ?? ''}"/></svg>`;
}

// ── Sub-tab config per hub ─────────────────────────────────────

interface SubTabSpec {
  readonly key: string;
  readonly iconKey: string;
  readonly labelKey: keyof HubLabels;
  readonly slugKey: keyof HubSlugs;
}

/** Maps each SPA hub to its canonical 8 sub-tabs. Mirrors the `<SubTabNav>` lists in App.tsx. */
const HUB_SUB_TABS: Record<HubKey, readonly SubTabSpec[]> = {
  // calculator sub-tabs mirror App.tsx 1957-1973 (SubTabNav for activeTab==='calculator').
  // The first tab `calculator` is the hub root (`/calcola-stipendio/`) — its slugKey
  // points at `calculatorBase` which is an empty string, so buildSubTabHref's special-case
  // (see below) emits just `${prefix}/${hubSlug}/`.
  calculator: [
    { key: 'calculator', iconKey: 'calculatorBase', labelKey: 'calculatorBase', slugKey: 'calculatorBase' },
    { key: 'whatif', iconKey: 'calcWhatif', labelKey: 'calcWhatif', slugKey: 'calcWhatif' },
    { key: 'payslip', iconKey: 'calcPayslip', labelKey: 'calcPayslip', slugKey: 'calcPayslip' },
    { key: 'ral', iconKey: 'calcRal', labelKey: 'calcRal', slugKey: 'calcRal' },
    { key: 'bonus', iconKey: 'calcBonus', labelKey: 'calcBonus', slugKey: 'calcBonus' },
    { key: 'parental-leave', iconKey: 'calcParentalLeave', labelKey: 'calcParentalLeave', slugKey: 'calcParentalLeave' },
    { key: 'residency', iconKey: 'calcResidency', labelKey: 'calcResidency', slugKey: 'calcResidency' },
    { key: 'salary-quiz', iconKey: 'calcSalaryQuiz', labelKey: 'calcSalaryQuiz', slugKey: 'calcSalaryQuiz' },
  ],
  fisco: [
    { key: 'tax-return', iconKey: 'calcPayslip', labelKey: 'taxReturnBase', slugKey: 'taxReturnBase' },
    { key: 'withholding-rates', iconKey: 'withholdingRates', labelKey: 'withholdingRates', slugKey: 'withholdingRates' },
    { key: 'calendar', iconKey: 'calendar', labelKey: 'calendar', slugKey: 'calendar' },
    { key: 'holidays', iconKey: 'health', labelKey: 'holidays', slugKey: 'holidays' },
    { key: 'ristorni', iconKey: 'ristorni', labelKey: 'ristorni', slugKey: 'ristorni' },
    { key: 'pension', iconKey: 'pension', labelKey: 'pension', slugKey: 'pension' },
    { key: 'pillar3', iconKey: 'calcSalaryQuiz', labelKey: 'pillar3', slugKey: 'pillar3' },
    { key: 'tax-credit', iconKey: 'taxCredit', labelKey: 'taxCredit', slugKey: 'taxCredit' },
  ],
  confronti: [
    { key: 'exchange', iconKey: 'exchange', labelKey: 'exchange', slugKey: 'exchange' },
    { key: 'banks', iconKey: 'banks', labelKey: 'banks', slugKey: 'banks' },
    { key: 'health', iconKey: 'health', labelKey: 'health', slugKey: 'health' },
    { key: 'mobile', iconKey: 'mobile', labelKey: 'mobile', slugKey: 'mobile' },
    { key: 'shopping', iconKey: 'shopping', labelKey: 'shopping', slugKey: 'shopping' },
    { key: 'cost-of-living', iconKey: 'costOfLiving', labelKey: 'costOfLiving', slugKey: 'costOfLiving' },
    { key: 'jobs', iconKey: 'jobs', labelKey: 'jobs', slugKey: 'jobs' },
    { key: 'renovation', iconKey: 'renovation', labelKey: 'renovation', slugKey: 'renovation' },
  ],
  guida: [
    { key: 'first-day', iconKey: 'firstDay', labelKey: 'firstDay', slugKey: 'firstDay' },
    { key: 'permits', iconKey: 'permits', labelKey: 'permits', slugKey: 'permits' },
    { key: 'border', iconKey: 'border', labelKey: 'border', slugKey: 'border' },
    { key: 'unemployment', iconKey: 'unemployment', labelKey: 'unemployment', slugKey: 'unemployment' },
    { key: 'car-transfer', iconKey: 'carTransfer', labelKey: 'carTransfer', slugKey: 'carTransfer' },
    { key: 'car-cost', iconKey: 'carCost', labelKey: 'carCost', slugKey: 'carCost' },
    { key: 'permit-compare', iconKey: 'permitCompare', labelKey: 'permitCompare', slugKey: 'permitCompare' },
    { key: 'border-map', iconKey: 'borderMap', labelKey: 'borderMap', slugKey: 'borderMap' },
  ],
  vita: [
    { key: 'living-ch', iconKey: 'calcResidency', labelKey: 'livingChBase', slugKey: 'livingChBase' },
    { key: 'living-it', iconKey: 'livingIt', labelKey: 'livingIt', slugKey: 'livingIt' },
    { key: 'companies', iconKey: 'companies', labelKey: 'companies', slugKey: 'companies' },
    { key: 'schools', iconKey: 'schools', labelKey: 'schools', slugKey: 'schools' },
    { key: 'nursery', iconKey: 'nursery', labelKey: 'nursery', slugKey: 'nursery' },
    { key: 'places', iconKey: 'places', labelKey: 'places', slugKey: 'places' },
    { key: 'transport', iconKey: 'transport', labelKey: 'transport', slugKey: 'transport' },
    { key: 'municipalities', iconKey: 'livability', labelKey: 'municipalities', slugKey: 'municipalities' },
  ],
  stats: [
    { key: 'overview', iconKey: 'statsOverview', labelKey: 'statsOverview', slugKey: 'stats' },
    { key: 'livability', iconKey: 'livability', labelKey: 'livability', slugKey: 'livability' },
    { key: 'jobs-observatory', iconKey: 'jobsObservatory', labelKey: 'jobsObservatory', slugKey: 'jobsObservatory' },
    { key: 'salary-compare', iconKey: 'salaryCompare', labelKey: 'salaryCompare', slugKey: 'salaryCompare' },
    { key: 'traffic-history', iconKey: 'trafficHistory', labelKey: 'trafficHistory', slugKey: 'trafficHistory' },
    { key: 'unemployment', iconKey: 'unemploymentStats', labelKey: 'unemploymentStats', slugKey: 'unemploymentStats' },
    { key: 'mortgage', iconKey: 'mortgageComparison', labelKey: 'mortgageComparison', slugKey: 'mortgageComparison' },
    { key: 'fuel-prices', iconKey: 'fuelPrices', labelKey: 'fuelPrices', slugKey: 'fuelPrices' },
  ],
  // `job-board` has no sub-nav in the SPA (it is not one of the 6 top tabs
  // that render a SubTabNav). Plugins mapped here (weeklyEmployers,
  // orphanQueryLanding) render the `confronti` sub-nav with `jobs` active,
  // so users retain a consistent navigational anchor back into the hub tree;
  // App.tsx keeps that served bar on screen.
  'job-board': [],
  // Article pages have their own bar, see renderArticleSectionNav.
  blog: [],
};

/** Fallback hub → SPA hub for sub-nav purposes (`job-board` borrows confronti). */
const HUB_FALLBACK: Record<HubKey, HubKey> = {
  calculator: 'calculator',
  confronti: 'confronti',
  fisco: 'fisco',
  guida: 'guida',
  vita: 'vita',
  stats: 'stats',
  'job-board': 'confronti',
  blog: 'blog',
};

// ── URL builders ───────────────────────────────────────────────

function localePrefix(locale: HubLocale): string {
  return locale === 'it' ? '' : `/${locale}`;
}

function hubBaseKey(hub: HubKey): keyof HubSlugs {
  switch (hub) {
    case 'calculator':
      return 'calcolatore';
    case 'confronti':
      return 'confronti';
    case 'fisco':
      return 'fisco';
    case 'guida':
      return 'guida';
    case 'vita':
      return 'vita';
    case 'stats':
      return 'stats';
    case 'job-board':
      return 'jobBoard';
    case 'blog':
      return 'blog';
  }
}

function buildSubTabHref(hub: HubKey, spec: SubTabSpec, locale: HubLocale): string {
  // The border-wait hub moved to its own section; the previous guide URL 301s.
  if (hub === 'guida' && spec.key === 'border') return buildRootHubPath(locale);

  const slugs = HUB_SLUGS[locale];
  const prefix = localePrefix(locale);
  const hubSlug = slugs[hubBaseKey(hub)];
  // Stats overview is the section root — no sub-slug.
  if (hub === 'stats' && spec.key === 'overview') {
    return `${prefix}/${hubSlug}/`;
  }
  const subSlug = slugs[spec.slugKey];
  // Calculator base tab is the hub root (no sub-slug) — the SPA's first
  // calculator sub-tab `key:'calculator'` deep-links to `/calcola-stipendio/`.
  if (!subSlug) {
    return `${prefix}/${hubSlug}/`;
  }
  return `${prefix}/${hubSlug}/${subSlug}/`;
}

// ── Hero ───────────────────────────────────────────────────────

const HERO_GRADIENT: Record<HubHeroVariant, string> = {
  // Keep both ends dark enough for the inherited white hero text (WCAG AA).
  // The previous #10b981 → #059669 gradient fell below 4.5:1 across most of
  // the hero, which surfaced as a color-contrast warning on the comparisons hub.
  green: 'background:linear-gradient(135deg,#047857 0%,#065f46 100%);color:#fff',
  blue: 'background:linear-gradient(135deg,#2563eb 0%,#1d4ed8 100%);color:#fff',
  purple: 'background:linear-gradient(135deg,#7c3aed 0%,#6d28d9 100%);color:#fff',
};

function renderHero(hero: HubHero): string {
  const variant = hero.variant ?? 'green';
  const style = HERO_GRADIENT[variant];
  const subtitle = hero.subtitle
    ? `<p class="s-0E4V2z">${esc(hero.subtitle)}</p>`
    : '';
  return `<section class="seo-hub-hero" style="${style};padding:24px 0;margin:0 0 16px">
  <div class="s-OGWfQ9">
    <h1 class="s-ROO7BG">${esc(hero.title)}</h1>
    ${subtitle}
  </div>
</section>`;
}

// ── SubTabNav server renderer ──────────────────────────────────

function renderSubTabNav(hub: HubKey, activeKey: string, locale: HubLocale): string {
  const effectiveHub = HUB_FALLBACK[hub];
  const items = HUB_SUB_TABS[effectiveHub];
  if (!items || items.length === 0) return '';

  const labels = HUB_LABELS[locale];
  // Plain links, not tabs: nothing handles the arrow keys before the app mounts
  // its own bar, or ever on the job board, where this one stays.
  const linksHtml = items
    .map((spec) => {
      const activeAttrs = spec.key === activeKey ? ' data-subtab-active="true" aria-current="page"' : '';
      return `<a href="${esc(buildSubTabHref(effectiveHub, spec, locale))}"${activeAttrs} class="hn-a" data-subtab-key="${esc(spec.key)}">${renderIcon(spec.iconKey)}<span>${esc(labels[spec.labelKey])}</span></a>`;
    })
    .join('\n');

  // The .hn-* atoms stand for the utilities of <SubTabNav>: declared in
  // index.css and, for the first paint, in criticalCss.ts. `.hn` sets the app
  // font: in the static body font a label wraps only once the app starts.
  return `<nav class="seo-hub-subnav hn" aria-label="Hub navigation" data-hub="${esc(hub)}"><div class="hn-w"><div class="hn-r"><div class="hn-l">
${linksHtml}
</div></div></div></nav>`;
}

// ── Article section nav server renderer ────────────────────────

/**
 * First paint of `<ArticleSectionNav>` (components/navigation/ArticleSectionNav.tsx):
 * the two section links. The canton button arrives with the app, in the same row.
 */
function renderArticleSectionNav(activeSection: string, locale: HubLocale): string {
  const slugs = HUB_SLUGS[locale];
  const labels = HUB_LABELS[locale];
  const links = ([['frontaliere', 'blog'], ['svizzera', 'blogCh']] as const)
    .map(([section, key]) => {
      const isActive = section === activeSection;
      const activeClasses = isActive
        ? 'bg-tab-active-bg text-tab-active-text ring-2 ring-tab-active-border'
        : 'text-tab-inactive-text hover:bg-tab-hover-bg';
      return `<a href="${esc(`${localePrefix(locale)}/${slugs[key]}/`)}"${isActive ? ' aria-current="page"' : ''} data-article-section="${section}" class="inline-flex min-h-11 min-w-0 items-center justify-center rounded-xl px-2 text-sm font-semibold leading-tight transition-[color,background-color,border-color,box-shadow] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 sm:px-3 truncate ${activeClasses}"><span class="truncate">${esc(labels[key])}</span></a>`;
    })
    .join('\n      ');

  return `<nav class="seo-hub-subnav relative z-40 border-t border-edge bg-surface font-sans" aria-label="Hub navigation" data-hub="frontaliere">
  <div class="mx-auto max-w-7xl px-3 sm:px-6 lg:px-8">
    <div class="grid min-h-14 grid-cols-3 items-center gap-1 md:flex md:justify-start md:gap-1.5">
      ${links}
    </div>
  </div>
</nav>`;
}

// ── Public API ─────────────────────────────────────────────────

/**
 * Wrap static SEO page content in a server-rendered hub chrome (sub-nav + hero).
 *
 * The returned HTML is intended to be passed as `bodyHtml` to
 * `buildSeoPageHtml`. It wraps `innerHtml` with:
 *   - `<nav class="seo-hub-subnav">` — the look of `<SubTabNav>` in the SPA
 *   - optional `<section class="seo-hub-hero">`
 *
 * When `hubKey` has no sub-tabs in the SPA (e.g. `job-board`), a sensible
 * fallback hub is used (see {@link HUB_FALLBACK}).
 */
export function renderHubChrome(opts: RenderHubChromeOpts): string {
  const { subnavHtml, bodyHtml } = renderHubChromeSplit(opts);
  return `${subnavHtml}
${bodyHtml}`;
}

export interface HubChromeSplit {
  /** The `<nav class="seo-hub-subnav">` — intended to be rendered as a sibling of `<main>`. */
  readonly subnavHtml: string;
  /** Hero (optional) + inner content — intended to be rendered INSIDE `<main class="seo-static-content">`. */
  readonly bodyHtml: string;
}

/**
 * Split variant of {@link renderHubChrome}: returns the sub-nav separately from
 * the hero+content body.
 *
 * Rationale (visual parity with SPA)
 * ----------------------------------
 * On static SEO pages, the sub-nav previously rendered INSIDE
 * `<main class="seo-static-content">`, which is max-width-constrained and has
 * `padding-inline` applied per breakpoint. On SPA hubs, `<SubTabNav>` renders
 * as a SIBLING of `<main>`, spanning the full viewport. The two renderings
 * therefore produced visually-different sub-nav placements (static felt
 * "squished" / off-center at wide viewports where main has `margin-left:0`).
 *
 * This split lets callers render the sub-nav OUTSIDE `<main>` (between
 * `#root` and `main.seo-static-content`) so it matches the SPA DOM layout
 * exactly — same full-bleed band, same internal `max-w-7xl mx-auto` container.
 */
export function renderHubChromeSplit(opts: RenderHubChromeOpts): HubChromeSplit {
  const { hubKey, activeSubTab, locale, hero, innerHtml } = opts;
  const subnavHtml = hubKey === 'blog'
    ? renderArticleSectionNav(activeSubTab, locale)
    : renderSubTabNav(hubKey, activeSubTab, locale);
  const heroHtml = hero ? renderHero(hero) : '';
  return {
    subnavHtml,
    bodyHtml: `${heroHtml}
${innerHtml}`,
  };
}

/** Exported for tests — canonical sub-tab URL builder. */
export function hubSubTabHref(hub: HubKey, subKey: string, locale: HubLocale): string | null {
  const effectiveHub = HUB_FALLBACK[hub];
  const spec = HUB_SUB_TABS[effectiveHub].find((s) => s.key === subKey);
  if (!spec) return null;
  return buildSubTabHref(effectiveHub, spec, locale);
}
