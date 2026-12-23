import { runOnFirstEngagement } from '@/services/runOnFirstEngagement';
import AffiliateLink from '@/components/shared/AffiliateLink';
import { localizedJobDisplayTitle } from '../../scripts/lib/job-title-identity.mjs';
import { activeJobPersistedSlugForLocale } from '../../scripts/lib/active-job-route-slug.mjs';
import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, Suspense, memo, Fragment, type FC, type ReactNode, type ReactElement, type CSSProperties } from 'react';
import { lazyRetry } from '@/services/lazyRetry';
import { resilientImport } from '@/services/resilientImport';
import { useTranslation, useLocale, loadBlogMeta, loadArticleBody, getCantonI18nParams, getLocale, t as translate } from '@/services/i18n';
import { articleFromOverlay, fetchArticleOverlay, mergeOverlay, type OverlayArticle } from '@/services/articlesOverlay';
import { loadArticlePublicationIndex } from '@/services/articleBodyApi';
import { articleCoverImageLd, creditedStaticImageObject, fetchImageCredit, fetchImageCredits } from '@/services/imageCredits';
import type { ImageCreditRecord } from '@/packages/articles/engine/shared/imageCredits.mjs';
import ImageCreditLine from '@/components/community/ImageCreditLine';
import { fuelPriceVariantForArticle, shouldShowFuelTableAfterSingleSegment } from '@/components/blog/fuelArticleContext';
import {
 runtimeArticleRecords, recoverArticleBodyParts, publishRuntimeArticleBody, recoveredArticleSummaryLevels, publishedSlugsForIds,
 hasVerifiedLiveStaticArticle, hasVerifiedPublishedArticleDocument, reloadVerifiedPublishedArticle,
} from '@/services/runtimeArticleResolution';
import { needsArticleBodyRecovery } from '@/services/articleBodyRecovery';
import type { Locale } from '@/services/i18n';
import { buildPath, isArticleRouteAvailableInLocale, preloadBlogData, preloadSwissData, learnRuntimeBlogSlugs, learnRuntimeSwissSlugs, learnRuntimeCantonSlugs } from '@/services/router';
import { resolveJobCanton } from '@/build-plugins/shared/cantonSection';
import {
 normalizeArticleExcerptPlain,
 stripMarkdownPlain,
} from '@/build-plugins/shared/stripMarkdownPlain';
import {
 advanceMarkdownFence,
 markdownFenceFor,
 type MarkdownFence,
} from '@/packages/articles/engine/shared/normalizeArticleMarkdown';
import { isFaqQuestionHeading } from '@/build-plugins/shared/faqQuestionPrefixes';
import type { BlogArticleId, AppRoute } from '@/services/router';
import type { ArticleSection } from '@/services/articleSections';
import { cantonSectionConfig, isCantonArticleSection } from '@/services/runtimeArticleSections';
import CantonTopicHub from '@/components/community/CantonTopicHub';
import { cantonDisplayName, cantonSectionLabel } from '@/packages/articles/engine/shared/cantonSectionCopy.mjs';
import { isStaticArticleReadyForTakeover, staticArticleFallbackKey } from '@/services/staticFallbackHandoff';
import { NAV_ACTION_ROUTES, contentLinkDestinations, type NavAction, type NavigatorMap } from '@/services/internalLinks';
import { linkContentKeywords } from '@/packages/articles/engine/shared/linkContentKeywords.mjs';
import { matchContentLinks } from '@/packages/articles/engine/shared/contentLinkVocabulary.mjs';
import { rankContentDestinations } from '@/packages/articles/engine/shared/contentKeywordMatcher.mjs';
import { useNavigation } from '@/services/NavigationContext';
import { cdnDataUrl } from '@/services/cdnDataBase';
import { getArticleAuthorOverride, mergeArticleByline, type ArticleAuthorOverride } from '@/services/authorProfileService';
import { getAuthorBySlug } from '@/data/authors';
import { ARTICLE_BYLINE, ARTICLE_TRANSPARENCY, DISCLOSURE_ROUTE_CONTRACT, disclosureLocale, hasLinkedSources, resolveArticleBylineNote } from '@/packages/articles/engine/shared/aiDisclosure';
import { resolveArticleProvenance, resolveArticleTransparencyStatement } from '@/services/articleProvenance';
import { articleSourceDate, articleSchemaDates, compareArticleSourceDates } from '@/services/articleSourceDates';
import { resolveArticleAdDensity, inlineSlotIndex, STANDARD_ARTICLE_AD_DENSITY, AD_ELIGIBLE_MIN_WORDS, AD_ELIGIBLE_MIN_CHARS, type ArticleAdDensityProfile } from '@/services/articleAdDensity';
import { collectArticleBodySegments, countArticleBodyChars, countArticleBodyWords } from '@/services/articleBodySegments';
import { extractArticleEditorialSummary } from '@/packages/articles/engine/shared/articleEditorialSummary';
import { ARTICLE_LAYOUT_STYLE, ARTICLE_LAYOUT_VERSION, claimArticleLayoutExposure, isArticleLayoutTreatment, resolveArticleLayoutExposure } from '@/packages/articles/engine/shared/articleLayoutExperiment';
import { isAdStraddleBlock, isListBlock, isTableBlock, LIST_ITEM_RE, TABLE_SEPARATOR_RE } from '@/services/adPlacement';
import { CDN_BLOG_BASE } from '@/services/seo/blogImageCdn';
import {
 EDITORIAL_TEAM_ID,
 WEBSITE_ID,
 normalizeOrganizationIdentities,
} from '@/services/seo/organizationLd';

// Re-export the parser predicates for the focused renderer tests and existing
// callers; the implementation lives in the shared, JSX-free module so the
// offline placement observer can use the same rules.
export { isAdStraddleBlock, isTableBlock } from '@/services/adPlacement';

const ARTICLE_BODY_LOAD_COPY: Record<Locale, { loading: string; missing: string; failed: string; unavailable: string; retry: string }> = {
 it: {
  loading: 'Caricamento del testo dell’articolo.',
  missing: 'Il testo di questo articolo non è disponibile al momento.',
  failed: 'Non è stato possibile caricare il testo. Riprova.',
  unavailable: 'Non è stato possibile trovare questo articolo nell’indice aggiornato. Riprova.',
  retry: 'Riprova',
 },
 en: {
  loading: 'Loading article text.',
  missing: 'The text for this article is not available right now.',
  failed: 'The article text could not be loaded. Try again.',
  unavailable: 'This article was not found in the latest index. Try again.',
  retry: 'Try again',
 },
 de: {
  loading: 'Artikeltext wird geladen.',
  missing: 'Der Text dieses Artikels ist derzeit nicht verfügbar.',
  failed: 'Der Artikeltext konnte nicht geladen werden. Bitte erneut versuchen.',
  unavailable: 'Dieser Artikel wurde im aktuellen Verzeichnis nicht gefunden. Bitte erneut versuchen.',
  retry: 'Erneut versuchen',
 },
 fr: {
  loading: 'Chargement du texte de l’article.',
  missing: 'Le texte de cet article est indisponible pour le moment.',
  failed: 'Impossible de charger le texte. Réessayez.',
  unavailable: 'Cet article est introuvable dans l’index actuel. Réessayez.',
  retry: 'Réessayer',
 },
};

import { Analytics } from '@/services/analytics';
import { isAnalyticsGranted, onConsentChange } from '@/services/consentService';
import { BookOpen, Clock, ChevronRight, Calculator, ArrowRight, Calendar, ArrowLeft, Share2, Copy, Check, ChevronLeft, CheckCircle2, Lightbulb, AlertTriangle, BarChart3, Heart, Coins, TrendingUp, FileText, Receipt, Scale, Home, Briefcase, ShieldCheck, MapPin, ShoppingBag, Train, Building2, Mail, Coffee, ExternalLink, Baby, Search, PenLine, Newspaper, User, List, ChevronDown, RefreshCw, Bookmark as BookmarkIcon, Printer, ThumbsUp, ThumbsDown, MessageSquareMore, HelpCircle } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { PARTNERS, buildAffiliateLinkHref, type AffiliatePartner, type ComparatorContext } from '@/services/affiliateService';
const AdSenseBanner = lazyRetry(() => import('@/components/shared/AdSenseBanner'));
const GptPocSlot = lazyRetry(() => import('@/components/shared/GptPocSlot'));
const ArticleRailAdStack = lazyRetry(() => import('@/components/shared/ArticleRailAdStack'));
import { RAIL_GRID_CLASS_X } from '@/components/shared/useRailGridCollapse';
import { AD_SLOTS, isPlaceholderAdSlot } from '@/services/adsenseSlots';
import {
 ARTICLE_DETAIL_ATF_EXPERIMENT_ID,
 ARTICLE_DETAIL_ATF_TREATMENT_VARIANT,
 resolveArticleDetailAtfAdVariant,
} from '@/packages/articles/engine/shared/articleAtfAdExperiment';
import Callout from '@/components/shared/Callout';
import { resolveCompanyLogoUrl } from '@/services/jobDataNormalization';
import { generateInitialsLogo } from '@/services/logoService';
import { cdnImageUrl } from '@/services/cdnImageBase';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { normalizeTrendingArticleEntries, type TrendingArticleEntry } from '@/services/trendingArticlePayload';
const LeadMagnetCTA = lazyRetry(() => import('@/components/shared/LeadMagnetCTA'));
const ConsultingCTA = lazyRetry(() => import('@/components/calculator/ConsultingCTA').then(m => ({ default: m.ConsultingCTA })));
const PreferredSourceCTA = lazyRetry(() => import('@/components/shared/PreferredSourceCTA'));
const PreferredSourcePopup = lazyRetry(() => import('@/components/community/PreferredSourcePopup'));
const InlineFuelPriceTable = lazyRetry(() => import('@/components/blog/InlineFuelPriceTable'));
const InlineBorderWaitRanking = lazyRetry(() => import('@/components/blog/InlineBorderWaitRanking'));

// BlogArticles is the only reading surface that opts into the compact rail
// tier. The shared grid keeps the existing 180px/300px behavior for job/tool
// pages; this adds a 160px tier only where the 1200–1279px article shell has
// enough room for a useful center column and 160x600 creatives.
const BLOG_ARTICLE_RAIL_GRID_CLASS_X = `ft-blog-rail-grid-x ${RAIL_GRID_CLASS_X} xlc:grid xlc:gap-4 xlc:grid-cols-[var(--ft-rail-w-c-l,160px)_minmax(0,1fr)_var(--ft-rail-w-c-r,160px)]`;
const BLOG_ARTICLE_RAIL_ASIDE_CLASS_X = 'ft-rail-aside-x ft-blog-rail-aside-x hidden xlc:flex xlc:flex-col xlw:flex xlw:flex-col';

/** Blog articles that should render the live border-wait ranking chart inline. */
const BORDER_WAIT_RANKING_ARTICLE_IDS: ReadonlySet<string> = new Set([
 'classifica-dogane-ticino',
]);

/* ─── Article view counter (Firestore) ─── */

let _viewDb: any = null;
let _viewDbInit = false;

async function trackArticleView(articleId: string): Promise<void> {
 try {
 const key = `viewed_${articleId}`;
 if (sessionStorage.getItem(key)) return;
 sessionStorage.setItem(key, '1');

 if (!_viewDbInit) {
 const { getFirestore } = await import('firebase/firestore');
 const { app } = await import('@/services/firebase');
 _viewDb = getFirestore(app);
 _viewDbInit = true;
 }
 if (!_viewDb) return;

 const { doc, setDoc, increment } = await import('firebase/firestore');
 await setDoc(doc(_viewDb, 'article_views', articleId), { views: increment(1), lastViewed: new Date() }, { merge: true });
 } catch (e) {
 // Non-blocking; warn so a silent Firestore-rules deny doesn't go unnoticed.
 console.warn('[trackArticleView] Firestore write failed', e);
 }
}

export { trackArticleView };

/* ─── Trending articles (static JSON snapshot → localStorage cache) ─── */

type TrendingEntry = TrendingArticleEntry;

const TRENDING_CACHE_KEY = 'blog_trending_cache';
const TRENDING_CACHE_TTL = 60 * 60 * 1000; // 1 hour

async function fetchTrendingArticles(validIds: Set<string>, section: ArticleSection = 'frontaliere'): Promise<TrendingEntry[]> {
 if (isCantonArticleSection(section)) return [];
 const cacheKey = section === 'svizzera' ? `${TRENDING_CACHE_KEY}_ch` : TRENDING_CACHE_KEY;
 const trendingFile = section === 'svizzera' ? '/article-trending-ch.json' : '/article-trending.json';
 // Check localStorage cache first
 try {
 const cached = localStorage.getItem(cacheKey);
 if (cached) {
 const parsed: unknown = JSON.parse(cached);
 if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
  const { ts, data } = parsed as { ts?: unknown; data?: unknown };
  if (typeof ts === 'number' && Number.isFinite(ts)
   && Date.now() - ts < TRENDING_CACHE_TTL) {
   return normalizeTrendingArticleEntries(data).filter((e) => validIds.has(e.id));
  }
 }
 }
 } catch { /* corrupt cache — refetch */ }

 // Source: public/article-trending.json — refreshed daily by
 // .github/workflows/refresh-article-trending.yml. The cron job already
 // applied recency weighting (7d full, 30d half) and sorted by views, so
 // here we just slice the top 12 and intersect with currently-valid IDs.
 // Previously this function did a client-side full scan of `article_views`
 // (~1377 docs/cache-miss with `allow read: if true` rules) — dominant
 // Firestore read cost post-May-8 fix.
 try {
 const res = await fetch(trendingFile, { cache: 'no-cache' });
 if (!res.ok) return [];
 const payload = await res.json();
 const top = normalizeTrendingArticleEntries(payload?.entries).slice(0, 12);

 try {
 localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), data: top }));
 } catch { /* quota — ignore */ }

 return top.filter(e => validIds.has(e.id));
 } catch {
 return [];
 }
}

/* ─── Navigation types & keyword auto-linking ─── */

// Navigation routes and multilingual content destinations share one catalogue.
// Re-export for backward compatibility (tests import from here)
export { NAV_ACTION_ROUTES } from '@/services/internalLinks';

/** Inject [keyword](nav:action) markers into text for the first occurrence of each keyword.
 * Strips bold/italic markers before matching so patterns work even when keywords
 * span formatting boundaries (e.g. `cambio **franco-euro**`).
 * Exported for regression testing (see tests/markdown-lite-formatting.test.ts). */
export function autoLinkKeywords(text: string, navigators: NavigatorMap, locale: string = getLocale()): string {
 const paths = contentLinkDestinations(locale as Locale);
 return linkContentKeywords(text, locale, {
   isEnabled: (id) => Boolean(navigators[id]) || id === 'fuel-petrol' || id === 'fuel-diesel',
   destinations: { 'fuel-petrol': paths['fuel-petrol'], 'fuel-diesel': paths['fuel-diesel'] },
 });
}

/* ─── Markdown-lite formatted content renderer ─── */

function renderInlineFormatting(text: string, navigators?: NavigatorMap): ReactNode[] {
 const parts: ReactNode[] = [];
 // Match [link](nav:xxx), [link](https://...), [link](/relative-path/), **bold**, *italic* or `code` — links take priority.
 // `code` is LAST so the existing capture-group numbering below stays put; that also means an
 // asterisk inside a code span still wins as italic, which markdown-lite bodies never do.
 // It has to be here at all because the static engine renders `code` (renderInlineMarkup in
 // articleSeoFallback.ts) and the day-one recovery path hands it back as backticks — without
 // this branch the hydrated article showed the backticks raw (issue #5415 §2a).
 const regex = /(\[([^\]]+)\]\(nav:([a-z0-9\-]+)\))|(\[([^\]]+)\]\((https?:\/\/[^)]+)\))|(\[([^\]]+)\]\((\/[^)]+)\))|(\*\*(.+?)\*\*)|(\*(.+?)\*)|(`([^`]+)`)/g;
 let lastIndex = 0;
 let match: RegExpExecArray | null;
 let key = 0;
 while ((match = regex.exec(text)) !== null) {
 if (match.index > lastIndex) parts.push(text.slice(lastIndex, match.index));
 if (match[2] && match[3]) {
 // [text](nav:action) — internal link rendered as <a> for SEO crawlability
 const action = match[3] as NavAction;
 const handler = navigators?.[action];
 // Strip bold markers from link text if present (e.g. [**keyword**](nav:action))
 const rawLinkText = match[2];
 const isBoldLink = rawLinkText.startsWith('**') && rawLinkText.endsWith('**');
 const linkText = isBoldLink ? rawLinkText.slice(2, -2) : rawLinkText;
 if (handler) {
 const href = buildPath(NAV_ACTION_ROUTES[action]);
 parts.push(
 <a
 key={`l${key++}`}
 href={href}
 onClick={(e) => { e.preventDefault(); e.stopPropagation(); handler(); }}
 className={`inline text-accent ${isBoldLink ? 'font-bold' : 'font-medium'} underline underline-offset-2 decoration-accent-border hover:decoration-accent transition-colors cursor-pointer`}
 >
 {linkText}
 </a>
 );
 } else {
 parts.push(isBoldLink ? <strong key={`b${key++}`} className="font-semibold text-strong">{linkText}</strong> : linkText);
 }
 } else if (match[5] && match[6]) {
 // [text](https://...) — external link
 parts.push(
 <a
 key={`el${key++}`}
 href={match[6]}
 target="_blank"
 rel="noopener noreferrer"
 className="inline text-accent font-medium underline underline-offset-2 decoration-accent-border hover:decoration-accent transition-colors"
 >
 {renderInlineFormatting(match[5], navigators)}
 </a>
 );
 } else if (match[8] && match[9]) {
 // [text](/relative-path/) — internal link, plain <a> (no SPA intercept for arbitrary content paths)
 parts.push(
 <a
 key={`il${key++}`}
 href={match[9]}
 className="inline text-accent font-medium underline underline-offset-2 decoration-accent-border hover:decoration-accent transition-colors"
 >
 {renderInlineFormatting(match[8], navigators)}
 </a>
 );
 } else if (match[11]) {
 // Recursively process bold content so nested links/italic are rendered
 parts.push(<strong key={`b${key++}`} className="font-semibold text-strong">{renderInlineFormatting(match[11], navigators)}</strong>);
 } else if (match[13]) {
 // Recursively process italic content so nested links are rendered (e.g. *Fonte: [text](url)*)
 parts.push(<em key={`i${key++}`} className="italic">{renderInlineFormatting(match[13], navigators)}</em>);
 } else if (match[15]) {
 // `code` — literal by definition, so no recursion into it
 parts.push(<code key={`c${key++}`} className="px-1.5 py-0.5 rounded bg-surface-alt text-[0.9em] font-mono text-strong">{match[15]}</code>);
 }
 lastIndex = regex.lastIndex;
 }
 if (lastIndex < text.length) parts.push(text.slice(lastIndex));
 return parts;
}

/**
 * Try to render a markdown table from text. Returns null if not a valid table.
 *
 * Exported for the round-trip gate in `tests/runtime-article-resolution.test.ts`:
 * the static engine renders a `<table>`, `runtimeArticleResolution` turns it
 * back into pipes, and THIS is the parser that has to accept the result — a
 * day-one article whose table fails here shows the visitor raw pipes (#5415).
 */
export function tryRenderMdTable(text: string, keyPrefix: string, navigators?: NavigatorMap): ReactElement | null {
 if (!text.includes('|') || !/^\|[^|]+\|/m.test(text)) return null;
 const tableLines = text.split('\n').filter(l => l.trim().startsWith('|'));
 const isSeparator = (line: string) => TABLE_SEPARATOR_RE.test(line.trim());
 const sepIdx = tableLines.findIndex(l => isSeparator(l));
 if (sepIdx <= 0) return null;
 const headerLines = tableLines.slice(0, sepIdx);
 const bodyLines = tableLines.slice(sepIdx + 1);
 if (headerLines.length === 0 || bodyLines.length === 0) return null;
 const parseCells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
 const headers = parseCells(headerLines[0]);
 return (
 <div key={keyPrefix} className="overflow-x-auto my-4">
 <table className="w-full border-collapse text-sm">
 <thead>
 <tr>
 {headers.map((h, hi) => (
 <th key={hi} className="border border-edge bg-surface-raised px-3 py-2 text-left font-semibold text-strong">
 {renderInlineFormatting(h, navigators)}
 </th>
 ))}
 </tr>
 </thead>
 <tbody>
 {bodyLines.map((row, ri) => (
 <tr key={ri} className={ri % 2 === 1 ? 'bg-surface-alt/50' : ''}>
 {parseCells(row).map((cell, ci) => (
 <td key={ci} className="border border-edge px-3 py-2 text-body">
 {renderInlineFormatting(cell, navigators)}
 </td>
 ))}
 </tr>
 ))}
 </tbody>
 </table>
 </div>
 );
}

/** AI-generated body copy sometimes tacks a decorative 📊/💡/⚠️ marker onto the
 *  end of a sentence instead of using it as a leading callout-box marker (the
 *  only place the renderer treats it as one) — strip the stray trailing glyph
 *  so it doesn't render as noise. */
function stripTrailingDecorativeEmoji(text: string): string {
 return text.replace(/[ \t]*(?:📊|💡|⚠️|⚠)+\s*$/, '');
}

/** Render a heading's inline body as a table, a bullet list, or a plain paragraph —
 *  shared by the H2/H3/H4 branches so a heading immediately followed by list lines
 *  (no blank line between them, e.g. `### [Lugano](...)\n- item\n- item`) renders
 *  the list instead of collapsing it into flat paragraph text. */
function renderInlineBodyContent(inlineBody: string, keyPrefix: string, navigators?: NavigatorMap): ReactElement | null {
 if (!inlineBody) return null;
 const tableEl = tryRenderMdTable(inlineBody, `${keyPrefix}-tbl`, navigators);
 if (tableEl) return tableEl;
 if (isListBlock(inlineBody)) {
 const items = inlineBody.split('\n').filter(l => LIST_ITEM_RE.test(l.trim())).map(l => stripTrailingDecorativeEmoji(l.trim().replace(LIST_ITEM_RE, '')));
 return (
 <ul key={`${keyPrefix}-list`} className="space-y-2 pl-1">
 {items.map((item, i) => (
 <li key={i} className="flex items-start gap-2 text-body leading-relaxed">
 <CheckCircle2 size={16} className="text-success shrink-0 mt-0.5" />
 <span>{renderInlineFormatting(item, navigators)}</span>
 </li>
 ))}
 </ul>
 );
 }
 return (
 <p key={`${keyPrefix}-p`} className="text-body leading-relaxed">
 {renderInlineFormatting(stripTrailingDecorativeEmoji(inlineBody), navigators)}
 </p>
 );
}

/** Min words of content that must elapse between two consecutive inline ads.
 *  Prevents back-to-back ad stacking when adjacent paragraphs are short, which
 *  is the dominant cause of CLS spikes on article pages.
 *  Conservative profile (2026-05-19), now the default of the standard density
 *  profile: the longform format overrides it through `minWordGap` below
 *  (`services/articleAdDensity.ts`, issue #7336). */
const AD_MIN_WORD_GAP = STANDARD_ARTICLE_AD_DENSITY.minWordGap;

function countWordsIn(text: string): number {
 const t = text.trim();
 if (!t) return 0;
 return t.split(/\s+/).filter(Boolean).length;
}

const isToolsHeading = (value: string): boolean => {
 return /^(tool utili|tool consigliati|recommended tools|useful tools|empfohlene tools|nützliche tools|outils recommandés|outils utiles)\b/i.test(value.trim());
};

/**
 * What happened to the ad slot a `## ` block opens: the ad was emitted there,
 * deferred past a block it must not straddle, or refused by the gap/cap check.
 * Every `## ` block of a segment must produce exactly one of the three — a
 * fourth, silent outcome ("the branch consumed the heading and never reached
 * the boundary") is a lost ad on longform, which is why it is observable.
 */
export type H2BoundaryOutcome = 'emitted' | 'deferred' | 'skipped';

