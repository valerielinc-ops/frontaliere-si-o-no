/**
 * Cantone Appenzello Esterno: the Solique board that ar.ch embeds. It states no
 * total, so every page it links is read.
 */
import {
  buildPublicVacancy, collectPublicVacancies, publicEmployerMatchers,
  readJobPosting, withPublicReader,
} from './public-employer-source.mjs';
import { extractSoliqueDetailContent, parseSoliqueListing } from './solique-common.mjs';

export const KANTON_APPENZELL_AR_KEY = 'kanton-appenzell-ausserrhoden';
const BOARD = 'https://live.solique.ch/kanton-appenzell-ausserrhoden/';
export const KANTON_APPENZELL_AR_EMPLOYER = Object.freeze({
  key: KANTON_APPENZELL_AR_KEY,
  name: 'Kanton Appenzell Ausserrhoden',
  domain: 'ar.ch',
  portal: 'ar.ch',
  canton: 'AR',
  city: 'Herisau',
  postalCode: '9102',
  origins: ['https://live.solique.ch'],
  urlPrefixes: [BOARD],
});

export const { isCompanyJob: isKantonAppenzellArJob, isTrustedDomain } = publicEmployerMatchers(KANTON_APPENZELL_AR_EMPLOYER);

export const kantonAppenzellArListingUrl = (page) => (page > 1 ? `${BOARD}?page=${page}` : BOARD);

export function parseKantonAppenzellArListing(html = '', page = 1) {
  const entries = parseSoliqueListing(html).map((tile) => ({
    id: tile.id,
    url: `${BOARD}job/details/${tile.id}`,
    title: tile.title,
    location: tile.location,
    workload: tile.minPct ? `${tile.minPct}${tile.maxPct ? `-${tile.maxPct}` : ''}%` : '',
  }));
  return { entries, hasNext: html.includes(`href="?page=${page + 1}"`) };
}

export function fetchAllKantonAppenzellArJobs(options = {}) {
  const config = { origins: KANTON_APPENZELL_AR_EMPLOYER.origins };
  return withPublicReader(options, config, async (read) => {
    const listing = new Map();
    for (let page = 1; ; page += 1) {
      const { entries, hasNext } = parseKantonAppenzellArListing((await read(kantonAppenzellArListingUrl(page))).body, page);
      // A linked page that lists nothing is a broken read, not the end of the board.
      if (page > 1 && !entries.length) throw new Error(`kanton-appenzell-ausserrhoden: listing page ${page} is empty`);
      for (const entry of entries) listing.set(entry.id, entry);
      if (!hasNext) break;
    }
    return collectPublicVacancies(KANTON_APPENZELL_AR_EMPLOYER, [...listing.values()], async (entry) => {
      const html = (await read(entry.url)).body;
      const posting = readJobPosting(html);
      return buildPublicVacancy(KANTON_APPENZELL_AR_EMPLOYER, {
        ...posting,
        ...entry,
        description: extractSoliqueDetailContent(html),
        places: [...(posting?.places || []), { locality: entry.location }],
      });
    });
  });
}
