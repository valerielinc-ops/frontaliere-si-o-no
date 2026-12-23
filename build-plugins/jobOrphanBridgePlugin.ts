/**
 * Job-orphan bridge plugin — emits 200 HTML pages for the 92 GSC
 * `Indicizzata Non trovata` job-detail URLs (Cohort 1).
 *
 * Why these URLs 404 today
 * ------------------------
 * The ingest script (`scripts/ingest-gsc-job-orphans.mjs`) classifies each
 * orphan URL from the GSC Coverage Drilldown CSV as one of:
 *
 *   - `matched`  → 21 URLs whose source job is still in `data/jobs.json`
 *                  but under a different slug. Three sub-causes:
 *                    a) 90-char truncation in `slugifyJobPart`
 *                       (services/relatedSearchClusters.ts:52). Old SPA
 *                       fallback emitted `<a href>` with slug cut at 90
 *                       chars; current code emits the full slug.
 *                    b) Translation drift (re-translated slug changed).
 *                    c) Tail-hash mutation (e.g. `-ncbhm0` → `-9yar0z`).
 *                  These never landed in `previousSlugs` because the
 *                  bridge pipeline doesn't capture translation/hash drift.
 *
 *   - `expired-tracked` / `expired` → 71 URLs whose source job has rotated
 *                  out of jobs.json and is not in expired-jobs.json either
 *                  (0/92 hits during ingest). These predate the expired-
 *                  job tracking infra OR weren't captured during rotation.
 *
 * Why not a 301
 * -------------
 * Same rationale as the calculator-legacy-alias plugin (PR #85): a 301
 * strips AdSense rendering. We need 200 pages that keep monetization,
 * carry a canonical signal so Google de-duplicates, and (for matched
 * cases) hand the user off to the live job page seamlessly.
 *
 * Output strategy
 * ---------------
 *   `matched` orphans:
 *     - canonical → current locale-canonical job URL
 *     - inline pre-hydration script `history.replaceState`s to the current
 *       URL (preserves query string + hash). SPA boots on the canonical
 *       and renders the full job detail.
 *     - body: forward-framed lede + "loading the latest version" prose.
 *
 *   `expired*` orphans: NO page. They used to get an index,follow page whose
 *     canonical was the section HUB — indexable while naming another URL as
 *     canonical, a soft-404 signal. The shard origin now 404s and the
 *     locale-router Worker 301s the URL: to the job's canton page when
 *     /job-canon knows the slug, otherwise to the section root.
 *
 * `matched` pages that can reuse the emitted canonical detail stay
 * `index,follow`. If the canonical file is absent in this shard, the fallback
 * is a navigable `noindex,follow` bridge: it has no JobPosting payload and
 * must never become an indexable job-detail substitute.
 *
 * Plugin contract (CLAUDE.md non-negotiable #14)
 * ----------------------------------------------
 *   apply: 'build', enforce: 'post', emit in closeBundle.
 *   Uses `buildSeoPageHtml` so every emitted page gets the SPA shell
 *   (nav, footer, theme, AdSense markup, hashed entry JS/CSS).
 *   Pass `distDir` to every call.
 *
 * Sitemap policy
 * --------------
 * Orphan bridge pages are NOT added to any sitemap. The canonical URLs
 * already are; we don't want to advertise these as fresh crawl targets,
 * just to repair the existing 404 cohort.
 */

import path from 'node:path';
import { hasClaimedOrReservedPath } from './sharedWriteRegistry';
import { isEdgeServedPath } from './shared/edgeServedPaths';
import fs from 'node:fs';
import type { Plugin } from 'vite';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { resolveCantonSection, isCompanyHubNamespaceSlug, type CantonLocale } from './shared/cantonSection';
import { getCantonForSlug as getProductionCantonForSlug } from './shared/slugCantonIndex';
import { releaseJobsJson } from './shared/loadJobsJson';
import { buildBridgeBreadcrumbLd, JOBS_SECTION_LABEL } from './shared/bridgeBreadcrumb';
import { renderBridgePageProse } from './shared/bridgePageProse';
import { getSafeDistPageTargets, isDistPathOverFilesystemLimits, isSafeDistPath } from './shared/distPathSafety';
import { JOB_ORPHAN_NOINDEX_BRIDGE_MARKER } from './shared/jobOrphanNoindexBridgeMarker.mjs';
import { getJobSitemapAllowlist, jobsSeoPagesFlushed, shouldAwaitJobsSeoPagesFlushed } from './shared/buildSignals';
import { shouldEmitLocale } from './shared/localeEmitFilter';
import type { Locale } from '../services/i18n';
import { SECTION_LEGACY_TI } from './shared/cantonSection';

