/**
 * Per-municipality FISCAL guide pages (epic #4482 / sub #4484).
 *
 * Emits, for every Italian border comune in the fiscal corridor (ALL 11
 * provinces present in data/municipalities.ts — CO/VA/VB/SO/AO/VC/BS/BZ/MB/
 * BG/TN, widened from the original CO/VA/VB-only cut by issue #4893; see
 * scripts/build-fiscal-municipalities.mjs's CORRIDOR CRITERION doc comment
 * for the numeric rationale) that is ABOVE the fiscal floor
 * (data/fiscal-municipalities.json), a page:
 *
 *   /tasse-frontalieri-comune/{slug}/            (it, + 3 locale prefixes)
 *   "Tasse frontaliere residente a {comune}: vecchio vs nuovo regime"
 *
 * with a MANDATORY numeric scenario (vecchio vs nuovo regime, computed with the
 * salaryHubScenarios → calculationService engine for a typical single
 * frontaliere on 55'000 CHF) that uses the comune's REAL addizionale comunale
 * IRPEF, plus a FAQ on the 2024 cross-border agreement.
 *
 * Comuni BELOW the floor get a noindex,follow bridge at the SAME URL (never a
 * silent 404 — AGENTS.md § Static SEO Pages), paired with the self-map in
 * build-plugins/searchConsoleCompat.ts.
 *
 * Anti-cannibalization: the fiscal page cross-links to the existing
 * "vivere a {comune}" page (borderMunicipalityPagesPlugin) with a DISTINCT
 * intent in the title/H1 (fiscale vs vita), and vice-versa the two never share
 * a title. That "vivere a" page family stays Ticino-only (CO/VA/VB —
 * shared/borderMunicipalityCorridors.ts): the cross-link is gated on
 * province membership (hasVitaLink()) so the 198 comuni added by #4893
 * outside that narrower corridor never emit a link to a page that doesn't
 * exist for them.
 */

import fs from 'node:fs';
import { irpefDisplayText, leviesIrpefAddizionale } from '../services/irpefAddizionaleRegime';
import path from 'node:path';
import type { Plugin } from 'vite';
import { WriteCollector } from './batchWrite';
import { BASE_URL, countHtmlBodyWords, MIN_INDEXABLE_WORDS } from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { endOfContentMultiplexHtml } from './lib/adSlotHtml';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { calculateSimulation } from '../services/calculationService';
import { scenarioToInputs, type SalaryHubScenario } from './salaryHubScenarios';
import { BUILD_TARIFF_YEAR } from './shared/buildTariffYear';
import { renderNearestComparison } from './shared/nearestMunicipalityComparison';
import { buildPeerProse, rankPeerRows } from './shared/peerCohortComparison';
import { resolveFiscalMunicipalitiesFlushed } from './shared/buildSignals';
import { composePlaceTitle, TITLE_MAX_CHARS } from './shared/titleSuffix';
import {
  FISCAL_LOCALES,
  FISCAL_ABOVE_FLOOR,
  FISCAL_BELOW_FLOOR,
  FISCAL_HUB_PATH,
  FISCAL_PROFILE,
  fiscalPathFor,
  type FiscalLocale,
  type FiscalMunicipality,
} from './fiscalMunicipalityData';
import { TICINO_VITA_CORRIDOR_PROVINCES } from './shared/borderMunicipalityCorridors';
import { MUNICIPALITY_NOINDEX_BRIDGE_MARKER } from './shared/municipalityNoindexBridgeMarker.mjs';

// "Vivere a {comune}" cross-link base paths (borderMunicipalityPagesPlugin).
const VITA_BASE_PATH: Record<FiscalLocale, string> = {
  it: '/vivere-in-ticino/comuni-di-frontiera',
  en: '/en/living-in-ticino/border-municipalities',
  de: '/de/leben-im-tessin/grenzgemeinden',
  fr: '/fr/vivre-au-tessin/communes-frontiere',
};

const OG_LOCALE: Record<FiscalLocale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

// <title> cascade fallback tiers (issue #4886) — literal substrings of each
// locale's `title` template above, reused so the cascade never has to
// invent wording. See the `titleCandidates` comment near composePlaceTitle
// below for why the bare comune name is never an acceptable last resort.
const TITLE_KEYWORD_TAIL: Record<FiscalLocale, string> = {
  it: 'tasse frontaliere',
  en: 'cross-border tax',
  de: 'Grenzgänger-Steuern',
  fr: 'impôts frontaliers',
};
const TITLE_COLON: Record<FiscalLocale, string> = {
  it: ': ',
  en: ': ',
  de: ': ',
  fr: ' : ',
};

const SITEMAP_NAME = 'sitemap-comuni-fiscale.xml';
const FISCAL_YEAR_LABEL = '2024';

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function intlLang(locale: FiscalLocale): string {
  return locale === 'it' ? 'it-IT' : locale === 'de' ? 'de-DE' : locale === 'fr' ? 'fr-FR' : 'en-US';
}
function eur(amount: number, locale: FiscalLocale): string {
  return new Intl.NumberFormat(intlLang(locale), {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  }).format(Math.round(amount));
}
function pct(value: number, locale: FiscalLocale): string {
  return `${new Intl.NumberFormat(intlLang(locale), { maximumFractionDigits: 2 }).format(value)}%`;
}
function intFmt(n: number, locale: FiscalLocale): string {
  return new Intl.NumberFormat(intlLang(locale), { maximumFractionDigits: 0 }).format(n);
}

// ── Numeric scenario (vecchio vs nuovo regime) ──────────────────

interface RegimeNumbers {
  grossAnnualEUR: number;
  socialAnnualEUR: number;
  oldTaxAnnualEUR: number;
  newTaxAnnualEUR: number;
  addizionaleAnnualEUR: number;
  oldNetAnnualEUR: number;
  newNetAnnualEUR: number;
  oldNetMonthlyEUR: number;
  newNetMonthlyEUR: number;
  diffMonthlyEUR: number;
  diffAnnualEUR: number;
}

/** Compute the old-vs-new-regime numbers for a comune's real addizionale, using
 *  the shared salaryHubScenarios → calculationService engine. */
export function computeRegimes(irpefPct: number): RegimeNumbers {
  const base: SalaryHubScenario = {
    salary: FISCAL_PROFILE.annualIncomeCHF,
    frontierType: 'OLD',
    maritalStatus: FISCAL_PROFILE.maritalStatus,
    children: FISCAL_PROFILE.children,
    distanceZone: FISCAL_PROFILE.distanceZone,
  };
  const rate = irpefPct / 100;
  const oldR = calculateSimulation({ ...scenarioToInputs(base), itAddizionaleRate: rate });
  const newR = calculateSimulation({ ...scenarioToInputs({ ...base, frontierType: 'NEW' }), itAddizionaleRate: rate });
  const xr = oldR.exchangeRate;
  const toEur = (chf: number) => Math.round(chf * xr);

  const oldNetAnnualEUR = toEur(oldR.itResident.netIncomeAnnual);
  const newNetAnnualEUR = toEur(newR.itResident.netIncomeAnnual);
  const oldNetMonthlyEUR = toEur(oldR.itResident.netIncomeMonthly);
  const newNetMonthlyEUR = toEur(newR.itResident.netIncomeMonthly);

  return {
    grossAnnualEUR: toEur(FISCAL_PROFILE.annualIncomeCHF),
    socialAnnualEUR: toEur(oldR.itResident.socialContributions),
    oldTaxAnnualEUR: toEur(oldR.itResident.taxes),
    newTaxAnnualEUR: toEur(newR.itResident.taxes),
    addizionaleAnnualEUR: Math.round(newR.itResident.details.irpefDetails?.addizionaliEUR ?? 0),
    oldNetAnnualEUR,
    newNetAnnualEUR,
    oldNetMonthlyEUR,
    newNetMonthlyEUR,
    diffMonthlyEUR: oldNetMonthlyEUR - newNetMonthlyEUR,
    diffAnnualEUR: oldNetAnnualEUR - newNetAnnualEUR,
  };
}

// ── Localized copy ──────────────────────────────────────────────

