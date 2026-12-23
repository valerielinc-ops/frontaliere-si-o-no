/**
 * Shared SPA-shell wrapper for SEO feature pages.
 *
 * Why this exists
 * ---------------
 * The 6 SEO feature plugins (fuel-daily, weekly-employers, job-market-snapshot,
 * health-premiums, border-wait, orphan-query) originally emitted HTML that
 * bypassed the site's SPA shell:
 *
 *   <body>
 *     <div id="root"></div>                 <-- EMPTY, React cannot hydrate
 *     <main style="font-family:system-ui">  <-- OUTSIDE #root, bare font
 *       ...content...
 *     </main>
 *   </body>
 *
 * Production curl'ing those URLs revealed: no header nav, no footer, no site
 * theme, system-ui font everywhere. Users landed on orphan-looking pages.
 *
 * This helper wraps the canonical `buildSimplePage()` from htmlTemplate.ts
 * so every SEO feature page renders with:
 *
 *   - `<body class="bg-surface-alt text-heading overflow-x-hidden">` (theme)
 *   - `<script type="module" src="/assets/index-entry.js">` (SPA hydration)
 *   - `<link rel="stylesheet" href="/assets/index.css">` (site CSS)
 *   - `<div id="root">` containing the SEO content (React hydrates after load)
 *
 * Entry asset resolution
 * ----------------------
 * The entry JS/CSS filenames are STABLE (fixed by vite.config.ts
 * `entryFileNames`/`assetFileNames`, see `./spaEntryFilenames.ts`) — known
 * at config-authoring time, not discovered from a build artifact.
 * {@link resolveEntryAssets} just returns those constants; it does not
 * check `dist/assets/` at all.
 *
 * A prior version gated this on `fs.existsSync(dist/assets/<file>)` at
 * closeBundle time, on the theory that plain asset files are reliably
 * present there. That theory turned out to be false for this build: on
 * 2026-07-26, `dist/assets/index-entry.js` / `index.css` were repeatedly
 * still absent from disk when closeBundle-time plugins ran (Rollup's write
 * phase not yet finished, see `spaBundleResolver.ts` header for the
 * incident detail) — and because this function degrades to `''` instead
 * of throwing, that race silently stripped the SPA hydration `<script>`/
 * `<link>` tags from SEO pages instead of failing the build loudly. Since
 * callers only need the filename *string* (Rollup guarantees the file
 * exists by the time the `vite build` process exits, long after any HTML
 * referencing it was generated), there is no correctness reason to gate on
 * disk state mid-build at all. Actual presence on disk is verified once,
 * after the whole build process exits, by
 * `scripts/verify-spa-entry-assets.mjs`.
 *
 * {@link resolveEntryAssets} caches the result per-build (keyed by distDir)
 * purely to keep the Map-based API tests already exercise; the underlying
 * lookup is a plain constant return, not a disk check.
 */

import np from 'node:path';
import { buildSimplePage, type SimplePageOpts } from '../htmlTemplate';
import { jobBoardHeadTags } from '../jobBoardGpt';
import { pruneStaticInfeedAdsToContentRatio } from '../lib/adSlotHtml';
import { renderHubChromeSplit, type HubKey, type HubLocale, type HubHero } from './hubChrome';
import { normalizeShellTitle } from './titleSuffix';
import { buildTwitterCardMetaTags } from './twitterCardMeta';
import { minifyHtml } from './htmlMinify';
import { SPA_ENTRY_JS_FILENAME, SPA_ENTRY_CSS_FILENAME } from './spaEntryFilenames';
import { normalizeStructuredData } from '../../services/seo/schema-normalizers';
import { localizeBreadcrumbHome } from './breadcrumbHome';
import { paginationPageFromPath } from './paginationIndexPolicy';
import { assertNoSearchMetrics } from './searchMetricsGuard';
import { PAGINATION_NOINDEX_TARGET_MARKER } from '../../packages/articles/engine/shared/paginationNoindexMarker.mjs';

