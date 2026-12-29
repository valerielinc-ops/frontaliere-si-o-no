import { currentPensionCopy } from '../../services/pensionParameters';
/**
 * Render the mobile-first body for every `/calcola-stipendio/*` SEO landing
 * (and its EN/DE/FR siblings under `/calculate-salary`, `/gehalt-berechnen`,
 * `/calculer-salaire`).
 *
 * Structure follows the SEO-landing UI/UX template in CLAUDE.md rule 17:
 *
 *   breadcrumb · eyebrow · H1 · lede ≤120c · stat tiles ·
 *   "consiglio" banner · primary CTA (above mobile fold) ·
 *   comparative table · FAQ accordion · long prose (bottom)
 *
 * Data shape per scenario × locale lives in `SCENARIOS` (hub pages) or is
 * generated parametrically for the salary-tier and net-comparison families.
 * Colors bind to OKLCH semantic tokens (`var(--color-*)`); fonts inherit
 * from `body` so the page matches the rest of the site without re-loading.
 */

import { italianPercent } from './italianPercent';
import {
  H1_STYLE,
  HERO_EYEBROW_STYLE,
  LEDE_STYLE,
  LINK_ACCENT_STYLE,
  SMALL_HEADING_STYLE,
  esc,
  renderBreadcrumb,
  renderStatGrid,
  type StatTileTone,
} from './seoContentTokens';
import { calculateSimulation, calculateSeasonalScenario } from '../../services/calculationService';
import { DEFAULT_INPUTS, DEFAULT_EXCHANGE_RATE, DEFAULT_EXCHANGE_RATE_DATE } from '../../constants';
import type { SimulationInputs } from '../../types';
import { MUNICIPALITIES } from '../../data/municipalities';
import { buildReferenceNetScenario } from '../../services/referenceNetScenario';
import { HEALTH_HREF, JOBS_HREF } from './comparatorHref';
import { OVER20_FAQ } from '../../services/seo/over20Faq';
import { PERMIT_YEAR, permitBreakEvenCopy } from './permitBreakEven';
import { BUILD_TARIFF_YEAR } from './buildTariffYear';
import { ticinoTariffRateForMonthly } from '../../services/withholdingTariffTi';

export type SalaryLocale = 'it' | 'en' | 'de' | 'fr';

export interface SalaryTile {
  readonly label: string;
  readonly value: string;
  readonly tone?: StatTileTone;
  /**
   * Optional click target. When set, the tile is wrapped as `<a>` so the whole
   * tile becomes a tap target. Typically auto-populated by the shell on the
   * accent tile to mirror `ctaPrimary.href` — closes a $dead_click hotspot.
   */
  readonly href?: string;
}

export interface SalaryTableRow {
  readonly cells: ReadonlyArray<string>;
  readonly emphasized?: boolean;
}

export interface SalaryTable {
  readonly caption: string;
  readonly headers: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<SalaryTableRow>;
  readonly footnote?: string;
}

export interface SalaryFaqItem {
  readonly q: string;
  readonly a: string;
}

export interface SalaryLandingData {
  readonly eyebrow: string;
  readonly tagline: string;
  /** Trusted HTML shown under the tagline, e.g. the date of the parameters. */
  readonly metaHtml?: string;
  readonly tiles: ReadonlyArray<SalaryTile>;
  readonly advice?: string;
  readonly ctaPrimary: { label: string; href: string };
  readonly ctaSecondary?: { label: string; href: string };
  readonly table?: SalaryTable;
  readonly faqs?: ReadonlyArray<SalaryFaqItem>;
}

// ── Locale-aware label packs ────────────────────────────────────────────────

interface LocalePack {
  readonly breadcrumbHome: string;
  readonly breadcrumbHub: string;
  readonly hubHref: string;
  readonly adviceLabel: string;
  readonly faqsLabel: string;
  readonly navLabel: string;
  readonly ctaPrimary: string;
  readonly ctaSecondary: string;
  readonly simulatorHref: string;
  readonly whatIfHref: string;
}

const LOCALE_PACKS: Record<SalaryLocale, LocalePack> = {
  it: {
    breadcrumbHome: 'Home',
    breadcrumbHub: 'Calcola stipendio',
    hubHref: '/calcola-stipendio/',
    adviceLabel: 'Consiglio',
    faqsLabel: 'Domande frequenti',
    navLabel: 'Sito',
    ctaPrimary: 'Calcola il tuo netto',
    ctaSecondary: 'Apri il simulatore what-if',
    simulatorHref: '/calcola-stipendio/',
    whatIfHref: '/calcola-stipendio/cosa-cambia-se/',
  },
  en: {
    breadcrumbHome: 'Home',
    breadcrumbHub: 'Calculate salary',
    hubHref: '/en/calculate-salary/',
    adviceLabel: 'Insight',
    faqsLabel: 'Frequently asked',
    navLabel: 'Site',
    ctaPrimary: 'Calculate your net',
    ctaSecondary: 'Open the what-if simulator',
    simulatorHref: '/en/calculate-salary/',
    whatIfHref: '/en/calculate-salary/what-if-scenarios/',
  },
  de: {
    breadcrumbHome: 'Startseite',
    breadcrumbHub: 'Gehalt berechnen',
    hubHref: '/de/gehalt-berechnen/',
    adviceLabel: 'Hinweis',
    faqsLabel: 'Häufige Fragen',
    navLabel: 'Site',
    ctaPrimary: 'Netto berechnen',
    ctaSecondary: 'Was-wäre-wenn-Simulator öffnen',
    simulatorHref: '/de/gehalt-berechnen/',
    whatIfHref: '/de/gehalt-berechnen/was-waere-wenn/',
  },
  fr: {
    breadcrumbHome: 'Accueil',
    breadcrumbHub: 'Calculer salaire',
    hubHref: '/fr/calculer-salaire/',
    adviceLabel: 'Conseil',
    faqsLabel: 'Questions fréquentes',
    navLabel: 'Site',
    ctaPrimary: 'Calculer votre net',
    ctaSecondary: 'Ouvrir le simulateur si',
    simulatorHref: '/fr/calculer-salaire/',
    whatIfHref: '/fr/calculer-salaire/',
  },
};

// ── Hub scenarios (6) — hand-authored per locale ────────────────────────────
//
// Each hub has a stable internal `key` (matching the IT slug) and one entry
// per supported locale. The locale entries share structure but differ in
// language. Numbers (CHF, EUR, %) are kept identical across locales because
// they describe the same fiscal facts.

type HubKey =
  | 'nuovi-frontalieri-oltre-20-km'
  | 'simula-busta-paga'
  | 'cosa-cambia-se'
  | 'confronta-stipendi'
  | 'quanto-guadagneresti-in-svizzera'
  | 'confronta-retribuzione-ral'
  | 'simula-cambio-residenza'
  | 'stima-bonus-frontaliere'
  | 'verifica-congedo-parentale'
  | 'seasonal-vs-annual-naspi';

// Note: EN/DE/FR keys are kept for legacy `nuovi-frontalieri-oltre-20-km`,
// `simula-busta-paga`, `cosa-cambia-se`, `quiz-stipendio` (now
// `quanto-guadagneresti-in-svizzera`), `confronta-stipendi` and
// `confronta-retribuzione-ral` — currently unreachable via HUB_PATH_TO_KEY
// but preserved for future expansion. New hubs (`simula-cambio-residenza`,
// `stima-bonus-frontaliere`, `verifica-congedo-parentale`) are IT-only.
// ── Over-20km hub: data derived from the live calculator ────────────────────
//
// The `nuovi-frontalieri-oltre-20-km` hub used to ship hand-typed net figures
// and a ~3.000 EUR/year delta that did not match `calculateSimulation`. The
// tiles, advice and comparison table below are now generated from the same
// engine the interactive calculator uses, so the page can never drift from the
// tool. Profile = A0N (single, no children, age 30, default rates, daily FX),
// the same scenario the table caption advertises.
const OVER20_RALS = [60000, 80000, 100000] as const;
const OVER20_FMT: Record<SalaryLocale, string> = { it: 'it-IT', en: 'en-US', de: 'de-DE', fr: 'fr-FR' };

// Annual IT-resident net in EUR for an A0N new frontaliere at the given RAL/zone.
function over20NetEUR(ral: number, zone: 'WITHIN_20KM' | 'OVER_20KM'): number {
  const r = calculateSimulation({
    ...DEFAULT_INPUTS,
    annualIncomeCHF: ral,
    children: 0,
    familyMembers: 1,
    maritalStatus: 'SINGLE',
    frontierWorkerType: 'NEW',
    distanceZone: zone,
    ticinoWithholdingTaxYear: BUILD_TARIFF_YEAR,
    expensesIT: [],
  });
  // itResident.netIncomeAnnual is in CHF; convert to EUR at the same fixed rate.
  return r.itResident.netIncomeAnnual * r.exchangeRate;
}

const round100 = (n: number): number => Math.round(n / 100) * 100;
const round10 = (n: number): number => Math.round(n / 10) * 10;

/** Netto annuo in CHF di un single senza figli entro 20 km, all'età e nel regime indicati. */
export function singleNetAnnualCHF(ral: number, age: number, frontierWorkerType: 'NEW' | 'OLD'): number {
  return calculateSimulation({
    ...DEFAULT_INPUTS,
    annualIncomeCHF: ral,
    age,
    children: 0,
    familyMembers: 1,
    maritalStatus: 'SINGLE',
    frontierWorkerType,
    distanceZone: 'WITHIN_20KM',
    ticinoWithholdingTaxYear: BUILD_TARIFF_YEAR,
    expensesIT: [],
    expensesCH: [],
  }).itResident.netIncomeAnnual;
}

/** Quanto resta di un importo in più (bonus, tredicesima) sopra un lordo di partenza, a 30 anni. */
function extraNetCHF(base: number, extra: number, frontierWorkerType: 'NEW' | 'OLD'): number {
  return round10(singleNetAnnualCHF(base + extra, 30, frontierWorkerType) - singleNetAnnualCHF(base, 30, frontierWorkerType));
}

/** Forbice dei contributi sociali sul lordo: da 30 a 55 anni, sui lordi delle pagine di netto. */
export function socialShareRange(): string {
  const share = (ral: number, age: number) => (calculateSimulation({
    ...DEFAULT_INPUTS, annualIncomeCHF: ral, age, expensesIT: [], expensesCH: [], ticinoWithholdingTaxYear: BUILD_TARIFF_YEAR,
  }).itResident.socialContributions / ral) * 100;
  const rals = [40000, 60000, 80000, 100000, 120000];
  const low = Math.min(...rals.map((ral) => share(ral, 30)));
  const high = Math.max(...rals.map((ral) => share(ral, 55)));
  return `${Math.round(low)}-${Math.round(high)}%`;
}

/** Netto annuo in meno a 55 anni rispetto a 30, single nuovo frontaliere, arrotondato a CHF 100. */
function ageNetGapCHF(ral: number): number {
  return round100(singleNetAnnualCHF(ral, 30, 'NEW') - singleNetAnnualCHF(ral, 55, 'NEW'));
}

const BONUS_BASE = 80000;
const BONUS = 10000;
/** Tredicesima compresa in un lordo annuo di CHF 80'000. */
const THIRTEENTH = Math.round(BONUS_BASE / 13 / 10) * 10;
const BONUS_NET_OLD = extraNetCHF(BONUS_BASE, BONUS, 'OLD');
const BONUS_NET_NEW = extraNetCHF(BONUS_BASE, BONUS, 'NEW');
const THIRTEENTH_NET_OLD = extraNetCHF(BONUS_BASE - THIRTEENTH, THIRTEENTH, 'OLD');
const chfIt = (value: number) => `CHF ${landingInteger(value, 'it')}`;

/** Contributi sociali mensili della busta paga d'esempio (CHF 6'000, 35 anni). */
function payslipSocialMonthly(): number {
  return round10(calculateSimulation({
    ...DEFAULT_INPUTS, annualIncomeCHF: 72000, age: 35, frontierWorkerType: 'OLD', ticinoWithholdingTaxYear: BUILD_TARIFF_YEAR, expensesIT: [],
  }).itResident.socialContributions / 12);
}

/** Righe RAL → netto dal motore: nuovo frontaliere, single, 30 anni, entro 20 km. */
function ralNetRows(tag: string): Array<{ cells: string[]; emphasized?: true }> {
  const formatInteger = (value: number) => {
    const rounded = Math.round(value);
    const absolute = Math.abs(rounded);
    if (absolute >= 1000 && absolute < 10000) {
      // it-IT's Intl data omits grouping for four-digit values; keep monthly nets consistent.
      const separator = new Intl.NumberFormat(tag)
        .formatToParts(10_000)
        .find((part) => part.type === 'group')?.value;
      if (separator) {
        const digits = String(absolute);
        return `${rounded < 0 ? '-' : ''}${digits.slice(0, -3)}${separator}${digits.slice(-3)}`;
      }
    }
    return rounded.toLocaleString(tag);
  };

  return [60000, 80000, 100000, 120000].map((ral) => {
    const r = calculateSimulation({
      ...DEFAULT_INPUTS,
      annualIncomeCHF: ral,
      healthInsuranceCHF: 0,
      ticinoWithholdingTaxYear: BUILD_TARIFF_YEAR,
      expensesIT: [],
      expensesCH: [],
    });
    const net = r.itResident.netIncomeAnnual;
    const n = (value: number) => formatInteger(round100(value));
    return {
      cells: [formatInteger(ral), `~CHF ${n(net / 12)}`, `~CHF ${n(net)}`, `~EUR ${n(net * DEFAULT_EXCHANGE_RATE)}`],
      ...(ral === 80000 ? { emphasized: true as const } : {}),
    };
  });
}

// Per-RAL { within, over, delta } EUR, computed once and reused by tile/advice/table.
// `delta` is the difference of the *rounded* within/over cells (not the raw
// values) so a reader who subtracts the two shown columns gets exactly the
// printed delta — no visible arithmetic contradiction on the indexed table
// (issue #1150).
const OVER20_ROWS = OVER20_RALS.map((ral) => {
  const within = round100(over20NetEUR(ral, 'WITHIN_20KM'));
  const over = round100(over20NetEUR(ral, 'OVER_20KM'));
  return { ral, within, over, delta: over - within };
});
// Extra annual cost of residing over 20 km, by RAL band (positive magnitude).
const OVER20_EXTRA_LO = Math.min(...OVER20_ROWS.map((r) => Math.abs(r.delta)));
const OVER20_EXTRA_HI = Math.max(...OVER20_ROWS.map((r) => Math.abs(r.delta)));
// Headline example used in the tile + advice (RAL 70.000).
const OVER20_DELTA_70K = Math.abs(round10(over20NetEUR(70000, 'OVER_20KM') - over20NetEUR(70000, 'WITHIN_20KM')));

interface Over20Text {
  readonly caption: string;
  readonly headers: ReadonlyArray<string>;
  readonly footnote: string;
  readonly extraTile: (lo: number, hi: number) => string;
  readonly advice: (delta70k: number) => string;
}

const OVER20_TEXT: Record<SalaryLocale, Over20Text> = {
  it: {
    caption: 'Differenza netto annuo: entro 20 km vs oltre 20 km (A0N, Ticino)',
    headers: ['RAL (CHF)', 'Netto entro 20 km', 'Netto oltre 20 km', 'Δ EUR/anno'],
    footnote: `Generato dal simulatore: tabelle Canton Ticino ${BUILD_TARIFF_YEAR} + IRPEF con franchigia 10.000 EUR (profilo single A0N).`,
    extraTile: (lo, hi) => `~EUR ${lo}-${hi}/anno`,
    advice: (d) => `Su una RAL di CHF 70.000, la residenza oltre 20 km (es. Milano) costa circa ${d} EUR/anno in più rispetto a una entro 20 km (es. Como), a parità di stipendio: il credito d'imposta compensa quasi tutto il prelievo svizzero aggiuntivo.`,
  },
  en: {
    caption: 'Annual net difference: within 20 km vs over 20 km (A0N, Ticino)',
    headers: ['Gross (CHF)', 'Net within 20 km', 'Net over 20 km', 'Δ EUR/year'],
    footnote: `Generated by the simulator: Canton Ticino ${BUILD_TARIFF_YEAR} tables + Italian IRPEF with EUR 10,000 allowance (single A0N profile).`,
    extraTile: (lo, hi) => `~EUR ${lo}-${hi}/year`,
    advice: (d) => `On a CHF 70,000 gross salary, residing beyond 20 km (e.g. Milan) costs roughly EUR ${d}/year more than within 20 km (e.g. Como), at the same gross pay: the tax credit offsets nearly all the extra Swiss withholding.`,
  },
  de: {
    caption: 'Nettounterschied pro Jahr: bis 20 km vs. über 20 km (A0N, Tessin)',
    headers: ['Brutto (CHF)', 'Netto bis 20 km', 'Netto über 20 km', 'Δ EUR/Jahr'],
    footnote: `Vom Simulator erzeugt: Tessin-Tabellen ${BUILD_TARIFF_YEAR} + IRPEF mit EUR 10.000 Freibetrag (Profil ledig A0N).`,
    extraTile: (lo, hi) => `~EUR ${lo}-${hi}/Jahr`,
    advice: (d) => `Bei einem Bruttogehalt von CHF 70.000 kostet der Wohnsitz über 20 km (z. B. Mailand) rund EUR ${d}/Jahr mehr als bis 20 km (z. B. Como): die Steueranrechnung gleicht die zusätzliche Schweizer Quellensteuer nahezu vollständig aus.`,
  },
  fr: {
    caption: 'Écart net annuel : moins 20 km vs plus 20 km (A0N, Tessin)',
    headers: ['Brut (CHF)', 'Net moins 20 km', 'Net plus 20 km', 'Δ EUR/an'],
    footnote: `Généré par le simulateur : barèmes Tessin ${BUILD_TARIFF_YEAR} + IRPEF avec franchise EUR 10 000 (profil célibataire A0N).`,
    extraTile: (lo, hi) => `~EUR ${lo}-${hi}/an`,
    advice: (d) => `Sur un brut de CHF 70 000, résider à plus de 20 km (ex. Milan) coûte environ EUR ${d}/an de plus qu'à moins de 20 km (ex. Côme), à brut égal : le crédit d'impôt compense presque tout le prélèvement suisse supplémentaire.`,
  },
};

function over20ExtraTile(locale: SalaryLocale): string {
  return OVER20_TEXT[locale].extraTile(OVER20_EXTRA_LO, OVER20_EXTRA_HI);
}

function over20Advice(locale: SalaryLocale): string {
  return OVER20_TEXT[locale].advice(OVER20_DELTA_70K);
}

function over20Table(locale: SalaryLocale): SalaryTable {
  const loc = OVER20_FMT[locale];
  const text = OVER20_TEXT[locale];
  return {
    caption: text.caption,
    headers: text.headers,
    rows: OVER20_ROWS.map((r) => ({
      cells: [
        r.ral.toLocaleString(loc),
        `~${r.within.toLocaleString(loc)} EUR`,
        `~${r.over.toLocaleString(loc)} EUR`,
        r.delta.toLocaleString(loc),
      ],
      ...(r.ral === 80000 ? { emphasized: true as const } : {}),
    })),
    footnote: text.footnote,
  };
}

type WhatIfProfile = Partial<Pick<SimulationInputs, 'annualIncomeCHF' | 'children' | 'familyMembers' | 'maritalStatus' | 'spouseWorks' | 'distanceZone'>>;

/** Netto annuo in CHF di un nuovo frontaliere, con la tariffa dell'anno di build. */
function whatIfNetCHF(profile: WhatIfProfile): number {
  return calculateSimulation({
    ...DEFAULT_INPUTS,
    annualIncomeCHF: 80000,
    children: 0,
    familyMembers: 1,
    maritalStatus: 'SINGLE',
    spouseWorks: false,
    frontierWorkerType: 'NEW',
    distanceZone: 'WITHIN_20KM',
    ...profile,
    ticinoWithholdingTaxYear: BUILD_TARIFF_YEAR,
    expensesIT: [],
  }).itResident.netIncomeAnnual;
}

const WHAT_IF_COUPLE = { maritalStatus: 'MARRIED', spouseWorks: true } as const;

function signedAmount(value: number, currency: 'CHF' | 'EUR', locale: SalaryLocale): string {
  const rounded = round10(value);
  const sign = rounded < 0 ? '-' : rounded > 0 ? '+' : '';
  return `${sign}${currency} ${landingInteger(Math.abs(rounded), locale)}`;
}

/** Intero col separatore delle migliaia anche sotto 10.000, che it-IT ometterebbe. */
function landingInteger(value: number, locale: SalaryLocale): string {
  const separator = { it: '.', en: ',', de: '.', fr: ' ' }[locale];
  return String(Math.round(value)).replace(/\B(?=(\d{3})+$)/g, separator);
}

function whatIfFamilyDelta(locale: SalaryLocale): string {
  return signedAmount(whatIfNetCHF({ ...WHAT_IF_COUPLE, children: 2, familyMembers: 4 }) - whatIfNetCHF({}), 'CHF', locale);
}

/**
 * Righe di `cosa-cambia-se` dal motore: prima erano scritte a mano e non
 * tornavano con il calcolatore. Il trasloco usa lo stesso scenario dell'hub
 * oltre 20 km, cosi' le due pagine non si contraddicono.
 */
