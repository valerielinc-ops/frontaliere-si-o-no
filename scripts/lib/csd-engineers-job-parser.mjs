#!/usr/bin/env node
/**
 * CSD ENGINEERS job parser — Fetcher and job builder.
 *
 * Source: https://jobs.csd.ch/
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllCsdEngineersJobs()  — Fetch and parse all jobs
 *   - isCsdEngineersJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { assertXmlRecordCount, parseCompleteXmlFeed } from './complete-xml-feed.mjs';
import { sourcePostingDateFields, sourcePostingDateCandidatesFields, sourceRssPostingDateFields, withLegacyPostingDay } from './source-posting-date.mjs';
import { detectLang } from './dedicated-crawler-common.mjs';
import { fetchHtml, slugify, stripHtml } from './crawler-template.mjs';
import { jsonLdBlocks } from './prospector/extract.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import {  inferSwissTargetCanton, inferAnyCanton, isTargetSwissLocation  } from './target-swiss-locations.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const CSD_ENGINEERS_KEY = 'csd-engineers';
export const CSD_ENGINEERS_COMPANY_NAME = 'CSD ENGINEERS';
export const CSD_ENGINEERS_COMPANY_DOMAIN = 'csd.ch';

const CAREER_URL = 'https://jobs.csd.ch/';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to CSD ENGINEERS.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isCsdEngineersJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === CSD_ENGINEERS_KEY ||
    key.startsWith('csd-engineers') ||
    company.includes('csd engineers') ||
    url.includes('csd.ch')
  );
}

/**
 * Validate that a URL belongs to CSD ENGINEERS's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'csd.ch' || host.endsWith('.csd.ch');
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

/* ── Swiss location filter ─────────────────────────────────── */

/**
 * CSD has offices across Switzerland (Sion HQ + Lausanne, Zurich, Bern,
 * Chur, etc.). All Swiss jobs are kept (foreign jobs, e.g. Luxembourg,
 * are excluded by the Swiss-location filter).
 */

/* ── RSS + Detail Page Fetch ──────────────────────────────── */

const RSS_URL = 'https://jobs.csd.ch/jobs.rss';
const USER_AGENT = process.env.JOBS_CRAWLER_USER_AGENT
  || 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';

/**
 * Fetch the Teamtailor RSS feed and parse all job items.
 * Returns array of { title, link, pubDate, department, location, remoteStatus }.
 */
