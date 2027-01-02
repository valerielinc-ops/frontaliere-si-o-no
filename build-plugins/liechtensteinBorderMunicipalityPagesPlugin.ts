/**
 * Per-municipality LIECHTENSTEIN border pages (issue #4884, third of the
 * FR/DE/LI rollout after France #4545/#4878 and Germany #4882).
 *
 * Emits, for every Liechtenstein Gemeinde ABOVE the population floor
 * (data/liechtenstein-municipalities.json, 8 of 11), a page:
 *
 *   /vivere-in-liechtenstein-lavorare-in-svizzera/{slug}/  (it, + 3 locale prefixes)
 *   "Vivere a {Gemeinde} (Liechtenstein) e lavorare in Svizzera"
 *
 * Reuses data/liechtensteinCorridorContent.ts's `LIECHTENSTEIN_CONTENT` for
 * every substantive corridor fact (hub title/lede, per-comune title, the
 * hub's 5-entry FAQ — including its treaty-mechanism, 45-day threshold,
 * customs-union, AVS/AI and MANDATORY flow-inversion-disclosure answers)
 * rather than rewriting that copy here, per the issue brief. Detail pages
 * link to the hub FAQ instead of duplicating the same five answers eight
 * times. Only page chrome (meta description, tile labels, hub grouping,
 * breadcrumb, the H1 regime-suffix, the title-cascade's mid/short rungs,
 * and the per-comune lede's first sentence) is authored in this file — and
 * that lede's flow-inversion sentence still reads the live
 * `LIECHTENSTEIN_COMMUTING_CONTEXT` numbers rather than duplicating any
 * hand-authored string, so it cannot silently drift out of sync with the
 * content module's own hubLede.
 *
 * Unlike France (per-canton REGIME_TAX amount) and Germany (uniform
 * Quellensteuer RATE), this corridor has no sourced numeric annual tax
 * figure at all — only the qualitative Art. 15 cpv. 4 treaty rule (exclusive
 * taxation in the state of residence for genuine daily commuters). Tiles
 * therefore surface population + the sourced non-return/customs/monetary
 * facts (LIECHTENSTEIN_REGIME), never an invented CHF/EUR amount.
 *
 * Explicitly NOT modeled: the health-insurance Optionsrecht (unverified for
 * this corridor, secondary sources only — see liechtensteinBorderMunicipalityData.ts
 * header and liechtensteinCorridorContent.ts's own "NOT included" note).
 *
 * Municipalities BELOW the floor (3 of 11) get a noindex,follow bridge at
 * the SAME URL (never a silent skip — AGENTS.md § Static SEO Pages), paired
 * with the self-map in build-plugins/searchConsoleCompat.ts.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { WriteCollector } from './batchWrite';
import { CALC_HREF } from './shared/calcHref';
import { renderNearestComparison } from './shared/nearestMunicipalityComparison';
import { buildPeerProse, rankPeerRows } from './shared/peerCohortComparison';
import { formatSourceAttribution } from './shared/authoritativeSources';
import { CALCULATOR_REGIME_SCOPE_NOTICE, CALCULATOR_REGIME_SCOPE_TAG } from './shared/calculatorRegimeScope';
import { BASE_URL, countHtmlBodyWords, MIN_INDEXABLE_WORDS } from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { endOfContentMultiplexHtml } from './lib/adSlotHtml';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { resolveLiechtensteinBorderMunicipalitiesFlushed } from './shared/buildSignals';
import { composePlaceTitle, TITLE_MAX_CHARS } from './shared/titleSuffix';
import { differentiateH1FromTitle } from './shared/seoContentTokens';
import { MUNICIPALITY_NOINDEX_BRIDGE_MARKER } from './shared/municipalityNoindexBridgeMarker.mjs';
import {
  LIECHTENSTEIN_CONTENT,
  type LiechtensteinLocaleContent,
} from '../data/liechtensteinCorridorContent';
import {
  LIECHTENSTEIN_LOCALES,
  LIECHTENSTEIN_ABOVE_FLOOR,
  LIECHTENSTEIN_BELOW_FLOOR,
  LIECHTENSTEIN_HUB_PATH,
  LIECHTENSTEIN_REGIME,
  LIECHTENSTEIN_COMMUTING_CONTEXT,
  liechtensteinMunicipalityPathFor,
  type LiechtensteinLocale,
  type LiechtensteinBorderMunicipality,
} from './liechtensteinBorderMunicipalityData';

const OG_LOCALE: Record<LiechtensteinLocale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

const SITEMAP_NAME = 'sitemap-comuni-liechtenstein.xml';

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * The inverted-commuting disclosure is mandatory on every page of this
 * corridor: the dominant flow is CH->FL (14'891 vs 2'426 in 2023, ~6:1), the
 * opposite of what the "living abroad, working in Switzerland" template
 * implies. A reader must be able to tell which of the two groups they are in.
 *
 * This used to read `faq[faq.length - 1]`, i.e. it depended on the disclosure
 * happening to sit last in the array. Reordering the FAQ — an edit nobody would
 * think twice about — would have swapped the accent box for an unrelated answer
 * silently, with every test still green. Keyed lookup, and a hard failure if the
 * marked entry disappears, so the guarantee can't erode by accident.
 */
function commutingDisclosure(content: LiechtensteinLocaleContent): string {
  const entry = content.faq.find((f) => f.kind === 'commuting-direction');
  if (!entry) {
    throw new Error(
      'liechtenstein: no FAQ entry marked `kind: "commuting-direction"` — the mandatory ' +
        'inverted-commuting disclosure would silently vanish from the page. Restore the marker ' +
        'in data/liechtensteinCorridorContent.ts instead of removing this check.',
    );
  }
  return entry.answer;
}

function intlLang(locale: LiechtensteinLocale): string {
  return locale === 'it' ? 'it-IT' : locale === 'de' ? 'de-DE' : locale === 'fr' ? 'fr-FR' : 'en-US';
}
function intFmt(n: number, locale: LiechtensteinLocale): string {
  return new Intl.NumberFormat(intlLang(locale), { maximumFractionDigits: 0 }).format(n);
}

function areaFmt(n: number, locale: LiechtensteinLocale): string {
  return `${new Intl.NumberFormat(intlLang(locale), {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  }).format(n)} km²`;
}

