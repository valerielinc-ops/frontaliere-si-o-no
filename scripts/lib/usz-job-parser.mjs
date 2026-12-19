#!/usr/bin/env node
/**
 * Universitätsspital Zürich (USZ) job parser — Prospective.ch API.
 *
 * Public career site: https://jobs.usz.ch/?lang=de
 *   - Renders an SPA shell that hydrates from the Prospective tenant 1001134
 *     career-center bundle (`/careercenter/1001134/...`).
 * API: https://ohws.prospective.ch/public/v1/medium/1001134/jobs?lang=de&offset=0&limit=100
 *   Same JSON shape as KSGR / Agroscope / Jumbo:
 *     { medium_id, total, jobs: [{ id, hk_id, viewkey, title, attributes, szas, links }] }
 *   Apply links inside `szas.sza_apply_link` redirect to SuccessFactors career5
 *   (`career?company=USZ&career_ns=job_application&career_job_req_id=...`),
 *   but the LISTING side is fully fetchable as JSON — no Playwright needed.
 *
 * Detail page: `links.directlink` returns an HTTPS URL on `jobs.usz.ch/...` —
 * the description source: the `szas.*` listing text is only part of the
 * rendered vacancy (see the end of `fetchAllUszJobs`).
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllUszJobs()  — Fetch and parse all jobs across pages
 *   - isUszJob()         — Match jobs belonging to USZ
 *   - isTrustedDomain()  — Validate URLs belong to USZ / Prospective tenant
 *   - USZ_KEY / _COMPANY_NAME / _COMPANY_DOMAIN constants
 */
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { isAuthoritativeEmptySnapshot, markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { assertJsonListShape } from './assert-json-list-shape.mjs';
import { dropRepostedListings, enrichProspectiveJobsFromDetailPages } from './prospective-ch-job-parser-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const USZ_KEY = 'usz';
export const USZ_COMPANY_NAME = 'Universitätsspital Zürich (USZ)';
export const USZ_COMPANY_DOMAIN = 'usz.ch';

const PROSPECTIVE_TENANT = '1001134';
const API_BASE = `https://ohws.prospective.ch/public/v1/medium/${PROSPECTIVE_TENANT}/jobs`;
const API_LANG = 'de';
const PAGE_SIZE = 100;
const CAREER_URL = 'https://jobs.usz.ch/?lang=de';

const USER_AGENT = process.env.JOBS_CRAWLER_USER_AGENT
  || 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Universitätsspital Zürich (USZ).
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isUszJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === USZ_KEY ||
    key.startsWith('usz') ||
    company.includes('universitätsspital zürich') ||
    company.includes('universitatsspital zurich') ||
    company === 'usz' ||
    url.includes('usz.ch') ||
    url.includes('jobs.usz.ch') ||
    url.includes(`/${PROSPECTIVE_TENANT}/`)
  );
}

/**
 * Validate that a URL belongs to Universitätsspital Zürich (USZ).
 * Trusts the public domains and the Prospective career-center tenant
 * + the SuccessFactors career5 apply URL pipeline (`pipeline=usz`).
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host === 'usz.ch' || host.endsWith('.usz.ch')) return true;
    if (host === 'jobs.usz.ch') return true;
    if (host === 'ohws.prospective.ch' && rawUrl.includes(`/${PROSPECTIVE_TENANT}/`)) return true;
    if (host === 'career5.successfactors.eu' && /[?&]company=USZ\b/i.test(rawUrl)) return true;
    return false;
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

/* ── Prospective API Client ────────────────────────────────── */

