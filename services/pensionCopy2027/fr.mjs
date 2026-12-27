// Fragments 2026 → 2027 des traductions françaises, par clé.
// Mécanisme : services/pensionRollover.mjs.
import { PENSION_AMOUNTS, groupThousands as n } from '../pensionAmounts.mjs';

const A = PENSION_AMOUNTS[2027];
const avsMax = n(A.avsMax, ' ');
const p3a = n(A.p3aWithLpp, ' ');
const p3aSwiss = n(A.p3aWithLpp, "'");
const deduction = n(A.lppDeduction, ' ');
const lppMax = n(A.lppMaxSalary, ' ');

export const FR_CORE = {
  'tfr.faq5A': [['CHF 26 460 (26 880 dès 2027)', `CHF ${deduction}`], ['CHF 90 720 (92 160 dès 2027)', `CHF ${lppMax}`]],
  'tfr.disclaimer': [['CHF 26 460', `CHF ${deduction}`]],
  'seo.pillar3.description': [['limites 2026', 'limites 2027']],
};

export const FR_STATS = {
  'quiz.q.pension_02': [['en 2026', 'en 2027']],
  'quiz.q.pension_02.a': [['7 258', p3a]],
  'quiz.q.pension_02.explanation': [['En 2026', 'En 2027'], ['7 258', p3a]],
  'glossary.terms.avs.example': [['CHF 2 520/mois (2 560 dès 2027)', `CHF ${avsMax}/mois`]],
  'glossary.terms.terzoPilastro.desc': [['CHF 7 258 par an en 2026 (CHF 7 373 dès 2027)', `CHF ${p3a} par an en 2027`]],
  'glossary.terms.terzoPilastro.example': [['7 258', p3a]],
  'glossary.terms.rendita.example': [['CHF 2 520/mois (2 560 dès 2027)', `CHF ${avsMax}/mois`]],
  'weeklyFact.facts.29': [['CHF 2 520/mois en 2026 (CHF 2 560 dès 2027)', `CHF ${avsMax}/mois en 2027`]],
  'weeklyFact.sources.29': [['2026', '2027']],
};

export const FR_FISCO = {
  'pillar3.type3aDesc': [["CHF 7'258/an en 2026", `CHF ${p3aSwiss}/an en 2027`]],
  'fisco.table.caption': [['2026', '2027']],
  'fisco.table.note': [['Estimation pour 2026', 'Estimation pour 2027'], ['26 460', deduction], ['8,4 %', '8,5 %'], ['6,7 %', '6,8 %']],
  'fisco.table.source': [['2026', '2027']],
};

export const FR_GUIDE = {
  'firstday.pillar3_sub1': [["CHF 7'258 par an en 2026 et CHF 7'373 dès 2027", `CHF ${p3aSwiss} par an en 2027`]],
};

export const FR_FAQ = {
  'faq.questions.pension.a4': [['CHF 7 258 par an en 2026 et CHF 7 373 dès 2027', `CHF ${p3a} par an en 2027`]],
  'faq.questions.pension.a6': [['CHF 2 520/mois en 2026 et CHF 2 560 dès 2027', `CHF ${avsMax}/mois en 2027`]],
};

export const FR_PAYSLIP = {
  'payslip.faq.q7.a': [['7 258 francs en 2026 et 7 373 dès 2027', `${p3a} francs en 2027`]],
};
