import { resolveReportedPostingDate } from '../scripts/lib/job-posting-date.mjs';
import { normalizeJobSearchTokens as normalizeTokens, occupationalRoleTokens, tokenMatchesStem } from '../services/jobSearchRelevance';
/**
 * Orphan-query cluster landing — pure data/path helpers.
 *
 * The clustering script `scripts/cluster-orphan-queries.mjs` writes
 * `data/gsc-orphan-queries-clusters.json`. This module defines the
 * TypeScript shape, URL structure, and job-matching utilities consumed
 * by the Vite build plugin (`orphanQueryLandingPlugin.ts`) and the
 * router. No I/O, no side effects.
 */

import { resolveKnownJobCanton } from './shared/cantonSection';
import { classifyClusterToken, splitClusterTokens } from './shared/clusterQueryTokens';
import { firstParsableMs } from './shared/firstParsableDate';
import {
  ORPHAN_LANDING_LOCALES as SHARED_ORPHAN_LANDING_LOCALES,
  ORPHAN_LANDING_SECTION as SHARED_ORPHAN_LANDING_SECTION,
  ORPHAN_LANDING_LOCALE_PREFIX as SHARED_ORPHAN_LANDING_LOCALE_PREFIX,
  buildOrphanLandingPath as buildSharedOrphanLandingPath,
} from '../scripts/lib/orphan-landing-path.mjs';

export type OrphanLandingLocale = 'it' | 'en' | 'de' | 'fr';

export const ORPHAN_LANDING_LOCALES: ReadonlyArray<OrphanLandingLocale> =
  SHARED_ORPHAN_LANDING_LOCALES as ReadonlyArray<OrphanLandingLocale>;

/** Section slug per locale for orphan-query landings. */
export const ORPHAN_LANDING_SECTION: Record<OrphanLandingLocale, string> = {
  ...SHARED_ORPHAN_LANDING_SECTION,
};

/** Locale path prefix (Italian has no prefix, others get /xx). */
export const ORPHAN_LANDING_LOCALE_PREFIX: Record<OrphanLandingLocale, string> = {
  ...SHARED_ORPHAN_LANDING_LOCALE_PREFIX,
};

export const ORPHAN_LANDING_OG_LOCALE: Record<OrphanLandingLocale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

/** Shape of a single cluster as serialized to data/gsc-orphan-queries-clusters.json. */
export interface OrphanQueryCluster {
  clusterId: string;
  locale: OrphanLandingLocale;
  canonicalQuery: string;
  canonicalSlug: string;
  roleTokens: string[];
  regionTokens: string[];
  totalImpressions: number;
  totalClicks: number;
  queries: ReadonlyArray<{ query: string; clicks: number; impressions: number }>;
}

export interface OrphanQueryClustersFile {
  generatedAt: string;
  sourceFile?: string;
  totalClusters?: number;
  gates?: { minClusterImpressions?: number };
  clusters: OrphanQueryCluster[];
  retiredRoutes?: Array<{ locale: OrphanLandingLocale; canonicalSlug: string; signature: string | null }>;
}

/** Shape of a job consumed by `filterMatchingJobs`. */
export interface OrphanCountableJob {
  id?: string;
  title?: string;
  titleByLocale?: Partial<Record<OrphanLandingLocale, string>>;
  slug?: string;
  slugByLocale?: Partial<Record<OrphanLandingLocale, string>>;
  company?: string;
  canton?: string;
  location?: string;
  addressLocality?: string;
  expired?: boolean;
  needsRetranslation?: boolean | Partial<Record<OrphanLandingLocale, boolean>>;
  sourceLang?: OrphanLandingLocale;
  description?: string;
  descriptionByLocale?: Partial<Record<OrphanLandingLocale, string>>;
  salarySource?: string;
  salaryMin?: number;
  salaryMax?: number;
  currency?: string;
  postingDateSource?: string;
  postedDate?: string;
  datePosted?: string;
  url?: string;
  sourceIdentity?: string;
  expiredAt?: string;
}

