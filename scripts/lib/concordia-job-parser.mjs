#!/usr/bin/env node
/**
 * Concordia (CONCORDIA Schweizerische Kranken- und Unfallversicherung AG) job
 * parser — jobs.concordia.ch board.
 *
 * The board at https://jobs.concordia.ch/ loads its listings from the public
 * Prospective medium 1000725. Its JSON API requires the language, limit and
 * offset used by the board. The listing's directlink supplies the original
 * https://jobs.concordia.ch/offene-stellen/{slug}/{uuid}
 * detail pages, each carrying a clean schema.org/JobPosting JSON-LD block
 * (title, description, jobLocation w/ postalCode + streetAddress +
 * addressRegion, employmentType, datePosted, hiringOrganization.name =
 * "Concordia"). Reuses the shared `jsonld-jobposting.mjs` extractor — same
 * pattern as Spital Zofingen.
 *
 * Concordia is a NATIONAL Swiss health/accident insurer (cassa malati),
 * headquartered in Lucerne, with agencies across all 26 cantons — jobs are
 * NOT limited to a single canton, so canton inference must cover the whole
 * country (`inferAnyCanton`), not just the border-canton `TARGET_CANTONS`
 * subset. `addressRegion` and the locality are resolved with the shared
 * all-canton inference helper, regardless of the vacancy's source language.
 */
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { fetchJson, slugify } from './crawler-template.mjs';
import { fetchHtml } from './hospital-custom-html-helpers.mjs';
import { inferAnyCanton, isTargetSwissLocation } from './target-swiss-locations.mjs';
import { extractJobPostingLd, jobPostingDescriptionText, jobPostingAddress } from './jsonld-jobposting.mjs';
import { selectProspectiveDetailDescription } from './prospective-ch-job-parser-common.mjs';
import { resolveFallbackAddress } from '../../build-plugins/shared/companyHqAddresses.ts';

export const CONCORDIA_KEY = 'concordia';
export const CONCORDIA_COMPANY_NAME = 'Concordia';
export const CONCORDIA_COMPANY_DOMAIN = 'concordia.ch';

const BOARD_HOST = 'jobs.concordia.ch';
const MEDIUM_ID = '1000725';
const LISTING_URL = `https://ohws.prospective.ch/public/v1/medium/${MEDIUM_ID}/jobs`;
const DETAIL_PATH = /^\/offene-stellen\/[^/]+\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\/?$/i;
const CAREER_URL = 'https://www.concordia.ch/de/ueber-uns/jobs/offene-stellen.html';
const PAGE_SIZE = 20;
// The declared source total is the normal stop condition. This finite ceiling
// is only a runaway guard when the board omits or misreports its total; it is
// deliberately far above the current national board size and fails loudly.
const MAX_PAGES = 1000;
const POLITE_DELAY_MS = 200;

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

export function resolveCanton(addressRegion = '', addressLocality = '') {
  return inferAnyCanton(addressRegion) || inferAnyCanton(addressLocality) || '';
}

export function resolveConcordiaAddress(address = {}, location = '', canton = '') {
  const fallbackAddress = resolveFallbackAddress(CONCORDIA_KEY, location, canton);
  const sourcePostalCode = normalizeSpace(address?.postalCode || '');
  return {
    postalCode: /^\d{4}$/.test(sourcePostalCode)
      ? sourcePostalCode
      : fallbackAddress.postalCode,
    streetAddress: normalizeSpace(address?.streetAddress || '') || fallbackAddress.streetAddress,
  };
}

/** Insurance/national-employer-scoped role category detector. */
export function detectCategory(title = '') {
  const t = normalizeSpace(title).toLowerCase();
  if (/\b(lernende|lehrstelle|apprenti|stagiaire|praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ]))/.test(t)) return 'Formazione';
  if (/\b(it|informatik|software|develop|engineer|architect)/.test(t)) return 'IT';
  if (/\b(agenturleiter|verkauf|vertrieb|sales|kund|client|underwriting)/.test(t)) return 'Commerciale';
  if (/\b(recht|jurist|legal|compliance)/.test(t)) return 'Legale';
  if (/\b(finanz|finance|actuair|aktuar|controll|buchhalt)/.test(t)) return 'Finanza';
  if (/\b(hr|human|personal|recruit)/.test(t)) return 'Risorse Umane';
  if (/\b(market|kommunik|marketing)/.test(t)) return 'Marketing';
  if (/\b(admin|sekret|sachbearbeiter|dialogmarketing|assistent)/.test(t)) return 'Amministrazione';
  return 'Assicurazioni';
}

