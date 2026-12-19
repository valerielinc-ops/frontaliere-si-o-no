#!/usr/bin/env node
/**
 * Chopard job parser — Cornerstone OnDemand (CSOD) tenant "chopard".
 *
 * Chopard is an independent Swiss watch and jewellery Maison, headquartered
 * in Meyrin (Canton Geneva, GE) — HQ address confirmed from the company's
 * own legal notice page (chopard.com/it-it/legal-terms-of-website-use.html):
 * "Le petit-fils de L.U. Chopard & Cie SA, Rte de Veyrot 8, C.P. 85,
 * 1217 Meyrin 1, Svizzera".
 *
 * ATS discovery: the marketed careers URL (chopard.com/careers,
 * chopard.com/int-en/careers) 404s. The public homepage (chopard.com)
 * footer links to the real career portal:
 * https://chopard.csod.com/ux/ats/careersite/1/home?c=chopard
 * — a Cornerstone OnDemand (CSOD) React SPA (career site id 1, tenant host
 * chopard.csod.com). This is the SAME ATS family as Groupe Mutuel
 * (scripts/update-groupe-mutuel-jobs.mjs), so all auth/pagination logic is
 * shared via scripts/lib/ats-clients/csod-client.mjs rather than
 * duplicated (AGENTS.md sibling-pattern rule).
 *
 * Volume note: Chopard's CSOD tenant is GROUP-WIDE (all Maison locations,
 * not Switzerland-only) — at discovery time it listed 8 total open
 * requisitions worldwide, of which only 1 was in Switzerland (Meyrin HQ,
 * an IT project manager role). This is thin but real recurring HQ signal
 * (corporate/support functions at the Geneva HQ) — flagged in the crawler
 * backlog issue as borderline-volume; kept as a dedicated crawler since
 * there is at least one genuine, resolvable CH posting today and the CSOD
 * tenant is stable/low-maintenance once wired.
 *
 * Public posting URLs are
 * https://chopard.csod.com/ux/ats/careersite/1/home/requisition/{id}?c=chopard&lang=en-US
 * — verified to resolve (HTTP 200, SPA shell) for a live requisition id.
 *
 * Exports required by the crawler template:
 * - fetchAllChopardJobs() — Fetch + parse all Swiss postings
 * - isChopardJob() — Match jobs belonging to this company
 * - isTrustedDomain() — Validate URLs belong to the company/ATS
 * - slugify() / stripHtml() — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { detectLang, isLocationExplicitlyForeign } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { sourcePostingDateFields, withLegacyPostingDay } from './source-posting-date.mjs';
import { fetchCsodJobs } from './ats-clients/csod-client.mjs';
import { isAuthoritativeEmptySnapshot, markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { isChCountry } from './ch-country-guard.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const CHOPARD_KEY = 'chopard';
export const CHOPARD_COMPANY_NAME = 'Chopard';
export const CHOPARD_COMPANY_DOMAIN = 'chopard.com';

const CSOD_TENANT_HOST = 'chopard.csod.com';
const CSOD_CAREER_SITE_ID = 1;
const CSOD_COMPANY_PARAM = 'chopard';
const CSOD_CULTURE_ID = 1; // en-US
const CSOD_CULTURE_NAME = 'en-US';

const CAREER_URL = `https://${CSOD_TENANT_HOST}/ux/ats/careersite/${CSOD_CAREER_SITE_ID}/home?c=${CSOD_COMPANY_PARAM}&lang=${CSOD_CULTURE_NAME}`;

/* ── HQ address (used only when source location is Meyrin) ─── */

const HQ = {
  canton: 'GE',
  postalCode: '1217',
  streetAddress: 'Route de Veyrot 8',
};

const SECTOR = 'Orologeria / Gioielleria';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Chopard.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isChopardJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === CHOPARD_KEY ||
    key.startsWith('chopard') ||
    company.includes('chopard') ||
    url.includes('chopard.com') ||
    url.includes('chopard.csod.com')
  );
}

