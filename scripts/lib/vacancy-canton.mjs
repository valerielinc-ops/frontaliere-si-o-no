import POSTAL_DATA from '../../data/swiss-locality-postal-codes.json' with { type: 'json' };
import { ALL_CANTON_CODES } from './crawler-location-config.mjs';
import { inferAnyCanton, normalizeSwissTargetLocationText, swissMunicipalityCantons } from './target-swiss-locations.mjs';
import { settleVacancyLocations, VacancyLocationError } from './vacancy-location-exclusion.mjs';

export function resolveVacancyCanton(location, {
  fallbackCanton,
  inferCanton = inferAnyCanton,
  locality = location,
  postalCode,
} = {}) {
  const inferred = inferCanton(location);
  if (inferred) return inferred;

  // Keep the existing inference and exact, unambiguous locality matches.
  const candidates = swissMunicipalityCantons(locality, { includeOfficialLocalities: true });
  if (candidates.length === 1) return candidates[0];

  const sourcePostal = String(location || '').trim().match(/^(\d{4})\s+(.+)$/);
  const localityPostal = String(locality || '').trim().match(/^(\d{4})\s+(.+)$/);
  const localityName = localityPostal?.[2] ?? String(locality || '');
  const postalName = localityName.replace(/,\s*(?:ch|switzerland|schweiz|suisse|svizzera)\s*$/i, '').trim();
  const postalKey = normalizeSwissTargetLocationText(postalName)
    .replace(/\b(?:sankt|saint)\b/g, 'st').replace(/\bbei\b/g, 'b');
  const postalLocality = Object.hasOwn(POSTAL_DATA.crossCantonLocalities, postalKey)
    ? POSTAL_DATA.crossCantonLocalities[postalKey]
    : undefined;

  const sourceCodes = new Set([String(postalCode ?? '').trim(), sourcePostal?.[1], localityPostal?.[1]].filter(Boolean));
  if (postalLocality) {
    const [code] = sourceCodes;
    const pair = sourceCodes.size === 1 ? postalLocality.byPostalCode[code]
      : sourceCodes.size === 0 && postalLocality.singlePostalLocality
        ? Object.values(postalLocality.byPostalCode)[0] : undefined;
    if (pair && ALL_CANTON_CODES.includes(pair.canton)
      && (pair.addressShare === undefined || pair.addressShare >= POSTAL_DATA.minimumDominantShare)) {
      return pair.canton;
    }
  } else if (localityPostal) {
    const postalCandidates = swissMunicipalityCantons(postalName, { includeOfficialLocalities: true });
    if (postalCandidates.length === 1) return postalCandidates[0];
    if (postalCandidates.length > 1 && !postalCandidates.includes(fallbackCanton)) {
      throw new VacancyLocationError(postalName, 'unverifiable', { sourceLocation: location });
    }
  }

  if (candidates.includes(fallbackCanton) && (!postalLocality || sourceCodes.size === 0)) return fallbackCanton;
  if (candidates.length === 0 && (!postalLocality || (postalName !== localityName && sourceCodes.size === 0))) {
    return fallbackCanton;
  }
  throw new VacancyLocationError(localityName, 'unverifiable', { sourceLocation: location });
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
