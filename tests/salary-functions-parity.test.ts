/**
 * Cloud Functions are deployed on their own and carry a copy of the salary
 * engine (functions/src/lib/salaryEstimation.js, used by the interview
 * briefing). The same ad gets the same band there and on the site. One
 * difference is deliberate: a briefing for a negotiation does not lower the
 * figure by the cross-border pay ratio unless asked to.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as site from '../scripts/lib/salary-estimation.mjs';
import * as functions from '../functions/src/lib/salaryEstimation.js';
import {
  formatSalaryInterviewBriefing,
  lookupSalaryBenchmark,
  matchRoleKey,
} from '../functions/src/services/salaryBenchmarkService.js';

const CANTONS = ['TI', 'ZH', 'GE', 'BS', 'GR', 'VD', 'ZG', 'JU'];
const TITLES = [
  'Consulente', 'Junior Consulente', 'Senior Consulente', 'Communications Manager',
  'Responsabile di reparto', 'General Manager', 'Head of Sales', 'Chef de Rang',
  // Training posts: apprenticeships and internships in the site's languages.
  'Lehrstelle als Fachfrau Gesundheit', 'Apprendista elettricista', 'Apprenti employé de commerce',
  'Strategic Projects Intern', 'Hochschulpraktikant/-in', 'Stage in marketing',
];

describe('salary engine of the site and of Cloud Functions', () => {
  it('shares the sector table', () => {
    expect(functions.TICINO_SECTOR_MEDIANS).toEqual(site.TICINO_SECTOR_MEDIANS);
  });

  it('maps every category of the site to the same sector', () => {
    for (const [category, sector] of Object.entries(site.NORMALIZED_CATEGORY_TO_SECTOR)) {
      expect(functions.NORMALIZED_CATEGORY_TO_SECTOR[category], category).toBe(sector);
    }
  });

  it('gives the same band for the same ad', () => {
    const categories = [...Object.keys(site.CATEGORY_TO_SECTOR), 'Amministrazione Pubblica', 'other'];
    const differences: string[] = [];
    for (const category of categories) {
      for (const canton of CANTONS) {
        for (const title of TITLES) {
          const job = { title, category, canton };
          const a = site.estimateSwissSalary(job);
          const b = functions.estimateSwissSalary(job, { applyFrontialieriDiscount: true });
          if (a.minValue !== b.minValue || a.maxValue !== b.maxValue) {
            differences.push(`${canton} ${category} «${title}»: ${a.minValue}-${a.maxValue} / ${b.minValue}-${b.maxValue}`);
          }
        }
      }
    }
    expect(differences.slice(0, 10)).toEqual([]);
  });

  it('files an insurance role under insurance in the interview briefing', () => {
    expect(matchRoleKey('Consulente assicurativo')).toBe('insurance');
  });

  it.each(['training-pay.mjs', 'training-role.mjs'])('carries %s as the site has it', (file) => {
    const read = (dir: string) => readFileSync(resolve(__dirname, '..', dir, file), 'utf8');
    expect(read('functions/src/lib')).toBe(read('scripts/lib'));
  });

  it('briefs an apprentice on the training band, without the negotiation script', () => {
    const benchmark = lookupSalaryBenchmark({ roleTitle: 'Lehrstelle als Fachfrau Gesundheit', canton: 'ZH' });
    expect(benchmark.seniority).toBe('training');
    expect(benchmark.annual.p75).toBeLessThan(30_000);
    expect(benchmark.annual.median).toBeGreaterThanOrEqual(benchmark.annual.p25);
    expect(formatSalaryInterviewBriefing(benchmark, 'Lehrstelle').advice).toContain('posto di formazione');
  });
});
