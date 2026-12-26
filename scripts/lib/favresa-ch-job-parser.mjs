#!/usr/bin/env node
/**
 * Favre SA job parser — Fetcher and job builder.
 *
 * Sources: the Groupe R live vacancy index and the official Favre careers page.
 *
 * Exports the source fetcher and company matchers for the crawler template:
 *   - fetchAllFavresaChJobs()  — Fetch and parse all jobs
 *   - isFavresaChJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 */
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify } from './crawler-template.mjs';
import { mergeSourcePostingDates, sourcePostingDateFields } from './source-posting-date.mjs';
import { fetchHtml } from './hospital-custom-html-helpers.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { readAttr, scanMarkupStartTags } from './html-attr.mjs';
import { extractJobPostingsLd, jobPostingAddress, jobPostingDescriptionText } from './jsonld-jobposting.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import {
  sourceBackedSwissGeographyFields,
  resolveSpecRowSwissGeography,
} from './prospector/location-evidence.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const FAVRESA_CH_KEY = 'favresa-ch';
export const FAVRESA_CH_COMPANY_NAME = 'Favre SA';
export const FAVRESA_CH_COMPANY_DOMAIN = 'groupe-r.ch';

const GROUP_LISTING_URL = 'https://www.groupe-r.ch/emplois.html';
const CAREER_URL = 'https://www.favresa.ch/fr-ch/v2-emplois';
const GROUP_ORIGIN = new URL(GROUP_LISTING_URL).origin;

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Favre SA.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isFavresaChJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === FAVRESA_CH_KEY ||
    key.startsWith('favresa-ch-') ||
    company.includes('favre sa') ||
    url.includes('groupe-r.ch')
  );
}

/**
 * Validate that a URL belongs to Favre SA's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'groupe-r.ch' || host.endsWith('.groupe-r.ch');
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

function liveGroupDetailUrls(html) {
  const renderedGrid = scanMarkupStartTags(html, 'div').some(({ raw }) =>
    readAttr(raw, 'id') === 'jobs-grid' && readAttr(raw, 'data-ssr') === '1');
  if (!renderedGrid) throw new Error('Groupe R job listing lacks the rendered vacancy inventory');
  const urls = scanMarkupStartTags(html, 'a')
    .filter(({ raw }) => readAttr(raw, 'class').split(/\s+/).includes('job'))
    .map(({ raw }) => {
      const url = new URL(readAttr(raw, 'href'), GROUP_LISTING_URL);
      if (url.origin !== GROUP_ORIGIN || url.pathname !== '/emploi.html'
        || !/^\?id=\d+$/.test(url.search) || url.hash || url.username || url.password) {
        throw new Error('Groupe R job listing contains an unexpected vacancy URL');
      }
      return url.href;
    });
  return [...new Set(urls)];
}

async function fetchJobListings(fetchPage) {
  const urls = liveGroupDetailUrls(await fetchPage(GROUP_LISTING_URL));
  const listings = [];
  for (const url of urls) {
    const html = await fetchPage(url);
    // Groupe R shares the detail path across jobs and puts identity in ?id=.
    const matchingPostings = extractJobPostingsLd(html).filter((posting) => posting.url === url);
    const posting = matchingPostings.length === 1 ? matchingPostings[0] : null;
    const employer = normalizeSpace(posting?.hiringOrganization?.name);
    if (!employer) {
      throw new Error(`Groupe R vacancy detail has no unique confirmed employer and URL: ${url}`);
    }
    if (!/^Favre S\.?A\.?$/i.test(employer)) continue;
    const place = Array.isArray(posting.jobLocation) ? posting.jobLocation[0] : posting.jobLocation;
    listings.push({
      ...jobPostingAddress(posting),
      addressCountry: place?.address?.addressCountry,
      ...sourcePostingDateFields(posting.datePosted),
      description: jobPostingDescriptionText(posting.description),
      title: posting.title,
      timeType: posting.employmentType,
      url,
    });
  }
  if (listings.length) return listings;

  const careers = await fetchPage(CAREER_URL);
  const confirmedEmpty = scanMarkupStartTags(careers, 'h2').some(({ end }) =>
    /^\s*Aucun poste ouvert actuellement\s*<\/h2>/i.test(careers.slice(end)));
  if (!confirmedEmpty) throw new Error('Favre careers did not confirm a zero-vacancy inventory');
  return markAuthoritativeEmptySnapshot([], 'Favre confirms no open vacancy on its official careers page');
}

/**
 * Fetch all Favre SA jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllFavresaChJobs({ fetchPage = fetchHtml } = {}) {
  console.log(`🔍 Fetching Favre SA jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await fetchJobListings(fetchPage);
  if (!listings.length) return listings;

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  for (const listing of listings) {
    // TODO: Extract fields from each listing.
    // Adapt these field names to match the actual API response.
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) throw new Error('Favre vacancy has no source title');

    const sourceGeographyEvidence = {
      location: listing.location,
      addressLocality: listing.addressLocality,
      addressRegion: listing.addressRegion,
      addressCountry: listing.addressCountry,
      country: listing.country,
      postalCode: listing.postalCode,
      streetAddress: listing.streetAddress,
    };
    const resolvedGeography = resolveSpecRowSwissGeography(listing);
    const geography = resolvedGeography
      && (typeof sourceBackedSwissGeographyFields === 'function'
        ? sourceBackedSwissGeographyFields(sourceGeographyEvidence, resolvedGeography)
        : resolvedGeography);
    // Required structured-data geography must come from the vacancy source.
    // Missing, foreign or non-specific values are not replaced with an HQ.
    if (!geography) throw new Error('Favre vacancy has no verified Swiss workplace');
    const {
      location,
      canton,
      addressLocality,
      addressRegion,
      addressCountry,
      postalCode,
      streetAddress,
    } = geography;
    const descriptionText = listing.description;
    if (!meetsSourceBodyFloor(descriptionText)) throw new Error('Favre vacancy lacks source description');
    // The detail URL is the vacancy identity: falling back to the listing page
    // would give every posting the same `url`, `applyUrl` and `id` hash.
    const publicUrl = listing.url;
    const employmentType = detectEmploymentType(listing.timeType || title);

    const sourceLang = detectLang(descriptionText || title, 'fr');
    const jobSlug = slugify(`${title} ${location} favresa-ch ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `favresa-ch-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: FAVRESA_CH_COMPANY_NAME,
      companyKey: FAVRESA_CH_KEY,
      companyDomain: FAVRESA_CH_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'Favre SA Dedicated Parser',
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

  console.log(`\n📋 Total Favre SA jobs discovered: ${jobs.length}`);
  return jobs;
}
