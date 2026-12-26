/**
 * Generate OG landing pages for blog articles.
 *
 * For every blog article in seo-blog.ts, writes a full static HTML page
 * with OG/Twitter meta, hreflang alternates, JSON-LD (NewsArticle),
 * article body text, and the SPA entry bundle so the page hydrates into
 * the React app on load.
 */

import path from 'path';
import { readArticleRegistryMetadata } from './shared/articleRegistryMetadata';
import { decodeHtmlText } from './shared/htmlEntities';
import { buildRelatedArticlesIndex, pickCrossSectionRelated, RELATED_TOTAL_MAX, type CrossSectionCandidate, type CrossSectionLocale } from './relatedArticlesIndex';
import { hasCompleteGoogleEventData } from './shared/googleEventDataQuality.mjs';
import type { Plugin } from 'vite';
import { getSiteShell, type ArticleAuthor, type SiteShellContract } from './siteShell';
import { buildArticleSeoSections, cleanupArticleBodySections, articleBodySectionLabel, renderArticleDerivedSectionsHtml, renderArticleInlineMarkup } from './articleSeoFallback';
import { loadSwissArticleCanonicalOverrides, resolveSwissArticleCanonicalUrl, resolveShadowedArticleWinnerSlug } from './shared/swissArticleCanonicalOverrides';
import { loadArticleRouteRedirects, resolveArticleRouteHref } from './shared/articleRouteOwnership.mjs';
import { loadArticleReviewOverrides, resolveArticleReviewerSlug } from './shared/articleReviewOverrides';
import { normalizeArticleExcerptPlain, stripMarkdownPlain } from './shared/stripMarkdownPlain';
import { isFaqQuestionHeading } from './shared/faqQuestionPrefixes';
import { renderArticleSiteNav } from './shared/articleSiteNav';
import { boostDescriptionForCtr } from './shared/ctrBoostDescription';
import { composeArticleMetaDescription } from './shared/articleMetaDescription';
import { isHumanTragedy } from './shared/humanTragedy.mjs';
import { publicArticleByline } from './shared/publicByline.mjs';
import { articleDescriptionBudget, noDescFillerTag } from './shared/descriptionFiller';
import { ARTICLE_SECTION_DESCRIPTORS, SITE_RENDERED_ARTICLE_SECTION_DESCRIPTORS, extractBlogEntryPositions, blogKeyToArticleId, type OgSection as OgSectionDescriptor } from './shared/articleSectionDescriptors';
import { ARTICLE_ROBOTS_INDEX_ENHANCED } from './shared/robotsDirective';
import { hasArticleBodyPromptPlaceholder } from './shared/articleBodyQuality';
import { ARTICLE_NOINDEX_TARGET_MARKER } from './shared/articleNoindexTargetMarker.mjs';
import { ARTICLE_INDEX_EXCLUSIONS_FILES, articleIndexExclusionKey, loadArticleIndexExclusions } from './shared/articleIndexExclusions.mjs';
import { readImageIntrinsicSize } from './shared/imageIntrinsicSize';
import { parseStaticArticleTranslationSource, parseStaticBlogBodySource } from './shared/articleStaticSource.mjs';
import {
 replaceStaticBaseUrlTemplates,
 resolveStaticBaseUrlTemplate,
} from './shared/static-base-url-template.mjs';
import {
  hasInterpolatedStaticProperty,
  lastStaticPropertyValue,
  readStaticBooleanProperty,
  readStaticCompositeProperty,
  readStaticObjectProperty,
  readStaticStringOrStringArrayProperty,
  readStructuredSeoDescriptionState,
  readStructuredSeoObjectBlocks,
  staticPropertyState,
} from './shared/seo-entry.mjs';
export { parseStaticBlogBodySource };
import { isArticleLocaleEmitted, parseArticleUrlSlugs, readArticleBodyIds } from './shared/articleReaderSource.mjs';
import {
 ARTICLE_DETAIL_ATF_AD_TEST_VARIANT_RC_KEY,
 ARTICLE_DETAIL_ATF_EXPERIMENT_ID,
 ARTICLE_DETAIL_ATF_PLACEHOLDER_HEIGHT,
 ARTICLE_DETAIL_ATF_TREATMENT_VARIANT,
 resolveArticleDetailAtfAdVariant,
} from './shared/articleAtfAdExperiment';
import { ARTICLE_LAYOUT_STYLE, renderArticleLayoutPrefixCommit, renderArticleLayoutPreviewBootstrap } from './shared/articleLayoutExperiment';
import { extractArticleEditorialSummary } from './shared/articleEditorialSummary';
import { ARTICLE_BREADCRUMB_ARIA_LABEL, ARTICLE_BREADCRUMB_CLASS, ARTICLE_BREADCRUMB_SECTION_NAME, ARTICLE_BREADCRUMB_STYLE, articleBreadcrumbHomePath } from './shared/articleBreadcrumbs';
import { createImageCreditReader, imageObjectCreditFields, renderImageCreditHtml } from './shared/imageCredits.mjs';
import { computeSectionTopicAssignment } from './articleHubPagesPlugin';
import { TOPIC_CLUSTERS, TOPIC_HUB_SEGMENT, type TopicLocale } from './topicTaxonomy';
import { cantonHubTopicForCluster, cantonSectionLabel, cantonSectionLandingPath, cantonTopicHubLabel, cantonTopicHubPath } from './shared/cantonSectionCopy.mjs';
import { CORPUS_ROUTE_OWNER_META_TAG } from './shared/corpusRouteOwner.mjs';
import { buildTwitterCardMetaTags } from './shared/twitterCardMeta';
import { renderArticleLocaleVariantNavHtml } from './shared/localeVariantNav.mjs';
import { ARTICLE_BYLINE, ARTICLE_TRANSPARENCY, DISCLOSURE_ROUTE_CONTRACT, disclosureLocale, hasLinkedSources, resolveArticleBylineNote } from './shared/aiDisclosure';
import {
  resolveArticleProvenance,
  resolveArticleTransparencyStatement,
  type ArticleProvenance,
} from './shared/articleProvenance';

/**
 * Rich author identity supplied by the site shell at runtime. The package
 * contract deliberately keeps ArticleAuthor minimal so the corpus host can
 * consume this engine while its author registry is migrated in lockstep.
 * Missing `kind` is treated as a legacy real-author record when personal
 * identity fields are present.
 */
type ArticleAuthorIdentity = ArticleAuthor & {
  kind?: 'editorial-profile' | 'real-author';
  linkedin?: string;
  social?: { linkedin?: string; twitter?: string; mastodon?: string; wikidataId?: string };
  uid?: string;
  cvPath?: string;
};

type ResolvedArticleAuthor = ArticleAuthorIdentity & {
  provenance: ArticleProvenance;
};

function isRealArticleAuthor(author: ArticleAuthorIdentity | undefined): boolean {
  return author?.kind === 'real-author'
    || (!author?.kind && Boolean(author?.uid || author?.cvPath || author?.social?.linkedin));
}

/** Resolve one static `${BASE_URL}` template with the same escape semantics as JS. */
export function resolveStaticTemplateUrl(value: string, baseUrl: string): string {
  return resolveStaticBaseUrlTemplate(value, baseUrl);
}

/** Strip the publisher suffix before title equality/collision checks and HTML output. */
export function normalizeArticleTitle(raw: string): string {
 return raw.replace(/\s*\|\s*Frontaliere Ticino\s*$/i, '');
}

/** Resolve the visible article title while keeping the social title as fallback. */
export function resolveArticleTitle(
 title: string | undefined,
 ogTitle: string,
 useOgTitle = false,
): string {
 return normalizeArticleTitle(useOgTitle || !title ? ogTitle : title);
}

/**
 * Count how many DISTINCT articles share each title key.
 *
 * The unit is the article, not the SEO entry: a section's seo files are
 * concatenated verbatim (frontaliere reads seo-blog.ts + seo-blog-2..10.ts)
 * and an id listed in two chunks is still ONE page at ONE URL. Counting
 * entries made every such article collide with itself — 983 of the 4 165
 * frontaliere ids on 2026-10-07 — which would hand a spurious disambiguator
 * to an Event page and deny the real headline to an Italian one.
 */
export function countArticlesByTitleKey<T extends { articleId: string }>(
 entries: readonly T[],
 titleKey: (entry: T) => string,
): Map<string, number> {
 const articleIdsByKey = new Map<string, Set<string>>();
 for (const entry of entries) {
  const key = titleKey(entry);
  const ids = articleIdsByKey.get(key);
  if (ids) ids.add(entry.articleId);
  else articleIdsByKey.set(key, new Set([entry.articleId]));
 }
 const counts = new Map<string, number>();
 for (const [key, ids] of articleIdsByKey) counts.set(key, ids.size);
 return counts;
}

/**
 * Build the resolver of the headline a page shows in one locale, before brand
 * and disambiguator. ONE formula: html() and the title-collision map both call
 * the resolver, so they cannot drift apart.
 *
 * `requireUniqueHeadline` (Italian): the real headline is shown only when no
 * other article of the section carries it. Two articles that share a headline
 * each keep their own ogTitle, so moving <title>/H1/headline from ogTitle to
 * the real headline can never hand two pages the same <title>. The other
 * locales predate the rule and keep showing their localized headline as it is.
 */
export function createArticleTitleResolver<T extends { articleId: string; ogT: string }>(
 entries: readonly T[],
 headlineOf: (entry: T) => string | undefined,
 requireUniqueHeadline: boolean,
): (entry: T) => string {
 const articlesByHeadline = requireUniqueHeadline
  ? countArticlesByTitleKey(entries, (entry) => normalizeArticleTitle(headlineOf(entry) || entry.ogT))
  : null;
 return (entry) => {
  const headline = headlineOf(entry);
  const sharedHeadline = Boolean(headline)
   && (articlesByHeadline?.get(normalizeArticleTitle(headline as string)) || 0) > 1;
  return resolveArticleTitle(headline, entry.ogT, sharedHeadline);
 };
}

export type TitleCollisionKeyOptions = Pick<
 SiteShellContract,
 'buildTitleWithBrand' | 'truncateHeadlineToMeasuredBudget' | 'titleBrandSuffix' | 'titleMaxChars'
>;

/** Escape the text exactly as the article HTML emitter does. */
const escapeArticleTitleHtml = (value: string): string => value
 .replace(/&/g, '&amp;').replace(/</g, '&lt;')
 .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Return the escaped title that the no-disambiguator emitter will publish.
 *
 * Collision detection must use the same bounded/escaped representation as the
 * HTML emitter. `buildTitleWithBrand` deliberately returns an overlong
 * headline verbatim when the brand does not fit; the emitter then applies its
 * measured truncation fallback. Keying the map on that raw headline lets two
 * distinct long headlines collapse to the same emitted `<title>`.
 */
export function buildArticleTitleCollisionKey(
 headline: string,
 options: TitleCollisionKeyOptions,
): string {
 const escapedTitleLength = (value: string): number => escapeArticleTitleHtml(value).length;
 const brandedTitle = options.buildTitleWithBrand(
  headline,
  options.titleBrandSuffix,
  options.titleMaxChars,
  escapedTitleLength,
 );
 const boundedTitle = escapedTitleLength(brandedTitle) <= options.titleMaxChars
  ? brandedTitle
  : options.truncateHeadlineToMeasuredBudget(
   headline,
   options.titleMaxChars,
   escapedTitleLength,
  );
 return escapeArticleTitleHtml(boundedTitle);
}

/**
 * Empty SPA mount point, mirroring build-plugins/htmlTemplate.ts `rootShell`.
 *
 * Deliberately re-stated here instead of imported: this package is being split
 * into its own repo (#4959), so its renderers must not reach back into
 * build-plugins. It is also loaded inside the post-walk worker thread, where
 * every extra edge in the import graph is a resolution risk.
 *
 * The article body is emitted as a `<main class="seo-static-content">` SIBLING of
 * this shell rather than inside `#root`. Inside `#root` React destroys it on mount,
 * so a bundle that fails to render leaves a blank page — which is exactly what
 * happened when the out-of-band registry stranded the SPA (#4959). Outside it, the
 * shard stays in the DOM and App.tsx's existing pre-paint toggle hides it once the
 * SPA owns the view, the same contract every other static SEO page already uses
 * (see /articoli-frontaliere/tutti/ in build-plugins/seoHubsPlugin.ts).
 */
function articleRootShell(hasSpaBundle: boolean): string {
  return hasSpaBundle
    ? '<div id="root"><div class="ft-hdr-reserve" aria-hidden="true"></div></div>'
    : '<div id="root"></div>';
}

/**
 * Footer portal target — the OTHER half of the staticOverlay shell contract.
 *
 * `articleRootShell` above mirrors only the `#root` mount of
 * build-plugins/htmlTemplate.ts; the canonical `seoContentOutsideRoot` body
 * section there emits BOTH `#root` and, after `</main>`, a
 * `<div id="footer-root"></div>`. App.tsx (`footerPortalTarget`) portals the
 * footer into that node on every `staticOverlay` route; when the node is
 * absent the portal resolves to `null` and the footer falls back to an INLINE
 * render inside `#root` — i.e. ABOVE `main.seo-static-content`, burying the
 * whole article (and every footer internal link) under ~1500 px of chrome on
 * mobile. That is the exact failure PR #243 fixed for `/calcola-stipendio/*`
 * and that `audit:footer-root-presence` (scripts/audit-footer-root-presence.mjs,
 * zero-tolerance) guards.
 *
 * Emitting the article body as a `<main class="seo-static-content">` sibling of
 * `#root` (#4959) opted these pages INTO that contract without bringing this
 * half along, so all ~900 articles × 4 locales shipped without the portal
 * target: 3608 offenders in post-deploy validation run 30974294824, up from 23.
 *
 * Deliberately re-stated here rather than imported, for the same reason as
 * `articleRootShell`: this package must not reach back into `build-plugins`
 * (tests/packages-articles-confinement.test.ts) and it is loaded inside the
 * post-walk worker thread.
 */
const ARTICLE_FOOTER_ROOT = '<div id="footer-root"></div>';

// In-article ads need 250px before the deferred entry CSS or React arrives.
// A 275px viewport with a classic 17px scrollbar leaves 258px: 4px gutters
// preserve 250px. The article-specific selector also wins over the later
// generic main.seo-static-content padding, so CSS arrival cannot narrow it.
const ARTICLE_NARROW_AD_LAYOUT_STYLE = '<style data-ft-article-ad-layout>@media(max-width:359px){main.seo-static-content:has(>article.ft-blog-article){padding-inline:4px}}</style>';

/**
 * Hero-image size of LAST RESORT — used only when the resolved hero file
 * cannot be opened or its header cannot be parsed.
 *
 * This pair used to be the size declared on EVERY article page, on the premise
 * (stated in the comment it replaces) that "every blog hero this pipeline
 * produces is 1200x675". Measuring the files rather than sampling them shows
 * the premise held for the width and failed for the height: across
 * public/images/blog/*.webp the width is 1200 essentially everywhere, but the
 * height spans 179..2469 — so several hundred article pages declared a height
 * their file does not have, in the <img>, in og:image:height and in the JSON-LD
 * ImageObject at once. Real sizes now come from resolveHeroSize(), which reads
 * the file header; see shared/imageIntrinsicSize.ts.
 *
 * 1200px wide is not incidental: it is Google Discover's documented floor for
 * the large-image card that `max-image-preview:large` opts into.
 */
const HERO_FALLBACK_WIDTH = 1200;
const HERO_FALLBACK_HEIGHT = 675;

function isMissingPathError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/**
 * Google Discover's large-image-card width floor.
 *
 * Now that the emitter declares the file's REAL width instead of asserting
 * 1200, a hero that is actually narrower stops being invisible: it used to be
 * covered by the constant, which claimed eligibility the bytes did not support.
 * `resolveHeroSize` logs each such file once — a build-time report, not a gate,
 * because the page is still better off with a real (if small) image than with
 * none, and the remedy is re-encoding the asset, not failing the deploy.
 */
export const DISCOVER_MIN_IMAGE_WIDTH = 1200;

export interface RenderedArticleEntry {
 articleId: string;
 /** Locale -> path relative to distDir for the directory `index.html` (e.g. `articoli-frontaliere/<slug>/index.html`). */
 paths: Record<string, string>;
 /** Locale -> path relative to distDir for the flat redirect-bridge sibling (e.g. `articoli-frontaliere/<slug>.html`). */
 flatPaths: Record<string, string>;
 /** Locale -> canonical absolute URL (trailing slash). */
 urls: Record<string, string>;
 /**
  * Site-relative resolved hero image path (e.g. `/images/blog/<file>.webp`),
  * same for every locale — the value `resolveImagePath` computed for this
  * article, post existence-checking + extension fallback. Exposed (#4837
  * stream A) so publish-article-fast.mjs can derive the CDN upload manifest
  * from the renderer's own resolution instead of re-deriving/guessing it.
  */
 img: string;
}

type OgSectionId = OgSectionDescriptor['name'];