/**
 * Renders one article body segment, injecting inline ads at section boundaries.
 *
 * Exported for `tests/community/BlogArticles.ad-table-boundary.test.tsx`: the
 * ad-vs-table placement rule of `docs/ads-placement-longform.md` §2 is a
 * property of THIS function, and asserting it through the whole component would
 * drown it in i18n/router/Suspense setup.
 *
 * `text` is normalized by `collectArticleBodySegments` before the production call. The
 * optional shared ID set lets consecutive body segments use the same anchor
 * namespace.
 *
 * `onH2Boundary` is a test probe: it fires once per `## ` block that reaches
 * the ad boundary, so a branch that consumes a heading block without offering
 * a slot is detectable by counting (issue #7748). It never influences
 * placement.
 */
type ArticleContentRelocation = {
 startBlock: number; endBlock: number; blocks: ReactElement[];
 visualLevels?: ReadonlyMap<number, 2 | 3 | 4 | 5 | 6>;
};

export function renderFormattedContent(
 text: string,
 navigators?: NavigatorMap,
 adRenderer?: (keyPrefix: string) => ReactElement | null,
 minWordGap: number = AD_MIN_WORD_GAP,
 onH2Boundary?: (outcome: H2BoundaryOutcome, key: string) => void,
 usedHeadingIds: Set<string> = new Set(),
 usedLinkIds: Set<string> = new Set(),
 relocation?: ArticleContentRelocation,
): ReactElement {
 // Auto-link keywords if navigators provided
 const paths = contentLinkDestinations(getLocale());
 const processed = navigators ? linkContentKeywords(text, getLocale(), {
   isEnabled: (id) => Boolean(navigators[id]) || id === 'fuel-petrol' || id === 'fuel-diesel',
   destinations: { 'fuel-petrol': paths['fuel-petrol'], 'fuel-diesel': paths['fuel-diesel'] },
   usedIds: usedLinkIds, maxLinks: 3,
 }) : text;

 const bodyBlocks: ReactElement[] = [];

 // Section-aware ad gating: emit an ad before each H2 boundary (so the ad sits
 // between section A's end and section B's H2) and once at end-of-segment,
 // when ≥`minWordGap` words of content have elapsed since the previous ad
 // (AD_MIN_WORD_GAP for the standard format, the wider longform gap for a
 // multi-section piece — see `services/articleAdDensity.ts`).
 // The renderer enforces the per-article cap (returns null when capped).
 let wordsSinceLastAd = 0;
 let sawContent = false;
 // Ad deferred from a `## ` boundary whose section opens with a block an ad
 // must not straddle (table, citation, list of steps): it is re-tried at the
 // first boundary AFTER that block, never dropped (see the H2 branch below).
 let pendingAdKey: string | null = null;
 // Word credit already banked when the ad was deferred. The deferred ad may
 // only consume THAT much: the words accumulated while it waited (the blocks it
 // stepped over) belong to the next slot, exactly as they did before the
 // deferral existed. Without this the deferred ad eats the table's words and
 // the ad that used to follow it is never emitted — a removal, not a
 // repositioning (AGENTS.md #7).
 let wordsAtDefer = 0;
 const tryEmitAd = (keyPrefix: string): boolean => {
  if (!adRenderer) return false;
  if (!sawContent || wordsSinceLastAd < minWordGap) return false;
  const ad = adRenderer(keyPrefix);
  if (!ad) return false;
  bodyBlocks.push(ad);
  wordsSinceLastAd = 0;
  sawContent = false;
  return true;
 };
 // Emit a deferred ad, then hand the words it stepped over back to the gap
 // counter so the following boundary sees the same credit it would have seen
 // on the un-deferred path.
 const flushPendingAd = (): void => {
  if (!pendingAdKey) return;
  const deferredKey = pendingAdKey;
  const carried = wordsSinceLastAd - wordsAtDefer;
  pendingAdKey = null;
  if (tryEmitAd(deferredKey) && carried > 0) {
   wordsSinceLastAd = carried;
   sawContent = true;
  }
 };
 const markContent = (words: number): void => {
  wordsSinceLastAd += words;
  sawContent = true;
 };

 // If no block separators, render as a single paragraph.
 if (!processed.includes('\n\n') && !processed.includes('\n')) {
  const cleanedSolo = stripTrailingDecorativeEmoji(processed);
  bodyBlocks.push(
   <p key="p-solo" className="text-body leading-relaxed">
    {renderInlineFormatting(cleanedSolo, navigators)}
   </p>,
  );
  markContent(countWordsIn(cleanedSolo));
  tryEmitAd('post-solo');
  return <div className="space-y-5">{bodyBlocks}</div>;
 }

 const blocks = processed.split('\n\n').filter(b => b.trim());
 const summaryTitleLevel = relocation ? blocks[relocation.startBlock]?.trim().match(/^#{2,4}(?=\s)/)?.[0].length : undefined;
 let previousSummaryHeadingLevel = 2;
 const summaryHeadingTag = (markdownLevel: number, index: number) => {
  const level = relocation?.visualLevels?.get(index)
   ?? Math.max(2, Math.min(2 + markdownLevel - (summaryTitleLevel ?? 2), previousSummaryHeadingLevel + 1));
  previousSummaryHeadingLevel = level;
  return `h${level}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
 };
 const looksLikeToolBody = (value: string): boolean => {
 const v = value.trim();
 if (!v) return false;
 if (v.startsWith('## ') || v === '---' || v === '***' || v.startsWith('📊') || v.startsWith('💡') || v.startsWith('⚠') || v.startsWith('> ') || isListBlock(v)) return false;
 return /\(nav:(exchange|banks|calculator|tax-return|cost-of-living|health|transport|living-it)\)/i.test(v)
 || /(cambio|banche|tool|recommended|conseill|empfohlen|vergleich|comparatore)/i.test(v);
 };

 let blockquoteCount = 0;
 let markdownFence: MarkdownFence | null = null;
 for (let idx = 0; idx < blocks.length; idx += 1) {
 const summaryBlock = relocation && idx >= relocation.startBlock && idx < relocation.endBlock ? relocation : undefined;
 const renderedBlocks = summaryBlock?.blocks ?? bodyBlocks;
 const trimmed = blocks[idx].trim();
 const blockLines = trimmed.split('\n');
 const wasInsideFence = markdownFence !== null;
 const opensFence = !wasInsideFence && markdownFenceFor(blockLines[0]) !== null;
 markdownFence = advanceMarkdownFence(blockLines, markdownFence);

 if (wasInsideFence || opensFence) {
  renderedBlocks.push(
   <p key={'code-' + idx} className="text-body leading-relaxed">
   {renderInlineFormatting(trimmed, navigators)}
   </p>,
  );
  markContent(countWordsIn(trimmed));
  continue;
 }

 // Flush an ad deferred by the H2 lookahead, once the block it would have
 // straddled is behind us. A run of consecutive straddle blocks (a citation
 // followed by its list of steps) keeps the deferral open until the first
 // block that is none of them. The gap predicate in tryEmitAd is monotone in
 // wordsSinceLastAd, so an ad eligible at the H2 is still eligible here. That
 // alone only saves the DEFERRED ad; flushPendingAd also returns the words the
 // straddled blocks contributed, which is what saves the ad AFTER it.
 if (pendingAdKey && !isAdStraddleBlock(trimmed)) flushPendingAd();

 // A tab is a heading separator in the static renderer and the summary extractor.
 // The ordinary React parser treats it as prose, so preserve its word credit and ad boundaries.
 const tabbedSummaryHeading = summaryBlock && /^(#{2,6})\t[ \t]*(.+)$/.exec(blockLines[0]);
 if (tabbedSummaryHeading) {
  const SummaryHeading = summaryHeadingTag(tabbedSummaryHeading[1].length, idx);
  renderedBlocks.push(
   <div key={`summary-heading-${idx}`} className="space-y-1.5">
    <SummaryHeading>{renderInlineFormatting(tabbedSummaryHeading[2], navigators)}</SummaryHeading>
    {renderInlineBodyContent(blockLines.slice(1).join('\n').trim(), `summary-heading-${idx}`, navigators)}
   </div>,
  );
  markContent(countWordsIn(stripTrailingDecorativeEmoji(trimmed)));
  continue;
 }

 // Heading: #### (H4 — sub-sub-heading)
 const deepHeading = /^(#{4,6}) /.exec(trimmed);
 if (deepHeading && (summaryBlock || deepHeading[1].length === 4)) {
 const lines = trimmed.split('\n');
 const heading = lines[0].slice(deepHeading[0].length).trim();
 const inlineBody = lines.slice(1).join('\n').trim();
 const markdownLevel = deepHeading[1].length;
 const headingId = markdownLevel === 4 ? takeUniqueHeadingId(heading, usedHeadingIds) : undefined;
 const SummaryHeading = summaryBlock ? summaryHeadingTag(markdownLevel, idx) : 'h4';
 renderedBlocks.push(
 <div key={`h4-${idx}`} className="space-y-1.5">
 <SummaryHeading id={headingId} className="text-base font-semibold text-strong mt-3 mb-1 scroll-mt-20">
 {renderInlineFormatting(heading, navigators)}
 </SummaryHeading>
 {renderInlineBodyContent(inlineBody, `h4-${idx}`, navigators)}
 </div>
 );
 // H5/H6 outside the moved summary are paragraphs. Keep their word
 // credit here so the promotion cannot change the inline ad schedule.
 if (markdownLevel > 4) markContent(countWordsIn(stripTrailingDecorativeEmoji(trimmed)));
 else if (inlineBody) markContent(countWordsIn(inlineBody));
 continue;
 }

 // Heading: ### (H3 — smaller sub-heading)
 if (trimmed.startsWith('### ')) {
 const lines = trimmed.split('\n');
 const heading = lines[0].replace(/^###\s+/, '').trim();
 const inlineBody = lines.slice(1).join('\n').trim();
 const headingId = takeUniqueHeadingId(heading, usedHeadingIds);
 const SummaryHeading = summaryBlock ? summaryHeadingTag(3, idx) : 'h3';
 renderedBlocks.push(
 <div key={`h3-${idx}`} className="space-y-1.5">
 <SummaryHeading id={headingId} className="text-lg font-semibold font-display text-strong mt-4 mb-1 scroll-mt-20">
 {renderInlineFormatting(heading, navigators)}
 </SummaryHeading>
 {renderInlineBodyContent(inlineBody, `h3-${idx}`, navigators)}
 </div>
 );
 if (inlineBody) markContent(countWordsIn(inlineBody));
 continue;
 }

 // Heading: ## — natural section boundary. Try emitting an ad BEFORE the H2
 // (so the ad sits between the previous section's end and this H2's title).
 if (trimmed.startsWith('## ')) {
 // Lookahead: when the section opens with a table, a citation or a list of
 // steps, an ad emitted here lands between the heading and the block it
 // announces — the straddle that `docs/ads-placement-longform.md` §2 rules
 // out ("mai a cavallo di tabella"), and that a blockquote or an operative
 // list breaks the same way. Defer it to after that block instead of
 // suppressing it, so the per-article ad count is unchanged (AGENTS.md #7:
 // riposizionamento, non rimozione).
 if (isAdStraddleBlock(blocks[idx + 1]?.trim() ?? '')) {
  pendingAdKey = `post-block-h2-${idx}`;
  wordsAtDefer = wordsSinceLastAd;
  onH2Boundary?.('deferred', pendingAdKey);
 } else {
  // `tryEmitAd` runs OUTSIDE the optional call: `f?.(tryEmitAd(k))` does not
  // evaluate its arguments when `f` is undefined, which is every production
  // caller — the ad would only be attempted while a test probe is attached.
  const key = `pre-h2-${idx}`;
  const emitted = tryEmitAd(key);
  onH2Boundary?.(emitted ? 'emitted' : 'skipped', key);
 }

 const lines = trimmed.split('\n');
 const rawHeadingLine = lines[0].replace(/^##\s+/, '').trim();
 let heading = rawHeadingLine;
 let inlineBody = lines.slice(1).join('\n').trim();

 // If AI produced"## Heading sentence..." on one line, split at locale-safe markers.
 if (!inlineBody && /\(nav:/.test(heading)) {
 const marker = heading.match(/\s(Per|To|Pour|Um|Für)\s/i);
 if (marker && typeof marker.index === 'number') {
 inlineBody = heading.slice(marker.index + 1).trim();
 heading = heading.slice(0, marker.index).trim();
 }
 }

 if (isToolsHeading(heading)) {
 let toolBody = inlineBody;
 const nextBlock = blocks[idx + 1]?.trim() || '';
 if (!toolBody && looksLikeToolBody(nextBlock)) {
 toolBody = nextBlock;
 idx += 1;
 }

 renderedBlocks.push(
 <div key={`tools-${idx}`} className="bg-accent-subtle border border-accent-border rounded-xl p-4 flex gap-3">
 <Coins size={20} className="text-accent shrink-0 mt-0.5" />
 <div className="space-y-1.5">
 <p className="text-accent text-sm font-semibold leading-relaxed">
 {renderInlineFormatting(heading, navigators)}
 </p>
 {toolBody && (
 <p className="text-accent text-sm leading-relaxed">
 {renderInlineFormatting(toolBody, navigators)}
 </p>
 )}
 </div>
 </div>
 );
 if (toolBody) markContent(countWordsIn(toolBody));
 continue;
 }

 renderedBlocks.push(
 <div key={`heading-${idx}`} className="space-y-2">
 <h2 id={takeUniqueHeadingId(heading, usedHeadingIds)} className="text-xl font-bold font-display text-heading mt-8 mb-3 scroll-mt-20">
 {renderInlineFormatting(heading, navigators)}
 </h2>
 {renderInlineBodyContent(inlineBody, `h2-${idx}`, navigators)}
 </div>
 );
 if (inlineBody) markContent(countWordsIn(inlineBody));
 continue;
 }

 // Horizontal rule: ---
 if (trimmed === '---' || trimmed === '***') {
 renderedBlocks.push(
 <hr key={`hr-${idx}`} className="border-0 h-px bg-gradient-to-r from-transparent via-edge to-transparent my-2" />
 );
 continue;
 }

 // Data box: 📊 prefix
 if (trimmed.startsWith('📊')) {
 const body = trimmed.slice(2).trim();
 renderedBlocks.push(
 <div key={`data-${idx}`} className="bg-accent-subtle border border-accent-border rounded-xl p-4 flex gap-3">
 <BarChart3 size={20} className="text-link shrink-0 mt-0.5" />
 <p className="text-accent leading-relaxed">{renderInlineFormatting(body, navigators)}</p>
 </div>
 );
 markContent(countWordsIn(body));
 continue;
 }

 // Tip box: 💡 prefix
 if (trimmed.startsWith('💡')) {
 const body = trimmed.slice(2).trim();
 renderedBlocks.push(
 <div key={`tip-${idx}`} className="bg-warning-subtle border border-warning-border rounded-xl p-4 flex gap-3">
 <Lightbulb size={20} className="text-warning shrink-0 mt-0.5" />
 <p className="text-warning leading-relaxed">{renderInlineFormatting(body, navigators)}</p>
 </div>
 );
 markContent(countWordsIn(body));
 continue;
 }

 // Warning box: ⚠️ prefix
 if (trimmed.startsWith('⚠️') || trimmed.startsWith('⚠')) {
 const content = trimmed.replace(/^⚠️?\s*/, '');
 renderedBlocks.push(
 <div key={`warn-${idx}`} className="bg-danger-subtle border border-danger-border rounded-xl p-4 flex gap-3">
 <AlertTriangle size={20} className="text-danger shrink-0 mt-0.5" />
 <p className="text-danger leading-relaxed">{renderInlineFormatting(content, navigators)}</p>
 </div>
 );
 markContent(countWordsIn(content));
 continue;
 }

 // Blockquote: > prefix (capped at 2 per article to avoid visual noise)
 if (trimmed.startsWith('> ')) {
 const quote = trimmed.slice(2).trim();
 if (blockquoteCount < 2) {
 blockquoteCount += 1;
 renderedBlocks.push(
 <Fragment key={`quote-${idx}`}>
 <Callout status="accent" className="italic">
 <blockquote className="text-accent">
 {renderInlineFormatting(quote, navigators)}
 </blockquote>
 </Callout>
 </Fragment>
 );
 } else {
 renderedBlocks.push(
 <p key={`p-${idx}`} className="text-body leading-relaxed text-sm">
 {renderInlineFormatting(quote, navigators)}
 </p>
 );
 }
 markContent(countWordsIn(quote));
 continue;
 }

 // Markdown table: lines starting with | and containing a separator row |---|
 const standaloneTable = tryRenderMdTable(trimmed, `table-${idx}`, navigators);
 if (standaloneTable) {
 renderedBlocks.push(standaloneTable);
 markContent(countWordsIn(trimmed));
 continue;
 }

 // List: lines starting with - or *
 if (isListBlock(trimmed)) {
 const items = trimmed.split('\n').filter(l => LIST_ITEM_RE.test(l.trim())).map(l => stripTrailingDecorativeEmoji(l.trim().replace(LIST_ITEM_RE, '')));
 renderedBlocks.push(
 <ul key={`list-${idx}`} className="space-y-2 pl-1">
 {items.map((item, i) => (
 <li key={i} className="flex items-start gap-2 text-body leading-relaxed">
 <CheckCircle2 size={16} className="text-success shrink-0 mt-0.5" />
 <span>{renderInlineFormatting(item, navigators)}</span>
 </li>
 ))}
 </ul>
 );
 markContent(items.reduce((sum, item) => sum + countWordsIn(item), 0));
 continue;
 }

 // Plain paragraph (default) — no mid-paragraph splitting (conservative profile).
 const cleanedParagraph = stripTrailingDecorativeEmoji(trimmed);
 renderedBlocks.push(
 <p key={`p-${idx}`} className="text-body leading-relaxed">
 {renderInlineFormatting(cleanedParagraph, navigators)}
 </p>
 );
 markContent(countWordsIn(cleanedParagraph));
 }

 // A deferral still open here means the straddled block was the segment's last
 // one: flush it, then let the carried words compete for the final slot — the
 // same two chances the un-deferred path had.
 flushPendingAd();

 // Final ad slot — the last section gets its own breakpoint at end-of-segment.
 tryEmitAd('post-end');

 return <div className="space-y-5">{bodyBlocks}</div>;
}

/* ─── Heading extraction for TOC ─── */

/** Convert heading text to a URL-friendly slug ID */
function generateHeadingSlug(text: string): string {
 return text
 .toLowerCase()
 .replace(/\*\*/g, '')
 .replace(/\*/g, '')
 .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // extract link text
 .replace(/[^a-z0-9\u00C0-\u024F\s-]/g, '') // keep accented chars
 .trim()
 .replace(/\s+/g, '-')
 .replace(/-+/g, '-')
 .slice(0, 60);
}

function takeUniqueHeadingId(text: string, usedIds: Set<string>): string {
 let id = generateHeadingSlug(text);
 if (usedIds.has(id)) {
 let i = 2;
 while (usedIds.has(`${id}-${i}`)) i++;
 id = `${id}-${i}`;
 }
 usedIds.add(id);
 return id;
}

interface TocHeading {
 id: string;
 text: string;
 level: 2 | 3;
}

/** Extract H2/H3 headings from already-normalized markdown body segments. */
export function extractHeadings(bodySegments: string[]): TocHeading[] {
 const headings: TocHeading[] = [];
 const usedIds = new Set<string>();
 for (const body of bodySegments) {
 if (!body || body.startsWith('blog.article.')) continue;
 let markdownFence: MarkdownFence | null = null;
 const blocks = body.split('\n\n');
 for (const block of blocks) {
  const lines = block.split('\n');
  const wasInsideFence = markdownFence !== null;
  const opensFence = !wasInsideFence && markdownFenceFor(lines[0]) !== null;
  markdownFence = advanceMarkdownFence(lines, markdownFence);
  if (wasInsideFence || opensFence) continue;
  const trimmed = block.trim();
 let level: 2 | 3 | null = null;
 let raw = '';
 if (trimmed.startsWith('#### ')) {
 // H4 sub-sub-headings are not shown in the TOC, but the renderer still
 // assigns them an id. Reserve the same id so later H2/H3 anchors match.
 raw = trimmed.split('\n')[0].replace(/^####\s+/, '').trim();
 takeUniqueHeadingId(raw, usedIds);
 continue;
 } else if (trimmed.startsWith('### ')) {
 level = 3;
 raw = trimmed.split('\n')[0].replace(/^###\s+/, '').trim();
 } else if (trimmed.startsWith('## ')) {
 level = 2;
 raw = trimmed.split('\n')[0].replace(/^##\s+/, '').trim();
 }
 if (level && raw) {
 // The renderer presents tool headings as a callout without an anchor, so
 // neither side may consume an id for this block.
 if (level === 2 && isToolsHeading(raw)) continue;
 // Strip markdown formatting for display text
 const text = raw.replace(/\*\*/g, '').replace(/\*/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
 const id = takeUniqueHeadingId(raw, usedIds);
 headings.push({ id, text, level });
 }
 }
 }
 return headings;
}

const ARTICLES_PER_PAGE = 7; // 1 hero + 6 grid cards

type ResponsiveImageSet = {
 thumbWebp: string;
};

function getResponsiveImageSet(imagePath: string): ResponsiveImageSet | null {
 // Blog heroes are CDN-served (cdn.frontaliereticino.ch/images/blog) via the
 // cdnBlogImage() transform at the data-export layer (data/blog-articles-data.ts).
 // Map the CDN hero URL → its CDN 480w thumbnail so mobile loads the small
 // variant from the SAME CDN. The thumbnails are pushed to the CDN repo and
 // offloaded out of the dist artifact by scripts/offload-generated-images-cdn.mjs.
 // (Before this, the CDN hero URL matched neither branch below → null → no
 //  srcSet → mobile fetched the 1200w hero, and the 480w thumbnails sat unused
 //  in the artifact.)
 if (imagePath.startsWith(CDN_BLOG_BASE + '/') && !imagePath.startsWith(CDN_BLOG_BASE + '/thumbnails/')) {
 const file = imagePath.slice(CDN_BLOG_BASE.length + 1);
 const base = file.replace(/\.(jpe?g|png|webp|avif)$/i, '');
 if (base !== file) return { thumbWebp: `${CDN_BLOG_BASE}/thumbnails/${base}-480w.webp` };
 }
 // Raw-fallback form (raw.githubusercontent…/public/images/blog) → local thumb.
 // Only reached after a CDN error swap, which clears srcSet, so it's inert.
 const cdn = imagePath.match(/\/public\/images\/blog\/([^/]+)\.(jpe?g|png|webp|avif)$/i);
 if (cdn) {
 return { thumbWebp: `/images/blog/thumbnails/${cdn[1]}-480w.webp` };
 }
 const match = imagePath.match(/^(\/images\/(?:blog|places))\/([^/]+)\.(jpe?g|png|webp|avif)$/i);
 if (!match) return null;

 const rootDir = match[1];
 const fileName = match[2];
 // Single-format pipeline (2026-05): WebP everywhere. Hero is 1200w WebP,
 // thumbnail is 480w WebP. Browser picks via <img srcSet> width descriptors
 // — no <picture> wrapper, no AVIF source, no JPG fallback. Browsers without
 // WebP (~<1% in 2026) load the hero via <img src>.
 return {
 thumbWebp: `${rootDir}/thumbnails/${fileName}-480w.webp`,
 };
}

/* ─── Article types ─── */

// Article type & data extracted to data/blog-articles-data.ts for code-splitting (FRO-328)
export type { Article } from '@/data/blog-articles-data';
import type { Article } from '@/data/blog-articles-data';

/** Average Italian reading speed ≈ 230 wpm. Strip HTML/markdown, count words, clamp 2–30 min. */
const WORDS_PER_MINUTE = 230;

export function estimateReadingMinutes(articleId: string, t: (key: string) => string): number {
 const raw = collectArticleBodySegments(articleId, t).join(' ');
 // If body translations aren't loaded yet, t() returns the key string — use a default
 if (raw.startsWith('blog.article.')) return 5;
 // Strip HTML tags and markdown-style formatting, then count words
 const plain = raw.replace(/<[^>]+>/g, ' ').replace(/[#*_~`>|[\]()]/g, ' ');
 const words = plain.split(/\s+/).filter(w => w.length > 0).length;
 return Math.max(2, Math.min(30, Math.round(words / WORDS_PER_MINUTE)));
}

