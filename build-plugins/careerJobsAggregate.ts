import { resolveReportedPostingDate } from '../scripts/lib/job-posting-date.mjs';
import { readJobsArrayStrict } from './shared/readJobsDatasetStrict';
/**
 * Build-time aggregator for the 4 career-landing topic pages (template B).
 *
 * Unlike `professionJobsAggregate` (clean per-mestiere title matching), the
 * career landings target topic-level concepts:
 *
 *   - agenzie-del-lavoro-lugano      → listings published by staffing agencies
 *   - concorsi-pubblici-lugano       → cantonal/communal/parastatale jobs
 *   - stage-lugano                   → internships in Lugano area
 *   - contratti-lavoro-frontalieri   → editorial (G-permit contracts)
 *
 * Each aggregator returns a shape that mirrors `ProfessionJobsSnapshot` so
 * the renderer can reuse the template-B primitives (stat tiles + featured
 * cards + employer grid). When a topic has no matching jobs the snapshot has
 * empty featured/employer fields and the renderer suppresses the section.
 *
 * Module-level cache keyed by `rootDir`. Read-only by design.
 */

import { classifyTrainingRole } from '../scripts/lib/training-role.mjs';
import { hasKnownStaffingBrandAlias } from '../scripts/lib/staffing-brand-aliases.mjs';
import {
  CAREER_LOCALES,
  type CareerLocale,
} from './careerLandingsData';
import { resolveJobCanton } from './shared/cantonSection';
import { reportedSalarySummary, type ReportedSalarySummary } from './shared/realSalaryMedian';
import { firstParsableMs } from './shared/firstParsableDate';
import { SECTION_LEGACY_TI_ROOT } from './shared/cantonSection';
import { normalizeCitySlug } from './shared/cantonResolvers.mjs';
import { countEmployers, topEmployersByAds } from './shared/employerCounts';
import { selectLiveListingInventory } from '../scripts/lib/active-job-liveness.mjs';
import { activeJobPersistedSlugForLocale } from '../scripts/lib/active-job-route-slug.mjs';
import {
  isPublicSectorEmployerJob,
  selectPublicSectorListings,
  type PublicListing,
} from './shared/publicSectorListings';

export { isPublicSectorEmployerJob };

// ── Types ────────────────────────────────────────────────────────────────────

/** Subset of jobs.json record fields used by the aggregators. */
interface JobRecord {
  id?: string;
  slug?: string;
  slugByLocale?: Partial<Record<CareerLocale, string>>;
  title?: string;
  titleByLocale?: Partial<Record<CareerLocale, string>>;
  company?: string;
  companyKey?: string;
  companyDomain?: string;
  contract?: string;
  category?: string;
  sector?: string;
  addressLocality?: string;
  canton?: string;
  salaryMin?: number | null;
  salaryMax?: number | null;
  currency?: string;
  salarySource?: string;
  postingDateSource?: string;
  datePosted?: string;
  postedDate?: string;
  firstSeenAt?: string;
  featured?: boolean;
  employmentType?: string;
  url?: string;
  applyUrl?: string;
  expiredAt?: string;
  sourceUrl?: string;
  sourceIdentity?: string;
  deadline?: string;
  description?: string;
  validThrough?: string;
  validThroughSource?: string;
  crawledAt?: string;
}

export interface CareerFeaturedJob {
  readonly id: string;
  readonly title: string;
  readonly titleByLocale: Partial<Record<CareerLocale, string>>;
  readonly company: string;
  readonly companyKey: string | null;
  readonly companyDomain: string | null;
  readonly city: string;
  readonly addressLocality: string | null;
  readonly canton: string | null;
  readonly contract: string | null;
  readonly salaryMin: number | null;
  readonly salaryMax: number | null;
  readonly salarySource?: string;
  readonly currency?: string;
  readonly postingDateSource?: string;
  readonly datePosted?: string | null;
  readonly postedDate: string;
  readonly firstSeenAt?: string;
  readonly daysAgo: number;
  readonly slug: string;
  readonly slugByLocale: Partial<Record<CareerLocale, string>>;
  readonly employmentType: string | null;
  readonly url: string | null;
}

