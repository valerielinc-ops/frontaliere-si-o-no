import { isSlashSeparatedMultiLocation, splitJobLocation } from '../../scripts/lib/job-location-display.mjs';
import { canonicalSwissCityName, swissMunicipalityCantons } from '../../scripts/lib/target-swiss-locations.mjs';
import { resolveSwissPostalCodeCanton, resolveSwissPostalCodePlace } from '../../scripts/lib/swiss-locality-directory.mjs';
import { introducesOffensiveTerm, jobOffensiveSourceTitle } from '../../scripts/lib/offensive-term-guard.mjs';
import { CANTON_CODES, resolveCantonGroup } from '../../services/cantonList';
import { cantonsOfName, doubleNamesWith } from './archivedRecordCanton';
import { normalizeCitySlug } from './cantonResolvers.mjs';
import { getCantonUrlSlug } from '../../scripts/lib/canton-url-slugs.mjs';
import { companyDisplayIdentityKeys } from './companyProfileSlug.mjs';
import { hasRecordedJobIdentity } from './jobArchiveEvidence';
import { jobDetailOwnershipRouteClaimsFor } from '../../scripts/lib/published-slug-stability.mjs';
import type { ExpiredArchiveRouteClaims } from './expiredArchiveRoute';
import type { ExpiredJobSlugs } from './expiredSlugVariants';
import type { JobInput } from './jobPostingSchema';

export type ExpiredArchiveRecord = ExpiredJobSlugs & {
  title?: string;
  titleByLocale?: Record<string, unknown>;
  company?: string;
  companyKey?: string;
  addressLocality?: string;
  location?: string;
  canton?: string;
  postalCode?: string;
  sourceIdentity?: string;
  routeOwnerLocale?: string;
  routeOwnerSlug?: string;
  routeOwnerPath?: string;
  routeOwnerCanton?: string;
  routeOwners?: Array<{ locale: string; slug: string; path: string; canton: string }>;
};

/** Payload shape carried by the archive owner index and exact-route sweep. */
export type ExpiredArchiveRecordWithIdentity = ExpiredArchiveRecord & Partial<JobInput> & {
  id?: string;
  url?: string;
  currency?: string | null;
  employerAttribution?: 'verified' | 'unverified';
  requirements?: string[] | null;
  requirementsByLocale?: Record<string, string[]> | null;
  baseSalary?: {
    currency?: string | null;
    value?: { minValue?: number | null; maxValue?: number | null; currency?: string | null } | null;
  } | null;
};

export function expiredSlugRank(job: ExpiredJobSlugs, slug: string, locale?: string): number {
  if (job.slug === slug || (locale ? job.slugByLocale?.[locale] === slug : Object.values(job.slugByLocale || {}).includes(slug))) return 2;
  if (Array.isArray(job.routeOwners) && job.routeOwners.some((owner) => (
    owner?.slug === slug && (!locale || owner.locale === locale)
  ))) return 2;
  const localizedHistory = locale ? [job.previousSlugsByLocale?.[locale]] : Object.values(job.previousSlugsByLocale || {});
  const hasSlug = (slugs: unknown): boolean => Array.isArray(slugs) && slugs.includes(slug);
  return hasSlug(job.previousSlugs) || localizedHistory.some(hasSlug) ? 1 : 0;
}

const COUNTRY_NAMES = new Set(['svizzera', 'switzerland', 'schweiz', 'suisse']);
const withoutCollisionSuffix = (slug: string): string => slug.replace(/-(?:[0-9a-f]{6,12}|\d{1,5})$/i, '');
const endsWith = (value: string, suffix: string): boolean => Boolean(suffix) && (value === suffix || value.endsWith(`-${suffix}`));