function joinPlaceNames(names: string[], locale: LiechtensteinLocale): string {
  if (names.length <= 1) return names[0] ?? '';
  const conjunction = locale === 'it' ? ' e ' : locale === 'de' ? ' und ' : locale === 'fr' ? ' et ' : ' and ';
  return `${names.slice(0, -1).join(', ')}${conjunction}${names[names.length - 1]}`;
}

/** Swiss-apostrophe grouping for the corridor's commuting-flow numbers —
 *  same deterministic grouper the content module uses, so a 4-digit and a
 *  5-digit figure never appear inconsistently grouped in the same sentence
 *  (see liechtensteinCorridorContent.ts header for the toLocaleString bug
 *  this works around). */
function groupThousands(value: number): string {
  return Math.trunc(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}

const NON_RETURN_DAYS = LIECHTENSTEIN_REGIME.nonReturnThresholdDaysPerYear;
const CUSTOMS_UNION_SINCE = LIECHTENSTEIN_REGIME.customsUnionSince;
const MONETARY_UNION_SINCE = LIECHTENSTEIN_REGIME.monetaryUnionSince;
const CH_TO_LI = groupThousands(LIECHTENSTEIN_COMMUTING_CONTEXT.chToLi);
const LI_TO_CH = groupThousands(LIECHTENSTEIN_COMMUTING_CONTEXT.liToCh);
const FLOW_RATIO = LIECHTENSTEIN_COMMUTING_CONTEXT.ratio;
const FLOW_YEAR = LIECHTENSTEIN_COMMUTING_CONTEXT.year;

// ── Localized page chrome (facts themselves come from LIECHTENSTEIN_CONTENT) ──

interface Copy {
  role: string;
  updated: string;
  home: string;
  hubLabel: string;
  h1: (n: string) => string;
  /** Rung 1 of the <title> cascade — literally LIECHTENSTEIN_CONTENT's own
   *  municipalityTitle(), the required reuse target. */
  titleMid: (n: string) => string;
  titleShort: (n: string) => string;
  desc: (n: string) => string;
  /** Per-comune lede, first sentence authored here + a flow-inversion
   *  sentence built from the live CTX numbers (never a hard-coded copy of
   *  the content module's own hubLede string). */
  lede: (n: string) => string;
  tilePop: string;
  tilePopYear: string;
  tileNonReturn: string;
  tileCustoms: string;
  crossTitle: string;
  calcLink: string;
  /** Column headers and prose labels of the nearest-comune comparison block. */
  colPopulation: string;
  colArea: string;
  colElevation: string;
  colDensity: string;
  spreadComparison: string;
  comparisonPeerNoun: string;
  populationMetric: string;
  areaMetric: string;
  elevationMetric: string;
  densityMetric: string;
  densityUnit: string;
  comparisonSource: string;
  regionSummary: (name: string, region: string, peers: string) => string;
  geographySummary: (name: string, nearest: string, farthest: string) => string;
  nearestAreaComparison: (nearest: string, current: string, nearestIsSmaller: boolean) => string;
  nearestDensityComparison: (nearest: string, current: string, nearestIsLower: boolean) => string;
  faqTitle: string;
  faqLinkText: string;
  disclaimer: string;
  bridgeLede: (n: string) => string;
}

const COPY: Record<LiechtensteinLocale, Copy> = {
  it: {
    role: 'Guida frontalieri',
    updated: 'Aggiornato',
    home: 'Home',
    hubLabel: 'Vivere in Liechtenstein e lavorare in Svizzera',
    h1: (n) => `${LIECHTENSTEIN_CONTENT.it.municipalityTitle(n)}: tassazione nello Stato di residenza`,
    titleMid: (n) => `${n}: vivere in Liechtenstein, lavorare in CH`,
    titleShort: (n) => `Vivere a ${n} (LI)`,
    desc: (n) =>
      `Tassazione nello Stato di residenza (art. 15 cpv. 4), soglia dei ${NON_RETURN_DAYS} giorni di non rientro e flusso dominante invertito del corridoio per chi vive a ${n} e lavora in Svizzera.`,
    lede: (n) =>
      `${n} è uno degli 11 comuni del Liechtenstein: chi vi risiede e lavora in Svizzera come vero frontaliere giornaliero è tassato esclusivamente nello Stato di residenza (art. 15 cpv. 4 CDI CH-LI), a condizione di non superare ${NON_RETURN_DAYS} giorni lavorativi di non rientro all'anno. ` +
      `Attenzione: il flusso dominante di questo corridoio va nella direzione opposta — nel ${FLOW_YEAR} erano ${CH_TO_LI} le persone Svizzera → Liechtenstein contro ${LI_TO_CH} in questa direzione (${FLOW_RATIO}); questa guida copre il flusso minoritario, coerente con il pubblico del sito.`,
    tilePop: 'Popolazione',
    tilePopYear: 'Anno dato',
    tileNonReturn: 'Soglia non rientro',
    tileCustoms: 'Unione doganale dal',
    crossTitle: 'Approfondimenti utili',
    calcLink: 'Calcola il tuo stipendio netto',
    colPopulation: 'Abitanti',
    colArea: 'Superficie',
    colElevation: 'Quota',
    colDensity: 'Densità 2020',
    spreadComparison: 'la popolazione',
    comparisonPeerNoun: 'comuni',
    populationMetric: 'popolazione',
    areaMetric: 'superficie comunale',
    elevationMetric: 'quota del centro comunale',
    densityMetric: 'densità abitativa 2020',
    densityUnit: 'ab./km²',
    comparisonSource:
      'Popolazione, superficie, quota e densità 2020 dai dati comunali ufficiali del Liechtenstein (Amt für Statistik / Amt für Bau und Infrastruktur).',
    regionSummary: (name, region, peers) =>
      `${name} fa parte dell'${region}: tra i comuni sopra soglia, nella stessa regione si trovano anche ${peers}.`,
    geographySummary: (name, nearest, farthest) =>
      `Il comune sopra soglia più vicino a ${name} è ${nearest}; tra quelli confrontati, il più lontano è ${farthest}.`,
    nearestAreaComparison: (nearest, current, nearestIsSmaller) =>
      `${nearest} ha una superficie ${nearestIsSmaller ? 'minore' : 'maggiore'} di quella di ${current}.`,
    nearestDensityComparison: (nearest, current, nearestIsLower) =>
      `${nearest} ha una densità abitativa ${nearestIsLower ? 'più bassa' : 'più alta'} di quella di ${current}.`,
    faqTitle: 'Domande frequenti',
    faqLinkText: 'Le risposte comuni sul corridoio sono raccolte nella pagina generale:',
    disclaimer:
      'Stime a scopo orientativo. Verifica sempre con un consulente fiscale o le autorità competenti prima di decidere.',
    bridgeLede: (n) =>
      `${n} è un comune del Liechtenstein ma è sotto la soglia di popolazione: la guida dedicata non è ancora pubblicata. Usa il calcolatore o esplora i comuni principali del Principato.`,
  },
  en: {
    role: 'Cross-border guide',
    updated: 'Updated',
    home: 'Home',
    hubLabel: 'Living in Liechtenstein, working in Switzerland',
    h1: (n) => `${LIECHTENSTEIN_CONTENT.en.municipalityTitle(n)}: taxed in your state of residence`,
    titleMid: (n) => `${n}: living in Liechtenstein, working in CH`,
    titleShort: (n) => `Living in ${n} (LI)`,
    desc: (n) =>
      `Taxed in your state of residence (art. 15 para 4), the ${NON_RETURN_DAYS}-day non-return threshold, and this corridor's inverted dominant flow for residents of ${n} working in Switzerland.`,
    lede: (n) =>
      `${n} is one of Liechtenstein's 11 municipalities: residents who work in Switzerland as genuine daily commuters are taxed exclusively in their state of residence (art. 15 para 4 CH-LI treaty), provided they don't exceed ${NON_RETURN_DAYS} non-return working days per year. ` +
      `Note: this corridor's dominant flow runs the other way — in ${FLOW_YEAR}, ${CH_TO_LI} people commuted Switzerland → Liechtenstein versus ${LI_TO_CH} in this direction (${FLOW_RATIO}); this guide covers the minority flow, consistent with this site's audience.`,
    tilePop: 'Population',
    tilePopYear: 'Data year',
    tileNonReturn: 'Non-return threshold',
    tileCustoms: 'Customs union since',
    crossTitle: 'Useful reading',
    calcLink: 'Calculate your net salary',
    colPopulation: 'Population',
    colArea: 'Area',
    colElevation: 'Elevation',
    colDensity: 'Density 2020',
    spreadComparison: 'the population',
    comparisonPeerNoun: 'municipalities',
    populationMetric: 'population',
    areaMetric: 'municipal area',
    elevationMetric: 'municipal-centre elevation',
    densityMetric: '2020 population density',
    densityUnit: 'people/km²',
    comparisonSource:
      'Population, area, elevation and 2020 density from official Liechtenstein municipal data (Amt für Statistik / Amt für Bau und Infrastruktur).',
    regionSummary: (name, region, peers) =>
      `${name} is in ${region}; the above-floor municipalities in the same region are also ${peers}.`,
    geographySummary: (name, nearest, farthest) =>
      `The closest above-floor municipality to ${name} is ${nearest}; among those compared, the farthest is ${farthest}.`,
    nearestAreaComparison: (nearest, current, nearestIsSmaller) =>
      `${nearest} has a ${nearestIsSmaller ? 'smaller' : 'larger'} area than ${current}.`,
    nearestDensityComparison: (nearest, current, nearestIsLower) =>
      `${nearest} has ${nearestIsLower ? 'lower' : 'higher'} population density than ${current}.`,
    faqTitle: 'FAQ',
    faqLinkText: 'The corridor-wide answers are collected on the overview page:',
    disclaimer: 'Estimates for guidance only. Always check with a tax adviser or the competent authorities before deciding.',
    bridgeLede: (n) =>
      `${n} is a Liechtenstein municipality but below the population floor, so its dedicated guide is not published yet. Use the calculator or explore the Principality's main municipalities.`,
  },
  de: {
    role: 'Grenzgänger-Ratgeber',
    updated: 'Aktualisiert',
    home: 'Startseite',
    hubLabel: 'In Liechtenstein leben, in der Schweiz arbeiten',
    h1: (n) => `${LIECHTENSTEIN_CONTENT.de.municipalityTitle(n)}: Besteuerung im Wohnsitzstaat`,
    titleMid: (n) => `${n}: Wohnen in Liechtenstein, Arbeiten in CH`,
    titleShort: (n) => `Wohnen in ${n} (LI)`,
    desc: (n) =>
      `Besteuerung im Wohnsitzstaat (Art. 15 Abs. 4), die ${NON_RETURN_DAYS}-Tage-Nichtrückkehrschwelle und die umgekehrte Hauptrichtung dieses Korridors für Einwohner von ${n}, die in der Schweiz arbeiten.`,
    lede: (n) =>
      `${n} ist eine von 11 Gemeinden Liechtensteins: Wer hier wohnt und als echter Tagesgrenzgänger in der Schweiz arbeitet, wird ausschliesslich im Wohnsitzstaat besteuert (Art. 15 Abs. 4 DBA CH-LI), sofern nicht mehr als ${NON_RETURN_DAYS} Nichtrückkehr-Arbeitstage pro Jahr anfallen. ` +
      `Wichtig: Die Hauptrichtung dieses Korridors verläuft umgekehrt — ${FLOW_YEAR} pendelten ${CH_TO_LI} Personen Schweiz → Liechtenstein, gegenüber ${LI_TO_CH} in dieser Richtung (${FLOW_RATIO}); dieser Ratgeber deckt die Minderheitsrichtung ab, passend zur Leserschaft dieser Seite.`,
    tilePop: 'Einwohner',
    tilePopYear: 'Datenjahr',
    tileNonReturn: 'Nichtrückkehrschwelle',
    tileCustoms: 'Zollunion seit',
    crossTitle: 'Nützliche Lektüre',
    calcLink: 'Nettolohn berechnen',
    colPopulation: 'Einwohner',
    colArea: 'Fläche',
    colElevation: 'Höhenlage',
    colDensity: 'Dichte 2020',
    spreadComparison: 'die Einwohnerzahl',
    comparisonPeerNoun: 'Gemeinden',
    populationMetric: 'Einwohnerzahl',
    areaMetric: 'Gemeindefläche',
    elevationMetric: 'Höhenlage des Gemeindezentrums',
    densityMetric: 'Bevölkerungsdichte 2020',
    densityUnit: 'Einw./km²',
    comparisonSource:
      'Einwohnerzahl, Fläche, Höhenlage und Dichte 2020 aus den offiziellen liechtensteinischen Gemeindedaten (Amt für Statistik / Amt für Bau und Infrastruktur).',
    regionSummary: (name, region, peers) =>
      `${name} gehört zum ${region}; zu den Gemeinden über der Schwelle in derselben Region gehören auch ${peers}.`,
    geographySummary: (name, nearest, farthest) =>
      `Die nächste Gemeinde über der Schwelle zu ${name} ist ${nearest}; unter den verglichenen Gemeinden ist ${farthest} am weitesten entfernt.`,
    nearestAreaComparison: (nearest, current, nearestIsSmaller) =>
      `${nearest} hat eine ${nearestIsSmaller ? 'kleinere' : 'grössere'} Fläche als ${current}.`,
    nearestDensityComparison: (nearest, current, nearestIsLower) =>
      `${nearest} hat eine ${nearestIsLower ? 'niedrigere' : 'höhere'} Bevölkerungsdichte als ${current}.`,
    faqTitle: 'Häufige Fragen',
    faqLinkText: 'Die gemeinsamen Antworten zum Korridor stehen auf der Übersichtsseite:',
    disclaimer: 'Schätzungen nur zur Orientierung. Immer mit einer Steuerberatung oder den zuständigen Behörden prüfen.',
    bridgeLede: (n) =>
      `${n} ist eine Gemeinde Liechtensteins, liegt aber unter der Bevölkerungsschwelle, daher ist der eigene Ratgeber noch nicht veröffentlicht. Nutzen Sie den Rechner oder erkunden Sie die grösseren Gemeinden des Fürstentums.`,
  },
  fr: {
    role: 'Guide frontalier',
    updated: 'Mis à jour',
    home: 'Accueil',
    hubLabel: 'Vivre au Liechtenstein, travailler en Suisse',
    h1: (n) => `${LIECHTENSTEIN_CONTENT.fr.municipalityTitle(n)} : imposition dans l'État de résidence`,
    titleMid: (n) => `${n} : vivre au Liechtenstein, travailler en CH`,
    titleShort: (n) => `Vivre à ${n} (LI)`,
    desc: (n) =>
      `Imposition dans l'État de résidence (art. 15 al. 4), seuil de ${NON_RETURN_DAYS} jours de non-retour et flux dominant inversé de ce corridor pour les habitants de ${n} qui travaillent en Suisse.`,
    lede: (n) =>
      `${n} est l'une des 11 communes du Liechtenstein : ses habitants qui travaillent en Suisse comme véritables frontaliers journaliers sont imposés exclusivement dans leur État de résidence (art. 15 al. 4 CDI CH-LI), à condition de ne pas dépasser ${NON_RETURN_DAYS} jours ouvrés de non-retour par an. ` +
      `Attention : le flux dominant de ce corridor va dans le sens inverse — en ${FLOW_YEAR}, ${CH_TO_LI} personnes faisaient le trajet Suisse → Liechtenstein contre ${LI_TO_CH} dans ce sens (${FLOW_RATIO}) ; ce guide couvre le flux minoritaire, cohérent avec le public de ce site.`,
    tilePop: 'Population',
    tilePopYear: 'Année des données',
    tileNonReturn: 'Seuil de non-retour',
    tileCustoms: 'Union douanière depuis',
    crossTitle: 'À lire aussi',
    calcLink: 'Calculez votre salaire net',
    colPopulation: 'Habitants',
    colArea: 'Superficie',
    colElevation: 'Altitude',
    colDensity: 'Densité 2020',
    spreadComparison: 'la population',
    comparisonPeerNoun: 'communes',
    populationMetric: 'population',
    areaMetric: 'superficie communale',
    elevationMetric: 'altitude du centre communal',
    densityMetric: 'densité de population 2020',
    densityUnit: 'hab./km²',
    comparisonSource:
      'Population, superficie, altitude et densité 2020 issues des données communales officielles du Liechtenstein (Amt für Statistik / Amt für Bau und Infrastruktur).',
    regionSummary: (name, region, peers) =>
      `${name} fait partie de l'${region} ; parmi les communes au-dessus du seuil, les communes voisines de la même région sont ${peers}.`,
    geographySummary: (name, nearest, farthest) =>
      `La commune au-dessus du seuil la plus proche de ${name} est ${nearest} ; parmi celles comparées, la plus éloignée est ${farthest}.`,
    nearestAreaComparison: (nearest, current, nearestIsSmaller) =>
      `${nearest} a une superficie ${nearestIsSmaller ? 'plus petite' : 'plus grande'} que celle de ${current}.`,
    nearestDensityComparison: (nearest, current, nearestIsLower) =>
      `${nearest} a une densité de population ${nearestIsLower ? 'plus faible' : 'plus élevée'} que celle de ${current}.`,
    faqTitle: 'Questions fréquentes',
    faqLinkText: 'Les réponses communes sur ce corridor sont réunies sur la page générale :',
    disclaimer: "Estimations à titre indicatif. Vérifiez toujours avec un conseiller fiscal ou les autorités compétentes avant de décider.",
    bridgeLede: (n) =>
      `${n} est une commune du Liechtenstein mais en dessous du seuil de population : son guide dédié n'est pas encore publié. Utilisez le calculateur ou explorez les principales communes de la Principauté.`,
  },
};


// ── hreflang / breadcrumb ───────────────────────────────────────

function hreflangFor(slug: string, locales: readonly LiechtensteinLocale[] = LIECHTENSTEIN_LOCALES): string {
  const lines = locales.map(
    (alt) => `    <link rel="alternate" hreflang="${alt}" href="${BASE_URL}${liechtensteinMunicipalityPathFor(alt, slug)}">`,
  );
  if (locales.includes('it')) {
    lines.push(`    <link rel="alternate" hreflang="x-default" href="${BASE_URL}${liechtensteinMunicipalityPathFor('it', slug)}">`);
  }
  return lines.join('\n');
}

function breadcrumbLd(locale: LiechtensteinLocale, name: string, canonicalUrl: string): string {
  return inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: COPY[locale].home, item: `${BASE_URL}/` },
      { '@type': 'ListItem', position: 2, name: COPY[locale].hubLabel, item: `${BASE_URL}${LIECHTENSTEIN_HUB_PATH[locale]}` },
      { '@type': 'ListItem', position: 3, name, item: canonicalUrl },
    ],
  });
}

