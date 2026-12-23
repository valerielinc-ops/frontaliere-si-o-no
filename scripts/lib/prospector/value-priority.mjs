const DAY_MS = 86_400_000;

function positiveCount(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value.trim()))) return 0;
  const count = Number(value);
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

function observationTime(value, now) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) && time <= now ? time : null;
}

/** The expansion stage already writes tenant vacancies into vacancyCount.
 * Both inventory signals can describe the same offers, so take their maximum.
 * `unknownCount` is the expected inventory of a candidate nobody has counted.
 * It stays 0 unless the caller declares a neutral value, as TRACE does.
 */
export function vacancyValue(candidate, cantonWeight, now, { unknownCount = 0, sourceWeight = 1 } = {}) {
  const secoObservedAt = observationTime(candidate?.sourceSeenAt?.seco, now);
  const hasSecoProvenance = secoObservedAt !== null
    || (Array.isArray(candidate?.sources) && candidate.sources.includes('seco'));
  const secoCount = hasSecoProvenance ? positiveCount(candidate?.adCount) : 0;
  const vacancies = positiveCount(candidate?.vacancyCount);
  const observedCount = Math.max(secoCount, vacancies);
  const count = observedCount || unknownCount;
  const postedAt = observationTime(candidate?.lastJobPostedAt, now);
  const proxyTimes = [];
  if (observedCount > 0 && secoCount === observedCount) proxyTimes.push(secoObservedAt);
  if (observedCount > 0 && vacancies === observedCount && candidate?.platform) {
    proxyTimes.push(observationTime(candidate.sourceSeenAt?.[`tenant:${candidate.platform}`], now));
  }
  const validProxies = proxyTimes.filter((value) => value !== null);
  const observedAt = postedAt ?? (validProxies.length ? Math.max(...validProxies) : null);
  const ageDays = observedAt === null ? null : (now - observedAt) / DAY_MS;
  const freshness = ageDays === null ? 1 : ageDays <= 7 ? 1.25 : ageDays <= 30 ? 1 : ageDays <= 90 ? 0.75 : 0.5;
  return {
    score: count * cantonWeight * freshness * sourceWeight,
    count,
    countEvidence: observedCount > 0 ? 'observed' : 'unknown',
    cantonWeight,
    freshness,
    freshnessEvidence: postedAt !== null ? 'posted' : observedAt !== null ? 'source_observation' : 'unknown',
    sourceWeight,
  };
}
