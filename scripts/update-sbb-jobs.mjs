#!/usr/bin/env node
import { HOSPITALITY_CHEF_TITLE } from './lib/culinary-role.mjs';
import { readJsonFile } from './lib/read-large-json.mjs';
import { XMLValidator } from 'fast-xml-parser';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * Dedicated SBB (FFS – Ferrovie Federali Svizzere) crawler runner.
 *
 * SBB's careers portal at company.sbb.ch uses a custom AEM-based JSON API
 * backed by SAP SuccessFactors. The listing page is a JavaScript SPA that
 * cannot be crawled directly. Instead, this script:
 *
 *   1. Fetches the company.sbb.ch JSON API (PRIMARY source) to discover SBB/FFS
 *      roles across Switzerland.
 *   2. Fetches login.org apprenticeship pages (SECONDARY/optional source,
 *      partner=SBB CFF FFS) to include apprenticeship positions
 *      not exposed by the company.sbb.ch API. login.org has been observed
 *      returning HTTP 451 persistently from CI runners (#6961) — that outage
 *      degrades this step (zero new seeds, existing apprenticeship jobs kept
 *      via merge grace period) instead of failing the whole crawl.
 *   3. Merges and de-duplicates detail URLs from both sources as adapter seeds.
 *   4. Runs the base crawler which fetches each detail page and parses content.
 *
 * API endpoint:
 *   https://company.sbb.ch/content/internet/corporate/it/jobs-karriere/jobs/
 *     job-suche/jcr:content/parmain/jobfilter.results.json
 *
 * Official careers sitemap fallback:
 *   https://careers.sbb.ch/sitemap.xml
 *
 * Apprenticeship listing endpoint:
 *   https://www.login.org/it/panoramica-dei-posti-di-tirocinio-disponibili-nel
 *     ?f[0]=canton:296&f[1]=facet_apprentice_partner:SBB CFF FFS
 *
 * Detail page URL patterns:
 *   legacy:  https://jobs.sbb.ch/v2/offene-stellen/{slug}/{viewkey-uuid}
 *   current: https://careers.sbb.ch/job/{title-and-location}/{job-id}/
 *
 * The detail pages are fully SSR with schema.org/JobPosting JSON-LD,
 * so the base crawler's extractJsonLdBlocks() parses them correctly.
 *
 * Job attribute codes in the API:
 *   110 = regions (e.g. "Zurigo (ZH/AG/SH/ZG)", "Berna Mittelland (BE/SO/AG)")
 *   100 = city (e.g. "Bellinzona", "Biasca")
 *    50 = employment type ("Tempo pieno", "Tempo parziale")
 *   160 = work percentage ("60-100%", "80-100%")
 *    20 = profession category
 *    60 = experience level ("Professionisti", "Studenti", "Apprendisti")
 *   130 = homeoffice ("true"/"false")
 *    65 = country ("Schweiz")
 */
import { sourcePostingDateFields } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { exitCrawlerOnError, stripScriptsAndStyles } from './lib/crawler-template.mjs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { safeLocationToken } from './lib/safe-location-token.mjs';
import { printPublishedJobUrls, writeJobsSummary, snapshotJobSlugs, computeCrawlDiff, printCrawlChangeSummary, writeCrawlChangeSummaryToGH, setCrawlerStartTime, getCrawlerElapsedMs } from './jobs-url-helper.mjs';
import {
  writeJobsCrawlerSlice,
  writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard,
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import { translateMissingJobLocales, validateDedicatedLocaleCoverage, mergePreserveLocaleData, mergeLocaleTextMap } from './lib/dedicated-crawler-common.mjs';
import { freeTranslateWithRetry } from './lib/free-translate.mjs';
import { hasUsableTitle, isAcceptableTranslation } from './lib/translation-quality.mjs';
import { inferAnyCanton, isTargetSwissLocation } from './lib/target-swiss-locations.mjs';
import { parseSbbDetailPage, extractSbbBodyLocation, extractSbbJsonLd, MIN_SBB_DESC_LENGTH } from './lib/sbb-job-parser.mjs';
import { getCantonDisplayName, isTargetCanton } from './lib/crawler-location-config.mjs';
import { detectLanguage } from './lib/detect-language.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { truncateSlugAtWordBoundary } from './lib/slug-truncate.mjs';
import { intFromEnv } from './lib/int-from-env.mjs';
import { detectJinaErrorBody, fetchViaJinaWithRetry } from './lib/jina-proxy.mjs';
import { getResidentialStoreGate, withResidentialStore } from './lib/residential-store-gate.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ADAPTERS_DIR = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters');
const SBB_KEY = 'ffs-officine-ferrovie-federali';
// This script never calls runDedicatedBaseCrawler (it owns its own
// fetch+merge cycle end-to-end across two sources), but it still runs as
// one of ~25 sibling background:true steps in the same CI job, all racing
// to read-merge-write the same shared, gitignored, CI-absent
// data/jobs.json — the same clobber bug class confirmed by #3769/#3770.
// Scope this script's own read/write target to a private per-company
// scratch path so it can no longer race with siblings.
const DATA_JOBS = crawlerScratchPathFor(SBB_KEY);
const PUBLIC_DATA_JOBS = `${DATA_JOBS}.public.json`;
/**
 * SBB AEM JSON API endpoint.
 * Returns a flat JSON array of ALL open positions across Switzerland.
 * The region filter parameter is cosmetic (client-side only) — the API
 * always returns all jobs.
 */
const SBB_API_URL =
  'https://company.sbb.ch/content/internet/corporate/it/jobs-karriere/jobs/job-suche/jcr:content/parmain/jobfilter.results.json';
const SBB_LISTING_URL = 'https://company.sbb.ch/it/impieghi-carriera/jobs/posti-liberi.html';
const SBB_LISTING_START_URL = `${SBB_LISTING_URL}?startItem=1`;
const SBB_LISTING_MAX_PAGES = 40;
const SBB_CAREERS_SITEMAP_URL = 'https://careers.sbb.ch/sitemap.xml';
const SBB_AEM_BROWSER_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * We use the API region and city attributes together to keep jobs assigned to
 * any Swiss canton.
 */
const LOGIN_SBB_LISTING_URL =
  'https://www.login.org/it/panoramica-dei-posti-di-tirocinio-disponibili-nel?f%5B0%5D=canton%3A296&f%5B1%5D=facet_apprentice_partner%3ASBB%20CFF%20FFS';
const LOGIN_MAX_PAGES = 8;

// ──────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeKey(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Return the stable identity for a canonical SBB vacancy URL.
 *
 * SBB migrated the public postings from the legacy Prospective host to the
 * SAP SuccessFactors careers host. Keep both URL contracts explicit: accepting
 * any SBB URL would let navigation, search, or company pages become job seeds.
 */
export function getSbbDetailIdentity(rawUrl = '') {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' || parsed.search || parsed.hash) return '';

    const pathname = parsed.pathname.replace(/\/+$/, '');
    if (parsed.hostname === 'jobs.sbb.ch') {
      const legacy = pathname.match(/^\/v2\/offene-stellen\/[^/]+\/([0-9a-f-]{20,})$/i);
      return legacy ? `jobs:${legacy[1].toLowerCase()}` : '';
    }

    if (parsed.hostname === 'careers.sbb.ch') {
      const current = pathname.match(/^\/job\/[^/]+\/(\d+)$/i);
      return current ? `careers:${current[1]}` : '';
    }
  } catch {
    return '';
  }
  return '';
}

function detectLang(text = '') {
  return detectLanguage(text, 'it');
}

/**
 * Match a job object as belonging to the SBB/FFS crawl.
 */
function isSbbJob(job) {
  const key = normalizeKey(job?.companyKey || job?.company || '');
  const company = normalize(job?.company || '');
  const url = String(job?.url || '').toLowerCase();
  const host = (() => {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch {
      return '';
    }
  })();
  return (
    key === SBB_KEY ||
    key.includes('ffs-officine') ||
    key.includes('ferrovie-federali') ||
    host.includes('jobs.sbb.ch') ||
    host === 'careers.sbb.ch' ||
    host.includes('company.sbb.ch') ||
    host.includes('login.org') ||
    (company.includes('sbb') && !company.includes('subsidiary')) ||
    company.includes('ffs') ||
    company.includes('ferrovie federali')
  );
}

function isLoginSbbJob(job) {
  try {
    const host = new URL(String(job?.url || '')).hostname.toLowerCase();
    return host === 'login.org' || host === 'www.login.org';
  } catch {
    return false;
  }
}

export function buildSbbSourceHealth(apiSeed = {}, loginDiscovery = {}) {
  const aemFallbackSource = ['sbb-vacancies-listing', 'sbb-careers-sitemap'].includes(apiSeed?.source)
    ? apiSeed.source
    : '';
  const aemDegraded = Boolean(aemFallbackSource);
  const loginDegraded = loginDiscovery?.degraded === true;
  return {
    status: aemDegraded || loginDegraded ? 'degraded' : 'healthy',
    degradedSources: [
      ...(aemDegraded ? ['sbb-aem-json'] : []),
      ...(loginDegraded ? ['login.org-apprenticeships'] : []),
    ],
    sources: {
      aem: {
        id: 'sbb-aem',
        role: 'primary',
        status: aemDegraded ? 'degraded' : 'healthy',
        sourceZero: apiSeed?.sourceZero === true,
        aemUrlCount: Array.isArray(apiSeed?.urls) ? apiSeed.urls.length : 0,
        ...(aemDegraded
          ? {
              fallbackSource: aemFallbackSource,
              failureReason: 'aem-api-unavailable',
            }
          : {}),
      },
      loginOrg: {
        id: 'login.org-apprenticeships',
        role: 'secondary',
        status: loginDegraded ? 'degraded' : 'healthy',
        sourceZero: loginDiscovery?.sourceZero === true,
        apprenticeshipUrlCount: Array.isArray(loginDiscovery?.urls) ? loginDiscovery.urls.length : 0,
        pagesAttempted: Number(loginDiscovery?.pagesAttempted) || 0,
        pagesFetched: Number(loginDiscovery?.pagesFetched) || 0,
        failureReason: loginDegraded
          ? String(loginDiscovery?.failureReason || 'listing-fetch-unavailable')
          : null,
        failedPageUrl: loginDegraded ? String(loginDiscovery?.failedPageUrl || '') : null,
      },
    },
  };
}

