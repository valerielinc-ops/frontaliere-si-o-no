/**
 * Anno della tariffa ticinese dell'imposta alla fonte.
 *
 * Sta fuori da `withholdingTariffTi.ts` perche' quel modulo porta con se' le
 * tabelle AFC: chi deve solo SCRIVERE l'anno (etichette, note) importa da qui e
 * non scarica le tariffe.
 *
 * Regola: l'anno scritto accanto a una cifra e' quello passato al calcolo.
 */
export type TicinoWithholdingTaxYear = 2026 | 2027;

/**
 * Anno di chi non ne passa uno: pagine ed esempi che nel testo dichiarano il 2026.
 * Non si sposta da qui: cambierebbero le cifre e non le diciture.
 */
export const TI_WITHHOLDING_TARIFF_YEAR: TicinoWithholdingTaxYear = 2026;

/**
 * Fine del secondo scaglione IRPEF (33%): 50.000 EUR, 55.000 per il solo 2027
 * (D.Lgs. 117/2026 art. 11 c. 5-bis, aggiunto dalla legge di bilancio 2027).
 * Sta qui perche' lo scrivono anche etichette e pagine che non caricano il motore.
 */
export const irpefSecondBracketLimitEUR = (year: TicinoWithholdingTaxYear): number => year === 2027 ? 55_000 : 50_000;

/** Mezzanotte svizzera del 1° gennaio 2027: da qui vale il file AFC tar27ti. */
const TARIFF_2027_STARTS_AT = Date.parse('2027-01-01T00:00:00+01:00');

/**
 * Anno della tariffa in vigore in Ticino: lo passano i calcolatori. Dopo l'ultimo
 * anno pubblicato resta l'ultima tariffa disponibile.
 */
export function defaultTicinoCalculatorTaxYear(now: Date = new Date()): TicinoWithholdingTaxYear {
  return now.getTime() >= TARIFF_2027_STARTS_AT ? 2027 : 2026;
}
