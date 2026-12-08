#!/usr/bin/env node
/**
 * Stryker job parser — Workday ATS (Swiss operations).
 *
 * Tenant host: stryker.wd1.myworkdayjobs.com
 * Site path:   StrykerCareers
 * Career URL:  https://careers.stryker.com/
 *
 * Stryker is a US-headquartered medical-device multinational; its Swiss
 * operations are concentrated in canton Solothurn (Selzach R&D + Biberist
 * regulatory/manufacturing). At the time of this parser, the Workday tenant
 * exposed ~8 open Swiss positions.
 *
 * Important Workday quirk: this tenant uses the facet parameter
 * `Location_Country` (capitalised, underscore) rather than the more common
 * `locationCountry`. The Swiss facet ID is the standard Workday
 * `187134fccb084a0ea9b4b95f23890dbe`.
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllStrykerJobs() — Fetch and parse all Swiss jobs
 *   - isStrykerJob()        — Match jobs belonging to this company
 *   - isTrustedDomain()     — Validate URLs belong to Stryker / Workday tenant
 *   - STRYKER_KEY / _COMPANY_NAME / _COMPANY_DOMAIN constants
 */
import { createHash } from 'node:crypto';
import { detectLang, isLocationExplicitlyForeign } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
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

export const STRYKER_KEY = 'stryker';
export const STRYKER_COMPANY_NAME = 'Stryker';
export const STRYKER_COMPANY_DOMAIN = 'stryker.com';

const WORKDAY_TENANT_HOST = 'stryker.wd1.myworkdayjobs.com';
const WORKDAY_SITE_PATH = 'StrykerCareers';
const WORKDAY_API_BASE = buildWorkdayApiBase(WORKDAY_TENANT_HOST, WORKDAY_SITE_PATH);
const WORKDAY_PUBLIC_BASE = `https://${WORKDAY_TENANT_HOST}/en-US/${WORKDAY_SITE_PATH}`;

const CAREER_URL = 'https://careers.stryker.com/';

// Switzerland country UUID is consistent across most Workday tenants.
const SWISS_LOCATION_IDS = ['187134fccb084a0ea9b4b95f23890dbe'];

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company matchers ──────────────────────────────────────── */

export function isStrykerJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === STRYKER_KEY ||
    key.startsWith('stryker') ||
    company.includes('stryker') ||
    url.includes('stryker.com') ||
    url.includes('stryker.wd1.myworkdayjobs.com')
  );
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'stryker.com' ||
      host.endsWith('.stryker.com') ||
      host === WORKDAY_TENANT_HOST ||
      host.endsWith('.myworkdayjobs.com')
    );
  } catch {
    return false;
  }
}

/* ── Category / experience / employment heuristics ─────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(regulatory|qualität|qualit|qa|qc|validation|compliance)/.test(t)) return 'Qualità / Compliance';
  if (/\b(manufactur|production|fertigung|produktion|operator|polymech|automatik|ausbildung|lehrstelle|mechanik|techniker|technician|maint|wartung)/.test(t)) return 'Tecnica';
  if (/\b(engineer|ingenieur|developer|software|programm|informatik|r&d|research)/.test(t)) return 'Ingegneria';
  if (/\b(sales|kundenberat|account|vertrieb|representative|business\s*develop)/.test(t)) return 'Vendite';
  if (/\b(market|kommunikation|brand|product\s*manager)/.test(t)) return 'Marketing';
  if (/\b(supply|logist|warehouse|lager|procurement|purchas|einkauf)/.test(t)) return 'Logistica';
  if (/\b(hr|human|talent|recruit|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(finance|account|controller|controlling|buchhalt|finanz)/.test(t)) return 'Finanza';
  if (/\b(legal|counsel|lawyer|compliance)/.test(t)) return 'Legale';
  if (/\b(it\b|sap|cloud|cyber|data|infrastructure|network|devops)/.test(t)) return 'IT';
  return 'Tecnica';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|lehrstelle|lernende?r?|apprenti|ausbildung|trainee|graduate)/.test(t)) return 'intern';
  if (/\b(junior|jr\.?|entry|assistent)/.test(t)) return 'junior';
  if (/\b(senior|sr\.?|lead|head|director|principal|chief|manager|leiter|leitend|verantwort)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(timeType = '', title = '') {
  const t = normalize(`${timeType} ${title}`);
  if (/\b(part.?time|teilzeit|tempo parziale|temps partiel)/.test(t)) return 'PART_TIME';
  if (/\b(full.?time|vollzeit|tempo pieno|temps plein)/.test(t)) return 'FULL_TIME';
  return 'FULL_TIME';
}

/* ── Workday fetcher ───────────────────────────────────────── */

