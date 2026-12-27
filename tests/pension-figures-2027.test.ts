import { readFileSync } from 'node:fs';
import { getFaqTranslation } from '../services/seo/faq-translations';
import SEO_PAGES_METADATA from '../services/seo/seo-pages';
import { describe, expect, it } from 'vitest';

// Federal Council, ordinance adjustments for 2027 (AHV/IV pensions, BVG limits, pillar 3a):
// https://www.admin.ch/de/newnsb/BqB41FVYi5FB
const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
/** 7,373 / 7.373 / 7 373 / 7\'373 */
const figure = (thousands: string, rest: string) => new RegExp(`${thousands}(?:[.,' ]|\\\\')?${rest}`);
const line = (rel: string, key: string) => {
  const found = read(rel).split('\n').find((l) => l.includes(`'${key}'`));
  if (!found) throw new Error(`${rel}: missing ${key}`);
  return found;
};

describe('Current 2027 pension figures', () => {
  it.each(LOCALES)('%s: AVS maximum and 13th pension in the pension FAQ', (locale) => {
    const answer = line(`services/locales/${locale}-ns-faq.ts`, 'faq.questions.pension.a6');
    expect(answer).toMatch(figure('2', '560'));
    expect(answer).toMatch(/tredicesima|13th|13\. |13e /);
  });

  it.each(LOCALES)('%s: pillar 3a ceiling in the FAQ, payslip and first-day guide', (locale) => {
    for (const [file, key] of [
      ['ns-faq', 'faq.questions.pension.a4'],
      ['ns-payslip', 'payslip.faq.q7.a'],
      ['guide', 'firstday.pillar3_sub1'],
    ]) {
      expect(line(`services/locales/${locale}-${file}.ts`, key), key).toMatch(figure('7', '373'));
    }
  });

  it.each(LOCALES)('%s: LPP coordination deduction in the severance calculator FAQ', (locale) => {
    const answer = line(`services/locales/${locale}-core.ts`, 'tfr.faq5A');
    expect(answer).toContain('{coordinationDeduction}');
    expect(answer).toContain('{maxInsuredSalary}');
  });

  it.each(LOCALES)('%s: quiz question, correct answer and explanation agree on the 2027 3a ceiling', (locale) => {
    const file = `services/locales/${locale}-stats.ts`;
    expect(line(file, 'quiz.q.pension_02')).toContain('2027');
    expect(line(file, 'quiz.q.pension_02.a')).toMatch(figure('7', '373'));
    const explanation = line(file, 'quiz.q.pension_02.explanation');
    expect(explanation).toContain('2027');
    expect(explanation).toMatch(figure('7', '373'));
  });

  it('the Italian glossary answers name the 2027 LPP threshold, deduction and pension range', () => {
    const seo = read('services/seo/seo-pages.ts');
    for (const phrase of ['CHF 23.040 annui nel 2027', 'CHF 26.880 nel 2027', 'CHF 1.280/mese', 'CHF 2.560/mese', 'CHF 3.840/mese']) {
      expect(seo).toContain(phrase);
    }
  });

  it('publishes the 2027 pillar 3a limits in metadata and all structured FAQ translations', () => {
    const { title, description, ogDescription, structuredData } = SEO_PAGES_METADATA.pillar3;
    for (const text of [title, description, ogDescription]) expect(text).toContain('2027');
    const faq = (structuredData as Array<{ mainEntity?: Array<{ name: string; acceptedAnswer: { text: string } }> }>)
      .find((entry) => entry.mainEntity)?.mainEntity?.[0];
    expect(faq?.name).toContain('2027');
    for (const answer of [
      faq?.acceptedAnswer.text,
      ...(['en', 'de', 'fr'] as const).map((locale) => getFaqTranslation(faq?.name ?? '', locale)?.a),
    ]) {
      expect(answer).toContain('2027');
      expect(answer).toMatch(figure('7', '373'));
      expect(answer).toMatch(figure('36', '864'));
    }
  });

  // Directive of the Ticino withholding tax office, 2026, p. 21 (31 March, 90% of income):
  // https://m4.ti.ch/fileadmin/DFE/DC/DOC-IF/Direttive/Direttiva_UIF__vers._1.0_del_01.01.2026_.pdf
  it.each(LOCALES)('%s: the 31 March recalculation rule names the Ticino page it comes from', (locale) => {
    for (const [file, key] of [
      ['ns-payslip', 'payslip.faq.q7.a'],
      ['ns-faq', 'faq.questions.taxes.a3'],
      ['ns-faq', 'faq.questions.pension.a4'],
      ['stats', 'glossary.terms.terzoPilastro.desc'],
    ]) {
      expect(line(`services/locales/${locale}-${file}.ts`, key), key).toContain('https://www4.ti.ch/dfe/dc/');
    }
  });
});