/** Build the canonical URL path (always trailing slash) for a cluster. */
export function buildOrphanLandingPath(locale: OrphanLandingLocale, slug: string): string {
  return buildSharedOrphanLandingPath(locale, slug);
}

/** Parse a URL path and return (locale, slug) if it matches an orphan landing, else null. */
export function parseOrphanLandingPath(urlPath: string): { locale: OrphanLandingLocale; slug: string } | null {
  if (!urlPath) return null;
  const withSlash = urlPath.endsWith('/') ? urlPath : `${urlPath}/`;
  for (const locale of ORPHAN_LANDING_LOCALES) {
    const prefix = ORPHAN_LANDING_LOCALE_PREFIX[locale];
    const section = ORPHAN_LANDING_SECTION[locale];
    const base = `${prefix}/${section}/`.replace(/\/+/g, '/');
    if (withSlash.startsWith(base)) {
      const rest = withSlash.slice(base.length).replace(/\/+$/, '');
      if (rest && !rest.includes('/')) {
        return { locale, slug: rest };
      }
    }
  }
  return null;
}

/**
 * Tokens used to match jobs to a cluster. All tokens lowercased and
 * diacritic-free. Token set is intersected with the role + region tokens
 * produced by the clustering script.
 */

function wordCount(s: string | undefined | null): number {
  if (!s) return 0;
  return String(s).trim().split(/\s+/).filter(Boolean).length;
}

function isJobActiveForLocale(job: OrphanCountableJob, locale: OrphanLandingLocale): boolean {
  if (!job || typeof job !== 'object') return false;
  if (job.expired) return false;
  const nr = job.needsRetranslation;
  // needsRetranslation=true means translations FROM the job's source locale
  // are stale/pending — it never means the source locale's own content is
  // bad. Blocking the source locale too wrongly zeroes out well-formed jobs
  // in their own language (#4715).
  if (nr === true && locale !== (job.sourceLang || 'it')) return false;
  if (nr && typeof nr === 'object' && (nr as Record<string, boolean>)[locale]) return false;
  const localeDesc = job.descriptionByLocale?.[locale];
  const fallback = locale === 'it' ? job.description : undefined;
  const desc = localeDesc && localeDesc.trim().length > 0 ? localeDesc : fallback;
  return wordCount(desc) >= 50;
}

/**
 * Region tokens that denote the whole country / canton rather than a single
 * locality. When these are the ONLY region tokens of a cluster, every active
 * Ticino job is geographically relevant (site-wide coverage). Crucially they
 * must NOT let a cluster that ALSO names a specific city (e.g.
 * "lavoro stabio svizzera") silently match jobs anywhere in Switzerland — that
 * was the doorway bug where the city page surfaced wrong-city openings.
 */
const BROAD_REGION_TOKENS = new Set<string>([
  'svizzera', 'suisse', 'switzerland', 'schweiz',
  'ticino', 'tessin', 'ch',
]);

/**
 * Role stems that mean "job / work / opening / hiring / company / recently"
 * rather than an actual profession. A cluster whose role tokens are ALL
 * generic (e.g. "lavoro", "offerte", "cerco lavoro", "jobs … da ieri") carries
 * no occupational intent: it is a pure geographic search ("jobs in <city>")
 * and must be matched by locality alone. Applying the title-token role filter
 * to such a cluster surfaces unrelated jobs (often in the wrong city) and hides
 * the actual openings located in the searched city.
 */

/**
 * Locality (city) gate — unidirectional prefix match: the job's location token
 * must START WITH the searched city token. Unlike role matching, city names are
 * proper nouns where `tokenMatchesStem`'s bidirectional fuzzy clause bleeds
 * foreign cities that share a common prefix: e.g. region `'manno'` →
 * `'mannedorf'.slice(0,4)='mann'` and `'manno'.startsWith('mann')` is true, so a
 * Männedorf (ZH) job would surface on the Manno (TI) geo page. Requiring the job
 * location to actually begin with the city token eliminates that cross-city
 * doorway while still allowing legitimate sub-locality forms (e.g. a 'lugano'
 * city token matching a 'luganese' location).
 */
