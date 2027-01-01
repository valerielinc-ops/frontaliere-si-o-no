import type { AdmitActiveAliasDestination, AdmitPreviousJobAlias } from './jobCanonBridgePaths';

/**
 * Build-phase synchronisation signals shared across Vite plugins.
 *
 * Vite/Rollup runs `closeBundle` hooks IN PARALLEL via `hookParallel`, so even
 * with `enforce: 'post'` two plugins that both write to the same file paths
 * race against each other. The `WriteCollector.add()` API is synchronous but
 * auto-flushes in the background once the pending queue crosses 5 000 writes,
 * which means a target file can be written by a background batch BEFORE the
 * plugin's own `closeBundle` reaches its final `await collector.flush()`.
 *
 * Post-injection plugins (e.g. `professionLandingsLinksPlugin`) need a
 * deterministic way to wait until every write to their target files has
 * landed on disk. This module exposes one explicit signal per source plugin
 * so consumers can `await` instead of polling for `mtime` stability.
 *
 * Usage:
 *
 *   // Producer plugin (e.g. staticPagesPlugin):
 *   await collector.flush();
 *   resolveStaticPagesFlushed();
 *
 *   // Consumer plugin (e.g. professionLandingsLinksPlugin):
 *   await staticPagesFlushed;
 *   // …safe to read/patch the files staticPagesPlugin wrote.
 *
 * Signals are intentionally NEVER rejected — a plugin failure should surface
 * via the producer's own thrown error, not via a downstream consumer awaiting
 * forever. If a producer fails before resolving, every other process is
 * already terminating because Vite propagates the original error.
 *
 * Idempotency: each `resolve*()` is a no-op when called twice (Vite may run
 * `closeBundle` once per build, but tests / dev-mode can re-invoke). The
 * underlying Promise resolves to the first value passed.
 */

import type { ExpiredArchiveRow } from './expiredArchiveIndex';
import type { MasterSlugRedirect } from './masterSlugRedirects';

function makeSignal(): { promise: Promise<void>; resolve: () => void } {
  let resolveFn: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
  });
  let resolved = false;
  return {
    promise,
    resolve: () => {
      if (resolved) return;
      resolved = true;
      resolveFn();
    },
  };
}

/** Like {@link makeSignal} but carries a value to the awaiting consumer. */
function makeValueSignal<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolveFn: (v: T) => void = () => {};
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  let resolved = false;
  return {
    promise,
    resolve: (v: T) => {
      if (resolved) return;
      resolved = true;
      resolveFn(v);
    },
  };
}

export type BuildProducerOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: unknown };

const staticPagesSignal = makeSignal();
let professionLandingsSignal = makeValueSignal<readonly string[]>();
let professionLandingsProducerRegistered = false;
const salaryHubSignal = makeSignal();
const fuelDailyPagesSignal = makeSignal();
let jobsSeoPagesSignal = makeSignal();
let jobsSeoPagesProducerRegistered = false;
let jobsSeoPagesActiveManifestExpected = false;
let localeJobsSplitSignal = makeValueSignal<BuildProducerOutcome>();
let localeJobsSplitProducerRegistered = false;
let activeJobSitemapLocs: ReadonlySet<string> | null = null;
type PreviousJobAliasAdmission = {
  admitPreviousJobAlias: AdmitPreviousJobAlias;
  admitDestination: AdmitActiveAliasDestination;
  admitCrossLocaleDestination?: AdmitActiveAliasDestination;
};
let previousJobAliasAdmission: PreviousJobAliasAdmission | undefined;
let expiredRoutePrefixes: ReadonlyMap<string, string> | null = null;
let masterSlugRedirects: ReadonlyMap<string, MasterSlugRedirect> | null = null;
let expiredOffensiveAliases: ReadonlyMap<string, string> | null = null;
let verifiedExpiredTermPaths: ReadonlySet<string> | null = null;
let provenHistoricalJobSources: ReadonlySet<string> | null = null;
let jobSitemapAllowlist: ReadonlySet<string> | null = null;
let emittedJobCategoryHubLocs: ReadonlySet<string> | null = null;
let tiHubLatestJobsBlocks: Readonly<Record<string, string>> | null = null;
let cantonDetailNavBlocks: Readonly<Record<string, string>> | null = null;
let homeNewJobsBlocks: Readonly<Record<string, string>> | null = null;
let expiredArchiveRows: Readonly<Record<string, readonly ExpiredArchiveRow[]>> | null = null;
const sectorPagesSignal = makeSignal();
const professionCantonsSignal = makeValueSignal<readonly string[]>();
const professionCitiesSignal = makeValueSignal<readonly string[]>();
const bfsSalarySignal = makeValueSignal<readonly string[]>();
const salaryProfessionCantonsSignal = makeValueSignal<readonly string[]>();
const salaryStatsSignal = makeSignal();

