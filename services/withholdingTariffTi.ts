/**
 * Tariffa ufficiale dell'imposta alla fonte del Cantone Ticino (AFC/ESTV),
 * anni 2026 e 2027, variante «N» (senza imposta di culto).
 *
 * I dati in `data/withholding-tax/ti-<anno>.json` sono generati da
 * `scripts/update-ti-withholding-tariffs.mjs` dai file annuali dell'AFC
 * (la CI non scarica nulla). Questo modulo e' l'unico lettore: tutto il
 * sito (motore, calcolatori, pagine scenario) deve passare da qui e non
 * ricostruire aliquote a mano, interpolate o ridotte con fattori propri.
 *
 * Bundle: il modulo e' raggiunto solo da `calculationService` (e dai
 * calcolatori che lo importano), mai dal grafo statico dell'entry; il JSON e'
 * isolato nel chunk `withholding-tariff-ti` (vite.config.ts, manualChunks) e
 * si scarica quando serve un calcolo, non con la pagina.
 *
 * Codici selezionati dal percorso legacy (lettera + numero di figli, 0-5):
 *   A  persona sola, nessun figlio               R  come A, nuovo frontaliere entro 20 km
 *   H  persona sola con figli (H1-H5)            U  come H, nuovo frontaliere entro 20 km
 *   B  coniugato, un solo reddito                S  come B, nuovo frontaliere entro 20 km
 *   C  coniugato, due redditi                    T  come C, nuovo frontaliere entro 20 km
 * Le tariffe R, S, T, U incorporano gia' il tetto dell'80% dell'Accordo 2020
 * (art. 3): non si applica nessun ulteriore fattore.
 * Dal 2027 chi abita all'estero fuori dall'Accordo (comune fuori elenco o rientro
 * settimanale) passa da A/B/C/H a W/X/Y/Z, senza deduzione cantonale per i figli
 * (DFE, «Tipologia di lavoratori frontalieri», valida dal 01.01.2027). La
 * selezione per qualifica fiscale completa è in frontierWithholdingTi2027.ts.
 *
 * L'anno: senza un anno esplicito vale il 2026 dichiarato nei testi; i calcolatori
 * passano quello in vigore (`defaultTicinoCalculatorTaxYear`).
 * Chi scrive «2026» a mano accanto a una cifra deve passare 2026.
 *
 * Base di calcolo: reddito mensile soggetto = (salario lordo annuo + assegni
 * familiari) / 12; imposta annua = reddito annuo soggetto x aliquota della riga.
 * L'arrotondamento a 5 centesimi del prelievo mensile in busta paga non e'
 * modellato (scarto massimo 0,30 CHF/anno).
 */
import { tariffs as TARIFFS_2026 } from '../data/withholding-tax/ti-2026.json';
import { tariffs as TARIFFS_2027 } from '../data/withholding-tax/ti-2027.json';

import { SWISS_CHILD_ALLOWANCE_ANNUAL } from '../constants';
import { TI_WITHHOLDING_TARIFF_YEAR, type TicinoWithholdingTaxYear } from './ticinoTariffYear';

export { TI_WITHHOLDING_TARIFF_YEAR, type TicinoWithholdingTaxYear };

export type TicinoTariffLetter = 'A' | 'B' | 'C' | 'H' | 'R' | 'S' | 'T' | 'U' | 'W' | 'X' | 'Y' | 'Z';
export type TicinoMaritalStatus = 'SINGLE' | 'MARRIED' | 'DIVORCED' | 'WIDOWED';

/** Massimo numero di figli coperto dalla tariffa generata (oltre si usa l'ultimo). */
export const TI_TARIFF_MAX_CHILDREN = 5;

const TARIFFS: Readonly<Record<TicinoWithholdingTaxYear, Readonly<Record<string, readonly number[]>>>> = {
  2026: TARIFFS_2026,
  2027: TARIFFS_2027,
};

export interface TicinoTariffSelector {
  maritalStatus: TicinoMaritalStatus | string;
  children: number;
  /** Coniuge con reddito proprio: tariffa C/T invece di B/S. */
  spouseWorks: boolean;
  /** Nuovo frontaliere con residenza entro 20 km: tariffe R/S/T/U. */
  newFrontierWithin20km?: boolean;
  /** Residente all'estero fuori dall'Accordo: A/B/C/H nel 2026, W/X/Y/Z dal 2027. */
  abroadOutsideAgreement?: boolean;
}

/** Lettere per [persona sola, un reddito, due redditi, persona sola con figli]. */
const ORDINARY_LETTERS = ['A', 'B', 'C', 'H'] as const;
const NEW_FRONTIER_LETTERS = ['R', 'S', 'T', 'U'] as const;
const ABROAD_LETTERS = ['W', 'X', 'Y', 'Z'] as const;

