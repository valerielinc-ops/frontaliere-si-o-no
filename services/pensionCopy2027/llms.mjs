// 2026 → 2027 fragments of the llms.txt family (public/**/llms*.txt), applied by
// scripts/lib/llms-txt-generator.mjs. Mechanism: services/pensionRollover.mjs.
import { PENSION_AMOUNTS, groupThousands as n } from '../pensionAmounts.mjs';

const A = PENSION_AMOUNTS[2027];
const SHEET = 'https://www.bsv.admin.ch/dam/it/sd-web/7b0mzel2zpRw/i_Importi-validi_2027_bf.pdf';
const LPP_PAGE = 'https://www.bsv.admin.ch/de/altersvorsorge-beruflichen-vorsorge';
const BROCHURE = 'https://www.bsv.admin.ch/dam/it/sd-web/HPs3-Czqe8-1/BSV_AHV_BroschureA5_IT_2026.pdf';
const en = (value) => n(value, ',');
// Illustrative example of §3.3: gross 80'000, LPP share 5% of the coordinated salary.
const coordinated = 80000 - A.lppDeduction;
const lppShare = Math.round(coordinated * 0.05);
const total = 4240 + 880 + 560 + 640 + lppShare;

/** English and Italian-named files (llms.txt, llms-full.txt, en/). */
const EN = [
  ['Maximum full pension: **CHF 2,520/month**', `Maximum full pension: **CHF ${en(A.avsMax)}/month**`],
  [
    '(Source: AHV/IV Information Centre, leaflet 3.01: https://www.ahv-iv.ch/p/3.01.e)',
    `(Source: UFAS/BSV — Amounts valid from 1 January 2027: ${SHEET})`,
  ],
  [
    '**CHF 2,520/month** (single) or **CHF 3,780/month**',
    `**CHF ${en(A.avsMax)}/month** (single) or **CHF ${en(A.avsCoupleMax)}/month**`,
  ],
  ['Minimum pension: **CHF 1,260/month**', `Minimum pension: **CHF ${en(A.avsMin)}/month**`],
  [
    '(Source: AHV/IV leaflet 3.01, ordinary full monthly pension and couple cap: https://www.ahv-iv.ch/p/3.01.e)',
    `(Source: UFAS/BSV — Amounts valid from 1 January 2027: ${SHEET})`,
  ],
  ['Minimum interest rate **1.25%** (2026)', `Minimum interest rate **${A.lppMinRatePct}%** (2027)`],
  [
    'Minimum interest rate on accumulated capital: **1.25% (2026)**',
    `Minimum interest rate on accumulated capital: **${A.lppMinRatePct}% (2027)**`,
  ],
  [
    '(Source: Swiss Federal Council, BVG Mindestzinssatz Decree, 2026)',
    `(Source: FSIO, occupational pensions: ${LPP_PAGE})`,
  ],
  ['max **CHF 7,258/year**', `max **CHF ${en(A.p3aWithLpp)}/year**`],
  [
    'Max contribution **CHF 7,258/year** (2026) for employees with LPP; **CHF 36,288** without LPP',
    `Max contribution **CHF ${en(A.p3aWithLpp)}/year** (2027) for employees with LPP; **CHF ${en(A.p3aWithoutLpp)}** without LPP`,
  ],
  [
    '(Source: UFAS/BSV — Pillar 3a Contribution Limits, 2026)',
    `(Source: UFAS/BSV — Amounts valid from 1 January 2027: ${SHEET})`,
  ],
  ['is **CHF 26,460** (2026)', `is **CHF ${en(A.lppDeduction)}** (2027)`],
  ['The entry threshold is **CHF 22,680**', `The entry threshold is **CHF ${en(A.lppEntry)}**`],
  ['earning above **CHF 22,680/year**', `earning above **CHF ${en(A.lppEntry)}/year**`],
  [`(Source: BSV, Swiss retirement provision 2026: ${BROCHURE})`, `(Source: UFAS/BSV — Amounts valid from 1 January 2027: ${SHEET})`],
  [
    'LPP: CHF 2,677 (5% of CHF 53,540 coordinated salary',
    `LPP: CHF ${en(lppShare)} (5% of CHF ${en(coordinated)} coordinated salary`,
  ],
  [
    'Total deductions: CHF 8,997 (11.25% of gross',
    `Total deductions: CHF ${en(total)} (${((total / 80000) * 100).toFixed(2)}% of gross`,
  ],
  ['(with 1.25% interest)', '(computed with the 2026 parameters and 1.25% interest)'],
];

const DE = [
  ['Maximale Vollrente: **CHF 2.520/Monat**', `Maximale Vollrente: **CHF ${n(A.avsMax)}/Monat**`],
  ['AHV-Merkblatt 3.01: https://www.ahv-iv.ch/p/3.01.e', `Beträge gültig ab dem 1. Januar 2027: ${SHEET}`],
  ['Mindestzinssatz **1,25%** (2026)', `Mindestzinssatz **${A.lppMinRatePct}%** (2027)`],
  ['BVG-Mindestzinssatz-Verordnung, 2026', `berufliche Vorsorge: ${LPP_PAGE}`],
  ['max. **CHF 7.258/Jahr**', `max. **CHF ${n(A.p3aWithLpp)}/Jahr**`],
  ['BSV — Beiträge Säule 3a, 2026', `BSV — Beträge gültig ab dem 1. Januar 2027: ${SHEET}`],
];

const FR = [
  ['maximale : **CHF 2 520/mois**', `maximale : **CHF ${n(A.avsMax, ' ')}/mois**`],
  ['Mémento AVS 3.01: https://www.ahv-iv.ch/p/3.01.e', `Montants valables à partir du 1er janvier 2027 : ${SHEET}`],
  ['minimal **1,25%** (2026)', `minimal **${A.lppMinRatePct}%** (2027)`],
  ["Ordonnance taux d'intérêt minimal LPP, 2026", `prévoyance professionnelle : ${LPP_PAGE}`],
  ['max. **CHF 7 258/an**', `max. **CHF ${n(A.p3aWithLpp, ' ')}/an**`],
  ['OFAS — Limites de cotisation pilier 3a, 2026', `OFAS — Montants valables à partir du 1er janvier 2027 : ${SHEET}`],
];

export const LLMS_2027 = [...EN, ...DE, ...FR];
