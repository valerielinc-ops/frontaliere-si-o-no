#!/usr/bin/env node
/**
 * p4b ag job parser — Fetcher and job builder.
 *
 * Source: https://www.p4b.ch/jobs
 *
 * The workplace is read from the vacancy itself (key-facts list, then the
 * teaser line). The employer address is used only when the vacancy names no
 * place at all.
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllP4bChJobs()  — Fetch and parse all jobs
 *   - isP4bChJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { canonicalizeJobUrl, detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { readAttr, scanMarkupStartTags } from './html-attr.mjs';
import { resolveJobEmploymentTypes } from './job-employment-type.mjs';
import { isSpontaneousApplicationTitle } from './spontaneous-application.mjs';
import { recordSpontaneousChannel } from './spontaneous-channels.mjs';
import { resolveSwissPostalCodeCanton } from './swiss-locality-directory.mjs';
import { isKnownSwissMunicipalityInCanton } from './target-swiss-locations.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import {
  copySpecFetchMetadata,
  loadSpec,
  runSpecInProduction,
} from './prospector/spec-crawler.mjs';
import { decodeEntities } from './prospector/entities.mjs';
import { extractDetailFields, textOf } from './prospector/extract.mjs';
import {
  evaluateSourceBackedSwissGeography,
  sourceBackedSwissJobAddressFields,
} from './prospector/location-evidence.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const P4B_CH_KEY = 'p4b-ch';
export const P4B_CH_COMPANY_NAME = 'p4b ag';
export const P4B_CH_COMPANY_DOMAIN = 'p4b.ch';

const CAREER_URL = 'https://www.p4b.ch/jobs';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to p4b ag.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isP4bChJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalizeSpace(normalize(job?.company || ''));

  return (
    key === P4B_CH_KEY ||
    company === P4B_CH_COMPANY_NAME ||
    isTrustedDomain(String(job?.url || '').trim())
  );
}

/**
 * Validate that a URL belongs to p4b ag's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'p4b.ch' || host.endsWith('.p4b.ch');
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
  if (/\b(produz|produktion|operator|operaio|manufactur)/.test(t)) return 'Produzione';
  if (/\b(qualit|qa|qc|quality)/.test(t)) return 'Qualità';
  if (/\b(finanz|finance|financ|controller|controlling)/.test(t)) return 'Finanza';
  if (/\b(it|software|develop|programm|data|digital|erp|applikation|fachapplikation|application)/.test(t)) return 'IT';
  if (/\b(hr|human|risorse|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(market|kommunik|comunicaz)/.test(t)) return 'Marketing';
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

/* ── Detail page ───────────────────────────────────────────── */

const START_FACT_RE = /^(?:ab|per|sofort|nach vereinbarung|dès|de suite|à partir|immédiat)(?![\p{L}])/iu;
const WORKLOAD_FACT_RE = /^\d{1,3}\s*%?(?:\s*[-–—]\s*\d{1,3}\s*%?)?$/u;
const CONTRACT_FACT_RE = /^(?:unbefristet|befristet|festanstellung|temporär|contrat|cdi|cdd)(?![\p{L}])/iu;
const EXCLUSIVE_FACT_RE = /^(?:exklusiv|exclusif)(?![\p{L}])/iu;
const PLACE_WORD_RE = /(?<![\p{L}])(?:region|raum|grossraum|kanton|stadt|umgebung|schweiz|région|canton|ville|suisse)(?![\p{L}])/iu;
// "Berner Seeland" & co. name a region of the canton of Bern, not a commune.
const BERNESE_REGION_RE = /(?<![\p{L}])Berner\s+(?:Seeland|Oberland|Mittelland|Jura)(?![\p{L}])/iu;
const CANTON_ONLY_RE = /^(?:Kanton|canton)\s/iu;
// A service page of the agency listed under /jobs, not a vacancy.
const SERVICE_PAGE_PATHS = new Set(['/jobs/jobsuche-im-urlaub']);

function plainText(html = '') {
  return normalizeSpace(decodeEntities(textOf(html)).replace(/\u00ad/g, ''));
}

/** Items of the lists between the vacancy heading and its first section. */
function keyFactItems(html) {
  const start = html.search(/<h1\b/i);
  if (start < 0) return [];
  const rest = html.slice(start);
  const end = rest.search(/<h2\b|<footer\b/i);
  const head = end < 0 ? rest : rest.slice(0, end);
  return [...head.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)]
    .map((match) => plainText(match[1]))
    .filter(Boolean);
}

