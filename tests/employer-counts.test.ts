import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { readJobsData } from '../build-plugins/shared/cantonArchivePlan';
import { countEmployers, employerKey, topEmployersByAds } from '../build-plugins/shared/employerCounts';

/** The snapshot reader on an in-memory week: nothing is written to disk. */
function readSnapshot(jobs: readonly object[]) {
  const fs = {
    existsSync: () => true,
    readdirSync: () => ['2026-02.json'],
    readFileSync: () => JSON.stringify({ week: '2026-02', jobs }),
  };
  return readJobsData(fs as unknown as typeof import('node:fs'), path, '/esempio');
}

const ad = (company: string, companyKey = '') => ({ company, companyKey });

describe('employers counted once whatever name their ads carry', () => {
  it('puts the names of one body in a single row, under the name most ads use', () => {
    const ads = [
      ad('Ente Ospedaliero Cantonale (EOC)'), ad('EOC - Ente Ospedaliero Cantonale'),
      ad('EOC - Ente Ospedaliero Cantonale'), ad('EOC - Ente Ospedaliero Cantonale'),
      ad('Clinica Esempio'), ad('Clinica Esempio'),
    ];
    expect(employerKey(ads[0])).toBe(employerKey(ads[1]));
    expect(topEmployersByAds(ads)).toEqual([
      { name: 'EOC - Ente Ospedaliero Cantonale', count: 4 },
      { name: 'Clinica Esempio', count: 2 },
    ]);
    expect(countEmployers(ads)).toBe(2);
  });

  it('keeps different employers apart, leaves nameless ads out and respects the limit', () => {
    const ads = [ad('Alfa Esempio SA'), ad('Beta Esempio SA'), ad('Beta Esempio SA'), ad('  '), {}];
    expect(topEmployersByAds(ads)).toEqual([
      { name: 'Beta Esempio SA', count: 2 },
      { name: 'Alfa Esempio SA', count: 1 },
    ]);
    expect(topEmployersByAds(ads, 1)).toHaveLength(1);
    expect(countEmployers(ads)).toBe(2);
  });
});

describe('employers and ads of a canton in the weekly snapshot', () => {
  const row = (slug: string, employer: string, employerKey: string, city: string, canton?: string) =>
    ({ slug, employer, employerKey, city, canton, role: slug, postedAt: '2026-01-05' });

  it('ranks who hires, not the board or the group feed the ads came from', () => {
    const { cantonEmployers } = readSnapshot([
      row('a', 'Alfa Esempio SA', 'seco-jobroom', 'Lugano', 'TI'),
      row('b', 'Beta Esempio SA', 'seco-jobroom', 'Lugano', 'TI'),
      row('c', 'Gamma Esempio SA', 'gamma-esempio', 'Lugano', 'TI'),
      row('d', 'Gamma Esempio SA', 'gamma-esempio', 'Lugano', 'TI'),
      row('e', 'Delta Esempio SA', 'coop-ticino', 'Bern', 'BE'),
    ]);
    expect(cantonEmployers.get('TI')?.map(({ name, count }) => [name, count])).toEqual([
      ['Gamma Esempio SA', 2], ['Alfa Esempio SA', 1], ['Beta Esempio SA', 1],
    ]);
    expect(cantonEmployers.get('BE')?.map(({ name }) => name)).toEqual(['Delta Esempio SA']);
  });

  it('files an ad from an unknown town under no canton, Ticino included', () => {
    const { cantonJobs, cantonJobCounts, cantonEmployers, counts } = readSnapshot([
      row('lugano', 'Alfa Esempio SA', 'alfa', 'Lugano'),
      row('altrove', 'Beta Esempio SA', 'beta', 'Località Inesistente'),
      row('berna', 'Beta Esempio SA', 'beta', 'Località Inesistente', 'BE'),
      row('in-parole', 'Beta Esempio SA', 'beta', 'Delémont', 'Jura'),
    ]);
    expect(cantonJobs.get('TI')?.map((job) => job.slug)).toEqual(['lugano']);
    expect(cantonJobCounts.get('TI')).toBe(1);
    expect(cantonJobs.get('BE')?.map((job) => job.slug)).toEqual(['berna']);
    expect(cantonJobs.get('JU')?.map((job) => job.slug)).toEqual(['in-parole']);
    expect(cantonEmployers.get('TI')).toHaveLength(1);
    expect(counts.get('beta')).toBe(3);
  });
});