interface Copy {
  role: string;
  updated: string;
  home: string;
  hubLabel: string;
  h1: (name: string) => string;
  title: (name: string) => string;
  desc: (name: string, addiz: string) => string;
  lede: (name: string, addiz: string, diff: string) => string;
  tileAddiz: string;
  tileOldNet: string;
  tileNewNet: string;
  tileDiff: string;
  perMonth: string;
  perYear: string;
  scenarioTitle: string;
  profileNote: (gross: string) => string;
  colOld: string;
  colNew: string;
  rowGross: string;
  rowSocial: string;
  rowTax: string;
  rowAddiz: string;
  rowNetYear: string;
  rowNetMonth: string;
  explainTitle: string;
  explainOld: (name: string) => string;
  explainNew: (name: string, addiz: string, addizEur: string) => string;
  crossTitle: string;
  vitaLink: (name: string) => string;
  calcLink: string;
  taxReturnLink: string;
  /** Column headers and prose labels of the nearest-comune comparison block. */
  colAddizionale: string;
  colBorderDistance: string;
  colRent: string;
  spreadAddizionale: string;
  comparisonSource: string;
  comparisonPeerNoun: string;
  rentMetric: string;
  populationMetric: string;
  distanceMetric: string;
  noPeer: string;
  profilePopulation: (rank: number, total: number, value: string, ahead: string, behind: string) => string;
  profileDistance: (rank: number, total: number, value: string, ahead: string, behind: string) => string;
  profileRent: (rank: number, total: number, value: string, ahead: string, behind: string) => string;
  profileTax: (rank: number, total: number, value: string, ahead: string, behind: string) => string;
  profileProvince: (province: string, peers: string) => string;
  /** Computed euro delta against the cheapest / dearest comune of the group. */
  deltaVsCheapest: (other: string, amount: string) => string;
  deltaIsCheapest: (other: string, amount: string) => string;
  faqTitle: string;
  faqQ1: string;
  faqA1: (name: string, diff: string) => string;
  faqQ2: string;
  faqA2: string;
  faqQ3: (name: string) => string;
  faqA3: (name: string, addiz: string, addizEur: string) => string;
  disclaimer: string;
  hubTitle: string;
  hubLede: string;
  bridgeLede: (name: string) => string;
}

