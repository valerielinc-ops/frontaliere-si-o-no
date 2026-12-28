/**
 * The nursing / OSS / healthcare landings stated that the Swiss second pillar
 * comes with permit B, quoted nets the calculator does not produce, attributed
 * nursing recognition to MEBEKO and printed salary ranges with no source.
 * These checks tie the four locales to the calculator, the statutory LPP
 * thresholds and the published collective-agreement scales.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { NURSING_LANDING_COPY } from '@/build-plugins/nursingLandingsCopy';
import * as payModule from '@/build-plugins/nursingPayFigures';
import { buildProfessionLandingSections } from '@/build-plugins/professionLandingsCopy';
import { scenarioToInputs } from '@/build-plugins/salaryHubScenarios';
import { calculateSimulation } from '@/services/calculationService';
import { PROFESSION_FACTS, type ProfessionId } from '@/build-plugins/professionLandingsData';
import { professionSalarySource } from '@/build-plugins/shared/professionSalarySource';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const IDS = ['nurses', 'oss', 'healthcare-ticino'] as const;



const { PAY_SOURCES } = payModule;

/** Every `{ chf, source }` object exported by the data module. */
function allFigures(value: unknown = payModule): payModule.PayFigure[] {
  if (!value || typeof value !== 'object') return [];
  if ('chf' in value && 'source' in value) return [value as payModule.PayFigure];
  return Object.values(value).flatMap((child) => allFigures(child));
}

const figureValues = () =>
  new Set<number>([
    ...allFigures().map((f) => f.chf),
    ...Object.values(payModule.NET_EXAMPLES).flatMap((example) => Object.values(example)),
    payModule.AUXILIARY_TO_OSS_GAP,
  ]);

const WEEKLY_RETURN =
  /una volta alla settimana|once a week|weekly return|wöchentlich(e|er|en)? (Rückkehr|Heimkehr|zurück)|mindestens wöchentlich|une fois par semaine|retour (au moins )?hebdomadaire/i;
const DAYS_WITHOUT_RETURN = /45 (giorni|days|Tage|Tagen|jours)/;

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

      it(`${locale}/${id}: states the LPP threshold that apply to any permit`, () => {
        const found = amounts(textOf(locale, id).join('\n'));
        expect(found).toContain(payModule.LPP_THRESHOLD.chf);
      });

      it(`${locale}/${id}: recognition is not attributed to MEBEKO`, () => {
        expect(textOf(locale, id).join('\n')).not.toContain('MEBEKO');
      });
    }

    for (const id of IDS) {
      it(`${locale}/${id}: prints only amounts defined, with their source, in nursingPayFigures`, () => {
        const known = figureValues();
        expect(amounts(textOf(locale, id).join('\n')).filter((n) => !known.has(n))).toEqual([]);
      });

      it(`${locale}/${id}: prints the same amounts as the Italian page`, () => {
        const set = (l: (typeof LOCALES)[number]) =>
          [...new Set(amounts(textOf(l, id).join('\n')))].sort((x, y) => x - y);
        expect(set(locale)).toEqual(set('it'));
      });

      it(`${locale}/${id}: weekly return of the permit is never stated without the daily-return tax rule`, () => {
        const bare = textOf(locale, id).filter((t) => WEEKLY_RETURN.test(t) && !DAYS_WITHOUT_RETURN.test(t));
        expect(bare).toEqual([]);
      });
    }

    it(`${locale}: the profession pages keep the same distinction`, () => {
      for (const id of Object.keys(PROFESSION_FACTS) as ProfessionId[]) {
        const paragraphs = buildProfessionLandingSections(locale, id).flatMap((section) => section.paragraphs);
        const bare = paragraphs.filter((t) => WEEKLY_RETURN.test(t) && !DAYS_WITHOUT_RETURN.test(t));
        expect(bare, id).toEqual([]);
      }
    });
  }

  it('types no large CHF amount into the copy: each one comes from the sourced data module', () => {
    const source = readFileSync(resolve(__dirname, '../build-plugins/nursingLandingsCopy.ts'), 'utf-8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    expect(source.match(/(?<![\d.,])(\d{2,3}([.,]|\\u00A0)\d{3}|603[.,]60)(?!\d)/g) ?? []).toEqual([]);
  });

  it('gives document, date and, for scales and premiums, page of every figure', () => {
    for (const figure of allFigures()) {
      const source = PAY_SOURCES[figure.source];
      expect(source.url).toMatch(/^https:\/\//);
      expect(source.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(figure.ref).not.toBe('');
      if (figure.source !== 'lpp') expect(figure.page, figure.ref).toBeGreaterThan(0);
    }
  });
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
    ['infermiere', '86', 'Sanità'],
    ['oss', '87', 'Case di cura e per anziani'],
  ] as const)('%s uses a dated UST sector median, not a profession salary', (id, division, sectorLabel) => {
    const salary = professionSalarySource('it', id);
    expect(PROFESSION_FACTS[id].lseDivision).toBe(division);
    expect(salary.division).toBe(division);
    expect(salary.sectorLabel).toBe(sectorLabel);
    expect(salary.year).toBe(2024);
    expect(salary.sourceUrl).toContain('px-x-0304010000_201');
  });
});
