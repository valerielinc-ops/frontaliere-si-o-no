import { resolveReportedPostingDate } from '../scripts/lib/job-posting-date.mjs';
import { readJobsArrayStrict } from './shared/readJobsDatasetStrict';
/**
 * Build-time aggregator for the 4 career-landing topic pages (template B).
 *
 * Unlike `professionJobsAggregate` (clean per-mestiere title matching), the
 * career landings target topic-level concepts:
 *
 *   - agenzie-del-lavoro-lugano      → SECO-authorised staffing agencies
 *   - concorsi-pubblici-lugano       → cantonal/communal/parastatale jobs
 *   - stage-lugano                   → internships in Lugano area
 *   - contratti-lavoro-frontalieri   → editorial (G-permit contracts)
 *
 * Each aggregator returns a shape that mirrors `ProfessionJobsSnapshot` so
 * the renderer can reuse the template-B primitives (stat tiles + featured
 * cards + employer grid). When a topic has no jobs in `data/jobs.json` (e.g.
 * staffing agencies aren't crawled), the aggregator returns a snapshot with
 * empty featured/employer fields — the renderer then either suppresses the
 * section or falls back to a curated authority list (SECO registry,
 * concorsi-ti snapshot).
 *
 * Module-level cache keyed by `rootDir`. Read-only by design.
 */

import * as fs from 'node:fs';
import * as np from 'node:path';
import {
  CAREER_LOCALES,
  type CareerLocale,
} from './careerLandingsData';
import { resolveJobCanton } from './shared/cantonSection';
import { reportedSalarySummary, type ReportedSalarySummary } from './shared/realSalaryMedian';
import { firstParsableMs } from './shared/firstParsableDate';
import { SECTION_LEGACY_TI_ROOT } from './shared/cantonSection';
import { normalizeCitySlug } from './shared/cantonResolvers.mjs';
import { selectLiveListingInventory } from '../scripts/lib/active-job-liveness.mjs';
import { activeJobPersistedSlugForLocale } from '../scripts/lib/active-job-route-slug.mjs';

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
  /** Live job count when sourced from jobs.json; null when from a curated registry. */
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
  /** Top 6 employers — sourced live or from a curated registry. */
  readonly topEmployers: readonly CareerEmployer[];
  /** Number of top cities (used by the contracts landing). */
  readonly topCities: readonly string[];
  /** Original competition notices; never inferred from a generated validThrough. */
  readonly competitionNotices?: readonly ConcorsiEntry[];
  readonly competitionFetchedAt?: string | null;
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

/** Public-sector employer matcher — covers cantonal, communal, parastatal entities. */
const PUBLIC_SECTOR_COMPANY_REGEX =
  /\b(comune di|cantone|amministrazione cantonale|cancelleria|repubblica e cantone|eoc|ente ospedaliero|supsi|usi\b|università della svizzera|aet|ses(?:\s|$)|polizia|polcantonale|polizia cantonale|ffs|tilo|tpl|trasporti pubblici luganesi|aziende industriali|cardiocentro|istituto cantonale|fondazione cantonale|swissmedic|confederazione svizzera)\b/i;

/** Shared authority check for public-sector job matches across career landings. */
export function isPublicSectorEmployerJob(
  job: Pick<JobRecord, 'company' | 'companyKey'>,
): boolean {
  return PUBLIC_SECTOR_COMPANY_REGEX.test(`${job.company ?? ''} ${job.companyKey ?? ''}`);
}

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
 * SECO-staffing brand matcher — kept for forward compatibility. If any crawler
 * starts ingesting jobs hosted by these aggregator brands, the staffing
 * snapshot uses them as the primary featured source. Today this matches 0
 * jobs in `data/jobs.json` (vendors post under the end-client brand), so the
 * snapshot falls back to a category-based proxy (see buildStaffingSnapshot).
 */
const SECO_STAFFING_COMPANY_REGEX =
  /\b(adecco|manpower|randstad|kelly\s*services|interiman|sintex|axxon|trenkwalder|hays|michael\s*page|robert\s*half|page\s*personnel|gi\s*group)\b/i;

/**
 * Staffing-typical category proxy — roles agencies most frequently place.
 * Matched against `category` first (canonical taxonomy), then `title` as a
 * broader catch-all (covers free-text job titles where category is empty).
 */
