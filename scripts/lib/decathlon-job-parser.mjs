#!/usr/bin/env node
/**
 * Decathlon job parser — Fetcher and job builder.
 *
 * Source: https://joinus.decathlon.ch/fr_CH/annonces
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllDecathlonJobs()  — Fetch and parse all jobs
 *   - isDecathlonJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml, fetchJson, fetchHtml } from './crawler-template.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { assertJsonListShape } from './assert-json-list-shape.mjs';
import { extractJobPostingDescription, extractJobPostingField } from './jobposting-jsonld.mjs';
import { coerceCountryField, CH_COUNTRY_RX } from './ch-country-guard.mjs';
import { isAuthoritativeEmptySnapshot, markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { parseNonNegativeSourceCount } from './source-count.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const DECATHLON_KEY = 'decathlon';
export const DECATHLON_COMPANY_NAME = 'Decathlon';
export const DECATHLON_COMPANY_DOMAIN = 'decathlon.ch';

// Switzerland-only career domain (DigitalRecruiters ATS). Every job_ad here is a
// Swiss store/HQ role, so no country facet is needed.
const CAREER_DOMAIN = 'joinus.decathlon.ch';
const CAREER_URL = `https://${CAREER_DOMAIN}/fr_CH/annonces`;
// DigitalRecruiters public job-ads API. Locale MUST be underscore form (fr_CH /
// de_CH); hyphen form returns HTTP 400. Detail URL = /fr_CH/annonce/{item.url}.
const API_BASE = 'https://api.digitalrecruiters.com/public/v1/careers-site/job-ads';
const API_LOCALE = 'fr_CH';
const PAGE_LIMIT = 200;
const MAX_PAGES = 25;
const DETAIL_URL_PREFIX = `https://${CAREER_DOMAIN}/${API_LOCALE}/annonce/`;

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Decathlon.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isDecathlonJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === DECATHLON_KEY ||
    key.startsWith('decathlon') ||
    company.includes('decathlon') ||
    url.includes('decathlon.ch')
  );
}

/**
 * Validate that a URL belongs to Decathlon's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'decathlon.ch' ||
      host.endsWith('.decathlon.ch') || // joinus.decathlon.ch (real posting host)
      host === 'api.digitalrecruiters.com' // DigitalRecruiters ATS API
    );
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

/* ── Fetch + Parse ─────────────────────────────────────────── */

const REQUEST_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json',
  'Content-Type': 'application/json',
  Origin: `https://${CAREER_DOMAIN}`,
  Referer: CAREER_URL,
};

/**
 * Parse the trailing "-{4-digit-postal}-{city}" segment from a job-ad slug.
 * e.g. "...-decathlon-martigny-1920-martigny" → { postalCode: '1920' }.
 */
function parsePostalFromSlug(slug = '') {
  const m = String(slug).match(/-(\d{4})-[a-z0-9-]+$/i);
  return m ? m[1] : '';
}

/**
 * Fetch all job-ad listings from the DigitalRecruiters public API.
 * Paginates by 1-based `page` until collected items reach the reported count.
 * Returns raw listing objects from the ATS (no normalization here).
 */
