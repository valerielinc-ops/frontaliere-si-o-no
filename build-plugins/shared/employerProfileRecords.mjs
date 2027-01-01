/**
 * Employer-profile record aggregation — ONE definition shared by the dataset
 * generator (scripts/build-employer-profiles.mjs) and the SSG plugin
 * (build-plugins/employerProfilePagesPlugin.ts).
 *
 * WHY THE PLUGIN NEEDS IT TOO. data/employer-profiles.json is a committed
 * snapshot refreshed a few times a week (refresh-employer-profiles.yml), while
 * the canton company hubs (`/cerca-lavoro-<canton>/azienda-<slug>/`) are built
 * from the LIVE corpus on every deploy. A company that crosses the floor
 * between two refreshes therefore had a populated hub and a hard 404 at
 * `/aziende/<slug>/` (e.g. `comune-di-minusio`, 3 live postings, absent from
 * the snapshot the build read). The plugin now fills those gaps from the live
 * corpus with exactly these functions, so a live-derived record is
 * byte-for-byte what the next snapshot refresh will write — the drift
 * employerProfileConfig.mjs warns about cannot open up between the two.
 *
 * Plain .mjs for the same dual-consumer reason as companyProfileSlug.mjs. The
 * salary summariser is injected rather than imported because its source is a
 * .ts module (realSalaryMedian.ts) that both consumers already import their
 * own way.
 */
import { BRAND_CANONICAL_MAP, isBrandAlias, resolveBrandCanonical } from './brandCanonicalMap.mjs';
import { baseCompanySlug, canonicalCompanyProfileSlug } from './companyProfileSlug.mjs';
import { BRIDGE_FLOOR, MIN_ACTIVE_JOBS } from './employerProfileConfig.mjs';

/** Max cities / cantons surfaced per profile (kept lean; long tail dropped). */
export const MAX_CITIES = 6;
export const MAX_CANTONS = 6;

/** Slugs that would collide with the locale-prefix grammar of the route/compat
 * regex (`/^\/(?:(?:en|de|fr)\/)?aziende\/.../`) — never emit a page for them. */
export const RESERVED_SLUGS = new Set(['it', 'en', 'de', 'fr']);