// ── Page renderers ──────────────────────────────────────────────

/**
 * The comparison block that used to be a flat link grid.
 *
 * Before (issue #5002): every one of the 11 pages listed all the OTHER
 * comuni, in dataset order, with nothing but their names — so the block was
 * byte-identical across the family modulo the omitted self, and the family
 * measured a median Information Gain of 0,0 % on 2026-08-24 (8 of 8 sampled
 * pages contributing nothing their siblings did not already carry).
 *
 * After: the nearest comuni carry population, area, elevation and 2020
 * density, plus ranked prose placing THIS comune inside the full group. These
 * are sourced municipal facts, not invented commuting figures: the whole
 * principality is inside one commuting basin and the dataset has no per-comune
 * commuting count. The detail page keeps the corridor FAQ on the hub and links
 * to it, so identical treaty copy is not counted as page-specific payload.
 *
 * Renderer, determinism argument and shared copy: `nearestMunicipalityComparison`.
 */
function renderRelated(locale: LiechtensteinLocale, current: LiechtensteinBorderMunicipality): string {
  const c = COPY[locale];
  return renderNearestComparison<LiechtensteinBorderMunicipality>({
    locale,
    current,
    pool: LIECHTENSTEIN_ABOVE_FLOOR,
    hrefFor: (m) => liechtensteinMunicipalityPathFor(locale, m.slug),
    keyOf: (m) => m.slug,
    columns: [
      {
        header: c.colPopulation,
        value: (m) => intFmt(m.population, locale),
        numeric: (m) => m.population,
        formatNumeric: (value) => intFmt(value, locale),
        spreadLabel: c.spreadComparison,
      },
      {
        header: c.colArea,
        value: (m) => areaFmt(m.areaKm2, locale),
      },
      {
        header: c.colElevation,
        value: (m) => `${intFmt(m.elevationM, locale)} m`,
      },
      {
        header: c.colDensity,
        value: (m) => `${intFmt(m.populationDensity2020, locale)} ${c.densityUnit}`,
      },
    ],
    sourceNote: c.comparisonSource,
    extraProse: ({ current: self, neighbours }) => {
      const proseFor = (
        key: 'population' | 'areaKm2' | 'elevationM' | 'populationDensity2020',
        metricLabel: string,
        formatValue: (value: number, valueLocale: LiechtensteinLocale) => string,
      ): string[] =>
        buildPeerProse({
          locale,
          ranked: rankPeerRows(
            LIECHTENSTEIN_ABOVE_FLOOR.map((place) => ({
              key: place.slug,
              name: place.name,
              value: place[key],
            })),
            true,
          ),
          currentKey: self.slug,
          labels: { heading: '', metricLabel, peerNoun: c.comparisonPeerNoun },
          formatValue,
          higherIsBetter: true,
        });

      const sameRegionPeers = LIECHTENSTEIN_ABOVE_FLOOR
        .filter((place) => place.slug !== self.slug && place.region === self.region)
        .map((place) => place.name);
      const nearest = neighbours[0].place;
      const farthestCompared = neighbours[neighbours.length - 1].place;

      return [
        ...proseFor('population', c.populationMetric, (value, valueLocale) => intFmt(value, valueLocale)),
        ...proseFor('areaKm2', c.areaMetric, (value, valueLocale) => areaFmt(value, valueLocale)),
        ...proseFor('elevationM', c.elevationMetric, (value, valueLocale) => `${intFmt(value, valueLocale)} m`),
        ...proseFor(
          'populationDensity2020',
          c.densityMetric,
          (value, valueLocale) => `${intFmt(value, valueLocale)} ${COPY[valueLocale].densityUnit}`,
        ),
        c.regionSummary(self.name, self.region, joinPlaceNames(sameRegionPeers, locale)),
        c.geographySummary(self.name, nearest.name, farthestCompared.name),
        c.nearestAreaComparison(nearest.name, self.name, nearest.areaKm2 < self.areaKm2),
        c.nearestDensityComparison(
          nearest.name,
          self.name,
          nearest.populationDensity2020 < self.populationDensity2020,
        ),
      ];
    },
  });
}

