/**
 * Città di Sciaffusa: the list on jobs.stadt-schaffhausen.ch. Most ads are
 * WordPress pages; SH POWER's are read on Umantis 2808. The schools of the
 * canton use another Umantis tenant (`umantis-schaffhausen-schulen`).
 *
 * The pages' `validThrough` is the publication date plus one month, also on ads
 * still listed long after it, so it is not published as a deadline.
 */
import {
  assertListingComplete, buildPublicVacancy, cleanText, collectPublicVacancies,
  publicEmployerMatchers, readJobPosting, withPublicReader,
} from './public-employer-source.mjs';
import { htmlToText } from './hospital-custom-html-helpers.mjs';
import { slugify } from './slugify.mjs';
import { extractUmantisDetailContent } from './umantis-listing-common.mjs';

export const STADT_SCHAFFHAUSEN_KEY = 'stadt-schaffhausen';
export const STADT_SCHAFFHAUSEN_EMPLOYER = Object.freeze({
  key: STADT_SCHAFFHAUSEN_KEY,
  name: 'Stadt Schaffhausen',
  domain: 'stadt-schaffhausen.ch',
  portal: 'jobs.stadt-schaffhausen.ch',
  canton: 'SH',
  city: 'Schaffhausen',
  postalCode: '8200',
  origins: ['https://jobs.stadt-schaffhausen.ch', 'https://recruitingapp-2808.umantis.com'],
});

export const { isCompanyJob: isStadtSchaffhausenJob, isTrustedDomain } = publicEmployerMatchers(STADT_SCHAFFHAUSEN_EMPLOYER);

export const stadtSchaffhausenListingUrl = (page) => (
  `https://jobs.stadt-schaffhausen.ch/freie-stellen/${page > 1 ? `page/${page}/` : ''}`
);

export function parseStadtSchaffhausenListing(html = '') {
  const declared = Number(/Inserate:\s*<span class="res">\s*(\d+)/.exec(html)?.[1] ?? NaN);
  const entries = [...String(html).matchAll(/<a href="([^"]+)" class="job-post"[^>]*>([\s\S]*?)<\/a>/g)].map(([, href, inner]) => {
    const url = cleanText(href);
    const heading = /<h2>([\s\S]*?)<\/h2>/.exec(inner)?.[1] || '';
    return {
      url,
      title: cleanText(heading.replace(/<span class="show-percent">[\s\S]*?<\/span>/, '')),
      workload: cleanText(/<span class="show-percent">([\s\S]*?)<\/span>/.exec(heading)?.[1]),
    };
  }).filter((entry) => isTrustedDomain(entry.url));
  return { declared, entries };
}

/**
 * The vacancy's number: Umantis carries it in the address, and a WordPress ad
 * confirms the one in its address by applying with it. Any other number there
 * («lehre-2027») is no identity, so the whole last segment is.
 */
function vacancyId(url, html) {
  const umantis = /\/Vacancies\/(\d+)\//.exec(url)?.[1];
  if (umantis) return umantis;
  // A name with special characters comes percent-encoded; the id takes letters, digits and dashes.
  const segment = slugify(decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || ''), 200);
  const applied = [...html.matchAll(/umantis\.com\/Vacancies\/(\d+)\/Application/g)]
    .map((match) => match[1])
    .find((id) => new RegExp(`-${id}(?:-|$)`).test(segment));
  return applied || segment;
}

// SH POWER, the city's energy utility («das führende kommunale …»), hires in its own name.
const SH_POWER_RE = /(?<!\p{L})SH ?POWER ist(?!\p{L})/u;

/** Structured data of a WordPress ad; an unescaped quote in its body text breaks the block, so drop that field. */
function readPosting(html) {
  return readJobPosting(html)
    || readJobPosting(html.replace(/"description"\s*:\s*"[\s\S]*?",\s*(?="identifier"|"datePosted"|"hiringOrganization")/, ''));
}

export function extractStadtSchaffhausenBody(html = '') {
  const start = html.indexOf('<div class="block lead"');
  if (start < 0) return '';
  // The ad ends where the employer's publicity blocks begin.
  const end = html.slice(start).search(/<(?:div|section) class="(?:[^"]*\s)?(?:bg-beige|benefits|gruende)(?:\s[^"]*)?"/);
  return end < 0 ? '' : htmlToText(html.slice(start, start + end));
}

export function fetchAllStadtSchaffhausenJobs(options = {}) {
  const config = { origins: STADT_SCHAFFHAUSEN_EMPLOYER.origins };
  return withPublicReader(options, config, async (read) => {
    const listing = new Map();
    let declared = NaN;
    for (let page = 1; ; page += 1) {
      const result = parseStadtSchaffhausenListing((await read(stadtSchaffhausenListingUrl(page))).body);
      if (!Number.isFinite(result.declared)) throw new Error('stadt-schaffhausen: listing without its declared total');
      declared = result.declared;
      const before = listing.size;
      for (const entry of result.entries) listing.set(entry.url, entry);
      if (listing.size >= declared || listing.size === before) break;
    }
    assertListingComplete(STADT_SCHAFFHAUSEN_EMPLOYER, [...listing.values()], declared);
    return collectPublicVacancies(STADT_SCHAFFHAUSEN_EMPLOYER, [...listing.values()], async (entry) => {
      const html = (await read(entry.url)).body;
      const listed = {
        ...entry,
        id: vacancyId(entry.url, html),
        company: SH_POWER_RE.test(htmlToText(html)) ? 'SH POWER' : '',
      };
      if (entry.url.includes('.umantis.com/')) {
        return buildPublicVacancy(STADT_SCHAFFHAUSEN_EMPLOYER, { ...listed, description: extractUmantisDetailContent(html) });
      }
      const posting = readPosting(html);
      return buildPublicVacancy(STADT_SCHAFFHAUSEN_EMPLOYER, {
        ...listed,
        term: entry.title,
        datePosted: posting?.datePosted,
        places: posting?.places,
        description: extractStadtSchaffhausenBody(html) || posting?.description,
      });
    }, options);
  });
}
