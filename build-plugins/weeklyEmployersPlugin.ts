import { resolveReportedPostingDate } from '../scripts/lib/job-posting-date.mjs';
import {
  companyLogoKeyForJob,
  EMPLOYER_SCOPED_LOGO_SOURCE_KEYS,
} from '../scripts/lib/company-logo-key.mjs';
/**
 * Weekly "Aziende che assumono" per-city Hub — Vite build plugin (F5).
 *
 * Emits a static HTML page per (locale × city × "current-week") plus
 * archive pages for each ISO week present in
 * `data/jobs-snapshots-history/*.json`. Pages list the top employers
 * hiring in the target city this week ranked by weekly delta
 * (new openings minus previous snapshot).
 *
 * Degradation when no snapshot history exists:
 *   - If `data/jobs-snapshots-history/` is empty or has <2 files, we still
 *     generate "current-week" pages with current jobs.json data only
 *     (no delta, "baseline data" label). Build does NOT fail.
 *   - Archive pages are only generated once ≥2 historical snapshots exist.
 *
 * Quality gates:
 *   - ≥50 words hard gate (target ≥300)
 *   - All 4 locales × 7 cities (6 cities + regional Ticino hub)
 *   - NO `dark:` color prefixes — semantic tokens via CSS vars
 *   - WriteCollector.skipExisting via content-hash manifest
 *   - Env gate: SKIP_WEEKLY_EMPLOYERS=1 short-circuits the plugin
 *
 * Indexing policy:
 *   - Current week + last 12 weekly archives: `index,follow`
 *   - Older archives: `noindex,follow` (kept reachable for continuity)
 *
 * Auto-stub employer sub-feature (DEFAULT OFF):
 *   - Env `ENABLE_AUTO_EMPLOYER_STUBS=1` — enables a `data-needs-editorial-
 *     review="true"` attribute on top-3 emerging companies lacking a
 *     curated employer brand hub. Ship disabled per plan.
 */

import type { Plugin } from 'vite';
import fs from 'node:fs';
import np from 'node:path';
import {
  BASE_URL,
  BUILD_DATE_STAMP,
  MIN_INDEXABLE_WORDS,
  countHtmlBodyWords,
  DRIVEBY_AD_SNIPPET,
} from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { renderGuideHubBridge } from './shared/guideHubBridge';
import { firstParsableMs } from './shared/firstParsableDate';
import { renderHreflangTags, type HreflangPaths } from './shared/hreflang';
import { renderPeerComparison, type PeerRow } from './shared/peerCohortComparison';
import { WEEKLY_EMPLOYERS_ARCHIVE_NOINDEX_MARKER } from './shared/weeklyEmployersArchiveMarker.mjs';
import { WriteCollector } from './batchWrite';
import {
  MAX_COMPANY_CITY_PAGES_PER_BUILD,
  MIN_JOBS_PER_COMPANY_IN_CITY,
  SWISS_CANTON_CODES,
  WEEKLY_EMPLOYERS_ARCHIVE_PREFIX,
  WEEKLY_EMPLOYERS_CITIES,
  WEEKLY_EMPLOYERS_CITY_DISPLAY,
  WEEKLY_EMPLOYERS_COMPANY_CITY_LIST,
  WEEKLY_EMPLOYERS_CURRENT_SLUG,
  WEEKLY_EMPLOYERS_INDEXABLE_WEEKS,
  WEEKLY_EMPLOYERS_LOCALE_PREFIX,
  WEEKLY_EMPLOYERS_LOCALES,
  WEEKLY_EMPLOYERS_OG_LOCALE,
  WEEKLY_EMPLOYERS_SECTION,
  buildArchiveWeekPath,
  buildWeeklyEmployersDate,
  buildCompanyCityArchivePath,
  buildCompanyCityCurrentPath,
  buildCurrentWeekPath,
  canonicalCompanySlug,
  cantonMeetsThreshold,
  companyCityMeetsThreshold,
  getIsoWeekAndYear,
  isoWeekKey,
  parseCompanyCityPath,
  slugifyMunicipality,
  type CantonMunicipalitiesFile,
  type CompanyCityPair,
  type SwissCantonCode,
  type WeeklyEmployersCity,
  type WeeklyEmployersCompanyCity,
  type WeeklyEmployersLocale,
} from './weeklyEmployersData';
import { generateRelatedLinksBlock } from './shared/relatedLinks';
// «Segui questa azienda» island (#5012). These per-employer hubs are the last
// SSG surface that names ONE employer and had no follow CTA — and they are
// reached by visitors browsing employers, not one ad, which is exactly when
// following is the natural action.
import { companyFollowMountPlaceholder } from './shared/companyFollowMountPlaceholder';
import { employersBySector, renderEmployersBySector } from './shared/weeklyEmployersBySector';
import { adSlotHtml, infeedAdListItemHtml } from './lib/adSlotHtml';
import { shouldPlaceInfeedAd } from '../services/adsenseSlots';
import {
  activeJobLivenessExclusionReason,
  selectLiveListingInventory,
} from '../scripts/lib/active-job-liveness.mjs';
import { activeJobPersistedSlugForLocale } from '../scripts/lib/active-job-route-slug.mjs';
import {
  activeJobDetailInventoryExclusionReason,
  isActiveJobDetailLocaleRouteOwner,
  selectActiveJobDetailInventoryWithRouteOwners,
} from './shared/activeJobDetailInventory.mjs';
import { compareActiveJobsByStableOrder } from './shared/activeJobOrder.mjs';
import {
  hasReliableListingIdentity,
  listingInventoryId,
} from '../scripts/lib/listing-inventory-identity.mjs';
import {
  H1_STYLE,
  H2_STYLE,
  HERO_EYEBROW_STYLE,
  ICON_BUILDING_SVG,
  LEDE_STYLE,
  LINK_ACCENT_STYLE,
  SMALL_HEADING_STYLE,
  STAT_TILE_ACCENT,
  STAT_TILE_BASE,
  STAT_TILE_SUCCESS,
  clampSiteSuffix,
  renderDiscoverMore,
  resolveBrandLogoUrl,
} from './shared/seoContentTokens';
import { renderEmployerCtaBlock } from './shared/employerCtaBlock';
import { buildTitleWithBrand } from './shared/titleSuffix';
import { capSearchStatsLandingTitle } from './jobsSeoPagesPlugin';
import { renderJobBoardCommuterContext } from './shared/jobBoardCommuterContext';
import {
  resolveCantonGroup as sharedResolveCantonGroup,
  resolveCantonSection as sharedResolveCantonSection,
  resolveJobCanton as sharedResolveJobCanton,
} from './shared/cantonSection';
import { getCityCanton } from './shared/cantonCities';
import { EMPLOYER_BRANDS } from '../services/employerBrands';
import { CRAWLED_COMPANY_LOGOS, logoUrlForRenderedOutput, resolveCompanyLogoUrl } from '../services/jobDataNormalization';
import { renderJobCardHtml, JOB_CARD_ICON_SYMBOLS, type JobCardJob } from './shared/jobCardHtml';
import { LOGO_IMG_ONERROR } from './shared/companyLogoResolver';
// Note: resolveFallbackAddress / deriveCantonFromCity are now used indirectly
// via canonical detail links; JobPosting belongs only on those details.
import { buildCompanyOrganization, type JobInput } from './shared/jobPostingSchema';
import { buildJobListEntry } from './shared/jobListEntry';
import { cleanNamespaces, cleanSitemapFiles } from './shared/distNamespaceCleanup';
import { NOINDEX_BRIDGE } from './flatHtmlRedirectPlugin';
import {
  employerCanonicalHref,
  loadKnownCompanySlugs,
  loadKnownEmployerProfileSlugs,
  slugifyEmployer,
} from './shared/employerLinks';
import { listSliceFileNames } from '../scripts/lib/crawler-slice-files.mjs';
import { iterateJsonArrayFile } from '../scripts/lib/read-large-json.mjs';
import { withoutTrainingRoles } from '../scripts/lib/training-role.mjs';
import { DatasetReadError } from './shared/readJobsDatasetStrict';
import { isHeldFromPublication } from '../scripts/lib/translation-publication-hold.mjs';
import {
  renderEmployerCardListHtml,
  type EmployerCardEmployer,
} from './shared/employerCardHtml';
import { SECTOR_HUB_KEYS, buildSectorHubPath, type SectorHubKey } from './jobSectorLanding';
import { inlineScriptJson } from './shared/inlineJsonScript';
import {
  startTimer as __weProfStart,
  recordEmit as __weProfRecord,
  printSummary as __weProfPrint,
} from './shared/weeklyEmployersProfiler';

const WEEKLY_EMPLOYER_ORGANIZATION_SERIALIZER_OPTIONS = {
  // An employer without an exact registry identity stays anonymous. A
  // normalized name is not enough to anchor it to an Organization.
  allowNameOnlyOrganizationIds: false,
} as const;

// ── Canton-aware section helpers (P2.S1) ────────────────────────
//
// Phase 6 (Cathedral): replace TI-literal section slugs with canton-aware
// `resolveCantonSection(locale, canton)`. For TI cities the helper returns
// the legacy `cerca-lavoro-ticino` slug (early-return) so TI URLs stay
// byte-identical. Out-of-TI cities (none today — WEEKLY_EMPLOYERS_CITIES
// is TI-only) and the per-job detail link (which depends on `job.location`)
// route via `getCityCanton(cityDisplay)` → fallback to 'TI'.
function cityWeeklyEmployerCanton(city: WeeklyEmployersCity): string {
  if (city === 'ticino') return 'TI';
  const display = WEEKLY_EMPLOYERS_CITY_DISPLAY[city];
  return getCityCanton(display) ?? 'TI';
}

