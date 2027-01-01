#!/usr/bin/env node
/**
 * Spital Zofingen AG job parser — jobs.spitalzofingen.ch board.
 *
 * Live source: https://jobs.spitalzofingen.ch/  (Swiss Medical Network career
 *   board, server-rendered). Listing cards link to
 *   https://jobs.spitalzofingen.ch/offene-stellen/{slug}/{uuid} detail pages,
 *   each carrying a clean schema.org/JobPosting JSON-LD block (title,
 *   description, jobLocation w/ postalCode + streetAddress, employmentType,
 *   datePosted).
 *
 * Migrated off Umantis: the old tenant 22707 `/Vacancies/{id}/Description` page
 * now 302-redirects to swissmedical.net (issue #1245); this board is the live
 * source of truth. Crawl it directly via its JSON-LD detail pages.
 *
 * Regional hospital in Zofingen, canton Aargau.
 */
import { identifiedPostingPublication } from './identified-posting-publication.mjs';
import { sourcePostingDateFields, withLegacyPostingDay } from './source-posting-date.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify } from './crawler-template.mjs';
import {
  extractBalancedTagBlockWithStatus,
  fetchHtml,
  detectHealthcareCategory,
  detectHealthcareExperienceLevel,
} from './hospital-custom-html-helpers.mjs';
import { readAttr, scanMarkupStartTags } from './html-attr.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { extractJobPostingsLd, jobPostingDescriptionText, jobPostingAddress } from './jsonld-jobposting.mjs';

export const SPITAL_ZOFINGEN_KEY = 'spital-zofingen';
export const SPITAL_ZOFINGEN_COMPANY_NAME = 'Spital Zofingen';
export const SPITAL_ZOFINGEN_COMPANY_DOMAIN = 'spitalzofingen.ch';

const LISTING_URL = 'https://jobs.spitalzofingen.ch/';
const BOARD_HOST = 'jobs.spitalzofingen.ch';
const DEFAULT_CANTON = 'AG';
const DEFAULT_CITY = 'Zofingen';
const DEFAULT_POSTAL = '4800';
const POLITE_DELAY_MS = 200;

const REGION_TO_CANTON = {
  aargau: 'AG', luzern: 'LU', bern: 'BE', solothurn: 'SO', zürich: 'ZH', zurich: 'ZH',
};

export function isSpitalZofingenJob(job) {
  const key = String(job?.companyKey || '').toLowerCase();
  const url = String(job?.url || '').toLowerCase();
  return key === SPITAL_ZOFINGEN_KEY
    || url.includes('spitalzofingen.ch');
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === BOARD_HOST || host === 'spitalzofingen.ch' || host.endsWith('.spitalzofingen.ch');
  } catch {
    return false;
  }
}

