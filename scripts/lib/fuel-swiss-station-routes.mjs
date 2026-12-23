/**
 * URL slugs of the Ticino per-station fuel pages.
 *
 * One rule for the two writers: the data generator, which records who holds
 * every published address (`national.stationRoutes`), and the build, which
 * reuses it. Deriving the slug again from the current rows is not enough:
 * among stations of one brand on one street the `-2` suffix follows the list,
 * so a station entering or leaving it would hand its address to a namesake.
 */

import { zoneForAddress } from './fuel-station-zones.mjs';
import { buildStationDedupKey } from './fuel-station-dedup.mjs';
// The JS twin of `fuelDailyData.ts#buildStationSlug` (parity-tested).
import { buildStationSlug } from './fuel-station-slug.mjs';

/** @typedef {import('./fuel-station-zones.mjs').FuelZone} FuelZone */
/**
 * @typedef {{
 *   id?: string, name?: string, brand?: string, address?: string,
 *   sp95PriceChf?: number | null, dieselPriceChf?: number | null, dieselSource?: string | null,
 *   lastKnownPrices?: { sp95?: { priceChf: number }, diesel?: { priceChf: number } },
 * }} RoutableStation
 */
/** Published address (`zone/slug`) → the station that holds it. @typedef {Record<string, { id: string, identity: string }>} SwissStationRoutes */

const ROUTE_RE = /^([a-z]+)\/[a-z0-9]+(?:-[a-z0-9]+)*$/;

const isPrice = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0;

/**
 * A station has a page when its price was observed at least once: today's, or
 * the last known one. A price we computed ourselves does not count.
 *
 * @param {RoutableStation | null | undefined} station
 * @returns {boolean}
 */
export function hasSwissStationPage(station) {
  if (!station || (!station.brand && !station.name)) return false;
  const dieselObserved = station.dieselSource !== 'derived' && station.dieselSource !== 'monthly_average';
  return isPrice(station.sp95PriceChf)
    || (dieselObserved && isPrice(station.dieselPriceChf))
    || isPrice(station.lastKnownPrices?.sp95?.priceChf)
    || isPrice(station.lastKnownPrices?.diesel?.priceChf);
}

/**
 * The stations that have a page, in list order, each with its zone and slug.
 *
 * A recorded address stays with its station, recognised by provider id or,
 * when the provider changed the id, by name and postal address. It stays
 * reserved while that station is missing. A station with no record takes the
 * base slug or the first free `-N`; with nothing recorded this is the
 * assignment the published pages already have.
 *
 * @template {RoutableStation} T
 * @param {ReadonlyArray<T>} stations
 * @param {Readonly<SwissStationRoutes>} [recorded]
 * @returns {Array<{ station: T, zone: FuelZone, slug: string }>}
 */
export function assignSwissStationRoutes(stations, recorded = {}) {
  /** @type {Map<string, { station: T, zone: FuelZone, route: string }>} */
  const byIdentity = new Map();
  for (const station of stations) {
    if (!hasSwissStationPage(station)) continue;
    // Name and address, as in the generator that wrote the list. The build used to
    // add the brand: the two differ only for rows equal in name and address but not
    // in brand, and the generator already merges those.
    const identity = buildStationDedupKey(station);
    const zone = zoneForAddress(station.address);
    if (!zone || byIdentity.has(identity)) continue;
    byIdentity.set(identity, { station, zone, route: '' });
  }
  const pages = [...byIdentity.values()];
  const byId = new Map(pages.filter(({ station }) => station.id).map((page) => [page.station.id, page]));

  const memory = Object.entries(recorded).filter(([route]) => ROUTE_RE.test(route));
  const taken = new Set(memory.map(([route]) => route));
  const claimed = new Set();
  const claim = (page, route) => {
    if (!page || page.route || claimed.has(route) || !route.startsWith(`${page.zone}/`)) return;
    page.route = route;
    claimed.add(route);
  };
  for (const [route, holder] of memory) claim(byId.get(holder?.id), route);
  for (const [route, holder] of memory) claim(byIdentity.get(holder?.identity), route);

  for (const page of pages) {
    if (page.route) continue;
    const { brand, name, address } = page.station;
    const base = `${page.zone}/${buildStationSlug({ brand, name, address })}`;
    page.route = base;
    for (let suffix = 2; taken.has(page.route); suffix += 1) page.route = `${base}-${suffix}`;
    taken.add(page.route);
  }
  return pages.map(({ station, zone, route }) => ({ station, zone, slug: route.slice(zone.length + 1) }));
}

/**
 * The record to write with a snapshot: every address given so far, those of
 * stations missing today included.
 *
 * @param {ReadonlyArray<RoutableStation>} stations
 * @param {Readonly<SwissStationRoutes>} [recorded]
 * @returns {SwissStationRoutes}
 */
export function recordSwissStationRoutes(stations, recorded = {}) {
  const routes = Object.fromEntries(Object.entries(recorded).filter(([route]) => ROUTE_RE.test(route)));
  for (const { station, zone, slug } of assignSwissStationRoutes(stations, recorded)) {
    routes[`${zone}/${slug}`] = { id: String(station.id ?? ''), identity: buildStationDedupKey(station) };
  }
  // Sorted so that an unchanged refresh writes an unchanged record.
  return Object.fromEntries(Object.entries(routes).sort(([a], [b]) => (a < b ? -1 : 1)));
}