/* ─── FAQ schema extraction for evergreen articles ─── */

const EVERGREEN_CATEGORIES = new Set(['fiscale', 'pratico', 'pensione']);

const stripMarkdown = stripMarkdownPlain;

export function extractFaqPairs(bodyText: string): Array<{ question: string; answer: string }> {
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
 const cleanAnswer = stripMarkdown(answerRaw);
 if (!cleanAnswer) continue;
 const truncated = cleanAnswer.length > 300
 ? cleanAnswer.slice(0, 297) + '...'
 : cleanAnswer;
 pairs.push({ question: heading, answer: truncated });
 }
 return pairs;
}

/** Deterministic hash for a string → stable positive integer */
function slugHash(s: string): number {
 let h = 0;
 for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
 return Math.abs(h);
}

/** Extract meaningful topic words from an article slug (split on hyphens, drop short/stop words) */
const STOP_WORDS = new Set(['del', 'dei', 'per', 'con', 'sul', 'fra', 'tra', 'una', 'non', 'che', 'come', 'cosa', 'dal']);
// A literal year (formerly '2025'/'2026'/'2027') would need rewriting every
// January (issue #5560); a four-digit-year test is a no-op for any year.
const YEAR_SLUG_TOKEN_RE = /^(19|20)\d{2}$/;
function slugTopicWords(id: string): Set<string> {
 return new Set(id.split('-').filter(w => w.length > 2 && !STOP_WORDS.has(w) && !YEAR_SLUG_TOKEN_RE.test(w)));
}

/** Score-based related articles: category match + topic overlap + date proximity + deterministic variety */
export function getRelatedArticles(currentId: string, allArticles: Article[], count = 3): Article[] {
 const current = allArticles.find(a => a.id === currentId);
 if (!current) return allArticles.filter(a => a.id !== currentId).slice(0, count);

 const currentWords = slugTopicWords(currentId);
 const seed = slugHash(currentId);

 const scored = allArticles
 .filter(a => a.id !== currentId)
 .map(candidate => {
 let score = 0;

 // Same category: strong signal
 if (candidate.category === current.category) score += 10;

 // Topic word overlap from slugs (each shared word = +3)
 const candidateWords = slugTopicWords(candidate.id);
 for (const w of candidateWords) {
 if (currentWords.has(w)) score += 3;
 }

 // Date proximity (articles close in time are more relevant)
 const daysDiff = Math.abs(new Date(candidate.date).getTime() - new Date(current.date).getTime()) / 86400000;
 if (daysDiff < 30) score += 2;
 else if (daysDiff < 90) score += 1;

 // Deterministic per-pair jitter (0-4) for variety across different article pages
 const pairHash = slugHash(currentId + ':' + candidate.id);
 score += pairHash % 5;

 return { article: candidate, score, tiebreak: pairHash };
 });

 // Sort by score desc; deterministic tiebreak
 scored.sort((a, b) => b.score - a.score || (a.tiebreak - b.tiebreak));

 // Ensure we don't show all same-category: cap at count-1 from same category,
 // then fill the last slot with best cross-category if available
 const result: Article[] = [];
 let sameCatCount = 0;
 const maxSameCat = Math.max(1, count - 1);
 for (const s of scored) {
 if (result.length >= count) break;
 if (s.article.category === current.category) {
 if (sameCatCount >= maxSameCat) continue;
 sameCatCount++;
 }
 result.push(s.article);
 }

 return result;
}

/** Minimal job shape for cross-linking (avoids importing JobBoard's full type) */
interface JobPreview {
 id: string;
 slug?: string;
 slugByLocale?: Partial<Record<Locale, string>>;
 title: string;
 titleByLocale?: Partial<Record<Locale, string>>;
 company: string;
 companyKey?: string;
 companyDomain?: string;
 url?: string;
 location: string;
 category: string;
 crawledAt?: string;
 postedDate: string;
 canonicalContent?: {
 byLocale?: Partial<Record<Locale, { keywords?: string[] }>>;
 };
}

function jobLogoUrl(job: JobPreview): string | null {
 const explicit = resolveCompanyLogoUrl(job);
 if (explicit) return cdnImageUrl(explicit);
 // No curated logo: use the deterministic coloured-initials badge — never a
 // Clearbit URL (CDN defunct → 404) or Google favicon (grey globe). Matches
 // the SPA job board and the static SEO renderer.
 if (job.company && job.company.trim().length > 0) return generateInitialsLogo(job.company);
 return null;
}

/** onError handler: jobLogoUrl only ever yields a self-hosted asset or an
 * inlined initials data URI (neither 404s), so a load error means a genuinely
 * broken asset — hide it (the `<Building2>` icon shows when logo is null). No
 * Clearbit→Google-favicon hop: that only produced the broken grey globe. */
function handleBlogLogoError(e: { currentTarget: HTMLImageElement }) {
 e.currentTarget.style.display = 'none';
}

const JOB_STOP_WORDS = new Set([...STOP_WORDS, 'the', 'and', 'for', 'with', 'von', 'und', 'les', 'des', 'pour', 'dans']);

/** Find jobs related to an article based on slug-word ↔ job-title/keyword overlap */
function getRelatedJobsForArticle(articleId: string, jobs: JobPreview[], locale: Locale, allArticles: Article[] = [], count = 3): JobPreview[] {
 const articleWords = slugTopicWords(articleId);

 // Category→keyword fallback: boost matching when slug overlap is low
 const article = allArticles.find(a => a.id === articleId);
 const categoryKeywords: Record<string, string[]> = {
 fiscale: ['finance', 'contabile', 'fiscale', 'accounting', 'tax', 'payroll', 'revisore', 'fiduciario', 'compliance'],
 pratico: ['operatore', 'logistica', 'assistente', 'segretaria', 'receptionist', 'magazzino', 'tecnico'],
 novita: ['manager', 'project', 'specialist', 'analista', 'consulente', 'responsabile', 'coordinator'],
 pensione: ['finance', 'assicurazione', 'previdenza', 'bancario', 'consulente', 'advisor', 'wealth'],
 };
 const catWords = article ? (categoryKeywords[article.category] ?? []) : [];

 // Deterministic per-(article, job) FNV-1a hash. Used as the TIEBREAKER inside
 // a score tier so different articles surface different jobs when the
 // catWords fallback ties dozens of jobs at score=2 (the symptom users
 // reported: "every news article shows the same 2 manager/specialist jobs").
 // Combining articleId + jobId per pair guarantees each article sees an
 // independent shuffle while keeping relevance (score) as the primary sort.
 const pairHash = (jobKey: string): number => {
 const s = `${articleId}:${jobKey}`;
 let h = 0x811c9dc5;
 for (let i = 0; i < s.length; i++) {
 h ^= s.charCodeAt(i);
 h = Math.imul(h, 0x01000193) >>> 0;
 }
 return h >>> 0;
 };

 const scored = jobs
 .filter(j => j.slug)
 .map(job => {
 let score = 0;
 const jobTitle = (job.titleByLocale?.[locale] ?? job.title).toLowerCase();
 const jobWords = new Set(jobTitle.split(/[\s\-/,()]+/).filter(w => w.length > 2 && !JOB_STOP_WORDS.has(w)));
 const jobKeywords = (job.canonicalContent?.byLocale?.[locale]?.keywords ?? []).map(k => k.toLowerCase());
 const jobCompany = (job.company ?? '').toLowerCase();
 const jobLocation = (job.location ?? '').toLowerCase();

 // Slug word → job title match (+4)
 for (const w of articleWords) {
 if (jobWords.has(w)) score += 4;
 if (jobKeywords.some(k => k.includes(w))) score += 2;
 if (jobCompany.includes(w)) score += 1;
 if (jobLocation.includes(w)) score += 1;
 }

 // Category keyword fallback — if slug gave 0 points, try category-based matching
 if (score === 0 && catWords.length > 0) {
 for (const cw of catWords) {
 if (jobWords.has(cw) || jobTitle.includes(cw)) score += 2;
 if (jobKeywords.some(k => k.includes(cw))) score += 1;
 }
 }

 const freshness = new Date(job.crawledAt || job.postedDate).getTime();
 const tieKey = pairHash(job.slug || job.id);
 return { job, score, freshness, tieKey };
 })
 .filter(x => x.score >= 2);

 // Score is the primary signal. Inside a tier, prefer the per-article
 // tiebreaker over freshness — freshness alone caused every novita article
 // to surface the same 2-3 most recent manager/specialist roles. With the
 // tiebreaker, freshness still acts as a final disambiguator on hash ties.
 scored.sort((a, b) => b.score - a.score || a.tieKey - b.tieKey || b.freshness - a.freshness);
 return scored.slice(0, count).map(x => x.job);
}

// FRO-328: ARTICLES data extracted to data/blog-articles-data.ts for code-splitting.
// Re-export for consumers that need sync access (e.g. tests, other lazy components).
// Imported (not just re-exported) so the mount effect below can read the registry
// synchronously — see the comment there for why it no longer loads it over the network.
import { ARTICLES } from '@/data/blog-articles-data';
import JobSaveButton from '@/components/community/JobSaveButton';
import { toSaveableJob } from '@/services/jobSaveGate';

export { ARTICLES };

function mergeArticleRecords(primary: readonly Article[], additions: readonly Article[]): Article[] {
 const known = new Set(primary.map(article => article.id));
 return [...primary, ...additions.filter(article => !known.has(article.id))];
}

function cantonSectionSubtitle(section: ArticleSection, locale: Locale): string {
 const name = cantonDisplayName(section, locale);
 return {
  it: `${name}: notizie e guide su lavoro, fisco, mobilità, eventi, pensioni e servizi`,
  en: `${name}: news and guides on work, taxes, mobility, events, pensions and services`,
  de: `${name}: Nachrichten und Ratgeber zu Arbeit, Steuern, Mobilität, Veranstaltungen, Renten und Dienstleistungen`,
  fr: `${name} : actualités et guides sur le travail, la fiscalité, la mobilité, les événements, les retraites et les services`,
 }[locale];
}

// FRO-314: Dynamic import — blog-articles-data (122KB) is loaded asynchronously
// so it doesn't block the BlogArticles chunk parse/execute time on mobile.
// The component renders a skeleton until the data is ready.

const CATEGORIES = ['all', 'fiscale', 'pratico', 'novita', 'pensione'] as const;

interface BlogArticlesProps {
 /** Currently selected article (from URL) — null means list view */
 selectedArticle?: string | null;
 /** Navigate to an individual article (updates URL) */
 onSelectArticle?: (articleId: string | null) => void;
 /**
  * Which article section to render. Canton sections use the same registry,
  * list, body recovery and interactive detail surface as the two historical
  * sections; their published data remains corpus-owned and runtime-loaded.
  */
 section?: ArticleSection;
 /** One-based archive page supplied by the URL, when present. */
 page?: number;
 /** Persist archive pagination in the URL. */
 onPageChange?: (page: number) => void;
 /** Stable thematic hub id when the route is a canton topic hub. */
 topic?: string | null;
 /** Complete the corpus-static → React handoff after the versioned hub payload paints. */
 onCantonTopicReady?: (key: string) => void;
 /** Keep the React loading shell behind the corpus snapshot on a cold page load. */
 deferUntilCantonTopicReady?: boolean;
 /** Stable article key whose static fallback remains visible until takeover. */
 articleReadyKey?: string;
 /** Match one global archive click and verify it still owns this navigation. */
 consumeStaticArticleListClick?: (key: string, path: string) => (() => boolean) | null;
 /** Complete the static article → React handoff after the verified body or its loading/error state paints. */
 onArticleReady?: (key: string) => void;
 /** Replace a cold static article snapshot with a loading state while its body revision is checked. */
 deferUntilArticleReady?: boolean;
}

/* CTA widget config */
interface CtaConfig {
 icon: LucideIcon;
 titleKey: string;
 descKey: string;
 buttonKey: string;
 action?: () => void;
 href: string;
 color: 'indigo' | 'emerald' | 'amber' | 'blue' | 'violet' | 'rose';
}

/** Static mapping from each NavAction to its CTA display config */
const NAV_ACTION_CTA_MAP: Partial<Record<NavAction, { icon: LucideIcon; i18nPrefix: string; color: CtaConfig['color'] }>> = {
 calculator: { icon: Calculator, i18nPrefix: 'blog.cta.calculator', color: 'indigo' },
 exchange: { icon: TrendingUp, i18nPrefix: 'blog.cta.exchange', color: 'blue' },
 health: { icon: Heart, i18nPrefix: 'blog.cta.health', color: 'emerald' },
 'cost-of-living': { icon: Coins, i18nPrefix: 'blog.cta.costOfLiving', color: 'amber' },
 pension: { icon: BarChart3, i18nPrefix: 'blog.cta.pension', color: 'amber' },
 pillar3: { icon: Scale, i18nPrefix: 'blog.cta.pillar3', color: 'violet' },
 payslip: { icon: Receipt, i18nPrefix: 'blog.cta.payslip', color: 'blue' },
 'tax-return': { icon: FileText, i18nPrefix: 'blog.cta.taxReturn', color: 'violet' },
 residency: { icon: Home, i18nPrefix: 'blog.cta.residency', color: 'emerald' },
 ristorni: { icon: Receipt, i18nPrefix: 'blog.cta.ristorni', color: 'rose' },
 unemployment: { icon: ShieldCheck, i18nPrefix: 'blog.cta.unemployment', color: 'rose' },
 jobs: { icon: Briefcase, i18nPrefix: 'blog.cta.jobs', color: 'blue' },
 companies: { icon: Building2, i18nPrefix: 'blog.cta.companies', color: 'emerald' },
 banks: { icon: Building2, i18nPrefix: 'blog.cta.banks', color: 'blue' },
 'first-day': { icon: BookOpen, i18nPrefix: 'blog.cta.firstDay', color: 'emerald' },
 permits: { icon: ShieldCheck, i18nPrefix: 'blog.cta.permits', color: 'indigo' },
 border: { icon: MapPin, i18nPrefix: 'blog.cta.border', color: 'emerald' },
 calendar: { icon: Calendar, i18nPrefix: 'blog.cta.calendar', color: 'violet' },
 whatif: { icon: Calculator, i18nPrefix: 'blog.cta.whatif', color: 'amber' },
 shopping: { icon: ShoppingBag, i18nPrefix: 'blog.cta.shopping', color: 'amber' },
 transport: { icon: Train, i18nPrefix: 'blog.cta.transport', color: 'blue' },
 'salary-compare': { icon: BarChart3, i18nPrefix: 'blog.cta.salaryCompare', color: 'indigo' },
 'traffic-history':{ icon: TrendingUp, i18nPrefix: 'blog.cta.trafficHistory', color: 'rose' },
 'parental-leave': { icon: Baby, i18nPrefix: 'blog.cta.parentalLeave', color: 'rose' },
 'job-board': { icon: Search, i18nPrefix: 'blog.cta.jobBoard', color: 'emerald' },
};

const STATIC_CONTENT_CTA_MAP = {
 'fuel-petrol': { icon: Coins, i18nPrefix: 'blog.cta.petrol', color: 'amber' as const },
 'fuel-diesel': { icon: Coins, i18nPrefix: 'blog.cta.diesel', color: 'amber' as const },
};

const CTA_COLORS = {
 indigo: 'bg-accent-subtle border-accent-border',
 emerald: 'bg-success-subtle border-success-border',
 amber: 'bg-warning-subtle border-warning-border',
 blue: 'bg-accent-subtle border-accent-border',
 violet: 'bg-accent-subtle border-accent-border',
 rose: 'bg-danger-subtle border-danger-border',
};

const CTA_ICON_COLORS = {
 indigo: 'text-accent',
 emerald: 'text-success',
 amber: 'text-warning',
 blue: 'text-link',
 violet: 'text-accent',
 rose: 'text-danger',
};

const CTA_TEXT_COLORS = {
 indigo: { title: 'text-accent', desc: 'text-accent' },
 emerald: { title: 'text-success', desc: 'text-success' },
 amber: { title: 'text-warning', desc: 'text-warning' },
 blue: { title: 'text-accent', desc: 'text-link' },
 violet: { title: 'text-accent', desc: 'text-accent' },
 rose: { title: 'text-danger', desc: 'text-danger' },
};

const CTA_BTN_COLORS = {
 indigo: 'bg-accent hover:bg-accent-hover',
 emerald: 'bg-success-strong hover:bg-success-strong-hover',
 amber: 'bg-warning-strong hover:bg-warning-strong-hover',
 blue: 'bg-accent hover:bg-accent-hover',
 violet: 'bg-accent hover:bg-accent-hover',
 rose: 'bg-danger-strong hover:bg-danger-strong-hover',
};

export const BLOG_LIST_PAGE_STORAGE_KEY = 'blog-list-current-page';

