#!/usr/bin/env node
/**
 * Global Sana job parser — Fetcher and job builder.
 *
 * Source: https://ch.talent.com/view?id=554547064889945322
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllChJobs()  — Fetch and parse all jobs
 *   - isChJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { copySpecFetchMetadata, createSpecUrlPolicy, fetchRuntimePage, loadSpec, runSpecInProduction } from './prospector/spec-crawler.mjs';
import { extractDetailFields, jsonLdBlocks } from './prospector/extract.mjs';
import { readExpiredSliceRows } from './expired-slice-store.mjs';
import {
  resolveSourceBackedSwissGeography,
  sourceBackedSwissGeographyFields,
} from './prospector/location-evidence.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const CH_KEY = 'ch';
export const CH_COMPANY_NAME = 'Global Sana';
export const CH_COMPANY_DOMAIN = 'ch.talent.com';

const CAREER_URL = 'https://globalsana.ch/karriere/';
const CH_SOURCE_JOB_URL = 'https://ch.talent.com/view?id=554547064889945322';
const CH_SOURCE_JOB_ID = new URL(CH_SOURCE_JOB_URL).searchParams.get('id');

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

export function talentPostingId(value = '', baseUrl) {
  try {
    const url = new URL(String(value).replace(/^url:/, ''), baseUrl);
    const ids = url.searchParams.getAll('id');
    if (url.origin === 'https://ch.talent.com' && !url.username && !url.password
      && url.pathname === '/view' && ids.length === 1 && /^\d+$/.test(ids[0])) return ids[0];
  } catch { /* malformed URL */ }
  return '';
}

export function talentEmployerName(html, pageUrl, postingUrl) {
  const id = talentPostingId(postingUrl);
  if (!id || talentPostingId(pageUrl) !== id) return '';
  const names = new Map();
  for (const node of jsonLdBlocks(html)) {
    const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
    if (!types.some((type) => normalize(type) === 'jobposting')
      || node.identifier?.value !== id) continue;
    if (node.url != null && talentPostingId(node.url, pageUrl) !== id) return '';
    const name = typeof node.hiringOrganization?.name === 'string'
      ? normalizeSpace(node.hiringOrganization.name) : '';
    names.set(normalize(name), name);
  }
  return names.size === 1 && !names.has('') ? names.values().next().value : '';
}

function isGlobalSana(name) {
  return normalize(name) === 'global sana ag';
}

function rowPostingId(row) {
  return talentPostingId(row?.url || row?.sourceIdentity);
}

export function reconcileTalentEmployerEvidence(existingJobs, freshJobs, evidence) {
  const freshIds = new Set(freshJobs.map(rowPostingId));
  const retiredSourceProof = [];
  const retained = [];
  for (const job of existingJobs) {
    const id = rowPostingId(job);
    if (id && freshIds.has(id)) continue;
    const verdict = evidence.get(id);
    if (verdict?.gone || (verdict?.employer && !isGlobalSana(verdict.employer))) {
      retiredSourceProof.push({
        job, definitive: true, reason: verdict.gone ? 'talent-posting-gone' : 'talent-different-employer',
      });
    } else if (isGlobalSana(verdict?.employer)) {
      const confirmed = { ...job, company: CH_COMPANY_NAME, companyDomain: CH_COMPANY_DOMAIN };
      delete confirmed.employerAttributionHold;
      retained.push(confirmed);
    } else {
      retained.push({ ...job, company: '', companyDomain: '', employerAttributionHold: true });
    }
  }

  return {
    jobs: [...freshJobs, ...retained],
    retiredSourceProof,
    projectArchiveRow(row) {
      const id = rowPostingId(row);
      if (!id && row.employerAttribution == null && !isChJob(row)) return row;
      const verified = id ? evidence.get(id)?.employer : '';
      const company = verified || (row.employerAttribution === 'verified' ? row.company : '');
      const { companySlug, companyWebsite, companyDomain, companyLogoUrl, ...archive } = row;
      return {
        ...archive,
        company,
        companyKey: isGlobalSana(company) ? CH_KEY : '',
        employerAttribution: company ? 'verified' : 'unverified',
      };
    },
  };
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Global Sana.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isChJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const explicitCompanyIdentity = Boolean(String(job?.companyKey || job?.company || '').trim());

  return (
    key === CH_KEY ||
    key.startsWith('ch-') ||
    company.includes('global sana') ||
    (!explicitCompanyIdentity && talentPostingId(job?.url) === CH_SOURCE_JOB_ID)
  );
}

/**
 * Validate that a URL belongs to Global Sana's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'ch.talent.com' || host.endsWith('.ch.talent.com');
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

/* ── Fetcher guidato dalla spec ───────────────────────────────
 * Spec: data/prospector/crawlers/{key}.json — seed, modalita' di estrazione e
 * template degli URL di dettaglio, appresi dalla pagina reale.
 */
