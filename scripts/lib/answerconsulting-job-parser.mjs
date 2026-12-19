#!/usr/bin/env node
/**
 * AnswerConsulting SA job parser — Workable ATS (account slug "answermodules").
 *
 * AnswerConsulting SA (branded "AnswerModules" for its OpenText™ Enterprise
 * Content Management module suite) is a small Swiss ICT/software house
 * headquartered in Mendrisio, Ticino (Via Penate 4, 6850 Mendrisio). It
 * publishes openings on a public Workable account; no auth required.
 *
 * NOTE: the corporate site's careers page (answerconsulting.ch/careers) is a
 * Webflow CMS collection that mirrors postings manually and can go stale —
 * confirmed live: it still displayed a "R&D Software Engineer" card linking
 * to shortcode 86EE20F0FD, but that shortcode 404s ("Job not found") on the
 * Workable v2 detail API and the account has zero jobs in the widget feed.
 * The Workable API (widget + v2 detail), not the Webflow HTML, is therefore
 * the source of truth used here — it is live-authoritative and will surface
 * new postings automatically as soon as the company publishes them.
 *
 *   Widget v1 (discovery/listing):
 *     GET https://apply.workable.com/api/v1/widget/accounts/answermodules
 *     → { name, description, jobs: [{ title, shortcode, employment_type,
 *          department, url, published_on, country, city, locations: [...] }] }
 *     Multi-location jobs repeat the SAME shortcode once per location row —
 *     must dedupe on shortcode before fetching detail.
 *
 *   Detail v2 (per job, full description):
 *     GET https://apply.workable.com/api/v2/accounts/answermodules/jobs/{shortcode}
 *     → { title, shortcode, location, locations: [...], department,
 *          workplace, published, description (full HTML) }
 *
 * No shared ATS client exists for Workable under ./ats-clients/ (only
 * Greenhouse/Lever/SmartRecruiters/SuccessFactors/Workday) — this bespoke
 * fetch logic mirrors the existing hand-rolled Workable siblings
 * (debiopharm-job-parser.mjs, guess-job-parser.mjs, sophia-genetics-job-parser.mjs).
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllAnswerConsultingJobs() — Fetch and parse all Swiss jobs
 *   - isAnswerConsultingJob()        — Match jobs belonging to this company
 *   - isTrustedDomain()              — Validate URLs belong to this company
 *   - slugify() / stripHtml()        — Re-exported from crawler-template.mjs
 */
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml, fetchJson } from './crawler-template.mjs';
import { inferSwissTargetCanton, inferAnyCanton } from './target-swiss-locations.mjs';
import { coerceCountryField } from './ch-country-guard.mjs';
import { classifyCountryValue } from './prospector/country-inventory.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const ANSWERCONSULTING_KEY = 'answerconsulting';
export const ANSWERCONSULTING_COMPANY_NAME = 'AnswerConsulting SA';
export const ANSWERCONSULTING_COMPANY_DOMAIN = 'answerconsulting.ch';

const WORKABLE_ACCOUNT_SLUG = 'answermodules';
const WIDGET_API_URL = `https://apply.workable.com/api/v1/widget/accounts/${WORKABLE_ACCOUNT_SLUG}`;
const DETAIL_API_BASE = `https://apply.workable.com/api/v2/accounts/${WORKABLE_ACCOUNT_SLUG}/jobs`;

/* ── HQ fallback (Via Penate 4, 6850 Mendrisio, Ticino) ──────── */

const HQ = {
  city: 'Mendrisio',
  canton: 'TI',
  postalCode: '6850',
  streetAddress: 'Via Penate 4',
  region: 'Ticino',
};

const SECTOR = 'ICT / Enterprise Content Management';

/* ── Helpers ──────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(value = '') {
  return String(value || '').replace(/\s+/g, ' ').trim();
}



/* ── Company Matchers ─────────────────────────────────────── */