const STAFFING_CATEGORY_REGEX =
  /^(admin|finance|audit|consulting|tech|technology|engineering|sales|commerciale|vendita|sachbearbeiter|impiegat|it|staff)/i;

const STAFFING_TITLE_REGEX =
  /(admin|sachbearbeiter|impiegat|finance|audit|consultant|consulente|sales|commerciale|vendita|engineer|developer|sviluppatore|analyst|analista|specialist|specialista|operator|operatore|technician|tecnico|accountant|controller|hr\b|risorse\s+umane|recruiter|customer\s*service|back\s*office|reception)/i;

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

interface SecoAgency {
  name: string;
  city: string;
  type?: string;
  notes?: string;
}

interface SecoRegistry {
  source?: string;
  sourceLabel?: string;
  fetchedAt?: string;
  count?: number;
  agencies: readonly SecoAgency[];
}

function loadSecoRegistry(rootDir: string): SecoRegistry | null {
  const p = np.join(rootDir, 'data', 'seco-staffing-registry.json');
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf-8')) as SecoRegistry;
  } catch (err) {
    console.warn('[career-aggregate] failed to read seco-staffing-registry.json:', err);
    return null;
  }
}

export interface ConcorsiEntry {
  ref?: string;
  title?: string;
  organization?: string | null;
  location?: string | null;
  deadline?: string | null;
  url?: string;
}

interface ConcorsiSnapshot {
  source?: string;
  fetchedAt?: string;
  count?: number;
  concorsi: readonly ConcorsiEntry[];
}

function loadConcorsi(rootDir: string): ConcorsiSnapshot | null {
  const p = np.join(rootDir, 'data', 'seo', 'concorsi-ti.json');
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf-8')) as ConcorsiSnapshot;
  } catch (err) {
    console.warn('[career-aggregate] failed to read concorsi-ti.json:', err);
    return null;
  }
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