function renderFaqSection(locale: LiechtensteinLocale, faqTitle: string): string {
  const faq = LIECHTENSTEIN_CONTENT[locale].faq;
  const items = faq
    .map(
      (entry, i) =>
        `<details class="py-3"${i === 0 ? ' open' : ''}><summary class="cursor-pointer font-semibold text-heading">${esc(entry.question)}</summary><p class="mt-2 text-sm leading-6 text-body">${esc(entry.answer)}</p></details>`,
    )
    .join('');
  return `<section id="faq" class="mt-6 rounded-md border border-edge bg-surface p-5">
      <h2 class="text-xl font-bold text-heading">${esc(faqTitle)}</h2>
      <div class="mt-4 divide-y divide-edge">${items}</div>
    </section>`;
}

function renderFaqHubLink(locale: LiechtensteinLocale, faqTitle: string, faqLinkText: string): string {
  return `<section class="mt-6 rounded-md border border-edge bg-surface p-5">
      <h2 class="text-xl font-bold text-heading">${esc(faqTitle)}</h2>
      <p class="mt-2 text-sm leading-6 text-body">${esc(faqLinkText)} <a class="font-semibold text-link hover:text-link-hover" href="${LIECHTENSTEIN_HUB_PATH[locale]}#faq">${esc(COPY[locale].hubLabel)}</a></p>
    </section>`;
}

