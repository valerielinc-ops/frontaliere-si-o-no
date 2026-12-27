/**
 * Unica sorgente degli importi AVS, LPP e 3a per anno.
 *
 * ESM puro: lo leggono anche gli script Node (newsletter, llms.txt). L'anno in
 * vigore e' quello della data di Europe/Zurich: al build per le pagine statiche,
 * nel browser per la SPA.
 *
 * 2026: promemoria AVS/AI e pagine UFAS (lo stesso dato di
 * data/pension-parameters/2026.json).
 * 2027: UFAS, «Importi validi dal 1° gennaio 2027» (2.10.2026),
 * https://www.bsv.admin.ch/dam/it/sd-web/7b0mzel2zpRw/i_Importi-validi_2027_bf.pdf
 * e https://www.bsv.admin.ch/it/newnsb/BqB41FVYi5FB; tasso minimo LPP dalla
 * pagina UFAS sulla previdenza professionale.
 *
 * tests/pension-parameters.test.ts confronta il dataset scaricato con la riga
 * del suo anno.
 */

/** Mezzanotte svizzera del 1° gennaio 2027. */
export const PENSION_2027_FROM = Date.parse('2027-01-01T00:00:00+01:00');

export const PENSION_AMOUNTS = Object.freeze({
  2026: Object.freeze({
    avsMin: 1260,
    avsMax: 2520,
    avsCoupleMax: 3780,
    lppEntry: 22680,
    lppDeduction: 26460,
    lppMinCoordinated: 3780,
    lppMaxSalary: 90720,
    lppMinRatePct: 1.25,
    lppMinRateSince: 2024,
    p3aWithLpp: 7258,
    p3aWithoutLpp: 36288,
  }),
  2027: Object.freeze({
    avsMin: 1280,
    avsMax: 2560,
    avsCoupleMax: 3840,
    lppEntry: 23040,
    lppDeduction: 26880,
    lppMinCoordinated: 3840,
    lppMaxSalary: 92160,
    lppMinRatePct: 2,
    lppMinRateSince: 2027,
    p3aWithLpp: 7373,
    p3aWithoutLpp: 36864,
  }),
});

/** Ultimo anno presente in tabella: oltre, valgono solo i dati scaricati. */
export const LAST_PENSION_AMOUNTS_YEAR = 2027;

/**
 * Anno degli importi in vigore.
 * @param {Date} [now]
 * @returns {2026 | 2027}
 */
export function currentPensionYear(now = new Date()) {
  return now.getTime() >= PENSION_2027_FROM ? 2027 : 2026;
}

/**
 * Importo con le migliaia separate come vuole il testo che lo ospita.
 * @param {number} value
 * @param {string} [separator]
 */
export function groupThousands(value, separator = '.') {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}
