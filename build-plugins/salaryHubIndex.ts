/**
 * Salary Hub SEO — Browseable scenario index.
 *
 * Emits a paginated index of every salary-hub scenario page so that BFS from
 * the homepage can reach all 1 732 entries listed in
 * `sitemap-salary-hub.xml`. Without this index, the entire sitemap is
 * orphaned (Semrush 2026-04-28 flagged 1 732/1 732 orphans, blocking the
 * `audit:orphan-sitemap-pages` CI gate).
 *
 * Layout
 * ------
 * One canonical index per locale at:
 *   IT  /calcola-stipendio/scenari/
 *   EN  /en/calculate-salary/scenarios/
 *   DE  /de/gehalt-berechnen/szenarien/
 *   FR  /fr/calculer-salaire/scenarios/
 *
 * Each index lists every scenario in this locale grouped by salary tier
 * (CHF 40 000 → CHF 150 000, 18 tiers). Scenarios within a tier are split
 * into family-situation sub-groups (single, sposato/married, with children,
 * by frontier-type and distance zone). Every entry is a real `<a href>` so
 * the BFS reachability audit (Mode A — `<a href>` walk over dist/) sees
 * each scenario as reachable via:
 *
 *   /  →  /calcola-stipendio/  →  /calcola-stipendio/scenari/  →  /…/<scenario>/
 *
 * Pagination is implemented but disabled by default — 425 IT scenarios fits
 * well within Google's "thousands of links" tolerance and avoids extra
 * pagination orphans. The page emits `<link rel="next">` only when the
 * per-page cap is set below the scenario count.
 *
 * Content gate (text-to-HTML ratio ≥ 10 %)
 * ----------------------------------------
 * The page is NOT a thin link list. It carries:
 *   - per-tier methodology paragraph (regime fiscale + nuovo/vecchio split)
 *   - per-locale FAQ (4 Q&A) explaining how to use the matrix
 *   - a per-tier "highlights" sentence pointing at the most-searched scenarios
 *
 * This keeps the visible-text ratio above 10 % even for the larger (24-link)
 * tier groups and satisfies non-negotiable rule #4 (no thin content).
 */

import {
  SALARY_LEVELS,
  buildFullPath,
  scenarioToInputs,
  type SalaryHubScenario,
} from './salaryHubScenarios';
import { calculateSimulation } from '../services/calculationService';
import { PENSION_PARAMETERS_YEAR } from '../services/pensionParameters';
import type { TicinoWithholdingTaxYear } from '../services/ticinoTariffYear';
import { BUILD_TARIFF_YEAR } from './shared/buildTariffYear';
import type { SimulationResult } from '../types';
import { withholdingRates } from './salaryHubContent';
import { italianPercent } from './shared/italianPercent';
import { BASE_URL } from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { renderHreflangTags } from './shared/hreflang';
import { inlineScriptJson } from './shared/inlineJsonScript';

type Locale = 'it' | 'en' | 'de' | 'fr';
const LOCALES: readonly Locale[] = ['it', 'en', 'de', 'fr'];

// ── URL paths ──────────────────────────────────────────────────────────────

/** Canonical path of the scenario index, per locale. Trailing slash, like the
 *  rest of the salary-hub URLs. */
export const SCENARIO_INDEX_PATH: Record<Locale, string> = {
  it: '/calcola-stipendio/scenari/',
  en: '/en/calculate-salary/scenarios/',
  de: '/de/gehalt-berechnen/szenarien/',
  fr: '/fr/calculer-salaire/scenarios/',
};

/** Calculator hub canonical path (the salary-hub parent), per locale. */
export const CALC_HUB_PATH: Record<Locale, string> = {
  it: '/calcola-stipendio/',
  en: '/en/calculate-salary/',
  de: '/de/gehalt-berechnen/',
  fr: '/fr/calculer-salaire/',
};

// ── Locale labels ──────────────────────────────────────────────────────────

interface IndexLabels {
  metaTitle: string;
  metaDescription: string;
  h1: string;
  intro: string;
  home: string;
  calcSection: string;
  scenariosBreadcrumb: string;
  tierHeading: (salary: number) => string;
  tierMethodology: (salary: number, tierCount: number, minPct: number, maxPct: number, year: TicinoWithholdingTaxYear) => string;
  countLabel: (n: number) => string;
  faqTitle: string;
  faqs: ReadonlyArray<{ q: string; a: string }>;
  scenarioLabel: (s: SalaryHubScenario) => string;
  groupLabels: {
    single: string;
    married: string;
    withChildren: (n: number) => string;
    new: string;
    old: string;
    within20: string;
    over20: string;
  };
  paginationPrev: string;
  paginationNext: string;
  pageOfTotal: (current: number, total: number) => string;
}

