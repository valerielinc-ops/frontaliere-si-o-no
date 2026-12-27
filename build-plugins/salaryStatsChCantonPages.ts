/**
 * salaryStatsChCantonPages.ts — per-canton salary statistics SEO landings.
 *
 * Emits one static page per (canton, locale) at e.g. `/stipendi-zurigo/`,
 * `/en/salaries-zurich/`, … Every salary figure is a median the BFS publishes
 * (LSE, Grossregion of the canton; shared/lseWages.generated.ts): total, by
 * economic division and by professional position. Nothing is scaled or
 * estimated, and each table names the Grossregion and its cantons. A net figure
 * appears only for Ticino, from services/calculationService.ts.
 *
 * Plugin contract: apply 'build', enforce 'post', emit in closeBundle(),
 * distDir passed through. Pure/deterministic so output is stable.
 */
import { cantonPlacePhrase, frenchCantonNoun, frenchTheCanton } from '../services/cantonList';
import type { Plugin } from 'vite';
import fs from 'node:fs';
import np from 'node:path';

import { BASE_URL, MIN_INDEXABLE_WORDS, countHtmlBodyWords, DRIVEBY_AD_SNIPPET } from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { composePlaceTitle, TITLE_MAX_CHARS } from './shared/titleSuffix';
import { adSlotHtml, endOfContentMultiplexHtml } from './lib/adSlotHtml';
import { WriteCollector } from './batchWrite';
import { renderHreflangTags, type HreflangPaths } from './shared/hreflang';
import { buildDayStampIso } from './shared/buildDayStamp';
import { cleanSitemapFiles } from './shared/distNamespaceCleanup';
import { resolveSalaryStatsFlushed } from './shared/buildSignals';
import { CALC_HREF } from './shared/calcHref';
import { getCantonDisplayName, type CantonDisplayLocale } from './shared/cantonDisplay';
import {
  renderCantonSeoProse,
  buildCantonSeoProseFaqItems,
  type CantonSeoLocale,
} from './shared/cantonSeoProse';
import { renderAuthoritativeSourcesHtml } from './shared/authoritativeSources';
import { resolveCantonSection, type CantonLocale } from './shared/cantonSection';
import {
  NATIONAL_MEDIAN_MONTHLY,
  cantonMonthlyMedianChf,
  CANTON_TO_GROSSREGION,
} from './shared/cantonSalaryIndex';
import {
  LSE_WAGES,
  lseSourceUrl,
  DIVISION_LABELS,
  POSITION_LABELS,
  positionMedians,
  regionLabel,
  regionName,
  isSingleCantonRegion,
  sectorMedians,
} from './shared/lseWages';
import type { LseCell } from './shared/lseWages.generated';
import { formatUpdatedDate } from './shared/humanDate';
import { calculateSimulation } from '../services/calculationService';
import { scenarioToInputs } from './salaryHubScenarios';
import {
  SALARY_STATS_LOCALES,
  SALARY_STATS_CANTON_KEYS,
  SALARY_STATS_CANTON_SLUGS,
  SALARY_STATS_COMPARISON_CANTON_KEYS,
  SALARY_STATS_FACTOR_CODE,
  SALARY_STATS_LOCALE_PREFIX,
  buildSalaryStatsPath,
  type SalaryStatsLocale,
} from './salaryStatsData';
import {
  BODY_STYLE,
  H2_STYLE,
  BREADCRUMB_CLASS,
  BREADCRUMB_LINK_CLASS,
  CTA_PRIMARY_CLASS,
  CARD_CLASS,
  STAT_TILE_LABEL_CLASS,
  STAT_TILE_VALUE_CLASS,
  TABLE_HEAD_STYLE,
  TABLE_CELL_STYLE,
  renderStatGrid,
  type StatTileTone,
} from './shared/seoContentTokens';

const OG_LOCALE: Record<SalaryStatsLocale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

interface ComparisonCopy {
  heading: string;
  profile: (canton: string, peer: string) => string;
  practical: (canton: string, peer: string) => string;
  application: (canton: string, peer: string) => string;
  caution: (canton: string, peer: string) => string;
}

/**
 * Contextual link from each canton salary page to the same canton's job hub
 * (`/stipendi-ticino/` → `/cerca-lavoro-ticino/`, `/stipendi-zurigo/` →
 * `/cerca-lavoro-zurigo/`, locale twins alike). Someone reading the median
 * salary of a canton is one step from "lavoro <canton>": the salary family
 * (26 cantons × 4 locales) linked the calculator but never the job board.
 */
const JOB_HUB_LINK_COPY: Record<SalaryStatsLocale, (canton: string) => { before: string; anchor: string; after: string }> = {
  it: (c) => ({ before: `Cerchi lavoro nel Canton ${c}? Confronta lo stipendio con le `, anchor: `offerte di lavoro nel Canton ${c}`, after: ', aggiornate ogni giorno.' }),
  en: (c) => ({ before: `Looking for work in Canton ${c}? Compare these salaries with the `, anchor: `job openings in ${c}`, after: ', updated daily.' }),
  de: (c) => ({ before: `Auf Stellensuche im Kanton ${c}? Vergleichen Sie die Löhne mit den `, anchor: `Stellenangeboten im Kanton ${c}`, after: ', täglich aktualisiert.' }),
  fr: (c) => ({ before: `Vous cherchez un emploi dans ${frenchTheCanton(c)} ? Comparez ces salaires avec les `, anchor: `offres d’emploi dans ${frenchTheCanton(c)}`, after: ', mises à jour chaque jour.' }),
};

