import { decode as decodeHTML } from 'html-entities';
import { truncateSlugAtWordBoundary } from './slug-truncate.mjs';
/**
 * Davos Klosters Bergbahnen AG job parser — tourism/mountain railways.
 * Source: https://www.davosklostersmountains.ch/de/mountains/stellenangebote/jobs-berge
 *
 * The listing page uses rexx-systems: older pages rendered job cards as
 * <div class="job-item"> with <h3 class="job-item__title"> and metadata
 * divs. The current page renders <li class="job-list-item"> cards with a
 * plain <h3> and pipe-delimited metadata in a <p>. Both shapes are accepted
 * because the source has changed markup without changing its job URLs.
 */

import { getCompanyDefaults } from './crawler-location-config.mjs';
import { readAttr } from './html-attr.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { fetchWithRetry, RETRYABLE_STATUS } from './transient-fetch.mjs';

const HQ = getCompanyDefaults('davos-klosters-bergbahnen');

const CAREERS_URL = 'https://www.davosklostersmountains.ch/de/mountains/stellenangebote/jobs-berge';
const CAREERS_BASE = 'https://www.davosklostersmountains.ch';
const UA = 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';
const MAX_LISTING_PAGES = 20;

export function normalizeDavosKlostersBergbahnenJobUrl(rawUrl = '') {
  try {
    const url = new URL(String(rawUrl || '').trim(), CAREERS_BASE);
    // Anchored on `_j_<id>` but tolerates one extra path segment after it
    // (e.g. a descriptive slug rexx-systems could append) instead of
    // rejecting the whole URL outright — mirrors the listing-side match at
    // line ~134, which already accepts `_j_\d+` without anchoring the end.
    // Live-verified 2026-09-01: the 9 jobs currently on the site carry no
    // such suffix, but origin/base-path stay exact-matched either way.
    const isJobPath = /^\/de\/mountains\/stellenangebote\/[^/]+_j_\d+(?:\/[^/]+)?\/?$/i.test(url.pathname);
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
  return decodeHTML(String(html || '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<[^>]+>/g, ' '), { scope: 'strict' })
    .replaceAll('\u00a0', ' ')
    .replace(/\s+/g, ' ').trim();
}

/**
 * Convert a job-body HTML fragment to plain text while PRESERVING list/line
 * structure. `stripHtml` above deliberately flattens everything onto one line
 * (correct for titles/metadata), but a description needs its bullet points to
 * survive as line-start `• ` markers: downstream structure detection (the
 * parser-quality audit's hasStructuredContent, JobPosting rendering) only
 * recognises lists when the bullets sit at the start of a line, not inline
 * inside a collapsed paragraph. Kept separate from stripHtml so the flattening
 * behaviour other callers rely on is unchanged.
 */
export function richTextToLines(html = '') {
  return decodeHTML(String(html || '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/(?:li|p|h[1-6]|div|ul|ol|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' '), { scope: 'strict' })
    .replaceAll('\u00a0', ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .split('\n').map((l) => l.trim()).filter(Boolean).join('\n')
    .trim();
}

/**
 * Drop the CMS template's untouched placeholder pairs from a rich-text body.
 *
 * An ad whose editor never filled the template renders every section as its
 * heading followed by `Text <heading>` (`Einleitung` / `Text Einleitung`,
 * `Wir bieten` / `Text wir bieten`, measured on `_j_3940215`, 2026-09-29; the
 * ABACUS portal behind the apply button carries the same `Text Einleitung`).
 * Publishing those 157 characters shipped a vacancy whose whole body is
 * template filler. Each heading/`Text <heading>` pair is removed; real prose
 * that merely starts with the word "Text" survives because it does not repeat
 * the heading above it.
 */
export function stripTemplatePlaceholders(text = '') {
  const fold = (value) => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const placeholder = /^text\s+(.+)$/i.exec(line.trim());
    if (placeholder && out.length && fold(out[out.length - 1]) === fold(placeholder[1])) {
      out.pop();
      continue;
    }
    out.push(line);
  }
  return out.join('\n').trim();
}

export function slugify(value = '') {
  return truncateSlugAtWordBoundary(String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-'), 180);
}

export function inferEmploymentType(title = '', description = '', percentage = '') {
  const combined = `${title} ${percentage} ${description}`;
  if (/part[- ]?time|teilzeit|tempo parziale|temps partiel/i.test(combined)) return 'PART_TIME';
  if (/saison|saisonnier|stagionale|seasonal/i.test(combined)) return 'TEMPORARY';
  const pctMatch = combined.match(/(\d{2,3})\s*[-–]\s*(\d{2,3})\s*%/) || combined.match(/(\d{2,3})\s*%/);
  if (pctMatch) {
    const maxPct = pctMatch[2] ? parseInt(pctMatch[2]) : parseInt(pctMatch[1]);
    if (maxPct < 80) return 'PART_TIME';
  }
  return 'FULL_TIME';
}

export function isDavosKlostersBergbahnenSourceBodyPublishable(text = '') {
  return meetsSourceBodyFloor(text);
}

// ── listing parsing ───────────────────────────────────────────────────

/**
 * Parse job listings from Davos Klosters Bergbahnen HTML.
 *
 * Real HTML structure:
 * <div class="job-item clickable js-go-to-link">
 *   <h3 class="... job-item__title">Title</h3>
 *   <div class="row ...">
 *     <div class="col-md-10 ...">
 *       <div class="col-md ...">Period</div>
 *       <div class="col-md ...">Percentage</div>
 *       <div class="col-md ...">Department</div>
 *     </div>
 *     <div class="col-md-2 ...">
 *       <a href="/de/mountains/stellenangebote/Slug_j_ID">Details</a>
 *     </div>
 *   </div>
 * </div>
 */
export function parseDavosKlostersBergbahnenListingHtml(html) {
  if (!html || typeof html !== 'string') return [];
  const seen = new Set();
  const jobs = [];

  // Split on either the legacy div cards or the current li cards. Do not
  // match `job-list-item` as a legacy `job-item`: the two source shapes have
  // different title/metadata markup and need separate extraction paths.
  const blocks = html.split(/(?=<(?:div|li)\b[^>]*class="[^"]*\b(?:job-item|job-list-item)\b[^"]*")/i);

  for (const block of blocks) {
    const isLegacyCard = /<div\b[^>]*class="[^"]*\bjob-item\b[^"]*"/i.test(block);
    const isCurrentCard = /<li\b[^>]*class="[^"]*\bjob-list-item\b[^"]*"/i.test(block);
    if (!isLegacyCard && !isCurrentCard) continue;

    // Both source shapes put the card title in the first h3. The legacy
    // class-specific selector was too strict for the current markup, whose
    // h3 has only presentational classes (e.g. `h5 mb-0`).
    const titleMatch = block.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i);
    if (!titleMatch) continue;
    const title = stripHtml(titleMatch[1]).trim();
    if (!title || title.length < 3) continue;

    // Extract detail link: <a href="/de/mountains/stellenangebote/Slug_j_ID">
    const rawUrl = [...block.matchAll(/<a\b[^>]*>/gi)]
      .map((match) => readAttr(match[0], 'href'))
      .find((href) => /stellenangebote\/.*_j_\d+/i.test(href))
      ?.trim();
    if (!rawUrl) continue;
    const url = normalizeDavosKlostersBergbahnenJobUrl(rawUrl);
    if (!url) continue;
    if (seen.has(url)) continue;
    seen.add(url);

    // Extract job ID from the URL pattern: _j_ID
    const idMatch = rawUrl.match(/_j_(\d+)/);
    const jobId = idMatch ? idMatch[1] : '';

    let period = '';
    let percentage = '';
    let department = '';
    if (isCurrentCard) {
      // Current rexx markup puts the three values in one description line:
      // `period | percentage | department`. Keep the split bounded to the
      // card so unrelated page text cannot become job metadata.
      const metadataMatch = block.match(/<p\b[^>]*class="[^"]*\bdescription\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
      const metadata = metadataMatch ? stripHtml(metadataMatch[1]).trim() : '';
      const values = metadata.split(/\s*\|\s*/).map(value => value.trim()).filter(Boolean);
      [period, percentage, department] = values;
    } else {
      // Legacy markup uses one div per value (period, percentage,
      // department).
      const metaDivs = block.match(/<div[^>]*class="col-md vertical-gutter__item"[^>]*>([\s\S]*?)<\/div>/gi) || [];
      const metaValues = metaDivs.map(d => stripHtml(d).trim()).filter(Boolean);
      [period, percentage, department] = metaValues;
    }

    jobs.push({
      id: slugify(title),
      jobId,
      title,
      url,
      location: 'Davos',
      canton: HQ.canton,
      department,
      percentage,
      period,
    });
  }

  return jobs;
}

function parseDavosKlostersListingEvidence(html) {
  const source = String(html || '');
  const countMatches = [...source.matchAll(/\b(\d+)\s*(?:jobs?|job\(s\))(?=$|[^\p{L}\p{N}_])/giu)]
    .map((match) => Number(match[1]));
  if (countMatches.length === 0 || countMatches.some((count) => count !== countMatches[0])) {
    throw new Error('Davos Klosters listing has no consistent source job count');
  }

  const base = new URL(CAREERS_URL);
  const pageNumbers = new Set([1]);
  for (const anchor of source.match(/<a\b[^>]*>/gi) || []) {
    const href = readAttr(anchor, 'href');
    if (!href) continue;
    let url;
    try {
      url = new URL(href, base);
    } catch {
      continue;
    }
    if (url.origin !== CAREERS_BASE || url.pathname !== base.pathname) continue;
    const rawPage = url.searchParams.get('page');
    if (rawPage === null) continue;
    if (!/^\d+$/.test(rawPage)) throw new Error('Davos Klosters listing has an invalid page link');
    const page = Number(rawPage);
    if (!Number.isSafeInteger(page) || page < 1 || page > MAX_LISTING_PAGES) {
      throw new Error('Davos Klosters listing exceeds the supported pagination bound');
    }
    pageNumbers.add(page);
  }

  return { expectedCount: countMatches[0], pageNumbers };
}

// ── detail parsing ────────────────────────────────────────────────────

/**
 * Parse a Davos Klosters Bergbahnen detail page.
 *
 * Structure:
 * - <h1> containing <span class="text-primary">Title</span>
 * - <div class="h3"> with department
 * - <div class="meta-list"> with period and percentage
 * - <div class="wysiwyg"> with full description HTML
 */
export function parseDavosKlostersBergbahnenDetailHtml(html) {
  if (!html || typeof html !== 'string') return null;

  const result = {};

  // Extract title from the <h1> that OWNS a <span class="text-primary"> —
  // scanned <h1>-by-<h1> (never one unbounded match spanning multiple <h1>
  // tags) so a decorative/hidden <h1> elsewhere on the page (e.g. a
  // visually-hidden logo heading in the header) can't be mistaken for the
  // job title's own <h1> merely because some later span.text-primary follows
  // it in the document (#4205 follow-up).
  let titleMatch = null;
  let h1Idx = -1;
  for (const h1 of html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)) {
    const spanMatch = h1[1].match(/<span[^>]*class="[^"]*text-primary[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    if (spanMatch) {
      titleMatch = spanMatch;
      h1Idx = h1.index;
      break;
    }
  }
  if (titleMatch) result.title = stripHtml(titleMatch[1]).trim();

  // Bound description/metadata extraction to the per-job content subtree.
  //
  // #3836 (chrome-scraping): the live detail page renders a SITE-WIDE
  // operational alert banner (e.g. "Aufgrund von tech. Arbeiten an der
  // Pendelbahn … wird die 2. Sektion des Jakobshorns … geschlossen") inside its
  // OWN `.wysiwyg` block ABOVE the main job content. An unscoped "first
  // `.wysiwyg` on the page" match latched onto that banner, so all 9 davos jobs
  // carried the identical 171-char notice instead of their own body. The job
  // title `<h1>` always sits BELOW the banner, so anchor extraction there — only
  // the per-job region is searched, and the shared banner (plus header/nav
  // above it) is excluded. Falls back to the first <h1> on the page only when
  // no title-owning <h1> was found above.
  if (h1Idx < 0) h1Idx = html.search(/<h1[\s>]/i);
  const bodyScope = h1Idx >= 0 ? html.slice(h1Idx) : html;

  // Extract department from the <div class="h3 ..."> closest to (immediately
  // preceding) the job title <h1> — take the LAST match before h1Idx rather
  // than the first in the whole document, so a stray class="h3" element
  // inside the page-level banner/header (which sits earlier in the DOM) can't
  // leak into the department field (#4205 follow-up).
  const preTitleHtml = h1Idx >= 0 ? html.slice(0, h1Idx) : html;
  const deptMatches = [...preTitleHtml.matchAll(/<div[^>]*class="h3[^"]*"[^>]*>([\s\S]*?)<\/div>/gi)];
  const deptMatch = deptMatches.length ? deptMatches[deptMatches.length - 1] : null;
  if (deptMatch) result.department = stripHtml(deptMatch[1]).trim();

  // Extract metadata from meta-list items (within the per-job scope)
  const metaListMatch = bodyScope.match(/<div[^>]*class="meta-list"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/i);
  if (metaListMatch) {
    const items = metaListMatch[1].match(/<div[^>]*class="meta-list__item"[^>]*>([\s\S]*?)<\/div>/gi) || [];
    const metaValues = items.map(d => stripHtml(d).trim()).filter(v => v && !v.includes('download'));
    if (metaValues.length >= 1) result.period = metaValues[0];
    if (metaValues.length >= 2) result.percentage = metaValues[1];
  }

  // Extract description from the FIRST wysiwyg block WITHIN the per-job scope —
  // i.e. the job body immediately following the title/meta-list, never the
  // page-level alert banner above the title.
  let description = '';
  let placeholderOnly = false;
  const wysiwygMatch = bodyScope.match(/<div[^>]*class="[^"]*\bwysiwyg\b[^"]*"[^>]*>([\s\S]*?)<\/div>\s*(?:<\/div>|$)/i);
  if (wysiwygMatch) {
    const raw = richTextToLines(wysiwygMatch[1]);
    description = stripTemplatePlaceholders(raw);
    placeholderOnly = Boolean(raw) && !description;
  }

  // Fallback: still bounded to the per-job scope — take the text after the
  // title but cut off at the first footer / nav / notification boundary so we
  // never re-absorb the shared page chrome the wysiwyg scoping just excluded.
  // Not for a body that was ALL template placeholders: the region after the
  // title is then only the contact teaser and the "Ähnliche Jobs" list, i.e.
  // chrome, and an empty description is the truthful reading.
  if (!placeholderOnly && (!description || description.length < 30)) {
    const cut = bodyScope.search(/<footer[\s>]|<nav[\s>]|class="[^"]*(?:footer|site-alert|notification|megamenu)/i);
    const region = cut >= 0 ? bodyScope.slice(0, cut) : bodyScope;
    const text = richTextToLines(region);
    if (text.length >= 30) description = text;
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

export async function fetchDavosKlostersBergbahnenJobUrls(timeoutMs = 15_000) {
  const fetchPage = async (page) => {
    const pageUrl = new URL(CAREERS_URL);
    if (page > 1) pageUrl.searchParams.set('page', String(page));
    return fetchWithRetry(async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(pageUrl, {
          headers: { 'User-Agent': UA },
          signal: controller.signal,
        });
        if (!res.ok) {
          const error = new Error(`HTTP ${res.status} for ${pageUrl}`);
          error.status = res.status;
          error.retryable = RETRYABLE_STATUS.has(res.status);
          error.response = res;
          throw error;
        }
        const html = await res.text();
        return { res, html };
      } finally {
        clearTimeout(timeout);
      }
    }, { retries: 2, label: `Davos Klosters listing page ${page}` });
  };

  const first = await fetchPage(1);
  const firstEvidence = parseDavosKlostersListingEvidence(first.html);
  const lastPage = Math.max(...firstEvidence.pageNumbers);
  if (lastPage > MAX_LISTING_PAGES) throw new Error('Davos Klosters listing exceeds the supported pagination bound');

  const allJobs = [];
  for (let page = 1; page <= lastPage; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const response = page === 1 ? first : await fetchPage(page);
    const evidence = page === 1 ? firstEvidence : parseDavosKlostersListingEvidence(response.html);
    if (evidence.expectedCount !== firstEvidence.expectedCount) {
      throw new Error(`Davos Klosters listing count changed while paging (${firstEvidence.expectedCount} -> ${evidence.expectedCount})`);
    }
    if (page > 1) {
      const finalUrl = new URL(response.res.url);
      if (finalUrl.origin !== CAREERS_BASE
          || finalUrl.pathname !== new URL(CAREERS_URL).pathname
          || Number(finalUrl.searchParams.get('page')) !== page) {
        throw new Error(`Davos Klosters listing page ${page} resolved to an unexpected URL`);
      }
    }
    allJobs.push(...parseDavosKlostersBergbahnenListingHtml(response.html));
  }

  const byUrl = new Map(allJobs.map((job) => [job.url, job]));
  if (byUrl.size !== firstEvidence.expectedCount) {
    throw new Error(`Davos Klosters listing coverage mismatch: source=${firstEvidence.expectedCount}, parsed=${byUrl.size}`);
  }
  return [...byUrl.values()];
}

export async function fetchDavosKlostersBergbahnenDetailPage(url, timeoutMs = 15_000) {
  const safeUrl = normalizeDavosKlostersBergbahnenJobUrl(url);
  if (!safeUrl) throw new Error(`Davos Klosters detail URL is not canonical: ${String(url || '')}`);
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
        const detail = parseDavosKlostersBergbahnenDetailHtml(html);
        if (!detail) throw new Error(`Davos Klosters detail page had no recognized content: ${safeUrl}`);
        return detail;
      } finally {
        clearTimeout(timeout);
      }
    }, { label: `Davos Klosters detail ${safeUrl}` });
  } catch (error) {
    throw terminalHttpError(error);
  }
}