const COPY: Record<FiscalLocale, Copy> = {
  it: {
    role: 'Guida fiscale',
    updated: 'Aggiornato',
    home: 'Home',
    hubLabel: 'Tasse frontalieri per comune',
    h1: (n) => `Tasse frontaliere residente a ${n}: vecchio vs nuovo regime`,
    title: (n) => `Tasse frontaliere ${n}: vecchio vs nuovo regime`,
    desc: (n, a) =>
      `Quanto cambiano le tasse per un frontaliere residente a ${n} tra vecchio e nuovo regime (accordo 2024). Scenario numerico reale con addizionale comunale ${a}.`,
    lede: (n, a, d) =>
      `A ${n} l'addizionale comunale IRPEF è ${a}. Con il nuovo regime frontalieri un profilo tipo perde circa ${d} al mese di netto rispetto al vecchio regime a tassazione esclusiva svizzera.`,
    tileAddiz: 'Addizionale comunale',
    tileOldNet: 'Netto vecchio regime',
    tileNewNet: 'Netto nuovo regime',
    tileDiff: 'Differenza netto',
    perMonth: '/mese',
    perYear: "/anno",
    scenarioTitle: `Scenario numerico con la tariffa ticinese ${BUILD_TARIFF_YEAR}: vecchio vs nuovo regime`,
    profileNote: (g) =>
      `Profilo tipo: frontaliere single, senza figli, ${g} lordi CHF/anno, residenza entro 20 km dal confine. Cambi fiscali reali applicati al comune.`,
    colOld: 'Vecchio regime',
    colNew: 'Nuovo regime',
    rowGross: 'Reddito lordo annuo',
    rowSocial: 'Contributi sociali CH',
    rowTax: 'Imposte totali annue',
    rowAddiz: 'di cui addizionale comunale',
    rowNetYear: 'Netto annuo',
    rowNetMonth: 'Netto mensile',
    explainTitle: 'Come funziona l\'accordo 2024',
    explainOld: (n) =>
      `I vecchi frontalieri dell'articolo 9 (attività frontaliera in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023 e residenza nella fascia di 20 km, come ${n}) restano a tassazione esclusiva in Svizzera: pagano solo l'imposta alla fonte svizzera e non versano IRPEF italiana sul reddito da lavoro frontaliero.`,
    explainNew: (n, a, ae) =>
      `I nuovi frontalieri sono a tassazione concorrente: la Svizzera trattiene l'imposta alla fonte e l'Italia tassa lo stesso reddito riconoscendo il credito per le imposte svizzere, aggiungendo addizionale regionale e comunale. A ${n} l'addizionale comunale è ${a}, cioè circa ${ae} l'anno nello scenario tipo.`,
    crossTitle: 'Approfondimenti utili',
    vitaLink: (n) => `Vivere a ${n}: dogana, affitti e pendolarismo`,
    calcLink: 'Calcola il tuo stipendio netto',
    taxReturnLink: 'Dichiarazione dei redditi frontalieri',
    colAddizionale: 'Addizionale comunale',
    colBorderDistance: 'Distanza dal confine',
    colRent: 'Affitto bilocale',
    spreadAddizionale: 'l\u2019addizionale comunale',
    comparisonSource: 'Addizionale IRPEF 2024, distanza dal confine e affitto indicativo dallo stesso dataset comunale usato nello scenario qui sopra.',
    comparisonPeerNoun: 'comuni',
    rentMetric: "l'affitto mensile indicativo",
    populationMetric: 'la popolazione',
    distanceMetric: 'la distanza dal confine',
    noPeer: 'nessun comune',
    profilePopulation: (rank, total, value, ahead, behind) =>
      `Per popolazione, questo comune è al posto ${rank} su ${total} con ${value} abitanti; subito sopra: ${ahead}; subito sotto: ${behind}.`,
    profileDistance: (rank, total, value, ahead, behind) =>
      `Per distanza dal confine, questo comune è al posto ${rank} su ${total} con ${value}; subito sopra: ${ahead}; subito sotto: ${behind}.`,
    profileRent: (rank, total, value, ahead, behind) =>
      `Per affitto mensile indicativo, questo comune è al posto ${rank} su ${total} con ${value}; subito sopra: ${ahead}; subito sotto: ${behind}.`,
    profileTax: (rank, total, value, ahead, behind) =>
      `Per addizionale comunale, questo comune è al posto ${rank} su ${total} con ${value}; subito sopra: ${ahead}; subito sotto: ${behind}.`,
    profileProvince: (province, peers) =>
      `Nella provincia ${province}, i comuni con popolazione più simile sopra la soglia sono ${peers}.`,
    deltaVsCheapest: (other, amount) =>
      `Nel nuovo regime, a parità di profilo, la differenza di addizionale rispetto a ${other} — il più basso del gruppo — vale circa ${amount} di netto all'anno.`,
    deltaIsCheapest: (other, amount) =>
      `È l'addizionale più bassa del gruppo: rispetto a ${other}, il più alto, lo stesso profilo tiene circa ${amount} in più di netto all'anno.`,
    faqTitle: 'Domande frequenti',
    faqQ1: 'Conviene di più il vecchio o il nuovo regime?',
    faqA1: (n, d) =>
      `Nello scenario tipo a ${n} il vecchio regime lascia circa ${d} al mese in più, perché evita la tassazione concorrente italiana. Ma il vecchio regime spetta solo a chi soddisfa l'articolo 9, con attività frontaliera tra il 31 dicembre 2018 e il 17 luglio 2023: chi inizia oggi rientra nel nuovo regime.`,
    faqQ2: 'Chi è vecchio frontaliere e chi è nuovo frontaliere?',
    faqA2:
      'È vecchio frontaliere chi ha svolto attività di frontaliere in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023. Chi ha iniziato dopo il 17 luglio 2023 è nuovo frontaliere e segue la tassazione concorrente dell\'accordo 2024.',
    faqQ3: (n) => `Quanto pesa l'addizionale comunale a ${n}?`,
    faqA3: (n, a, ae) =>
      `L'addizionale comunale IRPEF di ${n} è ${a}. Nello scenario tipo del nuovo regime vale circa ${ae} l'anno: è una delle voci che varia da comune a comune e che conviene confrontare prima di scegliere la residenza.`,
    disclaimer:
      'Stime a scopo orientativo. La tassazione effettiva dipende da data di assunzione, status vecchio/nuovo frontaliere, deduzioni, situazione familiare e dichiarazione italiana. Verifica sempre con un consulente.',
    hubTitle: 'Tasse frontalieri per comune di residenza',
    hubLede:
      'Confronta vecchio e nuovo regime frontalieri (accordo 2024) comune per comune, con addizionale comunale IRPEF reale e scenario numerico per un profilo tipo.',
    bridgeLede: (n) =>
      `${n} è nella fascia di frontiera ma ha una popolazione ridotta: la guida fiscale dedicata non è ancora pubblicata. Usa il calcolatore e la guida alla dichiarazione, oppure esplora i comuni principali della fascia.`,
  },
  en: {
    role: 'Tax guide',
    updated: 'Updated',
    home: 'Home',
    hubLabel: 'Cross-border tax by municipality',
    h1: (n) => `Cross-border worker tax in ${n}: old vs new regime`,
    title: (n) => `${n} cross-border tax: old vs new regime`,
    desc: (n, a) =>
      `How taxes change for a cross-border worker living in ${n} between the old and new regime (2024 agreement). Real numeric scenario with ${a} municipal surtax.`,
    lede: (n, a, d) =>
      `In ${n} the municipal IRPEF surtax is ${a}. Under the new cross-border regime a typical profile keeps about ${d} less net per month than under the old Swiss-only taxation.`,
    tileAddiz: 'Municipal surtax',
    tileOldNet: 'Net, old regime',
    tileNewNet: 'Net, new regime',
    tileDiff: 'Net difference',
    perMonth: '/month',
    perYear: '/year',
    scenarioTitle: `Numeric scenario with the ${BUILD_TARIFF_YEAR} Ticino tariff: old vs new regime`,
    profileNote: (g) =>
      `Sample profile: single cross-border worker, no children, ${g} gross CHF/year, residence within 20 km of the border. Real municipal figures applied.`,
    colOld: 'Old regime',
    colNew: 'New regime',
    rowGross: 'Gross annual income',
    rowSocial: 'Swiss social contributions',
    rowTax: 'Total annual tax',
    rowAddiz: 'of which municipal surtax',
    rowNetYear: 'Net per year',
    rowNetMonth: 'Net per month',
    explainTitle: 'How the 2024 agreement works',
    explainOld: (n) =>
      `Old cross-border workers under Article 9 (cross-border work in Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023 and residence in the 20 km band, like ${n}) stay taxed exclusively in Switzerland: they pay only the Swiss withholding tax and no Italian IRPEF on their frontier income.`,
    explainNew: (n, a, ae) =>
      `New cross-border workers face concurrent taxation: Switzerland withholds tax at source and Italy taxes the same income while granting a credit for the Swiss tax, adding regional and municipal surtaxes. In ${n} the municipal surtax is ${a}, about ${ae} per year in the sample scenario.`,
    crossTitle: 'Useful reading',
    vitaLink: (n) => `Living in ${n}: border, rent and commuting`,
    calcLink: 'Calculate your net salary',
    taxReturnLink: 'Cross-border tax return guide',
    colAddizionale: 'Municipal surcharge',
    colBorderDistance: 'Distance to border',
    colRent: 'One-bedroom rent',
    spreadAddizionale: 'the municipal surcharge',
    comparisonSource: '2024 IRPEF surcharge, distance to the border and indicative rent from the same municipal dataset used in the scenario above.',
    comparisonPeerNoun: 'towns',
    rentMetric: 'indicative monthly rent',
    populationMetric: 'population',
    distanceMetric: 'distance to the border',
    noPeer: 'no town',
    profilePopulation: (rank, total, value, ahead, behind) =>
      `By population, this town ranks ${rank} of ${total} with ${value} residents; immediately above: ${ahead}; immediately below: ${behind}.`,
    profileDistance: (rank, total, value, ahead, behind) =>
      `By distance to the border, this town ranks ${rank} of ${total} at ${value}; immediately above: ${ahead}; immediately below: ${behind}.`,
    profileRent: (rank, total, value, ahead, behind) =>
      `By indicative monthly rent, this town ranks ${rank} of ${total} at ${value}; immediately above: ${ahead}; immediately below: ${behind}.`,
    profileTax: (rank, total, value, ahead, behind) =>
      `By municipal surcharge, this town ranks ${rank} of ${total} at ${value}; immediately above: ${ahead}; immediately below: ${behind}.`,
    profileProvince: (province, peers) =>
      `In province ${province}, the towns with the closest population above the floor are ${peers}.`,
    deltaVsCheapest: (other, amount) =>
      `Under the new regime, same profile, the surcharge gap against ${other} — the lowest in the group — is worth about ${amount} of net pay a year.`,
    deltaIsCheapest: (other, amount) =>
      `This is the lowest surcharge in the group: against ${other}, the highest, the same profile keeps about ${amount} more net a year.`,
    faqTitle: 'FAQ',
    faqQ1: 'Is the old or the new regime better?',
    faqA1: (n, d) =>
      `In the sample scenario for ${n} the old regime leaves about ${d} more per month, because it avoids Italian concurrent taxation. But the old regime only applies to those meeting Article 9, with cross-border work between 31 December 2018 and 17 July 2023: new starters fall under the new regime.`,
    faqQ2: 'Who is an old vs a new cross-border worker?',
    faqA2:
      'An old cross-border worker commuted to Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023. Those who started after 17 July 2023 are new cross-border workers under the 2024 agreement\'s concurrent taxation.',
    faqQ3: (n) => `How heavy is the municipal surtax in ${n}?`,
    faqA3: (n, a, ae) =>
      `The municipal IRPEF surtax in ${n} is ${a}. In the sample new-regime scenario it is about ${ae} per year: it varies from town to town and is worth comparing before choosing a residence.`,
    disclaimer:
      'Estimates for guidance only. Actual taxation depends on hire date, old/new frontier status, deductions, family situation and the Italian tax return. Always check with an adviser.',
    hubTitle: 'Cross-border tax by municipality of residence',
    hubLede:
      'Compare the old and new cross-border regime (2024 agreement) town by town, with the real municipal IRPEF surtax and a numeric scenario for a sample profile.',
    bridgeLede: (n) =>
      `${n} is in the border band but has a small population, so its dedicated tax guide is not published yet. Use the calculator and the tax-return guide, or explore the main towns in the band.`,
  },
  de: {
    role: 'Steuerratgeber',
    updated: 'Aktualisiert',
    home: 'Startseite',
    hubLabel: 'Grenzgänger-Steuern nach Gemeinde',
    h1: (n) => `Grenzgänger-Steuern in ${n}: altes vs. neues Regime`,
    title: (n) => `${n} Grenzgänger-Steuern: alt vs. neu`,
    desc: (n, a) =>
      `Wie sich die Steuern für einen Grenzgänger mit Wohnsitz in ${n} zwischen altem und neuem Regime (Abkommen 2024) ändern. Reales Zahlenszenario mit Gemeindezuschlag ${a}.`,
    lede: (n, a, d) =>
      `In ${n} beträgt der kommunale IRPEF-Zuschlag ${a}. Im neuen Grenzgänger-Regime bleibt einem Musterprofil rund ${d} pro Monat weniger netto als im alten Regime mit ausschliesslicher Schweizer Besteuerung.`,
    tileAddiz: 'Gemeindezuschlag',
    tileOldNet: 'Netto, altes Regime',
    tileNewNet: 'Netto, neues Regime',
    tileDiff: 'Netto-Differenz',
    perMonth: '/Monat',
    perYear: '/Jahr',
    scenarioTitle: `Zahlenszenario mit dem Tessiner Tarif ${BUILD_TARIFF_YEAR}: altes vs. neues Regime`,
    profileNote: (g) =>
      `Musterprofil: alleinstehender Grenzgänger, keine Kinder, ${g} brutto CHF/Jahr, Wohnsitz innerhalb von 20 km zur Grenze. Reale Gemeindewerte angewendet.`,
    colOld: 'Altes Regime',
    colNew: 'Neues Regime',
    rowGross: 'Bruttojahreseinkommen',
    rowSocial: 'Schweizer Sozialabgaben',
    rowTax: 'Steuern gesamt pro Jahr',
    rowAddiz: 'davon Gemeindezuschlag',
    rowNetYear: 'Netto pro Jahr',
    rowNetMonth: 'Netto pro Monat',
    explainTitle: 'So funktioniert das Abkommen 2024',
    explainOld: (n) =>
      `Alte Grenzgänger nach Artikel 9 (Grenzgängertätigkeit im Tessin, in Graubünden oder im Wallis zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 und Wohnsitz in der 20-km-Zone, wie ${n}) bleiben ausschliesslich in der Schweiz besteuert: Sie zahlen nur die Schweizer Quellensteuer und keine italienische IRPEF auf das Grenzgängereinkommen.`,
    explainNew: (n, a, ae) =>
      `Neue Grenzgänger unterliegen der konkurrierenden Besteuerung: Die Schweiz behält die Quellensteuer ein und Italien besteuert dasselbe Einkommen, rechnet die Schweizer Steuer an und ergänzt regionalen und kommunalen Zuschlag. In ${n} beträgt der Gemeindezuschlag ${a}, im Musterszenario rund ${ae} pro Jahr.`,
    crossTitle: 'Nützliche Lektüre',
    vitaLink: (n) => `Leben in ${n}: Grenze, Miete und Pendeln`,
    calcLink: 'Nettolohn berechnen',
    taxReturnLink: 'Leitfaden zur Steuererklärung',
    colAddizionale: 'Gemeindezuschlag',
    colBorderDistance: 'Entfernung zur Grenze',
    colRent: 'Miete 2-Zimmer',
    spreadAddizionale: 'der Gemeindezuschlag',
    comparisonSource: 'IRPEF-Gemeindezuschlag 2024, Entfernung zur Grenze und Richtmiete aus demselben Gemeindedatensatz wie im Szenario oben.',
    comparisonPeerNoun: 'Gemeinden',
    rentMetric: 'die Richtmiete pro Monat',
    populationMetric: 'die Einwohnerzahl',
    distanceMetric: 'die Entfernung zur Grenze',
    noPeer: 'keine Gemeinde',
    profilePopulation: (rank, total, value, ahead, behind) =>
      `Nach Einwohnerzahl liegt diese Gemeinde auf Rang ${rank} von ${total} (${value} Einwohner); direkt davor: ${ahead}; direkt dahinter: ${behind}.`,
    profileDistance: (rank, total, value, ahead, behind) =>
      `Nach Entfernung zur Grenze liegt diese Gemeinde auf Rang ${rank} von ${total} (${value}); direkt davor: ${ahead}; direkt dahinter: ${behind}.`,
    profileRent: (rank, total, value, ahead, behind) =>
      `Nach Richtmiete pro Monat liegt diese Gemeinde auf Rang ${rank} von ${total} (${value}); direkt davor: ${ahead}; direkt dahinter: ${behind}.`,
    profileTax: (rank, total, value, ahead, behind) =>
      `Nach Gemeindezuschlag liegt diese Gemeinde auf Rang ${rank} von ${total} (${value}); direkt davor: ${ahead}; direkt dahinter: ${behind}.`,
    profileProvince: (province, peers) =>
      `In der Provinz ${province} liegen diese Gemeinden bei der Einwohnerzahl am nächsten über der Schwelle: ${peers}.`,
    deltaVsCheapest: (other, amount) =>
      `Im neuen Regime, gleiches Profil, entspricht der Zuschlagsunterschied zu ${other} — dem niedrigsten der Gruppe — rund ${amount} Netto pro Jahr.`,
    deltaIsCheapest: (other, amount) =>
      `Das ist der niedrigste Zuschlag der Gruppe: gegenüber ${other}, dem höchsten, bleiben beim gleichen Profil rund ${amount} mehr Netto pro Jahr.`,
    faqTitle: 'Häufige Fragen',
    faqQ1: 'Ist das alte oder das neue Regime besser?',
    faqA1: (n, d) =>
      `Im Musterszenario für ${n} lässt das alte Regime rund ${d} pro Monat mehr, weil es die italienische konkurrierende Besteuerung vermeidet. Das alte Regime gilt aber nur für Personen, die Artikel 9 erfüllen, mit Grenzgängertätigkeit zwischen dem 31. Dezember 2018 und dem 17. Juli 2023: Neueinsteiger fallen unter das neue Regime.`,
    faqQ2: 'Wer ist alter, wer neuer Grenzgänger?',
    faqA2:
      'Alter Grenzgänger ist, wer zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 ins Tessin, nach Graubünden oder ins Wallis pendelte. Wer nach dem 17. Juli 2023 begann, ist neuer Grenzgänger mit konkurrierender Besteuerung nach dem Abkommen 2024.',
    faqQ3: (n) => `Wie stark wiegt der Gemeindezuschlag in ${n}?`,
    faqA3: (n, a, ae) =>
      `Der kommunale IRPEF-Zuschlag in ${n} beträgt ${a}. Im Muster-Neuregime sind das rund ${ae} pro Jahr: Er variiert von Gemeinde zu Gemeinde und lohnt einen Vergleich vor der Wohnsitzwahl.`,
    disclaimer:
      'Schätzungen nur zur Orientierung. Die tatsächliche Besteuerung hängt von Einstellungsdatum, altem/neuem Grenzgängerstatus, Abzügen, Familiensituation und der italienischen Steuererklärung ab. Immer mit einer Beratung prüfen.',
    hubTitle: 'Grenzgänger-Steuern nach Wohngemeinde',
    hubLede:
      'Vergleichen Sie altes und neues Grenzgänger-Regime (Abkommen 2024) Gemeinde für Gemeinde, mit realem kommunalem IRPEF-Zuschlag und einem Zahlenszenario für ein Musterprofil.',
    bridgeLede: (n) =>
      `${n} liegt in der Grenzzone, hat aber eine kleine Bevölkerung, daher ist der eigene Steuerratgeber noch nicht veröffentlicht. Nutzen Sie den Rechner und den Steuererklärungs-Leitfaden oder erkunden Sie die grösseren Orte der Zone.`,
  },
  fr: {
    role: 'Guide fiscal',
    updated: 'Mis à jour',
    home: 'Accueil',
    hubLabel: 'Impôts frontaliers par commune',
    h1: (n) => `Impôts frontaliers à ${n} : ancien vs nouveau régime`,
    title: (n) => `${n} impôts frontaliers : ancien vs nouveau`,
    desc: (n, a) =>
      `Comment les impôts changent pour un frontalier résidant à ${n} entre l'ancien et le nouveau régime (accord 2024). Scénario chiffré réel avec surtaxe communale ${a}.`,
    lede: (n, a, d) =>
      `À ${n} la surtaxe communale IRPEF est de ${a}. Avec le nouveau régime frontalier, un profil type conserve environ ${d} de net en moins par mois qu'avec l'ancien régime à imposition suisse exclusive.`,
    tileAddiz: 'Surtaxe communale',
    tileOldNet: 'Net, ancien régime',
    tileNewNet: 'Net, nouveau régime',
    tileDiff: 'Écart de net',
    perMonth: '/mois',
    perYear: '/an',
    scenarioTitle: `Scénario chiffré avec le barème tessinois ${BUILD_TARIFF_YEAR} : ancien vs nouveau régime`,
    profileNote: (g) =>
      `Profil type : frontalier célibataire, sans enfant, ${g} bruts CHF/an, résidence à moins de 20 km de la frontière. Valeurs communales réelles appliquées.`,
    colOld: 'Ancien régime',
    colNew: 'Nouveau régime',
    rowGross: 'Revenu brut annuel',
    rowSocial: 'Cotisations sociales CH',
    rowTax: 'Impôts totaux annuels',
    rowAddiz: 'dont surtaxe communale',
    rowNetYear: 'Net par an',
    rowNetMonth: 'Net par mois',
    explainTitle: 'Comment fonctionne l\'accord 2024',
    explainOld: (n) =>
      `Les anciens frontaliers de l'article 9 (activité frontalière au Tessin, aux Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023 et résidence dans la bande des 20 km, comme ${n}) restent imposés exclusivement en Suisse : ils ne paient que l'impôt à la source suisse et pas d'IRPEF italien sur le revenu frontalier.`,
    explainNew: (n, a, ae) =>
      `Les nouveaux frontaliers relèvent de l'imposition concurrente : la Suisse retient l'impôt à la source et l'Italie impose le même revenu en accordant un crédit pour l'impôt suisse, en ajoutant les surtaxes régionale et communale. À ${n} la surtaxe communale est de ${a}, soit environ ${ae} par an dans le scénario type.`,
    crossTitle: 'À lire aussi',
    vitaLink: (n) => `Vivre à ${n} : douane, loyers et trajets`,
    calcLink: 'Calculez votre salaire net',
    taxReturnLink: 'Guide de la déclaration frontalière',
    colAddizionale: 'Surtaxe communale',
    colBorderDistance: 'Distance de la frontière',
    colRent: 'Loyer deux-pièces',
    spreadAddizionale: 'la surtaxe communale',
    comparisonSource: 'Surtaxe IRPEF 2024, distance de la frontière et loyer indicatif issus du même jeu de données communal que le scénario ci-dessus.',
    comparisonPeerNoun: 'communes',
    rentMetric: 'le loyer mensuel indicatif',
    populationMetric: 'la population',
    distanceMetric: 'la distance de la frontière',
    noPeer: 'aucune commune',
    profilePopulation: (rank, total, value, ahead, behind) =>
      `Par population, cette commune est ${rank}e sur ${total} avec ${value} habitants ; juste devant : ${ahead} ; juste derrière : ${behind}.`,
    profileDistance: (rank, total, value, ahead, behind) =>
      `Par distance de la frontière, cette commune est ${rank}e sur ${total} avec ${value} ; juste devant : ${ahead} ; juste derrière : ${behind}.`,
    profileRent: (rank, total, value, ahead, behind) =>
      `Par loyer mensuel indicatif, cette commune est ${rank}e sur ${total} avec ${value} ; juste devant : ${ahead} ; juste derrière : ${behind}.`,
    profileTax: (rank, total, value, ahead, behind) =>
      `Par surtaxe communale, cette commune est ${rank}e sur ${total} avec ${value} ; juste devant : ${ahead} ; juste derrière : ${behind}.`,
    profileProvince: (province, peers) =>
      `Dans la province ${province}, les communes dont la population est la plus proche au-dessus du seuil sont ${peers}.`,
    deltaVsCheapest: (other, amount) =>
      `Sous le nouveau régime, à profil égal, l'écart de surtaxe avec ${other} — la plus basse du groupe — vaut environ ${amount} de net par an.`,
    deltaIsCheapest: (other, amount) =>
      `C'est la surtaxe la plus basse du groupe : face à ${other}, la plus haute, le même profil garde environ ${amount} de net en plus par an.`,
    faqTitle: 'Questions fréquentes',
    faqQ1: 'L\'ancien ou le nouveau régime est-il plus avantageux ?',
    faqA1: (n, d) =>
      `Dans le scénario type pour ${n}, l'ancien régime laisse environ ${d} de plus par mois, car il évite l'imposition concurrente italienne. Mais l'ancien régime ne concerne que ceux qui remplissent l'article 9, avec une activité frontalière entre le 31 décembre 2018 et le 17 juillet 2023 : les nouveaux relèvent du nouveau régime.`,
    faqQ2: 'Qui est ancien et qui est nouveau frontalier ?',
    faqA2:
      'Est ancien frontalier celui qui a travaillé comme frontalier au Tessin, aux Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023. Ceux qui ont commencé après le 17 juillet 2023 sont de nouveaux frontaliers sous l\'imposition concurrente de l\'accord 2024.',
    faqQ3: (n) => `Quel est le poids de la surtaxe communale à ${n} ?`,
    faqA3: (n, a, ae) =>
      `La surtaxe communale IRPEF de ${n} est de ${a}. Dans le scénario type du nouveau régime, elle représente environ ${ae} par an : elle varie d'une commune à l'autre et mérite d'être comparée avant de choisir sa résidence.`,
    disclaimer:
      'Estimations à titre indicatif. L\'imposition réelle dépend de la date d\'embauche, du statut ancien/nouveau frontalier, des déductions, de la situation familiale et de la déclaration italienne. Vérifiez toujours avec un conseiller.',
    hubTitle: 'Impôts frontaliers par commune de résidence',
    hubLede:
      'Comparez l\'ancien et le nouveau régime frontalier (accord 2024) commune par commune, avec la surtaxe communale IRPEF réelle et un scénario chiffré pour un profil type.',
    bridgeLede: (n) =>
      `${n} est dans la bande frontalière mais peu peuplée, son guide fiscal dédié n'est pas encore publié. Utilisez le calculateur et le guide de déclaration, ou explorez les principales communes de la bande.`,
  },
};