async function fetchProspectivePage(offset = 0) {
  const url = `${API_BASE}?lang=${API_LANG}&offset=${offset}&limit=${PAGE_SIZE}`;
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJobListings() {
  const all = [];
  const seenIds = new Set();
  let offset = 0;
  let total = null;
  let pageCount = 0;
  while (total === null || offset < total) {
    if (pageCount >= 1000) throw new Error('USZ Prospective pagination exceeded its page safety cap');
    console.log(`  📄 Fetching offset=${offset} (limit=${PAGE_SIZE})...`);
    const data = await fetchProspectivePage(offset);
    if (!Array.isArray(data?.jobs)) throw new Error('USZ Prospective page omitted the jobs array');
    const items = assertJsonListShape(data, { key: 'jobs', source: 'usz' });
    const rawPageTotal = data?.total;
    const pageTotal = Number(rawPageTotal);
    if (rawPageTotal == null || (typeof rawPageTotal === 'string' && !rawPageTotal.trim())
      || !Number.isSafeInteger(pageTotal) || pageTotal < 0) {
      throw new Error('USZ Prospective page omitted a valid total count');
    }
    if (total === null) total = pageTotal;
    else if (pageTotal !== total) throw new Error(`USZ Prospective total changed from ${total} to ${pageTotal}`);
    if (items.length > PAGE_SIZE || offset + items.length > total) {
      throw new Error(`USZ Prospective page at offset=${offset} exceeded its declared coverage`);
    }
    if (items.length === 0) {
      if (offset !== total) throw new Error(`USZ Prospective pagination stopped at ${offset}/${total}`);
      break;
    }
    for (const item of items) {
      const id = String(item?.id ?? item?.hk_id ?? '').trim();
      if (!id) throw new Error(`USZ Prospective row at offset=${offset} is missing its stable ID`);
      if (seenIds.has(id)) throw new Error(`USZ Prospective returned duplicate job ID ${id}`);
      seenIds.add(id);
    }
    all.push(...items);
    offset += items.length;
    pageCount += 1;
    if (offset < total && items.length < PAGE_SIZE) {
      throw new Error(`USZ Prospective short page left ${total - offset} declared rows unobserved`);
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  if (total === null || offset !== total || all.length !== total || seenIds.size !== total) {
    throw new Error(`USZ Prospective snapshot incomplete: fetched ${seenIds.size}/${total ?? 'unknown'} unique rows`);
  }
  console.log(`  ✓ Total Prospective jobs (raw): ${all.length} (API total=${total})`);
  if (total === 0) return markAuthoritativeEmptySnapshot([], 'USZ Prospective API returned total=0 and jobs=[]');
  return all;
}

/* ── Prospective record helpers ───────────────────────────── */

function normalizeSpaceLocal(value = '') {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

export function resolveUszLocation(job = {}) {
  // `sza_location.city` is vacancy-specific (for example, `8091 Zürich`).
  // Prospective attribute "65" is a campus facet (`USZ Campus`, `USZ
  // Stettbach`) and must only be the fallback: preferring it turns every
  // Zürich vacancy into the non-geographic label "Campus".
  const cityRaw = normalizeSpaceLocal(job?.szas?.['sza_location.city'] || '');
  if (cityRaw) {
    const city = normalizeSpaceLocal(cityRaw)
      .replace(/^\d{4}\s+/, '')
      .split(/[,\n]/, 1)[0];
    if (city) return city;
  }

  const attrs = job?.attributes || {};
  const campus = Array.isArray(attrs['65']) ? attrs['65'][0] : '';
  if (campus) return normalizeSpaceLocal(campus).replace(/^USZ\s+/i, '') || 'Zürich';
  return 'Zürich';
}

function pickPostalCode(job = {}) {
  const cityRaw = String(job?.szas?.['sza_location.city'] || '').trim();
  const m = cityRaw.match(/\b(\d{4})\s+/);
  return m ? m[1] : '8091';
}

function buildDescription(job = {}) {
  const szas = job?.szas || {};
  const parts = [];
  const intro = normalizeSpaceLocal(szas.sza_introduction || '');
  if (intro) parts.push(intro);
  const tasks = stripHtml(szas.sza_tasks || '');
  if (tasks) parts.push(`Aufgaben:\n${tasks}`);
  const reqs = stripHtml(szas.sza_requirements || '');
  if (reqs) parts.push(`Anforderungen:\n${reqs}`);
  const benefits = stripHtml(szas.sza_benefits || '');
  if (benefits) parts.push(`Wir bieten:\n${benefits}`);
  return parts.join('\n\n');
}

function pickEmploymentType(job = {}) {
  const min = Number(job?.szas?.['sza_pensum.min'] || 0);
  const max = Number(job?.szas?.['sza_pensum.max'] || 0);
  if (max > 0 && max < 90) return 'PART_TIME';
  if (min >= 90 || max >= 90) return 'FULL_TIME';
  const attrPensum = (job?.attributes?.['30'] || []).join(' ').toLowerCase();
  if (/teilzeit|part/i.test(attrPensum)) return 'PART_TIME';
  if (/vollzeit|full/i.test(attrPensum)) return 'FULL_TIME';
  return 'OTHER';
}

/**
 * Fetch all Universitätsspital Zürich (USZ) jobs.
 * Returns an array of ParsedJob objects (source-locale = de).
 */
export async function fetchAllUszJobs() {
  console.log(`🔍 Fetching ${USZ_COMPANY_NAME} jobs`);
  console.log(`   Source: ${API_BASE} (Prospective tenant ${PROSPECTIVE_TENANT})\n`);

  const listings = await fetchJobListings();
  if (!listings || listings.length === 0) {
    if (isAuthoritativeEmptySnapshot(listings)) return listings;
    throw new Error('USZ Prospective API returned no listings without a verified empty total');
  }

  const jobs = [];
  for (const listing of listings) {
    const szas = listing?.szas || {};
    const title = normalizeSpaceLocal(szas.sza_title || listing.title || '');
    if (!title || title.length < 3) throw new Error(`USZ Prospective row ${listing?.id ?? listing?.hk_id ?? '(unknown)'} has no usable title`);

    const directLink = normalizeSpaceLocal(listing?.links?.directlink || '');
    const applyLink = normalizeSpaceLocal(szas.sza_apply_link || '');
    const publicUrl = directLink || applyLink || CAREER_URL;
    const location = resolveUszLocation(listing);
    const canton = inferSwissTargetCanton(location) || 'ZH';
    const descriptionText = buildDescription(listing);

    const sourceLang = detectLang(descriptionText || title, 'de');
    const jobSlug = slugify(`${title} ${USZ_KEY} ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    // This tenant has no verified listing publication field.
    // start_date and modification timestamps are not publication evidence.
    const publication = sourcePostingDateFields();

    const job = {
      id: `${USZ_KEY}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: USZ_COMPANY_NAME,
      companyKey: USZ_KEY,
      companyDomain: USZ_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText || `${title} — ${USZ_COMPANY_NAME}`,
      descriptionByLocale: { [sourceLang]: descriptionText || `${title} — ${USZ_COMPANY_NAME}` },
      location,
      canton,
      url: publicUrl,
      source: 'USZ Dedicated Parser (Prospective API)',
      sourceLang,
      crawledAt: new Date().toISOString(),

      addressLocality: location,
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      postalCode: pickPostalCode(listing),
      category: detectCategory(title),
      contract: 'full-time',
      employmentType: pickEmploymentType(listing),
      experienceLevel: detectExperienceLevel(title),
      sector: 'Sanità / Ospedali',
      currency: 'CHF',
      featured: false,
      ...publication,
      applyUrl: applyLink || publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  // The listing payload is 34-41 % of the rendered vacancy (audit 2026-09-29):
  // "Unsere Benefits" and the "Weitere Auskünfte" details exist only on the directlink page, which becomes the description
  // source; the listing text stays the per-job fallback.
  const { pageDescribed } = await enrichProspectiveJobsFromDetailPages(jobs, { isTrustedDomain, label: USZ_COMPANY_NAME, includePostingDate: true });
  const unique = dropRepostedListings(jobs, USZ_COMPANY_NAME, { pageDescribed });
  console.log(`\n📋 Total ${USZ_COMPANY_NAME} jobs discovered: ${unique.length}`);
  return unique;
}
