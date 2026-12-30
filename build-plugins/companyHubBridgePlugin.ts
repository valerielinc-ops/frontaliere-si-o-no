/**
 * Company-hub bridge plugin — emits 200 HTML pages for the 15 GSC
 * `Indicizzata Non trovata` URLs of the form
 * `/{locale}/{section}/(azienda|company|unternehmen|firma|entreprise|societe)-{company}/`
 * (Cohort 4).
 *
 * Why these 404 today
 * -------------------
 * JobBoard.tsx renders `<a href>` to company-filtered URLs from the
 * job-detail gate (`buildCompanySearchSlug`). Google crawls them but no
 * build plugin emitted static HTML for the `azienda-*` namespace — the
 * SPA's `parseCompanySlugFilter` handles the filter on hydration, but a
 * cold visit to the URL hits GH Pages' 404 fallback before JS runs.
 *
 * Approach (200, no 301) mirrors locationHubBridgePlugin (PR #89):
 *
 *   matched   (4 URLs, company in jobs.json):
 *     - canonical → self
 *     - body: H1 "Annunci di {Company}" + count + locale lede
 *     - SPA hydrates with company filter → real listings + AdSense
 *
 *   unmatched (company has rotated out or has no job in this section):
 *     - keep the legacy URL as a canton-scoped, indexable empty state with a
 *       self-canonical; the national `/aziende/<slug>/` profile is a different
 *       intent and must not replace this filter page;
 *     - when the employer has active jobs elsewhere, show a prominent link to
 *       the nearest canton-specific company filter with its live count;
 *     - declared brand aliases still use their explicit noindex bridge.
 *
 * Matched pages and empty legacy filters are `index,follow`, collision-safe.
 *
 * Sitemap policy: bridge pages NOT added — they're alias filter URLs.
 */

import { cantonPlacePhrase } from '../services/cantonList';
import path from 'node:path';
import fs from 'node:fs';
import type { Plugin } from 'vite';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { buildBridgeBreadcrumbLd, JOBS_SECTION_LABEL } from './shared/bridgeBreadcrumb';
import { renderCantonSeoProse, buildCantonSeoProseFaqItems, type CantonSeoLocale } from './shared/cantonSeoProse';
import { isSliceFile } from '../scripts/lib/crawler-slice-files.mjs';
import { isHeldFromPublication } from '../scripts/lib/translation-publication-hold.mjs';
import {
  activeJobLivenessExclusionReason,
  selectLiveListingInventory,
} from '../scripts/lib/active-job-liveness.mjs';
import { readJsonFile } from '../scripts/lib/read-large-json.mjs';
import type { Locale } from '../services/i18n';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { ALL_CANTON_CODES, COMPANY_ROUTE_PREFIX, resolveCantonSection, resolveJobCanton } from './shared/cantonSection';
import { getCantonDisplayName } from './shared/cantonDisplay';
import { buildCanonicalBridgePage } from './constants';
import { isBrandAlias, resolveBrandCanonical } from './shared/brandCanonicalMap';
import { buildTitleWithBrand, composePlaceTitle } from './shared/titleSuffix';
import { SECTION_LEGACY_TI } from './shared/cantonSection';
import { getEmployerBrandBySlug } from '../services/employerBrands';
import { renderEmployerBrandWithoutAds } from './shared/employerBrandSections';
import { getSafeDistPageTargets, isDistPathOverFilesystemLimits, isSafeDistPath } from './shared/distPathSafety';
import { hasClaimedOrReservedPath } from './sharedWriteRegistry';

const BASE_URL = 'https://frontaliereticino.ch';

const SECTION_SLUG: Record<Locale, string> = SECTION_LEGACY_TI;

// `COMP_PREFIX` is the same {it,en,de,fr}->prefix mapping as
// `COMPANY_ROUTE_PREFIX` in shared/cantonSection.ts (single source of truth,
// also used by jobsSeoPagesPlugin.ts / jobOrphanBridgePlugin.ts) — aliased
// under the local name to avoid touching the ~10 downstream `COMP_PREFIX[locale]`
// call sites in this file.
const COMP_PREFIX: Record<Locale, string> = COMPANY_ROUTE_PREFIX;
const COMPANY_SEGMENT_PREFIXES = new Set(['azienda', 'company', 'unternehmen', 'firma', 'entreprise', 'societe']);

const LOCALE_PREFIX: Record<Locale, string> = { it: '', en: '/en', de: '/de', fr: '/fr' };
const OG_LOCALE: Record<Locale, string> = { it: 'it_CH', en: 'en_US', de: 'de_CH', fr: 'fr_CH' };

interface HubEntry {
  readonly locale: Locale;
  readonly companySlug: string;
  readonly url: string;
  readonly kind: 'matched' | 'unmatched';
  readonly displayName: string;
  readonly jobCount: number;
}

interface HubsFile {
  readonly hubs: HubEntry[];
}

interface BridgeCopy {
  readonly matchedTitle: (c: string, n: number) => string;
  readonly matchedDescription: (c: string, n: number) => string;
  readonly matchedH1: (c: string, n: number) => string;
  readonly matchedLede: (c: string, n: number) => string;
  readonly browseAllLabel: string;
}