// ── Localized helper link targets ───────────────────────────────

const CALC_PATH: Record<FiscalLocale, string> = {
  it: '/calcola-stipendio/',
  en: '/en/calculate-salary/',
  de: '/de/gehalt-berechnen/',
  fr: '/fr/calculer-salaire/',
};
const TAX_RETURN_PATH: Record<FiscalLocale, string> = {
  it: '/tasse-e-pensione/dichiarazione-redditi/',
  en: '/en/taxes-and-pension/tax-return/',
  de: '/de/steuern-und-rente/steuererklaerung/',
  fr: '/fr/impots-et-retraite/declaration-impots/',
};

function vitaPathFor(locale: FiscalLocale, slug: string): string {
  return `${VITA_BASE_PATH[locale]}/${slug}/`;
}

// The fiscal corridor (scripts/build-fiscal-municipalities.mjs) covers all
// 11 Italian border provinces (issue #4893); the "vivere a {comune}" page
// family (borderMunicipalityPagesPlugin.ts) stays Ticino-only
// (TICINO_VITA_CORRIDOR_PROVINCES). A fiscal comune outside that narrower
// corridor has no live "vivere a" target — cross-linking to it unconditionally
// would emit a broken internal link (404). Gate on province membership so the
// card/list-item is only rendered where the target actually exists.
function hasVitaLink(municipality: FiscalMunicipality): boolean {
  return TICINO_VITA_CORRIDOR_PROVINCES.has(municipality.province);
}

