import { describe, expect, it } from 'vitest';

import { countEmployers, employerKey, topEmployersByAds } from '../build-plugins/shared/employerCounts';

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