function tariffLetters(sel: TicinoTariffSelector, year: TicinoWithholdingTaxYear): readonly TicinoTariffLetter[] {
  if (sel.newFrontierWithin20km) return NEW_FRONTIER_LETTERS;
  return sel.abroadOutsideAgreement && year >= 2027 ? ABROAD_LETTERS : ORDINARY_LETTERS;
}

/**
 * Codice tariffa (es. `S2`, `A0`, `U1`) per lo stato civile: persone sole,
 * divorziate e vedove -> A (H con figli); coniugati -> B o C secondo il reddito
 * del coniuge. I nuovi frontalieri entro 20 km usano la lettera gemella
 * (A->R, B->S, C->T, H->U); dal 2027 anche chi e' fuori dall'Accordo
 * (A->W, B->X, C->Y, H->Z).
 */
export function ticinoTariffCode(sel: TicinoTariffSelector, year: TicinoWithholdingTaxYear = TI_WITHHOLDING_TARIFF_YEAR): string {
  const kids = Math.min(TI_TARIFF_MAX_CHILDREN, Math.max(0, Math.floor(Number.isFinite(sel.children) ? sel.children : 0)));
  const [single, oneIncome, twoIncomes, loneParent] = tariffLetters(sel, year);
  if (sel.maritalStatus === 'MARRIED') return `${sel.spouseWorks ? twoIncomes : oneIncome}${kids}`;
  return `${kids > 0 ? loneParent : single}${kids}`;
}

/**
 * Aliquota (frazione, 0,0120 = 1,20%) della riga di tariffa che contiene il
 * reddito MENSILE `monthlyIncomeCHF`. Sotto il primo scaglione (1 CHF/mese)
 * l'imposta e' zero. Ricerca binaria sulle coppie [da, aliquota].
 */
export function ticinoTariffRateForMonthly(code: string, monthlyIncomeCHF: number, year: TicinoWithholdingTaxYear = TI_WITHHOLDING_TARIFF_YEAR): number {
  const flat = TARIFFS[year][code];
  if (!flat) throw new Error(`withholdingTariffTi: codice tariffa sconosciuto "${code}"`);
  if (!Number.isFinite(monthlyIncomeCHF) || monthlyIncomeCHF < flat[0]) return 0;
  let lo = 0;
  let hi = flat.length / 2 - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (flat[mid * 2] <= monthlyIncomeCHF) lo = mid;
    else hi = mid - 1;
  }
  return flat[lo * 2 + 1] / 10000;
}

/**
 * Reddito annuo soggetto all'imposta alla fonte: salario lordo + assegni
 * familiari (215 CHF/mese per figlio). L'AFC li tratta come salario imponibile
 * (circolare UFAS n. 1033-1034): la riga di tariffa si cerca su QUESTA base,
 * mai sul solo lordo. Unica definizione, usata dal motore e dai calcolatori.
 */
export function ticinoSourceTaxableIncomeCHF(annualGrossCHF: number, children: number): number {
  const kids = Math.max(0, Math.floor(Number.isFinite(children) ? children : 0));
  return annualGrossCHF + kids * SWISS_CHILD_ALLOWANCE_ANNUAL;
}

/** Aliquota per un reddito ANNUO soggetto (lordo + assegni familiari), letta sul mese medio. */
export function ticinoTariffRate(code: string, annualTaxableIncomeCHF: number, year: TicinoWithholdingTaxYear = TI_WITHHOLDING_TARIFF_YEAR): number {
  return ticinoTariffRateForMonthly(code, annualTaxableIncomeCHF / 12, year);
}

/** Imposta annua alla fonte (CHF) sul reddito annuo soggetto. */
export function ticinoWithholdingTaxCHF(code: string, annualTaxableIncomeCHF: number, year: TicinoWithholdingTaxYear = TI_WITHHOLDING_TARIFF_YEAR): number {
  if (!(annualTaxableIncomeCHF > 0)) return 0;
  return annualTaxableIncomeCHF * ticinoTariffRate(code, annualTaxableIncomeCHF, year);
}

/** Controlla che il codice, senza suffisso di culto, sia pubblicato per l'anno. */
export function hasTicinoTariffCode(code: string, year: TicinoWithholdingTaxYear): boolean {
  return Object.hasOwn(TARIFFS[year], code);
}

/** Codici presenti nel dato (per i test e per chi vuole enumerarli). */
export function ticinoTariffCodes(year: TicinoWithholdingTaxYear = TI_WITHHOLDING_TARIFF_YEAR): string[] {
  return Object.keys(TARIFFS[year]);
}