export interface CareerEmployer {
  readonly name: string;
  /** Live job count of the employer; null when unknown. */
  readonly count: number | null;
}

export interface CareerJobsSnapshot {
  /** Primary count for the stat-tile headline (matching jobs or curated entries). */
  readonly liveCount: number;
  /** Jobs first seen / posted in the last 30 days (NaN-safe: 0 when unknown). */
  readonly fresh30Count: number;
  /** Median annual gross CHF salary from baseSalary midpoints — null when sparse. */
  readonly medianSalaryChf: number | null;
  readonly reportedSalary?: ReportedSalarySummary;
  /** Top 3 freshest jobs (featured first), max 3. Empty when the topic isn't crawled. */
  readonly featured: readonly CareerFeaturedJob[];
  /** Distinct employers behind `liveCount`, each counted once whatever name its ads carry. */
  readonly employerCount?: number;
  /** Top 6 employers by open listings. */
  readonly topEmployers: readonly CareerEmployer[];
  /** Number of top cities (used by the contracts landing). */
  readonly topCities: readonly string[];
  /** Open public-body listings, one table row each; `liveCount` counts exactly these. */
  readonly competitionNotices?: readonly CompetitionNotice[];
  /** Last known listings of sources not read recently: shown with their date, not counted. */
  readonly unverifiedNotices?: readonly CompetitionNotice[];
  readonly dataCollectedAt?: string | null;
}

// ── Constants ────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;

/**
 * Lugano-area city regex — matches the city name in `addressLocality` and
 * common variants. Used to scope the public-sector and intern aggregators
 * (the keyword cluster targets Lugano specifically, not all of Ticino).
 */
const LUGANO_AREA_REGEX =
  /\b(lugano|paradiso|massagno|breganzona|viganello|pregassona|sorengo|savosa|porza|cureggia|cassarate|pambio|carona|gandria)\b/i;

/**
 * Match an employer-classified public-sector job to its structured locality.
 * Exact locality matching keeps a city query from inheriting the aggregator's
 * broader canton-level fallback when no locality is known.
 */
export function isPublicSectorJobInCity(
  job: Pick<JobRecord, 'company' | 'companyKey' | 'addressLocality'>,
  city: string,
): boolean {
  const locality = String(job.addressLocality ?? '').trim();
  return Boolean(
    locality
    && city.trim()
    && normalizeCitySlug(locality) === normalizeCitySlug(city),
  ) && isPublicSectorEmployerJob(job);
}

/** Internship matcher — covers IT/EN/DE/FR title variants + INTERN employment type. */
const INTERN_TITLE_REGEX =
  /\b(stage(?:\s|$|s)|stagiaire|stagista|tirocini|tirocinio|praktikum|praktikant|internship|intern(?:\s|$)|trainee|tirocinant)/i;

/**
 * Staffing agencies are recognised by employer name: the shared brand aliases
 * plus the national brands and the wordings that name the activity itself.
 */
const STAFFING_COMPANY_REGEX =
  /\b(adecco|manpower|randstad|kelly\s*services|interiman|trenkwalder|robert\s*half|page\s*personnel|ok\s*job|opus\s*personal|interim|temporar\w*|personaldienst\w*|personalvermittlung|personalverleih)\b/i;

function isStaffingAgencyJob(job: JobRecord): boolean {
  const company = job.company ?? '';
  return STAFFING_COMPANY_REGEX.test(company) || hasKnownStaffingBrandAlias(company);
}

// ── Cache + load ─────────────────────────────────────────────────────────────

let _cache: {
  rootDir: string;
  staffing: CareerJobsSnapshot;
  publicSector: CareerJobsSnapshot;
  internship: CareerJobsSnapshot;
  frontaliereContract: CareerJobsSnapshot;
} | null = null;

function loadJobs(rootDir: string): readonly JobRecord[] {
  // Fail closed: an unreadable dataset aborts the build instead of yielding 0 jobs.
  return readJobsArrayStrict<JobRecord>(rootDir, 'career-aggregate');
}

