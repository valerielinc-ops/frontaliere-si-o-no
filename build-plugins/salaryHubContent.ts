/**
 * Salary Hub SEO — Parameterized content templates for 4 locales.
 *
 * Each page contains: H1, results table, 5-7 editorial paragraphs,
 * FAQ schema, related scenario links, CTA to full calculator, and
 * contextual affiliate recommendations.
 *
 * Templates are deterministic (no AI) — each produces unique content
 * because the numbers, tax tables, and explanations vary per scenario.
 */

import { FISCAL_PARAMS_UPDATED_AT } from '../services/contentDates';
import { renderRevenueNoteHtml } from '../services/revenueDisclosure';
import { renderFiscalParamsDate } from './shared/fiscalParamsDate';
import { SimulationResult } from '../types';
import { calculateSimulation } from '../services/calculationService';
import { ticinoTariffCode, type TicinoWithholdingTaxYear } from '../services/withholdingTariffTi';
import { SalaryHubScenario, buildFullPath, getRelatedScenarios, LOCALE_CALC_PREFIX, scenarioToInputs } from './salaryHubScenarios';
import { adSlotHtml } from './lib/adSlotHtml';
import { BASE_URL } from './constants';
import { DEFAULT_EXCHANGE_RATE_DATE } from '../constants';
import exchangeSnapshot from '../data/exchange-rate-snapshot.json';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { renderHreflangTags } from './shared/hreflang';
import { renderAuthoritativeSourcesHtml } from './shared/authoritativeSources';
import { buildNearestExchangeAmountPath } from '../services/exchangeSsgPaths';
import { italianPercent } from './shared/italianPercent';
import { formatExchangeRateAttribution } from './shared/publishedMeasurements.mjs';
import { META_DESCRIPTION_MAX_CHARS } from './shared/titleSuffix';
import { renderSalaryHubWageComparison } from './salaryHubWageComparison';
import { renderScenarioLeverComparison } from './shared/scenarioLeverComparison';
import {
  renderSalaryLandingShell,
  type SalaryLandingData,
  type SalaryLocale,
} from './shared/salaryLandingShell';

type Locale = 'it' | 'en' | 'de' | 'fr';

// Default import: a snapshot without `source` must not break the build, as a named import would.
const EXCHANGE_RATE_SOURCE = (exchangeSnapshot as { source?: string }).source;

// ── Number formatting ───────────────────────────────────────────

const fmtCHF = (n: number): string => Math.round(n).toLocaleString('de-CH');
const fmtEUR = (n: number): string => Math.round(n).toLocaleString('de-DE');
const fmtPct = (n: number): string => (n * 100).toFixed(1);

/**
 * Human tax-table letter from the calc source key: 'calc.tableA' → 'A'.
 * `details.source` carries the i18n KEY (see calculationService.ts
 * getTicinoTaxRate), not display copy — interpolating a bare
 * `replace('calc.', '')` leaked the raw identifier into meta descriptions
 * and body prose ("Tabella tableA", issue #3519). One shared helper for all
 * template call sites so the munging can't drift again; anything that isn't
 * a clean single table letter falls back to 'A' (the pre-existing default).
 */
/** Profilo minimo dietro ogni lettera ordinaria, nella forma che il motore chiede. */
const TARIFF_PROFILE = {
  A: { maritalStatus: 'SINGLE', children: 0, spouseWorks: false },
  B: { maritalStatus: 'MARRIED', children: 0, spouseWorks: false },
  C: { maritalStatus: 'MARRIED', children: 0, spouseWorks: true },
  H: { maritalStatus: 'SINGLE', children: 1, spouseWorks: false },
} as const;

/**
 * Lettera della tariffa che il motore legge per lo scenario: i nuovi frontalieri
 * entro 20 km usano R/S/T/U; oltre 20 km A/B/C/H nel 2026 e W/X/Y/Z dal 2027.
 */
const frontierTariffLetter = (s: SalaryHubScenario, ordinary: string, year: TicinoWithholdingTaxYear): string => {
  const profile = (TARIFF_PROFILE as Record<string, (typeof TARIFF_PROFILE)[keyof typeof TARIFF_PROFILE] | undefined>)[ordinary];
  if (!profile) return ordinary;
  const within20 = s.distanceZone === 'WITHIN_20KM';
  return ticinoTariffCode({ ...profile, newFrontierWithin20km: s.frontierType === 'NEW' && within20, abroadOutsideAgreement: !within20 }, year)[0];
};

const taxTableCode = (source?: string): string => {
  const code = (source ?? '').replace(/^calc\.table/, '');
  return /^[A-Z]$/.test(code) ? code : 'A';
};

// ── Locale labels ───────────────────────────────────────────────

interface Labels {
  siteName: string;
  home: string;
  calcSection: string;
  grossIncome: string;
  socialDeductions: string;
  withholdingTax: string;
  irpefItaly: string;
  healthInsurance: string;
  netAnnual: string;
  netMonthly: string;
  chResident: string;
  itFrontier: string;
  savings: string;
  annual: string;
  monthly: string;
  taxTable: string;
  effectiveRate: string;
  familyAllowance: string;
  personalizeBtn: string;
  relatedTitle: string;
  faqTitle: string;
  breadcrumbCalc: string;
  oldFrontier: string;
  newFrontier: string;
  single: string;
  married: string;
  childrenLabel: (n: number) => string;
  within20: string;
  over20: string;
  howToCalcTitle: string;
  regimeTitle: string;
  familyTitle: string;
  budgetTitle: string;
  tipsTitle: string;
  howToCalc: (salary: number, scenario: SalaryHubScenario, result: SimulationResult) => string;
  regimeExplain: (scenario: SalaryHubScenario, result: SimulationResult) => string;
  familyExplain: (scenario: SalaryHubScenario, result: SimulationResult) => string;
  budgetExplain: (scenario: SalaryHubScenario, result: SimulationResult) => string;
  tipsExplain: (scenario: SalaryHubScenario, result: SimulationResult) => string;
  metaTitle: (scenario: SalaryHubScenario) => string;
  metaDesc: (scenario: SalaryHubScenario, result: SimulationResult) => string;
  h1: (scenario: SalaryHubScenario) => string;
  subtitle: (scenario: SalaryHubScenario, result: SimulationResult) => string;
  faqItems: (scenario: SalaryHubScenario, result: SimulationResult) => Array<{ q: string; a: string }>;
}

/** Oltre 20 km il comune è fuori dall'Accordo: lì non si scrive «nuovo frontaliere». */
const isOutsideAgreement = (s: SalaryHubScenario): boolean => s.frontierType === 'NEW' && s.distanceZone === 'OVER_20KM';

interface ScenarioTitleWords {
  amount: (chf: string) => string;
  newWorker: string;
  oldWorker: string;
  over20: string;
  /** Used when nothing follows, so there is room for the full phrase. */
  over20Alone: string;
  married: string;
  marriedOver20: string;
  children: (count: number) => string;
}

/**
 * `<title>` of a scenario: the amount, then what sets it apart from the other
 * scenarios of the same amount. «New» and «old» already mean a home within 20 km
 * (outside it the agreement does not apply), so that zone is left out. The
 * longest one fits TITLE_MAX_CHARS; buildSeoPageHtml adds the brand when it can.
 */
function scenarioTitle(s: SalaryHubScenario, words: ScenarioTitleWords): string {
  const married = s.maritalStatus === 'MARRIED';
  const outside = isOutsideAgreement(s);
  const worker = outside
    ? (married || s.children > 0 ? words.over20 : words.over20Alone)
    : (s.frontierType === 'OLD' ? words.oldWorker : words.newWorker);
  const spouse = married ? (outside ? words.marriedOver20 : words.married) : '';
  const children = s.children > 0 ? `, ${words.children(s.children)}` : '';
  return `${words.amount(fmtCHF(s.salary))}${worker}${spouse}${children}`;
}

function scenarioDesc(s: SalaryHubScenario, l: Labels): string {
  const parts: string[] = [];
  if (s.maritalStatus === 'MARRIED') parts.push(l.married);
  else parts.push(l.single);
  if (s.children > 0) parts.push(l.childrenLabel(s.children));
  if (s.frontierType === 'OLD') parts.push(l.oldFrontier);
  else if (!isOutsideAgreement(s)) parts.push(l.newFrontier);
  if (s.distanceZone === 'OVER_20KM') parts.push(l.over20);
  else parts.push(l.within20);
  return parts.join(', ');
}

// ── Italian labels ──────────────────────────────────────────────

/**
 * Verdetto unico del confronto netto Permesso B / Permesso G. Tile, consiglio,
 * FAQ, badge e budget leggono solo questo: `savingsCHF` e' netto frontaliere
 * meno netto residente, e chi ne rileggeva il segno a mano l'aveva invertito.
 */
export interface NetComparison {
  readonly winner: 'frontier' | 'resident' | 'tie';
  readonly gapCHF: number;
  readonly gapEUR: number;
}

type VerdictCopy = Record<NetComparison['winner'], (gapCHF: string, gapEUR: string) => string>;

export function compareNet(r: SimulationResult): NetComparison {
  const gap = r.itResident.netIncomeAnnual - r.chResident.netIncomeAnnual;
  const gapCHF = Math.abs(gap);
  if (gapCHF < 1) return { winner: 'tie', gapCHF: 0, gapEUR: 0 };
  return { winner: gap > 0 ? 'frontier' : 'resident', gapCHF, gapEUR: gapCHF * r.exchangeRate };
}

function verdictText(r: SimulationResult, copy: VerdictCopy): string {
  const c = compareNet(r);
  return copy[c.winner](fmtCHF(c.gapCHF), fmtEUR(c.gapEUR));
}

/** Same CHF source-withholding amount rendered in the comparison table. */
export function getSwissWithholdingAmountCHF(result: SimulationResult): number {
  return result.itResident.taxes - (result.itResident.details.irpefDetails?.finalNetTaxEUR ?? 0) / result.exchangeRate;
}

