import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const localeModules = import.meta.glob<{ default: Record<string, string> }>(
  '../services/locales/{it,en,de,fr}-{core,fisco,guide,ns-faq,ns-payslip,stats}.ts',
);
const loadCopy = async (locale: string, file: string) =>
  (await localeModules[`../services/locales/${locale}-${file}.ts`]()).default;
const digits = (value: string) => value.replace(/\D/g, '');

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

describe('UTC rollover of the official AVS, LPP and pillar 3a figures', () => {
  it.each([
    ['2026-12-31T23:59:59Z', 2026, 1260, 2520, 22680, 26460, 7258, 36288, 53390, '1.718'],
    ['2027-01-01T00:00:00Z', 2027, 1280, 2560, 23040, 26880, 7373, 36864, 52970, '1.745'],
  ] as const)('uses the edition in force at %s across the calculator, copy and metadata', async (
    clock, year, avsMin, avsMax, lppEntry, lppDeduction, pillar3a, pillar3aWithoutLpp, coordinatedSalary, avsMax30Years,
  ) => {
    vi.useFakeTimers({ now: new Date(clock), toFake: ['Date'] });
    vi.resetModules();
    const [parameters, { default: metadata }, { getFaqTranslation }, { calculateSimulation }, { DEFAULT_INPUTS }] =
      await Promise.all([
        import('../services/pensionParameters'),
        import('../services/seo/seo-pages'),
        import('../services/seo/faq-translations'),
        import('../services/calculationService'),
        import('../constants'),
      ]);

    expect(parameters.PENSION_PARAMETERS_YEAR).toBe(year);
    expect(parameters.AVS_MIN_MONTHLY_CHF).toBe(avsMin);
    expect(parameters.AVS_MAX_MONTHLY_CHF).toBe(avsMax);
    expect(parameters.LPP_ENTRY_THRESHOLD_CHF).toBe(lppEntry);
    expect(parameters.LPP_COORDINATION_DEDUCTION_CHF).toBe(lppDeduction);
    expect(parameters.PILLAR_3A_MAX_WITH_LPP_CHF).toBe(pillar3a);
    expect(parameters.PILLAR_3A_MAX_WITHOUT_LPP_CHF).toBe(pillar3aWithoutLpp);
    expect(parameters.lppCoordinatedSalaryCHF(79_850)).toBe(coordinatedSalary);

    const simulationInputs = { ...DEFAULT_INPUTS, annualIncomeCHF: 79_850, age: 30 };
    const withLpp = calculateSimulation(simulationInputs);
    const withoutLpp = calculateSimulation({ ...simulationInputs, lppRate25_34: 0 });
    expect(withLpp.itResident.socialContributions - withoutLpp.itResident.socialContributions)
      .toBeCloseTo(coordinatedSalary * DEFAULT_INPUTS.lppRate25_34);

    for (const text of [metadata.pension.description, metadata.pension.ogDescription]) {
      expect(text).toContain(`Con 30 anni di contributi la rendita AVS è al massimo ${avsMax30Years} CHF/mese`);
    }

    const { title, description, ogDescription, structuredData } = metadata.pillar3;
    for (const text of [title, description, ogDescription]) expect(text).toContain(String(year));
    const faq = Array.isArray(structuredData)
      ? structuredData.find((entry) => entry['@type'] === 'FAQPage')?.mainEntity[0]
      : undefined;
    expect(faq?.name).toContain(String(year));
    const structuredAnswers = [faq?.acceptedAnswer.text];

    for (const locale of LOCALES) {
      const [stats, pensionFaq, payslip, guide, fisco, core] = await Promise.all(
        ['stats', 'ns-faq', 'ns-payslip', 'guide', 'fisco', 'core'].map((file) => loadCopy(locale, file)),
      );
      expect(stats['quiz.q.pension_02']).toContain(String(year));
      expect(digits(stats['quiz.q.pension_02.a'])).toBe(String(pillar3a));
      expect(stats['quiz.q.pension_02.explanation']).toContain(String(year));
      expect(digits(stats['quiz.q.pension_02.explanation'])).toContain(String(pillar3a));
      expect(digits(pensionFaq['faq.questions.pension.a6'])).toContain(String(avsMax));
      expect(pensionFaq['faq.questions.pension.a6']).toMatch(/tredicesima|13th|13\. |13e /);
      for (const answer of [
        pensionFaq['faq.questions.pension.a4'],
        payslip['payslip.faq.q7.a'],
        guide['firstday.pillar3_sub1'],
        fisco['pillar3.type3aDesc'],
      ]) {
        expect(digits(answer)).toContain(String(pillar3a));
        expect(answer).not.toContain('{pension.');
      }
      expect(core['tfr.faq5A']).toContain('{coordinationDeduction}');
      expect(core['tfr.faq5A']).toContain('{maxInsuredSalary}');
      for (const answer of [
        payslip['payslip.faq.q7.a'],
        pensionFaq['faq.questions.taxes.a3'],
        pensionFaq['faq.questions.pension.a4'],
        stats['glossary.terms.terzoPilastro.desc'],
      ]) expect(answer).toContain('https://www4.ti.ch/dfe/dc/');
      if (locale !== 'it') structuredAnswers.push(getFaqTranslation(faq.name, locale)?.a);
    }
    for (const answer of structuredAnswers) {
      expect(answer).toContain(String(year));
      expect(digits(answer)).toContain(String(pillar3a));
      expect(digits(answer)).toContain(String(pillar3aWithoutLpp));
    }
  });

  const rolloverDates = [
    ['2026-12-31T23:59:59Z', 2026, 7258],
    ['2027-01-01T00:00:00Z', 2027, 7373],
  ] as const;
  const pillar3Route = '/tasse-e-pensione/simula-terzo-pilastro/';

  // Each date reloads the real static plugin. Its first transform can exceed
  // the default 15 s under CI contention (run 52326849270).
  it.each(rolloverDates)('emits the active edition in the static page at %s', async (clock, year) => {
    vi.useFakeTimers({ now: new Date(clock), toFake: ['Date'] });
    vi.resetModules();
    const { emitStaticPages } = await import('./utils/emitStaticPages');
    const outputPath = pillar3Route.slice(1, -1);
    const html = (await emitStaticPages(pillar3Route, [outputPath]))[outputPath];
    expect(html).toContain(`3° pilastro ${year}: limite CHF`);
    expect(html).toContain(`Qual è il limite massimo di versamento nel pilastro 3a nel ${year}?`);
    expect(html).not.toContain('{pension.');
  }, 30_000);

  it.each(rolloverDates)('uses the active edition in the llms index at %s', async (clock, year, pillar3a) => {
    vi.useFakeTimers({ now: new Date(clock), toFake: ['Date'] });
    vi.resetModules();
    const { parseSeoEntries } = await import('../scripts/lib/llms-txt-generator.mjs');
    const llms = parseSeoEntries(process.cwd(), fs).get(pillar3Route.slice(0, -1));
    expect(llms?.title).toContain(String(year));
    expect(digits(llms?.desc ?? '')).toContain(String(pillar3a));
  });

  it('ignores a future latest edition and uses the newest past edition as fallback', async () => {
    const { pensionEditionForDate } = await import('../services/pensionYear.mjs');
    const editions = [{ year: 2030, federal: {} }, { year: 2027, federal: {} }, { year: 2026, federal: {} }];
    expect(pensionEditionForDate(editions, new Date('2026-12-31T23:59:59Z')).year).toBe(2026);
    expect(pensionEditionForDate(editions, new Date('2028-01-01T00:00:00Z')).year).toBe(2027);
  });
});