function jobDetailSection(locale: WeeklyEmployersLocale, jobLocation: string | undefined): string {
  const city = String(jobLocation || '').split(/[,(]/)[0].trim();
  const canton = (city && getCityCanton(city)) || 'TI';
  return sharedResolveCantonSection(locale, canton);
}

function weeklyJobBoardSection(locale: WeeklyEmployersLocale, canton: string): string {
  return sharedResolveCantonSection(locale, canton);
}

// ── Feature-specific "Scopri di più" CTAs ─────────────────────
// Three contextually relevant links per locale for the F5 weekly-employers feature.
//
// Phase 6 (Cathedral) follow-up: aggregator recency landings
// (`/cerca-lavoro-svizzera/ultimi-3-giorni/` etc.) don't exist yet —
// jobRecencyPagesPlugin only emits under the TI section. Revert these
// CTAs to the TI section to avoid 404s. Once aggregator/per-canton
// recency landings ship, change `'TI'` to `'_AGGREGATE_'` to broaden.

const WEEKLY_EMPLOYERS_DISCOVER_MORE_CTAS: Record<WeeklyEmployersLocale, ReadonlyArray<{ title: string; href: string }>> = {
  it: [
    { title: 'Offerte lavoro ultimi 3 giorni',        href: `/${sharedResolveCantonSection('it', 'TI')}/ultimi-3-giorni/` },
    { title: 'Costo della vita in Ticino',            href: '/costo-vita-ticino/' },
    { title: 'Calcolatore stipendio frontaliere',     href: '/' },
  ],
  en: [
    { title: 'Jobs posted in the last 3 days',        href: `/en/${sharedResolveCantonSection('en', 'TI')}/last-3-days/` },
    { title: 'Cost of living in Ticino',              href: '/en/cost-of-living-ticino/' },
    { title: 'Cross-border salary calculator',        href: '/en/' },
  ],
  de: [
    { title: 'Stellen der letzten 3 Tage',            href: `/de/${sharedResolveCantonSection('de', 'TI')}/letzte-3-tage/` },
    { title: 'Lebenshaltungskosten Tessin',           href: '/de/lebenshaltungskosten-tessin/' },
    { title: 'Gehaltsrechner Grenzgänger',            href: '/de/' },
  ],
  fr: [
    { title: 'Offres des 3 derniers jours',           href: `/fr/${sharedResolveCantonSection('fr', 'TI')}/derniers-3-jours/` },
    { title: 'Coût de la vie au Tessin',              href: '/fr/cout-vie-tessin/' },
    { title: 'Calculateur salaire frontalier',        href: '/fr/' },
  ],
};

// ── Types ───────────────────────────────────────────────────────

export interface WeeklyCountableJob {
  id?: string;
  slug?: string;
  listingIdentityReliable?: boolean;
  canton?: string;
  slugByLocale?: Partial<Record<WeeklyEmployersLocale, string>>;
  title?: string;
  titleByLocale?: Partial<Record<WeeklyEmployersLocale, string>>;
  company?: string;
  companyKey?: string;
  municipalityKey?: string;
  companyLogoKey?: string | null;
  location?: string;
  addressLocality?: string;
  addressRegion?: string;
  postingDateSource?: string;
  datePosted?: string;
  postedDate?: string;
  firstSeenAt?: string;
  expired?: boolean;
  expiredAt?: string;
  sourceUrl?: string;
  sourceIdentity?: string;
  needsRetranslation?: boolean | Partial<Record<WeeklyEmployersLocale, boolean>>;
  sourceLang?: WeeklyEmployersLocale;
  description?: string;
  descriptionByLocale?: Partial<Record<WeeklyEmployersLocale, string>>;
  category?: string;
  sector?: string;
  // ── JobPosting-structured-data inputs (optional; fallbacks apply) ──
  /** Contract label from crawlers: full-time | part-time | contract | … */
  contract?: string;
  /** Schema.org JobPosting employmentType token if pre-mapped. */
  employmentType?: string;
  /** Advertised yearly salary range, ISO 4217 currency. */
  salaryMin?: number;
  salaryMax?: number;
  salaryCurrency?: string;
  /** Rich baseSalary object if the crawler already produced one. */
  baseSalary?: {
    currency?: string;
    value?: {
      minValue?: number;
      maxValue?: number;
      value?: number;
      unitText?: string;
    };
  } | null;
  streetAddress?: string;
  postalCode?: string;
  companyDomain?: string;
  url?: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalStringField(record: Record<string, unknown>, key: string): boolean {
  const value = record[key];
  return value === undefined || typeof value === 'string';
}

function optionalNumberField(record: Record<string, unknown>, key: string): boolean {
  const value = record[key];
  return value === undefined || typeof value === 'number';
}

function isLocaleRecord(value: unknown, validValue: (entry: unknown) => boolean): boolean {
  if (value === undefined) return true;
  if (!isPlainRecord(value)) return false;
  return Object.entries(value).every(([key, entry]) => (
    WEEKLY_EMPLOYERS_LOCALES.some((locale) => locale === key) && validValue(entry)
  ));
}

function isWeeklyCountableJob(value: unknown): value is WeeklyCountableJob {
  if (!isPlainRecord(value)) return false;
  const stringFields = [
    'id', 'slug', 'canton', 'title', 'company', 'companyKey', 'municipalityKey',
    'location', 'addressLocality', 'addressRegion', 'postingDateSource', 'datePosted',
    'postedDate', 'firstSeenAt', 'expiredAt', 'sourceUrl', 'sourceIdentity', 'description',
    'category', 'sector', 'contract', 'employmentType', 'salaryCurrency', 'streetAddress',
    'postalCode', 'companyDomain', 'url',
  ];
  if (!stringFields.every((key) => optionalStringField(value, key))) return false;
  if (value.listingIdentityReliable !== undefined && typeof value.listingIdentityReliable !== 'boolean') return false;
  if (value.expired !== undefined && typeof value.expired !== 'boolean') return false;
  if (!['salaryMin', 'salaryMax'].every((key) => optionalNumberField(value, key))) return false;
  if (value.companyLogoKey !== undefined && value.companyLogoKey !== null && typeof value.companyLogoKey !== 'string') return false;
  if (!isLocaleRecord(value.slugByLocale, (entry) => typeof entry === 'string')) return false;
  if (!isLocaleRecord(value.titleByLocale, (entry) => typeof entry === 'string')) return false;
  if (!isLocaleRecord(value.descriptionByLocale, (entry) => typeof entry === 'string')) return false;
  if (value.sourceLang !== undefined && !WEEKLY_EMPLOYERS_LOCALES.some((locale) => locale === value.sourceLang)) return false;
  if (value.needsRetranslation !== undefined && typeof value.needsRetranslation !== 'boolean'
    && !isLocaleRecord(value.needsRetranslation, (entry) => typeof entry === 'boolean')) return false;
  const baseSalary = value.baseSalary;
  if (baseSalary !== undefined && baseSalary !== null) {
    if (!isPlainRecord(baseSalary) || !optionalStringField(baseSalary, 'currency')) return false;
    const salaryValue = baseSalary.value;
    if (salaryValue !== undefined) {
      if (!isPlainRecord(salaryValue)
        || !['minValue', 'maxValue', 'value'].every((key) => optionalNumberField(salaryValue, key))
        || !optionalStringField(salaryValue, 'unitText')) return false;
    }
  }
  return true;
}

export type ActiveWeeklyCountableJob = WeeklyCountableJob & { id: string; slug: string };

function hasActiveWeeklyIdentity(job: WeeklyCountableJob): job is ActiveWeeklyCountableJob {
  return typeof job.id === 'string' && typeof job.slug === 'string';
}

/** Minimal shape persisted to data/jobs-snapshots-history/{YYYY-WW}.json. */
export interface JobsSnapshot {
  week: string; // "YYYY-WW"
  generatedAt?: string;
  jobs: Array<{
    slug: string;
    employer: string;
    employerKey?: string;
    companyLogoKey?: string;
    city: string;
    role?: string;
    postingDateSource?: string;
    postedAt?: string;
  }>;
}

/** Per-city aggregation produced from current jobs + snapshot pair. */
export interface CityWeeklyStats {
  city: WeeklyEmployersCity;
  activeJobsCount: number;
  /** Every employer with an active vacancy, not only the ranked ones. */
  employersCount: number;
  topCompanies: Array<{
    employer: string;
    employerKey?: string;
    companyLogoKey?: string;
    active: number;
    delta: number; // current active - previous active (0 if no history)
  }>;
  newcomers: Array<{ employer: string; employerKey?: string; companyLogoKey?: string; active: number }>;
  topRoles: Array<{ role: string; count: number }>;
}

// ── Helpers ─────────────────────────────────────────────────────

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The place with its preposition: «a Lugano», but «in Ticino», «im Tessin», «au Tessin». */
export function weeklyPlace(locale: WeeklyEmployersLocale, cityDisplay: string, isRegional: boolean): string {
  if (isRegional) return { it: 'in Ticino', en: 'in Ticino', de: 'im Tessin', fr: 'au Tessin' }[locale];
  return `${{ it: 'a', en: 'in', de: 'in', fr: 'à' }[locale]} ${cityDisplay}`;
}

/** Longer headlines are cut in the results page. */
const WEEKLY_HEADLINE_MAX = 60;

/** The title without the brand: who hires, where, and how many employers this week. */
export function weeklyEmployersHeadline(
  locale: WeeklyEmployersLocale,
  place: string,
  employersCount: number,
  archiveWeek?: string,
): string {
  const who = {
    it: `Aziende che assumono ${place}`,
    en: `Companies hiring ${place}`,
    de: `Firmen, die ${place} einstellen`,
    fr: `Entreprises qui recrutent ${place}`,
  }[locale];
  if (archiveWeek) return `${who} — ${archiveWeek}`;
  if (employersCount === 0) return who;
  const count = formatLocalisedInteger(employersCount, locale);
  const [counted, week] = {
    it: [`${who}: ${count} datori`, 'questa settimana'],
    en: [`${who}: ${count} employers`, 'this week'],
    de: [`${who}: ${count}`, 'diese Woche'],
    fr: [`${who} : ${count}`, 'cette semaine'],
  }[locale];
  const full = `${counted} ${week}`;
  return full.length <= WEEKLY_HEADLINE_MAX ? full : counted;
}

function wordCount(s: string | undefined | null): number {
  if (!s) return 0;
  return String(s).trim().split(/\s+/).filter(Boolean).length;
}

function jobIsActive(
  job: WeeklyCountableJob,
  locale: WeeklyEmployersLocale,
): boolean {
  if (!job || typeof job !== 'object') return false;
  if (job.expired) return false;
  if (activeJobLivenessExclusionReason(job) !== null) return false;
  const nr = job.needsRetranslation;
  // needsRetranslation=true only means translations FROM the source locale
  // are stale — never that the source locale's own content is bad (#4715).
  if (nr === true && locale !== (job.sourceLang || 'it')) return false;
  if (nr && typeof nr === 'object' && (nr as Record<string, boolean>)[locale]) {
    return false;
  }
  const localeDesc = job.descriptionByLocale?.[locale];
  const fallback = locale === 'it' ? job.description : undefined;
  const desc = localeDesc && localeDesc.trim().length > 0 ? localeDesc : fallback;
  return wordCount(desc) >= 50;
}

export function resolveWeeklyJobCanton(job: WeeklyCountableJob): string {
  return sharedResolveJobCanton({
    canton: typeof job.canton === 'string' ? job.canton : undefined,
    location: job.location,
  });
}

/** Select one active source row per stable listing ID for any count/group. */
function uniqueActiveJobsForLocale(
  jobs: readonly WeeklyCountableJob[],
  locale: WeeklyEmployersLocale,
  routeOwners?: ReadonlyMap<string, ActiveWeeklyCountableJob | null>,
): WeeklyCountableJob[] {
  const liveWinners = selectLiveListingInventory(jobs.filter((job) => !job.expired));
  return liveWinners.filter((job) => {
    if (routeOwners) {
      if (!hasActiveWeeklyIdentity(job)) return false;
      if (!isActiveJobDetailLocaleRouteOwner(
        job,
        locale,
        resolveWeeklyJobCanton,
        routeOwners,
      )) return false;
    }
    return jobIsActive(job, locale);
  });
}

/** Case-insensitive city match against location / addressLocality. */
export function jobMatchesCity(
  job: WeeklyCountableJob,
  city: WeeklyEmployersCity,
): boolean {
  // "ticino" regional hub matches every Swiss job we have (site is Ticino-only)
  if (city === 'ticino') return true;
  const needle = WEEKLY_EMPLOYERS_CITY_DISPLAY[city].toLowerCase();
  const candidates = [job.addressLocality, job.location]
    .map((v) => (typeof v === 'string' ? v.toLowerCase() : ''))
    .filter(Boolean);
  return candidates.some((c) => c.includes(needle));
}

function normEmployerKey(company: string, companyKey?: string, companyLogoKey?: string | null): string {
  const normalizedCompanyKey = String(companyKey || '').trim();
  // Only sources that share one crawler key across employers need a derived
  // grouping key. Other families, including Ticino municipalities, keep their
  // existing company identity; their logo key may be narrower than the group.
  const scopedKey = EMPLOYER_SCOPED_LOGO_SOURCE_KEYS.includes(normalizedCompanyKey.toLowerCase())
    ? companyLogoKeyForJob({ company, companyKey: normalizedCompanyKey.toLowerCase(), companyLogoKey })
    : normalizedCompanyKey;
  const raw = (scopedKey || company || '').trim().toLowerCase();
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function uniformMunicipalityKey(jobs: readonly WeeklyCountableJob[]): string | undefined {
  const keys = jobs.map((job) => String(job.municipalityKey || '').trim());
  if (keys.length === 0 || keys.some((key) => !key)) return undefined;
  const [first] = keys;
  return keys.every((key) => key === first) ? first : undefined;
}

/**
 * Pre-computed job partitions shared across `buildCityWeeklyStats`,
 * `buildCompanyCityStats`, and `enumerateCompanyCityPairs`, so the per
 * (locale × city) and per (city × employerKey) lookups don't have to
 * re-scan the full `jobs` array on every call.
 *
 * Hot loops (per build, ~2487 jobs):
 *   - `buildCityWeeklyStats` runs 4 locales × 7 cities (28 invocations) and
 *     each invocation does `jobs.filter(jobIsActive(locale) && jobMatchesCity)`.
 *   - `enumerateCompanyCityPairs` runs an inner loop of 6 cities × all jobs
 *     with `jobIsActive('it') && jobMatchesCity`.
 *   - `buildCompanyCityStats` runs 4 locales × ~40 pairs = 160 invocations,
 *     each doing `jobs.filter(jobIsActive('it') && jobMatchesCity && key===)`.
 *
 * The partition pre-computes both groupings ONCE so each per-iteration body
 * becomes a Map lookup. It applies the same locale eligibility and city
 * predicates, then counts each stable listing identity once per locale.
 */
export interface WeeklyEmployersJobPartition {
  /**
   * `locale → city → jobs[]` where each entry already passed
   * `jobIsActive(job, locale) && jobMatchesCity(job, city)`. Mirrors the
   * filter inside `buildCityWeeklyStats`.
   */
  readonly byLocaleCity: ReadonlyMap<
    WeeklyEmployersLocale,
    ReadonlyMap<WeeklyEmployersCity, readonly WeeklyCountableJob[]>
  >;
  /**
   * `city → employerKey → jobs[]` for IT-active jobs (the "oracle" locale
   * used by `enumerateCompanyCityPairs` and `buildCompanyCityStats`). Only
   * non-empty companies are keyed. The "ticino" regional city is not
   * included because per-company × per-city pages skip it.
   */
  readonly byCityEmployerIt: ReadonlyMap<
    WeeklyEmployersCompanyCity,
    ReadonlyMap<string, readonly WeeklyCountableJob[]>
  >;
  /** Exact active-detail route owners used for locale-specific company cards. */
  readonly routeOwners?: ReadonlyMap<string, ActiveWeeklyCountableJob | null>;
}

/**
 * Build the partition from live rows, deduplicated by stable listing ID.
 * The input order is preserved so the first source record remains the
 * deterministic representative when a posting appears more than once.
 */
export function partitionWeeklyEmployerJobs(
  jobs: readonly WeeklyCountableJob[],
  routeOwners?: ReadonlyMap<string, ActiveWeeklyCountableJob | null>,
): WeeklyEmployersJobPartition {
  const byLocaleCity = new Map<
    WeeklyEmployersLocale,
    Map<WeeklyEmployersCity, WeeklyCountableJob[]>
  >();
  for (const locale of WEEKLY_EMPLOYERS_LOCALES) {
    const cityMap = new Map<WeeklyEmployersCity, WeeklyCountableJob[]>();
    for (const city of WEEKLY_EMPLOYERS_CITIES) {
      cityMap.set(city, []);
    }
    byLocaleCity.set(locale, cityMap);
  }

  const byCityEmployerIt = new Map<
    WeeklyEmployersCompanyCity,
    Map<string, WeeklyCountableJob[]>
  >();
  for (const city of WEEKLY_EMPLOYERS_COMPANY_CITY_LIST) {
    byCityEmployerIt.set(city, new Map());
  }

  const activeByLocale = new Map<WeeklyEmployersLocale, WeeklyCountableJob[]>();
  for (const locale of WEEKLY_EMPLOYERS_LOCALES) {
    const activeJobs = uniqueActiveJobsForLocale(jobs, locale, routeOwners);
    activeByLocale.set(locale, activeJobs);
    // Per-locale × per-city active-job buckets.
    for (const job of activeJobs) {
      const cityMap = byLocaleCity.get(locale)!;
      for (const city of WEEKLY_EMPLOYERS_CITIES) {
        if (!jobMatchesCity(job, city)) continue;
        cityMap.get(city)!.push(job);
      }
    }
  }

  // Per-city × per-employerKey IT-active buckets (skip "ticino" — the
  // company-city pages are excluded for the regional hub).
  for (const job of activeByLocale.get('it') || []) {
    const company = String(job.company || '').trim();
    if (company) {
      const key = normEmployerKey(company, job.companyKey, job.companyLogoKey);
      if (key) {
        for (const city of WEEKLY_EMPLOYERS_COMPANY_CITY_LIST) {
          if (!jobMatchesCity(job, city)) continue;
          const employerMap = byCityEmployerIt.get(city)!;
          const list = employerMap.get(key);
          if (list) list.push(job);
          else employerMap.set(key, [job]);
        }
      }
    }
  }

  return {
    byLocaleCity,
    byCityEmployerIt,
    ...(routeOwners ? { routeOwners } : {}),
  };
}

// ─────────────────────────────────────────────────────────────────────
// Cathedral expansion (P1.13) — CH-wide canton aggregation pipeline.
//
// The legacy TI hubs flow through `partitionWeeklyEmployerJobs` above.
// For the 25 non-TI cantons we layer a parallel canton-keyed index on
// the side, so the renderer/copy layer (which is pinned to the TI
// `WeeklyEmployersCity` literal type) does NOT have to be rewritten in
// this PR. Per-canton page emission is deferred to a follow-up — this
// scaffolding lands the data model + N+1 fixes only.
//
//     ┌───────────────────────────────┐
//     │ data/canton-municipalities    │  (BFS AGV, 2110 cities × 26 cantons)
//     │ .json                         │
//     └──────────────┬────────────────┘
//                    │ loadChCantonMunicipalities() (lazy, cached)
//                    ▼
//     ┌───────────────────────────────┐    ┌────────────────────────┐
//     │ cantonMunicipalitySlugSet     │◀───│ slugifyMunicipality()  │
//     │ Map<SwissCantonCode, Set<…>>  │    │ (shared with P1.12)    │
//     └──────────────┬────────────────┘    └────────────────────────┘
//                    │ buildCantonJobsIndex(jobs, sets)
//                    ▼
//     ┌────────────────────────────────────────────────────────────────┐
//     │ ChCantonJobsIndex                                              │
//     │   byLocale: Map<locale, Map<canton, JobRecord[]>>                 │
//     │   per-locale employer maps follow route ownership    │
//     │                                                                │
//     │ Built in O(M·log K) (M = active jobs, K = avg cities/canton)   │
//     │ Replaces would-have-been O(M·N) per-canton .filter() scans.    │
//     │                                                                │
//     │ Gate: cantonMeetsThreshold(bucket) — drop cantons with <5 jobs │
//     │       (CLAUDE.md non-negotiable #4).                           │
//     └────────────────────────────────────────────────────────────────┘
//
// Backward compat: the legacy TI partition path is untouched; the new
// helpers below are read-only utilities consumed by future canton page
// emitters and by sibling plugins that need a stable canton lookup.
// ─────────────────────────────────────────────────────────────────────

/**
 * Lazily-resolved CH-wide canton → municipality-slug-set map. The file is
 * read once per plugin invocation; subsequent calls reuse the cached
 * result so callers can pass the rootDir freely.
 *
 * Falls back to a TI-only map (empty for the other 25 cantons) if the
 * BFS data file is missing or malformed — the build never fails, it
 * simply emits no CH-wide canton pages until the data lands.
 *
 * @param rootDir Project root containing `data/canton-municipalities.json`.
 * @returns Immutable `Map<SwissCantonCode, ReadonlySet<municipalitySlug>>`.
 */
export function loadChCantonMunicipalities(
  rootDir: string,
): ReadonlyMap<SwissCantonCode, ReadonlySet<string>> {
  const path = np.resolve(rootDir, 'data', 'canton-municipalities.json');
  let raw: string;
  try {
    raw = fs.readFileSync(path, 'utf-8');
  } catch (err) {
    console.warn(
      '[weekly-employers] canton-municipalities.json missing — CH-wide canton pages disabled',
      err,
    );
    return EMPTY_CANTON_MAP;
  }
  let parsed: CantonMunicipalitiesFile;
  try {
    parsed = JSON.parse(raw) as CantonMunicipalitiesFile;
  } catch (err) {
    console.warn('[weekly-employers] canton-municipalities.json invalid JSON', err);
    return EMPTY_CANTON_MAP;
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.cantons) {
    return EMPTY_CANTON_MAP;
  }
  const out = new Map<SwissCantonCode, Set<string>>();
  for (const code of SWISS_CANTON_CODES) {
    const payload = parsed.cantons[code];
    if (!payload || !Array.isArray(payload.municipalities)) {
      out.set(code, new Set());
      continue;
    }
    const slugs = new Set<string>();
    for (const name of payload.municipalities) {
      if (typeof name !== 'string' || name.length === 0) continue;
      const slug = slugifyMunicipality(name);
      if (slug) slugs.add(slug);
    }
    out.set(code, slugs);
  }
  return out;
}

/** Canonical groups owned by the detail route resolver, including half-cantons. */
const CH_CANTON_ROUTE_KEYS: readonly string[] = Object.freeze(
  [...new Set(SWISS_CANTON_CODES.map(sharedResolveCantonGroup))],
);

/** Empty fallback map — every canton present, every set empty. */
const EMPTY_CANTON_MAP: ReadonlyMap<SwissCantonCode, ReadonlySet<string>> = (() => {
  const m = new Map<SwissCantonCode, ReadonlySet<string>>();
  for (const code of SWISS_CANTON_CODES) m.set(code, new Set());
  return m;
})();

/**
 * Resolve a job to its canton, in order of preference:
 *   1. an explicit `canton` field on the per-canton shard schema (E4),
 *   2. an explicit `addressRegion` field (Schema.org JobPosting),
 *   3. fallback to a city-slug lookup against `cantonMunicipalities`.
 *
 * Returns `null` when the job belongs to no recognised canton — these
 * jobs surface in `_AGGREGATE_` shards / on `/cerca-lavoro-svizzera/`
 * but contribute nothing to per-canton aggregates.
 *
 * @param job The active job record to classify.
 * @param cantonMunicipalities Output of `loadChCantonMunicipalities`.
 * @returns 2-letter canton code (uppercase) or `null`.
 */
export function resolveJobCanton(
  job: WeeklyCountableJob,
  cantonMunicipalities: ReadonlyMap<SwissCantonCode, ReadonlySet<string>>,
): SwissCantonCode | null {
  // 1. explicit shard `canton` field (loose access — the type doesn't declare it).
  const direct = job.canton;
  if (typeof direct === 'string' && direct.length === 2) {
    const upper = direct.toUpperCase() as SwissCantonCode;
    if (cantonMunicipalities.has(upper)) return upper;
  }
  // 2. Schema.org addressRegion (varies wildly: "TI", "Ticino", "CH-TI").
  const region = job.addressRegion;
  if (typeof region === 'string' && region.length > 0) {
    const m = /\b([A-Z]{2})\b/.exec(region.toUpperCase());
    if (m && cantonMunicipalities.has(m[1] as SwissCantonCode)) {
      return m[1] as SwissCantonCode;
    }
  }
  // 3. fallback: city-slug lookup against the BFS map.
  const loc = job.addressLocality || job.location || '';
  if (typeof loc !== 'string' || loc.length === 0) return null;
  const citySlug = slugifyMunicipality(loc);
  if (!citySlug) return null;
  for (const [code, set] of cantonMunicipalities.entries()) {
    if (set.has(citySlug)) return code;
  }
  return null;
}

/**
 * Per-canton bucket of active jobs + employer breakdown. Mirrors the
 * shape of the legacy `WeeklyEmployersJobPartition.byCityEmployerIt` so
 * downstream renderers can share aggregation utilities once the canton
 * page emitter lands.
 */
export interface ChCantonJobsBucket {
  readonly canton: string;
  readonly activeJobsCount: number;
  /** Jobs in this canonical canton route group for this locale. */
  readonly jobs: readonly WeeklyCountableJob[];
  /** employerKey → jobs[] for this canton. Only non-empty companies keyed. */
  readonly byEmployer: ReadonlyMap<string, readonly WeeklyCountableJob[]>;
}

/**
 * Pre-built CH-wide canton index. Built ONCE per plugin invocation so the
 * per-canton aggregation walks a Map instead of re-scanning the full job
 * array per (canton × locale) pair (would-be O(M·N) → actual O(M·log K)).
 */
export interface ChCantonJobsIndex {
  readonly byLocale: ReadonlyMap<
    WeeklyEmployersLocale,
    ReadonlyMap<string, ChCantonJobsBucket>
  >;
}

/**
 * Build locale-specific CH canton indexes from renderer-owned route owners.
 *
 * Pure function — no I/O, no env access. Tests can pass a synthetic job list
 * and its exact `(canton, locale, slug)` owner map.
 *
 * @param jobs The full job array (already loaded by `loadAllJobs`).
 * @param routeOwners Exact active-detail owners keyed by canton, locale and slug.
 * @returns A read-only `ChCantonJobsIndex` keyed by locale and canton code.
 */
export function buildCantonJobsIndex(
  jobs: readonly WeeklyCountableJob[],
  routeOwners: ReadonlyMap<string, ActiveWeeklyCountableJob | null>,
): ChCantonJobsIndex {
  const byLocale = new Map<WeeklyEmployersLocale, ReadonlyMap<string, ChCantonJobsBucket>>();
  for (const locale of WEEKLY_EMPLOYERS_LOCALES) {
    const buckets = new Map<string, { jobs: WeeklyCountableJob[]; byEmployer: Map<string, WeeklyCountableJob[]> }>();
    for (const code of CH_CANTON_ROUTE_KEYS) buckets.set(code, { jobs: [], byEmployer: new Map() });
    for (const job of uniqueActiveJobsForLocale(jobs, locale, routeOwners)) {
      const resolved = resolveWeeklyJobCanton(job);
      const canton = CH_CANTON_ROUTE_KEYS.find((code) => code === resolved);
      if (!canton) continue;
      const bucket = buckets.get(canton);
      if (!bucket) continue;
      bucket.jobs.push(job);
      const company = String(job.company || '').trim();
      if (!company) continue;
      const key = normEmployerKey(company, job.companyKey, job.companyLogoKey);
      if (!key) continue;
      const list = bucket.byEmployer.get(key);
      if (list) list.push(job);
      else bucket.byEmployer.set(key, [job]);
    }
    const out = new Map<string, ChCantonJobsBucket>();
    for (const [canton, bucket] of buckets.entries()) out.set(canton, { canton, activeJobsCount: bucket.jobs.length, jobs: bucket.jobs, byEmployer: bucket.byEmployer });
    byLocale.set(locale, out);
  }
  return { byLocale };
}

/**
 * List the cantons that pass the {@link MIN_JOBS_FOR_CANTON_PAGE} gate.
 *
 * The legacy TI hubs are emitted unconditionally by the existing pipeline
 * and are NOT filtered here — TI is excluded from the result set so a
 * caller wiring CH-wide pages doesn't double-emit Ticino.
 *
 * @param index Output of `buildCantonJobsIndex`.
 * @returns Array of canton codes (excluding TI) above the thin-content gate.
 */
export function listEligibleChCantons(
  index: ChCantonJobsIndex,
  locale: WeeklyEmployersLocale = 'it',
): readonly string[] {
  const out: string[] = [];
  const byCanton = index.byLocale.get(locale);
  if (!byCanton) return out;
  for (const code of CH_CANTON_ROUTE_KEYS) {
    if (code === 'TI') continue;
    const bucket = byCanton.get(code);
    if (!bucket) continue;
    if (!cantonMeetsThreshold(bucket)) continue;
    out.push(code);
  }
  return out;
}

/**
 * Employer key of every snapshot row plus their distinct set, computed once per
 * snapshot object. `buildCityWeeklyStats` runs ~840 times per build (29 archive
 * weeks x 4 locales x 7 cities) and re-normalised every row of every older
 * snapshot on each call: ~145 s per leg (run 51710809723). Snapshots are
 * read-only once loaded, so identity is a safe cache key.
 */
interface SnapshotEmployerKeys {
  readonly byRow: readonly string[];
  readonly distinct: ReadonlySet<string>;
}
const snapshotEmployerKeysCache = new WeakMap<object, SnapshotEmployerKeys>();

function snapshotEmployerKeys(rows: JobsSnapshot['jobs']): SnapshotEmployerKeys {
  let keys = snapshotEmployerKeysCache.get(rows);
  if (!keys) {
    const byRow = rows.map((row) => normEmployerKey(row.employer || '', row.employerKey, row.companyLogoKey));
    keys = { byRow, distinct: new Set(byRow.filter(Boolean)) };
    snapshotEmployerKeysCache.set(rows, keys);
  }
  return keys;
}

/** Build a per-city aggregation from current jobs + optional previous snapshot. */
export function buildCityWeeklyStats(opts: {
  city: WeeklyEmployersCity;
  locale: WeeklyEmployersLocale;
  jobs: readonly WeeklyCountableJob[];
  previousSnapshot?: JobsSnapshot | null;
  /** Older snapshots used to decide "first appearance". */
  historicalSnapshots?: readonly JobsSnapshot[];
  limitCompanies?: number;
  /**
   * Optional pre-computed partition (see {@link partitionWeeklyEmployerJobs}).
   * When supplied, the per (locale × city) active-job lookup becomes a Map
   * read instead of a full-array `.filter(...)`. Behaviour is identical
   * when omitted.
   */
  partition?: WeeklyEmployersJobPartition;
  /**
   * Optional result of `uniqueActiveJobsForLocale(jobs, locale)`, shared by the
   * callers that ask for every city of the same (jobs, locale).
   */
  activeLocaleJobs?: readonly WeeklyCountableJob[];
}): CityWeeklyStats {
  const {
    city,
    locale,
    jobs,
    previousSnapshot,
    historicalSnapshots = [],
    limitCompanies = 20,
    partition,
    activeLocaleJobs,
  } = opts;

  // Active jobs matching this city in this locale
  const partitionedCityJobs = partition?.byLocaleCity.get(locale)?.get(city);
  const cityJobs = partitionedCityJobs
    ? (partitionedCityJobs as readonly WeeklyCountableJob[])
    : (activeLocaleJobs ?? uniqueActiveJobsForLocale(jobs, locale)).filter((job) => jobMatchesCity(job, city));

  // Count per employer (active)
  const activeCounts = new Map<
    string,
    { employer: string; employerKey?: string; companyLogoKey?: string; active: number }
  >();
  for (const j of cityJobs) {
    const company = String(j.company || '').trim();
    if (!company) continue;
    const key = normEmployerKey(company, j.companyKey, j.companyLogoKey);
    const rec = activeCounts.get(key);
    if (rec) {
      rec.active++;
    } else {
      activeCounts.set(key, {
        employer: company,
        employerKey: j.companyKey || key,
        companyLogoKey: companyLogoKeyForJob(j) || undefined,
        active: 1,
      });
    }
  }

  // Previous-week count per employer
  const prevCounts = new Map<string, number>();
  if (previousSnapshot?.jobs) {
    const { byRow } = snapshotEmployerKeys(previousSnapshot.jobs);
    for (const [index, row] of previousSnapshot.jobs.entries()) {
      // Use same city match semantics on snapshot row
      if (city !== 'ticino') {
        if (
          !String(row.city || '')
            .toLowerCase()
            .includes(WEEKLY_EMPLOYERS_CITY_DISPLAY[city].toLowerCase())
        ) {
          continue;
        }
      }
      const key = byRow[index];
      prevCounts.set(key, (prevCounts.get(key) || 0) + 1);
    }
  }

  // Historical employer set — any employer observed in prior snapshots (except the
  // most recent / previous one) — used for "first-time" detection.
  const historicalKeySets = [...historicalSnapshots, previousSnapshot]
    .flatMap((snap) => (snap?.jobs ? [snapshotEmployerKeys(snap.jobs).distinct] : []));
  const historicallyKnown = (key: string): boolean => historicalKeySets.some((keys) => keys.has(key));

  const topCompanies = Array.from(activeCounts.entries())
    .map(([key, rec]) => {
      const prev = prevCounts.get(key) ?? 0;
      return {
        employer: rec.employer,
        employerKey: rec.employerKey,
        companyLogoKey: rec.companyLogoKey,
        active: rec.active,
        delta: rec.active - prev,
      };
    })
    .sort((a, b) => {
      if (b.delta !== a.delta) return b.delta - a.delta;
      return b.active - a.active;
    })
    .slice(0, limitCompanies);

  const newcomers = Array.from(activeCounts.entries())
    .filter(([key]) => !historicallyKnown(key))
    .map(([key, rec]) => ({
      employer: rec.employer,
      employerKey: rec.employerKey ?? key,
      companyLogoKey: rec.companyLogoKey,
      active: rec.active,
    }))
    .sort((a, b) => b.active - a.active)
    .slice(0, 10);

  // Top roles
  const roleCounts = new Map<string, number>();
  for (const j of cityJobs) {
    const role = (j.titleByLocale?.[locale] || j.title || '').trim();
    if (!role) continue;
    // Extract first 3-4 words — a reasonable "role family" bucket
    const bucket = role
      .split(/\s+/)
      .slice(0, 3)
      .join(' ')
      .toLowerCase();
    roleCounts.set(bucket, (roleCounts.get(bucket) || 0) + 1);
  }
  const topRoles = Array.from(roleCounts.entries())
    .map(([role, count]) => ({ role, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  return {
    city,
    activeJobsCount: cityJobs.length,
    employersCount: activeCounts.size,
    topCompanies,
    newcomers,
    topRoles,
  };
}

// ── Company × City aggregation (D-2 Expansion B) ───────────────

export interface CompanyCityActiveJob {
  /** Identify the job for the card bookmark; `slug` below is the localized one. */
  id?: string;
  canonicalSlug?: string;
  category?: string;
  slug: string;
  title: string;
  detailPath: string;
  postingDateSource?: string;
  datePosted?: string;
  postedDate?: string;
  firstSeenAt?: string;
  /**
   * Full job description (locale-specific or IT fallback). Used to emit
   * JobPosting.description with ≥30 chars — CLAUDE.md rule #3.
   */
  description?: string;
  /**
   * Schema.org JobPosting employmentType token (e.g. `FULL_TIME`,
   * `PART_TIME`, `CONTRACTOR`). Always populated; defaults to
   * `FULL_TIME` when source data omits it.
   */
  employmentType?: string;
  /** `baseSalary.value.minValue` (CHF, yearly). */
  salaryMin?: number;
  /** `baseSalary.value.maxValue` (CHF, yearly). */
  salaryMax?: number;
  /** ISO currency code for baseSalary. Defaults to `CHF`. */
  salaryCurrency?: string;
  /** Explicit street address from source job (may be unvalidated). */
  streetAddress?: string;
  /** Explicit postal code from source job (may be unvalidated). */
  postalCode?: string;
  /**
   * Source job's addressLocality if present — lets us pick the job's
   * actual locality over the hub-city parameter.
   */
  addressLocality?: string;
  /**
   * Schema.org-compliant Swiss canton code (`TI`, `GR`, …) from source
   * data. When absent we derive it from `addressLocality`.
   */
  addressRegion?: string;
  /** ISO datetime when the job was last verified active by the crawler. */
  crawledAt?: string;
  /** Source-provided validThrough date — overrides the computed default. */
  validThrough?: string;
  /**
   * Canonicalised company slug — consumed by `jobToJsonLd` to look up
   * `COMPANY_HQ_ADDRESSES` fallback when the job lacks valid HQ data.
   */
  companySlug?: string;
  municipalityKey?: string;
  companyLogoKey?: string;
}

export interface CompanyCityStats {
  city: WeeklyEmployersCompanyCity;
  companySlug: string;
  employer: string;
  employerKey?: string;
  municipalityKey?: string;
  activeJobs: CompanyCityActiveJob[];
  activeJobsCount: number;
  /** Delta vs previous snapshot (current - previous) for this (company, city). */
  delta: number;
  /** Previous snapshot count (for this company × city). 0 when no history. */
  previousCount: number;
  /** Top 3 role "families" (first 3 words, lowercased) for editorial copy. */
  topRoles: Array<{ role: string; count: number }>;
  /** Average advertised salary in CHF (rounded) when jobs expose a baseSalary. */
  avgSalary?: number;
  /** Company domain (e.g. "lonza.com") for favicon-based logo fallback. */
  companyDomain?: string;
  /** Employer-scoped key for multi-employer sources such as SECO/job-room. */
  companyLogoKey?: string;
}

/**
 * Job-detail path builder — mirrors jobsSeoPagesPlugin.ts so the company-city
 * page links to the actual static job HTML.
 *
 * Phase 6 (Cathedral): section slug is canton-aware via `jobDetailSection`,
 * which inspects `job.location` and resolves the canton (TI for TI cities,
 * other canton for the remaining 25; unknown → TI). TI URLs stay
 * byte-identical because the helper early-returns the legacy slug for TI.
 */
function localizedJobSlug(
  job: WeeklyCountableJob,
  locale: WeeklyEmployersLocale,
): string {
  return activeJobPersistedSlugForLocale(job, locale);
}

function buildJobDetailPath(
  job: WeeklyCountableJob,
  locale: WeeklyEmployersLocale,
): string {
  const slug = localizedJobSlug(job, locale);
  if (!slug) return '';
  const prefix = WEEKLY_EMPLOYERS_LOCALE_PREFIX[locale];
  const section = jobDetailSection(locale, job.location);
  return `${prefix}/${section}/${slug}/`.replace(/\/+/g, '/');
}

interface JobBaseSalaryLike {
  baseSalary?: {
    value?: {
      minValue?: number;
      maxValue?: number;
      value?: number;
    };
  };
  salaryMin?: number;
  salaryMax?: number;
}

/**
 * Map source contract/employmentType strings to Schema.org JobPosting tokens.
 * Always returns a non-empty value — defaults to `FULL_TIME` when the source
 * job omits a contract label (CLAUDE.md rule #3: employmentType is mandatory).
 */
const EMPLOYMENT_TYPE_MAP: Record<string, string> = {
  'full-time': 'FULL_TIME',
  'fulltime': 'FULL_TIME',
  'full time': 'FULL_TIME',
  'part-time': 'PART_TIME',
  'parttime': 'PART_TIME',
  'part time': 'PART_TIME',
  'temporary': 'TEMPORARY',
  'internship': 'INTERN',
  'intern': 'INTERN',
  'contract': 'CONTRACTOR',
  'contractor': 'CONTRACTOR',
  'per-diem': 'PER_DIEM',
  'other': 'OTHER',
};

function resolveEmploymentType(job: WeeklyCountableJob): string {
  const explicit = String(job.employmentType || '').trim().toUpperCase();
  if (explicit) {
    // Already a Schema.org token (e.g. 'FULL_TIME') — accept as-is.
    if (/^[A-Z_]+$/.test(explicit)) return explicit;
    const mapped = EMPLOYMENT_TYPE_MAP[explicit.toLowerCase()];
    if (mapped) return mapped;
  }
  const contract = String(job.contract || '').trim().toLowerCase();
  if (contract && EMPLOYMENT_TYPE_MAP[contract]) return EMPLOYMENT_TYPE_MAP[contract];
  return 'FULL_TIME';
}

function extractSalaryMidpoint(job: WeeklyCountableJob): number | null {
  const j = job as JobBaseSalaryLike;
  const min = j.baseSalary?.value?.minValue ?? j.salaryMin;
  const max = j.baseSalary?.value?.maxValue ?? j.salaryMax;
  if (typeof min === 'number' && typeof max === 'number' && min > 0 && max > 0) {
    return Math.round((min + max) / 2);
  }
  const single = j.baseSalary?.value?.value;
  if (typeof single === 'number' && single > 0) return single;
  if (typeof min === 'number' && min > 0) return min;
  if (typeof max === 'number' && max > 0) return max;
  return null;
}

/**
 * Build a per (company × city) aggregation. Returns null when the gate
 * {@link MIN_JOBS_PER_COMPANY_IN_CITY} isn't met — caller must check.
 *
 * `companySlug` is passed explicitly so the caller decides the canonical
 * slug (keeps slug logic in one place).
 */
export function buildCompanyCityStats(opts: {
  city: WeeklyEmployersCompanyCity;
  companySlug: string;
  employerKey: string;
  locale: WeeklyEmployersLocale;
  jobs: readonly WeeklyCountableJob[];
  previousSnapshot?: JobsSnapshot | null;
  limitJobs?: number;
  /**
   * Optional pre-computed partition (see {@link partitionWeeklyEmployerJobs}).
   * When supplied, the (city × employerKey) IT-active lookup is a Map read
   * instead of a full-array `.filter(...)`. Behaviour is identical when
   * omitted.
   */
  partition?: WeeklyEmployersJobPartition;
}): CompanyCityStats | null {
  const {
    city,
    companySlug,
    employerKey,
    locale,
    jobs,
    previousSnapshot,
    limitJobs = 10,
    partition,
  } = opts;

  // IMPORTANT: for a listing page we use the IT-locale activity oracle so a
  // job present only in IT still shows up on EN/DE/FR hubs (the detail page
  // URL falls back to the IT slug when the locale slug is missing — same
  // policy as existing F5 city-level hubs).
  const partitionedMatching = partition?.byCityEmployerIt
    .get(city)
    ?.get(employerKey);
  const matchingCandidates: readonly WeeklyCountableJob[] = partitionedMatching
    ? partitionedMatching
    : uniqueActiveJobsForLocale(jobs, 'it').filter((j) => {
        if (!jobMatchesCity(j, city)) return false;
        const company = String(j.company || '').trim();
        if (!company) return false;
        const jobKey = normEmployerKey(company, j.companyKey, j.companyLogoKey);
        return jobKey === employerKey;
      });
  const matching = partition?.routeOwners
    ? matchingCandidates.filter((job) => hasActiveWeeklyIdentity(job)
      && isActiveJobDetailLocaleRouteOwner(
        job,
        locale,
        resolveWeeklyJobCanton,
        partition.routeOwners,
      ))
    : matchingCandidates;

  if (!companyCityMeetsThreshold({ active: matching.length })) return null;

  // Canonical employer display name — take first job's company string.
  const employer = String(matching[0].company || '').trim();
  const municipalityKey = uniformMunicipalityKey(matching);

  // Verified publication dates sort first; unknown and unmarked records remain
  // available after them without borrowing observation clocks.
  const sorted = [...matching].sort((a, b) => {
    const da = firstParsableMs(resolveReportedPostingDate(a));
    const db = firstParsableMs(resolveReportedPostingDate(b));
    return db - da;
  });

  const activeJobs: CompanyCityActiveJob[] = sorted.slice(0, limitJobs).map((j) => {
    const js = j as JobBaseSalaryLike & WeeklyCountableJob;
    const localeDesc = j.descriptionByLocale?.[locale];
    const itDesc = j.description;
    const description = (localeDesc && localeDesc.trim().length > 0 ? localeDesc : itDesc) || '';
    const salaryMin =
      typeof js.salaryMin === 'number' && js.salaryMin > 0
        ? js.salaryMin
        : typeof js.baseSalary?.value?.minValue === 'number' && js.baseSalary.value.minValue > 0
          ? js.baseSalary.value.minValue
          : undefined;
    const salaryMax =
      typeof js.salaryMax === 'number' && js.salaryMax > 0
        ? js.salaryMax
        : typeof js.baseSalary?.value?.maxValue === 'number' && js.baseSalary.value.maxValue > 0
          ? js.baseSalary.value.maxValue
          : undefined;
    const salaryCurrency =
      (typeof js.salaryCurrency === 'string' && js.salaryCurrency) ||
      (typeof js.baseSalary?.currency === 'string' && js.baseSalary.currency) ||
      undefined;
    return {
      id: typeof j.id === 'string' ? j.id : undefined,
      canonicalSlug: typeof j.slug === 'string' ? j.slug : undefined,
      category: typeof j.category === 'string' ? j.category : undefined,
      slug: localizedJobSlug(j, locale) || String(j.slug || ''),
      title: String(j.titleByLocale?.[locale] || j.title || '').trim(),
      detailPath: buildJobDetailPath(j, locale),
      postingDateSource: j.postingDateSource,
      datePosted: resolveReportedPostingDate(j) || undefined,
      postedDate: resolveReportedPostingDate(j) || undefined,
      firstSeenAt: j.firstSeenAt,
      description: description.trim() ? description : undefined,
      employmentType: resolveEmploymentType(j),
      salaryMin,
      salaryMax,
      salaryCurrency,
      municipalityKey: String(j.municipalityKey || '').trim() || undefined,
      streetAddress:
        typeof j.streetAddress === 'string' && j.streetAddress.trim().length > 0
          ? j.streetAddress.trim()
          : undefined,
      postalCode:
        typeof j.postalCode === 'string' && j.postalCode.trim().length > 0
          ? j.postalCode.trim()
          : undefined,
      addressLocality:
        typeof j.addressLocality === 'string' && j.addressLocality.trim().length > 0
          ? j.addressLocality.trim()
          : undefined,
      companySlug,
      companyLogoKey: companyLogoKeyForJob(j) || undefined,
    };
  });

  // Previous snapshot count for this (company, city).
  let previousCount = 0;
  if (previousSnapshot?.jobs) {
    const { byRow } = snapshotEmployerKeys(previousSnapshot.jobs);
    for (const [index, row] of previousSnapshot.jobs.entries()) {
      if (!row.employer) continue;
      if (byRow[index] !== employerKey) continue;
      if (
        !String(row.city || '')
          .toLowerCase()
          .includes(WEEKLY_EMPLOYERS_CITY_DISPLAY[city].toLowerCase())
      ) {
        continue;
      }
      previousCount++;
    }
  }
  const delta = matching.length - previousCount;

  // Role families: first 3 words lowercase.
  const roleCounts = new Map<string, number>();
  for (const j of matching) {
    const role = (j.titleByLocale?.[locale] || j.title || '').trim();
    if (!role) continue;
    const bucket = role.split(/\s+/).slice(0, 3).join(' ').toLowerCase();
    roleCounts.set(bucket, (roleCounts.get(bucket) || 0) + 1);
  }
  const topRoles = Array.from(roleCounts.entries())
    .map(([role, count]) => ({ role, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 3);

  // Salary average.
  const salaries: number[] = [];
  for (const j of withoutTrainingRoles(matching)) {
    const mid = extractSalaryMidpoint(j);
    if (mid !== null) salaries.push(mid);
  }
  const avgSalary =
    salaries.length > 0
      ? Math.round(salaries.reduce((s, v) => s + v, 0) / salaries.length)
      : undefined;

  return {
    city,
    companySlug,
    employer,
    employerKey,
    municipalityKey,
    activeJobs,
    activeJobsCount: matching.length,
    delta,
    previousCount,
    topRoles,
    avgSalary,
    companyDomain: String(matching[0]?.companyDomain || '').trim() || undefined,
    companyLogoKey: companyLogoKeyForJob(matching[0]) || undefined,
  };
}

/**
 * Enumerate the (company × city) pairs that satisfy the
 * {@link MIN_JOBS_PER_COMPANY_IN_CITY} gate. A pair qualifies iff ≥3
 * active jobs from that company are posted in that city (in the IT locale —
 * we treat IT as the "does this company exist in this city?" oracle; EN/DE/FR
 * pages still render from localised job fields).
 *
 * The result is ordered by (city ASC, active DESC, companySlug ASC) so the
 * iteration order is deterministic across builds.
 *
 * Respects the {@link MAX_COMPANY_CITY_PAGES_PER_BUILD} cap — pairs beyond
 * the cap are silently dropped.
 */
export function enumerateCompanyCityPairs(
  jobs: readonly WeeklyCountableJob[],
  partition?: WeeklyEmployersJobPartition,
): Array<CompanyCityPair & { employerKey: string; employer: string; active: number }> {
  const pairs = new Map<
    string,
    {
      city: WeeklyEmployersCompanyCity;
      companySlug: string;
      employerKey: string;
      employer: string;
      active: number;
    }
  >();
  const activeItalianJobs = partition
    ? null
    : uniqueActiveJobsForLocale(jobs, 'it');

  for (const city of WEEKLY_EMPLOYERS_COMPANY_CITY_LIST) {
    const counts = new Map<
      string,
      { employer: string; employerKey: string; active: number }
    >();
    const partitionedEmployerMap = partition?.byCityEmployerIt.get(city);
    if (partitionedEmployerMap) {
      for (const [key, list] of partitionedEmployerMap.entries()) {
        if (list.length === 0) continue;
        const employer = String(list[0].company || '').trim();
        if (!employer) continue;
        counts.set(key, { employer, employerKey: key, active: list.length });
      }
    } else {
      for (const j of activeItalianJobs || []) {
        if (!jobMatchesCity(j, city)) continue;
        const company = String(j.company || '').trim();
        if (!company) continue;
        const key = normEmployerKey(company, j.companyKey, j.companyLogoKey);
        if (!key) continue;
        const rec = counts.get(key);
        if (rec) rec.active++;
        else counts.set(key, { employer: company, employerKey: key, active: 1 });
      }
    }
    for (const [employerKey, rec] of counts.entries()) {
      if (!companyCityMeetsThreshold(rec)) continue;
      const companySlug = canonicalCompanySlug(rec.employer, employerKey);
      if (!companySlug || !/^[a-z0-9][a-z0-9-]*$/.test(companySlug)) continue;
      pairs.set(`${city}::${companySlug}`, {
        city,
        companySlug,
        employerKey,
        employer: rec.employer,
        active: rec.active,
      });
    }
  }

  const pages = Array.from(pairs.values()).sort((a, b) => {
    if (a.city !== b.city) return a.city < b.city ? -1 : 1;
    if (b.active !== a.active) return b.active - a.active;
    return a.companySlug < b.companySlug ? -1 : 1;
  });

  // 4 locales × pairs = page count. Cap at MAX_COMPANY_CITY_PAGES_PER_BUILD.
  const maxPairs = Math.floor(
    MAX_COMPANY_CITY_PAGES_PER_BUILD / WEEKLY_EMPLOYERS_LOCALES.length,
  );
  return pages.slice(0, maxPairs);
}

/**
 * (city, companySlug) pairs that met {@link companyCityMeetsThreshold} in some
 * past weekly snapshot but are absent from `currentPairs` this build.
 *
 * `closeBundle` wipes the whole company×city namespace before regenerating
 * (see "Ext3 task 3" in `weeklyEmployersPlugin`'s closeBundle) so a page that
 * qualified last week and got indexed, then dropped below
 * `MIN_JOBS_PER_COMPANY_IN_CITY` this week, would otherwise hard-404 instead
 * of redirecting — this is what backfills the gap so the closeBundle handler
 * can emit a noindex bridge to the city hub for each one instead.
 */
export function findOrphanedCompanyCityPairs(
  snapshots: readonly JobsSnapshot[],
  currentPairs: readonly CompanyCityPair[],
): Array<CompanyCityPair & { employer: string }> {
  const currentKeys = new Set(currentPairs.map((p) => `${p.city}::${p.companySlug}`));
  const seen = new Map<string, CompanyCityPair & { employer: string }>();

  // Debug-mode counters (DEBUG_WEEKLY_EMPLOYERS_ORPHANS=1) surfacing whether
  // snapshot schema/casing has drifted from the current build's live-job
  // normalization — a silent mismatch here would under-detect orphans
  // (GSC 404 leak) with no error, since every filter below just `continue`s.
  let skippedEmptyEmployer = 0;
  let candidatesMetThreshold = 0;
  let filteredAlreadyCurrent = 0;
  let dedupedAcrossSnapshots = 0;

  for (const snapshot of snapshots) {
    const counts = new Map<
      WeeklyEmployersCompanyCity,
      Map<string, { employer: string; active: number }>
    >();
    for (const job of snapshot.jobs) {
      const employer = String(job.employer || '').trim();
      if (!employer) {
        skippedEmptyEmployer++;
        continue;
      }
      const employerKey = normEmployerKey(employer, job.employerKey, job.companyLogoKey);
      if (!employerKey) continue;
      const cityLower = String(job.city || '').toLowerCase();
      if (!cityLower) continue;
      for (const city of WEEKLY_EMPLOYERS_COMPANY_CITY_LIST) {
        if (!cityLower.includes(WEEKLY_EMPLOYERS_CITY_DISPLAY[city].toLowerCase())) continue;
        let cityCounts = counts.get(city);
        if (!cityCounts) {
          cityCounts = new Map();
          counts.set(city, cityCounts);
        }
        const rec = cityCounts.get(employerKey);
        if (rec) rec.active++;
        else cityCounts.set(employerKey, { employer, active: 1 });
      }
    }
    for (const [city, cityCounts] of counts.entries()) {
      for (const [employerKey, rec] of cityCounts.entries()) {
        if (!companyCityMeetsThreshold(rec)) continue;
        const companySlug = canonicalCompanySlug(rec.employer, employerKey);
        if (!companySlug || !/^[a-z0-9][a-z0-9-]*$/.test(companySlug)) continue;
        candidatesMetThreshold++;
        const key = `${city}::${companySlug}`;
        if (currentKeys.has(key)) {
          filteredAlreadyCurrent++;
          continue;
        }
        if (seen.has(key)) {
          dedupedAcrossSnapshots++;
          continue;
        }
        seen.set(key, { city, companySlug, employer: rec.employer });
      }
    }
  }

  if (process.env.DEBUG_WEEKLY_EMPLOYERS_ORPHANS === '1') {
    console.log(
      `[weekly-employers] orphan-scan: ${candidatesMetThreshold} snapshot candidates met the ` +
        `${MIN_JOBS_PER_COMPANY_IN_CITY}-job gate across ${snapshots.length} week(s); ` +
        `${filteredAlreadyCurrent} still current (not orphaned), ${dedupedAcrossSnapshots} deduped ` +
        `repeats, ${seen.size} distinct orphan(s) bridged; ${skippedEmptyEmployer} snapshot job(s) ` +
        `skipped for empty employer field (possible schema drift).`,
    );
  }

  return Array.from(seen.values());
}

/**
 * noindex,follow redirect bridge for an orphaned company-city pair, pointing
 * crawlers at the still-live city hub instead of a 404.
 */
export function renderOrphanCompanyCityBridge(
  locale: WeeklyEmployersLocale,
  city: WeeklyEmployersCompanyCity,
  employer: string,
): string {
  const hubPath = buildCurrentWeekPath(locale, city);
  const hubUrl = `${BASE_URL}${hubPath}`;
  const title = `${employer} — ${WEEKLY_EMPLOYERS_CITY_DISPLAY[city]}`;
  return NOINDEX_BRIDGE(hubUrl, title, '');
}

/**
 * Build the list of (href, label) pairs that safely link to per-company ×
 * per-city pages for a given locale, gating each pair through
 * {@link companyCityMeetsThreshold} so we never emit a URL to a page the
 * generator will refuse to materialise.
 *
 * Exposed so callers (and tests) can filter arbitrary pair lists through
 * the same gate that the page generator applies — this closes the link
 * graph that caused "empty shell" pages in Phase 3.
 */
export interface CompanyCityLink {
  readonly href: string;
  readonly label: string;
}

export function buildCompanyCityLinks(
  pairs: ReadonlyArray<
    Readonly<{
      city: WeeklyEmployersCompanyCity;
      companySlug: string;
      employer: string;
      active: number;
    }>
  >,
  locale: WeeklyEmployersLocale,
): ReadonlyArray<CompanyCityLink> {
  return pairs
    .filter(companyCityMeetsThreshold)
    .map((p) => ({
      href: buildCompanyCityCurrentPath(locale, p.city, p.companySlug),
      label: `${p.employer} — ${WEEKLY_EMPLOYERS_CITY_DISPLAY[p.city]}`,
    }));
}

// ── Localised copy ──────────────────────────────────────────────

export interface WeeklyCopy {
  sectionLabel: string;
  breadcrumbHome: string;
  h1Current: (cityDisplay: string, isRegional: boolean) => string;
  h1Archive: (cityDisplay: string, week: number, year: number, isRegional: boolean) => string;
  kickerCurrent: string;
  kickerArchive: string;
  /** `place` carries its preposition, see `weeklyPlace`. */
  heroSummary: (place: string, companiesCount: number, jobsCount: number) => string;
  heroSummaryNoDelta: (place: string, companiesCount: number, jobsCount: number) => string;
  intro: (place: string) => string;
  topCompaniesTitle: string;
  topCompaniesEmpty: string;
  newcomersTitle: string;
  newcomersDesc: string;
  newcomersEmpty: string;
  rolesTitle: string;
  rolesEmpty: string;
  relatedLinksTitle: string;
  relatedLinksCityHub: (place: string) => string;
  relatedLinksEmployerBrand: (employer: string) => string;
  jobsCountLabel: (count: number) => string;
  deltaPositive: (count: number) => string;
  deltaZero: string;
  coldStart: string;
  /** Single page-level banner shown when the whole page is in initial-data state (no delta history). */
  coldStartBanner: string;
  faqTitle: string;
  faqHowOftenQ: string;
  faqHowOftenA: string;
  faqDeltaQ: string;
  faqDeltaA: string;
  faqApplyQ: string;
  faqApplyA: string;
  archiveNoindexNote: string;
  updatedLabel: string;
  // Extra body copy — helps hit ≥300 words without feeling templatey
  editorialBlock: (place: string) => string;
  methodologyBlock: string;
  // ── Company × City page copy (D-2 Expansion B) ────────────────
  companyCityH1Current: (employer: string, city: string) => string;
  companyCityH1Archive: (
    employer: string,
    city: string,
    week: number,
    year: number,
  ) => string;
  companyCityKicker: string;
  /** Hero summary WITH delta. */
  companyCityHeroWithDelta: (args: {
    employer: string;
    city: string;
    jobsCount: number;
    delta: number;
  }) => string;
  /** Hero summary WITHOUT delta (cold start). */
  companyCityHeroNoDelta: (args: {
    employer: string;
    city: string;
    jobsCount: number;
  }) => string;
  companyCityIntro: (args: {
    employer: string;
    city: string;
    topRoles: string[];
    avgSalary?: number;
  }) => string;
  companyCityJobsHeading: (employer: string, city: string) => string;
  companyCityApplyCta: string;
  companyCityBrandHubLabel: (employer: string) => string;
  companyCityParentHubLabel: (city: string) => string;
  companyCityCityHubLabel: (city: string) => string;
  companyCitySiblingLabel: (employer: string, city: string) => string;
  companyCityEditorial: (args: {
    employer: string;
    city: string;
    jobsCount: number;
    topRoles: string[];
  }) => string;
  companyCityFaqWhyQ: (employer: string) => string;
  companyCityFaqWhyA: (employer: string, city: string) => string;
  companyCityFaqHowApplyQ: string;
  companyCityFaqHowApplyA: (employer: string) => string;
  companyCityFaqUpdateQ: string;
  companyCityFaqUpdateA: string;
  /**
   * Telework FAQ — frontaliere-specific, references the 25 % home-office
   * limit from the 2024 Italy-Switzerland fiscal agreement. Parameterized
   * by employer + city so duplicate-content detectors do not collapse
   * sibling pages.
   */
  companyCityFaqTeleworkQ: (employer: string) => string;
  companyCityFaqTeleworkA: (employer: string, city: string) => string;
  /**
   * Title-equivalence FAQ — answers the SBFI/SEFRI procedure question that
   * regulated-role candidates (nurses, teachers, finance, security) must
   * solve before signing a contract. Highly page-relevant for company×city
   * pages where the employer hires regulated profiles.
   */
  companyCityFaqEquivalenceQ: string;
  companyCityFaqEquivalenceA: (employer: string) => string;
  /**
   * Commute methodology paragraph — explains how the weekly delta is
   * computed and how to read it as a frontaliere targeting {employer} in
   * {city}. Adds a third editorial section (after `companyCityEditorial`
   * and `companyCityFrontalier`) so company×city pages with very few job
   * cards still clear the Semrush 10 % text/HTML threshold.
   */
  companyCityMethodologyTitle: string;
  companyCityMethodology: (args: { employer: string; city: string; jobsCount: number; delta: number; hasHistoricalDelta: boolean }) => string;
  /**
   * Per-company × city frontalier context section. Two paragraphs covering
   * permit + commute reality from typical Lombardy origins to {city}, and
   * the gross-to-net mechanics that determine whether a {employer} offer
   * in {city} pays off vs an Italian alternative. Adds substantive
   * page-relevant text — fixes the Semrush text/HTML ratio gate without
   * filler.
   */
  companyCityFrontalierTitle: (employer: string, city: string) => string;
  companyCityFrontalier: (args: { employer: string; city: string; jobsCount: number }) => string[];
}

export const COPY: Record<WeeklyEmployersLocale, WeeklyCopy> = {
  it: {
    sectionLabel: 'Aziende che assumono',
    breadcrumbHome: 'Home',
    h1Current: (c, reg) =>
      reg ? `Aziende che assumono in Ticino questa settimana` : `Aziende che assumono a ${c} questa settimana`,
    h1Archive: (c, w, y, reg) =>
      reg ? `Aziende che assumevano in Ticino — Settimana ${w} ${y}` : `Aziende che assumevano a ${c} — Settimana ${w} ${y}`,
    kickerCurrent: 'Classifica settimanale',
    kickerArchive: 'Archivio settimanale',
    heroSummary: (place, c, j) =>
      `Questa settimana ${place} ${c} aziende hanno pubblicato ${j} offerte attive.`,
    heroSummaryNoDelta: (place, c, j) =>
      `Risultano ${place} ${c} aziende con ${j} offerte attive. Dati iniziali — il delta settimanale sarà disponibile dalla settimana prossima.`,
    intro: (place) =>
      `Classifica aggiornata ogni lunedì mattina delle aziende con il maggior numero di nuove offerte pubblicate ${place} nell'ultima settimana. Utile per capire chi sta assumendo davvero oggi, quali ruoli stanno crescendo e dove concentrare la candidatura spontanea prima della concorrenza. I dati vengono dai siti di annunci che controlliamo: portali aziendali, piattaforme ATS e API pubbliche.`,
    topCompaniesTitle: 'Top aziende che stanno assumendo',
    topCompaniesEmpty: 'Nessuna nuova offerta rilevata in questa zona negli ultimi 7 giorni.',
    newcomersTitle: 'Aziende nuove — prima apparizione',
    newcomersDesc:
      'Aziende che non avevano mai pubblicato offerte nelle settimane precedenti. Spesso sono le prime avvisaglie di nuove assunzioni strutturate: vale la pena arrivare per primi con una candidatura mirata.',
    newcomersEmpty:
      'Nessuna azienda nuova questa settimana — tutte le aziende elencate hanno già pubblicato offerte in passato.',
    rolesTitle: 'Ruoli più richiesti questa settimana',
    rolesEmpty:
      'Non abbiamo ancora abbastanza offerte attive per costruire il breakdown dei ruoli.',
    relatedLinksTitle: 'Approfondimenti correlati',
    relatedLinksCityHub: (place) => `Tutte le offerte ${place}`,
    relatedLinksEmployerBrand: (e) => `Pagina azienda: ${e}`,
    jobsCountLabel: (n) => (n === 1 ? `${n} offerta` : `${n} offerte`),
    deltaPositive: (n) => `+${n} questa settimana`,
    deltaZero: 'invariato',
    coldStart: 'Dati iniziali — delta disponibile dalla settimana prossima',
    coldStartBanner: 'Prima settimana di dati — dalla prossima settimana vedrai la variazione per ogni azienda.',
    faqTitle: 'Domande frequenti',
    faqHowOftenQ: 'Ogni quanto viene aggiornata questa classifica?',
    faqHowOftenA:
      'La classifica viene rigenerata automaticamente ogni lunedì mattina con i dati raccolti dai siti di annunci che controlliamo.',
    faqDeltaQ: 'Cosa indica il "delta" accanto al nome azienda?',
    faqDeltaA:
      'Indica quante offerte in più sono state pubblicate questa settimana rispetto alla rilevazione precedente. Un delta alto significa che l\'azienda sta attivamente assumendo adesso.',
    faqApplyQ: 'Come ci si candida a queste aziende?',
    faqApplyA:
      'Ogni azienda porta alle sue offerte pubblicate sulla nostra bacheca, dove puoi candidarti direttamente o aprire il sito ufficiale dell\'azienda.',
    archiveNoindexNote: 'Archivio storico — mantenuto per continuità, non più aggiornato.',
    updatedLabel: 'Aggiornamento',
    editorialBlock: (place) =>
      `La fotografia settimanale delle aziende che assumono ${place} è utile a più profili: frontalieri italiani che cercano il primo ingaggio, lavoratori già in Ticino che vogliono cambiare ruolo, residenti svizzeri che valutano offerte più competitive. Monitorare i picchi di pubblicazione aiuta a individuare i datori di lavoro che stanno espandendo l\'organico — e quindi quelli più aperti a candidature spontanee anche se al momento non c\'è una posizione esattamente in linea con il profilo.`,
    methodologyBlock:
      'Metodologia: ogni lunedì mattina alle 06:00 UTC confrontiamo in automatico l’elenco delle offerte attive con quello della settimana precedente e calcoliamo un delta per azienda. Aziende con delta positivo salgono in classifica. Le aziende "nuove" sono quelle mai viste nelle rilevazioni delle ultime 12 settimane. Il breakdown dei ruoli è costruito raggruppando le prime 3 parole del titolo offerta, con piccola tolleranza per varianti di formattazione.',
    companyCityH1Current: (e, c) =>
      `Aziende che assumono — ${e} a ${c}, settimana corrente`,
    companyCityH1Archive: (e, c, w, y) =>
      `Aziende che assumevano — ${e} a ${c}, settimana ${w} ${y}`,
    companyCityKicker: 'Azienda × città',
    companyCityHeroWithDelta: ({ employer, city, jobsCount, delta }) =>
      delta > 0
        ? `Questa settimana ${employer} ha ${jobsCount} offerte aperte a ${city} (+${delta} rispetto alla settimana scorsa).`
        : delta < 0
        ? `Questa settimana ${employer} ha ${jobsCount} offerte aperte a ${city} (${delta} rispetto alla settimana scorsa).`
        : `Questa settimana ${employer} ha ${jobsCount} offerte aperte a ${city} — invariato rispetto alla settimana scorsa.`,
    companyCityHeroNoDelta: ({ employer, city, jobsCount }) =>
      `Questa settimana ${employer} ha ${jobsCount} offerte aperte a ${city}. Dati iniziali — il delta settimanale sarà disponibile dalla prossima rilevazione.`,
    companyCityIntro: ({ employer, city, topRoles, avgSalary }) => {
      const rolesText =
        topRoles.length > 0
          ? `I ruoli principali offerti da ${employer} a ${city} questa settimana sono: ${topRoles.slice(0, 3).join(', ')}.`
          : `Le posizioni aperte coprono diversi profili professionali a ${city}, da ruoli operativi (assistenza, magazzino, manutenzione) a funzioni specialistiche (amministrazione, IT, contabilità, gestione progetti) — apri ciascun annuncio in elenco per vedere mansionario completo, requisiti formali (titolo di studio, anni di esperienza, lingue richieste), tipo di contratto (tempo indeterminato, determinato, apprendistato) e il canale di candidatura ufficiale gestito direttamente da ${employer}.`;
      const salaryText =
        typeof avgSalary === 'number'
          ? ` La retribuzione lorda media indicata nelle offerte di questa settimana è di circa CHF ${avgSalary.toLocaleString('it-CH')} all'anno — utile come riferimento per valutare la competitività delle proposte ricevute.`
          : ` Quando ${employer} non pubblica le fasce salariali nelle proprie offerte, fai riferimento all'indagine cantonale Salarium 2024 (USTAT) per la fascia di settore + qualifica + età; per la maggioranza dei profili a Ticino la mediana annua si colloca tra CHF 60.000 e CHF 90.000 lordi a seconda di esperienza e responsabilità, con premi del 5-15 % per cittadini di lingua tedesca e profili senior con esperienza estera.`;
      return `Elenco aggiornato delle offerte attive di ${employer} a ${city}, con link diretto ad ogni annuncio pubblicato sul nostro job-board. Aggiornato ogni settimana per aiutarti a capire come stanno evolvendo le assunzioni dell'azienda nella città e a individuare ruoli coerenti con il tuo profilo prima della concorrenza. ${rolesText}${salaryText}`;
    },
    companyCityJobsHeading: (e, c) =>
      `Offerte aperte di ${e} a ${c} questa settimana`,
    companyCityApplyCta: 'Apri l\'offerta',
    companyCityBrandHubLabel: (e) => `Scheda azienda: ${e}`,
    companyCityParentHubLabel: (c) =>
      `Tutte le aziende che assumono a ${c} questa settimana`,
    companyCityCityHubLabel: (c) => `Tutte le offerte di lavoro a ${c}`,
    companyCitySiblingLabel: (e, c) => `${e} a ${c}`,
    companyCityEditorial: ({ employer, city, jobsCount, topRoles }) => {
      const roles =
        topRoles.length > 0
          ? topRoles.slice(0, 3).join(', ')
          : 'ruoli operativi e specialistici';
      const lowVolumeNote =
        jobsCount <= 3
          ? ` Anche con un volume contenuto di offerte (${jobsCount} questa settimana), un'azienda strutturata come ${employer} valuta normalmente più candidature in parallelo per ogni posizione: aprire la scheda azienda e candidarsi rapidamente alle posizioni in elenco fa la differenza in shortlist.`
          : '';
      const noRolesNote =
        topRoles.length === 0
          ? ` Quando i ruoli non sono ancora classificati nelle nostre rilevazioni — capita per aziende con titoli di offerta poco standardizzati o piccoli settori di nicchia — la classificazione testuale del job-board completa il quadro automaticamente entro 7-14 giorni dalla prima rilevazione.`
          : '';
      return `La scheda settimanale dedicata a ${employer} a ${city} serve a chi sta valutando l'azienda come potenziale datore di lavoro: permette di vedere in un colpo d'occhio quante posizioni sono effettivamente aperte oggi (${jobsCount}), quali famiglie di ruoli sono più rappresentate (${roles}) e come cambia la dimensione del piano assunzioni da una settimana all'altra. È utile soprattutto per chi punta alla candidatura spontanea: un incremento del numero di offerte è spesso il segnale che l'azienda sta espandendo l'organico e valuta con più attenzione i profili inviati fuori da una posizione specifica.${lowVolumeNote}${noRolesNote} Questa pagina è rigenerata automaticamente ogni lunedì mattina: il contenuto riflette lo stato delle offerte al momento della generazione. Per candidarti, apri il singolo annuncio e segui le istruzioni dell'azienda — oppure usa la scheda employer brand (quando disponibile) per un quadro completo di benefit, sedi e FAQ.`;
    },
    companyCityFaqWhyQ: (e) => `Perché una pagina dedicata a ${e}?`,
    companyCityFaqWhyA: (e, c) =>
      `${e} è tra le aziende con più offerte attive a ${c} questa settimana: una pagina dedicata permette di seguire le posizioni aperte in città senza dover filtrare manualmente il job-board e di confrontare settimana dopo settimana l'evoluzione del piano assunzioni.`,
    companyCityFaqHowApplyQ: 'Come ci si candida a queste offerte?',
    companyCityFaqHowApplyA: (e) =>
      `Ogni offerta in elenco porta alla pagina dettaglio sul nostro job-board, da cui si apre il link ufficiale ai canali di candidatura gestiti direttamente da ${e}. Non raccogliamo CV — la candidatura avviene sempre sul sito dell'azienda.`,
    companyCityFaqUpdateQ: 'Quando viene aggiornata questa pagina?',
    companyCityFaqUpdateA:
      'Ogni lunedì mattina rifacciamo in automatico l’elenco delle offerte attive e aggiorna delta, classifica e testo editoriale. Puoi tornare settimanalmente per vedere come evolve il quadro assunzioni.',
    companyCityFaqTeleworkQ: (e) => `${e} consente il telelavoro per i frontalieri?`,
    companyCityFaqTeleworkA: (e, c) =>
      `La regola fiscale è chiara: dal 1° gennaio 2024 un frontaliere assunto a ${c} può lavorare da casa fino al 25 % dell'orario senza perdere lo status fiscale di frontaliere (circa 1 giorno a settimana su 5). La regola operativa di ${e} dipende invece dalla policy interna del singolo team: è una clausola da chiarire in fase di contratto, prima della firma, perché poche aziende ticinesi accettano di rinegoziarla a posteriori. Per ruoli desk-based (IT, contabilità, ufficio acquisti) il telelavoro 1 gg/settimana è standard; per ruoli operativi (produzione, sanità, magazzino) è raramente concesso. Verifica anche la richiesta del datore: alcune società richiedono che la postazione di telelavoro sia in Italia, altre la accettano solo in Svizzera per ragioni di privacy dati.`,
    companyCityFaqEquivalenceQ: 'I miei titoli italiani sono validi per lavorare a Ticino?',
    companyCityFaqEquivalenceA: (e) =>
      `Per i ruoli non regolamentati (per esempio IT, marketing, vendite, amministrazione, logistica) il titolo italiano lo valuta il datore insieme al CV. Per le professioni regolamentate serve un riconoscimento prima di esercitare, e l\'ente dipende dal mestiere: Croce Rossa Svizzera (CRS) per molte professioni sanitarie, MEBEKO per medici, dentisti e farmacisti, CDPE per l\'insegnamento, SEFRI per le altre di sua competenza. Tariffe pubblicate, consultate a dicembre 2026: SEFRI CHF 550; CRS da CHF 550 a CHF 1.000, più CHF 130 per l\'eventuale registrazione; MEBEKO da CHF 800 a CHF 1.000. Avvia la pratica in parallelo all\'invio del CV a ${e}, non dopo l\'offerta: un diniego o un ritardo può far saltare l\'assunzione.`,
    companyCityMethodologyTitle: 'Come è costruita questa pagina',
    companyCityMethodology: ({ employer, city, jobsCount, delta, hasHistoricalDelta }) => {
      const deltaText = !hasHistoricalDelta
        ? `Per questa azienda il delta non è ancora disponibile (prima settimana di rilevazione): vedrai la variazione settimana su settimana dalla prossima generazione.`
        : delta > 0
        ? `Questa settimana il delta è di +${delta} offerte rispetto alla rilevazione precedente — segnale di una fase attiva di reclutamento.`
        : delta < 0
        ? `Questa settimana il delta è di ${delta} offerte rispetto alla rilevazione precedente — l'azienda potrebbe aver chiuso alcune posizioni o aver completato ricerche aperte da settimane.`
        : `Questa settimana il delta è zero: stesso numero di offerte rispetto alla rilevazione precedente, segnale di un piano di assunzione stabile e non urgente.`;
      return `Aggreghiamo le offerte pubblicate da ${employer} con controlli automatici su portali aziendali, piattaforme ATS (Workday, SuccessFactors, SmartRecruiters, Greenhouse) e API pubbliche dei principali job-board attivi sul mercato ticinese. Ogni lunedì mattina alle 06:00 UTC confrontiamo l’elenco del giorno con quello della settimana precedente: il delta che vedi accanto al numero di offerte (${jobsCount} questa settimana a ${city}) è la differenza vs i sette giorni precedenti. ${deltaText} Per costruire questa scheda abbiamo filtrato le offerte attive di ${employer} che indicano ${city} come sede di lavoro o un comune limitrofo nel raggio del bacino di pendolarismo (Massagno, Paradiso, Pregassona, Vezia, Mendrisio per il Sottoceneri; Locarno, Ascona, Tenero per il Sopraceneri). Le offerte chiuse o riempite scompaiono dalla rilevazione successiva, mantenendo questo elenco sempre aggiornato senza bisogno di intervento manuale.`;
    },
    companyCityFrontalierTitle: (e, c) => `Lavorare per ${e} a ${c} da frontaliere`,
    companyCityFrontalier: ({ employer, city, jobsCount }) => [
      `Permesso e tragitto. Per candidarsi a una delle ${jobsCount} posizioni aperte di ${employer} a ${city} come frontaliere servono la residenza in uno Stato UE/AELS e il rientro al domicilio almeno una volta a settimana: per i cittadini UE/AELS non c'è più una zona di frontiera. Il Permesso G viene richiesto dal datore dopo la firma del contratto: la prima emissione richiede 2-6 settimane e vale cinque anni con contratto superiore a un anno, altrimenti per la durata del contratto. Da Como il tragitto verso ${city} passa tipicamente dal valico di Brogeda (autostrada A2) o Chiasso-strada con 25-50 minuti in ora di punta a seconda delle code; da Varese o Luino i valichi di Stabio o Gaggiolo offrono alternative. Verifica i tempi di attesa in tempo reale sulla mappa dei valichi prima di stimare l'orario di arrivo per il colloquio o il primo giorno di lavoro.`,
      `Stipendio netto e cosa controllare nelle offerte. ${employer} pubblica le retribuzioni come lordo annuo: per un frontaliere assunto nel ${city} dopo il 1° gennaio 2024 il netto reale dipende dal Nuovo Accordo fiscale Italia-Svizzera (ritenuta svizzera fino all'80 % dell'imposta ordinaria e credito italiano entro la quota di IRPEF proporzionale), dai contributi sociali (AVS-AI-IPG 5,3 %, disoccupazione 1,1 % fino a 148.200 CHF/anno, LPP variabile 7-18 % a seconda dell'età) e dal regime fiscale del cantone. La differenza lordo-netto tipica è 18-28 %. Confronta la retribuzione media di queste ${jobsCount} offerte con i parametri della tua busta paga attuale italiana, calcola il netto effettivo nel <a href="/calcola-stipendio/">simulatore stipendio</a> e ricorda di considerare anche i costi del pendolarismo (carburante, usura veicolo, tempo perso) per un confronto onesto.`,
      `Benefit, telelavoro e prospettive di carriera. Oltre allo stipendio lordo, valuta sempre i benefit non monetari quando ${employer} chiama per un colloquio a ${city}: contributo LPP sopra il minimo legale (8-12 % del lordo è il benchmark per ruoli qualificati), 13ª e 14ª mensilità, bonus annuale legato a obiettivi (5-15 % del lordo), giorni di vacanza oltre le 4 settimane di legge (le aziende competitive offrono 5-6 settimane), formazione continua (CHF 1'500-3'500/anno per ruoli senior), copertura assicurativa LCA integrativa e flessibilità di telelavoro. Quest'ultimo punto è critico per i frontalieri: dal 1° gennaio 2024 si può lavorare da casa fino al 25 % del tempo senza perdere lo status fiscale, ma il datore deve esplicitarlo nel contratto. Per ${employer} a ${city} questo significa potenzialmente 1 giorno di telelavoro a settimana — un risparmio reale su carburante, tempo di viaggio e usura del veicolo che cambia il calcolo costo-beneficio del pendolarismo. Verifica il regime concreto in fase di trattativa contrattuale, non dopo la firma.`,
      `Candidatura spontanea e tempi del processo di selezione. Quando questa scheda mostra ${jobsCount} posizioni aperte da ${employer} a ${city}, è un segnale che l'azienda è in fase attiva di assunzione: aggiungere il proprio CV ad una candidatura spontanea — anche fuori dalle posizioni esattamente in linea — ha più probabilità di esito positivo rispetto a un periodo di hiring freeze. Il processo tipico per un frontaliere assunto da ${employer} a ${city} prevede 3-5 step: screening del CV (1-2 settimane), primo colloquio HR telefonico o video (45-60 minuti), 1-2 colloqui tecnici con il futuro responsabile (90-120 minuti ciascuno), eventuale assessment psicometrico o caso pratico, offerta scritta. Tempi totali dalla candidatura all'offerta: 4-8 settimane per le PMI ticinesi, 6-12 settimane per le multinazionali con HR centralizzato. Conta poi 2-6 settimane per l'emissione del Permesso G una volta firmato il contratto. Per i ruoli regolamentati avvia in parallelo il riconoscimento del titolo italiano presso l’ente competente (Croce Rossa Svizzera per molte professioni sanitarie, CDPE per l’insegnamento, SEFRI per le altre di sua competenza): può richiedere mesi.`,
      `Cosa controllare nel contratto prima della firma. Quando ${employer} formula l'offerta scritta per una posizione a ${city}, leggi con attenzione cinque clausole che pesano sulla retribuzione effettiva e sulla mobilità futura: (1) Periodo di prova — in Svizzera può essere fino a 3 mesi con preavviso di 7 giorni; verifica la durata e le condizioni di disdetta. (2) Preavviso post-prova — di norma 1 mese il primo anno, poi 2-3 mesi: incide sulla velocità di un cambio lavoro. (3) Patto di non concorrenza — può vincolare fino a 3 anni in Svizzera (massimo 2 in Lombardia se applicabile); negozia geografia (Ticino o anche Lombardia confinante) e indennità di compensazione. (4) Clausola di telelavoro — deve esplicitare giorni/settimana e luogo (Italia o Svizzera) per non perdere lo status fiscale frontaliere. (5) Indennità di trasferta e rimborso pendolarismo — alcuni datori offrono CHF 100-200/mese di rimborso carburante o abbonamento ferroviario per il tragitto Como/Varese-${city}, altri no: chiedi esplicitamente in fase di trattativa, non solo al momento del rimborso spese. Tutte queste clausole sono normate dal Codice delle Obbligazioni svizzero (CO art. 319-362) e dal CCL di settore quando applicabile.`,
    ],
  },
  en: {
    sectionLabel: 'Companies hiring',
    breadcrumbHome: 'Home',
    h1Current: (c, reg) =>
      reg ? `Companies hiring in Ticino this week` : `Companies hiring in ${c} this week`,
    h1Archive: (c, w, y, reg) =>
      reg ? `Companies hiring in Ticino — Week ${w} ${y}` : `Companies hiring in ${c} — Week ${w} ${y}`,
    kickerCurrent: 'Weekly leaderboard',
    kickerArchive: 'Weekly archive',
    heroSummary: (place, c, j) =>
      `This week ${place} ${c} companies have ${j} active openings.`,
    heroSummaryNoDelta: (place, c, j) =>
      `${c} companies ${place} currently have ${j} active openings. Baseline data — weekly delta available starting next week.`,
    intro: (place) =>
      `Leaderboard refreshed every Monday morning ranking the companies with the most new openings posted ${place} over the last 7 days. Useful to see who is actually hiring right now, which roles are trending, and where to focus outreach before the competition. Data comes from the job sites we check: company career pages, ATS platforms, and public APIs.`,
    topCompaniesTitle: 'Top companies hiring',
    topCompaniesEmpty: 'No new openings detected in this area over the past 7 days.',
    newcomersTitle: 'New companies — first appearance',
    newcomersDesc:
      'Companies that had never posted openings in the previous weeks. Often an early signal of structured hiring — a good chance to apply with a targeted pitch before the competition picks up.',
    newcomersEmpty:
      'No new companies this week — every company listed has posted openings in previous weeks.',
    rolesTitle: 'Roles most in demand this week',
    rolesEmpty: 'Not enough active openings yet to build the role breakdown.',
    relatedLinksTitle: 'Related pages',
    relatedLinksCityHub: (place) => `All jobs ${place}`,
    relatedLinksEmployerBrand: (e) => `Employer page: ${e}`,
    jobsCountLabel: (n) => (n === 1 ? `${n} opening` : `${n} openings`),
    deltaPositive: (n) => `+${n} this week`,
    deltaZero: 'unchanged',
    coldStart: 'Baseline data — delta available starting next week',
    coldStartBanner: 'First week of data — from next week you will see the change for each company.',
    faqTitle: 'Frequently asked questions',
    faqHowOftenQ: 'How often is this leaderboard updated?',
    faqHowOftenA:
      'The leaderboard is regenerated automatically every Monday morning using data collected from the job sites we check.',
    faqDeltaQ: 'What does the "delta" next to each company name mean?',
    faqDeltaA:
      'It shows how many more openings were published this week compared to the previous count. A high delta means the company is actively hiring right now.',
    faqApplyQ: 'How do I apply to these companies?',
    faqApplyA:
      'Each company links to its active openings on our job board, where you can apply directly or open the company\'s official page.',
    archiveNoindexNote: 'Historical archive — kept for continuity, no longer updated.',
    updatedLabel: 'Updated',
    editorialBlock: (place) =>
      `The weekly list of companies hiring ${place} is useful for multiple profiles: Italian cross-border workers looking for their first role, workers already in Ticino aiming to switch positions, and Swiss residents evaluating more competitive offers. Tracking publication spikes helps spot employers actively growing their workforce — and therefore those most open to spontaneous applications even when there is no posting that perfectly matches the profile.`,
    methodologyBlock:
      'Methodology: every Monday morning at 06:00 UTC we automatically compare the list of active openings with the previous week\'s and compute a per-company delta. Companies with a positive delta move up the leaderboard. "New" companies are those never seen in the last 12 weekly lists. The role breakdown groups the first 3 words of the job title, with small tolerance for formatting variants.',
    companyCityH1Current: (e, c) => `Companies hiring — ${e} in ${c}, current week`,
    companyCityH1Archive: (e, c, w, y) =>
      `Companies hiring — ${e} in ${c}, week ${w} ${y}`,
    companyCityKicker: 'Company × city',
    companyCityHeroWithDelta: ({ employer, city, jobsCount, delta }) =>
      delta > 0
        ? `This week ${employer} has ${jobsCount} open positions in ${city} (+${delta} vs last week).`
        : delta < 0
        ? `This week ${employer} has ${jobsCount} open positions in ${city} (${delta} vs last week).`
        : `This week ${employer} has ${jobsCount} open positions in ${city} — unchanged vs last week.`,
    companyCityHeroNoDelta: ({ employer, city, jobsCount }) =>
      `This week ${employer} has ${jobsCount} open positions in ${city}. Baseline data — the weekly delta will appear from the next update.`,
    companyCityIntro: ({ employer, city, topRoles, avgSalary }) => {
      const rolesText =
        topRoles.length > 0
          ? `The most common roles ${employer} is hiring for in ${city} this week are: ${topRoles.slice(0, 3).join(', ')}.`
          : `The open positions span a range of profiles in ${city}, from operational roles (assistance, warehouse, maintenance) to specialist functions (administration, IT, accounting, project management) — open each listing to see the full job description, formal requirements (degree, years of experience, language skills), contract type (permanent, fixed-term, apprenticeship) and the official application channel managed directly by ${employer}.`;
      const salaryText =
        typeof avgSalary === 'number'
          ? ` The average gross salary quoted in this week's listings is about CHF ${avgSalary.toLocaleString('en-US')} per year — useful as a benchmark to evaluate any offer you receive.`
          : ` When ${employer} doesn't disclose salary bands in its listings, fall back on the cantonal Salarium 2024 survey (USTAT) for the matching sector + qualification + age cohort; for most Ticino profiles the annual median sits between CHF 60,000 and CHF 90,000 gross depending on experience and responsibility, with a 5-15 % premium for German-speakers and senior profiles with foreign experience.`;
      return `Up-to-date list of active ${employer} openings in ${city}, each linked to the individual listing on our job board. Refreshed weekly so you can see how the company's hiring plan evolves in the city and spot the roles that fit your profile before the competition. ${rolesText}${salaryText}`;
    },
    companyCityJobsHeading: (e, c) => `Open positions at ${e} in ${c} this week`,
    companyCityApplyCta: 'View posting',
    companyCityBrandHubLabel: (e) => `Employer page: ${e}`,
    companyCityParentHubLabel: (c) => `All companies hiring in ${c} this week`,
    companyCityCityHubLabel: (c) => `All jobs in ${c}`,
    companyCitySiblingLabel: (e, c) => `${e} in ${c}`,
    companyCityEditorial: ({ employer, city, jobsCount, topRoles }) => {
      const roles =
        topRoles.length > 0
          ? topRoles.slice(0, 3).join(', ')
          : 'operational and specialist roles';
      const lowVolumeNote =
        jobsCount <= 3
          ? ` Even with a small volume of openings (${jobsCount} this week), a structured employer like ${employer} typically reviews several applications per role in parallel: opening the company hub and applying quickly to listed positions makes the difference at the shortlist stage.`
          : '';
      const noRolesNote =
        topRoles.length === 0
          ? ` When roles aren’t yet classified in our data — common for employers with non-standard listing titles or small niche sectors — the job-board's text classifier completes the picture automatically within 7-14 days of the first observation.`
          : '';
      return `This weekly overview of ${employer} in ${city} is aimed at anyone evaluating the company as a potential employer: it shows at a glance how many positions are actually open today (${jobsCount}), which role families are most represented (${roles}), and how the hiring plan shifts from one week to the next. It's especially useful if you're targeting a spontaneous application: a rise in open positions often signals the company is growing its headcount and will take a closer look at profiles sent outside a specific posting.${lowVolumeNote}${noRolesNote} The page is regenerated automatically every Monday morning — the content reflects the state of the openings at generation time. To apply, open the individual listing and follow the company's instructions, or use the employer brand page (when available) for a full overview of benefits, locations and FAQ.`;
    },
    companyCityFaqWhyQ: (e) => `Why a dedicated page for ${e}?`,
    companyCityFaqWhyA: (e, c) =>
      `${e} is among the companies with the most active openings in ${c} this week: a dedicated page makes it easy to track the open positions in the city without filtering the job board manually, and to compare how the hiring plan evolves week after week.`,
    companyCityFaqHowApplyQ: 'How do I apply to these openings?',
    companyCityFaqHowApplyA: (e) =>
      `Every listing here links to the detail page on our job board, which in turn links to the official application channel managed by ${e}. We don't collect résumés — the application always happens on the company's website.`,
    companyCityFaqUpdateQ: 'How often is this page updated?',
    companyCityFaqUpdateA:
      'Every Monday morning the list of active openings is rebuilt automatically and updates the delta, ranking and editorial copy. Check back weekly to see how the hiring outlook shifts.',
    companyCityFaqTeleworkQ: (e) => `Does ${e} allow remote work for cross-border workers?`,
    companyCityFaqTeleworkA: (e, c) =>
      `The fiscal rule is clear: from 1 January 2024 a cross-border worker hired in ${c} can work remotely up to 25 % of their hours without losing their cross-border tax status (about 1 day per week out of 5). The operational rule at ${e} depends on the team's internal policy: it's a clause to clarify during the contract phase, before signing, because few Ticino employers will renegotiate it after the fact. For desk-based roles (IT, accounting, purchasing) one remote day per week is now standard; for operational roles (manufacturing, healthcare, warehouse) it is rarely granted. Also check the employer's location requirement: some companies require the home-office workstation to be in Italy, others accept only Switzerland for data-privacy reasons.`,
    companyCityFaqEquivalenceQ: 'Are my Italian qualifications valid for working in Ticino?',
    companyCityFaqEquivalenceA: (e) =>
      `For non-regulated roles (for example IT, marketing, sales, administration, logistics) the employer assesses the Italian qualification together with your CV. Regulated professions need recognition before you can practise, and the body depends on the job: the Swiss Red Cross (SRK) for many health professions, MEBEKO for doctors, dentists and pharmacists, EDK for teaching, SERI for the others under its remit. Published fees, checked in December 2026: SERI CHF 550; Red Cross from CHF 550 to CHF 1,000, plus CHF 130 for any registration; MEBEKO from CHF 800 to CHF 1,000. Start the procedure while you send your CV to ${e}, not after the offer: a refusal or a delay can derail the hire.`,
    companyCityMethodologyTitle: 'How this page is built',
    companyCityMethodology: ({ employer, city, jobsCount, delta, hasHistoricalDelta }) => {
      const deltaText = !hasHistoricalDelta
        ? `For this company the delta is not yet available (first observation week): you'll see the week-over-week change starting next generation.`
        : delta > 0
        ? `This week the delta is +${delta} openings vs the previous count — a signal of an active recruitment phase.`
        : delta < 0
        ? `This week the delta is ${delta} openings vs the previous count — the company may have closed some positions or completed long-running searches.`
        : `This week the delta is zero: same number of openings as the previous count, signalling a stable, non-urgent hiring plan.`;
      return `We aggregate ${employer}'s listings with automatic checks on company career pages, ATS platforms (Workday, SuccessFactors, SmartRecruiters, Greenhouse) and the public APIs of the main job boards active on the Ticino market. Every Monday morning at 06:00 UTC we compare today’s list with the previous week’s: the delta you see next to the openings count (${jobsCount} this week in ${city}) is the difference vs the prior seven days. ${deltaText} To build this page we filtered ${employer}'s active openings whose work location is ${city} or a neighbouring municipality within the typical commuter belt (Massagno, Paradiso, Pregassona, Vezia, Mendrisio for the Sottoceneri; Locarno, Ascona, Tenero for the Sopraceneri). Closed or filled openings drop out of the next update, so this list stays current without any manual intervention.`;
    },
    companyCityFrontalierTitle: (e, c) => `Working for ${e} in ${c} as a cross-border worker`,
    companyCityFrontalier: ({ employer, city, jobsCount }) => [
      `Permit and commute. To apply to one of the ${jobsCount} active positions at ${employer} in ${city} as a cross-border worker you need residence in an EU/EFTA state and a return home at least once a week: border zones no longer apply to EU/EFTA citizens. The G permit is requested by the employer at the cantonal migration office after the contract is signed: first issuance takes 2-6 weeks and lasts five years with a contract over a year, otherwise for the contract term. From Como the commute to ${city} typically goes through the Brogeda crossing (A2 motorway) or Chiasso-strada, with 25-50 minutes at peak times depending on the queue. From Varese or Luino, the Stabio or Gaggiolo crossings offer alternatives. Check the live border-wait map before sizing the arrival time for an interview or your first day on site.`,
      `Net salary and what to read in the listings. ${employer} posts compensation as gross annual figures: for a cross-border worker hired in ${city} on or after 1 January 2024, the real take-home depends on the Italy-Switzerland fiscal agreement (Swiss withholding up to 80 % of the ordinary tax and an Italian credit limited to the proportional IRPEF share), social charges (AVS-AI-IPG 5.3 %, unemployment 1.1 % up to CHF 148,200/year, LPP rising from 7 % at 25 to 18 % over 55) and the cantonal tax regime. The typical gross-to-net gap is 18-28 %. Benchmark the average salary across these ${jobsCount} listings against your current Italian payslip, run the actual net figure in the <a href="/en/calculate-salary/">salary simulator</a>, and factor in commute costs (fuel, vehicle wear, time lost at the border) for an honest comparison.`,
      `Benefits, remote work and career outlook. Beyond the gross salary, always evaluate non-cash benefits when ${employer} invites you to interview in ${city}: pension (LPP) contribution above the legal minimum (8-12 % of gross is the benchmark for skilled roles), 13th and 14th-month payments, annual bonus tied to targets (5-15 % of gross), holiday entitlement beyond the legal 4-week minimum (competitive employers offer 5-6 weeks), continuous training (CHF 1,500-3,500/year budget for senior roles), supplementary LCA health insurance and remote-work flexibility. The latter is critical for cross-border workers: since 1 January 2024 you can work remotely up to 25 % of the time without losing fiscal status, but the employer must explicitly include it in the contract. For ${employer} in ${city} this potentially means one remote day per week — a real saving on fuel, travel time and vehicle wear that changes the cost-benefit math of commuting. Confirm the actual policy during contract negotiation, not after signing.`,
      `Speculative applications and selection-process timing. When this list shows ${jobsCount} open positions at ${employer} in ${city}, that's a signal the company is actively hiring: adding your CV through a speculative application — even outside an exactly aligned opening — has a much better hit rate than during a hiring freeze. The typical process for a cross-border worker hired by ${employer} in ${city} runs 3-5 steps: CV screening (1-2 weeks), first HR phone or video interview (45-60 minutes), 1-2 technical interviews with the future manager (90-120 minutes each), optional psychometric assessment or take-home case, written offer. Total time from application to offer: 4-8 weeks for Ticino SMEs, 6-12 weeks for multinationals with centralised HR. Add 2-6 weeks for G permit issuance once the contract is signed. For regulated roles start the recognition of your Italian title with the competent body in parallel (Swiss Red Cross for many health professions, EDK for teaching, SERI for the others under its remit): it can take months.`,
      `Contract clauses to verify before signing. When ${employer} produces the written offer for a position in ${city}, read five clauses carefully — they affect take-home pay and future mobility: (1) Probation period — Switzerland allows up to 3 months with 7 days' notice; check the duration and termination conditions. (2) Notice period after probation — typically 1 month in the first year, then 2-3 months: this affects how fast you can change jobs later. (3) Non-compete clause — can bind for up to 3 years in Switzerland (max 2 in Lombardy if applicable); negotiate the geographic scope (Ticino only, or also bordering Lombardy) and the compensation owed. (4) Telework clause — must explicitly state days per week and location (Italy or Switzerland) so you don't lose cross-border tax status. (5) Travel allowance and commute reimbursement — some employers offer CHF 100-200/month towards fuel or rail subscription for the Como/Varese-${city} commute, others don't: ask explicitly during salary negotiation, not later when filing expenses. All these clauses are governed by the Swiss Code of Obligations (CO arts. 319-362) and the sector-specific collective agreement (CCL) when applicable.`,
    ],
  },
  de: {
    sectionLabel: 'Unternehmen mit offenen Stellen',
    breadcrumbHome: 'Startseite',
    h1Current: (c, reg) =>
      reg ? `Unternehmen, die diese Woche im Tessin einstellen` : `Unternehmen, die diese Woche in ${c} einstellen`,
    h1Archive: (c, w, y, reg) =>
      reg ? `Unternehmen, die im Tessin eingestellt haben — Woche ${w} ${y}` : `Unternehmen, die in ${c} eingestellt haben — Woche ${w} ${y}`,
    kickerCurrent: 'Wöchentliche Rangliste',
    kickerArchive: 'Wöchentliches Archiv',
    heroSummary: (place, c, j) =>
      `Diese Woche haben ${place} ${c} Unternehmen ${j} aktive offene Stellen.`,
    heroSummaryNoDelta: (place, c, j) =>
      `Aktuell haben ${place} ${c} Unternehmen ${j} aktive Stellen. Basisdaten — die Wochenveränderung ist ab nächster Woche verfügbar.`,
    intro: (place) =>
      `Rangliste, jeden Montagmorgen aktualisiert, der Unternehmen mit den meisten neuen Stellen ${place} in den letzten 7 Tagen. Hilfreich, um zu sehen, wer jetzt wirklich einstellt, welche Rollen im Trend liegen und wo sich eine Initiativbewerbung vor der Konkurrenz lohnt. Die Daten stammen aus den Stellenportalen, die wir prüfen: Karriereseiten, ATS-Plattformen und öffentliche APIs.`,
    topCompaniesTitle: 'Top-Unternehmen mit offenen Stellen',
    topCompaniesEmpty:
      'In den letzten 7 Tagen wurden in diesem Gebiet keine neuen Stellen entdeckt.',
    newcomersTitle: 'Neue Unternehmen — erste Erwähnung',
    newcomersDesc:
      'Unternehmen, die in den Vorwochen nie Stellen ausgeschrieben hatten. Oft ein frühes Zeichen für strukturierte Einstellungen — eine gute Chance, sich vor der Konkurrenz gezielt zu bewerben.',
    newcomersEmpty:
      'Diese Woche keine neuen Unternehmen — alle aufgeführten Firmen haben bereits in Vorwochen Stellen ausgeschrieben.',
    rolesTitle: 'Gefragteste Rollen diese Woche',
    rolesEmpty: 'Noch nicht genügend aktive Stellen, um die Rollenaufteilung zu erstellen.',
    relatedLinksTitle: 'Verwandte Seiten',
    relatedLinksCityHub: (place) => `Alle Stellen ${place}`,
    relatedLinksEmployerBrand: (e) => `Arbeitgeberseite: ${e}`,
    jobsCountLabel: (n) => (n === 1 ? `${n} Stelle` : `${n} Stellen`),
    deltaPositive: (n) => `+${n} diese Woche`,
    deltaZero: 'unverändert',
    coldStart: 'Basisdaten — Wochenveränderung ab nächster Woche verfügbar',
    coldStartBanner: 'Erste Datenwoche — ab nächster Woche sehen Sie die Veränderung für jedes Unternehmen.',
    faqTitle: 'Häufige Fragen',
    faqHowOftenQ: 'Wie oft wird diese Rangliste aktualisiert?',
    faqHowOftenA:
      'Die Rangliste wird automatisch jeden Montagmorgen mit den Daten der von uns geprüften Stellenportale neu erstellt.',
    faqDeltaQ: 'Was bedeutet die "Veränderung" neben dem Firmennamen?',
    faqDeltaA:
      'Sie zeigt, wie viele Stellen diese Woche gegenüber der vorherigen Erhebung mehr ausgeschrieben wurden. Eine hohe Veränderung bedeutet, dass das Unternehmen aktuell aktiv einstellt.',
    faqApplyQ: 'Wie bewerbe ich mich bei diesen Unternehmen?',
    faqApplyA:
      'Jedes Unternehmen verlinkt auf seine aktiven Stellen auf unserem Job-Board, wo Sie sich direkt bewerben oder die offizielle Firmenseite öffnen können.',
    archiveNoindexNote: 'Historisches Archiv — zur Kontinuität aufbewahrt, nicht mehr aktualisiert.',
    updatedLabel: 'Aktualisiert',
    editorialBlock: (place) =>
      `Die wöchentliche Aufnahme der Unternehmen, die ${place} einstellen, ist für mehrere Zielgruppen nützlich: italienische Grenzgänger auf Jobsuche, Personen mit Arbeitsplatz im Tessin, die wechseln möchten, und Schweizer Einheimische, die attraktivere Angebote prüfen. Publikationsspitzen helfen dabei, Arbeitgeber zu erkennen, die gerade ihre Belegschaft ausbauen — und daher offener für Initiativbewerbungen sind, auch wenn aktuell keine exakt passende Stelle ausgeschrieben ist.`,
    methodologyBlock:
      'Methodik: Jeden Montagmorgen um 06:00 UTC vergleichen wir automatisch die Liste der aktiven Stellen mit jener der Vorwoche und berechnen eine firmenspezifische Veränderung. Unternehmen mit positiver Veränderung steigen in der Rangliste. "Neue" Unternehmen sind solche, die in den letzten 12 Wochenlisten nie vorkamen. Die Rollenaufteilung gruppiert die ersten drei Wörter des Stellentitels mit geringer Toleranz für Formatvarianten.',
    companyCityH1Current: (e, c) =>
      `Unternehmen mit offenen Stellen — ${e} in ${c}, aktuelle Woche`,
    companyCityH1Archive: (e, c, w, y) =>
      `Unternehmen mit offenen Stellen — ${e} in ${c}, Woche ${w} ${y}`,
    companyCityKicker: 'Unternehmen × Stadt',
    companyCityHeroWithDelta: ({ employer, city, jobsCount, delta }) =>
      delta > 0
        ? `Diese Woche hat ${employer} ${jobsCount} offene Stellen in ${city} (+${delta} gegenüber letzter Woche).`
        : delta < 0
        ? `Diese Woche hat ${employer} ${jobsCount} offene Stellen in ${city} (${delta} gegenüber letzter Woche).`
        : `Diese Woche hat ${employer} ${jobsCount} offene Stellen in ${city} — unverändert gegenüber letzter Woche.`,
    companyCityHeroNoDelta: ({ employer, city, jobsCount }) =>
      `Diese Woche hat ${employer} ${jobsCount} offene Stellen in ${city}. Basisdaten — die Wochenveränderung ist ab der nächsten Erhebung verfügbar.`,
    companyCityIntro: ({ employer, city, topRoles, avgSalary }) => {
      const rolesText =
        topRoles.length > 0
          ? `Die häufigsten Rollen, für die ${employer} in ${city} diese Woche sucht: ${topRoles.slice(0, 3).join(', ')}.`
          : `Die offenen Stellen decken eine Bandbreite an Profilen in ${city} ab — von operativen Funktionen (Assistenz, Lager, Wartung) bis zu Fachpositionen (Administration, IT, Buchhaltung, Projektmanagement). Öffnen Sie jede Ausschreibung für die vollständige Stellenbeschreibung, formale Anforderungen (Abschluss, Berufserfahrung, Sprachkenntnisse), Vertragsart (unbefristet, befristet, Lehre) und den offiziellen Bewerbungskanal von ${employer}.`;
      const salaryText =
        typeof avgSalary === 'number'
          ? ` Das durchschnittliche Bruttogehalt in den Ausschreibungen dieser Woche liegt bei rund CHF ${avgSalary.toLocaleString('de-CH')} pro Jahr — nützlich als Orientierung, um ein Angebot einzuordnen.`
          : ` Wenn ${employer} keine Lohnbänder in seinen Ausschreibungen veröffentlicht, orientieren Sie sich an der kantonalen Salarium-2024-Erhebung (USTAT) für die Kombination Branche + Qualifikation + Altersgruppe; für die meisten Tessiner Profile liegt der Jahresmedian je nach Erfahrung und Verantwortung zwischen CHF 60'000 und CHF 90'000 brutto, mit einem Aufschlag von 5-15 % für Deutschsprachige und Senior-Profile mit Auslandserfahrung.`;
      return `Aktuelle Liste der offenen Stellen bei ${employer} in ${city} mit direktem Link zu jeder Ausschreibung auf unserem Job-Board. Wöchentlich aktualisiert, damit Sie nachvollziehen können, wie sich der Personalplan des Unternehmens in der Stadt entwickelt und Rollen finden, die zu Ihrem Profil passen, bevor die Konkurrenz zuschlägt. ${rolesText}${salaryText}`;
    },
    companyCityJobsHeading: (e, c) =>
      `Offene Stellen bei ${e} in ${c} diese Woche`,
    companyCityApplyCta: 'Stelle ansehen',
    companyCityBrandHubLabel: (e) => `Arbeitgeberseite: ${e}`,
    companyCityParentHubLabel: (c) =>
      `Alle Unternehmen mit offenen Stellen in ${c} diese Woche`,
    companyCityCityHubLabel: (c) => `Alle Stellen in ${c}`,
    companyCitySiblingLabel: (e, c) => `${e} in ${c}`,
    companyCityEditorial: ({ employer, city, jobsCount, topRoles }) => {
      const roles =
        topRoles.length > 0
          ? topRoles.slice(0, 3).join(', ')
          : 'operative und Fachrollen';
      const lowVolumeNote =
        jobsCount <= 3
          ? ` Auch bei einem geringen Stellenvolumen (${jobsCount} diese Woche) prüft ein strukturiertes Unternehmen wie ${employer} typischerweise mehrere Bewerbungen pro Position parallel: Wer den Firmen-Hub öffnet und sich rasch auf die gelisteten Stellen bewirbt, gewinnt im Shortlist-Schritt.`
          : '';
      const noRolesNote =
        topRoles.length === 0
          ? ` Wenn die Rollen in unseren Daten noch nicht klassifiziert sind — was bei Arbeitgebern mit unkonventionellen Stellentiteln oder kleinen Nischenbranchen vorkommt — schliesst der Textklassifikator des Job-Boards die Lücke automatisch innerhalb von 7-14 Tagen nach der ersten Beobachtung.`
          : '';
      return `Die wöchentliche Übersicht zu ${employer} in ${city} richtet sich an alle, die das Unternehmen als möglichen Arbeitgeber prüfen: Sie sehen auf einen Blick, wie viele Stellen aktuell offen sind (${jobsCount}), welche Rollenfamilien am stärksten vertreten sind (${roles}) und wie sich der Personalplan von Woche zu Woche verändert. Besonders hilfreich ist das für Initiativbewerbungen: Steigt die Zahl der Ausschreibungen, wächst meist der Personalbestand — und die Firma prüft Profile, die außerhalb einer konkreten Ausschreibung eingehen, genauer.${lowVolumeNote}${noRolesNote} Die Seite wird jeden Montagmorgen automatisch neu erstellt; der Inhalt spiegelt den Stand der Stellen zum Zeitpunkt der Erzeugung wider. Für eine Bewerbung die jeweilige Ausschreibung öffnen und den Anweisungen des Unternehmens folgen — oder die Arbeitgeberseite (sofern verfügbar) für einen Überblick zu Benefits, Standorten und FAQ nutzen.`;
    },
    companyCityFaqWhyQ: (e) => `Warum eine eigene Seite für ${e}?`,
    companyCityFaqWhyA: (e, c) =>
      `${e} zählt zu den Unternehmen mit den meisten offenen Stellen in ${c} diese Woche: Eine eigene Seite erlaubt es, die offenen Positionen in der Stadt ohne manuelles Filtern des Job-Boards zu verfolgen und den Personalplan Woche für Woche zu vergleichen.`,
    companyCityFaqHowApplyQ: 'Wie bewerbe ich mich auf diese Stellen?',
    companyCityFaqHowApplyA: (e) =>
      `Jede Ausschreibung verlinkt auf die Detailseite auf unserem Job-Board, die wiederum auf den offiziellen Bewerbungskanal von ${e} führt. Wir sammeln keine Lebensläufe — die Bewerbung läuft immer über die Unternehmenswebsite.`,
    companyCityFaqUpdateQ: 'Wie oft wird diese Seite aktualisiert?',
    companyCityFaqUpdateA:
      'Jeden Montagmorgen wird die Liste der offenen Stellen automatisch neu erstellt, samt Veränderung, Rangliste und redaktionellen Text. Schauen Sie wöchentlich vorbei, um die Entwicklung zu verfolgen.',
    companyCityFaqTeleworkQ: (e) => `Erlaubt ${e} Telearbeit für Grenzgänger?`,
    companyCityFaqTeleworkA: (e, c) =>
      `Die steuerliche Regelung ist eindeutig: Seit dem 1. Januar 2024 darf ein in ${c} angestellter Grenzgänger bis zu 25 % der Arbeitszeit von zu Hause aus arbeiten, ohne den Grenzgängerstatus zu verlieren (rund ein Tag pro Woche bei Vollzeit). Die operative Regelung bei ${e} hängt jedoch von der internen Team-Policy ab: Diese Klausel ist vor Vertragsunterzeichnung zu klären, da nur wenige Tessiner Arbeitgeber bereit sind, sie nachträglich neu zu verhandeln. Für Bürorollen (IT, Buchhaltung, Einkauf) ist Homeoffice 1 Tag pro Woche heute Standard; für operative Rollen (Produktion, Pflege, Lager) wird es selten gewährt. Prüfen Sie zudem die Standortvorgabe des Arbeitgebers: Manche Unternehmen verlangen, dass der Homeoffice-Arbeitsplatz in Italien liegt, andere lassen ihn aus Datenschutzgründen nur in der Schweiz zu.`,
    companyCityFaqEquivalenceQ: 'Sind meine italienischen Abschlüsse für eine Tätigkeit im Tessin gültig?',
    companyCityFaqEquivalenceA: (e) =>
      `Bei nicht reglementierten Funktionen (etwa IT, Marketing, Vertrieb, Verwaltung, Logistik) beurteilt der Arbeitgeber den italienischen Abschluss zusammen mit dem Lebenslauf. Reglementierte Berufe brauchen vor der Ausübung eine Anerkennung, und die Stelle hängt vom Beruf ab: Schweizerisches Rotes Kreuz (SRK) für viele Gesundheitsberufe, MEBEKO für Ärzte, Zahnärzte und Apotheker, EDK für Lehrberufe, SBFI für die übrigen in seiner Zuständigkeit. Veröffentlichte Gebühren, Stand Dezember 2026: SBFI CHF 550; SRK CHF 550 bis CHF 1.000, plus CHF 130 für eine allfällige Registrierung; MEBEKO CHF 800 bis CHF 1.000. Starten Sie das Verfahren parallel zur Bewerbung bei ${e}, nicht erst nach der Offerte: Eine Ablehnung oder Verzögerung kann die Anstellung gefährden.`,
    companyCityMethodologyTitle: 'Wie diese Seite aufgebaut ist',
    companyCityMethodology: ({ employer, city, jobsCount, delta, hasHistoricalDelta }) => {
      const deltaText = !hasHistoricalDelta
        ? `Für dieses Unternehmen ist die Veränderung noch nicht verfügbar (erste Beobachtungswoche): Die Veränderung Woche zu Woche sehen Sie ab der nächsten Generierung.`
        : delta > 0
        ? `Diese Woche beträgt die Veränderung +${delta} Stellen gegenüber der vorherigen Erhebung — ein Signal für eine aktive Rekrutierungsphase.`
        : delta < 0
        ? `Diese Woche beträgt die Veränderung ${delta} Stellen gegenüber der vorherigen Erhebung — das Unternehmen hat möglicherweise einige Stellen geschlossen oder lange laufende Suchen abgeschlossen.`
        : `Diese Woche beträgt die Veränderung null: gleiche Anzahl offener Stellen wie in der vorherigen Erhebung, ein Zeichen für einen stabilen, nicht eiligen Personalplan.`;
      return `Wir aggregieren die Stellen von ${employer} mit automatischen Abfragen von Karriereseiten, ATS-Plattformen (Workday, SuccessFactors, SmartRecruiters, Greenhouse) und den öffentlichen APIs der wichtigsten im Tessiner Markt aktiven Job-Portale. Jeden Montagmorgen um 06:00 UTC vergleichen wir die Liste des Tages mit jener der Vorwoche: Die Veränderung neben der Stellenanzahl (${jobsCount} diese Woche in ${city}) ist die Differenz zu den vorangegangenen sieben Tagen. ${deltaText} Für diese Seite haben wir die aktiven Stellen von ${employer} gefiltert, deren Arbeitsort ${city} oder eine Nachbargemeinde im typischen Pendlereinzugsgebiet ist (Massagno, Paradiso, Pregassona, Vezia, Mendrisio im Sottoceneri; Locarno, Ascona, Tenero im Sopraceneri). Geschlossene oder besetzte Stellen verschwinden in der nächsten Erhebung, sodass diese Liste ohne manuellen Eingriff stets aktuell bleibt.`;
    },
    companyCityFrontalierTitle: (e, c) => `Als Grenzgänger für ${e} in ${c} arbeiten`,
    companyCityFrontalier: ({ employer, city, jobsCount }) => [
      `Bewilligung und Pendelweg. Um sich auf eine der ${jobsCount} aktiven Stellen bei ${employer} in ${city} als Grenzgänger zu bewerben, brauchen Sie einen Wohnsitz in einem EU/EFTA-Staat und müssen mindestens einmal pro Woche heimkehren: Für EU/EFTA-Bürger gelten keine Grenzzonen mehr. Die G-Bewilligung wird vom Arbeitgeber nach Vertragsunterzeichnung beim kantonalen Migrationsamt beantragt: die erste Ausstellung dauert 2-6 Wochen und gilt fünf Jahre bei einem Vertrag über einem Jahr, sonst für die Vertragsdauer. Von Como führt der Weg nach ${city} typischerweise über den Grenzübergang Brogeda (Autobahn A2) oder Chiasso-Strasse, mit 25-50 Minuten in Stosszeiten je nach Wartezeit. Von Varese oder Luino bieten Stabio oder Gaggiolo Alternativen. Prüfen Sie die Live-Wartezeitenkarte, bevor Sie die Ankunftszeit für ein Vorstellungsgespräch oder den ersten Arbeitstag berechnen.`,
      `Nettolohn und worauf in den Inseraten zu achten ist. ${employer} gibt Löhne als Bruttojahresgehalt an: Für einen ab dem 1. Januar 2024 in ${city} angestellten Grenzgänger hängt der reale Nettolohn vom neuen Steuerabkommen Italien-Schweiz (Schweizer Quellensteuer bis 80 % der ordentlichen Steuer und italienische Anrechnung bis zum proportionalen IRPEF-Anteil), den Sozialabgaben (AHV-IV-EO 5,3 %, ALV 1,1 % bis CHF 148'200/Jahr, BVG variabel von 7 % mit 25 Jahren bis 18 % über 55) und der kantonalen Steuerregelung ab. Der typische Brutto-Netto-Abstand beträgt 18-28 %. Vergleichen Sie den Durchschnittslohn dieser ${jobsCount} Inserate mit Ihrer aktuellen italienischen Lohnabrechnung, berechnen Sie den exakten Nettowert im <a href="/de/gehalt-berechnen/">Lohnsimulator</a> und beziehen Sie auch die Pendelkosten (Treibstoff, Fahrzeugverschleiss, Zeitverlust an der Grenze) für einen ehrlichen Vergleich mit ein.`,
      `Zusatzleistungen, Telearbeit und Karriereperspektiven. Über das Bruttogehalt hinaus prüfen Sie bei einer Einladung von ${employer} zum Vorstellungsgespräch in ${city} stets die nicht monetären Leistungen: BVG-Beitrag über dem gesetzlichen Minimum (8-12 % des Brutto sind der Benchmark für qualifizierte Rollen), 13. und 14. Monatslohn, an Zielvereinbarungen gekoppelter Bonus (5-15 % des Brutto), Ferienanspruch über den gesetzlichen 4 Wochen (kompetitive Arbeitgeber bieten 5-6 Wochen), Weiterbildung (CHF 1'500-3'500/Jahr für Senior-Rollen), ergänzende LCA-Krankenversicherung und Telearbeit-Flexibilität. Letzteres ist für Grenzgänger entscheidend: seit dem 1. Januar 2024 dürfen Sie bis zu 25 % der Zeit im Homeoffice arbeiten, ohne den Steuerstatus zu verlieren — der Arbeitgeber muss dies aber im Vertrag explizit regeln. Für ${employer} in ${city} bedeutet das potenziell einen Homeoffice-Tag pro Woche — eine reale Ersparnis bei Treibstoff, Reisezeit und Fahrzeugverschleiss, die die Kosten-Nutzen-Rechnung des Pendelns verändert. Bestätigen Sie die konkrete Regelung in der Vertragsverhandlung, nicht erst nach der Unterzeichnung.`,
      `Initiativbewerbung und Zeitablauf des Auswahlverfahrens. Wenn diese Übersicht ${jobsCount} offene Stellen bei ${employer} in ${city} zeigt, ist das ein Signal, dass das Unternehmen aktiv einstellt: das Hinzufügen Ihres Lebenslaufs als Initiativbewerbung — auch ausserhalb einer exakt passenden Stelle — hat deutlich bessere Chancen als in Phasen eines Einstellungsstopps. Der typische Ablauf für einen bei ${employer} in ${city} angestellten Grenzgänger umfasst 3-5 Schritte: CV-Screening (1-2 Wochen), erstes HR-Telefon- oder Videogespräch (45-60 Minuten), 1-2 Fachgespräche mit dem zukünftigen Vorgesetzten (je 90-120 Minuten), optionaler psychometrischer Test oder Case Study, schriftliches Angebot. Gesamtdauer von der Bewerbung bis zum Angebot: 4-8 Wochen bei Tessiner KMU, 6-12 Wochen bei Multinationals mit zentralisierter HR. Plus 2-6 Wochen für die Ausstellung der G-Bewilligung nach Vertragsunterzeichnung. Für regulierte Rollen starten Sie parallel die Anerkennung Ihres italienischen Titels bei der zuständigen Stelle (SRK für viele Gesundheitsberufe, EDK für Lehrberufe, SBFI für die übrigen in seiner Zuständigkeit): Das kann Monate dauern.`,
      `Vertragsklauseln, die vor Unterzeichnung zu prüfen sind. Wenn ${employer} das schriftliche Angebot für eine Stelle in ${city} formuliert, lesen Sie fünf Klauseln aufmerksam — sie wirken sich auf das Nettoeinkommen und die spätere Mobilität aus: (1) Probezeit — in der Schweiz bis zu 3 Monate mit 7 Tagen Kündigungsfrist; prüfen Sie Dauer und Beendigungsbedingungen. (2) Kündigungsfrist nach Probezeit — in der Regel 1 Monat im ersten Jahr, danach 2-3 Monate: bestimmt, wie schnell ein Stellenwechsel möglich ist. (3) Konkurrenzverbot — in der Schweiz bis zu 3 Jahre möglich (in Lombardei höchstens 2, falls anwendbar); verhandeln Sie geografischen Geltungsbereich (nur Tessin oder auch grenznahe Lombardei) und Karenzentschädigung. (4) Telearbeitsklausel — muss Tage/Woche und Standort (Italien oder Schweiz) ausdrücklich nennen, sonst geht der Grenzgängerstatus verloren. (5) Spesenpauschale und Pendelkostenerstattung — manche Arbeitgeber zahlen CHF 100-200/Monat für Treibstoff oder ein Bahnabonnement auf der Strecke Como/Varese-${city}, andere nicht: Fragen Sie ausdrücklich in der Lohnverhandlung, nicht erst bei der Spesenabrechnung. All diese Klauseln werden durch das schweizerische Obligationenrecht (OR Art. 319-362) und den massgeblichen Branchen-GAV (sofern anwendbar) geregelt.`,
    ],
  },
  fr: {
    sectionLabel: 'Entreprises qui recrutent',
    breadcrumbHome: 'Accueil',
    h1Current: (c, reg) =>
      reg ? `Entreprises qui recrutent au Tessin cette semaine` : `Entreprises qui recrutent à ${c} cette semaine`,
    h1Archive: (c, w, y, reg) =>
      reg ? `Entreprises qui recrutaient au Tessin — Semaine ${w} ${y}` : `Entreprises qui recrutaient à ${c} — Semaine ${w} ${y}`,
    kickerCurrent: 'Classement hebdomadaire',
    kickerArchive: 'Archive hebdomadaire',
    heroSummary: (place, c, j) =>
      `Cette semaine ${place}, ${c} entreprises ont ${j} offres actives.`,
    heroSummaryNoDelta: (place, c, j) =>
      `Actuellement ${place}, ${c} entreprises ont ${j} offres actives. Données initiales — la variation hebdomadaire sera disponible dès la semaine prochaine.`,
    intro: (place) =>
      `Classement mis à jour chaque lundi matin des entreprises ayant publié le plus de nouvelles offres ${place} ces 7 derniers jours. Utile pour identifier qui recrute vraiment maintenant, quels rôles sont en hausse et où concentrer ses candidatures spontanées avant la concurrence. Les données sont tirées des sites d\'offres d\'emploi que nous consultons : pages carrière, plateformes ATS et API publiques.`,
    topCompaniesTitle: 'Meilleures entreprises qui recrutent',
    topCompaniesEmpty: 'Aucune nouvelle offre détectée dans cette zone ces 7 derniers jours.',
    newcomersTitle: 'Nouvelles entreprises — première apparition',
    newcomersDesc:
      'Entreprises qui n\'avaient jamais publié d\'offres les semaines précédentes. Souvent un signal précoce d\'embauches structurées — une bonne occasion de postuler avec une candidature ciblée avant la concurrence.',
    newcomersEmpty:
      'Aucune nouvelle entreprise cette semaine — toutes celles listées ont déjà publié des offres auparavant.',
    rolesTitle: 'Rôles les plus demandés cette semaine',
    rolesEmpty: 'Pas encore assez d\'offres actives pour construire la répartition par rôle.',
    relatedLinksTitle: 'Pages liées',
    relatedLinksCityHub: (place) => `Toutes les offres ${place}`,
    relatedLinksEmployerBrand: (e) => `Page employeur : ${e}`,
    jobsCountLabel: (n) => (n === 1 ? `${n} offre` : `${n} offres`),
    deltaPositive: (n) => `+${n} cette semaine`,
    deltaZero: 'inchangé',
    coldStart: 'Données initiales — variation disponible dès la semaine prochaine',
    coldStartBanner: 'Première semaine de données — dès la semaine prochaine vous verrez la variation pour chaque entreprise.',
    faqTitle: 'Questions fréquentes',
    faqHowOftenQ: 'À quelle fréquence ce classement est-il mis à jour ?',
    faqHowOftenA:
      'Le classement est régénéré automatiquement chaque lundi matin à partir des données des sites d\'offres d\'emploi que nous consultons.',
    faqDeltaQ: 'Que signifie la "variation" à côté du nom de l\'entreprise ?',
    faqDeltaA:
      'Elle indique combien d\'offres supplémentaires ont été publiées cette semaine par rapport au relevé précédent. Une variation élevée signifie que l\'entreprise recrute activement en ce moment.',
    faqApplyQ: 'Comment postuler à ces entreprises ?',
    faqApplyA:
      'Chaque entreprise renvoie vers ses offres actives sur notre tableau, où vous pouvez postuler directement ou ouvrir le site officiel de l\'entreprise.',
    archiveNoindexNote: 'Archive historique — conservée pour continuité, non mise à jour.',
    updatedLabel: 'Mis à jour',
    editorialBlock: (place) =>
      `L\'image hebdomadaire des entreprises qui recrutent ${place} est utile à plusieurs profils : frontaliers italiens en recherche de premier poste, personnes déjà installées au Tessin souhaitant changer de poste, et résidents suisses évaluant des offres plus compétitives. Surveiller les pics de publication aide à repérer les employeurs qui étoffent leurs équipes — et donc ceux qui sont les plus ouverts aux candidatures spontanées même lorsqu\'aucun poste ne correspond exactement au profil.`,
    methodologyBlock:
      'Méthodologie : chaque lundi matin à 06:00 UTC, nous comparons automatiquement la liste des offres actives avec celle de la semaine précédente et calculons une variation par entreprise. Les entreprises avec une variation positive montent dans le classement. Les "nouvelles" entreprises sont celles jamais observées dans les 12 derniers relevés hebdomadaires. La répartition par rôle regroupe les trois premiers mots du titre de l\'offre, avec une petite tolérance aux variantes de formatage.',
    companyCityH1Current: (e, c) =>
      `Entreprises qui recrutent — ${e} à ${c}, semaine courante`,
    companyCityH1Archive: (e, c, w, y) =>
      `Entreprises qui recrutaient — ${e} à ${c}, semaine ${w} ${y}`,
    companyCityKicker: 'Entreprise × ville',
    companyCityHeroWithDelta: ({ employer, city, jobsCount, delta }) =>
      delta > 0
        ? `Cette semaine ${employer} a ${jobsCount} offres ouvertes à ${city} (+${delta} par rapport à la semaine dernière).`
        : delta < 0
        ? `Cette semaine ${employer} a ${jobsCount} offres ouvertes à ${city} (${delta} par rapport à la semaine dernière).`
        : `Cette semaine ${employer} a ${jobsCount} offres ouvertes à ${city} — inchangé par rapport à la semaine dernière.`,
    companyCityHeroNoDelta: ({ employer, city, jobsCount }) =>
      `Cette semaine ${employer} a ${jobsCount} offres ouvertes à ${city}. Données initiales — la variation hebdomadaire apparaîtra dès le prochain relevé.`,
    companyCityIntro: ({ employer, city, topRoles, avgSalary }) => {
      const rolesText =
        topRoles.length > 0
          ? `Les rôles les plus recherchés par ${employer} à ${city} cette semaine : ${topRoles.slice(0, 3).join(', ')}.`
          : `Les postes ouverts couvrent plusieurs profils à ${city}, du soutien opérationnel (assistance, magasin, maintenance) aux fonctions spécialisées (administration, IT, comptabilité, gestion de projets) — ouvrez chaque annonce pour voir le descriptif complet, les exigences formelles (diplôme, années d'expérience, compétences linguistiques), le type de contrat (CDI, CDD, apprentissage) et le canal de candidature officiel géré directement par ${employer}.`;
      const salaryText =
        typeof avgSalary === 'number'
          ? ` Le salaire brut moyen affiché dans les offres de cette semaine est d'environ CHF ${avgSalary.toLocaleString('fr-CH')} par an — un repère utile pour évaluer une proposition.`
          : ` Quand ${employer} ne publie pas les fourchettes salariales dans ses offres, appuyez-vous sur l'enquête cantonale Salarium 2024 (USTAT) pour la combinaison secteur + qualification + cohorte d'âge ; pour la plupart des profils tessinois, la médiane annuelle se situe entre CHF 60'000 et CHF 90'000 bruts selon l'expérience et la responsabilité, avec une prime de 5-15 % pour les germanophones et les profils seniors avec expérience à l'étranger.`;
      return `Liste à jour des offres actives de ${employer} à ${city}, avec un lien direct vers chaque annonce sur notre tableau d'offres. Actualisée chaque semaine pour suivre l'évolution du plan de recrutement de l'entreprise dans la ville et repérer les rôles qui correspondent à votre profil avant la concurrence. ${rolesText}${salaryText}`;
    },
    companyCityJobsHeading: (e, c) =>
      `Offres ouvertes chez ${e} à ${c} cette semaine`,
    companyCityApplyCta: 'Voir l\'offre',
    companyCityBrandHubLabel: (e) => `Page employeur : ${e}`,
    companyCityParentHubLabel: (c) =>
      `Toutes les entreprises qui recrutent à ${c} cette semaine`,
    companyCityCityHubLabel: (c) => `Toutes les offres à ${c}`,
    companyCitySiblingLabel: (e, c) => `${e} à ${c}`,
    companyCityEditorial: ({ employer, city, jobsCount, topRoles }) => {
      const roles =
        topRoles.length > 0
          ? topRoles.slice(0, 3).join(', ')
          : 'rôles opérationnels et spécialisés';
      const lowVolumeNote =
        jobsCount <= 3
          ? ` Même avec un volume d'offres limité (${jobsCount} cette semaine), un employeur structuré comme ${employer} examine généralement plusieurs candidatures par poste en parallèle : ouvrir la fiche entreprise et postuler rapidement aux postes listés fait la différence à l'étape de la shortlist.`
          : '';
      const noRolesNote =
        topRoles.length === 0
          ? ` Lorsque les rôles ne sont pas encore classés dans nos données — fréquent pour des employeurs aux titres d'offres atypiques ou de petits secteurs de niche — le classifieur textuel du tableau d'offres complète le tableau automatiquement dans les 7 à 14 jours suivant la première observation.`
          : '';
      return `Cette fiche hebdomadaire consacrée à ${employer} à ${city} s'adresse à celles et ceux qui évaluent l'entreprise comme employeur potentiel : elle montre d'un coup d'œil combien de postes sont réellement ouverts aujourd'hui (${jobsCount}), quelles familles de rôles sont les plus représentées (${roles}) et comment le plan de recrutement évolue d'une semaine à l'autre. Particulièrement utile pour les candidatures spontanées : une hausse du nombre d'offres signale souvent que l'entreprise accroît ses effectifs et examine avec plus d'attention les profils envoyés en dehors d'un poste précis.${lowVolumeNote}${noRolesNote} La page est régénérée automatiquement chaque lundi matin ; le contenu reflète l'état des offres au moment de la génération. Pour postuler, ouvrez l'annonce individuelle et suivez les instructions de l'entreprise — ou utilisez la page employeur (si disponible) pour un aperçu complet des avantages, des sites et de la FAQ.`;
    },
    companyCityFaqWhyQ: (e) => `Pourquoi une page dédiée à ${e} ?`,
    companyCityFaqWhyA: (e, c) =>
      `${e} fait partie des entreprises avec le plus d'offres actives à ${c} cette semaine : une page dédiée permet de suivre les postes ouverts dans la ville sans filtrer manuellement le tableau d'offres, et de comparer l'évolution du plan de recrutement semaine après semaine.`,
    companyCityFaqHowApplyQ: 'Comment postuler à ces offres ?',
    companyCityFaqHowApplyA: (e) =>
      `Chaque annonce listée renvoie vers la page détail sur notre tableau d'offres, qui mène au canal de candidature officiel géré par ${e}. Nous ne collectons pas les CV — la candidature se fait toujours sur le site de l'entreprise.`,
    companyCityFaqUpdateQ: 'À quelle fréquence cette page est-elle mise à jour ?',
    companyCityFaqUpdateA:
      'Chaque lundi matin, la liste des offres actives est refaite automatiquement, avec la variation, le classement et le texte éditorial. Revenez chaque semaine pour voir comment évolue le plan d\'embauche.',
    companyCityFaqTeleworkQ: (e) => `${e} permet-il le télétravail aux frontaliers ?`,
    companyCityFaqTeleworkA: (e, c) =>
      `La règle fiscale est claire : depuis le 1er janvier 2024, un frontalier engagé à ${c} peut télétravailler jusqu'à 25 % du temps de travail sans perdre son statut fiscal de frontalier (environ 1 jour par semaine sur 5). La règle opérationnelle chez ${e} dépend en revanche de la politique interne de l'équipe : c'est une clause à clarifier au moment de la négociation contractuelle, avant la signature, car peu d'employeurs tessinois acceptent de la renégocier après coup. Pour les rôles de bureau (IT, comptabilité, achats), le télétravail 1 j/semaine est aujourd'hui la norme ; pour les rôles opérationnels (production, soins, magasin), il est rarement accordé. Vérifiez aussi l'exigence de localisation de l'employeur : certaines sociétés exigent que le poste de télétravail soit en Italie, d'autres ne l'acceptent qu'en Suisse pour des raisons de protection des données.`,
    companyCityFaqEquivalenceQ: 'Mes diplômes italiens sont-ils valables pour travailler au Tessin ?',
    companyCityFaqEquivalenceA: (e) =>
      `Pour les rôles non réglementés (IT, marketing, vente, administration, logistique par exemple), l\'employeur évalue le diplôme italien avec le CV. Les professions réglementées exigent une reconnaissance avant d\'exercer, et l\'organisme dépend du métier : Croix-Rouge suisse (CRS) pour de nombreuses professions de santé, MEBEKO pour les médecins, dentistes et pharmaciens, CDIP pour l\'enseignement, SEFRI pour les autres de sa compétence. Tarifs publiés, consultés en décembre 2026 : SEFRI CHF 550 ; Croix-Rouge de CHF 550 à CHF 1 000, plus CHF 130 pour un éventuel enregistrement ; MEBEKO de CHF 800 à CHF 1 000. Lancez la procédure en parallèle de l\'envoi du CV à ${e}, pas après l\'offre : un refus ou un retard peut faire échouer l\'embauche.`,
    companyCityMethodologyTitle: 'Comment cette page est construite',
    companyCityMethodology: ({ employer, city, jobsCount, delta, hasHistoricalDelta }) => {
      const deltaText = !hasHistoricalDelta
        ? `Pour cette entreprise, la variation n'est pas encore disponible (première semaine d'observation) : la variation hebdomadaire apparaîtra dès la prochaine génération.`
        : delta > 0
        ? `Cette semaine, la variation est de +${delta} offres par rapport au relevé précédent — un signal de phase active de recrutement.`
        : delta < 0
        ? `Cette semaine, la variation est de ${delta} offres par rapport au relevé précédent — l'entreprise a peut-être fermé certaines positions ou clôturé des recherches en cours depuis plusieurs semaines.`
        : `Cette semaine, la variation est nulle : même nombre d'offres que dans le relevé précédent, signe d'un plan d'embauche stable et non urgent.`;
      return `Nous agrégeons les offres de ${employer} au moyen de contrôles automatiques sur les pages carrière des entreprises, les plateformes ATS (Workday, SuccessFactors, SmartRecruiters, Greenhouse) et les API publiques des principaux sites d'offres actifs sur le marché tessinois. Chaque lundi matin à 06:00 UTC, nous comparons la liste du jour à celle de la semaine précédente : la variation affichée à côté du nombre d'offres (${jobsCount} cette semaine à ${city}) est la différence par rapport aux sept jours précédents. ${deltaText} Pour cette page, nous avons filtré les offres actives de ${employer} dont le lieu de travail est ${city} ou une commune voisine située dans le bassin de pendularité (Massagno, Paradiso, Pregassona, Vezia, Mendrisio pour le Sottoceneri ; Locarno, Ascona, Tenero pour le Sopraceneri). Les offres clôturées ou pourvues disparaissent du relevé suivant, si bien que cette liste reste à jour sans intervention manuelle.`;
    },
    companyCityFrontalierTitle: (e, c) => `Travailler pour ${e} à ${c} en tant que frontalier`,
    companyCityFrontalier: ({ employer, city, jobsCount }) => [
      `Permis et trajet. Pour postuler à l'un des ${jobsCount} postes ouverts chez ${employer} à ${city} en tant que frontalier, vous devez résider dans un État UE/AELE et rentrer chez vous au moins une fois par semaine : les zones frontalières ne s'appliquent plus aux citoyens UE/AELE. Le permis G est demandé par l'employeur à l'office cantonal des migrations après la signature du contrat : la première délivrance prend 2 à 6 semaines et vaut cinq ans avec un contrat de plus d'un an, sinon pour la durée du contrat. Depuis Côme, le trajet vers ${city} passe en général par le poste-frontière de Brogeda (autoroute A2) ou par Chiasso-route, en 25-50 minutes aux heures de pointe selon la file. Depuis Varèse ou Luino, les passages de Stabio ou Gaggiolo offrent des alternatives. Vérifiez la carte des temps d'attente en direct avant d'estimer l'heure d'arrivée pour un entretien ou le premier jour de travail.`,
      `Salaire net et points à vérifier dans les offres. ${employer} publie les rémunérations en brut annuel : pour un frontalier engagé à ${city} à partir du 1er janvier 2024, le net réel dépend du nouvel accord fiscal Italie-Suisse (retenue suisse jusqu'à 80 % de l'impôt ordinaire et crédit italien limité à la part d'IRPEF proportionnelle), des charges sociales (AVS-AI-APG 5,3 %, chômage 1,1 % jusqu'à CHF 148'200/an, LPP variable de 7 % à 25 ans à 18 % au-delà de 55 ans) et du régime fiscal cantonal. L'écart brut-net typique est de 18 à 28 %. Comparez le salaire moyen de ces ${jobsCount} offres à votre fiche de paie italienne actuelle, calculez le net exact dans le <a href="/fr/calculer-salaire/">simulateur de salaire</a> et tenez compte des coûts du trajet (carburant, usure du véhicule, temps perdu à la frontière) pour une comparaison honnête.`,
      `Avantages, télétravail et perspectives de carrière. Au-delà du salaire brut, évaluez toujours les avantages non monétaires lorsque ${employer} vous invite à un entretien à ${city} : cotisation LPP au-delà du minimum légal (8-12 % du brut est le benchmark pour les postes qualifiés), 13e et 14e mois, bonus annuel indexé sur des objectifs (5-15 % du brut), congés au-delà du minimum légal de 4 semaines (les employeurs compétitifs offrent 5-6 semaines), formation continue (budget CHF 1'500-3'500/an pour les postes seniors), assurance maladie complémentaire LCA et flexibilité du télétravail. Ce dernier point est critique pour les frontaliers : depuis le 1er janvier 2024, vous pouvez télétravailler jusqu'à 25 % du temps sans perdre votre statut fiscal, mais l'employeur doit l'inscrire explicitement dans le contrat. Pour ${employer} à ${city}, cela représente potentiellement un jour de télétravail par semaine — une économie réelle sur le carburant, le temps de trajet et l'usure du véhicule qui modifie le calcul coût-bénéfice du pendulariat. Confirmez le régime concret au moment de la négociation contractuelle, pas après la signature.`,
      `Candidature spontanée et délais du processus de sélection. Lorsque ce panorama indique ${jobsCount} postes ouverts chez ${employer} à ${city}, c'est un signal que l'entreprise est en phase active de recrutement : ajouter votre CV via une candidature spontanée — même hors d'une offre parfaitement alignée — a un taux de succès bien supérieur à une phase de gel des embauches. Le processus typique pour un frontalier engagé par ${employer} à ${city} comporte 3 à 5 étapes : sélection du CV (1-2 semaines), premier entretien RH téléphonique ou vidéo (45-60 minutes), 1 à 2 entretiens techniques avec le futur responsable (90-120 minutes chacun), évaluation psychométrique ou étude de cas en option, offre écrite. Délais totaux de la candidature à l'offre : 4-8 semaines pour les PME tessinoises, 6-12 semaines pour les multinationales à RH centralisée. Comptez ensuite 2-6 semaines pour la délivrance du permis G après signature du contrat. Pour les rôles réglementés, lancez en parallèle la reconnaissance de votre titre italien auprès de l’organisme compétent (Croix-Rouge suisse pour de nombreuses professions de santé, CDIP pour l’enseignement, SEFRI pour les autres de sa compétence) : cela peut prendre des mois.`,
      `Clauses contractuelles à vérifier avant la signature. Lorsque ${employer} formule l'offre écrite pour un poste à ${city}, lisez attentivement cinq clauses qui pèsent sur la rémunération nette et la mobilité future : (1) Période d'essai — en Suisse jusqu'à 3 mois avec préavis de 7 jours ; vérifiez la durée et les conditions de résiliation. (2) Préavis après essai — en règle générale 1 mois la première année, puis 2-3 mois : détermine la rapidité d'un changement d'emploi. (3) Clause de non-concurrence — peut lier jusqu'à 3 ans en Suisse (maximum 2 en Lombardie le cas échéant) ; négociez la portée géographique (Tessin uniquement ou aussi Lombardie limitrophe) et l'indemnité compensatrice. (4) Clause de télétravail — doit préciser explicitement les jours/semaine et le lieu (Italie ou Suisse) sous peine de perdre le statut fiscal frontalier. (5) Indemnité de déplacement et remboursement des trajets — certains employeurs proposent CHF 100-200/mois pour le carburant ou un abonnement ferroviaire sur le trajet Côme/Varèse-${city}, d'autres non : demandez explicitement durant la négociation salariale, pas au moment des notes de frais. Toutes ces clauses sont régies par le Code des obligations suisse (CO art. 319-362) et la convention collective de branche (CCT) lorsqu'elle s'applique.`,
    ],
  },
};

// ── Page renderer ───────────────────────────────────────────────

export interface WeeklyEmployersPageInputs {
  locale: WeeklyEmployersLocale;
  city: WeeklyEmployersCity;
  variant: 'current' | 'archive';
  weekNum: number;
  year: number;
  stats: CityWeeklyStats;
  hasHistoricalDelta: boolean;
  canonicalPath: string;
  today: Date;
  /** Whether this page should be `index,follow` (current & last 12 archives) */
  indexable: boolean;
  /** Enable the auto-employer-stub attribute markers (default false). */
  enableAutoStubs?: boolean;
  /** dist directory for entry-asset resolution (omit in tests). */
  distDir?: string;
  /**
   * Set of company slugs for which a canonical `/cerca-lavoro-ticino/azienda-{slug}/`
   * page exists. Built from `data/all-known-job-slugs.json` by the plugin.
   * When omitted (e.g. in tests), only EMPLOYER_BRANDS lookups are used.
   */
  knownSlugs?: ReadonlySet<string>;
  /** Canonical slugs for the emitted `/aziende/<slug>/` employer profiles. */
  knownEmployerProfileSlugs?: ReadonlySet<string>;
  /** Repository root — enables `public/images/brands/*.png` lookup for company logos. */
  rootDir?: string;
  /**
   * Per-employer leaves emitted for this (city, locale). When supplied,
   * the city hub renders an extra `<section>` with one BFS-traversable
   * `<a>` per leaf so the orphan-pages audit reaches every leaf URL through
   * the city hub it belongs to. Empty array (or omit) disables the section.
   */
  cityLeaves?: ReadonlyArray<{ companySlug: string; employer: string }>;
  /** The active Ticino vacancies: with them the regional page also ranks employers by sector. */
  regionalJobs?: readonly WeeklyCountableJob[];
  /**
   * All past-week archive entries available across snapshots, sorted newest
   * first. When supplied, the page emits a flat `<a>` list reaching every
   * `settimana-NN-YYYY` page at BFS depth ≤ 3 from the locale top hub.
   * Required to keep the `audit:max-bfs-depth` ratchet flat on
   * `sitemap-weekly-employers.xml`. Empty array (or omit) disables the section.
   */
  availableArchives?: ReadonlyArray<{ weekNum: number; year: number }>;
  /**
   * The SAME week seen from every other city, in this same locale — the peer
   * cohort of this page. Supplied by the emit loop, which already builds the
   * stats of all cities before rendering any of them.
   *
   * Without it the leaf renders no comparison block at all (a hard `''`, not a
   * degraded one): the sentences must be computed, and a page that promises a
   * comparison it cannot make is worse than a page that does not promise it.
   * That is the case in unit tests that render one page in isolation.
   */
  peerCities?: ReadonlyArray<{ city: WeeklyEmployersCity; activeJobsCount: number }>;
}

// ── Top hub + cross-locale linking helpers (orphan-graph closure) ─────────
//
// The orphan-pages-in-sitemaps audit (Apr 2026) flagged 174/188 entries in
// sitemap-weekly-employers.xml as unreachable from `/`. Root cause: there was
// no top hub at `/aziende-che-assumono/` (only 28 city hubs and per-employer
// leaves), and no <a> cross-links existed between locale variants. These
// helpers emit a top hub per locale + cross-link block consumed by every
// city hub and every leaf. See tests/seo/weekly-employers-bfs-reachable.test.ts.

/** Path of the locale-specific top hub (e.g. `/aziende-che-assumono/`). */
function topHubPath(locale: WeeklyEmployersLocale): string {
  const prefix = WEEKLY_EMPLOYERS_LOCALE_PREFIX[locale];
  return `${prefix}/${WEEKLY_EMPLOYERS_SECTION[locale]}/`.replace(/\/+/g, '/');
}

/**
 * Localised tile labels reused by the top-hub stats grid AND by every
 * city-hub stats grid below the H1. Single source of truth so wording
 * drifts on either page stay consistent.
 */
const WEEKLY_EMPLOYERS_TILE_LABELS: Record<
  WeeklyEmployersLocale,
  {
    jobs: string;
    companies: string;
    cities: string;
    week: string;
    deltaPositive: string;
    deltaStable: string;
    jobBoardCta: string;
    /** `place` carries its preposition, see `weeklyPlace`. */
    cityCta: (place: string) => string;
    adviceEyebrow: string;
    adviceTopEmployer: (company: string, count: number) => string;
    /**
     * Variant shown on archive pages (e.g. settimana-16-2026/) — the
     * "concentra qui prima che chiuda" wording is wrong on a historical
     * snapshot; this variant frames the same data as a retrospective
     * record + nudge to the current week.
     */
    adviceTopEmployerArchive: (company: string, count: number, weekNum: number, year: number) => string;
    adviceColdStart: string;
    adviceStable: string;
    adviceStableArchive: (weekNum: number, year: number) => string;
  }
> = {
  it: {
    jobs: 'Offerte attive',
    companies: 'Aziende attive',
    cities: 'Città monitorate',
    week: 'Settimana',
    deltaPositive: 'In crescita',
    deltaStable: 'Stabile',
    jobBoardCta: 'Apri il job-board completo',
    cityCta: (place) => `Apri tutte le offerte ${place}`,
    adviceEyebrow: 'Consiglio',
    adviceTopEmployer: (company, n) =>
      `Top datore di lavoro questa settimana: ${company} con ${n} ${n === 1 ? 'nuova offerta' : 'nuove offerte'}. Concentra qui la candidatura prima che il flusso si chiuda.`,
    adviceTopEmployerArchive: (company, n, w, y) =>
      `Top datore di lavoro nella settimana ${w}/${y}: ${company} con ${n} ${n === 1 ? 'nuova offerta' : 'nuove offerte'}. Dati di una settimana passata: verifica la situazione attuale.`,
    adviceColdStart:
      'Prima settimana di osservazione per questa città — il delta vs settimana scorsa apparirà nel prossimo aggiornamento (lunedì 06:00 UTC).',
    adviceStable:
      'Volume sostanzialmente stabile vs settimana scorsa. Apri la lista in basso e dai priorità ai datori con più offerte attive.',
    adviceStableArchive: (w, y) =>
      `Rilevazione della settimana ${w}/${y} — volume stabile rispetto alla settimana precedente. Per la situazione corrente apri la pagina della settimana in corso.`,
  },
  en: {
    jobs: 'Active openings',
    companies: 'Active companies',
    cities: 'Cities tracked',
    week: 'Week',
    deltaPositive: 'Growing',
    deltaStable: 'Stable',
    jobBoardCta: 'Open the full job-board',
    cityCta: (place) => `Open all openings ${place}`,
    adviceEyebrow: 'Recommendation',
    adviceTopEmployer: (company, n) =>
      `Top employer this week: ${company} with ${n} new opening${n === 1 ? '' : 's'}. Focus your application here before the window closes.`,
    adviceTopEmployerArchive: (company, n, w, y) =>
      `Top employer in week ${w}/${y}: ${company} with ${n} new opening${n === 1 ? '' : 's'}. Figures from a past week: check the current situation.`,
    adviceColdStart:
      "First observation week for this city — the delta vs last week will show up in the next refresh (Monday 06:00 UTC).",
    adviceStable:
      'Volume broadly stable vs last week. Open the list below and prioritise employers with the most active openings.',
    adviceStableArchive: (w, y) =>
      `Figures for week ${w}/${y} — volume broadly stable vs the previous week. For the current situation open the live week page.`,
  },
  de: {
    jobs: 'Aktive Stellen',
    companies: 'Aktive Unternehmen',
    cities: 'Erfasste Städte',
    week: 'Woche',
    deltaPositive: 'Wachsend',
    deltaStable: 'Stabil',
    jobBoardCta: 'Vollständiges Job-Board öffnen',
    cityCta: (place) => `Alle Stellen ${place} öffnen`,
    adviceEyebrow: 'Empfehlung',
    adviceTopEmployer: (company, n) =>
      `Top-Arbeitgeber dieser Woche: ${company} mit ${n} neuen Stelle${n === 1 ? '' : 'n'}. Konzentrieren Sie Ihre Bewerbung hier, bevor das Fenster schliesst.`,
    adviceTopEmployerArchive: (company, n, w, y) =>
      `Top-Arbeitgeber in Woche ${w}/${y}: ${company} mit ${n} neuen Stelle${n === 1 ? '' : 'n'}. Zahlen einer vergangenen Woche: Prüfen Sie die aktuelle Lage.`,
    adviceColdStart:
      'Erste Beobachtungswoche für diese Stadt — das Delta zur Vorwoche erscheint beim nächsten Refresh (Montag 06:00 UTC).',
    adviceStable:
      'Volumen weitgehend stabil zur Vorwoche. Öffnen Sie die Liste unten und priorisieren Sie Arbeitgeber mit den meisten aktiven Stellen.',
    adviceStableArchive: (w, y) =>
      `Stand der Woche ${w}/${y} — Volumen weitgehend stabil zur Vorwoche. Für die aktuelle Situation öffnen Sie die laufende Wochenseite.`,
  },
  fr: {
    jobs: 'Offres actives',
    companies: 'Entreprises actives',
    cities: 'Villes suivies',
    week: 'Semaine',
    deltaPositive: 'En hausse',
    deltaStable: 'Stable',
    jobBoardCta: 'Ouvrir le job-board complet',
    cityCta: (place) => `Ouvrir toutes les offres ${place}`,
    adviceEyebrow: 'Conseil',
    adviceTopEmployer: (company, n) =>
      `Top employeur cette semaine : ${company} avec ${n} nouvelle${n === 1 ? '' : 's'} offre${n === 1 ? '' : 's'}. Concentrez votre candidature ici avant que la fenêtre ne se ferme.`,
    adviceTopEmployerArchive: (company, n, w, y) =>
      `Top employeur de la semaine ${w}/${y} : ${company} avec ${n} nouvelle${n === 1 ? '' : 's'} offre${n === 1 ? '' : 's'}. Chiffres d’une semaine passée : vérifiez la situation actuelle.`,
    adviceColdStart:
      "Première semaine d'observation pour cette ville — le delta vs semaine précédente apparaîtra à la prochaine mise à jour (lundi 06:00 UTC).",
    adviceStable:
      'Volume globalement stable par rapport à la semaine précédente. Ouvrez la liste ci-dessous et priorisez les employeurs avec le plus de postes actifs.',
    adviceStableArchive: (w, y) =>
      `Relevé de la semaine ${w}/${y} — volume globalement stable par rapport à la semaine précédente. Pour la situation actuelle, ouvrez la page de la semaine en cours.`,
  },
};

/**
 * Localised job-board section path (used by the CTA in the stats area).
 *
 * Phase 6 (Cathedral): canton-aware via `weeklyJobBoardSection`. Callers pass
 * the resolved canton (TI for the top hub, the city's canton for per-city
 * pages). For TI cities the helper returns the legacy `cerca-lavoro-ticino`
 * slug → TI URLs stay byte-identical.
 */
function weeklyEmployersJobBoardPath(locale: WeeklyEmployersLocale, canton: string): string {
  const prefix = WEEKLY_EMPLOYERS_LOCALE_PREFIX[locale];
  const section = weeklyJobBoardSection(locale, canton);
  return `${prefix}/${section}/`.replace(/\/+/g, '/');
}

/** Format an integer with locale-appropriate digit grouping. */
function formatLocalisedInteger(n: number, locale: WeeklyEmployersLocale): string {
  const tag = locale === 'it' ? 'it-CH' : locale === 'de' ? 'de-CH' : locale === 'fr' ? 'fr-CH' : 'en-CH';
  return n.toLocaleString(tag);
}

/** Locale-specific labels for the city-hubs and locale-switch link blocks. */
const LINKING_COPY: Record<
  WeeklyEmployersLocale,
  {
    topHubTitle: string;
    /** H1 for the top hub page — intentionally different from topHubTitle to satisfy Semrush W3 (H1 ≠ title). */
    topHubH1: string;
    cityHubsTitle: string;
    leavesTitle: (city: string) => string;
    localeSwitchTitle: string;
    parentHubLabel: string;
    localeLabels: Record<WeeklyEmployersLocale, string>;
    /** H2 for the per-city archive list block (links every past week page). */
    archiveListTitle: (city: string) => string;
    /** Anchor label for a single archive entry, e.g. "Settimana 15 · 2026". */
    archiveItemLabel: (weekNum: number, year: number) => string;
  }
> = {
  it: {
    topHubTitle: 'Aziende che assumono in Ticino',
    topHubH1: 'Indice delle aziende che assumono in Ticino',
    cityHubsTitle: 'Tutte le città',
    leavesTitle: (c) => `Schede aziendali settimanali a ${c}`,
    localeSwitchTitle: 'Disponibile anche in',
    parentHubLabel: 'Tutte le città — aziende che assumono',
    localeLabels: { it: 'Italiano', en: 'English', de: 'Deutsch', fr: 'Français' },
    archiveListTitle: (c) => `Archivio settimanale — ${c}`,
    archiveItemLabel: (w, y) => `Settimana ${String(w).padStart(2, '0')} · ${y}`,
  },
  en: {
    topHubTitle: 'Companies hiring in Ticino',
    topHubH1: 'Index of companies hiring in Ticino',
    cityHubsTitle: 'All cities',
    leavesTitle: (c) => `Weekly company lists in ${c}`,
    localeSwitchTitle: 'Also available in',
    parentHubLabel: 'All cities — companies hiring',
    localeLabels: { it: 'Italiano', en: 'English', de: 'Deutsch', fr: 'Français' },
    archiveListTitle: (c) => `Weekly archive — ${c}`,
    archiveItemLabel: (w, y) => `Week ${String(w).padStart(2, '0')} · ${y}`,
  },
  de: {
    topHubTitle: 'Unternehmen, die im Tessin einstellen',
    topHubH1: 'Index der einstellenden Unternehmen im Tessin',
    cityHubsTitle: 'Alle Städte',
    leavesTitle: (c) => `Wöchentliche Unternehmensseiten in ${c}`,
    localeSwitchTitle: 'Auch verfügbar in',
    parentHubLabel: 'Alle Städte — einstellende Unternehmen',
    localeLabels: { it: 'Italiano', en: 'English', de: 'Deutsch', fr: 'Français' },
    archiveListTitle: (c) => `Wöchentliches Archiv — ${c}`,
    archiveItemLabel: (w, y) => `Woche ${String(w).padStart(2, '0')} · ${y}`,
  },
  fr: {
    topHubTitle: 'Entreprises qui recrutent au Tessin',
    topHubH1: 'Index des entreprises qui recrutent au Tessin',
    cityHubsTitle: 'Toutes les villes',
    leavesTitle: (c) => `Fiches entreprises hebdomadaires à ${c}`,
    localeSwitchTitle: 'Disponible aussi en',
    parentHubLabel: 'Toutes les villes — entreprises qui recrutent',
    localeLabels: { it: 'Italiano', en: 'English', de: 'Deutsch', fr: 'Français' },
    archiveListTitle: (c) => `Archive hebdomadaire — ${c}`,
    archiveItemLabel: (w, y) => `Semaine ${String(w).padStart(2, '0')} · ${y}`,
  },
};

/**
 * Renders a `<section>` with `<a>` to every other city hub in the same locale
 * (excluding `currentCity` if provided). Used by city hubs and the top hub
 * to keep all 7 city URLs reachable from any one of them.
 */
function renderCityHubsListBlock(
  locale: WeeklyEmployersLocale,
  currentCity?: WeeklyEmployersCity,
): string {
  const t = LINKING_COPY[locale];
  const items = WEEKLY_EMPLOYERS_CITIES.filter((c) => c !== currentCity)
    .map((c) => {
      const href = buildCurrentWeekPath(locale, c);
      const label = WEEKLY_EMPLOYERS_CITY_DISPLAY[c];
      return `<li class="s-6FVpHG"><a href="${esc(href)}" style="display:inline-block;padding:6px 0;${LINK_ACCENT_STYLE};font-weight:600">${esc(label)}</a></li>`;
    })
    .join('');
  return `<section class="s-KZc0LQ" aria-labelledby="weCityHubs">
    <h2 id="weCityHubs" style="${H2_STYLE}">${esc(t.cityHubsTitle)}</h2>
    <ul class="s-POKfPP">${items}</ul>
  </section>`;
}

/**
 * Renders a `<section>` with one `<a>` per past archive week for the given
 * (locale, city). Without this, BFS from `/` only reaches the *current-week*
 * page (depth 2 from the locale top hub) and the per-employer leaves; the
 * `settimana-NN-YYYY` archive pages end up at depth ≥ 5 — flagged by the
 * `audit:max-bfs-depth` ratchet on `sitemap-weekly-employers.xml`.
 *
 * Self-link suppression: if `currentWeek` is provided, that entry is skipped
 * so an archive page does not link to itself.
 */
function renderWeeklyArchiveListBlock(
  locale: WeeklyEmployersLocale,
  city: WeeklyEmployersCity,
  archives: ReadonlyArray<{ weekNum: number; year: number }>,
  currentWeek?: { weekNum: number; year: number },
): string {
  if (archives.length === 0) return '';
  const t = LINKING_COPY[locale];
  const cityDisplay = WEEKLY_EMPLOYERS_CITY_DISPLAY[city];
  const filtered = currentWeek
    ? archives.filter((a) => !(a.weekNum === currentWeek.weekNum && a.year === currentWeek.year))
    : archives;
  if (filtered.length === 0) return '';
  const items = filtered
    .map((a) => {
      const href = buildArchiveWeekPath(locale, city, a.weekNum, a.year);
      const label = t.archiveItemLabel(a.weekNum, a.year);
      return `<li class="s-6FVpHG"><a href="${esc(href)}" style="display:inline-block;padding:6px 0;${LINK_ACCENT_STYLE}">${esc(label)}</a></li>`;
    })
    .join('');
  return `<section class="s-KZc0LQ" aria-labelledby="weArchives">
    <h2 id="weArchives" style="${H2_STYLE}">${esc(t.archiveListTitle(cityDisplay))}</h2>
    <ul class="s-ZBfF7F">${items}</ul>
  </section>`;
}

/**
 * Renders a `<section>` with `<a>` to every per-employer × city leaf for the
 * given (locale, city). Each anchor is BFS-traversable so the orphan audit
 * reaches every leaf URL through the city hub it belongs to.
 */
function renderCompanyLeavesForCityBlock(
  locale: WeeklyEmployersLocale,
  city: WeeklyEmployersCity,
  pairsForCity: ReadonlyArray<{ companySlug: string; employer: string }>,
): string {
  if (city === 'ticino' || pairsForCity.length === 0) return '';
  const t = LINKING_COPY[locale];
  const cityDisplay = WEEKLY_EMPLOYERS_CITY_DISPLAY[city];
  // Sort alphabetically for stable, scannable output. Group visually via grid.
  const sorted = [...pairsForCity].sort((a, b) => a.employer.localeCompare(b.employer));
  const items = sorted
    .map((p) => {
      const href = buildCompanyCityCurrentPath(
        locale,
        city as WeeklyEmployersCompanyCity,
        p.companySlug,
      );
      return `<li class="s-6FVpHG"><a href="${esc(href)}" style="display:inline-block;padding:6px 0;${LINK_ACCENT_STYLE}">${esc(p.employer)}</a></li>`;
    })
    .join('');
  return `<section class="s-KZc0LQ" aria-labelledby="weLeaves">
    <h2 id="weLeaves" style="${H2_STYLE}">${esc(t.leavesTitle(cityDisplay))}</h2>
    <ul class="s-D91UPE">${items}</ul>
  </section>`;
}

/**
 * Renders a `<section>` with `<a hreflang>` links to the top hub of every
 * other locale. BFS-traversable (unlike `<link rel="alternate">` which the
 * orphan audit ignores).
 */
function renderLocaleSwitcherBlock(
  locale: WeeklyEmployersLocale,
  buildAlternatePath: (alt: WeeklyEmployersLocale) => string,
): string {
  const t = LINKING_COPY[locale];
  const items = WEEKLY_EMPLOYERS_LOCALES.filter((alt) => alt !== locale)
    .map((alt) => {
      const href = buildAlternatePath(alt);
      const label = t.localeLabels[alt];
      return `<li class="s-6FVpHG"><a hreflang="${alt}" href="${esc(href)}" style="display:inline-block;padding:6px 0;${LINK_ACCENT_STYLE}">${esc(label)}</a></li>`;
    })
    .join('');
  return `<section class="s-ziawP1" aria-labelledby="weLocaleSwitch">
    <h2 id="weLocaleSwitch" style="${H2_STYLE}">${esc(t.localeSwitchTitle)}</h2>
    <ul class="s-JYHj9f">${items}</ul>
  </section>`;
}

// ── Top hub renderer ───────────────────────────────────────────────
//
// Emits a static HTML page at the locale-specific top hub path (e.g.
// `/aziende-che-assumono/`). Lists every city hub in the locale and links
// to all sibling-locale top hubs so BFS from `/` reaches the full link
// graph regardless of starting locale.
export interface TopHubPageInputs {
  locale: WeeklyEmployersLocale;
  today: Date;
  /** Total active jobs count across the Ticino regional aggregation, used in the lede. */
  jobsCount: number;
  /** Total distinct companies across the regional aggregation. */
  companiesCount: number;
  /**
   * Top companies across ALL cities (the Ticino regional aggregation),
   * ranked by the same delta-then-active-count signal as the per-city
   * `topCompanies` list (see `buildCityWeeklyStats({ city: 'ticino', ... })`).
   * Rendered as a flat card list above the existing city-index section
   * (#4410) — a transactional "aziende che assumono ticino" searcher wants
   * employer names on the hub itself, not 2 clicks deeper. Optional so
   * existing callers/tests that only need the city-index keep working.
   */
  topCompanies?: ReadonlyArray<{ employer: string; employerKey?: string; companyLogoKey?: string; active: number; delta: number }>;
  /** Company slug registry — resolves curated brand-hub links for the top-companies cards. */
  knownSlugs?: ReadonlySet<string>;
  /** Canonical slugs for the emitted `/aziende/<slug>/` employer profiles. */
  knownEmployerProfileSlugs?: ReadonlySet<string>;
  /** Repo root — resolves explicit brand logos for the top-companies cards. */
  rootDir?: string;
  /** Whether real week-over-week deltas exist (≥2 snapshots). Suppresses the
   * delta subtitle on cold start, matching the per-city hub behaviour. */
  hasHistoricalDelta?: boolean;
  distDir?: string;
}

/**
 * Pure per-locale lede paragraph for the top hub — extracted so the
 * assembled sentence (interpolated jobsCount/companiesCount) can be
 * sampled directly in tests instead of only through the clamp mechanism
 * (#6417 follow-up to #6346's pre-cut removal).
 */
export function buildTopHubLede(locale: WeeklyEmployersLocale, jobsCount: number, companiesCount: number): string {
    const lede: Record<WeeklyEmployersLocale, string> = {
      it: `Indice settimanale delle aziende che assumono in Ticino, organizzato per città. Ogni scheda città elenca i datori di lavoro con il maggior numero di nuove offerte negli ultimi 7 giorni e il delta rispetto alla settimana precedente — utile per chi cerca lavoro come frontaliere e vuole concentrare la candidatura sulle aziende effettivamente in fase di assunzione. Aggiornato ogni lunedì mattina con i dati aggregati dai job-board monitorati: oggi ${jobsCount} offerte attive distribuite su ${companiesCount} aziende.`,
      en: `Weekly index of companies hiring in Ticino, organised by city. Each city page lists the employers with the most new openings over the last 7 days and the delta vs the previous week — useful for cross-border job seekers who want to focus their applications on companies actively in hiring mode. Updated every Monday morning from the aggregated job-board feeds: today ${jobsCount} active openings across ${companiesCount} companies.`,
      de: `Wöchentlicher Index der Unternehmen, die im Tessin einstellen, nach Stadt gegliedert. Jede Stadt-Seite listet die Arbeitgeber mit den meisten neuen Stellen der letzten 7 Tage und das Delta zur Vorwoche — nützlich für stellensuchende Grenzgänger, die ihre Bewerbung auf aktiv einstellende Unternehmen fokussieren wollen. Jeden Montagmorgen aktualisiert aus den aggregierten Job-Board-Feeds: heute ${jobsCount} offene Stellen verteilt auf ${companiesCount} Unternehmen.`,
      fr: `Index hebdomadaire des entreprises qui recrutent au Tessin, organisé par ville. Chaque page ville liste les employeurs avec le plus de nouvelles offres sur les 7 derniers jours et le delta par rapport à la semaine précédente — utile pour les frontaliers qui veulent concentrer leur candidature sur les entreprises en phase active de recrutement. Mis à jour chaque lundi matin à partir des flux job-board agrégés : aujourd'hui ${jobsCount} postes ouverts répartis sur ${companiesCount} entreprises.`,
    };
  return lede[locale];
}

export function renderTopHubPage(inp: TopHubPageInputs): string {
  const { locale, today, jobsCount, companiesCount, distDir } = inp;
  const t = LINKING_COPY[locale];
  const copy = COPY[locale];
  const dateStamp = today.toISOString().slice(0, 10);
  const canonicalPath = topHubPath(locale);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;

  // Hreflang block (head) — emits 4 locales + x-default for the same top hub.
  const hreflangPaths = WEEKLY_EMPLOYERS_LOCALES.reduce<
    Record<WeeklyEmployersLocale, string>
  >(
    (acc, alt) => {
      acc[alt] = topHubPath(alt);
      return acc;
    },
    { it: '', en: '', de: '', fr: '' },
  );
  const hreflangHtml = renderHreflangTags(hreflangPaths as HreflangPaths);

  const ledeText = buildTopHubLede(locale, jobsCount, companiesCount);

  // Per-locale methodology paragraph — explains how the city pages are
  // computed and how to read them as a frontaliere. Real page-relevant text,
  // not filler: it answers the question every visitor has on first arrival.
  const methodology: Record<WeeklyEmployersLocale, string> = {
    it: `Come funziona. Ogni lunedì mattina alle 06:00 UTC confrontiamo in automatico l’elenco delle offerte attive in Ticino con quello della settimana precedente e calcoliamo, per ciascuna azienda e ciascuna città, il numero di posizioni nuove (delta positivo) o chiuse (delta negativo). I sei centri principali del cantone — Lugano, Mendrisio, Chiasso, Stabio, Bellinzona, Locarno — più la pagina aggregata Ticino-wide hanno una scheda dedicata. Per il frontaliere italiano questo è il segnale operativo più rapido: un delta positivo per due settimane consecutive su una stessa azienda è il momento migliore per inviare una candidatura, anche fuori da una posizione esattamente in linea, perché HR e responsabili stanno valutando profili attivamente. Le sei città sono ordinate per visibilità GSC sulle query "aziende che assumono a {città}", e ciascuna apre la lista completa dei datori di lavoro con almeno tre offerte aperte.`,
    en: `How it works. Every Monday at 06:00 UTC we automatically compare the list of active jobs in Ticino with the previous week's and compute, for each company and each city, the count of new openings (positive delta) and closed openings (negative delta). The canton's six main centres — Lugano, Mendrisio, Chiasso, Stabio, Bellinzona, Locarno — plus the Ticino-wide aggregated page each get a dedicated card. For Italian cross-border workers this is the fastest operational signal: a positive delta for two consecutive weeks on the same company is the best moment to send an application, even outside an exactly aligned opening, because HR and line managers are actively assessing profiles. The six cities are ordered by GSC visibility on "companies hiring in {city}" queries, and each opens the full list of employers with at least three live openings.`,
    de: `So funktioniert es. Jeden Montag um 06:00 UTC vergleichen wir automatisch die Liste der aktiven Stellen im Tessin mit der Liste der Vorwoche und berechnen je Unternehmen und Stadt die Zahl der neuen Stellen (positives Delta) und der geschlossenen Stellen (negatives Delta). Die sechs Hauptzentren des Kantons — Lugano, Mendrisio, Chiasso, Stabio, Bellinzona, Locarno — plus die Tessin-weite Aggregat-Seite haben jeweils eine eigene Karte. Für italienische Grenzgänger ist das das schnellste operative Signal: ein positives Delta über zwei aufeinanderfolgende Wochen bei demselben Unternehmen ist der beste Moment, eine Bewerbung zu senden — auch ausserhalb einer exakt passenden Stelle, weil HR und Linienvorgesetzte aktiv Profile prüfen. Die sechs Städte sind nach GSC-Sichtbarkeit für "Unternehmen, die in {Stadt} einstellen" sortiert, und jede öffnet die vollständige Liste der Arbeitgeber mit mindestens drei aktiven Stellen.`,
    fr: `Comment ça marche. Chaque lundi à 06:00 UTC nous comparons automatiquement le panorama des offres actives au Tessin avec celui de la semaine précédente et calculons, pour chaque entreprise et chaque ville, le nombre de nouvelles offres (delta positif) et d'offres fermées (delta négatif). Les six centres principaux du canton — Lugano, Mendrisio, Chiasso, Stabio, Bellinzona, Locarno — plus la page Tessin-wide ont chacun une fiche dédiée. Pour les frontaliers italiens c'est le signal opérationnel le plus rapide : un delta positif sur deux semaines consécutives chez la même entreprise est le meilleur moment pour envoyer une candidature, même hors d'une offre exactement alignée, car les RH et les responsables hiérarchiques évaluent activement des profils. Les six villes sont triées par visibilité GSC sur les requêtes "entreprises qui recrutent à {ville}", et chacune ouvre la liste complète des employeurs avec au moins trois postes ouverts.`,
  };

  // Per-locale frontaliere commute-context paragraph. Three of the six city
  // hubs (Lugano, Mendrisio, Chiasso) sit on the TILO S10/S40/S50 lines from
  // the Italian border; reading commute zones alongside the per-employer
  // pages lets a candidate filter against transport time + Permit G zone
  // overlap before clicking through. This block answers the second question
  // every frontaliere has on the page (after "what is this index?"): how do
  // I use the city × employer split to plan my actual commute?
  const commuteContext: Record<WeeklyEmployersLocale, string> = {
    it: `Come usare l'indice da frontaliere. Le sei città mostrate qui non sono equidistanti dal confine italiano: Chiasso e Mendrisio sono raggiungibili in meno di 15 minuti dal valico di Brogeda con la TILO S10/S50, Lugano richiede 25-30 minuti dalla stessa linea, mentre Bellinzona e Locarno aggiungono un cambio a Lugano e portano il tragitto totale verso 60-75 minuti. Quando apri la scheda città vedi il delta settimanale per ogni datore di lavoro: incrociandolo con la zona di commuting in cui ti senti sostenibile (per costo abbonamento Arcobaleno e tempo porta-a-porta) ottieni una shortlist operativa di aziende su cui concentrare candidature spontanee. La scheda per-azienda × città è poi il livello più granulare: ti dice se lo stesso gruppo industriale ha un piano assunzioni concentrato a Lugano oppure distribuito anche su Mendrisio e Chiasso, così puoi scegliere la sede con il commuting più favorevole prima ancora di leggere la job description.`,
    en: `How to use the index as a cross-border worker. The six cities shown here are not equidistant from the Italian border: Chiasso and Mendrisio are reachable in under 15 minutes from the Brogeda crossing on the TILO S10/S50 lines, Lugano takes 25-30 minutes on the same line, while Bellinzona and Locarno add a Lugano transfer and push the door-to-door journey to 60-75 minutes. When you open a city card you see the weekly delta per employer: cross-referencing it with the commute zone you find sustainable (by Arcobaleno season-ticket cost and total travel time) gives you a shortlist of companies to focus spontaneous applications on. The per-company × city card is then the most granular level: it tells you whether the same industrial group concentrates hiring in Lugano or spreads it across Mendrisio and Chiasso, so you can pick the location with the better commute even before reading the job description.`,
    de: `Wie der Index für Grenzgänger genutzt wird. Die sechs hier gezeigten Städte sind nicht gleich weit von der italienischen Grenze entfernt: Chiasso und Mendrisio sind vom Übergang Brogeda mit der TILO S10/S50 in weniger als 15 Minuten erreichbar, Lugano benötigt auf derselben Linie 25-30 Minuten, während Bellinzona und Locarno einen Umstieg in Lugano hinzufügen und die Tür-zu-Tür-Fahrt auf 60-75 Minuten verlängern. Beim Öffnen einer Stadt-Karte sehen Sie das Wochendelta je Arbeitgeber: in Kombination mit der für Sie tragbaren Pendelzone (nach Arcobaleno-Abonnementpreis und Gesamtreisezeit) ergibt sich eine operative Shortlist von Unternehmen, auf die Sie Initiativbewerbungen konzentrieren können. Die Per-Unternehmen-x-Stadt-Karte ist die granularste Ebene: sie zeigt, ob dieselbe Industriegruppe ihre Einstellungen in Lugano konzentriert oder auf Mendrisio und Chiasso verteilt, sodass Sie den Standort mit dem besseren Pendel auswählen können, bevor Sie überhaupt die Stellenbeschreibung lesen.`,
    fr: `Comment utiliser l'index quand on est frontalier. Les six villes affichées ici ne sont pas équidistantes de la frontière italienne : Chiasso et Mendrisio sont accessibles en moins de 15 minutes depuis le passage de Brogeda via la TILO S10/S50, Lugano demande 25-30 minutes sur la même ligne, tandis que Bellinzona et Locarno ajoutent un changement à Lugano et portent le trajet porte-à-porte à 60-75 minutes. Lorsque vous ouvrez une fiche ville, vous voyez le delta hebdomadaire par employeur : en le croisant avec la zone de pendularité que vous jugez soutenable (selon le coût de l'abonnement Arcobaleno et le temps de trajet total), vous obtenez une shortlist opérationnelle d'entreprises sur lesquelles concentrer des candidatures spontanées. La fiche par entreprise × ville est ensuite le niveau le plus granulaire : elle indique si le même groupe industriel concentre son recrutement à Lugano ou le répartit sur Mendrisio et Chiasso, pour que vous puissiez choisir le site avec le meilleur trajet avant même de lire la description du poste.`,
  };

  // Per-locale FAQ — three Q&A pairs reused from the per-city/per-employer
  // COPY (frequency, delta meaning, how to apply) so the top hub answers the
  // same operational questions as the leaf pages without restating the index.
  // Each Q&A is page-relevant, not boilerplate: the same FAQPage JSON-LD is
  // emitted on the per-city pages (different scope) and crawlers pick up the
  // top-hub variant via its dedicated canonical URL.
  const faqEntries: ReadonlyArray<{ q: string; a: string }> = [
    { q: copy.faqHowOftenQ, a: copy.faqHowOftenA },
    { q: copy.faqDeltaQ, a: copy.faqDeltaA },
    { q: copy.faqApplyQ, a: copy.faqApplyA },
  ];
  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqEntries.map((qa) => ({
      '@type': 'Question',
      name: qa.q,
      acceptedAnswer: { '@type': 'Answer', text: qa.a },
    })),
  });
  const faqHtml = faqEntries
    .map(
      (qa) => `    <details class="s-DmybdA">
      <summary class="s-HBR0NM">${esc(qa.q)}</summary>
      <p class="s-OCic8j">${esc(qa.a)}</p>
    </details>`,
    )
    .join('\n');

  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: copy.breadcrumbHome, item: `${BASE_URL}/` },
      { '@type': 'ListItem', position: 2, name: t.topHubTitle, item: canonicalUrl },
    ],
  });
  const itemListLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: t.topHubTitle,
    numberOfItems: WEEKLY_EMPLOYERS_CITIES.length,
    itemListElement: WEEKLY_EMPLOYERS_CITIES.map((c, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      url: `${BASE_URL}${buildCurrentWeekPath(locale, c)}`,
      name: WEEKLY_EMPLOYERS_CITY_DISPLAY[c],
    })),
  });

  // Heading for the new top-companies section (#4410) — a flat "all cities"
  // employer list above the existing city-index, so a transactional
  // "aziende che assumono ticino" searcher sees real employer names on the
  // hub itself instead of 2 clicks deeper.
  const topCompaniesHeading: Record<WeeklyEmployersLocale, string> = {
    it: 'Top aziende della settimana — tutte le città',
    en: 'Top companies this week — all cities',
    de: 'Top-Unternehmen dieser Woche — alle Städte',
    fr: 'Top entreprises de la semaine — toutes les villes',
  };
  const topCompaniesList = inp.topCompanies ?? [];
  // Every employer card gets a real link: a curated brand hub when one
  // exists, otherwise the Ticino job-board root — never a dead `<strong>`
  // name, never a disallowed `?q=` outlink (mirrors the per-city pattern,
  // see `employerHref` in the city-hub renderer below).
  const topCompaniesHtml = topCompaniesList.length === 0 ? '' : (() => {
    const items = topCompaniesList.slice(0, 20).map((c, idx) => {
      const deltaLabel =
        inp.hasHistoricalDelta === false
          ? null
          : c.delta > 0
          ? copy.deltaPositive(c.delta)
          : copy.deltaZero;
      const href = employerBrandPath(c.employerKey, c.employer, inp.knownSlugs) ?? cityJobsHubPath(locale, 'ticino');
      const logoSlug = c.companyLogoKey
        || companyLogoKeyForJob({ company: c.employer, companyKey: c.employerKey })
        || slugifyEmployer(c.employer);
      const explicitLogo = logoUrlForRenderedOutput(inp.rootDir ? resolveBrandLogoUrl(inp.rootDir, logoSlug) : null) ?? null;
      return {
        employer: {
          name: c.employer,
          companyKey: c.employerKey ?? undefined,
          companyLogoKey: c.companyLogoKey,
          logo: explicitLogo,
          rank: idx + 1,
          subtitle: deltaLabel ?? undefined,
          metric: copy.jobsCountLabel(c.active),
          metricTone: c.delta > 0 ? ('success' as const) : ('default' as const),
        } satisfies EmployerCardEmployer,
        href,
      };
    });
    const listHtml = renderEmployerCardListHtml(items, { locale, variant: 'detailed' });
    return `<section class="s-KZc0LQ" aria-labelledby="weTopCompanies">
    <h2 id="weTopCompanies" style="${H2_STYLE}">${esc(topCompaniesHeading[locale])}</h2>
    ${listHtml}
  </section>`;
  })();
  // Structured-data counterpart of the visible top-companies section —
  // nested Organization per entry (issue #4416), mirroring the per-city
  // topCompanies ItemList (see itemListLd in the city-hub renderer below).
  const topCompaniesItemListLd = topCompaniesList.length === 0 ? '' : inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: topCompaniesHeading[locale],
    numberOfItems: Math.min(topCompaniesList.length, 20),
    itemListElement: topCompaniesList.slice(0, 20).map((c, idx) => {
      const href = employerBrandPath(c.employerKey, c.employer, inp.knownSlugs);
      const organization = buildCompanyOrganization({
        company: c.employer,
        companyKey: c.employerKey,
      }, {
        locale,
        baseUrl: BASE_URL,
        ...(href ? { fallbackUrl: `${BASE_URL}${href}` } : {}),
        knownSlugs: inp.knownEmployerProfileSlugs,
      });
      return {
        '@type': 'ListItem',
        position: idx + 1,
        item: organization,
      };
    }),
  }, WEEKLY_EMPLOYER_ORGANIZATION_SERIALIZER_OPTIONS);
  const webPageLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: t.topHubTitle,
    url: canonicalUrl,
    inLanguage: locale,
  });

  // Heading for the new commute-context section. Locale-specific.
  const commuteHeading: Record<WeeklyEmployersLocale, string> = {
    it: 'Pianifica il commuting prima di candidarti',
    en: 'Plan the commute before you apply',
    de: 'Pendelweg planen, bevor Sie sich bewerben',
    fr: "Planifier le trajet avant de postuler",
  };

  // Short above-the-fold tagline (≤120 chars) — replaces the long lede in
  // the page header. The original lede (with `${jobsCount}` / `${companiesCount}`)
  // moves to the methodology section below the action area, preserving the
  // page text content (and Semrush text-to-HTML ratio) while restoring
  // mobile-first hierarchy: H1 → tagline → tiles → CTA → city list.
  const taglineByLocale: Record<WeeklyEmployersLocale, string> = {
    it: `Indice settimanale aggiornato ogni lunedì alle 06:00 — apri la città dove vuoi candidarti.`,
    en: `Weekly index refreshed every Monday at 06:00 — open the city where you want to apply.`,
    de: `Wöchentlicher Index, jeden Montag um 06:00 aktualisiert — öffnen Sie die Stadt, wo Sie sich bewerben möchten.`,
    fr: `Index hebdomadaire mis à jour chaque lundi à 06:00 — ouvrez la ville où vous voulez postuler.`,
  };

  const topStatsHtml = `<section class="s-Bk-L3k" aria-label="${esc(copy.kickerCurrent)}">
    <div class="s-tacc">
      <div class="s-tlbl">${esc(WEEKLY_EMPLOYERS_TILE_LABELS[locale].jobs)}</div>
      <div class="s-tval" style="font-size:32px;font-weight:800;font-variant-numeric:tabular-nums">${formatLocalisedInteger(jobsCount, locale)}</div>
    </div>
    <div class="s-tok">
      <div class="s-tlbl">${esc(WEEKLY_EMPLOYERS_TILE_LABELS[locale].companies)}</div>
      <div class="s-tval" style="font-size:24px;font-variant-numeric:tabular-nums">${formatLocalisedInteger(companiesCount, locale)}</div>
    </div>
    <div class="s-tbase">
      <div class="s-tlbl">${esc(WEEKLY_EMPLOYERS_TILE_LABELS[locale].cities)}</div>
      <div class="s-tval" style="font-size:24px;font-variant-numeric:tabular-nums">${WEEKLY_EMPLOYERS_CITIES.length}</div>
    </div>
  </section>`;

  // Top hub is the TI aggregate — pass 'TI' so the legacy slug is preserved
  // (helper early-returns `cerca-lavoro-ticino`).
  const topJobBoardCtaHtml = `<p class="s-ziawP1"><a href="${esc(weeklyEmployersJobBoardPath(locale, 'TI'))}" class="s-cta" style="font-size:15px">${esc(WEEKLY_EMPLOYERS_TILE_LABELS[locale].jobBoardCta)} →</a></p>`;

  const bodyHtml = `<article class="s-xzWvwM">
  <nav class="s-bcr" aria-label="breadcrumb">
    <a href="/" class="s-bcl">${esc(copy.breadcrumbHome)}</a>
    <span> / </span>
    <span>${esc(t.topHubTitle)}</span>
  </nav>
  <header class="s-Nv0GaD">
    <p style="${HERO_EYEBROW_STYLE}">${esc(copy.kickerCurrent)} · ${esc(copy.updatedLabel)} ${dateStamp}</p>
    <h1 style="${H1_STYLE}">${esc(t.topHubH1)}</h1>
    <p style="${LEDE_STYLE}">${esc(taglineByLocale[locale])}</p>
  </header>
  ${topStatsHtml}
  ${topJobBoardCtaHtml}
  ${DRIVEBY_AD_SNIPPET}
  ${topCompaniesHtml}
  ${renderCityHubsListBlock(locale)}
  <section class="s-KZc0LQ" aria-labelledby="weTopMethodology">
    <h2 id="weTopMethodology" style="${H2_STYLE}">${esc(LINKING_COPY[locale].cityHubsTitle)} — ${esc(copy.kickerCurrent)}</h2>
    <p class="s-KwuhOL">${esc(ledeText)}</p>
    <p class="s-E7ZJqo">${esc(methodology[locale])}</p>
  </section>
  <section class="s-KZc0LQ" aria-labelledby="weTopCommute">
    <h2 id="weTopCommute" style="${H2_STYLE}">${esc(commuteHeading[locale])}</h2>
    <p class="s-E7ZJqo">${esc(commuteContext[locale])}</p>
  </section>
  <section class="s-KZc0LQ" aria-labelledby="weTopFaq">
    <h2 id="weTopFaq" style="${H2_STYLE}">${esc(copy.faqTitle)}</h2>
${faqHtml}
  </section>
  ${renderLocaleSwitcherBlock(locale, (alt) => topHubPath(alt))}
  ${renderEmployerCtaBlock(locale, 'weekly_employers_hub')}
  <section class="s-sC82IX" aria-label="advertisement">
    ${adSlotHtml('JOBLIST_END_MULTIPLEX')}
  </section>
  ${wrapHubSeoContextWeekly(locale, 'Ticino', true)}
</article>`;

  const title = buildTitleWithBrand(t.topHubTitle);
  // Pre-cut removed: clampMetaDescription (150) runs downstream and is
  // word-aware. Slicing first only handed it a string already broken
  // mid-word, which is what reached the SERP snippet.
  const description = ledeText;

  return buildSeoPageHtml({
    locale,
    title,
    description,
    canonicalUrl,
    robots: 'index,follow',
    ogType: 'website',
    ogLocale: WEEKLY_EMPLOYERS_OG_LOCALE[locale],
    hreflangHtml,
    // topCompaniesItemListLd is '' when no topCompanies were passed
    // (existing callers/tests) — filter so we never emit an empty
    // `<script type="application/ld+json"></script>` (invalid JSON-LD).
    jsonLdScripts: [breadcrumbLd, webPageLd, itemListLd, topCompaniesItemListLd, faqLd].filter(Boolean),
    ...WEEKLY_EMPLOYER_ORGANIZATION_SERIALIZER_OPTIONS,
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'job-board', activeSubTab: 'jobs' },
  });
}