function faqLdFor(locale: LiechtensteinLocale): string {
  const faq = LIECHTENSTEIN_CONTENT[locale].faq;
  return inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faq.map((entry) => ({
      '@type': 'Question',
      name: entry.question,
      acceptedAnswer: { '@type': 'Answer', text: entry.answer },
    })),
  });
}

export function renderAboveFloorPage(params: {
  municipality: LiechtensteinBorderMunicipality;
  locale: LiechtensteinLocale;
  dateStamp: string;
  distDir: string;
}): { urlPath: string; html: string; wordCount: number } {
  const { municipality, locale, dateStamp, distDir } = params;
  const c = COPY[locale];
  const content = LIECHTENSTEIN_CONTENT[locale];
  const n = municipality.name;
  const canonicalPath = liechtensteinMunicipalityPathFor(locale, municipality.slug);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;

  const tile = (label: string, value: string) =>
    `<div class="rounded-md border border-edge bg-surface p-4">
        <dt class="text-xs font-semibold uppercase tracking-wide text-muted">${esc(label)}</dt>
        <dd class="mt-1 text-2xl font-bold text-heading">${esc(value)}</dd>
      </div>`;

  const body = `<div class="mx-auto max-w-4xl px-4 py-6 sm:px-6 lg:px-8">
    <nav class="mb-4 text-sm text-muted" aria-label="Breadcrumb">
      <a class="text-link hover:text-link-hover" href="/">${esc(c.home)}</a>
      <span class="mx-2">/</span>
      <a class="text-link hover:text-link-hover" href="${LIECHTENSTEIN_HUB_PATH[locale]}">${esc(c.hubLabel)}</a>
      <span class="mx-2">/</span>
      <span>${esc(n)}</span>
    </nav>

    <header class="rounded-md border border-edge bg-surface p-5 sm:p-7" data-speakable>
      <div class="flex flex-wrap items-center gap-2 text-sm">
        <span class="rounded-full border border-info-border bg-info-subtle px-3 py-1 font-semibold text-info">${esc(c.role)}</span>
      </div>
      <h1 class="mt-4 text-3xl font-bold leading-tight text-heading sm:text-4xl">${esc(c.h1(n))}</h1>
      <p class="mt-3 max-w-3xl text-base leading-7 text-body">${esc(c.lede(n))}</p>
      <p class="mt-3 text-sm text-muted">${esc(c.updated)}: <time datetime="${dateStamp}">${dateStamp}</time></p>
    </header>

    <dl class="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      ${tile(c.tilePop, intFmt(municipality.population, locale))}
      ${tile(c.tilePopYear, String(municipality.populationYear))}
      ${tile(c.tileNonReturn, `${NON_RETURN_DAYS}`)}
      ${tile(c.tileCustoms, String(CUSTOMS_UNION_SINCE))}
    </dl>

    <section class="mt-6 rounded-md border border-accent-border bg-accent-subtle p-5">
      <p class="text-sm leading-6 text-body">${esc(commutingDisclosure(content))}</p>
      <p class="mt-3 text-xs leading-5 text-muted">${esc(formatSourceAttribution(locale, LIECHTENSTEIN_REGIME.source))}</p>
    </section>

    <section class="mt-6 rounded-md border border-edge bg-surface p-5">
      <h2 class="text-xl font-bold text-heading">${esc(c.crossTitle)}</h2>
      <div class="mt-4 grid gap-3 sm:grid-cols-2">
        <a class="rounded-md border border-accent-border bg-accent-subtle p-4 text-sm font-semibold text-heading hover:border-accent-strong" href="${CALC_HREF[locale]}">${esc(c.calcLink)} <span class="font-normal text-muted">(${esc(CALCULATOR_REGIME_SCOPE_TAG[locale])})</span></a>
        <a class="rounded-md border border-edge bg-surface-raised p-4 text-sm font-semibold text-heading hover:border-accent-border" href="${LIECHTENSTEIN_HUB_PATH[locale]}">${esc(c.hubLabel)}</a>
      </div>
      <p class="mt-3 text-xs leading-5 text-muted">${esc(CALCULATOR_REGIME_SCOPE_NOTICE[locale])}</p>
    </section>

    ${renderRelated(locale, municipality)}

    ${renderFaqHubLink(locale, c.faqTitle, c.faqLinkText)}

    <p class="mt-6 text-xs leading-5 text-muted">${esc(c.disclaimer)}</p>
  </div>`;

  const wordCount = countHtmlBodyWords(body);
  const bodyWithAd = `${body}${endOfContentMultiplexHtml({ indexable: wordCount >= MIN_INDEXABLE_WORDS, contentHtml: body })}`;

  // Budget-aware, keyword-preserving cascade (composePlaceTitle) — three
  // rungs, longest-first (issue #4886): rung 1 reuses
  // LIECHTENSTEIN_CONTENT's own municipalityTitle() (the required reuse
  // target) → titleMid (name + role) → titleShort (still carries the core
  // "living in {name}" keyword per locale). The bare Gemeinde name is NEVER
  // a candidate.
  const titleCandidates = [content.municipalityTitle(n), c.titleMid(n), c.titleShort(n)];
  const html = buildSeoPageHtml({
    locale,
    title: composePlaceTitle(titleCandidates, TITLE_MAX_CHARS, (s) => esc(s).length),
    description: c.desc(n),
    canonicalUrl,
    robots: wordCount >= MIN_INDEXABLE_WORDS ? 'index,follow' : 'noindex,follow',
    ogLocale: OG_LOCALE[locale],
    hreflangHtml: hreflangFor(municipality.slug),
    jsonLdScripts: [breadcrumbLd(locale, n, canonicalUrl)],
    bodyHtml: bodyWithAd,
    distDir,
    skipMainWrap: true,
    hubChrome: { hubKey: 'vita', activeSubTab: 'living-ch' },
  });

  return { urlPath: canonicalPath, html, wordCount };
}

