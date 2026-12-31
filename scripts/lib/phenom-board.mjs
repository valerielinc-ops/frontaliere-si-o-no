/**
 * Swiss vacancies of a public careers site on the Phenom platform.
 *
 * The search page carries its results as JSON in the HTML, ten at a time. The
 * country filter survives on the following pages only without `s=1`: with it
 * the server answers for the whole world, so the total is checked on each page.
 */
import { normalizeJobCategory } from '../../services/jobCategoryNormalization.mjs';
import { htmlToTextLines } from './html-to-text-lines.mjs';
import { extractPhenomDdo } from './hugo-boss-job-parser.mjs';
import {
  assertListingComplete,
  buildPublicVacancy,
  collectPublicVacancies,
  withPublicReader,
} from './public-employer-source.mjs';
import { canonicalSwissCityName } from './target-swiss-locations.mjs';

const PAGE_SIZE = 10;
const MAX_PAGES = 40;
/** One reading of the list, plus two more when vacancies are missing. */
const MAX_LISTING_READINGS = 3;

/** «Corsier-sur-Vevey, Vaud, Switzerland» as a workplace, `null` when it is abroad. */
function swissPlace(text) {
  const parts = String(text || '').split(',').map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2 || parts.at(-1) !== 'Switzerland') return null;
  return { locality: canonicalSwissCityName(parts[0]), addressRegion: parts.length > 2 ? parts.at(-2) : '', addressCountry: 'CH' };
}

/** One search page: the declared total and its rows. */
export function parsePhenomSearchPage(employer, html = '') {
  const search = extractPhenomDdo(html)?.eagerLoadRefineSearch;
  const rows = search?.data?.jobs;
  if (!Array.isArray(rows) || !Number.isInteger(search.totalHits)) {
    throw new Error(`${employer.key}: search page without results data`);
  }
  return {
    total: search.totalHits,
    entries: rows.map((row) => ({
      id: String(row.jobId || ''),
      url: `${employer.boardUrl}/job/${row.jobId}/`,
      title: row.title,
      places: [row.location, ...(row.multi_location || [])].map(swissPlace).filter(Boolean),
      datePosted: row.postedDate,
      fullTime: /^full[ -]?time$/i.test(row.type || ''),
      category: row.category,
    })).filter((entry) => /^\d+$/.test(entry.id)),
  };
}

/** The title first: the site's own groups are broad («Commercial Operations» is sales, not engineering). */
function categoryOf({ title, category }) {
  const byTitle = normalizeJobCategory('', title);
  return byTitle === 'other' ? normalizeJobCategory(String(category || '').replace(/\boperations\b/i, ''), '') : byTitle;
}

/**
 * The order of the results is not stable between requests: a vacancy can show
 * on two pages while another shows on none. Read the list again and join the
 * readings by id; a list still short after that is refused as incomplete.
 */
async function readListing(employer, read) {
  const entries = new Map();
  let total = null;
  for (let reading = 0; reading < MAX_LISTING_READINGS && (total === null || entries.size < total); reading += 1) {
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const from = page * PAGE_SIZE;
      const { body } = await read(`${employer.boardUrl}/search-results?qcountry=Switzerland${from ? `&from=${from}` : ''}`);
      const result = parsePhenomSearchPage(employer, body);
      total ??= result.total;
      if (result.total !== total) throw new Error(`${employer.key}: the total changed from ${total} to ${result.total} while reading`);
      for (const entry of result.entries) entries.set(entry.id, entry);
      if (entries.size >= total || from + PAGE_SIZE >= total || !result.entries.length) break;
    }
  }
  const listed = [...entries.values()];
  assertListingComplete(employer, listed, total);
  // A post open in several countries may be listed under a foreign one only.
  const swiss = listed.filter((entry) => entry.places.length);
  if (listed.length && !swiss.length) throw new Error(`${employer.key}: no listed vacancy names a Swiss place, the source may have changed`);
  return swiss;
}

/** `employer.boardUrl` is the site with its country and language: `https://host/global/en`. */
export function fetchPhenomVacancies(employer, options = {}) {
  return withPublicReader(options, { origins: employer.origins }, async (read) => {
    const entries = await readListing(employer, read);
    return collectPublicVacancies(employer, entries, async (entry) => {
      const ad = extractPhenomDdo((await read(entry.url)).body)?.jobDetail?.data?.job;
      if (String(ad?.jobId) !== entry.id) throw new Error(`${employer.key}: no vacancy data on ${entry.url}`);
      const vacancy = buildPublicVacancy(employer, {
        ...entry,
        // «#LI-Hybrid» tags are for the copy of the ad on another network.
        description: htmlToTextLines(ad.description).replace(/\s*#LI-[\w-]+/g, ''),
        workload: `${entry.title} ${entry.fullTime ? '100 %' : ''}`,
      });
      return vacancy && {
        ...vacancy,
        category: categoryOf(entry),
        sector: employer.sector,
      };
    }, options);
  });
}