const COPY: Record<Locale, BridgeCopy> = {
  it: {
    matchedTitle: (c, n) => composePlaceTitle([
      `Offerte di lavoro ${c} — ${n} annunci attivi`,
      `Offerte di lavoro ${c} — ${n} annunci`,
      `Offerte di lavoro ${c}`,
    ], undefined, (s) => esc(s).length),
    matchedDescription: (c, n) => `${n} annunci attivi di ${c} per frontalieri italo-svizzeri. Stipendio netto Permit G/B, fiscalità dell’accordo bilaterale, mappa pendolarismo TILO.`,
    matchedH1: (c, n) => `${n} annunci di ${c}`,
    matchedLede: (c, n) => `Trovi ${n} annunci attivi di ${c} aggiornati ogni giorno. Ogni offerta riporta il calcolo automatico dello stipendio netto Permit G (vivere in Italia) vs Permit B (vivere in Svizzera), le tempistiche di pendolarismo verso il confine ticinese e le agevolazioni fiscali introdotte dall’accordo bilaterale italo-svizzero.`,
    browseAllLabel: 'Sfoglia tutti gli annunci attivi',
  },
  en: {
    matchedTitle: (c, n) => composePlaceTitle([
      `Jobs at ${c} — ${n} cross-border openings`,
      `Jobs at ${c} — ${n} openings`,
      `Jobs at ${c}`,
    ], undefined, (s) => esc(s).length),
    matchedDescription: (c, n) => `${n} active openings at ${c} for Italian-Swiss cross-border workers. Permit G/B net salary, bilateral agreement tax adjustments, TILO commute map.`,
    matchedH1: (c, n) => `${n} openings at ${c}`,
    matchedLede: (c, n) => `Find ${n} active openings at ${c}, updated daily. Each listing carries the automatic net-salary calculation under Permit G (commuting from Italy) vs Permit B (Swiss residency), commute timetables to the Ticino border and the tax adjustments introduced by the Italy-Switzerland bilateral agreement.`,
    browseAllLabel: 'Browse all active listings',
  },
  de: {
    matchedTitle: (c, n) => composePlaceTitle([
      `Stellen bei ${c} — ${n} aktive Inserate`,
      `Stellen bei ${c} — ${n} Inserate`,
      `Stellen bei ${c}`,
    ], undefined, (s) => esc(s).length),
    matchedDescription: (c, n) => `${n} aktive Stellen bei ${c} für italienisch-schweizerische Grenzgänger. Permit G/B Nettolohn, Steuer-Anpassungen des bilateralen Abkommens, TILO-Pendelfahrpläne.`,
    matchedH1: (c, n) => `${n} Inserate von ${c}`,
    matchedLede: (c, n) => `Finden Sie ${n} aktive Stellen bei ${c}, täglich aktualisiert. Jedes Inserat enthält die automatische Nettolohn-Berechnung unter Permit G (Pendeln aus Italien) vs Permit B (Wohnsitz Schweiz), Pendlerfahrpläne zur Tessiner Grenze und die steuerlichen Anpassungen des italienisch-schweizerischen Abkommens.`,
    browseAllLabel: 'Alle aktiven Stellen ansehen',
  },
  fr: {
    matchedTitle: (c, n) => composePlaceTitle([
      `Emplois chez ${c} — ${n} offres actives`,
      `Emplois chez ${c} — ${n} offres`,
      `Emplois chez ${c}`,
    ], undefined, (s) => esc(s).length),
    matchedDescription: (c, n) => `${n} offres actives chez ${c} pour frontaliers italo-suisses. Salaire net Permit G/B, ajustements fiscaux de l’accord bilatéral, horaires TILO.`,
    matchedH1: (c, n) => `${n} annonces de ${c}`,
    matchedLede: (c, n) => `Trouvez ${n} offres actives chez ${c}, mises à jour quotidiennement. Chaque annonce inclut le calcul automatique du salaire net sous Permit G (frontalier depuis l'Italie) vs Permit B (résidence suisse), les horaires de transport vers la frontière tessinoise et les ajustements fiscaux de l’accord bilatéral italo-suisse.`,
    browseAllLabel: 'Parcourir toutes les annonces actives',
  },
};