/** "Bern" in "<strong>Bern</strong> - Du bist ...": the teaser's lead label. */
function teaserLabel(html) {
  const tag = scanMarkupStartTags(html, 'p')
    .find(({ raw }) => readAttr(raw, 'class').split(/\s+/).includes('teaserText'));
  if (!tag) return '';
  const text = plainText(html.slice(tag.end).split(/<\/p>/i)[0]);
  const label = /^(.{2,60}?)\s+[-–—]\s/u.exec(text)?.[1] || '';
  return EXCLUSIVE_FACT_RE.test(label) ? '' : label;
}

function resolvedCandidate(candidate) {
  const decision = evaluateSourceBackedSwissGeography([candidate]);
  return decision.geography ? candidate : null;
}

/** A place label of the vacancy, or null when it does not name one Swiss canton. */
function workplaceCandidate(label) {
  const place = normalizeSpace(label.replace(/\s*&\s*(?:ganze Schweiz|toute la Suisse)$/iu, ''));
  if (!place) return null;
  if (BERNESE_REGION_RE.test(place)) {
    return resolvedCandidate({ location: `${place}, Kanton Bern`, addressCountry: 'CH' });
  }
  const city = place.replace(/^(?:Stadt|Ville de)\s+/iu, '').replace(/^Berne$/iu, 'Bern');
  return resolvedCandidate({ location: city, addressCountry: 'CH' });
}

/** The agency's own address, printed as a vcard in the footer of every page. */
function employerCandidate(html, pageUrl) {
  const block = /<address\b[^>]*>([\s\S]*?)<\/address>/i.exec(html)?.[1] || '';
  const field = (name) => {
    const tag = scanMarkupStartTags(block).find(({ raw }) => readAttr(raw, 'itemprop') === name);
    return tag ? plainText(block.slice(tag.end).split('</')[0]) : '';
  };
  if (normalize(field('name')) !== P4B_CH_COMPANY_NAME) return null;
  const postalCode = field('postalCode');
  const addressLocality = field('addressLocality').replace(/\s+b\.\s.*$/iu, '');
  const addressRegion = resolveSwissPostalCodeCanton(postalCode);
  if (!addressLocality || !addressRegion) return null;
  return resolvedCandidate({
    location: addressLocality,
    addressLocality,
    addressRegion,
    addressCountry: 'CH',
    postalCode,
    streetAddress: field('streetAddress'),
    locationSource: 'employer_site',
    locationEvidenceUrl: pageUrl,
  });
}

/**
 * Read the vacancy's own workplace. The generic extractor only finds the
 * agency's footer address, which is where p4b sits, not where the job is.
 *
 * Order: key-facts list, teaser line, and the employer address only when
 * neither names a place. A place that is named but cannot be mapped to one
 * canton is a rejection, never a reason to publish the employer address.
 */
export function extractP4bChDetailFields(html = '', pageUrl = '', opts = {}) {
  const base = extractDetailFields(html, pageUrl, opts);
  const title = plainText(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] || '') || base.title;
  const facts = keyFactItems(html);
  const workload = facts.find((fact) => WORKLOAD_FACT_RE.test(fact)) || '';
  const isVacancy = Boolean(workload) || facts.some((fact) => START_FACT_RE.test(fact));
  let pathname = '';
  try { pathname = new URL(pageUrl).pathname.replace(/\/$/, ''); } catch { /* not a page URL */ }
  const spontaneous = isSpontaneousApplicationTitle(title, { company: P4B_CH_COMPANY_NAME });
  const notAVacancy = spontaneous || (!isVacancy && SERVICE_PAGE_PATHS.has(pathname));

  let candidate = null;
  if (isVacancy && !notAVacancy) {
    const placeFacts = facts.filter((fact) => !WORKLOAD_FACT_RE.test(fact)
      && !START_FACT_RE.test(fact) && !CONTRACT_FACT_RE.test(fact) && !EXCLUSIVE_FACT_RE.test(fact));
    const teaser = teaserLabel(html);
    candidate = [...placeFacts, teaser].filter(Boolean).map(workplaceCandidate).find(Boolean) || null;
    const placeNamed = placeFacts.length > 0 || PLACE_WORD_RE.test(teaser);
    if (!candidate && !placeNamed) candidate = employerCandidate(html, pageUrl);
  }

  return {
    ...base,
    title,
    location: candidate?.location || '',
    addressLocality: candidate?.addressLocality || '',
    addressRegion: candidate?.addressRegion || '',
    addressCountry: candidate?.addressCountry || '',
    country: candidate?.addressCountry || '',
    postalCode: candidate?.postalCode || '',
    streetAddress: candidate?.streetAddress || '',
    locationCandidates: candidate ? [candidate] : [],
    // This extractor owns the verdict: without a place, nothing generic
    // (footer, imprint of the web agency) may fill the gap.
    authoritativeLocationConflict: !candidate,
    employmentType: resolveJobEmploymentTypes(
      { contract: facts.find((fact) => CONTRACT_FACT_RE.test(fact)) },
      workload || title,
    )[0] || '',
    notAVacancy,
    spontaneous,
  };
}

