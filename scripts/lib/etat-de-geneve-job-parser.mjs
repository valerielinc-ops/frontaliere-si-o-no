/**
 * Cantone Ginevra: the job list of ge.ch. The page carries every open post; a
 * pager, should one appear, is followed, and the site's RSS feed of the same
 * list is the check that none is missing. The structured data of an ad names no
 * place: the address is the «Lieu de travail» block closing the text, and the
 * seat serves only an ad whose block names no town.
 *
 * The list also carries posts of autonomous public establishments, filed under
 * «Autres»: they are other employers and are left out.
 */
import {
  assertListingComplete, buildPublicVacancy, cleanText, collectPublicVacancies,
  publicEmployerMatchers, readJobPosting, withPublicReader, writtenSourceDate,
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
const PHONE_RE = /(?:\+41|(?<!\d)0\d{2})[\s./-]*(?:\(0?\d{2}\)[\s./-]*)?\d{2,3}[\s./-]*\d{2}[\s./-]*\d{2}(?!\d)/;

/** French contact lines, which the shared removal does not read. */
const withoutContactLines = (text) => text.split('\n')
  .filter((line) => !PHONE_RE.test(line) && !ASK_A_PERSON_RE.test(line))
  .join('\n')
  .replace(NAMED_PERSON_RE, '');

/** The address under the «Lieu de travail» heading; `null` when it names no town. */
export function parseEtatDeGeneveWorkplace(description = '') {
  const block = /(?:^|\n)\s*Lieu de travail\s*:?\s*\n([\s\S]*)$/i.exec(description)?.[1]?.replace(/\s+/g, ' ').trim() || '';
  // Geneva postcodes all open with 12.
  const town = /(?<!\d)(12\d\d) (\p{Lu}[\p{L}'’-]*(?: (?:\p{Lu}[\p{L}'’-]*|[A-Z]{2}(?!\p{L})))*)/u.exec(block);
  if (town) {
    const street = /(?:Rue|Route|Chemin|Ch\.|Quai|Place|Avenue|Boulevard)\s[^,–]*?\d+\s?[A-Za-z]?(?:-\d+)?(?=\s*[,–-]?\s*$)/
      .exec(block.slice(0, town.index))?.[0].trim();
    return { locality: town[2], postalCode: town[1], ...(street ? { streetAddress: street } : {}) };
  }
  return /^Gen[eè]ve\b\.?$/.test(block) ? { locality: 'Genève' } : null;
}

export function parseEtatDeGeneveDetail(html = '') {
  const start = html.indexOf('<div class="rich-content">');
  const end = start < 0 ? -1 : html.slice(start).search(/<div class="print:hidden">|Type de publication/);
  return {
    // The text ends where the application button and the publication box begin.
    description: start < 0 || end < 0 ? '' : withoutContactLines(
      htmlToText(decodeEntities(html.slice(start, start + end))).replace(/\u200b/g, ''),
    ).replace(/\n\s*\n\s*\n/g, '\n\n'),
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
        places: [parseEtatDeGeneveWorkplace(detail.description)].filter(Boolean),
        datePosted: posting?.datePosted,
        validThrough: detail.deadline,
        description: detail.description,
      });
    }, options);
  });
}
