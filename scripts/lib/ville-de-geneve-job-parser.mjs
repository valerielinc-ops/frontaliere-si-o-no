/**
 * Città di Ginevra: the job table of geneve.ch. One server-rendered page lists
 * every open post; a pager, should one appear, is followed. The portal declares
 * no total and no publication date. An ad has no structured data and no
 * workplace field: the place is an address the job text writes out (street,
 * number, postcode and town), and the seat serves an ad that writes none.
 *
 * The box of conditions names a service's telephone or mailbox: only the
 * deadline, the starting date and the salary class are kept from it.
 */
import {
  assertListingComplete,
  buildPublicVacancy,
  cleanText,
  collectPublicVacancies,
  isoSourceDate,
  publicEmployerMatchers,
  withPublicReader,
} from './public-employer-source.mjs';
import { decodeEntities, htmlToText } from './hospital-custom-html-helpers.mjs';
import { withoutContactLines } from './etat-de-geneve-job-parser.mjs';

export const VILLE_DE_GENEVE_KEY = 'ville-de-geneve';
export const VILLE_DE_GENEVE_EMPLOYER = Object.freeze({
  key: VILLE_DE_GENEVE_KEY,
  name: 'Ville de Genève',
  domain: 'geneve.ch',
  portal: 'www.geneve.ch',
  canton: 'GE',
  city: 'Genève',
  postalCode: '1204',
  origins: ['https://www.geneve.ch'],
  urlPrefixes: ['https://www.geneve.ch/administration-municipale/offres-emploi/'],
});

export const { isCompanyJob: isVilleDeGeneveJob, isTrustedDomain } = publicEmployerMatchers(VILLE_DE_GENEVE_EMPLOYER);

const LISTING_PATH = 'https://www.geneve.ch/autorites-administration/administration-municipale/travailler-ville-geneve/offres-emploi';
export const villeDeGeneveListingUrl = (page) => (page ? `${LISTING_PATH}?page=${page}` : LISTING_PATH);
const MAX_PAGES = 50;

/** The rows of the job table. A page without the job view is not the listing. */
export function parseVilleDeGeneveListing(html = '') {
  const page = String(html);
  if (!page.includes('view-id-job_offers_list')) throw new Error(`${VILLE_DE_GENEVE_KEY}: job list not found`);
  const table = /<table id="table_tri_job_offers"[\s\S]*?<tbody\b[^>]*>([\s\S]*?)<\/tbody>/.exec(page)?.[1] ?? '';
  const rows = table.split(/<tr\b/).slice(1);
  const entries = rows.map((row) => {
    const link = /href="\/administration-municipale\/offres-emploi\/([^"/?#]+)"[^>]*>([\s\S]*?)<\/a>/.exec(row);
    if (!link) return null;
    return {
      id: link[1],
      url: `${VILLE_DE_GENEVE_EMPLOYER.urlPrefixes[0]}${link[1]}`,
      title: cleanText(link[2]),
    };
  }).filter(Boolean);
  // A row without a readable link would silently drop a post.
  assertListingComplete(VILLE_DE_GENEVE_EMPLOYER, entries, rows.length);
  return { entries, hasNext: /<a\b[^>]*\brel="next"/.test(page) };
}

const STREET = String.raw`(?:[Rr]ue|[Rr]oute|[Cc]hemin|[Cc]h\.|[Qq]uai|[Pp]lace|[Aa]venue|[Bb]oulevard|[Ss]quare|[Pp]romenade)(?!\p{L})`;
// Geneva postcodes all open with 12. Without a street and number, four digits
// in the prose are as often a count as a postcode.
const ADDRESS_RE = new RegExp(
  String.raw`(?<!\p{L})(${STREET}[^,;\n]{1,60}?\d+\s?[A-Za-z]?),?\s*(?:[-–]\s*)?(?<!\d)(12\d\d)\s+(\p{Lu}[\p{L}'’-]*(?: (?:\p{Lu}[\p{L}'’-]*))*)`,
  'gu',
);

/** The addresses the job text writes out. */
export function parseVilleDeGeneveWorkplaces(text = '') {
  return [...String(text).matchAll(ADDRESS_RE)]
    .map(([, streetAddress, postalCode, locality]) => ({ streetAddress, postalCode, locality }));
}

const tidyLines = (text) => text.split('\n').map((line) => line.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
const toText = (html) => tidyLines(htmlToText(decodeEntities(html)).replace(/\u200b/g, ''));

export function parseVilleDeGeneveDetail(html = '') {
  const article = /<article class="job-offers[^"]*">([\s\S]*?)<\/article>/.exec(html)?.[1] ?? '';
  const box = /<div class="texte-important[^"]*">\s*<table>([\s\S]*?)<\/table>\s*<\/div>/.exec(article);
  // Without the box of conditions the page is not an ad as we know it.
  if (!box) return { description: '', places: [], deadline: '' };
  const rows = new Map([...box[1].matchAll(/<tr>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>/g)]
    .map((row) => [cleanText(row[1]).replace(/\s*:$/, ''), cleanText(row[2])]));
  const job = toText(article.slice(0, box.index));
  const conditions = ['Délai de postulation', 'Entrée en fonction', 'Rémunération']
    .filter((label) => rows.get(label))
    .map((label) => `${label} : ${rows.get(label)}`)
    .join('\n');
  const closing = toText(article.slice(box.index + box[0].length));
  return {
    description: withoutContactLines([job, conditions, closing].filter(Boolean).join('\n\n')),
    places: parseVilleDeGeneveWorkplaces(job),
    deadline: isoSourceDate(rows.get('Délai de postulation')),
  };
}

export function fetchAllVilleDeGeneveJobs(options = {}) {
  const config = { origins: VILLE_DE_GENEVE_EMPLOYER.origins };
  return withPublicReader(options, config, async (read) => {
    const listing = new Map();
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = parseVilleDeGeneveListing((await read(villeDeGeneveListingUrl(page))).body);
      for (const entry of result.entries) listing.set(entry.id, entry);
      if (!result.hasNext) break;
    }
    return collectPublicVacancies(VILLE_DE_GENEVE_EMPLOYER, [...listing.values()], async (entry) => {
      const detail = parseVilleDeGeneveDetail((await read(entry.url)).body);
      return buildPublicVacancy(VILLE_DE_GENEVE_EMPLOYER, {
        ...entry,
        places: detail.places,
        validThrough: detail.deadline,
        description: detail.description,
      });
    }, options);
  });
}
