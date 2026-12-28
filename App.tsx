import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, Suspense, startTransition, useDeferredValue } from 'react';
import { createPortal } from 'react-dom';
import { lazyRetry } from '@/services/lazyRetry';
// Analytics proxy: lazy, fire-and-forget, deferred to user interaction (FRO-367)
import { Analytics } from '@/services/analyticsProxy';
import { useUIState } from '@/hooks/useUIState';
// TabContentContext: passes app-level state to lazy tab content components (FRO-367)
import { TabContentContext } from '@/services/TabContentContext';
import type { TabContentState } from '@/services/TabContentContext';

import { ErrorBoundary, SilentErrorBoundary } from '@/components/shared/ErrorBoundary';
import { isLikelyBot, isLikelySearchCrawler } from '@/services/botPatterns';

import { reportCaughtError } from '@/services/errorReporter';
import { getGottardoTrafficLocale } from '@/services/gottardoTrafficPaths';
import { fetchCommitHash } from '@/services/buildInfo';
import { getContextualConversionContext } from '@/services/conversionContext';
import { canShowGamificationPopups } from '@/services/gamificationVisibility';
import { userProfileStorageKey } from '@/services/userProfileStorage';
import { DEFAULT_INPUTS } from '@/constants';
import type { SimulationInputs } from '@/types';
import CalculatorAboveFold from '@/components/tabs/CalculatorAboveFold';
const GamificationWidget = lazyRetry(() => import('@/components/community/GamificationWidget'));
// Newsletter/community popups are NON-CRITICAL overlays. Use React.lazy (NOT
// lazyRetry) + SilentErrorBoundary (see SafeLazy below) so a chunk-load failure
// silently degrades the popup instead of force-reloading the page and then —
// after lazyRetry's once-per-session reload guard trips — escalating the second
// failure to the top-level ErrorBoundary and blanking the whole page (observed
// on a Google-Jobs job-detail page; PostHog "Failed to fetch dynamically
// imported module: .../NewsletterPopup.js", ref cwji52). Same rationale as
// WhatsNewModal below.
const NewsletterPopup = React.lazy(() => import('@/components/community/NewsletterPopup'));
// Native application offer for human visitors with an ad blocker. Keep it
// client-only and skip its chunk entirely for known automation, crawlers, and
// the bare mobile job-board snapshot while that snapshot owns the first paint.
const AdBlockGate = React.lazy(() => import('@/components/community/AdBlockGate'));
// Gates [data-pdf-gate] anchor downloads (self-certification forms) behind email/social signup.
const PdfDownloadGate = React.lazy(() => import('@/components/shared/PdfDownloadGate'));
const NewsletterInline = lazyRetry(() => import('@/components/community/Newsletter'));
const ContextualConversionCard = React.lazy(() => import('@/components/shared/ContextualConversionCard'));
const NewsletterMount = React.lazy(() => import('@/components/community/NewsletterMount'));
// CompanyAlert island (#5012 phase 2): hydrates the "Segui questa azienda" CTA
// into the [data-company-follow-mount] placeholder the SSG employer-profile
// pages emit. Mounted unconditionally like NewsletterMount above — on every
// other route the scan is one querySelectorAll that matches nothing.
const CompanyFollowMount = React.lazy(() => import('@/components/community/CompanyFollowMount'));
const JobSaveMount = React.lazy(() => import('@/components/community/JobSaveMount'));
const LanguageSelector = lazyRetry(() => import('@/components/shared/LanguageSelector'));
const ArticleRailAdStack = lazyRetry(() => import('@/components/shared/ArticleRailAdStack'));
const SeasonalNaspiSimulator = lazyRetry(() => import('@/components/calculator/SeasonalNaspiSimulator'));
const FuelStationMap = React.lazy(() => import('@/components/pages/FuelStationMap'));
const SiteSearch = lazyRetry(() => import('@/components/shared/SiteSearch'));
// WhatsNewModal/Bell are non-critical UI; use React.lazy (not lazyRetry) so a
// post-deploy chunk-hash miss silently degrades via SilentErrorBoundary instead
// of calling window.location.reload() mid-flight (disrupts newsletter autologin).
const WhatsNewModal = React.lazy(() => import('@/components/community/WhatsNewModal'));
const WhatsNewBellLazy = React.lazy(() => import('@/components/community/WhatsNewModal').then(m => ({ default: m.WhatsNewBell })));

// Voce «Lavoro» del menu principale (desktop e barra mobile). Il primo livello ha
// al massimo sei voci: Statistiche, la sezione meno visitata, vive nel footer.
const JOBS_NAV_LABEL: Record<Locale, string> = { it: 'Lavoro', en: 'Jobs', de: 'Jobs', fr: 'Emploi' };

const CHIASSO_ROAD_EVENTS_PAGE_PATHS = new Set([
 '/traffico-dogane/chiasso-brogeda/oggi/',
 '/en/border-wait/chiasso-brogeda/today/',
 '/de/wartezeit-grenze/chiasso-brogeda/heute/',
 '/fr/temps-attente-douane/chiasso-brogeda/aujourd-hui/',
]);

// ── SafeLazy ────────────────────────────────────────────────────────────────
// Wraps a NON-CRITICAL lazy widget (popups, ad rails, footer chrome) so a
// chunk-load failure or render error degrades the widget to `fallback`
// (default: nothing) via SilentErrorBoundary, instead of escalating to the
// top-level ErrorBoundary and blanking the whole page. Suspense lives INSIDE the
// boundary so both the pending promise and the eventual reject are contained.
// NEVER use for primary page content — that must surface real errors to the user.
function SafeLazy({ boundary, fallback = null, children }: { boundary: string; fallback?: React.ReactNode; children: React.ReactNode }) {
  return (
    <SilentErrorBoundary boundary={boundary}>
      <Suspense fallback={fallback}>{children}</Suspense>
    </SilentErrorBoundary>
  );
}

// Hides the #naspi-simulator-fallback static table (see
// build-plugins/shared/salaryLandingShell.ts) once the real
// SeasonalNaspiSimulator has portalled onto its empty sibling
// #naspi-simulator-root — createPortal does NOT clear a container's
// pre-existing DOM children, so without this the static fallback and the
// live tool would both stay visible after hydration. useLayoutEffect (not
// useEffect) avoids a flash of duplicated content before first paint, same
// rationale as the main.seo-static-content toggle above.
function NaspiSimulatorPortal({ target }: { target: HTMLElement }) {
  useLayoutEffect(() => {
    document.getElementById('naspi-simulator-fallback')?.remove();
  }, []);
  return createPortal(<SeasonalNaspiSimulator />, target);
}

function readFuelStationMapPayload(): FuelStationMapPayload | null {
  if (typeof document === 'undefined') return null;
  const node = document.getElementById('fuel-station-map-data');
  if (!node?.textContent) return null;
  try {
    const parsed = JSON.parse(node.textContent) as FuelStationMapPayload;
    if (!parsed || !Array.isArray(parsed.stations) || !parsed.locale || !parsed.fuel) return null;
    return parsed;
  } catch {
    return null;
  }
}

function FuelStationMapPortal({ target }: { target: HTMLElement }) {
  const [payload] = useState<FuelStationMapPayload | null>(() => readFuelStationMapPayload());
  if (!payload) return null;
  return createPortal(
    <SafeLazy boundary="fuel-station-map" fallback={<div className="fuel-map-loading" role="status">Mappa prezzi in caricamento…</div>}>
      <FuelStationMap payload={payload} />
    </SafeLazy>,
    target,
  );
}

// Lazy-loaded components — still used in secondary tabs / non-extracted sections
const FeedbackSection = lazyRetry(() => import('@/components/community/FeedbackSection').then(m => ({ default: m.FeedbackSection })));
const ApiStatus = lazyRetry(() => import('@/components/pages/ApiStatus'));
const PrivacyPolicy = lazyRetry(() => import('@/components/pages/PrivacyPolicy').then(m => ({ default: m.PrivacyPolicy })));
const TermsOfService = lazyRetry(() => import('@/components/pages/TermsOfService').then(m => ({ default: m.TermsOfService })));
const ChiSiamo = lazyRetry(() => import('@/components/pages/ChiSiamo').then(m => ({ default: m.ChiSiamo })));
const AutorePage = lazyRetry(() => import('@/components/pages/AutorePage').then(m => ({ default: m.AutorePage })));
const Correzioni = lazyRetry(() => import('@/components/pages/Correzioni').then(m => ({ default: m.Correzioni })));
// Reader subscription page. Direct noindex shells are emitted for its
// localized routes so house-ad clicks and Stripe returns survive full loads;
// it remains absent from navigation and sitemaps.
const SubscribePage = lazyRetry(() => import('@/components/pages/SubscribePage'));
const Metodologia = lazyRetry(() => import('@/components/pages/Metodologia').then(m => ({ default: m.Metodologia })));
const DataDeletion = lazyRetry(() => import('@/components/pages/DataDeletion').then(m => ({ default: m.DataDeletion })));
const EmailConfirmed = lazyRetry(() => import('@/components/pages/EmailConfirmed').then(m => ({ default: m.EmailConfirmed })));
const NewsletterPreferences = lazyRetry(() => import('@/components/pages/NewsletterPreferences').then(m => ({ default: m.NewsletterPreferences })));
const StabioDossoPetitionPage = lazyRetry(() => import('@/components/pages/StabioDossoPetitionPage').then(m => ({ default: m.StabioDossoPetitionPage })));
// "Le mie aziende seguite" — CompanyAlert manager (#5012 phase 2). Private
// route: no sitemap entry, no seo-pages record, absent from seo-completeness's
// `standalones` — same convention as NewsletterPreferences above.
const FollowedCompaniesPage = lazyRetry(() => import('@/components/pages/FollowedCompaniesPage').then(m => ({ default: m.FollowedCompaniesPage })));
const GamificationPage = lazyRetry(() => import('@/components/community/GamificationPage'));
const CommunityForum = lazyRetry(() => import('@/components/community/CommunityForum'));
const ContactPage = lazyRetry(() => import('@/components/pages/ContactPage'));
const PublisherPublishPage = lazyRetry(() => import('@/components/pages/PublisherPublishPage'));
const PublisherFreePublishPage = lazyRetry(() => import('@/components/pages/PublisherPublishPage').then(m => ({ default: m.PublisherFreePublishPage })));
const PublisherDashboardPage = lazyRetry(() => import('@/components/pages/PublisherDashboardPage'));
const JournalistDashboardPage = lazyRetry(() => import('@/components/pages/JournalistDashboardPage'));
const ForEmployersPage = lazyRetry(() => import('@/components/pages/ForEmployersPage'));
const PermanentEmployersPage = lazyRetry(() => import('@/components/pages/DirectEmployerPages').then(m => ({ default: m.PermanentEmployersPage })));
const DirectEmployerQrPage = lazyRetry(() => import('@/components/pages/DirectEmployerPages').then(m => ({ default: m.DirectEmployerQrPage })));
const EmployerInsightsPage = lazyRetry(() => import('@/components/pages/EmployerInsightsPage'));
const PartnerServices = lazyRetry(() => import('@/components/pages/PartnerServices'));
const DonationBanner = lazyRetry(() => import('@/components/shared/DonationBanner'));
const PreferredSourceCTA = lazyRetry(() => import('@/components/shared/PreferredSourceCTA'));
const ConsultingPage = lazyRetry(() => import('@/components/pages/ConsultingPage'));
const PressKit = lazyRetry(() => import('@/components/pages/PressKit'));
const JobBoard = lazyRetry(() => import('@/components/community/JobBoard'));
const ApplicationConciergePortal = lazyRetry(() => import('@/components/community/ApplicationConciergePortal'));
const PasteLinkApplicationPage = lazyRetry(() => import('@/components/community/PasteLinkApplicationPage'));
const GptJobBoardBootstrap = React.lazy(() => import('@/components/shared/GptJobBoardBootstrap'));
const PlateAuctionsPage = lazyRetry(() => import('@/components/pages/PlateAuctionsPage').then(m => ({ default: m.PlateAuctionsPage })));
const FooterWeather = lazyRetry(() => import('@/components/shared/FooterWeather'));
const MorningDashboard = lazyRetry(() => import('@/components/vita/MorningDashboard'));
const PharmacyDirectory = lazyRetry(() => import('@/components/pages/PharmacyDirectory'));
// UserProfile component is lazy-loaded; utility functions loaded on demand
const UserProfile = lazyRetry(() => import('@/components/pages/UserProfile'));
const PaidAssistedApplicationsPage = lazyRetry(() => import('@/components/pages/PaidAssistedApplicationsPage'));
const BlogArticles = lazyRetry(() => {
 // Prefetch blog meta translations + slug map in parallel with component
 // chunk. preloadBlogData is paired with every loadBlogMeta call site so
 // buildPath always has BLOG_SLUGS once blog UI is on screen (the slug map
 // no longer preloads unconditionally at App mount — #3528/#3532).
 import('@/services/i18n').then(m => m.loadBlogMeta()).catch(() => {});
 import('@/services/router').then(m => m.preloadBlogData()).catch(() => {});
 return import('@/components/community/BlogArticles');
});
const AdminPanel = lazyRetry(() => import('@/components/admin/AdminApp'));
const Glossary = lazyRetry(() => import('@/components/pages/Glossary'));
const TicineseDialect = lazyRetry(() => import('@/components/vita/TicineseDialect'));
const FaqSection = lazyRetry(() => import('@/components/pages/FaqSection'));
const SiteMapPage = lazyRetry(() => import('@/components/pages/SiteMapPage'));
const ContractsGuide = lazyRetry(() => import('@/components/guide/ContractsGuide'));
const Sindacati = lazyRetry(() => import('@/components/pages/Sindacati'));
const TfrCalculator = lazyRetry(() => import('@/components/calculator/TfrCalculator'));
const PermitQuiz = lazyRetry(() => import('@/components/guide/PermitQuiz'));
const FrontaliereWizard = lazyRetry(() => import('@/components/guide/FrontaliereWizard'));
const TredicesimalCalculator = lazyRetry(() => import('@/components/calculator/TredicesimalCalculator'));
const WeeklyDigest = lazyRetry(() => import('@/components/community/WeeklyDigest'));
const ToolOfTheWeek = lazyRetry(() => import('@/components/community/ToolOfTheWeek'));
const JobSearchFloatingButton = lazyRetry(() => import('@/components/shared/JobSearchFloatingButton'));
const NotFoundSuggestions = lazyRetry(() => import('@/components/shared/NotFoundSuggestions'));
const SeoDailyBanner = lazyRetry(() => import('@/components/shared/SeoDailyBanner'));
const QuickLinksGrid = lazyRetry(() => import('@/components/shared/QuickLinksGrid'));
const WeeklyEmployersTeaser = lazyRetry(() => import('@/components/shared/WeeklyEmployersTeaser'));

// Lazy tab content components (FRO-367): each owns its own sub-components + rendering.
// This moves InputCard, MobileCalcLayout, FrontierGuide, and 40+ other components
// out of the critical bundle — they only parse when their tab is first visited.
const CalcolatoreTabContent = lazyRetry(() => import('@/components/tabs/CalcolatoreTabContent'));
const ConfrontiTabContent = lazyRetry(() => import('@/components/tabs/ConfrontiTabContent'));
const FiscoTabContent = lazyRetry(() => import('@/components/tabs/FiscoTabContent'));
const GuidaTabContent = lazyRetry(() => import('@/components/tabs/GuidaTabContent'));
const VitaTabContent = lazyRetry(() => import('@/components/tabs/VitaTabContent'));
const StatsTabContent = lazyRetry(() => import('@/components/tabs/StatsTabContent'));

// Simulation state hook: manages inputs, result, handleCalculate, URL hydration, SEO presets
import { useSimulationState } from '@/hooks/useSimulationState';
import { useNavigationState } from '@/hooks/useNavigationState';
import { setDefaultConsent } from '@/services/consentService';
import { prefetchTab } from '@/services/prefetch';
import { installBlogImageCdnFallback } from '@/services/seo/blogImageCdn';
import { getAutoAdOverlayClearance, subscribeToAutoAdOverlay } from '@/services/autoAdOverlay';
import { installNavOverlayGuard } from '@/services/navOverlayGuard';
import { useSeoPageTracking } from '@/hooks/useSeoPageTracking';
import { useMetaPixelPageView } from '@/hooks/useMetaPixelPageView';
import { useAdPageDiag } from '@/hooks/useAdPageDiag';
import { useAdsConsentReprompt } from '@/hooks/useAdsConsentReprompt';
import { useJobAlertReturnVisit } from '@/hooks/useJobAlertReturnVisit';
import { useKillSwitches } from '@/hooks/useKillSwitches';
import { peekPendingJobAlert } from '@/services/pendingJobAlert';
// CookieBanner removed — consent is silently granted by default (see consentService.ts).
// It has NOT come back. AdsConsentBanner (the #5842 custom advertising prompt) is
// gone too (CMP-single-surface rework): the blocking Google Funding Choices
// message is now the ONE advertising-consent surface, and its outcome reaches
// the `frontaliere_ads_consent` gate through the FC_CONSENT_BRIDGE_JS bridge in
// index.html / adsense-loader.js. Analytics/PostHog/Clarity remain ungated and
// keep the silent default above — owner decision, covered by the honest
// disclosure from #5832.
// The consent slot's communications panel (#5842, owner direction 2026-08-15):
// once the ads decision exists — now written by the CMP bridge instead of the
// removed banner — this surface asks an IDENTIFIED visitor without a stored
// consent proof to confirm our communications, once per device; decline falls
// back to the activation acts (#5902).
import CommunicationsConsentBanner from '@/components/shared/CommunicationsConsentBanner';
// Set consent defaults ASAP (before any analytics/ad scripts load)
setDefaultConsent();
// PostHog init is NOT eager here: firing it at module-eval pulled posthog-js +
// the session-recorder onto the main thread DURING the React boot, competing with
// vendor-react + the lazy JobBoard chunk in the LCP/TBT window (~336ms of recorder
// + array.js main-thread work measured on /cerca-lavoro-ticino/, Lighthouse #2350).
// It now runs in the deferred, consent-gated idle path in hooks/useUIState.ts
// alongside Analytics/Clarity/webVitals (FRO-329) — queued captures still flush via
// ensurePostHog(), so no events are lost.
// SEO helpers live in hooks/seoHelpers.ts — shared between App.tsx and extracted hooks.
import { updateMetaTags, trackSectionView } from '@/hooks/seoHelpers';
import { useTranslation, getCantonI18nParams, type Locale } from '@/services/i18n';
import { PasteLinkFooterLink } from '@/components/community/PasteLinkLine';
// Static-page path builders for footer SEO cross-links (Layer 2A — internal linking).
import { buildFuelTodayPath } from '@/build-plugins/fuelDailyData';
import { buildCurrentWeekPath, WEEKLY_EMPLOYERS_LOCALE_PREFIX, WEEKLY_EMPLOYERS_SECTION } from '@/build-plugins/weeklyEmployersData';
import { buildHubPath as buildJobMarketHubPath } from '@/build-plugins/jobMarketSnapshotData';
import { buildHealthPremiumsCantonPath } from '@/build-plugins/shared/healthPremiumsPaths';
import { HUB_SLUGS as SEO_HUB_SLUGS, FOOTER_TOP_SECTORS as SEO_FOOTER_TOP_SECTORS, FOOTER_TOP_CITIES as SEO_FOOTER_TOP_CITIES, HUB_SECTORS as SEO_HUB_SECTORS, hubSlugFor as seoHubSlugFor, svizzeraArticlesArchiveBasePaths as seoSvizzeraArticlesArchiveBasePaths, type HubLocale as SeoHubLocale } from '@/build-plugins/seoHubsData';
import { resolveCantonSection as resolveSeoCantonSection, legacyTiSectionRoot } from '@/build-plugins/shared/cantonSection';
import { SECTOR_HUB_KEYS, buildCantonSectorHubPath, type SectorHubKey } from '@/build-plugins/shared/jobSectorPaths';
import { pushRoute, buildPath, getSeoSection, AppRoute, parsePath, isApplicationConciergePath, isPasteLinkApplicationPath } from '@/services/router';
import type { ActiveTab, CalcolatoreSubTab, ConfrontiSubTab, FiscoSubTab, GuidaSubTab, VitaSubTab, StatsSubTab, BlogArticleId, GlossaryTermId } from '@/services/router';
import {
  afterRootCrossfade,
  removeOwnedStaticSnapshot,
  scheduleOwnedStaticSnapshotRemoval,
  shouldKeepStaticFallbackOutsideRoot,
  STATIC_SNAPSHOT_OWNER_ATTR,
  claimStaticSnapshot,
} from '@/services/staticFallbackHandoff';
import JobBoardSnapshotActions, { type JobBoardSnapshotTarget } from '@/components/community/JobBoardSnapshotActions';
import { shouldWaitForJobBoardLcp } from '@/services/initialPaintBootstrap';
import { NavigationContext } from '@/services/NavigationContext';
import type { NavigationContextType } from '@/services/NavigationContext';
import type { UserProfileData } from '@/components/pages/UserProfile';
import type { ContactPrefill } from '@/components/pages/ContactPage';
import { SubTabNav } from '@/components/navigation/SubTabNav';
import { MobileMenuButton, MobileMenuPanel, setMobileMenuOpen } from '@/components/navigation/MobileMenu';
import { PendingTab } from '@/components/navigation/PendingTab';
import { runAfterNextPaint } from '@/services/afterNextPaint';
import { MobileMenuLinks } from '@/components/navigation/MobileMenuLinks';
import { useEscapeToClose } from '@/components/shared/useEscapeToClose';
import { runWhenCalculatorIdle } from '@/services/calculatorQuiet';
import { RotatingItems } from '@/components/shared/RotatingItems';
import type { SubTabItem } from '@/components/navigation/SubTabNav';
import { ArticleSectionNavigation } from '@/components/navigation/ArticleSectionNav';
import {
 useAuth,
 getUserPhotoURL,
 getUserDisplayName,
 promptOneTap,
 cancelOneTap,
 getAuthEmail,
 getRestoredAuthUser,
 eagerAuth,
 renderGoogleButtonWithReadiness,
 signInWithLinkedIn,
 signInWithCustomAuthToken,
 exchangeLinkedInCode,
 saveUserProfileToFirestore,
 consumeAuthJobContext,
 consumeAuthAttributionContext,
 resolveAuthConsentSurface,
 jobGateSubscriberVariantFor,
 sanitizeAuthReturnPath,
} from '@/services/authService';
import {
 consumeLinkedInCallbackCode,
 getLinkedInFailureReturnPath,
 getLinkedInCallbackCopy,
 isLinkedInReturnToJob,
} from '@/services/linkedinReturn';
import {
 settleNewsletterAutologin,
 parseNewsletterAutologin,
 claimNewsletterAutologinAttempt,
 newsletterAutologinAttemptKey,
 NEWSLETTER_LINK_PARAMS,
} from '@/services/newsletterAutologinSignal';
import { decideAutologinSession } from '@/services/newsletterAutologinSession';
import { claimOneTapPrompt, ONETAP_PENDING_KEY, ONETAP_PROMPTED_KEY } from '@/services/oneTapPromptGate';
import { loadStoredUserProfile } from '@/services/userProfileStorage';
import { subscribeReaderEntitlement } from '@/services/readerEntitlement';
import { subscribeSavedJobsFirestore } from '@/services/savedJobsService';
import { syncJobSaveAuth } from '@/services/jobSaveGate';
import { useNewsletterAutologinInFlight } from '@/hooks/useNewsletterAutologinInFlight';
import {
 upsertNewsletterSubscriber as upsertNewsletterSubscriberRecord,
 normalizeNewsletterEmail,
 markNewsletterSubscribedLocally,
 recordNewsletterClick,
 recordNewsletterEvent,
 confirmNewsletterSubscription,
 clearNewsletterPendingLocally,
 isNewsletterOptedOut,
 unsubscribeNewsletterSubscriber,
 resubscribeNewsletterFromCredential,
} from '@/services/newsletterSubscribers';
import { consentProof } from '@/services/consentTexts';
// Icons used directly in App.tsx for tab navigation and UI chrome.
// NOTE: All lucide-react icons (including those only used by lazy components) are
// consolidated into a single 'vendor-icons' chunk via manualChunks in vite.config.ts.
// This eliminates 39+ tiny shared chunks that would each require a separate HTTP request.
import {
 Moon, Sun, Calculator, HelpCircle, BarChart2, PiggyBank, BookOpen, Facebook, Newspaper,
 ArrowRightLeft, Phone, Car, Heart, Building2, AlertTriangle, Layers, Briefcase,
 Sparkles, TrendingUp, MapPin, ShoppingCart, Euro, ClipboardList, Baby, Map,
 Home, Timer, Users, Calendar, Shield, Mountain, GraduationCap,
 LifeBuoy, Rocket, Mail, Bug, Sunrise, User as UserIcon, LogIn,
 FileText, Gift, Hammer, BookA, School, Database, Clock, Receipt, Languages, BarChart3,
 Banknote, Fuel, Scale, Loader2, ScrollText, Info, Send, Gavel
} from 'lucide-react';
import { TELEGRAM_CHANNEL_URL, isTelegramChannelConfigured } from '@/services/telegramChannel';
import { isSiteAdminUid } from '@/services/adminIdentity';
import { shouldHideSiteNavigation, useAdminShellVariant } from '@/components/admin/lib/adminShellVariant';
import { FOOTER_LINK_GROUP_CLASS } from '@/components/footer/footerLinkGroup';
import type { FuelStationMapPayload } from '@/components/pages/FuelStationMap';

import StaticPrefooterSlot from '@/components/shared/StaticPrefooterSlot';
import { StaticPageBody, StaticPageFrameProvider, StaticPageHeading, StaticPagePending, StaticPageTool, ToolSuspense, useServedPageFrame } from '@/components/shared/StaticPageFrame';
import { isReleasedStaticPage } from '@/services/staticPageFrame';
import SkeletonFallback, { SkeletonPageShell, SkeletonComparator, SkeletonGuide, SkeletonDashboard, SkeletonFisco, SkeletonStats, SkeletonBlog, SkeletonVita, SkeletonNewsTicker, SkeletonWeeklyFact, SkeletonInputCard, SkeletonFooterSlot } from '@/components/shared/Skeletons';

const LazyFallback = () => <SkeletonFallback />;
type CompanyFollowFollowup = {
 required: true;
 sourcePath: string | null;
 newsletterActive?: boolean;
};

const COMPANY_FOLLOWUP_COPY: Record<string, {
 title: string;
 body: string;
 retryBody: string;
 action: string;
 retry: string;
 close: string;
}> = {
 it: {
  title: 'Seguito aziendale da completare',
  body: 'Il tuo indirizzo è confermato, ma il seguito dell’azienda richiede ancora un’azione. Torna alla pagina di partenza per completarlo.',
  retryBody: 'Il seguito non è ancora stato salvato. Puoi riprovare ora oppure tornare alla pagina di partenza per completarlo.',
  action: 'Torna alla pagina e completa il seguito',
  retry: 'Riprova a salvare il seguito',
  close: 'Chiudi',
 },
 en: {
  title: 'Company follow-up to complete',
  body: 'Your address is confirmed, but the company follow-up still needs an action. Return to the source page to complete it.',
  retryBody: 'The follow-up has not been saved yet. You can retry now or return to the source page to complete it.',
  action: 'Return to the page and complete it',
  retry: 'Retry saving the follow-up',
  close: 'Close',
 },
 de: {
  title: 'Unternehmens-Follow-up abschliessen',
  body: 'Deine Adresse ist bestätigt, aber das Folgen dieses Unternehmens braucht noch eine Aktion. Kehre zur Ausgangsseite zurück.',
  retryBody: 'Das Follow-up wurde noch nicht gespeichert. Du kannst es erneut versuchen oder zur Ausgangsseite zurückkehren.',
  action: 'Zur Seite zurück und abschliessen',
  retry: 'Follow-up erneut speichern',
  close: 'Schliessen',
 },
 fr: {
  title: 'Suivi de l’entreprise à terminer',
  body: 'Votre adresse est confirmée, mais le suivi de l’entreprise nécessite encore une action. Retournez à la page d’origine.',
  retryBody: 'Le suivi n’est pas encore enregistré. Vous pouvez réessayer ou retourner à la page d’origine.',
  action: 'Retourner à la page et terminer',
  retry: 'Réessayer d’enregistrer le suivi',
  close: 'Fermer',
 },
};

/** Only local paths may be returned to from a server or local-storage marker. */
function safeCompanyFollowPath(value: unknown): string | null {
 const raw = String(value || '').trim();
 if (!raw) return null;
 if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
 if (typeof window === 'undefined') return null;
 try {
  const parsed = new URL(raw, window.location.origin);
  return parsed.origin === window.location.origin ? parsed.pathname || '/' : null;
 } catch {
  return null;
 }
}

