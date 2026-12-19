#!/usr/bin/env node
/**
 * Union Bancaire Privée job parser — Fetcher and job builder.
 *
 * Source: https://www.ubp.com/en/careers
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllUbpJobs()  — Fetch and parse all jobs
 *   - isUbpJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { sourcePostingDateCandidatesFields } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang, isLocationExplicitlyForeign } from './dedicated-crawler-common.mjs';
import { assertJsonListShape } from './assert-json-list-shape.mjs';
import { isAuthoritativeEmptySnapshot, markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { getCompanyDefaults } from './crawler-location-config.mjs';
import { inferSwissTargetCanton, inferAnyCanton } from './target-swiss-locations.mjs';
import { meetsSourceBodyFloor, sourceBodyWordCount } from './source-body-floor.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const UBP_KEY = 'ubp';
export const UBP_COMPANY_NAME = 'Union Bancaire Privée';
export const UBP_COMPANY_DOMAIN = 'ubp.com';

// The Oracle HCM tenant linked by UBP no longer resolves. This canonical
// employer page is live and is the safe application fallback until UBP
// publishes a replacement job portal.
export const UBP_CAREERS_URL = 'https://www.ubp.com/en/about-us/careers/experienced-professionals';
const CAREER_URL = UBP_CAREERS_URL;
const BASE_URL = 'https://www.ubp.com';
const HQ = getCompanyDefaults('ubp');

/**
 * UBP uses Oracle Cloud HCM. Their careers page links to an external Oracle
 * HCM portal. We query the Oracle HCM REST API directly (same pattern as
 * the EFG crawler) to discover individual job requisitions with proper URLs.
 *
 * Oracle HCM REST API base:
 *   .eu domain (linked from ubp.com): iaadtu.fa.ocs.oraclecloud.eu — DNS dead
 *   .com domain (fallback):           iaadtu.fa.ocs.oraclecloud.com — may 503
 *
 * When the Oracle portal is unreachable, the crawler returns [] gracefully.
 */
const ORACLE_BASES = [
  'https://iaadtu.fa.ocs.oraclecloud.com',
  'https://iaadtu.fa.ocs.oraclecloud.eu',
];
const ORACLE_SITE = 'CX_1';
const ORACLE_ITEMS_PER_PAGE = 25;
const ORACLE_MAX_PAGES = 10;

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Union Bancaire Privée.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isUbpJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === UBP_KEY ||
    key.startsWith('ubp') ||
    company.includes('union bancaire privée') ||
    url.includes('ubp.com')
  );
}

/**
 * Validate that a URL belongs to Union Bancaire Privée's domain.
 * Includes Oracle HCM domains since UBP job URLs point there.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'ubp.com' ||
      host.endsWith('.ubp.com') ||
      (host.startsWith('iaadtu.') && host.includes('oraclecloud.'))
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

/* ── Oracle HCM REST API helpers ──────────────────────────── */

/**
 * Fetch JSON from a URL with timeout and error handling.
 */