function withoutEmployerSuffix(leaf: string, job: ExpiredArchiveRecord): string {
  let companySuffix = '';
  for (const candidate of [
    normalizeCitySlug(job.companyKey || ''),
    normalizeCitySlug(job.company || ''),
    ...companyDisplayIdentityKeys(job.company || ''),
  ]) {
    if (candidate.length > companySuffix.length && endsWith(leaf, candidate)) companySuffix = candidate;
  }
  return companySuffix ? leaf.slice(0, -(companySuffix.length + 1)) : leaf;
}

const CONJUNCTIONS = new Set(['e', 'o', 'et', 'ou', 'und', 'oder', 'and', 'or']);
const spaced = (slug: string): string => slug.replaceAll('-', ' ');
/** The register lists «Biel/Bienne» and not «Biel»: each half names the town as well. */
const isMunicipality = (slug: string): boolean => (
  swissMunicipalityCantons(canonicalSwissCityName(spaced(slug))).length > 0 || doubleNamesWith(spaced(slug)).size > 0
);
/** «biel» and «bienne», «brig» and «glis», «stadel-b» and «niederglatt»: two parts of one name. */
const isSameTown = (a: string, b: string): boolean => {
  const names = doubleNamesWith(spaced(b));
  return isMunicipality(`${a}-${b}`) || isMunicipality(`${b}-${a}`)
    || [...doubleNamesWith(spaced(a))].some((name) => names.has(name));
};

/** The longest municipality written right at the start or at the end of `segments`. */
function municipalityAtEdge(segments: readonly string[], edge: 'start' | 'end'): string | null {
  for (let size = Math.min(4, segments.length); size >= 1; size--) {
    const name = (edge === 'end' ? segments.slice(-size) : segments.slice(0, size)).join('-');
    // «Au» is also a French preposition.
    if (name.length > 2 && isMunicipality(name)) return name;
  }
  return null;
}

/**
 * «wil-sg», «lugano-zh»: the canton code a slug writes after a town, of that
 * canton or not. After any other word the letters are something else, and «ag»
 * after a town outside Aargau is a company («muster-ag»: Mustér is a town).
 */
function cantonCodeAfterTown(segments: readonly string[], places: ReadonlySet<string>): string | null {
  const code = (segments.at(-1) ?? '').toUpperCase();
  if (!CANTON_CODES.includes(code)) return null;
  const before = segments.slice(0, -1);
  for (let size = Math.min(4, before.length); size >= 1; size--) {
    if (cantonsOfName(canonicalSwissCityName(before.slice(-size).join(' '))).has(code)) return code;
  }
  if (code === 'AG') return null;
  return municipalityAtEdge(before, 'end') || [...places].some((place) => endsWith(before.join('-'), place)) ? code : null;
}

/**
 * «biel-lugano»: a second municipality next to one of the row's own places, or
 * at the end of the slug. One in the middle of a title is not evidence («sales»
 * and «wald» are municipalities too), nor are the words of the employer («roche»,
 * «zweigniederlassung-altdorf») or the name of the row's canton («burgdorf-bern»).
 */
function namesSecondTown(
  segments: readonly string[], places: ReadonlySet<string>, job: ExpiredArchiveRecord, canton: string,
): boolean {
  const contains = (a: string, b: string): boolean => `-${a}-`.includes(`-${b}-`);
  const cantonNames = (['it', 'en', 'de', 'fr'] as const).map((locale) => getCantonUrlSlug(resolveCantonGroup(canton), locale));
  const employer = [job.companyKey, job.company].map((name) => normalizeCitySlug(name || ''));
  const isOther = (town: string | null): boolean => town !== null
    && !employer.some((name) => contains(name, town))
    && !cantonNames.includes(normalizeCitySlug(canonicalSwissCityName(town.replaceAll('-', ' '))))
    && ![...places].some((place) => contains(town, place) || contains(place, town) || isSameTown(place, town));
  if (isOther(municipalityAtEdge(segments, 'end'))) return true;
  for (const place of places) {
    // Inside a slug «au» is a French preposition.
    if (place.length <= 3) continue;
    const words = place.split('-');
    for (let at = 0; at + words.length <= segments.length; at++) {
      if (words.some((word, index) => segments[at + index] !== word)) continue;
      const before = segments.slice(0, at);
      const after = segments.slice(at + words.length);
      if (CONJUNCTIONS.has(before.at(-1) ?? '')) before.pop();
      if (CONJUNCTIONS.has(after[0] ?? '')) after.shift();
      if (isOther(municipalityAtEdge(before, 'end')) || isOther(municipalityAtEdge(after, 'start'))) return true;
    }
  }
  return false;
}

