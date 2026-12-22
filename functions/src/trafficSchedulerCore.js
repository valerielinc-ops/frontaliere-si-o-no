/**
 * Traffic Scheduler Core
 *
 * Called by the traffic-scheduler.yml GitHub Actions workflow, whose scheduled
 * dispatch is owned by Cloud Scheduler.
 *
 * For each active border crossing the job:
 * 1. Queries a live routing provider for:
 * - Approach traffic: ~500 m before the crossing on the Italian side
 * - Crossing delay: crossing point → Swiss checkpoint (~1 km north)
 * 2. Persists the snapshot to Firestore:
 * - trafficCurrent/{slug} → latest state (overwrite)
 * - trafficHistory/{slug}/snapshots/{snapshotId} → append-only historical record
 */

import {
 applicationDefault,
 getApp,
 getApps,
 initializeApp,
} from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { slugifyCrossingName, BORDER_CROSSINGS } from './borderCrossingsData.js';
import { remainingCollectionSlots, routedCrossingAllowance, selectRoutedCrossings } from './lib/trafficRoutingPace.js';
import { borderWaitStatus, trafficMinutes } from './borderWaitQuality.js';
import {
  TRAFFIC_PROVIDER_SPECS,
  TRANSIENT_RESERVATION_REASONS,
  buildTrafficProviderChain,
  classifyProviderError,
  estimateWebcamWait,
  getTrafficSegmentTravelTimes,
  isRetryableReservationError,
  isTransientProviderRefusal,
  providerBudgetExhaustedError,
  readTrafficProviderUsage,
  reserveTrafficProviderRequest,
} from './trafficProviderMesh.js';

// Re-export so callers that previously imported from this module keep working.
export { slugifyCrossingName, BORDER_CROSSINGS };

const preflightCrossing = Symbol('preflightCrossing');
const TOMTOM_CALCULATE_ROUTE_URL = 'https://api.tomtom.com/routing/1/calculateRoute';
const HERE_ROUTER_URL = 'https://router.hereapi.com/v8/routes';
const TT_FLOW_URL = 'https://api.tomtom.com/traffic/services/4/flowSegmentData/relative0';
const TRAFFIC_PROVIDER_TIMEOUT_MS = (() => {
 const raw = process.env.TRAFFIC_PROVIDER_TIMEOUT_MS;
 if (raw === undefined || raw === null || String(raw).trim() === '') return 15_000;
 const value = Number(raw);
 if (!Number.isFinite(value) || value <= 0) return 15_000;
 return Math.min(Math.floor(value), 120_000);
})();
// HERE "Time Aware Routing" has a paid meter after its free allowance. The
// per-request guard in trafficProviderMesh.js now reserves each transaction
// immediately before fetch, with both daily and monthly ceilings.
const WEBCAM_QUEUE_MIN_WAIT_MIN = 8;
const WEBCAM_CLEAR_HIGH_WAIT_MIN = 30;
const WEBCAM_CLEAR_APPROACH_MAX_MIN = 5;
const WEBCAM_CLEAR_FALLBACK_WAIT_MIN = 4;
// Minimum congestionScore at which a good-visibility webcam is trusted to
// drive a PRIMARY wait estimate (no live routing). Below this we treat the
// road as effectively clear and report 0 — see estimateWaitFromCongestion.
const WEBCAM_PRIMARY_MIN_SCORE = 0.4;

/**
 * Coarse, conservative mapping from a webcam congestion score (0..1) to an
 * estimated border wait in minutes. Used ONLY as a PRIMARY fallback when no
 * live routing datum exists for a crossing (both provider segments failed, or
 * no provider/collection is configured for it). When live routing data IS
 * available the routing estimate wins and the webcam only sanity-adjusts it via
 * applyWebcamTrafficSanity — this function NEVER overrides a successful provider
 * estimate.
 *
 * A camera cannot measure exact minutes: image variance is only a rough proxy
 * for "how many vehicles sit in the road zone". The mapping is therefore a
 * documented, monotonic step function with a hard 30-minute cap. It is an
 * UNVALIDATED heuristic — see the PR `## Non implementato` revert-trigger.
 *
 * Breakpoints (monotonic, non-decreasing):
 *   null / non-finite / < 0.40 → 0   (no usable signal / road effectively clear)
 *   0.40 – < 0.60              → 8   (light queue forming; aligns with WEBCAM_QUEUE_MIN_WAIT_MIN)
 *   0.60 – < 0.80              → 15  (moderate congestion)
 *   0.80 – < 0.95              → 22  (heavy congestion)
 *   ≥ 0.95                     → 30  (cap — saturated frame, treat as severe)
 *
 * @param {number|null|undefined} congestionScore - 0..1 from webcam CV, or null
 * @returns {number} estimated wait in whole minutes (0..30)
 */
export function estimateWaitFromCongestion(congestionScore) {
 if (congestionScore == null || !Number.isFinite(congestionScore)) return 0;
 if (congestionScore < WEBCAM_PRIMARY_MIN_SCORE) return 0;
 if (congestionScore < 0.60) return 8;
 if (congestionScore < 0.80) return 15;
 if (congestionScore < 0.95) return 22;
 return 30;
}

/**
 * Pick the live-routing provider by preference order.
 *
 * TomTom is preferred over HERE (#2180): HERE has a smaller free allowance for
 * traffic-aware routing, while each provider is now guarded by its own atomic
 * Firestore quota ledger. The chain can therefore use TomTom first and rotate
 * to other providers while each one remains below its configured safe cap.
 *
 * @returns {string | null}
 */
export function resolveTrafficProvider({
 hereApiKey,
 tomtomApiKey,
 mapboxAccessToken,
 geoapifyApiKey,
 graphhopperApiKey,
 openrouteserviceApiKey,
 stadiaApiKey,
 }) {
 if (tomtomApiKey) return 'tomtom';
 if (hereApiKey) return 'here';
 if (mapboxAccessToken) return 'mapbox';
 if (geoapifyApiKey) return 'geoapify';
 if (openrouteserviceApiKey) return 'openrouteservice';
 if (graphhopperApiKey) return 'graphhopper';
 if (stadiaApiKey) return 'stadia';
 return null;
}

