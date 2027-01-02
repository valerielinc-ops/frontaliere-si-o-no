#!/usr/bin/env node
/**
 * Galliker Transport AG — dedicated job parser.
 *
 * Galliker's public careers page now serves the REXX Systems portal at
 * `galliker-portal.rexx-systems.com`. Its listing is paginated and its
 * detail pages use REXX's shared JobPosting extraction, so this parser uses
 * the shared REXX selectors and walks the pagination links before building
 * the slice.
 *
 * Galliker is a Swiss logistics/transport group headquartered in
 * Altishofen (LU) with sites across most cantons (Möhlin AG, Pfungen ZH,
 * Jona SG, Staad SG, Landquart GR, S'Antonino TI, Conthey VS, Aclens VD,
 * Genève GE, Luzern LU, Schachen LU, …) — a wide, multi-canton dataset
 * relevant to this site's CH-wide job cathedral.
 */
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify } from './crawler-template.mjs';
import { fetchHtml, normalizeSpace } from './hospital-custom-html-helpers.mjs';
import { extractRexxDetail, fetchRexxListingEntries } from './rexx-systems-job-parser-common.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { SWISS_CANTONS } from './crawler-location-config.mjs';

export const GALLIKER_KEY = 'galliker';
export const GALLIKER_COMPANY_NAME = 'Galliker Transport AG';
export const GALLIKER_COMPANY_DOMAIN = 'galliker.com';

const GALLIKER_ATS_HOST = 'galliker-portal.rexx-systems.com';
const REFLINE_HOST = 'apply.refline.ch';
const LEGACY_REFLINE_TENANT = '878019';
const LISTING_URL = `https://${GALLIKER_ATS_HOST}/stellenangebote.html`;
const LISTING_PAGE_SIZE = 10;
const DEFAULT_CANTON = 'LU';
const DEFAULT_CITY = 'Altishofen';
const DEFAULT_POSTAL = '6246';
const DEFAULT_STREET = 'Industriestrasse 19';
const DETAIL_DELAY_MS = 250;

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

export function isGallikerJob(job) {
  if (!job) return false;
  const key = normalize(job.companyKey || '');
  const company = normalize(job.company || '');
  let url = null;
  try {
    url = new URL(job.url || '');
  } catch {
    // A missing or malformed job URL supplies no company identity.
  }
  return (
    key === GALLIKER_KEY
    || company.includes('galliker')
    || url?.hostname === GALLIKER_COMPANY_DOMAIN
    || url?.hostname.endsWith(`.${GALLIKER_COMPANY_DOMAIN}`)
    || url?.hostname === GALLIKER_ATS_HOST
    || (url?.hostname === REFLINE_HOST && url.pathname.startsWith(`/${LEGACY_REFLINE_TENANT}/`))
  );
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === GALLIKER_COMPANY_DOMAIN
      || host.endsWith(`.${GALLIKER_COMPANY_DOMAIN}`)
      || host === REFLINE_HOST
      || host === GALLIKER_ATS_HOST;
  } catch {
    return false;
  }
}

/** Fetch every page advertised by the Galliker listing, keeping one ID per vacancy. */
export async function fetchGallikerListingEntries() {
  return fetchRexxListingEntries({
    listingUrl: LISTING_URL,
    fetchPage: fetchHtml,
    pageSize: LISTING_PAGE_SIZE,
    label: GALLIKER_COMPANY_NAME,
  });
}

function uniqueGallikerAddressValue(addresses, field, jobId) {
  const values = new Set(addresses
    .map((address) => normalizeSpace(address?.[field] || ''))
    .filter(Boolean));
  if (values.size > 1) {
    throw new Error(`Galliker detail j${jobId} has ambiguous source ${field}.`);
  }
  return values.values().next().value || '';
}

function gallikerAddressFromDetail(detail, jobId) {
  if (detail?.authoritativeLocationConflict) {
    throw new Error(`Galliker detail j${jobId} has conflicting source locations.`);
  }
  const addresses = Array.isArray(detail?.sourceAddresses) ? detail.sourceAddresses : [];
  if (!addresses.length) return { addressLocality: '', addressRegion: '', postalCode: '', streetAddress: '' };

  const addressLocality = uniqueGallikerAddressValue(addresses, 'addressLocality', jobId)
    || uniqueGallikerAddressValue(addresses, 'location', jobId);
  if (!addressLocality) {
    throw new Error(`Galliker detail j${jobId} has location evidence without a unique locality.`);
  }
  const addressCountry = uniqueGallikerAddressValue(addresses, 'addressCountry', jobId);
  if (addressCountry && !/^(?:ch|che|switzerland|schweiz|suisse|svizzera)$/i.test(addressCountry)) {
    throw new Error(`Galliker detail j${jobId} has non-Swiss source location evidence.`);
  }
  return {
    addressLocality,
    addressRegion: uniqueGallikerAddressValue(addresses, 'addressRegion', jobId),
    postalCode: uniqueGallikerAddressValue(addresses, 'postalCode', jobId),
    streetAddress: uniqueGallikerAddressValue(addresses, 'streetAddress', jobId),
  };
}