export function renderBridgePage(params: {
  municipality: LiechtensteinBorderMunicipality;
  locale: LiechtensteinLocale;
  distDir: string;
}): string {
  const { municipality, locale, distDir } = params;
  const c = COPY[locale];
  const content = LIECHTENSTEIN_CONTENT[locale];
  const n = municipality.name;
  const canonicalPath = liechtensteinMunicipalityPathFor(locale, municipality.slug);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;

  const body = `<main class="seo-static-content mx-auto max-w-[760px] px-5 pt-8 pb-14 text-body">
    <nav class="mb-4 text-sm text-muted" aria-label="Breadcrumb">
      <a class="text-link hover:text-link-hover" href="/">${esc(c.home)}</a>
      <span class="mx-2">/</span>
      <a class="text-link hover:text-link-hover" href="${LIECHTENSTEIN_HUB_PATH[locale]}">${esc(c.hubLabel)}</a>
      <span class="mx-2">/</span>
      <span>${esc(n)}</span>
    </nav>
    <h1 class="text-2xl font-bold text-heading mb-3">${esc(c.h1(n))}</h1>
    <p class="text-body mb-5 leading-6">${esc(c.bridgeLede(n))}</p>
    <ul class="space-y-2 list-none p-0 m-0">
      <li><a href="${CALC_HREF[locale]}" class="text-sm font-semibold text-link">${esc(c.calcLink)} →</a> <span class="text-xs text-muted">(${esc(CALCULATOR_REGIME_SCOPE_TAG[locale])})</span></li>
      <li><a href="${LIECHTENSTEIN_HUB_PATH[locale]}" class="text-sm font-semibold text-link">${esc(c.hubLabel)} →</a></li>
    </ul>
  </main>`;

  return buildSeoPageHtml({
    locale,
    title: content.municipalityTitle(n),
    description: c.desc(n),
    canonicalUrl,
    robots: 'noindex,follow',
    extraHeadHtml: MUNICIPALITY_NOINDEX_BRIDGE_MARKER,
    ogLocale: OG_LOCALE[locale],
    hreflangHtml: hreflangFor(municipality.slug),
    jsonLdScripts: [breadcrumbLd(locale, n, canonicalUrl)],
    bodyHtml: body,
    distDir,
    skipMainWrap: true,
    hubChrome: { hubKey: 'vita', activeSubTab: 'living-ch' },
  });
}