// ── hreflang / breadcrumb ───────────────────────────────────────

function hreflangFor(slug: string, locales: readonly FiscalLocale[] = FISCAL_LOCALES): string {
  const lines = locales.map(
    (alt) => `    <link rel="alternate" hreflang="${alt}" href="${BASE_URL}${fiscalPathFor(alt, slug)}">`,
  );
  if (locales.includes('it')) {
    lines.push(`    <link rel="alternate" hreflang="x-default" href="${BASE_URL}${fiscalPathFor('it', slug)}">`);
  }
  return lines.join('\n');
}

function breadcrumbLd(locale: FiscalLocale, name: string, canonicalUrl: string): string {
  return inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: COPY[locale].home, item: `${BASE_URL}/` },
      { '@type': 'ListItem', position: 2, name: COPY[locale].hubLabel, item: `${BASE_URL}${FISCAL_HUB_PATH[locale]}` },
      { '@type': 'ListItem', position: 3, name, item: canonicalUrl },
    ],
  });
}

const FISCAL_POPULATION_RANK = [...FISCAL_ABOVE_FLOOR].sort(
  (a, b) => b.population - a.population || a.slug.localeCompare(b.slug),
);
const FISCAL_DISTANCE_RANK = [...FISCAL_ABOVE_FLOOR].sort(
  (a, b) => a.distanceKm - b.distanceKm || a.slug.localeCompare(b.slug),
);
const FISCAL_RENT_RANK = [...FISCAL_ABOVE_FLOOR].sort(
  (a, b) => a.avgRentMonthly - b.avgRentMonthly || a.slug.localeCompare(b.slug),
);
const FISCAL_TAX_RANK = FISCAL_ABOVE_FLOOR.filter(leviesIrpefAddizionale).sort(
  (a, b) => a.irpefAddizionale - b.irpefAddizionale || a.slug.localeCompare(b.slug),
);

const FISCAL_BY_PROVINCE: ReadonlyMap<string, readonly FiscalMunicipality[]> = (() => {
  const groups = new Map<string, FiscalMunicipality[]>();
  for (const municipality of FISCAL_ABOVE_FLOOR) {
    const group = groups.get(municipality.province);
    if (group) group.push(municipality);
    else groups.set(municipality.province, [municipality]);
  }
  return groups;
})();

interface FiscalRankDetails {
  rank: number;
  total: number;
  value: string;
  ahead: string[];
  behind: string[];
}

function fiscalRankDetails(
  rows: readonly FiscalMunicipality[],
  current: FiscalMunicipality,
  valueOf: (municipality: FiscalMunicipality) => number,
  higherIsBetter: boolean,
  formatValue: (value: number) => string,
): FiscalRankDetails {
  const ranked = rankPeerRows(
    rows.map((municipality) => ({
      key: municipality.slug,
      name: municipality.name,
      value: valueOf(municipality),
    })),
    higherIsBetter,
  );
  const currentRow = ranked.find((row) => row.key === current.slug);
  if (!currentRow) {
    throw new Error(`Fiscal ranking is missing the current municipality: ${current.slug}`);
  }
  const isAhead = (value: number): boolean => (higherIsBetter ? value > currentRow.value : value < currentRow.value);
  const isBehind = (value: number): boolean => (higherIsBetter ? value < currentRow.value : value > currentRow.value);
  return {
    rank: currentRow.rank,
    total: ranked.length,
    value: formatValue(currentRow.value),
    ahead: ranked
      .filter((row) => row.key !== current.slug && isAhead(row.value))
      .slice(-2)
      .map((row) => row.name),
    behind: ranked
      .filter((row) => row.key !== current.slug && isBehind(row.value))
      .slice(0, 2)
      .map((row) => row.name),
  };
}

function joinFiscalNames(names: readonly string[], locale: FiscalLocale, fallback: string): string {
  if (names.length === 0) return fallback;
  if (names.length === 1) return names[0];
  const conjunction = locale === 'it' ? ' e ' : locale === 'de' ? ' und ' : locale === 'fr' ? ' et ' : ' and ';
  return `${names.slice(0, -1).join(', ')}${conjunction}${names[names.length - 1]}`;
}

function buildFiscalProfileProse(locale: FiscalLocale, current: FiscalMunicipality): string[] {
  const c = COPY[locale];
  const names = (values: readonly string[]) => joinFiscalNames(values, locale, c.noPeer);
  const population = fiscalRankDetails(
    FISCAL_POPULATION_RANK,
    current,
    (municipality) => municipality.population,
    true,
    (value) => intFmt(value, locale),
  );
  const distance = fiscalRankDetails(
    FISCAL_DISTANCE_RANK,
    current,
    (municipality) => municipality.distanceKm,
    false,
    (value) => `${intFmt(value, locale)} km`,
  );
  const rent = fiscalRankDetails(
    FISCAL_RENT_RANK,
    current,
    (municipality) => municipality.avgRentMonthly,
    false,
    (value) => eur(value, locale),
  );
  const tax = leviesIrpefAddizionale(current)
    ? fiscalRankDetails(
        FISCAL_TAX_RANK,
        current,
        (municipality) => municipality.irpefAddizionale,
        false,
        (value) => pct(value, locale),
      )
    : null;
  const provincePeers = (FISCAL_BY_PROVINCE.get(current.province) ?? [])
    .filter((municipality) => municipality.slug !== current.slug)
    .sort(
      (a, b) =>
        Math.abs(a.population - current.population) - Math.abs(b.population - current.population) ||
        a.slug.localeCompare(b.slug),
    )
    .slice(0, 2)
    .map((municipality) => municipality.name);

  const prose = [
    c.profilePopulation(
      population.rank,
      population.total,
      population.value,
      names(population.ahead),
      names(population.behind),
    ),
    c.profileDistance(
      distance.rank,
      distance.total,
      distance.value,
      names(distance.ahead),
      names(distance.behind),
    ),
    c.profileRent(rent.rank, rent.total, rent.value, names(rent.ahead), names(rent.behind)),
    c.profileProvince(current.province, names(provincePeers)),
  ];
  if (tax) {
    prose.push(c.profileTax(tax.rank, tax.total, tax.value, names(tax.ahead), names(tax.behind)));
  }
  return prose;
}