/** Most frequent non-empty string of `field` in a group (deterministic tie-break). */
export function dominant(jobs, field) {
  const counts = new Map();
  for (const j of jobs) {
    const v = String(j[field] || '').trim();
    if (!v) continue;
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  let best = '';
  let bestN = 0;
  for (const [v, n] of counts) {
    if (n > bestN || (n === bestN && v < best)) {
      best = v;
      bestN = n;
    }
  }
  return best || null;
}

/**
 * Job boards crawled under ONE key for many unrelated employers: the federal
 * Job-Room, the Bern teachers' board and the Spitex association's board. Their
 * key says where an ad was read, not who is hiring. Groups that publish their
 * own subsidiaries (Burkhalter, fenaco) are employers and do not belong here.
 */
export const MULTI_EMPLOYER_SOURCE_KEYS = new Set(['seco-jobroom', 'ksml', 'spitex-ch']);

/**
 * True when a group of same-named ads carries two different employer keys: the
 * name alone cannot tell one employer read twice from two homonyms. Board keys
 * and empty keys prove nothing either way.
 *
 * @param {readonly { companyKey?: string | null }[]} jobs
 */
export function hasMixedEmployerKeys(jobs) {
  let first = '';
  for (const { companyKey } of jobs) {
    const key = String(companyKey || '').trim();
    if (!key || MULTI_EMPLOYER_SOURCE_KEYS.has(key)) continue;
    if (first && key !== first) return true;
    first = key;
  }
  return false;
}

/**
 * The name to show for a group of ads: the one most of them use, but the name of
 * a declared alias only when no ad carries the employer's own.
 *
 * @param {readonly { company?: string, companyKey?: string | null }[]} jobs
 * @returns {string | null}
 */
export function employerDisplayName(jobs) {
  const own = jobs.filter((job) => !isBrandAlias(baseCompanySlug(job.company, job.companyKey)));
  return dominant(own, 'company') || dominant(jobs, 'company');
}

/**
 * Where a candidate applies, without language prefix, campaign tags or final slash.
 * Every other parameter stays: on some vacancy sites it is the vacancy number, and
 * a repeated ad costs less than a missing one.
 */
function vacancyAddress(job) {
  let url;
  try {
    url = new URL(String(job.applyUrl || ''));
  } catch {
    return '';
  }
  for (const name of [...url.searchParams.keys()]) if (name.startsWith('utm_')) url.searchParams.delete(name);
  const path = url.pathname.replace(/^\/l\/[a-z]{2}(?=\/)/, '').replace(/\/+$/, '');
  // The parser lowercases the host; path and query keep their case, which can tell two vacancies apart.
  return `${url.host}${path}${url.search}`;
}

/**
 * The ads of one employer, each vacancy once. A job board publishes some of them
 * again under a declared alias of the employer: such an ad is left out when it
 * opens the address of exactly one ad of the employer itself. An address shared
 * by several ads names no vacancy, so it proves nothing and the ad stays.
 *
 * @template {{ company?: string, companyKey?: string | null, applyUrl?: string | null }} T
 * @param {readonly T[]} jobs
 * @returns {T[]}
 */
export function withoutRepeatedBoardAds(jobs) {
  const fromBoard = (job) => MULTI_EMPLOYER_SOURCE_KEYS.has(String(job.companyKey || '').trim())
    && isBrandAlias(baseCompanySlug(job.company, job.companyKey));
  if (!jobs.some(fromBoard)) return [...jobs];
  const own = new Map();
  for (const job of jobs) {
    const address = fromBoard(job) ? '' : vacancyAddress(job);
    if (address) own.set(address, (own.get(address) || 0) + 1);
  }
  return jobs.filter((job) => !fromBoard(job) || own.get(vacancyAddress(job)) !== 1);
}

/**
 * Move the jobs of every declared alias into the group of its canonical employer,
 * created when only the alias has jobs. The alias keeps its own entry, which the
 * hub emitter skips. Umbrella groups already hold the jobs of their aliases.
 *
 * @template {{ company?: string, companyKey?: string | null, applyUrl?: string | null }} T
 * @param {Map<string, { name: string, jobs: T[], rawSlugs: Set<string> }>} companies by unfolded slug
 * @param {ReadonlySet<string>} umbrellas
 */
export function foldDeclaredAliases(companies, umbrellas) {
  for (const [slug, copy] of [...companies]) {
    const canonical = isBrandAlias(slug) ? resolveBrandCanonical(slug) : null;
    if (!canonical || umbrellas.has(canonical)) continue;
    const own = companies.get(canonical);
    companies.set(canonical, {
      name: own?.name ?? copy.name,
      jobs: withoutRepeatedBoardAds([...(own?.jobs ?? []), ...copy.jobs]),
      rawSlugs: new Set([...(own?.rawSlugs ?? []), ...copy.rawSlugs]),
    });
  }
}

/**
 * The same employers in one canton, already grouped by canonical slug. The jobs of
 * a declared alias sit in the group in reading order, so the first one may carry
 * the name of the copy: the group takes the employer's own name, and each vacancy
 * stays once.
 *
 * @template {{ company?: string, companyKey?: string | null, applyUrl?: string | null }} T
 * @param {Map<string, { name: string, jobs: T[] }>} companies by canonical slug
 */
export function settleDeclaredEmployers(companies) {
  for (const [slug, entry] of companies) {
    if (Object.hasOwn(BRAND_CANONICAL_MAP, slug)) companies.set(slug, settledEmployer(entry));
  }
}

/**
 * {@link settleDeclaredEmployers} for the company × city pages.
 *
 * @template {{ company?: string, companyKey?: string | null, applyUrl?: string | null }} T
 * @param {Map<string, Map<string, Map<string, { name: string, jobs: T[] }>>>} plan canton → company slug → city slug
 */
export function settleDeclaredEmployerCities(plan) {
  for (const companies of plan.values()) {
    for (const [slug, cities] of companies) {
      if (!Object.hasOwn(BRAND_CANONICAL_MAP, slug)) continue;
      for (const [city, entry] of cities) cities.set(city, settledEmployer(entry));
    }
  }
}

function settledEmployer(entry) {
  const jobs = withoutRepeatedBoardAds(entry.jobs);
  return { ...entry, name: employerDisplayName(jobs) || entry.name, jobs };
}

/** Aggregate a field into [{ name, count }] sorted by count desc, name asc. */
export function topBy(jobs, pick, limit) {
  const counts = new Map();
  for (const j of jobs) {
    const v = pick(j);
    if (!v) continue;
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1))
    .slice(0, limit);
}