const App: React.FC = () => {
 const { t, locale, revision: translationRevision } = useTranslation();
 const linkedInCallbackCopy = getLinkedInCallbackCopy(locale);
 const jobsNavLabel = JOBS_NAV_LABEL[locale];
 const companyFollowupCopy = COMPANY_FOLLOWUP_COPY[locale] || COMPANY_FOLLOWUP_COPY.it;
 const {
 user: authUser,
 loading: authLoading,
 signIn: googleSignIn,
 signInFacebook: facebookSignIn,
 signInEmail,
 } = useAuth();

 // True while a newsletter autologin code is being exchanged for a session.
 // Suppresses One Tap (and downstream auth gates) so newsletter visitors see
 // the linked content immediately instead of a redundant sign-in prompt.
 const newsletterAutologinInFlight = useNewsletterAutologinInFlight();

 // Read once: `innerWidth` makes the browser lay the page out on the spot, and
 // here it did so in the middle of every render of App.
 const [openedNarrow] = useState(() => typeof window === 'undefined' || shouldWaitForJobBoardLcp(window.innerWidth));

 // Navigation state: tabs, sub-tabs, deep links, popstate, SEO effects, etc.
 const {
 locationSearch,
 activeTab, adminSection, calcolatoreSubTab, confrontiSubTab, fiscoSubTab,
 guidaSubTab, vitaSubTab, pharmacyPath, statsSubTab,
 blogArticle, blogSection, swissArticle, cantonArticle, cantonTopic, blogPage, seoLanding, glossaryTerm, borderCrossing,
 jobSlug, author, taxReturnCountry, showApiStatus, notFoundPath,
 jobBoardFilterParams, staticOverlay, articleStaticFallbackKey, consumeStaticArticleListClick,
 setActiveTab, setCalcolatoreSubTab, setConfrontiSubTab, setFiscoSubTab,
 setGuidaSubTab, setVitaSubTab, setStatsSubTab,
 setBlogArticle, setBlogSection, setSwissArticle, setCantonArticle, setCantonTopic, setBlogPage, setSeoLanding, setGlossaryTerm, setBorderCrossing,
 setJobSlug, setAuthor, setTaxReturnCountry, setShowApiStatus,
 setNotFoundPath, setJobBoardFilterParams, setStaticOverlay,
 markStaticArticleReady, clearStaticArticleFallback,
 suppressNextRouteSyncForTabRef,
 handleTabChange: navHandleTabChange, handleSearchNavigate,
 } = useNavigationState();
 const currentArticleRoute = typeof window !== 'undefined'
  ? parsePath(window.location.pathname).route
  : null;
 const contextualPath = typeof window !== 'undefined' ? window.location.pathname : '/';

 // Each static panel has its own default-off flag. A single route-scoped effect
 // loads exactly one controller and one copy of the public feed.
 useEffect(() => {
  const chiassoPage = CHIASSO_ROAD_EVENTS_PAGE_PATHS.has(contextualPath);
  const gottardoPage = getGottardoTrafficLocale(contextualPath) !== null;
  if (!chiassoPage && !gottardoPage) return;
  const selector = chiassoPage ? '[data-chiasso-road-events-panel]' : '[data-gottardo-road-events-panel]';
  const panel = document.querySelector<HTMLElement>(selector);
  if (!panel) return;
  const locale = panel.dataset.roadEventsLocale;
  if (locale !== 'it' && locale !== 'en' && locale !== 'de' && locale !== 'fr') return;
  let cancelled = false;
  let stop: (() => void) | undefined;
  const loadPanel = chiassoPage
   ? import('@/services/chiassoRoadEventsPanel').then(({ loadChiassoRoadEventsPanel }) =>
      cancelled ? () => {} : loadChiassoRoadEventsPanel(panel, locale, { isActive: () => !cancelled }))
   : import('@/services/gottardoRoadEventsPanel').then(({ loadGottardoRoadEventsPanel }) =>
      cancelled ? () => {} : loadGottardoRoadEventsPanel(panel, locale, { isActive: () => !cancelled }));
  void loadPanel.then((cleanup) => {
   if (cancelled) cleanup();
   else stop = cleanup;
  }).catch(() => {
   // The optional panel must never affect the static page.
  });
  return () => {
   cancelled = true;
   stop?.();
  };
 }, [contextualPath]);
 // What the served HTML of this very page already showed (H1, copy, FAQ, cards).
 const servedPageFrame = useServedPageFrame(contextualPath, JSON.stringify([
  activeTab,
  ({ calculator: calcolatoreSubTab, confronti: confrontiSubTab, fisco: fiscoSubTab, guida: guidaSubTab, vita: vitaSubTab, stats: statsSubTab } as Partial<Record<ActiveTab, string>>)[activeTab],
  activeTab === 'blog'
   ? [blogSection, blogArticle, swissArticle, cantonArticle, cantonTopic, blogPage]
   : [borderCrossing, taxReturnCountry, pharmacyPath, glossaryTerm],
 ]));
 const staticPageFrame = notFoundPath ? null : servedPageFrame;
 // Above that copy the section menu moved the whole page down by its 70px.
 const sectionMenuHost = staticOverlay && isReleasedStaticPage(contextualPath) ? document.getElementById('footer-root') : null;
 const placeSectionMenu = (menu: React.ReactNode) => (sectionMenuHost ? createPortal(menu, sectionMenuHost) : menu);
 const keepJobBoardSnapshotOutsideRoot = typeof window === 'undefined'
  || activeTab === 'job-board'
  || openedNarrow;
 const isArticleDetailForAuth = activeTab === 'blog' && Boolean(
  blogArticle || swissArticle || cantonArticle || articleStaticFallbackKey
  || currentArticleRoute?.blogSlug || currentArticleRoute?.blogArticle
  || currentArticleRoute?.swissSlug || currentArticleRoute?.swissArticle
  || currentArticleRoute?.cantonSlug || currentArticleRoute?.cantonArticle
  || (typeof document !== 'undefined'
   && document.querySelector('main.seo-static-content article.ft-blog-article')),
 );

 // A direct canton hub already contains a complete corpus-rendered body. Keep
 // that body visible until the version-matched HTTP payload has painted the
 // React equivalent; this makes the hydration handoff atomic and avoids both
 // a blank frame and a layout shift on slow mobile connections.
 const [cantonTopicReadyKey, setCantonTopicReadyKey] = useState<string | null>(null);
 // Same release rule as the article: never while the mount's fade still has
 // #root transparent. A key that lands late simply no longer matches the route.
 const markCantonTopicReady = useCallback((key: string) => {
   afterRootCrossfade(() => setCantonTopicReadyKey(key));
 }, []);
 const [jobBoardSnapshotReadyPath, setJobBoardSnapshotReadyPath] = useState<string | null>(null);
 const cantonTopicRouteKey = blogSection.startsWith('canton-') && cantonTopic
   ? `${blogSection}:${cantonTopic}:${locale}`
   : null;
 const cantonTopicStaticFallback = !!cantonTopicRouteKey
   && cantonTopicReadyKey !== cantonTopicRouteKey
   && shouldKeepStaticFallbackOutsideRoot(
     { activeTab: 'blog', blogSection, cantonTopic: cantonTopic || undefined, staticOverlay },
     'canton-topic',
     typeof document !== 'undefined' && !!document.querySelector('main.seo-static-content'),
   );
 const cantonTopicDeferUntilReady = cantonTopicStaticFallback
   && typeof document !== 'undefined'
   && !!document.querySelector('main.seo-static-content');
 const articleStaticFallback = !!articleStaticFallbackKey;
 const jobBoardStaticFallbackNode = typeof document !== 'undefined'
   ? document.querySelector<HTMLElement>('main.seo-static-content.job-board-static-content')
   : null;
 const jobBoardSnapshotShouldDelayRemoval = shouldKeepStaticFallbackOutsideRoot(
   currentArticleRoute ?? { activeTab: 'calculator' },
   'job-board',
   true,
   { keepJobBoardOutsideRoot: keepJobBoardSnapshotOutsideRoot },
 );
 const jobBoardStaticFallback = jobBoardSnapshotReadyPath !== contextualPath
   && !!jobBoardStaticFallbackNode
   && !document.getElementById('root')?.contains(jobBoardStaticFallbackNode)
   && jobBoardSnapshotShouldDelayRemoval;
 // A static snapshot (article, or canton topic hub) still owns the body. On a
 // SPA handoff the React <main> has to mount to load and announce readiness,
 // but until then it must take no space and paint nothing: left in the flow it
 // pushed the snapshot down by its own padding and showed the "last updated"
 // line above it (0.05 of layout shift on a desktop article, and 0.86 more when
 // that line jumped below the article at the swap). Cold frontaliere articles
 // stay in staticOverlay mode and skip this duplicate main entirely.
 const staticSnapshotOwnsBody = articleStaticFallback || cantonTopicStaticFallback || jobBoardStaticFallback;
 // The release the reader asked for, from wherever they are on the page: with a
 // control above the listing (`target` is where to take them) or with the URL.
 const snapshotTargetRef = useRef<JobBoardSnapshotTarget | null>(null);
 const openJobBoardFromSnapshot = useCallback((target?: JobBoardSnapshotTarget) => {
   if (!jobBoardStaticFallback) return;
   snapshotTargetRef.current = target ?? null;
   afterRootCrossfade(() => startTransition(() => setJobBoardSnapshotReadyPath(contextualPath)));
 }, [contextualPath, jobBoardStaticFallback]);
 // Who is reading the static listing gets what the app adds to its cards once
 // they act on the page: not before, to leave the first paint alone.
 const [jobBoardSnapshotEngaged, setJobBoardSnapshotEngaged] = useState(false);
 useEffect(() => {
   if (!jobBoardStaticFallback || jobBoardSnapshotEngaged) return;
   const events = ['pointerdown', 'wheel', 'keydown'] as const;
   const engage = () => setJobBoardSnapshotEngaged(true);
   for (const type of events) document.addEventListener(type, engage, { capture: true, passive: true });
   return () => {
     for (const type of events) document.removeEventListener(type, engage, { capture: true });
   };
 }, [jobBoardStaticFallback, jobBoardSnapshotEngaged]);
 const contextualConversion = useMemo(
  () => getContextualConversionContext(contextualPath, locale),
  [contextualPath, locale],
 );

 // UI state: dark mode, translations, deferred widgets, analytics init
 const { isDarkMode, isFocusMode, showDeferredHomeWidgets, translationsReady, toggleTheme, setIsFocusMode } = useUIState(activeTab);
 const showGamificationPopups = canShowGamificationPopups(authUser);
 const adminShellVariant = useAdminShellVariant(activeTab === 'admin');
 const hideSiteNavigation = shouldHideSiteNavigation(activeTab, adminShellVariant);
 const [autoAdOverlayClearance, setAutoAdOverlayClearance] = useState(() => getAutoAdOverlayClearance());
 useEffect(() => subscribeToAutoAdOverlay(setAutoAdOverlayClearance), []);
 // Keeps floating third-party overlays (AdSense ad-intents chip) off the
 // sticky nav by moving them just below it — never hiding them (#7).
 const mainNavRef = useRef<HTMLElement>(null);
 useEffect(() => (mainNavRef.current ? installNavOverlayGuard(mainNavRef.current) : undefined), []);
 useSeoPageTracking();
 useMetaPixelPageView(authUser);
 // One GA4 `ad_page_diag` per page view (services/adPageDiag.ts); on static
 // pages the AdSense loader owns the first one and this takes over on navigation.
 useAdPageDiag();
 // Asks again, with Google's own message, a visitor who refused ad cookies;
 // off unless Remote Config turns it on (services/adsConsentReprompt.ts).
 useAdsConsentReprompt(newsletterAutologinInFlight);
 // "This person came back to the site" — the single fact a decayed job alert
 // needs to come back to life (#5705, owner's decision of 2026-08-14). Records
 // only; the sender decides, and refuses on seven grounds. One write per browser
 // per day, deferred to idle, and a no-op for an unidentified session.
 useJobAlertReturnVisit(authUser);

 // Thin-shell feedback signal (artifact-shrink Fase 1). Build emits
 // `window.__THIN_SHELL__ = 1` on the thinned variant of a static page
 // (currently: previousSlug bridges that have zero traffic per the build
 // gate). Fire one event on mount so the hourly workflow
 // refresh-thin-promotions.yml can lift the URL back into the "full" set
 // on its next refresh. Single-shot per page-load — uses a window flag
 // gate to dedup if React StrictMode double-mounts the component.
 // Blog hero images load from jsDelivr (CDN). If it's unreachable, swap the
 // failing <img> to its raw.githubusercontent fallback (same SHA).
 useEffect(() => { installBlogImageCdnFallback(); }, []);

 // Google's own Auto Ad containers hold ~280px each even when the ad request
 // never comes back (no `data-ad-status`, no iframe) — the case neither CSS
 // collapse rule can express. Give that space back after the same fill budget
 // our own slots use. See services/autoAdCollapse.ts.
 //
 // Imported dynamically: it pulls the slot registry (for the shared fill
 // budget) and the bot patterns, and none of that belongs in the entry chunk
 // for work that cannot start before adsbygoogle.js has injected a container.
 useEffect(() => {
 let teardown: (() => void) | null = null;
 let cancelled = false;
 import('@/services/autoAdCollapse')
 .then(({ installAutoAdCollapse }) => { if (!cancelled) teardown = installAutoAdCollapse(); })
 .catch(() => { /* ads are best-effort; a failed chunk must not break the app */ });
 return () => { cancelled = true; teardown?.(); };
 }, []);

 // Version badge commit hash — fetched at runtime (services/buildInfo.ts)
 // instead of a Vite `define`. Baking it into the bundle put a fresh value in
 // the entry every build → ~100% deploy churn.
 // Only once the footer badge is on screen: an unconditional fetch at mount made
 // /commit-hash.txt the most requested URL of the site (698k/week, 94% from
 // JS-rendering crawlers that never read the badge).
 const [commitHash, setCommitHash] = useState('');
 const commitBadgeRef = useRef<HTMLAnchorElement>(null);
 useEffect(() => {
 const badge = commitBadgeRef.current;
 if (!badge || typeof IntersectionObserver === 'undefined') return;
 let alive = true;
 const observer = new IntersectionObserver(([entry]) => {
 if (!entry?.isIntersecting) return;
 observer.disconnect();
 fetchCommitHash().then((hash) => { if (alive && hash) setCommitHash(hash); });
 });
 observer.observe(badge);
 return () => { alive = false; observer.disconnect(); };
 }, []);

 useEffect(() => {
 if (typeof window === 'undefined') return;
 const w = window as unknown as { __THIN_SHELL__?: number; __THIN_SHELL_REPORTED__?: number };
 if (!w.__THIN_SHELL__) return;
 if (w.__THIN_SHELL_REPORTED__) return;
 w.__THIN_SHELL_REPORTED__ = 1;
 const path = window.location.pathname;
 // Heuristic classifier mirroring the build-side urlClass buckets used
 // by trafficEvidenceFilter. Kept inline (no shared module) since the
 // hourly fetcher classifies server-side via the same prefixes — see
 // scripts/fetch-thin-page-promotions.mjs.
 //
 // gsc-keyword-landing URLs live under
 // `/<canton-section>/(ricerca|search|suche|recherche)-<slug>/` where
 // <canton-section> is one of cerca-lavoro-X / find-jobs-X / jobs-im-X
 // / jobs-in-X / trouver-emploi-X. Match before previousSlug so the
 // search-slug pattern wins (a previousSlug for a job named
 // `ricerca-X` is rare; the route-prefix check is more specific).
 const isJobSection = /^\/(?:cerca-lavoro|en\/find-jobs|de\/jobs-(?:in|im)|fr\/trouver-emploi)-[a-z-]+\//;
 const searchLeaf = /^\/(?:cerca-lavoro|en\/find-jobs|de\/jobs-(?:in|im)|fr\/trouver-emploi)-[a-z-]+\/(?:ricerca|search|suche|recherche)-/;
 const urlClass = searchLeaf.test(path)
 ? 'gsc-keyword-landing'
 : isJobSection.test(path)
 ? 'previousSlug'  // active/bridge/soft share this shape; tag as previousSlug for promotion routing
 : /^\/(ricerca|en\/search-cluster|de\/such-cluster|fr\/recherche-cluster)\//.test(path)
 ? 'cluster'
 : 'unknown';
 try {
 Analytics.trackEvent('thin_page_view', { page_path: path, url_class: urlClass });
 } catch {
 // Analytics failures must never break SPA mount.
 }
 }, []);

 // SPA-over-static takeover: build-time SEO pages emit `<main class="seo-static-content">`
 // OUTSIDE `#root` as the crawler-facing fallback. When the URL resolves to a real SPA
 // route (i.e. NOT staticOverlay), the React `<main id="main-content">` mounts inside
 // `#root` AND the static body still sits in the DOM — both visible at once. Hide the
 // static fallback so the hydrated SPA view is what the user sees, while crawlers (no JS)
 // continue to receive the original HTML. Restore on cleanup if the route flips back to
 // a staticOverlay variant during client-side navigation. See CLAUDE.md rule #14.
 //
 // Use useLayoutEffect (not useEffect) so the display toggle happens synchronously
 // before the browser paints the first hydrated frame. Otherwise the static SEO body
 // is briefly visible after hydration, then collapsed → a ~500px upward shift on
 // every SPA-route page that has a static fallback. Measured CLS = 0.59 on
 // /cerca-lavoro-ticino/ (2026-05-27 desktop). On the server pass useLayoutEffect
 // falls back to a no-op, which is fine — the toggle is purely a client concern.
 // `main.cluster-seo-prose` is the same handoff for the related-search
 // cluster family (relatedSearchClustersPlugin) and the bridge prose pages:
 // its body is now visible pre-hydration (the #1249 clip-rect hid it from
 // users entirely, leaving these landings blank until the SPA painted —
 // FCP ~4s on a fast desktop), so it must join the same pre-paint toggle
 // or it would duplicate the hydrated JobBoard below the SPA view.
 // The hide MUST be inline `!important`: index.css carries
 // `main:not(...) { display: block !important; }` (AdSense side-rail layout
 // guard) and any !important display rule silently beats a plain inline
 // `display:none` — observed live on /fr/.../recherche-* (static body
 // visible below the hydrated JobBoard despite the inline style being set).
 useLayoutEffect(() => {
   const cancelPendingSnapshotReleases: Array<() => void> = [];
   const staticMains = document.querySelectorAll<HTMLElement>('main.seo-static-content, main.cluster-seo-prose');
   for (const staticMain of staticMains) {
     // A plate-auction fallback is owned by the plate-auction route only. If
     // navigation lands on another static overlay, the old main can still be
     // present for one render while the route state and the DOM settle; never
     // reveal that stale snapshot alongside the destination page.
     const isPlateAuctionStatic = staticMain.classList.contains('plate-auction-static');
     if (isPlateAuctionStatic && activeTab !== 'plate-auctions') {
       staticMain.style.setProperty('display', 'none', 'important');
       continue;
     }
     // Plate-auction pages have a real interactive equivalent. Keep their
     // crawl-facing snapshot visible until the page validates the live feed;
     // this prevents a failed API request from replacing useful static data
     // with an empty error shell. PlateAuctionsPage completes the handshake
     // after a schema-valid snapshot and hides this sibling synchronously.
     if (isPlateAuctionStatic
       && !document.documentElement.hasAttribute('data-plate-auctions-live')) {
       staticMain.style.removeProperty('display');
       continue;
     }
 // An article, canton topic hub, and bare canton/aggregate job board have React
 // equivalents, but their first HTML is the useful snapshot. Do not take that
     // snapshot away until the SPA view has rendered (for the hub: the runtime
     // payload with the matching edge commit); on a soft navigation the old
     // static main has already been removed, so the React loading shell is
     // allowed to own the viewport.
     if (staticSnapshotOwnsBody) {
       staticMain.style.removeProperty('display');
       claimStaticSnapshot(staticMain);
       continue;
     }
     // The SPA view took over in this very commit: the snapshot that owned
     // the body goes, for good (see removeOwnedStaticSnapshot).
     if (staticMain.hasAttribute(STATIC_SNAPSHOT_OWNER_ATTR) && !staticOverlay) {
       if (staticMain.classList.contains('job-board-static-content')
         && jobBoardSnapshotShouldDelayRemoval) {
         cancelPendingSnapshotReleases.push(scheduleOwnedStaticSnapshotRemoval(staticMain));
       } else {
         removeOwnedStaticSnapshot(staticMain);
       }
       continue;
     }
     if (staticOverlay) {
       staticMain.style.removeProperty('display');
     } else {
       staticMain.style.setProperty('display', 'none', 'important');
     }
   }
   return () => {
     for (const cancel of cancelPendingSnapshotReleases) cancel();
   };
 }, [activeTab, jobBoardSnapshotShouldDelayRemoval, staticSnapshotOwnsBody, staticOverlay]);

 // After the handoff above: the board is in the flow, take the reader to it. The
 // focus goes to the block, not to the search field, so no keyboard covers it.
 useLayoutEffect(() => {
   const target = snapshotTargetRef.current;
   if (!target || jobBoardStaticFallback) return;
   snapshotTargetRef.current = null;
   const block = document.getElementById(`job-board-${target}`);
   if (!block) {
     window.scrollTo({ top: 0, behavior: 'instant' });
     return;
   }
   block.scrollIntoView({ block: 'start', behavior: 'instant' });
   block.focus({ preventScroll: true });
 }, [jobBoardStaticFallback]);

 // Expired soft-landings use the same outside-#root contract as the other
 // static SEO pages, but keep a dedicated marker because their body is an
 // article nested inside the static main. Keep the matching initial body
 // mounted (and hidden by the generic handoff above) until the expired-job
 // hook has had a chance to consume window.__EXPIRED_JOB_DATA__; remove it
 // before paint when the visitor soft-navigates away (or when a different
 // static page is reached), otherwise the archived offer could reappear below
 // a later SPA route.
 useLayoutEffect(() => {
   const currentPath = contextualPath;
   const expiredStaticBodyFound = document.querySelector('main[data-expired-static-body]') !== null;
   for (const staticBody of document.querySelectorAll<HTMLElement>('main[data-expired-static-body]')) {
     if (staticBody.dataset.expiredStaticPath !== currentPath) {
       staticBody.remove();
     } else if (!staticOverlay) {
       // Do not remove the initial static body before useExpiredJob's passive
       // effect reads the build seed. The body is already hidden by the
       // generic static-main handoff, so keeping this DOM node has no visual
       // cost and lets the seed guard distinguish initial load from back/away
       // navigation. A later path change removes it synchronously.
       staticBody.style.setProperty('display', 'none', 'important');
     } else {
       // The generic static-main handoff removes its inline display property;
       // expired pages intentionally restore block layout because their child
       // article owns the original full-width shell geometry.
       staticBody.style.setProperty('display', 'block');
     }
   }
   // The no-JS footer is kept in the static HTML for crawlers and disabled-JS
   // visitors. React owns the same flow slot after mount, so discard only the
   // marked static copy before the portal paints its live footer.
   if (staticOverlay || expiredStaticBodyFound) {
     for (const staticFooter of document.querySelectorAll<HTMLElement>('#footer-root > footer[data-static-footer]')) {
       staticFooter.remove();
     }
   }
 }, [contextualPath, staticOverlay]);

 // Static sub-nav deduplication: build plugins (staticPagesPlugin via
 // `renderHubChromeSplit`) ship a server-rendered `<nav class="seo-hub-subnav">`
 // as a BODY-DIRECT sibling of `main.seo-static-content` so the sub-nav is on
 // screen during first paint (before the JS bundle hydrates). After hydration,
 // the SPA always renders its own interactive `<SubTabNav>` nested inside the
 // App tree (App.tsx:1976+), so the build-time copy becomes a visible duplicate
 // — one bar at top, one mid-page. Remove every `nav.seo-hub-subnav` that is a
 // direct child of `<body>` once React has mounted; the SPA's own copy lives
 // inside the App wrapper (deeper than body) and is untouched.
 // See CLAUDE.md rule #14.
 // Use useLayoutEffect to remove the duplicate before paint — same reasoning
 // as the staticOverlay toggle above: a post-paint removal causes the SPA
 // sub-nav (and everything below it) to shift upward by the static nav's height.
 useLayoutEffect(() => {
   const body = document.body;
   if (!body) return;
   // The job board draws no SubTabNav of its own: on its static pages the served
   // bar is the only one, and removing it pulled the whole page up by 69px.
   if (activeTab === 'job-board' && staticOverlay) return;
   for (const nav of Array.from(body.children)) {
     if (nav.tagName === 'NAV' && (nav as HTMLElement).classList.contains('seo-hub-subnav')) {
       nav.remove();
     }
   }
 }, [activeTab, staticOverlay]);
 // Runtime kill-switches (Firebase Remote Config) for the 5 SEO feature link
 // surfaces. When a flag is flipped to true in the RC console, every SPA link
 // to that feature is hidden within ~1 minute (RC cache). Default-safe:
 // defaults to false on RC failure so links stay SHOWN.
 const killSwitches = useKillSwitches();

 const { inputs, setInputs, setInputsAutomatic, applyProfileInputs, result, setResult, handleCalculate, urlHydrated } = useSimulationState(
 activeTab,
 seoLanding,
 // The result is on screen in the calculator and prefills the renovation comparator.
 activeTab === 'calculator' || (activeTab === 'confronti' && confrontiSubTab === 'renovation'),
 );
 const deferredResult = useDeferredValue(result);
 // The deferred value is useful after an existing result changes, but it must
 // not hide the first result forever when the transition is starved by other
 // startup work. Keep the old deferred value for subsequent edits and fall
 // back to the raw value only while no deferred result exists yet.
 const visibleResult = deferredResult ?? result;
 const isResultStale = deferredResult !== result && deferredResult !== null;

 // Wrap the hook's handleTabChange to also close the mobile menu
 const pendingTabRef = useRef<ActiveTab | null>(null);
 const handleTabChange = useCallback((tab: ActiveTab) => {
 setMobileMenuOpen(false);
 // Address, view and scroll still change together, but after the tap has been
 // painted: in the click itself the new section rendered and laid out before
 // the browser could show anything. Two quick taps: the last one wins.
 pendingTabRef.current = tab;
 runAfterNextPaint(() => {
  const next = pendingTabRef.current;
  if (!next) return;
  pendingTabRef.current = null;
  navHandleTabChange(next);
 });
 }, [navHandleTabChange]);

 const [scopedUserProfile, setScopedUserProfile] = useState<{ uid: string | null; profile: UserProfileData | null }>({ uid: null, profile: null });
 const userProfile = scopedUserProfile.uid === (authUser?.uid ?? null) ? scopedUserProfile.profile : null;
 const profileAppliedInputsRef = useRef<{ uid: string | null; values: Partial<SimulationInputs> } | null>(null);
 const [contactPrefill, setContactPrefill] = useState<ContactPrefill | null>(null);
 const [enablePersonalization, setEnablePersonalization] = useState(false);
 const [enableApplicationIntentRanking, setEnableApplicationIntentRanking] = useState(false);
 const [behaviorHydrationRevision, setBehaviorHydrationRevision] = useState(0);
 const [adminGoogleButtonReady, setAdminGoogleButtonReady] = useState(false);
 const adminGoogleButtonRef = useRef<HTMLDivElement | null>(null);
 const [linkedInCallbackProcessing, setLinkedInCallbackProcessing] = useState(false);
 const [linkedInCallbackError, setLinkedInCallbackError] = useState(false);
 const [linkedInCallbackReturnPath, setLinkedInCallbackReturnPath] = useState<string | null>(null);
 const [linkedInCallbackReturnIsJob, setLinkedInCallbackReturnIsJob] = useState(false);

 // Load user profile for prefilling simulator inputs (deferred to idle)
 // Skipped when URL params already hydrated the inputs
 useLayoutEffect(() => {
 const nextUid = authUser?.uid ?? null;
 const previousPrefill = profileAppliedInputsRef.current;
 if (previousPrefill && previousPrefill.uid !== nextUid) {
  profileAppliedInputsRef.current = null;
  setInputsAutomatic(prev => {
   const next = { ...prev };
   for (const key of Object.keys(previousPrefill.values) as Array<keyof SimulationInputs>) {
    if (Object.is(prev[key], previousPrefill.values[key])) {
     (next as unknown as Record<string, unknown>)[key] = DEFAULT_INPUTS[key];
    }
   }
   return next;
  });
 }
 setScopedUserProfile({ uid: nextUid, profile: null });
 setResult(null);
 let cancelled = false;
 let idleRequest: number | null = null;
 let timeoutRequest: ReturnType<typeof setTimeout> | null = null;
 const loadProfile = async () => {
 // If URL params set the inputs, don't overwrite with profile
 if (cancelled || urlHydrated.current) return;
 // Nothing to prefill for an anonymous visitor without a stored profile: the
 // state above is already the final one, and the two chunks below stay unloaded.
 if (!authUser?.uid && !loadStoredUserProfile(null)) return;
 try {
 const [{ loadUserProfile, profileToSimInputs }, { loadUserProfile: loadPrivateUserProfile }] = await Promise.all([
  import('@/components/pages/UserProfile'),
  import('@/services/profileFirestore'),
 ]);
 if (cancelled) return;
 let profile = loadUserProfile(authUser?.uid);
 let hasData = Boolean(profile.familySituation || profile.children || profile.age || profile.frontaliereType);
 if (!hasData && authUser?.uid) {
  const privateProfile = await loadPrivateUserProfile(authUser.uid);
  if (cancelled) return;
  if (privateProfile) {
   profile = { ...profile, ...privateProfile } as UserProfileData;
   hasData = Boolean(profile.familySituation || profile.children || profile.age || profile.frontaliereType);
  }
 }
 if (cancelled) return;
 setScopedUserProfile({ uid: authUser?.uid ?? null, profile: hasData ? profile : null });
 if (hasData) {
  const prefilled = profileToSimInputs(profile);
  if (Object.keys(prefilled).length > 0) {
   profileAppliedInputsRef.current = { uid: authUser?.uid ?? null, values: prefilled };
   applyProfileInputs(prev => ({ ...prev, ...prefilled }));
  }
 }
 } catch (e) { reportCaughtError(e, 'app.loadUserProfile'); }
 };
 const idleWindow = window as Window & {
 requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
 cancelIdleCallback?: (handle: number) => void;
 };
 if (typeof idleWindow.requestIdleCallback === 'function') {
 idleRequest = idleWindow.requestIdleCallback(() => { void loadProfile(); }, { timeout: 4000 });
 } else {
 timeoutRequest = setTimeout(() => { void loadProfile(); }, 2000);
 }
 // Listen for profile updates via storage events
 const onStorage = (e: StorageEvent) => {
 if (e.key === userProfileStorageKey(authUser?.uid) && e.newValue) {
 try {
 const updated = JSON.parse(e.newValue) as UserProfileData;
 setScopedUserProfile({ uid: authUser?.uid ?? null, profile: updated });
 } catch { /* ignore */ }
 }
 };
 window.addEventListener('storage', onStorage);
 return () => {
  cancelled = true;
  if (idleRequest != null) idleWindow.cancelIdleCallback?.(idleRequest);
  if (timeoutRequest != null) clearTimeout(timeoutRequest);
  window.removeEventListener('storage', onStorage);
 };
 }, [authUser?.uid]);

 // Auto-login via HMAC autologin code or legacy custom token in newsletter URL
 useEffect(() => {
 // Newsletter credential params (`ac`/`ne`/…) are stripped from the URL only
 // AFTER the autologin exchange resolves (see `finally`) — never before the
 // await — so a mid-flight reload (e.g. authService's lazyRetry chunk-reload)
 // preserves them and the autologin retries on the next load instead of
 // dropping the user as anonymous, which silently kills the job-alert toast
 // (a logged-out visitor fails the prompt's `userId`/`userEmail` guard).
 let shouldStripNewsletterParams = false;
 let ownsAutologinAttempt = false;
 let cleanupBlocked = false;
 let claimedAttemptKey: string | null = null;
 (async () => {
 try {
 const url = new URL(window.location.href);
 // Shared parser owns the credential/email param names (ac, at/authToken,
 // ne/newsletter_email/email) so this effect and the in-flight signal can
 // never drift — see services/newsletterAutologinSignal.ts.
 const { code: autologinCode, legacyToken: legacyAuthToken, email: rawEmail, action } =
 parseNewsletterAutologin(url.searchParams);

 // Skip if there's a newsletter action — the action handler owns auth + URL.
 if (action === 'unsubscribe' || action === 'resubscribe' || action === 'confirm_newsletter') return;

 // From here this effect owns the URL cleanup; defer the strip to `finally`
 // so it never races the async exchange below.
 shouldStripNewsletterParams = NEWSLETTER_LINK_PARAMS.some(p => url.searchParams.has(p));

 // Normalize the recipient email read by the shared parser.
 const email = normalizeNewsletterEmail(rawEmail);
 const assistedApplicationOrderId = url.searchParams.get('assisted_application_order_id');
 const applicationConciergeServiceId = url.searchParams.get('application_concierge_service_id');

 if (!autologinCode && !legacyAuthToken) return;
 if (!email || !email.includes('@')) return;

 // Claim the exchange once per credential-bearing URL. React StrictMode and
 // static-to-live remounts can run this effect twice; only the owner emits
 // attempt/outcome markers, while both effects await the same auth result.
 const attemptKey = newsletterAutologinAttemptKey(url.searchParams);
 if (!attemptKey) return;
 claimedAttemptKey = attemptKey;
 const autologinAttempt = claimNewsletterAutologinAttempt(attemptKey, async () => {
  if (!assistedApplicationOrderId && !applicationConciergeServiceId) {
   const session = decideAutologinSession({
    pathname: url.pathname,
    currentUser: await getRestoredAuthUser(),
    linkEmail: email,
    code: autologinCode,
   });
   if (session !== 'exchange') return session;
  }
  let user = null;
  if (autologinCode) {
   // New flow: exchange HMAC code for a fresh custom token via Cloud Function
   const { exchangeNewsletterAuthCode } = await import('@/services/newsletterSubscribers');
   const result = await exchangeNewsletterAuthCode(email, autologinCode, assistedApplicationOrderId, applicationConciergeServiceId);
   if (result.success && result.authToken) {
    user = await signInWithCustomAuthToken(result.authToken);
   }
  } else if (legacyAuthToken) {
   // Legacy flow: direct sign-in with pre-generated custom token (may be expired)
   user = await signInWithCustomAuthToken(legacyAuthToken);
  }
  return user;
 });
 ownsAutologinAttempt = autologinAttempt.owner;
 cleanupBlocked = !autologinAttempt.accepted;
 if (autologinAttempt.owner) {
  // Emit an attempt marker before the async exchange so an aborted exchange
  // (page reload mid-flight) stays countable: attempts − success − failed −
  // error = aborted autologins.
  Analytics.trackUIInteraction('newsletter', 'autologin', autologinCode ? 'hmac_code' : 'legacy_token', 'attempt');
 }

 const user = await autologinAttempt.promise;
 if (autologinAttempt.owner && (user === 'kept_session' || user === 'already_signed_in')) {
  Analytics.trackUIInteraction('newsletter', 'autologin', autologinCode ? 'hmac_code' : 'legacy_token', user);
 } else if (autologinAttempt.owner) {
  // The outcome is telemetry-only and must not be dropped when the effect's
  // component is remounted while Firebase finishes the auth exchange. The
  // single-flight claim above prevents duplicate terminal markers.
  Analytics.trackUIInteraction('newsletter', 'autologin', autologinCode ? 'hmac_code' : 'legacy_token', user ? 'success' : 'failed');
 }
 } catch (error) {
 reportCaughtError(error, 'app.newsletterAutologin');
 if (ownsAutologinAttempt) {
  Analytics.trackUIInteraction('newsletter', 'autologin', 'error');
 }
 } finally {
 // Strip newsletter credential params now that the exchange has resolved
 // (success or failure) — deferred from before the await so an interrupted
 // load keeps `ac`/`ne` for a retry. No-op for excluded actions (flag stays
 // false) and when the URL never carried them.
 if (!cleanupBlocked && shouldStripNewsletterParams) {
 try {
 const u = new URL(window.location.href);
 const currentAttemptKey = newsletterAutologinAttemptKey(u.searchParams);
  if (!claimedAttemptKey || currentAttemptKey === claimedAttemptKey) {
   for (const p of NEWSLETTER_LINK_PARAMS) u.searchParams.delete(p);
   window.history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
  }
 } catch { /* replaceState unavailable */ }
 }
 // Re-enable sign-in affordances (One Tap, auth gates) once the exchange
 // resolves — success or failure. Idempotent + no-op when never in flight.
 if (ownsAutologinAttempt || (!claimedAttemptKey && !cleanupBlocked)) {
  settleNewsletterAutologin();
 }
 }
 })();
 }, []);

 // LinkedIn OAuth2 callback handler — processes ?code=XXX&state=YYY returned by LinkedIn.
 // Expected path is /auth/linkedin/callback (restored client-side via sessionStorage after
 // GitHub Pages' static callback page redirects to /). If the sessionStorage restoration fails
 // (browser-specific quirks have been observed), the user lands on / with the query preserved.
 // We detect the LinkedIn callback by (code|error)+state where state decodes to a path — our
 // encoding signature — so the handler fires regardless of which pathname the browser ended up on.
 useEffect(() => {
 let cancelled = false;
 let decodedReturnPath: string | null = null;
 (async () => {
 try {
 const currentUrl = new URL(window.location.href);
 const urlCode = currentUrl.searchParams.get('code');
 const state = currentUrl.searchParams.get('state');
 const errorParam = currentUrl.searchParams.get('error');
 const bootstrapState = currentUrl.searchParams.get('fr_linkedin_callback');
 const bootstrapPending = bootstrapState === 'pending';
 const bootstrapUnavailable = bootstrapState === 'unavailable';

 // LinkedIn always returns a `state` param because we always send one.
 // Absence of state → not our callback, bail early.
 if (!state) return;

 // Guard against accidental triggering on unrelated ?code=&state= params:
 // our state is always encodeURIComponent(path) — so it must decode to a
 // string starting with `/`. If it doesn't, this isn't our callback.
 let decodedState: string;
 try {
 decodedState = decodeURIComponent(state);
 } catch {
 return;
 }
 if (!decodedState.startsWith('/')) return;
 // Same-origin paths only: `//host` or `/\host` would make the final
 // location.replace an open redirect.
 if (!sanitizeAuthReturnPath(decodedState)) return;
 decodedReturnPath = decodedState;

 // Only handle on expected callback path OR on root (fallback when the
 // sessionStorage-based SPA restoration from /auth/linkedin/callback/ fails).
 const path = currentUrl.pathname.replace(/\/+$/, '') || '/';
 if (path !== '/auth/linkedin/callback' && path !== '/') return;

 // index.html removes the one-use code before analytics bootstraps and
 // parks it here. Consume it before awaiting anything so remounts cannot
 // exchange the same code twice.
 const storedCode = bootstrapPending || bootstrapUnavailable
  ? consumeLinkedInCallbackCode(state)
  : null;
 const code = urlCode || storedCode;
 if (!urlCode && !errorParam && !bootstrapPending && !bootstrapUnavailable) return;

 setLinkedInCallbackReturnPath(decodedState);
 setLinkedInCallbackReturnIsJob(isLinkedInReturnToJob(decodedState));
 window.history.replaceState(null, '', decodedState);

 Analytics.trackUIInteraction('auth', 'linkedin', 'login', 'callback-return');

 // The surface that started the login, parked by signInWithLinkedIn under
 // this exact `state`; without it the origin page is the state path itself.
 const linkedInAttribution = consumeAuthAttributionContext({ linkedinState: state }) || { page: decodedState };

 if (errorParam) {
 // User cancelled or LinkedIn returned an error
 Analytics.trackUIInteraction('auth', 'linkedin', 'login', 'cancelled');
 window.location.replace(decodedState);
 return;
 }

 if (!code) {
 const restoredUser = await getRestoredAuthUser().catch(() => null);
 if (cancelled) return;
 const restoredReturnPath = getLinkedInFailureReturnPath(decodedState, Boolean(restoredUser));
 if (restoredReturnPath) {
  window.location.replace(restoredReturnPath);
  return;
 }
 setLinkedInCallbackError(true);
 Analytics.trackUIInteraction('auth', 'linkedin', 'login', 'exchange-error');
 Analytics.trackUIInteraction('auth', 'linkedin', 'login', 'error');
 return;
 }

 setLinkedInCallbackProcessing(true);

 // Read before the exchange: the job context also names the consent
 // surface (the job gate) of the registration the Cloud Function writes.
 const savedJobCtx = consumeAuthJobContext();
 const linkedInConsentSurface = resolveAuthConsentSurface({
  provider: 'linkedin',
  attribution: linkedInAttribution,
  jobContext: savedJobCtx,
 });
 const customToken = await exchangeLinkedInCode(code, linkedInAttribution, {
  surface: linkedInConsentSurface,
  // jobgate arm of an enrolled gate login: the Cloud Function creates the
  // subscriber, so the readout's join key has to reach it.
  variant: jobGateSubscriberVariantFor(savedJobCtx, linkedInConsentSurface),
 });

 if (cancelled) return;

 if (!customToken) {
 const restoredUser = await getRestoredAuthUser().catch(() => null);
 if (cancelled) return;
 setLinkedInCallbackProcessing(false);
 const restoredReturnPath = getLinkedInFailureReturnPath(decodedState, Boolean(restoredUser));
 if (restoredReturnPath) {
  window.location.replace(restoredReturnPath);
  return;
 }
 setLinkedInCallbackError(true);
 Analytics.trackUIInteraction('auth', 'linkedin', 'login', 'exchange-error');
 Analytics.trackUIInteraction('auth', 'linkedin', 'login', 'error');
 return;
 }

 Analytics.trackUIInteraction('auth', 'linkedin', 'login', 'exchange-success');
 const user = await signInWithCustomAuthToken(customToken);
 Analytics.trackUIInteraction('auth', 'linkedin', 'login', user ? 'success' : 'no-user');

 if (user) {
 // Best-effort: save/update user profile in Firestore for personalization,
 // with the job and surface contexts that started this LinkedIn login.
 saveUserProfileToFirestore(user, 'linkedin', savedJobCtx, linkedInAttribution).catch(() => {});

 const email = getAuthEmail(user);

 // Google/Email emit job_auth_funnel:auth_success inline; LinkedIn lands here
 // after a full-page OAuth redirect so the success event must be emitted from
 // the callback. Gated on savedJobCtx so LinkedIn auths from non-job CTAs
 // (newsletter, calculator) don't pollute the job_auth funnel.
 if (savedJobCtx) {
 const emailDomain = email && email.includes('@') ? email.split('@')[1] : undefined;
 Analytics.trackJobAuthGate('success', {
  surface: savedJobCtx.surface || 'unknown',
  method: 'linkedin',
  authState: 'registered',
  variant: savedJobCtx.variant,
  experimentId: savedJobCtx.experimentId,
  jobSlug: savedJobCtx.slug,
 });
 Analytics.trackJobAuthFunnel('auth_success', {
 method: 'linkedin',
 emailDomain,
 company: savedJobCtx.company || undefined,
 location: savedJobCtx.location || undefined,
 category: savedJobCtx.category || undefined,
 surface: savedJobCtx.surface || 'unknown',
 authState: 'registered',
 variant: savedJobCtx.variant,
 experimentId: savedJobCtx.experimentId,
 jobSlug: savedJobCtx.slug,
 });
 }

 }

 if (cancelled) return;

 // Navigate to original path (from state param) or homepage.
 // Use location.replace so the SPA router re-parses the target route;
 // replaceState alone would leave stale tab/subtab state.
 setLinkedInCallbackProcessing(false);
 window.location.replace(decodedState || '/');
 } catch (error) {
 if (cancelled) return;
 reportCaughtError(error, 'app.linkedInCallback');
 const restoredUser = await getRestoredAuthUser().catch(() => null);
 if (cancelled) return;
 setLinkedInCallbackProcessing(false);
 const restoredReturnPath = getLinkedInFailureReturnPath(decodedReturnPath, Boolean(restoredUser));
 if (restoredReturnPath) {
  window.location.replace(restoredReturnPath);
  return;
 }
 if (!decodedReturnPath) return;
 setLinkedInCallbackReturnPath(decodedReturnPath);
 setLinkedInCallbackReturnIsJob(isLinkedInReturnToJob(decodedReturnPath));
 setLinkedInCallbackError(true);
 Analytics.trackUIInteraction('auth', 'linkedin', 'login', 'error');
 }
 })();
 return () => { cancelled = true; };
 }, []);

 useEffect(() => {
 let cancelled = false;
 (async () => {
 try {
 const currentUrl = new URL(window.location.href);
 const path = currentUrl.pathname.replace(/\/+$/, '') || '/';
 if (path !== '/newsletter/click') return;

 const target = currentUrl.searchParams.get('target');
 if (!target) return;

 const newsletterEmail = normalizeNewsletterEmail(currentUrl.searchParams.get('ne') || currentUrl.searchParams.get('newsletter_email') || '');
 const campaignId = currentUrl.searchParams.get('campaign_id') || undefined;
 const messageId = currentUrl.searchParams.get('message_id') || undefined;
 const variant = currentUrl.searchParams.get('variant') || undefined;
 const sectionId = currentUrl.searchParams.get('section_id') || undefined;
 const linkLabel = currentUrl.searchParams.get('link_label') || undefined;
 const sourceLocale = currentUrl.searchParams.get('subscriber_locale') || navigator.language || 'it-IT';
 const sourceChannel = currentUrl.searchParams.get('source_channel') || 'newsletter_page';
 const locationInterest = currentUrl.searchParams.get('location_interest') || undefined;
 const sectorInterest = currentUrl.searchParams.get('sector_interest') || undefined;

 if (newsletterEmail && newsletterEmail.includes('@')) {
 try {
 const [{ getFirestore }, { getApp }] = await Promise.all([
 import('firebase/firestore'),
 import('@/services/firebase'),
 ]);
 const db = getFirestore(await getApp());
 await recordNewsletterClick(db, {
 email: newsletterEmail,
 eventType: 'click',
 campaignId,
 messageId,
 variant,
 sectionId,
 linkUrl: target,
 linkLabel,
 targetUrl: target,
 sourceLocale,
 sourcePage: currentUrl.pathname,
 sourceChannel,
 metadata: {
 subscriberKey: currentUrl.searchParams.get('subscriber_key') || currentUrl.searchParams.get('sk') || undefined,
 locationInterest,
 sectorInterest,
 },
 });
 } catch (error) {
 reportCaughtError(error, 'app.newsletterClickTrack');
 }
 }

 Analytics.trackNewsletterEvent('click', {
 campaignId,
 messageId,
 variant,
 sectionId,
 linkLabel,
 targetUrl: target,
 subscriberLocale: sourceLocale,
 sourceChannel,
 sourcePage: currentUrl.pathname,
 locationInterest,
 sectorInterest,
 });

 if (!cancelled) {
 window.location.replace(target);
 }
 } catch (error) {
 reportCaughtError(error, 'app.newsletterClickRedirect');
 }
 })();

 return () => {
 cancelled = true;
 };
 }, []);

 // Handle newsletter unsubscribe via URL parameter
 const [unsubscribeMsg, setUnsubscribeMsg] = useState<string | null>(null);
 const [newsletterActionEmail, setNewsletterActionEmail] = useState<string | null>(null);
 const [showNewsletterWelcome, setShowNewsletterWelcome] = useState(false);
 const [companyFollowFollowup, setCompanyFollowFollowup] = useState<CompanyFollowFollowup | null>(null);
 useEscapeToClose(() => setCompanyFollowFollowup(null), !!companyFollowFollowup?.required);
 useEscapeToClose(() => setShowNewsletterWelcome(false), showNewsletterWelcome);
 const [companyFollowRetry, setCompanyFollowRetry] = useState<null | (() => Promise<void>)>(null);
 const [companyFollowRetrying, setCompanyFollowRetrying] = useState(false);
 const [newsletterActionType, setNewsletterActionType] = useState<'unsubscribe' | 'resubscribe' | null>(null);
 // The SPA half of #5711's asymmetry. Leaving happens on the request; COMING
 // BACK waits for a real gesture, and this holds the already-authenticated
 // write until one arrives. Stored as a thunk (hence the `() => fn` setter
 // shape) so the whole authenticated closure — db handle, normalised address,
 // legacy-duplicate sync — survives out of the effect without being rebuilt.
 const [pendingResubscribe, setPendingResubscribe] = useState<null | (() => Promise<void>)>(null);
 useEffect(() => {
 const urlParams = new URLSearchParams(window.location.search);
 const action = urlParams.get('action');
 if (action !== 'unsubscribe' && action !== 'resubscribe' && action !== 'confirm_newsletter') return;
 const email = urlParams.get('email');
 if (!email) return;

 // Handle newsletter confirmation link (FRO-33)
 if (action === 'confirm_newsletter') {
 const token = urlParams.get('token');
 const loginMode = urlParams.get('mode') === 'login' ? 'login' : undefined;
 if (!token) return;
 (async () => {
 try {
 const result = await confirmNewsletterSubscription(email, token, loginMode);
 if (result.success) {
 let followIntentApi: typeof import('@/services/companyFollowIntent') | null = null;
 let localCompanyFollows: Array<{ email: string; sourceJobUrl?: string | null }> = [];
 let localCompanyFollowPath = '';
 let followupForUi: CompanyFollowFollowup | null = null;
 let followupStillOpen = false;
 if (!result.loginOnly) {
 clearNewsletterPendingLocally();
 // The confirmation response is the backend's authoritative signal that a
 // company follow still needs an explicit completion step. The local queue is
 // only an optimisation: a confirmation opened on another device has no
 // company payload here, so the server marker must still surface an action.
 try {
  followIntentApi = await import('@/services/companyFollowIntent');
  const normalizedEmail = normalizeNewsletterEmail(email);
  localCompanyFollows = followIntentApi.readPendingCompanyFollows()
   .filter((intent) => intent.email === normalizedEmail);
 } catch (followIntentErr) {
  // The explicit server marker remains usable even if the optional local
  // queue chunk cannot be loaded.
  reportCaughtError(followIntentErr, 'app.companyFollowIntentRead');
 }
 localCompanyFollowPath = safeCompanyFollowPath(localCompanyFollows[0]?.sourceJobUrl);
 const serverFollowup = result.companyFollowFollowup;
 // The endpoint already turned the server-recorded follow into the alert:
 // nothing to complete here, and the local queue (replayed below) converges
 // on that same alert instead of signalling a company-only signup.
 const serverFulfilledFollow = Boolean(result.companyFollowFulfilled) && !serverFollowup;
 const companyOnlyFollowup = serverFollowup?.newsletterActive === false
  || result.companyFollowFulfilled?.newsletterActive === false
  || (!serverFollowup && !serverFulfilledFollow && localCompanyFollows.length > 0);
 followupForUi = serverFollowup || (!serverFulfilledFollow && localCompanyFollows.length > 0)
  ? {
   required: true,
   sourcePath: safeCompanyFollowPath(serverFollowup?.sourcePath) || localCompanyFollowPath,
   ...(companyOnlyFollowup
    ? { newsletterActive: false }
    : {}),
  }
  : null;
 followupStillOpen = Boolean(followupForUi);

 // A company-only confirmation is intentionally suppressed for the generic
 // newsletter. Do not leave a stale client flag claiming the broader signup
 // succeeded; an existing newsletter subscriber keeps its active flag.
 try {
  if (companyOnlyFollowup) {
   window.localStorage.removeItem('newsletter_subscribed');
  } else {
   markNewsletterSubscribedLocally();
   window.localStorage.setItem('newsletter_subscribed', 'true');
  }
 } catch {
  // localStorage is only a view cache; Firestore/backend state is authoritative.
 }

 if (followupForUi) {
  setCompanyFollowFollowup(followupForUi);
  setCompanyFollowRetry(null);
 setShowNewsletterWelcome(false);
 setUnsubscribeMsg(null);
 }
 }

 // Auto-login with the auth token returned by the Cloud Function
 let confirmedUser: { uid?: string } | null = null;
 if (result.authToken) {
 try {
 confirmedUser = await signInWithCustomAuthToken(result.authToken);
 Analytics.trackUIInteraction('newsletter', 'confirm_autologin', 'success');
 } catch (authErr) {
 reportCaughtError(authErr, 'app.newsletterConfirmAutologin');
 Analytics.trackUIInteraction('newsletter', 'confirm_autologin', 'error');
 }
 }

 if (!result.loginOnly) {
  // The confirmation endpoint is the authoritative double-opt-in boundary;
  // the earlier `subscribe` event only means that the request was submitted.
  Analytics.setUserSegmentFlags({ isNewsletterSubscriber: true });
  Analytics.trackNewsletter('confirm', undefined, {
   sourceChannel: 'confirmation',
   sourceCta: loginMode ? 'email_login_link' : 'newsletter_confirmation',
   registrationMethod: 'email',
  });
 }

 // CompanyAlert double opt-in (#5012 phase 2). An anonymous visitor who
 // tapped "Segui questa azienda" had their follow PARKED, not written —
 // no alert exists for an unconfirmed address. This is the moment the
 // consent arrives and a uid exists, so the parked intent becomes a real
 // alert here. A failed replay remains in the queue and installs an explicit
 // retry action; it is never silently discarded.
 if (confirmedUser?.uid && !result.loginOnly && followIntentApi && localCompanyFollows.length > 0) {
  const followIntentModule = followIntentApi;
  const runCompanyFollowFlush = async (): Promise<void> => {
   setCompanyFollowRetrying(true);
   try {
    const outcome = await followIntentModule.flushPendingCompanyFollows(confirmedUser!.uid as string, email);
    if (outcome.created.length > 0) {
     Analytics.trackUIInteraction('company_alert', 'double_optin_flush', String(outcome.created.length));
    }
    if (outcome.pending === 0) {
     followupStillOpen = false;
     setCompanyFollowFollowup(null);
     setCompanyFollowRetry(null);
    } else {
     followupStillOpen = true;
     setCompanyFollowFollowup(followupForUi || {
      required: true,
      sourcePath: localCompanyFollowPath,
      newsletterActive: false,
     });
     setCompanyFollowRetry(() => runCompanyFollowFlush);
    }
   } catch (followErr) {
    reportCaughtError(followErr, 'app.companyFollowFlush');
    followupStillOpen = true;
    setCompanyFollowFollowup(followupForUi || {
     required: true,
     sourcePath: localCompanyFollowPath,
     newsletterActive: false,
    });
    setCompanyFollowRetry(() => runCompanyFollowFlush);
   } finally {
    setCompanyFollowRetrying(false);
   }
  };
  setCompanyFollowRetry(() => runCompanyFollowFlush);
  await runCompanyFollowFlush();
 }

 if (result.loginOnly) {
  // Login-only links authenticate the visitor but do not change newsletter
  // state or grant a newsletter-local subscription flag.
 } else if (!followupStillOpen && result.alreadyConfirmed) {
 setUnsubscribeMsg(t('newsletter.alreadyConfirmed'));
 } else if (!followupStillOpen) {
 setShowNewsletterWelcome(true);
 }
 } else if (result.error === 'invalid_token') {
 setUnsubscribeMsg(t('newsletter.confirmationInvalidToken'));
 } else {
 setUnsubscribeMsg(t('newsletter.confirmationError'));
 }
 } catch {
 setUnsubscribeMsg(t('newsletter.confirmationError'));
 }
 window.history.replaceState({}, '', window.location.pathname);
 window.scrollTo({ top: 0, behavior: 'instant' });
 })();
 return;
 }

 setNewsletterActionEmail(normalizeNewsletterEmail(email));
 setNewsletterActionType(action);
 (async () => {
 try {
 const normalizedEmail = normalizeNewsletterEmail(email);
 if (!normalizedEmail || !normalizedEmail.includes('@')) {
 setUnsubscribeMsg(action === 'unsubscribe'
 ? t('newsletter.unsubscribeError')
 : 'Errore durante la riattivazione. Riprova più tardi.');
 return;
 }

 // Authenticate via autologin code or legacy custom token before processing.
 // Same shared parser as the primary autologin effect — credential param names
 // live only in services/newsletterAutologinSignal.ts (no drift).
 const { code: autologinCode, legacyToken: legacyAuthToken } = parseNewsletterAutologin(urlParams);
 // `authenticated` gates the client-side Firestore path below, which needs a
 // real session. It is NOT the gate on leaving — see the fallback under it.
 let authenticated = false;
 // Did the Cloud Function say the code's SIGNATURE does not verify? That is
 // the only refusal that means "this link is not ours". Everything else —
 // expired, revoked, autologin_disabled, a 500, a dropped connection — leaves
 // an unproven code, and before #5685 all of them fell through to the
 // session-less Firestore write below. Distinguishing them is what lets the
 // resubscribe branch keep that fall-through without also honouring a forged
 // link, which the pre-#5685 code did (it never checked the verdict at all).
 let codeForged = false;
 if (autologinCode) {
 // Exchange the autologin code for a fresh token. Since #5685 this can
 // refuse an AUTHENTIC code: expired past the TTL, revoked by the
 // subscriber's watermark, or autologin_disabled.
 const { exchangeNewsletterAuthCode } = await import('@/services/newsletterSubscribers');
 const result = await exchangeNewsletterAuthCode(normalizedEmail, autologinCode);
 if (result.success && result.authToken) {
 const signedInUser = await signInWithCustomAuthToken(result.authToken);
 const signedInEmail = signedInUser ? getAuthEmail(signedInUser) : null;
 authenticated = !!signedInEmail && normalizeNewsletterEmail(signedInEmail) === normalizedEmail;
 } else {
 codeForged = result.error === 'invalid_auth_code';
 }
 } else if (legacyAuthToken) {
 const signedInUser = await signInWithCustomAuthToken(legacyAuthToken);
 const signedInEmail = signedInUser ? getAuthEmail(signedInUser) : null;
 authenticated = !!signedInEmail && normalizeNewsletterEmail(signedInEmail) === normalizedEmail;
 } else if (!(
 (action === 'unsubscribe' || action === 'resubscribe')
 && urlParams.get('token')
 )) {
 // No credential of any kind — reject the action to prevent an
 // unauthorized unsubscribe. An unsubscribe link carrying only the `token`
 // email HMAC is NOT credential-less: it is the makeUnsubscribeUrl shape,
 // and the fallback below can honour it (#5672 used to dead-end here).
 setUnsubscribeMsg(action === 'unsubscribe'
 ? 'Link non valido. Usa il link dalla newsletter per disiscriverti.'
 : 'Link non valido. Usa il link dalla newsletter per riattivare.');
 window.history.replaceState({}, '', window.location.pathname);
 return;
 }

 if (authenticated && action === 'unsubscribe') {
 // A successful 'ac' exchange creates a session but does not tell the
 // unsubscribe event writer which URL credential actually authorized the
 // opt-out. Give the Cloud Function every credential in URL order even on
 // this authenticated path: a valid email token is then recorded as
 // 'email_token', while an 'ac' fallback is recorded as 'autologin_code'.
 // If the function is unavailable, the direct writer below remains the
 // outage-safe fallback and keeps the existing session-based credential.
 const { unsubscribeViaCloudFunction } = await import('@/services/newsletterSubscribers');
 for (const credential of [urlParams.get('token'), autologinCode]) {
 if (!credential) continue;
 const out = await unsubscribeViaCloudFunction(normalizedEmail, credential);
 if (out.success) {
 setUnsubscribeMsg(t('newsletter.unsubscribed'));
 localStorage.removeItem('newsletter_subscribed');
 window.history.replaceState({}, '', window.location.pathname);
 return;
 }
 }
 }

 if (!authenticated) {
 // ── The exit does not depend on the session (#5685) ──────────────────
 // Every way the block above can fail — the `ac` expired, it was revoked,
 // the subscriber turned autologin off, the link carries only `token` (the
 // #5672 shape), the exchange 500'd, the network blinked — used to end
 // right here with "Link non valido": a person holding a genuine
 // unsubscribe link and unable to leave, which is the defect the LPD art.
 // 25/32 complaint behind this wave was about. So the opt-out falls back to
 // the Cloud Function, which takes either the `token` email HMAC or an
 // authentic autologin code of ANY age and needs no session at all
 // (verifyOptOutCredential in
 // functions/src/newsletterSubscriptionManagement.js).
 if (action === 'unsubscribe') {
 // EVERY distinct credential in the URL, in order, not just the first one
 // present. A single `a || b` made one truncated parameter fatal: mail
 // clients wrap long hrefs, and a half-copied `token` is non-empty, wins
 // the `||`, gets refused, and the intact `ac` sitting in the same URL is
 // never tried. `legacyAuthToken` is deliberately NOT in this list — it is
 // a Firebase custom token, which neither verifyHmacToken nor
 // verifyAutologinCode can ever accept, so sending it would only put live
 // session material into the function's request log as a query parameter.
 const { unsubscribeViaCloudFunction } = await import('@/services/newsletterSubscribers');
 for (const credential of [urlParams.get('token'), autologinCode]) {
 if (!credential) continue;
 const out = await unsubscribeViaCloudFunction(normalizedEmail, credential);
 if (out.success) {
 setUnsubscribeMsg(t('newsletter.unsubscribed'));
 localStorage.removeItem('newsletter_subscribed');
 window.history.replaceState({}, '', window.location.pathname);
 return;
 }
 }
 // Cloud Function unreachable or refusing — DO NOT stop here. The
 // client-side write below needs no session either (firestore.rules:
 // `newsletter_subscribers/{email}` is still publicly writable — #5751
 // narrowed `read` on that block to `get` plus an admin-only `list`, and
 // left `write` alone precisely so this fall-through keeps working) and is
 // what actually unsubscribed people before #5685, including while this
 // function was down. Routing the exit through a single service and then
 // showing an error when that service blinks would have made leaving
 // strictly less reliable than it is today — in the wave that exists
 // because leaving did not work.
 //
 // The fall-through carries the pre-#5685 precondition unchanged: an `ac`
 // was present. A link with only `token` never reached the write before
 // (it hit the "no credential" rejection), and letting it through here
 // would let anyone unsubscribe any address by typing a URL whenever the
 // function is unavailable. `codeForged` excludes the case where the
 // function is demonstrably UP and has said the code is not ours.
 if (!autologinCode || codeForged) {
 setUnsubscribeMsg('Link non valido o scaduto. Riprova dalla newsletter.');
 window.history.replaceState({}, '', window.location.pathname);
 return;
 }
 } else if (
 codeForged
 || (!autologinCode && !(action === 'resubscribe' && urlParams.get('token')))
 ) {
 // Resubscribe. No fall-through for a link whose code does not verify, or
 // for one carrying no `ac` at all: putting somebody BACK on a list from
 // an unproven credential is the #5672 resurrection, and the pre-#5685
 // code did exactly that (it fell through on ANY exchange failure without
 // ever checking the verdict). An authentic-but-refused code — expired,
 // revoked, autologin_disabled — still falls through, because that is the
 // "Resta iscritto" button of the win-back email and the 25 subscribers
 // with autologin_enabled:false reach it on every single send. Failing
 // that click closed would delete people who had just said they wanted to
 // stay, which is the mirror image of the defect this wave repairs.
 setUnsubscribeMsg('Link non valido o scaduto. Riprova dalla newsletter.');
 window.history.replaceState({}, '', window.location.pathname);
 return;
 }
 }

 const [{ getFirestore }, { getApp }] = await Promise.all([
 import('firebase/firestore'),
 import('@/services/firebase'),
 ]);
 const db = getFirestore(await getApp());

 // `syncLegacyDuplicates` used to run here, and after both writes below
 // (#5751 removed it — same removal, same reason, as the sweep in
 // `upsertNewsletterSubscriber` above: it was a `list` on
 // `newsletter_subscribers`, and that is the enumeration being closed).
 //
 // Nothing about leaving or coming back changes: the state both branches
 // below care about lives on the canonical document, and its writers are
 // untouched — `unsubscribeNewsletterSubscriber` for the exit and
 // `upsertNewsletterSubscriberRecord` for the return. The sweep only ever
 // touched documents whose id was NOT this address, which is exactly the set
 // an id-keyed read cannot reach.

 // The re-subscription itself, deferred (#5711). Defined here rather than
 // executed here: everything it needs is authenticated and resolved by this
 // point, but NOTHING may be written until a person presses the button —
 // see the two call sites below and the toast that renders it.
 // The token on an `unsubscribe` URL is scoped to leaving and can never be
 // replayed as an opt-in credential. Only an explicit `action=resubscribe`
 // URL carries a token that this writer may POST back to the management
 // endpoint; an authenticated legacy fallback uses the session instead.
 const resubscribeCredential = action === 'resubscribe' ? urlParams.get('token') : null;
 const performResubscribe = async (): Promise<void> => {
 try {
 if (resubscribeCredential) {
 const result = await resubscribeNewsletterFromCredential(normalizedEmail, resubscribeCredential);
 if (!result.success) throw new Error(result.error || 'resubscribe_failed');
 } else if (authenticated) {
 // Legacy custom-token links do not carry an HMAC that the management
 // endpoint can validate. They still arrive behind a verified session; keep
 // this compatibility path for those archived links, while all current `ac`
 // and scoped-token links use the server writer above.
 await upsertNewsletterSubscriberRecord(db, {
 email: normalizedEmail,
 name: null,
 preferences: { exchangeRate: true, traffic: true, taxUpdates: true, tips: false },
 source: 'resubscribe_link',
 locale: navigator.language || 'it-IT',
 isActive: true,
 ...consentProof('resubscribeLink', 'email_link_click_confirmed'),
 });
 } else {
 throw new Error('resubscribe_credential_missing');
 }
 markNewsletterSubscribedLocally();
 setUnsubscribeMsg('Iscrizione riattivata con successo. Riceverai di nuovo la newsletter.');
 } catch {
 setUnsubscribeMsg('Errore durante la riattivazione. Riprova più tardi.');
 }
 };

 if (action === 'unsubscribe') {
 // Single writer, shared with nothing else and importable by tests:
 // services/newsletterSubscribers.ts owns the field set AND the
 // `unsubscribe` event, so this path leaves the same observable state as
 // the RFC 8058 one-click Cloud Function. Inline, it wrote only
 // `unsubscribedAt` (camelCase) and no event at all — invisible to every
 // script that has to respect an opt-out (#5673).
 await unsubscribeNewsletterSubscriber(db, {
 email: normalizedEmail,
 sourceChannel: 'unsubscribe_link',
 sourcePage: window.location.pathname,
 // The Cloud Function above gets the first chance to stamp the credential
 // that actually authorized the opt-out. This direct write is only its
 // outage-safe fallback: an authenticated 'ac'/legacy session remains
 // distinguishable, while a valid email token never reaches this writer
 // without first being recorded as 'email_token' by the function.
 credential: autologinCode ? 'autologin_code' : 'legacy_auth_token',
 });
 setUnsubscribeMsg(t('newsletter.unsubscribed'));
 localStorage.removeItem('newsletter_subscribed');
 // The way back, offered as a BUTTON on this same page instead of the
 // `<a href="/?action=resubscribe&…">` that used to sit in the toast. That
 // link was the SPA twin of the one #5711 removed from the Cloud
 // Function's confirmation page; here it is also the fix for a dead end,
 // because the link it rendered carried no credential and always answered
 // "Link non valido".
 if (authenticated) setPendingResubscribe(() => performResubscribe);
 } else if (await isNewsletterOptedOut(db, normalizedEmail)) {
 // ── REVERSING a recorded opt-out does NOT happen on arrival (#5711) ──
 //
 // `action=resubscribe` is ONE parameter covering two situations that only
 // look alike, and the difference decides whether a bare GET may write:
 //
 //   • the document carries a BINDING opt-out — this branch. The arrival
 //     is asking to override a refusal the person recorded, which is the
 //     single exception #5690 left in the opt-out wall
 //     (`isExplicitNewsletterReOptIn` → `resubscribe_link`). A scanner
 //     walked straight through it: measured 2026-08-12, opt-out 12:40:53,
 //     `confirmed`/active 12:40:55. So it now only ASKS, and nothing is
 //     written until the button below is pressed. Same asymmetry as the
 //     Cloud Function's confirmation page, expressed as a click rather
 //     than a POST because there is no server round-trip here.
 //
 //   • no binding opt-out — the branch below. That is the win-back
 //     "Resta iscritto" CTA, which CONFIRMS the state the document is
 //     already in and cancels a pending sunset. Nothing is being
 //     overridden, so gating it would only cost retention: #5726 measured
 //     25 subscribers whose click was already being dropped, and a second
 //     tap is another place to lose them.
 //
 // The discriminator is the DOCUMENT, never a URL parameter — a scanner
 // fetches whatever parameters the link carries, so anything in the URL
 // would classify the machine exactly as it classifies the person.
 // `isNewsletterOptedOut` fails CLOSED (a read error asks for the press).
 setPendingResubscribe(() => performResubscribe);
 setUnsubscribeMsg('Conferma la riattivazione: premi il pulsante qui sotto. Nessuna modifica è stata ancora applicata.');
 } else {
 // Win-back re-engagement: no refusal on record to override, one tap, as
 // before. See the branch above for why the two are not the same act.
 //
 // KNOWN AND NOT FIXED HERE: this link is fetched by the same corporate
 // scanners, so a sunset cancelled by a `GET` may be measuring the
 // scanner's reactivity rather than the reader's. That is a defect in what
 // `subscriberSunset` MEASURES, not a consent violation, and it needs its
 // own measurement before anyone changes the retention funnel — tracked as
 // chained work on #5711.
 await performResubscribe();
 }
 // Clean URL
 window.history.replaceState({}, '', window.location.pathname);
 } catch {
 setUnsubscribeMsg(action === 'unsubscribe'
 ? t('newsletter.unsubscribeError')
 : 'Errore durante la riattivazione. Riprova più tardi.');
 }
 })();
 }, []);

 // Authentication is not newsletter consent. Newsletter subscriptions belong to
 // an explicit form or a gate that renders the communications notice; this
 // listener only derives account state and must not write the subscriber record.
 const authEmail = useMemo(() => authUser ? getAuthEmail(authUser) : null, [authUser]);
 const isPrivilegedAdmin = useMemo(() => isSiteAdminUid(authUser?.uid), [authUser?.uid]);
 useEffect(() => {
 if (activeTab === 'admin') eagerAuth();
 }, [activeTab]);

 // ── Personalization feature flag (Firebase Remote Config) ──
 useEffect(() => {
 if (activeTab !== 'job-board') return;
 let cancelled = false;
 import('@/services/firebase').then(({ getConfigValue }) => Promise.all([
  getConfigValue('ENABLE_JOB_PERSONALIZATION').catch(() => 'false'),
  getConfigValue('APPLICATION_INTENT_RANKING_ENABLED').catch(() => 'false'),
 ])).then(([personalization, applicationIntentRanking]) => {
  if (cancelled) return;
  setEnablePersonalization(personalization === 'true');
  setEnableApplicationIntentRanking(applicationIntentRanking === 'true');
 }).catch(() => {});
 return () => { cancelled = true; };
 }, [activeTab]);

 // ── Personalization: Firestore sync on auth ──
 const authUid = authUser?.uid || null;
 useEffect(() => {
 if (!enablePersonalization && !enableApplicationIntentRanking) return;
 let cancelled = false;
 let cleanup: (() => void) | undefined;
 import('@/services/behaviorTracker').then(({ hydrateFromFirestore, syncToFirestore, startSyncInterval, setApplicationIntentAccount }) => {
  if (cancelled) return;
  setApplicationIntentAccount(authUid);
  if (!authEmail) {
   setBehaviorHydrationRevision((revision) => revision + 1);
   return;
  }
  hydrateFromFirestore(authEmail, authUid).then(async (hydrated) => {
   if (cancelled) return;
   setBehaviorHydrationRevision((revision) => revision + 1);
   if (hydrated) await syncToFirestore(authEmail, authUid);
   if (!cancelled) cleanup = startSyncInterval(authEmail, hydrated, authUid);
  }).catch(() => {});
 }).catch(() => {});
 return () => { cancelled = true; cleanup?.(); };
 }, [enablePersonalization, enableApplicationIntentRanking, authEmail, authUid]);

 useEffect(() => {
 let cancelled = false;

 const mountAdminButton = async () => {
 if (authLoading || authUser || isPrivilegedAdmin || activeTab !== 'admin') {
 if (adminGoogleButtonRef.current) adminGoogleButtonRef.current.innerHTML = '';
 setAdminGoogleButtonReady(false);
 return;
 }

 try {
 const ready = await renderGoogleButtonWithReadiness(adminGoogleButtonRef.current, {
 theme: 'outline',
 size: 'large',
 text: 'signin_with',
 width: 280,
 locale,
 });
 if (!cancelled) setAdminGoogleButtonReady(ready);
 } catch (error) {
 if (!cancelled) {
 setAdminGoogleButtonReady(false);
 reportCaughtError(error, 'app.renderAdminGoogleButton');
 }
 }
 };

 void mountAdminButton();
 return () => {
 cancelled = true;
 };
 }, [activeTab, authLoading, authUser, isPrivilegedAdmin, locale]);

 // Google One Tap: prompt on first user interaction when not signed in.
 // Triggered by pointer/keyboard/scroll instead of a fixed timer so that:
 // 1. GSI script never loads during Lighthouse (no interaction) → no FedCM error → BP 100
 // 2. In real usage, loads 2s after first interaction → invisible to users
 useEffect(() => {
 if (authUser) {
 window.sessionStorage.removeItem(ONETAP_PENDING_KEY);
 cancelOneTap();
 return; // Already signed in
 }
 // A static article is a reading surface, not a sign-in intent. Leave Google
 // Identity Services off this route until an explicit auth surface is used;
 // this also clears a pending replay from an unrelated earlier interaction.
 if (isArticleDetailForAuth) {
 window.sessionStorage.removeItem(ONETAP_PENDING_KEY);
 cancelOneTap();
 return;
 }
 // Don't even arm the prompt while a newsletter autologin is exchanging — the
 // user is about to be signed in. Effect re-runs when the signal settles.
 if (newsletterAutologinInFlight) return;
 if (window.sessionStorage.getItem(ONETAP_PROMPTED_KEY)) return;

 let disposed = false;
 let queued = false;
 let promptTimeout: ReturnType<typeof setTimeout> | null = null;
 let cancelWait = () => {};
 const trigger = () => {
 if (queued || window.sessionStorage.getItem(ONETAP_PROMPTED_KEY)) return;
 queued = true;
 for (const e of ['pointerdown', 'keydown', 'touchstart'] as const)
 window.removeEventListener(e, trigger, { capture: true });
 // Small delay after interaction so One Tap doesn't compete with user's action
 promptTimeout = setTimeout(() => {
 if (authUser) return;
 if (authLoading) {
 window.sessionStorage.setItem(ONETAP_PENDING_KEY, '1');
 return;
 }
 // FRO-329: defer to idle callback to avoid blocking main thread
 const run = () => {
 if (disposed || authUser || !claimOneTapPrompt(window.sessionStorage)) return;
 promptOneTap().catch(() => {});
 };
 const idleWindow = window as Window & {
 requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
 };
 if (typeof idleWindow.requestIdleCallback === 'function') {
 idleWindow.requestIdleCallback(() => { cancelWait = runWhenCalculatorIdle(run); }, { timeout: 5000 });
 } else {
 cancelWait = runWhenCalculatorIdle(run);
 }
 }, 2000);
 };

 for (const e of ['pointerdown', 'keydown', 'touchstart'] as const)
 window.addEventListener(e, trigger, { capture: true, passive: true } as AddEventListenerOptions);

 return () => {
 disposed = true;
 cancelWait();
 if (promptTimeout) clearTimeout(promptTimeout);
 for (const e of ['pointerdown', 'keydown', 'touchstart'] as const)
 window.removeEventListener(e, trigger, { capture: true });
 };
 }, [authLoading, authUser, newsletterAutologinInFlight, isArticleDetailForAuth]);

 // If the first interaction happened while auth was still loading,
 // trigger One Tap as soon as auth state is resolved.
 useEffect(() => {
 if (isArticleDetailForAuth) {
 window.sessionStorage.removeItem(ONETAP_PENDING_KEY);
 return;
 }
 if (authLoading || authUser) return;
 if (newsletterAutologinInFlight) return;
 if (window.sessionStorage.getItem(ONETAP_PROMPTED_KEY)) return;
 if (window.sessionStorage.getItem(ONETAP_PENDING_KEY) !== '1') return;

 return runWhenCalculatorIdle(() => {
 if (!claimOneTapPrompt(window.sessionStorage)) return;
 promptOneTap().catch(() => {});
 });
 }, [authLoading, authUser, newsletterAutologinInFlight, isArticleDetailForAuth]);

 // Reader no-ads entitlement (#3655, part 2/2 of #2961): mounted ONCE here,
 // keyed off the signed-in uid, NOT per ad slot. Keeps the synchronous
 // localStorage flag (services/readerEntitlement.ts) that both Auto Ads
 // injection points check in sync with Firestore, including flipping back
 // off on cancellation.
 useEffect(() => {
 let unsubscribe: (() => void) | undefined;
 let cancelled = false;
 subscribeReaderEntitlement(authUser?.uid ?? null).then((unsub) => {
 if (cancelled) unsub();
 else unsubscribe = unsub;
 }).catch((e) => reportCaughtError(e, 'app.subscribeReaderEntitlement'));
 return () => {
 cancelled = true;
 unsubscribe?.();
 };
 }, [authUser?.uid]);

 // Saved-jobs Firestore sync (account-gating follow-up to #4466/#4467).
 // Mounted once at app root, same shape as subscribeReaderEntitlement above —
 // migrates any pre-existing localStorage saves on first sign-in, then keeps
 // services/savedJobsService.ts's in-memory cache live via onSnapshot so
 // JobBoard's SAVED_JOBS_CHANGED_EVENT listener picks up cross-device changes.
 useEffect(() => {
 const unsubscribe = subscribeSavedJobsFirestore(authUser?.uid ?? null, {
 email: authEmail,
 locale,
 });
 return unsubscribe;
 }, [authUser?.uid, authEmail, locale]);

 // Declared after the sync above: a pending bookmark replays into its cache.
 useEffect(() => {
 syncJobSaveAuth(authUser?.uid ?? null);
 }, [authUser?.uid]);

 // GA4 user-scoped `is_registered` custom dimension (analytics Stage 1,
 // revenue-per-user segmentation) — keyed off the signed-in uid so it
 // reflects current auth state on every visit, not just at signup.
 useEffect(() => {
 Analytics.setUserSegmentFlags({ isRegistered: Boolean(authUser?.uid) });
 }, [authUser?.uid]);

 // Theme init, analytics init, SPA pageview tracking, deferred widgets,
 // and toggleTheme are all managed by useUIState (hooks/useUIState.ts).

 type CtaTarget =
 | { kind: 'tab'; tab: ActiveTab; subTab?: string }
 | { kind: 'glossary'; term: GlossaryTermId };

 type CtaItem = { label: string; target: CtaTarget; analyticsLabel: string };

 const getCtaItems = (): CtaItem[] => {
 const tabTarget = (tab: ActiveTab, subTab: string | undefined, label: string, analyticsLabel: string): CtaItem => (
 { label, target: { kind: 'tab', tab, subTab }, analyticsLabel }
 );
 const glossaryTarget = (term: GlossaryTermId, label: string, analyticsLabel: string): CtaItem => (
 { label, target: { kind: 'glossary', term }, analyticsLabel }
 );
 const termTitle = (term: GlossaryTermId) => t(`glossary.terms.${term}.title`);

 if (activeTab === 'calculator') {
 if (calcolatoreSubTab === 'calculator') {
 return [
 tabTarget('confronti', 'exchange', t('comparators.exchange'), 'confronti:exchange'),
 tabTarget('guida', 'permit-compare', t('strumenti.permitCompare'), 'guida:permit-compare'),
 tabTarget('fisco', 'calendar', t('guide.tabs.calendar'), 'fisco:calendar'),
 ];
 }
 if (calcolatoreSubTab === 'payslip') {
 return [
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 tabTarget('fisco', 'tax-return', t('comparators.taxReturn'), 'fisco:tax-return'),
 glossaryTarget('impostaAllaFonte', termTitle('impostaAllaFonte'), 'glossario:impostaAllaFonte'),
 ];
 }
 if (calcolatoreSubTab === 'whatif') {
 return [
 tabTarget('stats', 'salary-compare', t('strumenti.salaryCompare'), 'stats:salary-compare'),
 tabTarget('fisco', 'pension', t('nav.pension'), 'fisco:pension'),
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 ];
 }
 if (calcolatoreSubTab === 'ral') {
 return [
 tabTarget('confronti', 'jobs', t('comparators.jobs'), 'confronti:jobs'),
 tabTarget('stats', 'salary-compare', t('strumenti.salaryCompare'), 'stats:salary-compare'),
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 ];
 }
 if (calcolatoreSubTab === 'bonus') {
 return [
 tabTarget('fisco', 'tax-return', t('comparators.taxReturn'), 'fisco:tax-return'),
 tabTarget('guida', 'permits', t('guide.tabs.permits'), 'guida:permits'),
 glossaryTarget('franchigia', termTitle('franchigia'), 'glossario:franchigia'),
 ];
 }
 if (calcolatoreSubTab === 'parental-leave') {
 return [
 tabTarget('vita', 'schools', t('guide.tabs.schools'), 'vita:schools'),
 tabTarget('fisco', 'calendar', t('guide.tabs.calendar'), 'fisco:calendar'),
 tabTarget('confronti', 'cost-of-living', t('comparators.costOfLiving'), 'confronti:cost-of-living'),
 ];
 }
 if (calcolatoreSubTab === 'residency') {
 return [
 tabTarget('guida', 'permit-compare', t('strumenti.permitCompare'), 'guida:permit-compare'),
 tabTarget('confronti', 'health', t('comparators.health'), 'confronti:health'),
 glossaryTarget('permessoB', termTitle('permessoB'), 'glossario:permessoB'),
 ];
 }
 if (calcolatoreSubTab === 'salary-quiz') {
 return [
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 tabTarget('confronti', 'jobs', t('comparators.jobs'), 'confronti:jobs'),
 tabTarget('stats', 'overview', t('stats.tabOverview'), 'stats:overview'),
 ];
 }
 }

 if (activeTab === 'confronti') {
 if (confrontiSubTab === 'exchange') {
 return [
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 tabTarget('confronti', 'banks', t('comparators.banks'), 'confronti:banks'),
 glossaryTarget('tassoCambio', termTitle('tassoCambio'), 'glossario:tassoCambio'),
 ];
 }
 if (confrontiSubTab === 'banks') {
 return [
 tabTarget('confronti', 'exchange', t('comparators.exchange'), 'confronti:exchange'),
 tabTarget('fisco', 'pillar3', t('pension.pillar3'), 'fisco:pillar3'),
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 ];
 }
 if (confrontiSubTab === 'health') {
 return [
 tabTarget('guida', 'permits', t('guide.tabs.permits'), 'guida:permits'),
 tabTarget('vita', 'living-ch', t('guide.tabs.livingCH'), 'vita:living-ch'),
 glossaryTarget('lamal', termTitle('lamal'), 'glossario:lamal'),
 ];
 }
 if (confrontiSubTab === 'mobile') {
 return [
 tabTarget('confronti', 'cost-of-living', t('comparators.costOfLiving'), 'confronti:cost-of-living'),
 tabTarget('confronti', 'shopping', t('comparators.shopping'), 'confronti:shopping'),
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 ];
 }
 if (confrontiSubTab === 'shopping') {
 return [
 tabTarget('confronti', 'cost-of-living', t('comparators.costOfLiving'), 'confronti:cost-of-living'),
 tabTarget('confronti', 'exchange', t('comparators.exchange'), 'confronti:exchange'),
 tabTarget('confronti', 'mobile', t('comparators.mobile'), 'confronti:mobile'),
 ];
 }
 if (confrontiSubTab === 'cost-of-living') {
 return [
 tabTarget('confronti', 'shopping', t('comparators.shopping'), 'confronti:shopping'),
 tabTarget('confronti', 'mobile', t('comparators.mobile'), 'confronti:mobile'),
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 ];
 }
 if (confrontiSubTab === 'jobs') {
 return [
 tabTarget('calculator', 'ral', t('comparators.ral'), 'calculator:ral'),
 tabTarget('guida', 'first-day', t('guide.tabs.firstDay'), 'guida:first-day'),
 tabTarget('stats', 'salary-compare', t('strumenti.salaryCompare'), 'stats:salary-compare'),
 ];
 }
 if (confrontiSubTab === 'renovation') {
 return [
 tabTarget('confronti', 'banks', t('comparators.banks'), 'confronti:banks'),
 tabTarget('confronti', 'cost-of-living', t('comparators.costOfLiving'), 'confronti:cost-of-living'),
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 ];
 }
 }

 if (activeTab === 'fisco') {
 if (fiscoSubTab === 'tax-return') {
 return [
 tabTarget('fisco', 'calendar', t('guide.tabs.calendar'), 'fisco:calendar'),
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 glossaryTarget('irpef', termTitle('irpef'), 'glossario:irpef'),
 ];
 }
 if (fiscoSubTab === 'calendar') {
 return [
 tabTarget('fisco', 'tax-return', t('comparators.taxReturn'), 'fisco:tax-return'),
 tabTarget('guida', 'permits', t('guide.tabs.permits'), 'guida:permits'),
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 ];
 }
 if (fiscoSubTab === 'holidays') {
 return [
 tabTarget('guida', 'border', t('guide.tabs.border'), 'guida:border'),
 tabTarget('vita', 'places', t('guide.tabs.places'), 'vita:places'),
 tabTarget('stats', 'overview', t('stats.tabOverview'), 'stats:overview'),
 ];
 }
 if (fiscoSubTab === 'ristorni') {
 return [
 glossaryTarget('ristorni', termTitle('ristorni'), 'glossario:ristorni'),
 tabTarget('fisco', 'tax-return', t('comparators.taxReturn'), 'fisco:tax-return'),
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 ];
 }
 if (fiscoSubTab === 'pension') {
 return [
 tabTarget('fisco', 'pillar3', t('pension.pillar3'), 'fisco:pillar3'),
 tabTarget('calculator', 'whatif', t('simulator.whatif'), 'calculator:whatif'),
 glossaryTarget('lpp', termTitle('lpp'), 'glossario:lpp'),
 ];
 }
 if (fiscoSubTab === 'pillar3') {
 return [
 tabTarget('fisco', 'pension', t('nav.pension'), 'fisco:pension'),
 tabTarget('stats', 'overview', t('stats.tabOverview'), 'stats:overview'),
 glossaryTarget('terzoPilastro', termTitle('terzoPilastro'), 'glossario:terzoPilastro'),
 ];
 }
 if (fiscoSubTab === 'quiz') {
 return [
 tabTarget('calculator', 'salary-quiz', t('salaryQuiz.navLabel'), 'calculator:salary-quiz'),
 tabTarget('stats', 'overview', t('stats.tabOverview'), 'stats:overview'),
 glossaryTarget('franchigia', termTitle('franchigia'), 'glossario:franchigia'),
 ];
 }
 if (fiscoSubTab === 'tax-credit') {
 return [
 tabTarget('fisco', 'tax-return', t('comparators.taxReturn'), 'fisco:tax-return'),
 tabTarget('fisco', 'ristorni', t('guide.tabs.ristorni'), 'fisco:ristorni'),
 glossaryTarget('doppiaimposizione', termTitle('doppiaimposizione'), 'glossario:doppiaimposizione'),
 ];
 }
 }

 if (activeTab === 'guida') {
 if (guidaSubTab === 'first-day') {
 return [
 tabTarget('guida', 'permits', t('guide.tabs.permits'), 'guida:permits'),
 tabTarget('confronti', 'jobs', t('comparators.jobs'), 'confronti:jobs'),
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 ];
 }
 if (guidaSubTab === 'permits') {
 return [
 tabTarget('guida', 'permit-compare', t('strumenti.permitCompare'), 'guida:permit-compare'),
 tabTarget('confronti', 'health', t('comparators.health'), 'confronti:health'),
 glossaryTarget('permessoG', termTitle('permessoG'), 'glossario:permessoG'),
 ];
 }
 if (guidaSubTab === 'border') {
 return [
 tabTarget('guida', 'border-map', t('comparators.borderMap'), 'guida:border-map'),
 tabTarget('stats', 'traffic-history', t('stats.trafficHistory'), 'stats:traffic-history'),
 tabTarget('vita', 'transport', t('comparators.transport'), 'vita:transport'),
 ];
 }
 if (guidaSubTab === 'unemployment') {
 return [
 tabTarget('confronti', 'cost-of-living', t('comparators.costOfLiving'), 'confronti:cost-of-living'),
 tabTarget('guida', 'first-day', t('guide.tabs.firstDay'), 'guida:first-day'),
 tabTarget('fisco', 'calendar', t('guide.tabs.calendar'), 'fisco:calendar'),
 ];
 }
 if (guidaSubTab === 'car-transfer') {
 return [
 tabTarget('guida', 'car-cost', t('strumenti.carCost'), 'guida:car-cost'),
 tabTarget('vita', 'transport', t('comparators.transport'), 'vita:transport'),
 tabTarget('fisco', 'calendar', t('guide.tabs.calendar'), 'fisco:calendar'),
 ];
 }
 if (guidaSubTab === 'car-cost') {
 return [
 tabTarget('vita', 'transport', t('comparators.transport'), 'vita:transport'),
 tabTarget('confronti', 'cost-of-living', t('comparators.costOfLiving'), 'confronti:cost-of-living'),
 tabTarget('guida', 'border', t('guide.tabs.border'), 'guida:border'),
 ];
 }
 if (guidaSubTab === 'permit-compare') {
 return [
 tabTarget('calculator', 'residency', t('comparators.residency'), 'calculator:residency'),
 tabTarget('confronti', 'health', t('comparators.health'), 'confronti:health'),
 glossaryTarget('permessoB', termTitle('permessoB'), 'glossario:permessoB'),
 ];
 }
 if (guidaSubTab === 'border-map') {
 return [
 tabTarget('guida', 'border', t('guide.tabs.border'), 'guida:border'),
 tabTarget('stats', 'traffic-history', t('stats.trafficHistory'), 'stats:traffic-history'),
 tabTarget('vita', 'municipalities', t('guide.tabs.municipalities'), 'vita:municipalities'),
 ];
 }
 }

 if (activeTab === 'vita') {
 if (vitaSubTab === 'living-ch') {
 return [
 tabTarget('guida', 'permits', t('guide.tabs.permits'), 'guida:permits'),
 tabTarget('confronti', 'health', t('comparators.health'), 'confronti:health'),
 tabTarget('fisco', 'tax-return', t('comparators.taxReturn'), 'fisco:tax-return'),
 ];
 }
 if (vitaSubTab === 'living-it') {
 return [
 tabTarget('confronti', 'cost-of-living', t('comparators.costOfLiving'), 'confronti:cost-of-living'),
 tabTarget('confronti', 'exchange', t('comparators.exchange'), 'confronti:exchange'),
 tabTarget('stats', 'livability', t('strumenti.livability'), 'stats:livability'),
 ];
 }
 if (vitaSubTab === 'companies') {
 return [
 tabTarget('confronti', 'jobs', t('comparators.jobs'), 'confronti:jobs'),
 tabTarget('guida', 'first-day', t('guide.tabs.firstDay'), 'guida:first-day'),
 tabTarget('vita', 'living-ch', t('guide.tabs.livingCH'), 'vita:living-ch'),
 ];
 }
 if (vitaSubTab === 'schools') {
 return [
 tabTarget('vita', 'nursery', t('comparators.nursery'), 'vita:nursery'),
 tabTarget('vita', 'places', t('guide.tabs.places'), 'vita:places'),
 tabTarget('guida', 'permits', t('guide.tabs.permits'), 'guida:permits'),
 ];
 }
 if (vitaSubTab === 'nursery') {
 return [
 tabTarget('vita', 'schools', t('guide.tabs.schools'), 'vita:schools'),
 tabTarget('vita', 'living-ch', t('guide.tabs.livingCH'), 'vita:living-ch'),
 tabTarget('confronti', 'cost-of-living', t('comparators.costOfLiving'), 'confronti:cost-of-living'),
 ];
 }
 if (vitaSubTab === 'places') {
 return [
 tabTarget('vita', 'transport', t('comparators.transport'), 'vita:transport'),
 tabTarget('guida', 'border', t('guide.tabs.border'), 'guida:border'),
 tabTarget('stats', 'livability', t('strumenti.livability'), 'stats:livability'),
 ];
 }
 if (vitaSubTab === 'transport') {
 return [
 tabTarget('guida', 'border', t('guide.tabs.border'), 'guida:border'),
 tabTarget('guida', 'car-cost', t('strumenti.carCost'), 'guida:car-cost'),
 tabTarget('stats', 'traffic-history', t('stats.trafficHistory'), 'stats:traffic-history'),
 ];
 }
 if (vitaSubTab === 'municipalities') {
 return [
 tabTarget('guida', 'border-map', t('comparators.borderMap'), 'guida:border-map'),
 tabTarget('vita', 'transport', t('comparators.transport'), 'vita:transport'),
 tabTarget('stats', 'livability', t('strumenti.livability'), 'stats:livability'),
 ];
 }
 }

 if (activeTab === 'stats') {
 if (statsSubTab === 'overview') {
 return [
 tabTarget('stats', 'jobs-observatory', t('stats.tabJobsObservatory'), 'stats:jobs-observatory'),
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 tabTarget('stats', 'salary-compare', t('strumenti.salaryCompare'), 'stats:salary-compare'),
 tabTarget('guida', 'border', t('guide.tabs.border'), 'guida:border'),
 ];
 }
 if (statsSubTab === 'livability') {
 return [
 tabTarget('stats', 'jobs-observatory', t('stats.tabJobsObservatory'), 'stats:jobs-observatory'),
 tabTarget('vita', 'places', t('guide.tabs.places'), 'vita:places'),
 tabTarget('vita', 'living-it', t('guide.tabs.livingIT'), 'vita:living-it'),
 tabTarget('stats', 'overview', t('stats.tabOverview'), 'stats:overview'),
 ];
 }
 if (statsSubTab === 'jobs-observatory') {
 return [
 tabTarget('stats', 'salary-compare', t('strumenti.salaryCompare'), 'stats:salary-compare'),
 tabTarget('job-board', undefined, t('jobBoard.title', getCantonI18nParams()), 'jobboard'),
 tabTarget('stats', 'overview', t('stats.tabOverview'), 'stats:overview'),
 ];
 }
 if (statsSubTab === 'salary-compare') {
 return [
 tabTarget('stats', 'jobs-observatory', t('stats.tabJobsObservatory'), 'stats:jobs-observatory'),
 tabTarget('calculator', 'ral', t('comparators.ral'), 'calculator:ral'),
 tabTarget('confronti', 'jobs', t('comparators.jobs'), 'confronti:jobs'),
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 ];
 }
 if (statsSubTab === 'traffic-history') {
 return [
 tabTarget('stats', 'jobs-observatory', t('stats.tabJobsObservatory'), 'stats:jobs-observatory'),
 tabTarget('guida', 'border', t('guide.tabs.border'), 'guida:border'),
 tabTarget('guida', 'border-map', t('comparators.borderMap'), 'guida:border-map'),
 tabTarget('vita', 'transport', t('comparators.transport'), 'vita:transport'),
 ];
 }
 if (statsSubTab === 'unemployment') {
 return [
 tabTarget('stats', 'jobs-observatory', t('stats.tabJobsObservatory'), 'stats:jobs-observatory'),
 tabTarget('stats', 'overview', t('stats.tabOverview'), 'stats:overview'),
 tabTarget('confronti', 'jobs', t('comparators.jobs'), 'confronti:jobs'),
 tabTarget('stats', 'salary-compare', t('strumenti.salaryCompare'), 'stats:salary-compare'),
 ];
 }
 if (statsSubTab === 'mortgage') {
 return [
 tabTarget('stats', 'jobs-observatory', t('stats.tabJobsObservatory'), 'stats:jobs-observatory'),
 tabTarget('confronti', 'banks', t('comparators.banks'), 'confronti:banks'),
 tabTarget('confronti', 'exchange', t('comparators.exchange'), 'confronti:exchange'),
 tabTarget('fisco', 'tax-return', t('comparators.taxReturn'), 'fisco:tax-return'),
 ];
 }
 }

 if (activeTab === 'glossario') {
 if (glossaryTerm === 'lamal' || glossaryTerm === 'cmu') {
 return [
 tabTarget('confronti', 'health', t('comparators.health'), 'confronti:health'),
 tabTarget('guida', 'permits', t('guide.tabs.permits'), 'guida:permits'),
 tabTarget('vita', 'living-ch', t('guide.tabs.livingCH'), 'vita:living-ch'),
 ];
 }
 if (glossaryTerm === 'tassoCambio') {
 return [
 tabTarget('confronti', 'exchange', t('comparators.exchange'), 'confronti:exchange'),
 tabTarget('confronti', 'banks', t('comparators.banks'), 'confronti:banks'),
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 ];
 }
 if (glossaryTerm === 'impostaAllaFonte' || glossaryTerm === 'irpef' || glossaryTerm === 'franchigia' || glossaryTerm === 'ristorni') {
 return [
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 tabTarget('fisco', 'tax-return', t('comparators.taxReturn'), 'fisco:tax-return'),
 tabTarget('fisco', 'calendar', t('guide.tabs.calendar'), 'fisco:calendar'),
 ];
 }
 if (glossaryTerm === 'avs' || glossaryTerm === 'lpp' || glossaryTerm === 'terzoPilastro') {
 return [
 tabTarget('fisco', 'pension', t('nav.pension'), 'fisco:pension'),
 tabTarget('fisco', 'pillar3', t('pension.pillar3'), 'fisco:pillar3'),
 tabTarget('stats', 'overview', t('stats.tabOverview'), 'stats:overview'),
 ];
 }
 if (glossaryTerm === 'permessoG' || glossaryTerm === 'permessoB') {
 return [
 tabTarget('guida', 'permit-compare', t('strumenti.permitCompare'), 'guida:permit-compare'),
 tabTarget('calculator', 'residency', t('comparators.residency'), 'calculator:residency'),
 tabTarget('confronti', 'health', t('comparators.health'), 'confronti:health'),
 ];
 }
 return [
 tabTarget('calculator', 'calculator', t('nav.calculator'), 'calculator:calculator'),
 tabTarget('confronti', 'exchange', t('comparators.exchange'), 'confronti:exchange'),
 tabTarget('fisco', 'tax-return', t('comparators.taxReturn'), 'fisco:tax-return'),
 ];
 }

 return [];
 };

 const ctaItemsBase = useMemo(() => getCtaItems(), [activeTab, calcolatoreSubTab, confrontiSubTab, fiscoSubTab, guidaSubTab, vitaSubTab, statsSubTab, glossaryTerm, t, translationRevision]);

 const buildCtaItems = (baseItems: CtaItem[]): CtaItem[] => {
 const extras: CtaItem[] = [];

 // Add a few additional contextual suggestions so the UI can rotate while still showing only 3.
 if (activeTab === 'calculator') {
 extras.push(
 { label: t('comparators.ral'), target: { kind: 'tab', tab: 'calculator', subTab: 'ral' }, analyticsLabel: 'calculator:ral' },
 { label: t('strumenti.payslip'), target: { kind: 'tab', tab: 'calculator', subTab: 'payslip' }, analyticsLabel: 'calculator:payslip' },
 { label: t('simulator.whatif'), target: { kind: 'tab', tab: 'calculator', subTab: 'whatif' }, analyticsLabel: 'calculator:whatif' },
 );
 } else if (activeTab === 'confronti') {
 extras.push(
 { label: t('comparators.jobs'), target: { kind: 'tab', tab: 'confronti', subTab: 'jobs' }, analyticsLabel: 'confronti:jobs' },
 { label: t('comparators.health'), target: { kind: 'tab', tab: 'confronti', subTab: 'health' }, analyticsLabel: 'confronti:health' },
 { label: t('comparators.shopping'), target: { kind: 'tab', tab: 'confronti', subTab: 'shopping' }, analyticsLabel: 'confronti:shopping' },
 );
 } else if (activeTab === 'fisco') {
 extras.push(
 { label: t('withholdingRates.navLabel'), target: { kind: 'tab', tab: 'fisco', subTab: 'withholding-rates' }, analyticsLabel: 'fisco:withholding-rates' },
 { label: t('guide.tabs.calendar'), target: { kind: 'tab', tab: 'fisco', subTab: 'calendar' }, analyticsLabel: 'fisco:calendar' },
 { label: t('nav.pension'), target: { kind: 'tab', tab: 'fisco', subTab: 'pension' }, analyticsLabel: 'fisco:pension' },
 { label: t('comparators.taxReturn'), target: { kind: 'tab', tab: 'fisco', subTab: 'tax-return' }, analyticsLabel: 'fisco:tax-return' },
 );
 } else if (activeTab === 'guida') {
 extras.push(
 { label: t('guide.tabs.permits'), target: { kind: 'tab', tab: 'guida', subTab: 'permits' }, analyticsLabel: 'guida:permits' },
 { label: t('guide.tabs.firstDay'), target: { kind: 'tab', tab: 'guida', subTab: 'first-day' }, analyticsLabel: 'guida:first-day' },
 { label: t('comparators.borderMap'), target: { kind: 'tab', tab: 'guida', subTab: 'border-map' }, analyticsLabel: 'guida:border-map' },
 );
 } else if (activeTab === 'vita') {
 extras.push(
 { label: t('guide.tabs.livingCH'), target: { kind: 'tab', tab: 'vita', subTab: 'living-ch' }, analyticsLabel: 'vita:living-ch' },
 { label: t('guide.tabs.livingIT'), target: { kind: 'tab', tab: 'vita', subTab: 'living-it' }, analyticsLabel: 'vita:living-it' },
 { label: t('comparators.transport'), target: { kind: 'tab', tab: 'vita', subTab: 'transport' }, analyticsLabel: 'vita:transport' },
 );
 } else if (activeTab === 'stats') {
 extras.push(
 { label: t('stats.tabOverview'), target: { kind: 'tab', tab: 'stats', subTab: 'overview' }, analyticsLabel: 'stats:overview' },
 { label: t('stats.trafficHistory'), target: { kind: 'tab', tab: 'stats', subTab: 'traffic-history' }, analyticsLabel: 'stats:traffic-history' },
 { label: t('strumenti.livability'), target: { kind: 'tab', tab: 'stats', subTab: 'livability' }, analyticsLabel: 'stats:livability' },
 );
 }

 const all = [...baseItems, ...extras];
 const seen = new Set<string>();
 return all.filter((item) => {
 if (seen.has(item.analyticsLabel)) return false;
 seen.add(item.analyticsLabel);
 return true;
 });
 };

 const ctaItems = useMemo(() => buildCtaItems(ctaItemsBase), [ctaItemsBase, activeTab, t, translationRevision]);

 const ctaRotationKey = useMemo(() => ctaItems.map(i => i.analyticsLabel).join('|'), [ctaItems]);

 // Memoize footer date string — avoids new Date() + toLocaleDateString() on every render (Vercel rule 5.1)
 const footerDateStr = useMemo(() => {
 const now = new Date();
 const dateTimeAttr = now.toISOString().slice(0, 7);
 const localeTag = locale === 'de' ? 'de-DE' : locale === 'fr' ? 'fr-FR' : locale === 'en' ? 'en-GB' : 'it-IT';
 const display = now.toLocaleDateString(localeTag, { month: 'long', year: 'numeric' });
 return { dateTimeAttr, display };
 }, [locale]);

 const handleCtaClick = useCallback((item: CtaItem) => {
 Analytics.trackUIInteraction('cta', 'internal-link', 'click', 'navigate', item.analyticsLabel);

 if (item.target.kind === 'tab') {
 handleSearchNavigate(item.target.tab, item.target.subTab);
 return;
 }

 // Glossary deep link
 suppressNextRouteSyncForTabRef.current = 'glossario';
 setActiveTab('glossario');
 setSeoLanding(null);
 setBlogArticle(null);
 setGlossaryTerm(item.target.term);

 const route: AppRoute = { activeTab: 'glossario', glossaryTerm: item.target.term };
 pushRoute(route);
 const seoKey = getSeoSection(route);
 updateMetaTags(seoKey);
 trackSectionView(seoKey);
 window.scrollTo({ top: 0, behavior: 'instant' });
 }, [handleSearchNavigate]);

 // --- 5-click logo easter egg: cache reset ---
 const logoClickCountRef = useRef(0);
 const logoClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
 const [showWhatsNew, setShowWhatsNew] = useState(false);

 const handleLogoClick = useCallback(() => {
 logoClickCountRef.current += 1;
 if (logoClickTimerRef.current) clearTimeout(logoClickTimerRef.current);

 if (logoClickCountRef.current >= 5) {
 logoClickCountRef.current = 0;
 // Trigger cache reset directly
 (async () => {
 try { const keys = await caches.keys(); await Promise.all(keys.map(k => caches.delete(k))); } catch {}
 localStorage.clear();
 sessionStorage.clear();
 document.cookie.split(';').forEach(c => {
 document.cookie = c.replace(/^ +/, '').replace(/=.*/, '=;expires=' + new Date(0).toUTCString() + ';path=/');
 });
 window.location.replace('/?_t=' + Date.now());
 })();
 } else {
 // Reset counter after 2s of inactivity
 logoClickTimerRef.current = setTimeout(() => {
 logoClickCountRef.current = 0;
 }, 2000);
 }
 }, []);

 // Navigation context value — shared with child components via useNavigation()
 // navigateTo() is the canonical one-call navigation: sets tab + sub-tab + pushes URL.
 const navigateTo = useCallback((tab: ActiveTab, subTab?: string, canton?: string) => {
 clearStaticArticleFallback();
 setActiveTab(tab);
 if (tab === 'calculator' && subTab) setCalcolatoreSubTab(subTab as CalcolatoreSubTab);
 else if (tab === 'confronti' && subTab) setConfrontiSubTab(subTab as ConfrontiSubTab);
 else if (tab === 'fisco' && subTab) setFiscoSubTab(subTab as FiscoSubTab);
 else if (tab === 'guida' && subTab) setGuidaSubTab(subTab as GuidaSubTab);
 else if (tab === 'vita' && subTab) setVitaSubTab(subTab as VitaSubTab);
 else if (tab === 'stats' && subTab) setStatsSubTab(subTab as StatsSubTab);
 else if (tab === 'blog' && subTab) setBlogArticle(subTab as BlogArticleId);
 else if (tab === 'job-board' && subTab) setJobSlug(subTab);
 else if (tab === 'autore') setAuthor(subTab || null);
 // Programmatic nav into the blog tab defaults to the cross-border section.
 if (tab === 'blog') { setSwissArticle(null); setCantonArticle(null); setCantonTopic(null); setBlogPage(null); setBlogSection('frontaliere'); }
 const route: AppRoute = { activeTab: tab };
 if (tab === 'calculator') route.calcolatoreSubTab = (subTab || calcolatoreSubTab) as CalcolatoreSubTab;
 if (tab === 'confronti') route.confrontiSubTab = (subTab || confrontiSubTab) as ConfrontiSubTab;
 if (tab === 'fisco') route.fiscoSubTab = (subTab || fiscoSubTab) as FiscoSubTab;
 if (tab === 'guida') route.guidaSubTab = (subTab || guidaSubTab) as GuidaSubTab;
 if (tab === 'vita') route.vitaSubTab = (subTab || vitaSubTab) as VitaSubTab;
 if (tab === 'stats') route.statsSubTab = (subTab || statsSubTab) as StatsSubTab;
 if (tab === 'blog' && subTab) route.blogArticle = subTab as BlogArticleId;
 if (tab === 'job-board' && subTab) route.jobSlug = subTab;
 if (tab === 'job-board' && canton) route.jobBoardCanton = canton;
 if (tab === 'autore') {
 if (subTab) route.author = subTab;
 }
 pushRoute(route);
 // Scroll to top on programmatic navigation, except when returning to the job-board
 // list (JobBoard manages its own scroll restoration in that case).
 if (!(tab === 'job-board' && !subTab)) {
 window.scrollTo({ top: 0, behavior: 'instant' });
 }
 }, [calcolatoreSubTab, clearStaticArticleFallback, confrontiSubTab, fiscoSubTab, guidaSubTab, vitaSubTab, statsSubTab]);

 // JobAlertForm parks a guest's criteria before sending them to the existing
 // profile auth screen. Re-enter the board after auth so the mounted form can
 // consume and replay that intent instead of leaving the visitor on profile.
 useEffect(() => {
  if (activeTab !== 'profile' || !authUser?.uid || !peekPendingJobAlert()) return;
  navigateTo('job-board');
 }, [activeTab, authUser?.uid, navigateTo]);

 const navContextValue = useMemo<NavigationContextType>(() => ({
 activeTab, calcolatoreSubTab, confrontiSubTab, fiscoSubTab,
 guidaSubTab, vitaSubTab, statsSubTab, isDarkMode, isFocusMode,
 setActiveTab: setActiveTab as any, setCalcolatoreSubTab: setCalcolatoreSubTab as any,
 setConfrontiSubTab: setConfrontiSubTab as any, setFiscoSubTab: setFiscoSubTab as any,
 setGuidaSubTab: setGuidaSubTab as any, setVitaSubTab: setVitaSubTab as any,
 setStatsSubTab: setStatsSubTab as any, toggleTheme, setIsFocusMode,
 navigateTo,
 }), [activeTab, calcolatoreSubTab, confrontiSubTab, fiscoSubTab, guidaSubTab, vitaSubTab, statsSubTab, isDarkMode, isFocusMode, toggleTheme, navigateTo]);

 // FRO-310: Critical IT translations are loaded synchronously (it-critical.ts, ~4KB).
 // isTranslationsReady() returns true immediately — no skeleton gate needed.
 // Full translations (it-core + it-calculator) still load lazily in background.

 // FRO-367: TabContentContext passes app-level state to lazy tab components.
 const tabContentValue = useMemo<TabContentState>(() => ({
 inputs, setInputs, setInputsAutomatic, result: visibleResult, isResultStale, handleCalculate,
 showDeferredHomeWidgets, seoLanding, setSeoLanding,
 userProfile, authUser, authLoading, isPrivilegedAdmin,
 googleSignIn, facebookSignIn,
 adminGoogleButtonRef, adminGoogleButtonReady,
 taxReturnCountry, setTaxReturnCountry,
 borderCrossing, setBorderCrossing,
 blogArticle, setBlogArticle,
 jobSlug, setJobSlug,
 setActiveTab: setActiveTab as any, navigateTo,
 setContactPrefill, glossaryTerm, setGlossaryTerm,
 }), [inputs, visibleResult, isResultStale, handleCalculate, showDeferredHomeWidgets, seoLanding, userProfile, authUser, authLoading, isPrivilegedAdmin, googleSignIn, facebookSignIn, adminGoogleButtonReady, taxReturnCountry, borderCrossing, blogArticle, jobSlug, navigateTo, glossaryTerm]);

 // Desktop side-rail ads (≥1400px): wrap the SPA <main> in the 3-col rail grid
 // on content tabs that have empty desktop gutters (index.css already reserves
 // them for side-rails). Excludes tabs that own their rails (blog→BlogArticles,
 // job-board→JobBoard) or are full-width (admin). Below xlw / on excluded tabs
 // the wrapper is `display:contents`, so layout is byte-identical to before.
 // Rails here are NARROW (160px, 160x600 skyscraper) — not the 300px half-page
 // rails of blog/job-detail. These tabs are wide interactive tools (calculator
 // form | results), not single-column reading content, so a 300px×2 + gap
 // reservation squeezed the centre cell to ~840px at 1500px and cramped the
 // form/results columns (the calculator was unreadable on desktop). 160px keeps
 // the centre ~1120px at 1500px while still serving side-rail ads ≥1400px.
 const sideRailEligible = !staticOverlay && !['admin', 'blog', 'job-board', 'plate-auctions', 'petition'].includes(activeTab);

 // Rail geometry is CONSTANT after first paint (CLS, #20409/#20411): the
 // 160px gutters stay reserved whatever the ad stacks resolve (adblock / no
 // fill leaves an empty gutter instead of a post-paint column shift). Never
 // write grid-template-columns from an effect or a `style` prop here; the
 // columns come from classes / `--ft-rail-w-*` custom properties only.

 return (
 <ErrorBoundary>
 <TabContentContext.Provider value={tabContentValue}>
 <NavigationContext.Provider value={navContextValue}>
 {/* AUTO ADS POLICY (2026-05-19 reversal — RPM > CLS, see project_adsense_may19).
  * Previously the whole app opted out of in-page Auto Ads via
  * `data-no-auto-ads="inside"` to fix mobile p75 CLS 0.51. AdSense console
  * audit on 2026-05-19 showed "0 in-page ads" in the site preview, with
  * coverage stuck at 42-49% (was 65.7% pre-Apr 26). In-page Auto Ads are
  * the single biggest unused revenue lever.
  *
  * The blanket opt-out is removed. CLS is bounded by:
  *  - Manual AdSenseBanner slots reserve placeholderMinHeight 220-400px
  *    (services/adsenseSlots.ts) before fill.
  *  - Anchor + Vignette overlays are position:fixed (zero CLS).
  *  - `data-ad-frequency-hint=60s` on the AdSense loader caps interstitial
  *    churn during SPA navigation (AdSenseBanner.tsx:141).
  *  - Per-page `disableAutoAds` in build-plugins/htmlTemplate.ts is preserved
  *    for "drive-by" SEO landings where bounce ≥97% (F8/F6/F2). */}
 {/* overflow-x-clip (not overflow-hidden): still clips horizontal overflow from
     3rd-party widgets/auto-ads, but — unlike `hidden` — does NOT turn this into
     a scroll container, so window-relative `position: sticky` keeps working for
     the desktop side-rail ad chain below. `hidden` here silently broke every
     sticky descendant (the rails went blank past the first screenful on long
     articles). overflow-y stays visible (the min-h-screen column grows with
     content, so nothing vertical was ever clipped). */}
 {/* No viewport floor while a static <main> after #root owns the body: it
     would push that body below the first screen. */}
 <div className={`app-shell-col ${(staticOverlay || staticSnapshotOwnsBody) ? '' : 'min-h-screen'} relative flex flex-col font-sans text-strong transition-colors duration-300 overflow-x-clip`}>
 {/* Skip-to-content: first focusable element so keyboard users — and browser
  * AI agents reading the accessibility tree — can bypass the nav/header chrome
  * and jump straight to <main id="main-content"> (WCAG 2.4.1 Bypass Blocks;
  * Google AI agent-readiness guidance). Rendered only on SPA routes where the
  * React <main> is mounted, so the anchor target always resolves. */}
 {!staticOverlay && !staticSnapshotOwnsBody && (
 <a
 href="#main-content"
 className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[300] focus:px-4 focus:py-2 focus:rounded-lg focus:bg-accent focus:text-on-accent focus:text-sm focus:font-semibold focus:shadow-lg focus:no-underline focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-accent"
 >
 {t('a11y.skipToContent')}
 </a>
 )}
 <div className="absolute inset-0 bg-surface-alt -z-20 [contain:strict]"></div>

 {/* LinkedIn OAuth2 callback processing overlay */}
 {(linkedInCallbackProcessing || linkedInCallbackError) && (
 <div role={linkedInCallbackError ? 'alert' : 'status'} aria-live="polite" className="fixed inset-0 z-[200] flex flex-col items-center justify-center bg-surface">
 <div className="flex flex-col items-center gap-4 text-center px-6">
 <div className="w-12 h-12 rounded-xl bg-[#0A66C2] flex items-center justify-center">
 <svg className="w-7 h-7 text-on-accent" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 0 1-2.063-2.065 2.064 2.064 0 1 1 2.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>
 </div>
 {linkedInCallbackProcessing && <Loader2 className="w-6 h-6 animate-spin text-[#0A66C2]" />}
 <p className="text-body text-sm font-medium">
 {linkedInCallbackError
 ? linkedInCallbackCopy.failed
 : linkedInCallbackCopy.inProgress}
 </p>
 {linkedInCallbackError && linkedInCallbackReturnPath && (
 <div className="mt-2 flex w-full max-w-sm flex-col gap-3">
 <button
 type="button"
 onClick={() => { void signInWithLinkedIn(linkedInCallbackReturnPath); }}
 className="rounded-xl bg-accent px-5 py-3 text-sm font-semibold text-on-accent"
 >
 {linkedInCallbackCopy.retry}
 </button>
 <button
 type="button"
 onClick={() => window.location.replace(linkedInCallbackReturnPath)}
 className="rounded-xl border border-edge bg-surface-alt px-5 py-3 text-sm font-semibold text-heading"
 >
 {linkedInCallbackReturnIsJob ? linkedInCallbackCopy.returnToJob : linkedInCallbackCopy.returnToPage}
 </button>
 {linkedInCallbackReturnIsJob && (
 <p className="text-subtle text-sm">{linkedInCallbackCopy.jobSignInHint}</p>
 )}
 </div>
 )}
 </div>
 </div>
 )}

 {/* CompanyAlert confirmation follow-up. The backend marker is explicit
     recovery for another-device/storage/auth failures; this is deliberately
     separate from the generic newsletter welcome. */}
 {companyFollowFollowup?.required && (
 <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 backdrop-blur-sm animate-fade-in">
 <div
  className="bg-surface rounded-2xl shadow-2xl p-8 max-w-lg mx-4 text-center border border-edge"
  role="dialog"
  aria-modal="true"
  aria-labelledby="company-followup-title"
 >
  <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-warning-subtle mb-4">
   <span className="text-3xl" aria-hidden="true">🔔</span>
  </div>
  <h2 id="company-followup-title" className="text-2xl font-bold text-heading mb-2">
   {companyFollowupCopy.title}
  </h2>
  <p className="text-subtle mb-6">
   {companyFollowRetry ? companyFollowupCopy.retryBody : companyFollowupCopy.body}
  </p>
  <div className="space-y-3">
   {companyFollowRetry && (
   <button
    type="button"
    disabled={companyFollowRetrying}
    onClick={() => {
     const retry = companyFollowRetry;
     if (retry) void retry();
    }}
    className="w-full px-6 py-3 bg-accent hover:bg-accent-hover disabled:opacity-60 text-on-accent font-medium rounded-xl transition-colors"
   >
    {companyFollowRetrying ? '…' : companyFollowupCopy.retry}
   </button>
   )}
   <a
    href={companyFollowFollowup.sourcePath || '/'}
    className="w-full inline-flex items-center justify-center px-6 py-3 border border-edge text-body hover:bg-surface-alt font-medium rounded-xl transition-colors"
   >
    {companyFollowupCopy.action}
   </a>
   <button
    type="button"
    onClick={() => setCompanyFollowFollowup(null)}
    className="text-sm text-subtle hover:text-body underline"
   >
    {companyFollowupCopy.close}
   </button>
  </div>
 </div>
 </div>
 )}

 {/* Newsletter confirmation welcome overlay */}
 {showNewsletterWelcome && (
 <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 backdrop-blur-sm animate-fade-in">
 <div className="bg-surface rounded-2xl shadow-2xl p-8 max-w-lg mx-4 text-center border border-edge">
 <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-success-subtle mb-4">
 <svg className="w-8 h-8 text-success" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
 </div>
 <h2 className="text-2xl font-bold text-heading mb-2">{t('newsletter.welcome.title')}</h2>
 <p className="text-subtle mb-6">{t('newsletter.welcome.description')}</p>
 <div className="space-y-3 text-left mb-6">
 <div className="flex items-start gap-3 p-3 rounded-lg bg-accent-subtle">
 <span className="text-accent mt-0.5">💱</span>
 <div>
 <p className="text-sm font-medium text-strong">{t('newsletter.exchangeRate')}</p>
 <p className="text-xs text-subtle">{t('newsletter.weeklyRate')}</p>
 </div>
 </div>
 <div className="flex items-start gap-3 p-3 rounded-lg bg-warning-subtle">
 <span className="text-warning mt-0.5">🚗</span>
 <div>
 <p className="text-sm font-medium text-strong">{t('newsletter.borderTraffic')}</p>
 <p className="text-xs text-subtle">{t('newsletter.timesAndTips')}</p>
 </div>
 </div>
 <div className="flex items-start gap-3 p-3 rounded-lg bg-success-subtle">
 <span className="text-success mt-0.5">📋</span>
 <div>
 <p className="text-sm font-medium text-strong">{t('newsletter.taxNews')}</p>
 <p className="text-xs text-subtle">{t('newsletter.deadlinesAndChanges')}</p>
 </div>
 </div>
 </div>
 <button
 onClick={() => setShowNewsletterWelcome(false)}
 className="w-full px-6 py-3 bg-accent hover:bg-accent-hover text-on-accent font-medium rounded-xl transition-colors"
 >
 {t('newsletter.welcome.cta')}
 </button>
 </div>
 </div>
 )}

 {/* Newsletter unsubscribe confirmation */}
 {unsubscribeMsg && (
 <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] bg-surface border border-edge rounded-xl shadow-xl px-6 py-4 max-w-md text-center animate-fade-in">
 <p className="text-sm text-body">{unsubscribeMsg}</p>
 {/* #5711 — the re-subscription is a BUTTON, never a link. A link is
 something a crawler follows; a press is something a person does.
 Rendered only when the arriving credential was good enough to
 perform the write, so it is never a control that answers "Link non
 valido" when pressed. */}
 {pendingResubscribe && newsletterActionEmail && (
 <button
 type="button"
 onClick={() => {
 const run = pendingResubscribe;
 setPendingResubscribe(null);
 void run();
 }}
 className="mt-2 min-h-[44px] inline-flex items-center px-4 rounded-lg bg-accent hover:bg-accent-hover text-on-accent text-xs font-medium transition-colors"
 >
 {newsletterActionType === 'resubscribe'
 ? 'Conferma la riattivazione'
 : 'Re-iscriviti alla newsletter'}
 </button>
 )}
 <button onClick={() => setUnsubscribeMsg(null)} className="mt-2 min-h-[44px] inline-flex items-center text-xs text-accent hover:underline">{t('common.close')}</button>
 </div>
 )}

 {/* Navbar */}
 <nav ref={mainNavRef} aria-label="Navigazione principale" className={hideSiteNavigation ? 'hidden' : 'sticky top-0 z-50 bg-surface/95 border-b border-edge/50 shadow-sm transition-colors duration-300'}>
 <div className="max-w-[2400px] w-[95%] mx-auto px-4 sm:px-6">
 <div className="flex justify-between h-14 md:h-20 items-center">
 {/* Logo Section */}
 <a href={buildPath({ activeTab: 'calculator' })} onClick={(e) => { e.preventDefault(); handleLogoClick(); handleTabChange('calculator'); }} className="flex items-center gap-3 max-[375px]:gap-2 cursor-pointer no-underline" aria-label="Frontaliere Ticino — Analisi Fiscale 2026">
 <div className="relative group">
 <div className="absolute -inset-1 bg-gradient-to-r from-accent-strong to-accent-strong rounded-xl blur opacity-25 group-hover:opacity-50 transition duration-200"></div>
 <div className="relative bg-surface p-2 rounded-xl text-accent ring-1 ring-edge">
 <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" className="w-[22px] h-[22px] transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 transition-transform">
 <rect x="10" y="10" width="80" height="80" rx="16" fill="#1e293b" />
 <rect x="22" y="22" width="56" height="20" rx="4" fill="#94a3b8" />
 {/* CH Button */}
 <rect x="22" y="52" width="24" height="24" rx="6" fill="#dc2626" />
 <path d="M34 58v12M28 64h12" stroke="white" strokeWidth="3" strokeLinecap="round" />
 {/* IT Button */}
 <mask id="m-logo">
 <rect x="54" y="52" width="24" height="24" rx="6" fill="white" />
 </mask>
 <g mask="url(#m-logo)">
 <rect x="54" y="52" width="8" height="24" fill="#16a34a" />
 <rect x="62" y="52" width="8" height="24" fill="white" />
 <rect x="70" y="52" width="8" height="24" fill="#dc2626" />
 </g>
 </svg>
 </div>
 </div>
 <div>
 <span className="text-base sm:text-lg font-bold text-strong leading-none tracking-tight whitespace-nowrap max-[375px]:block max-[375px]:w-min max-[375px]:whitespace-normal max-[375px]:text-sm max-[375px]:leading-tight">
 {t('app.title')}
 </span>
 <p className="hidden sm:block text-xs text-muted font-bold uppercase tracking-widest mt-0.5">{t('nav.subtitle')}</p>
 </div>
 </a>
 
 {/* Navigation Links — hidden on mobile, shown on md+ */}
 <div role="tablist" aria-label="Navigazione principale" className="hidden md:flex items-center gap-1 mx-2 lg:mx-4 whitespace-nowrap flex-1 min-w-0 justify-between overflow-hidden">
 <a
 href={buildPath({ activeTab: 'job-board' })}
 role="tab" aria-selected={activeTab === 'job-board'}
 onClick={(e) => { e.preventDefault(); handleTabChange('job-board'); }}
 onMouseEnter={() => prefetchTab('job-board')}
 aria-label={jobsNavLabel}
 className={`relative flex-1 min-w-0 px-1.5 lg:px-2 py-3 min-h-[44px] text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 group no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 ${activeTab === 'job-board' ? 'text-accent' : 'text-tab-inactive-text hover:text-strong'}`}
 >
 <Briefcase size={16} aria-hidden="true" />
 <span className="hidden xl:inline whitespace-nowrap">{jobsNavLabel}</span>
 {activeTab === 'job-board' && (
 <span className="absolute bottom-0 left-0 w-full h-0.5 bg-accent rounded-full animate-fade-in" />
 )}
 </a>

 <a
 href={buildPath({ activeTab: 'calculator' })}
 role="tab" aria-selected={activeTab === 'calculator'}
 onClick={(e) => { e.preventDefault(); handleTabChange('calculator'); }}
 onMouseEnter={() => prefetchTab('calculator')}
 aria-label={t('nav.simulator')}
 className={`relative flex-1 min-w-0 px-1.5 lg:px-2 py-3 min-h-[44px] text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 group no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 ${activeTab === 'calculator' ? 'text-accent' : 'text-tab-inactive-text hover:text-strong'}`}
 >
 <Calculator size={16} aria-hidden="true" />
 <span className="hidden xl:inline whitespace-nowrap">{t('nav.simulator')}</span>
 {activeTab === 'calculator' && (
 <span className="absolute bottom-0 left-0 w-full h-0.5 bg-accent rounded-full animate-fade-in" />
 )}
 </a>

 <a
 href={buildPath({ activeTab: 'confronti' })}
 role="tab" aria-selected={activeTab === 'confronti'}
 onClick={(e) => { e.preventDefault(); handleTabChange('confronti'); }}
 onMouseEnter={() => prefetchTab('confronti')}
 aria-label={t('nav.confronti')}
 className={`relative flex-1 min-w-0 px-1.5 lg:px-2 py-3 min-h-[44px] text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 group no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 ${activeTab === 'confronti' ? 'text-accent' : 'text-tab-inactive-text hover:text-strong'}`}
 >
 <Layers size={16} aria-hidden="true" />
 <span className="hidden xl:inline whitespace-nowrap">{t('nav.confronti')}</span>
 {activeTab === 'confronti' && (
 <span className="absolute bottom-0 left-0 w-full h-0.5 bg-accent rounded-full animate-fade-in" />
 )}
 </a>

 <a
 href={buildPath({ activeTab: 'fisco' })}
 role="tab" aria-selected={activeTab === 'fisco'}
 onClick={(e) => { e.preventDefault(); handleTabChange('fisco'); }}
 onMouseEnter={() => prefetchTab('fisco')}
 aria-label={t('nav.fisco')}
 className={`relative flex-1 min-w-0 px-1.5 lg:px-2 py-3 min-h-[44px] text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 group no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 ${activeTab === 'fisco' ? 'text-accent' : 'text-tab-inactive-text hover:text-strong'}`}
 >
 <PiggyBank size={16} aria-hidden="true" />
 <span className="hidden xl:inline whitespace-nowrap">{t('nav.fisco')}</span>
 {activeTab === 'fisco' && (
 <span className="absolute bottom-0 left-0 w-full h-0.5 bg-accent rounded-full animate-fade-in" />
 )}
 </a>

 <a
 href={buildPath({ activeTab: 'guida' })}
 role="tab" aria-selected={activeTab === 'guida'}
 onClick={(e) => { e.preventDefault(); handleTabChange('guida'); }}
 onMouseEnter={() => prefetchTab('guida')}
 aria-label={t('nav.guida')}
 className={`relative flex-1 min-w-0 px-1.5 lg:px-2 py-3 min-h-[44px] text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 group no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 ${activeTab === 'guida' ? 'text-accent' : 'text-tab-inactive-text hover:text-strong'}`}
 >
 <BookOpen size={16} aria-hidden="true" />
 <span className="hidden xl:inline whitespace-nowrap">{t('nav.guida')}</span>
 {activeTab === 'guida' && (
 <span className="absolute bottom-0 left-0 w-full h-0.5 bg-accent rounded-full animate-fade-in" />
 )}
 </a>

 <a
 href={buildPath({ activeTab: 'vita' })}
 role="tab" aria-selected={activeTab === 'vita'}
 onClick={(e) => { e.preventDefault(); handleTabChange('vita'); }}
 onMouseEnter={() => prefetchTab('vita')}
 aria-label={t('nav.vita')}
 className={`relative flex-1 min-w-0 px-1.5 lg:px-2 py-3 min-h-[44px] text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 group no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 ${activeTab === 'vita' ? 'text-accent' : 'text-tab-inactive-text hover:text-strong'}`}
 >
 <Home size={16} aria-hidden="true" />
 <span className="hidden xl:inline whitespace-nowrap">{t('nav.vita')}</span>
 {activeTab === 'vita' && (
 <span className="absolute bottom-0 left-0 w-full h-0.5 bg-accent rounded-full animate-fade-in" />
 )}
 </a>


 </div>

 {/* Actions — slim on mobile (search + locale + hamburger), full on md+ */}
 {/* SilentErrorBoundary: contains React #31 / render errors in this nav-actions
  *  cluster (lazy-loaded LanguageSelector, WhatsNewBell, SiteSearch, profile
  *  menu) so a transient render failure in any header widget does not blank
  *  the whole homepage. The error is still reported to Analytics with a
  *  `nav-actions` boundary tag so we keep visibility on root causes. */}
 <SilentErrorBoundary boundary="nav-actions" fallback={<div className="w-9 h-9" aria-hidden="true" />}>
 <div className="flex items-center gap-0.5 sm:gap-1.5 pl-2 sm:pl-4 border-l border-edge shrink-0 min-w-fit">
 {/* Search — always visible */}
 {showDeferredHomeWidgets ? (
 <Suspense fallback={<div className="w-9 h-9" />}><SiteSearch onNavigate={handleSearchNavigate} /></Suspense>
 ) : (
 <div className="w-9 h-9" aria-hidden="true" />
 )}

 {/* Gamification — headless (tracking for everyone, toasts for registered users) */}
 {showDeferredHomeWidgets && (
 <div className="hidden">
 <Suspense fallback={null}><GamificationWidget showPopups={showGamificationPopups} /></Suspense>
 </div>
 )}

 {/* Language selector — always visible. Sized fallback reserves the 44x44
  * button box so the lazy chunk mounting doesn't shift the header row (CLS). */}
 <Suspense fallback={<div className="min-w-[44px] min-h-[44px]" aria-hidden="true" />}><LanguageSelector /></Suspense>

 {/* WhatsNew bell — desktop only */}
 <div className="hidden md:block">
 <Suspense fallback={<div className="min-w-[44px] min-h-[44px]" aria-hidden="true" />}><WhatsNewBellLazy onClick={() => setShowWhatsNew(true)} /></Suspense>
 </div>

 {/* Dark mode toggle — desktop only */}
 <button
 onClick={toggleTheme}
 className="hidden md:flex p-2 rounded-xl text-muted hover:bg-surface-raised transition-colors shrink-0 min-w-[44px] min-h-[44px] items-center justify-center"
 aria-label={isDarkMode ? t('app.lightMode') : t('app.darkMode')}
 >
 {isDarkMode ? <Sun size={18} className="text-warning" /> : <Moon size={18} className="text-subtle" />}
 </button>

 {/* Profile / Login — desktop only */}
 <div className="hidden md:block">
 {authUser ? (
 <button
 onClick={() => handleTabChange('profile')}
 className={`p-1 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-[color,background-color,border-color,box-shadow] shrink-0 ${activeTab === 'profile' ? 'ring-2 ring-accent' : 'hover:ring-2 hover:ring-edge'}`}
 aria-label={t('profile.title')}
 title={getUserDisplayName(authUser)}
 >
 {getUserPhotoURL(authUser, authUser?.uid) ? (
 <img
 src={getUserPhotoURL(authUser, authUser?.uid)!}
 alt={getUserDisplayName(authUser)}
 width={30}
 height={30}
 className="w-[30px] h-[30px] rounded-lg object-cover"
 referrerPolicy="no-referrer"
 />
 ) : (
 <div className="w-[30px] h-[30px] rounded-lg bg-accent-subtle flex items-center justify-center">
 <UserIcon size={16} className="text-accent" />
 </div>
 )}
 </button>
 ) : authLoading ? (
 <div className="w-[30px] h-[30px] rounded-lg bg-surface-raised animate-pulse shrink-0" aria-hidden="true" />
 ) : (
 <button
 onClick={() => handleTabChange('profile')}
 className="p-2 rounded-xl text-muted hover:bg-surface-raised transition-colors shrink-0 min-w-[44px] min-h-[44px] flex items-center justify-center"
 aria-label={t('profile.signIn')}
 title={t('profile.signIn')}
 >
 <LogIn size={18} />
 </button>
 )}
 </div>

 {/* Admin — desktop only */}
 {isPrivilegedAdmin && (
 <button
 onClick={() => handleTabChange('admin')}
 className={`hidden md:flex p-2 min-w-[44px] min-h-[44px] rounded-xl transition-colors shrink-0 items-center justify-center ${
 activeTab === 'admin'
 ? 'bg-danger-subtle text-danger'
 : 'text-muted hover:bg-surface-raised'
 }`}
 aria-label="Apri pannello amministrazione"
 title="Pannello amministrazione"
 >
 <Shield size={18} />
 </button>
 )}

 {/* Hamburger — mobile only */}
 <MobileMenuButton />
 </div>
 </SilentErrorBoundary>
 </div>

 {/* Mobile slide-down drawer */}
 <MobileMenuPanel>{() => (
 <>
 {/* Dark mode toggle */}
 <button
 onClick={() => { toggleTheme(); setMobileMenuOpen(false); }}
 className="flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-xl text-body hover:bg-surface-raised transition-colors w-full text-left"
 >
 {isDarkMode ? <Sun size={18} className="text-warning" /> : <Moon size={18} className="text-subtle" />}
 <span className="text-sm font-medium">{isDarkMode ? t('app.lightMode') : t('app.darkMode')}</span>
 </button>

 {/* What's New */}
 <button
 onClick={() => { setShowWhatsNew(true); setMobileMenuOpen(false); }}
 className="flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-xl text-body hover:bg-surface-raised transition-colors w-full text-left"
 >
 <Newspaper size={18} />
 <span className="text-sm font-medium">What&apos;s New</span>
 </button>

 <MobileMenuLinks onOpenTab={handleTabChange} />

 {/* Profile / Login */}
 {authUser ? (
 <button
 onClick={() => handleTabChange('profile')}
 className="flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-xl text-body hover:bg-surface-raised transition-colors w-full text-left"
 >
 {getUserPhotoURL(authUser, authUser?.uid) ? (
 <img
 src={getUserPhotoURL(authUser, authUser?.uid)!}
 alt={getUserDisplayName(authUser)}
 width={24}
 height={24}
 className="w-6 h-6 rounded-md object-cover"
 referrerPolicy="no-referrer"
 />
 ) : (
 <UserIcon size={18} className="text-accent" />
 )}
 <span className="text-sm font-medium">{t('profile.title')}</span>
 </button>
 ) : !authLoading && (
 <button
 onClick={() => handleTabChange('profile')}
 className="flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-xl text-body hover:bg-surface-raised transition-colors w-full text-left"
 >
 <LogIn size={18} />
 <span className="text-sm font-medium">{t('profile.signIn')}</span>
 </button>
 )}

 {/* Admin */}
 {isPrivilegedAdmin && (
 <button
 onClick={() => handleTabChange('admin')}
 className="flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-xl text-danger hover:bg-danger-subtle transition-colors w-full text-left"
 >
 <Shield size={18} />
 <span className="text-sm font-medium">Pannello amministrazione</span>
 </button>
 )}
 </>
 )}</MobileMenuPanel>
 </div>
 </nav>

 {/* Sub-navigation bars — hydrated on every page (including staticOverlay
  * SEO landings) so the chrome stays fully interactive even when the body
  * is a build-time static page. The static `<main class="seo-static-content">`
  * remains visible underneath; nav + sub-tab nav + footer give the user a
  * working SPA shell on top. See CLAUDE.md rule #14.
  */}
 {placeSectionMenu(<>
 {/* Sub-navigation for Calcolatore */}
 {activeTab === 'calculator' && (
 <SubTabNav
 items={[
 { key: 'calculator' as const, icon: Calculator, label: t('simulator.calculator') },
 { key: 'whatif' as const, icon: Sparkles, label: t('simulator.whatif') },
 { key: 'payslip' as const, icon: FileText, label: t('strumenti.payslip') },
 { key: 'ral' as const, icon: ClipboardList, label: t('comparators.ral') },
 { key: 'bonus' as const, icon: Gift, label: t('comparators.bonus') },
 { key: 'parental-leave' as const, icon: Baby, label: t('comparators.parentalLeave') },
 { key: 'residency' as const, icon: Home, label: t('comparators.residency') },
 { key: 'salary-quiz' as const, icon: TrendingUp, label: t('salaryQuiz.navLabel') },
 ] satisfies SubTabItem<CalcolatoreSubTab>[]}
 activeKey={calcolatoreSubTab}
 hubKey="calculator"
 hrefFor={(key) => buildPath({ activeTab: 'calculator', calcolatoreSubTab: key })}
 onSelect={(key) => {
 setCalcolatoreSubTab(key);
 Analytics.trackUIInteraction('calcolatore', 'navigazione', 'tab_sezione', 'cambio', key);
 }}
 />
 )}

 {/* Sub-navigation for Confronti */}
 {activeTab === 'confronti' && (
 <SubTabNav
 items={[
 { key: 'exchange' as const, icon: ArrowRightLeft, label: t('comparators.exchange') },
 { key: 'banks' as const, icon: Building2, label: t('comparators.banks') },
 { key: 'health' as const, icon: Heart, label: t('comparators.health') },
 { key: 'mobile' as const, icon: Phone, label: t('comparators.mobile') },
 { key: 'shopping' as const, icon: ShoppingCart, label: t('comparators.shopping') },
 { key: 'cost-of-living' as const, icon: Euro, label: t('comparators.costOfLiving') },
 { key: 'jobs' as const, icon: Briefcase, label: t('comparators.jobs') },
 { key: 'renovation' as const, icon: Hammer, label: t('comparators.renovation') },
 ] satisfies SubTabItem<ConfrontiSubTab>[]}
 activeKey={confrontiSubTab}
 hubKey="confronti"
 hrefFor={(key) => buildPath({ activeTab: 'confronti', confrontiSubTab: key })}
 onSelect={(key) => {
 setConfrontiSubTab(key);
 Analytics.trackComparatorView(key as any);
 }}
 />
 )}

 {/* Sub-navigation for Fisco & Previdenza */}
 {activeTab === 'fisco' && (
 <SubTabNav
 items={[
 { key: 'tax-return' as const, icon: FileText, label: t('comparators.taxReturn') },
 { key: 'withholding-rates' as const, icon: Banknote, label: t('withholdingRates.navLabel') },
 { key: 'calendar' as const, icon: Calendar, label: t('guide.tabs.calendar') },
 { key: 'holidays' as const, icon: Heart, label: t('guide.tabs.holidays') },
 { key: 'ristorni' as const, icon: BarChart2, label: t('guide.tabs.ristorni') },
 { key: 'pension' as const, icon: PiggyBank, label: t('nav.pension') },
 { key: 'pillar3' as const, icon: TrendingUp, label: t('pension.pillar3') },
 { key: 'tax-credit' as const, icon: Receipt, label: t('taxCredit.navLabel') },
 ] satisfies SubTabItem<FiscoSubTab>[]}
 activeKey={fiscoSubTab}
 hubKey="fisco"
 hrefFor={(key) => buildPath({ activeTab: 'fisco', fiscoSubTab: key })}
 onSelect={(key) => {
 setFiscoSubTab(key);
 Analytics.trackUIInteraction('fisco', 'navigazione', 'tab_sezione', 'cambio', key);
 }}
 />
 )}

 {/* Sub-navigation for Guida Pratica */}
 {activeTab === 'guida' && (
 <SubTabNav
 items={[
 { key: 'first-day' as const, icon: Rocket, label: t('guide.tabs.firstDay') },
 { key: 'permits' as const, icon: Shield, label: t('guide.tabs.permits') },
 { key: 'border' as const, icon: Timer, label: t('guide.tabs.border') },
 { key: 'unemployment' as const, icon: LifeBuoy, label: t('guide.tabs.unemployment') },
 { key: 'car-transfer' as const, icon: Car, label: t('guide.tabs.carTransfer') },
 { key: 'car-cost' as const, icon: Car, label: t('strumenti.carCost') },
 { key: 'permit-compare' as const, icon: Users, label: t('strumenti.permitCompare') },
 { key: 'border-map' as const, icon: Map, label: t('comparators.borderMap') },
 ] satisfies SubTabItem<GuidaSubTab>[]}
 activeKey={guidaSubTab}
 hubKey="guida"
 hrefFor={(key) => buildPath({ activeTab: 'guida', guidaSubTab: key })}
 onSelect={(key) => {
 setGuidaSubTab(key);
 Analytics.trackUIInteraction('guida', 'navigazione', 'tab_sezione', 'cambio', key);
 }}
 />
 )}

 {/* Sub-navigation for Vita in Ticino */}
 {activeTab === 'vita' && (
 <SubTabNav
 items={[
 { key: 'living-ch' as const, icon: Home, label: t('guide.tabs.livingCH') },
 { key: 'living-it' as const, icon: Users, label: t('guide.tabs.livingIT') },
 { key: 'companies' as const, icon: Building2, label: t('guide.tabs.companies', getCantonI18nParams()) },
 { key: 'schools' as const, icon: GraduationCap, label: t('guide.tabs.schools') },
 { key: 'nursery' as const, icon: School, label: t('comparators.nursery') },
 { key: 'places' as const, icon: Mountain, label: t('guide.tabs.places') },
 { key: 'transport' as const, icon: Car, label: t('comparators.transport') },
 { key: 'municipalities' as const, icon: MapPin, label: t('guide.tabs.municipalities') },
 ] satisfies SubTabItem<VitaSubTab>[]}
 activeKey={vitaSubTab}
 hubKey="vita"
 hrefFor={(key) => buildPath({ activeTab: 'vita', vitaSubTab: key })}
 onSelect={(key) => {
 setVitaSubTab(key);
 Analytics.trackUIInteraction('vita', 'navigazione', 'tab_sezione', 'cambio', key);
 }}
 onIntent={(key) => prefetchTab('vita', key)}
 />
 )}

 {/* Sub-navigation for Stats */}
 {activeTab === 'stats' && (
 <SubTabNav
 items={[
 { key: 'overview' as const, icon: Database, label: t('stats.tabOverview') },
 { key: 'livability' as const, icon: MapPin, label: t('strumenti.livability') },
 { key: 'jobs-observatory' as const, icon: Briefcase, label: t('stats.tabJobsObservatory') },
 { key: 'salary-compare' as const, icon: TrendingUp, label: t('strumenti.salaryCompare') },
 { key: 'traffic-history' as const, icon: Clock, label: t('stats.trafficHistory') },
 { key: 'unemployment' as const, icon: BarChart3, label: t('stats.tabUnemployment') },
 { key: 'mortgage' as const, icon: Home, label: t('stats.tabMortgage') },
 { key: 'fuel-prices' as const, icon: Fuel, label: t('stats.tabFuelPrices') },
 ] satisfies SubTabItem<StatsSubTab>[]}
 activeKey={statsSubTab}
 hubKey="stats"
 hrefFor={(key) => buildPath({ activeTab: 'stats', statsSubTab: key })}
 onSelect={(key) => {
 setStatsSubTab(key);
 Analytics.trackUIInteraction('statistiche', 'navigazione', 'tab_sezione', 'cambio', key);
 }}
 />
 )}

 {/* Sub-navigation for Articoli: cross-border vs Switzerland-wide and canton sections. */}
 {!staticSnapshotOwnsBody && <ArticleSectionNavigation
  route={{ activeTab }}
  activeSection={blogSection}
  onSelect={(section) => {
   clearStaticArticleFallback();
   setBlogArticle(null);
   setSwissArticle(null);
   setCantonArticle(null);
   setBlogPage(null);
   setBlogSection(section);
   Analytics.trackUIInteraction('articoli', 'navigazione', 'tab_sezione', 'cambio', section);
  }}
 />}
 </>)}

 {/* GPT ad surfaces need the framework on every job-board route, including
    * static-overlay pages where the interactive JobBoard is skipped. This
    * bootstrap is null-rendering and does not create a visible ad slot; the
    * JobBoard initializes the rewarded lifecycle after an authenticated apply click. */}
 {activeTab === 'job-board' && (
   <SafeLazy boundary="jobboard-gpt-bootstrap">
     <GptJobBoardBootstrap />
   </SafeLazy>
 )}

 {/* Main Content
  *
  * Lite-shell mode (staticOverlay): when the URL matches a build-time static
  * SEO page (per-station fuel, per-canton health premium, per-city employer
  * hub, etc.), the SEO content is emitted OUTSIDE `#root` as
  * `<main class="seo-static-content">`. We skip the React `<main>` so the
  * SPA never visually replaces the static SEO page.
  * The static content stays in place; only the top nav/header chrome
  * hydrates inside `#root`. The <footer> always renders (newsletter,
  * sitemap links, weekly employers teaser) regardless of overlay mode.
  */}
 {!staticOverlay && (
 <div
 className={staticSnapshotOwnsBody
   // Collapsed on the wrapper, not on <main>: <main> keeps its real width and
   // padding, so what mounts inside measures the layout it will be shown in,
   // and nothing of <main> changes (or transitions) at the swap.
   ? 'h-0 overflow-hidden invisible'
   : sideRailEligible ? 'ft-rail-grid-spa contents xlw:grid xlw:grid-cols-[160px_minmax(0,1fr)_160px] xlw:flex-grow xlw:gap-4' : 'contents'}
 >
 {sideRailEligible && (
 <aside className="ft-rail-aside hidden xlw:flex xlw:flex-col">
 <SafeLazy boundary="rail-ad-left"><ArticleRailAdStack side="left" narrow /></SafeLazy>
 </aside>
 )}
 <main id="main-content" tabIndex={-1} className={`flex-grow min-h-dvh mx-auto py-4 lg:py-8 scroll-mt-20 focus:outline-none transition-[max-width,padding] duration-300 ease-out relative z-10${activeTab === 'plate-auctions' ? ' plate-auctions-main' : ''} ${
 activeTab === 'admin' ? 'w-full px-3 sm:px-6' : activeTab === 'job-board' ? '!max-w-[2400px] w-full min-w-0 px-3 sm:px-4' : `!max-w-[2400px] !w-[95%] px-3 sm:px-4${(sideRailEligible || activeTab === 'plate-auctions') ? ' xlw:!w-full' : ''}`
 }`}>
 <StaticPageFrameProvider value={staticPageFrame}>
 <StaticPageHeading />
 <Suspense fallback={staticSnapshotOwnsBody ? null : <StaticPagePending fallback={<LazyFallback />} />}>
 <StaticPageTool view={activeTab === 'calculator' ? calcolatoreSubTab : activeTab}>
 {notFoundPath ? (
 <div className="max-w-2xl mx-auto">
 <NotFoundSuggestions
 path={notFoundPath}
 onNavigate={(tab, subTab) => {
 setNotFoundPath(undefined);
 // The same navigation the site search uses: it opens the sub-tab
 // the link names, not only its section.
 handleSearchNavigate(tab, subTab);
 }}
 />
 </div>
 ) : activeTab === 'calculator' ? (
 <>
 {/* Keep the first-screen copy outside the calculator body chunk so its paint
     does not wait for the calculator controls to load. */}
 <CalculatorAboveFold />
 <div className={
  calcolatoreSubTab === 'calculator'
   && seoLanding !== 'new-frontier-over20km'
   && seoLanding !== 'seasonal-vs-annual-naspi'
   ? 'mt-8'
   : ''
 }>
 <ToolSuspense fallback={staticSnapshotOwnsBody ? null : <LazyFallback />}>
 <CalcolatoreTabContent />
 {calcolatoreSubTab === 'calculator' && !seoLanding && (
 <>
 <h2 className="text-sm font-bold uppercase tracking-wider text-subtle mt-12 mb-4">
 Hub rapidi frontaliere
 </h2>
 <SafeLazy boundary="hub-seo-daily">
 <SeoDailyBanner className="mb-4" />
 </SafeLazy>
 <SafeLazy boundary="hub-quick-links">
 <QuickLinksGrid className="mb-6" />
 </SafeLazy>
 </>
 )}
 </ToolSuspense>
 </div>
 </>
 ) : activeTab === 'confronti' ? (
 <ConfrontiTabContent />
 ) : activeTab === 'fisco' ? (
 <FiscoTabContent />
 ) : activeTab === 'guida' ? (
 <GuidaTabContent />
 ) : activeTab === 'vita' ? (
 pharmacyPath ? <PharmacyDirectory page={pharmacyPath} /> : <VitaTabContent />
 ) : activeTab === 'plate-auctions' ? (
 <div className="max-xlw:max-w-7xl xlw:max-w-[1768px] mx-auto">
 <PlateAuctionsPage />
 </div>
 ) : activeTab === 'stats' ? (
 <StatsTabContent />
 ) : activeTab === 'blog' ? (
 // Widen past max-w-7xl (1280) at ≥1400px: the article view fills this
 // wrapper, so its two 300px side-rail gutters plus a ~800-970px reading
 // column fit without leaving blank margins around the grid. Mutually-exclusive
 // ranges (`max-xlw:` < 1400, `xlw:` ≥ 1400) so the cascade order can't pin it
 // to 7xl. Inner views self-cap (list at max-w-5xl), so only the article
 // detail actually uses the extra width.
 <div className="max-xlw:max-w-7xl xlw:max-w-[1600px] mx-auto">
 <BlogArticles
 section={blogSection}
 topic={cantonTopic}
 onCantonTopicReady={markCantonTopicReady}
 deferUntilCantonTopicReady={cantonTopicDeferUntilReady}
  articleReadyKey={articleStaticFallbackKey ?? undefined}
  onArticleReady={markStaticArticleReady}
  consumeStaticArticleListClick={consumeStaticArticleListClick}
  deferUntilArticleReady={articleStaticFallback}
 selectedArticle={blogSection === 'svizzera' ? swissArticle : blogSection.startsWith('canton-') ? cantonArticle : blogArticle}
 page={blogPage ?? undefined}
 onPageChange={(nextPage) => setBlogPage(nextPage)}
 onSelectArticle={(id) => {
   clearStaticArticleFallback();
   if (blogSection === 'svizzera') setSwissArticle(id);
   else if (blogSection.startsWith('canton-')) setCantonArticle(id);
   else setBlogArticle(id as BlogArticleId);
 }}
 />
 </div>
 ) : activeTab === 'petition' ? (
 <div className="max-w-5xl mx-auto">
 <StabioDossoPetitionPage />
 </div>
 ) : activeTab === 'privacy' ? (
 <div>
 <PrivacyPolicy />
 </div>
 ) : activeTab === 'terms' ? (
 <div>
 <TermsOfService />
 </div>
 ) : activeTab === 'chi-siamo' ? (
 <div>
 <ChiSiamo />
 </div>
 ) : activeTab === 'correzioni' ? (
 <div>
 <Correzioni />
 </div>
 ) : activeTab === 'subscribe' ? (
 <div>
 <SubscribePage />
 </div>
 ) : activeTab === 'metodologia' ? (
 <div>
 <Metodologia />
 </div>
 ) : activeTab === 'autore' ? (
 <div>
 <AutorePage slug={author || ''} />
 </div>
 ) : activeTab === 'data-deletion' ? (
 <div>
 <DataDeletion />
 </div>
 ) : activeTab === 'email-confirmed' ? (
 <div>
 <EmailConfirmed />
 </div>
 ) : activeTab === 'newsletter-preferences' ? (
 <div>
 <NewsletterPreferences />
 </div>
 ) : activeTab === 'followed-companies' ? (
 <div>
 <FollowedCompaniesPage />
 </div>
 ) : activeTab === 'gamification' ? (
 <div className="max-w-7xl mx-auto">
 <GamificationPage />
 </div>
 ) : activeTab === 'forum' ? (
 <div className="max-w-7xl mx-auto">
 <CommunityForum />
 </div>
 ) : activeTab === 'api-status' ? (
 <div className="max-w-7xl mx-auto">
 <ApiStatus />
 </div>
 ) : activeTab === 'contact' ? (
 <div className="max-w-7xl mx-auto">
 <ContactPage prefill={contactPrefill} onPrefillConsumed={() => setContactPrefill(null)} />
 </div>
 ) : activeTab === 'publish' ? (
 <div className="max-w-7xl mx-auto">
 <PublisherPublishPage />
 </div>
 ) : activeTab === 'publisher-dashboard' ? (
 <div className="max-w-7xl mx-auto">
 <PublisherDashboardPage />
 </div>
 ) : activeTab === 'journalist-dashboard' ? (
 <div className="max-w-7xl mx-auto">
 <JournalistDashboardPage />
 </div>
 ) : activeTab === 'for-employers' ? (
 <div className="max-w-7xl mx-auto">
 <ForEmployersPage />
 </div>
 ) : activeTab === 'direct-employers' ? (
 <PublisherFreePublishPage />
 ) : activeTab === 'permanent-employers' ? (
 <PermanentEmployersPage />
 ) : activeTab === 'employer-qr' ? (
 <DirectEmployerQrPage />
 ) : activeTab === 'employer-insights' ? (
 <EmployerInsightsPage />
 ) : activeTab === 'partners' ? (
 <div className="max-w-7xl mx-auto">
 <PartnerServices />
 </div>
 ) : activeTab === 'consulting' ? (
 <div className="max-w-7xl mx-auto">
 <ConsultingPage />
 </div>
 ) : activeTab === 'press-kit' ? (
 <div className="max-w-7xl mx-auto">
 <PressKit />
 </div>
 ) : activeTab === 'job-board' ? (
 // Full-bleed at ≥1400px: job-detail spans the whole main column (the
 // `xlw:!w-full` opt-in on <main> drops the 95% side gutters) and the
 // wrapper itself is uncapped, so the 300px | content | 300px rail grid
 // stretches edge-to-edge and the reclaimed lateral margins widen the
 // centre column instead of sitting as empty white bands beside the rails.
 // Mutually-exclusive ranges (`max-xlw:` < 1400 keeps the 7xl cap; `xlw:` ≥
 // 1400) so the v4 cascade can't pin it to 7xl. Inner list view self-caps
 // (max-w-6xl), so only the rail'd detail/gate views use the full width.
 <div className="max-xlw:max-w-7xl xlw:max-w-none mx-auto">
 {typeof window !== 'undefined' && isPasteLinkApplicationPath(window.location.pathname) ? (
 <PasteLinkApplicationPage
  authUser={authUser}
  authLoading={authLoading || newsletterAutologinInFlight}
  onRequireAuth={() => void googleSignIn()}
  locationSearch={locationSearch}
 />
 ) : (typeof window !== 'undefined' && (() => {
  const searchParams = new URLSearchParams(locationSearch);
  return Boolean(searchParams.get('application_concierge_service_id'))
   || searchParams.get('application_concierge') === '1'
   || isApplicationConciergePath(window.location.pathname);
 })()) ? (
 <ApplicationConciergePortal
  key={typeof window !== 'undefined' && new URLSearchParams(locationSearch).get('application_concierge_service_id')
    ? `${authUser?.uid ?? 'anonymous'}:${new URLSearchParams(locationSearch).get('application_concierge_service_id')}:${window.location.pathname}`
    : `application-concierge-entry:${typeof window !== 'undefined' ? window.location.pathname : '/'}`}
  serviceId={new URLSearchParams(locationSearch).get('application_concierge_service_id')}
  locationSearch={locationSearch}
  entry={typeof window !== 'undefined' && (new URLSearchParams(locationSearch).get('application_concierge') === '1' || isApplicationConciergePath(window.location.pathname))}
  authUser={authUser}
  authLoading={authLoading || newsletterAutologinInFlight}
  onRequireAuth={() => void googleSignIn()}
 />
 ) : <JobBoard
 key={authUser?.uid ?? 'anonymous'}
 initialJobSlug={jobSlug || undefined}
 locationSearch={locationSearch}
 initialFilterParams={jobBoardFilterParams}
 initialFilterCanton={typeof window !== 'undefined' ? (parsePath(window.location.pathname).route.jobBoardCanton ?? null) : null}
 onFilterParamsConsumed={() => setJobBoardFilterParams(null)}
 onBoardRequested={openJobBoardFromSnapshot}
 snapshotReleased={jobBoardSnapshotReadyPath === contextualPath}
 snapshotOwnsBody={jobBoardStaticFallback}
 isLoggedIn={!!authUser}
 authUser={authUser}
 authLoading={authLoading}
 enablePersonalization={enablePersonalization}
 enableApplicationIntentRanking={enableApplicationIntentRanking}
 behaviorHydrationRevision={behaviorHydrationRevision}
 userProfile={userProfile}
 onGoogleAuthRequired={googleSignIn}
 onFacebookAuthRequired={facebookSignIn}
 onRequireAuth={() => {
 navigateTo('profile' as any);
 }}
 onJobRouteChange={(slug, canton) => {
 setStaticOverlay(false);
 setJobSlug(slug || null);
 // Canton-aware: carry the job/hub canton so the pushed URL stays on the
 // correct section (/cerca-lavoro-zurigo/…) instead of collapsing onto the
 // legacy TI default (table.jobBoard). staticOverlay stays false so the
 // React view keeps rendering on this soft-nav.
 pushRoute({ activeTab: 'job-board' as any, ...(canton ? { jobBoardCanton: canton } : {}), ...(slug ? { jobSlug: slug } : {}) });
 // Scroll to top when entering a job detail; JobBoard handles list restoration.
 if (slug) window.scrollTo({ top: 0, behavior: 'instant' });
 }}
 onPostJob={() => {
 navigateTo('for-employers' as any);
 }}
 />}
 </div>
 ) : activeTab === 'profile' ? (
 <div className="max-w-7xl mx-auto">
 {authUser && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('profile_view') === 'applications'
  ? <PaidAssistedApplicationsPage user={authUser} />
  : <UserProfile />}
 </div>
 ) : activeTab === 'morning' ? (
 <div className="max-w-7xl mx-auto">
 <MorningDashboard />
 </div>
 ) : activeTab === 'glossario' ? (
 <div className="max-w-7xl mx-auto">
 <Glossary initialEntry={glossaryTerm || undefined} />
 </div>
 ) : activeTab === 'dialetto' ? (
 <div className="max-w-7xl mx-auto">
 <TicineseDialect />
 </div>
 ) : activeTab === 'faq' ? (
 <div className="max-w-7xl mx-auto">
 <FaqSection />
 </div>
 ) : activeTab === 'sitemap' ? (
 <div className="max-w-7xl mx-auto">
 <SiteMapPage />
 </div>
 ) : activeTab === 'contracts' ? (
 <div className="max-w-7xl mx-auto">
 <ContractsGuide />
 </div>
 ) : activeTab === 'sindacati' ? (
 <div className="max-w-7xl mx-auto">
 <Sindacati />
 </div>
 ) : activeTab === 'tfr-calculator' ? (
 <div className="max-w-7xl mx-auto">
 <TfrCalculator />
 </div>
 ) : activeTab === 'permit-quiz' ? (
 <div className="max-w-7xl mx-auto">
 <PermitQuiz />
 </div>
 ) : activeTab === 'frontaliere-wizard' ? (
 <div className="max-w-7xl mx-auto">
 <FrontaliereWizard />
 </div>
 ) : activeTab === 'tredicesima' ? (
 <div className="max-w-7xl mx-auto">
 <TredicesimalCalculator />
 </div>
 ) : activeTab === 'weekly-digest' ? (
 <div className="max-w-7xl mx-auto">
 <WeeklyDigest />
 </div>
 ) : activeTab === 'tool-of-week' ? (
 <div className="max-w-7xl mx-auto">
 <ToolOfTheWeek />
 </div>
 ) : activeTab === 'admin' ? (
 <div className="w-full">
 {authLoading ? (
 <div className="flex flex-col items-center justify-center py-20 space-y-4">
 <Shield size={48} className="text-muted" />
 <h2 className="text-xl font-bold text-heading">Verifica sessione amministratore</h2>
 <p className="text-subtle text-center max-w-md">
 Stiamo ripristinando l&apos;accesso. Attendi un istante.
 </p>
 </div>
 ) : isPrivilegedAdmin ? (
 <AdminPanel adminSection={adminSection} />
 ) : (
 <div className="flex flex-col items-center justify-center py-20 space-y-4">
 <Shield size={48} className="text-danger" />
 <h2 className="text-xl font-bold text-heading">Accesso riservato</h2>
 <p className="text-subtle text-center max-w-md">
 Questa sezione è riservata all'amministratore del sito.
 </p>
 {!authUser && (
 <div className="mt-4 w-full max-w-[280px] space-y-2">
 <div ref={adminGoogleButtonRef} className="flex min-h-[44px] w-full items-center justify-center overflow-hidden rounded-xl" />
 {!adminGoogleButtonReady && (
 <button
 onClick={() => { void googleSignIn(); }}
 className="w-full px-6 py-2 bg-accent hover:bg-accent-hover text-on-accent rounded-lg font-medium transition-colors"
 >
 Accedi con Google
 </button>
 )}
 </div>
 )}
 </div>
 )}
 </div>
 ) : (
 <div className="max-w-7xl mx-auto">
 <FeedbackSection />
 </div>
 )}
 </StaticPageTool>
 <StaticPageBody />

 {!staticOverlay && contextualConversion && (
  <SafeLazy boundary="contextual-conversion">
   <ContextualConversionCard
    locale={locale}
    path={typeof window !== 'undefined' ? window.location.pathname : '/'}
    activeTab={activeTab}
   />
  </SafeLazy>
 )}

 {ctaItems.length > 0 && (
 <div className="mt-8">
 <div className="bg-surface border border-edge rounded-2xl p-4 sm:p-6">
 <div className="flex items-center gap-2">
 <Sparkles size={18} className="text-accent" />
 <h2 className="text-lg font-bold text-heading">{t('cta.tryAlso')}</h2>
 </div>
 <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
 <RotatingItems items={ctaItems} listKey={ctaRotationKey} size={3}>{(item) => (
 <button
 key={item.analyticsLabel}
 onClick={() => handleCtaClick(item)}
 className="w-full text-left rounded-xl border border-edge bg-surface-alt px-4 py-3 hover:bg-surface-raised transition-colors"
 >
 <div className="flex items-center justify-between gap-3">
 <span className="text-sm font-semibold text-heading">{item.label}</span>
 <span className="text-subtle" aria-hidden>→</span>
 </div>
 </button>
 )}</RotatingItems>
 </div>
 </div>
 </div>
 )}
 </Suspense>
 </StaticPageFrameProvider>

 {/* Visible"last updated" date — AI freshness signal + user trust */}
 {!(['admin', 'profile', 'email-confirmed', 'newsletter-preferences', 'followed-companies', 'privacy', 'terms', 'data-deletion'] as string[]).includes(activeTab) && (
 <p className="text-sm text-muted text-center mt-6">
 <time dateTime={footerDateStr.dateTimeAttr}>
 {t('stats.lastUpdate')}: {footerDateStr.display}
 </time>
 </p>
 )}
 </main>
 {sideRailEligible && (
 <aside className="ft-rail-aside hidden xlw:flex xlw:flex-col">
 <SafeLazy boundary="rail-ad-right"><ArticleRailAdStack side="right" narrow /></SafeLazy>
 </aside>
 )}
 </div>
 )}

 {/* Side-rail ads — on staticOverlay (static SEO landing) pages, portal the
   * full-height GPT half-page rail chain into the #rail-left-root /
   * #rail-right-root gutter asides emitted by build-plugins/htmlTemplate.ts
   * (same portal mechanism as the footer below). Reuses ArticleRailAdStack so
   * the GAM rail units + Remote Config kill-switch match the article/job rails.
   * The static aside and stack are enabled from 1200px; the 1200–1399px tier
   * uses 160px creatives and the ≥1400px tier uses the full 300px rail. */}
 {staticOverlay && (() => {
   const leftTarget = document.getElementById('rail-left-root');
   const rightTarget = document.getElementById('rail-right-root');
   if (!leftTarget && !rightTarget) return null;
   return (
 <SafeLazy boundary="rail-ad-static">
 {leftTarget && createPortal(<ArticleRailAdStack side="left" desktopRail />, leftTarget)}
 {rightTarget && createPortal(<ArticleRailAdStack side="right" desktopRail />, rightTarget)}
 </SafeLazy>
   );
 })()}

 {/* Live NASpI seasonal simulator — on the one staticOverlay SEO landing that
   * ships a real interactive tool (/calcola-stipendio/lavoro-stagionale-vs-annuale-naspi-frontalieri/),
   * portal the actual SeasonalNaspiSimulator onto the #naspi-simulator-root
   * anchor emitted inside the static comparison table (see
   * build-plugins/shared/salaryLandingShell.ts → buildSalaryLandingBody).
   * Same portal mechanism as the rail-ad/footer targets above — replaces the
   * static (no-JS/crawler) fallback table with the full interactive tool. */}
 {staticOverlay && seoLanding === 'seasonal-vs-annual-naspi' && (() => {
   const target = document.getElementById('naspi-simulator-root');
   if (!target) return null;
   return (
 <SafeLazy boundary="naspi-simulator-static">
 <NaspiSimulatorPortal target={target} />
 </SafeLazy>
   );
 })()}

 {/* Interactive fuel-station map — the static index keeps its SEO HTML and
   * the map component hydrates into the empty mount point inside it. This is
   * intentionally scoped to Swiss-station index pages; the other fuel index
   * pages keep their lighter static browse experience. */}
 {staticOverlay && (() => {
   const target = document.getElementById('fuel-station-map-root');
   if (!target) return null;
   return <FuelStationMapPortal target={target} />;
 })()}

 {/* Footer — on staticOverlay pages and on the route-driven job-board
   * static→SPA handoff it is portalled into #footer-root, which lives AFTER
   * the crawler fallback in the emitted body. This keeps the footer in the
   * same flow position before and after React takes ownership. On normal SPA
   * pages the footer renders inline inside #root as before.
   *
   * Portal target: build-plugins/htmlTemplate.ts emits
   *   <div id="root"></div>
   *   <main class="seo-static-content">...</main>
   *   <div id="footer-root"></div>   ← portal target
   * so the footer flows naturally after the SEO content in visual order. */}
 {(() => {
   const footerPortalTarget = (staticOverlay || staticSnapshotOwnsBody || activeTab === 'job-board')
     ? document.getElementById('footer-root')
     : null;
   // CLS fix (Phase 6 — 2026-05-18): removed content-visibility:auto +
   // containIntrinsicSize 'auto 1600px'. Lighthouse desktop attributed score
   // 0.61+0.26=0.87 on /cerca-lavoro-ticino/ to this footer because the real
   // rendered height (lazy weather/newsletter/donation/sponsor logos) diverged
   // too much from the 1600px intrinsic-size. Widgets stay Suspense-lazy.
   const footerJsx = (
 <>
 {/* I blocchi statici che il build emette dopo #root (rail di discovery,
     pannello SEO) vengono adottati qui, subito sopra il footer: restano
     nell'HTML servito per i crawler ma non compaiono piu' dopo il copyright. */}
 <StaticPrefooterSlot pathname={typeof window !== 'undefined' ? window.location.pathname : '/'} />
 <footer className="border-t border-edge bg-surface-alt py-8 pb-20 md:pb-8 mt-auto relative z-10">
 <div className="max-w-7xl mx-auto px-4 space-y-6">
 {/* Footer weather widget */}
 <SafeLazy boundary="footer-weather" fallback={<SkeletonFooterSlot height="min-h-[36px]" />}><FooterWeather /></SafeLazy>

 {/* Support and conversion actions share one responsive rail: two columns on
     wide screens, one readable stack on mobile. Each child keeps its original
     component, lazy boundary, and analytics contract. */}
 <div className="grid w-full max-w-5xl mx-auto grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
 {/* Newsletter signup — inline in footer for persistent visibility */}
 <div id="footer-newsletter" className="w-full max-w-xl mx-auto scroll-mt-24">
 <SafeLazy boundary="footer-newsletter">
  <NewsletterInline
   compact
   deferGoogleButtonUntilIntent={isArticleDetailForAuth}
   headingOverride={contextualConversion?.newsletterHeading}
   subtitleOverride={contextualConversion?.newsletterSubtitle}
   acquisitionSource={contextualConversion?.source}
  />
 </SafeLazy>
 </div>

 {/* Donation banner */}
 <div className="w-full max-w-xl mx-auto">
 <SafeLazy boundary="footer-donation" fallback={<SkeletonFooterSlot height="min-h-[48px]" />}><DonationBanner variant="inline" /></SafeLazy>
 </div>

 {/* Google Preferred Sources — fase 4 della issue 5004. L'eleggibilita'
   * tecnica (schema, robots, sitemap, entita' organization) e' completa, ma
   * la selezione come fonte preferita la fa l'utente dal proprio account
   * Google: senza un deep link visibile non la fa nessuno. */}
 <div className="w-full max-w-xl mx-auto">
 <SafeLazy boundary="footer-preferred-source" fallback={<SkeletonFooterSlot height="min-h-[48px]" />}><PreferredSourceCTA variant="inline" /></SafeLazy>
 </div>

 {/* Employer acquisition CTA — benefit-first copy (issue #4446).
   * data-employer-cta feeds the PostHog funnel (employer_cta_view /
   * employer_cta_click via the global hook in services/analytics.ts).
   * Fixed min-height reserves space → zero CLS. */}
 <div className="w-full max-w-xl mx-auto">
 <a
 href={buildPath({ activeTab: 'for-employers' })}
 data-employer-cta="spa_footer"
 data-testid="footer-employer-cta"
 className="flex items-center justify-center gap-2 rounded-xl border border-accent-border bg-accent-subtle px-4 py-3 text-sm font-semibold text-link hover:border-accent transition-colors no-underline min-h-[48px]"
 >
 <Briefcase className="w-4 h-4 shrink-0" aria-hidden="true" />
 <span>{t('seoLinks.footer.employerCta')}</span>
 </a>
 </div>
 </div>

 {/* Version badge with GitHub link */}
 <div className="flex items-center justify-center mt-2 mb-2">
 <a
 ref={commitBadgeRef}
 href={commitHash ? `https://github.com/valerielinc-ops/frontaliere-si-o-no/commit/${commitHash}` : undefined}
 target="_blank"
 rel="noopener noreferrer"
 className={`inline-flex items-center min-h-[44px] text-sm font-mono text-muted hover:text-accent px-1 rounded transition-colors ${commitHash ? '' : 'invisible'}`}
 title="Versione del sito: commit GitHub deploy"
 >
 <span>v</span>
 <span>{commitHash.slice(0, 7)}</span>
 </a>
 </div>

 <div className="text-center text-muted text-sm space-y-3">
 <p className="font-medium">
 {t('footer.copyright')}
 <span className="text-subtle mx-2">|</span>
 {t('footer.disclaimer')}
 </p>
 {/* Layer 2B — Close orphan sitemap: top weekly {company × city} pages. */}
 <SafeLazy boundary="footer-weekly-employers">
 <WeeklyEmployersTeaser />
 </SafeLazy>
 {/* Layer 2A — Internal linking: freshly-updated SEO resources, desktop + mobile */}
 <nav
 aria-label={t('seoLinks.footer.title')}
 data-testid="footer-seo-links"
 className="pt-3 pb-2 border-t border-edge/50"
 >
 <h3 className="text-xs font-bold uppercase tracking-wider text-subtle mb-2">
 {t('seoLinks.footer.title')}
 </h3>
 <ul className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 list-none p-0 m-0">
 {!killSwitches.fuelDaily && (
 <li>
 <a
 href={buildFuelTodayPath(locale, 'diesel')}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-warning transition-colors no-underline"
 >
 <Fuel className="w-3.5 h-3.5" aria-hidden="true" />
 {t('seoLinks.footer.fuelToday')}
 </a>
 </li>
 )}
 {!killSwitches.weeklyEmployers && (
 <li>
 <a
 href={buildCurrentWeekPath(locale, 'ticino')}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <Building2 className="w-3.5 h-3.5" aria-hidden="true" />
 {t('seoLinks.footer.weeklyEmployers')}
 </a>
 </li>
 )}
 {!killSwitches.jobMarket && (
 <li>
 <a
 href={buildJobMarketHubPath(locale)}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <TrendingUp className="w-3.5 h-3.5" aria-hidden="true" />
 {t('seoLinks.footer.jobMarket')}
 </a>
 </li>
 )}
 <li>
 <a
 href={buildPath({ activeTab: 'plate-auctions' })}
 data-testid="footer-plate-auctions-link"
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <Gavel className="w-3.5 h-3.5" aria-hidden="true" />
 {t('nav.plateAuctions')}
 </a>
 </li>
 {!killSwitches.healthPremiums && (
 <li>
 <a
 href={buildHealthPremiumsCantonPath(locale, 'ticino')}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-success transition-colors no-underline"
 >
 <Heart className="w-3.5 h-3.5" aria-hidden="true" />
 {t('seoLinks.footer.healthPremiums')}
 </a>
 </li>
 )}
 {!killSwitches.orphanLandings && (
 <li>
 <a
 href={`${legacyTiSectionRoot(locale as SeoHubLocale)}/${
 locale === 'en' ? 'since-yesterday'
 : locale === 'de' ? 'seit-gestern'
 : locale === 'fr' ? 'depuis-hier'
 : 'da-ieri'
 }/`}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
 {t('seoLinks.footer.newYesterday')}
 </a>
 </li>
 )}
 {/* Depth-cleanup — additional canonical hubs from the same SEO families,
   so Semrush no longer flags >3-click-deep crawl. F6 gasoline (alt to
   diesel above), F2 per-comune premiums alt-hub. */}
 {!killSwitches.fuelDaily && (
 <li>
 <a
 href={buildFuelTodayPath(locale, 'benzina')}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-warning transition-colors no-underline"
 >
 <Fuel className="w-3.5 h-3.5" aria-hidden="true" />
 {t('seoLinks.footer.gasolineToday')}
 </a>
 </li>
 )}
 {!killSwitches.healthPremiums && (
 <li>
 <a
 href={buildPath({ activeTab: 'stats', statsSubTab: 'health-premiums' })}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-success transition-colors no-underline"
 >
 <Heart className="w-3.5 h-3.5" aria-hidden="true" />
 {t('seoLinks.footer.healthPremiumsByCommune')}
 </a>
 </li>
 )}
 {/* SXO link-equity boost (issue 4406) — exact-match Italian anchor text into
     the two IT-canonical hubs that lose ranking to legacy /en/ pages on
     Italian-language queries. IT-only: deliberate IT SEO anchor text. */}
 {locale === 'it' && !killSwitches.weeklyEmployers && (
 <li>
 <a
 href={`${WEEKLY_EMPLOYERS_LOCALE_PREFIX.it}/${WEEKLY_EMPLOYERS_SECTION.it}/`}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <Building2 className="w-3.5 h-3.5" aria-hidden="true" />
 aziende che assumono in Ticino
 </a>
 </li>
 )}
 {locale === 'it' && (
 <li>
 <a
 href={buildPath({ activeTab: 'faq' }, 'it')}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
 domande frequenti frontalieri
 </a>
 </li>
 )}
 {/* Telegram broadcast channel — rendered only once the channel is
   * configured (VITE_TELEGRAM_CHANNEL_URL). Never a dead link. */}
 {isTelegramChannelConfigured() && (
 <li>
 <a
 href={TELEGRAM_CHANNEL_URL}
 target="_blank"
 rel="noopener noreferrer"
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <Send className="w-3.5 h-3.5" aria-hidden="true" />
 {t('seoLinks.footer.telegram')}
 </a>
 </li>
 )}
 </ul>
 </nav>
 {/* Phase 2-UI — SEO hub-page entry points (close orphan/deep-page graph). */}
 {(() => {
   const hubLoc = (locale as SeoHubLocale) || 'it';
   const sectorMap = Object.fromEntries(SEO_HUB_SECTORS.map((s) => [s.key, s])) as Record<string, typeof SEO_HUB_SECTORS[number]>;
   // Canton-aware footer scoping. On a per-canton job-board route the SEO hub
   // footer must point at THAT canton's section/hubs — otherwise every canton
   // page (e.g. /cerca-lavoro-basilea/) renders Ticino cities, Ticino company
   // hubs and the Ticino "Tutti i lavori →" links, leaking other cantons'
   // content. Derived from the URL the same way JobBoard reads its filter
   // canton (parsePath().route.jobBoardCanton). TI / aggregator / non-job-board
   // routes keep the Ticino cities and hubs; on the aggregator only the sector
   // chips move, to the national sector pages.
   const routeCanton = (typeof window !== 'undefined' && activeTab === 'job-board')
     ? (parsePath(window.location.pathname).route.jobBoardCanton ?? null)
     : null;
   const isCantonScoped = !!routeCanton && routeCanton !== 'TI' && routeCanton !== '_AGGREGATE_';
   const hubs = isCantonScoped
     ? {
         jobsAll: seoHubSlugFor(routeCanton as string, hubLoc, 'tutti'),
         sectorsAll: seoHubSlugFor(routeCanton as string, hubLoc, 'settori'),
         companiesAll: seoHubSlugFor(routeCanton as string, hubLoc, 'aziende'),
         articlesAll: SEO_HUB_SLUGS[hubLoc].articlesAll,
       }
     : SEO_HUB_SLUGS[hubLoc];
   const sectionRoot = isCantonScoped
     ? `${locale === 'it' ? '' : `/${locale}`}/${resolveSeoCantonSection(hubLoc, routeCanton as string)}`
     : legacyTiSectionRoot(hubLoc);
   return (
     <nav
       aria-label={t('seoHubs.footer.title') || 'SEO hub navigation'}
       data-testid="footer-seo-hubs"
       className="pt-3 pb-3 border-t border-edge/50 grid grid-cols-1 md:grid-cols-4 gap-4 text-left max-w-5xl mx-auto"
     >
       <div>
         <h3 className="text-xs font-bold uppercase tracking-wider text-strong mb-2">
           {t('seoHubs.footer.sectors') || 'Esplora settori'}
         </h3>
         <ul className="space-y-1 list-none p-0 m-0">
           {SEO_FOOTER_TOP_SECTORS.map((sk) => {
             const sector = sectorMap[sk];
             if (!sector) return null;
             const label = sector[hubLoc] || sector.it;
             // The sector page of the canton in view: every (canton, sector)
             // pair has its own indexable landing (`/cerca-lavoro-zurigo/infermieri/`),
             // and so has the national section (`/cerca-lavoro-svizzera/infermieri/`).
             // A key without a landing falls back to the section's `settori`
             // hub, never to a `?q=` search: robots.txt disallows `/*?q=*` and
             // `rel="nofollow"` is banned on internal links
             // (tests/no-internal-nofollow.test.tsx).
             const href = (SECTOR_HUB_KEYS as readonly string[]).includes(sk)
               ? buildCantonSectorHubPath(hubLoc, routeCanton ?? 'TI', sk as SectorHubKey)
               : hubs.sectorsAll;
             return (
               <li key={sk}>
                 <a
                   href={href}
                   className="text-xs text-subtle hover:text-accent no-underline"
                 >
                   {label}
                 </a>
               </li>
             );
           })}
           <li>
             <a href={hubs.sectorsAll} className="text-xs font-semibold text-accent hover:underline no-underline">
               {t('seoHubs.footer.allSectors') || 'Tutti i settori →'}
             </a>
           </li>
         </ul>
       </div>
       <div>
         <h3 className="text-xs font-bold uppercase tracking-wider text-strong mb-2">
           {t('seoHubs.footer.cities') || 'Esplora città'}
         </h3>
         <ul className="space-y-1 list-none p-0 m-0">
           {/* TI-specific city chips. Suppressed on non-TI canton routes —
               the city keys (lugano/mendrisio/…) are Ticino municipalities and
               linking them under another canton's section produces wrong-canton
               or thin/404 city pages. Per-canton top-city chips are deferred
               (need a build-time top-cities-by-jobcount manifest). The canton's
               own cities still surface in the JobBoard locality filter + cards. */}
           {!isCantonScoped && SEO_FOOTER_TOP_CITIES.map((c) => (
             <li key={c.key}>
               <a
                 href={`${sectionRoot}/${c.key}/`}
                 className="text-xs text-subtle hover:text-accent no-underline"
               >
                 {c.display}
               </a>
             </li>
           ))}
           <li>
             <a href={hubs.jobsAll} className="text-xs font-semibold text-accent hover:underline no-underline">
               {t('seoHubs.footer.allJobs') || 'Tutti i lavori →'}
             </a>
           </li>
         </ul>
       </div>
       <div>
         <h3 className="text-xs font-bold uppercase tracking-wider text-strong mb-2">
           {t('seoHubs.footer.companies') || 'Aziende che assumono'}
         </h3>
         <ul className="space-y-1 list-none p-0 m-0">
           {/* TI-specific employer chips (EOC/ABB/Coop/Migros TI sites).
               Suppressed on non-TI canton routes — these company-hub slugs only
               exist under the Ticino section. Per-canton employer chips are
               deferred (need a per-canton top-employer manifest). */}
           {!isCantonScoped && (
             <>
           <li>
             <a href={`${sectionRoot}/azienda-eoc-ente-ospedaliero-cantonale/`} className="text-xs text-subtle hover:text-accent no-underline">EOC</a>
           </li>
           <li>
             <a href={`${sectionRoot}/azienda-abb-svizzera-sede-ticino/`} className="text-xs text-subtle hover:text-accent no-underline">ABB</a>
           </li>
           <li>
             <a href={`${sectionRoot}/azienda-coop/`} className="text-xs text-subtle hover:text-accent no-underline">Coop</a>
           </li>
           <li>
             <a href={`${sectionRoot}/azienda-migros/`} className="text-xs text-subtle hover:text-accent no-underline">Migros</a>
           </li>
             </>
           )}
           <li>
             <a href={hubs.companiesAll} className="text-xs font-semibold text-accent hover:underline no-underline">
               {t('seoHubs.footer.allCompanies') || 'Tutte le aziende →'}
             </a>
           </li>
         </ul>
       </div>
       <div>
         <h3 className="text-xs font-bold uppercase tracking-wider text-strong mb-2">
           {t('seoHubs.footer.articles') || 'Ultimi articoli'}
         </h3>
         <ul className="space-y-1 list-none p-0 m-0">
           <li>
             <a href={hubs.articlesAll} className="text-xs font-semibold text-accent hover:underline no-underline">
               {t('seoHubs.footer.allArticles') || 'Tutti gli articoli →'}
             </a>
           </li>
           <li>
             <a href={seoSvizzeraArticlesArchiveBasePaths()[hubLoc]} className="text-xs font-semibold text-accent hover:underline no-underline">
               {t('seoHubs.footer.allSwissArticles') || 'Tutti gli articoli Svizzera →'}
             </a>
           </li>
         </ul>
       </div>
     </nav>
   );
 })()}
 {/* Footer links — grouped by purpose so the full link inventory stays
     discoverable without becoming one undifferentiated ribbon. */}
 <nav aria-label={t('footer.linksTitle')} className="mt-8 pt-6 border-t border-edge/50 text-left">
 <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
 <section aria-labelledby="footer-project-links" className="rounded-md border border-edge/70 bg-surface p-4">
 <h3 id="footer-project-links" className="text-sm font-semibold text-strong mb-3">{t('footer.projectLinks')}</h3>
 <div className={FOOTER_LINK_GROUP_CLASS}>
 <a
 href={buildPath({ activeTab: 'chi-siamo' as any })}
 onClick={(e) => { e.preventDefault(); navigateTo('chi-siamo' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <Users className="w-3.5 h-3.5" />
 {t('footer.aboutUs')}
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'correzioni' as any })}
 onClick={(e) => { e.preventDefault(); navigateTo('correzioni' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <ScrollText className="w-3.5 h-3.5" />
 Correzioni
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'metodologia' as any })}
 onClick={(e) => { e.preventDefault(); navigateTo('metodologia' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <Info className="w-3.5 h-3.5" />
 Metodologia
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'contact' as any })}
 onClick={(e) => { e.preventDefault(); navigateTo('contact' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <Mail className="w-3.5 h-3.5" />
 {t('footer.contactTitle')}
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'feedback' })}
 onClick={(e) => { e.preventDefault(); navigateTo('feedback'); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <Bug className="w-3.5 h-3.5" />
 {t('footer.improveTitle')}
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'privacy' })}
 onClick={(e) => { e.preventDefault(); navigateTo('privacy' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <Shield className="w-3.5 h-3.5" />
 {t('footer.privacy')}
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'terms' })}
 onClick={(e) => { e.preventDefault(); navigateTo('terms' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <FileText className="w-3.5 h-3.5" />
 Termini
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'api-status' })}
 onClick={(e) => { e.preventDefault(); navigateTo('api-status' as any); Analytics.trackApiDiagnostics('view'); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-body transition-colors no-underline"
 >
 {t('footer.apiStatus')}
 </a>
 <span className="text-edge">·</span>
 </div>
 </section>
 <section aria-labelledby="footer-services-links" className="rounded-md border border-edge/70 bg-surface p-4">
 <h3 id="footer-services-links" className="text-sm font-semibold text-strong mb-3">{t('footer.servicesLinks')}</h3>
 <div className={FOOTER_LINK_GROUP_CLASS}>
 <a
 href={buildPath({ activeTab: 'partners' as any })}
 onClick={(e) => { e.preventDefault(); navigateTo('partners' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-success transition-colors no-underline"
 >
 {t('partners.footerLink')}
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'for-employers' as any })}
 onClick={(e) => { e.preventDefault(); navigateTo('for-employers' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-success transition-colors no-underline"
 >
 <Briefcase className="w-3.5 h-3.5" />
 {t('publisherLanding.footerLink')}
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'consulting' as any })}
 onClick={(e) => { e.preventDefault(); navigateTo('consulting' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 {t('consulting.footerLink')}
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'job-board' as any })}
 onClick={(e) => { e.preventDefault(); setJobSlug(null); navigateTo('job-board' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 {t('jobBoard.footerLink', getCantonI18nParams())}
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'stats', statsSubTab: 'fuel-prices' })}
 onClick={(e) => { e.preventDefault(); setStatsSubTab('fuel-prices'); navigateTo('stats', 'fuel-prices'); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-warning transition-colors no-underline"
 >
 <Fuel className="w-3.5 h-3.5" />
 {t('footer.fuelPrices')}
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'morning' as any })}
 onClick={(e) => { e.preventDefault(); navigateTo('morning' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-warning transition-colors no-underline"
 >
 <Sunrise className="w-3.5 h-3.5" />
 {t('footer.morningDashboard')}
 </a>
 <span className="text-edge">·</span>
 {/* «Incolla link»: renders only while PASTE_LINK_APPLICATION is on, after the first paint. */}
 <PasteLinkFooterLink />
 </div>
 </section>
 <section aria-labelledby="footer-guides-links" className="rounded-md border border-edge/70 bg-surface p-4">
 <h3 id="footer-guides-links" className="text-sm font-semibold text-strong mb-3">{t('footer.guidesLinks')}</h3>
 <div className={FOOTER_LINK_GROUP_CLASS}>
 <a
 href={buildPath({ activeTab: 'faq' })}
 onClick={(e) => { e.preventDefault(); navigateTo('faq' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <HelpCircle className="w-3.5 h-3.5" />
 FAQ
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'blog' })}
 onClick={(e) => { e.preventDefault(); navigateTo('blog' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <Newspaper className="w-3.5 h-3.5" />
 {t('blog.title')}
 </a>
 <span className="text-edge">·</span>
 {/* Static pages served from R2, Italian only: a plain link, no SPA navigation. */}
 {locale === 'it' && (
 <>
 <a
 href="/video/"
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 Video
 </a>
 <span className="text-edge">·</span>
 </>
 )}
 <a
 href={buildPath({ activeTab: 'glossario' })}
 onClick={(e) => { e.preventDefault(); navigateTo('glossario' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-info transition-colors no-underline"
 >
 <BookA className="w-3.5 h-3.5" />
 {t('glossary.title')}
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'dialetto' as any })}
 onClick={(e) => { e.preventDefault(); navigateTo('dialetto' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-warning transition-colors no-underline"
 >
 <Languages className="w-3.5 h-3.5" />
 {t('dialect.title')}
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'sitemap' as any })}
 onClick={(e) => { e.preventDefault(); navigateTo('sitemap' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-body transition-colors no-underline"
 >
 {t('sitemap.title')}
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'contracts' })}
 onClick={(e) => { e.preventDefault(); navigateTo('contracts' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <FileText className="w-3.5 h-3.5" />
 {t('contracts.footerLink')}
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'sindacati' as any })}
 onClick={(e) => { e.preventDefault(); navigateTo('sindacati' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <Scale className="w-3.5 h-3.5" />
 Sindacati
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'tfr-calculator' })}
 onClick={(e) => { e.preventDefault(); navigateTo('tfr-calculator' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-warning transition-colors no-underline"
 >
 <Banknote className="w-3.5 h-3.5" />
 {t('tfr.footerLink')}
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'tredicesima' })}
 onClick={(e) => { e.preventDefault(); navigateTo('tredicesima' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-warning transition-colors no-underline"
 >
 <Gift className="w-3.5 h-3.5" />
 {t('tredicesima.footerLink')}
 </a>
 <span className="text-edge">·</span>
 <a
 href={buildPath({ activeTab: 'tool-of-week' })}
 onClick={(e) => { e.preventDefault(); navigateTo('tool-of-week' as any); }}
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 >
 <Sparkles className="w-3.5 h-3.5" />
 {t('toolOfWeek.title')}
 </a>
 <span className="text-edge">·</span>
 <a
 href="https://www.facebook.com/profile.php?id=61588174947294"
 target="_blank"
 rel="noopener noreferrer"
 className="inline-flex items-center gap-1 text-xs text-subtle hover:text-accent transition-colors no-underline"
 aria-label={t('footer.followFacebook')}
 >
 <Facebook className="w-3.5 h-3.5" />
 Facebook
 </a>
 </div>
 </section>
 </div>
 </nav>

 {/* SEO Sitemap — desktop: full grid, mobile: collapsed accordion */}
 <nav aria-label={t('sitemap.title')} aria-labelledby="footer-sitemap-title" className="mt-8 pt-6 border-t border-edge/50 text-left">
 <h3 id="footer-sitemap-title" className="text-sm font-semibold text-strong mb-4">{t('sitemap.title')}</h3>
 <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 gap-x-5 gap-y-6 text-left">
 {/* Calcolatore */}
 <div>
 <a href={buildPath({ activeTab: 'calculator' })} onClick={(e) => { e.preventDefault(); handleTabChange('calculator'); }} className="text-xs font-bold text-accent no-underline hover:underline">{t('nav.simulator')}</a>
 <ul className="mt-1 space-y-0.5 list-none p-0">
 {([
 { sub: 'whatif' as const, label: t('simulator.whatif') },
 { sub: 'payslip' as const, label: t('strumenti.payslip') },
 { sub: 'ral' as const, label: t('comparators.ral') },
 { sub: 'bonus' as const, label: t('comparators.bonus') },
 { sub: 'parental-leave' as const, label: t('comparators.parentalLeave') },
 { sub: 'residency' as const, label: t('comparators.residency') },
 { sub: 'salary-quiz' as const, label: t('salaryQuiz.navLabel') },
 ] as const).map(({ sub, label }) => (
 <li key={sub}>
 <a
 href={buildPath({ activeTab: 'calculator', calcolatoreSubTab: sub })}
 onClick={(e) => { e.preventDefault(); setCalcolatoreSubTab(sub); setActiveTab('calculator'); pushRoute({ activeTab: 'calculator', calcolatoreSubTab: sub }); }}
 className="block text-xs text-muted hover:text-accent no-underline hover:underline leading-relaxed py-1"
 >{label}</a>
 </li>
 ))}
 </ul>
 </div>
 {/* Confronti */}
 <div>
 <a href={buildPath({ activeTab: 'confronti' })} onClick={(e) => { e.preventDefault(); handleTabChange('confronti'); }} className="text-xs font-bold text-accent no-underline hover:underline">{t('nav.confronti')}</a>
 <ul className="mt-1 space-y-0.5 list-none p-0">
 {([
 { sub: 'exchange' as const, label: t('comparators.exchange') },
 { sub: 'banks' as const, label: t('comparators.banks') },
 { sub: 'health' as const, label: t('comparators.health') },
 { sub: 'mobile' as const, label: t('comparators.mobile') },
 { sub: 'shopping' as const, label: t('comparators.shopping') },
 { sub: 'cost-of-living' as const, label: t('comparators.costOfLiving') },
 { sub: 'jobs' as const, label: t('comparators.jobs') },
 { sub: 'renovation' as const, label: t('comparators.renovation') },
 ] as const).map(({ sub, label }) => (
 <li key={sub}>
 <a
 href={buildPath({ activeTab: 'confronti', confrontiSubTab: sub })}
 onClick={(e) => { e.preventDefault(); setConfrontiSubTab(sub); setActiveTab('confronti'); pushRoute({ activeTab: 'confronti', confrontiSubTab: sub }); }}
 className="block text-xs text-muted hover:text-accent no-underline hover:underline leading-relaxed py-1"
 >{label}</a>
 </li>
 ))}
 </ul>
 </div>
 {/* Fisco */}
 <div>
 <a href={buildPath({ activeTab: 'fisco' })} onClick={(e) => { e.preventDefault(); handleTabChange('fisco'); }} className="text-xs font-bold text-success no-underline hover:underline">{t('nav.fisco')}</a>
 <ul className="mt-1 space-y-0.5 list-none p-0">
 {([
 { sub: 'tax-return' as const, label: t('comparators.taxReturn') },
 { sub: 'withholding-rates' as const, label: t('withholdingRates.navLabel') },
 { sub: 'calendar' as const, label: t('guide.tabs.calendar') },
 { sub: 'holidays' as const, label: t('guide.tabs.holidays') },
 { sub: 'ristorni' as const, label: t('guide.tabs.ristorni') },
 { sub: 'pension' as const, label: t('nav.pension') },
 { sub: 'pillar3' as const, label: t('pension.pillar3') },
 { sub: 'tax-credit' as const, label: t('taxCredit.navLabel') },
 { sub: 'new-frontier-tax-sim' as const, label: t('newFrontierTaxSim.navLabel') },
 { sub: 'quiz' as const, label: t('guide.tabs.quiz') },
 ] as const).map(({ sub, label }) => (
 <li key={sub}>
 <a
 href={buildPath({ activeTab: 'fisco', fiscoSubTab: sub })}
 onClick={(e) => { e.preventDefault(); setFiscoSubTab(sub); setActiveTab('fisco'); pushRoute({ activeTab: 'fisco', fiscoSubTab: sub }); }}
 className="block text-xs text-muted hover:text-success no-underline hover:underline leading-relaxed py-1"
 >{label}</a>
 </li>
 ))}
 </ul>
 </div>
 {/* Guida */}
 <div>
 <a href={buildPath({ activeTab: 'guida' })} onClick={(e) => { e.preventDefault(); handleTabChange('guida'); }} className="text-xs font-bold text-accent no-underline hover:underline">{t('nav.guida')}</a>
 <ul className="mt-1 space-y-0.5 list-none p-0">
 {([
 { sub: 'first-day' as const, label: t('guide.tabs.firstDay') },
 { sub: 'permits' as const, label: t('guide.tabs.permits') },
 { sub: 'border' as const, label: t('guide.tabs.border') },
 { sub: 'unemployment' as const, label: t('guide.tabs.unemployment') },
 { sub: 'car-transfer' as const, label: t('guide.tabs.carTransfer') },
 { sub: 'car-cost' as const, label: t('strumenti.carCost') },
 { sub: 'permit-compare' as const, label: t('strumenti.permitCompare') },
 { sub: 'border-map' as const, label: t('comparators.borderMap') },
 ] as const).map(({ sub, label }) => (
 <li key={sub}>
 <a
 href={buildPath({ activeTab: 'guida', guidaSubTab: sub })}
 onClick={(e) => { e.preventDefault(); setGuidaSubTab(sub); setActiveTab('guida'); pushRoute({ activeTab: 'guida', guidaSubTab: sub }); }}
 className="block text-xs text-muted hover:text-accent no-underline hover:underline leading-relaxed py-1"
 >{label}</a>
 </li>
 ))}
 </ul>
 </div>
 {/* Vita */}
 <div>
 <a href={buildPath({ activeTab: 'vita' })} onClick={(e) => { e.preventDefault(); handleTabChange('vita'); }} className="text-xs font-bold text-warning no-underline hover:underline">{t('nav.vita')}</a>
 <ul className="mt-1 space-y-0.5 list-none p-0">
 {([
 { sub: 'living-ch' as const, label: t('guide.tabs.livingCH') },
 { sub: 'living-it' as const, label: t('guide.tabs.livingIT') },
 { sub: 'companies' as const, label: t('guide.tabs.companies', getCantonI18nParams()) },
 { sub: 'schools' as const, label: t('guide.tabs.schools') },
 { sub: 'nursery' as const, label: t('comparators.nursery') },
 { sub: 'places' as const, label: t('guide.tabs.places') },
 { sub: 'transport' as const, label: t('comparators.transport') },
 { sub: 'municipalities' as const, label: t('guide.tabs.municipalities') },
 ] as const).map(({ sub, label }) => (
 <li key={sub}>
 <a
 href={buildPath({ activeTab: 'vita', vitaSubTab: sub })}
 onClick={(e) => { e.preventDefault(); setVitaSubTab(sub); setActiveTab('vita'); pushRoute({ activeTab: 'vita', vitaSubTab: sub }); }}
 className="block text-xs text-muted hover:text-warning no-underline hover:underline leading-relaxed py-1"
 >{label}</a>
 </li>
 ))}
 </ul>
 </div>
 {/* Statistiche */}
 <div>
 <a href={buildPath({ activeTab: 'stats' })} onClick={(e) => { e.preventDefault(); handleTabChange('stats'); }} className="text-xs font-bold text-accent no-underline hover:underline">{t('nav.stats')}</a>
 <ul className="mt-1 space-y-0.5 list-none p-0">
 {([
 { sub: 'jobs-observatory' as const, label: t('stats.tabJobsObservatory') },
 { sub: 'livability' as const, label: t('strumenti.livability') },
 { sub: 'salary-compare' as const, label: t('strumenti.salaryCompare') },
 { sub: 'traffic-history' as const, label: t('stats.trafficHistory') },
 { sub: 'unemployment' as const, label: t('stats.tabUnemployment') },
 { sub: 'mortgage' as const, label: t('stats.tabMortgage') },
 { sub: 'fuel-prices' as const, label: t('stats.tabFuelPrices') },
 ] as const).map(({ sub, label }) => (
 <li key={sub}>
 <a
 href={buildPath({ activeTab: 'stats', statsSubTab: sub })}
 onClick={(e) => { e.preventDefault(); setStatsSubTab(sub); setActiveTab('stats'); pushRoute({ activeTab: 'stats', statsSubTab: sub }); }}
 className="block text-xs text-muted hover:text-accent no-underline hover:underline leading-relaxed py-1"
 >{label}</a>
 </li>
 ))}
 </ul>
 </div>
 {/* Articoli / Blog */}
 <div>
 <a href={buildPath({ activeTab: 'blog' })} onClick={(e) => { e.preventDefault(); handleTabChange('blog'); }} className="text-xs font-bold text-danger no-underline hover:underline">{t('nav.blog')}</a>
 <a href={buildPath({ activeTab: 'blog' })} onClick={(e) => { e.preventDefault(); handleTabChange('blog'); }} className="block mt-1 text-xs text-muted hover:text-danger no-underline hover:underline leading-relaxed py-1 cursor-pointer">{t('blog.subtitle')}</a>
 </div>
 </div>
 </nav>

 {/* E-E-A-T alias links — SPA-routed for crawler discoverability */}
 <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 mt-3 text-[10px] text-muted">
 <a href={buildPath({ activeTab: 'chi-siamo' as any })} onClick={(e) => { e.preventDefault(); navigateTo('chi-siamo' as any); }} className="hover:text-subtle no-underline">About</a>
 <span>·</span>
 <a href={buildPath({ activeTab: 'contact' as any })} onClick={(e) => { e.preventDefault(); navigateTo('contact' as any); }} className="hover:text-subtle no-underline">Contact</a>
 <span>·</span>
 <a href={buildPath({ activeTab: 'privacy' })} onClick={(e) => { e.preventDefault(); navigateTo('privacy' as any); }} className="hover:text-subtle no-underline">Privacy Policy</a>
 </div>

 <div className="flex items-center justify-center gap-1.5 mt-3 text-xs text-success font-medium">
 <Shield className="w-3 h-3" />
 <span>{t('footer.securityBadge')}</span>
 </div>
 </div>
 </div>
 </footer>
 </>
   );
   return footerPortalTarget ? createPortal(footerJsx, footerPortalTarget) : footerJsx;
 })()}
 {/* Communications consent, only after the CMP ads answer exists and only for an
     identified visitor without stored proof — renders null for everyone else */}
 <CommunicationsConsentBanner email={authEmail} />
 {/* Mobile Bottom Navigation Bar */}
 <nav
 aria-label="Navigazione mobile"
 className={hideSiteNavigation ? 'hidden' : 'mobile-bottom-nav fixed bottom-0 inset-x-0 z-50 md:hidden bg-surface/95 border-t border-edge/50 pb-[env(safe-area-inset-bottom,0px)]'}
 style={{ '--mobile-nav-ad-clearance': `${autoAdOverlayClearance}px` } as React.CSSProperties}
 >
 {/* The tapped entry lights up at once; the section follows after the paint. */}
 <PendingTab activeTab={activeTab}>{(shownTab, press) => (
 <div className="grid grid-cols-6 h-14">
 {([
 { tab: 'job-board' as const, icon: Briefcase, label: jobsNavLabel },
 { tab: 'calculator' as const, icon: Calculator, label: t('nav.simulator.mobile') },
 { tab: 'confronti' as const, icon: Layers, label: t('nav.confronti.mobile') },
 { tab: 'fisco' as const, icon: PiggyBank, label: t('nav.fisco.mobile') },
 { tab: 'guida' as const, icon: BookOpen, label: t('nav.guida.mobile') },
 { tab: 'vita' as const, icon: Home, label: t('nav.vita.mobile') },
 ] as const).map(({ tab, icon: Icon, label }) => {
 const isActive = shownTab === tab;
 return (
 <a
 key={tab}
 href={buildPath({ activeTab: tab })}
 onClick={(e) => { e.preventDefault(); press(tab); handleTabChange(tab); }}
 className={`relative flex min-h-[44px] flex-col items-center justify-center gap-0.5 transition-colors no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 ${
 isActive ? 'text-accent' : 'text-tab-inactive-text'
 }`}
 >
 <Icon size={20} />
 <span className="text-xs font-semibold leading-tight text-center w-full line-clamp-1">{label}</span>
 {isActive && (
 <span className="absolute top-0 left-1/2 -translate-x-1/2 w-8 h-0.5 bg-accent rounded-full" />
 )}
 </a>
 );
 })}
 </div>
 )}</PendingTab>
 </nav>

 <SafeLazy boundary="newsletter-popup"><NewsletterPopup deferGoogleButtonUntilIntent={isArticleDetailForAuth} /></SafeLazy>
 <SafeLazy boundary="pdf-download-gate"><PdfDownloadGate /></SafeLazy>
 <SafeLazy boundary="newsletter-mount"><NewsletterMount /></SafeLazy>
 <SafeLazy boundary="company-follow-mount"><CompanyFollowMount staticCompanyPath={staticOverlay ? contextualPath : null} /></SafeLazy>
 {/* The bare job-board snapshot is the temporary mobile LCP surface. Its
     cards are replaced by JobBoard's authoritative cards, which already own
     their save buttons; loading the static-card island here would scan and
     portal every snapshot card before that handoff and compete with LCP.
     A reader who stays on the snapshot gets it from their first action. */}
 {(!jobBoardStaticFallback || jobBoardSnapshotEngaged) && <SafeLazy boundary="job-save-mount"><JobSaveMount /></SafeLazy>}
 {jobBoardStaticFallback && <JobBoardSnapshotActions onOpen={openJobBoardFromSnapshot} clearance={autoAdOverlayClearance} />}
 {showWhatsNew && (
 <SafeLazy boundary="whats-new-modal">
 <WhatsNewModal
 open={showWhatsNew}
 onClose={() => setShowWhatsNew(false)}
 />
 </SafeLazy>
 )}
 <SafeLazy boundary="job-search-floating-button">
 <JobSearchFloatingButton />
 </SafeLazy>
 {(!jobBoardStaticFallback || jobBoardSnapshotEngaged) && !isLikelyBot() && !isLikelySearchCrawler() && (
  <SafeLazy boundary="native-application-offer">
   <AdBlockGate />
  </SafeLazy>
 )}
 </div>
 </NavigationContext.Provider>
 </TabContentContext.Provider>
 </ErrorBoundary>
 );
};

export default App;
