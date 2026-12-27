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
 * they emit (outside `#root`, so the SPA never touches it). The chrome is a
 * 1:1 server-side equivalent of what `<SubTabNav>` renders in the SPA — same
 * tokens, same aria attributes, same sub-tab set, same "active" styling — so
 * the first paint matches what the SPA would hydrate to if it were allowed.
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
 * Minimal inline SVG icons that visually match the lucide-react icons used by
 * `<SubTabNav>` in App.tsx. Each returns a stringified `<svg>` element sized
 * 16×16 on mobile and 18×18 on desktop (via CSS classes).
 */
const ICON_SVG: Record<string, string> = {
  // comparators
  exchange: '<path d="M16 3l4 4-4 4"/><path d="M20 7H4"/><path d="M8 21l-4-4 4-4"/><path d="M4 17h16"/>',
  banks: '<path d="M3 21h18"/><path d="M3 10h18"/><path d="M5 6l7-3 7 3"/><path d="M4 10v11"/><path d="M20 10v11"/><path d="M8 14v3"/><path d="M12 14v3"/><path d="M16 14v3"/>',
  health: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>',
  mobile: '<rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12" y2="18"/>',
  shopping: '<circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/>',
  costOfLiving: '<path d="M4 10h12"/><path d="M4 14h9"/><path d="M19 6a4 4 0 0 0-4-4H4v20h11a4 4 0 0 0 0-8"/>',
  jobs: '<rect x="2" y="7" width="20" height="14" rx="2" ry="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  renovation: '<path d="M15 12l-8.5 8.5a2.12 2.12 0 1 1-3-3L12 9"/><path d="M17.64 15L22 10.64"/><path d="M20.91 11.7l-1.25-1.25c-.6-.6-.93-1.4-.93-2.25v-.86L16.01 4.6a5.56 5.56 0 0 0-3.94-1.64H9l.92.82A6.18 6.18 0 0 1 12 8.4v1.56l2 2h2.47l2.26 1.91"/>',
  // guida
  firstDay: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="M12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
  permits: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  border: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  unemployment: '<path d="M11 17.25C11 17.25 10.5 15.25 8 15.25s-3 2-3 3.75C5 20.75 6.5 22 8 22s3-1.25 3-2.75c0-.5-.22-1-.46-1.41"/><path d="M13 6.75c0 .5.22 1 .46 1.41"/><path d="M16 15.25c-2.5 0-3 2-3 3.75C13 20.75 14.5 22 16 22s3-1.25 3-2.75-1-3.75-3-4z"/><path d="M8 8.75s-.5 2-3 2-3-2-3-3.75S3.5 4 5 4s3 1.25 3 2.75c0 .5-.22 1-.46 1.41"/>',
  carTransfer: '<circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/><path d="M5 17H3v-6l2-5h9l4 5h1a2 2 0 0 1 2 2v4h-2"/><path d="M9 17h6"/>',
  carCost: '<circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/><path d="M5 17H3v-6l2-5h9l4 5h1a2 2 0 0 1 2 2v4h-2"/><path d="M9 17h6"/>',
  permitCompare: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  borderMap: '<polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"/><line x1="8" y1="2" x2="8" y2="18"/><line x1="16" y1="6" x2="16" y2="22"/>',
  // stats
  statsOverview: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
  livability: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
  jobsObservatory: '<rect x="2" y="7" width="20" height="14" rx="2" ry="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  salaryCompare: '<polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/>',
  trafficHistory: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  unemploymentStats: '<line x1="3" y1="3" x2="3" y2="21"/><line x1="3" y1="21" x2="21" y2="21"/><rect x="7" y="13" width="3" height="6"/><rect x="13" y="9" width="3" height="10"/><rect x="19" y="5" width="3" height="14"/>',
  mortgageComparison: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  fuelPrices: '<line x1="3" y1="22" x2="15" y2="22"/><line x1="4" y1="9" x2="14" y2="9"/><path d="M14 22V4a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v18"/><path d="M14 13h2a2 2 0 0 1 2 2v2a2 2 0 0 0 2 2h0a2 2 0 0 0 2-2V9.83a2 2 0 0 0-.59-1.42L18 5"/>',
  // calculator — mirror App.tsx icon choices (Calculator / Sparkles / FileText / ClipboardList / Gift / Baby / Home / TrendingUp)
  calculatorBase: '<rect x="4" y="2" width="16" height="20" rx="2"/><line x1="8" y1="6" x2="16" y2="6"/><line x1="16" y1="14" x2="16" y2="18"/><path d="M16 10h.01"/><path d="M12 10h.01"/><path d="M8 10h.01"/><path d="M12 14h.01"/><path d="M8 14h.01"/><path d="M12 18h.01"/><path d="M8 18h.01"/>',
  calcWhatif: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/>',
  calcPayslip: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/>',
  calcRal: '<rect x="8" y="2" width="8" height="4" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
  calcBonus: '<polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><line x1="12" y1="22" x2="12" y2="7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/>',
  calcParentalLeave: '<path d="M9 12h.01"/><path d="M15 12h.01"/><path d="M10 16c.5.3 1.2.5 2 .5s1.5-.2 2-.5"/><path d="M19 6.3a9 9 0 0 1 1.8 3.9 2 2 0 0 1 0 3.6 9 9 0 0 1-17.6 0 2 2 0 0 1 0-3.6A9 9 0 0 1 12 3c2 0 3.5 1.1 3.5 2.5s-.9 2.5-2 2.5c-.8 0-1.5-.4-1.5-1"/>',
  calcResidency: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  calcSalaryQuiz: '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
  // fisco
  withholdingRates: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/>',
  calendar: '<path d="M8 2v4"/><path d="M16 2v4"/><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M3 10h18"/>',
  ristorni: '<path d="M5 21v-6"/><path d="M12 21V3"/><path d="M19 21V9"/>',
  pension: '<path d="M11 17h3v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-3a3.16 3.16 0 0 0 2-2h1a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1h-1a5 5 0 0 0-2-4V3a4 4 0 0 0-3.2 1.6l-.3.4H11a6 6 0 0 0-6 6v1a5 5 0 0 0 2 4v3a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1z"/><path d="M16 10h.01"/><path d="M2 8v1a2 2 0 0 0 2 2h1"/>',
  taxCredit: '<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 17.5v-11"/>',
  // vita
  livingIt: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><path d="M16 3.128a4 4 0 0 1 0 7.744"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><circle cx="9" cy="7" r="4"/>',
  companies: '<path d="M10 12h4"/><path d="M10 8h4"/><path d="M14 21v-3a2 2 0 0 0-4 0v3"/><path d="M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2"/><path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/>',
  schools: '<path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/>',
  nursery: '<path d="M14 21v-3a2 2 0 0 0-4 0v3"/><path d="M18 5v16"/><path d="m4 6 7.106-3.79a2 2 0 0 1 1.788 0L20 6"/><path d="m6 11-3.52 2.147a1 1 0 0 0-.48.854V19a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5a1 1 0 0 0-.48-.853L18 11"/><path d="M6 5v16"/><circle cx="12" cy="9" r="2"/>',
  places: '<path d="m8 3 4 8 5-5 5 15H2L8 3z"/>',
  transport: '<path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/>',
};

