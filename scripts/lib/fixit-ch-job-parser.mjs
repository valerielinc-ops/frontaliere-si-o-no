#!/usr/bin/env node
/**
 * Fixit AG job parser — Fetcher and job builder.
 *
 * Source inventory: locale sitemaps declared by https://www.fixit.ch/robots.txt
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllFixitChJobs()  — Fetch and parse all jobs
 *   - isFixitChJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { canonicalizeJobUrl, detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { readAttr, scanMarkupStartTags } from './html-attr.mjs';
import { politeFetch } from './prospector/polite-fetch.mjs';
import { isConnectionLevelFetchError, isRetryBudgetExhausted } from './transient-fetch.mjs';
import {
  copySpecFetchMetadata,
  loadSpec,
  runSpecInProduction,
  templateToRegex,
} from './prospector/spec-crawler.mjs';
import {
  sourceBackedSwissJobAddressFields,
  resolveSpecRowSwissGeography,
} from './prospector/location-evidence.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const FIXIT_CH_KEY = 'fixit-ch';
export const FIXIT_CH_COMPANY_NAME = 'Fixit AG';
export const FIXIT_CH_COMPANY_DOMAIN = 'fixit.ch';

const SITEMAP_LOCALES = ['de', 'fr', 'en', 'it'];
const KNOWN_SITEMAP_PARTITIONS = new Set(['pages', 'fixitjobs', 'products', 'objectReferences', 'news']);
const FIXIT_XML_PARSER = new XMLParser({
  ignoreAttributes: true,
  ignoreDeclaration: true,
  parseTagValue: false,
  trimValues: true,
});

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isErrorRecord(value) {
  return value !== null && typeof value === 'object';
}

/**
 * @param {string} message Internal log message; never copied into the summary.
 * @param {string} failureStage Closed stage label selected at the call site.
 * @param {string} failureKind Closed kind label selected at the call site.
 * @param {number|undefined} [discoveredCount]
 * @param {number|undefined} [failureStatus]
 * @returns {Error & {specListingFailure: true, failureStage: string, failureKind: string, specDiscoveredCount?: number, failureStatus?: number}}
 */
function fixitListingFailure(message, failureStage, failureKind, discoveredCount, failureStatus) {
  const failure = new Error(`[prospector:${FIXIT_CH_KEY}] ${message}`);
  Object.assign(failure, { specListingFailure: true, failureStage, failureKind });
  if (Number.isInteger(discoveredCount)) {
    Object.assign(failure, { specDiscoveredCount: discoveredCount });
  }
  if (Number.isSafeInteger(failureStatus) && failureStatus >= 100 && failureStatus <= 599) {
    Object.assign(failure, { failureStatus });
  }
  return failure;
}

/**
 * Runtime errors already classified by the shared crawler must reach its
 * classifier unchanged. Wrapping them as a census miss would erase transport,
 * retry, anti-bot, or detail-drop evidence and could report a healthy source
 * as a selector failure.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
function isClassifiedSpecRuntimeError(error) {
  if (!isErrorRecord(error)) return false;
  if (error.specListingFailure === true || error.specDetailDrop) return true;
  if (error.fetchOutcome === 'robots_disallowed'
    || error.feedEndpointUnavailable === true
    || error.antiBotExhausted === true) return true;
  if (isConnectionLevelFetchError(error) || isRetryBudgetExhausted(error)) return true;
  // Preserve a real response status and caller retry verdict for the downstream
  // classifier even if this error has not yet acquired an exhausted-retry tag.
  return (Number.isSafeInteger(error.status) && error.status >= 100 && error.status <= 599)
    || typeof error.retryable === 'boolean';
}

/**
 * Keep the bounded receipt attached while the shared crawler performs its
 * canonical summary normalization. Do not copy the source message or any other
 * arbitrary error fields into the summary boundary.
 *
 * @param {Error} target
 * @param {unknown} source
 */
function preserveSpecFetchReceipt(target, source) {
  if (!isErrorRecord(source)) return;
  const receipt = source.specFetchReceipt;
  if (receipt && typeof receipt === 'object' && !Array.isArray(receipt)) {
    Object.assign(target, { specFetchReceipt: receipt });
  }
}

