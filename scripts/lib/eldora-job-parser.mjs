/**
 * Eldora (staff and school restaurants) publishes its softgarden board as one
 * JSON feed of `JobPosting` records, each with the full text of the ad.
 */
import { normalizeJobCategory } from '../../services/jobCategoryNormalization.mjs';
import { htmlToTextLines } from './html-to-text-lines.mjs';
import {
  assertListingComplete,
  buildPublicVacancy,
  collectPublicVacancies,
  publicEmployerMatchers,
  resolvePublicWorkplace,
  withPublicReader,
} from './public-employer-source.mjs';
import { normalizeSwissCantonCode } from './target-swiss-locations.mjs';
import { VacancyLocationError } from './vacancy-location-exclusion.mjs';

export const ELDORA_KEY = 'eldora';
const ORIGIN = 'https://groupeeldora.career.softgarden.de';
export const ELDORA_FEED_URL = `${ORIGIN}/jobs.feed.json`;
export const ELDORA_EMPLOYER = Object.freeze({
  key: ELDORA_KEY,
  name: 'Eldora',
  domain: 'eldora.ch',
  portal: 'groupeeldora.career.softgarden.de',
  canton: 'VD',
  city: 'Rolle',
  postalCode: '1180',
  streetAddress: '',
  origins: [ORIGIN],
  urlPrefixes: [`${ORIGIN}/jobs/`],
});
export const { isCompanyJob: isEldoraJob, isTrustedDomain: isEldoraTrustedDomain } = publicEmployerMatchers(ELDORA_EMPLOYER);

const KITCHEN_RX = /cuisin|k[oö]ch|chef|restaura|gastro|service/i;

/**
 * Where the ad is. Some name only the canton in their data and the town in the
 * text («Rejoins notre équipe à St-Maurice»): that town counts when it lies in
 * the stated canton. The group's seat never stands in for another canton.
 */
function workplace(id, address = {}, description) {
  if (address.addressLocality) return address;
  const canton = normalizeSwissCantonCode(address.addressRegion);
  const locality = /équipe à (\p{Lu}[\p{L}.'’-]+(?: \p{Lu}[\p{L}'’-]+)*)/u.exec(description)?.[1];
  const named = { ...address, addressLocality: locality };
  if (locality && canton && resolvePublicWorkplace(named, { canton }).canton === canton) return named;
  if (canton !== ELDORA_EMPLOYER.canton) {
    throw new VacancyLocationError(id, 'unverifiable', { sourceLocation: address.addressRegion });
  }
  return address;
}

export function parseEldoraFeed(body = '') {
  const feed = JSON.parse(body);
  if (!Array.isArray(feed?.dataFeedElement)) throw new Error('eldora: the feed has no list of vacancies');
  const entries = feed.dataFeedElement.map(({ item }) => {
    const url = String(item?.['@id'] || '').replace(/#.*$/, '');
    return { id: /\/jobs\/(\d+)\//.exec(url)?.[1] || '', url, posting: item };
  }).filter((entry) => entry.id && isEldoraTrustedDomain(entry.url));
  assertListingComplete(ELDORA_EMPLOYER, entries, feed.numberOfItems);
  return entries;
}

export function buildEldoraVacancy({ id, url, posting }) {
  const description = htmlToTextLines(posting.description);
  const vacancy = buildPublicVacancy(ELDORA_EMPLOYER, {
    id,
    url,
    title: posting.title,
    description,
    // Eldora SA and Eldora AG are one employer for a reader; Menu and More is not.
    company: /^eldora\b/i.test(posting.hiringOrganization?.name || 'Eldora') ? '' : posting.hiringOrganization.name,
    places: [workplace(id, posting.jobLocation?.address, description)],
    datePosted: posting.datePosted,
    // `validThrough` is always two years after publication: not a deadline.
  });
  return vacancy && {
    ...vacancy,
    category: normalizeJobCategory('', KITCHEN_RX.test(vacancy.title) ? 'hospitality' : vacancy.title),
    sector: 'Ristorazione',
  };
}

export function fetchAllEldoraJobs(options = {}) {
  return withPublicReader(options, { origins: ELDORA_EMPLOYER.origins }, async (read) => (
    collectPublicVacancies(ELDORA_EMPLOYER, parseEldoraFeed((await read(ELDORA_FEED_URL)).body), buildEldoraVacancy, options)
  ));
}
