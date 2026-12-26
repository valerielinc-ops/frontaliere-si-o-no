#!/usr/bin/env node
/**
 * Klinik Südhang — psychiatric clinic for addiction therapy (Kirchlindach, BE).
 *
 * Public career site: https://www.suedhang.ch/karriere/offene-stellen/
 *
 * Klinik Südhang operates as the Bern-canton specialty hospital for
 * Suchttherapien (addiction therapy / Psychiatrie) in Kirchlindach plus
 * outpatient ambulatori in Bern, Biel, Burgdorf. Listed standalone in the
 * 2026-05 welches-spital inventory (BE, Psichiatria).
 *
 * The official jobs page is an Abacus SPA. Read its public publication
 * inventory instead of trying to extract vacancies from the app shell.
 */
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { fetchWithRetry, RETRYABLE_STATUS } from './transient-fetch.mjs';
import { resolveSpecRowSwissGeography, sourceBackedSwissJobAddressFields } from './prospector/location-evidence.mjs';
import { createHash } from 'node:crypto';
import { slugify } from './crawler-template.mjs';
import {
  decodeEntities,
  USER_AGENT,
  htmlToText,
  normalizeSpace,
  detectHealthcareCategory,
  detectHealthcareExperienceLevel,
} from './hospital-custom-html-helpers.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { resolveJobEmploymentTypes } from './job-employment-type.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const SUEDHANG_KEY = 'suedhang';
export const SUEDHANG_COMPANY_NAME = 'Klinik Südhang';
export const SUEDHANG_COMPANY_DOMAIN = 'suedhang.ch';

