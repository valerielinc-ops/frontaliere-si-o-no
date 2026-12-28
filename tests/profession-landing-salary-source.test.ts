import { describe, expect, it } from 'vitest';
import { buildProfessionLandingCopy, buildProfessionLandingSections } from '../build-plugins/professionLandingsCopy';
import { clampMetaDescription, META_DESCRIPTION_MAX_CHARS } from '../build-plugins/shared/titleSuffix';
import {
  PROFESSION_FACTS,
  PROFESSION_IDS,
  PROFESSION_LOCALES,
} from '../build-plugins/professionLandingsData';
import { professionSalarySource } from '../build-plugins/shared/professionSalarySource';

describe('profession landing salary provenance', () => {
  it.each(PROFESSION_LOCALES.flatMap((locale) => PROFESSION_IDS.map((id) => [locale, id] as const)))(
    '%s/%s renders the latest dated UST sector median with its source',
    (locale, id) => {
      const salary = professionSalarySource(locale, id);
      const copy = buildProfessionLandingCopy(locale, id);
      const section = buildProfessionLandingSections(locale, id)
        .find((candidate) => candidate.title === copy.sectionHeadings.salary);

      expect(salary.year).toBe(2024);
      expect(salary.sourceUrl).toContain('px-x-0304010000_201');
      expect(salary.sectorLabel.length).toBeGreaterThan(0);
      expect(copy.salaryMedianChf).toBe(salary.chf);
      expect(copy.salaryYear).toBe(salary.year);
      expect(copy.salarySectorLabel).toBe(salary.sectorLabel);
      expect(copy.salarySourceUrl).toBe(salary.sourceUrl);
      expect(section?.paragraphs[0]).toContain(String(salary.year));
      expect(section?.paragraphs[0]).toContain(salary.sourceUrl);
      expect(section?.paragraphs[0]).not.toMatch(/typical salary range|forchetta salariale tipica|typische Lohnspanne|fourchette salariale typique/i);
      for (const liveCount of [0, 1, 19, 999]) {
        expect(buildProfessionLandingCopy(locale, id, { liveCount, fresh30Count: 0 }).description.length)
          .toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
      }
    },
  );

  it('uses sector divisions only where the occupation has a defensible broad industry match', () => {
    expect(professionSalarySource('it', 'infermiere').sectorLabel).toBe('Sanità');
    expect(professionSalarySource('it', 'cuoco').sectorLabel).toBe('Ristorazione');
    expect(professionSalarySource('it', 'operaio').sectorLabel).toBe('tutti i settori');
    expect(PROFESSION_FACTS.operaio.lseDivision).toBeNull();
  });

  it('formats the published NOGA 49 Ticino median with an explicit French group separator', () => {
    const currentMedian = professionSalarySource('fr', 'autista').chf;
    const rendered = buildProfessionLandingCopy('fr', 'autista', {
      liveCount: 19,
      fresh30Count: 0,
    }).description;

    expect(currentMedian).toBe(5_587);
    expect(rendered).toMatch(/5['’\u202f\u00a0 ]587/);
    expect(rendered.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
    expect(clampMetaDescription(rendered, undefined, 'fr')).not.toContain('…');
  });
});
