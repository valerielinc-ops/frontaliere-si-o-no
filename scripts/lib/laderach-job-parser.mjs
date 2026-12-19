import { decode as decodeHTML } from 'html-entities';
import { truncateSlugAtWordBoundary } from './slug-truncate.mjs';
/**
 * Läderach (Schweiz) AG job parser — Softgarden career platform (Next.js).
 * Source: https://laderach.career.softgarden.de/jobs/
 *
 * The listing page embeds all jobs in a __NEXT_DATA__ script tag.
 * Detail pages also use __NEXT_DATA__ for metadata + JSON-LD for the description.
 */

import { inferAnyCanton } from './target-swiss-locations.mjs';
import { readAttr } from './html-attr.mjs';
import { extractJobPostingNodes } from './jobposting-jsonld.mjs';
import { fetchWithRetry } from './transient-fetch.mjs';

const JOB_FEED_URL = 'https://laderach.career.softgarden.de/jobs.json';
const CAREERS_BASE = 'https://laderach.career.softgarden.de';
const UA = 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';

export function normalizeLaderachJobUrl(rawUrl = '') {
  try {
    const url = new URL(String(rawUrl || '').trim(), CAREERS_BASE);
    const isJobPath = /^\/jobs\/\d+\/[^/]+\/?$/i.test(url.pathname);
    if (url.protocol !== 'https:' || url.origin !== CAREERS_BASE || url.username || url.password || !isJobPath) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

// ── shared utilities ──────────────────────────────────────────────────

export function stripHtml(html = '') {
  const out = decodeHTML(String(html || '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/h[1-6]>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, ' '), { scope: 'strict' })
    .replaceAll('\u00a0', ' ');
  // Preserve newlines introduced by <li>, <br>, <p>, <h*> markers — the audit
  // detects structured content via "^\\s*[-•*]\\s/m". Collapsing \s+ → ' ' would
  // flatten every bullet into one line and trip the no-structured-content gate.
  return out
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n[^\S\n]+/g, '\n')
    .replace(/[^\S\n]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function slugify(value = '') {
  return truncateSlugAtWordBoundary(String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-'), 180);
}

export function inferEmploymentType(title = '', description = '', percentage = '') {
  const combined = `${title} ${percentage} ${description}`;
  if (/part[- ]?time|teilzeit|tempo parziale|temps partiel/i.test(combined)) return 'PART_TIME';
  const pctMatch = combined.match(/(\d{2,3})\s*[-–]\s*(\d{2,3})\s*%/) || combined.match(/(\d{2,3})\s*%/);
  if (pctMatch) {
    const maxPct = pctMatch[2] ? parseInt(pctMatch[2]) : parseInt(pctMatch[1]);
    if (maxPct < 80) return 'PART_TIME';
  }
  return 'FULL_TIME';
}

// ── listing parsing ───────────────────────────────────────────────────

/**
 * Extract __NEXT_DATA__ JSON from a Softgarden HTML page.
 * Returns the parsed object or null.
 */
export function extractNextData(html) {
  if (!html || typeof html !== 'string') return null;
  const m = html.match(/<script\s+id="__NEXT_DATA__"\s+type="application\/json">([\s\S]*?)<\/script>/i);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

/**
 * Parse listing HTML from the Softgarden careers page.
 * Extracts jobs from __NEXT_DATA__ → props.pageProps.jobs[].
 * Each job: { jobPostingId, title, link, location, additionalLocations }
 */
export function parseLaderachListingHtml(html) {
  if (!html || typeof html !== 'string') return [];

  const nextData = extractNextData(html);
  if (nextData) {
    const rawJobs = nextData?.props?.pageProps?.jobs;
    if (Array.isArray(rawJobs) && rawJobs.length > 0) {
      return parseLaderachNextDataJobs(rawJobs);
    }
  }

  // Fallback: parse <li><a> links from the server-rendered HTML
  return parseLaderachHtmlFallback(html);
}

/**
 * Parse the jobs array from __NEXT_DATA__ pageProps.
 */
export function parseLaderachNextDataJobs(jobs) {
  if (!Array.isArray(jobs)) return [];
  const seen = new Set();
  const result = [];

  for (const item of jobs) {
    if (!item || !item.title) continue;
    const jobId = String(item.jobPostingId || '');
    // A malformed/relocated item.link would previously still be accepted as-is
    // (pre-source-origin-restriction); now that normalizeLaderachJobUrl gates
    // strictly, fall back to a URL rebuilt from the known-safe jobId+slug
    // pattern instead of dropping the job outright.
    const url = normalizeLaderachJobUrl(item.link)
      || (/^\d+$/.test(jobId) ? normalizeLaderachJobUrl(`/jobs/${jobId}/${slugify(item.title)}/`) : null);
    if (!url || seen.has(url)) continue;
    seen.add(url);

    result.push({
      id: slugify(item.title),
      jobId,
      title: String(item.title).trim(),
      url,
      location: String(item.location || '').trim(),
      canton: inferAnyCanton(String(item.location || '').trim()) || '',
      department: '',
    });
  }
  return result;
}

function textValue(value) {
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
  if (value && typeof value === 'object' && typeof value.name === 'string') return value.name.trim();
  return '';
}

function feedJobLocations(item) {
  const sourceLocations = item?.jobLocation == null
    ? []
    : Array.isArray(item.jobLocation) ? item.jobLocation : [item.jobLocation];
  const addresses = sourceLocations.map((sourceLocation) => {
    const address = sourceLocation?.address && typeof sourceLocation.address === 'object'
      ? sourceLocation.address
      : {};
    return {
      addressLocality: textValue(address.addressLocality) || textValue(sourceLocation?.name),
      addressRegion: textValue(address.addressRegion),
      addressCountry: textValue(address.addressCountry),
      postalCode: textValue(address.postalCode),
      streetAddress: textValue(address.streetAddress),
    };
  });

  // Preserve an unstructured top-level location only as an unknown address.
  // The runner requires an explicit country and source locality before it can
  // publish a Swiss record.
  if (addresses.length === 0 && textValue(item?.location)) {
    addresses.push({
      addressLocality: textValue(item.location),
      addressRegion: '',
      addressCountry: '',
      postalCode: '',
      streetAddress: '',
    });
  }
  return addresses;
}

/**
 * Parse Softgarden's complete structured active-job feed. Its declared item
 * count is checked before any vacancy list can reach the writer.
 */
export function parseLaderachJobFeed(feed) {
  const entries = feed?.dataFeedElement;
  const expectedCount = feed?.numberOfItems;
  if (!Array.isArray(entries) || !Number.isSafeInteger(expectedCount) || expectedCount < 0) {
    throw new Error('Läderach structured feed has no valid item count');
  }
  if (expectedCount !== entries.length) {
    throw new Error(`Läderach structured feed count mismatch: declared=${expectedCount}, received=${entries.length}`);
  }
  const seen = new Set();
  const result = [];

  for (const entry of entries) {
    const item = entry?.item;
    const title = textValue(item?.title);
    const url = normalizeLaderachJobUrl(item?.url);
    if (!title || !url) throw new Error('Läderach structured feed contains an invalid job item');
    if (seen.has(url)) throw new Error(`Läderach structured feed contains duplicate job URL: ${url}`);
    seen.add(url);
    const jobId = textValue(item?.identifier?.value) || url.match(/\/jobs\/(\d+)\//i)?.[1] || '';
    const jobLocations = feedJobLocations(item);
    // `location` remains a display field for old consumers. Geography checks
    // use the structured jobLocations and their original country fields only.
    const location = jobLocations
      .map((address) => [address.addressLocality, address.addressRegion, address.addressCountry].filter(Boolean).join(', '))
      .filter(Boolean)
      .join(' / ');
    result.push({
      id: slugify(title),
      jobId,
      title,
      url,
      location,
      jobLocations,
      canton: '',
      department: '',
    });
  }
  if (result.length !== expectedCount) {
    throw new Error(`Läderach structured feed parsed count mismatch: declared=${expectedCount}, parsed=${result.length}`);
  }
  return result;
}

/**
 * Fallback: parse <a href="/jobs/ID/Slug/"> links from server-rendered HTML.
 */
function parseLaderachHtmlFallback(html) {
  const seen = new Set();
  const jobs = [];
  const pattern = /(<a\b[^>]*>)([\s\S]*?)<\/a>/gi;
  let m;

  while ((m = pattern.exec(html)) !== null) {
    const rawUrl = readAttr(m[1], 'href').trim();
    if (!/\/jobs\/\d+\//i.test(rawUrl)) continue;
    const url = normalizeLaderachJobUrl(rawUrl);
    if (!url) continue;
    if (seen.has(url)) continue;
    seen.add(url);

    const title = stripHtml(m[2]).trim();
    if (!title) continue;

    const idMatch = rawUrl.match(/\/jobs\/(\d+)\//);
    const jobId = idMatch ? idMatch[1] : '';

    // Location is in <small>Locations: <!-- -->City</small> after the <a>
    const ctx = html.slice(m.index, m.index + 500).replace(/<!--[\s\S]*?-->/g, '');
    const locMatch = ctx.match(/<small[^>]*>[^<]*Locations?:\s*([^<]+)/i);
    const location = locMatch ? stripHtml(locMatch[1]).trim() : '';

    jobs.push({
      id: slugify(title),
      jobId,
      title,
      url,
      location,
      canton: inferAnyCanton(location) || '',
      department: '',
    });
  }
  return jobs;
}

// ── detail parsing ────────────────────────────────────────────────────

/**
 * Parse a Läderach detail page. Extracts:
 * - Metadata from __NEXT_DATA__ → data.context.job
 * - Description from JSON-LD JobPosting schema or HTML body fallback
 */
export function parseLaderachDetailHtml(html) {
  if (!html || typeof html !== 'string') return null;

  const result = {};

  // Extract metadata from __NEXT_DATA__
  const nextData = extractNextData(html);
  if (nextData) {
    const job = nextData?.props?.pageProps?.data?.context?.job;
    if (job) {
      if (job.title) result.title = String(job.title).trim();
      if (job.city) result.location = String(job.city).trim();
      if (job.employmentType) result.employmentTypeRaw = String(job.employmentType).trim();
      if (job.workTime) result.workTime = String(job.workTime).trim();
    }
  }

  // Extract description from JSON-LD JobPosting
  let description = '';
  const ld = extractJobPostingNodes(html)[0];
  if (ld?.description) description = stripHtml(ld.description);

  // Fallback: extract from HTML body
  if (!description || description.length < 30) {
    const mainMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
    if (mainMatch) description = stripHtml(mainMatch[1]);
  }
  if (!description || description.length < 30) {
    const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    if (bodyMatch) description = stripHtml(bodyMatch[1]);
  }

  if (description && description.length >= 30) {
    result.description = description;
  }

  return Object.keys(result).length > 0 ? result : null;
}

// ── fetch helpers ─────────────────────────────────────────────────────

function terminalHttpError(error, suffix = ' (after retries)') {
  if (!Number.isFinite(error?.status)) return error;
  const terminal = new Error(`${error.message}${suffix}`, { cause: error });
  for (const marker of [
    'status',
    'retryable',
    'retryBudgetExhausted',
    'retryExhausted',
    'feedEndpointUnavailable',
    'antiBotExhausted',
    'code',
  ]) {
    if (error?.[marker] !== undefined) terminal[marker] = error[marker];
  }
  if (error?.name) terminal.name = error.name;
  return terminal;
}

async function fetchLaderachJobFeed(timeoutMs) {
  try {
    return await fetchWithRetry(async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(JOB_FEED_URL, {
          headers: { Accept: 'application/json', 'User-Agent': UA },
          signal: controller.signal,
        });
        if (!res.ok) {
          const error = new Error(`HTTP ${res.status} for ${JOB_FEED_URL}`);
          error.status = res.status;
          error.response = res;
          throw error;
        }
        return parseLaderachJobFeed(await res.json());
      } finally {
        clearTimeout(timeout);
      }
    }, { label: 'Läderach structured job feed' });
  } catch (error) {
    throw terminalHttpError(error);
  }
}

export async function fetchLaderachJobUrls(timeoutMs = 15_000) {
  // The HTML route can be a non-empty first-page subset. The Softgarden feed
  // exposes its declared total, so it is the sole source accepted for writes.
  return fetchLaderachJobFeed(timeoutMs);
}

export async function fetchLaderachDetailPage(url, timeoutMs = 15_000) {
  const safeUrl = normalizeLaderachJobUrl(url);
  if (!safeUrl) throw new Error(`Läderach detail URL is not canonical: ${String(url || '')}`);
  try {
    return await fetchWithRetry(async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(safeUrl, {
          headers: { 'User-Agent': UA },
          signal: controller.signal,
        });
        if (!res.ok) {
          const error = new Error(`HTTP ${res.status} for ${safeUrl}`);
          error.status = res.status;
          error.response = res;
          throw error;
        }
        const html = await res.text();
        const detail = parseLaderachDetailHtml(html);
        if (!detail) throw new Error(`Läderach detail page had no recognized content: ${safeUrl}`);
        return detail;
      } finally {
        clearTimeout(timeout);
      }
    }, { label: `Läderach detail ${safeUrl}` });
  } catch (error) {
    throw terminalHttpError(error);
  }
}