// Exported for the h1-vs-title regression suite — see the FR plugin's twin.
export function renderHubPage(params: { locale: LiechtensteinLocale; dateStamp: string; distDir: string }): {
  urlPath: string;
  html: string;
} {
  const { locale, dateStamp, distDir } = params;
  const c = COPY[locale];
  const content = LIECHTENSTEIN_CONTENT[locale];
  const canonicalPath = LIECHTENSTEIN_HUB_PATH[locale];
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;

  // Same defect and same repair as the FR/DE/AT hubs — see
  // frenchBorderMunicipalityPagesPlugin.ts's renderHubPage for the full
  // rationale. `content.hubTitle` is shipped as BOTH <title> and <h1>, and
  // at 56-59 chars per locale buildTitleWithBrand always drops the brand
  // suffix, so the two collapse into the Semrush "Duplicate H1 and title
  // tags" class that audit:h1-title-duplicates gates on.
  //
  // This family carried a second, separate defect: its four hubTitles were
  // 78-96 chars, over the 66-char audit:title-length cap. That one is fixed
  // at the source in data/liechtensteinCorridorContent.ts (rewritten copy,
  // never a render-time truncation) — see the `hubTitle` docstring there.
  //
  // Second argument = the string handed to buildSeoPageHtml as `title`.
  // The helper returns its FIRST argument.
  const hubH1 = differentiateH1FromTitle(content.hubTitle, content.hubTitle, locale);

  const cards = LIECHTENSTEIN_ABOVE_FLOOR.map(
    (m) =>
      `<a class="rounded-md border border-edge bg-surface-raised p-4 hover:border-accent-border" href="${liechtensteinMunicipalityPathFor(locale, m.slug)}">
        <span class="block text-sm font-semibold text-heading">${esc(m.name)}</span>
        <span class="mt-1 block text-xs text-muted">${intFmt(m.population, locale)}</span>
      </a>`,
  ).join('');

  const body = `<div class="mx-auto max-w-5xl px-4 py-6 sm:px-6 lg:px-8">
    <nav class="mb-4 text-sm text-muted" aria-label="Breadcrumb">
      <a class="text-link hover:text-link-hover" href="/">${esc(c.home)}</a>
      <span class="mx-2">/</span>
      <span>${esc(c.hubLabel)}</span>
    </nav>
    <header class="rounded-md border border-edge bg-surface p-5 sm:p-7">
      <h1 class="text-3xl font-bold leading-tight text-heading sm:text-4xl">${esc(hubH1)}</h1>
      <p class="mt-3 max-w-3xl text-base leading-7 text-body">${esc(content.hubLede)}</p>
      <p class="mt-3 text-sm text-muted">${esc(c.updated)}: <time datetime="${dateStamp}">${dateStamp}</time></p>
    </header>
    <div class="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">${cards}</div>
    ${renderFaqSection(locale, c.faqTitle)}
    <p class="mt-6 text-xs leading-5 text-muted">${esc(c.disclaimer)}</p>
  </div>`;

  const wordCount = countHtmlBodyWords(body);
  const bodyWithAd = `${body}${endOfContentMultiplexHtml({ indexable: wordCount >= MIN_INDEXABLE_WORDS, contentHtml: body })}`;

  const hubHreflang = LIECHTENSTEIN_LOCALES.map(
    (alt) => `    <link rel="alternate" hreflang="${alt}" href="${BASE_URL}${LIECHTENSTEIN_HUB_PATH[alt]}">`,
  )
    .concat(`    <link rel="alternate" hreflang="x-default" href="${BASE_URL}${LIECHTENSTEIN_HUB_PATH.it}">`)
    .join('\n');

  const breadcrumb = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: c.home, item: `${BASE_URL}/` },
      { '@type': 'ListItem', position: 2, name: c.hubLabel, item: canonicalUrl },
    ],
  });

  const html = buildSeoPageHtml({
    locale,
    title: content.hubTitle,
    description: content.hubLede,
    canonicalUrl,
    robots: 'index,follow',
    ogLocale: OG_LOCALE[locale],
    hreflangHtml: hubHreflang,
    jsonLdScripts: [breadcrumb, faqLdFor(locale)],
    bodyHtml: bodyWithAd,
    distDir,
    skipMainWrap: true,
    hubChrome: { hubKey: 'vita', activeSubTab: 'living-ch' },
  });

  return { urlPath: canonicalPath, html };
}

// ── Sitemap ─────────────────────────────────────────────────────