async function fetchRssFeed() {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(RSS_URL, {
      signal: controller.signal,
      headers: {
        Accept: 'application/rss+xml, application/xml, text/xml',
        'User-Agent': USER_AGENT,
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from RSS feed`);
    const xml = await res.text();
    const feed = parseCompleteXmlFeed(xml, {
      source: RSS_URL,
      rootPath: ['rss'],
      containerPath: ['rss', 'channel'],
      recordsPath: ['rss', 'channel', 'item'],
      nextLinkPath: ['rss', 'channel', 'atom:link'],
    });

    const items = [];
    const itemRegex = /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/g;
    let match;
    let scannedRecordCount = 0;
    while ((match = itemRegex.exec(xml)) !== null) {
      scannedRecordCount += 1;
      const block = match[1];
      const title = extractTag(block, 'title');
      const link = extractTag(block, 'link');
      if (!normalizeSpace(title) || !normalizeSpace(link)) {
        throw new Error(`${RSS_URL}: malformed item ${scannedRecordCount} is missing title or detail URL`);
      }
      const pubDate = extractTag(block, 'pubDate');

      // Teamtailor uses tt: namespace prefix for custom fields
      const department = extractTag(block, 'tt:department');
      const remoteStatus = extractTag(block, 'remoteStatus');

      // Extract location from tt:locations block
      const locBlock = block.match(/<tt:locations>([\s\S]*?)<\/tt:locations>/s);
      let city = '';
      let country = '';
      let locationName = '';
      let zip = '';
      let street = '';
      if (locBlock) {
        city = extractTag(locBlock[1], 'tt:city');
        country = extractTag(locBlock[1], 'tt:country');
        locationName = extractTag(locBlock[1], 'tt:name');
        zip = extractTag(locBlock[1], 'tt:zip');
        street = extractTag(locBlock[1], 'tt:address');
      }
      if (!country || (!city && !locationName)) {
        throw new Error(`${RSS_URL}: item ${scannedRecordCount} is missing source location evidence`);
      }

      items.push({
        title: normalizeSpace(title),
        link: normalizeSpace(link),
        pubDate: normalizeSpace(pubDate),
        department: normalizeSpace(department),
        city: normalizeSpace(city),
        country: normalizeSpace(country),
        locationName: normalizeSpace(locationName),
        postalCode: normalizeSpace(zip),
        street: normalizeSpace(street),
        remoteStatus: normalizeSpace(remoteStatus),
      });
    }
    assertXmlRecordCount(RSS_URL, feed.records.length, scannedRecordCount);
    return items;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Extract text content from an XML tag, handling CDATA.
 */
function extractTag(block, tag) {
  const cdataRe = new RegExp(`<${tag}><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></${tag}>`, 's');
  const plainRe = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 's');
  const m = block.match(cdataRe) || block.match(plainRe);
  return m ? m[1].trim() : '';
}

function isCsdJobPostingNode(node) {
  const types = Array.isArray(node?.['@type']) ? node['@type'] : [node?.['@type']];
  return types.some((type) => String(type || '').split('/').pop().toLowerCase() === 'jobposting');
}

function identityText(value = '') {
  return String(value || '').toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function canonicalDetailUrl(value = '', baseUrl = '') {
  try {
    const url = new URL(value, baseUrl || undefined);
    url.hash = '';
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    return url.toString();
  } catch {
    return '';
  }
}

function structuredUrlValues(node) {
  const values = [node?.url, node?.sameAs, node?.mainEntityOfPage, node?.['@id']];
  return values.flatMap((value) => {
    const candidates = Array.isArray(value) ? value : [value];
    return candidates.flatMap((candidate) => {
      if (candidate && typeof candidate === 'object') return [candidate.url, candidate['@id']].filter(Boolean);
      return candidate ? [candidate] : [];
    });
  });
}

function selectCsdJobPostingNode(nodes, { url = '', title = '' } = {}, renderedTitle = '') {
  if (nodes.length <= 1) return nodes[0] || null;

  const pageIdentity = canonicalDetailUrl(url);
  if (pageIdentity) {
    const exactUrlMatches = nodes.filter((node) => structuredUrlValues(node)
      .some((value) => canonicalDetailUrl(value, url) === pageIdentity));
    if (exactUrlMatches.length === 1) return exactUrlMatches[0];
    if (exactUrlMatches.length > 1) return null;
  }

  const expectedTitles = new Set([identityText(title), identityText(renderedTitle)].filter(Boolean));
  if (!expectedTitles.size) return null;
  const titleMatches = nodes.filter((node) => expectedTitles.has(identityText(node.title || node.name)));
  return titleMatches.length === 1 ? titleMatches[0] : null;
}

/**
 * Parse a CSD detail page's JobPosting JSON-LD.
 *
 * The live Teamtailor page currently embeds entity-escaped rich HTML and raw
 * line breaks inside the JSON string. jsonLdBlocks owns both repairs and
 * keeps pretty-printed whitespace outside strings valid, so this parser does
 * not need a second, subtly different JSON-LD implementation.
 *
 * @param {{ url?: string, title?: string } | string} expectedDetail
 * @returns {{ city: string, postalCode: string, street: string, description: string, employmentType: string, datePosted: string, postedDate: string, postingDateSource: string } | null}
 */
export function parseCsdDetailPage(html = '', expectedDetail = {}) {
  if (!html || typeof html !== 'string') return null;

  const nodes = jsonLdBlocks(html).filter(isCsdJobPostingNode);
  const expected = typeof expectedDetail === 'string' ? { url: expectedDetail } : expectedDetail || {};
  const renderedTitle = stripHtml(/<h1\b[^>]*>([\s\S]{0,1000}?)<\/h1>/i.exec(html)?.[1] || '');
  const data = selectCsdJobPostingNode(nodes, expected, renderedTitle);
  if (!data) return null;

  const locations = Array.isArray(data.jobLocation) ? data.jobLocation : [data.jobLocation];
  const location = locations.find(Boolean) || {};
  const addresses = Array.isArray(location.address) ? location.address : [location.address];
  const address = addresses.find(Boolean) || {};
  // jsonLdBlocks preserves &lt; and &gt; inside decoded JSON values so that
  // entity-escaped JSON syntax remains parseable. The first pass decodes those
  // entities; the second pass strips the HTML tags they reveal.
  const description = data.description ? stripHtml(stripHtml(data.description)) : '';
  const identities = structuredUrlValues(data);
  const pageIdentity = canonicalDetailUrl(expected.url);
  // A title-only or singleton selection does not establish publication identity.
  const sameVacancy = pageIdentity && identities.length > 0 && identities.every((value) =>
    typeof value === 'string' && canonicalDetailUrl(value, expected.url) === pageIdentity);
  const publication = sourcePostingDateFields(sameVacancy ? data.datePosted : '');

  return {
    city: normalizeSpace(address.addressLocality || ''),
    postalCode: normalizeSpace(address.postalCode || ''),
    street: normalizeSpace(address.streetAddress || ''),
    description: description.length >= 50 ? description : '',
    employmentType: normalizeSpace(data.employmentType || ''),
    ...publication,
  };
}

/**
 * Fetch a detail page and extract structured data from JSON-LD.
 * Returns location/body metadata and the verified publication tuple, or null.
 */
async function fetchDetailPage(url, title = '') {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 15_000;

  // Shared fetchHtml (retry + WAF/Jina rescue) instead of a naked fetch:
  // the single-attempt fetch left ~12 jobs on the "{title} — CSD" placeholder
  // whenever one request hiccuped (audit run 29094286784 residue). Propagate
  // transport and parse failures so a known Swiss listing cannot disappear
  // from a successful subset before the crawler writes its slice.
  const html = await fetchHtml(url, { timeoutMs, headers: { Accept: 'text/html', 'User-Agent': USER_AGENT } });
  return parseCsdDetailPage(html, { url, title });
}

/* ── Main fetch function ──────────────────────────────────── */

/**
 * Fetch all CSD ENGINEERS jobs in Switzerland from the Teamtailor RSS feed.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * Flow:
 *   1. Fetch RSS feed (all jobs globally)
 *   2. Filter for Swiss jobs (location in RSS or detail page)
 *   3. Fetch detail page for each Swiss job (JSON-LD for description)
 *   4. Build ParsedJob objects
 */
export async function fetchAllCsdEngineersJobs() {
  console.log(`🔍 Fetching CSD ENGINEERS jobs`);
  console.log(`   RSS: ${RSS_URL}\n`);

  const rssItems = await fetchRssFeed();
  if (!rssItems || rssItems.length === 0) {
    console.warn('⚠️ No RSS items returned.');
    return [];
  }

  console.log(`  📋 Total RSS items: ${rssItems.length}`);

  // Pre-filter by location from RSS metadata (tt:city, tt:name, tt:department).
  // Keep all Swiss jobs (nationwide); foreign jobs are excluded.
  const swissItems = rssItems.filter((item) => {
    const locationText = `${item.city} ${item.locationName} ${item.department} ${item.country}`;
    return isTargetSwissLocation(locationText);
  });

  console.log(`  🇨🇭 Swiss items: ${swissItems.length}`);

  if (swissItems.length === 0) {
    console.warn('⚠️ No Swiss jobs found in RSS feed.');
    return [];
  }

  const jobs = [];
  const skippedNoDescription = [];
  for (const item of swissItems) {
    const title = item.title;
    if (!title || title.length < 3) throw new Error(`${RSS_URL}: item has an invalid title`);
    if (!item.link) throw new Error(`CSD RSS entry "${title}" has no detail URL`);

    // Fetch detail page for richer data
    const detail = await fetchDetailPage(item.link, title);
    if (!detail) throw new Error(`CSD detail did not yield an identity-matched JobPosting for "${title}"`);
    console.log(`  ✅ ${title.substring(0, 60)}`);
    await new Promise((r) => setTimeout(r, 300));

    // Use RSS city/location data, fall back to detail page
    const city = item.city || detail?.city || '';
    const canton = inferAnyCanton(city) || '';
    // No synthesized description, ever. This used to read
    //   detail?.description || `${title} — CSD ENGINEERS, ${city}`
    // which MANUFACTURED a description out of the title whenever extraction
    // produced nothing — 6-11 unique words of text that looks like data.
    // Nothing downstream could tell it from a real short ad: it reached the
    // slice, and the boilerplate guard in assemble-jobs-dataset.mjs only
    // caught it afterwards by failing the whole crawler (10/12 jobs, 83%,
    // group 05 run 35350952957), taking the other 25 healthy crawlers of the
    // group's commit with it.
    //
    // The extraction bug behind those 10 was JSON-LD carrying raw control
    // characters, fixed in jsonLdBlocks (PR #9161). This guard is what stops
    // the NEXT extraction failure from being masked the same way: a job with
    // no real description is dropped and counted, so the loss stays visible
    // as a smaller slice (and, if it is widespread, as the anti-shrink guard
    // firing) instead of arriving as plausible-looking content.
    // A body under the shared 50-word floor (source-body-floor.mjs) is thin
    // content, not a vacancy text: dropped and counted like an empty one.
    const descriptionText = detail?.description || '';
    if (!meetsSourceBodyFloor(descriptionText)) {
      skippedNoDescription.push(title);
      continue;
    }
    const publicUrl = item.link || CAREER_URL;

    const sourceLang = detectLang(descriptionText || title, 'fr');
    const jobSlug = slugify(`${title} csd-engineers ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    // Validate independent publication evidence; invalid detail must not mask RSS.
    const publication = sourcePostingDateCandidatesFields([
      detail?.datePosted,
      sourceRssPostingDateFields(item.pubDate).datePosted,
    ]);

    const job = {
      // ── Required fields ──
      id: `csd-engineers-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: CSD_ENGINEERS_COMPANY_NAME,
      companyKey: CSD_ENGINEERS_KEY,
      companyDomain: CSD_ENGINEERS_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location: city,
      canton,
      url: publicUrl,
      source: 'CSD ENGINEERS Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: city,
      postalCode: item.postalCode || detail?.postalCode || '',
      streetAddress: item.street || detail?.street || '',
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: 'full-time',
      employmentType: detectEmploymentType(title),
      experienceLevel: detectExperienceLevel(title),
      sector: 'Ingegneria / Ambiente',
      currency: 'CHF',
      featured: false,
      ...withLegacyPostingDay(publication),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  if (skippedNoDescription.length > 0) {
    // Loud, not silent: this is the number that used to be invisible because
    // the titles were dressed up as descriptions.
    console.warn(
      `  ⚠️ Dropped ${skippedNoDescription.length} job(s) with no extractable description of 50+ words `
      + `(no title-synthesized placeholder is emitted): ${skippedNoDescription.slice(0, 5).join(' | ')}`
      + `${skippedNoDescription.length > 5 ? ` … +${skippedNoDescription.length - 5} more` : ''}`,
    );
  }
  console.log(`\n📋 Total CSD ENGINEERS Swiss jobs discovered: ${jobs.length}`);
  return jobs;
}