export function detectExperienceLevel(title = '') {
  const t = normalizeSpace(title).toLowerCase();
  if (/\b(lernende|lehrstelle|apprenti|stagiaire|praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ]))/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|leiter|leitend|head|director|chef|verantwort)/.test(t)) return 'senior';
  return 'mid';
}

export function isConcordiaJob(job) {
  if (!job) return false;
  const key = normalizeSpace(job?.companyKey || '').toLowerCase();
  const company = normalizeSpace(job?.company || '').toLowerCase();
  const url = normalizeSpace(job?.url || '').toLowerCase();
  return key === CONCORDIA_KEY
    || company === 'concordia'
    || url.includes(BOARD_HOST);
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === BOARD_HOST
      || host === CONCORDIA_COMPANY_DOMAIN
      || host.endsWith(`.${CONCORDIA_COMPANY_DOMAIN}`);
  } catch {
    return false;
  }
}

/** Fetch the complete medium. Reject an inconsistent snapshot before reading details. */
export async function fetchConcordiaListingUrls({
  fetchListing = fetchJson,
  maxPages = MAX_PAGES,
  delayMs = POLITE_DELAY_MS,
} = {}) {
  const seenIds = new Set();
  const seenViewkeys = new Set();
  const urls = [];
  let expectedTotal;
  const pageLimit = Number.isInteger(maxPages) && maxPages > 0 ? maxPages : MAX_PAGES;

  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await fetchListing(`${LISTING_URL}?lang=de&limit=${PAGE_SIZE}&offset=${offset}`);
    if (page?.medium_id !== MEDIUM_ID || page.offset !== offset
      || !Number.isSafeInteger(page.total) || page.total < 0 || !Array.isArray(page.jobs)) {
      throw new Error(`Invalid Concordia listing response at offset=${offset}`);
    }
    expectedTotal ??= page.total;
    if (page.total !== expectedTotal) {
      throw new Error(`Concordia listing total changed during pagination at offset=${offset}`);
    }
    if (expectedTotal > pageLimit * PAGE_SIZE) {
      throw new Error(`Concordia listing exceeds pagination safety bound (${pageLimit} pages)`);
    }
    if (page.jobs.length !== Math.min(PAGE_SIZE, expectedTotal - offset)) {
      throw new Error(`Concordia listing pagination incomplete at offset=${offset} (source total=${expectedTotal})`);
    }

    for (const listing of page.jobs) {
      const directlink = listing?.links?.directlink;
      const link = typeof directlink === 'string' && URL.canParse(directlink)
        ? new URL(directlink)
        : null;
      const viewkey = link?.pathname.match(DETAIL_PATH)?.[1].toLowerCase();
      if (!link || link.origin !== `https://${BOARD_HOST}` || link.username || link.password
        || link.search || link.hash || !viewkey || typeof listing.viewkey !== 'string' || viewkey !== listing.viewkey.toLowerCase()
        || typeof listing.id !== 'string' || !/^\d+$/.test(listing.id)) {
        throw new Error(`Invalid Concordia listing identity at offset=${offset}`);
      }
      if (seenIds.has(listing.id) || seenViewkeys.has(viewkey)) {
        throw new Error(`Duplicate Concordia listing identity at offset=${offset}`);
      }
      seenIds.add(listing.id);
      seenViewkeys.add(viewkey);
      urls.push(link.href);
    }

    if (urls.length === expectedTotal) {
      return expectedTotal === 0
        ? markAuthoritativeEmptySnapshot(
          urls,
          'Prospective medium returned total=0 with a complete first-page response.',
        )
        : urls;
    }
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
}

