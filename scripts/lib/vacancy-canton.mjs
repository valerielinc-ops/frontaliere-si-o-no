import { inferAnyCanton, swissMunicipalityCantons } from './target-swiss-locations.mjs';
import { settleVacancyLocations, VacancyLocationError } from './vacancy-location-exclusion.mjs';

export function resolveVacancyCanton(location, {
  fallbackCanton,
  inferCanton = inferAnyCanton,
  locality = location,
} = {}) {
  const inferred = inferCanton(location);
  if (inferred) return inferred;

  const candidates = swissMunicipalityCantons(locality, { includeOfficialLocalities: true });
  if (candidates.length === 1) return candidates[0];
  if (candidates.length === 0 || candidates.includes(fallbackCanton)) return fallbackCanton;
  throw new VacancyLocationError(locality, 'unverifiable');
}

/** Bridge for sequential crawlers that build vacancies in a loop. */
export function createVacancyLocationBatch(crawler) {
  const rejected = [];
  return {
    resolve(vacancyId, resolve) {
      try {
        return resolve();
      } catch (error) {
        if (!(error instanceof VacancyLocationError) || error.code !== 'unverifiable') throw error;
        rejected.push({
          status: 'rejected',
          reason: new VacancyLocationError(vacancyId, error.code),
        });
        return undefined;
      }
    },
    finish(jobs) {
      if (!rejected.length) return jobs;
      const { locationExclusions } = settleVacancyLocations(crawler, [
        ...jobs.map(value => ({ status: 'fulfilled', value })),
        ...rejected,
      ]);
      return Object.assign(jobs, { locationExclusions });
    },
  };
}