function whatIfRows(locale: SalaryLocale): SalaryTableRow[] {
  const text = {
    it: { single: 'Single R0', marriage: 'Matrimonio → T0', couple: 'Sposato T0', child: 'Nascita figlio → T1', within: 'Entro 20 km', move: 'Trasloco oltre 20 km', full: '100% lavoro', part: 'Passaggio 80%', gross: 'lordi', net: 'netti' },
    en: { single: 'Single R0', marriage: 'Marriage → T0', couple: 'Married T0', child: 'Child → T1', within: 'Within 20 km', move: 'Move over 20 km', full: '100% workload', part: 'Drop to 80%', gross: 'gross', net: 'net' },
    de: { single: 'Ledig R0', marriage: 'Heirat → T0', couple: 'Verheiratet T0', child: 'Kind → T1', within: 'Bis 20 km', move: 'Umzug über 20 km', full: '100% Pensum', part: 'Reduktion 80%', gross: 'brutto', net: 'netto' },
    fr: { single: 'Célibataire R0', marriage: 'Mariage → T0', couple: 'Marié T0', child: 'Naissance enfant → T1', within: 'Moins 20 km', move: 'Déménagement plus 20 km', full: '100% travail', part: 'Passage 80%', gross: 'brut', net: 'net' },
  }[locale];
  const single = whatIfNetCHF({});
  const couple = whatIfNetCHF({ ...WHAT_IF_COUPLE, familyMembers: 2 });
  const child = whatIfNetCHF({ ...WHAT_IF_COUPLE, children: 1, familyMembers: 3 });
  const moveEUR = round100(over20NetEUR(80000, 'OVER_20KM')) - round100(over20NetEUR(80000, 'WITHIN_20KM'));
  return [
    { cells: [text.single, text.marriage, signedAmount(couple - single, 'CHF', locale)] },
    { cells: [text.couple, text.child, signedAmount(child - couple, 'CHF', locale)] },
    { cells: [text.within, text.move, signedAmount(moveEUR, 'EUR', locale)], emphasized: true },
    { cells: [text.full, text.part, `${signedAmount(-16000, 'CHF', locale)} ${text.gross} · ${signedAmount(whatIfNetCHF({ annualIncomeCHF: 64000 }) - single, 'CHF', locale)} ${text.net}`] },
  ];
}

/** Busta paga d'esempio dal motore: vecchio frontaliere A0, 35 anni, 6.000 franchi al mese. */
function payslipRows(locale: SalaryLocale): SalaryTableRow[] {
  const text = {
    it: { gross: 'Lordo', avs: 'AVS/AI/IPG', unemployment: 'Disoccupazione', other: 'LPP, infortuni e malattia (35 anni)', tax: 'Fonte A0N', net: 'Netto stimato' },
    en: { gross: 'Gross', avs: 'AVS/AI/IPG', unemployment: 'Unemployment', other: 'LPP, accident and sickness (age 35)', tax: 'Source A0N', net: 'Estimated net' },
    de: { gross: 'Brutto', avs: 'AHV/IV/EO', unemployment: 'Arbeitslosen', other: 'BVG, Unfall und Krankheit (Alter 35)', tax: 'Quelle A0N', net: 'Geschätztes Netto' },
    fr: { gross: 'Brut', avs: 'AVS/AI/APG', unemployment: 'Chômage', other: 'LPP, accidents et maladie (35 ans)', tax: 'Source A0N', net: 'Net estimé' },
  }[locale];
  const gross = 6000;
  const r = calculateSimulation({
    ...DEFAULT_INPUTS,
    annualIncomeCHF: gross * 12,
    age: 35,
    children: 0,
    familyMembers: 1,
    maritalStatus: 'SINGLE',
    spouseWorks: false,
    frontierWorkerType: 'OLD',
    distanceZone: 'WITHIN_20KM',
    ticinoWithholdingTaxYear: BUILD_TARIFF_YEAR,
    expensesIT: [],
  });
  const avs = gross * 0.053;
  const unemployment = gross * 0.011;
  const other = r.itResident.socialContributions / 12 - avs - unemployment;
  const tax = gross * ticinoTariffRateForMonthly('A0', gross, BUILD_TARIFF_YEAR);
  const percent = (amount: number) => {
    const value = ((amount / gross) * 100).toFixed(1);
    return `${locale === 'en' ? value : value.replace('.', ',')}%`;
  };
  const n = (value: number) => landingInteger(value, locale);
  const deduction = (label: string, amount: number) => ({ cells: [label, percent(amount), `-${n(amount)}`, `-${n(amount * r.exchangeRate)}`] });
  const net = gross - avs - unemployment - other - tax;
  return [
    { cells: [text.gross, '—', n(gross), `~${n(gross * r.exchangeRate)}`] },
    deduction(text.avs, avs),
    deduction(text.unemployment, unemployment),
    deduction(text.other, other),
    deduction(`${text.tax} ${BUILD_TARIFF_YEAR}`, tax),
    { cells: [text.net, '—', `~${n(net)}`, `~${n(net * r.exchangeRate)}`], emphasized: true },
  ];
}

// Mirrors the live tool's own defaults (components/calculator/
// SeasonalNaspiSimulator.tsx: grossMonthlyCHF 4300, Sumirago/fascia 1A,
// age 25, single, 8 months worked, 48 months contributed, no prior NASpI,
// EUR 5000 voluntary pension contribution) so this static preview can never
// drift from what the live simulator (portalled onto #naspi-simulator-root
// on hydration, see App.tsx) actually computes for the same inputs.
function buildSeasonalNaspiHubData(): SalaryLandingData {
  // Same municipality-lookup logic as the live component (which sorts
  // MUNICIPALITIES and defaults to 'Sumirago') so this static preview always
  // tracks whatever the component actually defaults to, even if the
  // municipality dataset changes — no hardcoded duplicate to drift out of sync.
  const defaultMunicipality = [...MUNICIPALITIES].sort((a, b) => a.name.localeCompare(b.name))
    .find((m) => m.name === 'Sumirago') ?? MUNICIPALITIES[0];
  const distanceZone: 'WITHIN_20KM' | 'OVER_20KM' = (defaultMunicipality.fascia === '1' || defaultMunicipality.fascia === '1A')
    ? 'WITHIN_20KM'
    : 'OVER_20KM';
  const base = {
    grossMonthlyCHF: 4300,
    contributedMonthsLast4Years: 48,
    monthsAlreadyIndemnifiedInQuadriennio: 0,
    age: 25,
    maritalStatus: 'SINGLE' as const,
    spouseWorks: false,
    children: 0,
    distanceZone,
    addizionaleComunalePercent: defaultMunicipality.irpefAddizionale,
    exchangeRate: DEFAULT_EXCHANGE_RATE,
    ticinoWithholdingTaxYear: BUILD_TARIFF_YEAR,
  };
  const monthsWorked = 8;
  const monthsOnNaspi = 4;
  const pensionContributionEUR = 5000;

  const continuous = calculateSeasonalScenario({ ...base, monthsWorked: 12, monthsOnNaspi: 0 });
  const seasonalNaspi = calculateSeasonalScenario({ ...base, monthsWorked, monthsOnNaspi });
  const seasonalNaspiPension = calculateSeasonalScenario({ ...base, monthsWorked, monthsOnNaspi, pensionContributionEUR });
  const seasonalNoNaspi = calculateSeasonalScenario({ ...base, monthsWorked, monthsOnNaspi: 0 });

  const fmt = (n: number) => `EUR ${Math.round(n).toLocaleString('it-IT')}`;
  const deltaEUR = continuous.netAnnualEUR - seasonalNaspi.netAnnualEUR;

  return {
    eyebrow: 'Nuovo frontaliere · Confronto stagionale vs annuale',
    tagline: `Con NASpI, ${monthsWorked} mesi lavorati portano un netto annuo inferiore di ${fmt(deltaEUR)} rispetto a 12 mesi continuativi.`,
    tiles: [
      { label: '12 mesi continuativi (netto/anno)', value: fmt(continuous.netAnnualEUR), tone: 'accent' },
      { label: `Stagionale (${monthsWorked}m) + NASpI (netto/anno)`, value: fmt(seasonalNaspi.netAnnualEUR), tone: 'warning' },
      { label: 'NASpI copre', value: '75% fino a soglia, 25% oltre', tone: 'neutral' },
      { label: 'Differenza annua', value: `-${fmt(deltaEUR)}`, tone: 'danger' },
    ],
    advice: `Lavorare tutto l'anno resta quasi sempre più conveniente sul netto: la NASpI copre solo una percentuale della retribuzione media, mai lo stipendio pieno. Un versamento a fondo pensione (qui EUR ${pensionContributionEUR.toLocaleString('it-IT')}/anno) riduce le tasse ma resta un'uscita di cassa reale. Usa il simulatore qui sotto per il tuo caso esatto.`,
    ctaPrimary: { label: 'Apri il simulatore con i tuoi dati', href: '#naspi-simulator-root' },
    table: {
      caption: `Confronto netto annuo · esempio con ${monthsWorked} mesi lavorati (Sumirago, VA)`,
      headers: ['Scenario', 'Netto annuo', 'Netto mensile equiv.'],
      rows: [
        { cells: ['12 mesi continuativi', fmt(continuous.netAnnualEUR), fmt(continuous.netMonthlyEquivalentEUR)] },
        { cells: [`Stagionale (${monthsWorked}m) + NASpI`, fmt(seasonalNaspi.netAnnualEUR), fmt(seasonalNaspi.netMonthlyEquivalentEUR)], emphasized: true },
        { cells: ['Stagionale + NASpI + fondo pensione', fmt(seasonalNaspiPension.netAnnualEUR), fmt(seasonalNaspiPension.netMonthlyEquivalentEUR)] },
        { cells: ['Stagionale senza NASpI', fmt(seasonalNoNaspi.netAnnualEUR), fmt(seasonalNoNaspi.netMonthlyEquivalentEUR)] },
      ],
      footnote: `Stima informativa (tariffa ticinese ${BUILD_TARIFF_YEAR}), non consulenza fiscale. Verifica la spettanza NASpI reale con l'INPS. Imposta i tuoi dati nel simulatore interattivo qui sotto per il calcolo esatto.`,
    },
    faqs: [
      { q: 'Conviene lavorare 12 mesi o passare a un regime stagionale con NASpI?', a: 'Quasi sempre il lavoro continuativo produce un netto annuo superiore, perché la NASpI copre solo una percentuale della retribuzione media. Può avere senso per altri motivi (tempo libero, formazione). Usa il simulatore qui sotto per il numero esatto sul tuo caso.' },
      { q: 'Un versamento a fondo pensione fa aumentare il netto?', a: 'No: riduce le tasse ma resta un\'uscita di cassa reale superiore al risparmio fiscale ottenuto.' },
      { q: 'Quanti mesi di NASpI mi restano se ne ho già percepita in passato?', a: 'Dipende dalle settimane contribuite nel quadriennio meno quelle già indennizzate: verifica sempre la spettanza reale con l\'INPS prima di pianificare uno scenario stagionale.' },
    ],
  };
}

