/** City level of the job ad breadcrumb: only hubs the build emits. */

import { describe, expect, it } from 'vitest';
import { jobCityCrumb } from '../build-plugins/shared/jobBreadcrumbCity';
import { buildCityHubPath } from '../build-plugins/cityJobsHub';

describe('jobCityCrumb', () => {
  it('links the municipality hub of the job canton', () => {
    expect(jobCityCrumb('de', 'ZH', 'Winterthur, ZH', '/de/jobs-in-zurich/'))
      .toEqual({ name: 'Winterthur', path: '/de/jobs-in-zurich/winterthur/' });
  });

  it('keeps the curated Ticino cities on their own paths', () => {
    expect(jobCityCrumb('it', 'TI', 'Lugano', '/cerca-lavoro-ticino/'))
      .toEqual({ name: 'Lugano', path: buildCityHubPath('it', 'lugano') });
  });

  it('names the town in the language of the page, like the page it leads to', () => {
    const names = (canton: string, location: string) => (['it', 'en', 'de', 'fr'] as const)
      .map((locale) => jobCityCrumb(locale, canton, location, '/x/')?.name);
    expect(names('GE', 'Genève')).toEqual(['Ginevra', 'Geneva', 'Genf', 'Genève']);
    expect(names('ZH', 'Zürich')).toEqual(['Zurigo', 'Zurich', 'Zürich', 'Zurich']);
    expect(jobCityCrumb('it', 'GE', 'Geneva, Switzerland', '/cerca-lavoro-ginevra/'))
      .toEqual({ name: 'Ginevra', path: '/cerca-lavoro-ginevra/geneve/' });
  });

  it('adds no level for a place without a hub in that canton', () => {
    expect(jobCityCrumb('it', 'ZH', 'Milano', '/cerca-lavoro-zurigo/')).toBeNull();
    expect(jobCityCrumb('it', 'ZH', 'Lugano', '/cerca-lavoro-zurigo/')).toBeNull();
    expect(jobCityCrumb('it', 'TI', '', '/cerca-lavoro-ticino/')).toBeNull();
  });
});