/**
 * Detects a TomTom account-level billing failure (HTTP 403, error code
 * "InsufficientFunds" — the account has run out of prepaid credits) as
 * opposed to a transient/per-request routing error. Unlike a timeout or a
 * single bad route, this failure is account-wide: every subsequent call for
 * the rest of the billing period fails identically (#4743: 135/141 crossings
 * failed with this exact error in one run).
 *
 * @param {string} [message]
 * @returns {boolean}
 */
export function isTomTomAccountExhausted(message = '') {
 return /InsufficientFunds/i.test(message);
}

/**
 * Calls the TomTom Routing API for one origin→destination pair.
 * Returns the no-traffic and live-traffic travel times in seconds.
 *
 * @param {number} originLat
 * @param {number} originLng
 * @param {number} destLat
 * @param {number} destLng
 * @param {string} apiKey
 * @returns {Promise<{durationNormalSec: number, durationTrafficSec: number}>}
 */
export async function getTomTomRouteTravelTimes(originLat, originLng, destLat, destLng, apiKey, options = {}) {
 await reserveRequestIfNeeded(options, 'tomtom', 'route');
 const routePlanningLocations = `${originLat},${originLng}:${destLat},${destLng}`;
 const params = new URLSearchParams({
 key: apiKey,
 traffic: 'true',
 travelMode: 'car',
 routeType: 'fastest',
 routeRepresentation: 'summaryOnly', // 'none' requires computeBestOrder=true
 computeTravelTimeFor: 'all',
 departAt: new Date().toISOString(),
 });

 const url = `${TOMTOM_CALCULATE_ROUTE_URL}/${routePlanningLocations}/json?${params.toString()}`;
 const response = await fetch(url, { signal: AbortSignal.timeout(TRAFFIC_PROVIDER_TIMEOUT_MS) });
 if (!response.ok) {
 let errorBody = '';
 try { errorBody = await response.text(); } catch { /* ignore */ }
 throw new Error(`TomTom Routing HTTP ${response.status}: ${errorBody.slice(0, 300)}`);
 }

 const data = await response.json();
 const summary = data?.routes?.[0]?.summary;
 if (!summary) {
 throw new Error('TomTom Routing API: NO_ROUTE_SUMMARY');
 }

 const explicitDelay = trafficMinutes(summary.trafficDelayInSeconds);
 const liveTime = trafficMinutes(summary.liveTrafficIncidentsTravelTimeInSeconds);
 const freeFlow = trafficMinutes(summary.noTrafficTravelTimeInSeconds);
 const routeTime = trafficMinutes(summary.travelTimeInSeconds);
 const durationTrafficSec = explicitDelay === null ? liveTime ?? routeTime : routeTime;
 const durationNormalSec = explicitDelay === null
  ? freeFlow ?? durationTrafficSec
  : Math.max(durationTrafficSec - explicitDelay, 0);

 if (durationTrafficSec === null || durationNormalSec === null) {
 throw new Error('TomTom Routing API: INVALID_TRAVEL_TIMES');
 }

 return {
  durationNormalSec,
  durationTrafficSec,
  hasTrafficEvidence: explicitDelay !== null || (liveTime !== null && freeFlow !== null),
 };
}

/**
 * Calls HERE Maps Routing API v8 for one origin→destination pair.
 * Returns baseDuration (free-flow) and duration (with traffic) in seconds.
 *
 * @param {number} originLat
 * @param {number} originLng
 * @param {number} destLat
 * @param {number} destLng
 * @param {string} apiKey
 * @returns {Promise<{durationNormalSec: number, durationTrafficSec: number}>}
 */
export async function getHereMapsRouteTravelTimes(originLat, originLng, destLat, destLng, apiKey, options = {}) {
 await reserveRequestIfNeeded(options, 'here');
 const params = new URLSearchParams({
 apikey: apiKey,
 origin: `${originLat},${originLng}`,
 destination: `${destLat},${destLng}`,
 transportMode: 'car',
 return: 'summary,typicalDuration',
 departureTime: new Date().toISOString(),
 });
 const res = await fetch(`${HERE_ROUTER_URL}?${params}`, {
 signal: AbortSignal.timeout(TRAFFIC_PROVIDER_TIMEOUT_MS),
 });
 if (!res.ok) {
 const body = await res.text().catch(() => '');
 throw new Error(`HERE HTTP ${res.status}: ${body.slice(0, 200)}`);
 }
 const data = await res.json();
 const summary = data?.routes?.[0]?.sections?.[0]?.summary;
 if (!summary) throw new Error('HERE: NO_ROUTE_SUMMARY');
 const duration = trafficMinutes(summary.duration);
 const typical = trafficMinutes(summary.typicalDuration);
 const baseline = trafficMinutes(summary.baseDuration);
 return {
 durationNormalSec: baseline,
 durationTrafficSec: duration,
 hasTrafficEvidence: baseline !== null && duration !== null && typical !== null && duration !== typical,
 };
}

/**
 * Calls TomTom Traffic Flow API for a given point.
 * Returns speed ratio (currentSpeed/freeFlowSpeed): 1.0 = free, 0.0 = standstill.
 * Uses the tile-based endpoint. Flow requests have their own monthly guard,
 * separate from TomTom Routing, so a routing cap cannot hide flow usage.
 *
 * @param {number} lat
 * @param {number} lng
 * @param {string} apiKey
 * @returns {Promise<{ratio: number, confidence: number, currentSpeed: number, freeFlowSpeed: number}>}
 */
export async function getTomTomFlowSegmentData(lat, lng, apiKey, options = {}) {
 await reserveRequestIfNeeded(options, 'tomtom', 'flow');
 const url = `${TT_FLOW_URL}/16/json?key=${apiKey}&point=${lat},${lng}&unit=KMPH`;
 const res = await fetch(url, { signal: AbortSignal.timeout(TRAFFIC_PROVIDER_TIMEOUT_MS) });
 if (!res.ok) throw new Error(`TomTom Flow HTTP ${res.status}`);
 const d = await res.json();
 const seg = d?.flowSegmentData;
 if (!seg) throw new Error('TomTom Flow: NO_SEGMENT');
 return {
 ratio: seg.currentSpeed / seg.freeFlowSpeed,
 confidence: seg.confidence,
 currentSpeed: seg.currentSpeed,
 freeFlowSpeed: seg.freeFlowSpeed,
 };
}

