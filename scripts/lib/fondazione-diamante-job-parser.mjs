import { JSDOM } from 'jsdom';
import {
  buildPublicVacancy,
  cleanText,
  isoSourceDate,
  publicEmployerMatchers,
  removeContactPersons,
  removeItalianContactNames,
  withPublicReader,
} from './public-employer-source.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { slugify } from './crawler-template.mjs';
import { recordSpontaneousChannel } from './spontaneous-channels.mjs';
import { htmlToTextLines } from './html-to-text-lines.mjs';
import { extractDeadline } from './ticino-comuni-notice.mjs';

export const FONDAZIONE_DIAMANTE_KEY = 'fondazione-diamante';
export const FONDAZIONE_DIAMANTE_EMPLOYER = Object.freeze({
  key: FONDAZIONE_DIAMANTE_KEY,
  name: 'Fondazione Diamante',
  domain: 'f-diamante.ch',
  portal: 'candidature.f-diamante.ch',
  canton: 'TI',
  city: 'Manno',
  postalCode: '6928',
  streetAddress: 'Via Violino 1',
  origins: ['https://candidature.f-diamante.ch'],
  urlPrefixes: ['https://candidature.f-diamante.ch/jobs/detail/'],
});
export const FONDAZIONE_DIAMANTE_LISTING_URL = 'https://candidature.f-diamante.ch/jobs';
export const FONDAZIONE_DIAMANTE_USER_AGENT = 'FrontaliereTicino-JobCrawler/2.0 (+https://frontaliereticino.ch)';
export const {
  isCompanyJob: isFondazioneDiamanteJob,
  isTrustedDomain: isFondazioneDiamanteTrustedDomain,
} = publicEmployerMatchers(FONDAZIONE_DIAMANTE_EMPLOYER);

const CHALLENGE_RX = /(?:cf-chl-|challenge-platform|cf-turnstile|captcha(?:\s|[-_])|checking your browser|verify you are (?:a )?human|robot check|unusual traffic|access denied)/i;

function failure(message, code = 'DIAMANTE_SOURCE_ERROR') {
  return Object.assign(new Error(`Fondazione Diamante: ${message}`), { code });
}

function parseOdooDate(raw) {
  const value = cleanText(raw);
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  return match ? isoSourceDate(`${match[1]}.${match[2]}.${match[3]}`) : isoSourceDate(value);
}

export function parseFondazioneDiamanteListing(html = '', pageUrl = FONDAZIONE_DIAMANTE_LISTING_URL, { onSpontaneous } = {}) {
  const source = String(html || '');
  if (CHALLENGE_RX.test(source)) throw failure('access or anti-robot challenge', 'DIAMANTE_ACCESS_BLOCKED');
  const dom = new JSDOM(source);
  try {
    const root = dom.window.document.querySelector('main');
    const grid = root?.querySelector('#jobs_grid');
    const heading = [...(root?.querySelectorAll('h1, h2, h3') || [])]
      .some((node) => /offerte di lavoro/i.test(node.textContent || ''));
    if (!root || !grid || !heading) throw failure('recognized Odoo vacancies board is missing');
    const entries = [];
    const allCardCount = [...grid.querySelectorAll('a[href^="/jobs/detail/"]')].length;
    for (const card of grid.querySelectorAll('a[href^="/jobs/detail/"]')) {
      const title = cleanText(card.querySelector('h3')?.textContent || '');
      const href = new URL(card.getAttribute('href'), pageUrl);
      if (!title || href.origin !== 'https://candidature.f-diamante.ch') {
        throw failure('a job card has no readable title or same-site URL');
      }
      // Standing forms of the foundation, not vacancies.
      if (/^(?:candidatura spontanea|richiesta di stage)$/i.test(title)) {
        if (/^candidatura/i.test(title)) onSpontaneous?.({ title, url: href.href });
        continue;
      }
      // The board leaves a filled vacancy online with «0 posizioni aperte».
      if (/\b0\s+posizion[ei]\s+apert[ae]/i.test(card.textContent || '')) continue;
      const dateText = card.querySelector('[data-oe-expression="job.write_date"]')?.textContent || '';
      entries.push({
        id: slugify(href.pathname.split('/').filter(Boolean).at(-1)),
        title,
        url: href.href,
        datePosted: parseOdooDate(dateText),
      });
    }
    // Cards in another format are not an empty board.
    if (allCardCount === 0 && cleanText(grid.textContent || '')) {
      throw failure('the board has content but no readable job card');
    }
    return { entries, recognized: true, allCardCount };
  } finally {
    dom.window.close();
  }
}