function cityJobsHubPath(locale: WeeklyEmployersLocale, city: WeeklyEmployersCity): string {
  // Link back to existing city-jobs-hub (if there is one).
  // Only lugano/mendrisio/bellinzona are covered by cityJobsHub; others
  // fall back to the main job-board root for the locale.
  //
  // Phase 6 (Cathedral): section slug is canton-aware via the shared helper
  // (TI cities → legacy `cerca-lavoro-ticino`, byte-identical).
  const section = weeklyJobBoardSection(locale, cityWeeklyEmployerCanton(city));
  const prefix = WEEKLY_EMPLOYERS_LOCALE_PREFIX[locale];
  if (city === 'ticino') return `${prefix}/${section}/`.replace(/\/+/g, '/');
  const covered = new Set<WeeklyEmployersCity>(['lugano', 'mendrisio', 'bellinzona']);
  if (!covered.has(city)) return `${prefix}/${section}/`.replace(/\/+/g, '/');
  return `${prefix}/${section}/${city}/`.replace(/\/+/g, '/');
}

function employerBrandPath(
  employerKey: string | undefined,
  employerName?: string,
  knownSlugs?: ReadonlySet<string>,
): string | null {
  if (!employerKey) return null;
  const key = String(employerKey).toLowerCase();
  // Priority 1: EMPLOYER_BRANDS curated registry.
  for (const brand of Object.values(EMPLOYER_BRANDS)) {
    if (brand.brandKey === key || brand.aliases?.includes(key)) {
      return `/cerca-lavoro-ticino/azienda-${brand.brandKey}/`;
    }
  }
  // Priority 2: canonical page registry (all-known-job-slugs.json).
  if (knownSlugs && employerName) {
    const canonical = employerCanonicalHref(employerName, knownSlugs);
    if (canonical) return canonical;
  }
  return null;
}

