#!/usr/bin/env node
/**
 * Medimeo AG job parser — Fetcher and job builder.
 *
 * Source: https://medimeo.ch/offene-jobs/
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllMedimeoJobs()  — Fetch and parse all jobs
 *   - isMedimeoJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { inferSwissTargetCanton, normalizeSwissCantonCode } from './target-swiss-locations.mjs';
import { sourcePostingUrlHref } from './job-identity.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { copySpecFetchMetadata, loadSpec, runSpecInProduction } from './prospector/spec-crawler.mjs';
import { classifyCountryValue } from './prospector/country-inventory.mjs';
import { extractDetailFields } from './prospector/extract.mjs';
import {
  resolveSourceBackedSwissGeography,
  sourceBackedSwissGeographyFields,
} from './prospector/location-evidence.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const MEDIMEO_KEY = 'medimeo';
export const MEDIMEO_COMPANY_NAME = 'Medimeo AG';
export const MEDIMEO_COMPANY_DOMAIN = 'medimeo.ch';

const CAREER_URL = 'https://medimeo.ch/offene-jobs/';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function hasConflictingCountryEvidence(evidence) {
  const identities = [evidence.addressCountry, evidence.country]
    .map((value) => classifyCountryValue(value))
    .filter((identity) => identity !== 'unknown');
  return new Set(identities).size > 1;
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Medimeo AG.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isMedimeoJob(job) {
  // Only the crawler key says which slice owns a record: the company name and
  // the domain are also on aggregator rows of the same vacancies.
  const key = normalize(job?.companyKey || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return key === MEDIMEO_KEY;
}

/**
 * Validate that a URL belongs to Medimeo AG's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'medimeo.ch' || host.endsWith('.medimeo.ch');
  } catch {
    return false;
  }
}

/**
 * Medimeo also advertises broad jobs in the Ostschweiz/Liechtenstein area.
 * The shared Swiss geography gate intentionally rejects that mixed location
 * because it cannot prove a Swiss canton for the vacancy. That is an expected
 * source filter, not a failed detail extraction; exclude it from the detail
 * completeness denominator while retaining the fail-closed behavior for
 * missing or broken detail pages.
 */
export function isMedimeoExpectedDetailFilter({ reason, decision, detail, descriptionSufficient } = {}) {
  return reason === 'geography' && (
    decision?.explicitlyForeign === true
    || (detail?.unresolvedDeclaredWorkplace === true && descriptionSufficient === true)
  );
}

/**
 * Resolve a Medimeo listing's source-backed geography. The detail extractor
 * may expose a broad display region (for example `Region Basel`) in
 * `addressLocality` while the location string itself is a valid canton signal.
 * Try the complete evidence first, then retry without that broad structured
 * locality/region pair so it cannot veto the already source-backed location.
 */
export function resolveMedimeoGeography(listing = {}) {
  if (listing.unresolvedDeclaredWorkplace === true) return null;
  const evidence = {
    location: listing.location || listing.addressLocality,
    addressLocality: listing.addressLocality,
    addressRegion: listing.addressRegion,
    addressCountry: listing.addressCountry,
    country: listing.country,
    postalCode: listing.postalCode,
    streetAddress: listing.streetAddress,
  };
  // `addressCountry` and `country` are independent source fields. Never let
  // the preferred Swiss field hide a contradictory foreign field before the
  // fallback re-resolves the location.
  if (hasConflictingCountryEvidence(evidence)) return null;

  const structuredCanton = normalizeSwissCantonCode(evidence.addressRegion);
  if (structuredCanton) {
    // An explicit structured canton must agree with the independently parsed
    // locality. Otherwise a wrong region (for example ZH on a Lugano listing)
    // would be accepted merely because the locality is absent from the
    // structured address fields.
    const locationOnly = resolveSourceBackedSwissGeography({
      location: evidence.location,
      addressLocality: evidence.addressLocality,
      addressCountry: evidence.addressCountry || evidence.country,
      postalCode: evidence.postalCode,
      streetAddress: evidence.streetAddress,
    });
    if (locationOnly?.canton && locationOnly.canton !== structuredCanton) return null;
  }

  const resolved = resolveSourceBackedSwissGeography({
    ...listing,
    location: evidence.location,
    addressLocality: listing.addressLocality,
    addressRegion: listing.addressRegion,
    addressCountry: listing.addressCountry,
    country: listing.country,
    postalCode: listing.postalCode,
    streetAddress: listing.streetAddress,
  });
  if (resolved) return resolved;

  // The fallback is only for a Swiss country plus a verified canton marker:
  // never let it override a foreign country/region conflict by re-inferencing
  // a canton from a broad display string.
  const country = String(evidence.addressCountry || evidence.country || '').trim().toLowerCase();
  const region = String(evidence.addressRegion || '').trim();
  const swissCountry = new Set(['ch', 'switzerland', 'schweiz', 'suisse', 'svizzera', 'svizra']).has(country);
  if (!swissCountry || (region && !normalizeSwissCantonCode(region))) return null;

  return resolveSourceBackedSwissGeography({
    location: evidence.location,
    addressCountry: evidence.addressCountry || evidence.country,
    postalCode: evidence.postalCode,
    streetAddress: evidence.streetAddress,
  });
}