/** Extract unique detail URLs from the listing HTML. */
export function parseSpitalZofingenListing(html) {
  const seen = new Set();
  const out = [];
  // Accept BOTH absolute (`https://jobs.spitalzofingen.ch/offene-stellen/…`) and
  // root-relative (`/offene-stellen/…`) hrefs: the Swiss Medical Network board
  // can switch between the two across template updates, and pinning to
  // absolute-only would silently drop all jobs on such a switch. The trailing
  // detail segment is a 36-char UUID today, but we accept any single non-empty
  // slug-like segment so a non-UUID detail path still resolves — the
  // `/offene-stellen/{slug}/{segment}` two-segment shape keeps it from matching
  // the listing index itself. Relative hits are normalized to absolute below.
  const rx = /href="((?:https?:\/\/jobs\.spitalzofingen\.ch)?\/offene-stellen\/[^"/]+\/[^"/]+\/?)"/gi;
  let m;
  while ((m = rx.exec(html))) {
    const raw = m[1];
    const url = raw.startsWith('http') ? raw : `https://${BOARD_HOST}${raw}`;
    if (seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

function classedElementBlocks(html = '', tagName = '', className = '') {
  const source = String(html || '');
  return scanMarkupStartTags(source, tagName)
    .filter(({ raw }) => readAttr(raw, 'class').split(/\s+/u).includes(className))
    .map((opening) => ({
      ...opening,
      ...extractBalancedTagBlockWithStatus(
        source.slice(opening.end),
        tagName,
        Math.max(1, source.length - opening.end),
      ),
    }));
}

function normalizeSpitalZofingenDetailHref(value = '') {
  const href = String(value || '').trim();
  const match = /^(?:https?:\/\/jobs\.spitalzofingen\.ch)?(\/offene-stellen\/[^"/]+\/[^"/]+\/?$)/iu.exec(href);
  if (!match) return '';
  return /^https?:\/\//iu.test(href) ? href : `https://${BOARD_HOST}${match[1]}`;
}

function listingTotalFromChips(html = '') {
  const chips = classedElementBlocks(html, 'div', 'chips');
  if (chips.length !== 1 || !chips[0].complete) return null;
  const resetAnchors = scanMarkupStartTags(chips[0].html, 'a').filter(({ raw }) => (
    readAttr(raw, 'title').trim().toLowerCase() === 'reset'
      && ['reset', 'btn-chip', 'active'].every((token) => (
        readAttr(raw, 'class').split(/\s+/u).includes(token)
      ))
  ));
  if (resetAnchors.length !== 1) return null;
  const reset = resetAnchors[0];
  const content = extractBalancedTagBlockWithStatus(
    chips[0].html.slice(reset.end),
    'a',
    Math.max(1, chips[0].html.length - reset.end),
  );
  if (!content.complete) return null;
  const match = /^Alle\s+(\d+)$/iu.exec(jobPostingDescriptionText(content.html));
  if (!match) return null;
  const count = Number(match[1]);
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

/**
 * The live board is a complete source-membership snapshot only when its active
 * “Alle N” filter count matches every unique detail URL in its single jobsList.
 * Per lo zero serve anche il messaggio esplicito della bacheca.
 * A missing/ambiguous count, container, malformed link, duplicate URL, or
 * pagination/listing mismatch leaves the ordinary shrink guard in charge.
 */
function inspectSpitalZofingenListing(html = '') {
  const source = String(html || '');
  const pageDetailUrls = parseSpitalZofingenListing(source);
  const total = listingTotalFromChips(source);
  const sourceText = jobPostingDescriptionText(source).replace(/\s+/gu, ' ').trim();
  if (total === 0
    && pageDetailUrls.length === 0
    && /\bZurzeit\s+haben\s+wir\s+keine\s+offenen\s+Stellen\.?/iu.test(sourceText)) {
    return { detailUrls: pageDetailUrls, complete: true, total: 0 };
  }

  const jobsLists = classedElementBlocks(source, 'div', 'jobsList');
  if (jobsLists.length !== 1 || !jobsLists[0].complete) {
    return { detailUrls: pageDetailUrls, complete: false };
  }

  const listingHtml = jobsLists[0].html;
  const detailUrls = parseSpitalZofingenListing(listingHtml);
  if (total === null || total === 0) return { detailUrls, complete: false };

  const jobAnchors = scanMarkupStartTags(listingHtml, 'a').filter(({ raw }) => (
    readAttr(raw, 'class').split(/\s+/u).includes('job')
  ));
  if (jobAnchors.length !== total || detailUrls.length !== total) {
    return { detailUrls, complete: false };
  }

  const jobUrls = jobAnchors.map(({ raw }) => normalizeSpitalZofingenDetailHref(readAttr(raw, 'href')));
  const uniqueJobUrls = new Set(jobUrls);
  const sourceUrls = new Set(detailUrls);
  if (jobUrls.some((url) => !url)
    || uniqueJobUrls.size !== total
    || sourceUrls.size !== total
    || jobUrls.some((url) => !sourceUrls.has(url))) {
    return { detailUrls, complete: false };
  }

  return { detailUrls, complete: true, total };
}

function spitalZofingenDetailIdentity(rawUrl = '') {
  try {
    const url = new URL(String(rawUrl || ''));
    if (!['http:', 'https:'].includes(url.protocol)
      || url.username
      || url.password
      || !isTrustedDomain(url.href)) return '';
    const match = /^\/offene-stellen\/[^/]+\/([^/]+)\/?$/iu.exec(url.pathname);
    return String(match?.[1] || '').toLowerCase();
  } catch {
    return '';
  }
}

function retiredSpitalZofingenSourceProof(existingJobs = [], detailUrls = []) {
  if (!Array.isArray(existingJobs) || !Array.isArray(detailUrls)) return [];
  const currentUrls = new Set(detailUrls);
  const currentIdentities = new Set(detailUrls.map(spitalZofingenDetailIdentity).filter(Boolean));
  return existingJobs.flatMap((job) => {
    const url = String(job?.url || '').trim();
    const companyKey = String(job?.companyKey || '').toLowerCase();
    if (!url
      || (companyKey !== SPITAL_ZOFINGEN_KEY && !isTrustedDomain(url))
      || currentUrls.has(url)) return [];
    const identity = spitalZofingenDetailIdentity(url);
    if (identity && currentIdentities.has(identity)) return [];
    return [{
      job,
      reason: 'spital-zofingen-official-complete-listing-omission',
      definitive: true,
    }];
  });
}

function attachRetiredSourceProof(jobs, proof) {
  if (Array.isArray(proof) && proof.length > 0) {
    Object.defineProperty(jobs, 'retiredSourceProof', {
      value: proof,
      enumerable: false,
    });
  }
  return jobs;
}

export async function fetchAllSpitalZofingenJobs({ existingJobs = [] } = {}) {
  console.log(`🏥 Fetching ${SPITAL_ZOFINGEN_COMPANY_NAME} jobs`);
  console.log(`   Source: ${LISTING_URL} (Swiss Medical Network board)\n`);

  let listingHtml;
  try {
    listingHtml = await fetchHtml(LISTING_URL);
  } catch (err) {
    console.warn(`⚠️ Spital Zofingen listing fetch failed: ${err?.message || err}`);
    throw err;
  }
  const listing = inspectSpitalZofingenListing(listingHtml);
  const detailUrls = listing.detailUrls;
  console.log(`  ✓ ${detailUrls.length} jobs from board listing`);
  const retiredSourceProof = listing.complete
    ? retiredSpitalZofingenSourceProof(existingJobs, detailUrls)
    : [];
  if (!detailUrls.length) {
    if (!listing.complete || listing.total !== 0) return [];
    console.log('  🧾 La bacheca ufficiale conferma zero posti aperti.');
    return attachRetiredSourceProof(
      markAuthoritativeEmptySnapshot(
        [],
        'Bacheca ufficiale: Alle 0 e Zurzeit haben wir keine offenen Stellen.',
      ),
      retiredSourceProof,
    );
  }

  const jobs = [];
  for (const url of detailUrls) {
    let ld;
    let publication = sourcePostingDateFields();
    try {
      const detailHtml = await fetchHtml(url);
      const postings = extractJobPostingsLd(detailHtml);
      ld = postings[0];
      // The native detail's first heading identifies the vacancy independently
      // of its JSON-LD (later headings belong to contact/related-job widgets).
      const heading = detailHtml.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '';
      const pageTitle = jobPostingDescriptionText(heading);
      if (postings.length === 1) {
        publication = identifiedPostingPublication(detailHtml, url, pageTitle);
      }
    } catch (err) {
      console.warn(`  ⚠️ detail fetch failed: ${err?.message || err}`);
    }
    await new Promise((r) => setTimeout(r, POLITE_DELAY_MS));
    if (!ld || !ld.title) continue;

    const title = String(ld.title).replace(/\s+/g, ' ').trim();
    const description = jobPostingDescriptionText(ld.description || '');
    if (!description || description.split(/\s+/).length < 20) continue;

    const addr = jobPostingAddress(ld);
    const location = addr.addressLocality || DEFAULT_CITY;
    const canton = REGION_TO_CANTON[addr.addressRegion.toLowerCase()]
      || inferSwissTargetCanton(location) || DEFAULT_CANTON;
    const postalCode = addr.postalCode || DEFAULT_POSTAL;
    const employmentType = /PART_TIME/i.test(ld.employmentType) ? 'PART_TIME'
      : /FULL_TIME/i.test(ld.employmentType) ? 'FULL_TIME' : 'OTHER';

    const sourceLang = detectLang(description || title, 'de');
    const jobSlug = slugify(`${title} ${SPITAL_ZOFINGEN_KEY} ${location}`);
    const urlHash = createHash('sha1').update(url).digest('hex').slice(0, 12);

    jobs.push({
      id: `${SPITAL_ZOFINGEN_KEY}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: SPITAL_ZOFINGEN_COMPANY_NAME,
      companyKey: SPITAL_ZOFINGEN_KEY,
      companyDomain: SPITAL_ZOFINGEN_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      needsRetranslation: true,
      location,
      canton,
      url,
      source: 'Spital Zofingen Dedicated Parser (jobs.spitalzofingen.ch JSON-LD)',
      sourceLang,
      crawledAt: new Date().toISOString(),
      addressLocality: location,
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      postalCode,
      streetAddress: addr.streetAddress || '',
      category: detectHealthcareCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectHealthcareExperienceLevel(title),
      sector: 'Sanità / Ospedali',
      currency: 'CHF',
      featured: false,
      ...withLegacyPostingDay(publication),
      applyUrl: url,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    });
  }

  console.log(`\n📋 Total ${SPITAL_ZOFINGEN_COMPANY_NAME} jobs discovered: ${jobs.length}`);
  if (listing.complete) {
    console.log(`  🧾 Complete official listing verified: ${listing.total} vacancy URL(s); ${retiredSourceProof.length} historical omission(s) proven.`);
  }
  return attachRetiredSourceProof(jobs, retiredSourceProof);
}