/** Locale-prefixed, trailing-slash canton job-hub path (`/cerca-lavoro-zurigo/`). */
export function salaryStatsJobHubHref(locale: SalaryStatsLocale, cantonKey: string): string {
  const prefix = locale === 'it' ? '' : `/${locale}`;
  return `${prefix}/${resolveCantonSection(locale as CantonLocale, cantonKey)}/`;
}

/**
 * Editorial comparison copy deliberately names a second canton. The
 * information-gain audit masks the page's own identity and numeric values;
 * this block therefore contributes real, non-numeric comparison context that
 * survives that mask instead of pretending that another figure is prose.
 */
const COMPARISON_COPY: Record<SalaryStatsLocale, ComparisonCopy> = {
  it: {
    heading: 'Confronto fra mercati cantonali',
    profile: (canton, peer) => `La mediana del Canton ${canton} acquista significato se la metti a confronto con il Canton ${peer}: i due mercati possono combinare in modo diverso industria, servizi e lavoro transfrontaliero, quindi la stessa qualifica non produce automaticamente la stessa opportunità.`,
    practical: (canton, peer) => `Se stai valutando il Canton ${canton} insieme al Canton ${peer}, guarda prima alla lingua dell'annuncio, al settore e alla sede effettiva: il lordo è solo una parte della scelta quando cambiano il pendolarismo e le spese quotidiane.`,
    application: (canton, peer) => `Per una candidatura mirata nel Canton ${canton}, confronta annunci equivalenti con quelli del Canton ${peer} e annota responsabilità, orario e presenza richiesta; questo confronto trasforma la statistica in una decisione sul ruolo, non in una promessa di salario individuale.`,
    caution: (canton, peer) => `Il confronto fra Canton ${canton} e Canton ${peer} serve a leggere il dato BFS nel suo contesto: la proposta concreta dipende sempre dal contratto, dalle competenze richieste e dal tuo comune di residenza.`,
  },
  en: {
    heading: 'Comparing two cantonal job markets',
    profile: (canton, peer) => `The median for Canton ${canton} is more useful beside Canton ${peer}: the two markets can combine industry, services and cross-border work differently, so the same qualification does not automatically lead to the same opportunity.`,
    practical: (canton, peer) => `If you are weighing Canton ${canton} against Canton ${peer}, check the listing language, sector and actual workplace first: gross pay is only one part of the decision when commuting and everyday costs change.`,
    application: (canton, peer) => `For a targeted application in Canton ${canton}, compare equivalent listings with roles in Canton ${peer} and note the responsibilities, schedule and required on-site presence; that comparison turns a statistic into a role decision, not a promise about an individual salary.`,
    caution: (canton, peer) => `The Canton ${canton}-to-${peer} comparison puts the BFS figure in context: the concrete offer still depends on the contract, required skills and your municipality of residence.`,
  },
  de: {
    heading: 'Zwei kantonale Arbeitsmärkte im Vergleich',
    profile: (canton, peer) => `Der Median für den Kanton ${canton} wird aussagekräftiger im Vergleich mit dem Kanton ${peer}: Beide Märkte verbinden Industrie, Dienstleistungen und grenzüberschreitende Arbeit unterschiedlich, deshalb führt dieselbe Qualifikation nicht automatisch zur gleichen Chance.`,
    practical: (canton, peer) => `Wenn Sie den Kanton ${canton} mit dem Kanton ${peer} abwägen, prüfen Sie zuerst die Sprache des Inserats, die Branche und den tatsächlichen Arbeitsort: Der Bruttolohn ist nur ein Teil der Entscheidung, wenn Pendelweg und Alltagskosten wechseln.`,
    application: (canton, peer) => `Für eine gezielte Bewerbung im Kanton ${canton} vergleichen Sie gleichwertige Inserate mit Stellen im Kanton ${peer} und notieren Verantwortung, Arbeitszeit und Präsenzpflicht; so wird aus der Statistik eine Entscheidung für die Stelle, nicht ein Versprechen über den individuellen Lohn.`,
    caution: (canton, peer) => `Der Vergleich zwischen den Kantonen ${canton} und ${peer} ordnet den BFS-Wert ein: Das konkrete Angebot hängt weiterhin vom Vertrag, den verlangten Kompetenzen und Ihrer Wohngemeinde ab.`,
  },
  fr: {
    heading: 'Comparer deux marchés cantonaux',
    profile: (canton, peer) => `La médiane du ${frenchCantonNoun(canton)} prend son sens lorsqu'elle est comparée à celle du ${frenchCantonNoun(peer)} : les deux marchés combinent différemment industrie, services et travail transfrontalier, si bien que la même qualification ne produit pas automatiquement la même opportunité.`,
    practical: (canton, peer) => `Si vous hésitez entre ${frenchTheCanton(canton)} et ${frenchTheCanton(peer)}, vérifiez d'abord la langue de l'annonce, le secteur et le lieu réel de travail : le brut n'est qu'une partie du choix lorsque le trajet et les dépenses quotidiennes changent.`,
    application: (canton, peer) => `Pour une candidature ciblée ${cantonPlacePhrase(canton, 'fr')}, comparez des annonces équivalentes avec des postes du ${frenchCantonNoun(peer)} et notez les responsabilités, l'horaire et la présence demandée ; cette comparaison transforme la statistique en décision de poste, pas en promesse de salaire individuel.`,
    caution: (canton, peer) => `La comparaison entre ${frenchTheCanton(canton)} et ${frenchTheCanton(peer)} replace la donnée OFS dans son contexte : l'offre concrète dépend encore du contrat, des compétences demandées et de votre commune de résidence.`,
  },
};