function assertFetchSucceeded(result, url, failureStage) {
  if (!result?.ok || result.status !== 200 || result.blockedByRobots || result.policyBlocked) {
    throw fixitListingFailure(
      `source inventory fetch failed (${result?.status ?? 'no response'}): ${url}`,
      failureStage,
      result?.blockedByRobots || result?.policyBlocked ? 'policy_blocked'
        : Number.isSafeInteger(result?.status) && result.status >= 100 && result.status <= 599
          ? 'http_error'
          : 'no_response',
      undefined,
      result?.status,
    );
  }
  const body = typeof result.body === 'string' ? result.body : '';
  if (!body.trim()) {
    throw fixitListingFailure(`source inventory response was empty: ${url}`, failureStage, 'empty_response', undefined, result.status);
  }
  const declaredBytes = Number(result.headers?.['content-length']);
  const encoding = String(result.headers?.['content-encoding'] || '').trim().toLowerCase();
  if (Number.isInteger(declaredBytes) && declaredBytes > 0 && !encoding
    && Buffer.byteLength(body) !== declaredBytes) {
    throw fixitListingFailure(`source inventory response was truncated: ${url}`, failureStage, 'truncated_response', undefined, result.status);
  }
  return body;
}

async function fetchXml(url, fetchImpl, failureStage) {
  const result = await fetchImpl(url, {
    accept: 'application/xml,text/xml,application/xhtml+xml;q=0.9',
    captureHeaders: ['content-length', 'content-encoding'],
    retries: 2,
  });
  const body = assertFetchSucceeded(result, url, `${failureStage}_fetch`);
  const validation = XMLValidator.validate(body);
  if (validation !== true) throw fixitListingFailure(`source inventory XML is malformed: ${url}`, failureStage, 'malformed_xml');
  let document;
  try {
    document = FIXIT_XML_PARSER.parse(body);
  } catch {
    throw fixitListingFailure(`source inventory XML could not be parsed: ${url}`, failureStage, 'xml_parse_error');
  }
  return document;
}

function requireXmlRoot(document, expectedRoot, url, failureStage) {
  const rootNames = Object.keys(document || {});
  if (rootNames.length !== 1 || rootNames[0] !== expectedRoot
    || !Object.hasOwn(document, expectedRoot)) {
    throw fixitListingFailure(`source inventory has an unexpected XML root: ${url}`, failureStage, 'unexpected_xml_root');
  }
  return document[expectedRoot];
}

async function fetchXmlDocument(url, expectedRoot, fetchImpl, failureStage) {
  return requireXmlRoot(await fetchXml(url, fetchImpl, failureStage), expectedRoot, url, failureStage);
}

async function confirmsGermanCareersEmpty(sourceOrigin, fetchImpl) {
  const url = new URL('/karriere', sourceOrigin).href;
  const result = await fetchImpl(url, {
    accept: 'text/html',
    captureHeaders: ['content-length', 'content-encoding'],
    retries: 2,
  });
  const body = assertFetchSucceeded(result, url, 'german_careers_fetch');
  if (result.url && result.url !== url) return false;
  // The employer renders the explicit empty message as the only child of
  // its vacancy widget. Text in the surrounding page proves nothing.
  const widgets = scanMarkupStartTags(body, 'div').filter(({ raw }) => readAttr(raw, 'id') === 'fixitjobs');
  if (widgets.length !== 1) return false;
  return /^\s*<span>\s*Im Moment gibt es keine Stellenausschreibungen\.\s*<\/span>\s*<\/div>/i.test(body.slice(widgets[0].end));
}

function asXmlEntries(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function requiredXmlLoc(entry, context, failureStage) {
  const raw = typeof entry?.loc === 'string' ? entry.loc.trim() : '';
  if (!raw) throw fixitListingFailure(`source inventory entry has no loc: ${context}`, failureStage, 'invalid_entry');
  try {
    return new URL(raw);
  } catch {
    throw fixitListingFailure(`source inventory entry has an invalid loc: ${context}`, failureStage, 'invalid_entry');
  }
}

function localeFromRobotsSitemap(rawUrl, sourceOrigin) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.origin !== sourceOrigin || url.search || url.hash
    || url.username || url.password) return null;
  if (url.pathname === '/sitemap.xml') return 'de';
  const match = /^\/(fr|en|it)\/sitemap\.xml$/u.exec(url.pathname);
  return match?.[1] || null;
}