/** A health facility emitted as a full (above-floor) indexable page. */
export interface EmittedFacility {
  readonly slug: string;
  readonly canton: string;
  readonly name: string;
  readonly liveCount: number;
}

const nursingLandingsSignal = makeSignal();
const healthFacilitiesSignal = makeValueSignal<readonly EmittedFacility[]>();

/** An employer-profile page emitted this build, one entry per locale. */
export interface EmittedEmployerProfile {
  readonly locale: 'it' | 'en' | 'de' | 'fr';
  readonly path: string;
  readonly label: string;
  /** The profile's composed title, before the optional site suffix. */
  readonly title?: string;
  /** Whether this locale is safe to link from indexable job pages/sitemaps. */
  readonly indexable: boolean;
  /** Active job inventory counted for this emitted locale. */
  readonly activeJobs?: number;
  /** The same dominant companyKey used by the profile CTA, or null. */
  readonly companyKey: string | null;
  /** Evidence from the profile's own locale inventory, never the CTA fallback. */
  readonly attestedEocIdentity?: boolean;
}

let employerProfilesSignal = makeValueSignal<readonly EmittedEmployerProfile[]>();

/**
 * The jobs page of one employer in one canton (`/{section}/azienda-{slug}/`),
 * one entry per indexable canonical written by jobsSeoPagesPlugin. Noindex
 * bridges, stubs, alias copies and company × city hubs are never recorded.
 */
export interface EmittedEmployerJobHub {
  readonly locale: EmittedEmployerProfile['locale'];
  readonly canton: string;
  /** Canonical company slug, the same one `/aziende/{slug}/` is written under. */
  readonly slug: string;
  readonly path: string;
  /** Dominant crawler key of the jobs listed on the hub, never the profile's. */
  readonly companyKey: string | null;
  /** The hub lists ads of two different employer keys: possibly two homonyms. */
  readonly companyKeyMixed?: boolean;
  /** EOC only: the hub's own jobs carry the employer's domain and no conflict. */
  readonly attestedEocIdentity?: boolean;
}

const emittedEmployerJobHubs: EmittedEmployerJobHub[] = [];

export function recordEmittedEmployerJobHub(hub: EmittedEmployerJobHub): void {
  emittedEmployerJobHubs.push(hub);
}

/** Read after the jobs SEO flush. */
export function getEmittedEmployerJobHubs(): readonly EmittedEmployerJobHub[] {
  return emittedEmployerJobHubs;
}
const fiscalMunicipalitiesSignal = makeValueSignal<readonly string[]>();
const frenchBorderMunicipalitiesSignal = makeValueSignal<readonly string[]>();
const germanBorderMunicipalitiesSignal = makeValueSignal<readonly string[]>();
const liechtensteinBorderMunicipalitiesSignal = makeValueSignal<readonly string[]>();
const austrianBorderMunicipalitiesSignal = makeValueSignal<readonly string[]>();

/** Resolves when {@link staticPagesPlugin} has flushed all its queued writes. */
export const staticPagesFlushed: Promise<void> = staticPagesSignal.promise;
export function resolveStaticPagesFlushed(): void {
  staticPagesSignal.resolve();
}

/**
 * Resolves with the canonical paths {@link professionLandingsPlugin} actually
 * wrote as full indexable pages. Below-floor routes are deliberately absent:
 * they are emitted as redirect bridges and must never become internal link
 * targets.
 */
export let professionLandingsFlushed: Promise<readonly string[]> = professionLandingsSignal.promise;
export function resolveProfessionLandingsFlushed(paths: readonly string[]): void {
  professionLandingsSignal.resolve(paths);
}

/**
 * The sector producer is also unit-tested in isolation. Those tests do not
 * register the profession producer, so waiting for its build signal would
 * deadlock even though there is no producer whose output can be consumed.
 */
export function registerProfessionLandingsProducer(): void {
  // Vite can reuse a plugin instance for watch-mode rebuilds, and the same
  // process can run more than one full build. Recreate both the value signal
  // and its exported live binding before the next closeBundle wave, otherwise
  // consumers read the first build's emitted paths forever.
  professionLandingsSignal = makeValueSignal<readonly string[]>();
  professionLandingsFlushed = professionLandingsSignal.promise;
  professionLandingsProducerRegistered = true;
}