async function fetchJobListings(requestContext) {
  const out = [];
  try {
    for await (const posting of fetchWorkdayJobs(WORKDAY_API_BASE, {
      requestContext,
      // Workday tenant uses 'Location_Country' rather than 'locationCountry'.
      appliedFacets: { Location_Country: SWISS_LOCATION_IDS },
      maxPages: 100000,
    })) {
      const id = extractWorkdayJobIdentity(posting, {
        apiBase: WORKDAY_API_BASE,
        publicBase: WORKDAY_PUBLIC_BASE,
        company: STRYKER_COMPANY_NAME,
      });
      out.push({
        title: id.title,
        location: id.location,
        url: id.applyUrl,
        ...workdayPostingDateFields(posting),
        externalPath: id.externalPath,
        jobReqId: id.jobReqId,
        timeType: posting.timeType || '',
      });
    }
  } catch (err) {
    if (err instanceof WorkdayAuthError) {
      console.error(`❌ Workday anti-bot block: ${err.message}`);
      return [];
    }
    throw err;
  }
  return out;
}

async function fetchAllStrykerJobsWithContext(requestContext) {
  console.log(`🏭 Fetching ${STRYKER_COMPANY_NAME} jobs`);
  console.log(`   Source: ${CAREER_URL}`);
  console.log(`   Workday: ${WORKDAY_API_BASE}\n`);

  const listings = await fetchJobListings(requestContext);
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No Swiss job listings returned from Workday API.');
    return [];
  }

  console.log(`  📋 Swiss listings found: ${listings.length}`);

  const jobs = [];
  let withoutBody = 0;
  for (const listing of listings) {
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) continue;

    const rawLocation = normalizeSpace(listing.location || '');
    // Skip if Workday returned a clearly-foreign location despite the country filter.
    if (isLocationExplicitlyForeign(rawLocation)) {
      console.log(`  ⏭️  Skipped foreign location: ${rawLocation} — ${title}`);
      continue;
    }
    // Strip the ", Switzerland" / ", Schweiz" suffix Stryker appends to every Swiss
    // posting so the city alone hits the BFS canton matcher cleanly.
    const cleanedLocation = String(rawLocation)
      .replace(/,?\s*(switzerland|schweiz|suisse|svizzera)\s*$/i, '')
      .trim();
    // An "N Locations" roll-up (or an empty location) names no site: only the
    // req's own primary workplace may place it in Switzerland. The Selzach HQ
    // used to fill the gap, so a req worked abroad and cross-posted to a Swiss
    // site went out as `Selzach/SO` (issue 9842).
    const location = cleanedLocation && !/\d+\s+location/i.test(cleanedLocation)
      ? cleanedLocation
      : await fetchWorkdayPrimarySwissLocation(WORKDAY_API_BASE, listing.externalPath, { requestContext });
    const canton = location ? await fetchWorkdaySwissCanton(WORKDAY_API_BASE, listing.externalPath, location, { requestContext }) : '';
    if (!canton) {
      console.log(`  ⏭️  Skipped location without a Swiss canton: ${rawLocation || '(none)'} — ${title}`);
      continue;
    }
    const publicUrl = listing.url || CAREER_URL;

    // Workday listing endpoint NEVER returns the job body — fetch detail.
    // One detail request: the body, and the `timeType` the CXS listing row
    // never carries.
    const { text: detailDescription, info: detailInfo } = await fetchWorkdayJobDetailParts(
      WORKDAY_API_BASE,
      listing.externalPath,
      stripHtml,
      { requestContext },
    );
    const employmentType = detectEmploymentType(listing.timeType || detailInfo.timeType || '', title);
    await new Promise((r) => setTimeout(r, 400));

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

    const sourceLang = detectLang(descriptionText || title, 'en');
    const jobSlug = slugify(`${title} ${STRYKER_KEY} ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      id: `${STRYKER_KEY}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: STRYKER_COMPANY_NAME,
      companyKey: STRYKER_KEY,
      companyDomain: STRYKER_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      // Newly-discovered jobs ship with source-locale-only fields. The shared
      // AI-localization step clears this flag when it fills the remaining 3
      // locales; if it can't, translate-pending.yml picks the job up.
      needsRetranslation: true,
      location,
      canton,
      url: publicUrl,
      source: `${STRYKER_COMPANY_NAME} Dedicated Parser (Workday)`,
      sourceLang,
      crawledAt: new Date().toISOString(),

      addressLocality: location,
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Medtech / Dispositivi medici',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates(listing, workdayPostingDateFields({ jobPostingInfo: detailInfo })),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    if (listing.jobReqId) job.jobReqId = listing.jobReqId;

    jobs.push(job);
  }

  if (withoutBody > 0) {
    console.log(`  ⏭️  ${withoutBody} req(s) without vacancy text in the Workday detail — not published.`);
  }
  console.log(`\n📋 Total ${STRYKER_COMPANY_NAME} jobs discovered: ${jobs.length}`);
  return jobs;
}

export async function fetchAllStrykerJobs() {
  const requestContext = createWorkdayRequestContext(WORKDAY_API_BASE);
  try {
    return await fetchAllStrykerJobsWithContext(requestContext);
  } finally {
    await requestContext.close();
  }
}