/* ── Category / Experience / Employment detection ──────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(chauffeur|fahrer|driver|lastwagen)/.test(t)) return 'Autisti / Chauffeur';
  if (/\b(lager|logist|magazz|disponent|warehouse|shuttle)/.test(t)) return 'Logistica';
  if (/\b(mechatroniker|mechaniker|schlosser|carrosserie|karosser|lackier|spengler|werkstatt|techniker|elektriker)/.test(t)) return 'Tecnica';
  if (/\b(software|devops|it-|application manager|data.?analyst|data.?engineer|infrastructure|network)/.test(t)) return 'IT';
  if (/\b(sachbearbeit|admin|buchhalt|contab|hr\b|personal|recruit)/.test(t)) return 'Amministrazione';
  if (/\b(projektleit|bauleit|gebaeudetechnik|gebäudetechnik)/.test(t)) return 'Progetti / Tecnica edile';
  if (/\b(verkauf|sales|vendita|kunden)/.test(t)) return 'Commerciale';
  if (/\b(lernende|lehrling|apprendist|auszubild|praktik)/.test(t)) return 'Formazione';
  if (/\b(qualität|quality)/.test(t)) return 'Qualità';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(lernende|lehrling|apprendist|auszubild|praktik|junior|quereinsteiger)/.test(t)) return 'junior';
  if (/\b(senior|leiter|verantwortlich|chef|leitung|manager|head)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(ldEmploymentType, text = '') {
  const fromLd = Array.isArray(ldEmploymentType) ? ldEmploymentType[0] : ldEmploymentType;
  if (fromLd && /part.?time/i.test(String(fromLd))) return 'PART_TIME';
  if (fromLd && /full.?time/i.test(String(fromLd))) return 'FULL_TIME';
  const t = normalize(text);
  if (/\b(teilzeit|part.?time|tempo parziale)/.test(t)) return 'PART_TIME';
  if (/\b(lernende|lehrling|apprendist|praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ]))/.test(t)) return 'INTERN';
  if (/\b(temporaer|befristet|temporary|tempor)/.test(t)) return 'CONTRACTOR';
  return 'FULL_TIME';
}

function pickCanton(addressRegion = '', city = '') {
  const code = String(addressRegion || '').trim().toUpperCase();
  if (SWISS_CANTONS[code]) return code;
  return inferSwissTargetCanton(city || addressRegion) || DEFAULT_CANTON;
}

/* ── Main entry ────────────────────────────────────────────── */

export async function fetchAllGallikerJobs() {
  console.log(`🚚 Fetching ${GALLIKER_COMPANY_NAME} jobs`);
  console.log(`   Source: ${LISTING_URL} (REXX Systems ATS, paginated listing) → per-position JobPosting detail\n`);

  const listings = await fetchGallikerListingEntries();
  console.log(`   ✓ ${listings.length} positions across Galliker listing pages`);
  if (!listings.length) return listings;

  const jobs = [];
  for (let i = 0; i < listings.length; i += 1) {
    if (i > 0) await new Promise((r) => setTimeout(r, DETAIL_DELAY_MS));
    const listing = listings[i];

    let detail = null;
    try {
      const detailHtml = await fetchHtml(listing.detailUrl);
      detail = extractRexxDetail(detailHtml, listing.detailUrl);
    } catch (err) {
      console.warn(`   ⚠️ Detail fetch failed for ${listing.title} (j${listing.id}): ${err?.message || err}`);
    }

    const title = normalizeSpace(detail?.title || listing.title || '');
    if (!title || title.length < 3) continue;

    const rawDescription = normalizeSpace(detail?.description || '');
    const description = rawDescription && rawDescription.split(/\s+/).length >= 15
      ? rawDescription
      : `${title} bei ${GALLIKER_COMPANY_NAME}.\n\n${GALLIKER_COMPANY_NAME} ist ein Schweizer Logistik- und Transportunternehmen mit Hauptsitz in ${DEFAULT_CITY} (LU) und Standorten in der ganzen Schweiz.\n• Vielseitige Aufgaben in einem eingespielten Team\n• Faire Anstellungsbedingungen\n• Moderne Infrastruktur und Fuhrpark`;

    const addr = gallikerAddressFromDetail(detail, listing.id);
    const city = addr.addressLocality || DEFAULT_CITY;
    const canton = pickCanton(addr.addressRegion, city);
    const postalCode = addr.postalCode || DEFAULT_POSTAL;
    const streetAddress = addr.streetAddress || DEFAULT_STREET;
    const employmentType = detectEmploymentType(detail?.employmentType, `${title} ${description}`);
    const publication = sourcePostingDateFields(detail?.datePosted);

    const sourceLang = detectLang(description || title, 'de');
    const jobSlug = slugify(`${title} ${GALLIKER_KEY} ${city}`);
    const urlHash = createHash('sha1').update(listing.detailUrl).digest('hex').slice(0, 12);

    const job = {
      id: `${GALLIKER_KEY}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: GALLIKER_COMPANY_NAME,
      companyKey: GALLIKER_KEY,
      companyDomain: GALLIKER_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      // Source-locale-only payload. The shared AI-localize step clears this
      // flag once it fills IT/EN/FR; if it can't, translate-pending picks
      // the job up on a later run.
      needsRetranslation: true,
      location: city,
      canton,
      url: listing.detailUrl,
      source: `Galliker Dedicated Parser (REXX Systems ${GALLIKER_ATS_HOST})`,
      sourceLang,
      crawledAt: new Date().toISOString(),

      addressLocality: city,
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      postalCode,
      streetAddress,
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Logistica / Trasporti',
      currency: 'CHF',
      featured: false,
      ...publication,
      applyUrl: listing.detailUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
      externalId: String(listing.id || ''),
    };

    jobs.push(job);
    console.log(`   ✅ ${title.substring(0, 70)} → ${city} (${canton}, ${listing.id})`);
  }

  console.log(`\n📋 Total ${GALLIKER_COMPANY_NAME} jobs discovered: ${jobs.length} from ${listings.length} listings`);
  return jobs;
}