/* ── Location line ─────────────────────────────────────────── */

const LOCATION_LINE_RE = /class="ion-ios-pin"><\/i><\/div>\s*<div class="content"><p>([\s\S]*?)<\/p>/;

/** Canton named by the location line under the title; '' for none, or for two. */
export function cantonOfMedimeoLocationLine(line = '') {
  if (isMedimeoRegionMenu(line) || PROXIMITY_LINE_RE.test(line)) return '';
  const resolved = resolveSourceBackedSwissGeography({ location: line, addressCountry: 'CH' })?.canton || '';
  const named = inferSwissTargetCanton(line) || '';
  if (resolved && named && resolved !== named) return '';
  return resolved || named;
}

// Sentences that say where the practice is, not what is near it ("Zürich in an
// hour" names no workplace).
const WORKPLACE_PHRASE_RE = /\b[Ii]m (Kanton (?:St\. Gallen|[A-ZÄÖÜ][\p{L}-]*(?: (?:Ausserrhoden|Innerrhoden))?)|Thurgau|St\. Galler Rheintal)(?![\p{L}])/gu;

/** The one workplace the ad's own text states, or null for none or two cantons. */
function statedMedimeoWorkplace(text = '') {
  const found = [...String(text).matchAll(WORKPLACE_PHRASE_RE)].flatMap((match) => {
    const [, place] = match;
    const before = text.slice(0, match.index).split(/[.!?]/u).at(-1);
    const after = text.slice(match.index + match[0].length).split(/[.!?]/u)[0];
    const statement = `${before} ${match[0]} ${after}`;
    if (!WORKPLACE_CONTEXT_RE.test(statement) || PROXIMITY_LINE_RE.test(statement)) return [];
    // Show the canton for a workplace name the geography resolver lacks.
    const candidate = place === 'St. Galler Rheintal'
      ? { location: 'Kanton St. Gallen', canton: 'SG' }
      : { location: place, canton: inferSwissTargetCanton(place) };
    return candidate.canton ? [candidate] : [];
  });
  return new Set(found.map((entry) => entry.canton)).size === 1 ? found[0] : null;
}

// The structured data is a region menu: «Olten / Aargau», «Winterthur /
// Schaffhausen», «Region Basel». Its first town gave the canton, so an ad for
// Schaffhausen was published in Zurich and one for Aarau in Solothurn.
const REGION_LABEL_RE = /^(?:Region|Raum|Grossraum|Großraum)\s/iu;
function isMedimeoRegionMenu(location = '') {
  if (REGION_LABEL_RE.test(location)) return true;
  const parts = location.split('/').map((part) => part.trim());
  if (parts.length < 2) return false;
  // Bilingual names such as Biel/Bienne still name one canton.
  const cantons = parts.map((part) => resolveSourceBackedSwissGeography({
    location: part, addressCountry: 'CH',
  })?.canton);
  return cantons.some((canton) => !canton) || new Set(cantons).size !== 1;
}
// «20min von Zürich», «Zwischen Aarau und Luzern» name no workplace.
const PROXIMITY_LINE_RE = /\b(?:zwischen|von|Minuten|entfernt|erreichbar)\b|\d+\s*min|in der Nähe/iu;
const WORKPLACE_CONTEXT_RE = /\b(?:Praxis|Klinik|Spital|Gesundheitszentrum|Arbeitsort|Standort|arbeiten|tätig)\b/iu;
// The half-canton of Basel by its everyday name, only where the text says the
// work is there («Wohnen in Basel oder im Baselbiet» does not).
const WORKS_IN_BASELLAND_RE = /\bGearbeitet wird im Baselbiet\b/u;

/**
 * The structured data of many vacancies names only a region of several cantons
 * ("Zentralschweiz"), while the line under the title names the place
 * ("Kanton Schwyz am Zürichsee") or the text does ("im Kanton Thurgau").
 * Employers are anonymous, so there is no company address to fall back on: an
 * ad that states no single canton remains listed without a new canton. A
 * regional menu alone cannot place a vacancy.
 */