function esc(value: string): string {
  return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

type CompanyCantonCounts = Map<string, number>;
type CompanyCantonAvailability = Map<string, CompanyCantonCounts>;

interface CantonSuggestion {
  readonly code: string;
  readonly count: number;
}

// Approximate canton-capital centres used only to choose the empty-state
// suggestion. This is a ranking aid, not a commute-distance claim; if two
// cantons are similarly close, the one with more live openings wins.
const CANTON_CENTRES: Readonly<Record<string, readonly [number, number]>> = {
  AG: [47.39, 8.05],
  // Group keys are returned by resolveJobCanton; member aliases keep the
  // ranking safe for direct canton-code inputs in legacy/profile snapshots.
  AI: [47.36, 9.34],
  AR: [47.36, 9.34],
  APPENZELLO: [47.36, 9.34],
  BE: [46.95, 7.45],
  BL: [47.55, 7.67],
  BS: [47.55, 7.67],
  BASILEA: [47.55, 7.67],
  FR: [46.80, 7.15],
  GE: [46.20, 6.15],
  GL: [47.04, 9.07],
  GR: [46.85, 9.53],
  JU: [47.36, 7.34],
  LU: [47.05, 8.31],
  NE: [46.99, 6.93],
  NW: [46.96, 8.37],
  OW: [46.90, 8.25],
  SG: [47.42, 9.38],
  SH: [47.70, 8.63],
  SO: [47.21, 7.54],
  SZ: [47.02, 8.65],
  TG: [47.56, 8.90],
  TI: [46.20, 9.02],
  UR: [46.88, 8.64],
  VD: [46.52, 6.63],
  VS: [46.23, 7.36],
  ZG: [47.17, 8.52],
  ZH: [47.38, 8.54],
};

function cantonDistance(code: string, originCode: string): number {
  const centre = CANTON_CENTRES[code];
  const origin = CANTON_CENTRES[originCode] ?? CANTON_CENTRES.TI;
  if (!centre || !origin) return Number.POSITIVE_INFINITY;
  // One degree of longitude is shorter than one degree of latitude at
  // the origin's latitude. Only relative ordering matters here.
  const latKm = (centre[0] - origin[0]) * 111;
  const lonKm = (centre[1] - origin[1]) * 75;
  return Math.hypot(latKm, lonKm);
}

function activeJobIdentity(job: Record<string, unknown>, company: string, canton: string): string {
  const stable = job.id || job.url || job.slug;
  if (stable) return String(stable);
  return [company, job.title, job.location, canton].map((part) => String(part || '')).join('|');
}

/**
 * Read the same active crawler slices that seed company-hub discovery and
 * build a live company → canton → count index for empty-state suggestions.
 * The generated employer-profile dataset overrides slice counts when present,
 * because it is the same filtered snapshot used by `/aziende/<slug>/` and is
 * therefore the right count to expose in the suggestion banner. The fallback
 * to data/jobs.json keeps curated GSC entries useful in a checkout that has no
 * per-crawler slices.
 */
function loadCompanyCantonAvailability(rootDir: string): CompanyCantonAvailability {
  const availability: CompanyCantonAvailability = new Map();
  const crawlerDir = path.join(rootDir, 'data', 'jobs', 'by-crawler');
  const sources: string[] = [];
  if (fs.existsSync(crawlerDir)) {
    for (const file of fs.readdirSync(crawlerDir)) {
      if (isSliceFile(file)) sources.push(path.join(crawlerDir, file));
    }
  }
  if (sources.length === 0) {
    const assembledPath = path.join(rootDir, 'data', 'jobs.json');
    if (fs.existsSync(assembledPath)) sources.push(assembledPath);
  }

  const liveCandidates: Array<Record<string, unknown>> = [];
  for (const source of sources) {
    try {
      const parsed = readJsonFile(source) as unknown;
      const jobs = Array.isArray(parsed)
        ? parsed as Array<Record<string, unknown>>
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { jobs?: unknown }).jobs)
          ? (parsed as { jobs: Array<Record<string, unknown>> }).jobs
          : [];
      for (const job of jobs) {
        if (!job || typeof job !== 'object' || Array.isArray(job)) continue;
        liveCandidates.push(job);
      }
    } catch {
      // A malformed optional slice must not prevent the other bridges from
      // being emitted; autoDiscoverCompanyHubs follows the same policy.
    }
  }

  const seenJobs = new Set<string>();
  for (const job of selectLiveListingInventory(liveCandidates)) {
    const company = String(job.company || '').trim();
    if (!company) continue;
    // A job held out of publication for translation (agency admission
    // threshold) is not on the site: suggesting its canton would link to
    // an empty section.
    if (isHeldFromPublication(job)) continue;
    const canton = resolveJobCanton({
      canton: typeof job.canton === 'string' ? job.canton : undefined,
      location: typeof job.location === 'string' ? job.location : undefined,
    });
    const identity = activeJobIdentity(job, company, canton);
    const companySlugs = new Set([
      slugifyCompanyName(company),
      slugifyCompanyName(String(job.companyKey || '')),
    ].filter(Boolean));
    for (const companySlug of companySlugs) {
      const seenKey = `${companySlug}::${identity}`;
      if (seenJobs.has(seenKey)) continue;
      seenJobs.add(seenKey);
      const byCanton = availability.get(companySlug) ?? new Map<string, number>();
      byCanton.set(canton, (byCanton.get(canton) ?? 0) + 1);
      availability.set(companySlug, byCanton);
    }
  }

  const profilesPath = path.join(rootDir, 'data', 'employer-profiles.json');
  if (fs.existsSync(profilesPath)) {
    try {
      const dataset = JSON.parse(fs.readFileSync(profilesPath, 'utf-8')) as {
        profiles?: Array<{
          slug?: string;
          name?: string;
          companyKey?: string;
          cantons?: Array<{ name?: string; count?: number }>;
        }>;
      };
      for (const profile of dataset.profiles ?? []) {
        const counts = new Map<string, number>();
        for (const canton of profile.cantons ?? []) {
          const code = resolveJobCanton({ canton: String(canton.name || '') });
          const count = Number(canton.count);
          if (Number.isFinite(count) && count > 0) counts.set(code, count);
        }
        if (counts.size === 0) continue;
        const profileSlugs = new Set([
          String(profile.slug || '').trim(),
          slugifyCompanyName(String(profile.name || '')),
          slugifyCompanyName(String(profile.companyKey || '')),
        ].filter(Boolean));
        for (const companySlug of profileSlugs) availability.set(companySlug, new Map(counts));
      }
    } catch {
      // Keep the crawler-derived availability if the optional profile snapshot
      // is absent or malformed.
    }
  }
  return availability;
}

function findCompanyCantonSuggestions(
  entry: HubEntry,
  availability: CompanyCantonAvailability,
  currentCanton: string,
): CantonSuggestion[] {
  const byCanton = availability.get(entry.companySlug)
    ?? availability.get(slugifyCompanyName(entry.displayName));
  if (!byCanton) return [];
  return [...byCanton.entries()]
    .filter(([code, count]) => code !== currentCanton && count > 0)
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => {
      const distanceDelta = cantonDistance(a.code, currentCanton) - cantonDistance(b.code, currentCanton);
      if (distanceDelta !== 0) return distanceDelta;
      if (a.count !== b.count) return b.count - a.count;
      return a.code.localeCompare(b.code);
    });
}

function buildCantonCompanyPath(locale: Locale, canton: string, companySlug: string): string {
  const section = resolveCantonSection(locale, canton);
  return `${LOCALE_PREFIX[locale]}/${section}/${COMP_PREFIX[locale]}-${companySlug}/`.replace(/\/+/g, '/');
}

function localizedCountLabel(locale: Locale, count: number): string {
  if (locale === 'it') return `${count} annunci${count === 1 ? 'o' : ''}`;
  if (locale === 'en') return `${count} opening${count === 1 ? '' : 's'}`;
  if (locale === 'de') return `${count} Stelle${count === 1 ? '' : 'n'}`;
  return `${count} offre${count === 1 ? '' : 's'}`;
}