export function parseFondazioneDiamanteDetail(html = '', entry = {}) {
  const source = String(html || '');
  if (CHALLENGE_RX.test(source)) throw failure('access or anti-robot challenge', 'DIAMANTE_ACCESS_BLOCKED');
  const dom = new JSDOM(source);
  try {
    const root = dom.window.document.querySelector('main');
    const title = cleanText(root?.querySelector('h1')?.textContent || '');
    if (!root || !title) throw failure(`detail page structure is not readable (${entry.id || 'unknown'})`);
    const locality = cleanText(root.querySelector('[itemprop="addressLocality"]')?.textContent || '');
    // Everything on the page but breadcrumb, title with address, and apply buttons.
    for (const node of root.querySelectorAll('nav, address, [role="button"], .o_job_bottom_bar')) node.remove();
    root.querySelector('h1')?.remove();
    const description = removeContactPersons(removeItalianContactNames(htmlToTextLines(root.innerHTML)));
    if (description.split(/\s+/).filter(Boolean).length < 10) {
      throw failure(`detail body is not readable (${entry.id || 'unknown'})`);
    }
    const validThrough = extractDeadline(description, { publishedIso: entry.datePosted || '' });
    if (validThrough && validThrough < new Date().toISOString().slice(0, 10)) return null;
    const seat = FONDAZIONE_DIAMANTE_EMPLOYER;
    const place = !locality || locality === seat.city
      ? { locality: seat.city, postalCode: seat.postalCode, streetAddress: seat.streetAddress, addressRegion: 'TI', addressCountry: 'CH' }
      : { locality, addressRegion: 'TI', addressCountry: 'CH' };
    const vacancy = buildPublicVacancy(FONDAZIONE_DIAMANTE_EMPLOYER, {
      id: entry.id,
      url: entry.url,
      title,
      description,
      places: [place],
      sourceLang: 'it',
      datePosted: entry.datePosted || '',
      validThrough,
      workload: /\b\d{1,3}\s*%/.exec(title)?.[0] || '',
    });
    if (!vacancy) throw failure(`detail has no usable Swiss work location (${entry.id})`);
    return vacancy;
  } finally {
    dom.window.close();
  }
}

export async function fetchAllFondazioneDiamanteJobs(options = {}) {
  return withPublicReader(options, { origins: FONDAZIONE_DIAMANTE_EMPLOYER.origins, delayMs: 1100 }, async (read) => {
    const response = await read(FONDAZIONE_DIAMANTE_LISTING_URL);
    const parsed = parseFondazioneDiamanteListing(response.body, FONDAZIONE_DIAMANTE_LISTING_URL, {
      // Dropped from the vacancies as before; kept apart as the employer's own channel.
      onSpontaneous: ({ title, url }) => recordSpontaneousChannel({
        company: FONDAZIONE_DIAMANTE_EMPLOYER.name, companyKey: FONDAZIONE_DIAMANTE_KEY, title, url,
        canton: FONDAZIONE_DIAMANTE_EMPLOYER.canton, location: FONDAZIONE_DIAMANTE_EMPLOYER.city,
        sourceCrawler: FONDAZIONE_DIAMANTE_KEY,
      }),
    });
    if (parsed.entries.length + 1 > 25) throw failure('source exceeds the 25-request run limit');
    const jobs = [];
    for (const entry of parsed.entries) {
      const detail = await read(entry.url);
      const vacancy = parseFondazioneDiamanteDetail(detail.body, entry);
      if (vacancy) jobs.push({ ...vacancy, applyUrl: entry.url });
    }
    if (!jobs.length) {
      return markAuthoritativeEmptySnapshot([], 'Fondazione Diamante: bacheca «Le nostre offerte di lavoro» letta, nessun posto aperto');
    }
    return Object.assign(jobs, { discoveredCount: jobs.length });
  });
}