/**
 * Check if a job belongs to AnswerConsulting SA.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isAnswerConsultingJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === ANSWERCONSULTING_KEY ||
    key.startsWith('answerconsulting') ||
    company.includes('answerconsulting') ||
    company.includes('answer consulting') ||
    company.includes('answermodules') ||
    url.includes('answerconsulting.ch') ||
    url.includes('answermodules.com') ||
    url.includes(`apply.workable.com/${WORKABLE_ACCOUNT_SLUG}`)
  );
}

/**
 * Validate that a URL belongs to AnswerConsulting's domain(s) OR the Workable
 * ATS host that actually serves the postings.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host === 'answerconsulting.ch' || host.endsWith('.answerconsulting.ch')) return true;
    if (host === 'answermodules.com' || host.endsWith('.answermodules.com')) return true;
    if (host === 'workable.com' || host.endsWith('.workable.com')) return true;
    return false;
  } catch {
    return false;
  }
}

/* ── Category Detection ───────────────────────────────────── */

function detectCategory(title = '', department = '') {
  const t = normalize(`${title} ${department}`);
  if (/\b(scientist|research|researcher|r&d|r&amp;d)/.test(t)) return 'Ricerca e Sviluppo';
  if (/\b(ingegner|engineer|entwickl|develop|software)/.test(t)) return 'IT';
  if (/\b(techni|tecnic|support|assistenza)/.test(t)) return 'Tecnica';
  if (/\b(admin|segret|contab|buchhalt|account(ing|ant))/.test(t)) return 'Amministrazione';
  if (/\b(vendita|sales|business development|verkauf|commerce)/.test(t)) return 'Commerciale';
  if (/\b(qualit|qa|qc|quality)/.test(t)) return 'Qualità';
  if (/\b(hr|human|risorse|personal|talent)/.test(t)) return 'Risorse Umane';
  if (/\b(market|kommunik|comunicaz)/.test(t)) return 'Marketing';
  if (/\b(finanz|finance|financ)/.test(t)) return 'Finanza';
  if (/\b(legal|giurid|recht)/.test(t)) return 'Legale';
  return 'IT';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|principal|verantwort|responsab)/.test(t)) return 'senior';
  return 'mid';
}

function normalizeAnswerConsultingEmploymentType(rawType = '', title = '') {
  const t = normalize(`${rawType} ${title}`);
  if (/\b(intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprenti|apprendist|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair)/.test(t)) return 'INTERN';
  if (/\b(part.?time|teilzeit|tempo parziale|temps partiel)/.test(t)) return 'PART_TIME';
  if (/\b(full.?time|vollzeit|tempo pieno|temps plein)/.test(t)) return 'FULL_TIME';
  return 'OTHER';
}

/* ── Fetch + Parse ────────────────────────────────────────── */

export function buildAnswerConsultingDetailUrl(shortcode) {
  return `${DETAIL_API_BASE}/${encodeURIComponent(shortcode)}`;
}

export function buildAnswerConsultingApplyUrl(shortcode) {
  return `https://apply.workable.com/${WORKABLE_ACCOUNT_SLUG}/j/${encodeURIComponent(shortcode)}/`;
}

/**
 * Dedupe the widget's job rows by shortcode (multi-location postings repeat
 * the same shortcode once per location row) and keep the employment type
 * label from the first occurrence.
 */
