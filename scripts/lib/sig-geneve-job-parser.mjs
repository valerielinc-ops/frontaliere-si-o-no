/**
 * SIG Genève's public SuccessFactors jobs2web board.
 *
 * The server-rendered listing declares its full result count and exposes ten
 * rows per page. Detail pages are read from the same host; no browser, login,
 * proxy, or challenge-solving path is used. A partial list or unreadable detail
 * fails the crawl so the standard pipeline keeps the prior slice.
 */
import {
  assertListingComplete,
  buildPublicVacancy,
  publicEmployerMatchers,
  removeContactPersons,
} from './public-employer-source.mjs';
import {
  parseCsbDetailPage,
  parseCsbSearchResults,
} from './successfactors-shared-job-parser-common.mjs';
import { extractJobs2WebDeclaredTotal, jobs2WebDeclaresNoResults } from './ats-clients/successfactors-client.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import {
  isSuccessFactorsWidgetText,
  sanitizeSuccessFactorsField,
  stripSuccessFactorsMoreLocations,
} from './successfactors-jobs2web-widget-guard.mjs';
import { decodeEntities } from './hospital-custom-html-helpers.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { stripPersonalJobContacts } from './strip-contact-pii.mjs';

export const SIG_GENEVE_KEY = 'sig-geneve';
export const SIG_GENEVE_EMPLOYER = Object.freeze({
  key: SIG_GENEVE_KEY,
  name: 'Services Industriels de Genève',
  domain: 'sig-ge.ch',
  portal: 'jobs.sig-ge.ch',
  canton: 'GE',
  city: 'Le Lignon',
  postalCode: '1219',
  streetAddress: 'Chemin du Château-Bloch 2',
  origins: ['https://jobs.sig-ge.ch'],
  urlPrefixes: ['https://jobs.sig-ge.ch/job/'],
});

export const SIG_GENEVE_LISTING_URL =
  'https://jobs.sig-ge.ch/go/Nos-offres-d%27emploi/4179501/';
export const SIG_GENEVE_USER_AGENT = 'FrontaliereTicino-JobCrawler/2.0 (+https://frontaliereticino.ch)';

const PAGE_SIZE = 10;
const MAX_LISTING_PAGES = 100;
const DEFAULT_REQUEST_DELAY_MS = 1000;
const SOURCE_ORIGIN = new URL(SIG_GENEVE_LISTING_URL).origin;
const ACCESS_CHALLENGE_RX = /(?:cf-chl-|challenge-platform|cf-turnstile|captcha(?:\s|[-_])|checking your browser|verify you are (?:a )?human|robot check|unusual traffic|access denied|loginFlowRequired\s*=\s*true|authentication required)/i;

let lastRequestStartedAt = 0;
let requestQueue = Promise.resolve();

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stoppedError(message, code = 'SIG_GENEVE_SOURCE_ERROR') {
  return Object.assign(new Error(message), { code });
}

function assertSourceUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw stoppedError(`SIG Genève: invalid source URL`);
  }
  if (url.origin !== SOURCE_ORIGIN) {
    throw stoppedError(`SIG Genève: refused URL outside ${SOURCE_ORIGIN}`);
  }
  return url;
}