const HUB_SCENARIOS: Record<HubKey, Partial<Record<SalaryLocale, SalaryLandingData>>> = {
  'nuovi-frontalieri-oltre-20-km': {
    it: {
      eyebrow: 'Oltre 20 km · Fuori dall’Accordo del 2020',
      tagline: 'Vivi oltre 20 km dal confine? Paghi tasse in entrambi i paesi — qui sotto quanto ti costa, per RAL.',
      tiles: [
        { label: 'Imposta alla fonte CH', value: '100%', tone: 'accent' },
        { label: 'Quota ai comuni IT', value: '0%', tone: 'neutral' },
        { label: 'Costo medio extra', value: over20ExtraTile('it'), tone: 'warning' },
        { label: 'Accordo in vigore', value: 'dal 17.07.2023', tone: 'neutral' },
      ],
      advice: over20Advice('it'),
      ctaPrimary: { label: 'Calcola il tuo netto oltre 20 km', href: '/calcola-stipendio/?tipo=NEW&zona=OVER_20KM' },
      ctaSecondary: { label: 'Vai al confronto in tabella', href: '#salary-table-caption' },
      table: over20Table('it'),
      faqs: [
        OVER20_FAQ.it[0],
        OVER20_FAQ.it[1],
        { q: 'Questa pagina sostituisce la consulenza fiscale?', a: 'No. Aiuta a capire scenari e ordini di grandezza, ma per casi particolari resta consigliabile una verifica con un professionista fiscale specializzato in frontalieri.' },
      ],
    },
    en: {
      eyebrow: 'Over 20 km · Outside the 2020 Agreement',
      tagline: 'Live more than 20 km from the border? You\'re taxed in both countries — here\'s exactly how much, by salary.',
      tiles: [
        { label: 'Swiss withholding', value: '100%', tone: 'accent' },
        { label: 'Italian commune share', value: '0%', tone: 'neutral' },
        { label: 'Median extra cost', value: over20ExtraTile('en'), tone: 'warning' },
        { label: 'Agreement in force', value: 'from 17 Jul 2023', tone: 'neutral' },
      ],
      advice: over20Advice('en'),
      ctaPrimary: { label: 'Calculate your net over 20 km', href: '/en/calculate-salary/?tipo=NEW&zona=OVER_20KM' },
      ctaSecondary: { label: 'Jump to the comparison table', href: '#salary-table-caption' },
      table: over20Table('en'),
      faqs: [
        OVER20_FAQ.en[0],
        OVER20_FAQ.en[1],
        { q: 'Does this page replace tax advice?', a: 'No. It helps you understand scenarios and orders of magnitude. For specific cases, consult a tax professional specialised in cross-border workers.' },
      ],
    },
    de: {
      eyebrow: 'Über 20 km · Ausserhalb des Abkommens von 2020',
      tagline: 'Wohnen Sie über 20 km von der Grenze? Sie werden in beiden Ländern besteuert — hier sehen Sie genau, was es kostet.',
      tiles: [
        { label: 'Schweizer Quellensteuer', value: '100%', tone: 'accent' },
        { label: 'Anteil an IT-Gemeinden', value: '0%', tone: 'neutral' },
        { label: 'Median-Mehrkosten', value: over20ExtraTile('de'), tone: 'warning' },
        { label: 'Abkommen in Kraft', value: 'ab 17.07.2023', tone: 'neutral' },
      ],
      advice: over20Advice('de'),
      ctaPrimary: { label: 'Netto über 20 km berechnen', href: '/de/gehalt-berechnen/?tipo=NEW&zona=OVER_20KM' },
      ctaSecondary: { label: 'Zur Vergleichstabelle springen', href: '#salary-table-caption' },
      table: over20Table('de'),
      faqs: [
        OVER20_FAQ.de[0],
        OVER20_FAQ.de[1],
        { q: 'Ersetzt diese Seite eine Steuerberatung?', a: 'Nein. Sie hilft, Szenarien einzuschätzen. Für Einzelfälle empfiehlt sich ein auf Grenzgänger spezialisierter Steuerberater.' },
      ],
    },
    fr: {
      eyebrow: 'Plus de 20 km · Hors Accord de 2020',
      tagline: 'Vous habitez à plus de 20 km de la frontière ? Vous payez dans les deux pays — voici combien, par salaire.',
      tiles: [
        { label: 'Impôt à la source CH', value: '100%', tone: 'accent' },
        { label: 'Part aux communes IT', value: '0%', tone: 'neutral' },
        { label: 'Coût médian extra', value: over20ExtraTile('fr'), tone: 'warning' },
        { label: 'Accord en vigueur', value: 'depuis le 17.07.2023', tone: 'neutral' },
      ],
      advice: over20Advice('fr'),
      ctaPrimary: { label: 'Calculer votre net plus de 20 km', href: '/fr/calculer-salaire/?tipo=NEW&zona=OVER_20KM' },
      ctaSecondary: { label: 'Aller au tableau de comparaison', href: '#salary-table-caption' },
      table: over20Table('fr'),
      faqs: [
        OVER20_FAQ.fr[0],
        OVER20_FAQ.fr[1],
        { q: 'Cette page remplace-t-elle un conseil fiscal ?', a: 'Non. Elle aide à comprendre les scénarios. Pour les cas particuliers, consultez un fiscaliste spécialisé frontaliers.' },
      ],
    },
  },

  'simula-busta-paga': {
    it: {
      eyebrow: `Busta paga frontaliere · Ticino ${BUILD_TARIFF_YEAR}`,
      tagline: 'Cosa trattengono davvero dalla tua busta paga: voce per voce, dal lordo al netto in CHF e EUR.',
      tiles: [
        { label: 'AVS / AI / IPG', value: '5,3%', tone: 'accent' },
        { label: 'Disoccupazione', value: '1,1%', tone: 'accent' },
        { label: 'LPP per età', value: '7-18%', tone: 'warning' },
        { label: 'Fonte cantonale', value: 'A-H / R-U', tone: 'neutral' },
      ],
      advice: `Su CHF 6.000/mese di lordo, a 35 anni i contributi sociali tolgono circa CHF ${payslipSocialMonthly()} prima ancora dell'imposta alla fonte: pianifica i flussi conoscendo il netto vero, non il lordo.`,
      ctaPrimary: { label: 'Apri il simulatore', href: '/calcola-stipendio/' },
      ctaSecondary: { label: 'Cosa cambia se… (what-if)', href: '/calcola-stipendio/cosa-cambia-se/' },
      table: {
        caption: 'Esempio busta paga: lordo CHF 6.000/mese (vecchio frontaliere, tabella A0N, Lugano)',
        headers: ['Voce', 'Aliquota', 'CHF/mese', 'EUR/mese'],
        rows: payslipRows('it'),
        footnote: 'Stima per scopi illustrativi. Il netto reale dipende da tabella fonte, comune, contratto LPP e benefit.',
      },
      faqs: [
        { q: 'Cosa include il netto della busta paga svizzera?', a: 'È il lordo meno AVS/AI/IPG (5,3%), AC (1,1%), LAA, IJM, LPP per fascia d\'età, e imposta alla fonte cantonale. Non include 13ª, benefit o assicurazioni complementari.' },
        { q: 'La 13ª è obbligatoria?', a: 'Dipende dal CCL settoriale. In Ticino la maggior parte dei settori la prevede; verifica sempre il contratto.' },
        { q: 'Il netto in EUR è fisso?', a: 'No: dipende dal cambio CHF/EUR del giorno. Il simulatore usa il tasso di mercato rilevato da TwelveData; valuta la sensibilità con scarti ±2%.' },
      ],
    },
    en: {
      eyebrow: `Cross-border payslip · Ticino ${BUILD_TARIFF_YEAR}`,
      tagline: 'See exactly what gets withheld from your paycheck: line by line, from gross to net in CHF and EUR.',
      tiles: [
        { label: 'AVS / AI / IPG', value: '5.3%', tone: 'accent' },
        { label: 'Unemployment', value: '1.1%', tone: 'accent' },
        { label: 'LPP by age', value: '7-18%', tone: 'warning' },
        { label: 'Cantonal source', value: 'A · B · C · H', tone: 'neutral' },
      ],
      advice: `On a CHF 6,000/month gross, at 35 social charges take about CHF ${payslipSocialMonthly()} before source tax: plan cash flow on the real net, not the headline gross.`,
      ctaPrimary: { label: 'Open the simulator', href: '/en/calculate-salary/' },
      ctaSecondary: { label: 'What-if simulator', href: '/en/calculate-salary/what-if-scenarios/' },
      table: {
        caption: 'Sample payslip: CHF 6,000/month gross (A0N, Lugano)',
        headers: ['Line', 'Rate', 'CHF/month', 'EUR/month'],
        rows: payslipRows('en'),
        footnote: 'Illustrative only. Actual net depends on source-tax table, municipality, LPP plan and benefits.',
      },
      faqs: [
        { q: 'What does the Swiss net payslip include?', a: 'Gross minus AVS/AI/IPG (5.3%), unemployment (1.1%), accident, daily sickness, LPP by age bracket and cantonal source tax. It excludes 13th-month pay, benefits and supplementary insurance.' },
        { q: 'Is the 13th-month mandatory?', a: 'It depends on the sectoral CCL. Most Ticino sectors require it; always check your contract.' },
        { q: 'Is the EUR net fixed?', a: 'No: it depends on the CHF/EUR exchange rate. The simulator uses the market rate from TwelveData; stress-test with ±2% swings.' },
      ],
    },
    de: {
      eyebrow: `Grenzgänger-Lohnabrechnung · Tessin ${BUILD_TARIFF_YEAR}`,
      tagline: 'Was wirklich vom Lohn abgezogen wird: jede Position einzeln, vom Brutto bis zum Netto in CHF und EUR.',
      tiles: [
        { label: 'AHV / IV / EO', value: '5,3%', tone: 'accent' },
        { label: 'Arbeitslosen', value: '1,1%', tone: 'accent' },
        { label: 'BVG nach Alter', value: '7-18%', tone: 'warning' },
        { label: 'Kantonale Quelle', value: 'A · B · C · H', tone: 'neutral' },
      ],
      advice: `Bei CHF 6.000/Monat brutto entfallen mit 35 Jahren schon rund CHF ${payslipSocialMonthly()} auf Sozialabgaben — plane mit dem echten Netto, nicht mit dem Brutto.`,
      ctaPrimary: { label: 'Simulator öffnen', href: '/de/gehalt-berechnen/' },
      ctaSecondary: { label: 'Was-wäre-wenn-Simulator', href: '/de/gehalt-berechnen/was-waere-wenn/' },
      table: {
        caption: 'Beispiel-Lohnabrechnung: CHF 6.000/Monat brutto (A0N, Lugano)',
        headers: ['Position', 'Satz', 'CHF/Monat', 'EUR/Monat'],
        rows: payslipRows('de'),
        footnote: 'Nur illustrativ. Das tatsächliche Netto hängt von Quellensteuer-Tabelle, Gemeinde, BVG-Plan und Zusatzleistungen ab.',
      },
      faqs: [
        { q: 'Was umfasst das Schweizer Netto?', a: 'Brutto abzüglich AHV/IV/EO (5,3 %), Arbeitslosen (1,1 %), Unfall, Krankentaggeld, BVG nach Alter und kantonale Quellensteuer. Ohne 13. Monatslohn, Zusatzleistungen und Versicherungen.' },
        { q: 'Ist der 13. Monatslohn obligatorisch?', a: 'Hängt vom Branchen-GAV ab. In den meisten Tessiner Branchen ja — Vertrag prüfen.' },
        { q: 'Ist das EUR-Netto fix?', a: 'Nein, es hängt vom CHF/EUR-Kurs ab. Der Simulator nutzt den Marktkurs von TwelveData; rechne mit ±2 % Schwankungsbreite.' },
      ],
    },
    fr: {
      eyebrow: `Fiche de paie frontalier · Tessin ${BUILD_TARIFF_YEAR}`,
      tagline: 'Ce qui est vraiment retenu sur votre fiche de paie : poste par poste, du brut au net en CHF et EUR.',
      tiles: [
        { label: 'AVS / AI / APG', value: '5,3%', tone: 'accent' },
        { label: 'Chômage', value: '1,1%', tone: 'accent' },
        { label: 'LPP par âge', value: '7-18%', tone: 'warning' },
        { label: 'Source cantonale', value: 'A · B · C · H', tone: 'neutral' },
      ],
      advice: `Sur CHF 6 000/mois brut, à 35 ans les cotisations sociales prélèvent déjà environ CHF ${payslipSocialMonthly()} avant l'impôt à la source — raisonnez sur le vrai net, pas le brut affiché.`,
      ctaPrimary: { label: 'Ouvrir le simulateur', href: '/fr/calculer-salaire/' },
      ctaSecondary: { label: 'Simulateur et-si', href: '/fr/calculer-salaire/' },
      table: {
        caption: 'Exemple fiche de paie : CHF 6 000/mois brut (A0N, Lugano)',
        headers: ['Poste', 'Taux', 'CHF/mois', 'EUR/mois'],
        rows: payslipRows('fr'),
        footnote: 'Illustration uniquement. Le net réel dépend du barème source, de la commune, du plan LPP et des avantages.',
      },
      faqs: [
        { q: 'Que contient le net suisse ?', a: 'Le brut moins AVS/AI/APG (5,3 %), chômage (1,1 %), accident, indemnités journalières maladie, LPP selon l\'âge et impôt à la source cantonal. Hors 13e mois, avantages et assurances complémentaires.' },
        { q: 'Le 13e mois est-il obligatoire ?', a: 'Cela dépend de la CCT sectorielle. Au Tessin la plupart des secteurs l\'imposent — vérifiez votre contrat.' },
        { q: 'Le net en EUR est-il fixe ?', a: 'Non : il dépend du taux CHF/EUR. Le simulateur utilise le taux de marché relevé par TwelveData ; testez ±2 % de variation.' },
      ],
    },
  },

  'cosa-cambia-se': {
    it: {
      eyebrow: 'What-if simulator · Frontaliere',
      tagline: 'Vari un parametro alla volta — stato civile, distanza, figli, % lavoro — e vedi l\'impatto sul netto.',
      tiles: [
        { label: 'Parametri variabili', value: '6+', tone: 'accent' },
        { label: 'Fonte tabella', value: 'R → T', tone: 'warning' },
        { label: 'Distanza confine', value: '≤20 vs >20 km', tone: 'danger' },
        { label: 'Output', value: 'Δ in CHF + EUR', tone: 'success' },
      ],
      advice: `Passare da single a sposato con due figli cambia il netto annuo di circa ${whatIfFamilyDelta('it')} con 80.000 franchi lordi, assegni familiari compresi: simula prima di firmare un contratto o cambiare residenza.`,
      ctaPrimary: { label: 'Apri il what-if', href: '/calcola-stipendio/cosa-cambia-se/' },
      ctaSecondary: { label: 'Vai al simulatore base', href: '/calcola-stipendio/' },
      table: {
        caption: 'Esempi delta netto annuo a parità di lordo CHF 80.000',
        headers: ['Scenario base', 'Variazione', 'Delta netto/anno'],
        rows: whatIfRows('it'),
        footnote: `Stime del calcolatore con le tabelle Ticino ${BUILD_TARIFF_YEAR}: nuovo frontaliere, coniuge che lavora, assegni familiari compresi. Il simulatore calcola il tuo caso.`,
      },
      faqs: [
        { q: 'Quali parametri posso variare?', a: 'Stato civile, figli a carico, distanza dal confine, percentuale di lavoro, cantone, fascia d\'età LPP, comune di residenza.' },
        { q: 'Posso confrontare due scenari fianco a fianco?', a: 'Sì: il what-if mostra il delta netto in CHF e EUR, evidenziando le voci più impattate (fonte, LPP, IRPEF).' },
        { q: 'Posso esportare il risultato?', a: 'Sì, in PDF per condividerlo con commercialista o datore di lavoro durante la trattativa salariale.' },
      ],
    },
    en: {
      eyebrow: 'What-if simulator · Cross-border',
      tagline: 'Tweak one parameter at a time — marital status, distance, kids, work share — and see the net impact.',
      tiles: [
        { label: 'Variable parameters', value: '6+', tone: 'accent' },
        { label: 'Source table', value: 'R → T', tone: 'warning' },
        { label: 'Border distance', value: '≤20 vs >20 km', tone: 'danger' },
        { label: 'Output', value: 'Δ in CHF + EUR', tone: 'success' },
      ],
      advice: `Going from single to married with two children changes annual net by about ${whatIfFamilyDelta('en')} on CHF 80,000 gross, family allowances included: simulate before signing a contract or moving home.`,
      ctaPrimary: { label: 'Open what-if', href: '/en/calculate-salary/what-if-scenarios/' },
      ctaSecondary: { label: 'Go to base simulator', href: '/en/calculate-salary/' },
      table: {
        caption: 'Annual net delta examples at CHF 80,000 gross',
        headers: ['Base scenario', 'Change', 'Net delta/year'],
        rows: whatIfRows('en'),
        footnote: `Calculator estimates on Ticino ${BUILD_TARIFF_YEAR} tables: new cross-border worker, working spouse, family allowances included. The simulator computes your own case.`,
      },
      faqs: [
        { q: 'Which parameters can I change?', a: 'Marital status, dependent children, distance from the border, work share, canton, LPP age bracket, municipality.' },
        { q: 'Can I compare two scenarios side-by-side?', a: 'Yes: the what-if shows net delta in CHF and EUR, highlighting the most impacted lines (source tax, LPP, IRPEF).' },
        { q: 'Can I export the result?', a: 'Yes, as PDF to share with your accountant or employer during salary negotiation.' },
      ],
    },
    de: {
      eyebrow: 'Was-wäre-wenn-Simulator · Grenzgänger',
      tagline: 'Einen Parameter ändern — Familienstand, Distanz, Kinder, Pensum — und die Netto-Wirkung sehen.',
      tiles: [
        { label: 'Variable Parameter', value: '6+', tone: 'accent' },
        { label: 'Quellentabelle', value: 'R → T', tone: 'warning' },
        { label: 'Grenzdistanz', value: '≤20 vs >20 km', tone: 'danger' },
        { label: 'Ergebnis', value: 'Δ in CHF + EUR', tone: 'success' },
      ],
      advice: `Von ledig zu verheiratet mit zwei Kindern ändert sich das Jahresnetto bei 80.000 Franken brutto um rund ${whatIfFamilyDelta('de')}, Familienzulagen inbegriffen: vor Vertragsunterschrift simulieren.`,
      ctaPrimary: { label: 'Was-wäre-wenn öffnen', href: '/de/gehalt-berechnen/was-waere-wenn/' },
      ctaSecondary: { label: 'Zum Basis-Simulator', href: '/de/gehalt-berechnen/' },
      table: {
        caption: 'Jahresnetto-Differenz bei Brutto CHF 80.000',
        headers: ['Basis', 'Änderung', 'Netto-Differenz/Jahr'],
        rows: whatIfRows('de'),
        footnote: `Schätzung des Rechners mit den Tessiner Tarifen ${BUILD_TARIFF_YEAR}: neuer Grenzgänger, erwerbstätiger Ehepartner, Familienzulagen inbegriffen. Der Simulator rechnet Ihren konkreten Fall.`,
      },
      faqs: [
        { q: 'Welche Parameter kann ich ändern?', a: 'Familienstand, unterhaltsberechtigte Kinder, Grenzdistanz, Pensum, Kanton, BVG-Altersband, Wohngemeinde.' },
        { q: 'Kann ich zwei Szenarien nebeneinander vergleichen?', a: 'Ja: Der Was-wäre-wenn zeigt die Netto-Differenz in CHF und EUR und hebt die am stärksten betroffenen Positionen hervor.' },
        { q: 'Kann ich das Ergebnis exportieren?', a: 'Ja, als PDF zur Weitergabe an Treuhänder oder Arbeitgeber bei Gehaltsverhandlungen.' },
      ],
    },
    fr: {
      eyebrow: 'Simulateur et-si · Frontalier',
      tagline: 'Modifiez un paramètre à la fois — état civil, distance, enfants, taux — et voyez l\'impact net.',
      tiles: [
        { label: 'Paramètres variables', value: '6+', tone: 'accent' },
        { label: 'Barème source', value: 'R → T', tone: 'warning' },
        { label: 'Distance frontière', value: '≤20 vs >20 km', tone: 'danger' },
        { label: 'Sortie', value: 'Δ en CHF + EUR', tone: 'success' },
      ],
      advice: `Passer de célibataire à marié avec deux enfants change le net annuel d'environ ${whatIfFamilyDelta('fr')} avec 80 000 francs bruts, allocations familiales comprises : simulez avant de signer.`,
      ctaPrimary: { label: 'Ouvrir et-si', href: '/fr/calculer-salaire/' },
      ctaSecondary: { label: 'Aller au simulateur de base', href: '/fr/calculer-salaire/' },
      table: {
        caption: 'Exemples de delta net annuel à brut CHF 80 000',
        headers: ['Scénario de base', 'Changement', 'Delta net/an'],
        rows: whatIfRows('fr'),
        footnote: `Estimations du calculateur avec les barèmes Tessin ${BUILD_TARIFF_YEAR} : nouveau frontalier, conjoint qui travaille, allocations familiales comprises. Le simulateur calcule votre cas.`,
      },
      faqs: [
        { q: 'Quels paramètres puis-je modifier ?', a: 'État civil, enfants à charge, distance frontière, taux d\'activité, canton, tranche d\'âge LPP, commune.' },
        { q: 'Puis-je comparer deux scénarios côte à côte ?', a: 'Oui : l\'et-si montre le delta net en CHF et EUR, mettant en évidence les postes les plus impactés (source, LPP, IRPEF).' },
        { q: 'Puis-je exporter le résultat ?', a: 'Oui, en PDF pour le partager avec votre fiscaliste ou employeur en négociation salariale.' },
      ],
    },
  },

  'confronta-stipendi': {
    it: {
      eyebrow: 'Confronto Ticino vs Italia',
      tagline: 'Stesso ruolo, due paesi: stipendio netto reale dopo tasse, contributi e costo della vita.',
      tiles: [
        { label: 'Mediana lorda al mese in Ticino (UST 2024)', value: 'CHF 5.708', tone: 'success' },
        { label: 'Netto annuo su CHF 60.000 lordi, nuovo frontaliere single', value: 'CHF 40.100', tone: 'warning' },
        { label: 'Vignetta autostradale svizzera', value: 'CHF 40/anno', tone: 'danger' },
        { label: 'LAMal da 26 anni, residenti in Italia, senza infortuni (UFSP 2027)', value: '307-509 CHF/m', tone: 'warning' },
      ],
      advice: 'CHF 70.000 a Lugano valgono ~EUR 47.000 netti in tasca dopo trasporto + LAMal: confrontalo con un\'offerta da EUR 40.000 a Milano per capire il vero margine.',
      ctaPrimary: { label: 'Apri il confronto', href: '/calcola-stipendio/' },
      ctaSecondary: { label: 'Confronta offerte specifiche', href: JOBS_HREF.it },
      table: {
        caption: 'Ruolo equivalente in Ticino vs Lombardia (sviluppatore senior)',
        headers: ['Voce', 'Ticino', 'Italia'],
        rows: [
          { cells: ['Lordo annuo', 'CHF 85.000', 'EUR 50.000'] },
          { cells: ['Netto annuo', '~CHF 64.000 (~EUR 67.000)', '~EUR 30.500'], emphasized: true },
          { cells: ['Trasporto CH', '-EUR 3.500', '—'] },
          { cells: ['Cassa malati', '-CHF 4.800', 'inclusa SSN'] },
          { cells: ['Netto in tasca', '~EUR 58.000', '~EUR 30.500'] },
        ],
        footnote: 'Approssimazioni per profilo single 30 anni, Como vs Milano. Il simulatore calcola il tuo caso.',
      },
      faqs: [
        { q: 'Conviene sempre lavorare in Svizzera?', a: 'Quasi sempre per il netto in tasca, ma dipende da costi accessori: trasporto, cassa malati, e tempo di pendolarismo (costo-opportunità).' },
        { q: 'Conta la qualità della vita?', a: 'Sì: 2 h/giorno di pendolarismo equivalgono a ~10% in meno di tempo libero — fattorizzalo nelle scelte.' },
        { q: 'Posso confrontare profili diversi?', a: 'Sì: lo strumento varia ruolo, livello, settore e città in entrambi i paesi.' },
      ],
    },
    en: {
      eyebrow: 'Ticino vs Italy comparison',
      tagline: 'Same role, two countries: real net pay after tax, contributions and cost of living.',
      tiles: [
        { label: 'Gross monthly median in Ticino (FSO 2024)', value: 'CHF 5,708', tone: 'success' },
        { label: 'Yearly net on CHF 60,000 gross, single new cross-border worker', value: 'CHF 40,100', tone: 'warning' },
        { label: 'Swiss motorway vignette', value: 'CHF 40/year', tone: 'danger' },
        { label: 'LAMal from 26, living in Italy, no accident cover (FOPH 2027)', value: '307-509 CHF/mo', tone: 'warning' },
      ],
      advice: 'CHF 70,000 in Lugano nets ~EUR 47,000 in pocket after travel + LAMal: weigh it against an EUR 40,000 Milan offer to see the true margin.',
      ctaPrimary: { label: 'Open the comparison', href: '/en/calculate-salary/' },
      ctaSecondary: { label: 'Compare specific offers', href: JOBS_HREF.en },
      table: {
        caption: 'Equivalent role: Ticino vs Lombardy (senior developer)',
        headers: ['Line', 'Ticino', 'Italy'],
        rows: [
          { cells: ['Annual gross', 'CHF 85,000', 'EUR 50,000'] },
          { cells: ['Annual net', '~CHF 64,000 (~EUR 67,000)', '~EUR 30,500'], emphasized: true },
          { cells: ['CH transport', '-EUR 3,500', '—'] },
          { cells: ['Health insurance', '-CHF 4,800', 'SSN included'] },
          { cells: ['Net in pocket', '~EUR 58,000', '~EUR 30,500'] },
        ],
        footnote: 'Approx. for single 30 y/o, Como vs Milan. Use the simulator for your case.',
      },
      faqs: [
        { q: 'Is Switzerland always worth it?', a: 'Usually for net pay, but it depends on side costs: commute, health insurance, and commute time (opportunity cost).' },
        { q: 'Does quality of life matter?', a: 'Yes: 2 h/day commute equals ~10 % less free time — factor it into your choice.' },
        { q: 'Can I compare different profiles?', a: 'Yes: the tool varies role, seniority, sector and city across both countries.' },
      ],
    },
    de: {
      eyebrow: 'Tessin vs. Italien Vergleich',
      tagline: 'Gleiche Rolle, zwei Länder: tatsächliches Netto nach Steuern, Abgaben und Lebenskosten.',
      tiles: [
        { label: 'Bruttomedian pro Monat im Tessin (BFS 2024)', value: 'CHF 5.708', tone: 'success' },
        { label: 'Jahresnetto bei CHF 60.000 brutto, lediger neuer Grenzgänger', value: 'CHF 40.100', tone: 'warning' },
        { label: 'Schweizer Autobahnvignette', value: 'CHF 40/Jahr', tone: 'danger' },
        { label: 'KVG ab 26, Wohnsitz Italien, ohne Unfall (BAG 2027)', value: '307-509 CHF/Mt', tone: 'warning' },
      ],
      advice: 'CHF 70.000 in Lugano ergeben ~EUR 47.000 netto nach Pendel + LAMal: vergleichen Sie mit EUR 40.000 in Mailand, um die echte Marge zu sehen.',
      ctaPrimary: { label: 'Vergleich öffnen', href: '/de/gehalt-berechnen/' },
      ctaSecondary: { label: 'Spezifische Angebote vergleichen', href: JOBS_HREF.de },
      table: {
        caption: 'Gleichwertige Rolle: Tessin vs. Lombardei (Senior-Entwickler)',
        headers: ['Position', 'Tessin', 'Italien'],
        rows: [
          { cells: ['Brutto Jahr', 'CHF 85.000', 'EUR 50.000'] },
          { cells: ['Netto Jahr', '~CHF 64.000 (~EUR 67.000)', '~EUR 30.500'], emphasized: true },
          { cells: ['CH-Transport', '-EUR 3.500', '—'] },
          { cells: ['Krankenkasse', '-CHF 4.800', 'SSN inklusive'] },
          { cells: ['Netto in der Tasche', '~EUR 58.000', '~EUR 30.500'] },
        ],
        footnote: 'Richtwerte für Single 30 J., Como vs. Mailand. Nutzen Sie den Simulator für Ihren Fall.',
      },
      faqs: [
        { q: 'Lohnt sich die Schweiz immer?', a: 'Meist beim Netto, aber abhängig von Nebenkosten: Pendel, Krankenkasse, Pendelzeit (Opportunitätskosten).' },
        { q: 'Zählt Lebensqualität?', a: 'Ja: 2 h/Tag Pendel = ~10 % weniger Freizeit. In die Entscheidung einbeziehen.' },
        { q: 'Kann ich verschiedene Profile vergleichen?', a: 'Ja: das Tool variiert Rolle, Senioritätsstufe, Branche und Stadt in beiden Ländern.' },
      ],
    },
    fr: {
      eyebrow: 'Comparaison Tessin vs Italie',
      tagline: 'Même rôle, deux pays : salaire net réel après impôts, cotisations et coût de la vie.',
      tiles: [
        { label: 'Médiane brute mensuelle au Tessin (OFS 2024)', value: 'CHF 5 708', tone: 'success' },
        { label: 'Net annuel sur CHF 60 000 bruts, nouveau frontalier célibataire', value: 'CHF 40 100', tone: 'warning' },
        { label: 'Vignette autoroutière suisse', value: 'CHF 40/an', tone: 'danger' },
        { label: 'LAMal dès 26 ans, résidents en Italie, sans accident (OFSP 2027)', value: '307-509 CHF/m', tone: 'warning' },
      ],
      advice: 'CHF 70 000 à Lugano valent ~EUR 47 000 nets après transport + LAMal : comparez avec une offre EUR 40 000 à Milan pour la vraie marge.',
      ctaPrimary: { label: 'Ouvrir la comparaison', href: '/fr/calculer-salaire/' },
      ctaSecondary: { label: 'Comparer des offres précises', href: JOBS_HREF.fr },
      table: {
        caption: 'Rôle équivalent : Tessin vs Lombardie (dév. senior)',
        headers: ['Poste', 'Tessin', 'Italie'],
        rows: [
          { cells: ['Brut annuel', 'CHF 85 000', 'EUR 50 000'] },
          { cells: ['Net annuel', '~CHF 64 000 (~EUR 67 000)', '~EUR 30 500'], emphasized: true },
          { cells: ['Transport CH', '-EUR 3 500', '—'] },
          { cells: ['Caisse maladie', '-CHF 4 800', 'SSN inclus'] },
          { cells: ['Net en poche', '~EUR 58 000', '~EUR 30 500'] },
        ],
        footnote: 'Estimations pour célibataire 30 ans, Côme vs Milan. Le simulateur calcule votre cas.',
      },
      faqs: [
        { q: 'La Suisse est-elle toujours plus intéressante ?', a: 'Souvent pour le net, mais selon les coûts annexes : transport, caisse maladie, temps de trajet (coût d\'opportunité).' },
        { q: 'La qualité de vie compte-t-elle ?', a: 'Oui : 2 h/jour de trajet = ~10 % de temps libre en moins. À intégrer dans le choix.' },
        { q: 'Puis-je comparer différents profils ?', a: 'Oui : l\'outil fait varier rôle, séniorité, secteur et ville dans les deux pays.' },
      ],
    },
  },

  'quanto-guadagneresti-in-svizzera': {
    it: {
      eyebrow: 'Quiz stipendio',
      tagline: 'Tre domande su settore, esperienza e provincia per un\'idea del lordo mensile in Ticino.',
      tiles: [
        { label: 'Domande', value: '3', tone: 'accent' },
        { label: 'Settori', value: '12', tone: 'success' },
        { label: 'Livelli di esperienza', value: '4', tone: 'neutral' },
        { label: 'Province', value: '7', tone: 'neutral' },
      ],
      advice: 'Il risultato mostra il lordo del settore e il netto da nuovo e da vecchio frontaliere, calcolato come nel calcolatore. Per la tua situazione inserisci i tuoi dati.',
      ctaPrimary: { label: 'Calcola il netto dal lordo', href: '/calcola-stipendio/' },
      ctaSecondary: { label: 'Vedi le offerte di lavoro', href: JOBS_HREF.it },
      table: {
        caption: 'Cosa chiede il quiz',
        headers: ['Passo', 'Domanda', 'Scelte'],
        rows: [
          { cells: ['1', 'In quale settore lavori?', '12 settori'] },
          { cells: ['2', 'Quanta esperienza hai?', 'da junior a oltre 10 anni'] },
          { cells: ['3', 'Da quale provincia parti?', 'Como, Varese, Verbano-Cusio-Ossola, Sondrio, Milano, Lecco, Novara'] },
        ],
        footnote: 'Lordo: USTAT, Rilevazione della struttura dei salari 2024, settore privato in Ticino. Netto: persona sola senza figli, 30 anni, Comune entro 20 km.',
      },
      faqs: [
        { q: 'Il quiz è gratuito?', a: 'Sì, senza registrazione.' },
        { q: 'Il risultato è il mio netto?', a: 'È una stima per una persona sola senza figli di 30 anni, da nuovo e da vecchio frontaliere. Con stato civile, figli o età diversi il netto cambia: usa il calcolatore.' },
        { q: 'Gli stipendi sono dati ufficiali?', a: 'Sì: quartili e mediana vengono dalla rilevazione USTAT 2024. La rilevazione non distingue gli anni di esperienza: il punto scelto per ogni livello è una nostra convenzione, dichiarata nel risultato.' },
      ],
    },
    en: {
      eyebrow: 'Weekly tax quiz',
      tagline: '5 questions, 8 minutes: test how much you really know about taxes, contributions and allowances.',
      tiles: [
        { label: 'Questions', value: '5 / 5', tone: 'accent' },
        { label: 'Topic areas', value: '4 themes', tone: 'success' },
        { label: 'Duration', value: '6-8 min', tone: 'neutral' },
        { label: 'Total pool', value: '20 quizzes', tone: 'warning' },
      ],
      advice: 'The quiz is educational: every wrong answer unlocks an explanation with the underlying rule. Run it before a salary negotiation.',
      ctaPrimary: { label: 'Start the quiz', href: '/en/calculate-salary/salary-quiz/' },
      ctaSecondary: { label: 'Go to the simulator', href: '/en/calculate-salary/' },
      table: {
        caption: 'Topics covered by the 20-question pool',
        headers: ['Area', 'Example question', 'Quizzes in pool'],
        rows: [
          { cells: ['Swiss tax', 'Source-tax rates table A/B/C', '5'] },
          { cells: ['Italian tax', 'EUR 10,000 allowance and tax credit', '5'], emphasized: true },
          { cells: ['Contributions', 'AVS 5.3% · LPP by age', '5'] },
          { cells: ['Permits & LAMal', 'Permit G vs B · opt-in right', '5'] },
        ],
        footnote: 'Questions rotate quarterly to reflect regulatory updates.',
      },
      faqs: [
        { q: 'Is the quiz free?', a: 'Yes, completely. No sign-up required to try it.' },
        { q: 'What happens when I get it wrong?', a: 'Each wrong answer shows the step-by-step explanation and the regulatory reference. It is built to teach.' },
        { q: 'Can I retake it?', a: 'Yes: every week 5 new questions are drawn from the 20-question pool.' },
      ],
    },
    de: {
      eyebrow: 'Wöchentliches Steuerquiz',
      tagline: '5 Fragen, 8 Minuten: testen Sie Ihr Wissen zu Steuern, Beiträgen und Freibeträgen.',
      tiles: [
        { label: 'Fragen', value: '5 / 5', tone: 'accent' },
        { label: 'Themenbereiche', value: '4 Themen', tone: 'success' },
        { label: 'Dauer', value: '6-8 Min', tone: 'neutral' },
        { label: 'Gesamtpool', value: '20 Quizfragen', tone: 'warning' },
      ],
      advice: 'Das Quiz ist auch lehrreich: jede falsche Antwort liefert die Erklärung mit Rechtsgrundlage. Ideal vor einer Gehaltsverhandlung.',
      ctaPrimary: { label: 'Quiz starten', href: '/de/gehalt-berechnen/gehaltsquiz/' },
      ctaSecondary: { label: 'Zum Simulator', href: '/de/gehalt-berechnen/' },
      table: {
        caption: 'Themen im 20-Fragen-Pool',
        headers: ['Bereich', 'Beispiel-Frage', 'Quizfragen im Pool'],
        rows: [
          { cells: ['CH-Steuern', 'Quellensteuersätze Tabelle A/B/C', '5'] },
          { cells: ['IT-Steuern', 'EUR 10.000 Freibetrag und Steueranrechnung', '5'], emphasized: true },
          { cells: ['Beiträge', 'AHV 5,3 % · BVG nach Alter', '5'] },
          { cells: ['Bewilligungen & LAMal', 'G vs B · Optionsrecht', '5'] },
        ],
        footnote: 'Fragen rotieren quartalsweise und spiegeln Gesetzesänderungen wider.',
      },
      faqs: [
        { q: 'Ist das Quiz kostenlos?', a: 'Ja, komplett. Keine Registrierung erforderlich.' },
        { q: 'Was passiert bei falscher Antwort?', a: 'Jede falsche Antwort zeigt die Schritt-für-Schritt-Erklärung und Rechtsgrundlage. Lerneffekt eingebaut.' },
        { q: 'Kann ich es wiederholen?', a: 'Ja: jede Woche werden 5 neue Fragen aus dem 20-Fragen-Pool gezogen.' },
      ],
    },
    fr: {
      eyebrow: 'Quiz fiscal hebdomadaire',
      tagline: '5 questions, 8 minutes : testez vos connaissances sur impôts, cotisations et franchise.',
      tiles: [
        { label: 'Questions', value: '5 / 5', tone: 'accent' },
        { label: 'Domaines', value: '4 thèmes', tone: 'success' },
        { label: 'Durée', value: '6-8 min', tone: 'neutral' },
        { label: 'Pool total', value: '20 quiz', tone: 'warning' },
      ],
      advice: 'Le quiz est pédagogique : chaque mauvaise réponse débloque une explication avec référence. Idéal avant une négo salariale.',
      ctaPrimary: { label: 'Démarrer le quiz', href: '/fr/calculer-salaire/quiz-salaire/' },
      ctaSecondary: { label: 'Aller au simulateur', href: '/fr/calculer-salaire/' },
      table: {
        caption: 'Domaines couverts par le pool de 20 questions',
        headers: ['Domaine', 'Exemple de question', 'Quiz dans le pool'],
        rows: [
          { cells: ['Fiscalité CH', 'Taux impôt source A/B/C', '5'] },
          { cells: ['Fiscalité IT', 'Franchise EUR 10 000 et crédit d’impôt', '5'], emphasized: true },
          { cells: ['Cotisations', 'AVS 5,3 % · LPP par âge', '5'] },
          { cells: ['Permis & LAMal', 'Permis G vs B · droit d\'option', '5'] },
        ],
        footnote: 'Les questions tournent chaque trimestre pour refléter les mises à jour.',
      },
      faqs: [
        { q: 'Le quiz est-il gratuit ?', a: 'Oui, totalement. Aucune inscription requise pour essayer.' },
        { q: 'Que se passe-t-il si je me trompe ?', a: 'Chaque mauvaise réponse affiche l\'explication pas à pas et la référence. Conçu pour apprendre.' },
        { q: 'Puis-je le refaire ?', a: 'Oui : chaque semaine 5 nouvelles questions sont tirées du pool de 20.' },
      ],
    },
  },

  'confronta-retribuzione-ral': {
    it: {
      eyebrow: 'Da RAL svizzera a netto reale',
      tagline: 'CHF 80.000 lordi ≠ CHF 80.000 netti: vediamo cosa resta dopo AVS, LPP e imposta alla fonte.',
      tiles: [
        { label: 'RAL CHF 80k', value: `~CHF ${Math.round(buildReferenceNetScenario(undefined, undefined, BUILD_TARIFF_YEAR).newNetAnnualCHF / 1000)}k netti`, tone: 'accent' },
        { label: 'Contributi tot.', value: socialShareRange(), tone: 'warning' },
        { label: 'Accrediti LPP dai 55 anni', value: '18%', tone: 'danger' },
        { label: '13ª mensilità', value: 'Standard CH', tone: 'success' },
      ],
      advice: 'La RAL non dice quanto resta: confronta i netti, con lo stesso regime fiscale, la stessa età e la stessa famiglia, prima di firmare.',
      ctaPrimary: { label: 'Calcola il netto dalla RAL', href: '/calcola-stipendio/' },
      ctaSecondary: { label: 'Confronta due offerte', href: JOBS_HREF.it },
      table: {
        caption: 'Conversione RAL → netto stimato (nuovo frontaliere, single, entro 20 km)',
        headers: ['RAL CHF', 'Netto mensile', 'Netto annuo', 'Netto in EUR'],
        rows: ralNetRows('it-IT'),
        footnote: `Stime del calcolatore a 30 anni con la tariffa ticinese R ${BUILD_TARIFF_YEAR}, senza premio sanitario. Con l'età il LPP sale e il netto cala.`,
      },
      faqs: [
        { q: 'Cos\'è esattamente la RAL svizzera?', a: 'Retribuzione Annua Lorda: include 12 o 13 mensilità a seconda del settore, ma non i benefit (assicurazione integrativa, buoni pasto, parcheggio).' },
        { q: 'I contributi datore di lavoro contano?', a: 'No nel calcolo del netto, ma sì come "total compensation": il datore versa ~50% del LPP e contributi paralleli a famiglia/infortuni.' },
        { q: 'Quanto incide l\'età sul netto?', a: `Gli accrediti LPP salgono dal 7% (25-34 anni) al 18% (55-65) del salario coordinato e a carico tuo va al massimo la metà. Su CHF 80.000 lordi un nuovo frontaliere single a 55 anni porta a casa circa CHF ${landingInteger(ageNetGapCHF(80000), 'it')} l\'anno in meno che a 30.` },
      ],
    },
    en: {
      eyebrow: 'From Swiss gross (RAL) to real net',
      tagline: 'CHF 80,000 gross ≠ CHF 80,000 net: see what\'s left after AVS, LPP and source tax.',
      tiles: [
        { label: 'CHF 80k gross', value: `~CHF ${Math.round(buildReferenceNetScenario(undefined, undefined, BUILD_TARIFF_YEAR).newNetAnnualCHF / 1000)}k net`, tone: 'accent' },
        { label: 'Total contrib.', value: socialShareRange(), tone: 'warning' },
        { label: 'LPP credits from 55', value: '18%', tone: 'danger' },
        { label: '13th month', value: 'Standard CH', tone: 'success' },
      ],
      advice: 'Gross pay does not tell you what is left: compare net figures for the same tax status, age and household before signing.',
      ctaPrimary: { label: 'Calculate net from gross', href: '/en/calculate-salary/' },
      ctaSecondary: { label: 'Compare two offers', href: JOBS_HREF.en },
      table: {
        caption: 'Gross → estimated net (new cross-border worker, single, within 20 km)',
        headers: ['CHF gross', 'Monthly net', 'Annual net', 'Net in EUR'],
        rows: ralNetRows('en-US'),
        footnote: `Calculator estimates at age 30 with the Ticino ${BUILD_TARIFF_YEAR} tariff R, no health premium. LPP rises with age and net falls.`,
      },
      faqs: [
        { q: 'What is Swiss RAL exactly?', a: 'Annual Gross Salary: includes 12 or 13 monthly payments depending on the sector, but not benefits (supplementary insurance, meal vouchers, parking).' },
        { q: 'Do employer contributions count?', a: 'Not in net calculation, but yes as "total compensation": the employer pays ~50% of LPP plus family/accident contributions.' },
        { q: 'How does age affect net pay?', a: `LPP credits rise from 7% (age 25-34) to 18% (55-65) of the coordinated salary and you pay at most half. On CHF 80,000 gross, a single new cross-border worker takes home about CHF ${landingInteger(ageNetGapCHF(80000), 'en')} a year less at 55 than at 30.` },
      ],
    },
    de: {
      eyebrow: 'Vom Schweizer Brutto (RAL) zum echten Netto',
      tagline: 'CHF 80.000 brutto ≠ CHF 80.000 netto: was nach AHV, BVG und Quellensteuer übrig bleibt.',
      tiles: [
        { label: 'CHF 80k brutto', value: `~CHF ${Math.round(buildReferenceNetScenario(undefined, undefined, BUILD_TARIFF_YEAR).newNetAnnualCHF / 1000)}k netto`, tone: 'accent' },
        { label: 'Beiträge total', value: socialShareRange(), tone: 'warning' },
        { label: 'BVG-Gutschrift ab 55', value: '18%', tone: 'danger' },
        { label: '13. Monatslohn', value: 'CH-Standard', tone: 'success' },
      ],
      advice: 'Der Bruttolohn sagt nicht, was bleibt: vergleichen Sie vor der Unterschrift die Nettobeträge bei gleichem Steuerstatus, Alter und Haushalt.',
      ctaPrimary: { label: 'Netto vom Brutto berechnen', href: '/de/gehalt-berechnen/' },
      ctaSecondary: { label: 'Zwei Angebote vergleichen', href: JOBS_HREF.de },
      table: {
        caption: 'Brutto → geschätztes Netto (ledig A0, Lugano)',
        headers: ['CHF brutto', 'Netto/Monat', 'Netto/Jahr', 'Netto in EUR'],
        rows: ralNetRows('de-DE'),
        footnote: `Tessiner Tarif R ${BUILD_TARIFF_YEAR}, Schätzwerte im Alter 30, Lugano. Ab 55 betragen die BVG-Gutschriften 18 % und das Netto liegt bei CHF 80\'000 brutto rund CHF ${landingInteger(ageNetGapCHF(80000), 'de')} pro Jahr tiefer.`,
      },
      faqs: [
        { q: 'Was ist das Schweizer RAL?', a: 'Bruttojahresgehalt: enthält je nach Branche 12 oder 13 Monatslöhne, jedoch keine Zusatzleistungen (Zusatzversicherung, Essensgutscheine, Parkplatz).' },
        { q: 'Zählen Arbeitgeberbeiträge?', a: 'Nicht im Netto, aber in der Gesamtvergütung: ~50 % BVG-Anteil plus Familien- und Unfallbeiträge.' },
        { q: 'Wie wirkt das Alter aufs Netto?', a: `Die BVG-Gutschriften steigen von 7 % (25-34) auf 18 % (55-65) des koordinierten Lohns, Sie tragen höchstens die Hälfte. Bei CHF 80\'000 brutto bleiben einem ledigen neuen Grenzgänger mit 55 rund CHF ${landingInteger(ageNetGapCHF(80000), 'de')} pro Jahr weniger als mit 30.` },
      ],
    },
    fr: {
      eyebrow: 'Du brut suisse (RAL) au net réel',
      tagline: 'CHF 80 000 brut ≠ CHF 80 000 net : voyez ce qu\'il reste après AVS, LPP et impôt à la source.',
      tiles: [
        { label: 'Brut CHF 80k', value: `~CHF ${Math.round(buildReferenceNetScenario(undefined, undefined, BUILD_TARIFF_YEAR).newNetAnnualCHF / 1000)}k net`, tone: 'accent' },
        { label: 'Cotisations tot.', value: socialShareRange(), tone: 'warning' },
        { label: 'Bonification LPP dès 55 ans', value: '18%', tone: 'danger' },
        { label: '13e mois', value: 'Standard CH', tone: 'success' },
      ],
      advice: 'Le brut ne dit pas ce qui reste : comparez les nets à statut fiscal, âge et ménage identiques avant de signer.',
      ctaPrimary: { label: 'Calculer le net depuis le brut', href: '/fr/calculer-salaire/' },
      ctaSecondary: { label: 'Comparer deux offres', href: JOBS_HREF.fr },
      table: {
        caption: 'Brut → net estimé (célibataire A0, Lugano)',
        headers: ['CHF brut', 'Net/mois', 'Net/an', 'Net en EUR'],
        rows: ralNetRows('fr-FR'),
        footnote: `Barème tessinois R ${BUILD_TARIFF_YEAR}, estimations à 30 ans, Lugano. Dès 55 ans, les bonifications LPP atteignent 18 % et le net baisse d\'environ CHF ${landingInteger(ageNetGapCHF(80000), 'fr')} par an sur CHF 80 000 bruts.`,
      },
      faqs: [
        { q: 'Qu\'est-ce que le RAL suisse exactement ?', a: 'Salaire annuel brut : inclut 12 ou 13 mensualités selon le secteur, mais pas les avantages (assurance complémentaire, chèques repas, parking).' },
        { q: 'Les cotisations patronales comptent-elles ?', a: 'Pas dans le net, mais oui dans la "rémunération totale" : l\'employeur verse ~50 % de la LPP plus cotisations famille/accident.' },
        { q: 'Comment l\'âge impacte le net ?', a: `Les bonifications LPP passent de 7 % (25-34 ans) à 18 % (55-65 ans) du salaire coordonné et vous en payez au plus la moitié. Sur CHF 80 000 bruts, un nouveau frontalier célibataire touche à 55 ans environ CHF ${landingInteger(ageNetGapCHF(80000), 'fr')} de moins par an qu\'à 30 ans.` },
      ],
    },
  },

  // ── IT-only orphan hubs (URL exists only in IT sitemap-pages.xml) ─────────

  'simula-cambio-residenza': {
    it: {
      eyebrow: 'Simulatore residenza · Frontaliere',
      tagline: 'Conviene davvero il permesso B? Quanto guadagni in più (o in meno) trasferendoti dall\'Italia, su 12 mesi.',
      tiles: [
        { label: 'Pareggio G e B, single', value: permitBreakEvenCopy('it', 'WITHIN_20KM').singleTile, tone: 'neutral' },
        { label: `LAMal in Ticino da 26 anni, franchigia 300 (UFSP ${PERMIT_YEAR})`, value: `${permitBreakEvenCopy('it', 'WITHIN_20KM').premiumTile} CHF/mese`, tone: 'warning' },
        { label: 'Soggiorno richiesto', value: '>183 gg/anno CH', tone: 'accent' },
        { label: 'Cassa malati', value: 'LAMal obbligatoria', tone: 'danger' },
      ],
      advice: `${permitBreakEvenCopy('it', 'WITHIN_20KM').advice} Verifica anche la disponibilità di alloggi prima di firmare.`,
      ctaPrimary: { label: 'Apri il simulatore', href: '/calcola-stipendio/' },
      ctaSecondary: { label: 'Confronto permesso G vs B', href: '/calcola-stipendio/confronto-permesso-g-vs-b-entro-20km/' },
      table: permitBreakEvenCopy('it', 'WITHIN_20KM').table,
      faqs: [
        { q: 'Quali sono i requisiti per il permesso B?', a: 'Contratto di lavoro CH valido, alloggio a tuo nome, dimostrazione di mezzi sufficienti, iscrizione anagrafica al Comune CH (entro 14 giorni dall\'arrivo). Variabile per cantone.' },
        { q: 'Cosa cambia nella mia tassazione cambiando residenza?', a: `Passi dal regime dei frontalieri, con imposte in Svizzera e in Italia, alle sole imposte svizzere, ma paghi la LAMal di chi abita in Ticino: ${permitBreakEvenCopy('it', 'WITHIN_20KM').premiumYear} CHF all’anno per un adulto con franchigia 300, secondo cassa e modello. Quanto ti conviene? ${permitBreakEvenCopy('it', 'WITHIN_20KM').salaryAnswer}` },
        { q: 'Posso mantenere casa in Italia?', a: 'Sì, ma il fisco italiano potrebbe contestare la residenza fiscale: serve dimostrare che il centro vitale è in CH (>183 gg/anno, contratto, conti bancari, vita sociale).' },
      ],
    },
  },

  'stima-bonus-frontaliere': {
    it: {
      eyebrow: 'Bonus & 13ª · Frontaliere Ticino',
      tagline: 'Il bonus annunciato non è quello che incassi: vediamo quanto resta dopo AVS, LPP e imposta alla fonte.',
      tiles: [
        { label: '13ª obbligatoria', value: 'Standard CCL', tone: 'success' },
        { label: 'Tassazione bonus', value: 'Stessa fonte', tone: 'warning' },
        { label: 'Bonus netto, vecchio frontaliere', value: `~${Math.round((BONUS_NET_OLD / BONUS) * 100)}%`, tone: 'accent' },
        { label: 'Bonus netto, nuovo frontaliere', value: `~${Math.round((BONUS_NET_NEW / BONUS) * 100)}%`, tone: 'danger' },
      ],
      advice: `Su un lordo di CHF 80.000, un bonus di CHF 10.000 lascia circa ${chfIt(BONUS_NET_OLD)} a un vecchio frontaliere single (tabella A0) e circa ${chfIt(BONUS_NET_NEW)} a un nuovo frontaliere, dopo l\'IRPEF italiana.`,
      ctaPrimary: { label: 'Calcola il netto con bonus', href: '/calcola-stipendio/' },
      ctaSecondary: { label: 'Cosa cambia se… (what-if)', href: '/calcola-stipendio/cosa-cambia-se/' },
      table: {
        caption: 'Netto stimato di bonus e tredicesima (Lugano, single, 30 anni, lordo annuo di CHF 80.000)',
        headers: ['Voce', 'Importo lordo', 'Trattenute', 'Netto in tasca'],
        rows: [
          { cells: ['Bonus, vecchio frontaliere (A0)', chfIt(BONUS), `-${chfIt(BONUS - BONUS_NET_OLD)}`, chfIt(BONUS_NET_OLD)], emphasized: true },
          { cells: ['Bonus, nuovo frontaliere (R0 e IRPEF)', chfIt(BONUS), `-${chfIt(BONUS - BONUS_NET_NEW)}`, chfIt(BONUS_NET_NEW)] },
          { cells: ['13ª dentro il lordo di 80k (A0)', chfIt(THIRTEENTH), `-${chfIt(THIRTEENTH - THIRTEENTH_NET_OLD)}`, chfIt(THIRTEENTH_NET_OLD)] },
        ],
        footnote: 'Il pilastro 3a non riduce l\'imposta alla fonte del frontaliere fiscale: per chi è coperto dall\'Accordo Italia–Svizzera la tassazione ordinaria ulteriore è esclusa (FAQ 5.3 ESTV).',
      },
      faqs: [
        { q: 'La 13ª è obbligatoria?', a: 'Dipende dal CCL settoriale. In Ticino la maggior parte dei settori la prevede (industria, banche, sanità, retail). Verifica sempre il contratto firmato.' },
        { q: 'Posso versare il bonus al pilastro 3a?', a: currentPensionCopy('Sì, entro il massimo annuo (CHF {pension.pillar3a.dot} nel {pension.year.plain} per chi ha la LPP), ma da frontaliere fiscale non ottieni uno sconto sull\'imposta alla fonte: l\'Accordo esclude la tassazione ordinaria ulteriore (FAQ 5.3 ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf). I contributi sociali sul bonus restano.') },
        { q: 'Bonus target e variable: come si tassano?', a: 'Esattamente come il salario fisso, all\'imposta alla fonte cantonale + contributi sociali. Non c\'è regime agevolato in Svizzera.' },
      ],
    },
  },

  'verifica-congedo-parentale': {
    it: {
      eyebrow: 'Congedo parentale · Frontaliere',
      tagline: 'Sei in maternità/paternità da frontaliere? Confronto netto CH vs IT su durata, indennità e copertura.',
      tiles: [
        { label: 'Maternità CH', value: '14 settimane (80%)', tone: 'accent' },
        { label: 'Paternità CH', value: '2 settimane (80%)', tone: 'accent' },
        { label: 'Maternità IT', value: '5 mesi (80%)', tone: 'success' },
        { label: 'Frontaliere applica', value: 'Legge svizzera', tone: 'warning' },
      ],
      advice: 'Il frontaliere segue la legge svizzera: 14 settimane di maternità (80% salario) + 2 settimane di paternità. Per congedi più lunghi serve trattativa col datore o aspettare il rientro definitivo in IT.',
      ctaPrimary: { label: 'Calcola impatto netto', href: '/calcola-stipendio/' },
      ctaSecondary: { label: 'Cosa cambia se… (figli)', href: '/calcola-stipendio/cosa-cambia-se/' },
      table: {
        caption: 'Congedo parentale: Svizzera (frontaliere) vs Italia',
        headers: ['Voce', 'Svizzera (frontaliere)', 'Italia (residente)'],
        rows: [
          { cells: ['Maternità', '14 settimane × 80%', '5 mesi × 80%'], emphasized: true },
          { cells: ['Paternità', '2 settimane × 80%', '10 giorni × 100%'] },
          { cells: ['Parentale aggiuntivo', 'No (solo trattativa)', '6 mesi × 30%'] },
          { cells: ['Tetto giornaliero', 'CHF 220/giorno', '~EUR 100/giorno'] },
        ],
        footnote: 'Il frontaliere applica la legge svizzera (Loi sur les allocations pour perte de gain — LAPG). Verifica eventuali CCL settoriali per condizioni migliorative.',
      },
      faqs: [
        { q: 'Posso usare il congedo parentale italiano se sono frontaliere?', a: 'No. Il frontaliere è assicurato in Svizzera (LAPG) e segue le regole svizzere: 14 settimane di maternità + 2 di paternità con tetto giornaliero CHF 220.' },
        { q: 'Come cambia il netto durante il congedo?', a: 'Ricevi l\'80% del salario fino al tetto CHF 220/giorno. Sopra CHF 99.000 lordi l\'anno (CHF 8.250 al mese) scatta il tetto: usa il simulatore per stimare il netto durante il periodo.' },
        { q: 'Posso chiedere parental leave non retribuito?', a: 'Sì, ma dipende dal CCL e dal contratto. Senza obbligo legale, è una trattativa col datore. Alcune aziende offrono fino a 6 mesi non retribuiti su richiesta.' },
      ],
    },
  },
  'seasonal-vs-annual-naspi': {
    it: buildSeasonalNaspiHubData(),
  },
};