function fmtPercentForLocale(value: number, locale: Locale): string {
  const localeTag: Record<Locale, string> = { it: 'it-IT', en: 'en-GB', de: 'de-DE', fr: 'fr-FR' };
  return new Intl.NumberFormat(localeTag[locale], { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}

/**
 * Imposta alla fonte in percento del lordo, unica fonte per meta, testo e FAQ.
 * `itResident.details.effectiveRate` NON e' questa cifra: somma ritenuta
 * svizzera e IRPEF, e la meta la chiamava «aliquota» accanto alla tabella.
 *
 * La base e' una sola: gli assegni familiari fanno parte del salario imponibile
 * alla fonte. Con 75.000 CHF e un figlio la base e' 77.580: la stessa imposta
 * divisa per 75.000 dava 3,62%, un'aliquota che nella tabella U1 non esiste.
 */
export function withholdingRates(s: SalaryHubScenario, r: SimulationResult): {
  /** Lordo imponibile alla fonte: salario piu' assegni familiari (Direttiva TI). */
  readonly baseCHF: number;
  readonly includesAllowance: boolean;
  readonly ordinaryCHF: number;
  readonly actualCHF: number;
  readonly ordinaryPct: number;
  readonly actualPct: number;
  readonly ordinaryTariff: string;
  readonly actualTariff: string;
} {
  const ordinaryTariff = taxTableCode(r.chResident.details.source);
  const ordinaryCHF = Math.round(r.chResident.taxes);
  const actualCHF = Math.round(getSwissWithholdingAmountCHF(r));
  const baseCHF = s.salary + r.chResident.familyAllowance;
  return {
    baseCHF,
    includesAllowance: baseCHF > s.salary,
    ordinaryCHF,
    actualCHF,
    ordinaryPct: (ordinaryCHF / baseCHF) * 100,
    actualPct: (actualCHF / baseCHF) * 100,
    ordinaryTariff,
    actualTariff: frontierTariffLetter(s, ordinaryTariff, r.ticinoWithholdingTaxYear),
  };
}

const GROSS_BASE: Record<Locale, readonly [plain: string, withAllowance: string]> = {
  it: ['del lordo', 'del lordo, assegni familiari compresi'],
  en: ['of gross pay', 'of gross pay, family allowances included'],
  de: ['des Bruttolohns', 'des Bruttolohns inklusive Familienzulagen'],
  fr: ['du salaire brut', 'du salaire brut, allocations familiales comprises'],
};

/** «del lordo», e con figli «del lordo, assegni familiari compresi». */
const grossBase = (s: SalaryHubScenario, r: SimulationResult, locale: Locale): string =>
  GROSS_BASE[locale][withholdingRates(s, r).includesAllowance ? 1 : 0];

/** Una cifra decimale, come le tabelle dell'imposta alla fonte. */
const fmtTableRate = (value: number, locale: Locale): string =>
  new Intl.NumberFormat({ it: 'it-IT', en: 'en-GB', de: 'de-DE', fr: 'fr-FR' }[locale], { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value);

/** Accosta le frasi finche' la meta resta intera: oltre il limite la taglierebbe il render. */
function fitMeta(...sentences: string[]): string {
  return sentences.reduce((acc, s) => (acc && acc.length + 1 + s.length > META_DESCRIPTION_MAX_CHARS ? acc : `${acc} ${s}`.trim()), '');
}

/**
 * Peso di tutte le imposte, detto per quello che e'. Solo per chi paga anche
 * in Italia: per i vecchi frontalieri coincide con l'imposta alla fonte.
 */
function totalTaxSentence(s: SalaryHubScenario, r: SimulationResult, locale: Locale): string {
  const total = fmtTableRate(r.itResident.details.effectiveRate, locale);
  const base = grossBase(s, r, locale);
  if (locale === 'en') return `Total tax in Switzerland and Italy: about ${total}% ${base}.`;
  if (locale === 'de') return `Steuern in der Schweiz und in Italien zusammen: rund ${total}% ${base}.`;
  if (locale === 'fr') return `Total des impôts en Suisse et en Italie : environ ${total} % ${base}.`;
  return `Imposte totali tra Svizzera e Italia: circa ${total}% ${base}.`;
}

/**
 * Dal 2027 le tabelle S/T/U e X/Y/Z perdono la deduzione cantonale per figli.
 * Aliquote dei file AFC tar26ti e tar27ti; motivo nella modifica della legge
 * tributaria ticinese del 15.9.2026 (BU 39/2026) e nella Direttiva TI 2027,
 * n. 2.3.3. La nota vale solo per chi ha figli.
 */
const CHILD_DEDUCTION_2027: Record<Locale, { within20: string; over20: string; recovery: string }> = {
  it: {
    within20: "Dal 2027 in Ticino i nuovi frontalieri perdono la deduzione cantonale per i figli; i vecchi la mantengono. Con 65'000 franchi lordi, assegni familiari compresi (59'840 di stipendio, da inserire nel simulatore, più 5'160 di assegni), un coniuge senza reddito e due figli si passa dallo 0,8% al 3,3%, cioè da 520 a 2'145 franchi l'anno.",
    over20: "Dal 1° gennaio 2027 in Ticino i nuovi frontalieri perdono la deduzione cantonale e comunale per i figli. La perdono anche chi vive all'estero fuori dall'accordo e chi sceglie in Italia il 25%. Con 65'000 franchi lordi, assegni compresi (59'840 di stipendio, da inserire nel simulatore, più 5'160 di assegni), un coniuge senza reddito e due figli si passa dall'1,1% al 4,2%, cioè da 715 a 2'730 franchi l'anno.",
    recovery: 'Di solito una parte dell\'aumento si recupera con il credito nella dichiarazione italiana, ma lo stipendio mensile è più basso già da gennaio.',
  },
  en: {
    within20: 'From 2027, new cross-border workers in Ticino lose the cantonal child deduction; old ones keep it. On CHF 65,000 gross including family allowances (CHF 59,840 of salary, the figure to enter in the simulator, plus 5,160 of allowances), with a spouse with no income and two children, tax at source rises from 0.8% to 3.3%, or from CHF 520 to CHF 2,145 a year.',
    over20: 'From 1 January 2027, new cross-border workers in Ticino lose the cantonal and municipal child deduction. So do people living abroad outside the agreement and those who choose the 25% option in Italy. On CHF 65,000 gross including allowances (CHF 59,840 of salary, the figure to enter in the simulator, plus 5,160 of allowances), with a spouse with no income and two children, tax at source rises from 1.1% to 4.2%, or from CHF 715 to CHF 2,730 a year.',
    recovery: 'Part of the increase usually comes back as a credit in the Italian tax return, but monthly take-home pay is lower from January.',
  },
  de: {
    within20: "Ab 2027 verlieren neue Grenzgänger im Tessin den kantonalen Kinderabzug; alte behalten ihn. Bei 65'000 Franken brutto einschliesslich Familienzulagen (59'840 Lohn, im Simulator einzugeben, plus 5160 Zulagen), einem Ehepartner ohne Einkommen und zwei Kindern steigt der Satz von 0,8 % auf 3,3 %, also von 520 auf 2145 Franken pro Jahr.",
    over20: "Ab dem 1. Januar 2027 verlieren neue Grenzgänger im Tessin den Kinderabzug von Kanton und Gemeinde. Das gilt auch für im Ausland wohnende Personen ausserhalb des Abkommens und für alle, die in Italien die 25 % wählen. Bei 65'000 Franken brutto einschliesslich Zulagen (59'840 Lohn, im Simulator einzugeben, plus 5160 Zulagen), einem Ehepartner ohne Einkommen und zwei Kindern steigt der Satz von 1,1 % auf 4,2 %, also von 715 auf 2730 Franken pro Jahr.",
    recovery: 'Ein Teil der Erhöhung kommt meist über die Anrechnung in der italienischen Steuererklärung zurück, der monatliche Nettolohn ist aber schon ab Januar tiefer.',
  },
  fr: {
    within20: "Dès 2027, les nouveaux frontaliers du Tessin perdent la déduction cantonale pour enfants ; les anciens la gardent. Avec 65 000 francs bruts, allocations familiales comprises (59 840 de salaire, à saisir dans le simulateur, plus 5 160 d'allocations), un conjoint sans revenu et deux enfants, l'impôt à la source passe de 0,8 % à 3,3 %, soit de 520 à 2 145 francs par an.",
    over20: "Dès le 1er janvier 2027, au Tessin, les nouveaux frontaliers perdent la déduction cantonale et communale pour enfants. C'est aussi le cas des personnes vivant à l'étranger hors de l'accord et de celles qui choisissent les 25 % en Italie. Avec 65 000 francs bruts, allocations comprises (59 840 de salaire, à saisir dans le simulateur, plus 5 160 d'allocations), un conjoint sans revenu et deux enfants, l'impôt à la source passe de 1,1 % à 4,2 %, soit de 715 à 2 730 francs par an.",
    recovery: 'Une partie de la hausse est en général récupérée par le crédit dans la déclaration italienne, mais le salaire mensuel baisse dès janvier.',
  },
};

function childDeductionNote(s: SalaryHubScenario, locale: Locale): string {
  if (s.children === 0 || s.frontierType !== 'NEW') return '';
  const note = CHILD_DEDUCTION_2027[locale];
  return ` ${s.distanceZone === 'WITHIN_20KM' ? note.within20 : note.over20} ${note.recovery}`;
}

/** Frase sull'imposta alla fonte: residente e frontaliere hanno tabelle diverse entro 20 km. */
function withholdingSentence(s: SalaryHubScenario, r: SimulationResult, locale: Locale): string {
  const w = withholdingRates(s, r);
  const ordinary = fmtPercentForLocale(w.ordinaryPct, locale);
  const actual = fmtPercentForLocale(w.actualPct, locale);
  const same = w.ordinaryTariff === w.actualTariff && ordinary === actual;
  const base = grossBase(s, r, locale);
  const year = r.ticinoWithholdingTaxYear;
  if (locale === 'en') {
    return same
      ? `Ticino's ${year} tax at source follows table ${w.actualTariff} and takes ${actual}% ${base}.`
      : `Ticino's ${year} tax at source comes on top: table ${w.actualTariff} for this cross-border worker takes ${actual}% ${base}, while a Swiss resident pays ${ordinary}% under table ${w.ordinaryTariff}.`;
  }
  if (locale === 'de') {
    return same
      ? `Hinzu kommt die Tessiner Quellensteuer ${year} nach Tarif ${w.actualTariff}: ${actual}% ${base}.`
      : `Hinzu kommt die Tessiner Quellensteuer ${year}: Für diesen Grenzgänger gilt Tarif ${w.actualTariff} mit ${actual}% ${base}, für Einwohner der Schweiz Tarif ${w.ordinaryTariff} mit ${ordinary}%.`;
  }
  if (locale === 'fr') {
    return same
      ? `S'y ajoute l'impôt à la source tessinois ${year} selon le barème ${w.actualTariff} : ${actual} % ${base}.`
      : `S'y ajoute l'impôt à la source tessinois ${year} : ce frontalier relève du barème ${w.actualTariff}, soit ${actual} % ${base}, et un résident suisse du barème ${w.ordinaryTariff}, soit ${ordinary} %.`;
  }
  return same
    ? `A questi si aggiunge l'imposta alla fonte ticinese ${year}: con la tabella ${w.actualTariff} è ${italianPercent(w.actualPct, 'il', 2, '%')} ${base}.`
    : `A questi si aggiunge l'imposta alla fonte ticinese ${year}: per questo frontaliere si usa la tabella ${w.actualTariff}, cioè ${italianPercent(w.actualPct, 'il', 2, '%')} ${base}; un residente in Svizzera paga ${italianPercent(w.ordinaryPct, 'il', 2, '%')} con la tabella ${w.ordinaryTariff}.`;
}

function taxTableFaqAnswer(s: SalaryHubScenario, r: SimulationResult, locale: Locale): string {
  const { ordinaryCHF, actualCHF, ordinaryPct, actualPct, ordinaryTariff: table } = withholdingRates(s, r);
  const ordinaryRate = fmtPercentForLocale(ordinaryPct, locale);
  const actualRate = fmtPercentForLocale(actualPct, locale);
  const ordinary = `CHF ${fmtCHF(ordinaryCHF)} (${ordinaryRate}%)`;
  const actual = `CHF ${fmtCHF(actualCHF)} (${actualRate}%)`;
  const base = grossBase(s, r, locale);
  const isNewFrontierWithin20 = s.frontierType === 'NEW' && s.distanceZone === 'WITHIN_20KM';
  // Dal 2027, con figli, la tabella del nuovo frontaliere puo' superare quella ordinaria.
  const exceedsOrdinary = actualCHF > ordinaryCHF;

  if (locale === 'en') {
    return isNewFrontierWithin20
      ? `Table ${table} is the ordinary Ticino tax at source for a Swiss resident: ${ordinary} ${base}. In this qualifying new cross-border worker scenario within 20 km, Swiss tax at source follows the official cross-border table, which already includes the 80% cap of the agreement${exceedsOrdinary
        ? `: ${actual} ${base}. It exceeds the ordinary amount because, from 2027, new cross-border workers no longer get the cantonal child deduction.`
        : ` and is therefore lower than the ordinary amount: ${actual} ${base}.`}`
      : `Table ${table} is the ordinary Ticino tax at source for a Swiss resident: ${ordinary} ${base}. Swiss tax at source in this ${s.frontierType === 'OLD' ? 'old cross-border worker' : 'over-20-km'} scenario is ${actual} ${base}.`;
  }
  if (locale === 'de') {
    return isNewFrontierWithin20
      ? `Tarif ${table} bezeichnet die ordentliche Tessiner Quellensteuer für Einwohner der Schweiz: ${ordinary} ${base}. In diesem qualifizierten Szenario für neue Grenzgänger innerhalb von 20 km richtet sich die Schweizer Quellensteuer nach dem offiziellen Grenzgängertarif, der die 80 %-Obergrenze des Abkommens bereits enthält${exceedsOrdinary
        ? `: ${actual} ${base}. Sie liegt über dem ordentlichen Betrag, weil neue Grenzgänger ab 2027 keinen kantonalen Kinderabzug mehr haben.`
        : ` und daher unter dem ordentlichen Betrag liegt: ${actual} ${base}.`}`
      : `Tarif ${table} bezeichnet die ordentliche Tessiner Quellensteuer für Einwohner der Schweiz: ${ordinary} ${base}. Die Schweizer Quellensteuer in diesem Szenario (${s.frontierType === 'OLD' ? 'alter Grenzgänger' : 'über 20 km'}) beträgt ${actual} ${base}.`;
  }
  if (locale === 'fr') {
    return isNewFrontierWithin20
      ? `Le barème ${table} désigne l'impôt ordinaire à la source tessinois pour un résident suisse : ${ordinary} ${base}. Dans ce scénario admissible de nouveau frontalier à moins de 20 km, le prélèvement suisse suit le barème officiel des frontaliers, qui intègre déjà le plafond de 80 % de l'accord${exceedsOrdinary
        ? ` : ${actual} ${base}. Il dépasse le montant ordinaire, car dès 2027 les nouveaux frontaliers n'ont plus la déduction cantonale pour enfants.`
        : ` et reste donc inférieur au montant ordinaire : ${actual} ${base}.`}`
      : `Le barème ${table} désigne l'impôt ordinaire à la source tessinois pour un résident suisse : ${ordinary} ${base}. Le prélèvement suisse dans ce scénario (${s.frontierType === 'OLD' ? 'ancien frontalier' : 'au-delà de 20 km'}) est de ${actual} ${base}.`;
  }
  return isNewFrontierWithin20
    ? `La tabella ${table} indica l'imposta ordinaria alla fonte ticinese per un residente in Svizzera: ${ordinary} ${base}. In questo scenario qualificato di nuovo frontaliere entro 20 km, il prelievo svizzero segue la tabella ufficiale dei frontalieri, che include già il tetto dell'80% dell'Accordo${exceedsOrdinary
      ? `: ${actual} ${base}. Supera l'importo ordinario perché dal 2027 i nuovi frontalieri non hanno più la deduzione cantonale per i figli.`
      : ` ed è quindi inferiore all'importo ordinario: ${actual} ${base}.`}`
    : `La tabella ${table} indica l'imposta ordinaria alla fonte ticinese per un residente in Svizzera: ${ordinary} ${base}. Il prelievo svizzero in questo scenario (${s.frontierType === 'OLD' ? 'vecchio frontaliere' : 'oltre 20 km'}) è ${actual} ${base}.`;
}

const IT: Labels = {
  siteName: 'Frontaliere Ticino',
  home: 'Home',
  calcSection: 'Calcola Stipendio',
  grossIncome: 'Reddito lordo annuo',
  socialDeductions: 'Contributi sociali (AVS/AD/LAA/IJM/LPP)',
  withholdingTax: 'Imposta alla fonte Ticino',
  irpefItaly: 'IRPEF Italia (saldo)',
  healthInsurance: 'Assicurazione malattia',
  netAnnual: 'Reddito netto annuo',
  netMonthly: 'Reddito netto mensile',
  chResident: 'Residente CH (Permesso B)',
  itFrontier: 'Frontaliere IT (Permesso G)',
  savings: 'Differenza',
  annual: 'annuo',
  monthly: 'mensile',
  taxTable: 'Tabella fiscale',
  effectiveRate: 'Aliquota effettiva',
  familyAllowance: 'Assegni familiari',
  personalizeBtn: 'Personalizza questa simulazione',
  relatedTitle: 'Scenari correlati',
  faqTitle: 'Domande frequenti',
  breadcrumbCalc: 'Calcola Stipendio',
  oldFrontier: 'vecchio frontaliere',
  newFrontier: 'nuovo frontaliere',
  single: 'single',
  married: 'sposato/a',
  childrenLabel: (n) => n === 1 ? '1 figlio' : `${n} figli`,
  within20: 'entro 20 km',
  over20: 'oltre 20 km',
  howToCalcTitle: 'Come si calcola lo stipendio netto',
  regimeTitle: 'Il regime fiscale applicato',
  familyTitle: 'Impatto della situazione familiare',
  budgetTitle: 'Budget mensile indicativo',
  tipsTitle: 'Consigli pratici e servizi utili',
  howToCalc: (salary, s, r) =>
    `Con un reddito lordo di CHF ${fmtCHF(salary)} annui, il datore di lavoro svizzero trattiene contributi sociali obbligatori per circa CHF ${fmtCHF(r.chResident.socialContributions)}: AVS (5,3%), assicurazione disoccupazione (1,1%), LAINF (0,7%), indennità giornaliera malattia (0,8%) e previdenza professionale LPP (5% a 35 anni). ${withholdingSentence(s, r, 'it')}`,
  regimeExplain: (s, r) => {
    if (s.frontierType === 'OLD') return `In qualità di vecchio frontaliere (art. 9 dell'Accordo Italia-Svizzera), il salario è imponibile soltanto in Svizzera tramite l'imposta alla fonte: su questo salario non c'è IRPEF italiana. Qui l'imposta alla fonte è ${italianPercent(withholdingRates(s, r).actualPct, 'il', 2, '%')} ${grossBase(s, r, 'it')}.`;
    const ch = s.distanceZone === 'WITHIN_20KM'
      ? 'Come nuovo frontaliere (Accordo applicato dal 1° gennaio 2024), la Svizzera preleva l\'80% dell\'imposta alla fonte ordinaria.'
      : 'Oltre la fascia dei 20 km non si è frontalieri ai sensi dell\'Accordo: la Svizzera applica la ritenuta alla fonte ordinaria.';
    return `${ch} L'Italia tassa il reddito con una franchigia di €10.000, se ne ricorrono i requisiti, e riconosce un credito per l'imposta svizzera entro la quota di IRPEF proporzionale al reddito estero. Il saldo IRPEF netto è di circa EUR ${fmtEUR(r.itResident.details.irpefDetails?.finalNetTaxEUR ?? 0)}. ${totalTaxSentence(s, r, 'it')}`;
  },
  familyExplain: (s, r) => {
    // Cifre dal motore: l'imposta alla fonte usa la tariffa ufficiale AFC (il numero
    // di figli e' nel codice tariffa, nessuna riduzione fissa per figlio); l'assegno
    // familiare e' quello ticinese; la detrazione IRPEF per figli spetta solo da 21 a
    // 29 anni, quella per il coniuge a carico dipende dal reddito (fino a 690 EUR).
    const perChild = s.children > 0 ? fmtCHF(r.chResident.familyAllowance / s.children) : '0';
    if (s.maritalStatus === 'MARRIED' && s.children > 0)
      return `Essendo sposato/a con ${s.children} ${s.children === 1 ? 'figlio' : 'figli'}, l'imposta alla fonte si legge nella tabella ufficiale ${frontierTariffLetter(s, r.chResident.details.source?.includes('B') ? 'B' : 'C', r.ticinoWithholdingTaxYear)} per ${s.children} ${s.children === 1 ? 'figlio' : 'figli'}, che tiene già conto del numero di figli. Gli assegni familiari svizzeri ammontano a CHF ${fmtCHF(r.chResident.familyAllowance)}/anno (CHF ${perChild} per figlio): sono soggetti all'imposta alla fonte svizzera e non sono reddito IRPEF. In Italia la detrazione per figli di EUR 950 spetta solo per i figli da 21 a 29 anni, quindi non per i minorenni; per il coniuge a carico la detrazione è fino a EUR 690, in base al reddito.`;
    if (s.children > 0)
      return `Con ${s.children} ${s.children === 1 ? 'figlio' : 'figli'} a carico, l'imposta alla fonte si legge nella tabella ufficiale ${frontierTariffLetter(s, 'H', r.ticinoWithholdingTaxYear)} (genitore solo con figli) per ${s.children} ${s.children === 1 ? 'figlio' : 'figli'}. Gli assegni familiari svizzeri sono di CHF ${fmtCHF(r.chResident.familyAllowance)}/anno (CHF ${perChild} per figlio): sono soggetti all'imposta alla fonte svizzera e non sono reddito IRPEF. In Italia la detrazione per figli di EUR 950 spetta solo per i figli da 21 a 29 anni, quindi non per i minorenni.`;
    if (s.maritalStatus === 'MARRIED')
      return `Come persona sposata senza figli, si applica la tabella ufficiale ${frontierTariffLetter(s, 'B', r.ticinoWithholdingTaxYear)} (coniuge non lavoratore), con un'aliquota più bassa della tabella ${frontierTariffLetter(s, 'A', r.ticinoWithholdingTaxYear)} dei celibi e delle nubili. In Italia, la detrazione per coniuge a carico è fino a EUR 690, in base al reddito.`;
    return `Come persona single senza figli, si applica la tabella ${frontierTariffLetter(s, 'A', r.ticinoWithholdingTaxYear)} dell'imposta alla fonte, la più standard. Non sono previsti assegni familiari né detrazioni per carichi di famiglia.`;
  },
  budgetExplain: (s, r) => {
    const monthCH = r.chResident.netIncomeMonthly;
    const monthIT = r.itResident.netIncomeMonthly;
    const rate = r.exchangeRate;
    return `Su base mensile, un residente in Svizzera con questo reddito netta circa CHF ${fmtCHF(monthCH)}, mentre un frontaliere italiano riceve uno stipendio netto svizzero che convertito corrisponde a circa EUR ${fmtEUR(monthIT * rate)}/mese (al cambio CHF/EUR ${rate.toFixed(4)}; ${formatExchangeRateAttribution(DEFAULT_EXCHANGE_RATE_DATE, 'it', EXCHANGE_RATE_SOURCE)}). ${verdictText(r, {
      frontier: () => `La differenza mensile è di circa CHF ${fmtCHF(compareNet(r).gapCHF / 12)} a favore del frontaliere.`,
      resident: () => `La differenza mensile è di circa CHF ${fmtCHF(compareNet(r).gapCHF / 12)} a favore del residente.`,
      tie: () => 'Il netto mensile è praticamente lo stesso.',
    })}`;
  },
  tipsExplain: (_s, _r) =>
    `Per ottimizzare il cambio CHF-EUR sullo stipendio, servizi come <a href="/go/wise/" rel="sponsored">Wise</a> o <a href="/go/fineco/" rel="sponsored">Fineco</a> offrono tassi di cambio più vantaggiosi rispetto alle banche tradizionali, con commissioni trasparenti. Se ricevi lo stipendio in CHF, convertire tramite questi servizi può farti risparmiare centinaia di euro all'anno rispetto al cambio bancario standard.`,
  metaTitle: (s) => scenarioTitle(s, {
    amount: (chf) => `Stipendio netto ${chf} CHF: `,
    newWorker: 'nuovo frontaliere',
    oldWorker: 'vecchio frontaliere',
    over20: 'oltre 20 km',
    over20Alone: 'oltre 20 km dal confine',
    married: ' sposato',
    marriedOver20: ', sposato',
    children: (n) => (n === 1 ? '1 figlio' : `${n} figli`),
  }),
  metaDesc: (s, r) => {
    const { actualPct, actualTariff, includesAllowance } = withholdingRates(s, r);
    const worker = isOutsideAgreement(s) ? 'frontaliere' : `${s.frontierType === 'OLD' ? 'vecchio' : 'nuovo'} frontaliere`;
    const who = `${worker} ${s.maritalStatus === 'MARRIED' ? 'sposato' : 'celibe'}${isOutsideAgreement(s) ? ' (>20 km)' : ''}${s.children > 0 ? ` con ${IT.childrenLabel(s.children)}` : ''}`;
    return fitMeta(
      s.children > 0
        ? `${fmtCHF(s.salary)} CHF lordi, ${who}: netto circa EUR ${fmtEUR(r.itResident.netIncomeMonthly * r.exchangeRate)} al mese.`
        : `Con ${fmtCHF(s.salary)} CHF lordi un ${who} netta circa EUR ${fmtEUR(r.itResident.netIncomeMonthly * r.exchangeRate)} al mese.`,
      `Imposta alla fonte ${fmtTableRate(actualPct, 'it')}%${includesAllowance ? ' con assegni' : ''} (tabella ${actualTariff}).`,
      `Simulazione ${r.ticinoWithholdingTaxYear}.`,
    );
  },
  h1: (s) => {
    const parts = [`Stipendio Netto ${fmtCHF(s.salary)} CHF`];
    if (s.maritalStatus === 'MARRIED') parts.push('Sposato');
    if (s.children > 0) parts.push(s.children === 1 ? '1 Figlio' : `${s.children} Figli`);
    if (s.frontierType === 'OLD') parts.push('Vecchio Frontaliere');
    if (s.distanceZone === 'OVER_20KM') parts.push('Oltre 20 km');
    return parts.join(' — ');
  },
  subtitle: (s, r) =>
    `Simulazione completa dello stipendio netto per un frontaliere con reddito lordo CHF ${fmtCHF(s.salary)} — confronto tra residente in Svizzera e frontaliere italiano.`,
  faqItems: (s, r) => [
    {
      q: `Quanto è lo stipendio netto con ${fmtCHF(s.salary)} CHF lordi per un frontaliere?`,
      a: `Un frontaliere ${isOutsideAgreement(s) ? 'che abita oltre 20 km,' : s.frontierType === 'OLD' ? 'vecchio' : 'nuovo'} con ${fmtCHF(s.salary)} CHF lordi${isOutsideAgreement(s) ? ',' : ''} netta circa CHF ${fmtCHF(r.itResident.netIncomeAnnual)} annui (CHF ${fmtCHF(r.itResident.netIncomeMonthly)}/mese). Come residente in Svizzera, il netto sarebbe CHF ${fmtCHF(r.chResident.netIncomeAnnual)} annui.`,
    },
    {
      q: `Quale tabella fiscale si applica con ${fmtCHF(s.salary)} CHF ${s.maritalStatus === 'MARRIED' ? 'da sposato' : 'da single'}?`,
      a: taxTableFaqAnswer(s, r, 'it'),
    },
    {
      q: `Conviene vivere in Svizzera o fare il frontaliere con ${fmtCHF(s.salary)} CHF?`,
      a: verdictText(r, {
        frontier: (gap, gapEUR) => `Sul netto, il frontaliere ha un vantaggio di circa CHF ${gap} annui (EUR ${gapEUR}) rispetto al residente svizzero. Il calcolo non include affitto e costo della vita.`,
        resident: (gap, gapEUR) => `Sul netto, il residente svizzero ha un vantaggio di circa CHF ${gap} annui (EUR ${gapEUR}) rispetto al frontaliere. Il calcolo non include affitto e costo della vita.`,
        tie: () => 'Con questo profilo il netto è praticamente lo stesso. Il calcolo non include affitto e costo della vita.',
      }),
    },
  ],
};

// ── Simplified EN/DE/FR (share same structure, translated labels) ─

const EN: Labels = {
  ...IT,
  siteName: 'Frontaliere Ticino',
  home: 'Home',
  calcSection: 'Calculate Salary',
  grossIncome: 'Annual gross income',
  socialDeductions: 'Social contributions (AVS/AD/LAA/IJM/LPP)',
  withholdingTax: 'Ticino tax at source',
  irpefItaly: 'Italian IRPEF (balance)',
  healthInsurance: 'Health insurance',
  netAnnual: 'Annual net income',
  netMonthly: 'Monthly net income',
  chResident: 'CH Resident (Permit B)',
  itFrontier: 'IT Cross-border (Permit G)',
  savings: 'Difference',
  annual: 'annual',
  monthly: 'monthly',
  taxTable: 'Tax table',
  effectiveRate: 'Effective rate',
  familyAllowance: 'Family allowances',
  personalizeBtn: 'Customize this simulation',
  relatedTitle: 'Related scenarios',
  faqTitle: 'Frequently asked questions',
  breadcrumbCalc: 'Calculate Salary',
  oldFrontier: 'old cross-border worker',
  newFrontier: 'new cross-border worker',
  single: 'single',
  married: 'married',
  childrenLabel: (n) => n === 1 ? '1 child' : `${n} children`,
  within20: 'within 20 km',
  over20: 'over 20 km',
  howToCalcTitle: 'How net salary is calculated',
  regimeTitle: 'Tax regime applied',
  familyTitle: 'Family situation impact',
  budgetTitle: 'Indicative monthly budget',
  tipsTitle: 'Practical tips and useful services',
  howToCalc: (salary, s, r) =>
    `With a gross annual income of CHF ${fmtCHF(salary)}, the Swiss employer withholds mandatory social contributions of approximately CHF ${fmtCHF(r.chResident.socialContributions)}: AVS (5.3%), unemployment insurance (1.1%), accident insurance (0.7%), daily sickness allowance (0.8%), and occupational pension LPP. ${withholdingSentence(s, r, 'en')}`,
  regimeExplain: (s, r) => {
    if (s.frontierType === 'OLD') return `As an old cross-border worker (Article 9 of the Italy-Switzerland agreement), your salary is taxable only in Switzerland through tax at source: no Italian IRPEF is due on it. Here tax at source amounts to ${fmtPercentForLocale(withholdingRates(s, r).actualPct, 'en')}% ${grossBase(s, r, 'en')}.`;
    const ch = s.distanceZone === 'WITHIN_20KM'
      ? 'As a new cross-border worker (agreement applied since 1 January 2024), Switzerland levies 80% of the ordinary tax at source.'
      : 'Beyond the 20 km zone you are not a cross-border worker under the agreement: Switzerland applies the ordinary tax at source.';
    return `${ch} Italy taxes the income with a €10,000 allowance, where the requirements are met, and grants a credit for Swiss tax up to the IRPEF share proportional to foreign income. The net IRPEF balance is about EUR ${fmtEUR(r.itResident.details.irpefDetails?.finalNetTaxEUR ?? 0)}. ${totalTaxSentence(s, r, 'en')}`;
  },
  familyExplain: (s, r) =>
    s.maritalStatus === 'MARRIED'
      ? `As a married person${s.children > 0 ? ` with ${s.children} ${s.children === 1 ? 'child' : 'children'}` : ''}, table ${frontierTariffLetter(s, r.chResident.details.source?.includes('B') ? 'B' : 'C', r.ticinoWithholdingTaxYear)} applies with reduced rates, and the number of children is already part of the table code. Swiss family allowances amount to CHF ${fmtCHF(r.chResident.familyAllowance)}/year: they are subject to Swiss tax at source and are not Italian IRPEF income.`
      : `As a single person${s.children > 0 ? ` with ${s.children} ${s.children === 1 ? 'child' : 'children'}` : ''}, table ${frontierTariffLetter(s, s.children > 0 ? 'H' : 'A', r.ticinoWithholdingTaxYear)} applies. ${s.children > 0 ? `Swiss family allowances: CHF ${fmtCHF(r.chResident.familyAllowance)}/year, subject to Swiss tax at source and not Italian IRPEF income.` : 'No family allowances apply.'}`,
  budgetExplain: (s, r) =>
    `Monthly, a Swiss resident nets approximately CHF ${fmtCHF(r.chResident.netIncomeMonthly)}, while an Italian cross-border worker receives about EUR ${fmtEUR(r.itResident.netIncomeMonthly * r.exchangeRate)}/month (at CHF/EUR ${r.exchangeRate.toFixed(4)}; ${formatExchangeRateAttribution(DEFAULT_EXCHANGE_RATE_DATE, 'en', EXCHANGE_RATE_SOURCE)}). ${verdictText(r, {
      frontier: () => `The monthly gap is about CHF ${fmtCHF(compareNet(r).gapCHF / 12)} in favour of the cross-border worker.`,
      resident: () => `The monthly gap is about CHF ${fmtCHF(compareNet(r).gapCHF / 12)} in favour of the Swiss resident.`,
      tie: () => 'Monthly net pay is practically the same.',
    })}`,
  tipsExplain: (_s, _r) =>
    `To optimize your CHF-EUR conversion, services like <a href="/go/wise/" rel="sponsored">Wise</a> or <a href="/go/fineco/" rel="sponsored">Fineco</a> offer better exchange rates than traditional banks.`,
  metaTitle: (s) => scenarioTitle(s, {
    amount: (chf) => `Net salary CHF ${chf}: `,
    newWorker: 'new cross-border worker',
    oldWorker: 'old cross-border worker',
    over20: 'over 20 km',
    over20Alone: 'over 20 km from the border',
    married: ', married',
    marriedOver20: ', married',
    children: (n) => (n === 1 ? '1 child' : `${n} kids`),
  }),
  metaDesc: (s, r) => {
    const { actualPct, actualTariff, includesAllowance } = withholdingRates(s, r);
    const worker = isOutsideAgreement(s) ? 'cross-border worker (>20 km)' : `${s.frontierType === 'OLD' ? 'old' : 'new'} cross-border worker`;
    const who = `${s.maritalStatus === 'MARRIED' ? 'married' : 'single'} ${worker}${s.children > 0 ? ` with ${EN.childrenLabel(s.children)}` : ''}`;
    return fitMeta(
      s.children > 0
        ? `CHF ${fmtCHF(s.salary)} gross, ${who}: net about EUR ${fmtEUR(r.itResident.netIncomeMonthly * r.exchangeRate)} a month.`
        : `On CHF ${fmtCHF(s.salary)} gross, a ${who} nets about EUR ${fmtEUR(r.itResident.netIncomeMonthly * r.exchangeRate)} a month.`,
      `Tax at source ${fmtTableRate(actualPct, 'en')}%${includesAllowance ? ' with allowances' : ''} (table ${actualTariff}).`,
      `${r.ticinoWithholdingTaxYear} simulation.`,
    );
  },
  h1: (s) => {
    const parts = [`Net Salary CHF ${fmtCHF(s.salary)}`];
    if (s.maritalStatus === 'MARRIED') parts.push('Married');
    if (s.children > 0) parts.push(s.children === 1 ? '1 Child' : `${s.children} Children`);
    if (s.frontierType === 'OLD') parts.push('Old Cross-Border Worker');
    if (s.distanceZone === 'OVER_20KM') parts.push('Over 20 km');
    return parts.join(' — ');
  },
  subtitle: (s, _r) => `Full net salary simulation for a cross-border worker earning CHF ${fmtCHF(s.salary)} gross — Swiss resident vs Italian cross-border comparison.`,
  faqItems: (s, r) => [
    {
      q: `What is the net salary with CHF ${fmtCHF(s.salary)} gross as a cross-border worker?`,
      a: `${isOutsideAgreement(s) ? 'A cross-border worker living over 20 km away and' : s.frontierType === 'OLD' ? 'An old cross-border worker' : 'A new cross-border worker'} earning CHF ${fmtCHF(s.salary)} gross nets approximately CHF ${fmtCHF(r.itResident.netIncomeAnnual)} annually (CHF ${fmtCHF(r.itResident.netIncomeMonthly)}/month).`,
    },
    {
      q: `Which tax table applies to CHF ${fmtCHF(s.salary)} ${s.maritalStatus === 'MARRIED' ? 'married' : 'single'}?`,
      a: taxTableFaqAnswer(s, r, 'en'),
    },
    {
      q: `Is it better to live in Switzerland or commute with CHF ${fmtCHF(s.salary)}?`,
      a: verdictText(r, {
        frontier: (gap, gapEUR) => `On net pay, the cross-border worker is ahead by about CHF ${gap} a year (EUR ${gapEUR}) compared to a Swiss resident. Rent and cost of living are not included.`,
        resident: (gap, gapEUR) => `On net pay, the Swiss resident is ahead by about CHF ${gap} a year (EUR ${gapEUR}) compared to a cross-border worker. Rent and cost of living are not included.`,
        tie: () => 'With this profile the net pay is practically the same. Rent and cost of living are not included.',
      }),
    },
  ],
};

const DE: Labels = {
  ...EN,
  taxTable: 'Steuertabelle',
  effectiveRate: 'Effektiver Satz',
  familyAllowance: 'Familienzulagen',
  howToCalc: (salary, s, r) =>
    `Bei einem Bruttojahreseinkommen von CHF ${fmtCHF(salary)} behält der Schweizer Arbeitgeber obligatorische Sozialabzüge von rund CHF ${fmtCHF(r.chResident.socialContributions)} ein: AHV/IV/EO (5,3%), Arbeitslosenversicherung (1,1%), Unfallversicherung (0,7%), Krankentaggeld (0,8%) und berufliche Vorsorge BVG (5% mit 35 Jahren). ${withholdingSentence(s, r, 'de')}`,
  regimeExplain: (s, r) => {
    if (s.frontierType === 'OLD') return `Als alter Grenzgänger (Art. 9 des Abkommens Italien-Schweiz) ist Ihr Lohn nur in der Schweiz über die Quellensteuer steuerbar: Auf diesen Lohn fällt keine italienische IRPEF an. Die Quellensteuer beträgt hier ${fmtPercentForLocale(withholdingRates(s, r).actualPct, 'de')}% ${grossBase(s, r, 'de')}.`;
    const ch = s.distanceZone === 'WITHIN_20KM'
      ? 'Als neuer Grenzgänger (Abkommen seit dem 1. Januar 2024 angewendet) erhebt die Schweiz 80% der ordentlichen Quellensteuer.'
      : 'Ausserhalb der 20-km-Zone sind Sie kein Grenzgänger im Sinne des Abkommens: Die Schweiz wendet die ordentliche Quellensteuer an.';
    return `${ch} Italien besteuert das Einkommen mit einem Freibetrag von €10.000, sofern die Voraussetzungen erfüllt sind, und gewährt eine Anrechnung der Schweizer Steuer bis zum IRPEF-Anteil, der dem ausländischen Einkommen entspricht. Der IRPEF-Nettosaldo beträgt rund EUR ${fmtEUR(r.itResident.details.irpefDetails?.finalNetTaxEUR ?? 0)}. ${totalTaxSentence(s, r, 'de')}`;
  },
  familyExplain: (s, r) => {
    const kids = s.children > 0 ? ` mit ${s.children} ${s.children === 1 ? 'Kind' : 'Kindern'}` : '';
    const allowance = s.children > 0 ? ` Schweizer Familienzulagen: CHF ${fmtCHF(r.chResident.familyAllowance)}/Jahr; sie unterliegen der Schweizer Quellensteuer und sind kein italienisches IRPEF-Einkommen.` : '';
    return s.maritalStatus === 'MARRIED'
      ? `Für verheiratete Personen${kids} gilt Tarif ${frontierTariffLetter(s, r.chResident.details.source?.includes('B') ? 'B' : 'C', r.ticinoWithholdingTaxYear)} mit reduzierten Sätzen; die Kinderzahl steckt bereits im Tarifcode.${allowance}`
      : `Für ledige Personen${kids} gilt Tarif ${frontierTariffLetter(s, s.children > 0 ? 'H' : 'A', r.ticinoWithholdingTaxYear)}.${allowance}`;
  },
  budgetExplain: (s, r) =>
    `Monatlich erzielt ein Einwohner der Schweiz rund CHF ${fmtCHF(r.chResident.netIncomeMonthly)} netto, ein italienischer Grenzgänger rund EUR ${fmtEUR(r.itResident.netIncomeMonthly * r.exchangeRate)} (Kurs CHF/EUR ${r.exchangeRate.toFixed(4)}; ${formatExchangeRateAttribution(DEFAULT_EXCHANGE_RATE_DATE, 'de', EXCHANGE_RATE_SOURCE)}). ${verdictText(r, {
      frontier: () => `Die monatliche Differenz beträgt rund CHF ${fmtCHF(compareNet(r).gapCHF / 12)} zugunsten des Grenzgängers.`,
      resident: () => `Die monatliche Differenz beträgt rund CHF ${fmtCHF(compareNet(r).gapCHF / 12)} zugunsten des Einwohners.`,
      tie: () => 'Der monatliche Nettolohn ist praktisch gleich.',
    })}`,
  tipsExplain: (_s, _r) =>
    `Für den Wechsel von CHF in EUR bieten Dienste wie <a href="/go/wise/" rel="sponsored">Wise</a> oder <a href="/go/fineco/" rel="sponsored">Fineco</a> bessere Kurse als traditionelle Banken.`,
  home: 'Startseite',
  calcSection: 'Gehalt berechnen',
  grossIncome: 'Jährliches Bruttoeinkommen',
  socialDeductions: 'Sozialabzüge (AHV/ALV/UVG/KTG/BVG)',
  withholdingTax: 'Tessiner Quellensteuer',
  irpefItaly: 'Italienische IRPEF (Saldo)',
  healthInsurance: 'Krankenversicherung',
  netAnnual: 'Jährliches Nettoeinkommen',
  netMonthly: 'Monatliches Nettoeinkommen',
  chResident: 'CH-Wohnsitz (Bewilligung B)',
  itFrontier: 'IT-Grenzgänger (Bewilligung G)',
  savings: 'Differenz',
  annual: 'jährlich',
  monthly: 'monatlich',
  personalizeBtn: 'Diese Simulation anpassen',
  relatedTitle: 'Verwandte Szenarien',
  faqTitle: 'Häufig gestellte Fragen',
  breadcrumbCalc: 'Gehalt berechnen',
  oldFrontier: 'alter Grenzgänger',
  newFrontier: 'neuer Grenzgänger',
  single: 'ledig',
  married: 'verheiratet',
  childrenLabel: (n) => n === 1 ? '1 Kind' : `${n} Kinder`,
  within20: 'innerhalb 20 km',
  over20: 'über 20 km',
  howToCalcTitle: 'Wie das Nettogehalt berechnet wird',
  regimeTitle: 'Angewandtes Steuerregime',
  familyTitle: 'Auswirkung der Familiensituation',
  budgetTitle: 'Indikatives Monatsbudget',
  tipsTitle: 'Praktische Tipps',
  metaTitle: (s) => scenarioTitle(s, {
    amount: (chf) => `Nettolohn CHF ${chf}: `,
    newWorker: 'neuer Grenzgänger',
    oldWorker: 'alter Grenzgänger',
    over20: 'über 20 km',
    over20Alone: 'über 20 km von der Grenze',
    married: ', verheiratet',
    marriedOver20: ', verheiratet',
    children: (n) => (n === 1 ? '1 Kind' : `${n} Kinder`),
  }),
  metaDesc: (s, r) => {
    const { actualPct, actualTariff, includesAllowance } = withholdingRates(s, r);
    return fitMeta(
      s.children > 0
        ? `${fmtCHF(s.salary)} CHF brutto, ${isOutsideAgreement(s) ? 'Grenzgänger (>20 km)' : `${s.frontierType === 'OLD' ? 'alter' : 'neuer'} Grenzgänger`}, ${s.maritalStatus === 'MARRIED' ? 'verheiratet' : 'ledig'}, ${DE.childrenLabel(s.children)}: rund EUR ${fmtEUR(r.itResident.netIncomeMonthly * r.exchangeRate)} netto pro Monat.`
        : `Von ${fmtCHF(s.salary)} CHF brutto bleiben einem ${s.maritalStatus === 'MARRIED' ? 'verheirateten' : 'ledigen'} ${isOutsideAgreement(s) ? 'Grenzgänger (>20 km)' : `${s.frontierType === 'OLD' ? 'alten' : 'neuen'} Grenzgänger`} rund EUR ${fmtEUR(r.itResident.netIncomeMonthly * r.exchangeRate)} pro Monat.`,
      `Quellensteuer ${fmtTableRate(actualPct, 'de')}%${includesAllowance ? ' mit Zulagen' : ''} (Tarif ${actualTariff}).`,
      `Simulation ${r.ticinoWithholdingTaxYear}.`,
    );
  },
  h1: (s) => {
    const parts = [`Nettogehalt CHF ${fmtCHF(s.salary)}`];
    if (s.maritalStatus === 'MARRIED') parts.push('Verheiratet');
    if (s.children > 0) parts.push(s.children === 1 ? '1 Kind' : `${s.children} Kinder`);
    if (s.frontierType === 'OLD') parts.push('Alter Grenzgänger');
    if (s.distanceZone === 'OVER_20KM') parts.push('Über 20 km');
    return parts.join(' — ');
  },
  subtitle: (s, _r) => `Vollständige Nettogehalt-Simulation für einen Grenzgänger mit CHF ${fmtCHF(s.salary)} brutto — Vergleich CH-Wohnsitz vs. IT-Grenzgänger.`,
  faqItems: (s, r) => [
    {
      q: `Wie viel netto bei CHF ${fmtCHF(s.salary)} brutto als Grenzgänger?`,
      a: `Ein ${isOutsideAgreement(s) ? 'Grenzgänger über 20 km' : `${s.frontierType === 'OLD' ? 'alter' : 'neuer'} Grenzgänger`} mit CHF ${fmtCHF(s.salary)} brutto erzielt netto ca. CHF ${fmtCHF(r.itResident.netIncomeAnnual)} jährlich (CHF ${fmtCHF(r.itResident.netIncomeMonthly)}/Monat).`,
    },
    {
      q: `Welche Steuertabelle gilt für CHF ${fmtCHF(s.salary)} ${s.maritalStatus === 'MARRIED' ? 'verheiratet' : 'ledig'}?`,
      a: taxTableFaqAnswer(s, r, 'de'),
    },
    {
      q: `Lohnt sich bei CHF ${fmtCHF(s.salary)} der Wohnsitz in der Schweiz oder das Grenzgängerdasein?`,
      a: verdictText(r, {
        frontier: (gap, gapEUR) => `Beim Nettolohn liegt der Grenzgänger rund CHF ${gap} pro Jahr (EUR ${gapEUR}) vor dem Schweizer Einwohner. Miete und Lebenshaltungskosten sind nicht berücksichtigt.`,
        resident: (gap, gapEUR) => `Beim Nettolohn liegt der Schweizer Einwohner rund CHF ${gap} pro Jahr (EUR ${gapEUR}) vor dem Grenzgänger. Miete und Lebenshaltungskosten sind nicht berücksichtigt.`,
        tie: () => 'Bei diesem Profil ist der Nettolohn praktisch gleich. Miete und Lebenshaltungskosten sind nicht berücksichtigt.',
      }),
    },
  ],
};

const FR: Labels = {
  ...EN,
  taxTable: 'Barème fiscal',
  effectiveRate: 'Taux effectif',
  familyAllowance: 'Allocations familiales',
  howToCalc: (salary, s, r) =>
    `Avec un revenu brut annuel de CHF ${fmtCHF(salary)}, l'employeur suisse retient des cotisations sociales obligatoires d'environ CHF ${fmtCHF(r.chResident.socialContributions)} : AVS/AI/APG (5,3 %), assurance-chômage (1,1 %), assurance-accidents (0,7 %), indemnité journalière maladie (0,8 %) et prévoyance professionnelle LPP (5 % à 35 ans). ${withholdingSentence(s, r, 'fr')}`,
  regimeExplain: (s, r) => {
    if (s.frontierType === 'OLD') return `En tant qu'ancien frontalier (art. 9 de l'accord Italie-Suisse), votre salaire est imposable uniquement en Suisse par l'impôt à la source : il n'y a pas d'IRPEF italienne sur ce salaire. L'impôt à la source représente ici ${fmtPercentForLocale(withholdingRates(s, r).actualPct, 'fr')} % ${grossBase(s, r, 'fr')}.`;
    const ch = s.distanceZone === 'WITHIN_20KM'
      ? 'En tant que nouveau frontalier (accord appliqué depuis le 1er janvier 2024), la Suisse prélève 80 % de l\'impôt à la source ordinaire.'
      : 'Au-delà de la zone des 20 km, vous n\'êtes pas frontalier au sens de l\'accord : la Suisse applique l\'impôt à la source ordinaire.';
    return `${ch} L'Italie impose le revenu avec un abattement de 10 000 €, si les conditions sont remplies, et accorde un crédit pour l'impôt suisse dans la limite de la part d'IRPEF proportionnelle au revenu étranger. Le solde net d'IRPEF est d'environ EUR ${fmtEUR(r.itResident.details.irpefDetails?.finalNetTaxEUR ?? 0)}. ${totalTaxSentence(s, r, 'fr')}`;
  },
  familyExplain: (s, r) => {
    const kids = s.children > 0 ? ` avec ${s.children} ${s.children === 1 ? 'enfant' : 'enfants'}` : '';
    const allowance = s.children > 0 ? ` Allocations familiales suisses : CHF ${fmtCHF(r.chResident.familyAllowance)}/an ; elles sont soumises à l'impôt à la source suisse et ne sont pas un revenu IRPEF italien.` : '';
    return s.maritalStatus === 'MARRIED'
      ? `Pour une personne mariée${kids}, le barème ${frontierTariffLetter(s, r.chResident.details.source?.includes('B') ? 'B' : 'C', r.ticinoWithholdingTaxYear)} s'applique avec des taux réduits ; le nombre d'enfants est déjà dans le code du barème.${allowance}`
      : `Pour une personne célibataire${kids}, le barème ${frontierTariffLetter(s, s.children > 0 ? 'H' : 'A', r.ticinoWithholdingTaxYear)} s'applique.${allowance}`;
  },
  budgetExplain: (s, r) =>
    `Par mois, un résident suisse perçoit environ CHF ${fmtCHF(r.chResident.netIncomeMonthly)} nets, un frontalier italien environ EUR ${fmtEUR(r.itResident.netIncomeMonthly * r.exchangeRate)} (taux CHF/EUR ${r.exchangeRate.toFixed(4)} ; ${formatExchangeRateAttribution(DEFAULT_EXCHANGE_RATE_DATE, 'fr', EXCHANGE_RATE_SOURCE)}). ${verdictText(r, {
      frontier: () => `L'écart mensuel est d'environ CHF ${fmtCHF(compareNet(r).gapCHF / 12)} en faveur du frontalier.`,
      resident: () => `L'écart mensuel est d'environ CHF ${fmtCHF(compareNet(r).gapCHF / 12)} en faveur du résident.`,
      tie: () => 'Le net mensuel est pratiquement identique.',
    })}`,
  tipsExplain: (_s, _r) =>
    `Pour convertir vos CHF en EUR, des services comme <a href="/go/wise/" rel="sponsored">Wise</a> ou <a href="/go/fineco/" rel="sponsored">Fineco</a> offrent de meilleurs taux que les banques traditionnelles.`,
  home: 'Accueil',
  calcSection: 'Calculer salaire',
  grossIncome: 'Revenu brut annuel',
  socialDeductions: 'Cotisations sociales (AVS/AC/LAA/IJM/LPP)',
  withholdingTax: 'Impôt à la source tessinois',
  irpefItaly: 'IRPEF Italie (solde)',
  healthInsurance: 'Assurance maladie',
  netAnnual: 'Revenu net annuel',
  netMonthly: 'Revenu net mensuel',
  chResident: 'Résident CH (Permis B)',
  itFrontier: 'Frontalier IT (Permis G)',
  savings: 'Différence',
  annual: 'annuel',
  monthly: 'mensuel',
  personalizeBtn: 'Personnaliser cette simulation',
  relatedTitle: 'Scénarios similaires',
  faqTitle: 'Questions fréquentes',
  breadcrumbCalc: 'Calculer salaire',
  oldFrontier: 'ancien frontalier',
  newFrontier: 'nouveau frontalier',
  single: 'célibataire',
  married: 'marié(e)',
  childrenLabel: (n) => n === 1 ? '1 enfant' : `${n} enfants`,
  within20: 'moins de 20 km',
  over20: 'plus de 20 km',
  howToCalcTitle: 'Comment le salaire net est calculé',
  regimeTitle: 'Régime fiscal appliqué',
  familyTitle: 'Impact de la situation familiale',
  budgetTitle: 'Budget mensuel indicatif',
  tipsTitle: 'Conseils pratiques',
  metaTitle: (s) => scenarioTitle(s, {
    amount: (chf) => `Salaire net CHF ${chf} : `,
    newWorker: 'nouveau frontalier',
    oldWorker: 'ancien frontalier',
    over20: 'à plus de 20 km',
    over20Alone: 'à plus de 20 km de la frontière',
    married: ' marié',
    marriedOver20: ', marié',
    children: (n) => (n === 1 ? '1 enfant' : `${n} enfants`),
  }),
  metaDesc: (s, r) => {
    const { actualPct, actualTariff, includesAllowance } = withholdingRates(s, r);
    const worker = isOutsideAgreement(s) ? 'frontalier' : `${s.frontierType === 'OLD' ? 'ancien' : 'nouveau'} frontalier`;
    const who = `${worker} ${s.maritalStatus === 'MARRIED' ? 'marié' : 'célibataire'}${isOutsideAgreement(s) ? ' (>20 km)' : ''}${s.children > 0 ? `, ${FR.childrenLabel(s.children)}` : ''}`;
    return fitMeta(
      s.children > 0
        ? `${fmtCHF(s.salary)} CHF bruts, ${who} : environ EUR ${fmtEUR(r.itResident.netIncomeMonthly * r.exchangeRate)} nets par mois.`
        : `Avec ${fmtCHF(s.salary)} CHF bruts, un ${who} touche environ EUR ${fmtEUR(r.itResident.netIncomeMonthly * r.exchangeRate)} nets par mois.`,
      `Impôt à la source ${fmtTableRate(actualPct, 'fr')} %${includesAllowance ? ' avec allocations' : ''} (barème ${actualTariff}).`,
      `Simulation ${r.ticinoWithholdingTaxYear}.`,
    );
  },
  h1: (s) => {
    const parts = [`Salaire Net CHF ${fmtCHF(s.salary)}`];
    if (s.maritalStatus === 'MARRIED') parts.push('Marié');
    if (s.children > 0) parts.push(s.children === 1 ? '1 Enfant' : `${s.children} Enfants`);
    if (s.frontierType === 'OLD') parts.push('Ancien Frontalier');
    if (s.distanceZone === 'OVER_20KM') parts.push('Plus de 20 km');
    return parts.join(' — ');
  },
  subtitle: (s, _r) => `Simulation complète du salaire net pour un frontalier gagnant CHF ${fmtCHF(s.salary)} brut — comparaison résident CH vs frontalier IT.`,
  faqItems: (s, r) => [
    {
      q: `Quel est le salaire net avec CHF ${fmtCHF(s.salary)} brut en tant que frontalier?`,
      a: `Un ${isOutsideAgreement(s) ? 'frontalier domicilié à plus de 20 km,' : `${s.frontierType === 'OLD' ? 'ancien' : 'nouveau'} frontalier`} avec CHF ${fmtCHF(s.salary)} brut perçoit environ CHF ${fmtCHF(r.itResident.netIncomeAnnual)} net par an (CHF ${fmtCHF(r.itResident.netIncomeMonthly)}/mois).`,
    },
    {
      q: `Quel barème fiscal s'applique pour CHF ${fmtCHF(s.salary)} ${s.maritalStatus === 'MARRIED' ? 'marié' : 'célibataire'}?`,
      a: taxTableFaqAnswer(s, r, 'fr'),
    },
    {
      q: `Vaut-il mieux résider en Suisse ou être frontalier avec CHF ${fmtCHF(s.salary)} ?`,
      a: verdictText(r, {
        frontier: (gap, gapEUR) => `Sur le salaire net, le frontalier a un avantage d'environ CHF ${gap} par an (EUR ${gapEUR}) sur le résident suisse. Le loyer et le coût de la vie ne sont pas inclus.`,
        resident: (gap, gapEUR) => `Sur le salaire net, le résident suisse a un avantage d'environ CHF ${gap} par an (EUR ${gapEUR}) sur le frontalier. Le loyer et le coût de la vie ne sont pas inclus.`,
        tie: () => 'Avec ce profil, le salaire net est pratiquement identique. Le loyer et le coût de la vie ne sont pas inclus.',
      }),
    },
  ],
};

const LABELS: Record<Locale, Labels> = { it: IT, en: EN, de: DE, fr: FR };

export const scenarioMetaTitle = (scenario: SalaryHubScenario, locale: Locale): string => LABELS[locale].metaTitle(scenario);

// ── HTML generation ─────────────────────────────────────────────

function resultsTableHtml(result: SimulationResult, l: Labels): string {
  const ch = result.chResident;
  const it = result.itResident;
  const row = (label: string, chVal: number, itVal: number, isCHF = true) => {
    const fmt = isCHF ? fmtCHF : fmtEUR;
    const cur = isCHF ? 'CHF' : 'EUR';
    return `<tr><td>${label}</td><td class="num">${cur} ${fmt(chVal)}</td><td class="num">${cur} ${fmt(itVal)}</td></tr>`;
  };
  return `
    <div class="results-table-wrap">
      <table class="results-table">
        <thead><tr><th></th><th>${l.chResident}</th><th>${l.itFrontier}</th></tr></thead>
        <tbody>
          ${row(l.grossIncome, ch.grossIncome, it.grossIncome)}
          ${row(l.familyAllowance, ch.familyAllowance, it.familyAllowance)}
          ${row(l.socialDeductions, -ch.socialContributions, -it.socialContributions)}
          ${row(`${l.withholdingTax} ${result.ticinoWithholdingTaxYear}`, -ch.taxes, -getSwissWithholdingAmountCHF(result))}
          ${it.details.irpefDetails ? row(l.irpefItaly, 0, -(it.details.irpefDetails.finalNetTaxEUR / result.exchangeRate)) : ''}
          ${row(l.healthInsurance, -ch.healthInsurance, 0)}
          <tr class="net-row"><td><strong>${l.netAnnual}</strong></td><td class="num highlight"><strong>CHF ${fmtCHF(ch.netIncomeAnnual)}</strong></td><td class="num highlight"><strong>CHF ${fmtCHF(it.netIncomeAnnual)}</strong></td></tr>
          <tr class="net-row"><td><strong>${l.netMonthly}</strong></td><td class="num highlight"><strong>CHF ${fmtCHF(ch.netIncomeMonthly)}</strong></td><td class="num highlight"><strong>CHF ${fmtCHF(it.netIncomeMonthly)}</strong></td></tr>
        </tbody>
      </table>
      <div class="savings-badge ${{ frontier: 'positive', resident: 'negative', tie: 'neutral' }[compareNet(result).winner]}">
        ${l.savings}: <strong>CHF ${fmtCHF(compareNet(result).gapCHF)}</strong> ${l.annual}
        (EUR ${fmtEUR(compareNet(result).gapEUR)})
        ${compareNet(result).winner === 'tie' ? '' : `&#x2191; ${compareNet(result).winner === 'frontier' ? l.itFrontier : l.chResident}`}
      </div>
    </div>`;
}

// Per-locale strings the new mobile-first SEO-landing shell needs that aren't
// already in `Labels`. Kept tight on purpose — only the bits that the shell
// renders (eyebrow, 4 tile labels, advice template, secondary CTA copy).
//
// Note: These are intentionally NOT moved into `shared/salaryLandingShell`
// `LOCALE_PACKS`. SHELL_PACK is salaryHub-scoped:
//   - `eyebrow` and `advice` are functions of `SalaryHubScenario` /
//     `SimulationResult` — they can't be flat strings.
//   - The 4 tile labels describe the Permesso B vs G comparison that's
//     unique to per-scenario salary-hub pages. Other landings (net-comparison,
//     orphan hubs) use entirely different tile sets.
//   - `ctaSecondary` differs in semantics from `LOCALE_PACKS.ctaSecondary`
//     ("Compare similar scenarios" vs "Open what-if simulator") — same field
//     name, different intent.
//
// Promoting these to LOCALE_PACKS would couple two unrelated scopes and
// force every other consumer to ignore fields they don't need. Local pack
// is the right scope.
interface ShellPack {
  readonly eyebrow: (scenario: SalaryHubScenario) => string;
  readonly tileNetCh: string;
  readonly tileNetIt: string;
  readonly tileSavings: string;
  readonly tileExchange: string;
  readonly advice: Record<NetComparison['winner'], (gapCHF: string) => string>;
  readonly tileWinner: Record<NetComparison['winner'], string>;
  readonly perYear: string;
  readonly ctaSecondary: string;
}

const SHELL_PACK: Record<Locale, ShellPack> = {
  it: {
    eyebrow: (s) => `Simulazione netto · ${isOutsideAgreement(s) ? 'Fuori dall’Accordo' : `${s.frontierType === 'NEW' ? 'Nuovo' : 'Vecchio'} frontaliere`} · ${s.distanceZone === 'WITHIN_20KM' ? 'Entro 20 km' : 'Oltre 20 km'}`,
    tileNetCh: 'Netto Permesso B',
    tileNetIt: 'Netto Permesso G',
    tileSavings: 'Netto più alto',
    tileExchange: 'Cambio CHF/EUR',
    perYear: '/anno',
    tileWinner: { frontier: 'Permesso G', resident: 'Permesso B', tie: 'Pari' },
    advice: {
      frontier: (gap) => `Il permesso G (frontaliere) rende ~CHF ${gap} netti in più all'anno rispetto al permesso B. Il confronto riguarda solo il netto: affitto e costo della vita sono esclusi.`,
      resident: (gap) => `Il permesso B (residente CH) rende ~CHF ${gap} netti in più all'anno rispetto al permesso G. Prima di cambiare residenza, confronta questa cifra con affitto e costo della vita in Ticino.`,
      tie: () => 'Permesso B e permesso G danno praticamente lo stesso netto: a decidere sono affitto e costo della vita.',
    },
    ctaSecondary: 'Confronta scenari simili',
  },
  en: {
    eyebrow: (s) => `Net simulation · ${isOutsideAgreement(s) ? 'Outside the Agreement' : `${s.frontierType === 'NEW' ? 'New' : 'Existing'} cross-border worker`} · ${s.distanceZone === 'WITHIN_20KM' ? 'Within 20 km' : 'Over 20 km'}`,
    tileNetCh: 'Net Permit B',
    tileNetIt: 'Net Permit G',
    tileSavings: 'Higher net',
    tileExchange: 'CHF/EUR rate',
    perYear: '/year',
    tileWinner: { frontier: 'Permit G', resident: 'Permit B', tie: 'Even' },
    advice: {
      frontier: (gap) => `Permit G (cross-border) takes home ~CHF ${gap} more per year than Permit B. This compares net pay only: rent and cost of living are excluded.`,
      resident: (gap) => `Permit B (Swiss resident) takes home ~CHF ${gap} more per year than Permit G. Before moving, weigh this figure against rent and cost of living in Ticino.`,
      tie: () => 'Permit B and Permit G give practically the same net pay: rent and cost of living decide.',
    },
    ctaSecondary: 'Compare similar scenarios',
  },
  de: {
    eyebrow: (s) => `Netto-Simulation · ${isOutsideAgreement(s) ? 'Ausserhalb des Abkommens' : `${s.frontierType === 'NEW' ? 'Neuer' : 'Alter'} Grenzgänger`} · ${s.distanceZone === 'WITHIN_20KM' ? 'Bis 20 km' : 'Über 20 km'}`,
    tileNetCh: 'Netto B-Bewilligung',
    tileNetIt: 'Netto G-Bewilligung',
    tileSavings: 'Höheres Netto',
    tileExchange: 'CHF/EUR-Kurs',
    perYear: '/Jahr',
    tileWinner: { frontier: 'Bewilligung G', resident: 'Bewilligung B', tie: 'Gleich' },
    advice: {
      frontier: (gap) => `Die G-Bewilligung (Grenzgänger) bringt ~CHF ${gap} netto/Jahr mehr als die B-Bewilligung. Verglichen wird nur der Nettolohn: Miete und Lebenshaltungskosten sind nicht enthalten.`,
      resident: (gap) => `Die B-Bewilligung (CH-Wohnsitz) bringt ~CHF ${gap} netto/Jahr mehr als die G-Bewilligung. Vergleichen Sie diesen Betrag vor einem Umzug mit Miete und Lebenshaltungskosten im Tessin.`,
      tie: () => 'B- und G-Bewilligung ergeben praktisch denselben Nettolohn: Entscheidend sind Miete und Lebenshaltungskosten.',
    },
    ctaSecondary: 'Ähnliche Szenarien vergleichen',
  },
  fr: {
    eyebrow: (s) => `Simulation net · ${isOutsideAgreement(s) ? 'Hors accord' : `${s.frontierType === 'NEW' ? 'Nouveau' : 'Ancien'} frontalier`} · ${s.distanceZone === 'WITHIN_20KM' ? 'Moins 20 km' : 'Plus 20 km'}`,
    tileNetCh: 'Net Permis B',
    tileNetIt: 'Net Permis G',
    tileSavings: 'Net le plus élevé',
    tileExchange: 'Taux CHF/EUR',
    perYear: '/an',
    tileWinner: { frontier: 'Permis G', resident: 'Permis B', tie: 'Égalité' },
    advice: {
      frontier: (gap) => `Le permis G (frontalier) rapporte ~CHF ${gap} nets/an de plus que le permis B. La comparaison porte sur le net seul : le loyer et le coût de la vie sont exclus.`,
      resident: (gap) => `Le permis B (résident CH) rapporte ~CHF ${gap} nets/an de plus que le permis G. Avant de déménager, comparez ce montant au loyer et au coût de la vie au Tessin.`,
      tie: () => 'Le permis B et le permis G donnent pratiquement le même net : le loyer et le coût de la vie décident.',
    },
    ctaSecondary: 'Comparer des scénarios similaires',
  },
};