async function getSegmentTravelTimes(originLat, originLng, destLat, destLng, options) {
 const provider = options.providerOverride ?? resolveTrafficProvider(options);
 if (provider === 'here') {
 return getHereMapsRouteTravelTimes(originLat, originLng, destLat, destLng, options.hereApiKey, options);
 }
 if (provider === 'tomtom') {
 return getTomTomRouteTravelTimes(originLat, originLng, destLat, destLng, options.tomtomApiKey, options);
 }
 if (provider) {
  return getTrafficSegmentTravelTimes(provider, originLat, originLng, destLat, destLng, options);
 }
 throw new Error('No live traffic provider configured');
}

export function applyWebcamTrafficSanity(waitTimeMinutes, approachMinutes, webcam, crossingName = 'crossing') {
 if (!webcam || webcam.visibility !== 'good') return waitTimeMinutes;

 if (webcam.queueDetected && waitTimeMinutes < WEBCAM_QUEUE_MIN_WAIT_MIN) {
 console.log(`📷 Webcam signal for ${crossingName}: queueDetected=true, estimate ${WEBCAM_QUEUE_MIN_WAIT_MIN} min`);
 return WEBCAM_QUEUE_MIN_WAIT_MIN;
 }

 if (
 !webcam.queueDetected &&
 waitTimeMinutes >= WEBCAM_CLEAR_HIGH_WAIT_MIN &&
 approachMinutes !== null &&
 approachMinutes <= WEBCAM_CLEAR_APPROACH_MAX_MIN
 ) {
 console.warn(
 `📷 Webcam sanity filter for ${crossingName}: provider=${waitTimeMinutes} min, ` +
 `approach=${approachMinutes} min, clear webcam estimate ${WEBCAM_CLEAR_FALLBACK_WAIT_MIN} min`,
 );
 return WEBCAM_CLEAR_FALLBACK_WAIT_MIN;
 }

 return waitTimeMinutes;
}

function providerIdFromEntry(entry) {
 return typeof entry === 'string' ? entry : entry?.id;
}

async function reserveRequestIfNeeded(options, providerId, operation = 'route') {
 const reserveRequest = options?.providerRuntime?.reserveRequest;
 if (typeof reserveRequest !== 'function') return;
 const result = await reserveRequest(providerId, operation);
 if (result === false || result?.allowed === false) {
 const error = providerBudgetExhaustedError(
  providerId,
  result?.budget,
  result?.period,
  result?.reason ?? 'quota',
 );
 error.retryAfterMs = result?.retryAfterMs;
 throw error;
 }
}

