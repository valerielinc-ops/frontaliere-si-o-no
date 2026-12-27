/**
 * A town the municipality list does not have («Turgi») must not take the canton
 * of the employer's headquarters.
 */
import { describe, expect, it } from 'vitest';
import { inferCantonFromJobEvidence } from '../scripts/lib/canton-evidence.mjs';
import { applyCompanyDefaults } from '../scripts/lib/dedicated-crawler-common.mjs';
import { resolveUnqualifiedSwissLocalityCanton } from '../scripts/lib/swiss-locality-directory.mjs';
import { sanitizeLocalityForRegion } from '../build-plugins/shared/jobPostingSchema';

describe('a postal locality that is not a municipality', () => {
  it('takes its canton from the official directory, over the headquarters stamp', () => {
    expect(inferCantonFromJobEvidence({ cityText: 'Turgi', locationText: 'Turgi, Switzerland', crawlerCanton: 'TI' })).toBe('AG');
    const job = applyCompanyDefaults({
      companyKey: 'hitachi-energy', location: 'Turgi, Switzerland', addressLocality: 'Turgi', canton: '',
    });
    expect(job.addressRegion).toBe('AG');
    expect(job.streetAddress).toBeFalsy();
  });

  // Listed alone in one canton, but also as «… b. Bern» or «… b. Zug»: a bare
  // name is not enough to move a job.
  it.each(['Muri', 'Wohlen', 'Oberwil', 'Wangen'])('leaves «%s» undecided', (locality) => {
    expect(resolveUnqualifiedSwissLocalityCanton(locality)).toBe('');
  });
});

describe('the shared locality sanitizer', () => {
  it.each([
    ['Turgi', 'AG', 'Turgi'],
    ['Emmenbrücke', 'LU', 'Emmenbrücke'],
    ['Rotkreuz', 'ZG', 'Rotkreuz'],
    ['Pfäffikon', 'SZ', 'Pfäffikon'],
    ['Pfäffikon', 'ZH', 'Pfäffikon'],
    ['Seewen', 'SZ', 'Seewen'],
    ['Buchs', 'AG', 'Buchs'],
    ['Buchs', 'ZH', 'Buchs'],
    ['Reinach', 'AG', 'Reinach'],
    ['Brugg', 'BE', 'Brugg'],
    ['Biel', 'BE', 'Biel/Bienne'],
    ['Oberwil', 'ZG', 'Oberwil b. Zug'],
  ])('keeps the official locality «%s» for canton %s', (locality, canton, expected) => {
    expect(sanitizeLocalityForRegion(locality, canton)).toBe(expected);
  });

  it('rejects a municipality that belongs to another canton', () => {
    expect(sanitizeLocalityForRegion('Bellinzona', 'BE')).toBe('');
    expect(sanitizeLocalityForRegion('Allschwil', 'ZH')).toBe('');
    expect(sanitizeLocalityForRegion('Turgi', 'TI')).toBe('');
  });

  it.each([
    ['Ticino', 'TI', 'Bellinzona'],
    ['Kulm', 'AG', 'Aarau'],
    ['Kulm, Aargau', 'AG', 'Aarau'],
    ['Region Aargau', 'AG', 'Aarau'],
    ['Toggenburg', 'SG', 'St. Gallen'],
    ['Furttal', 'ZH', 'Zürich'],
    ['ZH', 'ZH', 'Zürich'],
    ['Obwalden', 'OW', 'Sarnen'],
    ['Sankt Gallen', 'SG', 'St. Gallen'],
    ['Neuenburg', 'NE', 'Neuchâtel'],
    ['Uri', 'UR', 'Altdorf'],
    ['VS-Valais', 'VS', 'Sion'],
  ])('uses the canton capital for regional label «%s»', (locality, canton, expected) => {
    expect(sanitizeLocalityForRegion(locality, canton)).toBe(expected);
  });

  it.each([
    ['Serfontana', 'TI', 'Morbio Inferiore'],
    ['St-Maurice', 'VS', 'Saint-Maurice'],
    ['Domat', 'GR', 'Domat/Ems'],
    ['Hirslanden Corporate Office', 'ZH', 'Opfikon'],
  ])('maps the exact locality label «%s» to its municipality', (locality, canton, expected) => {
    expect(sanitizeLocalityForRegion(locality, canton)).toBe(expected);
  });
});
