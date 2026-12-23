/**
 * Abbonamenti transfrontalieri Arcobaleno, adulti, 2a classe, da Como via Chiasso.
 * Listino valido dal 13.12.2026, letto il 23.12.2026 su arcobaleno.ch
 * (abbonamento-mensile-transfrontaliero e abbonamento-annuale-transfrontaliero).
 * Al cambio di listino, a dicembre, aggiorna qui: i test indicano i testi da allineare.
 */
export const ARCOBALENO_FARES_VALID_FROM = '2026-12-13';

export const ARCOBALENO_LUGANO_COMO = {
  validFrom: ARCOBALENO_FARES_VALID_FROM,
  monthlyCHF: 177,
  annualCHF: 1677,
} as const;

/** Abbonamento annuale da Como via Chiasso verso le altre località. */
export const ARCOBALENO_ANNUAL_FROM_COMO_CHF = {
  chiassoOrMendrisio: 765,
  bellinzona: 2465,
  locarno: 2560,
} as const;

/** Prezzo delle relazioni che non stanno nel listino pubblicato (per esempio da Varese o Luino). */
export const ARCOBALENO_CALCULATOR_URL = 'https://calcolatore.arcobaleno.ch/it/';
export const ARCOBALENO_ANNUAL_SOURCE_URL =
  'https://arcobaleno.ch/it/home/abbonamenti/abbonamento-annuale-transfrontaliero';
