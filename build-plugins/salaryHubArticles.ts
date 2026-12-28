/**
 * Salary Hub SEO — Evergreen blog articles.
 *
 * Generates 8 long-form articles in 4 locales (32 pages) that serve as
 * content hubs with cross-links to salary scenario pages.
 * Each article uses the blog 3-column layout with 14 AdSense slots.
 *
 * These are standalone static pages — they don't go through the SPA
 * blog system, but use the same ad layout and visual style.
 */

import { localeHomeUrl } from './shared/breadcrumbHome';
import type { SimulationResult } from '../types';
import {
  getOfficialWithholdingTaxTableGroups,
  OFFICIAL_WITHHOLDING_TAX_OVERVIEW_URL,
  WITHHOLDING_2027_COPY,
  WITHHOLDING_2027_DIAGRAM_URL,
  WITHHOLDING_CODE_GUIDE_SLUGS,
  withholdingCodeGuideLink,
  withholdingRatesPath,
} from '../services/fisco/officialWithholdingTaxTables';
import { formatWithholdingExampleRate } from '../services/fisco/tables2027Examples';
import { adSlotHtml } from './lib/adSlotHtml';
import { BASE_URL } from './constants';
import { DEFAULT_EXCHANGE_RATE, SWISS_CHILD_ALLOWANCE_ANNUAL } from '../constants';
import { buildFullPath, LOCALE_CALC_PREFIX, type SalaryHubScenario } from './salaryHubScenarios';
import { withholdingRates } from './salaryHubContent';
import { italianPercent } from './shared/italianPercent';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { renderHreflangTags } from './shared/hreflang';
import { differentiateH1FromTitle } from './shared/seoContentTokens';
import { buildTitleWithBrand } from './shared/titleSuffix';
import { renderAuthoritativeSourcesHtml } from './shared/authoritativeSources';
import { imageObjectLd } from '../services/seo/imageObjectLd';
import { guardArticleJsonLdDescription } from './shared/safeTruncate';
import { fiscalReviewLd, fiscalReviewLineHtml, isReviewedStaticPath } from './shared/fiscalReview';
import {
  prepareGuideDossierContent,
  renderGuideDossierHero,
  resolveSalaryGuideVisual,
  type GuideDossierLocale,
} from './shared/guideDossier';

/** Divisione delle contribuzioni, versione 1.2 (dicembre 2026): chi sceglie il 25% in Italia usa W-Z dal 2027. */
const OMNIBUS_DIRECTIVE_URL = 'https://www4.ti.ch/fileadmin/DFE/DC/DOC-IF/nuovo_accordo/Direttiva_Decreto_Omnibus__vers._1.2_-_dicembre_2026_.pdf';

type Locale = 'it' | 'en' | 'de' | 'fr';

const fmtCHF = (n: number): string => Math.round(n).toLocaleString('de-CH');

/** Assegno mensile per figlio: derivato dalla costante annua usata dal motore. */
const CHILD_ALLOWANCE_MONTHLY = SWISS_CHILD_ALLOWANCE_ANNUAL / 12;

// ── Article definition ──────────────────────────────────────────

export interface EvergreenArticle {
  id: string;
  slugs: Record<Locale, string>;
  titles: Record<Locale, string>;
  descriptions: Record<Locale, string>;
  /** Generate HTML body given pre-computed scenario data */
  body: (locale: Locale, scenarioData: ScenarioDataMap) => string;
  faqItems: (locale: Locale, scenarioData: ScenarioDataMap) => Array<{ q: string; a: string }>;
  /** Which salary hub scenarios to cross-link */
  relatedScenarioFilter: (s: SalaryHubScenario) => boolean;
}

export interface ScenarioDataMap {
  scenarios: SalaryHubScenario[];
  results: Map<SalaryHubScenario, SimulationResult>;
}

/** URL path prefix per locale for articles. */
const ARTICLE_PREFIX: Record<Locale, string> = {
  it: '/guida-frontaliere',
  en: '/en/cross-border-guide',
  de: '/de/grenzgaenger-ratgeber',
  fr: '/fr/guide-frontalier',
};

function articleUrl(article: EvergreenArticle, locale: Locale): string {
  return `${ARTICLE_PREFIX[locale]}/${article.slugs[locale]}/`;
}

function scenarioLink(s: SalaryHubScenario, locale: Locale): string {
  const path = buildFullPath(s, locale);
  return `<a href="${path}">CHF ${fmtCHF(s.salary)}</a>`;
}