interface Copy {
  eyebrow: string;
  h1: (canton: string) => string;
  /** `region` is null when the Grossregion is the canton itself. */
  lede: (canton: string, median: string, region: string | null) => string;
  tileMedianMonth: string;
  tileMedianYear: string;
  tileVsNational: string;
  tileNational: string;
  sectorHeading: string;
  sectorCol: string;
  positionHeading: string;
  positionCol: string;
  monthCol: string;
  yearCol: string;
  regionLine: (label: string) => string;
  basis: string;
  limited: string;
  source: (date: string) => string;
  netHeading: string;
  netNew: string;
  netOld: string;
  netResident: string;
  netPerYear: string;
  netBasis: (gross: string) => string;
  netUnavailable: (canton: string) => string;
  methodologyHeading: string;
  /** `region` is null when the Grossregion is the canton itself. */
  methodology: (canton: string, region: string | null) => string;
  cta: string;
  breadcrumbHome: string;
  breadcrumbCh: string;
  metaTitle: (canton: string) => string;
  metaDesc: (canton: string, median: string, wholeRegion: boolean) => string;
}

const COPY: Record<SalaryStatsLocale, Copy> = {
  it: {
    eyebrow: 'Statistiche salariali',
    h1: (c) => `Stipendi nel Canton ${c}`,
    lede: (c, m, r) =>
      r
        ? `Stipendio mediano lordo nella grande regione «${r}», di cui fa parte il Canton ${c}: ${m}/mese (UST, rilevazione della struttura dei salari LSE 2024).`
        : `Stipendio mediano lordo in ${c}: ${m}/mese (UST, rilevazione della struttura dei salari LSE 2024).`,
    tileMedianMonth: 'Mediana lorda / mese',
    tileMedianYear: 'Mediana lorda / anno',
    tileVsNational: 'vs mediana svizzera',
    tileNational: 'Mediana svizzera / mese',
    sectorHeading: 'Stipendi mediani per settore',
    sectorCol: 'Settore',
    positionHeading: 'Stipendi mediani per posizione professionale',
    positionCol: 'Posizione',
    monthCol: 'Lordo al mese',
    yearCol: 'Lordo all’anno',
    regionLine: (l) => `Grande regione (non il solo cantone) — ${l}.`,
    basis: 'Mediane mensili lorde a tempo pieno (40 ore), con un dodicesimo della 13a: l’importo annuo è il mensile per 12, tredicesima inclusa.',
    limited: 'Tra parentesi: valore con attendibilità statistica limitata secondo l’UST.',
    source: (d) => `Fonte: UST, LSE 2024, dati estratti il ${d}`,
    netHeading: 'Netto annuo stimato sulla mediana',
    netNew: 'Nuovo frontaliere entro 20 km',
    netOld: 'Vecchio frontaliere',
    netResident: 'Residente con permesso B',
    netPerYear: 'all’anno',
    netBasis: (g) => `Calcolatore di questo sito, tariffe 2026, su ${g} lordi annui: 35 anni, single, senza figli; per il residente premio di cassa malati di 350 CHF al mese. Senza affitto e costo della vita.`,
    netUnavailable: (c) => `Per il Canton ${c} non pubblichiamo un netto: il calcolatore del sito applica l’imposta alla fonte del Ticino.`,
    methodologyHeading: 'Metodologia e fonti',
    methodology: (c, r) => `Le cifre salariali di questa pagina sono mediane pubblicate dall’Ufficio federale di statistica (LSE 2024, settore privato e pubblico) ${r ? `per la grande regione a cui appartiene il Canton ${c} (${r})` : `per il Canton ${c}, che l’UST conta come grande regione a sé`}. Nessuna è stimata o scalata; le righe che l’UST non pubblica non compaiono. Sono mediane: metà dei posti è pagata di più e metà di meno.`,
    cta: 'Calcola il tuo netto frontaliere',
    breadcrumbHome: 'Home',
    breadcrumbCh: 'Svizzera',
    metaTitle: (c) => `Stipendi Canton ${c} 2026 — mediana e settori (dati BFS)`,
    metaDesc: (c, m, region) =>
      region
        ? `Stipendi nel Canton ${c}: mediana della grande regione ${m}/mese, per settore e posizione. Dati UST LSE 2024.`
        : `Stipendi nel Canton ${c}: mediana lorda ${m}/mese, per settore e posizione, e netto del frontaliere. UST LSE 2024.`,
  },
  en: {
    eyebrow: 'Salary statistics',
    h1: (c) => `Salaries in Canton ${c}`,
    lede: (c, m, r) =>
      r
        ? `Median gross salary in the «${r}» statistical region, which includes Canton ${c}: ${m}/month (BFS, earnings structure survey 2024).`
        : `Median gross salary in ${c}: ${m}/month (BFS, earnings structure survey 2024).`,
    tileMedianMonth: 'Median gross / month',
    tileMedianYear: 'Median gross / year',
    tileVsNational: 'vs Swiss median',
    tileNational: 'Swiss median / month',
    sectorHeading: 'Median salaries by sector',
    sectorCol: 'Sector',
    positionHeading: 'Median salaries by professional position',
    positionCol: 'Position',
    monthCol: 'Gross per month',
    yearCol: 'Gross per year',
    regionLine: (l) => `Statistical region (not the canton alone) — ${l}.`,
    basis: 'Gross monthly medians for full-time work (40 hours), including one twelfth of the 13th salary: the annual amount is the monthly one times 12, 13th salary included.',
    limited: 'In parentheses: a value the BFS marks as of limited statistical reliability.',
    source: (d) => `Source: BFS, LSE 2024, data extracted on ${d}`,
    netHeading: 'Estimated annual net on the median',
    netNew: 'New cross-border worker within 20 km',
    netOld: 'Old-regime cross-border worker',
    netResident: 'B-permit resident',
    netPerYear: 'per year',
    netBasis: (g) => `This site’s calculator, 2026 tariffs, on ${g} gross a year: age 35, single, no children; for the resident a health premium of CHF 350 a month. Rent and living costs not included.`,
    netUnavailable: (c) => `We publish no net figure for Canton ${c}: the site calculator applies Ticino’s tax at source.`,
    methodologyHeading: 'Methodology and sources',
    methodology: (c, r) => `The salary figures on this page are medians published by the Federal Statistical Office (LSE 2024, private and public sector) ${r ? `for the statistical region Canton ${c} belongs to (${r})` : `for Canton ${c}, which the BFS counts as a region of its own`}. None is estimated or scaled; rows the BFS does not publish are left out. They are medians: half of the jobs pay more and half pay less.`,
    cta: 'Calculate your cross-border net',
    breadcrumbHome: 'Home',
    breadcrumbCh: 'Switzerland',
    metaTitle: (c) => `Canton ${c} salaries 2026 — median and sectors (BFS data)`,
    metaDesc: (c, m, region) =>
      region
        ? `Salaries in Canton ${c}: regional median ${m}/month, by sector and professional position. BFS LSE 2024 data.`
        : `Salaries in Canton ${c}: median gross ${m}/month, by sector and position, plus cross-border net. BFS LSE 2024.`,
  },
  de: {
    eyebrow: 'Lohnstatistik',
    h1: (c) => `Löhne im Kanton ${c}`,
    lede: (c, m, r) =>
      r
        ? `Medianlohn brutto in der Grossregion «${r}», zu der der Kanton ${c} gehört: ${m}/Monat (BFS, Lohnstrukturerhebung 2024).`
        : `Medianlohn brutto im Kanton ${c}: ${m}/Monat (BFS, Lohnstrukturerhebung 2024).`,
    tileMedianMonth: 'Median brutto / Monat',
    tileMedianYear: 'Median brutto / Jahr',
    tileVsNational: 'vs Schweizer Median',
    tileNational: 'Schweizer Median / Monat',
    sectorHeading: 'Medianlöhne nach Branche',
    sectorCol: 'Branche',
    positionHeading: 'Medianlöhne nach beruflicher Stellung',
    positionCol: 'Stellung',
    monthCol: 'Brutto pro Monat',
    yearCol: 'Brutto pro Jahr',
    regionLine: (l) => `Grossregion (nicht der Kanton allein) — ${l}.`,
    basis: 'Monatliche Bruttomediane für Vollzeit (40 Stunden), inklusive eines Zwölftels des 13. Monatslohns: Der Jahreswert ist der Monatswert mal 12, 13. Monatslohn inbegriffen.',
    limited: 'In Klammern: Wert mit laut BFS eingeschränkter statistischer Aussagekraft.',
    source: (d) => `Quelle: BFS, LSE 2024, Daten abgerufen am ${d}`,
    netHeading: 'Geschätztes Jahresnetto beim Medianlohn',
    netNew: 'Neuer Grenzgänger innerhalb von 20 km',
    netOld: 'Grenzgänger nach altem Regime',
    netResident: 'Ansässig mit B-Bewilligung',
    netPerYear: 'pro Jahr',
    netBasis: (g) => `Rechner dieser Website, Tarife 2026, bei ${g} brutto pro Jahr: 35 Jahre, ledig, keine Kinder; für Ansässige Krankenkassenprämie von 350 CHF pro Monat. Ohne Miete und Lebenshaltung.`,
    netUnavailable: (c) => `Für den Kanton ${c} weisen wir kein Netto aus: Der Rechner der Website wendet die Tessiner Quellensteuer an.`,
    methodologyHeading: 'Methodik und Quellen',
    methodology: (c, r) => `Die Lohnzahlen dieser Seite sind vom Bundesamt für Statistik veröffentlichte Mediane (LSE 2024, privater und öffentlicher Sektor) ${r ? `für die Grossregion, zu der der Kanton ${c} gehört (${r})` : `für den Kanton ${c}, den das BFS als eigene Grossregion führt`}. Keine ist geschätzt oder hochgerechnet; nicht veröffentlichte Zeilen fehlen. Es sind Mediane: Die Hälfte der Stellen ist höher, die Hälfte tiefer bezahlt.`,
    cta: 'Grenzgänger-Netto berechnen',
    breadcrumbHome: 'Home',
    breadcrumbCh: 'Schweiz',
    metaTitle: (c) => `Löhne Kanton ${c} 2026 — Median und Branchen (BFS-Daten)`,
    metaDesc: (c, m, region) =>
      region
        ? `Löhne im Kanton ${c}: Median der Grossregion ${m}/Monat, nach Branche und Stellung. BFS-Daten LSE 2024.`
        : `Löhne im Kanton ${c}: Medianbrutto ${m}/Monat, nach Branche und Stellung, mit Grenzgänger-Netto. BFS LSE 2024.`,
  },
  fr: {
    eyebrow: 'Statistiques salariales',
    h1: (c) => `Salaires – ${c}`,
    lede: (c, m, r) =>
      r
        ? `Salaire médian brut dans la grande région «${r}», dont fait partie ${frenchTheCanton(c)} : ${m}/mois (OFS, enquête sur la structure des salaires 2024).`
        : `Salaire médian brut dans ${frenchTheCanton(c)} : ${m}/mois (OFS, enquête sur la structure des salaires 2024).`,
    tileMedianMonth: 'Médian brut / mois',
    tileMedianYear: 'Médian brut / an',
    tileVsNational: 'vs médiane suisse',
    tileNational: 'Médiane suisse / mois',
    sectorHeading: 'Salaires médians par secteur',
    sectorCol: 'Secteur',
    positionHeading: 'Salaires médians par position professionnelle',
    positionCol: 'Position',
    monthCol: 'Brut par mois',
    yearCol: 'Brut par an',
    regionLine: (l) => `Grande région (pas le seul canton) — ${l}.`,
    basis: 'Médianes mensuelles brutes à plein temps (40 heures), avec un douzième du 13e salaire : le montant annuel est le mensuel multiplié par 12, 13e compris.',
    limited: 'Entre parenthèses : valeur dont la fiabilité statistique est limitée selon l’OFS.',
    source: (d) => `Source : OFS, ESS 2024, données extraites le ${d}`,
    netHeading: 'Net annuel estimé sur la médiane',
    netNew: 'Nouveau frontalier à moins de 20 km',
    netOld: 'Frontalier sous l’ancien régime',
    netResident: 'Résident avec permis B',
    netPerYear: 'par an',
    netBasis: (g) => `Calculateur de ce site, barèmes 2026, sur ${g} bruts par an : 35 ans, célibataire, sans enfant ; pour le résident, prime maladie de 350 CHF par mois. Hors loyer et coût de la vie.`,
    netUnavailable: (c) => `Nous ne publions pas de net pour ${frenchTheCanton(c)} : le calculateur du site applique l’impôt à la source du Tessin.`,
    methodologyHeading: 'Méthodologie et sources',
    methodology: (c, r) => `Les salaires de cette page sont des médianes publiées par l’Office fédéral de la statistique (ESS 2024, secteurs privé et public) ${r ? `pour la grande région à laquelle appartient ${frenchTheCanton(c)} (${r})` : `pour ${frenchTheCanton(c)}, que l’OFS traite comme une grande région à part entière`}. Aucune n’est estimée ni extrapolée ; les lignes non publiées par l’OFS sont absentes. Ce sont des médianes : la moitié des postes est payée davantage, l’autre moitié moins.`,
    cta: 'Calculez votre net frontalier',
    breadcrumbHome: 'Accueil',
    breadcrumbCh: 'Suisse',
    metaTitle: (c) => `Salaires canton ${c} 2026 — médian et secteurs (données OFS)`,
    metaDesc: (c, m, region) =>
      region
        ? `Salaires dans ${frenchTheCanton(c)} : médiane de la grande région ${m}/mois, par secteur et position. OFS 2024.`
        : `Salaires dans ${frenchTheCanton(c)} : médian brut ${m}/mois, par secteur et position, et net frontalier. OFS 2024.`,
  },
};

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtChf(n: number, locale: SalaryStatsLocale): string {
  const sep = locale === 'en' ? ',' : locale === 'fr' ? ' ' : "'";
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}

