/**
 * Work sites of Swiss employers that are not in Switzerland.
 *
 * «Neuenburg am Rhein» is a German town: read by its first word it lands in the
 * canton of Neuchâtel. The page keeps the address it has; what the reader and
 * the JobPosting say about the place must be the German one. Listed one by one,
 * each with a source: nothing here is inferred.
 */

/**
 * @typedef {{ addressLocality: string, postalCode: string, addressRegion: string,
 *   addressCountry: string, streetAddressByCompany: Record<string, string>,
 *   countryName: { it: string, en: string, de: string, fr: string } }} ForeignWorkSite
 */

/** @type {ReadonlyArray<ForeignWorkSite>} */
export const FOREIGN_WORK_SITES = Object.freeze([
  {
    addressLocality: 'Neuenburg am Rhein',
    // Postal code: https://www.neuenburg.de/Startseite/service/Impressum.html
    postalCode: '79395',
    addressRegion: 'BW',
    addressCountry: 'DE',
    // Street as written in the employer's own ads.
    streetAddressByCompany: { 'migros-ticino': 'Hans-Buck-Straße 3' },
    countryName: { it: 'Germania', en: 'Germany', de: 'Deutschland', fr: 'Allemagne' },
  },
]);

/**
 * The listed site a location text names, or null. The text must be the town
 * itself (optionally followed by a country or postal tail), not a mention.
 *
 * @param {unknown} location
 * @returns {ForeignWorkSite | null}
 */
export function foreignWorkSite(location) {
  const text = String(location ?? '').trim().toLowerCase();
  if (!text) return null;
  return FOREIGN_WORK_SITES.find((site) => {
    const town = site.addressLocality.toLowerCase();
    return text === town || text.startsWith(`${town},`) || text.startsWith(`${town} (`);
  }) || null;
}

/**
 * «Neuenburg am Rhein (Germania)».
 *
 * @param {ForeignWorkSite} site
 * @param {string} [locale]
 */
export function foreignWorkSiteLabel(site, locale = 'it') {
  const country = site.countryName[/** @type {'it'|'en'|'de'|'fr'} */ (locale)] || site.countryName.it;
  return `${site.addressLocality} (${country})`;
}
