import { afterEach, describe, expect, it, vi } from 'vitest';
import { settleVacancyLocations, VacancyLocationError } from '../scripts/lib/vacancy-location-exclusion.mjs';

const valid = { status: 'fulfilled', value: { id: 'synthetic-job' } };
const foreign = { status: 'fulfilled', value: null };
const missing = { status: 'rejected', reason: new VacancyLocationError('synthetic-missing', 'missing') };
const unverifiable = { status: 'rejected', reason: new VacancyLocationError('synthetic-unknown', 'unverifiable') };

afterEach(() => vi.restoreAllMocks());

describe('vacancy location exclusion', () => {
  it.each([4, 5])('excludes one vacancy and keeps %i siblings', (count) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = settleVacancyLocations('example', [valid, missing, ...Array(count - 1).fill(valid)]);
    expect(result.values).toHaveLength(count);
    expect(result.locationExclusions).toEqual({ count: 1, reasons: { 'location-missing': 1 } });
    expect(warn).toHaveBeenCalledWith(
      'CRAWLER_VACANCY_EXCLUDED crawler=example vacancy=synthetic-missing reason=location-missing',
    );
  });

  it('fails above 20%', () => {
    expect(() => settleVacancyLocations('example', [valid, unverifiable, valid, valid]))
      .toThrow(/threshold 20%.*excluded=1\/4, valid=3/);
  });

  it('fails at 20% if every remaining vacancy is outside scope', () => {
    expect(() => settleVacancyLocations('example', [foreign, foreign, missing, foreign, foreign]))
      .toThrow(/threshold 20%.*excluded=1\/5, valid=0/);
  });

  it.each([new Error('fetch failed'), new VacancyLocationError('example', 'conflicts')])(
    'propagates %s', (error) => {
      expect(() => settleVacancyLocations('example', [missing, { status: 'rejected', reason: error }]))
        .toThrow(error);
    },
  );
});