/**
 * FAST_BUILD omits professionLandingsPlugin, and an isolated plugin test may
 * omit it too. Only await the value signal when this build has that producer.
 */
export function shouldAwaitProfessionLandingsFlushed(): boolean {
  return professionLandingsProducerRegistered
    && !process.env.FAST_BUILD
    && process.env.SKIP_PROFESSION_LANDINGS !== '1';
}

/**
 * Resolves when {@link salaryHubPlugin} has flushed every salary scenario,
 * evergreen article AND the new browseable scenario index pages
 * (`/calcola-stipendio/scenari/` + 3 locale twins).
 *
 * Consumed by {@link salaryHubIndexLinkPlugin} which patches the calculator
 * hub HTML produced by {@link staticPagesPlugin} so BFS from `/` can reach
 * the scenario index (and through it, all 1 732 scenario pages — closing
 * the `sitemap-salary-hub.xml` orphan gap flagged by Semrush).
 */
export const salaryHubFlushed: Promise<void> = salaryHubSignal.promise;
export function resolveSalaryHubFlushed(): void {
  salaryHubSignal.resolve();
}

/** Resolves when {@link fuelDailyPagesPlugin} has flushed its pages and sitemaps. */
export const fuelDailyPagesFlushed: Promise<void> = fuelDailyPagesSignal.promise;
export function resolveFuelDailyPagesFlushed(): void {
  fuelDailyPagesSignal.resolve();
}

/**
 * Resolves when {@link jobsSeoPagesPlugin} has flushed all queued writes,
 * including previousSlugs bridge HTML and the reconciled Worker input map.
 * Consumed by
 * {@link relatedSearchClustersPlugin} so its sitemap canonical-mismatch
 * filter reads the final on-disk content. Without this barrier, parallel
 * `closeBundle` lets the cluster sitemap be written while bridge HTML is
 * still buffered, and bridge URLs (canonical → active slug) leak into
 * sitemap-search-clusters.xml — `audit:sitemap-canonicals` then fails. The
 * Worker-map producer also awaits this signal before checking `dist` or
 * reading the reconciled slug map.
 */
export let jobsSeoPagesFlushed: Promise<void> = jobsSeoPagesSignal.promise;

/** Register and reset the jobs SEO barrier for a new build generation. */
export function registerJobsSeoPagesProducer(
  contract: { readonly activePageManifest?: boolean } = {},
): void {
  jobsSeoPagesSignal = makeSignal();
  jobsSeoPagesFlushed = jobsSeoPagesSignal.promise;
  jobsSeoPagesProducerRegistered = true;
  emittedEmployerJobHubs.length = 0;
  jobsSeoPagesActiveManifestExpected = contract.activePageManifest === true;
}

export function resolveJobsSeoPagesFlushed(): void {
  jobsSeoPagesSignal.resolve();
}

/**
 * FAST_BUILD deliberately omits jobsSeoPagesPlugin, and isolated consumer
 * tests may omit it too. Only await its completion when this build registered
 * the producer; a full build then waits for its final map and bridge writes.
 */
export function shouldAwaitJobsSeoPagesFlushed(
  fastBuild = Boolean(process.env.FAST_BUILD),
): boolean {
  return jobsSeoPagesProducerRegistered && !fastBuild;
}

// ── relatedSearchClusters ──────────────────────────────────────────────────

let relatedSearchClustersSignal = makeSignal();
let relatedSearchClustersProducerRegistered = false;

/**
 * Resolves once relatedSearchClustersPlugin has written (or skipped) its search
 * pages and their index, so hubDemandLinksPlugin only links pages on disk.
 */
export function relatedSearchClustersFlushed(): Promise<void> {
  return relatedSearchClustersProducerRegistered ? relatedSearchClustersSignal.promise : Promise.resolve();
}

/** Register and reset the barrier for a new build generation. */
export function registerRelatedSearchClustersProducer(): void {
  relatedSearchClustersSignal = makeSignal();
  relatedSearchClustersProducerRegistered = true;
}

export function resolveRelatedSearchClustersFlushed(): void {
  relatedSearchClustersSignal.resolve();
}

/** Whether this producer generation promises the shared active-page manifest. */
export function shouldRequireJobsSeoActivePageManifest(
  fastBuild = Boolean(process.env.FAST_BUILD),
): boolean {
  return jobsSeoPagesProducerRegistered && jobsSeoPagesActiveManifestExpected && !fastBuild;
}

