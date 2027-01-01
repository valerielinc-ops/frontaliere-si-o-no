import { HOSPITALITY_CHEF_TITLE } from '../scripts/lib/culinary-role.mjs';
import { localizedJobDisplayTitle } from '../scripts/lib/job-title-identity.mjs';
import { readJsonFile } from '../scripts/lib/read-large-json.mjs';
import { selectLiveListingInventory } from '../scripts/lib/active-job-liveness.mjs';
import { isPaginationSitemapEligible, paginationRobots } from './shared/paginationIndexPolicy';
import { PAGINATION_NOINDEX_TARGET_MARKER } from '../packages/articles/engine/shared/paginationNoindexMarker.mjs';
import { CALC_HREF } from './shared/calcHref';
import { buildSalaryAnswer, searchSalaryMedian, hasSalaryIntent } from './shared/searchSalaryAnswer';
import {
  getJobSearchRoleProfile,
  getJobSearchRoleTokens,
  hasPotentialJobSearchQualifier,
  matchesJobSearchRoleProfile,
  prepareJobOccupationTerms,
  type JobSearchRoleProfile,
} from '../services/jobSearchRelevance';
/**
 * Related-search cluster landings — Vite build plugin.
 *
 * Phase 2 of canonicalizing the related-search URLs that the SPA's JobBoard
 * widget exposes (e.g. `/cerca-lavoro-ticino/ricerca-data-center-technician/`).
 * Phase 1 (audit script) populated `data/related-search-candidates.json`.
 * Phase B1 (AI enrichment) optionally populates
 * `data/related-search-enriched.json` with intro + 3-FAQ blocks per cluster.
 *
 * This plugin reads both files plus `data/jobs.json`, filters to clusters
 * with ≥5 emissions and no editorial collision, then emits one indexable
 * static HTML page per surviving cluster at:
 *   IT: /cerca-lavoro-ticino/ricerca-{slug-core}/
 *   EN: /en/find-jobs-ticino/search-{slug-core}/
 *   DE: /de/jobs-im-tessin/suche-{slug-core}/
 *   FR: /fr/trouver-emploi-tessin/recherche-{slug-core}/
 *
 * Mobile-first layout: the job-list section appears in source order BEFORE
 * any editorial filler (intro + FAQ go inside collapsed `<details>`). This
 * is critical — Googlebot reads source order, mobile users see source order
 * on collapse, and we MUST NOT inline 80 words above the listings.
 *
 * Hub index pages are emitted at:
 *   /{sectionLocalized}/{searchPrefix}/  (paginated at 200 entries / page)
 *
 * Anti-doorway mitigations:
 *   - Clusters with <3 matching jobs are SKIPPED entirely (no thin-content
 *     fallback) per CLAUDE.md non-negotiable rule #4.
 *   - Up to 30 jobs / page (cap).
 *   - Template intro is parameterized by jobCount + keyword + city +
 *     top-3-companies, so even when the AI cache is empty the body varies
 *     per-page.
 *   - When enrichment data has no FAQs for a cluster, the FAQ section is
 *     OMITTED rather than templated (better than fake content).
 *
 * Gates:
 *   - SKIP_RELATED_SEARCH_CLUSTERS=1 → fast-path exit, no files generated.
 *
 * The plugin DEGRADES GRACEFULLY when input files are missing (logs a
 * warning and returns 0 pages instead of failing the build).
 */

import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { truncateToClauseNonEmpty } from './shared/clauseTail.mjs';
import { Worker } from 'node:worker_threads';
import type { Plugin } from 'vite';
import { withPhaseInstrument } from './shared/phaseInstrument';

import { WriteCollector } from './batchWrite';
import {
  BASE_URL,
  buildCanonicalBridgePage,
  countHtmlBodyWords,
  MIN_INDEXABLE_WORDS,
  replaceRobotsMeta,
} from './constants';
import { buildFlatBridgeFromSibling } from './flatHtmlRedirectPlugin';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { getSafeDistPageTargets, isSafeDistPath } from './shared/distPathSafety';
import { hasClaimedOrReservedPath, isJobAliasRedirectPath } from './sharedWriteRegistry';
import { buildLocaleAlternateBlock } from './shared/localeAlternateBlock';
import { HREFLANG_LINK_RX } from './shared/headLinkPatterns';
import { endOfContentMultiplexHtml } from './lib/adSlotHtml';
import { sanitizeJobTitleForDisplay, stripLiteralMarkdown } from './shared/stripLiteralMarkdown';
import { ORPHAN_LANDING_SECTION } from './orphanQueryData';
import {
  buildTitleWithBrand,
  escapeForBudget,
  META_DESCRIPTION_MAX_CHARS,
  META_DESCRIPTION_MIN_CHARS,
  TITLE_MAX_CHARS,
  truncateHeadline,
  truncateHeadlineToMeasuredBudget,
} from './shared/titleSuffix';
import {
  getTrafficEvidenceFilter,
  type FilterDecision,
  type GscDemandEvidence,
  type UrlClass,
} from './shared/trafficEvidenceFilter';
import { hasClusterStopwordLead, isEmptySearchLabel } from './shared/searchSlugStopwords';
import { buildClusterThinHtml } from './shared/clusterThinShell';
import { EJP_STRIPPED_MARKER } from './shared/ejpMarker';
import { buildCareerLandingPath } from './careerLandingsData';
import { publicCompetitionsLink } from './shared/publicCompetitionsLink';
import { isPublicSectorJobInCity } from './careerJobsAggregate';
import {
  renderJobBoardCommuterContext,
  renderSearchQueryIntro,
  buildJobBoardCommuterFaqItems,
  type JobBoardCommuterContextOpts,
} from './shared/jobBoardCommuterContext';
import {
  getJobBoardSectionSlug,
  getSearchSlugPrefix,
  parseSearchSlugFilter,
  stripSearchQueryBoilerplate,
} from '../services/relatedSearchClusters';
import {
  CLUSTER_SEARCH_SEED_GLOBAL,
  buildClusterSearchSeed,
} from '../services/clusterSearchSeed';
import { isJunkSearchKeyword } from '../services/relatedSearchJunkTerms.mjs';
import { isPromptPlaceholder } from '../scripts/lib/prompt-placeholder.mjs';
import { ADSENSE_THIN_WORDS } from '../scripts/adsense-prereview-thresholds.mjs';
import { stemSearchToken, stemHaystack } from '../services/searchStem.mjs';
import { cantonSearchTokens } from '../services/cantonList';
import { encodeSearchGramAt, projectJobsForLocaleHaystack } from './relatedSearchPostingsCore.mjs';
import {
  AGGREGATE_KEY,
  isKnownCityHubSlug,
  resolveCantonSection,
  resolveJobCanton,
  resolveKnownJobCanton,
  type CantonLocale,
} from './shared/cantonSection';
import { splitClusterTokens } from './shared/clusterQueryTokens';
import { recoverLocalSectorJobs } from './shared/cantonSectorFallback';
import {
  getRelatedSearchClusterFloorFillEntries,
  getRelatedSearchClusterFloorFillSector,
  RELATED_SEARCH_CLUSTER_FLOOR_FILL_MIN_JOBS,
  RELATED_SEARCH_CLUSTER_FLOOR_FILL_SEEDS,
} from './relatedSearchClusterFloorFill';
import type { SectorHubKey } from './shared/jobSectorPaths';
import { buildCanonicalJobDetailPath } from './shared/jobDetailPath';
import type { Locale } from '../services/i18n';
import {
  COPY,
  KNOWN_CITIES,
  LOCALE_PREFIX,
  OG_LOCALE,
  SUPPORTED_LOCALES,
  type CandidateEntry,
  type CandidatesFile,
  type EnrichedEntry,
  type EnrichedFile,
  type LocaleCopy,
  type RelatedSearchClusterSummaryEntry,
  type RelatedSearchClustersSummaryFile,
  type RawJob,
} from './relatedSearchClustersData';
import {
  getActiveJobSitemapLocs,
  getJobSitemapAllowlist,
  jobsSeoPagesFlushed,
  registerRelatedSearchClustersProducer,
  resolveRelatedSearchClustersFlushed,
  shouldAwaitJobsSeoPagesFlushed,
  setActiveJobSitemapLocs,
  setJobSitemapAllowlist,
} from './shared/buildSignals';
import { parseAnnotatedSitemapUrls } from './shared/localeVariantSitemap';
import { NO_ITALIAN_JOB_SITEMAP_CHANGEFREQ } from './shared/activeJobSitemapEligibility';
import { SITEMAP_SHARD_CAP, padShardIndex } from '../scripts/lib/sitemap-limits.mjs';
import {
  isAuthoritativeJobSitemapShardFilename,
  isJobSitemapShardFilename,
  isJobSitemapFilename,
} from '../scripts/lib/sitemap-shard.mjs';
import { classifyCanonicalMismatch } from '../scripts/lib/canonicalExemptions.mjs';
import { readAttr, scanMarkupStartTagGroups, scanMarkupStartTags } from '../scripts/lib/html-attr.mjs';
import { MID_PLUGINS_FAST } from '../scripts/lib/mid-plugins-flag.mjs';
import { readHeadOrAll } from '../scripts/lib/readHead.mjs';
import { RELATED_SEARCH_MIRROR_MARKER } from './shared/relatedSearchMirrorMarker.mjs';
import { SEARCH_CLUSTER_NOINDEX_TARGET_MARKER } from './shared/searchClusterNoindexTargetMarker.mjs';
import { shouldEmitLocale, EMIT_ALL_LOCALES, localeOfDistPath } from './shared/localeEmitFilter';
import {
  normalizeRelatedSearchClusterPath,
  parseRelatedSearchClusterPathKey,
  relatedSearchClusterKeyFromAnyPath,
} from '../scripts/lib/related-search-cluster-path.mjs';
import {
  buildMinimalJobInput,
  getIncrementalManifestInputCache,
  getIncrementalManifestMap,
  logIncrementalManifestMemory,
  INCREMENTAL_MANIFEST_ENABLED,
} from './shared/incrementalManifest.mjs';
import {
  registerKeywordLandingPaths,
  registerRetiredKeywordLandingPaths,
  keywordLandingPlanSize,
  landingPathFromDistRelative,
  normalizeLandingPath,
} from './shared/keywordLandingPlan';
import { inlineScriptJson } from './shared/inlineJsonScript';
import {
  startTimer as profileStart,
  recordEmit as profileRecord,
  printSummary as printRelatedSearchProfile,
} from './shared/relatedSearchClustersProfiler';
import { forceGc } from './shared/forceGc';
import { readSelfAnonMb, resolveThresholds } from './shared/buildMemoryGuard';
import {
  createRelatedSearchContextGcCounters,
  decideRelatedSearchContextGc,
  isRelatedSearchContextGcEnabled,
  recordRelatedSearchContextGcCollection,
  recordRelatedSearchContextGcSample,
  shouldForceRelatedSearchContextGc,
} from './shared/relatedSearchContextGc';

// ── Constants ───────────────────────────────────────────────────────────

// MIN_JOB_COUNT — candidate-level frequency floor (audit time).
//
// Set to 1 (no filtering) so every audit-captured candidate slug — i.e.
// every slug JobBoard's SPA `<a href>` widget can produce on a page-visit —
// becomes eligible for emission. This is the upstream coverage contract:
// any link the SPA generates MUST resolve to a real page.
//
// MIN_MATCHING_JOBS — per-page emission floor (post job-matching).
//
// Set to 0 (2026-05-11): emit a static page for every candidate that has
// a non-empty keyword, even when AND-tier + OR-fill find 0 matching jobs
// in the current jobs.json. Two cohorts depended on relaxing this:
//   1. GSC-synthetic candidates from `ingest-gsc-orphans-into-candidates.mjs`
//      (slugs Google indexed in the past, whose source jobs have since
//      rotated out of jobs.json). With the previous floor of 3 these
//      slugs stayed 404, fueling the "Indicizzata Non trovata" cohort in
//      Search Console. Removing the floor makes the page emit; the SPA's
//      JobBoard hydration handles the empty result-set UX, while the
//      static crawler body keeps the AI intro + commuter-context prose
//      (~5-7 KB) so text-html-ratio stays above the 10% gate.
//   2. Audit-derived candidates with single-token slugs that don't AND-
//      match any job in jobs.json (rare — most are recovered via OR-fill,
//      but a few hundred slipped through).
//
// n=0 copy: `buildDescription` + `buildHeadline*` shift to a forward-
// framed phrasing ("Crea alert", "subscribe to alerts") instead of
// "0 offerte aperte" so SERP CTR doesn't tank on the empty pages.
const MIN_JOB_COUNT = 1;
const MIN_MATCHING_JOBS = 0;
const MAX_JOBS_PER_PAGE = 30;
const HUB_PAGE_SIZE = 200;
// Bounded top-N ricerca-* bridge injected into the aggregate Svizzera
// section landing (issue #4400) — mirrors the ~30-link TI-only bridge
// staticPagesPlugin already emits, sized up since Svizzera is the
// canonical parent for every cluster (not just TI's), see
// patchSvizzeraSectionLanding.
const SVIZZERA_HUB_BRIDGE_LINK_COUNT = 60;

// MIN_JOBS_FOR_INDEXABLE_CLUSTER (issue #4303 item 4) — distinct from
// MIN_MATCHING_JOBS above. MIN_MATCHING_JOBS=0 controls EMISSION (never
// return a 404 for a rotated-out candidate); this constant controls
// INDEXABILITY. Every cluster now canonicalizes under the Switzerland-wide
// aggregate section (`cantonGroup = AGGREGATE_KEY`, see ClusterContext
// docstring) regardless of the query's canton signal, so thin/near-empty
// clusters (<3 real matching jobs) previously stacked up as separate
// `index,follow` pages under `/cerca-lavoro-svizzera/ricerca-*/` — GSC
// showed 2.132 such pages averaging position 25.4 (issue #4303), well
// below the per-canton families that already gate+bridge (Zurigo 16.7,
// Berna 11.0). Below this floor, `renderClusterPage` emits a real
// `buildCanonicalBridgePage` bridge (200 OK, noindex,follow, self-canonical,
// visible link to the Svizzera hub and to the few real matching jobs)
// instead of a thin near-duplicate page. This does NOT reinstate
// the `return null` (→ 404) suppression a past reviewer rejected here (see
// the MIN_MATCHING_JOBS=0 comment above matchingJobs.length check below):
// the URL still resolves 200 with live, crawlable content: it just stops
// competing with the hub and real per-canton clusters for the same query.
const MIN_JOBS_FOR_INDEXABLE_CLUSTER = 3;

// Hysteresis: a page that already reached a sitemap leaves the index only when
// it drops below this, so a count oscillating around the floor does not flip
// robots on every deploy. A page never published still needs the floor above.
const MIN_JOBS_TO_STAY_INDEXABLE_CLUSTER = 2;

// The P1 demand gate deliberately does not add another inventory threshold.
// A substantive cluster that has Search Console demand can stay indexable with
// one or two matching jobs; `isClusterBelowFloor` still protects genuinely
// thin pages by rendering the existing same-URL canonical bridge.

// Lead-token stop-words live in shared/searchSlugStopwords.ts: the keyword
// landings of jobsSeoPagesPlugin apply the same list (P1 noindex plan).
export {
  CLUSTER_SLUG_LEAD_STOPWORDS_BY_LANG,
  clusterSlugLeadToken,
  hasClusterStopwordLead,
} from './shared/searchSlugStopwords';

// STRIP_CLUSTER_SEO_PROSE: when ON (default), drops the per-cluster
// commuter-context block (~5 KB raw: crawler methodology + Permesso G +
// tax formula + esempio + 4 visible <details> FAQ + tools links) AND the
// FAQPage JSON-LD on cluster landing pages. Across the ~102,827 cluster
// pages this surface emits, the saved per-page payload sums to ~150 MB
// gzip — enough to push the github-pages artifact back under the soft
// cap that started rejecting deploys ~14:00 UTC 2026-05-22. The
// cluster-specific H1, AI intro paragraphs (mention real employers /
// keyword / city), and Ricerche correlate cross-link nav are KEPT —
// they're the only parts that meaningfully differentiate one cluster
// page from another. Marker mirrors STRIP_EXPIRED_JOB_PROSE so
// audit:text-html-ratio skips matching pages via EJP_STRIPPED_MARKER.
// Opt out with STRIP_CLUSTER_SEO_PROSE=0 to re-emit the full prose
// (e.g. for an A/B test of organic CTR vs. SERP impressions).
const STRIP_CLUSTER_SEO_PROSE = (process.env.STRIP_CLUSTER_SEO_PROSE ?? '1') !== '0';
// EJP_STRIPPED_MARKER imported from ./shared/ejpMarker (single source of truth).
const CLUSTER_MIRROR_HREFLANG_LINK_RX = new RegExp(HREFLANG_LINK_RX.source, HREFLANG_LINK_RX.flags);

// ── Utilities ───────────────────────────────────────────────────────────

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Lower-case + NFD-strip (handles Zürich/Zurich, Genève/Geneva, etc.). */
function normalizeText(value: string): string {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

const PUBLIC_TENDER_CITY_KEYS = new Set(['bellinzona', 'lugano', 'mendrisio']);
const PUBLIC_TENDER_KEYWORDS: Record<Locale, ReadonlySet<string>> = {
  it: new Set(['concorso', 'concorsi', 'concorso pubblico', 'concorsi pubblici']),
  en: new Set(['public competition', 'public competitions', 'public sector jobs']),
  de: new Set(['offentliche stelle', 'offentliche stellen', 'offentliche arbeitsstelle', 'offentliche arbeitsstellen']),
  fr: new Set(['concours public', 'concours publics', 'emploi public', 'emplois publics']),
};

/** Recognize explicit public-sector search terms paired with a Ticino city. */
export function isPublicTenderIntent(keyword: string, city: string | null, locale: Locale): boolean {
  if (!city) return false;
  const normalizedKeyword = normalizeText(keyword).replace(/[^a-z0-9]+/g, ' ').trim();
  const normalizedCity = normalizeText(city).replace(/[^a-z0-9]+/g, ' ').trim();
  return PUBLIC_TENDER_KEYWORDS[locale].has(normalizedKeyword)
    && PUBLIC_TENDER_CITY_KEYS.has(normalizedCity);
}

function buildClusterHeadline(keyword: string, city: string | null, locale: Locale): string {
  if (city && isPublicTenderIntent(keyword, city, locale)) {
    return COPY[locale].publicTender.headline(city);
  }
  return buildHeadline(keyword, city, locale);
}

const CONCORSI_TI_PORTAL_URL = 'https://www.concorsi.ti.ch/';

/**
 * Tokenize a query string into [normalized, length>=2, stemmed] tokens.
 * Stemming (shared with the SPA via services/searchStem.mjs) collapses
 * derivational/plural variants onto a root so a slug query like
 * `…-cure-infermieristiche-…` matches "infermiere" jobs — the static page no
 * longer needs the SPA to over-recover after hydration.
 */
function tokenizeQuery(query: string): string[] {
  return normalizeText(query)
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 2)
    .map(stemSearchToken);
}

/**
 * The matching view of a cluster query: boilerplate stripped, then canton
 * names / "canton" markers / cross-border context words taken OUT of the
 * content tokens (shared/clusterQueryTokens.ts). `tokens` are stemmed content
 * words; `cantonCodes` filter the jobs; `removed` says something was taken out.
 * The split runs on RAW words so multi-word names ("san gallo") are seen whole.
 */
export function normalizeClusterQuery(term: string): {
  tokens: string[];
  cantonCodes: ReadonlySet<string>;
  removed: boolean;
  /** Content words joined, for the occupation-role derivation. */
  contentText: string;
} {
  const words = normalizeText(stripSearchQueryBoilerplate(term))
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 2);
  const split = splitClusterTokens(words);
  return {
    tokens: split.content.map(stemSearchToken),
    cantonCodes: new Set(split.cantonCodes),
    removed: split.removed,
    contentText: split.content.join(' '),
  };
}

/**
 * Build the per-locale normalized + STEMMED haystack once and cache it on the
 * job. The haystack is stemmed identically to the query tokens (and to the SPA
 * and the off-thread postings worker, all via stemHaystack/stemSearchToken in
 * services/searchStem.mjs) so substring matching aligns on roots, not surface
 * forms. The gram/postings index is built from this haystack, so the worker
 * MUST apply the same stemHaystack step to stay byte-identical.
 */
function buildJobHaystack(job: RawJob, locale: Locale): string {
  const title = job.titleByLocale?.[locale] ?? job.title ?? '';
  const description = job.descriptionByLocale?.[locale] ?? job.description ?? '';
  return stemHaystack(normalizeText(`${title} ${job.company ?? ''} ${job.location ?? ''} ${cantonSearchTokens(job.canton ?? '')} ${description}`));
}

const escapeForRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Longest-match-first city matchers, built ONCE at module load.
 *
 * `KNOWN_CITIES` is a module constant (relatedSearchClustersData.ts), so both
 * the longest-match ordering and each city's RegExp are build-invariant. They
 * used to be rebuilt INSIDE `detectCity`: one array copy + sort plus up to 36
 * `new RegExp` compilations on every call, and `buildClusterContext` calls it
 * once per candidate — 349,397 candidates on the `it` leg of deploy
 * 31065272867, i.e. ~12.5M regex compilations and 349k array sorts for a table
 * that never changes. Measured on that corpus: 70,000 calls go from 0.79 s to
 * 0.10 s (8x), which is ~3.9 s -> ~0.5 s at the CI candidate count. Charged to
 * the `bc:tokenize` bucket of `[related-search-profile]`.
 *
 * Output-identical: `Array#sort` is stable, so equal-length city names keep
 * their `KNOWN_CITIES` order — the same order the per-call sort produced — and
 * the patterns are character-for-character the ones built per call. None carry
 * the `g` flag, so `.test()` holds no `lastIndex` state and sharing one RegExp
 * across calls cannot change a result. Verified over 70,000 paired calls
 * (old vs new on the same terms): 0 mismatches.
 */
const CITY_MATCHERS: ReadonlyArray<{ readonly city: string; readonly re: RegExp }> = [...KNOWN_CITIES]
  .sort((a, b) => b.length - a.length)
  .map((city) => ({
    city,
    re: new RegExp(`(^|[\\s,/-])${escapeForRegExp(normalizeText(city))}($|[\\s,/-])`),
  }));

/** Trailing-city patterns for `stripCityFromKeyword`, same rationale, same bound. */
const TRAILING_CITY_RES: ReadonlyMap<string, RegExp> = new Map(
  KNOWN_CITIES.map((city) => [
    city,
    new RegExp(`[\\s,/-]+${escapeForRegExp(normalizeText(city))}$`),
  ]),
);

/** Detect a known city in a sample term (longest match wins). */
function detectCity(sampleTerm: string): string | null {
  if (!sampleTerm) return null;
  const lower = normalizeText(sampleTerm);
  for (const { city, re } of CITY_MATCHERS) {
    if (re.test(lower)) return city;
  }
  return null;
}

/** Strip a trailing city occurrence from the sample term, returning the keyword. */
function stripCityFromKeyword(sampleTerm: string, city: string | null): string {
  if (!city) return sampleTerm.trim();
  const lowerTerm = normalizeText(sampleTerm);
  // Falls back to an on-the-fly compile for a city outside KNOWN_CITIES, so the
  // function stays total for any caller-supplied string (tests pass ad-hoc ones).
  const trailingRe =
    TRAILING_CITY_RES.get(city) ?? new RegExp(`[\\s,/-]+${escapeForRegExp(normalizeText(city))}$`);
  if (!trailingRe.test(lowerTerm)) return sampleTerm.trim();
  return sampleTerm.replace(/[\s,/-]+\S+$/, '').trim() || sampleTerm.trim();
}

function capitalize(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

// ── Cache (skip slow emit when inputs unchanged) ────────────────────────

/**
 * Files whose content participates in the cache key. Any change to these
 * invalidates the cache and forces a full re-emit.
 *   - jobs.json: changes daily via cron crawlers
 *   - candidates / enriched: changes weekly via the audit pipeline
 *   - plugin source: any code edit invalidates cache
 *   - shared helpers: emit shape depends on them
 *   - relatedSearchClusters service: shared with the SPA, defines slugs
 */
const CACHE_KEY_INPUTS = [
  'data/jobs.json',
  'data/related-search-candidates.json',
  'data/related-search-enriched.json',
  // GSC/GA4/PostHog-driven mirror set: when the weekly workflow rewrites
  // this file the build must re-emit so the new mirror paths land in dist.
  // Missing file is hashed as `missing:<rel>` by computeCacheKey, so
  // bootstrap stub vs. populated data still produce distinct cache keys.
  'data/indexed-cluster-urls.json',
  // P1 demand gate reads `gsc.pages` from here, and both modules decide
  // indexability: a cache hit restores `sitemapLocs` verbatim, so any change to
  // them must re-run the decision.
  'data/evidence-index.json',
  'build-plugins/shared/trafficEvidenceFilter.ts',
  'build-plugins/shared/searchSlugStopwords.ts',
  'build-plugins/shared/clusterQueryTokens.ts',
  'services/cantonList.ts',
  'data/canton-url-slugs.json',
  'scripts/lib/related-search-cluster-path.mjs',
  'build-plugins/relatedSearchClustersPlugin.ts',
  'build-plugins/shared/jobDetailPath.ts',
  'build-plugins/relatedSearchClustersData.ts',
  'build-plugins/careerJobsAggregate.ts',
  'build-plugins/shared/cantonResolvers.mjs',
  'build-plugins/careerLandingsData.ts',
  'build-plugins/shared/publicCompetitionsLink.ts',
  'build-plugins/orphanQueryData.ts',
  'scripts/lib/query-tokenizer.mjs',
  'services/jobSearchIntent.ts',
  'services/jobSearchRelevance.ts',
  'services/professionSynonyms.ts',
  'services/professionSynonymsCore.mjs',
  'scripts/lib/profession-taxonomy.mjs',
  'build-plugins/shared/searchSalaryAnswer.ts',
  'build-plugins/shared/realSalaryMedian.ts',
  'build-plugins/shared/calcHref.ts',
  'services/crossBorderEmploymentFacts.ts',
  'build-plugins/shared/seoPageShell.ts',
  'build-plugins/shared/seoContentTokens.ts',
  'build-plugins/shared/titleSuffix.ts',
  'build-plugins/shared/jobBoardCommuterContext.ts',
  'services/relatedSearchClusters.ts',
  // Stemmer shared with the SPA + postings worker: a change here alters which
  // jobs each cluster page matches, so it must bust the emit cache.
  'services/searchStem.mjs',
  'build-plugins/relatedSearchPostingsWorker.mjs',
  // Holds the worker's haystack + postings logic since the sparse pre-pass.
  'build-plugins/relatedSearchPostingsCore.mjs',
];

// v2 (2026-05-07) invalidates v1 entries that were saved before the
// dropNoindexLocs filter was added — those cached sitemaps still listed
// 2 cluster URLs that another plugin (jobsSeoPagesPlugin's
// search-stats-landing emit) overwrites with `noindex,follow`. Bumping
// the version forces a fresh emit on next build so the filter runs.
//
// v3 (2026-05-10) extends dropNoindexLocs → dropOverwrittenLocs to also
// drop URLs whose dist/ HTML carries a `<link rel="canonical">` pointing
// elsewhere — typically jobsSeoPagesPlugin's previousSlugs bridge for an
// active job whose old slug coincides with a cluster candidate
// (e.g. `ricerca-{job-slug}` collides with the candidate harvested from
// the GSC 404 cohort). The bridge HTML self-canonicalizes to the current
// slug, so listing the bridge URL in sitemap-search-clusters.xml fails
// audit:sitemap-canonicals + validate:sitemap-pages.
//
// v4 (2026-05-11) lowers MIN_MATCHING_JOBS from 3 → 0. Previously skipped
// clusters (GSC orphans with expired source jobs; audit-derived slugs
// whose tokens don't AND-match any current job) now emit. Bumping the
// version invalidates v3 caches so the new pages render on next build.
//
// v5 (2026-05-18) shards sitemap-search-clusters.xml into <45k-URL files
// (sitemap-search-clusters-001.xml, …) so we stay under the sitemaps.org
// 50k hard cap. Old single-file caches would restore one 81k file and
// reintroduce the violation — bump invalidates them.
//
// v6 (2026-05-29, issue #911) adds `crossSectionMirrorLocs` to the manifest:
// the legacy per-canton mirror URLs (canonical → Svizzera) that THIS plugin
// overwrites in dist/, so the cache-hit path can drop them from
// sitemap-jobs.xml (written by jobsSeoPagesPlugin, which lists them as
// self-canonical TI before our overwrite). Old caches lack the field → bump
// invalidates them so the next build re-emits and repopulates it.
//
// v7 (2026-06-15) routes the matcher through the shared root stemmer
// (services/searchStem.mjs): query tokens AND job haystacks are now stemmed, so
// the AND/OR job set for every cluster page changes (e.g. `…-infermieristiche-…`
// now matches "infermiere" jobs). Old v6 caches hold the un-stemmed pages —
// bump invalidates them so the next build re-emits with root matching.
//
// v8 (2026-07-18, run 29636707053) fixes the locale-shard render-skip branch
// leaking below-floor cross-locale cluster URLs into `sitemapLocs` (it pushed
// every cross-locale loc unconditionally, never applying the
// MIN_JOBS_FOR_INDEXABLE_CLUSTER floor the owning shard's renderClusterPage
// applies) — 31,624 noindex bridge URLs ended up self-canonical in
// sitemap-search-clusters shards, failing audit:sitemap-canonicals,
// validate:canonical and validate:content-quality. Old v7 caches still hold
// the leaked locs — bump invalidates them so the next build recomputes the
// floor decision for every cross-locale entry.
//
// v9 (2026-08-03, issue #5066) lowers SITEMAP_SHARD_CAP from 45,000 to
// 39,000 so full-by-design cluster shards land below the weekly monitor's
// 42,000 WARNING floor (see SITEMAP_SHARD_CAP comment above). Old v8 caches
// still hold shards boundary-split at 45,000 — bump forces a fresh emit that
// re-shards at the new, smaller cap.
//
// v10 (2026-08-06, run 31077435060) fixes the SECOND divergence of the same
// kind v8 fixed. PR #5187 gave cluster pages a second reason to ship `noindex`
// (the traffic-evidence inert band) and wired it into the owning-shard render
// path only, so the locale-shard render-skip branch — which still applied just
// v8's MIN_JOBS_FOR_INDEXABLE_CLUSTER check — kept every inert-band loc for the
// three locales it does not own: 106,276 noindex URLs in
// sitemap-search-clusters-*.xml, failing validate:content-quality and
// validate:sitemap-pages, with `publish` skipped since 2026-08-05T23:14Z. Both
// producers now read `sitemapEligible` from `decideClusterEmission`. Old v9
// caches still hold the leaked locs, and the cache-hit path restores
// `sitemapLocs` verbatim without re-running either producer — bump invalidates
// them so the next build recomputes membership from the unified predicate.
//
// v11 (2026-09-08, issues #7868/#7870) makes retirement manifests a strict
// evidence boundary. A v10 manifest may omit `retiredFiles` or contain a
// cache-hit collision that the evidence loader cannot safely classify; it must
// never be restored after the retirement pair/path guards below exist.
//
// Issue #4383 item 2 (verified 2026-07-18, no staleness gap found): a stale
// v7-cached shard can never coexist with a fresh v8 shard. `computeCacheKey`
// below hashes `version:${CACHE_VERSION}` directly INTO the sha256 digest
// used as the cache dir name (`.cache/related-search-clusters/<hash>`), so a
// v7 build and a v8 build address physically DIFFERENT directories even
// when every other input byte is identical — there is no shared mutable
// "current cache" location a version bump could leave half-updated.
// `tryRestoreFromCache` also independently rejects `manifest.version !==
// CACHE_VERSION` as defense-in-depth. More importantly, the only workflows
// that run BUILD_LOCALE-sharded builds (deploy.yml, deploy-matrix-
// experiment.yml, matrix-equivalence-check.yml) all set
// `RELATED_SEARCH_CLUSTERS_NO_CACHE=1` unconditionally, so `cacheEnabled`
// below is `false` on every shard and this on-disk cache is never read or
// written at all during a production sharded deploy — each shard always
// does a full fresh emit from `data/*.json`. The cache only activates for
// non-sharded monolith builds (cathedral-seo-gates-check.yml, local dev),
// which run as one process with one CACHE_VERSION value — no shard-vs-shard
// mismatch is possible there either. (adsense-prereview.yml was in this list
// until issue #4943: it no longer builds at all — it audits the live site over
// HTTP — because the monolith build it ran to produce dist/ was OOM-killed by
// the host on every run since 2026-07-07.)
// v15: floor-fill jobs must have an active localized detail URL before they
// can affect rendered output or the cluster indexability floor.
// v16: admit the curated care-assistant route and recompute floor fill from the job allowlist.
// v17: restore curated routes when their harvested candidate failed admission.
const CACHE_VERSION = 'v17';

// `SITEMAP_SHARD_CAP` and `padShardIndex` are imported from
// scripts/lib/sitemap-limits.mjs — see that module for why 39,000 and not
// Google's 50,000. They used to be declared here AND (as
// `DEFAULT_CAP_PER_SHARD`/`padIndex`) in scripts/lib/sitemap-shard.mjs, each
// comment naming the other as a sibling to keep in lockstep by hand.
const SITEMAP_SHARD_PREFIX = 'sitemap-search-clusters';
const CLUSTER_SITEMAP_FILE_RE = /^sitemap-search-clusters(?:-\d+)?\.xml$/;

export function isClusterSitemapFilename(filename: string): boolean {
  return CLUSTER_SITEMAP_FILE_RE.test(filename);
}

// The alias plugin runs after this plugin's closeBundle hook. Publish the
// completed mirror set through the module boundary so the final dist-truth
// pass can preserve the producer's explicit mirror exclusion contract.
let finalSitemapMirrorLocs: string[] = [];

export function getFinalSitemapMirrorLocs(): ReadonlyArray<string> {
  return finalSitemapMirrorLocs.slice();
}

function shardFilename(index: number): string {
  return `${SITEMAP_SHARD_PREFIX}-${padShardIndex(index)}.xml`;
}

/**
 * Remove any pre-existing cluster sitemap files (single-file legacy +
 * stale shard residue from a previous, longer run). Returns the list of
 * filenames removed so callers can log if desired.
 */
function clearStaleClusterSitemaps(distDir: string): string[] {
  const removed: string[] = [];
  if (!fs.existsSync(distDir)) return removed;
  for (const file of fs.readdirSync(distDir)) {
    if (!CLUSTER_SITEMAP_FILE_RE.test(file)) continue;
    try {
      fs.unlinkSync(path.join(distDir, file));
      removed.push(file);
    } catch {
      // best-effort cleanup
    }
  }
  return removed;
}

interface CacheManifest {
  version: string;
  generatedAt: string;
  files: string[];                         // dist-relative paths
  hubs: { locale: Locale; url: string }[]; // hub URLs for re-injection
  sitemapLocs: string[];                   // for master sitemap patch
  // Legacy per-canton mirror loc URLs (canonical → Svizzera) overwritten by
  // this plugin in dist/. Persisted so the cache-hit path can drop them from
  // sitemap-jobs.xml (issue #911). Optional for back-compat with pre-v6 caches.
  crossSectionMirrorLocs?: string[];
  // Top-N ranked cluster links per locale for the aggregate Svizzera section
  // landing (issue #4400 — that landing had zero crawlable path to its own
  // ricerca-* pages). Persisted so a cache-hit build can still patch the
  // landing without re-deriving matchingJobs counts. Optional for back-compat
  // with pre-this-change caches (cache-hit path treats missing as empty).
  svizzeraLinks?: { locale: Locale; links: { label: string; path: string }[] }[];
  // Subset of `files` that holds junk-doorway WITHDRAWAL documents (issue
  // #7316), not landings this build advertises. They must be restored as
  // files — the withdrawal is the point — but must stay OUT of the
  // keyword-landing plan, exactly as the emit path keeps them out of
  // `plannedPaths`. Without this split the cache-hit path would register a
  // `noindex` page as a PLANNED landing and `transformHreflang` would keep
  // the alternates pointing at it, giving the two build paths opposite
  // hreflang signals for the same URL. Optional for back-compat; every
  // manifest this build can read is written by this same file (it is a
  // `CACHE_KEY_INPUTS` entry, so an older manifest can never match the key).
  retiredFiles?: string[];
  emittedCount: number;
}

function computeCacheKey(rootDir: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(`floor:${MIN_JOB_COUNT}\0`);
  hash.update(`version:${CACHE_VERSION}\0`);
  for (const rel of CACHE_KEY_INPUTS) {
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full)) {
      hash.update(`missing:${rel}\0`);
      continue;
    }
    // For huge inputs (jobs.json is ~30 MB) read the bytes directly.
    hash.update(fs.readFileSync(full));
    hash.update(`\0${rel}\0`);
  }
  return hash.digest('hex').slice(0, 16);
}

function cacheDirFor(rootDir: string, cacheKey: string): string {
  return path.join(rootDir, '.cache', 'related-search-clusters', cacheKey);
}

function readCacheManifest(rootDir: string, cacheKey: string): CacheManifest | null {
  const manifestPath = path.join(cacheDirFor(rootDir, cacheKey), 'manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as CacheManifest;
    if (manifest.version !== CACHE_VERSION || !Array.isArray(manifest.files)) return null;
    return manifest;
  } catch {
    return null;
  }
}

export async function tryRestoreFromCache(
  rootDir: string,
  distDir: string,
  cacheKey: string,
): Promise<CacheManifest | null> {
  const cacheDir = cacheDirFor(rootDir, cacheKey);
  const manifest = readCacheManifest(rootDir, cacheKey);
  if (!manifest) return null;

  // Streamed disk-to-disk copy in parallel batches. Bypasses the
  // WriteCollector path on purpose: that path buffers each file's content
  // in memory + recomputes a sha256 per file, which on the GH free-tier
  // 7 GB runner pushed the process into swap thrashing and made cache HIT
  // restore (~418s) about as slow as a full emit (~414s) — defeating the
  // point of caching. fs.promises.copyFile streams bytes directly so peak
  // memory stays bounded by `concurrency × OS pipe buffer` (~MB), not by
  // the total HTML payload (~320 MB).
  //
  // Concurrency 64 chosen empirically: enough to saturate libuv's default
  // 4-thread pool with mkdir overlap, low enough to avoid EMFILE on the
  // runner's default ulimit (1024 open files).
  const concurrency = 64;
  // Job alias reservations are build-scoped, while the cache key is not. A
  // cache produced before a reservation must not recreate either static
  // representation of that alias on a later cache HIT.
  const files = manifest.files.filter((rel) =>
    !hasClaimedOrReservedPath(path.resolve(distDir, rel)));
  const retiredFiles = manifest.retiredFiles?.filter((rel) =>
    !hasClaimedOrReservedPath(path.resolve(distDir, rel)));
  const ensuredDirs = new Set<string>();
  let restored = 0;
  let missing = 0;

  for (let i = 0; i < files.length; i += concurrency) {
    const batch = files.slice(i, i + concurrency);
    await Promise.all(batch.map(async (rel) => {
      const src = path.join(cacheDir, 'files', rel);
      const dst = path.join(distDir, rel);
      try {
        const dir = path.dirname(dst);
        if (!ensuredDirs.has(dir)) {
          fs.mkdirSync(dir, { recursive: true });
          ensuredDirs.add(dir);
        }
        await fs.promises.copyFile(src, dst);
        restored++;
      } catch (err) {
        // ANY failure here leaves `dst` absent from dist/, and that is a
        // CORRUPT restore regardless of errno: `saveToCache` only lists rels
        // it actually copied, and the plugin source is a `CACHE_KEY_INPUTS`
        // entry, so no manifest written by an older (pre-#7755) build can
        // ever match this key. ENOENT means the blob is gone; EMFILE (the
        // very risk the concurrency note above weighs), EACCES, ENOSPC, EIO
        // and ENOTDIR mean the copy did not land — downstream the difference
        // is nil, because the landing plan is registered from
        // `manifest.files`, not from what reached the disk. Count them all
        // and let the caller invalidate — a silent skip shipped a dist/ with
        // missing cluster pages while `restoredKeywordLandingPaths` still
        // registered them as planned landings.
        missing++;
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          // Different diagnostic: the blob exists but the copy failed, so the
          // cache dir is fine and the runner (fd limit, perms, disk) is not.
          console.warn(`\x1b[33m[related-search-clusters]\x1b[0m restore failed for ${rel}:`, err);
        }
      }
    }));
  }

  // Criterion (issue #7755): ONE entry that did not land invalidates the
  // whole restore — missing blob or failed copy, the outcome on disk is the
  // same.
  // A partial restore is indistinguishable from a complete one downstream —
  // the plan is registered from `manifest.files`, not from what landed on
  // disk — so the only honest fallback is to re-emit. Ordinary emitted files
  // are harmless because the emit path rewrites the same set; historical
  // retirement files need the explicit replay below because the current
  // candidate set may no longer enumerate the doorway.
  if (missing > 0) {
    console.warn(
      `\x1b[33m[related-search-clusters]\x1b[0m cache INVALID (key=${cacheKey}): ${missing}/${files.length} manifest entries failed to restore — falling back to a full emit`,
    );
    // A partial restore may already have copied a stale WITHDRAWAL document,
    // while the full emit below can no longer discover the old junk candidate
    // (the current candidate list and the historical manifest are different
    // populations). Re-apply the manifest's retired files before returning
    // null, so the fallback cannot leave a live doorway behind; the caller
    // also carries these rels into the next cache save.
    const reapplied = reapplyRetiredManifestFiles(distDir, retiredFiles ?? []);
    if (reapplied > 0) {
      console.warn(
        `\x1b[33m[related-search-clusters]\x1b[0m cache INVALID (key=${cacheKey}): re-applied ${reapplied} manifest retirement file(s) before full emit`,
      );
    }
    return null;
  }

  return {
    ...manifest,
    files,
    ...(retiredFiles ? { retiredFiles } : {}),
    emittedCount: restored,
  };
}

/**
 * A valid cache manifest can include a job alias that this build's jobs
 * producer is about to reserve. Wait before `tryRestoreFromCache` snapshots
 * that reservation set; cache misses and isolated/FAST_BUILD consumers keep
 * their existing no-wait path.
 */
export async function tryRestoreFromCacheAfterJobsFlush(
  rootDir: string,
  distDir: string,
  cacheKey: string,
): Promise<CacheManifest | null> {
  if (readCacheManifest(rootDir, cacheKey) && shouldAwaitJobsSeoPagesFlushed()) {
    await jobsSeoPagesFlushed;
  }
  return tryRestoreFromCache(rootDir, distDir, cacheKey);
}

export function saveToCache(
  rootDir: string,
  distDir: string,
  cacheKey: string,
  emittedFiles: ReadonlyArray<string>,
  hubs: ReadonlyArray<{ locale: Locale; url: string }>,
  sitemapLocs: ReadonlyArray<string>,
  crossSectionMirrorLocs: ReadonlyArray<string>,
  svizzeraLinks: ReadonlyArray<{ locale: Locale; links: { label: string; path: string }[] }>,
  retiredFiles: ReadonlyArray<string> = [],
): number {
  const cacheDir = cacheDirFor(rootDir, cacheKey);
  // Wipe stale entries for the same key (defensive — should never collide).
  fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(cacheDir, 'files'), { recursive: true });

  // Two sets on purpose. `visited` dedupes the input list; `stored` is the
  // subset whose blob actually landed under `cacheDir/files`, and it is the
  // ONLY one the manifest may advertise. Marking a rel as stored before the
  // `existsSync` guard produced a manifest that promised files the cache did
  // not hold: on the next cache HIT `tryRestoreFromCache` swallowed the
  // ENOENT and `restoredKeywordLandingPaths` registered a landing whose file
  // was never written to dist/ (issue #7755).
  const visited = new Set<string>();
  const stored: string[] = [];
  let skipped = 0;
  for (const rel of emittedFiles) {
    if (visited.has(rel)) continue;
    visited.add(rel);
    if (isJobAliasRedirectPath(path.resolve(distDir, rel))) continue;
    const src = path.join(distDir, rel);
    if (!fs.existsSync(src)) {
      skipped++;
      continue;
    }
    const dst = path.join(cacheDir, 'files', rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    stored.push(rel);
  }
  if (skipped > 0) {
    console.warn(
      `\x1b[33m[related-search-clusters]\x1b[0m ${skipped} emitted file(s) missing from dist/ at cache-save time: excluded from the manifest`,
    );
  }
  const copied = stored.length;

  const manifest: CacheManifest = {
    version: CACHE_VERSION,
    generatedAt: new Date().toISOString(),
    files: stored.slice(),
    hubs: hubs.slice(),
    sitemapLocs: sitemapLocs.slice(),
    crossSectionMirrorLocs: crossSectionMirrorLocs.slice(),
    svizzeraLinks: svizzeraLinks.slice(),
    // Only the ones that actually made it into `files`: a retirement whose
    // source was missing at copy time is not restored either, so recording it
    // would exclude a path that is never registered in the first place.
    retiredFiles: (() => {
      const storedSet = new Set(stored);
      return retiredFiles.filter((rel) => storedSet.has(rel));
    })(),
    emittedCount: copied,
  };
  fs.writeFileSync(
    path.join(cacheDir, 'manifest.json'),
    JSON.stringify(manifest, null, 2),
    'utf-8',
  );
  return copied;
}

// ── File loading ────────────────────────────────────────────────────────

function loadCandidates(rootDir: string): CandidateEntry[] {
  const candidatesPath = path.join(rootDir, 'data', 'related-search-candidates.json');
  if (!fs.existsSync(candidatesPath)) {
    console.warn('\x1b[33m[related-search-clusters]\x1b[0m candidates file missing — skipping (soft).');
    return [];
  }
  try {
    const raw = JSON.parse(fs.readFileSync(candidatesPath, 'utf-8')) as CandidatesFile;
    if (!Array.isArray(raw.candidates)) {
      console.warn('\x1b[33m[related-search-clusters]\x1b[0m candidates file has unexpected shape — skipping.');
      return [];
    }
    return raw.candidates;
  } catch (err) {
    console.warn('\x1b[33m[related-search-clusters]\x1b[0m failed to parse candidates file:', err);
    return [];
  }
}

/**
 * Issue #4383 item 1 (verified 2026-07-18, no bug found): `data/related-
 * search-enriched.json` is written by `scripts/enrich-related-search-
 * clusters.mjs` as a SINGLE globally-keyed file — `entries` is one flat
 * `Record<string, EnrichedEntry>` covering ALL 4 locales, keyed by
 * `${locale}::${slug}` (see `EnrichedFile` in relatedSearchClustersData.ts).
 * The generator's `--locale=`/`--force` CLI flags only scope which
 * candidates get (re)enriched or evicted in a given run (`prunableLocales`
 * in that script) — they never partition or truncate the output file's
 * existing entries for other locales. The production weekly refresh
 * (`.github/workflows/snapshot-jobs-weekly.yml`) runs the script with NO
 * `--locale` filter and commits one file spanning it/en/de/fr.
 *
 * Every BUILD_LOCALE shard in a single deploy run loads the byte-identical
 * copy of this file: deploy.yml's `prep` job tars `data/` ONCE and every
 * locale-shard `build-locale` matrix job restores that same
 * `prepared-snapshot` artifact before building. So the composite-key
 * lookups against this map (below-floor-bridge exemption checks at the
 * cross-locale skip path and the owning-shard render path, both keyed
 * `${locale}::${slug}`) are safe — a non-`it` shard's lookup for an
 * `it`-authored (or any other locale's) enriched entry finds it, because
 * that locale's entries live in the SAME shared `entries` map this shard
 * loaded. There is no locale-partitioning gap to reintroduce the sitemap
 * self-canonical leak class PR #4382 fixed.
 */
function loadEnriched(rootDir: string): Record<string, EnrichedEntry> {
  const enrichedPath = path.join(rootDir, 'data', 'related-search-enriched.json');
  if (!fs.existsSync(enrichedPath)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(enrichedPath, 'utf-8')) as EnrichedFile;
    return raw && raw.entries && typeof raw.entries === 'object' ? raw.entries : {};
  } catch (err) {
    console.warn('\x1b[33m[related-search-clusters]\x1b[0m failed to parse enriched file:', err);
    return {};
  }
}

function loadJobs(rootDir: string): RawJob[] {
  const jobsPath = path.join(rootDir, 'data', 'jobs.json');
  if (!fs.existsSync(jobsPath)) {
    console.warn('\x1b[33m[related-search-clusters]\x1b[0m jobs.json missing — no listings will be rendered.');
    return [];
  }
  try {
    const raw = readJsonFile(jobsPath) as unknown;
    return selectLiveListingInventory(Array.isArray(raw) ? raw as RawJob[] : []);
  } catch (err) {
    console.warn('\x1b[33m[related-search-clusters]\x1b[0m failed to parse jobs.json:', err);
    return [];
  }
}

type RelatedSearchClusterSummaryIndex = ReadonlyMap<string, RelatedSearchClusterSummaryEntry | null>;

/** Bind positional matches to the ordered, liveness-filtered inventory. */
export function relatedSearchJobInventoryDigest(jobs: ReadonlyArray<RawJob>): string {
  const hash = crypto.createHash('sha256');
  for (const job of jobs) hash.update(JSON.stringify(job)).update('\n');
  return hash.digest('hex');
}

function validFloorFillMatchIndexes(
  entry: RelatedSearchClusterSummaryEntry,
  needsFloorFill: boolean,
  jobCount: number,
): boolean {
  const indexes = entry.floorFillMatchIndexes;
  if (!needsFloorFill) return indexes === undefined;
  return Array.isArray(indexes)
    && indexes.length === entry.matchingJobCount
    && new Set(indexes).size === indexes.length
    && indexes.every((index) => Number.isInteger(index) && index >= 0 && index < jobCount);
}

/**
 * Read the authoritative all-locale matching summary produced by the shared
 * prep job. A shard uses it only for foreign locales; the owning locale still
 * runs the full matcher so its HTML/JSON stays on the original path.
 *
 * The candidate/job cardinalities are deliberately checked here. A stale or
 * partial summary must fall back to the exact matcher, never silently change
 * sitemap, hreflang or legacy-mirror decisions.
 */
export function loadRelatedSearchClusterSummary(
  rootDir: string,
  candidates: ReadonlyArray<CandidateEntry>,
  jobs: ReadonlyArray<RawJob>,
): RelatedSearchClusterSummaryIndex | null {
  const summaryPath = path.join(rootDir, 'data', 'related-search-clusters-summary.json');
  if (!fs.existsSync(summaryPath)) return null;

  let raw: RelatedSearchClustersSummaryFile;
  try {
    raw = JSON.parse(fs.readFileSync(summaryPath, 'utf-8')) as RelatedSearchClustersSummaryFile;
  } catch (err) {
    console.warn('\x1b[33m[related-search-clusters]\x1b[0m failed to parse matching summary — falling back to exact matching:', err);
    return null;
  }

  if (
    raw?.version !== 3
    || raw.candidateCount !== candidates.length
    || raw.jobCount !== jobs.length
    || raw.jobInventoryDigest !== relatedSearchJobInventoryDigest(jobs)
    || !Array.isArray(raw.entries)
    || !Array.isArray(raw.skippedKeys)
  ) {
    console.warn(
      '\x1b[33m[related-search-clusters]\x1b[0m matching summary inputs do not match this shard — falling back to exact matching',
    );
    return null;
  }

  const candidateKeys = new Set(candidates.map((candidate) => `${candidate.locale}::${candidate.slug}`));
  const floorFillKeys = new Set(getRelatedSearchClusterFloorFillEntries().map(([key]) => key));
  const index = new Map<string, RelatedSearchClusterSummaryEntry | null>();
  for (const entry of raw.entries) {
    if (
      !entry
      || typeof entry.key !== 'string'
      || !candidateKeys.has(entry.key)
      || typeof entry.keyword !== 'string'
      || (entry.city !== null && typeof entry.city !== 'string')
      || !Number.isInteger(entry.matchingJobCount)
      || entry.matchingJobCount < 0
      || !Number.isInteger(entry.floorFillJobCount)
      || entry.floorFillJobCount < 0
      || !validFloorFillMatchIndexes(
        entry,
        floorFillKeys.has(entry.key) && entry.matchingJobCount < RELATED_SEARCH_CLUSTER_FLOOR_FILL_MIN_JOBS,
        jobs.length,
      )
      || typeof entry.legacyCantonGroup !== 'string'
      || index.has(entry.key)
    ) {
      console.warn(
        '\x1b[33m[related-search-clusters]\x1b[0m matching summary contains an invalid entry — falling back to exact matching',
      );
      return null;
    }
    index.set(entry.key, entry);
  }

  for (const key of raw.skippedKeys) {
    if (typeof key !== 'string' || !candidateKeys.has(key) || index.has(key)) {
      console.warn(
        '\x1b[33m[related-search-clusters]\x1b[0m matching summary contains an invalid skipped key — falling back to exact matching',
      );
      return null;
    }
    index.set(key, null);
  }

  if (index.size !== candidateKeys.size) {
    console.warn(
      '\x1b[33m[related-search-clusters]\x1b[0m matching summary is incomplete — falling back to exact matching',
    );
    return null;
  }

  return index;
}

/**
 * Parse a cluster URL path into its (locale, slug) key so we can bucket the
 * GSC-driven mirror paths by the same key the render loop uses.
 *
 * Returns null when the path doesn't match the cluster shape — including the
 * Svizzera aggregator sections, since those ARE the canonical and don't need
 * a mirror entry.
 *
 * Uses the same parser as scripts/refresh-indexed-cluster-urls.mjs. Keeping
 * the grammar in one module prevents the data producer and consumer from
 * bucketing the same path differently.
 */
function parseClusterPathKey(p: string): { locale: Locale; slug: string } | null {
  const parsed = parseRelatedSearchClusterPathKey(p);
  if (!parsed) return null;
  return parsed as { locale: Locale; slug: string };
}

/**
 * Same shape, aggregator sections INCLUDED (issue #7753).
 *
 * `parseClusterPathKey` excludes them on purpose: it answers "is this a MIRROR
 * that needs a separate entry", and the Svizzera aggregate is the canonical, so
 * it is never a mirror. The publication-evidence question is the opposite one —
 * "was a page for this (locale, slug) ever written" — and there the aggregate
 * canonical is the FIRST path to count, since it is where every cluster
 * canonicalizes since #4400. Built from the same two sources so the section
 * prefixes cannot drift apart between the two readings.
 */
function clusterKeyFromAnyPath(p: string): string | null {
  return relatedSearchClusterKeyFromAnyPath(p);
}

/**
 * `${locale}::${slug}` of every cluster doorway a PREVIOUS build of this plugin
 * actually wrote, read from the manifests left under
 * `.cache/related-search-clusters/<key>/manifest.json` (issue #7753).
 *
 * Second source of publication evidence next to `data/indexed-cluster-urls.json`:
 * that file only knows the URLs GSC/GA4/PostHog still SEE, so a doorway that was
 * published and never got a click is invisible to it. A manifest, on the other
 * hand, is this plugin's own record of what it emitted.
 *
 * Every key directory is read, not just the current one: `computeCacheKey`
 * hashes the data inputs, so the build that is asking this question is by
 * definition on a cache MISS and its own directory does not exist yet. Manifests
 * of any `version` that carry the retirement split count — an old cache is
 * still a record of a real emit, and the question here is history, not
 * restorability. A manifest without that split is deliberately ignored. An
 * old manifest with the collision signature is also ignored: it cannot
 * poison every future build, while a collision in the current cache format
 * remains a hard build failure.
 *
 * Absent/unreadable cache → empty set, i.e. no evidence from this source. That is
 * the conservative direction: a candidate with no evidence at all gets no
 * withdrawal, which is exactly the page this issue is about not creating.
 */
export function loadPreviouslyEmittedClusterKeys(rootDir: string): Set<string> {
  const out = new Set<string>();
  const cacheRoot = path.join(rootDir, '.cache', 'related-search-clusters');
  let entries: string[];
  try {
    entries = fs.readdirSync(cacheRoot);
  } catch {
    return out;
  }
  for (const entry of entries) {
    const manifestPath = path.join(cacheRoot, entry, 'manifest.json');
    let manifest: Partial<CacheManifest>;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as Partial<CacheManifest>;
    } catch {
      // Missing or malformed manifest: no evidence from this directory.
      continue;
    }
    // `retiredFiles` was added after older manifests had already started
    // recording retirement documents in `files`. Without the field there
    // is no way to distinguish a live landing from a withdrawal, so the
    // whole directory is suspicious and cannot provide publication evidence.
    if (manifest.retiredFiles === undefined) continue;
    if (!Array.isArray(manifest.files) || !Array.isArray(manifest.retiredFiles)) continue;
    // The cache-HIT path already rejects a rel written by both the live and
    // retirement writers. Apply the same assertion to the current cache
    // format: otherwise the loader would silently skip the colliding rel and
    // discard the evidence that a real landing existed. Historical manifests
    // can carry the same pre-#7752 corruption; they are not restorable after
    // the version bump, so quarantine that directory instead of making an old
    // cache poison every future build.
    try {
      assertNoRestoredRetirementCollision(manifest.files, manifest.retiredFiles);
    } catch (err) {
      if (!(err instanceof RestoredRetirementCollisionError)) throw err;
      if (manifest.version === CACHE_VERSION) throw err;
      console.warn(
        `[related-search-clusters] ignoring collision in historical retirement manifest ${manifestPath}:`,
        err instanceof Error ? err.message : err,
      );
      continue;
    }
    // `retiredFiles` is a SUBSET of `files` (see the field docs and
    // `saveToCache`), so counting `files` raw would make the evidence
    // self-confirming on exactly the population this gate exists to
    // exclude: a pre-fix build that synthesised a bogus withdrawal for a
    // never-published candidate wrote that document into `files`, and
    // reading it back would prove the candidate "published". A withdrawal
    // is not evidence of publication — it is evidence of the opposite.
    // Same idiom as `restoredKeywordLandingPaths`.
    const retired = new Set(
      manifest.retiredFiles.filter((rel) => typeof rel === 'string'),
    );
    for (const rel of manifest.files) {
      if (typeof rel !== 'string') continue;
      if (retired.has(rel)) continue;
      const key = clusterKeyFromAnyPath(landingPathFromDistRelative(rel));
      if (key) out.add(key);
    }
  }
  return out;
}

/**
 * Load `data/indexed-cluster-urls.json` and bucket the listed paths by
 * `${locale}::${slug}` so the render loop can look up additional mirror paths
 * in O(1) per cluster.
 *
 * The file is populated by `scripts/refresh-indexed-cluster-urls.mjs` (run
 * weekly via `.github/workflows/refresh-indexed-cluster-urls.yml`) — its
 * union of GSC/GA4/PostHog cluster URLs under non-aggregator sections is the
 * authoritative list of paths Google / users still hit.
 *
 * Missing file or malformed JSON returns an empty map → emit loop falls back
 * to the default TI + legacyCantonGroup mirrors.
 */
function loadIndexedClusterUrls(rootDir: string): Map<string, string[]> {
  const filePath = path.join(rootDir, 'data', 'indexed-cluster-urls.json');
  const out = new Map<string, string[]>();
  if (!fs.existsSync(filePath)) return out;
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch (err) {
    console.warn('\x1b[33m[related-search-clusters]\x1b[0m failed to parse indexed-cluster-urls.json:', err);
    return out;
  }
  const indexedPaths = (raw as { indexedPaths?: unknown })?.indexedPaths;
  if (!Array.isArray(indexedPaths)) return out;
  for (const entry of indexedPaths) {
    if (typeof entry !== 'string') continue;
    const normalized = normalizeRelatedSearchClusterPath(entry);
    if (!normalized) continue;
    const parsed = parseClusterPathKey(normalized);
    if (!parsed) continue;
    const key = `${parsed.locale}::${parsed.slug}`;
    const list = out.get(key) || [];
    // Normalize to trailing-slash form so the emit-loop dedup against
    // `out.urlPath` (always slashed) catches collisions with the canonical.
    if (!list.includes(normalized)) list.push(normalized);
    out.set(key, list);
  }
  return out;
}

// ── Filtering & dedupe ──────────────────────────────────────────────────

interface ClusterContext {
  candidate: CandidateEntry;
  keyword: string;
  city: string | null;
  /** Match-result count retained by the context (capped at maxJobs) if rows are dropped. */
  matchingJobCount: number;
  matchingJobs: RawJob[];
  /** Same-sector rows added to eligible below-floor search landings. */
  floorFillJobs: RawJob[];
  /** Count of same-sector rows used by the shared indexability decision. */
  floorFillJobCount: number;
  floorFillMatchIndexes?: number[];
  topCompanies: string[];
  /** The canonical URL is in the first-seen ledger: it was indexable before. */
  reachedSitemap?: boolean;
  /**
   * URL canton group key used for the cluster's CANONICAL URL. Now hardcoded
   * to `AGGREGATE_KEY` so every cluster canonicalizes to the Switzerland-wide
   * section (`/cerca-lavoro-svizzera/ricerca-{slug}/` and locale variants).
   * The SPA on `_AGGREGATE_` does not apply a canton filter, so the user sees
   * all matching jobs cross-canton — strictly more results than the previous
   * per-canton pinning, which arbitrarily picked the canton of `matching[0]`
   * and hid the rest behind the SPA's canton filter.
   *
   * Used by `buildClusterPath` for the canonical URL AND for every cross-link
   * (hreflang alternates, related-cluster anchors, hub-item URLs) — so the
   * internal link graph is fully consistent with the canonical.
   */
  cantonGroup: string;
  /**
   * Canton group derived from `resolveJobCanton(matchingJobs[0])`. Preserved
   * separately from `cantonGroup` (which is now always AGGREGATE_KEY for the
   * canonical) so the emit loop can still write a legacy per-canton mirror
   * at the URL the build was producing before this refactor. Mirrors share
   * the canonical's HTML byte-for-byte; their `<link rel="canonical">` still
   * points at the Svizzera URL — Google folds the mirror into the canonical
   * over time while indexed legacy URLs stay 200 OK in the interim.
   */
  legacyCantonGroup: string;
}

function clusterMatchingJobCount(ctx: ClusterContext): number {
  const count = ctx.matchingJobCount;
  return typeof count === 'number' && Number.isFinite(count)
    ? count
    : ctx.matchingJobs.length;
}

const floorFillSectorJobsCache = new WeakMap<ReadonlyArray<RawJob>, Map<SectorHubKey, ReadonlyArray<RawJob>>>();

function sameSectorJobRows(jobs: ReadonlyArray<RawJob>, sector: SectorHubKey): ReadonlyArray<RawJob> {
  let bySector = floorFillSectorJobsCache.get(jobs);
  if (!bySector) {
    bySector = new Map();
    floorFillSectorJobsCache.set(jobs, bySector);
  }
  let rows = bySector.get(sector);
  if (!rows) {
    rows = recoverLocalSectorJobs(jobs, sector).jobs;
    bySector.set(sector, rows);
  }
  return rows;
}

/** Address and title of a floor-fill row, or null when the page would not list it. */
function floorFillJobLink(
  job: RawJob,
  locale: Locale,
  activeJobSitemapLocs: ReadonlySet<string> | null,
): { href: string; title: string } | null {
  const href = jobLocalizedUrl(job, locale, activeJobSitemapLocs);
  if (!href) return null;
  const title = sanitizeJobTitleForDisplay(
    localizedJobDisplayTitle(job, locale).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
  );
  return title ? { href, title } : null;
}

function selectClusterFloorFillJobs(
  candidate: CandidateEntry,
  matchingJobs: ReadonlyArray<RawJob>,
  matchingJobCount: number,
  jobs: ReadonlyArray<RawJob>,
  activeJobSitemapLocs: ReadonlySet<string> | null,
): RawJob[] {
  const sector = getRelatedSearchClusterFloorFillSector(candidate.locale, candidate.slug);
  const needed = RELATED_SEARCH_CLUSTER_FLOOR_FILL_MIN_JOBS - matchingJobCount;
  if (!sector || needed <= 0) return [];

  const seenRows = new Set(matchingJobs);
  const seenIds = new Set(matchingJobs.map((job) => String(job.id ?? '').trim()).filter(Boolean));
  const seenHrefs = new Set<string>();
  const selected: RawJob[] = [];
  for (const job of sameSectorJobRows(jobs, sector)) {
    // The floor counts these rows: only what the page really lists may enter.
    const link = floorFillJobLink(job, candidate.locale, activeJobSitemapLocs);
    if (!link || seenHrefs.has(link.href)) continue;
    const id = String(job.id ?? '').trim();
    if (seenRows.has(job) || (id && seenIds.has(id))) continue;
    seenRows.add(job);
    seenHrefs.add(link.href);
    if (id) seenIds.add(id);
    selected.push(job);
    if (selected.length >= needed) break;
  }
  return selected;
}

/**
 * Choose one stable URL when multiple candidates in the same locale collapse
 * to the same normalized keyword + city. Hreflang requires one reciprocal
 * URL per locale, so an insertion-order overwrite would make some pages point
 * at a sibling URL that does not point back to them.
 */
function preferHreflangVariant(candidate: ClusterContext, current: ClusterContext): boolean {
  const candidateHasGscEvidence = candidate.candidate.gscMatch === true;
  const currentHasGscEvidence = current.candidate.gscMatch === true;
  if (candidateHasGscEvidence !== currentHasGscEvidence) return candidateHasGscEvidence;

  const candidateJobCount = Number.isFinite(candidate.candidate.jobCount)
    ? candidate.candidate.jobCount
    : 0;
  const currentJobCount = Number.isFinite(current.candidate.jobCount)
    ? current.candidate.jobCount
    : 0;
  if (candidateJobCount !== currentJobCount) {
    return candidateJobCount > currentJobCount;
  }

  // Input ordering comes from harvested data and can change between runs. A
  // lexical tie-break keeps the representative identical across every shard.
  return candidate.candidate.slug < current.candidate.slug;
}

/**
 * Return the source-backed identity shared by one search landing family.
 *
 * The candidate slug is the value that was generated for the URL and is also
 * what the manifest records. `keyword`/`city` are display projections of a
 * sampled term; punctuation, historical samples, and locale-specific text
 * can make those projections differ even when the emitted URL family is the
 * same. Never infer a family from matching jobs or sample ids: those facts are
 * many-to-many and an ambiguous match would create a one-way hreflang link.
 */
export function getRelatedSearchClusterFamilyKey(
  candidate: Pick<CandidateEntry, 'locale' | 'slug'>,
): string | null {
  if (!SUPPORTED_LOCALES.includes(candidate.locale)) return null;
  const slug = typeof candidate.slug === 'string' ? candidate.slug.trim().toLowerCase() : '';
  const prefix = `${getSearchSlugPrefix(candidate.locale)}-`;
  if (!slug.startsWith(prefix)) return null;
  const core = slug.slice(prefix.length);
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(core) ? core : null;
}

export interface ClusterContextBuildOptions {
  /** Maximum jobs to retain for this context. */
  readonly maxJobs?: number;
  /** Stop matching once this many valid jobs are proven. */
  readonly stopWhenAtLeast?: number;
  /** Keep the matching rows for rendering; false is for metadata-only shard contexts. */
  readonly retainMatchingJobs?: boolean;
  /** Prep shares the job order with each shard, so it can send just the positions. */
  readonly captureFloorFillMatches?: boolean;
  /** Restrict floor-fill rows to the active detail URLs that the renderer can link. */
  readonly activeJobSitemapLocs?: ReadonlySet<string> | null;
}

interface RelatedJobFingerprint {
  id: string;
  digest: string;
}

export interface RelatedClusterManifestInput {
  cluster: {
    slug: string;
    title: string;
    locale: Locale;
    canton: string;
  };
  jobs: {
    membership: RelatedJobFingerprint[];
    order: RelatedJobFingerprint[];
  };
  floorFillJobs: {
    membership: RelatedJobFingerprint[];
    order: RelatedJobFingerprint[];
  };
  enriched: EnrichedEntry | null;
  emission: {
    action: 'full' | 'thin';
    belowFloor: boolean;
    noindex: boolean;
    sitemapEligible: boolean;
  } | null;
  related: Array<{ keyword: string; url: string }>;
  hreflang: Array<{ locale: Locale; url: string }>;
}

/**
 * Build the stable input for one related cluster landing. Membership is
 * sorted independently from render order: adding/removing a job changes the
 * former, while reordering the same id+digest pairs changes only the latter.
 * `buildMinimalJobInput()` reuses the shared build-scoped ID cache for jobs
 * that occur in several clusters; tests and non-manifest callers retain the
 * object-identity fallback.
 */
export function buildRelatedClusterManifestInput(input: {
  slug: string;
  title: string;
  locale: Locale;
  canton: string;
  matchingJobs: ReadonlyArray<RawJob>;
  floorFillJobs?: ReadonlyArray<RawJob>;
  enriched?: EnrichedEntry;
  emission?: RelatedClusterManifestInput['emission'];
  related?: ReadonlyArray<{ keyword: string; url: string }>;
  hreflang?: ReadonlyArray<{ locale: Locale; url: string }>;
  inputCache?: unknown;
}): RelatedClusterManifestInput {
  const order = input.matchingJobs.map((job) => {
    const projection = buildMinimalJobInput(
      job,
      input.locale,
      job.slugByLocale?.[input.locale] ?? job.slug ?? '',
      [],
      input.inputCache,
    ) as { jobId: string; jobRecordDigest: string };
    return { id: projection.jobId, digest: projection.jobRecordDigest };
  });
  const membership = [...order].sort((left, right) => {
    if (left.id !== right.id) return left.id < right.id ? -1 : 1;
    if (left.digest !== right.digest) return left.digest < right.digest ? -1 : 1;
    return 0;
  });
  const floorFillOrder = (input.floorFillJobs ?? []).map((job) => {
    const projection = buildMinimalJobInput(
      job,
      input.locale,
      job.slugByLocale?.[input.locale] ?? job.slug ?? '',
      [],
      input.inputCache,
    ) as { jobId: string; jobRecordDigest: string };
    return { id: projection.jobId, digest: projection.jobRecordDigest };
  });
  const floorFillMembership = [...floorFillOrder].sort((left, right) => {
    if (left.id !== right.id) return left.id < right.id ? -1 : 1;
    if (left.digest !== right.digest) return left.digest < right.digest ? -1 : 1;
    return 0;
  });

  return {
    cluster: {
      slug: String(input.slug),
      title: String(input.title),
      locale: input.locale,
      canton: String(input.canton),
    },
    jobs: { membership, order },
    floorFillJobs: { membership: floorFillMembership, order: floorFillOrder },
    enriched: input.enriched ?? null,
    emission: input.emission
      ? {
          action: input.emission.action,
          belowFloor: input.emission.belowFloor,
          noindex: input.emission.noindex,
          sitemapEligible: input.emission.sitemapEligible,
        }
      : null,
    related: (input.related ?? []).map(({ keyword, url }) => ({ keyword: String(keyword), url: String(url) })),
    hreflang: (input.hreflang ?? []).map(({ locale, url }) => ({ locale, url: String(url) })),
  };
}

/** Build a date-independent input for one related sitemap shard. */
export function buildRelatedSitemapManifestInput(input: {
  locale: Locale;
  shardFile: string;
  locs: ReadonlyArray<string>;
}): {
  locale: Locale;
  shardFile: string;
  membership: string[];
  order: string[];
} {
  const order = input.locs.map(String);
  return {
    locale: input.locale,
    shardFile: String(input.shardFile),
    membership: [...order].sort(),
    order,
  };
}

// ── Inverted index for token → posting list of jobIdx ────────────────────
// Lazy-builds posting lists per (locale, token) pair. Each posting list is
// computed once, then reused across every candidate that contains the same
// token. A per-locale alphanumeric 2/3-gram index narrows each token to a
// small candidate job set before the final `haystack.includes(token)` check.
// This preserves exact substring semantics while avoiding ~30k locale-token
// full-corpus scans on the current 180k-candidate corpus.
//
// Substring semantics are preserved exactly: each posting list contains
// jobIdx for every job whose locale-specific haystack contains `token` as a
// substring — the same `haystack.includes(token)` condition the prior
// per-candidate scan applied via queryMatchScore. Stemming is intentionally
// skipped (matches plurals/feminines via substring, like the SPA filter).
interface OccupationLocaleIndex {
  readonly exactPostings: Map<string, number[]>;
  readonly sortedTerms: string[];
  readonly rolePostings: Map<string, readonly number[]>;
}

type JobAcceptance = (job: RawJob, jobIdx: number) => boolean;

/** Match options shared by every TokenIndex matcher. */
interface ClusterMatchOptions {
  readonly stopWhenAtLeast?: number;
  /** Cantons the query names: a FILTER on the job's canton, never a content token. */
  readonly cantonCodes?: ReadonlySet<string>;
  /**
   * An ascending list that holds every job `accept` can accept. It only says
   * where to start reading; `accept` still decides.
   */
  readonly within?: readonly number[];
}

export class TokenIndex {
  private occupationTermsByLocale = new Map<Locale, WeakMap<RawJob, readonly string[]>>();
  private occupationPostingsByLocale = new Map<Locale, OccupationLocaleIndex>();
  private haystacksByLocale = new Map<Locale, string[]>();
  private postingsByLocale = new Map<Locale, Map<string, number[]>>();
  private gramPostingsByLocale = new Map<Locale, {
    grams2: Map<number, number[]>;
    grams3: Map<number, number[]>;
  }>();
  private readonly scratchScores: Uint8Array;
  private readonly touchedIdx: number[] = [];
  private readonly cantonByJob: Array<string | null | undefined> = [];
  private readonly jobs: ReadonlyArray<RawJob>;

  constructor(jobs: ReadonlyArray<RawJob>) {
    this.jobs = jobs;
    // Per-call score buckets (0..fullScore). fullScore is bounded by the
    // candidate's token count which never exceeds tokenizeQuery's word cap,
    // so Uint8 (max 255) is generous.
    this.scratchScores = new Uint8Array(jobs.length);
  }

  /**
   * Seed cold posting lists computed off the main thread (via
   * relatedSearchPostingsWorker). The build-contexts loop's `postings()`
   * cache will then hit on these entries instead of falling into the
   * synchronous haystack scan path. Idempotent: re-seeding the same token
   * overwrites with a byte-identical list.
   */
  seedPostings(locale: Locale, entries: ReadonlyArray<{ token: string; list: number[] }>): void {
    let perLocale = this.postingsByLocale.get(locale);
    if (!perLocale) {
      perLocale = new Map<string, number[]>();
      this.postingsByLocale.set(locale, perLocale);
    }
    for (const { token, list } of entries) {
      perLocale.set(token, list);
    }
  }

  /** resolveKnownJobCanton of the job, resolved once: queries ask it per match. */
  private jobCanton(idx: number): string | null {
    const known = this.cantonByJob[idx];
    if (known !== undefined) return known;
    return (this.cantonByJob[idx] = resolveKnownJobCanton(this.jobs[idx]));
  }

  /** Posting list for (locale, token), sorted ascending by jobIdx (corpus order). */
  postings(locale: Locale, token: string): readonly number[] {
    let perLocale = this.postingsByLocale.get(locale);
    if (!perLocale) {
      perLocale = new Map<string, number[]>();
      this.postingsByLocale.set(locale, perLocale);
    }
    const cached = perLocale.get(token);
    if (cached !== undefined) {
      const __tHit = profileStart();
      profileRecord('bc:postings-hit', __tHit);
      return cached;
    }

    const __tMiss = profileStart();
    const haystacks = this.getHaystacks(locale);
    const candidateJobs = this.candidateJobsForToken(locale, token);
    const list: number[] = [];
    for (const idx of candidateJobs) {
      if (haystacks[idx].includes(token)) list.push(idx);
    }
    perLocale.set(token, list);
    profileRecord('bc:postings-miss', __tMiss);
    return list;
  }

  /**
   * Return the same top-N ordering as the old per-candidate Map+sort path:
   * all AND matches first in corpus order, then OR matches by score desc with
   * corpus-order tie breaks. The page only renders MAX_JOBS_PER_PAGE jobs, so
   * avoid materializing/sorting the full match universe for every candidate.
   */
  matchingJobs(
    locale: Locale,
    tokens: readonly string[],
    maxJobs: number,
    minOrScore = 1,
    accept: JobAcceptance = () => true,
    options: ClusterMatchOptions = {},
  ): RawJob[] {
    if (options.cantonCodes && options.cantonCodes.size > 0) {
      const inner = accept;
      const codes = options.cantonCodes;
      accept = (job, idx) => {
        const canton = this.jobCanton(idx);
        return canton !== null && codes.has(canton) && inner(job, idx);
      };
    }
    const __tPostings = profileStart();
    const lists = tokens.map((tok) => this.postings(locale, tok));
    profileRecord('bc:mj-postings-batch', __tPostings);
    if (lists.length === 0) return [];

    // The probe is deliberately capped at the same floor used by the page
    // emission predicate. Once it reaches that floor the caller rebuilds the
    // full result; below it, the complete result has already been enumerated.
    const resultLimit = options.stopWhenAtLeast === undefined
      ? maxJobs
      : Math.min(maxJobs, options.stopWhenAtLeast);

    const andLists = options.within ? [...lists, options.within] : lists;
    if (lists.length === 1) {
      const __tSingle = profileStart();
      const single = this.firstAndMatches(andLists, resultLimit, accept);
      profileRecord('bc:mj-single', __tSingle);
      return single.map((idx) => this.jobs[idx]);
    }

    const __tAnd = profileStart();
    const matchingIdx = this.firstAndMatches(andLists, resultLimit, accept);
    profileRecord('bc:mj-and', __tAnd);
    if (matchingIdx.length < resultLimit) {
      const __tOr = profileStart();
      this.fillOrMatches(
        lists,
        tokens.length,
        matchingIdx,
        resultLimit,
        minOrScore,
        accept,
        options.stopWhenAtLeast,
        options.within,
      );
      profileRecord('bc:mj-or', __tOr);
    }

    return matchingIdx.map((idx) => this.jobs[idx]);
  }

  /** Keep occupational filtering before the result cap, without retokenizing each job per query. */
  matchingOccupationJobs(
    locale: Locale,
    tokens: readonly string[],
    maxJobs: number,
    minOrScore: number,
    roles: readonly string[],
    options: ClusterMatchOptions = {},
  ): RawJob[] {
    if (roles.length === 0) return this.matchingJobs(locale, tokens, maxJobs, minOrScore, undefined, options);
    const rolePostings = roles.map((role) => this.occupationPostingForRole(locale, role));
    if (rolePostings.some((posting) => posting.length === 0)) return [];

    const accept: JobAcceptance = rolePostings.length === 1
      ? (_job, jobIdx) => binaryIncludes(rolePostings[0], jobIdx)
      : (_job, jobIdx) => rolePostings.every((posting) => binaryIncludes(posting, jobIdx));
    const within = rolePostings.reduce((a, b) => (b.length < a.length ? b : a));
    return this.matchingJobs(locale, tokens, maxJobs, minOrScore, accept, { ...options, within });
  }

  /**
   * Match a qualifier-bearing intent against title/core evidence before the
   * result cap. The qualifier token itself is removed from the posting probe:
   * its localized equivalent may be present only in a German/French/English
   * title (e.g. `Führungsverantwortung` for Italian `responsabile`). The
   * profile predicate remains the authority for title evidence. Semantic
   * description evidence is deliberately not indexable: it is retained by
   * the classifier for diagnostics and future UI use, but generic job-body
   * prose must never clear the cluster floor.
   */
  matchingSearchIntentJobs(
    locale: Locale,
    tokens: readonly string[],
    maxJobs: number,
    minOrScore: number,
    profile: JobSearchRoleProfile,
    options: ClusterMatchOptions = {},
  ): RawJob[] {
    const qualifierTokens = new Set(profile.qualifierTokens);
    const probeTokens = tokens.filter((token) => !qualifierTokens.has(token));
    if (probeTokens.length === 0) return [];
    const adjustedFloor = Math.min(minOrScore, probeTokens.length);
    return this.matchingJobs(
      locale,
      probeTokens,
      maxJobs,
      adjustedFloor,
      (job) => matchesJobSearchRoleProfile(job, locale, profile, { allowSemantic: false }),
      options,
    );
  }

  /**
   * A query left with no content token (only canton names / markers / context
   * words): the named cantons' jobs in corpus order, or every job when it names
   * no canton.
   */
  matchingCantonJobs(
    cantonCodes: ReadonlySet<string>,
    maxJobs: number,
    options: { readonly stopWhenAtLeast?: number } = {},
  ): RawJob[] {
    const limit = options.stopWhenAtLeast === undefined ? maxJobs : Math.min(maxJobs, options.stopWhenAtLeast);
    const out: RawJob[] = [];
    for (const job of this.jobs) {
      if (cantonCodes.size > 0) {
        const canton = resolveKnownJobCanton(job);
        if (canton === null || !cantonCodes.has(canton)) continue;
      }
      out.push(job);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Match public-sector employers only at the requested structured locality. */
  matchingPublicSectorJobs(
    city: string,
    maxJobs: number,
    options: { readonly stopWhenAtLeast?: number } = {},
  ): RawJob[] {
    const limit = options.stopWhenAtLeast === undefined ? maxJobs : Math.min(maxJobs, options.stopWhenAtLeast);
    if (limit <= 0) return [];
    const out: RawJob[] = [];
    for (const job of this.jobs) {
      if (!isPublicSectorJobInCity(job, city)) continue;
      out.push(job);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Free the haystack + postings cache once index queries are complete. */
  clear(): void {
    this.occupationTermsByLocale.clear();
    this.occupationPostingsByLocale.clear();
    this.haystacksByLocale.clear();
    this.postingsByLocale.clear();
    this.gramPostingsByLocale.clear();
    this.touchedIdx.length = 0;
    this.cantonByJob.length = 0;
  }

  private getHaystacks(locale: Locale): string[] {
    const cached = this.haystacksByLocale.get(locale);
    if (cached) return cached;
    const __t = profileStart();
    const arr = new Array<string>(this.jobs.length);
    for (let i = 0; i < this.jobs.length; i++) {
      arr[i] = buildJobHaystack(this.jobs[i], locale);
    }
    this.haystacksByLocale.set(locale, arr);
    profileRecord('bc:lazy-haystacks', __t);
    return arr;
  }

  private getGramPostings(locale: Locale): { grams2: Map<number, number[]>; grams3: Map<number, number[]> } {
    const cached = this.gramPostingsByLocale.get(locale);
    if (cached) return cached;

    const __t = profileStart();
    const haystacks = this.getHaystacks(locale);
    const grams2 = new Map<number, number[]>();
    const grams3 = new Map<number, number[]>();
    const seen2 = new Set<number>();
    const seen3 = new Set<number>();

    for (let jobIdx = 0; jobIdx < haystacks.length; jobIdx++) {
      const haystack = haystacks[jobIdx];
      seen2.clear();
      seen3.clear();

      for (const width of [2, 3]) {
        if (haystack.length < width) continue;
        for (let i = 0; i <= haystack.length - width; i++) {
          const gram = encodeSearchGramAt(haystack, i, width);
          if (gram < 0) continue;
          const seen = width === 2 ? seen2 : seen3;
          if (seen.has(gram)) continue;
          seen.add(gram);

          const grams = width === 2 ? grams2 : grams3;
          let list = grams.get(gram);
          if (!list) {
            list = [];
            grams.set(gram, list);
          }
          list.push(jobIdx);
        }
      }
    }

    const grams = { grams2, grams3 };
    this.gramPostingsByLocale.set(locale, grams);
    profileRecord('bc:lazy-grams', __t);
    return grams;
  }

  private candidateJobsForToken(locale: Locale, token: string): readonly number[] {
    const grams = this.getGramPostings(locale);
    if (token.length <= 2) {
      if (token.length !== 2) return [];
      const gram = encodeSearchGramAt(token, 0, 2);
      return gram < 0 ? [] : (grams.grams2.get(gram) ?? []);
    }

    let rarest: readonly number[] | null = null;
    const seenTokenGrams = new Set<number>();
    for (let i = 0; i <= token.length - 3; i++) {
      const gram = encodeSearchGramAt(token, i, 3);
      if (gram < 0) return [];
      if (seenTokenGrams.has(gram)) continue;
      seenTokenGrams.add(gram);

      const list = grams.grams3.get(gram) ?? [];
      if (rarest === null || list.length < rarest.length) {
        rarest = list;
        if (rarest.length === 0) break;
      }
    }
    return rarest ?? [];
  }

  private firstAndMatches(lists: ReadonlyArray<readonly number[]>, maxJobs: number, accept: JobAcceptance): number[] {
    if (lists.some((list) => list.length === 0)) return [];

    let shortestIdx = 0;
    for (let i = 1; i < lists.length; i++) {
      if (lists[i].length < lists[shortestIdx].length) shortestIdx = i;
    }

    const shortest = lists[shortestIdx];
    const out: number[] = [];
    outer:
    for (const idx of shortest) {
      for (let i = 0; i < lists.length; i++) {
        if (i === shortestIdx) continue;
        if (!binaryIncludes(lists[i], idx)) continue outer;
      }
      if (!accept(this.jobs[idx], idx)) continue;
      out.push(idx);
      if (out.length >= maxJobs) break;
    }
    return out;
  }

  private fillOrMatches(
    lists: ReadonlyArray<readonly number[]>,
    fullScore: number,
    out: number[],
    maxJobs: number,
    minScore: number,
    accept: JobAcceptance,
    stopWhenAtLeast?: number,
    within?: readonly number[],
  ): void {
    const scores = this.scratchScores;
    const touched = this.touchedIdx;
    touched.length = 0;

    // With no possible OR score, do not even walk the posting lists. This is
    // the common two-content-token case (fullScore=2, floor=2) and is the
    // largest avoidable part of the per-candidate cost in the production
    // profile.
    const scoreLevels = fullScore - minScore;
    if (scoreLevels <= 0) return;

    const clearScratch = () => {
      for (const idx of touched) scores[idx] = 0;
      touched.length = 0;
    };

    // A floor probe only needs to prove that enough distinct OR matches
    // exist. Keep speculative matches out of `out` until the cap is reached;
    // otherwise a probe that finishes below the cap would duplicate them in
    // the exact score-ordered pass below.
    if (stopWhenAtLeast !== undefined) {
      const selected = new Set(out);
      const probeMatches: number[] = [];
      let probeCount = out.length;
      for (const list of lists) {
        for (const idx of list) {
          const previous = scores[idx];
          if (previous === 0) touched.push(idx);
          const score = previous + 1;
          scores[idx] = score;
          if (
            score >= minScore
            && score < fullScore
            && !selected.has(idx)
            && accept(this.jobs[idx], idx)
          ) {
            selected.add(idx);
            probeMatches.push(idx);
            probeCount++;
            if (probeCount >= stopWhenAtLeast) {
              out.push(...probeMatches);
              clearScratch();
              return;
            }
          }
        }
      }
    }

    // Below the floor: the exact pass recounts from zero.
    clearScratch();

    // A job that reaches `minScore` is in at least one of the shortest
    // `lists.length - minScore + 1` lists, so only those bring candidates in.
    // The longest ones (a generic word is in most jobs) only add to the score
    // of a job already found, by binary search when that reads less.
    const byLength = [...lists].sort((a, b) => a.length - b.length);
    const bringing = lists.length - Math.max(1, minScore) + 1;
    let brought = 0;
    for (let i = 0; i < bringing; i++) brought += byLength[i].length;
    // Reading the acceptable jobs directly costs one search per list for each.
    const fromWithin = within !== undefined
      && within.length * lists.length * Math.log2(scores.length + 1) < brought;
    if (fromWithin) {
      for (const idx of within) {
        for (const list of lists) if (binaryIncludes(list, idx)) scores[idx]++;
        if (scores[idx] !== 0) touched.push(idx);
      }
    } else for (let i = 0; i < byLength.length; i++) {
      const list = byLength[i];
      if (i < bringing) {
        for (const idx of list) {
          if (scores[idx] === 0) touched.push(idx);
          scores[idx]++;
        }
      } else if (touched.length * Math.log2(list.length + 1) < list.length) {
        for (const idx of touched) if (binaryIncludes(list, idx)) scores[idx]++;
      } else {
        for (const idx of list) if (scores[idx] !== 0) scores[idx]++;
      }
    }

    if (touched.length === 0) return;

    // Corpus order inside each score, in one pass: sort the few touched
    // indexes, or scan every job when the merge touched many. A scan reads one
    // byte per job, a sort compares each index ~log2(n) times.
    const byScore: number[][] = Array.from({ length: scoreLevels }, () => []);
    const place = (idx: number): void => {
      const level = scores[idx] - minScore;
      if (level >= 0 && level < scoreLevels) byScore[level].push(idx);
    };
    if (touched.length * 32 < scores.length) for (const idx of touched.sort((a, b) => a - b)) place(idx);
    else for (let idx = 0; idx < scores.length; idx++) place(idx);
    clearScratch();
    // `minScore` is the relevance floor: OR-fill only appends jobs matching at
    // least this many query tokens. For multi-token *content* queries it is 2,
    // so a job matching only the generic role word ("responsabile") but not the
    // domain word ("neurologia") is no longer pulled in — that single-token
    // OR-fill is what flooded "Responsabile Neurologia" with Chef de Rang / Spa
    // / Vendite listings. For single-content-token queries (e.g. "koch davos",
    // where the city token is droppable) it stays 1 to preserve recovery.
    for (let level = scoreLevels - 1; level >= 0; level--) {
      for (const idx of byScore[level]) {
        if (out.length >= maxJobs) return;
        if (accept(this.jobs[idx], idx)) out.push(idx);
      }
    }
  }

  private occupationPostingForRole(locale: Locale, role: string): readonly number[] {
    const index = this.getOccupationIndex(locale);
    const cached = index.rolePostings.get(role);
    if (cached !== undefined) return cached;

    if (role.length < 2) {
      index.rolePostings.set(role, []);
      return [];
    }

    if (role.length === 2) {
      const exact = index.exactPostings.get(role) ?? [];
      index.rolePostings.set(role, exact);
      return exact;
    }

    // For a stem of length >= 3, tokenMatchesStem(term, stem) is exactly
    // equivalent to term.startsWith(stem.slice(0, max(3, stem.length - 1))):
    // the forward-prefix branch implies it, and the reverse-prefix branch
    // requires the same prefix. Keep this proof next to the index so this
    // optimization cannot silently become an approximate matcher.
    const prefix = role.slice(0, Math.max(3, role.length - 1));
    const firstTerm = lowerBound(index.sortedTerms, prefix);
    const matching = new Set<number>();
    for (let termIdx = firstTerm; termIdx < index.sortedTerms.length; termIdx++) {
      const term = index.sortedTerms[termIdx];
      if (!term.startsWith(prefix)) break;
      for (const jobIdx of index.exactPostings.get(term) ?? []) matching.add(jobIdx);
    }
    const posting = [...matching].sort((a, b) => a - b);
    index.rolePostings.set(role, posting);
    return posting;
  }

  private getOccupationIndex(locale: Locale): OccupationLocaleIndex {
    const cached = this.occupationPostingsByLocale.get(locale);
    if (cached) return cached;

    let termsByJob = this.occupationTermsByLocale.get(locale);
    if (!termsByJob) {
      termsByJob = new WeakMap<RawJob, readonly string[]>();
      this.occupationTermsByLocale.set(locale, termsByJob);
    }

    const __tOccupationIndex = profileStart();
    const exactPostings = new Map<string, number[]>();
    for (let jobIdx = 0; jobIdx < this.jobs.length; jobIdx++) {
      const job = this.jobs[jobIdx];
      let terms = termsByJob.get(job);
      if (!terms) {
        terms = prepareJobOccupationTerms(job, locale);
        termsByJob.set(job, terms);
      }
      const seen = new Set<string>();
      for (const term of terms) {
        if (seen.has(term)) continue;
        seen.add(term);
        let posting = exactPostings.get(term);
        if (!posting) {
          posting = [];
          exactPostings.set(term, posting);
        }
        posting.push(jobIdx);
      }
    }

    const index: OccupationLocaleIndex = {
      exactPostings,
      sortedTerms: [...exactPostings.keys()].sort(),
      rolePostings: new Map(),
    };
    this.occupationPostingsByLocale.set(locale, index);
    profileRecord('bc:occupation-index', __tOccupationIndex);
    return index;
  }
}

function binaryIncludes(sorted: readonly number[], value: number): boolean {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const current = sorted[mid];
    if (current === value) return true;
    if (current < value) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

function lowerBound(sorted: readonly string[], value: string): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function filterAndDedupeCandidates(all: CandidateEntry[]): CandidateEntry[] {
  const passing = all.filter((c) =>
    c.jobCount >= MIN_JOB_COUNT
    && c.editorialCollision === null
    && Array.isArray(c.sampleTerms)
    && c.sampleTerms.length > 0
    && SUPPORTED_LOCALES.includes(c.locale),
  );
  // Dedupe by `${locale}::${slug}`: keep the entry with the highest jobCount.
  const bySlug = new Map<string, CandidateEntry>();
  for (const c of passing) {
    const key = `${c.locale}::${c.slug}`;
    const existing = bySlug.get(key);
    if (!existing || (c.jobCount > existing.jobCount)) bySlug.set(key, c);
  }
  for (const seed of RELATED_SEARCH_CLUSTER_FLOOR_FILL_SEEDS) {
    const key = `${seed.locale}::${seed.slug}`;
    if (bySlug.has(key)) continue;
    // An explicit editorial collision still takes precedence over a seed.
    const hasEditorialCollision = all.some((candidate) =>
      candidate.locale === seed.locale && candidate.slug === seed.slug && candidate.editorialCollision != null,
    );
    if (!hasEditorialCollision) bySlug.set(key, seed);
  }
  return Array.from(bySlug.values());
}

const CLOSING_BRACKET: Readonly<Record<string, string>> = { '(': ')', '[': ']' };

/**
 * Harvested terms are cut on token boundaries, so one in 65 starts or ends
 * inside a bracket: "Senior physician (80%", "Infirmière diplômée a)". Close
 * an opened bracket before the one around it closes, drop an empty one and
 * drop the orphan closing side.
 */
export function balanceBrackets(term: string): string {
  let out = '';
  const opened: number[] = [];
  const closeInnermost = (): void => {
    const at = opened.pop()!;
    const inside = out.slice(at + 1);
    out = !inside.trim() || /^\s/.test(inside)
      ? `${out.slice(0, at)}${inside}`
      : `${out.trimEnd()}${CLOSING_BRACKET[out[at]]}`;
  };
  for (const char of term) {
    if (CLOSING_BRACKET[char]) opened.push(out.length);
    if (char !== ')' && char !== ']') {
      out += char;
      continue;
    }
    if (!opened.some((at) => CLOSING_BRACKET[out[at]] === char)) {
      out = out.replace(/\s\p{L}{1,2}$/u, '');
      continue;
    }
    while (CLOSING_BRACKET[out[opened.at(-1)!]] !== char) closeInnermost();
    opened.pop();
    out += char;
  }
  while (opened.length) closeInnermost();
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Displayed keyword for a candidate: the harvested sample term with the
 * detected city and any leaked literal markdown stripped.
 *
 * Extracted so the emit path (`buildClusterContext`) and the junk-retirement
 * enumerator (`enumerateJunkRetirements`) ask `isJunkSearchKeyword` about the
 * exact same string. A second inline copy of this three-step pipeline would
 * drift on the next tweak, and the two sides would then disagree on which
 * doorway is junk — the retirement bridge would land on a live page, or the
 * junk page would keep serving 200.
 */
export function clusterKeywordFromCandidate(
  candidate: CandidateEntry,
): { city: string | null; keyword: string } | null {
  const sampleTerm = (candidate.sampleTerms || [])[0] || '';
  if (!sampleTerm) return null;
  const city = detectCity(sampleTerm);
  // Strip literal markdown (`**Requisitos:**`) leaked from crawler
  // descriptions into the harvested sample term BEFORE it flows into the
  // displayed keyword (H1, title, hub link, intro, JSON-LD). The slug stays
  // `candidate.slug` (already markdown-free), so canonical URLs are unaffected.
  const keyword = balanceBrackets(stripLiteralMarkdown(stripCityFromKeyword(sampleTerm, city)));
  if (!keyword) return null;
  return { city, keyword };
}

export function buildClusterContext(
  candidate: CandidateEntry,
  index: TokenIndex,
  jobs: ReadonlyArray<RawJob>,
  options: ClusterContextBuildOptions = {},
): ClusterContext | null {
  const __tTokenize = profileStart();
  const sampleTerm = (candidate.sampleTerms || [])[0] || '';
  const derived = clusterKeywordFromCandidate(candidate);
  if (!derived) {
    profileRecord('bc:tokenize', __tTokenize);
    return null;
  }
  const { city, keyword } = derived;

  // Drop junk keywords (generic filler / cross-language connectives / scraped
  // UI noise like "cookie", "sowie", "pazienti") even when they survive in the
  // already-committed candidates file. This guard runs at emit time, so it
  // cleans the LIVE /…/ricerca/ hub + stops emitting the thin doorway landings
  // (e.g. /…/ricerca-cookie-bern/) without waiting for the weekly audit regen.
  // Net-reducing consolidation (drops thin junk doorways). See relatedSearchJunkTerms.mjs.
  //
  // Not emitting is NOT the same as retiring (issue #7316): the published
  // corpus is reassembled across deploys, so a doorway this guard stops
  // re-emitting keeps serving its old 200 — orphaned (no hub links to it any
  // more) and still indexable. The withdrawal artefact is emitted separately
  // by `enumerateJunkRetirements` + `buildJunkRetirementHtml` below, which
  // classify the same keyword through the same helper.
  if (isJunkSearchKeyword(keyword)) {
    profileRecord('bc:tokenize', __tTokenize);
    return null;
  }

  // Match jobs on the boilerplate-stripped term so the static job set mirrors
  // what the SPA shows after hydration (parseSearchSlugFilter strips the same
  // leading "offerte lavoro" / "offres d emploi" prefix). Without this, the AND
  // phase here matched [offerte, lavoro, <role>] → 0 and the OR-fill surfaced
  // any job mentioning "offerta"/"lavoro" in its description, diluting the page
  // with off-intent listings the hydrated board no longer shows. The displayed
  // keyword/H1 (and thus the canonical slug) are intentionally left untouched.
  // Canton names / "canton" markers / cross-border context words ("frontalieri")
  // are not content: the canton filters the jobs, the rest never narrows them
  // (normalizeClusterQuery). `legacyTokens` keep the pre-normalization matcher
  // as a floor so a page that already had matches never gets fewer.
  const query = normalizeClusterQuery(sampleTerm);
  const tokens = query.tokens;
  const legacyTokens = tokenizeQuery(stripSearchQueryBoilerplate(sampleTerm));
  profileRecord('bc:tokenize', __tTokenize);
  if (tokens.length === 0 && !query.removed) return null;

  // Two-phase matching:
  //   Phase 1 (best match — AND): jobs whose haystack contains EVERY token
  //     match the user's intent precisely. These come first in the listing.
  //   Phase 2 (fill — OR): when AND alone can't fill the page, append jobs
  //     that match any subset of tokens, ranked by partial-score (more
  //     tokens matched = closer to intent). This recovers landings like
  //     /en/find-jobs-ticino/search-koch-davos/ where AND yields 0 jobs
  //     (Davos isn't Ticino) but OR surfaces relevant "koch" listings —
  //     turning a 404 into an indexable page that still respects the
  //     MIN_MATCHING_JOBS=3 / MIN_INDEXABLE_WORDS quality gates.
  //
  // Each token's posting list is computed once per (locale, token) inside
  // TokenIndex and reused across every candidate that shares it. TokenIndex
  // then selects only the first MAX_JOBS_PER_PAGE results in the same order as
  // the former full Map+sort path: AND matches in corpus order, then OR
  // matches by score desc with corpus-order tie breaks.
  // Relevance floor for OR-fill. The recovery case the OR-fill exists for
  // drops a *city* token ("koch davos" → surface "koch" jobs); the pollution
  // case drops a *domain* token ("responsabile neurologia" → surface bare
  // "responsabile" jobs). Distinguish via the city-stripped keyword: when it
  // still carries ≥2 content tokens, require ≥2 token matches so a single
  // generic token can't pull in off-topic listings. Single-content-token
  // keywords keep minScore=1 so the legitimate city-drop recovery still works.
  //
  // Count CONTENT tokens only: strip the same leading boilerplate as the
  // matching tokens above. Otherwise `offerte lavoro <role>` inflates the count
  // by +2 ("offerte","lavoro") → minOrScore=2 even when the post-strip content
  // is a single token, which would suppress the very city-drop recovery this
  // floor means to preserve (and re-diverge the static page from the SPA).
  const runMatch = (
    matchTokens: readonly string[],
    keywordForRoles: string,
    keywordTokenCount: number,
    cantonCodes: ReadonlySet<string>,
  ): RawJob[] => {
    const maxJobs = options.maxJobs ?? MAX_JOBS_PER_PAGE;
    const matchOptions = { stopWhenAtLeast: options.stopWhenAtLeast, cantonCodes };
    if (matchTokens.length === 0) {
      return index.matchingCantonJobs(cantonCodes, maxJobs, { stopWhenAtLeast: options.stopWhenAtLeast });
    }
    const minOrScore = keywordTokenCount >= 2 ? 2 : 1;
    const roles = getJobSearchRoleTokens(keywordForRoles);
    // Most harvested queries are ordinary occupation searches. Avoid running
    // the qualifier classifier (which also scans the profession taxonomy) for
    // those queries: `roles` is already the exact input the occupation matcher
    // needs. Qualified queries still use the same profile predicate, while
    // reusing these precomputed role tokens instead of tokenizing a second time.
    const roleProfile = hasPotentialJobSearchQualifier(roles)
      ? getJobSearchRoleProfile(keywordForRoles, roles)
      : null;
    return roleProfile?.qualifierTokens.length
      ? index.matchingSearchIntentJobs(candidate.locale, matchTokens, maxJobs, minOrScore, roleProfile, matchOptions)
      : index.matchingOccupationJobs(candidate.locale, matchTokens, maxJobs, minOrScore, roles, matchOptions);
  };

  const __tMatch = profileStart();
  const publicTenderIntent = isPublicTenderIntent(keyword, city, candidate.locale);
  // The OR-fill relevance floor (minOrScore inside runMatch) counts CONTENT
  // tokens of the city-stripped keyword: boilerplate, canton names, markers and
  // context words do not inflate it, so a single-content-token keyword keeps
  // the city-drop recovery (minOrScore=1).
  const normalizedKeyword = normalizeClusterQuery(keyword);
  let matching = publicTenderIntent
    ? index.matchingPublicSectorJobs(city ?? '', options.maxJobs ?? MAX_JOBS_PER_PAGE, {
        stopWhenAtLeast: options.stopWhenAtLeast,
      })
    : runMatch(tokens, query.removed ? query.contentText : keyword, normalizedKeyword.tokens.length, query.cantonCodes);
  if (!publicTenderIntent && query.removed && matching.length < MIN_JOBS_FOR_INDEXABLE_CLUSTER) {
    // Floor: the strict canton filter can hold fewer jobs than the legacy
    // OR-fill that already earned a page its listing. Keep whichever is larger.
    const legacy = runMatch(
      legacyTokens,
      keyword,
      tokenizeQuery(stripSearchQueryBoilerplate(keyword)).length,
      new Set<string>(),
    );
    if (legacy.length > matching.length) matching = legacy;
  }
  profileRecord('bc:match', __tMatch);

  if (matching.length < MIN_MATCHING_JOBS) return null;
  // NB: deliberately NO zero-match suppression here. A multi-content-token
  // query that now clears to zero jobs (the ≥2 OR-floor drops the single-token
  // pollution) keeps emitting as the existing n=0 soft-landing (200 + alert
  // CTA + intro prose), NOT a 404. Suppressing it (return null) would de-index
  // already-indexed `/cerca-lavoro-svizzera/ricerca-…/` URLs without a
  // 410/redirect — flagged 🔴 in PR review. The relevance win is that those
  // pages no longer list off-topic jobs, not that they vanish from the index.
  // Note: with MIN_MATCHING_JOBS=0 the line above is a no-op (length is
  // never negative). Kept as a literal expression of the floor so the
  // constant stays the single source of truth — flip it back to ≥1 here
  // by raising MIN_MATCHING_JOBS, not by editing the predicate.

  const matchingJobCount = matching.length;
  const retainMatchingJobs = options.retainMatchingJobs !== false;
  const selectedFloorFillJobs = selectClusterFloorFillJobs(
    candidate,
    matching,
    matchingJobCount,
    jobs,
    options.activeJobSitemapLocs ?? null,
  );
  let topCompanies: string[] = [];
  if (retainMatchingJobs) {
    const __tTop = profileStart();
    const counts = new Map<string, number>();
    for (const j of matching) {
      const c = (j.company || '').trim();
      if (!c) continue;
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    topCompanies = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name]) => name);
    profileRecord('bc:top-companies', __tTop);
  }

  // Canonical URL is now the Switzerland-wide aggregate so the cluster page
  // surfaces cross-canton jobs (the SPA's canton filter is disabled on
  // `_AGGREGATE_`). Previously every cluster pinned to `matching[0]`'s
  // canton — that arbitrarily hid the other ~95% of matching jobs behind a
  // canton filter and produced an orphan URL on every other canton each time
  // an internal link defaulted to a different section (the JobBoard
  // related-search widget at JobBoard.tsx:5776 defaulted to TI, leaking
  // ~30k orphan URLs into Google's index per locale).
  //
  // `legacyCantonGroup` keeps the old behaviour available for the emit-loop
  // mirror writes — the per-canton URL the build was previously emitting is
  // mirrored alongside the new canonical (same HTML, canonical href → Svizzera)
  // so already-indexed sitemap entries stay 200 OK and Google consolidates them
  // into the new canonical instead of 404-ing.
  const legacyCantonGroup = matching.length > 0 ? resolveJobCanton(matching[0]) : 'TI';
  const cantonGroup = AGGREGATE_KEY;

  return {
    candidate,
    keyword: keyword.trim(),
    city,
    matchingJobCount,
    matchingJobs: retainMatchingJobs ? matching : [],
    floorFillJobs: retainMatchingJobs ? selectedFloorFillJobs : [],
    floorFillJobCount: selectedFloorFillJobs.length,
    floorFillMatchIndexes: options.captureFloorFillMatches
      && matchingJobCount < RELATED_SEARCH_CLUSTER_FLOOR_FILL_MIN_JOBS
      && getRelatedSearchClusterFloorFillSector(candidate.locale, candidate.slug)
      ? matching.map((job) => jobs.indexOf(job))
      : undefined,
    topCompanies,
    cantonGroup,
    legacyCantonGroup,
  };
}

/**
 * Rehydrate the metadata-only context used for a foreign locale shard from
 * the shared exact-match summary. Foreign contexts never enter the render
 * path, so retaining job rows/top companies here would only repeat the
 * expensive work the summary is designed to share.
 */
export function buildClusterContextFromSummary(
  candidate: CandidateEntry,
  summary: RelatedSearchClusterSummaryEntry,
  floorFillSource?: { jobs: ReadonlyArray<RawJob>; activeJobSitemapLocs: ReadonlySet<string> },
): ClusterContext | null {
  const expectedKey = `${candidate.locale}::${candidate.slug}`;
  if (
    summary.key !== expectedKey
    || summary.matchingJobCount < 0
    || !Number.isInteger(summary.matchingJobCount)
    || !Number.isInteger(summary.floorFillJobCount)
    || summary.floorFillJobCount < 0
    || typeof summary.keyword !== 'string'
    || (summary.city !== null && typeof summary.city !== 'string')
    || typeof summary.legacyCantonGroup !== 'string'
  ) {
    return null;
  }

  // Prep has the shared job inventory but does not run jobsSeo. Recompute only
  // floor-fill rows using the real all-locale registry once it is available.
  const needsFloorFill = summary.matchingJobCount < RELATED_SEARCH_CLUSTER_FLOOR_FILL_MIN_JOBS
    && getRelatedSearchClusterFloorFillSector(candidate.locale, candidate.slug) !== null;
  if (floorFillSource && !validFloorFillMatchIndexes(summary, needsFloorFill, floorFillSource.jobs.length)) return null;
  const floorFillJobCount = floorFillSource && needsFloorFill && summary.floorFillMatchIndexes
    ? selectClusterFloorFillJobs(
        candidate,
        summary.floorFillMatchIndexes.map((index) => floorFillSource.jobs[index]),
        summary.matchingJobCount,
        floorFillSource.jobs,
        floorFillSource.activeJobSitemapLocs,
      ).length
    : summary.floorFillJobCount;

  return {
    candidate,
    keyword: summary.keyword,
    city: summary.city,
    matchingJobCount: summary.matchingJobCount,
    matchingJobs: [],
    floorFillJobs: [],
    floorFillJobCount,
    topCompanies: [],
    cantonGroup: AGGREGATE_KEY,
    legacyCantonGroup: summary.legacyCantonGroup,
  };
}

function writeRelatedSearchClusterSummary(
  rootDir: string,
  outputPath: string,
  candidates: ReadonlyArray<CandidateEntry>,
  jobs: ReadonlyArray<RawJob>,
  contexts: ReadonlyArray<ClusterContext>,
): void {
  const contextKeys = new Set<string>();
  const entries: RelatedSearchClusterSummaryEntry[] = [];
  for (const ctx of contexts) {
    const key = `${ctx.candidate.locale}::${ctx.candidate.slug}`;
    contextKeys.add(key);
    entries.push({
      key,
      keyword: ctx.keyword,
      city: ctx.city,
      matchingJobCount: ctx.matchingJobCount,
      floorFillJobCount: ctx.floorFillJobCount,
      floorFillMatchIndexes: ctx.floorFillMatchIndexes,
      legacyCantonGroup: ctx.legacyCantonGroup,
    });
  }

  const summary: RelatedSearchClustersSummaryFile = {
    version: 3,
    candidateCount: candidates.length,
    jobCount: jobs.length,
    jobInventoryDigest: relatedSearchJobInventoryDigest(jobs),
    entries,
    skippedKeys: candidates
      .map((candidate) => `${candidate.locale}::${candidate.slug}`)
      .filter((key) => !contextKeys.has(key)),
  };
  const absolutePath = path.resolve(rootDir, outputPath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, JSON.stringify(summary), 'utf-8');
}

export function parseSummaryScope(raw: string | undefined): ReadonlySet<Locale> | null {
  const requested = (raw ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  if (requested.length === 0) return null;
  // Un ambito malformato non deve ripiegare in silenzio sul percorso completo:
  // il genitore aspetta un parziale e non lo troverebbe (o troverebbe un
  // summary intero sovrascritto da piu' figli).
  const unsupported = requested.filter((value) => !(SUPPORTED_LOCALES as readonly string[]).includes(value));
  if (unsupported.length > 0) {
    throw new Error(
      `RELATED_SEARCH_SUMMARY_SCOPE contains unsupported locale(s): ${unsupported.join(', ')}`,
    );
  }
  return new Set<Locale>(requested as Locale[]);
}

export interface RelatedSearchSummaryPartial {
  version: 3;
  candidateCount: number;
  jobCount: number;
  jobInventoryDigest: string;
  entries: Array<{ index: number; entry: RelatedSearchClusterSummaryEntry }>;
  skipped: Array<{ index: number; key: string }>;
}

/**
 * Parziale di un processo figlio: come `writeRelatedSearchClusterSummary` ma
 * limitato ai candidati dei locali in `scope`, con l'indice di ciascun candidato
 * nell'elenco COMPLETO. `mergeRelatedSearchSummaryPartials` ricompone da qui il
 * summary completo nello stesso ordine del percorso sequenziale.
 */
function writeRelatedSearchClusterSummaryPartial(
  rootDir: string,
  outputPath: string,
  candidates: ReadonlyArray<CandidateEntry>,
  jobs: ReadonlyArray<RawJob>,
  contexts: ReadonlyArray<ClusterContext>,
  scope: ReadonlySet<Locale>,
): void {
  const indexByKey = new Map<string, number>();
  candidates.forEach((candidate, index) => indexByKey.set(`${candidate.locale}::${candidate.slug}`, index));
  const contextKeys = new Set<string>();
  const entries: RelatedSearchSummaryPartial['entries'] = [];
  for (const ctx of contexts) {
    const key = `${ctx.candidate.locale}::${ctx.candidate.slug}`;
    contextKeys.add(key);
    const index = indexByKey.get(key);
    if (index === undefined) {
      throw new Error(`summary partial: context ${key} is not in the candidate list`);
    }
    entries.push({
      index,
      entry: {
        key,
        keyword: ctx.keyword,
        city: ctx.city,
        matchingJobCount: ctx.matchingJobCount,
        floorFillJobCount: ctx.floorFillJobCount,
        floorFillMatchIndexes: ctx.floorFillMatchIndexes,
        legacyCantonGroup: ctx.legacyCantonGroup,
      },
    });
  }
  const skipped: RelatedSearchSummaryPartial['skipped'] = [];
  candidates.forEach((candidate, index) => {
    if (!scope.has(candidate.locale)) return;
    const key = `${candidate.locale}::${candidate.slug}`;
    if (!contextKeys.has(key)) skipped.push({ index, key });
  });
  const partial: RelatedSearchSummaryPartial = {
    version: 3,
    candidateCount: candidates.length,
    jobCount: jobs.length,
    jobInventoryDigest: relatedSearchJobInventoryDigest(jobs),
    entries,
    skipped,
  };
  const absolutePath = path.resolve(rootDir, outputPath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, JSON.stringify(partial), 'utf-8');
}

/**
 * Ricompone i parziali dei processi figli nel summary completo: stesse chiavi,
 * stesso ordine e stessi byte di `writeRelatedSearchClusterSummary`. Rifiuta
 * parziali calcolati su input diversi (conteggi di candidati/job).
 */
export function mergeRelatedSearchSummaryPartials(
  partials: ReadonlyArray<RelatedSearchSummaryPartial>,
): RelatedSearchClustersSummaryFile {
  if (partials.length === 0) throw new Error('no related-search summary partials to merge');
  const { candidateCount, jobCount, jobInventoryDigest } = partials[0];
  for (const partial of partials) {
    if (partial.version !== 3 || partial.candidateCount !== candidateCount
      || partial.jobCount !== jobCount || partial.jobInventoryDigest !== jobInventoryDigest) {
      throw new Error('related-search summary partials were computed on different inputs');
    }
  }
  const entries = partials
    .flatMap((partial) => partial.entries)
    .sort((a, b) => a.index - b.index);
  const skipped = partials
    .flatMap((partial) => partial.skipped)
    .sort((a, b) => a.index - b.index);
  // Ogni candidato dell'elenco completo compare ESATTAMENTE una volta, come
  // entry o come saltato: un indice mancante, duplicato o fuori intervallo
  // romperebbe l'identita' byte per byte con il percorso sequenziale.
  const covered = new Uint8Array(candidateCount);
  for (const { index } of [...entries, ...skipped]) {
    if (!Number.isInteger(index) || index < 0 || index >= candidateCount) {
      throw new Error(`related-search summary partials: index ${index} is out of range`);
    }
    if (covered[index]) {
      throw new Error(`related-search summary partials: candidate index ${index} appears more than once`);
    }
    covered[index] = 1;
  }
  if (entries.length + skipped.length !== candidateCount) {
    throw new Error(
      `related-search summary partials cover ${entries.length + skipped.length} of ${candidateCount} candidates`,
    );
  }
  return {
    version: 3,
    candidateCount,
    jobCount,
    jobInventoryDigest,
    entries: entries.map(({ entry }) => entry),
    skippedKeys: skipped.map(({ key }) => key),
  };
}

// ── Page emission ───────────────────────────────────────────────────────

interface PageInputs {
  ctx: ClusterContext;
  enriched: EnrichedEntry | undefined;
  hreflang: ReadonlyArray<{ locale: Locale; url: string }>;
  related: ReadonlyArray<{ keyword: string; url: string }>;
  distDir: string;
  dateStamp: string;
  activeJobSitemapLocs?: ReadonlySet<string> | null;
}

interface PageOutput {
  urlPath: string;
  html: string;
  loc: string;
}

// Below-floor bridge copy (issue #4303 item 4) — kept deliberately short
// since these pages are noindex,follow (not competing for SERP real
// estate, no word-count floor to hit). One paragraph per locale,
// interpolating the cluster's own keyword so the redirect page reads as a
// direct answer ("few results for X — here's the full board") rather than
// a generic stub.
const BELOW_FLOOR_BRIDGE_COPY: Record<Locale, {
  title: string;
  description: string;
  body: (keyword: string) => string;
  cta: string;
}> = {
  it: {
    title: 'Offerte di lavoro in Svizzera | Frontaliere Ticino',
    description: 'Consulta tutte le offerte di lavoro attive in Svizzera sulla nostra job board aggiornata quotidianamente.',
    body: (q) => `Al momento ci sono pochi annunci diretti per "${q}". Apri la job board completa della Svizzera per filtrare tutte le posizioni aperte per cantone, settore e stipendio.`,
    cta: 'Apri la job board Svizzera',
  },
  en: {
    title: 'Jobs in Switzerland | Frontaliere Ticino',
    description: 'Browse every active job opening in Switzerland on our daily-updated job board.',
    body: (q) => `There are only a few direct listings for "${q}" right now. Open the full Switzerland job board to filter every open position by canton, sector and salary.`,
    cta: 'Open the Switzerland job board',
  },
  de: {
    title: 'Stellenangebote in der Schweiz | Frontaliere Ticino',
    description: 'Durchsuchen Sie alle aktiven Stellenangebote in der Schweiz auf unserem täglich aktualisierten Job Board.',
    body: (q) => `Für „${q}" gibt es derzeit nur wenige direkte Treffer. Öffnen Sie das vollständige Job Board der Schweiz und filtern Sie alle offenen Stellen nach Kanton, Branche und Lohn.`,
    cta: 'Job Board Schweiz öffnen',
  },
  fr: {
    title: 'Offres d\'emploi en Suisse | Frontaliere Ticino',
    description: 'Consultez toutes les offres d\'emploi actives en Suisse sur notre job board mis à jour quotidiennement.',
    body: (q) => `Il y a peu d'annonces directes pour « ${q} » pour l'instant. Ouvrez le job board complet de la Suisse pour filtrer toutes les offres par canton, secteur et salaire.`,
    cta: 'Ouvrir le job board Suisse',
  },
};

const BELOW_FLOOR_JOBS_HEADING: Record<Locale, string> = {
  it: 'Annunci trovati',
  en: 'Matching listings',
  de: 'Passende Stellenanzeigen',
  fr: 'Annonces correspondantes',
};

/**
 * Records whether this cluster's URL already reached a sitemap, which lowers
 * its floor to MIN_JOBS_TO_STAY_INDEXABLE_CLUSTER. Reads through the
 * fail-closed `isPublished`: an empty, partial or released ledger would answer
 * «never published» for every cluster and drop indexed pages, so it aborts
 * the build instead.
 */
export function markReachedSitemap(
  ctx: ClusterContext,
  ledger: { isPublished(urlPaths: readonly string[]): boolean },
): void {
  ctx.reachedSitemap = ledger.isPublished([
    buildClusterPath(ctx.candidate.locale, ctx.candidate.slug, ctx.cantonGroup),
  ]);
}

/**
 * True when a cluster falls below MIN_JOBS_FOR_INDEXABLE_CLUSTER and has no
 * AI-enriched-intro exemption — i.e. `renderClusterPage` emits a
 * noindex,follow below-floor bridge instead of an indexable self-canonical
 * page with a self-canonical (one signal, see renderClusterBelowFloorBridge).
 * Single source of truth shared by the full render
 * path (`renderClusterPage`) and the locale-shard render-skip path
 * (BUILD_LOCALE, LOCALE-SHARD-BUILD-PLAN Fase 0): both must agree on which
 * URLs are self-canonical, or the skip path's cheap `sitemapLocs` entries
 * leak below-floor bridge URLs into the sitemap once shards are merged —
 * see CACHE_VERSION v8 history for the incident this de-duplication fixes.
 */
export function isClusterBelowFloor(ctx: ClusterContext, enriched: EnrichedEntry | undefined): boolean {
  const floorFillSector = getRelatedSearchClusterFloorFillSector(ctx.candidate.locale, ctx.candidate.slug);
  if (floorFillSector) {
    const availableJobs = clusterMatchingJobCount(ctx) + Math.max(0, ctx.floorFillJobCount ?? 0);
    return availableJobs < RELATED_SEARCH_CLUSTER_FLOOR_FILL_MIN_JOBS;
  }

  const floor = ctx.reachedSitemap ? MIN_JOBS_TO_STAY_INDEXABLE_CLUSTER : MIN_JOBS_FOR_INDEXABLE_CLUSTER;
  if (clusterMatchingJobCount(ctx) >= floor) return false;

  const publicTenderIntent = isPublicTenderIntent(ctx.keyword, ctx.city, ctx.candidate.locale);
  const citySpecificPublicTender = Boolean(
    publicTenderIntent
    && ctx.city
    && normalizeText(ctx.city).trim() !== 'lugano'
    && countHtmlBodyWords(
      COPY[ctx.candidate.locale].publicTender.intro(ctx.city, clusterMatchingJobCount(ctx)),
    ) >= MIN_INDEXABLE_WORDS,
  );
  if (citySpecificPublicTender) return false;

  return hasSalaryIntent(ctx.keyword)
    || !hasUsableEnrichedIntro(enriched)
    || publicTenderIntent;
}

/**
 * True when the cluster is an indexable self-canonical landing rather than a
 * below-floor noindex bridge. A bridge also self-canonicalizes, but it stays
 * outside sitemaps and hreflang groups because it is noindex.
 */
export function hasSelfCanonicalClusterUrl(
  ctx: ClusterContext,
  enriched: EnrichedEntry | undefined,
): boolean {
  return !isClusterBelowFloor(ctx, enriched);
}

/**
 * Select the "Ricerche correlate" anchors without linking to a below-floor
 * cluster that this same build will emit as a noindex bridge. The floor check
 * deliberately goes through isClusterBelowFloor: the link selector and the
 * renderer must share the exact exemption for substantive enrichment.
 */
export function selectRelatedClusterLinks(
  ctx: ClusterContext,
  sameCityList: ReadonlyArray<ClusterContext>,
  enriched: Readonly<Record<string, EnrichedEntry | undefined>>,
): Array<{ keyword: string; url: string }> {
  return sameCityList
    .filter((other) => other.candidate.slug !== ctx.candidate.slug)
    .filter((other) => !isClusterBelowFloor(other, enriched[`${other.candidate.locale}::${other.candidate.slug}`]))
    .slice(0, 8)
    .map((other) => ({
      keyword: other.city ? `${capitalize(other.keyword)} — ${other.city}` : capitalize(other.keyword),
      url: `${BASE_URL}${buildClusterPath(other.candidate.locale, other.candidate.slug, other.cantonGroup)}`,
    }));
}

/**
 * True when an AI-enriched entry carries a substantive intro — i.e. one that
 * can stand in for matching jobs as the cluster's claim to being worth
 * indexing and clears the shared content-quality floor.
 *
 * Why this is not just `Boolean(intro.trim())`
 * --------------------------------------------
 * `scripts/enrich-related-search-clusters.mjs` asks the model to fill a JSON
 * skeleton whose `intro` slot is the literal placeholder
 * `<80-120 word prose paragraph, single paragraph, no line breaks>`. When the
 * model hands the skeleton straight back instead of filling it, every check
 * that script runs still passes — `validateEnrichment` only asserts that the
 * intro is a non-empty string and that exactly three FAQ entries exist, and the
 * 80-120 word check logs a warning but ACCEPTS. The echo is then written with a
 * `cachedFor` stamp, so it is never retried.
 *
 * Measured on `data/related-search-enriched.json` at 2026-08-06: 76 of 7,089
 * entries carry an echoed intro (with the matching `<question, max 80 chars>`
 * and `...` FAQ placeholders), the oldest stamped 2026-07-13.
 *
 * The consequence is not cosmetic, because a non-blank intro is the ONLY
 * exemption that lifts a cluster over MIN_JOBS_FOR_INDEXABLE_CLUSTER. An echoed
 * template therefore buys a zero-job cluster a self-canonical, indexable page
 * whose entire body is the prompt that produced it.
 * `/en/find-jobs-switzerland/search-experiences-gossau/` shipped exactly that:
 * 31 words, live, listed in `sitemap-search-clusters-001.xml`, and the single
 * `thin content (<50 words)` BLOCKING error on run 31077435060.
 *
 * A short-but-real intro is still useful enrichment, but it cannot by itself
 * turn a below-floor cluster into an indexable page. The same 50-word floor
 * used by the dist validator must apply at this exemption boundary too;
 * otherwise the renderer can emit an indexable page whose stripped body is
 * thin while the sitemap decision still treats the intro as sufficient.
 *
 * The placeholder shape itself is defined once, in
 * `scripts/lib/prompt-placeholder.mjs`, and shared with the generator that
 * writes the file — a producer and a consumer holding separate copies of "what
 * counts as real content" is the same divergence shape this PR is fixing.
 */
export function hasUsableEnrichedIntro(enriched: EnrichedEntry | undefined): boolean {
  const intro = enriched?.intro?.trim();
  if (!intro) return false;
  return !isPromptPlaceholder(intro) && countHtmlBodyWords(intro) >= MIN_INDEXABLE_WORDS;
}

/** Minimal structural view of TrafficEvidenceFilter — keeps this decidable in tests. */
export interface ClusterTrafficFilter {
  decideMulti(
    urlPaths: readonly string[],
    urlClass: UrlClass,
    opts?: { readonly primaryPath?: string },
  ): FilterDecision;
}

export interface ClusterEmissionDecision {
  /** Canonical dist path for this cluster, always trailing-slashed. */
  readonly urlPath: string;
  /** Sitemap `<loc>` for {@link urlPath}. */
  readonly loc: string;
  /** Legacy-canton + GSC-driven mirror paths, canonical removed. */
  readonly mirrorPaths: ReadonlySet<string>;
  /** Raw traffic-evidence tier decision — drives thin/full and enrichment. */
  readonly decision: FilterDecision;
  /** Below MIN_JOBS_FOR_INDEXABLE_CLUSTER → renderClusterPage emits a bridge. */
  readonly belowFloor: boolean;
  /** Traffic-evidence inert band (#5168) → robots meta rewritten. */
  readonly inertBand: boolean;
  /**
   * P1 demand gate: no Search Console impression in 90 days or a stop-word
   * lead token → robots meta rewritten. The live inventory count is not an
   * additional demand veto; thin pages are handled by `belowFloor`.
   * Always false while the evidence is dormant (`GscDemandEvidence.active ===
   * false`).
   */
  readonly insufficientDemand: boolean;
  /** Which demand condition failed first, for build logs; '' when indexable. */
  readonly demandReason: '' | 'stopword-lead' | 'no-gsc-impressions-90d';
  /** The page ships a `noindex` robots directive, for ANY reason above. */
  readonly noindex: boolean;
  /** Derived from {@link noindex}: a noindex URL may never enter a sitemap. */
  readonly sitemapEligible: boolean;
}

/**
 * THE cluster indexability decision. One function, both producers.
 *
 * Why this exists rather than two agreeing checks
 * -----------------------------------------------
 * `sitemap-search-clusters-*.xml` has two independent producers inside
 * `closeBundle`, and they have now diverged twice in the same way:
 *
 *   • the OWNING-shard render path, which emits the HTML and knows the robots
 *     directive it just wrote, and
 *   • the locale-shard render-skip path (BUILD_LOCALE, LOCALE-SHARD-BUILD-PLAN
 *     Fase 0), which emits nothing for a locale this shard does not own but
 *     still contributes that locale's `<loc>`s so the it/main shard ships a
 *     COMPLETE cross-locale sitemap.
 *
 * The initial dist-truth pass cannot validate a non-owned locale: there IS no
 * HTML for it on this shard by design, so its cross-shard branch keeps those
 * locs unconditionally (see `tests/sitemap-clusters-shard-keep.test.ts` — that
 * KEEP is correct, and removing it would truncate the sitemap to IT-only).
 * The final serialized sitemap-alias pass can re-check every URL owned by the
 * current shard after later emitters finish, but it must retain this same
 * cross-shard rule. The skip producer therefore still has to use the shared
 * decision rather than relying on a filesystem backstop.
 *
 * Divergence #1 (run 29636707053, CACHE_VERSION v8): the skip path pushed every
 * cross-locale loc without applying MIN_JOBS_FOR_INDEXABLE_CLUSTER → 31,624
 * noindex below-floor bridges went out self-canonical in the sitemap. Fixed by
 * extracting `isClusterBelowFloor` and calling it from both places.
 *
 * Divergence #2 (run 31077435060, PR #5187): the inert band added a SECOND
 * reason a cluster page ships `noindex`. It was wired into the render path only,
 * so the skip path — still applying just the floor check from divergence #1 —
 * kept every inert-band loc for the three locales it does not own. 106,276
 * noindex URLs in the sitemap, `validate:content-quality` and
 * `validate:sitemap-pages` blocking, `publish` skipped since 2026-08-05.
 *
 * Sharing one leaf predicate was not enough, because "is this page noindex?" is
 * not one leaf — it is a growing disjunction, and each new term has to be
 * remembered in two places. So the composition itself lives here: `noindex` is
 * the disjunction, `sitemapEligible` is its negation, and both call sites read
 * the derived field instead of re-deriving it. A third reason to withhold
 * indexation is added by extending `noindex` below, and both producers inherit
 * it with no second edit. `tests/cluster-sitemap-noindex-single-source.test.ts`
 * pins that structurally.
 *
 * Determinism across shards: every input here — the candidate set, jobs,
 * `data/related-search-enriched.json`, `data/indexed-cluster-urls.json` and the
 * traffic-evidence data — is loaded identically by all four matrix legs
 * (deploy.yml's `prep` tars `data/` once and each leg restores that same
 * artifact), and `BUILD_LOCALE` gates only WRITES. So the answer this returns
 * for locale L on a non-owning shard equals the one the owning shard computes.
 * That equality is what makes the skip path's cheap `<loc>` safe to trust.
 */
export function decideClusterEmission(input: {
  ctx: ClusterContext;
  locale: Locale;
  enriched: EnrichedEntry | undefined;
  indexedClusterUrlsByKey: ReadonlyMap<string, string[]>;
  trafficFilter: ClusterTrafficFilter;
  /**
   * Search Console demand evidence (P1). REQUIRED, not optional: an optional
   * input is exactly how divergence #2 happened — one producer passes it, the
   * other silently decides without it.
   */
  demand: ClusterDemandEvidence;
}): ClusterEmissionDecision {
  const { ctx, locale, enriched, indexedClusterUrlsByKey, trafficFilter, demand } = input;
  const urlPath = buildClusterPath(locale, ctx.candidate.slug, ctx.cantonGroup);

  // Legacy-canton + GSC-driven mirrors. These are REAL emit targets on the
  // owning shard and evidence probes everywhere, so they are built once here
  // and handed back rather than recomputed per call site (they were duplicated
  // line-for-line between the two paths before this function existed).
  const mirrorPaths = new Set<string>();
  for (const mirrorCanton of [ctx.legacyCantonGroup, 'TI']) {
    if (mirrorCanton === AGGREGATE_KEY) continue;
    mirrorPaths.add(buildClusterPath(locale, ctx.candidate.slug, mirrorCanton));
  }
  const extras = indexedClusterUrlsByKey.get(`${locale}::${ctx.candidate.slug}`);
  if (extras) for (const p of extras) mirrorPaths.add(p);
  mirrorPaths.delete(urlPath);

  // Cross-locale probes (PR #749) — DECISION ONLY, never emitted: the same slug
  // in another locale is a separate URL with its own GSC/GA4 footprint, and if
  // any locale variant shows evidence the cluster stays full everywhere.
  const probes: string[] = [];
  for (const otherLocale of ['it', 'en', 'de', 'fr'] as const) {
    if (otherLocale === locale) continue;
    for (const otherCanton of [ctx.cantonGroup, ctx.legacyCantonGroup, 'TI']) {
      if (otherCanton === AGGREGATE_KEY) continue;
      probes.push(buildClusterPath(otherLocale, ctx.candidate.slug, otherCanton));
    }
    const otherExtras = indexedClusterUrlsByKey.get(`${otherLocale}::${ctx.candidate.slug}`);
    if (otherExtras) for (const p of otherExtras) probes.push(p);
  }

  // `primaryPath` pins the inert-band age gate to the URL that actually carries
  // the robots meta and sits in the sitemap; everything else is evidence-only.
  const decision = trafficFilter.decideMulti(
    [urlPath, ...mirrorPaths, ...probes],
    'gsc-keyword-landing',
    { primaryPath: urlPath },
  );

  const belowFloor = isClusterBelowFloor(ctx, enriched);
  const inertBand = decision.noindex === true;
  // Demand is a property of THIS page: its own URL and the same-locale legacy
  // mirrors that carry the same HTML and canonicalise to it. Cross-locale
  // probes are different pages with their own index entry, so they do not
  // lend their impressions here (they still feed the thin/full decision).
  const demandReason = decideClusterDemand(ctx, [urlPath, ...mirrorPaths], demand);
  const insufficientDemand = demandReason !== '';
  const noindex = belowFloor || inertBand || insufficientDemand;
  return {
    urlPath,
    loc: `${BASE_URL}${urlPath}`,
    mirrorPaths,
    decision,
    belowFloor,
    inertBand,
    insufficientDemand,
    demandReason,
    noindex,
    sitemapEligible: !noindex,
  };
}

/**
 * Write the emission verdict into the page: `noindex,follow` plus the marker
 * that tells the SEO crawl this noindex is deliberate. Both read the composed
 * `noindex`, so a new reason to withhold indexation is declared automatically.
 * An indexable page is returned untouched.
 */
export function declareClusterNoindex(
  html: string,
  emission: Pick<ClusterEmissionDecision, 'noindex'>,
): string {
  if (!emission.noindex) return html;
  return replaceRobotsMeta(html, 'noindex,follow')
    .replace('</head>', ` ${SEARCH_CLUSTER_NOINDEX_TARGET_MARKER}\n </head>`);
}

/** Minimal structural view of GscDemandEvidence — keeps this decidable in tests. */
export type ClusterDemandEvidence = Pick<GscDemandEvidence, 'active' | 'hasImpressions'>;

/**
 * The P1 demand verdict for one cluster page. '' = indexable on demand; any
 * other value names the first failed condition. Dormant evidence → '' always,
 * so a broken Search Console pull can never de-index the family wholesale.
 */
export function decideClusterDemand(
  ctx: ClusterContext,
  ownPaths: readonly string[],
  demand: ClusterDemandEvidence,
): ClusterEmissionDecision['demandReason'] {
  if (!demand.active) return '';
  if (hasClusterStopwordLead(ctx.candidate.slug)) return 'stopword-lead';
  if (!demand.hasImpressions(ownPaths)) return 'no-gsc-impressions-90d';
  return '';
}

/**
 * Below-floor bridge (issue #4303 item 4): consolidates clusters with
 * fewer than MIN_JOBS_FOR_INDEXABLE_CLUSTER matching jobs into the
 * Switzerland-wide hub instead of emitting a thin near-duplicate page.
 * Still a real 200 OK page at the cluster's own `urlPath` (never a 404).
 * ONE indexing signal: `noindex,follow` with a self-canonical. A canonical
 * naming the hub next to `noindex` said both "drop me" and "index that one
 * instead"; the visible CTA carries the visitor and `follow` carries the
 * crawler to the hub. The real matching jobs (fewer than the floor) are
 * listed, so a search with demand answers with ads. Self-mapped in
 * `searchConsoleCompat.ts` (SEARCH_COMBO_SEGMENT_PATTERN already resolves
 * this URL shape — see the comment added there).
 *
 * Carries canonical + BreadcrumbList, and deliberately NO hreflang — see the
 * block comment at the alternate decision inside for why an alternate set
 * here would be inert. On run 31891126686 these 53 bridges were 53 of the 54
 * pages missing a BreadcrumbList: `noindex` is no excuse, because `follow`
 * means Google walks the page and the trail is what tells it where the URL
 * sits.
 */
export function renderClusterBelowFloorBridge(
  locale: Locale,
  urlPath: string,
  canonicalUrl: string,
  keyword: string,
  hreflang: ReadonlyArray<{ locale: Locale; url: string }> = [],
  publicTender?: { city: string; matchingJobCount: number },
  relatedJobs: ReadonlyArray<{ label: string; url: string }> = [],
): PageOutput {
  const hubPath = `${LOCALE_PREFIX[locale]}/${resolveCantonSection(locale as CantonLocale, AGGREGATE_KEY)}/`.replace(/\/+/g, '/');
  const copy = BELOW_FLOOR_BRIDGE_COPY[locale] || BELOW_FLOOR_BRIDGE_COPY.it;
  const tenderCopy = publicTender ? COPY[locale].publicTender : null;
  const tenderLandingPath = publicTender && normalizeText(publicTender.city).trim() === 'lugano'
    ? buildCareerLandingPath(locale, 'concorsi-pubblici-lugano')
    : null;
  // No hreflang on below-floor bridges: they are noindex and stay outside
  // alternate groups.
  void hreflang;
  let html = buildCanonicalBridgePage({
    canonicalUrl,
    pathLabel: tenderLandingPath
      ?? (publicTender ? CONCORSI_TI_PORTAL_URL : hubPath),
    title: publicTender && tenderCopy ? tenderCopy.bridgeTitle(publicTender.city) : copy.title,
    description: publicTender && tenderCopy
      ? tenderCopy.bridgeDescription(publicTender.city, publicTender.matchingJobCount)
      : copy.description,
    body: publicTender && tenderCopy
      ? esc(tenderCopy.bridgeBody(publicTender.city, publicTender.matchingJobCount))
      : copy.body(keyword),
    ctaLabel: publicTender && tenderCopy
      ? tenderLandingPath ? tenderCopy.bridgeCta : tenderCopy.portalLabel
      : copy.cta,
    lang: locale,
    noindex: true,
  }).replace(
    '</head>',
    ` <script type="application/ld+json">${buildClusterBreadcrumbLd(locale)}</script>\n </head>`,
  );
  if (relatedJobs.length > 0) {
    const items = relatedJobs.map((job) => `<li><a href="${esc(job.url)}">${esc(job.label)}</a></li>`).join('');
    html = html.replace('</main>', () => `<h2>${esc(BELOW_FLOOR_JOBS_HEADING[locale])}</h2><ul>${items}</ul></main>`);
  }
  if (hasSalaryIntent(keyword)) {
    html = html.replace('</main>', `<p>${esc(buildSalaryAnswer(locale, ''))}</p><p><a href="${CALC_HREF[locale]}">${esc(COPY[locale].ctaCalculator)}</a></p></main>`);
  }
  return { urlPath, html, loc: canonicalUrl };
}

/**
 * Build the canonical URL path for a cluster page.
 *
 * `cantonGroup` defaults to `'TI'` (legacy hardcode) to keep call sites that
 * don't yet thread the cluster's home canton working unchanged. Real callers
 * pass `ctx.cantonGroup` so clusters whose top match is in BL/ZH/etc emit
 * under `/cerca-lavoro-basilea/`, `/cerca-lavoro-zurigo/`, ...
 */
function buildClusterPath(locale: Locale, slug: string, cantonGroup: string = 'TI'): string {
  const prefix = LOCALE_PREFIX[locale];
  const section = resolveCantonSection(locale as CantonLocale, cantonGroup);
  return `${prefix}/${section}/${slug}/`.replace(/\/+/g, '/');
}

/**
 * Build the URL path for the per-locale hub.
 *
 * The hub aggregates every cluster across cantons, so it stays on the legacy
 * TI section (the existing hub URL — clusters are linked into it from there).
 * Re-routing the hub per-canton would shard the index across 22 URLs without
 * a corresponding navigation entry — deferred.
 */
function buildHubPath(locale: Locale, page: number = 1): string {
  const prefix = LOCALE_PREFIX[locale];
  const section = getJobBoardSectionSlug(locale);
  const sub = getSearchSlugPrefix(locale);
  const base = `${prefix}/${section}/${sub}/`.replace(/\/+/g, '/');
  return page > 1 ? `${base}page-${page}/` : base;
}

// ── Junk-doorway retirement (issue #7316) ──────────────────────────────
//
// The junk guard in `buildClusterContext` stops EMITTING a thin doorway; it
// cannot withdraw one that is already published. Measured live on 2026-09-04,
// `/cerca-lavoro-svizzera/ricerca-cookie-bern/`, `…/ricerca-pazienti-baden/`
// and `…/ricerca-owner-zurich/` all answered 200 while the hub
// `/cerca-lavoro-ticino/ricerca/page-12/` linked none of them: orphaned and
// indexable, which is the worst of both states.
//
// Semantics chosen: HTTP 200 + `noindex,follow` + canonical to the locale's
// search hub. The three candidates were 410, a 301 to the hub, and this.
// 410 and 301 are not expressible here — the corpus is served as static files
// (no `_redirects`, no origin rules for this family), so the only status code
// this build can put at a path is 200; a 404/410 would need the file to be
// ABSENT, which is exactly the state that leaves the stale page live. Between
// the two 200-shaped options, `noindex,follow` is the one Google documents as
// a removal signal, it keeps the page useful for the rare visitor who lands
// there (a real link to the hub, not a bounce), and `follow` passes the crawl
// on to the hub. It is also the semantics `cantonOrphanRedirectsPlugin`
// already uses for the same problem in the canton family — one withdrawal
// idiom for the site, not two.
export interface JunkRetirement {
  readonly locale: Locale;
  readonly slug: string;
  readonly keyword: string;
  /** Absolute paths (trailing slash) whose stale doorway must be overwritten. */
  readonly paths: readonly string[];
}

/**
 * Every already-publishable doorway whose keyword the junk denylist now
 * rejects, with the paths its emit loop would have written.
 *
 * Path sources mirror the emit loop's own three, minus the one that cannot be
 * known without matching jobs:
 *   1. the Svizzera aggregate canonical (`cantonGroup = AGGREGATE_KEY`) — where
 *      every cluster canonicalizes since #4400, and where the three measured
 *      URLs live;
 *   2. the `'TI'` legacy mirror — the section the JobBoard widget linked from
 *      for every locale, so Googlebot indexed it too;
 *   3. `data/indexed-cluster-urls.json` — the GSC/GA4/PostHog union of cluster
 *      URLs still receiving traffic, i.e. the evidence-backed set.
 * `ctx.legacyCantonGroup` (canton of `matchingJobs[0]`) is deliberately not
 * reconstructed: deriving it means running the match phase for a page that is
 * being withdrawn, and source 3 already covers the legacy-canton mirrors that
 * were actually indexed.
 *
 * Sources 1 and 2 are SYNTHESIZED — they are computed from the candidate, not
 * observed — so they are gated on evidence that this (locale, slug) was ever
 * published (issue #7753). Withdrawing a page needs a page: `data/related-
 * search-candidates.json` is append-only by choice (`MIN_JOB_COUNT = 1`, the
 * audit keeps adding), so without the gate every junk candidate the audit adds
 * — including ones no build ever emitted — grew two brand-new thin `noindex`
 * documents at URLs that never existed, which is the mirror image of the leak
 * #7316 closes. Evidence is either source 3 (the URL is still seen by
 * GSC/GA4/PostHog) or `publishedClusterKeys` (a previous build's own manifest
 * recorded the emit). With evidence the path set is unchanged: a doorway the
 * emit loop published wrote both the aggregate canonical and the TI mirror, so
 * neither is a guess once the pair is known to exist. Without evidence the
 * candidate yields no retirement at all.
 */
export function enumerateJunkRetirements(
  candidates: ReadonlyArray<CandidateEntry>,
  indexedClusterUrlsByKey: ReadonlyMap<string, string[]> = new Map(),
  publishedClusterKeys: ReadonlySet<string> = new Set(),
): JunkRetirement[] {
  const byKey = new Map<string, JunkRetirement>();
  for (const candidate of candidates) {
    const derived = clusterKeywordFromCandidate(candidate);
    if (!derived || !isJunkSearchKeyword(derived.keyword)) continue;
    const key = `${candidate.locale}::${candidate.slug}`;
    if (byKey.has(key)) continue;
    const indexedPaths = (indexedClusterUrlsByKey.get(key) || [])
      .map(normalizeJunkRetirementPath)
      .filter((p): p is string => p !== null);
    if (indexedPaths.length === 0 && !publishedClusterKeys.has(key)) continue;
    const paths = new Set<string>([
      buildClusterPath(candidate.locale, candidate.slug, AGGREGATE_KEY),
      buildClusterPath(candidate.locale, candidate.slug, 'TI'),
    ]);
    for (const indexed of indexedPaths) {
      paths.add(indexed);
    }
    byKey.set(key, {
      locale: candidate.locale,
      slug: candidate.slug,
      keyword: derived.keyword,
      paths: Array.from(paths),
    });
  }
  return Array.from(byKey.values());
}

/**
 * The keyword-landing plan a cache-HIT build must register: every restored
 * file EXCEPT the junk-doorway withdrawals (issue #7316).
 *
 * The emit path deliberately keeps retirement paths out of `plannedPaths`,
 * and that absence is what makes `isStaleKeywordLanding` / `hasUnplannedTarget`
 * in `packages/articles/engine/hreflangPostprocess.ts` strip the alternates
 * still pointing at a withdrawn URL. The cache-hit path rebuilds the plan from
 * the manifest instead, so it has to reproduce the same absence — otherwise a
 * `noindex` withdrawal would be registered as a PLANNED landing and the two
 * build paths would emit opposite hreflang for the same URL.
 */
export function restoredKeywordLandingPaths(
  files: ReadonlyArray<string>,
  retiredFiles: ReadonlyArray<string> = [],
): string[] {
  assertNoRestoredRetirementCollision(files, retiredFiles);
  const retired = new Set(retiredFiles);
  return files.filter((rel) => !retired.has(rel)).map(landingPathFromDistRelative);
}

/**
 * The withdrawal paths a cache-HIT build must declare EMITTED-but-unplanned.
 *
 * The complement of {@link restoredKeywordLandingPaths} over the same manifest:
 * that one drops the retirements from the plan, this one hands the very same
 * rels to the hreflang gate as "written, just not advertised". Both halves are
 * needed or the two build paths disagree — the emit path knows a withdrawal is
 * on disk, and a cache HIT that only reproduced the ABSENCE would still make
 * every live sibling of a retired locale lose its whole block (issue #7756).
 *
 * Both halves of the published pair (`<path>/index.html` and the flat
 * `<path>.html` sibling, issue #7751) map to the SAME landing path, so the Set
 * in the registry collapses them — no de-duplication is needed here.
 */
export function restoredRetiredLandingPaths(
  retiredFiles: ReadonlyArray<string>,
): string[] {
  return retiredFiles.map(landingPathFromDistRelative);
}

/**
 * Retirement paths a cache-HIT build must register from both its restored
 * manifest and the current junk-candidate evidence. A shard's manifest only
 * contains files that shard emitted, while the current retirement enumeration
 * knows about indexed siblings owned by other locale shards (issue #8070).
 */
export function cacheHitRetiredLandingPaths(
  currentRetirements: ReadonlyArray<JunkRetirement>,
  restoredRetiredFiles: ReadonlyArray<string> = [],
): string[] {
  return Array.from(new Set([
    ...restoredRetiredLandingPaths(restoredRetiredFiles),
    ...currentRetirements.flatMap((retirement) => retirement.paths.map(normalizeLandingPath)),
  ]));
}

/**
 * Fail the build when a junk withdrawal would land on a path a LIVE cluster
 * also emits (issue #7752).
 *
 * The two path sets are built by different code from different sources — the
 * plan from `contexts` (canonical `ctx.cantonGroup` + `ctx.legacyCantonGroup`
 * + `'TI'` mirrors), the withdrawals from `enumerateJunkRetirements`
 * (`AGGREGATE_KEY` + `'TI'` + the indexed-URL union) — and both feed
 * `collector.add`. They SHOULD be disjoint: `buildClusterContext` returns null
 * for a junk keyword, so no surviving context shares a (locale, slug) with a
 * retirement. Nothing enforced it, and the two failure modes of an overlap are
 * silent: on the emit path the retirement loop runs FIRST, so the live cluster
 * page wins the last write and the withdrawal quietly does nothing; on a cache
 * HIT the rel is tagged retired, so `restoredKeywordLandingPaths` drops the
 * LIVE landing from the plan and `transformHreflang` strips its alternates.
 * Write order is not a guarantee — it is an accident of loop placement — so
 * the overlap is asserted instead of ranked.
 *
 * Throwing is the point: an empty intersection is the invariant, and a
 * non-empty one means the junk classification and the match filter disagree
 * about the same URL. Emitting either document would be a guess.
 */
export function assertRetirementsDisjointFromPlan(
  retirements: ReadonlyArray<JunkRetirement>,
  plannedPaths: ReadonlyArray<string>,
): void {
  if (retirements.length === 0 || plannedPaths.length === 0) return;
  // `normalizeLandingPath` — the plan's own normalizer, not a second one: the
  // two sides must agree on the path shape or a collision hides behind a
  // trailing slash (`plannedPaths` takes the indexed-URL entries verbatim from
  // the data file, `enumerateJunkRetirements` re-slashes them).
  const planned = new Set(plannedPaths.map(normalizeLandingPath));
  const collisions: string[] = [];
  for (const retirement of retirements) {
    for (const retiredPath of retirement.paths) {
      const normalized = normalizeLandingPath(retiredPath);
      if (planned.has(normalized)) {
        collisions.push(`${normalized} (${retirement.locale}::${retirement.slug})`);
      }
    }
  }
  if (collisions.length > 0) {
    throw new Error(
      `[related-search-clusters] ${collisions.length} junk-doorway retirement path(s) collide with live cluster landings ` +
      `— the withdrawal would overwrite a page this build also emits (issue #7752):\n  ${collisions.join('\n  ')}`,
    );
  }
}

/**
 * Keep the cross-shard landing registry complete, but scope fail-fast
 * retirement collision checks to the locale this shard can write.
 *
 * The plan is normalised once here and the same normalised values are used
 * both for registration and for the guard. A shard must not fail because a
 * different shard owns a retirement/landing pair, while an owned collision
 * remains a hard error.
 */
export function prepareRetirementGuardInputs(
  retirements: ReadonlyArray<JunkRetirement>,
  plannedPaths: ReadonlyArray<string>,
  ownsLocale: (locale: string) => boolean = shouldEmitLocale,
): {
  normalizedPlannedPaths: string[];
  guardPlannedPaths: string[];
  guardRetirements: JunkRetirement[];
} {
  const normalizedPlannedPaths = plannedPaths.map(normalizeLandingPath);
  return {
    normalizedPlannedPaths,
    guardPlannedPaths: normalizedPlannedPaths.filter((plannedPath) =>
      ownsLocale(localeOfDistPath(plannedPath, '')),
    ),
    guardRetirements: retirements.filter((retirement) => ownsLocale(retirement.locale)),
  };
}

function assertManifestRetirementsDisjointFromPlan(
  retiredPaths: ReadonlyArray<string>,
  plannedPaths: ReadonlyArray<string>,
): void {
  if (retiredPaths.length === 0 || plannedPaths.length === 0) return;
  const planned = new Set(plannedPaths.map(normalizeLandingPath));
  const collisions = Array.from(new Set(
    retiredPaths
      .map(normalizeLandingPath)
      .filter((retiredPath) => planned.has(retiredPath)),
  ));
  if (collisions.length > 0) {
    throw new Error(
      `[related-search-clusters] ${collisions.length} cache manifest retirement path(s) collide with live cluster landings ` +
      `— the invalidated withdrawal would overwrite a page this build also emits (issue #8071):\n  ${collisions.join('\n  ')}`,
    );
  }
}

/**
 * The cache-HIT half of the same invariant (issue #7752).
 *
 * `computeCacheKey` hashes the DATA inputs, not this file, so a manifest
 * written by a build that predates `assertRetirementsDisjointFromPlan` is
 * still restorable by a build that has it. The signature it leaves is a
 * retired rel listed TWICE in `files`: the retirement loop pushes each rel
 * once and the slug is part of the path, so a second occurrence means a
 * non-retirement writer produced the same file — and the filter below, which
 * matches on the exact rel, would then drop a LIVE landing from the plan.
 *
 * A non-retired rel that merely SHARES a landing path with a retired one is
 * deliberately not flagged: that is the half-tagged pair of issue #7751, whose
 * documented behaviour is to re-plan the landing, not to fail the build.
 */
class RestoredRetirementCollisionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RestoredRetirementCollisionError';
  }
}

function assertNoRestoredRetirementCollision(
  files: ReadonlyArray<string>,
  retiredFiles: ReadonlyArray<string>,
): void {
  if (retiredFiles.length === 0) return;
  const retired = new Set(retiredFiles);
  const seen = new Set<string>();
  const collisions = new Set<string>();
  for (const rel of files) {
    if (!retired.has(rel)) continue;
    if (seen.has(rel)) collisions.add(landingPathFromDistRelative(rel));
    seen.add(rel);
  }
  if (collisions.size > 0) {
    const list = Array.from(collisions).sort();
    throw new RestoredRetirementCollisionError(
      `[related-search-clusters] restored manifest has ${list.length} landing path(s) that are BOTH a junk-doorway ` +
      `withdrawal and a live cluster page (issue #7752) — rebuild with a cache MISS to re-derive it:\n  ${list.join('\n  ')}`,
    );
  }
}

const JUNK_RETIREMENT_COPY: Record<Locale, { title: string; body: string; cta: string }> = {
  it: {
    title: 'Ricerca non più disponibile | Frontaliere Ticino',
    body: 'Questa ricerca salvata è stata ritirata perché troppo generica per restare una pagina a sé. Trovi tutte le ricerche attive di lavoro in Svizzera nell\u2019indice qui sotto.',
    cta: 'Vai all\u2019indice delle ricerche',
  },
  en: {
    title: 'Search no longer available | Frontaliere Ticino',
    body: 'This saved search has been withdrawn: the keyword was too generic to justify its own page. Every active job search is listed in the index below.',
    cta: 'Open the search index',
  },
  de: {
    title: 'Suche nicht mehr verfügbar | Frontaliere Ticino',
    body: 'Diese gespeicherte Suche wurde zurückgezogen: der Suchbegriff war zu allgemein für eine eigene Seite. Alle aktiven Jobsuchen stehen im Index unten.',
    cta: 'Zum Suchindex',
  },
  fr: {
    title: 'Recherche plus disponible | Frontaliere Ticino',
    body: 'Cette recherche enregistrée a été retirée : le mot-clé était trop générique pour justifier une page dédiée. Toutes les recherches actives figurent dans l\u2019index ci-dessous.',
    cta: 'Ouvrir l\u2019index des recherches',
  },
};

/**
 * The withdrawal document served at a retired junk doorway: 200,
 * `noindex,follow`, canonical + visible link to the locale's search hub.
 */
export function buildJunkRetirementHtml(locale: Locale): string {
  const hubPath = buildHubPath(locale, 1);
  const copy = JUNK_RETIREMENT_COPY[locale];
  return buildCanonicalBridgePage({
    canonicalUrl: `${BASE_URL}${hubPath}`,
    pathLabel: hubPath,
    title: copy.title,
    description: copy.body,
    body: copy.body,
    ctaLabel: copy.cta,
    lang: locale,
    noindex: true,
  });
}

/**
 * The dist-relative files ONE retired doorway path must produce.
 *
 * The withdrawal used to write only `<path>/index.html`. The doorway had been
 * published as a PAIR — the per-cluster loop below emits `<path>/index.html`
 * AND the flat `<path>.html` bridge that GitHub Pages serves for the no-slash
 * URL — so overwriting half of it left the other half serving the ORIGINAL
 * doorway bytes on every no-slash URL Google had indexed (issue #7751).
 *
 * `transformFlatRedirect` cannot repair that: the post-walk rewrites the flat
 * files PRESENT in `dist/`, it never creates one, so a build whose cluster
 * loop no longer emits the doorway leaves it nothing to rewrite.
 *
 * The bridge is built from the retirement HTML with the same helper the
 * post-walk uses, so it is byte-identical to what `transformFlatRedirect`
 * would produce from the same sibling and the coordinator's
 * `html === original` guard skips the rewrite — same contract as the
 * per-cluster and hub emit sites.
 *
 * Unlike the legacy per-canton mirrors, which emit `index.html` only on
 * purpose (a flat bridge per mirror would add hundreds of thousands of files
 * across ~52k clusters), retirements are bounded by the junk denylist and a
 * withdrawn doorway may have been indexed in either URL form — so every
 * retired path gets both halves.
 *
 * Returns `[]` for an empty path: `<stem>.html` with an empty stem is a
 * `.html` dotfile, which GitHub Pages serves for the DIRECTORY URL as
 * application/octet-stream, masking the real `index.html` (the same hazard
 * `transformFlatRedirect` guards with its leading-dot check).
 */
function normalizeJunkRetirementPath(retiredPath: string): string | null {
  if (typeof retiredPath !== 'string') return null;
  const raw = retiredPath.trim();
  // Retirement paths are URL paths, never absolute/protocol-relative URLs.
  if (/^[a-z][a-z\d+.-]*:/i.test(raw) || raw.startsWith('//')) return null;

  const stem = raw.replace(/^\/+/, '').replace(/\/+$/, '');
  // A dot-prefixed segment creates a hidden dist path, including the
  // `foo/.bar.html` case the flat bridge must never manufacture.
  if (stem === '' || !isSafeDistPath(stem)) return null;

  const normalized = `/${stem}/`.replace(/\/+/g, '/');
  // Keep the write inside the cluster URL namespace and use the same path
  // grammar as the publication-evidence parser. This rejects arbitrary
  // external data before it can become a second dist write.
  if (!clusterKeyFromAnyPath(normalized)) return null;
  return normalized.toLowerCase();
}

export function junkRetirementWrites(
  retiredPath: string,
  retirementHtml: string,
): { rel: string; html: string }[] {
  const normalizedPath = normalizeJunkRetirementPath(retiredPath);
  if (!normalizedPath) return [];
  const stem = normalizedPath.slice(1, -1);
  return [
    { rel: `${stem}/index.html`, html: retirementHtml },
    { rel: `${stem}.html`, html: buildFlatBridgeFromSibling(retirementHtml, `${BASE_URL}/${stem}/`) },
  ];
}

/**
 * Rebuild the withdrawal bytes for the retired files in a cache manifest.
 *
 * A valid manifest can outlive the candidate that originally caused a
 * withdrawal. When a restore is invalidated midway, those exact rels are the
 * only reliable record that the doorway was published and then retired. Keep
 * the list exact (an index-only, half-tagged historical pair must not create a
 * new flat file) while deriving each document through the same retirement
 * writer used by the normal emit path.
 */
export function retiredManifestWrites(
  retiredFiles: ReadonlyArray<string>,
): { rel: string; html: string }[] {
  const writes: { rel: string; html: string }[] = [];
  const seen = new Set<string>();
  const htmlByLocale = new Map<Locale, string>();
  for (const raw of Array.isArray(retiredFiles) ? retiredFiles : []) {
    if (typeof raw !== 'string') continue;
    const rel = raw.replaceAll('\\', '/');
    // Manifests are internal data, but a corrupt entry must never turn a
    // cache fallback into a write outside dist/.
    if (
      rel === ''
      || rel.startsWith('/')
      || rel.includes('\0')
      || rel !== path.posix.normalize(rel)
      || rel.split('/').includes('..')
      || !rel.endsWith('.html')
    ) continue;
    if (seen.has(rel)) continue;

    const landingPath = landingPathFromDistRelative(rel);
    const locale = localeOfDistPath(rel, '') as Locale;
    let html = htmlByLocale.get(locale);
    if (html === undefined) {
      html = buildJunkRetirementHtml(locale);
      htmlByLocale.set(locale, html);
    }
    const write = junkRetirementWrites(`${landingPath}/`, html).find((candidate) => candidate.rel === rel);
    if (!write) continue;
    seen.add(rel);
    writes.push(write);
  }
  return writes;
}

export function reapplyRetiredManifestFiles(
  distDir: string,
  retiredFiles: ReadonlyArray<string>,
): number {
  const writes = retiredManifestWrites(retiredFiles);
  const safeWrites = writes.filter((write) => {
    const landingPath = landingPathFromDistRelative(write.rel);
    const safeTargets = getSafeDistPageTargets(distDir, landingPath);
    if (!safeTargets) return false;
    const expectedPath = write.rel.endsWith('/index.html')
      ? safeTargets.indexPath
      : safeTargets.flatPath;
    const outputPath = path.resolve(distDir, write.rel);
    return Boolean(expectedPath)
      && path.resolve(expectedPath) === outputPath
      && !hasClaimedOrReservedPath(outputPath);
  });
  for (const write of safeWrites) {
    const outFile = path.resolve(distDir, write.rel);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, write.html, 'utf-8');
  }
  return safeWrites.length;
}

/**
 * Build a localized job-detail URL.
 *
 * Each job's canonical detail page is emitted by jobsSeoPagesPlugin under the
 * job's OWN canton (`/cerca-lavoro-zurigo/{slug}/` for a ZH job, etc — see
 * `buildCantonAwareSection` there). Linking via the legacy TI section made
 * every cross-canton card target an unroutable URL (router resolves to TI
 * canton, slug not in TI shard → "Annuncio non trovato"). Per-job canton
 * resolution mirrors the emit side.
 */
function jobLocalizedUrl(
  job: RawJob,
  locale: Locale,
  activeJobSitemapLocs: ReadonlySet<string> | null = null,
): string | null {
  const localizedSlug = String(job.slugByLocale?.[locale] ?? '').trim();
  const slug = localizedSlug || String(job.slug ?? '').trim();
  if (!slug) return null;
  const href = `${BASE_URL}${buildCanonicalJobDetailPath(locale, job, slug)}`;
  if (activeJobSitemapLocs !== null && !activeJobSitemapLocs.has(href)) return null;
  return href;
}

const FLOOR_FILL_JOBS_HEADING: Record<Locale, string> = {
  it: 'Altre offerte nello stesso settore',
  en: 'More jobs in the same sector',
  de: 'Weitere Stellen in derselben Branche',
  fr: 'Autres offres dans le même secteur',
};

export function buildRelatedSearchClusterFloorFillSection(
  locale: Locale,
  jobs: ReadonlyArray<RawJob>,
  activeJobSitemapLocs: ReadonlySet<string> | null = null,
): string {
  const items = jobs.flatMap((job) => {
    const link = floorFillJobLink(job, locale, activeJobSitemapLocs);
    if (!link) return [];
    const { href, title } = link;
    const meta = [String(job.company || '').trim(), String(job.location || '').trim()]
      .filter(Boolean)
      .join(' · ');
    return [`<li><a href="${esc(href.replace(BASE_URL, ''))}">${esc(title)}${meta ? ` — ${esc(meta)}` : ''}</a></li>`];
  });
  if (items.length === 0) return '';
  return `<section class="cluster-floor-fill-jobs"><h2>${esc(FLOOR_FILL_JOBS_HEADING[locale])}</h2><ul>${items.join('')}</ul></section>`;
}

function appendRelatedSearchClusterFloorFillSection(
  html: string,
  locale: Locale,
  jobs: ReadonlyArray<RawJob>,
  activeJobSitemapLocs: ReadonlySet<string> | null,
): string {
  const section = buildRelatedSearchClusterFloorFillSection(locale, jobs, activeJobSitemapLocs);
  if (!section) return html;
  const closeMain = html.lastIndexOf('</main>');
  if (closeMain >= 0) return `${html.slice(0, closeMain)}${section}${html.slice(closeMain)}`;
  return html.replace('</body>', `${section}</body>`);
}

// Locale-specific preposition used to join keyword + city ("Globus a
// Basel" / "Globus in Basel" / "Globus à Bâle"). `buildHeadline` used to
// hardcode the Italian "a" for every locale — grammatically wrong on the
// 3 non-IT locales (~240k pages). EN uses "in" (matches the existing
// EMPTY_TAGLINE "in ${city}" convention) over "at" — more natural for the
// "Work in Zürich" job-search phrasing than the more literal "at".
const HEADLINE_CITY_JOINER: Record<Locale, string> = {
  it: 'a',
  en: 'in',
  de: 'in',
  fr: 'à',
};

/** Build the page headline. Keeps under 44 chars where possible. */
function buildHeadline(keyword: string, city: string | null, locale: Locale): string {
  const kw = capitalize(keyword.trim());
  return city ? `${kw} ${HEADLINE_CITY_JOINER[locale]} ${city}` : kw;
}

/**
 * Cap the headline at `max` chars on a whitespace boundary, no ellipsis.
 *
 * `audit:title-length` (deploy-blocking ratchet) caps titles at
 * TITLE_MAX_CHARS=66. Long compound keywords (e.g.
 * "Addetto al commercio al dettaglio efz creare esperienze di acquisto")
 * push the headline past 80-100 chars, so `buildTitleWithBrand`'s
 * verbatim-pass-through path (per its no-`…` policy in titleSuffix.ts)
 * triggers the audit. We cut on the last whitespace boundary inside `max`
 * and drop the trailing word — no `…`, since titleSuffix policy explicitly
 * documents that mid-headline ellipsis collapses SERP CTR.
 *
 * The ladder itself is `truncateToClauseNonEmpty` (clauseTail.mjs), not an
 * inline copy: this function used to hand-roll it and had already drifted from
 * the shared one two ways (PR #5515 review) — it sliced at `max` rather than
 * `max + 1`, dropping a whole word when a space sat exactly at the budget, and
 * its peel could return `''` for a keyword made only of function words, which
 * `buildTitleWithBrand` below would turn into a bare brand title.
 */
export function capForTitle(headline: string, max: number): string {
  const safe = String(headline || '').trim();
  // Budget measured on the ESCAPED string, because that is the string that
  // ships: `buildSeoPageHtml` renders this title through `esc()` exactly once,
  // and both `audit-title-length.mjs` and the dist gate measure the raw HTML
  // source. Escaping is not length-preserving — `&` → `&amp;` costs +4 — so a
  // cluster keyword carrying a company name like "AI & Optimization" or a
  // quoted job title fits the raw budget and busts the emitted one.
  //
  // Measured, run 31891126686: 464 of the 477 over-cap cluster titles were
  // ≤66 chars DECODED. Every one of them was this arithmetic, not a headline
  // that needed shortening — the cap was simply counting a different string
  // from the one on disk. Same measurement the shared helpers already take:
  // `buildTitleWithBrand`/`composePlaceTitle` accept a `measureLength` for
  // exactly this, and eventsSeoPagesPlugin + liechtensteinBorderMunicipality
  // PagesPlugin already pass `(s) => esc(s).length`.
  if (escapeForBudget(safe).length <= max) return safe;

  // The two budgets are in different units — `truncateToClauseNonEmpty` cuts
  // on RAW code units, the cap is on ESCAPED ones — so the raw budget that
  // lands on the cap cannot be computed, only searched for.
  //
  // Binary search, and not the obvious "subtract the overflow and retry" loop,
  // because that loop is WRONG in both directions and the review caught it:
  //
  //  - vacuous where it matters most. `truncateToClauseNonEmpty(safe, b)` is a
  //    no-op while `b >= safe.length`, so a headline that is SHORT in raw and
  //    long in escaped — i.e. exactly the 464 offenders this function exists
  //    to fix, all ≤66 decoded — never got shortened at all: the overflow
  //    stayed constant and every pass returned the same over-cap string.
  //    Repro: `Addetto "customer care" e vendite assicurative a Lugano x`,
  //    raw 57, escaped 67, out escaped 67. Measured on a 20k fuzz: 1,5%
  //    of realistic headlines came out over cap.
  //  - and over-eager elsewhere: subtracting an ESCAPED overflow from a RAW
  //    budget overshoots when escapes are dense (a 100-char input collapsed
  //    to 4 chars), throwing away title real estate for nothing.
  //
  // `truncateToClauseNonEmpty` is monotone non-decreasing in its budget, so
  // the escaped length of its output is monotone too and the search is exact:
  // it returns the LONGEST clause-cut prefix that fits the emitted cap.
  let lo = 1;
  let hi = safe.length;
  let best = '';
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const candidate = truncateToClauseNonEmpty(safe, mid);
    if (escapeForBudget(candidate).length <= max) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  // NonEmpty, not truncateToClause: the result goes straight into
  // buildTitleWithBrand, so an empty string is a bare " | Frontaliere Ticino"
  // title tag, not an omitted field.
  //
  // `best === ''` means not even the first clause fits once escaped. Returned
  // verbatim on purpose: the module policy of titleSuffix.ts forbids a
  // mid-word cut in a <title> (collapses SERP CTR), so this is the
  // data-quality signal `audit:title-length` is meant to surface, not
  // something to paper over here.
  return best || truncateToClauseNonEmpty(safe, 1);
}

/** Forward-framed copy when matching jobs is empty — avoids "0 jobs found"
 *  CTR-killer in SERP snippets. Used by both meta description and H1 build. */
const EMPTY_TAGLINE: Record<Locale, (kw: string, city: string | null) => string> = {
  it: (kw, city) => city
    ? `Alert quotidiano per "${kw}" a ${city} — nuove offerte appena pubblicate.`
    : `Alert quotidiano per "${kw}" in Ticino — nuove offerte appena pubblicate.`,
  en: (kw, city) => city
    ? `Daily alert for "${kw}" in ${city} — get notified when new openings are posted.`
    : `Daily alert for "${kw}" in Ticino — get notified when new openings are posted.`,
  de: (kw, city) => city
    ? `Täglicher Alert für "${kw}" in ${city} — neue Inserate sofort sehen.`
    : `Täglicher Alert für "${kw}" im Tessin — neue Inserate sofort sehen.`,
  fr: (kw, city) => city
    ? `Alerte quotidienne pour "${kw}" à ${city} — soyez prévenu·e dès qu'une offre est publiée.`
    : `Alerte quotidienne pour "${kw}" au Tessin — soyez prévenu·e dès qu'une offre est publiée.`,
};

/**
 * Job-intent framing for the cluster `<title>` (issue 11198).
 *
 * The title used to be the bare headline — keyword + city, e.g.
 * "Fielmann a Genève | Frontaliere Ticino" or "Driver Truck | Frontaliere
 * Ticino" — so nothing in the SERP said the page lists JOBS. Every sibling job
 * template already carries that signal (`buildRoleHubTitle`,
 * `buildCityHubTitle`, `buildEmployerHubTitle`, the keyword landings in
 * jobsSeoPagesPlugin). Measured on the family 2026-09-20/10-04: CTR 7,44 %
 * against a 9,53 % curve target at position 10.
 *
 * No live count in the title on purpose: the H1 already carries it ("— 30
 * offerte aperte"), which keeps title ≠ H1 for `audit:h1-title-duplicates`.
 */
const TITLE_JOB_FRAMING: Record<Locale, (headline: string, hasCity: boolean) => string> = {
  it: (h, hasCity) => (hasCity ? `${h}: offerte di lavoro` : `${h}: offerte di lavoro in Svizzera`),
  en: (h, hasCity) => (hasCity ? `${h}: open jobs` : `${h}: jobs in Switzerland`),
  de: (h, hasCity) => (hasCity ? `${h}: offene Stellen` : `${h}: Jobs in der Schweiz`),
  fr: (h, hasCity) => (hasCity ? `${h} : offres d’emploi` : `${h} : offres d’emploi en Suisse`),
};

/**
 * A keyword that already names the job intent ("offerte lavoro Operatore",
 * "Stellen Pflege", "offres d'emploi …") keeps its bare headline: framing it
 * again would stack two job phrases in a 66-char budget.
 */
const KEYWORD_JOB_INTENT_RE = /(^|[^\p{L}])(lavor[oi]|offert[ae]|impieg[oh]i?|jobs?|stellen\w*|emplois?|offres?|careers?|karriere|vacanc\w*)(?=$|[^\p{L}])/iu;
const GERMAN_KEYWORD_JOB_INTENT_RE = /(^|[^\p{L}])stelle(?=$|[^\p{L}])/iu;

function keywordHasJobIntent(keyword: string, locale: Locale): boolean {
  return KEYWORD_JOB_INTENT_RE.test(keyword)
    || (locale === 'de' && GERMAN_KEYWORD_JOB_INTENT_RE.test(keyword));
}

/**
 * The cluster `<title>`, shared by the page render and the incremental
 * manifest so the two can never disagree. Ladder: job-framed headline (with
 * or without brand, via `buildTitleWithBrand`) when its ESCAPED length fits
 * `TITLE_MAX_CHARS`; otherwise the historical bare headline capped by
 * {@link capForTitle}.
 */
export function buildClusterTitle(keyword: string, city: string | null, locale: Locale): string {
  const measure = (s: string) => escapeForBudget(s).length;
  const headline = buildClusterHeadline(keyword, city, locale);
  if (isPublicTenderIntent(keyword, city, locale)) {
    return buildTitleWithBrand(
      truncateHeadlineToMeasuredBudget(
        capForTitle(headline, TITLE_MAX_CHARS),
        TITLE_MAX_CHARS,
        measure,
      ),
      undefined,
      TITLE_MAX_CHARS,
      measure,
    );
  }
  if (String(keyword || '').trim() && !keywordHasJobIntent(keyword, locale)) {
    // Suffix, not prefix: the title keeps starting with the same localized
    // headline as the H1 (tests/related-search-clusters-shell.test.ts).
    const framed = TITLE_JOB_FRAMING[locale](headline, Boolean(city));
    if (measure(framed) <= TITLE_MAX_CHARS) {
      return buildTitleWithBrand(framed, undefined, TITLE_MAX_CHARS, measure);
    }
  }
  return buildTitleWithBrand(
    truncateHeadlineToMeasuredBudget(
      capForTitle(headline, TITLE_MAX_CHARS),
      TITLE_MAX_CHARS,
      measure,
    ),
    undefined,
    TITLE_MAX_CHARS,
    measure,
  );
}

/**
 * Complete, job-specific sentences that bring a short cluster description up
 * to the SERP floor (issue 11198). Without them a ~70-110 char tagline reached
 * `clampMetaDescription`, which pads short copy with the evergreen SITE blurb
 * and stops wherever the budget runs out — production shipped "… Fielmann
 * Group. Scopri guide pratiche, dati aggiornati" and "… Explore practical
 * guides, current data and useful". Appended whole, in order, only while the
 * description is under {@link META_DESCRIPTION_MIN_CHARS}.
 */
const DESCRIPTION_CLOSINGS: Record<Locale, { apply: string; calculator: string; audience: string; minimum: string }> = {
  it: {
    apply: 'Candidatura diretta sul sito del datore di lavoro.',
    calculator: 'Calcola anche lo stipendio netto da frontaliere.',
    audience: 'Per frontalieri e residenti in Svizzera.',
    minimum: 'Esplora gli annunci.',
  },
  en: {
    apply: 'Apply directly on the employer’s website.',
    calculator: 'Estimate your cross-border net salary too.',
    audience: 'For cross-border commuters and Swiss residents.',
    minimum: 'Browse listings.',
  },
  de: {
    apply: 'Direkt beim Arbeitgeber bewerben.',
    calculator: 'Nettolohn für Grenzgänger gratis berechnen.',
    audience: 'Für Grenzgänger und Einwohner der Schweiz.',
    minimum: 'Stellen ansehen.',
  },
  fr: {
    apply: 'Postulez directement sur le site de l’employeur.',
    calculator: 'Calculez aussi votre salaire net de frontalier.',
    audience: 'Pour frontaliers et résidents en Suisse.',
    minimum: 'Voir les annonces.',
  },
};

/**
 * Build the meta description (120-150 chars), from whole parts only: the
 * tagline, then as many top employers as fit (2 → 1 → 0, never a name cut
 * mid-word — production shipped "Universitäre Psych…"), then whole closing
 * sentences until the {@link META_DESCRIPTION_MIN_CHARS} floor.
 */
export function buildClusterDescription(
  input: { keyword: string; city: string | null; jobCount: number; topCompanies: ReadonlyArray<string> },
  locale: Locale,
): string {
  if (isPublicTenderIntent(input.keyword, input.city, locale) && input.city) {
    const publicDescription = COPY[locale].publicTender.description(input.city, input.jobCount);
    return publicDescription.length > META_DESCRIPTION_MAX_CHARS
      ? truncateHeadline(publicDescription, META_DESCRIPTION_MAX_CHARS)
      : publicDescription;
  }
  const max = META_DESCRIPTION_MAX_CHARS;
  const tagline = input.jobCount === 0
    ? EMPTY_TAGLINE[locale](input.keyword, input.city)
    : COPY[locale].taglineSingular(input.jobCount, input.keyword, input.city);
  let out = tagline.trim();
  // A tagline alone over budget is a keyword-length data problem: cut it
  // word-aware with the shared helper, never mid-word.
  if (out.length > max) return truncateHeadline(out, max);

  const closings = DESCRIPTION_CLOSINGS[locale];
  // Keep enough room for at least the shortest complete closing sentence. A
  // tagline at 118–119 chars otherwise leaves every whole closing over the
  // 150-char cap, making the result violate the 120-char floor.
  const ordered = input.jobCount === 0
    ? [closings.calculator, closings.audience]
    : [closings.apply, closings.calculator, closings.audience];
  ordered.push(closings.minimum);

  const companies = input.topCompanies
    .map((c) => String(c || '').trim().replace(/\.+$/, ''))
    .filter(Boolean);

  for (let companyCount = Math.min(2, companies.length); companyCount >= 0; companyCount -= 1) {
    let candidate = out;
    if (companyCount > 0) {
      const withCompanies = `${candidate} ${companies.slice(0, companyCount).join(', ')}.`;
      if (withCompanies.length > max) continue;
      candidate = withCompanies;
    }

    // Keep complete, job-specific closings; drop employer names if they leave
    // too little room to reach the minimum without generic site padding.
    for (const sentence of ordered) {
      if (candidate.length >= META_DESCRIPTION_MIN_CHARS) break;
      const withClosing = `${candidate} ${sentence}`;
      if (withClosing.length <= max) candidate = withClosing;
    }
    if (candidate.length >= META_DESCRIPTION_MIN_CHARS) return candidate;
  }
  return out;
}

function buildDescription(ctx: ClusterContext, locale: Locale): string {
  return buildClusterDescription({
    keyword: ctx.keyword,
    city: ctx.city,
    jobCount: clusterMatchingJobCount(ctx),
    topCompanies: ctx.topCompanies,
  }, locale);
}

/**
 * Detect a high-level sector label from the keyword. Used to vary the FAQ
 * copy in `renderJobBoardCommuterContext` so 1,400 cluster pages don't all
 * surface the same "Are Italian qualifications recognised?" answer text.
 *
 * Returns null when no confident match — the helper falls back to a
 * locale-agnostic generic in that case.
 */
function detectSectorLabel(keyword: string, locale: Locale): string | null {
  const k = normalizeText(keyword);
  // Healthcare cluster (covers nurses, doctors, OSS, paramedics).
  if (/(nurs|inferm|oss|sanit|health|krank|gesund|sant|medic|doctor|arzt)/.test(k)) {
    return locale === 'it' ? 'sanità' : locale === 'en' ? 'healthcare' : locale === 'de' ? 'Gesundheitswesen' : 'santé';
  }
  // Tech / engineering cluster.
  if (/(tech|dev|engin|ingegn|sviluppo|software|data|IT|informatic|programm)/.test(k)) {
    return locale === 'it' ? 'tecnologia' : locale === 'en' ? 'technology' : locale === 'de' ? 'Technologie' : 'technologie';
  }
  // Banking / finance cluster.
  if (/(bank|financ|wealth|fiscal|conta|account|gestione patrimoni|finanz)/.test(k)) {
    return locale === 'it' ? 'banche e finanza' : locale === 'en' ? 'banking and finance' : locale === 'de' ? 'Banken und Finanzen' : 'banque et finance';
  }
  // Logistics / transport.
  if (/(autista|logistic|transport|driver|fahrer|chauffeur|magazz|warehouse)/.test(k)) {
    return locale === 'it' ? 'logistica e trasporti' : locale === 'en' ? 'logistics and transport' : locale === 'de' ? 'Logistik und Transport' : 'logistique et transport';
  }
  // Hospitality / restaurants.
  if (HOSPITALITY_CHEF_TITLE.test(k) || /(cuoc|cameri|hotel|ristor|gastro|restaur|kellner|serveur)/.test(k)) {
    return locale === 'it' ? 'ristorazione e ospitalità' : locale === 'en' ? 'hospitality' : locale === 'de' ? 'Gastronomie und Hotellerie' : 'restauration et hôtellerie';
  }
  // Construction / manual.
  if (/(muratore|builder|constru|bau|carpent|elettricista|electric|idraulic|plumb)/.test(k)) {
    return locale === 'it' ? 'edilizia' : locale === 'en' ? 'construction' : locale === 'de' ? 'Bauwesen' : 'bâtiment';
  }
  // Education.
  if (/(insegn|teach|docent|lehr|prof|education|formaz)/.test(k)) {
    return locale === 'it' ? 'istruzione' : locale === 'en' ? 'education' : locale === 'de' ? 'Bildung' : 'éducation';
  }
  return null;
}

/** Localised copy for the cluster page (search bar, chrome, fallbacks). */
interface ClusterChromeCopy {
  searchPlaceholder: string;
  /** "Searching for" pseudo-label inside the searchbar (visible cue). */
  searchingFor: string;
  /** Active-filter chip label prefix (e.g. "query:"). */
  filterChipPrefix: string;
  /** "Read more about this search" summary on the bottom <details>. */
  contextSummary: string;
  /** Region fallback when no city is detected (used for commuter copy). */
  regionFallback: string;
  /**
   * Region phrase appended to the H1 to differ from <title>. Only used on the
   * non-city (Switzerland-aggregate) clusters — canonical `/cerca-lavoro-
   * svizzera/…` whose job set is nation-wide — so it must read nation-wide
   * ("in Svizzera"), not "in Ticino", to match the cross-canton listings.
   */
  regionH1Suffix: string;
  /** Aria label for active filters group. */
  activeFiltersLabel: string;
  /** Visually-hidden label announcing the result count. */
  resultsCountLabel: (n: number) => string;
}

const CHROME_COPY: Record<Locale, ClusterChromeCopy> = {
  it: {
    searchPlaceholder: 'Cerca per ruolo, azienda o città…',
    searchingFor: 'Risultati per',
    filterChipPrefix: 'ricerca',
    contextSummary: 'Approfondimento: come funziona questa ricerca per i frontalieri',
    regionFallback: 'Ticino',
    regionH1Suffix: 'in Svizzera',
    activeFiltersLabel: 'Filtri attivi',
    resultsCountLabel: (n) => `${n} ${n === 1 ? 'offerta trovata' : 'offerte trovate'}`,
  },
  en: {
    searchPlaceholder: 'Search by role, company or city…',
    searchingFor: 'Results for',
    filterChipPrefix: 'search',
    contextSummary: 'More about this search for cross-border applicants',
    regionFallback: 'Ticino',
    regionH1Suffix: 'across Switzerland',
    activeFiltersLabel: 'Active filters',
    resultsCountLabel: (n) => `${n} ${n === 1 ? 'job found' : 'jobs found'}`,
  },
  de: {
    searchPlaceholder: 'Suche nach Rolle, Unternehmen oder Stadt…',
    searchingFor: 'Ergebnisse für',
    filterChipPrefix: 'Suche',
    contextSummary: 'Mehr zu dieser Suche für Grenzgänger',
    regionFallback: 'Tessin',
    regionH1Suffix: 'in der Schweiz',
    activeFiltersLabel: 'Aktive Filter',
    resultsCountLabel: (n) => `${n} ${n === 1 ? 'Stelle gefunden' : 'Stellen gefunden'}`,
  },
  fr: {
    searchPlaceholder: 'Recherche par poste, entreprise ou ville…',
    searchingFor: 'Résultats pour',
    filterChipPrefix: 'recherche',
    contextSummary: 'En savoir plus sur cette recherche pour les frontaliers',
    regionFallback: 'Tessin',
    regionH1Suffix: 'en Suisse',
    activeFiltersLabel: 'Filtres actifs',
    resultsCountLabel: (n) => `${n} ${n === 1 ? 'offre trouvée' : 'offres trouvées'}`,
  },
};

// Cluster page rendering deliberately does NOT emit a static searchbar
// replica, active-filter chip, or JobCard grid in the body. The SPA's
// JobBoard component renders all of those (and they actually function)
// on hydration via `parseSearchSlugFilter`. The previous static replicas
// looked interactive but were dead — UX regression. The static body now
// contains only crawler-facing prose; see `renderClusterPage` below.

/**
 * The cluster family's BreadcrumbList, as a JSON string.
 *
 * Shared by the full page ({@link buildJsonLd}) and the below-floor bridge
 * ({@link renderClusterBelowFloorBridge}). Both are 200-OK landings under
 * `/{section}/{prefix}-{slug}/` and both are held to the same contract by
 * `tests/seo/related-search-clusters-emitted.test.ts` ("every page emits
 * BreadcrumbList") — the bridge shipped without one, which is 53 of the 54
 * offenders on run 31891126686. One builder so the trail cannot drift between
 * the two shapes of the same URL.
 *
 * `leaf` is the page's OWN crumb, and the bridge deliberately passes none.
 * Below-floor bridges are noindex, whether their canonical points to another
 * relevant page or back to themselves when no equivalent city landing exists.
 * They therefore do not advertise themselves as indexed hierarchy nodes.
 * `tests/related-search-clusters-shell.test.ts` pins the wider invariant
 * ("a bridge never advertises its own URL"), and that invariant is why the
 * leaf is optional rather than always present.
 */
function buildClusterBreadcrumbLd(
  locale: Locale,
  leaf?: { name: string; url: string },
): string {
  const copy = COPY[locale];
  const sectionPath = `${LOCALE_PREFIX[locale]}/${getJobBoardSectionSlug(locale)}/`.replace(/\/+/g, '/');
  const itemListElement: Array<Record<string, unknown>> = [
    { '@type': 'ListItem', position: 1, name: copy.homeBreadcrumb, item: `${BASE_URL}/` },
    { '@type': 'ListItem', position: 2, name: copy.jobsBreadcrumb, item: `${BASE_URL}${sectionPath}` },
  ];
  if (leaf) {
    itemListElement.push({ '@type': 'ListItem', position: 3, name: leaf.name, item: leaf.url });
  }
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement,
  });
}

/** Build all JSON-LD scripts for a cluster page. */
function buildJsonLd(opts: {
  ctx: ClusterContext;
  canonicalUrl: string;
  enriched: EnrichedEntry | undefined;
  locale: Locale;
  commuterLocation: string;
  sectorLabel: string | null;
  stripSeoProse: boolean;
}): string[] {
  const {
    ctx,
    canonicalUrl,
    enriched,
    locale,
    commuterLocation,
    sectorLabel,
    stripSeoProse,
  } = opts;
  const publicTenderIntent = isPublicTenderIntent(ctx.keyword, ctx.city, locale);
  const headline = buildClusterHeadline(ctx.keyword, ctx.city, locale);

  // ItemList JSON-LD intentionally NOT emitted: the static body no longer
  // visibly lists the jobs (the SPA renders them via JobBoard hydration),
  // and Google's structured-data policy requires structured data to match
  // visible content. Job listings are still surfaced via the SPA-rendered
  // JobCard grid, which Google indexes after JS execution.
  const out = [buildClusterBreadcrumbLd(locale, { name: headline, url: canonicalUrl })];

  // Single combined FAQPage: GSC reports "Campo duplicato 'FAQPage'" when
  // two separate FAQPage JSON-LD blocks appear on the same page. Merge the
  // AI-enriched Q&A (when present) with the commuter-context Q&A into one
  // FAQPage `mainEntity` array so all entries surface to Google's FAQ
  // rich result without tripping the duplicate gate.
  const aiFaqItems = (enriched?.faqs ?? [])
    .filter((f) => f.q && f.q.trim() && f.a && f.a.trim())
    .map((f) => ({
      '@type': 'Question' as const,
      name: f.q.trim(),
      acceptedAnswer: { '@type': 'Answer' as const, text: f.a.trim() },
    }));
  const commuterFaqItems = buildJobBoardCommuterFaqItems({
    locale: locale as 'it' | 'en' | 'de' | 'fr',
    location: commuterLocation,
    sectorOrType: sectorLabel,
  });
  // When the stripped body is selected, the commuter-context block in the
  // <body> is dropped — so its FAQPage JSON-LD must go too (otherwise
  // Google reports "Field 'mainEntity' references missing content" for
  // questions whose visible answers no longer exist on the page). The AI
  // FAQ JSON-LD goes for the same reason (its visible <details> is
  // dropped). Net per cluster: -~1.5 KB raw JSON-LD on top of the
  // ~5 KB raw HTML strip, for ~6.5 KB raw total = ~150 MB gzip on the
  // github-pages artifact across the 102,827-page cluster surface.
  const faqMainEntity = stripSeoProse || publicTenderIntent
    ? []
    : [...aiFaqItems, ...commuterFaqItems];
  if (faqMainEntity.length > 0) {
    out.push(JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      inLanguage: locale,
      mainEntity: faqMainEntity,
    }));
  }

  return out;
}

function renderHreflang(
  hreflang: ReadonlyArray<{ locale: Locale; url: string }>,
  _fallbackUrl: string,
): string {
  // The all-or-nothing rule (4 locales + x-default, or nothing at all) now
  // lives in ONE place — shared/localeAlternateBlock.ts — because
  // jobsSeoPagesPlugin's three search-landing emitters need the identical
  // rule and a second literal copy is exactly the drift AGENTS.md #6
  // forbids. The alternates come from the source-backed family map, which
  // contains only self-canonical, sitemap-eligible contexts.
  const byLocale = new Map(hreflang.map((h) => [h.locale as string, h.url]));
  return buildLocaleAlternateBlock({
    eligibleLocales: byLocale.keys(),
    hrefFor: (locale) => byLocale.get(locale)!,
    indent: '    ',
  });
}

/**
 * Legacy cluster mirrors canonicalize to the aggregate locale page. Keep the
 * hreflang cluster on those canonical pages by removing alternate links from
 * the mirror copy while preserving its canonical and page content.
 */
export function stripHreflangForClusterMirror(html: string): string {
  const headEnd = html.indexOf('</head>');
  if (headEnd < 0) {
    throw new Error('Cannot prepare a cluster mirror without a closing </head> tag');
  }

  const head = html.slice(0, headEnd);
  return `${head.replace(CLUSTER_MIRROR_HREFLANG_LINK_RX, '')}${html.slice(headEnd)}`;
}

// Memoize renderJobBoardCommuterContext: pure function, ~52k calls per build
// across only ~560 unique (locale, location, sectorOrType, omitCommute) inputs.
// Cleared at the top of closeBundle so it can't leak across builds in dev/tests.
const commuterCtxCache = new Map<string, string>();
function memoCommuterCtx(opts: JobBoardCommuterContextOpts): string {
  const k = `${opts.locale}::${opts.location}::${opts.sectorOrType ?? '_'}::${opts.omitCommute ? '1' : '0'}`;
  let cached = commuterCtxCache.get(k);
  if (cached === undefined) {
    cached = renderJobBoardCommuterContext(opts);
    commuterCtxCache.set(k, cached);
  }
  return cached;
}

/**
 * Render a single cluster page.
 *
 * Exported so `build-plugins/relatedSearchClustersRenderWorker.mjs` can
 * invoke this function from a worker_threads child via tsx dynamic
 * import. The worker reconstructs a slim ClusterContext from chunkContexts
 * — see worker file for the contract. Byte-identicality requires that
 * the SAME function runs in both modes; do not fork the worker render
 * logic, always extend through this entry point.
 */
export function renderClusterPage(inputs: PageInputs): PageOutput {
  const { ctx, enriched, hreflang, related, distDir, activeJobSitemapLocs = null } = inputs;
  const { candidate } = ctx;
  const locale = candidate.locale;
  const copy = COPY[locale];
  const chrome = CHROME_COPY[locale];
  const publicTenderIntent = isPublicTenderIntent(ctx.keyword, ctx.city, locale);
  const publicTenderCity = ctx.city ?? '';

  const urlPath = buildClusterPath(locale, candidate.slug, ctx.cantonGroup);
  const canonicalUrl = `${BASE_URL}${urlPath}`;

  // Issue #4303 item 4: below MIN_JOBS_FOR_INDEXABLE_CLUSTER, consolidate
  // into the Svizzera hub instead of emitting yet another thin
  // near-duplicate `index,follow` page. Short-circuits before the rest of
  // the rich-content build below — see MIN_JOBS_FOR_INDEXABLE_CLUSTER
  // docstring for why this is distinct from MIN_MATCHING_JOBS=0.
  //
  // Exempt only substantive AI-enriched clusters from the floor: a past
  // reviewer explicitly rejected suppressing n=0 clusters that carry unique
  // AI-authored content, but the exemption must still clear the shared
  // MIN_INDEXABLE_WORDS floor or it would turn a short intro into an
  // indexability bypass. Only 6,538 of 349,579 unique cluster slugs have an
  // enriched entry (data/related-search-enriched.json), so this remains narrow
  // and does not blunt consolidation for generic clusters.
  if (!hasSelfCanonicalClusterUrl(ctx, enriched)) {
    return renderClusterBelowFloorBridge(
      locale,
      urlPath,
      canonicalUrl,
      ctx.keyword,
      hreflang,
      publicTenderIntent
        ? { city: publicTenderCity, matchingJobCount: clusterMatchingJobCount(ctx) }
        : undefined,
      ctx.matchingJobs.flatMap((job) => {
        const url = jobLocalizedUrl(job, locale, activeJobSitemapLocs);
        const title = String(job.titleByLocale?.[locale] ?? job.title ?? '').trim();
        return url && title
          ? [{ url, label: [title, job.company, job.location].filter(Boolean).join(' · ') }]
          : [];
      }),
    );
  }

  const headline = buildClusterHeadline(ctx.keyword, ctx.city, locale);
  const description = buildDescription(ctx, locale);

  // Resolve the location used by the commuter-context helper. When the
  // cluster has a city, use it directly (the helper recognises Lugano,
  // Mendrisio, Chiasso, Bellinzona, Locarno, Stabio and surfaces TILO/
  // crossing data). Otherwise fall back to the regional name and pass
  // omitCommute to skip the city-specific table.
  const commuterLocation = ctx.city || chrome.regionFallback;
  const sectorLabel = detectSectorLabel(ctx.keyword, locale);

  const hreflangHtml = renderHreflang(hreflang, canonicalUrl);

  // ── Strategy: SPA renders the interactive UI for users; static page
  // emits ONLY crawler-facing prose (collapsed `<details>`) below `#root`.
  // The wrapper class `cluster-seo-prose` is intentionally NOT
  // `seo-static-content` — that lets the SPA's lite-shell detector miss
  // the marker and hydrate `#root` with its full JobBoard search-query UI
  // (working searchbar + filter chips + JobCard grid + pagination from
  // `parseSearchSlugFilter`). User sees a fully-functional search-results
  // view; crawlers index the prose section that lives below `#root`.

  // H1 must differ from <title> (audit:h1-title-duplicates is zero-tolerance).
  // Append a city/region suffix + count so the H1 (e.g. "Data Center
  // Technician — 12 offerte aperte in Ticino") never matches the title
  // (which is just the headline + brand) under the audit's case+whitespace-
  // insensitive comparison.
  //
  // n=0 path: drop the count, append a forward-framed cue ("alert
  // quotidiano") instead of "0 offerte" — same goal (differ from title)
  // without the negative-signal in serp/static-body H1.
  const regionPart = ctx.city ? '' : ` ${chrome.regionH1Suffix}`;
  const headlineH1 = publicTenderIntent
    ? copy.publicTender.h1(publicTenderCity, clusterMatchingJobCount(ctx))
    : clusterMatchingJobCount(ctx) === 0
      ? `${headline}${regionPart} — ${copy.alertCta}`
      : `${headline} — ${copy.openCount(clusterMatchingJobCount(ctx))}${regionPart}`;

  // Top companies / cities for the search-query intro paragraph (used by
  // `renderSearchQueryIntro` to vary opening framing per page).
  const topCities = Array.from(
    new Set(
      ctx.matchingJobs
        .map((j) => (j.location || '').trim())
        .filter((l) => l.length > 0),
    ),
  ).slice(0, 5);

  // ── BOTTOM: SEO prose block (collapsed by default on mobile) ─────
  // Source-order placement: AFTER the job grid + CTA so mobile users
  // see meaty content first (CLAUDE.md non-negotiable rule #14). The
  // <details> wraps both the AI intro (when present) / search-query
  // template and the commuter-context block — combined ~5-7 KB of
  // unique prose per page (varies by query/city/sector hash so 1,400
  // pages don't share boilerplate).
  const salaryIntent = hasSalaryIntent(ctx.keyword);
  const salaryMedian = salaryIntent ? searchSalaryMedian(ctx.matchingJobs.map((job) => ({
    salaryMin: Number(job.salaryMin), salaryMax: Number(job.salaryMax), salarySource: job.salarySource, currency: job.currency,
  }))) : 0;
  const salaryAnswerHtml = salaryIntent
    ? `<p>${esc(buildSalaryAnswer(locale, salaryMedian > 0 ? `CHF ${salaryMedian.toLocaleString('de-CH')}` : ''))}</p>` : '';
  const aiIntroHtml = publicTenderIntent
    ? `<p class="s-XHYGOJ">${esc(copy.publicTender.intro(publicTenderCity, clusterMatchingJobCount(ctx)))} <a href="${CONCORSI_TI_PORTAL_URL}">${esc(copy.publicTender.portalLabel)}</a> · <a href="${publicCompetitionsLink(locale as Locale).href}">${esc(publicCompetitionsLink(locale as Locale).label)}</a></p>`
    : !salaryIntent && enriched?.intro
      ? `<p class="s-XHYGOJ">${esc(enriched.intro)}</p>`
      : renderSearchQueryIntro(
        locale as 'it' | 'en' | 'de' | 'fr',
        ctx.keyword,
        clusterMatchingJobCount(ctx),
        ctx.topCompanies,
        topCities,
        // City clusters are TI cities (Lugano, Mendrisio, …) → keep "in Ticino";
        // non-city clusters are the Switzerland-aggregate canonical → "in Svizzera".
        ctx.city ? 'ticino' : 'svizzera',
      );

  // AI-enriched FAQ block (when available). Rendered as <dl> for clarity;
  // FAQPage JSON-LD for these is emitted as part of the merged FAQPage in
  // `buildJsonLd` (combined with the commuter-context FAQ entries to avoid
  // the GSC duplicate-FAQPage warning).
  const renderableAiFaqs = publicTenderIntent
    ? []
    : (enriched?.faqs ?? []).filter((q) => q.q && q.q.trim() && q.a && q.a.trim());
  const aiFaqHtml = renderableAiFaqs.length > 0
    ? `<section class="s-Va7_33">
        <h3 class="s-BlnHQi">${esc(copy.faqSummary)}</h3>
        ${renderableAiFaqs.map((q) =>
          `<details class="s-YlAYKz"><summary class="s-Jrv0AS">${esc(q.q)}</summary><p class="s-bOIp6r">${esc(q.a)}</p></details>`,
        ).join('')}
      </section>`
    : '';

  // Commuter-context prose: 5-7 KB methodology + city-specific commute
  // table + salary breakdown + scenario callout + 4-FAQ + cross-links.
  const commuterContextHtml = publicTenderIntent
    ? ''
    : memoCommuterCtx({
        locale: locale as 'it' | 'en' | 'de' | 'fr',
        location: commuterLocation,
        sectorOrType: sectorLabel,
        omitCommute: !ctx.city,
      });

  // Related-search cross-links (same-city, different-keyword) — kept at
  // the bottom of the prose block for crawlability and to avoid pushing
  // editorial filler above the fold.
  const relatedHtml = related.length > 0
    ? `<nav aria-label="${esc(copy.relatedHeading)}" class="rsc-related s-i-dyT1">
        <h3 class="s-yj2sXC">${esc(copy.relatedHeading)}</h3>
        <ul class="s-tQuvrl">${related.map((r) => `<li><a class="s-cpill" href="${esc(r.url)}">${esc(r.keyword)}</a></li>`).join('')}</ul>
      </nav>`
    : '';

  // STRIP_CLUSTER_SEO_PROSE (default ON): drop the heaviest, fully-
  // generic chunks — the visible AI <details> 4-FAQ block and the
  // commuter-context section (crawler methodology + Permesso G explainer
  // + tax formula + esempio + 4 duplicate <details> FAQ + tools links).
  // Together they're ~5-6 KB raw per cluster page; across the ~102,827
  // pages this surface emits, that's ~150 MB gzip on the github-pages
  // artifact. The cluster-specific AI intro (mentions real employers /
  // keyword / city) and Ricerche correlate cross-link nav are KEPT — they
  // are the only parts that meaningfully differentiate one cluster page
  // from another. EJP_STRIPPED_MARKER lets audit:text-html-ratio skip
  // these pages (its ratio is by-design low when we drop the prose).
  //
  // Boilerplate `paddingHtml` (a ~60-word "open the salary calculator" CTA
  // paragraph hard-coded in Italian, emitted alongside the strip on EVERY
  // cluster page regardless of locale) is dropped entirely — per user
  // review the IT-only text on EN/DE/FR pages was both a wire-bloat
  // (~250 B × 180k pages × 4 locales = ~45 MB) and a "mixed-language
  // content" SEO smell. The stripped shell is retained only while it clears
  // the shared 50-word floor. Sparse indexable clusters keep the existing
  // localized commuter/query prose instead of shipping a thin body; this
  // bounds the heavier payload to pages that need it and keeps the producer's
  // output aligned with validate:content-quality.
  const strippedSeoContextBlock = `${EJP_STRIPPED_MARKER}<details class="cluster-seo-context s-mxdIN0">
    <summary class="s-1yn7b_">${esc(chrome.contextSummary)}</summary>
    <div class="s-yZU6bn">
      <section class="s-p_RJwm">
        ${aiIntroHtml}
      </section>
      ${relatedHtml}
    </div>
  </details>`;
  const fullSeoContextBlock = `<details class="cluster-seo-context s-mxdIN0">
    <summary class="s-1yn7b_">${esc(chrome.contextSummary)}</summary>
    <div class="s-yZU6bn">
      <section class="s-p_RJwm">
        ${aiIntroHtml}
      </section>
      ${aiFaqHtml}
      ${commuterContextHtml}
      ${relatedHtml}
    </div>
  </details>`;

  // ── Body ────────────────────────────────────────────────────────
  // Visible PRE-hydration, hidden at hydration. The SPA's hydrated JobBoard
  // renders all visible chrome for users (sub-nav, breadcrumb, search-query
  // header, JobCard grid, footer) inside `#root`; until those chunks arrive
  // this static body (H1 + job links + prose) is the ONLY paintable content
  // on the page, so it renders in normal flow — the former clip-rect
  // recipe (#1249) blanked these landings until SPA paint (FCP ~4s desktop).
  // App.tsx's pre-paint useLayoutEffect flips `main.cluster-seo-prose` to
  // display:none on hydration, so it never duplicates the JobBoard.
  // No `hubChrome` is passed below either, so the
  // sub-nav strip we previously emitted as a static sibling is gone.
  // SEO content stays in DOM (Googlebot indexes it with the same weight
  // as standard `<details>` accordion content per Search Central docs).
  // Job list is always emitted
  // so the static HTML carries cross-canton job references even when the
  // SPA's canton-scoped grid would render zero — mirrors the SPA's Tier 3
  // cross-canton fallback at the build layer. Each link points to the job's
  // OWN canton-aware detail URL (see `jobLocalizedUrl`) so we never link a
  // BL job into a TI section path that the router can't resolve.
  // Body anchors use a SITE-RELATIVE href (starts with `/`). Browser resolves
  // relative to the current document URL → same destination as the absolute
  // form. Spec-required absolute URLs (canonical, OG, JSON-LD @id, hreflang)
  // are emitted elsewhere by `buildSeoPageHtml` and remain absolute.
  // Trimming `https://frontaliereticino.ch` (28 B) × ~30 jobs/page × 180k
  // pages ≈ ~150 MB on the dist artifact.
  const jobLinks = clusterMatchingJobCount(ctx) > 0
    ? ctx.matchingJobs.flatMap((job) => {
        const href = jobLocalizedUrl(job, locale, activeJobSitemapLocs);
        if (!href) return [];
        const jobTitle = sanitizeJobTitleForDisplay(localizedJobDisplayTitle(job, locale).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
        const company = String(job.company || '').trim();
        const loc = String(job.location || '').trim();
        const meta = [company, loc].filter(Boolean).join(' · ');
        return [`<li><a href="${esc(href.replace(BASE_URL, ''))}">${esc(jobTitle)}${meta ? ` — ${esc(meta)}` : ''}</a></li>`];
      })
    : [];
  const jobLinksHtml = jobLinks.length > 0
    ? `<ul class="cluster-seo-jobs">${jobLinks.join('')}</ul>`
    : '';
  const calculatorCtaHtml = publicTenderIntent
    ? ''
    : `<p><a href="${CALC_HREF[locale]}">${esc(copy.ctaCalculator)}</a></p>`;

  // The `.related-search-cluster` class in `public/assets/seo-static.css`
  // carries the visible-pre-hydration layout (max-width, padding, job-list
  // styling). Keeping it class-based (not inline `style=`) saves
  // ~132 B × 180k cluster pages = ~24 MB on the dist artifact. The class
  // is loaded by the shared `seoStaticCssLink` that every cluster page
  // already imports — no extra request.
  const renderBodyContent = (seoContextBlock: string): string => `<div class="related-search-cluster">
    <h1>${esc(headlineH1)}</h1>
    ${salaryAnswerHtml}
    ${calculatorCtaHtml}
    ${jobLinksHtml}
    ${seoContextBlock}
  `;
  const strippedBodyContentHtml = renderBodyContent(strippedSeoContextBlock);
  const useStrippedSeoProse = STRIP_CLUSTER_SEO_PROSE
    && countHtmlBodyWords(strippedBodyContentHtml) >= MIN_INDEXABLE_WORDS;
  const bodyContentHtml = useStrippedSeoProse
    ? strippedBodyContentHtml
    : renderBodyContent(fullSeoContextBlock);

  // Keep FAQ structured data aligned with the prose actually present in the
  // body. Sparse pages fall back to the full context above, so their existing
  // commuter/AI FAQ markup is visible again and can be represented honestly.
  const jsonLdScripts = buildJsonLd({
    ctx,
    canonicalUrl,
    enriched,
    locale,
    commuterLocation,
    sectorLabel,
    stripSeoProse: useStrippedSeoProse,
  });
  // The live AdSense audit classifies pages below ADSENSE_THIN_WORDS as thin.
  // Do not add the manual multiplex slot to that class: Auto Ads still load
  // through the shared page shell, while the static slot is the policy failure
  // reproduced by issue #9244 on short, enriched cluster pages.
  const bodyHtml = `${bodyContentHtml}
    ${endOfContentMultiplexHtml({ indexable: countHtmlBodyWords(bodyContentHtml) >= ADSENSE_THIN_WORDS, contentHtml: bodyContentHtml })}
  </div>`;

  // Job-framed when it fits, otherwise the bare headline capped at source
  // (long compound keywords such as "addetto al commercio al dettaglio efz
  // creare esperienze di acquisto"): see buildClusterTitle / capForTitle.
  // The incremental manifest calls the same helper.
  const title = buildClusterTitle(ctx.keyword, ctx.city, locale);

  // Hand the SPA the job set this build just computed, so hydration STOPS
  // recomputing a smaller one. The two sides read different corpora — this
  // plugin's haystack includes the job description, JobBoard's slim index
  // deliberately does not — so the client can only ever find a subset of what
  // is printed above. Measured on
  // /cerca-lavoro-svizzera/ricerca-offerte-lavoro-assistente-psicologo/: 30
  // jobs here, 6 surviving the SPA matcher, and the losses are on-intent
  // ("Psicologo-psicoterapeuta in Psicologia"). See services/clusterSearchSeed.ts
  // for the full derivation and for why the field set is trimmed rather than
  // reusing SLIM_INDEX_FIELDS.
  //
  // `q` is derived with parseSearchSlugFilter — the SAME function JobBoard uses
  // to prefill its search box from the slug — so the two agree by construction
  // and the SPA can tell "still the page's own query" from "the user typed".
  // In the head, not in bodyHtml: that <main> is moved into #root and replaced
  // by React at hydration, and the seed must be readable before that.
  const seedQuery = parseSearchSlugFilter(candidate.slug) ?? '';
  const seedScript = clusterMatchingJobCount(ctx) > 0 && seedQuery
    ? `<script>window.${CLUSTER_SEARCH_SEED_GLOBAL}=${inlineScriptJson(
        buildClusterSearchSeed(urlPath, seedQuery, ctx.matchingJobs as unknown as ReadonlyArray<Record<string, unknown>>, locale),
      )};</script>`
    : '';

  const html = buildSeoPageHtml({
    locale,
    title,
    description,
    canonicalUrl,
    robots: 'index,follow',
    ogType: 'website',
    ogLocale: OG_LOCALE[locale],
    hreflangHtml,
    jsonLdScripts,
    extraHeadHtml: seedScript,
    bodyHtml,
    distDir,
    // No hubChrome: the SPA renders its own sub-nav inside `#root`. A
    // duplicate static sub-nav would render visually below the footer.
    // Opt OUT of `seo-static-content` lite-shell trigger so the SPA
    // hydrates `#root` and renders the working JobBoard search-query UI
    // (parseSearchSlugFilter populates the searchbar, JobBoard renders
    // results, filters work). The static `<main>` below is crawler-only
    // and screen-reader-only via the off-screen wrapper above.
    seoMainClass: 'cluster-seo-prose',
  });

  return { urlPath, html, loc: canonicalUrl };
}

// ── Hub index pages ─────────────────────────────────────────────────────

interface HubItem {
  keyword: string;
  city: string | null;
  /** Absolute URL — used in JSON-LD where Schema.org / Google expect absolute. */
  url: string;
  /** Site-relative path — used in body <a href> to keep HTML lean (browsers resolve against <link rel="canonical">). */
  path: string;
  slug: string;
}

interface HubPageInput {
  locale: Locale;
  items: ReadonlyArray<HubItem>;
  page: number;
  totalPages: number;
  distDir: string;
  dateStamp: string;
}

function groupByCity(items: ReadonlyArray<HubItem>): { byCity: Map<string, HubItem[]>; uncategorized: HubItem[] } {
  const byCity = new Map<string, HubItem[]>();
  const uncategorized: HubItem[] = [];
  for (const it of items) {
    if (it.city) {
      const arr = byCity.get(it.city) ?? [];
      arr.push(it);
      byCity.set(it.city, arr);
    } else {
      uncategorized.push(it);
    }
  }
  return { byCity, uncategorized };
}

/** Render a full page navigator (every page-N is linked — BFS depth gate). */
function renderPageNavigator(locale: Locale, totalPages: number, currentPage: number): string {
  if (totalPages <= 1) return '';
  const copy = COPY[locale];
  const links: string[] = [];
  for (let p = 1; p <= totalPages; p++) {
    const url = buildHubPath(locale, p);
    if (p === currentPage) {
      links.push(`<span class="s-v7bb9T">${p}</span>`);
    } else {
      links.push(`<a class="s-cpag" href="${esc(url)}">${p}</a>`);
    }
  }
  return `<nav class="s-SU718R" aria-label="${esc(copy.pageNavigatorLabel)}">${links.join('')}</nav>`;
}

function renderHubRootHreflang(): string {
  const lines = SUPPORTED_LOCALES.map((alt) =>
    `    <link rel="alternate" hreflang="${alt}" href="${BASE_URL}${buildHubPath(alt, 1)}">`,
  );
  lines.push(`    <link rel="alternate" hreflang="x-default" href="${BASE_URL}${buildHubPath('it', 1)}">`);
  return lines.join('\n');
}

/**
 * Searches in the order the index lists them: the pages in the sitemap first,
 * because page 1 is the only advertised one and used to list 9 of them among
 * 200 links. Of the others, a label without a meaning («Essi», «Sito») is not
 * linked; its page stays as it is.
 */
export function listedSearches<T extends { url: string; keyword: string }>(items: readonly T[], indexable: ReadonlySet<string>): T[] {
  return [
    ...items.filter((item) => indexable.has(item.url)),
    ...items.filter((item) => !indexable.has(item.url) && !isEmptySearchLabel(item.keyword, isKnownCityHubSlug)),
  ];
}

/**
 * The searches of every index page. `published` counts them before
 * {@link listedSearches} leaves some out: the number of pages follows it, so a
 * page that already has an address never disappears because of a label.
 */
export function hubIndexPages<T>(items: readonly T[], published: number): T[][] {
  const pages = Math.max(1, Math.ceil(published / HUB_PAGE_SIZE));
  const start = (page: number): number => Math.floor((page * items.length) / pages);
  return Array.from({ length: pages }, (_, page) => items.slice(start(page), start(page + 1)));
}

export function renderHubPage(input: HubPageInput): { urlPath: string; html: string; loc: string } {
  const { locale, items, page, totalPages, distDir, dateStamp } = input;
  const copy = COPY[locale];
  const urlPath = buildHubPath(locale, page);
  const canonicalUrl = `${BASE_URL}${urlPath}`;

  const { byCity, uncategorized } = groupByCity(items);
  const sortedCities = Array.from(byCity.keys()).sort((a, b) => a.localeCompare(b, locale));

  const cityBlocks = sortedCities.map((city) => {
    const list = (byCity.get(city) || []).sort((a, b) => a.keyword.localeCompare(b.keyword, locale));
    return `<section class="s-USY9TF">
      <h3 class="s-vZUVtO">${esc(city)}</h3>
      <ul class="s-MwMbiH">${list.map((it) => `<li><a class="s-la" href="${esc(it.path)}">${esc(capitalize(it.keyword))}</a></li>`).join('')}</ul>
    </section>`;
  }).join('');

  const sortedUncat = [...uncategorized].sort((a, b) => a.keyword.localeCompare(b.keyword, locale));
  const uncatBlock = sortedUncat.length > 0
    ? `<section class="s-USY9TF">
        <h3 class="s-vZUVtO">${esc(copy.alphabeticalLabel)}</h3>
        <ul class="s-MwMbiH">${sortedUncat.map((it) => `<li><a class="s-la" href="${esc(it.path)}">${esc(capitalize(it.keyword))}</a></li>`).join('')}</ul>
      </section>`
    : '';

  const navigator = renderPageNavigator(locale, totalPages, page);
  const sectionPath = `${LOCALE_PREFIX[locale]}/${getJobBoardSectionSlug(locale)}/`.replace(/\/+/g, '/');
  const sectionUrl = `${BASE_URL}${sectionPath}`;

  const collectionLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: copy.hubTitle,
    url: canonicalUrl,
    description: copy.hubDescription,
    inLanguage: locale,
    // Rebuilding the same collection does not establish a content update.
    mainEntity: {
      '@type': 'ItemList',
      // numberOfItems reports the full list size; itemListElement is a sample.
      // Schema.org permits sampling — `numberOfItems > itemListElement.length`
      // — and Google treats the array as representative. Capped at 30 (was 100)
      // to shrink emitted HTML by ~10 KB per page, lifting the text/html ratio
      // above the 10 % audit floor without dropping any visible body content.
      numberOfItems: items.length,
      itemListElement: items.slice(0, 30).map((it, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name: capitalize(it.keyword),
        url: it.url,
      })),
    },
  });
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: copy.homeBreadcrumb, item: `${BASE_URL}/` },
      { '@type': 'ListItem', position: 2, name: copy.jobsBreadcrumb, item: sectionUrl },
      { '@type': 'ListItem', position: 3, name: copy.searchBreadcrumb, item: canonicalUrl },
    ],
  });

  const hubBodyContentHtml = `<article class="s-haN35X">
    <nav class="s-bcr">
      <a href="/" class="s-bcl">${esc(copy.homeBreadcrumb)}</a>
      <span> / </span>
      <a href="${esc(sectionUrl)}" class="s-bcl">${esc(copy.jobsBreadcrumb)}</a>
      <span> / </span>
      <span>${esc(copy.searchBreadcrumb)}</span>
    </nav>
    <header class="s-S1RSUf">
      <h1 class="s-JvjD5-">${esc(copy.hubH1)}${page > 1 ? ` — ${copy.pageNavigatorLabel} ${page}` : ''}</h1>
      <p class="lede s-zd3YWl">${esc(copy.hubIntro(items.length))}</p>
      <p class="s-Znu67P">${esc(dateStamp)}</p>
    </header>
    ${sortedCities.length > 0 ? `<section class="s-h0CoDf"><h2 class="s-sOn5-B">${esc(copy.citySectionLabel)}</h2>${cityBlocks}</section>` : ''}
    ${uncatBlock}
    ${navigator}
    ${(() => {
      const summary = ({
        it: 'Guida frontalieri: salario, permesso G, fisco, rientro',
        en: 'Cross-border guide: salary, G permit, tax, weekly return',
        de: 'Grenzgänger-Leitfaden: Lohn, G-Bewilligung, Steuer, Rückkehr',
        fr: 'Guide frontaliers : salaire, permis G, fiscalité, retour',
      } as Record<Locale, string>)[locale];
      const inner = memoCommuterCtx({ locale, location: 'Ticino', omitCommute: true });
      return `<details class="hub-seo-context s-mxdIN0">
        <summary class="s-1yn7b_">${summary}</summary>
        <div class="s-yZU6bn">
          <section class="s-p_RJwm">
            ${inner}
          </section>
        </div>
      </details>`;
    })()}
    `;
  const bodyHtml = `${hubBodyContentHtml}
    ${endOfContentMultiplexHtml({
      indexable: countHtmlBodyWords(hubBodyContentHtml) >= ADSENSE_THIN_WORDS,
      contentHtml: hubBodyContentHtml,
    })}
  </article>`;

  const title = buildTitleWithBrand(`${copy.hubTitle}${page > 1 ? ` — ${copy.pageNavigatorLabel} ${page}` : ''}`);
  const html = buildSeoPageHtml({
    locale,
    title,
    description: copy.hubDescription,
    canonicalUrl,
    // P1 noindex plan: hub pages 11+ stay 200 + crawlable but leave the index.
    robots: paginationRobots(page),
    ogType: 'website',
    ogLocale: OG_LOCALE[locale],
    hreflangHtml: page === 1 ? renderHubRootHreflang() : '',
    jsonLdScripts: [breadcrumbLd, collectionLd],
    bodyHtml,
    // The related-search hub owns this noindex decision. Keep the declaration
    // beside the policy that decides it so a shell change cannot silently
    // turn these internal pagination pages into unexplained frontier errors.
    extraHeadHtml: paginationRobots(page) === 'noindex,follow' ? PAGINATION_NOINDEX_TARGET_MARKER : undefined,
    distDir,
    hubChrome: { hubKey: 'job-board', activeSubTab: 'jobs' },
  });

  return { urlPath, html, loc: canonicalUrl };
}

// ── Section landing post-process ────────────────────────────────────────

/** Per-locale copy for the top-cluster bridge nav injected by
 *  `patchSvizzeraSectionLanding` — mirrors the "Top job searches in
 *  Ticino" label staticPagesPlugin uses for the TI-only equivalent. */
const SVIZZERA_CLUSTER_LINKS_LABEL: Record<Locale, string> = {
  it: 'Ricerche di lavoro più popolari in Svizzera',
  en: 'Top job searches in Switzerland',
  de: 'Top-Stellensuchen in der Schweiz',
  fr: "Recherches d'emploi populaires en Suisse",
};

/**
 * Patch the aggregate Switzerland-wide job-board section landing
 * (`/cerca-lavoro-svizzera/`, `/en/find-jobs-switzerland/`,
 * `/de/jobs-in-schweiz/`, `/fr/trouver-emploi-suisse/`) — the ONE section
 * landing (of ~26 canton + aggregate sections) whose canonical cluster
 * pages have no crawlable internal-link path. Bundles two fixes because
 * they land on the exact same `jobsSeoPagesPlugin`-emitted block:
 *
 *  1. (issue #4401) `jobsSeoPagesPlugin` links 3 "sub-hub" pages
 *     (tutti/settori/aziende and locale equivalents, `<nav class=s-MdkLkf
 *     aria-label="…">`) that `seoHubsPlugin` only generates for REAL
 *     canton sections — the aggregate section never gets its own
 *     tutti/settori/aziende page, so all 3 anchors dead-end (404 on IT,
 *     301 to an unrelated canton's real page on EN/DE/FR via the generic
 *     old-URL redirect rule). Matched on the stable CSS-module class the
 *     wrapping `<nav>` is emitted with — locale-agnostic, so one regex
 *     covers all 4 mirrors without hand-listing each translated slug.
 *  2. (issue #4400) `cantonGroup` is now hardcoded to `AGGREGATE_KEY` for
 *     every cluster, so ~321k of the ~323k `sitemap-search-clusters-*.xml`
 *     URLs canonicalize under this exact section — yet nothing links to
 *     them. `/cerca-lavoro-ticino/` gets a ~30-link "top searches" bridge
 *     from `staticPagesPlugin` (TI-only); this replaces the now-dead nav
 *     above with the same kind of bridge, ranked by `matchingJobs.length`
 *     (a stronger signal than that TI widget's alpha-by-slug sort, since
 *     this plugin has the full job-match counts in memory already).
 *
 * `jobsSeoPagesPlugin` re-emits every section landing from scratch on
 * every build (cache-hit or miss), so this must run unconditionally on
 * both the cache-hit and cache-miss closeBundle paths — the ranked link
 * list itself is persisted in `CacheManifest.svizzeraLinks` so a
 * cache-hit build can patch without re-deriving `matchingJobs`.
 */
function patchSvizzeraSectionLanding(
  distDir: string,
  locale: Locale,
  links: ReadonlyArray<{ label: string; path: string }>,
): void {
  const prefix = LOCALE_PREFIX[locale];
  const section = resolveCantonSection(locale as CantonLocale, AGGREGATE_KEY);
  const sectionPath = path.join(distDir, prefix.replace(/^\//, ''), section, 'index.html');
  if (!fs.existsSync(sectionPath)) {
    console.warn(`\x1b[33m[related-search-clusters]\x1b[0m svizzera section landing missing at ${sectionPath} — skipping dead sub-hub cleanup / cluster-link injection.`);
    return;
  }

  let html: string;
  try {
    html = fs.readFileSync(sectionPath, 'utf-8');
  } catch (err) {
    console.warn('\x1b[33m[related-search-clusters]\x1b[0m failed to read svizzera section landing:', err);
    return;
  }

  if (html.includes('data-svizzera-cluster-links="1"')) return;

  const deadSubHubNav = /<nav class=s-MdkLkf aria-label="[^"]*">[\s\S]*?<\/nav>/;
  if (!deadSubHubNav.test(html)) return;

  const replacement = links.length > 0
    ? (() => {
        const label = SVIZZERA_CLUSTER_LINKS_LABEL[locale];
        const anchors = links.map((l) => `<a href="${esc(l.path)}" class="jbx-m">${esc(l.label)}</a>`).join('');
        return `<nav class="s-6_t7LY" aria-label="${esc(label)}" data-svizzera-cluster-links="1">${anchors}</nav>`;
      })()
    : '';
  const patched = html.replace(deadSubHubNav, replacement);

  try {
    fs.writeFileSync(sectionPath, patched, 'utf-8');
  } catch (err) {
    console.warn('\x1b[33m[related-search-clusters]\x1b[0m failed to write svizzera section landing:', err);
  }
}

/**
 * Inject the FULL hub page-N index into the per-locale orphan-query hub
 * (/ricerca/, /en/search/, /de/suche/, /fr/recherche/ — emitted by
 * orphanQueryLandingPlugin and linked from the depth-1 site index). PR #1915
 * truncated the job-board paginator to head+tail, which orphaned every
 * cluster page reachable only through hub pages 22..N (max-bfs-depth: +134k
 * unreachable, deploy 27393621559 rolled back). This block restores
 * reachability: site index (1) -> orphan hub (2) -> hub page-N (3) -> cluster
 * page (4) stays within the depth-4 gate.
 * Idempotent via the data marker; missing hub file -> warn and skip.
 */
export function injectPageIndexIntoOrphanHub(distDir: string, locale: Locale): void {
  const prefix = LOCALE_PREFIX[locale];
  const section = ORPHAN_LANDING_SECTION[locale];
  const hubPath = path.join(distDir, prefix.replace(/^\//, ''), section, 'index.html');
  if (!fs.existsSync(hubPath)) {
    console.warn(`\x1b[33m[related-search-clusters]\x1b[0m orphan-query hub missing at ${hubPath} — skipping page-index injection.`);
    return;
  }
  let html: string;
  try {
    html = fs.readFileSync(hubPath, 'utf-8');
  } catch (err) {
    console.warn('\x1b[33m[related-search-clusters]\x1b[0m failed to read orphan-query hub:', err);
    return;
  }
  if (html.includes('data-related-search-pages-index="1"')) return;
  const hubPagePaths = listEmittedHubPagePaths(distDir, locale);
  if (hubPagePaths.length === 0) return;
  const copy = COPY[locale];
  const links = hubPagePaths.map((urlPath, idx) =>
    `<a href="${esc(urlPath)}">${idx + 1}</a>`,
  ).join(' ');
  const block = `<nav data-related-search-pages-index="1" aria-label="${esc(copy.pageNavigatorLabel)}"><details><summary>${esc(copy.pageNavigatorLabel)} (${hubPagePaths.length})</summary><p>${links}</p></details></nav>`;
  let patched: string | null = null;
  if (html.includes('</main>')) {
    patched = html.replace('</main>', `${block}\n</main>`);
  }
  if (!patched) {
    console.warn(`\x1b[33m[related-search-clusters]\x1b[0m no insertion anchor in ${hubPath} — skipping page-index injection.`);
    return;
  }
  try {
    fs.writeFileSync(hubPath, patched);
  } catch (err) {
    console.warn('\x1b[33m[related-search-clusters]\x1b[0m failed to write orphan-query hub:', err);
  }
}

function listEmittedHubPagePaths(distDir: string, locale: Locale): string[] {
  const rootPath = buildHubPath(locale, 1);
  const rootDir = path.join(distDir, rootPath.replace(/^\/+/, ''));
  const out: string[] = [];
  if (fs.existsSync(path.join(rootDir, 'index.html'))) out.push(rootPath);
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(rootDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return out;
    throw err;
  }
  const pages = entries
    .map((entry) => /^page-(\d+)$/.exec(entry)?.[1])
    .filter((n): n is string => Boolean(n))
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n > 1)
    .sort((a, b) => a - b);
  for (const page of pages) {
    if (fs.existsSync(path.join(rootDir, `page-${page}`, 'index.html'))) {
      out.push(buildHubPath(locale, page));
    }
  }
  return out;
}

// ── Sitemap ─────────────────────────────────────────────────────────────

/**
 * Filter out cluster URLs whose dist/ HTML is owned by another plugin and
 * therefore can't be advertised in the cluster sitemap. Two failure modes:
 *
 *   1. **noindex overwrite** — another emitter (e.g. jobsSeoPagesPlugin's
 *      soft-landing for an expired job sharing the slug) overwrote our
 *      index,follow page with a noindex variant. validate:sitemap-pages
 *      hard-fails when a noindex page appears in any sitemap.
 *   2. **non-self-canonical overwrite** — another emitter wrote a bridge /
 *      alias page whose `<link rel="canonical">` points at a *different*
 *      URL (e.g. jobsSeoPagesPlugin's previousSlugs bridge: when a job
 *      previously lived at `/cerca-lavoro-ticino/ricerca-XXX/`, the bridge
 *      reuses the active page's HTML so canonical points at the current
 *      slug, not the bridge URL). audit:sitemap-canonicals hard-fails
 *      ("non-canonical URL in sitemap") on any such mismatch.
 *
 * Both classes are detected by the same per-loc HTML read, so we fold
 * them into a single pass. Cheap: O(locs) reads of small HTML files.
 */
/** Read the final document's robots directive without matching attribute-like text in content. */
function hasNoindex(html: string): boolean {
  return scanMarkupStartTags(html, 'meta').some(({ raw }) => {
    if (readAttr(raw, 'name').trim().toLowerCase() !== 'robots') return false;
    return readAttr(raw, 'content')
      .split(/[\s,]+/)
      .some((token) => token.toLowerCase() === 'noindex');
  });
}

/** Redirect/bridge pages emitted by legacyRedirectsPlugin use a meta refresh. */
function hasMetaRefresh(html: string): boolean {
  return scanMarkupStartTags(html, 'meta').some(({ raw }) =>
    readAttr(raw, 'http-equiv').trim().toLowerCase() === 'refresh' &&
    readAttr(raw, 'content').trim().length > 0,
  );
}

/** Extract canonical only from a validated `<link>` element. */
function extractCanonicalHref(html: string): string | null {
  for (const { raw } of scanMarkupStartTags(html, 'link')) {
    const rel = readAttr(raw, 'rel');
    if (!rel.split(/\s+/).some((token) => token.toLowerCase() === 'canonical')) continue;
    const href = readAttr(raw, 'href').trim();
    if (href) return href;
  }
  return null;
}

interface HeadVerdictFacts {
  noindex: boolean;
  metaRefresh: boolean;
  canonicalHref: string | null;
}

/**
 * `hasNoindex` + `hasMetaRefresh` + `extractCanonicalHref` in un solo passaggio:
 * le tre funzioni storiche ripetevano ciascuna la scrub del documento e la
 * tokenizzazione dei tag (3x il costo, e il grosso del GC di questa fase).
 * Stessi predicati, applicati agli stessi tag nello stesso ordine.
 */
function inspectHeadFacts(html: string): HeadVerdictFacts {
  const { meta, link } = scanMarkupStartTagGroups(html, ['meta', 'link']);
  const noindex = meta.some(({ raw }) => {
    if (readAttr(raw, 'name').trim().toLowerCase() !== 'robots') return false;
    return readAttr(raw, 'content')
      .split(/[\s,]+/)
      .some((token) => token.toLowerCase() === 'noindex');
  });
  const metaRefresh = meta.some(({ raw }) =>
    readAttr(raw, 'http-equiv').trim().toLowerCase() === 'refresh' &&
    readAttr(raw, 'content').trim().length > 0,
  );
  let canonicalHref: string | null = null;
  for (const { raw } of link) {
    const rel = readAttr(raw, 'rel');
    if (!rel.split(/\s+/).some((token) => token.toLowerCase() === 'canonical')) continue;
    const href = readAttr(raw, 'href').trim();
    if (href) {
      canonicalHref = href;
      break;
    }
  }
  return { noindex, metaRefresh, canonicalHref };
}

// Origine del sito in forma «host gia' minuscolo»: base del percorso rapido di
// `normalizeLocForCanonicalCmp` (puro: stesso risultato di `new URL()` per le
// URL fatte solo di caratteri non riservati e senza segmenti punto).
const SITE_ORIGIN_FOR_CMP = (() => {
  try {
    const parsed = new URL(BASE_URL);
    return `${parsed.protocol}//${parsed.host.toLowerCase()}`;
  } catch {
    return null;
  }
})();
const PLAIN_SITE_PATH = /^(?:\/[A-Za-z0-9._~-]+)*\/?$/;

function normalizeLocForCanonicalCmp(u: string): string {
  if (MID_PLUGINS_FAST && SITE_ORIGIN_FOR_CMP && u.startsWith(SITE_ORIGIN_FOR_CMP)) {
    const rest = u.slice(SITE_ORIGIN_FOR_CMP.length);
    if (PLAIN_SITE_PATH.test(rest) && !/(?:^|\/)\.{1,2}(?:\/|$)/.test(rest)) {
      let p = rest === '' ? '/' : rest;
      if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
      return `${SITE_ORIGIN_FOR_CMP}${p}`;
    }
  }
  try {
    const parsed = new URL(u, BASE_URL);
    let p = parsed.pathname;
    if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${p}${parsed.search}`;
  } catch {
    return u.trim();
  }
}

function isNodeErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error && typeof error.code === 'string';
}

/**
 * A locale-shard sitemap contains the other three locales by design. When a
 * caller opts into checking a foreign file, build one streaming inventory of
 * the completed dist tree instead of opening/readdir-ing a parent directory
 * for every cross-shard URL. Job-detail URLs usually have unique parent
 * directories, so a per-parent cache still performs one directory syscall per
 * URL. The map is scoped to one reconciliation pass so a later build pass
 * cannot observe a stale filesystem snapshot. `opendir` keeps the transient
 * directory-entry buffer bounded. When the caller supplies the paths it can
 * probe, the index uses a bounded `lstat` pool over those candidates only;
 * unrelated production assets are never retained or opened. The candidate
 * probe records the type returned by that `lstat`, so `hasRegularFile()` does
 * not immediately issue a second `stat` for the same route path.
 */
export interface ForeignDirectoryIndex {
  hasFile(filePath: string): Promise<boolean>;
  hasRegularFile(filePath: string): Promise<boolean>;
  hasSymlink(filePath: string): Promise<boolean>;
}

export function createForeignDirectoryIndex(
  distDir: string,
  candidatePaths?: Iterable<string>,
): ForeignDirectoryIndex {
  let retainedCandidates: Iterator<string> | null = candidatePaths
    ? candidatePaths[Symbol.iterator]()
    : null;
  const candidateScoped = candidatePaths !== undefined;
  let inventory: Promise<{
    htmlFiles: ReadonlySet<string>;
    symlinks: ReadonlySet<string>;
    regularFiles: ReadonlySet<string>;
  }> | null = null;

  const loadInventory = (): Promise<{
    htmlFiles: ReadonlySet<string>;
    symlinks: ReadonlySet<string>;
    regularFiles: ReadonlySet<string>;
  }> => {
    if (inventory) return inventory;

    inventory = (async () => {
      const htmlFiles = new Set<string>();
      const symlinks = new Set<string>();
      const regularFiles = new Set<string>();

      if (retainedCandidates) {
        const candidateIterator = retainedCandidates;
        const inspectCandidateFile = async (filePath: string): Promise<void> => {
          try {
            const entry = await fs.promises.lstat(filePath);
            if (entry.isSymbolicLink()) symlinks.add(filePath);
            else if (entry.isFile()) {
              regularFiles.add(filePath);
              if (path.extname(filePath).toLowerCase() === '.html') {
                htmlFiles.add(filePath);
              }
            }
          } catch (error: unknown) {
            if (!isNodeErrnoException(error) || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) {
              throw error;
            }
          }
        };
        const inspectCandidate = async (): Promise<void> => {
          while (true) {
            const next = candidateIterator.next();
            if (next.done) return;
            const routePath = path.resolve(next.value);
            const indexPath = path.join(routePath, 'index.html');
            const flatPath = `${routePath}.html`;
            let routeIsDirectory = false;
            try {
              const routeEntry = await fs.promises.lstat(routePath);
              if (routeEntry.isSymbolicLink()) {
                symlinks.add(routePath);
                continue;
              }
              if (routeEntry.isFile()) {
                regularFiles.add(routePath);
                if (path.extname(routePath).toLowerCase() === '.html') htmlFiles.add(routePath);
              } else {
                routeIsDirectory = routeEntry.isDirectory();
              }
            } catch (error: unknown) {
              if (!isNodeErrnoException(error) || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) {
                throw error;
              }
            }

            // An index file can only exist below an actual directory. A flat
            // `.html` candidate remains possible when the route path is absent
            // or a regular file, so it is always the final probe.
            if (routeIsDirectory) await inspectCandidateFile(indexPath);
            await inspectCandidateFile(flatPath);
          }
        };
        await Promise.all(
          Array.from({ length: 16 }, () => inspectCandidate()),
        );
        retainedCandidates = null;
        return { htmlFiles, symlinks, regularFiles };
      }

      const pendingDirectories = [path.resolve(distDir)];
      let nextDirectory = 0;
      let activeDirectories = 0;
      const scanDirectory = async (directory: string): Promise<void> => {
        let handle: fs.Dir;
        try {
          handle = await fs.promises.opendir(directory);
        } catch (error: unknown) {
          // A generated directory can disappear between the parent walk and
          // this opendir. Keep entries already discovered and skip only the
          // vanished subtree instead of invalidating the whole inventory.
          if (isNodeErrnoException(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return;
          throw error;
        }

        try {
          for await (const entry of handle) {
            const filePath = path.resolve(directory, entry.name);
            if (entry.isSymbolicLink()) symlinks.add(filePath);
            else if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.html') {
              htmlFiles.add(filePath);
            } else if (entry.isDirectory()) {
              pendingDirectories.push(filePath);
            }
          }
        } catch (error: unknown) {
          // The directory may disappear while its handle is being consumed.
          // The entries yielded before the race remain valid for this pass.
          if (isNodeErrnoException(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return;
          throw error;
        }
      };

      // Keep at most a small, fixed number of directory handles in flight so
      // a large dist tree stays bounded while independent locale directories
      // can be scanned concurrently. The scheduler only declares completion
      // after every worker has observed the current queue length, so children
      // discovered after the root scan cannot be skipped.
      const workerCount = 16;
      await new Promise<void>((resolve, reject) => {
        let failed = false;
        const schedule = (): void => {
          if (failed) return;
          while (activeDirectories < workerCount && nextDirectory < pendingDirectories.length) {
            const directory = pendingDirectories[nextDirectory++];
            activeDirectories += 1;
            void scanDirectory(directory)
              .catch((error: unknown) => {
                failed = true;
                reject(error);
              })
              .finally(() => {
                activeDirectories -= 1;
                if (failed) return;
                if (activeDirectories === 0 && nextDirectory >= pendingDirectories.length) {
                  resolve();
                } else {
                  schedule();
                }
              });
          }
          if (!failed && activeDirectories === 0 && nextDirectory >= pendingDirectories.length) resolve();
        };
        schedule();
      });

      return { htmlFiles, symlinks, regularFiles };
    })();

    return inventory;
  };

  return {
    hasFile(filePath: string): Promise<boolean> {
      return loadInventory().then(({ htmlFiles }) => htmlFiles.has(path.resolve(filePath)));
    },
    hasRegularFile(filePath: string): Promise<boolean> {
      // Candidate-scoped indexes already lstat every route path while building
      // the inventory. Reusing that exact type result avoids a second syscall
      // for every foreign sitemap loc. The full-tree index keeps the fallback
      // stat because it deliberately does not retain arbitrary asset paths.
      if (candidateScoped) {
        return loadInventory().then(({ regularFiles }) => regularFiles.has(path.resolve(filePath)));
      }
      return fs.promises.stat(path.resolve(filePath)).then((stat) => stat.isFile()).catch((error: unknown) => {
        if (isNodeErrnoException(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
          return false;
        }
        throw error;
      });
    },
    hasSymlink(filePath: string): Promise<boolean> {
      return loadInventory().then(({ symlinks }) => symlinks.has(path.resolve(filePath)));
    },
  };
}

type ForeignProbe =
  | { kind: 'missing' }
  | { kind: 'non-html' }
  | { kind: 'html'; html: string };

/**
 * Inspect only a foreign page that is actually present on this shard.
 * `null` asks the caller to use the legacy probes for symlink edge cases.
 */
async function probeForeignPresentPage(
  index: ForeignDirectoryIndex,
  urlPath: string,
  routePath: string,
  indexPath: string,
  flatPath: string,
): Promise<ForeignProbe | null> {
  // Symlinked route directories need stat-following to distinguish the
  // directory-index and flat-file representations. They are not emitted by
  // the build, so preserve the old probe path rather than guessing.
  if (await index.hasSymlink(routePath)) return null;

  const candidates: string[] = [];
  const routeFile = await index.hasFile(routePath);
  const routeIsRegularFile = await index.hasRegularFile(routePath);
  if (routeFile && path.extname(urlPath).toLowerCase() === '.html') candidates.push(routePath);
  if (await index.hasFile(indexPath) || await index.hasSymlink(indexPath)) candidates.push(indexPath);
  if (await index.hasFile(flatPath) || await index.hasSymlink(flatPath)) candidates.push(flatPath);
  if (candidates.length === 0) {
    return routeIsRegularFile && !routeFile ? { kind: 'non-html' } : { kind: 'missing' };
  }

  for (const candidate of candidates) {
    try {
      return { kind: 'html', html: (await readHeadOrAll(candidate, { throwOnError: true })) ?? '' };
    } catch (error: unknown) {
      if (!isNodeErrnoException(error) || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) {
        throw error;
      }
    }
  }
  return { kind: 'missing' };
}

/**
 * In the `<head>` of every closed-offer soft landing and of nothing else. Those
 * pages are deliberately `index,follow`, so the noindex check cannot see them.
 */
const CLOSED_JOB_PAGE_HEAD_MARKER = 'window.__EXPIRED_JOB_DATA__=';

/**
 * Async parallel variant. Replaced the sync version (180k `fs.readFileSync`
 * + 360k `fs.existsSync` per build, ~41s under `sitemap-write` in run
 * 26597194374) with a fixed-size concurrency pool of async readFile attempts.
 * Order-preserving: each location's decision is recorded into a pre-allocated
 * Uint8Array indexed by input position, then the output `string[]` is
 * collected in input order — byte-identical sitemap content vs sync path.
 *
 * The async pool overlaps SSD reads across N in-flight ops per main-thread
 * lane (no worker_threads needed since the work is pure I/O). With
 * IN_FLIGHT=32 on a 4-vCPU runner the kernel readahead pipeline stays
 * saturated; higher values returned diminishing gains in microbenchmarks
 * and risk fd contention with concurrent plugins still flushing writes.
 *
 * Missing-HTML semantics preserved: the original code silently skipped a
 * loc when neither `<urlPath>/index.html` nor `<urlPath>.html` existed
 * (no counter); this path collapses both `existsSync` probes into the
 * `readFile` attempts and flags `DROP_MISSING` only for logging-skip — the
 * net output is identical (loc absent from result, no log line).
 *
 * Locale-shard awareness (BUILD_LOCALE, LOCALE-SHARD-BUILD-PLAN Fase 0):
 * on a single-locale shard the render-skip branch pushes a complete
 * cross-locale `sitemapLocs` set (cheap, string-only) so the it/main shard's
 * `sitemap-search-clusters.xml` stays complete — but the EN/DE/FR cluster
 * HTML for the non-owned locales is NEVER written to dist (WriteCollector.add
 * gates it via shouldEmitPath). Without a guard the file-existence check below
 * would flag every cross-shard loc as DROP_MISSING and silently truncate the
 * sitemap to IT-only. So a loc whose OWNING locale this shard does not emit is
 * KEPT unconditionally (it lives on another shard; the dist-file absence is
 * expected, not a broken/overwritten URL). This mirrors hreflangGuard's
 * `!shouldEmitLocale → keep` short-circuit (build-plugins/shared/hreflangGuard.ts).
 * No-op in the default all-locale build (EMIT_ALL_LOCALES short-circuits to the
 * unconditional file-existence path → byte-identical sitemap).
 */
export async function dropOverwrittenLocs(
  distDir: string,
  locs: ReadonlyArray<string>,
  options: {
    inspectForeignPresent?: boolean;
    keepMissing?: boolean;
    /** Keep a present literal asset (for example a PDF); missing paths still follow keepMissing. */
    keepPresentNonHtmlFiles?: boolean;
    /** Treat the input as a complete dist assembled from every locale shard. */
    ignoreShardOwnership?: boolean;
    preserveCanonicalExemptions?: boolean;
    /** Also drop a closed offer: its soft landing is `index,follow` but no sitemap entry. */
    dropClosedJobPages?: boolean;
    /**
     * Source-level owner set (normalised locs). A loc of a locale this build
     * does not render, that is in this set, is kept whatever the local file
     * says: the page is produced by the locale's own job, so a file found
     * here is a leftover. Ignored with `ignoreShardOwnership` and in the
     * all-locale build. The reason the local file would have dropped it is
     * logged (`[sitemap-truth] foreign-owned kept`).
     */
    foreignOwnedKeep?: ReadonlySet<string>;
    foreignDirectoryIndex?: ForeignDirectoryIndex;
    /** Etichetta del chiamante, solo per la riga `[sitemap-truth]` di diagnosi. */
    label?: string;
  } = {},
): Promise<string[]> {
  const __truthStartedAt = performance.now();
  let __truthPassedToHtml = 0;
  const KEEP = 1;
  const DROP_NOINDEX = 2;
  const DROP_NONCANON = 3;
  const DROP_MISSING = 4;
  const DROP_REDIRECT = 5;
  const DROP_MISSING_CANONICAL = 6;
  const DROP_CLOSED = 7;
  const DROP_REASONS: Record<number, string> = {
    [DROP_NOINDEX]: 'noindex',
    [DROP_MISSING]: 'assente',
    [DROP_NONCANON]: 'canonical diverso',
    [DROP_REDIRECT]: 'redirect',
    [DROP_MISSING_CANONICAL]: 'canonical assente',
    [DROP_CLOSED]: 'annuncio chiuso',
  };
  const flags = new Uint8Array(locs.length);

  // Concurrency cap for in-flight async readFile attempts. Bumped 32 → 64
  // (commit TBD) after the [related-search-profile] table on run 26604491084
  // measured sw:drop-overwritten still at 20.0 s (down from 41.4 s sync in
  // PR #776, but the dominant cost inside sitemap-write at 5.9% of the
  // plugin's wall). The walk runs on the main thread (no worker_threads
  // budget contention) and the file reads are pure I/O — Linux readahead
  // saturates well above 32 in-flight ops on a 4-vCPU ubuntu-latest runner.
  // Aggregate fd ceiling: 64 simultaneous open files, three orders of
  // magnitude under the ulimit 65535 default.
  const IN_FLIGHT = 64;
  // The foreign probe only asks about paths advertised by this sitemap pass.
  // Give the streaming inventory that candidate set so a production dist's
  // unrelated HTML tree is traversed but never retained in the index. A caller
  // that supplies a shared index owns its retention scope and is left intact.
  let foreignCandidatePaths: Iterable<string> | undefined;
  if (options.inspectForeignPresent && !options.ignoreShardOwnership && !options.foreignDirectoryIndex) {
    if (!EMIT_ALL_LOCALES) {
      foreignCandidatePaths = (function* (): Iterable<string> {
        for (const loc of locs) {
          const urlPath = new URL(loc).pathname.replace(/\/+$/, '');
          if (shouldEmitLocale(localeOfDistPath(urlPath, ''))) continue;
          yield path.join(distDir, urlPath);
        }
      })();
    }
  }
  const foreignDirectoryIndex = options.foreignDirectoryIndex ?? createForeignDirectoryIndex(
    distDir,
    foreignCandidatePaths,
  );
  foreignCandidatePaths = undefined;
  let cursor = 0;

  const lane = async (): Promise<void> => {
    while (cursor < locs.length) {
      const i = cursor++;
      const loc = locs[i];
      const urlPath = new URL(loc).pathname.replace(/\/+$/, '');
      // Cross-shard keep: when running a single-locale shard, a loc whose
      // owning locale this shard does not emit has no HTML on disk by design —
      // keep it so the it/main shard's sitemap stays complete. Skipped entirely
      // in the default build (EMIT_ALL_LOCALES) so behaviour is byte-identical.
      const foreignLocale =
        !options.ignoreShardOwnership &&
        !EMIT_ALL_LOCALES &&
        !shouldEmitLocale(localeOfDistPath(urlPath, ''));
      const routePath = path.join(distDir, urlPath);
      const indexPath = path.join(distDir, urlPath, 'index.html');
      const flatPath = path.join(distDir, urlPath + '.html');

      // A caller that does not opt into foreign-file inspection has no
      // local invariant to check: this URL belongs to another shard. Put the
      // ownership decision before any filesystem probe; the old placement
      // paid for two failed opens for every absent foreign loc.
      if (foreignLocale && !options.inspectForeignPresent) {
        flags[i] = KEEP;
        continue;
      }

      let html: string | null = null;
      if (foreignLocale && options.inspectForeignPresent) {
        const probe = await probeForeignPresentPage(
          foreignDirectoryIndex,
          urlPath,
          routePath,
          indexPath,
          flatPath,
        );
        if (probe?.kind === 'missing' || probe?.kind === 'non-html') {
          flags[i] = KEEP;
          continue;
        }
        if (probe?.kind === 'html') html = probe.html;
      }

      // A sitemap can advertise a static file URL such as a PDF. Do not try
      // to open `<file>/index.html`: on POSIX that read fails with ENOTDIR.
      // Only stat paths with an extension; a directory may also contain a dot,
      // so verify its type before keeping the existing directory-index check.
      // A direct `.html` URL is itself a page (often a flat redirect bridge),
      // so inspect that file's HTML with the same canonical/noindex predicate.
      if (html === null && path.extname(urlPath)) {
        try {
          const routeStat = await fs.promises.stat(routePath);
          if (routeStat.isFile()) {
            if (path.extname(urlPath).toLowerCase() === '.html') {
              html = await readHeadOrAll(routePath, { throwOnError: true });
            } else {
              flags[i] = foreignLocale || options.keepPresentNonHtmlFiles || options.keepMissing
                ? KEEP
                : DROP_MISSING;
              continue;
            }
          }
        } catch (error: unknown) {
          if (!isNodeErrnoException(error)) throw error;
          if (error.code === 'ENOTDIR') {
            flags[i] = foreignLocale || options.keepMissing ? KEEP : DROP_MISSING;
            continue;
          }
          if (error.code !== 'ENOENT') throw error;
        }
      }
      if (html === null) {
        try {
          html = await readHeadOrAll(indexPath, { throwOnError: true });
        } catch (error: any) {
          // A sitemap loc can name a file (for example a PDF), so probing
          // `<loc>/index.html` may hit ENOTDIR instead of ENOENT. In either case
          // there is no page HTML at that probe; apply the existing flat/missing
          // policy below.
          if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
          try {
            html = await readHeadOrAll(flatPath, { throwOnError: true });
          } catch (flatError: any) {
            if (flatError?.code !== 'ENOENT' && flatError?.code !== 'ENOTDIR') throw flatError;
            // A foreign-locale URL is normally absent from this shard by
            // design. Job sitemaps opt into checking a foreign file when it is
            // present (typically a bridge written by a direct-fs emitter), but
            // still retain a genuinely absent URL for the locale shard that
            // owns its HTML. This keeps the shared IT sitemap complete without
            // allowing an on-disk noindex/canonical bridge to leak through.
            if (foreignLocale || options.keepMissing) {
              flags[i] = KEEP;
              continue;
            }
            flags[i] = DROP_MISSING;
            continue;
          }
        }
      }
      __truthPassedToHtml++;
      const facts = MID_PLUGINS_FAST ? inspectHeadFacts(html) : null;
      if (facts ? facts.noindex : hasNoindex(html)) {
        flags[i] = DROP_NOINDEX;
        continue;
      }
      if (facts ? facts.metaRefresh : hasMetaRefresh(html)) {
        flags[i] = DROP_REDIRECT;
        continue;
      }
      if (options.dropClosedJobPages && html.includes(CLOSED_JOB_PAGE_HEAD_MARKER)) {
        flags[i] = DROP_CLOSED;
        continue;
      }
      const canonHref = facts ? facts.canonicalHref : extractCanonicalHref(html);
      if (!canonHref) {
        flags[i] = DROP_MISSING_CANONICAL;
        continue;
      }
      if (normalizeLocForCanonicalCmp(canonHref) !== normalizeLocForCanonicalCmp(loc)) {
        if (options.preserveCanonicalExemptions && classifyCanonicalMismatch({
          url: loc,
          canonical: canonHref,
          html,
        })) {
          flags[i] = KEEP;
          continue;
        }
        flags[i] = DROP_NONCANON;
        continue;
      }
      flags[i] = KEEP;
    }
  };

  const lanes: Promise<void>[] = [];
  for (let l = 0; l < Math.min(IN_FLIGHT, locs.length); l++) lanes.push(lane());
  await Promise.all(lanes);

  const foreignKeep = options.foreignOwnedKeep && options.foreignOwnedKeep.size > 0
    && !options.ignoreShardOwnership && !EMIT_ALL_LOCALES
    ? options.foreignOwnedKeep
    : null;
  const out: string[] = [];
  let droppedNoindex = 0;
  let droppedNonCanonical = 0;
  let droppedRedirect = 0;
  let droppedMissingCanonical = 0;
  let foreignOwnedKept = 0;
  for (let i = 0; i < locs.length; i++) {
    let f = flags[i];
    if (foreignKeep && f !== KEEP && DROP_REASONS[f] !== undefined
        && !shouldEmitLocale(localeOfDistPath(new URL(locs[i]).pathname.replace(/\/+$/, ''), ''))
        && foreignKeep.has(normalizeLocForCanonicalCmp(locs[i]))) {
      if (foreignOwnedKept < 20) {
        console.log(
          `[sitemap-truth] foreign-owned kept (${options.label ?? 'unlabelled'}): ${new URL(locs[i]).pathname} — file locale: ${DROP_REASONS[f]}`,
        );
      }
      foreignOwnedKept++;
      f = KEEP;
    }
    if (f === KEEP) out.push(locs[i]);
    else if (f === DROP_NOINDEX || f === DROP_CLOSED) droppedNoindex++;
    else if (f === DROP_NONCANON) droppedNonCanonical++;
    else if (f === DROP_REDIRECT) droppedRedirect++;
    else if (f === DROP_MISSING_CANONICAL) droppedMissingCanonical++;
  }
  console.log(
    `[sitemap-truth] ${options.label ?? 'unlabelled'} locs=${locs.length} kept=${out.length} ` +
      `html_inspected=${__truthPassedToHtml} wall_s=${((performance.now() - __truthStartedAt) / 1000).toFixed(1)}`,
  );
  if (foreignOwnedKept > 0) {
    console.log(`[sitemap-truth] foreign-owned kept (${options.label ?? 'unlabelled'}): total=${foreignOwnedKept}`);
  }
  if (droppedNoindex > 0 || droppedNonCanonical > 0 || droppedRedirect > 0 || droppedMissingCanonical > 0) {
    console.log(
      `\x1b[33m[related-search-clusters]\x1b[0m dropped ${droppedNoindex} noindex + ${droppedNonCanonical} non-self-canonical + ${droppedRedirect} redirect + ${droppedMissingCanonical} missing-canonical URL(s) from sitemap (cross-plugin overwrite races)`,
    );
  }
  return out;
}

/**
 * Drop the given cross-section mirror loc URLs from sitemap-jobs.xml (issue #911).
 *
 * sitemap-jobs.xml is owned by jobsSeoPagesPlugin (a `default`-phase plugin) and
 * lists keyword/search landings as SELF-canonical TI URLs. This `post`-phase
 * plugin then overwrites the HTML at those legacy per-canton paths with mirrors
 * whose `<link rel="canonical">` points to the Svizzera aggregate — so the TI
 * URL stops being self-canonical and `audit:sitemap-canonicals` (0-tolerance)
 * fails, blocking publish. jobsSeoPagesPlugin's sitemap can't know about our
 * overwrite, so we patch it here: remove exactly the `<url>` blocks whose `<loc>`
 * is one we mirrored. Targeted (membership test, no HTML re-scan) — only the
 * cluster mirror URLs are touched; the ~200k self-canonical job-detail entries
 * are left byte-identical.
 *
 * Safe ordering: sitemap-jobs.xml is written in the `default` phase, fully
 * flushed before any `post`-phase plugin runs (and we additionally await
 * `jobsSeoPagesFlushed` at both call sites). The final `sitemapAliasPlugin`
 * pass also rechecks the cluster URL bodies after every later emitter has
 * finished; this earlier patch remains scoped to the jobs sitemap.
 */
/**
 * Pure core of the sitemap-jobs.xml patch: remove every `<url>...</url>` block
 * whose `<loc>` matches one of `mirrorLocs` (compared via canonical-normalized
 * form, so trailing-slash/host-case differences don't matter). Exported for
 * unit testing — no filesystem access here.
 */
// `dropUrlBlocksByLoc` viene chiamata una volta per file di sitemap con la STESSA
// lista di loc (fino a ~440k): rinormalizzarla a ogni chiamata costava ~15 s a
// riconciliazione. La cache e' per riferimento + lunghezza dell'array.
let lastDropSource: ReadonlyArray<string> | null = null;
let lastDropSourceLength = -1;
let lastDropSet: Set<string> | null = null;
function normalizedDropSet(mirrorLocs: ReadonlyArray<string>): Set<string> {
  if (!MID_PLUGINS_FAST) return new Set(mirrorLocs.map(normalizeLocForCanonicalCmp));
  if (lastDropSet && lastDropSource === mirrorLocs && lastDropSourceLength === mirrorLocs.length) {
    return lastDropSet;
  }
  const set = new Set(mirrorLocs.map(normalizeLocForCanonicalCmp));
  lastDropSource = mirrorLocs;
  lastDropSourceLength = mirrorLocs.length;
  lastDropSet = set;
  return set;
}

export function dropUrlBlocksByLoc(
  xml: string,
  mirrorLocs: ReadonlyArray<string>,
): { xml: string; dropped: number } {
  if (mirrorLocs.length === 0) return { xml, dropped: 0 };
  const dropSet = normalizedDropSet(mirrorLocs);
  const LOC_RE = /<loc>([^<]+)<\/loc>/;
  let dropped = 0;
  const patched = xml.replace(/[ \t]*<url>[\s\S]*?<\/url>\n?/g, (block) => {
    const m = block.match(LOC_RE);
    if (m && dropSet.has(normalizeLocForCanonicalCmp(m[1]))) {
      dropped++;
      return '';
    }
    return block;
  });
  return { xml: patched, dropped };
}

/**
 * Extract every `<loc>` value from a sitemap XML body, in document order.
 * Exported for unit testing.
 */
export function extractSitemapLocs(xml: string): string[] {
  const out: string[] = [];
  const re = /<loc>([^<]+)<\/loc>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) out.push(m[1]);
  return out;
}

/**
 * Recover the jobs producer's active URL set when a cache-hit path reaches
 * reconciliation with the shared registry still unset. `sitemap-jobs.xml`
 * and its numbered `sitemap-jobs-legacy-*` continuations are the producer's
 * persisted decision: their `<loc>` entries and hreflang annotations are
 * emitted from the same active, self-canonical job set. Keep this fallback
 * scoped to the site's own origin so an unexpected annotation cannot become
 * an allowlist entry.
 */
function deriveActiveJobSitemapLocs(
  files: ReadonlyArray<{ file: string; xml: string }>,
): ReadonlySet<string> {
  const active = new Set<string>();
  const authoritativeFiles = files.filter(({ file }) =>
    file === 'sitemap-jobs.xml' || isAuthoritativeJobSitemapShardFilename(file),
  );
  if (authoritativeFiles.length === 0) return active;

  const siteOrigin = new URL(BASE_URL).origin;
  const addSiteUrl = (value: string): void => {
    const candidate = value.trim();
    try {
      if (new URL(candidate).origin === siteOrigin) active.add(candidate);
    } catch {
      // Ignore malformed source markup; it cannot safely identify a live URL.
    }
  };

  for (const { xml } of authoritativeFiles) {
    for (const entry of parseAnnotatedSitemapUrls(xml)) {
      addSiteUrl(entry.loc);
      for (const annotation of entry.annotations) addSiteUrl(annotation.href);
    }
  }
  // Some pending-translation groups are emitted entirely in locale shards.
  // Their marked URLs have no Italian entry to attest to them on cache hits.
  for (const { file, xml } of files) {
    if (!isJobSitemapShardFilename(file) || isAuthoritativeJobSitemapShardFilename(file)) continue;
    for (const block of xml.matchAll(/[ \t]*<url>[\s\S]*?<\/url>\n?/g)) {
      if (!NO_ITALIAN_JOB_SITEMAP_BLOCK_RE.test(block[0])) continue;
      const loc = block[0].match(/<loc>([^<]+)<\/loc>/)?.[1];
      if (loc) addSiteUrl(loc);
    }
  }
  return active;
}

const NO_ITALIAN_JOB_SITEMAP_BLOCK_RE = new RegExp(
  `<changefreq>\\s*${NO_ITALIAN_JOB_SITEMAP_CHANGEFREQ}\\s*</changefreq>[\\s\\S]*<priority>\\s*0\\.6\\s*</priority>`
  + `|<priority>\\s*0\\.6\\s*</priority>[\\s\\S]*<changefreq>\\s*${NO_ITALIAN_JOB_SITEMAP_CHANGEFREQ}\\s*</changefreq>`,
  'i',
);

function ensureJobSitemapAllowlist(
  files: ReadonlyArray<{ file: string; xml: string }>,
): ReadonlySet<string> {
  // The all-locale sitemap allowlist, not the link registry: on a
  // BUILD_LOCALE=it build the latter holds IT URLs only (#14380), and the
  // EN/DE/FR variants in the shards would all look stale.
  const allowlist = getJobSitemapAllowlist() ?? getActiveJobSitemapLocs();
  if (allowlist !== null) return allowlist;
  const recovered = deriveActiveJobSitemapLocs(files);
  setActiveJobSitemapLocs(recovered);
  setJobSitemapAllowlist(recovered);
  return recovered;
}

/**
 * Sharded job files contain only job-detail URLs and canton roots. Once the
 * jobs producer has published its source allowlist, a priority-0.6 detail
 * entry that is absent from that allowlist is stale even when its foreign
 * locale HTML is not present in this build tree. Keep the filter scoped to
 * shard files: the legacy sitemap also contains category pages with the same
 * priority, so applying the source allowlist to `sitemap-jobs.xml` would
 * misclassify valid landing URLs.
 */
function staleJobShardLocs(
  files: ReadonlyArray<{ file: string; xml: string }>,
  activeLocs: ReadonlySet<string> | null,
): string[] {
  // The source-stale predicate is meaningful only when the producer's exact
  // source sitemap is present. A shard-only dist (for example a locale leg
  // that emitted `sitemap-jobs-ti.xml` without `sitemap-jobs.xml`) has no
  // authoritative allowlist to compare against; treating the recovered empty
  // set as authoritative would delete every priority-0.6 detail URL.
  if (activeLocs === null || !files.some(({ file }) => file === 'sitemap-jobs.xml')) return [];
  const active = new Set([...activeLocs].map(normalizeLocForCanonicalCmp));
  const stale: string[] = [];
  const urlBlockRe = /[ \t]*<url>[\s\S]*?<\/url>\n?/g;
  const locRe = /<loc>([^<]+)<\/loc>/;
  const detailPriorityRe = /<priority>\s*0\.6\s*<\/priority>/i;
  for (const { file, xml } of files) {
    if (!isJobSitemapShardFilename(file) || isAuthoritativeJobSitemapShardFilename(file)) continue;
    for (const block of xml.matchAll(urlBlockRe)) {
      if (!detailPriorityRe.test(block[0])) continue;
      const loc = block[0].match(locRe)?.[1];
      if (!loc || active.has(normalizeLocForCanonicalCmp(loc))) continue;
      stale.push(loc);
    }
  }
  return stale;
}

/**
 * Shard `<loc>`s that the legacy job sitemap family already lists. Google
 * should see each URL in one sitemap only; the canton/locale copy is the
 * redundant one. Without the primary/continuation family there is nothing to
 * compare against (shard-only locale leg).
 */
function shardLocsListedInLegacyJobSitemap(
  files: ReadonlyArray<{ file: string; xml: string }>,
): string[] {
  const authoritativeFiles = files.filter(({ file }) =>
    file === 'sitemap-jobs.xml' || isAuthoritativeJobSitemapShardFilename(file),
  );
  if (authoritativeFiles.length === 0) return [];
  const legacyLocs = new Set(
    authoritativeFiles.flatMap(({ xml }) => extractSitemapLocs(xml)).map(normalizeLocForCanonicalCmp),
  );
  const duplicates = new Set<string>();
  for (const { file, xml } of files) {
    if (!isJobSitemapShardFilename(file) || isAuthoritativeJobSitemapShardFilename(file)) continue;
    for (const loc of extractSitemapLocs(xml)) {
      if (legacyLocs.has(normalizeLocForCanonicalCmp(loc))) duplicates.add(loc);
    }
  }
  return [...duplicates];
}

/**
 * Reconcile every cluster sitemap shard against the final bytes in dist/.
 *
 * `relatedSearchClustersPlugin` writes its sitemap before the serialized
 * post-phase hooks. Those later emitters normally avoid collisions, but a
 * collision on one cluster path can still replace an indexable page with a
 * noindex or non-self-canonical document after the first
 * `dropOverwrittenLocs` pass. `sitemapAliasPlugin` is the final sitemap hook;
 * it calls this function after all page emitters and before regenerating the
 * sitemap index. Reuse the same predicate so the source producer and the
 * final dist truth check cannot drift.
 *
 * Only `sitemap-search-clusters*.xml` is touched. Other sitemap families have
 * different ownership contracts and must not be filtered by the cluster
 * locale-shard rule.
 */
export async function reconcileSitemapSearchClustersWithDist(
  distDir: string,
  options: {
    inspectForeignPresent?: boolean;
    keepMissing?: boolean;
    /** Treat the input as a complete dist assembled from every locale shard. */
    ignoreShardOwnership?: boolean;
    foreignDirectoryIndex?: ForeignDirectoryIndex;
  } = {},
): Promise<number> {
  if (!fs.existsSync(distDir)) return 0;
  const files = fs
    .readdirSync(distDir)
    .filter((file) => CLUSTER_SITEMAP_FILE_RE.test(file))
    .map((file) => ({ file, xml: fs.readFileSync(path.join(distDir, file), 'utf-8') }));
  if (files.length === 0) return 0;

  const advertised = files.flatMap(({ xml }) => extractSitemapLocs(xml));
  if (advertised.length === 0) return 0;
  const kept = new Set(
    (await dropOverwrittenLocs(distDir, advertised, {
      // A direct caller has no assembled locale index, but a page that is
      // already present in dist is still authoritative evidence. Keep the
      // explicit option for callers that need to opt out, while preserving
      // the final-pass default that checks present foreign-shard pages.
      inspectForeignPresent: options.inspectForeignPresent ?? true,
      keepMissing: options.keepMissing,
      ignoreShardOwnership: options.ignoreShardOwnership,
      foreignDirectoryIndex: options.foreignDirectoryIndex,
      preserveCanonicalExemptions: true,
      label: 'alias-clusters',
    }))
      .map(normalizeLocForCanonicalCmp),
  );
  const droppedLocs = advertised.filter((loc) => !kept.has(normalizeLocForCanonicalCmp(loc)));
  if (droppedLocs.length === 0) return 0;

  let droppedBlocks = 0;
  for (const { file, xml } of files) {
    const result = dropUrlBlocksByLoc(xml, droppedLocs);
    if (result.xml === xml) continue;
    fs.writeFileSync(path.join(distDir, file), result.xml, 'utf-8');
    droppedBlocks += result.dropped;
  }
  if (droppedBlocks > 0) {
    console.log(
      `\x1b[36m[sitemap-alias]\x1b[0m final dist-truth reconciliation removed ` +
      `${droppedBlocks} cluster sitemap URL(s) whose final HTML was missing, noindex, or non-self-canonical`,
    );
  }
  return droppedBlocks;
}

/**
 * Reconcile every `sitemap-jobs*.xml` file against what actually shipped in
 * dist/.
 *
 * Why this is a dist-truth pass and not a membership test
 * -------------------------------------------------------
 * This used to drop exactly the URLs in `mirrorLocs` — the cross-section
 * mirrors this plugin knowingly overwrites (issue #911). That closes one
 * divergence and leaves every other one open, because the job sitemap family is
 * written by ANOTHER plugin (jobsSeoPagesPlugin, `default` phase) which
 * advertises keyword/search landings it does not itself emit. Whenever the
 * advertised set and the emitted set drift for any reason this list does not
 * enumerate — a candidate pruned upstream, a below-floor bridge, a partial
 * shard — a dead or non-self-canonical URL survives into the published
 * sitemap and four post-deploy gates go red at once.
 *
 * That is what happened on run 30376520728: 7 `<loc>`s with no HTML in dist/
 * and 1 pointing at a `noindex` bridge whose canonical is `/cerca-lavoro-
 * svizzera/`, failing validate:sitemap-links, validate:sitemap-pages,
 * audit:sitemap-canonicals and validate:canonical. All 8 URLs 301 at the edge
 * — they are genuinely dead, the gates were right.
 *
 * So instead of enumerating the ways the two can disagree, we assert the
 * invariant directly: a `<loc>` stays only if dist/ actually serves it as a
 * self-canonical, indexable page. `dropOverwrittenLocs` is exactly that
 * predicate and already guards the cluster sitemap — including its
 * cross-shard rule, which keeps locs owned by a locale THIS shard does not
 * emit (their HTML lives on another shard by design). `mirrorLocs` is still
 * unioned in as a guaranteed-drop seed so a transient read failure cannot
 * resurrect a known mirror.
 *
 * This pass edits sitemap XML only. It never deletes or prunes `dist/` HTML:
 * historical pages remain available even when their URL is intentionally
 * removed from the indexable sitemap because it is a bridge or noindex page.
 *
 * Exported for unit testing (tests/sitemap-jobs-dist-truth.test.ts).
 */
export async function reconcileSitemapJobsWithDist(
  distDir: string,
  mirrorLocs: ReadonlyArray<string>,
  options: {
    /** Skip the expensive final-HTML predicate; the sitemap-alias hook owns it. */
    checkDistTruth?: boolean;
    keepMissing?: boolean;
    /** Treat the input as a complete dist assembled from every locale shard. */
    ignoreShardOwnership?: boolean;
    foreignDirectoryIndex?: ForeignDirectoryIndex;
  } = {},
): Promise<void> {
  if (!fs.existsSync(distDir)) return;
  const files = fs
    .readdirSync(distDir)
    .filter((file) => isJobSitemapFilename(file));
  if (files.length === 0) return;

  const sitemapFiles: Array<{ file: string; xml: string }> = [];
  for (const file of files) {
    try {
      sitemapFiles.push({
        file,
        xml: await fs.promises.readFile(path.join(distDir, file), 'utf-8'),
      });
    } catch {
      // A concurrent cleanup can remove a stale shard between readdir and
      // readFile. It is already gone from the discoverable output; continue
      // with the files that still exist.
    }
  }

  // A zero-entry shard is never a valid output of writeShardsToDist(). Remove
  // it here as well because a stale shard may have come from an earlier
  // artifact or may have become empty after the dist-truth filter. Leaving it
  // on disk lets sitemapAliasPlugin rediscover and publish the stale filename.
  for (const { file, xml } of sitemapFiles) {
    if (
      !isJobSitemapShardFilename(file) ||
      isAuthoritativeJobSitemapShardFilename(file) ||
      extractSitemapLocs(xml).length > 0
    ) continue;
    try {
      await fs.promises.unlink(path.join(distDir, file));
    } catch (error: any) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }

  const locs = sitemapFiles.flatMap(({ xml }) => extractSitemapLocs(xml));
  if (locs.length === 0 && mirrorLocs.length === 0) return;

  // Unlike cluster sitemaps, the job sitemap family is written by the IT
  // build and deliberately contains URLs owned by the other locale shards.
  // `inspectForeignPresent` checks those URLs when a bridge file is present,
  // while preserving a missing foreign file as cross-shard output.
  // The related-search hook runs before the final sitemap-alias hook. Its
  // early job patch only needs to remove known mirrors and source-stale shard
  // entries; the alias hook below performs the sole complete dist-truth pass
  // after every page emitter has finished.
  const checkDistTruth = options.checkDistTruth !== false;
  const kept = checkDistTruth
    ? new Set(
        (await dropOverwrittenLocs(distDir, locs, {
          inspectForeignPresent: true,
          keepMissing: options.keepMissing,
          ignoreShardOwnership: options.ignoreShardOwnership,
          preserveCanonicalExemptions: true,
          dropClosedJobPages: true,
          // Source-level owners of the locales this build does not render:
          // only the producer's own allowlist, never the one recovered from
          // sitemap files (cache-hit path), so a missing registry keeps today's rule.
          foreignOwnedKeep: foreignOwnedJobLocs(),
          foreignDirectoryIndex: options.foreignDirectoryIndex,
          label: 'jobs',
        }))
          .map(normalizeLocForCanonicalCmp),
      )
    : null;
  const unserved = kept
    ? locs.filter((l) => !kept.has(normalizeLocForCanonicalCmp(l)))
    : [];
  // A cache HIT can reach this reconciler after the jobs producer's normal
  // allowlist population was skipped. Recover the current decision before
  // filtering historical shards; a null registry must never disable this
  // stale-detail guard. The allowlist is the all-locale one
  // (getJobSitemapAllowlist), so EN/DE/FR shard URLs are never mistaken for
  // stale on the IT build.
  const sourceStale = staleJobShardLocs(sitemapFiles, ensureJobSitemapAllowlist(sitemapFiles));
  const dropLocs = [...new Set([...unserved, ...mirrorLocs, ...sourceStale])];
  // One sitemap per URL. A shard restored from an earlier artifact (or written
  // by a pre-dedupe producer) can still repeat sitemap-jobs.xml entries; the
  // copy in the shard is the one removed, never the legacy one — the cache-hit
  // allowlist above is rebuilt from sitemap-jobs.xml, so emptying the legacy
  // file instead would let staleJobShardLocs wipe every shard detail URL.
  const legacyDuplicates = shardLocsListedInLegacyJobSitemap(sitemapFiles);
  if (dropLocs.length === 0 && legacyDuplicates.length === 0) return;

  let dropped = 0;
  const changedFiles: string[] = [];
  for (const { file, xml } of sitemapFiles) {
    const isCantonLocaleShard =
      isJobSitemapShardFilename(file) && !isAuthoritativeJobSitemapShardFilename(file);
    const fileDropLocs = isCantonLocaleShard && legacyDuplicates.length > 0
      ? [...dropLocs, ...legacyDuplicates]
      : dropLocs;
    const result = dropUrlBlocksByLoc(xml, fileDropLocs);
    if (result.xml === xml || result.dropped === 0) continue;
    if (isCantonLocaleShard && extractSitemapLocs(result.xml).length === 0) {
      try {
        await fs.promises.unlink(path.join(distDir, file));
      } catch (error: any) {
        if (error?.code !== 'ENOENT') throw error;
      }
      changedFiles.push(`${file} (removed-empty)`);
    } else {
      await fs.promises.writeFile(path.join(distDir, file), result.xml, 'utf-8');
      changedFiles.push(file);
    }
    dropped += result.dropped;
  }
  if (dropped > 0) {
    console.log(
      `\x1b[33m[related-search-clusters]\x1b[0m sitemap-jobs*.xml: dropped ${dropped} URL(s) not served self-canonical by dist/ ` +
      `(${unserved.length} failed the dist-truth check, ${sourceStale.length} stale source URL(s), ${mirrorLocs.length} known cross-section mirror(s), ` +
      `${legacyDuplicates.length} shard duplicate(s) of sitemap-jobs.xml, ` +
      `files=${changedFiles.join(', ')}, issue #911)`,
    );
  }
}

function foreignOwnedJobLocs(): ReadonlySet<string> | undefined {
  const allowlist = getJobSitemapAllowlist();
  if (!allowlist || allowlist.size === 0) return undefined;
  return new Set([...allowlist].map(normalizeLocForCanonicalCmp));
}

async function writeSitemap(
  distDir: string,
  allLocs: ReadonlyArray<string>,
  dateStamp: string,
  onShardWritten?: (file: string, locs: ReadonlyArray<string>) => void,
): Promise<string[]> {
  // Wait for jobsSeoPagesPlugin to flush its buffered writes (notably the
  // previousSlugs bridge HTML) before scanning dist/ HTML for canonical
  // mismatches. Vite/Rollup runs closeBundle hooks in parallel by default
  // (commit 15536b1d94 — `parallel closeBundle is now the default`), so
  // without this barrier the cluster sitemap is written while bridge files
  // are still buffered and bridge URLs whose canonical points elsewhere
  // leak into sitemap-search-clusters.xml — audit:sitemap-canonicals fails.
  const __tFlushWait = profileStart();
  await jobsSeoPagesFlushed;
  profileRecord('sw:wait-jobs-flush', __tFlushWait);
  const __tDrop = profileStart();
  const locs = await dropOverwrittenLocs(distDir, allLocs, {
    preserveCanonicalExemptions: true,
    label: 'cluster-sitemap-write',
  });
  profileRecord('sw:drop-overwritten', __tDrop);
  if (locs.length === 0) return [];

  // Clear any stale single-file legacy sitemap or shard residue from a
  // previous run that produced more shards than this one. Without this,
  // a shrinking corpus would leave dangling sitemap-search-clusters-NNN.xml
  // files referenced by the auto-discovered sitemap.xml index.
  const __tClearStale = profileStart();
  clearStaleClusterSitemaps(distDir);
  profileRecord('sw:clear-stale', __tClearStale);

  const totalShards = Math.max(1, Math.ceil(locs.length / SITEMAP_SHARD_CAP));
  const written: string[] = [];
  try {
    fs.mkdirSync(distDir, { recursive: true });
    for (let i = 0; i < totalShards; i++) {
      const __tSerialize = profileStart();
      const slice = locs.slice(i * SITEMAP_SHARD_CAP, (i + 1) * SITEMAP_SHARD_CAP);
      const entries = slice.map((loc) =>
        `  <url>\n    <loc>${loc}</loc>\n    <changefreq>daily</changefreq>\n    <priority>0.6</priority>\n  </url>`,
      ).join('\n');
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
      profileRecord('sw:serialize-xml', __tSerialize);
      const __tWriteShard = profileStart();
      const file = shardFilename(i + 1);
      fs.writeFileSync(path.join(distDir, file), xml, 'utf-8');
      profileRecord('sw:write-shard', __tWriteShard);
      written.push(file);
      onShardWritten?.(file, slice);
    }
  } catch (err) {
    console.warn('\x1b[33m[related-search-clusters]\x1b[0m sitemap write failed:', err);
    return written;
  }
  console.log(
    `\x1b[36m[related-search-clusters]\x1b[0m sharded ${locs.length} URLs into ${written.length} file(s) at ${SITEMAP_SHARD_CAP}/shard`,
  );
  const __tPatchMaster = profileStart();
  patchMasterSitemap(distDir, dateStamp, written);
  profileRecord('sw:patch-master', __tPatchMaster);
  return written;
}

/**
 * Register the cluster sitemap in `dist/sitemap.xml` (master sitemap index).
 * Idempotent: refreshes the lastmod when the entry already exists, otherwise
 * appends a new <sitemap> entry. Always re-runs even on cache hit because
 * `dist/sitemap.xml` is owned by another plugin and is regenerated each
 * build.
 */
function patchMasterSitemap(distDir: string, dateStamp: string, shardFiles: ReadonlyArray<string>): void {
  const masterPath = path.join(distDir, 'sitemap.xml');
  if (!fs.existsSync(masterPath)) return;
  if (shardFiles.length === 0) return;
  try {
    let idx = fs.readFileSync(masterPath, 'utf-8');
    // Strip any legacy single-file entry plus prior shard entries — they're
    // re-emitted below from the authoritative shardFiles list.
    idx = idx.replace(
      /\s*<sitemap>\s*<loc>https:\/\/frontaliereticino\.ch\/sitemap-search-clusters(?:-\d+)?\.xml<\/loc>\s*<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>\s*<\/sitemap>/g,
      '',
    );
    const newEntries = shardFiles
      .map(
        (file) =>
          `  <sitemap>\n    <loc>${BASE_URL}/${file}</loc>\n    <lastmod>${dateStamp}</lastmod>\n  </sitemap>`,
      )
      .join('\n');
    idx = idx.replace('</sitemapindex>', `${newEntries}\n</sitemapindex>`);
    fs.writeFileSync(masterPath, idx, 'utf-8');
  } catch (err) {
    console.warn('\x1b[33m[related-search-clusters]\x1b[0m failed to patch master sitemap:', err);
  }
  // Note: sitemapAliasPlugin runs `enforce: 'post'` AFTER us and regenerates
  // sitemap.xml entirely from a directory scan of dist/sitemap-*.xml. This
  // patch is therefore defensive — it keeps the file valid for any consumer
  // that inspects it between our write and the alias plugin's overwrite.
}

// ── Plugin entry ────────────────────────────────────────────────────────

export function relatedSearchClustersPlugin(rootDir: string): Plugin {
  registerRelatedSearchClustersProducer();
  const plugin = buildRelatedSearchClustersPlugin(rootDir);
  const emit = plugin.closeBundle as (this: unknown) => Promise<void>;
  return withPhaseInstrument('related-search-clusters', {
    ...plugin,
    async closeBundle() {
      // hubDemandLinksPlugin links these pages: release it on every exit path.
      try {
        await emit.call(this);
      } finally {
        resolveRelatedSearchClustersFlushed();
      }
    },
  });
}

function buildRelatedSearchClustersPlugin(rootDir: string): Plugin {
  return {
    name: 'related-search-clusters',
    apply: 'build',
    // Vite groups closeBundle hooks by enforce: pre → default → post.
    // The search hubs injectPageIndexIntoOrphanHub() patches come from an
    // earlier plugin, so this one joins the post group.
    enforce: 'post',
    async closeBundle() {
      finalSitemapMirrorLocs = [];
      if (process.env.SKIP_RELATED_SEARCH_CLUSTERS === '1') {
        console.log('\x1b[36m[related-search-clusters]\x1b[0m skipped via SKIP_RELATED_SEARCH_CLUSTERS');
        return;
      }

      commuterCtxCache.clear();

      const distDir = path.resolve(rootDir, 'dist');
      const startedAt = Date.now();
      const dateStamp = new Date().toISOString().slice(0, 10);
      const jobsInputAvailable = fs.existsSync(path.join(rootDir, 'data', 'jobs.json'));
      const incrementalManifests = getIncrementalManifestMap(
        rootDir,
        SUPPORTED_LOCALES.filter((locale) => shouldEmitLocale(locale)),
      );
      const incrementalManifestInputCache = incrementalManifests
        ? getIncrementalManifestInputCache(rootDir)
        : null;
      const registerIncrementalCluster = (
        locale: Locale,
        pagePath: string,
        input: RelatedClusterManifestInput,
      ) => {
        incrementalManifests?.get(locale)?.register(pagePath, 'related-search-cluster', input);
      };
      const registerIncrementalSitemapShard = (file: string, locs: ReadonlyArray<string>) => {
        // The root sitemap index and related shards are owned by the IT/main
        // build leg. Other locale shards still render cluster pages, but must
        // not claim a shared root artifact in their own manifest.
        const manifest = incrementalManifests?.get('it');
        manifest?.register(
          file,
          'related-search-sitemap',
          buildRelatedSitemapManifestInput({ locale: 'it', shardFile: file, locs }),
        );
      };
      const writeIncrementalManifests = async () => {
        // Keep the same incomplete-input guard as jobsSeoPagesPlugin: an
        // empty related snapshot must not overwrite the last complete
        // manifest when the shared jobs corpus is absent from a shard.
        if (!incrementalManifests || !jobsInputAvailable) return;
        await jobsSeoPagesFlushed;
        for (const manifest of incrementalManifests.values()) {
          const manifestPath = manifest.write(rootDir);
          const manifestData = manifest.toJSON();
          console.log(
            `\x1b[36m[related-search-clusters]\x1b[0m incremental manifest ${path.relative(rootDir, manifestPath)} ` +
            `entries=${manifestData.counts.total} kinds=${JSON.stringify(manifestData.counts.byKind)}`,
          );
        }
        logIncrementalManifestMemory(rootDir, 'final');
      };

      // Tiered emission for cluster pages (urlClass: 'gsc-keyword-landing').
      // 2026-05-28 dist: 517 k pages = 5.17 GB = 57 % of jobs-seo bucket;
      // sample shows `<main class=cluster-seo-prose>` block accounts for
      // 77 % of each page's bytes. Filter consults
      // data/evidence-index.json + data/thin-page-promotions-active.json
      // + data/url-pruning-approved-patterns.json. URL with traffic stays
      // full; URL without and matching the approved pattern becomes a
      // thin shell (HEAD preserved verbatim; main block replaced with a
      // slim h1 + ≥50-word paragraph linking back to the canonical hub).
      // SPA hydrates the filtered listing client-side from the URL.
      // See build-plugins/shared/clusterThinShell.ts.
      const trafficFilter = getTrafficEvidenceFilter(rootDir);
      const gscDemand = trafficFilter.gscDemand();
      const clusterDemandNoindexByReason: Record<string, number> = {};
      let clusterFullCount = 0;
      let clusterThinCount = 0;
      let clusterNoindexCount = 0;
      let clusterBytesSaved = 0;

      // These inputs are needed even on a cache HIT: the cache manifest is
      // shard-local, but a newly classified junk doorway can have live indexed
      // siblings emitted by another locale shard (issue #8070). Load the
      // evidence before the early return so the HIT can recalculate the full
      // retirement set. The expensive enriched/jobs inputs remain MISS-only.
      const __tLoadCandidates = profileStart();
      const candidates = filterAndDedupeCandidates(loadCandidates(rootDir));
      profileRecord('load-candidates', __tLoadCandidates);
      const __tLoadIndexed = profileStart();
      const indexedClusterUrlsByKey = loadIndexedClusterUrls(rootDir);
      profileRecord('load-indexed-cluster-urls', __tLoadIndexed);
      const __tPublished = profileStart();
      const publishedClusterKeys = loadPreviouslyEmittedClusterKeys(rootDir);
      profileRecord('load-published-cluster-keys', __tPublished);
      const junkRetirements = enumerateJunkRetirements(
        candidates,
        indexedClusterUrlsByKey,
        publishedClusterKeys,
      );

      // Cache fast path. If inputs haven't changed since the last emit,
      // restore the cluster + hub HTML + sitemap fragment from disk, run
      // the cross-plugin patches (master sitemap + hub-link injection)
      // that DEPEND on other plugins' fresh output, and skip the slow
      // matching + render loop entirely.
      //
      // Disable with RELATED_SEARCH_CLUSTERS_NO_CACHE=1 (e.g. during
      // local debugging when you want a clean re-emit). Set unconditionally
      // by every BUILD_LOCALE-sharded workflow — see the CACHE_VERSION
      // comment above (issue #4383 item 2) for why that makes cross-shard
      // cache-version staleness impossible in production.
      // The legacy all-or-nothing cache has no per-cluster input hashes. When
      // shadow manifests are enabled, run the normal context/render path so
      // every cluster can be registered without changing the emitted bytes.
      const cacheEnabled = !INCREMENTAL_MANIFEST_ENABLED
        && process.env.RELATED_SEARCH_CLUSTERS_NO_CACHE !== '1';
      const __tCacheKey = profileStart();
      const cacheKey = cacheEnabled ? computeCacheKey(rootDir) : '';
      profileRecord('cache-key', __tCacheKey);
      let invalidatedRetirementWrites: { rel: string; html: string }[] = [];
      if (cacheEnabled) {
        const __tCacheRestore = profileStart();
        const restored = await tryRestoreFromCacheAfterJobsFlush(rootDir, distDir, cacheKey);
        profileRecord('cache-restore-check', __tCacheRestore);
        if (restored) {
          // Re-run the cross-plugin patches against THIS build's dist.
          const __tCacheHitPatch = profileStart();
          for (const { locale } of restored.hubs) {
            injectPageIndexIntoOrphanHub(distDir, locale);
          }
          for (const { locale, links } of restored.svizzeraLinks ?? []) {
            patchSvizzeraSectionLanding(distDir, locale, links);
          }
          // Discover whatever shards the cache restored (legacy single-file
          // or sharded) and re-advertise them in the master sitemap.
          const restoredShards = fs.existsSync(distDir)
            ? fs.readdirSync(distDir).filter((f) =>
                new RegExp(`^${SITEMAP_SHARD_PREFIX}(?:-\\d+)?\\.xml$`).test(f),
              ).sort()
            : [];
          patchMasterSitemap(distDir, dateStamp, restoredShards);
          // issue #911: also reconcile sitemap-jobs.xml against dist/ on the
          // cache-hit path. Await the jobs flush first (the emit path gets this
          // barrier inside writeSitemap; here we must do it explicitly since we
          // skip writeSitemap entirely).
          // The cache-hit path never builds `contexts`, so register the plan
          // from the restored manifest instead. Without this the plan would
          // be missing its cluster half and every live cluster page would
          // look stale to transformHreflang — see keywordLandingPlan.ts.
          // Retirement paths are restored as FILES (the withdrawal must
          // survive a cache hit) but excluded from the plan, mirroring the
          // emit path's own omission — see `restoredKeywordLandingPaths`.
          registerKeywordLandingPaths(
            'related-search-clusters',
            restoredKeywordLandingPaths(restored.files ?? [], restored.retiredFiles ?? []),
          );
          // The same rels, declared EMITTED-but-unplanned so a live sibling of a
          // retired locale keeps its own block (issue #7756).
          registerRetiredKeywordLandingPaths(
            cacheHitRetiredLandingPaths(junkRetirements, restored.retiredFiles ?? []),
          );
          finalSitemapMirrorLocs = [...(restored.crossSectionMirrorLocs ?? [])];
          if (shouldAwaitJobsSeoPagesFlushed()) await jobsSeoPagesFlushed;
          await reconcileSitemapJobsWithDist(
            distDir,
            restored.crossSectionMirrorLocs ?? [],
            { checkDistTruth: false },
          );
          profileRecord('cache-hit-patches', __tCacheHitPatch);
          console.log(
            `\x1b[36m[related-search-clusters]\x1b[0m cache HIT (key=${cacheKey}): ${restored.emittedCount} files restored in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
          );
          printRelatedSearchProfile();
          return;
        }
        const invalidatedManifest = readCacheManifest(rootDir, cacheKey);
        invalidatedRetirementWrites = retiredManifestWrites(invalidatedManifest?.retiredFiles ?? []);
        console.log(`\x1b[36m[related-search-clusters]\x1b[0m cache MISS (key=${cacheKey}): full emit`);
      }

      if (candidates.length === 0) {
        console.log('\x1b[36m[related-search-clusters]\x1b[0m 0 candidates after filtering — nothing to emit');
        await writeIncrementalManifests();
        printRelatedSearchProfile();
        return;
      }
      // jobsSeo owns the only authoritative active-detail registry. Do not
      // render cluster anchors from the raw jobs corpus before that registry
      // is available: stale jobs otherwise become links to noindex bridges,
      // canonical overrides, or paths that the active emitter did not win.
      await jobsSeoPagesFlushed;
      const activeJobSitemapLocs = getActiveJobSitemapLocs() ?? new Set<string>();
      const __tLoadEnriched = profileStart();
      let enriched = loadEnriched(rootDir);
      profileRecord('load-enriched', __tLoadEnriched);
      const __tLoadJobs = profileStart();
      const jobs = loadJobs(rootDir);
      const floorFillSource = {
        jobs,
        activeJobSitemapLocs: getJobSitemapAllowlist() ?? activeJobSitemapLocs,
      };
      profileRecord('load-jobs', __tLoadJobs);
      const enrichedEntryCount = Object.keys(enriched).length;
      console.log(`\x1b[36m[related-search-clusters]\x1b[0m ${candidates.length} candidates, ${enrichedEntryCount} enriched entries, ${jobs.length} jobs, ${indexedClusterUrlsByKey.size} GSC-driven mirror keys, ${publishedClusterKeys.size} previously-emitted cluster keys`);
      const summaryOnly = Boolean(process.env.RELATED_SEARCH_CLUSTERS_SUMMARY_OUT);
      // Generazione del summary in parallelo (scripts/generate-related-search-
      // clusters-summary.ts): ogni processo figlio abbina SOLO i candidati dei
      // propri locali e scrive un parziale con l'indice globale del candidato,
      // cosi' il genitore ricompone il file identico byte per byte a quello
      // sequenziale. Il matching di un candidato dipende solo dai job e dal suo
      // locale, mai dagli altri candidati.
      const summaryScope = summaryOnly ? parseSummaryScope(process.env.RELATED_SEARCH_SUMMARY_SCOPE) : null;
      const candidatesInScope = summaryScope
        ? candidates.filter((candidate) => summaryScope.has(candidate.locale))
        : candidates;
      const matchingSummary = !EMIT_ALL_LOCALES && !summaryOnly
        ? loadRelatedSearchClusterSummary(rootDir, candidates, jobs)
        : null;
      if (matchingSummary) {
        console.log(
          `\x1b[36m[related-search-clusters]\x1b[0m shared matching summary loaded: foreign contexts use metadata-only rehydration`,
        );
      }

      // Inverted token index: lazy posting lists per (locale, token), shared
      // across every candidate. Memory budget is dominated by the haystack
      // cache (4 locales × ~2k jobs × ~5 KB ≈ 40 MB) plus posting lists
      // (~13.6k entries × ~100 idx avg ≈ 5 MB). Index queries are only
      // needed during the match loop below; we free both haystacks and
      // postings before the heavier render+emit phase to keep peak heap
      // down for the rest of closeBundle.
      const tokenIndex = new TokenIndex(jobs);

      // Postings pre-pass: build the per-locale haystack + 2/3-gram index
      // and resolve every token that build-contexts will need OFF the main
      // thread, one worker per locale. Profiling on run 26457892172 showed
      // bc:postings-miss = 70.7s (68% of build-contexts) — 30,715 cold
      // posting builds each costing ~2.3ms. Splitting across 4 workers (one
      // per locale) lets us reclaim ~75% of that wall-clock while the
      // build-contexts loop runs the OR/AND merges on cache hits only.
      //
      // Skip the pre-pass for very small token sets (worker spawn ~250-500ms
      // each is dead weight below the threshold) or when explicitly disabled.
      const __tPrePass = profileStart();
      const POSTINGS_PREPASS_MIN_TOKENS = 200;
      const prepassDisabled = process.env.RELATED_SEARCH_POSTINGS_PREPASS === '0';
      const tokensByLocale = new Map<Locale, Set<string>>();
      if (!prepassDisabled) {
        // The prep artifact contains exact matching metadata for every
        // foreign locale. A shard only needs posting lists for its owner;
        // the summary itself was produced once with the same full matcher.
        const prepassCandidates = matchingSummary
          ? candidates.filter((candidate) => shouldEmitLocale(candidate.locale))
          : candidatesInScope;
        for (const cand of prepassCandidates) {
          const sampleTerm = (cand.sampleTerms || [])[0] || '';
          if (!sampleTerm) continue;
          // Warm the SAME stripped tokens buildClusterContext queries (L923).
          // Seeding the raw term would build posting lists for the highest-
          // frequency boilerplate tokens ("lavoro"/"offerte"/"emploi"/"stellen")
          // — the most expensive cold builds — that the matcher never requests.
          // Both token sets: normalized (primary) and legacy (the floor).
          const tokens = [
            ...normalizeClusterQuery(sampleTerm).tokens,
            ...tokenizeQuery(stripSearchQueryBoilerplate(sampleTerm)),
          ];
          if (tokens.length === 0) continue;
          let set = tokensByLocale.get(cand.locale);
          if (!set) {
            set = new Set<string>();
            tokensByLocale.set(cand.locale, set);
          }
          for (const t of tokens) set.add(t);
        }
      }
      const totalTokens = Array.from(tokensByLocale.values()).reduce((s, set) => s + set.size, 0);
      if (!prepassDisabled && totalTokens >= POSTINGS_PREPASS_MIN_TOKENS) {
        const workerUrl = new URL('./relatedSearchPostingsWorker.mjs', import.meta.url);
        const localeKeys = Array.from(tokensByLocale.keys());
        // The worker reads, for ONE locale, the five fields of
        // relatedSearchPostingsWorker's buildJobHaystack and returns postings
        // by job INDEX, so order/length must match `jobs` exactly. The payload
        // is projected PER LOCALE inside runPrepassWorker below: only the
        // title/description that locale resolves to, never the
        // titleByLocale/descriptionByLocale maps of all locales. Cloning those
        // maps into the worker was ~80% of the payload and the transient that
        // tripped build-mem-guard during this pre-pass on the de/fr legs
        // (issue #12763, runs 40070380153 / 40057008446 / 40041643721). The
        // haystack stays byte-identical (#1290 slim projection, #2967 canton
        // tokens resolved HERE because the worker can't import the canton
        // JSON); see projectJobsForLocaleHaystack.
        const cantonSearchByJob = jobs.map((j: any) => cantonSearchTokens(j.canton ?? ''));
        // Concurrency cap on simultaneous workers. Each worker builds a FULL
        // per-locale 2/3-gram inverted index (~hundreds of MB for ~11k jobs)
        // that lives until the worker exits. Spawning all 4 locales at once
        // (the old Promise.all) stacked 4 of those indexes on top of the
        // already-~9.7 GB build heap → systemd-oomd SIGTERM (exit 143) on the
        // 16 GB runner — a kernel-level OOM, no V8 "heap limit" line. Batching
        // keeps at most PREPASS_CONCURRENCY worker indexes resident at a time;
        // output is byte-identical (results are seeded into the same
        // tokenIndex), the only cost is ~tens of seconds of pre-pass wall-time
        // when locales run in batches instead of fully parallel. Env override
        // RELATED_SEARCH_PREPASS_CONCURRENCY lets us drop to 1 (max safety) or
        // raise it again if runner headroom returns, with no code change.
        const PREPASS_CONCURRENCY = Math.max(
          1,
          Number(process.env.RELATED_SEARCH_PREPASS_CONCURRENCY) || 2,
        );
        // Tokens looked up in the distinct words of the corpus
        // (relatedSearchPostingsCore.mjs): identical entries, less work.
        // Repository-variable opt-in; unset keeps the dense path.
        const prepassSparse = process.env.RELATED_SEARCH_POSTINGS_SPARSE === '1';
        type PrepassResult = {
          locale: Locale;
          entries: Array<{ token: string; list: number[] }>;
          timings?: Record<string, number>;
        };
        // Per-locale payload size, printed with each pre-pass line so a deploy
        // log shows whether the worker clone grew back (issue #12763).
        const prepassPayloadChars = new Map<Locale, number>();
        const runPrepassWorker = (workerLocale: Locale) => {
          const localeTokens = Array.from(tokensByLocale.get(workerLocale) as Set<string>);
          const projected = projectJobsForLocaleHaystack(jobs, workerLocale, cantonSearchByJob);
          prepassPayloadChars.set(workerLocale, projected.payloadChars);
          return new Promise<PrepassResult>(
            (resolve, reject) => {
              const worker = new Worker(workerUrl, {
                workerData: { jobs: projected.jobs, locale: workerLocale, tokens: localeTokens, sparse: prepassSparse },
              });
              // Resolve on 'exit', NOT 'message': the worker holds its full
              // per-locale gram index (~hundreds of MB) in memory until it tears
              // down. Resolving on 'message' would let the next batch spawn while
              // this batch's workers are still resident → up to 2×concurrency
              // indexes overlapping at the OOM ceiling (worst case = the original
              // all-at-once spawn, defeating the cap). Gating on 'exit' makes the
              // reclamation airtight: batch N is fully torn down before N+1
              // allocates. The message payload is captured first, then surfaced
              // once the worker has exited cleanly.
              let payload: PrepassResult | null = null;
              worker.once('message', (msg) => {
                payload = msg;
              });
              worker.once('error', reject);
              worker.once('exit', (code) => {
                if (code !== 0) {
                  reject(new Error(`relatedSearchPostingsWorker exited with code ${code}`));
                } else if (!payload) {
                  reject(new Error('relatedSearchPostingsWorker exited without posting a result'));
                } else {
                  resolve(payload);
                }
              });
            },
          );
        };
        let seededCount = 0;
        for (let i = 0; i < localeKeys.length; i += PREPASS_CONCURRENCY) {
          const batch = localeKeys.slice(i, i + PREPASS_CONCURRENCY);
          const batchResults = await Promise.all(batch.map(runPrepassWorker));
          // Seed per-batch so each worker's transient gram index is reclaimed
          // (worker exit) before the next batch spawns.
          for (const r of batchResults) {
            tokenIndex.seedPostings(r.locale, r.entries);
            seededCount += r.entries.length;
            if (r.timings) {
              const t = r.timings;
              // Bench-only digest of the seeded postings: a dense and a sparse
              // variant of the same sha must print the same value per locale.
              const digest = process.env.BUILD_BENCH === '1'
                ? ` digest=${crypto.createHash('sha1').update(JSON.stringify(r.entries)).digest('hex').slice(0, 16)}`
                : '';
              console.log(
                `\x1b[36m[related-search-clusters]\x1b[0m postings pre-pass ${r.locale}: tokens=${r.entries.length} haystacks_ms=${Math.round(t.haystacks ?? 0)} index_ms=${Math.round(t.index ?? 0)} resolve_ms=${Math.round(t.resolve ?? 0)} payload_chars=${prepassPayloadChars.get(r.locale) ?? 0} mode=${prepassSparse ? 'sparse' : 'dense'}${digest}`,
              );
            }
          }
        }
        console.log(
          `\x1b[36m[related-search-clusters]\x1b[0m postings pre-pass: ${localeKeys.length} worker(s) seeded ${seededCount} token postings (concurrency ${PREPASS_CONCURRENCY}, mode ${prepassSparse ? 'sparse' : 'dense'})`,
        );
      }
      profileRecord('postings-prepass', __tPrePass);

      const contexts: ClusterContext[] = [];
      const releaseMatchingInputs = (label: string): void => {
        const contextCount = contexts.length;
        const jobCount = jobs.length;
        const heapBeforeRelease = process.memoryUsage().heapUsed;
        contexts.length = 0;
        // TokenIndex.clear() drops its postings and haystack maps, but the
        // index still points at this array. Empty it only after rendering has
        // finished so the final GC can reclaim the full raw-job corpus.
        jobs.length = 0;
        // Context emission is the last reader of this locale-independent
        // enrichment map. Replace the binding instead of allocating an
        // Object.keys array and deleting every retained entry individually.
        enriched = Object.create(null);
        const gcAvailable = forceGc();
        const heapAfterRelease = process.memoryUsage().heapUsed;
        const heapDeltaMb = gcAvailable
          ? Math.round((heapBeforeRelease - heapAfterRelease) / 1048576)
          : 'n/d';
        console.log(
          `[related-search-clusters] ${label} matching inputs released `
          + `contexts=${contextCount} jobs=${jobCount} enriched_entries=${enrichedEntryCount} `
          + `heap_gc_delta_mb=${heapDeltaMb}`,
        );
      };
      const __tContextBuild = profileStart();
      const contextStartedAt = Date.now();
      let processedContexts = 0;
      const contextGcEnabled = isRelatedSearchContextGcEnabled(process.env.RELATED_SEARCH_CONTEXT_GC_CHECKPOINTS);
      const contextGcCounters = createRelatedSearchContextGcCounters();
      const contextGuardCeilingMb = resolveThresholds().rssCeilingMb;
      const contextAnonGuardCeilingMb = Number.isFinite(contextGuardCeilingMb) && contextGuardCeilingMb > 0
        ? contextGuardCeilingMb
        : null;
      let contextSampledPeakHeapMb = 0;
      let contextSampledPeakRssMb = 0;
      let contextLastGcHeapUsedBytes: number | null = null;
      let contextLastGcAnonFootprintMb: number | null = null;
      for (const cand of candidatesInScope) {
        // Single pass, on purpose. #11971 probed each candidate up to the
        // indexability floor and rebuilt the ones that reached it, assuming
        // most stay below. In production the phase doubled instead: on the FR
        // shard, 349,397 contexts took 3,969 s in run 37543459577 (before) and
        // were at 7,771 s with 29k still to go in run 37623979411 (after), same
        // corpus and heap. A candidate above the floor is matched twice, and
        // the probe runs the occupation filter on every OR hit rather than on
        // the top-scored ones. The probe API stays (covered by
        // tests/related-search-cluster-probe-equivalence.test.ts) for whoever
        // re-measures it against a full shard before wiring it back.
        // Every locale still needs context metadata for cross-locale links,
        // path planning, sitemap decisions and the locale hubs. When the
        // shared summary is present, the non-owned locales rehydrate those
        // exact facts without retaining or rematching their RawJob rows.
        const summaryEntry = matchingSummary && !shouldEmitLocale(cand.locale)
          ? matchingSummary.get(`${cand.locale}::${cand.slug}`)
          : undefined;
        const ctx = summaryEntry !== undefined
          ? (summaryEntry === null ? null : buildClusterContextFromSummary(cand, summaryEntry, floorFillSource))
          : buildClusterContext(cand, tokenIndex, jobs, {
              retainMatchingJobs: summaryOnly ? false : shouldEmitLocale(cand.locale),
              captureFloorFillMatches: summaryOnly,
              activeJobSitemapLocs: shouldEmitLocale(cand.locale)
                ? activeJobSitemapLocs
                : floorFillSource.activeJobSitemapLocs,
            });
        if (ctx) contexts.push(ctx);
        if (++processedContexts % 10_000 === 0) {
          console.log(`[related-search-clusters] contexts ${processedContexts}/${candidatesInScope.length} elapsed_ms=${Date.now() - contextStartedAt} heap_mb=${Math.round(process.memoryUsage().heapUsed / 1048576)}`);
        }
        // Run 425899 reached ~12 GB heap during context matching. Its first
        // 2,500-context checkpoint reclaimed 1.2 GB left by preceding SEO
        // phases, but later forced collections reclaimed only 4–42 MB and
        // stretched the loop from 59s to 378s. Keep bounded checkpoints, but
        // collect only after 512 MB of heap/anon growth or near the build
        // memory guard ceiling.
        if (shouldForceRelatedSearchContextGc(processedContexts)) {
          const sample = process.memoryUsage();
          const anonSample = readSelfAnonMb();
          const anonFootprintMb = anonSample === null
            ? null
            : anonSample.rssMb + anonSample.swapMb;
          contextSampledPeakHeapMb = Math.max(contextSampledPeakHeapMb, Math.round(sample.heapUsed / 1048576));
          contextSampledPeakRssMb = Math.max(contextSampledPeakRssMb, Math.round(sample.rss / 1048576));
          recordRelatedSearchContextGcSample(contextGcCounters);
          const gcDecision = decideRelatedSearchContextGc(
            sample.heapUsed,
            contextLastGcHeapUsedBytes,
            anonFootprintMb,
            contextLastGcAnonFootprintMb,
            contextAnonGuardCeilingMb,
          );
          if (contextGcEnabled && gcDecision.shouldCollect) {
            if (forceGc()) {
              recordRelatedSearchContextGcCollection(contextGcCounters);
              const afterGc = process.memoryUsage();
              const afterGcAnon = readSelfAnonMb();
              contextLastGcHeapUsedBytes = afterGc.heapUsed;
              contextLastGcAnonFootprintMb = afterGcAnon === null
                ? null
                : afterGcAnon.rssMb + afterGcAnon.swapMb;
              const heapFreedMb = Math.max(0, Math.round((sample.heapUsed - afterGc.heapUsed) / 1048576));
              console.log(
                `[related-search-clusters] context GC ${processedContexts}/${candidatesInScope.length} reason=${gcDecision.reason} heap_freed_mb=${heapFreedMb} heap_mb=${Math.round(afterGc.heapUsed / 1048576)} rss_mb=${Math.round(afterGc.rss / 1048576)} anon_mb=${contextLastGcAnonFootprintMb ?? 'n/d'} samples=${contextGcCounters.samples} collections=${contextGcCounters.collections}`,
              );
            } else {
              console.log(
                `[related-search-clusters] context GC ${processedContexts}/${candidatesInScope.length} result=unavailable reason=${gcDecision.reason}+force_gc_unavailable heap_mb=${Math.round(sample.heapUsed / 1048576)} rss_mb=${Math.round(sample.rss / 1048576)} anon_mb=${anonFootprintMb ?? 'n/d'} samples=${contextGcCounters.samples} collections=${contextGcCounters.collections}`,
              );
            }
          } else if (gcDecision.usedHeapOnlyFallback || gcDecision.reason.includes('unavailable')) {
            console.log(
              `[related-search-clusters] context GC ${processedContexts}/${candidatesInScope.length} result=${contextGcEnabled ? 'skipped' : 'disabled'} reason=${gcDecision.reason} heap_mb=${Math.round(sample.heapUsed / 1048576)} rss_mb=${Math.round(sample.rss / 1048576)} anon_mb=${anonFootprintMb ?? 'n/d'} samples=${contextGcCounters.samples} collections=${contextGcCounters.collections}`,
            );
          }
        }
      }
      console.log(
        `[related-search-clusters] context memory sampled_peak_heap_mb=${contextSampledPeakHeapMb} sampled_peak_rss_mb=${contextSampledPeakRssMb} samples=${contextGcCounters.samples} collections=${contextGcCounters.collections} gc_checkpoints=${contextGcEnabled ? 'enabled' : 'disabled'}`,
      );
      profileRecord('build-contexts', __tContextBuild);
      console.log(`\x1b[36m[related-search-clusters]\x1b[0m ${contexts.length} clusters survived match-≥${MIN_MATCHING_JOBS} filter`);
      tokenIndex.clear(); // GC haystacks + posting lists before the render/emit loop runs
      // The `.clear()` above only drops references — nothing forces V8 to
      // actually reclaim the haystack cache + posting lists (~45 MB, see
      // TokenIndex comment above) before the render/emit loop starts
      // allocating its own working set. Explicit gc() here mirrors the
      // established jobsSeoPagesPlugin.ts pattern (clear a dead big
      // structure, then force-collect it immediately) and is one of the
      // sibling fixes for the build-locale(it) OOM incident (runs
      // 29867257038 / 29881848735) — see staticPagesPlugin.ts /
      // borderMunicipalityPagesPlugin.ts for the other two. Deliberately
      // NOT placed inside the per-cluster loop below: that loop already has
      // its own tuned backpressure (`awaitDrainSlot(2)` every 2000 iters,
      // see the comment there) after a PREVIOUS regression where extra heap
      // pressure inside this exact loop doubled per-page render time
      // (0.59 ms → 1.18 ms, run 26490352942) — adding a blocking full-GC on
      // top of that tuned mechanism risks reintroducing the same class of
      // wall-time regression instead of a clean memory win.
      forceGc();

      const summaryOutput = process.env.RELATED_SEARCH_CLUSTERS_SUMMARY_OUT;
      if (summaryOutput) {
        const __tSummaryWrite = profileStart();
        const partialOut = process.env.RELATED_SEARCH_SUMMARY_PARTIAL_OUT;
        if (summaryScope && partialOut) {
          writeRelatedSearchClusterSummaryPartial(rootDir, partialOut, candidates, jobs, contexts, summaryScope);
        } else {
          writeRelatedSearchClusterSummary(rootDir, summaryOutput, candidates, jobs, contexts);
        }
        profileRecord('summary-write', __tSummaryWrite);
        const contextCount = contexts.length;
        const skippedCount = candidates.length - contextCount;
        const jobCount = jobs.length;
        console.log(
          `\x1b[36m[related-search-clusters]\x1b[0m wrote shared matching summary: ${contextCount} contexts, ${skippedCount} skipped, ${jobCount} jobs, ${summaryOutput}`,
        );
        releaseMatchingInputs('summary');
        printRelatedSearchProfile();
        return;
      }

      if (contexts.length === 0) {
        await writeIncrementalManifests();
        releaseMatchingInputs('empty');
        printRelatedSearchProfile();
        return;
      }

      // Register every path this build plans to emit — canonical + legacy
      // mirrors, for ALL locales, not just the one this shard renders. The
      // loop below skips non-owned locales, but the plan must stay complete:
      // it is what `transformHreflang` uses to tell a live keyword landing
      // from one left over in the incremental `dist/` (see
      // shared/keywordLandingPlan.ts). Cheap: string paths only, derived from
      // the same `buildClusterPath` the emit uses, so plan and emit cannot
      // drift.
      const __tPlan = profileStart();
      const plannedPaths: string[] = [];
      for (const ctx of contexts) {
        const loc = ctx.candidate.locale;
        plannedPaths.push(buildClusterPath(loc, ctx.candidate.slug, ctx.cantonGroup));
        for (const mirrorCanton of [ctx.legacyCantonGroup, 'TI']) {
          if (mirrorCanton === AGGREGATE_KEY) continue;
          plannedPaths.push(buildClusterPath(loc, ctx.candidate.slug, mirrorCanton));
        }
        const extras = indexedClusterUrlsByKey.get(`${loc}::${ctx.candidate.slug}`);
        if (extras) for (const p of extras) plannedPaths.push(p);
      }
      // The plan is complete for every locale. Normalise it for registration,
      // but scope the fail-fast collision guard to the locale this shard owns:
      // a different shard may legitimately own the other half of the plan.
      const retirementGuardInputs = prepareRetirementGuardInputs(junkRetirements, plannedPaths);
      assertRetirementsDisjointFromPlan(
        retirementGuardInputs.guardRetirements,
        retirementGuardInputs.guardPlannedPaths,
      );
      const invalidatedRetirementPaths = invalidatedRetirementWrites.map((write) =>
        landingPathFromDistRelative(write.rel));
      const guardInvalidatedRetirementPaths = invalidatedRetirementPaths.filter((retiredPath) =>
        shouldEmitLocale(localeOfDistPath(retiredPath, '')),
      );
      assertManifestRetirementsDisjointFromPlan(
        guardInvalidatedRetirementPaths,
        retirementGuardInputs.guardPlannedPaths,
      );
      registerKeywordLandingPaths(
        'related-search-clusters',
        retirementGuardInputs.normalizedPlannedPaths,
      );
      const plannedPathCount = plannedPaths.length;
      // The authoritative registry copied these paths into its Set. Drop the
      // staging arrays before building cross-locale maps and emitting pages;
      // the normalized/guard projections duplicate up to a million paths.
      plannedPaths.length = 0;
      retirementGuardInputs.normalizedPlannedPaths.length = 0;
      retirementGuardInputs.guardPlannedPaths.length = 0;
      // Reclaim the raw path strings before rendering thousands of pages; the
      // registry owns its own normalized Set and no longer needs these arrays.
      forceGc();
      // Withdrawals are EMITTED, just never advertised: declaring them keeps
      // the hreflang gate from reading "unplanned" as "written nowhere" and
      // stripping the whole block off every live sibling (issue #7756). All
      // locales, not just this shard's — the IT shard has to know the FR
      // withdrawal exists to keep the alternate pointing at it.
      registerRetiredKeywordLandingPaths([
        ...junkRetirements.flatMap((r) => r.paths),
        ...invalidatedRetirementPaths,
      ]);
      profileRecord('register-landing-plan', __tPlan);
      console.log(
        `\x1b[36m[related-search-clusters]\x1b[0m registered ${plannedPathCount} planned keyword-landing path(s) (plan total ${keywordLandingPlanSize()})`,
      );

      // Decide every context before grouping. The same decision drives the
      // owner render, the locale-shard sitemap skip, and this reciprocal map;
      // a noindex or non-canonical variant must never become an hreflang
      // member and force the manifest pass to strip the whole family.
      const emissionByCtx = new Map<ClusterContext, ClusterEmissionDecision>();
      const byClusterFamily = new Map<string, Map<Locale, ClusterContext>>();
      const familyKeyByCtx = new Map<ClusterContext, string>();
      const __tClusterDecide = profileStart();
      for (const ctx of contexts) {
        // Read before any decision: the floor, the related links and the
        // renderer all go through isClusterBelowFloor on this same object.
        markReachedSitemap(ctx, trafficFilter);
        const emission = decideClusterEmission({
          ctx,
          locale: ctx.candidate.locale,
          enriched: enriched[`${ctx.candidate.locale}::${ctx.candidate.slug}`],
          indexedClusterUrlsByKey,
          trafficFilter,
          demand: gscDemand,
        });
        emissionByCtx.set(ctx, emission);
      }
      profileRecord('cluster-decide', __tClusterDecide);

      const __tGroupHreflang = profileStart();
      for (const ctx of contexts) {
        const emission = emissionByCtx.get(ctx);
        if (!emission) {
          throw new Error(`missing cached cluster emission decision for ${ctx.candidate.locale}::${ctx.candidate.slug}`);
        }
        const key = getRelatedSearchClusterFamilyKey(ctx.candidate);
        if (!key) continue;
        if (
          !hasSelfCanonicalClusterUrl(ctx, enriched[`${ctx.candidate.locale}::${ctx.candidate.slug}`])
          || !emission.sitemapEligible
        ) {
          continue;
        }
        familyKeyByCtx.set(ctx, key);
        let inner = byClusterFamily.get(key);
        if (!inner) {
          inner = new Map();
          byClusterFamily.set(key, inner);
        }
        const current = inner.get(ctx.candidate.locale);
        if (!current || preferHreflangVariant(ctx, current)) {
          inner.set(ctx.candidate.locale, ctx);
        }
      }
      profileRecord('group-hreflang', __tGroupHreflang);

      // Group by locale + city for related-link suggestions.
      const __tGroupRelated = profileStart();
      const byLocale = new Map<Locale, ClusterContext[]>();
      const byLocaleCity = new Map<Locale, Map<string, ClusterContext[]>>();
      for (const ctx of contexts) {
        const arr = byLocale.get(ctx.candidate.locale) || [];
        arr.push(ctx);
        byLocale.set(ctx.candidate.locale, arr);
        if (ctx.city) {
          let inner = byLocaleCity.get(ctx.candidate.locale);
          if (!inner) {
            inner = new Map();
            byLocaleCity.set(ctx.candidate.locale, inner);
          }
          const cityArr = inner.get(ctx.city) || [];
          cityArr.push(ctx);
          inner.set(ctx.city, cityArr);
        }
      }
      profileRecord('group-related-links', __tGroupRelated);

      const collector = new WriteCollector({ distDir, pluginName: 'relatedSearchClustersPlugin' });
      const sitemapLocs: string[] = [];
      const emittedFiles: string[] = []; // dist-relative paths for cache save
      // Subset of `emittedFiles` that are junk-doorway withdrawals: cached and
      // restored like any other file, but never part of the keyword-landing
      // plan on either build path (issue #7316).
      const retiredFiles: string[] = [];
      // Legacy per-canton mirror loc URLs (canonical → Svizzera) we overwrite in
      // dist/. Collected during the emit loop, persisted to the cache manifest,
      // and dropped from sitemap-jobs.xml after jobs flush (issue #911).
      const crossSectionMirrorLocs: string[] = [];
      const cachedHubs: { locale: Locale; url: string }[] = [];
      // Top-N ranked cluster links per locale for the aggregate Svizzera
      // section landing bridge (issue #4400). Collected during the
      // per-locale hub loop below, persisted to the cache manifest.
      const svizzeraLinksByLocale: { locale: Locale; links: { label: string; path: string }[] }[] = [];

      // ── Retired junk doorways (issue #7316) ───────────────────────────
      //
      // Overwrite, deliberately NOT skip-if-exists: the stale doorway IS the
      // file we are here to replace (`cantonOrphanRedirectsPlugin` skips an
      // existing file because it bridges a path another plugin owns — this
      // path is this plugin's own, and the old bytes are the defect).
      //
      // Nothing is pushed to `sitemapLocs`, to `crossSectionMirrorLocs` or to
      // the keyword-landing plan: a withdrawn URL is not a landing this build
      // advertises, and leaving it out of the plan is what makes
      // `transformHreflang` strip any alternate still pointing at it.
      // `emittedFiles` DOES get them, so a cache-hit restore reproduces the
      // withdrawal instead of resurrecting the doorway.
      const __tRetire = profileStart();
      const retirementHtmlByLocale = new Map<Locale, string>();
      const retiredFileSet = new Set<string>();
      let retiredPathCount = 0;
      let retiredSlugCount = 0;
      // A cache invalidation can leave the current candidate set without the
      // slug that produced an old retirement. Carry the exact manifest rels
      // through this emit too, so saveToCache cannot forget the withdrawal on
      // the next build.
      for (const write of invalidatedRetirementWrites) {
        const outFile = path.join(distDir, write.rel);
        collector.add(outFile, write.html);
        emittedFiles.push(write.rel);
        retiredFiles.push(write.rel);
        retiredFileSet.add(write.rel);
      }
      for (const retirement of junkRetirements) {
        // Same locale-shard rule as the cluster loop: only the shard that owns
        // the locale writes its HTML.
        if (!shouldEmitLocale(retirement.locale)) continue;
        let html = retirementHtmlByLocale.get(retirement.locale);
        if (html === undefined) {
          html = buildJunkRetirementHtml(retirement.locale);
          retirementHtmlByLocale.set(retirement.locale, html);
        }
        retiredSlugCount++;
        for (const retiredPath of retirement.paths) {
          // Both halves of the published pair: `<path>/index.html` and the
          // flat `<path>.html` sibling the no-slash URL is served from
          // (issue #7751) — see `junkRetirementWrites`.
          for (const write of junkRetirementWrites(retiredPath, html)) {
            const outFile = path.join(distDir, write.rel);
            const rel = path.relative(distDir, outFile);
            // Tagged so the cache-hit path can restore the file WITHOUT
            // registering it as a planned keyword landing (issue #7316).
            // The flat sibling MUST be tagged too: `landingPathFromDistRelative`
            // maps `<path>.html` and `<path>/index.html` to the SAME landing
            // path, so an untagged flat would re-plan the withdrawal as a live
            // keyword landing on every cache HIT.
            if (retiredFileSet.has(rel)) continue;
            collector.add(outFile, write.html);
            emittedFiles.push(rel);
            retiredFiles.push(rel);
            retiredFileSet.add(rel);
          }
          // Same backpressure cadence as the per-cluster loop: bound the
          // in-flight write closures instead of queueing tens of thousands.
          if (++retiredPathCount % 2000 === 0) await collector.awaitDrainSlot(2);
        }
      }
      profileRecord('retire-junk-doorways', __tRetire);
      console.log(
        `\x1b[36m[related-search-clusters]\x1b[0m ${retiredPathCount} junk doorway page(s) retired ` +
        `(${retiredSlugCount} slug(s) × canonical + legacy/indexed mirrors, 200 + noindex,follow → hub)`,
      );

      // ── Per-cluster pages ─────────────────────────────────────────────
      //
      // NOTE: PR #382 attempted a worker_threads parallel path (see helper
      // `renderClustersInParallel` below + sibling `*RenderWorker.mjs`).
      // It failed in CI with ERR_MODULE_NOT_FOUND because tsx in
      // `--import` mode can't resolve extension-less relative imports
      // (`./batchWrite`, `./constants`, etc.) when the worker dynamic-
      // imports this plugin file. postWalkWorker works because
      // flatHtmlRedirectPlugin.ts has zero relative imports — this plugin
      // has ~15 transitive .ts deps. Proper fix requires extracting
      // renderClusterPage into a standalone module with explicit `.ts`
      // imports (deferred). For now we keep the sequential loop.
      let __renderClusterCounter = 0;
      for (const ctx of contexts) {
        // Backpressure every 2000 iterations — relatedSearchClustersPlugin
        // emits ~360k files (180k cluster pages × 2 [index.html + flat]).
        // Without this, WriteCollector closures pile up the same way they
        // did in jobsSeoPagesPlugin pre-PR #628: render-cluster-page
        // measured 1.18 ms avg in run 26490352942 (~213 s total), doubled
        // from the 0.59 ms / 106 s baseline because heap pressure under
        // the 12 GB cap forced V8 into constant scavenges. Capping
        // in-flight at 2 keeps pending HTML closures bounded → V8 GC has
        // less to chase → per-page render returns to baseline speed.
        if (++__renderClusterCounter % 2000 === 0) {
          await collector.awaitDrainSlot(2);
        }
        const __tRenderCluster = profileStart();
        const locale = ctx.candidate.locale;
        // Locale-shard render-skip (BUILD_LOCALE, LOCALE-SHARD-BUILD-PLAN Fase 0):
        // for a locale this shard is NOT emitting, skip the expensive
        // renderClusterPage + collector writes (the bulk of this plugin's
        // ~264s). Still record the canonical + legacy-mirror locs CHEAPLY
        // (string-only via buildClusterPath, no render) so the it/main shard —
        // which owns sitemap-search-clusters.xml and the sitemap-jobs.xml
        // mirror-drop patch (issue #911) — keeps a complete cross-locale set.
        // No-op in the default all-locale build (shouldEmitLocale always true).
        if (!shouldEmitLocale(locale)) {
          // This shard writes no HTML for `locale`, so `dropOverwrittenLocs`
          // cannot vet what we push here — its cross-shard branch keeps
          // non-owned locs unconditionally, and correctly so (removing that
          // KEEP would truncate the merged sitemap to IT-only). Whatever this
          // branch pushes SHIPS. It therefore reads the same cached decision
          // the owning shard uses instead of re-deriving a subset of it: that
          // re-derivation is what leaked 31,624 below-floor
          // bridges in run 29636707053 and 106,276 inert-band URLs in run
          // 31077435060. The prepass above has already computed the shared
          // decision, so this path reads the same result as the owner.
          const __skEmission = emissionByCtx.get(ctx);
          if (!__skEmission) {
            throw new Error(`missing cached cluster emission decision for ${ctx.candidate.locale}::${ctx.candidate.slug}`);
          }
          if (__skEmission.sitemapEligible) sitemapLocs.push(__skEmission.loc);
          for (const mp of __skEmission.mirrorPaths) {
            crossSectionMirrorLocs.push(`${BASE_URL}${mp.replace(/\/+$/, '')}/`);
          }
          continue;
        }
        const altKey = familyKeyByCtx.get(ctx);
        const altMap = altKey ? byClusterFamily.get(altKey) : undefined;
        // Only the selected representative can own this locale in the
        // reciprocal set. Ambiguous same-locale siblings emit no hreflang;
        // otherwise their self reference would have to point at a different
        // canonical URL and break the return-link invariant.
        const isLocaleRepresentative = altMap?.get(ctx.candidate.locale) === ctx;
        const hreflang = altMap && isLocaleRepresentative
          ? Array.from(altMap.entries()).map(([loc, otherCtx]) => ({
              locale: loc,
              url: `${BASE_URL}${buildClusterPath(loc, otherCtx.candidate.slug, otherCtx.cantonGroup)}`,
            }))
          : [];

        const cityIdx = byLocaleCity.get(locale);
        const sameCityList = (ctx.city && cityIdx?.get(ctx.city)) || [];
        const related = selectRelatedClusterLinks(ctx, sameCityList, enriched);

        const enrichedKey = `${locale}::${ctx.candidate.slug}`;
        const out = renderClusterPage({
          ctx,
          enriched: enriched[enrichedKey],
          hreflang,
          related,
          distDir,
          dateStamp,
          activeJobSitemapLocs,
        });

        // Tiered emission decision per cluster context. The canonical HTML
        // feeds the canonical page and flat bridge; mirrors use a copy with
        // hreflang removed because their canonical points to the aggregate
        // locale page. We decide indexability once and apply it uniformly.
        // PR #743 fix: the mirror set is computed BEFORE the
        // decision and every candidate path goes through `decideMulti` —
        // GSC + GA4 attribute traffic to the legacy mirror (typically
        // `/cerca-lavoro-ticino/ricerca-X/`), not the freshly-promoted
        // Svizzera canonical, so checking only `out.urlPath` would
        // false-negative on essentially every cluster with real traffic.
        // PR #749 adds cross-locale probes on top. All of it — mirrors,
        // probes, `primaryPath`, and the resulting indexability — now lives in
        // `decideClusterEmission`, which the locale-shard skip path above calls
        // with the same arguments. Nothing about "is this page noindex, and may
        // its URL enter a sitemap" is decided at this call site anymore.
        //
        // The indexability decision was computed once in the prepass above;
        // this path reuses it so the reciprocal map, sitemap and HTML robots
        // directive cannot drift. Timed (issue #5130 follow-up, AGENTS.md #6).
        // `render-cluster-page`
        // measured 111,523 ms over 80,368 pages on run 31036546298 as ONE
        // opaque bucket covering render + decide + thin conversion, and
        // `cluster tier: full=5601 thin=74767` says 93% take the thin path — so
        // buildClusterThinHtml re-scans a freshly-built document on more than
        // nine pages out of ten with no timer of its own.
        const __clEmission = emissionByCtx.get(ctx);
        if (!__clEmission) {
          throw new Error(`missing cached cluster emission decision for ${enrichedKey}`);
        }
        const __clMirrorPaths = __clEmission.mirrorPaths;
        const __clDecision = __clEmission.decision;
        const __clAction: 'full' | 'thin' = __clDecision.action === 'thin' ? 'thin' : 'full';
        // Inert band (issue #5168): zero traffic evidence in any source AND
        // discoverable for at least `noindexMinAgeDays`. These leave the index
        // but stay crawlable (`follow`) — internal link equity and the SPA
        // navigation value survive, and no URL 404s, so nothing breaks for a
        // visitor or for an inbound link. The band is sized entirely by the
        // threshold in data/url-pruning-approved-patterns.json.
        //
        // Drives the robots rewrite and the enrichment spend only. Sitemap
        // membership reads `sitemapEligible`, which also covers the below-floor
        // bridge — a page that is already noindex from its own template and
        // must not be rewritten a second time.
        // P1 demand gate: same rewrite, same contract (200 + noindex,follow,
        // links kept). A below-floor bridge is noindex from its own template;
        // rewriting it again is a no-op.
        const __clNoindex = __clEmission.inertBand || __clEmission.insufficientDemand;
        if (__clEmission.insufficientDemand) {
          clusterDemandNoindexByReason[__clEmission.demandReason] =
            (clusterDemandNoindexByReason[__clEmission.demandReason] ?? 0) + 1;
        }
        // Enrichment is spent only where it can still pay: a page leaving the
        // index gains nothing from more prose, while the thin pages that stay
        // indexed are exactly the residual near-duplicate surface. Same reason
        // the byte cost lands on ~half the thinned set instead of all of it.
        //
        // `cluster-thin` covers the whole post-render document surgery — the
        // thin conversion AND the robots-meta rewrite — because both re-scan
        // the freshly-built HTML and both are candidates for the same fix.
        const __tClThin = profileStart();
        const __clThinned = __clAction === 'thin'
          ? buildClusterThinHtml(out.html, locale, { enrich: !__clNoindex })
          : out.html;
        const __clBeforeThin = appendRelatedSearchClusterFloorFillSection(
          out.html,
          locale,
          ctx.floorFillJobs,
          activeJobSitemapLocs,
        );
        const __clWithFloorFill = appendRelatedSearchClusterFloorFillSection(
          __clThinned,
          locale,
          ctx.floorFillJobs,
          activeJobSitemapLocs,
        );
        const __clHtml = declareClusterNoindex(__clWithFloorFill, __clEmission);
        const __clMirrorHtml = __clMirrorPaths.size > 0
          ? stripHreflangForClusterMirror(__clHtml).replace(
              '</head>',
              ` ${RELATED_SEARCH_MIRROR_MARKER}\n </head>`,
            )
          : __clHtml;
        profileRecord('cluster-thin', __tClThin);
        const __clDelta = __clAction === 'thin' ? __clBeforeThin.length - __clHtml.length : 0;
        if (__clAction === 'thin') clusterThinCount++; else clusterFullCount++;
        if (__clNoindex) clusterNoindexCount++;

        if (incrementalManifests) {
          const clusterManifestInput = buildRelatedClusterManifestInput({
            slug: ctx.candidate.slug,
            title: buildClusterTitle(ctx.keyword, ctx.city, locale),
            locale,
            canton: ctx.cantonGroup,
            matchingJobs: ctx.matchingJobs,
            floorFillJobs: ctx.floorFillJobs,
            enriched: enriched[enrichedKey],
            emission: {
              action: __clAction,
              belowFloor: __clEmission.belowFloor,
              noindex: __clEmission.noindex,
              sitemapEligible: __clEmission.sitemapEligible,
            },
            related,
            hreflang,
            inputCache: incrementalManifestInputCache,
          });
          // The manifest tracks logical pages, like jobsSeoPagesPlugin: the
          // flat `.html` sibling is a serving bridge, while each canonical or
          // legacy mirror has its own URL/path and is registered separately.
          registerIncrementalCluster(locale, out.urlPath, clusterManifestInput);
          for (const mirrorPath of __clMirrorPaths) {
            registerIncrementalCluster(locale, mirrorPath, clusterManifestInput);
          }
        }

        const indexPath = path.join(distDir, out.urlPath, 'index.html');
        const flatPath = path.join(distDir, out.urlPath.replace(/\/+$/, '') + '.html');
        collector.add(indexPath, __clHtml);
        clusterBytesSaved += __clDelta;
        // Emit the flat .html as a redirect bridge directly: postWalkCoordinator
        // would otherwise read this file (~30 KB), build the same bridge from
        // the sibling, and rewrite (~500 B). Pre-emitting the bridge cuts
        // ~52k × 30 KB writes here AND post-walk's `html === original` guard
        // skips the rewrite. Trims ~30-50 s off closeBundle.
        const slashUrl = `${BASE_URL}${out.urlPath.replace(/\/+$/, '')}/`;
        const flatBridge = buildFlatBridgeFromSibling(__clHtml, slashUrl);
        collector.add(flatPath, flatBridge);
        emittedFiles.push(path.relative(distDir, indexPath));
        emittedFiles.push(path.relative(distDir, flatPath));
        // Same gate, same field, same function as the skip path above.
        // `dropOverwrittenLocs` would also catch a noindex page here (it re-reads
        // the bytes we just wrote), but relying on that is what let the two
        // producers drift apart: the backstop only ever protected the locale
        // this shard happens to own. Deciding it from the predicate keeps both
        // branches literally the same line.
        if (__clEmission.sitemapEligible) sitemapLocs.push(out.loc);

        // ── Legacy mirrors ──────────────────────────────────────────────
        // Emit copies of the canonical (Svizzera) page at the legacy
        // per-canton paths that this cluster previously occupied. The mirror
        // canonical points to Svizzera, and its hreflang is removed so the
        // locale cluster stays on the self-canonical aggregate pages.
        //
        // Three mirror sources are merged into a single Set of absolute
        // paths (deduped + collision-guarded against the canonical):
        //   1. `ctx.legacyCantonGroup` — canton of `matchingJobs[0]`, the
        //      URL the pre-refactor build emitted AND where the
        //      sitemap-search-clusters shards still advertise the cluster
        //      from previous deploys (definitely crawled by Google).
        //   2. `'TI'` — legacy default section. The JobBoard related-search
        //      widget (components/community/JobBoard.tsx:5776) used
        //      `buildPath` without `jobBoardCanton`, falling back to
        //      `table.jobBoard` (cerca-lavoro-ticino / find-jobs-ticino /
        //      jobs-im-tessin / trouver-emploi-tessin), so Googlebot
        //      followed those internal links and indexed the TI variant
        //      across all locales.
        //   3. `data/indexed-cluster-urls.json` — GSC + GA4 + PostHog union
        //      of cluster URLs under any non-aggregator section that still
        //      receives traffic. Populated weekly by
        //      `.github/workflows/refresh-indexed-cluster-urls.yml`. Lets
        //      us preserve URLs Google indexed back when the top-match was
        //      a now-stale canton (e.g. cluster pinned to BL last month,
        //      pinned to ZH this month — GSC's BL impressions keep the BL
        //      mirror alive even after legacyCantonGroup moved to ZH).
        //
        // Mirrors are NOT added to sitemapLocs: only the Svizzera canonical
        // appears in sitemap-search-clusters.xml, so audit:sitemap-canonicals
        // continues to pass. Mirrors stay out of the index over time.
        // Mirror set was collected upstream for the decideMulti call
        // (PR #743 fix). Reuse it here so canonical-collision dedup
        // and per-source merging happen in exactly one place.
        const mirrorPaths = __clMirrorPaths;
        for (const mirrorPath of mirrorPaths) {
          // Mirrors emit ONLY index.html — no flat .html bridge. The slash
          // mirror already canonicalizes to Svizzera (via the rendered
          // HTML's `<link rel="canonical">`), so a flat .html bridge would
          // be a second redirect hop for a low-value URL form (visitors
          // typing the URL without trailing slash). Cuts mirror file count
          // in half — relevant because ~70% of clusters emit 2+ mirrors
          // (legacyCanton + TI + any GSC-flagged extras) so doubling mirrors
          // via flat bridges would add hundreds of thousands of files for a
          // negligible UX gain.
          const mirrorIndexPath = path.join(distDir, mirrorPath, 'index.html');
          collector.add(mirrorIndexPath, __clMirrorHtml);
          clusterBytesSaved += __clDelta;
          emittedFiles.push(path.relative(distDir, mirrorIndexPath));
          // The mirror's HTML canonicalizes to Svizzera (out.loc), so this TI
          // URL must NOT remain a self-canonical sitemap entry. Record it for
          // the sitemap-jobs.xml patch (issue #911).
          crossSectionMirrorLocs.push(`${BASE_URL}${mirrorPath.replace(/\/+$/, '')}/`);
        }
        profileRecord('render-cluster-page', __tRenderCluster);
      }

      // ── Per-locale hub pages ──────────────────────────────────────────
      const indexableLocs: ReadonlySet<string> = new Set(sitemapLocs);
      for (const [locale, list] of byLocale.entries()) {
        const items = listedSearches(
          list.map((ctx): HubItem => {
            const path = buildClusterPath(locale, ctx.candidate.slug, ctx.cantonGroup);
            return {
              keyword: ctx.keyword,
              city: ctx.city,
              slug: ctx.candidate.slug,
              url: `${BASE_URL}${path}`,
              path,
            };
          }),
          indexableLocs,
        );
        const indexPages = hubIndexPages(items, list.length);
        const totalPages = indexPages.length;

        // Top-N by retained match count for the Svizzera section-landing bridge
        // (issue #4400). Foreign-locale contexts retain this count while
        // releasing their matching-job rows in locale-sharded builds.
        // Only pages this build advertises: a noindex target gains nothing.
        const svizzeraLinks = [...list]
          .sort((a, b) => clusterMatchingJobCount(b) - clusterMatchingJobCount(a))
          .map((ctx) => ({
            label: ctx.city ? `${capitalize(ctx.keyword)} — ${ctx.city}` : capitalize(ctx.keyword),
            path: buildClusterPath(locale, ctx.candidate.slug, ctx.cantonGroup),
          }))
          .filter((link) => indexableLocs.has(`${BASE_URL}${link.path}`))
          .slice(0, SVIZZERA_HUB_BRIDGE_LINK_COUNT);
        svizzeraLinksByLocale.push({ locale, links: svizzeraLinks });

        for (let page = 1; page <= totalPages; page++) {
          const __tRenderHub = profileStart();
          const out = renderHubPage({
            locale,
            items: indexPages[page - 1],
            page,
            totalPages,
            distDir,
            dateStamp,
          });
          const indexPath = path.join(distDir, out.urlPath, 'index.html');
          const flatPath = path.join(distDir, out.urlPath.replace(/\/+$/, '') + '.html');
          collector.add(indexPath, out.html);
          collector.add(flatPath, buildFlatBridgeFromSibling(out.html, out.loc));
          emittedFiles.push(path.relative(distDir, indexPath));
          emittedFiles.push(path.relative(distDir, flatPath));
          // Only page 1 of the hub is advertised (paginationIndexPolicy); the
          // rest is reached through its own page navigator.
          if (isPaginationSitemapEligible(page)) sitemapLocs.push(out.loc);
          profileRecord('render-hub-page', __tRenderHub);
        }

        const hubUrl = `${BASE_URL}${buildHubPath(locale, 1)}`;
        cachedHubs.push({ locale, url: hubUrl });
      }

      const __tFlush = profileStart();
      const written = await collector.flush();
      profileRecord('collector-flush', __tFlush);
      const __tHubInject = profileStart();
      for (const { locale } of cachedHubs) {
        injectPageIndexIntoOrphanHub(distDir, locale);
      }
      for (const { locale, links } of svizzeraLinksByLocale) {
        patchSvizzeraSectionLanding(distDir, locale, links);
      }
      profileRecord('inject-hub-link', __tHubInject);
      const __tSitemap = profileStart();
      const sitemapShards = await writeSitemap(
        distDir,
        sitemapLocs,
        dateStamp,
        registerIncrementalSitemapShard,
      );
      profileRecord('sitemap-write', __tSitemap);
      for (const shard of sitemapShards) emittedFiles.push(shard);

      // issue #911: reconcile sitemap-jobs.xml against dist/. writeSitemap
      // already awaited jobsSeoPagesFlushed, so the file is final.
      const __tDropJobsMirrors = profileStart();
      finalSitemapMirrorLocs = crossSectionMirrorLocs.slice();
      await reconcileSitemapJobsWithDist(
        distDir,
        crossSectionMirrorLocs,
        { checkDistTruth: false },
      );
      profileRecord('drop-jobs-mirrors', __tDropJobsMirrors);

      // Jobs and related pages share the per-locale manifest instance. The
      // jobs plugin resolves this barrier only after its own writer has
      // finished, so this final write contains both kinds without changing
      // any emitted dist artifact.
      await writeIncrementalManifests();

      // Capture stats before releasing the maps that hold them.
      const ctxCount = contexts.length;
      const hubCount = byLocale.size;

      // Release the heavy in-memory maps that hold rendered HTML transitively
      // (contexts → matchingJobs → job descriptions; byLocale* → contexts).
      // saveToCache below does ~3,200 fs.copyFile syscalls in parallel and
      // doesn't need any of these — keeping them pinned would push peak
      // heap up while the next plugin's closeBundle starts overlapping.
      emissionByCtx.clear();
      byClusterFamily.clear();
      familyKeyByCtx.clear();
      byLocale.clear();
      byLocaleCity.clear();
      releaseMatchingInputs('emit');
      // releaseMatchingInputs() forces collection after these maps have
      // dropped their context references, before saveToCache's ~3,200-syscall
      // burst and before the next SSG plugin's closeBundle starts.
      // Persist for next build. patchMasterSitemap is intentionally skipped
      // here — it patches a file owned by another plugin and is re-run on
      // every build (cache-hit and miss alike) inside the cache fast path.
      if (cacheEnabled) {
        try {
          const __tCacheSave = profileStart();
          const cached = saveToCache(rootDir, distDir, cacheKey, emittedFiles, cachedHubs, sitemapLocs, crossSectionMirrorLocs, svizzeraLinksByLocale, retiredFiles);
          profileRecord('cache-save', __tCacheSave);
          console.log(`\x1b[36m[related-search-clusters]\x1b[0m saved ${cached} files to cache (${cacheKey})`);
        } catch (err) {
          console.warn('\x1b[33m[related-search-clusters]\x1b[0m cache save failed:', err);
        }
      }

      console.log(
        `\x1b[36m[related-search-clusters]\x1b[0m emitted ${ctxCount} cluster pages + ${hubCount} hubs (${written} files) in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
      );
      // Tiered emission summary. Counter records FILTER DECISIONS;
      // bytes_saved is the REAL delta (full html length − thin html
      // length) accumulated per emitted file (canonical + every legacy
      // mirror that reused the html). See PR #729 / #734 lesson:
      // counter ≠ saving when the regex misses.
      if (clusterThinCount > 0 || clusterFullCount > 0) {
        const fmtBytes = (n: number): string => {
          if (n < 1024) return `${n}B`;
          if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
          if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)}MB`;
          return `${(n / (1024 * 1024 * 1024)).toFixed(2)}GB`;
        };
        console.log(
          `\x1b[36m[related-search-clusters]\x1b[0m cluster tier: ` +
          `full=${clusterFullCount} thin=${clusterThinCount} ` +
          `noindex=${clusterNoindexCount} ` +
          `bytes_saved=${fmtBytes(clusterBytesSaved)}`,
        );
        console.log(
          `\x1b[36m[related-search-clusters]\x1b[0m P1 demand gate ` +
          `${gscDemand.active ? 'active' : 'DORMANT'}: noindex by reason ` +
          `${JSON.stringify(clusterDemandNoindexByReason)}`,
        );
        console.log(`\x1b[36m[related-search-clusters]\x1b[0m ${trafficFilter.summary()}`);
      }
      printRelatedSearchProfile();
    },
  };
}