function sourceOriginFromSpec(spec) {
  const seeds = Array.isArray(spec?.seedUrls) ? spec.seedUrls : [];
  if (seeds.length !== 1) throw fixitListingFailure('crawler spec must name one stable sitemap root', 'crawler_spec', 'invalid_spec');
  let url;
  try {
    url = new URL(seeds[0]);
  } catch {
    throw fixitListingFailure('crawler spec sitemap root is not a valid URL', 'crawler_spec', 'invalid_spec');
  }
  if (url.protocol !== 'https:' || !isTrustedDomain(url.href)
    || url.pathname !== '/sitemap.xml' || url.search || url.hash
    || url.username || url.password) {
    throw fixitListingFailure('crawler spec sitemap root is outside the reviewed Fixit source route', 'crawler_spec', 'invalid_spec');
  }
  return url.origin;
}

function parseDeclaredSitemapUrls(robotsBody, sourceOrigin) {
  const directiveLines = String(robotsBody).split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => /^sitemap\s*:/iu.test(line));
  if (!directiveLines.length) throw fixitListingFailure('robots.txt declares no sitemap inventory', 'robots_inventory', 'invalid_declaration');
  const byLocale = new Map();
  for (const line of directiveLines) {
    const match = /^sitemap\s*:\s*(\S+)\s*$/iu.exec(line);
    if (!match) throw fixitListingFailure('robots.txt contains a malformed sitemap directive', 'robots_inventory', 'invalid_declaration');
    const locale = localeFromRobotsSitemap(match[1], sourceOrigin);
    if (!locale || !SITEMAP_LOCALES.includes(locale)) {
      throw fixitListingFailure(`robots.txt declares an unknown locale sitemap: ${match[1]}`, 'robots_inventory', 'unknown_locale');
    }
    if (byLocale.has(locale)) throw fixitListingFailure(`robots.txt duplicates the ${locale} sitemap`, 'robots_inventory', 'duplicate_locale');
    byLocale.set(locale, match[1]);
  }
  if (byLocale.size !== SITEMAP_LOCALES.length
    || SITEMAP_LOCALES.some((locale) => !byLocale.has(locale))) {
    throw fixitListingFailure('robots.txt does not declare the complete four-locale sitemap set', 'robots_inventory', 'incomplete_locale_set');
  }
  return byLocale;
}

function parseSitemapIndex(index, indexUrl, sourceOrigin) {
  const entries = asXmlEntries(index.sitemap);
  if (!entries.length) throw fixitListingFailure(`locale sitemap index is empty: ${indexUrl}`, 'locale_index', 'empty_partition');
  const partitions = new Map();
  const childUrls = new Set();
  for (const entry of entries) {
    const child = requiredXmlLoc(entry, indexUrl, 'locale_index');
    if (child.protocol !== 'https:' || child.origin !== sourceOrigin
      || child.pathname !== new URL(indexUrl).pathname || child.hash
      || child.username || child.password) {
      throw fixitListingFailure(`locale sitemap index contains an off-route child: ${indexUrl}`, 'locale_index', 'out_of_route');
    }
    const values = [...child.searchParams.entries()];
    const partition = child.searchParams.get('sitemap');
    const hash = child.searchParams.get('cHash');
    if (values.length !== 2 || child.searchParams.getAll('sitemap').length !== 1
      || child.searchParams.getAll('cHash').length !== 1 || !hash
      || values.some(([key]) => !['sitemap', 'cHash'].includes(key))) {
      throw fixitListingFailure(`locale sitemap child URL has unexpected query parameters: ${indexUrl}`, 'locale_index', 'invalid_query');
    }
    if (!KNOWN_SITEMAP_PARTITIONS.has(partition)) {
      throw fixitListingFailure(`locale sitemap index contains an unknown child partition: ${String(partition)}`, 'locale_index', 'unknown_partition');
    }
    if (childUrls.has(child.href) || partitions.has(partition)) {
      throw fixitListingFailure(`locale sitemap index duplicates a child partition: ${partition}`, 'locale_index', 'duplicate_partition');
    }
    childUrls.add(child.href);
    partitions.set(partition, child.href);
  }
  if (!partitions.has('pages')) {
    throw fixitListingFailure(`locale sitemap index has no pages partition: ${indexUrl}`, 'locale_index', 'missing_partition');
  }
  return partitions;
}