async function fetchJobListings(spec, runtime, onEmployer) {
  return runSpecInProduction({
    ...spec,
    tenantScope: { nativeMarker: 'talentEmployerIdentity', expectedText: 'verified' },
  }, {
    ...runtime,
    detailExtractor(html, pageUrl, options) {
      const employer = talentEmployerName(html, pageUrl, options.recordUrl);
      if (employer) onEmployer(talentPostingId(options.recordUrl), employer);
      return {
        ...extractDetailFields(html, pageUrl, options),
        talentEmployerIdentity: isGlobalSana(employer) ? 'verified' : employer ? 'different-employer' : '',
      };
    },
  });
}

async function observeStoredTalentRows(spec, rows, evidence, runtime) {
  const urlPolicy = createSpecUrlPolicy(spec, { lookupImpl: runtime.lookupImpl });
  for (const row of rows) {
    const id = rowPostingId(row);
    if (!id || evidence.has(id)) continue;
    const url = String(row.url || row.sourceIdentity).replace(/^url:/, '');
    let gone = false;
    try {
      const page = await fetchRuntimePage(url, urlPolicy, {
        ...runtime,
        disableWafProxy: true,
        onPageFetchFailed(page) {
          gone = [404, 410].includes(page.status) && talentPostingId(page.url) === id;
        },
      });
      const employer = talentEmployerName(page.body, page.url, url);
      evidence.set(id, { employer });
    } catch {
      evidence.set(id, { gone });
    }
  }
}

/**
 * Fetch all Global Sana jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllChJobs({ existingJobs, expiredSliceDir, ...runtime } = {}) {
  console.log(`🔍 Fetching Global Sana jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const spec = loadSpec(CH_KEY);
  const evidence = new Map();
  const listings = await fetchJobListings(spec, runtime, (id, employer) => evidence.set(id, { employer }));
  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  for (const listing of listings) {
    // TODO: Extract fields from each listing.
    // Adapt these field names to match the actual API response.
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) continue;

    const sourceGeographyEvidence = {
      location: listing.location,
      addressLocality: listing.addressLocality,
      addressRegion: listing.addressRegion,
      addressCountry: listing.addressCountry,
      country: listing.country,
      postalCode: listing.postalCode,
      streetAddress: listing.streetAddress,
    };
    const resolvedGeography = resolveSourceBackedSwissGeography(listing);
    const geography = resolvedGeography
      && (typeof sourceBackedSwissGeographyFields === 'function'
        ? sourceBackedSwissGeographyFields(sourceGeographyEvidence, resolvedGeography)
        : resolvedGeography);
    // Required structured-data geography must come from the vacancy source.
    // Missing, foreign or non-specific values are not replaced with an HQ.
    if (!geography) continue;
    const {
      location,
      canton,
      addressLocality,
      addressRegion,
      addressCountry,
      postalCode,
      streetAddress,
    } = geography;
    const descriptionHtml = listing.description || '';
    const descriptionText = stripHtml(descriptionHtml);
    if (!descriptionText) continue;
    // The detail URL is the vacancy identity: falling back to the listing page
    // would give every posting the same `url`, `applyUrl` and `id` hash.
    if (!listing.url) continue;
    const publicUrl = listing.url;
    const employmentType = detectEmploymentType(listing.timeType || title);

    const sourceLang = detectLang(descriptionText || title, 'de');
    const jobSlug = slugify(`${title} ${location} ch ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `ch-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: CH_COMPANY_NAME,
      companyKey: CH_KEY,
      companyDomain: CH_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'Global Sana Dedicated Parser',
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
      ...mergeSourcePostingDates({}, listing),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  console.log(`\n📋 Total Global Sana jobs discovered: ${jobs.length}`);
  // A listing can be empty without a transport error. Only separate
  // per-posting observations can authorize retiring its stored rows.
  const listingOutcome = listings.fetchOutcome ?? null;
  if (!Array.isArray(existingJobs)
    || ![null, 'ok', 'filtered_empty', 'selector_miss'].includes(listingOutcome)) {
    return copySpecFetchMetadata(jobs, listings);
  }
  const legacyArchive = readExpiredSliceRows(CH_KEY, { dir: expiredSliceDir })
    .filter((row) => row.employerAttribution == null);
  await observeStoredTalentRows(spec, [...existingJobs, ...legacyArchive], evidence, runtime);
  const plan = reconcileTalentEmployerEvidence(existingJobs, jobs, evidence);
  console.log(`  🧾 Talent.com: ${plan.retiredSourceProof.length} definitively out of scope, `
    + `${plan.jobs.filter((job) => job.employerAttributionHold).length} held: employer unverified.`);
  return Object.assign(copySpecFetchMetadata(plan.jobs, listings), {
    retiredSourceProof: plan.retiredSourceProof,
    observedJobs: jobs,
    projectArchiveRow: plan.projectArchiveRow,
  });
}
