import { reportCaughtError } from '@/services/errorReporter';
import { cdnDataUrl } from '@/services/cdnDataBase';
import { resilientImport } from '@/services/resilientImport';

export type FuelComparisonCountry = 'IT' | 'CH' | 'SAME' | 'NO_DATA';

export interface FuelStationItaly {
 id: string;
 stationName: string;
 brand: string;
 address: string;
 lat: number | null;
 lng: number | null;
 priceEur: number;
 dieselPriceEur?: number | null;
 /** MIMIT observation date for Benzina; absent in legacy cached datasets. */
 benzinaUpdatedAt?: string | null;
 /** MIMIT observation date for Gasolio; absent in legacy cached datasets. */
 dieselUpdatedAt?: string | null;
 isSelf: boolean;
 /** Legacy MIMIT row timestamp; it may refer to either fuel. */
 updatedAt: string | null;
}

export interface FuelStationSwitzerland {
 id: string;
 name: string;
 brand: string;
 address: string;
 lat: number;
 lng: number;
 sp95PriceChf: number;
 dieselPriceChf?: number | null;
 dieselPriceEur?: number | null;
 dieselSource?: 'api' | 'derived' | 'unknown' | 'monthly_average' | 'scraped' | null;
 dieselUpdatedAt?: string | null;
 sp95PriceEur: number;
 updatedAt: string | null;
 observedAt?: string | null;
 nearestMunicipality: string | null;
 nearestMunicipalityDistanceKm: number;
 distanceKm?: number;
}

/**
 * Unfiltered provider-neutral Swiss snapshot emitted by the fuel generator.
 * It is national in query scope, not a verified census of every Swiss pump.
 * It intentionally has no renderer-derived EUR/distance fields: those belong
 * to the border-comparator projection in MunicipalityFuelRow.swiss.
 */
export interface FuelNationalStation {
 schemaVersion?: number;
 id: string;
 name: string;
 brand: string;
 address: string;
 lat: number;
 lng: number;
 sp95PriceChf: number | null;
 dieselPriceChf?: number | null;
 dieselSource?: FuelStationSwitzerland['dieselSource'];
 dieselUpdatedAt?: string | null;
 updatedAt: string | null;
 observedAt?: string | null;
 source: string;
 sourceObservedAt?: string | null;
 /** Prices TCS calls outdated: dated, and never averaged or ranked. */
 lastKnownPrices?: Partial<Record<'sp95' | 'diesel', { priceChf: number; updatedAt: string | null }>>;
 sourceQuality?: string;
 sp95SourceQuality?: string | null;
 dieselSourceQuality?: string | null;
 priceStatus?: {
  sp95: 'available' | 'unavailable' | string;
  diesel: 'available' | 'unavailable' | string;
 };
 /** Derived URL canton/group key; not a provider completeness claim. */
 canton?: string | null;
 inventorySource?: string;
 inventoryId?: string;
 inventoryObservedAt?: string | null;
 fuelTypes?: string[];
}

export interface FuelNationalCoverage {
 [key: string]: unknown;
}

export interface FuelNationalDataset {
 schemaVersion: number;
 country: 'CH';
 scope: 'national';
 coverageType: 'provider-snapshot' | 'registry-plus-price-snapshot' | string;
 inventoryCompleteness: 'not-verified';
 anchorFuel: 'SP95';
 stationCount: number;
  /** Published `zone/slug` → station holding it. Static JSON only: the build reads it. */
  stationRoutes?: Record<string, { id: string; identity: string }>;
  /** Firestore manifest fields; static JSON keeps the full `stations` array inline. */
  chunkCount?: number;
  chunkSize?: number;
 observedAt: string | null;
 source: {
  provider: string;
  sourceId: string;
  endpoint: string;
  providerUrl: string;
  timestampKind: string;
  observedAt: string | null;
  inventoryProvider?: string;
  inventorySourceId?: string;
  inventoryDataUrl?: string;
  inventoryAttributionUrl?: string;
  inventoryLicense?: string;
  inventoryAttribution?: string;
  inventoryObservedAt?: string | null;
  inventoryStationCount?: number;
  inventoryMatchedStationCount?: number;
  inventoryOnlyStationCount?: number;
 };
 coverage: FuelNationalCoverage;
 stations: FuelNationalStation[];
}