export interface CompetitionNotice {
  readonly title: string;
  readonly titleByLocale?: Partial<Record<CareerLocale, string>>;
  readonly organization?: string | null;
  /** `YYYY-MM-DD` as stated by the source; empty when it states none. */
  readonly deadline?: string | null;
  readonly url?: string;
  readonly slug?: string;
  readonly slugByLocale?: Partial<Record<CareerLocale, string>>;
  /** `YYYY-MM-DD` of the last crawl that saw the listing on its source. */
  readonly verifiedOn?: string;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

// Canonical `job.title` only — deliberately excludes `titleByLocale`. This
// haystack feeds category matches (staffing/internship) computed once and
// shared across every locale's career page, so a mistranslation in any one
// locale's title must never be able to pull an unrelated job into the
// snapshot. Every job carries a canonical `job.title` (confirmed against
// the live dataset), so this costs no matching coverage. See #4715 (same
// construct fixed in jobSectorLanding.ts::jobMatchesSector).
function jobTitleHaystack(job: JobRecord): string {
  return job.title ? job.title : '';
}

function jobCityString(job: JobRecord): string {
  return `${job.addressLocality ?? ''} ${job.canton ?? ''}`;
}

function toFeatured(job: JobRecord, now: number): CareerFeaturedJob | null {
  if (!job.id || !job.title || !job.slug) return null;
  // Aggregate freshness stays source-only; cards receive firstSeenAt separately
  // and can use it for the synthetic display date.
  const postedDate = resolveReportedPostingDate(job, new Date(now)) || '';
  const ts = firstParsableMs(postedDate);
  const daysAgo = ts ? Math.max(0, Math.round((now - ts) / DAY_MS)) : 9999;
  // Type-safe slugByLocale: jobs.json keys are arbitrary 2-char strings, but at
  // build-time we only need the CareerLocale subset — drop anything else.
  const slugByLocale: Partial<Record<CareerLocale, string>> = {};
  const titleByLocale: Partial<Record<CareerLocale, string>> = {};
  for (const loc of CAREER_LOCALES) {
    const s = job.slugByLocale?.[loc];
    if (typeof s === 'string') slugByLocale[loc] = s;
    const t = job.titleByLocale?.[loc];
    if (typeof t === 'string') titleByLocale[loc] = t;
  }
  return {
    id: job.id,
    title: job.title,
    titleByLocale,
    company: job.company ?? '',
    companyKey: job.companyKey ?? null,
    companyDomain: job.companyDomain ?? null,
    city: job.addressLocality ?? '',
    addressLocality: job.addressLocality ?? null,
    canton: job.canton ?? null,
    contract: job.employmentType ?? job.contract ?? null,
    salaryMin: typeof job.salaryMin === 'number' ? job.salaryMin : null,
    salaryMax: typeof job.salaryMax === 'number' ? job.salaryMax : null,
    salarySource: job.salarySource,
    currency: job.currency,
    postingDateSource: job.postingDateSource ?? undefined,
    datePosted: resolveReportedPostingDate(job, new Date(now)),
    postedDate,
    firstSeenAt: job.firstSeenAt,
    daysAgo,
    slug: job.slug,
    slugByLocale,
    employmentType: job.employmentType ?? null,
    url: job.url ?? null,
  };
}

function pickFeatured(matches: readonly JobRecord[], now: number, limit: number): CareerFeaturedJob[] {
  const sorted = [...matches].sort((a, b) => {
    const aFeat = a.featured ? 1 : 0;
    const bFeat = b.featured ? 1 : 0;
    if (aFeat !== bFeat) return bFeat - aFeat;
    const aTs = firstParsableMs(resolveReportedPostingDate(a, new Date(now)));
    const bTs = firstParsableMs(resolveReportedPostingDate(b, new Date(now)));
    return bTs - aTs;
  });
  const out: CareerFeaturedJob[] = [];
  for (const job of sorted) {
    if (out.length >= limit) break;
    const f = toFeatured(job, now);
    if (f) out.push(f);
  }
  return out;
}

function fresh30Count(matches: readonly JobRecord[], now: number): number {
  const cutoff = now - 30 * DAY_MS;
  let n = 0;
  for (const job of matches) {
    const ts = firstParsableMs(resolveReportedPostingDate(job, new Date(now)));
    if (ts && ts >= cutoff && ts <= now) n++;
  }
  return n;
}

function topCitiesFromJobs(matches: readonly JobRecord[], limit = 5): string[] {
  const counts = new Map<string, number>();
  for (const job of matches) {
    const c = (job.addressLocality ?? '').trim();
    if (!c) continue;
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name]) => name);
}

