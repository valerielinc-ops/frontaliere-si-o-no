// Frammenti 2026 → 2027 delle traduzioni italiane, per chiave.
// Meccanismo: services/pensionRollover.mjs.
import { PENSION_AMOUNTS, groupThousands as n } from '../pensionAmounts.mjs';

const A = PENSION_AMOUNTS[2027];
const avsMax = n(A.avsMax);
const p3a = n(A.p3aWithLpp);
const deduction = n(A.lppDeduction);
const lppMax = n(A.lppMaxSalary);

export const IT_CORE = {
  'tfr.faq5A': [['CHF 26.460 (26.880 dal 2027)', `CHF ${deduction}`], ['CHF 90.720 (92.160 dal 2027)', `CHF ${lppMax}`]],
  'tfr.disclaimer': [['CHF 26.460', `CHF ${deduction}`]],
  'seo.pillar3.description': [['limite 2026', 'limite 2027']],
};

export const IT_STATS = {
  'quiz.q.pension_02': [['nel 2026', 'nel 2027']],
  'quiz.q.pension_02.a': [['7.258', p3a]],
  'quiz.q.pension_02.explanation': [['Nel 2026', 'Nel 2027'], ['7.258', p3a]],
  'glossary.terms.avs.example': [['CHF 2.520/mese (2.560 dal 2027)', `CHF ${avsMax}/mese`]],
  'glossary.terms.terzoPilastro.desc': [["CHF 7.258 all'anno nel 2026 (7.373 dal 2027)", `CHF ${p3a} all'anno nel 2027`]],
  'glossary.terms.terzoPilastro.example': [['7.258', p3a]],
  'glossary.terms.rendita.example': [['CHF 2.520/mese (2.560 dal 2027)', `CHF ${avsMax}/mese`]],
  'weeklyFact.facts.29': [['CHF 2.520/mese nel 2026 (2.560 dal 2027)', `CHF ${avsMax}/mese nel 2027`]],
  'weeklyFact.sources.29': [['2026', '2027']],
};

export const IT_FISCO = {
  'pillar3.type3aDesc': [["CHF 7'258/anno nel 2026", `CHF ${n(A.p3aWithLpp, "'")}/anno nel 2027`]],
  'fisco.table.caption': [['2026', '2027']],
  // Imposta alla fonte 2027 (A0 8,5%, R0 6,8%) e LPP 2027: i netti della tabella
  // arrotondati al centinaio restano quelli (tests/pension-2027-rollover.test.ts).
  'fisco.table.note': [['Stima per il 2026', 'Stima per il 2027'], ["26'460", n(A.lppDeduction, "'")], ['8,4%', '8,5%'], ['6,7%', '6,8%']],
  'fisco.table.source': [['2026', '2027']],
};

export const IT_GUIDE = {
  'firstday.pillar3_sub1': [["CHF 7'258 l'anno nel 2026 e 7'373 dal 2027", `CHF ${n(A.p3aWithLpp, "'")} l'anno nel 2027`]],
};

export const IT_FAQ = {
  'faq.questions.pension.a4': [["CHF 7.258 all'anno nel 2026 e 7.373 dal 2027", `CHF ${p3a} all'anno nel 2027`]],
  'faq.questions.pension.a6': [['CHF 2.520/mese nel 2026 e 2.560 dal 2027', `CHF ${avsMax}/mese nel 2027`]],
};

export const IT_PAYSLIP = {
  'payslip.faq.q7.a': [['7.258 franchi nel 2026 e 7.373 dal 2027', `${p3a} franchi nel 2027`]],
};