/**
 * `computeRegimes` memoised by rate.
 *
 * The comparison block calls it for a neighbour's rate on every page render,
 * and each call runs the salary engine twice. There are only NINE distinct
 * rates in the whole 518-row dataset (346 rows share 0,55 %), so the cache is
 * bounded at nine entries and hits on essentially every lookup.
 */
const REGIMES_BY_RATE = new Map<number, ReturnType<typeof computeRegimes>>();
function regimesFor(irpefPct: number): ReturnType<typeof computeRegimes> {
  let cached = REGIMES_BY_RATE.get(irpefPct);
  if (cached === undefined) {
    cached = computeRegimes(irpefPct);
    REGIMES_BY_RATE.set(irpefPct, cached);
  }
  return cached;
}

// ── Page renderers ──────────────────────────────────────────────

/**
 * The comparison block that used to be a fixed link grid.
 *
 * Before (issue #5002): `FISCAL_ABOVE_FLOOR.filter(self).slice(0, 6)` — the
 * SAME six comuni on all 70 pages. Two defects in one block: no per-page
 * content (the family measured a median Information Gain of 0,0 %, 29 of 30
 * sampled pages contributing nothing their siblings did not carry), and the
 * inbound-link concentration PR #5107 fixed for articles, since 64 of 70 pages
 * received no link from a sibling at all.
 *
 * After: the six geographically nearest comuni, with the figures that actually
 * differ between them, plus prose stating where THIS comune sits in that
 * group. Page-specific by construction — the neighbour set of a comune is
 * unique to it — and every above-floor page now receives links from its
 * neighbours instead of six pages receiving all of them.
 *
 * Renderer, determinism argument and locale copy: `nearestMunicipalityComparison`.
 */
function renderRelated(locale: FiscalLocale, current: FiscalMunicipality): string {
  const c = COPY[locale];
  return renderNearestComparison<FiscalMunicipality>({
    locale,
    current,
    pool: FISCAL_ABOVE_FLOOR,
    hrefFor: (m) => fiscalPathFor(locale, m.slug),
    keyOf: (m) => m.slug,
    columns: [
      {
        header: c.colAddizionale,
        value: (m) => irpefDisplayText(m, locale, pct(m.irpefAddizionale, locale)),
        // `null`, not `0`, where the comune levies no surcharge at all: the 51
        // Valle d'Aosta rows carry a real zero produced by a DIFFERENT regime
        // (l. cost. 4/1948), and `services/irpefAddizionaleRegime.ts` exists
        // precisely because treating it as the cheapest value on the same
        // scale is the bug it documents. Excluded from the spread sentence,
        // still shown in the table with its own label.
        numeric: (m) => (leviesIrpefAddizionale(m) ? m.irpefAddizionale : null),
        formatNumeric: (value) => pct(value, locale),
        spreadLabel: c.spreadAddizionale,
      },
      {
        header: c.colBorderDistance,
        value: (m) => `${intFmt(m.distanceKm, locale)} km`,
      },
      {
        header: c.colRent,
        value: (m) => eur(m.avgRentMonthly, locale),
      },
    ],
    sourceNote: c.comparisonSource,
    extraProse: ({ current: self, neighbours }) => {
      const places = [self, ...neighbours.map((entry) => entry.place)];
      const proseFor = (
        metricLabel: string,
        valueOf: (place: FiscalMunicipality) => number | null,
        formatValue: (value: number, valueLocale: FiscalLocale) => string,
        higherIsBetter: boolean,
      ) =>
        buildPeerProse({
          locale,
          ranked: rankPeerRows(
            places.map((place) => ({ key: place.slug, name: place.name, value: valueOf(place) })),
            higherIsBetter,
          ),
          currentKey: self.slug,
          labels: { heading: '', metricLabel, peerNoun: c.comparisonPeerNoun },
          formatValue,
          higherIsBetter,
        });

      const prose = [
        ...proseFor(
          c.spreadAddizionale,
          (place) => (leviesIrpefAddizionale(place) ? place.irpefAddizionale : null),
          (value, valueLocale) => pct(value, valueLocale),
          false,
        ),
        ...proseFor(
          c.rentMetric,
          (place) => place.avgRentMonthly,
          (value, valueLocale) => eur(value, valueLocale),
          false,
        ),
        ...proseFor(
          c.populationMetric,
          (place) => place.population,
          (value, valueLocale) => intFmt(value, valueLocale),
          true,
        ),
        ...proseFor(
          c.distanceMetric,
          (place) => place.distanceKm,
          (value, valueLocale) => `${intFmt(value, valueLocale)} km`,
          false,
        ),
        ...buildFiscalProfileProse(locale, self),
      ];

      // Only comuni that actually levy the surcharge can be compared on it —
      // the table still shows the regime-specific label for the others, while
      // the ranked prose above leaves them out of the percentage comparison.
      // A comune that levies no surcharge at all (Valle d'Aosta, l. cost.
      // 4/1948) has no gap to state: "the difference against the lowest of the
      // group" would present a zero produced by a different regime as if it
      // were a rate on the same scale — the exact confusion
      // services/irpefAddizionaleRegime.ts exists to prevent. Its own table
      // cell already says the surcharge does not apply.
      if (!leviesIrpefAddizionale(self)) return prose;
      const group = [self, ...neighbours.map((entry) => entry.place)].filter(leviesIrpefAddizionale);
      if (group.length < 2) return prose;
      const sorted = [...group].sort(
        (a, b) => a.irpefAddizionale - b.irpefAddizionale || (a.slug < b.slug ? -1 : 1),
      );
      const lowest = sorted[0];
      const highest = sorted[sorted.length - 1];
      if (lowest.irpefAddizionale === highest.irpefAddizionale) return prose;

      const selfIsLowest = self.irpefAddizionale === lowest.irpefAddizionale;
      const other = selfIsLowest ? highest : lowest;
      // Same engine as the scenario table above, so the two figures on the
      // page cannot disagree: the euro delta IS the difference between two
      // runs of `computeRegimes`, not a re-derivation from the percentage.
      const delta = Math.abs(
        regimesFor(self.irpefAddizionale).newNetAnnualEUR -
          regimesFor(other.irpefAddizionale).newNetAnnualEUR,
      );
      if (delta < 1) return prose;
      const amount = eur(delta, locale);
      prose.push(selfIsLowest ? c.deltaIsCheapest(other.name, amount) : c.deltaVsCheapest(other.name, amount));
      return prose;
    },
  });
}