function BlogArticlesContent({
 selectedArticle = null,
 onSelectArticle,
 section = 'frontaliere',
 page,
 onPageChange,
 articleReadyKey,
 onArticleReady,
 consumeStaticArticleListClick,
 deferUntilArticleReady = false,
}: BlogArticlesProps) {
 // Build the route for an article in the active section. Canton article ids
 // are resolved from the published section index and deliberately never fall
 // back to the historical frontaliere hub.
 const buildArticleRoute = useCallback((id: string): AppRoute => (
 section === 'svizzera'
 ? { activeTab: 'blog', blogSection: 'svizzera', swissArticle: id }
 : isCantonArticleSection(section)
 ? { activeTab: 'blog', blogSection: section, cantonArticle: id }
 : { activeTab: 'blog', blogArticle: id as BlogArticleId }
 ), [section]);
 const nav = useNavigation();
 const { t } = useTranslation();
 const [locale] = useLocale();
 const [blogReady, setBlogReady] = useState(false);
 const bodyRequestKey = selectedArticle ? `${section}:${locale}:${selectedArticle}` : null;
 const [readyBody, setReadyBody] = useState<{ key: string; source: 'loaded' | 'legacy'; path: string } | null>(null);
 const bodyReady = !!bodyRequestKey && readyBody?.key === bodyRequestKey;
 const [bodyLoadIssueState, setBodyLoadIssueState] = useState<{
  key: string;
  issue: 'missing' | 'error';
  handoff: boolean;
 } | null>(null);
 const bodyLoadIssue = bodyLoadIssueState?.key === bodyRequestKey ? bodyLoadIssueState : null;
 const [bodyRetry, setBodyRetry] = useState(0);
 const [registryRetry, setRegistryRetry] = useState(0);
 const registryAttemptKey = `${section}:${locale}:${registryRetry}`;
 const [registryAttemptState, setRegistryAttemptState] = useState<{
  key: string;
  status: 'pending' | 'complete';
 } | null>(null);
 const registryAttemptComplete = registryAttemptState?.key === registryAttemptKey
  && registryAttemptState.status === 'complete';
 // Only the detail URL that arrived with an owned static snapshot can use
 // that snapshot as the initial overlay fast path. A later client navigation
 // must resolve its own registry record even if it reuses this component.
 const listArticleClickRef = useRef<string | null>(null);
 const swissPublicationRef = useRef<Awaited<ReturnType<typeof loadArticlePublicationIndex>>>(null);
 const verifiedSwissArticlePathsRef = useRef(new Set<string>());
 const initialStaticArticleKeyRef = useRef(
  deferUntilArticleReady && bodyRequestKey ? bodyRequestKey : null,
 );
 useEffect(() => {
  if (!initialStaticArticleKeyRef.current && deferUntilArticleReady && bodyRequestKey) {
   initialStaticArticleKeyRef.current = bodyRequestKey;
  }
 }, [bodyRequestKey, deferUntilArticleReady]);
 // FRO-314: Articles data loaded dynamically to reduce TBT on mobile
 const [articles, setArticles] = useState<Article[]>([]);
 const [cantonRuntimeIds, setCantonRuntimeIds] = useState<ReadonlySet<string>>(new Set());
 const buildArticleLinkRoute = useCallback((id: string): AppRoute => {
  // The shared canton pool also includes historical articles attributed to the
  // canton. Those articles belong to the historical frontaliere section, not
  // to a corpus canton URL; keep their links canonical while retaining them
  // as related content.
  if (isCantonArticleSection(section) && !cantonRuntimeIds.has(id)) {
   return { activeTab: 'blog', blogArticle: id as BlogArticleId };
  }
  return buildArticleRoute(id);
 }, [buildArticleRoute, cantonRuntimeIds, section]);
 // Article ID → Article index for O(1) lookups (Vercel rule 7.13)
 const articleById = useMemo(() => new Map(articles.map(a => [a.id, a])), [articles]);
 const [selectedCategory, setSelectedCategory] = useState<string>('all');
 const [copied, setCopied] = useState(false);
 const [currentPage, setCurrentPage] = useState(() => {
 if (typeof window === 'undefined') return 1;
 const storedPage = Number.parseInt(sessionStorage.getItem(BLOG_LIST_PAGE_STORAGE_KEY) || '', 10);
 return Number.isFinite(storedPage) && storedPage > 0 ? storedPage : 1;
 });
 const setListPage = useCallback((nextPage: number) => {
  setCurrentPage(nextPage);
  onPageChange?.(nextPage);
 }, [onPageChange]);
 useEffect(() => {
  if (isCantonArticleSection(section)) {
   setCurrentPage(page && page > 0 ? page : 1);
  } else if (page && page > 0) {
   setCurrentPage(page);
  }
 }, [section, page]);
 const [gridRevealCount, setGridRevealCount] = useState(() => {
 if (typeof window === 'undefined') return 2;
 const w = window.innerWidth;
 if (w < 640) return 4;
 if (w < 1024) return 8;
 return 9;
 });
 const [imageFallbackMap, setImageFallbackMap] = useState<Record<string, true>>({});

 // Reading progress bar state
 const [readingProgress, setReadingProgress] = useState(0);
 const articleRef = useRef<HTMLElement>(null);

 // TOC state
 const [tocOpen, setTocOpen] = useState(false);
 const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);

 // Bookmark state
 const [savedArticles, setSavedArticles] = useState<Set<string>>(() => {
 try {
 const stored = localStorage.getItem('frontaliere_saved_articles');
 return stored ? new Set(JSON.parse(stored)) : new Set();
 } catch { return new Set(); }
 });

 // Article feedback state ('useful' | 'not-useful' | null)
 const [articleFeedback, setArticleFeedback] = useState<Record<string, 'useful' | 'not-useful'>>(() => {
 try {
 const stored = localStorage.getItem('frontaliere_article_feedback');
 return stored ? JSON.parse(stored) : {};
 } catch { return {}; }
 });

 // Device breakpoints for conditional ad rendering (prevents CSS-hidden width=0 bug)
 const isMobile = useMediaQuery('(max-width: 639px)'); // sm breakpoint
 const isDesktopXl = useMediaQuery('(min-width: 1280px)') === true; // xl breakpoint
 const isCompactRail = useMediaQuery('(min-width: 1200px) and (max-width: 1399.98px)') === true;

 // Mobile infinite scroll: accumulate articles instead of paginating
 const [mobileArticleLimit, setMobileArticleLimit] = useState(ARTICLES_PER_PAGE);

 // FRO-314: Load blog meta translations AND articles data in parallel on mount.
 // preloadBlogData in the same gate: blogReady implies BLOG_SLUGS present, so
 // every article href below is canonical by construction (the slug map no
 // longer preloads unconditionally at App mount — #3528/#3532).
 useEffect(() => {
 let cancelled = false;
 const publicationAbort = new AbortController();
 const checkSwissPublication = section === 'svizzera' && locale === 'it' && !selectedArticle;
 const publicationPromise = checkSwissPublication
  ? loadArticlePublicationIndex('svizzera', 'it', publicationAbort.signal).then((publication) => {
   if (publication && !cancelled) swissPublicationRef.current = publication;
   return publication;
  })
  : Promise.resolve(null);
 const requestRegistryKey = `${section}:${locale}:${registryRetry}`;
 setRegistryAttemptState({ key: requestRegistryKey, status: 'pending' });
 // The frontaliere registry is READ FROM THE STATIC IMPORT above, not fetched.
 // It used to be loaded through a second, dynamic import() of the very same module,
 // which bought nothing: the `export { ARTICLES }` re-export above already makes it
 // an unconditional static dependency of this chunk, so it is in memory before this
 // component can parse. What it did buy was a failure mode. Because the module was
 // imported BOTH ways, Rollup emitted the chunk with an extra generated namespace
 // export and rewrote the dynamic site to `.then(m => m.blogArticlesData)`. A registry
 // published out-of-band (#4881 Fase 3-bis) carried only `ARTICLES`, so that pick
 // resolved to `undefined` and the guard threw a TypeError straight past the
 // chunk-load recovery path — where the `.catch()` below swallowed it, stranding every
 // article page on this component's loading skeleton with a silent console (#4959).
 // The static binding is now paired with the publisher's named `ARTICLES` export and
 // companion-first ordering, so the CDN registry can advance with the hub without
 // recreating that old Rollup namespace mismatch.
 // Svizzera has no static importer (dynamic-only — verified in the shipped chunk), so
 // it keeps resilientImport: a real fetch failure there still self-heals via
 // cache-bust + budgeted reload.
 const isCanton = isCantonArticleSection(section);
 const cantonOverlayPromise = isCanton
  // Canton sections are not present in the bundle, so pass a zero bundled
  // count: the shared overlay helper upgrades to the publisher's full index
  // whenever the recent window cannot cover the section total.
  ? fetchArticleOverlay(section, getLocale(), 0)
  : Promise.resolve([] as OverlayArticle[]);
 const articlesPromise: Promise<{ data: Article[]; overlay: OverlayArticle[] }> = isCanton
  ? cantonOverlayPromise.then((overlay) => ({ data: overlay.map(articleFromOverlay), overlay }))
  : section === 'svizzera'
   ? resilientImport(() => import('@/data/swiss-articles-data'), m => Array.isArray(m.SWISS_ARTICLES)).then(m => ({ data: m.SWISS_ARTICLES, overlay: [] }))
   : Promise.resolve(ARTICLES).then((data) => ({ data, overlay: [] }));
 const metadataPromise = isCanton
  ? Promise.all([loadBlogMeta(section), loadBlogMeta('frontaliere')])
  : loadBlogMeta(section);
 Promise.all([
 metadataPromise,
 // Swallow slug-map failure: degrade to id-fallback hrefs (pre-#3532
 // failure behavior) instead of blocking the whole blog render.
 // The slug maps also decide which articles have a page in this language
 // (isArticleRouteAvailableInLocale): a map that is not loaded proves
 // nothing, so every section waits for the map its cards are built from. The
 // historical frontaliere articles shown in a canton list use the blog map.
 Promise.all([
  preloadBlogData(),
  section === 'svizzera' ? preloadSwissData() : Promise.resolve(),
 ]).catch(() => {}),
 articlesPromise,
 ]).then(async ([, , payload]) => {
 if (cancelled) return;
 const { data, overlay } = payload;
 if (isCanton) mergeOverlay([], overlay, getLocale());
 // Articles the router already resolved at runtime (issue #4974 item 3).
 // This component mounts only AFTER that resolution — the article page
 // stays on the shard's static HTML until then — so by the time we get
 // here the record is in hand and can be merged synchronously. Without it
 // `articleById.get(selectedArticle)` misses on the very first render and
 // the article view returns null: a blank page where the static article
 // used to be. The mutable publisher index below is reserved for archive
 // lists; the resolved record already supplies the selected detail page.
 const runtimeOverlay = runtimeArticleRecords(section);
 const seededArticles = isCanton
  ? mergeArticleRecords(
   data,
   mergeOverlay([], runtimeOverlay, getLocale()).articles.map(articleFromOverlay),
  )
  : mergeOverlay(data, runtimeOverlay, getLocale()).articles;
 const cantonCode = isCanton ? cantonSectionConfig(section)?.canton : undefined;
 const listArticles = isCanton && cantonCode
  ? mergeArticleRecords(seededArticles, ARTICLES.filter(article => article.canton?.includes(cantonCode)))
  : seededArticles;

 if (isCanton) {
  // The canton index is already the complete runtime list for this section.
  // Resolve every localized slug pair before exposing the cards: learning only
  // `entry.slug` would cover the current index locale but leave an immediate
  // locale switch with an id fallback, which is not a published canton URL.
  const knownIds = [...new Set(seededArticles.map(article => article.id))];
  const locale = getLocale();
  for (const entry of overlay) {
   if (entry.slug) learnRuntimeCantonSlugs(section, entry.id, { [locale]: entry.slug });
  }
  const pairs = await publishedSlugsForIds(section, knownIds).catch(() => []);
  if (cancelled) return;
  for (const [id, slugs] of pairs) {
   learnRuntimeCantonSlugs(section, id, slugs);
  }
  setCantonRuntimeIds(new Set(seededArticles.map(article => article.id)));
  setArticles(listArticles);
  setBlogReady(true);
  setRegistryAttemptState({ key: requestRegistryKey, status: 'complete' });
  return;
 }

 // The Swiss Italian overlay can advance before its HTML and body release.
 // The established list can paint while the release index is being checked.
 const bundledIds = checkSwissPublication ? new Set(data.map((article) => article.id)) : null;
 const swissArticlePath = (article: Article) => buildPath(buildArticleRoute(article.id), 'it');
 const established = (article: Article) => {
  const publication = checkSwissPublication ? swissPublicationRef.current : null;
  if (!publication) return true;
  const bundled = bundledIds?.has(article.id) === true;
  // The body index proves the ID. A runtime alias still needs URL proof.
  if (publication.ids.has(article.id)
   && (bundled || swissArticlePath(article).endsWith(`/${article.id}/`))) return true;
  if (verifiedSwissArticlePathsRef.current.size > 0
   && verifiedSwissArticlePathsRef.current.has(swissArticlePath(article))) return true;
  if (!bundled) return false;
  const date = articleSourceDate(article.date);
  // An undated article already shipped in the bundle remains established.
  if (!date) return true;
  return date.length === 10
   ? date < new Date(publication.publishedAt).toISOString().slice(0, 10)
   : Date.parse(date) <= publication.publishedAt;
 };
 const admitted = (rows: Article[]) => checkSwissPublication ? rows.filter(established) : rows;
 setArticles(admitted(listArticles));
 // A slow overlay must not keep cards exposed after the registry has proved
 // that the bundle has entries from a newer release.
 void publicationPromise.then((publication) => {
  if (publication && !cancelled) setArticles(admitted(listArticles));
 });
 setBlogReady(true);

 // A valid first static detail snapshot already owns the page while React
 // verifies its matching local record and body. Keep the overlay off that
 // first paint, but look up details missing from the registry and every later
 // client navigation; otherwise a newly published article can never recover
 // from its own URL.
 if (selectedArticle) {
  const hasSelectedArticleRecord = seededArticles.some((article) => article.id === selectedArticle);
  const isInitialStaticSnapshot = deferUntilArticleReady
   && initialStaticArticleKeyRef.current === `${section}:${locale}:${selectedArticle}`
   && registryRetry === 0;
  if (hasSelectedArticleRecord && isInitialStaticSnapshot) {
   setRegistryAttemptState({ key: requestRegistryKey, status: 'complete' });
   return;
  }
 }

 // Articles published since this bundle was built (issue #4974 item 3).
 // The registry above is compiled in, so anything the articles repo has
 // generated since the last deploy is live at its own URL and absent from
 // every list on this site. Fetch the index that repo publishes and merge
 // in whatever we do not already have.
 //
 // Runs AFTER setBlogReady(true) on purpose: the list paints from the
 // bundle immediately and gains the newer entries when they arrive, so a
 // slow or failed overlay costs nothing. The .catch is belt-and-braces —
 // fetchArticleOverlay already resolves to [] on every failure path.
 // `data.length` lets the overlay tell whether the published window can
 // actually close the gap to this build, instead of assuming it does.
 const bundledNewest = data.reduce(
   (max: string, a: { date?: string }) => (a.date && a.date > max ? a.date : max),
   '',
 );
 void fetchArticleOverlay(section, getLocale(), data.length, bundledNewest || undefined).then(async (overlay) => {
   const publication = await publicationPromise;
   if (cancelled) return;
   const { articles: merged, added, updated } = mergeOverlay(seededArticles, overlay, getLocale());
   if (!publication && added === 0 && updated === 0) {
    setRegistryAttemptState({ key: requestRegistryKey, status: 'complete' });
    return;
   }

   // Teach the router these articles' slugs BEFORE the cards paint.
   // `buildPath` falls back to the raw id when it has no slug, so a card for
   // an article this build never saw links whatever the id happens to be.
   // Caught by scripts/ci/check-hydrated-article-parity.mjs on svizzera/de and
   // verified live: /de/schweiz-artikel/rischio-bolla-svizzera-2026/ (the id)
   // 404s while the real slug URL serves.
   //
   // ITALIAN IS SKIPPED, and that is measured rather than assumed. slugs.json
   // is ~550 KB gzipped and tests/runtime-article-resolution.test.ts pins it
   // OFF the common path. Against the published corpus on 2026-08-06, of the
   // 300 most recently published articles ZERO have an Italian slug that
   // differs from their id (1 in 1000; 176 in the whole corpus, all older
   // evergreens that ship in the bundle). So on `it` the fallback is already
   // the right URL and the fetch would buy nothing, every time. On en/de/fr
   // roughly 140 of the newest 150 differ, which is where the dead links are.
   const learn = section === 'svizzera' ? learnRuntimeSwissSlugs : learnRuntimeBlogSlugs;
   const locale = getLocale();
   const knownIds = new Set(seededArticles.map((a: { id: string }) => a.id));
   const fresh = merged.filter((a: { id: string }) => !knownIds.has(a.id));

   // A slug carried by the index itself costs nothing — prefer it, and let the
   // network path wither if the publisher ever starts emitting one.
   const needSlug: string[] = [];
   for (const a of fresh as Array<{ id: string; slug?: string }>) {
     if (a.slug) learn(a.id, { [locale]: a.slug });
     else needSlug.push(a.id);
   }
   if (locale !== 'it' && needSlug.length > 0) {
     const pairs = await publishedSlugsForIds(section, needSlug).catch(() => []);
     if (cancelled) return;
     for (const [id, slugs] of pairs) learn(id, slugs);
   }

   setArticles(admitted(merged));
   if (publication) {
    const prefix = [...merged].sort(compareArticleSourceDates).slice(0, ARTICLES_PER_PAGE);
    const unverifiedPaths = [...new Set(prefix.filter((article) => !established(article)).map(swissArticlePath))];
    // Verify at most the initial visible cards, two requests at a time.
    for (let offset = 0; offset < unverifiedPaths.length && !cancelled; offset += 2) {
     await Promise.all(unverifiedPaths.slice(offset, offset + 2).map(async (path) => {
      if (await hasVerifiedPublishedArticleDocument(path, 'it', publicationAbort.signal) && !cancelled) {
       verifiedSwissArticlePathsRef.current.add(path);
      }
     }));
     if (!cancelled) setArticles(admitted(merged));
    }
   }
   if (!cancelled) setRegistryAttemptState({ key: requestRegistryKey, status: 'complete' });
 }).catch(() => {
  if (cancelled) return;
  setRegistryAttemptState({ key: requestRegistryKey, status: 'complete' });
 });
 }).catch(() => {
  if (cancelled) return;
  setRegistryAttemptState({ key: requestRegistryKey, status: 'complete' });
 });
 return () => {
  cancelled = true;
  publicationAbort.abort();
 };
 }, [section, locale, registryRetry, selectedArticle, buildArticleRoute]);

 // Lazy-load article BODY when a specific article is selected
 useEffect(() => {
 if (!selectedArticle) {
  listArticleClickRef.current = null;
  setReadyBody(null);
  setBodyLoadIssueState(null);
  return;
 }
 let cancelled = false;
 const bodyLocale = getLocale();
 const requestBodyKey = `${section}:${locale}:${selectedArticle}`;
 const canonicalArticlePath = buildPath(buildArticleRoute(selectedArticle), bodyLocale);
 const isCurrentArchiveClick = consumeStaticArticleListClick?.(
  staticArticleFallbackKey(section, selectedArticle, bodyLocale), canonicalArticlePath,
 );
 const fromListClick = listArticleClickRef.current === requestBodyKey;
 const mayRecoverListClick = () => !cancelled && (fromListClick || isCurrentArchiveClick?.() === true);
 listArticleClickRef.current = null;
 const keepPublishedStaticBody = () => initialStaticArticleKeyRef.current === requestBodyKey
  && hasVerifiedLiveStaticArticle(canonicalArticlePath, bodyLocale);
 setReadyBody(null);
 setBodyLoadIssueState(null);
 // The section's cover credits (P14), started with the body so they have
 // normally landed by `bodyReady`. One request per section per session;
 // fail-open (services/imageCredits.ts).
 void fetchImageCredits(section);
 loadArticleBody(selectedArticle, section).then(async (result) => {
 if (cancelled) return;
 const authoritativeBodyUnavailable = result?.status === 'missing'
  || (result?.status === 'error' && result.authoritative);
 if (authoritativeBodyUnavailable && mayRecoverListClick() && !keepPublishedStaticBody()) {
  // Only an explicit list click in this document can request one reload.
  // The new document has no click to consume, even if its API also fails.
  const recovered = await reloadVerifiedPublishedArticle(
   canonicalArticlePath, bodyLocale, mayRecoverListClick,
  );
  if (cancelled || recovered) return;
 }
 if (result?.status === 'error') {
  if (keepPublishedStaticBody()) return;
  setBodyLoadIssueState({ key: requestBodyKey, issue: 'error', handoff: true });
  return;
 }
 const bodySource = result?.status ?? 'legacy';
 if (bodySource === 'missing') {
  if (keepPublishedStaticBody()) return;
  setBodyLoadIssueState({ key: requestBodyKey, issue: 'missing', handoff: true });
  // The initial static owner may have let the registry lookup take its fast
  // path. Retry the index lookup before exposing the retry state when
  // there is no verified snapshot keeping this article readable.
  if (initialStaticArticleKeyRef.current === requestBodyKey) {
   setRegistryRetry((value) => value + 1);
  }
  return;
 }
 // The body chunks are compiled in, so an article published after this
 // build has none: `loadBlogBodyChunk` resolves to null, `bodyReady` flips
 // true and the article renders with a title and nothing under it. That is
 // reachable from the LIST too — the overlay puts the card there, and
 // clicking it used to open an empty article.
 //
 // If the API manifest explicitly reports legacy mode, re-read the page the
 // shard is already serving for this exact URL and recover its static body.
 // Existing punctuation-only placeholders also need recovery in that mode.
 // Direct arrivals reuse the URL-bound clone; client navigation costs one request,
 // and returns [] on every failure — in which case nothing is merged and
 // the render is exactly what it is today.
 if (bodySource === 'legacy' && needsArticleBodyRecovery(collectArticleBodySegments(selectedArticle, translate))) {
 const route = section === 'svizzera'
 ? { activeTab: 'blog' as const, blogSection: 'svizzera' as const, swissArticle: selectedArticle }
 : isCantonArticleSection(section)
 ? { activeTab: 'blog' as const, blogSection: section, cantonArticle: selectedArticle }
 : { activeTab: 'blog' as const, blogArticle: selectedArticle as BlogArticleId };
 const parts = await recoverArticleBodyParts(buildPath(route)).catch(() => [] as string[]);
 if (cancelled) return;
 publishRuntimeArticleBody(selectedArticle, bodyLocale, parts, { section, path: canonicalArticlePath });
 }
 if (bodySource === 'legacy'
  && needsArticleBodyRecovery(collectArticleBodySegments(selectedArticle, translate))) {
  setBodyLoadIssueState({ key: requestBodyKey, issue: 'missing', handoff: false });
  if (initialStaticArticleKeyRef.current === requestBodyKey) {
   setRegistryRetry((value) => value + 1);
  }
  return;
 }
 if (!cancelled) setReadyBody({ key: requestBodyKey, source: bodySource, path: canonicalArticlePath });
 }).catch(() => {
  if (!cancelled && !keepPublishedStaticBody()) {
   setBodyLoadIssueState({ key: requestBodyKey, issue: 'error', handoff: false });
  }
 });
 // A view is one Firestore write, and the client costs 598 KB on a page that
 // otherwise never needs it: count it when the reader engages, not during hydration.
 const articleId = selectedArticle;
 runOnFirstEngagement(() => { void trackArticleView(articleId); });
 return () => { cancelled = true; };
 }, [selectedArticle, section, locale, bodyRetry, buildArticleRoute, consumeStaticArticleListClick]);

 // Admin-set byline reassignment (see AdminPanel "Redazione" section), CSR-only.
 const [articleAuthorOverride, setArticleAuthorOverride] = useState<ArticleAuthorOverride | null>(null);
 useEffect(() => {
 if (!selectedArticle) { setArticleAuthorOverride(null); return; }
 let cancelled = false;
 getArticleAuthorOverride(selectedArticle).then((o) => { if (!cancelled) setArticleAuthorOverride(o ?? null); }).catch(() => {});
 return () => { cancelled = true; };
 }, [selectedArticle]);

 // Credit of the cover's Wikimedia Commons photo (P14): its author and licence
 // for the line at the end of the article and for the NewsArticle image. Held
 // with the cover it belongs to, so an answer that lands after a navigation is
 // never shown under the next article. No credit: no line, JSON-LD as before.
 const selectedCover = selectedArticle ? articleById.get(selectedArticle)?.image : undefined;
 const [coverCredit, setCoverCredit] = useState<{ cover: string; record: ImageCreditRecord } | null>(null);
 const imageCredit = coverCredit && coverCredit.cover === selectedCover ? coverCredit.record : null;
 useEffect(() => {
 if (!selectedCover) return;
 let cancelled = false;
 fetchImageCredit(section, selectedCover)
 .then((record) => { if (!cancelled) setCoverCredit(record ? { cover: selectedCover, record } : null); })
 .catch(() => {});
 return () => { cancelled = true; };
 }, [section, selectedCover]);
 // The static page's credited ImageObject, kept when its NewsArticle is
 // replaced below — the fallback when the credits fetch fails.
 const staticCoverImageRef = useRef<Record<string, unknown> | null>(null);

 // Fetch job listings for cross-linking (related jobs in article view)
 const [crossLinkJobs, setCrossLinkJobs] = useState<JobPreview[]>([]);
 useEffect(() => {
 if (!selectedArticle) return;
 let cancelled = false;
 let idleHandle: number | undefined;

 // Slim listing index — the cross-link sidebar's relevance ranking
 // (getRelatedJobsForArticle) only reads title/company/category/slug, never
 // descriptions, so the index suffices and avoids pulling the ~10MB-gz full
 // locale file on every article view (the monolith is no longer shipped).
 //
 // DEFERRED TO IDLE (issue #5001 punto 3). "Slim" is relative: measured
 // 2026-08-06 the index is 3,4 MB transferred / 27,8 MB decoded, and this
 // effect fired immediately on mount at High priority — 40% of an article
 // page's 8,1 MB, downloading while the page was still painting. Lighthouse
 // mobile on a real article: LCP 26,5 s, FCP 12,7 s, score 35.
 //
 // Nothing above the fold depends on it: `relatedJobs` feeds a sidebar and a
 // below-content block, both of which render nothing until the data lands
 // (`relatedJobs.length > 0 &&`). Deferring therefore changes no pixel of
 // first paint — it only stops the fetch from competing with it.
 //
 // Same `requestIdleCallback`-with-timeout idiom as `GptAdSlot.tsx` and
 // `JobBoard.tsx`, so the fallback behaviour on browsers without it is the
 // one already used elsewhere in this codebase.
 const ric: (cb: () => void) => void = (window as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback
 ? (cb) => { idleHandle = (window as unknown as { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback(cb, { timeout: 4000 }); }
 : (cb) => { idleHandle = window.setTimeout(cb, 1500); };

 ric(() => {
 if (cancelled) return;
 fetch(cdnDataUrl(`/data/jobs-${locale}-index.json`))
 .then(res => {
 if (!res.ok) throw new Error(`${res.status}`);
 return res.json();
 })
 .then((data: JobPreview[]) => {
 if (!cancelled && Array.isArray(data)) setCrossLinkJobs(data);
 })
 .catch(() => {
 // Index unreachable — skip the cross-link sidebar; the article still
 // renders fully.
 });
 });

 return () => {
 cancelled = true;
 if (idleHandle === undefined) return;
 const cancelIdle = (window as { cancelIdleCallback?: (h: number) => void }).cancelIdleCallback;
 if (cancelIdle) cancelIdle(idleHandle);
 else window.clearTimeout(idleHandle);
 };
 }, [selectedArticle, locale]);

 const relatedJobs = useMemo(() => {
 if (!selectedArticle || crossLinkJobs.length === 0) return [];
 return getRelatedJobsForArticle(selectedArticle, crossLinkJobs, locale, articles);
 }, [selectedArticle, crossLinkJobs, locale, articles]);

 // Fetch trending articles from Firestore (cached 1h in localStorage)
 const [trendingArticles, setTrendingArticles] = useState<TrendingEntry[]>([]);
 useEffect(() => {
 if (!selectedArticle) return;
 const validIds = new Set<string>(articles.map(a => a.id));
 fetchTrendingArticles(validIds, section).then(setTrendingArticles).catch(() => {});
 }, [selectedArticle, section]);

 // Reading progress bar — passive scroll listener for article view
 const scrollRafId = useRef(0);
 useEffect(() => {
 if (!selectedArticle || !bodyReady) {
 setReadingProgress(0);
 return;
 }
 const handleScroll = () => {
 cancelAnimationFrame(scrollRafId.current);
 scrollRafId.current = requestAnimationFrame(() => {
 const el = articleRef.current;
 if (!el) return;
 const rect = el.getBoundingClientRect();
 const windowH = window.innerHeight;
 // 0% when top of article is at viewport top, 100% when bottom reaches viewport bottom
 const total = rect.height - windowH;
 if (total <= 0) { setReadingProgress(100); return; }
 const scrolled = -rect.top;
 setReadingProgress(Math.min(100, Math.max(0, (scrolled / total) * 100)));
 });
 };
 window.addEventListener('scroll', handleScroll, { passive: true });
 handleScroll();
 return () => {
 window.removeEventListener('scroll', handleScroll);
 cancelAnimationFrame(scrollRafId.current);
 };
 }, [selectedArticle, bodyReady]);

 // IntersectionObserver for TOC active heading tracking
 useEffect(() => {
 if (!selectedArticle || !bodyReady) return;
 const el = articleRef.current;
 if (!el) return;
 const headingEls = el.querySelectorAll<HTMLElement>('h2[id], h3[id]');
 if (headingEls.length < 3) return;
 const observer = new IntersectionObserver(
 (entries) => {
 for (const entry of entries) {
 if (entry.isIntersecting) {
 setActiveHeadingId(entry.target.id);
 }
 }
 },
 { rootMargin: '-80px 0px -60% 0px', threshold: 0 },
 );
 headingEls.forEach(h => observer.observe(h));
 return () => observer.disconnect();
 }, [selectedArticle, bodyReady]);
 useEffect(() => {
 if (isCantonArticleSection(section)) {
  // The corpus owns the prerendered title, canonical, hreflang and JSON-LD
  // for canton pages. Hydration must not replace its structured data with the
  // historical bundle's client-generated variant.
  return;
 }
 if (!selectedArticle || articles.length === 0 || !bodyReady) return;
 const article = articles.find(a => a.id === selectedArticle);
 if (!article) return;
 const title = t(`blog.article.${article.id}.title`);
 const excerpt = normalizeArticleExcerptPlain(t(`blog.article.${article.id}.excerpt`));
 // Skip injection if translations aren't loaded yet
 if (title.startsWith('blog.article.')) return;
 const canonicalUrl = `https://frontaliereticino.ch${buildPath(buildArticleLinkRoute(article.id))}`;
 const articleBodyText = collectArticleBodySegments(article.id, t).join(' ');
 const articleBodyWordCount = articleBodyText.split(/\s+/).filter(Boolean).length;
 const wordCount = articleBodyWordCount || estimateReadingMinutes(article.id, t) * 200;
 // Author matches the visible byline (#3520): a named Person or editorial
 // Organization when the article carries one, the newsroom Organization only
 // as fallback — mirroring the static ogPagesPlugin NewsArticle.
 const { authorSlug: ldAuthorSlug, authorName: ldAuthorName } = mergeArticleByline(articleAuthorOverride, article);
 const ldAuthor = ldAuthorSlug ? getAuthorBySlug(ldAuthorSlug) : undefined;
 const namedAuthorEntity: Record<string, unknown> = ldAuthor?.kind === 'real-author'
 ? {
 '@type': 'Person',
 '@id': `https://frontaliereticino.ch/autori/${ldAuthor.slug}/#person`,
 name: ldAuthorName,
 url: `https://frontaliereticino.ch/autori/${ldAuthor.slug}/`,
 jobTitle: ldAuthor.role,
 sameAs: [ldAuthor.social.linkedin, ldAuthor.social.twitter, ldAuthor.social.mastodon,
 ldAuthor.social.wikidataId ? `https://www.wikidata.org/wiki/${ldAuthor.social.wikidataId}` : undefined]
 .filter((value): value is string => typeof value === 'string' && value.length > 0),
 worksFor: { '@type': 'Organization', '@id': 'https://frontaliereticino.ch/#organization', name: 'Frontaliere Ticino' },
 }
 : ldAuthor
 ? {
 '@type': 'Organization',
 '@id': `https://frontaliereticino.ch/autori/${ldAuthor.slug}/#profile`,
 name: ldAuthorName,
 url: `https://frontaliereticino.ch/autori/${ldAuthor.slug}/`,
 description: ldAuthor.role,
 disambiguatingDescription: ARTICLE_BYLINE[disclosureLocale(locale)].editorialSignature,
 ...(ldAuthor.linkedin ? { sameAs: [ldAuthor.linkedin] } : {}),
 parentOrganization: { '@type': 'Organization', '@id': EDITORIAL_TEAM_ID, name: 'Redazione Frontaliere Ticino', url: 'https://frontaliereticino.ch/chi-siamo/' },
 }
 : {
 '@type': 'Organization',
 '@id': EDITORIAL_TEAM_ID,
 name: ldAuthorName,
 url: 'https://frontaliereticino.ch/chi-siamo/',
 };
 // article.image may already be an absolute CDN URL (blog heroes on jsDelivr);
 // only prefix the origin for same-origin relative paths (e.g. /images/places).
 const coverUrl = article.image.startsWith('http') ? article.image : `https://frontaliereticino.ch${article.image}`;
 const scriptId = 'blog-article-jsonld';
 const schemaDates = articleSchemaDates(article);
 // Remove any pre-existing article JSON-LD from static HTML (ogPagesPlugin)
 // to prevent duplicate schemas during SPA hydration. Undated articles emit
 // WebPage from the static renderer, so its canonical article identity is part
 // of this replacement set as well; generic WebPage schemas must stay put.
 document.querySelectorAll('script[type="application/ld+json"]').forEach(el => {
 if (el.id === scriptId) return;
 try {
 const data = JSON.parse(el.textContent || '');
 const isArticleSchema = data['@type'] === 'BlogPosting'
 || data['@type'] === 'NewsArticle'
 || data['@type'] === 'Article'
 || (data['@type'] === 'WebPage' && data['@id'] === `${canonicalUrl}#article`);
 if (isArticleSchema) {
 // P14: a static page rendered with the cover's credit carries it in this
 // ImageObject; keep it before the script goes, for when the fetch fails.
 staticCoverImageRef.current = creditedStaticImageObject(data.image, coverUrl) ?? staticCoverImageRef.current;
 el.remove();
 }
 } catch { /* non-JSON — leave it */ }
 });
 const jsonLd: Record<string, unknown> = {
 '@context': 'https://schema.org',
 // An article without a documented publication date is an evergreen page,
 // not a NewsArticle with an unknown timestamp. A dated guide the generator
 // declared evergreen is an Article, as on the static page.
 '@type': !schemaDates.datePublished ? 'WebPage' : article.articleType === 'evergreen' ? 'Article' : 'NewsArticle',
 '@id': `${canonicalUrl}#article`,
 headline: title,
 description: excerpt.startsWith('blog.article.') ? title : excerpt,
 ...schemaDates,
 author: ldAuthorName
 ? namedAuthorEntity
 : {
 '@type': 'Organization',
 '@id': EDITORIAL_TEAM_ID,
 name: 'Redazione Frontaliere Ticino',
 url: 'https://frontaliereticino.ch/chi-siamo/',
 },
 publisher: {
 '@type': 'Organization',
 '@id': 'https://frontaliereticino.ch/#organization',
 name: 'Frontaliere Ticino',
 url: 'https://frontaliereticino.ch/',
 logo: {
 '@type': 'ImageObject',
 url: 'https://frontaliereticino.ch/icons/icon-512x512.png',
 },
 },
 isPartOf: { '@type': 'WebSite', '@id': WEBSITE_ID, name: 'Frontaliere Ticino' },
 mainEntityOfPage: canonicalUrl,
 // The photo's own creator and licence when the cover is credited (P14),
 // else the bare URL as before (services/imageCredits.ts).
 image: articleCoverImageLd(coverUrl, imageCredit, staticCoverImageRef.current),
 inLanguage: locale,
 isAccessibleForFree: true,
 articleSection: article.category,
 wordCount,
 speakable: {
 '@type': 'SpeakableSpecification',
 cssSelector: ['h1', '.article-body p:first-of-type', '[data-speakable]'],
 },
 };
 let el = document.getElementById(scriptId) as HTMLScriptElement | null;
 if (!el) {
 el = document.createElement('script');
 el.id = scriptId;
 el.type = 'application/ld+json';
 document.head.appendChild(el);
 }
 el.textContent = JSON.stringify(normalizeOrganizationIdentities(jsonLd));

 // FAQ schema for evergreen (non-novita) articles with question-like H2 headings.
 // Skip if a static FAQPage JSON-LD already exists (from ogPagesPlugin) to avoid
 // Google's"duplicate FAQPage" rich results error.
 const faqScriptId = 'faq-schema';
 const hasStaticFaqPage = Array.from(
 document.querySelectorAll('script[type="application/ld+json"]:not([data-dynamic-ld])')
 ).some(el => {
 if (el.id === faqScriptId) return false;
 try { return JSON.parse(el.textContent || '')?.['@type'] === 'FAQPage'; } catch { return false; }
 });
 if (!hasStaticFaqPage && EVERGREEN_CATEGORIES.has(article.category)) {
 const bodyTexts = collectArticleBodySegments(article.id, t);
 const faqPairs = extractFaqPairs(bodyTexts.join('\n\n'));
 if (faqPairs.length >= 2) {
 const faqSchema = {
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 mainEntity: faqPairs.slice(0, 10).map(pair => ({
 '@type': 'Question',
 name: pair.question,
 acceptedAnswer: { '@type': 'Answer', text: pair.answer },
 })),
 };
 let faqEl = document.getElementById(faqScriptId) as HTMLScriptElement | null;
 if (!faqEl) {
 faqEl = document.createElement('script');
 faqEl.id = faqScriptId;
 faqEl.type = 'application/ld+json';
 document.head.appendChild(faqEl);
 }
 faqEl.textContent = JSON.stringify(faqSchema);
 } else {
 document.getElementById(faqScriptId)?.remove();
 }
 } else if (!hasStaticFaqPage) {
 document.getElementById(faqScriptId)?.remove();
 }

 return () => {
 const existing = document.getElementById(scriptId);
 if (existing) existing.remove();
 document.getElementById(faqScriptId)?.remove();
 };
 }, [selectedArticle, articles, locale, t, articleAuthorOverride, imageCredit, section, bodyReady]);

 const handleResponsiveImageError = useCallback((imagePath: string) => {
 setImageFallbackMap(prev => (prev[imagePath] ? prev : { ...prev, [imagePath]: true }));
 }, []);

 // Track viewport for mobile-first performance tuning on hub list.
 useEffect(() => {
 let rafId = 0;
 const updateViewport = () => {
 cancelAnimationFrame(rafId);
 rafId = requestAnimationFrame(() => {
 const w = window.innerWidth;
 // Keep initial above-the-fold payload tiny on mobile.
 if (w < 640) setGridRevealCount(4);
 else if (w < 1024) setGridRevealCount(8);
 else setGridRevealCount(9);
 });
 };
 updateViewport();
 window.addEventListener('resize', updateViewport);
 return () => { window.removeEventListener('resize', updateViewport); cancelAnimationFrame(rafId); };
 }, []);

 const filteredArticles = useMemo(() => {
 const sectionArticles = isCantonArticleSection(section)
  ? articles.filter(article => cantonRuntimeIds.has(article.id))
  : articles;
 // An article whose translation is not published yet has no page in this
 // language: leave it out of the list instead of linking a missing page. A
 // slug map that is not loaded or does not know the article proves nothing
 // for a non-Italian list, so it is left out too until the map says so.
 const listSource = sectionArticles.filter(article =>
  isArticleRouteAvailableInLocale(buildArticleLinkRoute(article.id), locale));
 const filtered = selectedCategory === 'all'
 ? [...listSource]
 : listSource.filter(a => a.category === selectedCategory);
 return filtered.sort(compareArticleSourceDates);
 }, [selectedCategory, articles, section, cantonRuntimeIds, buildArticleLinkRoute, locale, blogReady]);

 const totalPages = Math.max(1, Math.ceil(filteredArticles.length / ARTICLES_PER_PAGE));
 const desktopPageArticles = filteredArticles.slice(
 (currentPage - 1) * ARTICLES_PER_PAGE,
 currentPage * ARTICLES_PER_PAGE,
 );
 const mobileArticles = useMemo(() => filteredArticles.slice(0, mobileArticleLimit), [filteredArticles, mobileArticleLimit]);
 const pageArticles = isMobile ? mobileArticles : desktopPageArticles;
 const hasMoreMobileArticles = isMobile && mobileArticleLimit < filteredArticles.length;

 // Preload hero image for LCP optimisation (listing view only)
 const heroImage = !selectedArticle && pageArticles.length > 0 ? pageArticles[0].image : null;
 useEffect(() => {
   if (!heroImage) return;
   const link = document.createElement('link');
   link.rel = 'preload';
   link.as = 'image';
   link.href = heroImage;
   link.fetchPriority = 'high';
   document.head.appendChild(link);
   return () => { document.head.removeChild(link); };
 }, [heroImage]);

 const loadMoreArticles = useCallback(() => {
 setMobileArticleLimit(prev => prev + ARTICLES_PER_PAGE);
 }, []);

 // Infinite scroll sentinel for mobile
 // Re-create observer after each batch so Safari correctly detects re-intersection
 const articleSentinelRef = useRef<HTMLButtonElement>(null);
 useEffect(() => {
 if (!isMobile || !hasMoreMobileArticles) return;
 const el = articleSentinelRef.current;
 if (!el) return;
 const io = new IntersectionObserver(
 ([entry]) => { if (entry.isIntersecting) loadMoreArticles(); },
 { rootMargin: '200px' },
 );
 io.observe(el);
 return () => io.disconnect();
 }, [isMobile, hasMoreMobileArticles, loadMoreArticles, mobileArticleLimit]);

 useEffect(() => {
 if (currentPage > totalPages) setListPage(totalPages);
 }, [currentPage, totalPages, setListPage]);

 useEffect(() => {
 if (typeof window === 'undefined') return;
 sessionStorage.setItem(BLOG_LIST_PAGE_STORAGE_KEY, String(currentPage));
 }, [currentPage]);

 /* Build navigators map for keyword auto-linking — uses NavigationContext */
 const navigators = useMemo<NavigatorMap>(() => {
 const m: NavigatorMap = {};
 for (const action of Object.keys(NAV_ACTION_ROUTES) as NavAction[]) {
 const r = NAV_ACTION_ROUTES[action];
 const sub = r.calcolatoreSubTab || r.confrontiSubTab || r.fiscoSubTab || r.guidaSubTab || r.vitaSubTab || r.statsSubTab;
 m[action] = () => nav.navigateTo(r.activeTab, sub);
 }
 return m;
 }, [nav]);

 /** Build list of contextual CTAs for an article based on keyword density in the body text */
 const getArticleCTAs = (articleId: string): CtaConfig[] => {
 const title = t(`blog.article.${articleId}.title`);
 const excerpt = t(`blog.article.${articleId}.excerpt`);
 // Concatenate all body sections
 const body = collectArticleBodySegments(articleId, t).join(' ');
 // The title and lede set intent. Repeated terms in long bodies carry less
 // weight; absence of intent yields no unrelated calculator/bank fallback.
 const ranked = rankContentDestinations(matchContentLinks, {
   title, excerpt, body, locale: getLocale(),
 }).map(({ id }) => id)
   .filter(action => (navigators[action] && NAV_ACTION_CTA_MAP[action]) || STATIC_CONTENT_CTA_MAP[action])
   .slice(0, 4);

 return ranked.map(action => {
 const cfg = NAV_ACTION_CTA_MAP[action] || STATIC_CONTENT_CTA_MAP[action];
 return {
 icon: cfg.icon,
 titleKey: `${cfg.i18nPrefix}.title`,
 descKey: `${cfg.i18nPrefix}.desc`,
 buttonKey: `${cfg.i18nPrefix}.btn`,
 action: navigators[action],
 href: contentLinkDestinations(getLocale())[action],
 color: cfg.color,
 };
 });
 };

 const handleCategoryChange = (cat: string) => {
 setSelectedCategory(cat);
 setListPage(1);
 setMobileArticleLimit(ARTICLES_PER_PAGE);
 };

 // Reset progressive reveal when user changes page/category.
 useEffect(() => {
 const w = typeof window !== 'undefined' ? window.innerWidth : 375;
 if (w < 640) setGridRevealCount(4);
 else if (w < 1024) setGridRevealCount(8);
 else setGridRevealCount(9);
 }, [currentPage, selectedCategory]);

 // Category stats for the list-view header (must be above early returns to maintain stable hook order)
 const categoryStats = useMemo(() => {
 const counts: Record<string, number> = {};
 const listSource = isCantonArticleSection(section)
  ? articles.filter(article => cantonRuntimeIds.has(article.id))
  : articles;
 for (const a of listSource) counts[a.category] = (counts[a.category] || 0) + 1;
 return counts;
 }, [articles, section, cantonRuntimeIds]);

 // Article detail computed values — MUST be above early returns to maintain stable hook count.
 // React#310: placing useMemo after conditional returns (if !blogReady / if !bodyReady)
 // caused"Rendered more hooks than during the previous render" on article pages.

 // ── Affiliate side-rail helpers (must be above the useMemo that calls getPartnersForCategory) ──
 const CATEGORY_TO_CONTEXTS: Record<Article['category'], ComparatorContext[]> = {
 fiscale: ['exchange', 'banks', 'simulator'],
 pratico: ['transport', 'mobile', 'banks'],
 novita: ['exchange', 'banks', 'jobs'],
 pensione: ['pension', 'banks', 'exchange'],
 };

 const getPartnersForCategory = (category: Article['category'], max = 4): AffiliatePartner[] => {
 const contexts = CATEGORY_TO_CONTEXTS[category];
 const seen = new Set<string>();
 const result: AffiliatePartner[] = [];
 for (const ctx of contexts) {
 for (const p of PARTNERS.filter(p => p.enabled && p.contexts.includes(ctx)).sort((a, b) => b.priority - a.priority)) {
 if (!seen.has(p.id) && result.length < max) { seen.add(p.id); result.push(p); }
 }
 }
 return result;
 };

 // A direct runtime arrival can resolve the URL after this component's own
 // index request has already completed. The resolver records the authoritative
 // metadata before navigation selects the id; consult that record here too so
 // the article is not mistaken for an unavailable one during that race.
 const runtimeSelectedArticle = useMemo(() => {
  if (!selectedArticle) return null;
  const record = runtimeArticleRecords(section).find((entry) => entry.id === selectedArticle);
  return record ? articleFromOverlay(record) : null;
 }, [selectedArticle, section]);
 const selectedArticleObj = selectedArticle
  ? articleById.get(selectedArticle) ?? runtimeSelectedArticle
  : null;
 // Lazy body chunks populate the stable translation store before readiness changes.
 const articleCTAs = useMemo(() => selectedArticle && bodyReady ? getArticleCTAs(selectedArticle) : [], [selectedArticle, bodyReady, navigators, articles, t]);
 const sidePartners = useMemo(() => selectedArticleObj ? getPartnersForCategory(selectedArticleObj.category, 4) : [], [selectedArticleObj?.category]);
 const articleTitleKey = selectedArticle ? `blog.article.${selectedArticle}.title` : '';
 const articleTitleForHandoff = articleTitleKey ? t(articleTitleKey) : '';
 const articleBodyForHandoff = selectedArticle && bodyReady
  ? collectArticleBodySegments(selectedArticle, t)
  : [];
 const retryStateReady = bodyLoadIssue?.handoff === true
  && blogReady
  && !!selectedArticleObj;
 // A missing runtime index record is not enough to replace the shard's
 // article. The static resolver deliberately fails open when it cannot prove
 // that the SPA has both metadata and body; releasing here would turn that
 // correct snapshot into a blank handoff while a concurrent runtime resolver
 // is still populating its record. The retry state remains available for
 // client-side arrivals (where there is no static owner), while a deferred
 // landing keeps its already-rendered HTML until a verified view or an
 // article-specific error state is ready.
 const articleReadyForStaticTakeover = retryStateReady
  || isStaticArticleReadyForTakeover({
   deferUntilReady: deferUntilArticleReady,
   blogReady,
   bodyReady,
   articlePresent: !!selectedArticleObj,
   title: articleTitleForHandoff,
   titleKey: articleTitleKey,
   bodySegmentCount: articleBodyForHandoff.length,
  });

 // Signal after the React loading, retry, or verified article DOM has
 // committed. App.tsx then clears the static-owner key and hides the sibling
 // in the same pre-paint cycle.
 useLayoutEffect(() => {
  if (!articleReadyForStaticTakeover || !articleReadyKey) return;
  onArticleReady?.(articleReadyKey);
 }, [articleReadyForStaticTakeover, articleReadyKey, onArticleReady]);

 useEffect(() => {
  if (!selectedArticle || !bodyReady || typeof document === 'undefined') return;
  const root = document.documentElement;
  const variant = resolveArticleLayoutExposure(root);
  if (!variant) return;
  const emitExposure = () => {
   if (!articleRef.current || !isAnalyticsGranted() || resolveArticleLayoutExposure(root) !== variant) return;
   // Count only the arm that is really on screen.
   if (articleRef.current.hasAttribute('data-ft-layout-live') !== (variant === 'treatment')) return;
   if (!claimArticleLayoutExposure(root, variant, () => window.sessionStorage)) return;
   Analytics.trackExperimentEvent('article_layout_exposure', {
    experiment_id: ARTICLE_LAYOUT_VERSION,
    variant,
   });
  };
  emitExposure();
  return onConsentChange(emitExposure);
 }, [selectedArticle, bodyReady, articleReadyForStaticTakeover]);

 /** Returns imageAlt translation if available, falls back to article title */
 const getImageAlt = (id: string) => {
 const altKey = `blog.article.${id}.imageAlt`;
 const alt = t(altKey);
 return alt !== altKey ? alt : t(`blog.article.${id}.title`);
 };

 const getCategoryColor = (cat: string) => {
 switch (cat) {
 case 'fiscale': return 'bg-accent-subtle text-accent';
 case 'pratico': return 'bg-success-subtle text-success';
 case 'novita': return 'bg-accent-subtle text-accent';
 case 'pensione': return 'bg-warning-subtle text-warning';
 default: return 'bg-surface-raised text-body';
 }
 };

 const handleArticleClick = (articleId: string) => {
 if (isCantonArticleSection(section) && !cantonRuntimeIds.has(articleId)) {
  nav.navigateTo('blog', articleId);
  return;
 }
 if (onSelectArticle) {
 if (!selectedArticle) listArticleClickRef.current = `${section}:${locale}:${articleId}`;
 onSelectArticle(articleId as BlogArticleId);
 }
 };

 const handleBackToList = () => {
 if (onSelectArticle) {
 onSelectArticle(null);
 }
 };

 const getArticleUrl = (articleId: string): string => {
 return `https://frontaliereticino.ch${buildPath(buildArticleLinkRoute(articleId))}`;
 };

 const handleCopyLink = async (articleId: string) => {
 const url = getArticleUrl(articleId);
 try {
 await navigator.clipboard.writeText(url);
 setCopied(true);
 setTimeout(() => setCopied(false), 2000);
 } catch {
 const ta = document.createElement('textarea');
 ta.value = url;
 document.body.appendChild(ta);
 ta.select();
 document.execCommand('copy');
 document.body.removeChild(ta);
 setCopied(true);
 setTimeout(() => setCopied(false), 2000);
 }
 Analytics.trackShare('copy_link', 'blog_article', articleId);
 };

 const handleWhatsAppShare = (articleId: string) => {
 const title = t(`blog.article.${articleId}.title`);
 const url = getArticleUrl(articleId);
 const text = `${title} → ${url}`;
 window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
 Analytics.trackShare('whatsapp', 'blog_article', articleId);
 };

 const handleTwitterShare = (articleId: string) => {
 const title = t(`blog.article.${articleId}.title`);
 const url = getArticleUrl(articleId);
 window.open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(title)}&url=${encodeURIComponent(url)}`, '_blank', 'noopener,noreferrer');
 Analytics.trackShare('twitter', 'blog_article', articleId);
 };

 const handleFacebookShare = (articleId: string) => {
 const url = getArticleUrl(articleId);
 window.open(`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`, '_blank', 'noopener,noreferrer');
 Analytics.trackShare('facebook', 'blog_article', articleId);
 };

 const handleTelegramShare = (articleId: string) => {
 const title = t(`blog.article.${articleId}.title`);
 const url = getArticleUrl(articleId);
 window.open(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(title)}`, '_blank', 'noopener,noreferrer');
 Analytics.trackShare('telegram', 'blog_article', articleId);
 };

 const handleLinkedInShare = (articleId: string) => {
 const url = getArticleUrl(articleId);
 window.open(`https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`, '_blank', 'noopener,noreferrer');
 Analytics.trackShare('linkedin', 'blog_article', articleId);
 };

 const handleEmailShare = (articleId: string) => {
 const title = t(`blog.article.${articleId}.title`);
 const url = getArticleUrl(articleId);
 window.open(`mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(`${title}\n\n${url}`)}`, '_self');
 Analytics.trackShare('email', 'blog_article', articleId);
 };

 const handleNativeShare = async (articleId: string) => {
 const title = t(`blog.article.${articleId}.title`);
 const url = getArticleUrl(articleId);
 try {
 await navigator.share({ title, url });
 Analytics.trackShare('native', 'blog_article', articleId);
 } catch {
 /* user cancelled */
 }
 };

 const toggleBookmark = (articleId: string) => {
 setSavedArticles(prev => {
 const next = new Set(prev);
 if (next.has(articleId)) next.delete(articleId);
 else next.add(articleId);
 try { localStorage.setItem('frontaliere_saved_articles', JSON.stringify([...next])); } catch { /* quota */ }
 return next;
 });
 };

 const handlePrint = () => {
 window.print();
 };

 const handleFeedback = (articleId: string, value: 'useful' | 'not-useful') => {
 setArticleFeedback(prev => {
 const next = { ...prev };
 if (next[articleId] === value) delete next[articleId]; // toggle off
 else next[articleId] = value;
 try { localStorage.setItem('frontaliere_article_feedback', JSON.stringify(next)); } catch { /* quota */ }
 return next;
 });
 };

 const formatDate = (dateStr?: string): string => {
 const sourceDate = articleSourceDate(dateStr);
 if (!sourceDate) return '';
 const d = new Date(sourceDate);
 const localeMap: Record<string, string> = { it: 'it-IT', en: 'en-GB', de: 'de-CH', fr: 'fr-CH' };
 return d.toLocaleDateString(localeMap[locale] ?? 'it-IT', { day: 'numeric', month: 'long', year: 'numeric', ...(sourceDate.length === 10 ? { timeZone: 'UTC' } : {}) });
 };

 const renderArticleResolutionRetry = (message: string) => (
  <div className="max-w-3xl mx-auto min-h-[60vh] p-4 flex items-center justify-center">
   <section className="w-full rounded-xl border border-edge bg-surface p-6 text-center" role="alert" aria-live="assertive">
    <p className="text-primary">{message}</p>
    <button
     type="button"
     className="mt-4 rounded-lg bg-accent-strong px-4 py-2 font-semibold text-on-accent hover:bg-accent-strong-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-strong focus-visible:ring-offset-2"
     onClick={() => {
      setBodyLoadIssueState(null);
      setReadyBody(null);
      setBodyRetry((value) => value + 1);
      setRegistryRetry((value) => value + 1);
     }}
    >
     {ARTICLE_BODY_LOAD_COPY[locale].retry}
    </button>
   </section>
  </div>
 );

 // App.tsx keeps this React shell collapsed while the static article snapshot
 // owns the body. Render the loading state here so the handoff can remain
 // pending without suppressing the accessible loading contract.

 // ── Loading blog translations ──────────────────────
 if (!blogReady) {
 if (selectedArticle) {
  const copy = ARTICLE_BODY_LOAD_COPY[locale];
  if (!selectedArticleObj && (bodyLoadIssue || registryAttemptComplete)) {
   const message = bodyLoadIssue
    ? (bodyLoadIssue.issue === 'missing' ? copy.missing : copy.failed)
    : copy.unavailable;
   return renderArticleResolutionRetry(message);
  }
  return (
   <div className="max-w-3xl mx-auto min-h-[60vh] p-4 space-y-4" role="status" aria-busy="true">
    <span className="sr-only">{copy.loading}</span>
    <div className="rounded-2xl overflow-hidden bg-surface-raised animate-pulse h-48 sm:h-64 md:h-80" />
    <div className="space-y-3">
     <div className="h-6 bg-surface-raised rounded animate-pulse w-3/4" />
     <div className="h-4 bg-surface-raised rounded animate-pulse w-full" />
     <div className="h-4 bg-surface-raised rounded animate-pulse w-5/6" />
     <div className="h-4 bg-surface-raised rounded animate-pulse w-2/3" />
    </div>
   </div>
  );
 }
 return (
 <div className="min-h-[80vh] space-y-6 p-4">
 {/* Skeleton hero card */}
 <div className="rounded-2xl overflow-hidden bg-surface-raised animate-pulse h-64 sm:h-80" />
 {/* Skeleton article grid — matches real layout: 6 cards with image h-40 + content ~120px */}
 <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
 {[1,2,3,4,5,6].map(i => (
 <div key={i} className="rounded-xl bg-surface-raised animate-pulse h-[280px]" />
 ))}
 </div>
 </div>
 );
 }

 // CATEGORY_TO_CONTEXTS + getPartnersForCategory moved above useMemo (line ~1326) to avoid TDZ

 // ── Single Article View ──────────────────────────────
 if (selectedArticle) {
 const article = selectedArticleObj;
 if (!article) {
  const copy = ARTICLE_BODY_LOAD_COPY[locale];
  if (bodyLoadIssue || registryAttemptComplete) {
   const issueMessage = bodyLoadIssue
    ? (bodyLoadIssue.issue === 'missing' ? copy.missing : copy.failed)
    : copy.unavailable;
   return renderArticleResolutionRetry(issueMessage);
  }
  return (
   <div className="max-w-3xl mx-auto min-h-[60vh] p-4 space-y-4" role="status" aria-busy="true">
    <span className="sr-only">{copy.loading}</span>
    <div className="rounded-2xl overflow-hidden bg-surface-raised animate-pulse h-48 sm:h-64 md:h-80" />
    <div className="space-y-3">
     <div className="h-6 bg-surface-raised rounded animate-pulse w-3/4" />
     <div className="h-4 bg-surface-raised rounded animate-pulse w-full" />
     <div className="h-4 bg-surface-raised rounded animate-pulse w-5/6" />
    </div>
   </div>
  );
 }
 const { authorSlug: effectiveAuthorSlug, authorName: effectiveAuthorName } = mergeArticleByline(articleAuthorOverride, article);
 // The disclosure below is the only place on the page that states HOW an
 // article came to exist, so it splits on the article's own provenance:
 // `aiAssisted` when the article declares it, otherwise the registry default
 // (the registry default for a separately sourced contributor). The
 // declaration exists because a registry entry alone cannot answer a
 // per-article provenance question — see services/articleProvenance.ts.
 // An admin byline override changes the displayed attribution, not the fact
 // of how this article was drafted. The static renderer cannot see that CSR
 // override, so provenance must stay anchored to the canonical article record
 // or static and hydrated disclosure will disagree after the override lands.
 const canonicalAuthor = (article.authorSlug ? getAuthorBySlug(article.authorSlug) : undefined) as { uid?: string } | undefined;
 const resolvedAuthor = {
  provenance: resolveArticleProvenance(article, canonicalAuthor),
 };
 const bylineNote = resolveArticleBylineNote(
  locale,
  effectiveAuthorSlug ? getAuthorBySlug(effectiveAuthorSlug) : undefined,
  resolvedAuthor.provenance.aiAssisted,
 );
 // One statement resolver is used by the static article HTML too, so a
 // hydration round-trip cannot change the disclosure on whitespace or locale
 // fallback alone.
 const transparencyStatement = resolveArticleTransparencyStatement(
  locale,
  resolvedAuthor.provenance,
  effectiveAuthorName,
 );
 const transparencyLocale = disclosureLocale(locale);
 const transparencyCopy = ARTICLE_TRANSPARENCY[transparencyLocale];

 // Wait for article body translations to load
 if (!bodyReady) {
 const copy = ARTICLE_BODY_LOAD_COPY[locale];
 if (bodyLoadIssue) {
  return (
   <div className="max-w-3xl mx-auto min-h-[60vh] p-4 flex items-center justify-center">
    <section className="w-full rounded-xl border border-edge bg-surface p-6 text-center" role="alert" aria-live="assertive">
    <p className="text-primary">{bodyLoadIssue.issue === 'missing' ? copy.missing : copy.failed}</p>
     <button
      type="button"
      className="mt-4 rounded-lg bg-accent-strong px-4 py-2 font-semibold text-on-accent hover:bg-accent-strong-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-strong focus-visible:ring-offset-2"
      onClick={() => {
       setBodyLoadIssueState(null);
       setReadyBody(null);
       setBodyRetry((value) => value + 1);
       setRegistryRetry((value) => value + 1);
      }}
     >
      {copy.retry}
     </button>
    </section>
   </div>
  );
 }
 return (
 <div className="max-w-3xl xlc:max-w-none mx-auto min-h-[80vh] p-4 space-y-4" role="status" aria-busy="true">
 <span className="sr-only">{copy.loading}</span>
 <div className="rounded-2xl bg-surface-raised animate-pulse h-48 sm:h-64 md:h-80" />
 <div className="space-y-3">
 <div className="h-6 bg-surface-raised rounded animate-pulse w-3/4" />
 <div className="h-4 bg-surface-raised rounded animate-pulse w-full" />
 <div className="h-4 bg-surface-raised rounded animate-pulse w-5/6" />
 <div className="h-4 bg-surface-raised rounded animate-pulse w-2/3" />
 </div>
 </div>
 );
 }

 const bodySegments = collectArticleBodySegments(article.id, t);
 const layoutTreatment = isArticleLayoutTreatment(typeof document === 'undefined' ? undefined : document.documentElement);
 const hasNativeShare = typeof navigator !== 'undefined' && 'share' in navigator;
 const editorialSummary = layoutTreatment ? extractArticleEditorialSummary(bodySegments) : null;
 const usedHeadingIds = new Set<string>();
 const usedLinkIds = new Set<string>();
 // Reserve existing destinations across the whole article before inserting
 // links in the lead. A later segment must not make us exceed the shared budget.
 const existingDestinations = contentLinkDestinations(getLocale());
 for (const segment of bodySegments) {
   linkContentKeywords(segment, getLocale(), {
     usedIds: usedLinkIds, maxLinks: 0, destinations: existingDestinations,
   });
 }
 const presentSegments = bodySegments;
 const bodyWordCount = countArticleBodyWords(presentSegments);
 const bodyCharCount = countArticleBodyChars(presentSegments);
 // Single quality threshold for all ad formats (FRO-287):
 // The shared word/character floor ensures AdSense policy compliance
 // and avoids thin-content penalties. Articles below this threshold
 // should be enriched via AI expansion (FRO-292) rather than lowering the bar.
 const adEligible = bodyReady && presentSegments.length >= 3 && bodyWordCount >= AD_ELIGIBLE_MIN_WORDS && bodyCharCount >= AD_ELIGIBLE_MIN_CHARS;
 const adEligibleRail = adEligible && (isDesktopXl || isCompactRail);
 const adEligibleInline = adEligible;
 const articleAtfVariant = resolveArticleDetailAtfAdVariant(
  import.meta.env.VITE_ARTICLE_DETAIL_ATF_AD_TEST_VARIANT,
 );
 const articleAtfTreatment = articleAtfVariant === ARTICLE_DETAIL_ATF_TREATMENT_VARIANT;
 // Direct SSG article loads carry either the paid treatment slot or the
 // blocker-only control marker outside #root. Keep hydration single-source;
 // SPA navigations render the corresponding slot inside React.
 const staticArticleAtfHandoff = deferUntilArticleReady
  && typeof document !== 'undefined'
  && Boolean(document.querySelector('main.seo-static-content [data-ft-article-atf-slot="true"]'));
 // Number of stacked side-rail ad panels, scaled to body length so the chain
 // fills (but doesn't overcrowd) the gutter: ~1 panel per 700 words, 1–4.
 const railAdCount = Math.min(4, Math.max(1, Math.round(bodyWordCount / 700)));

 // Slot config lookup table (positions 1..5 → AD_SLOTS entries). Cycled by the
 // per-paragraph and inter-segment ad renderers — Google AdSense allows the
 // same ad-unit to be rendered multiple times on the same page. The rotation
 // STARTS at a per-article offset (`inlineSlotIndex`, issue #7747): with the
 // longform cap at 3 a rotation starting at 0 could only ever reach positions
 // 0,1,2, leaving `_4`/`_5` at zero impressions corpus-wide.
 const articleInlineSlotByPosition = [
  AD_SLOTS.ARTICLE_INLINE_MOBILE,
  AD_SLOTS.ARTICLE_INLINE_MOBILE_2,
  AD_SLOTS.ARTICLE_INLINE_MOBILE_3,
  AD_SLOTS.ARTICLE_INLINE_MOBILE_4,
  AD_SLOTS.ARTICLE_INLINE_MOBILE_5,
 ] as const;
 // Ad density per article FORMAT, not one profile for the whole corpus
 // (issue #7336). The standard profile is the conservative one of 2026-05-19,
 // byte-identical in effect to what every article got before: cap 8 + 200-word
 // gap inside renderFormattedContent, ~4 ads on a 1500w article and ~7-8 on a
 // 3000w one, under the Better Ads ≈30% guideline. A longform body (≥7 `## `
 // sections) instead gets the reduced profile of
 // `docs/ads-placement-longform.md` §3 — 3 in-content ads spread by a wider
 // gap, plus the ARTICLE_END_MULTIPLEX closing unit rendered below. That gap is
 // resolved from THIS body (#7746): the word credit restarts on every segment,
 // so a longform whose segments are shorter than the full gap pays a reduced
 // one instead of dropping below 2 in-content ads.
 const adDensity: ArticleAdDensityProfile = resolveArticleAdDensity(presentSegments);
 const ARTICLE_INLINE_AD_CAP = adDensity.inlineCap;
 // Mutable counter for the per-paragraph ad renderer; reset on every render
 // pass so React keys stay stable across re-renders of the same article.
 let inlineAdCounter = 0;
 const makeInlineAd = (keyPrefix: string): ReactElement | null => {
  if (!adEligibleInline) return null;
  if (inlineAdCounter >= ARTICLE_INLINE_AD_CAP) return null;
  const pos = inlineSlotIndex(article.id, inlineAdCounter, articleInlineSlotByPosition.length);
  const slotConfig = articleInlineSlotByPosition[pos];
  const n = inlineAdCounter;
  inlineAdCounter += 1;
  if (!slotConfig || isPlaceholderAdSlot(slotConfig.slot)) return null;
  return (
   <Suspense
    key={`${keyPrefix}-ad-${n}`}
    fallback={<div style={{ ['--ad-mh']: `${slotConfig.placeholderMinHeight}px` } as CSSProperties} className="my-4 min-h-[var(--ad-mh)] [contain:content]" />}
   >
    <AdSenseBanner
     adSlot={slotConfig.slot}
     adFormat={slotConfig.format}
     adLayout={'layout' in slotConfig ? slotConfig.layout : undefined}
     fullWidthResponsive={false}
     enabled={adEligibleInline}
     className="my-4"
    />
   </Suspense>
  );
 };

 // Keep the renderer's original block order for headings, links, and ad
 // scheduling. Only the completed summary nodes go to the article header.
 const summaryBlocks: ReactElement[] = [];
 const visualLevels = editorialSummary && bodyReady && readyBody?.source === 'legacy'
  ? recoveredArticleSummaryLevels({ section, locale, id: article.id, path: readyBody.path },
     editorialSummary.segmentIndex, presentSegments[editorialSummary.segmentIndex])
  : undefined;
 const renderedSegments = presentSegments.map((segment, index) => renderFormattedContent(
  segment, navigators, makeInlineAd, adDensity.minWordGap, undefined, usedHeadingIds, usedLinkIds,
  editorialSummary?.segmentIndex === index ? { ...editorialSummary, blocks: summaryBlocks, visualLevels } : undefined,
 ));

 // TOC headings extracted from article body
 const tocHeadings = extractHeadings(bodySegments);
 const showToc = tocHeadings.length >= 3;

 const handleTocClick = (headingId: string) => {
 const el = document.getElementById(headingId);
 if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
 setTocOpen(false);
 };

 /** Compact vertical card for desktop side rails */
 const SideRailCard: FC<{ partner: AffiliatePartner; idx: number }> = ({ partner, idx }) => {
 const attribution = { surface: 'web', position: `article-rail-${article.category}-${idx + 1}`, campaign: 'g4-contextual', variant: 'control' } as const;
 const href = buildAffiliateLinkHref(partner, attribution);
 const handleAffClick = () => {
 Analytics.trackExternalLink(href, `affiliate_${partner.id}`);
 };
 return (
 <AffiliateLink
 partnerId={partner.id} context={`blog_${article.category}`} attribution={attribution}
 href={href}
 target="_blank"
 onClick={handleAffClick}
 className="group block p-3 bg-surface/70 rounded-xl border border-edge/60 hover:border-edge hover:shadow-sm transition-[color,border-color,box-shadow] text-center"
 >
 <span className="text-xl block mb-1">{partner.emoji}</span>
 <span className="text-xs font-semibold text-body block leading-tight">{partner.name}</span>
 {partner.badgeKey && (
 <span className={`mt-1 inline-block text-xs font-bold px-1.5 py-0.5 rounded-full bg-gradient-to-r ${partner.color} text-on-accent`}>
 {t(partner.badgeKey)}
 </span>
 )}
 <p className="text-sm text-muted mt-1 leading-snug">{t(partner.taglineKey)}</p>
 <span className="mt-1.5 inline-flex items-center gap-0.5 text-xs font-medium text-link group-hover:underline">
 {t('affiliate.cta')} <ExternalLink size={9} />
 </span>
 </AffiliateLink>
 );
 };


 return (
 <div className="max-w-3xl xlc:max-w-none mx-auto" data-ft-article-reading="true">
 <Suspense fallback={null}>
 <PreferredSourcePopup key={article.id} articleId={article.id} />
 </Suspense>

 {/* Reading progress bar */}
 <div
 className="fixed top-0 left-0 z-50 h-[3px] w-full bg-gradient-to-r from-accent-strong via-accent-strong to-accent-strong-hover transition-transform duration-150 ease-out origin-left [transform:var(--sx)]"
 style={{ ['--sx']: `scaleX(${readingProgress / 100})` } as CSSProperties}
 role="progressbar"
 aria-valuenow={Math.round(readingProgress)}
 aria-valuemin={0}
 aria-valuemax={100}
 aria-label={t('blog.toc.readingProgress')}
 />

 {/* Back button — prominent */}
 <button
 onClick={handleBackToList}
 className="mb-6 inline-flex items-center gap-2 px-4 py-2 min-h-[44px] bg-surface border border-edge rounded-xl text-sm font-semibold text-body hover:bg-surface-raised transition-colors shadow-sm"
 aria-label={t('blog.backToList')}
 >
 <ArrowLeft size={16} />
 {t('blog.backToList')}
 </button>

 {/* 3-column grid: left rail | article | right rail. The article adds a
     compact 160px rail tier at 1200–1279px, keeps the existing 180px tier at
     1280–1399px, and widens to 300px at ≥1400px (`xlw`). Every ad tier uses
     creatives that fit its column, so the reading measure never pays for a
     300px creative inside a compact gutter. The gutters never collapse on an
     unfilled rail (unlike the job pages' `useRailGridCollapse`): they also
     carry the partner cards, TOC and resources, so a 0px track pushed that
     content underneath the article and reflowed the reading column mid-read. */}
 <div className={BLOG_ARTICLE_RAIL_GRID_CLASS_X}>

 {/* ── Left Rail (desktop only) ── */}
 <aside className={BLOG_ARTICLE_RAIL_ASIDE_CLASS_X}>
 {/* The compact/wide ad chain owns the sticky behavior; keeping the supporting
     cards in normal flow prevents them from overlapping the paying creative. */}
 <div className="space-y-3 xlc:static xlw:flex-none">
 <p className="text-xs font-medium text-muted uppercase tracking-wider">
 {t('affiliate.sectionTitle')}
 </p>
 {sidePartners.slice(0, 2).map((p, i) => <SideRailCard key={p.id} partner={p} idx={i} />)}
 </div>
 {/* Full-length half-page rail-ad chain — compact 160px creatives from
     1200px, then the existing 300px tier from 1400px. */}
 <Suspense fallback={null}><ArticleRailAdStack side="left" enabled={adEligibleRail} count={railAdCount} compact={isCompactRail} /></Suspense>
 </aside>

 <article ref={articleRef} className="bg-surface rounded-2xl border border-edge overflow-hidden shadow-lg" data-ft-layout-live={layoutTreatment || undefined}>
 {layoutTreatment && (
  <>
   <style>{ARTICLE_LAYOUT_STYLE}</style>
   <div data-ft-layout-header>
    <h1>{t(`blog.article.${article.id}.title`)}</h1>
    {summaryBlocks.length > 0 && <div data-ft-layout-summary><div className="space-y-5">{summaryBlocks}</div></div>}
   </div>
  </>
 )}
 {/* Hero image */}
 <div className="relative overflow-hidden aspect-[2/1] [contain:layout]">
 {(() => {
 const responsive = imageFallbackMap[article.image] ? null : getResponsiveImageSet(article.image);
 return (
 <img
 src={article.image}
 srcSet={responsive ? `${responsive.thumbWebp} 480w, ${article.image} 1200w` : undefined}
 sizes="(max-width: 768px) 100vw, 800px"
 alt={getImageAlt(article.id)}
 width={800}
 height={400}
 className="w-full h-full object-cover"
 loading="eager"
 fetchPriority="high"
 onError={() => handleResponsiveImageError(article.image)}
 />
 );
 })()}
 <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-black/20 to-transparent" />
 <div className="absolute bottom-4 left-4 right-4">
 <div className="flex items-center gap-2 mb-2">
 <span className={`px-3 py-1 rounded-full text-xs font-bold ${getCategoryColor(article.category)}`}>
 {t(`blog.category.${article.category}`)}
 </span>
 <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
 article.category === 'novita'
 ? 'bg-warning-strong/80 text-on-accent'
 : 'bg-on-accent/25 text-on-accent'
 }`}>
 {article.category === 'novita'
 ? t('blog.contentType.news')
 : t('blog.contentType.guide')}
 </span>
 </div>
 {!layoutTreatment && (
  <h1 className="text-xl sm:text-2xl md:text-3xl font-bold font-display text-on-accent leading-tight">
   {t(`blog.article.${article.id}.title`)}
  </h1>
 )}
 </div>
 </div>

 {/* Meta bar */}
 <div className="flex flex-wrap items-center gap-3 px-4 sm:px-6 py-3 bg-surface-alt/50 border-b border-edge text-sm text-subtle">
 {effectiveAuthorSlug && effectiveAuthorName ? (
 <a
 href={`/autori/${effectiveAuthorSlug}/`}
 rel="author"
 className="flex items-center gap-1 font-medium text-accent hover:underline"
 >
 <PenLine size={14} />
 {t('blog.bylinePrefix')} {effectiveAuthorName}
 </a>
 ) : (
 <span className="flex items-center gap-1 font-medium text-accent">
 <PenLine size={14} />
 {t('blog.byline')}
 </span>
 )}
 {bylineNote && <span className="text-xs text-muted">({bylineNote})</span>}
 {articleSourceDate(article.date) && (<>
 <span className="text-edge">|</span>
 <span className="flex items-center gap-1">
 <Calendar size={14} />
 <time dateTime={articleSourceDate(article.date)} itemProp="datePublished">
 {t('blog.publishedOn')} {formatDate(article.date)}
 </time>
 </span>
 </>)}
 {articleSourceDate(article.updatedAt) && articleSourceDate(article.updatedAt) !== articleSourceDate(article.date) && (
 <span className="flex items-center gap-1 text-success">
 <RefreshCw size={12} />
 <time dateTime={articleSourceDate(article.updatedAt)} itemProp="dateModified">
 {t('blog.updatedOn')} {formatDate(article.updatedAt ?? '')}
 </time>
 </span>
 )}
 <span className="flex items-center gap-1">
 <Clock size={14} />
 {estimateReadingMinutes(article.id, t)} min
 </span>
 <div className="ml-auto flex items-center gap-1.5 flex-wrap">
 {!layoutTreatment && <>
 {/* Copy link */}
 <button
 onClick={() => handleCopyLink(article.id)}
 className="inline-flex items-center gap-1 px-3 py-1 min-h-[44px] rounded-lg bg-surface-raised hover:bg-surface-raised text-xs font-medium transition-colors"
 aria-label={t('blog.copyLink')}
 >
 {copied ? <Check size={12} className="text-success" /> : <Copy size={12} />}
 {copied ? t('blog.copied') : t('blog.copyLink')}
 </button>
 {/* WhatsApp */}
 <button
 onClick={() => handleWhatsAppShare(article.id)}
 className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-brand-whatsapp/10 hover:bg-brand-whatsapp/20 text-brand-whatsapp transition-colors"
 aria-label={t('blog.shareWhatsApp')}
 title={t('blog.shareWhatsApp')}
 >
 <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
 </button>
 {/* Twitter/X */}
 <button
 onClick={() => handleTwitterShare(article.id)}
 className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-surface-raised hover:bg-surface-raised text-body transition-colors"
 aria-label={t('blog.shareTwitter')}
 title={t('blog.shareTwitter')}
 >
 <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>
 </button>
 {/* Facebook */}
 <button
 onClick={() => handleFacebookShare(article.id)}
 className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-brand-facebook/10 hover:bg-brand-facebook/20 text-brand-facebook transition-colors"
 aria-label={t('blog.shareFacebook')}
 title={t('blog.shareFacebook')}
 >
 <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>
 </button>
 {/* Telegram */}
 <button
 onClick={() => handleTelegramShare(article.id)}
 className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-brand-telegram/10 hover:bg-brand-telegram/20 text-brand-telegram transition-colors"
 aria-label={t('blog.shareTelegram')}
 title={t('blog.shareTelegram')}
 >
 <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M11.944 0A12 12 0 000 12a12 12 0 0012 12 12 12 0 0012-12A12 12 0 0012 0a12 12 0 00-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 01.171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.479.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/></svg>
 </button>
 {/* LinkedIn */}
 <button
 onClick={() => handleLinkedInShare(article.id)}
 className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-brand-linkedin/10 hover:bg-brand-linkedin/20 text-brand-linkedin transition-colors"
 aria-label={t('blog.shareLinkedIn')}
 title={t('blog.shareLinkedIn')}
 >
 <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>
 </button>
 {/* Email */}
 <button
 onClick={() => handleEmailShare(article.id)}
 className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-surface-raised hover:bg-surface-raised text-body transition-colors"
 aria-label={t('blog.shareEmail')}
 title={t('blog.shareEmail')}
 >
 <Mail size={14} />
 </button>
 {/* Native share (mobile) */}
 {typeof navigator !== 'undefined' && 'share' in navigator && (
 <button
 onClick={() => handleNativeShare(article.id)}
 className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-accent-subtle hover:bg-accent-subtle/50 text-accent transition-colors"
 aria-label={t('blog.shareNative')}
 title={t('blog.shareNative')}
 >
 <Share2 size={14} />
 </button>
 )}
 <span className="text-edge">|</span>
 </>}
 {/* Bookmark */}
 <button
 onClick={() => toggleBookmark(article.id)}
 className={`inline-flex items-center justify-center w-11 h-11 rounded-lg transition-colors ${
 savedArticles.has(article.id)
 ? 'bg-warning-subtle text-warning'
 : 'bg-surface-raised hover:bg-surface-raised text-body'
 }`}
 aria-label={savedArticles.has(article.id) ? t('blog.bookmarkRemove') : t('blog.bookmarkAdd')}
 title={savedArticles.has(article.id) ? t('blog.bookmarkRemove') : t('blog.bookmarkAdd')}
 >
 <BookmarkIcon size={14} fill={savedArticles.has(article.id) ? 'currentColor' : 'none'} />
 </button>
 {/* Print */}
 <button
 onClick={handlePrint}
 className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-surface-raised hover:bg-surface-raised text-body transition-colors print:hidden"
 aria-label={t('blog.print')}
 title={t('blog.print')}
 >
 <Printer size={14} />
 </button>
 </div>
 </div>

 {/* Contextual banner for news articles */}
 {article.category === 'novita' && (
 <div className="mx-4 sm:mx-6 mt-4 px-4 py-3 rounded-xl bg-warning-subtle border border-warning-border/40 flex items-start gap-3">
 <Newspaper size={18} className="text-warning mt-0.5 shrink-0" />
 <div>
 <p className="text-sm font-semibold text-warning">{t('blog.newsBanner.title')}</p>
 <p className="text-sm text-warning mt-0.5">{t('blog.newsBanner.desc')}</p>
 </div>
 </div>
 )}

 {/* Article body */}
 <div className="px-4 sm:px-6 py-6 space-y-5" data-ft-article-body="true">
 <Callout status="accent" variant="plain">
 <p className="text-lg text-subtle italic">
 {normalizeArticleExcerptPlain(t(`blog.article.${article.id}.excerpt`))}
 </p>
 </Callout>

 {articleAtfTreatment && !staticArticleAtfHandoff && adEligibleInline && (
 <div
  className="ft-article-atf-ad"
  role="region"
  data-ft-article-atf-slot="true"
  data-ad-experiment={ARTICLE_DETAIL_ATF_EXPERIMENT_ID}
  data-ad-variant={articleAtfVariant}
  aria-label="Pubblicità"
 >
  <Suspense
   fallback={<div style={{ ['--ad-mh']: `${AD_SLOTS.ARTICLE_INLINE_MOBILE.placeholderMinHeight}px` } as CSSProperties} className="my-4 min-h-[var(--ad-mh)] [contain:content]" />}
  >
   <AdSenseBanner
    adSlot={AD_SLOTS.ARTICLE_INLINE_MOBILE.slot}
    adFormat={AD_SLOTS.ARTICLE_INLINE_MOBILE.format}
    adLayout={AD_SLOTS.ARTICLE_INLINE_MOBILE.layout}
    fullWidthResponsive={false}
    placement="article-atf"
    experimentId={ARTICLE_DETAIL_ATF_EXPERIMENT_ID}
    experimentVariant={articleAtfVariant}
    enabled={adEligibleInline}
    className="my-4"
   />
  </Suspense>
 </div>
 )}

 {!articleAtfTreatment && !staticArticleAtfHandoff && adEligibleInline && (
 <div
  className="ft-article-atf-ad"
  data-ft-article-atf-slot="true"
  data-ad-experiment={ARTICLE_DETAIL_ATF_EXPERIMENT_ID}
  data-ad-variant={articleAtfVariant}
  data-house="article-atf"
  data-ft-house-blocker-only="true"
  data-ft-house-height={AD_SLOTS.ARTICLE_INLINE_MOBILE.placeholderMinHeight}
 >
  <div data-ft-house-google="" />
 </div>
 )}

 {/* Mobile TOC — collapsible (hidden on xl where it shows in right rail) */}
 {showToc && (
 <div className="xl:hidden rounded-xl border border-edge bg-surface-alt/80 overflow-hidden">
 <button
 onClick={() => setTocOpen(prev => !prev)}
 className="w-full flex items-center justify-between px-4 py-3 text-sm font-semibold text-body"
 aria-expanded={tocOpen}
 aria-controls="mobile-toc"
 >
 <span className="flex items-center gap-2">
 <List size={16} className="text-accent" />
 {t('blog.toc.title')} ({tocHeadings.length} {t('blog.toc.sections')})
 </span>
 <ChevronDown size={16} className={`text-muted transition-transform duration-200 ${tocOpen ? 'rotate-180' : ''}`} />
 </button>
 {tocOpen && (
 <nav id="mobile-toc" className="px-4 pb-3 space-y-0.5" aria-label={t('blog.toc.title')}>
 {tocHeadings.map(h => (
 <button
 key={h.id}
 onClick={() => handleTocClick(h.id)}
 className={`block w-full text-left text-sm py-2.5 transition-colors rounded-md px-2 ${
 h.level === 3 ? 'pl-5 text-muted' : 'text-subtle font-medium'
 } hover:text-accent hover:bg-accent-subtle`}
 >
 {h.text}
 </button>
 ))}
 </nav>
 )}
 </div>
 )}

 <div className="space-y-4">
 {renderedSegments.map((segment, idx) => {
  const fuelPriceVariant = fuelPriceVariantForArticle(article.id);
  return (
 <Fragment key={idx}>
 {/* Interstitials after body1 (index 0) — all viewports */}
 {idx === 1 && (
 <>
 {/* Live fuel price table — only for fuel-price articles */}
 {fuelPriceVariant && (
 <Suspense fallback={<div data-testid="inline-fuel-price-table-fallback" className="mt-6 h-24" />}>
 <InlineFuelPriceTable variant={fuelPriceVariant} maxRows={10} />
 </Suspense>
 )}

 {/* Live border-wait ranking chart — only for the ranking digest article */}
 {BORDER_WAIT_RANKING_ARTICLE_IDS.has(article.id) && (
 <Suspense fallback={<div data-testid="inline-border-wait-ranking-fallback" className="mt-6 h-24" />}>
 <InlineBorderWaitRanking />
 </Suspense>
 )}

 </>
 )}

 {/* Interstitials after body2 (index 1) */}
 {idx === 2 && (
 <>
 {/* Inline job teaser — shows 1-2 relevant jobs mid-article */}
 {relatedJobs.length > 0 && (
 <div className="my-4 p-4 bg-gradient-to-r from-info-subtle to-accent-subtle border border-info-border rounded-xl">
 <div className="flex items-center justify-between mb-3">
 <p className="text-sm font-bold text-info flex items-center gap-1.5">
 <Briefcase size={15} className="text-info" />
 {t('blog.inlineJobs.title', getCantonI18nParams())}
 </p>
 <a
 href={buildPath({ activeTab: 'job-board' })}
 onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); nav.navigateTo('job-board'); Analytics.trackUIInteraction('blog_inline_jobs', 'link', 'click', 'view_all'); }}
 className="text-xs text-info hover:underline font-medium"
 >
 {t('blog.relatedJobs.viewAll')} →
 </a>
 </div>
 <div className="space-y-2">
 {relatedJobs.slice(0, 2).map(job => {
 const jobSlug = activeJobPersistedSlugForLocale(job, locale) || job.id;
 const logo = jobLogoUrl(job);
 return (
 <div key={job.id} className="relative">
 <a
 href={buildPath({ activeTab: 'job-board', jobBoardCanton: resolveJobCanton(job), jobSlug })}
 onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); nav.navigateTo('job-board', jobSlug, resolveJobCanton(job)); Analytics.trackUIInteraction('blog_inline_jobs', 'card', 'click', job.id); }}
 className="flex items-center gap-3 p-2.5 pr-12 bg-surface/70 rounded-lg hover:bg-surface/50 transition-colors group"
 >
 <div className="w-8 h-8 rounded-lg bg-accent-subtle flex items-center justify-center shrink-0 overflow-hidden">
 {logo ? <img src={logo} alt={`Logo ${job.company}`} width={24} height={24} className="w-6 h-6 object-contain" loading="lazy" onError={handleBlogLogoError} /> : <Building2 size={14} className="text-accent" />}
 </div>
 <div className="min-w-0 flex-1">
 <p className="text-sm font-semibold text-body truncate group-hover:text-accent transition-colors">
 {localizedJobDisplayTitle(job, locale)}
 </p>
 <p className="text-sm text-muted truncate">
 {job.company} · {job.location}
 </p>
 </div>
 <ChevronRight size={14} className="text-muted shrink-0" />
 </a>
 <JobSaveButton job={toSaveableJob(job)} surface="card_article" />
 </div>
 );
 })}
 </div>
 </div>
 )}

 {/* Inline lead magnet CTA — contextual variant based on article category */}
 <Suspense fallback={null}>
 <LeadMagnetCTA
 variant={
 article.category === 'fiscale' ? 'tax_checklist'
 : article.category === 'pensione' ? 'pension'
 : article.category === 'pratico' ? 'relocation'
 : 'generic'
 }
 compact
 />
 </Suspense>
 </>
 )}

 {segment}

 {fuelPriceVariant && shouldShowFuelTableAfterSingleSegment(presentSegments.length, idx) && (
 <Suspense fallback={<div data-testid="inline-fuel-price-table-fallback" className="mt-6 h-24" />}>
 <InlineFuelPriceTable variant={fuelPriceVariant} maxRows={10} />
 </Suspense>
 )}
 </Fragment>
  );
 })}
 </div>

 {/* Visible FAQ section */}
 {(() => {
 const faqKey = `blog.article.${article.id}.faq`;
 const faqRaw = t(faqKey);
 if (faqRaw === faqKey) return null;
 try {
 const faqPairs = JSON.parse(faqRaw);
 if (!Array.isArray(faqPairs) || faqPairs.length < 2) return null;
 const validPairs = faqPairs.filter((p: { q?: string; a?: string }) => p.q && p.a && p.q.length > 5 && p.a.length > 10).slice(0, 8);
 if (validPairs.length < 2) return null;
 return (
 <div className="mt-8 border border-warning-border/40 bg-warning-subtle/50 rounded-xl overflow-hidden">
 <button
 onClick={() => {
 const el = document.getElementById('article-faq-content');
 if (el) el.classList.toggle('hidden');
 const btn = document.getElementById('article-faq-toggle');
 if (btn) btn.classList.toggle('rotate-180');
 }}
 className="w-full flex items-center justify-between p-4 sm:p-5 text-left"
 aria-expanded="false"
 aria-controls="article-faq-content"
 >
 <span className="flex items-center gap-2 text-base font-bold text-warning">
 <HelpCircle size={20} className="text-warning" />
 {locale === 'en' ? 'Frequently Asked Questions' : locale === 'de' ? 'Häufig gestellte Fragen' : locale === 'fr' ? 'Questions fréquentes' : 'Domande frequenti'}
 </span>
 <ChevronDown id="article-faq-toggle" size={18} className="text-warning transition-transform duration-200" />
 </button>
 <div id="article-faq-content" className="hidden px-4 sm:px-5 pb-4 sm:pb-5 space-y-3">
 {validPairs.map((pair: { q: string; a: string }, i: number) => (
 <div key={i} className="border-t border-warning-border pt-3">
 <p className="font-semibold text-sm text-strong">{pair.q}</p>
 <p className="text-sm text-subtle mt-1 leading-relaxed">{pair.a}</p>
 </div>
 ))}
 </div>
 </div>
 );
 } catch { return null; }
 })()}

 {/* Cover credit (P14): the Wikimedia Commons photo's title, author and
     licence, at the end of the article like on the static page. Below the
     fold, after every in-article ad; no ad slot moves. */}
 {bodyReady && imageCredit && <ImageCreditLine record={imageCredit} locale={locale} />}

 {/* Contextual CTA widgets */}
 {articleCTAs.length > 0 && (
 <div className={`${articleCTAs.length > 1 ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : ''} mt-8`}>
 {articleCTAs.map((cta, idx) => {
 const Icon = cta.icon;
 return (
 <div key={idx} className={`${CTA_COLORS[cta.color]} border rounded-xl p-5`}>
 <div className="flex items-start gap-3">
 <Icon size={24} className={`${CTA_ICON_COLORS[cta.color]} shrink-0 mt-0.5`} />
 <div className="flex-1 min-w-0">
 <p className={`font-semibold ${CTA_TEXT_COLORS[cta.color].title}`}>
 {t(cta.titleKey, getCantonI18nParams())}
 </p>
 <p className={`text-sm ${CTA_TEXT_COLORS[cta.color].desc} mt-1`}>
 {t(cta.descKey, getCantonI18nParams())}
 </p>
 <a
 href={cta.href}
 onClick={(e) => { if (cta.action) { e.preventDefault(); cta.action(); } }}
 className={`mt-3 px-4 py-2 min-h-[44px] ${CTA_BTN_COLORS[cta.color]} text-on-accent rounded-xl text-sm font-semibold inline-flex items-center gap-1 transition-colors`}
 >
 {t(cta.buttonKey)} <ArrowRight size={14} />
 </a>
 </div>
 </div>
 </div>
 );
 })}
 </div>
 )}

 {/* Article feedback — utile / non utile */}
 <div className="mt-8 flex flex-col items-center gap-2 py-4 border-t border-edge">
 <p className="text-sm font-medium text-body">{t('blog.feedback.question')}</p>
 <div className="flex items-center gap-3">
 <button
 onClick={() => handleFeedback(article.id, 'useful')}
 className={`inline-flex items-center gap-1.5 px-4 py-2 min-h-[44px] rounded-lg text-sm font-medium transition-colors ${
 articleFeedback[article.id] === 'useful'
 ? 'bg-success-subtle text-success ring-1 ring-success-border'
 : 'bg-surface-raised text-subtle hover:bg-success-subtle'
 }`}
 aria-label={t('blog.feedback.useful')}
 >
 <ThumbsUp size={16} /> {t('blog.feedback.useful')}
 </button>
 <button
 onClick={() => handleFeedback(article.id, 'not-useful')}
 className={`inline-flex items-center gap-1.5 px-4 py-2 min-h-[44px] rounded-lg text-sm font-medium transition-colors ${
 articleFeedback[article.id] === 'not-useful'
 ? 'bg-danger-subtle text-danger ring-1 ring-danger-border'
 : 'bg-surface-raised text-subtle hover:bg-danger-subtle'
 }`} aria-label={t('blog.feedback.notUseful')} > <ThumbsDown size={16} /> {t('blog.feedback.notUseful')} </button> </div> {articleFeedback[article.id] && ( <p className="text-sm text-muted mt-1">{t('blog.feedback.thanks')}</p> )} </div> {/* Author bio for E-E-A-T (A2: dynamic byline → /autori/{slug}/) */} <div className="mt-8 p-4 bg-surface-alt rounded-xl border border-edge"> <div className="flex items-center gap-3"> <div className="w-12 h-12 rounded-full bg-accent-subtle flex items-center justify-center"> <User size={24} className="text-link" /> </div> <div> {effectiveAuthorSlug && effectiveAuthorName ? ( <a href={`/autori/${effectiveAuthorSlug}/`} rel="author" className="font-bold text-heading hover:text-link hover:underline"> {effectiveAuthorName} </a> ) : ( <p className="font-bold text-heading">{t('blog.byline')}</p> )} <p className="text-sm text-subtle">{t('blog.authorBio')}</p> </div> </div> </div> {/* Consulting CTA at end of fiscal articles (issue #4487) — discreet, benefit-first */}
 {article.category === 'fiscale' && (
 <Suspense fallback={null}>
 <ConsultingCTA placement="fisco-article" />
 </Suspense>
 )}

 {/* Google Preferred Sources — fase 4 della issue 5004. A differenza di
   * ConsultingCTA non e' gateata per categoria: la selezione come fonte
   * preferita vale per il dominio intero, quindi ogni articolo e' un punto
   * di contatto legittimo. */}
 <Suspense fallback={null}>
 <PreferredSourceCTA variant="card" />
 </Suspense>

 {/* Discuss in forum CTA */} <div className="mt-6 p-4 bg-accent-subtle rounded-xl border border-accent-border/40 flex items-center gap-3"> <MessageSquareMore size={20} className="text-accent shrink-0" /> <div className="flex-1"> <p className="text-sm font-semibold text-accent">{t('blog.discussInForum')}</p> <p className="text-sm text-accent mt-0.5">{t('blog.discussInForumDesc')}</p> </div> <a href={buildPath({ activeTab: 'forum' })} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); nav.navigateTo('forum'); }} className="shrink-0 px-4 py-2 min-h-[44px] inline-flex items-center bg-accent hover:bg-accent-hover text-on-accent text-sm font-medium rounded-lg transition-colors" > {t('blog.goToForum')} → </a> </div> {/* Prev/Next article navigation */} {(() => { const currentIdx = articles.findIndex(a => a.id === article.id); const prevArticle = currentIdx < articles.length - 1 ? articles[currentIdx + 1] : null; const nextArticle = currentIdx > 0 ? articles[currentIdx - 1] : null; if (!prevArticle && !nextArticle) return null; return ( <div className="border-t border-edge pt-6 mt-8 grid grid-cols-1 sm:grid-cols-2 gap-3"> {prevArticle ? ( <a href={buildPath(buildArticleLinkRoute(prevArticle.id))} onClick={(e) => { e.preventDefault(); handleArticleClick(prevArticle.id); }} className="flex items-center gap-3 p-4 bg-surface-alt/50 rounded-xl hover:bg-surface-raised/50 transition-colors group" > <ChevronLeft size={20} className="text-subtle group-hover:text-accent shrink-0 transition-colors" /> <div className="min-w-0"> <p className="text-sm text-muted mb-1">{t('blog.prevArticle')}</p> <p className="text-sm font-semibold text-body line-clamp-2">{t(`blog.article.${prevArticle.id}.title`)}</p>
 </div>
 </a>
 ) : <div />}
 {nextArticle ? (
 <a
 href={buildPath(buildArticleLinkRoute(nextArticle.id))}
 onClick={(e) => { e.preventDefault(); handleArticleClick(nextArticle.id); }}
 className="flex items-center gap-3 p-4 bg-surface-alt/50 rounded-xl hover:bg-surface-raised/50 transition-colors text-right group"
 >
 <div className="min-w-0 flex-1">
 <p className="text-sm text-muted mb-1">{t('blog.nextArticle')}</p>
 <p className="text-sm font-semibold font-display text-body line-clamp-2">{t(`blog.article.${nextArticle.id}.title`)}</p> </div> <ChevronRight size={20} className="text-subtle group-hover:text-accent shrink-0 transition-colors" /> </a> ) : <div />} </div> ); })()} {/* Related articles — FRO-301: moved above ads/trending for engagement */} <div className="border-t border-edge pt-6 mt-8"> <h3 className="text-lg font-bold font-display text-heading mb-4">{t('blog.relatedArticles')}</h3> <div className="grid grid-cols-1 sm:grid-cols-3 gap-3"> {getRelatedArticles(article.id, articles, 3).map(related => ( <a key={related.id} href={buildPath(buildArticleLinkRoute(related.id as BlogArticleId))} onClick={(e) => { e.preventDefault(); handleArticleClick(related.id as BlogArticleId); }} className="flex items-center gap-3 p-3 bg-surface-alt/50 rounded-xl hover:bg-surface-raised/50 transition-colors text-left" > {(() => { const responsive = imageFallbackMap[related.image] ? null : getResponsiveImageSet(related.image); return ( <img src={related.image} srcSet={responsive ? `${responsive.thumbWebp} 480w, ${related.image} 1200w` : undefined} sizes="64px" alt={getImageAlt(related.id)} width={60} height={40} className="w-16 h-12 object-cover rounded-lg shrink-0" loading="lazy" onError={() => handleResponsiveImageError(related.image)} /> ); })()} <div className="min-w-0"> <p className="text-sm font-semibold font-display text-body line-clamp-2"> {t(`blog.article.${related.id}.title`)} </p> <p className="text-sm text-muted mt-1">{estimateReadingMinutes(related.id, t)} min</p> </div> </a> ))} </div> </div> {/* GPT PoC slot (issue #2273) — disabled by default; renders null until GPT_POC_ENABLED is flipped. Non-funnel, below article content. */} <Suspense fallback={null}><GptPocSlot /></Suspense> {/* AdSense — end-of-article multiplex */} <div className="mt-8"> <Suspense fallback={adEligible ? <div style={{ ['--ad-mh']: `${AD_SLOTS.ARTICLE_END_MULTIPLEX.placeholderMinHeight}px` } as CSSProperties} className="my-4 min-h-[var(--ad-mh)] xl:min-h-[600px] [contain:content]" /> : null}> <AdSenseBanner adSlot={AD_SLOTS.ARTICLE_END_MULTIPLEX.slot} adFormat={AD_SLOTS.ARTICLE_END_MULTIPLEX.format} enabled={adEligible} className="my-4" /> </Suspense> </div> {/* Explore tools — category-aware grid of evergreen page links */} {/* Trending articles this week */} {(() => { const trendingFiltered = trendingArticles .filter(e => e.id !== article.id) .slice(0, 4); if (trendingFiltered.length === 0) return null; const trendingLookup = new Map(trendingFiltered.map(e => [e.id, e.views])); const trendingCards = trendingFiltered .map(e => articleById.get(e.id)) .filter(Boolean) as Article[]; if (trendingCards.length === 0) return null; return ( <div className="border-t border-edge pt-6 mt-8"> <h3 className="text-lg font-bold font-display text-heading mb-4 flex items-center gap-2"> <TrendingUp size={20} className="text-warning" /> {t('blog.trendingThisWeek')} </h3> <div className="grid grid-cols-1 sm:grid-cols-2 gap-3"> {trendingCards.map((tr, idx) => { const views = trendingLookup.get(tr.id) ?? 0; const responsive = imageFallbackMap[tr.image] ? null : getResponsiveImageSet(tr.image); return ( <a key={tr.id} href={buildPath(buildArticleLinkRoute(tr.id as BlogArticleId))} onClick={(e) => { e.preventDefault(); handleArticleClick(tr.id as BlogArticleId); }} className="flex items-center gap-3 p-3 bg-gradient-to-r from-warning-subtle to-warning-subtle border border-warning-border rounded-xl hover:from-warning-subtle hover:to-warning-subtle transition-colors text-left group" > <div className="relative shrink-0"> <img src={tr.image} srcSet={responsive ? `${responsive.thumbWebp} 480w, ${tr.image} 1200w` : undefined} sizes="64px" alt={getImageAlt(tr.id)} width={60} height={40} className="w-16 h-12 object-cover rounded-lg" loading="lazy" onError={() => handleResponsiveImageError(tr.image)} /> {idx === 0 && ( <span className="absolute -top-1.5 -left-1.5 bg-warning-strong text-on-accent text-xs font-bold font-display px-1.5 py-0.5 rounded-full leading-none"> 🔥 </span> )} </div> <div className="min-w-0 flex-1"> <p className="text-sm font-semibold font-display text-body line-clamp-2 group-hover:text-warning transition-colors"> {t(`blog.article.${tr.id}.title`)}
 </p>
 <div className="flex items-center gap-2 mt-1">
 <span className="text-xs text-warning font-medium">
 {views} {t('blog.trendingThisWeek.views')}
 </span>
 <span className="text-sm text-muted">·</span>
 <span className="text-sm text-muted">
 {estimateReadingMinutes(tr.id, t)} min
 </span>
 </div>
 </div>
 </a>
 );
 })}
 </div>
 </div>
 );
 })()}


 {/* Related jobs (cross-linking) */}
 {relatedJobs.length > 0 ? (
 <div className="border-t border-edge pt-6 mt-6">
 <div className="flex items-center justify-between mb-4">
 <h3 className="text-lg font-bold font-display text-strong flex items-center gap-2">
 <Briefcase size={18} className="text-accent" />
 {t('blog.relatedJobs')}
 </h3>
 <a
 href={buildPath({ activeTab: 'job-board' })}
 onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); nav.navigateTo('job-board'); }}
 className="text-xs font-semibold text-accent hover:underline flex items-center gap-1"
 >
 {t('blog.relatedJobs.viewAll')} <ArrowRight size={12} />
 </a>
 </div>
 <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
 {relatedJobs.map(job => {
 const jobSlug = activeJobPersistedSlugForLocale(job, locale) || job.id;
 const logo = jobLogoUrl(job);
 return (
 <div key={job.id} className="relative">
 <a
 href={buildPath({ activeTab: 'job-board', jobBoardCanton: resolveJobCanton(job), jobSlug })}
 onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); nav.navigateTo('job-board', jobSlug, resolveJobCanton(job)); }}
 className="flex h-full items-start gap-3 p-3 pr-12 bg-accent-subtle/60 rounded-xl hover:bg-accent-subtle transition-colors text-left border border-accent-border"
 >
 <div className="w-10 h-10 rounded-lg bg-surface flex items-center justify-center border border-edge shrink-0 overflow-hidden">
 {logo ? <img src={logo} alt={`Logo ${job.company}`} width={28} height={28} className="w-7 h-7 object-contain" loading="lazy" onError={handleBlogLogoError} /> : <Briefcase size={16} className="text-accent" />}
 </div>
 <div className="min-w-0">
 <p className="text-sm font-semibold text-body line-clamp-2">
 {localizedJobDisplayTitle(job, locale)}
 </p>
 <p className="text-sm text-subtle mt-0.5">{job.company} · {job.location}</p>
 </div>
 </a>
 <JobSaveButton job={toSaveableJob(job)} surface="card_article" />
 </div>
 );
 })}
 </div>
 </div>
 ) : (
 <div className="border-t border-edge pt-6 mt-6">
 <a
 href={buildPath({ activeTab: 'job-board' })}
 onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); nav.navigateTo('job-board'); }}
 className="flex items-center gap-3 p-4 bg-accent-subtle/60 rounded-xl hover:bg-accent-subtle transition-colors border border-accent-border"
 >
 <div className="w-10 h-10 rounded-lg bg-surface flex items-center justify-center border border-edge shrink-0">
 <Search size={18} className="text-accent" />
 </div>
 <div className="flex-1 min-w-0">
 <p className="text-sm font-semibold text-body">{t('blog.cta.jobBoard.title', getCantonI18nParams())}</p>
 <p className="text-sm text-subtle mt-0.5">{t('blog.cta.jobBoard.desc', getCantonI18nParams())}</p>
 </div>
 <ArrowRight size={16} className="text-accent shrink-0" />
 </a>
 </div>
 )}
 </div>

 {/* Editorial transparency disclosure (Google News compliance — A3).
 The AI wording is a claim about provenance, so it may only be printed
 where it is true. On a guest journalist's article it was false — the
 text is his, submitted through the dashboard — and it read as if the
 redazione, not the author, had produced the piece. Reported 2026-09-03
 alongside the `article:author` defect this fix ships with. Keep this
 disclosure after the article content so it supports trust without
 interrupting the opening reading flow. */}
 <aside
 className="mx-4 sm:mx-6 mt-8 mb-6 rounded-xl border border-edge bg-surface-alt px-4 py-3 text-sm text-subtle"
 role="note"
 aria-label={transparencyCopy.label}
 >
 <p className="mb-1">
 <strong className="text-body">{transparencyCopy.label}:</strong>{' '}
 {transparencyStatement}
 {hasLinkedSources(collectArticleBodySegments(article.id, t)) ? ` ${transparencyCopy.sources}` : null}
 {' '}{transparencyCopy.disclaimer}
 </p>
 <p className="text-xs">
 <a
 href={DISCLOSURE_ROUTE_CONTRACT[transparencyLocale].methodology}
 className="text-accent hover:underline"
 onClick={(e) => { e.preventDefault(); nav.navigateTo('metodologia' as any); }}
 >
 {transparencyCopy.methodology}
 </a>
 {' · '}
 <a
 href={DISCLOSURE_ROUTE_CONTRACT[transparencyLocale].corrections}
 className="text-accent hover:underline"
 onClick={(e) => { e.preventDefault(); nav.navigateTo('correzioni' as any); }}
 >
 {transparencyCopy.corrections}
 </a>
 </p>
 </aside>

 </article>

 {/* ── Right Rail (desktop only) ── */}
 <aside className={BLOG_ARTICLE_RAIL_ASIDE_CLASS_X}>
 {/* The compact/wide ad chain owns the sticky behavior; TOC and resources stay
     in normal flow so they cannot overlap the paying creative. */}
 <div className="space-y-3 xlc:static xlw:flex-none">
 {/* Desktop TOC */}
 {showToc && (
 <nav className="max-h-[calc(100vh-8rem)] overflow-y-auto pb-3 mb-1" aria-label={t('blog.toc.title')}>
 <p className="text-xs font-medium text-muted uppercase tracking-wider mb-2 flex items-center gap-1.5">
 <List size={12} />
 {t('blog.toc.title')}
 </p>
 <ul className="space-y-0.5">
 {tocHeadings.map(h => (
 <li key={h.id}>
 <button
 onClick={() => handleTocClick(h.id)}
 className={`block w-full text-left text-[13px] leading-snug py-1 transition-colors rounded-sm ${
 h.level === 3 ? 'pl-3' : ''
 } ${
 activeHeadingId === h.id
 ? 'text-accent font-medium bg-accent-subtle pl-2'
 : `text-subtle hover:text-accent ${h.level === 3 ? 'font-normal' : 'font-medium'}`
 }`}
 >
 {h.text}
 </button>
 </li>
 ))}
 </ul>
 </nav>
 )}

 <p className="text-xs font-medium text-muted uppercase tracking-wider">
 {t('blog.resourcesTitle')}
 </p>
 {sidePartners.slice(2, 4).map((p, i) => <SideRailCard key={p.id} partner={p} idx={i + 2} />)}

 {/* Donation mini-card */}
 <div className="rounded-xl border border-warning-border/50 bg-warning-subtle p-3 text-center space-y-2">
 <Coffee size={18} className="mx-auto text-warning" />
 <p className="text-xs leading-snug text-subtle">
 {t('donation.message').slice(0, 80)}…
 </p>
 <a
 href="https://www.buymeacoffee.com/frontaliereticino"
 target="_blank"
 rel="noopener noreferrer"
 className="inline-block w-full text-xs font-semibold text-warning bg-warning-subtle hover:bg-warning-subtle rounded-lg py-1.5 transition-colors"
 >
 ☕ {t('donation.button')}
 </a>
 </div>

 <p className="text-sm text-muted leading-tight">
 {t(PARTNERS.some(p => p.enabled && p.commercialActive) ? 'affiliate.disclosure' : 'affiliate.referralDisclosure')}
 </p>
 </div>
 {/* Full-length half-page rail-ad chain — compact 160px creatives from
     1200px, then the existing 300px tier from 1400px. */}
 <Suspense fallback={null}><ArticleRailAdStack side="right" enabled={adEligibleRail} count={railAdCount} compact={isCompactRail} /></Suspense>
 </aside>

 </div>

 {/* FRO-301: azioni di fine articolo su mobile. Blocco statico: da fixed
     bottom-0 z-40 finiva interamente sotto la navigazione mobile z-50. */}
 <div className={`${layoutTreatment ? '' : 'sm:hidden'} mt-6 mx-4 border-t border-edge pt-2.5 flex items-center justify-between`}>
 <button
 onClick={handleBackToList}
 className="inline-flex items-center gap-1.5 min-h-[44px] text-sm font-semibold text-body"
 aria-label={t('blog.backToList')}
 >
 <ArrowLeft size={16} />
 {t('blog.backToList')}
 </button>
 <div className="flex items-center gap-1" data-ft-layout-share={layoutTreatment || undefined}>
 <button
 onClick={() => handleWhatsAppShare(selectedArticle)}
 className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-brand-whatsapp/10 text-brand-whatsapp"
 aria-label={t('blog.shareWhatsApp')}
 >
 <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
 </button>
 {hasNativeShare && (
 <button
 onClick={() => handleNativeShare(selectedArticle)}
 className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-accent-subtle text-accent"
 aria-label={t('blog.shareNative')}
 >
 <Share2 size={20} />
 </button>
 )}
 {/* The treatment has no share row at the top, so «Copia link» must stay here. */}
 {(layoutTreatment || !hasNativeShare) && (
 <button
 onClick={() => handleCopyLink(selectedArticle)}
 className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-surface-raised text-body"
 aria-label={t('blog.copyLink')}
 >
 {copied ? <Check size={20} className="text-success" /> : <Copy size={20} />}
 </button>
 )}
 </div>
 </div>
 {/* Spacer for sticky bottom bar on mobile */}
 <div className="sm:hidden h-14" />
 </div>
 );
 }

 // ── List View (Newspaper style) ──────────────────────

 return (
 // CLS fix (Phase 6 — 2026-05-18): reserve min-height to absorb the
 // async articles-load reflow that Lighthouse desktop attributed score 0.17
 // to this container on /articoli-frontaliere/.
 <div className="max-w-5xl mx-auto space-y-6 min-h-[640px]">
 {/* Header with stats hook */}
 <div className="text-center mb-2">
 <h1 className="text-2xl sm:text-3xl font-bold font-display text-strong mb-2 flex items-center justify-center gap-2">
 <BookOpen size={28} className="text-accent" />
 {isCantonArticleSection(section) ? cantonSectionLabel(section, locale) : t('blog.title')}
 </h1>
 <p className="text-subtle">{isCantonArticleSection(section) ? cantonSectionSubtitle(section, locale) : t('blog.subtitle')}</p>
 </div>

 {/* Stats bar — gives immediate sense of depth and freshness */}
 {articles.length > 0 && (
 <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-5 text-sm">
 <span className="inline-flex items-center gap-1.5 font-semibold text-accent">
 <FileText size={15} />
 {articles.length} {t('blog.statsArticles')}
 </span>
 <span className="text-edge">|</span>
 <span className="inline-flex items-center gap-1.5 text-subtle">
 <Newspaper size={15} />
 {categoryStats['novita'] || 0} {t('blog.statsNews')}
 </span>
 <span className="text-edge">|</span>
 <span className="inline-flex items-center gap-1.5 text-subtle">
 <TrendingUp size={15} />
 {t('blog.statsUpdated')}
 </span>
 </div>
 )}

 {/* Category filter */}
 <div className="flex flex-wrap gap-2 justify-center">
 {CATEGORIES.map(cat => (
 <button
 key={cat}
 onClick={() => handleCategoryChange(cat)}
 className={`px-4 py-2 min-h-[44px] rounded-full text-xs font-medium transition-[color,background-color,border-color,box-shadow] ${
 selectedCategory === cat
 ? 'bg-accent-strong text-on-accent shadow-md'
 : 'bg-surface text-body border border-edge hover:border-accent-border'
 }`}
 >
 {t(`blog.category.${cat}`)}
 </button>
 ))}
 </div>

 {/* Featured article (first one) — large hero card */}
 {pageArticles.length > 0 && (
 <a
 href={buildPath(buildArticleLinkRoute(pageArticles[0].id))}
 className="block w-full text-left group relative overflow-hidden rounded-2xl shadow-xl hover:shadow-2xl transition-shadow"
 onClick={(e) => { e.preventDefault(); handleArticleClick(pageArticles[0].id); }}
 >
 <div className="relative h-64 sm:h-80">
 {(() => {
 const responsive = imageFallbackMap[pageArticles[0].image] ? null : getResponsiveImageSet(pageArticles[0].image);
 return (
 <img
 src={pageArticles[0].image}
 srcSet={responsive ? `${responsive.thumbWebp} 480w, ${pageArticles[0].image} 1200w` : undefined}
 alt={getImageAlt(pageArticles[0].id)}
 width={1200}
 height={600}
 className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
 sizes="(max-width: 640px) 100vw, 800px"
 loading="eager"
 fetchPriority="high"
 decoding="async"
 onError={() => handleResponsiveImageError(pageArticles[0].image)}
 />
 );
 })()}
 <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/30 to-transparent" />
 <div className="absolute bottom-5 left-5 right-5">
 <div className="flex flex-wrap items-center gap-2 mb-2">
 <span className={`px-3 py-1 rounded-full text-xs font-bold ${getCategoryColor(pageArticles[0].category)}`}>
 {t(`blog.category.${pageArticles[0].category}`)}
 </span>
 <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
 pageArticles[0].category === 'novita'
 ? 'bg-warning-strong/80 text-on-accent'
 : 'bg-on-accent/25 text-on-accent'
 }`}>
 {pageArticles[0].category === 'novita'
 ? t('blog.contentType.news')
 : t('blog.contentType.guide')}
 </span>
 {pageArticles[0].hasCalculator && (
 <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-accent-strong/80 text-on-accent">
 <Calculator size={11} />
 {t('blog.hasCalculator')}
 </span>
 )}
 <span className="flex items-center gap-1 text-xs text-on-accent/90">
 <Clock size={12} />
 {estimateReadingMinutes(pageArticles[0].id, t)} min
 </span>
 {articleSourceDate(pageArticles[0].date) && <span className="text-xs text-on-accent/80">{formatDate(pageArticles[0].date)}</span>}
 {articleSourceDate(pageArticles[0].updatedAt) && articleSourceDate(pageArticles[0].updatedAt) !== articleSourceDate(pageArticles[0].date) && (
 <span className="inline-flex items-center gap-1 text-xs text-on-accent/80">
 <RefreshCw size={10} />
 {t('blog.updatedOn')} {formatDate(pageArticles[0].updatedAt ?? '')}
 </span>
 )}
 </div>
 <h2 className="text-xl sm:text-2xl font-bold font-display text-on-accent mb-2 leading-tight">
 {t(`blog.article.${pageArticles[0].id}.title`)}
 </h2>
 <p className="text-on-accent/90 text-sm line-clamp-2 max-w-2xl leading-relaxed">
 {normalizeArticleExcerptPlain(t(`blog.article.${pageArticles[0].id}.excerpt`))}
 </p>
 </div>
 </div>
 </a>
 )}


 {/* Article grid — newspaper 3-column layout */}
 {pageArticles.length > 1 && (
 <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 [content-visibility:auto] [contain-intrinsic-size:auto_600px]" aria-live="polite">
 {pageArticles.slice(1, isMobile ? undefined : 1 + gridRevealCount).map((article, idx) => (
 <Fragment key={article.id}>
 <a
 href={buildPath(buildArticleLinkRoute(article.id))}
 className={`flex flex-col text-left bg-surface rounded-xl border border-edge overflow-hidden hover:shadow-lg hover:border-accent transition-[border-color,box-shadow] group${idx >= 3 ? ' content-auto' : ''}`}
 onClick={(e) => { e.preventDefault(); handleArticleClick(article.id); }}
 >
 {/* Card image */}
 <div className="relative h-40 overflow-hidden">
 {(() => {
 const responsive = imageFallbackMap[article.image] ? null : getResponsiveImageSet(article.image);
 return (
 <img
 src={article.image}
 srcSet={responsive ? `${responsive.thumbWebp} 480w, ${article.image} 1200w` : undefined}
 alt={getImageAlt(article.id)}
 width={400}
 height={200}
 className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
 sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
 loading="lazy"
 fetchPriority="low"
 decoding="async"
 onError={() => handleResponsiveImageError(article.image)}
 />
 );
 })()}
 <div className="absolute top-2 left-2 flex items-center gap-1">
 <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${getCategoryColor(article.category)}`}>
 {t(`blog.category.${article.category}`)}
 </span>
 <span className={`px-1.5 py-0.5 rounded-full text-xs font-semibold ${
 article.category === 'novita'
 ? 'bg-warning-strong/90 text-on-accent'
 : 'bg-surface text-subtle'
 }`}>
 {article.category === 'novita'
 ? t('blog.contentType.news')
 : t('blog.contentType.guide')}
 </span>
 </div>
 </div>

 {/* Card content */}
 <div className="p-4 flex flex-col flex-1">
 <h3 className="text-base font-bold text-strong group-hover:text-accent transition-colors line-clamp-2 mb-1.5 leading-snug">
 {t(`blog.article.${article.id}.title`)}
 </h3>
 <p className="text-sm text-subtle line-clamp-2 mb-3 leading-relaxed">
 {normalizeArticleExcerptPlain(t(`blog.article.${article.id}.excerpt`))}
 </p>
 <div className="flex flex-wrap items-center gap-1.5 mb-3">
 {article.hasCalculator && (
 <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-accent-subtle text-accent">
 <Calculator size={10} />
 {t('blog.hasCalculator')}
 </span>
 )}
 {articleSourceDate(article.updatedAt) && articleSourceDate(article.updatedAt) !== articleSourceDate(article.date) && (
 <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-success-subtle text-success">
 <RefreshCw size={9} />
 {t('blog.updatedOn')} {formatDate(article.updatedAt ?? '')}
 </span>
 )}
 </div>
 <div className="mt-auto flex items-center justify-between">
 <div className="flex items-center gap-2 text-xs text-muted">
 {articleSourceDate(article.date) && (<>
 <span className="flex items-center gap-1">
 <Calendar size={11} />
 {formatDate(article.date)}
 </span>
 <span className="text-edge">·</span>
 </>)}
 <span className="flex items-center gap-1">
 <Clock size={11} />
 {estimateReadingMinutes(article.id, t)} min
 </span>
 </div>
 <span className="inline-flex items-center gap-1 text-xs font-semibold text-accent group-hover:text-accent transition-colors">
 {t('blog.readMore')} <ArrowRight size={12} />
 </span>
 </div>
 </div>
 </a>
 {/* In-feed AdSense — single multiplex after the 3rd card (FRO-adsense-static-seo). */}
 {idx === 2 && (
 <Suspense fallback={<div style={{ ['--ad-mh']: `${AD_SLOTS.JOBLIST_END_MULTIPLEX.placeholderMinHeight}px` } as CSSProperties} className="sm:col-span-2 lg:col-span-3 min-h-[var(--ad-mh)] xl:min-h-[600px] [contain:content]" />}>
 <AdSenseBanner
 adSlot={AD_SLOTS.JOBLIST_END_MULTIPLEX.slot}
 adFormat={AD_SLOTS.JOBLIST_END_MULTIPLEX.format}
 fullWidthResponsive={false}
 className="sm:col-span-2 lg:col-span-3"
 />
 </Suspense>
 )}
 </Fragment>
 ))}
 </div>
 )}

 {/* Progressive reveal under the fold (desktop only — mobile uses infinite scroll) */}
 {!isMobile && pageArticles.length > 1 && gridRevealCount < (pageArticles.length - 1) && (
 <div className="flex justify-center mt-2">
 <button
 onClick={() => setGridRevealCount(pageArticles.length - 1)}
 className="px-4 py-2 rounded-lg text-sm font-semibold bg-surface border border-edge text-body hover:bg-surface-raised transition-colors"
 >
 {t('blog.readMore')}
 </button>
 </div>
 )}

 {/* Mobile: infinite scroll sentinel (tappable as fallback for Safari) */}
 {hasMoreMobileArticles && (
 <button
 ref={articleSentinelRef}
 onClick={loadMoreArticles}
 className="flex justify-center items-center py-6 sm:hidden w-full"
 >
 <div className="h-5 w-5 border-2 border-accent border-t-transparent rounded-full animate-spin" />
 <span className="ml-2 text-sm text-muted">{t('blog.pagination.next')}…</span>
 </button>
 )}

 {/* Pagination — desktop only (mobile uses infinite scroll) */}
 {totalPages > 1 && (
 <div className="hidden sm:flex items-center justify-center gap-1 sm:gap-2">
 <button
 onClick={() => { setListPage(Math.max(1, currentPage - 1)); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
 disabled={currentPage === 1}
 className="inline-flex items-center gap-1 px-2 sm:px-4 py-2 rounded-lg text-sm font-medium bg-surface border border-edge text-body hover:bg-surface-raised transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
 aria-label={t('blog.pagination.prev')}
 >
 <ChevronLeft size={16} />
 <span className="hidden sm:inline">{t('blog.pagination.prev')}</span>
 </button>
 <div className="flex items-center gap-1">
 {(() => {
 // Smart pagination: show first, last, current ±1, with ellipsis
 const pages: (number | 'ellipsis-start' | 'ellipsis-end')[] = [];
 if (totalPages <= 5) {
 for (let i = 1; i <= totalPages; i++) pages.push(i);
 } else {
 pages.push(1);
 if (currentPage > 3) pages.push('ellipsis-start');
 for (let i = Math.max(2, currentPage - 1); i <= Math.min(totalPages - 1, currentPage + 1); i++) {
 pages.push(i);
 }
 if (currentPage < totalPages - 2) pages.push('ellipsis-end');
 pages.push(totalPages);
 }
 return pages.map((page, idx) =>
 typeof page === 'string' ? (
 <span key={page} className="w-10 h-11 flex items-center justify-center text-muted text-sm select-none">…</span>
 ) : (
 <button
 key={page}
 onClick={() => { setListPage(page); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
 className={`w-11 h-11 rounded-lg text-sm font-medium transition-colors ${
 page === currentPage
 ? 'bg-accent-strong text-on-accent shadow-md'
 : 'bg-surface border border-edge text-body hover:bg-surface-raised'
 }`}
 aria-label={`${t('blog.pagination.page')} ${page}`}
 aria-current={page === currentPage ? 'page' : undefined}
 >
 {page}
 </button>
 )
 );
 })()}
 </div>
 <button
 onClick={() => { setListPage(Math.min(totalPages, currentPage + 1)); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
 disabled={currentPage === totalPages}
 className="inline-flex items-center gap-1 px-2 sm:px-4 py-2 rounded-lg text-sm font-medium bg-surface border border-edge text-body hover:bg-surface-raised transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
 aria-label={t('blog.pagination.next')}
 >
 <span className="hidden sm:inline">{t('blog.pagination.next')}</span>
 <ChevronRight size={16} />
 </button>
 </div>
 )}

 {/* End-of-listing multiplex removed 2026-04-28 — single in-feed slot
     (above, after card 3) replaces it. Two stacked multiplex on the same
     listing tripped AdSense over-stuffing heuristics and depressed RPM. */}

 {/* SEO content block */}
 <div className="bg-surface-alt/50 rounded-xl p-4 sm:p-6 border border-edge">
 <h3 className="font-semibold text-body mb-3">{t('blog.seoTitle')}</h3>
 <p className="text-sm text-subtle leading-relaxed">
 {t('blog.seoContent')}
 </p>
 </div>
 </div>
 );
}

function BlogArticles(props: BlogArticlesProps) {
 const section = props.section ?? 'frontaliere';
 if (props.topic && isCantonArticleSection(section)) {
  return (
   <CantonTopicHub
    section={section}
    topic={props.topic}
    deferUntilReady={props.deferUntilCantonTopicReady}
    onReady={props.onCantonTopicReady}
   />
  );
 }
 return <BlogArticlesContent {...props} />;
}

export default memo(BlogArticles);