export function cityLabel(job) {
  const raw = String(job.addressLocality || job.location || '').split(/[,(]/)[0].trim();
  return raw || null;
}

function fallbackEmployerName(slug) {
  const words = String(slug || '').split(/[-_]+/u).filter(Boolean);
  if (words.length === 0) return String(slug || '');
  return words
    .map((word) => `${word[0].toUpperCase()}${word.slice(1)}`)
    .join(' ');
}

const cantonOf = (j) => String(j.canton || '').trim().toUpperCase() || null;

/** @typedef {{ salaryMin?: number | null, salaryMax?: number | null, salarySource?: string, currency?: string }} ProfileSalaryJob */
/** @typedef {{ medianChf: number | null, sampleCount: number }} SalarySummary */
/** @typedef {{ added: number, removed: number, net: number, windowDays: number }} EmployerProfileTrend */
/** @typedef {{ slug: string, name: string, companyKey: string | null, sector: string | null, activeJobs: number, cantons: Array<{ name: string, count: number }>, cities: Array<{ name: string, count: number }>, salaryMedianChf: number | null, salarySamples: number, trend: EmployerProfileTrend | null }} EmployerProfileFacts */
/** @typedef {{ slug: string, name: string, activeJobs: number, sector: string | null, canton: string | null }} EmployerProfileBelowFloorFacts */
/** @typedef {{ band: 'profile', record: EmployerProfileFacts } | { band: 'belowFloor', record: EmployerProfileBelowFloorFacts } | null} EmployerProfileRecordResult */

/**
 * Canonical employer slug for one job, or '' when the job must not join any
 * group (no company, unsluggable, or a reserved locale code: `/aziende/en/`
 * would be parsed by the router / searchConsoleCompat regex as the EN-prefixed
 * root of a slug-less path).
 */
export function employerProfileSlugForJob(job) {
  const company = String(job.company || '').trim();
  if (!company) return '';
  const slug = canonicalCompanyProfileSlug(company, job.companyKey);
  if (!slug || RESERVED_SLUGS.has(slug)) return '';
  return slug;
}

/**
 * Group active jobs by canonical employer slug (insertion order preserved),
 * each vacancy once: see {@link withoutRepeatedBoardAds}.
 *
 * @template {Record<string, unknown> & { company?: string, companyKey?: string }} T
 * @param {readonly T[]} jobs
 * @returns {Map<string, T[]>}
 */
export function groupJobsByEmployerSlug(jobs) {
  const groups = new Map();
  for (const j of jobs) {
    const slug = employerProfileSlugForJob(j);
    if (!slug) continue;
    const arr = groups.get(slug);
    if (arr) arr.push(j);
    else groups.set(slug, [j]);
  }
  for (const [slug, group] of groups) groups.set(slug, withoutRepeatedBoardAds(group));
  return groups;
}

/**
 * Derive every current employer fact from one already-filtered live group.
 * This remains useful when a committed profile has fallen below its floor:
 * stale snapshot names, locations, sectors, and salary values must not leak
 * into a freshly rendered page while the route is retained as a bridge.
 *
 * @template {Record<string, unknown> & ProfileSalaryJob} T
 * @param {string} slug
 * @param {readonly T[]} group live jobs for this employer
 * @param {{ salarySummary: (jobs: readonly T[]) => SalarySummary,
 *           trend?: EmployerProfileTrend | null }} opts
 * @returns {EmployerProfileFacts}
 */
export function deriveEmployerProfileFacts(slug, group, { salarySummary, trend = null }) {
  const jobs = Array.isArray(group) ? group : [];
  const summary = jobs.length
    ? salarySummary(jobs)
    : { medianChf: null, sampleCount: 0 };
  return {
    slug,
    name: employerDisplayName(jobs) || fallbackEmployerName(slug),
    companyKey: dominant(jobs, 'companyKey'),
    sector: dominant(jobs, 'sector'),
    activeJobs: jobs.length,
    cantons: topBy(jobs, cantonOf, MAX_CANTONS),
    cities: topBy(jobs, cityLabel, MAX_CITIES),
    salaryMedianChf: summary.medianChf,
    salarySamples: summary.sampleCount,
    trend: trend || null,
  };
}

/**
 * Build the dataset record for one employer group.
 *
 * @template {Record<string, unknown> & ProfileSalaryJob} T
 * @param {string} slug
 * @param {readonly T[]} group active jobs of this employer
 * @param {{ salarySummary: (jobs: readonly T[]) => SalarySummary,
 *           trend?: EmployerProfileTrend | null }} opts
 * @returns {EmployerProfileRecordResult}
 *   null for singletons (no page, no bridge).
 */
export function buildEmployerProfileRecord(slug, group, { salarySummary, trend = null }) {
  const activeJobs = group.length;
  if (activeJobs < BRIDGE_FLOOR) return null;

  const facts = deriveEmployerProfileFacts(slug, group, { salarySummary, trend });

  if (activeJobs < MIN_ACTIVE_JOBS) {
    return {
      band: 'belowFloor',
      record: {
        slug,
        name: facts.name,
        activeJobs,
        sector: facts.sector,
        canton: facts.cantons[0]?.name ?? null,
      },
    };
  }

  return {
    band: 'profile',
    record: facts,
  };
}

/** Deterministic dataset order: active jobs desc, then slug asc. */
export function compareEmployerRecords(a, b) {
  return b.activeJobs - a.activeJobs || (a.slug < b.slug ? -1 : 1);
}
