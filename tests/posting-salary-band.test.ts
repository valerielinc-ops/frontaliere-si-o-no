import { describe, expect, it } from 'vitest';

import { statedYearlySalaryBand } from '../scripts/lib/posting-salary-band.mjs';
import { ensureStructuredSalary } from '../scripts/lib/structured-salary.mjs';

describe('statedYearlySalaryBand', () => {
  it.each([
    ['Lohnband\n80\'000 - 100\'000 CHF\nPotenzial (2-3 Jahre)\nbis 4\'000 CHF', 80000, 100000],
    ['Das Jahressalär für diese Funktion liegt je nach Erfahrung zwischen Fr. 85’228.– und Fr. 113’882.– (100%).', 85228, 113882],
    ['Jahreslohn CHF 70\'081 – 95\'700 (100 %, je nach Erfahrung)', 70081, 95700],
    ['The base salary range for this position is between CHF 128,000 and CHF 192,000 for a full-time role.', 128000, 192000],
  ])('reads the labelled yearly band: %s', (text, min, max) => {
    expect(statedYearlySalaryBand(text)).toEqual({ min, max });
  });

  it.each([
    ['no figure', 'Lohnband\nIndividuelle Vereinbarung\nPotenzial (2-3 Jahre)'],
    ['a benefit', 'Kinderbetreuung bis max. CHF 4\'800 pro Jahr, Lehrjahr CHF 1\'040.'],
    ['a capital requirement', 'Sie bringen CHF 125\'000 bis 145\'000 Kapital ein.'],
    ['monthly pay', 'Jahreslohn: CHF 52\'000 - 60\'000 pro Monat'],
    ['one bound only', 'Jahreslohn von rund CHF 52\'000 (inkl. 13. Monatslohn)'],
    ['two bands', 'Lohnband 70\'000 - 80\'000 CHF. Senior: Lohnband 90\'000 - 100\'000 CHF'],
    ['implausible bounds', 'Lohnband 40\'000 - 120\'000 CHF'],
  ])('reads nothing from %s', (_case, text) => {
    expect(statedYearlySalaryBand(text)).toBeNull();
  });
});

describe('ensureStructuredSalary with a stated band', () => {
  const posting = {
    title: 'Servicetechniker Elektromechanik',
    category: 'engineering',
    canton: 'ZH',
    description: 'Servicetechnik\nLohnband\n80\'000 - 100\'000 CHF\n',
  };

  it('shows the posting\'s band instead of the estimate, and keeps it on the next pass', () => {
    const estimate = ensureStructuredSalary({ ...posting, description: '' }).job;
    const persisted = ensureStructuredSalary({ ...estimate, description: posting.description }).job;

    for (const job of [ensureStructuredSalary(posting).job, persisted, ensureStructuredSalary(persisted).job]) {
      expect(job).toMatchObject({ salaryMin: 80000, salaryMax: 100000, salarySource: 'reported' });
      expect(job.baseSalary.value).toMatchObject({ minValue: 80000, maxValue: 100000 });
    }
  });

  it('never replaces a salary the source structured', () => {
    const job = ensureStructuredSalary({ ...posting, salaryMin: 91000, salaryMax: 99000 }).job;
    expect(job).toMatchObject({ salaryMin: 91000, salaryMax: 99000 });
  });
});
