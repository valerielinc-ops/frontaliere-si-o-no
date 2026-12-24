/**
 * Ticino zone of a Swiss station address.
 *
 * Shared by the build, which writes one page per station inside its zone, and
 * by the data generator, which records the address each station was given
 * (`scripts/lib/fuel-swiss-station-routes.mjs`): the two must agree on the zone.
 */

/** @typedef {typeof import('../../build-plugins/shared/fuelRouteSlugs.mjs').FUEL_ZONES[number]} FuelZone */

/**
 * Map a raw city string (from a station address) to a Ticino zone.
 * Cities outside the 5 canonical zones have no entry: those stations are
 * skipped from per-station page generation (we emit only Ticino stations).
 *
 * The mapping is case-insensitive and matches the city *exactly* (after
 * trimming). We do NOT do fuzzy partial matching to avoid false positives
 * (e.g. "Gondo" in Valais must not match "Gondo" anywhere).
 *
 * @type {Readonly<Record<string, FuelZone>>}
 */
export const FUEL_CITY_TO_ZONE = Object.freeze({
  // Chiasso zone (Mendrisiotto south)
  chiasso: 'chiasso',
  balerna: 'chiasso',
  coldrerio: 'chiasso',
  vacallo: 'chiasso',
  novazzano: 'chiasso',
  'morbio inferiore': 'chiasso',
  // Mendrisio
  mendrisio: 'mendrisio',
  stabio: 'mendrisio',
  'san pietro di stabio': 'mendrisio',
  serfontana: 'mendrisio',
  // Lugano (Luganese)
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
  // Bellinzona (incl. Moesano)
  bellinzona: 'bellinzona',
  giubiasco: 'bellinzona',
  arbedo: 'bellinzona',
  roveredo: 'bellinzona',
  grono: 'bellinzona',
  'san vittore': 'bellinzona',
  cama: 'bellinzona',
  // Locarno (incl. Vallemaggia, Gambarogno)
  locarno: 'locarno',
  brissago: 'locarno',
  'vira (gambarogno)': 'locarno',
  gordevio: 'locarno',
  giumaglio: 'locarno',
});

/**
 * Extract the city name from the tail of a station address string.
 * Heuristic: "...Via Foo 12, 6830 Chiasso" → "Chiasso".
 * Returns the lowercase city or null when the pattern doesn't match.
 *
 * @param {string | null | undefined} address
 * @returns {string | null}
 */
export function extractCityFromAddress(address) {
  if (!address) return null;
  const last = (address.split(',').pop() ?? '').trim();
  // Strip leading postal code (e.g. "6830 Chiasso" → "Chiasso")
  const withoutCap = last.replace(/^\d{4,5}\s+/, '').trim();
  return withoutCap.toLowerCase() || null;
}

/**
 * Resolve the Ticino zone for a raw station address.
 *
 * @param {string | null | undefined} address
 * @returns {FuelZone | null}
 */
export function zoneForAddress(address) {
  const city = extractCityFromAddress(address);
  return city && Object.hasOwn(FUEL_CITY_TO_ZONE, city) ? FUEL_CITY_TO_ZONE[city] : null;
}