function sourcePageLocs(urlset, locale, sourceOrigin, context) {
  const entries = asXmlEntries(urlset.url);
  if (!entries.length) throw fixitListingFailure(`source pages partition is empty: ${context}`, 'pages_partition', 'empty_partition');
  const urls = [];
  const seen = new Set();
  for (const entry of entries) {
    const url = requiredXmlLoc(entry, context, 'pages_partition');
    const localePrefix = /^\/([a-z]{2})(?:\/|$)/iu.exec(url.pathname)?.[1];
    const inLocale = locale === 'de'
      ? !localePrefix
      : url.pathname === `/${locale}` || url.pathname.startsWith(`/${locale}/`);
    if (url.protocol !== 'https:' || url.origin !== sourceOrigin || url.search || url.hash
      || url.username || url.password || !inLocale) {
      throw fixitListingFailure(`source pages partition contains a URL outside ${locale}: ${context}`, 'pages_partition', 'out_of_route');
    }
    if (!seen.has(url.href)) {
      seen.add(url.href);
      urls.push(url.href);
    }
  }
  return urls;
}

function validateFixitDetailLocs(urlset, sourceOrigin, detailTemplate, context) {
  const entries = asXmlEntries(urlset.url);
  if (!entries.length) throw fixitListingFailure(`Fixit jobs partition is empty: ${context}`, 'jobs_partition', 'empty_partition');
  const templateRx = templateToRegex(detailTemplate);
  const urls = [];
  const seen = new Set();
  for (const entry of entries) {
    const url = requiredXmlLoc(entry, context, 'jobs_partition');
    if (url.protocol !== 'https:' || url.origin !== sourceOrigin || url.search || url.hash
      || url.username || url.password || !templateRx.test(url.pathname)) {
      throw fixitListingFailure(`Fixit jobs partition contains a URL outside the reviewed detail routes: ${context}`, 'jobs_partition', 'out_of_route');
    }
    if (seen.has(url.href)) throw fixitListingFailure(`Fixit jobs partition duplicates a URL: ${context}`, 'jobs_partition', 'duplicate_entry');
    seen.add(url.href);
    urls.push(url.href);
  }
  return urls;
}

/**
 * Build a complete Fixit vacancy census from locale indexes declared by the
 * employer's robots.txt. Sitemap locations and cHash values are read from the
 * source each run; individual vacancy identifiers are never stored.
 * @param {{ spec?: { seedUrls: string[], detailTemplate?: string | string[] }, fetchImpl?: typeof politeFetch }} [options]
 * @returns {Promise<{ urls: string[], localeCounts: Record<string, number> }>}
 */