/**
 * Map `SalaryLocale` (used by shared/salaryLandingShell) to our local
 * `Locale` alias — they share members, just narrowed differently.
 */
function asShellLocale(l: Locale): SalaryLocale {
  return l;
}

function buildHubSalaryLandingData(
  scenario: SalaryHubScenario,
  result: SimulationResult,
  locale: Locale,
  l: Labels,
): SalaryLandingData {
  const pack = SHELL_PACK[locale];
  const ch = result.chResident.netIncomeAnnual;
  const it = result.itResident.netIncomeAnnual;
  const comparison = compareNet(result);
  return {
    eyebrow: pack.eyebrow(scenario),
    tagline: l.subtitle(scenario, result),
    metaHtml: renderFiscalParamsDate(locale),
    tiles: [
      { label: pack.tileNetCh, value: `CHF ${fmtCHF(ch)}`, tone: 'accent' },
      { label: pack.tileNetIt, value: `CHF ${fmtCHF(it)}`, tone: 'success' },
      {
        label: pack.tileSavings,
        value: comparison.winner === 'tie'
          ? pack.tileWinner.tie
          : `${pack.tileWinner[comparison.winner]} +CHF ${fmtCHF(comparison.gapCHF)}${pack.perYear}`,
        tone: ({ frontier: 'success', resident: 'warning', tie: 'neutral' } as const)[comparison.winner],
      },
      {
        label: `${pack.tileExchange} · ${formatExchangeRateAttribution(DEFAULT_EXCHANGE_RATE_DATE, locale, EXCHANGE_RATE_SOURCE)}`,
        value: result.exchangeRate.toLocaleString(locale === 'it' ? 'it-IT' : locale === 'en' ? 'en-GB' : locale === 'de' ? 'de-DE' : 'fr-FR', { minimumFractionDigits: 4, maximumFractionDigits: 4 }),
        tone: 'neutral',
      },
    ],
    advice: pack.advice[comparison.winner](fmtCHF(comparison.gapCHF)),
    ctaPrimary: {
      label: l.personalizeBtn,
      href: `${LOCALE_CALC_PREFIX[locale]}/?reddito=${scenario.salary}&tipo=${scenario.frontierType}&stato=${scenario.maritalStatus}&figli=${scenario.children}&zona=${scenario.distanceZone}`,
    },
    ctaSecondary: { label: pack.ctaSecondary, href: `${LOCALE_CALC_PREFIX[locale]}/` },
    faqs: l.faqItems(scenario, result),
  };
}

