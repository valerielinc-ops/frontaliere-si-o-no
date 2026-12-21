/** Current border waits from the public read model and the committed snapshot. */
import {
 attestedWaitMinutes,
 OFFICIAL_BORDER_TRAFFIC_FIELDS,
 publicBorderWaitFields,
} from '../functions/src/borderWaitQuality.js';
import type { BorderWaitCurrentEntry } from './borderWaitCurrentService';
import { reportCaughtError } from '@/services/errorReporter';
import { borderCrossings as centralizedCrossings } from '../data/borderCrossings';
import borderWaitCurrent from '../data/border-wait-current.json';
import { slugifyCrossingName } from './borderCrossingSlug';
import { PUBLIC_TRAFFIC_CURRENT_URL } from './publicTrafficEndpoints';

const IS_TEST_ENV = typeof process !== 'undefined' && (process.env.NODE_ENV === 'test' || !!process.env.VITEST);
const TRAFFIC_LS_KEY = 'traffic_current_attested_cache';
const TRAFFIC_LS_TTL_MS = 5 * 60 * 1000; // 5 minutes

interface BorderCrossingCoordinates {
 name: string;
}

export interface TrafficData {
 crossingName: string;
 waitTimeMinutes?: number;
 status?: TrafficStatus;
 lastUpdate: Date;
 source: 'tomtom' | 'google-maps' | 'google-routes' | 'here' | 'mapbox' | 'geoapify' | 'openrouteservice' | 'graphhopper' | 'stadia' | 'traffic-mesh' | 'official+webcam' | 'official' | 'webcam' | 'mock' | 'firestore';
 /** Traffic delay on the ≈500 m approach road on the Italian side (set by scheduled function) */
 approachMinutes?: number;
 /** Total estimated crossing time: approach delay + border queue (set by scheduled function) */
 totalCrossingMinutes?: number;
 waitQuality?: string;
 crossingProvider?: string;
 approachProvider?: string;
 officialSources?: string;
 officialLastUpdate?: string;
 officialQueueKm?: number;
 officialQueueMinutes?: number;
 officialApproachMinutes?: number;
 officialIncident?: boolean;
 officialBulletin?: string;
 dataQuality?: string;
}

export type TrafficStatus = 'green' | 'yellow' | 'red';

/** Shape of the committed snapshot consumed as the non-live fallback. */
type BorderWaitSnapshotEntry = BorderWaitCurrentEntry;
interface BorderWaitSnapshot {
 updatedAt?: string;
 perCrossing?: Record<string, BorderWaitSnapshotEntry>;
}

const BORDER_WAIT_SNAPSHOT = borderWaitCurrent as BorderWaitSnapshot;

type PublicFirestoreValue = {
 stringValue?: string;
 integerValue?: string | number;
 doubleValue?: number;
 booleanValue?: boolean;
 timestampValue?: string;
 nullValue?: null;
};

function decodePublicFirestoreValue(value: unknown): unknown {
 const encoded = value as PublicFirestoreValue | undefined;
 if (!encoded || typeof encoded !== 'object') return undefined;
 if (typeof encoded.stringValue === 'string') return encoded.stringValue;
 if (typeof encoded.integerValue === 'string' || typeof encoded.integerValue === 'number') {
  const parsed = Number(encoded.integerValue);
  return Number.isFinite(parsed) ? parsed : undefined;
 }
 if (typeof encoded.doubleValue === 'number' && Number.isFinite(encoded.doubleValue)) return encoded.doubleValue;
 if (typeof encoded.booleanValue === 'boolean') return encoded.booleanValue;
 if (typeof encoded.timestampValue === 'string') {
  const parsed = new Date(encoded.timestampValue);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
 }
 if ('nullValue' in encoded) return null;
 return undefined;
}

function toTrafficData(
 crossingName: string,
 entry: BorderWaitSnapshotEntry,
 lastUpdate: Date,
 source: TrafficData['source'],
 nowMs: number,
): TrafficData {
 const sanitized = publicBorderWaitFields({ ...entry, lastUpdate }, nowMs);
 const { status } = sanitized;
 return {
  crossingName,
  lastUpdate,
  source,
  waitQuality: sanitized.waitQuality,
  crossingProvider: entry.crossingProvider,
  approachProvider: entry.approachProvider,
  waitTimeMinutes: sanitized.waitTimeMinutes ?? undefined,
  approachMinutes: sanitized.approachMinutes ?? undefined,
  totalCrossingMinutes: sanitized.totalCrossingMinutes ?? undefined,
  status: status === 'green' || status === 'yellow' || status === 'red' ? status : undefined,
  ...Object.fromEntries(OFFICIAL_BORDER_TRAFFIC_FIELDS.map(key => [key, entry[key as keyof BorderWaitSnapshotEntry]])),
 };
}

/** Parse the allowlisted read model with the same quality rules as the mirror. */
export function parsePublicTrafficCurrent(payload: unknown, nowMs = Date.now()): TrafficData[] {
 const documents = (payload as { documents?: unknown[] } | null)?.documents;
 if (!Array.isArray(documents)) throw new Error('invalid trafficCurrent response');

 return documents.flatMap(document => {
  const fields = (document as { fields?: Record<string, unknown> } | null)?.fields ?? {};
  const decoded = Object.fromEntries(
   Object.entries(fields).map(([key, value]) => [key, decodePublicFirestoreValue(value)]),
  );
  const lastUpdate = decoded.lastUpdate instanceof Date
   ? decoded.lastUpdate
   : new Date(typeof decoded.lastUpdate === 'string' ? decoded.lastUpdate : NaN);
  if (typeof decoded.crossingName !== 'string' || !Number.isFinite(lastUpdate.getTime())) return [];
  return [toTrafficData(decoded.crossingName, decoded as BorderWaitSnapshotEntry, lastUpdate, 'firestore', nowMs)];
 });
}

