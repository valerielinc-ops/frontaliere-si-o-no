import { readFileSync } from 'node:fs';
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

describe('2027 pension figures next to the 2026 ones', () => {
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
    expect(answer).toMatch(figure('26', '880'));
    expect(answer).toMatch(figure('92', '160'));
  });

  it('the Italian glossary answers name the 2027 LPP threshold, deduction and pension range', () => {
    const seo = read('services/seo/seo-pages.ts');
    for (const phrase of ['CHF 23.040 dal 2027', 'CHF 26.880 dal 2027', 'CHF 1.280 e 2.560 dal 2027']) {
      expect(seo).toContain(phrase);
    }
  });
});