export function renderAboveFloorPage(params: {
  municipality: FiscalMunicipality;
  locale: FiscalLocale;
  dateStamp: string;
  distDir: string;
}): { urlPath: string; html: string; wordCount: number } {
  const { municipality, locale, dateStamp, distDir } = params;
  const c = COPY[locale];
  const n = municipality.name;
  const nums = computeRegimes(municipality.irpefAddizionale);
  const addizPctStr = irpefDisplayText(municipality, locale, pct(municipality.irpefAddizionale, locale));
  const diffMonthlyStr = eur(nums.diffMonthlyEUR, locale);
  const addizEurStr = eur(nums.addizionaleAnnualEUR, locale);
  const canonicalPath = fiscalPathFor(locale, municipality.slug);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;

  const tile = (label: string, value: string, sub: string) =>
    `<div class="rounded-md border border-edge bg-surface p-4">
        <dt class="text-xs font-semibold uppercase tracking-wide text-muted">${esc(label)}</dt>
        <dd class="mt-1 text-2xl font-bold text-heading">${esc(value)}</dd>
        <dd class="mt-0.5 text-xs text-subtle">${esc(sub)}</dd>
      </div>`;

  const scenarioRow = (label: string, oldVal: string, newVal: string, strong = false) =>
    `<tr class="${strong ? 'font-bold text-heading' : 'text-body'}">
        <th scope="row" class="py-2 pr-3 text-left font-medium">${esc(label)}</th>
        <td class="py-2 px-3 text-right tabular-nums">${esc(oldVal)}</td>
        <td class="py-2 pl-3 text-right tabular-nums">${esc(newVal)}</td>
      </tr>`;

  const body = `<div class="mx-auto max-w-4xl px-4 py-6 sm:px-6 lg:px-8">
    <nav class="mb-4 text-sm text-muted" aria-label="Breadcrumb">
      <a class="text-link hover:text-link-hover" href="/">${esc(c.home)}</a>
      <span class="mx-2">/</span>
      <a class="text-link hover:text-link-hover" href="${FISCAL_HUB_PATH[locale]}">${esc(c.hubLabel)}</a>
      <span class="mx-2">/</span>
      <span>${esc(n)}</span>
    </nav>

    <header class="rounded-md border border-edge bg-surface p-5 sm:p-7" data-speakable>
      <div class="flex flex-wrap items-center gap-2 text-sm">
        <span class="rounded-full border border-info-border bg-info-subtle px-3 py-1 font-semibold text-info">${esc(c.role)}</span>
        <span class="rounded-full border border-edge bg-surface-raised px-3 py-1 text-subtle">${esc(municipality.province)} · ${esc(intFmt(municipality.distanceKm, locale))} km</span>
      </div>
      <h1 class="mt-4 text-3xl font-bold leading-tight text-heading sm:text-4xl">${esc(c.h1(n))}</h1>
      <p class="mt-3 max-w-3xl text-base leading-7 text-body">${esc(c.lede(n, addizPctStr, diffMonthlyStr))}</p>
      <p class="mt-3 text-sm text-muted">${esc(c.updated)}: <time datetime="${dateStamp}">${dateStamp}</time></p>
    </header>

    <dl class="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      ${tile(c.tileAddiz, addizPctStr, 'IRPEF ' + FISCAL_YEAR_LABEL)}
      ${tile(c.tileOldNet, eur(nums.oldNetMonthlyEUR, locale), c.perMonth)}
      ${tile(c.tileNewNet, eur(nums.newNetMonthlyEUR, locale), c.perMonth)}
      ${tile(c.tileDiff, `-${eur(Math.abs(nums.diffMonthlyEUR), locale)}`, c.perMonth)}
    </dl>

    <section class="mt-6 rounded-md border border-edge bg-surface p-5">
      <h2 class="text-xl font-bold text-heading">${esc(c.scenarioTitle)}</h2>
      <p class="mt-2 text-sm text-muted">${esc(c.profileNote(intFmt(FISCAL_PROFILE.annualIncomeCHF, locale)))}</p>
      <div class="mt-4 overflow-x-auto">
        <table class="w-full min-w-[420px] border-collapse text-sm">
          <thead>
            <tr class="border-b border-edge text-xs uppercase tracking-wide text-muted">
              <td class="py-2 pr-3 text-left"></td>
              <th scope="col" class="py-2 px-3 text-right">${esc(c.colOld)}</th>
              <th scope="col" class="py-2 pl-3 text-right">${esc(c.colNew)}</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-edge">
            ${scenarioRow(c.rowGross, eur(nums.grossAnnualEUR, locale), eur(nums.grossAnnualEUR, locale))}
            ${scenarioRow(c.rowSocial, eur(nums.socialAnnualEUR, locale), eur(nums.socialAnnualEUR, locale))}
            ${scenarioRow(c.rowTax, eur(nums.oldTaxAnnualEUR, locale), eur(nums.newTaxAnnualEUR, locale))}
            ${scenarioRow(c.rowAddiz, '—', eur(nums.addizionaleAnnualEUR, locale))}
            ${scenarioRow(c.rowNetYear, eur(nums.oldNetAnnualEUR, locale), eur(nums.newNetAnnualEUR, locale), true)}
            ${scenarioRow(c.rowNetMonth, eur(nums.oldNetMonthlyEUR, locale), eur(nums.newNetMonthlyEUR, locale), true)}
          </tbody>
        </table>
      </div>
    </section>

    <section class="mt-6 rounded-md border border-edge bg-surface p-5">
      <h2 class="text-xl font-bold text-heading">${esc(c.explainTitle)}</h2>
      <p class="mt-3 text-sm leading-6 text-body">${esc(c.explainOld(n))}</p>
      <p class="mt-3 text-sm leading-6 text-body">${esc(c.explainNew(n, addizPctStr, addizEurStr))}</p>
    </section>

    <section class="mt-6 rounded-md border border-edge bg-surface p-5">
      <h2 class="text-xl font-bold text-heading">${esc(c.crossTitle)}</h2>
      <div class="mt-4 grid gap-3 ${hasVitaLink(municipality) ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}">
        ${hasVitaLink(municipality) ? `<a class="rounded-md border border-accent-border bg-accent-subtle p-4 text-sm font-semibold text-heading hover:border-accent-strong" href="${vitaPathFor(locale, municipality.slug)}">${esc(c.vitaLink(n))}</a>` : ''}
        <a class="rounded-md border border-edge bg-surface-raised p-4 text-sm font-semibold text-heading hover:border-accent-border" href="${CALC_PATH[locale]}">${esc(c.calcLink)}</a>
        <a class="rounded-md border border-edge bg-surface-raised p-4 text-sm font-semibold text-heading hover:border-accent-border" href="${TAX_RETURN_PATH[locale]}">${esc(c.taxReturnLink)}</a>
      </div>
    </section>

    ${renderRelated(locale, municipality)}

    <section class="mt-6 rounded-md border border-edge bg-surface p-5">
      <h2 class="text-xl font-bold text-heading">${esc(c.faqTitle)}</h2>
      <div class="mt-4 divide-y divide-edge">
        <details class="py-3" open><summary class="cursor-pointer font-semibold text-heading">${esc(c.faqQ1)}</summary><p class="mt-2 text-sm leading-6 text-body">${esc(c.faqA1(n, diffMonthlyStr))}</p></details>
        <details class="py-3"><summary class="cursor-pointer font-semibold text-heading">${esc(c.faqQ2)}</summary><p class="mt-2 text-sm leading-6 text-body">${esc(c.faqA2)}</p></details>
        <details class="py-3"><summary class="cursor-pointer font-semibold text-heading">${esc(c.faqQ3(n))}</summary><p class="mt-2 text-sm leading-6 text-body">${esc(c.faqA3(n, addizPctStr, addizEurStr))}</p></details>
      </div>
    </section>

    <p class="mt-6 text-xs leading-5 text-muted">${esc(c.disclaimer)}</p>
  </div>`;

  const wordCount = countHtmlBodyWords(body);
  const bodyWithAd = `${body}${endOfContentMultiplexHtml({ indexable: wordCount >= MIN_INDEXABLE_WORDS, contentHtml: body })}`;

  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: [
      { '@type': 'Question', name: c.faqQ1, acceptedAnswer: { '@type': 'Answer', text: c.faqA1(n, diffMonthlyStr) } },
      { '@type': 'Question', name: c.faqQ2, acceptedAnswer: { '@type': 'Answer', text: c.faqA2 } },
      { '@type': 'Question', name: c.faqQ3(n), acceptedAnswer: { '@type': 'Answer', text: c.faqA3(n, addizPctStr, addizEurStr) } },
    ],
  });

  // Budget-aware cascade — sibling of the same fix in employerProfilePagesPlugin.ts
  // / professionCityLandings.ts / professionCantonLandings.ts / the FR border
  // municipality plugin (audit:title-length regression #4593, issue #4886):
  // `c.title(n)` has no fallback, so a comune name longer than today's corridor
  // dataset's longest (19 chars, "Casnate con Bernate", already 62/66 for IT)
  // would overflow with no recovery. Not currently overflowing (verified
  // against the live dataset). Three rungs, longest-first: `c.title(n)` (full
  // sentence) -> keyword-tail (still names the topic) -> role label
  // (shortest, still keyword-bearing). The bare comune name is NEVER a
  // candidate (issue #4886): it stays under the char cap but carries zero
  // query-intent signal, so falling back to it is SEO-dead, not a safe
  // degradation — never truncates the comune name itself either
  // (composePlaceTitle policy).
  const titleCandidates = [
    c.title(n),
    `${n}${TITLE_COLON[locale]}${TITLE_KEYWORD_TAIL[locale]}`,
    `${n}${TITLE_COLON[locale]}${c.role}`,
  ];
  const html = buildSeoPageHtml({
    locale,
    title: composePlaceTitle(titleCandidates, TITLE_MAX_CHARS, (s) => esc(s).length),
    description: c.desc(n, addizPctStr),
    canonicalUrl,
    robots: wordCount >= MIN_INDEXABLE_WORDS ? 'index,follow' : 'noindex,follow',
    ogLocale: OG_LOCALE[locale],
    hreflangHtml: hreflangFor(municipality.slug),
    jsonLdScripts: [breadcrumbLd(locale, n, canonicalUrl), faqLd],
    bodyHtml: bodyWithAd,
    distDir,
    skipMainWrap: true,
    hubChrome: { hubKey: 'fisco', activeSubTab: 'tax-return' },
  });

  return { urlPath: canonicalPath, html, wordCount };
}