export interface MunicipalityFuelRow {
 municipality: string;
 province: string;
 lat: number;
 lng: number;
 distanceKm: number;
 fascia: string;
 italy: {
 stationCount: number;
 minPriceEur: number | null;
 avgPriceEur: number | null;
 maxPriceEur: number | null;
 minSelfPriceEur: number | null;
  minServedPriceEur: number | null;
  minDieselPriceEur?: number | null;
  avgDieselPriceEur?: number | null;
  dieselStationCount?: number;
 cheapestStation: FuelStationItaly | null;
 stations: FuelStationItaly[];
    /** Route memory of the static JSON; the Firestore document omits both. */
    retiredStations?: Array<Pick<FuelStationItaly, 'id' | 'brand' | 'stationName' | 'address'>>;
    stationRoutes?: Record<string, string>;
 };
 swiss: {
 searchRadiusKm: number;
 optionCount: number;
 cheapestStation: FuelStationSwitzerland | null;
 nearbyStations: FuelStationSwitzerland[];
 minPriceChf: number | null;
 minPriceEur: number | null;
 dieselOptionCount?: number;
  minDieselPriceChf?: number | null;
  minDieselPriceEur?: number | null;
  cheapestDieselStation?: FuelStationSwitzerland | null;
 };
 comparison: {
 cheaperCountry: FuelComparisonCountry;
 priceDeltaEur: number | null;
 saving50LEur: number | null;
 };
}

export type FuelPricesFetchSource = 'firestore' | 'static-json' | 'memory-cache';

export interface FuelPricesFetchStatus {
 source: FuelPricesFetchSource;
 checkedAt: string;
 /** A recoverable upstream error; the dataset itself may still be usable. */
 lastError?: string;
}

export interface FuelPricesDataset {
 schemaVersion?: number;
 generatedAt: string;
 fetchStatus?: FuelPricesFetchStatus;
 sources: {
 italy: { provider: string; priceSnapshotDate: string | null; stationsUrl: string; pricesUrl: string; };
 switzerland: {
  provider: string;
  providerUrl: string;
  stationCount: number;
  latestObservedUpdate: string | null;
  dieselStationCount?: number;
  dieselCoveragePct?: number;
  borderStationCount?: number;
  nationalStationCount?: number;
  nationalDieselStationCount?: number;
  nationalDieselCoveragePct?: number;
  nationalCoverage?: FuelNationalCoverage;
 };
 exchangeRate: { provider: string; sourceUrl: string; rateDate?: string | null; chfPerEur: number; eurPerChf: number; };
 };
 summary: {
 municipalityCount: number;
 municipalitiesWithItalyPrices: number;
 municipalitiesWithSwissComparison: number;
 cheaperItalyCount: number;
 cheaperSwissCount: number;
 tieCount: number;
 cheapestItalyMunicipality: { municipality: string; province: string; minPriceEur: number; cheapestStation: FuelStationItaly | null; } | null;
 cheapestSwissStation: FuelStationSwitzerland | null;
 };
 rankings: {
 cheapestItalyMunicipalities: Array<{ municipality: string; province: string; minPriceEur: number; cheapestStation: FuelStationItaly | null; }>;
 cheapestSwissStations: FuelStationSwitzerland[];
 bestCrossBorderSavings: Array<{ municipality: string; province: string; cheaperCountry: FuelComparisonCountry; saving50LEur: number | null; italyPriceEur: number | null; swissPriceEur: number | null; swissPriceChf: number | null; swissStation: FuelStationSwitzerland | null; }>;
 };
 national?: FuelNationalDataset;
 municipalities: MunicipalityFuelRow[];
}

// ─── Firestore document shapes ──────────────────────────────

interface FuelMetadataDoc {
 generatedAt: string;
 sources: FuelPricesDataset['sources'];
 summary: FuelPricesDataset['summary'];
 rankings: FuelPricesDataset['rankings'];
 municipalities: Array<{
 municipality: string; province: string; lat: number; lng: number;
 distanceKm: number; fascia: string; comparison: MunicipalityFuelRow['comparison'];
 }>;
}