function topEmployersFromJobs(matches: readonly JobRecord[], limit = 6): CareerEmployer[] {
  const counts = new Map<string, number>();
  for (const job of matches) {
    const name = (job.company ?? '').trim();
    if (!name) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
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
 * Agenzie del lavoro (staffing agencies) — Lugano.
 *
 * Vendor crawlers don't ingest staffing-agency jobs under the agency brand
 * (Adecco/Manpower/Randstad/Kelly etc. post each assignment under the end
 * client's name), so a SECO-company match against `data/jobs.json` returns ~0
 * results today. Strategy:
 *
 *   1. Primary — attempt a brand match (SECO_STAFFING_COMPANY_REGEX). Kept
 *      live so the snapshot upgrades automatically when a future crawler
 *      ingests aggregator-hosted offers.
 *   2. Fallback (when primary yields <3) — show "roles typically placed by
 *      staffing agencies in Lugano": Lugano-area jobs whose category or title
 *      matches the staffing-typical set (admin/finance/audit/IT/engineering/
 *      sales/sachbearbeiter/impiegat). These are NOT hosted by agencies, but
 *      they are the kind of role one approaches an agency to find — the
 *      renderer reframes the section title accordingly to keep that honest.
 *
 * `liveCount` keeps reflecting the authoritative SECO-registry agency count
 * (used by the stat tile); featured cards now have a real source.
 */
function buildStaffingSnapshot(
  rootDir: string,
  jobs: readonly JobRecord[],
  now: number,
): CareerJobsSnapshot {
  const registry = loadSecoRegistry(rootDir);
  const agencies = registry?.agencies ?? [];
  const topEmployers: CareerEmployer[] = agencies
    .slice(0, 6)
    .map((a) => ({ name: a.name, count: null }));

  // Primary: jobs hosted by a SECO staffing brand (today: 0; future-proof).
  const primaryMatches: JobRecord[] = [];
  for (const job of jobs) {
    const company = `${job.company ?? ''} ${job.companyKey ?? ''}`;
    if (SECO_STAFFING_COMPANY_REGEX.test(company)) primaryMatches.push(job);
  }

  let featured: CareerFeaturedJob[] = pickFeatured(primaryMatches, now, 3);

  // Fallback: staffing-typical roles in Lugano area, when primary is thin.
  if (featured.length < 3) {
    const fallbackMatches: JobRecord[] = [];
    for (const job of jobs) {
      const city = jobCityString(job);
      if (!LUGANO_AREA_REGEX.test(city)) continue;
      const category = job.category ?? '';
      const title = jobTitleHaystack(job);
      const isStaffingTypical =
        STAFFING_CATEGORY_REGEX.test(category) ||
        STAFFING_TITLE_REGEX.test(title);
      if (!isStaffingTypical) continue;
      // Avoid double-counting primary matches in the fallback bucket.
      if (job.id && primaryMatches.some((p) => p.id === job.id)) continue;
      fallbackMatches.push(job);
    }
    const fallbackFeatured = pickFeatured(fallbackMatches, now, 3 - featured.length);
    featured = [...featured, ...fallbackFeatured];
  }

  return {
    liveCount: agencies.length,
    fresh30Count: 0,
    medianSalaryChf: null,
    featured,
    topEmployers,
    topCities: ['Lugano'],
  };
}

/**
 * Concorsi pubblici / public-sector jobs — Lugano area.
 *
 * Combines two sources:
 *   - `data/seo/concorsi-ti.json` snapshot — cantonal concorsi (the canonical
 *     count for the headline tile).
 *   - `data/jobs.json` filtered by company regex matching cantonal/communal/
 *     parastatal entities + Lugano-area locality — for featured cards and
 *     a richer employer grid.
 */
function buildPublicSectorSnapshot(
  rootDir: string,
  jobs: readonly JobRecord[],
  now: number,
): CareerJobsSnapshot {
  const concorsi = loadConcorsi(rootDir);
  const competitionNotices = (concorsi?.concorsi ?? []).filter((entry) => {
    const deadline = entry.deadline ? Date.parse(`${entry.deadline}T23:59:59Z`) : NaN;
    return !Number.isFinite(deadline) || deadline >= now;
  });

  const matches: JobRecord[] = [];
  for (const job of jobs) {
    if (!isPublicSectorEmployerJob(job)) continue;
    if (job.deadline && Date.parse(`${job.deadline.slice(0, 10)}T23:59:59Z`) < now) continue;
    const city = jobCityString(job);
    if (city && !LUGANO_AREA_REGEX.test(city)) {
      // Also accept jobs that don't have city info but DO match canton TI —
      // the company regex is strict enough that EOC/Cantone TI is on-topic.
      const isTicino = (job.canton ?? '').toLowerCase() === 'ti';
      if (!isTicino) continue;
    }
    matches.push(job);
  }

  // The old max(snapshot notices, jobs) mixed two populations and implied a
  // count that matched neither list. Count only the displayed job population.
  const liveCount = matches.length;
  const crawledDates = matches.map((job) => job.crawledAt).filter((value): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)));
  const dataCollectedAt = crawledDates.length ? new Date(Math.max(...crawledDates.map(Date.parse))).toISOString() : null;

  return {
    liveCount,
    competitionNotices,
    competitionFetchedAt: concorsi?.fetchedAt ?? null,
    dataCollectedAt,
    fresh30Count: fresh30Count(matches, now),
    // Public-sector tiles display vacancy counts, not a salary statistic.
    medianSalaryChf: null,
    featured: pickFeatured(matches, now, 3),
    topEmployers: topEmployersFromJobs(matches, 6),
    topCities: topCitiesFromJobs(matches, 5),
  };
}

/**
 * Stage / internships — Lugano area.
 *
 * Matches on `employmentType === 'INTERN'` (case-insensitive) OR title regex
 * across the 4 locale variants. Scopes to Lugano locality.
 */
function buildInternshipSnapshot(jobs: readonly JobRecord[], now: number): CareerJobsSnapshot {
  const matches: JobRecord[] = [];
  for (const job of jobs) {
    const et = (job.employmentType ?? '').toUpperCase();
    const isIntern = et === 'INTERN' || INTERN_TITLE_REGEX.test(jobTitleHaystack(job));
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
  const staffing = buildStaffingSnapshot(rootDir, jobs, now);
  const publicSector = buildPublicSectorSnapshot(rootDir, jobs, now);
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
  job: CareerFeaturedJob,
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