const BASE_URL = 'https://frontaliereticino.ch';

// Legacy TI section table — used only as a fallback for section-canonical paths
// when no slug context is available. Per-slug paths use `sectionForSlug()` below
// so non-TI jobs land on their canton URL.
const SECTION_SLUG: Record<Locale, string> = SECTION_LEGACY_TI;

type SlugCantonResolver = (slug: string) => string;

interface JobOrphanBridgeOptions {
  readonly resolveCantonForSlug?: SlugCantonResolver;
}

/**
 * Resolve the job-board section for (locale, slug) using the slug→canton
 * reverse index. Falls back to TI legacy section when slug is unknown.
 */
function sectionForSlug(locale: Locale, slug: string, resolveCantonForSlug: SlugCantonResolver): string {
  const canton = resolveCantonForSlug(slug);
  return resolveCantonSection(locale as CantonLocale, canton);
}

const LOCALE_PREFIX: Record<Locale, string> = {
  it: '',
  en: '/en',
  de: '/de',
  fr: '/fr',
};

const OG_LOCALE: Record<Locale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

interface OrphanEntry {
  readonly locale: Locale;
  readonly slug: string;
  readonly url: string;
  readonly kind: 'matched' | 'expired-tracked' | 'expired';
  readonly jobId?: string;
  readonly currentSlug?: string;
  readonly matchType?: string;
  readonly expiredJobId?: string;
  readonly company?: string | null;
  readonly csvOrigin?: string;
}

interface OrphansFile {
  readonly generatedAt: string;
  readonly sources: string[];
  readonly counts: Record<string, number>;
  readonly orphans: OrphanEntry[];
}

/** Locale copy bundles for the static body. */
interface BridgeCopy {
  readonly matchedTitle: string;
  readonly matchedDescription: string;
  readonly matchedH1: string;
  readonly matchedLede: string;
  readonly browseAllLabel: string;
}

const COPY: Record<Locale, BridgeCopy> = {
  it: {
    matchedTitle: 'Annuncio aggiornato — apertura in corso',
    matchedDescription: 'L\'annuncio che cerchi è stato aggiornato. Apri la versione corrente per leggere mansioni, requisiti, sede e candidarti direttamente.',
    matchedH1: 'Annuncio aggiornato',
    matchedLede: 'Questo annuncio è ancora aperto, ma il suo indirizzo è cambiato. Ti stiamo portando alla versione corrente — sede, requisiti e modulo di candidatura sono già pronti. Se la pagina non si apre, usa il link in fondo per tornare al job board e ritrovare l\'annuncio.',
    browseAllLabel: 'Sfoglia tutti gli annunci attivi',
  },
  en: {
    matchedTitle: 'Listing updated — opening the latest version',
    matchedDescription: 'The listing you were looking for has been updated. We are taking you to the current version with the latest role description, location and application form.',
    matchedH1: 'Listing updated',
    matchedLede: 'This listing is still live but its URL has changed. We are taking you to the current version — role description, requirements, location and apply button are all there. If the page does not open, use the link below to browse the latest cross-border openings.',
    browseAllLabel: 'Browse all active listings',
  },
  de: {
    matchedTitle: 'Anzeige aktualisiert — Sie werden weitergeleitet',
    matchedDescription: 'Die gesuchte Stellenanzeige wurde aktualisiert. Wir leiten Sie zur aktuellen Version mit Tätigkeitsbeschreibung, Anforderungen und Bewerbungsformular weiter.',
    matchedH1: 'Anzeige aktualisiert',
    matchedLede: 'Diese Stelle ist weiterhin offen, ihre URL hat sich aber geändert. Wir leiten Sie zur aktuellen Version weiter — Tätigkeit, Anforderungen, Standort und Bewerbungsformular finden Sie dort. Falls die Seite nicht öffnet, nutzen Sie den Link unten, um zum Job-Board zurückzukehren.',
    browseAllLabel: 'Alle aktiven Stellen ansehen',
  },
  fr: {
    matchedTitle: 'Annonce mise à jour — ouverture en cours',
    matchedDescription: 'L\'annonce que vous cherchiez a été mise à jour. Nous vous dirigeons vers la version actuelle avec la description du poste, le lieu et le formulaire de candidature.',
    matchedH1: 'Annonce mise à jour',
    matchedLede: 'Cette annonce est toujours active, mais son adresse a changé. Nous vous dirigeons vers la version actuelle — description, exigences, lieu et formulaire de candidature y sont. Si la page ne s\'ouvre pas, utilisez le lien ci-dessous pour parcourir les annonces frontalières les plus récentes.',
    browseAllLabel: 'Parcourir toutes les annonces actives',
  },
};

