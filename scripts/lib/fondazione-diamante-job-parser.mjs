import { JSDOM } from 'jsdom';
import {
  assertListingComplete,
  buildPublicVacancy,
  cleanText,
  isoSourceDate,
  publicEmployerMatchers,
  removeContactPersons,
  withPublicReader,
} from './public-employer-source.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { slugify } from './crawler-template.mjs';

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

export function parseFondazioneDiamanteListing(html = '', pageUrl = FONDAZIONE_DIAMANTE_LISTING_URL) {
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
      if (/candidatura spontanea|richiesta di stage|stage\b/i.test(title)) continue;
      const openPositions = Number(/(\d+)\s+posizioni?\s+aperte?/i.exec(card.textContent || '')?.[1] || 0);
      if (openPositions < 1) throw failure(`vacancy has no positive open-position count (${slugify(title)})`);
      const dateText = card.querySelector('[data-oe-expression="job.write_date"]')?.textContent || '';
      entries.push({
        id: slugify(href.pathname.split('/').filter(Boolean).at(-1)),
        title,
        url: href.href,
        datePosted: parseOdooDate(dateText),
      });
    }
    assertListingComplete(FONDAZIONE_DIAMANTE_EMPLOYER, entries, entries.length);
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
    if (!root || !/job_detail|job-detail|oe_structure/i.test(root.innerHTML)) {
      throw failure(`detail page structure is not readable (${entry.id || 'unknown'})`);
    }
    const title = cleanText(root.querySelector('h1, h2')?.textContent || entry.title || '');
    const descriptionRoot = root.querySelector('.job_description, #job_description');
    let description = removeContactPersons(cleanText(descriptionRoot?.textContent || ''));
    if (description.split(/\s+/).filter(Boolean).length < 10) {
      description = removeContactPersons(cleanText(root.textContent || ''));
    }
    if (!title || description.split(/\s+/).filter(Boolean).length < 10) {
      throw failure(`detail body is not readable (${entry.id || 'unknown'})`);
    }
    const text = cleanText(root.textContent || '');
    const placeMatch = /(?:luogo di lavoro|sede di lavoro|luogo)\s*:?\s*([^\n,;]{2,60}?)(?:,\s*(\d{4})\s+([^\n,;]{2,45})|\s+(\d{4})\s+([^\n,;]{2,45}))/i.exec(text);
    const place = placeMatch
      ? {
          locality: (placeMatch[3] || placeMatch[5] || placeMatch[1]).trim(),
          postalCode: placeMatch[2] || placeMatch[4] || '',
          addressRegion: 'TI',
          addressCountry: 'CH',
        }
      : {
          locality: FONDAZIONE_DIAMANTE_EMPLOYER.city,
          postalCode: FONDAZIONE_DIAMANTE_EMPLOYER.postalCode,
          streetAddress: FONDAZIONE_DIAMANTE_EMPLOYER.streetAddress,
          addressRegion: 'TI',
          addressCountry: 'CH',
        };
    const vacancy = buildPublicVacancy(FONDAZIONE_DIAMANTE_EMPLOYER, {
      id: entry.id,
      url: entry.url,
      title,
      description,
      places: [place],
      sourceLang: 'it',
      datePosted: entry.datePosted || '',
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
    const parsed = parseFondazioneDiamanteListing(response.body);
    if (parsed.entries.length + 1 > 25) throw failure('source exceeds the 25-request run limit');
    const jobs = [];
    for (const entry of parsed.entries) {
      const detail = await read(entry.url);
      jobs.push({
        ...parseFondazioneDiamanteDetail(detail.body, entry),
        applyUrl: entry.url,
      });
    }
    if (!jobs.length) {
      return markAuthoritativeEmptySnapshot([], 'Fondazione Diamante: bacheca Odoo Le nostre offerte di lavoro riconosciuta e senza schede');
    }
    return Object.assign(jobs, { discoveredCount: parsed.allCardCount });
  });
}