/**
 * Where each section kind's hub slugs come from. The two historical kinds keep
 * reading the site shell (same values, same source as before the table); a
 * canton section reads the core entry carried by its descriptor, because
 * SiteShellContract deliberately has no per-canton field (changing it would
 * force the corpus `host/` half to ship in the same round).
 */
const SHELL_INDEX_SLUGS_BY_KIND: Record<OgSectionDescriptor['kind'], (shell: SiteShellContract, section: OgSectionDescriptor) => Record<string, string>> = {
 frontaliere: (shell) => ({ ...shell.blogIndexSlugs }),
 national: (shell) => ({ ...shell.swissBlogIndexSlugs }),
 canton: (_shell, section) => ({ ...section.indexSlug }),
};

/** Root-relative section path, with the locale prefix used by non-Italian routes. */
function localizedArticleSectionPath(indexSlug: string, locale: string): string {
 const prefix = locale === 'it' ? '' : `/${locale}`;
 return `${prefix}/${indexSlug}`;
}

/**
 * Feed advertised by an article page. Canton feeds intentionally keep the
 * historical root feed until the canton feed contract is published.
 */
function articleRssAlternatePath(section: OgSectionDescriptor, locale: string): string {
 if (section.kind === 'canton') return '/rss.xml';
 const baseName = section.kind === 'frontaliere' ? 'rss' : `rss-${section.name}`;
 return `/${baseName}${locale === 'it' ? '' : `-${locale}`}.xml`;
}

export interface RenderArticlePagesOptions {
 rootDir: string;
 distDir: string;
 /** Section id (`frontaliere`, `svizzera`, or an active `canton-<code>`). */
 section: OgSectionId;
 /**
 * When set, render/write ONLY this article's 4 locale pages instead of the
 * whole section (near-instant single-article publish, #4837 stream A).
 * Section-wide metadata (title-collision map, category map, related-articles
 * pool, slug maps) is still parsed in FULL first — those are cheap text
 * parses over already-concatenated seo-blog*.ts/registry sources and are
 * REQUIRED for byte-identical output (disambiguation/related-links depend on
 * every other article's metadata). Only the per-article BODY file read
 * (services/locales/<bodyDir>/<locale>/*.ts, ~3021 files x 4 locales) is
 * skipped down to the single needed file — see parseBlogBodyLocale below.
 */
 onlyArticleId?: string;
 /**
 * When set, render/write ONLY these articles' locale pages instead of the
 * whole section (bounded-memory batch mode, #4881 Fase 4 corpus re-render).
 * Same section-wide metadata parse as `onlyArticleId` (full, cheap, required
 * for byte-identical disambiguation/related-links output); the per-article
 * body-file read and the write-loop are narrowed to this id set instead of a
 * single id. Ignored when `onlyArticleId` is also set (that field wins — see
 * parseBlogBodyLocale below for the merge). Superset-safe: an id in this list
 * that has no matching entry in this section is a silent no-op, never an
 * error, so callers may safely pass ids belonging to other sections.
 */
 onlyArticleIds?: string[];
 /**
 * Heroes that are NOT on local disk but are known to be served, keyed by the
 * site-relative path (`/images/blog/<file>.webp`) with the size measured from
 * the served bytes. The corpus re-render runs from a sparse checkout without
 * `public/images/`; without this map every hero failed `resolveImagePath`'s
 * existence check and the page fell back to `/og-image.png` with a guessed
 * 1200x675 size. An entry here counts as "the file exists" for resolution and
 * supplies the measured size, so the page is rendered exactly as the full
 * build renders it (absolute og:image, CDN rewrite, credits, real MIME and
 * dimensions) instead of being patched afterwards. A local file always wins.
 */
 remoteHeroSizes?: Record<string, { width: number; height: number }>;
 /**
 * Articles of the OTHER sections, from the published API (never an import
 * from the other repo), for the cross-section related links (F6.3a). Without
 * it the page renders exactly as before. Only `indexable` destinations with a
 * canonical page in the page's own locale are linked.
 */
 crossSectionCandidates?: CrossSectionCandidate[];
}

export interface RenderArticlePagesResult {
 /** Total files physically written (post content-hash-manifest skip), this call only. */
 written: number;
 /** One entry per article actually rendered (all of them in full-section mode, exactly one when onlyArticleId is set and found). */
 entries: RenderedArticleEntry[];
}

/**
 * Render+write static OG landing page(s) for blog article(s) in one section.
 *
 * Extracted from ogPagesPlugin's closeBundle (#4837 stream A) so a standalone
 * script (scripts/publish-article-fast.mjs, via `npx tsx`) can render a
 * single freshly-published article's 4 locale pages without running the full
 * `vite build` (~25-34 min, OOM-prone). `ogPagesPlugin`'s closeBundle below is
 * now a thin wrapper calling this same function once per section with no
 * `onlyArticleId` — full-build output is unchanged (same code path).
 *
 * Do NOT fork this render logic (mirrors the precedent set by
 * relatedSearchClustersPlugin's exported `renderClusterPage`) — any fix here
 * benefits both the full build and the fast single-article path for free,
 * and a fork would silently drift the two apart.
 */