/**
 * Check whether a URL belongs to one of SBB's trusted domains.
 */
function isTrustedSbbDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host.endsWith('sbb.ch') ||
      host.endsWith('ffs.ch') ||
      host.endsWith('login.org') ||
      host.includes('successfactors.eu')
    );
  } catch {
    return false;
  }
}

function deriveLocalizedSlug(job, locale) {
  const explicit = String(job?.slugByLocale?.[locale] || '').trim();
  if (explicit) return explicit;
  return String(job?.slug || '').trim();
}

// ──────────────────────────────────────────────────────────────
// SBB JSON API fetching
// ──────────────────────────────────────────────────────────────

/**
 * Fetch a URL with timeout and User-Agent header.
 * Returns the response body as text, or null on failure.
 */
async function fetchPage(url, timeoutMs = 15000, accept = 'application/json') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = {
      Accept: accept,
      'User-Agent': process.env.JOBS_CRAWLER_USER_AGENT ||
        'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)',
    };
    if (url === SBB_API_URL) {
      // The AEM component is called by the public listing page as a same-origin
      // browser XHR. GitHub Actions' bot-shaped request is rejected with HTTP
      // 403 even though the page and API are public.
      headers.Accept = 'application/json, text/javascript, */*; q=0.01';
      headers['Accept-Language'] = 'it-CH,it;q=0.9,en;q=0.8';
      headers.Referer = SBB_LISTING_URL;
      headers['X-Requested-With'] = 'XMLHttpRequest';
      headers['User-Agent'] = SBB_AEM_BROWSER_USER_AGENT;
    } else if (isSbbListingUrl(url)) {
      // Use a browser-shaped document request for the official HTML fallback,
      // but keep its HTML Accept value and do not mark it as an XHR.
      headers['Accept-Language'] = 'it-CH,it;q=0.9,en;q=0.8';
      headers.Referer = SBB_LISTING_URL;
      headers['User-Agent'] = SBB_AEM_BROWSER_USER_AGENT;
    }
    // Residential page-store in front of the network (family "http" in scripts/residential/members.json): a
    // request the Mac already made is answered from the store; an absent one is this same fetch, as before.
    const res = await withResidentialStore(globalThis.fetch)(url, {
      signal: controller.signal,
      headers,
    });
    if (!res.ok) {
      console.warn(`⚠️ HTTP ${res.status} for ${url}`);
      return null;
    }
    return await res.text();
  } catch (err) {
    console.warn(`⚠️ Fetch failed for ${url}: ${err.message}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function extractSbbAemJsonBody(body = '') {
  const text = String(body || '').trim();
  if (!text) return null;

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }

  if (Array.isArray(parsed)) return text;

  // Jina's JSON response is an envelope; only unwrap the known data.content
  // field and verify that it identifies this SBB AEM URL.
  // Do not reinterpret arbitrary objects or prose as a job feed.
  const data = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed.data
    : null;
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.content !== 'string') {
    return null;
  }
  if (typeof data.url !== 'string' || !data.url.trim()) return null;
  try {
    const sourceUrl = new URL(data.url);
    const expectedUrl = new URL(SBB_API_URL);
    if (sourceUrl.href !== expectedUrl.href) return null;
  } catch {
    return null;
  }

  const content = data.content.trim();
  try {
    const contentJson = JSON.parse(content);
    return Array.isArray(contentJson) ? JSON.stringify(contentJson) : null;
  } catch {
    return null;
  }
}

function validateSbbAemJinaBody(body = '') {
  if (extractSbbAemJsonBody(body)) return null;
  const reason = detectJinaErrorBody(body);
  return reason || 'body was not a JSON array or a recognized Jina SBB AEM envelope';
}

/**
 * Rescue the public AEM JSON feed when the CI egress IP is rejected.
 *
 * `fetchPage()` deliberately keeps the normal direct request cheap. A 403 on
 * this public source is an egress/WAF failure, not an authoritative empty
 * snapshot, so retry the same endpoint from Jina's clean-IP pool. Jina's
 * `Accept: application/json` response is an envelope whose `data.content`
 * contains the source body; unwrap only that known SBB AEM contract.
 */
async function fetchSbbAemBody({ fetchPageImpl, fetchJinaImpl, timeoutMs }) {
  const directBody = await fetchPageImpl(SBB_API_URL, timeoutMs);
  const directSourceBody = extractSbbAemJsonBody(directBody);
  if (directSourceBody) return directSourceBody;
  if (directBody) {
    console.warn('⚠️ Direct SBB AEM discovery body was not a valid JSON array — trying the clean-IP proxy...');
  }

  console.warn('⚠️ Direct SBB AEM discovery was unavailable — retrying via Jina clean-IP proxy...');
  const response = await fetchJinaImpl(SBB_API_URL, {
    timeoutMs,
    format: 'text',
    accept: 'application/json',
    validateBody: validateSbbAemJinaBody,
  });
  if (!response?.ok) {
    console.warn(`⚠️ Jina proxy returned HTTP ${response?.status ?? 'unknown'} for SBB AEM discovery.`);
    return null;
  }

  const body = await response.text();
  const sourceBody = extractSbbAemJsonBody(body);
  if (sourceBody) return sourceBody;

  const reason = validateSbbAemJinaBody(body);
  console.warn(`⚠️ Jina-proxied SBB AEM discovery body was not valid JSON${reason ? ` (${reason})` : ''}.`);
  return null;
}

function isSbbListingUrl(rawUrl = '') {
  try {
    const url = new URL(rawUrl, SBB_LISTING_URL);
    return url.protocol === 'https:'
      && url.hostname === 'company.sbb.ch'
      && url.pathname === new URL(SBB_LISTING_URL).pathname;
  } catch {
    return false;
  }
}

function extractSbbListingDetailJobs(html = '') {
  const jobs = new Map();
  const anchorRe = /<a\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorRe.exec(String(html || ''))) !== null) {
    const href = decodeHtmlEntities(match[2]);
    let url;
    try {
      url = new URL(href, SBB_LISTING_URL);
    } catch {
      continue;
    }
    const identity = getSbbDetailIdentity(url.toString());
    if (!identity) continue;
    const detailUrl = normalizeDetailUrl(url.toString());
    if (!jobs.has(detailUrl)) {
      jobs.set(detailUrl, {
        url: detailUrl,
      });
    }
  }
  return [...jobs.values()];
}

function extractSbbListingPaginationUrls(html = '') {
  const urls = new Set();
  const anchorRe = /<a\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*>/gi;
  let match;
  while ((match = anchorRe.exec(String(html || ''))) !== null) {
    let url;
    try {
      url = new URL(decodeHtmlEntities(match[2]), SBB_LISTING_URL);
    } catch {
      continue;
    }
    if (!isSbbListingUrl(url.toString())) continue;
    const startItem = Number(url.searchParams.get('startItem'));
    const allowedParams = [...url.searchParams.keys()].every((key) => key === 'startItem' || key === 'reentry');
    if (!allowedParams || !Number.isInteger(startItem) || startItem < 1) continue;
    urls.add(url.toString());
  }
  return [...urls];
}

function extractSbbListingDeclaredCount(html = '') {
  const text = stripHtml(html);
  const countMatch = text.match(/\b(\d{1,5})\s+(?:posti di lavoro trovati|stellen gefunden|jobs found|postes? trouv(?:e|é|ées?)s?)\b/i);
  if (countMatch) return Number(countMatch[1]);
  return null;
}

function validateSbbListingBody(body = '') {
  const jinaReason = detectJinaErrorBody(body);
  if (jinaReason) return jinaReason;
  const text = stripHtml(body);
  const hasListingIdentity = /(?:posti\s+liberi|offene\s+stellen|vacancies|postes\s+vacants)/i.test(text)
    && /(?:jobfinder|job\s+finder|jobfilter|posti\s+di\s+lavoro\s+trovati|stellen\s+gefunden|jobs\s+found|postes?\s+trouv)/i.test(text);
  if (!hasListingIdentity) return 'SBB vacancies listing identity marker missing';
  if (extractSbbListingDeclaredCount(body) === null) return 'SBB vacancies listing result count missing';
  return null;
}

async function fetchSbbListingPageBody(pageUrl, { fetchPageImpl, fetchJinaImpl, timeoutMs }) {
  const directBody = await fetchPageImpl(pageUrl, timeoutMs, 'text/html,application/xhtml+xml');
  if (directBody && !validateSbbListingBody(directBody)) return directBody;
  if (directBody) {
    console.warn(`⚠️ Direct SBB vacancies listing was not usable (${validateSbbListingBody(directBody)}): ${pageUrl}`);
  }

  const response = await fetchJinaImpl(pageUrl, {
    timeoutMs,
    format: 'html',
    validateBody: validateSbbListingBody,
  });
  if (!response?.ok) {
    console.warn(`⚠️ Jina proxy returned HTTP ${response?.status ?? 'unknown'} for SBB vacancies listing.`);
    return null;
  }
  const body = await response.text();
  const reason = validateSbbListingBody(body);
  if (reason) {
    console.warn(`⚠️ Jina-proxied SBB vacancies listing was not usable (${reason}).`);
    return null;
  }
  return body;
}

/**
 * Recover the national SBB seed list from the official vacancies page when the
 * AEM JSON endpoint is blocked for both the Actions egress and Jina. The page
 * is a source-backed listing, not a generic search result: every page must
 * identify the SBB vacancies component, declare its result count, and expose
 * canonical SBB detail URLs. A count mismatch fails closed rather than
 * publishing a partial snapshot.
 */
async function fetchSbbListingDetailUrls({ fetchPageImpl, fetchJinaImpl, timeoutMs }) {
  const queue = [SBB_LISTING_START_URL];
  const visited = new Set();
  const detailJobs = new Map();
  let declaredCount = null;

  while (queue.length > 0 && visited.size < SBB_LISTING_MAX_PAGES) {
    const pageUrl = queue.shift();
    if (!pageUrl || visited.has(pageUrl)) continue;
    visited.add(pageUrl);

    const body = await fetchSbbListingPageBody(pageUrl, { fetchPageImpl, fetchJinaImpl, timeoutMs });
    if (!body) return null;

    const pageCount = extractSbbListingDeclaredCount(body);
    if (pageCount === null) {
      throw new Error(`SBB vacancies listing failed: result count missing (${pageUrl}).`);
    }
    if (declaredCount === null) declaredCount = pageCount;
    else if (declaredCount !== pageCount) {
      throw new Error(`SBB vacancies listing failed: declared count drifted (${declaredCount} != ${pageCount}).`);
    }

    for (const job of extractSbbListingDetailJobs(body)) detailJobs.set(job.url, job);
    for (const nextUrl of extractSbbListingPaginationUrls(body)) {
      if (!visited.has(nextUrl) && !queue.includes(nextUrl)) queue.push(nextUrl);
    }
  }

  if (queue.length > 0) {
    throw new Error(`SBB vacancies listing incomplete: reached SBB_LISTING_MAX_PAGES=${SBB_LISTING_MAX_PAGES} with ${queue.length} page(s) pending.`);
  }
  if (declaredCount === null || detailJobs.size !== declaredCount) {
    throw new Error(`SBB vacancies listing invariant failed: declared=${declaredCount ?? 'unknown'}, canonical=${detailJobs.size}.`);
  }

  const urls = [...detailJobs.keys()].sort((a, b) => a.localeCompare(b));
  // The listing link text is often a generic CTA, not the vacancy title. Keep
  // source metadata unknown and let the authoritative detail page provide the
  // title, location and dates instead of inventing values from the card markup.
  const apiMetaByUrl = new Map();
  const apiMetaByTitle = new Map();
  console.log(`✅ SBB official vacancies listing detail URLs discovered: ${urls.length}`);
  return {
    urls,
    apiMetaByUrl,
    apiMetaByTitle,
    sourceZero: urls.length === 0,
    totalJobs: declaredCount,
    targetJobs: urls.length,
    duplicateIdentity: 0,
    source: 'sbb-vacancies-listing',
  };
}

function extractSbbCareersSitemapDetailUrls(xml = '') {
  const urls = new Set();
  const locRe = /<loc>\s*([^<]+?)\s*<\/loc>/gi;
  let match;
  while ((match = locRe.exec(String(xml || ''))) !== null) {
    const href = decodeHtmlEntities(match[1]);
    let url;
    try {
      url = new URL(href);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' || url.hostname !== 'careers.sbb.ch') continue;
    const normalizedUrl = normalizeDetailUrl(url.toString());
    if (!getSbbDetailIdentity(normalizedUrl)) continue;
    urls.add(normalizedUrl);
  }
  return [...urls].sort((a, b) => a.localeCompare(b));
}

function validateSbbCareersSitemapBody(body = '') {
  const jinaReason = detectJinaErrorBody(body);
  if (jinaReason) return jinaReason;
  const text = String(body || '').trim();
  if (!/<urlset\b/i.test(text) || !/<\/urlset>/i.test(text)) {
    return 'SBB careers sitemap root marker missing';
  }
  const xmlValidation = XMLValidator.validate(text);
  if (xmlValidation !== true) {
    const detail = xmlValidation?.err?.msg ? `: ${xmlValidation.err.msg}` : '';
    return `SBB careers sitemap XML is malformed${detail}`;
  }
  if (extractSbbCareersSitemapDetailUrls(text).length === 0) {
    return 'SBB careers sitemap has no canonical job URLs';
  }
  return null;
}

async function fetchSbbCareersSitemapBody({ fetchPageImpl, fetchJinaImpl, timeoutMs }) {
  const accept = 'application/xml,text/xml;q=0.9,text/plain;q=0.8';
  const directBody = await fetchPageImpl(SBB_CAREERS_SITEMAP_URL, timeoutMs, accept);
  const directReason = validateSbbCareersSitemapBody(directBody);
  if (directBody && !directReason) return directBody;
  if (directBody) {
    console.warn(`⚠️ Direct SBB careers sitemap was not usable (${directReason}).`);
  }

  const response = await fetchJinaImpl(SBB_CAREERS_SITEMAP_URL, {
    timeoutMs,
    format: 'text',
    accept,
    validateBody: validateSbbCareersSitemapBody,
  });
  if (!response?.ok) {
    console.warn(`⚠️ Jina proxy returned HTTP ${response?.status ?? 'unknown'} for SBB careers sitemap.`);
    return null;
  }
  const body = await response.text();
  const reason = validateSbbCareersSitemapBody(body);
  if (reason) {
    console.warn(`⚠️ Jina-proxied SBB careers sitemap was not usable (${reason}).`);
    return null;
  }
  return body;
}

async function fetchSbbCareersSitemapDetailUrls({ fetchPageImpl, fetchJinaImpl, timeoutMs }) {
  const body = await fetchSbbCareersSitemapBody({ fetchPageImpl, fetchJinaImpl, timeoutMs });
  if (!body) return null;

  const urls = extractSbbCareersSitemapDetailUrls(body);
  const apiMetaByUrl = new Map();
  const apiMetaByTitle = new Map();
  console.log(`✅ SBB official careers sitemap detail URLs discovered: ${urls.length}`);
  return {
    urls,
    apiMetaByUrl,
    apiMetaByTitle,
    sourceZero: false,
    totalJobs: urls.length,
    targetJobs: urls.length,
    duplicateIdentity: 0,
    source: 'sbb-careers-sitemap',
  };
}

function decodeHtmlHref(value = '') {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .trim();
}

function extractLoginDetailUrlsFromHtml(html = '') {
  const urls = new Set();
  const re = /<a[^>]+href="([^"]+)"/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    const href = decodeHtmlHref(match[1]);
    if (!href || href.startsWith('#')) continue;
    if (!/^\/it\/\d+-[a-z0-9-]+$/i.test(href) && !/^https?:\/\/www\.login\.org\/it\/\d+-[a-z0-9-]+$/i.test(href)) {
      continue;
    }
    try {
      urls.add(new URL(href, 'https://www.login.org').toString());
    } catch {}
  }
  return [...urls];
}

function extractLoginPaginationUrlsFromHtml(html = '') {
  const urls = new Set();
  const re = /<a[^>]+href="([^"]+)"/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    const href = decodeHtmlHref(match[1]);
    if (!href) continue;
    if (!/panoramica-dei-posti-di-tirocinio-disponibili-nel/i.test(href)) continue;
    if (!/start(?:%3A|:)\d+/i.test(href)) continue;
    if (!/facet_apprentice_partner(?:%3A|:)\s*SBB(?:%20|\s)CFF(?:%20|\s)FFS/i.test(href)) continue;
    try {
      urls.add(new URL(href, 'https://www.login.org').toString());
    } catch {}
  }
  return [...urls];
}

export async function fetchLoginSbbDetailUrls(options = {}) {
  console.log('🔍 Fetching SBB apprenticeship jobs from login.org...');
  console.log(`  📡 ${LOGIN_SBB_LISTING_URL}`);

  const timeoutMs = Number(options.timeoutMs) || Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const fetchPageImpl = options.fetchPageImpl || fetchPage;
  const queue = [LOGIN_SBB_LISTING_URL];
  const visited = new Set();
  const detailUrls = new Set();
  let duplicateIdentity = 0;
  let pagesSucceeded = 0;

  while (queue.length > 0 && visited.size < LOGIN_MAX_PAGES) {
    const pageUrl = queue.shift();
    if (!pageUrl || visited.has(pageUrl)) continue;
    visited.add(pageUrl);

    const html = await fetchPageImpl(pageUrl, timeoutMs, 'text/html,application/xhtml+xml');
    if (!html) {
      // login.org is a SECONDARY source (apprenticeship listings only — the
      // company.sbb.ch AEM feed above is primary and covers every SBB role).
      // Observed contract (#6961): the site returns HTTP 451 (legally/
      // geographically unavailable) persistently from CI runners, with zero
      // redirect. Throwing here used to take down the ENTIRE SBB crawl —
      // including the unrelated, healthy AEM discovery — for an outage on a
      // source that is not authoritative for the union. Degrade in place
      // instead: report zero NEW seeds from this source WITHOUT claiming it
      // is verified-empty (`sourceZero: false`), so the caller keeps
      // publishing AEM jobs. The source-aware merge below re-submits any
      // already-persisted login.org apprenticeship jobs — preserving their
      // ID/URL/slug/previousSlugs without advancing its missing-run counter —
      // instead
      // of retiring them on an unproven "source is empty" read.
      console.warn(`⚠️ SBB login.org listing unavailable — degrading (secondary source, existing apprenticeship jobs retained): ${pageUrl}`);
      return {
        urls: [...detailUrls].sort((a, b) => a.localeCompare(b)),
        sourceZero: false,
        degraded: true,
        pagesAttempted: visited.size,
        pagesFetched: pagesSucceeded,
        pagesSucceeded,
        duplicateIdentity,
        failureReason: 'listing-fetch-unavailable',
        failedPageUrl: pageUrl,
      };
    }
    if (!/(?:login\.org|panoramica-dei-posti-di-tirocinio|panoramica dei posti di tirocinio|\/it\/\d+-)/i.test(html)) {
      throw new Error(`SBB login.org discovery failed: listing identity marker missing (${pageUrl}).`);
    }
    pagesSucceeded += 1;

    const pageDetails = extractLoginDetailUrlsFromHtml(html);
    const pagerLinks = extractLoginPaginationUrlsFromHtml(html);
    for (const u of pageDetails) {
      if (detailUrls.has(u)) duplicateIdentity += 1;
      detailUrls.add(u);
    }
    for (const u of pagerLinks) {
      if (!visited.has(u) && !queue.includes(u)) queue.push(u);
    }
    console.log(`  📄 login page ${visited.size}: +${pageDetails.length} detail URL(s), pager links: ${pagerLinks.length}`);
  }

  if (queue.length > 0) {
    throw new Error(`SBB login.org discovery incomplete: reached LOGIN_MAX_PAGES=${LOGIN_MAX_PAGES} with ${queue.length} page(s) pending.`);
  }

  console.log(`✅ Total login.org SBB apprenticeship URLs discovered: ${detailUrls.size}`);
  const urls = [...detailUrls].sort((a, b) => a.localeCompare(b));
  if (urls.some((url) => {
    try {
      const parsed = new URL(url);
      return parsed.protocol !== 'https:' || parsed.hostname !== 'www.login.org';
    } catch {
      return true;
    }
  })) {
    throw new Error('SBB login.org discovery invariant failed: non-canonical detail URL.');
  }
  return {
    urls,
    sourceZero: urls.length === 0,
    degraded: false,
    pagesAttempted: visited.size,
    pagesFetched: pagesSucceeded,
    pagesSucceeded,
    duplicateIdentity,
  };
}

export function extractLoginLocalizedPageData(html = '') {
  const pageLocale = (() => {
    const lang = String(html.match(/<html[^>]+lang="([^"]+)"/i)?.[1] || '').toLowerCase();
    if (lang.startsWith('de')) return 'de';
    if (lang.startsWith('fr')) return 'fr';
    if (lang.startsWith('en')) return 'en';
    return 'it';
  })();
  const headingMap = {
    it: {
      general: 'Informazioni generali',
      flow: 'Svolgimento del tirocinio',
      tasks: 'I tuoi compiti',
      profile: 'Cosa porti con te',
      advantages: 'I tuoi vantaggi',
      offer: 'Cosa abbiamo da offrirti',
      orientation: "Tirocinio d'orientamento",
      application: 'La tua candidatura completa',
      contacts: 'Hai domande?',
    },
    de: {
      general: 'Allgemeine Informationen',
      flow: 'Ablauf der Ausbildung',
      tasks: 'Deine Aufgaben',
      profile: 'Was du mitbringst',
      advantages: 'Deine Vorteile',
      offer: 'Was wir dir bieten',
      orientation: 'Schnupperlehre',
      application: 'Deine vollständige Bewerbung',
      contacts: 'Hast du Fragen?',
    },
    fr: {
      general: 'Informations générales',
      flow: "Déroulement de l'apprentissage",
      tasks: 'Tes tâches',
      profile: 'Ce que tu apportes',
      advantages: 'Tes avantages',
      offer: 'Ce que nous avons à offrir',
      orientation: "Stage d'orientation",
      application: 'Ton dossier de candidature complet',
      contacts: 'Des questions ?',
    },
    en: {
      general: 'General information',
      flow: 'Training path',
      tasks: 'Your tasks',
      profile: 'What you bring',
      advantages: 'Your benefits',
      offer: 'What we offer',
      orientation: 'Orientation internship',
      application: 'Your complete application',
      contacts: 'Questions?',
    },
  }[pageLocale];

  const title = stripHtml(stripScriptsAndStyles(html).match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');

  const extractFieldItemHtml = (fieldClass) => String(
    html.match(new RegExp(`${fieldClass}[\\s\\S]*?<div class="field__item">([\\s\\S]*?)<\\/div>\\s*<\\/div>`, 'i'))?.[1] ||
    html.match(new RegExp(`${fieldClass}[\\s\\S]*?<div[^>]*class="[^"]*field__item[^"]*"[^>]*>([\\s\\S]*?)<\\/div>\\s*<\\/div>`, 'i'))?.[1] ||
    ''
  );

  const extractFieldLabelValuePairs = () => {
    const pairs = [];
    const re = /<div class="field ([^"]*field--name-field-job-[^"]*)"[\s\S]*?<div class="field__label[^"]*">\s*([^<]+?)\s*<\/div>\s*<div[^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi;
    let match;
    while ((match = re.exec(html)) !== null) {
      const label = stripHtml(match[2]);
      const value = stripHtml(match[3]);
      if (!label || !value) continue;
      pairs.push({ label: label.replace(/:$/, '').trim(), value: value.trim() });
    }
    return pairs;
  };

  const extractListField = (fieldClass) => {
    const sectionHtml = extractFieldItemHtml(fieldClass);
    return parseHtmlListItems(sectionHtml, 20);
  };

  const extractParagraphField = (fieldClass) => {
    const sectionHtml = extractFieldItemHtml(fieldClass);
    const lines = stripHtml(sectionHtml)
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((line) => !line.startsWith('- '));
    return [...new Set(lines)];
  };

  const extractAdvantageCards = () => {
    const sectionHtml = String(
      html.match(/profession__advantages[\s\S]*?field--name-field-list-block-icon-list[\s\S]*?<\/div>\s*<\/div>\s*<\/div>\s*<\/div>\s*<\/div>\s*<div class="profession__application/si)?.[0] ||
      html.match(/profession__advantages[\s\S]*?profession__application/si)?.[0] ||
      ''
    );
    const cards = [];
    const re = /field--name-field-pg-icotext-title[^>]*>([\s\S]*?)<\/div>[\s\S]*?field--name-field-pg-icotext-text[^>]*>([\s\S]*?)<\/div>/gi;
    let match;
    while ((match = re.exec(sectionHtml)) !== null) {
      const cardTitle = stripHtml(match[1]);
      const cardText = stripHtml(match[2]);
      if (!cardTitle || !cardText) continue;
      cards.push(`${cardTitle}: ${cardText}`);
    }
    return [...new Set(cards)];
  };

  const shortDescription = stripHtml(
    String(html).match(/field--name-field-profession-short-desc[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] ||
    String(html).match(/field--name-field-profession-short-desc[\s\S]*?<div class="field__item">([\s\S]*?)<\/div>\s*<\/div>/i)?.[1] ||
    extractFieldItemHtml('field--name-field-profession-short-desc') ||
    ''
  );

  const plain = stripHtml(html);
  const locationField = stripHtml(
    String(
      html.match(/field--name-field-job-umantis-ort[\s\S]*?<div[^>]*class="[^"]*align-baseline[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/i)?.[1] ||
      html.match(/field--name-field-job-umantis-ort[\s\S]*?<div[^>]*class="[^"]*field__item[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/i)?.[1] ||
      ''
    )
  );
  const titleLocation = title.includes(',') ? title.split(',').pop()?.trim() || '' : '';
  const location =
    locationField ||
    titleLocation ||
    String(plain.match(/(?:Luogo|Ort|Lieu|Location)\s*:?\s*([^\n]{2,120})/i)?.[1] || '')
      .split(/\s{2,}|\n/)
      .map((part) => part.trim())
      .filter(Boolean)[0] || '';

  const generalInfo = extractFieldLabelValuePairs()
    .filter((entry) => !/partner/i.test(entry.label))
    .map(({ label, value }) => `${label}: ${value}`);
  const apprenticeshipFlow = (() => {
    const section = String(html.match(/profession__duration[\s\S]*?profession__requirements/si)?.[0] || '');
    return [...section.matchAll(/<div class="field__label[^"]*">([\s\S]*?)<\/div>[\s\S]*?<p>([\s\S]*?)<\/p>/gi)]
      .map((match) => `${stripHtml(match[1])}: ${stripHtml(match[2])}`)
      .filter(Boolean);
  })();
  const tasks = extractListField('field--name-field-profession-tasks');
  const profileBullets = extractListField('field--name-field-profession-profile');
  const profileNotes = extractParagraphField('field--name-field-profession-profile');
  const advantages = extractAdvantageCards();
  const offer = extractListField('field--name-field-profession-expectations');
  const orientation = extractListField('field--name-field-profession-trial-info');
  const applicationDocs = extractListField('field--name-field-profession-cv-docs');
  const contactLines = (() => {
    const sectionHtml = extractFieldItemHtml('field--name-field-job-world-contact-text');
    const lines = stripHtml(sectionHtml).split('\n').map((line) => line.trim()).filter(Boolean);
    const phone = String(html.match(/href="tel:([^"]+)"/i)?.[1] || '').trim();
    const email = String(html.match(/href="mailto:([^"]+)"/i)?.[1] || '').trim();
    if (phone) lines.push(`Telefono: ${decodeHtmlEntities(phone)}`);
    if (email) lines.push(`Email: ${decodeHtmlEntities(email)}`);
    return [...new Set(lines)];
  })();

  const sections = [];
  if (shortDescription) sections.push(shortDescription);
  if (generalInfo.length > 0) sections.push(`## ${headingMap.general}\n${generalInfo.map((item) => `- ${item}`).join('\n')}`);
  if (apprenticeshipFlow.length > 0) sections.push(`## ${headingMap.flow}\n${apprenticeshipFlow.map((item) => `- ${item}`).join('\n')}`);
  if (tasks.length > 0) sections.push(`## ${headingMap.tasks}\n${tasks.map((item) => `- ${item}`).join('\n')}`);
  if (profileBullets.length > 0 || profileNotes.length > 0) {
    sections.push([
      `## ${headingMap.profile}`,
      ...profileBullets.map((item) => `- ${item}`),
      ...profileNotes.filter((line) => !profileBullets.includes(line)),
    ].join('\n'));
  }
  if (advantages.length > 0) sections.push(`## ${headingMap.advantages}\n${advantages.map((item) => `- ${item}`).join('\n')}`);
  if (offer.length > 0) sections.push(`## ${headingMap.offer}\n${offer.map((item) => `- ${item}`).join('\n')}`);
  if (orientation.length > 0) sections.push(`## ${headingMap.orientation}\n${orientation.map((item) => `- ${item}`).join('\n')}`);
  if (applicationDocs.length > 0) sections.push(`## ${headingMap.application}\n${applicationDocs.map((item) => `- ${item}`).join('\n')}`);
  if (contactLines.length > 0) sections.push(`## ${headingMap.contacts}\n${contactLines.join('\n')}`);
  const description = sections.join('\n\n').trim();

  return {
    title: String(title || '').trim(),
    description: String(description || '').trim(),
    location: String(location || '').trim(),
    requirements: profileBullets,
  };
}

async function fetchLoginLocalizedVariants(detailUrl, timeoutMs = 15000) {
  const variants = {};
  const baseUrl = new URL(detailUrl);

  for (const locale of ['it', 'de', 'fr']) {
    const localizedUrl = new URL(baseUrl.toString());
    localizedUrl.pathname = localizedUrl.pathname.replace(/^\/(it|de|fr)\//i, `/${locale}/`);
    const html = await fetchPage(localizedUrl.toString(), timeoutMs, 'text/html,application/xhtml+xml');
    if (!html) continue;
    const parsed = extractLoginLocalizedPageData(html);
    if (!parsed.title || !parsed.description) continue;
    variants[locale] = parsed;
  }

  return variants;
}

/**
 * Fetch ALL Swiss SBB job detail URLs from the JSON API.
 *
 * The API returns a flat array of all open positions (no filtering server-side).
 * We filter client-side for jobs whose region attribute (code 110) resolves to
 * a Swiss canton.
 *
 * Returns urls + API metadata indexed by URL.
 */
export async function fetchSbbJobDetailUrls(options = {}) {
  console.log('🔍 Fetching SBB jobs from AEM JSON API...');
  console.log(`  📡 ${SBB_API_URL}`);

  const timeoutMs = Number(options.timeoutMs) || Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const fetchPageImpl = options.fetchPageImpl || fetchPage;
  const fetchJinaImpl = options.fetchJinaImpl || fetchViaJinaWithRetry;
  const body = await fetchSbbAemBody({ fetchPageImpl, fetchJinaImpl, timeoutMs });

  if (!body) {
    console.warn('⚠️ SBB AEM discovery unavailable — falling back to the official vacancies listing...');
    try {
      const listingSeed = await fetchSbbListingDetailUrls({ fetchPageImpl, fetchJinaImpl, timeoutMs });
      if (listingSeed) return listingSeed;
    } catch (err) {
      console.warn(`⚠️ SBB official vacancies listing fallback failed (${err.message}) — trying the official careers sitemap...`);
    }

    console.warn('⚠️ SBB vacancies listing unavailable — trying the official careers sitemap...');
    const sitemapSeed = await fetchSbbCareersSitemapDetailUrls({ fetchPageImpl, fetchJinaImpl, timeoutMs });
    if (sitemapSeed) return sitemapSeed;
    throw new Error('SBB AEM discovery failed: API response unavailable.');
  }

  let allJobs;
  try {
    allJobs = JSON.parse(body);
  } catch (err) {
    throw new Error(`SBB AEM discovery failed: invalid JSON (${err.message}).`, { cause: err });
  }

  if (!Array.isArray(allJobs)) {
    throw new Error('SBB AEM discovery failed: API returned a non-array response.');
  }

  console.log(`  📦 Total jobs in API: ${allJobs.length}`);

  // CH-wide: the company.sbb.ch AEM feed is national. Accept every job whose
  // region (attributes['110']) resolves to a target Swiss canton — all 26 are
  // targets now (CH-wide). No canton-specific city restriction: SBB
  // is a national railway and posts across every canton (HQ Bern). Per-job
  // canton is inferred downstream via inferAnyCanton.
  const targetJobs = allJobs.filter((job) => {
    const regions = job?.attributes?.['110'] || [];
    if (regions.some((r) => isTargetSwissLocation(r))) return true;
    // Region-empty / unresolved → require the CITY attribute to resolve to a
    // Swiss canton before keeping (mirror the confederazione/coop/manor
    // drop-unresolved gate). Never let a non-resolving posting fall through to
    // the employer-seat canton + addressCountry:'CH' defaults downstream.
    const cities = job?.attributes?.['100'] || [];
    return cities.some((c) => Boolean(inferAnyCanton(c)));
  });

  console.log(`  🎯 Target jobs (CH-wide region filter): ${targetJobs.length}`);

  // Extract detail URLs + metadata
  const detailUrls = [];
  const seenIdentities = new Set();
  let duplicateIdentity = 0;
  const apiMetaByUrl = new Map();
  const apiMetaByTitle = new Map();
  for (const job of targetJobs) {
    const directLink = job?.links?.directlink;
    if (directLink && directLink.startsWith('http')) {
      const normalizedUrl = normalizeDetailUrl(directLink);
      const identity = getSbbDetailIdentity(normalizedUrl);
      if (!identity) {
        throw new Error(`SBB AEM discovery invariant failed: non-canonical target detail URL ${directLink}.`);
      }
      if (seenIdentities.has(identity)) {
        duplicateIdentity += 1;
        continue;
      }
      seenIdentities.add(identity);
      detailUrls.push(normalizedUrl);
      const city = (job?.attributes?.['100'] || []).join(', ') || '?';
      const pct = (job?.attributes?.['160'] || []).join(', ') || '?';
      const meta = {
        title: String(job?.title || '').trim(),
        city: String((job?.attributes?.['100'] || [])[0] || '').trim(),
        region: String((job?.attributes?.['110'] || [])[0] || '').trim(),
        profession: String((job?.attributes?.['20'] || [])[0] || '').trim(),
        workPct: String((job?.attributes?.['160'] || [])[0] || '').trim(),
        employmentRaw: Array.isArray(job?.attributes?.['50']) ? job.attributes['50'].map((x) => String(x || '').trim()).filter(Boolean) : [],
        datePosted: String(job?.start_date || '').trim(),
        validThrough: String(job?.end_date || '').trim(),
      };
      apiMetaByUrl.set(normalizedUrl, meta);
      const normalizedTitle = normalize(String(job?.title || ''));
      if (normalizedTitle) apiMetaByTitle.set(normalizedTitle, meta);
      console.log(`    ✅ ${job.title} — ${city} (${pct})`);
    } else {
      console.warn(`    ⚠️ Job ${job.id} "${job.title}" has no directlink.`);
    }
  }

  if (detailUrls.length + duplicateIdentity !== targetJobs.length
      || apiMetaByUrl.size !== detailUrls.length) {
    throw new Error(`SBB AEM discovery invariant failed: target=${targetJobs.length}, canonical=${detailUrls.length}, duplicates=${duplicateIdentity}, metadata=${apiMetaByUrl.size}.`);
  }
  console.log(`✅ SBB API Swiss detail URLs discovered: ${detailUrls.length}`);
  return {
    urls: detailUrls.sort((a, b) => a.localeCompare(b)),
    apiMetaByUrl,
    apiMetaByTitle,
    sourceZero: detailUrls.length === 0,
    totalJobs: allJobs.length,
    targetJobs: targetJobs.length,
    duplicateIdentity,
  };
}

function normalizeDetailUrl(rawUrl = '') {
  return String(rawUrl || '').trim().replace(/#.*$/, '').replace(/\/+$/, '');
}

function slugify(value = '') {
  const slug = String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' e ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return truncateSlugAtWordBoundary(slug, 180);
}

function decodeHtmlEntities(input = '') {
  const NAMED = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: '\'',
    nbsp: ' ',
    rsquo: '\'',
    lsquo: '\'',
    rdquo: '"',
    ldquo: '"',
    ndash: '-',
    mdash: '-',
    hellip: '...',
    raquo: '»',
    laquo: '«',
    agrave: 'à',
    egrave: 'è',
    igrave: 'ì',
    ograve: 'ò',
    ugrave: 'ù',
    aacute: 'á',
    eacute: 'é',
    iacute: 'í',
    oacute: 'ó',
    uacute: 'ú',
    auml: 'ä',
    ouml: 'ö',
    uuml: 'ü',
    szlig: 'ß',
  };
  return String(input || '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (full, code) => {
    const raw = String(code || '').toLowerCase();
    if (raw.startsWith('#x')) {
      const cp = Number.parseInt(raw.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : full;
    }
    if (raw.startsWith('#')) {
      const cp = Number.parseInt(raw.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : full;
    }
    return NAMED[raw] || full;
  });
}

function stripHtml(value = '') {
  const raw = String(value || '');
  if (!raw) return '';
  const text = raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|h[1-6]|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const decoded = decodeHtmlEntities(text).replace(/\r/g, '');
  return decoded
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function uniqueLongTextBlocks(blocks = []) {
  const out = [];
  for (const raw of blocks) {
    const value = stripHtml(raw);
    if (!value || value.length < 40) continue;
    const normalizedValue = normalize(value);
    const duplicate = out.some((existing) => {
      const n = normalize(existing);
      return n === normalizedValue || n.includes(normalizedValue) || normalizedValue.includes(n);
    });
    if (!duplicate) out.push(value);
  }
  return out;
}

function parseBullets(raw = '', max = 16) {
  const text = stripHtml(raw);
  if (!text) return [];
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^[•·*-]\s*/, '').trim())
    .filter((line) => line.length >= 6);
  return [...new Set(lines)].slice(0, max);
}

function parseHtmlListItems(raw = '', max = 16) {
  const items = [...String(raw || '').matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)]
    .map((match) => stripHtml(match[1]))
    .map((line) => line.replace(/^[•·*-]\s*/, '').trim())
    .filter((line) => line.length >= 2);
  return [...new Set(items)].slice(0, max);
}

function getJobPostingFromHtml(html = '', identity = {}) {
  return extractSbbJsonLd(html, identity);
}

function extractLocationFromJobPosting(jobPosting, html, apiMeta) {
  const locations = Array.isArray(jobPosting?.jobLocation) ? jobPosting.jobLocation : [jobPosting?.jobLocation];
  for (const place of locations) {
    const locality = String(place?.address?.addressLocality || '').trim();
    if (locality) return locality;
  }

  const apiCity = String(apiMeta?.city || '').trim();
  if (apiCity) return apiCity;

  const h1 = (() => {
    const m = String(html || '').match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    return m ? stripHtml(m[1]) : '';
  })();
  if (h1 && h1.includes(',')) {
    const candidate = h1.split(',').pop()?.trim();
    if (candidate && candidate.length <= 60) return candidate;
  }
  // No concrete city: return '' so a literal regional label never pollutes the
  // canton inference (inferAnyCanton scans TARGET_CANTONS in order and a
  // country/region label could win over the real region). The caller
  // derives the canton from apiMeta.region and uses the canton display name as
  // the locality when no city is available.
  return '';
}

/**
 * Resolve a posting locality with the rendered detail page as the source of
 * truth. AEM metadata is still useful as a fallback for pages that omit a
 * city, but it can contain a stale/generic region label after a vacancy moves
 * to another Swiss office.
 */
export function resolveSbbJobLocation({
  vacancySummaryLocation = '',
  sourceLoginData = {},
  sbbParsed = null,
  jobPosting = null,
  html = '',
  identity = {},
  apiMeta = null,
} = {}) {
  // Resolve rendered-detail signals separately from AEM metadata. The latter
  // is a fallback only: a stale API city must not outrank a current vacancy
  // body or JobPosting node.
  // Re-select from the raw detail page whenever identity is available. This
  // keeps callers that still hold a first-match JobPosting from bypassing the
  // URL/title guard at the final location boundary.
  const hasIdentity = Boolean(
    String(identity?.title || '').trim() || String(identity?.url || '').trim(),
  );
  const hasDetailHtml = Boolean(String(html || '').trim());
  const selectedJobPosting = extractSbbJsonLd(html, identity);
  const resolvedJobPosting = hasIdentity && hasDetailHtml
    ? selectedJobPosting
    : (selectedJobPosting || jobPosting);
  const resolvedDetailLocation = extractLocationFromJobPosting(resolvedJobPosting, html, null);
  const apiFallbackLocation = String(apiMeta?.city || '').trim();
  return String(
    vacancySummaryLocation ||
    resolvedDetailLocation ||
    sourceLoginData.location ||
    sbbParsed?.location ||
    apiFallbackLocation ||
    ''
  ).trim();
}

/**
 * Resolve the canton from an SBB region label like "Zurigo (ZH/AG/SH/ZG)" or
 * "Berna Mittelland (BE/SO/AG)". The FIRST parenthesised 2-letter code is the
 * primary canton; the rest are the region's other cantons. We must NOT feed the
 * raw label to inferAnyCanton — it scans TARGET_CANTONS in order and matches a
 * bare code like "AG" inside the parens before the real canton ("Zurigo" → ZH).
 * Falls back to the parens-stripped region NAME, then '' (caller defaults).
 */
function cantonFromSbbRegion(regionLabel = '') {
  const m = String(regionLabel).match(/\(([A-Z]{2})\b/);
  if (m && isTargetCanton(m[1])) return m[1];
  return inferAnyCanton(String(regionLabel).replace(/\([^)]*\)/g, '')) || '';
}

// Canton: prefer the concrete city, else the region label's PRIMARY canton
// (cantonFromSbbRegion avoids the parens-code mis-match). With neither, the
// employer's seat: SBB is a national railway headquartered in Bern, so the
// company default (Bellinzona, the Officine) must not turn it into Ticino.
const SBB_HQ_CANTON = 'BE';

export function resolveSbbCanton(location = '', regionLabel = '') {
  return (location ? inferAnyCanton(location) : '') || cantonFromSbbRegion(regionLabel) || SBB_HQ_CANTON;
}

function inferCategory(title = '', description = '', apiMeta = null) {
  const text = normalize(`${title} ${description} ${apiMeta?.profession || ''}`);
  if (/(software|developer|data|cyber|informat|it\b|digital)/.test(text)) return 'tech';
  if (/(ingegner|engineer|impiant|tecnic|manutent|quality|qualita|meccanic|elettr|progetto|safety|segnal)/.test(text)) return 'engineering';
  if (/(infermier|medic|clinic|sanit|ospedal|caregiver)/.test(text)) return 'health';
  if (/(finance|account|contabil|treasury|controller|payroll|audit)/.test(text)) return 'finance';
  if (/(sales|vendit|commercial|customer advisor|consulent)/.test(text)) return 'sales';
  if (/(admin|assistant|hr|human resources|back office|segret)/.test(text)) return 'admin';
  if (HOSPITALITY_CHEF_TITLE.test(title) || /(hotel|ristor|bar|kitchen|hospitality)/.test(text)) return 'hospitality';
  return 'other';
}

function inferContract(apiMeta, employmentType = '', title = '') {
  const type = normalize(employmentType);
  const titleN = normalize(title);
  const employmentTokens = Array.isArray(apiMeta?.employmentRaw) ? apiMeta.employmentRaw.map((x) => normalize(x)) : [];
  if (/\b(apprend|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|tirocin|trainee)/.test(titleN)) return 'temporary';
  if (type.includes('part_time') && !type.includes('full_time')) return 'part-time';
  if (type.includes('temporary') || type.includes('contract')) return 'temporary';
  if (employmentTokens.some((x) => x.includes('tempo parziale')) && !employmentTokens.some((x) => x.includes('tempo pieno'))) {
    return 'part-time';
  }
  return 'full-time';
}

const SBB_LOCALES = ['it', 'en', 'de', 'fr'];

/**
 * Index the stored SBB records by canonical detail URL, the identity the
 * parser works with. A URL held by more than one stored record is left out:
 * which record's translations belong to the fresh posting is ambiguous, so
 * none is reused (same rule as mergePreserveLocaleData's collision guard).
 */
export function indexSbbPriorJobsByUrl(priorJobs = []) {
  const byUrl = new Map();
  const ambiguous = new Set();
  for (const job of Array.isArray(priorJobs) ? priorJobs : []) {
    const key = normalizeDetailUrl(job?.url || '');
    if (!key) continue;
    if (byUrl.has(key)) ambiguous.add(key);
    else byUrl.set(key, job);
  }
  for (const key of ambiguous) byUrl.delete(key);
  return byUrl;
}

/**
 * Fill the non-source locale slots of one parsed SBB posting.
 *
 * The parser used to translate title and description of every posting into
 * every missing locale on every run (6 cascade calls per AEM posting, ~900 per
 * run), although mergePreserveLocaleData then keeps the stored translation of
 * each non-source locale whose source has not drifted: nearly all of that work
 * was discarded. With DeepL and Azure over quota the cascade fell through to
 * the slow free tiers and the crawler hit the 91-minute worker watchdog
 * (exit 124) in corpus runs 36778255557, 36841543177 and 36927458310, failing
 * crawler group 15 in every generation.
 *
 * Two rules keep the inline work equal to what the merge will keep:
 * - a slot the stored record of the same posting already holds is reused,
 *   never re-translated. The decision is the same mergeLocaleTextMap call the
 *   final merge makes (same floors, same source-drift test), so a drifted
 *   source is never seeded with the old posting's translations;
 * - with SKIP_AI_TRANSLATION=1 (the orchestrated crawl) no inline AI call is
 *   made: the remaining gaps go through translateMissingJobLocales' cache and
 *   are deferred to translate-pending, the contract every other crawler of
 *   the group already follows.
 */
export async function fillSbbLocaleText({
  localeTitles,
  localeDescriptions,
  sourceLocale,
  prior = null,
  skipAiTranslation = process.env.SKIP_AI_TRANSLATION === '1',
  translate = freeTranslateWithRetry,
}) {
  if (prior) {
    // Floors 3/30 are the ones mergePreserveLocaleData passes for titles/descriptions.
    const storedTitles = mergeLocaleTextMap(prior.titleByLocale, localeTitles, 3, sourceLocale);
    const storedDescriptions = mergeLocaleTextMap(prior.descriptionByLocale, localeDescriptions, 30, sourceLocale);
    for (const locale of SBB_LOCALES) {
      if (locale === sourceLocale) continue;
      if (!localeTitles[locale] && hasUsableTitle(storedTitles[locale])) localeTitles[locale] = storedTitles[locale];
      if (!localeDescriptions[locale] && storedDescriptions[locale]) localeDescriptions[locale] = storedDescriptions[locale];
    }
  }
  let translationCalls = 0;
  if (skipAiTranslation) return { translationCalls };
  for (const locale of SBB_LOCALES) {
    if (!localeTitles[locale] && localeTitles[sourceLocale]) {
      translationCalls += 1;
      const translatedTitle = await translate({
        text: localeTitles[sourceLocale],
        sourceLang: sourceLocale,
        targetLang: locale,
        maxRetries: 2,
      });
      if (hasUsableTitle(translatedTitle)) localeTitles[locale] = String(translatedTitle).trim();
    }
    if (!localeDescriptions[locale] && localeDescriptions[sourceLocale]) {
      translationCalls += 1;
      const translatedDescription = await translate({
        text: localeDescriptions[sourceLocale],
        sourceLang: sourceLocale,
        targetLang: locale,
        fieldType: 'description',
        maxRetries: 2,
      });
      // Keep the explicit >=120 floor alongside the ratio gate: isAcceptableTranslation's
      // internal floor is 100, so for short sources it would accept 100-119 char clips and
      // lower the effective floor 120->100 — but validate-translation-completeness.mjs
      // requires descriptionByLocale >= 120 per job as a pre-deploy blocker (#1071).
      if (translatedDescription && isAcceptableTranslation(localeDescriptions[sourceLocale], translatedDescription) && translatedDescription.length >= 120) localeDescriptions[locale] = translatedDescription;
    }
  }
  return { translationCalls };
}

async function parseSbbJobFromDetailUrl(detailUrl, apiMetaByUrl, apiMetaByTitle = new Map(), priorByUrl = new Map()) {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const html = await fetchPage(detailUrl, timeoutMs, 'text/html,application/xhtml+xml');
  if (!html) return null;

  let apiMeta = apiMetaByUrl.get(normalizeDetailUrl(detailUrl)) || null;
  const companyDomain = (() => {
    try {
      return new URL(detailUrl).hostname.replace(/^www\./, '').toLowerCase();
    } catch {
      return 'sbb.ch';
    }
  })();
  const isLoginOrgDetail = companyDomain.includes('login.org');
  const localizedLoginData = isLoginOrgDetail
    ? await fetchLoginLocalizedVariants(detailUrl, timeoutMs)
    : {};
  const sourceLocale = isLoginOrgDetail
    ? (localizedLoginData.it ? 'it' : (Object.keys(localizedLoginData)[0] || 'it'))
    : null; // determined after title/description are parsed (see below)
  const sourceLoginData = isLoginOrgDetail
    ? (localizedLoginData[sourceLocale] || extractLoginLocalizedPageData(html))
    : { title: '', description: '', location: '', requirements: [] };
  const postingIdentity = {
    title: apiMeta?.title || sourceLoginData.title || '',
    url: detailUrl,
  };

  // For non-login.org SBB detail pages, use parseSbbDetailPage() which
  // extracts the full vacancy body from HTML sections, not just the JSON-LD teaser.
  const sbbParsed = !isLoginOrgDetail ? parseSbbDetailPage(html, postingIdentity) : null;
  if (sbbParsed) {
    for (const w of sbbParsed.warnings) {
      console.warn(`  ⚠️ ${w}`);
    }
  }

  // Fall back to inline JSON-LD for login.org pages (apprenticeship portal)
  const jobPosting = isLoginOrgDetail
    ? getJobPostingFromHtml(html, postingIdentity)
    : (sbbParsed ? null : getJobPostingFromHtml(html, postingIdentity));
  if (!sbbParsed && !jobPosting) {
    console.warn(`  ⚠️ No parseable content: ${detailUrl}`);
    return null;
  }

  const title = String(apiMeta?.title || sourceLoginData.title || sbbParsed?.title || jobPosting?.title || '').trim();
  if (!title) {
    console.warn(`  ⚠️ Missing title: ${detailUrl}`);
    return null;
  }
  if (!apiMeta) {
    apiMeta = apiMetaByTitle.get(normalize(title)) || null;
  }

  const descriptionBlocks = !isLoginOrgDetail ? [] : uniqueLongTextBlocks([
    jobPosting?.description,
    jobPosting?.responsibilities,
    jobPosting?.qualifications,
  ]);
  const description = String(
    sourceLoginData.description ||
    sbbParsed?.description ||
    descriptionBlocks.join('\n\n')
  ).trim();
  if (description.length < MIN_SBB_DESC_LENGTH) {
    console.warn(`  ⚠️ Thin description (${description.length} chars): ${detailUrl}`);
    if (description.length < 50) return null;
  }

  // For non-login.org pages, detect the actual source language from content
  // (SBB posts in several Swiss languages; detect the source from the content.)
  const resolvedSourceLocale = sourceLocale || detectLang(`${title} ${description}`);

  const requirements = sourceLoginData.requirements?.length
    ? sourceLoginData.requirements
    : (sbbParsed?.requirements?.length
      ? sbbParsed.requirements
      : parseBullets(jobPosting?.qualifications, 14));
  const vacancySummaryLocation = isLoginOrgDetail ? '' : extractSbbBodyLocation(html);
  let location = resolveSbbJobLocation({
    vacancySummaryLocation,
    sourceLoginData,
    sbbParsed,
    jobPosting,
    html,
    identity: postingIdentity,
    apiMeta,
  });
  const canton = resolveSbbCanton(location, apiMeta?.region || '');
  // City-less posting → use the (localized) canton display name as the locality
  // instead of leaving it empty or emitting a misleading regional literal.
  if (!location) location = getCantonDisplayName(canton, 'it');
  // Slug-only guard: `location` is `String(...).trim()`, so all-undefined sources
  // collapse to the literal "undefined"/"null" string → `-undefined` in an active
  // slug (#952, class #900/#901). Keep `location`/`addressLocality` untouched
  // (choke-point normalizer owns de-index); guard only the slug token here.
  const slugLocation = safeLocationToken(location, 'Switzerland');
  const slugBase = slugify(`${title}-${SBB_KEY}-${slugLocation}`) || createHash('sha1').update(normalizeDetailUrl(detailUrl)).digest('hex').slice(0, 16);
  const id = `sbb-${createHash('sha1').update(normalizeDetailUrl(detailUrl)).digest('hex').slice(0, 12)}`;
  const postedDate = apiMeta?.datePosted || jobPosting?.datePosted || '';

  const localeTitles = {};
  const localeDescriptions = {};
  const normalizedSourceTitle = String(title || '').trim();
  for (const locale of ['it', 'de', 'fr']) {
    const localized = localizedLoginData[locale];
    if (hasUsableTitle(localized?.title)) localeTitles[locale] = String(localized.title).trim();
    if (localized?.description) localeDescriptions[locale] = localized.description;
  }
  // Never seed a locale slot from a provider title below the shared floor.
  // Such a title must remain absent so the downstream queue can retry it,
  // rather than publishing a one-/two-character source-language placeholder.
  if (!localeTitles[resolvedSourceLocale] && hasUsableTitle(normalizedSourceTitle)) {
    localeTitles[resolvedSourceLocale] = normalizedSourceTitle;
  }
  if (!localeDescriptions[resolvedSourceLocale]) localeDescriptions[resolvedSourceLocale] = description;
  await fillSbbLocaleText({
    localeTitles,
    localeDescriptions,
    sourceLocale: resolvedSourceLocale,
    prior: priorByUrl.get(normalizeDetailUrl(detailUrl)) || null,
  });
  const localeRequirements = { it: requirements, en: requirements, de: requirements, fr: requirements };
  const localeSlugs = Object.fromEntries(
    ['it', 'en', 'de', 'fr'].map((locale) => {
      // Slugs may retain the usable source title when a target translation is
      // unavailable; this fallback never writes the title into localeTitles.
      const localizedTitle = String(localeTitles[locale] || normalizedSourceTitle).trim();
      return [locale, slugify(`${localizedTitle}-${SBB_KEY}-${slugLocation}`) || slugBase];
    })
  );

  return {
    id,
    slug: slugBase,
    slugByLocale: localeSlugs,
    company: 'FFS Officine (Ferrovie Federali)',
    companyKey: SBB_KEY,
    companyDomain,
    title,
    titleByLocale: localeTitles,
    description,
    descriptionByLocale: localeDescriptions,
    requirements,
    requirementsByLocale: localeRequirements,
    location,
    canton,
    addressLocality: location,
    addressCountry: 'CH',
    category: inferCategory(title, description, apiMeta),
    contract: inferContract(apiMeta, String(jobPosting?.employmentType || ''), title),
    currency: 'CHF',
    featured: false,
    sourceLang: resolvedSourceLocale,
    ...sourcePostingDateFields(postedDate),
    url: detailUrl,
    source: 'SBB Dedicated Parser (API + login.org)',
    crawledAt: new Date().toISOString(),
  };
}

async function parseAllSbbDetailJobs(detailUrls, apiMetaByUrl, apiMetaByTitle = new Map(), priorByUrl = new Map()) {
  const uniqueUrls = [...new Set((detailUrls || []).map((u) => normalizeDetailUrl(u)).filter(Boolean))];
  const concurrency = Math.max(1, intFromEnv('JOBS_SBB_DETAIL_CONCURRENCY', 6));
  let cursor = 0;
  const parsed = [];

  const worker = async () => {
    while (cursor < uniqueUrls.length) {
      const idx = cursor;
      cursor += 1;
      const url = uniqueUrls[idx];
      const job = await parseSbbJobFromDetailUrl(url, apiMetaByUrl, apiMetaByTitle, priorByUrl);
      if (job) {
        parsed.push(job);
        console.log(`    ✅ Parsed: ${job.title} — ${job.location}`);
      }
    }
  };

  const workers = Array.from({ length: Math.min(concurrency, uniqueUrls.length) }, () => worker());
  await Promise.all(workers);
  return parsed;
}

function writeJobsFiles(jobs) {
  writeJsonAtomic(DATA_JOBS, jobs);
  if (fs.existsSync(PUBLIC_DATA_JOBS)) {
    writeJsonAtomic(PUBLIC_DATA_JOBS, jobs);
  }
}

export function mergeSbbJobsWithDiscoveryState(sbbPriorSnapshot, parsedJobs, options = {}) {
  const allJobs = Array.isArray(sbbPriorSnapshot) ? sbbPriorSnapshot : [];
  const nonSbb = allJobs.filter((job) => !isSbbJob(job));
  const sbbExisting = allJobs.filter(isSbbJob);

  const byUrl = new Map();
  for (const job of parsedJobs) {
    const key = normalizeDetailUrl(job?.url || '');
    if (!key) continue;
    byUrl.set(key, job);
  }
  const deduped = [...byUrl.values()];

  // A degraded secondary snapshot cannot advance the shared missing-job
  // streak for login.org records. Re-submit only the unobserved login.org
  // records as fresh identities so mergePreserveLocaleData keeps their exact
  // ID/slug/history and leaves the missing-run counter unchanged. A healthy
  // login.org snapshot does not enter this branch, so real removals still use
  // the normal grace (CRAWLER_GRACE_PERIOD_MAX_MISSES confirmed misses are
  // retained, the next one retires the job).
  if (options.loginDegraded === true) {
    for (const retainedLoginJob of sbbExisting) {
      if (!isLoginSbbJob(retainedLoginJob)) continue;
      const key = normalizeDetailUrl(retainedLoginJob?.url || '');
      if (!key || byUrl.has(key)) continue;
      const { crawlerMissStreak: _priorMissStreak, crawlerMissAt: _priorMissAt, ...observedLoginJob } = retainedLoginJob;
      deduped.push(observedLoginJob);
    }
  }

  // A run that took some answers from the residential page-store and had to ask the network for others
  // (a posting that appeared after the Mac's round, a partial store) can fail on exactly those: a posting the
  // source's own feed LISTS but whose detail page could not be read this run is unobserved, not gone. Re-submit
  // it as observed, like the degraded login.org source above, so it does not advance its miss streak: a miss in
  // the store must never be the first step toward retiring a live posting.
  if (options.retainListedUnparsed === true && options.listedUrls instanceof Set) {
    for (const listedJob of sbbExisting) {
      const key = normalizeDetailUrl(listedJob?.url || '');
      if (!key || byUrl.has(key) || !options.listedUrls.has(key)) continue;
      const { crawlerMissStreak: _priorMissStreak, crawlerMissAt: _priorMissAt, ...observedListedJob } = listedJob;
      deduped.push(observedListedJob);
    }
  }

  // Preserve existing AI translations and slugs
  const cleanSbbJobs = mergePreserveLocaleData(
    sbbExisting,
    deduped,
    Number.isFinite(options.nowMs) ? { nowMs: options.nowMs } : {},
  ).sort(
    (a, b) => String(b.postedDate || '').localeCompare(String(a.postedDate || ''))
  );
  const merged = [...nonSbb, ...cleanSbbJobs];
  return { merged, sbbJobs: cleanSbbJobs };
}

function mergeParsedSbbJobs(parsedJobs, options = {}) {
  const existing = readExistingCrawlerJobs(SBB_KEY, DATA_JOBS);
  const allJobs = Array.isArray(existing) ? existing : [];
  const { merged, sbbJobs } = mergeSbbJobsWithDiscoveryState(allJobs, parsedJobs, options);
  writeJobsFiles(merged);
  return sbbJobs;
}

// ──────────────────────────────────────────────────────────────
// Adapter setup
// ──────────────────────────────────────────────────────────────

/**
 * Ensure the SBB adapter JSON has the correct seed URLs
 * (detail page URLs discovered from the API).
 */
export function buildSbbAdapterConfig(baseAdapter, seedUrls, updatedAt = new Date().toISOString()) {
  return {
    ...(baseAdapter || {}),
    companyHost: baseAdapter?.companyHost || 'sbb.ch',
    seedUrls,
    priority: Math.max(baseAdapter?.priority || 0, 10),
    crawlerModes: Array.from(new Set([...(baseAdapter?.crawlerModes || []), 'jsonld', 'generic_ats'])),
    notes: 'SBB dedicated seeds from the national company.sbb.ch AEM JSON API plus the login.org apprenticeship listing for SBB CFF FFS; jobs are resolved per posting across all Swiss cantons.',
    updatedAt,
  };
}

export function assertSbbAdapterParity(adapter, seedUrls) {
  if (!isDeepStrictEqual(adapter?.seedUrls, seedUrls)) {
    throw new Error('SBB adapter parity failed: persisted seeds differ from the complete AEM/login.org union.');
  }
  return true;
}

export function ensureAdapterSeedUrls(
  seedUrls,
  adapterPath = path.join(ADAPTERS_DIR, `${SBB_KEY}.json`),
  updatedAt = new Date().toISOString(),
) {
  const baseAdapter = fs.existsSync(adapterPath)
    ? JSON.parse(fs.readFileSync(adapterPath, 'utf-8'))
    : {
      companyKey: SBB_KEY,
      companyName: 'FFS – Ferrovie Federali Svizzere (SBB)',
      companyHost: 'sbb.ch',
      enabled: true,
      priority: 10,
      crawlerModes: ['generic_ats', 'html', 'jsonld'],
      notes: 'SBB dedicated seeds from the national company.sbb.ch AEM JSON API plus the login.org apprenticeship listing for SBB CFF FFS; jobs are resolved per posting across all Swiss cantons.',
    };
  const adapter = buildSbbAdapterConfig(baseAdapter, seedUrls, updatedAt);
  writeJsonAtomic(adapterPath, adapter);
  const persisted = JSON.parse(fs.readFileSync(adapterPath, 'utf-8'));
  assertSbbAdapterParity(persisted, seedUrls);
  console.log(`📝 Adapter ${SBB_KEY} updated with ${seedUrls.length} seed URLs (AEM/login parity verified).`);
  return persisted;
}

// ──────────────────────────────────────────────────────────────
// Dedicated parser flow
// ──────────────────────────────────────────────────────────────

// ──────────────────────────────────────────────────────────────
// Stats & validation
// ──────────────────────────────────────────────────────────────

function logSbbJobStats(beforeSnapshot = new Map()) {
  if (!fs.existsSync(DATA_JOBS)) {
    console.log('ℹ️ jobs.json non trovato — nessuna statistica disponibile.');
    return { total: 0, ticino: 0, grigioni: 0, crawlDiff: { newJobs: [], updatedJobs: [], removedJobs: [], unchangedCount: 0, unchangedJobs: [] } };
  }
  const raw = readJsonFile(DATA_JOBS);
  const allJobs = Array.isArray(raw) ? raw : [];
  const sbbJobs = allJobs.filter(isSbbJob);
  const cantonCounts = sbbJobs.reduce((counts, job) => {
    const canton = normalize(job?.canton).toUpperCase() || '??';
    counts[canton] = (counts[canton] || 0) + 1;
    return counts;
  }, {});

  console.log(`\n📊 === SBB / FFS Job Stats ===`);
  console.log(`  🚂 Job totali trovati (SBB): ${sbbJobs.length}`);
  const cantonSummary = Object.entries(cantonCounts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([canton, count]) => `${canton}=${count}`)
    .join(' | ');
  console.log(`  📍 Jobs by canton: ${cantonSummary || 'none'}`);
  console.log('');

  // Crawl change summary (new/updated/removed)
  const afterSnapshot = snapshotJobSlugs(sbbJobs);
  const crawlDiff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(crawlDiff, 'SBB');
  writeCrawlChangeSummaryToGH(crawlDiff, 'SBB');

  // Keep the legacy summary keys for callers that consume this return value;
  // the log above is the national, per-canton report.
  return { total: sbbJobs.length, ticino: cantonCounts.TI || 0, grigioni: cantonCounts.GR || 0, crawlDiff };

}

function validateSbbLocaleCoverage() {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_SBB_STRICT',
    label: 'SBB',
    dataJobsPath: DATA_JOBS,
    isTargetJob: isSbbJob,
    detectSourceLang: (text) => detectLang(text),
    deriveSlug: deriveLocalizedSlug,
    untranslatedCheck: false,
    isTrustedDomain: isTrustedSbbDomain,
    untrustedDomainReason: 'untrusted_domain_for_sbb_job',
    noJobsMessage: 'Nessun job SBB trovato dopo il crawl — niente da validare.',
  });
}

