#!/usr/bin/env node
/**
 * Roche job parser — Workday API fetcher and job builder.
 *
 * Source: https://roche.wd3.myworkdayjobs.com/roche-ext
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllRocheJobs()  — Fetch and parse all jobs
 *   - isRocheJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()    — Validate URLs belong to this company
 *   - slugify() / stripHtml() — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { detectLang, isLocationExplicitlyForeign } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { inferSwissTargetCanton, isSwissLocationText } from './target-swiss-locations.mjs';
import {
  buildWorkdayApiBase,
  createWorkdayRequestContext,
  fetchWorkdayJobs,
  fetchWorkdayJobDetailParts,
  workdayPostingDateFields,
  extractWorkdayJobIdentity,
  WorkdayAuthError,
} from './ats-clients/workday-client.mjs';
import { fetchWorkdayPrimarySwissLocation, fetchWorkdaySwissCanton } from './workday-swiss-job-parser-common.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const ROCHE_KEY = 'roche';
export const ROCHE_COMPANY_NAME = 'Roche';
export const ROCHE_COMPANY_DOMAIN = 'roche.com';
export const ROCHE_HOST = 'roche.wd3.myworkdayjobs.com';

const WORKDAY_TENANT_HOST = 'roche.wd3.myworkdayjobs.com';
const WORKDAY_SITE_PATH = 'roche-ext';
const CAREER_URL = `https://${WORKDAY_TENANT_HOST}/${WORKDAY_SITE_PATH}`;
const WORKDAY_API_BASE = buildWorkdayApiBase(WORKDAY_TENANT_HOST, WORKDAY_SITE_PATH);

// Switzerland country facet — standard Workday country UUID used across most tenants.
// It is NOT enforced by the Roche tenant: the published slice carried 540/862
// rows from Hyderabad, Penzberg, Mannheim… (#9508 FU-2026-09-22-018), so every
// listing must also prove Swiss membership below.
const SWISS_LOCATION_IDS = ['187134fccb084a0ea9b4b95f23890dbe'];

// Roche Swiss sites that Workday names by locality rather than by BFS
// municipality: Rotkreuz is a village of Risch (ZG), so the generic Swiss
// resolver cannot recognise the bare name.
const ROCHE_SWISS_LOCALITY_CANTONS = new Map([
  ['rotkreuz', 'ZG'],
]);

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Roche.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isRocheJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === ROCHE_KEY ||
    key.startsWith('roche') ||
    company.includes('roche') ||
    url.includes('roche.com') ||
    url.includes('roche.wd3.myworkdayjobs.com')
  );
}

/**
 * Validate that a URL belongs to Roche's domain (incl. its Workday tenant).
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'roche.com' ||
      host.endsWith('.roche.com') ||
      host === ROCHE_HOST ||
      host.endsWith('.myworkdayjobs.com')
    );
  } catch {
    return false;
  }
}

/**
 * Canton of a Roche Workday location with positive Swiss evidence, or '' when
 * the location cannot be proven Swiss. An empty location, or a Swiss one that
 * resolves to no canton, is '' too: the Basel HQ is never a substitute (issue
 * 9842 — an `N Locations` roll-up has an empty listing location, and the old
 * Basel default published reqs worked in Warsaw, Shanghai or Madrid as `BS`).
 */
