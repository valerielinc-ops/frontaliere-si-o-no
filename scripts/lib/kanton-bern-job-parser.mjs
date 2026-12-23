/**
 * Cantone Berna: the canton's own board, jobs.apps.be.ch (Prospective
 * careercenter 1001760). The board also lists the university, PHBern and the
 * Berner Fachhochschule, which are separate employers and are left out.
 * Teaching posts of the cantonal schools are published elsewhere (`ksml`).
 */
import {
  assertListingComplete, buildPublicVacancy, cleanText, collectPublicVacancies,
  publicEmployerMatchers, readJobPosting, withPublicReader,
} from './public-employer-source.mjs';
import { prospectivePlatformFetch } from './prospective-platform-fetch.mjs';

export const KANTON_BERN_KEY = 'kanton-bern';
export const KANTON_BERN_EMPLOYER = Object.freeze({
  key: KANTON_BERN_KEY,
  name: 'Kanton Bern',
  domain: 'be.ch',
  portal: 'jobs.apps.be.ch',
  canton: 'BE',
  city: 'Bern',
  postalCode: '3011',
  origins: ['https://jobs.apps.be.ch', 'https://www.jobs.apps.be.ch'],
});

export const { isCompanyJob: isKantonBernJob, isTrustedDomain } = publicEmployerMatchers(KANTON_BERN_EMPLOYER);

const PAGE_SIZE = 250;
const OTHER_EMPLOYERS_RE = /^(?:Universität Bern|PHBern|Berner Fachhochschule)$/i;
export const kantonBernListingUrl = (offset) => `https://jobs.apps.be.ch/?lang=de&offset=${offset}&limit=${PAGE_SIZE}`;

/** Every tile of one listing page, the other employers included, plus the total the board declares. */
export function parseKantonBernListing(html = '') {
  const declared = Number(/<b>\s*(\d+)\s*<\/b>\s*Treffer/.exec(html)?.[1] ?? NaN);
  const tiles = String(html).split(/<a class="job"/).slice(1).map((tile) => ({
    url: cleanText(/href="([^"]+)"/.exec(tile)?.[1]),
    title: cleanText(/<h5[^>]*>([\s\S]*?)<\/h5>/.exec(tile)?.[1]),
    organisation: cleanText(/id="level1"[^>]*>([\s\S]*?)<\/span>/.exec(tile)?.[1]),
    location: cleanText(/class="location"[^>]*>\s*<span>([\s\S]*?)<\/span>/.exec(tile)?.[1]),
  })).filter((tile) => URL.canParse(tile.url));
  return { declared, tiles };
}

const isCantonalTile = (tile) => isTrustedDomain(tile.url) && !OTHER_EMPLOYERS_RE.test(tile.organisation);

export function fetchAllKantonBernJobs(options = {}) {
  const config = { origins: KANTON_BERN_EMPLOYER.origins, delayMs: 10_000, fetchImpl: prospectivePlatformFetch() };
  return withPublicReader(options, config, async (read) => {
    const tiles = new Map();
    let declared = NaN;
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = parseKantonBernListing((await read(kantonBernListingUrl(offset))).body);
      if (!Number.isFinite(page.declared)) throw new Error('kanton-bern: listing without its declared total');
      declared = page.declared;
      const before = tiles.size;
      for (const tile of page.tiles) tiles.set(tile.url, tile);
      if (tiles.size >= declared || tiles.size === before) break;
    }
    assertListingComplete(KANTON_BERN_EMPLOYER, [...tiles.values()], declared);
    const entries = [...tiles.values()].filter(isCantonalTile);
    console.log(`  kanton-bern: board declares ${declared}, ${entries.length} of the cantonal administration`);
    return collectPublicVacancies(KANTON_BERN_EMPLOYER, entries, async (entry) => {
      const posting = readJobPosting((await read(entry.url)).body);
      return buildPublicVacancy(KANTON_BERN_EMPLOYER, {
        ...posting,
        id: new URL(entry.url).pathname.split('/').filter(Boolean).pop(),
        url: entry.url,
        title: entry.title,
        description: posting?.description,
        places: [...(posting?.places || []), { locality: entry.location }],
      });
    });
  });
}