const LISTING_URL = 'https://www.suedhang.ch/karriere/offene-stellen/';
const ABACUS_PORTAL_URL = 'https://suedhang.jobportal.abaservices.ch/';
const LEGACY_DETAIL_PATH_RE = /^\/karriere\/offene-stellen\/[^/#?]+\/?$/i;
const ABACUS_DETAIL_PATH_RE = /^(?:\/[a-z]{2,3})?\/job-advertisement\/[^/?#]+(?:\/[^/?#]+)?\/?$/i;
const ABACUS_RELATIVE_HREF_RE = /^(?:\.?\/)?(?:[a-z]{2,3}\/)?job-advertisement\//i;

const PUBLICATION_PORTAL_ID = '2731a016-29a4-4ccd-a2f0-ab3d93ca45f8';
const OFFICIAL_BOARD = 'https://jobs.suedhang.ch/job-overview';
const PUBLICATION_URL = `https://api.jobportal.abaservices.ch/api/publication/publications/job-portal/${PUBLICATION_PORTAL_ID}/static-button?link=${encodeURIComponent(OFFICIAL_BOARD)}`;
const PUBLICATION_ID_RE = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const DESCRIPTION_FIELDS = ['Introduction', 'Tasks', 'Requirements', 'Benefits'];

/* ── Company Matchers ──────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

export function isSuedhangJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');
  return (
    key === SUEDHANG_KEY ||
    key.startsWith('suedhang') ||
    company.includes('südhang') ||
    company.includes('suedhang') ||
    url.includes('suedhang.ch') ||
    url.includes('suedhang.jobportal.abaservices.ch')
  );
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'suedhang.ch' ||
      host.endsWith('.suedhang.ch') ||
      host === 'suedhang.jobportal.abaservices.ch'
    );
  } catch {
    return false;
  }
}

/* ── Listing parser ────────────────────────────────────────── */

function parseListing(html = '') {
  const out = [];
  const seen = new Set();
  // The portal emits both absolute and relative links, with either quote
  // style. Resolve them before validating host and path so a same-shaped
  // external link cannot enter the crawl.
  const re = /<a\b[^>]*\bhref\s*=\s*(["'])([^"'<>]+)\1[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const rawHref = decodeEntities(m[2].trim());
    let parsedUrl;
    try {
      const baseUrl = ABACUS_RELATIVE_HREF_RE.test(rawHref)
        ? ABACUS_PORTAL_URL
        : LISTING_URL;
      parsedUrl = new URL(rawHref, baseUrl);
    } catch {
      continue;
    }
    if (parsedUrl.protocol !== 'https:' || !isTrustedDomain(parsedUrl.toString())) continue;
    if (!LEGACY_DETAIL_PATH_RE.test(parsedUrl.pathname) && !ABACUS_DETAIL_PATH_RE.test(parsedUrl.pathname)) continue;
    parsedUrl.hash = '';
    const url = parsedUrl.toString();
    if (seen.has(url)) continue;
    seen.add(url);
    const text = normalizeSpace(decodeEntities(m[3].replace(/<[^>]+>/g, ' ')));
    if (!text || text.length < 3) continue;
    out.push({ url, titleHint: text });
  }
  return out;
}

async function fetchPublications() {
  return fetchWithRetry(async () => {
    const response = await fetch(PUBLICATION_URL, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      const error = new Error(`Klinik Südhang publication API returned HTTP ${response.status}`);
      error.status = response.status;
      error.retryable = RETRYABLE_STATUS.has(response.status);
      throw error;
    }
    return response.json();
  }, { label: 'Klinik Südhang public publication inventory' });
}

function parsePublication(record) {
  const id = String(record?.PublicationId || '');
  const title = normalizeSpace(htmlToText(decodeEntities(String(record?.JobTitle || ''))));
  if (record?.AbacusJobPortalId !== PUBLICATION_PORTAL_ID || !PUBLICATION_ID_RE.test(id)
    || normalizeSpace(record.CompanyName) !== SUEDHANG_COMPANY_NAME || !title) {
    throw new Error('Klinik Südhang publication has an invalid tenant, identity or title');
  }

  const detail = new URL(String(record.PublicationUrlAbacusJobPortal || ''));
  if (detail.origin !== new URL(ABACUS_PORTAL_URL).origin || detail.pathname !== `/job-advertisement/${id}`
    || detail.username || detail.password) {
    throw new Error(`Klinik Südhang publication has an unverified detail URL: ${id}`);
  }
  detail.search = '';
  detail.hash = '';
  const url = detail.href;
  const sourceAddress = {
    addressLocality: record.PlaceOfWorkCity,
    postalCode: record.PlaceOfWorkZip,
    addressRegion: record.PlaceOfWorkState,
    addressCountry: record.PlaceOfWorkCountry,
  };
  const location = resolveSpecRowSwissGeography(sourceAddress);
  const address = location && sourceBackedSwissJobAddressFields(sourceAddress, location);
  const description = DESCRIPTION_FIELDS
    .map((field) => htmlToText(decodeEntities(String(record[field] || ''))).trim())
    .filter(Boolean).join('\n\n');
  if (!address || !meetsSourceBodyFloor(description)) {
    throw new Error(`Klinik Südhang publication has incomplete workplace or description evidence: ${id}`);
  }

  const sourceLang = normalize(record.PublicationLanguage);
  if (!['de', 'fr', 'it', 'en'].includes(sourceLang)) {
    throw new Error(`Klinik Südhang publication has no supported source language: ${id}`);
  }
  const slug = slugify(`${title} ${SUEDHANG_KEY} ch`);
  const urlHash = createHash('sha1').update(url).digest('hex').slice(0, 12);
  // Designation02 is the workload subtitle shown to applicants. The same
  // inventory set PositionLevelOfEmployment to 100 for every vacancy,
  // including the visible 40–50% and 50% roles.
  const workload = normalizeSpace(record.Designation02)
    .match(/^(\d{1,3})(?:\s*[-–—]\s*(\d{1,3}))?\s*%(?:\s+verhandelbar)?$/i);
  const pensumMin = Number(workload?.[1]);
  const pensumMax = Number(workload?.[2] ?? workload?.[1]);
  const hasWorkload = pensumMin > 0 && pensumMax >= pensumMin && pensumMax <= 100;
  let pensum = '';
  if (hasWorkload) {
    pensum = pensumMin === pensumMax ? `${pensumMin}%` : `${pensumMin}-${pensumMax}%`;
  }
  // The shared resolver interprets stated workloads consistently with the
  // job page. OTHER records missing source evidence, while the final
  // JobPosting emitter supplies its schema fallback when needed.
  const [employmentType = 'OTHER'] = resolveJobEmploymentTypes({}, pensum);
  const contract = employmentType === 'OTHER' ? 'other' : employmentType.toLowerCase().replace('_', '-');
  const workloadFields = hasWorkload ? { pensumMin, pensumMax, pensum } : {};

  return {
    id: `${SUEDHANG_KEY}-${urlHash}`,
    slug,
    slugByLocale: { [sourceLang]: slug },
    company: SUEDHANG_COMPANY_NAME,
    companyKey: SUEDHANG_KEY,
    companyDomain: SUEDHANG_COMPANY_DOMAIN,
    title,
    titleByLocale: { [sourceLang]: title },
    description,
    descriptionByLocale: { [sourceLang]: description },
    needsRetranslation: true,
    ...address,
    url,
    applyUrl: url,
    source: 'Klinik Südhang Dedicated Parser (Abacus JobPortal)',
    sourceLang,
    crawledAt: new Date().toISOString(),
    category: detectHealthcareCategory(title),
    ...workloadFields,
    contract,
    employmentType,
    experienceLevel: detectHealthcareExperienceLevel(title),
    sector: 'Sanità / Ospedali',
    currency: 'CHF',
    featured: false,
    ...sourcePostingDateFields(record.PublicationStartDateSortkey),
    requirements: [],
    requirementsByLocale: { [sourceLang]: [] },
  };
}

export async function fetchAllSuedhangJobs({ fetchInventory = fetchPublications } = {}) {
  const payload = await fetchInventory();
  if (!Array.isArray(payload)) throw new Error('Klinik Südhang publication API returned a non-array payload');
  if (payload.length === 0) {
    return markAuthoritativeEmptySnapshot([], 'Klinik Südhang official Abacus portal returned an empty publication array');
  }

  const jobs = payload.map(parsePublication);
  if (new Set(jobs.map((job) => job.id)).size !== jobs.length) {
    throw new Error('Klinik Südhang publication API returned duplicate vacancy URLs');
  }
  return jobs;
}

export { parseListing };