export function rocheSwissCanton(rawLocation = '') {
  const location = normalizeSpace(rawLocation);
  if (!location) return '';
  const localityCanton = ROCHE_SWISS_LOCALITY_CANTONS.get(normalize(location));
  if (localityCanton) return localityCanton;
  if (isLocationExplicitlyForeign(location) || !isSwissLocationText(location)) return '';
  return inferSwissTargetCanton(location) || '';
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

/* ── Workday fetcher ──────────────────────────────────────────
 * Roche External careers — `roche.wd3.myworkdayjobs.com/roche-ext`.
 * Filter to Switzerland-based postings via the standard Workday country UUID.
 */
function markFetchOutcome(jobs, fetchOutcome) {
  Object.defineProperty(jobs, 'fetchOutcome', {
    value: fetchOutcome,
    enumerable: false,
  });
  return jobs;
}

async function fetchJobListings(requestContext) {
  const out = [];
  try {
    for await (const posting of fetchWorkdayJobs(WORKDAY_API_BASE, {
      requestContext,
      locationFilters: SWISS_LOCATION_IDS,
      maxPages: 100000,
    })) {
      const id = extractWorkdayJobIdentity(posting, {
        apiBase: WORKDAY_API_BASE,
        company: ROCHE_COMPANY_NAME,
      });
      out.push({
        title: id.title,
        location: id.location,
        url: id.applyUrl,
        ...workdayPostingDateFields(posting),
        externalPath: id.externalPath,
        jobReqId: id.jobReqId,
      });
    }
  } catch (err) {
    if (err instanceof WorkdayAuthError) {
      console.error(`❌ Workday anti-bot block: ${err.message}`);
      // Do not let a blocked listing request look like a source-proven zero.
      // The standard pipeline keeps the previous slice and the health monitor
      // can route the failure to transport/anti-bot diagnostics.
      return markFetchOutcome(out, 'anti_bot_block');
    }
    throw err;
  }
  return out;
}

/**
 * Fetch all Roche jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
async function fetchAllRocheJobsWithContext(requestContext) {
  console.log(`🔍 Fetching Roche jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await fetchJobListings(requestContext);
  if (listings?.fetchOutcome === 'anti_bot_block') {
    console.warn('⚠️ Workday anti-bot block prevented a complete Roche listing snapshot.');
    // A partial listing batch is not safe to publish or merge with the live
    // slice. Preserve only the diagnostic metadata on the empty result.
    return markFetchOutcome([], listings.fetchOutcome);
  }
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No job listings returned.');
    return [];
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  let withoutBody = 0;
  let missingDetailUrlCount = 0;
  for (const listing of listings) {
    // TODO: Extract fields from each listing.
    // Adapt these field names to match the actual API response.
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) continue;

    const rawLocation = String(listing.location || '').trim();
    // An empty listing location is an `N Locations` roll-up (or a req with no
    // location text): only the req's own primary workplace, read from the
    // detail, may place it in Switzerland.
    const location = rawLocation
      || await fetchWorkdayPrimarySwissLocation(WORKDAY_API_BASE, listing.externalPath, { requestContext });
    const canton = rocheSwissCanton(location)
      || await fetchWorkdaySwissCanton(WORKDAY_API_BASE, listing.externalPath, location, { requestContext });
    if (!canton) {
      console.log(`  ⏭️  Skipped non-Swiss location: ${rawLocation || '(roll-up without Swiss primary)'} — ${title}`);
      continue;
    }

    const publicUrl = String(listing.url || '').trim();
    if (!publicUrl) {
      missingDetailUrlCount += 1;
      console.log(`  ⏭️  Skipped listing without detail URL: ${title}`);
      continue;
    }

    // Workday listing endpoint NEVER returns the job body — it must be fetched
    // from the per-job detail endpoint (jobPostingInfo.jobDescription). The
    // shared helper handles timeout + 4xx and returns '' on failure so we can
    // fall back to a structured stub built from listing metadata.
    // One detail request: the body, and the `timeType` the CXS listing row
    // never carries.
    const { text: detailDescription, info: detailInfo } = await fetchWorkdayJobDetailParts(
      WORKDAY_API_BASE,
      listing.externalPath,
      stripHtml,
      { requestContext },
    );
    const employmentType = detectEmploymentType(listing.timeType || detailInfo.timeType || title);
    await new Promise((r) => setTimeout(r, 400)); // Polite rate limit between detail calls

    // Only the posting's own text is published (issue 5253): a req whose
    // Workday detail has no body used to go out as a synthetic "Key details"
    // stub (location, employer, "apply on the portal"); it is not published
    // any more.
    if (!meetsSourceBodyFloor(detailDescription)) {
      console.log(`  ⏭️  No vacancy text in the Workday detail, not published: ${title}`);
      withoutBody += 1;
      continue;
    }
    const descriptionText = detailDescription;

    const sourceLang = detectLang(descriptionText || title, 'it');
    const jobSlug = slugify(`${title} roche ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `roche-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: ROCHE_COMPANY_NAME,
      companyKey: ROCHE_KEY,
      companyDomain: ROCHE_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'Roche Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: location,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Farmaceutico',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates(listing, workdayPostingDateFields({ jobPostingInfo: detailInfo })),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  if (withoutBody > 0) {
    console.log(`  ⏭️  ${withoutBody} req(s) without vacancy text in the Workday detail — not published.`);
  }
  console.log(`\n📋 Total Roche jobs discovered: ${jobs.length}`);
  jobs.missingDetailUrlCount = missingDetailUrlCount;
  return jobs;
}

export async function fetchAllRocheJobs() {
  const requestContext = createWorkdayRequestContext(WORKDAY_API_BASE);
  try {
    return await fetchAllRocheJobsWithContext(requestContext);
  } finally {
    await requestContext.close();
  }
}
