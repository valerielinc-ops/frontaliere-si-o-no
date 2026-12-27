/**
 * SHIELDTEC vacancy pages (WordPress/Elementor, no JobPosting markup).
 *
 * Above the ad body the page prints «Ab sofort | Sevelen, CH» (or
 * «Ab sofort | Vollzeit | Buford, USA»): that line is the workplace. The title
 * is in `<title>`; the `<h1>` is the slogan «Deine Stärke. Dein Team.» and the
 * listing link reads «Details», so neither names the vacancy.
 */
import { decodeEntities } from './entities.mjs';

const HEADER_LINE_RX = /<div class="elementor-shortcode">([^<]*\|[^<]*)<\/div>/gi;
const TITLE_RX = /<title>([^<]+)<\/title>/i;
const SITE_SUFFIX_RX = /\s+[-–—|]\s+Shieldtec\s*$/i;
const SWISS_COUNTRY_RX = /^(?:CH|Schweiz|Switzerland)$/i;

/**
 * @param {any} detail the generic extractor's reading of the same page
 * @param {string} html
 * @returns {any} `detail` unchanged when the page lacks the title or the workplace line
 */
export function applyShieldtecVacancyHeader(detail, html = '') {
  const source = String(html || '');
  const documentTitle = decodeEntities(TITLE_RX.exec(source)?.[1] || '').trim();
  const places = new Set([...source.matchAll(HEADER_LINE_RX)]
    .map(([, line]) => decodeEntities(line).split('|').pop().replace(/\s+/g, ' ').trim()));
  const [place] = places;
  const workplace = places.size === 1 ? /^([^,]+),\s*(\p{L}+)$/u.exec(place) : null;
  if (!SITE_SUFFIX_RX.test(documentTitle) || !workplace) return detail;

  const [, locality, country] = workplace;
  const swiss = SWISS_COUNTRY_RX.test(country);
  const addressCountry = swiss ? 'CH' : country;
  const location = swiss ? locality : place;
  return {
    ...detail,
    title: documentTitle.replace(SITE_SUFFIX_RX, ''),
    location,
    addressLocality: locality,
    addressRegion: '',
    addressCountry,
    country: addressCountry,
    postalCode: '',
    streetAddress: '',
    locationCandidates: [{ location, addressLocality: locality, addressCountry }],
    // The source itself places the vacancy abroad: a filtered row, not a failed read.
    declaredForeignWorkplace: !swiss,
  };
}
