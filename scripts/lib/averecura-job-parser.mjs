#!/usr/bin/env node
/**
 * averecura job parser — Fetcher and job builder.
 *
 * Source: https://jobs.averecura.ch/jobs.feed.json
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllAverecuraJobs()  — Fetch and parse all jobs
 *   - isAverecuraJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify()                   — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { canonicalizeJobUrl, detectLang } from './dedicated-crawler-common.mjs';
import { createCrawlerDetailSnapshotFailure, slugify } from './crawler-template.mjs';
import { htmlToTextLines } from './html-to-text-lines.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { withPublicReader } from './public-employer-source.mjs';
import {
  resolveSpecRowSwissGeography,
  sourceBackedSwissJobAddressFields,
} from './prospector/location-evidence.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const AVERECURA_KEY = 'averecura';
export const AVERECURA_COMPANY_NAME = 'averecura';
export const AVERECURA_COMPANY_DOMAIN = 'averecura.ch';

export const AVERECURA_SOURCE_ORIGIN = 'https://averecura.career.softgarden.de';
const JOB_ORIGIN = 'https://jobs.averecura.ch';
// Softgarden serves the tenant on the employer's own host: the softgarden.de
// address answers every path, robots.txt included, with a redirect to it.
export const AVERECURA_JOB_FEED_URL = `${JOB_ORIGIN}/jobs.feed.json`;
const CAREER_URL = `${JOB_ORIGIN}/jobs/`;
const LEGACY_AVERECURA_TENANT_PATH = '/3034/0072';
/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

// The feed hyphenates long words with invisible characters (Pfle\u00ADge): left in,
// they cut the word into pieces in the address and hide it from a search.
const INVISIBLE_BREAKS_RE = /[\u00AD\u200B\u2060\uFEFF]/g;

function normalizeSpace(s = '') {
  return String(s || '').replace(INVISIBLE_BREAKS_RE, '').replace(/\s+/g, ' ').trim();
}

function sourceText(value) {
  if (typeof value === 'string' || typeof value === 'number') return normalizeSpace(value);
  if (value && typeof value === 'object') {
    if (typeof value.name === 'string') return normalizeSpace(value.name);
    if (typeof value.identifier === 'string') return normalizeSpace(value.identifier);
  }
  return '';
}

export function normalizeAverecuraJobUrl(rawUrl = '') {
  try {
    const url = new URL(String(rawUrl || '').trim(), AVERECURA_SOURCE_ORIGIN);
    const isJobPath = /^\/jobs\/\d+\/[^/]+\/?$/i.test(url.pathname);
    if (url.protocol !== 'https:' || ![AVERECURA_SOURCE_ORIGIN, JOB_ORIGIN].includes(url.origin)
      || url.username || url.password || !isJobPath) return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

/** Parse and validate Softgarden's complete, source-owned JobPosting feed. */
export function parseAverecuraJobFeed(body = '') {
  let feed;
  try {
    feed = typeof body === 'string' ? JSON.parse(body) : body;
  } catch (error) {
    throw new Error(`averecura: invalid Softgarden JSON feed: ${error?.message || error}`);
  }
  if (!feed || !Array.isArray(feed.dataFeedElement)) {
    throw new Error('averecura: Softgarden feed has no dataFeedElement vacancy list');
  }

  const listings = feed.dataFeedElement.map((entry, index) => {
    const posting = entry?.item;
    if (!posting || typeof posting !== 'object' || Array.isArray(posting)) {
      throw new Error(`averecura: Softgarden feed item ${index + 1} has no JobPosting object`);
    }
    const url = normalizeAverecuraJobUrl(posting['@id'] || posting.url);
    const id = url ? /^\/jobs\/(\d+)\//i.exec(new URL(url).pathname)?.[1] : '';
    const companyName = sourceText(posting.hiringOrganization?.name);
    if (!url || !id || !companyName) {
      throw new Error(`averecura: Softgarden feed item ${index + 1} lacks a trusted job URL or employer identity`);
    }
    return { id, url: canonicalizeJobUrl(url) || url, posting, companyName };
  });

  if (new Set(listings.map(({ id }) => id)).size !== listings.length) {
    throw new Error('averecura: il feed contiene offerte duplicate');
  }
  if (feed.numberOfItems != null) {
    const declared = Number(feed.numberOfItems);
    if (!Number.isInteger(declared) || declared < 0 || listings.length !== declared) {
      throw new Error(
        `averecura: Softgarden feed incomplete (${listings.length} of ${String(feed.numberOfItems)} vacancies)`,
      );
    }
  }
  return listings;
}

