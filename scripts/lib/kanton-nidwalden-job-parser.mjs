/**
 * Cantone Nidvaldo: the `stelle` posts of jobs.nw.ch (WordPress REST). The
 * canton's Solique board is empty. An ad has no structured data; a few are a
 * PDF. Its place is what its text labels as the workplace, else the seat: a
 * municipality mentioned in passing is not one.
 */
import {
  assertListingComplete, buildPublicVacancy, cleanText, collectPublicVacancies,
  publicEmployerMatchers, withPublicReader,
} from './public-employer-source.mjs';
import { htmlToText } from './hospital-custom-html-helpers.mjs';
import { extractPdfJobContentFromUrl } from './pdf-job-content.mjs';

export const KANTON_NIDWALDEN_KEY = 'kanton-nidwalden';
export const KANTON_NIDWALDEN_EMPLOYER = Object.freeze({
  key: KANTON_NIDWALDEN_KEY,
  name: 'Kanton Nidwalden',
  domain: 'nw.ch',
  portal: 'jobs.nw.ch',
  canton: 'NW',
  city: 'Stans',
  postalCode: '6371',
  streetAddress: 'Bahnhofplatz 3',
  origins: ['https://jobs.nw.ch'],
});

export const { isCompanyJob: isKantonNidwaldenJob, isTrustedDomain } = publicEmployerMatchers(KANTON_NIDWALDEN_EMPLOYER);

export const kantonNidwaldenListingUrl = (page) => `https://jobs.nw.ch/wp-json/wp/v2/stelle?per_page=100&page=${page}`;

/** Leases of the canton's bistro are advertised on the board; they are not employment. */
const NOT_A_VACANCY_RE = /(?<!\p{L})(?:Pacht|Pächter)/iu;

export function parseKantonNidwaldenListing(json = '') {
  const posts = JSON.parse(json);
  if (!Array.isArray(posts)) throw new Error('kanton-nidwalden: listing is not a list of posts');
  return posts.map((post) => ({
    id: String(post.id),
    url: String(post.link),
    title: cleanText(post.title?.rendered),
    datePosted: String(post.date || ''),
  })).filter((entry) => isTrustedDomain(entry.url));
}

/** The meta line (workload, start, unit) and the job sections, without the employer's own publicity. */
export function extractKantonNidwaldenBody(html = '') {
  const lines = htmlToText(html).split('\n').map((line) => line.trim()).filter(Boolean);
  const share = lines.findIndex((line) => /^Stelle Teilen/.test(line));
  if (share < 1) return { meta: '', description: '' };
  const after = (from, pattern) => lines.findIndex((line, i) => i > from && pattern.test(line));
  const start = after(share, /^(?:Aufgabe|Aufgaben)(?!\p{L})/u);
  const from = start < 0 ? share + 1 : start;
  const end = after(from, /^(?:Feierabend|Viel zu bieten|Nähere (?:Auskünfte|Informationen)|Personalamt)/);
  const meta = lines[share - 1];
  return { meta, description: [meta, ...lines.slice(from, end < 0 ? undefined : end)].join('\n') };
}

/** Text of a PDF ad from the bytes the paced reader already holds. */
function readPdfBytes(url, bytes) {
  return extractPdfJobContentFromUrl(url, {
    proxyRescue: false,
    fetchImpl: async () => new Response(bytes, { headers: { 'content-type': 'application/pdf' } }),
  });
}

export function fetchAllKantonNidwaldenJobs(options = {}) {
  const config = { origins: KANTON_NIDWALDEN_EMPLOYER.origins };
  const readPdf = options.readPdf || readPdfBytes;
  return withPublicReader(options, config, async (read) => {
    const listing = new Map();
    let declared = NaN;
    for (let page = 1; ; page += 1) {
      const result = await read(kantonNidwaldenListingUrl(page), { captureHeaders: ['x-wp-total'] });
      const posts = parseKantonNidwaldenListing(result.body);
      declared = Number(result.headers?.['x-wp-total'] || NaN);
      if (!Number.isFinite(declared)) throw new Error('kanton-nidwalden: listing without its declared total');
      const before = listing.size;
      // A post published while the pages are read shifts one onto the next page.
      for (const post of posts) listing.set(post.id, post);
      if (listing.size >= declared || listing.size === before) break;
    }
    assertListingComplete(KANTON_NIDWALDEN_EMPLOYER, [...listing.values()], declared);
    const entries = [...listing.values()].filter((entry) => !NOT_A_VACANCY_RE.test(entry.title));
    return collectPublicVacancies(KANTON_NIDWALDEN_EMPLOYER, entries, async (entry) => {
      const page = await read(entry.url, { captureBytes: true });
      let body;
      if (page.body.startsWith('%PDF')) {
        const pdf = await readPdf(page.url, page.bytes);
        if (!pdf.text) throw new Error(`PDF without text ${pdf.error || pdf.warning || ''}`.trim());
        body = { meta: '', description: pdf.text };
      } else {
        body = extractKantonNidwaldenBody(page.body);
      }
      return buildPublicVacancy(KANTON_NIDWALDEN_EMPLOYER, {
        ...entry,
        workload: body.meta,
        term: body.meta,
        description: body.description,
      });
    }, options);
  });
}