function renderOtherCantonBanner(
  entry: HubEntry,
  currentCanton: string,
  suggestions: readonly CantonSuggestion[],
): string {
  const nearest = suggestions[0];
  if (!nearest) return '';
  const locale = entry.locale;
  const currentCantonLabel = getCantonDisplayName(currentCanton, locale);
  const cantonLabel = getCantonDisplayName(nearest.code, locale);
  const companyLabel = esc(entry.displayName);
  const currentCantonLabelHtml = esc(currentCantonLabel);
  const cantonLabelHtml = esc(cantonLabel);
  const href = `${BASE_URL}${buildCantonCompanyPath(locale, nearest.code, entry.companySlug)}`;
  const countLabel = localizedCountLabel(locale, nearest.count);
  const heading = locale === 'it'
    ? `Altri annunci di ${entry.displayName}`
    : locale === 'en'
      ? `More ${entry.displayName} openings`
      : locale === 'de'
        ? `Weitere Stellen bei ${entry.displayName}`
        : `D'autres offres chez ${entry.displayName}`;
  const body = locale === 'it'
    ? `Non risultano annunci attivi di ${companyLabel} ${esc(cantonPlacePhrase(currentCantonLabel, 'it'))}. Il cantone più vicino con offerte è ${cantonLabelHtml}: <strong>${esc(countLabel)}</strong>.`
    : locale === 'en'
      ? `There are no active ${companyLabel} openings in ${currentCantonLabelHtml}. The nearest canton with jobs is ${cantonLabelHtml}: <strong>${esc(countLabel)}</strong>.`
      : locale === 'de'
        ? `Derzeit gibt es keine aktiven Stellen von ${companyLabel} im Kanton ${currentCantonLabelHtml}. Im nächstgelegenen Kanton mit offenen Stellen, ${cantonLabelHtml}, gibt es <strong>${esc(countLabel)}</strong>.`
        : `Aucune offre active de ${companyLabel} n'est actuellement disponible ${esc(cantonPlacePhrase(currentCantonLabel, 'fr'))}. Le canton le plus proche avec des offres est ${cantonLabelHtml} : <strong>${esc(countLabel)}</strong>.`;
  const cta = locale === 'it'
    ? `Vedi gli annunci ${cantonPlacePhrase(cantonLabel, 'it')}`
    : locale === 'en'
      ? `View openings in ${cantonLabel}`
      : locale === 'de'
        ? `Stellen ${cantonPlacePhrase(cantonLabel, 'de')} ansehen`
        : `Voir les offres ${cantonPlacePhrase(cantonLabel, 'fr')}`;
  const alternatives = suggestions.slice(1, 4).map((suggestion) => {
    const label = getCantonDisplayName(suggestion.code, locale);
    const altHref = `${BASE_URL}${buildCantonCompanyPath(locale, suggestion.code, entry.companySlug)}`;
    return `<a href="${esc(altHref)}">${esc(label)} (${suggestion.count})</a>`;
  }).join(' · ');
  const moreLabel = locale === 'it' ? 'Altre sedi:' : locale === 'en' ? 'Other locations:' : locale === 'de' ? 'Weitere Standorte:' : 'Autres sites :';
  return `<aside class="s-0kclVO" data-company-canton-fallback aria-label="${esc(heading)}">
    <h2 class="s-0mu3_h">${esc(heading)}</h2>
    <p class="s-0kQbve">${body}</p>
    <p class="s-4GMup_"><a class="s-_B_R2g" href="${esc(href)}">${esc(cta)} →</a></p>
    ${alternatives ? `<p class="s-4s9CFT">${esc(moreLabel)} ${alternatives}</p>` : ''}
  </aside>`;
}

function buildHubPath(locale: Locale, companySlug: string): string {
  return `${LOCALE_PREFIX[locale]}/${SECTION_SLUG[locale]}/${COMP_PREFIX[locale]}-${companySlug}/`.replace(/\/+/g, '/');
}

function withLeadingTrailingSlash(pathname: string): string {
  const clean = `/${String(pathname || '').replace(/^\/+|\/+$/g, '')}/`;
  return clean.replace(/\/+/g, '/');
}

