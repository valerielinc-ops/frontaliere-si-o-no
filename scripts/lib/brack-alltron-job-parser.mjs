#!/usr/bin/env node
/** Brack.Alltron's corporate careers list selects the public Recruitee offers. */
import { normalizeSpace, slugify, stripHtml } from './crawler-template.mjs';
import { guessCategory } from './dedicated-crawler-common.mjs';
import { readAttr, scanMarkupTags } from './html-attr.mjs';
import { mergeJobIdentity } from './job-match-key.mjs';
import { findSwissRecruiteeLocation } from './recruitee-country-guard.mjs';
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { normalizeCantonCode } from './target-swiss-locations.mjs';

export const BRACK_ALLTRON_KEY = 'brack-alltron';
export const BRACK_ALLTRON_COMPANY_NAME = 'Brack.Alltron AG';
export const BRACK_ALLTRON_COMPANY_DOMAIN = 'brack.ch';

const BOARD_URL = 'https://brackalltron.ch/jobs/_list';
const RECRUITEE_ORIGIN = 'https://brackalltronag.recruitee.com';
const CORPORATE_DOMAINS = ['brack.ch', 'brackalltron.ch', 'alltron.ch', 'competec.ch'];
const EMPLOYMENT_TYPES = {
  fulltime_permanent: 'FULL_TIME',
  parttime_permanent: 'PART_TIME',
  internship: 'INTERN',
  apprenticeship: 'OTHER',
};

function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url : null;
  } catch {
    return null;
  }
}

function detailPath(value) {
  const url = httpsUrl(value);
  if (url?.origin !== RECRUITEE_ORIGIN) return '';
  const path = url.pathname.replace(/\/$/, '');
  return /^\/o\/[^/]+$/.test(path) ? path : '';
}