interface FuelItalyDoc {
 municipalities: Array<{ municipality: string; province: string; italy: MunicipalityFuelRow['italy']; }>;
}

interface FuelSwitzerlandDoc {
 municipalities?: Array<{ municipality: string; province: string; swiss: MunicipalityFuelRow['swiss']; }>;
 chunkCount?: number;
 chunkSize?: number;
 municipalityCount?: number;
}

interface FuelSwitzerlandChunkDoc {
 municipalities?: FuelSwitzerlandDoc['municipalities'];
 chunkIndex?: number;
 chunkCount?: number;
}

const IS_TEST_ENV = import.meta.env.MODE === 'test';
const CACHE_TTL_MS = 30 * 60 * 1000;

let cache: FuelPricesDataset | null = null;
let cacheTimestamp = 0;

// In-flight fetchFuelPrices() promise, coalesced across concurrent callers on
// a cold/expired cache (sibling of #5766's Remote Config stampede: cache is
// only populated once the fetch resolves, so concurrent callers on page load
// would otherwise each fire their own Firestore read). Cleared in `finally`
// on both success and rejection so a failed fetch never stays stuck.
let fetchPromise: Promise<FuelPricesDataset> | null = null;

function isCacheFresh(): boolean {
 return cache !== null && (Date.now() - cacheTimestamp) < CACHE_TTL_MS;
}

function withFetchStatus(
 dataset: FuelPricesDataset,
 source: FuelPricesFetchSource,
 lastError?: unknown,
): FuelPricesDataset {
 const errorText = lastError instanceof Error ? lastError.message : lastError == null ? undefined : String(lastError);
 return {
  ...dataset,
  fetchStatus: {
   source,
   checkedAt: new Date().toISOString(),
   ...(errorText ? { lastError: errorText } : {}),
  },
 };
}

function describeFetchError(error: unknown): string | undefined {
 const text = error instanceof Error ? error.message : error == null ? undefined : String(error);
 return text?.trim() || undefined;
}

