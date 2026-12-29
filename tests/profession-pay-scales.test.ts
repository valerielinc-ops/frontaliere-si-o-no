import { describe, expect, it } from 'vitest';
import { CLINICS, PAY_SOURCES, ROCA } from '../build-plugins/nursingPayFigures';
import { buildProfessionLandingCopy, buildProfessionLandingSections } from '../build-plugins/professionLandingsCopy';
import { PROFESSION_IDS, PROFESSION_LOCALES, type ProfessionId, type ProfessionLocale } from '../build-plugins/professionLandingsData';
import {
  ELECTRICAL_TRADE_DECREE_URL,
  ELECTRICAL_TRADE_MINIMUMS,
  ELECTRICAL_TRADE_YEARS,
  professionPayScaleParagraphs,
} from '../build-plugins/shared/professionPayScales';
import { withItalianArticle } from '../build-plugins/shared/roleGrammar';

const salarySection = (locale: ProfessionLocale, id: ProfessionId) =>
  buildProfessionLandingSections(locale, id)
    .filter((section) => section.title === buildProfessionLandingCopy(locale, id).sectionHeadings.salary);
/** Four- and five-digit amounts, whatever the thousands separator of the locale. */
const amounts = (text: string) => [...text.matchAll(/CHF (\d[\d'’\u00a0\u202f ]*\d)/g)].map(([, n]) => Number(n.replace(/\D/g, '')));

describe('salary section of the profession pages', () => {
  it('asks the question of the page in every language, once per page', () => {
    for (const locale of PROFESSION_LOCALES) {
      const headings = PROFESSION_IDS.map((id) => {
        expect(salarySection(locale, id), `${locale}/${id}`).toHaveLength(1);
        return buildProfessionLandingCopy(locale, id).sectionHeadings.salary;
      });
      expect(new Set(headings).size).toBe(PROFESSION_IDS.length);
    }
    expect(buildProfessionLandingCopy('it', 'autista').sectionHeadings.salary).toBe('Quanto guadagna un autista in Ticino?');
    expect(buildProfessionLandingCopy('en', 'elettricista').sectionHeadings.salary).toBe('How much does an electrician earn in Ticino?');
    expect(buildProfessionLandingCopy('de', 'ostetrica').sectionHeadings.salary).toBe('Lohn als Hebamme im Tessin');
    expect(buildProfessionLandingCopy('fr', 'elettricista').sectionHeadings.salary).toBe('Salaire d’électricien installateur au Tessin');
  });

  it.each([
    ['autista', 'un autista'], ['ostetrica', 'un’ostetrica'], ['psicologo', 'uno psicologo'], ['saldatore', 'un saldatore'],
    ['scultore', 'uno scultore'], ['zincatore', 'uno zincatore'], ['infermiere', 'un infermiere'], ['ingegnere', 'un ingegnere'],
  ])('gives %s its Italian article', (noun, expected) => {
    expect(withItalianArticle(noun)).toBe(expected);
  });
});

describe('minimum wages of the electrical trade', () => {
  it('covers the four years of the decree in every row and never goes down', () => {
    const { teamLeader, ...steppedRows } = ELECTRICAL_TRADE_MINIMUMS;
    // The decree gives the team leader one amount, with no step for experience.
    expect(teamLeader.start).toEqual([5600, 5700, 5700, 5800]);
    for (const row of Object.values(steppedRows)) {
      for (const step of [row.start, row.experienced]) {
        expect(step).toHaveLength(ELECTRICAL_TRADE_YEARS.length);
        expect([...step].sort((a, b) => a - b)).toEqual([...step]);
      }
      row.start.forEach((amount, i) => expect(row.experienced[i]).toBeGreaterThan(amount));
    }
  });

  it.each([
    ['it', 'Responsabile di team'], ['en', 'Team leader'], ['de', 'Teamleiter'], ['fr', 'Chef de chantier'],
  ] as const)('includes the team leader of the decree (%s)', (locale, category) => {
    const line = (year: number) => professionPayScaleParagraphs(locale, 'elettricista', 'x', year).find((p) => p.startsWith(`**${category}`));
    expect(amounts(line(2026) ?? '')).toEqual([5600, 5700]);
    expect(amounts(line(2027) ?? '')).toEqual([5700]);
  });

  it.each(PROFESSION_LOCALES)('states the amounts of the year with the decree (%s)', (locale) => {
    const text = (year: number) => professionPayScaleParagraphs(locale, 'elettricista', 'x', year).join('\n');
    // A page built in December is read in January: the next year is there when it changes.
    expect(amounts(text(2026))).toEqual([5600, 5700, 4500, 4600, 5000, 5100, 4300, 4400, 4700, 4800, 4300, 4400, 4600, 4700, 4200, 4300, 4500, 4600]);
    expect(amounts(text(2027))).toEqual([5700, 4600, 5100, 4400, 4800, 4400, 4700, 4300, 4600]);
    expect(text(2027)).not.toContain('2028');
    expect(amounts(text(2029))).toEqual([5800, 4700, 5200, 4500, 4900, 4500, 4800, 4400, 4700]);
    expect(text(2026)).toContain(`](${ELECTRICAL_TRADE_DECREE_URL[locale]})`);
    expect(professionPayScaleParagraphs(locale, 'elettricista', 'x', 2030)).toEqual([]);
  });
});

describe('pay scales of the care professions', () => {
  const scales = [
    ['infermiere', ROCA.nurse, CLINICS.nurse], ['oss', ROCA.oss, CLINICS.oss], ['fisioterapista', ROCA.physio, CLINICS.therapist],
  ] as const;

  it.each(PROFESSION_LOCALES)('states both agreements with their documents and dates (%s)', (locale) => {
    for (const [id, homes, clinics] of scales) {
      const text = salarySection(locale, id)[0].paragraphs.join('\n');
      for (const figure of [homes.min, homes.max, clinics.min, clinics.max]) expect(amounts(text)).toContain(figure.chf);
      expect(text).toContain(`](${PAY_SOURCES.roca.url})`);
      expect(text).toContain(`](${PAY_SOURCES.clinics.url})`);
      expect(text).toContain('2025');
      expect(text).toContain('2023');
    }
  });

  it('adds nothing to a profession without a published scale', () => {
    for (const locale of PROFESSION_LOCALES) {
      const withScale = PROFESSION_IDS.filter((id) => professionPayScaleParagraphs(locale, id, 'x', 2026).length > 0);
      expect(withScale.sort()).toEqual(['elettricista', 'fisioterapista', 'infermiere', 'oss']);
    }
  });
});