// `normalizeShellTitle` vive ora in ./titleSuffix.ts (modulo foglia), cosi'
// che l'invariante di round-trip col confronto h1/title di
// `differentiateH1FromTitle` sia testabile senza trascinarsi dietro la
// superficie di asset SSG di questo modulo (htmlTemplate → constants legge
// `public/assets/**` a module scope). Vedi il suo docblock e
// `tests/seo/h1-title-brand-roundtrip.test.ts` — #5831 item 4.
//
// Il default di `measureLength` la' dentro e' un escape inline byte-identico
// all' `esc` di htmlTemplate usato prima qui (stesse quattro sostituzioni,
// stesso ordine): il budget resta misurato sulla stringa ESCAPED. E' inline e
// non importato perche' titleSuffix.ts e' `mode: identical` e va copiato a
// mano sul corpus, dove `shared/htmlEscape.ts` non esiste — vedi il suo
// docblock. L'equivalenza fra le due copie e' pinnata dal test.

/**
 * Add stable identities to the two repeated entities emitted by static SEO
 * generators. The shell receives already-serialized JSON-LD, so this one
 * pass also covers generators whose source is on another workstream (for
 * example job and border-wait pages) without changing their emitters.
 */
export function normalizeStaticJsonLdScripts(
  scripts: readonly string[] | undefined,
  options: { readonly allowNameOnlyOrganizationIds?: boolean; readonly locale?: string } = {},
): string[] {
  const allowNameOnlyOrganizationIds = options.allowNameOnlyOrganizationIds !== false;
  return (scripts ?? []).map((raw) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return raw;
    }

    const normalized = localizeBreadcrumbHome(
      normalizeStructuredData(parsed, { allowNameOnlyOrganizationIds }),
      options.locale,
    );
    const serialized = JSON.stringify(normalized).replace(/</g, '\\u003c');
    const original = JSON.stringify(parsed).replace(/</g, '\\u003c');
    return serialized === original ? raw : serialized;
  });
}

/** Cached entry-asset resolution, keyed by distDir absolute path. */
interface EntryAssets {
  entryJs: string;
  entryCss: string;
}

const ENTRY_CACHE = new Map<string, EntryAssets>();

/**
 * Resolve the SPA entry JS + CSS bare filenames.
 *
 * These are STABLE, fixed by vite.config.ts (`entryFileNames`/
 * `assetFileNames` — see `./spaEntryFilenames.ts`) — known at
 * config-authoring time, so this returns them directly with no disk I/O.
 * Actual on-disk presence is verified once, post-build, by
 * `scripts/verify-spa-entry-assets.mjs`.
 */
export function resolveEntryAssets(distDir: string): EntryAssets {
  const cached = ENTRY_CACHE.get(distDir);
  if (cached) return cached;

  const out: EntryAssets = { entryJs: SPA_ENTRY_JS_FILENAME, entryCss: SPA_ENTRY_CSS_FILENAME };
  ENTRY_CACHE.set(distDir, out);
  return out;
}

/** Clear the entry-assets cache (used by tests so repeated runs re-resolve). */
export function clearEntryAssetsCache(): void {
  ENTRY_CACHE.clear();
}

/**
 * Read one HTML attribute from a tag without depending on the minifier's
 * choice of quoted or unquoted values. Build-time callers pass generated HTML
 * here, so a small attribute reader is enough and avoids pulling a DOM parser
 * into every SEO build.
 */