// Cross-link to the static CHF/EUR exchange vertical (epic #4452): each
// scenario page points at the curated amount page nearest to its gross
// salary, closing the salary-hub -> exchange loop required by issue #4454.
const EXCHANGE_SCENARIO_LINK_LABEL: Record<Locale, (chf: string) => string> = {
  it: (chf) => `Quanto valgono ${chf} CHF in euro? Tasso di oggi e storico`,
  en: (chf) => `What are ${chf} CHF worth in euro? Today's rate and history`,
  de: (chf) => `Wie viel sind ${chf} CHF in Euro? Aktueller Kurs und Verlauf`,
  fr: (chf) => `Combien valent ${chf} CHF en euros ? Taux du jour et historique`,
};

const OFFICIAL_BORDER_MUNICIPALITIES_URL = 'https://www.estv.admin.ch/dam/it/sd-web/nNcONtU7G1ke/int-laender-it-dba-aa-20231222-it.pdf';

const SALARY_STEP_COPY = {
  it: {
    heading: 'Quanto cambia il netto con un altro lordo?',
    intro: 'Il confronto mantiene lo stesso regime fiscale, distanza dal confine e profilo familiare.',
    eligibility: `Il regime fiscale qui simulato presuppone la residenza in un comune dell’<a href="${OFFICIAL_BORDER_MUNICIPALITIES_URL}">elenco ufficiale</a>, il lavoro in Ticino, nei Grigioni o in Vallese e il rientro al domicilio principale in linea di principio ogni giorno.`,
    component: 'Voce del calcolo',
    change: 'Variazione annua',
    most: 'La voce di trattenuta che aumenta di più è',
  },
  en: {
    heading: 'How does net pay change at the next salary level?',
    intro: 'The comparison keeps the same tax regime, distance from the border and family profile.',
    eligibility: `The tax regime shown assumes you live in a municipality on the <a href="${OFFICIAL_BORDER_MUNICIPALITIES_URL}">official list</a>, work in Ticino, Graubünden or Valais, and generally return to your main home each day.`,
    component: 'Pay component',
    change: 'Annual change',
    most: 'The deduction that increases most is',
  },
  de: {
    heading: 'Wie ändert sich der Nettolohn bei einem anderen Bruttolohn?',
    intro: 'Steuerregime, Entfernung zur Grenze und Familiensituation bleiben im Vergleich gleich.',
    eligibility: `Das hier berechnete Steuerregime setzt den Wohnsitz in einer Gemeinde auf der <a href="${OFFICIAL_BORDER_MUNICIPALITIES_URL}">offiziellen Liste</a>, eine Tätigkeit im Tessin, in Graubünden oder im Wallis und die grundsätzlich tägliche Rückkehr an den Hauptwohnsitz voraus.`,
    component: 'Lohnbestandteil',
    change: 'Jährliche Veränderung',
    most: 'Am stärksten steigt folgender Abzug',
  },
  fr: {
    heading: 'Comment change le salaire net avec un autre salaire brut ?',
    intro: 'La comparaison garde le même régime fiscal, la même distance à la frontière et la même situation familiale.',
    eligibility: `Le régime fiscal simulé suppose de résider dans une commune figurant sur la <a href="${OFFICIAL_BORDER_MUNICIPALITIES_URL}">liste officielle</a>, de travailler au Tessin, dans les Grisons ou en Valais et de regagner en principe chaque jour son domicile principal.`,
    component: 'Élément du calcul',
    change: 'Variation annuelle',
    most: 'La retenue qui augmente le plus est',
  },
} as const;

