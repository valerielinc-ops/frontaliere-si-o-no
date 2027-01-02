/**
 * Cloudflare Worker — locale router for frontaliereticino.ch
 *
 * Keeps every public URL identical (frontaliereticino.ch/en/...), but serves
 * the non-primary locale subtrees from separate GitHub Pages repos so no
 * single repo trips the 10 GB Pages cap.
 *
 *   /en, /en/*, /en.html  -> origin-en.frontaliereticino.ch  (repo frontaliere-en)
 *   /de, /de/*, /de.html  -> origin-de.frontaliereticino.ch  (repo frontaliere-de)
 *   /fr, /fr/*, /fr.html  -> origin-fr.frontaliereticino.ch  (repo frontaliere-fr)
 *   everything else        -> default Pages origin (IT) passthrough
 *
 * The origin-* subdomains are DNS-only (gray-cloud) GitHub Pages custom
 * domains, reachable only from this Worker — never exposed to users. The Host
 * the user sees never changes; only the upstream fetch target's hostname is
 * rewritten. Because the fetch target URL carries the origin-* host, Cloudflare
 * sends `Host: origin-{loc}.frontaliereticino.ch` upstream, which is what makes
 * GitHub Pages match the shard repo's custom domain.
 *
 * Caching: shard responses are cached by Cloudflare's NATIVE edge cache via
 * `cf: { cacheEverything, cacheTtlByStatus }` on the origin fetch — keyed on
 * the origin-{loc} URL, tiered across colos. Positive responses keep the
 * configured TTL; 5xx responses are never cached. Query parameters that only the
 * browser reads are left out of that URL (see documentOriginUrl).
 * The editorial sections have no Pages origin: they come from their R2 mirror.
 *
 * Cache API (caches.default): last-good copies (synthetic `/__last-good` keys) are WRITTEN on every
 * happy-path shard 200 (below) and READ when the origin fails (5xx / timeout /
 * network) to serve stale. Separate synthetic-key entries cache verified job
 * alias redirects and definitive unresolved-job 404s; GET/HEAD job-detail paths
 * check those entries only after the origin confirms a 404. The last-good copy
 * is for stale-if-error only (serve the last good 200 instead of propagating an
 * origin 5xx to crawlers/users). It is deliberately NOT keyed on the public
 * URL: see lastGoodCacheKey. Over the request cap, with
 * `request_limit_fail_open: true`, the request goes straight to the origin.
 *
 * Cache API history (#1791/#1814/#1830/#1842): every Cache API op is logged in
 * zone analytics as a synthetic `requestSource: edgeWorkerCacheAPI` row —
 * cache.match() MISSes as phantom 504s (misread as an outage, three PR cycles
 * burned) and cache.put()s as 204s. The stale-copy match remains restricted to
 * the origin-error path (serveStaleOnError), where no live origin body can be
 * stalled by a tee. Job-alias matches run only after a job-detail origin 404,
 * so their MISS rows remain on that recovery path; monitoring filters
 * `requestSource: "eyeball"` since #1842 (scripts/lib/cf-analytics.mjs). The
 * happy-path last-good put copy remains built from an explicit arrayBuffer, not
 * a stream tee. Keep these properties when touching this.
 *
 * Asset/data/og refs in shard HTML are CDN-absolute (since #1665), so those
 * requests bypass this Worker entirely.
 *
 *   /rss-en.xml, standard /sitemap-* -> tiny root files kept in the main repo
 *   (passthrough), EXCEPT the handful of exact paths in EDGE_PUSHED_FILES below
 *   (issue #4881 Fase 3), served from a pushable R2 origin when a fresher copy
 *   has been PUT there by the fast-publish path. Canton sitemaps are separate:
 *   their versioned release key comes from edge/sections/registry.json.
 */

import historicalRouteSeeds from '../../data/job-historical-routes.json' with { type: 'json' };
import { hasOffensiveTerm } from '../../scripts/lib/offensive-term-guard.mjs';
import { JOB_CANON_VACANCY_SHARD_PROOF, readJobCanonVacancyProof, verifyOriginBodyStream } from './job-canon-vacancy-proof.js';
import { WEEKLY_EMPLOYERS_LEGACY_REDIRECTS } from '../../build-plugins/shared/weeklyEmployersRoutes.mjs';
import { PHARMACY_DUTY_CITY_REDIRECTS } from '../../scripts/lib/pharmacySections.mjs';
import {
  EDGE_RETIRED_JOB_PATHS,
  isRetiredJobRoutePath,
} from '../../scripts/lib/retired-job-postings.mjs';
import {
  NEW_JOBS_SITEMAP_PATH,
  pruneNewJobsSitemapForServing,
} from '../../scripts/lib/new-jobs-sitemap.mjs';
import {
  SECTION_TREE_FANOUT_SECTIONS,
  legacyTicinoTreeBucket,
  sectionTreeBucket,
} from './ticino-tree-bucket.js';
import { createSectionTreeLayoutReader, SECTION_TREE_LAYOUT_CACHE_TTL_MS } from './section-tree-layout.js';
import {
  parseSectionTreeLayoutRegistry,
  SECTION_TREE_LAYOUT_CDN_BASE,
  SECTION_TREE_LAYOUT_REGISTRY_URL,
} from './section-tree-layout-schema.js';
export { SECTION_TREE_FANOUT_SECTIONS };
const STATIC_SECTION_TREE_FANOUT = new Set(SECTION_TREE_FANOUT_SECTIONS);
import { BORDER_WAIT_TODAY_BY_CURRENT_SECTION_BASE } from '../../scripts/lib/borderWaitSections.mjs';
import { WEATHER_BORDER_LEGACY_REDIRECTS } from '../../scripts/lib/weather-border-links.mjs';
import { resolveFuelStation } from '../../scripts/lib/fuel-station-aliases.mjs';
import { EDGE_LEGACY_STUB_REDIRECTS } from './legacy-stub-redirects.generated.mjs';
import { REDIRECT_STUB_MARKER } from '../../build-plugins/shared/redirectStubMarker.mjs';
import {
  EXPIRED_JOB_EDGE_DATASET_PREFIX,
  expiredJobEdgeShardId,
  isExpiredJobEdgeManifestUsable,
  isExpiredJobEdgeShardUsable,
  normalizeExpiredJobEdgePath,
  renderExpiredJobEdgeHtml,
} from '../../scripts/lib/expired-job-edge-dataset.mjs';
import {
  ASTRA_ROAD_EVENTS_FUNCTION_ENDPOINT,
  ASTRA_ROAD_EVENTS_PATH,
  PUBLIC_CONFIG_FUNCTION_ENDPOINT,
  PUBLIC_CONFIG_PATH,
} from '../../services/publicConfigConstants.mjs';

// Named export for the same reason SECTION_ROUTES below carries one: the
// Workers runtime only ever uses the default export, but scripts/lib/cf-worker-routes.mjs
// needs the real table to name the host a shard path's cache entry is keyed on
// (#5483). A second copy over there would drift the day a locale is added, and
// the symptom would be a purge that reports success against a host that never
// held the entry.
export const SHARD_ORIGIN = {
  en: 'origin-en.frontaliereticino.ch',
  de: 'origin-de.frontaliereticino.ch',
  fr: 'origin-fr.frontaliereticino.ch',
};

// Section shards — ONE Pages repo PER LOCALE PER SECTION (frontaliere-<section>-<loc>).
// Ticino was the original carve-out (the single largest subtree in the build:
// ~4.2 GB / ~222k pages in IT alone — the cross-canton bridge mirrors essentially
// every active CH job under the legacy TI section, and the bridge runs
// independently in every locale, so en/de/fr each carry a comparably large
// Ticino mirror; a SINGLE combined repo would be ~16 GB, over the 10 GB Pages cap
// itself). The site outgrew the 10 GB actions/deploy-pages cap again, so the same
// treatment now applies to svizzera (the nationwide aggregator) and zurigo
// (Zurich canton) — each section's locale subtree gets its OWN shard repo, served
// from origin-<section>-<loc>.frontaliereticino.ch. Routing it through the Worker
// is fine on Workers Paid (10M req/mo, overage ~$0.30/M).
//
// Slug source of truth: scripts/lib/section-shard-slugs.json. This file cannot
// import it (must stay a single self-contained paste-able script — see the file
// header above), so the literal prefixes/origins below MIRROR that JSON — keep
// both in sync if a slug ever changes.
//   ticino:   it → /cerca-lavoro-ticino/**      en → /en/find-jobs-ticino/**
//             de → /de/jobs-im-tessin/**        fr → /fr/trouver-emploi-tessin/**
//   svizzera: it → /cerca-lavoro-svizzera/**    en → /en/find-jobs-switzerland/**
//             de → /de/jobs-in-schweiz/**       fr → /fr/trouver-emploi-suisse/**
//   zurigo:   it → /cerca-lavoro-zurigo/**      en → /en/find-jobs-zurich/**
//             de → /de/jobs-in-zurich/**        fr → /fr/trouver-emploi-zurich/**
// Named export for the same reason as SHARD_ORIGIN above (#5483).
export const SECTION_ORIGIN = {
  ticino: {
    it: 'origin-ticino-it.frontaliereticino.ch',
    en: 'origin-ticino-en.frontaliereticino.ch',
    de: 'origin-ticino-de.frontaliereticino.ch',
    fr: 'origin-ticino-fr.frontaliereticino.ch',
  },
  svizzera: {
    it: 'origin-svizzera-it.frontaliereticino.ch',
    en: 'origin-svizzera-en.frontaliereticino.ch',
    de: 'origin-svizzera-de.frontaliereticino.ch',
    fr: 'origin-svizzera-fr.frontaliereticino.ch',
  },
  zurigo: {
    it: 'origin-zurigo-it.frontaliereticino.ch',
    en: 'origin-zurigo-en.frontaliereticino.ch',
    de: 'origin-zurigo-de.frontaliereticino.ch',
    fr: 'origin-zurigo-fr.frontaliereticino.ch',
  },
  argovia: {
    it: 'origin-argovia-it.frontaliereticino.ch',
    en: 'origin-argovia-en.frontaliereticino.ch',
    de: 'origin-argovia-de.frontaliereticino.ch',
    fr: 'origin-argovia-fr.frontaliereticino.ch',
  },
  appenzello: {
    it: 'origin-appenzello-it.frontaliereticino.ch',
    en: 'origin-appenzello-en.frontaliereticino.ch',
    de: 'origin-appenzello-de.frontaliereticino.ch',
    fr: 'origin-appenzello-fr.frontaliereticino.ch',
  },
  basilea: {
    it: 'origin-basilea-it.frontaliereticino.ch',
    en: 'origin-basilea-en.frontaliereticino.ch',
    de: 'origin-basilea-de.frontaliereticino.ch',
    fr: 'origin-basilea-fr.frontaliereticino.ch',
  },
  berna: {
    it: 'origin-berna-it.frontaliereticino.ch',
    en: 'origin-berna-en.frontaliereticino.ch',
    de: 'origin-berna-de.frontaliereticino.ch',
    fr: 'origin-berna-fr.frontaliereticino.ch',
  },
  friburgo: {
    it: 'origin-friburgo-it.frontaliereticino.ch',
    en: 'origin-friburgo-en.frontaliereticino.ch',
    de: 'origin-friburgo-de.frontaliereticino.ch',
    fr: 'origin-friburgo-fr.frontaliereticino.ch',
  },
  ginevra: {
    it: 'origin-ginevra-it.frontaliereticino.ch',
    en: 'origin-ginevra-en.frontaliereticino.ch',
    de: 'origin-ginevra-de.frontaliereticino.ch',
    fr: 'origin-ginevra-fr.frontaliereticino.ch',
  },
  glarona: {
    it: 'origin-glarona-it.frontaliereticino.ch',
    en: 'origin-glarona-en.frontaliereticino.ch',
    de: 'origin-glarona-de.frontaliereticino.ch',
    fr: 'origin-glarona-fr.frontaliereticino.ch',
  },
  grigioni: {
    it: 'origin-grigioni-it.frontaliereticino.ch',
    en: 'origin-grigioni-en.frontaliereticino.ch',
    de: 'origin-grigioni-de.frontaliereticino.ch',
    fr: 'origin-grigioni-fr.frontaliereticino.ch',
  },
  giura: {
    it: 'origin-giura-it.frontaliereticino.ch',
    en: 'origin-giura-en.frontaliereticino.ch',
    de: 'origin-giura-de.frontaliereticino.ch',
    fr: 'origin-giura-fr.frontaliereticino.ch',
  },
  lucerna: {
    it: 'origin-lucerna-it.frontaliereticino.ch',
    en: 'origin-lucerna-en.frontaliereticino.ch',
    de: 'origin-lucerna-de.frontaliereticino.ch',
    fr: 'origin-lucerna-fr.frontaliereticino.ch',
  },
  neuchatel: {
    it: 'origin-neuchatel-it.frontaliereticino.ch',
    en: 'origin-neuchatel-en.frontaliereticino.ch',
    de: 'origin-neuchatel-de.frontaliereticino.ch',
    fr: 'origin-neuchatel-fr.frontaliereticino.ch',
  },
  nidvaldo: {
    it: 'origin-nidvaldo-it.frontaliereticino.ch',
    en: 'origin-nidvaldo-en.frontaliereticino.ch',
    de: 'origin-nidvaldo-de.frontaliereticino.ch',
    fr: 'origin-nidvaldo-fr.frontaliereticino.ch',
  },
  obvaldo: {
    it: 'origin-obvaldo-it.frontaliereticino.ch',
    en: 'origin-obvaldo-en.frontaliereticino.ch',
    de: 'origin-obvaldo-de.frontaliereticino.ch',
    fr: 'origin-obvaldo-fr.frontaliereticino.ch',
  },
  sciaffusa: {
    it: 'origin-sciaffusa-it.frontaliereticino.ch',
    en: 'origin-sciaffusa-en.frontaliereticino.ch',
    de: 'origin-sciaffusa-de.frontaliereticino.ch',
    fr: 'origin-sciaffusa-fr.frontaliereticino.ch',
  },
  soletta: {
    it: 'origin-soletta-it.frontaliereticino.ch',
    en: 'origin-soletta-en.frontaliereticino.ch',
    de: 'origin-soletta-de.frontaliereticino.ch',
    fr: 'origin-soletta-fr.frontaliereticino.ch',
  },
  svitto: {
    it: 'origin-svitto-it.frontaliereticino.ch',
    en: 'origin-svitto-en.frontaliereticino.ch',
    de: 'origin-svitto-de.frontaliereticino.ch',
    fr: 'origin-svitto-fr.frontaliereticino.ch',
  },
  turgovia: {
    it: 'origin-turgovia-it.frontaliereticino.ch',
    en: 'origin-turgovia-en.frontaliereticino.ch',
    de: 'origin-turgovia-de.frontaliereticino.ch',
    fr: 'origin-turgovia-fr.frontaliereticino.ch',
  },
  uri: {
    it: 'origin-uri-it.frontaliereticino.ch',
    en: 'origin-uri-en.frontaliereticino.ch',
    de: 'origin-uri-de.frontaliereticino.ch',
    fr: 'origin-uri-fr.frontaliereticino.ch',
  },
  vaud: {
    it: 'origin-vaud-it.frontaliereticino.ch',
    en: 'origin-vaud-en.frontaliereticino.ch',
    de: 'origin-vaud-de.frontaliereticino.ch',
    fr: 'origin-vaud-fr.frontaliereticino.ch',
  },
  vallese: {
    it: 'origin-vallese-it.frontaliereticino.ch',
    en: 'origin-vallese-en.frontaliereticino.ch',
    de: 'origin-vallese-de.frontaliereticino.ch',
    fr: 'origin-vallese-fr.frontaliereticino.ch',
  },
  zugo: {
    it: 'origin-zugo-it.frontaliereticino.ch',
    en: 'origin-zugo-en.frontaliereticino.ch',
    de: 'origin-zugo-de.frontaliereticino.ch',
    fr: 'origin-zugo-fr.frontaliereticino.ch',
  },
  sangallo: {
    it: 'origin-sangallo-it.frontaliereticino.ch',
    en: 'origin-sangallo-en.frontaliereticino.ch',
    de: 'origin-sangallo-de.frontaliereticino.ch',
    fr: 'origin-sangallo-fr.frontaliereticino.ch',
  },
  // articolifrontaliere / articolisvizzera are deliberately NOT here: the two
  // editorial sections have no origin host and are served (and probed) from
  // their R2 mirror only, see EDITORIAL_SECTIONS.
};

// Section path prefixes → which section + locale's shard + 404-recovery to use.
// Matched BEFORE LOCALE_RE so an /en|/de|/fr section path resolves to its section
// shard, not origin-{loc}. Each section's IT prefix is routed through the Worker
// via a dedicated wrangler route (the apex bypasses the Worker for everything
// else); the localized prefixes already reach the Worker under the existing
// /en|/de|/fr routes, so matchSection re-targets them in-code.
// Named export (Workers runtime only ever uses the default export below —
// this is purely so tests/locale-router-section-shard.test.ts can iterate
// the real table instead of duplicating it, which would drift on the next
// section addition).
export const SECTION_ROUTES = [
  { section: 'ticino', prefix: '/cerca-lavoro-ticino', locale: 'it' }, // cathedral-allow: legacy locale route contract
  { section: 'ticino', prefix: '/en/find-jobs-ticino', locale: 'en' }, // cathedral-allow: legacy locale route contract
  { section: 'ticino', prefix: '/de/jobs-im-tessin', locale: 'de' }, // cathedral-allow: legacy locale route contract
  { section: 'ticino', prefix: '/fr/trouver-emploi-tessin', locale: 'fr' }, // cathedral-allow: legacy locale route contract
  { section: 'svizzera', prefix: '/cerca-lavoro-svizzera', locale: 'it' },
  { section: 'svizzera', prefix: '/en/find-jobs-switzerland', locale: 'en' },
  { section: 'svizzera', prefix: '/de/jobs-in-schweiz', locale: 'de' },
  { section: 'svizzera', prefix: '/fr/trouver-emploi-suisse', locale: 'fr' },
  { section: 'zurigo', prefix: '/cerca-lavoro-zurigo', locale: 'it' },
  { section: 'zurigo', prefix: '/en/find-jobs-zurich', locale: 'en' },
  { section: 'zurigo', prefix: '/de/jobs-in-zurich', locale: 'de' },
  { section: 'zurigo', prefix: '/fr/trouver-emploi-zurich', locale: 'fr' },
  { section: 'argovia', prefix: '/cerca-lavoro-argovia', locale: 'it' },
  { section: 'argovia', prefix: '/en/find-jobs-aargau', locale: 'en' },
  { section: 'argovia', prefix: '/de/jobs-im-aargau', locale: 'de' },
  { section: 'argovia', prefix: '/fr/trouver-emploi-argovie', locale: 'fr' },
  { section: 'appenzello', prefix: '/cerca-lavoro-appenzello', locale: 'it' },
  { section: 'appenzello', prefix: '/en/find-jobs-appenzell', locale: 'en' },
  { section: 'appenzello', prefix: '/de/jobs-in-appenzell', locale: 'de' },
  { section: 'appenzello', prefix: '/fr/trouver-emploi-appenzell', locale: 'fr' },
  { section: 'basilea', prefix: '/cerca-lavoro-basilea', locale: 'it' },
  { section: 'basilea', prefix: '/en/find-jobs-basel', locale: 'en' },
  { section: 'basilea', prefix: '/de/jobs-in-basel', locale: 'de' },
  { section: 'basilea', prefix: '/fr/trouver-emploi-bale', locale: 'fr' },
  { section: 'berna', prefix: '/cerca-lavoro-berna', locale: 'it' },
  { section: 'berna', prefix: '/en/find-jobs-bern', locale: 'en' },
  { section: 'berna', prefix: '/de/jobs-in-bern', locale: 'de' },
  { section: 'berna', prefix: '/fr/trouver-emploi-berne', locale: 'fr' },
  { section: 'friburgo', prefix: '/cerca-lavoro-friburgo', locale: 'it' },
  { section: 'friburgo', prefix: '/en/find-jobs-fribourg', locale: 'en' },
  { section: 'friburgo', prefix: '/de/jobs-in-freiburg', locale: 'de' },
  { section: 'friburgo', prefix: '/fr/trouver-emploi-fribourg', locale: 'fr' },
  { section: 'ginevra', prefix: '/cerca-lavoro-ginevra', locale: 'it' },
  { section: 'ginevra', prefix: '/en/find-jobs-geneva', locale: 'en' },
  { section: 'ginevra', prefix: '/de/jobs-in-genf', locale: 'de' },
  { section: 'ginevra', prefix: '/fr/trouver-emploi-geneve', locale: 'fr' },
  { section: 'glarona', prefix: '/cerca-lavoro-glarona', locale: 'it' },
  { section: 'glarona', prefix: '/en/find-jobs-glarus', locale: 'en' },
  { section: 'glarona', prefix: '/de/jobs-in-glarus', locale: 'de' },
  { section: 'glarona', prefix: '/fr/trouver-emploi-glaris', locale: 'fr' },
  { section: 'grigioni', prefix: '/cerca-lavoro-grigioni', locale: 'it' },
  { section: 'grigioni', prefix: '/en/find-jobs-graubunden', locale: 'en' },
  { section: 'grigioni', prefix: '/de/jobs-in-graubunden', locale: 'de' },
  { section: 'grigioni', prefix: '/fr/trouver-emploi-grisons', locale: 'fr' },
  { section: 'giura', prefix: '/cerca-lavoro-giura', locale: 'it' },
  { section: 'giura', prefix: '/en/find-jobs-jura', locale: 'en' },
  { section: 'giura', prefix: '/de/jobs-im-jura', locale: 'de' },
  { section: 'giura', prefix: '/fr/trouver-emploi-jura', locale: 'fr' },
  { section: 'lucerna', prefix: '/cerca-lavoro-lucerna', locale: 'it' },
  { section: 'lucerna', prefix: '/en/find-jobs-lucerne', locale: 'en' },
  { section: 'lucerna', prefix: '/de/jobs-in-luzern', locale: 'de' },
  { section: 'lucerna', prefix: '/fr/trouver-emploi-lucerne', locale: 'fr' },
  { section: 'neuchatel', prefix: '/cerca-lavoro-neuchatel', locale: 'it' },
  { section: 'neuchatel', prefix: '/en/find-jobs-neuchatel', locale: 'en' },
  { section: 'neuchatel', prefix: '/de/jobs-in-neuenburg', locale: 'de' },
  { section: 'neuchatel', prefix: '/fr/trouver-emploi-neuchatel', locale: 'fr' },
  { section: 'nidvaldo', prefix: '/cerca-lavoro-nidvaldo', locale: 'it' },
  { section: 'nidvaldo', prefix: '/en/find-jobs-nidwalden', locale: 'en' },
  { section: 'nidvaldo', prefix: '/de/jobs-in-nidwalden', locale: 'de' },
  { section: 'nidvaldo', prefix: '/fr/trouver-emploi-nidwald', locale: 'fr' },
  { section: 'obvaldo', prefix: '/cerca-lavoro-obvaldo', locale: 'it' },
  { section: 'obvaldo', prefix: '/en/find-jobs-obwalden', locale: 'en' },
  { section: 'obvaldo', prefix: '/de/jobs-in-obwalden', locale: 'de' },
  { section: 'obvaldo', prefix: '/fr/trouver-emploi-obwald', locale: 'fr' },
  { section: 'sciaffusa', prefix: '/cerca-lavoro-sciaffusa', locale: 'it' },
  { section: 'sciaffusa', prefix: '/en/find-jobs-schaffhausen', locale: 'en' },
  { section: 'sciaffusa', prefix: '/de/jobs-in-schaffhausen', locale: 'de' },
  { section: 'sciaffusa', prefix: '/fr/trouver-emploi-schaffhouse', locale: 'fr' },
  { section: 'soletta', prefix: '/cerca-lavoro-soletta', locale: 'it' },
  { section: 'soletta', prefix: '/en/find-jobs-solothurn', locale: 'en' },
  { section: 'soletta', prefix: '/de/jobs-in-solothurn', locale: 'de' },
  { section: 'soletta', prefix: '/fr/trouver-emploi-soleure', locale: 'fr' },
  { section: 'svitto', prefix: '/cerca-lavoro-svitto', locale: 'it' },
  { section: 'svitto', prefix: '/en/find-jobs-schwyz', locale: 'en' },
  { section: 'svitto', prefix: '/de/jobs-in-schwyz', locale: 'de' },
  { section: 'svitto', prefix: '/fr/trouver-emploi-schwytz', locale: 'fr' },
  { section: 'turgovia', prefix: '/cerca-lavoro-turgovia', locale: 'it' },
  { section: 'turgovia', prefix: '/en/find-jobs-thurgau', locale: 'en' },
  { section: 'turgovia', prefix: '/de/jobs-im-thurgau', locale: 'de' },
  { section: 'turgovia', prefix: '/fr/trouver-emploi-thurgovie', locale: 'fr' },
  { section: 'uri', prefix: '/cerca-lavoro-uri', locale: 'it' },
  { section: 'uri', prefix: '/en/find-jobs-uri', locale: 'en' },
  { section: 'uri', prefix: '/de/jobs-in-uri', locale: 'de' },
  { section: 'uri', prefix: '/fr/trouver-emploi-uri', locale: 'fr' },
  { section: 'vaud', prefix: '/cerca-lavoro-vaud', locale: 'it' },
  { section: 'vaud', prefix: '/en/find-jobs-vaud', locale: 'en' },
  { section: 'vaud', prefix: '/de/jobs-in-der-waadt', locale: 'de' },
  { section: 'vaud', prefix: '/fr/trouver-emploi-vaud', locale: 'fr' },
  { section: 'vallese', prefix: '/cerca-lavoro-vallese', locale: 'it' },
  { section: 'vallese', prefix: '/en/find-jobs-valais', locale: 'en' },
  { section: 'vallese', prefix: '/de/jobs-im-wallis', locale: 'de' },
  { section: 'vallese', prefix: '/fr/trouver-emploi-valais', locale: 'fr' },
  { section: 'zugo', prefix: '/cerca-lavoro-zugo', locale: 'it' },
  { section: 'zugo', prefix: '/en/find-jobs-zug', locale: 'en' },
  { section: 'zugo', prefix: '/de/jobs-in-zug', locale: 'de' },
  { section: 'zugo', prefix: '/fr/trouver-emploi-zoug', locale: 'fr' },
  { section: 'sangallo', prefix: '/cerca-lavoro-san-gallo', locale: 'it' },
  { section: 'sangallo', prefix: '/en/find-jobs-st-gallen', locale: 'en' },
  { section: 'sangallo', prefix: '/de/jobs-in-st-gallen', locale: 'de' },
  { section: 'sangallo', prefix: '/fr/trouver-emploi-saint-gall', locale: 'fr' },
  { section: 'articolifrontaliere', prefix: '/articoli-frontaliere', locale: 'it' },
  { section: 'articolifrontaliere', prefix: '/en/cross-border-articles', locale: 'en' },
  { section: 'articolifrontaliere', prefix: '/de/grenzgaenger-artikel', locale: 'de' },
  { section: 'articolifrontaliere', prefix: '/fr/articles-frontalier', locale: 'fr' },
  { section: 'articolisvizzera', prefix: '/articoli-svizzera', locale: 'it' },
  { section: 'articolisvizzera', prefix: '/en/swiss-articles', locale: 'en' },
  { section: 'articolisvizzera', prefix: '/de/schweiz-artikel', locale: 'de' },
  { section: 'articolisvizzera', prefix: '/fr/articles-suisse', locale: 'fr' },
];

// Returns the matching SECTION_ROUTES entry ({ section, prefix, locale }) when the
// path is a section root, the .html flat root, or anything under it; null
// otherwise. Anchored so a look-alike section like /cerca-lavoro-ticino-altro
// never matches.
function matchSection(pathname) {
  for (const route of SECTION_ROUTES) {
    if (
      pathname === route.prefix ||
      pathname === `${route.prefix}.html` ||
      pathname.startsWith(`${route.prefix}/`)
    ) {
      return route;
    }
  }
  return null;
}

// GitHub rejects a single tree object above 50 MiB. The largest localized job
// roots eventually acquired hundreds of thousands of direct entries. Prefix
// buckets were still skewed (one DE tree reached 53 MB), so hash the entry
// name into 256 stable buckets. This is storage-only: public URLs remain
// unchanged, and Ticino's legacy prefix layout stays readable during rollout.
const SECTION_TREE_FANOUT_DIR = '_tree';

// Sections whose `_tree` path is asked first without reading the registry.
// Local to the Worker on purpose: SECTION_TREE_FANOUT_SECTIONS is the layout
// floor of the build too. Lucerna is promoted in the registry (24-11-2026), so
// here it is only an ORDER hint: its canonical path is dropped after the
// registry confirms the promotion, never on the strength of this list.
const TREE_FIRST_SECTIONS = new Set([...SECTION_TREE_FANOUT_SECTIONS, 'lucerna']);
// Their published roots hold only index.html and the hash tree, so a job detail
// missing from `_tree` has no canonical copy. Ticino keeps its fallbacks (the
// old two-character buckets are still being replaced).
const TREE_ONLY_JOB_SECTIONS = new Set(['zurigo', 'berna', 'lucerna']);

function sectionShardPhysicalPaths(pathname, route) {
  if (!route) return [pathname];
  const treeFirst = TREE_FIRST_SECTIONS.has(route.section)
    || sectionTreeLayoutReader.knownSections().has(route.section);
  const prefix = route.prefix;
  if (pathname === prefix || pathname === `${prefix}.html` || !pathname.startsWith(`${prefix}/`)) {
    return [pathname];
  }

  const rest = pathname.slice(`${prefix}/`.length);
  if (!rest) return [pathname];
  const separator = rest.indexOf('/');
  const entry = separator === -1 ? rest : rest.slice(0, separator);
  if (!entry || entry === 'index.html') return [pathname];
  const suffix = separator === -1 ? '' : rest.slice(separator);
  let decodedEntry = entry;
  try {
    decodedEntry = decodeURIComponent(entry);
  } catch {
    // Keep malformed/partially escaped path bytes addressable through the
    // historical bucket and canonical fallbacks rather than inventing a slug.
  }
  const buckets = [sectionTreeBucket(decodedEntry)];
  if (route.section === 'ticino') buckets.push(legacyTicinoTreeBucket(decodedEntry));
  const physical = buckets
    .map((bucket) => `${prefix}/${SECTION_TREE_FANOUT_DIR}/${bucket}/${entry}${suffix}`);
  return treeFirst
    ? [...new Set([...physical, pathname])]
    : [...new Set([pathname, ...physical])];
}

/**
 * Whether the registry says `section` is promoted to the hash tree: true or
 * false from a copy read at most SECTION_TREE_LAYOUT_CACHE_TTL_MS ago, null when
 * no such copy can be had. No `ctx` goes to the reader: a stale copy refreshed
 * in the background could deny a promotion for hours, now that only a 404 reads
 * the registry.
 */
async function sectionPromotedToTree(section) {
  if (STATIC_SECTION_TREE_FANOUT.has(section)) return true;
  await sectionTreeLayoutReader.sections();
  if (!validatedSectionLayout || Date.now() >= validatedSectionLayout.expiresAt) return null;
  return validatedSectionLayout.sections.has(section);
}

/**
 * The storage paths of a public path, in the order to ask them. A consumer takes
 * the next one only after a 404 on the previous, so the registry is read after a
 * 404 and never for a page answered at the first path.
 *  - canonical first: `_tree` follows only if the section is promoted, or if the
 *    registry cannot say (an unreadable registry must not hide a page);
 *  - `_tree` first: the canonical path follows, unless `treeOnly` (a job detail
 *    of TREE_ONLY_JOB_SECTIONS) and the section is confirmed as promoted.
 */
async function* sectionStoragePaths(pathname, route, { treeOnly = false } = {}) {
  const [first, ...rest] = sectionShardPhysicalPaths(pathname, route);
  yield first;
  if (rest.length === 0) return;
  if (first === pathname) {
    if (await sectionPromotedToTree(route.section) === false) return;
  } else if (treeOnly && TREE_ONLY_JOB_SECTIONS.has(route.section)
    && await sectionPromotedToTree(route.section) === true) {
    return;
  }
  yield* rest;
}

function sectionShardPublicPath(pathname, route) {
  if (!route) return pathname;
  const physicalPrefix = `${route.prefix}/${SECTION_TREE_FANOUT_DIR}/`;
  if (!pathname.startsWith(physicalPrefix)) return pathname;

  const rest = pathname.slice(physicalPrefix.length);
  const bucketSeparator = rest.indexOf('/');
  if (bucketSeparator === -1) return pathname;
  const entryAndSuffix = rest.slice(bucketSeparator + 1);
  if (!entryAndSuffix) return pathname;
  const entrySeparator = entryAndSuffix.indexOf('/');
  const entry = entrySeparator === -1 ? entryAndSuffix : entryAndSuffix.slice(0, entrySeparator);
  if (!entry) return pathname;
  const suffix = entrySeparator === -1 ? '' : entryAndSuffix.slice(entrySeparator);
  return `${route.prefix}/${entry}${suffix}`;
}

// First path segment must be exactly en|de|fr, followed by end, slash, or the
// .html locale-homepage file. Anything like /rss-en.xml or /enterprise stays
// on the main origin. (The Cloudflare route patterns already scope the Worker
// to these prefixes; this regex is the in-code guard.)
const LOCALE_RE = /^\/(en|de|fr)(\/|$|\.html$)/;

// One-click unsubscribe proxies (RFC 8058). The unsubscribe links and the
// List-Unsubscribe header in our emails (job-alert: scripts/send-job-alerts.mjs;
// cold-outreach: scripts/send-cold-emails.mjs) MUST live on the sending domain
// (frontaliereticino.ch) or the URL↔From-domain mismatch trips spam filters. The
// actual handlers are the jobAlertUnsubscribe / outreachUnsubscribe Cloud
// Functions; this Worker transparently proxies each apex path to its function so
// the public URL never leaves the apex. The proxy preserves method + query +
// body so the List-Unsubscribe-Post one-click POST reaches the function
// unchanged (a 301 would not be re-issued as a POST by mail clients). Tiny
// volume (a few clicks/day); never cached (stateful, and links always carry a
// query string so the it-apex-html-cache rule — query eq "" only — never
// matches anyway).
const CF_FN_BASE = 'https://europe-west6-frontaliere-ticino.cloudfunctions.net';
const UNSUB_PROXIES = {
  '/disiscrivi-alert': `${CF_FN_BASE}/jobAlertUnsubscribe`,
  '/disiscrivi-outreach': `${CF_FN_BASE}/outreachUnsubscribe`,
  '/disiscrivi-newsletter': `${CF_FN_BASE}/newsletterManageSubscription`,
  '/disiscrivi-promemoria-salvati': `${CF_FN_BASE}/savedJobsDigestUnsubscribe`,
  '/disiscrivi-promemoria-candidature': `${CF_FN_BASE}/applicationIntentReminderUnsubscribe`,
};

// Returns the upstream Cloud Function origin for an unsubscribe path (bare or
// trailing-slash form), or null if the path is not a registered proxy.
function unsubProxyOrigin(pathname) {
  for (const [base, origin] of Object.entries(UNSUB_PROXIES)) {
    if (pathname === base || pathname === `${base}/`) return origin;
  }
  return null;
}

const SOCIAL_REDIRECT_ORIGIN = 'https://frontaliereticino.ch';
const SOCIAL_REDIRECT_PATH_RE = /^\/social\/r\/([a-f0-9]{20})\/$/u;
const SOCIAL_REDIRECT_QUERY_FIELDS = Object.freeze([
  'to', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content',
]);
const SOCIAL_REDIRECT_SOURCES = new Set([
  'facebook', 'instagram', 'linkedin', 'reddit', 'telegram', 'tiktok', 'threads', 'youtube',
]);
const SOCIAL_REDIRECT_CAMPAIGN_RE = /^[a-z][a-z0-9_]{1,63}$/u;

function socialRedirectFailure(status = 404) {
  return new Response(status === 405 ? 'Method not allowed' : 'Not found', {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      ...(status === 405 ? { Allow: 'GET, HEAD' } : {}),
    },
  });
}

/** Resolve a stable first-party social link without permitting external redirects. */
export async function socialRedirectResponse(request, url = new URL(request.url)) {
  if (!url.pathname.startsWith('/social/r/')) return null;
  const match = SOCIAL_REDIRECT_PATH_RE.exec(url.pathname);
  if (!match || url.origin !== SOCIAL_REDIRECT_ORIGIN) return socialRedirectFailure();
  if (request.method !== 'GET' && request.method !== 'HEAD') return socialRedirectFailure(405);
  if (url.searchParams.size !== SOCIAL_REDIRECT_QUERY_FIELDS.length
    || SOCIAL_REDIRECT_QUERY_FIELDS.some((field) => url.searchParams.getAll(field).length !== 1)) {
    return socialRedirectFailure();
  }

  const target = url.searchParams.get('to') || '';
  const source = url.searchParams.get('utm_source') || '';
  const medium = url.searchParams.get('utm_medium') || '';
  const campaign = url.searchParams.get('utm_campaign') || '';
  const content = url.searchParams.get('utm_content') || '';
  if (!target || target.length > 3072 || !target.startsWith('/') || target.startsWith('//')
    || /[\\\u0000-\u001f\u007f]/u.test(target)
    || !SOCIAL_REDIRECT_SOURCES.has(source) || medium !== 'social'
    || !SOCIAL_REDIRECT_CAMPAIGN_RE.test(campaign) || content.length > 256
    || /[\u0000-\u001f\u007f]/u.test(content)) {
    return socialRedirectFailure();
  }

  let destination;
  try {
    destination = new URL(target, SOCIAL_REDIRECT_ORIGIN);
  } catch {
    return socialRedirectFailure();
  }
  if (destination.origin !== SOCIAL_REDIRECT_ORIGIN || destination.username || destination.password
    || (destination.pathname !== '/' && !destination.pathname.endsWith('/'))
    || destination.pathname.startsWith('/social/r/')
    || [...destination.searchParams.keys()].some((key) => key.toLowerCase().startsWith('utm_'))) {
    return socialRedirectFailure();
  }

  const identity = JSON.stringify({ version: 1, target, source, medium, campaign, content });
  try {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
    const key = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('').slice(0, 20);
    if (key !== match[1]) return socialRedirectFailure();
  } catch {
    return socialRedirectFailure();
  }

  destination.searchParams.set('utm_source', source);
  destination.searchParams.set('utm_medium', medium);
  destination.searchParams.set('utm_campaign', campaign);
  destination.searchParams.set('utm_content', content);
  return new Response(null, {
    status: 302,
    headers: {
      Location: destination.toString(),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

// ── Keeping the credential out of Cloud Run's request log (#5746) ───────────
//
// Cloud Run writes `httpRequest.requestUrl` — the whole URL, query string
// included — for every invocation of the five functions above, into the
// `_Default` bucket, readable by anybody with `logging.viewer`. Measured over
// the seven days to 2026-08-13: 3.131 requests carrying BOTH an address and a
// credential, 995 distinct real addresses. Identity and session key, appaired,
// in a log.
//
// The SPA's own calls (~89% of that volume) moved into a POST body, which needs
// nothing from here. What is left is a link inside an email, and that link
//
//   - is a GET issued by a mail client, so it has no body to move anything into;
//   - must keep working with NO JavaScript — these five functions render the
//     confirmation page themselves for exactly that reason, so the fragment `#`,
//     which never reaches a server at all, is not available either;
//   - was minted years ago in some cases and cannot be reshaped retroactively;
//   - may arrive as an RFC 8058 one-click POST, whose body is fixed to
//     `List-Unsubscribe=One-Click` and whose identifiers RFC 8058 puts in the URI.
//
// So the move happens HERE, on the hop the recipient's client never sees: the
// sensitive parameters come off the upstream URL and go back on as a request
// header. Method, body, status and response body are untouched — a human still
// gets the same rendered page, a one-click POST still POSTs, and #5711's verb
// gate still sees the verb the client actually used. An old link and a new link
// are byte-identical here, because the transformation is applied to whatever
// arrives rather than to whatever we mint.
//
// The header is a TRANSPORT and grants nothing: every value in it is verified
// upstream exactly as it was on the query string.
export const PRIVATE_PARAMS_HEADER = 'X-Fte-Private-Params';

// Set by an upstream that actually read the header
// (functions/src/lib/privateRequestParams.js). Its ABSENCE is what licenses the
// legacy replay below.
export const PRIVATE_PARAMS_ACK_HEADER = 'x-fte-private-params-read';

/**
 * The parameters that must not appear in a request-log row.
 *
 * `email`/`ne` are the identity, `token`/`t`/`ac` are the credential, and it is
 * the PAIR that makes a log line usable — but each half is moved on its own,
 * because "only an address" is still personal data and "only a code" is still a
 * key. Everything else stays on the URL on purpose: `action`, `alertId`, `uid`,
 * `c`, `format`, `utm_*` are what make the request log worth keeping, and none
 * of them identifies a person or opens a session.
 */
export const PRIVATE_UNSUB_PARAMS = Object.freeze(['email', 'ne', 'token', 't', 'ac']);

/**
 * Statuses that may mean "the upstream did not understand the header".
 *
 * A pre-#5746 function handed a stripped URL answers 400 (missing address —
 * newsletterManageSubscription, jobAlertUnsubscribe) or 403 (credential failed
 * to verify because it never arrived — savedJobsDigestUnsubscribe,
 * applicationIntentReminderUnsubscribe, outreachUnsubscribe). They refuse
 * BEFORE any write, so replaying them is
 * side-effect free. 5xx is deliberately not here: a 500 may land after a write,
 * and repeating it would be the one way this could unsubscribe somebody twice.
 */
const LEGACY_REPLAY_STATUSES = new Set([400, 403]);

/**
 * Split a proxied unsubscribe query string into the half that may be logged and
 * the half that may not.
 *
 * Order and repetition are preserved within each half, so the upstream sees the
 * same multi-value parameters it would have seen on the URL. Both halves are
 * `URLSearchParams`, and the upstream parses the header with `URLSearchParams`
 * too — the two sides are inverse by construction rather than by an escaping
 * convention somebody has to keep in step.
 *
 * @param {URLSearchParams} searchParams
 * @returns {{publicParams: URLSearchParams, privateParams: URLSearchParams}}
 */
export function splitPrivateUnsubParams(searchParams) {
  const publicParams = new URLSearchParams();
  const privateParams = new URLSearchParams();
  for (const [key, value] of searchParams) {
    if (PRIVATE_UNSUB_PARAMS.includes(key)) privateParams.append(key, value);
    else publicParams.append(key, value);
  }
  return { publicParams, privateParams };
}

// Edge-cache TTLs for shard pages. Two layers, deliberately different:
//
//   ORIGIN_CACHE_TTL (2h) — the 2xx/3xx TTL in `cf.cacheTtlByStatus` on the
//   origin fetch: CF caches the ORIGIN response (tiered/cross-colo) so repeat
//   misses don't re-contact GitHub Pages. 5xx are never stored.
//
//   JOB_SHARD_NEGATIVE_TTL (5 min) — the 4xx TTL of the same fetch for the
//   job shards. With cacheEverything an origin 404 is cached too, and a job
//   page is requested BEFORE it exists: the dataset and the job-canon map reach
//   the CDN ahead of the shard push, so a client that follows them hits the
//   origin while Pages still answers 404. At the old 2h a colo kept that 404
//   (or the 301 to the hub derived from it) for two hours while other colos
//   already served 200 — on 2026-12-19 Googlebot, always in ATL, got 404/301
//   for seven Ticino ads until 16:12Z although the pages were live from
//   14:26Z. 5 min bounds that window. The price: URLs that are really dead
//   (about 51k requests/day, see NOT_FOUND_CACHE_CONTROL) reach GitHub Pages
//   again every 5 min per colo instead of every 2 h — at most that order of
//   magnitude per day, to be re-measured on the `edgeWorkerFetch` 404 logs.
//   Articles come from the R2 mirror and stamp their own 60 s on a 404.
//
//   No other layer the Worker controls may hold a job-URL 404, or the 301 to
//   the hub that recoverMissingJobToCantonRoot derives from it, longer than
//   JOB_SHARD_NEGATIVE_TTL: the Cache API alias entry
//   (JOB_ALIAS_NEGATIVE_CACHE_TTL) and the Cache-Control of those responses
//   (JOB_NOT_FOUND_CACHE_CONTROL) are tied to it, and
//   tests/locale-router-job-negative-ttl.test.ts fails if any exceeds 300 s.
//
//   CACHE_MAX_AGE (6h) — `max-age`/`s-maxage` stamped on the 200 responses we
//   return. CORRECTION (2026-06-11, vs the #1865 rationale): this does NOT
//   stop re-invocations — a routed Worker runs before the cache on every
//   request (confirmed by docs and by flat invocation counts post-#1865). It
//   still helps browsers and downstream proxies hold the page, and it is the
//   Cache-Control crawl-side fetchers see.
//   Safe against stale-HTML 404s: superseded CDN asset hashes are retained
//   GRACE_DAYS=7 (prune-cdn-assets.mjs), far longer than this TTL, so HTML
//   served up to 6h stale still resolves every referenced /assets hash. Live
//   job data is client-fetched fresh from the CDN at runtime (not baked into
//   this cached HTML), so a 6h-stale SEO shell is fine.
//
//   FAIL_OPEN_CACHE_TTL (24h) — s-maxage on the apex-keyed cache.put copy:
//   how long the fail-open path can serve a page once the Worker is over the
//   daily cap. 24h spans the worst case (cap hit right after a put, reset at
//   00:00 UTC). Staleness is bounded by the same CDN-asset GRACE_DAYS=7
//   argument above. Browser max-age stays short (300) so humans who get a
//   fail-open HIT revalidate soon after.
const CACHE_MAX_AGE = 21600; // 6 h — eyeball-side (Worker response)
const ORIGIN_CACHE_TTL = 7200; // 2 h — origin-fetch side (cf.cacheTtl)
const FAIL_OPEN_CACHE_TTL = 86400; // 24 h — apex-keyed Cache API copy (fail-open failover)

// Preserve positive and negative TTLs, but never store 5xx or the
// request-specific 428/429/431 statuses forbidden by RFC 6585. Disjoint ranges
// avoid relying on precedence between a status and an overlapping range.
function publicOriginCacheOptions(ttl, negativeTtl = ttl) {
  return {
    cacheEverything: true,
    cacheTtlByStatus: {
      '200-299': ttl,
      '300-399': ttl,
      '400-427': negativeTtl,
      '428-429': -1,
      '430': negativeTtl,
      '431': -1,
      '432-499': negativeTtl,
      '500-599': -1,
    },
  };
}

export const JOB_SHARD_NEGATIVE_TTL = 300; // 5 min — see the TTL block above
const SHARD_ORIGIN_FETCH_CF = publicOriginCacheOptions(ORIGIN_CACHE_TTL, JOB_SHARD_NEGATIVE_TTL);

// Cache-Control stamped on shard 404s. ~51k/day of shard traffic is crawlers
// re-fetching DEAD job URLs from memory (old canton/slug variants, pruned
// jobs) — 404 is the correct status (no page can exist for them: the
// traffic-evidence gate caps soft-landing emission, and 391k bridge pages
// would blow the Pages 10 GB cap), but without Cache-Control every repeat hit
// re-invokes the Worker. s-maxage lets the edge absorb repeats; short
// browser max-age so a human who lands on a just-published URL that
// transiently 404'd retries fresh soon after.
//
// NOT_FOUND_CACHE_CONTROL keeps the long s-maxage for decisions that do not
// flip on a deploy (410 Gone, retirements). Everything the shard 404 chain
// derives from an origin 404 of a job URL — the 404 itself and the 301s to a
// successor or to the hub — uses JOB_NOT_FOUND_CACHE_CONTROL instead, so a
// downstream cache cannot outlive the origin's JOB_SHARD_NEGATIVE_TTL (see the
// TTL block above). The Worker runs before the zone cache, so the shorter
// s-maxage does not add Worker invocations: it only reaches proxies.
const NOT_FOUND_CACHE_CONTROL = 'public, max-age=300, s-maxage=7200';
export const JOB_NOT_FOUND_CACHE_CONTROL =
  `public, max-age=${JOB_SHARD_NEGATIVE_TTL}, s-maxage=${JOB_SHARD_NEGATIVE_TTL}`;

// Freehire-grade Edge Cache Policies (sub-50ms TTFB on Cloudflare PoPs)
export const JOB_DETAIL_CACHE_CONTROL = 'public, max-age=0, s-maxage=86400, stale-while-revalidate=86400';
export const JOB_LISTING_CACHE_CONTROL = 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400';
export const INSIGHTS_CACHE_CONTROL = 'public, max-age=0, s-maxage=86400, stale-while-revalidate=604800';
export const PRIVATE_NO_STORE_CACHE_CONTROL = 'private, no-cache, no-store, must-revalidate';

export function determineCachePolicy(request, url) {
  // 1. Sessione autenticata o checkout: MAI memorizzare in cache
  const hasAuthCookie = request?.headers?.get('Cookie')?.match(/(?:session|token|__session|user_id|cart)=/i);
  const hasAuthHeader = Boolean(request?.headers?.get('Authorization'));
  const isPrivatePath = /^\/(?:candidatura-assistita|checkout|account|admin|api\/private)\b/i.test(url.pathname);

  if (hasAuthCookie || hasAuthHeader || isPrivatePath) {
    return {
      cacheControl: PRIVATE_NO_STORE_CACHE_CONTROL,
      bypassEdgeCache: true,
    };
  }

  // 2. Dettaglio annuncio di lavoro
  if (/^\/(?:[a-z]{2}\/)?(?:offerte-lavoro-svizzera|lavoro)\/[^/]+\/?$/i.test(url.pathname)) {
    return {
      cacheControl: JOB_DETAIL_CACHE_CONTROL,
      bypassEdgeCache: false,
      edgeTtl: 86400,
    };
  }

  // 3. Listing principale delle offerte
  if (/^\/(?:[a-z]{2}\/)?(?:offerte-lavoro-svizzera|lavoro)\/?$/i.test(url.pathname)) {
    return {
      cacheControl: JOB_LISTING_CACHE_CONTROL,
      bypassEdgeCache: false,
      edgeTtl: 300,
    };
  }

  // 4. Pagine Programmatiche Market Insights
  if (/^\/(?:[a-z]{2}\/)?(?:insights|stipendi)\b/i.test(url.pathname)) {
    return {
      cacheControl: INSIGHTS_CACHE_CONTROL,
      bypassEdgeCache: false,
      edgeTtl: 86400,
    };
  }

  return null;
}


// Canton-drift 404 recovery — real HTTP 301 (upgrade of the soft-404+JS path).
//
// A job slug is globally unique, but the canton (URL section) was re-derived
// every crawl, so the same slug migrated between sections and the previously-
// indexed URL orphaned → 404. public/404.html already recovers these at request
// time (look the slug up in /job-canon/<shard>.json, then `location.replace`),
// but that is a soft-404: GitHub Pages serves the orphan with HTTP 404 and only
// the JS does the redirect, so Google may not pass full link equity. For the
// en/de/fr shard traffic this Worker already sees, we can do better: on a shard-
// origin 404 for a job-detail path whose slug IS in the map (a confirmed orphan
// with a real canonical 200 page), respond with a genuine HTTP 301 → full equity
// transfer, no JS round-trip. (Scope: only known slugs get a 301 — an unknown/
// expired slug, or a freshly-published URL that 404'd transiently, falls through
// to the existing 404 + 404.html JS soft-fallback, so we never PERMANENTLY
// redirect a path we can't confirm. IT traffic is not routed through this Worker
// and keeps the soft path — see wrangler.toml.)
//
// The slug→{locale: section-prefix} map is emitted by jobCanonRedirectMapPlugin
// and pushed to cdn.frontaliereticino.ch/job-canon/<shard>.json (CDN-offloaded,
// same as /data and /og — see deploy-it-pages-prep.sh step_push_cdn). During the
// reshard migration this Worker checks the v2 hash shard first, then falls back
// to that v1 path only when v2 is absent. The browser 404 consumer stays on v1
// until S2. Fetched here as a plain cross-origin subrequest (Workers fetch() is
// not CORS-bound, unlike public/404.html's browser-context fetch) and edge-cached
// (cacheEverything + cacheTtlByStatus) so repeat 404s for the same shard don't
// re-hit the CDN. Errors fail closed; a miss after both versions leaves the
// normal 404 path in control.
//
// LOCALE-AWARE (do NOT collapse): the slug segment is IDENTICAL across all 4
// locales — only the section prefix is localized. The map value is therefore a
// per-locale object `{ it, en, de, fr }`; we look up the prefix for the REQUEST's
// own locale. A bare string value (legacy IT-only map, e.g. served during a
// deploy window where the new Worker runs against a not-yet-rebuilt map) or a
// missing per-locale prefix returns null → soft 404, so the Worker NEVER issues a
// permanent 301 that crosses locales (which would de-index the localized canonical
// and is far worse than the soft-404 it replaces).
//
// Baseline matching mirrors public/404.html (jobRe + v1 shard key) and
// jobCanonRedirectMapPlugin; the v2 hash mirrors services/jobSlugShards.ts.
// Numeric suffixes additionally require a verified registry target in this
// server-side recovery path. These helpers are mirrored, not imported: this
// Worker is a standalone runtime deployed by wrangler, not part of the Vite
// bundle, so it cannot share the TS build-plugin modules. Keep the copies in
// lockstep when touching any one.
const JOB_DETAIL_RE =
  /^(?:\/(?:en|de|fr))?\/(?:cerca-lavoro|find-jobs|jobs-im|jobs-in|trouver-emploi|job-search|jobsuche|recherche-emploi)-[a-z-]+\/([^/]+)(?:\/(\d+))?\/?$/;

// Cross-locale company-hub prefix recovery (see recoverCrossLocaleCompanyPrefix).
// Company-hub URLs carry a LOCALIZED prefix on the last path segment:
//   IT azienda-   EN company-   DE unternehmen-   FR entreprise-
// The build emits each locale's hub ONLY under that locale's prefix, so a hub
// requested with a foreign prefix (e.g. the IT `azienda-` kept on an /fr route)
// is a hard origin 404. COMPANY_HUB_RE captures the locale-route prefix and the
// last segment generically; the prefix alternation lives ONLY in
// COMPANY_PREFIX_RE (single source of truth, no literal re-duplication).
const COMPANY_PREFIX_BY_LOCALE = { en: 'company', de: 'unternehmen', fr: 'entreprise' };
const COMPANY_PREFIX_RE = /^(?:azienda|company|unternehmen|entreprise)-(.+)$/;
const COMPANY_HUB_RE =
  /^(\/(?:en|de|fr)\/(?:cerca-lavoro|find-jobs|jobs-im|jobs-in|trouver-emploi|job-search|jobsuche|recherche-emploi)-[a-z-]+)\/([^/]+)\/?$/;
// Same shape without a locale prefix: the Italian section (`/cerca-lavoro-<canton>/`).
const COMPANY_HUB_IT_RE = /^(\/cerca-lavoro-[a-z-]+)\/([^/]+)\/?$/;

// Legacy related-search CLUSTER orphans (last segment `ricerca-/search-/suche-/
// recherche-…`, the old per-canton cluster format migrated to
// `/cerca-lavoro-svizzera/ricerca-<role>-<city>/`). The KNOWN ones are listed in
// data/search-cluster-301-map.json and are served by the origin itself
// (searchConsoleCompat bridges), so they never reach the 404 chain below. The
// Worker used to 301 every OTHER `ricerca-*` slug to the national board; that
// generative redirect turned any invented cluster URL into a 301 to a listing,
// which Google classifies as a soft 404. An unknown cluster slug now stays a
// real 404 (with the localized page from renderNotFoundPage) only if the board
// cannot be served: see serveUnknownSearchCluster. The national boards remain the
// primary link of that page.
const NATIONAL_BOARD_BY_LOCALE = {
  it: '/cerca-lavoro-svizzera/',
  en: '/en/find-jobs-switzerland/',
  de: '/de/jobs-in-schweiz/',
  fr: '/fr/trouver-emploi-suisse/',
};

// Job pages link searches computed from the current posting, but a static page
// exists only for the admitted candidates (scripts/lib/related-search-admission.mjs).
// Every other search answers with the national board, whose SPA runs the query
// from the URL, under an explicit noindex: reachable for people, and no soft 404
// for search engines because nothing here can be indexed.
const SEARCH_CLUSTER_WORD_BY_LOCALE = { it: 'ricerca', en: 'search', de: 'suche', fr: 'recherche' };
const SEARCH_CLUSTER_PATH_RE = /^(?:\/(en|de|fr))?\/[a-z0-9-]+\/(ricerca|search|suche|recherche)-[a-z0-9]+(?:-[a-z0-9]+)*\/$/u;
const SEARCH_CLUSTER_PATH_MAX_LENGTH = 120;
const SEARCH_CLUSTER_FALLBACK_CACHE_CONTROL = 'public, max-age=300, s-maxage=3600';
const JOB_CANON_MARKER_UNAVAILABLE_HEADER = 'x-frontaliere-job-canon-marker-unavailable';

export async function serveUnknownSearchCluster(request, response, dispatch) {
  if (response.headers.get(JOB_CANON_MARKER_UNAVAILABLE_HEADER) === '1') {
    // Do not turn an unverified job-detail 404 into a board page. The marker is
    // only an internal handoff signal and must never reach the public response.
    const headers = new Headers(response.headers);
    headers.delete(JOB_CANON_MARKER_UNAVAILABLE_HEADER);
    const stripped = new Response(request.method === 'HEAD' ? null : response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
    return stripped;
  }
  if (response.status !== 404 || (request.method !== 'GET' && request.method !== 'HEAD')) return response;
  const { pathname } = new URL(request.url);
  const match = pathname.length <= SEARCH_CLUSTER_PATH_MAX_LENGTH && pathname.match(SEARCH_CLUSTER_PATH_RE);
  if (!match) return response;
  const locale = match[1] || 'it';
  if (match[2] !== SEARCH_CLUSTER_WORD_BY_LOCALE[locale]) return response;
  const board = await dispatch(new Request(new URL(NATIONAL_BOARD_BY_LOCALE[locale], request.url), { method: 'GET' }));
  if (board.status !== 200) return response;
  const headers = new Headers(board.headers);
  headers.set('X-Robots-Tag', 'noindex, follow');
  headers.set('Cache-Control', SEARCH_CLUSTER_FALLBACK_CACHE_CONTROL);
  headers.delete('ETag');
  headers.delete('Last-Modified');
  return new Response(request.method === 'HEAD' ? null : board.body, { status: 200, headers });
}

// Legacy listing-pagination recovery. The old listing URL format
//   /<locale>/<section>-<canton>/<filter>/page-<N>/   (filter ∈ the "all jobs"
// word per locale: tutte/tutti · alle · tous/toutes · all) was retired; every
// `/page-N/` now hard-404s on origin (verified live — even page-1). These are
// real legacy listing pages (Google indexed the deep pagination), and the canton
// section root is always a live 200, so it is the correct topical home. We 301
// there (real link-equity transfer) instead of leaving the soft-404, which the
// SPA fallback MIS-recovered to the homepage: public/404.html's job-detail jobRe
// matches only a SINGLE trailing segment, so the multi-segment pagination path
// fell through to spaRedirect('/'). The `/page-\d+/` + known-filter shape is
// specific enough that fake/garbage cantons effectively never reach here (those
// are scanner noise on shallow paths), so the canton-root target is safe (no
// 301→404). Group 1 captures the section root. MIRRORS public/404.html pagRe.
const LEGACY_PAGINATION_RE =
  /^((?:\/(?:en|de|fr))?\/(?:cerca-lavoro|find-jobs|jobs-im|jobs-in|trouver-emploi|job-search|jobsuche|recherche-emploi)-[a-z-]+)\/(?:tutte|tutti|alle|tous|toutes|all)\/page-\d+\/?$/;

// Canton-root-validity guard (#3015, follow-up of #3001's "Non implementato").
//
// Two 404 shapes were left on the soft-404 (public/404.html client JS) path
// instead of a real 301: (a) a company-hub orphan whose locale prefix is
// ALREADY correct but the hub itself was pruned from the build (company no
// longer listed — recoverCrossLocaleCompanyPrefix's "already canonical" loop
// guard intentionally no-ops here, there is no prefix to fix), and (b) a
// job-detail 404 whose slug is genuinely expired (not a canton-drift — the
// slug is simply not in /job-canon at all, so recoverCantonDriftOrphan misses).
// Both cases fall back to the canton SECTION ROOT — the same target
// public/404.html's JS already redirects to (its `sectionRoot` variable) — so
// upgrading to a real 301 is a pure link-equity win IF the target is live.
//
// Unlike the map-verified recoverCantonDriftOrphan (the map only contains
// slugs confirmed live at build time), the section-root path here is DERIVED
// from free-form URL segments ([a-z-]+ in both COMPANY_HUB_RE and JOB_DETAIL_RE has no canton
// allowlist) with no prior verification — a garbage/fake canton segment would
// 301 into a dead end. So: verify with a subrequest before redirecting; a
// miss/non-200/timeout returns false and the caller falls through to the
// EXISTING soft-404 (never worse than before this guard existed).
//
// Scope note (sibling-pattern-fix check, AGENTS.md #6): recoverLegacyPagination
// also derives its section-root 301 target from free-form URL segments without
// this guard — but that is a pre-existing, already-shipped, already-tested
// design from PR #3001 with its OWN documented narrowness argument ("the
// /page-\d+/ + known-filter shape is specific enough that fake/garbage cantons
// effectively never reach here") and adding the guard there breaks its
// existing test fixtures (tests/locale-router-legacy-pagination-301.test.ts
// asserts an unconditional 301 on origin-404 alone). recoverCrossLocaleCompanyPrefix
// is a deterministic same-resource prefix SWAP ("Purely synchronous... the
// prefix↔locale mapping is deterministic" — its own comment), not a
// best-guess ancestor fallback, and retrofitting the guard there likewise
// breaks tests/locale-router-xlocale-company-prefix-301.test.ts. Both are
// judged false positives for this pattern (documented, tested, pre-existing
// design distinct from the two brand-new no-narrowness fallbacks below) rather
// than left silently unfixed.
const CANTON_ROOT_GUARD_TIMEOUT_MS = 2000;

// Classifies a positive 200, definitive absence, and unavailable verification.
// GET (not HEAD) to match every other origin-fetch's caching convention in
// this file; the body is never read. Edge-cached via cacheEverything so many
// orphans that share one canton root (e.g. several pruned company hubs in the
// same canton) cost a single origin round trip. ORIGIN_CACHE_TTL (2 h) holds a
// 200; a 404 is held only JOB_SHARD_NEGATIVE_TTL. This is the same cache entry
// the page itself is later served from (same origin URL), so a probe that hits
// a successor or hub page before it is published must not leave a 2 h 404
// behind for the real request.
// `probe`, when given, receives why the answer was 'unavailable' (log only).
async function redirectTargetAvailability(pathname, origin, probe = null) {
  return probeAvailability(new URL(pathname, `https://${origin}`), {
    cf: publicOriginCacheOptions(ORIGIN_CACHE_TTL, JOB_SHARD_NEGATIVE_TTL),
  }, probe);
}

async function probeAvailability(upstream, fetchInit, probe) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CANTON_ROOT_GUARD_TIMEOUT_MS);
  try {
    const resp = await fetch(upstream.toString(), { signal: controller.signal, ...fetchInit });
    if (resp.status === 200) return 'live';
    if (resp.status === 404 || resp.status === 410) return 'missing';
    if (probe) Object.assign(probe, { cause: 'http-status', upstreamStatus: resp.status });
    return 'unavailable';
  } catch (error) {
    if (probe) Object.assign(probe, verificationFailure(error, controller.signal));
    return 'unavailable';
  } finally {
    clearTimeout(timer);
  }
}

// Ancestor guesses still need a positive 200 before any redirect. Exact
// registry aliases additionally distinguish transient failure from absence.
async function redirectTargetIsLive(pathname, origin) {
  return (await redirectTargetAvailability(pathname, origin)) === 'live';
}

const CANTON_ROOT_MEMO_TTL_MS = 5 * 60_000;
const CANTON_ROOT_MEMO_LIMIT = 128;
const cantonRootMemo = new Map();

async function cantonRootIsLive(pathname, origin) {
  const route = matchSection(pathname);
  // An editorial section is no canton root and has no origin host to ask.
  if (EDITORIAL_SECTIONS.has(route?.section)) return false;
  if (!route || pathname !== `${route.prefix}/`) return redirectTargetIsLive(pathname, origin);
  const upstream = new URL(pathname, `https://${origin}`);
  const key = upstream.href;
  const checkedAt = Date.now();
  if ((cantonRootMemo.get(key) ?? 0) > checkedAt) return true;
  cantonRootMemo.delete(key);
  // A cached upstream 200 would restart the five-minute window after removal.
  const availability = await probeAvailability(upstream, {
    headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
    cf: { cacheEverything: false, cacheTtl: 0 },
  });
  if (availability !== 'live') return false;
  if (cantonRootMemo.size >= CANTON_ROOT_MEMO_LIMIT) {
    cantonRootMemo.delete(cantonRootMemo.keys().next().value);
  }
  cantonRootMemo.set(key, checkedAt + CANTON_ROOT_MEMO_TTL_MS);
  return true;
}

// Why a verification fetch or its JSON parse threw. Only the error class is
// logged: the message could quote the requested URL.
function verificationFailure(error, signal) {
  if (signal?.aborted) return { cause: 'timeout' };
  if (error instanceof SyntaxError) return { cause: 'invalid-json' };
  return { cause: 'exception', error: error instanceof Error ? error.name : 'NonErrorThrow' };
}

function httpStatusFailure(response) {
  return { cause: 'http-status', upstreamStatus: response.status };
}

// A deliberate fail-closed 503: the Worker could not prove that the redirect
// target is live or absent. `stage` names the check that could not answer and
// `cause` why, so these lines can be told apart from `router-exception`. Both
// are log fields only; the response is the same for every stage and cause.
function aliasVerificationUnavailable(url, stage, failure) {
  return edgeFailureResponse(
    url,
    'alias-verification',
    'Redirect verification temporarily unavailable',
    { 'Retry-After': '60', 'Cache-Control': 'no-store' },
    { stage, ...failure },
  );
}

// Log only a bounded reason and optional HTTP status. The public URL can
// contain employer or job details, so marker failures deliberately omit it.
function logJobCanonMarkerUnavailable(outcome) {
  const details = {
    event: 'job_canon_marker_unavailable',
    reason: outcome.reason,
    ...(Number.isInteger(outcome.status) ? { status: outcome.status } : {}),
  };
  try {
    console.error(details);
  } catch {
    // Diagnostics must not alter the recovery response.
  }
}

const MAP_FETCH_TIMEOUT_MS = 2000;
const JOB_CANON_CACHE_TTL = 21600; // 6 h — map changes only on deploy
const JOB_ALIAS_REDIRECT_CACHE_TTL = 86400; // 24 h — verified slug mappings are stable
const JOB_ALIAS_NEGATIVE_CACHE_TTL = JOB_SHARD_NEGATIVE_TTL; // 5 min — never longer than the origin 404 it mirrors
const JOB_ALIAS_CACHE_KEY_PREFIX = '/__worker-cache/job-alias-v2/';
const JOB_ALIAS_CACHE_DIAGNOSTIC_HEADER = 'x-frontaliere-canon-cache';
const CANTON_DRIFT_CANONICAL_NULL = Symbol('canton-drift-canonical-null');
function isValidJobCanonBuildId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 20
    && [...value].every((char) => char >= '0' && char <= '9');
}

// The CDN publish writes this marker after its complete payload. Bridge removal
// relies on that ordering: a marker failure must prevent map-based redirects.
async function fetchJobCanonBuildId(outerSignal) {
  const controller = new AbortController();
  const signal = outerSignal ?? controller.signal;
  const timer = outerSignal ? undefined : setTimeout(() => controller.abort(), MAP_FETCH_TIMEOUT_MS);
  try {
    const markerUrl = new URL('/cdn-build-id.txt', CDN_BASE);
    const response = await fetch(markerUrl.toString(), {
      signal,
      headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
      // The CDN rule excludes this path. Keep the Worker subrequest uncached
      // without Request.cache, which requires a compatibility flag not enabled
      // by this Worker; cacheTtl 0 and no-cache also bypass origin reuse.
      cf: { cacheEverything: false, cacheTtl: 0 },
    });
    if (!response.ok) {
      return { kind: 'unavailable', reason: 'http-status', status: response.status };
    }
    const buildId = (await response.text()).trim();
    if (!buildId) return { kind: 'unavailable', reason: 'empty' };
    if (!isValidJobCanonBuildId(buildId)) return { kind: 'unavailable', reason: 'invalid' };
    return { kind: 'available', buildId };
  } catch {
    return { kind: 'unavailable', reason: signal.aborted ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}
const JOB_RECOVERY_MARKER_TTL_MS = 30_000;
const JOB_RECOVERY_MARKER_FAILURE_TTL_MS = 5_000;
const JOB_RECOVERY_MARKER_WAIT_STEP_MS = 50;
let jobRecoveryMarkerMemo;
let jobRecoveryMarkerRefresh;

async function fetchJobRecoveryMarker(requestState) {
  const startedAt = Date.now();
  if (jobRecoveryMarkerMemo?.expiresAt > startedAt) return jobRecoveryMarkerMemo.marker;
  const pending = jobRecoveryMarkerRefresh;
  if (pending?.expiresAt > startedAt) {
    // Wait on a timer owned by this request, and share only the settled marker.
    // Cloudflare can cancel the request context that owns the refresh fetch.
    while (!pending.marker && jobRecoveryMarkerRefresh === pending && Date.now() < pending.waitUntil) {
      const delay = Math.min(JOB_RECOVERY_MARKER_WAIT_STEP_MS, pending.waitUntil - Date.now());
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    return pending.marker ?? { kind: 'unavailable', reason: 'refresh-in-progress' };
  }
  // The lease also expires if the owning request is cancelled before settling.
  const refresh = {
    expiresAt: startedAt + JOB_RECOVERY_MARKER_FAILURE_TTL_MS,
    waitUntil: startedAt + MAP_FETCH_TIMEOUT_MS + JOB_RECOVERY_MARKER_WAIT_STEP_MS,
    marker: undefined,
  };
  jobRecoveryMarkerRefresh = refresh;
  const marker = await fetchJobCanonBuildId();
  if (jobRecoveryMarkerRefresh === refresh) {
    const expiresAt = marker.kind === 'available'
      ? startedAt + JOB_RECOVERY_MARKER_TTL_MS
      : Date.now() + JOB_RECOVERY_MARKER_FAILURE_TTL_MS;
    refresh.marker = marker;
    jobRecoveryMarkerMemo = { marker, expiresAt };
    if (marker.kind === 'unavailable') requestState.markerFailureMemo = jobRecoveryMarkerMemo;
    jobRecoveryMarkerRefresh = undefined;
  }
  return marker;
}

export function resetJobRecoveryMemosForTests() {
  jobRecoveryMarkerMemo = undefined;
  jobRecoveryMarkerRefresh = undefined;
  historicalRouteManifestMemo = undefined;
  cantonRootMemo.clear();
}

// CDN-offloaded (see comment above recoverCantonDriftOrphan). MIRRORS the
// literal in public/404.html — duplicated, not imported, same reason as
// JOB_DETAIL_RE above (standalone Worker runtime, not part of the Vite bundle).
// Renamed from JOB_CANON_CDN_BASE (issue #4881 Fase 3): the value is the
// generic R2/CDN custom domain, not job-canon-specific — servePushedEdgeFile
// below reads a second, unrelated key family (sitemap/rss/llms.txt) from the
// same base, so a job-canon-scoped name would be misleading. One constant,
// reused, instead of a second copy of the literal (which would itself trip
// check-sibling-patterns.mjs).
// Exported (like SECTION_ROUTES above) so scripts/publish-edge-files.mjs can
// build the same CDN URL it PUTs the file to, instead of a second hardcoded
// copy of this domain — single source of truth for both the read (this
// Worker) and write (that script) sides of the same key family.
export const CDN_BASE = SECTION_TREE_LAYOUT_CDN_BASE;
let validatedSectionLayout;
let sectionLayoutReadSequence = 0;

export const sectionTreeLayoutReader = createSectionTreeLayoutReader({
  url: SECTION_TREE_LAYOUT_REGISTRY_URL,
  // Through the counting wrapper below, so the registry read is a counted
  // subrequest like every other one.
  async fetchImpl(...args) {
    const sequence = ++sectionLayoutReadSequence;
    const checkedAt = Date.now();
    validatedSectionLayout = undefined;
    const response = await fetch(...args);
    if (response.ok) {
      try {
        const body = await response.clone().text();
        if (body.length <= 64 * 1024) {
          const registry = parseSectionTreeLayoutRegistry(JSON.parse(body));
          if (sequence === sectionLayoutReadSequence) {
            validatedSectionLayout = {
              expiresAt: checkedAt + SECTION_TREE_LAYOUT_CACHE_TTL_MS,
              sections: new Set([...STATIC_SECTION_TREE_FANOUT, ...Object.keys(registry.sections)]),
            };
          }
        }
      } catch {
        // The reader owns normal routing and fallbacks for invalid registries.
      }
    }
    return response;
  },
});

// Test harnesses reset the isolate-local registry cache between mocked R2
// responses. Production keeps the same reader for the lifetime of the isolate.
export function resetSectionTreeLayoutCacheForTests() {
  sectionLayoutReadSequence += 1;
  validatedSectionLayout = undefined;
  sectionTreeLayoutReader.reset();
}

// Apple Pay domain verification is deliberately a fallback-only edge copy.
// The Pages origin remains authoritative whenever the repository file is
// deployed; R2 only covers the propagation window (or a missing origin file).
export const APPLE_PAY_DOMAIN_VERIFICATION_PATH =
  '/.well-known/apple-developer-merchantid-domain-association';
export const APPLE_PAY_DOMAIN_VERIFICATION_CDN_KEY =
  `/edge${APPLE_PAY_DOMAIN_VERIFICATION_PATH}`;
export const APPLE_PAY_DOMAIN_VERIFICATION_CONTENT_TYPE = 'text/plain; charset=utf-8';
export const APPLE_PAY_DOMAIN_VERIFICATION_CACHE_TTL = 300;

// GSC also discovers article ids and other languages' slugs under a localized
// section. Resolve only an exact, unambiguous identity in the publisher's
// registry, and verify the same-language page before sending a permanent 301.
function articleAliasRows(route, registry) {
  const group = route?.section === 'articolifrontaliere' ? 'blog'
    : route?.section === 'articolisvizzera' ? 'swiss' : null;
  const rows = group ? registry?.[group]
    : Object.prototype.hasOwnProperty.call(CORPUS_CANTON_SECTION_SLUGS, route?.section)
      ? registry?.cantons?.[route.section] : null;
  return isPlainObject(rows) ? rows : null;
}

function articleAliasIds(slug, rows, group, registry) {
  const own = (obj, key) => obj && Object.prototype.hasOwnProperty.call(obj, key);
  const ids = new Set();
  if (own(rows, slug)) ids.add(slug);
  if (group) {
    for (const locale of ['it', 'en', 'de', 'fr']) {
      const reverse = registry?.[`${group}Reverse`]?.[locale];
      if (own(reverse, slug) && typeof reverse[slug] === 'string') ids.add(reverse[slug]);
    }
  } else {
    // Canton registries have no reverse map; keep identity lookup inside the
    // requested section and reject collisions instead of taking the first row.
    for (const [id, slugs] of Object.entries(rows)) {
      if (['it', 'en', 'de', 'fr'].some((locale) => slugs?.[locale] === slug)) ids.add(id);
    }
  }
  return ids;
}

export function articleAliasTarget(pathname, registry) {
  let route = matchSection(pathname) || matchCorpusSection(pathname);
  let rows = articleAliasRows(route, registry);
  if (!rows) return null;
  const leaf = pathname.slice(route.prefix.length).match(/^\/([^/]+)(\/.+)?\/?$/);
  if (!leaf) return null;
  const slug = lowerSegment(leaf[1]);
  const hasNestedSuffix = Boolean(leaf[2]);
  let group = route.section === 'articolifrontaliere' ? 'blog'
    : route.section === 'articolisvizzera' ? 'swiss' : null;
  let ids = articleAliasIds(slug, rows, group, registry);
  if (group && ids.size === 0) {
    // The old national namespace also linked articles now owned by a canton.
    // Relocate only when neither national registry owns this exact identity
    // and exactly one known canton does. Never guess another canton from one.
    const other = group === 'blog' ? 'swiss' : 'blog';
    if (!isPlainObject(registry?.[other]) || articleAliasIds(slug, registry[other], other, registry).size) return null;
    const matches = [];
    for (const candidate of CORPUS_SECTION_ROUTES) {
      if (candidate.locale !== route.locale) continue;
      const candidateRows = articleAliasRows(candidate, registry);
      if (!candidateRows) continue;
      const candidateIds = articleAliasIds(slug, candidateRows, null, registry);
      if (candidateIds.size) matches.push({ route: candidate, rows: candidateRows, ids: candidateIds });
    }
    if (matches.length !== 1) return null;
    ({ route, rows, ids } = matches[0]);
    group = null;
  }
  if (ids.size !== 1) return null;
  const id = [...ids][0];
  const canonicalSlug = Object.prototype.hasOwnProperty.call(rows, id) && rows[id]?.[route.locale];
  if (typeof canonicalSlug !== 'string' || !canonicalSlug || /[\s/\\?#%]/u.test(canonicalSlug)) return null;
  // A malformed relative link can append a path to a live article URL. Drop
  // that suffix only when the first segment is already this locale's current
  // canonical slug; aliases, unknown slugs and cross-locale guesses still 404.
  if (hasNestedSuffix && (!group || canonicalSlug !== slug)) return null;
  const target = `${route.prefix}/${canonicalSlug}/`;
  if (!group && corpusSectionCanonicalDir(target, route) !== target) return null;
  if (normaliseRetiredPath(target) === normaliseRetiredPath(pathname.replace(/\/+$/, '') + '/')) return null;
  // A withdrawn canonical must not become a new target through a stale API.
  if (lookupRetired(target) !== undefined) return null;
  return target;
}

async function recoverArticleAlias(url, corpusEntry = null) {
  const route = corpusEntry ? matchCorpusSection(url.pathname) : matchSection(url.pathname);
  if (corpusEntry ? corpusEntry.status !== 'live'
    : !EDITORIAL_SECTIONS.has(route?.section)) return null;
  if (!route) return null;
  const articlePath = url.pathname.slice(route.prefix.length);
  const nationalArticleSection = EDITORIAL_SECTIONS.has(route.section);
  if (!/^\/[^/]+\/?$/.test(articlePath)
    && !(nationalArticleSection && /^\/[^/]+\/.+\/?$/.test(articlePath))) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  let target;
  try {
    const response = await fetch(`${ARTICLES_API_BASE_INJECTED_URL}/slugs.json`, {
      signal: controller.signal,
      cf: publicOriginCacheOptions(300),
    });
    if (response.status === 404 || response.status === 410) return null;
    if (!response.ok) return aliasVerificationUnavailable(url, 'article-registry', httpStatusFailure(response));
    const registry = await response.json();
    if (!articleAliasRows(route, registry)) {
      return aliasVerificationUnavailable(url, 'article-registry', { cause: 'invalid-shape' });
    }
    target = articleAliasTarget(url.pathname, registry);
  } catch (error) {
    return aliasVerificationUnavailable(url, 'article-registry', verificationFailure(error, controller.signal));
  } finally {
    clearTimeout(timer);
  }
  if (!target) return null;
  const targetRoute = matchCorpusSection(target);
  let targetEntry = corpusEntry;
  if (targetRoute && !targetEntry) {
    const sections = await loadCorpusSectionRegistry();
    if (!sections) {
      return aliasVerificationUnavailable(url, 'article-section-registry', { cause: 'registry-unavailable' });
    }
    targetEntry = sections.sections[targetRoute.section];
    if (!targetEntry || targetEntry.status !== 'live') return null;
  }
  if (targetEntry && (targetEntry.gone.has(target) || targetEntry.redirects.has(target))) return null;
  const probe = {};
  // A target in a corpus canton section lives on the CDN; a target in the same
  // editorial section lives in the R2 mirror that renders it.
  const availability = targetRoute
    ? await redirectTargetAvailability(corpusSectionCdnKey(target), new URL(CDN_BASE).hostname, probe)
    : await shardMirrorTargetAvailability(target, route, probe, url);
  if (availability === 'unavailable') return aliasVerificationUnavailable(url, 'article-target', probe);
  if (availability !== 'live') return null;
  return new Response(null, {
    status: 301,
    headers: { Location: target + url.search, 'Cache-Control': RETIRED_MOVED_CACHE_CONTROL },
  });
}

// MIRRORS scripts/lib/orphan-landing-path.mjs and nursing-landing-path.mjs:
// this Worker is standalone; the registry is generated from those shared leaves.
const ORPHAN_QUERY_PATH_RE = /^(\/ricerca\/|\/en\/search\/|\/de\/suche\/|\/fr\/recherche\/)[a-z0-9]+(?:-[a-z0-9]+)*\/$/;
const ORPHAN_NURSING_TARGETS = {
  '/ricerca/': '/lavoro-infermieri-svizzera/',
  '/en/search/': '/en/nursing-jobs-switzerland/',
  '/de/suche/': '/de/pflegejobs-schweiz/',
  '/fr/recherche/': '/fr/emplois-infirmiers-suisse/',
};

function orphanQueryAliasRows(registry) {
  const rows = registry?.schema === 1 ? registry.aliases : null;
  return isPlainObject(rows) ? rows : null;
}

export function orphanQueryAliasTarget(pathname, registry) {
  const from = pathname.replace(/\/+$/, '') + '/';
  const match = from.match(ORPHAN_QUERY_PATH_RE);
  const rows = orphanQueryAliasRows(registry);
  if (!match || !rows || !Object.prototype.hasOwnProperty.call(rows, from)) return null;
  const target = rows[from];
  if (typeof target !== 'string' || target === from) return null;
  const sameSection = target.match(ORPHAN_QUERY_PATH_RE)?.[1] === match[1];
  if ((!sameSection && target !== ORPHAN_NURSING_TARGETS[match[1]]) || lookupRetired(target) !== undefined) return null;
  return target;
}

async function recoverOrphanQueryAlias(url, origin, originIsLive = false) {
  if (!(url.pathname.replace(/\/+$/, '') + '/').match(ORPHAN_QUERY_PATH_RE)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MAP_FETCH_TIMEOUT_MS);
  let target;
  try {
    const response = await fetch('https://frontaliereticino.ch/orphan-query-aliases.json', {
      signal: controller.signal,
      cf: publicOriginCacheOptions(300),
    });
    if (response.status === 404 || response.status === 410) return null;
    if (!response.ok) {
      return originIsLive ? null
        : aliasVerificationUnavailable(url, 'orphan-query-registry', httpStatusFailure(response));
    }
    const registry = await response.json();
    if (!orphanQueryAliasRows(registry)) {
      return originIsLive ? null
        : aliasVerificationUnavailable(url, 'orphan-query-registry', { cause: 'invalid-shape' });
    }
    target = orphanQueryAliasTarget(url.pathname, registry);
  } catch (error) {
    return originIsLive ? null
      : aliasVerificationUnavailable(url, 'orphan-query-registry', verificationFailure(error, controller.signal));
  } finally { clearTimeout(timer); }
  if (!target) return null;
  const probe = {};
  const availability = await redirectTargetAvailability(target, origin, probe);
  if (availability === 'unavailable') return aliasVerificationUnavailable(url, 'orphan-query-target', probe);
  if (availability !== 'live') return null;
  return new Response(null, { status: 301, headers: { Location: target + url.search, 'Cache-Control': RETIRED_MOVED_CACHE_CONTROL } });
}

// Declared employer display-name migrations, not a generic legal-suffix or
// brand matcher: Denner profile history, the KSSG → HOCH brand map, and soH's
// official organization name, and the entity-scoped Migros HQ crawler attest
// these exact same-entity replacements. EOC, Cornèr and the employers after them
// were read a second time on Job-Room under the legal name. Coop's own crawler
// names the cooperative both ways.
const EMPLOYER_PROFILE_ALIAS_SLUGS = {
  'denner-sa': 'denner',
  'denner-ag': 'denner',
  'kantonsspital-st-gallen-kssg-hoch': 'hoch-health-ostschweiz',
  'solothurner-spitaler-soh': 'solothurner-spitaler-ag-soh',
  'migros-genossenschafts-bund': 'migros-hq-zurich',
  'ente-ospedaliero-cantonale-eoc': 'eoc-ente-ospedaliero-cantonale',
  'corner-banca-sa': 'corner-banca',
  'coop-genossenschaft': 'coop',
  yellowshark: 'yellowshark-ag',
  'pemsa-sa': 'pemsa',
  'lonza-group': 'lonza',
  'lonza-ag': 'lonza',
  ipersonal: 'ipersonal-ag',
  'die-schweizerische-post-ag': 'die-schweizerische-post',
  'post-ch-ag': 'die-schweizerische-post',
  'raiffeisen-schweiz': 'raiffeisen',
  'equans-switzerland-ag': 'equans-switzerland',
  'pwc-schweiz': 'pwc-switzerland',
  'nestle-sa': 'nestle',
  'emil-frey-schweiz': 'emil-frey',
  'implenia-schweiz-ag': 'implenia',
  'emmi-group': 'emmi',
  'siegfried-ag': 'siegfried',
  'amag-group-ag': 'amag-group',
  'hirslanden-ag': 'hirslanden-klinik',
  swica: 'swica-gesundheitsorganisation',
  helvetia: 'helvetia-versicherungen',
  sunrise: 'sunrise-communications-ag',
  'hopital-du-jura': 'hopital-du-jura-h-ju',
  'hopital-riviera-chablais': 'hopital-riviera-chablais-hrc',
  'reseau-hospitalier-neuchatelois': 'reseau-hospitalier-neuchatelois-rhne',
  etavis: 'etavis-ag',
  'tschuggen-collection-ag': 'tschuggen-collection',
  'bucherer-sa': 'bucherer',
  'honegger-sa': 'honegger-ag',
};

// The employer's page in a canton, with the prefix of its own locale. The slug is
// the one of the profile, so the same aliases apply. The Ticino pages have a
// marked bridge at the origin and stay with EDGE_LEGACY_STUB_REDIRECTS.
const EMPLOYER_CANTON_HUB_RE =
  /^(\/cerca-lavoro-[a-z-]+\/azienda-|\/en\/find-jobs-[a-z-]+\/company-|\/de\/jobs-i[mn]-[a-z-]+\/unternehmen-|\/fr\/trouver-emploi-[a-z-]+\/entreprise-)([a-z0-9]+(?:-[a-z0-9]+)*)\/$/;

// The employer's page for one city of a canton: `<alias>-<city>` → `<canonical>-<city>`.
// The name that stays may itself start with an alias (`helvetia-versicherungen`).
function employerCityAlias(slug) {
  for (let cut = slug.lastIndexOf('-'); cut > 0; cut = slug.lastIndexOf('-', cut - 1)) {
    const alias = slug.slice(0, cut);
    if (!Object.prototype.hasOwnProperty.call(EMPLOYER_PROFILE_ALIAS_SLUGS, alias)) continue;
    const canonical = EMPLOYER_PROFILE_ALIAS_SLUGS[alias];
    const alreadyCanonical = canonical.startsWith(`${alias}-`) && `${slug}-`.startsWith(`${canonical}-`);
    return alreadyCanonical ? null : `${canonical}${slug.slice(cut)}`;
  }
  return null;
}

// In a large canton the shard keeps the page under `_tree`, not at its public path.
async function employerPageAvailability(pathname, origin, probe = null) {
  let availability = 'missing';
  for await (const physical of sectionStoragePaths(pathname, matchSection(pathname))) {
    const state = await redirectTargetAvailability(physical, origin, probe);
    if (state === 'live') return state;
    if (state === 'unavailable') availability = state;
  }
  return availability;
}

async function recoverEmployerProfileAlias(url, origin) {
  const from = url.pathname.replace(/\/+$/, '') + '/';
  const match = from.match(/^((?:\/(?:en|de|fr))?\/aziende\/)([a-z0-9]+(?:-[a-z0-9]+)*)\/$/)
    || from.match(EMPLOYER_CANTON_HUB_RE);
  if (!match) return null;
  if (!Object.prototype.hasOwnProperty.call(EMPLOYER_PROFILE_ALIAS_SLUGS, match[2])) {
    const citySlug = match[1].endsWith('/aziende/') ? null : employerCityAlias(match[2]);
    // `<alias>-…` can also be another employer: only a page that exists moves the address.
    if (!citySlug || (await employerPageAvailability(`${match[1]}${citySlug}/`, origin)) !== 'live') return null;
    return employerAliasRedirect(`${match[1]}${citySlug}/`, url);
  }
  if (Object.prototype.hasOwnProperty.call(EDGE_LEGACY_STUB_REDIRECTS, from)) return null;
  const target = `${match[1]}${EMPLOYER_PROFILE_ALIAS_SLUGS[match[2]]}/`;
  if (lookupRetired(target) !== undefined) return null;
  const probe = {};
  const availability = await employerPageAvailability(target, origin, probe);
  if (availability === 'unavailable') return aliasVerificationUnavailable(url, 'employer-profile-target', probe);
  if (availability !== 'live') return null;
  return employerAliasRedirect(target, url);
}

function employerAliasRedirect(target, url) {
  return new Response(null, { status: 301, headers: { Location: target + url.search, 'Cache-Control': RETIRED_MOVED_CACHE_CONTROL } });
}

// The retired v1 corpus was measured before the hash migration; 4096 buckets
// remove its prefix skew and keep individual lookup payloads operationally
// manageable. Shard bytes are reported as manifest telemetry, not a hard cap.
const JOB_CANON_V2_SHARD_COUNT = 4096;
let jobCanonV2SuccessLogDay = null;

// djb2-xor mirror of services/jobSlugShards.ts. `slug` is already normalized
// by lowerSegment() before it reaches this helper.
export function jobCanonV2ShardKey(slug) {
  let h = 5381;
  for (let i = 0; i < slug.length; i++) {
    h = ((h * 33) ^ slug.charCodeAt(i)) >>> 0;
  }
  return (h % JOB_CANON_V2_SHARD_COUNT).toString(16).padStart(3, '0');
}

function jobCanonMapUrl(path, buildId) {
  if (!isValidJobCanonBuildId(buildId) || typeof path !== 'string') return null;
  const prefix = '/job-canon/';
  if (!path.startsWith(prefix)) return null;
  const relativePath = path.slice(prefix.length);
  if (!/^v2\/[0-9a-f]{3}\.json$/.test(relativePath)) return null;
  // The marker selects immutable origin bytes through the pathname itself.
  // Query strings are not part of the generation contract because R2 may
  // ignore them when resolving an object key.
  return new URL(`/job-canon/releases/${buildId}/${relativePath}`, CDN_BASE);
}

// Workers Logs is sampled per invocation, so logging every registry read would
// add volume without improving the retirement proof. One success per isolate
// and UTC day is enough for the weekly observer to prove seven distinct days
// of valid v2 JSON while keeping the hot recovery path quiet.
function logJobCanonV2Success() {
  const day = new Date().toISOString().slice(0, 10);
  if (jobCanonV2SuccessLogDay === day) return;
  try {
    console.info({ event: 'job_canon_v2_success', day });
    jobCanonV2SuccessLogDay = day;
  } catch {
    // Observability must not block a valid v2 recovery response.
  }
}

// Read both Worker consumers from the release-versioned v2 registry. The v1
// shards (/job-canon/<sk>.json) are no longer read: a 404/410 from v2 is a
// genuine miss (the S3 retirement receipt proved zero v1 fallbacks and v1 ⊆ v2).
async function fetchJobCanonMap(slug, buildId) {
  if (!isValidJobCanonBuildId(buildId)) return { kind: 'missing' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MAP_FETCH_TIMEOUT_MS);
  try {
    const mapUrl = jobCanonMapUrl(`/job-canon/v2/${jobCanonV2ShardKey(slug)}.json`, buildId);
    if (!mapUrl) return { kind: 'missing' };
    const resp = await fetch(mapUrl.toString(), {
      signal: controller.signal,
      cf: publicOriginCacheOptions(JOB_CANON_CACHE_TTL),
    });
    if (resp.status === 404 || resp.status === 410) return { kind: 'missing' };
    if (!resp.ok) return { kind: 'unavailable', failure: httpStatusFailure(resp) };
    const bytes = await resp.arrayBuffer();
    const map = JSON.parse(new TextDecoder().decode(bytes));
    if (!isPlainObject(map)) return { kind: 'unavailable', failure: { cause: 'invalid-shape' } };
    logJobCanonV2Success();
    return { kind: 'map', map, bytes };
  } catch (error) {
    return { kind: 'unavailable', failure: verificationFailure(error, controller.signal) };
  } finally {
    clearTimeout(timer);
  }
}

// One request's read of the job-canon map. `recoverCantonDriftOrphan` and
// `jobCanonSlugState` read the same URL for the same slug in the same 404
// chain; the first result travels to the second as a plain object owned by the
// request (a parameter, not module state). Only a settled answer is reused: an
// `unavailable` read is attempted again, exactly as before.
async function fetchJobCanonMapForRequest(slug, buildId, requestMap) {
  if (requestMap && requestMap.slug === slug && requestMap.buildId === buildId && requestMap.result) {
    return requestMap.result;
  }
  const result = await fetchJobCanonMap(slug, buildId);
  if (requestMap && result.kind !== 'unavailable') {
    requestMap.slug = slug;
    requestMap.buildId = buildId;
    requestMap.result = result;
  }
  return result;
}

// Returns a 301 Response to the slug's current canonical page when the requested
// path is a job-detail orphan whose slug is in the map (with a prefix for the
// request's `locale`) AND the canonical differs from the requested path;
// Genuine misses return null; failed registry/probe requests return a temporary
// 503 instead of asserting that the requested vacancy is missing.
// `locale` is the request's locale.
// Lowercased, percent-decoded form of ONE path segment. A malformed %-escape
// keeps the raw segment (lowercased) rather than throwing: the caller is always
// on a recovery path, and a 404 that could have been a 301 is the worse outcome.
// One helper because three call sites need the identical rule (canton-drift
// slugs, legacy search clusters, retired-path lookup) and three copies of a
// try/catch drift the day one of them learns something the others do not.
function lowerSegment(seg) {
  try {
    return decodeURIComponent(seg).toLowerCase();
  } catch {
    return seg.toLowerCase(); // malformed %-escape → use raw segment
  }
}

// Canonical URL for `slug` in the request `locale`, from one /job-canon entry.
// Two shapes, both emitted by jobCanonRedirectMapPlugin:
//   - entry[locale] = section prefix → `${prefix}/${slug}/` (the slug segment is
//     the same in this locale; the canton-drift case);
//   - entry.alias[locale] = full path, only when this locale's registry path has
//     a DIFFERENT last segment — the legacy URL that kept the Italian slug under
//     a localized section (/fr/trouver-emploi-tessin/<it-slug>/ for a job whose
//     French page is /fr/trouver-emploi-zurich/<fr-slug>/). The build no longer
//     writes a 200 copy there, so this is what recovers it.
// The exact prefix wins; an alias is accepted only inside the request's own
// locale prefix, so neither shape can produce a cross-locale 301.
function exactJobCanonVacancyTarget(entry, sourcePath, slug, locale) {
  const scopes = entry.exactVacancyRedirects;
  if (!isPlainObject(scopes) || !Object.hasOwn(scopes, sourcePath)) return undefined;
  const claim = scopes[sourcePath];
  const target = claim?.destination;
  const sourceRoute = matchSection(sourcePath);
  const sourceMatch = JOB_DETAIL_RE.exec(sourcePath);
  const targetMatch = typeof target === 'string' ? JOB_DETAIL_RE.exec(target) : null;
  const exactLeaf = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const proof = isPlainObject(claim) && Object.hasOwn(claim, 'proof');
  if (!isPlainObject(claim) || Object.keys(claim).length !== (proof ? 3 : 2)
    || (proof && claim.proof !== JOB_CANON_VACANCY_SHARD_PROOF)
    || typeof claim.ownerId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(claim.ownerId)
    || !sourceRoute || sourceRoute.locale !== locale || sourceRoute.section === 'svizzera'
    || sourceMatch?.[1] !== slug || sourceMatch[2] || !exactLeaf.test(slug)
    || sourcePath !== sourceRoute.prefix + '/' + slug + '/'
    || !targetMatch || targetMatch[2] || !exactLeaf.test(targetMatch[1]) || targetMatch[1] === slug
    || COMPANY_PREFIX_RE.test(slug) || COMPANY_PREFIX_RE.test(targetMatch[1])
    || target !== sourceRoute.prefix + '/' + targetMatch[1] + '/') return null;
  return {...claim, source: sourcePath};
}

let historicalRouteManifestMemo;

async function getHistoricalRouteManifest(buildId) {
  if (historicalRouteManifestMemo?.buildId === buildId) return historicalRouteManifestMemo.files;
  const marker = new URL(`/job-canon/releases/${buildId}/manifest.json`, CDN_BASE);
  const response = await fetch(marker.href, {
    signal: AbortSignal.timeout(MAP_FETCH_TIMEOUT_MS),
    cf: publicOriginCacheOptions(JOB_CANON_CACHE_TTL),
  });
  if (!response.ok) return undefined;
  const manifest = await response.json();
  if (manifest?.schemaVersion !== 3) return undefined;
  const exact = manifest.exactRoutes;
  const files = new Map();
  if (exact !== undefined) {
    if (exact?.buildId !== buildId || !Array.isArray(exact.files) || exact.files.length === 0) return undefined;
    for (const file of exact.files) {
      const spec = manifest.v2?.files?.[file];
      if (!/^[a-f0-9]{3}\.json$/.test(file) || files.has(file)
        || !/^[a-f0-9]{64}$/.test(spec?.sha256 ?? '') || !Number.isSafeInteger(spec.bytes) || spec.bytes <= 0) return undefined;
      files.set(file, { sha256: spec.sha256, bytes: spec.bytes });
    }
  }
  historicalRouteManifestMemo = { buildId, files };
  return files;
}

// Only the attested backfill can supersede an existing origin response.
// New historical sources use the exact claim on the existing 404 recovery path.
const HISTORICAL_PREFLIGHT_PATHS = new Set(historicalRouteSeeds.routes.map(({ path }) => path));

async function recoverSeededHistoricalJobRoute(url, route, requestMap) {
  if (!route || !HISTORICAL_PREFLIGHT_PATHS.has(url.pathname)) return null;
  const marker = await fetchJobRecoveryMarker(requestMap);
  requestMap.marker = marker;
  if (marker.kind !== 'available') return null;
  const slug = JOB_DETAIL_RE.exec(url.pathname)?.[1];
  if (!slug) return null;
  const result = await fetchJobCanonMapForRequest(slug, marker.buildId, requestMap);
  return historicalJobRouteRedirect(url, url.pathname, slug, route, marker.buildId, result);
}

async function historicalJobRouteRedirect(url, source, slug, route, buildId, result) {
  const entry = result.map?.[slug];
  if (!isPlainObject(entry?.exactRoutes) || !Object.hasOwn(entry.exactRoutes, source)
    || Object.hasOwn(entry.exactVacancyRedirects ?? {}, source)) return null;
  if (!route || route.section === 'svizzera' || source !== `${route.prefix}/${slug}/`
    || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || COMPANY_PREFIX_RE.test(slug)) return null;
  try {
    const file = jobCanonV2ShardKey(slug) + '.json';
    const spec = (await getHistoricalRouteManifest(buildId))?.get(file);
    const bytes = result.bytes;
    if (!spec || bytes.byteLength !== spec.bytes) return null;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !== spec.sha256) return null;
    const claim = entry.exactRoutes[source];
    if (!isPlainObject(claim) || Object.keys(claim).length !== 5 || claim.buildId !== buildId
      || claim.locale !== route.locale || typeof claim.ownerId !== 'string'
      || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(claim.ownerId) || typeof claim.target !== 'string') return null;
    const target = matchSection(claim.target);
    const targetMatch = JOB_DETAIL_RE.exec(claim.target);
    if (!target || target.locale !== route.locale || target.section === 'svizzera' || !targetMatch || targetMatch[2]
      || claim.target === source || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(targetMatch[1]) || COMPANY_PREFIX_RE.test(targetMatch[1])
      || claim.target !== `${target.prefix}/${targetMatch[1]}/`) return null;
    const posting = new URL(claim.sourcePostingUrlHref);
    if (!['http:', 'https:'].includes(posting.protocol) || posting.username || posting.password
      || posting.href !== claim.sourcePostingUrlHref) return null;
    const current = await verifyExactVacancyDestination({ destination: claim.target, ownerId: claim.ownerId }, url.search, buildId, {});
    if (!current) return null;
    const liveMarker = await fetchJobCanonBuildId();
    if (liveMarker.kind !== 'available' || liveMarker.buildId !== buildId) return null;
    return new Response(null, {
      status: 301,
      headers: { Location: claim.target + url.search + url.hash, 'Cache-Control': 'no-store' },
    });
  } catch {
    return null;
  }
}

async function exactVacancyDestinationIsCurrent(response, expectedUrl, ownerId, buildId, allowMissingBuildId = false) {
  const Rewriter = globalThis.HTMLRewriter;
  if (typeof Rewriter !== 'function' || response.status !== 200 || response.redirected
    || response.headers.has('Content-Range')
    || !/^text\/html(?:\s*;|$)/i.test(response.headers.get('Content-Type') ?? '')
    || !response.body) return false;

  const generations = [];
  const canonicals = [];
  const postings = [];
  let scriptText = '';
  let invalid = false;
  let headComplete = false;
  let bodyComplete = false;
  let vacancyBodies = 0;
  const rewriter = new Rewriter()
    .on('head', { element: (node) => node.onEndTag(() => { headComplete = true; }) })
    .on('body', { element: (node) => node.onEndTag(() => { bodyComplete = true; }) })
    .on('body main.static-job-page', { element: () => { vacancyBodies += 1; } })
    .on('head > meta[name="ft-build-id"]', { element: (node) => generations.push(node.getAttribute('content')) })
    .on('head > link[rel="canonical"]', { element: (node) => canonicals.push(node.getAttribute('href')) })
    .on('head > script[type="application/ld+json"]', {
      element(node) {
        scriptText = '';
        node.onEndTag(() => {
          try {
            const stack = [JSON.parse(scriptText)];
            while (stack.length) {
              const value = stack.pop();
              if (!value || typeof value !== 'object') continue;
              if (value['@type'] === 'JobPosting'
                || (Array.isArray(value['@type']) && value['@type'].includes('JobPosting'))) postings.push(value);
              for (const child of Object.values(value)) if (child && typeof child === 'object') stack.push(child);
            }
          } catch {
            invalid = true;
          } finally {
            scriptText = '';
          }
        });
      },
      text(chunk) { scriptText += chunk.text; },
    });
  // Drain the document to catch truncated origin streams, retaining only
  // structured head metadata. The origin probe timer also covers this read.
  await rewriter.transform(response).body.pipeTo(new WritableStream());
  return headComplete && bodyComplete && vacancyBodies === 1 && !invalid && (generations.length === 1 && generations[0] === buildId
      || allowMissingBuildId && generations.length === 0)
    && canonicals.length === 1 && canonicals[0] === expectedUrl
    && postings.length === 1 && postings[0].identifier?.value === ownerId
    && postings[0].url === expectedUrl;
}

async function verifyExactVacancyDestination(claim, search, buildId, probe) {
  const route = matchSection(claim.destination);
  const origin = route && SECTION_ORIGIN[route.section]?.[route.locale];
  if (!origin) return false;
  const expectedUrl = new URL(claim.destination, SOCIAL_REDIRECT_ORIGIN).href;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CANTON_ROOT_GUARD_TIMEOUT_MS);
  const observe = async (fetchOptions, proof) => {
    for await (const physical of sectionStoragePaths(claim.destination, route)) {
      const upstream = new URL(physical, `https://${origin}`);
      upstream.search = search;
      const response = await fetch(upstream.href, {
        ...fetchOptions, redirect: 'manual', signal: controller.signal,
      });
      if (response.status === 404) {
        response.body?.cancel().catch(() => {});
        continue;
      }
      // The detail route serves the first physical response other than 404.
      // A valid lower-priority copy cannot vouch for a stale winning body.
      const owned = (page, allowMissingBuildId = false) =>
        exactVacancyDestinationIsCurrent(page, expectedUrl, claim.ownerId, buildId, allowMissingBuildId);
      if (proof) {
        const expectedSha256 = await proof(physical);
        if (expectedSha256 && await verifyOriginBodyStream(response, expectedSha256, page => owned(page,true),
          { signal: controller.signal })) return physical;
      } else if (await owned(response)) return physical;
      response.body?.cancel().catch(() => {});
      break;
    }
    return null;
  };
  try {
    // A fresh origin response and the copy served under the normal job
    // delivery cache policy must prove the same current owner.
    const useShardProof = claim.proof === JOB_CANON_VACANCY_SHARD_PROOF;
    const proof = useShardProof ? await readJobCanonVacancyProof({
      origin: CDN_BASE, generation: buildId, source: claim.source, target: claim.destination, ownerId: claim.ownerId, signal: controller.signal,
    }) : null;
    if (useShardProof && !proof) {
      probe.cause = 'missing-current-vacancy-proof';
      return false;
    }
    const [fresh, delivery] = await Promise.all([
      observe({ cache: 'no-store' },proof),
      observe({ cf: SHARD_ORIGIN_FETCH_CF },proof),
    ]);
    if (fresh && fresh === delivery) {
      if (!proof) return true;
      const live = await fetchJobCanonBuildId(controller.signal);
      if (!controller.signal.aborted && live.kind === 'available' && live.buildId === buildId) return true;
    }
    probe.cause = 'no-current-owned-vacancy';
    return false;
  } catch (error) {
    Object.assign(probe, verificationFailure(error, controller.signal));
    return false;
  } finally {
    controller.abort();
    clearTimeout(timer);
  }
}

export function jobCanonTarget(entry, slug, locale) {
  if (!isPlainObject(entry)) return null;
  const prefix = entry[locale];
  if (typeof prefix === 'string' && prefix) return `${prefix}/${slug}/`;
  const alias = isPlainObject(entry.alias) ? entry.alias[locale] : null;
  if (typeof alias !== 'string') return null;
  const inLocale = locale === 'it'
    ? alias.startsWith('/') && !/^\/(?:en|de|fr)\//.test(alias)
    : alias.startsWith(`/${locale}/`);
  if (!inLocale || alias.includes('//') || alias.includes('?') || alias.includes('#')) return null;
  return `${alias.replace(/\/+$/, '')}/`;
}

// Cache keys use the normalized source pathname, request locale, and release
// id. Exact vacancy recovery uses the same trailing-slash equivalence, but
// never writes a redirect or negative entry to this legacy alias cache.
// Caller query strings are preserved on the 301 Location.
// The synthetic path is never served.
// buildId namespaces the cache so a rollback cannot reuse a prior map result.
function jobAliasCacheKeyForUrl(url, locale, buildId) {
  if (!['it', 'en', 'de', 'fr'].includes(locale) || !JOB_DETAIL_RE.test(url.pathname)
    || !isValidJobCanonBuildId(buildId)) return null;
  const normalizedPath = `${url.pathname.replace(/\/+$/, '')}/`;
  const keyUrl = new URL(url.origin);
  keyUrl.pathname = `${JOB_ALIAS_CACHE_KEY_PREFIX}${locale}${normalizedPath}`;
  keyUrl.searchParams.set('build_id', buildId);
  return new Request(keyUrl.toString(), { method: 'GET' });
}

function storeJobAliasCacheResult(ctx, key, value, ttl) {
  if (!key) return;
  try {
    const write = caches.default.put(key, new Response(JSON.stringify(value), {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${ttl}, s-maxage=${ttl}`,
      },
    }));
    const pending = Promise.resolve(write).catch(() => {});
    if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(pending);
  } catch {
    // Alias cache is best-effort; never change a verified live response.
  }
}

async function readJobAliasCacheResult(request, url, locale, sectionRoute, key) {
  if (!key) return null;
  try {
    const cached = await caches.default.match(key);
    if (!cached || cached.status !== 200) return null;
    const value = await cached.json();
    if (value?.kind === 'redirect') {
      const target = value.target;
      const targetRoute = typeof target === 'string' ? matchSection(target) : null;
      const sourcePath = `${url.pathname.replace(/\/+$/, '')}/`;
      if (!targetRoute || targetRoute.locale !== locale || target === sourcePath
        || target.includes('?') || target.includes('#')) return null;
      return new Response(null, {
        status: 301,
        headers: {
          Location: `${target}${url.search}${url.hash}`,
          'Cache-Control': JOB_NOT_FOUND_CACHE_CONTROL,
          [JOB_ALIAS_CACHE_DIAGNOSTIC_HEADER]: 'hit',
        },
      });
    }
    if (value?.kind === 'not-found') {
      const page = renderNotFoundPage(url.pathname, locale, sectionRoute);
      if (page === null) return null;
      return new Response(request.method === 'HEAD' ? null : page, {
        status: 404,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Language': locale,
          'Cache-Control': JOB_NOT_FOUND_CACHE_CONTROL,
          [JOB_ALIAS_CACHE_DIAGNOSTIC_HEADER]: 'hit',
        },
      });
    }
  } catch {
    // Cache API miss or corrupt entry: continue through the normal origin path.
  }
  return null;
}

// (en|de|fr) so the 301 stays within-locale, never cross-locale to IT.
async function recoverCantonDriftOrphan(url, locale, aliasCacheKey, ctx, buildId, requestMap = null) {
  const m = url.pathname.match(JOB_DETAIL_RE);
  if (!m) return null;
  if (!isValidJobCanonBuildId(buildId)) return CANTON_DRIFT_CANONICAL_NULL;
  const slug = lowerSegment(m[1]);
  const mapResult = await fetchJobCanonMapForRequest(slug, buildId, requestMap);
  if (mapResult.kind === 'missing') return CANTON_DRIFT_CANONICAL_NULL;
  if (mapResult.kind === 'unavailable') {
    return aliasVerificationUnavailable(url, 'job-canon-map', mapResult.failure);
  }
  const map = mapResult.map;
  if (!isPlainObject(map)) {
    return aliasVerificationUnavailable(url, 'job-canon-map', { cause: 'invalid-shape' });
  }
  const entry = map[slug];
  // Per-locale object only: a legacy string value (IT-only map from a stale
  // deploy) or a missing per-locale prefix → null, so we never 301 cross-locale.
  if (!entry || typeof entry !== 'object') return CANTON_DRIFT_CANONICAL_NULL;
  const exactPath = url.pathname.endsWith('/') ? url.pathname : url.pathname + '/';
  if (!m[2] && Object.hasOwn(entry.exactRoutes ?? {}, exactPath)) {
    const recovered = await historicalJobRouteRedirect(url, exactPath, slug, matchSection(exactPath), buildId, mapResult);
    return recovered ?? aliasVerificationUnavailable(url, 'job-canon-historical-route', {});
  }
  const exactTarget = exactJobCanonVacancyTarget(entry, exactPath, slug, locale);
  if (exactTarget !== undefined) {
    const probe = {};
    if (!exactTarget || !(await verifyExactVacancyDestination(exactTarget, url.search, buildId, probe))) {
      return aliasVerificationUnavailable(url, 'job-canon-exact-vacancy', probe);
    }
    return new Response(null, { status: 301, headers: {
      Location: exactTarget.destination + url.search + url.hash, 'Cache-Control': 'no-store',
    } });
  }
  // The current inventory owns this exact route even before its page arrives.
  // Leave the short hub redirect to the last 404 recovery.
  if (!m[2] && isActiveJobAtCantonRoot(entry, locale, exactPath.slice(0, -m[1].length - 1))) return null;
  const canonical = jobCanonTarget(entry, slug, locale);
  if (!canonical) return CANTON_DRIFT_CANONICAL_NULL; // unknown/expired slug for this locale → soft 404 fallback
  // Never 301 to the path we are already on (avoids a redirect loop).
  if (canonical === url.pathname.replace(/\/+$/, '') + '/') return null;

  // Old links sometimes appended the source's numeric id after the slug.
  // Only the registry can identify those as the same vacancy. Verify its
  // destination on the owning shard (including Ticino's physical fan-out),
  // since the job may also have moved to another canton in the meantime.
  // A registry ALIAS (the slug segment differs in this locale) gets the same
  // verification: the target is a different URL, so we only make the 301
  // permanent after seeing it live.
  const viaAlias = typeof entry[locale] !== 'string' || !entry[locale];
  let destinationVerified = false;
  if (m[2] || viaAlias) {
    const route = matchSection(canonical);
    if (!route || route.locale !== locale) return null;
    const targetOrigin = SECTION_ORIGIN[route.section]?.[locale];
    if (!targetOrigin) return null;
    let availability = 'missing';
    const probe = {};
    for await (const physical of sectionStoragePaths(canonical, route)) {
      const state = await redirectTargetAvailability(physical, targetOrigin, probe);
      if (state === 'live') { availability = 'live'; break; }
      if (state === 'unavailable') availability = 'unavailable';
    }
    // An expired job served from the edge dataset has no file on the shard.
    if (availability === 'missing') {
      const target = new URL(canonical, url.origin);
      const edge = await lookupExpiredJobEdgePage(new Request(target, { method: 'HEAD' }), target, route);
      if (edge.kind === 'hit') availability = 'live';
      if (edge.kind === 'unavailable') availability = 'unavailable';
    }
    if (availability === 'unavailable') return aliasVerificationUnavailable(url, 'job-canon-target', probe);
    if (availability !== 'live') return null;
    destinationVerified = true;
  }

  if (destinationVerified) {
    storeJobAliasCacheResult(ctx, aliasCacheKey, { kind: 'redirect', target: canonical }, JOB_ALIAS_REDIRECT_CACHE_TTL);
  }
  const location = canonical + url.search + url.hash;
  return new Response(null, {
    status: 301,
    headers: {
      Location: location,
      'Cache-Control': JOB_NOT_FOUND_CACHE_CONTROL,
      [JOB_ALIAS_CACHE_DIAGNOSTIC_HEADER]: 'miss',
    },
  });
}

// Pushable-origin edge files (issue #4881 Fase 3, fast-publish path).
//
// scripts/create-article.mjs already regenerates sitemap/RSS in the SAME
// commit as a fast-published article — the content is correct the moment
// that commit lands. llms.txt is different: it is NOT touched by
// create-article.mjs at all — it needs its own render step
// (scripts/lib/llms-txt-generator.mjs), which publish-edge-files.mjs runs
// into a scratch dir before PUTting the "generated"-source entries below.
// Either way, what is NOT fast is where the file is SERVED from: today these
// apex paths are pure Cloudflare passthrough straight to the monolithic
// GitHub Pages deploy (see the file-header comment "/rss-en.xml, /sitemap-*
// -> tiny root files kept in the main repo (passthrough)"), which can lag the
// fast-published commit by hours. scripts/publish-edge-files.mjs PUTs the
// freshly-regenerated file to R2 (via scripts/lib/upload-cdn-file.sh) right
// after the fast-publish commit; this table lets the matching apex path be
// served from that R2 copy instead of waiting for the next full deploy.
//
// Rollout is one path at a time (starting with /sitemap-blog-ch.xml,
// deliberately the lowest-traffic sitemap) — adding a path is a config-only
// addition to this object, no dispatch-logic change.
//
// Exact-path-first, same shape as UNSUB_PROXIES/unsubProxyOrigin above: these
// are apex files, not locale/section paths, so they are checked in fetch()
// BEFORE matchSection/LOCALE_RE or they would fall through unmatched anyway
// (harmlessly, to the same passthrough — see servePushedEdgeFile's fail-open
// note below).
//
// Exported so scripts/publish-edge-files.mjs (the write side) iterates this
// SAME table instead of a second hardcoded path/key list — adding a path
// here is then the ONLY code-side change needed for both read and write
// (plus the matching wrangler.toml route), never two edits that can drift.
//
// llms.txt family, rollout step 2 (issue #4881 residual): llms.txt/
// llms-full.txt/.well-known/llms.txt are rendered by
// scripts/lib/llms-txt-generator.mjs (generateLlmsTxtFamily) rather than
// copied as-is, so publish-edge-files.mjs runs that generator into a scratch
// dir first — see its own header comment. "Needs a render step" is no longer
// a reason to leave a member out; these three are apex, same passthrough
// mechanism as sitemap-blog-ch.xml above (measured via a real run of
// generate-llms-txt.mjs: llms.txt/.well-known/llms.txt ~32 KB each,
// llms-full.txt ~1.07 MB — still a single per-publish PUT, same as any other
// registered file here).
//
// Deliberately NOT registered here: /en/llms.txt, /de/llms.txt, /fr/llms.txt
// (the other 3 members generateLlmsTxtFamily writes). The reason is the
// mechanism, not the size (the measured ~485-505 KB per locale file is
// actually SMALLER than llms-full.txt above, ruling out size as the
// deciding factor either way): those paths are not apex passthrough today —
// LOCALE_RE routes them to serveShard(SHARD_ORIGIN.{en,de,fr}), a wholly
// different origin (each locale's own GitHub Pages shard repo, refreshed
// only by that shard's own full deploy, untouched by fast-publish).
// Special-casing just their llms.txt to the R2 edge would serve ONE file in
// that shard from a different mechanism/cadence than every other file in it,
// for a freshness gain of one incremental URL among thousands already
// listed. The next full deploy refreshes them on its normal cadence, same
// as before this table existed.
// Every entry below carries a `producer` field naming WHO is responsible for
// keeping its R2 copy fresh — added by issue #5458 after deploy.yml's bare
// (no `--only`) invocation of publish-edge-files.mjs was found re-publishing
// the WHOLE table from its own checkout, which can be 2h30m+ stale by the
// time that step runs. An unscoped re-PUT overwrote entries that OTHER,
// faster automatic publishers keep current, undoing their work every deploy.
// `producer` is what lets deploy.yml (and the tests below) tell "mine" from
// "not mine" without re-deriving it from prose each time:
//
//   'build'      — this repo's OWN full-site build (deploy.yml). The bare
//                  invocation is now `--producer=build`, which resolves
//                  against THIS table — never a second hardcoded path list.
//   'sync'       — this repo's sync-articles-sitemaps.yml, which both pulls
//                  the file into public/ AND pushes it to R2 itself with an
//                  explicit `--only=` naming it (see that workflow).
//   'video'      — video-pages-publish.yml, through scripts/publish-video-pages.mjs, which renders
//                  the file next to the /video/ pages and pushes it with `--only=` + `--from-dir=`.
//   'corpus'     — the corpus repo's publish-api.yml
//                  PUTs it straight to the SAME `edge/<name>` R2 key from its
//                  own job, cross-repo, on every push to its main that
//                  touches content/. This repo's checkout only ever carries a
//                  copy pulled in afterwards — it must never re-publish it.
//   'hub-render' — rerender-article-hubs.yml (push/workflow_run — automatic,
//                  in-repo), which selects its `--only` pathname at RUNTIME
//                  from that run's own render summary (`--only="/$REL"`), so
//                  it can never appear as a literal string in the workflow
//                  source. publish-article-fast.mjs also writes these from a
//                  fast-publish render, but only on workflow_dispatch (manual
//                  — not what keeps this path off deploy.yml's list).
//
// tests/locale-router-edge-pushed-files.test.ts asserts deploy.yml's
// invocation resolves to producer: 'build' entries ONLY, and that every
// entry's declared producer matches a real automatic publisher (in-repo
// where that's checkable; documented here with its source cited where it
// isn't, i.e. 'corpus').
const JOB_SITEMAP_CANTON_SLUGS = new Set([
  'argovia', 'appenzello', 'berna', 'basilea', 'friburgo', 'ginevra', 'glarona', 'grigioni',
  'giura', 'lucerna', 'neuchatel', 'nidvaldo', 'obvaldo', 'san-gallo', 'sciaffusa', 'soletta',
  'svitto', 'turgovia', 'ticino', 'uri', 'vaud', 'vallese', 'zugo', 'zurigo', 'svizzera',
]);
const JOB_FAST_SITEMAP_ENTRIES = Object.fromEntries([
  '/sitemap-jobs.xml',
  // Active jobs first seen in the last 72 hours (scripts/lib/new-jobs-sitemap.mjs).
  // Written by the fast lane after each batch and by the full publish; pruned to
  // the window at serve time, so it is never older than 72 hours whatever the
  // pipeline is doing.
  NEW_JOBS_SITEMAP_PATH,
  // No producer emits sitemap-jobs-svizzera-{en,de,fr}.xml (never indexed, 404
  // since forever), so they are not registered. Numbered shards still resolve
  // via resolveEdgePushedFileEntry.
  ...[...JOB_SITEMAP_CANTON_SLUGS].filter((canton) => canton !== 'svizzera').flatMap((canton) =>
    ['en', 'de', 'fr'].map((locale) => `/sitemap-jobs-${canton}-${locale}.xml`)),
].map((pathname) => [pathname, {
  cdnKey: `/edge${pathname}`,
  contentType: 'application/xml; charset=utf-8',
  producer: 'jobs-fast',
}]));

export const EDGE_PUSHED_FILES = {
  ...JOB_FAST_SITEMAP_ENTRIES,
  // Registered for CORRECTNESS, not just freshness (issue #4974). Measured on
  // the live site: the committed public/sitemap-blog.xml carries 3046 <url> and
  // 15230 <xhtml:link> hreflang alternates, while the copy served from the apex
  // passthrough origin had the same url count and ZERO alternates — the
  // <image:image>, <lastmod>, <changefreq> and <priority> blocks all survived,
  // only the alternates were gone. Verified against the exact commit the last
  // successful deploy built (6c1ed313): 15225 alternates in the source, none in
  // what was served. Its sibling /sitemap-blog-ch.xml, already registered here,
  // is byte-identical live to its committed copy — same generator, same shape,
  // different serving path. Whatever drops them lives downstream of the file
  // this repo commits, and the edge origin bypasses it entirely.
  //
  // 15225 hreflang alternates missing from the index is not a freshness
  // nuisance: it is every article's locale variants going unlinked.
  //
  // It is not one file, either — measured live against that same commit, every
  // sitemap on the apex passthrough loses them, and the one already served from
  // here does not:
  //
  //   sitemap-blog.xml       15230 committed → 0 live
  //   sitemap-glossario.xml    210 committed → 0 live
  //   sitemap-news.xml          50 committed → 0 live
  //   sitemap-blog-ch.xml     2825 committed → 2825 live   (already edge-served)
  //
  // So all three move, not just the one that started the investigation.
  // sitemap-news.xml is the Google News surface, and sitemap-glossario.xml is a
  // 42-url hub — small files, but the alternates are the whole point of having
  // four locales.
  //
  // NOT included: sitemap-pages.xml, which loses SOME (1480 → 190) rather than
  // all of them. A partial loss is a different signature and plausibly the
  // reciprocity sanitizer doing its job, so lumping it in here would be
  // guessing. It is called out in the PR body as still open.
  '/sitemap-blog.xml': { cdnKey: '/edge/sitemap-blog.xml', contentType: 'application/xml; charset=utf-8', producer: 'corpus' },
  '/sitemap-blog-ch.xml': { cdnKey: '/edge/sitemap-blog-ch.xml', contentType: 'application/xml; charset=utf-8', producer: 'corpus' },
  // Same reason as its two siblings above, and it never had a passthrough
  // copy to fall back to: /sitemap-articles-archive.xml is published by the
  // corpus only. Its page-1 entries carry the four locale alternates plus
  // x-default — exactly what the apex origin drops.
  '/sitemap-articles-archive.xml': { cdnKey: '/edge/sitemap-articles-archive.xml', contentType: 'application/xml; charset=utf-8', producer: 'corpus' },
  // Unlike its three siblings above, this one IS a build-owned entry:
  // sitemap-glossario.xml comes from this repo's own static glossary pages
  // (build-plugins/staticPagesPlugin.ts + scripts/lib/sitemap-files.mjs), not
  // from the article corpus — deploy.yml's full build is its only producer.
  '/sitemap-glossario.xml': { cdnKey: '/edge/sitemap-glossario.xml', contentType: 'application/xml; charset=utf-8', producer: 'build' },
  '/sitemap-news.xml': { cdnKey: '/edge/sitemap-news.xml', contentType: 'application/xml; charset=utf-8', producer: 'sync' },
  '/sitemap-video.xml': { cdnKey: '/edge/sitemap-video.xml', contentType: 'application/xml; charset=utf-8', producer: 'video' },
  // Article topic hubs (#5001). Registered for FRESHNESS in the strict sense:
  // these two files are the only sitemaps on this list whose PAGES are not
  // produced by the full build at all. Both article sections run with
  // BUILD_EMIT_SKIP=true (deploy.yml) — "served by fast-publish only" — so
  // `scripts/publish-article-fast.mjs` writes the hub pages, pushes them to
  // the section shards, and writes these two files from that same render.
  //
  // The committed public/ copies keep the apex origin (and therefore the
  // sitemap index, which sitemapAliasPlugin builds by discovering
  // dist/sitemap-*.xml) honest between deploys; the R2 copy pushed on every
  // fast publish is what keeps the URL list in step with the shards, which is
  // the half that was missing. Measured 2026-08-07 before this: the apex
  // sitemap-topics.xml announced 36 page-N URLs that no shard had, and missed
  // 32 that every shard did — a full-build snapshot describing a fast-publish
  // filesystem.
  '/sitemap-topics-frontaliere.xml': { cdnKey: '/edge/sitemap-topics-frontaliere.xml', contentType: 'application/xml; charset=utf-8', producer: 'hub-render' },
  '/sitemap-topics-svizzera.xml': { cdnKey: '/edge/sitemap-topics-svizzera.xml', contentType: 'application/xml; charset=utf-8', producer: 'hub-render' },
  // The ten RSS feeds (#5420 follow-up). Same defect as the sitemaps above, a
  // different surface — and the one nobody re-checks, because a feed is a
  // SUBSCRIPTION: whoever reads it does not come back to see whether it moved.
  //
  // Measured 2026-08-09 12:05 UTC, before this: /rss.xml on the apex carried
  // lastBuildDate 08:32:36 against the corpus's 11:30:02 — 2h57m26s stale, and
  // on GUIDs (the lens the dates do not give) 5 of 50 items simply absent, the
  // same 5 in rss.xml / rss-it / rss-en / rss-de / rss-fr. Those five articles
  // answer 200 and were ALREADY announced by /sitemap-blog.xml on the same
  // apex in the same minute: the incoherence is internal to one host.
  //
  // The cause is not the sync — public/rss.xml on main is byte-identical to
  // the corpus copy (424.390 byte), and the pull runs green every ~40 min. It
  // is that no writer ever PUT these to R2: /edge/sitemap-blog.xml existed and
  // was 40 seconds old, /edge/rss.xml answered 404. Never written by anyone.
  //
  // The svizzera feeds measured a delta of ZERO, which is not reassurance: the
  // swiss section had published nothing for 14h (see corpus#96), so there was
  // nothing in flight to be late. Same mechanism, empty pipe.
  //
  // contentType stays application/xml (what Pages serves today) rather than the
  // canonical application/rss+xml: the only variable this change may move is
  // freshness.
  '/rss.xml': { cdnKey: '/edge/rss.xml', contentType: 'application/xml; charset=utf-8', producer: 'sync' },
  '/rss-it.xml': { cdnKey: '/edge/rss-it.xml', contentType: 'application/xml; charset=utf-8', producer: 'sync' },
  '/rss-en.xml': { cdnKey: '/edge/rss-en.xml', contentType: 'application/xml; charset=utf-8', producer: 'sync' },
  '/rss-de.xml': { cdnKey: '/edge/rss-de.xml', contentType: 'application/xml; charset=utf-8', producer: 'sync' },
  '/rss-fr.xml': { cdnKey: '/edge/rss-fr.xml', contentType: 'application/xml; charset=utf-8', producer: 'sync' },
  '/rss-svizzera.xml': { cdnKey: '/edge/rss-svizzera.xml', contentType: 'application/xml; charset=utf-8', producer: 'sync' },
  '/rss-svizzera-it.xml': { cdnKey: '/edge/rss-svizzera-it.xml', contentType: 'application/xml; charset=utf-8', producer: 'sync' },
  '/rss-svizzera-en.xml': { cdnKey: '/edge/rss-svizzera-en.xml', contentType: 'application/xml; charset=utf-8', producer: 'sync' },
  '/rss-svizzera-de.xml': { cdnKey: '/edge/rss-svizzera-de.xml', contentType: 'application/xml; charset=utf-8', producer: 'sync' },
  '/rss-svizzera-fr.xml': { cdnKey: '/edge/rss-svizzera-fr.xml', contentType: 'application/xml; charset=utf-8', producer: 'sync' },
  // The llms.txt family is 'generated' (rendered fresh at publish time, see
  // the header comment above) AND producer: 'build' — deploy.yml is the only
  // automatic caller that has a fully-built dist/ for generate-llms-txt.mjs
  // to render against (fast-publish-article.yml also generates it, but only
  // on workflow_dispatch — manual, not an automatic producer).
  '/llms.txt': { cdnKey: '/edge/llms.txt', contentType: 'text/plain; charset=utf-8', source: 'generated', producer: 'build' },
  '/llms-full.txt': { cdnKey: '/edge/llms-full.txt', contentType: 'text/plain; charset=utf-8', source: 'generated', producer: 'build' },
  '/llms-index.txt': { cdnKey: '/edge/llms-index.txt', contentType: 'text/plain; charset=utf-8', source: 'generated', producer: 'build' },
  '/.well-known/llms.txt': {
    cdnKey: '/edge/.well-known/llms.txt',
    contentType: 'text/plain; charset=utf-8',
    source: 'generated',
    producer: 'build',
  },
};

/** Resolve exact sitemap entries and numbered locale-shard parts. */
export function resolveEdgePushedFileEntry(pathname) {
  const exact = EDGE_PUSHED_FILES[pathname];
  if (exact) return exact;
  const match = /^\/sitemap-jobs-([a-z0-9-]+)-(en|de|fr)-(\d{3})\.xml$/u.exec(pathname);
  if (!match || !JOB_SITEMAP_CANTON_SLUGS.has(match[1])) return null;
  return {
    cdnKey: `/edge${pathname}`,
    contentType: 'application/xml; charset=utf-8',
    producer: 'jobs-fast',
  };
}
const EDGE_PUSHED_FETCH_TIMEOUT_MS = 2000;
// Short TTL by design, and NOT a substitute for the purge below: the zone's
// it-apex-html-cache Cache Rule (scripts/cf-locale-failover-setup.mjs) matches
// on host + method + empty query string + path-prefix only — it has no
// content-type/extension condition, so it is NOT scoped to HTML and DOES
// match this apex path too, with edge_ttl `override_origin` default 86400
// (24h) that would win over this 5-min value if the zone cache layer is
// consulted for this response. Whether a Worker-routed response is actually
// written to that cache layer on the normal (non-fail-open) path is not
// something this comment asserts either way (see "Workers run before the
// cache" at the top of this file) — worst case is bounded at 24h regardless.
// scripts/publish-edge-files.mjs fires a targeted `cf-purge-cache.mjs
// --files=` purge for the live + CDN URL right after the PUT, which is what
// actually keeps the typical staleness window short — this TTL is only the
// worst-case ceiling if that purge is skipped/fails.
//
// Exported so publish-edge-files.mjs sets the SAME value as the R2 object's
// own Cache-Control on PUT — one number, not a second literal `300` that
// could silently drift from this one.
export const EDGE_PUSHED_CACHE_TTL = 300; // 5 min

// Google News only wants articles from the last 48 hours, the window of
// data/news-sitemap-whitelist.ts (a test keeps the two numbers equal). Every
// writer of this file prunes it, but none of them runs on the clock: the sync
// reaches R2 only after its refresh PR merges, so on 2026-10-31 the served file
// held 40 of 56 URLs past the window. The window is applied here, at the moment
// of the request, so it keeps moving whatever the pipeline is doing.
export const NEWS_SITEMAP_PATH = '/sitemap-news.xml';
export const NEWS_SITEMAP_WINDOW_HOURS = 48;

// Since the corpus left GitHub (2026-12-14) nothing pushes /edge/sitemap-news.xml
// any more: sync-articles-sitemaps.yml, its only writer, is disabled (it cloned
// the corpus from GitHub) and the R2 copy froze as an empty <urlset> on
// 2026-12-08, while articles kept coming out every day. The corpus publisher,
// however, emits on every publish the Google News candidates it derives from the
// registry (every locale page of an article, withdrawn and canonical-shadowed
// pages already excluded) next to the rest of its API. The window is applied
// below at the moment of the request, so that file is the live source and the
// pushed copy only a fallback for when it cannot be read.
export const NEWS_CANDIDATES_CDN_KEY = '/edge/articles-api/sitemap-news-candidates.xml';

// Drops the <url> blocks published outside the window. Same predicate as the
// writers: a missing or unparsable date, or one in the future, is out. A file
// that is not a news sitemap (no publication date at all) is returned as is, so
// a surprising payload degrades to today's behaviour instead of an empty file.
export function pruneNewsSitemapToWindow(xml, nowMs) {
  if (!xml.includes('<news:publication_date>')) return xml;
  return xml.replace(/[ \t]*<url>[\s\S]*?<\/url>\s*/g, (block) => {
    const published = block.match(/<news:publication_date>\s*([^<]+?)\s*<\/news:publication_date>/)?.[1];
    const ageMs = nowMs - Date.parse(published ?? '');
    return ageMs >= 0 && ageMs <= NEWS_SITEMAP_WINDOW_HOURS * 3_600_000 ? block : '';
  });
}

// A truncated upload must never reach Google as a 200 sitemap: the document has
// to open a <urlset> and, once trimmed, end with its closing tag.
export function isCompleteSitemapDocument(xml) {
  return /<urlset[\s>]/.test(xml) && xml.trimEnd().endsWith('</urlset>');
}

// Returns a 200 Response served from the R2-pushed copy of `pathname`, or
// null when the path is not in EDGE_PUSHED_FILES, the object hasn't been
// published yet (R2 miss), or the subrequest fails/times out. Mirrors
// recoverCantonDriftOrphan's defensive posture exactly: best-effort, fail
// open on ANY error — the caller (fetch() below) then falls through to the
// existing dispatch chain, which lands on the SAME origin passthrough that
// already serves this file today. An entry whose R2 object is absent is
// therefore byte-identical in behavior to before this table existed.
async function servePushedEdgeFile(pathname) {
  const entry = resolveEdgePushedFileEntry(pathname);
  if (!entry) return null;

  const isNews = pathname === NEWS_SITEMAP_PATH;
  // The news sitemap tries the corpus candidates first (see NEWS_CANDIDATES_CDN_KEY),
  // then the pushed copy. A candidates document is accepted only if it is a
  // complete sitemap (opened and closed <urlset>): an empty <urlset></urlset> is
  // a valid quiet day, any other body — a JSON error, a file cut mid-<url> — is
  // a broken publish and falls through to the next source.
  const cdnKeys = isNews ? [NEWS_CANDIDATES_CDN_KEY, entry.cdnKey] : [entry.cdnKey];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EDGE_PUSHED_FETCH_TIMEOUT_MS);
  try {
    for (const cdnKey of cdnKeys) {
      const cdnUrl = new URL(cdnKey, CDN_BASE);
      let resp;
      try {
        resp = await fetch(cdnUrl.toString(), {
          signal: controller.signal,
          cf: publicOriginCacheOptions(EDGE_PUSHED_CACHE_TTL),
        });
      } catch {
        if (controller.signal.aborted) break; // one shared deadline for all sources
        continue;
      }
      if (!resp.ok) continue; // not yet published (or purged/expired) → next source / origin passthrough
      // Time-windowed sitemaps are pruned at the moment of the request.
      let body;
      if (isNews) {
        const text = await resp.text();
        if (!isCompleteSitemapDocument(text)) continue;
        body = pruneNewsSitemapToWindow(text, Date.now());
      } else {
        body = pathname === NEW_JOBS_SITEMAP_PATH
          ? pruneNewJobsSitemapForServing(await resp.text(), Date.now())
          : await resp.arrayBuffer();
      }
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': entry.contentType,
          'Cache-Control': `public, max-age=${EDGE_PUSHED_CACHE_TTL}`,
        },
      });
    }
    return null;
  } catch {
    return null; // timeout / network error → origin passthrough
  } finally {
    clearTimeout(timer);
  }
}

// Serve the Apple Pay verification file with repository-first precedence.
// Unlike the freshness-oriented EDGE_PUSHED_FILES table above, this copy must
// never shadow a file that has reached GitHub Pages: SumUp/Apple validate the
// exact bytes published by the repository. R2 is consulted only after the
// origin explicitly says the file is absent (404/410), or after an origin
// network failure where the already-uploaded verification copy is the safer
// answer than an outage.
async function serveApplePayDomainVerificationFile(request, url) {
  if (url.pathname !== APPLE_PAY_DOMAIN_VERIFICATION_PATH) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;

  let originResponse = null;
  try {
    originResponse = await fetchOriginWithRetry(url, request);
  } catch {
    // If Pages is temporarily unreachable, try the Cloudflare copy below.
  }

  if (originResponse && originResponse.status !== 404 && originResponse.status !== 410) {
    if (originResponse.status !== 200) {
      logUpstreamFailure('apple-pay-origin', url, originResponse);
      return originResponse;
    }
    const body = request.method === 'HEAD' ? null : await originResponse.arrayBuffer();
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': APPLE_PAY_DOMAIN_VERIFICATION_CONTENT_TYPE,
        'Cache-Control': `public, max-age=${APPLE_PAY_DOMAIN_VERIFICATION_CACHE_TTL}`,
        'X-Apple-Pay-Source': 'repo',
      },
    });
  }

  try {
    const cdnUrl = new URL(APPLE_PAY_DOMAIN_VERIFICATION_CDN_KEY, CDN_BASE);
    const edgeResponse = await fetch(cdnUrl.toString(), {
      cf: publicOriginCacheOptions(APPLE_PAY_DOMAIN_VERIFICATION_CACHE_TTL),
    });
    if (edgeResponse.ok) {
      const body = request.method === 'HEAD' ? null : await edgeResponse.arrayBuffer();
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': APPLE_PAY_DOMAIN_VERIFICATION_CONTENT_TYPE,
          'Cache-Control': `public, max-age=${APPLE_PAY_DOMAIN_VERIFICATION_CACHE_TTL}`,
          'X-Apple-Pay-Source': 'cloudflare-fallback',
        },
      });
    }
  } catch {
    // Return the origin's definitive 404/410 below when both copies miss.
  }

  if (originResponse) {
    logUpstreamFailure('apple-pay-origin', url, originResponse);
    return originResponse;
  }
  return edgeFailureResponse(url, 'apple-pay-verification', 'Apple Pay domain verification unavailable', {
    'Retry-After': '30',
  });
}

// ────────────────────────────────────────────────────────────────────────────
// RETIRED PATHS, SERVED AT THE EDGE (issue #5369 §4)
// ────────────────────────────────────────────────────────────────────────────
//
// THE DEFECT THIS CLOSES
// ──────────────────────
// The two article sections run with `<SECTION>_BUILD_EMIT_SKIP=true`; matchSection
// below sends their eight prefixes to `SECTION_ORIGIN[section][locale]` with no
// apex fallback, and deploy.yml excludes them from the full-replace shard push.
// The shard is therefore APPEND-ONLY for those prefixes: nothing this repo builds
// can remove or overwrite a page already on it.
//
// So retiring an article did not deindex it. `legacyRedirectsPlugin`'s table is
// the site's declaration of "this URL is gone, go there instead", but for a path
// under those eight prefixes the bridge it writes into dist/ is deleted by
// scripts/lib/rehydrate-trunk-guard.sh and never reaches the serving path.
// build-plugins/shared/unshippableSections.ts made the build STOP emitting those
// inert bridges — correct, and it left the URLs exactly as they were.
//
// MEASURED ON THE LIVE APEX, 2026-08-14, bare URLs, no `-L` (a `?cb=1` probe
// measures a different origin on some apex paths — see wrangler.toml):
//
//   38/38 legacyRedirectsPlugin entries under the eight prefixes answer 200.
//     22/38 → the "Pagina spostata" bridge, noindex,follow + canonical → target.
//             STALE SHARD FILES from the last full-replace push before the flag
//             went on: they work by an accident of history, not because anything
//             ships them. The next full-replace push removes them.
//     16/38 → the ORIGINAL RETIRED ARTICLE, `index, follow, max-snippet:-1, …`,
//             SELF-canonical. Google is being told to index four withdrawn
//             articles in four locales. One of the four
//             (prezzi-proprieta-svizzera-aumentano) is declared unpublishable at
//             the source: it cites five Swiss laws that do not exist.
//      0/38 → 404.
//    3/3 entries of data/article-redirects.json (merged into the SAME map at
//             closeBundle, issue #5352) answer 200 `index, follow` SELF-canonical
//             at BOTH ends: /en|/de|/fr .../slug-gaggiolo-*/ and the clean
//             .../gaggiolo-*/ they redirect to are a live duplicate pair.
//   20/21 data/legacy-aliases.json orphanPaths under the same prefixes answer
//             200 with the shard's "Pagina non disponibile" soft-landing and
//             NO robots meta and NO canonical — a soft-404, indexable. The 21st,
//             /articoli-frontaliere/kebab-case-3-5-words-max-40-chars/, is not an
//             orphan at all any more: the corpus publishes an article at that
//             slug, so the alias row is stale and the URL is left alone (the
//             prompt-leak rename cluster, issue #5369 §6, not this one).
//   Control: /articoli-frontaliere/questo-non-esiste-xyz/ → 404 + noindex, so the
//             200s above are real, not the CDN's courtesy HTML for unknown paths.
//
// WHY HERE AND NOT A FAST-PUBLISH ON THE SHARD
// ────────────────────────────────────────────
// A fast-publish repairs the sixteen URLs that exist today and nothing else: it
// is a manual step per retirement, on a repo this one cannot force-replace, and
// the append-only shard keeps the old bytes underneath. The Worker is the only
// layer that sits in FRONT of the shard for every one of the eight prefixes, so
// a path listed here is answered before `serveShard` ever runs — whatever the
// shard still holds. And it is no longer a manual deploy: .github/workflows/
// deploy-worker.yml deploys this file on every push to main that touches
// infra/cloudflare-worker/**, so an entry added here goes live with the merge.
//
// THE FORM IS CHOSEN PER URL, NOT ONE RULE FOR ALL
// ───────────────────────────────────────────────
//   value = '<path>'  →  301 to a substitute that EXISTS and is equivalent.
//                        Strongest signal, transfers the ranking, one hop. Used
//                        for every retirement whose legacyRedirectsPlugin target
//                        is a real document. All 30 distinct targets below were
//                        measured 200 on 2026-08-14 before being written here —
//                        a 301 into a 404 would be worse than the defect.
//   value = null      →  410 Gone: withdrawn ON PURPOSE with NO substitute.
//                        Used where the plugin's only "target" is the section
//                        ROOT (a redirect to a hub is a soft-404 to Google and
//                        keeps the URL alive) and for the alias orphans, which
//                        never had a document at all. The body carries
//                        `noindex` as well, so status and meta say the same
//                        thing — the exact incoherence measured above, where the
//                        soft-404s carried neither.
//
// A live article is never listed. `tests/edge-retired-paths.test.ts` re-derives
// this whole table from legacyRedirectsPlugin's own literal, from
// data/legacy-aliases.json and from the corpus slug registries, and fails on any
// drift in EITHER direction — a retirement declared in the build but missing
// here, or an entry here for a slug the corpus still publishes. That test is the
// mechanism: the next retired article cannot reach main still indexable.
export const EDGE_RETIRED_PATHS = {
  // ── 301 — slug consolidations already declared by legacyRedirectsPlugin (24 URLs).
  '/articoli-frontaliere/naspi-disoccupazione-frontalieri/': '/articoli-frontaliere/naspi-ex-frontalieri-2026/',
  '/fr/articles-frontalier/naspi-disoccupazione-frontalieri/': '/fr/articles-frontalier/naspi-anciens-frontaliers-2026/',
  '/articoli-frontaliere/elezioni-comunali-ticino-2026/': '/articoli-frontaliere/elezioni-comunali-ticino/',
  '/en/cross-border-articles/ticino-elections-2026/': '/en/cross-border-articles/municipal-elections-ticino/',
  '/de/grenzgaenger-artikel/gemeindewahlen-tessin-2026/': '/de/grenzgaenger-artikel/gemeindewahlen-tessin/',
  '/articoli-frontaliere/a9-chiusure-notturne-chiasso-como/': '/articoli-frontaliere/chiasso-como-autostrada-a9-chiusure-notturne-cantieri/',
  '/articoli-frontaliere/tassa-transito-svizzera-2023/': '/articoli-frontaliere/tassa-transito-svizzera-2026/',
  '/en/cross-border-articles/transit-fee-switzerland-2023/': '/en/cross-border-articles/transit-fee-switzerland-2026/',
  '/de/grenzgaenger-artikel/transitgebuehr-schweiz-2023/': '/de/grenzgaenger-artikel/transitgebuehr-schweiz-2026/',
  '/fr/articles-frontalier/frais-de-transit-suisse-2023/': '/fr/articles-frontalier/frais-de-transit-suisse-2026/',
  // Historical unsuffixed FR URL Bing still reports — bridge added by #8730.
  '/fr/articles-frontalier/frais-de-transit-suisse/': '/fr/articles-frontalier/frais-de-transit-suisse-2026/',
  '/en/cross-border-articles/speed-controls-ticino-2026/': '/en/cross-border-articles/ticino-speed-controls-2026/',
  '/articoli-frontaliere/frontalieri-ticino-calo-dati-2025/': '/articoli-frontaliere/frontalieri-ticino-dati-calo-fine-2025/',
  '/en/cross-border-articles/cross-border-workers-ticino-decline-2025-data/': '/en/cross-border-articles/cross-border-workers-ticino-data-decline-end-2025/',
  '/de/grenzgaenger-artikel/grenzgaenger-tessin-rueckgang-daten-2025/': '/de/grenzgaenger-artikel/grenzgaenger-tessin-daten-rueckgang-ende-2025/',
  '/articoli-frontaliere/frontalieri-ticino-dati-calo-q4-2025/': '/articoli-frontaliere/frontalieri-ticino-dati-calo-fine-2025/',
  '/en/cross-border-articles/cross-border-workers-ticino-data-decline-q4-2025/': '/en/cross-border-articles/cross-border-workers-ticino-data-decline-end-2025/',
  '/de/grenzgaenger-artikel/grenzgaenger-tessin-daten-rueckgang-q4-2025/': '/de/grenzgaenger-artikel/grenzgaenger-tessin-daten-rueckgang-ende-2025/',
  '/articoli-frontaliere/frontalieri-ticino-calo-dati-q4-2025/': '/articoli-frontaliere/frontalieri-ticino-dati-calo-fine-2025/',
  '/en/cross-border-articles/cross-border-workers-ticino-decline-q4-2025-data/': '/en/cross-border-articles/cross-border-workers-ticino-data-decline-end-2025/',
  '/de/grenzgaenger-artikel/grenzgaenger-tessin-rueckgang-q4-2025-daten/': '/de/grenzgaenger-artikel/grenzgaenger-tessin-daten-rueckgang-ende-2025/',
  '/fr/articles-frontalier/frontaliers-tessin-baisse-donnees-2025/': '/fr/articles-frontalier/frontaliers-tessin-donnees-baisse-fin-2025/',
  '/fr/articles-frontalier/frontaliers-tessin-donnees-baisse-q4-2025/': '/fr/articles-frontalier/frontaliers-tessin-donnees-baisse-fin-2025/',
  '/fr/articles-frontalier/frontaliers-tessin-baisse-donnees-q4-2025/': '/fr/articles-frontalier/frontaliers-tessin-donnees-baisse-fin-2025/',

  // ── 301 — retired articles WITH an equivalent substitute (12 URLs).
  '/articoli-frontaliere/caldo-torrido-lavoro-ticino/': '/articoli-frontaliere/caldo-lavoro-frontalieri-ticino/',
  '/en/cross-border-articles/hot-weather-work-ticino/': '/en/cross-border-articles/heat-work-cross-border-ticino/',
  '/de/grenzgaenger-artikel/heisses-wetter-arbeit-tessin/': '/de/grenzgaenger-artikel/hitze-arbeitsgrenze-tessin/',
  '/fr/articles-frontalier/chaleur-torrida-travail-tessin/': '/fr/articles-frontalier/chaleur-travail-frontalier-tessin/',
  '/articoli-svizzera/lavoro-forzato-catene-svizzere/': '/articoli-svizzera/lavoro-forzato-svizzera/',
  '/en/swiss-articles/forced-labour-swiss-supply-chains/': '/en/swiss-articles/forced-labor-swiss-supply-chains/',
  '/de/schweiz-artikel/zwangsarbeit-schweizer-lieferketten/': '/de/schweiz-artikel/zwangsarbeit-in-schweizer-lieferketten/',
  '/fr/articles-suisse/travail-force-chaines-approvisionnement-suisse/': '/fr/articles-suisse/travail-force-dans-les-chaines-dapprovisionnement-suisses/',
  '/articoli-frontaliere/vivere-maslianico-lavorare-ticino-frontaliere/': '/vivere-in-ticino/comuni-di-frontiera/maslianico/',
  '/en/cross-border-articles/live-maslianico-work-ticino-cross-border/': '/en/living-in-ticino/border-municipalities/maslianico/',
  '/de/grenzgaenger-artikel/in-maslianico-wohnen-arbeiten-tessin-grenzganger/': '/de/leben-im-tessin/grenzgemeinden/maslianico/',
  '/fr/articles-frontalier/vivre-maslianico-travailler-tessin-frontalier/': '/fr/vivre-au-tessin/communes-frontiere/maslianico/',

  // ── 301 — article aliases declared in data/article-redirects.json.
  // These include prompt-leak slug renames and the GSC-reported DE slug for the
  // seven Mendrisiotto site inspections; its live target reports the same 66
  // workers and no irregularities. The redirect is exact, not to a section hub.
  '/en/cross-border-articles/slug-gaggiolo-traffic/': '/en/cross-border-articles/gaggiolo-traffic/',
  '/de/grenzgaenger-artikel/slug-gaggiolo-verkehr/': '/de/grenzgaenger-artikel/gaggiolo-verkehr/',
  '/de/grenzgaenger-artikel/sette-cantieri-mendrisio-slug-de/': '/de/grenzgaenger-artikel/kontrolle-baustellen-mendrisiotto/',
  '/fr/articles-frontalier/slug-gaggiolo-traffic/': '/fr/articles-frontalier/gaggiolo-traffic/',
  '/fr/articles-frontalier/appels-shock-arrestations/': '/fr/articles-frontalier/appels-chocs-arrestations-locarnese-2024/',
  // Slug FR con «ticino» al posto di «tessin»: 404 misurati il 2026-12-23, destinazioni 200 con canonical su se stesse.
  '/fr/articles-frontalier/frontalier-saldaire-ticino-salaire-exigences/': '/fr/articles-frontalier/frontalier-saldaire-tessin-salaire-exigences/',
  '/fr/articles-frontalier/loisur-salaire-minimum-ticino/': '/fr/articles-frontalier/loisur-salaire-minimum-tessin/',
  '/fr/articles-frontalier/educateur-ticino-salaire/': '/fr/articles-frontalier/frontalier-educateur-tessin-salaire-requis/',
  '/fr/articles-frontalier/frontalier-coiffeurs-ticino-permis-salaire/': '/fr/articles-frontalier/frontalier-coiffeurs-tessin-permis-salaire/',
  '/fr/articles-suisse/podologue-frontalier-ticino-salaire-requis/': '/fr/articles-suisse/podologue-frontalier-tessin-salaire-requis/',
  '/en/swiss-articles/slug-terzo-pilastro-3a-vantaggi-2026-basel/': '/en/swiss-articles/terzo-pilastro-3a-vantaggi-2026-basel/',
  '/de/schweiz-artikel/slug-terzo-pilastro-3a-vantaggi-2026-basel/': '/de/schweiz-artikel/terzo-pilastro-3a-vantaggi-2026-basel/',
  '/fr/articles-suisse/slug-terzo-pilastro-3a-vantaggi-2026-bale/': '/fr/articles-suisse/terzo-pilastro-3a-vantaggi-2026-bale/',

  // ── 410 — retired articles with NO substitute (8 URLs).
  '/articoli-frontaliere/prezzi-proprieta-svizzera-aumentano/': null,
  '/en/cross-border-articles/swiss-property-prices-rise/': null,
  '/de/grenzgaenger-artikel/schweizer-immobilienpreise-steigen/': null,
  '/fr/articles-frontalier/prix-immobilier-suisse-augmentent/': null,
  '/articoli-svizzera/sospensione-lavori-muro-anti-migranti-big-bend-texas/': null,
  '/en/swiss-articles/suspension-of-work-on-anti-migrant-wall-in-big-bend-texas/': null,
  '/de/schweiz-artikel/arbeit-am-anti-migrant-wall-in-big-bend-texas-einstellen/': null,
  '/fr/articles-suisse/suspension-des-travaux-du-mur-anti-migrants-a-big-bend-au-texas/': null,

  // ── 410 — upstream-aborted articles with no substitute (12 URLs).
  '/articoli-frontaliere/abort-topical-relevance-pre-saint-didier/': null,
  '/en/cross-border-articles/living-pre-saint-didier-working-valais/': null,
  '/de/grenzgaenger-artikel/leben-pre-saint-didier-arbeiten-wallis/': null,
  '/fr/articles-frontalier/vivre-pre-saint-didier-travailler-valais/': null,
  '/articoli-frontaliere/abort-saint-nicolas-non-frontaliero/': null,
  '/en/cross-border-articles/moving-to-saint-nicolas-as-a-cross-border-worker-pros-and-cons/': null,
  '/de/grenzgaenger-artikel/umzug-nach-saint-nicolas-als-grenzgaenger-vor-und-nachteile/': null,
  '/fr/articles-frontalier/demenager-a-saint-nicolas-en-tant-que-frontalier-avantages-et-inconvenients/': null,
  '/articoli-svizzera/abort-topical-relevance-trump-health/': null,
  '/en/swiss-articles/news-not-relevant/': null,
  '/de/schweiz-artikel/nicht-zutreffende-nachrichten/': null,
  '/fr/articles-suisse/information-non-pertinente/': null,

  // ── GSC 404 decisions checked 2026-10-21 (6 gone, 1 moved). ────────────
  // These six old article URLs have no current corpus owner or equivalent
  // document. The build declares each section-root target so this edge
  // layer can answer 410 instead of allowing the append-only shard to drift
  // into a soft-404 if an old byte is ever present there again. The seventh
  // URL, with a documented equivalent, remains a direct 301 below.
  '/articoli-frontaliere/lombardia-sport-ticino/': null,
  '/fr/articles-frontalier/tesin-lombardie-manufacture/': null,
  '/de/grenzgaenger-artikel/rekorde-schneefall-bosco-gurin-2026/': null,
  '/de/grenzgaenger-artikel/transport-agency-como-renewed/': null,
  '/fr/articles-frontalier/suisse-service-public-frais-tv/': null,
  '/en/cross-border-articles/varese-drunk-accident/': null,

  // ── 301 — GSC 404 equivalent checked 2026-10-21. ───────────────────────
  '/fr/articles-frontalier/s%C3%A9jours-irr%C3%A9guliers-2026-mendrisio/':
    '/fr/articles-frontalier/baisse-sejours-irreguliers-juillet/',

  // ── 410 — alias orphans (20 URLs).
  '/de/grenzgaenger-artikel/banken-gewerkschaften-plattform-vereinbarung/': null,
  '/articoli-frontaliere/addiofrontalierelongo/': null,
  '/articoli-frontaliere/tassa-salute-frontalieri/': null,
  '/de/grenzgaenger-artikel/rega-helikopter-locarno/': null,
  '/de/grenzgaenger-artikel/tessin-justiz-referendum-2026/': null,
  '/de/grenzgaenger-artikel/bahnhofsicherheit-tessin-2026/': null,
  '/en/cross-border-articles/malpensa-arrest-cross-border-worker-murder-2026/': null,
  '/en/cross-border-articles/bossi-wanted-good-for-ticino/': null,
  '/en/cross-border-articles/swiss-italy-car-fuel-prices/': null,
  '/fr/articles-frontalier/referendum-justice-tessin-2026/': null,
  '/en/cross-border-articles/swiss-neutrality-initiative/': null,
  '/de/grenzgaenger-artikel/immobilienmarkt-ticino/': null,
  '/en/cross-border-articles/naspi-unemployment-frontaliers/': null,
  '/articoli-frontaliere/governo-tavolo-frontalieri-2026/': null,
  '/en/cross-border-articles/rega-helicopter-locarno/': null,
  '/en/cross-border-articles/switzerland-public-service-tv-fee/': null,
  '/articoli-frontaliere/frontalieri-redditi-2026/': null,
  '/articoli-frontaliere/calo-frontalieri-ticino-economia/': null,
  '/articoli-frontaliere/tassa-salute-frontalieri-ufis-risposte/': null,
  '/articoli-frontaliere/accesso-libero-alle-rive/': null,

  // ── 301 — cross-section duplicate retirements, nanako#356 (13 URLs). Three
  // svizzera articles withdrawn in favour of a frontaliere-section winner
  // chosen on GA4 (the retired side was 0/0/0 pageviews/sessions/users in all
  // three). Bridge declared in build-plugins/legacyRedirectsPlugin.ts. Slugs
  // read from data/retired-articles.json at nanako@ff2ac2f8
  // (`gh api .../contents/data/retired-articles.json?ref=main`), the only
  // remaining source post-merge. Targets confirmed live 200 on the corpus's
  // published API (manifest commit ff2ac2f8) before being written here.
  '/articoli-svizzera/autostrada-riapertura-ticino/': '/articoli-frontaliere/autostrada-a2-mezzovico-interrogazione/',
  '/en/swiss-articles/a2-highway-riopening-ticino/': '/en/cross-border-articles/a2-motorway-mezzovico-interpellation/',
  '/de/schweiz-artikel/a2-autobahn-wiedereroffnung-tessin/': '/de/grenzgaenger-artikel/autobahn-a2-mezzovico-anfrage/',
  '/de/schweiz-artikel/autostrada-riapertura-ticino/': '/de/grenzgaenger-artikel/autobahn-a2-mezzovico-anfrage/',
  '/fr/articles-suisse/autoroute-a2-ouverture-again-tessin/': '/fr/articles-frontalier/autoroute-a2-mezzovico-interpellation/',
  '/articoli-svizzera/effetto-domino-fallite-aziende-svizzera/': '/articoli-frontaliere/fallimenti-aziende-svizzera-1994/',
  '/en/swiss-articles/domino-effect-failed-companies-switzerland/': '/en/cross-border-articles/business-bankruptcies-switzerland-1994/',
  '/de/schweiz-artikel/domino-effekt-gefallene-unternehmen-schweiz/': '/de/grenzgaenger-artikel/unternehmenspleiten-schweiz-1994/',
  '/fr/articles-suisse/effet-domino-filiale-dentreprise-suisse/': '/fr/articles-frontalier/faillites-entreprises-suisse-1994/',
  '/articoli-svizzera/un-matrimonio-che-vale-cento-posti-di-lavoro/': '/articoli-frontaliere/matrimonio-aziendale-vallemaggia-100/',
  '/en/swiss-articles/a-union-of-four-construction-companies-in-vallemaggia/': '/en/cross-border-articles/vallemaggia-business-merger-100-jobs/',
  '/de/schweiz-artikel/eine-verbindung-von-vier-bauunternehmen-in-vallemaggia/': '/de/grenzgaenger-artikel/vallemaggia-firmenfusion-100-jobs/',
  '/fr/articles-suisse/un-mariage-entre-quatre-entreprises-de-construction-en-vallemaggia/': '/fr/articles-frontalier/fusion-entreprise-vallemaggia-100-emplois/',
  // ── 301 — same-section duplicate retirements, nanako#915 + nanako#943 (8 URLs).
  // Two frontaliere articles withdrawn in favour of a factually correct twin in
  // the same section; bridge declared in build-plugins/legacyRedirectsPlugin.ts.
  // The shard that serves the eight article prefixes is append-only, so without
  // these eight rows the withdrawn pages keep answering 200 with `robots: index`
  // no matter what the corpus does — this table is the only layer that retires
  // the URL. Locale target slugs can be renamed independently, so keep every
  // target aligned with the current BLOG_SLUGS registry; tests/edge-retired-paths
  // checks both this Worker table and the build redirect map against those rows.
  '/articoli-frontaliere/courmayeur-lavora-vallese-frontaliere/': '/articoli-frontaliere/vivere-courmayeur-e-lavorare-vallese-da-frontaliere/',
  '/en/cross-border-articles/courmayeur-work-vallese-frontalier/': '/en/cross-border-articles/living-in-courmayeur-and-working-in-valais-as-a-cross-border-worker/',
  '/de/grenzgaenger-artikel/courmayeur-arbeitet-vallese-frontalier/': '/de/grenzgaenger-artikel/wohnen-in-courmayeur-und-arbeiten-in-wallis-as-grenzganger/',
  '/fr/articles-frontalier/courmayeur-travaille-vallese-frontalier/': '/fr/articles-frontalier/vivre-a-courmayeur-et-travailler-a-valais-en-tant-que-travailleur-frontalier/',
  '/articoli-frontaliere/vivere-tovo-lavorare-grigioni/': '/articoli-frontaliere/vivere-tovo-di-sant-agata-e-lavorare-in-grigioni-da-frontaliere/',
  '/en/cross-border-articles/living-tovo-di-sant-agata-working-grisons/': '/en/cross-border-articles/living-in-tovo-di-sant-agata-and-working-in-graubunden-as-a-border-worker/',
  '/de/grenzgaenger-artikel/leben-tovo-di-sant-agata-arbeiten-graubuenden/': '/de/grenzgaenger-artikel/leben-in-tovo-di-sant-agata-und-arbeiten-in-graubunden-als-grenzarbeiter/',
  '/fr/articles-frontalier/vivre-tovo-di-sant-agata-travailler-grisons/': '/fr/articles-frontalier/vivre-a-tovo-di-sant-agata-et-travailler-a-grisons-comme-travailleur-frontalier/',
};

// Cache-Control for a retirement 301. Longer than NOT_FOUND_CACHE_CONTROL on
// purpose: unlike a 404, which can turn into a 200 the moment a page is
// published, a retirement is a decision — re-checking it every 5 minutes buys
// nothing and the eyeball-side cache is what keeps a crawler's repeat hits off
// the Worker. Still bounded (not immutable) so unwinding a retirement takes
// hours, not a cache purge.
const RETIRED_MOVED_CACHE_CONTROL = 'public, max-age=3600, s-maxage=86400';

// Locale copy for the 410 body. Deliberately tiny and self-contained: no CSS
// file, no bundle, no SPA boot. A Gone page has one job — say so to the crawler
// and give the human one live link — and any asset reference here would be a
// second request into the very shard this response exists to bypass.
const GONE_COPY = {
  it: {
    title: 'Pagina rimossa',
    lede: 'Questo articolo è stato ritirato e non verrà ripubblicato.',
    cta: 'Vai a tutti gli articoli',
  },
  en: {
    title: 'Page removed',
    lede: 'This article has been withdrawn and will not be republished.',
    cta: 'Browse all articles',
  },
  de: {
    title: 'Seite entfernt',
    lede: 'Dieser Artikel wurde zurückgezogen und wird nicht erneut veröffentlicht.',
    cta: 'Alle Artikel ansehen',
  },
  fr: {
    title: 'Page supprimée',
    lede: 'Cet article a été retiré et ne sera pas republié.',
    cta: 'Voir tous les articles',
  },
};

// Table lookup, tolerant of the two forms a crawler actually sends for the same
// resource. The keys are the canonical directory form (trailing slash) because
// that is the form legacyRedirectsPlugin and data/legacy-aliases.json declare;
// Googlebot re-requests both the slashless and the /index.html form from memory,
// and a miss on either would serve the retired article again — the whole defect.
// hasOwnProperty, not `in`: a path like /articoli-frontaliere/constructor/ must
// not inherit a match from Object.prototype.
// Exported because the sitemaps must answer the SAME question with the SAME
// normalisation — see scripts/lib/sitemap-retired-urls.mjs. A second copy of
// the three-form rule would drift, and a sitemap that disagrees with the edge
// about which URLs are dead is exactly the defect of issue #7670.
// Case- and encoding-normalised form of a full pathname: every segment is
// decoded and lowercased on its own, so a %2F stays a literal character inside
// its segment instead of fabricating a path boundary the request never sent.
// URL paths are case-sensitive by the letter of the RFC, but the retirement
// table is not a filesystem: an inbound /Articoli-Frontaliere/<Slug>/ names the
// SAME withdrawn article, and matching it exactly is what let a case variant
// skip the 301 and reach the append-only shard that still holds it (#7671).
export function normaliseRetiredPath(pathname) {
  return pathname
    .split('/')
    .map((seg) => {
      const decoded = lowerSegment(seg);
      return decoded.includes('/') ? seg.toLowerCase() : decoded;
    })
    .join('/');
}

export function lookupRetired(pathname) {
  const own = (key) => Object.prototype.hasOwnProperty.call(EDGE_RETIRED_PATHS, key)
    || Object.prototype.hasOwnProperty.call(EDGE_RETIRED_JOB_PATHS, key);
  const valueFor = (key) => {
    if (Object.prototype.hasOwnProperty.call(EDGE_RETIRED_PATHS, key)) return EDGE_RETIRED_PATHS[key];
    if (Object.prototype.hasOwnProperty.call(EDGE_RETIRED_JOB_PATHS, key)) return EDGE_RETIRED_JOB_PATHS[key];
    // Keep source-of-truth keys URL-shaped for non-ASCII slugs. URL.pathname
    // is percent-encoded at the request boundary, while normaliseRetiredPath()
    // decodes segments so case and encoding variants share one lookup.
    const encoded = encodeURI(key);
    if (encoded === key || !own(encoded)) return undefined;
    if (Object.prototype.hasOwnProperty.call(EDGE_RETIRED_PATHS, encoded)) return EDGE_RETIRED_PATHS[encoded];
    return EDGE_RETIRED_JOB_PATHS[encoded];
  };
  const path = normaliseRetiredPath(pathname);
  const direct = valueFor(path);
  if (direct !== undefined) return direct;
  if (!path.endsWith('/')) {
    const directory = valueFor(`${path}/`);
    if (directory !== undefined) return directory;
  }
  if (path.endsWith('/index.html')) {
    const dir = path.slice(0, -'index.html'.length);
    const directory = valueFor(dir);
    if (directory !== undefined) return directory;
  }
  return undefined;
}

/** Locale of a retired path — its section route first, then the /en|/de|/fr prefix. */
function retiredLocale(pathname) {
  const sec = matchSection(pathname);
  if (sec) return sec.locale;
  const m = pathname.match(LOCALE_RE);
  return m ? m[1] : 'it';
}

/** The one live link a 410 offers: the retired path's own section root. */
function retiredHubPath(pathname, locale) {
  const sec = matchSection(pathname);
  if (sec) return `${sec.prefix}/`;
  return locale === 'it' ? '/' : `/${locale}/`;
}

/**
 * The 410 body. `noindex` is the point of it: the measured defect was a soft-404
 * that carried NEITHER the status NOR the meta, so this response states the same
 * thing twice (status 410, meta robots noindex, X-Robots-Tag noindex) and a
 * crawler that honours any one of the three deindexes the URL. No canonical —
 * pointing a gone page at a hub is the soft-404 shape all over again.
 */
function buildGonePage(pathname) {
  const locale = retiredLocale(pathname);
  const copy = GONE_COPY[locale] || GONE_COPY.it;
  const hub = retiredHubPath(pathname, locale);
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${copy.title} — Frontaliere Ticino</title>
</head>
<body>
<main>
<h1>${copy.title}</h1>
<p>${copy.lede}</p>
<p><a href="${hub}">${copy.cta}</a></p>
</main>
</body>
</html>
`;
}

/**
 * Returns the edge response for a retired path — 301 to its substitute, or 410
 * Gone — and null for every other path, which is every path the site actually
 * serves.
 *
 * Exported for tests/edge-retired-paths.test.ts, which exercises THIS function
 * (status, Location, robots meta) rather than grepping the source: the defect it
 * guards was invisible to source-level checks, because the build genuinely
 * contained a correct redirect table the serving path never read.
 */
export function retiredEdgeResponse(url) {
  // The normalised path, not the raw one: the 410 body derives its locale and
  // its one live link from matchSection, which is prefix-exact, so a mixed-case
  // request would otherwise be told it is Italian and pointed at the apex.
  const path = normaliseRetiredPath(url.pathname);
  const target = lookupRetired(path);
  if (target === undefined) return null;
  if (target === null) {
    const retiredJobRoute = isRetiredJobRoutePath(path);
    const headers = {
      'Cache-Control': NOT_FOUND_CACHE_CONTROL,
      'X-Robots-Tag': 'noindex',
    };
    if (!retiredJobRoute) headers['Content-Type'] = 'text/html; charset=utf-8';
    return new Response(retiredJobRoute ? null : buildGonePage(path), {
      status: 410,
      headers,
    });
  }
  return new Response(null, {
    status: 301,
    headers: {
      Location: target + url.search + url.hash,
      'Cache-Control': RETIRED_MOVED_CACHE_CONTROL,
    },
  });
}

// Apex aliases that were still being reported by Bing as 404/301 noise even
// though their canonical localized resource exists. This table is deliberately
// separate from EDGE_RETIRED_PATHS: those entries are corpus article
// retirements and are derived from the append-only article registry, while
// these are site-level route aliases owned by the edge router.
export const EDGE_LEGACY_REDIRECTS = Object.freeze({
  // Observed legacy legal URL; the Italian privacy page contains the cookie notice.
  '/cookie/': '/privacy/',
  // Conventional sitemap names probed by crawlers; the index is /sitemap.xml.
  '/sitemap_index.xml': '/sitemap.xml',
  '/sitemap-index.xml': '/sitemap.xml',
  '/sitemap-jobs-ticino.xml': '/sitemap.xml',
  // Same NASpI consolidation already declared for the Italian article in the SSG map.
  '/fr/articles-frontalier/naspi-disoccupazione-frontalieri/': '/fr/articles-frontalier/naspi-anciens-frontaliers-2026/',
  '/jobs-im-tessin/': '/de/jobs-im-tessin/', // cathedral-allow: legacy SEO redirect
  '/grenzgaenger-artikel/': '/de/grenzgaenger-artikel/',
  '/trouver-emploi-tessin/': '/fr/trouver-emploi-tessin/', // cathedral-allow: legacy SEO redirect
  '/nav:pension/': '/tasse-e-pensione/calcola-previdenza/',
  // Observed malformed internal marker; NAV_ACTION_ROUTES.health owns this tool.
  '/nav:health/': '/compara-servizi/confronta-casse-malati/',
  // These two legacy SPA bridges were 200/noindex pages. Keep the same
  // destinations as legacyRedirectsPlugin, but expose the migration as a
  // real HTTP redirect so crawlers do not retain a noindex warning URL.
  '/servizi-partner/': '/',
  '/en/partner-services/': '/en/',
  '/de/partner-dienste/': '/de/',
  '/fr/services-partenaires/': '/fr/',
  '/job-board/': '/cerca-lavoro-svizzera/',
  // Legacy IT URLs reported by the SEO crawl. These routes already have
  // canonical destinations in legacyRedirectsPlugin; handling them here
  // prevents the static bridge from becoming a 200/noindex page at the apex.
  '/calcola-stipendio/confronta-permesso-g-vs-b/': '/guida-frontaliere/confronta-permesso-g-vs-b/',
  '/guida-frontaliere/comuni-di-frontiera/': '/vivere-in-ticino/comuni-di-frontiera/',
  '/vivere-in-ticino/vivere-in-svizzera/': '/vivere-in-ticino/',
  '/statistiche/traffico-dogane/': '/traffico-dogane/',
  // All exact legacy URLs emitted by the weather producer; same crossing/day.
  ...WEATHER_BORDER_LEGACY_REDIRECTS,
  // Same attested event ID: its former TI fallback is now explicitly GR.
  '/eventi/ticino/altri-eventi/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/': '/eventi/grigioni/altri-eventi/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/',
  '/en/events/ticino/other-events/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/': '/en/events/graubunden/other-events/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/',
  '/de/veranstaltungen/tessin/weitere-veranstaltungen/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/': '/de/veranstaltungen/graubunden/weitere-veranstaltungen/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/',
  '/fr/evenements/tessin/autres-evenements/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/': '/fr/evenements/grisons/autres-evenements/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/',
  '/guida-frontaliere/tempi-attesa-dogana/': '/traffico-dogane/',
  '/guida-frontaliere/diritto-lavoro-frontalieri/': '/guida-frontaliere/',
  '/tfr-calculator/': '/tfr-liquidazione-frontaliere/',
  '/calcolatore/': '/calcola-stipendio/',
  '/guida-frontaliere/diritto-opzione-lamal/': '/guida-frontaliere/lamal-frontalieri/',
  '/statistiche/confronta-premi/': '/statistiche/premi-malattia-comuni/',
  '/stipendi-frontalieri-ticino/': '/statistiche/confronta-stipendi/',
  '/tredicesima-svizzera/': '/calcolo-tredicesima-frontaliere/',
  '/comparatori/cambio-valuta/': '/compara-servizi/cambio-franco-euro/',
  '/costo-della-vita/': '/compara-servizi/costo-della-vita/',
  '/guida-frontaliere/nuova-legge-frontalieri-2024/': '/guida-frontaliere/',
  '/fisco-frontalieri/': '/tasse-e-pensione/',
});

// `/calcolatore-5x1000/` has no current page or supported replacement. A
// genuine 410 is the correct terminal state: it removes the URL from the
// index without inventing a topical redirect or a misleading soft-404.
export const EDGE_LEGACY_GONE_PATHS = Object.freeze({
  '/calcolatore-5x1000/': null,
});

const DOMAIN_LEGACY_REDIRECTS = Object.freeze({
  ...PHARMACY_DUTY_CITY_REDIRECTS,
  ...WEEKLY_EMPLOYERS_LEGACY_REDIRECTS,
});

function lookupLegacyTable(pathname, table) {
  const own = (key) => Object.prototype.hasOwnProperty.call(table, key);
  // Like lookupRetired, accept URL-shaped encoded keys in generated maps:
  // normaliseRetiredPath decodes request segments before this lookup.
  const valueFor = (key) => {
    if (own(key)) return table[key];
    const encoded = encodeURI(key);
    return encoded !== key && own(encoded) ? table[encoded] : undefined;
  };
  const path = normaliseRetiredPath(pathname);
  const direct = valueFor(path);
  if (direct !== undefined) return direct;
  if (!path.endsWith('/')) {
    const withSlash = valueFor(`${path}/`);
    if (withSlash !== undefined) return withSlash;
  }
  if (path.endsWith('/index.html')) {
    const dir = path.slice(0, -'index.html'.length);
    return valueFor(dir);
  }
  return undefined;
}

/**
 * Serve apex route aliases before the Pages passthrough. The Wrangler routes
 * for these paths are explicit in wrangler.toml; keeping the response here
 * makes the HTTP contract testable without relying on a live Cloudflare zone.
 */
export function apexLegacyResponse(url) {
  const redirect = lookupLegacyTable(url.pathname, DOMAIN_LEGACY_REDIRECTS)
    ?? lookupLegacyTable(url.pathname, EDGE_LEGACY_REDIRECTS);
  if (redirect !== undefined) {
    return new Response(null, {
      status: 301,
      headers: {
        Location: redirect + url.search + url.hash,
        'Cache-Control': RETIRED_MOVED_CACHE_CONTROL,
      },
    });
  }
  const gone = lookupLegacyTable(url.pathname, EDGE_LEGACY_GONE_PATHS);
  if (gone !== undefined) {
    const path = normaliseRetiredPath(url.pathname);
    return new Response(buildGonePage(path), {
      status: 410,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': NOT_FOUND_CACHE_CONTROL,
        'X-Robots-Tag': 'noindex',
      },
    });
  }
  return null;
}

// ────────────────────────────────────────────────────────────────────────────
// LEGACY REDIRECT STUBS → REAL 301 (legacyRedirectsPlugin static map)
// ────────────────────────────────────────────────────────────────────────────
//
// legacyRedirectsPlugin answers ~900 legacy URLs (its hand-authored literal,
// the border-wait and Lugano-competition maps and data/article-redirects.json)
// with a 200 "Pagina spostata" page: noindex,follow + a 0-second meta-refresh.
// That is a fake page, not a redirect — Google keeps the URL as a soft
// duplicate instead of transferring it. Only the ~50 paths of
// EDGE_LEGACY_REDIRECTS above were real 301s.
//
// EDGE_LEGACY_STUB_REDIRECTS is GENERATED from that same plugin table
// (build-plugins/shared/edgeLegacyStubRedirects.ts; tests/edge-legacy-stub-
// redirects.test.ts fails on any drift), so this file never carries a second
// hand-kept copy of it.
//
// ORIGIN FIRST, THEN 301. The plugin never overwrites a page another plugin
// emitted at the same path, so a table entry does not prove the path is dead.
// The upgrade therefore runs on the RESPONSE: only a 200 whose body carries
// REDIRECT_STUB_MARKER (the comment buildCanonicalBridgePage writes into every
// bridge <head>) becomes a 301. A live page at a listed path is served as is.
// The generated inventory also includes the finite salary-stats bridge
// families. Full above-floor pages have no stub marker and remain 200,
// even though the same path redirected while below floor.
// GET reads the original body only until the decision (marker in <head> or
// </head> reached, at most LEGACY_STUB_INSPECT_BYTES), then replays the bytes
// already read plus the untouched remainder: no second subrequest, no tee.
// HEAD has no body, so it alone re-fetches as GET to inspect the document.

export function legacyStubTarget(pathname) {
  return lookupLegacyTable(pathname, EDGE_LEGACY_STUB_REDIRECTS);
}

function legacyStubMoved(url, target) {
  return new Response(null, {
    status: 301,
    headers: {
      Location: target + url.search + url.hash,
      'Cache-Control': RETIRED_MOVED_CACHE_CONTROL,
    },
  });
}

function isLegacyStubCandidate(response) {
  if (!response || response.status !== 200) return false;
  const type = response.headers.get('Content-Type') || '';
  return type === '' || /^text\/html\b/i.test(type);
}

// Inspection budget: bytes read from the head of a GET body before the Worker
// stops looking for the stub marker and serves the page unchanged (fail-open).
// A CPU bound only: the rest of the stream always passes through intact.
const LEGACY_STUB_INSPECT_BYTES = 64 * 1024;

/**
 * Incremental scanner for REDIRECT_STUB_MARKER inside <head>. `scan(bytes)`
 * returns true (marker in head), false (</head> reached without it) or null
 * (undecided); `finish()` flushes at end of stream.
 */
function createLegacyStubHeadScanner() {
  const decoder = new TextDecoder();
  // Bound each transient decoded string even if one chunk is large.
  const decodeSliceBytes = 8 * 1024;
  const openingHead = /<head(?=[\s>])/i;
  const closingHead = '</head>';
  const overlapLength = Math.max(REDIRECT_STUB_MARKER.length, closingHead.length) - 1;
  let preHeadOverlap = '';
  let inComment = false;
  let commentOverlap = '';
  let headStarted = false;
  let insideHeadTag = false;
  let quote = '';
  let headOverlap = '';

  function inspect(text) {
    for (const character of text) {
      if (!headStarted) {
        if (inComment) {
          commentOverlap = (commentOverlap + character).slice(-3);
          if (commentOverlap === '-->') {
            inComment = false;
            commentOverlap = '';
          }
          continue;
        }

        const window = preHeadOverlap + character;
        if (window.endsWith('<!--')) {
          inComment = true;
          preHeadOverlap = '';
          continue;
        }
        if (window.toLowerCase().endsWith(closingHead)) return false;
        if (openingHead.test(window)) {
          headStarted = true;
          insideHeadTag = character !== '>';
          preHeadOverlap = '';
          continue;
        }
        preHeadOverlap = window.slice(-6);
        continue;
      }

      if (insideHeadTag) {
        if (quote) {
          if (character === quote) quote = '';
        } else if (character === '"' || character === "'") {
          quote = character;
        } else if (character === '>') {
          insideHeadTag = false;
        }
        continue;
      }

      const window = headOverlap + character;
      const markerIndex = window.indexOf(REDIRECT_STUB_MARKER);
      const closingIndex = window.toLowerCase().indexOf(closingHead);
      if (markerIndex !== -1 && (closingIndex === -1 || markerIndex < closingIndex)) return true;
      if (closingIndex !== -1) return false;
      headOverlap = window.slice(-overlapLength);
    }
    return null;
  }

  return {
    scan(bytes) {
      for (let offset = 0; offset < bytes.byteLength; offset += decodeSliceBytes) {
        const slice = bytes.subarray(offset, offset + decodeSliceBytes);
        const result = inspect(decoder.decode(slice, { stream: true }));
        if (result !== null) return result;
      }
      return null;
    },
    finish() {
      return inspect(decoder.decode()) === true;
    },
  };
}

async function safeCancel(reader) {
  try {
    await reader.cancel();
  } catch {
    // The body may already be closed or errored.
  }
}

// HEAD: the response has no body, so a fresh GET is read through the head.
async function hasLegacyStubMarkerInHead(response) {
  if (!response?.body) return false;
  const reader = response.body.getReader();
  const scanner = createLegacyStubHeadScanner();
  let inspected = 0;
  try {
    while (inspected < LEGACY_STUB_INSPECT_BYTES) {
      const { done, value } = await reader.read();
      if (done) return scanner.finish();
      const slice = value.subarray(0, LEGACY_STUB_INSPECT_BYTES - inspected);
      inspected += slice.byteLength;
      const result = scanner.scan(slice);
      if (result !== null) return result;
    }
    return false;
  } finally {
    await safeCancel(reader);
    try {
      reader.releaseLock();
    } catch {
      // A failed stream read can leave the lock unavailable to release.
    }
  }
}

// GET: read the ORIGINAL body only until the decision, then either answer 301
// or replay the bytes already read followed by the untouched remainder.
async function upgradeLegacyStubGet(url, target, response) {
  if (!response.body) return response;
  const reader = response.body.getReader();
  const consumed = [];
  const scanner = createLegacyStubHeadScanner();
  let inspected = 0;
  let isBridge = false;
  let exhausted = false;
  let scanFailed = false;
  while (inspected < LEGACY_STUB_INSPECT_BYTES && !scanFailed) {
    let chunk;
    try {
      chunk = await reader.read();
    } catch (error) {
      return edgeFailureResponse(
        url,
        'legacy-stub-body',
        'Origin unavailable',
        { 'Retry-After': '30', 'Cache-Control': 'no-store' },
        { status: 503, stage: 'legacy-stub', errorMessage: sanitizeErrorMessage(error) },
      );
    }
    if (chunk.done) {
      exhausted = true;
      try {
        isBridge = scanner.finish();
      } catch {
        isBridge = false;
      }
      break;
    }
    consumed.push(chunk.value);
    try {
      const slice = chunk.value.subarray(0, LEGACY_STUB_INSPECT_BYTES - inspected);
      inspected += slice.byteLength;
      const result = scanner.scan(slice);
      if (result !== null) {
        isBridge = result;
        break;
      }
    } catch {
      scanFailed = true; // fail open: serve prefix + remainder unchanged
    }
  }
  if (isBridge) {
    await safeCancel(reader);
    return legacyStubMoved(url, target);
  }
  let index = 0;
  const replay = new ReadableStream({
    async pull(controller) {
      if (index < consumed.length) {
        controller.enqueue(consumed[index++]);
        return;
      }
      if (exhausted) {
        controller.close();
        return;
      }
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  // The replayed stream carries exactly the bytes the runtime handed us (the
  // Workers runtime decodes a compressed origin body on read and re-encodes it
  // on egress from Content-Encoding, as it does for the untouched original), so
  // Content-Encoding stays. Content-Length describes the origin's wire bytes and
  // is dropped: the runtime frames the re-encoded stream itself.
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  return new Response(replay, { status: response.status, statusText: response.statusText, headers });
}

/**
 * Upgrade the origin's legacy redirect stub to a 301 for the paths listed in
 * EDGE_LEGACY_STUB_REDIRECTS. GET inspects the original body in streaming (no
 * second subrequest); HEAD uses `refetchAsGet` because it has no body.
 * Fail-open: any error returns the original response unchanged.
 */
export async function upgradeLegacyStub(request, response, refetchAsGet) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return response;
  const url = new URL(request.url);
  const target = legacyStubTarget(url.pathname);
  if (target === undefined || !isLegacyStubCandidate(response)) return response;

  if (request.method === 'GET') return upgradeLegacyStubGet(url, target, response);
  try {
    const probe = await refetchAsGet();
    if (!isLegacyStubCandidate(probe)) return response;
    const isBridge = await hasLegacyStubMarkerInHead(probe);
    return isBridge ? legacyStubMoved(url, target) : response;
  } catch {
    return response;
  }
}

// ────────────────────────────────────────────────────────────────────────────
// CORPUS-OWNED ARTICLE SECTIONS (piano «sezioni articoli per cantone», S2)
// ────────────────────────────────────────────────────────────────────────────
//
// The 24 canton article sections (22 cantons + APPENZELLO + BASILEA, × 4
// locales) are NOT served from GitHub Pages shards. The corpus repo
// (frontaliere-articles) prerenders every page with the
// shared engine and PUTs it to R2 under `edge/sections/<path>/index.html`; it
// also publishes `edge/sections/registry.json`, which says which section is
// `live`, `draft` or `retired`. This Worker owns only the RULE that applies
// that registry. So once this branch is deployed, a canton, its articles and
// its topic hubs go live from the corpus alone — no site deploy, no Worker
// deploy.
//
// FAIL-CLOSED. Until the registry names a section `live`, every one of its URLs
// answers exactly as it did before this branch existed: `serveCorpusSection`
// returns null and the request continues down the dispatch chain (IT → the
// apex Pages passthrough, which answers its 404.html; en/de/fr → origin-<loc>,
// which answers 404). Same for a registry that is missing, unreachable, or
// fails validation and no last-known-good copy is in memory.
//
// CLOSED SET. The prefixes below MIRROR
// packages/articles/engine/shared/cantonArticleSectionCore.generated.mjs
// (`indexSlug` of each `canton-*` entry). This file cannot import it (single
// self-contained script, see the header), so
// tests/locale-router-corpus-sections.test.ts fails on any drift between the
// two — the same arrangement as SECTION_ROUTES vs section-shard-slugs.json.
// IT lives at the apex like the two historical article sections
// (`/articoli-<it>/`), the other locales under their prefix
// (`/en/<en>-articles/`, `/de/<de>-artikel/`, `/fr/articles-<fr>/`). The
// slugs appear nowhere else in this file: tests/build-plugins/
// cantonArticleSectionCore.test.ts treats any other occurrence as a collision.
export const CORPUS_CANTON_SECTION_SLUGS = {
  'canton-ag': { it: 'articoli-argovia', en: 'aargau-articles', de: 'aargau-artikel', fr: 'articles-argovie' },
  'canton-appenzello': { it: 'articoli-appenzello', en: 'appenzell-articles', de: 'appenzell-artikel', fr: 'articles-appenzell' },
  'canton-basilea': { it: 'articoli-basilea', en: 'basel-articles', de: 'basel-artikel', fr: 'articles-bale' },
  'canton-be': { it: 'articoli-berna', en: 'bern-articles', de: 'bern-artikel', fr: 'articles-berne' },
  'canton-fr': { it: 'articoli-friburgo', en: 'fribourg-articles', de: 'freiburg-artikel', fr: 'articles-fribourg' },
  'canton-ge': { it: 'articoli-ginevra', en: 'geneva-articles', de: 'genf-artikel', fr: 'articles-geneve' },
  'canton-gl': { it: 'articoli-glarona', en: 'glarus-articles', de: 'glarus-artikel', fr: 'articles-glaris' },
  'canton-gr': { it: 'articoli-grigioni', en: 'graubunden-articles', de: 'graubunden-artikel', fr: 'articles-grisons' },
  'canton-ju': { it: 'articoli-giura', en: 'jura-articles', de: 'jura-artikel', fr: 'articles-jura' },
  'canton-lu': { it: 'articoli-lucerna', en: 'lucerne-articles', de: 'luzern-artikel', fr: 'articles-lucerne' },
  'canton-ne': { it: 'articoli-neuchatel', en: 'neuchatel-articles', de: 'neuenburg-artikel', fr: 'articles-neuchatel' },
  'canton-nw': { it: 'articoli-nidvaldo', en: 'nidwalden-articles', de: 'nidwalden-artikel', fr: 'articles-nidwald' },
  'canton-ow': { it: 'articoli-obvaldo', en: 'obwalden-articles', de: 'obwalden-artikel', fr: 'articles-obwald' },
  'canton-sg': { it: 'articoli-san-gallo', en: 'st-gallen-articles', de: 'st-gallen-artikel', fr: 'articles-saint-gall' },
  'canton-sh': { it: 'articoli-sciaffusa', en: 'schaffhausen-articles', de: 'schaffhausen-artikel', fr: 'articles-schaffhouse' },
  'canton-so': { it: 'articoli-soletta', en: 'solothurn-articles', de: 'solothurn-artikel', fr: 'articles-soleure' },
  'canton-sz': { it: 'articoli-svitto', en: 'schwyz-articles', de: 'schwyz-artikel', fr: 'articles-schwytz' },
  'canton-tg': { it: 'articoli-turgovia', en: 'thurgau-articles', de: 'thurgau-artikel', fr: 'articles-thurgovie' },
  'canton-ti': { it: 'articoli-ticino', en: 'ticino-articles', de: 'tessin-artikel', fr: 'articles-tessin' },
  'canton-ur': { it: 'articoli-uri', en: 'uri-articles', de: 'uri-artikel', fr: 'articles-uri' },
  'canton-vd': { it: 'articoli-vaud', en: 'vaud-articles', de: 'waadt-artikel', fr: 'articles-vaud' },
  'canton-vs': { it: 'articoli-vallese', en: 'valais-articles', de: 'wallis-artikel', fr: 'articles-valais' },
  'canton-zg': { it: 'articoli-zugo', en: 'zug-articles', de: 'zug-artikel', fr: 'articles-zoug' },
  'canton-zh': { it: 'articoli-zurigo', en: 'zurich-articles', de: 'zurich-artikel', fr: 'articles-zurich' },
};

/** The 96 section prefixes ({ section, locale, prefix }), derived from the slug table above. */
export const CORPUS_SECTION_ROUTES = Object.freeze(
  Object.entries(CORPUS_CANTON_SECTION_SLUGS).flatMap(([section, slugs]) =>
    ['it', 'en', 'de', 'fr'].map((locale) =>
      Object.freeze({
        section,
        locale,
        prefix: locale === 'it' ? `/${slugs.it}` : `/${locale}/${slugs[locale]}`,
      }),
    ),
  ),
);

/**
 * The corpus section route a path belongs to (section root, its `.html` flat
 * form, or anything below it), or null. Prefix-exact like matchSection, so a
 * look-alike such as `/articoli-<canton>-altro` never matches.
 */
export function matchCorpusSection(pathname) {
  for (const route of CORPUS_SECTION_ROUTES) {
    if (
      pathname === route.prefix ||
      pathname === `${route.prefix}.html` ||
      pathname.startsWith(`${route.prefix}/`)
    ) {
      return route;
    }
  }
  return null;
}

export const CORPUS_SECTIONS_REGISTRY_KEY = '/edge/sections/registry.json';
export const CORPUS_SECTIONS_EDGE_PREFIX = '/edge/sections';
export const CORPUS_SECTION_STATUSES = Object.freeze(['live', 'draft', 'retired']);
// How long one isolate trusts the registry it holds before asking again, and
// the CDN-side TTL of that subrequest. Both short: flipping a section is a
// corpus commit, and it must reach the edge in about a minute, not in hours.
export const CORPUS_REGISTRY_TTL_MS = 60_000;
const CORPUS_REGISTRY_CDN_TTL = 60;
export const CORPUS_RELEASE_CACHE_CONTROL =
  `public, max-age=${CORPUS_REGISTRY_CDN_TTL}, s-maxage=${CORPUS_REGISTRY_CDN_TTL}`;
const CORPUS_RELEASE_EDGE_FETCH_CF = publicOriginCacheOptions(CORPUS_REGISTRY_CDN_TTL);
// After a FAILED refresh the last-known-good copy keeps serving and the next
// attempt waits this long, so an R2 outage is not one extra subrequest per
// request.
const CORPUS_REGISTRY_RETRY_MS = 15_000;
const CORPUS_EDGE_FETCH_TIMEOUT_MS = 2000;
// Pages: 10 minutes at the eyeball, against the 6h of shard pages
// (CACHE_MAX_AGE). Section landings and topic hubs change on every publish,
// and the corpus purges the CDN key it wrote — only this header can hold a
// stale landing in a browser.
export const CORPUS_PAGE_CACHE_CONTROL = 'public, max-age=600';
// A section page that does not exist (R2 miss): a real 404 with a SHORT
// negative TTL — not the 2h of NOT_FOUND_CACHE_CONTROL — because a page that
// 404s now is typically one the corpus is about to publish.
export const CORPUS_NOT_FOUND_CACHE_CONTROL = 'public, max-age=60, s-maxage=60';
// The R2 subrequest itself: 5 min for content (the publisher purges the
// cdn key on every write), 30 s for a miss, never for an uncacheable error.
const CORPUS_EDGE_FETCH_CF = publicOriginCacheOptions(300, 30);
// Path segments a corpus page may have below its section prefix: lowercase
// slug words, at most four levels (article, hub, archive, page-N). Anything
// else cannot have been written by the publisher and is answered 404 without
// a subrequest.
const CORPUS_SEGMENT_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CORPUS_MAX_SEGMENTS = 4;
const CORPUS_MAX_PATH_LENGTH = 512;
const CORPUS_COMMIT_RE = /^[0-9a-f]{7,40}$/;
const CORPUS_RELEASE_BASE_PREFIX = 'edge/sections/_releases/';
const CORPUS_RELEASE_BASE_RE = /^edge\/sections\/_releases\/[0-9a-f]{7,40}\/$/;
const CORPUS_RELEASE_SHA256_RE = /^[0-9a-f]{64}$/;

/**
 * The canonical directory form of a corpus section path, or null when the path
 * cannot be a published page. `/x` and `/x.html` and `/x/index.html` all name
 * `/x/` (the form canonicals, sitemaps and hreflang use), mirroring how GitHub
 * Pages resolves the shard prefixes that matchSection serves.
 */
export function corpusSectionCanonicalDir(pathname, route) {
  let dir = pathname;
  if (dir.endsWith('/index.html')) dir = dir.slice(0, -'index.html'.length);
  else if (dir.endsWith('.html')) dir = `${dir.slice(0, -'.html'.length)}/`;
  else if (!dir.endsWith('/')) dir = `${dir}/`;
  if (dir.length > CORPUS_MAX_PATH_LENGTH) return null;
  if (dir !== `${route.prefix}/` && !dir.startsWith(`${route.prefix}/`)) return null;
  const rest = dir.slice(route.prefix.length + 1, -1);
  if (rest === '') return dir;
  const segments = rest.split('/');
  if (segments.length > CORPUS_MAX_SEGMENTS) return null;
  return segments.every((seg) => CORPUS_SEGMENT_RE.test(seg)) ? dir : null;
}

/** R2 key of the page served at a canonical directory path. */
export function corpusSectionCdnKey(canonicalDir) {
  return `${CORPUS_SECTIONS_EDGE_PREFIX}${canonicalDir}index.html`;
}

// A site path a registry redirect may point at: same-origin, absolute,
// slash-terminated — the site root `/` included. No scheme, no `//host`, no
// backslash or whitespace: a registry entry must never be able to turn this
// Worker into an open redirect.
const CORPUS_REDIRECT_TARGET_RE = /^\/(?:(?!\/)[^\s\\?#]*\/)?$/;

/**
 * True when following the registry redirects can come back to a path already
 * visited (`a → b → a`, also across sections): served as-is that is a
 * permanent 301 loop on live URLs, so the whole registry is refused instead.
 */
function hasRedirectCycle(sections) {
  const next = new Map();
  for (const entry of Object.values(sections)) {
    for (const [from, to] of entry.redirects) next.set(from, to);
  }
  for (const start of next.keys()) {
    const seen = new Set([start]);
    let cur = next.get(start);
    while (cur !== undefined && next.has(cur)) {
      if (seen.has(cur)) return true;
      seen.add(cur);
      cur = next.get(cur);
    }
  }
  return false;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validate and normalise the D20 versioned release pointer. The file names
 * are only looked up from the closed sitemap route table below; the manifest
 * can therefore carry additional attestations without giving the Worker a
 * second path-building surface.
 */
export function parseCorpusSectionRelease(raw) {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.commit !== 'string' || !CORPUS_COMMIT_RE.test(raw.commit)) return null;
  const expectedBase = `${CORPUS_RELEASE_BASE_PREFIX}${raw.commit}/`;
  if (
    typeof raw.base !== 'string' ||
    raw.base !== expectedBase ||
    !raw.base.startsWith(CORPUS_RELEASE_BASE_PREFIX) ||
    raw.base.includes('..') ||
    !CORPUS_RELEASE_BASE_RE.test(raw.base)
  ) {
    return null;
  }
  if (!isPlainObject(raw.files)) return null;

  const files = Object.create(null);
  for (const [name, metadata] of Object.entries(raw.files)) {
    if (
      !isPlainObject(metadata) ||
      typeof metadata.sha256 !== 'string' ||
      !CORPUS_RELEASE_SHA256_RE.test(metadata.sha256) ||
      !Number.isSafeInteger(metadata.bytes) ||
      metadata.bytes < 0
    ) {
      return null;
    }
    files[name] = Object.freeze({ sha256: metadata.sha256, bytes: metadata.bytes });
  }

  return Object.freeze({
    commit: raw.commit,
    base: raw.base,
    files: Object.freeze(files),
  });
}

/**
 * Validate and normalise `edge/sections/registry.json`. Returns the frozen
 * registry, or null when ANYTHING in it is off — a half-trusted registry is
 * worse than none, because "none" is the fail-closed state.
 *
 * Contract (schema 1), written by the corpus publisher:
 *
 *   {
 *     "schema": 1,
 *     "commit": "<corpus commit sha, 7-40 hex>",
 *     "release": {
 *       "commit": "<release sha, 7-40 hex>",
 *       "base": "edge/sections/_releases/<release sha>/",
 *       "files": { "sitemap-cantons.xml": { "sha256": "<64 hex>", "bytes": 123 } }
 *     },
 *     "sections": {
 *       "canton-ti": {
 *         "status": "live" | "draft" | "retired",
 *         "redirects": { "/articoli-<it>/vecchio/": "/articoli-<it>/nuovo/" },   // optional
 *         "gone": ["/articoli-<it>/ritirato/"]                                  // optional
 *       }
 *     }
 *   }
 *
 * Section ids must be known canton sections (CORPUS_CANTON_SECTION_SLUGS); a
 * section absent from the map behaves like `draft`. Redirect sources and gone
 * paths must be canonical directory paths INSIDE that section; redirect
 * targets any same-origin slash-terminated path.
 */
export function parseCorpusSectionRegistry(raw) {
  if (!isPlainObject(raw) || raw.schema !== 1) return null;
  if (typeof raw.commit !== 'string' || !CORPUS_COMMIT_RE.test(raw.commit)) return null;
  if (!isPlainObject(raw.sections)) return null;
  // `release` is optional for backwards compatibility with the HTML section
  // contract. Sitemaps require a valid release below; an invalid explicit
  // pointer rejects this refresh so loadCorpusSectionRegistry can retain the
  // last-known-good registry, including its release.
  const release = raw.release === undefined ? null : parseCorpusSectionRelease(raw.release);
  if (raw.release !== undefined && !release) return null;
  const sections = {};
  for (const [id, entry] of Object.entries(raw.sections)) {
    if (!Object.prototype.hasOwnProperty.call(CORPUS_CANTON_SECTION_SLUGS, id)) return null;
    if (!isPlainObject(entry) || !CORPUS_SECTION_STATUSES.includes(entry.status)) return null;
    const insideSection = (p) => {
      if (typeof p !== 'string') return false;
      const route = matchCorpusSection(p);
      return Boolean(route && route.section === id && corpusSectionCanonicalDir(p, route) === p);
    };
    const redirects = new Map();
    if (entry.redirects !== undefined) {
      if (!isPlainObject(entry.redirects)) return null;
      for (const [from, to] of Object.entries(entry.redirects)) {
        if (!insideSection(from)) return null;
        if (typeof to !== 'string' || to.length > CORPUS_MAX_PATH_LENGTH || !CORPUS_REDIRECT_TARGET_RE.test(to)) return null;
        if (to === from) return null;
        redirects.set(from, to);
      }
    }
    const gone = new Set();
    if (entry.gone !== undefined) {
      if (!Array.isArray(entry.gone)) return null;
      for (const p of entry.gone) {
        if (!insideSection(p) || redirects.has(p)) return null;
        gone.add(p);
      }
    }
    sections[id] = Object.freeze({ status: entry.status, redirects, gone });
  }
  if (hasRedirectCycle(sections)) return null;
  return Object.freeze({ commit: raw.commit, sections: Object.freeze(sections), release });
}

// Isolate-global memo. `value` is the last-known-good registry: it survives a
// failed or invalid refresh for as long as the isolate lives, so a transient
// R2 error or a bad publish never turns live sections back into 404s.
const corpusRegistryMemo = {
  value: null,
  checkedAt: 0,
  nextAttemptAt: 0,
  refreshSequence: 0,
  publishedRefreshSequence: 0,
};

/** Test seam: forget the memoised registry (each test starts from a cold isolate). */
export function __resetCorpusRegistryForTests() {
  corpusRegistryMemo.value = null;
  corpusRegistryMemo.checkedAt = 0;
  corpusRegistryMemo.nextAttemptAt = 0;
  corpusRegistryMemo.refreshSequence += 1;
  corpusRegistryMemo.publishedRefreshSequence = corpusRegistryMemo.refreshSequence;
}

async function fetchCorpusRegistry() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CORPUS_EDGE_FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(new URL(CORPUS_SECTIONS_REGISTRY_KEY, CDN_BASE).toString(), {
      signal: controller.signal,
      cf: publicOriginCacheOptions(CORPUS_REGISTRY_CDN_TTL),
    });
    if (!resp.ok) return null;
    return parseCorpusSectionRegistry(await resp.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The registry this isolate should act on: fresh within CORPUS_REGISTRY_TTL_MS,
 * otherwise refreshed in the current request context, falling back to the
 * last-known-good copy — or null if there has never been a valid one, which is
 * the fail-closed answer. The CDN-side cache on the registry fetch absorbs
 * concurrent reads; a request must not await a Promise created by another
 * request context because Cloudflare may cancel that creator.
 */
export async function loadCorpusSectionRegistry(now = Date.now()) {
  const memo = corpusRegistryMemo;
  if (memo.value && now - memo.checkedAt < CORPUS_REGISTRY_TTL_MS) return memo.value;
  if (now < memo.nextAttemptAt) return memo.value;
  const refreshSequence = ++memo.refreshSequence;
  const fresh = await fetchCorpusRegistry();
  // Only successful publications advance this sequence: a newer failed
  // attempt must not prevent an older in-flight valid registry from seeding
  // an otherwise empty memo.
  if (fresh && refreshSequence > memo.publishedRefreshSequence) {
    memo.publishedRefreshSequence = refreshSequence;
    memo.value = fresh;
    memo.checkedAt = now;
    memo.nextAttemptAt = 0;
  } else if (!fresh && refreshSequence === memo.refreshSequence) {
    memo.nextAttemptAt = now + CORPUS_REGISTRY_RETRY_MS;
  }
  return memo.value ?? fresh;
}

// 404 copy for a missing page inside a LIVE section. Same deliberately tiny,
// asset-free shape as GONE_COPY: one status, one robots meta, one live link.
const CORPUS_NOT_FOUND_COPY = {
  it: { title: 'Pagina non trovata', lede: 'Questa pagina non esiste o non è più disponibile.', cta: 'Vai agli articoli della sezione' },
  en: { title: 'Page not found', lede: 'This page does not exist or is no longer available.', cta: 'Browse this section' },
  de: { title: 'Seite nicht gefunden', lede: 'Diese Seite existiert nicht oder ist nicht mehr verfügbar.', cta: 'Zu den Artikeln dieses Bereichs' },
  fr: { title: 'Page introuvable', lede: "Cette page n'existe pas ou n'est plus disponible.", cta: 'Voir les articles de la rubrique' },
};

function corpusStatusPage(route, copy) {
  return `<!doctype html>
<html lang="${route.locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${copy.title} — Frontaliere Ticino</title>
</head>
<body>
<main>
<h1>${copy.title}</h1>
<p>${copy.lede}</p>
<p><a href="${route.prefix}/">${copy.cta}</a></p>
</main>
</body>
</html>
`;
}

function corpusResponse(request, body, init) {
  return new Response(request.method === 'HEAD' ? null : body, init);
}

function corpusNotFound(request, route) {
  return corpusResponse(request, corpusStatusPage(route, CORPUS_NOT_FOUND_COPY[route.locale]), {
    status: 404,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': CORPUS_NOT_FOUND_CACHE_CONTROL,
      'X-Robots-Tag': 'noindex',
    },
  });
}

function corpusGone(request, route) {
  return corpusResponse(request, corpusStatusPage(route, GONE_COPY[route.locale]), {
    status: 410,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': NOT_FOUND_CACHE_CONTROL,
      'X-Robots-Tag': 'noindex',
    },
  });
}

function corpusMoved(url, target) {
  return new Response(null, {
    status: 301,
    headers: { Location: target + url.search + url.hash, 'Cache-Control': RETIRED_MOVED_CACHE_CONTROL },
  });
}

/**
 * Serve a canton article section page from R2, or return null to let the
 * request continue exactly as before this branch existed (fail-closed: no
 * registry, section absent or `draft`, or a method other than GET/HEAD).
 *
 * live    → registry redirect (301) / gone (410) first, then the canonical
 *           directory form (301 from `/x`, `/x.html`, `/x/index.html`), then
 *           the R2 object: 200, a verified same-article alias (301), or a real
 *           404 + noindex with a short TTL.
 * retired → registry redirect if one is declared, 410 Gone otherwise.
 */
export async function serveCorpusSection(request, url, ctx) {
  const route = matchCorpusSection(url.pathname);
  if (!route) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;

  const registry = await loadCorpusSectionRegistry();
  const entry = registry?.sections[route.section];
  if (!entry || entry.status === 'draft') return null;

  const dir = corpusSectionCanonicalDir(url.pathname, route);
  if (dir) {
    const redirect = entry.redirects.get(dir);
    if (redirect) return corpusMoved(url, redirect);
    if (entry.gone.has(dir)) return corpusGone(request, route);
  }
  if (entry.status === 'retired') return corpusGone(request, route);
  if (!dir) return corpusNotFound(request, route);
  if (dir !== url.pathname) return corpusMoved(url, dir);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ORIGIN_TIMEOUT_MS);
  let resp;
  try {
    resp = await fetch(new URL(corpusSectionCdnKey(dir), CDN_BASE).toString(), {
      signal: controller.signal,
      cf: CORPUS_EDGE_FETCH_CF,
    });
  } catch {
    resp = null;
  } finally {
    clearTimeout(timer);
  }

  // Only 404/410 establish absence in a namespace already owned by the corpus.
  if (!resp || (!resp.ok && resp.status !== 404 && resp.status !== 410)) {
    // Stale-if-error, same contract as serveShard: the last-good apex-keyed
    // copy beats an error page for a crawler or a reader.
    if (request.method === 'GET') {
      const stale = await serveStaleOnError(url, resp ? `corpus-${resp.status}` : 'corpus-timeout');
      if (stale) return stale;
    }
    if (request.method !== 'GET') logEdgeFailure(resp ? `corpus-${resp.status}` : 'corpus-timeout', url);
    return new Response('Section origin unavailable', {
      status: 503,
      headers: { 'Retry-After': '30', 'Cache-Control': 'no-store' },
    });
  }
  if (!resp.ok) {
    const alias = await recoverArticleAlias(url, entry);
    return alias || corpusNotFound(request, route);
  }

  const body = await resp.arrayBuffer();
  const headers = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': CORPUS_PAGE_CACHE_CONTROL,
  };
  // Apex-keyed copy for stale-if-error and the over-cap fail-open path,
  // exactly as serveShard stores one (explicit buffer, never a tee).
  storeLastGoodCopy(request, url, ctx, body, headers);
  return corpusResponse(request, body, { status: 200, headers });
}

// The collection workflow is the sole writer of this prefix. The manifest is
// committed after the content-addressed HTML, so a failed run leaves the last
// complete version available. Pages rebuilt by the full deploy stay as fallback.
export const BORDER_WAIT_EDGE_PREFIX = '/edge/border-wait';
export const BORDER_WAIT_EDGE_MANIFEST = `${BORDER_WAIT_EDGE_PREFIX}/current.json`;
const BORDER_WAIT_MANIFEST_CACHE_SECONDS = 30;
// Same value as functions/src/borderWaitQuality.js, kept equal by a test. This
// file must not import from functions/: the publish, purge and validation jobs
// load it from partial checkouts without that directory.
const BORDER_READING_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const BORDER_WAIT_EDGE_SECTION_ROOTS = Object.entries(BORDER_WAIT_TODAY_BY_CURRENT_SECTION_BASE);
const BORDER_WAIT_EDGE_SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const BORDER_WAIT_SHA256 = /^[a-f0-9]{64}$/;

/** The manifest subsequently limits this grammar to the exact emitted canonicals. */
export function isBorderWaitEdgeCandidate(pathname) {
  if (!pathname.endsWith('/')) return false;
  for (const [base, today] of BORDER_WAIT_EDGE_SECTION_ROOTS) {
    const root = `/${base}/`;
    if (!pathname.startsWith(root)) continue;
    const rest = pathname.slice(root.length, -1);
    if (!rest) return true;
    const [segment, suffix, ...extra] = rest.split('/');
    return BORDER_WAIT_EDGE_SEGMENT.test(segment) && !extra.length && (suffix === undefined || suffix === today);
  }
  return false;
}

export function borderWaitEdgeObjectPath(sha256) {
  if (!BORDER_WAIT_SHA256.test(sha256)) throw new Error('Invalid border-wait HTML checksum');
  return `${BORDER_WAIT_EDGE_PREFIX}/objects/${sha256}.html`;
}

export async function serveBorderWaitEdge(request, url, { fetchImpl = fetch, now = Date.now() } = {}) {
  if (!['GET', 'HEAD'].includes(request.method) || !isBorderWaitEdgeCandidate(url.pathname)) return null;
  const signal = AbortSignal.timeout(EDGE_PUSHED_FETCH_TIMEOUT_MS);
  try {
    const manifestResponse = await fetchImpl(new URL(BORDER_WAIT_EDGE_MANIFEST, CDN_BASE).href, {
      signal,
      cf: publicOriginCacheOptions(BORDER_WAIT_MANIFEST_CACHE_SECONDS),
    });
    if (!manifestResponse.ok) return null;
    const manifest = await manifestResponse.json();
    const observedAt = Date.parse(manifest?.snapshotAt);
    if (manifest?.schemaVersion !== 1 || !/^[a-f0-9]{40}$/.test(manifest.commit)
      || !Number.isFinite(observedAt) || observedAt > now || now - observedAt >= BORDER_READING_MAX_AGE_MS
      || !manifest.pages || !Object.hasOwn(manifest.pages, url.pathname)) return null;
    const sha256 = manifest.pages[url.pathname];
    const html = await fetchImpl(new URL(borderWaitEdgeObjectPath(sha256), CDN_BASE).href, {
      method: request.method,
      signal,
      cf: publicOriginCacheOptions(86_400),
    });
    if (!html.ok || !/^text\/html(?:\s*;|$)/i.test(html.headers.get('content-type') ?? '')) return null;
    const secondsLeft = Math.floor((observedAt + BORDER_READING_MAX_AGE_MS - now) / 1000);
    return new Response(html.body, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': `public, max-age=${Math.min(secondsLeft, BORDER_WAIT_MANIFEST_CACHE_SECONDS)}`,
        'X-Frontaliere-Traffic-Commit': manifest.commit,
        'X-Frontaliere-Traffic-Snapshot': manifest.snapshotAt,
      },
    });
  } catch {
    return null;
  }
}

// ── VIDEO SECTION (/video/, /video/<slug>/) ─────────────────────────────────
// Watch pages and index rendered by scripts/publish-video-pages.mjs and PUT to
// R2 under `edge/video/`. The whole prefix belongs to this branch: there is no
// origin copy behind it, so a missing object is a 404 and never another page.
export const VIDEO_SECTION_PREFIX = '/video';

/** R2 key of the video page served at a canonical directory path. */
export function videoSectionCdnKey(canonicalDir) {
  return `/edge${canonicalDir}index.html`;
}

const VIDEO_NOT_FOUND_COPY = {
  title: 'Pagina non trovata',
  lede: 'Questo video non esiste o non è più disponibile.',
  cta: 'Vai ai video',
};

export async function serveVideoSection(request, url, ctx) {
  const prefix = VIDEO_SECTION_PREFIX;
  if (url.pathname !== prefix && url.pathname !== `${prefix}.html` && !url.pathname.startsWith(`${prefix}/`)) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' } });
  }

  // Index and one page per video, nothing deeper.
  const canonical = corpusSectionCanonicalDir(url.pathname, { prefix });
  const dir = canonical && canonical.split('/').length <= 4 ? canonical : null;
  if (dir && dir !== url.pathname) return corpusMoved(url, dir);
  // A missing index must not link to itself.
  const route = { locale: 'it', prefix: dir === `${prefix}/` ? '' : prefix };
  const copy = route.prefix ? VIDEO_NOT_FOUND_COPY : { ...VIDEO_NOT_FOUND_COPY, cta: 'Torna alla home' };
  const notFound = () => corpusResponse(request, corpusStatusPage(route, copy), {
    status: 404,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': CORPUS_NOT_FOUND_CACHE_CONTROL,
      'X-Robots-Tag': 'noindex',
    },
  });
  if (!dir) return notFound();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ORIGIN_TIMEOUT_MS);
  let resp;
  try {
    resp = await fetch(new URL(videoSectionCdnKey(dir), CDN_BASE).toString(), {
      signal: controller.signal,
      cf: CORPUS_EDGE_FETCH_CF,
    });
  } catch {
    resp = null;
  } finally {
    clearTimeout(timer);
  }

  if (resp?.status === 404 || resp?.status === 410) return notFound();
  if (!resp || !resp.ok) {
    const reason = resp ? `video-${resp.status}` : 'video-timeout';
    if (request.method === 'GET') {
      const stale = await serveStaleOnError(url, reason);
      if (stale) return stale;
    } else {
      logEdgeFailure(reason, url);
    }
    return new Response('Video origin unavailable', {
      status: 503,
      headers: { 'Retry-After': '30', 'Cache-Control': 'no-store' },
    });
  }

  const body = await resp.arrayBuffer();
  const headers = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': CORPUS_PAGE_CACHE_CONTROL,
  };
  storeLastGoodCopy(request, url, ctx, body, headers);
  return corpusResponse(request, body, { status: 200, headers });
}

// The last-good copy lives under a synthetic path, never under the public URL.
// On the apex passthrough the origin fetch IS the public URL and goes through
// the same edge cache: a copy stored there answered that fetch as a 200 and was
// stored again for 24h more, so any page with daily traffic froze (2026-12-23:
// Italian pages still served the build of 12-17). The synthetic path is never
// served.
const LAST_GOOD_PATH_PREFIX = '/__last-good';

function lastGoodCacheKey(url) {
  const keyUrl = documentOriginUrl(url);
  keyUrl.pathname = `${LAST_GOOD_PATH_PREFIX}${keyUrl.pathname}`;
  return new Request(keyUrl.toString(), { method: 'GET' });
}

// Last-good copy read by serveStaleOnError. Always an explicit
// buffer, never a tee (#1791); query-string URLs are not canonical.
function storeLastGoodCopy(request, url, ctx, body, headers) {
  if (!ctx || request.method !== 'GET' || url.search) return;
  const cacheHeaders = new Headers(headers);
  cacheHeaders.set('Cache-Control', `public, max-age=300, s-maxage=${FAIL_OPEN_CACHE_TTL}`);
  try {
    ctx.waitUntil(
      caches.default
        .put(lastGoodCacheKey(url), new Response(body, { status: 200, headers: cacheHeaders }))
        .catch(() => {}),
    );
  } catch {
    // Best-effort failover warmup — never fail the live response.
  }
}

// Per-section sitemaps and their index, published by the corpus to R2 next to
// the pages. EDGE_PUSHED_FILES is exact-path by design; these follow ONE rule,
// validated against the closed set, so a new canton needs no entry here:
//
//   /sitemap-cantons.xml               → release.base + sitemap-cantons.xml
//   /sitemap-articles-<canton-id>.xml  → release.base + sitemap-articles-<canton-id>.xml
//
// A per-section sitemap is served only while that section is `live` (same
// fail-closed rule as its pages). Not published yet → a plain 404 with a short
// TTL, which is what these URLs answered before (Pages 404) and what a
// robots.txt-declared sitemap may answer without any Search Console error: GSC
// only reports sitemaps that were SUBMITTED, and an empty <sitemapindex>
// would instead violate the schema (a sitemapindex needs ≥1 <sitemap>).
export const CORPUS_SITEMAP_INDEX_PATH = '/sitemap-cantons.xml';
const CORPUS_SECTION_SITEMAP_RE = /^\/sitemap-articles-(canton-[a-z]+)\.xml$/;

/** `{ name, section }` for a corpus sitemap path, or null for any other path. */
export function corpusEdgeFileForPath(pathname) {
  if (pathname === CORPUS_SITEMAP_INDEX_PATH) {
    return { name: 'sitemap-cantons.xml', section: null };
  }
  const m = CORPUS_SECTION_SITEMAP_RE.exec(pathname);
  if (m && Object.prototype.hasOwnProperty.call(CORPUS_CANTON_SECTION_SLUGS, m[1])) {
    return { name: `sitemap-articles-${m[1]}.xml`, section: m[1] };
  }
  return null;
}

function corpusReleaseCdnKey(registry, name) {
  const release = registry?.release;
  if (!release || !Object.prototype.hasOwnProperty.call(release.files, name)) return null;
  return `/${release.base}${name}`;
}

function corpusSitemapNotFound(request) {
  return corpusResponse(request, 'Not found\n', {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': CORPUS_NOT_FOUND_CACHE_CONTROL,
      'X-Robots-Tag': 'noindex',
    },
  });
}

/** Serve a corpus sitemap from R2; null for every other path or method. */
export async function serveCorpusEdgeFile(request, url, ctx) {
  const file = corpusEdgeFileForPath(url.pathname);
  if (!file) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const registry = await loadCorpusSectionRegistry();
  if (!registry) return corpusSitemapNotFound(request);
  if (file.section) {
    if (registry?.sections[file.section]?.status !== 'live') return corpusSitemapNotFound(request);
  }
  const cdnKey = corpusReleaseCdnKey(registry, file.name);
  if (!cdnKey) return corpusSitemapNotFound(request);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CORPUS_EDGE_FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(new URL(cdnKey, CDN_BASE).toString(), {
      signal: controller.signal,
      cf: CORPUS_RELEASE_EDGE_FETCH_CF,
    });
    if (!resp.ok && resp.status !== 404 && resp.status !== 410) throw new Error(`edge ${resp.status}`);
    if (!resp.ok) return corpusSitemapNotFound(request);
    const body = await resp.arrayBuffer();
    const headers = {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': CORPUS_RELEASE_CACHE_CONTROL,
    };
    storeLastGoodCopy(request, url, ctx, body, headers);
    return corpusResponse(request, body, { status: 200, headers });
  } catch {
    if (request.method === 'GET') {
      const stale = await serveStaleOnError(url, 'corpus-sitemap');
      if (stale) return stale;
    } else {
      logEdgeFailure('corpus-sitemap', url);
    }
    return new Response('Sitemap origin unavailable', {
      status: 503,
      headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' },
    });
  } finally {
    clearTimeout(timer);
  }
}


// Returns a within-locale 301 Response when the requested path is a company-hub
// orphaned only by a wrong-locale company prefix (e.g. the IT `azienda-` prefix
// kept on an /fr `trouver-emploi-*` route), otherwise null. The fix swaps ONLY
// the company prefix to the request locale's canonical one
// (COMPANY_PREFIX_BY_LOCALE) and leaves the rest of the path byte-identical, so
// the 301 stays strictly within-locale (never crosses to IT) and lands on the
// real 200 hub. Purely synchronous (no map/subrequest): the prefix↔locale
// mapping is deterministic. The caller runs this ONLY after the canton-drift map
// miss, so a real job-detail slug (which lives in /job-canon) is never hijacked.
function recoverCrossLocaleCompanyPrefix(url, locale) {
  const correct = COMPANY_PREFIX_BY_LOCALE[locale];
  if (!correct) return null;
  const m = url.pathname.match(COMPANY_HUB_RE);
  if (!m) return null;
  const [, routePrefix, lastSeg] = m;
  const pm = lastSeg.match(COMPANY_PREFIX_RE);
  if (!pm) return null; // last segment is not a company-prefixed hub → leave alone
  const rest = pm[1];
  // Already canonical for this locale → nothing to fix (loop guard).
  if (lastSeg === `${correct}-${rest}`) return null;
  const canonical = `${routePrefix}/${correct}-${rest}/`;
  const location = canonical + url.search + url.hash;
  return new Response(null, {
    status: 301,
    headers: { Location: location, 'Cache-Control': JOB_NOT_FOUND_CACHE_CONTROL },
  });
}

// Returns a 301 Response to the canton section root when the requested path is a
// company-hub 404 whose locale prefix is ALREADY correct (recoverCrossLocaleCompanyPrefix
// above found nothing to swap) but the hub itself is gone — a genuinely pruned
// company, not a locale mismatch (#3015 follow-up of #3001). The section root is
// the same fallback public/404.html's JS already uses for this exact case;
// guarded by redirectTargetIsLive (see its doc comment above MAP_FETCH_TIMEOUT_MS)
// because the canton segment is free-form and unverified until now. Runs ONLY
// after the map miss and the cross-locale-prefix miss, so a real job slug or a
// fixable wrong-prefix hub is never hijacked.
async function recoverPrunedCompanyHub(url, locale, origin) {
  // Italian hubs (`/cerca-lavoro-<canton>/azienda-<slug>/`, no locale prefix)
  // are recovered here too, with the SAME already-canonical-prefix rule. They
  // are deliberately NOT part of recoverCrossLocaleCompanyPrefix: a prefix
  // swap is only deterministic when the foreign prefix cannot start a real job
  // slug, and Italian job slugs may legitimately begin with `company-`,
  // `unternehmen-` or `entreprise-`.
  const correct = locale === 'it' ? 'azienda' : COMPANY_PREFIX_BY_LOCALE[locale];
  if (!correct) return null;
  const m = url.pathname.match(locale === 'it' ? COMPANY_HUB_IT_RE : COMPANY_HUB_RE);
  if (!m) return null;
  const [, routePrefix, lastSeg] = m;
  const pm = lastSeg.match(COMPANY_PREFIX_RE);
  if (!pm) return null; // last segment is not a company-prefixed hub → leave alone
  // Only the already-canonical-prefix case; a wrong prefix is handled (as a
  // deterministic same-resource swap, not a guess) by recoverCrossLocaleCompanyPrefix above.
  if (lastSeg !== `${correct}-${pm[1]}`) return null;
  const sectionRoot = `${routePrefix}/`;
  if (!(await cantonRootIsLive(sectionRoot, origin))) return null; // unverified → soft 404
  const location = sectionRoot + url.search + url.hash;
  return new Response(null, {
    status: 301,
    headers: { Location: location, 'Cache-Control': JOB_NOT_FOUND_CACHE_CONTROL },
  });
}

// Returns a 301 Response to the canton section root when the requested path is a
// legacy listing-pagination URL (`/<section>-<canton>/<filter>/page-<N>/` — see
// LEGACY_PAGINATION_RE), otherwise null. Synchronous (no map/subrequest): the
// target is a deterministic prefix of the requested path. Locale-agnostic — the
// regex captures the full locale-routed prefix and the 301 stays within it.
function recoverLegacyPagination(url) {
  const m = url.pathname.match(LEGACY_PAGINATION_RE);
  if (!m) return null;
  const sectionRoot = `${m[1]}/`;
  // Loop guard (unreachable: the matched path always has extra segments).
  if (url.pathname.replace(/\/+$/, '') + '/' === sectionRoot) return null;
  const location = sectionRoot + url.search + url.hash;
  return new Response(null, {
    status: 301,
    headers: { Location: location, 'Cache-Control': NOT_FOUND_CACHE_CONTROL },
  });
}

// Italian per-station pages are generated below /{fuel}/{italy}/{city}/, while
// the shared Worker recovery chain historically only saw Swiss-shaped station
// paths. A city daily page is the only identity-safe target for a retired
// station leaf: the station slug alone cannot prove that a similarly named
// current station is the same location. The resolver also accepts legacy fuel
// section names and returns null for unknown route shapes. Verify the derived
// city page before issuing a permanent redirect so a stale sitemap entry never
// becomes a 301 into another 404.
async function recoverFuelStationAlias(url, origin) {
  const station = resolveFuelStation(url.pathname);
  if (!station) return null;
  if (!(await redirectTargetIsLive(station.canonicalPath, origin))) return null;
  const location = station.canonicalPath + url.search + url.hash;
  return new Response(null, {
    status: 301,
    headers: { Location: location, 'Cache-Control': NOT_FOUND_CACHE_CONTROL },
  });
}

function isActiveJobAtCantonRoot(entry, locale, sectionRoot) {
  return isPlainObject(entry.activeCantonRoots)
    && Object.hasOwn(entry.activeCantonRoots, locale)
    && entry.activeCantonRoots[locale] === sectionRoot;
}

// Whether `slug` is a job the registry has ever tracked: the /job-canon shard is
// built from the all-known-job-slugs registry (an accumulator keeping every slug,
// including pruned/expired vacancies). Same URL and cache options as
// recoverCantonDriftOrphan, so on the 404 chain this is an edge-cache hit.
// 'unknown' = the shard is absent or has no row for the slug; 'unavailable' =
// the registry could not be read, which must not be mistaken for absence.
async function jobCanonSlugState(slug, buildId, probe, requestMap, locale, sectionRoot) {
  if (!isValidJobCanonBuildId(buildId)) return 'unknown';
  const mapResult = await fetchJobCanonMapForRequest(slug, buildId, requestMap);
  if (mapResult.kind === 'missing') return 'unknown';
  if (mapResult.kind === 'unavailable' || !isPlainObject(mapResult.map)) {
    if (probe) Object.assign(probe, mapResult.failure ?? { cause: 'invalid-shape' });
    return 'unavailable';
  }
  const entry = Object.hasOwn(mapResult.map, slug) ? mapResult.map[slug] : null;
  if (!isPlainObject(entry)) return 'unknown';
  if (isActiveJobAtCantonRoot(entry, locale, sectionRoot)) return 'active';
  // Scoped entries authorize only their exact canton roots. Other entries
  // retain the historical registry-wide fallback.
  if (Object.hasOwn(entry, 'cantonRootRedirects')) {
    const roots = entry.cantonRootRedirects;
    if (!isPlainObject(roots) || !Object.hasOwn(roots, locale) || roots[locale] !== sectionRoot
      || Object.entries(roots).some(([key, root]) => {
        const route = typeof root === 'string' && matchSection(root);
        return !route || route.locale !== key || route.section === 'svizzera' || route.prefix + '/' !== root
          || !JOB_DETAIL_RE.test(root + slug);
      })) return 'unknown';
  }
  if (!Object.hasOwn(entry, 'cantonRootRedirects')
    && (Object.hasOwn(entry, 'exactVacancyRedirects') || Object.hasOwn(entry, 'activeCantonRoots'))
    && !['it', 'en', 'de', 'fr', 'alias'].some((key) => Object.hasOwn(entry, key))) return 'unknown';
  return 'known';
}

// For a job-detail 404, redirect to the live canton section root. A current
// route positively attested by the inventory gets a temporary 302 while its
// page is missing. Historical entries keep the permanent #3015 redirect.
//
// An UNKNOWN slug (never tracked: a typo, an invented URL, a scanner probe) no
// longer gets this redirect: a 301 from any invented job URL to a listing is a
// soft 404 for Google. It falls through to a real 404 with the localized page
// (renderNotFoundPage). Guarded by redirectTargetIsLive because the canton
// segment is free-form. Runs LAST in the 404 chain — JOB_DETAIL_RE also matches
// company-hub shaped slugs, handled (more specifically) above.
async function recoverMissingJobToCantonRoot(url, origin, buildId, requestMap = null) {
  const m = url.pathname.match(JOB_DETAIL_RE);
  // Numeric-suffix aliases require a registry-confirmed vacancy above; an
  // unknown slug must not turn into a guessed directory/board redirect.
  if (!m || m[2] || !isValidJobCanonBuildId(buildId)) return null;
  const sectionRoot =
    url.pathname.replace(/\/+$/, '').split('/').slice(0, -1).join('/') + '/'; // mirrors public/404.html's sectionRoot
  // Loop guard (unreachable: JOB_DETAIL_RE always leaves a trailing slug segment
  // beyond the section root), kept for parity with the sibling recoveries.
  if (url.pathname.replace(/\/+$/, '') + '/' === sectionRoot) return null;
  const probe = {};
  const slugState = await jobCanonSlugState(lowerSegment(m[1]), buildId, probe, requestMap, matchSection(url.pathname)?.locale, sectionRoot);
  if (slugState === 'unavailable') return aliasVerificationUnavailable(url, 'expired-job-slug', probe);
  if (slugState !== 'known' && slugState !== 'active') return null; // unknown slug → real 404, not a soft one
  if (!(await cantonRootIsLive(sectionRoot, origin))) return null; // unverified → 404
  const location = sectionRoot + url.search + url.hash;
  return new Response(null, {
    status: slugState === 'active' ? 302 : 301,
    headers: { Location: location, 'Cache-Control': JOB_NOT_FOUND_CACHE_CONTROL },
  });
}

// Apex paths worth a last-good copy: pages and XML feeds/sitemaps. Assets and
// the small version files stay streaming passthroughs.
const APEX_STALE_PATH_RE = /(?:\/|\.html|\.xml)$/u;

// Per-attempt upstream timeout + one retry. A healthy shard origin answers in
// ~0.1-0.2s, so 6s is generous for a slow-but-ok fetch yet fails a hung
// connection fast; 6s×2=12s stays comfortably under Cloudflare's gateway
// timeout so our graceful 503 path can run. Measured (2026-06-11): origin
// fetches succeed first-try (~zero retries — Worker subrequests/day ≈
// cache-miss invocations/day), so this is a safety net, not a hot path.
const ORIGIN_TIMEOUT_MS = 6000;
const ORIGIN_RETRIES = 1; // total attempts = ORIGIN_RETRIES + 1

// Single upstream attempt bounded by an AbortController timeout. `cfOpts`
// carries the cf-native caching directives for shard fetches (tiered edge
// cache keyed on the upstream origin-{loc} URL — unique per locale+path, so
// locales can never collide). NOTE: do not add `cf.cacheKey` — custom cache
// keys are Enterprise-only and would be silently ignored or rejected.
// A document route: a directory URL (the site's canonical trailing slash) or
// an .html file. Every other path (PDFs, feeds, images) keeps its Range.
const DOCUMENT_PATH_RE = /(?:\/|\.html)$/u;

export function isDocumentPath(pathname) {
  return DOCUMENT_PATH_RE.test(String(pathname || ''));
}

// Query parameters read only in the browser: campaign tags, ad click ids, the
// autologin and attribution fields of our email links, the job board search.
// GitHub Pages ignores the query but the edge cache keys on it, so every email
// link was a MISS of its own. A closed list on purpose: `?v=`, `?dwcheck=` and
// any unknown key still read the origin, and the freshness probes rely on that.
const CLIENT_ONLY_QUERY_KEY_RE =
  /^(?:utm_\w+|gclid|gbraid|wbraid|gad_source|gad_campaignid|fbclid|msclkid|ttclid|srsltid|ne|ac|at|authtoken|newsletter_email|email|je|as|pos|job_id|surface|surface_id|delivery_id|position|variant|job_alert_id|newsletter_id|ranking_score|relevance_score|ctr_shrink|random_boost|q)$/i;

/** The URL asked to a static origin for a page: the public one minus the browser-only parameters. */
export function documentOriginUrl(input) {
  const url = new URL(input);
  if (!url.search || !isDocumentPath(url.pathname)) return url;
  for (const key of [...url.searchParams.keys()]) {
    if (CLIENT_ONLY_QUERY_KEY_RE.test(key)) url.searchParams.delete(key);
  }
  return url;
}

// GitHub Pages copies the query it was asked for into its redirects. The
// visitor's own query goes back on the Location, or the redirect would drop the
// campaign, the click id and the autologin code that documentOriginUrl removed.
function restoreRedirectQuery(target, upstream, url) {
  if (!target.search || target.search === upstream.search) target.search = url.search;
}

// Same rule for the apex passthrough, where the origin host is the public one.
function withVisitorQuery(response, upstream, url) {
  const loc = url.search && response.headers.get('location');
  if (!loc) return response;
  let target;
  try {
    target = new URL(loc, upstream);
  } catch {
    return response;
  }
  if (target.hostname !== url.hostname) return response;
  restoreRedirectQuery(target, upstream, url);
  const headers = new Headers(response.headers);
  headers.set('location', target.toString());
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// The two national editorial sections (x it/en/de/fr) have ONE source: their R2
// mirror (see the block "R2 mirror of the editorial sections"). GitHub project
// pages are no longer a source: no request goes to a *.github.io host from here.
// tests/locale-router-editorial-source.test.ts holds the rule.
const EDITORIAL_SECTIONS = new Set(['articolifrontaliere', 'articolisvizzera']);

async function fetchOriginOnce(upstream, request, cfOpts) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ORIGIN_TIMEOUT_MS);
  const originRequest = new Request(upstream, request);
  if (isDocumentPath(new URL(originRequest.url).pathname)) {
    // A byte range of an HTML page is never served (RFC 9110 lets a server
    // ignore Range and answer 200). The edge cache slices the gzip
    // representation it stores and then decodes the slice, so a ranged page
    // came back as a few KB of HTML under a Content-Range counted in
    // compressed bytes, and the Worker threw while streaming it (issue 13018:
    // every sampled exception carried Range). The full page answers the
    // request; the 206 guard in stripStaleAssetIntegrity stays for the rest.
    originRequest.headers.delete('Range');
    originRequest.headers.delete('If-Range');
  }
  if (cfOpts) {
    // GitHub Pages occasionally advertises a compressed body that ends before
    // the gzip stream is complete. Cloudflare only has to decompress it when
    // the Worker reads the body, so ask the shard origin for plain bytes and
    // let the edge compress the response for the visitor afterwards.
    originRequest.headers.set('Accept-Encoding', 'identity');
  }
  try {
    return await fetch(originRequest, {
      signal: controller.signal,
      ...(cfOpts ? { cf: cfOpts } : {}),
    });
  } finally {
    clearTimeout(timer);
  }
}

// Fetch the shard origin with one retry. Retries only on a thrown error
// (timeout/network) or a 5xx — a 4xx (e.g. a real Pages 404) is returned as-is.
// Throws only if every attempt threw.
async function fetchOriginWithRetry(upstream, request, cfOpts) {
  let lastErr;
  for (let attempt = 0; attempt <= ORIGIN_RETRIES; attempt++) {
    try {
      const resp = await fetchOriginOnce(upstream, request, cfOpts);
      if (resp.status < 500 || attempt === ORIGIN_RETRIES) return resp;
    } catch (err) {
      lastErr = err;
      if (attempt === ORIGIN_RETRIES) throw err;
    }
  }
  throw lastErr;
}

// A successful origin response can still fail when its compressed body is
// decoded by `arrayBuffer()`. Retry that failure through the same bounded
// origin policy; a non-200 retry is returned to the caller so normal 404/5xx
// handling and stale-if-error remain in charge.
async function readShardBodyWithRetry(resp, upstream, request, cfOpts) {
  try {
    return { resp, body: await resp.arrayBuffer() };
  } catch {
    const retry = await fetchOriginWithRetry(upstream, request, cfOpts);
    if (retry.status !== 200) return { resp: retry, body: null };
    return { resp: retry, body: await retry.arrayBuffer() };
  }
}

// Stale-if-error. When the shard origin fails (5xx after retries, or a thrown
// timeout/network error), serve the last-good apex-keyed copy that the happy
// path stored in caches.default — instead of propagating the error to a
// crawler (SEO) or user (revenue). This is the ONLY place the Worker reads the
// Cache API; the header cache.match() note explains why doing so here is free
// of the #1791 deadlock class (no live origin body to tee on the error path).
//
// "while-revalidate" half: the returned copy carries short Cache-Control so it
// is re-checked soon, and because the Worker runs on every request the NEXT
// request re-fetches the origin and, on recovery, re-stores a fresh copy via
// the happy-path cache.put — no explicit background revalidation needed.
//
// Returns a 200 Response on HIT, or null on MISS / cache error so the caller
// falls back to surfacing the origin error. Only meaningful for GET (the cache
// holds GET 200s); callers guard on method.
async function serveStaleOnError(url, reason, fields = {}) {
  const stale = await readStaleCopy(url, reason);
  logEdgeFailure(reason, url, { ...fields, stale: stale !== null });
  return stale;
}

// The only application log of this Worker: one structured line per origin
// failure, never on the happy path, so Workers Logs volume stays proportional
// to invocations while a 5xx finally carries its cause. `url.pathname` only:
// query strings may hold unsubscribe tokens and must not reach the logs.
function logEdgeFailure(reason, url, fields = {}) {
  console.error({ event: 'origin_failure', reason, path: url.pathname, ...fields });
}

export const ROUTER_ERROR_MESSAGE_MAX_CHARS = 300;
// Bounds the work of the redaction patterns, not the logged length.
const ROUTER_ERROR_MESSAGE_MAX_INPUT_CHARS = 2000;

function redactUrl(match) {
  try {
    const parsed = new URL(match);
    // Drops userinfo, query and fragment.
    return parsed.host ? `${parsed.protocol}//${parsed.host}${parsed.pathname}` : '[url]';
  } catch {
    return '[url]';
  }
}

// An exception message may quote the request that caused it, so it is redacted
// before it is logged: URL query/userinfo/fragment, email addresses,
// credentials, `name=value` pairs and opaque tokens. Truncation comes last, so
// it can never cut a secret into a shape the patterns no longer recognise.
function sanitizeErrorMessage(error) {
  try {
    let text = String(error instanceof Error ? error.message : error);
    if (text.length > ROUTER_ERROR_MESSAGE_MAX_INPUT_CHARS) {
      // The word cut by the input bound may be half a secret: drop it whole.
      text = text.slice(0, ROUTER_ERROR_MESSAGE_MAX_INPUT_CHARS).replace(/\S+$/, '');
    }
    text = text
      .replace(/[\u0000-\u001f\u007f\s]+/g, ' ')
      .trim()
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`]+/gi, redactUrl)
      .replace(/\?(?!\[)[^\s"'<>`]+/g, '?[query]')
      .replace(/[^\s"'<>()[\]{},;:=/?&]+(?:@|%40)[^\s"'<>()[\]{},;:=/?&@]+\.[a-z]{2,}/gi, '[email]')
      .replace(/\b(?:Bearer|Basic)\s+[^\s"',;]+/gi, '[redacted]')
      .replace(
        /\b(token|secret|password|passwd|signature|sig|api[-_]?key|access[-_]?key|cookie)\b(["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s"',;&]+)/gi,
        '$1$2[redacted]',
      )
      .replace(/\b([\w.-]+)=(?!\[)[^\s"',;&]+/g, '$1=[redacted]')
      // Opaque runs: 20+ characters mixing letters and digits, or 40+ of any.
      .replace(/[A-Za-z0-9_+-]{20,}/g, (run) => (
        run.length >= 40 || (/\d/.test(run) && /[A-Za-z]/.test(run)) ? '[token]' : run
      ));
    return text.length > ROUTER_ERROR_MESSAGE_MAX_CHARS
      ? `${text.slice(0, ROUTER_ERROR_MESSAGE_MAX_CHARS - 1)}…`
      : text;
  } catch {
    // A diagnostic must never turn the bounded 503 into an uncaught exception.
    return '[unreadable]';
  }
}

function edgeFailureResponse(url, reason, body, headers, fields = {}) {
  logEdgeFailure(reason, url, fields);
  return new Response(body, { status: 503, headers });
}

function logUpstreamFailure(reason, url, response) {
  if (response.status >= 500) logEdgeFailure(reason, url, { status: response.status });
}

async function readStaleCopy(url, reason) {
  try {
    const cached = await caches.default.match(lastGoodCacheKey(url));
    if (cached) {
      const headers = new Headers(cached.headers);
      // Short TTLs: a stale page must be re-checked soon, not held for hours.
      headers.set('Cache-Control', 'public, max-age=60, s-maxage=120');
      headers.set('X-Served-Stale', reason);
      return new Response(cached.body, { status: 200, statusText: 'OK', headers });
    }
  } catch {
    // caches.default unavailable / match threw — treat as a MISS.
  }
  return null;
}

// Serve a request from a GitHub Pages shard origin (locale shard or a section
// shard). Rewrites only the upstream Host to `origin` (the gray-cloud custom
// domain reachable solely from this Worker); the public URL the user sees never
// changes. A hash-fanned section route may have a physical _tree fan-out; that
// rewrite is reversed on origin redirects and a 404 retries the legacy
// canonical path for race-safe rollout. Applies the full shard pipeline:
// tiered edge cache + one retry,
// stale-if-error from the apex-keyed Cache API, origin→apex Location rewrite,
// ── Localized 404 page ──────────────────────────────────────────────────────
// Every shard origin serves the same Italian public/404.html, so /en/x/ answered
// a 404 titled «Pagina non trovata». For the requests this Worker serves from a
// shard it renders the 404 body itself, in the request's locale:
//   - job-detail shaped paths (JOB_DETAIL_RE, every locale): a plain 404 page
//     with links to the section listing and the national board. No client-side
//     redirect: an unknown job slug is a real 404, and the 404.html JS that
//     location.replace()d it to the listing was the soft-404 in the browser;
//   - any other en/de/fr document path: the same page plus the 404.html SPA
//     fallback (save the URL, hand off to `/`), unchanged in behaviour.
// IT non-job paths keep the origin body: it is already Italian and carries the
// full 404.html recovery script.
const NOT_FOUND_COPY = {
  it: {
    lang: 'it', title: 'Pagina non trovata', jobTitle: 'Offerta non trovata',
    socialJobTitle: 'Offerte di lavoro aggiornate',
    socialJobDescription: 'Questo annuncio non è più disponibile. Consulta le offerte aggiornate e candidati su frontaliereticino.ch.',
    lede: 'La pagina che stai cercando non esiste o è stata spostata.',
    jobLede: "Questo annuncio non esiste o non è più disponibile. Le offerte attive sono negli elenchi qui sotto.",
    section: 'Offerte di lavoro di questa sezione', board: 'Tutte le offerte di lavoro in Svizzera',
    calculator: 'Calcola lo stipendio netto', sitemap: 'Mappa del sito', home: 'Torna alla home',
    links: { home: '/', calculator: '/calcola-stipendio/', sitemap: '/mappa-del-sito/' },
  },
  en: {
    lang: 'en', title: 'Page not found', jobTitle: 'Job not found',
    socialJobTitle: 'Current job openings',
    socialJobDescription: 'This listing is no longer available. Browse current jobs and apply at frontaliereticino.ch.',
    lede: 'The page you are looking for does not exist or has been moved.',
    jobLede: 'This job posting does not exist or is no longer available. Current openings are in the lists below.',
    section: 'Jobs in this section', board: 'All jobs in Switzerland',
    calculator: 'Net salary calculator', sitemap: 'Site map', home: 'Back to the home page',
    links: { home: '/en/', calculator: '/en/calculate-salary/', sitemap: '/en/site-map/' },
  },
  de: {
    lang: 'de', title: 'Seite nicht gefunden', jobTitle: 'Stelle nicht gefunden',
    socialJobTitle: 'Aktuelle Stellenangebote',
    socialJobDescription: 'Diese Stelle ist nicht mehr verfügbar. Entdecken Sie aktuelle Jobs und bewerben Sie sich auf frontaliereticino.ch.',
    lede: 'Die gesuchte Seite existiert nicht oder wurde verschoben.',
    jobLede: 'Diese Stellenanzeige existiert nicht oder ist nicht mehr verfügbar. Aktuelle Stellen finden Sie in den Listen unten.',
    section: 'Stellen in diesem Bereich', board: 'Alle Stellen in der Schweiz',
    calculator: 'Nettolohnrechner', sitemap: 'Seitenplan', home: 'Zur Startseite',
    links: { home: '/de/', calculator: '/de/gehalt-berechnen/', sitemap: '/de/seitenplan/' },
  },
  fr: {
    lang: 'fr', title: 'Page introuvable', jobTitle: 'Offre introuvable',
    socialJobTitle: 'Offres d’emploi actuelles',
    socialJobDescription: 'Cette offre n’est plus disponible. Consultez les postes à jour et postulez sur frontaliereticino.ch.',
    lede: "La page que vous cherchez n'existe pas ou a été déplacée.",
    jobLede: "Cette offre d'emploi n'existe pas ou n'est plus disponible. Les offres actuelles se trouvent dans les listes ci-dessous.",
    section: 'Offres de cette section', board: 'Toutes les offres en Suisse',
    calculator: 'Calculateur de salaire net', sitemap: 'Plan du site', home: "Retour à l'accueil",
    links: { home: '/fr/', calculator: '/fr/calculer-salaire/', sitemap: '/fr/plan-du-site/' },
  },
};

const JOB_NOT_FOUND_SOCIAL_IMAGE = 'https://frontaliereticino.ch/og-image.png';

function escapeHtmlText(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

// Same contract as public/404.html's spaRedirect(): static assets never
// redirect; everything else saves the URL and lets the SPA at `/` route it.
const NOT_FOUND_SPA_FALLBACK_SCRIPT = '<script>(function(){var p=location.pathname;'
  + 'if(/\\.(js|css|png|jpg|jpeg|gif|svg|ico|woff2?|ttf|json|xml|txt|map|webmanifest)$/i.test(p))return;'
  + "try{sessionStorage.redirect=location.href.replace('://www.frontaliereticino.ch','://frontaliereticino.ch');}catch(e){return;}"
  + "location.replace('/');})();</script>";

// Returns the localized 404 HTML for `pathname`, or null when the origin body
// should be kept (IT non-job paths, non-document paths). `sectionRoute` is the
// SECTION_ROUTES entry serveShard was called with (else looked up from the path).
export function renderNotFoundPage(pathname, locale, sectionRoute = null, { force = false } = {}) {
  const copy = NOT_FOUND_COPY[locale];
  if (!copy) return null;
  const isJob = JOB_DETAIL_RE.test(pathname);
  // `force`: the R2 mirror has no origin body to keep, so an IT document path
  // gets the same localized page as en/de/fr.
  if (!isJob && ((locale === 'it' && !force) || !isDocumentPath(pathname))) return null;
  const links = [];
  const route = sectionRoute || matchSection(pathname);
  // Only a section the router knows: a free-form canton segment could 404.
  const sectionHref = route && route.locale === locale ? `${route.prefix}/` : null;
  if (isJob && sectionHref) links.push([sectionHref, copy.section]);
  links.push([NATIONAL_BOARD_BY_LOCALE[locale], copy.board]);
  links.push([copy.links.calculator, copy.calculator]);
  links.push([copy.links.sitemap, copy.sitemap]);
  const seen = new Set();
  const items = links
    .filter(([href]) => (seen.has(href) ? false : (seen.add(href), true)))
    .map(([href, label]) => `<li><a href="${escapeHtmlText(href)}">${escapeHtmlText(label)}</a></li>`)
    .join('');
  const title = isJob ? copy.jobTitle : copy.title;
  const socialTitle = isJob ? `${copy.socialJobTitle} | Frontaliere Ticino` : null;
  const socialMetadata = isJob
    ? '<meta property="og:type" content="website">'
      + '<meta property="og:site_name" content="Frontaliere Ticino">'
      + `<meta property="og:title" content="${escapeHtmlText(socialTitle)}">`
      + `<meta property="og:description" content="${escapeHtmlText(copy.socialJobDescription)}">`
      + `<meta property="og:image" content="${JOB_NOT_FOUND_SOCIAL_IMAGE}">`
      + '<meta property="og:image:type" content="image/png">'
      + '<meta property="og:image:width" content="1200">'
      + '<meta property="og:image:height" content="630">'
      + `<meta property="og:image:alt" content="${escapeHtmlText(socialTitle)}">`
      + '<meta name="twitter:card" content="summary_large_image">'
      + `<meta name="twitter:title" content="${escapeHtmlText(socialTitle)}">`
      + `<meta name="twitter:description" content="${escapeHtmlText(copy.socialJobDescription)}">`
      + `<meta name="twitter:image" content="${JOB_NOT_FOUND_SOCIAL_IMAGE}">`
    : '';
  return '<!DOCTYPE html>'
    + `<html lang="${copy.lang}"><head><meta charset="utf-8">`
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + `<title>${escapeHtmlText(title)} — Frontaliere Ticino</title>`
    + socialMetadata
    + '<meta name="robots" content="noindex">'
    + '<link rel="icon" type="image/svg+xml" href="/favicon.svg">'
    + (isJob ? '' : NOT_FOUND_SPA_FALLBACK_SCRIPT)
    + '<style>'
    + ':root{--bg:#f8fafc;--card:#fff;--text:#0f172a;--muted:#475569;--link-bg:#f1f5f9;--accent:#4338ca}'
    + '@media (prefers-color-scheme:dark){:root{--bg:#020617;--card:#1e293b;--text:#f1f5f9;--muted:#cbd5e1;--link-bg:#334155;--accent:#a5b4fc}}'
    + '*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text);min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px}'
    + 'main{background:var(--card);border-radius:16px;padding:32px 24px;max-width:560px;width:100%}'
    + '.code{font-size:56px;font-weight:800;color:var(--accent);margin:0}h1{font-size:24px;margin:8px 0 12px}p{color:var(--muted);line-height:1.6;margin:0 0 20px}'
    + 'ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}'
    + 'ul a{display:block;padding:12px 16px;min-height:44px;border-radius:10px;background:var(--link-bg);color:var(--text);text-decoration:none;font-weight:500}'
    + '.home{display:inline-block;margin-top:20px;color:var(--accent);font-weight:600}'
    + '</style></head><body><main>'
    + '<p class="code">404</p>'
    + `<h1>${escapeHtmlText(title)}</h1>`
    + `<p>${escapeHtmlText(isJob ? copy.jobLede : copy.lede)}</p>`
    + `<ul>${items}</ul>`
    + `<a class="home" href="${escapeHtmlText(copy.links.home)}">${escapeHtmlText(copy.home)}</a>`
    + '</main></body></html>';
}

const EXPIRED_JOB_EDGE_FETCH_TIMEOUT_MS = 2000;
const EXPIRED_JOB_EDGE_MANIFEST_CACHE_TTL = 60;
const EXPIRED_JOB_EDGE_SHARD_CACHE_TTL = 3600;
const EXPIRED_JOB_EDGE_VERIFY_HEADER = 'x-frontaliere-expired-job-edge-verify';

// Isolate memo of the soft-landing manifest, one entry per locale. The manifest
// changes once per publication (hours) and is `activeSections: []` while the
// feature is off, yet every 404 of a job page used to fetch and parse it. Only
// resolved, already validated values are kept (never a promise, so nothing is
// shared between requests: #19188, #20078): the manifest itself for at most a
// minute, and a genuine HTTP 404 (feature not published) for at most 15 s. A
// failed read (5xx, timeout, bad JSON, wrong shape) is never memoized, so an
// error cannot turn into a remembered `disabled`. The explicit verification
// request neither reads nor writes the memo.
const EXPIRED_JOB_EDGE_MANIFEST_MEMO_TTL_MS = 60 * 1000;
const EXPIRED_JOB_EDGE_MANIFEST_MEMO_MISSING_TTL_MS = 15 * 1000;
const EXPIRED_JOB_EDGE_MANIFEST_MEMO_MAX_ENTRIES = 8;
const expiredJobEdgeManifestMemo = new Map();

export function resetExpiredJobEdgeManifestMemoForTests() {
  expiredJobEdgeManifestMemo.clear();
}

function readExpiredJobEdgeManifestMemo(locale, nowMs) {
  const entry = expiredJobEdgeManifestMemo.get(locale);
  if (!entry) return null;
  if (nowMs >= entry.expiresAt) {
    expiredJobEdgeManifestMemo.delete(locale);
    return null;
  }
  return entry;
}

function writeExpiredJobEdgeManifestMemo(locale, nowMs, entry) {
  if (!expiredJobEdgeManifestMemo.has(locale)
    && expiredJobEdgeManifestMemo.size >= EXPIRED_JOB_EDGE_MANIFEST_MEMO_MAX_ENTRIES) {
    for (const [key, value] of expiredJobEdgeManifestMemo) {
      if (nowMs >= value.expiresAt) expiredJobEdgeManifestMemo.delete(key);
    }
    if (expiredJobEdgeManifestMemo.size >= EXPIRED_JOB_EDGE_MANIFEST_MEMO_MAX_ENTRIES) {
      expiredJobEdgeManifestMemo.delete(expiredJobEdgeManifestMemo.keys().next().value);
    }
  }
  expiredJobEdgeManifestMemo.set(locale, { ...entry, expiresAt: nowMs + entry.ttlMs });
}

// One manifest read: { kind: 'ok', manifest } | { kind: 'disabled' } (HTTP 404)
// | { kind: 'unavailable' }. Does not throw.
async function readExpiredJobEdgeManifest(locale, signal, { useMemo }) {
  const nowMs = Date.now();
  if (useMemo) {
    const memoized = readExpiredJobEdgeManifestMemo(locale, nowMs);
    if (memoized) {
      return memoized.manifest ? { kind: 'ok', manifest: memoized.manifest } : { kind: 'disabled' };
    }
  }
  try {
    const manifestUrl = new URL(`${EXPIRED_JOB_EDGE_DATASET_PREFIX}/${locale}/manifest.json`, CDN_BASE);
    const manifestResponse = await fetch(manifestUrl.toString(), {
      signal,
      cf: publicOriginCacheOptions(EXPIRED_JOB_EDGE_MANIFEST_CACHE_TTL, 15),
    });
    if (manifestResponse.status === 404) {
      if (useMemo) {
        writeExpiredJobEdgeManifestMemo(locale, nowMs, {
          manifest: null,
          ttlMs: EXPIRED_JOB_EDGE_MANIFEST_MEMO_MISSING_TTL_MS,
        });
      }
      return { kind: 'disabled' };
    }
    if (!manifestResponse.ok) return { kind: 'unavailable' };

    let manifest;
    try {
      manifest = await manifestResponse.json();
    } catch {
      return { kind: 'unavailable' };
    }
    // An empty active list is the safe off state even when its evidence is
    // incomplete. Validate the full coverage contract only for a section the
    // manifest is asking the Worker to serve.
    if (!manifest || manifest.locale !== locale || !Array.isArray(manifest.activeSections)) {
      return { kind: 'unavailable' };
    }
    if (useMemo) {
      writeExpiredJobEdgeManifestMemo(locale, nowMs, {
        manifest,
        ttlMs: EXPIRED_JOB_EDGE_MANIFEST_MEMO_TTL_MS,
      });
    }
    return { kind: 'ok', manifest };
  } catch {
    return { kind: 'unavailable' };
  }
}

/**
 * Load one small R2 shard and render an edge soft landing only when the
 * build-published manifest activates this section, except for explicit
 * no-store verification-header requests. A missing manifest means the
 * feature is still off; a transient R2 failure is carried to the 404 chain so
 * a deleted selected URL cannot become a section-root redirect.
 */
async function lookupExpiredJobEdgePage(request, url, sectionRoute, { allowInactiveForVerification = false } = {}) {
  if ((request.method !== 'GET' && request.method !== 'HEAD') || !sectionRoute
    || !JOB_DETAIL_RE.test(url.pathname)) return { kind: 'disabled' };

  const locale = String(sectionRoute.locale ?? '');
  const canonicalPath = normalizeExpiredJobEdgePath(url.pathname);
  if (!canonicalPath || canonicalPath === '/') return { kind: 'disabled' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EXPIRED_JOB_EDGE_FETCH_TIMEOUT_MS);
  try {
    const manifestRead = await readExpiredJobEdgeManifest(locale, controller.signal, {
      useMemo: !allowInactiveForVerification,
    });
    if (manifestRead.kind === 'disabled') return { kind: 'disabled' };
    if (manifestRead.kind !== 'ok') return { kind: 'unavailable' };
    const manifest = manifestRead.manifest;
    if (!allowInactiveForVerification && !manifest.activeSections.includes(sectionRoute.section)) {
      return { kind: 'disabled' };
    }
    if (!isExpiredJobEdgeManifestUsable(manifest, locale)) return { kind: 'unavailable' };

    const shardId = expiredJobEdgeShardId(canonicalPath);
    if (!shardId) return { kind: 'unavailable' };
    if (!manifest.shardIds.includes(shardId)) return { kind: 'miss' };
    const shardUrl = new URL(
      `${EXPIRED_JOB_EDGE_DATASET_PREFIX}/${locale}/${manifest.generation}/${shardId}.json`,
      CDN_BASE,
    );
    const shardResponse = await fetch(shardUrl.toString(), {
      signal: controller.signal,
      cf: publicOriginCacheOptions(EXPIRED_JOB_EDGE_SHARD_CACHE_TTL),
    });
    if (!shardResponse.ok) return { kind: 'unavailable' };

    let shard;
    try {
      shard = await shardResponse.json();
    } catch {
      return { kind: 'unavailable' };
    }
    if (!isExpiredJobEdgeShardUsable(shard, { locale, generation: manifest.generation, shardId })) {
      return { kind: 'unavailable' };
    }

    const page = shard.pages[canonicalPath];
    if (!page) return { kind: 'miss' };
    const html = renderExpiredJobEdgeHtml(manifest.template, page, locale, manifest.adSnippetHtml);
    if (!html) return { kind: 'unavailable' };

    if (url.pathname !== canonicalPath) {
      const location = new URL(`${canonicalPath}${url.search}`, url.origin).toString();
      return {
        kind: 'hit',
        response: new Response(null, {
          status: 301,
          headers: { Location: location, 'Cache-Control': NOT_FOUND_CACHE_CONTROL },
        }),
      };
    }

    return {
      kind: 'hit',
      response: new Response(request.method === 'HEAD' ? null : html, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Language': locale,
          'X-Robots-Tag': 'noindex, follow',
          'Cache-Control': allowInactiveForVerification ? 'no-store' : 'public, max-age=0, s-maxage=60',
          ...(allowInactiveForVerification
            ? { 'X-Frontaliere-Edge-Verification': 'expired-job-dataset' }
            : {}),
        },
      }),
    };
  } catch {
    return { kind: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}

// ── R2 mirror of the editorial sections (their only source) ─────────────────
// Each of the 8 units (<section>-<locale> of articolifrontaliere and
// articolisvizzera) is served from immutable R2 copies on the CDN host, under
// the release its pointer names.
// Contract:
//  - Nothing else is ever asked: no GitHub Pages host, no origin-* host, neither
//    for the page nor for a probe (see EDITORIAL_SECTIONS).
//  - R2 404 is the only miss, and it stays a 404. Timeout, 5xx, 403, 429 and 3xx
//    are errors: last-good copy, else a 503.
//  - A pointer that is absent, `status: off` or unreadable leaves the unit with
//    no source: that is an outage (last-good copy, else 503), never a 404 that
//    would take every article of the unit out of the index.
//  - The pointer is read once per request; the isolate keeps the last valid
//    value (an unreadable or 404 pointer after `live` does not switch the unit
//    off, only `status: off` does); no promise is shared between requests.
//  - Response headers come from an allow list: nothing the CDN adds (notably
//    X-Robots-Tag) reaches the apex. The CDN request carries no cookie and no
//    header of the visitor beyond the conditional/range ones listed below.
// No import here (see the note above): article-chunk-publish-freshness.mjs
// lists what the article replay reaches.
export const SHARD_MIRROR_HEADER = 'x-frontaliere-shard-mirror';
const SHARD_MIRROR_ROOT = 'edge/shard-mirror';
const SHARD_MIRROR_POINTER_TTL_MS = 60_000;
const SHARD_MIRROR_POINTER_RETRY_MS = 15_000;
const SHARD_MIRROR_POINTER_TIMEOUT_MS = 2000;
const SHARD_MIRROR_POINTER_MAX_BYTES = 16 * 1024;
const SHARD_MIRROR_MARKER_MAX_BYTES = 1024 * 1024;
const SHARD_MIRROR_KEY_MAX_BYTES = 880; // 1024 minus the release prefix
const SHARD_MIRROR_KEY_MAX_SEGMENTS = 8;
const SHARD_MIRROR_PATH_MAX_CHARS = 600;
const SHARD_MIRROR_RELEASE_RE = /^\d{8}T\d{4}(?:\d{2})?-[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const SHARD_MIRROR_SHA256_RE = /^[0-9a-f]{64}$/;
const SHARD_MIRROR_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const SHARD_MIRROR_DOCUMENT_CACHE_CONTROL = 'public, max-age=600, s-maxage=600';

// Only the 200 is stored for a day. Every other status is never stored (a 403
// or 429 must not become a day of absence) except the 404, kept short.
function shardMirrorCacheOptions(ttl, negativeTtl) {
  return {
    cacheEverything: true,
    cacheTtlByStatus: { '200-299': ttl, '300-403': -1, '404': negativeTtl, '405-599': -1 },
  };
}
const SHARD_MIRROR_POINTER_CF = shardMirrorCacheOptions(30, 30);
const SHARD_MIRROR_MARKER_CF = shardMirrorCacheOptions(60, 60);
const SHARD_MIRROR_OBJECT_CF = shardMirrorCacheOptions(86400, 3600);

// unit -> route, derived from SECTION_ROUTES (no slug literal of its own).
const SHARD_MIRROR_UNITS = new Map();
for (const route of SECTION_ROUTES) {
  if (EDITORIAL_SECTIONS.has(route.section)) SHARD_MIRROR_UNITS.set(`${route.section}-${route.locale}`, route);
}

export function shardMirrorUnits() {
  return [...SHARD_MIRROR_UNITS.keys()];
}

/** The unit that owns a public path, or null. */
export function shardMirrorUnitForPath(pathname) {
  const route = matchSection(pathname);
  const unit = route ? `${route.section}-${route.locale}` : null;
  return SHARD_MIRROR_UNITS.has(unit) ? unit : null;
}

function shardMirrorBase(unit, release) {
  return `${SHARD_MIRROR_ROOT}/_releases/${unit}/${release}/`;
}

function shardMirrorPointerUrl(unit) {
  return new URL(`${SHARD_MIRROR_ROOT}/_pointers/${unit}.json`, CDN_BASE).toString();
}

function utf8ByteLength(text) {
  return new TextEncoder().encode(text).length;
}

function validShardMirrorRelease(release) {
  return typeof release === 'string' && SHARD_MIRROR_RELEASE_RE.test(release) && !release.includes('..');
}

function validShardMirrorTimestamp(value, now, toleranceMs) {
  if (typeof value !== 'string' || !SHARD_MIRROR_TIMESTAMP_RE.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && time <= now + toleranceMs;
}

/**
 * Strict reading of a unit pointer (text of the CDN object). Returns
 * {kind:'off'}, {kind:'live', ...} with the base recomputed here, or null for
 * anything outside the contract. Unknown fields are ignored; the fields used
 * are all validated. `off` is trusted for nothing else: the tool keeps the old
 * fields when it switches a unit off.
 */
export function parseShardMirrorPointer(text, unit, now = Date.now()) {
  if (typeof text !== 'string' || !SHARD_MIRROR_UNITS.has(unit)) return null;
  if (text.charCodeAt(0) === 0xfeff || utf8ByteLength(text) > SHARD_MIRROR_POINTER_MAX_BYTES) return null;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(raw) || raw.version !== 1 || raw.unit !== unit) return null;
  if (raw.status === 'off') return Object.freeze({ kind: 'off' });
  if (raw.status !== 'live') return null;
  if (!validShardMirrorRelease(raw.release)) return null;
  const base = shardMirrorBase(unit, raw.release);
  if (raw.base !== base) return null;
  if (!Number.isSafeInteger(raw.objects) || raw.objects <= 0) return null;
  if (!Number.isSafeInteger(raw.bytes) || raw.bytes <= 0) return null;
  if (typeof raw.manifestSha256 !== 'string' || !SHARD_MIRROR_SHA256_RE.test(raw.manifestSha256)) return null;
  if (!validShardMirrorTimestamp(raw.activatedAt, now, 86_400_000)) return null;
  if (raw.previous !== null) {
    if (!isPlainObject(raw.previous) || !validShardMirrorRelease(raw.previous.release)
      || raw.previous.base !== shardMirrorBase(unit, raw.previous.release)) return null;
  }
  // Optional and informational: when the dataset was captured.
  if (raw.dataAsOf !== undefined && !validShardMirrorTimestamp(raw.dataAsOf, now, 300_000)) return null;
  return Object.freeze({
    kind: 'live',
    unit,
    release: raw.release,
    base,
    objects: raw.objects,
    bytes: raw.bytes,
    manifestSha256: raw.manifestSha256,
    activatedAt: raw.activatedAt,
    dataAsOf: raw.dataAsOf ?? null,
  });
}

async function readShardMirrorText(response, maxBytes) {
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > maxBytes) return null;
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

// A pointer that names a release the tool has not finished (or gc removed)
// would turn every request into a false 404: the marker written last proves
// the release is complete and is the one the pointer says.
async function verifyShardMirrorMarker(pointer) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SHARD_MIRROR_POINTER_TIMEOUT_MS);
  try {
    const response = await fetch(new URL(`${pointer.base}_COMPLETE.json`, CDN_BASE).toString(), {
      signal: controller.signal,
      redirect: 'manual',
      cf: SHARD_MIRROR_MARKER_CF,
    });
    if (response.status !== 200) return false;
    const text = await readShardMirrorText(response, SHARD_MIRROR_MARKER_MAX_BYTES);
    if (text === null) return false;
    const marker = JSON.parse(text);
    return isPlainObject(marker)
      && marker.unit === pointer.unit
      && marker.release === pointer.release
      && marker.manifestSha256 === pointer.manifestSha256;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// {absent: true} for a 404, {state} for a valid pointer, null for any failure.
// `verified` is the live pointer this isolate already holds: releases are
// immutable, so the same release and manifest need no second marker read.
async function fetchShardMirrorPointer(unit, verified = null) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SHARD_MIRROR_POINTER_TIMEOUT_MS);
  try {
    const response = await fetch(shardMirrorPointerUrl(unit), {
      signal: controller.signal,
      redirect: 'manual',
      cf: SHARD_MIRROR_POINTER_CF,
    });
    if (response.status === 404) return { absent: true };
    if (response.status !== 200) return null;
    const text = await readShardMirrorText(response, SHARD_MIRROR_POINTER_MAX_BYTES);
    if (text === null) return null;
    const pointer = parseShardMirrorPointer(text, unit);
    if (!pointer) return null;
    if (pointer.kind === 'off') return { state: { kind: 'off' } };
    const alreadyVerified = verified?.release === pointer.release
      && verified.manifestSha256 === pointer.manifestSha256;
    if (!alreadyVerified && !(await verifyShardMirrorMarker(pointer))) return null;
    return { state: { kind: 'live', pointer } };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const shardMirrorPointerMemo = new Map();
const SHARD_MIRROR_ERROR_STATE = Object.freeze({ kind: 'error' });
const SHARD_MIRROR_ABSENT_STATE = Object.freeze({ kind: 'off', absent: true });

/** Test seam: a cold isolate. */
export function resetShardMirrorForTests() {
  shardMirrorPointerMemo.clear();
}

/**
 * The state of one unit for this isolate: {kind:'off'}, {kind:'live', pointer}
 * or {kind:'error'} (never a valid pointer yet and the read failed). Fresh for
 * one minute, retried every 15 seconds after a failure, and the last valid
 * value survives failures for the life of the isolate. A 404 after a valid
 * pointer counts as a failure, not as `off`. A request awaits only its own
 * fetch: no promise is shared between requests, whose context may be cancelled.
 */
export async function loadShardMirrorPointer(unit, now = Date.now()) {
  let memo = shardMirrorPointerMemo.get(unit);
  if (!memo) {
    memo = { value: null, checkedAt: 0, nextAttemptAt: 0 };
    shardMirrorPointerMemo.set(unit, memo);
  }
  if (memo.value && now - memo.checkedAt < SHARD_MIRROR_POINTER_TTL_MS) return memo.value;
  if (now < memo.nextAttemptAt) return memo.value ?? SHARD_MIRROR_ERROR_STATE;
  const fresh = await fetchShardMirrorPointer(unit, memo.value?.pointer);
  if (fresh?.absent && (!memo.value || memo.value.absent)) {
    memo.value = SHARD_MIRROR_ABSENT_STATE;
    memo.checkedAt = now;
    memo.nextAttemptAt = 0;
    return memo.value;
  }
  if (fresh?.state) {
    memo.value = fresh.state;
    memo.checkedAt = now;
    memo.nextAttemptAt = 0;
    return memo.value;
  }
  memo.nextAttemptAt = now + SHARD_MIRROR_POINTER_RETRY_MS;
  return memo.value ?? SHARD_MIRROR_ERROR_STATE;
}

// One value per unit for the whole request: the URL object of the request is
// the key (it travels through every recovery), so a pointer switched while the
// request runs never mixes two releases.
const shardMirrorRequestStates = new WeakMap();

async function shardMirrorState(unit, scope = null) {
  let states = null;
  if (scope && typeof scope === 'object') {
    states = shardMirrorRequestStates.get(scope);
    if (!states) {
      states = new Map();
      shardMirrorRequestStates.set(scope, states);
    }
    if (states.has(unit)) return states.get(unit);
  }
  const state = await loadShardMirrorPointer(unit);
  if (states) states.set(unit, state);
  return state;
}

/**
 * Public path -> object key under the release `tree/` (decoded once, no
 * normalisation), or null for anything that must not reach R2: no leading
 * slash, an empty inner segment, `.`/`..`, an encoded slash or backslash, a
 * control character, bad escapes, too long. `%252e` stays the text `%2e`.
 */
export function shardMirrorKeyForPath(pathname) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/') || pathname.length > SHARD_MIRROR_PATH_MAX_CHARS) {
    return null;
  }
  const segments = pathname.slice(1).split('/');
  const decoded = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment === '') {
      if (index !== segments.length - 1) return null;
      decoded.push('');
      continue;
    }
    let value;
    try {
      value = decodeURIComponent(segment);
    } catch {
      return null;
    }
    if (value === '.' || value === '..' || /[\u0000-\u001f\u007f\\/]/u.test(value)) return null;
    decoded.push(value);
  }
  const key = decoded.join('/');
  return utf8ByteLength(key) > SHARD_MIRROR_KEY_MAX_BYTES ? null : key;
}

/** Key -> URL path of the object, one segment at a time. */
export function shardMirrorEncodeKey(key) {
  return key.split('/').map(encodeURIComponent).join('/');
}

/**
 * The objects that can answer a public path, in Pages order, or null (404 with
 * no subrequest). `directory` marks the `<x>/index.html` candidate of a path
 * without extension: found, it is a 301 to the slash form. The same function
 * serves pages and probes.
 *   /x/            x/index.html
 *   /x.ext         x.ext exactly (also .html, assets)
 *   /x             x.html, then x/index.html (301)
 */
export function resolveShardMirrorTarget(pathname, route) {
  const key = shardMirrorKeyForPath(pathname);
  if (key === null || !route) return null;
  const segments = key.split('/');
  if (segments.filter(Boolean).length > SHARD_MIRROR_KEY_MAX_SEGMENTS) return null;
  // `_tree/` is a storage layout of the shard repositories, never public.
  if (segments.includes(SECTION_TREE_FANOUT_DIR)) return null;
  const last = segments[segments.length - 1];
  let candidates;
  if (last === '') candidates = [{ key: `${key}index.html`, directory: false }];
  else if (last.includes('.')) candidates = [{ key, directory: false }];
  else candidates = [{ key: `${key}.html`, directory: false }, { key: `${key}/index.html`, directory: true }];
  const prefix = route.prefix.slice(1);
  candidates = candidates.filter((candidate) => candidate.key === `${prefix}.html`
    || candidate.key.startsWith(`${prefix}/`));
  return candidates.length ? { candidates } : null;
}

const SHARD_MIRROR_CONTENT_TYPES = {
  html: 'text/html; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  pdf: 'application/pdf',
  webmanifest: 'application/manifest+json',
  map: 'application/json; charset=utf-8',
};

export function shardMirrorContentType(key) {
  const name = key.slice(key.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  const extension = dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
  return Object.hasOwn(SHARD_MIRROR_CONTENT_TYPES, extension)
    ? SHARD_MIRROR_CONTENT_TYPES[extension]
    : 'application/octet-stream';
}

function shardMirrorObjectUrl(pointer, key) {
  return new URL(`${pointer.base}tree/${shardMirrorEncodeKey(key)}`, CDN_BASE).toString();
}

// Headers built from nothing: the visitor's cookie and credentials never go to
// the CDN. Conditional headers let the CDN answer 304; a range is forwarded
// only for what is not a document (same rule as fetchOriginOnce).
function shardMirrorRequestHeaders(request, url, candidate) {
  const headers = new Headers({ 'Accept-Encoding': 'identity' });
  if (candidate.directory) return headers;
  for (const name of ['If-None-Match', 'If-Modified-Since']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (!isDocumentPath(url.pathname)) {
    for (const name of ['Range', 'If-Range']) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
  }
  return headers;
}

async function fetchShardMirrorOnce(href, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ORIGIN_TIMEOUT_MS);
  try {
    return await fetch(href, { ...init, signal: controller.signal, redirect: 'manual' });
  } finally {
    clearTimeout(timer);
  }
}

// One retry on a thrown error or a 5xx, like fetchOriginWithRetry.
async function fetchShardMirrorWithRetry(href, init) {
  let lastError;
  for (let attempt = 0; attempt <= ORIGIN_RETRIES; attempt += 1) {
    try {
      const response = await fetchShardMirrorOnce(href, init);
      if (response.status < 500 || attempt === ORIGIN_RETRIES) return response;
    } catch (error) {
      lastError = error;
      if (attempt === ORIGIN_RETRIES) throw error;
    }
  }
  throw lastError;
}

function discardBody(response) {
  try {
    response.body?.cancel();
  } catch {
    // Nothing to release.
  }
}

/**
 * Looks the request up in the release the pointer names.
 * hit {resp, candidate} | redirect {response} | miss | error {cause}.
 * Only a 404 is a miss.
 */
async function fetchShardMirror(request, url, sectionRoute, pointer) {
  const target = resolveShardMirrorTarget(url.pathname, sectionRoute);
  if (!target) return { kind: 'miss' };
  for (const candidate of target.candidates) {
    let resp;
    try {
      resp = await fetchShardMirrorWithRetry(shardMirrorObjectUrl(pointer, candidate.key), {
        method: candidate.directory ? 'GET' : request.method,
        headers: shardMirrorRequestHeaders(request, url, candidate),
        cf: SHARD_MIRROR_OBJECT_CF,
      });
    } catch (error) {
      return { kind: 'error', cause: error?.name === 'AbortError' ? 'timeout' : 'exception' };
    }
    if (resp.status === 404) {
      discardBody(resp);
      continue;
    }
    if (resp.status === 200 || resp.status === 206 || resp.status === 304) {
      if (!candidate.directory) return { kind: 'hit', resp, candidate };
      discardBody(resp);
      return {
        kind: 'redirect',
        response: new Response(null, {
          status: 301,
          headers: {
            Location: `${url.origin}${url.pathname}/${url.search}`,
            'Cache-Control': SHARD_MIRROR_DOCUMENT_CACHE_CONTROL,
            [SHARD_MIRROR_HEADER]: `${pointer.unit}@${pointer.release}`,
          },
        }),
      };
    }
    discardBody(resp);
    return { kind: 'error', cause: `status-${resp.status}` };
  }
  return { kind: 'miss' };
}

function shardMirrorMissResponse(request) {
  return new Response(request.method === 'HEAD' ? null : 'Not found\n', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

// A mirror failure is an ordinary 503 (Retry-After, no-store), reported by the
// 5xx watchdog like any other.
async function shardMirrorUnavailable(request, url, cause, unit) {
  const reason = `shard-mirror-${cause}`;
  if (request.method === 'GET') {
    const stale = await serveStaleOnError(url, reason, { unit });
    if (stale) return stale;
  } else {
    logEdgeFailure(reason, url, { unit });
  }
  return new Response(request.method === 'HEAD' ? null : 'Section mirror unavailable', {
    status: 503,
    headers: { 'Retry-After': '30', 'Cache-Control': 'no-store' },
  });
}

const SHARD_MIRROR_FORWARDED_HEADERS = ['ETag', 'Last-Modified', 'Accept-Ranges', 'Content-Range'];

// The answer to a hit. The catalog-declared identity recoveries of the generic
// 200 block of serveShard are not repeated here: they are keyed on
// paths outside every unit prefix. Cache-Control is the mirror policy, the
// headers are the allow list, Content-Type comes from the extension.
async function finishShardMirrorHit(request, url, ctx, got, pointer) {
  const { resp, candidate } = got;
  const marker = `${pointer.unit}@${pointer.release}`;
  const isDocument = candidate.key.endsWith('.html');
  const cacheControl = isDocument
    ? SHARD_MIRROR_DOCUMENT_CACHE_CONTROL
    : `public, max-age=${CACHE_MAX_AGE}, s-maxage=${CACHE_MAX_AGE}`;
  const headers = new Headers();
  for (const name of SHARD_MIRROR_FORWARDED_HEADERS) {
    const value = resp.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set('Cache-Control', cacheControl);
  headers.set(SHARD_MIRROR_HEADER, marker);
  if (resp.status === 304) {
    discardBody(resp);
    return new Response(null, { status: 304, headers });
  }
  headers.set('Content-Type', shardMirrorContentType(candidate.key));
  headers.set('X-Content-Type-Options', 'nosniff');
  if (request.method === 'HEAD') {
    const length = resp.headers.get('Content-Length');
    if (length) headers.set('Content-Length', length);
    discardBody(resp);
    return new Response(null, { status: resp.status, headers });
  }
  let body;
  try {
    body = await resp.arrayBuffer();
  } catch {
    return shardMirrorUnavailable(request, url, 'body', pointer.unit);
  }
  if (resp.status === 200) storeLastGoodCopy(request, url, ctx, body, headers);
  return new Response(body, { status: resp.status, headers });
}

// Availability of an editorial page in the release its unit serves: 'live',
// 'missing' or 'unavailable' (also when the unit has no live release).
async function shardMirrorTargetAvailability(pathname, route, probe, scope) {
  const unit = `${route.section}-${route.locale}`;
  const ref = SHARD_MIRROR_UNITS.has(unit) ? { unit, route: SHARD_MIRROR_UNITS.get(unit) } : null;
  if (!ref) return 'missing';
  const state = await shardMirrorState(ref.unit, scope);
  if (state.kind !== 'live') {
    if (probe) Object.assign(probe, { cause: 'mirror-pointer' });
    return 'unavailable';
  }
  const target = resolveShardMirrorTarget(pathname, ref.route);
  if (!target) return 'missing';
  for (const candidate of target.candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CANTON_ROOT_GUARD_TIMEOUT_MS);
    try {
      const resp = await fetch(shardMirrorObjectUrl(state.pointer, candidate.key), {
        signal: controller.signal,
        redirect: 'manual',
        headers: { 'Accept-Encoding': 'identity' },
        cf: SHARD_MIRROR_OBJECT_CF,
      });
      discardBody(resp);
      if (resp.status === 200) return 'live';
      if (resp.status === 404) continue;
      if (probe) Object.assign(probe, { cause: 'http-status', upstreamStatus: resp.status });
      return 'unavailable';
    } catch (error) {
      if (probe) Object.assign(probe, verificationFailure(error, controller.signal));
      return 'unavailable';
    } finally {
      clearTimeout(timer);
    }
  }
  return 'missing';
}

/**
 * Public view of every unit's pointer for scripts that run in CI (the 5xx
 * watchdog): 'live', 'off' (also an absent pointer) or 'unreadable'. One small
 * GET per unit; the marker is not checked here.
 */
export async function readShardMirrorPublicPointers(fetchImpl = fetch) {
  const states = new Map();
  await Promise.all(shardMirrorUnits().map(async (unit) => {
    try {
      const response = await fetchImpl(shardMirrorPointerUrl(unit), {
        signal: AbortSignal.timeout(SHARD_MIRROR_POINTER_TIMEOUT_MS * 2),
        redirect: 'manual',
      });
      if (response.status === 404) {
        states.set(unit, 'off');
        return;
      }
      const text = response.status === 200 ? await readShardMirrorText(response, SHARD_MIRROR_POINTER_MAX_BYTES) : null;
      const pointer = text === null ? null : parseShardMirrorPointer(text, unit);
      states.set(unit, pointer ? pointer.kind : 'unreadable');
    } catch {
      states.set(unit, 'unreadable');
    }
  }));
  return states;
}

// Cache-Control stamping, apex-keyed fail-open warmup on 200s, and the job-orphan
// 301 recoveries on 404s. `recoveryLocale` (it|en|de|fr) selects which
// within-locale recovery map/board to use — for an IT section subtree it is
// 'it', so only the canton-drift map recovery (which has IT entries) can fire and
// the en/de/fr-only company/cluster/board recoveries safely no-op.
// `origin` is null for an editorial section, which has no origin host.
async function serveShard(request, url, origin, recoveryLocale, ctx, sectionRoute = null) {
  // Verification requests deliberately render the published edge record even
  // while the section is inactive and its static file still exists. This lets
  // rollout checks validate the exact Worker HTML before static suppression.
  // The bypass still requires a complete manifest, a valid shard and a page
  // record; responses are no-store and never change the normal request path.
  if (request.headers.get(EXPIRED_JOB_EDGE_VERIFY_HEADER) === '1') {
    const verified = await lookupExpiredJobEdgePage(request, url, sectionRoute, {
      allowInactiveForVerification: true,
    });
    if (verified.kind === 'hit') return verified.response;
    const status = verified.kind === 'unavailable' ? 503 : 404;
    if (status === 503) logEdgeFailure('expired-job-edge-verification', url);
    return new Response('Expired-job edge verification failed', {
      status,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        ...(status === 503 ? { 'Retry-After': '30' } : {}),
      },
    });
  }

  const isRead = request.method === 'GET' || request.method === 'HEAD';
  const articleSection = EDITORIAL_SECTIONS.has(sectionRoute?.section);
  // Share the marker and settled v2 reads across exact and ordinary recovery.
  const jobCanonRequestMap = {};
  if (isRead && !articleSection) {
    const historical = await recoverSeededHistoricalJobRoute(url, sectionRoute, jobCanonRequestMap);
    if (historical) return historical;
  }
  const upstream = documentOriginUrl(request.url);
  if (!articleSection) upstream.hostname = origin; // rewrite Host only; path preserved

  async function readOrigin() {
    const jobDetail = JOB_DETAIL_RE.exec(url.pathname);
    const treeOnly = isRead && jobDetail !== null && !COMPANY_PREFIX_RE.test(jobDetail[1]);
    let response;
    for await (const pathname of sectionStoragePaths(url.pathname, sectionRoute, { treeOnly })) {
      upstream.pathname = pathname;
      response = await fetchOriginWithRetry(upstream, request, SHARD_ORIGIN_FETCH_CF);
      if (response.status !== 404) break;
    }
    return response;
  }

  let resp;
  let mirror = null;
  if (articleSection) {
    if (isRead) {
      const unit = `${sectionRoute.section}-${sectionRoute.locale}`;
      const mirrorState = await shardMirrorState(unit, url);
      if (mirrorState.kind !== 'live') {
        return shardMirrorUnavailable(request, url, mirrorState.kind === 'off' ? 'off' : 'pointer', unit);
      }
      mirror = mirrorState.pointer;
      const got = await fetchShardMirror(request, url, sectionRoute, mirror);
      if (got.kind === 'error') return shardMirrorUnavailable(request, url, got.cause, unit);
      if (got.kind === 'redirect') return got.response;
      if (got.kind === 'hit') return finishShardMirrorHit(request, url, ctx, got, mirror);
    }
    // A miss, or a method that is not served.
    resp = shardMirrorMissResponse(request);
  } else {
    try { resp = await readOrigin(); } catch { /* Handled below. */ }
    if (!resp) {
      // Every attempt timed out / threw — no origin response. Prefer a last-good
      // stale copy (stale-if-error) over an error page.
      if (request.method === 'GET') {
        const stale = await serveStaleOnError(url, 'origin-timeout');
        if (stale) return stale;
      }
      if (request.method !== 'GET') logEdgeFailure('origin-timeout', url);
      return new Response('Shard origin unavailable', {
        status: 503,
        headers: { 'Retry-After': '30' },
      });
    }
  }
  const localizedNotFound = mirror !== null;

  // Stale-if-error: origin answered but with a 5xx after retries. Serve the
  // last-good cached copy instead of propagating the error to crawler/user.
  if (request.method === 'GET' && resp.status >= 500) {
    const stale = await serveStaleOnError(url, `origin-${resp.status}`, { status: resp.status });
    if (stale) return stale;
  } else if (resp.status >= 500) {
    logUpstreamFailure(`origin-${resp.status}`, url, resp);
  }

  // Only consult the compact edge archive after the shard confirms the page is
  // absent, and before any 404 recovery can redirect a known job to a section
  // root. Static pages therefore retain their exact origin response and never
  // pay an archive lookup while the rollout is off.
  let expiredJobEdge = { kind: 'disabled' };
  if ((request.method === 'GET' || request.method === 'HEAD')
    && (resp.status === 404 || resp.status === 410)) {
    expiredJobEdge = await lookupExpiredJobEdgePage(request, url, sectionRoute);
    if (expiredJobEdge.kind === 'hit') return expiredJobEdge.response;
    // Once an active section has removed a page, a transient edge-dataset
    // failure must not let the old 301-to-section-root recovery turn that URL
    // into a soft-404. Prefer the last-good page for a reader, then preserve
    // the origin's definitive absence. Returning a synthetic 503 here made a
    // best-effort expired-job surface turn a burst of dead URLs into a burst
    // of router errors.
    if (expiredJobEdge.kind === 'unavailable') {
      if (request.method === 'GET') {
        const stale = await serveStaleOnError(url, 'expired-job-edge');
        if (stale) return stale;
      } else {
        logEdgeFailure('expired-job-edge', url);
      }
      const page = renderNotFoundPage(url.pathname, recoveryLocale, sectionRoute, { force: localizedNotFound });
      return new Response(request.method === 'HEAD' ? null : page, {
        status: resp.status,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Language': recoveryLocale,
          'Cache-Control': JOB_NOT_FOUND_CACHE_CONTROL,
        },
      });
    }
  }

  // Healthy HEAD aliases must resolve before returning the origin response.
  // Origin 404s share the GET/HEAD recovery chain below.
  if (request.method === 'HEAD' && resp.status === 200) {
    const queryRedirect = await recoverOrphanQueryAlias(url, origin, resp.status === 200);
    if (queryRedirect) return queryRedirect;
    const employerRedirect = await recoverEmployerProfileAlias(url, origin);
    if (employerRedirect) return employerRedirect;
  }

  // Stamp Cache-Control on successful GETs, and store an APEX-KEYED copy in the
  // colo cache for the over-cap/stale-if-error fail-open path. Body buffered ONCE
  // via arrayBuffer and reused — no clone()/stream tee (the #1791/#1814 deadlock
  // class). Query-string URLs are skipped: not canonical.
  let body = null;
  if (request.method === 'GET' && resp.status === 200) {
    try {
      ({ resp, body } = await readShardBodyWithRetry(
        resp,
        upstream,
        request,
        { ...SHARD_ORIGIN_FETCH_CF },
      ));
    } catch {
      const stale = await serveStaleOnError(url, 'origin-body');
      if (stale) return stale;
      return new Response('Shard origin body unavailable', {
        status: 503,
        headers: { 'Retry-After': '30' },
      });
    }
    if (resp.status >= 500) {
      const stale = await serveStaleOnError(url, `origin-${resp.status}`, { status: resp.status });
      if (stale) return stale;
    }
    if (resp.status === 200 && body !== null) {
      // Append-only origins can retain a generic 200 compat bridge at an exact
      // alias. A catalog-declared identity wins over that stale page, but an
      // unavailable catalog must not break an otherwise healthy canonical 200.
      const queryRedirect = await recoverOrphanQueryAlias(url, origin, true);
      if (queryRedirect) return queryRedirect;
      const employerRedirect = await recoverEmployerProfileAlias(url, origin);
      if (employerRedirect) return employerRedirect;
      const headers = new Headers(resp.headers);
      const cachePolicy = determineCachePolicy(request, url);
      if (cachePolicy) {
        headers.set('Cache-Control', cachePolicy.cacheControl);
      } else {
        headers.set('Cache-Control', `public, max-age=${CACHE_MAX_AGE}, s-maxage=${CACHE_MAX_AGE}`);
      }
      storeLastGoodCopy(request, url, ctx, body, resp.headers);
      return new Response(body, { status: 200, statusText: resp.statusText, headers });
    }
  }

  // GitHub Pages 301s a dir path without trailing slash to the slash form. If
  // that Location is absolute on the hidden origin host, rewrite it back to the
  // public apex so the user never leaves frontaliereticino.ch and the origin
  // host is never exposed. This runs after body-read recovery so a retry that
  // changes 200 into a redirect receives the same host-sanitization.
  const loc = resp.headers.get('location');
  if (loc) {
    let locUrl = null;
    try {
      locUrl = new URL(loc, upstream); // resolves relative Locations too
    } catch {
      locUrl = null; // non-URL Location header → leave untouched
    }
    if (locUrl && locUrl.hostname === origin) {
      locUrl.pathname = sectionShardPublicPath(locUrl.pathname, sectionRoute);
      locUrl.hostname = url.hostname; // public apex
      restoreRedirectQuery(locUrl, upstream, url);
      const headers = new Headers(resp.headers);
      headers.set('location', locUrl.toString());
      return new Response(resp.body, {
        status: resp.status,
        statusText: resp.statusText,
        headers,
      });
    }
  }

  // Article identity and destination verification use GET subrequests for
  // both methods, so a HEAD must advertise the same permanent redirect.
  if ((request.method === 'GET' || request.method === 'HEAD') && (resp.status === 404 || resp.status === 410)) {
    const articleRedirect = await recoverArticleAlias(url);
    if (articleRedirect) return articleRedirect;
  }

  // Canton-drift recovery: upgrade a job-detail orphan 404 with a known slug to a
  // real HTTP 301 (full link-equity transfer) instead of the soft-404+JS path.
  // HEAD uses the same registry and GET destination probes as GET: otherwise
  // the exact same legacy URL advertises a 301 to users but a 404 to HEAD clients.
  // Unknown slugs still fall through to the soft 404 below.
  let negativeAliasCacheCandidate = false;
  let jobAliasCacheKey = null;
  let jobCanonMarkerUnavailable = false;
  if ((request.method === 'GET' || request.method === 'HEAD') && resp.status === 404) {
    const queryRedirect = await recoverOrphanQueryAlias(url, origin);
    if (queryRedirect) return queryRedirect;
    const employerRedirect = await recoverEmployerProfileAlias(url, origin);
    if (employerRedirect) return employerRedirect;
    const fuelStationRedirect = await recoverFuelStationAlias(url, origin);
    if (fuelStationRedirect) return fuelStationRedirect;
    // Read the uncached release marker before the internal alias cache. The
    // build id namespaces cached redirects and both map shards. An unavailable
    // marker is distinct from a valid map miss: skip job-alias cache/map and
    // registry heuristics, then keep the localized 404 uncacheable.
    const jobCanonMarker = JOB_DETAIL_RE.test(url.pathname)
      ? jobCanonRequestMap.marker ?? await fetchJobRecoveryMarker(jobCanonRequestMap)
      : null;
    const jobCanonBuildId = jobCanonMarker?.kind === 'available' ? jobCanonMarker.buildId : null;
    if (jobCanonMarker?.kind === 'unavailable') {
      jobCanonMarkerUnavailable = true;
      // When an origin 404 needs alias recovery, let its refresh owner retry
      // on the next request. Concurrent readers cannot clear this failure.
      if (jobCanonRequestMap.markerFailureMemo && jobCanonRequestMap.markerFailureMemo === jobRecoveryMarkerMemo) {
        jobRecoveryMarkerMemo = undefined;
      }
      logJobCanonMarkerUnavailable(jobCanonMarker);
    }
    if (jobCanonMarker?.kind === 'available') {
      jobAliasCacheKey = jobAliasCacheKeyForUrl(url, recoveryLocale, jobCanonBuildId);
      const cachedJobAliasResponse = await readJobAliasCacheResult(
        request,
        url,
        recoveryLocale,
        sectionRoute,
        jobAliasCacheKey,
      );
      if (cachedJobAliasResponse) return cachedJobAliasResponse;
      const redirect = await recoverCantonDriftOrphan(
        url,
        recoveryLocale,
        jobAliasCacheKey,
        ctx,
        jobCanonBuildId,
        jobCanonRequestMap,
      );
      if (redirect === CANTON_DRIFT_CANONICAL_NULL) negativeAliasCacheCandidate = true;
      else if (redirect) return redirect;
    }
    // Company-looking job-detail URLs only reach these fallbacks after the
    // release-versioned map confirms a miss. Without that ownership check, a
    // real job slug beginning with a company prefix could be misclassified.
    if (jobCanonMarker?.kind !== 'unavailable') {
      const companyRedirect = recoverCrossLocaleCompanyPrefix(url, recoveryLocale);
      if (companyRedirect) return companyRedirect;
      // #3015: already-correct-prefix company hub that was pruned from the build —
      // guarded (redirectTargetIsLive) 301 to the canton section root.
      const prunedHubRedirect = await recoverPrunedCompanyHub(url, recoveryLocale, origin);
      if (prunedHubRedirect) return prunedHubRedirect;
    }
    const paginationRedirect = recoverLegacyPagination(url);
    if (paginationRedirect) return paginationRedirect;
    // Last resort: a registry-known job-detail slug may use the live canton
    // root. Unknown slugs (and unknown `ricerca-*` clusters) stay 404.
    const missingJobRedirect = jobCanonMarker?.kind === 'available'
      ? await recoverMissingJobToCantonRoot(url, origin, jobCanonBuildId, jobCanonRequestMap)
      : null;
    if (missingJobRedirect) return missingJobRedirect;
  }

  // Stamp Cache-Control on 404s too so crawler re-fetches of dead URLs are
  // absorbed by the edge instead of re-invoking the Worker.
  if ((request.method === 'GET' || request.method === 'HEAD') && resp.status === 404) {
    if (negativeAliasCacheCandidate && !jobCanonMarkerUnavailable) {
      storeJobAliasCacheResult(ctx, jobAliasCacheKey, { kind: 'not-found' }, JOB_ALIAS_NEGATIVE_CACHE_TTL);
    }
    // Localized body (see renderNotFoundPage). Fresh headers: the origin's
    // Content-Length/ETag describe the Italian 404.html, not this document.
    const negativeCacheControl = jobCanonMarkerUnavailable ? 'no-store'
      : articleSection ? CORPUS_NOT_FOUND_CACHE_CONTROL : JOB_NOT_FOUND_CACHE_CONTROL;
    const page = renderNotFoundPage(url.pathname, recoveryLocale, sectionRoute, { force: localizedNotFound });
    if (page !== null) {
      const headers = new Headers({
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Language': recoveryLocale,
        'Cache-Control': negativeCacheControl,
      });
      if (mirror) headers.set(SHARD_MIRROR_HEADER, `${mirror.unit}@${mirror.release}`);
      if (negativeAliasCacheCandidate && jobAliasCacheKey) {
        headers.set(JOB_ALIAS_CACHE_DIAGNOSTIC_HEADER, 'miss');
      }
      if (jobCanonMarkerUnavailable) headers.set(JOB_CANON_MARKER_UNAVAILABLE_HEADER, '1');
      return new Response(request.method === 'HEAD' ? null : page, {
        status: 404,
        headers,
      });
    }
    const headers = new Headers(resp.headers);
    headers.set('Cache-Control', negativeCacheControl);
    if (mirror) headers.set(SHARD_MIRROR_HEADER, `${mirror.unit}@${mirror.release}`);
    if (jobCanonMarkerUnavailable) {
      headers.delete('Location');
      headers.delete('Retry-After');
      headers.delete(JOB_ALIAS_CACHE_DIAGNOSTIC_HEADER);
      headers.set(JOB_CANON_MARKER_UNAVAILABLE_HEADER, '1');
    }
    return new Response(resp.body, { status: 404, statusText: resp.statusText, headers });
  }

  return resp;
}

// ── Stale SRI on stable asset names (production outage 2026-10-08) ───────────
// #12075 wrote `integrity` on <script>/<link> tags that point at
// cdn.frontaliereticino.ch/assets/*, whose file names are NOT content-addressed.
// The early CDN push of the next build overwrites those files hours before its
// HTML is published, so the HTML still live pins bytes the CDN no longer serves
// and the browser blocks every script ("Failed to find a valid digest in the
// 'integrity' attribute"). The build stops emitting the attribute (#12340), but
// HTML already published — Pages, the locale shards, the append-only section
// shards — keeps it until each page is rebuilt. Dropping the attribute at the
// edge is what unblocks those pages now. Scope: first-party /assets/ URLs only,
// third-party integrity is left alone. Safe to delete once no published HTML
// carries `integrity` on a first-party asset tag.
export const FIRST_PARTY_ASSET_URL_RE =
  /^(?:(?:https?:)?\/\/(?:[a-z0-9-]+\.)*frontaliereticino\.ch)?\/assets\//i;

export const staleAssetIntegrityHandler = {
  element(element) {
    const ref = element.getAttribute('src') || element.getAttribute('href') || '';
    if (FIRST_PARTY_ASSET_URL_RE.test(ref)) element.removeAttribute('integrity');
  },
};

/**
 * Fail-open by construction: any response that is not a GET HTML body, any
 * partial (206) response, any runtime without HTMLRewriter (the vitest suite)
 * and any thrown error return the router's response untouched.
 *
 * A 206 is a byte range of the stored representation, not an HTML document:
 * the edge cache slices the gzip stream it holds, so decoding the slice for the
 * rewriter "ended prematurely" and the Worker threw while streaming (issue
 * 13018: every sampled exception carried a Range header). The try/catch below
 * cannot see that error, because transform() returns before the body is read;
 * and a rewritten range would no longer match the offsets in Content-Range.
 */
export function stripStaleAssetIntegrity(request, response) {
  try {
    const Rewriter = globalThis.HTMLRewriter;
    if (typeof Rewriter !== 'function') return response;
    if (request.method !== 'GET' || !response || !response.body) return response;
    if (response.status === 206 || response.headers.has('Content-Range')) return response;
    const contentType = response.headers.get('Content-Type') || '';
    if (!/^text\/html\b/i.test(contentType)) return response;
    const rewriter = new Rewriter().on('script[integrity], link[integrity]', staleAssetIntegrityHandler);
    const injectApiBase = shouldInjectArticlesApiBase(request, response);
    // Same single pass: one more selector on the same rewriter per injection.
    if (injectApiBase) rewriter.on('head', createArticlesApiBaseHeadHandler());
    if (shouldInjectAgentSearchMeta(request, response)) rewriter.on('head', createAgentSearchHeadHandler());
    const rewritten = rewriter.transform(response);
    // Only the article sections (whose pages the SPA empties without the
    // script) lose their validators; every other page keeps them as today.
    // The agent search tags need no such care: a 304 into a copy without
    // them costs an agent nothing it cannot read from llms.txt.
    if (!injectApiBase || !isArticleSectionPath(new URL(request.url).pathname)) return rewritten;
    const headers = new Headers(rewritten.headers);
    headers.delete('ETag');
    headers.delete('Last-Modified');
    return new Response(rewritten.body, {
      status: rewritten.status,
      statusText: rewritten.statusText,
      headers,
    });
  } catch {
    return response;
  }
}

// ── Cache state for the browser ─────────────────────────────────────────────
// JavaScript cannot read `cf-cache-status`, but it can read a Server-Timing
// entry of the navigation: this is what tells a TTFB spent on a cache miss from
// one spent on the network. The value is Cloudflare's status in lower case,
// `stale` for the last-good copy (its stored headers still carry the status of
// the moment it was saved), `r2` for the editorial mirror, `none` when the page
// has no status to report. A 304 carries it too, or the browser would keep the
// state of the first visit; it has no Content-Type, so the path says it is a page.
export function withCacheServerTiming(request, response) {
  try {
    if (request.method !== 'GET') return response;
    const isPage = response.status === 304
      ? isDocumentPath(new URL(request.url).pathname)
      : response.status === 200 && /^text\/html\b/i.test(response.headers.get('Content-Type') || '');
    if (!isPage) return response;
    const state = response.headers.has('X-Served-Stale')
      ? 'stale'
      : response.headers.get('cf-cache-status') || (response.headers.has(SHARD_MIRROR_HEADER) ? 'r2' : 'none');
    const timed = new Response(response.body, response);
    timed.headers.append('Server-Timing', `fte-cache;desc="${state.toLowerCase()}"`);
    return timed;
  } catch {
    return response;
  }
}

// ── Corpus API base for the browser (recovery, 2026-11-29) ──────────────────
// The client reads `window.__ARTICLES_API_BASE__` (services/articlesApiBase.ts)
// before falling back to a host that is not reachable from the browser, and
// article pages are emptied when that fetch fails. With the switch on, the
// Worker puts a one-line inline script as the FIRST child of <head> of the
// apex HTML it already rewrites; the script only sets the global when nothing
// defined it before, so a second injection is harmless. With
// the switch off (setArticlesApiBaseInjectionForTests(false)) nothing here
// runs and the pipeline is byte-identical to the one above. The published
// JSON read endpoint is on the CDN, separate from the corpus Pages host.
export const ARTICLES_API_BASE_INJECTION_ENABLED = true;
export const ARTICLES_API_BASE_INJECTED_URL = `${CDN_BASE}/edge/articles-api`;
const ARTICLES_API_BASE_APEX_HOST = 'frontaliereticino.ch';

let articlesApiBaseInjectionForTests = ARTICLES_API_BASE_INJECTION_ENABLED;

export function isArticlesApiBaseInjectionActive() {
  return articlesApiBaseInjectionForTests;
}

/** Test seam: switch the injection; no argument restores the production value. */
export function setArticlesApiBaseInjectionForTests(enabled = ARTICLES_API_BASE_INJECTION_ENABLED) {
  articlesApiBaseInjectionForTests = Boolean(enabled);
}

export function articlesApiBaseScriptTag(base = ARTICLES_API_BASE_INJECTED_URL) {
  return `<script>window.__ARTICLES_API_BASE__=window.__ARTICLES_API_BASE__||${JSON.stringify(base)}</script>`;
}

/**
 * One handler per response: the rewriter matches every `head` start tag (it
 * builds no tree, so a `<head>` inside <svg>/<template> would match too), and
 * only the first one may receive the script.
 */
export function createArticlesApiBaseHeadHandler() {
  let injected = false;
  return {
    element(element) {
      if (injected) return;
      injected = true;
      element.prepend(articlesApiBaseScriptTag(), { html: true });
    },
  };
}

/** Only a complete apex GET 200 HTML document: never 206/3xx/4xx/5xx or HEAD. */
function isApexGet200(request, response) {
  if (request.method !== 'GET' || response.status !== 200) return false;
  try {
    return new URL(request.url).hostname === ARTICLES_API_BASE_APEX_HOST;
  } catch {
    return false;
  }
}

export function shouldInjectArticlesApiBase(request, response) {
  return isArticlesApiBaseInjectionActive() && isApexGet200(request, response);
}

// ── Agent search announcement (2026-12-21) ──────────────────────────────────
// The tags Cloudflare's "Search for Agents" would inject, pointing at the
// site's own endpoint (Worker frontaliere-agent-search, routes
// /.well-known/search* and /opensearch.xml) instead of the paid AI Search
// one: the owner's rule is no additional spend. Appended at the END of <head>
// of every apex HTML page the rewriter already handles, so they never move
// the articles-API script, which must stay first. Turn this off together
// with AGENT_SEARCH_ENABLED in infra/cloudflare-agent-search/wrangler.toml.
export const AGENT_SEARCH_META_ENABLED = true;
export const AGENT_SEARCH_ENDPOINT_TEMPLATE = 'https://frontaliereticino.ch/.well-known/search?q={query}';
export const AGENT_SEARCH_HEAD_HTML = [
  '<meta name="agent:instructions" content="Search the articles, canton news, glossary and guides of this site (Swiss-Italian cross-border work, taxes, pensions, health insurance, permits) in Italian, English, German or French: GET agent:endpoint with {query} replaced by URL-encoded keywords, or send QUERY with a text/plain body. Results are Markdown with each page URL.">',
  `<meta name="agent:endpoint" content="${AGENT_SEARCH_ENDPOINT_TEMPLATE}">`,
  '<meta name="agent:method" content="GET">',
  '<meta name="agent:documentation" content="https://frontaliereticino.ch/llms.txt">',
  '<link rel="search" type="application/opensearchdescription+xml" title="Frontaliere Ticino" href="https://frontaliereticino.ch/opensearch.xml">',
].join('');

let agentSearchMetaForTests = AGENT_SEARCH_META_ENABLED;

export function isAgentSearchMetaActive() {
  return agentSearchMetaForTests;
}

/** Test seam: switch the tags; no argument restores the production value. */
export function setAgentSearchMetaForTests(enabled = AGENT_SEARCH_META_ENABLED) {
  agentSearchMetaForTests = Boolean(enabled);
}

/** One handler per response, first `head` only (see createArticlesApiBaseHeadHandler). */
export function createAgentSearchHeadHandler() {
  let injected = false;
  return {
    element(element) {
      if (injected) return;
      injected = true;
      element.append(AGENT_SEARCH_HEAD_HTML, { html: true });
    },
  };
}

export function shouldInjectAgentSearchMeta(request, response) {
  return isAgentSearchMetaActive() && isApexGet200(request, response);
}

/** Article sections: corpus cantons (R2) plus articolifrontaliere / articolisvizzera, root, hubs and articles, 4 locales. */
export function isArticleSectionPath(pathname) {
  if (matchCorpusSection(pathname)) return true;
  const route = matchSection(pathname);
  return !!route && (route.section === 'articolifrontaliere' || route.section === 'articolisvizzera');
}

/**
 * With the injection on, an article-section document is always answered in
 * full (no 304 into a copy without the script). Every other page keeps its
 * conditional headers exactly as before.
 */
export function withoutConditionalHeaders(request) {
  try {
    if (!isArticlesApiBaseInjectionActive() || request.method !== 'GET') return request;
    const url = new URL(request.url);
    if (url.hostname !== ARTICLES_API_BASE_APEX_HOST || !isDocumentPath(url.pathname)) return request;
    if (!isArticleSectionPath(url.pathname)) return request;
    if (!request.headers.has('If-None-Match') && !request.headers.has('If-Modified-Since')) return request;
    const headers = new Headers(request.headers);
    headers.delete('If-None-Match');
    headers.delete('If-Modified-Since');
    return new Request(request, { headers });
  } catch {
    return request;
  }
}

async function fetchPublicConfigSnapshot() {
  const upstream = await fetch(PUBLIC_CONFIG_FUNCTION_ENDPOINT, {
    method: 'GET',
    // The body is buffered below before it is handed back to the visitor.
    // Request identity bytes so the Workers runtime does not have to decode a
    // gzip stream while arrayBuffer() is reading it; a truncated compressed
    // response would otherwise throw outside the upstream HTTP status path and
    // become an edge-generated 5xx (the same failure class guarded in
    // fetchOriginOnce()).
    headers: { Accept: 'application/json', 'Accept-Encoding': 'identity' },
    // Cloudflare caches this JSON subrequest according to the function's
    // Cache-Control directives, including no-store on its fail-open response.
    // The URL is constant, so incoming query strings cannot fragment the key.
    cf: { cacheEverything: true },
  });

  // A public-config response is deliberately small. Read it before returning
  // from the Worker so a connection that dies after the headers cannot turn
  // into an uncaught streaming exception and an edge-generated 5xx.
  const body = upstream.status >= 500 ? null : await upstream.arrayBuffer();
  return {
    body,
    headers: new Headers(upstream.headers),
    status: upstream.status,
    statusText: upstream.statusText,
  };
}

function publicConfigResponseFromSnapshot(snapshot) {
  if (snapshot.status >= 500) return null;
  const headers = new Headers(snapshot.headers);
  // The zone can raise the upstream browser TTL. Require revalidation at the client.
  const restrictsSharedCaching = (headers.get('Cache-Control') ?? '')
    .split(',')
    .some((directive) => /^\s*(?:no-store|private)\s*(?:=|$)/i.test(directive));
  if (snapshot.status === 200 && !restrictsSharedCaching) {
    headers.set('Cache-Control', 'public, max-age=0, s-maxage=300, must-revalidate');
  }
  return new Response(snapshot.body?.slice(0) ?? null, {
    status: snapshot.status,
    statusText: snapshot.statusText,
    headers,
  });
}

function publicConfigFailOpenResponse() {
  return new Response('{}', {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}

function publicConfigUnavailableResponse(url) {
  logEdgeFailure('public-config', url);
  return publicConfigFailOpenResponse();
}

async function fetchAstraRoadEventsSnapshot() {
  const upstream = await fetch(ASTRA_ROAD_EVENTS_FUNCTION_ENDPOINT, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'Accept-Encoding': 'identity',
      'User-Agent': 'data-check/1.0',
    },
    cf: { cacheEverything: true },
  });
  const body = upstream.status >= 500 ? null : await upstream.arrayBuffer();
  return {
    body,
    headers: new Headers(upstream.headers),
    status: upstream.status,
    statusText: upstream.statusText,
  };
}

function publicAstraRoadEventsResponseFromSnapshot(snapshot) {
  if (snapshot.status !== 200 || !snapshot.body) return null;
  const headers = new Headers(snapshot.headers);
  const restrictsSharedCaching = (headers.get('Cache-Control') ?? '')
    .split(',')
    .some((directive) => /^\s*(?:no-store|private)\s*(?:=|$)/iu.test(directive));
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(snapshot.body));
  } catch {
    return null;
  }
  const freshPayload = payload?.status === 'fresh' && Array.isArray(payload.events);
  const unknownPayload = payload?.status === 'unknown' && payload.events === null;
  const cacheable = snapshot.status === 200 && !restrictsSharedCaching
    && payload?.schemaVersion === 1 && (freshPayload || unknownPayload);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', cacheable
    ? 'public, max-age=0, s-maxage=300, must-revalidate'
    : 'no-store');
  return new Response(snapshot.body.slice(0), {
    status: snapshot.status,
    statusText: snapshot.statusText,
    headers,
  });
}

function publicAstraRoadEventsFailOpenResponse() {
  return new Response(JSON.stringify({ schemaVersion: 1, status: 'unknown', events: null }), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function publicAstraRoadEventsUnavailableResponse(url) {
  logEdgeFailure('astra-road-events', url);
  return publicAstraRoadEventsFailOpenResponse();
}

export async function servePublicAstraRoadEvents(request) {
  const url = new URL(request.url);
  if (request.method !== 'GET') {
    return new Response('Method not allowed', {
      status: 405,
      headers: { Allow: 'GET', 'Cache-Control': 'no-store' },
    });
  }
  try {
    const snapshot = await fetchAstraRoadEventsSnapshot();
    if (snapshot.status !== 200) {
      logEdgeFailure('astra-road-events', url, { status: snapshot.status });
      return publicAstraRoadEventsFailOpenResponse();
    }
    return publicAstraRoadEventsResponseFromSnapshot(snapshot) || publicAstraRoadEventsFailOpenResponse();
  } catch {
    return publicAstraRoadEventsUnavailableResponse(url);
  }
}

/**
 * 2026-11-17: Workers Logs reported "The Workers runtime canceled this request because it detected that your Worker's code had hung and would never generate a response"; all 50 sampled events had trigger "GET /api/public-config/".
 * A module-level promise made requests await I/O started in another request context; if that request ended or was canceled before the I/O resolved, its waiters could hang.
 * Keep each fetch in its own request context. Cloudflare's edge cache on the subrequest (`cf: { cacheEverything: true }`) remains responsible for deduplicating upstream access.
 */
export async function servePublicConfig(request) {
  const url = new URL(request.url);
  if (request.method !== 'GET') {
    return new Response('Method not allowed', {
      status: 405,
      headers: { Allow: 'GET', 'Cache-Control': 'no-store' },
    });
  }

  try {
    const snapshot = await fetchPublicConfigSnapshot();
    if (snapshot.status >= 500) {
      logEdgeFailure('public-config', url, { status: snapshot.status });
      return publicConfigFailOpenResponse();
    }
    return publicConfigResponseFromSnapshot(snapshot) || publicConfigFailOpenResponse();
  } catch {
    return publicConfigUnavailableResponse(url);
  }
}

export const router = {
  async fetch(request, _env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === PUBLIC_CONFIG_PATH) {
      return servePublicConfig(request);
    }
    if (url.pathname === ASTRA_ROAD_EVENTS_PATH) {
      return servePublicAstraRoadEvents(request);
    }

    const socialRedirect = await socialRedirectResponse(request, url);
    if (socialRedirect) return socialRedirect;

    // Apex legacy aliases (localized roots, the old malformed nav token and
    // the retired 5x1000 calculator) must be answered before the default
    // Pages passthrough. Without this branch those paths bypass the Worker and
    // remain 404/soft-404 URLs even though their target/status is deterministic.
    const apexLegacy = apexLegacyResponse(url);
    if (apexLegacy) return apexLegacy;

    // One-click unsubscribe (job-alert + cold-outreach): transparently proxy to
    // the matching Cloud Function, preserving method + query + body so the RFC
    // 8058 one-click POST works and the public URL stays on the sending domain.
    // Runs BEFORE the locale logic (these paths are not locale prefixes, so they
    // would otherwise fall through to the apex passthrough → GitHub Pages 404).
    const unsubOrigin = unsubProxyOrigin(url.pathname);
    if (unsubOrigin) {
      // The address and the credential leave the URL here and travel as a header
      // (#5746) — see PRIVATE_UNSUB_PARAMS above for why this hop and not the
      // link itself, and why not the body or the fragment.
      const { publicParams, privateParams } = splitPrivateUnsubParams(url.searchParams);
      const privateQuery = privateParams.toString();
      const upstream = new URL(unsubOrigin);
      upstream.search = publicParams.toString(); // alertId/uid/c/action/format only
      // Taken BEFORE the first fetch consumes the body, and only when there is
      // something to replay: a one-click POST's body can be read once, and the
      // legacy replay below needs its own copy.
      const legacySource = privateQuery ? request.clone() : null;
      try {
        // new Request(url, request) copies method/headers/body; the upstream host
        // comes from `url` (the Cloud Function ignores the forwarded Host).
        const forwarded = new Request(upstream.toString(), request);
        // Set from the URL we just stripped, or removed outright: the Worker is
        // the ONLY source of this header. A client-supplied one would grant
        // nothing (the upstream verifies whatever it is handed, exactly as it
        // does a query string) but it would make the header's provenance a
        // question, and there is no reason to have one.
        if (privateQuery) forwarded.headers.set(PRIVATE_PARAMS_HEADER, privateQuery);
        else forwarded.headers.delete(PRIVATE_PARAMS_HEADER);
        const response = await fetch(forwarded);
        // Legacy replay, for the minutes where deploy-worker.yml has landed and
        // deploy-cloud-functions.yml has not: an upstream that read the header
        // says so, and one that did not gets the request it has always
        // understood rather than telling somebody their unsubscribe link is
        // invalid. Both halves live ⇒ the acknowledgement is always there ⇒ this
        // branch is unreachable, so a genuinely bad credential is refused
        // without a second, logged, full-URL round trip.
        if (
          !legacySource
          || !LEGACY_REPLAY_STATUSES.has(response.status)
          || response.headers.get(PRIVATE_PARAMS_ACK_HEADER)
        ) {
          logUpstreamFailure('unsubscribe', url, response);
          return response;
        }
        const legacyUpstream = new URL(unsubOrigin);
        legacyUpstream.search = url.search; // carry alertId/email/token/action or c/t
        const replayResponse = await fetch(new Request(legacyUpstream.toString(), legacySource));
        logUpstreamFailure('unsubscribe-legacy', url, replayResponse);
        return replayResponse;
      } catch {
        return edgeFailureResponse(url, 'unsubscribe', 'Unsubscribe service temporarily unavailable', {
          'Retry-After': '30',
        });
      }
    }

    // Apple Pay verification — repository-first, Cloudflare fallback. This
    // path is intentionally outside EDGE_PUSHED_FILES: that table prefers R2
    // for freshness, while Apple Pay must prefer the committed repository file.
    const applePayResponse = await serveApplePayDomainVerificationFile(request, url);
    if (applePayResponse) return applePayResponse;

    // Pushable-origin edge files (issue #4881 Fase 3) — exact apex paths, not
    // locale/section prefixed, so (like the unsub proxy above) must be
    // checked before the locale/section dispatch or they'd fall through
    // unmatched. servePushedEdgeFile fails open (returns null) on any R2
    // miss/timeout/error, so this is a pure addition: nothing changes for a
    // path that never had a fast R2-published copy.
    const pushedEdgeResponse = await servePushedEdgeFile(url.pathname);
    if (pushedEdgeResponse) return pushedEdgeResponse;

    // Corpus sitemaps (sitemap-cantons.xml + sitemap-articles-<canton>.xml):
    // one regex-validated rule instead of an exact EDGE_PUSHED_FILES entry per
    // canton. Disjoint from the table above (canton ids only), so the order
    // between the two changes nothing.
    const corpusEdgeFile = await serveCorpusEdgeFile(request, url, ctx);
    if (corpusEdgeFile) return corpusEdgeFile;

    // Retired paths (issue #5369 §4) — 301 to a substitute, or 410 Gone. Must
    // run BEFORE matchSection: every one of these lives under a section prefix,
    // so matchSection would hand it to the append-only shard, which still holds
    // the withdrawn article and serves it 200 `index, follow`. Synchronous table
    // lookup, no subrequest — nothing about a retirement needs the origin's
    // opinion, and asking for it is exactly how the defect survived six days.
    // Placed AFTER servePushedEdgeFile because the two sets are disjoint by
    // construction (apex files vs. section paths) and that keeps the existing
    // fail-open ordering untouched.
    if (url.pathname.startsWith(`${LAST_GOOD_PATH_PREFIX}/`)) {
      return new Response('Not found\n', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }

    const retiredResponse = retiredEdgeResponse(url);
    if (retiredResponse) return retiredResponse;

    // Canton article sections served by the corpus from R2 (see the CORPUS-OWNED
    // ARTICLE SECTIONS block). BEFORE matchSection for symmetry with the shard
    // sections, although the two prefix sets are disjoint (tested). Fail-closed:
    // null for any section the registry does not declare `live`/`retired`, so
    // those paths fall through to exactly the handling they had before.
    const corpusSection = await serveCorpusSection(request, url, ctx);
    if (corpusSection) return corpusSection;

    const borderWait = await serveBorderWaitEdge(request, url);
    if (borderWait) return borderWait;

    // The /video/ pages, R2 only (see the VIDEO SECTION block).
    const videoSection = await serveVideoSection(request, url, ctx);
    if (videoSection) return videoSection;

    // The apex wildcard routes query variants of the three legacy locale HTML
    // aliases through this Worker too. Keep those variants on the apex Pages
    // origin: the locale shards do not contain /<locale>.html, and the existing
    // exact routes intentionally send only the bare paths to the shard.
    if (url.search && /^\/(?:en|de|fr)\.html$/u.test(url.pathname)) {
      try {
        const response = await fetchOriginWithRetry(url, request);
        logUpstreamFailure('apex-locale-html', url, response);
        return response;
      } catch {
        return edgeFailureResponse(url, 'apex-locale-html', 'Origin unavailable');
      }
    }

    // Section shard — checked BEFORE the locale match so an /en|/de|/fr section
    // path (e.g. /en/find-jobs-ticino/..., /en/find-jobs-zurich/...) resolves to
    // its carved-out section shard, instead of origin-{loc}. Each section's IT
    // prefix reaches the Worker via its own wrangler route; the apex wildcard
    // also brings other IT paths through the !match passthrough below.
    const sec = matchSection(url.pathname);
    if (sec) {
      const layoutProbeKey = `__frontaliere_${sec.section}_tree_layout`;
      const genericLayoutProbe = url.searchParams.get('__frontaliere_section_tree_layout') === 'hash-v1'
        && url.searchParams.get('section') === sec.section;
      if (
        (url.pathname === sec.prefix || url.pathname === `${sec.prefix}/`)
        && (genericLayoutProbe || url.searchParams.get(layoutProbeKey) === 'hash-v1')
        && (await sectionTreeLayoutReader.sections()).has(sec.section)
      ) {
        const headers = {
          'cache-control': 'no-store',
          'x-frontaliere-section-tree-layout': 'hash-v1',
          'x-frontaliere-section': sec.section,
          [`x-frontaliere-${sec.section}-tree-layout`]: 'hash-v1',
        };
        return new Response(null, {
          status: 204,
          headers,
        });
      }
      const origin = EDITORIAL_SECTIONS.has(sec.section) ? null : SECTION_ORIGIN[sec.section][sec.locale];
      return serveShard(request, url, origin, sec.locale, ctx, sec);
    }

    const match = url.pathname.match(LOCALE_RE);

    if (!match) {
      // IT + shared paths (home, sitemaps, robots, rss, favicon, ...) use the
      // original apex origin. EDGE_PUSHED_FILES and registered section paths
      // have already been handled above; unknown/look-alike paths retain the
      // Pages answer. The outer response filter removes stale first-party SRI
      // from HTML. The timeout+retry guard mirrors the shard-origin layer. No
      // cf caching opts: this passthrough must respect the zone's cache rules.
      // Documents and sitemaps keep a last-good copy, as serveShard does: on
      // 2026-10-28 this path answered 503 with nothing to fall back on.
      try {
        const upstream = documentOriginUrl(url);
        const response = await fetchOriginWithRetry(upstream, request);
        if (request.method === 'GET' && response.status >= 500) {
          const stale = await serveStaleOnError(url, `apex-${response.status}`, { status: response.status });
          if (stale) return stale;
        } else if (response.status >= 500) {
          logUpstreamFailure(`apex-${response.status}`, url, response);
        }
        if ((request.method === 'GET' || request.method === 'HEAD') && (response.status === 404 || response.status === 200)) {
          const redirect = await recoverOrphanQueryAlias(url, url.hostname, response.status === 200);
          if (redirect) return redirect;
          const employerRedirect = await recoverEmployerProfileAlias(url, url.hostname);
          if (employerRedirect) return employerRedirect;
          if (response.status === 404) {
            const fuelStationRedirect = await recoverFuelStationAlias(url, url.hostname);
            if (fuelStationRedirect) return fuelStationRedirect;
          }
          // Blog images live on the CDN only; old absolute apex references 404.
          if (response.status === 404 && url.pathname.startsWith('/images/blog/')) {
            return Response.redirect(new URL(url.pathname, CDN_BASE).toString(), 301);
          }
        }
        if (request.method === 'GET' && response.status === 200 && APEX_STALE_PATH_RE.test(url.pathname)) {
          const { resp, body } = await readShardBodyWithRetry(response, upstream, request);
          if (resp.status >= 500) {
            const stale = await serveStaleOnError(url, `apex-${resp.status}`, { status: resp.status });
            if (stale) return stale;
          }
          if (resp.status !== 200 || body === null) return withVisitorQuery(resp, upstream, url);
          storeLastGoodCopy(request, url, ctx, body, resp.headers);
          return new Response(body, { status: 200, statusText: resp.statusText, headers: resp.headers });
        }
        return withVisitorQuery(response, upstream, url);
      } catch {
        if (request.method === 'GET') {
          const stale = await serveStaleOnError(url, 'apex-timeout');
          if (stale) return stale;
        } else {
          logEdgeFailure('apex-timeout', url);
        }
        return new Response('Origin unavailable', {
          status: 503,
          headers: { 'Retry-After': '30', 'Cache-Control': 'no-store' },
        });
      }
    }

    // Locale shard (en|de|fr): rewrite the upstream Host to origin-{loc} and run
    // the shared shard pipeline. match[1] is the request's locale, used to keep
    // any 404→301 recovery within-locale.
    return serveShard(request, url, SHARD_ORIGIN[match[1]], match[1], ctx);
  },
};

// sitemap-new-jobs.xml must never carry a row past its 72-hour window, whichever
// layer produced the answer: the R2 copy (already pruned in servePushedEdgeFile),
// the origin passthrough when R2 is down or has no object, or a last-good copy
// served on an origin error. So the window is applied once more at the outer
// layer, to every 200 GET answer for this path. Only a 200 is touched: a 404 or
// a 5xx is returned as is, because an empty urlset served by mistake to Google is
// worse than a temporary error. A HEAD has no body to prune. A body that cannot
// be read throws into the router's 503 handler, not into an empty sitemap.
export async function pruneNewJobsSitemapResponse(request, response, nowMs = Date.now()) {
  if (request.method !== 'GET') return response;
  if (!response || response.status !== 200) return response;
  if (new URL(request.url).pathname !== NEW_JOBS_SITEMAP_PATH) return response;
  const xml = await response.text();
  const headers = new Headers(response.headers);
  // The body is decoded and re-sized: validators and encoding no longer describe it.
  headers.delete('Content-Length');
  headers.delete('Content-Encoding');
  headers.delete('ETag');
  headers.delete('Last-Modified');
  headers.set('Content-Type', 'application/xml; charset=utf-8');
  return new Response(pruneNewJobsSitemapForServing(xml, nowMs), { status: 200, headers });
}

// ── Request profile (F16, phase 0): class + subrequest count per request ────
// One structured line per invocation, `request_profile`. Workers Logs already
// samples invocations at `head_sampling_rate` (wrangler.toml), and console
// output of an unsampled invocation is dropped, so this adds no volume beyond
// that sampling and no sampling of its own. Path and query never reach the log.
//
// `subrequests` counts the `fetch` calls made while the request was in flight.
// The Worker has no AsyncLocalStorage (no nodejs_als/nodejs_compat flag, and
// wrangler.toml is out of scope here), so a call cannot be attributed to its
// request when requests overlap inside one isolate: the count is exact only if
// no other request overlapped (`overlapped: false`), otherwise it is null.
// Fetches started by ctx.waitUntil after the response is returned are not
// counted. Every `fetch(...)` in this module goes through the wrapper below,
// which forwards its arguments unchanged to the global at call time.
let requestProfileFetchTotal = 0;
const requestProfilesInFlight = new Set();

function fetch(...args) {
  requestProfileFetchTotal += 1;
  return globalThis.fetch(...args);
}

function beginRequestProfile() {
  const profile = { startTotal: requestProfileFetchTotal, overlapped: requestProfilesInFlight.size > 0 };
  for (const other of requestProfilesInFlight) other.overlapped = true;
  requestProfilesInFlight.add(profile);
  return profile;
}

const PROFILE_ASSET_EXTENSION_RE = /\.[a-z0-9]{2,5}$/iu;

/**
 * Request class for the profile log: annuncio (job page served), alias (job URL
 * answered with a redirect to another job page), scaduto (job URL answered with
 * a 404/410, a soft landing or a redirect to a section root: expired and
 * unknown slugs are told apart by `status`, not here), hub (any other section
 * path), home, sitemap, asset, public-config, altro.
 */
export function requestProfileClass(url, response) {
  const path = url.pathname;
  if (path === PUBLIC_CONFIG_PATH) return 'public-config';
  if (path === ASTRA_ROAD_EVENTS_PATH) return 'astra-road-events';
  if (/sitemap[^/]*\.xml$/u.test(path)) return 'sitemap';
  if (path === '/' || /^\/(?:en|de|fr)(?:\.html)?\/?$/u.test(path)) return 'home';
  if (JOB_DETAIL_RE.test(path) && matchSection(path)) {
    const status = response?.status ?? 0;
    if (status === 404 || status === 410) return 'scaduto';
    if (status >= 300 && status < 400) {
      try {
        const location = new URL(response.headers.get('location') ?? '', url);
        return JOB_DETAIL_RE.test(location.pathname) ? 'alias' : 'scaduto';
      } catch {
        return 'alias';
      }
    }
    if (status === 200 && /noindex/iu.test(response.headers.get('x-robots-tag') ?? '')) return 'scaduto';
    return 'annuncio';
  }
  if (matchSection(path)) return 'hub';
  if (PROFILE_ASSET_EXTENSION_RE.test(path) && !/\.html$/iu.test(path)) return 'asset';
  return 'altro';
}

function endRequestProfile(profile, url, response) {
  requestProfilesInFlight.delete(profile);
  try {
    console.info({
      event: 'request_profile',
      class: requestProfileClass(url, response),
      subrequests: profile.overlapped ? null : requestProfileFetchTotal - profile.startTotal,
      overlapped: profile.overlapped,
      status: response?.status ?? null,
    });
  } catch {
    // Observability must never change or block a response.
  }
}

// A retained stub, section alias or origin slash redirect can bypass 404 recovery.
async function verifyJobResponse(request, url, response, ctx) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return response;
  const redirect = response.status >= 300 && response.status < 400;
  const location = redirect ? response.headers.get('Location') : url.href;
  if ((response.status !== 200 && !redirect) || !location) return response;
  let destination;
  let slug;
  try {
    destination = new URL(location, url);
    const match = JOB_DETAIL_RE.exec(destination.pathname);
    if (!match) return response;
    slug = lowerSegment(match[1]);
  } catch {
    return response;
  }
  const route = matchSection(destination.pathname);
  if (!route || (destination.hostname !== url.hostname && destination.hostname !== 'frontaliereticino.ch')
    || !hasOffensiveTerm(slug, route.locale)) return response;
  const marker = await fetchJobCanonBuildId();
  if (marker.kind !== 'available') {
    discardBody(response);
    return aliasVerificationUnavailable(url, 'job-response-location', { cause: 'marker-unavailable' });
  }
  const requestMap = {};
  const result = await fetchJobCanonMapForRequest(slug, marker.buildId, requestMap);
  if (result.kind === 'unavailable') {
    discardBody(response);
    return aliasVerificationUnavailable(url, 'job-response-location', result.failure);
  }
  const entry = result.kind === 'map' ? result.map[slug] : null;
  const target = jobCanonTarget(entry, slug, route.locale);
  if (target === destination.pathname.replace(/\/+$/, '') + '/') return response;
  discardBody(response);
  if (target && !hasOffensiveTerm(target.split('/').filter(Boolean).pop(), route.locale)) {
    const repaired = await recoverCantonDriftOrphan(destination, route.locale, null, ctx, marker.buildId, requestMap);
    if (repaired instanceof Response) return repaired;
  }
  return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
}

export default {
  async fetch(inbound, env, ctx) {
    const url = new URL(inbound.url);
    const profile = beginRequestProfile();
    let response;
    try {
      response = await verifyJobResponse(inbound, url, await handleRouterRequest(inbound, env, ctx), ctx);
      return response;
    } finally {
      endRequestProfile(profile, url, response);
    }
  },
};

async function handleRouterRequest(inbound, env, ctx) {
  const request = withoutConditionalHeaders(inbound);
  const url = new URL(request.url);
  try {
    const response = await upgradeLegacyStub(
      request,
      await router.fetch(request, env, ctx),
      () => router.fetch(new Request(request, { method: 'GET' }), env, ctx),
    );
    const served = await serveUnknownSearchCluster(request, response, (boardRequest) =>
      router.fetch(boardRequest, env, ctx),
    );
    return await pruneNewJobsSitemapResponse(
      request,
      withCacheServerTiming(request, stripStaleAssetIntegrity(request, served)),
    );
  } catch (error) {
    if (request.method === 'GET' && url.pathname === PUBLIC_CONFIG_PATH) {
      logEdgeFailure('public-config', url, { stage: 'router', errorMessage: sanitizeErrorMessage(error) });
      return publicConfigFailOpenResponse();
    }
    if (url.pathname === ASTRA_ROAD_EVENTS_PATH) {
      logEdgeFailure('astra-road-events', url, { stage: 'router', errorMessage: sanitizeErrorMessage(error) });
      return publicAstraRoadEventsFailOpenResponse();
    }
    return edgeFailureResponse(
      url,
      'router-exception',
      'Origin unavailable',
      { 'Retry-After': '30', 'Cache-Control': 'no-store' },
      {
        status: 503,
        stage: 'router',
        error: error instanceof Error ? error.name : 'NonErrorThrow',
        // `errorMessage`, not `message`: Workers Logs would promote the latter
        // to `$metadata.message`.
        errorMessage: sanitizeErrorMessage(error),
      },
    );
  }
}