function buildSitemap(dateStamp: string): string {
  const entry = (canonicalPath: string, alts: Array<{ hreflang: string; href: string }>, priority: string) => {
    const altLines = alts
      .map((a) => `    <xhtml:link rel="alternate" hreflang="${a.hreflang}" href="${a.href}" />`)
      .join('\n');
    return `  <url>\n    <loc>${BASE_URL}${canonicalPath}</loc>\n${altLines}\n    <changefreq>monthly</changefreq>\n    <priority>${priority}</priority>\n  </url>`;
  };

  const urls: string[] = [];

  urls.push(
    entry(
      LIECHTENSTEIN_HUB_PATH.it,
      LIECHTENSTEIN_LOCALES.map((l) => ({ hreflang: l as string, href: `${BASE_URL}${LIECHTENSTEIN_HUB_PATH[l]}` })).concat({
        hreflang: 'x-default',
        href: `${BASE_URL}${LIECHTENSTEIN_HUB_PATH.it}`,
      }),
      '0.7',
    ),
  );

  for (const m of LIECHTENSTEIN_ABOVE_FLOOR) {
    urls.push(
      entry(
        liechtensteinMunicipalityPathFor('it', m.slug),
        LIECHTENSTEIN_LOCALES.map((l) => ({
          hreflang: l as string,
          href: `${BASE_URL}${liechtensteinMunicipalityPathFor(l, m.slug)}`,
        })).concat({
          hreflang: 'x-default',
          href: `${BASE_URL}${liechtensteinMunicipalityPathFor('it', m.slug)}`,
        }),
        '0.6',
      ),
    );
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join('\n')}\n</urlset>\n`;
}

export function patchSitemapIndex(distDir: string, dateStamp: string): void {
  const sitemapPath = path.join(distDir, 'sitemap.xml');
  if (!fs.existsSync(sitemapPath)) return;
  let idx = fs.readFileSync(sitemapPath, 'utf-8');
  if (!idx.includes(SITEMAP_NAME)) {
    idx = idx.replace(
      '</sitemapindex>',
      `  <sitemap>\n    <loc>${BASE_URL}/${SITEMAP_NAME}</loc>\n    <lastmod>${dateStamp}</lastmod>\n  </sitemap>\n</sitemapindex>`,
    );
  } else {
    idx = idx.replace(
      new RegExp(`(<loc>${BASE_URL.replace(/\//g, '\\/')}/${SITEMAP_NAME}<\\/loc>\\s*<lastmod>)\\d{4}-\\d{2}-\\d{2}(<\\/lastmod>)`),
      `$1${dateStamp}$2`,
    );
  }
  fs.writeFileSync(sitemapPath, idx, 'utf-8');
}

// ── Plugin ──────────────────────────────────────────────────────

export function liechtensteinBorderMunicipalityPagesPlugin(rootDir: string): Plugin {
  return {
    name: 'liechtenstein-border-municipality-pages',
    apply: 'build',
    enforce: 'post',
    async closeBundle() {
      if (process.env.SKIP_LIECHTENSTEIN_BORDER_MUNICIPALITY_PAGES === '1') {
        console.log('\x1b[36m[liechtenstein-border-municipalities]\x1b[0m skipped (SKIP_LIECHTENSTEIN_BORDER_MUNICIPALITY_PAGES=1)');
        resolveLiechtensteinBorderMunicipalitiesFlushed([]);
        return;
      }
      const distDir = path.resolve(rootDir, 'dist');
      if (!fs.existsSync(distDir)) {
        resolveLiechtensteinBorderMunicipalitiesFlushed([]);
        return;
      }

      const dateStamp = new Date().toISOString().slice(0, 10);
      const collector = new WriteCollector({ distDir, pluginName: 'liechtensteinBorderMunicipalityPagesPlugin' });
      const t0 = Date.now();
      let indexablePages = 0;
      let bridgePages = 0;
      let thinPages = 0;

      const hubPaths: string[] = [];
      for (const locale of LIECHTENSTEIN_LOCALES) {
        const { urlPath, html } = renderHubPage({ locale, dateStamp, distDir });
        collector.add(path.join(distDir, urlPath, 'index.html'), html);
        collector.add(path.join(distDir, urlPath.replace(/\/+$/, '') + '.html'), html);
        hubPaths.push(urlPath);
      }

      for (const municipality of LIECHTENSTEIN_ABOVE_FLOOR) {
        for (const locale of LIECHTENSTEIN_LOCALES) {
          const { urlPath, html, wordCount } = renderAboveFloorPage({ municipality, locale, dateStamp, distDir });
          if (wordCount < MIN_INDEXABLE_WORDS) thinPages++;
          collector.add(path.join(distDir, urlPath, 'index.html'), html);
          collector.add(path.join(distDir, urlPath.replace(/\/+$/, '') + '.html'), html);
          indexablePages++;
        }
      }

      for (const municipality of LIECHTENSTEIN_BELOW_FLOOR) {
        for (const locale of LIECHTENSTEIN_LOCALES) {
          const urlPath = liechtensteinMunicipalityPathFor(locale, municipality.slug);
          const html = renderBridgePage({ municipality, locale, distDir });
          collector.add(path.join(distDir, urlPath, 'index.html'), html);
          collector.add(path.join(distDir, urlPath.replace(/\/+$/, '') + '.html'), html);
          bridgePages++;
        }
      }

      const written = await collector.flush();

      fs.writeFileSync(path.join(distDir, SITEMAP_NAME), buildSitemap(dateStamp), 'utf-8');
      patchSitemapIndex(distDir, dateStamp);

      console.log(
        `\x1b[36m[liechtenstein-border-municipalities]\x1b[0m ${LIECHTENSTEIN_ABOVE_FLOOR.length} above-floor + ${LIECHTENSTEIN_BELOW_FLOOR.length} below-floor → ` +
          `${indexablePages} pages (${thinPages} thin) + ${bridgePages} bridges + ${LIECHTENSTEIN_LOCALES.length} hubs — ` +
          `flushed ${written} files in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
      );

      // Unblocks liechtensteinBorderMunicipalityLinksPlugin, which injects a
      // hub link into the per-locale HTML sitemap page — without it the
      // whole sitemap-comuni-liechtenstein.xml shard ships BFS-unreachable
      // from `/` (same orphan-tier hazard as the France/Germany families,
      // audit:max-bfs-depth regression #4593).
      resolveLiechtensteinBorderMunicipalitiesFlushed(hubPaths);
    },
  };
}