async function readSourceHtml(rawUrl, { fetchImpl = globalThis.fetch, delayMs = DEFAULT_REQUEST_DELAY_MS } = {}) {
  const url = assertSourceUrl(rawUrl);
  if (typeof fetchImpl !== 'function') throw stoppedError('SIG Genève: fetch is unavailable');

  const request = requestQueue.then(async () => {
    const waitMs = Math.max(0, lastRequestStartedAt + Math.max(0, delayMs) - Date.now());
    if (waitMs > 0) await delay(waitMs);
    lastRequestStartedAt = Date.now();

    let response;
    try {
      response = await fetchImpl(url.href, {
        headers: {
          'User-Agent': SIG_GENEVE_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'fr-CH,fr;q=0.9',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(25_000),
      });
    } catch (error) {
      throw stoppedError(`SIG Genève: source request failed (${error?.message || error})`);
    }

    if (response.status === 403 || response.status === 429) {
      throw stoppedError(`SIG Genève: stopped after HTTP ${response.status}`, 'SIG_GENEVE_ACCESS_BLOCKED');
    }
    if (response.status >= 300 && response.status < 400) {
      throw stoppedError(`SIG Genève: refused source redirect (HTTP ${response.status})`);
    }
    if (!response.ok) {
      throw stoppedError(`SIG Genève: source returned HTTP ${response.status}`);
    }

    const html = await response.text();
    if (ACCESS_CHALLENGE_RX.test(html)) {
      throw stoppedError('SIG Genève: stopped after an access or anti-robot challenge', 'SIG_GENEVE_ACCESS_BLOCKED');
    }
    return html;
  });
  requestQueue = request.then(() => undefined, () => undefined);
  return request;
}

function resolveSameHostUrl(rawUrl, baseUrl, kind) {
  const decoded = decodeEntities(decodeEntities(String(rawUrl || '').trim()));
  let url;
  try {
    url = new URL(decoded, baseUrl);
  } catch {
    throw stoppedError(`SIG Genève: invalid ${kind} URL`);
  }
  if (url.origin !== SOURCE_ORIGIN) {
    throw stoppedError(`SIG Genève: refused ${kind} URL outside ${SOURCE_ORIGIN}`);
  }
  if (kind === 'detail' && !url.pathname.startsWith('/job/')) {
    throw stoppedError('SIG Genève: listing row did not point to a job detail');
  }
  return url.href;
}

function listingPageUrl(offset) {
  const url = new URL(SIG_GENEVE_LISTING_URL);
  if (offset > 0) {
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/${offset}/`;
  }
  url.searchParams.set('q', '');
  url.searchParams.set('sortColumn', 'referencedate');
  url.searchParams.set('sortDirection', 'desc');
  return url.href;
}

/** Parse one jobs2web listing page and retain the count declared by the source. */
export function parseSigGeneveListing(html = '', pageUrl = SIG_GENEVE_LISTING_URL) {
  const source = String(html || '');
  if (ACCESS_CHALLENGE_RX.test(source)) {
    throw stoppedError('SIG Genève: listing contains an access or anti-robot challenge', 'SIG_GENEVE_ACCESS_BLOCKED');
  }

  const declaredTotal = extractJobs2WebDeclaredTotal(source) ?? (jobs2WebDeclaresNoResults(source) ? 0 : null);
  if (!Number.isInteger(declaredTotal) || declaredTotal < 0) {
    throw stoppedError('SIG Genève: listing total is missing or unreadable');
  }

  const rows = parseCsbSearchResults(source);
  const entries = rows.map((row) => {
    const title = sanitizeSuccessFactorsField(row.title);
    if (!title || isSuccessFactorsWidgetText(title)) {
      throw stoppedError('SIG Genève: a listing row has no readable job title');
    }
    const id = String(row.jobId || '').trim();
    if (!/^\d+$/.test(id)) throw stoppedError('SIG Genève: a listing row has no stable requisition id');
    return {
      id,
      title,
      url: resolveSameHostUrl(row.relUrl, pageUrl, 'detail'),
    };
  });

  if (entries.length > declaredTotal) {
    throw stoppedError(`SIG Genève: parsed ${entries.length} rows but the source declares ${declaredTotal}`);
  }
  if (declaredTotal > 0 && entries.length === 0) {
    throw stoppedError(`SIG Genève: source declares ${declaredTotal} jobs but the page has no readable rows`);
  }

  return { entries, declaredTotal };
}

/** Convert one server-rendered detail page into a source-language vacancy. */
export function parseSigGeneveDetail(html = '', listing = {}) {
  const source = String(html || '');
  if (ACCESS_CHALLENGE_RX.test(source)) {
    throw stoppedError('SIG Genève: detail contains an access or anti-robot challenge', 'SIG_GENEVE_ACCESS_BLOCKED');
  }
  const detail = parseCsbDetailPage(source);
  if (!detail) throw stoppedError(`SIG Genève: detail page is not a readable vacancy (${listing.id || 'unknown id'})`);

  const title = sanitizeSuccessFactorsField(detail.title || listing.title || '');
  if (!title || isSuccessFactorsWidgetText(title)) {
    throw stoppedError(`SIG Genève: detail has no readable job title (${listing.id || 'unknown id'})`);
  }
  if (detail.language && detail.language !== 'fr') {
    throw stoppedError(`SIG Genève: expected a French source page, found ${detail.language}`);
  }

  const rawDescription = sanitizeSuccessFactorsField(detail.descriptionText || '');
  const description = stripPersonalJobContacts(removeContactPersons(rawDescription), 'fr').trim();
  if (!meetsSourceBodyFloor(description)) {
    throw stoppedError(`SIG Genève: detail body is below the source text floor (${listing.id || 'unknown id'})`);
  }

  const locationCandidate = detail.city || String(detail.location || '').split(',')[0];
  const city = sanitizeSuccessFactorsField(
    stripSuccessFactorsMoreLocations(locationCandidate, { warn: false }),
  );
  const places = city
    ? [{
        locality: city,
        postalCode: detail.postalCode || '',
        streetAddress: detail.streetAddress || '',
        addressRegion: detail.region || '',
        addressCountry: detail.country || '',
      }]
    : [];

  const url = resolveSameHostUrl(listing.url || '', SIG_GENEVE_LISTING_URL, 'detail');
  const job = buildPublicVacancy(SIG_GENEVE_EMPLOYER, {
    id: String(listing.id || ''),
    url,
    title,
    description,
    places,
    sourceLang: 'fr',
    datePosted: detail.postedDate || '',
    workload: detail.rateText || '',
    employmentType: detail.rateText || '',
    term: /\bCDD\b/i.test(title) ? 'déterminé' : '',
  });
  if (!job) throw stoppedError(`SIG Genève: refused a vacancy without a Swiss work location (${listing.id || 'unknown id'})`);

  const applyUrl = detail.applyUrl
    ? resolveSameHostUrl(detail.applyUrl, url, 'application')
    : url;
  return { ...job, applyUrl };
}

/**
 * Read the complete declared listing and every listed detail page.
 * `fetchImpl` and `delayMs` are injectable for reduced synthetic fixtures.
 */
export async function fetchAllSigGeneveJobs({
  fetchImpl = globalThis.fetch,
  delayMs = DEFAULT_REQUEST_DELAY_MS,
  pageSize = PAGE_SIZE,
} = {}) {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw stoppedError('SIG Genève: invalid listing page size');
  }
  const entriesById = new Map();
  let declaredTotal = null;
  let expectedPages = null;

  for (let page = 0; page < MAX_LISTING_PAGES; page += 1) {
    const offset = page * pageSize;
    const pageUrl = listingPageUrl(offset);
    const parsed = parseSigGeneveListing(await readSourceHtml(pageUrl, { fetchImpl, delayMs }), pageUrl);
    if (declaredTotal === null) {
      declaredTotal = parsed.declaredTotal;
      expectedPages = Math.ceil(declaredTotal / pageSize);
      if (expectedPages > MAX_LISTING_PAGES) {
        throw stoppedError(`SIG Genève: declared listing exceeds ${MAX_LISTING_PAGES} pages`);
      }
    } else if (parsed.declaredTotal !== declaredTotal) {
      throw stoppedError(`SIG Genève: declared total changed from ${declaredTotal} to ${parsed.declaredTotal}`);
    }

    for (const entry of parsed.entries) {
      const previous = entriesById.get(entry.id);
      if (previous && previous.url !== entry.url) {
        throw stoppedError(`SIG Genève: requisition ${entry.id} has conflicting detail URLs`);
      }
      entriesById.set(entry.id, entry);
    }
    if (entriesById.size > declaredTotal) {
      throw stoppedError(`SIG Genève: parsed more than the declared ${declaredTotal} jobs`);
    }
    if (entriesById.size === declaredTotal) break;
    if (parsed.entries.length === 0) {
      throw stoppedError(`SIG Genève: pagination stopped at ${entriesById.size} of ${declaredTotal} listings`);
    }
    if (page + 1 >= expectedPages) break;
  }

  const entries = [...entriesById.values()];
  assertListingComplete(SIG_GENEVE_EMPLOYER, entries, declaredTotal);
  if (entries.length !== declaredTotal) {
    throw stoppedError(`SIG Genève: read ${entries.length} of ${declaredTotal} declared listings`);
  }

  if (declaredTotal === 0) {
    // The board itself says so: the stored vacancies are closed, not unread.
    return markAuthoritativeEmptySnapshot([], 'SIG Genève listing states that it has no open vacancy');
  }

  const jobs = [];
  for (const entry of entries) {
    const detailHtml = await readSourceHtml(entry.url, { fetchImpl, delayMs });
    jobs.push(parseSigGeneveDetail(detailHtml, entry));
  }
  if (jobs.length !== declaredTotal) {
    throw stoppedError(`SIG Genève: built ${jobs.length} of ${declaredTotal} declared vacancies`);
  }

  console.log(`📋 ${SIG_GENEVE_EMPLOYER.name}: ${jobs.length}/${declaredTotal} vacancies read`);
  return Object.assign(jobs, { discoveredCount: declaredTotal });
}

export const {
  isCompanyJob: isSigGeneveJob,
  isTrustedDomain: isSigGeneveTrustedDomain,
} = publicEmployerMatchers(SIG_GENEVE_EMPLOYER);