export async function discoverFixitChSitemapSnapshot({
  spec = loadSpec(FIXIT_CH_KEY),
  fetchImpl = politeFetch,
} = {}) {
  if (!spec.detailTemplate) throw fixitListingFailure('crawler spec has no reviewed Fixit detail route template', 'crawler_spec', 'invalid_spec');
  const sourceOrigin = sourceOriginFromSpec(spec);
  const robotsUrl = new URL('/robots.txt', sourceOrigin).href;
  const robots = await fetchImpl(robotsUrl, {
    accept: 'text/plain,application/octet-stream;q=0.9',
    captureHeaders: ['content-length', 'content-encoding'],
    retries: 2,
  });
  const sitemapRoots = parseDeclaredSitemapUrls(
    assertFetchSucceeded(robots, robotsUrl, 'robots_fetch'),
    sourceOrigin,
  );
  const allUrls = [];
  const allSeen = new Set();
  const localeCounts = {};
  for (const locale of SITEMAP_LOCALES) {
    const indexUrl = sitemapRoots.get(locale);
    const document = await fetchXml(indexUrl, fetchImpl, 'locale_index');
    if (locale === 'de' && Object.hasOwn(document, 'urlset')) {
      const pages = requireXmlRoot(document, 'urlset', indexUrl, 'locale_index');
      const urls = sourcePageLocs(pages, locale, sourceOrigin, indexUrl);
      if (urls.every((url) => new URL(url).pathname.startsWith('/produkt/'))
        && await confirmsGermanCareersEmpty(sourceOrigin, fetchImpl)) {
        localeCounts[locale] = 0;
        continue;
      }
    }
    const index = requireXmlRoot(document, 'sitemapindex', indexUrl, 'locale_index');
    const partitions = parseSitemapIndex(index, indexUrl, sourceOrigin);
    const pagesUrl = partitions.get('pages');
    const pages = await fetchXmlDocument(pagesUrl, 'urlset', fetchImpl, 'pages_partition');
    sourcePageLocs(pages, locale, sourceOrigin, pagesUrl);

    const jobsUrl = partitions.get('fixitjobs');
    if (!jobsUrl) {
      if (locale === 'fr' || (locale === 'de' && !await confirmsGermanCareersEmpty(sourceOrigin, fetchImpl))) {
        throw fixitListingFailure(`required ${locale} Fixit jobs partition is missing: ${indexUrl}`, 'locale_index', 'missing_partition');
      }
      localeCounts[locale] = 0;
      continue;
    }
    if (locale === 'en' || locale === 'it') {
      throw fixitListingFailure(`unexpected ${locale} Fixit jobs partition appears in the locale index`, 'locale_index', 'unexpected_partition');
    }
    const jobs = await fetchXmlDocument(jobsUrl, 'urlset', fetchImpl, 'jobs_partition');
    const urls = validateFixitDetailLocs(jobs, sourceOrigin, spec.detailTemplate, jobsUrl);
    localeCounts[locale] = urls.length;
    for (const url of urls) {
      if (allSeen.has(url)) throw fixitListingFailure(`Fixit jobs URL appears in more than one locale partition: ${url}`, 'jobs_partition', 'duplicate_entry');
      allSeen.add(url);
      allUrls.push(url);
    }
  }
  return { urls: allUrls, localeCounts };
}

function canonicalCensusUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl || '').trim());
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return '';
    return url.href;
  } catch {
    return '';
  }
}

function assertExactUrlSet(expectedUrls, rows, failureStage) {
  const expected = new Set(expectedUrls.map(canonicalCensusUrl));
  const actualUrls = (Array.isArray(rows) ? rows : []).map((row) => canonicalCensusUrl(row?.url));
  const actual = new Set(actualUrls);
  if (expected.size !== expectedUrls.length || actual.size !== actualUrls.length
    || actual.size !== expected.size
    || [...expected].some((url) => !url || !actual.has(url))) {
    throw fixitListingFailure(
      `${failureStage} did not preserve the exact source sitemap URL set (${actual.size}/${expected.size})`,
      failureStage,
      'census_mismatch',
      expected.size,
    );
  }
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Fixit AG.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isFixitChJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === FIXIT_CH_KEY ||
    key.startsWith('fixit-ch-') ||
    company.includes('fixit ag') ||
    url.includes('fixit.ch')
  );
}

/**
 * Validate that a URL belongs to Fixit AG's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'fixit.ch' || host.endsWith('.fixit.ch');
  } catch {
    return false;
  }
}

/* ── Category Detection ────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(ingegner|engineer|entwickl)/.test(t)) return 'Ingegneria';
  if (/\b(techni|tecnic|mecanic|elektr|install)/.test(t)) return 'Tecnica';
  if (/\b(admin|segret|contab|buchhalt|account)/.test(t)) return 'Amministrazione';
  if (/\b(vendita|sales|verkauf|commerce)/.test(t)) return 'Commerciale';
  if (/\b(logist|magazz|lager|warehouse)/.test(t)) return 'Logistica';
  if (/\b(produz|operat|operator|manufactur)/.test(t)) return 'Produzione';
  if (/\b(qualit|qa|qc|quality)/.test(t)) return 'Qualità';
  if (/\b(it|software|develop|programm)/.test(t)) return 'IT';
  if (/\b(hr|human|risorse|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(market|kommunik|comunicaz)/.test(t)) return 'Marketing';
  if (/\b(finanz|finance|financ)/.test(t)) return 'Finanza';
  if (/\b(legal|giurid|recht)/.test(t)) return 'Legale';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(text = '') {
  const t = normalize(text);
  if (/\b(part.?time|teilzeit|tempo parziale|temps partiel)/.test(t)) return 'PART_TIME';
  if (/\b(full.?time|vollzeit|tempo pieno|temps plein)/.test(t)) return 'FULL_TIME';
  return 'OTHER';
}

/* ── Fetcher guidato dalla spec ───────────────────────────────
 * Spec: data/prospector/crawlers/{key}.json — seed, modalita' di estrazione e
 * template degli URL di dettaglio, appresi dalla pagina reale.
 */