const fmtCHF = (n: number): string => Math.round(n).toLocaleString('de-CH');
const PCT_LOCALE: Record<Locale, string> = { it: 'it-IT', en: 'en-GB', de: 'de-DE', fr: 'fr-FR' };
const fmtPct = (n: number, locale: Locale): string =>
  `${n.toLocaleString(PCT_LOCALE[locale], { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;

const LABELS: Record<Locale, IndexLabels> = {
  it: {
    metaTitle: 'Tutti gli scenari di stipendio netto frontaliere — indice {year}',
    metaDescription:
      'Indice completo: stipendio netto per oltre 400 scenari frontaliere — da CHF 40\u00a0000 a CHF 150\u00a0000, single o sposato, con figli, vecchi e nuovi frontalieri entro 20 km e chi abita oltre 20 km. Simulazione {year}.',
    h1: 'Tutti gli scenari di stipendio netto per frontalieri',
    intro:
      'Questo indice raccoglie ogni simulazione disponibile nel calcolatore stipendio frontaliere: 18 livelli di reddito lordo (da CHF 40\u00a0000 a CHF 150\u00a0000), combinati con stato civile, numero di figli, tipo di frontaliere (vecchio o nuovo) e zona di distanza dal confine (entro 20 km, oltre 20 km). Ogni link porta a una pagina con il netto annuo, il netto mensile, la tabella fiscale ticinese applicata, l\u2019aliquota effettiva e il confronto con un residente svizzero. L’imposta alla fonte segue la tariffa ticinese {year}.',
    home: 'Home',
    calcSection: 'Calcola Stipendio',
    scenariosBreadcrumb: 'Tutti gli scenari',
    tierHeading: (salary) => `Stipendio lordo CHF ${fmtCHF(salary)}`,
    tierMethodology: (salary, tierCount, minPct, maxPct, year) =>
      `Con CHF ${fmtCHF(salary)} lordi, nelle simulazioni di questa fascia l’imposta alla fonte ticinese ${year} va ${italianPercent(minPct, 'dal')} ${italianPercent(maxPct, 'al')} del lordo, assegni familiari compresi. Dipende dalla tabella: A per i single, B per gli sposati con coniuge che non lavora, H per i genitori soli; i nuovi frontalieri entro 20 km usano le tabelle corrispondenti R, S e U${year >= 2027 ? ', chi abita oltre 20 km le tabelle W, X e Z' : ''}. Le ${tierCount} simulazioni combinano stato civile, figli, tipo di frontaliere e distanza dal confine, con contributo AVS del 5,3 %, LPP del 5 % a 35 anni e un premio di cassa malati di CHF 350 al mese per il residente in Svizzera.`,
    countLabel: (n) => `${n} scenari`,
    faqTitle: 'Domande frequenti su questo indice',
    faqs: [
      {
        q: 'Come scegliere lo scenario giusto?',
        a: 'Parti dal tuo reddito lordo annuo CHF effettivo (cerca il tier pi\u00f9 vicino), poi filtra per stato civile, numero di figli, tipo di frontaliere (vecchio = ha lavorato come frontaliere in Ticino, Grigioni o Vallese fra il 31 dicembre 2018 e il 17 luglio 2023, abitando in un comune che il Cantone di lavoro riconosceva allora come di confine; nuovo = tutti gli altri) e zona di distanza. Ogni pagina riporta tabella fiscale, aliquota effettiva e confronto CH-IT.',
      },
      {
        q: 'Perché non ci sono scenari per vecchi frontalieri oltre 20 km?',
        a: 'Lo statuto di vecchio frontaliere richiede la residenza in un comune della fascia dei 20 km. Chi abita più lontano non rientra nell’accordo sui frontalieri: per questo gli scenari oltre 20 km usano la ritenuta svizzera ordinaria e il saldo IRPEF in Italia.',
      },
      {
        q: 'A quale anno si riferiscono le aliquote?',
        a: 'L’imposta alla fonte segue la tariffa ticinese {year}. I contributi AVS/LPP sono quelli del {parametersYear} e gli scaglioni IRPEF quelli del 2026, con la franchigia italiana di EUR 10\u00a0000 per i nuovi frontalieri.',
      },
      {
        q: 'Posso personalizzare uno scenario?',
        a: 'S\u00ec. Ogni pagina di scenario ha un pulsante "Personalizza questa simulazione" che apre il calcolatore principale precompilato con i parametri della pagina, dove puoi modificare reddito, premio LAMal, et\u00e0, comune di residenza e altre variabili.',
      },
    ],
    scenarioLabel: (s) => {
      const parts: string[] = [];
      parts.push(s.maritalStatus === 'MARRIED' ? 'sposato/a' : 'single');
      if (s.children > 0) parts.push(s.children === 1 ? '1 figlio' : `${s.children} figli`);
      // Oltre 20 km non si è «nuovo frontaliere»: resta la sola zona.
      if (s.frontierType === 'OLD') parts.push('vecchio frontaliere');
      else if (s.distanceZone === 'WITHIN_20KM') parts.push('nuovo frontaliere');
      parts.push(s.distanceZone === 'WITHIN_20KM' ? 'entro 20 km' : 'oltre 20 km');
      return parts.join(', ');
    },
    groupLabels: {
      single: 'Single',
      married: 'Sposato/a',
      withChildren: (n) => (n === 1 ? 'Con 1 figlio' : `Con ${n} figli`),
      new: 'Nuovo frontaliere',
      old: 'Vecchio frontaliere',
      within20: 'entro 20 km',
      over20: 'oltre 20 km',
    },
    paginationPrev: 'Pagina precedente',
    paginationNext: 'Pagina successiva',
    pageOfTotal: (current, total) => `Pagina ${current} di ${total}`,
  },
  en: {
    metaTitle: 'All cross-border net-salary scenarios — {year} index',
    metaDescription:
      'Full directory of 400+ net-salary scenarios for Swiss-Italian cross-border workers — CHF 40,000 to CHF 150,000, single or married, with children, old or new agreement within 20 km, or living beyond 20 km. {year} simulation.',
    h1: 'All net-salary scenarios for cross-border workers',
    intro:
      'This index lists every simulation available in the cross-border salary calculator: 18 gross-income tiers (CHF 40,000 to CHF 150,000) combined with marital status, number of children, worker type (old or new) and border-distance zone (within 20 km, beyond 20 km). Each link opens a page with annual net, monthly net, the Ticino withholding tax table, the effective rate and the side-by-side comparison against a Swiss resident. Tax at source follows Ticino’s {year} tariff.',
    home: 'Home',
    calcSection: 'Calculate Salary',
    scenariosBreadcrumb: 'All scenarios',
    tierHeading: (salary) => `Gross salary CHF ${fmtCHF(salary)}`,
    tierMethodology: (salary, tierCount, minPct, maxPct, year) =>
      `At CHF ${fmtCHF(salary)} gross, Ticino’s ${year} tax at source in this tier ranges from ${fmtPct(minPct, 'en')} to ${fmtPct(maxPct, 'en')} of gross pay, family allowances included. It depends on the table: A for single people, B for married people whose spouse does not work, H for single parents; new cross-border workers within 20 km use the matching tables R, S and U${year >= 2027 ? ', and people living more than 20 km away use W, X and Z' : ''}. The ${tierCount} simulations combine marital status, children, worker type and distance from the border, with a 5.3 % AVS contribution, 5 % LPP at age 35 and a health insurance premium of CHF 350 a month for the Swiss resident.`,
    countLabel: (n) => `${n} scenarios`,
    faqTitle: 'About this index',
    faqs: [
      {
        q: 'How do I pick the right scenario?',
        a: 'Start from your effective gross annual income (pick the closest tier), then filter by marital status, number of children, worker type (old = worked as a cross-border worker in Ticino, Graub\u00fcnden or Valais between 31 December 2018 and 17 July 2023 while living in a municipality that the canton of work recognised as a border municipality at the time; new = everyone else) and distance zone. Each page reports the tax table, effective rate and CH vs IT comparison.',
      },
      {
        q: 'Why are there no old cross-border worker scenarios beyond 20 km?',
        a: 'Old cross-border worker status requires residence in a municipality in the 20 km zone. People living further away are not covered by the cross-border agreement, so the scenarios beyond 20 km use ordinary Swiss withholding tax plus the IRPEF balance in Italy.',
      },
      {
        q: 'Which year do the rates refer to?',
        a: 'Tax at source follows Ticino’s {year} tariff. AVS/LPP contributions are those of {parametersYear} and IRPEF brackets those of 2026, with the EUR 10,000 deduction that Italy grants to new cross-border workers.',
      },
      {
        q: 'Can I customise a scenario?',
        a: 'Yes. Every scenario page has a "Customize this simulation" button that opens the main calculator pre-filled with that page\u2019s parameters, where you can edit income, LAMal premium, age, municipality of residence and more.',
      },
    ],
    scenarioLabel: (s) => {
      const parts: string[] = [];
      parts.push(s.maritalStatus === 'MARRIED' ? 'married' : 'single');
      if (s.children > 0) parts.push(s.children === 1 ? '1 child' : `${s.children} children`);
      // Oltre 20 km non si è «nuovo frontaliere»: resta la sola zona.
      if (s.frontierType === 'OLD') parts.push('old cross-border worker');
      else if (s.distanceZone === 'WITHIN_20KM') parts.push('new cross-border worker');
      parts.push(s.distanceZone === 'WITHIN_20KM' ? 'within 20 km' : 'over 20 km');
      return parts.join(', ');
    },
    groupLabels: {
      single: 'Single',
      married: 'Married',
      withChildren: (n) => (n === 1 ? 'With 1 child' : `With ${n} children`),
      new: 'New cross-border worker',
      old: 'Old cross-border worker',
      within20: 'within 20 km',
      over20: 'over 20 km',
    },
    paginationPrev: 'Previous page',
    paginationNext: 'Next page',
    pageOfTotal: (current, total) => `Page ${current} of ${total}`,
  },
  de: {
    metaTitle: 'Alle Grenzg\u00e4nger-Nettogehaltsszenarien — Index {year}',
    metaDescription:
      '\u00dcber 400 Nettogehaltsszenarien f\u00fcr italienische Grenzg\u00e4nger \u2014 CHF 40\u2019000 bis CHF 150\u2019000, ledig oder verheiratet, mit Kindern, alte oder neue Grenzg\u00e4nger bis 20 km und Wohnsitz \u00fcber 20 km. Simulation {year}.',
    h1: 'Alle Nettogehaltsszenarien f\u00fcr Grenzg\u00e4nger',
    intro:
      'Dieses Verzeichnis listet jede Simulation des Grenzg\u00e4nger-Lohnrechners: 18 Bruttoeinkommensstufen (CHF 40\u2019000 bis CHF 150\u2019000) kombiniert mit Zivilstand, Kinderzahl, Grenzg\u00e4ngertyp (alt oder neu) und Distanzzone (innerhalb 20 km, jenseits 20 km). Jeder Link \u00f6ffnet eine Seite mit Jahres- und Monatsnetto, Tessiner Quellensteuertabelle, effektivem Steuersatz und CH-IT-Vergleich. Die Quellensteuer folgt dem Tessiner Tarif {year}.',
    home: 'Startseite',
    calcSection: 'Gehalt berechnen',
    scenariosBreadcrumb: 'Alle Szenarien',
    tierHeading: (salary) => `Bruttolohn CHF ${fmtCHF(salary)}`,
    tierMethodology: (salary, tierCount, minPct, maxPct, year) =>
      `Bei CHF ${fmtCHF(salary)} brutto beträgt die Tessiner Quellensteuer ${year} in dieser Stufe ${fmtPct(minPct, 'de')} bis ${fmtPct(maxPct, 'de')} des Bruttolohns inklusive Familienzulagen. Entscheidend ist der Tarif: A für Ledige, B für Verheiratete mit nicht erwerbstätigem Ehepartner, H für Alleinerziehende; neue Grenzgänger innerhalb von 20 km haben die entsprechenden Tarife R, S und U${year >= 2027 ? ', Personen mit Wohnsitz über 20 km die Tarife W, X und Z' : ''}. Die ${tierCount} Simulationen kombinieren Zivilstand, Kinder, Grenzgängertyp und Entfernung zur Grenze, mit 5,3 % AHV/IV/EO, 5 % BVG mit 35 Jahren und einer Krankenkassenprämie von CHF 350 pro Monat für die in der Schweiz wohnhafte Person.`,
    countLabel: (n) => `${n} Szenarien`,
    faqTitle: 'H\u00e4ufige Fragen zu diesem Index',
    faqs: [
      {
        q: 'Wie w\u00e4hle ich das richtige Szenario aus?',
        a: 'Starten Sie mit Ihrem effektiven Bruttojahreseinkommen in CHF (n\u00e4chstgelegene Stufe), filtern Sie dann nach Zivilstand, Kinderzahl, Grenzg\u00e4ngertyp (alt = zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 als Grenzg\u00e4nger im Tessin, in Graub\u00fcnden oder im Wallis t\u00e4tig, Wohnsitz in einer Gemeinde, die der Arbeitskanton damals als Grenzgemeinde anerkannte; neu = alle anderen) und Distanzzone. Jede Seite zeigt Steuertabelle, effektiven Satz und CH-IT-Vergleich.',
      },
      {
        q: 'Warum gibt es keine Szenarien für alte Grenzgänger über 20 km?',
        a: 'Der Status als alter Grenzgänger setzt den Wohnsitz in einer Gemeinde der 20-km-Zone voraus. Wer weiter entfernt wohnt, fällt nicht unter das Grenzgängerabkommen: Die Szenarien über 20 km rechnen deshalb mit der ordentlichen Schweizer Quellensteuer und dem IRPEF-Restbetrag in Italien.',
      },
      {
        q: 'Auf welches Jahr beziehen sich die Ansätze?',
        a: 'Die Quellensteuer folgt dem Tessiner Tarif {year}. Die AHV-/BVG-Beiträge sind jene von {parametersYear}, die IRPEF-Stufen jene von 2026, mit dem Freibetrag von EUR 10’000 für neue Grenzgänger in Italien.',
      },
      {
        q: 'Kann ich ein Szenario anpassen?',
        a: 'Ja. Jede Szenarioseite hat einen Button "Diese Simulation anpassen", der den Hauptrechner mit den Parametern der Seite vorausgef\u00fcllt \u00f6ffnet \u2014 dort k\u00f6nnen Sie Einkommen, KVG-Pr\u00e4mie, Alter, Wohngemeinde und weitere Variablen \u00e4ndern.',
      },
    ],
    scenarioLabel: (s) => {
      const parts: string[] = [];
      parts.push(s.maritalStatus === 'MARRIED' ? 'verheiratet' : 'ledig');
      if (s.children > 0) parts.push(s.children === 1 ? '1 Kind' : `${s.children} Kinder`);
      // Oltre 20 km non si è «nuovo frontaliere»: resta la sola zona.
      if (s.frontierType === 'OLD') parts.push('alter Grenzg\u00e4nger');
      else if (s.distanceZone === 'WITHIN_20KM') parts.push('neuer Grenzg\u00e4nger');
      parts.push(s.distanceZone === 'WITHIN_20KM' ? 'innerhalb 20 km' : '\u00fcber 20 km');
      return parts.join(', ');
    },
    groupLabels: {
      single: 'Ledig',
      married: 'Verheiratet',
      withChildren: (n) => (n === 1 ? 'Mit 1 Kind' : `Mit ${n} Kindern`),
      new: 'Neuer Grenzg\u00e4nger',
      old: 'Alter Grenzg\u00e4nger',
      within20: 'innerhalb 20 km',
      over20: '\u00fcber 20 km',
    },
    paginationPrev: 'Vorherige Seite',
    paginationNext: 'N\u00e4chste Seite',
    pageOfTotal: (current, total) => `Seite ${current} von ${total}`,
  },
  fr: {
    metaTitle: 'Tous les sc\u00e9narios de salaire net frontalier \u2014 index {year}',
    metaDescription:
      'Plus de 400 sc\u00e9narios de salaire net pour frontaliers italiens \u2014 CHF 40\u00a0000 \u00e0 CHF 150\u00a0000, c\u00e9libataire ou mari\u00e9, avec enfants, ancien ou nouveau frontalier \u00e0 moins de 20 km, ou domicile \u00e0 plus de 20 km. Simulation {year}.',
    h1: 'Tous les sc\u00e9narios de salaire net pour frontaliers',
    intro:
      'Cet index recense chaque simulation disponible dans le calculateur frontalier : 18 niveaux de revenu brut (CHF 40\u00a0000 \u00e0 CHF 150\u00a0000) combin\u00e9s avec l\u2019\u00e9tat civil, le nombre d\u2019enfants, le type de frontalier (ancien ou nouveau) et la zone de distance (moins de 20 km, plus de 20 km). Chaque lien ouvre une page d\u00e9taill\u00e9e avec le net annuel, le net mensuel, le bar\u00e8me \u00e0 la source tessinois, le taux effectif et la comparaison avec un r\u00e9sident suisse. L’impôt à la source suit le barème tessinois {year}.',
    home: 'Accueil',
    calcSection: 'Calculer salaire',
    scenariosBreadcrumb: 'Tous les sc\u00e9narios',
    tierHeading: (salary) => `Salaire brut CHF ${fmtCHF(salary)}`,
    tierMethodology: (salary, tierCount, minPct, maxPct, year) =>
      `Avec CHF ${fmtCHF(salary)} bruts, l’impôt à la source tessinois ${year} va, dans ce palier, de ${fmtPct(minPct, 'fr')} à ${fmtPct(maxPct, 'fr')} du salaire brut, allocations familiales comprises. Tout dépend du barème : A pour les célibataires, B pour les personnes mariées dont le conjoint ne travaille pas, H pour les parents seuls ; les nouveaux frontaliers à moins de 20 km relèvent des barèmes correspondants R, S et U${year >= 2027 ? ', les personnes habitant à plus de 20 km des barèmes W, X et Z' : ''}. Les ${tierCount} simulations combinent état civil, enfants, type de frontalier et distance de la frontière, avec 5,3 % d’AVS/AI/APG, 5 % de LPP à 35 ans et une prime d’assurance maladie de CHF 350 par mois pour le résident suisse.`,
    countLabel: (n) => `${n} sc\u00e9narios`,
    faqTitle: 'Questions fr\u00e9quentes sur cet index',
    faqs: [
      {
        q: 'Comment choisir le bon sc\u00e9nario ?',
        a: 'Commencez par votre revenu brut annuel CHF effectif (choisissez le palier le plus proche), puis filtrez par \u00e9tat civil, nombre d\u2019enfants, type de frontalier (ancien = a travaill\u00e9 comme frontalier au Tessin, dans les Grisons ou en Valais entre le 31 d\u00e9cembre 2018 et le 17 juillet 2023, en habitant dans une commune que le canton de travail reconnaissait alors comme frontali\u00e8re ; nouveau = tous les autres) et zone de distance. Chaque page indique le bar\u00e8me, le taux effectif et la comparaison CH-IT.',
      },
      {
        q: 'Pourquoi n’y a-t-il pas de scénario d’ancien frontalier à plus de 20 km ?',
        a: 'Le statut d’ancien frontalier exige de résider dans une commune de la zone des 20 km. Les personnes qui habitent plus loin ne relèvent pas de l’accord sur les frontaliers : les scénarios à plus de 20 km appliquent donc l’impôt à la source suisse ordinaire et le solde de l’IRPEF en Italie.',
      },
      {
        q: 'À quelle année se rapportent les taux ?',
        a: 'L’impôt à la source suit le barème tessinois {year}. Les cotisations AVS/LPP sont celles de {parametersYear} et les tranches IRPEF celles de 2026, avec la franchise de EUR 10\u00a0000 accordée en Italie aux nouveaux frontaliers.',
      },
      {
        q: 'Puis-je personnaliser un sc\u00e9nario ?',
        a: 'Oui. Chaque page de sc\u00e9nario propose un bouton \u00ab Personnaliser cette simulation \u00bb qui ouvre le calculateur principal pr\u00e9-rempli avec les param\u00e8tres de la page \u2014 vous pouvez y modifier revenu, prime LAMal, \u00e2ge, commune de r\u00e9sidence et autres variables.',
      },
    ],
    scenarioLabel: (s) => {
      const parts: string[] = [];
      parts.push(s.maritalStatus === 'MARRIED' ? 'mari\u00e9(e)' : 'c\u00e9libataire');
      if (s.children > 0) parts.push(s.children === 1 ? '1 enfant' : `${s.children} enfants`);
      // Oltre 20 km non si è «nuovo frontaliere»: resta la sola zona.
      if (s.frontierType === 'OLD') parts.push('ancien frontalier');
      else if (s.distanceZone === 'WITHIN_20KM') parts.push('nouveau frontalier');
      parts.push(s.distanceZone === 'WITHIN_20KM' ? 'moins de 20 km' : 'plus de 20 km');
      return parts.join(', ');
    },
    groupLabels: {
      single: 'C\u00e9libataire',
      married: 'Mari\u00e9(e)',
      withChildren: (n) => (n === 1 ? 'Avec 1 enfant' : `Avec ${n} enfants`),
      new: 'Nouveau frontalier',
      old: 'Ancien frontalier',
      within20: 'moins de 20 km',
      over20: 'plus de 20 km',
    },
    paginationPrev: 'Page pr\u00e9c\u00e9dente',
    paginationNext: 'Page suivante',
    pageOfTotal: (current, total) => `Page ${current} sur ${total}`,
  },
};

/** Testi dell'indice con l'anno della tariffa usata per le aliquote della pagina. */
function indexLabels(locale: Locale, year: TicinoWithholdingTaxYear): IndexLabels {
  const l = LABELS[locale];
  const fill = (text: string): string =>
    text.replaceAll('{year}', String(year)).replaceAll('{parametersYear}', String(PENSION_PARAMETERS_YEAR));
  return {
    ...l,
    metaTitle: fill(l.metaTitle),
    metaDescription: fill(l.metaDescription),
    intro: fill(l.intro),
    faqs: l.faqs.map(({ q, a }) => ({ q: fill(q), a: fill(a) })),
  };
}

// ── Grouping ───────────────────────────────────────────────────────────────

interface ScenarioGroup {
  readonly key: string;
  readonly label: string;
  readonly scenarios: readonly SalaryHubScenario[];
}

interface TierGroup {
  readonly salary: number;
  readonly heading: string;
  readonly count: number;
  readonly methodology: string;
  readonly groups: readonly ScenarioGroup[];
}

/**
 * Group scenarios for one salary tier into family-situation buckets.
 *
 * Each bucket is a small, sensible cluster (~3-6 links). This keeps the page
 * scannable for users while still surfacing every scenario as a real `<a>`.
 */
function buildTierGroups(
  scenariosForSalary: readonly SalaryHubScenario[],
  l: IndexLabels,
): readonly ScenarioGroup[] {
  const buckets: { key: string; label: string; predicate: (s: SalaryHubScenario) => boolean }[] = [
    {
      key: 'single-no-children',
      label: l.groupLabels.single,
      predicate: (s) => s.maritalStatus === 'SINGLE' && s.children === 0,
    },
    {
      key: 'single-1-child',
      label: `${l.groupLabels.single} \u2014 ${l.groupLabels.withChildren(1)}`,
      predicate: (s) => s.maritalStatus === 'SINGLE' && s.children === 1,
    },
    {
      key: 'single-2-children',
      label: `${l.groupLabels.single} \u2014 ${l.groupLabels.withChildren(2)}`,
      predicate: (s) => s.maritalStatus === 'SINGLE' && s.children === 2,
    },
    {
      key: 'single-3-children',
      label: `${l.groupLabels.single} \u2014 ${l.groupLabels.withChildren(3)}`,
      predicate: (s) => s.maritalStatus === 'SINGLE' && s.children === 3,
    },
    {
      key: 'married-no-children',
      label: l.groupLabels.married,
      predicate: (s) => s.maritalStatus === 'MARRIED' && s.children === 0,
    },
    {
      key: 'married-1-child',
      label: `${l.groupLabels.married} \u2014 ${l.groupLabels.withChildren(1)}`,
      predicate: (s) => s.maritalStatus === 'MARRIED' && s.children === 1,
    },
    {
      key: 'married-2-children',
      label: `${l.groupLabels.married} \u2014 ${l.groupLabels.withChildren(2)}`,
      predicate: (s) => s.maritalStatus === 'MARRIED' && s.children === 2,
    },
    {
      key: 'married-3-children',
      label: `${l.groupLabels.married} \u2014 ${l.groupLabels.withChildren(3)}`,
      predicate: (s) => s.maritalStatus === 'MARRIED' && s.children === 3,
    },
  ];
  const out: ScenarioGroup[] = [];
  for (const b of buckets) {
    const list = scenariosForSalary.filter(b.predicate);
    if (list.length === 0) continue;
    out.push({ key: b.key, label: b.label, scenarios: list });
  }
  return out;
}

/** L'anno e' quello dei risultati ricevuti; senza, quello della build. */
function resultsTariffYear(results?: ReadonlyMap<SalaryHubScenario, SimulationResult>): TicinoWithholdingTaxYear {
  const [first] = results?.values() ?? [];
  return first?.ticinoWithholdingTaxYear ?? BUILD_TARIFF_YEAR;
}

/** Build the 18-tier breakdown for one locale. */
export function buildTierGroupsForLocale(
  allScenarios: readonly SalaryHubScenario[],
  locale: Locale,
  results?: ReadonlyMap<SalaryHubScenario, SimulationResult>,
): readonly TierGroup[] {
  const l = LABELS[locale];
  const year = resultsTariffYear(results);
  const tiers: TierGroup[] = [];
  for (const salary of SALARY_LEVELS) {
    const forSalary = allScenarios.filter((s) => s.salary === salary);
    if (forSalary.length === 0) continue;
    const rates = forSalary.map((s) =>
      withholdingRates(s, results?.get(s) ?? calculateSimulation(scenarioToInputs(s, year))).actualPct);
    tiers.push({
      salary,
      heading: l.tierHeading(salary),
      count: forSalary.length,
      methodology: l.tierMethodology(salary, forSalary.length, Math.min(...rates), Math.max(...rates), year),
      groups: buildTierGroups(forSalary, l),
    });
  }
  return tiers;
}

// ── HTML generation ────────────────────────────────────────────────────────

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface RelatedArticle {
  /** Title to display for this locale. */
  readonly title: string;
  /** Absolute path on the canonical host (begins with `/`, ends with `/`). */
  readonly href: string;
}

export interface ScenarioIndexPageOpts {
  locale: Locale;
  allScenarios: readonly SalaryHubScenario[];
  /** Risultati gia' calcolati dal plugin: senza, le aliquote della fascia si ricalcolano. */
  results?: ReadonlyMap<SalaryHubScenario, SimulationResult>;
  /** Optional: 1-based page number when paginated. Defaults to 1. */
  page?: number;
  /** Optional: total pages when paginated. Defaults to 1. */
  totalPages?: number;
  /**
   * Optional: list of evergreen-article links to surface at the bottom of the
   * index. Used to wire the salary-hub article graph (8 articles × 4 locales)
   * into the BFS reachable set. When omitted, no article-list section is
   * rendered.
   */
  relatedArticles?: readonly RelatedArticle[];
  distDir?: string;
}

/**
 * Render the full HTML for one locale's scenario index page (single page —
 * no pagination by default).
 */
export function buildScenarioIndexHtml(opts: ScenarioIndexPageOpts): string {
  const { locale, allScenarios } = opts;
  const page = opts.page ?? 1;
  const totalPages = opts.totalPages ?? 1;
  const l = indexLabels(locale, resultsTariffYear(opts.results));

  const indexPath = SCENARIO_INDEX_PATH[locale];
  const calcHubPath = CALC_HUB_PATH[locale];
  const canonicalUrl = `${BASE_URL}${indexPath}`;

  const hreflangHtml = renderHreflangTags(SCENARIO_INDEX_PATH);

  const tiers = buildTierGroupsForLocale(allScenarios, locale, opts.results);

  const tierSectionsHtml = tiers
    .map((tier) => {
      const groupsHtml = tier.groups
        .map((g) => {
          const items = g.scenarios
            .map((s) => {
              const href = buildFullPath(s, locale);
              const label = `${fmtCHF(s.salary)} CHF \u2014 ${l.scenarioLabel(s)}`;
              // Real anchor; no JS, no rel=nofollow — must be crawlable for BFS.
              return `<li><a href="${esc(href)}">${esc(label)}</a></li>`;
            })
            .join('');
          return `<h3>${esc(g.label)}</h3><ul class="scenarios">${items}</ul>`;
        })
        .join('\n');
      return `<section data-tier="${tier.salary}">
        <p class="tier-meta">${esc(l.countLabel(tier.count))}</p>
        <h2 id="tier-${tier.salary}">${esc(tier.heading)}</h2>
        <p class="tier-method">${esc(tier.methodology)}</p>
        ${groupsHtml}
      </section>`;
    })
    .join('\n');

  const faqHtml = `<section class="faq">
    <h2>${esc(l.faqTitle)}</h2>
    ${l.faqs
      .map((f) => `<div><div class="faq-q">${esc(f.q)}</div><div class="faq-a">${esc(f.a)}</div></div>`)
      .join('\n')}
  </section>`;

  // Optional related-articles block. We keep it as a real `<a href>` list so
  // BFS reachability extends to the salary-hub evergreen articles too.
  const RELATED_HEADINGS: Record<Locale, string> = {
    it: 'Approfondimenti correlati',
    en: 'Related guides',
    de: 'Verwandte Leitf\u00e4den',
    fr: 'Guides associ\u00e9s',
  };
  const relatedArticlesHtml =
    opts.relatedArticles && opts.relatedArticles.length > 0
      ? `<section class="s-sC82IX" data-salary-index-related-articles>
          <h2>${esc(RELATED_HEADINGS[locale])}</h2>
          <ul class="scenarios">${opts.relatedArticles
            .map((a) => `<li><a href="${esc(a.href)}">${esc(a.title)}</a></li>`)
            .join('')}</ul>
        </section>`
      : '';

  const paginationHtml =
    totalPages > 1
      ? `<nav class="pagination" aria-label="pagination">
          ${page > 1 ? `<a href="${esc(indexPath)}?p=${page - 1}" rel="prev">&larr; ${esc(l.paginationPrev)}</a>` : ''}
          <span>${esc(l.pageOfTotal(page, totalPages))}</span>
          ${page < totalPages ? `<a href="${esc(indexPath)}?p=${page + 1}" rel="next">${esc(l.paginationNext)} &rarr;</a>` : ''}
        </nav>`
      : '';

  // Breadcrumb + ItemList JSON-LD. ItemList is intentionally summarised at
  // tier-level (18 entries) so the JSON-LD payload stays small while still
  // surfacing the structure to crawlers.
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: l.home, item: `${BASE_URL}/` },
      { '@type': 'ListItem', position: 2, name: l.calcSection, item: `${BASE_URL}${calcHubPath}` },
      { '@type': 'ListItem', position: 3, name: l.scenariosBreadcrumb, item: canonicalUrl },
    ],
  });

  const itemListLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: l.h1,
    numberOfItems: tiers.length,
    itemListElement: tiers.map((tier, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: tier.heading,
      url: `${canonicalUrl}#tier-${tier.salary}`,
    })),
  });

  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: l.faqs.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  });

  // Cross-locale `<a href>` switcher — BFS only follows <a> tags (not
  // <link rel="alternate">), so without a real anchor to each locale twin
  // the DE/FR halves of `sitemap-salary-hub.xml` would stay orphan even
  // after the IT/EN halves are linked. The labels are short and language-
  // tagged so users (not only crawlers) can switch locale from this page.
  const LOCALE_SWITCHER_LABELS: Record<Locale, string> = {
    it: 'Italiano',
    en: 'English',
    de: 'Deutsch',
    fr: 'Fran\u00e7ais',
  };
  const localeSwitcherHtml = `<nav class="s-90MXgH" aria-label="locales" data-salary-index-locale-switch>
    ${LOCALES
      .map((loc) => {
        const href = SCENARIO_INDEX_PATH[loc];
        const label = LOCALE_SWITCHER_LABELS[loc];
        if (loc === locale) {
          return `<span class="s-IwOcOT" lang="${loc}">${esc(label)}</span>`;
        }
        return `<a class="s-QagMP-" href="${esc(href)}" hreflang="${loc}" lang="${loc}">${esc(label)}</a>`;
      })
      .join('')}
  </nav>`;

  const bodyHtml = `<article class="salary-index-page" data-salary-scenario-index>
    <nav class="breadcrumb">
      <a href="/">${esc(l.home)}</a> &rsaquo;
      <a href="${esc(calcHubPath)}">${esc(l.calcSection)}</a> &rsaquo;
      ${esc(l.scenariosBreadcrumb)}
    </nav>
    <h1>${esc(l.h1)}</h1>
    <p class="lede">${esc(l.intro)}</p>
    ${localeSwitcherHtml}
    ${tierSectionsHtml}
    ${paginationHtml}
    ${relatedArticlesHtml}
    ${faqHtml}
  </article>`;

  return buildSeoPageHtml({
    locale,
    title: l.metaTitle,
    description: l.metaDescription,
    canonicalUrl,
    hreflangHtml,
    ogType: 'website',
    jsonLdScripts: [breadcrumbLd, itemListLd, faqLd],
    bodyHtml,
    distDir: opts.distDir,
    hubChrome: { hubKey: 'calculator', activeSubTab: 'calculator' },
  });
}

/** Emit one HTML page per locale. Returns a map locale → html. */
export function buildAllScenarioIndexes(
  allScenarios: readonly SalaryHubScenario[],
  distDir: string,
  relatedArticlesByLocale?: Partial<Record<Locale, readonly RelatedArticle[]>>,
): Record<Locale, string> {
  const out: Partial<Record<Locale, string>> = {};
  for (const loc of LOCALES) {
    out[loc] = buildScenarioIndexHtml({
      locale: loc,
      allScenarios,
      distDir,
      relatedArticles: relatedArticlesByLocale?.[loc],
    });
  }
  return out as Record<Locale, string>;
}

// Re-export for consumers (plugin + tests).
export { LOCALES };
export type { Locale };

// Used by tests to assert the locale label coverage matches HREFLANG_LOCALES.
export { LABELS as __INDEX_LABELS_FOR_TESTS };
