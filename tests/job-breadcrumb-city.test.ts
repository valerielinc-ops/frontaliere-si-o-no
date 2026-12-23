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

  it('adds no level for a place without a hub in that canton', () => {
    expect(jobCityCrumb('it', 'ZH', 'Milano', '/cerca-lavoro-zurigo/')).toBeNull();
    expect(jobCityCrumb('it', 'ZH', 'Lugano', '/cerca-lavoro-zurigo/')).toBeNull();
    expect(jobCityCrumb('it', 'TI', '', '/cerca-lavoro-ticino/')).toBeNull();
  });
});
