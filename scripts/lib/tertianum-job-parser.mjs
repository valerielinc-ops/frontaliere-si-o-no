#!/usr/bin/env node
import { settleVacancyLocations, VacancyLocationError } from './vacancy-location-exclusion.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { successFactorsPostingDateFields } from './ats-clients/successfactors-client.mjs';
/**
 * Tertianum job parser — SuccessFactors CSB (tile-search variant).
 *
 * Public career site: https://jobs.tertianum.ch (SuccessFactors Career Site
 * Builder, tile-search flavor — different from the classic html-jobreq layout
 * used by ZURZACH Care). Tertianum is one of the largest Swiss premium senior
 * living and care operators (~30 residences across DE-CH + Suisse romande).
 *
 * Crawl strategy:
 *
 *   1. GET https://jobs.tertianum.ch/sitemap.xml → returns 200+ `<loc>` entries
 *      of the form `https://jobs.tertianum.ch/job/{City}-{Slug}-{REG}-{PLZ}/{jobId}/`.
 *      We treat the sitemap as the source of truth because the `/search/` page
 *      is a SuccessFactors widget-loader SPA — its job tiles are XHR-loaded and
 *      not reachable via plain HTTP.
 *
 *   2. For each URL, GET the detail page. SF CSB renders the JobPosting
 *      microdata server-side inside a `<div class="jobDisplayShell"
 *      itemscope itemtype="http://schema.org/JobPosting">` wrapper. Title is
 *      in `<meta property="og:title">`, description body in
 *      `<div class="joblayouttoken displayDTM">` (containing the full HTML
 *      of the job posting). Date is in `<meta itemprop="datePosted">`.
 *
 *   3. The route embeds a locality/title delimiter, route region and postal
 *      code. We bind the delimiter to the exact detail title and validate the
 *      locality/canton/postal tuple against Swiss locality data; ambiguous
 *      records abort the snapshot rather than receiving a generic address.
 *
 * Locale handling: detail pages preserve the source language in `xml:lang`
 * attributes inside the description block (`fr-FR`, `de-DE`, `it-IT`).
 *
 * All parsed jobs ship with `needsRetranslation: true` so the shared AI
 * localization step fills the remaining 3 locales.
 *
 * Implements the 4 exports required by the standard crawler template.
 */
import { createHash } from 'node:crypto';
import { decode as decodeXmlEntities } from 'html-entities';
import SWISS_LOCALITY_POSTAL_CODES from '../../data/swiss-locality-postal-codes.json' with { type: 'json' };
import SWISS_POSTAL_CODE_INDEX from '../../data/swiss-postal-code-index.json' with { type: 'json' };
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripScriptsAndStyles } from './crawler-template.mjs';
import { resolveVacancyCanton } from './vacancy-canton.mjs';
import { officialLocalityPostalCode, resolveSwissLocalityCanton } from './swiss-locality-directory.mjs';
import { readAllAttr, readAttr, readMetaContent, readTagByAttr } from './html-attr.mjs';
import {
  fetchHtml,
  decodeEntities,
  normalizeSpace,
  htmlToText,
  detectHealthcareCategory,
  detectHealthcareExperienceLevel,
  detectHealthcareEmploymentType,
} from './hospital-custom-html-helpers.mjs';

export const TERTIANUM_KEY = 'tertianum';
export const TERTIANUM_COMPANY_NAME = 'Tertianum';
export const TERTIANUM_COMPANY_DOMAIN = 'tertianum.ch';
const BASE_URL = 'https://jobs.tertianum.ch';
const SITEMAP_URL = `${BASE_URL}/sitemap.xml`;
const DETAIL_DELAY_MS = 220;

function normalize(s = '') {
  return String(s || '').trim().toLowerCase();
}

/* ── Sitemap walker ───────────────────────────────────────── */

export function parseTertianumSitemap(xml = '') {
  if (!xml) return [];
  const out = [];
  const re = /<loc>\s*(https?:\/\/jobs\.tertianum\.ch\/job\/[^<\s]+)\s*<\/loc>/gi;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const url = decodeXmlEntities(m[1], { level: 'xml', scope: 'strict' });
    const route = parseTertianumRoute(url);
    if (!route) throw new Error('Tertianum sitemap contains an unidentifiable job route');
    out.push({ url, jobId: route.jobId });
  }
  return out;
}

