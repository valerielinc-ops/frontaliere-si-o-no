/**
 * The one reading of a plate source's state, for the static pages
 * (build-plugins/plateAuctionsPagesPlugin.ts), the app and the feed parser.
 * The registry (data/plate-auction-sources-registry.json) says what may be
 * published; the snapshot says how the last reading went.
 */
import type { PlateAuctionSourceStatus } from './types';

/** Nothing of these is shown. `unverified` is a source nobody has checked yet: it fails closed. */
const HIDDEN: readonly PlateAuctionSourceStatus[] = ['blocked', 'no-public-auction', 'not-discovered', 'unverified'];
const KNOWN: readonly PlateAuctionSourceStatus[] = ['active', 'degraded', ...HIDDEN];

/** A status outside the vocabulary (`fetch_failed`) is a failed last reading: `degraded`. */
export function normalizePlateSourceStatus(status: unknown): PlateAuctionSourceStatus {
  return KNOWN.find((known) => known === status) ?? 'degraded';
}

export function isPublishedPlateSource(status: unknown): boolean {
  return !HIDDEN.includes(normalizePlateSourceStatus(status));
}

export interface PlateSourceReading {
  plateCode: string;
  status?: string;
  lastSuccessAt?: string;
}

/**
 * The state the pages act on, one per registry source. Precedence:
 * 1. a status that hides in the registry wins (publication decision);
 * 2. else one that hides in the snapshot (the publisher closed a session);
 * 3. else a failed last reading in the snapshot makes it `degraded`;
 * 4. else the registry status, also when the snapshot lacks the source.
 */
export function plateSourceStates<Entry extends { plateCode: string; status?: string }>(
  registry: readonly Entry[],
  snapshot: readonly PlateSourceReading[],
): Array<Entry & { status: PlateAuctionSourceStatus; lastSuccessAt?: string }> {
  return registry.map((entry) => {
    const reading = snapshot.find((source) => source.plateCode.toUpperCase() === entry.plateCode.toUpperCase());
    const declared = normalizePlateSourceStatus(entry.status);
    const read = reading ? normalizePlateSourceStatus(reading.status) : declared;
    const status = !isPublishedPlateSource(declared) ? declared
      : !isPublishedPlateSource(read) || read === 'degraded' ? read
        : declared;
    return { ...entry, status, ...(reading?.lastSuccessAt ? { lastSuccessAt: reading.lastSuccessAt } : {}) };
  });
}

/** Rows of published sources: every listing, counter and summary starts from these. */
export function publishedSourceRows<Row extends { sourceKey?: string; platePrefix?: string }>(
  rows: readonly Row[],
  states: ReadonlyArray<{ plateCode: string; status?: string }>,
): Row[] {
  const published = new Set(states.filter((source) => isPublishedPlateSource(source.status)).map((source) => source.plateCode.toUpperCase()));
  return rows.filter((row) => published.has(String(row.sourceKey || row.platePrefix).toUpperCase()));
}
