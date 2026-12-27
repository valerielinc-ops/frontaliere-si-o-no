// Frammenti 2026 → 2027 di services/seo/seo-pages.ts. Li applica il modulo
// stesso, e chi ne legge il sorgente come testo (staticPagesPlugin, llms.txt).
// Meccanismo: services/pensionRollover.mjs.
import { PENSION_AMOUNTS, groupThousands as n } from '../pensionAmounts.mjs';

const A = PENSION_AMOUNTS[2027];
const avsMin = n(A.avsMin);
const avsMax = n(A.avsMax);
const entry = n(A.lppEntry);
const deduction = n(A.lppDeduction);
const p3a = `CHF ${n(A.p3aWithLpp, "'")}`;

export const SEO_PAGES_2027 = [
  [
    'Esempio 2026: rendita minima CHF 1.260/mese, rendita massima CHF 2.520/mese per una persona (CHF 1.280 e 2.560 dal 2027)',
    `Esempio 2027: rendita minima CHF ${avsMin}/mese, rendita massima CHF ${avsMax}/mese per una persona`,
  ],
  ['150% della massima: CHF 3.780/mese', `150% della massima: CHF ${n(A.avsCoupleMax)}/mese`],
  ['CHF 22.680 annui (soglia 2026; CHF 23.040 dal 2027)', `CHF ${entry} annui (soglia 2027)`],
  ['CHF 26.460 nel 2026 e CHF 26.880 dal 2027', `CHF ${deduction} nel 2027`],
  ['max CHF 2.520/mese nel 2026 e 2.560 dal 2027', `max CHF ${avsMax}/mese nel 2027`],
  [
    'minima CHF 1.260/mese, massima CHF 2.520/mese (2026; CHF 1.280 e 2.560 dal 2027)',
    `minima CHF ${avsMin}/mese, massima CHF ${avsMax}/mese (2027)`,
  ],
  ["3° pilastro 2026: limite CHF 7'258", `3° pilastro 2027: limite ${p3a}`],
  ["3° pilastro 2026: versamento massimo 3a di CHF 7'258", `3° pilastro 2027: versamento massimo 3a di ${p3a}`],
  ['3° pilastro: limiti 2026', '3° pilastro: limiti 2027'],
  ['limite massimo di versamento nel pilastro 3a nel 2026', 'limite massimo di versamento nel pilastro 3a nel 2027'],
  ['verifica i limiti 2026 pubblicati', 'verifica i limiti 2027 pubblicati'],
];
