// 2026 → 2027 fragments of the English translations, by key.
// Mechanism: services/pensionRollover.mjs.
import { PENSION_AMOUNTS, groupThousands as n } from '../pensionAmounts.mjs';

const A = PENSION_AMOUNTS[2027];
const avsMax = n(A.avsMax, ',');
const p3a = n(A.p3aWithLpp, ',');
const deduction = n(A.lppDeduction, ',');
const lppMax = n(A.lppMaxSalary, ',');

export const EN_CORE = {
  'tfr.faq5A': [['CHF 26,460 (26,880 from 2027)', `CHF ${deduction}`], ['CHF 90,720 (92,160 from 2027)', `CHF ${lppMax}`]],
  'tfr.disclaimer': [['CHF 26,460', `CHF ${deduction}`]],
  'seo.pillar3.description': [['2026 limits', '2027 limits']],
};

export const EN_STATS = {
  'quiz.q.pension_02': [['in 2026', 'in 2027']],
  'quiz.q.pension_02.a': [['7,258', p3a]],
  'quiz.q.pension_02.explanation': [['In 2026', 'In 2027'], ['7,258', p3a]],
  'glossary.terms.avs.example': [['CHF 2,520/month (2,560 from 2027)', `CHF ${avsMax}/month`]],
  'glossary.terms.terzoPilastro.desc': [['CHF 7,258 a year in 2026 (CHF 7,373 from 2027)', `CHF ${p3a} a year in 2027`]],
  'glossary.terms.terzoPilastro.example': [['7,258', p3a]],
  'glossary.terms.rendita.example': [['CHF 2,520/month (2,560 from 2027)', `CHF ${avsMax}/month`]],
  'weeklyFact.facts.29': [['CHF 2,520/month in 2026 (CHF 2,560 from 2027)', `CHF ${avsMax}/month in 2027`]],
  'weeklyFact.sources.29': [['2026', '2027']],
};

export const EN_FISCO = {
  'pillar3.type3aDesc': [['CHF 7,258/year in 2026', `CHF ${p3a}/year in 2027`]],
  'fisco.table.caption': [['2026', '2027']],
  'fisco.table.note': [['Estimate for 2026', 'Estimate for 2027'], ['26,460', deduction], ['8.4%', '8.5%'], ['6.7%', '6.8%']],
  'fisco.table.source': [['2026', '2027']],
};

export const EN_GUIDE = {
  'firstday.pillar3_sub1': [['CHF 7,258 a year in 2026 and CHF 7,373 from 2027', `CHF ${p3a} a year in 2027`]],
};

export const EN_FAQ = {
  'faq.questions.pension.a4': [['CHF 7,258 a year in 2026 and CHF 7,373 from 2027', `CHF ${p3a} a year in 2027`]],
  'faq.questions.pension.a6': [['CHF 2,520/month in 2026 and CHF 2,560 from 2027', `CHF ${avsMax}/month in 2027`]],
};

export const EN_PAYSLIP = {
  'payslip.faq.q7.a': [['CHF 7,258 in 2026 and CHF 7,373 from 2027', `CHF ${p3a} in 2027`]],
};