async function fetchFromFirestore(): Promise<FuelPricesDataset> {
 const { getFirestore, doc, getDoc } = await resilientImport(
 () => import('firebase/firestore'),
 (m) => typeof m.getFirestore === 'function',
 );
 const { getApp } = await resilientImport(
 () => import('@/services/firebase'),
 (m) => typeof m.getApp === 'function',
 );
 const db = getFirestore(await getApp());

 const [metaSnap, italySnap, swissSnap, nationalSnap] = await Promise.all([
 getDoc(doc(db, 'fuelPrices', 'metadata')),
 getDoc(doc(db, 'fuelPrices', 'italy')),
 getDoc(doc(db, 'fuelPrices', 'switzerland')),
 getDoc(doc(db, 'fuelPrices', 'switzerland-national')),
 ]);

 if (!metaSnap.exists()) {
 throw new Error('Fuel prices metadata not found in Firestore');
 }

 const meta = metaSnap.data() as FuelMetadataDoc;
 const italyData = italySnap.exists() ? (italySnap.data() as FuelItalyDoc) : { municipalities: [] };
 const swissData = swissSnap.exists() ? (swissSnap.data() as FuelSwitzerlandDoc) : { municipalities: [] };

 const italyMap = new Map<string, MunicipalityFuelRow['italy']>();
 for (const row of italyData.municipalities) {
 italyMap.set(row.municipality + ':' + row.province, row.italy);
 }
 let swissMunicipalities = Array.isArray(swissData.municipalities) ? swissData.municipalities : [];
 const borderChunkCount = Number(swissData.chunkCount ?? 0);
 if (borderChunkCount > 0 && swissMunicipalities.length === 0) {
  const borderChunkSnaps = await Promise.all(Array.from({ length: borderChunkCount }, (_, index) => getDoc(
   doc(db, 'fuelPrices', `switzerland-${String(index).padStart(3, '0')}`),
  )));
  if (borderChunkSnaps.some((snap) => !snap.exists())) {
   throw new Error('Fuel Switzerland comparator is missing one or more municipality chunks');
  }
  swissMunicipalities = borderChunkSnaps.flatMap((snap) => {
   const data = snap.data() as FuelSwitzerlandChunkDoc;
   return Array.isArray(data.municipalities) ? data.municipalities : [];
  });
 }
 const swissMap = new Map<string, MunicipalityFuelRow['swiss']>();
 for (const row of swissMunicipalities) {
 swissMap.set(row.municipality + ':' + row.province, row.swiss);
 }

 const defaultItaly: MunicipalityFuelRow['italy'] = {
 stationCount: 0, minPriceEur: null, avgPriceEur: null, maxPriceEur: null,
 minSelfPriceEur: null, minServedPriceEur: null, cheapestStation: null, stations: [],
 };
 const defaultSwiss: MunicipalityFuelRow['swiss'] = {
 searchRadiusKm: 20, optionCount: 0, cheapestStation: null,
 nearbyStations: [], minPriceChf: null, minPriceEur: null,
 };

 const municipalities: MunicipalityFuelRow[] = meta.municipalities.map((base) => {
 const key = base.municipality + ':' + base.province;
 return {
 municipality: base.municipality, province: base.province,
 lat: base.lat, lng: base.lng, distanceKm: base.distanceKm, fascia: base.fascia,
 italy: italyMap.get(key) ?? defaultItaly,
 swiss: swissMap.get(key) ?? defaultSwiss,
 comparison: base.comparison,
 };
 });

 let national: FuelNationalDataset | undefined;
 if (nationalSnap.exists()) {
  const nationalManifest = nationalSnap.data() as FuelNationalDataset & { chunkCount?: number };
  const chunkCount = Number(nationalManifest.chunkCount ?? 0);
  if (chunkCount > 0 && !Array.isArray((nationalManifest as FuelNationalDataset).stations)) {
   const chunkSnaps = await Promise.all(Array.from({ length: chunkCount }, (_, index) => getDoc(
    doc(db, 'fuelPrices', `switzerland-national-${String(index).padStart(3, '0')}`),
   )));
   if (chunkSnaps.some((snap) => !snap.exists())) {
    throw new Error('Fuel national snapshot is missing one or more station chunks');
   }
   const stations = chunkSnaps.flatMap((snap) => {
    const data = snap.data() as { stations?: FuelNationalDataset['stations'] };
    return Array.isArray(data.stations) ? data.stations : [];
   });
   national = { ...nationalManifest, stations };
  } else {
   national = nationalManifest as FuelNationalDataset;
  }
 }
 return {
  generatedAt: meta.generatedAt,
  sources: meta.sources,
  summary: meta.summary,
  rankings: meta.rankings,
  ...(national ? { national } : {}),
  municipalities,
 };
}

/** Fallback: fetch the daily JSON cache from the static build */
async function fetchFromStaticJson(forceRefresh: boolean): Promise<FuelPricesDataset> {
 const url = forceRefresh ? '/data/fuel-prices.json?t=' + Date.now() : '/data/fuel-prices.json';
 const response = await fetch(cdnDataUrl(url), { cache: forceRefresh ? 'no-store' : 'default' });
 if (!response.ok) {
 throw new Error('Fuel static JSON unavailable (' + response.status + ')');
 }
 return response.json() as Promise<FuelPricesDataset>;
}

export async function fetchFuelPrices(forceRefresh = false): Promise<FuelPricesDataset> {
 if (!forceRefresh && isCacheFresh()) return cache!;
 if (IS_TEST_ENV) throw new Error('Fuel dataset unavailable in test environment');

 if (!fetchPromise) {
 fetchPromise = (async () => {
 try {
 const dataset = withFetchStatus(await fetchFromFirestore(), 'firestore');
 cache = dataset;
 cacheTimestamp = Date.now();
 return dataset;
 } catch (firestoreErr) {
 reportCaughtError(firestoreErr, 'fuelPrices.firestoreRead');
 try {
 const dataset = withFetchStatus(await fetchFromStaticJson(forceRefresh), 'static-json', firestoreErr);
 cache = dataset;
 cacheTimestamp = Date.now();
 return dataset;
 } catch (staticErr) {
 const combinedError = [
 describeFetchError(firestoreErr) && `Firestore: ${describeFetchError(firestoreErr)}`,
 describeFetchError(staticErr) && `snapshot statico: ${describeFetchError(staticErr)}`,
 ].filter(Boolean).join('; ');
 if (cache) return withFetchStatus(cache, 'memory-cache', combinedError);
 throw staticErr;
 }
 }
 })().finally(() => {
 fetchPromise = null;
 });
 }
 return fetchPromise;
}