/**
 * Per-city weekly-employers hub frontalier context. Adds 2 locale-aware
 * paragraphs to the city-level snapshot pages (companies-hiring/<city>/),
 * boosting text/HTML well above the 10% Semrush threshold without any
 * boilerplate — copy interpolates cityDisplay/jobsCount/companiesCount.
 */
/**
 * Collapsed-accordion commuter-context block used by the 3 weekly-employers
 * render paths (top hub, city hub, company×city). Pattern matches the same
 * `<details class="hub-seo-context">` accordion used elsewhere — keeps the
 * crawler-facing prose below real content per CLAUDE.md rule #14.
 */
function wrapHubSeoContextWeekly(locale: WeeklyEmployersLocale, location: string, omitCommute: boolean): string {
  const summary = ({
    it: 'Guida frontalieri: salario, permesso G, fisco, rientro',
    en: 'Cross-border guide: salary, G permit, tax, weekly return',
    de: 'Grenzgänger-Leitfaden: Lohn, G-Bewilligung, Steuer, Rückkehr',
    fr: 'Guide frontaliers : salaire, permis G, fiscalité, retour',
  } as Record<WeeklyEmployersLocale, string>)[locale];
  const inner = renderJobBoardCommuterContext({ locale, location, omitCommute });
  return `<details class="hub-seo-context s-mxdIN0">
    <summary class="s-1yn7b_">${summary}</summary>
    <div class="s-yZU6bn">
      <section class="s-p_RJwm">
        ${inner}
      </section>
    </div>
  </details>`;
}