// ── Salary-tier generator ───────────────────────────────────────────────────
//
// Covers the 19 SALARY_LANDING_EDITORIAL paths plus the 5 net-comparison
// landings in router.ts. Net estimates use simple deterministic formulas so
// the table reflects a coherent scenario without per-page hand-tuning.

type TierVariant =
  | 'base'
  | 'new'      // nuovo frontaliere 2026
  | 'old'      // vecchio frontaliere
  | 'married'  // sposato + 2 figli
  | 'within20' // residenza entro 20 km
  | 'over20';  // residenza oltre 20 km

interface TierConfig {
  readonly ral: number; // CHF thousand
  readonly variant: TierVariant;
}

/** Tasso e data del calcolo statico, nel formato di ogni lingua. */
const REFERENCE_FX: Record<SalaryLocale, string> = {
  it: DEFAULT_EXCHANGE_RATE.toFixed(4).replace('.', ','),
  en: DEFAULT_EXCHANGE_RATE.toFixed(4),
  de: DEFAULT_EXCHANGE_RATE.toFixed(4).replace('.', ','),
  fr: DEFAULT_EXCHANGE_RATE.toFixed(4).replace('.', ','),
};
const REFERENCE_FX_DATE = DEFAULT_EXCHANGE_RATE_DATE.split('-').reverse().join('/');

