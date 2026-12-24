/**
 * useNavigationState — Manages all tab navigation state extracted from App.tsx
 *
 * Handles:
 * - All tab/sub-tab state: activeTab, calcolatoreSubTab, etc.
 * - Deep-link state: blogArticle, seoLanding, glossaryTerm, borderCrossing, jobSlug, taxReturnCountry
 * - Route initialization from URL
 * - Browser back/forward (popstate) handling
 * - Custom navigate-tab event handling (from child components)
 * - Legacy hash URL migration
 * - In-page hash navigation
 * - Sub-tab SEO effects (confronti, fisco, guida, vita, calcolatore, glossario, stats, blog)
 * - handleTabChange, handleSearchNavigate
 * - Gamification tab tracking
 * - API status URL parameter check
 */
import { useState, useEffect, useLayoutEffect, useRef, useCallback, type Dispatch, type SetStateAction, type MutableRefObject } from 'react';
import {
 parsePath, parseHashToPath, pushRoute, getSeoSection,
 updatePathForLocale, scrollToAnchor, AppRoute,
 preloadBlogData, resolveBlogSlug, getLocalizedJobSlug,
 preloadSwissData, resolveSwissSlug,
 learnRuntimeBlogSlugs, learnRuntimeSwissSlugs, learnRuntimeCantonSlugs, buildPath, preservedSearch,
} from '@/services/router';
import { isCalculatorIndexPath } from '@/services/calculatorIndexPath';
import { JOB_BOARD_STATIC_CONTENT_SELECTOR } from '@/services/initialPaintBootstrap';
import { followsPublishedPage, loadNavArm } from '@/services/navExperiment';
import type {
 ActiveTab, CalcolatoreSubTab, ConfrontiSubTab, FiscoSubTab,
 GuidaSubTab, VitaSubTab, StatsSubTab, BlogArticleId, SeoLandingId,
 GlossaryTermId, BorderCrossingId,
} from '@/services/router';
import type { ArticleSection } from '@/services/articleSections';
import type { PharmacyPath } from '@/services/pharmacies/paths';
import { setLocale, onLocaleChange, type Locale } from '@/services/i18n';
import { hasStaticArticleFallback, isStaticArticleFallbackInDocument, restoreStaticArticleFallback } from '@/services/staticArticleFallback';
import {
 afterRootCrossfade,
 pendingArticleSlug,
 removeOwnedStaticSnapshot,
 shouldKeepStaticFallbackOutsideRoot,
 STATIC_SNAPSHOT_OWNER_ATTR,
 staticArticleFallbackKey as buildStaticArticleFallbackKey,
 staticArticleFallbackRouteKey,
 staticArticleListClickKey,
} from '@/services/staticFallbackHandoff';
import { prefetchTab } from '@/services/prefetch';
import { enableRuntimeSeo, updateMetaTags, trackSectionView, loadSeoService } from '@/hooks/seoHelpers';
import { reportCaughtError } from '@/services/errorReporter';

// Apply noindex SEO for 404 pages — NOT gated by runtimeSeoEnabled because
// soft-404 noindex must be set immediately on initial load before any user interaction.
const applyNotFoundSeo = (path: string) => {
 loadSeoService()
  .then(m => m.applyNotFoundSeo(path))
  .catch(err => reportCaughtError(err, 'seo.applyNotFoundSeo'));
};

import { Analytics, unlockAchievement } from '@/services/analyticsProxy';

const CANONICAL_ORIGIN = 'https://frontaliereticino.ch';
const JOB_BOARD_COMPANY_PREFIX_RE = /^(azienda|company|unternehmen|entreprise)-[a-z0-9-]+$/;
const EMPLOYER_PROFILE_PATH_RE = /^(?:\/(en|de|fr))?\/aziende\/([a-z0-9][a-z0-9-]*)\/?$/i;

function jobBoardCompanySlugFromPath(pathname: string): string | null {
 const slug = pathname.split('/').filter(Boolean).pop() || '';
 return JOB_BOARD_COMPANY_PREFIX_RE.test(slug) ? slug : null;
}

function companyFallbackSlugFromPath(pathname: string, locale: Locale = 'it'): string | null {
 const direct = jobBoardCompanySlugFromPath(pathname);
 if (direct) return direct;
 const profileMatch = pathname.match(EMPLOYER_PROFILE_PATH_RE);
 if (profileMatch) {
  const loc = ((profileMatch[1] || locale || 'it').toLowerCase()) as Locale;
  const prefix = loc === 'en' ? 'company' : loc === 'de' ? 'unternehmen' : loc === 'fr' ? 'entreprise' : 'azienda';
  return `${prefix}-${profileMatch[2].toLowerCase()}`;
 }
 return null;
}

export interface NavigationState {
 // State
 /** Current query string, refreshed even for navigation within the same pathname. */
 locationSearch: string;
 activeTab: ActiveTab;
 adminSection: string;
 calcolatoreSubTab: CalcolatoreSubTab;
 confrontiSubTab: ConfrontiSubTab;
 fiscoSubTab: FiscoSubTab;
 guidaSubTab: GuidaSubTab;
 vitaSubTab: VitaSubTab;
 pharmacyPath: PharmacyPath | null;
 statsSubTab: StatsSubTab;
 blogArticle: BlogArticleId | null;
 /** Active article section for the `blog` tab, including live canton sections. */
 blogSection: ArticleSection;
 /** Selected svizzera-section article id (when blogSection === 'svizzera'). */
 swissArticle: string | null;
 /** Selected canton-section article id (resolved from the corpus at runtime). */
 cantonArticle: string | null;
 /** Stable thematic-hub id for a hydrated canton topic route. */
 cantonTopic: string | null;
 /** One-based page in a canton archive. */
 blogPage: number | null;
 seoLanding: SeoLandingId | null;
 glossaryTerm: GlossaryTermId | null;
 borderCrossing: BorderCrossingId | null;
 jobSlug: string | null;
 /** Author profile slug when activeTab === 'autore' (Google News A1). */
 author: string | null;
 taxReturnCountry: 'italia' | 'svizzera' | undefined;
 showApiStatus: boolean;
 notFoundPath: string | undefined;
 jobBoardFilterParams: { location?: string; query?: string } | null;
 /**
  * True when the current URL is a build-time static SEO page that renders
  * its own content OUTSIDE `#root` (see AppRoute.staticOverlay). App.tsx
  * uses this to render only header+nav (no main, no footer) so the static
  * SEO content stays visible without React's SPA tab content overwriting it.
  */
 staticOverlay: boolean;
 /** Stable route key while the static article owns the body during hydration. */
 articleStaticFallbackKey: string | null;
 /** Consume the exact archive click and return a check for its current history entry. */
 consumeStaticArticleListClick: (key: string, path: string) => (() => boolean) | null;

 // Setters
 setActiveTab: Dispatch<SetStateAction<ActiveTab>>;
 setAdminSection: Dispatch<SetStateAction<string>>;
 setCalcolatoreSubTab: Dispatch<SetStateAction<CalcolatoreSubTab>>;
 setConfrontiSubTab: Dispatch<SetStateAction<ConfrontiSubTab>>;
 setFiscoSubTab: Dispatch<SetStateAction<FiscoSubTab>>;
 setGuidaSubTab: Dispatch<SetStateAction<GuidaSubTab>>;
 setVitaSubTab: Dispatch<SetStateAction<VitaSubTab>>;
 setPharmacyPath: Dispatch<SetStateAction<PharmacyPath | null>>;
 setStatsSubTab: Dispatch<SetStateAction<StatsSubTab>>;
 setBlogArticle: Dispatch<SetStateAction<string | null>>;
 setBlogSection: Dispatch<SetStateAction<ArticleSection>>;
 setSwissArticle: Dispatch<SetStateAction<string | null>>;
 setCantonArticle: Dispatch<SetStateAction<string | null>>;
 setCantonTopic: Dispatch<SetStateAction<string | null>>;
 setBlogPage: Dispatch<SetStateAction<number | null>>;
 setSeoLanding: Dispatch<SetStateAction<SeoLandingId | null>>;
 setGlossaryTerm: Dispatch<SetStateAction<GlossaryTermId | null>>;
 setBorderCrossing: Dispatch<SetStateAction<BorderCrossingId | null>>;
 setJobSlug: Dispatch<SetStateAction<string | null>>;
 setAuthor: Dispatch<SetStateAction<string | null>>;
 setTaxReturnCountry: Dispatch<SetStateAction<'italia' | 'svizzera' | undefined>>;
 setShowApiStatus: Dispatch<SetStateAction<boolean>>;
 setNotFoundPath: Dispatch<SetStateAction<string | undefined>>;
 setJobBoardFilterParams: Dispatch<SetStateAction<{ location?: string; query?: string } | null>>;
 setStaticOverlay: Dispatch<SetStateAction<boolean>>;
 markStaticArticleReady: (key: string) => void;
 clearStaticArticleFallback: () => void;