/**
 * Test-only cleanup for the process-wide build signal. A test that models a
 * producer must not leave a registered barrier behind for an isolated plugin
 * test; production code uses registerJobsSeoPagesProducer per build instead.
 */
export function _resetJobsSeoPagesSignalForTests(): void {
  jobsSeoPagesSignal = makeSignal();
  jobsSeoPagesFlushed = jobsSeoPagesSignal.promise;
  jobsSeoPagesProducerRegistered = false;
  emittedEmployerJobHubs.length = 0;
  jobsSeoPagesActiveManifestExpected = false;
}

/** Resolves after localeJobsSplitPlugin has finished writing the Worker map. */
export let localeJobsSplitFlushed: Promise<BuildProducerOutcome> = localeJobsSplitSignal.promise;

/** Register/reset the locale split completion signal for a new build. */
export function registerLocaleJobsSplitProducer(): void {
  localeJobsSplitSignal = makeValueSignal<BuildProducerOutcome>();
  localeJobsSplitFlushed = localeJobsSplitSignal.promise;
  localeJobsSplitProducerRegistered = true;
}

/** Settle the completion outcome without rejecting and risking an unhandled error. */
export function resolveLocaleJobsSplitFlushed(outcome: BuildProducerOutcome = { ok: true }): void {
  localeJobsSplitSignal.resolve(outcome);
}

/** FAST_BUILD and isolated tests may omit the locale split producer entirely. */
export function shouldAwaitLocaleJobsSplitFlushed(
  fastBuild = Boolean(process.env.FAST_BUILD),
): boolean {
  return localeJobsSplitProducerRegistered && !fastBuild;
}

/** Test-only cleanup for isolated locale split signal consumers. */
export function _resetLocaleJobsSplitSignalForTests(): void {
  localeJobsSplitSignal = makeValueSignal<BuildProducerOutcome>();
  localeJobsSplitFlushed = localeJobsSplitSignal.promise;
  localeJobsSplitProducerRegistered = false;
}

/**
 * The exact self-canonical job-detail URLs admitted by the current jobs
 * sitemap build.  Consumers use this registry to reject stale shard entries
 * even when the corresponding foreign-locale HTML is absent from the current
 * build tree by design.
 *
 * `null` means the jobs producer has not reached its sitemap decision yet;
 * an empty set is a valid completed result for a corpus with no eligible jobs.
 */
export function setActiveJobSitemapLocs(paths: ReadonlySet<string> | null): void {
  activeJobSitemapLocs = paths;
}

export function getActiveJobSitemapLocs(): ReadonlySet<string> | null {
  return activeJobSitemapLocs;
}

/**
 * Section prefix (`/en/find-jobs-lucerne`) of every expired job page the jobs
 * SEO pass publishes at the section of its ARCHIVE record, where the registry
 * `all-known-job-slugs` still names another section for the same slug and
 * locale. Keyed by `expiredRouteLedgerKey(locale, slug)`; decided before the
 * BUILD_LOCALE ownership filter, so every shard agrees. Consumed by the
 * job-canon map (`expired-route` source) after `jobsSeoPagesFlushed`.
 * `null` = the producer did not reach the expired phase (fast lane, no jobs).
 */
export function setExpiredRoutePrefixes(prefixes: ReadonlyMap<string, string> | null): void {
  expiredRoutePrefixes = prefixes;
}

export function getExpiredRoutePrefixes(): ReadonlyMap<string, string> | null {
  return expiredRoutePrefixes;
}

/**
 * Master-slug addresses of active postings that the jobs SEO self-heal leaves
 * unwritten (`shared/masterSlugRedirects`); the job-canon map publishes every
 * one of them. `null` = not planned (fast lane, no jobs).
 */
export function setMasterSlugRedirects(redirects: ReadonlyMap<string, MasterSlugRedirect> | null): void {
  masterSlugRedirects = redirects;
}

export function getMasterSlugRedirects(): ReadonlyMap<string, MasterSlugRedirect> | null {
  return masterSlugRedirects;
}

/**
 * Old addresses of relocated vacancies whose redirect the jobs SEO pass has
 * proven (`planHistoricalJobRoutes` plus the archive and the emitted pages).
 * The job-canon map publishes no other one. `null` = not decided (fast lane, no jobs).
 */
export function setProvenHistoricalJobSources(sources: ReadonlySet<string> | null): void {
  provenHistoricalJobSources = sources;
}