function esc(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function withLeadingTrailingSlash(pathname: string): string {
  const clean = `/${String(pathname || '').replace(/^\/+|\/+$/g, '')}/`;
  return clean.replace(/\/+/g, '/');
}

function pathFromOrphanUrl(entry: OrphanEntry): string | null {
  try {
    const pathname = new URL(entry.url).pathname;
    const segments = pathname.split('/').filter(Boolean);
    let cursor = 0;
    const expectedLocalePrefix = LOCALE_PREFIX[entry.locale].replace(/^\//, '');
    if (entry.locale !== 'it') {
      if (segments[0] !== expectedLocalePrefix) return null;
      cursor = 1;
    }
    if (segments[cursor + 1] !== entry.slug || segments.length !== cursor + 2) return null;
    return withLeadingTrailingSlash(pathname);
  } catch {
    return null;
  }
}

function buildOrphanPath(entry: OrphanEntry): string {
  // Emit at the URL Google actually reported. Older cohorts only used the
  // legacy Ticino section; newer GSC exports include canton-aware sections
  // such as /cerca-lavoro-zurigo/<slug>/ and /de/jobs-in-bern/<slug>/.
  return pathFromOrphanUrl(entry)
    ?? `${LOCALE_PREFIX[entry.locale]}/${SECTION_SLUG[entry.locale]}/${entry.slug}/`.replace(/\/+/g, '/');
}

function buildCurrentPathForMatched(
  locale: Locale,
  currentSlug: string,
  resolveCantonForSlug: SlugCantonResolver,
): string {
  const section = sectionForSlug(locale, currentSlug, resolveCantonForSlug);
  return `${LOCALE_PREFIX[locale]}/${section}/${currentSlug}/`.replace(/\/+/g, '/');
}

/**
 * Section landing canonical. `slugHint` (when present) lets us pick the
 * canton-aware section for the orphan's known job. When absent, fall back
 * to TI legacy (byte-identical pre-cathedral behavior).
 */
function buildSectionCanonical(
  locale: Locale,
  resolveCantonForSlug: SlugCantonResolver,
  slugHint?: string,
): string {
  const section = slugHint ? sectionForSlug(locale, slugHint, resolveCantonForSlug) : SECTION_SLUG[locale];
  return `${BASE_URL}${LOCALE_PREFIX[locale]}/${section}/`.replace(/(?<!:)\/+/g, '/');
}

export function sectionPathFromOrphan(entry: OrphanEntry): string {
  const orphanPath = buildOrphanPath(entry);
  const parts = orphanPath.split('/').filter(Boolean);
  const sectionIndex = entry.locale === 'it' ? 0 : 1;
  if (parts[sectionIndex] === 'lavoro') {
    return `${LOCALE_PREFIX[entry.locale]}/${SECTION_SLUG[entry.locale]}/`.replace(/\/+/g, '/');
  }
  const sectionParts = entry.locale === 'it' ? parts.slice(0, 1) : parts.slice(0, 2);
  if (sectionParts.length > 0) return withLeadingTrailingSlash(sectionParts.join('/'));
  return `${LOCALE_PREFIX[entry.locale]}/${SECTION_SLUG[entry.locale]}/`.replace(/\/+/g, '/');
}

// `matched` orphans emit at the exact URL Google reported 404 for (`orphanPath`,
// e.g. legacy /cerca-lavoro-ticino/<oldSlug>/) but canonicalize to the job's
// CURRENT section (`buildCanonicalForMatched` → the live canton-aware URL).
// When the reported oldSlug happens to start with the reserved company-hub
// prefix (e.g. an old job titled "Azienda di consulenza…") that combination
// writes a page into the `/cerca-lavoro-ticino/azienda-*` namespace whose
// canonical points at a DIFFERENT, non-TI canton — the exact invariant
// tests/seo/cathedral-sector-hubs.test.ts guards against (issue #2976). This
// plugin is a 5th call site for that same class of bug, alongside the 4 in
// jobsSeoPagesPlugin.ts (isCompanyHubNamespaceSlug) — sibling-pattern fix,
// same PR. Skip emission for these rather than serve a self-contradicting
// company-hub-namespace page; the URL falls back to the normal 404/tombstone.
function orphanNamespaceCollides(entry: OrphanEntry, resolveCantonForSlug: SlugCantonResolver): boolean {
  if (entry.kind !== 'matched' || !entry.currentSlug) return false;
  if (!isCompanyHubNamespaceSlug(entry.slug, entry.locale)) return false;
  const orphanSection = sectionPathFromOrphan(entry);
  const currentSection = withLeadingTrailingSlash(
    `${LOCALE_PREFIX[entry.locale]}/${sectionForSlug(entry.locale, entry.currentSlug, resolveCantonForSlug)}`,
  );
  return currentSection !== orphanSection;
}

/** Inline pre-hydration rewrite for matched orphans. */
function buildMatchedRewriteScript(orphanPath: string, currentPath: string): string {
  const safeOrphan = JSON.stringify(orphanPath);
  const safeCurrent = JSON.stringify(currentPath);
  return `<script>(function(){try{if(location.pathname===${safeOrphan}){history.replaceState(null,'',${safeCurrent}+location.search+location.hash);}}catch(e){}})();</script>`;
}

function renderMatchedPage(
  entry: OrphanEntry,
  distDir: string,
  resolveCantonForSlug: SlugCantonResolver,
): string {
  const locale = entry.locale;
  const copy = COPY[locale];
  const orphanPath = buildOrphanPath(entry);
  const currentPath = buildCurrentPathForMatched(locale, entry.currentSlug!, resolveCantonForSlug);
  const orphanAbsoluteUrl = `${BASE_URL}${orphanPath}`;

  // Reuse the real detail, including semantic content and SEO metadata, when
  // this matched orphan is an alias of an emitted job. The rewrite script
  // still boots the SPA on the canonical URL; no anonymous static teaser.
  const canonicalFile = path.join(distDir, currentPath.replace(/^\//, ''), 'index.html');
  if (fs.existsSync(canonicalFile)) {
    return fs.readFileSync(canonicalFile, 'utf8').replace('</head>', `${buildMatchedRewriteScript(orphanPath, currentPath)}</head>`);
  }

  // Shared bridge-page prose appended BELOW the CTA so the link stays
  // first interactive on mobile (CLAUDE.md non-negotiables #15-17).
  // Closes the `audit:text-html-ratio` Semrush gate (~5 % → ~13 %) for
  // the 60+ active-job orphan URLs in this cohort. Parametric + memoized.
  const bridgeProse = renderBridgePageProse({ locale, bridgeKind: 'job-matched' });

  const bodyHtml = `<main class="cluster-seo-prose s-zry6VY">
    <header class="s-v0ohjg">
      <h1 class="s-hiC5FI">${esc(copy.matchedH1)}</h1>
    </header>
    <p class="s-cbFAda">${esc(copy.matchedLede)}</p>
    <p class="s-elb1Sb"><a class="s-nF5mos" href="${esc(buildSectionCanonical(locale, resolveCantonForSlug, entry.currentSlug || entry.slug))}">${esc(copy.browseAllLabel)} →</a></p>
    ${bridgeProse}
  </main>`;

  // Breadcrumb describes the orphan URL the visitor actually landed on. The
  // fallback is self-canonical because the live detail may not be present in
  // this shard; the rewrite/CTA still points users to the current route.
  const breadcrumbLd = buildBridgeBreadcrumbLd({
    locale,
    baseUrl: BASE_URL,
    sectionLabel: JOBS_SECTION_LABEL[locale],
    sectionPath: sectionPathFromOrphan(entry),
    pageLabel: copy.matchedH1,
    canonicalUrl: orphanAbsoluteUrl,
  });

  return buildSeoPageHtml({
    locale,
    title: copy.matchedTitle,
    description: copy.matchedDescription,
    // This branch has no complete JobPosting to index. Keep the bridge
    // self-canonical so the fallback cannot point a crawler at a detail file
    // that was not emitted in this shard.
    canonicalUrl: orphanAbsoluteUrl,
    robots: 'noindex,follow',
    ogType: 'website',
    ogLocale: OG_LOCALE[locale],
    hreflangHtml: '',
    jsonLdScripts: [breadcrumbLd],
    extraHeadHtml: `${JOB_ORPHAN_NOINDEX_BRIDGE_MARKER}${buildMatchedRewriteScript(orphanPath, currentPath)}`,
    bodyHtml,
    distDir,
    seoMainClass: 'cluster-seo-prose',
  });
}

/**
 * This plugin is the last reader of `data/jobs.json` (the canton index above),
 * right after legacy-redirects, which leaves the corpus cached for it. Release
 * it whatever the outcome: a skipped bridge must not pin it for the end of the
 * build.
 */
function thenReleaseJobs(rootDir: string, run: () => Promise<void>): () => Promise<void> {
  return async () => {
    try {
      await run();
    } finally {
      releaseJobsJson(rootDir);
    }
  };
}

export function jobOrphanBridgePlugin(
  rootDir: string,
  options: JobOrphanBridgeOptions = {},
): Plugin {
  const resolveCantonForSlug = options.resolveCantonForSlug ?? getProductionCantonForSlug;
  return {
    name: 'job-orphan-bridge',
    apply: 'build',
    enforce: 'post',
    // Issue #4263 item 4 (sibling of the eventsSeoPagesPlugin/legacyRedirectsPlugin/
    // cfHot404BridgePlugin race): the idempotency guard below (`fs.existsSync(indexTarget)`
    // — "skip if another plugin already wrote real content here") only holds if the
    // canonical page producer has actually finished writing by the time this runs,
    // which registration order alone does not guarantee under Rollup's default
    // async-parallel closeBundle. `order:'post'` + `sequential:true` makes Rollup
    // await every earlier-queued closeBundle promise first. Verified against the
    // installed rollup package; mirrors hreflangPostprocessPlugin.ts.
    closeBundle: {
      order: 'post',
      sequential: true,
      handler: thenReleaseJobs(rootDir, async () => {
      // The paths served from the edge dataset are known only when the jobs plugin
      // is done; a bridge written before that would hide the archived job.
      if (shouldAwaitJobsSeoPagesFlushed()) await jobsSeoPagesFlushed;
      const dataPath = path.join(rootDir, 'data', 'gsc-job-orphans.json');
      if (!fs.existsSync(dataPath)) {
        console.warn('\x1b[33m[job-orphan-bridge]\x1b[0m data/gsc-job-orphans.json missing — skipping');
        return;
      }
      const distDir = path.join(rootDir, 'dist');
      if (!fs.existsSync(distDir)) {
        console.warn('\x1b[33m[job-orphan-bridge]\x1b[0m dist/ missing — skipping');
        return;
      }

      let file: OrphansFile;
      try {
        file = JSON.parse(fs.readFileSync(dataPath, 'utf-8'));
      } catch (err) {
        console.warn('\x1b[33m[job-orphan-bridge]\x1b[0m failed to parse data file:', err);
        return;
      }
      if (!Array.isArray(file.orphans) || file.orphans.length === 0) {
        console.warn('\x1b[33m[job-orphan-bridge]\x1b[0m no orphan entries — skipping');
        return;
      }

      let emitted = 0;
      let skippedCollision = 0;
      let skippedNamespaceGuard = 0;
      let skippedExpiredToWorker = 0;
      let skippedFilesystemLimitPaths = 0;
      let skippedUnsafeDistPaths = 0;
      let skippedForeignLocale = 0;
      let skippedActiveRoute = 0;
      const activeJobUrls = getJobSitemapAllowlist();
      const start = Date.now();

      for (const entry of file.orphans) {
        // Expired orphans get no page. They used to be index,follow with the
        // canonical on the section HUB (/cerca-lavoro-ticino/ …): an indexable
        // URL that declares another page as canonical is a soft-404 signal
        // (replay of run 40071128198). Every job section is behind the
        // locale-router Worker (IT ticino via the apex wildcard), which turns
        // the origin 404 into a 301 to the job's canton page when /job-canon
        // knows the slug (recoverCantonDriftOrphan) and otherwise to the
        // section root (recoverExpiredJobToCantonRoot).
        if (entry.kind !== 'matched') {
          skippedExpiredToWorker++;
          continue;
        }
        // Each shard owns only its locale's pages; a foreign bridge in this
        // dist can otherwise remove the owning shard's live URL from sitemap.
        if (!shouldEmitLocale(entry.locale)) {
          skippedForeignLocale++;
          continue;
        }
        // Reserved company-hub namespace guard (issue #2976, 5th call site) —
        // must run before path/collision checks: it depends on entry.slug /
        // entry.kind, not on dist/ state.
        if (orphanNamespaceCollides(entry, resolveCantonForSlug)) {
          skippedNamespaceGuard++;
          continue;
        }

        const orphanPath = buildOrphanPath(entry);
        // Source-level ownership covers every locale even when its HTML is
        // absent in this shard. Compare full URLs so other canton routes keep
        // their legitimate orphan bridges.
        if (activeJobUrls?.has(`${BASE_URL}${orphanPath}`)) {
          skippedActiveRoute++;
          continue;
        }
        if (isDistPathOverFilesystemLimits(orphanPath)) {
          skippedFilesystemLimitPaths++;
          continue;
        }
        if (!isSafeDistPath(orphanPath)) {
          skippedUnsafeDistPaths++;
          continue;
        }
        const safeTargets = getSafeDistPageTargets(distDir, orphanPath);
        if (!safeTargets) {
          skippedFilesystemLimitPaths++;
          continue;
        }
        const { indexPath: indexTarget, flatPath: flatTarget } = safeTargets;

        // Skip if another plugin already wrote real content here (e.g. a
        // re-activated job that re-uses the same slug). A WriteCollector
        // claims its output before flushing, so disk-only probing is not
        // sufficient when this direct bridge writer runs concurrently.
        if (isEdgeServedPath(orphanPath)
          || hasClaimedOrReservedPath(indexTarget)
          || Boolean(flatTarget && hasClaimedOrReservedPath(flatTarget))
          || fs.existsSync(indexTarget)) {
          skippedCollision++;
          continue;
        }

        const html = renderMatchedPage(entry, distDir, resolveCantonForSlug);

        try {
          fs.mkdirSync(path.dirname(indexTarget), { recursive: true });
          fs.writeFileSync(indexTarget, html, 'utf-8');
          fs.writeFileSync(flatTarget!, html, 'utf-8');
          emitted += 2;
        } catch (err) {
          console.warn(`\x1b[33m[job-orphan-bridge]\x1b[0m failed to write ${indexTarget}:`, err);
        }
      }

      const dur = ((Date.now() - start) / 1000).toFixed(1);
      console.log(
        `\x1b[36m[job-orphan-bridge]\x1b[0m emitted ${emitted} bridge files (${file.orphans.length - skippedExpiredToWorker - skippedCollision - skippedNamespaceGuard - skippedFilesystemLimitPaths - skippedUnsafeDistPaths - skippedForeignLocale - skippedActiveRoute} pages, ${skippedExpiredToWorker} expired left to the Worker 301, ${skippedCollision} skipped due to live-page collision, ${skippedNamespaceGuard} skipped due to reserved company-hub namespace, ${skippedForeignLocale} foreign locale, ${skippedActiveRoute} active route) in ${dur}s`,
      );
      if (skippedFilesystemLimitPaths > 0) {
        console.warn(`[job-orphan-bridge] skipped ${skippedFilesystemLimitPaths} paths over filesystem limits`);
      }
      if (skippedUnsafeDistPaths > 0) {
        console.warn(`[job-orphan-bridge] skipped ${skippedUnsafeDistPaths} paths with unsafe dist path segments`);
      }
      }),
    },
  };
}