// ── Aggregators ──────────────────────────────────────────────────────────────

/**
 * Agenzie del lavoro — Ticino.
 *
 * Counts and agencies come from the open Ticino listings an agency publishes
 * under its own name. No hand-written list and no stand-in jobs: the official
 * list of licensed agencies is the SECO register, linked by the page.
 */
function buildStaffingSnapshot(jobs: readonly JobRecord[], now: number): CareerJobsSnapshot {
  const matches = jobs.filter(isStaffingAgencyJob);
  return {
    liveCount: matches.length,
    fresh30Count: fresh30Count(matches, now),
    medianSalaryChf: null,
    featured: pickFeatured(matches, now, 3),
    employerCount: countEmployers(matches),
    topEmployers: topEmployersByAds(matches, 6),
    topCities: topCitiesFromJobs(matches, 5),
  };
}

function toCompetitionNotice({ job, deadline }: PublicListing<JobRecord>): CompetitionNotice {
  return {
    title: job.title ?? '',
    titleByLocale: job.titleByLocale,
    organization: job.company ?? null,
    deadline,
    url: job.url,
    slug: job.slug,
    slugByLocale: job.slugByLocale,
    verifiedOn: job.crawledAt?.slice(0, 10),
  };
}

/**
 * Concorsi pubblici / public-sector jobs.
 *
 * One population drives the headline count, the table, the cards and the
 * employer grid: the crawled listings of public bodies that are still open
 * (see `selectPublicSectorListings`).
 */
function buildPublicSectorSnapshot(
  jobs: readonly JobRecord[],
  now: number,
): CareerJobsSnapshot {
  const { current, unverified } = selectPublicSectorListings(jobs, { canton: 'TI', now });
  const matches = current.map((listing) => listing.job);
  const crawledDates = matches.map((job) => Date.parse(job.crawledAt ?? '')).filter(Number.isFinite);

  return {
    liveCount: matches.length,
    competitionNotices: current.map(toCompetitionNotice),
    unverifiedNotices: unverified.map(toCompetitionNotice),
    dataCollectedAt: crawledDates.length ? new Date(Math.max(...crawledDates)).toISOString() : null,
    fresh30Count: fresh30Count(matches, now),
    // Public-sector tiles display vacancy counts, not a salary statistic.
    medianSalaryChf: null,
    featured: pickFeatured(matches, now, 3),
    employerCount: countEmployers(matches),
    topEmployers: topEmployersByAds(matches, 6),
    topCities: topCitiesFromJobs(matches, 5),
  };
}

/**
 * Stage / internships — Lugano area.
 *
 * Matches on `employmentType === 'INTERN'` (case-insensitive) OR title regex
 * across the 4 locale variants. Scopes to Lugano locality. Many sources mark
 * their apprentices as INTERN: a title that names an apprenticeship wins, as in
 * the `stage` and `apprendistato` hubs.
 */
function buildInternshipSnapshot(jobs: readonly JobRecord[], now: number): CareerJobsSnapshot {
  const matches: JobRecord[] = [];
  for (const job of jobs) {
    const et = (job.employmentType ?? '').toUpperCase();
    const title = jobTitleHaystack(job);
    const training = classifyTrainingRole(title);
    const isIntern = training ? training === 'internship' : et === 'INTERN' || INTERN_TITLE_REGEX.test(title);
    if (!isIntern) continue;
    const city = jobCityString(job);
    if (!LUGANO_AREA_REGEX.test(city)) continue;
    matches.push(job);
  }
  return {
    liveCount: matches.length,
    fresh30Count: fresh30Count(matches, now),
    medianSalaryChf: reportedSalarySummary(matches).medianChf,
    reportedSalary: reportedSalarySummary(matches),
    featured: pickFeatured(matches, now, 3),
    // No employer grid for stage — the curated copy carries that signal.
    topEmployers: [],
    topCities: topCitiesFromJobs(matches, 3),
  };
}

