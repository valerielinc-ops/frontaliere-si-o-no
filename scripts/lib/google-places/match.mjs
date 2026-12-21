import { haversineKm } from '../haversine.mjs';

function normalize(value) {
  return typeof value === 'string'
    ? value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim()
    : '';
}

function validLocation(point) {
  return Number.isFinite(point?.latitude) && Math.abs(point.latitude) <= 90
    && Number.isFinite(point?.longitude) && Math.abs(point.longitude) <= 180;
}

function addressComponent(place, type) {
  const component = Array.isArray(place.addressComponents)
    ? place.addressComponents.find(item => Array.isArray(item?.types) && item.types.includes(type))
    : null;
  return component?.shortText || component?.longText;
}

/** Require matching identity and an independently known seat within 150 metres. */
export function matchPlace(site, places) {
  const name = normalize(site?.name);
  if (!name || !validLocation(site?.location) || !Array.isArray(places)) return null;
  const expected = new Set(name.split(' '));
  const matches = [];
  for (const place of places) {
    const actual = normalize(place?.displayName?.text);
    if (!place?.id || !actual || !validLocation(place.location)) continue;
    const distance = haversineKm(site.location.latitude, site.location.longitude,
      place.location.latitude, place.location.longitude);
    if (distance > 0.15) continue;
    const actualWords = new Set(actual.split(' '));
    const common = [...expected].filter(word => actualWords.has(word)).length;
    const exact = name === actual;
    if (!exact && (common < 2 || common / Math.max(expected.size, actualWords.size) < 0.75)) continue;
    const street = normalize(addressComponent(place, 'route'));
    const postcode = normalize(addressComponent(place, 'postal_code'));
    const country = normalize(addressComponent(place, 'country'));
    const number = normalize(addressComponent(place, 'street_number'));
    const pairs = [[normalize(site.street), street], [normalize(site.postcode), postcode],
      [normalize(site.countryCode), country], [normalize(site.streetNumber), number]];
    if (pairs.some(([a, b]) => a && b && a !== b)) continue;
    const corroborated = pairs.filter(([a, b]) => a && b && a === b).length;
    if (!exact && corroborated === 0) continue;
    matches.push({ place, score: (exact ? 10 : 0) + corroborated });
  }
  matches.sort((a, b) => b.score - a.score);
  if (!matches.length || (matches.length > 1 && matches[0].score - matches[1].score < 2)) return null;
  return matches[0].place;
}