/**
 * The slug a row carries as its own is the address its posting was published
 * at. A place written in a way the official register does not know («Biel»,
 * «Geneva», «HFR Tafers», «Ticino») is no reason to lose that posting: only a
 * slug that names another town is, because one row may have absorbed two
 * postings. Weaker than archiveLocationMatchesSlug(): the owner
 * index uses it only for a slug that no confirmed row holds.
 */
export function ownSlugNamesPosting(job: ExpiredArchiveRecord, slug: string): boolean {
  if (job.slug !== slug && !Object.values(job.slugByLocale || {}).includes(slug)) return false;
  if (introducesOffensiveTerm(slug, '', jobOffensiveSourceTitle(job))) return false;
  const raw = job.location || job.addressLocality || '';
  const location = splitJobLocation(raw, job.canton);
  if (!raw || location.conflict || !location.canton) return false;
  // Every place the source lists: «Biel/Bienne», «Luzern / hybrid». One that
  // officially lies in another canton contradicts the record itself.
  const named = new Set<string>();
  const places = new Set<string>();
  const towns = new Set<string>();
  for (const part of [location.city, raw, ...raw.split(/[/,()]/), job.addressLocality || '']) {
    const written = part.trim().replace(/^\d{4}\s+/, '');
    const cantons = cantonsOfName(canonicalSwissCityName(written));
    if (cantons.size > 0 && !cantons.has(location.canton)) return false;
    // «HFR Tafers», «Rapperswil Center»: the town is one of the words.
    for (const name of [written, ...written.split(/\s+/)]) {
      if (name.length > 3 && cantonsOfName(canonicalSwissCityName(name)).size > 0) towns.add(normalizeCitySlug(name));
    }
    const place = normalizeCitySlug(written);
    if (place && !COUNTRY_NAMES.has(place)) places.add(place);
    // «Au» is also a French preposition: three letters prove nothing inside a slug.
    if (place.length > 3 && places.has(place) && `-${slug}-`.includes(`-${place}-`)) named.add(place);
  }
  const segments = withoutEmployerSuffix(withoutCollisionSuffix(slug), job).split('-');
  for (const town of towns) places.add(town);
  const code = cantonCodeAfterTown(segments, places);
  if (code && resolveCantonGroup(code) !== resolveCantonGroup(location.canton)) return false;
  // «nidau-be»: the town is the word before the code.
  if (code) segments.pop();
  if (named.size > 0) return !namesSecondTown(segments, places, job, location.canton);
  // The longest official name wins: «st-gallen» before «gallen».
  for (let size = Math.min(4, segments.length); size >= 1; size--) {
    const town = segments.slice(-size).join('-');
    const cantons = cantonsOfName(canonicalSwissCityName(spaced(town)));
    if (cantons.size === 0) continue;
    return cantons.has(location.canton) && (towns.size === 0 || towns.has(town))
      && !namesSecondTown(segments, new Set([...places, town]), job, location.canton);
  }
  return true;
}