/**
 * Contratti lavoro frontalieri — purely editorial.
 *
 * Surfaces total CH-side jobs + median salary + top cities to give the page
 * concrete numbers in the stat tiles, but does NOT pick featured jobs (the
 * topic is about contract types, not specific positions).
 */
function buildFrontaliereContractSnapshot(
  jobs: readonly JobRecord[],
  now: number,
): CareerJobsSnapshot {
  // Use every job in the dataset (all are CH-side, suitable for permesso G).
  return {
    liveCount: jobs.length,
    fresh30Count: fresh30Count(jobs, now),
    medianSalaryChf: reportedSalarySummary(jobs).medianChf,
    reportedSalary: reportedSalarySummary(jobs),
    featured: [],
    topEmployers: [],
    topCities: topCitiesFromJobs(jobs, 5),
  };
}

// ── Public API ───────────────────────────────────────────────────────────────

export interface CareerLandingSnapshots {
  readonly 'agenzie-lavoro-lugano': CareerJobsSnapshot;
  readonly 'concorsi-pubblici-lugano': CareerJobsSnapshot;
  readonly 'stage-lugano': CareerJobsSnapshot;
  readonly 'contratti-lavoro-frontalieri': CareerJobsSnapshot;
}

/**
 * Aggregate every career landing's snapshot in a single pass. Module-level
 * cached per `rootDir` so multiple plugins (or repeated calls during a build)
 * don't re-parse the 30 MB jobs.json file.
 */
export function aggregateCareerLandings(
  rootDir: string,
  now: number = Date.now(),
): CareerLandingSnapshots {
  if (_cache && _cache.rootDir === rootDir) {
    return {
      'agenzie-lavoro-lugano': _cache.staffing,
      'concorsi-pubblici-lugano': _cache.publicSector,
      'stage-lugano': _cache.internship,
      'contratti-lavoro-frontalieri': _cache.frontaliereContract,
    };
  }

  const allJobs = loadJobs(rootDir);
  const liveInventory = selectLiveListingInventory(allJobs);
  // Career landings (agenzie-lavoro-lugano, concorsi-pubblici-lugano, stage-
  // lugano, contratti-lavoro-frontalieri) are editorially Lugano/Ticino-
  // themed and link every employer chip at TI's job board
  // (JOB_BOARD_BASE_PATH below). Filter to canton=TI so the aggregate
  // (counts, top employers, featured jobs) matches the editorial scope —
  // mirrors the fix in `aggregateProfessionJobs` / `aggregateNursingJobs`.
  const jobs = liveInventory.filter((job) => resolveJobCanton(job as { canton?: string; location?: string }) === 'TI');
  const staffing = buildStaffingSnapshot(jobs, now);
  const publicSector = buildPublicSectorSnapshot(jobs, now);
  const internship = buildInternshipSnapshot(jobs, now);
  const frontaliereContract = buildFrontaliereContractSnapshot(jobs, now);

  _cache = {
    rootDir,
    staffing,
    publicSector,
    internship,
    frontaliereContract,
  };

  return {
    'agenzie-lavoro-lugano': staffing,
    'concorsi-pubblici-lugano': publicSector,
    'stage-lugano': internship,
    'contratti-lavoro-frontalieri': frontaliereContract,
  };
}

/** Test/CI helper — clear the module-level cache. */
export function _resetCareerJobsAggregateCache(): void {
  _cache = null;
}

// ── Job-board URL builder ────────────────────────────────────────────────────

const JOB_BOARD_BASE_PATH: Record<CareerLocale, string> = SECTION_LEGACY_TI_ROOT;

export function buildCareerFeaturedJobUrl(
  job: Pick<CareerFeaturedJob, 'slug' | 'slugByLocale'>,
  locale: CareerLocale,
): string {
  const slug = activeJobPersistedSlugForLocale(job, locale);
  return `${JOB_BOARD_BASE_PATH[locale]}/${slug}/`;
}

export function buildCareerJobBoardUrl(locale: CareerLocale): string {
  return `${JOB_BOARD_BASE_PATH[locale]}/`;
}

/** Test-only export — exposes the internal projector for unit tests. */
export { toFeatured as toCareerFeaturedForTest };