function localityMatchesCity(locTokens: Iterable<string>, cityTok: string): boolean {
  if (cityTok.length < 3) return false;
  for (const locTok of locTokens) {
    if (locTok.startsWith(cityTok)) return true;
  }
  return false;
}

/**
 * Return true when a job plausibly matches a cluster (role + region overlap).
 *
 * Heuristic:
 *   - The job must be active in the target locale.
 *   - Pure geographic search (named city + only generic role words) → match by
 *     locality alone, skipping the meaningless title-token role filter.
 *   - Otherwise every non-generic role token must appear in the job's
 *     title/company (stemming-tolerant prefix match, min len 3).
 *   - A named city (specific, non-broad region token) MUST appear in the job's
 *     location/addressLocality. A broad svizzera/ticino token present alongside
 *     it does NOT trivially satisfy the geo gate. When the cluster has only
 *     broad region tokens, coverage is site-wide.
 */
export function jobMatchesCluster(job: OrphanCountableJob, cluster: OrphanQueryCluster): boolean {
  if (!isJobActiveForLocale(job, cluster.locale)) return false;

  const titleTokens = new Set<string>([
    ...normalizeTokens(job.title),
    ...normalizeTokens(job.titleByLocale?.[cluster.locale]),
    ...normalizeTokens(job.company),
  ]);
  const locTokens = new Set<string>([
    ...normalizeTokens(job.location),
    ...normalizeTokens(job.addressLocality),
  ]);

  const facts = clusterMatchFacts(cluster);
  return matchesClusterFacts(titleTokens, locTokens, facts, facts.cantonCodes.size > 0 ? resolveKnownJobCanton(job) : null);
}

// ─────────────────────────────────────────────────────────────────────────────
// Hoisting the invariants out of the (clusters x jobs) pair loop
//
// `orphanQueryLandingPlugin` calls `filterMatchingJobs(jobs, cluster, 15)` once
// per selected cluster — cohortSize × jobCount pair checks per pass, bounded
// by DEFAULT_MAX_LANDINGS in the owning plugin (not a fixed 1,000-row cohort).
// Both passes (the emission pass and the hub-hreflang
// availability pass both go through `renderClusterPage`). Deploy 31065272867
// measured the `it` leg at wall_s=190.98 cpu_s=197.50 while the plugin's own
// emit is 0.7 s — i.e. essentially the whole plugin is this pair loop.
//
// A local profile over the committed corpus (25,658 jobs x 500 clusters =
// 12.8M pairs, 222.5 s) split the per-pair body as below. This is a historical
// per-pair profile, not a wall-time prediction for the current full cohort.
// The memoised index keeps expansion linear in the additional cluster count
// rather than repeating the expensive job derivation:
//     isJobActiveForLocale -> wordCount(description)   16.39 s   75.0 %
//     titleTokens Set (3x normalizeTokens)              4.43 s   20.3 %
//     locTokens   Set (2x normalizeTokens)              0.97 s    4.5 %
//     the actual match logic                            0.05 s    0.2 %
// (measured over a 50-cluster subset; x10 => ~218 s, matching the 222.5 s run.)
//
// Every one of those top three is a pure function of (job, locale) or of `job`
// alone — NOTHING in them reads the cluster beyond `cluster.locale`, and there
// are exactly four locales. `specificRegions` / `allRolesGeneric` are likewise
// pure functions of the cluster. So the whole per-pair body is memoisable:
// 12.8M evaluations collapse to at most `jobs.length x 4`.
//
// This changes NO decision. The memoised values are the same values the inline
// code computed, and the two consumers (`tokenMatchesStem`,
// `localityMatchesCity`) only ever ask "does ANY token match?" — a predicate
// that is invariant under both de-duplication and iteration order, which is why
// a `string[]` here is interchangeable with the `Set<string>` above.
// `jobMatchesCluster` keeps its original un-memoised body so an ad-hoc object
// (tests, callers outside a build) behaves exactly as before.
// ─────────────────────────────────────────────────────────────────────────────