function salaryStepHtml(
  scenario: SalaryHubScenario,
  result: SimulationResult,
  related: SalaryHubScenario[],
  locale: Locale,
  l: Labels,
  results?: ReadonlyMap<SalaryHubScenario, SimulationResult>,
): string {
  // getRelatedScenarios starts with adjacent salary tiers and holds the full
  // profile fixed. The other related scenarios all have the current salary.
  const neighbor = related.find((candidate) => candidate.salary > scenario.salary)
    ?? related.find((candidate) => candidate.salary < scenario.salary);
  if (!neighbor) return '';

  const neighborResult = results?.get(neighbor) ?? calculateSimulation(scenarioToInputs(neighbor, result.ticinoWithholdingTaxYear));
  const [lower, higher] = scenario.salary < neighbor.salary ? [result, neighborResult] : [neighborResult, result];
  const lowerIT = lower.itResident;
  const higherIT = higher.itResident;
  const copy = SALARY_STEP_COPY[locale];
  const chf = (amount: number) => `CHF ${fmtCHF(amount)}`;
  const heading = (amount: number) => amount === neighbor.salary
    ? `<a href="${buildFullPath(neighbor, locale)}">${chf(amount)}</a>`
    : chf(amount);

  // Convert IRPEF after foreign tax credit to CHF, as in the main breakdown.
  const annualIrpef = (r: SimulationResult) => (r.itResident.details.irpefDetails?.finalNetTaxEUR ?? 0) / r.exchangeRate;
  const deductions = [
    { label: l.socialDeductions, from: lowerIT.socialContributions, to: higherIT.socialContributions },
    { label: l.withholdingTax, from: getSwissWithholdingAmountCHF(lower), to: getSwissWithholdingAmountCHF(higher) },
    { label: l.irpefItaly, from: annualIrpef(lower), to: annualIrpef(higher) },
  ];
  const largestIncrease = deductions.find((deduction) => {
    const delta = Math.round(deduction.to - deduction.from);
    return delta > 0 && deductions.every((other) => other === deduction || delta > Math.round(other.to - other.from));
  });
  const rows = [
    ...deductions.filter(({ from, to }) => from !== 0 || to !== 0),
    { label: l.netAnnual, from: lowerIT.netIncomeAnnual, to: higherIT.netIncomeAnnual },
  ];
  return `
    <h2>${copy.heading}</h2>
    <p>${copy.intro}</p>
    ${scenario.distanceZone === 'WITHIN_20KM' ? `<p>${copy.eligibility}</p>` : ''}
    <div class="results-table-wrap">
      <table class="results-table">
        <thead><tr><th scope="col">${copy.component}</th><th scope="col">${heading(lowerIT.grossIncome)}</th><th scope="col">${heading(higherIT.grossIncome)}</th><th scope="col">${copy.change}</th></tr></thead>
        <tbody>${rows.map(({ label, from, to }) => {
          const difference = Math.round(to - from);
          return `<tr><th scope="row">${label}</th><td class="num">${chf(from)}</td><td class="num">${chf(to)}</td><td class="num">${difference > 0 ? '+' : ''}${chf(difference)}</td></tr>`;
        }).join('')}</tbody>
      </table>
    </div>
    ${largestIncrease ? `<p>${copy.most}: ${largestIncrease.label}.</p>` : ''}`;
}

