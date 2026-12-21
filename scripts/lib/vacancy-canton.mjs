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
  throw new VacancyLocationError(locality, 'unverifiable', { sourceLocation: location });
}

/** Bridge for sequential crawlers that build vacancies in a loop. */
export function createVacancyLocationBatch(crawler) {
  const settled = [];
  let hasExclusions = false;
  return {
    resolve(vacancyId, resolve) {
      try {
        const value = resolve();
        settled.push({ status: 'fulfilled', value });
        return value;
      } catch (error) {
        if (!(error instanceof VacancyLocationError) || error.code !== 'unverifiable') throw error;
        hasExclusions = true;
        settled.push({
          status: 'rejected',
          reason: new VacancyLocationError(vacancyId, error.code, { sourceLocation: error.sourceLocation }),
        });
        return undefined;
      }
    },
    finish(jobs) {
      if (!hasExclusions) return jobs;
      // Publication filters and deduplication do not change the evaluated lot.
      const { locationExclusions } = settleVacancyLocations(crawler, settled);
      return Object.assign(jobs, { locationExclusions });
    },
  };
}