const SALARY_TIER_LABELS: Record<SalaryLocale, {
  eyebrow: string;
  taglinePrefix: string;
  netTile: string;
  fonteTile: string;
  irpefTile: string;
  tableLabel: string;
  // Tariffe dei nuovi frontalieri entro 20 km (R/S/T/U); `tableLabel` vale per gli altri casi.
  tableLabelNew: string;
  fxLabel: string;
  rateTile: string;
  adviceTpl: (gross: string, net: number, netEUR: number) => string;
  // Lordo come lo scrive la pagina: la sola RAL, oppure RAL + assegni familiari = base della
  // tariffa (la RAL e' quella del titolo; la somma e' il calcolo vero del motore).
  grossPhrase: (ral: number, allowance: number, total: number) => string;
  // `profile` is the variant-aware parenthetical (e.g. "single A0, Lugano" for
  // base, "vecchio frontaliere, Lugano" for old) so the caption never claims
  // "single A0" on an `old`/`married` page (issue #1137).
  tableCaption: (gross: string, profile: string) => string;
  // Base profile descriptor for the table caption (locale-specific), reused for
  // base/new/within20/over20; variant suffixes override it for old/married.
  captionProfileBase: string;
  grossAllowanceLabel: string;
  th: ReadonlyArray<string>;
  rowLabels: { gross: string; social: string; source: string; italian: string; net: string };
  footnote: string;
  faqQ1: string; faqA1: (gross: string, socialRange: string) => string;
  faqQ2: string; faqA2: (gross: string, gap: string) => string;
  faqQ3: string; faqA3: string;
  variantSuffix: Record<TierVariant, string>;
}> = {
  it: {
    eyebrow: `Simulazione netto · Frontaliere Ticino ${BUILD_TARIFF_YEAR}`,
    taglinePrefix: 'Calcolo dettagliato del netto su una RAL di',
    netTile: 'Netto annuo',
    fonteTile: 'Fonte cantonale',
    irpefTile: 'Franchigia IT',
    tableLabel: 'Tabella A · B · C · H',
    tableLabelNew: 'Tariffa R · S · T · U',
    fxLabel: `Cambio ${REFERENCE_FX.it} (${REFERENCE_FX_DATE})`,
    rateTile: 'Cambio CHF/EUR',
    adviceTpl: (g, n, e) => `Su ${g} di lordo, ti restano circa CHF ${n.toLocaleString('it-CH')} netti — equivalenti a EUR ${e.toLocaleString('it-CH')} al tasso di riferimento del ${REFERENCE_FX_DATE} (CHF 1 = EUR ${REFERENCE_FX.it}).`,
    tableCaption: (g, p) => `Decomposizione: lordo ${g} (${p})`,
    captionProfileBase: 'single A0, Lugano',
    grossPhrase: (r, a, t) => a > 0 ? `CHF ${r.toLocaleString('it-CH')} più CHF ${a.toLocaleString('it-CH')} di assegni familiari (CHF ${t.toLocaleString('it-CH')} nella base dell\'imposta alla fonte)` : `CHF ${t.toLocaleString('it-CH')}`,
    grossAllowanceLabel: 'Lordo + assegni familiari',
    th: ['Voce', 'Importo annuo (CHF)', 'Importo annuo (EUR)'],
    rowLabels: { gross: 'Lordo (RAL)', social: 'Contributi sociali', source: 'Imposta alla fonte TI', italian: 'IRPEF residua (post-franchigia)', net: 'Netto stimato' },
    footnote: 'Stima indicativa a 30 anni. Per il tuo caso esatto usa il simulatore con i tuoi parametri.',
    faqQ1: 'Come si calcola il netto da questa RAL?',
    faqA1: (g, r) => `Da ${g} lordi si sottraggono prima i contributi sociali (circa ${r} secondo l\'età), poi l'imposta alla fonte Ticino, infine l'IRPEF italiana residua post-franchigia 10.000 EUR.`,
    faqQ2: 'Quanto incide la fascia LPP?',
    faqA2: (g, gap) => `Gli accrediti LPP salgono dal 7% (25-34 anni) al 18% (55-65) del salario coordinato e a carico tuo va al massimo la metà. Con ${g} lordi, a 55 anni il netto annuo è di circa CHF ${gap} più basso che a 30.`,
    faqQ3: 'Il netto è in CHF o EUR?',
    faqA3: `Il simulatore mostra entrambi: CHF per la busta paga, EUR convertito al tasso di riferimento di /cambio-franco-euro/ (CHF 1 = EUR ${REFERENCE_FX.it} del ${REFERENCE_FX_DATE}) per pianificare le spese in Italia.`,
    variantSuffix: {
      base: '',
      new: ` · Nuovo frontaliere ${BUILD_TARIFF_YEAR}`,
      old: ' · Vecchio frontaliere',
      married: ' · Sposato 2 figli',
      within20: ' · Entro 20 km',
      over20: ' · Oltre 20 km',
    },
  },
  en: {
    eyebrow: `Net simulation · Ticino cross-border ${BUILD_TARIFF_YEAR}`,
    taglinePrefix: 'Detailed net calculation on a gross of',
    netTile: 'Annual net',
    fonteTile: 'Cantonal source',
    irpefTile: 'IT allowance',
    tableLabel: 'Table A · B · C · H',
    tableLabelNew: 'Tariff R · S · T · U',
    fxLabel: `Rate ${REFERENCE_FX.en} (${REFERENCE_FX_DATE})`,
    rateTile: 'CHF/EUR rate',
    adviceTpl: (g, n, e) => `On ${g} gross, about CHF ${n.toLocaleString('en-US')} net remains — equivalent to EUR ${e.toLocaleString('en-US')} at the reference rate of ${REFERENCE_FX_DATE} (CHF 1 = EUR ${REFERENCE_FX.en}).`,
    tableCaption: (g, p) => `Breakdown: gross ${g} (${p})`,
    captionProfileBase: 'single A0, Lugano',
    grossPhrase: (r, a, t) => a > 0 ? `CHF ${r.toLocaleString('en-US')} plus CHF ${a.toLocaleString('en-US')} of family allowances (CHF ${t.toLocaleString('en-US')} in the withholding-tax base)` : `CHF ${t.toLocaleString('en-US')}`,
    grossAllowanceLabel: 'Gross + family allowance',
    th: ['Line', 'Annual amount (CHF)', 'Annual amount (EUR)'],
    rowLabels: { gross: 'Gross (RAL)', social: 'Social contributions', source: 'Ticino source tax', italian: 'Residual IRPEF (post-allowance)', net: 'Estimated net' },
    footnote: 'Indicative estimate at age 30. For your exact case use the simulator with your parameters.',
    faqQ1: 'How is the net calculated from this gross?',
    faqA1: (g, r) => `From ${g} gross we first subtract social contributions (about ${r} depending on age), then Ticino source tax, then residual Italian IRPEF after the EUR 10,000 allowance.`,
    faqQ2: 'How much does the LPP bracket matter?',
    faqA2: (g, gap) => `LPP credits rise from 7% (age 25-34) to 18% (55-65) of the coordinated salary and you pay at most half. On ${g} gross, yearly net pay at 55 is about CHF ${gap} lower than at 30.`,
    faqQ3: 'Is the net in CHF or EUR?',
    faqA3: `The simulator shows both: CHF for the payslip, EUR converted at the site\'s reference rate (CHF 1 = EUR ${REFERENCE_FX.en} on ${REFERENCE_FX_DATE}) so you can plan Italian expenses.`,
    variantSuffix: {
      base: '',
      new: ` · New ${BUILD_TARIFF_YEAR} cross-border worker`,
      old: ' · Existing cross-border worker',
      married: ' · Married, 2 children',
      within20: ' · Within 20 km',
      over20: ' · Over 20 km',
    },
  },
  de: {
    eyebrow: `Netto-Simulation · Grenzgänger Tessin ${BUILD_TARIFF_YEAR}`,
    taglinePrefix: 'Detaillierte Nettoberechnung auf einem Brutto von',
    netTile: 'Jahresnetto',
    fonteTile: 'Kantonale Quelle',
    irpefTile: 'IT-Freibetrag',
    tableLabel: 'Tabelle A · B · C · H',
    tableLabelNew: 'Tarif R · S · T · U',
    fxLabel: `Kurs ${REFERENCE_FX.de} (${REFERENCE_FX_DATE})`,
    rateTile: 'CHF/EUR-Kurs',
    adviceTpl: (g, n, e) => `Bei ${g} brutto bleiben rund CHF ${n.toLocaleString('de-CH')} netto — entspricht EUR ${e.toLocaleString('de-CH')} zum Referenzkurs vom ${REFERENCE_FX_DATE} (CHF 1 = EUR ${REFERENCE_FX.de}).`,
    tableCaption: (g, p) => `Aufschlüsselung: Brutto ${g} (${p})`,
    captionProfileBase: 'ledig A0, Lugano',
    grossPhrase: (r, a, t) => a > 0 ? `CHF ${r.toLocaleString('de-CH')} plus CHF ${a.toLocaleString('de-CH')} Familienzulagen (CHF ${t.toLocaleString('de-CH')} in der Quellensteuerbasis)` : `CHF ${t.toLocaleString('de-CH')}`,
    grossAllowanceLabel: 'Brutto + Familienzulagen',
    th: ['Position', 'Jahresbetrag (CHF)', 'Jahresbetrag (EUR)'],
    rowLabels: { gross: 'Brutto (RAL)', social: 'Sozialabgaben', source: 'Tessiner Quellensteuer', italian: 'IRPEF-Rest (nach Freibetrag)', net: 'Geschätztes Netto' },
    footnote: 'Richtwert im Alter 30. Für Ihren konkreten Fall den Simulator mit Ihren Parametern nutzen.',
    faqQ1: 'Wie wird das Netto aus diesem Brutto berechnet?',
    faqA1: (g, r) => `Von ${g} brutto werden zuerst Sozialabgaben (rund ${r} je nach Alter) abgezogen, dann die Tessiner Quellensteuer, dann die italienische IRPEF nach EUR 10.000 Freibetrag.`,
    faqQ2: 'Wie stark wirkt die BVG-Altersgruppe?',
    faqA2: (g, gap) => `Die BVG-Gutschriften steigen von 7 % (25-34) auf 18 % (55-65) des koordinierten Lohns, Sie tragen höchstens die Hälfte. Bei ${g} brutto liegt das Jahresnetto mit 55 rund CHF ${gap} tiefer als mit 30.`,
    faqQ3: 'Ist das Netto in CHF oder EUR?',
    faqA3: `Der Simulator zeigt beides: CHF für den Lohnausweis, EUR zum Referenzkurs der Website (CHF 1 = EUR ${REFERENCE_FX.de} vom ${REFERENCE_FX_DATE}) zur Planung italienischer Ausgaben.`,
    variantSuffix: {
      base: '',
      new: ` · Neuer Grenzgänger ${BUILD_TARIFF_YEAR}`,
      old: ' · Alter Grenzgänger',
      married: ' · Verheiratet, 2 Kinder',
      within20: ' · Bis 20 km',
      over20: ' · Über 20 km',
    },
  },
  fr: {
    eyebrow: `Simulation net · Frontalier Tessin ${BUILD_TARIFF_YEAR}`,
    taglinePrefix: 'Calcul détaillé du net sur un brut de',
    netTile: 'Net annuel',
    fonteTile: 'Source cantonale',
    irpefTile: 'Franchise IT',
    tableLabel: 'Barème A · B · C · H',
    tableLabelNew: 'Barème R · S · T · U',
    fxLabel: `Taux ${REFERENCE_FX.fr} (${REFERENCE_FX_DATE})`,
    rateTile: 'Taux CHF/EUR',
    adviceTpl: (g, n, e) => `Sur ${g} brut, il reste ~CHF ${n.toLocaleString('fr-CH')} nets — soit EUR ${e.toLocaleString('fr-CH')} au taux de référence du ${REFERENCE_FX_DATE} (CHF 1 = EUR ${REFERENCE_FX.fr}).`,
    tableCaption: (g, p) => `Décomposition : brut ${g} (${p})`,
    captionProfileBase: 'célibataire A0, Lugano',
    grossPhrase: (r, a, t) => a > 0 ? `CHF ${r.toLocaleString('fr-CH')} plus CHF ${a.toLocaleString('fr-CH')} d\'allocations familiales (CHF ${t.toLocaleString('fr-CH')} dans la base de l\'impôt à la source)` : `CHF ${t.toLocaleString('fr-CH')}`,
    grossAllowanceLabel: 'Brut + allocations familiales',
    th: ['Poste', 'Montant annuel (CHF)', 'Montant annuel (EUR)'],
    rowLabels: { gross: 'Brut (RAL)', social: 'Cotisations sociales', source: 'Impôt à la source TI', italian: 'IRPEF résiduel (post-franchise)', net: 'Net estimé' },
    footnote: 'Estimation indicative à 30 ans. Pour votre cas exact, utilisez le simulateur avec vos paramètres.',
    faqQ1: 'Comment se calcule le net depuis ce brut ?',
    faqA1: (g, r) => `De ${g} brut on déduit d\'abord les cotisations sociales (environ ${r} selon l\'âge), puis l\'impôt à la source du Tessin, puis l\'IRPEF italien résiduel après la franchise EUR 10 000.`,
    faqQ2: 'Combien impacte la tranche LPP ?',
    faqA2: (g, gap) => `Les bonifications LPP passent de 7 % (25-34 ans) à 18 % (55-65 ans) du salaire coordonné et vous en payez au plus la moitié. Avec ${g} bruts, le net annuel à 55 ans est inférieur d\'environ CHF ${gap} à celui à 30 ans.`,
    faqQ3: 'Le net est en CHF ou EUR ?',
    faqA3: `Le simulateur affiche les deux : CHF pour la fiche de paie, EUR converti au taux de référence du site (CHF 1 = EUR ${REFERENCE_FX.fr} du ${REFERENCE_FX_DATE}) pour planifier les dépenses en Italie.`,
    variantSuffix: {
      base: '',
      new: ` · Nouveau frontalier ${BUILD_TARIFF_YEAR}`,
      old: ' · Ancien frontalier',
      married: ' · Marié, 2 enfants',
      within20: ' · Moins 20 km',
      over20: ' · Plus 20 km',
    },
  },
};

// Calculator inputs for each salary-tier variant. Every variant routes through
// `calculateSimulation` so the indexed pages can never drift from the live tool
// (no fabricated deltas). The fabricated `adjustNetForVariant` coefficients and
// the partial `CALC_VARIANT_ZONE` split were removed (issues #1137, #1150): all
// six variants are now derived, including `old` (Swiss-exclusive regime, no IT
// IRPEF) and `married` (Table C + CH family allowance that inflates the gross).
type CalcInputOverride = Pick<
  Parameters<typeof calculateSimulation>[0],
  'children' | 'familyMembers' | 'maritalStatus' | 'spouseWorks' | 'frontierWorkerType' | 'distanceZone'
>;

