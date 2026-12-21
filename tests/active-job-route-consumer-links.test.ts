import { describe, expect, it } from 'vitest';
import { buildFeaturedJobUrl as professionUrl, type FeaturedJob } from '../build-plugins/professionJobsAggregate';
import { buildCareerFeaturedJobUrl, type CareerFeaturedJob } from '../build-plugins/careerJobsAggregate';
import { buildFeaturedJobUrl as cityUrl, type CityFeaturedJob } from '../build-plugins/cityJobsAggregate';
import { buildFeaturedJobUrl as nursingUrl } from '../build-plugins/nursingJobsAggregate';
import type { ProfessionLocale } from '../build-plugins/professionLandingsData';

const baseJob: FeaturedJob = {
  id: 'route-consumer-job', title: 'Registered nurse', titleByLocale: {},
  company: 'Example hospital', companyKey: null, companyDomain: null,
  city: 'Zürich', addressLocality: 'Zürich', canton: 'ZH', contract: null,
  salaryMin: null, salaryMax: null, postedDate: new Date(Date.now() - 86_400_000).toISOString(), daysAgo: 1,
  slug: 'master-job-route', slugByLocale: {}, employmentType: null, url: null,
};

const paths = {
  en: '/en/find-jobs-ticino/master-job-route/',
  de: '/de/jobs-im-tessin/master-job-route/',
  fr: '/fr/trouver-emploi-tessin/master-job-route/',
} as const;

describe('active job card route consumers', () => {
  it.each(Object.keys(paths) as Array<keyof typeof paths>)(
    'uses the emitted master fallback for missing or blank %s slug', (locale) => {
      const candidates: Array<Partial<Record<ProfessionLocale, string>>> = [
        {},
        { [locale]: '   ' },
      ];
      for (const slugByLocale of candidates) {
        const job = { ...baseJob, slugByLocale };
        const careerJob: CareerFeaturedJob = job;
        const cityJob: CityFeaturedJob = { ...job, isCantonalFallback: false };
        expect(professionUrl(job, locale)).toBe(paths[locale]);
        expect(buildCareerFeaturedJobUrl(careerJob, locale)).toBe(paths[locale]);
        expect(cityUrl(cityJob, locale)).toBe(paths[locale]);
        expect(nursingUrl(job, locale)).toBe(paths[locale]);
      }
    },
  );
});