export async function renderArticlePages(opts: RenderArticlePagesOptions): Promise<RenderArticlePagesResult> {
 const rootDir = opts.rootDir;
 const fs = await import('node:fs');
 const np = await import('node:path');

 // Site-shell contract (#4881 Fase 6): every identifier below is destructured
 // under the SAME name the pre-move code imported directly, so the ~1200
 // lines of rendering logic that follow need zero further edits.
 const shell = getSiteShell();
 const {
 baseUrl: BASE_URL,
 gtagSnippet: GTAG_SNIPPET,
 adsenseSnippet: ADSENSE_SNIPPET,
 metaPixelSnippet: META_PIXEL_SNIPPET = '',
 // `?? ''` perche' il campo e' opzionale nel contratto: finche' il repo
 // pubblicatore non passa il proprio snippet, qui non deve uscire `undefined`.
 partnerizeTagSnippet: PARTNERIZE_TAG_SNIPPET = '',
 offerwallFcSnippet: OFFERWALL_FC_SNIPPET,
 faviconLinks: FAVICON_LINKS,
 seoStaticCssFilename: SEO_STATIC_CSS_FILENAME,
 cdnPreconnectHint: CDN_PRECONNECT_HINT,
 asyncCssLink,
 asyncCssFallbackScript: ASYNC_CSS_FALLBACK_SCRIPT,
 WriteCollector,
 buildTitleWithBrand,
 truncateHeadline,
 truncateHeadlineToMeasuredBudget,
 titleBrandSuffix: TITLE_BRAND_SUFFIX,
 titleMaxChars: TITLE_MAX_CHARS,
 clampMetaDescription,
 repairSerpSnippet,
 stripLiteralMarkdown,
 truncateCodeUnits,
 stableChunkFile,
 stableChunkFiles,
 staticAdSlotHtml,
 inlineScriptJson,
 differentiateH1FromTitle,
 criticalCssLink: CRITICAL_CSS_LINK,
 imageObjectLd,
 resolveSpaBundle,
 organizationLd: ORGANIZATION_LD,
 getAuthorBySlug,
 } = shell;

 const distDir = opts.distDir;
 const collector = new WriteCollector({
  distDir,
  pluginName: 'ogPagesPlugin',
  postWalkDerivedKind: 'blog',
 });
 const DEFAULT_IMG = '/og-image.png';
 const remoteHeroSizes: Record<string, { width: number; height: number }> = opts.remoteHeroSizes ?? {};
 const blogImageById: Record<string, string> = {};
 // Single-article and batch narrowing collapse to the same Set<string> so
 // both the body-file read (parseBlogBodyLocale) and the write-loop filter
 // below share one code path. `onlyArticleId` wins when both are set (only
 // publish-article-fast.mjs sets it; the corpus driver sets onlyArticleIds).
 // undefined => full-section render, unchanged from pre-#4881 behaviour.
 const onlyArticleIdSet: Set<string> | undefined = opts.onlyArticleId
 ? new Set([opts.onlyArticleId])
 : (opts.onlyArticleIds && opts.onlyArticleIds.length ? new Set(opts.onlyArticleIds) : undefined);

 // Source-of-truth fallback for article images, used by resolveImagePath when
 // the SEO entry's own candidate has no file in distDir.
 //
 // This used to scrape `components/community/BlogArticles.tsx`, where the
 // `image:` literals lived when it was written. They moved to the article data
 // module years ago — `grep -c "image: '/images/" components/community/
 // BlogArticles.tsx` returns 0 — so the map has been EMPTY on every build
 // since, and the rung it feeds never fired. Repointed at the real registries.
 //
 // Several candidate paths, first hit wins, because this engine renders from
 // two different roots: the site (`data/…` + `packages/articles/content/…`)
 // and the corpus repo (`content/…`). A path that does not exist is skipped,
 // not fatal — the same tolerance the previous single-file read had.
 for (const rel of [
 'packages/articles/content/blog-articles-data.ts',
 'packages/articles/content/swiss-articles-data.ts',
 'data/blog-articles-data.ts',
 'data/swiss-articles-data.ts',
 'content/blog-articles-data.ts',
 'content/swiss-articles-data.ts',
 ]) {
 try {
 const src = fs.readFileSync(np.resolve(rootDir, rel), 'utf-8');
 for (const article of readArticleRegistryMetadata(src)) {
 if (article.image && !blogImageById[article.id]) blogImageById[article.id] = article.image;
 }
 } catch (err) {
 if (!isMissingPathError(err)) throw err;
 /* file absent from this root — try the next */
 }
 }

 // ── Article-section descriptors ─────────────────────────────
 // The emit logic below runs once per section. Section #0 (frontaliere) is the
 // default and MUST stay byte-identical to the pre-section behaviour: same
 // seoFiles, hub slugs, body dir, registry, sitemap and slug-data inputs. The
 // svizzera section mirrors it against the *-ch sources. An empty svizzera
 // registry yields zero entries and is skipped (no warning, no early abort of
 // the whole plugin) — see the per-section `continue` below.
 //
 // Descriptor literal lives in shared/articleSectionDescriptors.ts (#4881
 // Fase 4): the corpus re-render driver script needs the exact same
 // seoFiles/bodyDir/registry paths to enumerate article ids for batching, and
 // a second literal copy here would drift from that one the moment either
 // changes (AGENTS.md #6). Zero behavior change — same two entries, same
 // field values. Named `articleSectionDescriptors`, not `articleSections`, to
 // avoid colliding with the pre-existing `services/articleSections.ts`
 // (a differently-shaped, already-canonical per-section config used by
 // create-article.mjs/staticPagesPlugin.ts/router — reconciling the two is a
 // separate, larger, pre-existing-duplication cleanup out of scope here; see
 // this PR's description for the sibling-pattern-check finding).
 type OgSection = (typeof ARTICLE_SECTION_DESCRIPTORS)[number];
 const SECTIONS: OgSection[] = ARTICLE_SECTION_DESCRIPTORS;

 let count = 0;
 let faqCount = 0;
 // Article PAGES (one per locale) whose structured `.faq` was present but
 // produced no FAQPage. `<articleId>:<locale>` -> reason.
 const faqRejected = new Map<string, string>();
 let totalEntries = 0;
 const writtenEntries: RenderedArticleEntry[] = [];

 for (const SECTION of SECTIONS.filter((s) => s.name === opts.section)) {

 // Issue #3010 item 1: near-duplicate articles (PR #3000 de-collided their
 // slugs, both are live now) declare a cross-URL canonical + og:url pointing
 // at the authoritative pair member instead of self, so Google consolidates
 // ranking signal without either page being removed/de-listed.
 //
 // Was `SECTION.name === 'svizzera' ? … : {}` with the path spelled out
 // here. Hardwiring it to one section is why the frontaliere duplicates the
 // generator shipped before the "argomento gia' coperto" gate (corpus PR
 // #120) — three guides on `piastrellista`, nine on `educatore` — had no way
 // to consolidate: the mechanism existed and could not be pointed at them.
 // The candidate-path list per section now comes from the descriptor
 // (shared/canonicalOverrideFiles.mjs), so a new pair is a data edit.
 const articleCanonicalOverrides = loadSwissArticleCanonicalOverrides(
 fs,
 SECTION.canonicalOverrides.map((p) => np.resolve(rootDir, p)),
 );
 const articleLinkCanonicalOverrides: Record<string, string> = {};
 for (const descriptor of SITE_RENDERED_ARTICLE_SECTION_DESCRIPTORS) {
  Object.assign(
   articleLinkCanonicalOverrides,
   loadSwissArticleCanonicalOverrides(
    fs,
    descriptor.canonicalOverrides.map((p) => np.resolve(rootDir, p)),
   ),
  );
 }
 // Editorial withdrawals from the index: the page stays live and followable,
 // the ledger only decides `noindex,follow` (see shared/articleIndexExclusions.mjs).
 const articleIndexExclusions = loadArticleIndexExclusions(
  fs,
  ARTICLE_INDEX_EXCLUSIONS_FILES.map((candidate) => np.resolve(rootDir, candidate)),
 );
 const articleRedirects = loadArticleRouteRedirects(
  fs,
  np.resolve(rootDir, 'data/article-redirects.json'),
  np.resolve(rootDir, 'build-plugins/legacyRedirectsPlugin.ts'),
 );
 const articleRouteMaps = {
  redirects: articleRedirects,
  canonicalOverrides: articleLinkCanonicalOverrides,
 };
 const resolveArticleHref = (href: string): string => resolveArticleRouteHref(href, articleRouteMaps);

 // Issue #6337: articleId -> reviewerAuthorSlug map for the `reviewedBy`
 // JSON-LD signal (E-E-A-T on fiscal/legal YMYL content). Section-agnostic,
 // same map for every section — see shared/articleReviewOverrides.ts header.
 // Candidate list, not one path: `mirror-articles-engine.yml` copies this
 // engine subtree to `engine/shared/…` in the corpus repo that actually
 // renders article pages, so the second candidate is what resolves there.
 const articleReviewOverrides = loadArticleReviewOverrides(fs, [
 np.resolve(rootDir, 'packages/articles/engine/shared/article-reviewed-by.json'),
 np.resolve(rootDir, 'engine/shared/article-reviewed-by.json'),
 ]);

 // P14: credit records of the Wikimedia Commons covers, one per cover file
 // (shared/imageCredits.mjs). A credited cover gets the photo's own creator and
 // licence in its ImageObject and a credit line at the end of the article; a
 // cover without a record is named by its address only (see heroImageLd). Same
 // two-layout candidate list as
 // above: the corpus keeps the records under content/, the site pulls them
 // under packages/articles/content/.
 const imageCredits = createImageCreditReader(fs, [
 np.resolve(rootDir, 'packages/articles/content/image-credits'),
 np.resolve(rootDir, 'content/image-credits'),
 ], { legacyVisionRegistryRoot: rootDir });

 // Parse article categories from blog-articles-data.ts for FAQ schema filtering
 const EVERGREEN_CATEGORIES = new Set(['fiscale', 'pratico', 'pensione']);
 const articleCategoryById: Record<string, string> = {};
 const articlePublishedAtById: Record<string, string> = {};
 const articleUpdatedAtById: Record<string, string> = {};
 // Per-article editorial profile (E-E-A-T): was hardcoded to a single
 // article (JSON-LD + visible byline) — real values live alongside each
 // entry in SECTION.registry, resolved against data/authors.ts below.
 const articleAuthorSlugById: Record<string, string> = {};
 const articleAuthorNameById: Record<string, string> = {};
 const articleAiAssistedById: Record<string, boolean> = {};
 const articleTypeById: Record<string, 'news' | 'evergreen'> = {};
 try {
 const articleDataSrc = fs.readFileSync(np.resolve(rootDir, SECTION.registry), 'utf-8');
 for (const article of readArticleRegistryMetadata(articleDataSrc)) {
 if (article.category !== undefined) articleCategoryById[article.id] = article.category;
 if (article.date !== undefined) articlePublishedAtById[article.id] = article.date;
 if (article.updatedAt !== undefined) articleUpdatedAtById[article.id] = article.updatedAt;
 if (article.authorSlug !== undefined) articleAuthorSlugById[article.id] = article.authorSlug;
 if (article.authorName !== undefined) articleAuthorNameById[article.id] = article.authorName;
 if (article.aiAssisted !== undefined) articleAiAssistedById[article.id] = article.aiAssisted;
 if (article.articleType !== undefined) articleTypeById[article.id] = article.articleType;
 }
 } catch (err) {
 if (!isMissingPathError(err)) throw err;
 /* optional registry absent — FAQ extraction will be skipped for all articles */
 }

 // Parse sitemap-blog.xml for <lastmod> dates (fallback for dateModified)
 const sitemapLastmodBySlug: Record<string, string> = {};
 try {
 const sitemapSrc = fs.readFileSync(np.resolve(rootDir, SECTION.sitemap), 'utf-8');
 const urlBlocks = [...sitemapSrc.matchAll(/<url>\s*[\s\S]*?<\/url>/g)];
 const sitemapPrefixRx = SECTION.canonicalPrefix.replace(/[/]/g, '\\/');
 for (const block of urlBlocks) {
 const locMatch = block[0].match(new RegExp(`<loc>[^<]*${sitemapPrefixRx}([^/<]+)\\/?<\\/loc>`));
 const lmMatch = block[0].match(/<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>/);
 if (locMatch && lmMatch) {
 sitemapLastmodBySlug[locMatch[1]] = lmMatch[1];
 }
 }
 } catch (err) {
 if (!isMissingPathError(err)) throw err;
 /* optional sitemap absent */
 }

 /* ── FAQ extraction for article-specific FAQPage schema ─────── */
 const stripMarkdownForFaq = stripMarkdownPlain;

 const extractArticleFaqPairs = (bodyText: string): Array<{ question: string; answer: string }> => {
 const pairs: Array<{ question: string; answer: string }> = [];
 const blocks = bodyText.split(/(?=^## )/m);
 for (const block of blocks) {
 const trimmed = block.trim();
 if (!trimmed.startsWith('## ')) continue;
 const nlIdx = trimmed.indexOf('\n');
 if (nlIdx === -1) continue;
 const heading = trimmed.slice(3, nlIdx).trim();
 const isQuestion = isFaqQuestionHeading(heading);
 if (!isQuestion) continue;
 const answerRaw = trimmed.slice(nlIdx + 1).trim();
 if (!answerRaw) continue;
 const cleanAnswer = stripMarkdownForFaq(answerRaw);
 if (!cleanAnswer) continue;
 // Surrogate-safe (truncateHeadline slices via truncateCodeUnits): this answer
 // becomes FAQPage JSON-LD acceptedAnswer.text; a raw slice can split an emoji
 // pair and leave a lone surrogate that breaks parsing. truncateHeadline also
 // cuts on a word boundary and peels the dangling clause tail — the previous
 // raw slice ended answers mid-word inside a rich result that Google renders
 // directly in the SERP.
 const truncated = truncateHeadline(cleanAnswer, 300);
 pairs.push({ question: heading, answer: truncated });
 }
 return pairs;
 };

 const resolveImagePath = (candidate: string, articleId: string): string => {
 // `norm('')` used to return '/', and '/' then passed `fileExists` because
 // np.join(distDir, '') is distDir itself — a directory that always exists.
 // So an article whose hero file was absent from distDir resolved to '/', the
 // site ROOT, and shipped `<img src="/">` + `og:image=<BASE_URL>/` + a JSON-LD
 // ImageObject pointing at the same place. All three then serve text/html,
 // not an image: the page has no valid <img> at all and drops out of Google
 // Discover eligibility, silently, with no build error. Measured live on
 // 2026-08-07: 92 pages (23 it + 69 en/de/fr), all HTTP 200.
 //
 // Two guards, because either alone still leaves a hole: an empty path is
 // never a path, and only a regular FILE is an image.
 const norm = (p: string) => (p ? (p.startsWith('/') ? p : `/${p}`).replace(/\/+/g, '/') : '');
 const fileExists = (publicPath: string) => {
 const rel = publicPath.replace(/^\/+/, '');
 if (!rel) return false;
 try {
 if (fs.statSync(np.join(distDir, rel)).isFile()) return true;
 } catch (err) {
 if (!isMissingPathError(err)) throw err;
 }
 // Served but not on this disk (sparse re-render): see `remoteHeroSizes`.
 return Object.prototype.hasOwnProperty.call(remoteHeroSizes, publicPath);
 };
 const fromSameBase = (p: string): string | null => {
 const ext = np.extname(p);
 const base = ext ? p.slice(0, -ext.length) : p;
 for (const e of ['.jpg', '.jpeg', '.png', '.webp', '.avif']) {
 const alt = `${base}${e}`;
 if (fileExists(alt)) return alt;
 }
 return null;
 };

 const direct = norm(candidate || '');
 if (direct && fileExists(direct)) return direct;
 const altFromCandidate = direct ? fromSameBase(direct) : null;
 if (altFromCandidate) return altFromCandidate;

 const fromList = norm(blogImageById[articleId] || '');
 if (fromList && fileExists(fromList)) return fromList;
 const altFromList = fromList ? fromSameBase(fromList) : null;
 if (altFromList) return altFromList;

 return DEFAULT_IMG;
 };

 /**
  * Intrinsic size of a resolved hero, measured from the FILE, cached per path.
  *
  * The corpus shares heroes (`/images/places/lugano-view.webp` backs 11
  * articles) and a section render walks thousands of entries, so the same file
  * would otherwise be re-opened once per article.
  *
  * The fallback is only for a file we cannot open or parse. It is NOT a
  * "usually right" default: measured across the live corpus the width is 1200
  * everywhere, but the height ranges from 179 to 2469, so a fixed 675 was
  * wrong on hundreds of pages. Never widen this fallback into the common path.
  */
 const heroSizeCache = new Map<string, { width: number; height: number }>();
 const resolveHeroSize = (imgPath: string): { width: number; height: number } => {
 const cached = heroSizeCache.get(imgPath);
 if (cached) return cached;
 const measured = readImageIntrinsicSize(np.join(distDir, imgPath.replace(/^\/+/, '')))
 ?? (Object.prototype.hasOwnProperty.call(remoteHeroSizes, imgPath) ? remoteHeroSizes[imgPath] : null);
 const size = measured ?? { width: HERO_FALLBACK_WIDTH, height: HERO_FALLBACK_HEIGHT };
 if (measured && measured.width < DISCOVER_MIN_IMAGE_WIDTH) {
 // Once per file (the cache guarantees it), so a shared hero used by
 // eleven articles does not print eleven times.
 console.warn(
 `[og-pages] hero below the Discover large-card floor: ${imgPath} is ${measured.width}px wide (< ${DISCOVER_MIN_IMAGE_WIDTH})`,
 );
 }
 heroSizeCache.set(imgPath, size);
 return size;
 };

 /* ── 1. Parse blog SEO entries from this section's seo files ─ */
 // Concatenate the section's seo files in declared order. The first file is
 // the primary chunk; subsequent files (frontaliere's seo-blog-2..10) are
 // appended verbatim with a single '\n' separator — byte-identical to the
 // legacy seo-blog.ts + seo-blog-N.ts concatenation. Missing chunks are
 // skipped. If the primary file itself is missing, the frontaliere section
 // keeps its historical seoService.ts fallback; other sections just skip.
 let seoSrc: string | null = null;
 for (const rel of SECTION.seoFiles) {
 let chunk: string;
 try {
 chunk = fs.readFileSync(np.resolve(rootDir, rel), 'utf-8');
 } catch (err) {
 if (!isMissingPathError(err)) throw err;
 if (seoSrc === null) continue; // primary missing → try next / fall back
 break; // a later chunk missing → stop appending (matches old behaviour)
 }
 seoSrc = seoSrc === null ? chunk : seoSrc + '\n' + chunk;
 }
 if (seoSrc === null) {
 if (SECTION.kind === 'frontaliere') {
 try {
 seoSrc = fs.readFileSync(np.resolve(rootDir, 'services/seoService.ts'), 'utf-8');
 } catch (err) {
 if (!isMissingPathError(err)) throw err;
 console.warn('[og-pages] Could not read seo-blog.ts or seoService.ts — skipping');
 continue;
 }
 } else {
 // Section has no seo source yet (e.g. empty svizzera registry). Skip
 // quietly so the other section still emits.
 continue;
 }
 }

 interface Entry {
 key: string;
 articleId: string;
 title: string;
 desc: string;
 keywords: string;
 ogT: string;
 ogD: string;
 path: string;
 img: string;
 /**
  * Hero size MEASURED from the resolved file's own header (never read from a
  * `width=` attribute or a hand-authored structuredData literal — those are
  * exactly what drifted). Falls back to HERO_FALLBACK_* when the file cannot
  * be measured; see resolveHeroSize.
  */
 imgW: number;
 imgH: number;
 datePub: string;
 dateMod: string;
 /** Source structuredData @type (e.g. 'Event', 'BlogPosting', 'Article') */
 sdType: string;
 /** Whether the source author uses an @id reference */
 sdAuthorHasId: boolean;
 /** Raw structuredData block text for extracting Event-specific fields */
 sdBlock: string;
 /** Real per-article author slug/name from SECTION.registry (data/authors.ts key), empty when unset */
 authorSlug: string;
 authorName: string;
 aiAssisted?: boolean;
 }
 const entries: Entry[] = [];

 const pos = extractBlogEntryPositions(seoSrc);

 for (let i = 0; i < pos.length; i++) {
 const s = pos[i].start;
 const key = pos[i].key;
 const articleId = blogKeyToArticleId(key);
 const e = pos[i].end;
 const b = seoSrc.substring(s, e);

 // Resolve every field through the balanced reader. Regex first-match is not
 // equivalent to the source object's last-write-wins semantics and silently
 // accepts interpolated metadata as an empty string. A dynamic value is a
 // fail-closed source error, just as it is for the RSS and hub readers.
 const readStaticField = (field: string): string => {
 const value = lastStaticPropertyValue(b, field);
 return typeof value === 'string' ? value : '';
 };
 const dynamicFields = [
 '@type', 'title', 'description', 'keywords', 'ogTitle', 'ogDescription',
 'canonicalPath', 'datePublished', 'dateModified',
 ];

 // Select the concrete JSON-LD object that owns an Event. The shared reader
 // understands both `structuredData: { ... }` and `structuredData: [{ ... }]`
 // and balances strings/templates, so braces in an Event name or description
 // cannot truncate the source block.
 const structuredBlocks = readStructuredSeoObjectBlocks(b) ?? [];
 const eventBlock = [...structuredBlocks]
 .reverse()
 .find((candidate) => lastStaticPropertyValue(candidate, '@type') === 'Event');
 const sdBlock = eventBlock ?? structuredBlocks.at(-1) ?? '';
 const readStructuredField = (field: string): string => {
 const value = lastStaticPropertyValue(sdBlock, field);
 return typeof value === 'string' ? value : '';
 };
 const sdType = readStructuredField('@type');
 const authorBlock = readStaticObjectProperty(sdBlock, 'author');
 const sdAuthorHasId = Boolean(authorBlock && lastStaticPropertyValue(authorBlock, '@id'));

 // A dynamic assignment cannot be represented by this static renderer. The
 // Event branch below consumes these fields directly, so discover the Event
 // object first and guard every field it reads. BASE_URL templates are safe
 // only in the URL-bearing nested fields resolved by parseNestedValue.
 const eventFields = sdType === 'Event'
 ? ['name', 'startDate', 'endDate', 'previousStartDate', 'eventStatus', 'eventAttendanceMode', 'isAccessibleForFree', 'location', 'organizer', 'offers', 'performer']
 : [];
 const eventBaseUrlFields = new Set(['location', 'organizer', 'offers', 'performer']);
 const dynamicField = [...dynamicFields, ...eventFields]
 .find((field) => hasInterpolatedStaticProperty(b, field, {
 allowBaseUrlTemplates: eventBaseUrlFields.has(field),
 }));
 if (dynamicField || readStructuredSeoDescriptionState(b).dynamic) {
 continue;
 }

 const topLevelDescription = staticPropertyState(b, 'description');
 const structuredDescription = readStructuredSeoDescriptionState(b);
 const title = readStaticField('title');
 const desc = topLevelDescription.value ?? structuredDescription.value ?? '';
 const keywords = readStaticField('keywords');
 const ogT = readStaticField('ogTitle') || title;
 const ogD = readStaticField('ogDescription') || desc;
 const cp = readStaticField('canonicalPath');
 const imRaw = b.match(/\/images\/[^'"`\s,}]+/)?.[0] ?? DEFAULT_IMG;
 const im = resolveImagePath(imRaw, articleId);
 // Measured here, next to the resolution that produced the path, so the
 // size and the URL can never be computed from two different candidates.
 const imSize = resolveHeroSize(im);
 // The SEO entry is the preferred source when it carries an explicit editorial
 // date. Older entries may omit that literal even though the article registry
 // has one; use the registry as the fallback, and keep `''` when both sources
 // say the publication date is unknown.
 const datePub = readStaticField('datePublished')
 || articlePublishedAtById[articleId]
 || '';
 // dateModified: prefer updatedAt from blog-articles-data.ts, then sitemap <lastmod>,
 // then the SEO metadata literal (if any). BUILD_DATE_ISO in seo-blog.ts is a variable
 // reference that the regex can't capture, so we need these external sources.
 const seoDateMod = readStaticField('dateModified');
 const articleSlug = cp.replace(SECTION.canonicalPrefix, '').replace(/\/$/, '');
 // Issue #3368 item 1: a shadowed article's own slug was dropped from its
 // section's sitemap (SECTION.sitemap — sitemap-blog-ch.xml for svizzera,
 // PR #3360; sitemap-blog.xml for frontaliere), so sitemapLastmodBySlug
 // misses it — fall back to the authoritative winner's still-present
 // <lastmod> (same near-duplicate content) before the static SEO literal.
 const winnerSlug = resolveShadowedArticleWinnerSlug(articleSlug, articleCanonicalOverrides);
 const dateMod = articleUpdatedAtById[articleId]
 || sitemapLastmodBySlug[articleSlug]
 || (winnerSlug ? sitemapLastmodBySlug[winnerSlug] : '')
 || seoDateMod;

 if (cp.startsWith(SECTION.canonicalPrefix)) {
 // What the reader sees: invented bylines are signed by the newsroom.
 const { authorSlug = '', authorName = '' } = publicArticleByline({
   authorSlug: articleAuthorSlugById[articleId] || '',
   authorName: articleAuthorNameById[articleId] || '',
 });
 const aiAssisted = articleAiAssistedById[articleId];
 entries.push({ key, articleId, title, desc, keywords, ogT, ogD, path: cp, img: im, imgW: imSize.width, imgH: imSize.height, datePub, dateMod, sdType, sdAuthorHasId, sdBlock, authorSlug, authorName, aiAssisted });
 }
 }

 // Zero entries (e.g. an empty svizzera registry) → skip this section without
 // aborting the plugin, so the other section still emits. No warning spam.
 if (!entries.length) { continue; }

 /* ── Title disambiguator (Semrush title-uniqueness gate) ──────────
  * Auto-generated articles occasionally collapse to identical <title>s
  * across different slugs (e.g. legacy "omaggio-angeli" + 2026-suffixed
  * republish, or two FR translations of the same headline). Compute a
  * (locale → baseTitle → count) map after locale meta is parsed; when a
  * baseTitle would collide, append a HUMAN-READABLE token derived from
  * the slug — year, city, or trailing meaningful word. Falls back to an
  * FNV-1a 8-char hash only when nothing extractable exists.
  *
  * Why readable > hash: Semrush counted 935 IT blog pages with `(#abcd1234)`
  * visible in <title> on the 2026-05-05 audit. Hashes pass title-uniqueness
  * but tank CTR and brand perception in SERP. The readable token (e.g.
  * "(2026)", "— Bellinzona") preserves uniqueness AND adds context.
  *
  * Source-level fix (renaming colliding articles in
  * services/locales/blog-meta-it.ts) is tracked separately — this is the
  * runtime backstop. The audit:title-no-disambig-hash ratchet still
  * monitors hash-only fallbacks so the count can only go down. */
 const KNOWN_CITY_KEYS: ReadonlyArray<{ key: string; name: string }> = [
  { key: 'lugano', name: 'Lugano' },
  { key: 'mendrisio', name: 'Mendrisio' },
  { key: 'bellinzona', name: 'Bellinzona' },
  { key: 'locarno', name: 'Locarno' },
  { key: 'chiasso', name: 'Chiasso' },
  { key: 'ticino', name: 'Ticino' },
  { key: 'milano', name: 'Milano' },
  { key: 'como', name: 'Como' },
  { key: 'varese', name: 'Varese' },
  { key: 'lombardia', name: 'Lombardia' },
 ];
 const SLUG_STOPWORDS = new Set([
  'di','da','del','della','dei','degli','delle','dal','con','per','tra','fra',
  'il','lo','la','i','gli','le','un','uno','una','in','su','ai','dai','nei','sui',
  'che','non','più','come','sono','articolo','news','update','aggiornamento',
  'frontaliere','frontalieri','svizzera','italia','svizzeri','italiani',
 ]);
 const fnvHashHex = (token: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
   h ^= token.charCodeAt(i);
   h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h >>> 0).toString(16).padStart(8, '0');
 };
 const articleHashFromSlug = (slug: string, currentTitle?: string): string => {
  const cleaned = String(slug || '').toLowerCase().replace(/[^a-z0-9-]+/g, '');
  if (!cleaned) return '';
  // Lowercase title used to skip tokens already present in the headline
  // (no point appending " (Bellinzona)" when the title already says it).
  const titleLower = String(currentTitle || '').toLowerCase();
  // 1. Year (4-digit, 20xx range) — strong, semantic, common in slugs.
  const yearMatch = cleaned.match(/\b(20[2-3]\d)\b/);
  if (yearMatch && !titleLower.includes(yearMatch[1])) {
   return ` (${yearMatch[1]})`;
  }
  // 2. Known city / region — also semantic and helpful in SERP.
  for (const c of KNOWN_CITY_KEYS) {
   if (cleaned.includes(c.key) && !titleLower.includes(c.key)) {
    return ` — ${c.name}`;
   }
  }
  // 3. Trailing meaningful word (>3 chars, not a stopword, not in title).
  const tokens = cleaned.split('-').filter(Boolean);
  for (let i = tokens.length - 1; i >= 0; i--) {
   const t = tokens[i];
   if (t.length < 4) continue;
   if (SLUG_STOPWORDS.has(t)) continue;
   if (titleLower.includes(t)) continue;
   return ` — ${t.charAt(0).toUpperCase()}${t.slice(1)}`;
  }
  // 4. Last-resort FNV hash. Rare path now — flagged by
  //    audit:title-no-disambig-hash so the ratchet can drive it to zero.
  return ` (#${fnvHashHex(cleaned)})`;
 };
 const articleTitleCollisions: Record<'it' | 'en' | 'de' | 'fr', Map<string, number>> = {
  it: new Map(), en: new Map(), de: new Map(), fr: new Map(),
 };
 const titleCollisionKeyOptions: TitleCollisionKeyOptions = {
  buildTitleWithBrand,
  truncateHeadlineToMeasuredBudget,
  titleBrandSuffix: TITLE_BRAND_SUFFIX,
  titleMaxChars: TITLE_MAX_CHARS,
 };
 const titleCollisionKey = (headline: string): string =>
  buildArticleTitleCollisionKey(headline, titleCollisionKeyOptions);
 // NewsArticle headlines stay verbatim; WebPage/Event head titles are bounded
 // at the emission point below without mutating their schema headline.

 /* ── 2. Parse blog slug map from slug-data ── */
 // {slugConst}: Record<ArticleId, { it, en?, de?, fr? }> — flat lookup. A row
 // may lack a translation that is not published yet: that locale then has no
 // page, no hreflang, no locale-nav entry and no inbound link.
 const blogSlugs: Record<string, Partial<Record<string, string>>> = {};
 try {
 const rSrc = fs.readFileSync(np.resolve(rootDir, SECTION.slugData), 'utf-8');
 // Parse the section's slug-const map ({slugConst})
 Object.assign(blogSlugs, parseArticleUrlSlugs(rSrc, SECTION.slugConst));
 } catch (err) {
 if (!isMissingPathError(err)) throw err;
 /* optional slug registry absent — per-article lookup will be empty */
 }

 // Blog index slug per locale (e.g. 'articoli-frontaliere') — read from the
 // site shell's narrowed SLUG_TABLES projection (#4315 originally, #4881
 // Fase 6 routed through SiteShellContract instead of importing
 // routeSlugs.data directly). `blogIndexSlugs` for the frontaliere section,
 // `swissBlogIndexSlugs` for svizzera — looked up by kind. A canton section
 // is not in SiteShellContract (deliberately: no host/ round-trip in the
 // corpus) and reads its slugs from the core entry the descriptor carries.
 const blogIndexSlug: Record<string, string> = SHELL_INDEX_SLUGS_BY_KIND[SECTION.kind](shell, SECTION);

 // Meta fields flatten line breaks to spaces; body/FAQ literals keep them for
 // Markdown and JSON structure. Values from the AST are already decoded, so
 // flatten only the presentation whitespace without unescaping a second time.
 const flattenMetaValue = (value: string): string => value.replace(/[\r\n]+/gu, ' ');
 const parseBlogMetaLocale = (locale: 'it' | 'en' | 'de' | 'fr') => {
 const out: Record<string, { title?: string; excerpt?: string; imageAlt?: string }> = {};
 const p = np.resolve(rootDir, `services/locales/${SECTION.metaPrefix}-${locale}.ts`);
 let src = '';
 try {
 src = fs.readFileSync(p, 'utf-8');
 } catch (err) {
 if (isMissingPathError(err)) return out;
 throw err;
 }
 const translations = parseStaticArticleTranslationSource(src, p);
 for (const [articleId, fields] of translations) {
  const meta: { title?: string; excerpt?: string; imageAlt?: string } = {};
  for (const field of ['title', 'excerpt', 'imageAlt'] as const) {
   const value = fields.get(field);
   if (value !== undefined) meta[field] = flattenMetaValue(value);
  }
  out[articleId] = meta;
 }
 return out;
 };

 const parseBlogBodyLocale = (locale: 'it' | 'en' | 'de' | 'fr') => {
 const out: Record<string, Record<string, string>> = {};
 const dir = np.resolve(rootDir, 'services', 'locales', SECTION.bodyDir, locale);
 let files: string[] = [];
 // Fast path (#4837 stream A, batched #4881 Fase 4): body filenames are
 // exactly `<articleId>.ts` (confirmed 1:1, e.g.
 // services/locales/blog-body/it/<id>.ts). When only a bounded id set is
 // being rendered there is no need to readdirSync + scan ~3021 files x 4
 // locales — stat just the needed files directly. Falls through to the full
 // directory scan (identical to pre-#4837 behaviour) whenever
 // onlyArticleIdSet is unset, so full-build output is unchanged.
 if (onlyArticleIdSet) {
 files = [];
 for (const id of onlyArticleIdSet) {
 const single = `${id}.ts`;
 try {
 fs.statSync(np.join(dir, single));
 files.push(single);
 } catch (err) {
 if (!isMissingPathError(err)) throw err;
 /* id not in this section/locale — superset-safe no-op */
 }
 }
 } else {
 try {
 files = fs.readdirSync(dir);
 } catch (err) {
 if (isMissingPathError(err)) return out;
 throw err;
 }
 }
 for (const file of files) {
 if (!file.endsWith('.ts')) continue;
 let src = '';
 try {
 src = fs.readFileSync(np.join(dir, file), 'utf-8');
 } catch (err) {
 if (isMissingPathError(err)) continue;
 throw err;
 }
  const parsed = parseStaticBlogBodySource(src, np.join(dir, file));
  for (const [articleId, fields] of Object.entries(parsed)) {
   out[articleId] = { ...out[articleId], ...fields };
 }
 }
 return out;
 };

 const blogMetaByLocale = {
 it: parseBlogMetaLocale('it'),
 en: parseBlogMetaLocale('en'),
 de: parseBlogMetaLocale('de'),
 fr: parseBlogMetaLocale('fr'),
 } as const;

 // Headline shown per locale. Italian reads its real headline from
 // blog-meta-it like the other three locales read theirs (owner decision,
 // 2026-10-07, corpus issue 2281), but only where that headline is unique.
 const articleTitleFor = {
  it: createArticleTitleResolver(entries, (article) => blogMetaByLocale.it[article.articleId]?.title, true),
  en: createArticleTitleResolver(entries, (article) => blogMetaByLocale.en[article.articleId]?.title, false),
  de: createArticleTitleResolver(entries, (article) => blogMetaByLocale.de[article.articleId]?.title, false),
  fr: createArticleTitleResolver(entries, (article) => blogMetaByLocale.fr[article.articleId]?.title, false),
 } as const;

 // Populate the title-collision map now that locale meta is available. It is
 // keyed by the headline html() actually shows (same resolver), re-joined with
 // the canonical brand suffix, and it counts ARTICLES, not SEO entries — see
 // countArticlesByTitleKey.
 for (const locale of ['it', 'en', 'de', 'fr'] as const) {
  articleTitleCollisions[locale] = countArticlesByTitleKey(
   entries,
   (article) => titleCollisionKey(articleTitleFor[locale](article)),
  );
 }

 // Which locales own a body file, per article id (directory listing, so it
 // also answers for articles whose body the bounded modes above do not parse:
 // the related-articles list judges OTHER articles). One availability, one
 // rule (`isArticleLocaleEmitted`) for the page emission below and for every
 // link to a page in the related blocks.
 const bodyIds = readArticleBodyIds(fs, np, np.resolve(rootDir, 'services', 'locales', SECTION.bodyDir));

 const blogBodyByLocale = {
 it: parseBlogBodyLocale('it'),
 en: parseBlogBodyLocale('en'),
 de: parseBlogBodyLocale('de'),
 fr: parseBlogBodyLocale('fr'),
 } as const;

 const zurichOffsetFormatter = new Intl.DateTimeFormat('en', {
  timeZone: 'Europe/Zurich', timeZoneName: 'longOffset',
 });
 const zurichOffset = (instant: number) =>
  zurichOffsetFormatter.formatToParts(instant)
   .find(({ type }) => type === 'timeZoneName')?.value.slice(3);

 const normalizeDateTime = (value: string): string => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value}T00:00:00+01:00`;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value)) return value;
  const wallClock = Date.parse(`${value}Z`);
  if (!Number.isFinite(wallClock)) return value.split('T')[0];
  // Sample both sides of a possible clock change. Keep only offsets that
  // are actually in force at the resulting instant.
  const dayMs = 86_400_000;
  const offsets = new Set([zurichOffset(wallClock - dayMs), zurichOffset(wallClock + dayMs)]);
  const candidates = [...offsets].filter(offset =>
   offset && zurichOffset(Date.parse(`${value}${offset}`)) === offset);
  // A skipped or repeated hour cannot identify a unique publication instant.
  return candidates.length === 1 ? `${value}${candidates[0]}` : value.split('T')[0];
 };

 // Human-readable date+time for Google News (answer/9607104: "show both a clear date and time")
 const MONTH_NAMES: Record<string, string[]> = {
 it: ['gennaio','febbraio','marzo','aprile','maggio','giugno','luglio','agosto','settembre','ottobre','novembre','dicembre'],
 en: ['January','February','March','April','May','June','July','August','September','October','November','December'],
 de: ['Januar','Februar','März','April','Mai','Juni','Juli','August','September','Oktober','November','Dezember'],
 fr: ['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'],
 };
 // Preserve the editorial calendar day when the source has no reliable
 // publication time, independently of the build process's time zone.
 const ISO_PARTS_RX = /^(\d{4})-(\d{2})-(\d{2})/;
 const isoParts = (isoStr: string) => {
  const m = ISO_PARTS_RX.exec(isoStr || '');
  if (!m) return null;
  const monthIdx = Number(m[2]) - 1;
  if (monthIdx < 0 || monthIdx > 11) return null;
  return { year: Number(m[1]), monthIdx, day: Number(m[3]) };
 };
 const publicationDateTimeFormatters = new Map<string, Intl.DateTimeFormat>();
 const formatPublicationDateTime = (isoStr: string, locale: string): string => {
  let formatter = publicationDateTimeFormatters.get(locale);
  if (!formatter) {
   formatter = new Intl.DateTimeFormat(locale, {
    timeZone: 'Europe/Zurich', year: 'numeric', month: 'long', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
   });
   publicationDateTimeFormatters.set(locale, formatter);
  }
  return formatter.format(new Date(isoStr));
 };

 // Date-only formatter for visible E-E-A-T byline (squirrelscan eeat/content-dates).
 // Crawlers want a human "Pubblicato il 18 maggio 2026" near the H1.
 const formatHumanDate = (isoStr: string, locale: string): string => {
  const p = isoParts(isoStr);
  if (!p) return isoStr.split('T')[0];
  const month = (MONTH_NAMES[locale] || MONTH_NAMES.it)[p.monthIdx];
  return `${p.day} ${month} ${p.year}`;
 };
 const DATE_LABELS: Record<string, { published: string; updated: string }> = {
 it: { published: 'Pubblicato il', updated: 'Aggiornato il' },
 en: { published: 'Published on', updated: 'Updated on' },
 de: { published: 'Veröffentlicht am', updated: 'Aktualisiert am' },
 fr: { published: 'Publié le', updated: 'Mis à jour le' },
 };
 const buildDateByline = (datePubIso: string, dateModIso: string, locale: string): string => {
 const labels = DATE_LABELS[locale] || DATE_LABELS.it;
 const pubIso = normalizeDateTime(datePubIso);
 const modIso = normalizeDateTime(dateModIso);
 const pubDay = pubIso.split('T')[0];
 const modDay = modIso.split('T')[0];
 const parts: string[] = [];
 if (pubDay) {
  const hasPublicationTime = /T\d{2}:\d{2}/.test(datePubIso) && /(?:Z|[+-]\d{2}:\d{2})$/.test(pubIso)
   && Number.isFinite(Date.parse(pubIso));
  const datetime = hasPublicationTime ? pubIso : pubDay;
  const visible = hasPublicationTime ? formatPublicationDateTime(pubIso, locale) : formatHumanDate(pubIso, locale);
  parts.push(`${labels.published} <time datetime="${esc(datetime)}" itemprop="datePublished">${esc(visible)}</time>`);
 }
 if (modDay && modDay !== pubDay) {
 parts.push(`${labels.updated} <time datetime="${esc(modDay)}" itemprop="dateModified">${esc(formatHumanDate(modIso, locale))}</time>`);
 }
 return parts.join(' · ');
 };

 /* ── 3. Write OG landing pages ──────────────────────────────── */
 const esc = escapeArticleTitleHtml;

 const LOC_TAG: Record<string, string> = { it: 'it_CH', en: 'en_US', de: 'de_CH', fr: 'fr_CH' };

 // Keep the key trust pages reachable in the static article HTML. The React
 // footer is portaled into ARTICLE_FOOTER_ROOT after hydration, but crawlers
 // that inspect the pre-hydration document still need these links to establish
 // the site's publisher, contact, and privacy evidence.
 const ARTICLE_LEGAL_NAV: Record<string, { aria: string; about: string; contact: string; privacy: string }> = {
  it: { aria: 'Informazioni sul sito', about: '<a href="/chi-siamo/">Chi siamo</a>', contact: '<a href="/contattaci/">Contatti</a>', privacy: '<a href="/privacy/">Privacy</a>' },
  en: { aria: 'Site information', about: '<a href="/en/about-us/">About us</a>', contact: '<a href="/en/contact-us/">Contact</a>', privacy: '<a href="/en/privacy/">Privacy</a>' },
  de: { aria: 'Website-Informationen', about: '<a href="/de/ueber-uns/">Über uns</a>', contact: '<a href="/de/kontakt/">Kontakt</a>', privacy: '<a href="/de/datenschutz/">Datenschutz</a>' },
  fr: { aria: 'Informations sur le site', about: '<a href="/fr/a-propos/">À propos</a>', contact: '<a href="/fr/contactez-nous/">Contact</a>', privacy: '<a href="/fr/confidentialite/">Confidentialité</a>' },
 };
 // Methodology + corrections register belong to the same trust evidence: the
 // AI disclosure points at them, so the pre-hydration document links them too.
 const buildArticleLegalNav = (locale: string): string => {
  const links = ARTICLE_LEGAL_NAV[locale] || ARTICLE_LEGAL_NAV.it;
  const dl = disclosureLocale(locale);
  const tr = ARTICLE_TRANSPARENCY[dl];
  const methodology = `<a href="${DISCLOSURE_ROUTE_CONTRACT[dl].methodology}">${tr.navMethodology}</a>`;
  const corrections = `<a href="${DISCLOSURE_ROUTE_CONTRACT[dl].corrections}">${tr.navCorrections}</a>`;
  return `<nav class="ft-static-legal-links" aria-label="${links.aria}">${links.about} | ${methodology} | ${corrections} | ${links.contact} | ${links.privacy}</nav>`;
 };
 // Same disclosure the hydrated article renders (BlogArticles.tsx), from the
 // same copy. Provenance is resolved like resolveArticleProvenance(): an
 // explicit per-article declaration wins, with the Firebase identity kept as
 // the legacy default for records that predate that declaration.
 const buildArticleTransparencyAside = (locale: string, authorName: string | undefined, provenance: ArticleProvenance, bodyHtml: string): string => {
  const dl = disclosureLocale(locale);
  const tr = ARTICLE_TRANSPARENCY[dl];
  const statement = resolveArticleTransparencyStatement(locale, provenance, authorName);
  return `<aside class="article-transparency" role="note" aria-label="${esc(tr.label)}"><p><strong>${esc(tr.label)}:</strong> ${esc(statement)}${hasLinkedSources(bodyHtml) ? ` ${esc(tr.sources)}` : ''} ${esc(tr.disclaimer)}</p><p><a href="${DISCLOSURE_ROUTE_CONTRACT[dl].methodology}">${esc(tr.methodology)}</a> · <a href="${DISCLOSURE_ROUTE_CONTRACT[dl].corrections}">${esc(tr.corrections)}</a></p></aside>`;
 };

 // Race-free SPA bundle hash extraction (SiteShellContract.resolveSpaBundle —
 // see build-plugins/spaBundleResolver.ts for the real site-side implementation).
 const spaBundle = resolveSpaBundle(distDir);
 const entryJs = spaBundle.entryJs;
 const entryCss = spaBundle.entryCss;
 // Stable-name chunk resolution, no disk I/O (shared/chunkFiles.ts — same
 // closeBundle-time race as resolveSpaBundle, #4762).
 const vendorReactChunk = stableChunkFile('vendor-react');
 const itCriticalTags = stableChunkFiles(['it-core', 'it-calculator'])
 .map(f => `\n <link rel="modulepreload" href="/assets/${f}">`)
 .join('');
 // Tautological after the resolver throws on missing bundle. Kept so the
 // template branches that gate on it stay readable.
 const hasSpaBundle = spaBundle.hasSpaBundle;
 const corePreloads = [
 vendorReactChunk ? `<link rel="modulepreload" crossorigin href="/assets/${vendorReactChunk}">` : '',
 itCriticalTags,
 ].filter(Boolean).join('');
 const preloadTag = corePreloads ? '\n ' + corePreloads : '';

 // ── Build related articles helper for cross-linking (SEO: inter-article links) ──
 const relatedArticlesLabel: Record<string, string> = {
 it: 'Articoli correlati', en: 'Related articles', de: 'Verwandte Artikel', fr: 'Articles connexes',
 };
 // Topic-ranked related articles with an inbound-link floor
 // (packages/articles/engine/relatedArticlesIndex.ts).
 //
 // This replaces a picker that took the 3 newest same-category articles plus
 // the 2 newest overall. That pool is sorted globally by date and does not
 // vary per article, so every page emitted nearly the same five links:
 // replayed against the 3.085 published articles, 99,48% of them (3.069)
 // received ZERO inbound links from any other article, and two articles were
 // linked from all 3.084 others. `category` could not rescue it either — four
 // values, with `novita` holding 62% of the corpus.
 //
 // Built ONCE for the whole corpus rather than per page: the fairness pass and
 // the orphan repair are corpus-level properties and cannot be decided one
 // page at a time. `entries` is guaranteed full/unfiltered here even on the
 // single-article fast path (see the `onlyArticleIdSet` comment below), which
 // is exactly what this needs.
 const relatedArticlesMap = buildRelatedArticlesIndex(
 entries.map(e => ({
 articleId: e.articleId,
 title: e.ogT.replace(/\s*\|\s*Frontaliere Ticino\s*$/i, ''),
 excerpt: e.ogD,
 datePub: e.datePub,
 category: articleCategoryById[e.articleId],
 })),
 );
 const entryById = new Map(entries.map(e => [e.articleId, e]));

 // Article → topic-hub link (issue #5003: pillar/spoke internal linking).
 // #5107 built article → article links; this closes the other half, article
 // → its own topic hub, which the corpus had zero of (`grep
 // 'argomenti/' articoli-frontaliere/**/index.html` on a published article
 // page returned nothing before this). Reuses computeSectionTopicAssignment
 // (packages/articles/engine/articleHubPagesPlugin.ts) — the exact same
 // input build topicClusterHubsPlugin.ts's hub emitter and the archive-page
 // "Argomenti" nav already use — instead of a third near-copy of it, so the
 // hub this link points to always agrees with which hub actually lists the
 // article. An article whose wording matches no topic (~20% of the corpus —
 // see topicClusters.ts's module header) gets no hub link; the
 // related-articles list still renders on its own for it.
 const topicAssignment = computeSectionTopicAssignment(fs, np, rootDir, SECTION.name);
 const topicByKey = new Map(TOPIC_CLUSTERS.map(t => [t.key, t]));
 const topicHubLinkPrefix: Record<string, string> = {
 it: 'Tutti gli articoli: ', en: 'All articles: ', de: 'Alle Artikel: ', fr: 'Tous les articles : ',
 };
 const buildTopicHubLinkHtml = (currentId: string, locale: string): string => {
 const topic = topicByKey.get(topicAssignment.topicOf.get(currentId) ?? '');
 if (!topic) return '';
 const loc: TopicLocale = (locale === 'en' || locale === 'de' || locale === 'fr') ? locale : 'it';
 // A canton section has no `/<section>/argomenti/<topic>/` hubs: its themes
 // are the 6 direct children of the section (D2). Link the canton hub the
 // article's topic feeds, or nothing (eventi/servizi have no cluster).
 if (SECTION.kind === 'canton') {
 const cantonTopic = cantonHubTopicForCluster(topic.key);
 if (!cantonTopic) return '';
 const cantonHref = cantonTopicHubPath(SECTION.name, cantonTopic, loc);
 const cantonLabel = `${topicHubLinkPrefix[loc] ?? topicHubLinkPrefix.it}${cantonTopicHubLabel(SECTION.name, cantonTopic, loc)}`;
 return `<li class="s-65FRzB"><a class="s-ty-PxH" href="${esc(cantonHref)}">${esc(cantonLabel)}</a></li>`;
 }
 const indexSlug = blogIndexSlug[locale] ?? SECTION.indexSlug[loc] ?? SECTION.indexSlug.it;
 const href = `${localizedArticleSectionPath(indexSlug, loc)}/${TOPIC_HUB_SEGMENT[loc]}/${topic.slug[loc]}/`;
 const label = `${topicHubLinkPrefix[loc] ?? topicHubLinkPrefix.it}${topic.label[loc]}`;
 return `<li class="s-65FRzB"><a class="s-ty-PxH" href="${esc(href)}">${esc(label)}</a></li>`;
 };

 const crossSectionCandidates = opts.crossSectionCandidates ?? [];
 const buildRelatedArticlesHtml = (
 currentId: string,
 _currentCategory: string,
 locale: string,
 source?: { title: string; excerpt?: string; keywords?: string },
 ): string => {
 const picks = (relatedArticlesMap.get(currentId) ?? [])
 .map(id => entryById.get(id))
 .filter((e): e is typeof entries[number] => Boolean(e))
 // Never link an article that has no page in this locale (translation not
 // published yet, or a slug without its body): the link would 404 and the id
 // is not a URL.
 .filter(e => isArticleLocaleEmitted(blogSlugs[e.articleId], locale, e.articleId, bodyIds));
 const hubItem = buildTopicHubLinkHtml(currentId, locale);
 const crossLinks = source && crossSectionCandidates.length > 0 && ['it', 'en', 'de', 'fr'].includes(locale)
 ? pickCrossSectionRelated(
 { articleId: currentId, section: SECTION.name, locale: locale as CrossSectionLocale, ...source },
 crossSectionCandidates,
 )
 : [];
 if (picks.length === 0 && !hubItem && crossLinks.length === 0) return '';
 // Total ceiling: hub link + same-section picks + cross-section links <= RELATED_TOTAL_MAX.
 // The same-section tail yields first; the cross-section links are the scarce ones.
 const sameSectionRoom = Math.max(0, RELATED_TOTAL_MAX - (hubItem ? 1 : 0) - crossLinks.length);
 const items = hubItem + picks.slice(0, sameSectionRoom).map(art => {
 const slug = blogSlugs[art.articleId]?.[locale] ?? art.articleId;
 const indexSlug = blogIndexSlug[locale] ?? SECTION.indexSlug[locale as 'it' | 'en' | 'de' | 'fr'] ?? SECTION.indexSlug.it;
 const href = resolveArticleRouteHref(
  `${localizedArticleSectionPath(indexSlug, locale)}/${slug}/`,
  articleRouteMaps,
 );
 const title = articleTitleFor[locale as keyof typeof articleTitleFor](art);
 return `<li class="s-65FRzB"><a class="s-ty-PxH" href="${esc(href)}">${esc(title)}</a></li>`;
 }).join('') + crossLinks.map(link =>
 `<li class="s-65FRzB" data-related-cross-section="${esc(link.section)}"><a class="s-ty-PxH" href="${esc(link.href)}">${esc(link.title)}</a></li>`,
 ).join('');
 return `<section class="s-zzuqwx" data-article-related="true"><h2 class="s-GipLjS">${esc(relatedArticlesLabel[locale] ?? relatedArticlesLabel.it)}</h2><ul class="s-9oHkUE">${items}</ul></section>`;
 };

 for (const en of entries) {
 // Single-article / batch fast path (#4837 stream A, batched #4881 Fase 4):
 // the entries parse above MUST stay full/unfiltered (the title-collision map
 // and the corpus-wide related-articles index both need every other article's
 // metadata to render THIS one correctly) — this is the only place that
 // narrows down to the requested id set.
 if (onlyArticleIdSet && !onlyArticleIdSet.has(en.articleId)) continue;
 const locSlugs = blogSlugs[en.articleId];
 // Keyed by the RESOLVED hero, not the SEO literal's candidate: a cover that
 // fell back to /og-image.png is not the photo the record credits.
 const imageCredit = imageCredits.get(en.img);
 // Without a record nobody has shown whose picture the cover is: an ImageObject
 // would carry the site defaults of imageObjectLd, «© Frontaliere Ticino» and our
 // licence page. Such a cover is given as a plain URL, which schema.org and
 // Google accept for `image`; its measured size stays in og:image:width/height.
 // The site card (DEFAULT_IMG) is ours.
 const heroImageLd = (imgU: string, extra: { caption?: string } = {}) =>
 imageCredit || en.img === DEFAULT_IMG
 ? imageObjectLd({
 url: imgU,
 ...(imageCredit ? imageObjectCreditFields(imageCredit) : {}),
 width: en.imgW,
 height: en.imgH,
 ...extra,
 })
 : imgU;

 const writtenPaths: Record<string, string> = {};
 const writtenFlatPaths: Record<string, string> = {};
 const writtenUrls: Record<string, string> = {};

 const lp: Record<string, string | null> = { it: en.path, en: null, de: null, fr: null };
 if (locSlugs) {
 for (const l of ['en', 'de', 'fr'] as const) {
 const as = locSlugs[l], bs = blogIndexSlug[l];
 // A locale whose body is missing while the Italian one exists is not
 // published: the page would carry the Italian text under another language's
 // URL (and an hreflang that claims otherwise), so it is not emitted at all.
 const pageEmitted = isArticleLocaleEmitted(locSlugs, l, en.articleId, bodyIds);
 if (bs && pageEmitted) lp[l] = `${localizedArticleSectionPath(bs, l)}/${as}`;
 }
 }

 const withTrailingSlash = (path: string): string => {
 if (!path || path === '/') return '/';
 const clean = path.replace(/\/+$/, '');
 return clean ? `${clean}/` : '/';
 };

 /** Extract plain-text excerpt from HTML body for structured data articleBody */
 const extractExcerpt = (htmlBody: string | undefined, maxChars = 500): string => {
 if (!htmlBody) return '';
 return decodeHtmlText(htmlBody.replace(/<[^>]+>/g, ' '))
 .replace(/\s+/g, ' ') // normalize whitespace
 .trim()
 .slice(0, maxChars)
 .replace(/\s+\S*$/, ''); // truncate at last complete word
 };

 /** Count words in HTML body */
 const countWords = (htmlBody: string | undefined): number => {
 if (!htmlBody) return 0;
 return htmlBody.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().split(/\s+/).length;
 };

 // Una volta per articolo, sul testo italiano: sotto un lutto o un incidente
 // con feriti la descrizione non riceve la coda generica sulle guide.
 const tragic = isHumanTragedy(
 blogMetaByLocale.it[en.articleId]?.title ?? en.ogT,
 blogMetaByLocale.it[en.articleId]?.excerpt ?? en.ogD,
 en.articleId,
 );

 const html = (locale: string, urlPath: string) => {
 const articleLocale: 'it' | 'en' | 'de' | 'fr' = (locale === 'en' || locale === 'de' || locale === 'fr') ? locale : 'it';
 const localeForMeta: 'en' | 'de' | 'fr' | null =
 (locale === 'en' || locale === 'de' || locale === 'fr') ? locale : null;
 const localizedMeta = localeForMeta ? blogMetaByLocale[localeForMeta][en.articleId] : null;
 // Pure headline without publisher suffix — Google News requires <title>, <h1>, and
 // headline structured data to match (Publisher Center answer/9607104)
 // NewsArticle headline VERBATIM — no truncation. WebPage/Event titles are
 // bounded below while their structured-data headline stays source-complete.
 // Same resolver the title-collision map is keyed by.
 const localizedTitle = articleTitleFor[articleLocale](en);
 // Repair descriptions the corpus generator already amputated mid-clause
 // BEFORE they reach this render layer. `scripts/create-article.mjs` cut the
 // stored excerpt to a fixed budget without peeling the tail, so 2 936 entries
 // in content/seo/** end on a dangling preposition — 1 844 of them on the
 // literal "… Dati aggiornati 2026 per". Those arrive UNDER the clamp budget,
 // so no downstream truncation ever inspects them: without this call they ship
 // to the SERP broken. No-ops on text that already reads as complete.
 // Applied at the single source definition point before the head-specific
 // budget pass, so every surface starts from the same repaired plain text. The
 // corpus still contains a small but live family of excerpts exported from
 // Markdown (`## In breve`, `*emphasis*`, and links). Descriptions are plain
 // text fields, so carrying that syntax into the lede makes it visible rather
 // than rendered; strip it before every surface receives the value.
 const localizedDesc = repairSerpSnippet(stripLiteralMarkdown(localizedMeta?.excerpt || en.ogD));
 // The visible lede follows the editorial excerpt for the page locale. SEO metadata
 // remains on localizedDesc above; Italian ogDescription can intentionally differ.
 // Match the SPA's plain editorial excerpt normalization. Keep this separate from
 // localizedDesc: an editorial excerpt may be empty or end in a word (including
 // a preposition) that the SEO snippet repair correctly changes for search.
 const localizedVisibleExcerpt = normalizeArticleExcerptPlain(
  blogMetaByLocale[articleLocale][en.articleId]?.excerpt ?? localizedDesc,
 );
 // Hero alt text uses the page locale's metadata independently of the SEO
 // title/description locale policy above. Italian deliberately has no
 // `localizedMeta`, but its blog-meta record still provides the localized alt.
 // Keep the headline as the floor so the attribute is never empty: an <img>
 // without an accessible name fails the repo's accessibility contract, and a
 // decorative alt="" would tell Discover this image is not about the article.
 const socialTitle = articleLocale === 'it' ? normalizeArticleTitle(en.ogT) : localizedTitle;
 const heroAlt = blogMetaByLocale[articleLocale][en.articleId]?.imageAlt || socialTitle;
 // Complete a short lede from THIS article's own body, in the page language,
 // and end an over-long one on a whole sentence (see articleMetaDescription.ts).
 // This replaced a fixed EN/DE/FR boilerplate ("Practical guide and free tools
 // for cross-border workers…") that was appended to every short excerpt and
 // then word-cut at the budget, so hundreds of articles ended on the same
 // truncated, page-agnostic tail. Only a body in the page's own locale is
 // read: the IT fallback body would put Italian sentences on an EN snippet.
 const metaBodySource = blogBodyByLocale[articleLocale]?.[en.articleId];
 const metaBodyTexts = metaBodySource
 ? Object.keys(metaBodySource)
 .filter((k) => /^body\d+$/.test(k))
 .sort((a, b) => parseInt(a.slice(4), 10) - parseInt(b.slice(4), 10))
 .map((k) => String(metaBodySource[k] ?? ''))
 : [];
 const metaDescPadded = composeArticleMetaDescription(localizedDesc, metaBodyTexts, {
 max: shell.metaDescriptionMaxChars,
 });
 // SERP-CTR lever (issue #4300 plan item 2): title/h1/headline are locked by
 // the Google News verbatim-match rule above, so the description is the only
 // safe place to add a freshness/year signal for articles. Additive-only —
 // never rewrites existing text, no-ops when a year is already present or
 // there's no room before the clamp below.
 const metaDescRaw = boostDescriptionForCtr(
 metaDescPadded,
 (localeForMeta ?? 'it') as 'it' | 'en' | 'de' | 'fr',
 { maxLength: shell.metaDescriptionMaxChars },
 );
 // Validate the final head/OG value at the single emitter boundary. The shared
 // clamp performs the word-aware truncation and locale-aware minimum enrichment
 // (rather than allowing the separate head and JSON-LD source branches to
 // drift); JSON-LD below intentionally keeps the full source description.
 const metaDescription = clampMetaDescription(metaDescRaw, articleDescriptionBudget(metaDescRaw, shell.metaDescriptionMaxChars, tragic), articleLocale);
 // Keep Open Graph on the repaired source description. The CTR freshness
 // marker belongs to the SERP meta description and must not rewrite the
 // article's separate social-description contract.
 // Su un lutto la descrizione social si completa dal corpo, come quella SERP:
 // senza la coda generica un estratto breve resterebbe monco.
 const ogSource = tragic ? metaDescPadded : localizedDesc;
 const ogDescription = clampMetaDescription(ogSource, articleDescriptionBudget(ogSource, shell.metaDescriptionMaxChars, tragic), articleLocale);
 // <title>: a dated news article keeps its source headline verbatim so
 // <title>, H1 and NewsArticle.headline remain one identity. Bing's crawler
 // has an explicit exemption for that exact invariant. Evergreen articles
 // are emitted as Article, not NewsArticle, and Events have no such exemption:
 // their emitted title must converge inside the shared cap, including after
 // HTML escaping.
 const isEvent = en.sdType === 'Event';
 const isEvergreenArticle = articleTypeById[en.articleId] === 'evergreen';
 const isNewsArticle = !isEvent && Boolean(en.datePub) && !isEvergreenArticle;
 const baseTitleProbe = titleCollisionKey(localizedTitle);
 const collidesInLocale = (articleTitleCollisions[articleLocale].get(baseTitleProbe) || 0) > 1;
 const articleSlugForLocale = String(urlPath || '').split('/').filter(Boolean).pop() || en.articleId;
 const disamb = collidesInLocale ? articleHashFromSlug(articleSlugForLocale, localizedTitle) : '';
 const escapedTitleLength = (value: string): number => esc(value).length;
 let htmlPageTitle: string;
 if (isNewsArticle) {
  // NewsArticle has a stricter invariant than the generic SERP title cap:
  // <title>, the visible H1 and NewsArticle.headline must remain the source
  // headline byte-for-byte. Do not cap this branch: changing only one of the
  // three fields would invalidate the NewsArticle identity.
  htmlPageTitle = localizedTitle;
 } else if (!disamb) {
  // No collision: keep the brand when it fits, then use the shared
  // word-aware fallback for an overlong WebPage/Event headline. The helper's
  // default deliberately returns long headlines verbatim, so the fallback is
  // required here to satisfy this emitter's hard Bing title contract.
  const brandedTitle = buildTitleWithBrand(
   localizedTitle,
   TITLE_BRAND_SUFFIX,
   TITLE_MAX_CHARS,
   escapedTitleLength,
  );
  htmlPageTitle = escapedTitleLength(brandedTitle) <= TITLE_MAX_CHARS
   ? brandedTitle
   : truncateHeadlineToMeasuredBudget(localizedTitle, TITLE_MAX_CHARS, escapedTitleLength);
 } else {
  // Disambiguator MUST survive (collision-resolution for title-uniqueness).
  // Try brand+disamb first; if it doesn't fit, drop brand and keep disamb;
  // if even headline+disamb overflows, truncate headline (last resort -- the
  // only path where ellipsis truncation is acceptable because the alternative
  // is dropping the (#hash) and breaking the title-uniqueness audit).
  const withBrandAndDisamb = `${localizedTitle}${disamb}${TITLE_BRAND_SUFFIX}`;
  if (escapedTitleLength(withBrandAndDisamb) <= TITLE_MAX_CHARS) {
   htmlPageTitle = withBrandAndDisamb;
  } else {
   const headlinePlusDisamb = `${localizedTitle}${disamb}`;
   if (escapedTitleLength(headlinePlusDisamb) <= TITLE_MAX_CHARS) {
    htmlPageTitle = headlinePlusDisamb;
   } else {
    const truncated = truncateHeadlineToMeasuredBudget(
      localizedTitle,
      TITLE_MAX_CHARS,
      (candidate) => esc(`${candidate}${disamb}`).length,
    );
    htmlPageTitle = `${truncated}${disamb}`;
   }
  }
 }
 const h1Display = isEvent
  ? differentiateH1FromTitle(localizedTitle, htmlPageTitle, articleLocale)
  : localizedTitle;
 const articleBodyLocale = (locale === 'it' || locale === 'en' || locale === 'de' || locale === 'fr') ? locale : 'it';
 // No Italian fallback: a non-Italian page is only emitted when its own body
 // exists (see the `lp` construction), so Italian text never ships under
 // another language's URL.
 const localizedBody = blogBodyByLocale[articleBodyLocale][en.articleId];
 const articleBodyHasPromptPlaceholder = hasArticleBodyPromptPlaceholder(localizedBody);
 const articleWithheldFromIndex = SECTION.kind !== 'canton' && (
  articleBodyHasPromptPlaceholder
  || articleIndexExclusions.has(articleIndexExclusionKey(SECTION.name, en.articleId))
 );
 const allBodyKeys = localizedBody ? Object.keys(localizedBody).filter(k => /^body\d+$/.test(k)).sort((a, b) => {
 const na = parseInt(a.replace('body', ''), 10);
 const nb = parseInt(b.replace('body', ''), 10);
 return na - nb;
 }) : [];
 const bodySections = cleanupArticleBodySections(
  allBodyKeys.map(k => ({ key: k, text: localizedBody?.[k] })),
  { resolveHref: resolveArticleHref },
 );
 const canonicalPath = withTrailingSlash(urlPath);
 const full = `${BASE_URL}${canonicalPath}`;
 // Issue #3010 item 1: shadowed near-duplicate variants (see
 // articleCanonicalOverrides above) resolve to the authoritative
 // pair member's URL here; everything else (JSON-LD url/mainEntityOfPage,
 // sitemap, RSS, routing) still uses this page's own URL/content — the
 // page stays live, only the canonical hint + og:url change.
 const effectiveCanonicalUrl = resolveSwissArticleCanonicalUrl(articleSlugForLocale, articleCanonicalOverrides, full);
 const imgU = `${BASE_URL}${en.img}`;
 const twitterCardMeta = buildTwitterCardMetaTags({
   title: socialTitle,
   description: ogDescription,
 descriptionMaxChars: articleDescriptionBudget(ogDescription, shell.metaDescriptionMaxChars, tragic),
   image: imgU,
   locale: articleLocale,
 });
 const pp = urlPath.slice(1).replace(/&/g, '~and~');
 const href = Object.entries(lp)
 .filter((x): x is [string, string] => x[1] !== null)
 .map(([l, p]) => ` <link rel="alternate" hreflang="${l}" href="${BASE_URL}${withTrailingSlash(p)}">`)
 .concat([` <link rel="alternate" hreflang="x-default" href="${BASE_URL}${withTrailingSlash(lp.it)}">`])
 .join('\n');
 const articleLocaleNav = renderArticleLocaleVariantNavHtml({
  baseUrl: BASE_URL,
  paths: lp,
  currentLocale: articleLocale,
 });

 // Determine author: a Person or editorial-profile Organization from
 // data/authors.ts via authorSlug (SECTION.registry field), Organization
 // fallback when unset —
 // mirrors the SPA's mergeArticleByline (services/authorProfileService.ts)
 // + JSON-LD in components/community/BlogArticles.tsx (~1331-1351) and the
 // visible byline below, so static build + client hydration match (was:
 // hardcoded to a single author for every article, all sections).
 const authorProfile = (en.authorSlug ? getAuthorBySlug(en.authorSlug) : undefined) as ArticleAuthorIdentity | undefined;
 const resolvedAuthor: ResolvedArticleAuthor | undefined = authorProfile
  ? {
   ...authorProfile,
   provenance: resolveArticleProvenance({ aiAssisted: en.aiAssisted }, authorProfile),
  }
  : undefined;
 const articleProvenance = resolvedAuthor
  ? resolvedAuthor.provenance
  : resolveArticleProvenance({ aiAssisted: en.aiAssisted }, undefined);
 const articleTransparencyAuthorName = en.authorName.trim() || resolvedAuthor?.name;
 const articleBylineNote = resolveArticleBylineNote(
  locale,
  resolvedAuthor && { slug: resolvedAuthor.slug, kind: isRealArticleAuthor(resolvedAuthor) ? 'real-author' : 'editorial-profile' },
  articleProvenance.aiAssisted,
 );
 // The one author surface #author-eeat left behind: `article:author` below
 // stayed hardcoded to /chi-siamo/ while byline, JSON-LD and hreflang all
 // moved to the per-article editorial profile. Every OG consumer (Facebook,
 // aggregators) therefore read *every* article — guest-authored ones
 // included — as attributed to the Redazione. Reported 2026-09-03 by the
 // guest author of the 2026-09-02 article, whose byline was correct on the
 // page and wrong in the metadata. Organization fallback keeps /chi-siamo/,
 // which is exactly `authorObj.url` in that branch, so the tag and the
 // JSON-LD author can never disagree again.
 const authorObj: Record<string, unknown> = isRealArticleAuthor(resolvedAuthor)
 ? {
 '@type': 'Person' as const,
 '@id': `${BASE_URL}/autori/${resolvedAuthor.slug}/#person`,
 name: resolvedAuthor.name,
 url: `${BASE_URL}/autori/${resolvedAuthor.slug}/`,
 jobTitle: resolvedAuthor.role,
 sameAs: [resolvedAuthor.social?.linkedin, resolvedAuthor.social?.twitter, resolvedAuthor.social?.mastodon,
 resolvedAuthor.social?.wikidataId ? `https://www.wikidata.org/wiki/${resolvedAuthor.social.wikidataId}` : undefined]
 .filter((value): value is string => typeof value === 'string' && value.length > 0),
 worksFor: { '@type': 'Organization', '@id': `${BASE_URL}/#organization`, name: 'Frontaliere Ticino' },
 }
 : resolvedAuthor
 ? {
 '@type': 'Organization' as const,
 '@id': `${BASE_URL}/autori/${resolvedAuthor.slug}/#profile`,
 name: resolvedAuthor.name,
 url: `${BASE_URL}/autori/${resolvedAuthor.slug}/`,
 description: resolvedAuthor.role,
 disambiguatingDescription: ARTICLE_BYLINE[disclosureLocale(locale)].editorialSignature,
 ...(resolvedAuthor.linkedin ? { sameAs: [resolvedAuthor.linkedin] } : {}),
 parentOrganization: { '@type': 'Organization', name: 'Redazione Frontaliere Ticino', '@id': `${BASE_URL}/chi-siamo/#team`, url: `${BASE_URL}/chi-siamo/` },
 }
 : {
 '@type': 'Organization' as const,
 '@id': `${BASE_URL}/#organization`,
 name: en.authorName || 'Redazione Frontaliere Ticino',
 url: `${BASE_URL}/chi-siamo/`,
 };

 // Issue #6337: `reviewedBy` E-E-A-T signal — only emitted when the
 // article has an explicit entry in articleReviewOverrides (nothing
 // reviewed by default, see shared/articleReviewOverrides.ts header).
 const reviewerSlug = resolveArticleReviewerSlug(en.articleId, articleReviewOverrides);
 const reviewerAuthor = (reviewerSlug ? getAuthorBySlug(reviewerSlug) : undefined) as ArticleAuthorIdentity | undefined;
 const reviewedByObj: Record<string, unknown> | undefined = isRealArticleAuthor(reviewerAuthor)
 ? {
 '@type': 'Person' as const,
 '@id': `${BASE_URL}/autori/${reviewerAuthor.slug}/#person`,
 name: reviewerAuthor.name,
 url: `${BASE_URL}/autori/${reviewerAuthor.slug}/`,
 jobTitle: reviewerAuthor.role,
 sameAs: [reviewerAuthor.social?.linkedin, reviewerAuthor.social?.twitter, reviewerAuthor.social?.mastodon,
 reviewerAuthor.social?.wikidataId ? `https://www.wikidata.org/wiki/${reviewerAuthor.social.wikidataId}` : undefined]
 .filter((value): value is string => typeof value === 'string' && value.length > 0),
 worksFor: { '@type': 'Organization', '@id': `${BASE_URL}/#organization`, name: 'Frontaliere Ticino' },
 }
 : reviewerAuthor
 ? {
 '@type': 'Organization' as const,
 '@id': `${BASE_URL}/autori/${reviewerAuthor.slug}/#profile`,
 name: reviewerAuthor.name,
 url: `${BASE_URL}/autori/${reviewerAuthor.slug}/`,
 description: reviewerAuthor.role,
 ...(reviewerAuthor.linkedin ? { sameAs: [reviewerAuthor.linkedin] } : {}),
 parentOrganization: { '@type': 'Organization', name: 'Redazione Frontaliere Ticino', '@id': `${BASE_URL}/chi-siamo/#team`, url: `${BASE_URL}/chi-siamo/` },
 }
 : undefined;

 // Build the JSON-LD object, respecting source @type (Event vs NewsArticle)
 let ldObj: Record<string, unknown>;

 if (isEvent) {
 // Parse Event-specific fields from the source structuredData block
 const sd = en.sdBlock;
 const sdStr = (field: string): string => {
 const value = lastStaticPropertyValue(sd, field);
 return typeof value === 'string' ? value : '';
 };
 // Parse nested objects or arrays like location, organizer, offers, performer.
 // Source keys are already double-quoted (JSON-LD style), so we only need
 // to resolve `${BASE_URL}` template literals and strip trailing commas.
 const parseNestedValue = (field: string): Record<string, unknown> | unknown[] | null => {
 const raw = readStaticCompositeProperty(sd, field);
 if (!raw) return null;
 try {
 const jsonStr = replaceStaticBaseUrlTemplates(raw, (match: string) => JSON.stringify(resolveStaticTemplateUrl(match, BASE_URL)))
 .replace(/,\s*([\]}])/g, '$1'); // strip trailing commas
 return JSON.parse(jsonStr);
 } catch { return null; }
 };
 const normalizeOfferPrice = (offer: unknown): unknown => {
 if (!offer || typeof offer !== 'object' || Array.isArray(offer)) return offer;
 const record = offer as Record<string, unknown>;
 if (typeof record.price !== 'string') return offer;
 const rawPrice = record.price.trim();
 if (!/^\d+(?:\.\d+)?$/u.test(rawPrice)) return offer;
 const price = Number(rawPrice);
 return Number.isFinite(price) ? { ...record, price } : offer;
 };

 ldObj = {
 '@context': 'https://schema.org',
 '@type': 'Event',
 '@id': `${full}#event`,
 name: sdStr('name') || localizedTitle,
 // repairSerpSnippet anche qui: `localizedDesc` e' gia' riparata al punto di
 // definizione unico, ma questo fallback rilegge structuredData.description
 // GREZZA dal registro e la scavalcava — la riparazione applicata una volta e
 // poi aggirata da un ramo che torna alla sorgente (issue #5453).
 description: repairSerpSnippet(stripLiteralMarkdown(sdStr('description') || '')) || localizedDesc,
 image: heroImageLd(imgU),
 url: full,
 inLanguage: locale,
 author: authorObj,
 speakable: {
 '@type': 'SpeakableSpecification',
 cssSelector: ['article h1', 'article h2', 'article p'],
 },
 };

 // Add Event-specific fields from source
 const startDate = sdStr('startDate');
 const endDate = sdStr('endDate');
 const eventStatus = readStaticStringOrStringArrayProperty(sd, 'eventStatus');
 const eventAttendanceMode = readStaticStringOrStringArrayProperty(sd, 'eventAttendanceMode');
 const previousStartDate = readStaticStringOrStringArrayProperty(sd, 'previousStartDate');
 const isAccessibleForFree = readStaticBooleanProperty(sd, 'isAccessibleForFree');
 if (startDate) ldObj.startDate = startDate;
 if (endDate) ldObj.endDate = endDate;
 if (previousStartDate !== undefined) ldObj.previousStartDate = previousStartDate;
 if (eventStatus !== undefined) ldObj.eventStatus = eventStatus;
 if (eventAttendanceMode !== undefined) ldObj.eventAttendanceMode = eventAttendanceMode;
 if (isAccessibleForFree !== undefined) ldObj.isAccessibleForFree = isAccessibleForFree;

 const location = parseNestedValue('location');
 if (location) ldObj.location = location;
 const organizer = parseNestedValue('organizer');
 if (organizer) ldObj.organizer = organizer;
 const offers = parseNestedValue('offers');
 if (Array.isArray(offers)) ldObj.offers = offers.map(normalizeOfferPrice);
 else if (offers) ldObj.offers = normalizeOfferPrice(offers);
 const performer = parseNestedValue('performer');
 if (performer) ldObj.performer = performer;
 if (!hasCompleteGoogleEventData(ldObj)) {
 // The source has not supplied enough facts for Google's Event report. Keep
 // the public article page discoverable as a WebPage without asserting an
 // incomplete Event or inventing a ticket date/free-admission claim.
 ldObj = {
 '@context': 'https://schema.org',
 '@type': 'WebPage',
 '@id': `${full}#webpage`,
 name: localizedTitle,
 description: localizedDesc,
 image: heroImageLd(imgU),
 url: full,
 inLanguage: locale,
 author: authorObj,
 publisher: ORGANIZATION_LD,
 isPartOf: { '@type': 'WebSite', '@id': `${BASE_URL}/#website`, name: 'Frontaliere Ticino' },
 };
 }
 } else {
 // NewsArticle — Google News eligibility (Publisher Center answer/9607104)
 ldObj = {
 '@context': 'https://schema.org',
 // A corpus entry without an editorial publication date is an evergreen
 // document. Keep it as WebPage until the registry supplies a real date.
 // A dated guide the generator declared evergreen is an Article, not news.
 '@type': !en.datePub ? 'WebPage' : isEvergreenArticle ? 'Article' : 'NewsArticle',
 '@id': `${full}#article`,
 name: localizedTitle,
 headline: localizedTitle,
 description: localizedDesc,
 // ImageObject when the rights are known, not a bare URL string. Google's
 // Article/NewsArticle guidance asks for the image's dimensions so card
 // eligibility can be decided WITHOUT fetching and measuring the file, and
 // Discover's large-image card has a documented 1200px floor — a bare string
 // makes that a fetch-and-hope. The Event branch above already builds its
 // image through this exact helper; this branch, which covers every real
 // news article, did not.
 //
 // A Wikimedia Commons cover with a credit record (P14) carries the photo's
 // creator, credit, copyright notice and licence here instead of the site
 // defaults, which would claim the photo as the site's own.
 image: heroImageLd(imgU, { caption: heroAlt }),
 url: full,
 inLanguage: locale,
 // Author matches the visible localized byline ("Di/By/Von/Par {authorName}") below and the
 // SPA-side Organization schema (#3520) — Google's guidance: structured-data
 // author must match the byline. Organization object defined once
 // above (authorObj), resolved from the article's real authorSlug.
 author: authorObj,
 // Same canonical entity as index.html / SPA (#3524); ORGANIZATION_LD is
 // the single source of truth (services/seo/organizationLd.ts) — was a
 // hand-rolled duplicate pointing at a 404'd logo (/images/logo-192.png).
 publisher: ORGANIZATION_LD,
 // Issue #6337: expert-review signal, present only when the article has
 // an entry in articleReviewOverrides — absent (not a fabricated default)
 // for every article until an editor marks it reviewed. schema.org's
 // `reviewedBy` has `domainIncludes: WebPage` only (verified against
 // schema.org; Article/NewsArticle isn't a listed domain and Google's own
 // Article structured-data guidance doesn't mention the property at all),
 // so it is nested on the `WebPage` entity via `mainEntityOfPage` instead
 // of attached directly to this NewsArticle node — the placement schema.org
 // actually defines, not the type this PR happens to be building.
 mainEntityOfPage: reviewedByObj
 ? { '@type': 'WebPage', '@id': full, name: localizedTitle, url: full, reviewedBy: reviewedByObj }
 : full,
 isPartOf: { '@type': 'WebSite', '@id': `${BASE_URL}/#website`, name: 'Frontaliere Ticino' },
 speakable: {
 '@type': 'SpeakableSpecification',
 cssSelector: ['article h1', 'article h2', 'article p'],
 },
 // Google Discover eligibility fields
 isAccessibleForFree: true,
 articleSection: 'Frontalieri Ticino',
 };
 }
 // A missing editorial date is unknown, not the render time or the other
 // date's event. Keep the same source values in JSON-LD, Open Graph and byline.
 const publishedDate = normalizeDateTime(en.datePub);
 const modifiedDate = normalizeDateTime(en.dateMod);
 const dateByline = buildDateByline(en.datePub, en.dateMod, locale);

 // Article-specific fields (datePublished, dateModified, articleBody, wordCount)
 // are not applicable to Event schema
 if (!isEvent) {
 if (publishedDate) ldObj.datePublished = publishedDate;
 if (modifiedDate) ldObj.dateModified = modifiedDate;

 // articleBody excerpt + wordCount (Google Discover uses this for topic relevance)
 const fullBodyHtml = bodySections.map((s) => s.html).join('\n');
 const excerpt = extractExcerpt(fullBodyHtml, 500);
 if (excerpt) {
 ldObj.articleBody = excerpt;
 ldObj.wordCount = countWords(fullBodyHtml);
 }
 }

 // keywords from article metadata. The corpus keeps them in Italian only, so
 // they are emitted on the Italian page alone: on EN/DE/FR pages they put
 // Italian search terms ("NASpI frontalieri", "frontalieri Ticino") into the
 // structured data of a page written in another language.
 if (en.keywords && articleLocale === 'it') {
 const kw = typeof en.keywords === 'string'
 ? en.keywords.split(',').map((k: string) => k.trim()).filter(Boolean)
 : Array.isArray(en.keywords) ? en.keywords : [];
 if (kw.length > 0) ldObj.keywords = kw;
 }

 const ldJsonStr = inlineScriptJson(ldObj);

 // BreadcrumbList for article pages (enables rich result breadcrumbs in Google)
 const breadcrumbLocale = (locale === 'en' || locale === 'de' || locale === 'fr') ? locale : 'it';
 // A canton section names itself («Articoli Ticino») and points at its
 // landing in THIS locale (`/en/ticino-articles/`). The two historical
 // sections keep their generic label and point at their localized landing.
 const sectionName = SECTION.kind === 'canton'
 ? cantonSectionLabel(SECTION.name, breadcrumbLocale)
 : ARTICLE_BREADCRUMB_SECTION_NAME[breadcrumbLocale];
 const sectionSlug = blogIndexSlug[locale] || SECTION.indexSlug[breadcrumbLocale];
 const sectionCrumbUrl = SECTION.kind === 'canton'
 ? `${BASE_URL}${cantonSectionLandingPath(SECTION.name, breadcrumbLocale)}`
 : `${BASE_URL}${localizedArticleSectionPath(sectionSlug, breadcrumbLocale)}/`;
 const breadcrumbLd = inlineScriptJson({
 '@context': 'https://schema.org',
 '@type': 'BreadcrumbList',
 itemListElement: [
 { '@type': 'ListItem', position: 1, name: 'Home', item: `${BASE_URL}${articleBreadcrumbHomePath(breadcrumbLocale)}` },
 { '@type': 'ListItem', position: 2, name: sectionName, item: sectionCrumbUrl },
 { '@type': 'ListItem', position: 3, name: localizedTitle },
 ],
 });

 // The same trail, visible above the title.
 const breadcrumbNavHtml = `<nav class="${ARTICLE_BREADCRUMB_CLASS}" aria-label="${ARTICLE_BREADCRUMB_ARIA_LABEL[breadcrumbLocale]}"><a href="${articleBreadcrumbHomePath(breadcrumbLocale)}">Home</a><span aria-hidden="true">/</span><a href="${esc(sectionCrumbUrl.slice(BASE_URL.length))}">${esc(sectionName)}</a><span aria-hidden="true">/</span><span aria-current="page">${esc(localizedTitle)}</span></nav>`;

 // Article-specific FAQPage schema: prefer structured `faq` key from body data,
 // fall back to heuristic extraction from H2 headings for evergreen articles.
 let faqLdTag = '';
 let visibleFaqHtml = '';
 const articleCategory = articleCategoryById[en.articleId] ?? '';

 // Try structured FAQ from body data first (new articles with AI-generated FAQ)
 let faqPairsFromData: Array<{ question: string; answer: string }> | null = null;
 const articleBodyData = blogBodyByLocale[articleBodyLocale]?.[en.articleId];
 if (articleBodyData) {
 const faqRaw = articleBodyData['faq'];
 if (faqRaw) {
 try {
 const parsed = JSON.parse(faqRaw);
 if (Array.isArray(parsed) && parsed.length >= 2) {
 faqPairsFromData = parsed
 .filter((p: any) => p.q && p.a && p.q.length > 10 && p.a.length > 20)
 .map((p: any) => ({ question: String(p.q), answer: String(p.a) }));
 if (faqPairsFromData!.length < 2) faqPairsFromData = null;
 }
 if (!faqPairsFromData) faqRejected.set(`${en.articleId}:${locale}`, 'too-few-usable-pairs');
 } catch {
 // Was `catch { /* invalid JSON, fall through to heuristic */ }` — silent.
 // Falling through is right (the heuristic still covers evergreen
 // categories), but staying quiet is how 102 published articles could lose
 // their FAQPage schema and their visible accordion with nothing to look at:
 // no error, no exit code, no line in the build log. The fall-through is
 // kept exactly as it was; only the counter below is new, so a corpus that
 // starts emitting unreadable `.faq` is visible in the build output the
 // same day instead of via a rich-results audit weeks later.
 faqRejected.set(`${en.articleId}:${locale}`, 'json-parse');
 }
 }
 }

 // Use structured FAQ if available, otherwise fall back to heuristic for evergreen articles
 const useFaqPairs = faqPairsFromData ?? (() => {
 if (!EVERGREEN_CATEGORIES.has(articleCategory)) return null;
 const rawBody = blogBodyByLocale[articleBodyLocale]?.[en.articleId];
 if (!rawBody) return null;
 const rawBodyKeys = Object.keys(rawBody).sort((a, b) => {
 const na = parseInt(a.replace(/\D/g, ''), 10);
 const nb = parseInt(b.replace(/\D/g, ''), 10);
 return na - nb;
 });
 const rawBodyText = rawBodyKeys
 .filter(k => k.includes('body'))
 .map(k => rawBody[k])
 .filter(Boolean)
 .join('\n\n');
 const pairs = extractArticleFaqPairs(rawBodyText);
 return pairs.length >= 2 ? pairs : null;
 })();

 if (useFaqPairs && useFaqPairs.length >= 2) {
 const faqSchema = {
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 mainEntity: useFaqPairs.slice(0, 10).map(pair => ({
 '@type': 'Question',
 name: pair.question,
 acceptedAnswer: { '@type': 'Answer', text: pair.answer },
 })),
 };
 faqLdTag = `\n <script type="application/ld+json">${inlineScriptJson(faqSchema)}</script>`;
 faqCount++;

 const faqLabel = locale === 'en' ? 'Frequently Asked Questions'
 : locale === 'de' ? 'Häufig gestellte Fragen'
 : locale === 'fr' ? 'Questions fréquentes'
 : 'Domande frequenti';
 visibleFaqHtml = `<details class="s-lfB4Bo"><summary class="s-qAjSfB">${faqLabel}</summary><dl class="s-4vhLHi">` +
 useFaqPairs.slice(0, 10).map(pair =>
 `<dt class="s-fG2BFJ">${esc(pair.question)}</dt><dd class="s-nrPIRx">${renderArticleInlineMarkup(pair.answer, { resolveHref: resolveArticleHref })}</dd>`
 ).join('') +
 `</dl></details>`;
 }

 const headTags = ` <meta charset="utf-8">
 <meta name="viewport" content="width=device-width, initial-scale=1.0">
 ${FAVICON_LINKS}
 <title>${esc(htmlPageTitle)}</title>
 <meta name="description" content="${esc(metaDescription)}">${tragic ? `\n ${noDescFillerTag(en.articleId)}` : ''}
 <link rel="canonical" href="${effectiveCanonicalUrl}">
 <meta property="og:type" content="article">
 <meta property="og:url" content="${effectiveCanonicalUrl}">
 <meta property="og:title" content="${esc(socialTitle)}">
 <meta property="og:description" content="${esc(ogDescription)}">
 <meta property="og:image" content="${imgU}">
 <meta property="og:image:width" content="${en.imgW}">
 <meta property="og:image:height" content="${en.imgH}">
 <meta property="og:image:type" content="${en.img?.includes('.webp') ? 'image/webp' : 'image/jpeg'}">
 <meta property="og:image:alt" content="${esc(heroAlt)}">
 <meta property="og:locale" content="${LOC_TAG[locale] ?? 'it_CH'}">
 <meta property="og:site_name" content="Frontaliere Ticino">
 ${twitterCardMeta}
 <meta name="robots" content="${articleWithheldFromIndex ? 'noindex,follow' : ARTICLE_ROBOTS_INDEX_ENHANCED}">${articleWithheldFromIndex ? `\n ${ARTICLE_NOINDEX_TARGET_MARKER}` : ''}${SECTION.kind === 'canton' ? `\n ${CORPUS_ROUTE_OWNER_META_TAG}` : ''}
 <meta property="fb:app_id" content="891036063797338">
 ${publishedDate ? `<meta property="article:published_time" content="${esc(publishedDate)}">` : ''}
 ${modifiedDate ? `<meta property="article:modified_time" content="${esc(modifiedDate)}">` : ''}
 <meta property="article:section" content="Frontalieri Ticino">
 <meta property="article:author" content="${esc(String(authorObj.url))}">
${href}
 <link rel="alternate" type="application/rss+xml" title="Frontaliere Ticino" href="${BASE_URL}${articleRssAlternatePath(SECTION, articleLocale)}">
 <script type="application/ld+json">${ldJsonStr}</script>
 <script type="application/ld+json">${breadcrumbLd}</script>${faqLdTag}
 <link rel="icon" type="image/svg+xml" href="/favicon.svg">`;

 // The hero image, as an ELEMENT. Until now the static article HTML carried
 // none: measured on four live article pages with a Googlebot-smartphone UA,
 // `<img` occurred 0 times, `<picture>` 0, `srcset` 0. The only reference was
 // the preload directly below — a preload with no consumer in the document,
 // which is both a wasted high-priority fetch and, more to the point, nothing
 // for Discover to build a card from. The image existed only in the React
 // render (components/community/BlogArticles.tsx), i.e. behind JS execution.
 //
 // `max-image-preview:large` was already set in the head. That directive
 // raises the CAP on preview size; it does not supply an image. With no <img>
 // in the crawled markup the cap applied to nothing — which is why this is the
 // technical half of "appear in Discover", not an editorial one.
 //
 // Same `en.img` URL as the preload on purpose, so the preload finally has its
 // consumer and resolves to one request rather than two. width/height are the
 // MEASURED intrinsic size of this article's own file (resolveHeroSize), not a
 // shared constant, so the box reserved matches the bytes that land — no CLS
 // for Auto Ads to inherit, and no width declared that the file contradicts.
 // Same numbers feed og:image:width/height and the JSON-LD ImageObject, so the
 // three sources cannot disagree. The `/images/blog/...`
 // src is rewritten to the CDN downstream by rewriteBlogImageRefs(), which is
 // attribute-agnostic (it matches the path, not the surrounding attribute) and
 // therefore already covers src= exactly as it covers the preload's href=.
 const heroFigureHtml =
 `<figure class="my-4" data-ft-layout-hero><img src="${en.img}" alt="${esc(heroAlt)}" width="${en.imgW}" height="${en.imgH}" fetchpriority="high" decoding="async" class="w-full h-auto rounded-lg"></figure>`;

 // P14: the cover's credit, at the end of the article (owner decision), after
 // the FAQ and before the related articles. Empty for an uncredited cover, so
 // those pages stay byte-identical. No caption on the hero above.
 const imageCreditHtml = imageCredit ? renderImageCreditHtml(imageCredit, articleLocale) : '';
 // Historical sections have a locale-aware article landing. Keep the canton
 // fallback unchanged until its separate route/feed contract is published.
 const articleSectionNavPath = SECTION.kind === 'canton'
  ? `/${SECTION.indexSlug.it}/`
  : `${localizedArticleSectionPath(blogIndexSlug[articleLocale] ?? SECTION.indexSlug[articleLocale], articleLocale)}/`;

 const blogPreloads = [
 `<link rel="preload" as="image" href="${en.img}" fetchpriority="high">`,
 ].filter(Boolean).join('\n ');

 if (hasSpaBundle) {
 // bodySections are already-rendered HTML (headings/lists/links) from cleanupArticleBodySections;
 // Pair each rendered body with its heading by stable key (bodyN, not post-filter
 // array index) — an empty body2 must not shift body3's html onto body2's heading.
 const bodyDerivedSections = bodySections.map(({ key, html }) => {
 const n = parseInt(key.replace(/^body/, ''), 10);
 return {
 heading: articleBodySectionLabel(articleBodyLocale, n),
 html,
 };
 });
 // Generic prose only for an article with no body at all: a short article is
 // published as it is, never padded (#23007). The prose still needs escaping.
 const sectionSource = bodyDerivedSections.length
 ? bodyDerivedSections
 : buildArticleSeoSections(articleBodyLocale, localizedTitle, localizedDesc, en.keywords, SECTION.name)
 .map((section) => ({
 heading: section.heading,
 html: section.paragraphs.map((paragraph) => `<p>${esc(paragraph)}</p>`).join(''),
 }));
 // Duplicate generic headings (bodyN, n>=3 all map to the third label)
 // collapse to a single visible <h2>; repeats keep content + aria-label (#3521).
 const articleBodyHtml = renderArticleDerivedSectionsHtml(sectionSource);
 const editorialSummary = isEvent ? null : extractArticleEditorialSummary(allBodyKeys.map(key => localizedBody?.[key] ?? ''));
 const summaryIndex = editorialSummary
  ? bodySections.findIndex(({ key }) => key === allBodyKeys[editorialSummary.segmentIndex])
  : -1;
 const summaryHtml = editorialSummary && cleanupArticleBodySections(
  [{ key: 'summary', text: editorialSummary.markdown }],
  { resolveHref: resolveArticleHref },
 )[0]?.html;
 const gatePrefix = Boolean(summaryHtml && summaryIndex >= 0
  && sectionSource[summaryIndex].html.split(summaryHtml).length === 2);
 let displayArticleBodyHtml = articleBodyHtml;
 if (gatePrefix && summaryHtml) {
  const source = sectionSource.map((section, index) => index === summaryIndex ? {
   ...section,
   html: section.html.replace(summaryHtml, () =>
    `<div data-ft-layout-summary-source>${summaryHtml}</div>${renderArticleLayoutPrefixCommit()}`),
  } : section);
  let sectionIndex = 0;
  // The article section serializer emits these outer tags. Body Markdown is escaped.
  displayArticleBodyHtml = renderArticleDerivedSectionsHtml(source).replace(
   /<section(?=[ >])/g,
   tag => sectionIndex++ <= summaryIndex ? `${tag} data-ft-x1-reflow` : tag,
  );
 }
 const layoutMode = gatePrefix ? 'prefix' : editorialSummary ? 'control' : 'direct';
 const reflowAttribute = gatePrefix ? ' data-ft-x1-reflow' : '';
 const shareLabel = {
  it: 'Condividi su WhatsApp', en: 'Share on WhatsApp',
  de: 'Auf WhatsApp teilen', fr: 'Partager sur WhatsApp',
 }[articleBodyLocale];
 const [copyLabel, copiedLabel] = {
  it: ['Copia link', 'Copiato!'], en: ['Copy link', 'Copied!'],
  de: ['Link kopieren', 'Kopiert!'], fr: ['Copier le lien', 'Copié !'],
 }[articleBodyLocale];
 // No `>` in the handler: tag strippers would read the rest as page text.
 const copyLinkHtml = `<button type="button" value="${esc(effectiveCanonicalUrl)}" data-copied="${copiedLabel}" onclick="var b=this;if(navigator.clipboard)navigator.clipboard.writeText(b.value).then(function(){b.textContent=b.dataset.copied},function(){})">${copyLabel}</button>`;
 const treatmentShareHtml = isEvent ? '' : `<div data-ft-layout-share><a href="https://wa.me/?text=${encodeURIComponent(effectiveCanonicalUrl)}" target="_blank" rel="noopener noreferrer">${shareLabel}</a>${copyLinkHtml}</div>`;
 const staticBodyHtml = sectionSource.map((section) => section.html).join(' ');
 const staticBodyText = decodeHtmlText(staticBodyHtml.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
 const articleAtfVariant = resolveArticleDetailAtfAdVariant(
  process.env[ARTICLE_DETAIL_ATF_AD_TEST_VARIANT_RC_KEY],
 );
 const articleAtfEligible = !isEvent
  && !articleBodyHasPromptPlaceholder
  && sectionSource.length >= 3
  && countWords(staticBodyHtml) >= 220
  && staticBodyText.length >= 1400;
 const articleAtfAdHtml = articleAtfEligible
  && articleAtfVariant === ARTICLE_DETAIL_ATF_TREATMENT_VARIANT
  && staticAdSlotHtml
  ? staticAdSlotHtml('article-atf', {
   collapseWhenUnfilled: true,
   placement: 'article-atf',
   experimentId: ARTICLE_DETAIL_ATF_EXPERIMENT_ID,
   experimentVariant: articleAtfVariant,
  })
  : '';
 const articleAtfBlockerOnlyHtml = articleAtfEligible && !articleAtfAdHtml
  ? `<div class="ft-article-atf-ad"${reflowAttribute} data-house="article-atf" data-ft-house-blocker-only="true" data-ft-house-height="${ARTICLE_DETAIL_ATF_PLACEHOLDER_HEIGHT}" data-ft-article-atf-slot="true" data-ad-experiment="${ARTICLE_DETAIL_ATF_EXPERIMENT_ID}" data-ad-variant="${articleAtfVariant}" aria-label="advertisement"><div data-ft-house-google=""></div></div>`
  : '';
 const articleAtfMarkup = articleAtfAdHtml
  ? `<div class="ft-article-atf-ad"${reflowAttribute} data-ft-article-atf-slot="true" data-ad-experiment="${ARTICLE_DETAIL_ATF_EXPERIMENT_ID}" data-ad-variant="${articleAtfVariant}" aria-label="advertisement">${articleAtfAdHtml}</div>`
  : articleAtfBlockerOnlyHtml;
 const articleAtfDiagMarker = !isEvent && articleAtfVariant === ARTICLE_DETAIL_ATF_TREATMENT_VARIANT
  ? `<meta name="ft-article-atf-variant" data-ad-experiment="${ARTICLE_DETAIL_ATF_EXPERIMENT_ID}" data-ad-variant="${articleAtfVariant}">`
  : '';
 return `<!DOCTYPE html>
<html lang="${locale}">
 <head>
${headTags}
 ${ARTICLE_NARROW_AD_LAYOUT_STYLE}
 <style>${ARTICLE_BREADCRUMB_STYLE}</style>
 ${isEvent ? '' : `<style>${ARTICLE_LAYOUT_STYLE}</style>${renderArticleLayoutPreviewBootstrap(layoutMode)}`}
 ${articleAtfDiagMarker}
 ${CDN_PRECONNECT_HINT ? `${CDN_PRECONNECT_HINT}\n ` : ''}${blogPreloads}
 <script>if(localStorage.theme==='dark')document.documentElement.classList.add('dark');window.__ARTICLE_TITLE__=${inlineScriptJson(localizedTitle)}</script>
 ${CRITICAL_CSS_LINK}
 <link rel="preload" href="/fonts/inter-latin.woff2" as="font" type="font/woff2" crossorigin>
 <link rel="preload" href="/fonts/space-grotesk-latin.woff2" as="font" type="font/woff2" crossorigin>
 <link rel="preload" as="style" crossorigin href="/assets/${entryCss}" data-clarity-unmask="true">
 <link rel="stylesheet" href="/assets/${entryCss}" crossorigin media="print" onload="this.media='all'" data-clarity-unmask="true">
 <noscript><link rel="stylesheet" crossorigin href="/assets/${entryCss}" data-clarity-unmask="true"></noscript>
 ${ASYNC_CSS_FALLBACK_SCRIPT}${preloadTag}
 ${asyncCssLink(`/assets/${SEO_STATIC_CSS_FILENAME}`)}
 ${GTAG_SNIPPET}
 ${ADSENSE_SNIPPET}
 ${META_PIXEL_SNIPPET}
 ${PARTNERIZE_TAG_SNIPPET}
 ${OFFERWALL_FC_SNIPPET}
 </head>
 <body class="bg-surface-alt text-heading overflow-x-hidden">
${articleRootShell(true)}<main class="seo-static-content"><article class="ft-blog-article"${isEvent ? '' : ' data-ft-layout-static'}>${breadcrumbNavHtml}${isEvent ? '' : `<div data-ft-layout-opening${reflowAttribute}><div data-ft-layout-header>`}<h1>${esc(h1Display)}</h1>${isEvent ? '' : '</div>'}<p class="article-byline s-L_lk4l">${ARTICLE_BYLINE[disclosureLocale(locale)].by} ${en.authorSlug && en.authorName ? `<a href="/autori/${en.authorSlug}/" rel="author">${esc(en.authorName)}</a>` : esc(en.authorName || 'Redazione Frontaliere Ticino')}${articleBylineNote ? ` (${esc(articleBylineNote)})` : ''}${dateByline ? ` · ${dateByline}` : ''}</p>${heroFigureHtml}<p>${esc(localizedVisibleExcerpt)}</p>${isEvent ? '' : '</div>'}${articleAtfMarkup}${displayArticleBodyHtml}${visibleFaqHtml}${imageCreditHtml}${buildArticleTransparencyAside(locale, articleTransparencyAuthorName, articleProvenance, articleBodyHtml)}${buildRelatedArticlesHtml(en.articleId, articleCategoryById[en.articleId] || '', locale, { title: localizedTitle, excerpt: localizedDesc, keywords: en.keywords })}${articleLocaleNav}${renderArticleSiteNav(SECTION, locale, articleSectionNavPath)}${buildArticleLegalNav(locale)}${treatmentShareHtml}</article></main>${ARTICLE_FOOTER_ROOT}
 <script type="module" crossorigin fetchpriority="high" src="/assets/${entryJs}"></script>
 </body>
</html>`;
 }

 // Bundle-less fallback. Currently unreachable: `hasSpaBundle` is typed
 // `true` (spaBundleResolver throws on a missing bundle rather than returning
 // false), so the `if (hasSpaBundle)` above never falls through. Kept in
 // parity with the rich branch (and with staticPagesPlugin's own bundle-less
 // fallback) so that — if the resolver invariant ever changes — article pages
 // emitted here still carry the Offerwall FC snippet and never silently lose
 // revenue. Defense-in-depth, not a live branch.
 return `<!DOCTYPE html>
<html lang="${locale}">
 <head>
${headTags}
 ${ARTICLE_NARROW_AD_LAYOUT_STYLE}
 <style>${ARTICLE_BREADCRUMB_STYLE}</style>
 <noscript><meta http-equiv="refresh" content="0;url=/?p=${pp}"></noscript>
 ${GTAG_SNIPPET}
 ${ADSENSE_SNIPPET}
 ${META_PIXEL_SNIPPET}
 ${PARTNERIZE_TAG_SNIPPET}
 ${OFFERWALL_FC_SNIPPET}
 </head>
 <body>
 ${articleRootShell(false)}<main class="seo-static-content"><article class="ft-blog-article">${breadcrumbNavHtml}<h1>${esc(h1Display)}</h1>${heroFigureHtml}<p>${esc(localizedVisibleExcerpt)}</p>${imageCreditHtml}${articleLocaleNav}${renderArticleSiteNav(SECTION, locale, articleSectionNavPath)}${buildArticleLegalNav(locale)}</article></main>${ARTICLE_FOOTER_ROOT}
 </body>
</html>`;
 };

 // Italian (primary)
 const itHtml = html('it', en.path);
 const flatItHtml = itHtml.replace(/\s*<script>location\.replace\([^<]*\)<\/script>/, '');
 // canonicalPath is captured WITH trailing slash from seo-blog*.ts. The
 // sibling index.html target wants the trailing slash, but the flat .html
 // sibling must NOT inherit it — `path.join(distDir, '/foo/' + '.html')`
 // emits a dotfile `dist/foo/.html` that GitHub Pages serves with
 // content-type=application/octet-stream for the URL `/foo/`, masking the
 // real `index.html`. Strip the trailing slash before the `.html` concat.
 const itFlatPath = en.path.replace(/\/+$/, '');
 collector.add(np.join(distDir, en.path, 'index.html'), itHtml);
 collector.add(np.join(distDir, itFlatPath + '.html'), flatItHtml);
 count++;
 writtenPaths.it = np.join(en.path, 'index.html').replace(/^\/+/, '');
 writtenFlatPaths.it = (itFlatPath + '.html').replace(/^\/+/, '');
 writtenUrls.it = `${BASE_URL}${withTrailingSlash(en.path)}`;

 // EN / DE / FR
 for (const [loc, lPath] of Object.entries(lp)) {
 if (loc === 'it' || !lPath) continue;
 const locHtml = html(loc, lPath);
 const flatLocHtml = locHtml.replace(/\s*<script>location\.replace\([^<]*\)<\/script>/, '');
 // Defense-in-depth: locale paths are built without trailing slash
 // (`/${l}/${bs}/${as}`) but normalize anyway in case the source convention
 // changes.
 const locFlatPath = lPath.replace(/\/+$/, '');
 collector.add(np.join(distDir, lPath, 'index.html'), locHtml);
 collector.add(np.join(distDir, locFlatPath + '.html'), flatLocHtml);
 count++;
 writtenPaths[loc] = np.join(lPath, 'index.html').replace(/^\/+/, '');
 writtenFlatPaths[loc] = (locFlatPath + '.html').replace(/^\/+/, '');
 writtenUrls[loc] = `${BASE_URL}${withTrailingSlash(lPath)}`;
 }

 writtenEntries.push({
 articleId: en.articleId,
 paths: writtenPaths,
 flatPaths: writtenFlatPaths,
 urls: writtenUrls,
 img: en.img,
 });
 }

 totalEntries += entries.length;
 } // end for (const SECTION of SECTIONS.filter(...))

 const written = await collector.flush();
 const skippedHash = collector.skippedByHash;
 console.log(`\x1b[36m[og-pages]\x1b[0m [${opts.section}] Generated ${count} OG landing pages for ${totalEntries} articles (${faqCount} with FAQPage schema) — wrote ${written}, skipped ${skippedHash} unchanged`);
 // Never fatal: the heuristic fallback stays in charge and a corpus defect
 // must not be able to fail a build. But it is no longer invisible.
 if (faqRejected.size > 0) {
 const byReason = new Map<string, number>();
 for (const reason of faqRejected.values()) byReason.set(reason, (byReason.get(reason) ?? 0) + 1);
 const breakdown = [...byReason].map(([r, n]) => `${r}=${n}`).join(', ');
 const sample = [...faqRejected.keys()].slice(0, 5).join(', ');
 console.warn(`\x1b[33m[og-pages]\x1b[0m [${opts.section}] ${faqRejected.size} article page(s) carry a .faq that produced no FAQPage (${breakdown}) — e.g. ${sample}`);
 }
 return { written, entries: writtenEntries };
}

/**
 * Vite plugin wrapper — thin shell around {@link renderArticlePages}.
 * Runs the SAME render logic once per section (frontaliere, svizzera) with
 * no `onlyArticleId`, so full-build output is byte-identical to before this
 * function was extracted (#4837 stream A). Do not add per-section logic
 * here — it belongs in renderArticlePages so the fast single-article path
 * (scripts/publish-article-fast.mjs) gets it for free.
 *
 * **Build-time emit skip (issue #4881 Fase 5).** Both article sections
 * already serve fully from their own per-locale shard repos
 * (`ARTICOLIFRONTALIERE_SHARD_LIVE` / `ARTICOLISVIZZERA_SHARD_LIVE`, #4881
 * Fase 1/3/3-bis/4) — the full build's own copy of the ~29,600 article
 * pages is redundant weight in the monolith `dist/` that deploy.yml's
 * full-replace push loop then force-pushes over the shard on every deploy,
 * even though `scripts/publish-article-fast.mjs` already keeps the shard
 * incrementally current. `ARTICOLIFRONTALIERE_BUILD_EMIT_SKIP` /
 * `ARTICOLISVIZZERA_BUILD_EMIT_SKIP` (repo variables, same per-section
 * convention as `<SECTION>_SHARD_LIVE`, plumbed into this job's env by
 * deploy.yml) let the owner turn off one section's build-time emission at
 * a time once rehydration (`scripts/lib/rehydrate-section-shards.sh`) is
 * verified to keep post-deploy dist-walking audits green — WITHOUT a code
 * change, same instant-rollback shape as every other shard-live flag.
 * Default (unset) = unchanged legacy behavior: both sections keep emitting
 * into the monolith build exactly as before this flag existed. MUST be
 * flipped true here in lockstep with excluding the section from
 * deploy.yml's push loop (never emit-off with push-loop still active —
 * that would force-push a near-empty tree over the live shard).
 * `renderArticlePages` itself is UNCHANGED and stays exported/callable —
 * `scripts/publish-article-fast.mjs` (single-article fast path) and
 * `scripts/rerender-article-corpus.mjs` (corpus re-render) both call it
 * directly, bypassing this plugin entirely; only the closeBundle
 * invocation below is ever skipped.
 */
export function ogPagesPlugin(rootDir: string): Plugin {
 return {
 name: 'og-pages',
 apply: 'build',
 enforce: 'post',
 async closeBundle() {
 const np = await import('node:path');
 const distDir = np.resolve(rootDir, 'dist');
 // One render per active Pages-shard section, in core order (frontaliere,
 // svizzera), keyed by the section's shardKey. The flags stay literal,
 // strict `=== 'true'` reads (tests/build-emit-skip-gate.test.ts pins both),
 // so a shard section without its own flag fails loudly instead of being
 // emitted or skipped by guesswork. Canton sections have no shard (shardKey
 // null): the corpus prerenders them to R2, so the monolith build never
 // emits them.
 const emitSkipByShard: Record<string, boolean> = {
 articolifrontaliere: process.env.ARTICOLIFRONTALIERE_BUILD_EMIT_SKIP === 'true',
 articolisvizzera: process.env.ARTICOLISVIZZERA_BUILD_EMIT_SKIP === 'true',
 };
 const results: Array<{ name: string; skipped: boolean; written: number; entries: number }> = [];
 for (const descriptor of SITE_RENDERED_ARTICLE_SECTION_DESCRIPTORS) {
 if (descriptor.shardKey === null) continue;
 if (!Object.prototype.hasOwnProperty.call(emitSkipByShard, descriptor.shardKey)) {
 throw new Error(`[og-pages] nessun flag BUILD_EMIT_SKIP per lo shard "${descriptor.shardKey}" (sezione ${descriptor.name})`);
 }
 const skipped = emitSkipByShard[descriptor.shardKey];
 const out = skipped
 ? { written: 0, entries: [] }
 : await renderArticlePages({ rootDir, distDir, section: descriptor.name });
 results.push({ name: descriptor.name, skipped, written: out.written, entries: out.entries.length });
 }
 const written = results.reduce((sum, r) => sum + r.written, 0);
 const totalArticles = results.reduce((sum, r) => sum + r.entries, 0);
 const skippedNames = results.filter((r) => r.skipped).map((r) => r.name);
 const skipNote = skippedNames.length > 0
 ? ` (build-time emit SKIPPED for ${skippedNames.join(', ')} — served from shard, see ARTICOLI*_BUILD_EMIT_SKIP)`
 : '';
 console.log(`\x1b[36m[og-pages]\x1b[0m Done — wrote ${written} files across ${totalArticles} article(s) total (${results.map((r) => r.name).join(' + ')}).${skipNote}`);
 },
 };
}