interface ClusterMatchFacts {
  /** Content role tokens: occupational, without canton names/markers/context words. */
  readonly roleTokens: readonly string[];
  /** Named localities (cities); canton names are NOT here, they are a filter. */
  readonly specificRegions: readonly string[];
  /** Cantons (other than the broad Ticino coverage) the query names: a FILTER on the job's canton. */
  readonly cantonCodes: ReadonlySet<string>;
  /** Region tokens that name those cantons; kept as a locality fallback for jobs with no resolvable canton. */
  readonly cantonNameRegions: readonly string[];
  /** A canton marker / context word / canton name was removed from the role tokens. */
  readonly normalized: boolean;
  readonly allRolesGeneric: boolean;
  /**
   * The facts as they were before canton names became a filter (cantons stay
   * title/locality terms). Only built when a canton filter exists; used as a
   * floor so a page that matched jobs before never matches fewer than
   * CANTON_FILTER_LEGACY_FLOOR once the strict filter finds too few.
   */
  legacy: ClusterMatchFacts | null;
}

/** Same number as the plugin's MIN_MATCHING_JOBS: the indexable job floor. */
const CANTON_FILTER_LEGACY_FLOOR = 3;

const clusterFactsCache = new WeakMap<OrphanQueryCluster, ClusterMatchFacts>();

/** Cluster-only derived state (identical for every job). */
function clusterMatchFacts(cluster: OrphanQueryCluster): ClusterMatchFacts {
  const hit = clusterFactsCache.get(cluster);
  if (hit) return hit;
  // Canton names, "canton/kanton" markers and cross-border context words
  // ("frontalieri") describe WHERE / FOR WHOM, not WHAT: they are never
  // required in a job title (see shared/clusterQueryTokens.ts).
  const split = splitClusterTokens(cluster.roleTokens);
  const cantonCodes = new Set<string>(split.cantonCodes.filter((code) => code !== 'TI'));
  // A *specific* locality (city) is enforced against the job location; *broad*
  // tokens (svizzera/ticino/ch) only mean site-wide coverage; a canton name
  // other than Ticino filters on the job's canton.
  const specificRegions: string[] = [];
  const cantonNameRegions: string[] = [];
  for (const r of cluster.regionTokens) {
    if (BROAD_REGION_TOKENS.has(r)) continue;
    const cls = classifyClusterToken(r);
    if (cls?.kind === 'canton') {
      cantonNameRegions.push(r);
      for (const code of cls.codes) cantonCodes.add(code);
    } else {
      specificRegions.push(r);
    }
  }
  const roleTokens = occupationalRoleTokens(split.content);
  const allRolesGeneric = roleTokens.length === 0;
  const facts: ClusterMatchFacts = {
    roleTokens,
    specificRegions,
    cantonCodes,
    cantonNameRegions,
    normalized: split.removed,
    allRolesGeneric,
    legacy: null,
  };
  if (cantonCodes.size > 0) {
    const legacySpecific = cluster.regionTokens.filter((r) => !BROAD_REGION_TOKENS.has(r));
    const legacyRoles = occupationalRoleTokens(cluster.roleTokens);
    facts.legacy = {
      roleTokens: legacyRoles,
      specificRegions: legacySpecific,
      cantonCodes: new Set<string>(),
      cantonNameRegions: [],
      normalized: false,
      allRolesGeneric: legacyRoles.length === 0,
      legacy: null,
    };
  }
  clusterFactsCache.set(cluster, facts);
  return facts;
}

/**
 * The role+region decision. Both call sites (the public per-job function and
 * the indexed loop) go through this, so there is exactly one copy of it.
 *
 *   - city gate: a named city must start the job location;
 *   - canton gate: a named canton must be the job's canton (or, when the job's
 *     canton is unknown, a locality named like it);
 *   - no content role token: the named geography alone decides; a query that
 *     only lost marker/context words ("frontalieri", "canton ticino") shows
 *     every active job (Ticino coverage is then applied by
 *     selectOrphanLandingJobs); a query with nothing removed keeps the old
 *     rule (no content role, no named place: no match);
 *   - otherwise every content role token must be in the title/company.
 */
