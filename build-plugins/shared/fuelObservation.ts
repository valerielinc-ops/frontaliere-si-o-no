/** Hours after which a fuel price is no longer presented as today's. */
export const FUEL_PRICE_FRESH_HOURS = 48;

type FuelKind = 'diesel' | 'benzina';

interface DatedStation {
  updatedAt?: string | null;
  dieselUpdatedAt?: string | null;
  observedAt?: string | null;
  dieselPriceChf?: number | null;
  sp95PriceChf?: number | null;
}

const validIso = (value: unknown): string | null =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;

/**
 * Date to print next to a Swiss price. `reported` is the day TCS last received
 * that price from a driver; `collected` is the day we read it, used when TCS
 * gives no date. Each fuel has its own date: the petrol one says nothing about
 * diesel.
 */
export function fuelPriceDate(
  station: DatedStation,
  fuel: FuelKind,
): { iso: string; kind: 'reported' | 'collected' } | null {
  const reported = validIso(fuel === 'diesel' ? station.dieselUpdatedAt : station.updatedAt);
  if (reported) return { iso: reported, kind: 'reported' };
  const collected = validIso(station.observedAt) ?? validIso(station.updatedAt);
  return collected ? { iso: collected, kind: 'collected' } : null;
}

/** True when the date is missing or older than the freshness window at `now`. */
export function isFuelPriceStale(iso: string | null | undefined, now: Date): boolean {
  const ms = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
  return !Number.isFinite(ms) || now.getTime() - ms > FUEL_PRICE_FRESH_HOURS * 3_600_000;
}

/**
 * True when TCS itself dates the price inside the freshness window. The day we
 * READ a price never makes it recent: it may be weeks old.
 */
export function isFuelPriceRecent(
  date: { iso: string; kind: 'reported' | 'collected' } | null | undefined,
  now: Date,
): boolean {
  return date?.kind === 'reported' && !isFuelPriceStale(date.iso, now);
}

/**
 * Summary of the priced stations of a page. `collectedAt` is when we read the
 * prices (it aligns the page with the daily history); `priceAt` is the date the
 * page may print: the newest price reported to TCS, or the reading when TCS
 * dates none of them (`reported` is null: the page must call it a reading, and
 * never today's price).
 */
export function fuelObservation(
  stations: ReadonlyArray<DatedStation>,
  fuel: FuelKind,
  snapshotObservedAt?: string | null,
) {
  const priced = stations.filter((station) => {
    const price = fuel === 'diesel' ? station.dieselPriceChf : station.sp95PriceChf;
    return typeof price === 'number' && Number.isFinite(price) && price > 0;
  });
  const newest = (values: string[]): string | null =>
    values.length ? new Date(Math.max(...values.map(Date.parse))).toISOString() : null;
  const dates = priced.flatMap((station) => fuelPriceDate(station, fuel) ?? []);
  const reported = dates.filter((date) => date.kind === 'reported').map((date) => date.iso);
  const collectedAt = newest(priced.flatMap((station) => validIso(station.observedAt) ?? []))
    ?? newest(dates.map((date) => date.iso))
    ?? validIso(snapshotObservedAt);
  const reportedAt = newest(reported);
  const prices = priced.map((station) => (fuel === 'diesel' ? station.dieselPriceChf : station.sp95PriceChf) as number);
  return {
    collectedAt,
    priceAt: reportedAt ?? collectedAt,
    reported: reportedAt && collectedAt ? {
      newestAt: reportedAt,
      oldestAt: new Date(Math.min(...reported.map(Date.parse))).toISOString(),
      count: reported.length,
      freshCount: reported.filter((iso) => !isFuelPriceStale(iso, new Date(collectedAt))).length,
    } : null,
    count: prices.length,
    min: prices.length ? Math.min(...prices) : null,
    max: prices.length ? Math.max(...prices) : null,
  };
}

type FuelLocale = 'it' | 'en' | 'de' | 'fr';

const SWISS_DAY = new Intl.DateTimeFormat('de-CH', {
  timeZone: 'Europe/Zurich', day: '2-digit', month: '2-digit', year: 'numeric',
});

/** Swiss civil day, `DD.MM.YYYY`. */
export function formatFuelDay(iso: string): string {
  return SWISS_DAY.format(new Date(iso));
}

const SWISS_ISO_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' });

/** Swiss civil day, `YYYY-MM-DD`: just after midnight the UTC day is still yesterday. */
export function swissIsoDay(iso: string): string {
  return SWISS_ISO_DAY.format(new Date(iso));
}

/** «prezzo segnalato il 21.12.2026»: whose day it is, never just a date. */
export function fuelPriceDateLabel(date: { iso: string; kind: 'reported' | 'collected' }, locale: FuelLocale): string {
  const day = formatFuelDay(date.iso);
  return (date.kind === 'reported' ? {
    it: `prezzo segnalato il ${day}`,
    en: `price reported on ${day}`,
    de: `Preis gemeldet am ${day}`,
    fr: `prix signalé le ${day}`,
  } : {
    it: `prezzo letto il ${day}`,
    en: `price read on ${day}`,
    de: `Preis abgerufen am ${day}`,
    fr: `prix lu le ${day}`,
  })[locale];
}