const VARIANT_CALC_INPUTS: Record<TierVariant, CalcInputOverride> = {
  // Single A0N, within 20 km — the canonical scenario the caption advertises.
  base:     { children: 0, familyMembers: 1, maritalStatus: 'SINGLE',  spouseWorks: false, frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM' },
  new:      { children: 0, familyMembers: 1, maritalStatus: 'SINGLE',  spouseWorks: false, frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM' },
  within20: { children: 0, familyMembers: 1, maritalStatus: 'SINGLE',  spouseWorks: false, frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM' },
  // Beyond 20 km — full Swiss withholding, partial IT credit.
  over20:   { children: 0, familyMembers: 1, maritalStatus: 'SINGLE',  spouseWorks: false, frontierWorkerType: 'NEW', distanceZone: 'OVER_20KM' },
  // Grandfathered worker — exclusively Swiss taxation, no residual IT IRPEF.
  old:      { children: 0, familyMembers: 1, maritalStatus: 'SINGLE',  spouseWorks: false, frontierWorkerType: 'OLD', distanceZone: 'WITHIN_20KM' },
  // Married + 2 children, both spouses working — Table C + CH child allowance
  // (CHF 2.580/child) inflates the gross beyond the RAL, so the decomposition
  // uses gross = RAL + allowance rather than gross = RAL.
  married:  { children: 2, familyMembers: 4, maritalStatus: 'MARRIED', spouseWorks: true,  frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM' },
};

interface TierDecomposition {
  // Gross used as the table's top line: RAL + CH family allowance (allowance is
  // 0 for every variant except `married`).
  readonly gross: number;
  readonly allowance: number;
  readonly social: number;
  readonly source: number;
  readonly italian: number;
  readonly net: number;
  readonly fx: number;
}

// Full CHF decomposition for a salary-tier variant, straight from the calculator.
// gross == RAL + familyAllowance, and net == gross - social - source - italian,
// so every rendered table reconciles exactly.
/** Netto mensile da citare nel testo: arrotondato a CHF 50, scritto come il testo. */
export function tierNetMonthly(ral: number, variant: TierVariant): string {
  const monthly = tierDecomposition(ral, variant).net / DEFAULT_INPUTS.monthsBasis;
  return `CHF ${(Math.round(monthly / 50) * 50).toLocaleString('de-CH').replace('’', "'")}`;
}

/** Contributi sociali annui dello scenario base, arrotondati a CHF 100. */
export function tierSocialAnnual(ral: number): string {
  return `CHF ${round100(tierDecomposition(ral, 'base').social).toLocaleString('de-CH').replace('’', "'")}`;
}

/** Quota del lordo annuo (assegni inclusi) assorbita da una voce, con l'articolo italiano. */
export function tierSharePct(ral: number, variant: TierVariant, part: 'social' | 'source'): string {
  const d = tierDecomposition(ral, variant);
  return italianPercent((d[part] / d.gross) * 100, 'il');
}

/** Netto mensile in piu' del vecchio regime rispetto al nuovo, stesso profilo celibe entro 20 km. */
export function tierRegimeGapMonthly(ral: number): string {
  const gap = (tierDecomposition(ral, 'old').net - tierDecomposition(ral, 'new').net) / DEFAULT_INPUTS.monthsBasis;
  return `CHF ${(Math.round(gap / 10) * 10).toLocaleString('de-CH').replace('’', "'")}`;
}

function tierDecomposition(ral: number, variant: TierVariant, age = DEFAULT_INPUTS.age): TierDecomposition {
  const r = calculateSimulation({
    ...DEFAULT_INPUTS,
    annualIncomeCHF: ral,
    age,
    expensesIT: [],
    expensesCH: [],
    ticinoWithholdingTaxYear: BUILD_TARIFF_YEAR,
    ...VARIANT_CALC_INPUTS[variant],
  });
  const it = r.itResident;
  const allowance = Math.round(it.familyAllowance);
  const gross = Math.round(it.grossIncome + it.familyAllowance);
  const social = Math.round(it.socialContributions);
  const netSwiss = Math.round((it.swissNetIncomeMonthlyCHF ?? 0) * DEFAULT_INPUTS.monthsBasis);
  const net = Math.round(it.netIncomeAnnual);
  return { gross, allowance, social, source: gross - social - netSwiss, italian: netSwiss - net, net, fx: r.exchangeRate };
}

/**
 * Build SalaryLandingData for a salary-tier scenario (e.g. CHF 80k base,
 * CHF 100k married, CHF 60k over-20km). All numbers are derived from
 * `ral` × `variant` so the family stays internally consistent.
 */
function buildSalaryTierData(cfg: TierConfig, locale: SalaryLocale): SalaryLandingData {
  const labels = SALARY_TIER_LABELS[locale];
  const pack = LOCALE_PACKS[locale];
  const ralCHF = cfg.ral * 1000;

  // Every variant is derived from the live calculator: no fabricated deltas, and
  // the same DEFAULT_EXCHANGE_RATE the tool uses for EUR (issues #1137,
  // #1150). `gross` is RAL + CH family allowance (allowance > 0 only for
  // `married`), so net == gross - social - source - italian reconciles exactly.
  const d = tierDecomposition(ralCHF, cfg.variant);
  const ageGap = round100(tierDecomposition(ralCHF, cfg.variant, 30).net - tierDecomposition(ralCHF, cfg.variant, 55).net);
  const grossCHF = d.gross;
  const social = d.social;
  const sourceTax = d.source;
  const italianResidualCHF = Math.max(0, d.italian);
  const netCHF = d.net;
  const fx = d.fx;

  const eur = (chf: number): number => Math.round(chf * fx);
  const netEUR = eur(netCHF);
  const italianResidualEUR = eur(italianResidualCHF);

  // Variant-aware caption profile: keep "single A0, Lugano" for the single-A0
  // variants, but swap in the (localised) variant suffix for old/married so the
  // caption never mislabels them as single A0.
  const captionProfile = cfg.variant === 'base'
    ? labels.captionProfileBase
    : `${labels.variantSuffix[cfg.variant].replace(/^\s*·\s*/, '')}, Lugano`;
  // For `married`, the gross line includes the CH family allowance, so label it
  // accordingly to keep the decomposition honest.
  const grossRowLabel = d.allowance > 0 ? labels.grossAllowanceLabel : labels.rowLabels.gross;
  // Nuovo frontaliere entro 20 km: tariffe R/S/T/U; vecchio frontaliere e oltre 20 km: A/B/C/H.
  const newTariff = cfg.variant !== 'old' && cfg.variant !== 'over20';
  const grossText = labels.grossPhrase(ralCHF, d.allowance, grossCHF);

  return {
    eyebrow: `${labels.eyebrow}${labels.variantSuffix[cfg.variant]}`,
    tagline: `${labels.taglinePrefix} CHF ${ralCHF.toLocaleString(locale === 'en' ? 'en-US' : locale === 'fr' ? 'fr-CH' : 'de-CH')}.`,
    tiles: [
      { label: labels.netTile, value: `~CHF ${netCHF.toLocaleString(locale === 'en' ? 'en-US' : 'de-CH')}`, tone: 'accent' },
      { label: labels.fonteTile, value: newTariff
        ? labels.tableLabelNew
        : cfg.variant === 'over20' && BUILD_TARIFF_YEAR >= 2027 ? labels.tableLabel.replace('A · B · C · H', 'W · X · Y · Z') : labels.tableLabel, tone: 'success' },
      { label: labels.irpefTile, value: 'EUR 10.000', tone: 'warning' },
      { label: labels.rateTile, value: labels.fxLabel, tone: 'neutral' },
    ],
    advice: labels.adviceTpl(grossText, netCHF, netEUR),
    ctaPrimary: { label: pack.ctaPrimary, href: pack.simulatorHref },
    ctaSecondary: { label: pack.ctaSecondary, href: pack.whatIfHref },
    table: {
      caption: labels.tableCaption(grossText, captionProfile),
      headers: labels.th,
      rows: [
        { cells: [grossRowLabel, grossCHF.toLocaleString('de-CH'), `~${eur(grossCHF).toLocaleString('de-CH')}`] },
        { cells: [labels.rowLabels.social, `-${social.toLocaleString('de-CH')}`, `-${eur(social).toLocaleString('de-CH')}`] },
        { cells: [labels.rowLabels.source, `-${sourceTax.toLocaleString('de-CH')}`, `-${eur(sourceTax).toLocaleString('de-CH')}`] },
        { cells: [labels.rowLabels.italian, '—', italianResidualEUR > 0 ? `-${italianResidualEUR.toLocaleString('de-CH')}` : '0'] },
        { cells: [labels.rowLabels.net, netCHF.toLocaleString('de-CH'), `~${netEUR.toLocaleString('de-CH')}`], emphasized: true },
      ],
      footnote: labels.footnote,
    },
    faqs: [
      { q: labels.faqQ1, a: labels.faqA1(grossText, socialShareRange()) },
      { q: labels.faqQ2, a: labels.faqA2(grossText, landingInteger(ageGap, locale)) },
      { q: labels.faqQ3, a: labels.faqA3 },
    ],
  };
}

// ── URL → scenario resolver ─────────────────────────────────────────────────
//
// Maps any canonical path (any locale) to (scenarioKey, locale). Salary-tier
// paths return both a key and the parsed `ral` + `variant` so the caller
// can hand them to the generator. Hub paths return only the key + locale.

// Per live `sitemap-pages.xml`, all hub URLs under /calcola-stipendio/* are
// IT-only. EN/DE/FR siblings are not emitted by the static-pages plugin
// (the salaryHub plugin owns the salary-tier slugs in all 4 locales — see
// `salaryHubContent.generatePageHtml` which already handles its own
// localisation). Adding EN/DE/FR keys here is dead code.
const HUB_PATH_TO_KEY: Record<string, { key: HubKey; locale: SalaryLocale }> = {
  '/calcola-stipendio/nuovi-frontalieri-oltre-20-km': { key: 'nuovi-frontalieri-oltre-20-km', locale: 'it' },
  '/calcola-stipendio/simula-busta-paga': { key: 'simula-busta-paga', locale: 'it' },
  '/calcola-stipendio/cosa-cambia-se': { key: 'cosa-cambia-se', locale: 'it' },
  '/calcola-stipendio/confronta-retribuzione-ral': { key: 'confronta-retribuzione-ral', locale: 'it' },
  // Quiz: live slug is `quanto-guadagneresti-in-svizzera`, not `quiz-stipendio`.
  '/calcola-stipendio/quanto-guadagneresti-in-svizzera': { key: 'quanto-guadagneresti-in-svizzera', locale: 'it' },
  // 3 hubs missed by the previous round (all IT-only, all in sitemap-pages.xml).
  '/calcola-stipendio/simula-cambio-residenza': { key: 'simula-cambio-residenza', locale: 'it' },
  '/calcola-stipendio/stima-bonus-frontaliere': { key: 'stima-bonus-frontaliere', locale: 'it' },
  '/calcola-stipendio/verifica-congedo-parentale': { key: 'verifica-congedo-parentale', locale: 'it' },
  '/calcola-stipendio/lavoro-stagionale-vs-annuale-naspi-frontalieri': { key: 'seasonal-vs-annual-naspi', locale: 'it' },
};

/**
 * Parse a salary-tier slug across the 4 locales.
 *
 * Patterns matched (per locale):
 *   IT: stipendio-netto-{60000|80000|100000|120000}-chf[-{variant}]
 *   EN: net-salary-{...}-chf[-{variant}]
 *   DE: nettogehalt-{...}-chf[-{variant}]
 *   FR: salaire-net-{...}-chf[-{variant}]
 *
 * Variant suffixes (IT examples): nuovo-frontaliere-2026, vecchio-frontaliere,
 * sposato-2-figli, residenza-entro-20km, residenza-oltre-20km.
 */
function parseSalaryTierPath(canonicalPath: string): { ral: number; variant: TierVariant; locale: SalaryLocale } | null {
  const stripped = canonicalPath.replace(/\/+$/, '');
  // Locale + tier pattern: keep loose, support all 4 slug families.
  const patterns: ReadonlyArray<{ regex: RegExp; locale: SalaryLocale }> = [
    { regex: /^\/calcola-stipendio\/stipendio-netto-(\d+)-chf(-.+)?$/, locale: 'it' },
    { regex: /^\/en\/calculate-salary\/net-salary-(\d+)-chf(-.+)?$/, locale: 'en' },
    { regex: /^\/de\/gehalt-berechnen\/nettogehalt-(\d+)-chf(-.+)?$/, locale: 'de' },
    { regex: /^\/fr\/calculer-salaire\/salaire-net-(\d+)-chf(-.+)?$/, locale: 'fr' },
  ];
  for (const { regex, locale } of patterns) {
    const m = stripped.match(regex);
    if (!m) continue;
    const ral = Math.round(Number(m[1]) / 1000);
    if (![40, 60, 80, 100, 120].includes(ral)) return null;
    const suffix = (m[2] || '').toLowerCase();
    let variant: TierVariant = 'base';
    if (/nuovo|new-cross|neuer|nouveau/.test(suffix)) variant = 'new';
    else if (/vecchio|old-cross|alter|ancien/.test(suffix)) variant = 'old';
    else if (/sposato|married|verheiratet|marie/.test(suffix)) variant = 'married';
    else if (/entro-20|within-20|bis-20|moins-20/.test(suffix)) variant = 'within20';
    else if (/oltre-20|over-20|ueber-20|plus-20/.test(suffix)) variant = 'over20';
    return { ral, variant, locale };
  }
  return null;
}

/**
 * Locale detection for non-tier paths (hub miss + URL prefix).
 */
function detectLocale(canonicalPath: string): SalaryLocale {
  if (canonicalPath.startsWith('/en/')) return 'en';
  if (canonicalPath.startsWith('/de/')) return 'de';
  if (canonicalPath.startsWith('/fr/')) return 'fr';
  return 'it';
}

// ── Net-comparison scenarios (4 paths × 4 locales) ──────────────────────────
//
// These pages compare two regimes side-by-side: 2025 (old / grandfathered)
// vs 2026 (new agreement) for both 20km distance bands, OR Permit G vs
// Permit B for both bands. Table layout is "voce | A | B | Δ" rather than
// the salary-tier decomposition.

type NetComparisonKey =
  | 'confronto-netto-2025-2026-entro-20km'
  | 'confronto-netto-2025-2026-oltre-20km'
  | 'confronto-permesso-g-vs-b-entro-20km'
  | 'confronto-permesso-g-vs-b-oltre-20km';

const NET_COMPARISON_SCENARIOS: Record<NetComparisonKey, Record<SalaryLocale, SalaryLandingData>> = {
  'confronto-netto-2025-2026-entro-20km': {
    it: {
      eyebrow: 'Confronto regime · Entro 20 km',
      tagline: 'Vecchio regime (pre-2024) vs Nuovo Accordo 2026 a parità di lordo, residenza entro 20 km.',
      tiles: [
        { label: 'Vecchio regime', value: 'Solo imposta CH', tone: 'success' },
        { label: 'Nuovo regime', value: '80% CH + IRPEF − credito', tone: 'accent' },
        { label: 'Compensazione tra Stati', value: '40% fino al 2033', tone: 'neutral' },
      ],
      advice: 'Il netto dipende da reddito, contributi, famiglia e imposte applicabili; lo status non cambia automaticamente tra 2025 e 2026. Usa il simulatore con gli stessi dati.',
      ctaPrimary: { label: 'Calcola il tuo netto 2026', href: '/calcola-stipendio/' },
      ctaSecondary: { label: 'Vedi scenari what-if', href: '/calcola-stipendio/cosa-cambia-se/' },
      table: {
        caption: 'Regimi fiscali entro la fascia dei 20 km',
        headers: ['Voce', 'Vecchi qualificati', 'Nuovi qualificati'],
        rows: [
          { cells: ['Imposta CH', '100% aliquota ordinaria', '80% aliquota ordinaria'] },
          { cells: ['Reddito CH in Italia', 'Esente IRPEF', 'IRPEF con credito per imposte CH'] },
          { cells: ['Termine 2033', 'Fine compensazione tra Stati', 'Nessun passaggio automatico'] },
        ],
        footnote: 'Lo status di vecchio frontaliere richiede attività come frontaliere fiscale in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023, residenza in un Comune della fascia di 20 km e rientro in linea di principio quotidiano. Il reddito di lavoro svizzero resta tassato esclusivamente in Svizzera. Il 2033 riguarda la fine della compensazione del 40% versata dalla Svizzera all’Italia, non la fine della tassazione esclusiva. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf',
      },
      faqs: [
        { q: 'Chi resta nel vecchio regime?', a: 'Lo status di vecchio frontaliere richiede attività come frontaliere fiscale in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023, residenza in un Comune della fascia di 20 km e rientro in linea di principio quotidiano. Il reddito di lavoro svizzero resta tassato esclusivamente in Svizzera. Il 2033 riguarda la fine della compensazione del 40% versata dalla Svizzera all’Italia, non la fine della tassazione esclusiva.' },
        { q: 'Devo fare la dichiarazione in Italia con il nuovo regime?', a: 'Sì, anche se abiti in un comune dell\'elenco. Nel modello 730 indichi lo stipendio svizzero per intero nel quadro C, codice 4: i 10.000 euro di franchigia li toglie chi calcola l\'imposta. Il credito per l\'imposta svizzera va nel quadro G, rigo G4. Il quadro CE serve solo a chi usa il modello Redditi Persone fisiche.' },
        { q: 'Conviene chiedere di essere "vecchio frontaliere"?', a: 'Lo status di vecchio frontaliere richiede attività come frontaliere fiscale in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023, residenza in un Comune della fascia di 20 km e rientro in linea di principio quotidiano. Il reddito di lavoro svizzero resta tassato esclusivamente in Svizzera. Il 2033 riguarda la fine della compensazione del 40% versata dalla Svizzera all’Italia, non la fine della tassazione esclusiva.' },
      ],
    },
    en: {
      eyebrow: 'Regime comparison · Within 20 km',
      tagline: 'Old regime (pre-2024) vs New Agreement 2026 at the same gross, residence within 20 km.',
      tiles: [
        { label: 'Old regime', value: 'Swiss tax only', tone: 'success' },
        { label: 'New regime', value: '80% CH + IRPEF − credit', tone: 'accent' },
        { label: 'Compensation between states', value: '40% until 2033', tone: 'neutral' },
      ],
      advice: 'Net pay depends on income, contributions, family and applicable taxes; status does not automatically change between 2025 and 2026. Use identical inputs in the simulator.',
      ctaPrimary: { label: 'Calculate your 2026 net', href: '/en/calculate-salary/' },
      ctaSecondary: { label: 'See what-if scenarios', href: '/en/calculate-salary/what-if-scenarios/' },
      table: {
        caption: 'Tax regimes within the 20 km zone',
        headers: ['Item', 'Eligible old workers', 'Eligible new workers'],
        rows: [
          { cells: ['Swiss withholding', '100% ordinary rate', '80% ordinary rate'] },
          { cells: ['Swiss income in Italy', 'Exempt from IRPEF', 'IRPEF with Swiss tax credit'] },
          { cells: ['2033 deadline', 'Interstate compensation ends', 'No automatic regime switch'] },
        ],
        footnote: 'Old-worker status requires work as a tax cross-border worker in Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023, residence in a municipality in the 20 km border zone and, in principle, daily return home. Swiss employment income remains taxable exclusively in Switzerland. The 2033 deadline ends the 40% compensation paid by Switzerland to Italy, not exclusive Swiss taxation. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf',
      },
      faqs: [
        { q: 'Who stays under the old regime?', a: 'Old-worker status requires work as a tax cross-border worker in Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023, residence in a municipality in the 20 km border zone and, in principle, daily return home. Swiss employment income remains taxable exclusively in Switzerland. The 2033 deadline ends the 40% compensation paid by Switzerland to Italy, not exclusive Swiss taxation.' },
        { q: 'Do I need an Italian tax return under the new regime?', a: 'Yes, even if you live in a listed municipality. In the Italian 730 form you enter the Swiss salary in full in section C with code 4: whoever calculates the tax deducts the €10,000 allowance. The credit for Swiss tax goes in section G, line G4. Section CE is only for people who use the Redditi Persone fisiche form.' },
        { q: 'Can I ask to be grandfathered?', a: 'Old-worker status requires work as a tax cross-border worker in Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023, residence in a municipality in the 20 km border zone and, in principle, daily return home. Swiss employment income remains taxable exclusively in Switzerland. The 2033 deadline ends the 40% compensation paid by Switzerland to Italy, not exclusive Swiss taxation.' },
      ],
    },
    de: {
      eyebrow: 'Regime-Vergleich · Bis 20 km',
      tagline: 'Altes Regime (vor 2024) vs. Neues Abkommen 2026 bei gleichem Brutto, Wohnsitz bis 20 km.',
      tiles: [
        { label: 'Altes Regime', value: 'Nur Schweizer Steuer', tone: 'success' },
        { label: 'Neues Regime', value: '80% CH + IRPEF − Anrechnung', tone: 'accent' },
        { label: 'Ausgleich zwischen Staaten', value: '40% bis 2033', tone: 'neutral' },
      ],
      advice: 'Das Netto hängt von Einkommen, Beiträgen, Familie und anwendbaren Steuern ab; der Status ändert sich nicht automatisch zwischen 2025 und 2026. Im Rechner gleiche Eingaben verwenden.',
      ctaPrimary: { label: 'Netto 2026 berechnen', href: '/de/gehalt-berechnen/' },
      ctaSecondary: { label: 'Was-wäre-wenn-Szenarien', href: '/de/gehalt-berechnen/was-waere-wenn/' },
      table: {
        caption: 'Steuerregime innerhalb der 20-km-Zone',
        headers: ['Position', 'Qualifizierte alte Grenzgänger', 'Qualifizierte neue Grenzgänger'],
        rows: [
          { cells: ['Schweizer Quellensteuer', '100% des ordentlichen Satzes', '80% des ordentlichen Satzes'] },
          { cells: ['CH-Einkommen in Italien', 'IRPEF-befreit', 'IRPEF mit Steueranrechnung'] },
          { cells: ['Frist 2033', 'Staatlicher Ausgleich endet', 'Kein automatischer Regimewechsel'] },
        ],
        footnote: 'Der Status als alter Grenzgänger setzt eine Tätigkeit als steuerlicher Grenzgänger in Tessin, Graubünden oder Wallis zwischen dem 31. Dezember 2018 und dem 17. Juli 2023, Wohnsitz in einer Gemeinde der 20-km-Grenzzone und grundsätzlich tägliche Rückkehr voraus. Der Schweizer Arbeitslohn bleibt ausschliesslich in der Schweiz steuerpflichtig. 2033 endet die Ausgleichszahlung von 40% an Italien, nicht die ausschliessliche Schweizer Besteuerung. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf',
      },
      faqs: [
        { q: 'Wer fällt unter das alte Regime?', a: 'Der Status als alter Grenzgänger setzt eine Tätigkeit als steuerlicher Grenzgänger in Tessin, Graubünden oder Wallis zwischen dem 31. Dezember 2018 und dem 17. Juli 2023, Wohnsitz in einer Gemeinde der 20-km-Grenzzone und grundsätzlich tägliche Rückkehr voraus. Der Schweizer Arbeitslohn bleibt ausschliesslich in der Schweiz steuerpflichtig. 2033 endet die Ausgleichszahlung von 40% an Italien, nicht die ausschliessliche Schweizer Besteuerung.' },
        { q: 'Italienische Steuererklärung im neuen Regime?', a: 'Ja, auch wenn Sie in einer Gemeinde der Liste wohnen. Im Formular 730 tragen Sie den Schweizer Lohn vollständig in den Abschnitt C mit Code 4 ein: Den Freibetrag von 10\'000 Euro zieht ab, wer die Steuer berechnet. Die Anrechnung der Schweizer Steuer kommt in Abschnitt G, Zeile G4. Der Abschnitt CE gilt nur für das Formular Redditi Persone fisiche.' },
        { q: 'Kann ich um Grandfathering bitten?', a: 'Der Status als alter Grenzgänger setzt eine Tätigkeit als steuerlicher Grenzgänger in Tessin, Graubünden oder Wallis zwischen dem 31. Dezember 2018 und dem 17. Juli 2023, Wohnsitz in einer Gemeinde der 20-km-Grenzzone und grundsätzlich tägliche Rückkehr voraus. Der Schweizer Arbeitslohn bleibt ausschliesslich in der Schweiz steuerpflichtig. 2033 endet die Ausgleichszahlung von 40% an Italien, nicht die ausschliessliche Schweizer Besteuerung.' },
      ],
    },
    fr: {
      eyebrow: 'Comparaison régimes · Moins 20 km',
      tagline: 'Ancien régime (pré-2024) vs Nouvel Accord 2026 à brut égal, résidence à moins de 20 km.',
      tiles: [
        { label: 'Ancien régime', value: 'Impôt suisse uniquement', tone: 'success' },
        { label: 'Nouveau régime', value: '80% CH + IRPEF − crédit', tone: 'accent' },
        { label: 'Compensation entre États', value: '40% jusqu’en 2033', tone: 'neutral' },
      ],
      advice: 'Le net dépend du revenu, des cotisations, de la famille et des impôts applicables ; le statut ne change pas automatiquement entre 2025 et 2026. Utilisez les mêmes données dans le simulateur.',
      ctaPrimary: { label: 'Calculer votre net 2026', href: '/fr/calculer-salaire/' },
      ctaSecondary: { label: 'Voir scénarios et-si', href: '/fr/calculer-salaire/' },
      table: {
        caption: 'Régimes fiscaux dans la zone des 20 km',
        headers: ['Élément', 'Anciens admissibles', 'Nouveaux admissibles'],
        rows: [
          { cells: ['Impôt suisse à la source', '100% du taux ordinaire', '80% du taux ordinaire'] },
          { cells: ['Salaire suisse en Italie', 'Exonéré d’IRPEF', 'IRPEF avec crédit fiscal suisse'] },
          { cells: ['Échéance 2033', 'Fin de compensation entre États', 'Aucun changement automatique'] },
        ],
        footnote: 'Le statut d’ancien frontalier suppose une activité de frontalier fiscal au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, une résidence dans une commune de la zone des 20 km et un retour en principe quotidien. Le salaire suisse reste imposable exclusivement en Suisse. En 2033 prend fin la compensation de 40% versée à l’Italie, et non l’imposition exclusive en Suisse. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf',
      },
      faqs: [
        { q: 'Qui reste dans l\'ancien régime ?', a: 'Le statut d’ancien frontalier suppose une activité de frontalier fiscal au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, une résidence dans une commune de la zone des 20 km et un retour en principe quotidien. Le salaire suisse reste imposable exclusivement en Suisse. En 2033 prend fin la compensation de 40% versée à l’Italie, et non l’imposition exclusive en Suisse.' },
        { q: 'Faut-il déclarer en Italie sous le nouveau régime ?', a: 'Oui, même si vous habitez dans une commune de la liste. Dans le formulaire 730, vous inscrivez le salaire suisse en entier dans le cadre C avec le code 4 : c\'est la personne qui calcule l\'impôt qui déduit l\'abattement de 10 000 euros. Le crédit pour l\'impôt suisse va dans le cadre G, ligne G4. Le cadre CE ne concerne que le formulaire Redditi Persone fisiche.' },
        { q: 'Puis-je demander à rester dans l\'ancien régime ?', a: 'Le statut d’ancien frontalier suppose une activité de frontalier fiscal au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, une résidence dans une commune de la zone des 20 km et un retour en principe quotidien. Le salaire suisse reste imposable exclusivement en Suisse. En 2033 prend fin la compensation de 40% versée à l’Italie, et non l’imposition exclusive en Suisse.' },
      ],
    },
  },

  'confronto-netto-2025-2026-oltre-20km': {
    it: {
      eyebrow: 'Confronto regime · Oltre 20 km',
      tagline: 'Residenza fuori dalla fascia dei Comuni ammessi: verifica il regime prima di confrontare il netto.',
      tiles: [
        { label: 'Vecchio regime', value: 'Requisito fascia 20 km', tone: 'neutral' },
        { label: 'Credito imposte CH', value: 'Da verificare', tone: 'neutral' },
        { label: 'Nuovo regime', value: '100% CH + IRPEF IT', tone: 'danger' },
      ],
      advice: 'Fuori dalla fascia dei Comuni ammessi non si applica automaticamente il regime fiscale dei frontalieri dell’accordo. Il permesso G non prova da solo il diritto al regime fiscale.',
      ctaPrimary: { label: 'Calcola il tuo netto 2026', href: '/calcola-stipendio/' },
      ctaSecondary: { label: 'Confronta entro vs oltre 20 km', href: '/calcola-stipendio/nuovi-frontalieri-oltre-20-km/' },
      table: {
        caption: 'Regole fiscali per residenza oltre 20 km',
        headers: ['Voce', 'Regola da verificare'],
        rows: [
          { cells: ['Vecchio regime art. 9', 'Richiede residenza nella fascia ammessa'] },
          { cells: ['Aliquota CH ridotta all’80%', 'Non automatica fuori fascia'] },
          { cells: ['Imposte italiane', 'Verificare imponibile e credito per imposte CH'] },
        ],
        footnote: 'Il credito d’imposta evita di sommare semplicemente due imposte integrali. Verificare i requisiti italiani della franchigia separatamente dalla fascia dei 20 km. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf',
      },
      faqs: [
        { q: 'Il vecchio regime si applica oltre 20 km?', a: 'Lo status di vecchio frontaliere richiede attività come frontaliere fiscale in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023, residenza in un Comune della fascia di 20 km e rientro in linea di principio quotidiano. Il reddito di lavoro svizzero resta tassato esclusivamente in Svizzera. Il 2033 riguarda la fine della compensazione del 40% versata dalla Svizzera all’Italia, non la fine della tassazione esclusiva.' },
        { q: 'Posso optare per la residenza fiscale CH?', a: 'Sì, se ti trasferisci in Svizzera con permesso B. Devi però rispettare i requisiti di soggiorno (>183 gg/anno in CH).' },
        { q: 'Conviene accettare un\'offerta se abito in un comune fuori dall\'elenco?', a: permitBreakEvenCopy('it', 'OVER_20KM').offerAnswer },
      ],
    },
    en: {
      eyebrow: 'Regime comparison · Over 20 km',
      tagline: 'Residence outside qualifying border municipalities: verify tax status before comparing net pay.',
      tiles: [
        { label: 'Old regime', value: '20 km zone required', tone: 'neutral' },
        { label: 'Swiss tax credit', value: 'Verify eligibility', tone: 'neutral' },
        { label: 'New regime', value: '100% CH + Italian IRPEF', tone: 'danger' },
      ],
      advice: 'Outside qualifying municipalities the agreement’s tax regime does not automatically apply. A G permit alone does not establish tax cross-border status.',
      ctaPrimary: { label: 'Calculate your 2026 net', href: '/en/calculate-salary/' },
      ctaSecondary: { label: 'Compare within vs over 20 km', href: '/en/calculate-salary/new-cross-border-workers-over-20km/' },
      table: {
        caption: 'Tax rules for residence beyond 20 km',
        headers: ['Item', 'Rule to verify'],
        rows: [
          { cells: ['Old regime, Article 9', 'Requires qualifying-zone residence'] },
          { cells: ['Swiss rate reduced to 80%', 'Not automatic outside the zone'] },
          { cells: ['Italian tax', 'Verify taxable income and Swiss tax credit'] },
        ],
        footnote: 'Tax credit means two full taxes must not simply be added together. Verify Italian allowance eligibility separately from the 20 km zone. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf',
      },
      faqs: [
        { q: 'Does the old regime apply over 20 km?', a: 'Old-worker status requires work as a tax cross-border worker in Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023, residence in a municipality in the 20 km border zone and, in principle, daily return home. Swiss employment income remains taxable exclusively in Switzerland. The 2033 deadline ends the 40% compensation paid by Switzerland to Italy, not exclusive Swiss taxation.' },
        { q: 'Can I opt for Swiss tax residence?', a: 'Yes, if you move to Switzerland with a B permit. You must meet residency requirements (>183 days/year in CH).' },
        { q: 'Is an offer worth it if I live outside the listed municipalities?', a: permitBreakEvenCopy('en', 'OVER_20KM').offerAnswer },
      ],
    },
    de: {
      eyebrow: 'Regime-Vergleich · Über 20 km',
      tagline: 'Wohnsitz ausserhalb zugelassener Grenzgemeinden: vor dem Nettovergleich den Steuerstatus prüfen.',
      tiles: [
        { label: 'Altes Regime', value: '20-km-Zone erforderlich', tone: 'neutral' },
        { label: 'Steueranrechnung CH', value: 'Anspruch prüfen', tone: 'neutral' },
        { label: 'Neues Regime', value: '100% CH + IT-IRPEF', tone: 'danger' },
      ],
      advice: 'Ausserhalb zugelassener Gemeinden gilt das Grenzgänger-Steuerregime nicht automatisch. Die G-Bewilligung allein belegt den steuerlichen Grenzgängerstatus nicht.',
      ctaPrimary: { label: 'Netto 2026 berechnen', href: '/de/gehalt-berechnen/' },
      ctaSecondary: { label: 'Bis vs. über 20 km vergleichen', href: '/de/gehalt-berechnen/neue-grenzgaenger-ueber-20-km/' },
      table: {
        caption: 'Steuerregeln bei Wohnsitz über 20 km',
        headers: ['Position', 'Zu prüfende Regel'],
        rows: [
          { cells: ['Altes Regime, Artikel 9', 'Wohnsitz in zugelassener Zone erforderlich'] },
          { cells: ['Reduzierter Schweizer Satz von 80%', 'Ausserhalb der Zone nicht automatisch'] },
          { cells: ['Italienische Steuer', 'Bemessungsgrundlage und Steueranrechnung prüfen'] },
        ],
        footnote: 'Durch Steueranrechnung dürfen nicht einfach zwei volle Steuern addiert werden. Voraussetzungen des italienischen Freibetrags gesondert von der 20-km-Zone prüfen. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf',
      },
      faqs: [
        { q: 'Gilt das alte Regime über 20 km?', a: 'Der Status als alter Grenzgänger setzt eine Tätigkeit als steuerlicher Grenzgänger in Tessin, Graubünden oder Wallis zwischen dem 31. Dezember 2018 und dem 17. Juli 2023, Wohnsitz in einer Gemeinde der 20-km-Grenzzone und grundsätzlich tägliche Rückkehr voraus. Der Schweizer Arbeitslohn bleibt ausschliesslich in der Schweiz steuerpflichtig. 2033 endet die Ausgleichszahlung von 40% an Italien, nicht die ausschliessliche Schweizer Besteuerung.' },
        { q: 'Kann ich Schweizer Steuerwohnsitz wählen?', a: 'Ja, mit Umzug in die Schweiz und B-Bewilligung. Wohnsitzanforderungen beachten (>183 Tage/Jahr in CH).' },
        { q: 'Lohnt sich ein Angebot, wenn ich ausserhalb der Gemeinden der Liste wohne?', a: permitBreakEvenCopy('de', 'OVER_20KM').offerAnswer },
      ],
    },
    fr: {
      eyebrow: 'Comparaison régimes · Plus 20 km',
      tagline: 'Résidence hors des communes admises : vérifier le statut fiscal avant de comparer le net.',
      tiles: [
        { label: 'Ancien régime', value: 'Zone des 20 km requise', tone: 'neutral' },
        { label: 'Crédit fiscal suisse', value: 'À vérifier', tone: 'neutral' },
        { label: 'Nouveau régime', value: '100% CH + IRPEF IT', tone: 'danger' },
      ],
      advice: 'Hors des communes admises, le régime fiscal de l’accord ne s’applique pas automatiquement. Le permis G ne prouve pas à lui seul le statut fiscal de frontalier.',
      ctaPrimary: { label: 'Calculer votre net 2026', href: '/fr/calculer-salaire/' },
      ctaSecondary: { label: 'Comparer moins/plus 20 km', href: '/fr/calculer-salaire/nouveaux-frontaliers-plus-20-km/' },
      table: {
        caption: 'Règles fiscales pour une résidence au-delà de 20 km',
        headers: ['Élément', 'Règle à vérifier'],
        rows: [
          { cells: ['Ancien régime, article 9', 'Résidence dans la zone admise requise'] },
          { cells: ['Taux suisse réduit à 80%', 'Non automatique hors zone'] },
          { cells: ['Impôt italien', 'Vérifier revenu imposable et crédit fiscal suisse'] },
        ],
        footnote: 'Le crédit fiscal empêche de simplement additionner deux impôts complets. Vérifiez les conditions de la franchise italienne séparément de la zone des 20 km. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf',
      },
      faqs: [
        { q: 'L\'ancien régime s\'applique-t-il au-delà de 20 km ?', a: 'Le statut d’ancien frontalier suppose une activité de frontalier fiscal au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, une résidence dans une commune de la zone des 20 km et un retour en principe quotidien. Le salaire suisse reste imposable exclusivement en Suisse. En 2033 prend fin la compensation de 40% versée à l’Italie, et non l’imposition exclusive en Suisse.' },
        { q: 'Puis-je opter pour la résidence fiscale CH ?', a: 'Oui, si vous déménagez en Suisse avec un permis B. Respectez les exigences de résidence (>183 jours/an en CH).' },
        { q: 'Une offre vaut-elle la peine si j’habite hors des communes de la liste ?', a: permitBreakEvenCopy('fr', 'OVER_20KM').offerAnswer },
      ],
    },
  },

  'confronto-permesso-g-vs-b-entro-20km': {
    it: {
      eyebrow: 'Permesso G vs B · Comuni dell’elenco',
      tagline: 'Frontaliere (G) vs residente CH (B) a parità di stipendio: chi prende più netto?',
      tiles: [
        { label: 'Permit G', value: 'Tassazione concorrente', tone: 'warning' },
        { label: 'Permit B', value: 'Solo tasse CH', tone: 'success' },
        { label: 'Cassa malati', value: 'LAMal obbligatoria (B)', tone: 'accent' },
        { label: 'Pareggio, single', value: permitBreakEvenCopy('it', 'WITHIN_20KM').singleTile, tone: 'neutral' },
      ],
      advice: permitBreakEvenCopy('it', 'WITHIN_20KM').advice,
      ctaPrimary: { label: 'Calcola scenari G vs B', href: '/calcola-stipendio/' },
      ctaSecondary: { label: 'Confronto LAMal vs SSN', href: '/compara-servizi/confronta-casse-malati/' },
      table: permitBreakEvenCopy('it', 'WITHIN_20KM').table,
      faqs: [
        { q: 'Da quale stipendio conviene il permesso B?', a: permitBreakEvenCopy('it', 'WITHIN_20KM').salaryAnswer },
        { q: 'Posso passare da G a B mantenendo lo stesso lavoro?', a: 'Sì, ma serve trasferimento di residenza in Svizzera (>183 gg/anno) + permesso B (richiesta al Comune CH).' },
        { q: 'LAMal o SSN: cosa scelgo con permesso G?', a: 'Per i cittadini UE residenti in Italia che hanno diritto di opzione, la copertura italiana richiede una domanda formale di esenzione dalla LAMal al Cantone di lavoro entro tre mesi dall\'inizio del contratto. L\'iscrizione al SSN da sola non vale come opzione. Il cambio non è libero: per chi era assicurato LAMal, la nascita di un figlio può consentire una nuova opzione entro tre mesi, secondo la situazione familiare; verifica prima con Cantone e ASL. LAMal copre meglio in CH, SSN copre l\'Italia. Vedi il comparatore. Fonte: UFSP, https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera' },
      ],
    },
    en: {
      eyebrow: 'Permit G vs B · Listed municipalities',
      tagline: 'Cross-border worker (G) vs Swiss resident (B) at the same gross: who takes home more?',
      tiles: [
        { label: 'Permit G', value: 'Concurrent taxation', tone: 'warning' },
        { label: 'Permit B', value: 'Swiss tax only', tone: 'success' },
        { label: 'Health insurance', value: 'LAMal mandatory (B)', tone: 'accent' },
        { label: 'Break-even, single', value: permitBreakEvenCopy('en', 'WITHIN_20KM').singleTile, tone: 'neutral' },
      ],
      advice: permitBreakEvenCopy('en', 'WITHIN_20KM').advice,
      ctaPrimary: { label: 'Calculate G vs B scenarios', href: '/en/calculate-salary/' },
      ctaSecondary: { label: 'LAMal vs SSN comparison', href: HEALTH_HREF.en },
      table: permitBreakEvenCopy('en', 'WITHIN_20KM').table,
      faqs: [
        { q: 'From what salary does a B permit pay off?', a: permitBreakEvenCopy('en', 'WITHIN_20KM').salaryAnswer },
        { q: 'Can I switch from G to B keeping the same job?', a: 'Yes, but you must move your residence to Switzerland (>183 days/year) and apply for a B permit at your Swiss municipality.' },
        { q: 'LAMal or SSN with Permit G?', a: 'Eligible EU citizens resident in Italy may formally request exemption from LAMal from the competent authority in their canton of employment within three months of starting work. Italian SSN enrolment alone does not exercise this right. The choice cannot be changed freely; for someone previously insured under LAMal, the birth of a child may allow a new option within three months depending on the family situation: check with the canton and Italian ASL first. LAMal covers better in Switzerland; SSN covers Italy. See the comparator. Source: FOPH, https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera' },
      ],
    },
    de: {
      eyebrow: 'G vs B · Gemeinden der Liste',
      tagline: 'Grenzgänger (G) vs Schweizer Resident (B) bei gleichem Brutto: wer behält mehr netto?',
      tiles: [
        { label: 'G-Bewilligung', value: 'Konkurrierende Besteuerung', tone: 'warning' },
        { label: 'B-Bewilligung', value: 'Nur Schweizer Steuern', tone: 'success' },
        { label: 'Krankenkasse', value: 'LAMal Pflicht (B)', tone: 'accent' },
        { label: 'Gleichstand, ledig', value: permitBreakEvenCopy('de', 'WITHIN_20KM').singleTile, tone: 'neutral' },
      ],
      advice: permitBreakEvenCopy('de', 'WITHIN_20KM').advice,
      ctaPrimary: { label: 'G vs B Szenarien berechnen', href: '/de/gehalt-berechnen/' },
      ctaSecondary: { label: 'LAMal vs SSN Vergleich', href: HEALTH_HREF.de },
      table: permitBreakEvenCopy('de', 'WITHIN_20KM').table,
      faqs: [
        { q: 'Ab welchem Lohn lohnt sich die Bewilligung B?', a: permitBreakEvenCopy('de', 'WITHIN_20KM').salaryAnswer },
        { q: 'Kann ich von G zu B wechseln und denselben Job behalten?', a: 'Ja, aber Wohnsitz muss in die Schweiz (>183 Tage/Jahr) und B-Bewilligung beim Schweizer Wohnort beantragen.' },
        { q: 'LAMal oder SSN mit G-Bewilligung?', a: 'Berechtigte EU-Staatsangehörige mit Wohnsitz in Italien können beim zuständigen Arbeitskanton innerhalb von drei Monaten nach Arbeitsbeginn formell die Befreiung von der KVG beantragen. Eine SSN-Anmeldung allein genügt nicht. Die Wahl kann nicht frei geändert werden; bei bisheriger KVG-Versicherung kann die Geburt eines Kindes je nach Familiensituation eine erneute Ausübung innerhalb von drei Monaten ermöglichen: vorher mit dem Kanton und der italienischen ASL klären. Die KVG deckt die Schweiz besser ab, der SSN Italien. Siehe den Vergleich. Quelle: BAG, https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera' },
      ],
    },
    fr: {
      eyebrow: 'Permis G vs B · Communes de la liste',
      tagline: 'Frontalier (G) vs résident CH (B) à brut égal : qui touche le plus de net ?',
      tiles: [
        { label: 'Permis G', value: 'Imposition concurrente', tone: 'warning' },
        { label: 'Permis B', value: 'Impôts CH seulement', tone: 'success' },
        { label: 'Caisse maladie', value: 'LAMal obligatoire (B)', tone: 'accent' },
        { label: 'Équilibre, célibataire', value: permitBreakEvenCopy('fr', 'WITHIN_20KM').singleTile, tone: 'neutral' },
      ],
      advice: permitBreakEvenCopy('fr', 'WITHIN_20KM').advice,
      ctaPrimary: { label: 'Calculer scénarios G vs B', href: '/fr/calculer-salaire/' },
      ctaSecondary: { label: 'Comparer LAMal vs SSN', href: HEALTH_HREF.fr },
      table: permitBreakEvenCopy('fr', 'WITHIN_20KM').table,
      faqs: [
        { q: 'À partir de quel salaire le permis B est-il avantageux ?', a: permitBreakEvenCopy('fr', 'WITHIN_20KM').salaryAnswer },
        { q: 'Puis-je passer de G à B en gardant le même travail ?', a: 'Oui, mais transfert de résidence en Suisse (>183 jours/an) et demande de permis B à la commune CH.' },
        { q: 'LAMal ou SSN avec permis G ?', a: 'Les citoyens UE résidant en Italie qui disposent du droit d’option peuvent demander formellement une exemption de la LAMal à l’autorité du canton de travail dans les trois mois suivant le début de l’activité. L’inscription au SSN seule ne suffit pas. Le choix ne peut pas être modifié librement ; pour une personne précédemment assurée LAMal, la naissance d’un enfant peut permettre un nouvel exercice dans les trois mois, selon la situation familiale : vérifier auparavant avec le canton et l’ASL italienne. La LAMal couvre mieux la Suisse et le SSN l’Italie. Voir le comparateur. Source : OFSP, https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera' },
      ],
    },
  },

  'confronto-permesso-g-vs-b-oltre-20km': {
    it: {
      eyebrow: 'Permesso G vs B · Fuori dall’elenco',
      tagline: 'Frontaliere che abita in un comune fuori dall’elenco (G) o residente in Svizzera (B): il netto a parità di stipendio, dopo la cassa malati.',
      tiles: [
        { label: 'G fuori dall’elenco', value: '100% fonte + IRPEF IT', tone: 'danger' },
        { label: 'Permit B', value: 'Solo tasse CH', tone: 'success' },
        { label: 'B − G su CHF 80.000', value: permitBreakEvenCopy('it', 'OVER_20KM').gap80, tone: 'accent' },
        { label: 'Pareggio, single', value: permitBreakEvenCopy('it', 'OVER_20KM').singleTile, tone: 'neutral' },
      ],
      advice: permitBreakEvenCopy('it', 'OVER_20KM').advice,
      ctaPrimary: { label: 'Calcola G fuori dall’elenco vs B', href: '/calcola-stipendio/' },
      ctaSecondary: { label: 'Confronto LAMal vs SSN', href: '/compara-servizi/confronta-casse-malati/' },
      table: permitBreakEvenCopy('it', 'OVER_20KM').table,
      faqs: [
        { q: 'Perché con il G si pagano più imposte?', a: 'Perché se il tuo comune non è nell\'elenco la ritenuta svizzera è ordinaria, senza la riduzione all\'80%, e l\'Italia tassa il reddito con credito per l\'imposta svizzera. Il permesso B paga solo la fonte CH.' },
        { q: 'Quali requisiti per il permesso B?', a: 'Contratto di lavoro CH valido, alloggio a tuo nome, dimostrazione mezzi sufficienti, dichiarazione iscrizione anagrafica al Comune CH. Variabile per cantone.' },
        { q: 'Conviene anche se ho famiglia in Italia?', a: `Dipende da casa, scuole, lavoro del coniuge e premi per ogni familiare. Con coniuge e 2 figli il pareggio dopo la cassa malati va ${permitBreakEvenCopy('it', 'OVER_20KM').family}, prima dell’affitto.` },
      ],
    },
    en: {
      eyebrow: 'Permit G vs B · Outside the list',
      tagline: 'Cross-border worker living outside the listed municipalities (G) or Swiss resident (B): net pay on the same salary, after health insurance.',
      tiles: [
        { label: 'G outside the list', value: '100% source + IT IRPEF', tone: 'danger' },
        { label: 'Permit B', value: 'Swiss tax only', tone: 'success' },
        { label: 'B − G on CHF 80,000', value: permitBreakEvenCopy('en', 'OVER_20KM').gap80, tone: 'accent' },
        { label: 'Break-even, single', value: permitBreakEvenCopy('en', 'OVER_20KM').singleTile, tone: 'neutral' },
      ],
      advice: permitBreakEvenCopy('en', 'OVER_20KM').advice,
      ctaPrimary: { label: 'Calculate G outside the list vs B', href: '/en/calculate-salary/' },
      ctaSecondary: { label: 'LAMal vs SSN comparison', href: HEALTH_HREF.en },
      table: permitBreakEvenCopy('en', 'OVER_20KM').table,
      faqs: [
        { q: 'Why does the G permit mean more tax?', a: 'Because Swiss withholding is ordinary if your municipality is not on the list, without the reduction to 80%, and Italy taxes the income with a credit for Swiss tax. Permit B pays only Swiss source tax.' },
        { q: 'What are B-permit requirements?', a: 'Valid Swiss employment contract, accommodation in your name, sufficient means, registration at the Swiss municipality. Varies by canton.' },
        { q: 'Worth it if my family lives in Italy?', a: `It depends on housing, schools, your partner’s job and a premium for every family member. With a spouse and 2 children, break-even after health insurance is ${permitBreakEvenCopy('en', 'OVER_20KM').family}, before rent.` },
      ],
    },
    de: {
      eyebrow: 'G vs B · Ausserhalb der Liste',
      tagline: 'Grenzgänger mit Wohnsitz ausserhalb der Gemeinden der Liste (G) oder in der Schweiz wohnhaft (B): das Netto bei gleichem Lohn, nach Krankenkasse.',
      tiles: [
        { label: 'G ausserhalb der Liste', value: '100% Quelle + IT-IRPEF', tone: 'danger' },
        { label: 'B-Bewilligung', value: 'Nur Schweizer Steuern', tone: 'success' },
        { label: 'B − G bei CHF 80’000', value: permitBreakEvenCopy('de', 'OVER_20KM').gap80, tone: 'accent' },
        { label: 'Gleichstand, ledig', value: permitBreakEvenCopy('de', 'OVER_20KM').singleTile, tone: 'neutral' },
      ],
      advice: permitBreakEvenCopy('de', 'OVER_20KM').advice,
      ctaPrimary: { label: 'G ausserhalb der Liste vs B berechnen', href: '/de/gehalt-berechnen/' },
      ctaSecondary: { label: 'LAMal vs SSN Vergleich', href: HEALTH_HREF.de },
      table: permitBreakEvenCopy('de', 'OVER_20KM').table,
      faqs: [
        { q: 'Warum fallen mit G mehr Steuern an?', a: 'Weil die ordentliche Schweizer Quellensteuer gilt, wenn Ihre Gemeinde nicht auf der Liste steht, ohne Reduktion auf 80 %, und Italien das Einkommen mit Anrechnung der Schweizer Steuer besteuert. B zahlt nur CH-Quellensteuer.' },
        { q: 'Was braucht eine B-Bewilligung?', a: 'Gültiger CH-Arbeitsvertrag, Wohnung auf eigenen Namen, ausreichende Mittel, Anmeldung bei der CH-Wohngemeinde. Kanton-abhängig.' },
        { q: 'Lohnt es sich auch mit Familie in Italien?', a: `Das hängt von Wohnung, Schule, Arbeit des Ehepartners und den Prämien für jedes Familienmitglied ab. Mit Ehepartner und 2 Kindern liegt der Gleichstand nach der Krankenkasse bei ${permitBreakEvenCopy('de', 'OVER_20KM').family}, vor der Miete.` },
      ],
    },
    fr: {
      eyebrow: 'Permis G vs B · Hors de la liste',
      tagline: 'Frontalier domicilié hors des communes de la liste (G) ou résident suisse (B) : le net à salaire égal, après l’assurance maladie.',
      tiles: [
        { label: 'G hors de la liste', value: '100% source + IRPEF IT', tone: 'danger' },
        { label: 'Permis B', value: 'Impôts CH seulement', tone: 'success' },
        { label: 'B − G sur CHF 80 000', value: permitBreakEvenCopy('fr', 'OVER_20KM').gap80, tone: 'accent' },
        { label: 'Équilibre, célibataire', value: permitBreakEvenCopy('fr', 'OVER_20KM').singleTile, tone: 'neutral' },
      ],
      advice: permitBreakEvenCopy('fr', 'OVER_20KM').advice,
      ctaPrimary: { label: 'Calculer G hors de la liste vs B', href: '/fr/calculer-salaire/' },
      ctaSecondary: { label: 'Comparer LAMal vs SSN', href: HEALTH_HREF.fr },
      table: permitBreakEvenCopy('fr', 'OVER_20KM').table,
      faqs: [
        { q: 'Pourquoi paie-t-on plus d’impôts avec le permis G ?', a: 'Parce que la retenue suisse est ordinaire si votre commune n\'est pas dans la liste, sans réduction à 80 %, et l\'Italie impose le revenu avec un crédit pour l\'impôt suisse. Le permis B ne paie que l\'impôt source CH.' },
        { q: 'Quelles sont les exigences du permis B ?', a: 'Contrat de travail CH valide, logement à votre nom, ressources suffisantes, déclaration d\'inscription à la commune CH. Variable selon canton.' },
        { q: 'Et si ma famille vit en Italie ?', a: `Cela dépend du logement, de l’école, du travail du conjoint et des primes de chaque membre de la famille. Avec conjoint et 2 enfants, l’équilibre après l’assurance maladie va ${permitBreakEvenCopy('fr', 'OVER_20KM').family}, avant le loyer.` },
      ],
    },
  },
};

function parseNetComparisonPath(canonicalPath: string): { key: NetComparisonKey; locale: SalaryLocale } | null {
  const stripped = canonicalPath.replace(/\/+$/, '');
  // All 4 net-comparison scenarios × 4 locales. Slugs match
  // services/router.ts REVERSE_SALARY_SUBTAB_BY_LOCALE tables and the
  // hreflang alternates emitted in dist/sitemap-pages.xml.
  const slugMap: Array<{ slug: string; key: NetComparisonKey; locale: SalaryLocale }> = [
    // confronto-netto-2025-2026-entro-20km
    { slug: '/calcola-stipendio/confronto-netto-2025-2026-entro-20km', key: 'confronto-netto-2025-2026-entro-20km', locale: 'it' },
    { slug: '/en/calculate-salary/net-comparison-2025-2026-within-20km', key: 'confronto-netto-2025-2026-entro-20km', locale: 'en' },
    { slug: '/de/gehalt-berechnen/nettovergleich-2025-2026-bis-20km', key: 'confronto-netto-2025-2026-entro-20km', locale: 'de' },
    { slug: '/fr/calculer-salaire/comparaison-net-2025-2026-moins-20km', key: 'confronto-netto-2025-2026-entro-20km', locale: 'fr' },
    // confronto-netto-2025-2026-oltre-20km
    { slug: '/calcola-stipendio/confronto-netto-2025-2026-oltre-20km', key: 'confronto-netto-2025-2026-oltre-20km', locale: 'it' },
    { slug: '/en/calculate-salary/net-comparison-2025-2026-over-20km', key: 'confronto-netto-2025-2026-oltre-20km', locale: 'en' },
    { slug: '/de/gehalt-berechnen/nettovergleich-2025-2026-ueber-20km', key: 'confronto-netto-2025-2026-oltre-20km', locale: 'de' },
    { slug: '/fr/calculer-salaire/comparaison-net-2025-2026-plus-20km', key: 'confronto-netto-2025-2026-oltre-20km', locale: 'fr' },
    // confronto-permesso-g-vs-b-entro-20km
    { slug: '/calcola-stipendio/confronto-permesso-g-vs-b-entro-20km', key: 'confronto-permesso-g-vs-b-entro-20km', locale: 'it' },
    { slug: '/en/calculate-salary/permit-g-vs-b-comparison-within-20km', key: 'confronto-permesso-g-vs-b-entro-20km', locale: 'en' },
    { slug: '/de/gehalt-berechnen/vergleich-bewilligung-g-vs-b-bis-20km', key: 'confronto-permesso-g-vs-b-entro-20km', locale: 'de' },
    { slug: '/fr/calculer-salaire/comparaison-permis-g-vs-b-moins-20km', key: 'confronto-permesso-g-vs-b-entro-20km', locale: 'fr' },
    // confronto-permesso-g-vs-b-oltre-20km
    { slug: '/calcola-stipendio/confronto-permesso-g-vs-b-oltre-20km', key: 'confronto-permesso-g-vs-b-oltre-20km', locale: 'it' },
    { slug: '/en/calculate-salary/permit-g-vs-b-comparison-over-20km', key: 'confronto-permesso-g-vs-b-oltre-20km', locale: 'en' },
    { slug: '/de/gehalt-berechnen/vergleich-bewilligung-g-vs-b-ueber-20km', key: 'confronto-permesso-g-vs-b-oltre-20km', locale: 'de' },
    { slug: '/fr/calculer-salaire/comparaison-permis-g-vs-b-plus-20km', key: 'confronto-permesso-g-vs-b-oltre-20km', locale: 'fr' },
  ];
  for (const { slug, key, locale } of slugMap) {
    if (stripped === slug) return { key, locale };
  }
  return null;
}

function resolveScenarioData(canonicalPath: string): { data: SalaryLandingData; locale: SalaryLocale } {
  const stripped = canonicalPath.replace(/\/+$/, '');
  // 1. Hub lookup
  const hubHit = HUB_PATH_TO_KEY[stripped];
  if (hubHit) {
    // HUB_SCENARIOS[key][locale] may be undefined for hubs that only ship
    // an IT dataset; fall back to IT when the requested locale is missing.
    const localeData = HUB_SCENARIOS[hubHit.key][hubHit.locale] ?? HUB_SCENARIOS[hubHit.key].it;
    if (localeData) return { data: localeData, locale: hubHit.locale };
  }
  // 2. Salary-tier pattern
  const tierHit = parseSalaryTierPath(canonicalPath);
  if (tierHit) {
    return {
      data: buildSalaryTierData({ ral: tierHit.ral, variant: tierHit.variant }, tierHit.locale),
      locale: tierHit.locale,
    };
  }
  // 3. Net-comparison pattern (regime 2025 vs 2026, permit G vs B)
  const compHit = parseNetComparisonPath(canonicalPath);
  if (compHit) {
    return {
      data: NET_COMPARISON_SCENARIOS[compHit.key][compHit.locale],
      locale: compHit.locale,
    };
  }
  // 4. Generic default — anything else under /calcola-stipendio/*
  const locale = detectLocale(canonicalPath);
  const pack = LOCALE_PACKS[locale];
  return {
    data: {
      eyebrow: pack.breadcrumbHub,
      tagline: pack.ctaPrimary,
      tiles: [
        { label: locale === 'it' ? 'Aliquote' : locale === 'en' ? 'Rates' : locale === 'de' ? 'Sätze' : 'Taux', value: `Ticino ${BUILD_TARIFF_YEAR}`, tone: 'accent' },
        { label: locale === 'it' ? 'Franchigia IT' : locale === 'en' ? 'IT allowance' : locale === 'de' ? 'IT-Freibetrag' : 'Franchise IT', value: 'EUR 10.000', tone: 'success' },
        { label: locale === 'it' ? 'Cambio' : locale === 'en' ? 'FX rate' : locale === 'de' ? 'Kurs' : 'Taux', value: 'CHF/EUR TwelveData', tone: 'neutral' },
        { label: locale === 'it' ? 'Tabelle fonte' : locale === 'en' ? 'Source tables' : locale === 'de' ? 'Quelltabellen' : 'Barèmes source', value: 'A · B · C · H', tone: 'neutral' },
      ],
      ctaPrimary: { label: pack.ctaPrimary, href: pack.simulatorHref },
      ctaSecondary: { label: pack.ctaSecondary, href: pack.whatIfHref },
    },
    locale,
  };
}

// ── Renderers ────────────────────────────────────────────────────────────────

function renderAdvice(label: string, text: string): string {
  return `<aside data-salary-advice class="s-twrn" style="margin:0 0 18px"><p style="${SMALL_HEADING_STYLE};margin:0 0 6px">${esc(label)}</p><p class="s-1LDhZh">${esc(text)}</p></aside>`;
}

function renderCtaBlock(
  primary: SalaryLandingData['ctaPrimary'],
  secondary: SalaryLandingData['ctaSecondary'],
): string {
  const secondaryHtml = secondary
    ? `<a href="${esc(secondary.href)}" style="${LINK_ACCENT_STYLE};font-weight:600;font-size:15px;display:inline-flex;align-items:center;min-height:44px;padding:8px 0;align-self:center">${esc(secondary.label)} →</a>`
    : '';
  return `<div class="s-iB_-rV"><a href="${esc(primary.href)}" class="s-cta">${esc(primary.label)} →</a>${secondaryHtml}</div>`;
}

function renderTable(table: SalaryTable): string {
  const headCells = table.headers
    .map((h) => `<th scope="col" class="s-thd">${esc(h)}</th>`)
    .join('');
  const bodyRows = table.rows
    .map((row) => {
      const rowStyle = row.emphasized
        ? 'background:var(--color-accent-subtle)'
        : '';
      const cells = row.cells
        .map(
          (c, i) =>
            `<td class="s-tcl"${i === row.cells.length - 1 ? ' style="font-weight:700;color:var(--color-heading)"' : ''}>${esc(c)}</td>`,
        )
        .join('');
      return `<tr style="${rowStyle}">${cells}</tr>`;
    })
    .join('');
  const footnote = table.footnote
    ? `<p class="s-9KOPUg">${esc(table.footnote)}</p>`
    : '';
  return `<section class="s-KZc0LQ" aria-labelledby="salary-table-caption"><p id="salary-table-caption" style="${SMALL_HEADING_STYLE};margin:0 0 10px">${esc(table.caption)}</p><div class="s-eC0-6I"><table class="s-tbl"><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table></div>${footnote}</section>`;
}

function renderFaqs(label: string, faqs: ReadonlyArray<SalaryFaqItem>): string {
  if (!faqs.length) return '';
  const items = faqs
    .map(
      (f) =>
        `<details class="s-s_Pd_q"><summary class="s-qfelts">${esc(f.q)}</summary><p class="s-IA4FeZ">${esc(f.a)}</p></details>`,
    )
    .join('');
  return `<section class="s-KZc0LQ"><p style="${SMALL_HEADING_STYLE};margin:0 0 4px">${esc(label)}</p>${items}</section>`;
}

export interface BuildSalaryLandingArgs {
  readonly canonicalPath: string;
  readonly h1Text: string;
  readonly seoDesc: string;
  readonly editorialHtml: string;
  readonly navHtml: string;
}

export interface RenderShellArgs {
  readonly h1Text: string;
  /** Optional rich HTML to render in the data-area slot (replaces auto-rendered table from data.table). */
  readonly dataAreaHtmlOverride?: string;
  /** Long prose block (5+ paragraph editorial, related-grid, AdSense) rendered at the bottom. */
  readonly editorialHtml?: string;
  /** Footer nav block (raw HTML). */
  readonly navHtml?: string;
}

/**
 * Render the mobile-first SEO-landing shell from explicit data + locale.
 * Used directly by salaryHubPlugin (which computes per-scenario data from
 * `SalaryHubScenario` + `SimulationResult`). `buildSalaryLandingBody` is
 * a thin wrapper that first resolves data from a canonical path.
 */
export function renderSalaryLandingShell(
  data: SalaryLandingData,
  locale: SalaryLocale,
  args: RenderShellArgs,
): string {
  const pack = LOCALE_PACKS[locale];

  const breadcrumb = renderBreadcrumb([
    { label: pack.breadcrumbHome, href: '/' },
    { label: pack.breadcrumbHub, href: pack.hubHref },
    { label: args.h1Text },
  ]);

  const eyebrow = `<p style="${HERO_EYEBROW_STYLE}">${esc(data.eyebrow)}</p>`;
  const h1 = `<h1 style="${H1_STYLE}">${esc(args.h1Text)}</h1>`;
  const lede = `<p style="${LEDE_STYLE}">${esc(data.tagline)}</p>${data.metaHtml ?? ''}`;

  // Wire the primary CTA href into the first `accent`-toned tile so the
  // visually prominent headline metric becomes a tap target. Closes the
  // `$dead_click` hotspot observed on calc SEO variants (e.g.
  // /calcola-stipendio/nuovi-frontalieri-oltre-20-km — 24 dead clicks in 7d)
  // where users tap the rounded, colored tile expecting it to be interactive.
  let accentLinked = false;
  const tilesWithHref = data.tiles.map((t) => {
    if (!accentLinked && (t.tone ?? 'accent') === 'accent' && data.ctaPrimary?.href) {
      accentLinked = true;
      return { ...t, href: data.ctaPrimary.href };
    }
    return t;
  });
  const tilesHtml = renderStatGrid(tilesWithHref);
  const adviceHtml = data.advice ? renderAdvice(pack.adviceLabel, data.advice) : '';
  const ctaHtml = renderCtaBlock(data.ctaPrimary, data.ctaSecondary);
  const dataAreaHtml = args.dataAreaHtmlOverride ?? (data.table ? renderTable(data.table) : '');
  const faqsHtml = data.faqs ? renderFaqs(pack.faqsLabel, data.faqs) : '';

  const prose = args.editorialHtml
    ? `<section class="s-jybItB">${args.editorialHtml}</section>`
    : '';

  const navHtml = args.navHtml
    ? `<nav class="s-GJASh3" aria-label="${esc(pack.navLabel)}">${args.navHtml}</nav>`
    : '';

  return `<div class="s-mgGJ2k">${breadcrumb}<header class="s-UWtNGG">${eyebrow}${h1}${lede}</header>${tilesHtml}${adviceHtml}${ctaHtml}${dataAreaHtml}${faqsHtml}${prose}${navHtml}</div>`;
}

export function buildSalaryLandingBody(args: BuildSalaryLandingArgs): string {
  const { data, locale } = resolveScenarioData(args.canonicalPath);
  const stripped = args.canonicalPath.replace(/\/+$/, '');
  // #naspi-simulator-root (literal string mirrored in App.tsx) is left EMPTY
  // so React can portal the real interactive SeasonalNaspiSimulator onto it
  // on hydration — same mechanism as the rail-ad/footer portals in App.tsx.
  // The computed table is a SIBLING (#naspi-simulator-fallback), not a child
  // of the anchor: createPortal does not clear a container's pre-existing DOM
  // children, so putting the fallback inside the anchor would leave both the
  // static table and the live tool visible after hydration. App.tsx removes
  // the fallback once the portal mounts. Pre-hydration/no-JS crawlers still
  // see the real computed table.
  const dataAreaHtmlOverride = stripped === '/calcola-stipendio/lavoro-stagionale-vs-annuale-naspi-frontalieri' && data.table
    ? `<div id="naspi-simulator-fallback">${renderTable(data.table)}</div><div id="naspi-simulator-root"></div>`
    : undefined;
  return renderSalaryLandingShell(data, locale, {
    h1Text: args.h1Text,
    editorialHtml: args.editorialHtml,
    navHtml: args.navHtml,
    dataAreaHtmlOverride,
  });
}

// ── Test helpers (exported for unit tests) ──────────────────────────────────

export const _internal = {
  parseSalaryTierPath,
  parseNetComparisonPath,
  resolveScenarioData,
  buildSalaryTierData,
  tierDecomposition,
  ralNetRows,
  payslipRows,
  whatIfRows,
  OVER20_ROWS,
  HUB_PATH_TO_KEY,
};