/**
 * Validate a URL belongs to Chopard's own domain OR its CSOD career-site
 * host — the only two hosts that actually serve postings.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host === 'chopard.com' || host.endsWith('.chopard.com')) return true;
    if (host === CSOD_TENANT_HOST || host.endsWith('.csod.com')) return true;
    return false;
  } catch {
    return false;
  }
}

/* ── Category / experience / employment-type detection ───────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(it |informatique|informatica|digital|erp|développeur|developer|data)/.test(t)) return 'IT';
  if (/\b(vente|sales associate|boutique|retail|vendita|commerciale)/.test(t)) return 'Commerciale';
  if (/\b(marketing|communication|pr specialist|public relations)/.test(t)) return 'Marketing';
  if (/\b(ressources humaines|human resources|talent acquisition|rh )/.test(t)) return 'Risorse Umane';
  if (/\b(horloger|watchmaker|orologiaio|joaillier|jewel|production|manufactur)/.test(t)) return 'Produzione / Manifattura';
  if (/\b(finance|comptab|audit|contrôle de gestion)/.test(t)) return 'Finanza';
  if (/\b(legal|juridique|avvocat)/.test(t)) return 'Legale';
  if (/\b(chef de projet|project manager|responsable|manager|director|head of)/.test(t)) return 'Management';
  return 'Amministrazione';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(stagiaire|praktikant|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprenti|apprendista)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|manager|chef de|responsable)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(text = '') {
  const t = normalize(text);
  if (/\b(cdd|temps partiel|part.?time|teilzeit|tempo parziale)/.test(t)) return 'PART_TIME';
  if (/\b(cdi|temps plein|full.?time|vollzeit|tempo pieno)/.test(t)) return 'FULL_TIME';
  return 'OTHER';
}

/* ── Address resolution ───────────────────────────────────────
 * Use the HQ street/postal code only when the source names Meyrin — NEVER
 * gate on canton equality or replace a missing source city with the HQ.
 * See scripts/lib/staubli-job-parser.mjs `resolveAddress()` for the
 * canonical pattern this mirrors (canton-gating was a production bug
 * class: it stamps HQ's exact street address onto every job anywhere in
 * the same canton, even a different city).
 * ────────────────────────────────────────────────────────────── */
export function resolveAddress(city = '') {
  const cleanCity = normalizeSpace(city);
  if (!cleanCity) throw new Error('Chopard Swiss requisition has no source city.');
  const canton = inferSwissTargetCanton(cleanCity);
  if (!canton) throw new Error(`Chopard Swiss requisition has an unresolved source city: ${cleanCity}.`);
  const isHqCity = canton === HQ.canton && /^meyrin(?:\b|$)/i.test(cleanCity);
  return {
    city: cleanCity,
    postalCode: isHqCity ? HQ.postalCode : '',
    streetAddress: isHqCity ? HQ.streetAddress : '',
    region: canton === 'GE' ? 'Genève' : canton,
  };
}

/* ── CSOD requisition parsing ─────────────────────────────────── */

function buildPublicUrl(requisitionId) {
  return `https://${CSOD_TENANT_HOST}/ux/ats/careersite/${CSOD_CAREER_SITE_ID}/home/requisition/${requisitionId}?c=${CSOD_COMPANY_PARAM}&lang=${CSOD_CULTURE_NAME}`;
}

function parsePostingDate(raw = '') {
  // Tenant en-US reports publication as M/D/YYYY; validate the complete date.
  const match = typeof raw === 'string' ? raw.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/) : null;
  return sourcePostingDateFields(match
    ? `${match[3]}-${match[1].padStart(2, '0')}-${match[2].padStart(2, '0')}` : '');
}

/**
 * Fetch all Chopard CSOD requisitions worldwide, then filter to
 * Switzerland-only postings (locations[].country === 'CH').
 */
async function fetchChopardRequisitions() {
  return fetchCsodJobs(CSOD_TENANT_HOST, CSOD_CAREER_SITE_ID, {
    companyParam: CSOD_COMPANY_PARAM,
    cultureId: CSOD_CULTURE_ID,
    cultureName: CSOD_CULTURE_NAME,
    referer: `https://${CSOD_TENANT_HOST}/`,
  });
}

