/**
 * Every sector of the estimator stands on the right division of the NOGA
 * nomenclature and on the official figures. Until December 2026 insurance ads
 * were estimated with the wages of real estate (68 instead of 65).
 */
import { describe, expect, it } from 'vitest';
import data from '../data/ustat-rss-ticino.json';
import {
  SECTOR_NOGA_DIVISIONS,
  TICINO_SECTOR_MEDIANS,
  estimateTicinoSalary,
} from '../scripts/lib/salary-estimation.mjs';
import { ensureStructuredSalary } from '../scripts/lib/structured-salary.mjs';
import { deriveSectorMedians } from '../scripts/lib/ustat-sector-medians.mjs';

/** UST, NOGA 2008: the divisions each sector name means. */
const NOMENCLATURE: Record<string, string[]> = {
  IT: ['62', '63'],
  Finance: ['64', '66'],
  Insurance: ['65'],
  Pharma: ['20', '21', '72'],
  MedicalDevices: ['32'],
  Engineering: ['25', '26', '27', '28'],
  Healthcare: ['86', '87', '88'],
  Retail: ['45', '46', '47'],
  Hospitality: ['55', '56'],
  Construction: ['41', '42', '43'],
  Education: ['85'],
  Logistics: ['49', '50', '51', '52', '53', '82'],
  Legal: ['69'],
  Marketing: ['73'],
  Consulting: ['70', '71', '74'],
  Telecom: ['61'],
  Energy: ['35'],
  FoodIndustry: ['10', '11'],
  Manufacturing: ['12', '13', '14', '15', '16', '17', '18', '19', '22', '23', '24', '29', '30', '31', '32', '33'],
  RealEstate: ['68'],
  PersonalServices: ['81', '96'],
};

describe('salary sectors and NOGA divisions', () => {
  it('maps every sector to its divisions', () => {
    expect(Object.fromEntries(Object.entries(SECTOR_NOGA_DIVISIONS).map(([sector, s]) => [sector, s.divisions])))
      .toEqual(NOMENCLATURE);
    // One more row for the ads whose category names no sector.
    expect(Object.keys(TICINO_SECTOR_MEDIANS).sort()).toEqual([...Object.keys(NOMENCLATURE), 'Unclassified'].sort());
  });

  it('keeps the sector table equal to what the official figures give', () => {
    expect(TICINO_SECTOR_MEDIANS).toEqual(deriveSectorMedians(data, SECTOR_NOGA_DIVISIONS));
    for (const row of Object.values(TICINO_SECTOR_MEDIANS)) {
      expect(row.mid).toBeGreaterThanOrEqual(row.junior);
      expect(row.senior).toBeGreaterThanOrEqual(row.mid);
    }
  });

  it('estimates insurance on insurance, not on real estate', () => {
    // Division 65: the Ustat cube withholds it, the federal office publishes it for Ticino.
    expect(data.divisions['65'].medianMonthlyChf).toBeNull();
    expect(TICINO_SECTOR_MEDIANS.Insurance.mid)
      .toBe(Math.round((data.federal.divisions['65'].medianMonthlyChf * 12) / 500) * 500);
    const insurance = estimateTicinoSalary({ title: 'Consulente assicurativo', category: 'insurance' });
    const realEstate = estimateTicinoSalary({ title: 'Consulente immobiliare', category: 'immobiliare' });
    expect(insurance.minValue).not.toBe(realEstate.minValue);
    expect(insurance.maxValue).toBeGreaterThan(realEstate.maxValue);
  });

  it.each([
    // [what the old table had stored for the ad, the ad]
    [46_000, 78_500, { title: 'Junior Software Engineer', category: 'tech' }],
    [53_500, 89_000, { title: 'Sachbearbeiter Versicherung', category: 'insurance' }],
  ])('computes a stored estimate of the old table again, still marked as ours (%i-%i)', (min, max, ad) => {
    const stored = { ...ad, canton: 'TI', salaryMin: min, salaryMax: max, currency: 'CHF', salarySource: 'estimated' };
    const today = estimateTicinoSalary(ad);
    expect(today.minValue).not.toBe(min);
    const { job } = ensureStructuredSalary(stored);
    expect(job).toMatchObject({ salaryMin: today.minValue, salaryMax: today.maxValue, salarySource: 'estimated' });
  });

  it('does not let a limited figure far from the sector ratio set a level', () => {
    // Advertising (73): upper management 11,859 a month, flagged «( )», 1.33 times the ratio.
    expect(data.divisions['73'].byPosition.upperManagement).toEqual({ medianMonthlyChf: 11859, reliability: 'limited' });
    expect(TICINO_SECTOR_MEDIANS.Marketing.senior).toBeLessThan(115_000);
    // Food service (56): managers below the sector median, flagged «( )».
    expect(TICINO_SECTOR_MEDIANS.Hospitality.senior).toBeGreaterThan(TICINO_SECTOR_MEDIANS.Hospitality.mid);
  });

  it.each([
    ['Communications Manager', 'mid'],
    ['Responsabile di reparto', 'mid'],
    ['General Manager', 'senior'],
    ['Senior Marketing Manager', 'senior'],
    ['Head of Communications', 'senior'],
    ['Chef de Rang', 'mid'],
  ])('reads the level of «%s» as %s', (title, level) => {
    expect(estimateTicinoSalary({ title, category: 'marketing' }).level).toBe(level);
  });

  it('keeps a dining-room rank out of management in every language', () => {
    expect(estimateTicinoSalary({ title: 'Chef de Rang', titleByLocale: { en: 'Head Waiter' }, category: 'ristorazione' }).level).toBe('mid');
  });

  it('estimates an ad with no recognised category on the private sector, not on transport', () => {
    expect(estimateTicinoSalary({ title: 'Segretario comunale', category: 'Amministrazione Pubblica' }).sectorName).toBe('Unclassified');
    expect(estimateTicinoSalary({ title: 'Impiegato', category: 'Amministrazione' }).sectorName).toBe('Logistics');
  });
});