async function fetchJobListings() {
  const spec = loadSpec(FIXIT_CH_KEY);
  const snapshot = await discoverFixitChSitemapSnapshot({ spec });
  let listings;
  try {
    listings = await runSpecInProduction({ ...spec, seedUrls: snapshot.urls });
  } catch (error) {
    if (isClassifiedSpecRuntimeError(error)) throw error;
    const failure = fixitListingFailure(
      `runtime detail census failed: ${String(error?.message || error)}`,
      'runtime_census',
      'runtime_error',
      snapshot.urls.length,
    );
    preserveSpecFetchReceipt(failure, error);
    throw failure;
  }
  assertExactUrlSet(snapshot.urls, listings, 'runtime_census');
  return { listings, expectedUrls: snapshot.urls };
}

/**
 * Fetch all Fixit AG jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllFixitChJobs() {
  console.log(`🔍 Fetching Fixit AG jobs`);
  console.log('   Source: robots.txt-declared locale sitemaps\n');

  const { listings, expectedUrls } = await fetchJobListings();
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No job listings returned.');
    throw fixitListingFailure('source sitemap has no Fixit job details to process', 'jobs_partition', 'empty_census', expectedUrls.length);
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  for (const listing of listings) {
    // TODO: Extract fields from each listing.
    // Adapt these field names to match the actual API response.
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) continue;

    const sourceGeographyEvidence = {
      location: listing.location,
      addressLocality: listing.addressLocality,
      addressRegion: listing.addressRegion,
      addressCountry: listing.addressCountry,
      country: listing.country,
      postalCode: listing.postalCode,
      streetAddress: listing.streetAddress,
    };
    const resolvedGeography = resolveSpecRowSwissGeography(listing);
    const geography = resolvedGeography
      && sourceBackedSwissJobAddressFields(sourceGeographyEvidence, resolvedGeography);
    // Required structured-data geography must come from the vacancy source.
    // Missing, foreign or non-specific values are not replaced with an HQ.
    if (!geography) continue;
    const {
      location,
      canton,
      addressLocality,
      addressRegion,
      addressCountry,
      postalCode,
      streetAddress,
    } = geography;
    const descriptionHtml = listing.description || '';
    const descriptionText = stripHtml(descriptionHtml);
    if (!descriptionText) continue;
    // The detail URL is the vacancy identity: falling back to the listing page
    // would give every posting the same `url`, `applyUrl` and `id` hash.
    const rawUrl = String(listing.url || '').trim();
    if (!rawUrl) continue;
    const publicUrl = canonicalizeJobUrl(rawUrl) || rawUrl;
    const employmentType = detectEmploymentType(listing.timeType || title);

    const sourceLang = detectLang(descriptionText || title, 'de');
    const jobSlug = slugify(`${title} ${location} fixit-ch ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `fixit-ch-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: FIXIT_CH_COMPANY_NAME,
      companyKey: FIXIT_CH_KEY,
      companyDomain: FIXIT_CH_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'Fixit AG Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      // Prospected runtime rows retain the selected structured candidate;
      // other ATS tiers use the same fields when their client exposes them.
      addressLocality: normalizeSpace(addressLocality || location.split(/[,;/|]/)[0]),
      addressRegion: normalizeSpace(addressRegion || canton),
      addressCountry: normalizeSpace(addressCountry || 'CH'),
      country: normalizeSpace(addressCountry || 'CH'),
      ...(postalCode ? { postalCode: normalizeSpace(postalCode) } : {}),
      ...(streetAddress ? { streetAddress: normalizeSpace(streetAddress) } : {}),
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME'
        ? 'part-time'
        : employmentType === 'FULL_TIME' ? 'full-time' : 'other',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Altro', // TODO: Set appropriate sector
      currency: 'CHF',
      featured: false,
      // Keep publication evidence separate from observation/creation aliases.
      ...mergeSourcePostingDates({}, listing),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  console.log(`\n📋 Total Fixit AG jobs discovered: ${jobs.length}`);
  assertExactUrlSet(expectedUrls, jobs, 'parser_output');
  return copySpecFetchMetadata(jobs, listings || []);
}