function matchesClusterFacts(
  titleTokens: Iterable<string>,
  locTokens: Iterable<string>,
  facts: ClusterMatchFacts,
  jobCanton: string | null,
): boolean {
  const cityGate = facts.specificRegions.length > 0
    ? facts.specificRegions.some((rtok) => localityMatchesCity(locTokens, rtok))
    : null;
  const cantonGate = facts.cantonCodes.size > 0
    ? (jobCanton !== null && facts.cantonCodes.has(jobCanton))
      || facts.cantonNameRegions.some((rtok) => localityMatchesCity(locTokens, rtok))
    : null;
  if (cityGate === false || cantonGate === false) return false;

  if (facts.roleTokens.length === 0) {
    // Pure geographic search, or a query reduced to marker/context words.
    return cityGate !== null || cantonGate !== null || facts.normalized;
  }

  // A compound profession must match every occupational term. Matching only
  // "specialist" would surface medical roles for customs-specialist searches.
  return facts.roleTokens.every((stem) => tokenMatchesStem(titleTokens, stem));
}

/** Per-job derived state. Locale-keyed fields are filled lazily, per locale. */
interface JobMatchEntry {
  /** normalizeTokens(location) + normalizeTokens(addressLocality), de-duped. */
  locTokens?: string[];
  /** resolveKnownJobCanton(job), lazily; `undefined` = not computed yet. */
  cantonKnown?: string | null;
  /** Verified publication timestamp (or zero), locale-invariant. */
  postedMs: number;
  activeByLocale: Partial<Record<OrphanLandingLocale, boolean>>;
  titleTokensByLocale: Partial<Record<OrphanLandingLocale, string[]>>;
}

interface JobMatchIndex {
  readonly length: number;
  readonly entries: JobMatchEntry[];
  /** Original job indices sorted by publication date, newest first. */
  readonly newestFirst: number[];
}

// Keyed on the jobs ARRAY identity: the plugin loads the corpus once and then
// loops, so one index serves all 1000 clusters and both passes. A WeakMap means
// the index dies with the array (no build-lifetime leak), and `length` is
// re-checked so a caller that swaps the corpus can never read a stale index.
const jobIndexCache = new WeakMap<object, JobMatchIndex>();

function getJobIndex(jobs: readonly OrphanCountableJob[]): JobMatchIndex {
  const key = jobs as unknown as object;
  const hit = jobIndexCache.get(key);
  if (hit && hit.length === jobs.length) return hit;
  const entries: JobMatchEntry[] = new Array(jobs.length);
  for (let i = 0; i < jobs.length; i++) {
    const j = jobs[i];
    entries[i] = {
      // Same call, same argument order as the old inline comparator.
      postedMs: firstParsableMs(resolveReportedPostingDate(j)),
      activeByLocale: {},
      titleTokensByLocale: {},
    };
  }
  const newestFirst = entries.map((_, i) => i);
  newestFirst.sort((a, b) => {
    const dateOrder = entries[b].postedMs - entries[a].postedMs;
    // Match the stable sort used by filterMatchingJobs before this index was
    // introduced: equal/unknown dates retain their original corpus order.
    return dateOrder || a - b;
  });
  const index: JobMatchIndex = { length: jobs.length, entries, newestFirst };
  jobIndexCache.set(key, index);
  return index;
}

function entryLocTokens(entry: JobMatchEntry, job: OrphanCountableJob): string[] {
  let t = entry.locTokens;
  if (t === undefined) {
    t = [...new Set<string>([...normalizeTokens(job.location), ...normalizeTokens(job.addressLocality)])];
    entry.locTokens = t;
  }
  return t;
}

function entryTitleTokens(
  entry: JobMatchEntry,
  job: OrphanCountableJob,
  locale: OrphanLandingLocale,
): string[] {
  let t = entry.titleTokensByLocale[locale];
  if (t === undefined) {
    t = [
      ...new Set<string>([
        ...normalizeTokens(job.title),
        ...normalizeTokens(job.titleByLocale?.[locale]),
        ...normalizeTokens(job.company),
      ]),
    ];
    entry.titleTokensByLocale[locale] = t;
  }
  return t;
}