export async function fetchAllConcordiaJobs({
  fetchListing = fetchJson,
  fetchPage = fetchHtml,
  maxPages = MAX_PAGES,
  delayMs = POLITE_DELAY_MS,
} = {}) {
  console.log(`🏢 Fetching ${CONCORDIA_COMPANY_NAME} jobs`);
  console.log(`   Source: ${LISTING_URL} (Prospective listing API + JSON-LD details)\n`);

  const detailUrls = await fetchConcordiaListingUrls({ fetchListing, maxPages, delayMs });
  console.log(`  ✓ ${detailUrls.length} jobs from board listing`);
  if (!detailUrls.length) return detailUrls;

  const jobs = [];
  let detailFetchFailures = 0;
  let missingPostingData = 0;
  let unexpectedEmployers = 0;
  let shortDescriptions = 0;
  let unresolvedLocations = 0;
  for (const url of detailUrls) {
    let ld;
    let detailHtml = '';
    try {
      detailHtml = await fetchPage(url);
      ld = extractJobPostingLd(detailHtml);
    } catch (err) {
      detailFetchFailures += 1;
      console.warn(`  ⚠️ detail fetch failed: ${err?.message || err}`);
      await new Promise((r) => setTimeout(r, delayMs));
      continue;
    }
    await new Promise((r) => setTimeout(r, delayMs));
    const title = normalizeSpace(ld?.title);
    if (!ld || !title) {
      missingPostingData += 1;
      continue;
    }

    const hiringOrgName = normalizeSpace(ld.hiringOrganization?.name) || CONCORDIA_COMPANY_NAME;
    if (!/^concordia(?: schweizerische kranken- und unfallversicherung ag)?$/i.test(hiringOrgName)) {
      unexpectedEmployers += 1;
      continue;
    }
    const ldDescription = jobPostingDescriptionText(ld.description || '');
    if (!ldDescription || ldDescription.split(/\s+/).length < 20) {
      shortDescriptions += 1;
      continue;
    }
    // The JSON-LD body is 39-44 % of the rendered vacancy (audit 2026-09-29):
    // "Dein Arbeitsalltag", "Deine Vorteile" and the agency facts are
    // page-only. The page is already in hand; the JSON-LD body stays the
    // fallback when the page text does not contain it.
    const description = selectProspectiveDetailDescription(detailHtml, {
      title,
      listingText: ldDescription,
    }).text || ldDescription;

    const addr = jobPostingAddress(ld);
    const location = normalizeSpace(addr.addressLocality || '');
    const canton = resolveCanton(addr.addressRegion, location);
    if (!location || !isTargetSwissLocation(location, { includeAllCantons: true, includeBorderProximity: false }) || !canton) {
      unresolvedLocations += 1;
      continue;
    }
    const { postalCode, streetAddress } = resolveConcordiaAddress(addr, location, canton);
    const employmentType = /PART_TIME/i.test(ld.employmentType) ? 'PART_TIME'
      : /FULL_TIME/i.test(ld.employmentType) ? 'FULL_TIME' : 'OTHER';
    const publication = sourcePostingDateFields(ld.datePosted);

    // Language of the vacancy body (JSON-LD), not of the page template.
    const sourceLang = detectLang(ldDescription || title, 'de');
    const jobSlug = slugify(`${title} ${CONCORDIA_KEY} ${location}`);
    const urlHash = createHash('sha1').update(url).digest('hex').slice(0, 12);

    jobs.push({
      id: `${CONCORDIA_KEY}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: hiringOrgName,
      companyKey: CONCORDIA_KEY,
      companyDomain: CONCORDIA_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      needsRetranslation: true,
      location,
      canton,
      url,
      source: `${CONCORDIA_COMPANY_NAME} Dedicated Parser (jobs.concordia.ch JSON-LD)`,
      sourceLang,
      crawledAt: new Date().toISOString(),

      addressLocality: location,
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      postalCode,
      streetAddress,
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Assicurazioni',
      currency: 'CHF',
      featured: false,
      ...publication,
      applyUrl: url,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    });
  }

  if (jobs.length !== detailUrls.length) {
    throw new Error(
      `Concordia detail extraction incomplete: ${detailUrls.length - jobs.length}/${detailUrls.length} invalid details; `
      + `fetch failures=${detailFetchFailures}, missing JobPosting=${missingPostingData}, unexpected employers=${unexpectedEmployers}, `
      + `short descriptions=${shortDescriptions}, unresolved locations=${unresolvedLocations}; refusing to publish a partial dataset`,
    );
  }
  console.log(`\n📋 Total ${CONCORDIA_COMPANY_NAME} jobs discovered: ${jobs.length}`);
  return jobs;
}

// Re-export CAREER_URL for the workflow runner banner.
export { CAREER_URL };
