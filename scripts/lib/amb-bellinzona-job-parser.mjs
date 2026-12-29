/**
 * AMB publishes its vacancies on «Posizioni vacanti»: an introduction, then a
 * heading with a link to the page of each post. The documents to enclose stand
 * in a section of their own.
 */
import { JSDOM } from 'jsdom';
import {
  buildPublicVacancy,
  cleanText,
  publicEmployerMatchers,
  removeContactPersons,
  removeItalianContactNames,
  withPublicReader,
} from './public-employer-source.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { slugify } from './crawler-template.mjs';
import { htmlToTextLines } from './html-to-text-lines.mjs';
import { extractDeadline } from './ticino-comuni-notice.mjs';

export const AMB_BELLINZONA_KEY = 'amb-bellinzona';
const ORIGIN = 'https://www.amb.ch';
const SECTION_PATH = '/chi-siamo/lavora-con-noi/';
export const AMB_BELLINZONA_LISTING_URL = `${ORIGIN}${SECTION_PATH}posizioni-vacanti/`;
export const AMB_BELLINZONA_EMPLOYER = Object.freeze({
  key: AMB_BELLINZONA_KEY,
  name: 'Azienda Multiservizi Bellinzona (AMB)',
  domain: 'amb.ch',
  portal: 'amb.ch',
  canton: 'TI',
  city: 'Bellinzona',
  postalCode: '6500',
  streetAddress: 'Piazza del Sole 5',
  origins: [ORIGIN],
  urlPrefixes: [`${ORIGIN}${SECTION_PATH}`],
});
export const {
  isCompanyJob: isAmbBellinzonaJob,
  isTrustedDomain: isAmbBellinzonaTrustedDomain,
} = publicEmployerMatchers(AMB_BELLINZONA_EMPLOYER);

const CHALLENGE_RX = /(?:cf-chl-|challenge-platform|cf-turnstile|checking your browser|verify you are (?:a )?human|robot check|unusual traffic|access denied)/i;
const NO_VACANCY_RX = /(?:non (?:ci|vi) sono|nessuna?) [^.]{0,40}(?:posizion|post[oi]|concors)|al momento non [^.]{0,60}(?:posizion|personale|collaborator)/i;
const MAX_REQUESTS = 25;

function failure(message, code = 'AMB_SOURCE_ERROR') {
  return Object.assign(new Error(`AMB: ${message}`), { code });
}

function sectionsOf(html) {
  const source = String(html || '');
  if (CHALLENGE_RX.test(source)) throw failure('access or anti-robot challenge', 'AMB_ACCESS_BLOCKED');
  const main = new JSDOM(source.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, '')).window.document.querySelector('main');
  if (!main) throw failure('page content is missing');
  return [...main.querySelectorAll('section')].filter((section) => !section.parentElement?.closest('section'));
}

/** A link to a page below the vacancies section, not to the section itself. */
function isPostLink(link) {
  const url = new URL(link.getAttribute('href'), AMB_BELLINZONA_LISTING_URL);
  return url.origin === ORIGIN && url.pathname.startsWith(SECTION_PATH) && url.pathname !== SECTION_PATH
    && url.pathname !== new URL(AMB_BELLINZONA_LISTING_URL).pathname;
}