export function extractMedimeoDetailFields(html, url, opts) {
  const fields = extractDetailFields(html, url, opts);
  if (fields.authoritativeLocationConflict || hasConflictingCountryEvidence(fields)) return fields;
  const menu = isMedimeoRegionMenu(fields.location || fields.addressLocality || '');
  const structured = menu ? null : resolveMedimeoGeography(fields);
  const line = normalizeSpace(stripHtml(LOCATION_LINE_RE.exec(String(html))?.[1] || ''));
  const named = cantonOfMedimeoLocationLine(line);
  const text = stripHtml(`${fields.title || ''} ${fields.description || ''}`);
  const prose = WORKS_IN_BASELLAND_RE.test(text)
    ? { location: 'Baselbiet', canton: 'BL' }
    : statedMedimeoWorkplace(text);
  if (named && prose && named !== prose.canton) {
    const fullAddress = structured && (fields.locationCandidates || []).some((candidate) => (
      candidate.postalCode && candidate.addressLocality
      && resolveSourceBackedSwissGeography(candidate)?.canton === structured.canton
    ));
    if (!fullAddress) return { ...fields, unresolvedDeclaredWorkplace: true, workplaceEvidenceUrl: url };
  }
  if (structured) return fields;

  const place = prose || (named ? { location: line, canton: named } : null);
  if (place) {
    const { canton } = place;
    // The geography check places «Baselbiet», not the bare official name: the
    // row was read and then dropped.
    const location = /^(?:Kanton )?Basel-Landschaft$/u.test(place.location) ? 'Baselbiet' : place.location;
    // ISO 3166-2 in the candidate: the runtime reads a bare «SH» or «BE» with no
    // municipality beside it as a foreign subdivision and drops the ad.
    const address = { location, addressCountry: 'CH', addressLocality: '', addressRegion: `CH-${canton}`, postalCode: '', streetAddress: '' };
    const placed = { ...fields, location, addressLocality: '', addressRegion: canton, locationCandidates: [address] };
    if (resolveMedimeoGeography(placed)) return placed;
  }
  return menu ? { ...fields, unresolvedDeclaredWorkplace: true, workplaceEvidenceUrl: url } : fields;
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
export function medimeoUnresolvedWorkplaceUrl({ row, decision, detail } = {}) {
  const url = sourcePostingUrlHref(row?.url);
  if (decision?.explicitlyForeign === true || detail?.unresolvedDeclaredWorkplace !== true
    || typeof detail.description !== 'string' || !meetsSourceBodyFloor(stripHtml(detail.description))
    || !url || sourcePostingUrlHref(detail.workplaceEvidenceUrl) !== url) return null;
  return url;
}

export function isExactMedimeoDirectDetail(page, requested) {
  const url = sourcePostingUrlHref(requested);
  return Boolean(url && page?.ok && page.status === 200
    && !page.proxiedBy && sourcePostingUrlHref(page.url) === url);
}

async function fetchJobListings(unresolved, confirmedDetails) {
  const spec = loadSpec(MEDIMEO_KEY);
  const directPages = new Set();
  return runSpecInProduction(spec, {
    onPageFetched: (page, requested) => {
      if (isExactMedimeoDirectDetail(page, requested)) directPages.add(sourcePostingUrlHref(requested));
    },
    detailExtractor: (html, url, options) => {
      const detail = extractMedimeoDetailFields(html, url, options);
      const exactUrl = sourcePostingUrlHref(url);
      const geography = resolveMedimeoGeography(detail);
      if (geography && exactUrl && directPages.has(exactUrl) && exactUrl === sourcePostingUrlHref(options?.recordUrl)
        && typeof detail.description === 'string' && meetsSourceBodyFloor(stripHtml(detail.description))) {
        confirmedDetails.set(exactUrl, geography.canton);
      }
      return detail;
    },
    isExpectedDetailFilter: (context) => {
      const expected = isMedimeoExpectedDetailFilter(context);
      const url = expected && medimeoUnresolvedWorkplaceUrl(context);
      if (url && directPages.has(url)) unresolved.add(url);
      return expected;
    },
  });
}

/**
 * Fetch all Medimeo AG jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllMedimeoJobs({ onWorkplaceEvidence } = {}) {
  console.log(`🔍 Fetching Medimeo AG jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const unresolved = new Set();
  const confirmedDetails = new Map();
  const listings = await fetchJobListings(unresolved, confirmedDetails);
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No job listings returned.');
    onWorkplaceEvidence?.({ unresolved: [...unresolved], confirmed: [] });
    return copySpecFetchMetadata([], listings || []);
  }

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
    const resolvedGeography = resolveMedimeoGeography(listing);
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
    const jobSlug = slugify(`${title} ${location} medimeo ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `medimeo-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: MEDIMEO_COMPANY_NAME,
      companyKey: MEDIMEO_KEY,
      companyDomain: MEDIMEO_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'Medimeo AG Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      // Prospected runtime rows retain the selected structured candidate;
      // other ATS tiers use the same fields when their client exposes them.
      addressLocality,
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

  console.log(`\n📋 Total Medimeo AG jobs discovered: ${jobs.length}`);
  onWorkplaceEvidence?.({
    unresolved: [...unresolved],
    confirmed: jobs.filter(({ url, canton }) => confirmedDetails.get(sourcePostingUrlHref(url)) === canton),
  });
  return copySpecFetchMetadata(jobs, listings || []);
}