function htmlAttribute(tag: string, name: string): string | undefined {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = tag.match(
    new RegExp(`\\b${escapedName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'),
  );
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

const LOCALE_VARIANT_CODES = ['it', 'en', 'de', 'fr'] as const;
const LOCALE_VARIANT_LABELS: Record<string, string> = {
  it: 'Italiano',
  en: 'English',
  de: 'Deutsch',
  fr: 'Français',
};
const LOCALE_VARIANT_ARIA: Record<string, string> = {
  it: 'Versioni linguistiche',
  en: 'Language versions',
  de: 'Sprachversionen',
  fr: 'Versions linguistiques',
};

/**
 * Turn the canonical hreflang contract into visible body links.
 *
 * `<link rel="alternate">` is deliberately head-only and therefore does not
 * participate in the static BFS crawl. Every generated locale page already
 * knows its reciprocal alternates; exposing the same finite set in the body
 * keeps those pages discoverable without a second route table.
 */
export function renderLocaleVariantNavHtml(
  hreflangHtml: string,
  currentLocale: string,
): string {
  const byLocale = new Map<string, string>();
  for (const tag of hreflangHtml.match(/<link\b[^>]*>/gi) ?? []) {
    const lang = htmlAttribute(tag, 'hreflang')?.toLowerCase();
    const href = htmlAttribute(tag, 'href');
    if (!lang || !href || !LOCALE_VARIANT_CODES.includes(lang as (typeof LOCALE_VARIANT_CODES)[number])) continue;
    if (!byLocale.has(lang)) byLocale.set(lang, href);
  }
  if (byLocale.size < 2) return '';
  const links = LOCALE_VARIANT_CODES
    .filter((code) => byLocale.has(code))
    .map((code) => `<a href="${byLocale.get(code)}">${LOCALE_VARIANT_LABELS[code]}</a>`)
    .join(' · ');
  const aria = LOCALE_VARIANT_ARIA[currentLocale] ?? LOCALE_VARIANT_ARIA.it;
  return `<nav class="seo-locale-variants" aria-label="${aria}">${links}</nav>`;
}

/**
 * Return the URL path used for comparing same-resource preload hints.
 *
 * Hero markup uses a site-relative `/og/` path while a few older emitters use
 * an origin-absolute URL. Comparing the parsed path keeps those forms from
 * producing duplicate preloads and also remains correct after the deploy
 * step rewrites `/og/` to the image CDN.
 */
function resourcePath(value: string): string {
  const decoded = value.replace(/&amp;/g, '&');
  try {
    const parsed = new URL(decoded, 'https://frontaliere.local');
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return decoded;
  }
}

/**
 * Build the LCP preload for the shared generated SEO hero, when present.
 *
 * `renderSeoHeroImage()` deliberately owns only the body `<img>` because its
 * callers do not have access to the final document head. The shell is the one
 * place all those pages share, so it can derive the hint from the marker that
 * already identifies the generated card. Existing callers that supplied the
 * same hero preload (the annual report page, for example) are left untouched.
 */
export function buildSeoHeroPreload(
  bodyHtml: string,
  extraHeadHtml = '',
): string {
  const imageTags = bodyHtml.match(/<img\b[^>]*>/gi) ?? [];
  const heroTag = imageTags.find((tag) => htmlAttribute(tag, 'data-seo-hero') !== undefined);
  if (!heroTag) return '';

  const heroSrc = htmlAttribute(heroTag, 'src');
  if (!heroSrc) return '';
  const heroPath = resourcePath(heroSrc);

  const existingImagePreload = (extraHeadHtml.match(/<link\b[^>]*>/gi) ?? []).some((tag) => {
    const rel = htmlAttribute(tag, 'rel');
    const as = htmlAttribute(tag, 'as');
    return rel?.toLowerCase() === 'preload'
      && as?.toLowerCase() === 'image'
      && resourcePath(htmlAttribute(tag, 'href') ?? '') === heroPath;
  });
  if (existingImagePreload) return '';

  const escapedSrc = heroSrc
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<link rel="preload" as="image" href="${escapedSrc}" type="image/webp" fetchpriority="high">`;
}

export interface SeoPageShellOpts {
  locale: string;
  title: string;
  description: string;
  /** Full canonical URL including `https://` prefix. */
  canonicalUrl: string;
  /** Pre-rendered hreflang `<link>` tags joined by newlines. */
  hreflangHtml?: string;
  /** Emit a complete X Card; defaults to true, with explicit opt-out for page families. */
  includeTwitterCard?: boolean;
  /** Inner content HTML — placed inside `<div id="root"><main class="static-job-page">...</main></div>`. */
  bodyHtml: string;
  /** JSON-LD payloads as stringified JSON (one entry per `<script>` tag). */
  jsonLdScripts?: string[];
  /** Whether name-only Organization nodes may receive a synthetic fallback ID. */
  allowNameOnlyOrganizationIds?: boolean;
  /** Per-page og:image override. Defaults to site-wide og-image.png (1200×630). */
  ogImage?: string;
  ogImageWidth?: number;
  ogImageHeight?: number;
  ogImageType?: string;
  ogImageAlt?: string;
  /** Additional `<head>` HTML (extra meta, prev/next links, etc.). MUST NOT contain og:image — use ogImage. */
  extraHeadHtml?: string;
  /** Override OG locale (e.g. `en_US`). Defaults to locale-mapped value. */
  ogLocale?: string;
  /** Robots meta. Defaults to `index,follow`. */
  robots?: string;
  /** OG type. Defaults to `website`. */
  ogType?: string;
  /**
   * Absolute path to the Vite dist directory. Used to resolve the hashed
   * entry JS/CSS. In tests (no prior build) pass undefined and the page
   * will render without hydration tags (but the body class + `<div id="root">`
   * shell are still emitted).
   */
  distDir?: string;
  /**
   * When true, the caller's `bodyHtml` is inserted directly inside
   * `<div id="root">` without the default inner `<main class="static-job-page">`
   * wrap. Use this when `bodyHtml` already contains its own `<main>`
   * element (all 6 SEO feature plugins do).
   *
   * Ignored when {@link seoContentOutsideRoot} is true (the outside-root mode
   * promotes a leading caller-owned `<main>` or wraps plain inner HTML in the
   * canonical static wrapper).
   */
  skipMainWrap?: boolean;
  /**
   * When true (DEFAULT for {@link buildSeoPageHtml}), the SEO content is
   * emitted OUTSIDE `<div id="root">` so React's SPA hydration cannot
   * visually replace it. See SimplePageOpts.seoContentOutsideRoot for the
   * full rationale (fixes the bait-and-switch UX bug where a per-station
   * fuel page would get replaced by the generic fuel comparator on hydrate).
   *
   * Set to false only for callers that genuinely need React to hydrate
   * the SEO content area as part of the SPA tree (none currently).
   */
  seoContentOutsideRoot?: boolean;
  /**
   * When provided, the caller's `bodyHtml` is wrapped in the canonical hub
   * sub-navigation bar (and optional hero strip) so the static first-paint
   * matches the SPA chrome for the target hub. See {@link renderHubChrome}
   * for the full rationale (BUG-2 fix).
   *
   * The wrapping is applied to `bodyHtml` BEFORE the outer
   * `<main class="seo-static-content">` sibling emitted by
   * `seoContentOutsideRoot` mode. That keeps the existing lite-shell
   * detection hook (`main.seo-static-content` presence) working unchanged.
   */
  hubChrome?: {
    readonly hubKey: HubKey;
    readonly activeSubTab: string;
    readonly hero?: HubHero;
  };
  /**
   * When true, propagates `data-no-auto-ads` to the rendered `<body>` so
   * Google AdSense Auto Ads skip the entire page. Set on drive-by SEO
   * templates (border wait, fuel daily, health premiums) where engagement
   * is too low for ad serving to earn — frees frequency caps for engaged
   * pages and avoids hurting the AdSense quality score with high-bounce
   * impressions.
   */
  disableAutoAds?: boolean;
  /**
   * Class applied to the `<main>` wrapper emitted around `bodyHtml` when
   * {@link seoContentOutsideRoot} is true. Defaults to `'seo-static-content'`,
   * which the SPA's `useNavigationState` hook detects to switch to lite-shell
   * mode (header + footer only, leaves static content visible).
   *
   * Pass a different class (e.g. `'cluster-seo-prose'`) to opt OUT of
   * lite-shell — the SPA hydrates `#root` with its full UI and the static
   * `<main>` lives below `#root` purely as crawler-facing prose. Used by
   * the per-cluster related-search pages whose interactive UI (working
   * searchbar + filters) is rendered by the SPA's JobBoard component.
   */
  seoMainClass?: string;

  /**
   * The page prints the full text of an employer's ad. An ad for a marketing
   * role may legitimately say "200,000 impressions and 5,000 clicks", so
   * `assertNoSearchMetrics` does not run: third-party text must never be able
   * to stop a deploy. Listings that show only title, employer and town do not
   * need it.
   */
  containsEmployerText?: boolean;
}

/**
 * Build a full SEO HTML page with SPA shell wrapping.
 *
 * Delegates the boilerplate to {@link buildSimplePage}, which guarantees:
 *
 *   - `<body>` carries the site theme class (via the canonical template)
 *   - `<div id="root">` wraps the content so React can hydrate
 *   - Entry JS/CSS are injected so the SPA nav header + footer render
 *   - Analytics, AdSense, GTAG, canonical, OG and favicon tags are emitted
 *
 * The caller passes the page-specific content (including its own `<main>`
 * or plain inner HTML). In outside-root mode, buildSimplePage promotes a
 * leading caller-owned `<main>` or wraps plain inner HTML in the canonical
 * static landmark; legacy mode keeps the content inside `#root`.
 */
export function buildSeoPageHtml(opts: SeoPageShellOpts): string {
  const {
    locale,
    title,
    description,
    canonicalUrl,
    hreflangHtml,
    bodyHtml,
    jsonLdScripts,
    allowNameOnlyOrganizationIds = true,
    extraHeadHtml,
    ogImage,
    ogImageWidth,
    ogImageHeight,
    ogImageType,
    ogImageAlt,
    ogLocale,
    robots = 'index,follow',
    ogType = 'website',
    distDir,
    skipMainWrap = true,
    // Default ON for all SEO feature pages — keeps the static SEO content
    // safe from React's hydration overwriting it inside `#root`. See
    // SimplePageOpts.seoContentOutsideRoot for the full rationale.
    seoContentOutsideRoot = true,
    hubChrome,
    disableAutoAds = false,
    seoMainClass,
    containsEmployerText = false,
  } = opts;

  const assets = distDir ? resolveEntryAssets(distDir) : { entryJs: '', entryCss: '' };

  // Split hub chrome: sub-nav is hoisted OUT of <main> via `preMainHtml` so it
  // renders as a sibling (same DOM shape as the SPA), while hero + inner
  // content stay INSIDE <main class="seo-static-content">.
  const { subnavHtml, bodyHtml: bodyWithChrome } = hubChrome
    ? renderHubChromeSplit({
        hubKey: hubChrome.hubKey,
        activeSubTab: hubChrome.activeSubTab,
        locale: locale as HubLocale,
        hero: hubChrome.hero,
        innerHtml: bodyHtml,
      })
    : { subnavHtml: '', bodyHtml };
  const localeVariantNav = renderLocaleVariantNavHtml(hreflangHtml ?? '', locale);
  const bodyWithLocaleNav = localeVariantNav
    ? `${bodyWithChrome}\n${localeVariantNav}`
    : bodyWithChrome;
  // Search Console numbers are ours, not the reader's: a page that prints them fails the build.
  if (!containsEmployerText) {
    assertNoSearchMetrics(
      [title, description, bodyWithLocaleNav, extraHeadHtml ?? '', ...(jsonLdScripts ?? [])].join('\n'),
      canonicalUrl,
    );
  }
  const wrappedBody = pruneStaticInfeedAdsToContentRatio(bodyWithLocaleNav);
  const suppliedExtraHeadHtml = String(extraHeadHtml || '');

  // Pagination producers intentionally use noindex from the shared policy
  // floor onward. Emit a producer-owned marker so the deploy validator can
  // enforce that this is deliberate rather than treating every noindex page
  // as an exemption. Producers that own a narrower route contract may provide
  // the same marker explicitly; do not duplicate it in the shared shell.
  const paginationNoindexMarker = /(?:^|[, ])noindex(?:[, ]|$)/i.test(robots)
    && !(extraHeadHtml ?? '').includes(PAGINATION_NOINDEX_TARGET_MARKER)
    && paginationPageFromPath(canonicalUrl) >= 11
    && !suppliedExtraHeadHtml.includes(PAGINATION_NOINDEX_TARGET_MARKER)
    ? `\n${PAGINATION_NOINDEX_TARGET_MARKER}`
    : '';

  const heroPreload = buildSeoHeroPreload(wrappedBody, extraHeadHtml ?? '');
  const twitterCardHead = opts.includeTwitterCard !== false
    ? buildTwitterCardMetaTags({
        title: normalizeShellTitle(opts.title),
        description: opts.description,
        locale,
        image: opts.ogImage,
        existingHead: extraHeadHtml,
      })
    : '';

  const simpleOpts: SimplePageOpts = {
    locale,
    title: normalizeShellTitle(title),
    description,
    canonicalUrl,
    robots,
    ogType,
    ogLocale,
    hreflangHtml: hreflangHtml ?? '',
    ogImage,
    ogImageWidth,
    ogImageHeight,
    ogImageType,
    ogImageAlt,
    extraHeadHtml: `${heroPreload}${twitterCardHead}${paginationNoindexMarker}${suppliedExtraHeadHtml ? `\n${suppliedExtraHeadHtml}` : ''}${jobBoardHeadTags(canonicalUrl)}`,
    jsonLdScripts: normalizeStaticJsonLdScripts(jsonLdScripts, { allowNameOnlyOrganizationIds, locale }),
    entryJs: assets.entryJs || undefined,
    entryCss: assets.entryCss || undefined,
    bodyHtml: wrappedBody,
    preMainHtml: subnavHtml,
    skipMainWrap,
    seoContentOutsideRoot,
    disableAutoAds,
    ...(seoMainClass !== undefined ? { seoMainClass } : {}),
  };

  return minifyHtml(buildSimplePage(simpleOpts));
}
