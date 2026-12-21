// https://developers.google.com/maps/documentation/places/web-service/data-fields
// https://developers.google.com/maps/billing-and-pricing/pricing
// Prices are upper bounds from the first paid global tier, in micro-USD per event.
const rates = {
  details: [
    ['5C36-E272-E88F', Infinity, 0], ['6E05-E1C3-8D85', 10_000, 5_000],
    ['4ED6-464A-2AFC', 5_000, 17_000], ['2D9A-3DE0-3766', 1_000, 20_000],
    ['EB23-5ECC-F753', 1_000, 25_000],
  ],
  text: [
    ['635D-A9DD-C520', Infinity, 0], null, ['4FDA-34B1-A910', 5_000, 32_000],
    ['E967-44BC-B44D', 1_000, 35_000], ['120C-BEC3-B48F', 1_000, 40_000],
  ],
  nearby: [
    null, null, ['99F9-A108-83A6', 5_000, 32_000], ['772E-9975-BE34', 1_000, 35_000],
    ['F20E-7034-0EF7', 1_000, 40_000],
  ],
};
const tiers = [
  ['id', 'name', 'attributions'],
  ['addressComponents', 'formattedAddress', 'location', 'postalAddress', 'shortFormattedAddress', 'types', 'viewport'],
  ['accessibilityOptions', 'businessStatus', 'displayName', 'googleMapsUri', 'primaryType', 'utcOffsetMinutes'],
  ['currentOpeningHours', 'currentSecondaryOpeningHours', 'internationalPhoneNumber', 'nationalPhoneNumber',
    'regularOpeningHours', 'regularSecondaryOpeningHours', 'websiteUri'],
  ['parkingOptions', 'paymentOptions'],
];
const fieldTiers = new Map(tiers.flatMap((fields, tier) => fields.map(field => [field, tier])));
const skuTables = Object.fromEntries(Object.entries(rates).map(([method, entries]) => [method, entries.map(entry => {
  if (!entry) return null;
  const [id, freeUnits, unitMicros] = entry;
  return Object.freeze({ id, freeUnits, unitMicros });
})]));
export const PLACES_SKUS = Object.freeze(Object.fromEntries(Object.values(skuTables).flat().filter(Boolean).map(sku => [sku.id, sku])));

export function classifyPlacesMask(method, mask) {
  if (!Object.hasOwn(skuTables, method) || typeof mask !== 'string') throw new TypeError('Invalid Places method or mask');
  const paths = mask.split(',').map(path => path.trim());
  const tiersByPath = paths.map(path => {
    if (method === 'text' && path === 'nextPageToken') return 0;
    const field = method === 'details' ? path : path.startsWith('places.') ? path.slice(7) : '';
    const tier = fieldTiers.get(field);
    if (tier === undefined) throw new TypeError('Unsupported Places response field');
    if (method === 'nearby' || (method === 'text' && tier === 1)) return Math.max(tier, 2);
    return tier;
  });
  return Object.freeze({ ...skuTables[method][Math.max(...tiersByPath)], mask: [...new Set(paths)].join(',') });
}