export function effectiveTrafficWaitMinutes(data: TrafficData | null | undefined, nowMs = Date.now()): number | null {
 return attestedWaitMinutes(data, nowMs);
}

export function buildFallbackTrafficData(
 crossingName: string,
 entry: BorderWaitSnapshotEntry | undefined,
 snapshotUpdate?: string,
 nowMs = Date.now(),
): TrafficData | null {
 if (!entry) return null;
 const lastUpdate = new Date(entry.lastUpdate ?? snapshotUpdate ?? NaN);
 const reading = entry.lastUpdate ? entry : { ...entry, waitQuality: 'unavailable' };
 return toTrafficData(crossingName, reading, lastUpdate, 'mock', nowMs);
}

// trafficLevel undefined just means "no historical trafficLevel label
// assigned yet" (e.g. non-Ticino borders added later), NOT 'closed' — see
// data/borderCrossings.ts doc comment. Filtering on `!== undefined` here
// left the fallback snapshot blind to every non-Ticino crossing (111/143,
// issue #4892 sibling fix); only crossings actually marked closed drop out.
const BORDER_CROSSINGS: BorderCrossingCoordinates[] = centralizedCrossings
 .filter(c => c.trafficLevel !== 'closed')
 .map(c => ({ name: c.name }));

export function hasLiveTrafficData(data: TrafficData[]): boolean {
 return data.some(item => effectiveTrafficWaitMinutes(item) !== null);
}

class TrafficService {
 private readLocalCache(): TrafficData[] | null {
 if (IS_TEST_ENV) return null;
 try {
 const raw = localStorage.getItem(TRAFFIC_LS_KEY);
 if (!raw) return null;
 const parsed = JSON.parse(raw);
 if (!Array.isArray(parsed?.data) || typeof parsed.timestamp !== 'number') return null;
 if ((Date.now() - parsed.timestamp) >= TRAFFIC_LS_TTL_MS) return null;
 return (parsed.data as Array<TrafficData & { lastUpdateMs: number }>).map(d =>
  toTrafficData(d.crossingName, { ...d, lastUpdate: undefined }, new Date(d.lastUpdateMs), d.source, Date.now()),
 );
 } catch { return null; }
 }

 private writeLocalCache(data: TrafficData[]): void {
 if (IS_TEST_ENV) return;
 try {
 localStorage.setItem(TRAFFIC_LS_KEY, JSON.stringify({
 data: data.map(({ lastUpdate, ...entry }) => ({ ...entry, lastUpdateMs: lastUpdate.getTime() })),
 timestamp: Date.now(),
 }));
 } catch { /* ignore */ }
 }

 /**
 * Priority order:
 * 1. localStorage cache (fresh < 5 min) — skip the public endpoint on repeat page loads.
 * 2. Cached public traffic read model — the server reads `trafficCurrent`.
 * 3. Committed snapshot (data/border-wait-current.json) — last-known REAL values,
 *    the same source the static /traffico-dogane/.../oggi/ pages render, used
 *    when no fresh public snapshot is available. Never random/fabricated (#2997).
 */
 async getTrafficData(): Promise<TrafficData[]> {
 // 1. Fresh localStorage cache
 const cached = this.readLocalCache();
 if (cached) return cached;

 try {
 const publicData = await this.getTrafficDataFromPublicEndpoint();
 if (publicData.length > 0) {
 this.writeLocalCache(publicData);
 return publicData;
 }
 } catch (error) {
 reportCaughtError(error, 'traffic.publicRead');
 }

 return this.getFallbackTrafficData();
 }

 /**
 * Used by diagnostics UI to tell whether the live scheduler is currently feeding the public snapshot.
 */
 async hasFreshTrafficSnapshot(): Promise<boolean> {
 try {
 const publicData = await this.getTrafficDataFromPublicEndpoint();
 return hasLiveTrafficData(publicData);
 } catch (error) {
 reportCaughtError(error, 'traffic.snapshotStatus');
 return false;
 }
 }

 /**
 * Reads the latest traffic snapshot from the cached public endpoint.
 * Returns an empty array when the collection is empty or the data is stale
 * (scheduler inactive for more than 2 hours).
 */
 private async getTrafficDataFromPublicEndpoint(): Promise<TrafficData[]> {
 const response = await fetch(PUBLIC_TRAFFIC_CURRENT_URL, { credentials: 'omit', mode: 'cors' });
 if (!response.ok) throw new Error(`trafficCurrent HTTP ${response.status}`);
 return parsePublicTrafficCurrent(await response.json());
 }

 /**
 * Try the committed mirror with the same evidence and age gate.
 */
 private getFallbackTrafficData(): TrafficData[] {
 const perCrossing = BORDER_WAIT_SNAPSHOT.perCrossing ?? {};
 const snapshotUpdate = BORDER_WAIT_SNAPSHOT.updatedAt;
 return BORDER_CROSSINGS.flatMap(({ name }) => {
  const entry = perCrossing[slugifyCrossingName(name)];
 const fallback = buildFallbackTrafficData(name, entry, snapshotUpdate);
 return fallback ? [fallback] : [];
 });
}

 /**
 * Clears the localStorage cache so the next `getTrafficData()` call re-reads
 * public snapshot endpoint. Called by tests (beforeEach) and by callers that force a refresh.
 */
 clearCache() {
 try { localStorage.removeItem(TRAFFIC_LS_KEY); } catch { /* ignore */ }
 }
}

export const trafficService = new TrafficService();
