/**
 * Reading of a typical-wait band («0-4 min», «0 min») from
 * `data/border-wait-averages.json`. The band is absent for a crossing without
 * enough certified readings, and zero minutes is a measure: neither may turn
 * into the other, nor into a number written by hand.
 */
import type { BorderCrossing } from '../data/borderCrossings';

type Locale = 'it' | 'en' | 'de' | 'fr';

const NOT_AVAILABLE: Record<Locale, string> = { it: 'n.d.', en: 'n/a', de: 'k. A.', fr: 'n.d.' };

/** Both bounds in minutes; `null` when the band is absent. */
export function waitBandBounds(band: string | undefined): { low: number; high: number } | null {
  const minutes = band?.match(/\d+/g)?.map(Number) ?? [];
  return minutes.length === 0 ? null : { low: minutes[0], high: minutes[minutes.length - 1] };
}

export function waitBandMidpoint(band: string | undefined): number | null {
  const bounds = waitBandBounds(band);
  return bounds && (bounds.low + bounds.high) / 2;
}

/** The band as printed, or the locale's «not available». */
export function typicalWaitLabel(band: string | undefined, locale: Locale): string {
  return band ?? NOT_AVAILABLE[locale];
}

type TrafficLevel = BorderCrossing['trafficLevel'];

/** Within `maxMinutes` nine times out of ten; without a band, a crossing registered as low-traffic. */
export function isFastWindow(band: string | undefined, trafficLevel: TrafficLevel, maxMinutes: number): boolean {
  const bounds = waitBandBounds(band);
  return bounds ? bounds.high <= maxMinutes : trafficLevel === 'low';
}

const TRAFFIC_RANK: Partial<Record<NonNullable<TrafficLevel>, number>> = { low: 0, medium: 1, high: 2 };

/** Measured crossings first, fastest on top; then the others by traffic level. */
export function compareWindows(
  a: { band: string | undefined; trafficLevel: TrafficLevel },
  b: { band: string | undefined; trafficLevel: TrafficLevel },
): number {
  const [boundsA, boundsB] = [waitBandBounds(a.band), waitBandBounds(b.band)];
  if (boundsA && boundsB) return boundsA.high - boundsB.high || boundsA.low - boundsB.low;
  if (boundsA || boundsB) return boundsA ? -1 : 1;
  const rank = (level: TrafficLevel) => (level && TRAFFIC_RANK[level]) ?? 3;
  return rank(a.trafficLevel) - rank(b.trafficLevel);
}