async function fetchJobListings() {
  console.log(`   Fetching from: ${API_BASE} (domain ${CAREER_DOMAIN})`);

  const collected = [];
  let page = 1;
  let total = null;
  let complete = false;
  const seenSlugs = new Set();

  // Hard cap on pages as a safety net (count is ~72; PAGE_LIMIT=200 fits in 1).
  while (page <= MAX_PAGES) {
    const url = `${API_BASE}?domainName=${encodeURIComponent(CAREER_DOMAIN)}&limit=${PAGE_LIMIT}&page=${page}&locale=${API_LOCALE}`;
    const data = await fetchJson(url, {
      method: 'POST',
      headers: REQUEST_HEADERS,
      body: { filters: {}, searchParameters: {} },
    });

    const items = assertJsonListShape(data, { key: 'items', source: 'decathlon' });
    if (!Array.isArray(data?.items)) {
      throw new Error('Decathlon listing response has no `items` array; refusing a partial snapshot.');
    }

    const hasReportedCount = data.count != null;
    const reportedCount = hasReportedCount ? parseNonNegativeSourceCount(data.count) : null;
    if (hasReportedCount && reportedCount === null) {
      throw new Error(`Decathlon returned an invalid listing count: ${String(data.count)}`);
    }
    if (reportedCount !== null) {
      if (total !== null && reportedCount !== total) {
        throw new Error(`Decathlon listing count changed between pages (${total} → ${reportedCount}).`);
      }
      total = reportedCount;
    }
    if (items.length > PAGE_LIMIT) {
      throw new Error(`Decathlon returned ${items.length} listings for a ${PAGE_LIMIT}-item page.`);
    }
    for (const item of items) {
      const slug = String(item?.url || '').trim();
      if (!slug) throw new Error(`Decathlon listing page ${page} contains a row without a stable URL slug.`);
      if (seenSlugs.has(slug)) throw new Error(`Decathlon repeated listing slug ${slug} while paginating.`);
      seenSlugs.add(slug);
    }

    collected.push(...items);
    if (total !== null) {
      if (collected.length > total) {
        throw new Error(`Decathlon returned ${collected.length} listings for an advertised total of ${total}.`);
      }
      if (collected.length === total) {
        complete = true;
        break;
      }
      if (items.length < PAGE_LIMIT) {
        throw new Error(`Decathlon page ended at ${collected.length}/${total} advertised listings.`);
      }
    } else if (items.length < PAGE_LIMIT) {
      // Without a reported count, a valid short page is the source's EOF signal.
      complete = true;
      break;
    }
    page += 1;
  }

  if (!complete) {
    throw new Error(`Decathlon listing pagination reached the ${MAX_PAGES}-page safety cap before completion.`);
  }

  if (collected.length === 0 && total === 0) {
    return markAuthoritativeEmptySnapshot([], 'Decathlon DigitalRecruiters API returned count=0 with an empty items array');
  }
  return collected;
}

/**
 * Fetch the full schema.org JobPosting description (HTML) from a Decathlon
 * detail page. The DigitalRecruiters listing API returns only metadata; the
 * SSR detail page carries the full description in a JSON-LD <script>. Returns
 * '' on any failure so the caller falls back to the title.
 */