function renderWeeklyEmployersFrontalierContext(args: {
  locale: WeeklyEmployersLocale;
  cityDisplay: string;
  isRegional: boolean;
  jobsCount: number;
  companiesCount: number;
}): string {
  const { locale, cityDisplay, isRegional, jobsCount, companiesCount } = args;
  const where = isRegional ? '' : ` a ${cityDisplay}`;
  const whereEn = isRegional ? '' : ` in ${cityDisplay}`;
  const whereDe = isRegional ? '' : ` in ${cityDisplay}`;
  const whereFr = isRegional ? '' : ` à ${cityDisplay}`;
  const copy: Record<WeeklyEmployersLocale, { h: string; p1: string; p2: string }> = {
    it: {
      h: `Come leggere la rilevazione settimanale${where} da frontaliere`,
      p1: `Le ${jobsCount} posizioni aperte distribuite su ${companiesCount} aziende${where} fotografate sopra non sono un valore statico: il delta settimanale (la differenza rispetto alla rilevazione di sette giorni fa) è il segnale più informativo per chi cerca lavoro come frontaliere. Un delta positivo significa che l'azienda sta crescendo l'organico — è la finestra temporale ottimale per inviare un CV, anche fuori dalle posizioni esattamente in linea, perché HR e responsabili di linea stanno valutando profili attivamente. Un delta zero o negativo segnala saturazione: in questi periodi conviene puntare alle multinazionali con HR centralizzato (Lonza, Helsinn, Medacta, BancaStato) che fanno hiring continuativo, mentre le PMI ticinesi assumono in modo più discontinuo. Confronta sempre il delta con i picchi storici: marzo-aprile e settembre-ottobre concentrano il 40-55 % delle assunzioni annuali nel Sottoceneri.`,
      p2: `Per ottimizzare la candidatura usa questo elenco come "lista calda" e affianca tre azioni in parallelo: (1) apri la pagina hub di ogni top employer per leggere la sezione "Informazioni per frontalieri" (Permesso G, canton di ritenuta fonte, contributi sociali) e calcola il netto reale del lordo dichiarato nel <a class="s-IjpSYt" href="/calcola-stipendio/">simulatore stipendio</a>; (2) verifica i tempi di attesa sui valichi vicini (Brogeda, Chiasso, Stabio, Gaggiolo) per stimare l'orario di arrivo a ${cityDisplay} per il colloquio o il primo giorno di lavoro; (3) per ruoli regolamentati avvia presto il riconoscimento del titolo italiano presso l’ente competente per la professione: può richiedere mesi. Quando il delta settimanale di un'azienda passa da zero a positivo per due settimane consecutive, è il segnale più forte di una fase di crescita strutturale: il momento giusto per la candidatura spontanea, non solo per le offerte pubblicate.`,
    },
    en: {
      h: `How to read the weekly figures${whereEn} as a cross-border worker`,
      p1: `The ${jobsCount} open positions across ${companiesCount} companies${whereEn} captured above are not static numbers: the weekly delta (the difference vs the figure seven days ago) is the most informative signal for cross-border job seekers. A positive delta means the company is growing headcount — that's the optimal window to send a CV, even outside exactly aligned openings, because HR and line managers are actively assessing profiles. A zero or negative delta signals saturation: in those periods focus on multinationals with centralised HR (Lonza, Helsinn, Medacta, BancaStato) that hire continuously, while Ticino SMEs hire in bursts. Always benchmark the delta against historical peaks: March-April and September-October concentrate 40-55 % of annual hires in Sottoceneri.`,
      p2: `To optimise your application use this list as a "hot list" and run three parallel actions: (1) open each top employer's hub page for the "Information for cross-border workers" section (G permit, withholding canton, social charges) and run the actual net of the advertised gross in the <a class="s-IjpSYt" href="/en/calculate-salary/">salary simulator</a>; (2) check live wait times at nearby crossings (Brogeda, Chiasso, Stabio, Gaggiolo) to size the arrival time at ${cityDisplay} for the interview or first day on site; (3) for regulated roles start the recognition of your Italian title early with the body competent for the profession: it can take months. When a company's weekly delta flips from zero to positive for two consecutive weeks, that's the strongest signal of a structural growth phase: the right moment for a speculative application, not just posted openings.`,
    },
    de: {
      h: `Wie die Wochenzahlen${whereDe} als Grenzgänger zu lesen ist`,
      p1: `Die ${jobsCount} offenen Stellen verteilt auf ${companiesCount} Unternehmen${whereDe}, die oben abgebildet sind, sind keine statischen Werte: das wöchentliche Delta (der Unterschied zum Stand vor sieben Tagen) ist das aussagekräftigste Signal für stellensuchende Grenzgänger. Ein positives Delta bedeutet, dass das Unternehmen den Personalbestand ausbaut — das ist das optimale Zeitfenster für eine Bewerbung, auch ausserhalb exakt passender Stellen, weil HR und Linienvorgesetzte aktiv Profile prüfen. Ein null oder negatives Delta signalisiert Sättigung: in diesen Phasen fokussieren Sie sich auf Multinationals mit zentralisierter HR (Lonza, Helsinn, Medacta, BancaStato), die kontinuierlich einstellen, während Tessiner KMU schubweise einstellen. Vergleichen Sie das Delta immer mit historischen Spitzen: März-April und September-Oktober konzentrieren 40-55 % der jährlichen Anstellungen im Sottoceneri.`,
      p2: `Um die Bewerbung zu optimieren, nutzen Sie diese Liste als "Hot List" und führen Sie drei Aktionen parallel aus: (1) öffnen Sie die Hub-Seite jedes Top-Arbeitgebers für den Abschnitt "Informationen für Grenzgänger" (G-Bewilligung, Quellenkanton, Sozialabgaben) und berechnen Sie das reale Netto des angegebenen Brutto im <a class="s-IjpSYt" href="/de/gehalt-berechnen/">Lohnsimulator</a>; (2) prüfen Sie die Live-Wartezeiten an den nahen Grenzübergängen (Brogeda, Chiasso, Stabio, Gaggiolo) zur Schätzung der Ankunftszeit in ${cityDisplay} für das Vorstellungsgespräch oder den ersten Arbeitstag; (3) für regulierte Rollen starten Sie die Anerkennung Ihres italienischen Titels früh bei der für den Beruf zuständigen Stelle: Das kann Monate dauern. Wenn das Wochen-Delta eines Unternehmens zwei aufeinanderfolgende Wochen von null auf positiv springt, ist das das stärkste Signal einer strukturellen Wachstumsphase: der richtige Moment für eine Initiativbewerbung, nicht nur für ausgeschriebene Stellen.`,
    },
    fr: {
      h: `Comment lire le panorama hebdomadaire${whereFr} en tant que frontalier`,
      p1: `Les ${jobsCount} postes ouverts répartis sur ${companiesCount} entreprises${whereFr} capturés ci-dessus ne sont pas des valeurs statiques : le delta hebdomadaire (la différence par rapport au panorama d'il y a sept jours) est le signal le plus informatif pour les frontaliers en recherche d'emploi. Un delta positif signifie que l'entreprise étoffe ses effectifs — c'est la fenêtre optimale pour envoyer un CV, même en dehors d'offres parfaitement alignées, car les RH et les responsables hiérarchiques évaluent activement des profils. Un delta nul ou négatif signale la saturation : dans ces périodes, concentrez-vous sur les multinationales à RH centralisée (Lonza, Helsinn, Medacta, BancaStato) qui recrutent en continu, tandis que les PME tessinoises recrutent par à-coups. Comparez toujours le delta aux pics historiques : mars-avril et septembre-octobre concentrent 40-55 % des embauches annuelles dans le Sottoceneri.`,
      p2: `Pour optimiser la candidature, utilisez cette liste comme "liste chaude" et menez trois actions en parallèle : (1) ouvrez la page hub de chaque top employeur pour la section "Informations pour les frontaliers" (permis G, canton de retenue, charges sociales) et calculez le net réel du brut affiché dans le <a class="s-IjpSYt" href="/fr/calculer-salaire/">simulateur de salaire</a> ; (2) vérifiez les temps d'attente en direct aux passages voisins (Brogeda, Chiasso, Stabio, Gaggiolo) pour estimer l'heure d'arrivée à ${cityDisplay} pour l'entretien ou le premier jour de travail ; (3) pour les rôles réglementés, lancez tôt la reconnaissance de votre titre italien auprès de l’organisme compétent pour la profession : cela peut prendre des mois. Lorsque le delta hebdomadaire d'une entreprise passe de zéro à positif pendant deux semaines consécutives, c'est le signal le plus fort d'une phase de croissance structurelle : le bon moment pour une candidature spontanée, pas seulement pour les offres publiées.`,
    },
  };
  const c = copy[locale] || copy.it;
  return `<section class="s-KZc0LQ" aria-labelledby="weeklyEmpFrontalier">
    <h2 id="weeklyEmpFrontalier" style="${H2_STYLE}">${esc(c.h)}</h2>
    <p class="s-KwuhOL">${c.p1}</p>
    <p class="s-E7ZJqo">${c.p2}</p>
  </section>`;
}

