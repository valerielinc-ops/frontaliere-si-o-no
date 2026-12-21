import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchAllLocalsearchJobs } from '../scripts/lib/localsearch-job-parser.mjs';
import { createVacancyLocationBatch, resolveVacancyCanton } from '../scripts/lib/vacancy-canton.mjs';
import { VacancyLocationError } from '../scripts/lib/vacancy-location-exclusion.mjs';
import { fetchAllVitreaGesundheitJobs } from '../scripts/lib/vitrea-gesundheit-job-parser.mjs';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('resolveVacancyCanton', () => {
  it.each([
    ['Dussnang', 'GR', 'TG'],
    ['Le Brassus', 'GE', 'VD'],
    ['Rickenbach', 'ZH', 'ZH'],
    ['Rickenbach (TG)', 'ZH', 'TG'],
    ['Standortübergreifend', 'BE', 'BE'],
    ['Suisse', 'VD', 'VD'],
  ])('resolves %s with fallback %s to %s', (location, fallbackCanton, expected) => {
    expect(resolveVacancyCanton(location, { fallbackCanton })).toBe(expected);
  });

  it('rejects an ambiguous locality when the fallback canton is incompatible', () => {
    const resolve = () => resolveVacancyCanton('Rickenbach', { fallbackCanton: 'GE' });
    expect(resolve).toThrow(VacancyLocationError);
    expect(resolve).toThrow(expect.objectContaining({ code: 'unverifiable' }));
  });

  it.each([
    ['Couvet', undefined, 'NE'],
    ['2108 Couvet', undefined, 'NE'],
    ['Couvet, Switzerland', undefined, 'NE'],
    ['Couvet, VD', 2108, 'VD'],
    ['Onnens', 1425, 'VD'],
    ['Rickenbach', '9532', 'TG'],
  ])('resolves %s with postal code %s to %s', (location, postalCode, expected) => {
    expect(resolveVacancyCanton(location, { fallbackCanton: null, postalCode })).toBe(expected);
  });

  it.each([
    ['Onnens', undefined],
    ['Onnens', '2108'],
    ['1425 Onnens', '1756'],
    ['Barmelweid', '5017'],
    ['Barmelweid', undefined],
  ])('rejects %s with insufficient or conflicting evidence from postal code %s', (location, postalCode) => {
    expect(() => resolveVacancyCanton(location, { fallbackCanton: null, postalCode }))
      .toThrow(expect.objectContaining({ code: 'unverifiable' }));
  });

  it('counts resolved vacancies even when all are filtered before publication', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const batch = createVacancyLocationBatch('fixture');
    for (let index = 0; index < 5; index++) {
      expect(batch.resolve(`valid-${index}`, () => 'ZH')).toBe('ZH');
    }
    const canton = batch.resolve('ambiguous', () =>
      resolveVacancyCanton('Rickenbach', { fallbackCanton: 'GE' }));
    expect(canton).toBeUndefined();

    const jobs = batch.finish([]);
    expect(jobs).toHaveLength(0);
    expect(jobs).toHaveProperty('locationExclusions.count', 1);
  });

  it('fails the batch when location exclusions exceed 20%', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const batch = createVacancyLocationBatch('fixture');
    batch.resolve('valid-1', () => 'ZH');
    const canton = batch.resolve('vacancy-1', () =>
      resolveVacancyCanton('Rickenbach', { fallbackCanton: 'GE' }));
    expect(canton).toBeUndefined();
    expect(() => batch.finish([])).toThrow(/excluded=1\/2/);
    expect(warn).toHaveBeenCalledWith(
      'CRAWLER_VACANCY_EXCLUDED crawler=fixture vacancy=vacancy-1 reason=location-unverifiable location="Rickenbach"',
    );
  });
});

it('Vitrea publishes the canton of the locality on the onlyfy card', async () => {
  const listing = `
    <a data-testid="job-card" aria-label="Pflegefachperson" href="/de/job/fixture-1">
      <div data-testid="job-more-info">Dussnang | Teilzeit</div>
    </a>`;
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    new Response(String(url).includes('/job/show/') ? '<main></main>' : listing)));

  const jobs = await fetchAllVitreaGesundheitJobs();
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toMatchObject({ location: 'Dussnang', canton: 'TG', addressRegion: 'TG' });
});

it('localsearch corrects Bremgarten and excludes only the ambiguous vacancy', async () => {
  const rows = ['Bremgarten', 'Zürich', 'Winterthur', 'Bern', 'Onnens'].map((city, index) => ({
    title: `Vacancy ${index + 1}`,
    url: `/jobs/fixture-${index + 1}/`,
    locations: [city],
  }));
  const embed = `JBL.embed_v2['jobs'] = ${JSON.stringify(rows)};`;
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    new Response(String(url).includes('/jobs/fixture-') ? '<main></main>' : embed)));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

  const jobs = await fetchAllLocalsearchJobs();
  expect(jobs.map(({ location, canton }) => [location, canton])).toEqual([
    ['Bremgarten', 'AG'], ['Zürich', 'ZH'], ['Winterthur', 'ZH'], ['Bern', 'BE'],
  ]);
  expect(jobs).toHaveProperty('locationExclusions', {
    count: 1,
    reasons: { 'location-unverifiable': 1 },
  });
  expect(warn).toHaveBeenCalledWith(expect.stringMatching(
    /^CRAWLER_VACANCY_EXCLUDED crawler=localsearch vacancy=\S+\/fixture-5\/ reason=location-unverifiable location="Onnens"$/,
  ));
});