export function renderBridgePage(params: {
  municipality: FiscalMunicipality;
  locale: FiscalLocale;
  distDir: string;
}): string {
  const { municipality, locale, distDir } = params;
  const c = COPY[locale];
  const n = municipality.name;
  const canonicalPath = fiscalPathFor(locale, municipality.slug);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;

  const body = `<main class="seo-static-content mx-auto max-w-[760px] px-5 pt-8 pb-14 text-body">
    <nav class="mb-4 text-sm text-muted" aria-label="Breadcrumb">
      <a class="text-link hover:text-link-hover" href="/">${esc(c.home)}</a>
      <span class="mx-2">/</span>
      <a class="text-link hover:text-link-hover" href="${FISCAL_HUB_PATH[locale]}">${esc(c.hubLabel)}</a>
      <span class="mx-2">/</span>
      <span>${esc(n)}</span>
    </nav>
    <h1 class="text-2xl font-bold text-heading mb-3">${esc(c.h1(n))}</h1>
    <p class="text-body mb-5 leading-6">${esc(c.bridgeLede(n))}</p>
    <ul class="space-y-2 list-none p-0 m-0">
      <li><a href="${CALC_PATH[locale]}" class="text-sm font-semibold text-link">${esc(c.calcLink)} →</a></li>
      <li><a href="${TAX_RETURN_PATH[locale]}" class="text-sm font-semibold text-link">${esc(c.taxReturnLink)} →</a></li>
      ${hasVitaLink(municipality) ? `<li><a href="${vitaPathFor(locale, municipality.slug)}" class="text-sm font-semibold text-link">${esc(c.vitaLink(n))} →</a></li>` : ''}
      <li><a href="${FISCAL_HUB_PATH[locale]}" class="text-sm font-semibold text-link">${esc(c.hubTitle)} →</a></li>
    </ul>
  </main>`;

  return buildSeoPageHtml({
    locale,
    title: c.title(n),
    description: c.desc(n, irpefDisplayText(municipality, locale, pct(municipality.irpefAddizionale, locale))),
    canonicalUrl,
    robots: 'noindex,follow',
    extraHeadHtml: MUNICIPALITY_NOINDEX_BRIDGE_MARKER,
    ogLocale: OG_LOCALE[locale],
    hreflangHtml: hreflangFor(municipality.slug),
    jsonLdScripts: [breadcrumbLd(locale, n, canonicalUrl)],
    bodyHtml: body,
    distDir,
    skipMainWrap: true,
    hubChrome: { hubKey: 'fisco', activeSubTab: 'tax-return' },
  });
}

function renderHubPage(params: { locale: FiscalLocale; dateStamp: string; distDir: string }): {
  urlPath: string;
  html: string;
} {
  const { locale, dateStamp, distDir } = params;
  const c = COPY[locale];
  const canonicalPath = FISCAL_HUB_PATH[locale];
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;

  const byProvince = new Map<string, FiscalMunicipality[]>();
  for (const m of FISCAL_ABOVE_FLOOR) {
    const arr = byProvince.get(m.province);
    if (arr) arr.push(m);
    else byProvince.set(m.province, [m]);
  }
  const groups = [...byProvince.entries()]
    .map(([prov, list]) => {
      const cards = list
        .map(
          (m) =>
            `<a class="rounded-md border border-edge bg-surface-raised p-4 hover:border-accent-border" href="${fiscalPathFor(locale, m.slug)}">
              <span class="block text-sm font-semibold text-heading">${esc(m.name)}</span>
              <span class="mt-1 block text-xs text-muted">${esc(c.tileAddiz)}: ${esc(irpefDisplayText(m, locale, pct(m.irpefAddizionale, locale)))}</span>
            </a>`,
        )
        .join('');
      return `<div class="mt-5">
          <h2 class="text-lg font-bold text-heading">${esc(prov)}</h2>
          <div class="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">${cards}</div>
        </div>`;
    })
    .join('');

  const body = `<div class="mx-auto max-w-5xl px-4 py-6 sm:px-6 lg:px-8">
    <nav class="mb-4 text-sm text-muted" aria-label="Breadcrumb">
      <a class="text-link hover:text-link-hover" href="/">${esc(c.home)}</a>
      <span class="mx-2">/</span>
      <span>${esc(c.hubLabel)}</span>
    </nav>
    <header class="rounded-md border border-edge bg-surface p-5 sm:p-7">
      <h1 class="text-3xl font-bold leading-tight text-heading sm:text-4xl">${esc(c.hubTitle)}</h1>
      <p class="mt-3 max-w-3xl text-base leading-7 text-body">${esc(c.hubLede)}</p>
      <p class="mt-3 text-sm text-muted">${esc(c.updated)}: <time datetime="${dateStamp}">${dateStamp}</time></p>
    </header>
    ${groups}
    <p class="mt-6 text-xs leading-5 text-muted">${esc(c.disclaimer)}</p>
  </div>`;

  const wordCount = countHtmlBodyWords(body);
  const bodyWithAd = `${body}${endOfContentMultiplexHtml({ indexable: wordCount >= MIN_INDEXABLE_WORDS, contentHtml: body })}`;

  const hubHreflang = FISCAL_LOCALES.map(
    (alt) => `    <link rel="alternate" hreflang="${alt}" href="${BASE_URL}${FISCAL_HUB_PATH[alt]}">`,
  )
    .concat(`    <link rel="alternate" hreflang="x-default" href="${BASE_URL}${FISCAL_HUB_PATH.it}">`)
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
    title: c.hubTitle,
    description: c.hubLede,
    canonicalUrl,
    robots: 'index,follow',
    ogLocale: OG_LOCALE[locale],
    hreflangHtml: hubHreflang,
    jsonLdScripts: [breadcrumb],
    bodyHtml: bodyWithAd,
    distDir,
    skipMainWrap: true,
    hubChrome: { hubKey: 'fisco', activeSubTab: 'tax-return' },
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

  // Hub (IT canonical), alternates across all locales.
  urls.push(
    entry(
      FISCAL_HUB_PATH.it,
      FISCAL_LOCALES.map((l) => ({ hreflang: l as string, href: `${BASE_URL}${FISCAL_HUB_PATH[l]}` })).concat({
        hreflang: 'x-default',
        href: `${BASE_URL}${FISCAL_HUB_PATH.it}`,
      }),
      '0.7',
    ),
  );

  // Above-floor comuni (indexable), IT canonical + alternates.
  for (const m of FISCAL_ABOVE_FLOOR) {
    urls.push(
      entry(
        fiscalPathFor('it', m.slug),
        FISCAL_LOCALES.map((l) => ({ hreflang: l as string, href: `${BASE_URL}${fiscalPathFor(l, m.slug)}` })).concat({
          hreflang: 'x-default',
          href: `${BASE_URL}${fiscalPathFor('it', m.slug)}`,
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

export function fiscalMunicipalityPagesPlugin(rootDir: string): Plugin {
  return {
    name: 'fiscal-municipality-pages',
    apply: 'build',
    enforce: 'post',
    async closeBundle() {
      if (process.env.SKIP_FISCAL_MUNICIPALITY_PAGES === '1') {
        console.log('\x1b[36m[fiscal-municipalities]\x1b[0m skipped (SKIP_FISCAL_MUNICIPALITY_PAGES=1)');
        resolveFiscalMunicipalitiesFlushed([]);
        return;
      }
      const distDir = path.resolve(rootDir, 'dist');
      if (!fs.existsSync(distDir)) {
        resolveFiscalMunicipalitiesFlushed([]);
        return;
      }

      const dateStamp = new Date().toISOString().slice(0, 10);
      const collector = new WriteCollector({ distDir, pluginName: 'fiscalMunicipalityPagesPlugin' });
      const t0 = Date.now();
      let indexablePages = 0;
      let bridgePages = 0;
      let thinPages = 0;

      // Hub index (one per locale).
      const hubPaths: string[] = [];
      for (const locale of FISCAL_LOCALES) {
        const { urlPath, html } = renderHubPage({ locale, dateStamp, distDir });
        collector.add(path.join(distDir, urlPath, 'index.html'), html);
        collector.add(path.join(distDir, urlPath.replace(/\/+$/, '') + '.html'), html);
        hubPaths.push(urlPath);
      }

      // Above-floor pages (indexable, with numeric scenario).
      for (const municipality of FISCAL_ABOVE_FLOOR) {
        for (const locale of FISCAL_LOCALES) {
          const { urlPath, html, wordCount } = renderAboveFloorPage({ municipality, locale, dateStamp, distDir });
          if (wordCount < MIN_INDEXABLE_WORDS) thinPages++;
          collector.add(path.join(distDir, urlPath, 'index.html'), html);
          collector.add(path.join(distDir, urlPath.replace(/\/+$/, '') + '.html'), html);
          indexablePages++;
        }
      }

      // Below-floor bridges (noindex,follow at the SAME URL).
      for (const municipality of FISCAL_BELOW_FLOOR) {
        for (const locale of FISCAL_LOCALES) {
          const urlPath = fiscalPathFor(locale, municipality.slug);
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
        `\x1b[36m[fiscal-municipalities]\x1b[0m ${FISCAL_ABOVE_FLOOR.length} above-floor + ${FISCAL_BELOW_FLOOR.length} below-floor → ` +
          `${indexablePages} pages (${thinPages} thin) + ${bridgePages} bridges + ${FISCAL_LOCALES.length} hubs — ` +
          `flushed ${written} files in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
      );

      // Unblocks fiscalMunicipalityLinksPlugin, which injects a hub link
      // into the per-locale HTML sitemap page — without it the whole
      // sitemap-comuni-fiscale.xml shard ships BFS-unreachable from `/`
      // (audit:max-bfs-depth regression #4593).
      resolveFiscalMunicipalitiesFlushed(hubPaths);
    },
  };
}