async function fetchJson(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await globalThis.fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
      },
    });
    if (!res.ok) {
      console.warn(`   ⚠️ HTTP ${res.status} from ${url}`);
      return null;
    }
    const text = await res.text();
    if (!text) return null;
    return JSON.parse(text);
  } catch (err) {
    console.warn(`   ⚠️ fetchJson failed for ${url}: ${err.message}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Build the public detail URL for a given Oracle HCM requisition.
 */
function buildOracleDetailUrl(oracleBase, requisitionId) {
  return `${oracleBase}/hcmUI/CandidateExperience/en/sites/${ORACLE_SITE}/job/${requisitionId}`;
}

/**
 * Fetch full requisition detail payload from Oracle HCM.
 * Contains ExternalDescriptionStr with the full HTML description.
 */
async function fetchRequisitionDetails(oracleBase, requisitionId) {
  const id = String(requisitionId || '').trim();
  if (!id) throw new Error('UBP detail request is missing its requisition ID');
  const url = `${oracleBase}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails/${encodeURIComponent(id)}?onlyData=true`;
  const payload = await fetchJson(url);
  if (!payload || typeof payload !== 'object') throw new Error(`Oracle HCM detail request failed for UBP requisition ${id}`);
  return payload;
}

/**
 * Query the Oracle HCM REST API for UBP job requisitions.
 * Tries each Oracle base URL in order until one works.
 * Returns { oracleBase, requisitions } only after matching the stable total
 * count and unique requisition IDs; incomplete hosts are retried from page 1.
 */
async function fetchOracleRequisitions() {
  let lastFailure = 'no Oracle base returned a complete response';
  for (const oracleBase of ORACLE_BASES) {
    console.log(`   Trying Oracle HCM API at ${oracleBase}...`);
    lastFailure = `Oracle HCM API at ${oracleBase} did not complete`;
    const allRequisitions = [];
    const seenIds = new Set();
    let offset = 0;
    let totalCount = null;
    let complete = false;

    for (let page = 1; page <= ORACLE_MAX_PAGES; page++) {
      const apiUrl = `${oracleBase}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=${ORACLE_SITE},facetsList=LOCATIONS,limit=${ORACLE_ITEMS_PER_PAGE},offset=${offset},sortBy=POSTING_DATES_DESC`;

      const data = await fetchJson(apiUrl);
      const searchItem = Array.isArray(data?.items) ? data.items[0] : null;
      if (!searchItem || typeof searchItem !== 'object') {
        lastFailure = `Oracle HCM API at ${oracleBase} omitted its page envelope at offset=${offset}`;
        console.warn(`   ⚠️ ${lastFailure}`);
        break;
      }

      const rawPageTotal = searchItem.TotalJobsCount;
      const pageTotal = Number(rawPageTotal);
      if (rawPageTotal == null || (typeof rawPageTotal === 'string' && !rawPageTotal.trim())
        || !Number.isSafeInteger(pageTotal) || pageTotal < 0) {
        lastFailure = `Oracle HCM API at ${oracleBase} omitted a valid TotalJobsCount at offset=${offset}`;
        console.warn(`   ⚠️ ${lastFailure}`);
        break;
      }
      if (totalCount === null) {
        totalCount = pageTotal;
        console.log(`   📊 Total jobs reported by Oracle API: ${totalCount}`);
      } else if (pageTotal !== totalCount) {
        lastFailure = `Oracle HCM total changed from ${totalCount} to ${pageTotal} at offset=${offset}`;
        console.warn(`   ⚠️ ${lastFailure}`);
        break;
      }

      if (!Array.isArray(searchItem.requisitionList)) {
        assertJsonListShape(searchItem, { key: 'requisitionList', source: UBP_KEY });
        lastFailure = `Oracle HCM API at ${oracleBase} omitted requisitionList at offset=${offset}`;
        console.warn(`   ⚠️ ${lastFailure}`);
        break;
      }

      const requisitions = assertJsonListShape(searchItem, { key: 'requisitionList', source: UBP_KEY });
      if (requisitions.length > ORACLE_ITEMS_PER_PAGE || offset + requisitions.length > totalCount) {
        lastFailure = `Oracle HCM page at offset=${offset} exceeded its declared coverage`;
        console.warn(`   ⚠️ ${lastFailure}`);
        break;
      }
      if (requisitions.length === 0) {
        if (offset !== totalCount) {
          lastFailure = `Oracle HCM pagination stopped at ${offset}/${totalCount}`;
          console.warn(`   ⚠️ ${lastFailure}`);
          break;
        }
        complete = true;
        break;
      }

      let rowFailure = null;
      for (const req of requisitions) {
        const id = String(req?.Id ?? '').trim();
        if (!id) {
          rowFailure = `Oracle HCM page at offset=${offset} contains a requisition without Id`;
          break;
        }
        if (seenIds.has(id)) {
          rowFailure = `Oracle HCM returned duplicate requisition Id ${id}`;
          break;
        }
        seenIds.add(id);
        allRequisitions.push(req);
      }
      if (rowFailure) {
        lastFailure = rowFailure;
        console.warn(`   ⚠️ ${rowFailure}`);
        break;
      }
      console.log(`   📄 Page ${page}: ${requisitions.length} requisitions (offset=${offset})`);

      offset += requisitions.length;
      if (offset === totalCount) {
        complete = true;
        break;
      }
      if (requisitions.length < ORACLE_ITEMS_PER_PAGE) {
        lastFailure = `Oracle HCM returned a short page at ${offset}/${totalCount}`;
        console.warn(`   ⚠️ ${lastFailure}`);
        break;
      }
      if (page === ORACLE_MAX_PAGES) {
        lastFailure = `Oracle HCM exceeded its ${ORACLE_MAX_PAGES}-page safety cap at ${offset}/${totalCount}`;
        console.warn(`   ⚠️ ${lastFailure}`);
        break;
      }

      await new Promise((r) => setTimeout(r, 300));
    }

    if (complete && totalCount !== null && offset === totalCount && allRequisitions.length === totalCount && seenIds.size === totalCount) {
      console.log(`   ✅ ${allRequisitions.length} complete requisitions from ${oracleBase}`);
      const requisitions = totalCount === 0
        ? markAuthoritativeEmptySnapshot([], `Oracle HCM reported TotalJobsCount=0 for ${UBP_KEY}`)
        : allRequisitions;
      return { oracleBase, requisitions };
    }
    if (complete) lastFailure = `Oracle HCM snapshot reconciled ${seenIds.size}/${totalCount ?? 'unknown'} unique requisitions`;
  }

  throw new Error(`Could not obtain a complete UBP Oracle HCM snapshot: ${lastFailure}`);
}

/* ── Fetch + Parse ─────────────────────────────────────────── */

/**
 * Fetch all Union Bancaire Privée jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * Strategy:
 *  1. Query Oracle HCM REST API directly (same pattern as EFG crawler)
 *  2. For each requisition, build a proper detail URL and fetch description
 *  3. Abort when Oracle HCM cannot provide a complete, reconciled snapshot
 *
 * The old approach of scraping ubp.com/en/careers HTML was producing
 * false-positive jobs from navigation links ("Our job offers") because the
 * careers page contains no actual job listings — only a link to the
 * external Oracle HCM portal.
 */
export async function fetchAllUbpJobs() {
  console.log(`🔍 Fetching Union Bancaire Privée jobs`);
  console.log(`   Oracle HCM site: ${ORACLE_SITE}`);
  console.log(`   Careers page: ${CAREER_URL}\n`);

  const result = await fetchOracleRequisitions();
  if (isAuthoritativeEmptySnapshot(result.requisitions)) return result.requisitions;

  const { oracleBase, requisitions } = result;
  console.log(`\n📋 Fetching details for ${requisitions.length} requisitions...`);

  const jobs = [];
  let withoutBody = 0;
  for (const req of requisitions) {
    const reqId = String(req.Id || '');
    const title = normalizeSpace(req.Title || '');
    if (!title || title.length < 3 || !reqId) {
      throw new Error(`UBP requisition ${reqId || '(missing ID)'} has no usable title or stable Id`);
    }

    const publicUrl = buildOracleDetailUrl(oracleBase, reqId);

    // Extract location from Oracle HCM data — infer actual canton, don't default
    // to HQ canton for foreign cities (e.g. London, Geneva)
    const primaryLoc = req.PrimaryLocation || '';
    const rawLocation = normalizeSpace(primaryLoc) || HQ?.city || 'Lugano';
    const isForeignLoc = isLocationExplicitlyForeign(rawLocation);
    const canton = inferAnyCanton(rawLocation) || (isForeignLoc ? '' : (HQ?.canton || ''));

    // Full description from the detail API; the requisition's own
    // ShortDescriptionStr is the source's text too, but only published when
    // it clears the same floor. Nothing else is published (issue 5253): no
    // "Position at UBP … leading private banks" sentence. A job without a
    // body stays out of this run, so the standard pipeline keeps the body
    // stored from the source under its miss grace, and a job never read is
    // not published.
    const detailPayload = await fetchRequisitionDetails(oracleBase, reqId);
    const desc = [
      stripHtml(detailPayload?.ExternalDescriptionStr || ''),
      stripHtml(req.ShortDescriptionStr || ''),
    ].find((text) => meetsSourceBodyFloor(text)) || '';
    if (!desc) {
      withoutBody += 1;
      console.log(`  ⏭️ ${title}: no source body (${sourceBodyWordCount(stripHtml(detailPayload?.ExternalDescriptionStr || ''))} words) — not published in this run`);
      continue;
    }

    const sourceLang = detectLang(desc, 'en');
    const jobSlug = slugify(`${title} ubp ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const postingDates = sourcePostingDateCandidatesFields([req.PostedDate, detailPayload?.ExternalPostedStartDate]);


    const job = {
      id: `ubp-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: UBP_COMPANY_NAME,
      companyKey: UBP_KEY,
      companyDomain: UBP_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: desc,
      descriptionByLocale: { [sourceLang]: desc },
      location: rawLocation,
      canton,
      url: publicUrl,
      source: 'Union Bancaire Privée Oracle HCM API',
      sourceLang,
      crawledAt: new Date().toISOString(),
      addressLocality: rawLocation,
      addressRegion: canton || (HQ?.addressRegion || ''),
      addressCountry: isForeignLoc ? '' : 'CH',
      country: isForeignLoc ? '' : 'CH',
      postalCode: canton ? (HQ?.postalCode || '6900') : '',
      category: detectCategory(title),
      contract: detectEmploymentType(req.TimeType || title) === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType: detectEmploymentType(req.TimeType || title),
      experienceLevel: detectExperienceLevel(title),
      sector: 'Banca / Gestione patrimoniale',
      currency: 'CHF',
      featured: false,
      ...postingDates,
      applyUrl: UBP_CAREERS_URL,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
    await new Promise((r) => setTimeout(r, 300));
  }

  console.log(`\n📋 Total Union Bancaire Privée jobs discovered: ${jobs.length}`);
  if (withoutBody > 0) console.log(`   Without a source body: ${withoutBody}/${requisitions.length}`);
  return jobs;
}