// ── Peer-city comparison (Information Gain floor, issue #7595) ───────────
//
// The leaf is one cell of a grid — one city × one week — and everything that
// told it apart from its siblings was a FIGURE. Mask no. 1 of
// `scripts/lib/informationGain.mjs` turns figures into `#` and mask no. 2
// folds the page's own name into `@`, so after masking the prose read exactly
// like the other six cities' (median IGS 4,6 % on the `it:` cohort, under the
// 5 % floor).
//
// The block below NAMES the neighbouring cities in the week's ranking, and a
// sibling's name is left standing by mask no. 2 on purpose — the doc calls a
// table naming the neighbours «differenziazione vera che deve sopravvivere
// alla misura». The window moves with the page, so the surviving names differ
// on every city of the week and on every week of the same city.

const WEEKLY_PEER_COPY: Record<
  WeeklyEmployersLocale,
  { heading: string; metricLabel: string; peerNoun: string; sourceNote: string }
> = {
  it: {
    heading: 'Come si colloca fra le città ticinesi della stessa settimana',
    metricLabel: 'annunci attivi',
    peerNoun: 'città',
    sourceNote: 'I conteggi sono quelli della settimana indicata, non del giorno della visita.',
  },
  en: {
    heading: 'Where it stands among the Ticino cities of the same week',
    metricLabel: 'active listings',
    peerNoun: 'cities',
    sourceNote: 'Counts are those of the week shown, not of the day you are reading.',
  },
  de: {
    heading: 'Die Einordnung unter den Tessiner Städten derselben Woche',
    metricLabel: 'aktive Inserate',
    peerNoun: 'Städten',
    sourceNote: 'Die Zahlen sind die der angegebenen Woche, nicht die des Besuchstags.',
  },
  fr: {
    heading: 'Le classement parmi les villes tessinoises de la même semaine',
    metricLabel: 'annonces actives',
    peerNoun: 'villes',
    sourceNote: 'Les comptages sont ceux de la semaine indiquée, pas du jour de la visite.',
  },
};

/**
 * The comparison block for one leaf, or `''` when there is nothing to compare.
 *
 * The regional `ticino` hub is NOT a peer of the six cities: it is their sum,
 * so ranking it against them would hand it rank 1 on every week by
 * construction and say nothing. It is dropped from the cohort, which also
 * means the regional page itself renders no block (its key is absent) — the
 * honest outcome, and the one `renderPeerComparison` already returns.
 */
function renderWeeklyPeerComparison(inp: WeeklyEmployersPageInputs): string {
  const { locale, city, variant, weekNum, year, peerCities } = inp;
  if (!peerCities || peerCities.length === 0) return '';

  const rows: PeerRow[] = peerCities
    .filter((peer) => peer.city !== 'ticino')
    .map((peer) => ({
      key: peer.city,
      name: WEEKLY_EMPLOYERS_CITY_DISPLAY[peer.city],
      href:
        variant === 'current'
          ? buildCurrentWeekPath(locale, peer.city)
          : buildArchiveWeekPath(locale, peer.city, weekNum, year),
      value: peer.activeJobsCount,
    }));

  const copy = WEEKLY_PEER_COPY[locale];
  return renderPeerComparison({
    locale,
    currentKey: city,
    rows,
    labels: { heading: copy.heading, metricLabel: copy.metricLabel, peerNoun: copy.peerNoun },
    formatValue: (value) => String(value),
    higherIsBetter: true,
    // Six peers only: a window of 2 either side would reach almost the whole
    // cohort and the table would be the same rows on every page again.
    windowSize: 1,
    sourceNote: copy.sourceNote,
  });
}