function finiteNonNegative(value) {
 return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

// Official-signal payloads predate the strict webcam baseline contract and
// may arrive from the open-data adapters as numeric strings. Keep that
// compatibility local to the official path without allowing empty strings or
// other sentinels to become zero.
function legacyOfficialNonNegative(value) {
 const normalized = typeof value === 'string'
  ? value.trim() === '' ? null : Number(value)
  : value;
 return finiteNonNegative(normalized);
}

const WEBCAM_BASELINE_PROVIDER_IDS = new Set(['tomtom', 'here']);

/**
 * Pair per-feed CV measurements with the crossing-segment provider wait.
 *
 * This is shadow-only evidence: it is produced after the provider request that
 * already powers the traffic snapshot, and it explicitly records zero
 * incremental paid requests. No aggregate fallback is allowed here because a
 * single max score cannot identify which feed produced it.
 */
export function buildWebcamBaselineObservations({
 crossingName,
 provider,
 providerWaitMinutes,
 webcam,
 observedAt,
}) {
 const wait = finiteNonNegative(providerWaitMinutes);
 if (!WEBCAM_BASELINE_PROVIDER_IDS.has(provider) || wait === null) return [];
 if (typeof observedAt !== 'string' || !Number.isFinite(Date.parse(observedAt))) return [];
 if (!Array.isArray(webcam?.feedObservations)) return [];

 return webcam.feedObservations
  .filter((feed) => {
   const score = finiteNonNegative(feed?.congestionScore);
   const vehicles = finiteNonNegative(feed?.vehicleCount);
   return feed?.visibility === 'good'
    && typeof feed?.feedKey === 'string'
    && feed.feedKey.trim().length > 0
    && score !== null
    && score >= 0
    && score <= 1
    && vehicles !== null;
  })
  .map((feed) => ({
   crossingName,
   provider,
   providerWaitMinutes: wait,
   feedKey: feed.feedKey,
   vehicleCount: feed.vehicleCount,
   congestionScore: feed.congestionScore,
   queueDetected: feed.queueDetected === true,
   observedAt,
   // The route and webcam observations share this collector run; no extra
   // provider request is made for the benchmark row.
   incrementalPaidRequests: 0,
  }));
}

function officialSignalForCrossing(options, crossing) {
 const signals = options.officialSignals;
 if (!signals) return null;
 const slug = slugifyCrossingName(crossing.name);
 const signal = signals instanceof Map ? signals.get(slug) : signals[slug];
 return signal && typeof signal === 'object' ? signal : null;
}

function officialTrafficFields(signal) {
 if (!signal) return {};
 const sources = Array.isArray(signal.sourceIds)
  ? signal.sourceIds.filter(Boolean).join(',')
  : typeof signal.sourceId === 'string' ? signal.sourceId : '';
 const queueMinutes = legacyOfficialNonNegative(signal.queueMinutes ?? signal.officialQueueMinutes);
 const approachMinutes = legacyOfficialNonNegative(signal.approachMinutes ?? signal.officialApproachMinutes);
 const queueKm = legacyOfficialNonNegative(signal.queueKm);
 return {
  ...(sources ? { officialSources: sources } : {}),
  ...(signal.updatedAt ? { officialLastUpdate: String(signal.updatedAt) } : {}),
  ...(queueMinutes === null ? {} : { officialQueueMinutes: queueMinutes }),
  ...(approachMinutes === null ? {} : { officialApproachMinutes: approachMinutes }),
  ...(queueKm === null ? {} : { officialQueueKm: queueKm }),
  ...(signal.incident === true ? { officialIncident: true } : {}),
  ...(typeof signal.bulletinText === 'string' ? { officialBulletin: signal.bulletinText.slice(0, 500) } : {}),
 };
}

function measuredSegmentDelay(result) {
 if (result.status !== 'fulfilled' || result.value.hasTrafficEvidence !== true) return null;
 const { durationNormalSec, durationTrafficSec } = result.value;
 if (trafficMinutes(durationNormalSec) === null || trafficMinutes(durationTrafficSec) === null) return null;
 return Math.max(0, Math.round((durationTrafficSec - durationNormalSec) / 60));
}

async function getSegmentWithProviderFallback(originLat, originLng, destLat, destLng, options, providerChain) {
 let lastError = null;
 for (const entry of providerChain) {
  const providerId = providerIdFromEntry(entry);
  if (!providerId || options.providerRuntime?.disabled?.has(providerId)) continue;
  try {
   if (options.providerRuntime?.ensureProvider) {
    const allowed = await options.providerRuntime.ensureProvider(providerId);
    if (!allowed) continue;
   }
   const value = await getSegmentTravelTimes(
    originLat,
    originLng,
    destLat,
    destLng,
    { ...options, providerOverride: providerId },
   );
   return { ...value, provider: providerId };
  } catch (error) {
   lastError = error;
   const kind = classifyProviderError(error);
   // A quota/auth failure is account-wide for this run. Transient/data errors
   // still rotate for this segment, but the provider may serve the next one.
   // A budget error whose reason is transient (contention on the reservation
   // counter, per-provider minimum interval) is in the second group, not the
   // first: the allowance is untouched and the next segment may reserve fine.
   const transient = isTransientProviderRefusal(error);
   if (!transient && (kind === 'quota' || kind === 'auth' || error?.code === 'TRAFFIC_PROVIDER_BUDGET_EXHAUSTED')) {
    options.providerRuntime?.disabled?.add(providerId);
   }
   console.warn(
    `⚠️ ${providerId} failed for one traffic segment (${transient ? `${kind}/transient` : kind}) — rotating fallback: ${error?.message ?? error}`,
   );
  }
 }
 // Reaching here with no lastError means every provider was SKIPPED, not tried:
 // the run-wide disabled set already covered the whole chain. Name it, or the
 // log says only that nothing was available and hides which provider died.
 if (!lastError) {
  const banned = [...(options.providerRuntime?.disabled ?? [])].join(', ') || 'none';
  throw new Error(`No live traffic provider available (all providers disabled for this run: ${banned})`);
 }
 throw lastError;
}

function isRoutingPoint(point) {
 return Array.isArray(point) && point.length === 2
  && Number.isFinite(point[0]) && Math.abs(point[0]) <= 180
  && Number.isFinite(point[1]) && Math.abs(point[1]) <= 90;
}

function routingDirection(measurementAt) {
 const hour = measurementAt instanceof Date ? measurementAt.getUTCHours() : NaN;
 if (!Number.isFinite(hour)) return null;
 return hour < 12 ? 'toSwitzerland' : 'fromSwitzerland';
}

// The V4 dataset stores points in GeoJSON order; providers take lat, lon.
function resolveRoutingSegments(crossing, options) {
 const { lat, lng } = crossing;
 const record = options.routingGeometries?.get(slugifyCrossingName(crossing.name));
 const direction = routingDirection(options.routingMeasurementAt);
 const route = record?.status === 'verified' && direction ? record[direction] : null;
 if (route && [route.origin, route.border, route.destination].every(isRoutingPoint)) {
  const [originLon, originLat] = route.origin;
  const [borderLon, borderLat] = route.border;
  const [destinationLon, destinationLat] = route.destination;
  return {
   crossing: [borderLat, borderLon, destinationLat, destinationLon],
   approach: [originLat, originLon, borderLat, borderLon],
   border: [borderLat, borderLon],
   source: 'verified',
  };
 }
 return {
  crossing: [lat, lng, lat + 0.01, lng],
  approach: [lat - 0.0045, lng, lat, lng],
  border: [lat, lng],
  source: 'provisionalOffset',
 };
}

/**
 * Fetches traffic from the approach to the border and from the border
 * to the destination, with a provisional offset for uncovered crossings.
 *
 * @param {{ name: string, lat: number, lng: number }} crossing
 * @param {{ [key: string]: any }} options
 */
export async function fetchCrossingTraffic(crossing, options = {}) {
 const provider = options.providerOverride ?? resolveTrafficProvider(options);
 const providerChain = options.providerChain;

 if (!provider && !providerChain?.length) {
 throw new Error('No live traffic provider configured');
 }

 const segments = resolveRoutingSegments(crossing, options);
 if (options.routingGeometryCounts) options.routingGeometryCounts[segments.source]++;

 const segmentFetcher = providerChain?.length
  ? (originLat, originLng, destLat, destLng) => getSegmentWithProviderFallback(
   originLat,
   originLng,
   destLat,
   destLng,
   options,
   providerChain,
  )
  : (originLat, originLng, destLat, destLng) => getSegmentTravelTimes(
   originLat,
   originLng,
   destLat,
   destLng,
   options,
  ).then((value) => ({ ...value, provider }));

 // Select the crossing provider before starting the approach request. If a
 // traffic-aware provider fails and fallback selects a static router, a
 // parallel approach request would spend a second static-provider route for
 // the same crossing even though it cannot provide a traffic delay.
 const preflight = options[preflightCrossing];
 // A transient probe refusal can leave a higher-priority provider eligible.
 const firstEligibleProvider = preflight && providerChain.find(
  ({ id }) => !options.providerRuntime.disabled.has(id),
 );
 // A crossing paced out of this run spends no routing request at all and
 // publishes the same `unavailable` record as a crossing nobody could measure.
 const [crossingResult] = options.routingPaced
  ? [{ status: 'skipped' }]
  : await Promise.allSettled([
   preflight
    && preflight.value.provider === firstEligibleProvider?.id
    && segments.crossing.every((coordinate, index) => coordinate === preflight.segment[index])
    ? preflight.value
    : segmentFetcher(...segments.crossing),
  ]);
 const selectedCrossingProvider = crossingResult.status === 'fulfilled'
  ? crossingResult.value.provider
  : null;
 const selectedProviderIsTrafficAware = crossingResult.status === 'fulfilled'
  ? providerChain?.length
   ? TRAFFIC_PROVIDER_SPECS[selectedCrossingProvider]?.trafficAware === true
   : TRAFFIC_PROVIDER_SPECS[selectedCrossingProvider]?.trafficAware ?? true
  : false;
 const shouldFetchApproach = crossingResult.status === 'rejected' || selectedProviderIsTrafficAware;
 const approachResult = shouldFetchApproach
  ? (await Promise.allSettled([segmentFetcher(...segments.approach)]))[0]
  : { status: 'skipped' };

 const waitTimeMinutes = measuredSegmentDelay(crossingResult);
 const approachMinutes = measuredSegmentDelay(approachResult);

 if (crossingResult.status === 'rejected') {
 console.warn(`⚠️ Crossing segment failed for ${crossing.name}: ${crossingResult.reason?.message}`);
 }
 if (approachResult.status === 'rejected') {
  console.warn(`⚠️ Approach segment failed for ${crossing.name}: ${approachResult.reason?.message}`);
 }

 const observedProviders = new Set(
  [crossingResult, approachResult]
   .filter((result) => result.status === 'fulfilled')
   .map((result) => result.value.provider)
   .filter(Boolean),
 );

 // TomTom Flow sanity check: if road speed is <30% of free flow but routing says 0 min,
 // record a possible missed queue without converting a speed ratio into minutes.
 let flowDiagnostic = null;
 if (((options.enableTomTomFlow ?? !providerChain) || provider === 'tomtom')
  && selectedCrossingProvider === 'tomtom'
  && options.tomtomApiKey
  && waitTimeMinutes !== null
  && waitTimeMinutes < 5) {
 try {
 const flow = await getTomTomFlowSegmentData(...segments.border, options.tomtomApiKey, options);
 if (flow.ratio < 0.3 && flow.confidence > 0.5) {
 flowDiagnostic = { ratio: flow.ratio, confidence: flow.confidence };
 console.log(`🚦 Flow queue signal for ${crossing.name}: ratio=${flow.ratio.toFixed(2)}, confidence=${flow.confidence}`);
 }
 } catch (flowErr) {
 // Flow check is best-effort — never block on it
 console.warn(`⚠️ TomTom Flow check failed for ${crossing.name}: ${flowErr.message}`);
 }
 }

 const signal = officialSignalForCrossing(options, crossing);
 const hasLiveData = waitTimeMinutes !== null;

 // Source of the wait estimate. `provider` while live routing data exists; flips
 // to 'webcam' below when the webcam becomes the PRIMARY datum (no live routing).
 let source = observedProviders.size === 1
  ? [...observedProviders][0]
  : observedProviders.size > 1
   ? 'traffic-mesh'
   : options.routingPaced ? null : provider;

 // A camera can corroborate an attested route or provide an estimate when
 // routing cannot measure the wait. Keep the latter distinct from live data.
 let webcam = null;
 const webcamObservedAt = new Date().toISOString();
 if (options.enableWebcam) {
  try {
   const { analyzeWebcamForCrossing } = await import('../../scripts/analyze-webcam-frame.mjs');
   webcam = await analyzeWebcamForCrossing(slugifyCrossingName(crossing.name));
  } catch (webcamErr) {
   console.warn(`⚠️ Webcam analysis skipped for ${crossing.name}: ${webcamErr.message}`);
  }
 }

 const webcamBaselineObservations = buildWebcamBaselineObservations({
  crossingName: crossing.name,
  provider: crossingResult.status === 'fulfilled' ? crossingResult.value.provider : null,
  providerWaitMinutes: waitTimeMinutes,
  webcam,
  observedAt: webcamObservedAt,
 });

 let webcamEstimateMinutes = null;
 let webcamDiagnostic = null;
 if (hasLiveData) {
  const estimateMinutes = applyWebcamTrafficSanity(waitTimeMinutes, approachMinutes, webcam, crossing.name);
  if (estimateMinutes !== waitTimeMinutes) webcamDiagnostic = { estimateMinutes, queueDetected: webcam?.queueDetected === true };
 } else if (webcam && webcam.visibility === 'good') {
  const calibratedEstimate = estimateWebcamWait(
   webcam.congestionScore,
   options.webcamWaitCalibration,
  );
  webcamEstimateMinutes = calibratedEstimate.status === 'estimated'
   ? calibratedEstimate.waitTimeMinutes
   : estimateWaitFromCongestion(webcam.congestionScore);
  source = signal ? 'official+webcam' : 'webcam';
 } else if (signal) {
  source = 'official';
 } else if (crossingResult.status === 'rejected' && approachResult.status === 'rejected') {
  throw new Error(`Both segments failed for ${crossing.name}: ${crossingResult.reason?.message}`);
 }

 const totalCrossingMinutes = approachMinutes === null || waitTimeMinutes === null ? null : waitTimeMinutes + approachMinutes;
 const result = {
  crossingName: crossing.name,
  waitTimeMinutes,
  approachMinutes,
  totalCrossingMinutes,
  status: borderWaitStatus(totalCrossingMinutes ?? waitTimeMinutes),
  source,
  crossingProvider: selectedCrossingProvider,
  approachProvider: approachResult.status === 'fulfilled' ? approachResult.value.provider : null,
  waitQuality: hasLiveData ? 'live' : 'unavailable',
  ...(webcamEstimateMinutes === null ? {} : { webcamEstimateMinutes }),
  ...(flowDiagnostic ? { flowDiagnostic } : {}),
  ...(webcamDiagnostic ? { webcamDiagnostic } : {}),
  ...officialTrafficFields(signal),
 };
 if (signal) result.dataQuality = hasLiveData ? 'live+official' : 'official';
 if (webcamBaselineObservations.length > 0) {
  result.webcamBaselineObservations = webcamBaselineObservations;
 }
 return result;
}

// ─── Firebase Admin init ──────────────────────────────────────

export function ensureAdminApp() {
 if (!getApps().length) {
 initializeApp({ credential: applicationDefault() });
 }
 return getApp();
}

// ─── Legacy HERE budget helpers ─────────────────────────────────

/**
 * Pure budget-decision logic (no I/O — unit-testable).
 *
 * Given the persisted `{ storedMonth, storedCount }`, the current `month`, the
 * number of calls this run wants, and the monthly `budget`, decides whether the
 * run may proceed and what the new running count should be. A month change
 * resets the count to 0. The reservation is rejected when it would push the
 * month total *over* the budget (`>`), so a run that lands exactly on the budget
 * is still allowed.
 *
 * @param {{ storedMonth?: string, storedCount?: number, month: string, callsThisRun: number, budget: number }} input
 * @returns {{ allowed: boolean, count: number }}
 */
export function computeHereBudgetDecision({ storedMonth, storedCount, month, callsThisRun, budget }) {
 const current = storedMonth === month ? Number(storedCount || 0) : 0;
 if (current + callsThisRun > budget) {
 return { allowed: false, count: current };
 }
 return { allowed: true, count: current + callsThisRun };
}

/**
 * Backward-compatible wrapper for callers outside the scheduler. Production
 * collection uses the per-request guard in trafficProviderMesh.js instead.
 *
 * Returns `{ allowed, count, month }`. When `allowed` is false the caller MUST
 * NOT issue HERE requests this run — the free-tier budget is exhausted. The
 * reservation is conservative (counts attempted calls, not billed ones) so we
 * always land *under* the real HERE meter.
 *
 * @param {number} callsThisRun
 * @returns {Promise<{ allowed: boolean, count: number, month: string }>}
 */
export async function reserveHereTransactionBudget(callsThisRun) {
 const reservation = await reserveTrafficProviderRequest('here', 'route', callsThisRun);
 const monthly = reservation.periods?.find((item) => item.period.length === 7);
 return {
  ...reservation,
  count: monthly?.count ?? 0,
  month: monthly?.period,
 };
}

/**
 * Share of crossings that may fail before a run is not worth publishing.
 *
 * ONE definition for two decisions that must never diverge: whether the
 * partial snapshot reaches Firestore, and whether `scripts/collect-traffic.mjs`
 * exits non-zero. The collector imports it instead of keeping its own `0.5`.
 */
export const MAX_CROSSING_FAILURE_RATE = 0.5;

/**
 * Whether a run's yield is good enough to become the published snapshot.
 * A run that collected nothing is never publishable, whatever `errors` says —
 * that also covers the provider-mesh-exhausted path, which reports
 * `{ collected: 0, errors: 0 }` and would otherwise read as a clean success.
 *
 * @param {number} collected crossings with usable data
 * @param {number} errors crossings with none
 */
export function runIsPublishable(collected, errors) {
 if (!(collected > 0)) return false;
 if (!(errors > 0)) return true;
 return errors / (collected + errors) <= MAX_CROSSING_FAILURE_RATE;
}

/**
 * The ONLY place a collection run writes its results to Firestore.
 *
 * Both collection paths — provider mesh and webcam-only — route through here
 * so the publishability rule cannot hold on one and not the other. It held
 * only on the mesh when this guard was written twice, and the webcam path is
 * the one the scheduled workflow actually falls back to (`ENABLE_WEBCAM_ANALYSIS: '1'`),
 * so the gap sat exactly where it mattered most. A third caller now inherits
 * the rule instead of having to remember it.
 *
 * @param {Array<object>} results crossings with usable data
 * @param {number} errors crossings with none
 * @param {string} label collection path, for the operator-facing log line
 * @param {number} [paced] records written without asking any router: they are
 *   neither a success nor a failure of the providers
 * @returns {Promise<boolean>} whether the snapshot was written
 */
async function persistIfPublishable(results, errors, label, onBatchCommitted, paced = 0) {
 if (results.length === 0) return false;
 if (!runIsPublishable(results.length - paced, errors)) {
  console.error(
   `⛔ ${label}: ${results.length} crossings collected but NOT persisted — `
   + `${errors}/${results.length + errors} failed, over the ${(MAX_CROSSING_FAILURE_RATE * 100).toFixed(1)}% ceiling. `
   + 'trafficCurrent keeps its previous, uniformly-aged snapshot: wholly stale is honest, mixed is not.',
  );
  return false;
 }
 await saveTrafficToFirestore(results, onBatchCommitted);
 return true;
}

function createProviderMeshRuntime(providerChain) {
 const disabled = new Set();
 let tomTomFlowQuotaExhausted = false;
 const RATE_LIMIT_WAIT_BUDGET_MS = 45_000;
 const reserveRequest = async (providerId, operation = 'route') => {
  if (disabled.has(providerId)) return { allowed: false, reason: 'disabled' };
  const isTomTomFlow = providerId === 'tomtom' && operation === 'flow';
  if (isTomTomFlow && tomTomFlowQuotaExhausted) return { allowed: false, reason: 'quota' };
  const rateWaitStartedAt = Date.now();
  while (true) {
   try {
    const reservation = await reserveTrafficProviderRequest(providerId, operation);
    if (!reservation?.allowed) {
     const reason = reservation.reason ?? 'quota';
     if (reason === 'rate-limit') {
      const retryAfterMs = Number(reservation.retryAfterMs);
      const elapsedMs = Date.now() - rateWaitStartedAt;
      if (Number.isFinite(retryAfterMs) && retryAfterMs > 0
       && elapsedMs + retryAfterMs <= RATE_LIMIT_WAIT_BUDGET_MS) {
       await new Promise((resolve) => setTimeout(resolve, retryAfterMs));
       continue;
      }
     }
     // TomTom Flow is supplementary and has its own allowance. Its quota
     // must not disable otherwise usable TomTom routing.
     if (isTomTomFlow && reason === 'quota') {
      tomTomFlowQuotaExhausted = true;
      return reservation;
     }
     if (!TRANSIENT_RESERVATION_REASONS.includes(reason)) disabled.add(providerId);
     console.warn(
      `🛑 ${providerId}/${operation} quota guard blocked the request (${reason}) — rotating provider`,
     );
    }
    return reservation;
   } catch (error) {
    // A failed quota transaction cannot prove that a paid request is safe, so
    // THIS request always fails closed. Whether the PROVIDER survives depends
    // on why the transaction failed, and the two cases are opposites:
    //   - retryable (contention on the single per-provider counter, Firestore
    //     unavailable): keep the provider eligible. Banning it here is what
    //     collapsed the mesh on 2026-09-18.
    //   - permanent (permission denied, bad configuration): every remaining
    //     segment would fail identically, so disable and rotate once instead of
    //     re-hitting the same fault 280 times.
    const retryable = isRetryableReservationError(error);
    if (!retryable) disabled.add(providerId);
    console.warn(
     `🛑 ${providerId}/${operation} quota check failed `
     + `(${retryable ? 'retryable — next segment may reserve' : 'permanent — provider disabled'}): ${error.message}`,
    );
    return { allowed: false, reason: retryable ? 'quota-check-failed' : 'quota-check-permanent' };
   }
  }
 };

 const ensureProvider = async (providerId) => !disabled.has(providerId);
 return { providerChain, disabled, reservations: new Map(), ensureProvider, reserveRequest };
}

async function runTrafficCollectionWithProviderMesh(options, providerChain) {
 // Every actual route/flow request is reserved immediately before fetch. This
 // is stricter than reserving a guessed whole-run upper bound: fallback calls,
 // preflight calls and concurrent segment calls all consume the same atomic
 // provider quota document.
 const runtime = createProviderMeshRuntime(providerChain);
 const probe = resolveRoutingSegments(BORDER_CROSSINGS[0], options);
 let selectedProvider = null;
 let crossingMeasurement = null;

 // Probe in preference order. This catches account-wide 401/403/429 states
 // before the large batch, while per-segment rotation below still handles a
 // limit reached during the run.
 for (const spec of providerChain) {
  const providerId = spec.id;
  if (!(await runtime.ensureProvider(providerId))) continue;
  try {
   const value = await getSegmentTravelTimes(
    ...probe.crossing,
    { ...options, providerRuntime: runtime, providerOverride: providerId },
   );
   selectedProvider = providerId;
   if (measuredSegmentDelay({ status: 'fulfilled', value }) !== null) {
    crossingMeasurement = { segment: probe.crossing, value: { ...value, provider: providerId } };
   }
   break;
  } catch (error) {
   // Same rule as the per-segment rotation: a transient reservation refusal
   // must not cost the provider the whole run before it has served anything.
   if (!isTransientProviderRefusal(error)) runtime.disabled.add(providerId);
   console.warn(`🛑 ${providerId} preflight failed (${classifyProviderError(error)}) — rotating provider: ${error?.message ?? error}`);
  }
 }

 if (!selectedProvider) {
  if (options.enableWebcam) {
   console.warn('📷 Provider mesh exhausted — falling back to webcam-only collection');
   return runWebcamOnlyCollection(options);
  }
  const onlyProvider = providerChain.length === 1 ? providerChain[0]?.id : null;
  const skipped = onlyProvider === 'here'
   ? 'here-budget'
   : 'traffic-provider-mesh-exhausted';
  return { collected: 0, errors: 0, skipped };
 }

 const selectedSpec = TRAFFIC_PROVIDER_SPECS[selectedProvider];
 const routingGeometryCounts = options.routingGeometries ? { verified: 0, provisionalOffset: 0 } : null;
 const effectiveOptions = {
  ...options,
  providerChain,
  providerRuntime: runtime,
  routingGeometryCounts,
  enableTomTomFlow: selectedProvider === 'tomtom',
 };
 console.log(`🚦 Starting traffic collection for ${BORDER_CROSSINGS.length} crossings via ${selectedProvider} (provider mesh)…`);

 // Spread the month's TomTom allowance over the slots that are left instead of
 // measuring every crossing until the counter stops the whole map.
 let routedNames = null;
 if (selectedProvider === 'tomtom') {
  const now = options.routingMeasurementAt instanceof Date ? options.routingMeasurementAt : new Date();
  const usage = await readTrafficProviderUsage('tomtom', 'route', now);
  if (usage) {
   const allowance = routedCrossingAllowance({ ...usage, now });
   if (allowance < BORDER_CROSSINGS.length) {
    routedNames = selectRoutedCrossings(BORDER_CROSSINGS, allowance, remainingCollectionSlots(now));
    console.log(`⏳ TomTom pacing: ${routedNames.size}/${BORDER_CROSSINGS.length} crossings routed this run `
     + `(${usage.used}/${usage.budget} requests used this month)`);
   }
  }
 }

 const results = [];
 let errors = 0;
 const batchSize = selectedSpec?.batchSize ?? 5;
 const batchDelayMs = selectedSpec?.batchDelayMs ?? 250;
 for (let i = 0; i < BORDER_CROSSINGS.length; i += batchSize) {
  const chunk = BORDER_CROSSINGS.slice(i, i + batchSize);
  const settled = await Promise.allSettled(chunk.map((crossing, index) => fetchCrossingTraffic(
   crossing,
   routedNames && !routedNames.has(crossing.name)
    ? { ...effectiveOptions, routingPaced: true }
    : i === 0 && index === 0 && crossingMeasurement
     ? { ...effectiveOptions, [preflightCrossing]: crossingMeasurement }
     : effectiveOptions,
  )));
  for (let j = 0; j < settled.length; j++) {
   const result = settled[j];
   if (result.status === 'fulfilled') results.push(result.value);
   else {
    console.error(`❌ ${chunk[j].name}: ${result.reason?.message}`);
    errors++;
   }
  }
  if (i + batchSize < BORDER_CROSSINGS.length) {
   await new Promise((resolve) => setTimeout(resolve, batchDelayMs));
  }
 }

 if (routingGeometryCounts) {
  const direction = routingDirection(options.routingMeasurementAt);
  console.log('🧭 Traffic request geometry:', JSON.stringify({
   measurementStartedAt: direction ? options.routingMeasurementAt.toISOString() : null,
   direction,
   datasetAt: options.routingGeometryDatasetAt ?? null,
   preflight: probe.source,
   crossings: routingGeometryCounts,
  }));
 }
 const paced = routedNames ? results.filter((result) => !routedNames.has(result.crossingName)).length : 0;
 const persisted = await persistIfPublishable(results, errors, 'provider-mesh', options.onBatchCommitted, paced);
 console.log(
  `✅ Provider-mesh collection done – ${results.length}/${BORDER_CROSSINGS.length} crossings OK, `
  + `${errors} crossings with no usable data`,
 );
 return { collected: results.length, errors, persisted, paced };
}

/**
 * Collect through one quota-guarded mesh for every configured provider.
 * Every real request is reserved by the provider runtime immediately before
 * fetch; direct adapter callers can still opt into the same guard by passing
 * `providerRuntime` in their options.
 */
export async function runTrafficCollection(options = {}) {
 const enableWebcam = !!options.enableWebcam;
 console.log(`📷 Webcam analysis: ${enableWebcam ? 'enabled' : 'disabled'}`);
 const providerChain = buildTrafficProviderChain(options);
 if (!providerChain.length) {
  if (enableWebcam) {
   console.warn('⚠️ No routing API key set — falling back to webcam-only collection');
   return runWebcamOnlyCollection(options);
  }
  console.warn('⚠️ No routing provider configured — skipping traffic collection');
  return { collected: 0, errors: 0, skipped: 'no-provider' };
 }
 return runTrafficCollectionWithProviderMesh(options, providerChain);
}

// ─── Firestore persistence ─────────────────────────────────────

/**
 * Writes a batch of crossing results to Firestore.
 *
 * Collections written:
 * - trafficCurrent/{slug} → latest state (overwrite)
 * - trafficHistory/{slug}/snapshots/{snapshotId} → historical append-only
 */
export async function saveTrafficToFirestore(crossingResults, onBatchCommitted) {
 ensureAdminApp();
 const db = getFirestore();
 const now = Timestamp.now();
 // Use the current timestamp (ms) as a chronologically sortable document ID.
 const snapshotId = Date.now().toString();

 const nowDate = new Date();
 const hour = nowDate.getHours();
 const dayOfWeek = nowDate.getDay();

 // Firestore batches are limited to 500 operations; each crossing = 2 writes.
 // Two writes per crossing remain well within Firestore's 500-operation batch
 // limit for the current crossing catalog.
 const batch = db.batch();
 const slugs = [];

 for (const result of crossingResults) {
 const slug = slugifyCrossingName(result.crossingName);
 if (onBatchCommitted) slugs.push(slug);
 const { webcamBaselineObservations, webcamDiagnostic, flowDiagnostic, ...publishedResult } = result;
 const docData = {
 ...publishedResult,
  lastUpdate: now,
  hour,
  dayOfWeek,
 };

 // Current state – overwrite on every run
 const currentRef = db.collection('trafficCurrent').doc(slug);
 batch.set(currentRef, docData);

  // Historical snapshot – append only
  const historyRef = db
 .collection('trafficHistory')
 .doc(slug)
 .collection('snapshots')
 .doc(snapshotId);
 // Keep the raw pair in the append-only operational history, not in the
 // current public document. The daily mirror only aggregates wait minutes,
 // so this shadow evidence never changes the public snapshot shape.
 batch.set(historyRef, {
  ...docData,
  ...(webcamBaselineObservations?.length ? { webcamBaselineObservations } : {}),
  ...(webcamDiagnostic ? { webcamDiagnostic } : {}),
  ...(flowDiagnostic ? { flowDiagnostic } : {}),
 });
 }

 const writes = await batch.commit();
 if (onBatchCommitted) {
  // Each current write immediately precedes its history write in the batch.
  const writeTimes = new Map(slugs.map((slug, index) => [slug, writes?.[index * 2]?.writeTime]));
  onBatchCommitted({ lastUpdate: now.toDate().toISOString(), writeTimes });
 }
 console.log(`✅ Saved traffic snapshot for ${crossingResults.length} crossings (snapshotId=${snapshotId})`);
}

// ─── Webcam-only collection (no routing provider available) ────

function buildWebcamCrossingResult(crossing, estimateMinutes, signal) {
 const webcamUsed = estimateMinutes !== null;
 return {
  crossingName: crossing.name,
  waitTimeMinutes: null,
  approachMinutes: null,
  totalCrossingMinutes: null,
  status: null,
  waitQuality: 'unavailable',
  source: signal ? (webcamUsed ? 'official+webcam' : 'official') : 'webcam',
  ...(signal ? { dataQuality: webcamUsed ? 'official+webcam' : 'official' } : {}),
  ...(webcamUsed ? { webcamEstimateMinutes: estimateMinutes } : {}),
  ...officialTrafficFields(signal),
 };
}

/** Persist camera estimates and official notices separately from attested waits. */
export async function runWebcamOnlyCollection(options = {}) {
 let analyzeWebcamForCrossing;
 try {
 ({ analyzeWebcamForCrossing } = await import('../../scripts/analyze-webcam-frame.mjs'));
 } catch (err) {
 console.warn(`⚠️ Webcam module load failed — no webcam-only collection: ${err.message}`);
 return { collected: 0, errors: 0, source: 'webcam-only' };
 }

 console.log(`📷 Webcam-only collection for ${BORDER_CROSSINGS.length} crossings (no live routing)…`);

 const results = [];
 let errors = 0;

 for (const crossing of BORDER_CROSSINGS) {
 let webcam = null;
 try {
 webcam = await analyzeWebcamForCrossing(slugifyCrossingName(crossing.name));
 } catch (err) {
 console.warn(`⚠️ Webcam analysis failed for ${crossing.name}: ${err.message}`);
 errors++;
 continue;
 }

 const signal = officialSignalForCrossing(options, crossing);
 if (!webcam || webcam.visibility !== 'good') {
  if (signal) results.push(buildWebcamCrossingResult(crossing, null, signal));
  continue;
 }

 const calibratedEstimate = estimateWebcamWait(
  webcam.congestionScore,
  options.webcamWaitCalibration,
 );
 const webcamWaitMinutes = calibratedEstimate.status === 'estimated'
  ? calibratedEstimate.waitTimeMinutes
  : estimateWaitFromCongestion(webcam.congestionScore);
 results.push(buildWebcamCrossingResult(crossing, webcamWaitMinutes, signal));
 console.log(
 `📷 Webcam-only estimate for ${crossing.name}: ` +
 `congestionScore=${webcam.congestionScore == null ? 'null' : webcam.congestionScore.toFixed(2)} ` +
 `(queueDetected=${webcam.queueDetected}) → ${webcamWaitMinutes} min`,
 );
 }

 const persisted = await persistIfPublishable(results, errors, 'webcam-only', options.onBatchCommitted);

 console.log(
  `✅ Webcam-only collection done – ${results.length} crossings OK, `
  + `${errors} crossings with no usable data`,
 );
 return { collected: results.length, errors, persisted, source: 'webcam-only' };
}