export function parseAnswerConsultingWidgetPayload(payload) {
  if (!Array.isArray(payload?.jobs)) {
    throw new Error('AnswerConsulting Workable widget is missing its jobs array');
  }
  const rawJobs = payload.jobs;
  const byShortcode = new Map();
  for (const [index, raw] of rawJobs.entries()) {
    const shortcode = String(raw?.shortcode || '').trim();
    const title = normalizeSpace(raw?.title || '');
    if (!raw || typeof raw !== 'object' || !shortcode || title.length < 3) {
      throw new Error(`AnswerConsulting Workable widget row ${index + 1}/${rawJobs.length} is malformed`);
    }
    const locations = [
      ...(Array.isArray(raw.locations) ? raw.locations : []),
      ...(raw.location && typeof raw.location === 'object' ? [raw.location] : []),
      ...((raw.country || raw.countryCode || raw.country_code || raw.city || raw.region)
        ? [{
          country: raw.country,
          countryCode: raw.countryCode || raw.country_code,
          city: raw.city,
          region: raw.region,
        }]
        : []),
    ];
    const existing = byShortcode.get(shortcode);
    if (existing) {
      if (existing.title !== title) {
        throw new Error(`AnswerConsulting Workable widget has conflicting titles for ${shortcode}`);
      }
      existing.locations.push(...locations);
    } else {
      byShortcode.set(shortcode, {
        title,
        shortcode,
        employmentType: raw.employment_type || '',
        department: raw.department || '',
        publishedDate: raw.published_on || '',
        locations,
      });
    }
  }
  const listings = Array.from(byShortcode.values());
  if (rawJobs.length === 0) {
    return markAuthoritativeEmptySnapshot(
      listings,
      `Workable widget ${WIDGET_API_URL} returned a valid jobs array with zero current listings`,
    );
  }
  return listings;
}

/**
 * Resolve the Swiss location for a Workable detail payload, scanning
 * `locations[]` for a non-hidden CH entry rather than trusting only the
 * primary `location` field (mirrors the sophia-genetics/debiopharm siblings —
 * multi-location Workable postings are not guaranteed to put the CH entry
 * first). Detail and widget locations are both considered; missing location
 * evidence is a source failure rather than an HQ guess.
 *
 * Returns { city, region, countryCode: 'CH' } or null when the posting has
 * explicit location data that is NOT Switzerland (i.e. a foreign-office-only
 * posting under the same Workable account).
 */
export function resolveAnswerConsultingLocation(detail, listing = {}) {
  const candidates = [
    ...(Array.isArray(detail?.locations) ? detail.locations : []),
    ...(detail?.location && typeof detail.location === 'object' ? [detail.location] : []),
    ...(Array.isArray(listing?.locations) ? listing.locations : []),
  ].filter((candidate) => candidate && typeof candidate === 'object');
  let explicitForeignCount = 0;
  const swissCandidates = [];

  for (const candidate of candidates) {
    const country = coerceCountryField(
      candidate.countryCode || candidate.country_code || candidate.country || candidate.addressCountry,
    );
    const city = normalizeSpace(candidate.city || candidate.address?.addressLocality || '');
    const region = normalizeSpace(candidate.region || candidate.state || candidate.address?.addressRegion || '');
    if (country) {
      const countryClass = classifyCountryValue(country);
      if (countryClass === 'foreign') {
        explicitForeignCount += 1;
        continue;
      }
      if (countryClass === 'unknown') {
        continue;
      }
    } else if (!inferSwissTargetCanton(city) && !inferAnyCanton(`${city} ${region}`)) {
      continue;
    }
    swissCandidates.push({ candidate, city, region });
  }

  const match = swissCandidates.find(({ candidate }) => !candidate.hidden) || swissCandidates[0];
  if (!match) {
    if (candidates.length > 0 && explicitForeignCount === candidates.length) return null;
    throw new Error('AnswerConsulting detail and widget have no verifiable Swiss location');
  }
  if (!match.city) {
    throw new Error('AnswerConsulting Swiss location has no source city');
  }
  return { city: match.city, region: match.region, countryCode: 'CH' };
}

export function isAnswerConsultingSwissJob(detail) {
  return resolveAnswerConsultingLocation(detail) !== null;
}

/**
 * Pick the best city / postal code / street for a resolved Swiss location,
 * falling back to the documented HQ address (Mendrisio) ONLY when the
 * resolved CITY is actually Mendrisio — canton-level matching would leak the
 * HQ street address onto any other TI-canton city.
 */
function resolveAddress(city) {
  const resolvedCity = city || HQ.city;
  const isHqCity = /mendrisio/i.test(resolvedCity);
  return {
    city: resolvedCity,
    postalCode: isHqCity ? HQ.postalCode : '',
    streetAddress: isHqCity ? HQ.streetAddress : '',
  };
}