export function parseAmbBellinzonaListing(html = '') {
  const sections = sectionsOf(html);
  if (!sections.some((section) => /^posizioni vacanti$/i.test(cleanText(section.querySelector('h1')?.textContent)))) {
    throw failure('the vacancies page heading is missing');
  }
  const blocks = sections.filter((section) => !section.querySelector('h1')
    && !/^documenti$/i.test(cleanText(section.querySelector('h1, h2, h3, h4')?.textContent)));
  const entries = [];
  for (const block of blocks) {
    // The heading and the link of a post are read in page order.
    let intro = '';
    let title = '';
    for (const node of block.querySelectorAll('p, h2, h3, h4, a[href]')) {
      const text = cleanText(node.textContent);
      if (node.matches('h2, h3, h4')) {
        if (title && text) throw failure(`a vacancy has no link (${title})`);
        title = text || title;
      } else if (node.matches('a')) {
        if (!title) continue;
        const url = new URL(node.getAttribute('href'), AMB_BELLINZONA_LISTING_URL);
        if (url.origin !== ORIGIN || !url.pathname.startsWith(SECTION_PATH)) {
          throw failure(`a vacancy points outside the vacancies section (${title})`);
        }
        entries.push({ id: slugify(url.pathname.split('/').filter(Boolean).at(-1)), title, intro, url: url.href });
        title = '';
      } else if (!title && text && !node.querySelector('a')) intro = text;
    }
    if (title) throw failure(`a vacancy has no link (${title})`);
  }
  if (!entries.length) {
    // An empty board removes the stored posts, so only the block under the page
    // heading can prove it, and only when no link to a post was left unread.
    const list = sections[sections.findIndex((section) => section.querySelector('h1')) + 1];
    if (!NO_VACANCY_RX.test(cleanText(list?.textContent))) {
      throw failure('the page lists no vacancy and does not say there is none');
    }
    if (blocks.some((block) => [...block.querySelectorAll('a[href]')].some(isPostLink))) {
      throw failure('the page links a post in a format that was not read');
    }
  }
  return entries;
}

/** «Per l'anno scolastico 2027/2028»: the training place is gone once that year has begun. */
function schoolYearStarted(text, now) {
  const start = /anno scolastico (20\d{2})\s*\/\s*(?:20)?\d{2}/i.exec(text)?.[1];
  return Boolean(start) && now >= new Date(`${start}-09-01T00:00:00Z`);
}

export function parseAmbBellinzonaDetail(html = '', entry, now = new Date()) {
  if (schoolYearStarted(entry.intro, now)) return null;
  const body = sectionsOf(html).filter((section) => !section.querySelector('form'));
  for (const node of body.flatMap((section) => [...section.querySelectorAll('h1, a.btn')])) node.remove();
  const text = body.map((section) => htmlToTextLines(section.innerHTML)).filter(Boolean).join('\n\n');
  if (text.split(/\s+/).filter(Boolean).length < 40) throw failure(`vacancy text is not readable (${entry.id})`);
  // «Per l'anno scolastico 2027/2028 è alla ricerca di un/una:» leads to the post.
  const opening = /:$/.test(entry.intro) ? `AMB, ${entry.intro.replace(/^\p{Lu}(?=\p{Ll})/u, (letter) => letter.toLowerCase())} ${entry.title}.\n\n` : '';
  const description = removeContactPersons(removeItalianContactNames(`${opening}${text}`));
  const validThrough = extractDeadline(description);
  if (validThrough && validThrough < now.toISOString().slice(0, 10)) return null;
  const { city, postalCode, streetAddress } = AMB_BELLINZONA_EMPLOYER;
  const vacancy = buildPublicVacancy(AMB_BELLINZONA_EMPLOYER, {
    id: entry.id,
    url: entry.url,
    title: entry.title,
    description,
    places: [{ locality: city, postalCode, streetAddress, addressRegion: 'TI', addressCountry: 'CH' }],
    sourceLang: 'it',
    validThrough,
  });
  if (!vacancy) throw failure(`no usable workplace (${entry.id})`);
  return vacancy;
}

export async function fetchAllAmbBellinzonaJobs(options = {}) {
  return withPublicReader(options, { origins: AMB_BELLINZONA_EMPLOYER.origins }, async (read) => {
    const entries = parseAmbBellinzonaListing((await read(AMB_BELLINZONA_LISTING_URL)).body);
    if (entries.length + 1 > MAX_REQUESTS) throw failure(`source exceeds the ${MAX_REQUESTS}-request run limit`);
    const jobs = [];
    for (const entry of entries) {
      const vacancy = parseAmbBellinzonaDetail((await read(entry.url)).body, entry, options.now);
      if (vacancy) jobs.push(vacancy);
    }
    if (!jobs.length) {
      return markAuthoritativeEmptySnapshot([], `AMB: pagina «Posizioni vacanti» letta, ${entries.length} posti, nessuno aperto`);
    }
    return Object.assign(jobs, { discoveredCount: jobs.length });
  });
}
