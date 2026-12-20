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
import { politeFetch } from './prospector/polite-fetch.mjs';
import {
  copySpecFetchMetadata,
  loadSpec,
  runSpecInProduction,
  templateToRegex,
} from './prospector/spec-crawler.mjs';
import {
  resolveSourceBackedSwissGeography,
  sourceBackedSwissJobAddressFields,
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

function fixitListingFailure(message, discoveredCount) {
  const failure = new Error(`[prospector:${FIXIT_CH_KEY}] ${message}`);
  Object.assign(failure, { specListingFailure: true });
  if (Number.isInteger(discoveredCount)) {
    Object.assign(failure, { specDiscoveredCount: discoveredCount });
  }
  return failure;
}

function assertFetchSucceeded(result, url) {
  if (!result?.ok || result.status !== 200 || result.blockedByRobots || result.policyBlocked) {
    throw fixitListingFailure(
      `source inventory fetch failed (${result?.status ?? 'no response'}): ${url}`,
    );
  }
  const body = typeof result.body === 'string' ? result.body : '';
  if (!body.trim()) throw fixitListingFailure(`source inventory response was empty: ${url}`);
  const declaredBytes = Number(result.headers?.['content-length']);
  const encoding = String(result.headers?.['content-encoding'] || '').trim().toLowerCase();
  if (Number.isInteger(declaredBytes) && declaredBytes > 0 && !encoding
    && Buffer.byteLength(body) !== declaredBytes) {
    throw fixitListingFailure(`source inventory response was truncated: ${url}`);
  }
  return body;
}

async function fetchXmlDocument(url, expectedRoot, fetchImpl) {
  const result = await fetchImpl(url, {
    accept: 'application/xml,text/xml,application/xhtml+xml;q=0.9',
    captureHeaders: ['content-length', 'content-encoding'],
    retries: 2,
  });
  const body = assertFetchSucceeded(result, url);
  const validation = XMLValidator.validate(body);
  if (validation !== true) throw fixitListingFailure(`source inventory XML is malformed: ${url}`);
  let document;
  try {
    document = FIXIT_XML_PARSER.parse(body);
  } catch {
    throw fixitListingFailure(`source inventory XML could not be parsed: ${url}`);
  }
  const rootNames = Object.keys(document || {});
  if (rootNames.length !== 1 || rootNames[0] !== expectedRoot || !document[expectedRoot]) {
    throw fixitListingFailure(`source inventory has an unexpected XML root: ${url}`);
  }
  return document[expectedRoot];
}

function asXmlEntries(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function requiredXmlLoc(entry, context) {
  const raw = typeof entry?.loc === 'string' ? entry.loc.trim() : '';
  if (!raw) throw fixitListingFailure(`source inventory entry has no loc: ${context}`);
  try {
    return new URL(raw);
  } catch {
    throw fixitListingFailure(`source inventory entry has an invalid loc: ${context}`);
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
  if (seeds.length !== 1) throw fixitListingFailure('crawler spec must name one stable sitemap root');
  let url;
  try {
    url = new URL(seeds[0]);
  } catch {
    throw fixitListingFailure('crawler spec sitemap root is not a valid URL');
  }
  if (url.protocol !== 'https:' || !isTrustedDomain(url.href)
    || url.pathname !== '/sitemap.xml' || url.search || url.hash
    || url.username || url.password) {
    throw fixitListingFailure('crawler spec sitemap root is outside the reviewed Fixit source route');
  }
  return url.origin;
}

function parseDeclaredSitemapUrls(robotsBody, sourceOrigin) {
  const directiveLines = String(robotsBody).split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => /^sitemap\s*:/iu.test(line));
  if (!directiveLines.length) throw fixitListingFailure('robots.txt declares no sitemap inventory');
  const byLocale = new Map();
  for (const line of directiveLines) {
    const match = /^sitemap\s*:\s*(\S+)\s*$/iu.exec(line);
    if (!match) throw fixitListingFailure('robots.txt contains a malformed sitemap directive');
    const locale = localeFromRobotsSitemap(match[1], sourceOrigin);
    if (!locale || !SITEMAP_LOCALES.includes(locale)) {
      throw fixitListingFailure(`robots.txt declares an unknown locale sitemap: ${match[1]}`);
    }
    if (byLocale.has(locale)) throw fixitListingFailure(`robots.txt duplicates the ${locale} sitemap`);
    byLocale.set(locale, match[1]);
  }
  if (byLocale.size !== SITEMAP_LOCALES.length
    || SITEMAP_LOCALES.some((locale) => !byLocale.has(locale))) {
    throw fixitListingFailure('robots.txt does not declare the complete four-locale sitemap set');
  }
  return byLocale;
}

function parseSitemapIndex(index, indexUrl, sourceOrigin) {
  const entries = asXmlEntries(index.sitemap);
  if (!entries.length) throw fixitListingFailure(`locale sitemap index is empty: ${indexUrl}`);
  const partitions = new Map();
  const childUrls = new Set();
  for (const entry of entries) {
    const child = requiredXmlLoc(entry, indexUrl);
    if (child.protocol !== 'https:' || child.origin !== sourceOrigin
      || child.pathname !== new URL(indexUrl).pathname || child.hash
      || child.username || child.password) {
      throw fixitListingFailure(`locale sitemap index contains an off-route child: ${indexUrl}`);
    }
    const values = [...child.searchParams.entries()];
    const partition = child.searchParams.get('sitemap');
    const hash = child.searchParams.get('cHash');
    if (values.length !== 2 || child.searchParams.getAll('sitemap').length !== 1
      || child.searchParams.getAll('cHash').length !== 1 || !hash
      || values.some(([key]) => !['sitemap', 'cHash'].includes(key))) {
      throw fixitListingFailure(`locale sitemap child URL has unexpected query parameters: ${indexUrl}`);
    }
    if (!KNOWN_SITEMAP_PARTITIONS.has(partition)) {
      throw fixitListingFailure(`locale sitemap index contains an unknown child partition: ${String(partition)}`);
    }
    if (childUrls.has(child.href) || partitions.has(partition)) {
      throw fixitListingFailure(`locale sitemap index duplicates a child partition: ${partition}`);
    }
    childUrls.add(child.href);
    partitions.set(partition, child.href);
  }
  if (!partitions.has('pages')) {
    throw fixitListingFailure(`locale sitemap index has no pages partition: ${indexUrl}`);
  }
  return partitions;
}

function sourcePageLocs(urlset, locale, sourceOrigin, context) {
  const entries = asXmlEntries(urlset.url);
  if (!entries.length) throw fixitListingFailure(`source pages partition is empty: ${context}`);
  const urls = [];
  const seen = new Set();
  for (const entry of entries) {
    const url = requiredXmlLoc(entry, context);
    const localePrefix = /^\/([a-z]{2})(?:\/|$)/iu.exec(url.pathname)?.[1];
    const inLocale = locale === 'de'
      ? !localePrefix
      : url.pathname === `/${locale}` || url.pathname.startsWith(`/${locale}/`);
    if (url.protocol !== 'https:' || url.origin !== sourceOrigin || url.search || url.hash
      || url.username || url.password || !inLocale) {
      throw fixitListingFailure(`source pages partition contains a URL outside ${locale}: ${context}`);
    }
    if (seen.has(url.href)) throw fixitListingFailure(`source pages partition duplicates a URL: ${context}`);
    seen.add(url.href);
    urls.push(url.href);
  }
  return urls;
}

function validateFixitDetailLocs(urlset, sourceOrigin, detailTemplate, context) {
  const entries = asXmlEntries(urlset.url);
  if (!entries.length) throw fixitListingFailure(`Fixit jobs partition is empty: ${context}`);
  const templateRx = templateToRegex(detailTemplate);
  const urls = [];
  const seen = new Set();
  for (const entry of entries) {
    const url = requiredXmlLoc(entry, context);
    if (url.protocol !== 'https:' || url.origin !== sourceOrigin || url.search || url.hash
      || url.username || url.password || !templateRx.test(url.pathname)) {
      throw fixitListingFailure(`Fixit jobs partition contains a URL outside the reviewed detail routes: ${context}`);
    }
    if (seen.has(url.href)) throw fixitListingFailure(`Fixit jobs partition duplicates a URL: ${context}`);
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
  if (!spec.detailTemplate) throw fixitListingFailure('crawler spec has no reviewed Fixit detail route template');
  const sourceOrigin = sourceOriginFromSpec(spec);
  const robotsUrl = new URL('/robots.txt', sourceOrigin).href;
  const robots = await fetchImpl(robotsUrl, {
    accept: 'text/plain,application/octet-stream;q=0.9',
    captureHeaders: ['content-length', 'content-encoding'],
    retries: 2,
  });
  const sitemapRoots = parseDeclaredSitemapUrls(assertFetchSucceeded(robots, robotsUrl), sourceOrigin);
  const allUrls = [];
  const allSeen = new Set();
  const localeCounts = {};
  for (const locale of SITEMAP_LOCALES) {
    const indexUrl = sitemapRoots.get(locale);
    const index = await fetchXmlDocument(indexUrl, 'sitemapindex', fetchImpl);
    const partitions = parseSitemapIndex(index, indexUrl, sourceOrigin);
    const pagesUrl = partitions.get('pages');
    const pages = await fetchXmlDocument(pagesUrl, 'urlset', fetchImpl);
    sourcePageLocs(pages, locale, sourceOrigin, pagesUrl);

    const jobsUrl = partitions.get('fixitjobs');
    if (!jobsUrl) {
      if (locale === 'de' || locale === 'fr') {
        throw fixitListingFailure(`required ${locale} Fixit jobs partition is missing: ${indexUrl}`);
      }
      localeCounts[locale] = 0;
      continue;
    }
    if (locale === 'en' || locale === 'it') {
      throw fixitListingFailure(`unexpected ${locale} Fixit jobs partition appears in the locale index`);
    }
    const jobs = await fetchXmlDocument(jobsUrl, 'urlset', fetchImpl);
    const urls = validateFixitDetailLocs(jobs, sourceOrigin, spec.detailTemplate, jobsUrl);
    localeCounts[locale] = urls.length;
    for (const url of urls) {
      if (allSeen.has(url)) throw fixitListingFailure(`Fixit jobs URL appears in more than one locale partition: ${url}`);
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

function assertExactUrlSet(expectedUrls, rows, stage) {
  const expected = new Set(expectedUrls.map(canonicalCensusUrl));
  const actualUrls = (Array.isArray(rows) ? rows : []).map((row) => canonicalCensusUrl(row?.url));
  const actual = new Set(actualUrls);
  if (expected.size !== expectedUrls.length || actual.size !== actualUrls.length
    || actual.size !== expected.size
    || [...expected].some((url) => !url || !actual.has(url))) {
    throw fixitListingFailure(
      `${stage} did not preserve the exact source sitemap URL set (${actual.size}/${expected.size})`,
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
    throw fixitListingFailure(
      `runtime detail census failed: ${String(error?.message || error)}`,
      snapshot.urls.length,
    );
  }
  assertExactUrlSet(snapshot.urls, listings, 'runtime output');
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
    throw fixitListingFailure('source sitemap has no Fixit job details to process', expectedUrls.length);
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
    const resolvedGeography = resolveSourceBackedSwissGeography(listing);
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
  assertExactUrlSet(expectedUrls, jobs, 'Fixit parser output');
  return copySpecFetchMetadata(jobs, listings || []);
}
