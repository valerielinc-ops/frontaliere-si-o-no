/**
 * Città di Zugo: the «Offene Stellen» page of stadtzug.ch. Board seats the city
 * fills (Verwaltungsrat) are listed with the posts and are left out. Teachers
 * and the music school have portals of their own. The contact block of an ad
 * is left out; ads carry no publication date.
 */
import {
  buildPublicVacancy,
  cleanText,
  collectPublicVacancies,
  isoSourceDate,
  publicEmployerMatchers,
  withPublicReader,
  writtenSourceDate,
} from './public-employer-source.mjs';
import { htmlToText } from './hospital-custom-html-helpers.mjs';

export const STADT_ZUG_KEY = 'stadt-zug';
const ORIGIN = 'https://stadtzug.ch';
const LISTING_PATH = '/de/ueber-die-stadt-zug/arbeiten/offene-stellen';
export const STADT_ZUG_EMPLOYER = Object.freeze({
  key: STADT_ZUG_KEY,
  name: 'Stadt Zug',
  domain: 'stadtzug.ch',
  portal: 'stadtzug.ch',
  canton: 'ZG',
  city: 'Zug',
  postalCode: '6300',
  origins: [ORIGIN],
  urlPrefixes: [`${ORIGIN}${LISTING_PATH}/`],
});

export const { isCompanyJob: isStadtZugJob, isTrustedDomain } = publicEmployerMatchers(STADT_ZUG_EMPLOYER);

export const STADT_ZUG_LISTING_URL = `${ORIGIN}${LISTING_PATH}`;

// Seats on a board or commission; a post may carry «Mandat» in its title.
const APPOINTMENT_RE = /Verwaltungsrat|Stiftungsrat|(?:Vorstands|Kommissions)mandat/iu;

/** The links of the «Offene Stellen» block; `null` when the page has no such block. */
export function parseStadtZugListing(html = '') {
  const block = /<section id="Offene-Stellen"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1];
  if (block === undefined) return null;
  const items = block.split(/<li\b/).slice(1);
  const entries = items.map((item) => {
    const link = new RegExp(`<a href="(${LISTING_PATH}/[^"#?]+)"[^>]*>([\\s\\S]*?)(?:<svg|</a>)`).exec(item);
    return link ? { url: `${ORIGIN}${link[1]}`, title: cleanText(link[2]) } : null;
  }).filter(Boolean);
  return { items: items.length, entries };
}

const section = (html, id) => new RegExp(`<section id="${id}"[^>]*>([\\s\\S]*?)</section>`).exec(html)?.[1] || '';

export function parseStadtZugDetail(html = '') {
  const hero = /<h1\b[^>]*>[\s\S]*?<\/h1>([\s\S]*?)<\/section>/.exec(html)?.[1] || '';
  const lead = [...hero.replace(/<nav\b[\s\S]*?<\/nav>/g, '').matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)]
    .map((match) => htmlToText(match[1])).join('\n');
  // The application button closes the procedure section.
  const parts = ['Allgemeine-Informationen', 'Aufgaben', 'Erwartungen', 'Wir-bieten', 'Verfahren']
    .map((id) => {
      const markup = section(html, id).replace(/<a href="https:\/\/link\.ostendis\.com[\s\S]*?<\/a>/g, '');
      // A break inside the closing sentence would hide its subject from the contact removal.
      const joined = id === 'Verfahren'
        ? markup.replace(/&nbsp;/g, ' ').replace(/([^.!?:\s>])\s*<br\s*\/?>/g, '$1 ')
        : markup;
      return htmlToText(joined).split('\n').map((line) => line.trim()).filter(Boolean).join('\n');
    });
  const fact = (label) => cleanText(
    new RegExp(`<strong>\\s*${label}:\\s*</strong>([^<]*)`).exec(section(html, 'Allgemeine-Informationen'))?.[1],
  );
  const due = /bis (?:am |zum |spätestens )?(\d{1,2}\.\s?(?:\p{L}+ \d{4}|\d{1,2}\.\d{4}))/u.exec(parts[4]);
  return {
    description: parts[1] ? [lead, ...parts].filter(Boolean).join('\n\n') : '',
    workload: fact('Pensum'),
    place: fact('Ort').replace(/^Stadt\s+/, ''),
    deadline: writtenSourceDate(due?.[1]),
    posting: /cvdropper\/([0-9a-f]{16,})/.exec(html)?.[1] || '',
  };
}

export function fetchAllStadtZugJobs(options = {}) {
  const config = { origins: STADT_ZUG_EMPLOYER.origins };
  return withPublicReader(options, config, async (read) => {
    const listing = parseStadtZugListing((await read(STADT_ZUG_LISTING_URL)).body);
    if (!listing) throw new Error('stadt-zug: page without its block of open posts');
    // The page states no total: every item of the block must have yielded its link.
    if (listing.entries.length < listing.items) {
      throw new Error(`stadt-zug: ${listing.entries.length} links read from ${listing.items} listed items`);
    }
    const posts = listing.entries.filter((entry) => !APPOINTMENT_RE.test(entry.title));
    console.log(`  stadt-zug: ${listing.entries.length} listed, ${posts.length} posts`);
    return collectPublicVacancies(STADT_ZUG_EMPLOYER, posts, async (entry) => {
      const detail = parseStadtZugDetail((await read(entry.url)).body);
      return buildPublicVacancy(STADT_ZUG_EMPLOYER, {
        ...entry,
        // The application link is one per posting, while the address is reused.
        id: detail.posting || new URL(entry.url).pathname.split('/').pop().toLowerCase(),
        workload: detail.workload,
        listed: detail.place,
        validThrough: isoSourceDate(detail.deadline),
        description: detail.description,
      });
    }, options);
  });
}
