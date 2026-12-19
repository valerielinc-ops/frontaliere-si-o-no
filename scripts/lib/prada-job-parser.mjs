import { decode as decodeHTML } from 'html-entities';
import { truncateSlugAtWordBoundary } from './slug-truncate.mjs';
/**
 * Prada Group — jobs.1913group.com job parser
 *
 * Prada Group operates luxury fashion brands with offices and boutiques across Switzerland.
 * The careers portal uses SAP SuccessFactors at:
 *   https://jobs.1913group.com/
 *
 * Search endpoint:
 *   https://jobs.1913group.com/search/?q=&locationsearch=switzerland&searchby=location
 *
 * Job detail URLs follow the pattern:
 *   https://jobs.1913group.com/job/{Location}-{Title}/{jobId}/
 *
 * HTML structure on the search results page:
 *   <table class="searchResults">
 *     <tr class="data-row">
 *       <td class="jobTitle ..."><a/span class="jobTitle-link" href="/job/.../{id}/">Title</a/span></td>
 *       <td class="colLocation ...">Location</td>
 *     </tr>
 *   </table>
 */

import { stripScriptsAndStyles } from './crawler-template.mjs';
import { isLocationExplicitlyForeign } from './dedicated-crawler-common.mjs';
import { extractMetaDescriptionRaw } from './meta-description-extract.mjs';
import { readMetaContent } from './html-attr.mjs';
import {
  canonicalSwissCityName,
  inferAnyCanton,
  isCantonOnlyLabel,
  isKnownSwissCity,
  isSwissLocationText,
  isTargetSwissLocation,
  normalizeSwissTargetLocationText,
} from './target-swiss-locations.mjs';
import {
  isSuccessFactorsWidgetText,
  sanitizeSuccessFactorsField,
  stripSuccessFactorsMoreLocations,
} from './successfactors-jobs2web-widget-guard.mjs';
import { fetchWithRetry, RETRYABLE_STATUS } from './transient-fetch.mjs';

const SEARCH_URL = 'https://jobs.1913group.com/search/?q=&locationsearch=switzerland&searchby=location';
const SECONDARY_SEARCH_URL = 'https://jobs.1913group.com/search/?q=&locationsearch=ticino&searchby=location';
const CAREERS_BASE = 'https://jobs.1913group.com';
const UA = 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';

export function normalizePradaJobUrl(rawUrl = '') {
  try {
    const url = new URL(String(rawUrl || '').trim(), CAREERS_BASE);
    const isJobPath = /^\/job\/[^/]+\/\d+\/?$/i.test(url.pathname);
    const trustedOrigin = url.origin === CAREERS_BASE || url.origin === 'https://jobs.pradagroup.com';
    if (url.protocol !== 'https:' || !trustedOrigin || url.username || url.password || !isJobPath) {
      return null;
    }
    url.hostname = 'jobs.1913group.com';
    return url.href;
  } catch {
    return null;
  }
}

// SuccessFactors detail pages sometimes prefix the city with a Swiss postal
// code ("6850 Mendrisio", "CH-6850 Mendrisio, Ticino") — the same convention
// already stripped for other crawlers, e.g. `agroscope-job-parser.mjs`. The
// separator between the postal code and the city is a space or a hyphen
// ("6850-Mendrisio"): a space-only strip left that variant unstripped and
// still fail-closed, same bug class as the one this stripper exists to fix.
// Only the leading digits (+ separator) are stripped for the ownership
// check. A proven match is returned as the canonical city name so the
// downstream BFS-backed JobPosting locality validator does not reject a
// display-formatted value and fall back to the canton capital.
function stripLeadingSwissPostalCode(value = '') {
  return value.replace(/^(?:CH[-\s])?\d{4}(?:\s+|-(?=\p{L}))(?=\p{L})/iu, '');
}

/**
 * Resolve a Prada listing to a Swiss location proven by the source location
 * and/or the canonical SuccessFactors route.
 * The upstream `locationsearch` parameters are currently ignored by the
 * SuccessFactors tenant, so the listing location plus the canonical route are
 * the source of truth. When the listing location is absent, the route alone
 * may prove a Swiss locality; unknown and conflicting evidence fails closed.
 *
 * @param {{location?: string, url?: string}} job
 * @returns {string|null}
 */
export function resolvePradaSwissLocation(job = {}) {
  const decision = classifyPradaSwissLocation(job);
  return decision.status === 'swiss' ? decision.location : null;
}