/**
 * Derive a stable slug for a Swiss fuel station — mirrors the build-plugin logic
 * in build-plugins/fuelDailyData.ts so the SPA can build deep-link URLs without
 * a server round-trip.
 *
 * Pattern: `{brand}-{street}` (house numbers stripped).
 * Example: `eni-via-compolongo`
 */
function slugifyForStation(raw: string | null | undefined): string {
  if (!raw) return '';
  return String(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['']/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function buildSwissStationSlug(opts: {
  brand?: string | null;
  name?: string | null;
  address?: string | null;
}): string {
  const { brand, name, address } = opts;
  let street = '';
  if (address) {
    const firstPart = address.split(',')[0] ?? '';
    street = firstPart.replace(/\s+\d+[A-Za-z]?$/g, '').trim();
  }
  const brandClean = brand && brand.toUpperCase() !== 'UNDEFINED' ? brand : '';
  const firstNameWord = name ? name.split(/\s+/)[0] ?? '' : '';
  const prefix = brandClean || firstNameWord || 'stazione';
  const slug = slugifyForStation(`${prefix}-${street}`);
  return slug || slugifyForStation(name ?? '') || 'stazione';
}

/**
 * Derive the Ticino zone for a Swiss station address so the SPA can build the
 * correct deep-link URL. Returns null for addresses outside the 5 canonical zones.
 *
 * Mirrors extractCityFromAddress() + FUEL_CITY_TO_ZONE from
 * build-plugins/fuelDailyData.ts. Uses exact city matching on the last
 * comma-separated address segment (postal code stripped) to avoid false
 * positives like "Via Lugano" being mapped to the lugano zone.
 */
const CITY_TO_ZONE: Record<string, string> = {
  // Chiasso zone (Mendrisiotto south)
  chiasso: 'chiasso',
  balerna: 'chiasso',
  coldrerio: 'chiasso',
  vacallo: 'chiasso',
  novazzano: 'chiasso',
  'morbio inferiore': 'chiasso',
  // Mendrisio zone
  mendrisio: 'mendrisio',
  stabio: 'mendrisio',
  'san pietro di stabio': 'mendrisio',
  serfontana: 'mendrisio',
  // Lugano zone
  lugano: 'lugano',
  caslano: 'lugano',
  magliaso: 'lugano',
  bioggio: 'lugano',
  purasca: 'lugano',
  monteggio: 'lugano',
  'molinazzo di monteggio': 'lugano',
  molinazzo: 'lugano',
  gandria: 'lugano',
  cadempino: 'lugano',
  manno: 'lugano',
  tesserete: 'lugano',
  lugaggia: 'lugano',
  muzzano: 'lugano',
  morcote: 'lugano',
  // Bellinzona zone
  bellinzona: 'bellinzona',
  giubiasco: 'bellinzona',
  arbedo: 'bellinzona',
  roveredo: 'bellinzona',
  grono: 'bellinzona',
  'san vittore': 'bellinzona',
  cama: 'bellinzona',
  // Locarno zone
  locarno: 'locarno',
  brissago: 'locarno',
  'vira (gambarogno)': 'locarno',
  gordevio: 'locarno',
  giumaglio: 'locarno',
};

export function zoneFromAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  const parts = address.split(',');
  if (parts.length === 0) return null;
  const last = (parts[parts.length - 1] ?? '').trim();
  const city = last.replace(/^\d{4,5}\s+/, '').trim().toLowerCase();
  if (!city) return null;
  return CITY_TO_ZONE[city] ?? null;
}