/**
 * Fetch and parse all Swiss Chopard jobs from the CSOD API.
 * Returns array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only sets source-locale fields. Other locales are filled
 * by the AI localization step of the translate-pending pipeline.
 */
export async function fetchAllChopardJobs() {
  console.log(`🔍 Fetching ${CHOPARD_COMPANY_NAME} jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const requisitions = await fetchChopardRequisitions();
  if (!requisitions || requisitions.length === 0) {
    if (isAuthoritativeEmptySnapshot(requisitions)) return requisitions;
    throw new Error('Chopard CSOD returned no requisitions without exact zero-total evidence.');
  }

  console.log(`   📋 Requisitions found (worldwide): ${requisitions.length}`);

  const jobs = [];
  const seen = new Set();
  let explicitlyForeignCount = 0;

  for (const raw of requisitions) {
    const locations = Array.isArray(raw?.locations) ? raw.locations : [];
    const swissLocations = locations.filter((location) => isChCountry(location?.country));
    if (swissLocations.length === 0) {
      const allCountriesExplicitlyForeign = locations.length > 0
        && locations.every((location) => (
          typeof location?.country === 'string'
          && location.country.trim()
          && isLocationExplicitlyForeign(location.country)
        ));
      if (allCountriesExplicitlyForeign) {
        explicitlyForeignCount += 1;
        continue;
      }
      throw new Error(`Chopard CSOD requisition ${raw?.requisitionId || '(missing ID)'} has no classifiable Swiss/foreign location.`);
    }

    const title = normalizeSpace(raw?.displayJobTitle || raw?.title || raw?.requisitionTitle || '');
    if (!title || title.length < 3) {
      throw new Error(`Chopard CSOD Swiss requisition ${raw?.requisitionId || '(missing ID)'} has no usable title.`);
    }

    const requisitionId = raw?.requisitionId;
    if (!requisitionId) throw new Error(`Chopard CSOD Swiss requisition "${title}" has no stable requisitionId.`);

    const publicUrl = buildPublicUrl(requisitionId);
    if (seen.has(publicUrl)) throw new Error(`Chopard CSOD repeated requisition URL ${publicUrl}.`);
    seen.add(publicUrl);

    const rawCity = swissLocations.find((location) => typeof location?.city === 'string' && location.city.trim())?.city || '';
    const { city, postalCode, streetAddress, region } = resolveAddress(rawCity);
    const location = city;
    const canton = region;

    const descriptionRaw = raw?.externalDescription || raw?.internalDescription || '';
    const descriptionText = normalizeSpace(stripHtml(descriptionRaw));
    if (!meetsSourceBodyFloor(descriptionText)) {
      throw new Error(`Chopard CSOD Swiss requisition ${requisitionId} has no usable source description.`);
    }
    const description = descriptionText;
    const sourceLang = detectLang(descriptionText || title, 'fr');

    const jobSlug = slugify(`${title} chopard ${location}`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);
    const employmentType = detectEmploymentType(`${title} ${descriptionText}`);

    const publication = parsePostingDate(raw?.postingEffectiveDate);

    const job = {
      // ── Required fields ──
      id: `${CHOPARD_KEY}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: CHOPARD_COMPANY_NAME,
      companyKey: CHOPARD_KEY,
      companyDomain: CHOPARD_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      location,
      canton,
      url: publicUrl,
      source: 'Chopard Dedicated Parser (Cornerstone OnDemand)',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: city || location,
      addressRegion: region || canton,
      streetAddress,
      postalCode,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: SECTOR,
      currency: 'CHF',
      featured: false,
      ...withLegacyPostingDay(publication),
      applyUrl: publicUrl,
      jobReqId: String(requisitionId),
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  if (jobs.length === 0 && explicitlyForeignCount === requisitions.length) {
    return markAuthoritativeEmptySnapshot([], `Chopard completed ${requisitions.length} requisitions and every location explicitly declared a non-CH country`);
  }
  if (jobs.length === 0) throw new Error('Chopard CSOD returned no Swiss jobs without explicit foreign-only evidence.');

  console.log(`\n📋 Total ${CHOPARD_COMPANY_NAME} Swiss jobs discovered: ${jobs.length}`);
  return jobs;
}