export function getProvenHistoricalJobSources(): ReadonlySet<string> | null {
  return provenHistoricalJobSources;
}

/** Carry renderer ownership decisions into the same build's Worker plan. */
export function setPreviousJobAliasAdmission(admission?: PreviousJobAliasAdmission): void {
  previousJobAliasAdmission = admission;
}

export function getPreviousJobAliasAdmission(): PreviousJobAliasAdmission | undefined {
  return previousJobAliasAdmission;
}

// Proven same-job replacements for offensive historical slugs, keyed by
// locale and old leaf. The job-canon map publishes them as full-path aliases.
export function setExpiredOffensiveAliases(
  aliases: ReadonlyMap<string, string> | null,
  verifiedTermPaths: ReadonlySet<string> | null = null,
): void {
  expiredOffensiveAliases = aliases;
  verifiedExpiredTermPaths = verifiedTermPaths;
}

export function getVerifiedExpiredTermPaths(): ReadonlySet<string> | null {
  return verifiedExpiredTermPaths;
}

export function getExpiredOffensiveAliases(): ReadonlyMap<string, string> | null {
  return expiredOffensiveAliases;
}

/**
 * Every job-detail URL the jobs sitemap lists, in EVERY locale — unlike
 * {@link getActiveJobSitemapLocs}, which the per-locale build (BUILD_LOCALE)
 * narrows to the locales it renders because it also gates internal links
 * (#14380). The sitemap is written by the IT build for all four locales, so
 * the stale-shard guard must compare against this wider set, otherwise the
 * EN/DE/FR variants (whose HTML lives on another locale shard by design)
 * look stale and are dropped. `null` = producer has not decided yet.
 */
export function setJobSitemapAllowlist(paths: ReadonlySet<string> | null): void {
  jobSitemapAllowlist = paths;
}

export function getJobSitemapAllowlist(): ReadonlySet<string> | null {
  return jobSitemapAllowlist;
}

/**
 * Absolute URLs of every job category hub (`categoria-*`, `category-*`,
 * `kategorie-*`, `categorie-*`) the full build emits, in every locale. Hubs
 * are not in {@link getJobSitemapAllowlist} (details only), so this is the
 * positive set that lets the fast publisher prune a published hub whose
 * category fell below the emit floor. `null` = producer has not decided.
 */
export function setEmittedJobCategoryHubLocs(locs: ReadonlySet<string> | null): void {
  emittedJobCategoryHubLocs = locs;
}

export function getEmittedJobCategoryHubLocs(): ReadonlySet<string> | null {
  return emittedJobCategoryHubLocs;
}

/**
 * Per-locale HTML of the Ticino job-board hub data area (stat tiles + latest
 * active job cards), rendered by jobsSeoPagesPlugin — the owner of the
 * active-detail registry — and consumed by tiHubLatestJobsPlugin after
 * `jobsSeoPagesFlushed`. `null` = the producer has not run (FAST_BUILD or no
 * jobs.json); a locale mapped to '' = no linkable job in that locale.
 */
export function setTiHubLatestJobsBlocks(blocks: Readonly<Record<string, string>> | null): void {
  tiHubLatestJobsBlocks = blocks;
}

export function getTiHubLatestJobsBlocks(): Readonly<Record<string, string>> | null {
  return tiHubLatestJobsBlocks;
}

/**
 * Per-locale HTML for the detailed non-TI canton navigation, rendered by
 * staticPagesPlugin from the same entries it used to place on the TI hub.
 * hubDemandLinksPlugin owns the aggregate page write and inserts this block
 * alongside its demand-links slot after both page producers have flushed.
 * `null` means staticPagesPlugin did not produce the signal; a locale mapped
 * to '' means the producer ran but had no detailed links for that locale.
 */
export function setCantonDetailNavBlocks(blocks: Readonly<Record<string, string>> | null): void {
  cantonDetailNavBlocks = blocks;
}

export function getCantonDetailNavBlocks(): Readonly<Record<string, string>> | null {
  return cantonDetailNavBlocks;
}

/**
 * Per-locale HTML of the homepage "just added" block (the jobs the site saw
 * most recently), rendered by jobsSeoPagesPlugin — the owner of the
 * active-detail registry — and consumed by homeNewJobsPlugin after
 * `jobsSeoPagesFlushed`. `null` = the producer did not run (FAST_BUILD, fast
 * lane, no jobs.json): the plugin then emits nothing. A locale mapped to ''
 * = no linkable job in that locale.
 */
