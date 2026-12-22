#!/usr/bin/env node
/**
 * p4b ag job parser — Fetcher and job builder.
 *
 * Source: https://www.p4b.ch/jobs
 *
 * The workplace is read from the vacancy itself (key-facts list, then the
 * teaser line, then the description). The employer address is used only when
 * the vacancy names no place at all.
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
import {
  TEXT_RESCUE_AMBIGUOUS_TOKENS,
  isCantonOnlyLabel,
  isKnownSwissMunicipality,
  isKnownSwissMunicipalityInCanton,
  normalizeSwissTargetLocationText,
} from './target-swiss-locations.mjs';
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
// "Region Bern", "Kanton Bern", "Bern Umgebung": an area, even when it is named
// after a city. It never yields a commune, a postal code or a street.
const AREA_LABEL_RE = /^(?:Region|Raum|Grossraum|Agglomeration|Kanton|région|canton)\s|\sUmgebung$/iu;
const AREA_IN_TEXT_RE = /(?<![\p{L}])(?:(?:Region|Raum|Grossraum|Agglomeration|Kanton|[Rr]égion|[Cc]anton)\s+(?:de\s+|du\s+|d['’])?(?:Berner\s+)?|Berner\s+)\p{Lu}[\p{L}-]+/gu;
const PLACE_LABEL_IN_TEXT_RE = /(?<![\p{L}])(?:Standort|Arbeitsort|Einsatzort|Dienstort|Lieu(?: de travail)?)(?![\p{L}])(\s*:)?\s*([^\n.;!?|()]*)/gu;
const LOCATIVE_BEFORE_RE = /(?<![\p{L}])(?:in|bei|nach|von|à|Standort|Arbeitsort|Einsatzort|Dienstort|Stadt)[\s:]+$/iu;
const EMPLOYER_SEAT_BEFORE_RE = /(?:Hauptsitz|Firmensitz|Hauptquartier|siège(?: social)?)[^.;:!?\n]{0,30}$/iu;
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

/** An area that spans cantons takes only its canton from the teaser label. */
function areaCandidateWithCanton(area, teaser) {
  const { geography } = evaluateSourceBackedSwissGeography([workplaceCandidate(teaser)].filter(Boolean));
  if (!geography) return null;
  return resolvedCandidate({ location: `${area}, ${geography.location}`, addressCountry: 'CH' });
}

/**
 * Areas and Swiss localities written in a text, as distinct labels. `seat`
 * marks a name that says where a company is registered, not where the job is.
 */
function placesInText(text) {
  const places = new Map();
  const rest = text.replace(AREA_IN_TEXT_RE, (area) => {
    places.set(normalize(area), { label: area, seat: false });
    return ' '.repeat(area.length);
  });
  const words = [...rest.matchAll(/[\p{L}][\p{L}\p{M}'’-]*/gu)];
  for (let i = 0; i < words.length; i += 1) {
    if (!/^\p{Lu}/u.test(words[i][0])) continue;
    for (let size = Math.min(4, words.length - i); size >= 1; size -= 1) {
      const last = words[i + size - 1];
      const label = rest.slice(words[i].index, last.index + last[0].length);
      if (/[^\p{L}\p{M}'’. -]/u.test(label)) continue;
      const before = rest.slice(Math.max(0, words[i].index - 60), words[i].index);
      const token = normalizeSwissTargetLocationText(label);
      const canton = label.length > 3 && isCantonOnlyLabel(label);
      if (!canton && !isKnownSwissMunicipality(label)) continue;
      // Everyday words and short names ("Rolle", "Zug") need a preposition.
      if ((token.length < 4 || TEXT_RESCUE_AMBIGUOUS_TOKENS.has(token)) && !LOCATIVE_BEFORE_RE.test(before)) continue;
      const seat = EMPLOYER_SEAT_BEFORE_RE.test(before);
      const known = places.get(token);
      places.set(token, { label, seat: seat && known?.seat !== false });
      i += size - 1;
      break;
    }
  }
  return [...places.values()];
}

/**
 * The workplace written in the vacancy text. `named` is true as soon as the
 * text names any place, also one that cannot be published: that alone rules
 * the employer address out. A labelled place ("Standort: Thun") wins over the
 * rest, and one that is not a Swiss place ("Standort: Paris") is never replaced
 * by another city of the text. Without a label the text must name exactly one.
 */
function descriptionPlace(description) {
  const text = decodeEntities(description).replace(/\u00ad/g, '');
  const labelled = [...text.matchAll(PLACE_LABEL_IN_TEXT_RE)]
    .map(([, colon, value]) => ({ colon, value: value.replace(/^(?:(?:ist|in|à)\s+)+/iu, '') }))
    .map(({ colon, value }) => ({
      places: placesInText(value),
      capitalised: /^\p{Lu}/u.test(value),
      stated: Boolean(colon) || /^\p{Lu}/u.test(value),
    }));
  const all = placesInText(text);
  const named = all.length > 0
    || labelled.some(({ capitalised }) => capitalised);
  const unresolvedLabel = labelled.some(({ stated, places }) => stated && places.length === 0);
  const single = (places) => {
    const usable = places.filter(({ seat }) => !seat);
    return usable.length === 1 ? workplaceCandidate(usable[0].label) : null;
  };
  if (unresolvedLabel) return { named, candidate: null };
  const fromLabel = [...new Map(labelled.flatMap(({ places }) => places)
    .map((place) => [normalize(place.label), place])).values()];
  return { named, candidate: single(fromLabel.length > 0 ? fromLabel : all) };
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
 * Order: key-facts list, teaser line, description, and the employer address
 * only when none of them names a place. A place that is named but cannot be
 * mapped to one canton is a rejection, never a reason to publish the employer
 * address.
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
    const area = placeFacts.find((fact) => AREA_LABEL_RE.test(fact));
    candidate = placeFacts.map(workplaceCandidate).find(Boolean)
      || (area && areaCandidateWithCanton(area, teaser))
      || workplaceCandidate(teaser);
    if (!candidate && placeFacts.length === 0 && !PLACE_WORD_RE.test(teaser)) {
      const written = descriptionPlace(base.description || '');
      candidate = written.named ? written.candidate : employerCandidate(html, pageUrl);
    }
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
    // The suffix after an area only proved its canton to the resolver.
    const area = verifiedLocation.split(', ')[0];
    const isArea = AREA_LABEL_RE.test(area) || BERNESE_REGION_RE.test(area);
    const location = isArea ? area : verifiedLocation;
    // An area names no commune, postal code or street: the parser states none.
    const hasCommune = !isArea && isKnownSwissMunicipalityInCanton(geography.addressLocality, canton, {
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
