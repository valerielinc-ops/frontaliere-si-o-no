/**
 * Cantone Lucerna, administration: the card list that stellen.lu.ch embeds from
 * Refline 891537. Teachers, apprenticeships and the building insurance have
 * lists of their own and are not part of this one.
 *
 * The card's date is the current publication; `datePosted` in the ad's
 * structured data is when the position was first created, often years earlier.
 * Its `validThrough` is the card's date plus 30 days, not a declared deadline,
 * so it is not published.
 */
import {
  assertListingComplete, buildPublicVacancy, cleanText, collectPublicVacancies,
  publicEmployerMatchers, readJobPosting, withPublicReader,
} from './public-employer-source.mjs';

export const KANTON_LUZERN_KEY = 'kanton-luzern';
export const KANTON_LUZERN_EMPLOYER = Object.freeze({
  key: KANTON_LUZERN_KEY,
  name: 'Kanton Luzern',
  domain: 'lu.ch',
  portal: 'stellen.lu.ch',
  canton: 'LU',
  city: 'Luzern',
  postalCode: '6002',
  origins: ['https://apply.refline.ch'],
  urlPrefixes: ['https://apply.refline.ch/891537/'],
});

export const { isCompanyJob: isKantonLuzernJob, isTrustedDomain } = publicEmployerMatchers(KANTON_LUZERN_EMPLOYER);

export const KANTON_LUZERN_LISTING_URL = 'https://apply.refline.ch/891537/positions_verwaltung_cards.html';

export function parseKantonLuzernListing(html = '') {
  const declared = Number(/class="sr-count">\s*(\d+)/.exec(html)?.[1] ?? NaN);
  const entries = String(html).split(/<div class="sr-card">/).slice(1).map((card) => {
    const url = /class="sr-btn-arrow sr-card-link" href="([^"]+)"/.exec(card)?.[1] || '';
    // Parts in order: workload, unit, place, date; the workload may be absent.
    const parts = [...card.matchAll(/class="sr-meta-part">(?:<span class="sr-sep">\|<\/span>)?<span>([\s\S]*?)<\/span>/g)]
      .map((match) => cleanText(match[1]));
    const date = parts.find((part) => /^\d{1,2}\.\d{1,2}\.\d{4}$/.test(part)) || '';
    return {
      url,
      id: /\/891537\/(\d+)\//.exec(url)?.[1] || '',
      title: cleanText(/class="sr-title">([\s\S]*?)<\/strong>/.exec(card)?.[1]),
      workload: parts.find((part) => part.includes('%')) || '',
      location: date ? parts[parts.indexOf(date) - 1] || '' : '',
      datePosted: date,
    };
  }).filter((entry) => entry.id && isTrustedDomain(entry.url));
  return { declared, entries };
}

export function fetchAllKantonLuzernJobs(options = {}) {
  const config = { origins: KANTON_LUZERN_EMPLOYER.origins };
  return withPublicReader(options, config, async (read) => {
    const { declared, entries } = parseKantonLuzernListing((await read(KANTON_LUZERN_LISTING_URL)).body);
    if (!Number.isFinite(declared)) throw new Error('kanton-luzern: listing without its declared total');
    assertListingComplete(KANTON_LUZERN_EMPLOYER, entries, declared);
    return collectPublicVacancies(KANTON_LUZERN_EMPLOYER, entries, async (entry) => {
      const posting = readJobPosting((await read(entry.url)).body);
      return buildPublicVacancy(KANTON_LUZERN_EMPLOYER, {
        ...posting,
        id: entry.id,
        url: entry.url,
        title: entry.title,
        workload: entry.workload,
        datePosted: entry.datePosted || posting?.datePosted,
        validThrough: '',
        description: posting?.description,
        places: posting?.places,
        listed: entry.location,
      });
    }, options);
  });
}