/** Validate the recorded location, using a slug only to detect contradictory locality evidence. */
export function archiveLocationMatchesSlug(job: ExpiredArchiveRecord, slug: string): boolean {
  if (introducesOffensiveTerm(slug, '', jobOffensiveSourceTitle(job))) return false;
  const raw = job.location || job.addressLocality || '';
  if (!raw || isSlashSeparatedMultiLocation(raw)) return false;
  const location = splitJobLocation(raw, job.canton);
  if (location.conflict) return false;
  const city = location.city.replace(/^\d{4}\s+/, '');
  const cantons = swissMunicipalityCantons(city, { includeOfficialLocalities: true });
  const postalCode = String(job.postalCode ?? '').trim();
  const postalPlace = cantons.length === 0 ? resolveSwissPostalCodePlace(postalCode) : null;
  const tokens = city.split(/\s+/);
  const facilityLocality = cantons.length === 0 && tokens.length > 1 ? tokens.slice(1).join(' ') : '';
  const facilityCantons = facilityLocality
    ? swissMunicipalityCantons(facilityLocality, { includeOfficialLocalities: true })
    : [];
  const sourceNamesPostalCode = /^\d{4}$/.test(postalCode)
    && new RegExp(`(?:^|[-/])${postalCode}(?:[-/]|$)`).test(job.sourceIdentity ?? '');
  const confirmedLocality = cantons.length > 0 ? city
    : postalPlace?.canton === location.canton && sourceNamesPostalCode ? postalPlace.locality
      : location.canton && facilityCantons.includes(location.canton)
        && resolveSwissPostalCodeCanton(postalCode) === location.canton ? facilityLocality : '';
  if (!confirmedLocality || (cantons.length > 0
    && !(location.canton ? cantons.includes(location.canton) : cantons.length === 1))) return false;
  const locality = normalizeCitySlug(canonicalSwissCityName(confirmedLocality));
  if (job.addressLocality) {
    const split = splitJobLocation(job.addressLocality, location.canton);
    if (split.conflict || ![locality, normalizeCitySlug(city)].includes(normalizeCitySlug(canonicalSwissCityName(split.city.replace(/^\d{4}\s+/, ''))))) return false;
  }
  const leaf = withoutCollisionSuffix(slug);
  const locations = new Set([locality, normalizeCitySlug(city), normalizeCitySlug(raw)]);
  if ([...locations].some((candidate) => endsWith(leaf, candidate))) return true;
  const locationLeaf = withoutEmployerSuffix(leaf, job);
  if ([...locations].some((candidate) => endsWith(locationLeaf, candidate))) return true;
  // Legacy employer/numeric leaves often contain no locality. A recognizable
  // but different municipality before the employer still makes the claim unsafe.
  const segments = locationLeaf.split('-');
  for (let size = 1; size <= Math.min(4, segments.length); size++) {
    const suffix = segments.slice(-size).join(' ');
    if (swissMunicipalityCantons(suffix, { includeOfficialLocalities: true }).length > 0) return false;
  }
  return true;
}

/**
 * Exact route-specific evidence for an emitted compatibility mirror.
 * `routeClaims`: the job's expired route claims (all, or every claim of
 * `slug`) when the caller already derived them; deriving costs every
 * locale × alias route of the job.
 */
export function hasExplicitExpiredRouteOwner(
  job: ExpiredArchiveRecord | undefined, slug: string, locale: string, routeClaims?: ExpiredArchiveRouteClaims,
): boolean {
  if (!job) return false;
  return (routeClaims ?? jobDetailOwnershipRouteClaimsFor(job, { expired: true })).some((claim) => (
    claim.resolved && claim.routeOwner === true
    && claim.locale === locale && claim.slug === slug
  ));
}

/** Check the actual locale path before either renderer can use the payload. */
export function verifiedExpiredArchiveRoute(
  job: ExpiredArchiveRecord | undefined, slug: string, locale: string, exactOnly = false,
  routeClaims?: ExpiredArchiveRouteClaims,
): boolean {
  return Boolean(job && hasRecordedJobIdentity(job)
    && expiredSlugRank(job, slug, locale) >= (exactOnly ? 2 : 1)
    && (archiveLocationMatchesSlug(job, slug) || ownSlugNamesPosting(job, slug)
      || hasExplicitExpiredRouteOwner(job, slug, locale, routeClaims)));
}