function postingGeography(posting) {
  const places = (Array.isArray(posting?.jobLocation) ? posting.jobLocation : [posting?.jobLocation])
    .map((place) => place?.address)
    .filter((address) => address && typeof address === 'object' && !Array.isArray(address));
  if (!places.length) return null;

  const candidates = places.map((address) => {
    const addressLocality = sourceText(address.addressLocality);
    const addressRegion = sourceText(address.addressRegion);
    const addressCountry = sourceText(address.addressCountry);
    const postalCode = sourceText(address.postalCode);
    const streetAddress = sourceText(address.streetAddress);
    const evidence = {
      location: [addressLocality, addressRegion, addressCountry].filter(Boolean).join(', '),
      addressLocality,
      addressRegion,
      addressCountry,
      country: addressCountry,
      postalCode,
      streetAddress,
    };
    const resolved = resolveSpecRowSwissGeography(evidence);
    const fields = resolved && sourceBackedSwissJobAddressFields(evidence, resolved);
    return fields ? { evidence, fields } : null;
  });
  if (candidates.some((candidate) => !candidate)) return null;

  const usable = candidates.filter(Boolean);
  const placeKeys = new Set(usable.map(({ fields }) => (
    `${normalizeSpace(fields.addressLocality || fields.location).toLowerCase()}\u0000${fields.canton}`
  )));
  if (placeKeys.size !== 1) {
    // I concorsi multisede del gruppo indicano una sola sede con indirizzo completo.
    const primary = usable.filter(({ evidence }) => evidence.postalCode && evidence.streetAddress);
    if (primary.length !== 1) return null;
    const [{ fields, evidence }] = primary;
    return { ...fields, postalCode: evidence.postalCode, streetAddress: evidence.streetAddress };
  }
  const uniqueSourceValue = (field) => {
    const values = [...new Set(usable.map(({ evidence }) => normalizeSpace(evidence[field])).filter(Boolean))];
    return values.length <= 1 ? values[0] || '' : null;
  };
  const postalCode = uniqueSourceValue('postalCode');
  const streetAddress = uniqueSourceValue('streetAddress');
  if (postalCode === null || streetAddress === null) return null;
  return {
    ...usable[0].fields,
    ...(postalCode ? { postalCode } : {}),
    ...(streetAddress ? { streetAddress } : {}),
  };
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to averecura.
 * Used by the template to filter this company's jobs from the global dataset.
 */
function isLegacyAverecuraUrl(url) {
  try {
    const parsedUrl = new URL(String(url || ''));
    return parsedUrl.origin === 'https://app.reflinejobs.io'
      && parsedUrl.pathname.startsWith(`${LEGACY_AVERECURA_TENANT_PATH}/`);
  } catch {
    return false;
  }
}

export function isAverecuraJob(job) {
  const key = normalize(job?.companyKey || '');
  const company = normalize(job?.company || '');
  if (key) return key === AVERECURA_KEY;
  return isTrustedDomain(job?.url)
    || (company !== 'averecura holding ag' && (isLegacyAverecuraUrl(job?.url) || company === 'averecura'));
}

/**
 * Validate that a URL belongs to averecura's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  return normalizeAverecuraJobUrl(rawUrl) !== null;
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

/* ── Fetcher del feed pubblico Softgarden ─────────────────────
 * Il feed JSON-LD mantiene gli URL e i campi di ogni annuncio in un'unica
 * risposta completa, evitando il tenant Refline dismesso.
 */
async function fetchJobListings(options = {}) {
  return withPublicReader(options, { origins: [JOB_ORIGIN] }, async (read) => {
    const response = await read(AVERECURA_JOB_FEED_URL);
    return parseAverecuraJobFeed(response.body);
  });
}

/**
 * Fetch all averecura jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllAverecuraJobs(options = {}) {
  console.log(`🔍 Fetching averecura jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await fetchJobListings(options);
  if (listings.length === 0) {
    console.warn('⚠️ No job listings returned.');
    return Object.assign([], { discoveredCount: 0, fetchOutcome: 'filtered_empty' });
  }

  console.log(`  📋 averecura listings found: ${listings.length}`);

  const jobs = [];
  let rejected = 0;
  for (const listing of listings) {
    const title = normalizeSpace(listing.posting.title || '');
    if (!title || title.length < 3) {
      console.warn(`averecura: scheda ${listing.id}, campo mancante: titolo`);
      rejected += 1;
      continue;
    }

    const geography = postingGeography(listing.posting);
    // Required structured-data geography must come from the vacancy source.
    // Missing, foreign or non-specific values are not replaced with an HQ.
    if (!geography) {
      console.warn(`averecura: scheda ${listing.id}, campo mancante: sede`);
      rejected += 1;
      continue;
    }
    const {
      location,
      canton,
      addressLocality,
      addressRegion,
      addressCountry,
      postalCode,
      streetAddress,
    } = geography;
    const descriptionText = htmlToTextLines(String(listing.posting.description || '')).replace(INVISIBLE_BREAKS_RE, '');
    if (!descriptionText) {
      console.warn(`averecura: scheda ${listing.id}, campo mancante: corpo`);
      rejected += 1;
      continue;
    }
    const publicUrl = listing.url;
    const rawEmploymentType = sourceText(listing.posting.employmentType);
    const employmentToken = rawEmploymentType.toUpperCase().replace(/[\s-]+/g, '_');
    const employmentType = ['FULL_TIME', 'PART_TIME', 'CONTRACTOR', 'TEMPORARY', 'INTERN', 'VOLUNTEER', 'PER_DIEM']
      .includes(employmentToken)
      ? employmentToken
      : detectEmploymentType(`${rawEmploymentType} ${title}`);

    const sourceLang = detectLang(descriptionText || title, 'de');
    const jobSlug = slugify(`${title} ${location} averecura ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `averecura-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: listing.companyName,
      companyKey: AVERECURA_KEY,
      companyDomain: AVERECURA_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'averecura Dedicated Parser (Softgarden)',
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
      ...mergeSourcePostingDates({}, listing.posting),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  console.log(`\n📋 Total averecura jobs discovered: ${jobs.length}`);
  const detailDrop = { candidates: listings.length, gone: 0, rejected };
  if (rejected / listings.length > 0.20) {
    throw createCrawlerDetailSnapshotFailure(
      `averecura: schede incomplete ${rejected}/${listings.length}, oltre il 20%`, listings.length, rejected,
    );
  }
  const partialDetails = rejected ? {
    fetchOutcome: 'source_extraction_failed',
    incompleteDetailSnapshot: true,
    discoveredCount: listings.length,
    detailDrop,
  } : {};
  return Object.assign(jobs, {
    discoveredCount: listings.length,
    fetchOutcome: 'ok',
    ...partialDetails,
    retiredSourceProof: rejected ? [] : (options.existingJobs || []).flatMap((job) => (
      isAverecuraJob(job) && isLegacyAverecuraUrl(job.url)
        ? [{ job, definitive: true, reason: 'Tenant Refline ritirato, feed Softgarden ufficiale verificato' }]
        : []
    )),
  });
}