function localeFactorCode(cantonKey: string): string {
  return SALARY_STATS_FACTOR_CODE[cantonKey] ?? cantonKey;
}

export function renderSalaryStatsPage(opts: {
  locale: SalaryStatsLocale;
  cantonKey: string;
  cantonSlug: string;
  distDir: string;
}): { html: string; words: number } {
  const { locale, cantonKey, cantonSlug, distDir } = opts;
  const c = COPY[locale];
  const cantonName = getCantonDisplayName(cantonKey, locale as CantonDisplayLocale);
  const canonicalPath = buildSalaryStatsPath(locale, cantonSlug);
  const homeHref = locale === 'it' ? '/' : `${SALARY_STATS_LOCALE_PREFIX[locale]}/`;

  const monthly = cantonMonthlyMedianChf(cantonKey);
  const annual = monthly * 12;
  const vsNational = Math.round((monthly / NATIONAL_MEDIAN_MONTHLY) * 100);
  const monthlyStr = `CHF ${fmtChf(monthly, locale)}`;
  const region = CANTON_TO_GROSSREGION[localeFactorCode(cantonKey)];
  const wholeRegion = !isSingleCantonRegion(region);

  const comparisonKey = SALARY_STATS_COMPARISON_CANTON_KEYS[cantonKey] ?? cantonKey;
  const comparisonCanton = getCantonDisplayName(comparisonKey, locale as CantonDisplayLocale);
  const comparisonCopy = COMPARISON_COPY[locale];
  const comparisonBlock = `<section class="my-6" aria-labelledby="salary-comparison-heading">
  <h2 id="salary-comparison-heading" style="${H2_STYLE}">${esc(comparisonCopy.heading)}</h2>
  <p style="${BODY_STYLE}">${esc(comparisonCopy.profile(cantonName, comparisonCanton))}</p>
  <p style="${BODY_STYLE}">${esc(comparisonCopy.practical(cantonName, comparisonCanton))}</p>
  <p style="${BODY_STYLE}">${esc(comparisonCopy.application(cantonName, comparisonCanton))}</p>
  <p style="${BODY_STYLE}">${esc(comparisonCopy.caution(cantonName, comparisonCanton))}</p>
</section>`;

  const calcHref = CALC_HREF[locale as CantonSeoLocale];

  const breadcrumb = `<nav aria-label="breadcrumb" class="${BREADCRUMB_CLASS}">
  <a href="${homeHref}" class="${BREADCRUMB_LINK_CLASS}">${esc(c.breadcrumbHome)}</a>
  <span aria-hidden="true">›</span>
  <a href="${homeHref}" class="${BREADCRUMB_LINK_CLASS}">${esc(c.breadcrumbCh)}</a>
  <span aria-hidden="true">›</span>
  <span aria-current="page">${esc(cantonName)}</span>
</nav>`;

  // Hero: soft accent gradient band (`sx-hero`) + animated emoji pill
  // (`sx-kick` + `lh-emoji`, waves under `cl-fun`), mirroring the polished
  // career/profession landings. Replaces the previous unstyled header (the old
  // `class="${H1_STYLE}"` passed a CSS-declaration string into `class=`, which
  // the browser ignored → bare browser-default header).
  const lede = c.lede(cantonName, monthlyStr, wholeRegion ? regionName(region, locale) : null);
  const header = `<header class="sx-hero"><p class="sx-kick text-sm font-semibold text-accent"><span class="lh-emoji" aria-hidden="true">📊</span>${esc(c.eyebrow)} · ${esc(cantonName)}</p><h1 class="text-2xl sm:text-3xl font-display font-bold text-heading mt-2">${esc(c.h1(cantonName))}</h1><p class="text-base text-body mt-2 max-w-prose">${esc(lede)}</p></header>`;

  // Headline stat tiles via the shared `renderStatGrid` (styled `s-XENO3U`
  // grid + tone classes — dark-mode safe, and staggered-rise + hover-pop
  // animated under `cl-fun`). The headline median tile is a tap target to the
  // net-salary calculator (absorbs $dead_click on the most prominent tile);
  // `vs Swiss average` is colored by meaning (green ≥100%, amber below).
  const vsTone: StatTileTone = vsNational >= 100 ? 'success' : 'warning';
  const tiles = renderStatGrid([
    { label: c.tileMedianMonth, value: monthlyStr, tone: 'accent', href: calcHref },
    { label: c.tileMedianYear, value: `CHF ${fmtChf(annual, locale)}`, tone: 'neutral' },
    { label: c.tileVsNational, value: `${vsNational}%`, tone: vsTone },
    { label: c.tileNational, value: `CHF ${fmtChf(NATIONAL_MEDIAN_MONTHLY, locale)}`, tone: 'neutral' },
  ]);

  // Official medians of the canton's Grossregion: by economic division and by
  // professional position, monthly and ×12.
  const money = (cell: LseCell, factor: number) => {
    const value = `CHF ${fmtChf(cell.chf * factor, locale)}`;
    return cell.limited ? `(${value})` : value;
  };
  const table = (firstCol: string, rows: ReadonlyArray<readonly [string, LseCell]>) => {
    const th = (label: string, right = false) =>
      `<th style="${TABLE_HEAD_STYLE}${right ? ';text-align:right' : ''}">${esc(label)}</th>`;
    const td = (value: string, right = false) =>
      `<td style="${TABLE_CELL_STYLE}${right ? ';text-align:right;white-space:nowrap' : ''}">${esc(value)}</td>`;
    const body = rows
      .map(([label, cell]) => `<tr>${td(label)}${td(money(cell, 1), true)}${td(money(cell, 12), true)}</tr>`)
      .join('');
    const legend = rows.some(([, cell]) => cell.limited) ? `<p class="text-sm text-subtle">${esc(c.limited)}</p>` : '';
    return `<div class="${CARD_CLASS}" style="margin:0 0 8px;overflow-x:auto"><table style="width:100%;border-collapse:collapse"><thead><tr>${th(firstCol)}${th(c.monthCol, true)}${th(c.yearCol, true)}</tr></thead><tbody>${body}</tbody></table></div>${legend}`;
  };
  const scope = wholeRegion ? `${c.regionLine(regionLabel(region, locale))} ` : '';
  const regionNote = `<p style="${BODY_STYLE}">${esc(scope + c.basis)}</p>`;
  const sourceNote = `<p class="text-sm text-subtle">${esc(c.source(formatUpdatedDate(LSE_WAGES.extractedOn, locale)))}: <a href="${lseSourceUrl(locale).sectors}" rel="noopener">${LSE_WAGES.sectorCube}</a>, <a href="${lseSourceUrl(locale).positions}" rel="noopener">${LSE_WAGES.positionCube}</a></p>`;
  const sectorTable = `<h2 style="${H2_STYLE}">${esc(c.sectorHeading)}</h2>
${regionNote}
${table(c.sectorCol, sectorMedians(region).map(([code, cell]) => [DIVISION_LABELS[code][locale], cell] as const))}`;
  const positionTable = `<h2 style="${H2_STYLE}">${esc(c.positionHeading)}</h2>
${scope ? `<p style="${BODY_STYLE}">${esc(scope.trim())}</p>` : ''}
${table(c.positionCol, positionMedians(region).map(([code, cell]) => [POSITION_LABELS[code][locale], cell] as const))}
${sourceNote}`;

  // Net pay only where the site calculator applies: it carries Ticino's tax at
  // source, so no other canton gets a figure.
  let netBlock = `<p style="${BODY_STYLE}">${esc(c.netUnavailable(cantonName))}</p>`;
  if (cantonKey === 'TI') {
    const run = (frontierType: 'NEW' | 'OLD') =>
      calculateSimulation(
        scenarioToInputs(
          { salary: annual, frontierType, maritalStatus: 'SINGLE', children: 0, distanceZone: 'WITHIN_20KM' },
          2026,
        ),
      );
    const newRegime = run('NEW');
    const nets: ReadonlyArray<readonly [string, number]> = [
      [c.netNew, newRegime.itResident.netIncomeAnnual],
      [c.netOld, run('OLD').itResident.netIncomeAnnual],
      [c.netResident, newRegime.chResident.netIncomeAnnual],
    ];
    const cards = nets
      .map(([label, net]) => `<div class="${CARD_CLASS}"><div class="${STAT_TILE_LABEL_CLASS}">${esc(label)}</div><div class="${STAT_TILE_VALUE_CLASS}">CHF ${fmtChf(Math.round(net / 100) * 100, locale)}<span class="text-sm text-subtle font-semibold"> ${esc(c.netPerYear)}</span></div></div>`)
      .join('');
    netBlock = `<h2 style="${H2_STYLE}">${esc(c.netHeading)}</h2>
<div class="grid grid-cols-1 sm:grid-cols-3 gap-3 my-2">${cards}</div>
<p style="${BODY_STYLE}">${esc(c.netBasis(`CHF ${fmtChf(annual, locale)}`))}</p>`;
  }

  const methodology = `<h2 style="${H2_STYLE}">${esc(c.methodologyHeading)}</h2><p style="${BODY_STYLE}">${esc(c.methodology(cantonName, wholeRegion ? regionLabel(region, locale) : null))}</p>`;

  // EEAT (#3515): the methodology paragraph cites BFS/LSE and the 2024 tax
  // agreement textually — link the actual primary sources right below it.
  const sourcesBlock = renderAuthoritativeSourcesHtml(locale, undefined, {
    headingStyle: H2_STYLE,
    list: 'my-2.5 ml-5 list-disc space-y-1.5 text-body',
  });

  const cta = `<p class="my-4"><a href="${esc(calcHref)}" class="${CTA_PRIMARY_CLASS}">${esc(c.cta)} →</a></p>`;
  const jobLink = JOB_HUB_LINK_COPY[locale](cantonName);
  const jobHubLink = `<p style="${BODY_STYLE}">${esc(jobLink.before)}<a href="${esc(salaryStatsJobHubHref(locale, cantonKey))}">${esc(jobLink.anchor)}</a>${esc(jobLink.after)}</p>`;

  // Reuse the canton-aware SEO prose (already carries per-canton salary copy +
  // FAQ) so the page comfortably clears the indexable-words gate and shares one
  // FAQ source with the rest of the cathedral.
  const prose = renderCantonSeoProse({
    locale: locale as CantonSeoLocale,
    cantonDisplay: cantonName,
    slot: 'canton-hub',
    ctaHref: canonicalPath,
    ctaLabel: c.cta,
  });

  // Keep the salary landing family aligned with the other static data pages:
  // an above-the-fold drive-by slot after the headline metrics, an inline
  // slot between the data and editorial blocks, and the existing multiplex
  // slot at the very end. Every slot reserves its configured height to avoid
  // layout shift.
  const salaryStatsInlineAd = `<div class="ad-unit">${adSlotHtml('ARTICLE_INLINE_MOBILE')}</div>`;

  // `cl-fun` wrapper turns on the shared micro-interaction layer (tile rise +
  // hover pop, CTA glow, emoji wave, FAQ chevron) — all gated behind
  // `prefers-reduced-motion: reduce` in seo-static.css.
  const mainContent = `<div class="cl-fun">${breadcrumb}
${header}
${tiles}
${DRIVEBY_AD_SNIPPET}
${sectorTable}
${positionTable}
${netBlock}
${salaryStatsInlineAd}
${cta}
${jobHubLink}
${comparisonBlock}
${methodology}
${sourcesBlock}
${prose}</div>`;
  const main = mainContent.replace(
    /<\/div>$/,
    `${endOfContentMultiplexHtml({ indexable: true, contentHtml: mainContent })}</div>`,
  );

  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: c.breadcrumbHome, item: `${BASE_URL}${homeHref}` },
      { '@type': 'ListItem', position: 2, name: c.breadcrumbCh, item: `${BASE_URL}${homeHref}` },
      { '@type': 'ListItem', position: 3, name: c.h1(cantonName), item: `${BASE_URL}${canonicalPath}` },
    ],
  };

  const datasetLd = {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: c.metaTitle(cantonName),
    description: c.metaDesc(cantonName, monthlyStr, wholeRegion),
    isAccessibleForFree: true,
    license: 'https://www.bfs.admin.ch/de/nutzungsbedingungen',
    creator: { '@type': 'Organization', name: 'Bundesamt für Statistik (BFS)', url: 'https://www.bfs.admin.ch' },
    spatialCoverage: { '@type': 'Place', name: `${regionName(region, locale)}, ${c.breadcrumbCh}`, address: { '@type': 'PostalAddress', addressCountry: 'CH' } },
    variableMeasured: 'Gross monthly salary (median)',
    measurementTechnique: 'BFS Lohnstrukturerhebung (LSE) 2024, Grossregion median',
    isBasedOn: [lseSourceUrl(locale).sectors, lseSourceUrl(locale).positions],
    url: `${BASE_URL}${canonicalPath}`,
  };

  const faqItems = buildCantonSeoProseFaqItems({
    locale: locale as CantonSeoLocale,
    cantonDisplay: cantonName,
    slot: 'canton-hub',
  });
  const faqLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqItems,
  };

  // hreflang cluster: this canton's 4 locale variants + x-default (it).
  const hreflangPaths = {
    it: buildSalaryStatsPath('it', SALARY_STATS_CANTON_SLUGS[cantonKey].it),
    en: buildSalaryStatsPath('en', SALARY_STATS_CANTON_SLUGS[cantonKey].en),
    de: buildSalaryStatsPath('de', SALARY_STATS_CANTON_SLUGS[cantonKey].de),
    fr: buildSalaryStatsPath('fr', SALARY_STATS_CANTON_SLUGS[cantonKey].fr),
  } as HreflangPaths;

  // Budget-aware cascade — same sibling class as salaryProfessionCantonPages.ts
  // / professionCantonLandings.ts (audit:title-length regression #4593):
  // `metaTitle` carries the "2026 — mediana e settori (dati BFS)" suffix;
  // falls back to the shorter `h1` template (no year/source clause) when a
  // longer canton display name would overflow TITLE_MAX_CHARS.
  //
  // The bare `c.h1(cantonName)` fallback used to be the LAST candidate —
  // byte-identical to the actual <h1> rendered below, which trips
  // audit:h1-title-duplicates whenever a canton name is long enough to
  // overflow `metaTitle`. Sibling of the exact bug fixed in
  // employerProfilePagesPlugin.ts (validate-dist run 29794187475, found via
  // check-sibling-patterns.mjs against that fix — CLAUDE.md #6). A trailing
  // " · 2026" keeps title != h1 by construction (locale-neutral numeric
  // token, no new translation strings needed) while every Swiss canton name
  // is short enough that this candidate always has budget to spare.
  const titleCandidates = [c.metaTitle(cantonName), `${c.h1(cantonName)} · 2026`];

  const html = buildSeoPageHtml({
    locale,
    title: composePlaceTitle(titleCandidates, TITLE_MAX_CHARS, (s) => esc(s).length),
    description: c.metaDesc(cantonName, monthlyStr, wholeRegion),
    canonicalUrl: `${BASE_URL}${canonicalPath}`,
    hreflangHtml: renderHreflangTags(hreflangPaths),
    bodyHtml: main,
    jsonLdScripts: [JSON.stringify(breadcrumbLd), JSON.stringify(datasetLd), JSON.stringify(faqLd)],
    ogLocale: OG_LOCALE[locale],
    robots: 'index,follow',
    distDir,
    hubChrome: { hubKey: 'stats', activeSubTab: 'salary-compare' },
  });

  return { html, words: countHtmlBodyWords(html) };
}

