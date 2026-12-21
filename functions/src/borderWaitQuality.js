/** Shared contract for attested border waits. A provider name is diagnostic
 * until the collector has found traffic evidence in that segment's response.
 */
export const BORDER_READING_MAX_AGE_MS = 2 * 60 * 60 * 1000;
export const LIVE_BORDER_TRAFFIC_PROVIDERS = Object.freeze(['tomtom', 'here', 'mapbox']);

export const OFFICIAL_BORDER_TRAFFIC_FIELDS = Object.freeze([
  'officialSources',
  'officialLastUpdate',
  'officialQueueKm',
  'officialQueueMinutes',
  'officialApproachMinutes',
  'officialIncident',
  'officialBulletin',
]);

export function trafficMinutes(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function hasFreshBorderReading(value, nowMs = Date.now()) {
  const date = typeof value?.toDate === 'function' ? value.toDate() : value;
  const observedAt = date instanceof Date ? date.getTime() : typeof date === 'string' ? Date.parse(date) : NaN;
  const age = nowMs - observedAt;
  return age >= 0 && age <= BORDER_READING_MAX_AGE_MS;
}

/** Historical samples are checked for provenance only. Current consumers
 * pass a clock to apply freshness without substituting an invented value.
 */
export function borderWaitSample(reading, nowMs) {
  if (reading?.waitQuality !== 'live' || !LIVE_BORDER_TRAFFIC_PROVIDERS.includes(reading.crossingProvider)) return null;
  if (nowMs !== undefined && !hasFreshBorderReading(reading.lastUpdate, nowMs)) return null;
  const wait = trafficMinutes(reading.waitTimeMinutes);
  if (wait === null) return null;
  const approach = LIVE_BORDER_TRAFFIC_PROVIDERS.includes(reading.approachProvider)
    ? trafficMinutes(reading.approachMinutes)
    : null;
  return { wait, approach, total: approach === null ? null : wait + approach };
}

/** The total includes the approach only if both segments are attested. */
export function attestedWaitMinutes(reading, nowMs) {
  const sample = borderWaitSample(reading, nowMs);
  return sample?.total ?? sample?.wait ?? null;
}

export function borderWaitStatus(minutes) {
  if (minutes === null) return null;
  if (minutes < 5) return 'green';
  return minutes < 15 ? 'yellow' : 'red';
}

export function publicBorderWaitFields(reading, nowMs) {
  const sample = borderWaitSample(reading, nowMs);
  return {
    waitTimeMinutes: sample?.wait ?? null,
    approachMinutes: sample?.approach ?? null,
    totalCrossingMinutes: sample?.total ?? null,
    status: borderWaitStatus(sample?.total ?? sample?.wait ?? null),
    waitQuality: sample ? 'live' : 'unavailable',
  };
}
