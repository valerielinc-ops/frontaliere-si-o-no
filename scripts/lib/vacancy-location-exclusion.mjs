const MAX_LOCATION_EXCLUSION_PERCENT = 20;

export class VacancyLocationError extends Error {
  constructor(vacancyId, code, { sourceLocation = '' } = {}) {
    super(`Detail location is ${code} for vacancy ${vacancyId}`);
    this.vacancyId = vacancyId;
    this.code = code;
    if (sourceLocation) this.sourceLocation = String(sourceLocation);
  }
}

export class VacancyEmploymentTypeError extends Error {
  constructor(vacancyId) {
    super(`Ambiguous employment type for vacancy ${vacancyId}`);
    this.vacancyId = vacancyId;
  }
}

/** A fulfilled null represents a vacancy already ruled out by the source. */
export function settleVacancyLocations(crawler, settled) {
  const values = [];
  const reasons = {};
  const locationReasons = {};
  const excludedVacancyUrls = [];
  let locationCount = 0;
  let count = 0;
  let valid = 0;
  for (const result of settled) {
    if (result.status === 'fulfilled') {
      values.push(result.value);
      if (result.value != null) valid++;
      continue;
    }
    const error = result.reason;
    let reason;
    if (error instanceof VacancyLocationError && ['missing', 'unverifiable'].includes(error.code)) {
      reason = `location-${error.code}`;
      locationReasons[reason] = (locationReasons[reason] || 0) + 1;
      locationCount++;
    } else if (error instanceof VacancyEmploymentTypeError) {
      reason = 'employment-type-ambiguous';
    } else {
      throw error;
    }
    const location = error.sourceLocation ? ` location=${JSON.stringify(error.sourceLocation)}` : '';
    console.warn(`CRAWLER_VACANCY_EXCLUDED crawler=${crawler} vacancy=${error.vacancyId} reason=${reason}${location}`);
    reasons[reason] = (reasons[reason] || 0) + 1;
    if (result.url) excludedVacancyUrls.push(result.url);
    count++;
  }

  // Existing authoritative empty snapshots (all fulfilled as null) remain valid.
  if (!settled.length || (count > 0
      && (valid === 0 || count * 100 > settled.length * MAX_LOCATION_EXCLUSION_PERCENT))) {
    throw new Error(
      `${crawler}: ${count === locationCount ? 'location' : 'vacancy'} exclusion limit (threshold ${MAX_LOCATION_EXCLUSION_PERCENT}%, at least one valid vacancy required): `
      + `excluded=${count}/${settled.length}, valid=${valid}`,
    );
  }
  return { values, locationExclusions: { count: locationCount, reasons: locationReasons }, vacancyExclusions: { count, reasons }, excludedVacancyUrls };
}