export function renderWeeklyEmployersPage(inp: WeeklyEmployersPageInputs): string {
  const {
    locale,
    city,
    variant,
    weekNum,
    year,
    stats,
    hasHistoricalDelta,
    canonicalPath,
    today,
    indexable,
    enableAutoStubs = false,
    distDir,
    knownSlugs,
    knownEmployerProfileSlugs,
    rootDir,
    cityLeaves,
    regionalJobs = [],
  } = inp;

  const copy = COPY[locale];
  const cityDisplay = WEEKLY_EMPLOYERS_CITY_DISPLAY[city];
  const isRegional = city === 'ticino';
  const dateStamp = today.toISOString().slice(0, 10);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;

  const h1 =
    variant === 'current'
      ? copy.h1Current(cityDisplay, isRegional)
      : copy.h1Archive(cityDisplay, weekNum, year, isRegional);
  const kicker = variant === 'current' ? copy.kickerCurrent : copy.kickerArchive;

  const companiesCount = stats.employersCount;
  const place = weeklyPlace(locale, cityDisplay, isRegional);
  const jobsCount = stats.activeJobsCount;
  const heroSummary = hasHistoricalDelta
    ? copy.heroSummary(place, companiesCount, jobsCount)
    : copy.heroSummaryNoDelta(place, companiesCount, jobsCount);
  const intro = copy.intro(place);
  const editorial = copy.editorialBlock(place);
  const methodology = copy.methodologyBlock;

  // Alternates to other locales for the same (city, variant). Shared helper
  // emits 4 locales + x-default on the canonical host.
  const hreflangPaths = WEEKLY_EMPLOYERS_LOCALES.reduce<Record<WeeklyEmployersLocale, string>>(
    (acc, alt) => {
      acc[alt] =
        variant === 'current'
          ? buildCurrentWeekPath(alt, city)
          : buildArchiveWeekPath(alt, city, weekNum, year);
      return acc;
    },
    { it: '', en: '', de: '', fr: '' },
  );
  const alternatesHtml = renderHreflangTags(hreflangPaths as HreflangPaths);

  // Single cold-start banner: shown once above the list when ALL cards are in
  // initial-data state (no historical delta available yet). Suppresses the
  // per-card "coldStart" label to avoid 20× repetition of the same sentence.
  const coldStartBannerHtml = !hasHistoricalDelta
    ? `<aside class="s-QEXgwA" role="note">${esc(copy.coldStartBanner)}</aside>`
    : '';

  // Phase 6 (Cathedral): resolve the city's canton once and reuse for every
  // section-slug / job-board path on this page. For TI cities the helper
  // early-returns the legacy slug → TI URLs stay byte-identical.
  const cityCanton = cityWeeklyEmployerCanton(city);
  const jobBoardSection = weeklyJobBoardSection(locale, cityCanton);

  // Every employer surfaced on the page gets a link: a curated brand hub when
  // one exists, otherwise the canton job-board root (a crawlable, indexed
  // page). NOT a `?q=` keyword search — robots.txt disallows `/*?q=*`, so an
  // internal `?q=` link is a "disallowed outlink" (SearchAtlas/GSC), and
  // rel="nofollow" is banned on internal links (tests/no-internal-nofollow).
  // This keeps the top-companies cards, the newcomers cards, and the advice
  // banner all clickable (no dead `<strong>` company names).
  const localePrefix = WEEKLY_EMPLOYERS_LOCALE_PREFIX[locale];
  const companyFallbackHref = (_employer: string): string =>
    `${localePrefix}/${jobBoardSection}/`.replace(/\/\/+/g, '/');
  const employerHref = (employerKey: string | undefined, employer: string): string =>
    employerBrandPath(employerKey, employer, knownSlugs) ?? companyFallbackHref(employer);

  const topCompaniesHtml = (() => {
    if (stats.topCompanies.length === 0) {
      return `<p class="s-fne6Eu">${esc(copy.topCompaniesEmpty)}</p>`;
    }
    const items = stats.topCompanies.map((c, idx) => {
      // When no historical delta exists at all, suppress the per-card
      // coldStart label (shown once above as a banner instead).
      const deltaLabel =
        !hasHistoricalDelta
          ? null
          : c.delta > 0
          ? copy.deltaPositive(c.delta)
          : copy.deltaZero;
      const href = employerHref(c.employerKey, c.employer);
      const subtitle = deltaLabel
        ? `${cityDisplay} · ${deltaLabel}`
        : cityDisplay;
      const logoSlug = c.companyLogoKey
        || companyLogoKeyForJob({ company: c.employer, companyKey: c.employerKey })
        || slugifyEmployer(c.employer);
      const explicitLogo = logoUrlForRenderedOutput(rootDir ? resolveBrandLogoUrl(rootDir, logoSlug) : null) ?? null;
      return {
        employer: {
          name: c.employer,
          companyKey: c.employerKey ?? undefined,
          companyLogoKey: c.companyLogoKey,
          logo: explicitLogo,
          rank: idx + 1,
          subtitle,
          metric: copy.jobsCountLabel(c.active),
          metricTone: c.delta > 0 ? ('success' as const) : ('default' as const),
        } satisfies EmployerCardEmployer,
        href,
      };
    });
    // Note: data-needs-editorial-review attribute is deliberately dropped in
    // this migration. The original comment confirmed no production code reads
    // it — it was an unrealized editorial tooling hook.
    const listHtml = renderEmployerCardListHtml(items, {
      locale,
      variant: 'detailed',
    });
    return `${coldStartBannerHtml}${listHtml}`;
  })();

  // Newcomers use the SAME detailed employer-card layout as the top-companies
  // section (logo · name · "first appearance" badge · openings metric), and
  // every card is clickable via `employerHref` (brand hub or job-board
  // fallback) — no more bare `<strong>` company names without a link. The
  // playful "✨ prima apparizione" badge differentiates them from the ranked
  // top employers above.
  const newcomerBadge: Record<WeeklyEmployersLocale, string> = {
    it: '✨ Prima apparizione',
    en: '✨ First appearance',
    de: '✨ Erste Erwähnung',
    fr: '✨ Première apparition',
  };
  const newcomersHtml = (() => {
    if (stats.newcomers.length === 0) {
      return `<p class="s-R4vH2z">${esc(copy.newcomersEmpty)}</p>`;
    }
    const items = stats.newcomers.map((n) => {
      const logoSlug = n.companyLogoKey
        || companyLogoKeyForJob({ company: n.employer, companyKey: n.employerKey })
        || slugifyEmployer(n.employer);
      const explicitLogo = logoUrlForRenderedOutput(rootDir ? resolveBrandLogoUrl(rootDir, logoSlug) : null) ?? null;
      return {
        employer: {
          name: n.employer,
          companyKey: n.employerKey ?? undefined,
          companyLogoKey: n.companyLogoKey,
          logo: explicitLogo,
          subtitle: `${cityDisplay} · ${newcomerBadge[locale]}`,
          metric: copy.jobsCountLabel(n.active),
          metricTone: 'accent' as const,
        } satisfies EmployerCardEmployer,
        href: employerHref(n.employerKey, n.employer),
      };
    });
    return renderEmployerCardListHtml(items, { locale, variant: 'detailed' });
  })();

  // Stats grid + advice banner (mirror of the canton-hub / border-wait
  // pattern). Tiles surface the headline data above the fold; the advice
  // banner converts the raw numbers into an opinionated next step
  // anchored to the top employer of the week. The CTA below the banner
  // links straight to the job-board pre-filtered for this city so the
  // most likely action is one tap away on mobile.
  const tileLabels = WEEKLY_EMPLOYERS_TILE_LABELS[locale];
  const weekTileValue =
    variant === 'archive'
      ? `W${weekNum} ${year}`
      : `W${getIsoWeekAndYear(today).week} ${getIsoWeekAndYear(today).year}`;
  const cityStatsHtml = `<section class="s-Bk-L3k" aria-label="${esc(kicker)}">
    <div class="s-tacc">
      <div class="s-tlbl">${esc(tileLabels.jobs)}</div>
      <div class="s-tval" style="font-size:32px;font-weight:800;font-variant-numeric:tabular-nums">${formatLocalisedInteger(jobsCount, locale)}</div>
    </div>
    <div class="s-tok">
      <div class="s-tlbl">${esc(tileLabels.companies)}</div>
      <div class="s-tval" style="font-size:24px;font-variant-numeric:tabular-nums">${formatLocalisedInteger(companiesCount, locale)}</div>
    </div>
    <div class="s-tbase">
      <div class="s-tlbl">${esc(tileLabels.week)}</div>
      <div class="s-tval" style="font-size:20px;font-variant-numeric:tabular-nums">${esc(weekTileValue)}</div>
    </div>
  </section>`;

  // Advice — derive from the top employer with the largest positive delta
  // when historical data exists; cold-start otherwise. The banner reuses
  // the OKLCH semantic tokens already in use across the site (no new
  // colour values, dark-mode-safe).
  const topGainer = hasHistoricalDelta
    ? stats.topCompanies.find((c) => c.delta > 0) ?? null
    : null;
  const cityAdviceTone = topGainer
    ? STAT_TILE_SUCCESS
    : !hasHistoricalDelta
      ? STAT_TILE_BASE
      : STAT_TILE_ACCENT;
  const cityAdviceText = topGainer
    ? variant === 'archive'
      ? tileLabels.adviceTopEmployerArchive(topGainer.employer, topGainer.delta, weekNum, year)
      : tileLabels.adviceTopEmployer(topGainer.employer, topGainer.delta)
    : !hasHistoricalDelta
      ? tileLabels.adviceColdStart
      : variant === 'archive'
        ? tileLabels.adviceStableArchive(weekNum, year)
        : tileLabels.adviceStable;
  // Link the highlighted top employer's name inside the advice sentence
  // straight to its hub (or job-board fallback) so the "focus your application
  // here" call-to-action is one tap away. `color:inherit` keeps the link
  // readable on the tinted banner background (no contrast regression); the
  // function-form replace avoids `$`-pattern interpretation in the name.
  const cityAdviceHtml = topGainer
    ? esc(cityAdviceText).replace(
        esc(topGainer.employer),
        () =>
          `<a href="${esc(employerHref(topGainer.employerKey, topGainer.employer))}" style="color:inherit;text-decoration:underline;font-weight:700">${esc(topGainer.employer)}</a>`,
      )
    : esc(cityAdviceText);
  const cityAdviceBannerHtml = stats.topCompanies.length > 0
    ? `<aside data-we-advice aria-label="${esc(tileLabels.adviceEyebrow)}" style="${cityAdviceTone};margin:0 0 18px">
      <div class="s-a8IQOM">${esc(tileLabels.adviceEyebrow)}</div>
      <p class="s-lEdUfz">${cityAdviceHtml}</p>
    </aside>`
    : '';

  // Phase 6 (Cathedral): use the city's resolved canton (computed above)
  // so the CTA + role-search URLs point at the correct per-canton job
  // board (still TI for TI cities → byte-identical).
  const cityJobBoardPath = weeklyEmployersJobBoardPath(locale, cityCanton);
  const cityCtaHtml = `<p class="s-ziawP1"><a href="${esc(cityJobBoardPath)}?city=${esc(city)}" class="s-cta" style="font-size:15px">${esc(tileLabels.cityCta(place))} →</a></p>`;

  const jobBoardSearchBase: Record<WeeklyEmployersLocale, string> = {
    it: cityJobBoardPath,
    en: cityJobBoardPath,
    de: cityJobBoardPath,
    fr: cityJobBoardPath,
  };
  // Map common role slugs to a SECTOR_HUB_KEY. Promotes the role link to
  // the canonical sector hub when available; falls back to the city job-board
  // root (crawlable) — never a robots-disallowed `?q=` keyword URL.
  const ROLE_TO_SECTOR_HUB: Record<string, SectorHubKey> = {
    infermiere: 'infermieri', infermieri: 'infermieri', nurse: 'infermieri', nurses: 'infermieri',
    pflegefachperson: 'infermieri', pflegepersonal: 'infermieri', infirmier: 'infermieri', infirmiere: 'infermieri',
    educatore: 'educatori', educatrice: 'educatori', educatori: 'educatori',
    erzieher: 'educatori', educateur: 'educatori', educateurs: 'educatori',
    ingegnere: 'ingegneri', ingegneri: 'ingegneri', engineer: 'ingegneri', ingenieur: 'ingegneri',
    autista: 'autisti', autisti: 'autisti', driver: 'autisti', fahrer: 'autisti', chauffeur: 'autisti',
    sviluppatore: 'sviluppatori', sviluppatori: 'sviluppatori', developer: 'sviluppatori',
    entwickler: 'sviluppatori', developpeur: 'sviluppatori',
    cuoco: 'ristorazione', cuochi: 'ristorazione', chef: 'ristorazione', cameriere: 'ristorazione',
    koch: 'ristorazione', kellner: 'ristorazione', cuisinier: 'ristorazione', serveur: 'ristorazione',
    'operatore-socio-sanitario': 'oss', oss: 'oss', osa: 'oss',
    pflegeassistent: 'oss', 'aide-soignant': 'oss',
    logistico: 'logistica', logistica: 'logistica', magazziniere: 'logistica',
    lagerist: 'logistica', logisticien: 'logistica',
    apprendista: 'apprendistato', apprendisti: 'apprendistato', apprenticeship: 'apprendistato',
    intern: 'apprendistato', lehrling: 'apprendistato', apprenti: 'apprendistato',
  };
  const rolesHtml =
    stats.topRoles.length > 0
      ? `<ul class="s-1K12ix">${stats.topRoles
          .map((r) => {
            const roleSlug = slugifyEmployer(r.role);
            const sectorKey = ROLE_TO_SECTOR_HUB[roleSlug.toLowerCase()];
            const roleHref = sectorKey && (SECTOR_HUB_KEYS as readonly string[]).includes(sectorKey)
              ? buildSectorHubPath(locale, sectorKey)
              : jobBoardSearchBase[locale];
            return `<li><a class="s-QTUjw9" href="${esc(roleHref)}">${esc(r.role)}</a> — ${esc(copy.jobsCountLabel(r.count))}</li>`;
          })
          .join('')}</ul>`
      : `<p class="s-R4vH2z">${esc(copy.rolesEmpty)}</p>`;

  const sectorsHtml = renderEmployersBySector(
    employersBySector(regionalJobs, locale, (job) => (
      normEmployerKey(String(job.company), job.companyKey, job.companyLogoKey)
    )),
    { locale, headingStyle: H2_STYLE, employerHref, jobsCountLabel: copy.jobsCountLabel },
  );

  // Related links: city hub + first employer brand (if present)
  const relatedLinks: string[] = [];
  relatedLinks.push(
    `<a href="${esc(cityJobsHubPath(locale, city))}" style="${LINK_ACCENT_STYLE}">${esc(copy.relatedLinksCityHub(place))}</a>`,
  );
  const firstEmployerWithBrand = stats.topCompanies.find(
    (c) => !!employerBrandPath(c.employerKey, c.employer, knownSlugs),
  );
  if (firstEmployerWithBrand) {
    const href = employerBrandPath(firstEmployerWithBrand.employerKey, firstEmployerWithBrand.employer, knownSlugs)!;
    relatedLinks.push(
      `<a href="${esc(href)}" style="${LINK_ACCENT_STYLE}">${esc(copy.relatedLinksEmployerBrand(firstEmployerWithBrand.employer))}</a>`,
    );
  }
  const relatedHtml = `<ul class="s-JYHj9f">${relatedLinks
    .map((link) => `<li>${link}</li>`)
    .join('')}</ul>`;

  // JSON-LD
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: copy.breadcrumbHome, item: `${BASE_URL}/` },
      {
        '@type': 'ListItem',
        position: 2,
        name: copy.sectionLabel,
        item: `${BASE_URL}${WEEKLY_EMPLOYERS_LOCALE_PREFIX[locale]}/${WEEKLY_EMPLOYERS_SECTION[locale]}/ticino/${WEEKLY_EMPLOYERS_CURRENT_SLUG[locale]}/`.replace(
          /([^:])\/+/g,
          '$1/',
        ),
      },
      { '@type': 'ListItem', position: 3, name: cityDisplay, item: canonicalUrl },
    ],
  });

  const itemListLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: h1,
    numberOfItems: stats.topCompanies.length,
    itemListElement: stats.topCompanies.map((c, idx) => {
      const href = employerBrandPath(c.employerKey, c.employer, knownSlugs);
      const organization = buildCompanyOrganization({
        company: c.employer,
        companyKey: c.employerKey,
      }, {
        locale,
        baseUrl: BASE_URL,
        ...(href ? { fallbackUrl: `${BASE_URL}${href}` } : {}),
        knownSlugs: knownEmployerProfileSlugs,
      });
      return {
        '@type': 'ListItem',
        position: idx + 1,
        item: organization,
      };
    }),
  }, WEEKLY_EMPLOYER_ORGANIZATION_SERIALIZER_OPTIONS);

  const webPageLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: h1,
    url: canonicalUrl,
    description: heroSummary,
    inLanguage: locale,
  });

  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: locale,
    mainEntity: [
      { '@type': 'Question', name: copy.faqHowOftenQ, acceptedAnswer: { '@type': 'Answer', text: copy.faqHowOftenA } },
      { '@type': 'Question', name: copy.faqDeltaQ, acceptedAnswer: { '@type': 'Answer', text: copy.faqDeltaA } },
      { '@type': 'Question', name: copy.faqApplyQ, acceptedAnswer: { '@type': 'Answer', text: copy.faqApplyA } },
    ],
  });

  const robots = indexable ? 'index,follow' : 'noindex,follow';
  // Phase 3A — Semrush W2 (≤60 char). Build a compact keyword-first title
  // and only append the brand suffix when it still fits the budget.
  const titleBase = weeklyEmployersHeadline(
    locale, place, companiesCount, variant === 'archive' ? `W${weekNum} ${year}` : undefined,
  );
  const cityTitleClamped = titleBase.length <= WEEKLY_HEADLINE_MAX ? titleBase : titleBase.slice(0, WEEKLY_HEADLINE_MAX).replace(/[\s,—-]+$/u, '');
  const title = buildTitleWithBrand(cityTitleClamped);
  // H1 narrative differs from title (Semrush W3): keep the locale-specific
  // verbose phrasing already in COPY[] which always carries "questa settimana"
  // / "this week" / "diese Woche" / "cette semaine".
  void h1; // h1 is already differentiated from title; declared above.
  // Pre-cut removed: clampMetaDescription (150) runs downstream and is
  // word-aware. Slicing first only handed it a string already broken
  // mid-word, which is what reached the SERP snippet.
  const description = heroSummary;

  const archiveNote =
    variant === 'archive' && !indexable
      ? `<p class="s-4vckkk">${esc(copy.archiveNoindexNote)}</p>`
      : '';
  const archiveNoindexMarker =
    variant === 'archive' && !indexable ? WEEKLY_EMPLOYERS_ARCHIVE_NOINDEX_MARKER : '';

  const bodyHtml = `${archiveNoindexMarker}<article class="s-xzWvwM">
  <nav class="s-bcr" aria-label="breadcrumb">
    <a href="/" class="s-bcl">${esc(copy.breadcrumbHome)}</a>
    <span> / </span>
    <a href="${esc(topHubPath(locale))}" class="s-bcl">${esc(copy.sectionLabel)}</a>
    <span> / </span>
    <span>${esc(cityDisplay)}</span>
  </nav>
  <header class="s-Nv0GaD">
    <p style="${HERO_EYEBROW_STYLE}">${esc(kicker)} · ${esc(copy.updatedLabel)} ${dateStamp}</p>
    <h1 style="${H1_STYLE}">${esc(h1)}</h1>
    <p style="${LEDE_STYLE}">${esc(intro)}</p>
  </header>
  ${cityStatsHtml}
  ${cityAdviceBannerHtml}
  ${cityCtaHtml}
  ${archiveNote}
  ${DRIVEBY_AD_SNIPPET}
  <section class="s-KZc0LQ" aria-labelledby="topCompanies">
    <h2 id="topCompanies" style="${H2_STYLE}"><span aria-hidden="true">🏆</span> ${esc(copy.topCompaniesTitle)}</h2>
    ${topCompaniesHtml}
  </section>
  <section class="s-KZc0LQ" aria-labelledby="newcomers">
    <h2 id="newcomers" style="${H2_STYLE}"><span aria-hidden="true">🆕</span> ${esc(copy.newcomersTitle)}</h2>
    <p class="s-tJ2IPU">${esc(copy.newcomersDesc)}</p>
    ${newcomersHtml}
  </section>
  <section class="s-KZc0LQ" aria-labelledby="roles">
    <h2 id="roles" style="${H2_STYLE}"><span aria-hidden="true">💼</span> ${esc(copy.rolesTitle)}</h2>
    ${rolesHtml}
  </section>
  ${sectorsHtml}
  ${renderWeeklyPeerComparison(inp)}
  ${renderWeeklyEmployersFrontalierContext({ locale, cityDisplay, isRegional, jobsCount, companiesCount })}
  <section class="s-GCEyQg" aria-labelledby="editorial">
    <h2 id="editorial" style="${H2_STYLE};margin:0 0 12px;font-size:18px">${esc(cityDisplay)}</h2>
    <p class="s-qWFepn">${esc(heroSummary)}</p>
    <p class="s-qWFepn">${esc(editorial)}</p>
    <p class="s-XJm5bb">${esc(methodology)}</p>
  </section>
  ${renderCompanyLeavesForCityBlock(locale, city, cityLeaves ?? [])}
  ${renderCityHubsListBlock(locale, city)}
  ${renderWeeklyArchiveListBlock(
    locale,
    city,
    inp.availableArchives ?? [],
    variant === 'archive' ? { weekNum, year } : undefined,
  )}
  ${renderLocaleSwitcherBlock(locale, (alt) => (variant === 'current' ? buildCurrentWeekPath(alt, city) : buildArchiveWeekPath(alt, city, weekNum, year)))}
  <section class="s-KZc0LQ" aria-labelledby="relatedLinks">
    <h2 id="relatedLinks" style="${H2_STYLE}">${esc(copy.relatedLinksTitle)}</h2>
    ${relatedHtml}
  </section>
  <section class="s-u4apOs" aria-labelledby="weeklyFaq">
    <h2 id="weeklyFaq" style="${H2_STYLE}">${esc(copy.faqTitle)}</h2>
    <details class="s-card" style="margin-bottom:8px">
      <summary class="s-HBR0NM">${esc(copy.faqHowOftenQ)}</summary>
      <p class="s-OCic8j">${esc(copy.faqHowOftenA)}</p>
    </details>
    <details class="s-card" style="margin-bottom:8px">
      <summary class="s-HBR0NM">${esc(copy.faqDeltaQ)}</summary>
      <p class="s-OCic8j">${esc(copy.faqDeltaA)}</p>
    </details>
    <details class="s-card" style="margin-bottom:8px">
      <summary class="s-HBR0NM">${esc(copy.faqApplyQ)}</summary>
      <p class="s-OCic8j">${esc(copy.faqApplyA)}</p>
    </details>
  </section>
  ${renderEmployerCtaBlock(locale, 'weekly_employers_city')}
  ${renderDiscoverMore(locale, WEEKLY_EMPLOYERS_DISCOVER_MORE_CTAS[locale])}
  ${generateRelatedLinksBlock(locale, 'weekly_employers', { city, weeklyCity: city })}
  <section class="s-sC82IX" aria-label="advertisement">
    ${adSlotHtml('JOBLIST_END_MULTIPLEX')}
  </section>
  ${wrapHubSeoContextWeekly(locale, cityDisplay, isRegional)}
</article>`;

  // `alternatesHtml` already includes x-default via the shared helper.
  const hreflangHtml = alternatesHtml;

  return buildSeoPageHtml({
    locale,
    title,
    description,
    canonicalUrl,
    robots,
    ogType: 'website',
    ogLocale: WEEKLY_EMPLOYERS_OG_LOCALE[locale],
    hreflangHtml,
    jsonLdScripts: [breadcrumbLd, webPageLd, itemListLd, faqLd],
    ...WEEKLY_EMPLOYER_ORGANIZATION_SERIALIZER_OPTIONS,
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'job-board', activeSubTab: 'jobs' },
  });
}

// ── Company × City page renderer (D-2 Expansion B) ────────────

export interface CompanyCityPageInputs {
  locale: WeeklyEmployersLocale;
  city: WeeklyEmployersCompanyCity;
  companySlug: string;
  variant: 'current' | 'archive';
  weekNum: number;
  year: number;
  stats: CompanyCityStats;
  hasHistoricalDelta: boolean;
  canonicalPath: string;
  today: Date;
  indexable: boolean;
  distDir?: string;
  /** Cities where the same company has a generated page in this locale.
   *  Used to keep related-links sibling cluster honest (no broken links). */
  companySiblingCities?: readonly WeeklyEmployersCompanyCity[];
  /**
   * Set of company slugs for which a canonical `/cerca-lavoro-ticino/azienda-{slug}/`
   * page exists. When omitted, only EMPLOYER_BRANDS lookups are used.
   */
  knownSlugs?: ReadonlySet<string>;
  /** Canonical slugs for the emitted `/aziende/<slug>/` employer profiles. */
  knownEmployerProfileSlugs?: ReadonlySet<string>;
  /** Repository root — enables `public/images/brands/*.png` lookup for the company logo. */
  rootDir?: string;
}

/** Localized fallback title for a linked job detail. */
const OPEN_POSITION_LABEL: Record<WeeklyEmployersLocale, string> = {
  it: 'Posizione aperta',
  en: 'Open position',
  de: 'Offene Stelle',
  fr: 'Poste ouvert',
};

function jobToJsonLd(
  job: CompanyCityActiveJob,
  employer: string,
  city: string,
  locale: WeeklyEmployersLocale = 'it',
): Record<string, unknown> | null {
  const input: JobInput = {
    id: job.slug || job.detailPath,
    slug: job.slug,
    title: job.title || OPEN_POSITION_LABEL[locale],
    description: job.description,
    company: employer,
    companySlug: job.companySlug,
    city,
    addressLocality: job.addressLocality,
    addressRegion: job.addressRegion,
    postalCode: job.postalCode,
    streetAddress: job.streetAddress,
    postingDateSource: job.postingDateSource,
    datePosted: job.datePosted,
    postedDate: job.postedDate,
    firstSeenAt: job.firstSeenAt,
    crawledAt: job.crawledAt,
    validThrough: job.validThrough,
    employmentType: job.employmentType,
    salaryMin: typeof job.salaryMin === 'number' ? job.salaryMin : null,
    salaryMax: typeof job.salaryMax === 'number' ? job.salaryMax : null,
    salaryCurrency: job.salaryCurrency,
    url: job.detailPath ? `${BASE_URL}${job.detailPath}` : undefined,
  };
  return buildJobListEntry(input, {
    locale,
    url: `${BASE_URL}${job.detailPath}`,
    baseUrl: BASE_URL,
  });
}

export function renderCompanyCityPage(inp: CompanyCityPageInputs): string {
  const {
    locale,
    city,
    companySlug,
    variant,
    weekNum,
    year,
    stats,
    hasHistoricalDelta,
    canonicalPath,
    today,
    indexable,
    distDir,
    companySiblingCities,
    knownSlugs,
    rootDir,
  } = inp;

  const copy = COPY[locale];
  const cityDisplay = WEEKLY_EMPLOYERS_CITY_DISPLAY[city];
  const employer = stats.employer || '';
  const dateStamp = today.toISOString().slice(0, 10);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;

  const h1 =
    variant === 'current'
      ? copy.companyCityH1Current(employer, cityDisplay)
      : copy.companyCityH1Archive(employer, cityDisplay, weekNum, year);

  const heroSummary = hasHistoricalDelta
    ? copy.companyCityHeroWithDelta({
        employer,
        city: cityDisplay,
        jobsCount: stats.activeJobsCount,
        delta: stats.delta,
      })
    : copy.companyCityHeroNoDelta({
        employer,
        city: cityDisplay,
        jobsCount: stats.activeJobsCount,
      });

  const topRoleLabels = stats.topRoles.map((r) => r.role);
  const intro = copy.companyCityIntro({
    employer,
    city: cityDisplay,
    topRoles: topRoleLabels,
    avgSalary: stats.avgSalary,
  });
  const editorial = copy.companyCityEditorial({
    employer,
    city: cityDisplay,
    jobsCount: stats.activeJobsCount,
    topRoles: topRoleLabels,
  });

  // hreflang alternates to the same (city, companySlug, variant) in other locales.
  // Shared helper emits 4 locales + x-default on the canonical host.
  const hreflangPaths = WEEKLY_EMPLOYERS_LOCALES.reduce<Record<WeeklyEmployersLocale, string>>(
    (acc, alt) => {
      acc[alt] =
        variant === 'current'
          ? buildCompanyCityCurrentPath(alt, city, companySlug)
          : buildCompanyCityArchivePath(alt, city, companySlug, weekNum, year);
      return acc;
    },
    { it: '', en: '', de: '', fr: '' },
  );
  const hreflangHtml = renderHreflangTags(hreflangPaths as HreflangPaths);

  // Brand logo — prefer the curated `CRAWLED_COMPANY_LOGOS` registry (same
  // source the SPA job-board uses, so cards on this page match the listing
  // exactly). Falls back to a local `public/images/brands/{slug}.png` if the
  // registry has no entry, then to the neutral building icon.
  const brandLogoSlug = stats.companyLogoKey || stats.employerKey || slugifyEmployer(employer);
  const brandLogoUrl = logoUrlForRenderedOutput(
    (CRAWLED_COMPANY_LOGOS[brandLogoSlug] as string | undefined) ??
    (rootDir ? resolveBrandLogoUrl(rootDir, brandLogoSlug) : null) ??
    resolveCompanyLogoUrl({
      company: employer,
      companyKey: stats.employerKey,
      municipalityKey: stats.municipalityKey,
      companyLogoKey: stats.companyLogoKey,
      companyDomain: stats.companyDomain,
    }),
  );
  // Inline onerror for static HTML (no React handler). Shared LOGO_IMG_ONERROR
  // falls straight to the placeholder — no Clearbit/Google-favicon hop (both
  // produce the broken-looking grey globe). See companyLogoResolver.ts.
  const headerLogoHtml = brandLogoUrl
    ? `<img class="s-xISvoQ" src="${esc(brandLogoUrl)}" alt="Logo ${esc(employer)}" width="80" height="80" loading="eager" fetchpriority="high" decoding="async" onerror="${LOGO_IMG_ONERROR}">`
    : `<span class="s-oRrysh" aria-hidden="true">${ICON_BUILDING_SVG}</span>`;

  // Job list (≤10) — rendered via the SPA-matching shared `renderJobCardHtml`
  // so the static employer×city page mirrors the in-app `<JobCard>`. Logo,
  // salary formatting, contract / posted-date / location chips, and the
  // featured / new badges all come from the shared renderer.
  //
  // Map weekly-employer `CompanyCityActiveJob.employmentType` (Schema.org tokens
  // like FULL_TIME) to the shared SPA card's lowercase contract keys. Anything
  // unknown falls through to the renderer's "other" label.
  const SCHEMA_TO_CONTRACT: Record<string, string> = {
    FULL_TIME: 'full-time',
    PART_TIME: 'part-time',
    CONTRACTOR: 'contract',
    TEMPORARY: 'temporary',
    INTERN: 'internship',
    PER_DIEM: 'temporary',
    OTHER: 'other',
  };

  const jobsListHtml =
    stats.activeJobs.length > 0
      ? `${JOB_CARD_ICON_SYMBOLS}<ol class="s-LqkLeN">${stats.activeJobs
          .map((job, idx) => {
            const cardJob: JobCardJob = {
              id: job.id,
              slug: job.canonicalSlug,
              category: job.category,
              title: job.title || `${OPEN_POSITION_LABEL[locale]} ${idx + 1}`,
              company: employer,
              companyKey: stats.employerKey,
              municipalityKey: job.municipalityKey,
              companyLogoKey: job.companyLogoKey,
              location: job.addressLocality || cityDisplay,
              addressLocality: job.addressLocality || cityDisplay,
              canton: job.addressRegion,
              contract: job.employmentType
                ? SCHEMA_TO_CONTRACT[job.employmentType] ?? 'other'
                : undefined,
              postingDateSource: job.postingDateSource,
              datePosted: job.datePosted,
              postedDate: job.postedDate,
              firstSeenAt: job.firstSeenAt,
              salaryMin: typeof job.salaryMin === 'number' ? job.salaryMin : undefined,
              salaryMax: typeof job.salaryMax === 'number' ? job.salaryMax : undefined,
              companyDomain: stats.companyDomain,
            };
            const card = renderJobCardHtml(cardJob, {
              href: job.detailPath,
              locale,
              logoUrl: brandLogoUrl ?? undefined,
            });
            // CSS counter restores the visible "1.", "2." numbering that the
            // surrounding <ol> implies (the SPA card itself has no rank prefix).
            const rankBadge = `<span class="s-BF8Fx2" aria-hidden="true">${idx + 1}</span>`;
            const li = `<li class="s-O_tf5k"><span class="s-jHHky4">${rankBadge}</span><div class="s-KGNylX">${card}</div></li>`;
            // In-feed ad after every Nth ranked job (never after the last). The
            // ad `<li role="presentation">` is excluded from the <ol> ranking
            // semantics; the visible "1./2./…" come from the explicit rankBadge,
            // so interleaving does not disturb the numbering.
            const ad =
              idx + 1 < stats.activeJobs.length && shouldPlaceInfeedAd(idx + 1)
                ? infeedAdListItemHtml()
                : '';
            return li + ad;
          })
          .join('')}</ol>`
      : `<p class="s-fne6Eu">${esc(copy.topCompaniesEmpty)}</p>`;

  // Related links (own + cross-feature via shared helper).
  const parentHubHref = buildCurrentWeekPath(locale, city);
  const cityJobsHref = cityJobsHubPath(locale, city);
  const brandHref = employerBrandPath(stats.employerKey, employer, knownSlugs);

  const ownRelated: string[] = [];
  if (brandHref) {
    ownRelated.push(
      `<li class="s-6FVpHG"><a href="${esc(brandHref)}" style="display:inline-block;padding:8px 0;${LINK_ACCENT_STYLE};font-weight:600">${esc(copy.companyCityBrandHubLabel(employer))} →</a></li>`,
    );
  }
  ownRelated.push(
    `<li class="s-6FVpHG"><a href="${esc(parentHubHref)}" style="display:inline-block;padding:8px 0;${LINK_ACCENT_STYLE};font-weight:600">${esc(copy.companyCityParentHubLabel(cityDisplay))} →</a></li>`,
  );
  ownRelated.push(
    `<li class="s-6FVpHG"><a href="${esc(cityJobsHref)}" style="display:inline-block;padding:8px 0;${LINK_ACCENT_STYLE};font-weight:600">${esc(copy.companyCityCityHubLabel(cityDisplay))} →</a></li>`,
  );

  // Sibling company-city pages for the same company (other cities).
  // Build the list of sibling cities that qualify — we rely on the calling
  // generator to pass us `stats.employerKey`, and here we just try to emit
  // links to other cities in the static hardcoded city list if a sibling
  // stats was computed upstream and pinned on `_siblingCities` (optional).
  // To keep this renderer dependency-free we expose a CSS grid of potential
  // siblings; the generator below patches the DOM when siblings exist.
  //
  // For SEO simplicity we ALWAYS emit a stub `<section id="siblings">` so
  // downstream injection is easy; the generator populates it with real
  // sibling pairs after computing the global pair list.
  const siblingsPlaceholder = '<!--SIBLING_LINKS_PLACEHOLDER-->';

  // JSON-LD
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: copy.breadcrumbHome, item: `${BASE_URL}/` },
      {
        '@type': 'ListItem',
        position: 2,
        name: copy.sectionLabel,
        item: `${BASE_URL}${WEEKLY_EMPLOYERS_LOCALE_PREFIX[locale]}/${WEEKLY_EMPLOYERS_SECTION[locale]}/ticino/${WEEKLY_EMPLOYERS_CURRENT_SLUG[locale]}/`.replace(/([^:])\/+/g, '$1/'),
      },
      {
        '@type': 'ListItem',
        position: 3,
        name: cityDisplay,
        item: `${BASE_URL}${parentHubHref}`,
      },
      { '@type': 'ListItem', position: 4, name: employer, item: canonicalUrl },
    ],
  });

  const webPageLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: h1,
    url: canonicalUrl,
    description: heroSummary,
    inLanguage: locale,
  });

  const itemListLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: h1,
    numberOfItems: stats.activeJobs.length,
    itemListElement: stats.activeJobs.map((job, idx) => {
      const jobPosting = jobToJsonLd(job, employer, cityDisplay, locale);
      return jobPosting
        ? { '@type': 'ListItem', position: idx + 1, item: jobPosting }
        : {
            '@type': 'ListItem',
            position: idx + 1,
            name: job.title || OPEN_POSITION_LABEL[locale],
            url: job.detailPath ? `${BASE_URL}${job.detailPath}` : `${BASE_URL}/`,
          };
    }),
  }, WEEKLY_EMPLOYER_ORGANIZATION_SERIALIZER_OPTIONS);

  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: locale,
    mainEntity: [
      {
        '@type': 'Question',
        name: copy.companyCityFaqWhyQ(employer),
        acceptedAnswer: {
          '@type': 'Answer',
          text: copy.companyCityFaqWhyA(employer, cityDisplay),
        },
      },
      {
        '@type': 'Question',
        name: copy.companyCityFaqHowApplyQ,
        acceptedAnswer: {
          '@type': 'Answer',
          text: copy.companyCityFaqHowApplyA(employer),
        },
      },
      {
        '@type': 'Question',
        name: copy.companyCityFaqUpdateQ,
        acceptedAnswer: { '@type': 'Answer', text: copy.companyCityFaqUpdateA },
      },
      {
        '@type': 'Question',
        name: copy.companyCityFaqTeleworkQ(employer),
        acceptedAnswer: {
          '@type': 'Answer',
          text: copy.companyCityFaqTeleworkA(employer, cityDisplay),
        },
      },
      {
        '@type': 'Question',
        name: copy.companyCityFaqEquivalenceQ,
        acceptedAnswer: {
          '@type': 'Answer',
          text: copy.companyCityFaqEquivalenceA(employer),
        },
      },
    ],
  });

  const robots = indexable ? 'index,follow' : 'noindex,follow';
  // Locale-first compact title — the 60-character landing-title cap truncates
  // from the right, so a long employer name can otherwise erase every
  // locale-specific token and make the four hreflang pages share one title.
  // The localised lead stays before the variable employer name; city and
  // employer remain the useful query terms for the page.
  const compactBase = (() => {
    const qualifier =
      variant === 'current'
        ? (locale === 'it' ? 'offerte aperte' : locale === 'en' ? 'open jobs' : locale === 'de' ? 'offene Stellen' : 'offres ouvertes')
        : `W${weekNum} ${year}`;
    const locationLead =
      locale === 'it'
        ? `Offerte di lavoro a ${cityDisplay}`
        : locale === 'en'
          ? `Jobs in ${cityDisplay}`
          : locale === 'de'
            ? `Stellenangebote in ${cityDisplay}`
            : `Emplois à ${cityDisplay}`;
    return `${locationLead} — ${employer} — ${qualifier}`;
  })();
  // Budget on ESCAPED length (capSearchStatsLandingTitle's default
  // measureLength) — cityDisplay/employer are interpolated raw and can carry
  // `&`/`<`/`>`/`"` that expand once htmlTemplate.ts's single-escape shell
  // renders the title, same class as eventsSeoPagesPlugin.ts's
  // eventDetailMetaTitle (#3589).
  const compactClamped = capSearchStatsLandingTitle(compactBase, 60).replace(/[\s,—-]+$/u, '');
  const title = buildTitleWithBrand(compactClamped);
  // Pre-cut removed: clampMetaDescription (150) runs downstream and is
  // word-aware. Slicing first only handed it a string already broken
  // mid-word, which is what reached the SERP snippet.
  const description = heroSummary;

  const archiveNote =
    variant === 'archive' && !indexable
      ? `<p class="s-4vckkk">${esc(copy.archiveNoindexNote)}</p>`
      : '';

  // Company × city stats tile + advice + CTA — same UX pattern as the
  // city hub one level up. Tiles surface jobs/topRole/week so the
  // visitor sees the headline data above the fold; the advice banner
  // reuses the localised copy already used by the city page (positive
  // delta = "top employer this week", archive = retrospective wording);
  // the CTA links to the job-board pre-filtered for this employer.
  const ccTileLabels = WEEKLY_EMPLOYERS_TILE_LABELS[locale];
  const topRoleDisplay = stats.topRoles[0]?.role ?? '';
  const ccWeekTileValue =
    variant === 'archive'
      ? `W${weekNum} ${year}`
      : `W${getIsoWeekAndYear(today).week} ${getIsoWeekAndYear(today).year}`;
  const ccTopRoleLabel: Record<WeeklyEmployersLocale, string> = {
    it: 'Ruolo top',
    en: 'Top role',
    de: 'Top-Rolle',
    fr: 'Rôle principal',
  };
  const ccStatsHtml = `<section class="s-Bk-L3k" aria-label="${esc(copy.companyCityKicker)}">
    <div class="s-tacc">
      <div class="s-tlbl">${esc(ccTileLabels.jobs)}</div>
      <div class="s-tval" style="font-size:32px;font-weight:800;font-variant-numeric:tabular-nums">${formatLocalisedInteger(stats.activeJobsCount, locale)}</div>
    </div>${topRoleDisplay
      ? `
    <div class="s-tbase">
      <div class="s-tlbl">${esc(ccTopRoleLabel[locale])}</div>
      <div class="s-tval" style="font-size:18px">${esc(topRoleDisplay)}</div>
    </div>`
      : ''}
    <div class="s-tbase">
      <div class="s-tlbl">${esc(ccTileLabels.week)}</div>
      <div class="s-tval" style="font-size:20px;font-variant-numeric:tabular-nums">${esc(ccWeekTileValue)}</div>
    </div>
  </section>`;

  const ccHasPositiveDelta = hasHistoricalDelta && stats.delta > 0;
  const ccAdviceTone = ccHasPositiveDelta
    ? STAT_TILE_SUCCESS
    : variant === 'archive'
      ? STAT_TILE_BASE
      : STAT_TILE_ACCENT;
  const ccAdviceText = ccHasPositiveDelta
    ? variant === 'archive'
      ? ccTileLabels.adviceTopEmployerArchive(employer, stats.delta, weekNum, year)
      : ccTileLabels.adviceTopEmployer(employer, stats.delta)
    : variant === 'archive'
      ? ccTileLabels.adviceStableArchive(weekNum, year)
      : ccTileLabels.adviceStable;
  // Mirror the weekly-employers hub fix: link the highlighted employer's name
  // inside the advice sentence straight to its brand hub (or job-board `?q=`
  // fallback) so the "focus here" CTA is one tap away. `color:inherit` keeps
  // the link readable on the tinted banner; the function-form replace avoids
  // `$`-pattern interpretation in the name. Only when the positive-delta copy
  // (which embeds `employer`) is in play.
  const ccEmployerHref =
    employerBrandPath(stats.employerKey, employer, knownSlugs) ??
    weeklyEmployersJobBoardPath(locale, cityWeeklyEmployerCanton(city));
  const ccAdviceHtml =
    ccHasPositiveDelta && employer
      ? esc(ccAdviceText).replace(
          esc(employer),
          () =>
            `<a href="${esc(ccEmployerHref)}" style="color:inherit;text-decoration:underline;font-weight:700">${esc(employer)}</a>`,
        )
      : esc(ccAdviceText);
  const ccAdviceBannerHtml = `<aside data-we-advice aria-label="${esc(ccTileLabels.adviceEyebrow)}" style="${ccAdviceTone};margin:0 0 18px">
    <div class="s-a8IQOM">${esc(ccTileLabels.adviceEyebrow)}</div>
    <p class="s-lEdUfz">${ccAdviceHtml}</p>
  </aside>`;

  // Phase 6 (Cathedral): per-company×city CTA points at the city's canton-
  // resolved job board (TI cities → legacy slug, byte-identical).
  const ccJobBoardPath = weeklyEmployersJobBoardPath(locale, cityWeeklyEmployerCanton(city));
  const ccCtaHtml = `<p class="s-ziawP1"><a href="${esc(ccJobBoardPath)}" class="s-cta" style="font-size:15px">${esc(ccTileLabels.cityCta(weeklyPlace(locale, `${employer} · ${cityDisplay}`, false)))} →</a></p>`;

  const bodyHtml = `<article class="s-xzWvwM">
  <nav class="s-bcr" aria-label="breadcrumb">
    <a href="/" class="s-bcl">${esc(copy.breadcrumbHome)}</a>
    <span> / </span>
    <a href="${WEEKLY_EMPLOYERS_LOCALE_PREFIX[locale]}/${WEEKLY_EMPLOYERS_SECTION[locale]}/ticino/${WEEKLY_EMPLOYERS_CURRENT_SLUG[locale]}/" class="s-bcl">${esc(copy.sectionLabel)}</a>
    <span> / </span>
    <a href="${esc(parentHubHref)}" class="s-bcl">${esc(cityDisplay)}</a>
    <span> / </span>
    <span>${esc(employer)}</span>
  </nav>
  <header class="s-PUHMVu">
    ${headerLogoHtml}
    <div class="s-4mGaO2">
      <p style="${HERO_EYEBROW_STYLE}">${esc(copy.companyCityKicker)} · ${esc(copy.updatedLabel)} ${dateStamp}</p>
      <h1 style="${H1_STYLE}">${esc(h1)}</h1>
      <p style="${LEDE_STYLE}">${esc(heroSummary)}</p>
    </div>
  </header>
  ${companyFollowMountPlaceholder({ company: employer, companyKey: stats.employerKey, locale, surface: 'employer_city', popupEligible: variant === 'current' })}
  ${ccStatsHtml}
  ${ccAdviceBannerHtml}
  ${ccCtaHtml}
  ${archiveNote}
  ${DRIVEBY_AD_SNIPPET}
  <section class="s-KZc0LQ" aria-labelledby="companyCityJobs">
    <h2 id="companyCityJobs" style="${H2_STYLE}">${esc(copy.companyCityJobsHeading(employer, cityDisplay))}</h2>
    ${jobsListHtml}
  </section>
  <section class="s-KZc0LQ" aria-labelledby="companyCityEditorial">
    <h2 id="companyCityEditorial" style="${H2_STYLE}">${esc(employer)} · ${esc(cityDisplay)}</h2>
    <p class="s-ZLNNaY">${esc(intro)}</p>
    <p class="s-E7ZJqo">${esc(editorial)}</p>
  </section>
  <section class="s-KZc0LQ" aria-labelledby="companyCityFrontalier">
    <h2 id="companyCityFrontalier" style="${H2_STYLE}">${esc(copy.companyCityFrontalierTitle(employer, cityDisplay))}</h2>
    ${copy
      .companyCityFrontalier({ employer, city: cityDisplay, jobsCount: stats.activeJobsCount })
      .map((p) => `<p class="s-ZLNNaY">${p}</p>`)
      .join('')}
  </section>
  <section class="s-KZc0LQ" aria-labelledby="companyCityMethodology">
    <h2 id="companyCityMethodology" style="${H2_STYLE}">${esc(copy.companyCityMethodologyTitle)}</h2>
    <p class="s-E7ZJqo">${esc(copy.companyCityMethodology({ employer, city: cityDisplay, jobsCount: stats.activeJobsCount, delta: stats.delta, hasHistoricalDelta }))}</p>
  </section>
  <section class="s-KZc0LQ" aria-labelledby="companyCityLinks">
    <h2 id="companyCityLinks" style="${H2_STYLE}">${esc(copy.relatedLinksTitle)}</h2>
    <ul class="s-tbOFc9">${ownRelated.join('')}<!--SIBLING_LINKS_PLACEHOLDER--></ul>
  </section>
  <section class="s-u4apOs" aria-labelledby="companyCityFaq">
    <h2 id="companyCityFaq" style="${H2_STYLE}">${esc(copy.faqTitle)}</h2>
    <details class="s-card" style="margin-bottom:8px">
      <summary class="s-HBR0NM">${esc(copy.companyCityFaqWhyQ(employer))}</summary>
      <p class="s-OCic8j">${esc(copy.companyCityFaqWhyA(employer, cityDisplay))}</p>
    </details>
    <details class="s-card" style="margin-bottom:8px">
      <summary class="s-HBR0NM">${esc(copy.companyCityFaqHowApplyQ)}</summary>
      <p class="s-OCic8j">${esc(copy.companyCityFaqHowApplyA(employer))}</p>
    </details>
    <details class="s-card" style="margin-bottom:8px">
      <summary class="s-HBR0NM">${esc(copy.companyCityFaqUpdateQ)}</summary>
      <p class="s-OCic8j">${esc(copy.companyCityFaqUpdateA)}</p>
    </details>
    <details class="s-card" style="margin-bottom:8px">
      <summary class="s-HBR0NM">${esc(copy.companyCityFaqTeleworkQ(employer))}</summary>
      <p class="s-OCic8j">${esc(copy.companyCityFaqTeleworkA(employer, cityDisplay))}</p>
    </details>
    <details class="s-card" style="margin-bottom:8px">
      <summary class="s-HBR0NM">${esc(copy.companyCityFaqEquivalenceQ)}</summary>
      <p class="s-OCic8j">${esc(copy.companyCityFaqEquivalenceA(employer))}</p>
    </details>
  </section>
  ${renderEmployerCtaBlock(locale, 'weekly_employers_company_city')}
  ${generateRelatedLinksBlock(locale, 'weekly_employer_company_city', {
    city,
    weeklyCity: city,
    companySlug,
    employer,
    companySiblingCities,
  })}
  <section class="s-sC82IX" aria-label="advertisement">
    ${adSlotHtml('JOBLIST_END_MULTIPLEX')}
  </section>
  ${wrapHubSeoContextWeekly(locale, cityDisplay, false)}
</article>`;

  return buildSeoPageHtml({
    locale,
    title,
    description,
    canonicalUrl,
    robots,
    ogType: 'website',
    ogLocale: WEEKLY_EMPLOYERS_OG_LOCALE[locale],
    hreflangHtml,
    jsonLdScripts: [breadcrumbLd, webPageLd, itemListLd, faqLd],
    ...WEEKLY_EMPLOYER_ORGANIZATION_SERIALIZER_OPTIONS,
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'job-board', activeSubTab: 'jobs' },
  });
}

