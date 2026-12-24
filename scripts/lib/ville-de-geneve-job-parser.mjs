/**
 * Città di Ginevra: the job table of geneve.ch. One server-rendered page lists
 * every open post; a pager, should one appear, is followed. The portal declares
 * no total and no publication date. An ad has no structured data and no
 * workplace field: the place is an address the job text writes out (street,
 * number, postcode and town), and the seat serves an ad that writes none.
 *
 * The box of conditions names a service's telephone or mailbox: only the
 * deadline, the starting date and the salary class are kept from it. The ads
 * are French: the source language is not guessed.
 */
import {
  assertListingComplete,
  buildPublicVacancy,
  cleanText,
  collectPublicVacancies,
  publicEmployerMatchers,
  resolvePublicWorkplace,
  withPublicReader,
  writtenSourceDate,
  isoSourceDate,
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

// «Grand-Rue», «Grand Rue», «Vieux-Chemin»: the word before belongs to the street.
const STREET = String.raw`(?:(?:[Gg]rande?[-'’ ]|\p{Lu}\p{Ll}+-))?(?:[Rr]ue|[Rr]oute|[Cc]hemin|[Cc]h\.|[Qq]uai|[Pp]lace|[Aa]venue|[Bb]oulevard|[Ss]quare|[Pp]romenade|[Ii]mpasse|[Aa]llée|[Ss]entier|[Pp]assage|[Ee]splanade|[Cc]ours|[Rr]ond-[Pp]oint|[Pp]lateau|[Cc]haussée|[Cc]arrefour)(?!\p{L})`;
const NUMBER = String.raw`(?<!\d)\d+(?:\s?(?:bis|ter|quater)(?!\p{L})|\s?[A-Za-z](?!\p{L}))?(?:\s?[-–/]\s?\d+[A-Za-z]?)?`;
const STREET_LINE = String.raw`(?<![\p{L}-])(${STREET}[^,;\n]{1,60}?${NUMBER})`;
const TOWN = String.raw`(\p{Lu}[\p{L}'’-]*(?: (?:\p{Lu}[\p{L}'’-]*))*)`;
// Geneva postcodes all open with 12. Without a street and number, four digits
// in the prose are as often a count as a postcode.
const ADDRESS_RE = new RegExp(String.raw`${STREET_LINE},?\s*(?:[-–]\s*)?(?<!\d)(12\d\d)\s+${TOWN}`, 'gu');
// Under the «Lieu de travail» label the postcode may be left out.
const LABELLED_ADDRESS_RE = new RegExp(
  String.raw`[Ll]ieux? de travail[^\S\n]*(?::|\n)\s*(?:[^\n]{0,80}?[,–]\s*)??${STREET_LINE}\s*[,–-]?\s*(?:(12\d\d)\s+)?${TOWN}`,
  'gu',
);

/** The addresses the job text writes out, the labelled workplace first. */
export function parseVilleDeGeneveWorkplaces(text = '') {
  const places = (pattern) => [...String(text).matchAll(pattern)]
    .map(([, streetAddress, postalCode, locality]) => ({ streetAddress, ...(postalCode ? { postalCode } : {}), locality }));
  // Without a postcode only a town we know counts: an unknown one would drop the ad.
  const labelled = places(LABELLED_ADDRESS_RE)
    .filter((place) => resolvePublicWorkplace(place, VILLE_DE_GENEVE_EMPLOYER).kind === 'ad');
  return [...labelled, ...places(ADDRESS_RE)];
}

// A line that announces whom to ask, and the name, on it or on the next one.
// «Responsable» only opens a line: in a bullet it is a duty of the job.
const PERSON_NAME = String.raw`(?:(?:M\.|Mme|Monsieur|Madame)\s+)?\p{Lu}[\p{L}'’-]+(?:\s+(?:de|du|da|di|del|le|von|van|der))?\s+\p{Lu}[\p{L}'’-]+`;
const CONTACT_PERSON_LINE_RE = new RegExp(
  String.raw`^(?:[^\S\n]*Responsables?|[^\n]{0,60}?(?<!\p{L})(?:[Rr]enseignements?|[Pp]ersonnes? de (?:contact|référence)|[Cc]ontacts?))(?!\p{L})[^:\n]{0,60}?(?::|(?<!\p{L})auprès (?:de\s|d['’]))\s*${PERSON_NAME}[^\n]*$`,
  'gmu',
);
// «à x@y.ch» inside a sentence: removing the address alone would break it.
const EMAIL_IN_SENTENCE_RE = /(?<![\p{L}\p{N}])(?:à l['’]adresse(?: (?:e-?mail|électronique))?(?: suivante)?|à)[^\S\n]*:?[^\S\n]*[\p{L}\p{N}._+'’-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/giu;

/** The text without the persons to ask, its sentences kept whole. */
function withoutContacts(text) {
  return withoutContactLines(text
    .replace(CONTACT_PERSON_LINE_RE, '')
    .replace(EMAIL_IN_SENTENCE_RE, 'à l’adresse indiquée sur la page de l’annonce'))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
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
    description: withoutContacts([job, conditions, closing].filter(Boolean).join('\n\n')),
    places: parseVilleDeGeneveWorkplaces(job),
    // «le 31.12.2026 à 12h00», «31.12.2026 (minuit)»: the date inside the words.
    deadline: writtenSourceDate((rows.get('Délai de postulation') || '').replace(/^\D+/, '')),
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
      // Never a truncated list: the stored jobs stay.
      if (page === MAX_PAGES - 1) throw new Error(`${VILLE_DE_GENEVE_KEY}: listing longer than ${MAX_PAGES} pages`);
    }
    return collectPublicVacancies(VILLE_DE_GENEVE_EMPLOYER, [...listing.values()], async (entry) => {
      const detail = parseVilleDeGeneveDetail((await read(entry.url)).body);
      return buildPublicVacancy(VILLE_DE_GENEVE_EMPLOYER, {
        ...entry,
        sourceLang: 'fr',
        places: detail.places,
        validThrough: isoSourceDate(detail.deadline),
        description: detail.description,
      });
    }, options);
  });
}