/** Pages listed under /jobs that are known not to be vacancies. */
export function isP4bChExpectedDetailFilter({ detail, reason } = {}) {
  return reason === 'geography' && detail?.notAVacancy === true;
}

/* ── Fetcher guidato dalla spec ───────────────────────────────
 * Spec: data/prospector/crawlers/{key}.json — seed, modalita' di estrazione e
 * template degli URL di dettaglio, appresi dalla pagina reale.
 */
async function fetchJobListings(runtime = {}) {
  return runSpecInProduction(loadSpec(P4B_CH_KEY), {
    ...runtime,
    detailExtractor(html, pageUrl, opts) {
      const detail = extractP4bChDetailFields(html, pageUrl, opts);
      // Not an opening, but the agency's own channel: kept apart from the jobs.
      if (detail.spontaneous) {
        recordSpontaneousChannel({
          company: P4B_CH_COMPANY_NAME,
          companyKey: P4B_CH_KEY,
          title: detail.title,
          url: opts?.recordUrl || pageUrl,
          sourceCrawler: P4B_CH_KEY,
        });
      }
      return detail;
    },
    isExpectedDetailFilter: isP4bChExpectedDetailFilter,
  });
}

/**
 * Fetch all p4b ag jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllP4bChJobs(runtime = {}) {
  console.log(`🔍 Fetching p4b ag jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await fetchJobListings(runtime);
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No job listings returned.');
    return copySpecFetchMetadata([], listings || []);
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  for (const listing of listings) {
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) continue;

    // The runtime already verified this geography against the vacancy page.
    // Resolving it a second time rejects valid localities that are not
    // communes (Liebefeld), so project the verified values instead.
    if (!listing.location || !listing.canton) continue;
    const { location: verifiedLocation, canton } = listing;
    const geography = sourceBackedSwissJobAddressFields(listing, {
      location: verifiedLocation,
      canton,
      addressCountry: listing.addressCountry,
      postalCode: listing.postalCode,
      streetAddress: listing.streetAddress,
    });
    if (!geography) continue;
    const isRegion = BERNESE_REGION_RE.test(verifiedLocation) || CANTON_ONLY_RE.test(verifiedLocation);
    const location = verifiedLocation.replace(/, Kanton Bern$/u, '');
    // A region or a canton names no commune, postal code or street: the parser
    // states none and the shared pipeline applies its canton-level defaults.
    const hasCommune = !isRegion && isKnownSwissMunicipalityInCanton(geography.addressLocality, canton, {
      allowOfficialLocality: true,
    });
    const { addressCountry, addressRegion } = geography;
    const addressLocality = hasCommune ? geography.addressLocality : '';
    const postalCode = hasCommune ? geography.postalCode : '';
    const streetAddress = hasCommune ? geography.streetAddress : '';
    const descriptionHtml = listing.description || '';
    const descriptionText = stripHtml(descriptionHtml);
    if (!descriptionText) continue;
    // The detail URL is the vacancy identity: falling back to the listing page
    // would give every posting the same `url`, `applyUrl` and `id` hash.
    const rawUrl = String(listing.url || '').trim();
    if (!rawUrl) continue;
    const publicUrl = canonicalizeJobUrl(rawUrl) || rawUrl;
    const employmentType = listing.employmentType || resolveJobEmploymentTypes({}, title)[0] || 'OTHER';

    const sourceLang = detectLang(descriptionText || title, 'de');
    const jobSlug = slugify(`${title} ${location} p4b-ch ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `p4b-ch-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: P4B_CH_COMPANY_NAME,
      companyKey: P4B_CH_KEY,
      companyDomain: P4B_CH_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'p4b ag Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      ...(addressLocality ? { addressLocality: normalizeSpace(addressLocality) } : {}),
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
      sector: 'Altro', // p4b places people in several sectors; the page states none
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

  console.log(`\n📋 Total p4b ag jobs discovered: ${jobs.length}`);
  return copySpecFetchMetadata(jobs, listings || []);
}
