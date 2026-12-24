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

/**
 * Abbonamento annuale valido solo in Ticino e Moesano, 2a classe, per numero di zone.
 * Giovani: da 6 a 25 anni non compiuti. Listino dal 13.12.2026, letto il 24.12.2026.
 */
export const ARCOBALENO_ANNUAL_ZONES_CHF = {
  adult: { one: 504, two: 751, allFromEight: 2299 },
  youth: { one: 285, allFromEight: 1290 },
} as const;
export const ARCOBALENO_ZONES_SOURCE_URL = 'https://arcobaleno.ch/it/home/abbonamenti/abbonamento-annuale';

/** Abbonamento aziendale: quota minima del datore, quota della comunità tariffale, ordine minimo. */
export const ARCOBALENO_COMPANY_PASS = { employerMinPercent: 15, networkPercent: 15, minPasses: 5 } as const;
export const ARCOBALENO_COMPANY_SOURCE_URL = 'https://arcobaleno.ch/it/home/abbonamenti/abbonamento-aziendale';

/** Prezzo delle relazioni che non stanno nel listino pubblicato (per esempio da Varese o Luino). */
export const ARCOBALENO_CALCULATOR_URL = 'https://calcolatore.arcobaleno.ch/it/';
export const ARCOBALENO_ANNUAL_SOURCE_URL =
  'https://arcobaleno.ch/it/home/abbonamenti/abbonamento-annuale-transfrontaliero';