export function setHomeNewJobsBlocks(blocks: Readonly<Record<string, string>> | null): void {
  homeNewJobsBlocks = blocks;
}

export function getHomeNewJobsBlocks(): Readonly<Record<string, string>> | null {
  return homeNewJobsBlocks;
}

/**
 * Rows of the expired-jobs archive (BFS-1), per language, collected by
 * jobsSeoPagesPlugin at the exact point where it decides which `<loc>` the
 * expired sitemap lists, and consumed by expiredArchiveIndexPlugin and
 * homeNewJobsPlugin after `jobsSeoPagesFlushed`. `null` = the producer did not
 * run (FAST_BUILD, fast lane, no expired sweep): nothing is emitted and the
 * home page gets no archive link.
 */
export function setExpiredArchiveRows(rows: Readonly<Record<string, readonly ExpiredArchiveRow[]>> | null): void {
  expiredArchiveRows = rows;
}

export function getExpiredArchiveRows(): Readonly<Record<string, readonly ExpiredArchiveRow[]>> | null {
  return expiredArchiveRows;
}

/**
 * Resolves when {@link jobSectorPagesPlugin} has written every sector-hub
 * landing (each configured sector × 4 locales). Consumed by {@link sectorHubLinksPlugin},
 * which patches the 4 job-board hub pages with an `<aside>` listing the
 * highest-demand sector hubs so BFS from `/` reaches them (today the root hub
 * links the sector INDEX once but none of the sector-hub canonicals, leaving
 * many with ~0 internal links). Awaiting this barrier guarantees the
 * link targets exist on disk before we inject anchors to them, mirroring the
 * salaryHubFlushed → salaryHubIndexLinkPlugin contract.
 */
export const sectorPagesFlushed: Promise<void> = sectorPagesSignal.promise;
export function resolveSectorPagesFlushed(): void {
  sectorPagesSignal.resolve();
}

/**
 * Resolves with the list of canonical paths {@link professionCantonLandings}
 * actually wrote this build (job-floor gated → a data-dependent subset of the
 * enumerated routes). Consumed by {@link professionCantonLandingsLinksPlugin},
 * which injects a "same role, other cantons" link block into the per-locale
 * HTML sitemap pages so BFS-from-`/` reaches every emitted page at depth ≤ 3
 * (closing the `sitemap-profession-cantons.xml` orphan tier flagged by
 * `audit:max-bfs-depth`).
 */
export const professionCantonsFlushed: Promise<readonly string[]> =
  professionCantonsSignal.promise;
export function resolveProfessionCantonsFlushed(paths: readonly string[]): void {
  professionCantonsSignal.resolve(paths);
}

/**
 * Resolves with the list of canonical paths {@link professionCityLandings}
 * actually wrote this build (job-floor + word-count gated subset of the
 * enumerated profession×city routes). Consumed by
 * {@link professionCityLinksPlugin}, which injects a "jobs by city and
 * profession" link block into the per-locale HTML sitemap pages so
 * BFS-from-`/` reaches every emitted page (closes the
 * `sitemap-profession-cities.xml` orphan tier flagged by
 * `audit:max-bfs-depth`, 62.65% unreachable), mirroring the
 * professionCantonsFlushed contract.
 */
export const professionCitiesFlushed: Promise<readonly string[]> =
  professionCitiesSignal.promise;
export function resolveProfessionCitiesFlushed(paths: readonly string[]): void {
  professionCitiesSignal.resolve(paths);
}

/**
 * Resolves with every non-thin page path {@link bfsSalaryLandingsPlugin}
 * actually wrote this build (age-anchor + education-level landings, all
 * locales). The family only cross-links its own 3-nearest siblings (a
 * disconnected island with no external inbound link), so it shipped
 * 55.56% unreachable per `audit:max-bfs-depth`. Consumed by
 * {@link bfsSalaryLinksPlugin}, which — since the whole family is only
 * ~9 identities × 4 locales — links every one of them directly from the
 * per-locale HTML sitemap page rather than relying on ring propagation.
 */
export const bfsSalaryFlushed: Promise<readonly string[]> = bfsSalarySignal.promise;
export function resolveBfsSalaryFlushed(paths: readonly string[]): void {
  bfsSalarySignal.resolve(paths);
}

/** An indexable, non-canary publisher-ad detail page emitted this build. */
export interface EmittedPublisherAd {
  readonly locale: 'it' | 'en' | 'de' | 'fr';
  readonly path: string;
  readonly label: string;
}