/**
 * Fetch all AnswerConsulting SA jobs (Switzerland only).
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllAnswerConsultingJobs() {
  console.log(`🔍 Fetching ${ANSWERCONSULTING_COMPANY_NAME} jobs`);
  console.log(`   Source: ${WIDGET_API_URL}\n`);

  const widgetPayload = await fetchJson(WIDGET_API_URL);
  const listings = parseAnswerConsultingWidgetPayload(widgetPayload);
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No job listings returned (0 current openings on Workable).');
    return listings;
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  let explicitForeignCount = 0;
  const seen = new Set();
  for (const listing of listings) {
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3 || !listing.shortcode) {
      throw new Error(`AnswerConsulting source inventory contains a malformed listing (${listing.shortcode || 'missing shortcode'})`);
    }

    const detail = await fetchJson(buildAnswerConsultingDetailUrl(listing.shortcode));

    const swissLocation = resolveAnswerConsultingLocation(detail, listing);
    if (!swissLocation) {
      explicitForeignCount += 1;
      continue;
    }

    const canton =
      inferSwissTargetCanton(swissLocation.city) ||
      inferAnyCanton(`${swissLocation.city} ${swissLocation.region}`);
    if (!canton) {
      throw new Error(`AnswerConsulting job ${listing.shortcode} has unknown Swiss canton: ${swissLocation.city} ${swissLocation.region}`);
    }
    const { city, postalCode, streetAddress } = resolveAddress(swissLocation.city);
    const location = normalizeSpace(city);

    const descriptionHtml = detail?.description || '';
    const descriptionText = stripHtml(descriptionHtml);
    if (!meetsSourceBodyFloor(descriptionText)) {
      throw new Error(`AnswerConsulting detail body for ${listing.shortcode} is unreadable or below the source body floor`);
    }
    const publicUrl = buildAnswerConsultingApplyUrl(listing.shortcode);
    if (seen.has(publicUrl)) throw new Error(`AnswerConsulting widget inventory repeats shortcode ${listing.shortcode}`);
    seen.add(publicUrl);

    const description = descriptionText;
    const sourceLang = detectLang(descriptionText || title, 'en');
    const jobSlug = slugify(`${title} answerconsulting ${location}`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);
    const department = Array.isArray(detail?.department) ? detail.department.join(' ') : (detail?.department || listing.department || '');
    const employmentType = normalizeAnswerConsultingEmploymentType(listing.employmentType, title);
    const publicationDate = sourcePostingDateFields(detail?.published || listing.publishedDate);

    const job = {
      // ── Required fields ──
      id: `${ANSWERCONSULTING_KEY}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: ANSWERCONSULTING_COMPANY_NAME,
      companyKey: ANSWERCONSULTING_KEY,
      companyDomain: ANSWERCONSULTING_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      location,
      canton,
      url: publicUrl,
      source: 'AnswerConsulting Dedicated Parser (Workable)',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: location,
      addressRegion: swissLocation.region || canton,
      streetAddress,
      postalCode,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title, department),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: SECTOR,
      currency: 'CHF',
      featured: false,
      ...publicationDate,
      applyUrl: publicUrl,
      jobReqId: listing.shortcode || null,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  if (jobs.length + explicitForeignCount !== listings.length) {
    throw new Error(`AnswerConsulting built ${jobs.length} Swiss jobs and excluded ${explicitForeignCount} explicit foreign rows from ${listings.length} listings`);
  }
  if (jobs.length === 0 && explicitForeignCount > 0) {
    return markAuthoritativeEmptySnapshot([], `AnswerConsulting checked all ${explicitForeignCount} current rows and found only explicit foreign jobs`);
  }

  console.log(`\n📋 Total ${ANSWERCONSULTING_COMPANY_NAME} Swiss jobs discovered: ${jobs.length}`);
  return jobs;
}