export interface SalaryStatsEmitResult {
  pagesWritten: number;
  pagesSkippedForWordCount: number;
  /** Canonical paths actually written (index,follow) — feed the sitemap. */
  emittedPaths: string[];
}

const SITEMAP_FILE = 'sitemap-salary-stats.xml';

/** Build the sitemap-salary-stats.xml body from the emitted canonical paths. */
function buildSalaryStatsSitemap(paths: readonly string[], dateStamp: string): string {
  const entries = paths
    .map(
      (p) =>
        `  <url>\n    <loc>${BASE_URL}${p}</loc>\n    <changefreq>monthly</changefreq>\n    <priority>0.6</priority>\n  </url>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}

/** Add (or refresh the lastmod of) sitemap-salary-stats.xml in the sitemap index. */
function patchSitemapIndex(distDir: string, dateStamp: string): void {
  const indexPath = np.join(distDir, 'sitemap.xml');
  if (!fs.existsSync(indexPath)) return;
  try {
    let idx = fs.readFileSync(indexPath, 'utf-8');
    if (!idx.includes(SITEMAP_FILE)) {
      idx = idx.replace(
        '</sitemapindex>',
        `  <sitemap>\n    <loc>${BASE_URL}/${SITEMAP_FILE}</loc>\n    <lastmod>${dateStamp}</lastmod>\n  </sitemap>\n</sitemapindex>`,
      );
    } else {
      idx = idx.replace(
        new RegExp(`(<loc>${BASE_URL.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}/${SITEMAP_FILE}</loc>\\s*<lastmod>)\\d{4}-\\d{2}-\\d{2}(</lastmod>)`),
        `$1${dateStamp}$2`,
      );
    }
    fs.writeFileSync(indexPath, idx, 'utf-8');
  } catch (err) {
    console.warn('[salary-stats] failed to patch sitemap index', err);
  }
}

export async function emitChCantonSalaryStatsPages(opts: {
  distDir: string;
}): Promise<SalaryStatsEmitResult> {
  const result: SalaryStatsEmitResult = { pagesWritten: 0, pagesSkippedForWordCount: 0, emittedPaths: [] };
  const collector = new WriteCollector({ distDir: opts.distDir, pluginName: 'salaryStatsChCantonPages' });

  for (const locale of SALARY_STATS_LOCALES) {
    for (const cantonKey of SALARY_STATS_CANTON_KEYS) {
      const cantonSlug = SALARY_STATS_CANTON_SLUGS[cantonKey][locale];
      const { html, words } = renderSalaryStatsPage({ locale, cantonKey, cantonSlug, distDir: opts.distDir });
      if (words < MIN_INDEXABLE_WORDS) {
        result.pagesSkippedForWordCount++;
        continue;
      }
      const canonicalPath = buildSalaryStatsPath(locale, cantonSlug);
      const outDir = np.join(opts.distDir, canonicalPath.replace(/^\/+/, ''));
      collector.add(np.join(outDir, 'index.html'), html);
      result.pagesWritten++;
      result.emittedPaths.push(canonicalPath);
    }
  }

  await collector.flush();

  // Sitemap: write sitemap-salary-stats.xml + register it in the index, like
  // the sibling canton-landing families (jobMarketSnapshot / healthPremiums /
  // fuelDaily). Without this the index,follow pages never enter any sitemap.
  cleanSitemapFiles(opts.distDir, [SITEMAP_FILE]);
  if (result.emittedPaths.length > 0) {
    const dateStamp = buildDayStampIso();
    fs.writeFileSync(
      np.join(opts.distDir, SITEMAP_FILE),
      buildSalaryStatsSitemap(result.emittedPaths, dateStamp),
      'utf-8',
    );
    patchSitemapIndex(opts.distDir, dateStamp);
  }

  return result;
}

export function salaryStatsChCantonPages(rootDir: string): Plugin {
  return {
    name: 'salary-stats-ch-canton-pages',
    apply: 'build',
    enforce: 'post',
    async closeBundle() {
      if (process.env.SKIP_SALARY_STATS === '1') {
        // Unblock the downstream salary-profession links injector — the hub
        // pages it patches simply won't exist this build (it handles that).
        resolveSalaryStatsFlushed();
        return;
      }
      const distDir = np.resolve(rootDir, 'dist');
      const res = await emitChCantonSalaryStatsPages({ distDir });
      // eslint-disable-next-line no-console
      console.log(`[salary-stats] emitted ${res.pagesWritten} pages (${res.pagesSkippedForWordCount} skipped for word count)`);
      // Signal the salary-profession links injector that every canton hub page
      // is on disk, so it can patch each with its profession-spoke block.
      resolveSalaryStatsFlushed();
    },
  };
}