/**
 * Classify source-backed Prada geography without treating an unresolved value
 * as proof that a posting is foreign. Search results can be broader than the
 * requested country, but only recognized foreign evidence may be filtered;
 * an unknown or contradictory value must hold the snapshot.
 *
 * @param {{location?: string, url?: string}} job
 * @returns {{status: 'swiss'|'foreign'|'unknown'|'conflict', location: string|null, reason: string}}
 */
export function classifyPradaSwissLocation(job = {}) {
  const location = normalizeSpace(job?.location || '');
  const safeUrl = normalizePradaJobUrl(job?.url || '');
  if (!safeUrl) return { status: 'unknown', location: null, reason: 'non-canonical URL' };
  try {
    const pathname = new URL(safeUrl).pathname;
    const routeSegment = extractPradaRouteSegment(pathname);
    const routeLocation = extractPradaRouteLocation(pathname);
    const sourceIsSwiss = location && isSwissPradaLocation(location);
    const sourceIsForeign = location && isLocationExplicitlyForeign(location);
    const routeForeignLocation = extractPradaForeignRouteLocation(pathname);
    const routeIsForeign = Boolean(routeForeignLocation);

    if ((sourceIsSwiss && routeIsForeign) || (sourceIsForeign && routeLocation)) {
      return { status: 'conflict', location: null, reason: 'source and route geography conflict' };
    }
    if (sourceIsForeign || routeIsForeign) {
      return { status: 'foreign', location: null, reason: 'explicit foreign source location' };
    }
    if (location && !sourceIsSwiss) {
      return { status: 'unknown', location: null, reason: 'unresolved source location' };
    }

    const sourceLocation = extractPradaSourceLocation(location);
    const sourceCanton = inferAnyCanton(sourceLocation || location);
    const routeCanton = inferAnyCanton(routeLocation);
    if (sourceCanton && routeCanton && sourceCanton !== routeCanton) {
      return { status: 'conflict', location: null, reason: 'source and route cantons conflict' };
    }

    const sourceCity = canonicalPradaCity(sourceLocation, sourceCanton);
    const routeCity = canonicalPradaCity(routeLocation, routeCanton);
    if (sourceCity && routeCity && sourceCity !== routeCity) {
      return { status: 'conflict', location: null, reason: 'source and route localities conflict' };
    }

    // Prefer the source spelling (for example Zürich rather than the
    // transliterated Zurich route token) only when it identifies the same
    // concrete municipality. Canton-only/country-level source text is not a
    // locality, so prefer the concrete route city instead.
    const resolved = sourceCity
      ? sourceLocation
      : routeCity
        ? routeLocation
        : '';
    return resolved && inferAnyCanton(resolved)
      ? { status: 'swiss', location: resolved, reason: 'verified Swiss source location' }
      : { status: 'unknown', location: null, reason: routeSegment ? 'unresolved source route' : 'missing source locality' };
  } catch {
    return { status: 'unknown', location: null, reason: 'malformed source geography' };
  }
}

function isSwissPradaLocation(value = '') {
  return isTargetSwissLocation(value, { includeGrigioni: true, includeBorderProximity: false })
    || isSwissLocationText(value);
}

function extractPradaSourceLocation(value = '') {
  const candidate = stripLeadingSwissPostalCode(normalizeSpace(value));
  if (!candidate) return '';
  if (/^\d{4}(?:\b|-)/u.test(candidate)) return '';
  return normalizePradaLocality(candidate.split(',')[0]);
}

function extractPradaRouteSegment(pathname = '') {
  return String(pathname || '').match(/^\/job\/([^/]+)\/\d+\/?$/i)?.[1] || '';
}

function extractPradaRouteLocation(pathname = '') {
  const routeSegment = extractPradaRouteSegment(pathname);
  if (!routeSegment) return '';
  const segments = decodeURIComponent(routeSegment).split('-').filter(Boolean);
  // SuccessFactors encodes multi-word localities as a prefix of the slug
  // (`St-Moritz-...`, `Villars-sur-Ollon-...`) and sometimes marks the
  // boundary with an underscore. Try increasingly long prefixes and let the
  // shared location helper identify the first Swiss locality; no city list is
  // needed here.
  for (let length = 1; length <= segments.length; length += 1) {
    const rawCandidate = segments.slice(0, length).join(' ');
    const candidate = normalizePradaLocality(rawCandidate.replace(/_/g, ' '));
    if (candidate && isSwissPradaLocation(candidate)) return candidate;
  }
  return '';
}