function scenarioGrid(scenarios: SalaryHubScenario[], locale: Locale): string {
  const labels: Record<Locale, {
    caption: string;
    gross: string;
    regime: string;
    family: string;
    distance: string;
    open: string;
    old: string;
    newer: string;
    married: string;
    single: string;
    child: string;
    children: string;
    noChildren: string;
    within: string;
    over: string;
    outside: string;
  }> = {
    it: { caption: 'Casi di esempio: apri una riga per vedere la simulazione completa.', gross: 'Lordo annuo', regime: 'Regime', family: 'Famiglia', distance: 'Distanza', open: 'Apri il caso', old: 'Vecchio frontaliere', newer: 'Nuovo frontaliere', married: 'Sposato', single: 'Single', child: 'figlio', children: 'figli', noChildren: 'Nessun figlio', within: 'Entro 20 km', over: 'Oltre 20 km', outside: 'Non frontaliere ai sensi dell’Accordo' },
    en: { caption: 'Example cases: open a row to see the full simulation.', gross: 'Annual gross', regime: 'Regime', family: 'Family', distance: 'Distance', open: 'Open case', old: 'Old cross-border worker', newer: 'New cross-border worker', married: 'Married', single: 'Single', child: 'child', children: 'children', noChildren: 'No children', within: 'Within 20 km', over: 'Over 20 km', outside: 'Not a cross-border worker under the Agreement' },
    de: { caption: 'Beispielfälle: Öffnen Sie eine Zeile für die vollständige Simulation.', gross: 'Jahresbrutto', regime: 'Regime', family: 'Familie', distance: 'Entfernung', open: 'Fall öffnen', old: 'Alter Grenzgänger', newer: 'Neuer Grenzgänger', married: 'Verheiratet', single: 'Ledig', child: 'Kind', children: 'Kinder', noChildren: 'Keine Kinder', within: 'Innerhalb 20 km', over: 'Über 20 km', outside: 'Kein Grenzgänger im Sinne des Abkommens' },
    fr: { caption: 'Exemples : ouvrez une ligne pour consulter la simulation complète.', gross: 'Brut annuel', regime: 'Régime', family: 'Foyer', distance: 'Distance', open: 'Voir le cas', old: 'Ancien frontalier', newer: 'Nouveau frontalier', married: 'Marié', single: 'Célibataire', child: 'enfant', children: 'enfants', noChildren: 'Sans enfant', within: 'Jusqu’à 20 km', over: 'Plus de 20 km', outside: 'Non frontalier au sens de l’Accord' },
  };
  const copy = labels[locale];
  const rows = scenarios.slice(0, 8).map(s => {
    const path = buildFullPath(s, locale);
    // Fuori dall'elenco dei comuni non si è frontalieri ai sensi dell'Accordo,
    // né vecchi né nuovi: la riga non può attribuire un regime.
    const regime = s.distanceZone === 'OVER_20KM' ? copy.outside : s.frontierType === 'OLD' ? copy.old : copy.newer;
    const familyStatus = s.maritalStatus === 'MARRIED' ? copy.married : copy.single;
    const family = s.children > 0 ? `${familyStatus}, ${s.children} ${s.children === 1 ? copy.child : copy.children}` : `${familyStatus}, ${copy.noChildren}`;
    const distance = s.distanceZone === 'OVER_20KM' ? copy.over : copy.within;
    return `<tr><td>CHF ${fmtCHF(s.salary)}</td><td>${regime}</td><td>${family}</td><td>${distance}</td><td><a href="${path}">${copy.open}</a></td></tr>`;
  });

  return `<div class="guide-dossier-table-wrap" role="region" aria-label="${copy.caption}" tabindex="0"><table class="guide-dossier-scenarios"><caption>${copy.caption}</caption><thead><tr><th scope="col">${copy.gross}</th><th scope="col">${copy.regime}</th><th scope="col">${copy.family}</th><th scope="col">${copy.distance}</th><th scope="col">${copy.open}</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

const DISTANCE_COMPARISON_COPY: Record<Locale, {
  title: string;
  intro: string;
  caption: string;
  aspect: string;
  within: string;
  over: string;
  net: string;
  openWithin: string;
  openOver: string;
  withholding: string;
  withinWithholding: string;
  overWithholding: string;
  italianTax: string;
  withinItalianTax: string;
  overItalianTax: string;
  allowance: string;
  withinAllowance: string;
  overAllowance: string;
  notes: string;
  distanceNote: string;
  allowanceNote: string;
  source: string;
  tocLabel: string;
}> = {
  it: {
    title: 'Confronto diretto: cosa cambia con i 20 km',
    intro: 'Esempio omogeneo: residente in Italia assunto oggi in Ticino, single, senza figli, CHF 80’000 lordi annui. Se il Comune è nell’elenco è un nuovo frontaliere; se non lo è, non è frontaliere ai sensi dell’Accordo.',
    caption: 'Scenario illustrativo: residente in Italia, single, senza figli, CHF 80’000 lordi annui. Netto stimato dal calcolatore.',
    aspect: 'Aspetto',
    within: 'Comune nella fascia dei 20 km',
    over: 'Comune oltre la fascia dei 20 km',
    net: 'Netto annuo simulato',
    openWithin: 'Apri la simulazione entro 20 km',
    openOver: 'Apri la simulazione oltre 20 km',
    withholding: 'Imposta alla fonte svizzera',
    withinWithholding: 'Imposta alla fonte ridotta all’80%.',
    overWithholding: 'L’imposta alla fonte resta trattenuta in Svizzera.',
    italianTax: 'Imposizione in Italia',
    withinItalianTax: 'IRPEF concorrente con credito d’imposta proporzionale.',
    overItalianTax: 'Tassazione in Italia con credito per le imposte svizzere.',
    allowance: 'Franchigia di 10.000 €',
    withinAllowance: 'Prevista nel regime standard descritto per i nuovi frontalieri.',
    overAllowance: 'Non dipende dalla fascia dei 20 km; vanno verificati gli altri requisiti di legge.',
    notes: 'Due regole da tenere distinte',
    distanceNote: 'Per individuare la fascia fa fede l’elenco ufficiale dei Comuni allegato all’accordo amichevole del 22 dicembre 2023. È sufficiente che il territorio comunale ricada anche solo in parte nella zona dei 20 km: non conta la distanza dal luogo di lavoro né il percorso stradale.',
    allowanceNote: 'Per i residenti in Italia, la franchigia richiede lavoro dipendente all’estero in zona di frontiera o in Paesi limitrofi, continuativo e oggetto esclusivo del rapporto.',
    source: 'Fonte: Camera dei deputati, articolo 4 della legge 83/2023.',
    tocLabel: 'Confronto dei due regimi',
  },
  en: {
    title: 'Direct comparison: what changes at 20 km',
    intro: 'Like-for-like example: an Italian resident hired in Ticino today, single, no children, CHF 80,000 gross per year. If the municipality is on the official list this is a new cross-border worker; if not, the person is not a cross-border worker under the Agreement.',
    caption: 'Illustrative case: Italian resident, single, no children, CHF 80,000 gross per year. Net values are calculated by the salary tool.',
    aspect: 'Rule',
    within: 'Municipality in the 20 km zone',
    over: 'Municipality beyond the 20 km zone',
    net: 'Simulated annual net',
    openWithin: 'Open the within-20-km simulation',
    openOver: 'Open the over-20-km simulation',
    withholding: 'Swiss withholding tax',
    withinWithholding: 'Withholding tax reduced to 80%.',
    overWithholding: 'Swiss withholding tax is still withheld.',
    italianTax: 'Taxation in Italy',
    withinItalianTax: 'Concurrent IRPEF taxation with a proportional tax credit.',
    overItalianTax: 'Italy taxes the income with a credit for Swiss taxes.',
    allowance: '€10,000 allowance',
    withinAllowance: 'Included in the standard regime described for new cross-border workers.',
    overAllowance: 'It is not conditional on the 20 km zone; the other legal requirements still apply.',
    notes: 'Keep these two rules separate',
    distanceNote: 'The official municipality list attached to the mutual agreement of 22 December 2023 determines the zone. A municipality partly within the 20 km area is enough. Distance to the workplace and road distance do not determine it.',
    allowanceNote: 'For Italian residents, the allowance requires employment abroad in a border area or neighbouring country, carried out continuously and as the exclusive object of the employment relationship.',
    source: 'Source: Chamber of Deputies, Article 4 of Law 83/2023.',
    tocLabel: 'Compare the two regimes',
  },
  de: {
    title: 'Direkter Vergleich: Was sich bei 20 km ändert',
    intro: 'Vergleichbares Beispiel: in Italien ansässige Person mit neuer Stelle im Tessin, ledig, keine Kinder, CHF 80.000 Bruttojahreslohn. Steht die Gemeinde auf der amtlichen Liste, ist sie neuer Grenzgänger; sonst ist sie kein Grenzgänger im Sinne des Abkommens.',
    caption: 'Beispiel: in Italien ansässige Person, ledig, keine Kinder, CHF 80.000 brutto im Jahr. Die Nettowerte stammen aus dem Gehaltsrechner.',
    aspect: 'Regel',
    within: 'Gemeinde innerhalb der 20-km-Zone',
    over: 'Gemeinde ausserhalb der 20-km-Zone',
    net: 'Simuliertes Jahresnetto',
    openWithin: 'Simulation innerhalb von 20 km öffnen',
    openOver: 'Simulation ausserhalb von 20 km öffnen',
    withholding: 'Schweizer Quellensteuer',
    withinWithholding: 'Die Quellensteuer wird auf 80 % reduziert.',
    overWithholding: 'Die Quellensteuer wird weiterhin in der Schweiz abgezogen.',
    italianTax: 'Besteuerung in Italien',
    withinItalianTax: 'Parallele IRPEF-Besteuerung mit anteiliger Steueranrechnung.',
    overItalianTax: 'Italien besteuert das Einkommen und rechnet die Schweizer Steuern an.',
    allowance: 'Freibetrag von 10.000 €',
    withinAllowance: 'Im hier beschriebenen Standardregime für neue Grenzgänger vorgesehen.',
    overAllowance: 'Nicht von der 20-km-Zone abhängig; die übrigen gesetzlichen Voraussetzungen gelten weiterhin.',
    notes: 'Zwei Regeln, die getrennt zu betrachten sind',
    distanceNote: 'Massgeblich ist die offizielle Gemeindeliste der Verständigungsvereinbarung vom 22. Dezember 2023. Es reicht, wenn das Gemeindegebiet teilweise in die 20-km-Zone fällt. Die Entfernung zum Arbeitsplatz oder die Strassenstrecke zählt nicht.',
    allowanceNote: 'Für in Italien Ansässige setzt der Freibetrag eine kontinuierliche Arbeitnehmertätigkeit im Ausland in einem Grenzgebiet oder Nachbarland voraus, die ausschliesslicher Gegenstand des Arbeitsverhältnisses ist.',
    source: 'Quelle: Abgeordnetenkammer, Artikel 4 des Gesetzes 83/2023.',
    tocLabel: 'Die beiden Regime vergleichen',
  },
  fr: {
    title: 'Comparaison directe : ce qui change à 20 km',
    intro: 'Exemple comparable : résident en Italie embauché aujourd’hui au Tessin, célibataire, sans enfant, CHF 80 000 bruts par an. Si la commune figure sur la liste officielle, c’est un nouveau frontalier ; sinon, la personne n’est pas frontalière au sens de l’Accord.',
    caption: 'Exemple : résident en Italie, célibataire, sans enfant, CHF 80 000 bruts par an. Les montants nets sont calculés par l’outil salaire.',
    aspect: 'Règle',
    within: 'Commune dans la zone des 20 km',
    over: 'Commune au-delà de la zone des 20 km',
    net: 'Net annuel simulé',
    openWithin: 'Ouvrir la simulation dans la zone de 20 km',
    openOver: 'Ouvrir la simulation au-delà de 20 km',
    withholding: 'Impôt à la source suisse',
    withinWithholding: 'Impôt à la source réduit à 80 %.',
    overWithholding: 'L’impôt à la source reste prélevé en Suisse.',
    italianTax: 'Imposition en Italie',
    withinItalianTax: 'IRPEF en Italie avec crédit d’impôt proportionnel.',
    overItalianTax: 'L’Italie impose le revenu avec un crédit pour les impôts suisses.',
    allowance: 'Franchise de 10 000 €',
    withinAllowance: 'Prévue dans le régime standard décrit pour les nouveaux frontaliers.',
    overAllowance: 'Elle ne dépend pas de la zone des 20 km ; les autres conditions légales restent nécessaires.',
    notes: 'Deux règles à distinguer',
    distanceNote: 'La liste officielle des communes annexée à l’accord amiable du 22 décembre 2023 détermine la zone. Il suffit que le territoire communal soit partiellement situé dans la zone des 20 km. La distance jusqu’au lieu de travail et le trajet routier ne comptent pas.',
    allowanceNote: 'Pour les résidents en Italie, la franchise suppose une activité salariée exercée à l’étranger en zone frontalière ou dans un pays limitrophe, de façon continue et comme objet exclusif du rapport de travail.',
    source: 'Source : Chambre des députés, article 4 de la loi 83/2023.',
    tocLabel: 'Comparer les deux régimes',
  },
};

function renderDistanceComparison(data: ScenarioDataMap, locale: Locale): string {
  const copy = DISTANCE_COMPARISON_COPY[locale];
  const example = (distanceZone: SalaryHubScenario['distanceZone']) =>
    data.scenarios.find((scenario) =>
      scenario.salary === 80_000
      && scenario.frontierType === 'NEW'
      && scenario.maritalStatus === 'SINGLE'
      && scenario.children === 0
      && scenario.distanceZone === distanceZone,
    );
  const within = example('WITHIN_20KM');
  const over = example('OVER_20KM');
  const netFor = (scenario: SalaryHubScenario | undefined) => {
    const value = scenario ? data.results.get(scenario)?.itResident.netIncomeAnnual : undefined;
    return typeof value === 'number' && Number.isFinite(value) ? `CHF ${fmtCHF(value)}` : '—';
  };
  const simulationLink = (scenario: SalaryHubScenario | undefined, label: string) =>
    scenario ? `<a class="!text-on-accent" href="${buildFullPath(scenario, locale)}">${label}</a>` : '';

  return `<section class="guide-dossier-distance mb-8" aria-labelledby="distance-comparison-title">
    <div class="mb-4">
      <h2 class="mb-2 max-w-[42ch] font-display text-2xl font-bold leading-tight tracking-tight text-heading sm:text-3xl" id="distance-comparison-title">${copy.title}</h2>
      <p class="max-w-[72ch] text-base leading-relaxed text-subtle">${copy.intro}</p>
    </div>
    <div class="guide-dossier-table-wrap" role="region" aria-label="${copy.caption}" tabindex="0">
      <table class="guide-dossier-scenarios guide-dossier-distance__table !min-w-[670px]">
        <caption>${copy.caption}</caption>
        <thead><tr>
          <th class="!w-[18%] !whitespace-normal !bg-surface-alt !px-4 !py-4 !text-sm !text-heading" scope="col">${copy.aspect}</th>
          <th class="!w-[41%] !whitespace-normal !bg-navy-900 !px-5 !py-5 !text-on-accent" scope="col"><span class="block !whitespace-normal !text-base !leading-snug">${copy.within}</span><small class="mt-4 block !whitespace-normal !text-xs !font-medium !text-on-accent">${copy.net}</small><strong class="mt-0.5 block font-display !whitespace-normal !text-3xl !leading-tight !text-on-accent tabular-nums">${netFor(within)}</strong>${simulationLink(within, copy.openWithin)}</th>
          <th class="!w-[41%] !whitespace-normal !bg-navy-900 !px-5 !py-5 !text-on-accent" scope="col"><span class="block !whitespace-normal !text-base !leading-snug">${copy.over}</span><small class="mt-4 block !whitespace-normal !text-xs !font-medium !text-on-accent">${copy.net}</small><strong class="mt-0.5 block font-display !whitespace-normal !text-3xl !leading-tight !text-on-accent tabular-nums">${netFor(over)}</strong>${simulationLink(over, copy.openOver)}</th>
        </tr></thead>
        <tbody>
          <tr><th class="!w-[18%] !whitespace-normal !bg-surface-alt !text-sm !text-heading" scope="row">${copy.withholding}</th><td class="!w-[41%] !whitespace-normal">${copy.withinWithholding}</td><td class="!w-[41%] !whitespace-normal">${copy.overWithholding}</td></tr>
          <tr><th class="!w-[18%] !whitespace-normal !bg-surface-alt !text-sm !text-heading" scope="row">${copy.italianTax}</th><td class="!w-[41%] !whitespace-normal">${copy.withinItalianTax}</td><td class="!w-[41%] !whitespace-normal">${copy.overItalianTax}</td></tr>
          <tr><th class="!w-[18%] !whitespace-normal !bg-surface-alt !text-sm !text-heading" scope="row">${copy.allowance}</th><td class="!w-[41%] !whitespace-normal">${copy.withinAllowance}</td><td class="!w-[41%] !whitespace-normal">${copy.overAllowance}</td></tr>
        </tbody>
      </table>
    </div>
    <aside class="mt-4 rounded-xl bg-surface-alt px-4 py-4 text-body" aria-label="${copy.notes}">
      <p class="mb-0 text-sm leading-relaxed"><strong class="font-bold text-heading">${copy.notes}</strong></p>
      <p class="mb-0 mt-2 text-sm leading-relaxed">${copy.distanceNote}</p>
      <p class="mb-0 mt-2 text-sm leading-relaxed">${copy.allowanceNote} <a class="text-link underline underline-offset-4" href="https://documenti.camera.it/leg19/dossier/testi/FI0093.htm">${copy.source}</a></p>
    </aside>
  </section>`;
}

// ── Guida vecchio/nuovo frontaliere: profili 2027 ───────────────

const DFE_2027_BASE = 'https://www4.ti.ch/fileadmin/DFE/DC/DOC-IF/Aliquote_2027';
/** Riga DFE 71.401–72.000: stesso reddito annuo di CHF 72.000 per i due profili. */
const DFE_2027_A_URL = `${DFE_2027_BASE}/Tabella_A_2027.pdf#page=5`;
const DFE_2027_R_URL = `${DFE_2027_BASE}/Tabella_R_2027.pdf#page=5`;

const STATUS_GUIDE_ID = 'confronto-vecchio-nuovo-frontaliere';

interface StatusGuideCopy {
  lead: string;
  tableHeading: string;
  caption: string;
  columns: [string, string, string, string, string];
  oldProfile: string;
  newProfile: string;
  rates: [string, string];
  monthly: [string, string];
  yearly: [string, string];
  sources: [string, string];
  statusHeading: string;
  oldStatus: string;
  newStatus: string;
  datesHeading: string;
  dates: [string, string, string];
  limitsHeading: string;
  limits: string;
  basisHeading: string;
  basis: string;
  scenarios: string;
  faqs: Array<{ q: string; a: string }>;
}

const STATUS_GUIDE_COPY: Record<Locale, StatusGuideCopy> = {
  it: {
    lead: 'Con un reddito annuo determinante di CHF 72.000, una persona single senza figli ha nel 2027 una ritenuta ticinese del 10,20% se è un vecchio frontaliere (tabella A0) e dell’8,10% se è un nuovo frontaliere (tabella R0). Il confronto riguarda solo l’imposta trattenuta in Svizzera: per i nuovi frontalieri si aggiunge la tassazione italiana.',
    tableHeading: 'Ritenuta 2027 a confronto: A0 e R0',
    caption: 'Reddito annuo di CHF 72.000 in 12 mensilità identiche, riga DFE 71.401–72.000.',
    columns: ['Profilo', 'Tabella', 'Aliquota', 'Al mese', 'In un anno'],
    oldProfile: 'Vecchio frontaliere, single senza figli',
    newProfile: 'Nuovo frontaliere, single senza figli',
    rates: ['10,20%', '8,10%'],
    monthly: ['CHF 612', 'CHF 486'],
    yearly: ['CHF 7.344', 'CHF 5.832'],
    sources: ['Tabella A 2027 del DFE (PDF, pagina 5)', 'Tabella R 2027 del DFE (PDF, pagina 5)'],
    statusHeading: 'Chi è vecchio frontaliere e chi è nuovo',
    oldStatus: 'È vecchio frontaliere chi ha lavorato come dipendente in Ticino, nei Grigioni o in Vallese, anche per poco, tra il 31 dicembre 2018 e il 17 luglio 2023, abitando in un comune italiano che il Cantone di lavoro riconosceva allora come di confine e rientrando di regola ogni giorno. Anche oggi deve abitare in un comune dell’elenco e rientrare di regola ogni giorno; sono ammessi fino a 45 giorni l’anno senza rientro per motivi di lavoro. Il reddito del lavoro svizzero resta tassato esclusivamente in Svizzera.',
    newStatus: 'È nuovo frontaliere chi non ha quello statuto e rispetta le condizioni di frontaliere fiscale, fra cui il Comune della fascia di 20 km e il rientro in linea di principio quotidiano. La Svizzera applica l’80% dell’aliquota ordinaria dell’imposta alla fonte; l’Italia tassa lo stesso reddito, con una franchigia di EUR 10.000 e il credito per l’imposta pagata in Svizzera.',
    datesHeading: 'Tre date da non confondere',
    dates: [
      '17 luglio 2023: entra in vigore il nuovo accordo ed è la data che separa i due statuti.',
      '1° gennaio 2024: le nuove regole fiscali iniziano ad applicarsi.',
      'Anno fiscale 2033: ultimo anno del ristorno, pari al 40% dell’imposta dei vecchi frontalieri, che la Svizzera versa all’Italia. È un pagamento fra autorità.',
    ],
    limitsHeading: 'Che cosa questa tabella non dice',
    limits: 'La differenza fra A0 e R0 non è la differenza di stipendio netto. Il saldo italiano e il credito d’imposta di un nuovo frontaliere dipendono da cambio, contributi e situazione familiare e vanno calcolati a parte.',
    basisHeading: 'Fonte e ipotesi',
    basis: 'Le aliquote sono quelle delle tabelle A e R del Cantone Ticino per il 2027. Gli importi mensili applicano l’aliquota a CHF 6.000 per dodici mesi. Con tredicesima, bonus, figli o un coniuge cambiano il reddito determinante o la tabella.',
    scenarios: 'Simulazioni di esempio 2026',
    faqs: [
      { q: 'Chi è considerato "vecchio" frontaliere?', a: 'Chi ha lavorato come frontaliere fiscale in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023, con residenza nella fascia dei Comuni entro 20 km e rientro in linea di principio quotidiano. Non è richiesto un periodo minimo di occupazione.' },
      { q: 'Posso scegliere quale regime applicare?', a: 'Di regola no: lo statuto dipende dal lavoro svolto tra il 31 dicembre 2018 e il 17 luglio 2023 e dalle condizioni di residenza e rientro. C’è un’eccezione: chi non è vecchio frontaliere ma lavorava già in quel periodo e abita in certi comuni può scegliere in Italia un’imposta sostitutiva pari al 25% di quella svizzera (D.L. 113/2024, art. 6).' },
      { q: 'Quanto è la ritenuta 2027 su CHF 72.000?', a: 'Per una persona single senza figli, con 12 mensilità identiche: 10,20% in tabella A0, cioè CHF 612 al mese e CHF 7.344 l’anno; 8,10% in tabella R0, cioè CHF 486 al mese e CHF 5.832 l’anno.' },
      { q: 'Nel 2033 finisce la tassazione esclusiva dei vecchi frontalieri?', a: 'No. Con l’anno fiscale 2033 finisce il ristorno del 40% che la Svizzera versa all’Italia. Non è la fine della tassazione esclusiva in Svizzera.' },
    ],
  },
  en: {
    lead: 'On a determining annual income of CHF 72,000, a single person without children has a 2027 Ticino withholding rate of 10.20% as an old cross-border worker (table A0) and 8.10% as a new one (table R0). This compares only the tax withheld in Switzerland: new cross-border workers are also taxed in Italy.',
    tableHeading: '2027 withholding compared: A0 and R0',
    caption: 'Annual income of CHF 72,000 in 12 identical monthly salaries, DFE row 71,401–72,000.',
    columns: ['Profile', 'Table', 'Rate', 'Per month', 'Per year'],
    oldProfile: 'Old cross-border worker, single, no children',
    newProfile: 'New cross-border worker, single, no children',
    rates: ['10.20%', '8.10%'],
    monthly: ['CHF 612', 'CHF 486'],
    yearly: ['CHF 7,344', 'CHF 5,832'],
    sources: ['DFE 2027 table A (PDF, page 5, in Italian)', 'DFE 2027 table R (PDF, page 5, in Italian)'],
    statusHeading: 'Who is an old or a new cross-border worker',
    oldStatus: 'You count as an “old” cross-border worker if you were employed in Ticino, Graubünden or Valais, even briefly, between 31 December 2018 and 17 July 2023 while living in an Italian municipality that the canton where you worked recognised as a border municipality at the time and, as a rule, returning home every day. You must still live in a listed municipality and, as a rule, return home daily; up to 45 days a year without returning are allowed for work reasons. Swiss employment income remains taxable only in Switzerland.',
    newStatus: 'You are a new cross-border worker if you do not hold that status and meet the tax cross-border conditions, including a municipality in the 20 km zone and, in principle, daily return. Switzerland applies 80% of the ordinary withholding tax rate; Italy taxes the same income, with a EUR 10,000 allowance and a credit for the Swiss tax.',
    datesHeading: 'Three dates to keep apart',
    dates: [
      '17 July 2023: the new agreement enters into force and this date separates the two statuses.',
      '1 January 2024: the new tax rules start to apply.',
      'Tax year 2033: last year of the compensation, equal to 40% of the tax on old cross-border workers, that Switzerland pays to Italy. It is a payment between authorities.',
    ],
    limitsHeading: 'What this table does not tell you',
    limits: 'The gap between A0 and R0 is not the gap in net pay. The Italian balance and tax credit of a new cross-border worker depend on exchange rate, contributions and household, and need a separate calculation.',
    basisHeading: 'Source and assumptions',
    basis: 'The rates come from the Canton of Ticino tables A and R for 2027. The monthly amounts apply the rate to CHF 6,000 for twelve months. A thirteenth salary, bonuses, children or a spouse change the determining income or the table.',
    scenarios: '2026 example simulations',
    faqs: [
      { q: 'Who is considered an "old" cross-border worker?', a: 'Someone employed as a tax cross-border worker in Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023, living in the 20 km municipality zone and in principle returning daily. No minimum employment period is required.' },
      { q: 'Can I choose which regime applies?', a: 'As a rule, no: the status depends on the work done between 31 December 2018 and 17 July 2023 and on the residence and return conditions. There is one exception: someone who is not an old cross-border worker but was already working in that period and lives in certain municipalities can opt in Italy for a substitute tax equal to 25% of the Swiss tax (Decree-Law 113/2024, art. 6).' },
      { q: 'What is the 2027 withholding on CHF 72,000?', a: 'For a single person without children, with 12 identical monthly salaries: 10.20% under table A0, CHF 612 a month and CHF 7,344 a year; 8.10% under table R0, CHF 486 a month and CHF 5,832 a year.' },
      { q: 'Does exclusive taxation of old cross-border workers end in 2033?', a: 'No. Tax year 2033 ends the 40% compensation that Switzerland pays to Italy. It does not end exclusive taxation in Switzerland.' },
    ],
  },
  de: {
    lead: 'Bei einem satzbestimmenden Jahreseinkommen von CHF 72.000 beträgt die Tessiner Quellensteuer 2027 für eine ledige Person ohne Kinder 10,20 % als alter Grenzgänger (Tarif A0) und 8,10 % als neuer Grenzgänger (Tarif R0). Verglichen wird nur die in der Schweiz abgezogene Steuer: Neue Grenzgänger werden zusätzlich in Italien besteuert.',
    tableHeading: 'Quellensteuer 2027 im Vergleich: A0 und R0',
    caption: 'Jahreseinkommen von CHF 72.000 in 12 gleichen Monatslöhnen, DFE-Zeile 71.401–72.000.',
    columns: ['Profil', 'Tarif', 'Satz', 'Pro Monat', 'Pro Jahr'],
    oldProfile: 'Alter Grenzgänger, ledig, ohne Kinder',
    newProfile: 'Neuer Grenzgänger, ledig, ohne Kinder',
    rates: ['10,20 %', '8,10 %'],
    monthly: ['CHF 612', 'CHF 486'],
    yearly: ['CHF 7.344', 'CHF 5.832'],
    sources: ['DFE-Tarif A 2027 (PDF, Seite 5, italienisch)', 'DFE-Tarif R 2027 (PDF, Seite 5, italienisch)'],
    statusHeading: 'Wer alter und wer neuer Grenzgänger ist',
    oldStatus: 'Als „alter“ Grenzgänger gilt, wer zwischen dem 31. Dezember 2018 und dem 17. Juli 2023, auch nur kurz, im Tessin, in Graubünden oder im Wallis angestellt war, in einer italienischen Gemeinde wohnte, die der Arbeitskanton damals als Grenzgemeinde anerkannte, und in der Regel täglich nach Hause zurückkehrte. Auch heute muss die Person in einer Gemeinde der Liste wohnen und in der Regel täglich zurückkehren; bis zu 45 Tage pro Jahr ohne Rückkehr sind aus beruflichen Gründen erlaubt. Das Schweizer Erwerbseinkommen wird weiterhin nur in der Schweiz besteuert.',
    newStatus: 'Neuer Grenzgänger ist, wer diesen Status nicht hat und die Bedingungen für steuerliche Grenzgänger erfüllt, darunter eine Gemeinde der 20-km-Zone und grundsätzlich die tägliche Heimkehr. Die Schweiz wendet 80 % des ordentlichen Quellensteuersatzes an; Italien besteuert dasselbe Einkommen mit einem Freibetrag von EUR 10.000 und rechnet die Schweizer Steuer an.',
    datesHeading: 'Drei Daten, die man nicht verwechseln darf',
    dates: [
      '17. Juli 2023: Das neue Abkommen tritt in Kraft; dieses Datum trennt die beiden Status.',
      '1. Januar 2024: Die neuen Steuerregeln werden angewendet.',
      'Steuerjahr 2033: letztes Jahr der Ausgleichszahlung von 40 % der Steuer der alten Grenzgänger, die die Schweiz an Italien leistet. Es ist eine Zahlung zwischen Behörden.',
    ],
    limitsHeading: 'Was diese Tabelle nicht sagt',
    limits: 'Der Abstand zwischen A0 und R0 ist nicht der Unterschied beim Nettolohn. Die italienische Reststeuer und die Anrechnung bei neuen Grenzgängern hängen von Wechselkurs, Beiträgen und Haushalt ab und sind gesondert zu berechnen.',
    basisHeading: 'Quelle und Annahmen',
    basis: 'Die Sätze stammen aus den Tarifen A und R 2027 des Kantons Tessin. Die Monatsbeträge wenden den Satz zwölf Monate lang auf CHF 6.000 an. Ein 13. Monatslohn, Boni, Kinder oder ein Ehepartner ändern das satzbestimmende Einkommen oder den Tarif.',
    scenarios: 'Beispielsimulationen 2026',
    faqs: [
      { q: 'Wer gilt als „alter“ Grenzgänger?', a: 'Wer zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 als steuerlicher Grenzgänger im Tessin, in Graubünden oder im Wallis gearbeitet hat, in der 20-km-Gemeindezone wohnte und grundsätzlich täglich heimkehrte. Eine Mindestbeschäftigungsdauer ist nicht verlangt.' },
      { q: 'Kann ich das Regime wählen?', a: 'In der Regel nein: Der Status hängt von der Tätigkeit zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 sowie von Wohnsitz und Heimkehr ab. Eine Ausnahme: Wer kein alter Grenzgänger ist, aber in diesem Zeitraum bereits gearbeitet hat und in bestimmten Gemeinden wohnt, kann in Italien eine Ersatzsteuer von 25 % der Schweizer Steuer wählen (D.L. 113/2024, Art. 6).' },
      { q: 'Wie hoch ist die Quellensteuer 2027 auf CHF 72.000?', a: 'Für eine ledige Person ohne Kinder mit 12 gleichen Monatslöhnen: 10,20 % im Tarif A0, also CHF 612 pro Monat und CHF 7.344 pro Jahr; 8,10 % im Tarif R0, also CHF 486 pro Monat und CHF 5.832 pro Jahr.' },
      { q: 'Endet 2033 die ausschliessliche Besteuerung der alten Grenzgänger?', a: 'Nein. Mit dem Steuerjahr 2033 endet die Ausgleichszahlung von 40 %, die die Schweiz an Italien leistet. Die ausschliessliche Besteuerung in der Schweiz endet damit nicht.' },
    ],
  },
  fr: {
    lead: 'Pour un revenu annuel déterminant de CHF 72 000, une personne célibataire sans enfant a en 2027 un taux tessinois d’impôt à la source de 10,20 % comme ancien frontalier (barème A0) et de 8,10 % comme nouveau frontalier (barème R0). La comparaison porte sur le seul impôt retenu en Suisse : les nouveaux frontaliers sont aussi imposés en Italie.',
    tableHeading: 'Impôt à la source 2027 : A0 et R0',
    caption: 'Revenu annuel de CHF 72 000 en 12 salaires mensuels identiques, ligne DFE 71 401–72 000.',
    columns: ['Profil', 'Barème', 'Taux', 'Par mois', 'Par an'],
    oldProfile: 'Ancien frontalier, célibataire sans enfant',
    newProfile: 'Nouveau frontalier, célibataire sans enfant',
    rates: ['10,20 %', '8,10 %'],
    monthly: ['CHF 612', 'CHF 486'],
    yearly: ['CHF 7 344', 'CHF 5 832'],
    sources: ['Barème A 2027 du DFE (PDF, page 5, en italien)', 'Barème R 2027 du DFE (PDF, page 5, en italien)'],
    statusHeading: 'Qui est ancien frontalier et qui est nouveau',
    oldStatus: 'Est ancien frontalier celui qui a été salarié, même brièvement, au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, en habitant dans une commune italienne que le canton de travail reconnaissait alors comme frontalière et en rentrant en principe chaque jour. Aujourd’hui encore, il doit habiter dans une commune de la liste et rentrer en principe chaque jour ; jusqu’à 45 jours par an sans retour sont admis pour des raisons professionnelles. Le revenu du travail suisse reste imposé uniquement en Suisse.',
    newStatus: 'Est nouveau frontalier la personne qui n’a pas ce statut et remplit les conditions du frontalier fiscal, dont une commune de la zone des 20 km et en principe le retour quotidien. La Suisse applique 80 % du taux ordinaire de l’impôt à la source ; l’Italie impose le même revenu, avec une franchise de 10 000 EUR et l’imputation de l’impôt suisse.',
    datesHeading: 'Trois dates à ne pas confondre',
    dates: [
      '17 juillet 2023 : le nouvel accord entre en vigueur ; cette date sépare les deux statuts.',
      '1er janvier 2024 : les nouvelles règles fiscales commencent à s’appliquer.',
      'Année fiscale 2033 : dernière année de la compensation de 40 % de l’impôt des anciens frontaliers que la Suisse verse à l’Italie. C’est un paiement entre autorités.',
    ],
    limitsHeading: 'Ce que ce tableau ne dit pas',
    limits: 'L’écart entre A0 et R0 n’est pas l’écart de salaire net. Le solde italien et le crédit d’impôt d’un nouveau frontalier dépendent du taux de change, des cotisations et du foyer et se calculent à part.',
    basisHeading: 'Source et hypothèses',
    basis: 'Les taux viennent des barèmes A et R 2027 du canton du Tessin. Les montants mensuels appliquent le taux à CHF 6 000 pendant douze mois. Un treizième salaire, des primes, des enfants ou un conjoint modifient le revenu déterminant ou le barème.',
    scenarios: 'Simulations d’exemple 2026',
    faqs: [
      { q: 'Qui est considéré comme « ancien » frontalier ?', a: 'La personne employée comme frontalier fiscal au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, résidant dans la zone communale des 20 km avec un retour en principe quotidien. Aucune durée minimale d’emploi n’est exigée.' },
      { q: 'Puis-je choisir le régime applicable ?', a: 'En règle générale non : le statut dépend de l’activité exercée entre le 31 décembre 2018 et le 17 juillet 2023 et des conditions de résidence et de retour. Une exception : la personne qui n’est pas un ancien frontalier mais travaillait déjà pendant cette période et habite dans certaines communes peut opter en Italie pour un impôt substitutif égal à 25 % de l’impôt suisse (D.L. 113/2024, art. 6).' },
      { q: 'Quel est l’impôt à la source 2027 sur CHF 72 000 ?', a: 'Pour une personne célibataire sans enfant, avec 12 salaires mensuels identiques : 10,20 % au barème A0, soit CHF 612 par mois et CHF 7 344 par an ; 8,10 % au barème R0, soit CHF 486 par mois et CHF 5 832 par an.' },
      { q: 'L’imposition exclusive des anciens frontaliers prend-elle fin en 2033 ?', a: 'Non. L’année fiscale 2033 met fin à la compensation de 40 % que la Suisse verse à l’Italie. Elle ne met pas fin à l’imposition exclusive en Suisse.' },
    ],
  },
};

function statusGuideBody(locale: Locale): string {
  const c = STATUS_GUIDE_COPY[locale];
  const row = (profile: string, table: string, i: 0 | 1) =>
    `<tr><th scope="row">${profile}</th><td>${table}</td><td>${c.rates[i]}</td><td>${c.monthly[i]}</td><td>${c.yearly[i]}</td></tr>`;
  return `
        <p>${c.lead}</p>
        <h2>${c.tableHeading}</h2>
        <div class="guide-dossier-table-wrap" role="region" aria-label="${c.tableHeading}" tabindex="0"><table class="guide-dossier-scenarios"><caption>${c.caption}</caption><thead><tr>${c.columns.map((label) => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${row(c.oldProfile, 'A0', 0)}${row(c.newProfile, 'R0', 1)}</tbody></table></div>
        <ul><li><a href="${DFE_2027_A_URL}" rel="noopener">${c.sources[0]}</a></li><li><a href="${DFE_2027_R_URL}" rel="noopener">${c.sources[1]}</a></li></ul>
        <h2>${c.statusHeading}</h2>
        <p>${c.oldStatus}</p>
        <p>${c.newStatus}</p>
        <h2>${c.datesHeading}</h2>
        <ul>${c.dates.map((item) => `<li>${item}</li>`).join('')}</ul>
        <h2>${c.limitsHeading}</h2>
        <p>${c.limits}</p>`;
}

// ── Article definitions ─────────────────────────────────────────

function getNetForScenario(data: ScenarioDataMap, salary: number, type: 'NEW' | 'OLD', marital: 'SINGLE' | 'MARRIED', children: number): string {
  const s = data.scenarios.find(sc =>
    sc.salary === salary && sc.frontierType === type && sc.maritalStatus === marital && sc.children === children
  );
  if (!s) return '—';
  const r = data.results.get(s);
  if (!r) return '—';
  return fmtCHF(r.itResident.netIncomeAnnual);
}

interface ProgressionStep {
  salary: number;
  net: number;
  withholdingPct: number;
  /** Contributi, imposta svizzera e saldo IRPEF insieme, in percento del lordo. */
  totalPct: number;
}

interface ProgressionFigures {
  steps: ProgressionStep[];
  /** Passo fra due fasce in cui resta la quota minore del lordo aggiunto. */
  hardestStep: { from: number; to: number; extraGross: number; extraNet: number };
  regimeGaps: Array<{ salary: number; gap: number }>;
}

/** Cifre dell'articolo sulla progressione, tutte dal motore: single senza figli entro 20 km. */
export function progressionFigures(data: ScenarioDataMap): ProgressionFigures {
  const pick = (salary: number, type: 'NEW' | 'OLD') => {
    const scenario = data.scenarios.find((s) => s.salary === salary && s.frontierType === type
      && s.maritalStatus === 'SINGLE' && s.children === 0 && s.distanceZone === 'WITHIN_20KM');
    const result = scenario && data.results.get(scenario);
    if (!scenario || !result) throw new Error(`[salary-articles] scenario mancante: ${type} ${salary}`);
    return { scenario, result, net: result.itResident.netIncomeAnnual };
  };
  const steps = [50_000, 60_000, 70_000, 80_000, 90_000, 100_000, 120_000, 150_000].map((salary) => {
    const { scenario, result, net } = pick(salary, 'NEW');
    return {
      salary,
      net,
      withholdingPct: withholdingRates(scenario, result).actualPct,
      totalPct: (1 - net / salary) * 100,
    };
  });
  const jumps = steps.slice(1).map((step, i) => ({
    from: steps[i].salary,
    to: step.salary,
    extraGross: step.salary - steps[i].salary,
    extraNet: step.net - steps[i].net,
  }));
  return {
    steps,
    hardestStep: jumps.reduce((min, j) => (j.extraNet / j.extraGross < min.extraNet / min.extraGross ? j : min)),
    regimeGaps: [50_000, 100_000, 150_000].map((salary) => ({
      salary,
      gap: pick(salary, 'OLD').net - pick(salary, 'NEW').net,
    })),
  };
}

const RATE_LOCALE: Record<Locale, string> = { it: 'it-IT', en: 'en-GB', de: 'de-DE', fr: 'fr-FR' };
const fmtRate = (value: number, locale: Locale): string =>
  `${value.toLocaleString(RATE_LOCALE[locale], { minimumFractionDigits: 1, maximumFractionDigits: 1 })}${locale === 'en' ? '%' : ' %'}`;

interface ProgressionCopy {
  intro: string;
  listHeading: string;
  listIntro: string;
  gross: string;
  netYear: string;
  withheld: string;
  stepHeading: string;
  step: (s: ProgressionFigures['hardestStep'], locale: Locale) => string;
  gapHeading: string;
  gap: (gaps: ProgressionFigures['regimeGaps']) => string;
  faq: (p: ProgressionFigures, locale: Locale) => Array<{ q: string; a: string }>;
}

const edgeSteps = (p: ProgressionFigures) => ({ low: p.steps[0], high: p.steps[p.steps.length - 1] });

const PROGRESSION_COPY: Record<Locale, ProgressionCopy> = {
  it: {
    intro: 'La tassazione dei frontalieri in Ticino è progressiva: se il lordo aumenta, cresce anche la percentuale trattenuta alla fonte. Per i nuovi frontalieri si aggiunge il saldo IRPEF in Italia, che segue scaglioni propri.',
    listHeading: 'Netto e imposta alla fonte per fascia di reddito',
    listIntro: 'Caso calcolato: nuovo frontaliere single, senza figli, 35 anni, residente entro 20 km. Il netto tiene conto di contributi sociali, imposta alla fonte svizzera e saldo IRPEF.',
    gross: 'lordi',
    netYear: 'netti all’anno',
    withheld: 'imposta alla fonte',
    stepHeading: 'Dove la progressione pesa di più',
    step: (s) => `Fra le fasce della lista, il passaggio che rende meno è quello da CHF ${fmtCHF(s.from)} a CHF ${fmtCHF(s.to)}: su CHF ${fmtCHF(s.extraGross)} lordi in più ne restano CHF ${fmtCHF(s.extraNet)}, cioè ${italianPercent((s.extraNet / s.extraGross) * 100, 'il')}. Il netto però cresce a ogni passaggio.`,
    gapHeading: 'Vecchio e nuovo regime a confronto',
    gap: (gaps) => `Non c’è un reddito della lista in cui i due regimi si equivalgono. A parità di lordo il vecchio regime lascia ogni anno ${gaps.map((g) => `CHF ${fmtCHF(g.gap)} in più a CHF ${fmtCHF(g.salary)}`).join(', ')}. La franchigia italiana di EUR 10’000 riduce lo scarto, non lo annulla.`,
    faq: (p) => {
      const { low, high } = edgeSteps(p);
      return [
        { q: 'Qual è l’aliquota dell’imposta alla fonte per un frontaliere?', a: `Dipende dal reddito e dalla famiglia. Per un nuovo frontaliere single senza figli entro 20 km va ${italianPercent(low.withholdingPct, 'dal')} a CHF ${fmtCHF(low.salary)} lordi ${italianPercent(high.withholdingPct, 'al')} a CHF ${fmtCHF(high.salary)}. Con contributi sociali e saldo IRPEF le trattenute totali passano ${italianPercent(low.totalPct, 'dal')} ${italianPercent(high.totalPct, 'al')} del lordo.` },
        { q: 'Conviene guadagnare di più come frontaliere?', a: 'Sì: in tutte le fasce calcolate qui il netto cresce insieme al lordo. Cresce però meno del lordo, perché aumentano sia l’imposta alla fonte sia il saldo IRPEF.' },
      ];
    },
  },
  en: {
    intro: 'Taxation of cross-border workers in Ticino is progressive: as gross pay rises, so does the share withheld at source. New cross-border workers also pay the remaining Italian IRPEF, which has its own brackets.',
    listHeading: 'Net pay and withholding tax by income level',
    listIntro: 'Calculated case: new cross-border worker, single, no children, aged 35, living within 20 km. Net pay is after social contributions, Swiss withholding tax and the IRPEF balance.',
    gross: 'gross',
    netYear: 'net a year',
    withheld: 'withholding tax',
    stepHeading: 'Where progression bites most',
    step: (s, locale) => `Of the steps listed, the least rewarding is from CHF ${fmtCHF(s.from)} to CHF ${fmtCHF(s.to)}: out of CHF ${fmtCHF(s.extraGross)} of extra gross pay you keep CHF ${fmtCHF(s.extraNet)}, or ${fmtRate((s.extraNet / s.extraGross) * 100, locale)}. Net pay still rises at every step.`,
    gapHeading: 'Old and new regime compared',
    gap: (gaps) => `At none of these income levels do the two regimes break even. For the same gross pay, the old regime leaves ${gaps.map((g) => `CHF ${fmtCHF(g.gap)} more a year at CHF ${fmtCHF(g.salary)}`).join(', ')}. The Italian EUR 10,000 allowance narrows the gap but does not close it.`,
    faq: (p, locale) => {
      const { low, high } = edgeSteps(p);
      return [
        { q: 'What is the withholding tax rate for a cross-border worker?', a: `It depends on income and family situation. For a new cross-border worker who is single, without children and living within 20 km, it ranges from ${fmtRate(low.withholdingPct, locale)} at CHF ${fmtCHF(low.salary)} gross to ${fmtRate(high.withholdingPct, locale)} at CHF ${fmtCHF(high.salary)}. Including social contributions and the IRPEF balance, total deductions go from ${fmtRate(low.totalPct, locale)} to ${fmtRate(high.totalPct, locale)} of gross pay.` },
        { q: 'Is it worth earning more as a cross-border worker?', a: 'Yes: at every income level calculated here, net pay rises with gross pay. It rises more slowly, because both the withholding tax and the IRPEF balance increase.' },
      ];
    },
  },
  de: {
    intro: 'Die Besteuerung von Grenzgängern im Tessin ist progressiv: Mit dem Bruttolohn steigt auch der Prozentsatz der Quellensteuer. Neue Grenzgänger zahlen zusätzlich den Restbetrag der italienischen IRPEF, die eigene Stufen hat.',
    listHeading: 'Nettolohn und Quellensteuer nach Einkommen',
    listIntro: 'Berechneter Fall: neuer Grenzgänger, ledig, ohne Kinder, 35 Jahre alt, Wohnsitz innerhalb von 20 km. Vom Nettolohn sind Sozialabgaben, Schweizer Quellensteuer und IRPEF-Restbetrag bereits abgezogen.',
    gross: 'brutto',
    netYear: 'netto pro Jahr',
    withheld: 'Quellensteuer',
    stepHeading: 'Wo die Progression am stärksten wirkt',
    step: (s, locale) => `Von den aufgeführten Stufen lohnt sich der Schritt von CHF ${fmtCHF(s.from)} auf CHF ${fmtCHF(s.to)} am wenigsten: Von CHF ${fmtCHF(s.extraGross)} mehr Bruttolohn bleiben CHF ${fmtCHF(s.extraNet)}, also ${fmtRate((s.extraNet / s.extraGross) * 100, locale)}. Der Nettolohn steigt trotzdem bei jedem Schritt.`,
    gapHeading: 'Alte und neue Regelung im Vergleich',
    gap: (gaps) => `Bei keinem dieser Einkommen sind beide Regelungen gleichwertig. Bei gleichem Bruttolohn bleiben nach der alten Regelung pro Jahr ${gaps.map((g) => `CHF ${fmtCHF(g.gap)} mehr bei CHF ${fmtCHF(g.salary)}`).join(', ')}. Der italienische Freibetrag von EUR 10’000 verringert den Abstand, hebt ihn aber nicht auf.`,
    faq: (p, locale) => {
      const { low, high } = edgeSteps(p);
      return [
        { q: 'Wie hoch ist die Quellensteuer für Grenzgänger?', a: `Das hängt von Einkommen und Familiensituation ab. Für neue Grenzgänger, die ledig und kinderlos sind und innerhalb von 20 km wohnen, reicht sie von ${fmtRate(low.withholdingPct, locale)} bei CHF ${fmtCHF(low.salary)} brutto bis ${fmtRate(high.withholdingPct, locale)} bei CHF ${fmtCHF(high.salary)}. Mit Sozialabgaben und IRPEF-Restbetrag steigen die gesamten Abzüge von ${fmtRate(low.totalPct, locale)} auf ${fmtRate(high.totalPct, locale)} des Bruttolohns.` },
        { q: 'Lohnt es sich als Grenzgänger, mehr zu verdienen?', a: 'Ja: Bei allen hier berechneten Einkommen steigt der Nettolohn mit dem Bruttolohn. Er steigt aber langsamer, weil sowohl die Quellensteuer als auch der IRPEF-Restbetrag zunehmen.' },
      ];
    },
  },
  fr: {
    intro: 'L’imposition des frontaliers au Tessin est progressive : quand le salaire brut augmente, le pourcentage retenu à la source augmente aussi. Les nouveaux frontaliers paient en plus le solde de l’IRPEF en Italie, qui a ses propres tranches.',
    listHeading: 'Salaire net et impôt à la source par niveau de revenu',
    listIntro: 'Cas calculé : nouveau frontalier célibataire, sans enfant, 35 ans, domicilié à moins de 20 km. Le net tient compte des cotisations sociales, de l’impôt à la source suisse et du solde de l’IRPEF.',
    gross: 'bruts',
    netYear: 'nets par an',
    withheld: 'impôt à la source',
    stepHeading: 'Où la progression pèse le plus',
    step: (s, locale) => `Parmi les paliers de la liste, le moins avantageux est le passage de CHF ${fmtCHF(s.from)} à CHF ${fmtCHF(s.to)} : sur CHF ${fmtCHF(s.extraGross)} bruts de plus, il reste CHF ${fmtCHF(s.extraNet)}, soit ${fmtRate((s.extraNet / s.extraGross) * 100, locale)}. Le net augmente pourtant à chaque palier.`,
    gapHeading: 'Ancien et nouveau régime comparés',
    gap: (gaps) => `À aucun de ces revenus les deux régimes ne se valent. À salaire brut égal, l’ancien régime laisse chaque année ${gaps.map((g) => `CHF ${fmtCHF(g.gap)} de plus à CHF ${fmtCHF(g.salary)}`).join(', ')}. La franchise italienne de EUR 10’000 réduit l’écart sans le supprimer.`,
    faq: (p, locale) => {
      const { low, high } = edgeSteps(p);
      return [
        { q: 'Quel est le taux de l’impôt à la source pour un frontalier ?', a: `Il dépend du revenu et de la famille. Pour un nouveau frontalier célibataire, sans enfant et domicilié à moins de 20 km, il va de ${fmtRate(low.withholdingPct, locale)} à CHF ${fmtCHF(low.salary)} bruts jusqu’à ${fmtRate(high.withholdingPct, locale)} à CHF ${fmtCHF(high.salary)}. Avec les cotisations sociales et le solde de l’IRPEF, les retenues totales passent de ${fmtRate(low.totalPct, locale)} à ${fmtRate(high.totalPct, locale)} du brut.` },
        { q: 'Est-il intéressant de gagner plus comme frontalier ?', a: 'Oui : à tous les niveaux calculés ici, le net augmente avec le brut. Il augmente toutefois moins vite, car l’impôt à la source et le solde de l’IRPEF progressent tous les deux.' },
      ];
    },
  },
};

const WITHHOLDING_REGIMES: Record<Locale, string> = {
  it: 'Il Cantone assegna A/B/C/H al gruppo ordinario e R/S/T/U ai nuovi frontalieri fiscali secondo l’accordo Svizzera–Italia. All’interno di ciascun gruppo, il codice dipende dalla situazione familiare.',
  en: 'Canton Ticino uses A/B/C/H for the ordinary group and R/S/T/U for new cross-border workers under the Switzerland–Italy tax agreement. The applicable code within each group depends on household circumstances.',
  de: 'Der Kanton Tessin verwendet A/B/C/H für den ordentlichen Tarif und R/S/T/U für neue Grenzgänger nach dem Steuerabkommen Schweiz–Italien. Der Code innerhalb der jeweiligen Gruppe richtet sich nach den Familienverhältnissen.',
  fr: 'Le canton du Tessin utilise A/B/C/H pour le régime ordinaire et R/S/T/U pour les nouveaux frontaliers fiscaux selon l’accord Suisse–Italie. Le code au sein de chaque groupe dépend de la situation familiale.',
};

export const EVERGREEN_ARTICLES: EvergreenArticle[] = [
  // ── Article 1: Complete guide ──────────────────────────────────
  {
    id: 'guida-calcolo-stipendio-2026',
    slugs: {
      it: 'guida-completa-calcolo-stipendio-frontaliere-2026',
      en: 'complete-guide-crossborder-salary-calculation-2026',
      de: 'kompletter-leitfaden-gehaltsberechnung-grenzgaenger-2026',
      fr: 'guide-complet-calcul-salaire-frontalier-2026',
    },
    titles: {
      it: 'Stipendio netto frontaliere 2026: guida completa al calcolo',
      en: 'Cross-border worker net salary 2026: complete calculation guide',
      de: 'Nettogehalt Grenzgänger 2026: Kompletter Berechnungsleitfaden',
      fr: 'Salaire net frontalier 2026: guide complet du calcul',
    },
    descriptions: {
      it: 'Calcolo dello stipendio netto frontaliere in Ticino 2026: tabelle fiscali, contributi AVS/LPP, IRPEF e confronto tra vecchio e nuovo regime.',
      en: 'How to calculate a cross-border worker\'s net salary in Ticino in 2026. Tax tables, social contributions, IRPEF and comparison between old and new regimes.',
      de: 'So berechnen Sie das Nettogehalt eines Grenzgängers im Tessin 2026. Steuertabellen, Sozialabgaben, IRPEF und Vergleich zwischen altem und neuem Regime.',
      fr: 'Comment calculer le salaire net d\'un frontalier au Tessin en 2026. Barèmes fiscaux, cotisations sociales, IRPEF et comparaison entre ancien et nouveau régime.',
    },
    body: (locale, data) => {
      const net60 = getNetForScenario(data, 60_000, 'NEW', 'SINGLE', 0);
      const net80 = getNetForScenario(data, 80_000, 'NEW', 'SINGLE', 0);
      const net100 = getNetForScenario(data, 100_000, 'NEW', 'SINGLE', 0);
      if (locale === 'it') return `
        <p>Lo stipendio netto di un frontaliere in Ticino dipende da cinque variabili principali: il reddito lordo annuo, lo status di vecchio o nuovo frontaliere, lo stato civile, il numero di figli a carico e la distanza del domicilio dal confine svizzero. In questa guida analizziamo ogni fattore e forniamo esempi concreti con dati calcolati per il 2026.</p>
        <h2>Come funziona la tassazione dei frontalieri</h2>
        <p>${WITHHOLDING_REGIMES[locale]}</p>
        <p>Per il 2026, un frontaliere single con CHF 60'000 lordi percepisce circa CHF ${net60} netti. Con CHF 80'000 il netto sale a circa CHF ${net80}, mentre con CHF 100'000 raggiunge circa CHF ${net100}.</p>
        <h2>Contributi sociali obbligatori</h2>
        <p>Prima dell'imposta alla fonte, il datore di lavoro trattiene i contributi sociali obbligatori: AVS/AI/IPG (5,3%), assicurazione disoccupazione AD (1,1%), infortuni LAINF (0,7%), indennità giornaliera malattia IJM (0,8%) e previdenza professionale LPP (dal 3,5% al 9% in base all'età). L'imposta alla fonte si calcola comunque sul lordo, non sul lordo meno i contributi.</p>
        <h2>Il regime dei nuovi frontalieri (post-2024)</h2>
        <p>Dal 2024 i nuovi frontalieri sono soggetti a tassazione concorrente: pagano l'imposta alla fonte in Svizzera (ridotta all'80%) più l'IRPEF in Italia sul reddito eccedente la franchigia di EUR 10'000. Questo regime si applica automaticamente a chi ha iniziato a lavorare come frontaliere dopo il 17 luglio 2023.</p>
        <h2>Tabelle di esempio per fasce di reddito</h2>
        <p>Ecco una panoramica del netto annuo per le fasce di reddito più comuni tra i frontalieri ticinesi:</p>`;
      return `
        <p>A cross-border worker's net salary in Ticino depends on five main variables: gross annual income, old or new frontier status, marital status, number of dependent children, and distance from the Swiss border. This guide analyzes each factor with calculated examples for 2026.</p>
        <h2>How cross-border taxation works</h2>
        <p>${WITHHOLDING_REGIMES.en}</p>
        <p>For 2026, a single cross-border worker earning CHF 60,000 gross receives approximately CHF ${net60} net. At CHF 80,000 the net rises to approximately CHF ${net80}, while at CHF 100,000 it reaches approximately CHF ${net100}.</p>`;
    },
    faqItems: (locale, data) => {
      const net80 = getNetForScenario(data, 80_000, 'NEW', 'SINGLE', 0);
      if (locale === 'it') return [
        { q: 'Quanto guadagna netto un frontaliere con CHF 80\'000 lordi?', a: `Un frontaliere single con CHF 80'000 lordi annui percepisce circa CHF ${net80} netti all'anno nel 2026.` },
        { q: 'Quale tabella fiscale si applica ai frontalieri in Ticino?', a: WITHHOLDING_REGIMES[locale] },
      ];
      return [
        { q: 'How much does a cross-border worker earn net with CHF 80,000 gross?', a: `A single cross-border worker with CHF 80,000 gross annual income earns approximately CHF ${net80} net per year in 2026.` },
        { q: 'Which tax table applies to cross-border workers in Ticino?', a: WITHHOLDING_REGIMES.en },
      ];
    },
    relatedScenarioFilter: (s) => s.maritalStatus === 'SINGLE' && s.children === 0 && s.frontierType === 'NEW' && s.distanceZone === 'WITHIN_20KM',
  },

  // ── Article 2: Old vs New frontier comparison ──────────────────
  {
    id: STATUS_GUIDE_ID,
    slugs: {
      it: 'nuovo-vs-vecchio-frontaliere-differenze-fiscali',
      en: 'new-vs-old-crossborder-worker-tax-differences',
      de: 'neuer-vs-alter-grenzgaenger-steuerliche-unterschiede',
      fr: 'nouveau-vs-ancien-frontalier-differences-fiscales',
    },
    titles: {
      it: 'Nuovo vs vecchio frontaliere: ritenuta 2027 a confronto',
      en: 'New vs old cross-border worker: 2027 withholding compared',
      de: 'Neue und alte Grenzgänger: Quellensteuer 2027 im Vergleich',
      fr: 'Nouveau ou ancien frontalier : impôt à la source 2027',
    },
    descriptions: {
      it: 'Ticino 2027, reddito di CHF 72.000: ritenuta A0 10,20% (CHF 612 al mese) e R0 8,10% (CHF 486). Statuti, accordo e ristorno fino al 2033.',
      en: 'Ticino 2027, CHF 72,000 a year: A0 withholding 10.20% (CHF 612 a month) and R0 8.10% (CHF 486). Statuses, agreement dates and the 2033 payments.',
      de: 'Tessin 2027, CHF 72.000 Jahreslohn: A0 10,20 % (CHF 612 im Monat), R0 8,10 % (CHF 486). Status, Abkommen und Ausgleichszahlung bis 2033.',
      fr: 'Tessin 2027, CHF 72 000 par an : A0 10,20 % (CHF 612 par mois), R0 8,10 % (CHF 486). Statuts, accord et compensation jusqu’en 2033.',
    },
    body: (locale) => statusGuideBody(locale),
    faqItems: (locale) => STATUS_GUIDE_COPY[locale].faqs,
    relatedScenarioFilter: (s) => s.salary === 80_000 && s.children === 0 && s.maritalStatus === 'SINGLE',
  },

  // ── Article 3: Tax tables explained ──────────────────────────
  {
    id: 'tabelle-imposta-fonte-ticino',
    slugs: WITHHOLDING_CODE_GUIDE_SLUGS,
    titles: {
      it: 'Quale codice per l’imposta alla fonte in Ticino nel 2027?',
      en: 'Which Ticino withholding tax code applies in 2027?',
      de: 'Welcher Quellensteuertarif gilt im Tessin 2027?',
      fr: 'Quel code d’impôt à la source au Tessin en 2027 ?',
    },
    descriptions: {
      it: 'Leggi il codice del cedolino in Ticino nel 2027: A/B/C/H, R/S/T/U e W/X/Y/Z. Verifica il regime e consulta anche l’archivio 2026.',
      en: 'Read your Ticino payslip code for 2027: A/B/C/H, R/S/T/U and W/X/Y/Z. Check which group applies and find the 2026 archive.',
      de: 'Lesen Sie Ihren Tessiner Tarifcode 2027: A/B/C/H, R/S/T/U und W/X/Y/Z. Prüfen Sie Ihre Tarifgruppe und finden Sie das Archiv 2026.',
      fr: 'Lisez votre code d’impôt à la source au Tessin en 2027 : A/B/C/H, R/S/T/U et W/X/Y/Z. Vérifiez votre groupe et retrouvez les barèmes 2026.',
    },
    body: (locale) => {
      const copy = {
        it: {
          intro: `Dal 1° gennaio 2027 verifica prima il gruppo fiscale e poi la lettera sulla busta paga. Il Cantone usa W/X/Y/Z per i residenti all’estero fuori dai regimi dei vecchi e dei nuovi frontalieri fiscali. In Italia, ad esempio, il gruppo include chi abita fuori dall’elenco 1 dei comuni, oppure vi abita e rientra settimanalmente. Le tabelle W, X, Y e Z valgono di regola anche per chi sceglie in Italia l’imposta sostitutiva del 25%, secondo la <a href="${OMNIBUS_DIRECTIVE_URL}">direttiva del Cantone sul decreto Omnibus</a> (versione 1.2, dicembre 2026).`,
          source: 'Indice ufficiale delle tabelle del Cantone Ticino',
        },
        en: {
          intro: `From 1 January 2027, check your tax group first and then the letter on your payslip. Ticino uses W/X/Y/Z for residents abroad outside the old and new cross-border tax regimes. In Italy, examples include people who live outside the List 1 municipalities or live in one of them and return home weekly. As a rule, tables W, X, Y and Z also apply to people who choose the 25% substitute tax in Italy, under the <a href="${OMNIBUS_DIRECTIVE_URL}">cantonal directive on the Omnibus decree</a> (version 1.2, December 2026; in Italian).`,
          source: 'Canton Ticino’s official index of withholding tax tables',
        },
        de: {
          intro: `Prüfen Sie ab 1. Januar 2027 zuerst Ihre Tarifgruppe und dann den Buchstaben auf der Lohnabrechnung. Der Kanton Tessin verwendet W/X/Y/Z für im Ausland Ansässige ausserhalb der alten und neuen Grenzgänger-Steuerregelung. Dazu zählen in Italien etwa Personen ausserhalb der Gemeinden der Liste 1 und Personen in diesen Gemeinden, die wöchentlich heimkehren. Die Tarife W, X, Y und Z gelten in der Regel auch für alle, die in Italien die Ersatzsteuer von 25 % wählen, gemäss der <a href="${OMNIBUS_DIRECTIVE_URL}">kantonalen Weisung zum Omnibus-Dekret</a> (Version 1.2, Dezember 2026; italienisch).`,
          source: 'Amtliches Verzeichnis der Quellensteuertabellen des Kantons Tessin',
        },
        fr: {
          intro: `Dès le 1er janvier 2027, vérifiez d’abord votre groupe fiscal, puis la lettre sur votre fiche de salaire. Le Tessin applique W/X/Y/Z aux résidents à l’étranger hors des régimes des anciens et nouveaux frontaliers fiscaux. En Italie, ce groupe comprend notamment les personnes hors des communes de la liste 1 et celles qui y résident mais rentrent chaque semaine. Les barèmes W, X, Y et Z valent en règle générale aussi pour qui choisit en Italie l’impôt substitutif de 25 %, selon la <a href="${OMNIBUS_DIRECTIVE_URL}">directive cantonale sur le décret Omnibus</a> (version 1.2, décembre 2026 ; en italien).`,
          source: 'Index officiel des barèmes du canton du Tessin',
        },
      }[locale];
      const groups = getOfficialWithholdingTaxTableGroups(2027).map(group => {
        const profiles = group.tables.map(table =>
          `<li><strong>${table.code}</strong> — ${table.detail[locale]}</li>`,
        ).join('');
        return `<h2>${group.label[locale]}</h2><ul>${profiles}</ul>`;
      }).join('');
      const exampleCopy = {
        it: { caption: 'Ritenuta 2027, persona sola senza figli', gross: 'Lordo mensile in CHF' },
        en: { caption: '2027 withholding tax for a single worker without children', gross: 'Monthly gross pay in CHF' },
        de: { caption: 'Quellensteuer 2027 für Ledige ohne Kinder', gross: 'Monatsbrutto in CHF' },
        fr: { caption: 'Retenue 2027 pour une personne seule sans enfant', gross: 'Brut mensuel en CHF' },
      }[locale];
      const monthlyFormat = new Intl.NumberFormat(locale, { useGrouping: true });
      const exampleRows = [4000, 6000, 8000, 10000].map(monthly =>
        `<tr><th scope="row">${monthlyFormat.format(monthly)}</th><td>${formatWithholdingExampleRate(locale, 'A0', monthly, 2027)}</td><td>${formatWithholdingExampleRate(locale, 'R0', monthly, 2027)}</td></tr>`,
      ).join('');
      const examples = `<div class="overflow-x-auto"><table><caption>${exampleCopy.caption}</caption><thead><tr><th scope="col">${exampleCopy.gross}</th><th scope="col">A0</th><th scope="col">R0</th></tr></thead><tbody>${exampleRows}</tbody></table></div>`;
      const { diagramLabel, yearLink } = WITHHOLDING_2027_COPY[locale];
      return `<p>${copy.intro}</p>${groups}
        ${examples}
        <p><a href="${withholdingRatesPath(2027, locale)}">${yearLink[2027]}</a> · <a href="${withholdingRatesPath(2026, locale)}">${yearLink[2026]}</a></p>
        <p><a href="${WITHHOLDING_2027_DIAGRAM_URL}">${diagramLabel}</a> · <a href="${OFFICIAL_WITHHOLDING_TAX_OVERVIEW_URL}">${copy.source}</a></p>`;
    },
    faqItems: (locale) => [{
      it: {
        q: 'Come verifico il codice se il mio coniuge inizia a lavorare?',
        a: 'Comunica il cambiamento al datore di lavoro e verifica il codice sul cedolino. Per i coniugati con entrambi i coniugi attivi il Cantone indica C nel gruppo ordinario, T per i nuovi frontalieri fiscali e Y dal 2027 per i residenti all’estero cui si applica W/X/Y/Z.',
      },
      en: {
        q: 'How do I check my code when my spouse starts work?',
        a: 'Tell your employer about the change and check the code on your payslip. Canton Ticino lists C for married dual earners in the ordinary group, T for new tax cross-border workers and, from 2027, Y for residents abroad in the W/X/Y/Z group.',
      },
      de: {
        q: 'Wie prüfe ich den Tarifcode, wenn mein Ehepartner eine Arbeit aufnimmt?',
        a: 'Melden Sie die Änderung Ihrem Arbeitgeber und prüfen Sie den Code auf der Lohnabrechnung. Für Ehepaare mit zwei Erwerbseinkommen nennt der Kanton im ordentlichen Tarif C, für neue steuerliche Grenzgänger T und ab 2027 für im Ausland Ansässige in der Gruppe W/X/Y/Z den Tarif Y.',
      },
      fr: {
        q: 'Comment vérifier mon code si mon conjoint commence à travailler ?',
        a: 'Informez votre employeur du changement et vérifiez le code sur votre fiche de paie. Le canton indique C pour les couples mariés à deux revenus au barème ordinaire, T pour les nouveaux frontaliers fiscaux et, dès 2027, Y pour les résidents à l’étranger du groupe W/X/Y/Z.',
      },
    }[locale]],
    relatedScenarioFilter: (s) => s.salary === 80_000 && s.frontierType === 'NEW',
  },

  // ── Article 4: Children impact ──────────────────────────────
  {
    id: 'impatto-figli-stipendio-frontaliere',
    slugs: {
      it: 'quanto-incidono-figli-stipendio-netto-frontaliere',
      en: 'how-children-affect-crossborder-worker-net-salary',
      de: 'wie-kinder-nettogehalt-grenzgaenger-beeinflussen',
      fr: 'impact-enfants-salaire-net-frontalier',
    },
    titles: {
      it: 'Quanto incidono i figli sullo stipendio netto di un frontaliere?',
      en: 'How do children affect a cross-border worker\'s net salary?',
      de: 'Wie beeinflussen Kinder das Nettogehalt eines Grenzgängers?',
      fr: 'Quel est l\'impact des enfants sur le salaire net d\'un frontalier?',
    },
    descriptions: {
      it: 'Come incidono i figli sullo stipendio netto: assegni familiari, deduzioni e tabelle. Confronto tra 0, 1, 2 e 3 figli con simulazioni.',
      en: 'Analysis of children\'s impact on net salary: family allowances, tax deductions and different tables. Comparison of 0, 1, 2 and 3 children with real simulations.',
      de: 'Analyse der Auswirkung von Kindern auf das Nettogehalt: Kinderzulagen, Steuerabzüge und verschiedene Tabellen. Vergleich von 0, 1, 2 und 3 Kindern.',
      fr: 'Analyse de l\'impact des enfants sur le salaire net: allocations familiales, déductions fiscales et barèmes différents. Comparaison avec 0, 1, 2 et 3 enfants.',
    },
    body: (locale, data) => {
      const net0 = getNetForScenario(data, 80_000, 'NEW', 'MARRIED', 0);
      const net1 = getNetForScenario(data, 80_000, 'NEW', 'MARRIED', 1);
      const net2 = getNetForScenario(data, 80_000, 'NEW', 'MARRIED', 2);
      const net3 = getNetForScenario(data, 80_000, 'NEW', 'MARRIED', 3);
      if (locale === 'it') return `
        <p>Per un frontaliere sposato, il numero di figli a carico influisce sullo stipendio netto in tre modi: cambia la tabella dell'imposta alla fonte (il numero di figli è già nel codice della tabella ufficiale, per esempio S2 o T2 per i nuovi frontalieri), determina il diritto agli assegni familiari svizzeri (CHF ${CHILD_ALLOWANCE_MONTHLY}/mese per figlio) e in Italia dà la detrazione per figli solo da 21 a 29 anni.</p>
        <h2>Assegni familiari in Ticino</h2>
        <p>In Canton Ticino, ogni figlio a carico dà diritto a un assegno familiare di CHF ${CHILD_ALLOWANCE_MONTHLY} al mese (CHF ${fmtCHF(SWISS_CHILD_ALLOWANCE_ANNUAL)} all'anno; 268 al mese in formazione). L'assegno è soggetto all'imposta alla fonte svizzera ed entra nella base della tariffa, ma non è reddito IRPEF in Italia. Per 2 figli l'assegno annuo è di CHF ${fmtCHF(2 * SWISS_CHILD_ALLOWANCE_ANNUAL)}, per 3 figli CHF ${fmtCHF(3 * SWISS_CHILD_ALLOWANCE_ANNUAL)}.</p>
        <h2>Confronto netto con CHF 80'000 lordi (sposato)</h2>
        <p>Ecco come cambia il netto annuo, con la tariffa 2026, per un nuovo frontaliere sposato con CHF 80'000 lordi in base al numero di figli:</p>
        <ul>
          <li><strong>0 figli:</strong> CHF ${net0} netti/anno</li>
          <li><strong>1 figlio:</strong> CHF ${net1} netti/anno</li>
          <li><strong>2 figli:</strong> CHF ${net2} netti/anno</li>
          <li><strong>3 figli:</strong> CHF ${net3} netti/anno</li>
        </ul>
        <h2>Che cosa cambia dal 2027</h2>
        <p>Dal 1° gennaio 2027 in Ticino i nuovi frontalieri perdono la deduzione cantonale e comunale per i figli. La perdono anche chi vive all'estero fuori dall'accordo e chi sceglie in Italia il 25%. I vecchi frontalieri la mantengono, con aliquote quasi uguali, e la deduzione federale resta per tutti. Con 65'000 franchi lordi, assegni familiari compresi (59'840 di stipendio, da inserire nel simulatore, più 5'160 di assegni), un coniuge senza reddito e due figli, un nuovo frontaliere passa dallo 0,8% al 3,3%: da 520 a 2'145 franchi l'anno. Di solito una parte dell'aumento si recupera con il credito nella dichiarazione italiana, ma lo stipendio mensile è più basso già da gennaio.</p>
        <h2>L'effetto combinato su tutti i redditi</h2>
        <p>L'impatto dei figli è relativamente costante in valore assoluto (gli assegni sono fissi), ma diventa percentualmente più significativo per redditi bassi. Per un frontaliere con CHF 40'000 lordi, 2 figli rappresentano un incremento netto molto più rilevante in percentuale rispetto a chi guadagna CHF 150'000.</p>`;
      return `
        <p>For a married cross-border worker, the number of dependent children affects net salary in three ways: it changes the withholding tariff (the number of children is already part of the official tariff code, for example S2 or T2 for new cross-border workers), determines eligibility for Swiss family allowances (CHF ${CHILD_ALLOWANCE_MONTHLY}/month per child), and in Italy the child deduction applies only from age 21 to 29.</p>
        <h2>Family allowances in Ticino</h2>
        <p>In Canton Ticino, each dependent child entitles the worker to a family allowance of CHF ${CHILD_ALLOWANCE_MONTHLY} per month (CHF ${fmtCHF(SWISS_CHILD_ALLOWANCE_ANNUAL)} per year; CHF 268 per month in training). The allowance is subject to Swiss withholding tax and enters the tariff base, but it is not Italian IRPEF income.</p>
        <h2>Net comparison with CHF 80,000 gross (married, 2026 tariff)</h2>
        <ul>
          <li><strong>0 children:</strong> CHF ${net0} net/year</li>
          <li><strong>1 child:</strong> CHF ${net1} net/year</li>
          <li><strong>2 children:</strong> CHF ${net2} net/year</li>
          <li><strong>3 children:</strong> CHF ${net3} net/year</li>
        </ul>
        <h2>What changes in 2027</h2>
        <p>From 1 January 2027, new cross-border workers in Ticino lose the cantonal and municipal child deduction. So do people living abroad outside the agreement and those who choose the 25% option in Italy. Old cross-border workers keep it, at almost the same rates, and the federal deduction stays for everyone. On CHF 65,000 gross including family allowances (CHF 59,840 of salary, the figure to enter in the simulator, plus 5,160 of allowances), with a spouse with no income and two children, a new cross-border worker goes from 0.8% to 3.3%: from CHF 520 to CHF 2,145 a year. Part of the increase usually comes back as a credit in the Italian tax return, but monthly take-home pay is lower from January.</p>`;
    },
    faqItems: (locale, _data) => {
      if (locale === 'it') return [
        { q: 'Quanto valgono gli assegni familiari in Ticino?', a: `In Canton Ticino gli assegni familiari sono di CHF ${CHILD_ALLOWANCE_MONTHLY} al mese per figlio (CHF ${fmtCHF(SWISS_CHILD_ALLOWANCE_ANNUAL)} all'anno). Sono soggetti all'imposta alla fonte svizzera e non sono reddito IRPEF.` },
        { q: 'I figli influiscono sulla tabella fiscale?', a: 'Sì, ma attraverso la tariffa: il numero di figli è già nel codice della tariffa ufficiale (per esempio S2 o T2 per i nuovi frontalieri, B2 o C2 per i vecchi; dal 2027 X2 o Y2 fuori dall\'accordo), non c\'è una riduzione fissa per figlio da sottrarre.' },
      ];
      return [
        { q: 'How much are family allowances in Ticino?', a: `In Canton Ticino, family allowances are CHF ${CHILD_ALLOWANCE_MONTHLY} per month per child (CHF ${fmtCHF(SWISS_CHILD_ALLOWANCE_ANNUAL)} per year). They are subject to Swiss withholding tax and are not Italian IRPEF income.` },
        { q: 'Do children affect the tax table?', a: 'Yes, but through the tariff: the number of children is already part of the official tariff code (for example S2 or T2 for new cross-border workers, B2 or C2 for old ones; from 2027 X2 or Y2 outside the agreement); there is no fixed reduction per child to subtract.' },
      ];
    },
    relatedScenarioFilter: (s) => s.salary === 80_000 && s.maritalStatus === 'MARRIED' && s.frontierType === 'NEW',
  },

  // ── Article 5: Distance zones ──────────────────────────────
  {
    id: 'distanza-confine-20km-frontaliere',
    slugs: {
      it: 'frontaliere-entro-o-oltre-20km-cosa-cambia',
      en: 'crossborder-within-or-over-20km-what-changes',
      de: 'grenzgaenger-innerhalb-oder-ueber-20km-was-aendert-sich',
      fr: 'frontalier-moins-ou-plus-20km-ce-qui-change',
    },
    titles: {
      it: 'Frontaliere entro o oltre 20 km: cosa cambia davvero',
      en: 'Cross-border within or over 20 km: what really changes',
      de: 'Grenzgänger innerhalb oder über 20 km: Was sich wirklich ändert',
      fr: 'Frontalier à moins ou plus de 20 km: ce qui change vraiment',
    },
    descriptions: {
      it: 'La distanza dal confine (entro o oltre 20 km) decide se chi inizia ora in Svizzera rientra nell’Accordo frontalieri. Come e quando conta.',
      en: 'Living within or over 20 km of the Swiss border decides whether a new worker falls under the cross-border Agreement. How and when it matters.',
      de: 'Ob der Wohnort bis oder über 20 km von der Schweizer Grenze liegt, entscheidet, ob für Neuangestellte das Grenzgängerabkommen gilt.',
      fr: 'Habiter à moins ou à plus de 20 km de la frontière suisse décide si l’accord sur les frontaliers s’applique aux nouveaux arrivants.',
    },
    body: (locale, data) => {
      const within80 = getNetForScenario(data, 80_000, 'NEW', 'SINGLE', 0);
      const findOver = data.scenarios.find(sc => sc.salary === 80_000 && sc.frontierType === 'NEW' && sc.maritalStatus === 'SINGLE' && sc.children === 0 && sc.distanceZone === 'OVER_20KM');
      const over80 = findOver ? fmtCHF(data.results.get(findOver)?.itResident.netIncomeAnnual ?? 0) : '—';
      if (locale === 'it') return `
        <p>Con l'accordo fiscale Italia-Svizzera del 2020, applicato dal 2024, la distanza del domicilio dal confine svizzero è diventata un fattore determinante per chi non è vecchio frontaliere. La soglia dei 20 km traccia una linea netta tra due trattamenti fiscali diversi.</p>
        <h2>Frontalieri entro 20 km dal confine</h2>
        <p>I nuovi frontalieri che risiedono entro 20 km dal confine svizzero beneficiano del regime standard: imposta alla fonte ridotta all'80% in Svizzera e tassazione concorrente IRPEF in Italia con franchigia di EUR 10'000 e credito d'imposta proporzionale. Con CHF 80'000 lordi, il netto annuo è circa CHF ${within80}.</p>
        <h2>Frontalieri oltre 20 km dal confine</h2>
        <p>Chi risiede oltre 20 km dal confine non è tecnicamente un "frontaliere" ai fini fiscali dell'accordo bilaterale. Questo comporta una tassazione diversa: l'imposta alla fonte viene comunque trattenuta, ma l’Italia tassa il reddito con credito per le imposte svizzere. La franchigia italiana di EUR 10.000 non è subordinata alla fascia dei 20 km: richiede lavoro dipendente all’estero in zona di frontiera o in Paesi limitrofi, continuativo e oggetto esclusivo del rapporto, svolto da residenti in Italia. <a href="https://documenti.camera.it/leg19/dossier/testi/FI0093.htm">Fonte: Camera, articolo 4 della legge 83/2023</a>. Con CHF 80'000 lordi e residenza oltre 20 km, il netto simulato è circa CHF ${over80}.</p>
        <h2>Come si misura la distanza</h2>
        <p>Non serve misurare la distanza: fa fede l'elenco ufficiale dei Comuni allegato all'accordo amichevole del 22 dicembre 2023. Basta che il territorio comunale ricada anche solo parzialmente nella zona di 20 km. Non conta la distanza dal luogo di lavoro né il percorso stradale.</p>`;
      return `
        <p>Under the 2020 Italy-Switzerland tax agreement, applied since 2024, the distance from the Swiss border has become a determining factor for anyone who is not an old cross-border worker. The 20 km threshold draws a clear line between two different tax treatments.</p>
        <h2>Cross-border workers within 20 km</h2>
        <p>New cross-border workers residing within 20 km of the Swiss border benefit from the standard regime: 80% withholding tax in Switzerland and concurrent IRPEF taxation in Italy with EUR 10,000 allowance. With CHF 80,000 gross, annual net is approximately CHF ${within80}.</p>
        <h2>Cross-border workers over 20 km</h2>
        <p>Those residing over 20 km from the border are not technically "cross-border workers" for tax purposes. Italy taxes the income with credit for Swiss taxes. The Italian EUR 10,000 allowance is not conditional on the 20 km zone: it requires an Italian resident’s employment abroad in a border area or neighbouring country, performed continuously and as the exclusive object of the employment relationship. <a href="https://documenti.camera.it/leg19/dossier/testi/FI0093.htm">Source: Chamber of Deputies, Article 4 of Law 83/2023</a>. With CHF 80,000 gross and residence over 20 km, simulated net is approximately CHF ${over80}.</p>`;
    },
    faqItems: (locale, _data) => {
      if (locale === 'it') return [
        { q: 'Come si misura la distanza dei 20 km?', a: 'Non serve misurare la distanza: fa fede l\'elenco ufficiale dei Comuni allegato all\'accordo amichevole del 22 dicembre 2023. Basta che il territorio comunale ricada anche solo parzialmente nella zona di 20 km.' },
        { q: 'La regola dei 20 km si applica ai vecchi frontalieri?', a: 'È vecchio frontaliere chi ha lavorato come dipendente in Ticino, nei Grigioni o in Vallese, anche per poco, tra il 31 dicembre 2018 e il 17 luglio 2023, abitando in un comune italiano che il Cantone di lavoro riconosceva allora come di confine e rientrando di regola ogni giorno. Anche oggi deve abitare in un comune dell’elenco e rientrare di regola ogni giorno; sono ammessi fino a 45 giorni l’anno senza rientro per motivi di lavoro. Il reddito di lavoro svizzero resta tassato esclusivamente in Svizzera. Il 2033 riguarda la fine della compensazione del 40% versata dalla Svizzera all’Italia, non la fine della tassazione esclusiva.' },
      ];
      return [
        { q: 'How is the 20 km distance measured?', a: 'You do not need to measure it: the official list of municipalities annexed to the mutual agreement of 22 December 2023 is what counts. It is enough that the municipal territory falls at least partly within the 20 km zone.' },
        { q: 'Does the 20 km rule apply to old cross-border workers?', a: 'You count as an “old” cross-border worker if you were employed in Ticino, Graubünden or Valais, even briefly, between 31 December 2018 and 17 July 2023 while living in an Italian municipality that the canton where you worked recognised as a border municipality at the time and, as a rule, returning home every day. You must still live in a listed municipality and, as a rule, return home daily; up to 45 days a year without returning are allowed for work reasons. Swiss employment income remains taxable exclusively in Switzerland. The 2033 deadline ends the 40% compensation paid by Switzerland to Italy, not exclusive Swiss taxation.' },
      ];
    },
    relatedScenarioFilter: (s) => s.salary === 80_000 && s.frontierType === 'NEW' && s.maritalStatus === 'SINGLE' && s.children === 0,
  },

  // ── Article 6: Salary progression ──────────────────────────
  {
    id: 'progressione-stipendio-frontaliere',
    slugs: {
      it: 'da-50000-a-150000-chf-come-cambia-netto-frontaliere',
      en: 'from-50000-to-150000-chf-how-net-changes-crossborder',
      de: 'von-50000-bis-150000-chf-wie-sich-netto-aendert-grenzgaenger',
      fr: 'de-50000-a-150000-chf-comment-le-net-change-frontalier',
    },
    titles: {
      it: 'Da 50.000 a 150.000 CHF: come cambia il netto di un frontaliere',
      en: 'From 50,000 to 150,000 CHF: how a cross-border worker\'s net changes',
      de: 'Von 50.000 bis 150.000 CHF: So ändert sich das Nettogehalt',
      fr: 'De 50.000 à 150.000 CHF: comment le net d\'un frontalier change',
    },
    descriptions: {
      it: 'Progressione fiscale dei frontalieri da CHF 50\'000 a 150\'000 lordi: pressione fiscale e stipendio netto per fascia.',
      en: 'Tax progression analysis for cross-border workers from CHF 50,000 to CHF 150,000 gross. How tax pressure increases and what remains net.',
      de: 'Steuerprogression-Analyse für Grenzgänger von CHF 50.000 bis CHF 150.000 brutto.',
      fr: 'Analyse de la progression fiscale pour frontaliers de CHF 50.000 à CHF 150.000 bruts.',
    },
    body: (locale, data) => {
      const c = PROGRESSION_COPY[locale];
      const p = progressionFigures(data);
      const rows = p.steps.map((s) => `<li><strong>CHF ${fmtCHF(s.salary)} ${c.gross}:</strong> CHF ${fmtCHF(s.net)} ${c.netYear}, ${c.withheld} ${fmtRate(s.withholdingPct, locale)}</li>`).join('\n');
      return `
        <p>${c.intro}</p>
        <h2>${c.listHeading}</h2>
        <p>${c.listIntro}</p>
        <ul>${rows}</ul>
        <h2>${c.stepHeading}</h2>
        <p>${c.step(p.hardestStep, locale)}</p>
        <h2>${c.gapHeading}</h2>
        <p>${c.gap(p.regimeGaps)}</p>`;
    },
    faqItems: (locale, data) => PROGRESSION_COPY[locale].faq(progressionFigures(data), locale),
    relatedScenarioFilter: (s) => s.maritalStatus === 'SINGLE' && s.children === 0 && s.frontierType === 'NEW' && s.distanceZone === 'WITHIN_20KM',
  },

  // ── Article 7: Married vs single ──────────────────────────
  {
    id: 'sposato-single-tasse-frontaliere',
    slugs: {
      it: 'sposato-o-single-impatto-tasse-frontaliere',
      en: 'married-or-single-impact-on-crossborder-taxes',
      de: 'verheiratet-oder-ledig-auswirkung-steuern-grenzgaenger',
      fr: 'marie-ou-celibataire-impact-impots-frontalier',
    },
    titles: {
      it: 'Sposato o single: l\'impatto sulle tasse del frontaliere',
      en: 'Married or single: the impact on cross-border worker taxes',
      de: 'Verheiratet oder ledig: Die Auswirkung auf Grenzgänger-Steuern',
      fr: 'Marié ou célibataire: l\'impact sur les impôts du frontalier',
    },
    descriptions: {
      it: 'Come il matrimonio incide su imposte e stipendio netto. Esempi per nuovi frontalieri e confronto dei codici per famiglie con uno o due redditi.',
      en: 'How marital status affects taxes and net salary for cross-border workers. Examples for new cross-border workers and codes for single- and dual-income households.',
      de: 'Wie der Familienstand die Steuern und das Nettogehalt eines Grenzgängers beeinflusst.',
      fr: 'Comment l\'état civil affecte les impôts et le salaire net d\'un frontalier.',
    },
    body: (locale, data) => {
      const single80 = getNetForScenario(data, 80_000, 'NEW', 'SINGLE', 0);
      const married80 = getNetForScenario(data, 80_000, 'NEW', 'MARRIED', 0);
      if (locale === 'it') return `
        <p>${WITHHOLDING_REGIMES[locale]}</p>
        <h2>Esempio di netto per single e coppia con un solo reddito</h2>
        <p>Con CHF 80'000 lordi, il simulatore stima per un nuovo frontaliere single senza figli circa CHF ${single80} netti annui. Per un nuovo frontaliere sposato con coniuge senza reddito e senza figli, a parità di lordo, la stima è circa CHF ${married80} netti annui.</p>
        <h2>Quando entrambi i coniugi lavorano</h2>
        <p>Se entrambi i coniugi lavorano, la lettera è C nel regime ordinario e T nel regime dei nuovi frontalieri fiscali. Il datore di lavoro può verificare il codice applicato al cedolino.</p>
        <h2>L'effetto in Italia (IRPEF)</h2>
        <p>Per i nuovi frontalieri in Italia contano i familiari a carico: c’è una detrazione IRPEF per il coniuge a carico; per i figli la detrazione IRPEF riguarda solo quelli dai 21 anni in su, entro i limiti di legge, mentre per i più piccoli c’è l’assegno unico.</p>`;
      return `
        <p>${WITHHOLDING_REGIMES.en}</p>
        <h2>Net pay example for a single worker and a single-income couple</h2>
        <p>With CHF 80,000 gross, the simulator estimates that a new single cross-border worker without children earns approximately CHF ${single80} net per year. For a new married cross-border worker with a non-working spouse and no children, it estimates approximately CHF ${married80} net.</p>`;
    },
    faqItems: (locale, _data) => {
      if (locale === 'it') return [
        { q: 'Quale gruppo di tariffe verifico dopo il matrimonio?', a: WITHHOLDING_REGIMES[locale] },
        { q: 'Come comunico il cambio di stato civile al datore di lavoro?', a: 'Devi presentare il certificato di matrimonio (o divorzio) al datore di lavoro, che aggiornerà la tabella fiscale dalla busta paga successiva.' },
      ];
      return [
        { q: 'Which tariff group should I check after getting married?', a: WITHHOLDING_REGIMES.en },
        { q: 'How do I notify my employer of a change in marital status?', a: 'You need to present a marriage (or divorce) certificate to your employer, who will update the tax table from the next payslip.' },
      ];
    },
    relatedScenarioFilter: (s) => s.salary === 80_000 && s.children === 0 && s.frontierType === 'NEW',
  },

  // ── Article 8: CHF-EUR exchange impact ──────────────────────
  {
    id: 'cambio-chf-eur-stipendio-frontaliere',
    slugs: {
      it: 'costo-nascosto-cambio-chf-eur-stipendio-netto',
      en: 'hidden-cost-chf-eur-exchange-net-salary',
      de: 'versteckte-kosten-chf-eur-wechselkurs-nettogehalt',
      fr: 'cout-cache-change-chf-eur-salaire-net',
    },
    titles: {
      it: 'Il costo nascosto del cambio CHF-EUR sullo stipendio netto',
      en: 'The hidden cost of CHF-EUR exchange on net salary',
      de: 'CHF-EUR Wechselkurs: versteckte Kosten fürs Nettogehalt',
      fr: 'Le coût caché du change CHF-EUR sur le salaire net',
    },
    descriptions: {
      it: 'Come il cambio CHF-EUR incide sul netto dei frontalieri. Strategie per ridurre le perdite: Wise, Fineco e banche convenzionate.',
      en: 'How the CHF-EUR exchange rate impacts cross-border workers\' real salary. Strategies to minimize losses: Wise, Fineco and partner banks.',
      de: 'Wie der CHF-EUR Wechselkurs das reale Gehalt von Grenzgängern beeinflusst. Strategien zur Minimierung von Verlusten.',
      fr: 'Comment le taux de change CHF-EUR impacte le salaire réel des frontaliers. Stratégies pour minimiser les pertes.',
    },
    body: (locale, _data) => {
      if (locale === 'it') return `
        <p>Ogni frontaliere che vive in Italia e guadagna in franchi svizzeri affronta un costo spesso sottovalutato: la conversione dello stipendio da CHF a EUR. Con un cambio di circa ${DEFAULT_EXCHANGE_RATE.toFixed(2).replace('.', ',')} EUR per franco, le commissioni bancarie e lo spread possono erodere silenziosamente dal 1% al 3% dello stipendio netto.</p>
        <h2>Il costo reale del cambio con le banche tradizionali</h2>
        <p>Le banche italiane applicano tipicamente uno spread del 1,5-2,5% sul tasso interbancario. Su uno stipendio di CHF 5'000 al mese, questo significa una perdita di CHF 75-125 mensili (CHF 900-1'500 annui). Le banche svizzere non sono necessariamente migliori per i bonifici verso l'Italia.</p>
        <h2>Alternative più economiche</h2>
        <p><strong>Wise (ex TransferWise):</strong> Applica il tasso interbancario reale con una commissione trasparente dello 0,3-0,5%. Su CHF 5'000 mensili, il risparmio rispetto alla banca tradizionale è di CHF 50-100 al mese.</p>
        <p><strong>Fineco:</strong> Per i clienti con conto multivaluta, offre cambio a spread ridotto (0,1-0,3%) e la possibilità di mantenere il saldo in CHF aspettando un tasso favorevole.</p>
        <h2>Strategie intelligenti</h2>
        <p>La strategia più efficace è non cambiare tutto subito: mantenere una riserva in CHF per le spese svizzere (benzina, spesa al confine, pedaggi) e convertire solo la parte necessaria per le spese italiane. Molti frontalieri esperti mantengono il 30-40% dello stipendio in franchi.</p>`;
      return `
        <p>Every cross-border worker living in Italy and earning in Swiss francs faces an often underestimated cost: converting salary from CHF to EUR. At about EUR ${DEFAULT_EXCHANGE_RATE.toFixed(2)} per franc, bank fees and spreads can silently erode 1-3% of net salary.</p>
        <h2>The real cost of exchange with traditional banks</h2>
        <p>Italian banks typically apply a 1.5-2.5% spread on the interbank rate. On a salary of CHF 5,000/month, this means a loss of CHF 75-125 monthly (CHF 900-1,500 annually).</p>
        <h2>Cheaper alternatives</h2>
        <p><strong>Wise:</strong> Uses the real interbank rate with a transparent 0.3-0.5% fee. On CHF 5,000 monthly, savings vs traditional bank: CHF 50-100/month.</p>
        <p><strong>Fineco:</strong> Multi-currency accounts with reduced spread (0.1-0.3%) and ability to hold CHF balance.</p>`;
    },
    faqItems: (locale, _data) => {
      if (locale === 'it') return [
        { q: 'Qual è il modo più economico per convertire CHF in EUR?', a: 'Servizi come Wise offrono il tasso interbancario reale con commissioni dello 0,3-0,5%, molto inferiori allo spread bancario tradizionale (1,5-2,5%).' },
        { q: 'Conviene mantenere lo stipendio in CHF?', a: 'Sì, per le spese in Svizzera (benzina, spesa, pedaggi). Molti frontalieri mantengono il 30-40% in CHF e convertono solo la parte necessaria per le spese italiane.' },
      ];
      return [
        { q: 'What is the cheapest way to convert CHF to EUR?', a: 'Services like Wise offer the real interbank rate with 0.3-0.5% fees, much lower than traditional bank spreads (1.5-2.5%).' },
        { q: 'Should I keep my salary in CHF?', a: 'Yes, for Swiss expenses (fuel, groceries, tolls). Many experienced cross-border workers keep 30-40% in CHF and only convert what\'s needed for Italian expenses.' },
      ];
    },
    relatedScenarioFilter: (s) => s.maritalStatus === 'SINGLE' && s.children === 0 && s.frontierType === 'NEW' && [60_000, 80_000, 100_000].includes(s.salary),
  },

  // ── Article 9: Tax hub (orchestrates the fiscal sibling articles) ──
  {
    id: 'hub-fiscale-frontalieri',
    slugs: {
      it: 'fiscalita',
      en: 'taxation',
      de: 'besteuerung',
      fr: 'fiscalite',
    },
    titles: {
      it: 'Tasse frontalieri Ticino 2026: guida fiscale completa',
      en: 'Cross-border worker taxes in Ticino 2026: complete tax guide',
      de: 'Grenzgänger-Steuern Tessin 2026: vollständiger Steuerratgeber',
      fr: 'Impôts frontaliers Tessin 2026 : guide fiscal complet',
    },
    descriptions: {
      it: 'Guida fiscale frontalieri Ticino 2026: imposta alla fonte, nuovo accordo Italia-Svizzera, vecchi e nuovi regimi e doppia imposizione.',
      en: 'Tax guide for cross-border workers: Ticino withholding tax, new Italy-Switzerland agreement, old vs new cross-border workers, double taxation and deductions.',
      de: 'Steuerratgeber für Grenzgänger: Quellensteuer Tessin, neues Abkommen Italien-Schweiz, alte vs neue Grenzgänger, Doppelbesteuerung und Abzüge.',
      fr: 'Guide fiscal pour frontaliers : impôt à la source au Tessin, nouvel accord Italie-Suisse, anciens vs nouveaux frontaliers, double imposition et déductions.',
    },
    body: (locale) => {
      const withholdingGuide = withholdingCodeGuideLink(locale);
      const siblingOldNew: Record<Locale, string> = {
        it: `${ARTICLE_PREFIX.it}/nuovo-vs-vecchio-frontaliere-differenze-fiscali/`,
        en: `${ARTICLE_PREFIX.en}/new-vs-old-crossborder-worker-tax-differences/`,
        de: `${ARTICLE_PREFIX.de}/neuer-vs-alter-grenzgaenger-steuerliche-unterschiede/`,
        fr: `${ARTICLE_PREFIX.fr}/nouveau-vs-ancien-frontalier-differences-fiscales/`,
      };
      const deductionsHref: Record<Locale, string> = {
        it: '/articoli-svizzera/frontaliere-detrazioni-fiscali-italia-2026/',
        en: '/en/swiss-articles/frontaliere-detrazioni-fiscali-italia-2026/',
        de: '/de/schweiz-artikel/frontaliere-detrazioni-fiscali-italia-2026/',
        fr: '/fr/articles-suisse/frontaliere-detrazioni-fiscali-italia-2026/',
      };
      const pillarHref: Record<Locale, string> = {
        it: '/guida-tassazione-frontalieri-2026/',
        en: '/en/cross-border-taxation-guide-2026/',
        de: '/de/grenzgaenger-besteuerung-leitfaden-2026/',
        fr: '/fr/guide-imposition-frontaliers-2026/',
      };
      const calcUrl = `${LOCALE_CALC_PREFIX[locale]}/`;
      if (locale === 'it') return `
        <p>La tassazione dei frontalieri Ticino-Italia si basa su tre pilastri: l'imposta alla fonte in Ticino trattenuta dal datore di lavoro svizzero, il Nuovo Accordo fiscale Italia-Svizzera applicabile dal 2024 e la Convenzione contro le doppie imposizioni del 1976. Questa guida raccoglie i concetti chiave e rimanda agli approfondimenti dedicati.</p>
        <h2>Imposta alla fonte: chi la applica e come</h2>
        <p>${WITHHOLDING_REGIMES[locale]} <a href="${withholdingGuide.href}">${withholdingGuide.label}</a>.</p>
        <h2>Nuovo Accordo Italia-Svizzera: vecchi e nuovi frontalieri</h2>
        <p>È vecchio frontaliere chi ha lavorato come dipendente in Ticino, nei Grigioni o in Vallese, anche per poco, tra il 31 dicembre 2018 e il 17 luglio 2023, abitando in un comune italiano che il Cantone di lavoro riconosceva allora come di confine e rientrando di regola ogni giorno. Anche oggi deve abitare in un comune dell’elenco e rientrare di regola ogni giorno; sono ammessi fino a 45 giorni l’anno senza rientro per motivi di lavoro. Il reddito di lavoro svizzero resta tassato esclusivamente in Svizzera. Il 2033 riguarda la fine della compensazione del 40% versata dalla Svizzera all’Italia, non la fine della tassazione esclusiva. Per i nuovi frontalieri che soddisfano i requisiti territoriali e di rientro dell’accordo, la Svizzera applica l’80% dell’ordinaria imposta alla fonte e l’Italia tassa il reddito riconoscendo il credito per le imposte svizzere. L’80% non è una ripartizione del reddito tra Stati. Chi vive fuori dalla fascia dei Comuni ammessi non beneficia automaticamente di questa aliquota ridotta. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte: AFC, accordo e FAQ</a>.</p>
        <h2>Doppia imposizione: come viene evitata</h2>
        <p>La Convenzione Italia-Svizzera contro le doppie imposizioni, firmata il 9 marzo 1976, stabilisce che il reddito da lavoro frontaliere non venga tassato due volte: l'Italia riconosce un credito d'imposta per le imposte già pagate in Svizzera. Nel modello 730 si chiede nel quadro G, rigo G4; il quadro CE serve solo a chi usa il modello Redditi Persone fisiche.</p>
        <h2>Detrazioni fiscali deducibili</h2>
        <p>In Svizzera versare nel pilastro 3a non riduce da solo l'imposta alla fonte. In Ticino si può però chiedere online, entro il 31 marzo dell'anno dopo, il ricalcolo per i versamenti al 3a e i riscatti del secondo pilastro, se almeno il 90% dei redditi è imponibile in Svizzera. In Italia chi dichiara lo stipendio può usare gli oneri riconosciuti dall'Agenzia delle Entrate. L'elenco completo delle detrazioni applicabili ai frontalieri è nell'articolo <a href="${deductionsHref.it}">Detrazioni fiscali per frontalieri in Italia</a>.</p>
        <h2>Per approfondire</h2>
        <p>Per una guida ancora più dettagliata su tabelle, aliquote e simulazioni, consulta la <a href="${pillarHref.it}">guida completa alla tassazione dei frontalieri 2026</a> oppure calcola il tuo netto con il <a href="${calcUrl}">calcolatore stipendio netto</a>.</p>`;
      if (locale === 'en') return `
        <p>Cross-border worker taxation between Ticino and Italy rests on three pillars: withholding tax deducted by the Swiss employer, the new Italy-Switzerland tax agreement applicable from 2024, and the 1976 double-taxation treaty. This hub page collects the core concepts and links to the in-depth guides.</p>
        <h2>Withholding tax: who applies it and how</h2>
        <p>${WITHHOLDING_REGIMES[locale]} <a href="${withholdingGuide.href}">${withholdingGuide.label}</a>.</p>
        <h2>New Italy-Switzerland Agreement: old vs new cross-border workers</h2>
        <p>You count as an “old” cross-border worker if you were employed in Ticino, Graubünden or Valais, even briefly, between 31 December 2018 and 17 July 2023 while living in an Italian municipality that the canton where you worked recognised as a border municipality at the time and, as a rule, returning home every day. You must still live in a listed municipality and, as a rule, return home daily; up to 45 days a year without returning are allowed for work reasons. Swiss employment income remains taxable exclusively in Switzerland. The 2033 deadline ends the 40% compensation paid by Switzerland to Italy, not exclusive Swiss taxation. For new workers meeting the agreement’s residence and return requirements, Switzerland levies 80% of the ordinary withholding tax and Italy taxes the income with credit for Swiss tax. The 80% is not an allocation of income between countries. Residence outside the qualifying municipality zone does not automatically qualify for the reduced Swiss rate. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source: FTA agreement and FAQ</a>.</p>
        <h2>Double taxation: how it's avoided</h2>
        <p>The 1976 Italy-Switzerland double-taxation treaty ensures cross-border employment income isn't taxed twice: Italy grants a tax credit for taxes already paid in Switzerland, claimed in section G, line G4, of the 730 form; section CE is only for people who use the Redditi Persone fisiche form.</p>
        <h2>Deductible tax items</h2>
        <p>In Switzerland, paying into pillar 3a does not reduce tax at source by itself. In Ticino, however, you can ask online, by 31 March of the following year, for a recalculation that takes account of 3a payments and second-pillar buy-ins, if at least 90% of your income is taxable in Switzerland. In Italy, people who declare their salary can claim the expenses recognized by the Agenzia delle Entrate. See the full list in <a href="${deductionsHref.en}">Tax deductions for cross-border workers in Italy</a>.</p>
        <h2>Go deeper</h2>
        <p>For a more detailed guide on tables, rates and simulations, see the <a href="${pillarHref.en}">complete 2026 cross-border taxation guide</a> or calculate your net salary with the <a href="${calcUrl}">net salary calculator</a>.</p>`;
      if (locale === 'de') return `
        <p>Die Besteuerung von Grenzgängern zwischen Tessin und Italien beruht auf drei Säulen: der vom Schweizer Arbeitgeber einbehaltenen Quellensteuer, dem seit 2024 geltenden neuen Steuerabkommen Italien-Schweiz und dem Doppelbesteuerungsabkommen von 1976. Diese Übersichtsseite bündelt die zentralen Begriffe und verlinkt auf die vertiefenden Ratgeber.</p>
        <h2>Quellensteuer: wer sie anwendet und wie</h2>
        <p>${WITHHOLDING_REGIMES[locale]} <a href="${withholdingGuide.href}">${withholdingGuide.label}</a>.</p>
        <h2>Neues Abkommen Italien-Schweiz: alte und neue Grenzgänger</h2>
        <p>Als „alter“ Grenzgänger gilt, wer zwischen dem 31. Dezember 2018 und dem 17. Juli 2023, auch nur kurz, im Tessin, in Graubünden oder im Wallis angestellt war, in einer italienischen Gemeinde wohnte, die der Arbeitskanton damals als Grenzgemeinde anerkannte, und in der Regel täglich nach Hause zurückkehrte. Auch heute muss die Person in einer Gemeinde der Liste wohnen und in der Regel täglich zurückkehren; bis zu 45 Tage pro Jahr ohne Rückkehr sind aus beruflichen Gründen erlaubt. Der Schweizer Arbeitslohn bleibt ausschliesslich in der Schweiz steuerpflichtig. 2033 endet die Ausgleichszahlung von 40% an Italien, nicht die ausschliessliche Schweizer Besteuerung. Bei neuen Grenzgängern, die Wohnsitz- und Rückkehrvoraussetzungen des Abkommens erfüllen, erhebt die Schweiz 80% der ordentlichen Quellensteuer; Italien besteuert das Einkommen unter Anrechnung der Schweizer Steuer. Die 80% sind keine Aufteilung des Einkommens zwischen den Staaten. Ein Wohnsitz ausserhalb der zugelassenen Gemeinden berechtigt nicht automatisch zum reduzierten Schweizer Satz. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Quelle: ESTV, Abkommen und FAQ</a>.</p>
        <h2>Doppelbesteuerung: wie sie vermieden wird</h2>
        <p>Das Doppelbesteuerungsabkommen Italien-Schweiz von 1976 stellt sicher, dass das Erwerbseinkommen von Grenzgängern nicht doppelt besteuert wird: Italien gewährt eine Steuergutschrift für bereits in der Schweiz bezahlte Steuern. Im Formular 730 kommt sie in Abschnitt G, Zeile G4; der Abschnitt CE gilt nur für das Formular Redditi Persone fisiche.</p>
        <h2>Abzugsfähige Steuerposten</h2>
        <p>In der Schweiz senken Einzahlungen in die Säule 3a die Quellensteuer nicht automatisch. Im Tessin kann man aber bis zum 31. März des Folgejahres online eine Neuberechnung für 3a-Einzahlungen und Einkäufe in die zweite Säule verlangen, wenn mindestens 90 % der Einkünfte in der Schweiz steuerbar sind. In Italien können Personen, die ihren Lohn deklarieren, die von der Agenzia delle Entrate anerkannten Aufwendungen geltend machen. Die vollständige Liste finden Sie im Artikel <a href="${deductionsHref.de}">Steuerabzüge für Grenzgänger in Italien</a>.</p>
        <h2>Mehr erfahren</h2>
        <p>Für einen noch detaillierteren Ratgeber zu Tabellen, Sätzen und Simulationen siehe den <a href="${pillarHref.de}">vollständigen Ratgeber Grenzgänger-Besteuerung 2026</a> oder berechnen Sie Ihr Nettogehalt mit dem <a href="${calcUrl}">Nettogehalts-Rechner</a>.</p>`;
      return `
        <p>La fiscalité des frontaliers entre le Tessin et l'Italie repose sur trois piliers : l'impôt à la source retenu par l'employeur suisse, le nouvel accord fiscal Italie-Suisse applicable depuis 2024, et la convention contre les doubles impositions de 1976. Cette page centralise les concepts clés et renvoie vers les guides approfondis.</p>
        <h2>Impôt à la source : qui l'applique et comment</h2>
        <p>${WITHHOLDING_REGIMES[locale]} <a href="${withholdingGuide.href}">${withholdingGuide.label}</a>.</p>
        <h2>Nouvel accord Italie-Suisse : anciens et nouveaux frontaliers</h2>
        <p>Est ancien frontalier celui qui a été salarié, même brièvement, au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, en habitant dans une commune italienne que le canton de travail reconnaissait alors comme frontalière et en rentrant en principe chaque jour. Aujourd’hui encore, il doit habiter dans une commune de la liste et rentrer en principe chaque jour ; jusqu’à 45 jours par an sans retour sont admis pour des raisons professionnelles. Le salaire suisse reste imposable exclusivement en Suisse. En 2033 prend fin la compensation de 40% versée à l’Italie, et non l’imposition exclusive en Suisse. Pour les nouveaux frontaliers remplissant les conditions de résidence et de retour de l’accord, la Suisse prélève 80% de l’impôt à la source ordinaire et l’Italie impose le revenu avec un crédit pour l’impôt suisse. Les 80% ne sont pas une répartition du revenu entre États. Une résidence hors des communes admises ne donne pas automatiquement droit au taux suisse réduit. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source : AFC, accord et FAQ</a>.</p>
        <h2>Double imposition : comment elle est évitée</h2>
        <p>La convention italo-suisse contre les doubles impositions, signée le 9 mars 1976, garantit que le revenu du travail frontalier n'est pas taxé deux fois : l'Italie accorde un crédit d'impôt pour les impôts déjà payés en Suisse. Dans le formulaire 730, il va dans le cadre G, ligne G4 ; le cadre CE ne concerne que le formulaire Redditi Persone fisiche.</p>
        <h2>Déductions fiscales</h2>
        <p>En Suisse, verser dans le pilier 3a ne réduit pas à lui seul l'impôt à la source. Au Tessin, on peut toutefois demander en ligne, jusqu'au 31 mars de l'année suivante, un nouveau calcul pour les versements 3a et les rachats dans le deuxième pilier, si au moins 90 % des revenus sont imposables en Suisse. En Italie, ceux qui déclarent leur salaire peuvent faire valoir les charges reconnues par l'Agenzia delle Entrate. La liste complète figure dans l'article <a href="${deductionsHref.fr}">Déductions fiscales pour frontaliers en Italie</a>.</p>
        <h2>Pour aller plus loin</h2>
        <p>Pour un guide encore plus détaillé sur les barèmes, taux et simulations, consultez le <a href="${pillarHref.fr}">guide complet de la fiscalité des frontaliers 2026</a> ou calculez votre salaire net avec le <a href="${calcUrl}">calculateur de salaire net</a>.</p>`;
    },
    faqItems: (locale, _data) => {
      if (locale === 'it') return [
        { q: 'Chi tassa lo stipendio di un frontaliere, Italia o Svizzera?', a: 'Per un vecchio frontaliere soltanto la Svizzera. Per un nuovo frontaliere tutte e due: la Svizzera trattiene l\'imposta alla fonte, l\'Italia calcola l\'IRPEF e scala il credito per l\'imposta svizzera (nel modello 730, quadro G, rigo G4).' },
        { q: 'Cosa cambia tra vecchi e nuovi frontalieri?', a: 'È vecchio frontaliere chi ha lavorato come dipendente in Ticino, nei Grigioni o in Vallese, anche per poco, tra il 31 dicembre 2018 e il 17 luglio 2023, abitando in un comune italiano che il Cantone di lavoro riconosceva allora come di confine e rientrando di regola ogni giorno. Anche oggi deve abitare in un comune dell’elenco e rientrare di regola ogni giorno; sono ammessi fino a 45 giorni l’anno senza rientro per motivi di lavoro. Il reddito di lavoro svizzero resta tassato esclusivamente in Svizzera. Il 2033 riguarda la fine della compensazione del 40% versata dalla Svizzera all’Italia, non la fine della tassazione esclusiva. I nuovi frontalieri ammessi dall’accordo pagano in Svizzera l’80% dell’ordinaria imposta alla fonte e in Italia l’IRPEF con credito per le imposte svizzere; non si tratta di una divisione del gettito 80/20.' },
        { q: 'Quando è entrato in vigore il Nuovo Accordo fiscale?', a: 'Il Nuovo Accordo è stato firmato il 23 dicembre 2020 ed è in vigore dal 17 luglio 2023 e si applica dal 1° gennaio 2024, ratificato in Italia con la Legge 83/2023.' },
        { q: 'Come si evita la doppia imposizione?', a: 'Grazie alla Convenzione Italia-Svizzera del 9 marzo 1976: l\'Italia riconosce un credito d\'imposta per le imposte già pagate in Svizzera.' },
      ];
      if (locale === 'en') return [
        { q: 'Who taxes a cross-border worker\'s salary, Italy or Switzerland?', a: 'For old cross-border workers, only Switzerland. For new ones, both: Switzerland withholds tax at source, Italy calculates income tax and deducts the credit for Swiss tax (section G, line G4, of the 730 form).' },
        { q: 'What changes between old and new cross-border workers?', a: 'You count as an “old” cross-border worker if you were employed in Ticino, Graubünden or Valais, even briefly, between 31 December 2018 and 17 July 2023 while living in an Italian municipality that the canton where you worked recognised as a border municipality at the time and, as a rule, returning home every day. You must still live in a listed municipality and, as a rule, return home daily; up to 45 days a year without returning are allowed for work reasons. Swiss employment income remains taxable exclusively in Switzerland. The 2033 deadline ends the 40% compensation paid by Switzerland to Italy, not exclusive Swiss taxation. New workers qualifying under the agreement pay 80% of ordinary Swiss withholding tax and Italian IRPEF with credit for Swiss taxes; this is not an 80/20 split of tax revenue.' },
        { q: 'When did the New Tax Agreement come into force?', a: 'The New Agreement was signed on 23 December 2020 and has been in force since 17 July 2023 and applies from 1 January 2024, ratified in Italy by Law 83/2023.' },
        { q: 'How is double taxation avoided?', a: 'Through the 9 March 1976 Italy-Switzerland treaty: Italy grants a tax credit for taxes already paid in Switzerland.' },
      ];
      if (locale === 'de') return [
        { q: 'Wer besteuert das Gehalt eines Grenzgängers, Italien oder die Schweiz?', a: 'Bei alten Grenzgängern nur die Schweiz. Bei neuen Grenzgängern beide: Die Schweiz zieht die Quellensteuer ab, Italien berechnet die IRPEF und rechnet die Schweizer Steuer an (im Formular 730 Abschnitt G, Zeile G4).' },
        { q: 'Was ändert sich zwischen alten und neuen Grenzgängern?', a: 'Als „alter“ Grenzgänger gilt, wer zwischen dem 31. Dezember 2018 und dem 17. Juli 2023, auch nur kurz, im Tessin, in Graubünden oder im Wallis angestellt war, in einer italienischen Gemeinde wohnte, die der Arbeitskanton damals als Grenzgemeinde anerkannte, und in der Regel täglich nach Hause zurückkehrte. Auch heute muss die Person in einer Gemeinde der Liste wohnen und in der Regel täglich zurückkehren; bis zu 45 Tage pro Jahr ohne Rückkehr sind aus beruflichen Gründen erlaubt. Der Schweizer Arbeitslohn bleibt ausschliesslich in der Schweiz steuerpflichtig. 2033 endet die Ausgleichszahlung von 40% an Italien, nicht die ausschliessliche Schweizer Besteuerung. Neue Grenzgänger im Sinne des Abkommens zahlen 80% der ordentlichen Schweizer Quellensteuer sowie italienische IRPEF unter Anrechnung der Schweizer Steuer; dies ist keine Aufteilung des Steueraufkommens im Verhältnis 80/20.' },
        { q: 'Wann trat das neue Steuerabkommen in Kraft?', a: 'Das neue Abkommen wurde am 23. Dezember 2020 unterzeichnet , ist seit dem 17. Juli 2023 in Kraft und gilt seit dem 1. Januar 2024, ratifiziert in Italien mit Gesetz 83/2023.' },
        { q: 'Wie wird Doppelbesteuerung vermieden?', a: 'Durch das Abkommen Italien-Schweiz vom 9. März 1976: Italien gewährt eine Steuergutschrift für bereits in der Schweiz bezahlte Steuern.' },
      ];
      return [
        { q: 'Qui taxe le salaire d\'un frontalier, l\'Italie ou la Suisse ?', a: 'Pour un ancien frontalier, uniquement la Suisse. Pour un nouveau frontalier, les deux : la Suisse prélève l\'impôt à la source, l\'Italie calcule l\'IRPEF et impute le crédit pour l\'impôt suisse (dans le formulaire 730, cadre G, ligne G4).' },
        { q: 'Que change-t-il entre anciens et nouveaux frontaliers ?', a: 'Est ancien frontalier celui qui a été salarié, même brièvement, au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, en habitant dans une commune italienne que le canton de travail reconnaissait alors comme frontalière et en rentrant en principe chaque jour. Aujourd’hui encore, il doit habiter dans une commune de la liste et rentrer en principe chaque jour ; jusqu’à 45 jours par an sans retour sont admis pour des raisons professionnelles. Le salaire suisse reste imposable exclusivement en Suisse. En 2033 prend fin la compensation de 40% versée à l’Italie, et non l’imposition exclusive en Suisse. Les nouveaux frontaliers admis par l’accord paient 80% de l’impôt suisse à la source ordinaire et l’IRPEF italien avec crédit pour l’impôt suisse ; il ne s’agit pas d’un partage des recettes fiscales 80/20.' },
        { q: 'Quand le nouvel accord fiscal est-il entré en vigueur ?', a: 'Le nouvel accord a été signé le 23 décembre 2020 , est en vigueur depuis le 17 juillet 2023 et s\'applique depuis le 1er janvier 2024, ratifié en Italie par la loi 83/2023.' },
        { q: 'Comment la double imposition est-elle évitée ?', a: 'Grâce à la convention italo-suisse du 9 mars 1976 : l\'Italie accorde un crédit d\'impôt pour les impôts déjà payés en Suisse.' },
      ];
    },
    relatedScenarioFilter: (s) => s.salary === 80_000 && s.frontierType === 'NEW' && s.maritalStatus === 'SINGLE' && s.children === 0,
  },
];

export function getSalaryGuideIndexItems(locale: Locale): Array<{ href: string; title: string }> {
  return EVERGREEN_ARTICLES.map((article) => ({
    href: articleUrl(article, locale),
    title: article.titles[locale],
  }));
}

const ARTICLE_H1_TITLES: Record<string, Record<Locale, string>> = {
  'guida-calcolo-stipendio-2026': {
    it: 'Calcolo dello stipendio netto frontaliere nel 2026',
    en: 'Calculating a cross-border worker’s net salary in 2026',
    de: 'Nettogehalt 2026: Berechnung für Grenzgänger',
    fr: 'Calculer le salaire net d’un frontalier en 2026',
  },
  'confronto-vecchio-nuovo-frontaliere': {
    it: 'Vecchio o nuovo frontaliere: le differenze fiscali',
    en: 'Old and new cross-border worker tax rules compared',
    de: 'Alte und neue Grenzgänger: Steuerregeln im Vergleich',
    fr: 'Anciens et nouveaux frontaliers : comparer la fiscalité',
  },
  'tabelle-imposta-fonte-ticino': {
    it: 'Come leggere il codice di imposta alla fonte sul cedolino',
    en: 'Read the withholding tax code on your Ticino payslip',
    de: 'So lesen Sie den Tarifcode auf Ihrer Tessiner Lohnabrechnung',
    fr: 'Lire le code du barème tessinois sur sa fiche de salaire',
  },
  'impatto-figli-stipendio-frontaliere': {
    it: 'Quanto cambiano le imposte con i figli a carico',
    en: 'How dependent children affect cross-border tax and net pay',
    de: 'Wie Kinder Steuern und Nettolohn von Grenzgängern beeinflussen',
    fr: 'L’effet des enfants à charge sur les impôts et le salaire net',
  },
  'distanza-confine-20km-frontaliere': {
    it: 'Domicilio entro o oltre 20 km: effetti fiscali per frontalieri',
    en: 'Living within or beyond 20 km: tax effects for cross-border workers',
    de: 'Wohnsitz innerhalb oder ausserhalb von 20 km: steuerliche Folgen',
    fr: 'Résider à moins ou plus de 20 km : effets fiscaux pour les frontaliers',
  },
  'progressione-stipendio-frontaliere': {
    it: 'Stipendio lordo e netto a confronto da 50.000 a 150.000 CHF',
    en: 'Gross and net pay compared from CHF 50,000 to 150,000',
    de: 'Brutto und netto im Vergleich: CHF 50.000 bis 150.000',
    fr: 'Comparer le brut et le net de 50 000 à 150 000 CHF',
  },
  'sposato-single-tasse-frontaliere': {
    it: 'Stato civile e imposte: sposato o single in Ticino',
    en: 'How marital status affects cross-border taxes',
    de: 'Wie der Zivilstand die Steuern von Grenzgängern beeinflusst',
    fr: 'L’effet de l’état civil sur les impôts des frontaliers',
  },
  'cambio-chf-eur-stipendio-frontaliere': {
    it: 'Cambio CHF-EUR: quanto incide sullo stipendio netto',
    en: 'CHF-EUR exchange rates and their effect on net salary',
    de: 'CHF-EUR-Wechselkurs: Auswirkungen auf den Nettolohn',
    fr: 'Taux CHF-EUR : effet sur le salaire net',
  },
  'hub-fiscale-frontalieri': {
    it: 'Tasse per frontalieri in Ticino: panoramica e strumenti',
    en: 'Cross-border taxes in Ticino: rules and practical tools',
    de: 'Steuern für Grenzgänger im Tessin: Regeln und Rechner',
    fr: 'Impôts des frontaliers au Tessin : règles et outils',
  },
};

// ── HTML page generation ────────────────────────────────────────

export function generateArticleHtml(
  article: EvergreenArticle,
  locale: Locale,
  scenarioData: ScenarioDataMap,
  distDir: string,
): string {
  const title = article.titles[locale];
  const description = article.descriptions[locale];
  const canonicalUrl = `${BASE_URL}${articleUrl(article, locale)}`;
  const visual = resolveSalaryGuideVisual(article.id);
  const articleBodyHtml = article.body(locale, scenarioData);
  const faqs = article.faqItems(locale, scenarioData);

  const hreflangHtml = renderHreflangTags({
    it: articleUrl(article, 'it'),
    en: articleUrl(article, 'en'),
    de: articleUrl(article, 'de'),
    fr: articleUrl(article, 'fr'),
  });

  const faqSchema = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map(f => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  });

  const breadcrumbSchema = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: localeHomeUrl(locale, BASE_URL) },
      { '@type': 'ListItem', position: 2, name: title },
    ],
  });

  // Recomputing a salary simulation is not an editorial publication event.
  // No publication/change history is available for these static guides.
  const articleDescription = guardArticleJsonLdDescription(description);
  const fiscallyReviewed = isReviewedStaticPath(articleUrl(article, 'it'));
  const articleSchema = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    headline: title,
    description: articleDescription,
    image: `${BASE_URL}${visual.src}`,
    inLanguage: locale,
    url: canonicalUrl,
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl },
    ...(fiscallyReviewed ? fiscalReviewLd(BASE_URL) : {}),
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
  });

  // Get related scenarios for cross-linking grid
  const related = scenarioData.scenarios
    .filter(article.relatedScenarioFilter)
    .slice(0, 8);
  const isDistanceGuide = article.id === 'distanza-confine-20km-frontaliere';
  const distanceComparisonHtml = isDistanceGuide ? renderDistanceComparison(scenarioData, locale) : '';

  // Use a natural editorial heading while keeping the SEO title and
  // structured-data headline unchanged.
  const h1Display = ARTICLE_H1_TITLES[article.id]?.[locale]
    ?? differentiateH1FromTitle(title, title, locale);

  const isWithholdingCodeGuide = article.id === 'tabelle-imposta-fonte-ticino';
  const isStatusGuide = article.id === STATUS_GUIDE_ID;

  // Methodology + scenario context block: pushes text/HTML ratio above the
  // 10 % Semrush threshold for these 8 evergreen articles × 4 locales.
  // Without it, generateArticleHtml's chrome (FAQ schema, breadcrumb schema,
  // ad units, scoped CSS, hreflang block) dominates the rendered HTML and
  // every article trips audit:text-html-ratio. The prose below is
  // page-relevant — it ties each article's headline to the live calculator
  // and the published rules of the 2020 Agreement.
  const methodologyBlock = (() => {
    const articleTitle = title;
    const calcUrl = `${LOCALE_CALC_PREFIX[locale]}/`;
    if (isStatusGuide) {
      const { basisHeading, basis } = STATUS_GUIDE_COPY[locale];
      return `<section class="methodology-block"><h2>${basisHeading}</h2><p>${basis}</p></section>`;
    }
    if (isWithholdingCodeGuide) {
      const copy = {
        it: {
          method: 'Metodologia degli esempi del 2026',
          basis: 'Gli esempi confrontano stime del netto prodotte dal simulatore con le aliquote ticinesi 2026. Servono a leggere gli scenari storici e le trattenute da cui partivano. Per il cedolino 2027, usa le tabelle di quell’anno e il gruppo previsto dal Cantone.',
          use: 'Come verificare il codice',
          check: 'Parti dalla residenza e dalla frequenza del rientro, poi verifica lo stato familiare nella tabella del gruppo. In caso di cambiamento, comunica al datore di lavoro i dati aggiornati e controlla il codice sulla busta paga successiva.',
          limits: 'Limiti delle stime',
          estimate: 'Gli esempi dipendono da ipotesi su salari, contributi, cambio e situazione personale. La lettera del cedolino identifica una tabella svizzera. L’imposta dovuta in Italia, se applicabile, richiede una verifica separata.',
        },
        en: {
          method: 'How the 2026 examples were calculated',
          basis: 'The examples compare net pay estimates from the simulator using the 2026 Ticino rates. They help explain the historical scenarios and the deductions they start from. For a 2027 payslip, use that year’s tables and the group specified by the canton.',
          use: 'How to check your code',
          check: 'Start with your residence and how often you return home, then check your household circumstances in the table for your group. If anything changes, give your employer the updated details and check the code on your next payslip.',
          limits: 'Limits of the estimates',
          estimate: 'The examples depend on assumptions about pay, contributions, exchange rates and household circumstances. The letter on the payslip identifies a Swiss table. Any tax due in Italy requires a separate check.',
        },
        de: {
          method: 'Berechnung der Beispiele für 2026',
          basis: 'Die Beispiele vergleichen geschätzte Nettolöhne aus dem Rechner mit den Tessiner Tarifen 2026. Sie erläutern die früheren Szenarien und die zugrunde liegenden Abzüge. Für eine Lohnabrechnung von 2027 gelten die Tabellen dieses Jahres und die vom Kanton bestimmte Tarifgruppe.',
          use: 'So prüfen Sie den Tarifcode',
          check: 'Prüfen Sie zuerst den Wohnsitz und die Häufigkeit der Heimkehr, dann die familiäre Situation in der Tabelle Ihrer Tarifgruppe. Melden Sie Änderungen dem Arbeitgeber und kontrollieren Sie den Code auf der nächsten Lohnabrechnung.',
          limits: 'Grenzen der Schätzungen',
          estimate: 'Die Beispiele beruhen auf Annahmen zu Lohn, Beiträgen, Wechselkurs und persönlicher Situation. Der Buchstabe auf der Abrechnung bezeichnet eine Schweizer Tabelle. Eine allfällige Steuer in Italien ist gesondert zu prüfen.',
        },
        fr: {
          method: 'Méthode des exemples de 2026',
          basis: 'Les exemples comparent des estimations de salaire net calculées avec les barèmes tessinois de 2026. Ils éclairent les scénarios historiques et les retenues prises en compte. Pour une fiche de salaire de 2027, consultez les barèmes de cette année et le groupe indiqué par le canton.',
          use: 'Comment vérifier votre code',
          check: 'Commencez par le lieu de résidence et la fréquence des retours, puis vérifiez votre situation familiale dans le barème de votre groupe. Signalez tout changement à votre employeur et vérifiez le code de la prochaine fiche de salaire.',
          limits: 'Limites des estimations',
          estimate: 'Les exemples reposent sur des hypothèses de salaire, de cotisations, de taux de change et de situation personnelle. La lettre sur la fiche de salaire désigne un barème suisse. L’impôt éventuellement dû en Italie doit être vérifié séparément.',
        },
      }[locale];
      return `<section class="methodology-block">
        <h2>${copy.method}</h2><p>${copy.basis}</p>
        <h2>${copy.use}</h2><p>${copy.check}</p>
        <h2>${copy.limits}</h2><p>${copy.estimate}</p>
      </section>`;
    }
    if (locale === 'it') {
      return `<section class="methodology-block">
        <h2>Metodologia di calcolo</h2>
        <p>I numeri presentati in <em>${articleTitle}</em> derivano dal motore di simulazione di Frontaliere Ticino, lo stesso che alimenta il <a href="${calcUrl}">calcolatore stipendio netto</a>. Per ogni scenario applichiamo le aliquote dell'imposta alla fonte 2026 pubblicate dal Cantone Ticino, le aliquote IRPEF italiane vigenti, i contributi AVS/AI/IPG (5.3 %), LPP (deduzione coordinata, contributo medio 7 %) e LAINP (0.7 % a carico lavoratore). Sul lato italiano, i "vecchi" frontalieri residenti entro 20 km, in regime transitorio, sono tassati soltanto in Svizzera; per i "nuovi" calcoliamo l'IRPEF con la franchigia di 10 000 €, il credito per l'imposta pagata in Svizzera e le addizionali regionale e comunale con un'aliquota media. Entro 20 km dalla frontiera il nuovo frontaliere ha in Svizzera una ritenuta pari all'80 % di quella ordinaria; chi risiede oltre i 20 km paga la ritenuta ordinaria.</p>
        <h2>Come usare questo articolo</h2>
        <p>Tre passaggi pratici per applicare i contenuti al tuo caso: (1) leggi la sezione introduttiva per capire la regola fiscale alla base, (2) confronta gli scenari numerici qui sotto con la tua situazione personale, (3) apri il <a href="${calcUrl}">calcolatore</a> e inserisci i tuoi dati reali — età, stato civile, figli, comune di residenza, lordo annuale — per ottenere la cifra netta esatta. Il calcolatore chiama lo stesso motore di questo articolo, quindi i risultati sono coerenti.</p>
        <h2>Limiti e variabili di contesto</h2>
        <p>I valori in questo articolo sono indicativi e basati su un mese standard. Variabili che possono spostare significativamente il netto includono: tredicesima e quattordicesima, premi di produzione tassati separatamente, riscatti del secondo pilastro, agevolazioni per nuclei mono-reddito, pensionamento parziale. Per il calcolo definitivo prima della firma di un contratto svizzero ti consigliamo di simulare anche con il <a href="${calcUrl}">calcolatore</a> di Frontaliere Ticino e di confrontare con il tuo commercialista italiano.</p>
      </section>`;
    }
    if (locale === 'en') {
      return `<section class="methodology-block">
        <h2>Calculation methodology</h2>
        <p>The figures in <em>${articleTitle}</em> come from Frontaliere Ticino's simulation engine — the same one powering the <a href="${calcUrl}">net-salary calculator</a>. Each scenario applies the 2026 Ticino withholding tax brackets, current Italian IRPEF rates, Swiss social contributions (AVS/AI/IPG 5.3 %, LPP coordinated deduction with 7 % average employee share, LAINP 0.7 % employee share). On the Italian side, "old" cross-border workers living within 20 km, under the transitional regime, are taxed only in Switzerland; for "new" ones we compute IRPEF with the €10 000 allowance, a credit for Swiss tax paid and the regional and municipal surtaxes at an average rate. Within 20 km of the border a new worker's Swiss withholding is 80 % of the ordinary amount; residents beyond 20 km pay the ordinary rate.</p>
        <h2>How to use this article</h2>
        <p>Three practical steps: (1) read the opening section to understand the tax rule at play, (2) compare the numeric scenarios below with your personal situation, (3) open the <a href="${calcUrl}">calculator</a> and enter your real data — age, marital status, dependents, municipality of residence, gross annual salary — for an exact net figure. The calculator runs the same engine as this article, so the results stay consistent.</p>
        <h2>Limits and contextual variables</h2>
        <p>The numbers in this article are indicative and based on a standard month. Variables that can meaningfully shift the net include: 13th- and 14th-month payments, productivity bonuses taxed separately, second-pillar buy-ins, single-earner household reliefs, phased retirement. Before signing a Swiss contract simulate with Frontaliere Ticino's <a href="${calcUrl}">calculator</a> and cross-check with your Italian tax advisor.</p>
      </section>`;
    }
    if (locale === 'de') {
      return `<section class="methodology-block">
        <h2>Berechnungsmethodik</h2>
        <p>Die Zahlen in <em>${articleTitle}</em> stammen aus der Simulations-Engine von Frontaliere Ticino — derselben, die den <a href="${calcUrl}">Nettogehalts-Rechner</a> antreibt. Für jedes Szenario gelten die Quellensteuer-Tarife Tessin 2026, die geltenden italienischen IRPEF-Sätze sowie die Schweizer Sozialbeiträge (AHV/IV/EO 5.3 %, BVG koordinierter Lohn mit durchschnittlich 7 % Arbeitnehmeranteil, NBUV 0.7 % Arbeitnehmer). Auf italienischer Seite werden "alte" Grenzgänger mit Wohnsitz innerhalb von 20 km in der Übergangsregelung nur in der Schweiz besteuert; für "neue" berechnen wir die IRPEF mit dem Freibetrag von 10 000 €, der Anrechnung der in der Schweiz bezahlten Steuer und den regionalen und kommunalen Zusatzsteuern zu einem Durchschnittssatz. Innerhalb von 20 km zur Grenze beträgt die Schweizer Quellensteuer für neue Grenzgänger 80 % des ordentlichen Tarifs; wer weiter als 20 km entfernt wohnt, zahlt den ordentlichen Tarif.</p>
        <h2>So nutzen Sie diesen Artikel</h2>
        <p>Drei praktische Schritte: (1) lesen Sie den Einleitungsabschnitt, um die zugrunde liegende Steuerregel zu verstehen, (2) vergleichen Sie die Zahlenszenarien unten mit Ihrer persönlichen Situation, (3) öffnen Sie den <a href="${calcUrl}">Rechner</a> und geben Sie Ihre echten Daten ein — Alter, Zivilstand, Kinder, Wohngemeinde, Bruttojahreslohn — für die exakte Nettozahl. Der Rechner verwendet dieselbe Engine wie dieser Artikel, die Ergebnisse bleiben konsistent.</p>
        <h2>Grenzen und Kontextvariablen</h2>
        <p>Die Zahlen sind indikativ und beruhen auf einem Standardmonat. Variablen, die das Netto merklich verschieben können: 13. und 14. Monatslohn, separat besteuerte Produktivitätsboni, Einkäufe in die zweite Säule, Vergünstigungen für Einverdienerhaushalte, Teilpensionierung. Vor Unterzeichnung eines Schweizer Vertrags empfehlen wir die Simulation mit dem <a href="${calcUrl}">Rechner</a> von Frontaliere Ticino plus Abgleich mit Ihrem italienischen Steuerberater.</p>
      </section>`;
    }
    return `<section class="methodology-block">
        <h2>Méthodologie de calcul</h2>
        <p>Les chiffres dans <em>${articleTitle}</em> proviennent du moteur de simulation de Frontaliere Ticino — le même qui alimente le <a href="${calcUrl}">calculateur de salaire net</a>. Chaque scénario applique les barèmes 2026 de l'impôt à la source du Tessin, les taux IRPEF italiens en vigueur ainsi que les cotisations sociales suisses (AVS/AI/APG 5.3 %, LPP avec déduction coordonnée et part moyenne employé de 7 %, LAANP 0.7 % salarié). Côté italien, les "anciens" frontaliers résidant à moins de 20 km, au régime transitoire, sont imposés uniquement en Suisse ; pour les "nouveaux", nous calculons l'IRPEF avec la franchise de 10 000 €, le crédit pour l'impôt payé en Suisse et les majorations régionale et communale à un taux moyen. À moins de 20 km de la frontière, la retenue suisse d'un nouveau frontalier est égale à 80 % de la retenue ordinaire ; au-delà de 20 km, le barème ordinaire s'applique.</p>
        <h2>Comment utiliser cet article</h2>
        <p>Trois étapes pratiques : (1) lire la section d'introduction pour comprendre la règle fiscale, (2) comparer les scénarios chiffrés avec votre situation personnelle, (3) ouvrir le <a href="${calcUrl}">calculateur</a> et saisir vos données réelles — âge, état civil, personnes à charge, commune de résidence, salaire brut annuel — pour le net exact. Le calculateur utilise le même moteur que cet article, les résultats restent cohérents.</p>
        <h2>Limites et variables contextuelles</h2>
        <p>Les chiffres sont indicatifs et basés sur un mois standard. Variables susceptibles de modifier sensiblement le net : 13e et 14e mois, primes de productivité imposées séparément, rachats dans le deuxième pilier, réductions pour foyers mono-revenu, retraite partielle. Avant la signature d'un contrat suisse, simulez avec le <a href="${calcUrl}">calculateur</a> de Frontaliere Ticino puis comparez avec votre fiscaliste italien.</p>
      </section>`;
  })();

  const sectionLabels: Record<Locale, { scenarios: string; calculator: string; openCalculator: string }> = {
    it: { scenarios: 'Confronta i casi di esempio', calculator: 'Calcola il tuo stipendio netto personalizzato', openCalculator: 'Apri il calcolatore' },
    en: { scenarios: 'Compare example cases', calculator: 'Calculate your personalized net salary', openCalculator: 'Open calculator' },
    de: { scenarios: 'Beispielfälle vergleichen', calculator: 'Berechnen Sie Ihr persönliches Nettogehalt', openCalculator: 'Rechner öffnen' },
    fr: { scenarios: 'Comparer les exemples', calculator: 'Calculez votre salaire net personnalisé', openCalculator: 'Ouvrir le calculateur' },
  };
  const sectionCopy = sectionLabels[locale];
  const scenarioSection = related.length && !isDistanceGuide
    ? `<section class="guide-dossier-compare"><h2>${isStatusGuide ? STATUS_GUIDE_COPY[locale].scenarios : sectionCopy.scenarios}${isWithholdingCodeGuide ? ' · 2026' : ''}</h2>${scenarioGrid(related, locale)}</section>`
    : '';
  const articleContent = `
        ${fiscallyReviewed ? fiscalReviewLineHtml(locale) : ''}
        ${isWithholdingCodeGuide || isStatusGuide ? articleBodyHtml + scenarioSection : scenarioSection + articleBodyHtml}
        ${methodologyBlock}
        <div class="ad-unit">${adSlotHtml('ARTICLE_INLINE_MOBILE')}</div>
        <div class="cta-box">
          <p>${sectionCopy.calculator}</p>
          <a href="${LOCALE_CALC_PREFIX[locale]}/">${sectionCopy.openCalculator} &rarr;</a>
        </div>
        <div class="faq-section">
          <h2>${locale === 'it' ? 'Domande frequenti' : locale === 'de' ? 'Häufige Fragen' : locale === 'fr' ? 'Questions fréquentes' : 'FAQ'}</h2>
          ${faqs.map(f => `<div class="faq-item"><div class="faq-q">${f.q}</div><div class="faq-a">${f.a}</div></div>`).join('\n')}
        </div>
        ${renderAuthoritativeSourcesHtml(locale)}
        <div class="ad-unit">${adSlotHtml('ARTICLE_END_MULTIPLEX')}</div>`;
  const preparedArticle = prepareGuideDossierContent(articleContent, locale as GuideDossierLocale);
  const tocHtml = isDistanceGuide
    ? preparedArticle.tocHtml.replace('<ul>', `<ul><li><a href="#distance-comparison-title">${DISTANCE_COMPARISON_COPY[locale].tocLabel}</a></li>`)
    : preparedArticle.tocHtml;
  const pageBody = `<article class="salary-hub-article guide-dossier-page">
    <div class="hub-grid">
      <div class="content">
        ${renderGuideDossierHero({
          title: h1Display,
          description,
          visual,
          locale,
          action: { href: `${LOCALE_CALC_PREFIX[locale]}/`, label: sectionCopy.openCalculator },
        })}
        ${distanceComparisonHtml}
        ${tocHtml}
        <div class="guide-dossier-copy">${preparedArticle.html}</div>
      </div>
    </div>
  </article>`;

  return buildSeoPageHtml({
    locale,
    title: buildTitleWithBrand(title),
    description,
    canonicalUrl,
    hreflangHtml,
    ogType: 'article',
    ogImage: `${BASE_URL}${visual.src}`,
    ogImageWidth: visual.width,
    ogImageHeight: visual.height,
    ogImageType: 'image/jpeg',
    ogImageAlt: visual.alt[locale],
    jsonLdScripts: [articleSchema, faqSchema, breadcrumbSchema],
    bodyHtml: pageBody,
    distDir,
    hubChrome: { hubKey: 'guida', activeSubTab: 'first-day' },
  });
}