 // Refs
 suppressNextRouteSyncForTabRef: MutableRefObject<ActiveTab | null>;

 // Handlers
 handleTabChange: (tab: ActiveTab) => void;
 handleSearchNavigate: (
  tab: string,
  subTab?: string,
  filterParams?: { location?: string; query?: string },
  blogSection?: ArticleSection,
  blogSlug?: string,
 ) => void;
}

export function useNavigationState(): NavigationState {
 // Read initial route from URL path. If parsePath flagged the URL as a
 // non-canonical variant of a known canton editorial-landing page
 // (e.g. `/cerca-lavoro-basilea/offerte-di-lavoro-ticino-oggi/` → the
 // canton's own `/cerca-lavoro-basilea/oggi/`), replace the URL before
 // any rendering so the browser lands on the real static HTML and Google
 // eventually drops the orphan.
 if (typeof window !== 'undefined') {
 const initialParsed = parsePath(window.location.pathname);
 if (initialParsed.redirectTo && initialParsed.redirectTo !== window.location.pathname) {
 window.location.replace(initialParsed.redirectTo + window.location.search + window.location.hash);
 }
 }
 const [initialRoute] = useState(() => {
 const parsed = parsePath(window.location.pathname);
 return { route: parsed.route, locale: parsed.locale };
 });

 const [, setRouteRevision] = useState(0);
 const [activeTab, setActiveTab] = useState<ActiveTab>(initialRoute.route.activeTab);
 const [adminSection, setAdminSection] = useState<string>(initialRoute.route.adminSection || '');
 const [calcolatoreSubTab, setCalcolatoreSubTab] = useState<CalcolatoreSubTab>(initialRoute.route.calcolatoreSubTab || 'calculator');
 const [confrontiSubTab, setConfrontiSubTab] = useState<ConfrontiSubTab>(initialRoute.route.confrontiSubTab || 'exchange');
 const [fiscoSubTab, setFiscoSubTab] = useState<FiscoSubTab>(initialRoute.route.fiscoSubTab || 'tax-return');
 const [guidaSubTab, setGuidaSubTab] = useState<GuidaSubTab>(initialRoute.route.guidaSubTab || 'first-day');
 const [vitaSubTab, setVitaSubTab] = useState<VitaSubTab>(initialRoute.route.vitaSubTab || 'living-ch');
 const [pharmacyPath, setPharmacyPath] = useState<PharmacyPath | null>(initialRoute.route.pharmacyPath || null);
 const [statsSubTab, setStatsSubTab] = useState<StatsSubTab>(initialRoute.route.statsSubTab || 'overview');
 const [blogArticle, setBlogArticle] = useState<BlogArticleId | null>(initialRoute.route.blogArticle as BlogArticleId | undefined || null);
 const [blogSection, setBlogSection] = useState<ArticleSection>(initialRoute.route.blogSection || 'frontaliere');
 const [swissArticle, setSwissArticle] = useState<string | null>(initialRoute.route.swissArticle || null);
 const [cantonArticle, setCantonArticle] = useState<string | null>(initialRoute.route.cantonArticle || null);
 const [cantonTopic, setCantonTopic] = useState<string | null>(initialRoute.route.cantonTopic || null);
 const [blogPage, setBlogPage] = useState<number | null>(initialRoute.route.blogPage || null);
 const [seoLanding, setSeoLanding] = useState<SeoLandingId | null>(initialRoute.route.seoLanding || null);
 const [glossaryTerm, setGlossaryTerm] = useState<GlossaryTermId | null>(initialRoute.route.glossaryTerm || null);
 const [borderCrossing, setBorderCrossing] = useState<BorderCrossingId | null>(initialRoute.route.borderCrossing || null);
 const initialCompanyFallbackSlug = initialRoute.route.activeTab === 'job-board' && initialRoute.route.staticOverlay && typeof window !== 'undefined'
  ? companyFallbackSlugFromPath(window.location.pathname, initialRoute.locale)
  : null;
 const initialMissingStaticCompanyBody = Boolean(initialCompanyFallbackSlug)
  && typeof document !== 'undefined'
  && !document.querySelector('main.seo-static-content');
 const [jobSlug, setJobSlug] = useState<string | null>(
  initialRoute.route.jobSlug || (initialMissingStaticCompanyBody ? initialCompanyFallbackSlug : null),
 );
 const [author, setAuthor] = useState<string | null>(initialRoute.route.author || null);
 const [taxReturnCountry, setTaxReturnCountry] = useState<'italia' | 'svizzera' | undefined>(initialRoute.route.taxReturnCountry);
 const [showApiStatus, setShowApiStatus] = useState(false);
 const [notFoundPath, setNotFoundPath] = useState<string | undefined>(() => parsePath(window.location.pathname).notFoundPath);
 const [jobBoardFilterParams, setJobBoardFilterParams] = useState<{ location?: string; query?: string } | null>(null);
 const initialHasStaticArticleFallback = hasStaticArticleFallback();
 // The static article owns the body only while it is on the page: the stashed
 // clone alone (a return to the landing URL after it was removed) owns nothing.
 const initialKeepsStaticArticle = shouldKeepStaticFallbackOutsideRoot(
  initialRoute.route,
  'article',
  isStaticArticleFallbackInDocument(),
 );
 // The frontaliere article HTML is already the complete page body. Keep it as
 // the owner on a cold article visit instead of mounting BlogArticles and
 // replacing it after registry, metadata and body requests finish.
 const initialFrontaliereStaticArticle = initialKeepsStaticArticle
  && (!initialRoute.route.blogSection || initialRoute.route.blogSection === 'frontaliere');
 const initialStaticArticleRouteKey = staticArticleFallbackRouteKey(initialRoute.route, initialRoute.locale);
 const [articleStaticFallbackKey, setArticleStaticFallbackKey] = useState<string | null>(() => (
  initialKeepsStaticArticle
   ? staticArticleFallbackRouteKey(initialRoute.route, initialRoute.locale)
   : null
 ));
 // Lite-shell mode: driven by the router only. When the URL resolves to a
 // staticOverlay route (SEO landing with no SPA equivalent: fuel-daily,
 // weekly-employers, health-premiums, border-wait, jobs-observatory,
 // cost-of-living, salary-hub long-tail) the React `<main>` is skipped and
 // the static `<main class="seo-static-content">` owns the body. When the
 // router returns a real SPA route — even for URLs that ALSO ship a static
 // SEO fallback (e.g. /calcola-stipendio/confronta-retribuzione-ral resolves
 // to calcolatoreSubTab: 'ral') — the SPA takes over and App.tsx hides the
 // static fallback so the user gets the interactive view. See CLAUDE.md
 // rule #14.
 //
 // Second source, added for issue #4974 item 3: an article URL whose slug is
 // still unresolved. Until we know WHICH article this is, the SPA has nothing
 // true to draw — `activeTab` is 'blog' with no article, which renders the hub
 // list, and the hub list is what was overwriting correct article pages
 // ("Guida Frontaliere" post-hydration on 17 live URLs, measured 2026-08-04).
 // Starting in overlay mode leaves the shard's article on screen. Cold
 // frontaliere details defer the bundle/runtime handoff until after first paint.
 const [staticOverlay, setStaticOverlay] = useState<boolean>(
 () => (!!initialRoute.route.staticOverlay && !initialMissingStaticCompanyBody)
 || initialFrontaliereStaticArticle
 || (!!pendingArticleSlug(initialRoute.route) && initialHasStaticArticleFallback),
 );
 const staticFrontaliereArticleOwnsBody = activeTab === 'blog'
  && blogSection === 'frontaliere'
  && staticOverlay
  && isStaticArticleFallbackInDocument();

 // Refs
 const isInitialMount = useRef(true);
 const tabOnScreen = useRef(activeTab);
 const suppressNextRouteSyncForTabRef = useRef<ActiveTab | null>(null);
 const articleResolutionVersionRef = useRef(0);
 const staticArchiveClickRef = useRef<{ key: string; href: string; entry: unknown } | null>(null);
 const consumeStaticArticleListClick = useCallback((key: string, path: string) => {
  const click = staticArchiveClickRef.current;
  staticArchiveClickRef.current = null;
  if (!click || click.key !== key || click.href !== new URL(path, window.location.origin).href) return null;
  const routeVersion = articleResolutionVersionRef.current;
  const isCurrentEntry = () => articleResolutionVersionRef.current === routeVersion
   && click.entry === window.history.state && click.href === window.location.href;
  return isCurrentEntry() ? isCurrentEntry : null;
 }, []);
 const initialArticleTakeoverCancelledRef = useRef(false);
 // Tracks the route applied in the previous navigation so applyRoute() can
 // distinguish a true detail→list back-nav (where JobBoard restores its own
 // scroll) from a fresh entry to the job-board list from an external page
 // (e.g. clicking a career-landing link). Fresh entries must scroll to top.
 const prevAppliedRouteRef = useRef<AppRoute | null>(null);

 const clearStaticArticleFallback = useCallback(() => {
  initialArticleTakeoverCancelledRef.current = true;
  articleResolutionVersionRef.current += 1;
  setArticleStaticFallbackKey(null);
  setStaticOverlay(false);
  if (typeof document === 'undefined') return;
  const root = document.getElementById('root');
  for (const main of Array.from(document.querySelectorAll<HTMLElement>('main.seo-static-content'))) {
   if (main.querySelector('article.ft-blog-article') && !root?.contains(main)) main.remove();
  }
 }, []);

 // The route can change while a release waits for the mount's fade: what is
 // released is the owner that asked, never whichever one is current by then.
 const articleStaticFallbackKeyRef = useRef(articleStaticFallbackKey);
 articleStaticFallbackKeyRef.current = articleStaticFallbackKey;
 const markStaticArticleReady = useCallback((key: string) => {
  if (articleStaticFallbackKeyRef.current !== key) return;
  afterRootCrossfade(() => {
   if (articleStaticFallbackKeyRef.current !== key) return;
   setArticleStaticFallbackKey(null);
   setStaticOverlay(false);
  });
 }, []);

 // A direct state navigation can bypass applyRoute (for example a CTA using
 // NavigationContext). Do not let the landing article survive that route
 // change. The explicit clear helper handles the normal path; this layout
 // guard is the last pre-paint safety net for callers that set article state
 // directly.
 useLayoutEffect(() => {
  if (!articleStaticFallbackKey || staticOverlay) return;
  const currentRoute = parsePath(window.location.pathname).route;
  const pending = pendingArticleSlug(currentRoute);
  const selected = currentRoute.blogSection === 'svizzera'
   ? currentRoute.swissArticle
   : currentRoute.blogSection?.startsWith('canton-')
     ? currentRoute.cantonArticle
     : currentRoute.blogArticle;
  if (!selected && !pending) clearStaticArticleFallback();
 }, [
  activeTab,
  articleStaticFallbackKey,
  blogArticle,
  blogSection,
  cantonArticle,
  clearStaticArticleFallback,
  staticOverlay,
  swissArticle,
 ]);

 // Prefetch the active route, including the Vita subtab's lazy component.
 // In particular, /vivere-in-ticino/comuni-di-frontiera/ resolves to
 // FrontierGuide rather than the generic CostOfLiving hub chunk.
 useEffect(() => {
  if (staticFrontaliereArticleOwnsBody) return;
  if (activeTab === 'vita') prefetchTab(activeTab, vitaSubTab);
  else prefetchTab(activeTab);
 }, [activeTab, vitaSubTab, staticFrontaliereArticleOwnsBody]);

 // Check for hidden API status page via URL parameter
 useEffect(() => {
 const urlParams = new URLSearchParams(window.location.search);
 if (urlParams.get('debug') === 'api' || urlParams.get('status') === 'api') {
 setShowApiStatus(true);
 setActiveTab('api-status');
 }
 }, []);

 /**
  * Turn a pending article slug into a selected article, or get out of the way.
  *
  * Three outcomes, in the order they are tried:
  *
  *  1. The bundle knows it. Unchanged path — this is every article that shipped
  *     with the build, and nothing about it is routed through the network.
  *  2. The bundle does not, but the corpus API does AND the page can be drawn
  *     (index record + a body). The SPA adopts the article and takes over.
  *  3. Anything else — id unresolvable, index unreachable, JSON malformed, no
  *     body to render, network down, the module chunk itself failing to load.
  *     The SPA stays out and the shard's static article remains on screen.
  *
  * (3) is the contract. The page a visitor lands on is already correct; the
  * only way this code can hurt is by replacing it with something less correct,
  * so every failure route ends in "change nothing".
  */
 const resolvePendingArticle = useCallback((route: AppRoute, urlLocale: Locale) => {
 const requestVersion = ++articleResolutionVersionRef.current;
 const isCurrentRequest = () => requestVersion === articleResolutionVersionRef.current;
 const pending = pendingArticleSlug(route);
 if (!pending) return;
 const { section, slug } = pending;
 const isSwiss = section === 'svizzera';
 const isCanton = section.startsWith('canton-');
 const articlePath = buildPath(route, urlLocale);
 const clicked = staticArchiveClickRef.current;
 const pendingArchiveClick = clicked
  && clicked.key === buildStaticArticleFallbackKey(section, slug, urlLocale)
  && clicked.href === new URL(articlePath, window.location.origin).href ? clicked : null;
 const isCurrentArchiveClick = () => isCurrentRequest() && pendingArchiveClick !== null
  && staticArchiveClickRef.current === pendingArchiveClick
  && pendingArchiveClick.entry === window.history.state
  && pendingArchiveClick.href === window.location.href;

 // Put the article back on screen BEFORE flipping to overlay mode: the CLS
 // handoff in index.tsx may already have moved it inside #root, where React
 // has since replaced it. Restoring first means App's layout effect finds it
 // where it expects it on the very render that stops drawing the SPA <main>.
 const guard = () => {
  if (!isCurrentRequest()) return;
  if (pendingArchiveClick && staticArchiveClickRef.current === pendingArchiveClick) staticArchiveClickRef.current = null;
  if (restoreStaticArticleFallback(articlePath)) {
   setStaticOverlay(true);
   return;
  }
  // A client-side arrival has no static owner. Keep the SPA route alive rather
  // than switching to an empty overlay when the runtime resolver fails.
  setArticleStaticFallbackKey(null);
  setStaticOverlay(false);
 };
 const adopt = (id: string, bodyDeferred = false) => {
  if (!isCurrentRequest()) return;
  let matchingArchiveClick = false;
  if (pendingArchiveClick && isCurrentArchiveClick()) {
   const resolvedRoute = {
    ...route,
    ...(isSwiss ? { swissArticle: id } : isCanton ? { cantonArticle: id } : { blogArticle: id as BlogArticleId }),
   };
   const canonical = buildPath(resolvedRoute, urlLocale);
   matchingArchiveClick = pendingArchiveClick.href === new URL(canonical, window.location.origin).href;
   staticArchiveClickRef.current = matchingArchiveClick
    ? { ...pendingArchiveClick, key: buildStaticArticleFallbackKey(section, id, urlLocale) }
    : null;
  }
  if (bodyDeferred && !matchingArchiveClick) { guard(); return; }
  // Hold the SPA view back only behind a static article that is on the page.
  // With nothing there, the article view draws its own loading state at once.
  const staticOnPage = isStaticArticleFallbackInDocument(articlePath);
  setArticleStaticFallbackKey(
   staticOnPage ? buildStaticArticleFallbackKey(section, id, urlLocale) : null,
  );
  setStaticOverlay(false);
 if (isSwiss) setSwissArticle(id);
 else if (isCanton) setCantonArticle(id);
 else setBlogArticle(id as BlogArticleId);
 };

 (isSwiss ? preloadSwissData() : isCanton ? Promise.resolve() : preloadBlogData())
 .then(() => {
 if (!isCurrentRequest()) return;
 if (pendingArchiveClick && !isCurrentArchiveClick()) { guard(); return; }
 const bundled = isSwiss ? resolveSwissSlug(slug, urlLocale) : isCanton ? undefined : resolveBlogSlug(slug, urlLocale);
 if (bundled) { adopt(bundled); return; }
 // Split out so the corpus-API client is a chunk the common path never
 // downloads: it is only ever needed once the bundle has already missed.
 return import('@/services/runtimeArticleResolution')
 // The URL is passed explicitly so the resolver never has to infer WHICH
 // article it is recovering a body for: everything downstream compares
 // against this slug rather than against whatever the document happens to
 // still be holding from the page the visitor landed on.
 .then((m) => {
  if (pendingArchiveClick && !isCurrentArchiveClick()) return null;
  return m.adoptRuntimeArticle(section, urlLocale, slug, {
   path: articlePath,
   ...(pendingArchiveClick ? { deferBodyToArticleView: true } : {}),
  });
 })
 .then((adopted) => {
 if (!isCurrentRequest()) return;
 if (!adopted) { guard(); return; }
 // Learn the pair even when we won't render: it is what keeps
 // buildPath, the language switcher and the canonical URL pointing
 // at the real article instead of the hub.
 if (isSwiss) learnRuntimeSwissSlugs(adopted.id, adopted.slugs);
 else if (isCanton) learnRuntimeCantonSlugs(section, adopted.id, adopted.slugs);
 else learnRuntimeBlogSlugs(adopted.id, adopted.slugs);
 if (adopted.renderable || adopted.bodyDeferred) adopt(adopted.id, adopted.bodyDeferred); else guard();
 });
 })
 .catch(guard);
 }, []);

 // Preload blog slug data and resolve any deferred blog slug from initial URL.
 // Gated on blog-related routes (#3528/#3532): the unconditional call shipped
 // the ~670 KB raw routerBlogData chunk on EVERY page — homepage included —
 // where nothing consumes BLOG_SLUGS. Non-initial-blog consumers load it at
 // their own gates: applyRoute() below (client-side nav to a blog slug URL),
 // the BlogArticles/JobBoard data gates and the BlogArticles lazy factory in
 // App.tsx (all pair preloadBlogData() with loadBlogMeta()), plus the
 // activeTab==='blog' effect below.
 useEffect(() => {
 const r = initialRoute.route;
 if (!initialFrontaliereStaticArticle
   && (r.activeTab === 'blog' || r.blogSlug || r.blogArticle || r.cantonSlug || r.cantonArticle)
   && !r.blogSection?.startsWith('canton-')) {
 preloadBlogData().catch(() => {});
 }
 if (r.blogSection === 'svizzera') {
 preloadSwissData().catch(() => {});
 }
 // Non-frontaliere cold article routes keep the existing immediate route
 // resolution. Frontaliere snapshots use the post-paint handoff below.
 if (!initialFrontaliereStaticArticle) resolvePendingArticle(r, initialRoute.locale);
 }, []); // eslint-disable-line react-hooks/exhaustive-deps

 // Keep the complete static article as the owner until the reader asks for an
 // interactive feature or approaches the related-article links. The snapshot
 // already supplies the full article and remains visible until BlogArticles
 // reports that its matching interactive view is fully renderable.
 useEffect(() => {
 if (!initialFrontaliereStaticArticle || typeof document === 'undefined') return;
 let started = false;
 let disposed = false;
 let observer: IntersectionObserver | null = null;
 const frames = new Set<number>();
 const timers = new Set<number>();
 const related = document.querySelector<HTMLElement>(
  'main.seo-static-content article.ft-blog-article [data-article-related]',
 );

 const cancelScheduledWork = () => {
  frames.forEach((handle) => window.cancelAnimationFrame(handle));
  frames.clear();
  timers.forEach((handle) => window.clearTimeout(handle));
  timers.clear();
 };
 const afterNextPaint = (callback: () => void) => {
  if (disposed || started || initialArticleTakeoverCancelledRef.current) return;
  let fired = false;
  let frame: number | null = null;
  let paintTimer: number | null = null;
  let fallbackTimer: number | null = null;
  const finish = () => {
   if (fired) return;
   fired = true;
   if (frame !== null) {
    window.cancelAnimationFrame(frame);
    frames.delete(frame);
   }
   if (paintTimer !== null) {
    window.clearTimeout(paintTimer);
    timers.delete(paintTimer);
   }
   if (fallbackTimer !== null) {
    window.clearTimeout(fallbackTimer);
    timers.delete(fallbackTimer);
   }
   if (disposed || started || initialArticleTakeoverCancelledRef.current) return;
   callback();
  };
  if (typeof window.requestAnimationFrame === 'function') {
   fallbackTimer = window.setTimeout(finish, 1000);
   timers.add(fallbackTimer);
   frame = window.requestAnimationFrame(() => {
    if (frame !== null) frames.delete(frame);
    frame = null;
    paintTimer = window.setTimeout(finish, 0);
    timers.add(paintTimer);
   });
   frames.add(frame);
  } else {
   paintTimer = window.setTimeout(finish, 0);
   timers.add(paintTimer);
  }
 };
 const removeTriggers = () => {
  window.removeEventListener('pointerdown', onInteraction);
  window.removeEventListener('keydown', onInteraction);
  document.removeEventListener('pointerover', onRelatedIntent, true);
  document.removeEventListener('focusin', onRelatedIntent, true);
  observer?.disconnect();
  observer = null;
 };
 const isStillOnInitialArticle = () => {
  const current = parsePath(window.location.pathname);
  return staticArticleFallbackRouteKey(current.route, current.locale) === initialStaticArticleRouteKey;
 };
 const startTakeover = () => {
  if (started || disposed || initialArticleTakeoverCancelledRef.current) return;
  if (!isStillOnInitialArticle()) {
   initialArticleTakeoverCancelledRef.current = true;
   cancelScheduledWork();
   removeTriggers();
   return;
  }
  started = true;
  cancelScheduledWork();
  removeTriggers();
  prefetchTab('blog');
  if (pendingArticleSlug(initialRoute.route)) {
   resolvePendingArticle(initialRoute.route, initialRoute.locale);
  } else if (initialRoute.route.blogArticle) {
   // Known build-time articles need no resolver. Mount the SPA only after the
   // static owner has painted; articleStaticFallbackKey keeps it in place
   // until BlogArticles signals a complete, matching body.
   setStaticOverlay(false);
  }
 };
 const requestTakeoverAfterPaint = () => afterNextPaint(startTakeover);
 const onRelatedIntent = (event: Event) => {
  const target = event.target;
  if (target instanceof Element && target.closest('[data-article-related]')) requestTakeoverAfterPaint();
 };
 const onInteraction = () => requestTakeoverAfterPaint();
 window.addEventListener('pointerdown', onInteraction, { once: true, passive: true });
 window.addEventListener('keydown', onInteraction, { once: true, passive: true });
 if (related && typeof IntersectionObserver !== 'undefined') {
  observer = new IntersectionObserver((entries) => {
   if (!entries.some((entry) => entry.isIntersecting)) return;
   observer?.disconnect();
   observer = null;
   requestTakeoverAfterPaint();
  }, { rootMargin: '0px' });
  observer.observe(related);
 }
 document.addEventListener('pointerover', onRelatedIntent, true);
 document.addEventListener('focusin', onRelatedIntent, true);
 return () => {
  disposed = true;
  cancelScheduledWork();
  removeTriggers();
 };
 }, [initialFrontaliereStaticArticle, initialRoute, initialStaticArticleRouteKey, resolvePendingArticle]);

 // Eagerly load svizzera slug data whenever the section becomes svizzera —
 // a client-side sub-tab switch (not an initial svizzera URL) must populate
 // `_swissSlugs` so buildPath emits localized en/de/fr slugs (not the it-slug
 // fallback) for canonical + article URLs.
 useEffect(() => {
 if (blogSection === 'svizzera') preloadSwissData().catch(() => {});
 }, [blogSection]);

 // Same for the frontaliere blog slugs on a client-side switch to the blog
 // tab: with the initial-mount preload now gated to blog routes, populate
 // `_blogSlugs` as soon as the user lands on the blog so buildPath emits
 // canonical localized article URLs everywhere.
 useEffect(() => {
 if (activeTab === 'blog' && !blogSection.startsWith('canton-') && !staticFrontaliereArticleOwnsBody) {
  preloadBlogData().catch(() => {});
 }
 }, [activeTab, blogSection, staticFrontaliereArticleOwnsBody]);

 // Apply noindex SEO immediately on mount for 404 pages (soft-404 protection)
 useEffect(() => {
 if (notFoundPath) {
 applyNotFoundSeo(notFoundPath);
 }
 }, []); // eslint-disable-line react-hooks/exhaustive-deps

 // Auto-scroll active sub-tab chip into view on mobile (YouTube/Spotify peek pattern)
 const activeSubTab = activeTab === 'calculator' ? calcolatoreSubTab
 : activeTab === 'confronti' ? confrontiSubTab
 : activeTab === 'fisco' ? fiscoSubTab
 : activeTab === 'guida' ? guidaSubTab
 : activeTab === 'vita' ? vitaSubTab
 : activeTab === 'stats' ? statsSubTab
 : null;

 useEffect(() => {
 if (!activeSubTab) return;
 const timer = setTimeout(() => {
 const activeBtn = document.querySelector<HTMLElement>('[data-subtab-active="true"]');
 if (activeBtn?.scrollIntoView) {
 activeBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
 }
 }, 50);
 return () => clearTimeout(timer);
 }, [activeSubTab]);

 // Shared route application — used by popstate AND global click interceptor
 const applyRoute = useCallback((pathname: string, archiveClickKey?: string) => {
 staticArchiveClickRef.current = archiveClickKey && window.history.state
   ? { key: archiveClickKey, href: window.location.href, entry: window.history.state }
   : null;
 enableRuntimeSeo();
 const { route, locale: urlLocale, notFoundPath: parsedNotFoundPath, redirectTo } = parsePath(pathname);
 // Non-canonical canton editorial-landing URLs (e.g. a TI-form slug
 // nested under a non-TI canton section) parse to a redirectTo target.
 // Replace the URL so the browser fetches the canonical static HTML.
 if (redirectTo && redirectTo !== pathname) {
   window.location.replace(redirectTo + window.location.search + window.location.hash);
   return;
 }
 // A route change owns its own resolver and must not be overwritten later by
 // a pending response or deferred takeover for the previous article.
 articleResolutionVersionRef.current += 1;
 if (initialFrontaliereStaticArticle) initialArticleTakeoverCancelledRef.current = true;
 // Static SEO routes own their full HTML (rendered outside `#root`). When
 // navigating BACK into one (popstate) from elsewhere in the SPA, the
 // static content is no longer in the DOM and we cannot reconstruct it
 // client-side without re-fetching the per-page HTML. The cleanest
 // resolution is a full reload so the browser fetches the canonical
 // static page. This keeps URL/content always consistent and is rare in
 // practice (back-button after navigating away from an SEO landing).
 const companyFallbackSlug = route.activeTab === 'job-board' && route.staticOverlay
   ? companyFallbackSlugFromPath(pathname, urlLocale)
   : null;
 if (route.staticOverlay && typeof document !== 'undefined') {
   // A snapshot that owned the body of the page we are leaving (an article,
   // a canton topic hub) is not the static landing we are going to.
   const root = document.getElementById('root');
   for (const main of Array.from(document.querySelectorAll<HTMLElement>('main.seo-static-content'))) {
     if (root?.contains(main)) continue;
     if (main.hasAttribute(STATIC_SNAPSHOT_OWNER_ATTR) || main.querySelector('article.ft-blog-article')) {
       removeOwnedStaticSnapshot(main);
     }
   }
   if (!document.querySelector('main.seo-static-content') && !companyFallbackSlug) {
     window.location.reload();
     return;
   }
 }
 const missingStaticCompanyBody = Boolean(companyFallbackSlug)
   && typeof document !== 'undefined'
   && !document.querySelector('main.seo-static-content');
 // Query-only links can leave every pathname-derived state unchanged. Apply
 // every navigation even then, so the current URL reaches the rendered view.
 setRouteRevision(revision => revision + 1);
 setNotFoundPath(parsedNotFoundPath);
 // Toggle lite-shell mode based on the new route. When leaving a static
 // SEO page, we also remove the static `<main class="seo-static-content">`
 // from the DOM so it doesn't appear below the React shell.
 // An unresolved article slug counts as an overlay for as long as it stays
 // unresolved — same reasoning as the initial state above. It matters twice
 // here: the SPA must not render the hub list over the article, AND the
 // removal below must not happen, or the guard would have nothing left to
 // fall back to when resolution fails.
 const hasArticleFallback = hasStaticArticleFallback();
 const keepsStaticArticle = shouldKeepStaticFallbackOutsideRoot(route, 'article', isStaticArticleFallbackInDocument());
 const nextOverlay = (!!route.staticOverlay && !missingStaticCompanyBody)
 || (!!pendingArticleSlug(route) && hasArticleFallback);
 setArticleStaticFallbackKey(
  keepsStaticArticle ? staticArticleFallbackRouteKey(route, urlLocale) : null,
 );
 setStaticOverlay(nextOverlay);
 if (!nextOverlay && !keepsStaticArticle && typeof document !== 'undefined') {
   const staticMain = document.querySelector('main.seo-static-content');
   if (staticMain && staticMain.parentElement) {
     // A snapshot left outside #root can sit in the build-time rail grid:
     // removed on its own it would leave that grid as an empty band.
     if (staticMain.hasAttribute(STATIC_SNAPSHOT_OWNER_ATTR)) removeOwnedStaticSnapshot(staticMain);
     else staticMain.parentElement.removeChild(staticMain);
   }
 }
 setActiveTab(route.activeTab);
 setAdminSection(route.adminSection || '');
 if (route.calcolatoreSubTab) setCalcolatoreSubTab(route.calcolatoreSubTab);
 if (route.confrontiSubTab) setConfrontiSubTab(route.confrontiSubTab);
 if (route.fiscoSubTab) setFiscoSubTab(route.fiscoSubTab);
 if (route.taxReturnCountry) setTaxReturnCountry(route.taxReturnCountry);
 if (route.guidaSubTab) setGuidaSubTab(route.guidaSubTab);
 if (route.vitaSubTab) setVitaSubTab(route.vitaSubTab);
 setPharmacyPath(route.pharmacyPath || null);
 if (route.statsSubTab) setStatsSubTab(route.statsSubTab);
 setBlogArticle((route.blogArticle as BlogArticleId | undefined) || null);
 setBlogSection(route.blogSection || 'frontaliere');
 setSwissArticle(route.swissArticle || null);
 setCantonArticle(route.cantonArticle || null);
 setCantonTopic(route.cantonTopic || null);
 setBlogPage(route.blogPage || null);
 // Deferred slug → article id (bundle first, corpus API second, guard last).
 resolvePendingArticle(route, urlLocale);
 setSeoLanding(route.seoLanding || null);
 setGlossaryTerm(route.glossaryTerm || null);
 setBorderCrossing(route.borderCrossing || null);
 setJobSlug(route.jobSlug || (missingStaticCompanyBody ? companyFallbackSlug : null));
 setAuthor(route.author || null);
 setLocale(urlLocale);
 // Update SEO meta tags — use 404-specific noindex for unrecognized routes
 if (parsedNotFoundPath) {
 applyNotFoundSeo(parsedNotFoundPath);
 } else {
 const seoKey = getSeoSection(route);
 if (!route.blogSection?.startsWith('canton-')) updateMetaTags(seoKey);
 trackSectionView(seoKey);
 }
 // Skip auto-scroll only on a true detail→list back-nav: previous route was
 // job-board with a jobSlug and we're now going to job-board with no slug.
 // JobBoard restores its saved scrollY itself in that case. Fresh entries
 // from an external page (e.g. career-landing /concorsi-pubblici-lugano/ →
 // /cerca-lavoro-ticino/?q=…) must scroll to top so the user does not land
 // at the previous page's scroll position.
 const prev = prevAppliedRouteRef.current;
 const isJobBoardReturn =
   route.activeTab === 'job-board'
   && !route.jobSlug
   && prev?.activeTab === 'job-board'
   && !!prev?.jobSlug;
 if (!isJobBoardReturn && !scrollToAnchor()) {
 window.scrollTo({ top: 0, behavior: 'instant' });
 }
 prevAppliedRouteRef.current = route;
 }, [resolvePendingArticle]);

 // Listen for browser back/forward navigation
 useEffect(() => {
 const onPopState = () => applyRoute(window.location.pathname);
 window.addEventListener('popstate', onPopState);
 // When locale changes, rewrite current URL with new locale slugs.
 // Also sync jobSlug state: if the map is already loaded, update to the
 // target-locale slug immediately so canonical URLs and state stay consistent.
 const unsubLocale = onLocaleChange((newLocale) => {
 updatePathForLocale(newLocale);
 setPharmacyPath(previous => previous ? { ...previous, locale: newLocale } : previous);
 setJobSlug(prev => {
 if (!prev) return prev;
 return getLocalizedJobSlug(prev, newLocale) || prev;
 });
 });
 return () => {
 window.removeEventListener('popstate', onPopState);
 unsubLocale();
 };
 }, [applyRoute]);

 // Global click interceptor — catch <a href="/..."> internal links and navigate via SPA
 // This prevents the 404 flash on GitHub Pages where a full page navigation would trigger
 // 404.html → sessionStorage redirect → index.html → React re-init before showing the page.
 useEffect(() => {
 // nav-v1: a phone reads the prerendered job list before JobBoard mounts.
 if (document.querySelector(JOB_BOARD_STATIC_CONTENT_SELECTOR)) void loadNavArm();
 const onClick = (e: MouseEvent) => {
 // Skip if modifier keys are held (user wants new tab/window)
 if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;

 // A component-level link handler may already own this click (for example an
 // article card that selects a live canton article). Do not reinterpret its
 // href a second time: doing so races the component state update with the
 // generic route parser and can send the user to a different section.
 if (e.defaultPrevented) return;

 // Walk up from target to find the nearest <a> element
 let anchor = e.target as HTMLElement | null;
 while (anchor && anchor.tagName !== 'A') anchor = anchor.parentElement;
 if (!anchor) return;

 const a = anchor as HTMLAnchorElement;

 // Skip new-tab links, download links, hash-only links, and non-http links
 if (a.target === '_blank' || a.hasAttribute('download')) return;

 // nav-v1 `document` arm: a job ad link stays a plain link.
 if (followsPublishedPage(a)) return;

 const rawHref = a.getAttribute('href');
 if (!rawHref) return;

 let targetUrl: URL;
 try {
 targetUrl = new URL(rawHref, window.location.href);
 } catch {
 return;
 }

 const isCanonicalInternal = targetUrl.origin === CANONICAL_ORIGIN;
 if (targetUrl.origin !== window.location.origin && !isCanonicalInternal) return;

 // Skip static file links (sitemap.xml, robots.txt, etc.)
 if (/\.(xml|txt|json|pdf|png|jpg|jpeg|gif|svg|ico|webp|woff2?|css|js)(\?|$)/i.test(targetUrl.pathname)) return;

 const pathname = targetUrl.pathname;
 const hash = targetUrl.hash ? targetUrl.hash.slice(1) : '';
 const search = targetUrl.search || '';

 // Resolve the target route from the URL.
 const destination = parsePath(pathname);
 const { route, locale: targetLocale } = destination;
 const companyFilterSlug = route.activeTab === 'job-board' ? jobBoardCompanySlugFromPath(pathname) : null;

 // BUG-1 fix (docs/seo/ROADMAP.md): programmatic SEO landings
 // (fuel-daily F6, LAMal F2, weekly-employers F5, job-market-snapshot F4,
 // border-wait F8, orphan-query F3b, SemRush, nursing landings) are
 // static HTML emitted OUTSIDE `#root` (see AppRoute.staticOverlay).
 // They are not part of the SPA component tree — there is no React
 // view that can render the per-station / per-canton / per-city body
 // client-side. The only way to display them is a full-page navigation
 // that loads the static HTML for that exact URL. Intercepting them in
 // the SPA click handler would either no-op (pushRoute early-returns
 // on staticOverlay) or, worse, swap the URL and leave the user
 // stranded on the home view (the bug observed live 2026-04-23).
 //
 // Detection: if the target is a staticOverlay route AND we're not
 // currently on that same static page, let the browser handle the
 // navigation natively (fall through without preventDefault).
 const targetIsStaticOverlay = !!route.staticOverlay;
 const onSamePath = window.location.pathname.replace(/\/$/, '') === pathname.replace(/\/$/, '');
 if (targetIsStaticOverlay && companyFilterSlug) {
 e.preventDefault();
 clearStaticArticleFallback();
 const hydratedCompanyRoute: AppRoute = { activeTab: 'job-board', jobSlug: companyFilterSlug };
 history.pushState({ route: hydratedCompanyRoute }, '', pathname + search + (hash ? `#${hash}` : ''));
 setStaticOverlay(false);
 const staticMain = document.querySelector('main.seo-static-content, main.static-job-page');
 if (staticMain && staticMain.parentElement) {
 staticMain.parentElement.removeChild(staticMain);
 }
 setActiveTab('job-board');
 setJobSlug(companyFilterSlug);
 setLocale(targetLocale);
 updateMetaTags(getSeoSection(hydratedCompanyRoute));
 trackSectionView(getSeoSection(hydratedCompanyRoute));
 window.scrollTo({ top: 0, behavior: 'instant' });
 return;
 }
 // Footer keyword links like `/cerca-lavoro-ticino/?q=Infermieri` need SPA
 // navigation so JobBoard can read the query string and pre-fill the search
 // bar. The bare path matches a staticOverlay route (hub HTML emitted by
 // professionLandingsLinksPlugin), but any query string signals interactive
 // intent — strip the overlay flag locally so the SPA branch hydrates
 // JobBoard instead of falling through to a native full-page navigation.
 if (targetIsStaticOverlay && search) {
 (route as { staticOverlay?: boolean }).staticOverlay = false;
 }
 if (route.staticOverlay && !onSamePath) {
 return;
 }
 // L'indice del calcolatore è una pagina prerenderizzata con pannello, titolo e
 // canonical propri. In SPA pushRoute la riporterebbe alla radice e, partendo
 // dalla home, nessuno stato cambierebbe per ridisegnare la vista.
 if (isCalculatorIndexPath(pathname) && !onSamePath) {
 // Il caricamento completo deve portare con sé autologin e campagna della
 // pagina corrente, come fa pushRoute. A parità di chiave vince il link.
 const params = new URLSearchParams(search);
 const carried = [...new URLSearchParams(preservedSearch(window.location.search))]
   .filter(([key]) => !params.has(key));
 if (carried.length > 0) {
 for (const [key, value] of carried) params.append(key, value);
 targetUrl.search = params.toString();
 a.href = targetUrl.href;
 }
 return;
 }

 // A trusted click departing an archive can sponsor a one-time recovery
 // for an exact article route. Deferred slugs still need a matching resolved ID.
 const archiveClickKey = e.isTrusted && !search && !hash && route.activeTab === 'blog'
   ? staticArticleListClickKey(parsePath(window.location.pathname), destination)
   : null;
 const isExactArchiveClick = archiveClickKey
   && targetUrl.href === new URL(buildPath(route, targetLocale), window.location.origin).href;

 // This is an internal SPA route — intercept it
 e.preventDefault();

 // Push the new URL and apply the route via SPA navigation
 pushRoute(route);

 // If the href included a query string, preserve it
 if (search) {
 const currentUrl = window.location.pathname + search + (hash ? `#${hash}` : '');
 history.replaceState(history.state, '', currentUrl);
 }

 applyRoute(pathname, isExactArchiveClick && window.location.href === targetUrl.href ? archiveClickKey : undefined);

 // Handle hash anchors
 if (hash) {
 requestAnimationFrame(() => {
 const el = document.getElementById(hash);
 if (el) el.scrollIntoView({ behavior: 'smooth' });
 });
 }
 };
 document.addEventListener('click', onClick);
 return () => document.removeEventListener('click', onClick);
 }, [applyRoute, clearStaticArticleFallback]);

 // Handle in-page hash navigation
 useEffect(() => {
 const onHashChange = () => { scrollToAnchor(); };
 window.addEventListener('hashchange', onHashChange);
 if (window.location.hash && !window.location.hash.startsWith('#/')) {
 requestAnimationFrame(() => scrollToAnchor());
 }
 return () => window.removeEventListener('hashchange', onHashChange);
 }, []);

 // Listen for navigate-tab events from child components
 useEffect(() => {
 const onNavigateTab = (e: Event) => {
 const detail = (e as CustomEvent).detail;
 if (detail?.tab) {
 clearStaticArticleFallback();
 let tab = detail.tab as string;
 let subTab = detail.subTab as string | undefined;
 let guideSec = detail.guideSection as string | undefined;

 // Legacy mappings
 if (tab === 'comparatori') { tab = 'confronti'; }
 if (tab === 'pension') { tab = 'fisco'; subTab = subTab || 'pension'; }
 if (tab === 'guide') { tab = 'guida'; subTab = guideSec; }
 if (tab === 'strumenti') {
 if (subTab === 'permit-compare') { tab = 'guida'; subTab = 'permit-compare'; }
 else if (subTab === 'car-cost') { tab = 'guida'; subTab = 'car-cost'; }
 else { tab = 'guida'; subTab = 'car-cost'; }
 }

 setActiveTab(tab as ActiveTab);
 setPharmacyPath(null);
 const route: AppRoute = { activeTab: tab as ActiveTab };
 if (tab === 'confronti' && subTab) { route.confrontiSubTab = subTab as ConfrontiSubTab; setConfrontiSubTab(subTab as ConfrontiSubTab); }
 if (tab === 'fisco' && subTab) { route.fiscoSubTab = subTab as FiscoSubTab; setFiscoSubTab(subTab as FiscoSubTab); }
 if (tab === 'guida' && subTab) { route.guidaSubTab = subTab as GuidaSubTab; setGuidaSubTab(subTab as GuidaSubTab); }
 if (tab === 'vita' && subTab) { route.vitaSubTab = subTab as VitaSubTab; setVitaSubTab(subTab as VitaSubTab); }
 if (tab === 'calculator' && subTab) { route.calcolatoreSubTab = subTab as CalcolatoreSubTab; setCalcolatoreSubTab(subTab as CalcolatoreSubTab); }
 if (tab === 'stats' && subTab) { route.statsSubTab = subTab as StatsSubTab; setStatsSubTab(subTab as StatsSubTab); }
 pushRoute(route);
 updateMetaTags(getSeoSection(route));
 trackSectionView(getSeoSection(route));
 window.scrollTo({ top: 0, behavior: 'instant' });
 }
 };
 window.addEventListener('navigate-tab', onNavigateTab);
 return () => window.removeEventListener('navigate-tab', onNavigateTab);
 }, [clearStaticArticleFallback]);

 // Migrate legacy hash-based URLs
 useEffect(() => {
 const search = window.location.search; // preserve query params (e.g. newsletter autologin ne/ac)
 const hash = window.location.hash;
 if (hash && hash.startsWith('#/')) {
 const newPath = parseHashToPath(hash);
 if (newPath) {
 history.replaceState(null, '', newPath + search);
 }
 }
 const p = window.location.pathname.replace(/\/$/, '').toLowerCase();
 const legacyRedirects: Record<string, string> = {
 '/calculator': '/',
 '/stats': '/statistiche',
 '/guide': '/guida-frontaliere',
 };
 if (legacyRedirects[p]) {
 history.replaceState(null, '', legacyRedirects[p] + search);
 }
 }, []);

 // handleTabChange — uses functional setter to capture previousTab without stale closure
 const handleTabChange = useCallback((tab: ActiveTab) => {
 enableRuntimeSeo();
 clearStaticArticleFallback();
 setPharmacyPath(null);
 setActiveTab(prevTab => {
 Analytics.trackTabNavigation(prevTab, tab);
 if (tab === 'confronti') Analytics.trackFunnelStep('compare', { from_tab: prevTab });
 if (tab === 'guida') unlockAchievement('guide_reader');
 if (tab === 'feedback') unlockAchievement('feedback_giver');
 if (tab === 'stats') unlockAchievement('stats_checker');
 if (tab === 'fisco') unlockAchievement('pension_planner');
 return tab;
 });
 if (tab !== 'calculator') setSeoLanding(null);
 if (tab !== 'glossario') setGlossaryTerm(null);
 // A top-nav click always opens the section root: from a job detail, «Lavoro»
 // goes back to the board instead of re-pushing the open posting.
 setJobSlug(null);
 if (tab === 'job-board') setJobBoardFilterParams(null);
 if (tab !== 'autore') setAuthor(null);
 if (tab === 'blog') {
  setBlogArticle(null);
  setSwissArticle(null);
  setCantonArticle(null);
  setCantonTopic(null);
  setBlogPage(null);
  setBlogSection('frontaliere');
 }

 // Build route and push to history
 const route: AppRoute = { activeTab: tab };
 if (tab === 'confronti') route.confrontiSubTab = confrontiSubTab;
 if (tab === 'fisco') {
 route.fiscoSubTab = fiscoSubTab;
 if (fiscoSubTab === 'tax-return' && taxReturnCountry) route.taxReturnCountry = taxReturnCountry;
 }
 if (tab === 'guida') route.guidaSubTab = guidaSubTab;
 if (tab === 'vita') route.vitaSubTab = vitaSubTab;
 if (tab === 'calculator') {
 route.calcolatoreSubTab = calcolatoreSubTab;
 if (calcolatoreSubTab === 'calculator' && seoLanding) route.seoLanding = seoLanding;
 }
 if (tab === 'stats') route.statsSubTab = statsSubTab;
 if (tab === 'glossario' && glossaryTerm) route.glossaryTerm = glossaryTerm;
 pushRoute(route);
 // Always scroll to top on explicit top-nav tab changes
 window.scrollTo({ top: 0, behavior: 'instant' });

 const seoKey = getSeoSection(route);
 updateMetaTags(seoKey);
 trackSectionView(seoKey);
 }, [clearStaticArticleFallback, confrontiSubTab, fiscoSubTab, taxReturnCountry, guidaSubTab, vitaSubTab, calcolatoreSubTab, seoLanding, statsSubTab, glossaryTerm]);

 // handleSearchNavigate
 const handleSearchNavigate = useCallback((
  tab: string,
  subTab?: string,
  filterParams?: { location?: string; query?: string },
  targetBlogSection?: ArticleSection,
  targetBlogSlug?: string,
 ) => {
 enableRuntimeSeo();
 clearStaticArticleFallback();
 setPharmacyPath(null);
 suppressNextRouteSyncForTabRef.current = tab as ActiveTab;
 setActiveTab(tab as ActiveTab);
 if (tab !== 'calculator') setSeoLanding(null);
 if (tab !== 'glossario') setGlossaryTerm(null);
 if (tab !== 'blog') {
  setBlogArticle(null);
  setSwissArticle(null);
  setCantonArticle(null);
  setCantonTopic(null);
  setBlogPage(null);
 }

 // Forward filter params to JobBoard when navigating to job-board
 if (tab === 'job-board' && filterParams) {
 setJobBoardFilterParams(filterParams);
 } else if (tab !== 'job-board') {
 setJobBoardFilterParams(null);
 }

 if (tab === 'calculator' && subTab) setCalcolatoreSubTab(subTab as CalcolatoreSubTab);
 else if (tab === 'confronti' && subTab) setConfrontiSubTab(subTab as ConfrontiSubTab);
 else if (tab === 'fisco' && subTab) setFiscoSubTab(subTab as FiscoSubTab);
 else if (tab === 'guida' && subTab) setGuidaSubTab(subTab as GuidaSubTab);
 else if (tab === 'vita' && subTab) setVitaSubTab(subTab as VitaSubTab);
 else if (tab === 'stats' && subTab) setStatsSubTab(subTab as StatsSubTab);
 else if (tab === 'blog') {
  const section = targetBlogSection ?? 'frontaliere';
  setBlogSection(section);
  setBlogArticle(section === 'frontaliere' ? (subTab as BlogArticleId || null) : null);
  setSwissArticle(section === 'svizzera' ? (subTab || null) : null);
  setCantonArticle(section.startsWith('canton-') ? (subTab || null) : null);
  setCantonTopic(null);
  setBlogPage(null);
 }
 else if (tab === 'glossario') setGlossaryTerm((subTab as GlossaryTermId) || null);

 const route: AppRoute = { activeTab: tab as ActiveTab };
 if (tab === 'calculator') route.calcolatoreSubTab = (subTab || calcolatoreSubTab) as CalcolatoreSubTab;
 if (tab === 'confronti') route.confrontiSubTab = (subTab || confrontiSubTab) as ConfrontiSubTab;
 if (tab === 'fisco') route.fiscoSubTab = (subTab || fiscoSubTab) as FiscoSubTab;
 if (tab === 'guida') route.guidaSubTab = (subTab || guidaSubTab) as GuidaSubTab;
 if (tab === 'vita') route.vitaSubTab = (subTab || vitaSubTab) as VitaSubTab;
 if (tab === 'stats') route.statsSubTab = (subTab || statsSubTab) as StatsSubTab;
 if (tab === 'blog') {
  const section = targetBlogSection ?? 'frontaliere';
  route.blogSection = section;
  if (section === 'svizzera') route.swissArticle = subTab || undefined;
  else if (section.startsWith('canton-')) {
   route.cantonArticle = subTab || undefined;
   route.cantonSlug = targetBlogSlug || undefined;
  } else route.blogArticle = (subTab as BlogArticleId) || undefined;
 }
 if (tab === 'glossario') route.glossaryTerm = (subTab as GlossaryTermId) || undefined;
 pushRoute(route);
 const seoKey = getSeoSection(route);
 if (!(route.blogSection?.startsWith('canton-'))) updateMetaTags(seoKey);
 trackSectionView(seoKey);
 if (!window.location.hash) {
 window.scrollTo({ top: 0, behavior: 'instant' });
 }
 }, [calcolatoreSubTab, clearStaticArticleFallback, confrontiSubTab, fiscoSubTab, guidaSubTab, vitaSubTab, statsSubTab]);

 // ── Sub-tab SEO effects ──

 // confronti
 useEffect(() => {
 if (activeTab === 'confronti') {
 if (suppressNextRouteSyncForTabRef.current === 'confronti') {
 suppressNextRouteSyncForTabRef.current = null;
 return;
 }
 const route: AppRoute = { activeTab: 'confronti', confrontiSubTab };
 const seoKey = getSeoSection(route);
 updateMetaTags(seoKey);
 trackSectionView(seoKey);
 if (!isInitialMount.current && !staticOverlay) {
 pushRoute(route);
 if (!window.location.hash) window.scrollTo({ top: 0, behavior: 'instant' });
 }
 unlockAchievement('comparator_curious');
 unlockAchievement('comparator_master');
 if (confrontiSubTab === 'exchange') unlockAchievement('currency_watcher');
 if (confrontiSubTab === 'health') unlockAchievement('health_researcher');
 }
 }, [confrontiSubTab]);

 // fisco
 useEffect(() => {
 if (activeTab === 'fisco') {
 if (suppressNextRouteSyncForTabRef.current === 'fisco') {
 suppressNextRouteSyncForTabRef.current = null;
 return;
 }
 const route: AppRoute = { activeTab: 'fisco', fiscoSubTab };
 if (fiscoSubTab === 'tax-return' && taxReturnCountry) route.taxReturnCountry = taxReturnCountry;
 const seoKey = getSeoSection(route);
 updateMetaTags(seoKey);
 trackSectionView(seoKey);
 if (!isInitialMount.current && !staticOverlay) {
 pushRoute(route);
 if (!window.location.hash) window.scrollTo({ top: 0, behavior: 'instant' });
 }
 }
 }, [fiscoSubTab, taxReturnCountry]);

 // guida
 useEffect(() => {
 if (activeTab === 'guida') {
 if (suppressNextRouteSyncForTabRef.current === 'guida') {
 suppressNextRouteSyncForTabRef.current = null;
 return;
 }
 if (guidaSubTab !== 'border' && borderCrossing) {
 setBorderCrossing(null);
 }
 const route: AppRoute = { activeTab: 'guida', guidaSubTab };
 if (guidaSubTab === 'border' && borderCrossing) route.borderCrossing = borderCrossing;
 const seoKey = getSeoSection(route);
 updateMetaTags(seoKey);
 trackSectionView(seoKey);
 if (!isInitialMount.current && !staticOverlay) {
 pushRoute(route);
 if (!window.location.hash) window.scrollTo({ top: 0, behavior: 'instant' });
 }
 }
 }, [guidaSubTab, borderCrossing]);

 // vita
 useEffect(() => {
 if (activeTab === 'vita') {
 if (pharmacyPath) return;
 if (suppressNextRouteSyncForTabRef.current === 'vita') {
 suppressNextRouteSyncForTabRef.current = null;
 return;
 }
 const route: AppRoute = { activeTab: 'vita', vitaSubTab };
 const seoKey = getSeoSection(route);
 updateMetaTags(seoKey);
 trackSectionView(seoKey);
 if (!isInitialMount.current && !staticOverlay && !pharmacyPath) {
 pushRoute(route);
 if (!window.location.hash) window.scrollTo({ top: 0, behavior: 'instant' });
 }
 }
 }, [vitaSubTab, pharmacyPath]);

 // calcolatore
 useEffect(() => {
 if (activeTab === 'calculator') {
 if (suppressNextRouteSyncForTabRef.current === 'calculator') {
 suppressNextRouteSyncForTabRef.current = null;
 return;
 }
 if (calcolatoreSubTab !== 'calculator' && seoLanding) {
 setSeoLanding(null);
 }
 const route: AppRoute = {
 activeTab: 'calculator',
 calcolatoreSubTab,
 seoLanding: calcolatoreSubTab === 'calculator' ? (seoLanding || undefined) : undefined,
 };
 const seoKey = getSeoSection(route);
 updateMetaTags(seoKey);
 trackSectionView(seoKey);
 if (!isInitialMount.current && !staticOverlay) {
 pushRoute(route);
 if (!window.location.hash) window.scrollTo({ top: 0, behavior: 'instant' });
 }
 if (calcolatoreSubTab === 'whatif') unlockAchievement('what_if_dreamer');
 }
 }, [activeTab, calcolatoreSubTab, seoLanding]);

 // glossario
 useEffect(() => {
 if (activeTab === 'glossario') {
 if (suppressNextRouteSyncForTabRef.current === 'glossario') {
 suppressNextRouteSyncForTabRef.current = null;
 return;
 }
 const route: AppRoute = { activeTab: 'glossario', glossaryTerm: glossaryTerm || undefined };
 const seoKey = getSeoSection(route);
 updateMetaTags(seoKey);
 trackSectionView(seoKey);
 if (!isInitialMount.current && !staticOverlay) {
 pushRoute(route);
 if (!window.location.hash) window.scrollTo({ top: 0, behavior: 'instant' });
 }
 }
 }, [activeTab, glossaryTerm]);

 // stats
 useEffect(() => {
 if (activeTab === 'stats') {
 if (suppressNextRouteSyncForTabRef.current === 'stats') {
 suppressNextRouteSyncForTabRef.current = null;
 return;
 }
 const route: AppRoute = { activeTab: 'stats', statsSubTab };
 const seoKey = getSeoSection(route);
 updateMetaTags(seoKey);
 trackSectionView(seoKey);
 if (!isInitialMount.current && !staticOverlay) {
 pushRoute(route);
 if (!window.location.hash) window.scrollTo({ top: 0, behavior: 'instant' });
 }
 }
 }, [statsSubTab]);

 // blog
 useEffect(() => {
 if (activeTab === 'blog') {
 if (suppressNextRouteSyncForTabRef.current === 'blog') {
 suppressNextRouteSyncForTabRef.current = null;
 return;
 }
 let route: AppRoute;
 if (blogSection === 'svizzera') {
 // Switzerland-wide mirror: same deferred-slug recovery as frontaliere.
 const pendingSlug = swissArticle
 ? undefined
 : parsePath(window.location.pathname).route.swissSlug;
 route = {
 activeTab: 'blog',
 blogSection: 'svizzera',
 swissArticle: swissArticle || undefined,
 ...(pendingSlug ? { swissSlug: pendingSlug } : {}),
 };
 } else if (blogSection.startsWith('canton-')) {
 const pendingSlug = cantonArticle
  ? undefined
  : parsePath(window.location.pathname).route.cantonSlug;
 route = {
  activeTab: 'blog',
  blogSection,
  cantonTopic: cantonTopic || undefined,
  cantonArticle: cantonArticle || undefined,
  blogArchive: parsePath(window.location.pathname).route.blogArchive,
  blogPage: blogPage || undefined,
  ...(pendingSlug ? { cantonSlug: pendingSlug } : {}),
 };
 } else {
 // When the lazy-loaded blog data hasn't resolved the URL slug yet,
 // the URL contains `/articoli-frontaliere/<slug>/` but `blogArticle`
 // is still null. Re-parse the current URL to recover the pending slug
 // and include it in the route, so `pushRoute` → `buildPath` preserves
 // it instead of rewriting the URL to the hub root.
 const pendingSlug = blogArticle
 ? undefined
 : parsePath(window.location.pathname).route.blogSlug;
 route = {
 activeTab: 'blog',
 blogArticle: blogArticle || undefined,
 ...(pendingSlug ? { blogSlug: pendingSlug } : {}),
 };
 }
 // While the slug is unresolved this route's SEO key is plain 'blog' — the
 // hub — so stamping it would replace the article's own title, description
 // and canonical (correct, served by the shard) with the hub's, and report the
 // view as a hub view. On a cold load `enableRuntimeSeo` has not fired yet and
 // the head survives (verified in Chromium: <title> stayed the article's while
 // the h1 became "Guida Frontaliere"), but it fires on the first client-side
 // navigation and the same hub key is still sitting here. Say nothing until we
 // know which article this is; the effect re-runs with the real key the moment
 // `blogArticle`/`swissArticle` lands.
 const seoKey = getSeoSection(route);
 if (!pendingArticleSlug(route) && !staticFrontaliereArticleOwnsBody) {
  if (!route.blogSection?.startsWith('canton-')) updateMetaTags(seoKey);
  trackSectionView(seoKey);
 }
 if (!isInitialMount.current && !staticOverlay) pushRoute(route);
 if (!window.location.hash) {
 window.scrollTo({ top: 0, behavior: 'instant' });
 }
 }
 }, [blogArticle, swissArticle, cantonArticle, cantonTopic, blogSection, blogPage, staticFrontaliereArticleOwnsBody]);

 // Clear initial-mount flag AFTER all sub-tab effects have fired
 useEffect(() => { isInitialMount.current = false; }, []);

 // activeTab SEO (for tabs without sub-tab effects)
 useEffect(() => {
 // A page just opened is already at its top, or where the reader took it while
 // the app was loading. Scrolling there again threw the reader back up, and
 // forced a synchronous layout of the whole page inside the first render
 // (180-280ms on the job board, CPU 6x). An offer keeps its opening position:
 // its view is shorter than the served text it replaces.
 const opening = tabOnScreen.current === activeTab;
 tabOnScreen.current = activeTab;
 if (!window.location.hash && (!opening || parsePath(window.location.pathname).route.jobSlug)) {
 window.scrollTo({ top: 0, behavior: 'instant' });
 }
 const tabsWithSubEffects = ['confronti', 'fisco', 'guida', 'vita', 'calculator', 'stats', 'blog'];
 if (!tabsWithSubEffects.includes(activeTab)) {
 const route: AppRoute = { activeTab };
 const seoKey = getSeoSection(route);
 updateMetaTags(seoKey);
 trackSectionView(seoKey);
 }
 }, [activeTab]);

 // Gamification tracking
 useEffect(() => {
 if (activeTab === 'vita') {
 if (vitaSubTab === 'schools') unlockAchievement('school_finder');
 if (vitaSubTab === 'places') unlockAchievement('map_explorer');
 }
 if (activeTab === 'fisco') {
 if (fiscoSubTab === 'calendar') unlockAchievement('tax_calendar_user');
 }
 }, [activeTab, guidaSubTab, vitaSubTab, fiscoSubTab]);

 return {
 locationSearch: window.location.search,
 activeTab, adminSection, calcolatoreSubTab, confrontiSubTab, fiscoSubTab,
 guidaSubTab, vitaSubTab, pharmacyPath, statsSubTab,
 blogArticle, blogSection, swissArticle, cantonArticle, cantonTopic, blogPage, seoLanding, glossaryTerm, borderCrossing,
 jobSlug, author, taxReturnCountry, showApiStatus,
 notFoundPath, jobBoardFilterParams, staticOverlay, articleStaticFallbackKey, consumeStaticArticleListClick,

 setActiveTab, setAdminSection, setCalcolatoreSubTab, setConfrontiSubTab, setFiscoSubTab,
 setGuidaSubTab, setVitaSubTab, setPharmacyPath, setStatsSubTab,
 setBlogArticle, setBlogSection, setSwissArticle, setCantonArticle, setCantonTopic, setBlogPage, setSeoLanding, setGlossaryTerm, setBorderCrossing,
 setJobSlug, setAuthor, setTaxReturnCountry, setShowApiStatus,
 setNotFoundPath, setJobBoardFilterParams, setStaticOverlay,
 markStaticArticleReady, clearStaticArticleFallback,

 suppressNextRouteSyncForTabRef,

 handleTabChange, handleSearchNavigate,
 };
}