export function isTrustedDomain(value) {
  const url = httpsUrl(value);
  if (!url) return false;
  return url.origin === RECRUITEE_ORIGIN
    || CORPORATE_DOMAINS.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`))
    // Stored rows from the prior ATS may still have the tenant-scoped listing URL.
    || (url.hostname === 'ohws.prospective.ch' && url.pathname.startsWith('/public/v1/medium/1005615/'));
}

export function isBrackAlltronJob(job) {
  const company = normalizeSpace(job?.company).toLowerCase();
  return job?.companyKey === BRACK_ALLTRON_KEY
    || company === BRACK_ALLTRON_COMPANY_NAME.toLowerCase()
    || isTrustedDomain(job?.url);
}

export function brackAlltronMatchKey(job) {
  // The numeric offer ID survives a Recruitee URL slug change. Its namespace
  // is distinct from old Prospective IDs (no source-provided crosswalk).
  const nativeId = /^brack-alltron-recruitee-([1-9]\d*)$/.exec(job?.id || '');
  return detailPath(job?.url) && nativeId && Number.isSafeInteger(Number(nativeId[1]))
    ? job.id
    : mergeJobIdentity(job);
}

async function fetchSource(url, accept) {
  const response = await fetch(url, {
    headers: {
      Accept: accept,
      'User-Agent': process.env.JOBS_CRAWLER_USER_AGENT
        || 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20_000),
  });
  if (!response.ok) throw new Error(`Brack.Alltron source HTTP ${response.status} (${new URL(url).hostname})`);
  return response;
}

async function fetchBoard(limit) {
  const response = await fetchSource(`${BOARD_URL}?limit=${limit}`, 'text/html');
  const html = await response.text();
  const tags = scanMarkupTags(html);
  const counters = tags.filter((tag) => tag.name === 'p' && !tag.closing
    && readAttr(tag.raw, 'class').split(/\s+/).includes('joblist__count'));
  const counter = counters[0];
  const nextTag = counter && tags[tags.indexOf(counter) + 1];
  const count = counters.length === 1 && nextTag?.closing && nextTag.name === 'p'
    ? /^\s*(\d+)\s+Stellen?\s*$/.exec(html.slice(counter.end, nextTag.index))
    : null;
  const total = count ? Number(count[1]) : NaN;
  if (!Number.isSafeInteger(total)) throw new Error('Brack.Alltron board listing count is missing or malformed');

  const paths = tags
    .filter((tag) => tag.name === 'a' && !tag.closing && readAttr(tag.raw, 'class').split(/\s+/).includes('joblist__link'))
    .map((tag) => detailPath(readAttr(tag.raw, 'href')));
  if (paths.includes('') || new Set(paths).size !== paths.length || paths.length !== Math.min(limit, total)) {
    throw new Error('Brack.Alltron board listing is incomplete or contains invalid offer URLs');
  }
  return { total, paths };
}

function hasHistoricalSourcePostingDate(existingJobs, id) {
  return existingJobs.some((job) => {
    if (job?.id !== id || job?.companyKey !== BRACK_ALLTRON_KEY || job?.postingDateSource !== 'reported') {
      return false;
    }
    return [job.datePosted, job.postedDate]
      .some((storedDate) => sourcePostingDateFields(storedDate).postingDateSource === 'reported');
  });
}

function buildJob(offer, path, existingJobs) {
  const id = offer?.id;
  const applyUrl = httpsUrl(offer?.careers_apply_url);
  if (!Number.isSafeInteger(id) || id < 1 || offer.company_name !== BRACK_ALLTRON_COMPANY_NAME
      || offer.status !== 'published' || applyUrl?.origin !== RECRUITEE_ORIGIN
      || applyUrl.pathname.replace(/\/$/, '') !== `${path}/c/new`) {
    throw new Error(`Brack.Alltron invalid Recruitee offer identity for ${path}`);
  }
  const workplace = findSwissRecruiteeLocation(offer.locations);
  const location = normalizeSpace(workplace?.city);
  const canton = normalizeCantonCode(workplace?.state_code);
  const postalCode = normalizeSpace(workplace?.postal_code);
  const streetAddress = normalizeSpace(workplace?.street);
  const title = normalizeSpace(offer.translations?.de?.title || offer.title);
  const description = [
    offer.translations?.de?.description || offer.description,
    offer.translations?.de?.requirements || offer.requirements,
  ].map((html) => stripHtml(html)).filter(Boolean).join('\n\n');
  if (!title || !description || !location || !canton || !/^\d{4}$/.test(postalCode) || !streetAddress) {
    throw new Error(`Brack.Alltron incomplete Recruitee offer for ${path}`);
  }

  const slug = slugify(`${title} ${BRACK_ALLTRON_KEY} ${location}`);
  const employmentType = EMPLOYMENT_TYPES[offer.employment_type_code] || 'OTHER';
  const publishedAt = typeof offer.published_at === 'string'
    ? offer.published_at.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/, '$1T$2Z')
    : '';
  const postingDates = sourcePostingDateFields(publishedAt);
  const jobId = `${BRACK_ALLTRON_KEY}-recruitee-${id}`;
  if (postingDates.postingDateSource !== 'reported' && !hasHistoricalSourcePostingDate(existingJobs, jobId)) {
    throw new Error(`Brack.Alltron source snapshot has no valid published_at for ${path}`);
  }
  return {
    id: jobId,
    slug,
    slugByLocale: { de: slug },
    company: BRACK_ALLTRON_COMPANY_NAME,
    companyKey: BRACK_ALLTRON_KEY,
    companyDomain: BRACK_ALLTRON_COMPANY_DOMAIN,
    title,
    titleByLocale: { de: title },
    description,
    descriptionByLocale: { de: description },
    source: 'Brack.Alltron AG Dedicated Parser (Recruitee)',
    sourceLang: 'de',
    needsRetranslation: true,
    url: `${RECRUITEE_ORIGIN}${path}`,
    applyUrl: applyUrl.href,
    location,
    canton,
    postalCode,
    streetAddress,
    addressLocality: location,
    addressRegion: canton,
    addressCountry: 'CH',
    country: 'CH',
    category: guessCategory(title, description),
    contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
    employmentType,
    sector: 'E-commerce / Distribuzione elettronica',
    currency: 'CHF',
    featured: false,
    crawledAt: new Date().toISOString(),
    ...postingDates,
  };
}

export async function fetchAllBrackAlltronJobs({ existingJobs = [] } = {}) {
  const first = await fetchBoard(10);
  // Like the official "load more" button, request the complete prefix with
  // a larger limit. Offset pagination repeats the same prefix on this board.
  const board = first.total > first.paths.length ? await fetchBoard(first.total) : first;
  if (board.total !== first.total || first.paths.some((path) => !board.paths.includes(path))) {
    throw new Error('Brack.Alltron board changed during the crawl');
  }
  const response = await fetchSource(`${RECRUITEE_ORIGIN}/api/offers/`, 'application/json');
  const data = await response.json();
  if (!Array.isArray(data?.offers)) throw new Error('Brack.Alltron Recruitee response is missing offers');
  if (board.total === 0 && data.offers.length > 0) {
    throw new Error('Brack.Alltron board and Recruitee disagree on an empty listing');
  }

  const boardPaths = new Set(board.paths);
  const jobs = new Map();
  const ids = new Set();
  for (const offer of data.offers) {
    const path = detailPath(offer?.careers_url);
    if (!boardPaths.has(path)) continue;
    const job = buildJob(offer, path, existingJobs);
    if (jobs.has(path) || ids.has(job.id)) throw new Error('Brack.Alltron duplicate Recruitee offer identity');
    jobs.set(path, job);
    ids.add(job.id);
  }
  if (jobs.size !== board.total) throw new Error('Brack.Alltron Recruitee feed does not cover the official board');

  // A verified zero still follows the standard runner's empty-source guard.
  return board.paths.map((path) => jobs.get(path));
}