function renderIcon(key: string): string {
  const paths = ICON_SVG[key] ?? '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="shrink-0 md:w-[18px] md:h-[18px]">${paths}</svg>`;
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
  // The app draws no bar of its own on the job board: this one stays for good,
  // and as tabs with no script for the arrows it would let Tab reach one link.
  const asTabs = hub !== 'job-board';
  const tabsHtml = items
    .map((spec) => {
      const isActive = spec.key === activeKey;
      const href = buildSubTabHref(effectiveHub, spec, locale);
      const label = labels[spec.labelKey];
      const activeClasses = isActive
        ? 'bg-tab-active-bg text-tab-active-text ring-2 ring-tab-active-border'
        : 'text-tab-inactive-text hover:bg-tab-hover-bg';
      const cls = `flex items-center md:flex-col gap-2 md:gap-0.5 px-3 md:px-1 py-2 md:py-1.5 min-h-[44px] md:min-h-0 rounded-xl text-sm font-semibold transition-[color,background-color,border-color,box-shadow] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 shrink-0 md:shrink ${activeClasses}`;
      const tabAttrs = asTabs ? ` role="tab" aria-selected="${isActive}" tabindex="${isActive ? 0 : -1}"` : '';
      const activeAttrs = isActive ? ' data-subtab-active="true" aria-current="page"' : '';
      return `<a href="${esc(href)}"${tabAttrs}${activeAttrs} class="${cls}" data-subtab-key="${esc(spec.key)}">
  ${renderIcon(spec.iconKey)}
  <span class="leading-tight text-center whitespace-nowrap md:whitespace-normal md:w-full md:line-clamp-2">${esc(label)}</span>
</a>`;
    })
    .join('\n  ');

  // font-sans: the app mounts the bar in its own font; in the static body font a
  // label stays on one line that then wraps (fisco on desktop, +17px).
  return `<nav class="seo-hub-subnav border-t border-edge bg-surface font-sans" aria-label="Hub navigation" data-hub="${esc(hub)}">
  <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-2 md:py-3">
    <div class="relative md:static">
      <div${asTabs ? ' role="tablist"' : ''} class="flex md:grid md:grid-cols-8 gap-1.5 overflow-x-auto md:overflow-x-visible scrollbar-hide pr-8 md:pr-0 py-1">
        ${tabsHtml}
      </div>
      <div aria-hidden="true" class="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-surface to-transparent md:hidden"></div>
    </div>
  </div>
</nav>`;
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
 *   - `<nav class="seo-hub-subnav">` — 1:1 parity with `<SubTabNav>` in the SPA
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
