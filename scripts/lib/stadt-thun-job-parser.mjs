/**
 * Città di Thun: jobs.thun.ch (Prospective careercenter 1004852). The list is
 * paged by `offset`; the structured data of an ad carries text, place and
 * publication date. Its `validThrough` is always the publication date plus 29
 * days, so nobody declared that deadline and it is not published. The teaching
 * posts of the schools are published by the canton (`ksml`).
 */
import {
  buildPublicVacancy, cleanText, collectPublicVacancies, publicEmployerMatchers,
  readJobPosting, withPublicReader, writtenSourceDate,
} from './public-employer-source.mjs';
import { prospectivePlatformFetch } from './prospective-platform-fetch.mjs';

export const STADT_THUN_KEY = 'stadt-thun';
export const STADT_THUN_EMPLOYER = Object.freeze({
  key: STADT_THUN_KEY,
  name: 'Stadt Thun',
  domain: 'thun.ch',
  portal: 'jobs.thun.ch',
  canton: 'BE',
  city: 'Thun',
  postalCode: '3600',
  origins: ['https://jobs.thun.ch'],
});

export const { isCompanyJob: isStadtThunJob, isTrustedDomain } = publicEmployerMatchers(STADT_THUN_EMPLOYER);

const PAGE_SIZE = 250;
const MAX_PAGES = 20;
export const stadtThunListingUrl = (offset) => `https://jobs.thun.ch/?lang=de&offset=${offset}&limit=${PAGE_SIZE}`;

/** The tiles of one page and the offsets its pager offers; `null` when the page has no job list. */
export function parseStadtThunListing(html = '') {
  if (!String(html).includes('id="joblist"')) return null;
  const tiles = String(html).split(/<a class="job[ "]/).slice(1).map((tile) => ({
    url: cleanText(/href="([^"]+)"/.exec(tile)?.[1]),
    title: cleanText(/<h2[^>]*>([\s\S]*?)<\/h2>/.exec(tile)?.[1]),
  }));
  const offsets = [...String(html).matchAll(/sendPagination\((\d+)\)/g)].map((match) => Number(match[1]));
  return { tiles, offsets };
}

export function fetchAllStadtThunJobs(options = {}) {
  const config = { origins: STADT_THUN_EMPLOYER.origins, fetchImpl: prospectivePlatformFetch() };
  return withPublicReader(options, config, async (read) => {
    const listing = new Map();
    const pending = [0];
    for (let index = 0; index < pending.length; index += 1) {
      // A pager that keeps offering new offsets is not the one we read.
      if (index >= MAX_PAGES) throw new Error(`stadt-thun: more than ${MAX_PAGES} listing pages`);
      const page = parseStadtThunListing((await read(stadtThunListingUrl(pending[index]))).body);
      if (!page) throw new Error('stadt-thun: page without its job list');
      // No total is stated: every tile must have yielded its post.
      const usable = page.tiles.filter((tile) => isTrustedDomain(tile.url) && tile.title);
      if (usable.length < page.tiles.length) {
        throw new Error(`stadt-thun: ${usable.length} posts read from ${page.tiles.length} tiles`);
      }
      for (const tile of usable) listing.set(tile.url, tile);
      pending.push(...page.offsets.filter((offset) => !pending.includes(offset)));
    }
    return collectPublicVacancies(STADT_THUN_EMPLOYER, [...listing.values()], async (entry) => {
      const posting = readJobPosting((await read(entry.url)).body);
      // The closing block names the person to call.
      const description = String(posting?.description || '').split(/\n\s*Kontakt\s*\n/)[0].trim();
      return buildPublicVacancy(STADT_THUN_EMPLOYER, {
        ...posting,
        id: new URL(entry.url).pathname.split('/').filter(Boolean).pop(),
        url: entry.url,
        title: entry.title,
        validThrough: writtenSourceDate(/Bewerbungsfrist:?\s*([^\n]+)/.exec(description)?.[1]),
        description,
      });
    }, options);
  });
}