function entryActive(
  entry: JobMatchEntry,
  job: OrphanCountableJob,
  locale: OrphanLandingLocale,
): boolean {
  let a = entry.activeByLocale[locale];
  if (a === undefined) {
    a = isJobActiveForLocale(job, locale);
    entry.activeByLocale[locale] = a;
  }
  return a;
}

/** Return up to `limit` jobs matching a cluster, sorted by postedDate desc. */
export function filterMatchingJobs<T extends OrphanCountableJob>(
  jobs: readonly T[],
  cluster: OrphanQueryCluster,
  limit = 15,
): T[] {
  const index = getJobIndex(jobs);
  const facts = clusterMatchFacts(cluster);
  const locale = cluster.locale;

  if (limit <= 0) return [];

  // Walk the once-sorted index instead of scanning and sorting every match for
  // every cluster. Most landings need only the newest 15 results, so matching
  // can stop as soon as that exact prefix is known. Infinite limits still walk
  // every job and preserve the complete newest-first order for region counts.
  const walk = (f: ClusterMatchFacts): number[] => {
    const matched: number[] = [];
    for (const i of index.newestFirst) {
      const entry = index.entries[i];
      if (!entryActive(entry, jobs[i], locale)) continue;
      let jobCanton: string | null = null;
      if (f.cantonCodes.size > 0) {
        if (entry.cantonKnown === undefined) entry.cantonKnown = resolveKnownJobCanton(jobs[i]);
        jobCanton = entry.cantonKnown;
      }
      if (!matchesClusterFacts(entryTitleTokens(entry, jobs[i], locale), entryLocTokens(entry, jobs[i]), f, jobCanton)) {
        continue;
      }
      matched.push(i);
      if (matched.length >= limit) break;
    }
    return matched;
  };

  let matched = walk(facts);
  // Floor: a strict canton filter can hold fewer jobs than the previous
  // matcher that already earned the page its listing (GSC clicks included).
  if (facts.legacy && matched.length < CANTON_FILTER_LEGACY_FLOOR) {
    const legacy = walk(facts.legacy);
    if (legacy.length > matched.length) matched = legacy;
  }

  const out: T[] = [];
  for (let i = 0; i < matched.length && i < limit; i++) out.push(jobs[matched[i]]);
  return out;
}

const TICINO_REGION_TOKENS = new Set<string>(['ticino', 'tessin']);

const GENERIC_COMPETITION_ROLES = new Set(['concors', 'pubbl', 'lavor', 'canton']);
const GENERIC_COMPETITION_WORDS = new Set([
  'concorso', 'concorsi', 'pubblico', 'pubblici', 'lavoro', 'canton', 'cantone', 'ticino', 'di', 'in', 'nel', 'del',
]);

/** A search for public competitions («concorsi …»), whatever the role or the place. */
export function isCompetitionQuery(cluster: Pick<OrphanQueryCluster, 'locale' | 'roleTokens'>): boolean {
  return cluster.locale === 'it' && cluster.roleTokens.includes('concors');
}

/** A search for all the open competitions of Ticino: no role, body or town narrows it. */
export function isTicinoCompetitionsQuery(
  cluster: Pick<OrphanQueryCluster, 'locale' | 'canonicalQuery' | 'roleTokens' | 'regionTokens'>,
): boolean {
  return isCompetitionQuery(cluster)
    // The words as searched: a town or a subject the tokens left out still narrows it.
    && cluster.canonicalQuery.toLowerCase().split(/[^\p{L}\p{N}]+/u).every((word) => word === '' || GENERIC_COMPETITION_WORDS.has(word))
    && cluster.roleTokens.every((token) => GENERIC_COMPETITION_ROLES.has(token))
    && cluster.regionTokens.length > 0
    && cluster.regionTokens.every((token) => TICINO_REGION_TOKENS.has(token));
}