/* ── Source-bound URL parser — locality, canton and postal ─ */

const SWISS_CANTONS = new Set([
  'AG', 'AI', 'AR', 'BE', 'BL', 'BS', 'FR', 'GE', 'GL', 'GR', 'JU', 'LU',
  'NE', 'NW', 'OW', 'SG', 'SH', 'SO', 'SZ', 'TG', 'TI', 'UR', 'VD', 'VS',
  'ZG', 'ZH',
]);

function normalizeLocationKey(value = '') {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeTitleSlug(value = '') {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

const LOCALITY_ALIAS_KEYS = new Map([
  ['st imier', 'saint imier'],
]);

const routeRegionCanton = new Map(
  [...SWISS_CANTONS].map((code) => [code.toLowerCase(), code]),
);
for (const [label, code] of [
  ['bern', 'BE'],
  ['zuri', 'ZH'],
  ['st_', 'SG'],
  ['luze', 'LU'],
  ['vala', 'VS'],
  ['grau', 'GR'],
]) {
  routeRegionCanton.set(label, code);
}
const NON_UNIQUE_ROUTE_REGION_LABELS = new Set(['base']);

const localityPostalsByKey = new Map();
const localityNameByKey = new Map();
for (const [canton, localities] of Object.entries(SWISS_LOCALITY_POSTAL_CODES.cantons || {})) {
  for (const [locality, rawPostalCode] of Object.entries(localities || {})) {
    const postalCode = String(rawPostalCode || '').trim();
    if (!/^\d{4}$/.test(postalCode)) continue;
    const disambiguatedLocality = locality.match(/^(.+?)\s*\(([A-Z]{2})\)$/);
    const localityKeys = [normalizeLocationKey(locality)];
    if (disambiguatedLocality) localityKeys.push(normalizeLocationKey(disambiguatedLocality[1]));
    for (const localityKey of localityKeys) {
      if (!localityKey) continue;
      if (!localityPostalsByKey.has(localityKey)) localityPostalsByKey.set(localityKey, new Map());
      const byPostal = localityPostalsByKey.get(localityKey);
      if (!byPostal.has(postalCode)) byPostal.set(postalCode, new Set());
      byPostal.get(postalCode).add(canton);
      if (!localityNameByKey.has(localityKey)) {
        localityNameByKey.set(localityKey, disambiguatedLocality?.[1] || locality);
      }
    }

  }
}

// Exact postal pairs absent from the representative locality index.
// 6005 is shared by Luzern and St. Niklausen LU in the official directory,
// so it cannot be recovered from the unique postal-code index either.
for (const [locality, postalCode, canton] of [
  ['Bern', '3000', 'BE'],
  ['Zürich', '8053', 'ZH'],
  ['Luzern', '6005', 'LU'],
]) {
  const postals = localityPostalsByKey.get(normalizeLocationKey(locality));
  if (postals) postals.set(postalCode, new Set([...(postals.get(postalCode) || []), canton]));
}

function parseTertianumRoute(url = '') {
  try {
    const rawUrl = String(url || '');
    if (/[\\\u0000-\u001f\u007f]/.test(rawUrl)) return null;
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' || parsed.origin !== BASE_URL || parsed.username || parsed.password) return null;
    if (parsed.search || parsed.hash) return null;
    // URL() normalizes dot segments and encoded separators. Inspect the raw
    // path first so normalization cannot change which source posting is read.
    const rawPathMatch = /^https:\/\/jobs\.tertianum\.ch(\/[^?#]*)$/i.exec(rawUrl);
    const route = rawPathMatch?.[1].match(/^\/job\/([^/]+)\/(\d{6,})\/?$/);
    if (!route) return null;
    const decodedSlug = decodeURIComponent(route[1]);
    if (/[\/\\%\u0000-\u001f\u007f]/.test(decodedSlug)) return null;
    return { slug: decodedSlug, jobId: route[2] };
  } catch {
    return null;
  }
}

function routeCantonForLabel(rawLabel = '') {
  const label = String(rawLabel || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  if (routeRegionCanton.has(label)) return { recognized: true, canton: routeRegionCanton.get(label) };
  if (NON_UNIQUE_ROUTE_REGION_LABELS.has(label)) return { recognized: true, canton: '' };
  return { recognized: false, canton: '' };
}

function canonicalRouteCity(rawCity = '') {
  const decoded = String(rawCity || '').replace(/_(?=-)/g, '').replace(/_/g, ' ').trim();
  const key = normalizeLocationKey(decoded);
  const lookupKey = LOCALITY_ALIAS_KEYS.get(key) || key;
  const canonical = localityNameByKey.get(lookupKey);
  if (!lookupKey || !canonical) return null;
  return { city: canonical, lookupKey };
}

function resolveTertianumAddress(city, routeRegion, postalCode, description = '') {
  const region = routeCantonForLabel(routeRegion);
  if (!region.recognized || !/^\d{4}$/.test(postalCode)) return null;
  const normalizedCity = canonicalRouteCity(city);
  if (!normalizedCity) return null;

  const exactPostalCodes = localityPostalsByKey.get(normalizedCity.lookupKey)?.get(postalCode) || new Set();
  // A postal prefix can identify a canton, but it cannot attest that this
  // municipality owns that postal code. Require the exact official pair first.
  const candidates = [...exactPostalCodes].filter((code) => !region.canton || code === region.canton);
  if (exactPostalCodes.size > 0) {
    if (candidates.length !== 1) return null;
    return { city: normalizedCity.city, canton: candidates[0], postalCode };
  }

  // The locality registry deliberately retains one representative postal code
  // for a municipality (Winterthur -> 8400), so it cannot prove all of the
  // municipality's official delivery codes. The companion full postal index
  // stores only unambiguous exact postal-code -> canton/locality pairs. Use it
  // when the route names that same locality and an explicit route canton
  // agrees; never infer from a prefix or let it override contradictory evidence.
  const indexedPair = SWISS_POSTAL_CODE_INDEX?.postalCodes?.[postalCode];
  if (!Array.isArray(indexedPair) || indexedPair.length !== 2) return null;
  const [indexedCanton, indexedCity] = indexedPair;
  if (!region.canton || indexedCanton !== region.canton) return null;
  if (normalizeLocationKey(indexedCity) === normalizedCity.lookupKey) {
    return { city: normalizedCity.city, canton: indexedCanton, postalCode };
  }
  // A route can use the qualifier of the postal locality (e.g. Nendaz).
  // The linked detail must independently name the actual postal locality.
  const qualifiedPlace = indexedCity.match(/^(.+?) \(([^()]+)\)$/u);
  if (qualifiedPlace
      && normalizeLocationKey(qualifiedPlace[2]) === normalizedCity.lookupKey
      && ` ${normalizeLocationKey(description)} `.includes(` ${normalizeLocationKey(qualifiedPlace[1])} `)) {
    return { city: indexedCity, canton: indexedCanton, postalCode };
  }
  return null;
}

function matchTertianumRouteAddress(url, sourceTitle) {
  const route = parseTertianumRoute(url);
  const titleSlug = normalizeTitleSlug(sourceTitle);
  if (!route || !titleSlug) return null;

  const tail = route.slug.match(/-([^-]+)-(\d{4})$/u);
  if (!tail) return null;
  const routeRegion = tail[1];
  const postalCode = tail[2];
  const titleAndCity = route.slug.slice(0, -tail[0].length);

  // City and title can both contain hyphens. Bind the detail title to the
  // complete slug suffix and accept only one possible boundary.
  const matches = [];
  for (let index = titleAndCity.indexOf('-'); index > 0; index = titleAndCity.indexOf('-', index + 1)) {
    const city = titleAndCity.slice(0, index);
    const routeTitle = titleAndCity.slice(index + 1);
    if (normalizeTitleSlug(routeTitle) === titleSlug) matches.push(city);
  }
  if (matches.length !== 1) return null;
  return { city: matches[0], routeRegion, postalCode, jobId: route.jobId };
}

export function parseTertianumUrlMetadata(url = '', sourceTitle = '') {
  const match = matchTertianumRouteAddress(url, sourceTitle);
  if (!match) return null;
  const address = resolveTertianumAddress(match.city, match.routeRegion, match.postalCode);
  if (!address) return null;
  return { ...address, cantonGuess: address.canton, jobId: match.jobId };
}

/* ── Detail page parser ───────────────────────────────────── */

export function parseTertianumDetailPage(html = '') {
  if (!html) return null;
  // Title: prefer og:title
  let title = '';
  const ogt = readMetaContent(html, 'og:title');
  if (ogt) title = decodeEntities(ogt).trim();
  if (!title) {
    const t = stripScriptsAndStyles(html).match(/<title>([^<]+)<\/title>/i);
    if (t) {
      title = decodeEntities(t[1])
        .trim()
        .replace(/\s+\|\s+Tertianum\s*$/i, '')
        .trim();
    }
  }

  // Description: the .joblayouttoken / .displayDTM block carries the full
  // job posting HTML. There are usually 2-3 such blocks (title, body, footer).
  const descBlocks = [];
  const blockRe = /<div class="joblayouttoken[^"]*displayDTM[^"]*"[^>]*>([\s\S]*?)(?=<div class="joblayouttoken|<\/div>\s*<\/div>\s*<\/div>\s*<\/div>)/gi;
  let bm;
  while ((bm = blockRe.exec(html)) !== null) {
    descBlocks.push(bm[1]);
  }
  let descriptionText = htmlToText(descBlocks.join('\n')).trim();

  // Source language — detect from xml:lang attribute inside description block
  let language = '';
  const langMatch = html.match(/xml:lang=["']([a-z]{2})/i);
  if (langMatch) language = langMatch[1].toLowerCase();
  if (!language) {
    const htmlLang = html.match(/<html[^>]+lang=["']([a-z]{2})/i);
    if (htmlLang) language = htmlLang[1].toLowerCase();
  }

  // Only explicit schema.org publication; hiring/start dates are not publication.
  const dpTag = readTagByAttr(html, 'itemprop', 'datePosted');
  const dp = dpTag ? readAttr(dpTag, 'content') : '';
  const postingDates = successFactorsPostingDateFields(dp);

  // Apply URL — SF "Apply Now" widget points at /sfcareer/jobreqcareer or the
  // talentcommunity endpoint. Fall back to canonical URL.
  // The substring constraint lives in JS, not in the attribute regex: baking it
  // into `href=["']([^"']*sfcareer[^"']+)["']` is what let an apostrophe in the
  // URL cut the match short (#6480).
  const hrefs = readAllAttr(html, 'href');
  const applyUrl = hrefs.find((h) => h.includes('sfcareer/jobreqcareer'))
    || hrefs.find((h) => h.includes('talentcommunity/apply'))
    || '';

  return { title, descriptionText, language, ...postingDates, applyUrl };
}

/* ── Factory-style exports ────────────────────────────────── */

export async function fetchAllTertianumJobs() {
  console.log(`🏥 Fetching ${TERTIANUM_COMPANY_NAME} jobs`);
  console.log(`   Source: ${BASE_URL} (SuccessFactors CSB via sitemap)\n`);

  let sitemapXml = '';
  try {
    sitemapXml = await fetchHtml(SITEMAP_URL);
  } catch (err) {
    throw new Error(`Failed to fetch Tertianum sitemap: ${err?.message || err}`);
  }
  const listings = parseTertianumSitemap(sitemapXml);
  if (!listings.length) {
    console.warn('⚠️ No job URLs found in Tertianum sitemap');
    return [];
  }
  console.log(`  📋 Job URLs discovered: ${listings.length}\n`);

  const settled = [];
  for (const listing of listings) {
    let detail;
    try {
      const detailHtml = await fetchHtml(listing.url);
      detail = parseTertianumDetailPage(detailHtml);
    } catch (err) {
      throw new Error(`Tertianum detail snapshot incomplete for job ${listing.jobId}: ${err?.message || err}`);
    }

    const title = (detail?.title || '').trim();
    const match = matchTertianumRouteAddress(listing.url, title);
    if (!match) {
      throw new Error(`Tertianum detail title/locality could not be reconciled for job ${listing.jobId}`);
    }
    const locality = canonicalRouteCity(match.city);
    let urlMeta = resolveTertianumAddress(match.city, match.routeRegion, match.postalCode, detail?.descriptionText);
    if (!urlMeta && locality) {
      let canton;
      try {
        canton = resolveVacancyCanton(locality.city, { fallbackCanton: null, inferCanton: resolveSwissLocalityCanton });
      } catch (error) {
        if (!(error instanceof VacancyLocationError)) throw error;
      }
      const region = routeCantonForLabel(match.routeRegion);
      if (canton && region.recognized && (!region.canton || region.canton === canton)) {
        const postalCode = officialLocalityPostalCode(locality.city, canton);
        console.warn(`CRAWLER_VACANCY_POSTAL_INCONSISTENT crawler=${TERTIANUM_KEY} vacancy=${listing.jobId} location=${JSON.stringify(locality.city)} sourcePostalCode=${match.postalCode}`);
        if (postalCode) urlMeta = { city: locality.city, canton, postalCode };
      }
    }
    if (!urlMeta) {
      settled.push({
        status: 'rejected',
        url: listing.url,
        reason: new VacancyLocationError(listing.jobId, 'unverifiable', { sourceLocation: match.city }),
      });
      await new Promise((resolve) => setTimeout(resolve, DETAIL_DELAY_MS));
      continue;
    }
    const city = urlMeta.city;
    const postalCode = urlMeta.postalCode;
    const canton = urlMeta.canton;

    // The posting's own text, whatever its length. Under 30 distinct words the
    // crawler used to replace it with a paragraph of its own on Tertianum; a
    // posting without text now gets no description and takes the pipeline's
    // thin-source path.
    const description = detail?.descriptionText || '';

    const sourceLang = (detail?.language && /^(de|fr|it|en)$/.test(detail.language))
      ? detail.language
      : detectLang(description || title, 'de');

    const employmentType = detectHealthcareEmploymentType(title);
    const urlHash = createHash('sha1').update(listing.url).digest('hex').slice(0, 12);
    const jobSlug = slugify(`${title} ${TERTIANUM_KEY} ${city}`);
    const applyUrl = detail?.applyUrl
      ? (detail.applyUrl.startsWith('http') ? detail.applyUrl : `${BASE_URL}${detail.applyUrl}`)
      : listing.url;

    const job = {
      id: `${TERTIANUM_KEY}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: TERTIANUM_COMPANY_NAME,
      companyKey: TERTIANUM_KEY,
      companyDomain: TERTIANUM_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      needsRetranslation: true,
      location: city,
      canton,
      url: listing.url,
      source: 'Tertianum Dedicated Parser (SuccessFactors CSB)',
      sourceLang,
      crawledAt: new Date().toISOString(),

      addressLocality: city,
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      postalCode,
      category: detectHealthcareCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectHealthcareExperienceLevel(title),
      sector: 'Sanità / Ospedali',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates({}, detail || {}),
      applyUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };
    settled.push({ status: 'fulfilled', value: job });

    await new Promise((r) => setTimeout(r, DETAIL_DELAY_MS));
  }

  const seen = new Set();
  const deduped = [];
  const { values, locationExclusions, excludedVacancyUrls } = settleVacancyLocations(TERTIANUM_KEY, settled);
  for (const job of values) {
    const k = job.url.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push(job);
  }
  console.log(`\n📋 Total unique ${TERTIANUM_COMPANY_NAME} jobs: ${deduped.length}`);
  return locationExclusions.count ? Object.assign(deduped, { locationExclusions, excludedVacancyUrls }) : deduped;
}

export function isTertianumJob(job) {
  const key = normalize(job?.companyKey || '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');
  if (key === TERTIANUM_KEY) return true;
  if (company.includes('tertianum')) return true;
  if (url.includes('jobs.tertianum.ch') || url.includes('tertianum.ch')) return true;
  return false;
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'jobs.tertianum.ch'
      || host === 'tertianum.ch'
      || host === 'www.tertianum.ch'
      || host.endsWith('.tertianum.ch')
      || host.endsWith('.successfactors.eu')
      || host.endsWith('.successfactors.com');
  } catch {
    return false;
  }
}
