// Fragmente 2026 → 2027 der deutschen Übersetzungen, je Schlüssel.
// Mechanik: services/pensionRollover.mjs.
import { PENSION_AMOUNTS, groupThousands as n } from '../pensionAmounts.mjs';

const A = PENSION_AMOUNTS[2027];
const avsMax = n(A.avsMax);
const p3a = n(A.p3aWithLpp);
const p3aSwiss = n(A.p3aWithLpp, "'");
const deduction = n(A.lppDeduction);
const lppMax = n(A.lppMaxSalary);

export const DE_CORE = {
  'tfr.faq5A': [['CHF 26.460 (ab 2027 26.880)', `CHF ${deduction}`], ['CHF 90.720 (ab 2027 92.160)', `CHF ${lppMax}`]],
  'tfr.disclaimer': [['CHF 26.460', `CHF ${deduction}`]],
  'seo.pillar3.description': [['Limiten 2026', 'Limiten 2027']],
};

export const DE_STATS = {
  'quiz.q.pension_02': [['man 2026', 'man 2027']],
  'quiz.q.pension_02.a': [['7.258', p3a]],
  'quiz.q.pension_02.explanation': [['2026 beträgt', '2027 beträgt'], ['7.258', p3a]],
  'glossary.terms.avs.example': [['CHF 2.520/Monat (ab 2027 2.560)', `CHF ${avsMax}/Monat`]],
  'glossary.terms.terzoPilastro.desc': [["2026 höchstens CHF 7'258 (ab 2027 CHF 7'373)", `2027 höchstens CHF ${p3aSwiss}`]],
  'glossary.terms.terzoPilastro.example': [["7'258", p3aSwiss]],
  'glossary.terms.rendita.example': [['CHF 2.520/Monat (ab 2027 2.560)', `CHF ${avsMax}/Monat`]],
  'weeklyFact.facts.29': [['2026 CHF 2.520/Monat (ab 2027 CHF 2.560)', `2027 CHF ${avsMax}/Monat`]],
  'weeklyFact.sources.29': [['2026', '2027']],
};

export const DE_FISCO = {
  'pillar3.type3aDesc': [["CHF 7'258/Jahr im Jahr 2026", `CHF ${p3aSwiss}/Jahr im Jahr 2027`]],
  'fisco.table.caption': [['2026', '2027']],
  'fisco.table.note': [['Schätzung für 2026', 'Schätzung für 2027'], ["26'460", n(A.lppDeduction, "'")], ['8,4 %', '8,5 %'], ['6,7 %', '6,8 %']],
  'fisco.table.source': [['2026', '2027']],
};

export const DE_GUIDE = {
  'firstday.pillar3_sub1': [["CHF 7'258 pro Jahr 2026 und CHF 7'373 ab 2027", `CHF ${p3aSwiss} pro Jahr 2027`]],
};

export const DE_FAQ = {
  'faq.questions.pension.a4': [["2026 höchstens CHF 7'258 und ab 2027 CHF 7'373", `2027 höchstens CHF ${p3aSwiss}`]],
  'faq.questions.pension.a6': [['CHF 2.520/Monat 2026 und CHF 2.560 ab 2027', `CHF ${avsMax}/Monat 2027`]],
};

export const DE_PAYSLIP = {
  'payslip.faq.q7.a': [['2026 höchstens 7258 und ab 2027 7373 Franken', `2027 höchstens ${A.p3aWithLpp} Franken`]],
};