export interface OrphanLandingRegionCoverage {
  readonly region: 'ticino';
  readonly regionMatchCount: number;
  readonly outsideRegionMatchCount: number;
  readonly unresolvedRegionMatchCount: number;
  readonly totalMatchCount: number;
  readonly resultScope: 'ticino' | 'broader';
}

/** The jobs a landing shows, and whether they answer the place the query names. */
export interface OrphanLandingJobs<T> {
  readonly jobs: T[];
  readonly regionRelevant: boolean;
  readonly regionCoverage?: OrphanLandingRegionCoverage;
}

/**
 * Relevance gate of a landing, on top of the role match.
 *
 * `filterMatchingJobs` treats `ticino` as "no city, so anywhere", which is right
 * for a match and wrong for a landing now that the dataset is national:
 * `/ricerca/offerte-di-lavoro-architetto-ticino/` listed cloud architects in
 * other cantons (GEO audit 2026-10-31). With at least `minJobs` matches in Ticino
 * the page shows those. Below that it keeps the wider list and reports both
 * counts; the page remains indexable when that wider list itself clears the
 * minimum. A query that names a city is already constrained by the match.
 */
export function selectOrphanLandingJobs<T extends OrphanCountableJob>(
  jobs: readonly T[],
  cluster: OrphanQueryCluster,
  limit: number,
  minJobs: number,
): OrphanLandingJobs<T> {
  const namesTicino = cluster.regionTokens.some((r) => TICINO_REGION_TOKENS.has(r));
  const facts = clusterMatchFacts(cluster);
  if (!namesTicino || facts.specificRegions.length > 0 || facts.cantonCodes.size > 0) {
    return { jobs: filterMatchingJobs(jobs, cluster, limit), regionRelevant: true };
  }
  const allMatches = filterMatchingJobs(jobs, cluster, Number.POSITIVE_INFINITY);
  const cantons = allMatches.map((job) => resolveKnownJobCanton(job));
  const inTicino = allMatches.filter((_, index) => cantons[index] === 'TI');
  const outsideRegionMatchCount = cantons.filter((canton) => canton !== null && canton !== 'TI').length;
  const unresolvedRegionMatchCount = cantons.filter((canton) => canton === null).length;
  const localCoverageIsIndexable = inTicino.length >= minJobs;
  const resultScope = localCoverageIsIndexable || (outsideRegionMatchCount === 0 && unresolvedRegionMatchCount === 0)
    ? 'ticino'
    : 'broader';
  const selected = localCoverageIsIndexable ? inTicino : allMatches;
  return {
    jobs: selected.slice(0, limit),
    regionRelevant: allMatches.length >= minJobs,
    regionCoverage: {
      region: 'ticino',
      regionMatchCount: inTicino.length,
      outsideRegionMatchCount,
      unresolvedRegionMatchCount,
      totalMatchCount: allMatches.length,
      resultScope,
    },
  };
}

/** Median of a number array; returns 0 for empty input. */
export function median(values: readonly number[]): number {
  const nums = values.filter((n) => Number.isFinite(n) && n > 0).slice().sort((a, b) => a - b);
  if (nums.length === 0) return 0;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 === 0 ? Math.round((nums[mid - 1] + nums[mid]) / 2) : nums[mid];
}

/** Return top N (name, count) entries from a list of raw strings. */
export function topCounts(values: ReadonlyArray<string | undefined | null>, n: number): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const v of values) {
    const key = String(v || '').trim();
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const entries = Array.from(counts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
  return entries.slice(0, n);
}

/**
 * Build all orphan landing routes (for router + sitemap). Returns an array of
 * { locale, slug, path }.
 */
export interface OrphanLandingRoute {
  locale: OrphanLandingLocale;
  slug: string;
  path: string;
}

export function buildOrphanLandingRoutes(clusters: readonly OrphanQueryCluster[]): OrphanLandingRoute[] {
  const out: OrphanLandingRoute[] = [];
  for (const c of clusters) {
    out.push({
      locale: c.locale,
      slug: c.canonicalSlug,
      path: buildOrphanLandingPath(c.locale, c.canonicalSlug),
    });
  }
  return out;
}
