/**
 * Cantone Ginevra: the job list of ge.ch. The page carries every open post; a
 * pager, should one appear, is followed, and the site's RSS feed of the same
 * list is the check that none is missing. The structured data of an ad names no
 * place: the address is the «Lieu de travail» block closing the text (or the
 * line of that label), read before the contact removal; the seat serves only an
 * ad whose block names no town.
 *
 * The list also carries posts of autonomous public establishments, filed under
 * «Autres»: they are other employers and are left out.
 */
import {
  assertListingComplete,
  buildPublicVacancy,
  cleanText,
  collectPublicVacancies,
  isoSourceDate,
  publicEmployerMatchers,
  readJobPosting,
  resolvePublicWorkplace,
  withPublicReader,
  writtenSourceDate,
} from './public-employer-source.mjs';
import { decodeEntities, htmlToText } from './hospital-custom-html-helpers.mjs';

export const ETAT_DE_GENEVE_KEY = 'etat-de-geneve';
export const ETAT_DE_GENEVE_EMPLOYER = Object.freeze({
  key: ETAT_DE_GENEVE_KEY,
  name: 'État de Genève',
  domain: 'ge.ch',
  portal: 'www.ge.ch',
  canton: 'GE',
  city: 'Genève',
  postalCode: '1204',
  origins: ['https://www.ge.ch'],
  urlPrefixes: ['https://www.ge.ch/offres-emploi-etat-geneve/'],
});

export const { isCompanyJob: isEtatDeGeneveJob, isTrustedDomain } = publicEmployerMatchers(ETAT_DE_GENEVE_EMPLOYER);

const LISTING_PATH = 'https://www.ge.ch/offres-emploi-etat-geneve/liste-offres';
export const etatDeGeneveListingUrl = (page) => (page ? `${LISTING_PATH}?page=${page}` : LISTING_PATH);
export const ETAT_DE_GENEVE_FEED_URL = 'https://www.ge.ch/rss/offres-emploi-etat-geneve';
const MAX_PAGES = 50;

export function parseEtatDeGeneveListing(html = '') {
  const entries = String(html).split(/<article\b/).slice(1).map((chunk) => {
    const article = chunk.split('</article>')[0];
    const link = /href="\/offres-emploi-etat-geneve\/liste-offres\/(\d+)"[^>]*>([\s\S]*?)<\/a>/.exec(article);
    if (!link) return null;
    return {
      id: link[1],
      url: `${LISTING_PATH}/${link[1]}`,
      title: cleanText(link[2]),
      workload: cleanText(/<span class="chips-outlined">([\s\S]*?)<\/span>/.exec(article)?.[1]),
      separateEmployer: /<p[^>]*>\s*Autres\s*<\/p>/.test(article),
    };
  }).filter(Boolean);
  return { entries, hasNext: /<a\b[^>]*\brel="next"/.test(html) };
}

/** The ids the feed lists. */
export function parseEtatDeGeneveFeed(xml = '') {
  return [...String(xml).matchAll(/<link>[^<]*\/liste-offres\/(\d+)<\/link>/g)].map((match) => match[1]);
}

const field = (html, label) => cleanText(
  new RegExp(`${label}\\s*:\\s*</span>\\s*(?:<span>)?([^<]*)`).exec(html)?.[1],
);

const NAMED_PERSON = String.raw`(?<!\p{L})(?:Monsieur|Madame|Mme|M\.)\s+\p{Lu}[\p{L}'’-]+(?:\s+\p{Lu}[\p{L}'’-]+)+`;
const NAMED_PERSON_RE = new RegExp(`${NAMED_PERSON},?[^\\S\\n]*`, 'gu');
const ASK_A_PERSON_RE = new RegExp(`(?:[Rr]enseignement|[Cc]ontact)[^\\n]*${NAMED_PERSON}`, 'u');
const PHONE = String.raw`(?:\+41|(?<!\d)0\d{2})[\s./-]*(?:\(0?\d{2}\)[\s./-]*)?\d{2,3}[\s./-]*\d{2}[\s./-]*\d{2}(?!\d)`;
const PHONE_RE = new RegExp(PHONE);
/** A number with the punctuation and the word introducing it. */
const PHONE_FRAGMENT_RE = new RegExp(String.raw`[\s,;|·/–-]*(?:(?<!\p{L})(?:Téléphone|Tél|Tel)\.?\s*:?\s*)?(?:${PHONE})`, 'giu');
// Heading of its own line, or the label opening the line that carries the address.
const WORKPLACE_HEADING_RE = /(?:^|\n)[^\S\n]*Lieux? de travail[^\S\n]*(?::[^\S\n]*|(?=\n|$))/iu;
const STREET = String.raw`(?:Rue|Route|Chemin|Ch\.|Quai|Place|Avenue|Boulevard)\s`;
const ADDRESS_RE = new RegExp(String.raw`(?<!\d)12\d\d \p{Lu}|${STREET}[^\n]*\d`, 'u');
const STREET_END_RE = new RegExp(String.raw`${STREET}[^,–]*?\d+\s?[A-Za-z]?(?:-\d+)?(?=\s*[,–-]?\s*$)`);

/**
 * French contact lines, which the shared removal does not read. In the
 * workplace block an address line loses its number only.
 */