// ──────────────────────────────────────────────────────────────
// Main
// ──────────────────────────────────────────────────────────────

/**
 * The network half of the crawler, with no stored data and no writes: AEM discovery, login.org discovery and the
 * detail pages. This is what the residential fetcher (`scripts/residential/page-store.mjs`) runs on the Mac to
 * record the page-store: the requests depend only on the live site (the prior slice only seeds translations,
 * which the Mac skips), so a crawl with an empty slice asks for exactly what the VM will ask for.
 *
 * @returns {Promise<Array<Record<string, any>>>} the parsed jobs
 */
export async function crawlSbbForResidentialStore() {
  const apiSeed = await fetchSbbJobDetailUrls();
  const loginDiscovery = await fetchLoginSbbDetailUrls();
  const mergedDetailUrls = [...new Set([...(apiSeed.urls || []), ...loginDiscovery.urls])].sort((a, b) => a.localeCompare(b));
  return parseAllSbbDetailJobs(mergedDetailUrls, apiSeed.apiMetaByUrl || new Map(), apiSeed.apiMetaByTitle || new Map(), new Map());
}

async function main() {
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(SBB_KEY, 'SBB');
  console.log('🚂 Running dedicated SBB / FFS jobs crawler...');
  console.log('   Platform: SAP SuccessFactors via AEM JSON API');
  console.log('   Scope: Swiss national listing (all 26 cantons)');
  console.log('');

  // Step 1: Fetch target-area job detail URLs from the AEM JSON API
  const apiSeed = await fetchSbbJobDetailUrls();
  const apiUrls = apiSeed.urls || [];
  const apiMetaByUrl = apiSeed.apiMetaByUrl || new Map();
  const apiMetaByTitle = apiSeed.apiMetaByTitle || new Map();

  // Step 2: Fetch login.org SBB apprenticeship URLs
  const loginDiscovery = await fetchLoginSbbDetailUrls();
  const loginDetailUrls = loginDiscovery.urls;
  const sourceHealth = buildSbbSourceHealth(apiSeed, loginDiscovery);
  if (loginDiscovery.degraded) {
    console.log('⚠️ login.org degraded this run — continuing with AEM discovery; existing apprenticeship jobs are source-retained without advancing their miss streak.');
  }
  const mergedDetailUrls = [...new Set([...apiUrls, ...loginDetailUrls])].sort((a, b) => a.localeCompare(b));
  console.log(`✅ Total merged SBB detail URLs (API + login.org): ${mergedDetailUrls.length}`);

  if (apiSeed.sourceZero && loginDiscovery.sourceZero) {
    console.log('ℹ️ Both SBB authoritative sources returned verified empty snapshots. Exiting without changing the adapter.');
    return;
  }

  // Update adapter seed URLs for audit/debug visibility
  ensureAdapterSeedUrls(mergedDetailUrls);

  // Snapshot company jobs before crawl for diff summary; the same stored
  // records seed the parser's locale slots (fillSbbLocaleText).
  const priorSbbJobs = readExistingCrawlerJobs(SBB_KEY, DATA_JOBS).filter(isSbbJob);
  const _beforeSnapshot = snapshotJobSlugs(priorSbbJobs);

  // Step 3: Parse detail pages directly (dedicated parser, no generic filter)
  console.log(`🧩 Parsing SBB detail pages directly (${mergedDetailUrls.length})...`);
  const parsedSbbJobs = await parseAllSbbDetailJobs(
    mergedDetailUrls,
    apiMetaByUrl,
    apiMetaByTitle,
    indexSbbPriorJobsByUrl(priorSbbJobs),
  );
  console.log(`✅ Parsed SBB jobs (clean): ${parsedSbbJobs.length}`);
  if (parsedSbbJobs.length > 0) {
    const storeGate = getResidentialStoreGate();
    const publishedJobs = mergeParsedSbbJobs(parsedSbbJobs, {
      loginDegraded: loginDiscovery.degraded === true,
      // Store gaps (answers the network had to give): listed-but-unreadable postings are not charged a miss.
      retainListedUnparsed: storeGate.enabled() && storeGate.counters.misses > 0,
      listedUrls: new Set(mergedDetailUrls.map((url) => normalizeDetailUrl(url))),
    });
    await translateMissingJobLocales({
      dataJobsPath: DATA_JOBS,
      isTargetJob: isSbbJob,
    });
    printPublishedJobUrls(publishedJobs, 'SBB');
    writeJobsSummary(publishedJobs, 'SBB');
  } else {
    console.log('⚠️ Parsed jobs are 0 — keeping existing SBB jobs unchanged.');
  }

  // Step 4: Log stats and validate
  const stats = logSbbJobStats(_beforeSnapshot);
  const crawlDiff = stats.crawlDiff;
  if (stats.total === 0) {
    console.log('ℹ️ Nessun job SBB trovato in questa esecuzione. Nessun errore — uscita OK.');
    return;
  }

  validateSbbLocaleCoverage();

  // Write per-crawler slice and reassemble global dataset
  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isSbbJob) : [];
  writeJobsCrawlerSlice(SBB_KEY, _sliceJobs);
  writeSummaryCrawlerSlice({
    key: SBB_KEY,
    label: 'SBB',
    generatedAt: new Date().toISOString(),
    total: _sliceJobs.length,
    newCount: crawlDiff.newJobs.length,
    updatedCount: crawlDiff.updatedJobs.length,
    removedCount: crawlDiff.removedJobs.length,
    unchangedCount: crawlDiff.unchangedCount,
    durationMs: _durationMs,
    avgDurationMs: _durationMs,
    durationHistory: [_durationMs],
    newJobs: crawlDiff.newJobs.slice(0, 30),
    updatedJobs: crawlDiff.updatedJobs.slice(0, 30),
    removedJobs: crawlDiff.removedJobs.slice(0, 30),
    unchangedJobs: (crawlDiff.unchangedJobs || []).slice(0, 30),
    sourceHealth,
  });
  await assembleJobsDataset();
}

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((err) => exitCrawlerOnError(err, 'SBB'));
}