export function generatePageHtml(
  scenario: SalaryHubScenario,
  result: SimulationResult,
  locale: Locale,
  allScenarios: SalaryHubScenario[],
  distDir: string,
  results?: ReadonlyMap<SalaryHubScenario, SimulationResult>,
): string {
  const l = LABELS[locale];
  const related = getRelatedScenarios(scenario, allScenarios);
  const faqs = l.faqItems(scenario, result);
  const canonicalPath = buildFullPath(scenario, locale);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;

  const hreflangHtml = renderHreflangTags({
    it: buildFullPath(scenario, 'it'),
    en: buildFullPath(scenario, 'en'),
    de: buildFullPath(scenario, 'de'),
    fr: buildFullPath(scenario, 'fr'),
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
      { '@type': 'ListItem', position: 1, name: l.home, item: `${BASE_URL}/` },
      { '@type': 'ListItem', position: 2, name: l.breadcrumbCalc, item: `${BASE_URL}${LOCALE_CALC_PREFIX[locale]}/` },
      { '@type': 'ListItem', position: 3, name: l.h1(scenario) },
    ],
  });

  const relatedHtml = related.map(s => {
    const path = buildFullPath(s, locale);
    return `<a href="${path}" class="related-card"><strong>CHF ${fmtCHF(s.salary)}</strong><br>${scenarioDesc(s, l)}</a>`;
  }).join('\n');

  const title = scenarioMetaTitle(scenario, locale);
  const description = l.metaDesc(scenario, result);

  // 1. The simulation results table (the meat) stays in the data-area slot
  //    of the new SEO-landing shell — instead of below the H1 as before.
  const dataAreaHtmlOverride = `<section class="salary-hub-page">${resultsTableHtml(result, l)}<div class="ad-unit">${adSlotHtml('ARTICLE_INLINE_MOBILE')}</div></section>`;

  // Keep the comparison of different profiles (#7385) and the breakdown of
  // the adjacent salary tier below the primary simulation.
  const leverHtml = renderScenarioLeverComparison({
    scenario,
    allScenarios,
    chResidentNetAnnual: result.chResident.netIncomeAnnual,
    itResidentNetAnnual: result.itResident.netIncomeAnnual,
    locale,
  });

  const isBaseScenario = scenario.frontierType === 'NEW' && scenario.maritalStatus === 'SINGLE'
    && scenario.children === 0 && scenario.distanceZone === 'WITHIN_20KM';
  const wageComparison = isBaseScenario ? renderSalaryHubWageComparison(scenario.salary, locale) : '';

  const editorialHtml = `<section class="salary-hub-page">
    ${wageComparison}
    <h2>${l.howToCalcTitle}</h2><p>${l.howToCalc(scenario.salary, scenario, result)}</p>
    ${leverHtml}
    <h2>${l.regimeTitle}</h2><p>${l.regimeExplain(scenario, result)}</p>
    <h2>${l.familyTitle}</h2><p>${l.familyExplain(scenario, result)}${childDeductionNote(scenario, locale)}</p>
    ${salaryStepHtml(scenario, result, related, locale, l, results)}
    <h2>${l.budgetTitle}</h2><p>${l.budgetExplain(scenario, result)}</p>
    <h2>${l.tipsTitle}</h2><p>${l.tipsExplain(scenario, result)}</p>
    ${renderRevenueNoteHtml(locale)}
    <h2>${l.relatedTitle}</h2><div class="related-grid">${relatedHtml}</div>
    <p><a href="${buildNearestExchangeAmountPath(locale, scenario.salary)}">${EXCHANGE_SCENARIO_LINK_LABEL[locale](fmtCHF(scenario.salary))} →</a></p>
    ${renderAuthoritativeSourcesHtml(locale)}
    <div class="ad-unit">${adSlotHtml('ARTICLE_END_MULTIPLEX')}</div>
  </section>`;

  // 3. Render the shell. H1 + tiles + advice + CTA + data table + FAQ (from
  //    landingData) + editorial prose (above). Breadcrumb + navHtml left to
  //    the shell defaults (`buildSeoPageHtml` wraps the body in the SPA shell).
  const landingData = buildHubSalaryLandingData(scenario, result, locale, l);
  const bodyHtml = renderSalaryLandingShell(landingData, asShellLocale(locale), {
    h1Text: l.h1(scenario),
    dataAreaHtmlOverride,
    editorialHtml,
  });

  return buildSeoPageHtml({
    locale,
    title,
    description,
    canonicalUrl,
    hreflangHtml,
    ogType: 'article',
    jsonLdScripts: [
      faqSchema,
      breadcrumbSchema,
      // Dates the parameters behind the figures, not a review of this page.
      JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        url: canonicalUrl,
        inLanguage: locale,
        dateModified: FISCAL_PARAMS_UPDATED_AT,
      }),
    ],
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'calculator', activeSubTab: 'calculator' },
  });
}
