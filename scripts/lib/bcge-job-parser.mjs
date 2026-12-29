/**
 * Banque Cantonale de Genève. The list page carries every offer in its
 * `__NEXT_DATA__` block (the visible pages only slice it) and each offer page
 * carries the full text.
 */
import { normalizeJobCategory } from '../../services/jobCategoryNormalization.mjs';
import { htmlToTextLines } from './html-to-text-lines.mjs';
import {
  assertListingComplete,
  buildPublicVacancy,
  collectPublicVacancies,
  publicEmployerMatchers,
  withPublicReader,
} from './public-employer-source.mjs';

export const BCGE_KEY = 'bcge';
const ORIGIN = 'https://jobs.bcge.ch';
export const BCGE_LISTING_URL = `${ORIGIN}/fr`;
export const BCGE_EMPLOYER = Object.freeze({
  key: BCGE_KEY,
  name: 'Banque Cantonale de Genève',
  domain: 'bcge.ch',
  portal: 'jobs.bcge.ch',
  canton: 'GE',
  city: 'Genève',
  postalCode: '1204',
  streetAddress: 'Quai de l’Ile 17',
  origins: [ORIGIN],
  // locale-segment-ok: the bank's own vacancy route, published in French only
  urlPrefixes: [`${ORIGIN}/fr/nos-offres/`],
});
export const { isCompanyJob: isBcgeJob, isTrustedDomain: isBcgeTrustedDomain } = publicEmployerMatchers(BCGE_EMPLOYER);

function pageProps(html) {
  const block = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(String(html || ''))?.[1];
  const props = block && JSON.parse(block)?.props?.pageProps;
  if (!props) throw new Error('bcge: page without data block');
  return props;
}

const stated = (offer, id) => offer.information?.find((field) => field.id === id)?.value || '';

export function parseBcgeListing(html = '') {
  const { offers } = pageProps(html);
  if (!Array.isArray(offers)) throw new Error('bcge: the page lists no offers');
  const entries = offers.map((offer) => ({ id: String(offer.id), url: String(offer.uri || '') }))
    .filter((entry) => /^\d+$/.test(entry.id) && isBcgeTrustedDomain(entry.url));
  assertListingComplete(BCGE_EMPLOYER, entries, offers.length);
  return entries;
}

export function parseBcgeOffer(html = '', entry) {
  const { offer } = pageProps(html);
  if (String(offer?.id) !== entry.id) throw new Error(`bcge: unexpected offer on ${entry.url}`);
  const vacancy = buildPublicVacancy(BCGE_EMPLOYER, {
    ...entry,
    title: offer.title,
    // A template field the bank left unfilled in some ads.
    description: htmlToTextLines(offer.content).replace(/\s*\[Nom du [^\]]*\]/g, ''),
    listed: stated(offer, 'lieu-travail'),
    workload: stated(offer, 'taux-occupation'),
    term: stated(offer, 'type-contrat'),
    datePosted: offer.dateFrom,
    sourceLang: 'fr',
  });
  if (!vacancy) return null;
  const category = normalizeJobCategory(offer.job?.title, offer.title);
  return { ...vacancy, category: category === 'other' ? 'finance' : category, sector: 'Banca / Finanza' };
}

export function fetchAllBcgeJobs(options = {}) {
  return withPublicReader(options, { origins: BCGE_EMPLOYER.origins }, async (read) => {
    const entries = parseBcgeListing((await read(BCGE_LISTING_URL)).body);
    return collectPublicVacancies(BCGE_EMPLOYER, entries, async (entry) => (
      parseBcgeOffer((await read(entry.url)).body, entry)
    ), options);
  });
}