/**
 * Inject sibling-city links into a company-city HTML page. Returns a new
 * string — does not mutate.
 *
 * Kept out of `renderCompanyCityPage` because sibling discovery requires
 * the full list of qualifying pairs, which only the generator has.
 */
export function injectSiblingLinks(
  html: string,
  locale: WeeklyEmployersLocale,
  companySlug: string,
  currentCity: WeeklyEmployersCompanyCity,
  siblingCities: readonly WeeklyEmployersCompanyCity[],
  employer: string,
): string {
  const copy = COPY[locale];
  if (siblingCities.length === 0) {
    return html.replace('<!--SIBLING_LINKS_PLACEHOLDER-->', '');
  }
  const items = siblingCities
    .filter((c) => c !== currentCity)
    .map((c) => {
      const href = buildCompanyCityCurrentPath(locale, c, companySlug);
      const label = copy.companyCitySiblingLabel(employer, WEEKLY_EMPLOYERS_CITY_DISPLAY[c]);
      return `<li class="s-6FVpHG"><a href="${esc(href)}" style="display:inline-block;padding:8px 0;${LINK_ACCENT_STYLE};font-weight:600">${esc(label)} →</a></li>`;
    })
    .join('');
  if (!items) {
    return html.replace('<!--SIBLING_LINKS_PLACEHOLDER-->', '');
  }
  return html.replace('<!--SIBLING_LINKS_PLACEHOLDER-->', items);
}

// ── Snapshot I/O ────────────────────────────────────────────────

/** Read all snapshots from data/jobs-snapshots-history/*.json sorted by week asc. */
export function readSnapshotHistory(rootDir: string): JobsSnapshot[] {
  const historyDir = np.join(rootDir, 'data', 'jobs-snapshots-history');
  if (!fs.existsSync(historyDir)) return [];
  const files = fs.readdirSync(historyDir).filter((f) => /^\d{4}-\d{2}\.json$/.test(f));
  const snapshots: JobsSnapshot[] = [];
  for (const file of files) {
    try {
      // large-dataset-read-ok: one weekly snapshot shard (≤14 MB, 40x under the V8 string limit)
      const raw = fs.readFileSync(np.join(historyDir, file), 'utf-8');
      const parsed = JSON.parse(raw) as JobsSnapshot;
      if (parsed && typeof parsed.week === 'string' && Array.isArray(parsed.jobs)) {
        snapshots.push(parsed);
      }
    } catch {
      // skip malformed snapshot
    }
  }
  snapshots.sort((a, b) => a.week.localeCompare(b.week));
  return snapshots;
}

/** Load all jobs from data/jobs.json + per-crawler slices. */
function loadAllJobs(rootDir: string): WeeklyCountableJob[] {
  const dataDir = np.join(rootDir, 'data');
  const stableWinners = new Map<string, WeeklyCountableJob>();
  const identityAmbiguous: WeeklyCountableJob[] = [];
  const considerJob = (value: unknown): void => {
    if (!isWeeklyCountableJob(value)) return;
    if (activeJobDetailInventoryExclusionReason(value) !== null) return;
    const job = value;
    if (!hasReliableListingIdentity(job)) {
      identityAmbiguous.push(job);
      return;
    }
    const id = listingInventoryId(job);
    const existing = stableWinners.get(id);
    if (!existing || compareActiveJobsByStableOrder(job, existing) < 0) {
      stableWinners.set(id, job);
    }
  };

  const mainPath = np.join(dataDir, 'jobs.json');
  if (fs.existsSync(mainPath)) {
    try {
      for (const value of iterateJsonArrayFile(mainPath)) {
        considerJob(value);
      }
    } catch (err) {
      // Fail closed: continuing with 0 jobs would publish empty per-canton pages
      // and report the build as healthy.
      throw new DatasetReadError('weekly-employers', mainPath, err);
    }
  }

  const sliceDir = np.join(dataDir, 'jobs', 'by-crawler');
  if (fs.existsSync(sliceDir)) {
    for (const file of listSliceFileNames(sliceDir)) {
      try {
        // Slices grow independently of the assembled corpus. Keep this
        // reader item-wise too so one large employer slice cannot create a
        // second full string + array copy during the SEO build.
        for (const value of iterateJsonArrayFile(np.join(sliceDir, file))) {
          // Held out of publication for translation (agency admission
          // threshold): not on the site, so not in its counts either.
          if (isHeldFromPublication(value)) continue;
          considerJob(value);
        }
      } catch (err) {
        throw new DatasetReadError('weekly-employers', np.join(sliceDir, file), err);
      }
    }
  }

  return [...stableWinners.values(), ...identityAmbiguous];
}

// ── Generator ───────────────────────────────────────────────────

export interface GeneratedPage {
  path: string;
  html: string;
  indexable: boolean;
  /** True for orphaned-pair redirect bridges — exempt from the MIN_INDEXABLE_WORDS
   * gate (they're deliberately noindex, so thin-content rules don't apply). */
  bridge?: boolean;
}

export interface GenerationOptions {
  rootDir: string;
  jobs: readonly WeeklyCountableJob[];
  snapshots: readonly JobsSnapshot[];
  /** Shared route-owned inventory supplied by the closeBundle pipeline. */
  jobInventory?: WeeklyEmployerJobInventory;
  today?: Date;
  enableAutoStubs?: boolean;
  /** dist directory for entry-asset resolution (omit in tests). */
  distDir?: string;
}

export interface WeeklyEmployerJobInventory {
  readonly jobs: readonly ActiveWeeklyCountableJob[];
  readonly routeOwners: ReadonlyMap<string, ActiveWeeklyCountableJob | null>;
}

/**
 * Pure generator — used by both the Vite plugin (closeBundle) and tests.
 * Returns every page ready to be written.
 */
export function generateWeeklyEmployerPages(opts: GenerationOptions): GeneratedPage[] {
  const today = opts.today ?? new Date();
  const distDir = opts.distDir;
  const { week: currentWeek, year: currentYear } = getIsoWeekAndYear(today);

  // Load company slug registry once for the entire generation run.
  const __tKnownSlugs = __weProfStart();
  const knownSlugs = loadKnownCompanySlugs(opts.rootDir);
  const knownEmployerProfileSlugs = loadKnownEmployerProfileSlugs(opts.rootDir);
  __weProfRecord('gen-known-slugs', __tKnownSlugs);

  const latestSnapshot: JobsSnapshot | null =
    opts.snapshots.length > 0 ? opts.snapshots[opts.snapshots.length - 1] : null;
  const previousSnapshot: JobsSnapshot | null =
    opts.snapshots.length > 1 ? opts.snapshots[opts.snapshots.length - 2] : null;

  const olderSnapshots = opts.snapshots.slice(0, Math.max(0, opts.snapshots.length - 1));
  const hasHistoricalDelta = opts.snapshots.length >= 2;

  // Enumerate every past archive week (excluding the current ISO week) so
  // each city hub renders one flat <a> per `settimana-NN-YYYY` page. Without
  // this list, BFS from `/` only reaches archive pages via per-employer
  // leaves (depth ≥ 5) and the `audit:max-bfs-depth` ratchet on
  // sitemap-weekly-employers.xml regresses every time a new ISO week rolls
  // in (run 25415108203: 151 vs baseline 148, all newly-rolled
  // `settimana-18-2026/<city>` URLs).
  const availableArchives = opts.snapshots
    .map((snap) => {
      const m = /^(\d{4})-(\d{2})$/.exec(snap.week);
      if (!m) return null;
      const year = Number.parseInt(m[1], 10);
      const weekNum = Number.parseInt(m[2], 10);
      if (year === currentYear && weekNum === currentWeek) return null;
      return { weekNum, year };
    })
    .filter((x): x is { weekNum: number; year: number } => x !== null)
    .sort((a, b) => (a.year !== b.year ? b.year - a.year : b.weekNum - a.weekNum));

  const pages: GeneratedPage[] = [];

  // Pre-compute per (locale × city) and per (city × employerKey) job
  // partitions ONCE. Without this, `buildCityWeeklyStats` (28 calls) and
  // `buildCompanyCityStats` (~160 calls) each re-scan the full ~2.5k job
  // array running `jobIsActive` + `jobMatchesCity` on every entry.
  const __tPartition = __weProfStart();
  const activeInventory = opts.jobInventory ?? selectActiveJobDetailInventoryWithRouteOwners(
    opts.jobs,
    resolveWeeklyJobCanton,
  );
  const weeklyJobs = activeInventory.jobs.filter((job) => resolveWeeklyJobCanton(job) === 'TI');
  const jobPartition = partitionWeeklyEmployerJobs(weeklyJobs, activeInventory.routeOwners);
  __weProfRecord('gen-partition', __tPartition);

  // Pre-enumerate qualifying (city × company) pairs once so the city-hub
  // renderer can list every per-employer leaf URL it owns. The same pair
  // list is reused below for per-leaf page generation.
  const __tPairs = __weProfStart();
  const qualifyingPairs = enumerateCompanyCityPairs(weeklyJobs, jobPartition);
  __weProfRecord('gen-pairs', __tPairs);
  const __tOrphans = __weProfStart();
  const orphanedPairs = findOrphanedCompanyCityPairs(opts.snapshots, qualifyingPairs);
  __weProfRecord('gen-orphans', __tOrphans);
  const leavesByCity = new Map<
    WeeklyEmployersCompanyCity,
    Array<{ companySlug: string; employer: string }>
  >();
  for (const pair of qualifyingPairs) {
    const list = leavesByCity.get(pair.city) ?? [];
    list.push({ companySlug: pair.companySlug, employer: pair.employer });
    leavesByCity.set(pair.city, list);
  }

  // Top hub per locale (`/aziende-che-assumono/`, `/en/companies-hiring/`,
  // `/de/unternehmen-einstellen/`, `/fr/entreprises-recrutent/`). Lists every
  // city hub in its locale + cross-links to other-locale top hubs so BFS
  // from `/` reaches the full link graph regardless of starting locale.
  const totalActiveJobs = jobPartition.byLocaleCity.get('it')?.get('ticino')?.length ?? 0;
  const totalCompanies = new Set(
    (jobPartition.byLocaleCity.get('it')?.get('ticino') || [])
      .map((j) => normEmployerKey(String(j.company || ''), j.companyKey, j.companyLogoKey))
      .filter((k) => k.length > 0),
  ).size;
  for (const locale of WEEKLY_EMPLOYERS_LOCALES) {
    const __tTop = __weProfStart();
    // 'ticino' is the regional aggregate city (jobMatchesCity matches every
    // Ticino job for it — site is Ticino-only), so its topCompanies list IS
    // the "top companies across all cities" ranking the hub needs (#4410).
    // Same signal (delta then active count) already used per-city below.
    const ticinoStats = buildCityWeeklyStats({
      city: 'ticino',
      locale,
      jobs: weeklyJobs,
      previousSnapshot,
      historicalSnapshots: olderSnapshots,
      partition: jobPartition,
      limitCompanies: 20,
    });
    const html = renderTopHubPage({
      locale,
      today,
      jobsCount: totalActiveJobs,
      companiesCount: totalCompanies,
      topCompanies: ticinoStats.topCompanies,
      knownSlugs,
      knownEmployerProfileSlugs,
      rootDir: opts.rootDir,
      hasHistoricalDelta,
      distDir,
    });
    pages.push({ path: topHubPath(locale), html, indexable: true });
    __weProfRecord('render-top-hub', __tTop);
  }

  // Current week (always emit regardless of snapshot history — degraded mode)
  for (const locale of WEEKLY_EMPLOYERS_LOCALES) {
    // Every city's stats BEFORE rendering any page: the peer-comparison block
    // of each leaf needs the whole week, and `buildCityWeeklyStats` was
    // already being called once per (locale × city) anyway (#7595).
    const statsByCity = new Map<WeeklyEmployersCity, CityWeeklyStats>(
      WEEKLY_EMPLOYERS_CITIES.map((c) => [
        c,
        buildCityWeeklyStats({
          city: c,
          locale,
          jobs: weeklyJobs,
          previousSnapshot,
          historicalSnapshots: olderSnapshots,
          partition: jobPartition,
        }),
      ]),
    );
    const peerCities = WEEKLY_EMPLOYERS_CITIES.map((c) => ({
      city: c,
      activeJobsCount: statsByCity.get(c)!.activeJobsCount,
    }));

    for (const city of WEEKLY_EMPLOYERS_CITIES) {
      const __tCur = __weProfStart();
      const stats = statsByCity.get(city)!;
      const canonicalPath = buildCurrentWeekPath(locale, city);
      const cityLeaves =
        city === 'ticino' ? [] : leavesByCity.get(city as WeeklyEmployersCompanyCity) ?? [];
      const html = renderWeeklyEmployersPage({
        locale,
        city,
        variant: 'current',
        weekNum: currentWeek,
        year: currentYear,
        stats,
        hasHistoricalDelta,
        canonicalPath,
        today,
        indexable: true,
        enableAutoStubs: opts.enableAutoStubs,
        distDir,
        knownSlugs,
        knownEmployerProfileSlugs,
        rootDir: opts.rootDir,
        cityLeaves,
        regionalJobs: city === 'ticino' ? jobPartition.byLocaleCity.get(locale)?.get(city) : undefined,
        availableArchives,
        peerCities,
      });
      pages.push({ path: canonicalPath, html, indexable: true });
      __weProfRecord('render-current-week', __tCur);
    }
  }

  // Archive pages — require ≥2 historical snapshots
  if (opts.snapshots.length >= 2) {
    // Sort snapshots desc by ISO week key; index newest first so we mark oldest as noindex.
    const sortedDesc = [...opts.snapshots].sort((a, b) => b.week.localeCompare(a.week));
    for (let i = 0; i < sortedDesc.length; i++) {
      const snap = sortedDesc[i];
      const m = /^(\d{4})-(\d{2})$/.exec(snap.week);
      if (!m) continue;
      const year = Number.parseInt(m[1], 10);
      const weekNum = Number.parseInt(m[2], 10);

      // Do NOT emit an archive for the current ISO week (it's covered by
      // the current-week page). This keeps one canonical URL per week.
      if (year === currentYear && weekNum === currentWeek) continue;

      // Index only the most-recent 12 archive weeks.
      const indexable = i < WEEKLY_EMPLOYERS_INDEXABLE_WEEKS;

      // For archives, "stats" reflect jobs as they were at snapshot time —
      // we derive them from the snapshot rows (not jobs.json, which represents
      // the current week). The previous-week snapshot for delta is the next
      // older one in the sorted list.
      const prevForArchive = sortedDesc[i + 1] ?? null;

      // Build "virtual jobs" from the snapshot so buildCityWeeklyStats can
      // reuse the same aggregation logic. Snapshot rows have 'employer',
      // 'city', 'role' — map to the WeeklyCountableJob shape.
      const virtualJobs: WeeklyCountableJob[] = snap.jobs.map((row, idx) => ({
        slug: row.slug || `snap-${snap.week}-${idx}`,
        title: row.role || 'Posizione',
        company: row.employer,
        companyKey: row.employerKey,
        companyLogoKey: row.companyLogoKey,
        location: row.city,
        addressLocality: row.city,
        postingDateSource: row.postingDateSource,
        postedDate: row.postedAt,
        // Force "active" to pass filter: supply 60-word description so
        // jobIsActive() is true in every locale.
        description:
          'Dato storico: questa offerta era attiva nella settimana ' +
          snap.week +
          ' secondo i dati pubblicati dai job-board monitorati. Utile per ricostruire il trend settimanale della settimana indicata e confrontare la dinamica delle aziende sul territorio.',
      }));

      for (const locale of WEEKLY_EMPLOYERS_LOCALES) {
        // Same pre-pass as the current week: the archived week is a cohort too,
        // and its ranking is the one that week had (#7595).
        const activeLocaleJobs = uniqueActiveJobsForLocale(virtualJobs, locale);
        const statsByCity = new Map<WeeklyEmployersCity, CityWeeklyStats>(
          WEEKLY_EMPLOYERS_CITIES.map((c) => [
            c,
            buildCityWeeklyStats({
              city: c,
              locale,
              jobs: virtualJobs,
              activeLocaleJobs,
              previousSnapshot: prevForArchive,
              historicalSnapshots: sortedDesc.slice(i + 2),
            }),
          ]),
        );
        const peerCities = WEEKLY_EMPLOYERS_CITIES.map((c) => ({
          city: c,
          activeJobsCount: statsByCity.get(c)!.activeJobsCount,
        }));

        for (const city of WEEKLY_EMPLOYERS_CITIES) {
          const __tArc = __weProfStart();
          const stats = statsByCity.get(city)!;
          const canonicalPath = buildArchiveWeekPath(locale, city, weekNum, year);
          const html = renderWeeklyEmployersPage({
            locale,
            city,
            variant: 'archive',
            weekNum,
            year,
            stats,
            hasHistoricalDelta: prevForArchive !== null,
            canonicalPath,
            today,
            indexable,
            enableAutoStubs: opts.enableAutoStubs,
            distDir,
            knownSlugs,
            knownEmployerProfileSlugs,
            rootDir: opts.rootDir,
            availableArchives,
            peerCities,
          });
          pages.push({ path: canonicalPath, html, indexable });
          __weProfRecord('render-archive-week', __tArc);
        }
      }
    }
  }

  // ── D-2 Expansion B: per-company × per-city pages ──────────────
  // Runs AFTER the city-level loop so we can lean on the latest snapshot
  // as the "previous week" for delta. Skipped for the regional "ticino"
  // hub (already covered by per-city pages). Reuses the pair list already
  // enumerated above for the city-hub `cityLeaves` injection.
  const pairs = qualifyingPairs;

  // Pass 1: compute stats per (pair, locale) to know which pages will be
  // generated. Both the older <!--SIBLING_LINKS_PLACEHOLDER--> block and the
  // shared 3-cluster related-links block (which renders a `sibling` cluster
  // via `pickSiblingCities`) need to be constrained to real pages to avoid
  // broken cross-city links.
  type PairLocaleKey = string;
  const pairLocaleStats = new Map<PairLocaleKey, ReturnType<typeof buildCompanyCityStats>>();
  const pairLocaleKey = (companySlug: string, city: WeeklyEmployersCompanyCity, locale: WeeklyEmployersLocale) =>
    `${companySlug}::${city}::${locale}`;
  for (const pair of pairs) {
    for (const locale of WEEKLY_EMPLOYERS_LOCALES) {
      const __tP1 = __weProfStart();
      const stats = buildCompanyCityStats({
        city: pair.city,
        companySlug: pair.companySlug,
        employerKey: pair.employerKey,
        locale,
        jobs: weeklyJobs,
        previousSnapshot,
        partition: jobPartition,
      });
      pairLocaleStats.set(pairLocaleKey(pair.companySlug, pair.city, locale), stats);
      __weProfRecord('companycity-pass1-stats', __tP1);
    }
  }

  // Build per-locale sibling map from the eligible pairs.
  const siblingsByLocaleCompany = new Map<string, Map<string, WeeklyEmployersCompanyCity[]>>();
  for (const locale of WEEKLY_EMPLOYERS_LOCALES) {
    siblingsByLocaleCompany.set(locale, new Map());
  }
  for (const pair of pairs) {
    for (const locale of WEEKLY_EMPLOYERS_LOCALES) {
      if (!pairLocaleStats.get(pairLocaleKey(pair.companySlug, pair.city, locale))) continue;
      const localeMap = siblingsByLocaleCompany.get(locale)!;
      const list = localeMap.get(pair.companySlug) ?? [];
      list.push(pair.city);
      localeMap.set(pair.companySlug, list);
    }
  }

  // Pass 2: render each eligible page with the correct sibling list baked in,
  // then patch the legacy sibling-placeholder for the in-page sibling section.
  for (const pair of pairs) {
    for (const locale of WEEKLY_EMPLOYERS_LOCALES) {
      const stats = pairLocaleStats.get(pairLocaleKey(pair.companySlug, pair.city, locale));
      if (!stats) continue;
      const __tP2 = __weProfStart();
      const canonicalPath = buildCompanyCityCurrentPath(
        locale,
        pair.city,
        pair.companySlug,
      );
      const companySiblingCities =
        siblingsByLocaleCompany.get(locale)?.get(pair.companySlug) ?? [];
      let html = renderCompanyCityPage({
        locale,
        city: pair.city,
        companySlug: pair.companySlug,
        variant: 'current',
        weekNum: currentWeek,
        year: currentYear,
        stats,
        hasHistoricalDelta,
        canonicalPath,
        today,
        indexable: true,
        distDir,
        companySiblingCities,
        knownSlugs,
        knownEmployerProfileSlugs,
        rootDir: opts.rootDir,
      });
      html = injectSiblingLinks(
        html,
        locale,
        pair.companySlug,
        pair.city,
        companySiblingCities,
        stats.employer,
      );
      pages.push({ path: canonicalPath, html, indexable: true });
      __weProfRecord('render-company-city-page', __tP2);
    }
  }

  // Orphaned pairs: qualified in a past snapshot, don't qualify this build.
  // Bridge every locale's canonical path to the still-live city hub instead
  // of letting cleanNamespaces() turn the URL into a 404.
  for (const orphan of orphanedPairs) {
    for (const locale of WEEKLY_EMPLOYERS_LOCALES) {
      const canonicalPath = buildCompanyCityCurrentPath(locale, orphan.city, orphan.companySlug);
      const html = renderOrphanCompanyCityBridge(locale, orphan.city, orphan.employer);
      pages.push({ path: canonicalPath, html, indexable: false, bridge: true });
    }
  }

  return pages;
}

// ── Vite plugin ─────────────────────────────────────────────────

interface PluginResult {
  pagesWritten: number;
  currentWeekPages: number;
  archivePages: number;
  companyCityPages: number;
  orphanBridgePages: number;
  skippedForWordCount: number;
  bridgesWritten: number;
  degradedMode: boolean;
}

export type WeeklyEmployersPlugin = Omit<Plugin, 'closeBundle'> & {
  closeBundle: () => Promise<void>;
};

export function weeklyEmployersPlugin(rootDir: string): WeeklyEmployersPlugin {
  const plugin = {
    name: 'weekly-employers-pages',
    apply: 'build',
    closeBundle: async () => {
      if (process.env.SKIP_WEEKLY_EMPLOYERS === '1') {
        console.log(
          '\x1b[33m[weekly-employers]\x1b[0m Skipped (SKIP_WEEKLY_EMPLOYERS=1)',
        );
        return;
      }
      const distDir = np.resolve(rootDir, 'dist');
      // BUILD_DATE_STAMP is minted once in matrix-setup and shared by every
      // locale leg; the process clock could split current/archive pages at UTC
      // midnight.
      const today = buildWeeklyEmployersDate(BUILD_DATE_STAMP);

      // Ext3 task 3 — wipe owned namespaces before regeneration so last
      // build's company×city pages don't linger after employer drops out
      // of the pairs list (the thin-content guard used to leave empty
      // directories behind — see PLAN-SPRINT-1-TECH-FIXES-EXTENSION-3 §3).
      const __tCleanup = __weProfStart();
      cleanNamespaces(distDir, [
        'aziende-che-assumono',
        'en/companies-hiring',
        'de/unternehmen-einstellen',
        'fr/entreprises-recrutent',
      ]);
      cleanSitemapFiles(distDir, ['sitemap-weekly-employers.xml']);
      __weProfRecord('cleanup', __tCleanup);

      // `dateStamp` is fixed once per build and baked into sitemap <lastmod>.
      const dateStamp = today.toISOString().slice(0, 10);

      const __tLoadJobs = __weProfStart();
      const allJobs = loadAllJobs(rootDir);
      __weProfRecord('load-jobs', __tLoadJobs);
      // Pass the full Swiss corpus into the page generator. It resolves
      // global stable-ID and detail-route ownership first, then limits the
      // weekly employer family to its published TI pages.
      const activeInventory = selectActiveJobDetailInventoryWithRouteOwners(
        allJobs,
        resolveWeeklyJobCanton,
      );
      const __tLoadSnap = __weProfStart();
      const snapshots = readSnapshotHistory(rootDir);
      __weProfRecord('load-snapshots', __tLoadSnap);
      const degraded = snapshots.length < 2;

      if (degraded) {
        console.log(
          `\x1b[33m[weekly-employers]\x1b[0m DEGRADED MODE: ${snapshots.length} snapshot(s) in history — generating current-week pages without delta. Archives will appear once ≥2 snapshots exist.`,
        );
      }

      const enableAutoStubs = process.env.ENABLE_AUTO_EMPLOYER_STUBS === '1';
      const __tGen = __weProfStart();
      const pages = generateWeeklyEmployerPages({
        rootDir,
        jobs: allJobs,
        snapshots,
        jobInventory: activeInventory,
        today,
        enableAutoStubs,
        distDir,
      });
      __weProfRecord('generate-pages', __tGen);

      const collector = new WriteCollector({
        distDir,
        skipExisting: false,
        pluginName: 'weeklyEmployersPlugin',
      });

      let currentWeekCount = 0;
      let archiveCount = 0;
      let companyCityCount = 0;
      let orphanBridgeCount = 0;
      let skipped = 0;
      let bridgesWritten = 0;
      // Paths that should land in sitemap-weekly-employers.xml. Only indexable
      // pages (current-week + last-12-weeks archives) are listed — noindex
      // archives stay reachable but are excluded from the sitemap to keep
      // crawl budget focused on fresh content.
      const indexableSitemapPaths: string[] = [];

      // Classify by path — archive paths contain "settimana-NN-YYYY" etc.
      const archiveRe = /\/(?:settimana|week|woche|semaine)-\d{2}-\d{4}\/?$/;

      for (const page of pages) {
        const __tPage = __weProfStart();
        // Orphaned-pair redirect bridges are deliberately noindex and tiny —
        // the thin-content gate exists to keep indexed pages substantial, not
        // to block a redirect stub from reaching crawlers still hitting it.
        if (!page.bridge) {
          const words = countHtmlBodyWords(page.html);
          if (words < MIN_INDEXABLE_WORDS) {
            skipped++;
            console.warn(
              `[weekly-employers] thin content (${words} words) for ${page.path} — bridging`,
            );
            const outDir = np.join(distDir, page.path.replace(/^\/+/, ''));
            collector.add(np.join(outDir, 'index.html'), renderGuideHubBridge(page.path));
            bridgesWritten++;
            __weProfRecord('process-page', __tPage);
            continue;
          }
        }
        const outDir = np.join(distDir, page.path.replace(/^\/+/, ''));
        collector.add(np.join(outDir, 'index.html'), page.html);
        // Company × city pages have 4 segments after the locale prefix (section,
        // city, companySlug, when) vs. 3 segments for city-only pages. Use the
        // parse helper so we don't re-derive the rule.
        const companyCityMatch = parseCompanyCityPath(page.path);
        if (page.bridge) orphanBridgeCount++;
        else if (companyCityMatch) companyCityCount++;
        else if (archiveRe.test(page.path)) archiveCount++;
        else currentWeekCount++;
        if (page.indexable) indexableSitemapPaths.push(page.path);
        __weProfRecord('process-page', __tPage);
      }

      const __tFlush = __weProfStart();
      const written = await collector.flush();
      __weProfRecord('flush', __tFlush);

      // ── Emit sitemap-weekly-employers.xml ───────────────────────
      // Auto-discovered by sitemapAliasPlugin into dist/sitemap.xml.
      if (indexableSitemapPaths.length > 0) {
        const __tSitemap = __weProfStart();
        try {
          const urlEntries = indexableSitemapPaths
            .map((p) => {
              // Current-week pages update weekly; archives update monthly.
              const isCurrent = !archiveRe.test(p);
              const changefreq = isCurrent ? 'weekly' : 'monthly';
              const priority = isCurrent ? '0.8' : '0.5';
              return `  <url>\n    <loc>${BASE_URL}${p}</loc>\n    <changefreq>${changefreq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`;
            })
            .join('\n');
          const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urlEntries}
</urlset>
`;
          const sitemapPath = np.join(distDir, 'sitemap-weekly-employers.xml');
          fs.writeFileSync(sitemapPath, sitemapXml, 'utf-8');
          console.log(
            `\x1b[36m[weekly-employers]\x1b[0m Wrote sitemap-weekly-employers.xml (${indexableSitemapPaths.length} URLs)`,
          );
        } catch (err) {
          console.warn(
            '[weekly-employers] failed to write sitemap-weekly-employers.xml',
            err,
          );
        }
        __weProfRecord('sitemap-write', __tSitemap);
      }

      const result: PluginResult = {
        pagesWritten: written,
        currentWeekPages: currentWeekCount,
        archivePages: archiveCount,
        companyCityPages: companyCityCount,
        orphanBridgePages: orphanBridgeCount,
        skippedForWordCount: skipped,
        bridgesWritten,
        degradedMode: degraded,
      };

      console.log(
        `\x1b[36m[weekly-employers]\x1b[0m Generated ${result.currentWeekPages} current-week + ${result.archivePages} archive + ${result.companyCityPages} company×city + ${result.orphanBridgePages} orphan-bridge pages (skipped ${result.skippedForWordCount}, bridged ${result.bridgesWritten}) — degraded=${result.degradedMode}`,
      );

      // ── P2.S1: per-canton CH-wide "companies hiring" pages ────────
      // Iterates `listEligibleChCantons(index)` (TI excluded; cantons
      // above MIN_JOBS_FOR_CANTON_PAGE). One page per (canton × locale),
      // noindex,follow initially.
      try {
        const { emitChCantonEmployersPages } = await import('./weeklyEmployersChCantonPages');
        const r = await emitChCantonEmployersPages({
          rootDir,
          distDir,
          jobs: activeInventory.jobs,
          routeOwners: activeInventory.routeOwners,
        });
                console.log(
          `\x1b[36m[weekly-employers]\x1b[0m P2.S1 emitted ${r.cantonsEmitted.length} per-canton locale page(s) (+${r.bridgesWritten} below-floor bridges)`,
        );
        if (r.cantonsSkipped.length > 0) {
          const skipped = r.cantonsSkipped
            .filter((s) => s.jobsCount > 0)
            .map((s) => `${s.code}/${s.locale}:${s.jobsCount}`)
            .join(', ');
          if (skipped) {
            console.log(`[weekly-employers] P2.S1 skipped (below 5 jobs, bridged): ${skipped}`);
          }
        }
      } catch (err) {
        console.warn('[weekly-employers] P2.S1 per-canton emit failed:', err);
      }

      // Per-category profile summary in normal profiled CI builds; local opt-out:
      // WEEKLY_EMPLOYERS_PROFILE=0.
      __weProfPrint();
    },
  } satisfies Plugin;
  return plugin;
}

/**
 * Test-only export — renders just the top-companies section for a given
 * locale and synthetic top-companies array. Uses the same canonical
 * renderEmployerCardListHtml (detailed variant) path as the production page,
 * with sane defaults for fields not needed by tests.
 */
export function renderTopCompaniesSectionForTest(
  locale: WeeklyEmployersLocale,
  topCompanies: ReadonlyArray<{
    employer: string;
    employerKey?: string | null;
    companyLogoKey?: string | null;
    active: number;
    delta: number;
  }>,
): string {
  const copy = COPY[locale];
  const cityDisplay = 'Test City';
  const hasHistoricalDelta = true;
  const jobBoardSection = 'cerca-lavoro-ticino'; // cathedral-allow: test-only fixture in renderTopCompaniesSectionForTest (TI is the original IT slug)
  const localePrefix = WEEKLY_EMPLOYERS_LOCALE_PREFIX[locale];

  if (topCompanies.length === 0) {
    return `<p>${copy.topCompaniesEmpty}</p>`;
  }
  const items = topCompanies.map((c, idx) => {
    const companyFallbackHref =
      (`${localePrefix}/${jobBoardSection}/`).replace(/\/\/+/g, '/');
    const deltaLabel =
      !hasHistoricalDelta
        ? null
        : c.delta > 0
        ? copy.deltaPositive(c.delta)
        : copy.deltaZero;
    const subtitle = deltaLabel
      ? `${cityDisplay} · ${deltaLabel}`
      : cityDisplay;
    return {
      employer: {
        name: c.employer,
        companyKey: c.employerKey ?? undefined,
        companyLogoKey: c.companyLogoKey,
        logo: null,
        rank: idx + 1,
        subtitle,
        metric: copy.jobsCountLabel(c.active),
        metricTone: c.delta > 0 ? ('success' as const) : ('default' as const),
      } satisfies EmployerCardEmployer,
      href: companyFallbackHref,
    };
  });
  return renderEmployerCardListHtml(items, { locale, variant: 'detailed' });
}