function pathFromHubUrl(entry: HubEntry): string | null {
  try {
    const pathname = new URL(entry.url).pathname;
    const segments = pathname.split('/').filter(Boolean);
    let cursor = 0;
    const expectedLocalePrefix = LOCALE_PREFIX[entry.locale].replace(/^\//, '');
    if (entry.locale !== 'it') {
      if (segments[0] !== expectedLocalePrefix) return null;
      cursor = 1;
    }
    if (segments.length !== cursor + 2) return null;
    const companySegment = segments[cursor + 1];
    const dashIdx = companySegment.indexOf('-');
    if (dashIdx <= 0) return null;
    const prefix = companySegment.slice(0, dashIdx);
    const slug = companySegment.slice(dashIdx + 1);
    if (!COMPANY_SEGMENT_PREFIXES.has(prefix) || slug !== entry.companySlug) return null;
    return withLeadingTrailingSlash(pathname);
  } catch {
    return null;
  }
}

function buildEntryHubPath(entry: HubEntry): string {
  return pathFromHubUrl(entry) ?? buildHubPath(entry.locale, entry.companySlug);
}

/** Resolve the canton section encoded by a legacy company URL. */
function cantonCodeFromEntry(entry: HubEntry): string {
  const parts = buildEntryHubPath(entry).split('/').filter(Boolean);
  const sectionIndex = entry.locale === 'it' ? 0 : 1;
  const section = parts[sectionIndex] ?? SECTION_SLUG[entry.locale];
  return ALL_CANTON_CODES.find((code) => resolveCantonSection(entry.locale, code) === section) ?? 'TI';
}

function sectionPathFromEntry(entry: HubEntry): string {
  const hubPath = buildEntryHubPath(entry);
  const parts = hubPath.split('/').filter(Boolean);
  const sectionParts = entry.locale === 'it' ? parts.slice(0, 1) : parts.slice(0, 2);
  if (sectionParts.length > 0) return withLeadingTrailingSlash(sectionParts.join('/'));
  return `${LOCALE_PREFIX[entry.locale]}/${SECTION_SLUG[entry.locale]}/`.replace(/\/+/g, '/');
}

// Reverse-derive [sectionSlug, locale] tuples from the cathedral-allowed
// SECTION_SLUG map above so the cathedral-no-ti-hardcodes guard only has
// to track a single canonical source for the TI legacy section literals.
const SECTION_TO_LOCALE: ReadonlyArray<readonly [string, Locale]> =
  (Object.entries(SECTION_SLUG) as Array<[Locale, string]>).map(
    ([loc, slug]) => [slug, loc] as const,
  );

/**
 * Slug-segment normalizer mirroring runtime `slugifyCompany` in
 * components/community/JobBoard.tsx so auto-discovered bridge URLs match
 * the slugs that `buildCompanySearchSlug` produces from job-detail pages.
 */
function slugifyCompanyName(value: string): string {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .trim();
}

/**
 * Title-case helper for derived display names when the crawler dataset
 * does not provide a real `job.company` string (orphan-only entries).
 */
function humanizeSlug(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((p) => (p.length <= 2 ? p.toUpperCase() : p.charAt(0).toUpperCase() + p.slice(1)))
    .join(' ');
}

interface ParsedCompanyHubUrl {
  readonly locale: Locale;
  readonly companySlug: string;
}

/**
 * Parse `/[locale-prefix]/{section}/{compPrefix}-{slug}/` URLs (absolute or
 * path-only). Returns null when the URL does not match a company-hub shape.
 */
function parseCompanyHubUrl(rawUrl: string): ParsedCompanyHubUrl | null {
  if (!rawUrl) return null;
  let pathname: string;
  try {
    pathname = rawUrl.startsWith('http')
      ? new URL(rawUrl).pathname
      : (rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`);
  } catch { return null; }
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length < 2) return null;
  let cursor = 0;
  if (['en', 'de', 'fr'].includes(segments[0])) cursor = 1;
  const sectionSeg = segments[cursor];
  const companySeg = segments[cursor + 1];
  if (!sectionSeg || !companySeg) return null;
  const sectionLocale = (segments[0] === 'en' || segments[0] === 'de' || segments[0] === 'fr')
    ? segments[0] as Locale
    : (SECTION_TO_LOCALE.find(([s]) => s === sectionSeg)?.[1] ?? 'it');
  const dashIdx = companySeg.indexOf('-');
  if (dashIdx <= 0) return null;
  const prefix = companySeg.slice(0, dashIdx);
  const slug = companySeg.slice(dashIdx + 1);
  if (!COMPANY_SEGMENT_PREFIXES.has(prefix)) return null;
  if (!slug) return null;
  return { locale: sectionLocale, companySlug: slug };
}

/**
 * Auto-discover company-hub orphan URLs from the broadest available data
 * sources, so the bridge plugin covers every `azienda-*` (or locale
 * equivalent) URL that Google has indexed OR that the crawler has ever
 * generated, even when the company is no longer in `data/jobs.json`.
 *
 * Sources (union):
 *  1. `data/gsc-job-urls.json`             — GSC-confirmed indexed URLs.
 *  2. `data/orphan-pages-audit.json`       — sitemap-derived orphan examples.
 *  3. `data/orphan-indexed-job-slugs.json` — indexed slugs whose company segment we approximate.
 *  4. `data/jobs/by-crawler/<key>.json`    — forward coverage for every crawler-known company.
 *
 * Entries are always emitted as `kind: 'unmatched'` because the canonical
 * company landing for in-dataset companies is already emitted by the other
 * SSG plugins. At closeBundle the bridge emits a self-canonical,
 * indexable canton-filter empty state when the specialised emitter has no
 * active jobs for that section; it never substitutes the Switzerland-wide
 * profile. The empty state links to the nearest active company canton when
 * the crawler has one.
 */
export function autoDiscoverCompanyHubs(rootDir: string): HubEntry[] {
  const seen = new Map<string, HubEntry>(); // key = `${locale}::${companySlug}`
  const displayNameByItSlug = new Map<string, string>();

  // (4) Crawler universe — seeds display names for matching IT slugs and,
  // critically, seeds a bridge entry for EVERY locale (not just IT).
  //
  // Previously this only registered `it::${slug}`, so a company whose jobs
  // never surfaced in `data/gsc-job-urls.json` / `data/orphan-pages-audit.json`
  // (issue #3310) got an IT bridge page but no en/de/fr equivalent — a real
  // 404 on JobBoard.tsx's own company-filter links, which render identically
  // in every locale. The company-hub URL shape is locale-symmetric
  // (`buildHubPath` / `COMP_PREFIX` / `SECTION_SLUG` all key on the same 4
  // locales), so the crawler universe must seed all 4, matching the coverage
  // GSC/orphan-audit already prove exists for these URLs (e.g. the historical
  // `/en|de|fr/.../company|unternehmen|entreprise-*` hits in
  // `data/evidence-index.json` and `data/cf-hot-404s.json`).
  // Route identity outlives the last active job. Archived slices are arrays,
  // unlike the active { jobs } envelopes; they seed empty filters only and
  // never enter loadCompanyCantonAvailability's active counts.
  const crawlerSources = [
    { dir: path.join(rootDir, 'data', 'jobs', 'by-crawler'), archived: false },
    { dir: path.join(rootDir, 'data', 'jobs', 'expired', 'by-crawler'), archived: true },
  ];
  for (const { dir: crawlerDir, archived } of crawlerSources) {
    if (!fs.existsSync(crawlerDir)) continue;
    // Stesso predicato di scripts/lib/crawler-slice-files.mjs: `.endsWith('.json')`
    // da solo leggeva come slice anche i companion `-locale-cache.json` e gli
    // orfani `<key>.json.cleanup-tmp.json` lasciati da un housekeeping ucciso a
    // meta'. Qui il danno non e' un conteggio sballato ma un NOME AZIENDA
    // stantio pubblicato sulle pagine company-hub (SEO), perche' questo ciclo
    // alimenta `displayNameByItSlug` prendendo `jobs.find((j) => j?.company)`.
    for (const file of fs.readdirSync(crawlerDir)) {
      if (!isSliceFile(file)) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(crawlerDir, file), 'utf-8'));
        const jobs: Array<{ company?: unknown; companyKey?: unknown }> = archived
          ? (Array.isArray(raw) ? raw : [])
          : (Array.isArray(raw?.jobs) ? raw.jobs : []);
        // A crawler slice is not guaranteed to be single-employer: dedicated
        // sources can retain multiple display identities for one stable key.
        // Register every valid company record; sampling the first one leaves
        // later identities without a bridge and turns their locale links into
        // origin 404s when the specialised SSG emitter has no active row.
        for (const job of jobs) {
          const company = typeof job?.company === 'string' ? job.company.trim() : '';
          if (!company) continue;
          const slug = slugifyCompanyName(company);
          if (!slug) continue;
          if (!archived || !displayNameByItSlug.has(slug)) displayNameByItSlug.set(slug, company);
          const seedSlug = (candidateSlug: string, displayName = company): void => {
            for (const locale of Object.keys(LOCALE_PREFIX) as Locale[]) {
              const key = `${locale}::${candidateSlug}`;
              if (!seen.has(key)) {
                seen.set(key, {
                  locale,
                  companySlug: candidateSlug,
                  url: `${BASE_URL}${buildHubPath(locale, candidateSlug)}`,
                  kind: 'unmatched',
                  displayName,
                  jobCount: 0,
                });
              }
            }
          };
          seedSlug(slug);
          // ALSO seed the crawler's stable `companyKey` slug when it differs
          // from the display-name slug (issue: hub-bridge slug drift). Almost
          // half the crawler universe (204/414 companies) has a companyKey
          // that diverges from slugifyCompanyName(company) — e.g. company
          // "Ostschweizer Kinderspital" / companyKey "kispi-sg" — because
          // companyKey is often a shorter/older stable id (sometimes the
          // literal legacy URL slug that got indexed/linked before the
          // company's display name changed or before brand-alias folding was
          // introduced), while the display name alone slugifies to something
          // else entirely ("ostschweizer-kinderspital"). Without this, any
          // historically-indexed `azienda-{companyKey}` URL for such a company
          // never gets a bridge candidate from the crawler-universe source and
          // dead-ends at the origin unless GSC/orphan-audit happens to have
          // recorded it separately.
          const keySlug = typeof job?.companyKey === 'string'
            ? slugifyCompanyName(job.companyKey)
            : '';
          if (keySlug && keySlug !== slug) seedSlug(keySlug);
          if (archived) {
            for (const candidate of [slug, keySlug]) {
              const primary = resolveBrandCanonical(candidate);
              if (primary && primary !== candidate) seedSlug(primary, humanizeSlug(primary));
            }
          }
        }
      } catch { /* skip malformed crawler file */ }
    }
  }

  const ingestUrl = (rawUrl: string): void => {
    const parsed = parseCompanyHubUrl(rawUrl);
    if (!parsed) return;
    const key = `${parsed.locale}::${parsed.companySlug}`;
    if (seen.has(key)) return;
    const display =
      displayNameByItSlug.get(parsed.companySlug) ?? humanizeSlug(parsed.companySlug);
    seen.set(key, {
      locale: parsed.locale,
      companySlug: parsed.companySlug,
      url: rawUrl.startsWith('http') ? rawUrl : `${BASE_URL}${withLeadingTrailingSlash(rawUrl)}`,
      kind: 'unmatched',
      displayName: display,
      jobCount: 0,
    });
  };

  // (1) GSC indexed URLs.
  const gscUrlsPath = path.join(rootDir, 'data', 'gsc-job-urls.json');
  if (fs.existsSync(gscUrlsPath)) {
    try {
      const arr = JSON.parse(fs.readFileSync(gscUrlsPath, 'utf-8'));
      if (Array.isArray(arr)) for (const u of arr) ingestUrl(String(u));
    } catch { /* skip */ }
  }

  // (2) sitemap-derived orphan examples.
  const orphanAuditPath = path.join(rootDir, 'data', 'orphan-pages-audit.json');
  if (fs.existsSync(orphanAuditPath)) {
    try {
      const audit = JSON.parse(fs.readFileSync(orphanAuditPath, 'utf-8'));
      const perSitemap = audit?.perSitemap;
      if (perSitemap && typeof perSitemap === 'object') {
        for (const entry of Object.values<any>(perSitemap)) {
          const examples = Array.isArray(entry?.examples) ? entry.examples : [];
          for (const u of examples) ingestUrl(String(u));
        }
      }
    } catch { /* skip */ }
  }

  return [...seen.values()];
}

function renderMatchedPage(entry: HubEntry, distDir: string): string {
  const locale = entry.locale;
  const copy = COPY[locale];
  const cantonDisplay = getCantonDisplayName(cantonCodeFromEntry(entry), locale);
  const hubPath = buildEntryHubPath(entry);
  const canonicalUrl = `${BASE_URL}${hubPath}`;
  const sectionPath = sectionPathFromEntry(entry);
  // ── audit:text-html-ratio gate (Semrush "low text/HTML") ──────────
  // The matched bridge page was emitting ~6.5 KB of HTML with ~400 bytes
  // of visible prose (~6 % ratio). Append the canton-aware SEO prose
  // helper (intro + methodology + permit context + 4 FAQ + cross-links)
  // BELOW the data block so mobile-first content positioning is
  // preserved (CLAUDE.md non-negotiables #15/#17).
  const proseOpts = {
    locale: locale as CantonSeoLocale,
    cantonDisplay,
    slot: 'company-landing' as const,
    entityName: entry.displayName,
    countHint: entry.jobCount,
    ctaHref: `${BASE_URL}${sectionPath}`.replace(/(?<!:)\/+/g, '/'),
    ctaLabel: copy.browseAllLabel,
  };
  const proseHtml = renderCantonSeoProse(proseOpts);
  const bodyHtml = `<main class="cluster-seo-prose s-zry6VY">
    <header class="s-v0ohjg"><h1 class="s-hiC5FI">${esc(copy.matchedH1(entry.displayName, entry.jobCount))}</h1></header>
    <p class="s-cbFAda">${esc(copy.matchedLede(entry.displayName, entry.jobCount))}</p>
    <p class="s-elb1Sb"><a class="s-nF5mos" href="${esc(`${BASE_URL}${sectionPath}`.replace(/(?<!:)\/+/g, '/'))}">${esc(copy.browseAllLabel)} →</a></p>
    ${proseHtml}
  </main>`;
  const breadcrumbLd = buildBridgeBreadcrumbLd({
    locale,
    baseUrl: BASE_URL,
    sectionLabel: JOBS_SECTION_LABEL[locale],
    sectionPath,
    pageLabel: entry.displayName,
    canonicalUrl,
  });
  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: locale,
    mainEntity: buildCantonSeoProseFaqItems(proseOpts),
  });
  return buildSeoPageHtml({
    locale, title: copy.matchedTitle(entry.displayName, entry.jobCount),
    description: copy.matchedDescription(entry.displayName, entry.jobCount),
    canonicalUrl, robots: 'index,follow', ogType: 'website', ogLocale: OG_LOCALE[locale],
    hreflangHtml: '', jsonLdScripts: [breadcrumbLd, faqLd], bodyHtml, distDir, seoMainClass: 'cluster-seo-prose',
  });
}

function renderUnmatchedPage(
  entry: HubEntry,
  distDir: string,
  availability: CompanyCantonAvailability,
): string {
  const locale = entry.locale;
  const copy = COPY[locale];
  const currentCanton = cantonCodeFromEntry(entry);
  const cantonDisplay = getCantonDisplayName(currentCanton, locale);
  const hubPath = buildEntryHubPath(entry);
  const canonicalUrl = `${BASE_URL}${hubPath}`;
  const sectionPath = `${BASE_URL}${sectionPathFromEntry(entry)}`.replace(/(?<!:)\/+/g, '/');
  const cantonSuggestions = findCompanyCantonSuggestions(entry, availability, currentCanton);
  const otherCantonBannerHtml = renderOtherCantonBanner(entry, currentCanton, cantonSuggestions);
  // A stable legacy/companyKey slug can identify a different display variant
  // from the current job.company label. Keep that route identity in the title
  // so two empty-state filters for the same umbrella employer are distinct.
  const displayNameForTitle = slugifyCompanyName(entry.displayName) === entry.companySlug
    ? entry.displayName
    : `${entry.displayName} (${humanizeSlug(entry.companySlug)})`;
  // An unmatched legacy company URL is still a valid canton filter: it means
  // that the employer is known elsewhere, but there is no active posting in
  // this section today. Keep that fact on the URL itself. Do not consolidate
  // it to `/aziende/<slug>/`, whose intent and job set are Switzerland-wide.
  const emptyTitle = locale === 'it'
    ? `${displayNameForTitle}: nessun annuncio ${cantonPlacePhrase(cantonDisplay, 'it')}`
    : locale === 'en'
      ? `${displayNameForTitle}: no jobs in ${cantonDisplay}`
      : locale === 'de'
        ? `${displayNameForTitle}: keine Stellen ${cantonPlacePhrase(cantonDisplay, 'de')}`
        : `${displayNameForTitle} : aucune offre ${cantonPlacePhrase(cantonDisplay, 'fr')}`;
  const emptyDescription = locale === 'it'
    ? `Al momento non abbiamo annunci di ${entry.displayName} ${cantonPlacePhrase(cantonDisplay, 'it')}. Quando ne arriva uno, lo trovi su questa pagina.`
    : locale === 'en'
      ? `We have no ${entry.displayName} jobs in ${cantonDisplay} right now. When one appears, you will find it on this page.`
      : locale === 'de'
        ? `Zurzeit haben wir keine Stellen von ${entry.displayName} ${cantonPlacePhrase(cantonDisplay, 'de')}. Sobald eine erscheint, finden Sie sie auf dieser Seite.`
        : `Nous n'avons pas d'offre d'emploi chez ${entry.displayName} ${cantonPlacePhrase(cantonDisplay, 'fr')} pour le moment. Dès qu'il y en a une, elle figure sur cette page.`;
  const emptyH1 = locale === 'it'
    ? `Nessun annuncio di ${entry.displayName} ${cantonPlacePhrase(cantonDisplay, 'it')}`
    : locale === 'en'
      ? `No ${entry.displayName} jobs in ${cantonDisplay}`
      : locale === 'de'
        ? `Keine Stellen von ${entry.displayName} ${cantonPlacePhrase(cantonDisplay, 'de')}`
        : `Aucune offre de ${entry.displayName} ${cantonPlacePhrase(cantonDisplay, 'fr')}`;
  const proseOpts = {
    locale: locale as CantonSeoLocale,
    cantonDisplay,
    slot: 'company-landing' as const,
    entityName: entry.displayName,
    countHint: null,
    ctaHref: sectionPath,
    ctaLabel: copy.browseAllLabel,
  };
  // An employer with a curated card keeps it when its last Ticino ad expires:
  // the card says where the shops are, what the contract pays and where to
  // apply. The cards are written about Ticino, so other cantons do not use them.
  const brand = currentCanton === 'TI' ? getEmployerBrandBySlug(entry.companySlug) : null;
  const browseAllHtml = `<p class="s-elb1Sb"><a class="s-nF5mos" href="${esc(sectionPath)}">${esc(copy.browseAllLabel)} →</a></p>`;
  const bodyHtml = `<main class="cluster-seo-prose s-zry6VY">
    ${brand
      ? renderEmployerBrandWithoutAds(brand, locale, otherCantonBannerHtml + browseAllHtml)
      : `<header class="s-v0ohjg"><h1 class="s-hiC5FI">${esc(emptyH1)}</h1></header>
    <p class="s-cbFAda">${esc(emptyDescription)}</p>
    ${otherCantonBannerHtml}
    ${browseAllHtml}
    ${renderCantonSeoProse(proseOpts)}`}
  </main>`;
  const breadcrumbLd = buildBridgeBreadcrumbLd({
    locale,
    baseUrl: BASE_URL,
    sectionLabel: JOBS_SECTION_LABEL[locale],
    sectionPath: sectionPathFromEntry(entry),
    pageLabel: entry.displayName,
    canonicalUrl,
  });
  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: locale,
    mainEntity: brand
      ? brand.copy[locale].faqs.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } }))
      : buildCantonSeoProseFaqItems(proseOpts),
  });
  return buildSeoPageHtml({
    locale,
    title: brand ? buildTitleWithBrand(brand.copy[locale].metaTitle.replace(/\s*\|\s*Frontaliere Ticino\s*$/, '')) : emptyTitle,
    description: brand ? brand.copy[locale].metaDescription : emptyDescription,
    canonicalUrl, robots: 'index,follow', ogType: 'website', ogLocale: OG_LOCALE[locale],
    hreflangHtml: '', jsonLdScripts: [breadcrumbLd, faqLd], bodyHtml, distDir, seoMainClass: 'cluster-seo-prose',
  });
}

// autoDiscoverCompanyHubs() seeds candidates straight from the crawler
// universe (data/jobs/by-crawler/*.json), independent of BRAND_CANONICAL_MAP,
// so a declared alias slug (e.g. `migros-ticino`) can be discovered here too.
// jobsSeoPagesPlugin owns the correct noindex→primary bridge for that alias,
// but its emission is data-dependent (BRAND_UMBRELLAS aggregation must find
// a qualifying entry); when it doesn't fire for a given build, this plugin's
// `fs.existsSync` skip-guard sees no file and falls through to the same
// explicit brand-alias bridge. Keeping that fallback here — via the same
// `buildCanonicalBridgePage` helper jobsSeoPagesPlugin uses — makes the two
// emitters agree regardless of write order, closing the race structurally.
function renderBrandAliasBridge(entry: HubEntry, canonicalSlug: string): string {
  const primaryHubPath = buildHubPath(entry.locale, canonicalSlug);
  const companyName = entry.displayName;
  return buildCanonicalBridgePage({
    canonicalUrl: `${BASE_URL}${primaryHubPath}`,
    pathLabel: primaryHubPath,
    title: buildTitleWithBrand(esc(companyName)),
    description: `Pagina alternativa per ${companyName}. Apri la pagina principale per gli annunci aggiornati.`,
    body: `Questo non è l'indirizzo principale dell'azienda. Apri la pagina principale per gli annunci aggiornati.`,
    ctaLabel: String(companyName || 'Apri azienda'),
    lang: entry.locale,
    noindex: true,
  });
}

export function companyHubBridgePlugin(rootDir: string): Plugin {
  return {
    name: 'company-hub-bridge',
    apply: 'build',
    enforce: 'post',
    // Issue #4263 item 4 (sibling of the eventsSeoPagesPlugin/legacyRedirectsPlugin/
    // cfHot404BridgePlugin race): this plugin's own docblock states "the bridge's
    // existing fs.existsSync guard skips any auto-discovered slug whose canonical
    // HTML was already written [by jobsSeoPagesPlugin]" — that guard only holds if
    // jobsSeoPagesPlugin has actually finished writing by the time this runs, which
    // registration order alone does not guarantee under Rollup's default
    // async-parallel closeBundle. `order:'post'` + `sequential:true` makes Rollup
    // await every earlier-queued closeBundle promise first. Verified against the
    // installed rollup package; mirrors hreflangPostprocessPlugin.ts.
    closeBundle: {
      order: 'post',
      sequential: true,
      handler: async () => {
      const distDir = path.join(rootDir, 'dist');
      if (!fs.existsSync(distDir)) return;

      // Curated cohort 4 hubs (15 manually-classified URLs). May be absent
      // on greenfield checkouts — auto-discovery still runs.
      const curatedPath = path.join(rootDir, 'data', 'gsc-company-hubs.json');
      const curatedHubs: HubEntry[] = (() => {
        if (!fs.existsSync(curatedPath)) return [];
        try {
          const parsed = JSON.parse(fs.readFileSync(curatedPath, 'utf-8')) as HubsFile;
          return Array.isArray(parsed?.hubs) ? parsed.hubs : [];
        } catch (err) {
          console.warn('\x1b[33m[company-hub-bridge]\x1b[0m parse of gsc-company-hubs.json failed:', err);
          return [];
        }
      })();

      // Auto-discovered hubs from GSC URLs, orphan-pages-audit, and the
      // crawler universe. Curated entries always win on conflict so
      // hand-classified matched/unmatched data stays authoritative.
      const discovered = autoDiscoverCompanyHubs(rootDir);
      const companyCantonAvailability = loadCompanyCantonAvailability(rootDir);
      const curatedKeys = new Set(curatedHubs.map((h) => `${h.locale}::${h.companySlug}`));
      const merged: HubEntry[] = [
        ...curatedHubs,
        ...discovered.filter((h) => !curatedKeys.has(`${h.locale}::${h.companySlug}`)),
      ];
      if (merged.length === 0) return;

      let emitted = 0;
      let skipped = 0;
      let skippedFilesystemLimitPaths = 0;
      let skippedUnsafeDistPaths = 0;
      const start = Date.now();

      for (const entry of merged) {
        const hubPath = buildEntryHubPath(entry);
        if (isDistPathOverFilesystemLimits(hubPath)) {
          skippedFilesystemLimitPaths++;
          continue;
        }
        if (!isSafeDistPath(hubPath)) {
          skippedUnsafeDistPaths++;
          continue;
        }
        const safeTargets = getSafeDistPageTargets(distDir, hubPath);
        if (!safeTargets) {
          skippedFilesystemLimitPaths++;
          continue;
        }
        const { indexPath: indexTarget, flatPath: flatTarget } = safeTargets;
        if (hasClaimedOrReservedPath(indexTarget)
          || Boolean(flatTarget && hasClaimedOrReservedPath(flatTarget))
          || fs.existsSync(indexTarget)) { skipped++; continue; }

        const brandCanonicalSlug = resolveBrandCanonical(entry.companySlug);
        const html = (brandCanonicalSlug && isBrandAlias(entry.companySlug))
          ? renderBrandAliasBridge(entry, brandCanonicalSlug)
          : entry.kind === 'matched'
            ? renderMatchedPage(entry, distDir)
            : renderUnmatchedPage(entry, distDir, companyCantonAvailability);

        try {
          fs.mkdirSync(path.dirname(indexTarget), { recursive: true });
          fs.writeFileSync(indexTarget, html, 'utf-8');
          fs.writeFileSync(flatTarget!, html, 'utf-8');
          emitted += 2;
        } catch (err) {
          console.warn(`\x1b[33m[company-hub-bridge]\x1b[0m failed to write ${indexTarget}:`, err);
        }
      }

      const dur = ((Date.now() - start) / 1000).toFixed(1);
      console.log(
        `\x1b[36m[company-hub-bridge]\x1b[0m emitted ${emitted} bridge files (${merged.length - skipped - skippedFilesystemLimitPaths - skippedUnsafeDistPaths} pages from ${curatedHubs.length} curated + ${discovered.length} auto-discovered, ${skipped} skipped) in ${dur}s`,
      );
      if (skippedFilesystemLimitPaths > 0) {
        console.warn(`[company-hub-bridge] skipped ${skippedFilesystemLimitPaths} paths over filesystem limits`);
      }
      if (skippedUnsafeDistPaths > 0) {
        console.warn(`[company-hub-bridge] skipped ${skippedUnsafeDistPaths} paths with unsafe dist path segments`);
      }
      },
    },
  };
}