function extractPradaForeignRouteLocation(pathname = '') {
  const routeSegment = extractPradaRouteSegment(pathname);
  if (!routeSegment) return '';
  const segments = decodeURIComponent(routeSegment).split('-').filter(Boolean);
  for (let length = 1; length <= segments.length; length += 1) {
    const candidate = normalizePradaLocality(segments.slice(0, length).join(' ').replace(/_/g, ' '));
    if (candidate && isLocationExplicitlyForeign(candidate)) return candidate;
  }
  return '';
}

function normalizePradaLocality(value = '') {
  const normalized = normalizeSpace(String(value || '')
    .replace(/_/g, ' ')
    .replace(/\bSt\s+(?=\p{L})/iu, 'St. '));
  return /^[A-ZÀ-ÖØ-Þ\s.'-]+$/u.test(normalized) && normalized.length > 1
    ? normalized.charAt(0) + normalized.slice(1).toLowerCase()
    : normalized;
}

function normalizeSpace(value = '') {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function canonicalPradaCity(value = '', canton = '') {
  const candidate = normalizeSpace(value);
  if (!candidate || !canton || isCantonOnlyLabel(candidate)) return '';
  const canonical = isKnownSwissCity(candidate, canton)
    ? canonicalSwissCityName(candidate)
    : candidate;
  return normalizeSwissTargetLocationText(canonical);
}

export function stripHtml(html = '') {
  return decodeHTML(String(html || '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, ' '), { scope: 'strict' })
    .replaceAll('\u00a0', ' ')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function slugify(value = '') {
  return truncateSlugAtWordBoundary(String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-'), 180);
}

/**
 * Parse the Prada Group SuccessFactors search results page HTML.
 * Extracts job listings from <table class="searchResults"> with data-row entries.
 *
 * Real HTML structure:
 *   <tr class="data-row">
 *     <td class="jobTitle hidden-phone">
 *       <a/span class="jobTitle-link" href="/job/{path}/{jobId}/">Title</a/span>
 *     </td>
 *     <td class="colLocation hidden-phone">Location</td>
 *   </tr>
 *
 * SuccessFactors renders both desktop and mobile versions — deduplicate by jobId.
 *
 * @returns {Array<{id: string, title: string, url: string, location: string, canton: string, department: string, jobId: string}>}
 */
export function parsePradaListingHtml(html) {
  if (!html || typeof html !== 'string') return [];

  const jobs = [];
  const seen = new Set();

  // Pattern 1: SuccessFactors jobTitle-link with href — <a class="jobTitle-link" href="/job/.../{id}/">
  // Assert the class via a zero-width lookahead so `class`/`href` can appear in
  // either attribute order (an SF skin reorder must not zero-match → 0 jobs).
  const linkRe = /<(?:a|span)(?=[^>]*class="[^"]*jobTitle-link[^"]*")[^>]*href="([^"]*\/job\/([^"]*?)\/(\d+)\/?)"[^>]*>([\s\S]*?)<\/(?:a|span)>/gi;
  let match;
  while ((match = linkRe.exec(html)) !== null) {
    const relUrl = match[1];
    const jobId = match[3];
    const rawTitle = normalizeSpace(stripHtml(match[4]));
    if (!rawTitle || rawTitle.length < 3) continue;
    // Anchor text that IS the j2w page chrome (cookie-consent widget,
    // keyword-search box, job-alert box) is not a posting — discard the row
    // rather than clean it, which would leave an annuncio without a name.
    if (isSuccessFactorsWidgetText(rawTitle)) continue;
    const fullUrl = normalizePradaJobUrl(relUrl);
    if (!fullUrl || seen.has(jobId)) continue;
    seen.add(jobId);

    // Extract location from the next colLocation cell
    const afterMatch = html.slice(match.index, match.index + 1000);
    const locMatch = afterMatch.match(/class="[^"]*colLocation[^"]*"[^>]*>([\s\S]*?)<\/td>/i);
    // keep the visible office — see stripSuccessFactorsMoreLocations()
    const location = locMatch
      ? stripSuccessFactorsMoreLocations(normalizeSpace(stripHtml(locMatch[1])))
      : '';

    // Extract department from colDepartment cell if present
    const deptMatch = afterMatch.match(/class="[^"]*colDepartment[^"]*"[^>]*>([\s\S]*?)<\/td>/i);
    const department = deptMatch ? normalizeSpace(stripHtml(deptMatch[1])) : '';

    // Resolve location: prefer colLocation cell, fall back to URL city segment
    // URL patterns: /job/{City}-{Title}/{id}/ or /job/{City_With_Underscores}-{Title}/{id}/
    // e.g. /job/Paris-PRADA-STOCK-INTERN/123/ or /job/St_-Moritz-MIU-MIU.../456/
    let resolvedLocation = location;
    if (!resolvedLocation) {
      // Match city from URL, handling underscores (St_-Moritz → St. Moritz)
      const urlPath = decodeURIComponent(relUrl);
      const urlCityMatch = urlPath.match(/\/job\/(.+?)\/\d+\/?$/);
      if (urlCityMatch) {
        // The first segment before the title is the city. Prada URLs use
        // {City}-{TITLE-IN-CAPS} so split on the first uppercase word transition.
        const segments = urlCityMatch[1].split('-');
        const cityParts = [];
        for (const seg of segments) {
          // Stop when we hit an all-uppercase segment (start of title)
          if (seg === seg.toUpperCase() && seg.length > 1 && /[A-Z]/.test(seg)) break;
          cityParts.push(seg.replace(/_/g, ' ').trim());
        }
        resolvedLocation = cityParts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
        // Fix common patterns: "St " → "St."
        resolvedLocation = resolvedLocation.replace(/\bSt\s/g, 'St. ');
      }
    }

    jobs.push({
      id: `prada-${jobId}`,
      title: rawTitle,
      url: fullUrl,
      location: resolvedLocation,
      canton: inferAnyCanton(resolvedLocation),
      department,
      jobId,
    });
  }

  // Pattern 2: href="/job/.../{id}/" links without jobTitle-link class (fallback)
  if (jobs.length === 0) {
    const fallbackRe = /<a\s+[^>]*href="(\/job\/[^"]*?\/(\d{5,})\/?)"[^>]*>([\s\S]*?)<\/a>/gi;
    let fMatch;
    while ((fMatch = fallbackRe.exec(html)) !== null) {
      const relUrl = fMatch[1];
      const jobId = fMatch[2];
      const rawTitle = normalizeSpace(stripHtml(fMatch[3]));
      if (!rawTitle || rawTitle.length < 3) continue;
      // Same guard as pattern 1 above — this fallback anchor is even more
      // generic (any /job/.../{id}/ link), so it's just as exposed to
      // picking up widget chrome instead of a job tile.
      if (isSuccessFactorsWidgetText(rawTitle)) continue;
      const fullUrl = normalizePradaJobUrl(relUrl);
      if (!fullUrl || seen.has(jobId)) continue;
      seen.add(jobId);

      jobs.push({
        id: `prada-${jobId}`,
        title: rawTitle,
        url: fullUrl,
        // Do not invent a headquarters for a row whose source exposes no
        // location. The runner resolves a Swiss locality from the canonical
        // route when possible; every other unknown fails closed.
        location: '',
        canton: '',
        department: '',
        jobId,
      });
    }
  }

  return jobs;
}

/**
 * Parse a Prada Group SuccessFactors job detail page for description content.
 * SuccessFactors detail pages use class patterns like:
 *   - jobdetail-container, jobdetail-externalDescription
 *   - job-description, requisitionDescription
 *
 * Also extracts title and location if present in the detail HTML.
 */
export function parsePradaDetailHtml(html) {
  if (!html || typeof html !== 'string') return null;

  let rawHtml = '';

  // SuccessFactors-specific selectors (priority order)
  const selectors = [
    /<div[^>]*class="[^"]*jobdetail-externalDescription[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
    /<div[^>]*class="[^"]*jobdetail-container[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
    /<div[^>]*class="[^"]*requisitionDescription[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
    /<div[^>]*class="[^"]*job[-_]?description[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
    /<div[^>]*class="[^"]*job[-_]?detail[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
    /<div[^>]*class="[^"]*description[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
    /<article[^>]*>([\s\S]*?)<\/article>/i,
    /<section[^>]*class="[^"]*job[^"]*"[^>]*>([\s\S]*?)<\/section>/i,
  ];

  // Prada uses <span class="jobdescription"> with nested <span> tags inside.
  // Regex can't handle nesting, so extract with depth tracking first.
  const spanClassIdx = html.indexOf('class="jobdescription"');
  if (spanClassIdx > 0) {
    const tagStart = html.lastIndexOf('<', spanClassIdx);
    const tagMatch = html.slice(tagStart).match(/^<(span|div)[^>]*>/i);
    if (tagMatch) {
      const tag = tagMatch[1].toLowerCase();
      const contentStart = tagStart + tagMatch[0].length;
      let depth = 1, pos = contentStart;
      const openRe = new RegExp(`<${tag}[\\s>]`, 'gi');
      const closeRe = new RegExp(`</${tag}>`, 'gi');
      while (depth > 0 && pos < html.length) {
        openRe.lastIndex = pos;
        closeRe.lastIndex = pos;
        const nextOpen = openRe.exec(html);
        const nextClose = closeRe.exec(html);
        if (!nextClose) break;
        if (nextOpen && nextOpen.index < nextClose.index) {
          depth++;
          pos = nextOpen.index + nextOpen[0].length;
        } else {
          depth--;
          if (depth === 0) {
            rawHtml = html.slice(contentStart, nextClose.index);
            break;
          }
          pos = nextClose.index + nextClose[0].length;
        }
      }
    }
  }

  if (!rawHtml) {
    for (const re of selectors) {
      const m = html.match(re);
      if (m && m[1] && m[1].length > 50) {
        rawHtml = m[1];
        break;
      }
    }
  }

  if (!rawHtml) {
    const mainMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
    if (mainMatch) rawHtml = mainMatch[1];
  }

  let description = stripHtml(rawHtml);

  // SuccessFactors detail pages are often 100% JS-rendered.
  // Fallback to og:description or meta description which ARE server-rendered.
  if (!description || description.length < 30) {
    const ogDescription = readMetaContent(html, 'og:description');
    if (ogDescription) description = normalizeSpace(ogDescription);
  }
  if (!description || description.length < 30) {
    const metaRaw = extractMetaDescriptionRaw(html);
    if (metaRaw !== null) description = normalizeSpace(metaRaw);
  }

  // Extract title from the detail page. Sanitized against j2w widget chrome
  // (cookie-consent/keyword-search/job-alert headings): safe to blank out
  // here because the only consumer (scripts/update-prada-jobs.mjs) builds the
  // job title from the LISTING row's title, not from this detail title.
  const titleSource = stripScriptsAndStyles(html);
  const titleMatch = titleSource.match(/<h1[^>]*class="[^"]*jobTitle[^"]*"[^>]*>([\s\S]*?)<\/h1>/i)
    || titleSource.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = titleMatch ? sanitizeSuccessFactorsField(normalizeSpace(stripHtml(titleMatch[1]))) : '';

  // Extract location from the detail page
  const locMatch = html.match(/class="[^"]*jobdetail-location[^"]*"[^>]*>([\s\S]*?)<\/(?:span|div|td|p)>/i)
    || html.match(/class="[^"]*job-location[^"]*"[^>]*>([\s\S]*?)<\/(?:span|div|td|p)>/i);
  const location = locMatch ? normalizeSpace(stripHtml(locMatch[1])) : '';

  // Extract department
  const deptMatch = html.match(/class="[^"]*jobdetail-department[^"]*"[^>]*>([\s\S]*?)<\/(?:span|div|td|p)>/i)
    || html.match(/class="[^"]*job-department[^"]*"[^>]*>([\s\S]*?)<\/(?:span|div|td|p)>/i);
  const department = deptMatch ? normalizeSpace(stripHtml(deptMatch[1])) : '';

  return {
    // Sanitized last, after the og:description/meta fallbacks above, so a
    // widget-chrome match on any of those sources is caught too.
    description: sanitizeSuccessFactorsField(description || ''),
    rawHtml,
    title,
    location,
    department,
  };
}

/**
 * Fetch all job URLs from the Prada Group SuccessFactors search endpoint.
 * Searches the national route plus a secondary route to maximize coverage.
 */
export async function fetchPradaJobUrls(timeoutMs = 15000) {
  try {
    const allJobs = [];
    const seenIds = new Set();

    for (const searchUrl of [SEARCH_URL, SECONDARY_SEARCH_URL]) {
      const html = await fetchWithRetry(async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          // Manual redirect handling distinguishes a structural 3xx from a
          // transient network TypeError. Redirects are never followed or
          // retried: the two authoritative search routes are fixed.
          const res = await fetch(searchUrl, {
            signal: controller.signal,
            headers: { Accept: 'text/html', 'User-Agent': UA },
            redirect: 'manual',
          });
          if (res.status >= 300 && res.status < 400) {
            throw new Error(`Prada search returned structural redirect HTTP ${res.status}`);
          }
          if (!res.ok) {
            const err = new Error(`Prada search returned HTTP ${res.status}`);
            err.status = res.status;
            err.retryable = RETRYABLE_STATUS.has(res.status);
            throw err;
          }

          const expectedUrl = new URL(searchUrl);
          const effectiveUrl = new URL(res.url || searchUrl);
          if (
            effectiveUrl.protocol !== 'https:'
            || effectiveUrl.origin !== CAREERS_BASE
            || effectiveUrl.pathname !== expectedUrl.pathname
          ) {
            throw new Error('Prada search resolved to an untrusted origin or path');
          }

          const body = await res.text();
          if (!/class=["'][^"']*searchResults\b/i.test(body)) {
            throw new Error('Prada search response did not contain the authoritative results table');
          }
          return body;
        } finally {
          clearTimeout(timer);
        }
      }, {
        retries: 2,
        label: `Prada search ${new URL(searchUrl).searchParams.get('locationsearch')}`,
      });

      const jobs = parsePradaListingHtml(html);
      for (const job of jobs) {
        if (!seenIds.has(job.jobId)) {
          seenIds.add(job.jobId);
          allJobs.push(job);
        }
      }
    }

    return allJobs;
  } catch (err) {
    console.warn(`\u26a0\ufe0f Failed to fetch Prada Group careers page: ${err.message}`);
    // A fetch failure is not an empty listing: let the crawler pipeline
    // classify it (connection-level soft exit or HTTP error) instead of
    // publishing a cause-less no-jobs-parsed abort.
    throw err;
  }
}

/**
 * Fetch and parse a single Prada Group detail page.
 */
export async function fetchPradaDetailPage(url, timeoutMs = 15000) {
  const safeUrl = normalizePradaJobUrl(url);
  if (!safeUrl) throw new Error(`[prada-detail-fetch] non-canonical detail URL: ${String(url || '')}`);
  const detailPath = new URL(safeUrl).pathname;
  try {
    const html = await fetchWithRetry(async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(safeUrl, {
          signal: controller.signal,
          headers: { Accept: 'text/html', 'User-Agent': UA },
          redirect: 'follow',
        });
        if (!res.ok) {
          const error = new Error(`[prada-detail-fetch] HTTP ${res.status} for ${detailPath}`);
          error.status = res.status;
          error.retryable = RETRYABLE_STATUS.has(res.status);
          throw error;
        }
        // Keep body consumption inside the retry attempt: a stream reset after
        // headers is still a failed source read, not a publishable empty detail.
        return await res.text();
      } finally {
        clearTimeout(timer);
      }
    }, { retries: 2, label: `Prada detail ${detailPath}` });
    if (!html.trim()) {
      throw new Error(`[prada-detail-fetch] empty response for ${detailPath}`);
    }
    const detail = parsePradaDetailHtml(html);
    if (!detail) throw new Error(`[prada-detail-fetch] no recognized detail content for ${detailPath}`);
    return detail;
  } catch (error) {
    const wrapped = new Error(
      `[prada-detail-fetch] ${error?.message || error} for ${detailPath}`,
      { cause: error },
    );
    for (const marker of [
      'status',
      'retryable',
      'retryBudgetExhausted',
      'retryExhausted',
      'feedEndpointUnavailable',
      'antiBotExhausted',
      'code',
    ]) {
      if (error?.[marker] !== undefined) wrapped[marker] = error[marker];
    }
    const seen = new Set();
    for (let cause = error; cause && typeof cause === 'object' && !seen.has(cause); cause = cause.cause) {
      seen.add(cause);
      if (wrapped.code === undefined && cause.code !== undefined) wrapped.code = cause.code;
      if (wrapped.status === undefined && Number.isFinite(cause.status)) wrapped.status = cause.status;
    }
    if (error?.name) wrapped.name = error.name;
    throw wrapped;
  }
}

/**
 * Infer employment type from title, description and optional percentage field.
 * Swiss job postings commonly include percentage (e.g. "80-100%").
 * @param {string} title
 * @param {string} description
 * @param {string} percentage
 * @returns {string} FULL_TIME or PART_TIME
 */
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
