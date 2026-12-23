/**
 * Città di Winterthur: jobs.winterthur.ch (rexx systems). The whole board is
 * one table; its workload column holds search buckets, so the workload is read
 * from the title only.
 */
import {
  buildPublicVacancy, cleanText, collectPublicVacancies, publicEmployerMatchers,
  readJobPosting, withPublicReader,
} from './public-employer-source.mjs';

export const STADT_WINTERTHUR_KEY = 'stadt-winterthur';
export const STADT_WINTERTHUR_EMPLOYER = Object.freeze({
  key: STADT_WINTERTHUR_KEY,
  name: 'Stadt Winterthur',
  domain: 'winterthur.ch',
  portal: 'jobs.winterthur.ch',
  canton: 'ZH',
  city: 'Winterthur',
  postalCode: '8400',
  origins: ['https://jobs.winterthur.ch'],
});

export const { isCompanyJob: isStadtWinterthurJob, isTrustedDomain } = publicEmployerMatchers(STADT_WINTERTHUR_EMPLOYER);

export const STADT_WINTERTHUR_LISTING_URL = 'https://jobs.winterthur.ch/stellenangebote.html';

export function parseStadtWinterthurListing(html = '') {
  const table = /<table[^>]*id="joboffers"[^>]*>([\s\S]*?)<\/table>/.exec(html)?.[1];
  if (table === undefined) return { rows: 0, entries: [] };
  // Every row of the result body counts, whatever its class; the footer is not one.
  const body = /<tbody[^>]*>([\s\S]*?)<\/tbody>/.exec(table)?.[1]
    ?? table.replace(/<(thead|tfoot)\b[\s\S]*?<\/\1>/g, '');
  const rows = body.split(/<tr\b/).slice(1).filter((row) => /<td\b/.test(row)).length;
  const entries = [...table.matchAll(/<td class="real_table_col1">\s*<a href="([^"]*\?yid=(\d+))"[^>]*>([\s\S]*?)<\/a>/g)]
    .map(([, url, id, title]) => ({ url: cleanText(url), id, title: cleanText(title) }));
  return { rows, entries };
}

export function fetchAllStadtWinterthurJobs(options = {}) {
  const config = { origins: STADT_WINTERTHUR_EMPLOYER.origins, delayMs: 10_000 };
  return withPublicReader(options, config, async (read) => {
    const { rows, entries } = parseStadtWinterthurListing((await read(STADT_WINTERTHUR_LISTING_URL)).body);
    // The board states no total: every table row must have yielded its vacancy.
    if (entries.length < rows) throw new Error(`stadt-winterthur: ${entries.length} vacancies read from ${rows} rows`);
    return collectPublicVacancies(STADT_WINTERTHUR_EMPLOYER, entries, async (entry) => {
      const posting = readJobPosting((await read(entry.url)).body);
      return buildPublicVacancy(STADT_WINTERTHUR_EMPLOYER, { ...posting, ...entry, description: posting?.description });
    }, options);
  });
}