const publisherAdsSignal = makeValueSignal<readonly EmittedPublisherAd[]>();

/**
 * Resolves with every indexable, non-canary `/lavoro/{slug}/` publisher-ad
 * page {@link publisherAdPagesPlugin} wrote this build. Paid ad content with
 * no crawlable inbound link anywhere on the site (job-card renderers build
 * their own canton/section href rather than respecting a publisher ad's own
 * URL) — currently only 1 URL, but 100% unreachable per
 * `audit:max-bfs-depth`, and revenue-critical (CLAUDE.md §7-adjacent: paid
 * content must be discoverable). Consumed by {@link publisherAdLinksPlugin},
 * which injects a CTA into the per-locale HTML sitemap page, mirroring the
 * professionCantonsFlushed contract.
 */
export const publisherAdsFlushed: Promise<readonly EmittedPublisherAd[]> =
  publisherAdsSignal.promise;
export function resolvePublisherAdsFlushed(ads: readonly EmittedPublisherAd[]): void {
  publisherAdsSignal.resolve(ads);
}

/**
 * Resolves once {@link nursingLandingsPlugin} has flushed its landing pages.
 * Consumed by {@link healthFacilitiesLinksPlugin} so it can safely read +
 * patch the nursing landing HTML on disk before injecting the "facilities
 * hiring near you" cross-link block (mirrors the staticPagesFlushed →
 * professionLandingsLinksPlugin barrier contract).
 */
export const nursingLandingsFlushed: Promise<void> = nursingLandingsSignal.promise;
export function resolveNursingLandingsFlushed(): void {
  nursingLandingsSignal.resolve();
}

/**
 * Resolves with the list of above-floor health facilities that
 * {@link healthFacilitiesPlugin} emitted this build (a data-dependent subset
 * of the committed registry). Consumed by {@link healthFacilitiesLinksPlugin},
 * which links the nursing landings to them — never to a below-floor facility.
 */
export const healthFacilitiesFlushed: Promise<readonly EmittedFacility[]> =
  healthFacilitiesSignal.promise;
export function resolveHealthFacilitiesFlushed(facilities: readonly EmittedFacility[]): void {
  healthFacilitiesSignal.resolve(facilities);
}

/**
 * Resolves with the list of canonical paths {@link salaryProfessionCantonPages}
 * actually wrote this build (median-preset + job-floor gated subset of the
 * enumerated salary-intent routes). Consumed by
 * {@link salaryProfessionCantonLinksPlugin}, which injects a "salary by
 * profession and canton" link block into the per-locale HTML sitemap pages so
 * BFS-from-`/` reaches every emitted page (closing the
 * `sitemap-salary-profession-cantons.xml` orphan tier flagged by
 * `audit:max-bfs-depth`), mirroring the professionCantonsFlushed contract.
 */
export const salaryProfessionCantonsFlushed: Promise<readonly string[]> =
  salaryProfessionCantonsSignal.promise;
export function resolveSalaryProfessionCantonsFlushed(paths: readonly string[]): void {
  salaryProfessionCantonsSignal.resolve(paths);
}

/**
 * Resolves when {@link salaryStatsChCantonPages} has flushed every per-canton
 * salary-stats hub page (`/stipendi-{canton}/` + locale twins). Consumed by
 * {@link salaryProfessionCantonLinksPlugin}, which patches each canton hub with
 * a "salary by profession" spoke block (hub→spoke half of the bidirectional
 * hub-spoke rule, docs/SALARY-INTENT-CANONICAL-PLAN.md §4.2), so the hub pages
 * are guaranteed on disk before the patch reads them.
 */
export const salaryStatsFlushed: Promise<void> = salaryStatsSignal.promise;
export function resolveSalaryStatsFlushed(): void {
  salaryStatsSignal.resolve();
}

/**
 * Resolves with every `/aziende/{slug}/` employer-profile page
 * {@link employerProfilePagesPlugin} wrote this build (one entry per locale,
 * including noindex locales so downstream identity resolution cannot depend on
 * which shard happened to render an indexable page). Consumers use `indexable`
 * when they need a crawlable destination. Carries the display name for
 * identity and the composed title for links that mirror the destination.
 */
export let employerProfilesFlushed: Promise<readonly EmittedEmployerProfile[]> =
  employerProfilesSignal.promise;
/** Reset the profile inventory before each build, including watch rebuilds. */
export function registerEmployerProfilesProducer(): void {
  employerProfilesSignal = makeValueSignal<readonly EmittedEmployerProfile[]>();
  employerProfilesFlushed = employerProfilesSignal.promise;
}