export function withoutContactLines(text) {
  const heading = WORKPLACE_HEADING_RE.exec(text);
  const blockStart = heading ? heading.index + heading[0].length : text.length;
  let offset = 0;
  return text.split('\n').map((line) => {
    const inBlock = offset + line.length >= blockStart;
    offset += line.length + 1;
    if (ASK_A_PERSON_RE.test(line)) return null;
    if (!PHONE_RE.test(line)) return line;
    return inBlock && ADDRESS_RE.test(line) ? line.replace(PHONE_FRAGMENT_RE, '') : null;
  }).filter((line) => line !== null).join('\n').replace(NAMED_PERSON_RE, '');
}

/** A commune of the canton written as a whole part of the address, '' otherwise. */
function communeOf(part) {
  // Whole names only: «Route de Meyrin» is a street.
  const place = resolvePublicWorkplace({ locality: part }, ETAT_DE_GENEVE_EMPLOYER);
  return place.kind === 'ad' && place.canton === 'GE' && place.locality === part.replace(/\s+(?:GE|\d{1,2})$/, '')
    ? place.locality : '';
}

/** The address under the «Lieu de travail» heading or label; \`null\` when it names no town. */
export function parseEtatDeGeneveWorkplace(text = '') {
  const heading = WORKPLACE_HEADING_RE.exec(text);
  if (!heading) return null;
  const rest = text.slice(heading.index + heading[0].length);
  // A heading is followed by the block closing the text, an inline label by its paragraph.
  const block = (rest.startsWith('\n') ? rest : rest.split(/\n[^\S\n]*\n/)[0]).replace(PHONE_FRAGMENT_RE, '');
  // Line breaks stay: a town name must not run into the next line.
  const flat = block.replace(/[^\S\n]+/g, ' ').trim();
  const address = (locality, before, postalCode) => {
    const street = STREET_END_RE.exec(before)?.[0].trim();
    return { locality, ...(postalCode ? { postalCode } : {}), ...(street ? { streetAddress: street } : {}) };
  };
  // Geneva postcodes all open with 12.
  const town = /(?<!\d)(12\d\d)\s+(\p{Lu}[\p{L}'’-]*(?: (?:\p{Lu}[\p{L}'’-]*|[A-Z]{2}(?!\p{L})))*)/u.exec(flat);
  if (town) return address(town[2], flat.slice(0, town.index), town[1]);
  // Without a postcode, the commune by name; the town closes an address.
  for (const segment of block.split(/\n|[,;/]|\s[–-]\s/).reverse()) {
    const part = segment.replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim();
    const afterNumber = /\d\s?[A-Za-z]?\s+(\p{Lu}[^\d]*)$/u.exec(part)?.[1];
    for (const candidate of [afterNumber, part].filter(Boolean)) {
      const locality = communeOf(candidate);
      if (locality) return address(locality, flat.slice(0, flat.lastIndexOf(candidate)));
    }
  }
  return null;
}

export function parseEtatDeGeneveDetail(html = '') {
  const start = html.indexOf('<div class="rich-content">');
  const end = start < 0 ? -1 : html.slice(start).search(/<div class="print:hidden">|Type de publication/);
  // The text ends where the application button and the publication box begin.
  const text = start < 0 || end < 0 ? '' : htmlToText(decodeEntities(html.slice(start, start + end))).replace(/\u200b/g, '');
  return {
    description: withoutContactLines(text).replace(/\n\s*\n\s*\n/g, '\n\n'),
    workplace: parseEtatDeGeneveWorkplace(text),
    workload: field(html, 'Taux d&#039;activité') || field(html, "Taux d'activité"),
    contract: field(html, 'Type de contrat'),
    deadline: writtenSourceDate(field(html, 'Délai d&#039;inscription') || field(html, "Délai d'inscription")),
  };
}

export function fetchAllEtatDeGeneveJobs(options = {}) {
  const config = { origins: ETAT_DE_GENEVE_EMPLOYER.origins };
  return withPublicReader(options, config, async (read) => {
    const announced = parseEtatDeGeneveFeed((await read(ETAT_DE_GENEVE_FEED_URL)).body);
    const listing = new Map();
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = parseEtatDeGeneveListing((await read(etatDeGeneveListingUrl(page))).body);
      for (const entry of result.entries) listing.set(entry.id, entry);
      if (!result.hasNext) break;
    }
    assertListingComplete(ETAT_DE_GENEVE_EMPLOYER, [...listing.values()], announced.length);
    const entries = [...listing.values()].filter((entry) => !entry.separateEmployer);
    console.log(`  etat-de-geneve: ${listing.size} listed, ${entries.length} of the state`);
    return collectPublicVacancies(ETAT_DE_GENEVE_EMPLOYER, entries, async (entry) => {
      const html = (await read(entry.url)).body;
      const detail = parseEtatDeGeneveDetail(html);
      const posting = readJobPosting(html);
      return buildPublicVacancy(ETAT_DE_GENEVE_EMPLOYER, {
        ...entry,
        workload: detail.workload || entry.workload,
        term: detail.contract === 'CDD' ? 'durée déterminée' : '',
        places: [detail.workplace].filter(Boolean),
        datePosted: posting?.datePosted,
        validThrough: isoSourceDate(detail.deadline),
        description: detail.description,
      });
    }, options);
  });
}
