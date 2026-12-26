import { describe, expect, it } from 'vitest';

import { jobListUrlParams, parseJobListUrlState, sortJobList } from '../services/jobListUrlState';
import { jobSectorFamily, jobSectorOptions } from '../services/jobSectorFamily';

describe('job list URL state', () => {
  it('round-trips location, date window and sort order', () => {
    const state = { location: 'lugano', dateRange: '7d', sort: 'salary' } as const;
    const params = jobListUrlParams(state) as Record<string, string>;
    expect(parseJobListUrlState(`?${new URLSearchParams(params)}`)).toEqual(state);
  });

  it('writes nothing for the default list and ignores unknown values', () => {
    const defaults = { location: 'all', dateRange: 'all', sort: 'relevance' } as const;
    expect(Object.values(jobListUrlParams(defaults))).toEqual([null, null, null]);
    expect(parseJobListUrlState('?periodo=2y&ordina=random&q=autista')).toEqual(defaults);
  });

  it('sorts highest first, keeps ties and sends missing values last', () => {
    const jobs = [{ id: 'a', v: 0 }, { id: 'b', v: 5 }, { id: 'c', v: 9 }, { id: 'd', v: 5 }];
    expect(sortJobList(jobs, 'salary', (job) => job.v).map((job) => job.id)).toEqual(['c', 'b', 'd', 'a']);
    expect(sortJobList(jobs, 'relevance', (job) => job.v)).toBe(jobs);
  });
});

describe('job sector families', () => {
  it.each([
    ['health', ['Sanità / Ospedali', 'Sanità / Healthcare', 'Sanità', 'Santé / Hôpital', 'Gesundheitswesen / Klinik']],
    ['insurance', ['Assicurazioni', 'assicurazioni', 'Insurance', 'Assicurazioni / Sanità']],
    ['finance', ['Banking', 'Banca / Finanza', 'Fintech / Banca online']],
    ['public', ['Amministrazione Pubblica', 'Pubblica amministrazione', 'Administration publique / Service public']],
    ['tech', ['Tecnologia & IT', 'IT', 'IT / Informatica per la pubblica amministrazione']],
    ['industry', ['Industrial / Sanitary technology (manufacturing)', 'Specialty chemicals (construction & industrial)']],
    ['other', ['Altro', 'portierato - condomini', '']],
  ])('groups %s', (family, sectors) => {
    expect(sectors.map(jobSectorFamily)).toEqual(sectors.map(() => family));
  });

  it('offers one option per family, with a source spelling as value and «Other» last', () => {
    const jobs = ['Altro', 'Altro', 'Altro', 'Sanità / Ospedali', 'Sanità / Ospedali', 'Sanità / Healthcare', 'Banking'].map((sector) => ({ sector }));
    expect(jobSectorOptions(jobs, 'de')).toEqual([
      { family: 'health', value: 'sanità / ospedali', label: 'Gesundheit' },
      { family: 'finance', value: 'banking', label: 'Banken und Finanzen' },
      { family: 'other', value: 'altro', label: 'Andere' },
    ]);
  });
});