async function fetchDecathlonDetail(url) {
  if (!url || !/^https?:\/\//.test(url)) return { description: '', ...sourcePostingDateFields('') };
  try {
    const html = await fetchHtml(url, {
      timeoutMs: 15000,
      headers: { 'User-Agent': REQUEST_HEADERS['User-Agent'] },
    });
    return { description: extractDecathlonDetailDescription(html), ...sourcePostingDateFields(extractJobPostingField(html, 'datePosted')) };
  } catch {
    return { description: '', ...sourcePostingDateFields('') }; // network/timeout → caller falls back to the title
  }
}

/**
 * The advertisement as the DigitalRecruiters page renders it: one
 * `<section data-logic-value="html_block">` per part of the ad — «Mission»
 * and «Profil», each an `<h2>` title and a `.rich-text` body. The JSON-LD
 * `description` holds only the first of them, so reading it alone dropped the
 * profile, the offer («Was wir dir bieten») and the application steps:
 * velo-verkaufer Baar on 2026-09-29 published 1 136 of the page's 3 141 chars,
 * and the two Baar postings shared that same mission text (issue 5253).
 * The location, share and catch-phrase blocks are other `data-logic-value`s
 * and are not read. When the page has no html_block, or they are shorter than
 * the JSON-LD body, the JSON-LD body is kept.
 */
export function extractDecathlonDetailDescription(html = '') {
  const source = String(html || '');
  // Text, not markup: headings become their own lines and list items `• `
  // lines (the marker the pipeline's normalizeDescriptionBullets restores
  // after the caller collapses whitespace), no tag survives.
  const toText = (fragment) => stripHtml(fragment)
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const fromBlocks = [...source.matchAll(/<section\b[^>]*\bdata-logic-value="html_block"[^>]*>([\s\S]*?)<\/section>/gi)]
    .map((match) => toText(match[1]))
    .filter(Boolean)
    .join('\n\n');
  const fromJsonLd = toText(extractJobPostingDescription(source));
  return fromBlocks.length >= fromJsonLd.length ? fromBlocks : fromJsonLd;
}

/**
 * Fetch all Decathlon jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllDecathlonJobs() {
  console.log(`🔍 Fetching Decathlon jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await fetchJobListings();
  if (!listings || listings.length === 0) {
    if (isAuthoritativeEmptySnapshot(listings)) return listings;
    throw new Error('Decathlon returned no listings without a source-declared count=0 proof');
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  let explicitlyForeignListings = 0;
  const seen = new Set();
  for (const listing of listings) {
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) throw new Error('Decathlon listing is missing a usable title.');

    // url slug is the stable per-ad identifier; build the public detail URL.
    const slug = String(listing.url || '').trim();
    if (!slug) throw new Error('Decathlon listing is missing its stable URL slug.');
    if (seen.has(slug)) throw new Error(`Decathlon repeated listing slug ${slug} before mapping.`);
    seen.add(slug);
    const publicUrl = `${DETAIL_URL_PREFIX}${slug}`;

    // CH-only guard (#1720 item 6). The joinus.decathlon.ch DigitalRecruiters
    // tenant is Switzerland-only, but the previous code trusted the domain
    // alone — an unmatched city silently became canton GE, so a stray non-CH
    // posting would publish with a fictitious Swiss address. If the listing
    // exposes an explicit country indicator, honour it and skip non-CH rows;
    // when absent (the common case) we fall back to the domain trust unchanged.
    const listingCountry = coerceCountryField(
      listing.country ?? listing.countryCode ?? listing.address?.country,
    );
    if (listingCountry && !CH_COUNTRY_RX.test(listingCountry)) {
      explicitlyForeignListings += 1;
      continue;
    }

    // Swiss-only domain: location is always a Swiss city. Canton via the city,
    // fall back to the HQ canton (Vernier / GE) for the rare unmatched city.
    const location = normalizeSpace(listing.location || 'Vernier');
    const canton = inferSwissTargetCanton(location) || 'GE';
    const postalCode = parsePostalFromSlug(slug);

    // The DigitalRecruiters listing API carries NO body — only metadata. Each
    // detail page DOES carry the full description in a schema.org/JobPosting
    // JSON-LD <script> (verified live ~1.5k chars). Fetch it so jobs aren't
    // thin → boilerplate-padded → boilerplate-guard failure (#1719). Falls back
    // to the title on any failure (fail-per-record, never fake content).
    const detail = await fetchDecathlonDetail(publicUrl);
    const detailDescHtml = detail.description;
    // Strip THEN fall back: a truthy-but-whitespace-only JSON-LD body (e.g.
    // `<p> </p>`/`<br>`) strips to '' — a `detailDescHtml ? strip : title`
    // ternary would keep that empty string (the raw HTML is truthy so the
    // `: title` branch never runs), bypassing the boilerplate guard. `|| title`
    // catches the empty-after-strip case (Liebherr/Implenia use the same idiom).
    const descriptionText = normalizeSpace(stripHtml(detailDescHtml)) || title;

    // The language is read from the body we publish, not from the title:
    // titles such as "CANDIDATURE SPONTANEE - STAGE SPORT LEADER" or
    // "Mécanicien⸱ne … - BIENNE" detected as en/it and filed French ads in a
    // foreign source slot (5/54 jobs, #5253). `descriptionText` already falls
    // back to the title when the detail body is missing.
    const sourceLang = detectLang(descriptionText, 'fr');
    const jobSlug = slugify(`${title} decathlon ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    // contract: "Contrat à durée indéterminée" (CDI) / "...déterminée" (CDD).
    const contractText = String(listing.contract || '');

    const job = {
      // ── Required fields ──
      id: `decathlon-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: DECATHLON_COMPANY_NAME,
      companyKey: DECATHLON_KEY,
      companyDomain: DECATHLON_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'Decathlon Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: location,
      postalCode: postalCode || (canton === 'GE' ? '1214' : ''),
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      employmentType: detectEmploymentType(`${contractText} ${title}`),
      experienceLevel: detectExperienceLevel(title),
      sector: 'retail',
      currency: 'CHF',
      featured: false,
      ...sourcePostingDateFields(detail.datePosted),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  if (jobs.length === 0 && explicitlyForeignListings === listings.length) {
    return markAuthoritativeEmptySnapshot([], `Decathlon completed ${listings.length} listings and every posting explicitly declared a non-CH country`);
  }
  if (jobs.length === 0) {
    throw new Error('Decathlon returned no publishable jobs without a source-proven Swiss empty state');
  }

  console.log(`\n📋 Total Decathlon jobs discovered: ${jobs.length}`);
  return jobs;
}
