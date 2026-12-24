/**
 * The nursing / OSS / healthcare landings stated that the Swiss second pillar
 * comes with permit B, quoted nets the calculator does not produce, attributed
 * nursing recognition to MEBEKO and printed salary ranges with no source.
 * These checks tie the four locales to the calculator, the statutory LPP
 * thresholds and the published collective-agreement scales.
 */
import { describe, it, expect } from 'vitest';
import { NURSING_LANDING_COPY } from '@/build-plugins/nursingLandingsCopy';
import { scenarioToInputs } from '@/build-plugins/salaryHubScenarios';
import { calculateSimulation } from '@/services/calculationService';
import { PROFESSION_FACTS } from '@/build-plugins/professionLandingsData';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const IDS = ['nurses', 'oss', 'healthcare-ticino'] as const;

// BSV: LPP entry threshold 2026 and 2027.
const LPP_THRESHOLDS = [22_680, 23_040];

// Annual steps (13 salaries) of the published scales.
// ROCA care homes, CCL 903004, scale valid from 2025 (service-cct.ch).
const ROCA = [48_391, 56_668, 59_198, 60_769, 61_610, 66_836, 66_841, 71_540, 80_321, 80_686, 93_503, 109_795];
// Private hospitals, CCL 903009, 2023 salary table (service-cct.ch).
const PRIVATE_CLINICS = [52_963, 55_539, 62_999, 65_115, 65_501, 76_361, 86_518, 91_683];

const GROSS_EXAMPLES = [60_000, 85_000];
// Gap between the first ROCA step of an auxiliary and of an OSS, rounded.
const ROUNDED_GAP = [11_000];

const textOf = (locale: (typeof LOCALES)[number], id: (typeof IDS)[number]) => {
  const c = NURSING_LANDING_COPY[locale][id];
  return [
    c.title,
    c.description,
    c.lede,
    ...c.sections.flatMap((s) => [s.title, ...s.paragraphs]),
    ...c.faqs.flatMap((f) => [f.question, f.answer]),
  ];
};

/** Amounts written as 66.841, 66,841 or 66 841 (any space). */
const amounts = (text: string) =>
  [...text.matchAll(/(?<![\d.,])\d{2,3}[.,\s]\d{3}(?![\d])/g)].map((m) => Number(m[0].replace(/\D/g, '')));

function calculatorNets(salary: number): number[] {
  const run = (distanceZone: 'WITHIN_20KM' | 'OVER_20KM') =>
    calculateSimulation(
      scenarioToInputs(
        { salary, frontierType: 'NEW', maritalStatus: 'SINGLE', children: 0, distanceZone },
        2026,
      ),
    );
  const within = run('WITHIN_20KM');
  const over = run('OVER_20KM');
  return [within.itResident.netIncomeAnnual, over.itResident.netIncomeAnnual, within.chResident.netIncomeAnnual];
}

const close = (a: number, b: number) => Math.abs(a - b) / b < 0.01;

describe('nursing landings — facts', () => {
  for (const locale of LOCALES) {
    for (const [id, gross] of [['nurses', 85_000], ['oss', 60_000]] as const) {
      it(`${locale}/${id}: net figures are the calculator's`, () => {
        const paragraph = textOf(locale, id).find((t) => {
          const found = amounts(t);
          return found.includes(gross) && found.length > 1;
        });
        expect(paragraph, `no worked example on ${gross} CHF`).toBeDefined();
        for (const net of calculatorNets(gross)) {
          expect(amounts(paragraph!).some((n) => close(n, net)), `missing net ~${Math.round(net)}`).toBe(true);
        }
      });

      it(`${locale}/${id}: states the LPP thresholds that apply to any permit`, () => {
        const found = amounts(textOf(locale, id).join('\n'));
        for (const threshold of LPP_THRESHOLDS) expect(found).toContain(threshold);
      });

      it(`${locale}/${id}: recognition is not attributed to MEBEKO`, () => {
        expect(textOf(locale, id).join('\n')).not.toContain('MEBEKO');
      });
    }

    for (const id of IDS) {
      it(`${locale}/${id}: every large CHF amount has a source`, () => {
        const nets = GROSS_EXAMPLES.flatMap(calculatorNets);
        const known = [...LPP_THRESHOLDS, ...ROCA, ...PRIVATE_CLINICS, ...GROSS_EXAMPLES, ...ROUNDED_GAP];
        const unsourced = amounts(textOf(locale, id).join('\n')).filter(
          (n) => !known.includes(n) && !nets.some((net) => close(n, net)),
        );
        expect(unsourced).toEqual([]);
      });
    }
  }
});

describe('nurse and OSS profession landings — same facts', () => {
  it('does not route nursing recognition through MEBEKO nor list a resuscitation foundation as employer', () => {
    expect(PROFESSION_FACTS.infermiere.recognitionAuthority).not.toContain('MEBEKO');
    expect(PROFESSION_FACTS.infermiere.topEmployers).not.toContain('Fondazione Ticino Cuore');
  });

  it('links the Swiss Red Cross page that exists', () => {
    const dead = Object.values(PROFESSION_FACTS).filter((f) =>
      f.recognitionAuthorityUrl.includes('/offerte-della-crs/'),
    );
    expect(dead).toEqual([]);
  });

  it.each([
    ['infermiere', 65_115, 93_503],
    ['oss', 52_963, 80_686],
  ] as const)('%s salary range follows the published scales', (id, lowestStep, highestStep) => {
    const [min, max] = PROFESSION_FACTS[id].typicalSalaryRange;
    expect(Math.abs(min - lowestStep)).toBeLessThan(1_000);
    expect(Math.abs(max - highestStep)).toBeLessThan(1_000);
  });
});
