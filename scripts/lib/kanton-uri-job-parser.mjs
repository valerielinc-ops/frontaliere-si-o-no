/**
 * Cantone Uri: ur.ch/stellen (i-web). The whole list travels inside the page as
 * table data; an ad is a page of text blocks, the last of which is the
 * signature of the director and is left out. The signature's date is not a
 * publication date and is not used.
 */
import {
  assertListingComplete,
  buildPublicVacancy,
  cleanText,
  collectPublicVacancies,
  isoSourceDate,
  publicEmployerMatchers,
  withPublicReader,
  writtenSourceDate,
} from './public-employer-source.mjs';
import { decodeEntities, htmlToText } from './hospital-custom-html-helpers.mjs';

export const KANTON_URI_KEY = 'kanton-uri';
export const KANTON_URI_EMPLOYER = Object.freeze({
  key: KANTON_URI_KEY,
  name: 'Kanton Uri',
  domain: 'ur.ch',
  portal: 'www.ur.ch',
  canton: 'UR',
  city: 'Altdorf',
  postalCode: '6460',
  origins: ['https://www.ur.ch'],
  urlPrefixes: ['https://www.ur.ch/stellen/'],
});

export const { isCompanyJob: isKantonUriJob, isTrustedDomain } = publicEmployerMatchers(KANTON_URI_EMPLOYER);

export const KANTON_URI_LISTING_URL = 'https://www.ur.ch/stellen';

/** A seat on a commission is an appointment, not a post. */
const APPOINTMENT_RE = /^Mitglied\b.*(?:kommission|rat)(?!\p{L})/iu;

export function parseKantonUriListing(html = '') {
  const attribute = /data-entities="([^"]*)"/.exec(html)?.[1];
  if (attribute === undefined) throw new Error('kanton-uri: listing without its table data');
  const rows = JSON.parse(decodeEntities(attribute)).data;
  if (!Array.isArray(rows)) throw new Error('kanton-uri: listing without its table data');
  const entries = rows.map((row) => {
    const link = /href="\/_rte\/job\/(\d+)"[^>]*>([\s\S]*?)<\/a>/.exec(row.name || '');
    if (!link) return null;
    return {
      id: link[1],
      url: `${KANTON_URI_LISTING_URL}/${link[1]}`,
      title: cleanText(link[2]),
      workload: cleanText(row.prozent),
    };
  }).filter(Boolean);
  return { declared: rows.length, entries };
}

export function parseKantonUriDetail(html = '') {
  const start = html.search(/<h1 class="contentTitle"/);
  const blocks = start < 0 ? [] : html.slice(start).split('<div class="icms-block-container ">').slice(1);
  const texts = [];
  for (const block of blocks) {
    const content = /class="icms-(?:text|desclist)-container">([\s\S]*)/.exec(block)?.[1];
    // The signature names a person; the last block holds the application button.
    if (!content || /<h2>\s*Unterschrift/.test(content) || /icms-btn/.test(content)) continue;
    const marked = content.replace(/<\/dt>\s*<dd>/g, ': ').replace(/<\/(?:dd|ul)>/g, '\n');
    const text = htmlToText(marked).split('\n').map((line) => line.trim()).filter(Boolean).join('\n');
    if (text && !texts.includes(text)) texts.push(text);
  }
  const text = texts.join('\n\n');
  // The label stands in every ad, filled or not; the date may sit in the sentence asking to apply.
  const deadline = /(?:Bewerbungsfrist:|(?:Bewerbung|bewerben Sie sich)[^.\n]{0,60}?bis (?:am |zum )?)\s*(\d{1,2}\.\s?(?:\p{L}+ \d{4}|\d{1,2}\.\d{4}))/u.exec(text);
  return {
    description: text.replace(/Bewerbungsfrist:(?![ \t]*\d)[ \t]*-?[ \t]*/g, '').trim(),
    workload: cleanText(/<dt>Arbeitspensum<\/dt>\s*<dd>([\s\S]*?)<\/dd>/.exec(html)?.[1]),
    deadline: writtenSourceDate(deadline?.[1]),
  };
}

export function fetchAllKantonUriJobs(options = {}) {
  const config = { origins: KANTON_URI_EMPLOYER.origins };
  return withPublicReader(options, config, async (read) => {
    const { declared, entries } = parseKantonUriListing((await read(KANTON_URI_LISTING_URL)).body);
    assertListingComplete(KANTON_URI_EMPLOYER, entries, declared);
    const posts = entries.filter((entry) => !APPOINTMENT_RE.test(entry.title));
    console.log(`  kanton-uri: ${entries.length} listed, ${posts.length} posts`);
    return collectPublicVacancies(KANTON_URI_EMPLOYER, posts, async (entry) => {
      const detail = parseKantonUriDetail((await read(entry.url)).body);
      // A road depot is named in the title only («am Stützpunkt Göschenen»).
      const depot = /Stützpunkt\s+(\p{Lu}[\p{L}-]+)/u.exec(entry.title)?.[1];
      return buildPublicVacancy(KANTON_URI_EMPLOYER, {
        ...entry,
        workload: detail.workload || entry.workload,
        places: depot ? [{ locality: depot }] : [],
        validThrough: isoSourceDate(detail.deadline),
        description: detail.description,
      });
    }, options);
  });
}