export function resolveEmployerProfilesFlushed(profiles: readonly EmittedEmployerProfile[]): void {
  employerProfilesSignal.resolve(profiles);
}

/**
 * Resolves with every indexable `/tasse-frontalieri-comune/{slug}/` page
 * {@link fiscalMunicipalityPagesPlugin} wrote this build (below-floor
 * bridges excluded). `fiscalMunicipalityPagesPlugin` never published a
 * completion signal at all — unlike every sibling SEO-landing family, no
 * plugin ever linked INTO the 4 locale `FISCAL_HUB_PATH` hub pages (the hub
 * itself already links every above-floor comune below it), so the whole
 * `sitemap-comuni-fiscale.xml` shard shipped 33/33 unreachable from `/`
 * (audit:max-bfs-depth regression #4593). Consumed by
 * {@link fiscalMunicipalityLinksPlugin}, which injects a hub link into the
 * per-locale HTML sitemap pages — mirrors the professionCantonsFlushed /
 * employerProfilesFlushed contract exactly.
 */
export const fiscalMunicipalitiesFlushed: Promise<readonly string[]> =
  fiscalMunicipalitiesSignal.promise;
export function resolveFiscalMunicipalitiesFlushed(paths: readonly string[]): void {
  fiscalMunicipalitiesSignal.resolve(paths);
}

/**
 * Resolves with every indexable French border-municipality page
 * {@link frenchBorderMunicipalityPagesPlugin} wrote this build (below-floor
 * bridges excluded). Same orphan-tier hazard as
 * {@link fiscalMunicipalitiesFlushed} above (the hub already links every
 * above-floor commune below it, but nothing links INTO the hub) — consumed
 * by {@link frenchBorderMunicipalityLinksPlugin}, which injects a hub link
 * into the per-locale HTML sitemap pages.
 */
export const frenchBorderMunicipalitiesFlushed: Promise<readonly string[]> =
  frenchBorderMunicipalitiesSignal.promise;
export function resolveFrenchBorderMunicipalitiesFlushed(paths: readonly string[]): void {
  frenchBorderMunicipalitiesSignal.resolve(paths);
}

/**
 * Resolves with every indexable German border-municipality page
 * {@link germanBorderMunicipalityPagesPlugin} wrote this build (below-floor
 * bridges excluded). Same orphan-tier hazard/contract as
 * {@link frenchBorderMunicipalitiesFlushed} — consumed by
 * {@link germanBorderMunicipalityLinksPlugin}, which injects a hub link
 * into the per-locale HTML sitemap pages.
 */
export const germanBorderMunicipalitiesFlushed: Promise<readonly string[]> =
  germanBorderMunicipalitiesSignal.promise;
export function resolveGermanBorderMunicipalitiesFlushed(paths: readonly string[]): void {
  germanBorderMunicipalitiesSignal.resolve(paths);
}

/**
 * Resolves with every indexable Liechtenstein border-municipality page
 * {@link liechtensteinBorderMunicipalityPagesPlugin} wrote this build
 * (below-floor bridges excluded). Same orphan-tier hazard/contract as
 * {@link frenchBorderMunicipalitiesFlushed} — consumed by
 * {@link liechtensteinBorderMunicipalityLinksPlugin}, which injects a hub
 * link into the per-locale HTML sitemap pages.
 */
export const liechtensteinBorderMunicipalitiesFlushed: Promise<readonly string[]> =
  liechtensteinBorderMunicipalitiesSignal.promise;
export function resolveLiechtensteinBorderMunicipalitiesFlushed(paths: readonly string[]): void {
  liechtensteinBorderMunicipalitiesSignal.resolve(paths);
}

/**
 * Resolves with every indexable Austrian border-municipality page
 * {@link austrianBorderMunicipalityPagesPlugin} wrote this build (below-floor
 * bridges excluded). Same orphan-tier hazard/contract as
 * {@link frenchBorderMunicipalitiesFlushed} — consumed by
 * {@link austrianBorderMunicipalityLinksPlugin}, which injects a hub link
 * into the per-locale HTML sitemap pages.
 */
export const austrianBorderMunicipalitiesFlushed: Promise<readonly string[]> =
  austrianBorderMunicipalitiesSignal.promise;
export function resolveAustrianBorderMunicipalitiesFlushed(paths: readonly string[]): void {
  austrianBorderMunicipalitiesSignal.resolve(paths);
}
