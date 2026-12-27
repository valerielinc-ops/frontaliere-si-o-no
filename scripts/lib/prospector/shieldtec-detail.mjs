/**
 * SHIELDTEC vacancy pages (WordPress/Elementor, no JobPosting markup).
 *
 * Above the ad body the page prints «Ab sofort | Sevelen, CH» (or
 * «Ab sofort | Vollzeit | Buford, USA»): that line is the workplace. The title
 * is in `<title>`; the `<h1>` is the slogan «Deine Stärke. Dein Team.» and the
 * listing link reads «Details», so neither names the vacancy.
 */
import { isKnownSwissMunicipalityInCanton, normalizeSwissCantonCode } from '../target-swiss-locations.mjs';
import { decodeEntities } from './entities.mjs';
import { isExplicitlyForeign } from './location-evidence.mjs';

const HEADER_LINE_RX = /<div class="elementor-shortcode">([^<]*\|[^<]*)<\/div>/gi;
const TITLE_RX = /<title>([^<]+)<\/title>/i;
const SITE_SUFFIX_RX = /\s+[-–—|]\s+Shieldtec\s*$/i;
const ABROAD_SUFFIX_RX = /^(?:(?:im )?ausland|estero|(?:à l['’])?[ée]tranger|abroad)$/i;
const SWISS_COUNTRY_RX = /^(?:CH|Schweiz|Switzerland|Suisse|Svizzera|Svizra)$/i;

/**
 * What the workplace line says about the country. The line may end on the
 * canton instead («Sevelen, SG»): several canton codes are also country codes,
 * so the town must lie in that canton. Null when it says neither.
 */
function readWorkplace(place = '') {
  const match = /^([^,]+),\s*([^,]+)$/.exec(place);
  if (!match) return null;
  const [, locality, suffix] = match;
  if (SWISS_COUNTRY_RX.test(suffix)) return { locality, swiss: true, canton: '' };
  const canton = normalizeSwissCantonCode(suffix);
  if (canton && isKnownSwissMunicipalityInCanton(locality, canton, { allowOfficialLocality: true })) {
    return { locality, swiss: true, canton };
  }
  // `FR` is Fribourg or France: an unknown town there stays unread, not abroad.
  if (canton) return null;
  return ABROAD_SUFFIX_RX.test(suffix) || isExplicitlyForeign(place)
    ? { locality, swiss: false, canton: '', country: suffix }
    : null;
}

/**
 * @param {any} detail the generic extractor's reading of the same page
 * @param {string} html
 * @returns {any} `detail` unchanged when the page lacks the title or a readable workplace line
 */
export function applyShieldtecVacancyHeader(detail, html = '') {
  const source = String(html || '');
  const documentTitle = decodeEntities(TITLE_RX.exec(source)?.[1] || '').trim();
  const places = new Set([...source.matchAll(HEADER_LINE_RX)]
    .map(([, line]) => decodeEntities(line).split('|').pop().replace(/\s+/g, ' ').trim()));
  const [place] = places;
  const workplace = places.size === 1 ? readWorkplace(place) : null;
  if (!SITE_SUFFIX_RX.test(documentTitle) || !workplace) return detail;

  const { locality, swiss, canton } = workplace;
  const addressCountry = swiss ? 'CH' : workplace.country;
  const location = swiss ? locality : place;
  return {
    ...detail,
    title: documentTitle.replace(SITE_SUFFIX_RX, ''),
    location,
    addressLocality: locality,
    addressRegion: canton,
    addressCountry,
    country: addressCountry,
    postalCode: '',
    streetAddress: '',
    locationCandidates: [{ location, addressLocality: locality, addressRegion: canton, addressCountry }],
    // The source itself places the vacancy abroad: a filtered row, not a failed read.
    declaredForeignWorkplace: !swiss,
  };
}
